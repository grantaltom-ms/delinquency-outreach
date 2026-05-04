import { anthropic, CLAUDE_MODEL } from '../lib/claude';
import { MESSAGE_GUARDRAILS, TIER_CONFIG, FORBIDDEN_PHRASES, SEATAC_PROPERTIES } from '../lib/constants';
import { ScoredCase, OutreachDecision } from '../types';

const isDryRun = process.env.DRY_RUN === 'true';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export interface DraftResult {
  messageBody: string;
  promptUsed: string;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Draft an outreach message for a case using Claude.
 * In DRY_RUN mode, returns a placeholder without calling the API.
 *
 * @throws If Claude returns content containing forbidden phrases.
 */
export async function draftMessage(
  scoredCase: ScoredCase,
  decision: OutreachDecision
): Promise<DraftResult> {
  const prompt = buildPrompt(scoredCase, decision);

  if (isDryRun) {
    const preview = `[DRY RUN — Tier ${decision.tier}] Hi ${getFirstName(scoredCase.tenant_name)}, this is a test message for ${scoredCase.property_name}.`;
    return { messageBody: preview, promptUsed: prompt };
  }

  const response = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 300,
    system: buildSystemPrompt(),
    messages: [{ role: 'user', content: prompt }],
  });

  const raw = response.content[0];
  if (raw.type !== 'text') {
    throw new Error('draftMessage: unexpected Claude response type');
  }

  const messageBody = raw.text.trim().replace(/^["']|["']$/g, '');

  validateMessage(messageBody, decision.tier, scoredCase.id);

  return { messageBody, promptUsed: prompt };
}

// ---------------------------------------------------------------------------
// Prompt construction
// ---------------------------------------------------------------------------

function buildSystemPrompt(): string {
  return (
    'You are a professional property manager at Milestone Properties in the Seattle area. '
    + 'Your job is to draft short, compliance-safe SMS messages to tenants with past-due balances.\n\n'
    + MESSAGE_GUARDRAILS
    + '\n\nReturn ONLY the final message text. No preamble, no explanation, '
    + 'no quotation marks. The message must be ready to send as-is.'
  );
}

function buildPrompt(scoredCase: ScoredCase, decision: OutreachDecision): string {
  const {
    tenant_name,
    property_name,
    balance_due,
    days_past_due,
    seatac_property,
    payment_profile,
    contact_attempt_count,
    manager_name,
    manager_phone,
  } = scoredCase;

  const pp = payment_profile;
  const firstName = getFirstName(tenant_name);
  const balanceFormatted = formatDollar(balance_due);
  const tierConfig = TIER_CONFIG[decision.tier as keyof typeof TIER_CONFIG];
  const maxChars = tierConfig?.max_chars ?? 160;
  const toneGuidance = tierConfig?.tone_guidance ?? '';

  // Detect SeaTac via flag or name matching
  const isSeaTac =
    seatac_property ||
    SEATAC_PROPERTIES.some((p) =>
      property_name.toLowerCase().includes(p.toLowerCase())
    );

  // Assemble contextual details
  const contextLines: string[] = [
    `Tenant First Name: ${firstName}`,
    `Property: ${property_name}`,
    `Balance Due: ${balanceFormatted}`,
    `Days Past Due: ${days_past_due}`,
    `Previous Outreach Attempts: ${contact_attempt_count}`,
    `SeaTac Property (special legal rules): ${isSeaTac ? 'YES' : 'no'}`,
  ];

  if (decision.isPortalNudge) {
    contextLines.push('MESSAGE TYPE: One-time portal signup nudge. Encourage tenant to register at rentmilestone.com — this is NOT a late payment warning.');
  }

  if (decision.tier === 0 && pp.typical_pay_day !== null) {
    contextLines.push(
      `Typical Pay Day: day ${pp.typical_pay_day} of the month`,
      `Payments Received This Month: $0.00`,
      'Note: This tenant usually pays around this time. This is an early, gentle reminder — not a formal notice.'
    );
  }

  if (pp.is_installment_payer && pp.cumulative_paid_this_month > 0) {
    contextLines.push(
      `Installment Payer: YES — has already paid ${formatDollar(pp.cumulative_paid_this_month)} this month`,
      'Acknowledge their partial payment and encourage them to complete the balance.'
    );
  }

  if (isSeaTac) {
    contextLines.push(
      'SeaTac Note: Under SeaTac Municipal Code Chapter 4.05, this property requires '
      + 'additional notice before any formal action. Do NOT imply imminent consequences.'
    );
  }

  if (decision.tier === 4) {
    const mgr = manager_name ?? 'your property manager';
    const phone = manager_phone ? ` at ${manager_phone}` : '';
    contextLines.push(`Property Manager: ${mgr}${phone} — include their name and phone in the message.`);
  }

  return [
    `MESSAGE TIER: ${decision.tier} — ${tierConfig?.label ?? 'Unknown'}`,
    '',
    'TONE GUIDANCE:',
    toneGuidance,
    '',
    'TENANT CONTEXT:',
    ...contextLines,
    '',
    `CHARACTER LIMIT: Maximum ${maxChars} characters. Count carefully — this is sent as SMS.`,
    '',
    'Write the message now:',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validateMessage(message: string, tier: number, caseId: string): void {
  const lower = message.toLowerCase();

  for (const phrase of FORBIDDEN_PHRASES) {
    if (lower.includes(phrase.toLowerCase())) {
      throw new Error(
        `draftMessage [${caseId}]: Claude response contains forbidden phrase "${phrase}". ` +
        `Message will not be sent. Raw: "${message}"`
      );
    }
  }

  // For tiers 0-3, extra check: no eviction derivatives
  if (tier <= 3 && /evict/i.test(message)) {
    throw new Error(
      `draftMessage [${caseId}]: Tier ${tier} message contains eviction language. ` +
      `Message will not be sent.`
    );
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function getFirstName(fullName: string): string {
  const name = (fullName ?? '').trim();
  // AppFolio names are "Last, First Middle" — extract the part after the comma
  if (name.includes(',')) {
    const afterComma = name.split(',')[1]?.trim() ?? '';
    return afterComma.split(/\s+/)[0] || name;
  }
  return name.split(/\s+/)[0] ?? name;
}

function formatDollar(amount: number | string): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(isNaN(num) ? 0 : num);
}
