-- ==============================================================================
-- SUPREME GOLD AI INSTITUTION — EMP-005 TITAN QUANT SUPREME
-- SCRIPT 01: READ-ONLY PRE-CHECK & DIAGNOSTIC INSPECTION SCRIPT
-- TARGET ENVIRONMENT: Render Production PostgreSQL (https://ffff-3-89cj.onrender.com)
-- EXECUTION MODE: STRICTLY READ-ONLY (NO DDL, NO DML, NO AUTO-ARCHIVING)
-- PURPOSE: Exhaustive pre-migration structural, catalog, and data integrity inspection
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TABLE EXISTENCE, VOLUMETRICS & DISK USAGE (ALL 7 TABLES)
-- ------------------------------------------------------------------------------
SELECT 
    t.expected_table AS table_name,
    (it.table_name IS NOT NULL) AS exists_in_current_schema,
    COALESCE(st.n_live_tup, 0) AS estimated_live_rows,
    CASE WHEN st.relid IS NOT NULL THEN pg_size_pretty(pg_total_relation_size(st.relid)) ELSE 'N/A' END AS total_disk_size,
    CASE WHEN st.relid IS NOT NULL THEN pg_size_pretty(pg_relation_size(st.relid)) ELSE 'N/A' END AS data_disk_size,
    CASE WHEN st.relid IS NOT NULL THEN pg_size_pretty(pg_indexes_size(st.relid)) ELSE 'N/A' END AS index_disk_size
FROM (
    VALUES 
        ('pg_mind_weight_versions'),
        ('pg_mind_reward_evaluations'),
        ('pg_mind_stress_simulations'),
        ('pg_mind_shadow_comparisons'),
        ('pg_mind_learning_memory'),
        ('pg_mind_sync_outbox'),
        ('pg_mind_sync_state')
) AS t(expected_table)
LEFT JOIN information_schema.tables it 
    ON it.table_schema = current_schema() AND it.table_name = t.expected_table
LEFT JOIN pg_stat_user_tables st 
    ON st.schemaname = current_schema() AND st.relname = t.expected_table
ORDER BY t.expected_table;

-- Exact row counts for core tables (READ-ONLY)
SELECT 'pg_mind_weight_versions' AS table_name, COUNT(*) AS exact_row_count FROM pg_mind_weight_versions
UNION ALL
SELECT 'pg_mind_reward_evaluations', COUNT(*) FROM pg_mind_reward_evaluations
UNION ALL
SELECT 'pg_mind_stress_simulations', COUNT(*) FROM pg_mind_stress_simulations
UNION ALL
SELECT 'pg_mind_shadow_comparisons', COUNT(*) FROM pg_mind_shadow_comparisons;

-- ------------------------------------------------------------------------------
-- 2. COLUMN INVENTORY & DATA TYPES ACROSS ALL 7 TARGET TABLES
-- ------------------------------------------------------------------------------
SELECT 
    table_name,
    ordinal_position,
    column_name,
    data_type,
    is_nullable,
    column_default
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name IN (
    'pg_mind_weight_versions',
    'pg_mind_reward_evaluations',
    'pg_mind_stress_simulations',
    'pg_mind_shadow_comparisons',
    'pg_mind_learning_memory',
    'pg_mind_sync_outbox',
    'pg_mind_sync_state'
)
ORDER BY table_name, ordinal_position;

-- ------------------------------------------------------------------------------
-- 3. EXPLICIT PRE-CHECK FOR last_stress_sim_id EXISTENCE & DATA TYPE
-- ------------------------------------------------------------------------------
SELECT 
    table_name,
    column_name,
    data_type,
    character_maximum_length,
    is_nullable
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name = 'pg_mind_weight_versions'
  AND column_name = 'last_stress_sim_id';

-- ------------------------------------------------------------------------------
-- 4. DISCOVERY OF CHECK CONSTRAINTS ON pg_mind_weight_versions.status
-- ------------------------------------------------------------------------------
SELECT 
    c.conname AS check_constraint_name,
    pg_get_constraintdef(c.oid) AS constraint_definition,
    c.convalidated AS is_validated
FROM pg_constraint c
JOIN pg_class cls ON cls.oid = c.conrelid
JOIN pg_namespace n ON n.oid = cls.relnamespace
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
WHERE n.nspname = current_schema()
  AND cls.relname = 'pg_mind_weight_versions'
  AND c.contype = 'c'
  AND a.attname = 'status';

-- ------------------------------------------------------------------------------
-- 5. DISCOVERY OF FOREIGN KEYS ON last_stress_sim_id
-- ------------------------------------------------------------------------------
SELECT 
    c.conname AS fk_constraint_name,
    c.confrelid::regclass AS referenced_table,
    c.confdeltype AS on_delete_action_code,
    CASE c.confdeltype
        WHEN 'a' THEN 'NO ACTION'
        WHEN 'r' THEN 'RESTRICT'
        WHEN 'c' THEN 'CASCADE'
        WHEN 'n' THEN 'SET NULL'
        WHEN 'd' THEN 'SET DEFAULT'
        ELSE 'UNKNOWN'
    END AS on_delete_action_label,
    pg_get_constraintdef(c.oid) AS fk_definition,
    c.convalidated AS is_validated
FROM pg_constraint c
JOIN pg_class cls ON cls.oid = c.conrelid
JOIN pg_namespace n ON n.oid = cls.relnamespace
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
WHERE n.nspname = current_schema()
  AND cls.relname = 'pg_mind_weight_versions'
  AND c.contype = 'f'
  AND a.attname = 'last_stress_sim_id';

-- ------------------------------------------------------------------------------
-- 6. STRICT DATA INTEGRITY: DUPLICATE ACTIVE VERSIONS PER MIND
-- (Zero auto-archiving: Lists all records for manual inspection)
-- ------------------------------------------------------------------------------
SELECT 
    w.mind_id,
    COUNT(*) AS active_count,
    string_agg(w.id || ' (v' || w.version_number || ', created: ' || w.created_at::text || ')', ' | ') AS duplicate_active_details
FROM pg_mind_weight_versions w
WHERE w.status = 'ACTIVE'
GROUP BY w.mind_id
HAVING COUNT(*) > 1;

-- Detailed row dump for duplicate ACTIVE records if any exist
SELECT 
    w.id,
    w.mind_id,
    w.version_number,
    w.status,
    w.reward_score_at_save,
    w.promoted_by,
    w.promoted_at,
    w.created_at,
    w.sha256_hash
FROM pg_mind_weight_versions w
WHERE w.status = 'ACTIVE'
  AND w.mind_id IN (
      SELECT mind_id FROM pg_mind_weight_versions WHERE status = 'ACTIVE' GROUP BY mind_id HAVING COUNT(*) > 1
  )
ORDER BY w.mind_id, w.version_number DESC;

-- ------------------------------------------------------------------------------
-- 7. STRICT DATA INTEGRITY: NULL, EMPTY, OR UNAPPROVED STATUS STRINGS
-- ------------------------------------------------------------------------------
SELECT 
    id,
    mind_id,
    version_number,
    status,
    created_at
FROM pg_mind_weight_versions
WHERE status IS NULL 
   OR TRIM(status) = ''
   OR status NOT IN ('SHADOW', 'STRESS_PASSED', 'ACTIVE', 'ARCHIVED', 'ROLLED_BACK', 'REJECTED')
ORDER BY created_at DESC;

-- ------------------------------------------------------------------------------
-- 8. STRICT DATA INTEGRITY: ORPHAN last_stress_sim_id REFERENCES
-- (Zero auto-nullification: Lists all broken foreign references)
-- ------------------------------------------------------------------------------
SELECT 
    w.id AS version_id,
    w.mind_id,
    w.version_number,
    w.status,
    w.last_stress_sim_id,
    w.created_at
FROM pg_mind_weight_versions w
WHERE w.last_stress_sim_id IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM pg_mind_stress_simulations s WHERE s.id = w.last_stress_sim_id
  )
