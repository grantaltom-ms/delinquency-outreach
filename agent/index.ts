import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';

import { fetchCases } from './pipeline/fetchCases';
import { scoreCase } from './pipeline/scoreCase';
import { decideAction } from './pipeline/decideAction';
import { draftMessage } from './pipeline/draftMessage';
import { sendMessage } from './pipeline/sendMessage';
import { logSuccess, logSuppression } from './pipeline/logOutreach';
import { handleInbound, validateTwilioSignature, TwilioInboundPayload } from './pipeline/handleInbound';
import { WebhookPayload, RunSummary, PipelineLogEntry } from './types';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const PORT = parseInt(process.env.PORT ?? '3000', 10);
const WEBHOOK_SECRET = process.env.ZAPIER_WEBHOOK_SECRET ?? '';
const isDryRun = process.env.DRY_RUN === 'true';

if (isDryRun) {
  console.warn('⚠️  DRY_RUN=true — no messages will be sent, no DB writes will occur');
}

// ---------------------------------------------------------------------------
// Core pipeline
// ---------------------------------------------------------------------------

async function runPipeline(payload: WebhookPayload): Promise<RunSummary> {
  const startTime = Date.now();
  const today = new Date();

  const summary: RunSummary = {
    total_cases: 0,
    contacted: 0,
    suppressed_by_reason: {},
    escalated: 0,
    errors: 0,
    dry_run: isDryRun,
    duration_ms: 0,
  };

  // -------------------------------------------------------------------------
  // Fetch cases
  // -------------------------------------------------------------------------
  const targetCaseId = payload.mode === 'manual' ? payload.case_id : undefined;
  const cases = await fetchCases(targetCaseId);
  summary.total_cases = cases.length;

  if (cases.length === 0) {
    log({ timestamp: ts(), case_id: '-', tenant_name: '-', property: '-', action: 'suppressed', suppression_reason: 'no_open_cases' });
    summary.duration_ms = Date.now() - startTime;
    return summary;
  }

  // -------------------------------------------------------------------------
  // Process each case independently — failures are isolated
  // -------------------------------------------------------------------------
  for (const enrichedCase of cases) {
    const caseLog: Partial<PipelineLogEntry> = {
      timestamp:   ts(),
      case_id:     enrichedCase.id,
      tenant_name: enrichedCase.tenant_name,
      property:    enrichedCase.property_name,
    };

    try {
      // Score
      const scoredCase = await scoreCase(enrichedCase);

      // Decide
      const overrideTier =
        payload.mode === 'manual' && payload.override_tier !== undefined
          ? payload.override_tier
          : undefined;

      const decision = decideAction(scoredCase, today, overrideTier);

      // Suppress
      if (!decision.shouldContact) {
        const reason = decision.suppressionReason ?? 'unknown';
        logSuppression(scoredCase, reason as any);
        summary.suppressed_by_reason[reason] = (summary.suppressed_by_reason[reason] ?? 0) + 1;
        continue;
      }

      // Draft
      const { messageBody, promptUsed } = await draftMessage(scoredCase, decision);

      // Send
      if (scoredCase.phone_number) {
        await sendMessage(scoredCase.phone_number, messageBody, scoredCase.id);
      } else {
        throw new Error(`Case ${scoredCase.id} has no phone number — cannot send SMS`);
      }

      // Log to DB
      await logSuccess(scoredCase, decision, messageBody, promptUsed);

      summary.contacted += 1;
      if (decision.tier === 4) summary.escalated += 1;

      log({
        ...caseLog,
        action:          isDryRun ? 'dry_run' : (decision.tier === 4 ? 'escalated' : 'sent'),
        tier:            decision.tier,
        message_preview: messageBody.slice(0, 60),
      } as PipelineLogEntry);

    } catch (err) {
      summary.errors += 1;
      log({
        ...caseLog,
        action: 'error',
        error:  (err as Error).message,
      } as PipelineLogEntry);
    }
  }

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  summary.duration_ms = Date.now() - startTime;

  console.log(
    JSON.stringify({
      timestamp: ts(),
      event:     'run_complete',
      summary,
    })
  );

  return summary;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ts(): string {
  return new Date().toISOString();
}

function log(entry: PipelineLogEntry): void {
  console.log(JSON.stringify(entry));
}

// ---------------------------------------------------------------------------
// Express server
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json());

// ---- Auth middleware ----
function verifySecret(req: Request, res: Response, next: NextFunction): void {
  if (!WEBHOOK_SECRET) {
    // No secret configured — allow all (warn on startup)
    next();
    return;
  }

  const authHeader = req.headers['authorization'] ?? '';
  const provided = authHeader.replace(/^Bearer\s+/i, '').trim();

  if (provided !== WEBHOOK_SECRET) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  next();
}

// ---- POST /run ----
app.post('/run', verifySecret, (req: Request, res: Response): void => {
  const payload = (req.body ?? {}) as WebhookPayload;

  // Respond immediately — Zapier has a 30-second timeout
  res.status(200).json({
    status:    'accepted',
    mode:      payload.mode ?? 'full',
    dry_run:   isDryRun,
    timestamp: ts(),
  });

  // Run pipeline asynchronously after the response has been flushed
  setImmediate(() => {
    runPipeline(payload).catch((err: Error) => {
      console.error(
        JSON.stringify({ timestamp: ts(), event: 'pipeline_fatal', error: err.message })
      );
    });
  });
});

// ---- POST /inbound — Twilio inbound SMS webhook ----
app.post(
  '/inbound',
  express.urlencoded({ extended: false }),
  (req: Request, res: Response): void => {
    const signature = (req.headers['x-twilio-signature'] as string) ?? '';
    const url       = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const params    = req.body as Record<string, string>;

    if (!validateTwilioSignature(signature, url, params)) {
      res.status(403).json({ error: 'Invalid Twilio signature' });
      return;
    }

    // Respond immediately with empty TwiML so Twilio doesn't retry
    res.set('Content-Type', 'text/xml').status(200).send('<Response/>');

    setImmediate(() => {
      handleInbound(params as TwilioInboundPayload).catch((err: Error) => {
        console.error(
          JSON.stringify({ timestamp: ts(), event: 'inbound_fatal', error: err.message })
        );
      });
    });
  }
);

// ---- GET /health ----
app.get('/health', (_req: Request, res: Response): void => {
  res.status(200).json({ status: 'ok', timestamp: ts(), dry_run: isDryRun });
});

// ---- Start ----
app.listen(PORT, () => {
  console.log(
    JSON.stringify({
      timestamp: ts(),
      event:     'server_started',
      port:      PORT,
      dry_run:   isDryRun,
    })
  );

  if (!WEBHOOK_SECRET) {
    console.warn('WARNING: ZAPIER_WEBHOOK_SECRET is not set — /run endpoint is unprotected');
  }
});

export { app, runPipeline };
