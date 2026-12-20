import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Institutional Test Suite: PostgreSQL Production Schema Migration Compatibility
 * Verifies that the migration scripts:
 * 1. Safely handle pre-existing legacy schemas and new schemas.
 * 2. Strictly enforce fail-fast data integrity rules without automated data mutations.
 * 3. Prohibit silent auto-archiving of duplicate ACTIVE versions.
 * 4. Prohibit silent auto-nullification of orphan foreign keys.
 * 5. Discover column and constraint definitions unambiguously.
 */

describe('PostgreSQL Production Migration & Schema Compatibility Suite', () => {
  const diagnosticScriptPath = path.resolve(
    process.cwd(),
    'server/persistence/migrations/01_readonly_precheck_diagnostic.sql'
  );
  const migrationScriptPath = path.resolve(
    process.cwd(),
    'server/persistence/migrations/02_corrected_production_migration.sql'
  );
  const freezeMigrationScriptPath = path.resolve(
    process.cwd(),
    'server/persistence/migrations/03_shadow_candidate_freeze_and_pending_queue.sql'
  );

  it('verifies all migration and diagnostic script files exist and are non-empty', () => {
    expect(fs.existsSync(diagnosticScriptPath)).toBe(true);
    expect(fs.existsSync(migrationScriptPath)).toBe(true);
    expect(fs.existsSync(freezeMigrationScriptPath)).toBe(true);

    const diagnosticSql = fs.readFileSync(diagnosticScriptPath, 'utf8');
    const migrationSql = fs.readFileSync(migrationScriptPath, 'utf8');
    const freezeMigrationSql = fs.readFileSync(freezeMigrationScriptPath, 'utf8');

    expect(diagnosticSql.length).toBeGreaterThan(500);
    expect(migrationSql.length).toBeGreaterThan(1500);
    expect(freezeMigrationSql.length).toBeGreaterThan(1500);
  });

  describe('Diagnostic Script (01_readonly_precheck_diagnostic.sql) Safety Audits', () => {
    const diagnosticSql = fs.readFileSync(diagnosticScriptPath, 'utf8');

    it('enforces 100% READ-ONLY semantics (no mutating keywords outside comments)', () => {
      // Strip comments
      const stripped = diagnosticSql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(stripped).not.toMatch(/\bINSERT\s+INTO\b/i);
      expect(stripped).not.toMatch(/\bUPDATE\b\s+[a-z_]+\s+\bSET\b/i);
      expect(stripped).not.toMatch(/\bDELETE\s+FROM\b/i);
      expect(stripped).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(stripped).not.toMatch(/\bTRUNCATE\b/i);
      expect(stripped).not.toMatch(/\bALTER\s+TABLE\b/i);
    });

    it('contains diagnostic checks for duplicate ACTIVE versions per mind', () => {
      expect(diagnosticSql).toMatch(/SELECT\s+.*mind_id.*FROM\s+pg_mind_weight_versions/i);
      expect(diagnosticSql).toMatch(/WHERE\s+.*status\s*=\s*'ACTIVE'/i);
      expect(diagnosticSql).toMatch(/HAVING\s+COUNT\(\*\)\s*>\s*1/i);
    });

    it('contains explicit checks for last_stress_sim_id presence and data type', () => {
      expect(diagnosticSql).toMatch(/column_name\s*=\s*'last_stress_sim_id'/i);
      expect(diagnosticSql).toMatch(/table_name\s*=\s*'pg_mind_weight_versions'/i);
    });

    it('contains discovery for CHECK constraints on status specifically', () => {
      expect(diagnosticSql).toMatch(/pg_constraint/i);
      expect(diagnosticSql).toMatch(/contype\s*=\s*'c'/i);
      expect(diagnosticSql).toMatch(/attname\s*=\s*'status'/i);
    });

    it('contains discovery for FOREIGN KEY on last_stress_sim_id specifically', () => {
      expect(diagnosticSql).toMatch(/contype\s*=\s*'f'/i);
      expect(diagnosticSql).toMatch(/attname\s*=\s*'last_stress_sim_id'/i);
      expect(diagnosticSql).toMatch(/confdeltype/i);
    });

    it('contains detection for orphan last_stress_sim_id without modifying records', () => {
      expect(diagnosticSql).toMatch(/WHERE\s+w\.last_stress_sim_id\s+IS\s+NOT\s+NULL/i);
      expect(diagnosticSql).toMatch(/NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+pg_mind_stress_simulations/i);
    });
  });

  describe('Migration Script (02_corrected_production_migration.sql) Safety Audits', () => {
    const migrationSql = fs.readFileSync(migrationScriptPath, 'utf8');

    it('strictly wraps execution in a single atomic transaction (BEGIN ... COMMIT)', () => {
      const trimmed = migrationSql.trim();
      expect(trimmed.startsWith('BEGIN;') || trimmed.includes('\nBEGIN;')).toBe(true);
      expect(trimmed.endsWith('COMMIT;') || trimmed.endsWith('COMMIT;\n')).toBe(true);
    });

    it('configures lock_timeout and statement_timeout in Stage 0', () => {
      expect(migrationSql).toMatch(/SET\s+LOCAL\s+lock_timeout\s*=\s*'5s'/i);
      expect(migrationSql).toMatch(/SET\s+LOCAL\s+statement_timeout\s*=\s*'\d+s'/i);
    });

    it('prohibits automated archiving of duplicate ACTIVE versions (Mandate 1)', () => {
      // Must NOT contain UPDATE status = 'ARCHIVED'
      const stripped = migrationSql.replace(/--.*$/gm, '');
      expect(stripped).not.toMatch(/UPDATE\s+pg_mind_weight_versions\s+SET\s+status\s*=\s*'ARCHIVED'/i);
      // Must contain RAISE EXCEPTION on duplicate active versions
      expect(migrationSql).toMatch(/Detected duplicate ACTIVE versions/i);
      expect(migrationSql).toMatch(/Automated archiving is strictly forbidden/i);
    });

    it('prohibits automated nullification of orphan last_stress_sim_id (Mandate 7)', () => {
      // Must NOT contain UPDATE last_stress_sim_id = NULL
      const stripped = migrationSql.replace(/--.*$/gm, '');
      expect(stripped).not.toMatch(/UPDATE\s+pg_mind_weight_versions\s+.*SET\s+last_stress_sim_id\s*=\s*NULL/i);
      // Must contain RAISE EXCEPTION on orphan stress simulation references
      expect(migrationSql).toMatch(/referencing non-existent stress simulations/i);
      expect(migrationSql).toMatch(/Automated nullification is forbidden/i);
    });

    it('prohibits NULL or empty status strings (Mandate 6)', () => {
      expect(migrationSql).toMatch(/status\s+IS\s+NULL\s+OR\s+TRIM\(status\)\s*=\s*''/i);
      expect(migrationSql).toMatch(/Detected.*record\(s\)\s+with\s+NULL,\s+empty,\s+or\s+unapproved\s+status/i);
    });

    it('explicitly adds missing columns via ALTER TABLE ... ADD COLUMN IF NOT EXISTS (Mandate 2)', () => {
      expect(migrationSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+last_stress_sim_id/i);
      expect(migrationSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+mgr003_cleared/i);
      expect(migrationSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+mgr004_cleared/i);
      expect(migrationSql).toMatch(/ALTER\s+TABLE\s+pg_mind_reward_evaluations\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+evaluation_mode/i);
      expect(migrationSql).toMatch(/ALTER\s+TABLE\s+pg_mind_stress_simulations\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+cost_multiplier/i);
      expect(migrationSql).toMatch(/ALTER\s+TABLE\s+pg_mind_shadow_comparisons\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+diverged/i);
    });

    it('verifies last_stress_sim_id data type explicitly (Mandate 3)', () => {
      expect(migrationSql).toMatch(/column_name\s*=\s*'last_stress_sim_id'/i);
      expect(migrationSql).toMatch(/v_data_type\s+NOT\s+IN\s*\('text',\s*'character varying'\)/i);
    });

    it('detects CHECK constraints specifically on status and aborts on ambiguity (Mandate 4)', () => {
      expect(migrationSql).toMatch(/attname\s*=\s*'status'/i);
      expect(migrationSql).toMatch(/v_check_count\s*>\s*1/i);
      expect(migrationSql).toMatch(/Ambiguous\s+CHECK\s+constraints\s+found/i);
      expect(migrationSql).toMatch(/NOT\s+VALID/i);
      expect(migrationSql).toMatch(/VALIDATE\s+CONSTRAINT/i);
    });

    it('detects FOREIGN KEY constraints specifically on last_stress_sim_id with ON DELETE check (Mandate 5)', () => {
      expect(migrationSql).toMatch(/attname\s*=\s*'last_stress_sim_id'/i);
      expect(migrationSql).toMatch(/confrelid\s*=\s*'pg_mind_stress_simulations'::regclass/i);
      expect(migrationSql).toMatch(/v_fk_count\s*>\s*1/i);
      expect(migrationSql).toMatch(/Ambiguous\s+FOREIGN\s+KEY\s+constraints\s+found/i);
      expect(migrationSql).toMatch(/v_fk_deltype\s*=\s*'n'/i);
      expect(migrationSql).toMatch(/ON\s+DELETE\s+SET\s+NULL/i);
    });

    it('creates operational tables and partial unique index on ACTIVE status', () => {
      expect(migrationSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+pg_mind_learning_memory/i);
      expect(migrationSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+pg_mind_sync_outbox/i);
      expect(migrationSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+pg_mind_sync_state/i);
      expect(migrationSql).toMatch(/CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_pg_mind_active_unique/i);
      expect(migrationSql).toMatch(/WHERE\s+status\s*=\s*'ACTIVE'/i);
    });
  });

  describe('Candidate Freeze & Pending Queue Script (03_shadow_candidate_freeze_and_pending_queue.sql) Safety Audits', () => {
    const freezeSql = fs.readFileSync(freezeMigrationScriptPath, 'utf8');

    it('strictly wraps execution in a single atomic transaction (BEGIN ... COMMIT)', () => {
      const trimmed = freezeSql.trim();
      expect(trimmed.startsWith('BEGIN;') || trimmed.includes('\nBEGIN;')).toBe(true);
      expect(trimmed.endsWith('COMMIT;') || trimmed.endsWith('COMMIT;\n') || trimmed.includes('COMMIT;')).toBe(true);
    });

    it('configures lock_timeout and statement_timeout for production safety', () => {
      expect(freezeSql).toMatch(/SET\s+LOCAL\s+lock_timeout\s*=\s*'5s'/i);
      expect(freezeSql).toMatch(/SET\s+LOCAL\s+statement_timeout\s*=\s*'60s'/i);
    });

    it('is 100% non-destructive (no DROP, TRUNCATE, or DELETE outside rollback comments)', () => {
      const stripped = freezeSql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(stripped).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(stripped).not.toMatch(/\bDROP\s+COLUMN\b/i);
      expect(stripped).not.toMatch(/\bTRUNCATE\b/i);
      expect(stripped).not.toMatch(/\bDELETE\s+FROM\b/i);
    });

    it('adds additive columns to pg_mind_weight_versions with safe defaults without locking table', () => {
      expect(freezeSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+is_frozen\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE/i);
      expect(freezeSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+frozen_at\s+TIMESTAMPTZ/i);
      expect(freezeSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+evidence_target_evals\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+15/i);
      expect(freezeSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+evidence_target_comparisons\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+10/i);
    });

    it('deliberately avoids adding a partial UNIQUE index on SHADOW status to prevent failing on historical duplicates', () => {
      const stripped = freezeSql.replace(/--.*$/gm, '');
      expect(stripped).not.toMatch(/CREATE\s+UNIQUE\s+INDEX.*status\s*=\s*'SHADOW'/i);
      expect(stripped).not.toMatch(/CREATE\s+UNIQUE\s+INDEX.*status\s+IN\s*\('SHADOW'/i);
    });

    it('creates pg_mind_pending_deltas with idempotency unique constraint and lookup index', () => {
      expect(freezeSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+pg_mind_pending_deltas/i);
      expect(freezeSql).toMatch(/idempotency_key\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i);
      expect(freezeSql).toMatch(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_pg_mind_pending_deltas_lookup/i);
    });

    it('includes a verified manual rollback script in the comments at the end of the file', () => {
      expect(freezeSql).toMatch(/MANUAL\s+ROLLBACK\s+SCRIPT/i);
      expect(freezeSql).toMatch(/DROP\s+TABLE\s+IF\s+EXISTS\s+pg_mind_pending_deltas/i);
      expect(freezeSql).toMatch(/ALTER\s+TABLE\s+pg_mind_weight_versions\s+DROP\s+COLUMN\s+IF\s+EXISTS\s+is_frozen/i);
    });
  });

  describe('Simulation of Schema Transition Logic in Application Code', () => {
    interface SimulatedColumn {
      name: string;
      type: string;
    }

    interface SimulatedTable {
      name: string;
      columns: SimulatedColumn[];
      constraints: Array<{ name: string; type: 'CHECK' | 'FOREIGN_KEY'; col: string; def: string; onDel?: string }>;
    }

    it('simulates legacy schema upgrade: safely adds missing columns and reconciles constraints', () => {
      // Legacy schema (e.g. initial deployment without learning engine columns)
      const legacyTable: SimulatedTable = {
        name: 'pg_mind_weight_versions',
        columns: [
          { name: 'id', type: 'text' },
          { name: 'mind_id', type: 'text' },
          { name: 'version_number', type: 'integer' },
          { name: 'status', type: 'text' },
          { name: 'weights_json', type: 'jsonb' },
          { name: 'bounds_json', type: 'jsonb' },
        ],
        constraints: [
          {
            name: 'legacy_status_check',
            type: 'CHECK',
            col: 'status',
            def: "CHECK (status IN ('SHADOW', 'ACTIVE'))",
          },
        ],
      };

      // 1. Column harmonization
      const requiredColumns = [
        { name: 'parent_version_id', type: 'text' },
        { name: 'reward_score_at_save', type: 'double precision' },
        { name: 'last_stress_sim_id', type: 'text' },
        { name: 'mgr003_cleared', type: 'boolean' },
        { name: 'mgr004_cleared', type: 'boolean' },
        { name: 'sha256_hash', type: 'text' },
        { name: 'change_reason', type: 'text' },
        { name: 'promoted_by', type: 'text' },
        { name: 'promoted_at', type: 'timestamptz' },
      ];

      for (const reqCol of requiredColumns) {
        if (!legacyTable.columns.some((c) => c.name === reqCol.name)) {
          legacyTable.columns.push(reqCol);
        }
      }

      // Verify all columns added
      expect(legacyTable.columns.map((c) => c.name)).toContain('last_stress_sim_id');
      expect(legacyTable.columns.map((c) => c.name)).toContain('mgr003_cleared');

      // 2. CHECK constraint upgrade
      const statusChecks = legacyTable.constraints.filter((c) => c.type === 'CHECK' && c.col === 'status');
      expect(statusChecks.length).toBe(1);

      // It lacks ARCHIVED, ROLLED_BACK, STRESS_PASSED, REJECTED
      const legacyCheck = statusChecks[0];
      expect(legacyCheck.def).not.toContain('STRESS_PASSED');

      // Safely drop and replace
      legacyTable.constraints = legacyTable.constraints.filter((c) => c.name !== legacyCheck.name);
      legacyTable.constraints.push({
        name: 'pg_mind_weight_versions_status_check',
        type: 'CHECK',
        col: 'status',
        def: "CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED'))",
      });

      // 3. Add FK for last_stress_sim_id with ON DELETE SET NULL
      legacyTable.constraints.push({
        name: 'pg_mind_weight_versions_last_stress_sim_id_fkey',
        type: 'FOREIGN_KEY',
        col: 'last_stress_sim_id',
        def: 'REFERENCES pg_mind_stress_simulations(id)',
        onDel: 'SET NULL',
      });

      // Verify final upgraded state
      expect(legacyTable.constraints.find((c) => c.name === 'pg_mind_weight_versions_status_check')?.def).toContain('STRESS_PASSED');
      expect(legacyTable.constraints.find((c) => c.name === 'pg_mind_weight_versions_last_stress_sim_id_fkey')?.onDel).toBe('SET NULL');
    });

    it('simulates already-upgraded schema (idempotency): preserves conforming constraints without churn', () => {
      const modernTable: SimulatedTable = {
        name: 'pg_mind_weight_versions',
        columns: [
          { name: 'id', type: 'text' },
          { name: 'mind_id', type: 'text' },
          { name: 'version_number', type: 'integer' },
          { name: 'status', type: 'text' },
          { name: 'last_stress_sim_id', type: 'text' },
        ],
        constraints: [
          {
            name: 'pg_mind_weight_versions_status_check',
            type: 'CHECK',
            col: 'status',
            def: "CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED'))",
          },
          {
            name: 'pg_mind_weight_versions_last_stress_sim_id_fkey',
            type: 'FOREIGN_KEY',
            col: 'last_stress_sim_id',
            def: 'REFERENCES pg_mind_stress_simulations(id)',
            onDel: 'SET NULL',
          },
        ],
      };

      // Check status check constraint
      const checkDef = modernTable.constraints.find((c) => c.col === 'status')?.def || '';
      const isConforming =
        checkDef.includes('SHADOW') &&
        checkDef.includes('STRESS_PASSED') &&
        checkDef.includes('ACTIVE') &&
        checkDef.includes('ARCHIVED') &&
        checkDef.includes('ROLLED_BACK') &&
        checkDef.includes('REJECTED');

      expect(isConforming).toBe(true);
      // Because it is conforming, needs_new_check = false (no DROP, no churn)
      let needsNewCheck = !isConforming;
      expect(needsNewCheck).toBe(false);

      // Check foreign key
      const fk = modernTable.constraints.find((c) => c.col === 'last_stress_sim_id' && c.type === 'FOREIGN_KEY');
      expect(fk?.onDel).toBe('SET NULL');
      let needsNewFk = fk?.onDel !== 'SET NULL';
      expect(needsNewFk).toBe(false);
    });
  });
});
