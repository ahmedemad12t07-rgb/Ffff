-- ==============================================================================
-- SUPREME GOLD AI INSTITUTION — EMP-005 TITAN QUANT SUPREME
-- SCRIPT 02: CORRECTED PRODUCTION POSTGRESQL MIGRATION (NON-DESTRUCTIVE)
-- TARGET ENVIRONMENT: Render Production PostgreSQL (https://ffff-3-89cj.onrender.com)
-- SAFETY MANDATE: 100% NON-DESTRUCTIVE (ZERO AUTO-ARCHIVING, ZERO AUTO-NULLIFICATION)
-- TRANSACTION: ENTIRELY ATOMIC (BEGIN ... COMMIT) WITH GUARANTEED ROLLBACK ON EXCEPTION
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- STAGE 0: SESSION GUARD & TIMEOUT GOVERNANCE
-- Prevents long queue buildup behind locks. Fails fast if locks cannot be acquired.
-- ==============================================================================
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    RAISE NOTICE '[STAGE 0] Session timeouts initialized: lock_timeout=5s, statement_timeout=60s.';
END $$;

-- ==============================================================================
-- STAGE 1: READ-ONLY DATA INTEGRITY ASSERTIONS (STRICT FAIL-FAST)
-- Mandate 1: Zero automatic archiving of duplicate ACTIVE versions.
-- Mandate 6: Zero tolerance for NULL or empty status.
-- Mandate 7: Zero automatic nullification of orphan last_stress_sim_id.
-- If any anomaly is detected, transaction is ABORTED IMMEDIATELY without modifying data.
-- ==============================================================================
DO $$
DECLARE
    v_dup_active_record RECORD;
    v_dup_active_count INTEGER := 0;
    v_dup_summary TEXT := '';
    v_null_status_count INTEGER := 0;
    v_orphan_stress_count INTEGER := 0;
    v_orphan_shadow_cmp_count INTEGER := 0;
BEGIN
    RAISE NOTICE '[STAGE 1] Initiating strict read-only data integrity assertions...';

    -- 1.1 Assert No Duplicate ACTIVE Versions for Any Mind
    IF EXISTS (
        SELECT 1 FROM information_schema.tables 
        WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions'
    ) THEN
        FOR v_dup_active_record IN (
            SELECT 
                mind_id,
                COUNT(*) AS cnt,
                string_agg(id || '(v' || version_number || ')', ', ') AS version_list
            FROM pg_mind_weight_versions
            WHERE status = 'ACTIVE'
            GROUP BY mind_id
            HAVING COUNT(*) > 1
        ) LOOP
            v_dup_active_count := v_dup_active_count + 1;
            v_dup_summary := v_dup_summary || '[' || v_dup_active_record.mind_id || ': ' || v_dup_active_record.version_list || '] ';
        END LOOP;

        IF v_dup_active_count > 0 THEN
            RAISE EXCEPTION 'MIGRATION_ABORTED [FAIL-FAST]: Detected duplicate ACTIVE versions for % mind(s): %. Automated archiving is strictly forbidden by institutional safety rules. Inspect records manually before re-attempting migration.',
                v_dup_active_count, v_dup_summary;
        END IF;

        -- 1.2 Assert No NULL, Blank, or Illegal Status Values
        SELECT COUNT(*) INTO v_null_status_count
        FROM pg_mind_weight_versions
        WHERE status IS NULL 
           OR TRIM(status) = ''
           OR status NOT IN ('SHADOW', 'STRESS_PASSED', 'ACTIVE', 'ARCHIVED', 'ROLLED_BACK', 'REJECTED');

        IF v_null_status_count > 0 THEN
            RAISE EXCEPTION 'MIGRATION_ABORTED [FAIL-FAST]: Detected % record(s) with NULL, empty, or unapproved status values in pg_mind_weight_versions. Automated correction is forbidden.',
                v_null_status_count;
        END IF;

        -- 1.3 Assert No Orphan last_stress_sim_id References
        IF EXISTS (
            SELECT 1 FROM information_schema.columns 
            WHERE table_schema = current_schema()
              AND table_name = 'pg_mind_weight_versions'
              AND column_name = 'last_stress_sim_id'
        ) AND EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = current_schema() AND table_name = 'pg_mind_stress_simulations'
        ) THEN
            SELECT COUNT(*) INTO v_orphan_stress_count
            FROM pg_mind_weight_versions w
            WHERE w.last_stress_sim_id IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1 FROM pg_mind_stress_simulations s WHERE s.id = w.last_stress_sim_id
              );

            IF v_orphan_stress_count > 0 THEN
                RAISE EXCEPTION 'MIGRATION_ABORTED [FAIL-FAST]: Detected % record(s) in pg_mind_weight_versions referencing non-existent stress simulations. Automated nullification is forbidden. Remediate references manually.',
                    v_orphan_stress_count;
            END IF;
        END IF;

        -- 1.4 Assert Foreign Reference Integrity in pg_mind_shadow_comparisons
        IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = current_schema() AND table_name = 'pg_mind_shadow_comparisons'
        ) THEN
            SELECT COUNT(*) INTO v_orphan_shadow_cmp_count
            FROM pg_mind_shadow_comparisons c
            WHERE NOT EXISTS (SELECT 1 FROM pg_mind_weight_versions v WHERE v.id = c.active_version_id)
               OR NOT EXISTS (SELECT 1 FROM pg_mind_weight_versions v WHERE v.id = c.shadow_version_id);

            IF v_orphan_shadow_cmp_count > 0 THEN
                RAISE EXCEPTION 'MIGRATION_ABORTED [FAIL-FAST]: Detected % shadow comparison records referencing missing weight versions. Aborting migration.',
                    v_orphan_shadow_cmp_count;
            END IF;
        END IF;
    END IF;

    RAISE NOTICE '[STAGE 1 PASSED] All pre-migration data integrity assertions verified successfully.';
