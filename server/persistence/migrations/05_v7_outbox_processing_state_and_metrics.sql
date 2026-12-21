-- ==============================================================================
-- SUPREME GOLD AI INSTITUTION — SIX-MIND LEARNING SYSTEM (V7 RELEASE)
-- SCRIPT 05: DURABLE OUTBOX PROCESSING STATE, STALE LEASE & SYNC LATENCY METRICS
-- TARGET ENVIRONMENT: Render Production PostgreSQL (100% NON-DESTRUCTIVE)
-- SAFETY MANDATE: NO DROP, NO TRUNCATE, NO DELETE, NO DATA RESET
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ==============================================================================
-- STAGE 1: PRE-FLIGHT EXISTENCE CHECK
-- ==============================================================================
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name = 'pg_mind_sync_outbox'
    ) THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: pg_mind_sync_outbox does not exist. Run migrations 02..04 first.';
    END IF;
    RAISE NOTICE '[STAGE 1 PASSED] pg_mind_sync_outbox table verified.';
END $$;

-- ==============================================================================
-- STAGE 2: ADDITIVE OUTBOX LEASE & LATENCY COLUMNS
-- ==============================================================================
ALTER TABLE pg_mind_sync_outbox
    ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ;

ALTER TABLE pg_mind_sync_outbox
    ADD COLUMN IF NOT EXISTS processing_worker_id TEXT;

ALTER TABLE pg_mind_sync_outbox
    ADD COLUMN IF NOT EXISTS sync_duration_ms INTEGER;

-- ==============================================================================
-- STAGE 3: SAFE NON-DESTRUCTIVE STATUS CHECK CONSTRAINT UPGRADE (+ PROCESSING)
-- ==============================================================================
DO $$
DECLARE
    v_conname TEXT;
    v_condef TEXT;
BEGIN
    SELECT c.conname, pg_get_constraintdef(c.oid)
      INTO v_conname, v_condef
      FROM pg_constraint c
     WHERE c.conrelid = 'pg_mind_sync_outbox'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) ILIKE '%status%'
     LIMIT 1;

    IF v_conname IS NOT NULL AND v_condef NOT ILIKE '%PROCESSING%' THEN
        EXECUTE format('ALTER TABLE pg_mind_sync_outbox DROP CONSTRAINT %I', v_conname);
        ALTER TABLE pg_mind_sync_outbox
            ADD CONSTRAINT pg_mind_sync_outbox_status_check
            CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER'));
    ELSIF v_conname IS NULL THEN
        ALTER TABLE pg_mind_sync_outbox
            ADD CONSTRAINT pg_mind_sync_outbox_status_check
            CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_processing
    ON pg_mind_sync_outbox(status, processing_started_at ASC)
    WHERE status = 'PROCESSING';

-- ==============================================================================
-- STAGE 4: POST-MIGRATION VERIFICATION
-- ==============================================================================
DO $$
DECLARE
    v_missing TEXT := '';
    v_has_processing BOOLEAN := FALSE;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_sync_outbox'
          AND column_name = 'processing_started_at'
    ) THEN
        v_missing := v_missing || 'pg_mind_sync_outbox.processing_started_at ';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_sync_outbox'
          AND column_name = 'processing_worker_id'
    ) THEN
        v_missing := v_missing || 'pg_mind_sync_outbox.processing_worker_id ';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_sync_outbox'
          AND column_name = 'sync_duration_ms'
    ) THEN
        v_missing := v_missing || 'pg_mind_sync_outbox.sync_duration_ms ';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM pg_constraint c
        WHERE c.conrelid = 'pg_mind_sync_outbox'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%PROCESSING%'
    ) INTO v_has_processing;

    IF length(v_missing) > 0 OR NOT v_has_processing THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: V7 outbox upgrade incomplete (missing=% has_processing=%)', v_missing, v_has_processing;
    END IF;

    RAISE NOTICE '[STAGE 4 PASSED] V7 Durable Outbox PROCESSING state & latency metrics verified cleanly.';
END $$;

COMMIT;

-- ==============================================================================
-- MANUAL ROLLBACK SCRIPT (REFERENCE ONLY — DO NOT RUN AUTOMATICALLY)
-- ==============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS idx_pg_mind_sync_outbox_processing;
-- ALTER TABLE pg_mind_sync_outbox DROP COLUMN IF EXISTS sync_duration_ms;
-- ALTER TABLE pg_mind_sync_outbox DROP COLUMN IF EXISTS processing_worker_id;
-- ALTER TABLE pg_mind_sync_outbox DROP COLUMN IF EXISTS processing_started_at;
-- COMMIT;
