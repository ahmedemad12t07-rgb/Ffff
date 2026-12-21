import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  acquireSyncLock,
  applyMigration03Safely,
  decodeAndValidateSafeSyncBundle,
  exportSafeSyncBundle,
  importSafeBundleResumably,
  releaseSyncLock,
  runBackupAndCheckInPostgres,
  SAFE_SYNC_BUNDLE_FORMAT,
} from '../adminSyncManager.ts';
import { EXTENDED_SNAPSHOT_KEY } from '../postgresStore.ts';

const ALL_32_PG_TABLES = [
  'pg_accounts',
  'pg_audit_logs',
  'pg_autonomous_cycles',
  'pg_decisions',
  'pg_institution_snapshots',
  'pg_institution_transactions',
  'pg_institution_users',
  'pg_market_data',
  'pg_mind_challenger_reviews',
  'pg_mind_drift_events',
  'pg_mind_learning_memory',
  'pg_mind_pending_deltas',
  'pg_mind_reward_evaluations',
  'pg_mind_shadow_comparisons',
  'pg_mind_stress_simulations',
  'pg_mind_sync_outbox',
  'pg_mind_sync_state',
  'pg_mind_validation_runs',
  'pg_mind_weight_versions',
  'pg_opportunities',
  'pg_orders',
  'pg_positions',
  'pg_risk_events',
  'pg_risk_profiles',
  'pg_strategies',
  'pg_strategy_versions',
  'pg_system_events',
  'pg_trading_session_operations',
  'pg_trading_session_reports',
  'pg_trading_sessions',
  'pg_user_sessions',
  'pg_user_workspace_state',
];