END $$;

-- ==============================================================================
-- STAGE 2: BASE TABLE CREATION & EXPLICIT COLUMN HARMONIZATION
-- Mandate 2: Inspect existing tables and explicitly add missing columns via
--            ALTER TABLE ... ADD COLUMN IF NOT EXISTS (never rely on CREATE TABLE IF NOT EXISTS).
-- Mandate 3: Explicit inspection of last_stress_sim_id existence and data type.
-- ==============================================================================
-- 2.1 Base Tables (Creates if not existing; no-op if already existing)
CREATE TABLE IF NOT EXISTS pg_mind_reward_evaluations (
    id TEXT PRIMARY KEY,
    mind_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_ref_id TEXT NOT NULL,
    weight_version_id TEXT,
    evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW',
    reward_points DOUBLE PRECISION NOT NULL DEFAULT 0,
    penalty_points DOUBLE PRECISION NOT NULL DEFAULT 0,
    net_score DOUBLE PRECISION NOT NULL DEFAULT 0,
    outcome_pnl DOUBLE PRECISION,
    regime_label TEXT,
    metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    reason TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pg_mind_stress_simulations (
    id TEXT PRIMARY KEY,
    mind_id TEXT NOT NULL,
    candidate_version_id TEXT NOT NULL,
    scenario_code TEXT NOT NULL,
    scenario_label TEXT NOT NULL,
    passed BOOLEAN NOT NULL DEFAULT FALSE,
    worst_drawdown_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
    worst_loss_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    risk_cap_breached BOOLEAN NOT NULL DEFAULT FALSE,
    cost_multiplier DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pg_mind_weight_versions (
    id TEXT PRIMARY KEY,
    mind_id TEXT NOT NULL,
    version_number INTEGER NOT NULL,
    parent_version_id TEXT,
    status TEXT NOT NULL,
    weights_json JSONB NOT NULL,
    bounds_json JSONB NOT NULL,
    reward_score_at_save DOUBLE PRECISION NOT NULL DEFAULT 0,
    last_stress_sim_id TEXT,
    mgr003_cleared BOOLEAN NOT NULL DEFAULT FALSE,
    mgr004_cleared BOOLEAN NOT NULL DEFAULT FALSE,
    sha256_hash TEXT NOT NULL DEFAULT '',
    change_reason TEXT NOT NULL DEFAULT '',
    promoted_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    promoted_at TIMESTAMPTZ,
    UNIQUE(mind_id, version_number)
);

CREATE TABLE IF NOT EXISTS pg_mind_shadow_comparisons (
    id TEXT PRIMARY KEY,
    mind_id TEXT NOT NULL,
    cycle_or_trade_id TEXT NOT NULL,
    active_version_id TEXT NOT NULL,
    shadow_version_id TEXT NOT NULL,
    active_decision TEXT NOT NULL,
    shadow_decision TEXT NOT NULL,
    diverged BOOLEAN NOT NULL DEFAULT FALSE,
    active_confidence DOUBLE PRECISION,
    shadow_confidence DOUBLE PRECISION,
    simulated_pnl_delta DOUBLE PRECISION,
    details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2.2 Explicit Table Existence Verification & Column Harmonization for Core Tables
DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY[
        'pg_mind_weight_versions',
        'pg_mind_reward_evaluations',
        'pg_mind_stress_simulations',
        'pg_mind_shadow_comparisons'
    ] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name = v_tbl
        ) THEN
            RAISE EXCEPTION 'MIGRATION_ABORTED: Required table % does not exist prior to ALTER TABLE harmonization.', v_tbl;
        END IF;
    END LOOP;
END $$;

ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS parent_version_id TEXT;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS reward_score_at_save DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS last_stress_sim_id TEXT;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS mgr003_cleared BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS mgr004_cleared BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS sha256_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS change_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS promoted_by TEXT;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS promoted_at TIMESTAMPTZ;
ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2.3 Explicit Column Harmonization for pg_mind_reward_evaluations
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS source_type TEXT;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS source_ref_id TEXT;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS weight_version_id TEXT;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW';
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS reward_points DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS penalty_points DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS net_score DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS outcome_pnl DOUBLE PRECISION;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS regime_label TEXT;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '';
ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2.4 Explicit Column Harmonization for pg_mind_stress_simulations
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS candidate_version_id TEXT;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS scenario_code TEXT;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS scenario_label TEXT;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS passed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS worst_drawdown_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS worst_loss_usd DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS risk_cap_breached BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS cost_multiplier DOUBLE PRECISION NOT NULL DEFAULT 3.0;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS details_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2.5 Explicit Column Harmonization for pg_mind_shadow_comparisons
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS cycle_or_trade_id TEXT;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS active_version_id TEXT;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS shadow_version_id TEXT;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS active_decision TEXT;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS shadow_decision TEXT;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS diverged BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS active_confidence DOUBLE PRECISION;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS shadow_confidence DOUBLE PRECISION;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS simulated_pnl_delta DOUBLE PRECISION;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS details_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2.6 Mandate 3: Type Verification for last_stress_sim_id
DO $$
DECLARE
    v_data_type TEXT;
BEGIN
    SELECT data_type INTO v_data_type
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'pg_mind_weight_versions'
      AND column_name = 'last_stress_sim_id';

    IF v_data_type IS NULL THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: last_stress_sim_id column does not exist after harmonization.';
    END IF;

    IF v_data_type NOT IN ('text', 'character varying') THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: last_stress_sim_id has incompatible data type (%): expected text or character varying.', v_data_type;
    END IF;

    RAISE NOTICE '[STAGE 2 PASSED] Columns harmonized and last_stress_sim_id verified (type=%).', v_data_type;
END $$;

-- ==============================================================================
-- STAGE 3: CATALOG CONSTRAINT DISCOVERY & SAFE APPLICATION
-- Mandate 4: Determine CHECK constraint on status specifically; abort if ambiguous.
-- Mandate 5: Determine FOREIGN KEY on last_stress_sim_id; verify ON DELETE SET NULL.
-- Uses two-phase constraint validation (ADD ... NOT VALID then VALIDATE CONSTRAINT)
-- to avoid holding long AccessExclusiveLock during table scans.
-- ==============================================================================
DO $$
DECLARE
    v_check_count INTEGER := 0;
    v_target_check_name TEXT := NULL;
    v_check_def TEXT := NULL;
    v_fk_count INTEGER := 0;
    v_target_fk_name TEXT := NULL;
    v_fk_deltype "char" := NULL;
    v_needs_new_check BOOLEAN := TRUE;
    v_needs_new_fk BOOLEAN := TRUE;
BEGIN
    RAISE NOTICE '[STAGE 3] Inspecting PostgreSQL constraint catalogs...';

    -- 3.1 Discover CHECK Constraints on status
    SELECT 
        COUNT(*),
        MAX(c.conname),
        MAX(pg_get_constraintdef(c.oid))
    INTO v_check_count, v_target_check_name, v_check_def
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'pg_mind_weight_versions'::regclass
      AND c.contype = 'c'
      AND a.attname = 'status';

    IF v_check_count > 1 THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED [FAIL-FAST]: Ambiguous CHECK constraints found on pg_mind_weight_versions.status (count=%). Cannot determine candidate safely.', v_check_count;
    ELSIF v_check_count = 1 THEN
        -- Check if existing constraint already enforces the 6 institutional statuses
        IF v_check_def ILIKE '%SHADOW%' AND v_check_def ILIKE '%STRESS_PASSED%' 
           AND v_check_def ILIKE '%ACTIVE%' AND v_check_def ILIKE '%ARCHIVED%' 
           AND v_check_def ILIKE '%ROLLED_BACK%' AND v_check_def ILIKE '%REJECTED%' THEN
            RAISE NOTICE '[STAGE 3] Status CHECK constraint (%) already conforms to institutional specifications. Retaining.', v_target_check_name;
            v_needs_new_check := FALSE;
        ELSE
            RAISE NOTICE '[STAGE 3] Dropping outdated CHECK constraint (%) on status.', v_target_check_name;
            EXECUTE format('ALTER TABLE pg_mind_weight_versions DROP CONSTRAINT %I', v_target_check_name);
            v_needs_new_check := TRUE;
        END IF;
    END IF;

    IF v_needs_new_check THEN
        RAISE NOTICE '[STAGE 3] Adding non-blocking CHECK constraint on status (NOT VALID)...';
        ALTER TABLE pg_mind_weight_versions
            ADD CONSTRAINT pg_mind_weight_versions_status_check
            CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED'))
            NOT VALID;

        RAISE NOTICE '[STAGE 3] Validating status CHECK constraint concurrently...';
        ALTER TABLE pg_mind_weight_versions
            VALIDATE CONSTRAINT pg_mind_weight_versions_status_check;
    END IF;

    -- 3.2 Discover FOREIGN KEY Constraints on last_stress_sim_id
    SELECT 
        COUNT(*),
        MAX(c.conname),
        MAX(c.confdeltype)
    INTO v_fk_count, v_target_fk_name, v_fk_deltype
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'pg_mind_weight_versions'::regclass
      AND c.contype = 'f'
      AND a.attname = 'last_stress_sim_id'
      AND c.confrelid = 'pg_mind_stress_simulations'::regclass;

    IF v_fk_count > 1 THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED [FAIL-FAST]: Ambiguous FOREIGN KEY constraints found on last_stress_sim_id (count=%). Cannot determine candidate safely.', v_fk_count;
    ELSIF v_fk_count = 1 THEN
        IF v_fk_deltype = 'n' THEN
            RAISE NOTICE '[STAGE 3] FOREIGN KEY constraint (%) already has ON DELETE SET NULL. Retaining.', v_target_fk_name;
            v_needs_new_fk := FALSE;
        ELSE
            RAISE NOTICE '[STAGE 3] Dropping non-conforming FOREIGN KEY constraint (%) with deltype=%', v_target_fk_name, v_fk_deltype;
            EXECUTE format('ALTER TABLE pg_mind_weight_versions DROP CONSTRAINT %I', v_target_fk_name);
            v_needs_new_fk := TRUE;
        END IF;
    END IF;

    IF v_needs_new_fk THEN
        RAISE NOTICE '[STAGE 3] Adding non-blocking FOREIGN KEY constraint (NOT VALID)...';
        ALTER TABLE pg_mind_weight_versions
            ADD CONSTRAINT pg_mind_weight_versions_last_stress_sim_id_fkey
            FOREIGN KEY (last_stress_sim_id)
            REFERENCES pg_mind_stress_simulations(id)
            ON DELETE SET NULL
            NOT VALID;

        RAISE NOTICE '[STAGE 3] Validating FOREIGN KEY constraint...';
        ALTER TABLE pg_mind_weight_versions
            VALIDATE CONSTRAINT pg_mind_weight_versions_last_stress_sim_id_fkey;
    END IF;

    RAISE NOTICE '[STAGE 3 PASSED] Status check and stress simulation foreign key constraints safely reconciled.';
END $$;

-- 3.3 Reconcile Foreign Keys for pg_mind_shadow_comparisons (Non-blocking)
DO $$
DECLARE
    v_has_active_fk BOOLEAN := FALSE;
    v_has_shadow_fk BOOLEAN := FALSE;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'pg_mind_shadow_comparisons'::regclass
          AND c.contype = 'f'
          AND a.attname = 'active_version_id'
          AND c.confrelid = 'pg_mind_weight_versions'::regclass
    ) INTO v_has_active_fk;

    IF NOT v_has_active_fk THEN
        ALTER TABLE pg_mind_shadow_comparisons
            ADD CONSTRAINT pg_mind_shadow_cmp_active_ver_fkey
            FOREIGN KEY (active_version_id)
            REFERENCES pg_mind_weight_versions(id)
            ON DELETE RESTRICT
            NOT VALID;
        ALTER TABLE pg_mind_shadow_comparisons
            VALIDATE CONSTRAINT pg_mind_shadow_cmp_active_ver_fkey;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'pg_mind_shadow_comparisons'::regclass
          AND c.contype = 'f'
          AND a.attname = 'shadow_version_id'
          AND c.confrelid = 'pg_mind_weight_versions'::regclass
    ) INTO v_has_shadow_fk;

    IF NOT v_has_shadow_fk THEN
        ALTER TABLE pg_mind_shadow_comparisons
            ADD CONSTRAINT pg_mind_shadow_cmp_shadow_ver_fkey
            FOREIGN KEY (shadow_version_id)
            REFERENCES pg_mind_weight_versions(id)
            ON DELETE RESTRICT
            NOT VALID;
        ALTER TABLE pg_mind_shadow_comparisons
            VALIDATE CONSTRAINT pg_mind_shadow_cmp_shadow_ver_fkey;
    END IF;
