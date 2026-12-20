-- ==============================================================================
-- SUPREME GOLD AI INSTITUTION — SIX-MIND LEARNING SYSTEM
-- SCRIPT 03: SHADOW CANDIDATE FREEZE & PENDING DELTAS QUEUE MIGRATION
-- TARGET ENVIRONMENT: Render Production PostgreSQL (Non-Destructive)
-- SAFETY MANDATE: 100% NON-DESTRUCTIVE (NO DROP, NO TRUNCATE, NO DELETE, NO DATA RESET)
-- NOTE ON HISTORICAL ROWS: Deliberately avoids adding a partial UNIQUE index on
-- status IN ('SHADOW','STRESS_PASSED') so existing historical duplicate SHADOW rows
-- in production never cause migration aborts or forced deletions.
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
        WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions'
    ) THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: pg_mind_weight_versions does not exist. Run migration 02 first.';
    END IF;
    RAISE NOTICE '[STAGE 1 PASSED] Core pg_mind_weight_versions table verified.';
END $$;

-- ==============================================================================
-- STAGE 2: ADDITIVE CANDIDATE FREEZE COLUMNS ON pg_mind_weight_versions
-- ==============================================================================
ALTER TABLE pg_mind_weight_versions
    ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE pg_mind_weight_versions
    ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ;

ALTER TABLE pg_mind_weight_versions
    ADD COLUMN IF NOT EXISTS evidence_target_evals INTEGER NOT NULL DEFAULT 15;

ALTER TABLE pg_mind_weight_versions
    ADD COLUMN IF NOT EXISTS evidence_target_comparisons INTEGER NOT NULL DEFAULT 10;

-- Mark the latest testing candidate (if any) per mind as frozen without deleting or archiving any older rows
WITH latest_candidate_per_mind AS (
    SELECT DISTINCT ON (w.mind_id) w.id
    FROM pg_mind_weight_versions w
    LEFT JOIN pg_mind_weight_versions a
      ON a.mind_id = w.mind_id AND a.status = 'ACTIVE'
    WHERE w.status IN ('SHADOW', 'STRESS_PASSED')
      AND (a.version_number IS NULL OR w.version_number > a.version_number)
    ORDER BY w.mind_id, w.version_number DESC
)
UPDATE pg_mind_weight_versions w
SET
    is_frozen = TRUE,
    frozen_at = COALESCE(w.frozen_at, w.created_at),
    evidence_target_evals = COALESCE(NULLIF(w.evidence_target_evals, 0), 15),
    evidence_target_comparisons = COALESCE(NULLIF(w.evidence_target_comparisons, 0), 10)
FROM latest_candidate_per_mind l
WHERE w.id = l.id
  AND w.is_frozen IS DISTINCT FROM TRUE;

-- ==============================================================================
-- STAGE 3: CREATE PENDING DELTAS QUEUE TABLE & HARMONIZE COLUMNS
-- ==============================================================================
CREATE TABLE IF NOT EXISTS pg_mind_pending_deltas (
    id TEXT PRIMARY KEY,
    mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
    frozen_candidate_id TEXT,
    source_type TEXT NOT NULL CHECK (source_type IN ('AUTONOMOUS_WAIT_BACKFILL','CLOSED_TRADE','MANUAL_PROPOSED','SYSTEM_ADJUSTMENT')),
    source_ref_id TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    proposed_deltas_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    algorithm_used TEXT NOT NULL,
    avg_net_score DOUBLE PRECISION NOT NULL DEFAULT 0,
    change_reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPLIED','DISCARDED')),
    applied_to_version_id TEXT,
    resolution_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    applied_at TIMESTAMPTZ
);

ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS frozen_candidate_id TEXT;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'SYSTEM_ADJUSTMENT';
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS source_ref_id TEXT;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS proposed_deltas_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS algorithm_used TEXT NOT NULL DEFAULT 'SYSTEM_LEARNED';
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS avg_net_score DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS change_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS applied_to_version_id TEXT;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS resolution_note TEXT;
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE pg_mind_pending_deltas ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pg_mind_pending_deltas_lookup
    ON pg_mind_pending_deltas(mind_id, status, created_at ASC);

-- ==============================================================================
-- STAGE 4: POST-MIGRATION VERIFICATION
-- ==============================================================================
DO $$
DECLARE
    v_missing TEXT := '';
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name = 'pg_mind_pending_deltas'
    ) THEN
        v_missing := v_missing || 'pg_mind_pending_deltas ';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_weight_versions'
          AND column_name = 'is_frozen'
    ) THEN
        v_missing := v_missing || 'pg_mind_weight_versions.is_frozen ';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'pg_mind_weight_versions'
          AND column_name = 'frozen_at'
    ) THEN
        v_missing := v_missing || 'pg_mind_weight_versions.frozen_at ';
    END IF;

    IF length(v_missing) > 0 THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: Missing expected schema objects: %', v_missing;
    END IF;

    RAISE NOTICE '[STAGE 4 PASSED] Candidate Freeze columns and pg_mind_pending_deltas verified cleanly.';
END $$;

COMMIT;

-- ==============================================================================
-- MANUAL ROLLBACK SCRIPT (REFERENCE ONLY — DO NOT RUN AUTOMATICALLY)
-- ==============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS idx_pg_mind_pending_deltas_lookup;
-- DROP TABLE IF EXISTS pg_mind_pending_deltas;
-- ALTER TABLE pg_mind_weight_versions DROP COLUMN IF EXISTS evidence_target_comparisons;
-- ALTER TABLE pg_mind_weight_versions DROP COLUMN IF EXISTS evidence_target_evals;
-- ALTER TABLE pg_mind_weight_versions DROP COLUMN IF EXISTS frozen_at;
-- ALTER TABLE pg_mind_weight_versions DROP COLUMN IF EXISTS is_frozen;
-- COMMIT;
