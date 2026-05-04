import { differenceInDays, getDate } from 'date-fns';
import { CONTACT_COOLDOWN_DAYS, ACH_CLEARING_DAYS } from '../lib/constants';
import { ScoredCase, OutreachDecision, SuppressionReason } from '../types';

/**
 * Evaluate a scored case against all suppression rules and tier logic.
 * Returns an OutreachDecision with shouldContact, tier, and optional reason.
 *
 * @param scoredCase    The scored case to evaluate.
 * @param today         Date to use as "today" (defaults to new Date()).
 * @param overrideTier  If set (manual mode), bypass suppression and force this tier.
 *                      Only balance_cleared suppression still applies in override mode.
 */
export function decideAction(
  scoredCase: ScoredCase,
  today: Date = new Date(),
  overrideTier?: number
): OutreachDecision {
  const {
    balance_due,
    days_past_due,
    last_contact_date,
    contact_attempt_count,
    online_portal_activated,
    portal_nudge_already_sent,
    payment_type,
    payment_profile,
  } = scoredCase;

  const pp = payment_profile;

  // -------------------------------------------------------------------------
  // SUPPRESSION: balance already cleared — always applies, even in manual mode
  // -------------------------------------------------------------------------
  if (Number(balance_due) <= 0) {
    return suppress('balance_cleared');
  }

  // -------------------------------------------------------------------------
  // MANUAL OVERRIDE MODE: skip all other suppression rules, use provided tier
  // -------------------------------------------------------------------------
  if (overrideTier !== undefined) {
    const tier = clampTier(overrideTier);
    return {
      shouldContact: true,
      tier,
      isPortalNudge: false,
    };
  }

  // -------------------------------------------------------------------------
  // PORTAL NUDGE (one-time, fires before any payment reminder)
  // Trigger when: first-ever contact AND portal not yet activated
  // -------------------------------------------------------------------------
  if (contact_attempt_count === 0 && !online_portal_activated && !portal_nudge_already_sent) {
    return {
      shouldContact: true,
      tier: 1,                    // tier 1 tone; trigger_day logged as -1 in logOutreach
      isPortalNudge: true,
    };
  }

  // -------------------------------------------------------------------------
  // SUPPRESSION: contacted within cooldown window
  // -------------------------------------------------------------------------
  if (last_contact_date) {
    const lastContact = new Date(last_contact_date);
    const daysSinceContact = differenceInDays(today, lastContact);

    if (daysSinceContact < CONTACT_COOLDOWN_DAYS) {
      return suppress('contacted_recently');
    }

    // SUPPRESSION: ACH pending — eCheck/ECP payment method, contacted within 3 days
    if (
      (payment_type === 'eCheck' || payment_type === 'ECP') &&
      daysSinceContact < ACH_CLEARING_DAYS
    ) {
      return suppress('ach_pending');
    }
  }

  // -------------------------------------------------------------------------
  // SUPPRESSION: installment guard — partial payment already made this month
  // -------------------------------------------------------------------------
  if (
    pp.is_installment_payer &&
    pp.monthly_rent_amount !== null &&
    pp.cumulative_paid_this_month >= pp.monthly_rent_amount * 0.5
  ) {
    return suppress('installment_partial_paid');
  }

  // -------------------------------------------------------------------------
  // TIER ASSIGNMENT
  // -------------------------------------------------------------------------

  // Tier 0: Early window — tenant in their normal pay cycle, just hasn't paid yet
  if (shouldSendEarlyWindow(today, pp.typical_pay_day, pp.cumulative_paid_this_month)) {
    return {
      shouldContact: true,
      tier: 0,
      isPortalNudge: false,
    };
  }

  // Tiers 1–4 based on days_past_due
  const tier = assignTierByAge(days_past_due);

  return {
    shouldContact: true,
    tier,
    isPortalNudge: false,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function suppress(reason: SuppressionReason): OutreachDecision {
  return {
    shouldContact: false,
    tier: 0,
    suppressionReason: reason,
    isPortalNudge: false,
  };
}

/**
 * Tier 0 fires when:
 *  - Today is in the first 10 days of the month
 *  - Today is more than 2 days past the tenant's typical pay day
 *  - No payment has been received this month yet
 */
function shouldSendEarlyWindow(
  today: Date,
  typicalPayDay: number | null,
  cumulativePaidThisMonth: number
): boolean {
  if (typicalPayDay === null) return false;
  if (cumulativePaidThisMonth > 0) return false;

  const dayOfMonth = getDate(today);
  return dayOfMonth >= 1 && dayOfMonth <= 10 && dayOfMonth > typicalPayDay + 2;
}

function assignTierByAge(daysPastDue: number): 1 | 2 | 3 | 4 {
  if (daysPastDue >= 20) return 4;
  if (daysPastDue >= 10) return 3;
  if (daysPastDue >= 5) return 2;
  return 1;
}

function clampTier(n: number): 0 | 1 | 2 | 3 | 4 {
  if (n <= 0) return 0;
  if (n >= 4) return 4;
  return n as 0 | 1 | 2 | 3 | 4;
}
