import { format } from 'date-fns';
import { supabase } from '../lib/supabase';
import { ScoredCase, OutreachDecision, SuppressionReason } from '../types';

const isDryRun = process.env.DRY_RUN === 'true';

// ---------------------------------------------------------------------------
// Success path — write outreach log + update case
// ---------------------------------------------------------------------------

/**
 * Record a successfully sent message:
 *  - INSERT into delinquency_outreach_log
 *  - UPDATE delinquency_cases (last_contact_date, contact_attempt_count, status)
 *
 * @throws On Supabase write failure (caller should log and continue pipeline)
 */
export async function logSuccess(
  scoredCase: ScoredCase,
  decision: OutreachDecision,
  messageBody: string,
  promptUsed: string
): Promise<void> {
  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const triggerDay = decision.isPortalNudge ? -1 : scoredCase.days_past_due;

  if (isDryRun) {
    console.log(
      `[DRY RUN] Would log outreach for case ${scoredCase.id} | ` +
      `tier=${decision.tier} trigger_day=${triggerDay} | ` +
      `Message: "${messageBody.slice(0, 60)}${messageBody.length > 60 ? '...' : ''}"`
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 1. Insert outreach log entry
  // -------------------------------------------------------------------------
  const { error: logError } = await supabase
    .from('delinquency_outreach_log')
    .insert({
      case_id:            scoredCase.id,
      message_channel:    'sms',
      message_body:       messageBody,
      sent_at:            new Date().toISOString(),
      trigger_day:        triggerDay,
      delivery_status:    'sent',
      claude_prompt_used: promptUsed,
    });

  if (logError) {
    throw new Error(
      `logOutreach [${scoredCase.id}]: INSERT outreach_log failed — ${logError.message}`
    );
  }

  // -------------------------------------------------------------------------
  // 2. Update delinquency_cases
  // -------------------------------------------------------------------------
  const updatePayload: Record<string, unknown> = {
    last_contact_date:     todayStr,
    contact_attempt_count: scoredCase.contact_attempt_count + 1,
    updated_at:            new Date().toISOString(),
  };

  if (decision.tier === 4) {
    updatePayload['status'] = 'escalated';
  }

  const { error: updateError } = await supabase
    .from('delinquency_cases')
    .update(updatePayload)
    .eq('id', scoredCase.id);

  if (updateError) {
    throw new Error(
      `logOutreach [${scoredCase.id}]: UPDATE delinquency_cases failed — ${updateError.message}`
    );
  }
}

// ---------------------------------------------------------------------------
// Suppression path — console-only, no DB writes
// ---------------------------------------------------------------------------

/**
 * Log a suppressed case to the console for debugging.
 * Does not write to the database.
 */
export function logSuppression(
  scoredCase: ScoredCase,
  reason: SuppressionReason
): void {
  console.log(
    JSON.stringify({
      timestamp:          new Date().toISOString(),
      case_id:            scoredCase.id,
      tenant_name:        scoredCase.tenant_name,
      property:           scoredCase.property_name,
      action:             'suppressed',
      suppression_reason: reason,
      days_past_due:      scoredCase.days_past_due,
      balance_due:        scoredCase.balance_due,
      last_contact_date:  scoredCase.last_contact_date,
    })
  );
}
