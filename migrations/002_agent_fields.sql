-- =============================================================================
-- Migration: 002_agent_fields
-- Description: Add payment profile and property metadata fields to
--              delinquency_cases for use by the Node.js outreach agent.
-- Project: augbrysfqwgekfhfokco (Milestone Properties)
-- Depends on: 001_delinquency_tables.sql
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Add new columns to delinquency_cases
-- Each uses IF NOT EXISTS via DO blocks to make this migration re-runnable.
-- -----------------------------------------------------------------------------

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'typical_pay_day'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN typical_pay_day INTEGER;
        COMMENT ON COLUMN delinquency_cases.typical_pay_day IS
            'Median day-of-month the tenant historically pays (1–31). '
            'Derived from gl_transactions history by scoreCase.ts, or set manually.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'pay_consistency'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN pay_consistency TEXT;
        COMMENT ON COLUMN delinquency_cases.pay_consistency IS
            'early = days 1–5, mid = days 6–15, late = days 16+. '
            'Derived from typical_pay_day by scoreCase.ts.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'is_installment_payer'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN is_installment_payer BOOLEAN DEFAULT false NOT NULL;
        COMMENT ON COLUMN delinquency_cases.is_installment_payer IS
            'True if tenant has made 2+ payments in any of the last 3 months. '
            'Used to apply installment guard suppression rule.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'cumulative_paid_this_month'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN cumulative_paid_this_month NUMERIC(10,2) DEFAULT 0 NOT NULL;
        COMMENT ON COLUMN delinquency_cases.cumulative_paid_this_month IS
            'Sum of all payments received for this unit in the current calendar month. '
            'Refreshed by scoreCase.ts on each pipeline run. Not persisted long-term.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'monthly_rent_amount'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN monthly_rent_amount NUMERIC(10,2);
        COMMENT ON COLUMN delinquency_cases.monthly_rent_amount IS
            'Total monthly rent obligation. Sourced from rent_roll or set by appfolio_sync.js.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'online_portal_activated'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN online_portal_activated BOOLEAN DEFAULT true NOT NULL;
        COMMENT ON COLUMN delinquency_cases.online_portal_activated IS
            'False if the tenant has not yet activated their online payment portal account. '
            'When false and contact_attempt_count = 0, a one-time portal nudge is sent.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'seatac_property'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN seatac_property BOOLEAN DEFAULT false NOT NULL;
        COMMENT ON COLUMN delinquency_cases.seatac_property IS
            'True for properties under SeaTac Municipal Code Chapter 4.05 jurisdiction. '
            'Enables additional notice language suppression in outreach messages.';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'delinquency_cases' AND column_name = 'payment_type'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD COLUMN payment_type TEXT;
        COMMENT ON COLUMN delinquency_cases.payment_type IS
            'Most recent payment method: eCheck, CC, or ECP. '
            'eCheck and ECP trigger ACH pending suppression (2–3 day clearing window).';
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Constraints
-- -----------------------------------------------------------------------------

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'delinquency_cases_pay_consistency_check'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD CONSTRAINT delinquency_cases_pay_consistency_check
            CHECK (pay_consistency IN ('early', 'mid', 'late') OR pay_consistency IS NULL);
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'delinquency_cases_payment_type_check'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD CONSTRAINT delinquency_cases_payment_type_check
            CHECK (payment_type IN ('eCheck', 'CC', 'ECP') OR payment_type IS NULL);
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'delinquency_cases_typical_pay_day_check'
    ) THEN
        ALTER TABLE delinquency_cases
            ADD CONSTRAINT delinquency_cases_typical_pay_day_check
            CHECK (typical_pay_day BETWEEN 1 AND 31 OR typical_pay_day IS NULL);
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Indexes
-- -----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_delinquency_cases_seatac
    ON delinquency_cases(seatac_property)
    WHERE seatac_property = true;

CREATE INDEX IF NOT EXISTS idx_delinquency_cases_portal_not_activated
    ON delinquency_cases(online_portal_activated)
    WHERE online_portal_activated = false;

CREATE INDEX IF NOT EXISTS idx_delinquency_cases_installment
    ON delinquency_cases(is_installment_payer)
    WHERE is_installment_payer = true;

-- -----------------------------------------------------------------------------
-- Seed: Mark known SeaTac properties
-- Update this list as properties are confirmed under SMC Ch. 4.05
-- -----------------------------------------------------------------------------

UPDATE delinquency_cases
SET seatac_property = true
WHERE property_name ILIKE '%Bon Vista%'
  AND seatac_property = false;

COMMIT;