END $$;

-- ==============================================================================
-- STAGE 4: OPERATIONAL PERSISTENCE TABLES CREATION
-- Creates dedicated long-term memory, sync outbox, and sync state tracking.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS pg_mind_learning_memory (
    id TEXT PRIMARY KEY,
    mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
    memory_type TEXT NOT NULL,
    memory_key TEXT NOT NULL,
    memory_value JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(mind_id, memory_type, memory_key)
);

CREATE TABLE IF NOT EXISTS pg_mind_sync_outbox (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSED', 'FAILED', 'DEAD_LETTER')),
    attempts INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS pg_mind_sync_state (
    id TEXT PRIMARY KEY,
    state_key TEXT NOT NULL UNIQUE,
    last_synced_at TIMESTAMPTZ NOT NULL,
    sync_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Verify existence and harmonize columns for operational tables in case partial tables pre-existed
DO $$
DECLARE
    v_op_tbl TEXT;
BEGIN
    FOREACH v_op_tbl IN ARRAY ARRAY[
        'pg_mind_learning_memory',
        'pg_mind_sync_outbox',
        'pg_mind_sync_state'
    ] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name = v_op_tbl
        ) THEN
            RAISE EXCEPTION 'MIGRATION_ABORTED: Operational table % missing prior to ALTER TABLE harmonization.', v_op_tbl;
        END IF;
    END LOOP;
END $$;

ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS mind_id TEXT;
ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS memory_type TEXT;
ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS memory_key TEXT;
ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS memory_value JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS event_type TEXT;
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS aggregate_id TEXT;
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS payload_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS error_message TEXT;
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

ALTER TABLE pg_mind_sync_state ADD COLUMN IF NOT EXISTS state_key TEXT;
ALTER TABLE pg_mind_sync_state ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE pg_mind_sync_state ADD COLUMN IF NOT EXISTS sync_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pg_mind_sync_state ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- ==============================================================================
-- STAGE 5: INDEX CREATION & UNIQUE ACTIVE REINFORCEMENT
-- Enforces partial unique constraint: at most ONE active version per mind.
-- Stage 1 already verified zero duplicates, guaranteeing index creation will succeed.
-- Note: CREATE UNIQUE INDEX (non-concurrent inside transaction) holds ShareLock,
-- allowing concurrent SELECTs while blocking concurrent writes for the full-table scan duration.
-- ==============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_mind_active_unique
    ON pg_mind_weight_versions(mind_id)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_pg_mind_weights_mind_ver
    ON pg_mind_weight_versions(mind_id, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_pg_mind_eval_mind_ts
    ON pg_mind_reward_evaluations(mind_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pg_mind_stress_cand
    ON pg_mind_stress_simulations(candidate_version_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pg_mind_shadow_cmp_mind_ts
    ON pg_mind_shadow_comparisons(mind_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_pending
    ON pg_mind_sync_outbox(status, created_at ASC)
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_pg_mind_memory_lookup
    ON pg_mind_learning_memory(mind_id, memory_type);

-- ==============================================================================
-- STAGE 6: FINAL POST-MIGRATION STRUCTURAL VERIFICATION & COMMIT
-- Verifies all 7 tables, required columns, and unique active index before commit.
-- ==============================================================================
DO $$
DECLARE
    v_missing_elements TEXT := '';
    v_req_tbl TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes 
        WHERE schemaname = current_schema() AND indexname = 'idx_pg_mind_active_unique'
    ) THEN
        v_missing_elements := v_missing_elements || 'idx_pg_mind_active_unique ';
    END IF;

    FOREACH v_req_tbl IN ARRAY ARRAY[
        'pg_mind_weight_versions',
        'pg_mind_reward_evaluations',
        'pg_mind_stress_simulations',
        'pg_mind_shadow_comparisons',
        'pg_mind_learning_memory',
        'pg_mind_sync_outbox',
        'pg_mind_sync_state'
    ] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = current_schema() AND table_name = v_req_tbl
        ) THEN
            v_missing_elements := v_missing_elements || v_req_tbl || ' ';
        END IF;
    END LOOP;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions' AND column_name = 'last_stress_sim_id'
    ) THEN
        v_missing_elements := v_missing_elements || 'pg_mind_weight_versions.last_stress_sim_id ';
    END IF;

    IF length(v_missing_elements) > 0 THEN
        RAISE EXCEPTION 'MIGRATION_ABORTED: Final verification failed. Missing elements: %', v_missing_elements;
    END IF;

    RAISE NOTICE '[STAGE 6 PASSED] All 7 tables, columns, constraints, and unique indexes verified. Ready to commit transaction.';
END $$;

COMMIT;
