const isDryRun = process.env.DRY_RUN === 'true';

const ZAPIER_TWILIO_WEBHOOK_URL = process.env.ZAPIER_TWILIO_WEBHOOK_URL ?? '';
const RETRY_DELAY_MS = 2000;

export interface SendResult {
  success: boolean;
  to: string;
  dryRun: boolean;
}

/**
 * Normalize a phone number to E.164 (+1XXXXXXXXXX for US numbers).
 *
 * Handles formats found in AppFolio data:
 *   "Phone: (206) 372-5678"
 *   "Mobile: (843) 986-6209"
 *   "Home: (425) 894-1042"
 *   "(206) 372-5678"
 *   "2063725678"
 *   "+12063725678"
 *
 * For comma-separated lists (e.g. "Mobile: (206) 555-1234, Home: (425) 555-9876"),
 * prefers the first "Mobile:" entry, otherwise uses the first number.
 */
export function normalizePhone(raw: string | null): string {
  if (!raw) return '';

  const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);

  // Prefer mobile over other types
  const mobileEntry = entries.find((e) => /^mobile\s*:/i.test(e));
  const chosen = mobileEntry ?? entries[0] ?? '';

  // Strip label prefix (e.g. "Mobile: ", "Phone: ", "Home: ")
  const withoutLabel = chosen.replace(/^[^:]+:\s*/i, '').trim();

  const digits = withoutLabel.replace(/\D/g, '');

  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits[0] === '1') return `+${digits}`;
  if (digits.length > 0) return `+${digits}`;
  return '';
}

/**
 * Send an SMS via the Zapier Twilio relay webhook.
 * Retries once on network failure with a short delay.
 * In DRY_RUN mode, logs without sending.
 *
 * @param to          Raw phone string from the case record (will be normalized).
 * @param body        The drafted message text.
 * @param caseId      Used for logging only.
 * @throws            On two consecutive network failures.
 */
export async function sendMessage(
  to: string,
  body: string,
  caseId: string
): Promise<SendResult> {
  const normalizedTo = normalizePhone(to);

  if (!normalizedTo) {
    throw new Error(`sendMessage [${caseId}]: phone number could not be normalized from "${to}"`);
  }

  if (isDryRun) {
    console.log(
      `[DRY RUN] Would send SMS to ${normalizedTo} | Case: ${caseId} | Message: "${body}"`
    );
    return { success: true, to: normalizedTo, dryRun: true };
  }

  if (!ZAPIER_TWILIO_WEBHOOK_URL) {
    throw new Error('sendMessage: ZAPIER_TWILIO_WEBHOOK_URL is not set');
  }

  const payload = JSON.stringify({ to: normalizedTo, body });

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(ZAPIER_TWILIO_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });

      if (!response.ok) {
        const responseText = await response.text().catch(() => '');
        throw new Error(
          `Zapier Twilio relay responded ${response.status}: ${responseText}`
        );
      }

      return { success: true, to: normalizedTo, dryRun: false };

    } catch (err) {
      if (attempt === 2) throw err;

      console.warn(
        `sendMessage [${caseId}]: attempt ${attempt} failed, retrying in ${RETRY_DELAY_MS}ms — ${(err as Error).message}`
      );
      await sleep(RETRY_DELAY_MS);
    }
  }

  // TypeScript requires a return here; unreachable in practice
  throw new Error('sendMessage: unexpected exit from retry loop');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