ORDER BY w.created_at DESC;

-- ------------------------------------------------------------------------------
-- 9. STRICT DATA INTEGRITY: ORPHAN SHADOW COMPARISONS
-- (Verifies all foreign references to pg_mind_weight_versions)
-- ------------------------------------------------------------------------------
SELECT 
    c.id AS comparison_id,
    c.mind_id,
    c.active_version_id,
    c.shadow_version_id,
    CASE 
        WHEN NOT EXISTS (SELECT 1 FROM pg_mind_weight_versions v WHERE v.id = c.active_version_id) THEN 'MISSING_ACTIVE_VERSION'
        WHEN NOT EXISTS (SELECT 1 FROM pg_mind_weight_versions v WHERE v.id = c.shadow_version_id) THEN 'MISSING_SHADOW_VERSION'
        ELSE 'VALID'
    END AS foreign_key_status,
    c.created_at
FROM pg_mind_shadow_comparisons c
WHERE NOT EXISTS (SELECT 1 FROM pg_mind_weight_versions v WHERE v.id = c.active_version_id)
   OR NOT EXISTS (SELECT 1 FROM pg_mind_weight_versions v WHERE v.id = c.shadow_version_id)
ORDER BY c.created_at DESC;

-- ------------------------------------------------------------------------------
-- 10. ACTIVE & SHADOW DISTRIBUTION ACROSS ALL 6 MINDS
-- ------------------------------------------------------------------------------
SELECT 
    m.mind_id,
    COUNT(w.id) AS total_versions,
    COUNT(CASE WHEN w.status = 'ACTIVE' THEN 1 END) AS active_count,
    MAX(CASE WHEN w.status = 'ACTIVE' THEN w.version_number END) AS active_version_num,
    COUNT(CASE WHEN w.status = 'SHADOW' THEN 1 END) AS shadow_count,
    MAX(CASE WHEN w.status = 'SHADOW' THEN w.version_number END) AS latest_shadow_version_num,
    COUNT(CASE WHEN w.status = 'ARCHIVED' THEN 1 END) AS archived_count,
    COUNT(CASE WHEN w.status = 'ROLLED_BACK' THEN 1 END) AS rolled_back_count
FROM (
    VALUES ('CEO-001'), ('MGR-001'), ('MGR-002'), ('EMP-005'), ('EMP-006'), ('EMP-007')
) AS m(mind_id)
LEFT JOIN pg_mind_weight_versions w ON w.mind_id = m.mind_id
GROUP BY m.mind_id
ORDER BY m.mind_id;

-- ------------------------------------------------------------------------------
-- 11. INDEX INVENTORY & PARTIAL UNIQUE INDEX STATUS (ALL 7 TABLES)
-- ------------------------------------------------------------------------------
SELECT 
    tablename,
    indexname,
    indexdef
FROM pg_indexes
WHERE schemaname = current_schema()
  AND tablename IN (
    'pg_mind_weight_versions',
    'pg_mind_reward_evaluations',
    'pg_mind_stress_simulations',
    'pg_mind_shadow_comparisons',
    'pg_mind_learning_memory',
    'pg_mind_sync_outbox',
    'pg_mind_sync_state'
)
ORDER BY tablename, indexname;
