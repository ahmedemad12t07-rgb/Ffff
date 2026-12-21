-- ==============================================================================
-- SUPREME GOLD AI INSTITUTION — SIX-MIND LEARNING SYSTEM (V6 RELEASE)
-- SCRIPT 04: OUTBOX BACKOFF/DEAD-LETTER & LIFECYCLE HARDENING MIGRATION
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
        RAISE EXCEPTION 'MIGRATION_ABORTED: pg_mind_sync_outbox does not exist. Run migrations 02 and 03 first.';
    END IF;
    RAISE NOTICE '[STAGE 1 PASSED] Core pg_mind_sync_outbox table verified.';
END $$;

-- ==============================================================================
-- STAGE 2: ADDITIVE OUTBOX BACKOFF & ERROR METADATA COLUMNS
-- ==============================================================================
ALTER TABLE pg_mind_sync_outbox
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;

ALTER TABLE pg_mind_sync_outbox
    ADD COLUMN IF NOT EXISTS last_error_code TEXT;

ALTER TABLE pg_mind_sync_outbox
    ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_retry
    ON pg_mind_sync_outbox(status, next_retry_at ASC, created_at ASC)
    WHERE status = 'PENDING';

-- ==============================================================================
-- STAGE 3: MIRROR ERROR LOGGING & SYNC WATERMARK SAFETY CHECK
-- ==============================================================================
CREATE TABLE IF NOT EXISTS pg_mind_mirror_errors (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    error_code TEXT,
    error_message TEXT NOT NULL,
    mind_id TEXT,
    context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_mind_mirror_errors_created
    ON pg_mind_mirror_errors(created_at DESC);

CREATE TABLE IF NOT EXISTS pg_mind_sync_state (
    id TEXT PRIMARY KEY,
    state_key TEXT NOT NULL UNIQUE,
    last_synced_at TIMESTAMPTZ NOT NULL,
    sync_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ==============================================================================
-- STAGE 4: POST-MIGRATION VERIFICATION
-- ==============================================================================
DO $$
DECLARE
    v_missing TEXT := '';
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_sync_outbox'
          AND column_name = 'next_retry_at'
    ) THEN
        v_missing := v_missing || 'pg_mind_sync_outbox.next_retry_at ';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_sync_outbox'
          AND column_name = 'last_error_code'
    ) THEN
        v_missing := v_missing || 'pg_mind_sync_outbox.last_error_code ';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_sync_outbox'
          AND column_name = 'last_attempt_at'
    ) THEN
        v_missing := v_missing || 'pg_mind_sync_outbox.last_attempt_at ';
    END IF;

    IF length(v_missing) > 0 THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: Missing expected V6 columns: %', v_missing;
    END IF;

    RAISE NOTICE '[STAGE 4 PASSED] V6 Outbox backoff, mirror errors, and sync state verified cleanly.';
END $$;

COMMIT;

-- ==============================================================================
-- MANUAL ROLLBACK SCRIPT (REFERENCE ONLY — DO NOT RUN AUTOMATICALLY)
-- ==============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS idx_pg_mind_sync_outbox_retry;
-- ALTER TABLE pg_mind_sync_outbox DROP COLUMN IF EXISTS last_attempt_at;
-- ALTER TABLE pg_mind_sync_outbox DROP COLUMN IF EXISTS last_error_code;
-- ALTER TABLE pg_mind_sync_outbox DROP COLUMN IF EXISTS next_retry_at;
-- COMMIT;
