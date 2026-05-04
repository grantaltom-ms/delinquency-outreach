// =============================================================================
// Constants — injected into every Claude prompt and used throughout the pipeline
// =============================================================================

/**
 * Legal and compliance guardrails injected into every Claude system prompt.
 * Must never be omitted from any API call.
 */
export const MESSAGE_GUARDRAILS = `LEGAL AND COMPLIANCE GUARDRAILS — MUST FOLLOW IN EVERY MESSAGE:

1. WASHINGTON STATE RCW 59.18: Never use threatening language or imply illegal
   actions will occur on a specific date. This is a hard requirement.

2. EVICTION LANGUAGE: Never use the word "evict," "eviction," or "evicted" in
   Tier 0, 1, 2, or 3 messages. Tier 4 must not specify an eviction date.

3. NO LEGAL JARGON: Tier 0, 1, 2 messages must use plain, conversational English.
   No references to statutes, unlawful detainer, or legal proceedings.

4. PAYMENT PORTAL: Include "Pay online at rentmilestone.com" in every message
   where character limits allow.

5. SEATAC PROPERTIES (SeaTac Municipal Code Chapter 4.05): If seatac_property is
   true, do NOT imply imminent formal action. Keep tone strictly informational.
   These properties require additional advance notice before any formal step.

6. TIER 4 ONLY: Include the property manager's name and phone number (provided
   in the tenant context). Do not include any manager contact in other tiers.

7. NO FALSE STATEMENTS: Never imply credit reporting consequences or specific
   legal penalties unless they are confirmed and legally appropriate.

8. EMPATHY: Assume the tenant intends to pay. Write as a helpful partner,
   not a collections agent.

9. INSTALLMENT PAYERS: If the tenant is a known installment payer who has made
   a partial payment this month, acknowledge it and be especially patient.

10. CHARACTER LIMITS: Tier 0–2: maximum 160 characters (one SMS segment).
    Tier 3–4: maximum 320 characters (two SMS segments). Strict hard limit.`;

/**
 * Properties in the Milestone portfolio that fall under SeaTac jurisdiction
 * (SeaTac Municipal Code Chapter 4.05 — additional notice requirements).
 * Used as a secondary check when seatac_property flag is not yet set on the case.
 */
export const SEATAC_PROPERTIES: string[] = [
  'Bon Vista',
  // Add additional SeaTac (98188) properties here as they are onboarded
];

/**
 * Phrases that must never appear in a Claude-drafted message.
 * draftMessage.ts validates against this list and throws if any are found.
 */
export const FORBIDDEN_PHRASES: string[] = [
  'evict',          // catches evict, eviction, evicting, evicted
  'unlawful detainer',
  'writ of',
  'sheriff',
  'forcible entry',
  'lawsuit',
  ' sue ',
  ' suing ',
  'file suit',
  'legal proceedings',
  'court order',
];

/**
 * Configuration per outreach tier.
 * tier 0 is the early-window trigger (before a formal past-due event).
 */
export const TIER_CONFIG = {
  0: {
    label: 'Early Window',
    tone_guidance:
      'Very warm and casual. The tenant has not technically missed their rent yet — '
      + 'they just pay later than their grace period. Reference their usual pay pattern. '
      + 'Assume good intent completely. This should feel like a gentle heads-up from a '
      + 'neighbor, not a landlord.',
    max_chars: 160,
    requires_escalation: false,
  },
  1: {
    label: 'Friendly Reminder',
    tone_guidance:
      'Warm and helpful. Acknowledge they may have simply forgotten. '
      + 'Offer the payment portal. No urgency language, no mention of fees or consequences.',
    max_chars: 160,
    requires_escalation: false,
  },
  2: {
    label: 'Firm Reminder',
    tone_guidance:
      'Clear and direct, but not threatening. Note that late fees may apply. '
      + 'Offer the payment portal. Suggest calling the office if they need help.',
    max_chars: 160,
    requires_escalation: false,
  },
  3: {
    label: 'Final Notice',
    tone_guidance:
      'Formal and serious. State clearly that if the balance is not resolved within '
      + '5 days, formal action may follow. Do not name the specific action. '
      + 'Encourage immediate contact with the office.',
    max_chars: 320,
    requires_escalation: false,
  },
  4: {
    label: 'Escalation Notice',
    tone_guidance:
      'Formal and factual. State the account has been flagged for formal review. '
      + 'Include the property manager\'s name and phone number from the tenant context. '
      + 'Do not promise a specific action or date. Factual only.',
    max_chars: 320,
    requires_escalation: true,
  },
} as const;

export type TierNumber = keyof typeof TIER_CONFIG;

/** Contact cooldown — minimum days between outreach attempts */
export const CONTACT_COOLDOWN_DAYS = 4;

/** ACH clearing window — suppress if eCheck/ECP and contacted within this many days */
export const ACH_CLEARING_DAYS = 3;
