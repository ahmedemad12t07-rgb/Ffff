import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { runPostgresInternalSelfTest } from '../postgresSelfTest.ts';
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

function buildTestSqliteDb(): Database.Database {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE emp006_events (id TEXT PRIMARY KEY, label TEXT);
    CREATE TABLE pg_mind_weight_versions (id TEXT PRIMARY KEY, mind_id TEXT, status TEXT);
    CREATE TABLE pg_mind_reward_evaluations (id TEXT PRIMARY KEY, mind_id TEXT);
    CREATE TABLE pg_mind_shadow_comparisons (id TEXT PRIMARY KEY, mind_id TEXT);
    CREATE TABLE pg_mind_pending_deltas (id TEXT PRIMARY KEY, mind_id TEXT, status TEXT);
    CREATE TABLE pg_mind_sync_outbox (id TEXT PRIMARY KEY, status TEXT);
  `);
  sqlite.prepare(`INSERT INTO emp006_events VALUES ('E1', 'Liquidity sweep')`).run();
  for (const mind of ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007']) {
    sqlite.prepare(`INSERT INTO pg_mind_weight_versions VALUES (?, ?, 'ACTIVE')`).run(`W-${mind}`, mind);
    sqlite.prepare(`INSERT INTO pg_mind_reward_evaluations VALUES (?, ?)`).run(`EV-${mind}`, mind);
    sqlite.prepare(`INSERT INTO pg_mind_shadow_comparisons VALUES (?, ?)`).run(`SC-${mind}`, mind);
  }
  sqlite.prepare(`INSERT INTO pg_mind_sync_outbox VALUES ('OB-1', 'SYNCED')`).run();
  return sqlite;
}

function buildMockPgPool(opts: {
  tables: string[];
  coreStateSettings?: Array<{ key: string }>;
  extendedPayload?: Record<string, unknown>;
  includeExtended?: boolean;
}): Pool {
  const tempStore = new Map<number, string>();
  let released = false;

  const clientQuery = async (sql: string, params: unknown[] = []) => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    if (/^SELECT current_database\(\)/i.test(clean)) {
      return { rows: [{ db: 'supreme_gold_prod', server_time: '2026-12-20T02:00:00.000Z' }] };
    }
    if (/^(BEGIN|COMMIT|ROLLBACK|CREATE TEMP TABLE)/i.test(clean)) {
      if (/^ROLLBACK/i.test(clean)) tempStore.clear();
      return { rows: [] };
    }
    if (/^INSERT INTO _sg_internal_pg_probe/i.test(clean)) {
      tempStore.set(Number(params[0]), String(params[1]));
      return { rows: [] };
    }
    if (/^SELECT probe_note FROM _sg_internal_pg_probe/i.test(clean)) {
      const note = tempStore.get(Number(params[0]));
      return { rows: note !== undefined ? [{ probe_note: note }] : [] };
    }
    if (/information_schema\.tables/i.test(clean)) {
      return { rows: opts.tables.map((t) => ({ table_name: t })) };
    }
    if (/FROM pg_mind_sync_outbox WHERE status = 'PENDING'/i.test(clean)) {
      return { rows: [{ c: 0 }] };
    }
    if (/FROM pg_mind_sync_outbox WHERE status = 'FAILED'/i.test(clean)) {
      return { rows: [{ c: 0 }] };
    }
    if (/SELECT COUNT\(\*\)::int AS c FROM/i.test(clean)) {
      return { rows: [{ c: 5 }] };
    }
    if (/FROM pg_institution_snapshots WHERE snapshot_key/i.test(clean)) {
      const key = String(params[0]);
      if (key === 'CORE_STATE') {
        return {
          rows: [
            {
              payload_json: JSON.stringify({
                institution_settings: opts.coreStateSettings ?? [{ key: 'OFFLINE_BUILD_MODE' }],
              }),
            },
          ],
        };
      }
      if (key === EXTENDED_SNAPSHOT_KEY && opts.includeExtended !== false) {
        const gz = zlib.gzipSync(
          Buffer.from(
            JSON.stringify(opts.extendedPayload ?? { emp006_events: [{ id: 'E1', label: 'Liquidity sweep' }] }),
            'utf8'
          )
        );
        return {
          rows: [
            {
              updated_at: '2026-12-20T02:00:00.000Z',
              payload_json: JSON.stringify({
                format: 'gzip-base64-json-v1',
                tableCount: 1,
                totalRows: 1,
                data: gz.toString('base64'),
              }),
            },
          ],
        };
      }
      return { rows: [] };
    }
    return { rows: [] };
  };

  const client = {
    query: clientQuery,
    release: () => {
      released = true;
    },
  } as unknown as PoolClient;

  return {
    connect: async () => client,
    query: clientQuery,
    get released() {
      return released;
    },
  } as unknown as Pool;
}

describe('PostgreSQL Internal Self-Test Suite', () => {
  it('passes completely when PostgreSQL is connected, all 32 tables exist, read/write/rollback works, secrets are excluded, and all 6 minds are active', async () => {
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'test-session-secret-value-at-least-32-chars';
    const sqlite = buildTestSqliteDb();
    try {
      const pool = buildMockPgPool({ tables: ALL_32_PG_TABLES });
      const report = await runPostgresInternalSelfTest(sqlite, pool);

      expect(report.overallOk).toBe(true);
      expect(report.blockers).toEqual([]);
      expect(report.postgresql.connected).toBe(true);
      expect(report.postgresql.readWriteRollbackVerified).toBe(true);
      expect(report.postgresql.missingPgTables).toEqual([]);
      expect(report.postgresql.coreStateHasSensitiveKeys).toBe(false);
      expect(report.postgresql.extendedSnapshot.present).toBe(true);
      expect(report.postgresql.extendedSnapshot.formatValid).toBe(true);
      expect(report.postgresql.extendedSnapshot.containsExcludedSecretTables).toBe(false);
      expect(report.postgresql.extendedSnapshot.compatibleTables).toBe(1);
      expect(report.postgresql.extendedSnapshot.compatibleRows).toBe(1);
      expect(report.sqlite.activeMindsCount).toBe(6);
    } finally {
      sqlite.close();
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it('never treats SQLite as a substitute when PostgreSQL is unavailable', async () => {
    const sqlite = buildTestSqliteDb();
    try {
      const report = await runPostgresInternalSelfTest(sqlite, null);
      expect(report.overallOk).toBe(false);
      expect(report.postgresql.connected).toBe(false);
      expect(report.postgresql.readWriteRollbackVerified).toBe(false);
      expect(report.blockers.some((b) => /PostgreSQL pool is unavailable/i.test(b))).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it('flags missing Migration 03 table and leaked secrets inside CORE_STATE or extended snapshot', async () => {
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'test-session-secret-value-at-least-32-chars';
    const sqlite = buildTestSqliteDb();
    try {
      const pool = buildMockPgPool({
        tables: ALL_32_PG_TABLES.filter((t) => t !== 'pg_mind_pending_deltas'),
        coreStateSettings: [{ key: 'internal_session_signing_key' }],
        extendedPayload: {
          emp006_events: [{ id: 'E1', label: 'ok' }],
          institution_settings: [{ key: 'deriv_api_token' }],
        },
      });
      const report = await runPostgresInternalSelfTest(sqlite, pool);
      expect(report.overallOk).toBe(false);
      expect(report.postgresql.missingPgTables).toEqual(['pg_mind_pending_deltas']);
      expect(report.postgresql.coreStateHasSensitiveKeys).toBe(true);
      expect(report.postgresql.extendedSnapshot.containsExcludedSecretTables).toBe(true);
    } finally {
      sqlite.close();
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });
});
