-- =============================================================================
-- Migration: 001_delinquency_tables
-- Description: Tenant delinquency tracking and outreach logging tables
-- Project: augbrysfqwgekfhfokco (Milestone Properties)
-- =============================================================================

BEGIN;

-- =============================================================================
-- TABLE: delinquency_cases
-- Tracks each open/resolved/escalated tenant delinquency
-- =============================================================================
CREATE TABLE IF NOT EXISTS delinquency_cases (
    id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_name           text        NOT NULL,
    unit_id               text,       -- soft reference to units(id); add FK manually if types match
    property_name         text        NOT NULL,
    phone_number          text,
    email                 text,
    balance_due           numeric(10,2) NOT NULL,
    days_past_due         integer     NOT NULL,
    last_contact_date     date,
    contact_attempt_count integer     DEFAULT 0,
    status                text        DEFAULT 'open',
    notes                 text,
    appfolio_tenant_id    text,
    created_at            timestamptz DEFAULT now(),
    updated_at            timestamptz DEFAULT now(),

    CONSTRAINT delinquency_cases_status_check
        CHECK (status IN ('open', 'resolved', 'escalated', 'legal'))
);

COMMENT ON TABLE delinquency_cases IS
    'Tracks active and historical tenant delinquency cases for Milestone Properties.';
COMMENT ON COLUMN delinquency_cases.unit_id IS
    'References units(id); FK not enforced at DB level — verify type compatibility with units table before adding.';
COMMENT ON COLUMN delinquency_cases.status IS
    'open: active case; resolved: balance cleared; escalated: flagged for legal review; legal: forwarded to attorney';
COMMENT ON COLUMN delinquency_cases.appfolio_tenant_id IS
    'AppFolio tenant identifier used to correlate daily CSV export with existing cases.';


-- =============================================================================
-- TABLE: delinquency_outreach_log
-- Immutable audit log of every message sent via this system
-- =============================================================================
CREATE TABLE IF NOT EXISTS delinquency_outreach_log (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id            uuid        REFERENCES delinquency_cases(id) ON DELETE CASCADE,
    message_channel    text        NOT NULL,
    message_body       text,
    sent_at            timestamptz DEFAULT now(),
    trigger_day        integer,
    delivery_status    text        DEFAULT 'sent',
    claude_prompt_used text,

    CONSTRAINT delinquency_outreach_log_channel_check
        CHECK (message_channel IN ('sms', 'email'))
);

COMMENT ON TABLE delinquency_outreach_log IS
    'Audit log of all outreach messages generated and sent for delinquency cases.';
COMMENT ON COLUMN delinquency_outreach_log.trigger_day IS
    'The days_past_due value that triggered this message (used for tier audit trail).';
COMMENT ON COLUMN delinquency_outreach_log.claude_prompt_used IS
    'Full Claude prompt stored for compliance review and debugging.';


-- =============================================================================
-- INDEXES
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_delinquency_cases_status
    ON delinquency_cases(status);

CREATE INDEX IF NOT EXISTS idx_delinquency_cases_appfolio_id
    ON delinquency_cases(appfolio_tenant_id);

CREATE INDEX IF NOT EXISTS idx_delinquency_cases_last_contact
    ON delinquency_cases(last_contact_date);

CREATE INDEX IF NOT EXISTS idx_delinquency_cases_property
    ON delinquency_cases(property_name);

CREATE INDEX IF NOT EXISTS idx_delinquency_outreach_log_case_id
    ON delinquency_outreach_log(case_id);

CREATE INDEX IF NOT EXISTS idx_delinquency_outreach_log_sent_at
    ON delinquency_outreach_log(sent_at);


-- =============================================================================
-- TRIGGER: auto-update updated_at on delinquency_cases
-- =============================================================================
CREATE OR REPLACE FUNCTION update_delinquency_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_delinquency_cases_updated_at ON delinquency_cases;

CREATE TRIGGER trg_delinquency_cases_updated_at
    BEFORE UPDATE ON delinquency_cases
    FOR EACH ROW
    EXECUTE FUNCTION update_delinquency_updated_at();


-- =============================================================================
-- ROW LEVEL SECURITY
-- Using anon key in Zapier requires policies that permit reads and writes.
-- For tighter security, switch Zapier to service_role key and remove these.
-- =============================================================================
ALTER TABLE delinquency_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE delinquency_outreach_log ENABLE ROW LEVEL SECURITY;

-- Zapier anon key: full access to delinquency_cases
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE tablename = 'delinquency_cases'
          AND policyname = 'zapier_anon_full_access_cases'
    ) THEN
        CREATE POLICY zapier_anon_full_access_cases
            ON delinquency_cases
            FOR ALL
            TO anon
            USING (true)
            WITH CHECK (true);
    END IF;
END $$;

-- Zapier anon key: full access to delinquency_outreach_log
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE tablename = 'delinquency_outreach_log'
          AND policyname = 'zapier_anon_full_access_log'
    ) THEN
        CREATE POLICY zapier_anon_full_access_log
            ON delinquency_outreach_log
            FOR ALL
            TO anon
            USING (true)
            WITH CHECK (true);
    END IF;
END $$;

COMMIT;
