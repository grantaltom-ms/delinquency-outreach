// =============================================================================
// Shared TypeScript interfaces for the delinquency outreach agent
// =============================================================================

// ---------------------------------------------------------------------------
// Database row types
// ---------------------------------------------------------------------------

export interface DelinquencyCase {
  id: string;
  tenant_name: string;
  unit_id: string | null;
  property_name: string;
  phone_number: string | null;
  email: string | null;
  balance_due: number;
  days_past_due: number;
  last_contact_date: string | null;     // YYYY-MM-DD
  contact_attempt_count: number;
  status: 'open' | 'resolved' | 'escalated' | 'legal';
  notes: string | null;
  appfolio_tenant_id: string | null;
  // Fields added by migration 002
  typical_pay_day: number | null;
  pay_consistency: 'early' | 'mid' | 'late' | null;
  is_installment_payer: boolean;
  cumulative_paid_this_month: number;
  monthly_rent_amount: number | null;
  online_portal_activated: boolean;
  seatac_property: boolean;
  payment_type: 'eCheck' | 'CC' | 'ECP' | null;
  created_at: string;
  updated_at: string;
}

export interface OutreachLogEntry {
  id: string;
  case_id: string;
  message_channel: 'sms' | 'email';
  message_body: string | null;
  sent_at: string;                      // ISO timestamp
  trigger_day: number | null;           // -1 = portal nudge
  delivery_status: string;
  claude_prompt_used: string | null;
}

// ---------------------------------------------------------------------------
// Pipeline types
// ---------------------------------------------------------------------------

/** Case enriched with outreach history from delinquency_outreach_log */
export interface EnrichedCase extends DelinquencyCase {
  prior_contact_count: number;
  most_recent_contact_at: string | null;  // ISO timestamp from outreach_log
  portal_nudge_already_sent: boolean;
  manager_name: string | null;
  manager_phone: string | null;
}

/** Payment profile derived from gl_transactions / rent_roll history */
export interface PaymentProfile {
  typical_pay_day: number | null;
  pay_consistency: 'early' | 'mid' | 'late' | null;
  is_installment_payer: boolean;
  cumulative_paid_this_month: number;
  monthly_rent_amount: number | null;
}

/** Case enriched with computed payment profile */
export interface ScoredCase extends EnrichedCase {
  payment_profile: PaymentProfile;
}

// ---------------------------------------------------------------------------
// Decision types
// ---------------------------------------------------------------------------

export type SuppressionReason =
  | 'installment_partial_paid'
  | 'contacted_recently'
  | 'ach_pending'
  | 'balance_cleared';

export interface OutreachDecision {
  shouldContact: boolean;
  tier: 0 | 1 | 2 | 3 | 4;
  suppressionReason?: SuppressionReason;
  isPortalNudge: boolean;               // true → send portal signup message instead
}

// ---------------------------------------------------------------------------
// Webhook / server types
// ---------------------------------------------------------------------------

export interface WebhookPayload {
  mode?: 'full' | 'manual';
  case_id?: string;
  override_tier?: number;
}

// ---------------------------------------------------------------------------
// Observability types
// ---------------------------------------------------------------------------

export type LogAction = 'sent' | 'suppressed' | 'error' | 'dry_run' | 'escalated';

export interface PipelineLogEntry {
  timestamp: string;
  case_id: string;
  tenant_name: string;
  property: string;
  action: LogAction;
  tier?: number;
  suppression_reason?: string;
  message_preview?: string;            // first 60 chars for dry-run logs
  error?: string;
}

export interface RunSummary {
  total_cases: number;
  contacted: number;
  suppressed_by_reason: Record<string, number>;
  escalated: number;
  errors: number;
  dry_run: boolean;
  duration_ms: number;
}

export interface InboundLogEntry {
  id: string;
  received_at: string;
  from_phone: string;
  message_body: string;
  twilio_sms_sid: string | null;
  case_id: string | null;
  tenant_name: string | null;
  property_name: string | null;
  slack_notified: boolean;
}
