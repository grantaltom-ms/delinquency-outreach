-- =============================================================================
-- Migration 003: Inbound SMS log
-- Stores tenant replies received via Twilio, matched to open cases where possible.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS delinquency_inbound_log (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  from_phone      TEXT        NOT NULL,
  message_body    TEXT        NOT NULL,
  twilio_sms_sid  TEXT,
  case_id         UUID        REFERENCES delinquency_cases(id),
  tenant_name     TEXT,
  property_name   TEXT,
  slack_notified  BOOLEAN     NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_inbound_log_received_at
    ON delinquency_inbound_log(received_at DESC);

CREATE INDEX IF NOT EXISTS idx_inbound_log_from_phone
    ON delinquency_inbound_log(from_phone);

CREATE INDEX IF NOT EXISTS idx_inbound_log_case_id
    ON delinquency_inbound_log(case_id)
    WHERE case_id IS NOT NULL;

COMMIT;