function createSqliteFixture(): Database.Database {
  const s = new Database(':memory:');
  s.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, password_hash TEXT);
    CREATE TABLE user_sessions (id TEXT PRIMARY KEY, token_hash TEXT);
    CREATE TABLE institution_settings (key TEXT PRIMARY KEY, value_json TEXT);
    CREATE TABLE emp006_events (id TEXT PRIMARY KEY, label TEXT NOT NULL);
    CREATE TABLE mgr4_audit_entries (id TEXT PRIMARY KEY, note TEXT NOT NULL);
    CREATE TRIGGER trg_mgr4_no_update BEFORE UPDATE ON mgr4_audit_entries
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
    CREATE TABLE pg_mind_stress_simulations (
      id TEXT PRIMARY KEY, mind_id TEXT, candidate_version_id TEXT, scenario_code TEXT,
      scenario_label TEXT, passed INTEGER, worst_drawdown_pct REAL, worst_loss_usd REAL,
      risk_cap_breached INTEGER, cost_multiplier REAL, provenance TEXT, details_json TEXT, created_at TEXT
    );
    CREATE TABLE pg_mind_weight_versions (
      id TEXT PRIMARY KEY, mind_id TEXT, version_number INTEGER, parent_version_id TEXT,
      status TEXT, lifecycle_state TEXT, validation_run_id TEXT, challenger_verdict TEXT,
      challenger_run_id TEXT, drift_state TEXT, provenance TEXT, weights_json TEXT, bounds_json TEXT,
      reward_score_at_save REAL, last_stress_sim_id TEXT, mgr003_cleared INTEGER, mgr004_cleared INTEGER,
      is_frozen INTEGER, frozen_at TEXT, evidence_target_evals INTEGER, evidence_target_comparisons INTEGER,
      sha256_hash TEXT, change_reason TEXT, promoted_by TEXT, created_at TEXT, promoted_at TEXT
    );
    CREATE TABLE pg_mind_reward_evaluations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_ref_id TEXT NOT NULL,
      weight_version_id TEXT,
      evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW',
      reward_points REAL NOT NULL,
      penalty_points REAL NOT NULL,
      net_score REAL NOT NULL,
      outcome_pnl REAL,
      regime_label TEXT,
      metrics_json TEXT NOT NULL,
      component_scores_json TEXT DEFAULT '{}',
      outcome_classification TEXT,
      causal_attribution_weight REAL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE pg_mind_shadow_comparisons (
      id TEXT PRIMARY KEY, mind_id TEXT, active_version_id TEXT, shadow_version_id TEXT,
      cycle_id TEXT, active_decision TEXT, shadow_decision TEXT, active_confidence REAL,
      shadow_confidence REAL, active_score REAL, shadow_score REAL, delta_score REAL,
      outcome_label TEXT, details_json TEXT, created_at TEXT
    );
    CREATE TABLE pg_mind_sync_outbox (
      id TEXT PRIMARY KEY, event_type TEXT, aggregate_id TEXT, payload_json TEXT,
      status TEXT, attempts INTEGER, error_message TEXT, created_at TEXT, processed_at TEXT
    );
    CREATE TABLE pg_mind_sync_state (
      id TEXT PRIMARY KEY, state_key TEXT UNIQUE, last_synced_at TEXT, sync_metadata TEXT, updated_at TEXT
    );
  `);
  return s;
}

function createMockPgPool(opts?: { migration03Applied?: boolean }) {
  const snapshots = new Map<string, { payload_json: string; updated_at: string }>();
  const outboxMirror = new Map<string, { status: string; processed_at: string | null }>();
  const memoryEvents = new Set<string>();
  const tempProbe = new Map<number, string>();
  let migration03Applied = opts?.migration03Applied ?? true;
  let migrationSqlExecuted = 0;

  const query = async (sql: string, params: unknown[] = []) => {
    const clean = sql.replace(/\s+/g, ' ').trim();

    if (/SELECT current_database\(\)/i.test(clean)) {
      return { rows: [{ db: 'supreme_gold_test', server_time: '2026-12-20T02:00:00.000Z' }] };
    }
    if (/CREATE TABLE IF NOT EXISTS pg_mind_pending_deltas/i.test(clean)) {
      migrationSqlExecuted += 1;
      migration03Applied = true;
      return { rows: [] };
    }
    if (/has_pending_deltas/i.test(clean)) {
      return {
        rows: [
          {
            has_pending_deltas: migration03Applied,
            has_is_frozen: migration03Applied,
            has_frozen_at: migration03Applied,
          },
        ],
      };
    }
    if (/information_schema\.tables/i.test(clean)) {
      const list = migration03Applied
        ? ALL_32_PG_TABLES
        : ALL_32_PG_TABLES.filter((t) => t !== 'pg_mind_pending_deltas');
      return { rows: list.map((t) => ({ table_name: t })) };
    }
    if (/^(BEGIN|COMMIT|ROLLBACK|CREATE TEMP TABLE)/i.test(clean)) {
      if (/^ROLLBACK/i.test(clean)) tempProbe.clear();
      return { rows: [] };
    }
    if (/^INSERT INTO _sg_internal_pg_probe/i.test(clean)) {
      tempProbe.set(Number(params[0]), String(params[1]));
      return { rows: [] };
    }
    if (/^SELECT probe_note FROM _sg_internal_pg_probe/i.test(clean)) {
      return { rows: tempProbe.has(Number(params[0])) ? [{ probe_note: tempProbe.get(Number(params[0])) }] : [] };
    }
    if (/SELECT snapshot_key, updated_at, length/i.test(clean)) {
      return { rows: [] };
    }
    if (/INSERT INTO pg_institution_snapshots/i.test(clean)) {
      const key = String(params[0]);
      const payload_json = String(params[1]);
      const updated_at = String(params[2]);
      snapshots.set(key, { payload_json, updated_at });
      return { rows: [] };
    }
    if (/SELECT payload_json.*FROM pg_institution_snapshots WHERE snapshot_key/i.test(clean)) {
      const key = String(params[0]);
      const found = snapshots.get(key);
      return { rows: found ? [found] : [] };
    }
    if (/INSERT INTO pg_mind_learning_memory/i.test(clean)) {
      memoryEvents.add(String(params[0]));
      return { rows: [] };
    }
    if (/INSERT INTO pg_mind_sync_outbox/i.test(clean)) {
      outboxMirror.set(String(params[0]), { status: 'PROCESSED', processed_at: String(params[6] || '') });
      return { rows: [] };
    }
    if (/FROM pg_mind_sync_outbox WHERE status = 'PENDING'/i.test(clean)) {
      return { rows: [{ c: 0 }] };
    }
    if (/FROM pg_mind_sync_outbox WHERE status = 'FAILED'/i.test(clean)) {
      return { rows: [{ c: 0 }] };
    }
    if (/SELECT COUNT\(\*\)::int AS c FROM/i.test(clean)) {
      return { rows: [{ c: 1 }] };
    }
    return { rows: [] };
  };

  const client = {
    query,
    release: () => undefined,
  } as unknown as PoolClient;

  return {
    pool: { connect: async () => client, query } as unknown as Pool,
    snapshots,
    outboxMirror,
    memoryEvents,
    getMigrationSqlExecuted: () => migrationSqlExecuted,
  };
}

describe('Android-Safe Admin Initial Sync Manager', () => {
  it('exports a secret-free gzipped bundle, validates SHA-256 integrity, and rejects smuggled secret tables', () => {
    const src = createSqliteFixture();
    try {
      src.prepare(`INSERT INTO users VALUES ('U1', 'owner@example.com', 'hash')`).run();
      src.prepare(`INSERT INTO user_sessions VALUES ('S1', 'tok-hash')`).run();
      src.prepare(`INSERT INTO institution_settings VALUES ('internal_session_signing_key', '"super-secret"')`).run();
      src.prepare(`INSERT INTO institution_settings VALUES ('deriv_api_token', '"deriv-secret"')`).run();
      src.prepare(`INSERT INTO emp006_events VALUES ('E1', 'Sweep 1')`).run();
      src.prepare(`INSERT INTO mgr4_audit_entries VALUES ('A1', 'Audit 1')`).run();

      const exported = exportSafeSyncBundle(src, { id: 'U1', roleId: 'SUPER ADMIN' });
      const raw = zlib.gunzipSync(exported.gzipBuffer).toString('utf8');

      expect(raw).not.toContain('super-secret');
      expect(raw).not.toContain('deriv-secret');
      expect(raw).not.toContain('owner@example.com');
      expect(raw).not.toContain('tok-hash');
      expect(exported.meta.extendedTableCount).toBe(2);
      expect(exported.meta.extendedRowCount).toBe(2);

      const valid = decodeAndValidateSafeSyncBundle(exported.bundleBase64, exported.payloadSha256);
      expect(valid.payload.format).toBe(SAFE_SYNC_BUNDLE_FORMAT);

      // Tampered SHA-256 must fail
      expect(() =>
        decodeAndValidateSafeSyncBundle(exported.bundleBase64, '0'.repeat(64))
      ).toThrow(/SHA-256/);

      // Smuggled excluded table must fail
      const smuggled = zlib.gzipSync(
        Buffer.from(
          JSON.stringify({
            format: SAFE_SYNC_BUNDLE_FORMAT,
            exportedAt: new Date().toISOString(),
            exportedByUserId: 'U1',
            exportedByRole: 'SUPER ADMIN',
            extendedTables: { institution_settings: [{ key: 'deriv_api_token', value_json: '"x"' }] },
            mindTables: {},
            outboxPendingRows: [],
            meta: exported.meta,
          })
        )
      ).toString('base64');
      expect(() => decodeAndValidateSafeSyncBundle(smuggled)).toThrow(/غير مسموح باستيراده/);
    } finally {
      src.close();
    }
  });

  it('verifies backup read-back, applies Migration 03 idempotently, and drains outbox resumingly with zero duplicates or data loss', async () => {
    const src = createSqliteFixture();
    const dst = createSqliteFixture();
    try {
      src.prepare(`INSERT INTO emp006_events VALUES ('E1', 'Sweep 1')`).run();
      src.prepare(`INSERT INTO mgr4_audit_entries VALUES ('A1', 'Immutable row')`).run();
      for (let i = 1; i <= 5; i++) {
        src
          .prepare(
            `INSERT INTO pg_mind_sync_outbox VALUES (?, 'MIND_MEMORY_SAVED', ?, ?, 'PENDING', 0, NULL, ?, NULL)`
          )
          .run(
            `OB-${i}`,
            `MEM-${i}`,
            JSON.stringify({
              id: `MEM-${i}`,
              mindId: 'CEO-001',
              memoryType: 'TEST',
              lessonText: `Lesson ${i}`,
              createdAt: `2026-12-20T00:00:0${i}.000Z`,
            }),
            `2026-12-20T00:00:0${i}.000Z`
          );
      }

      const mock = createMockPgPool({ migration03Applied: false });

      // Backup step verifies read-back SHA-256
      const backup = await runBackupAndCheckInPostgres(dst, { id: 'U1', roleId: 'SUPER ADMIN' }, mock.pool);
      expect(backup.ok).toBe(true);
      expect(backup.backupKey).toMatch(/^PRE_SYNC_BACKUP_/);
      expect(backup.backupSha256).toHaveLength(64);

      // Import refuses before Migration 03
      const exported = exportSafeSyncBundle(src, { id: 'U1', roleId: 'SUPER ADMIN' });
      const refused = await importSafeBundleResumably(
        dst,
        { stage: 'IMPORT_BUNDLE', bundleBase64: exported.bundleBase64, expectedSha256: exported.payloadSha256 },
        mock.pool
      );
      expect(refused.ok).toBe(false);
      expect(refused.error).toMatch(/Migration 03/);

      // Migration 03 applies once, then skips idempotently on second call
      const mig1 = await applyMigration03Safely(mock.pool);
      expect(mig1.ok).toBe(true);
      expect(mig1.alreadyApplied).toBe(false);
      expect(mock.getMigrationSqlExecuted()).toBe(1);

      const mig2 = await applyMigration03Safely(mock.pool);
      expect(mig2.ok).toBe(true);
      expect(mig2.alreadyApplied).toBe(true);
      expect(mock.getMigrationSqlExecuted()).toBe(1);

      // Preserve a newer row already present in destination (must NOT be overwritten)
      dst.prepare(`INSERT INTO emp006_events VALUES ('E1', 'Newer Render Row')`).run();

      // Stage 1: Import bundle twice (must be idempotent and keep newer row!)
      const imp1 = await importSafeBundleResumably(
        dst,
        { stage: 'IMPORT_BUNDLE', bundleBase64: exported.bundleBase64, expectedSha256: exported.payloadSha256 },
        mock.pool
      );
      expect(imp1.ok).toBe(true);
      expect(imp1.imported?.outboxRowsInserted).toBe(5);
      expect((dst.prepare(`SELECT label FROM emp006_events WHERE id = 'E1'`).get() as { label: string }).label).toBe(
        'Newer Render Row'
      );

      const imp2 = await importSafeBundleResumably(
        dst,
        { stage: 'IMPORT_BUNDLE', bundleBase64: exported.bundleBase64, expectedSha256: exported.payloadSha256 },
        mock.pool
      );
      expect(imp2.ok).toBe(true);
      expect(imp2.imported?.outboxRowsInserted).toBe(0);

      // Stage 2: Drain outbox + retry drain (zero duplicates, zero losses!)
      const drain1 = await importSafeBundleResumably(
        dst,
        { stage: 'DRAIN_OUTBOX', outboxBatchSize: 50 },
        mock.pool
      );
      expect(drain1.ok).toBe(true);
      expect(drain1.outbox?.processed).toBe(5);
      expect(drain1.outbox?.remainingPending).toBe(0);
      expect(drain1.outbox?.done).toBe(true);
      expect(mock.memoryEvents.size).toBe(5);
      expect(mock.outboxMirror.size).toBe(5);

      const drainRetry = await importSafeBundleResumably(
        dst,
        { stage: 'DRAIN_OUTBOX', outboxBatchSize: 50 },
        mock.pool
      );
      expect(drainRetry.ok).toBe(true);
      expect(drainRetry.outbox?.processed).toBe(0);
      expect(mock.memoryEvents.size).toBe(5);
      expect(mock.snapshots.has(EXTENDED_SNAPSHOT_KEY)).toBe(false); // push happens in PUSH_AND_VERIFY
    } finally {
      src.close();
      dst.close();
    }
  });

  it('prevents concurrent execution with the mutex lock', () => {
    expect(acquireSyncLock('test-op', 'ADMIN-1')).toBe(true);
    expect(acquireSyncLock('other-op', 'ADMIN-2')).toBe(false);
    releaseSyncLock('wrong-op');
    expect(acquireSyncLock('other-op', 'ADMIN-2')).toBe(false);
    releaseSyncLock('test-op');
    expect(acquireSyncLock('other-op', 'ADMIN-2')).toBe(true);
    releaseSyncLock('other-op');
  });

  it('exports cleanly read-only against the actual local data/supreme_gold.db with zero secrets leaked', () => {
    const liveDb = new Database('data/supreme_gold.db', { readonly: true });
    try {
      const exported = exportSafeSyncBundle(liveDb, { id: 'AUDIT', roleId: 'SUPER ADMIN' });
      const raw = zlib.gunzipSync(exported.gzipBuffer).toString('utf8');
      const parsed = JSON.parse(raw) as {
        extendedTables: Record<string, unknown>;
        meta: { extendedTableCount: number; extendedRowCount: number; outboxPendingCount: number };
      };
      expect(parsed.extendedTables.users).toBeUndefined();
      expect(parsed.extendedTables.user_sessions).toBeUndefined();
      expect(parsed.extendedTables.password_resets).toBeUndefined();
      expect(parsed.extendedTables.institution_settings).toBeUndefined();
      expect(parsed.extendedTables.audit_logs).toBeUndefined();
      expect(parsed.extendedTables.agents).toBeDefined();
      expect(parsed.extendedTables.roles).toBeDefined();
      expect(parsed.extendedTables.permissions).toBeDefined();
      expect(raw).not.toContain('internal_session_signing_key');
      expect(raw).not.toContain('deriv_api_token');
      expect(exported.gzipBytes).toBeGreaterThan(50_000);
      expect(exported.gzipBytes).toBeLessThan(4 * 1024 * 1024);
      expect(parsed.meta.extendedTableCount).toBeGreaterThan(50);
      expect(parsed.meta.outboxPendingCount).toBeGreaterThanOrEqual(0);
    } finally {
      liveDb.close();
    }
  });
});
