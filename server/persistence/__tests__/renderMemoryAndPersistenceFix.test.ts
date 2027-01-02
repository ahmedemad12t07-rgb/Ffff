import Database from 'better-sqlite3';
import type { Pool } from 'pg';
import { describe, expect, it, afterEach } from 'vitest';
import { getRuntimeComputeProfile } from '../../utils/runtimeProfile.ts';
import {
  clearDukascopyArchiveCache,
  getDukascopyArchiveInventorySummary,
  loadDukascopyBidAskArchive,
} from '../../engines/dukascopyArchiveAdapter.ts';
import {
  registerMasterCycleInFlightProbe,
  runBoundedResearchCycle,
  runResearchSchedulerTick,
  getResearchSchedulerStatus,
} from '../../engines/strategicResearchOrchestrator.ts';
import {
  hydrateFromPostgresOnDemand,
  pushInstitutionSnapshotToPostgres,
} from '../postgresStore.ts';

function createAuthTestSqliteDb(): Database.Database {
  const testDb = new Database(':memory:');
  testDb.pragma('foreign_keys = ON');
  testDb.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role_id TEXT NOT NULL,
      status TEXT NOT NULL,
      firebase_uid TEXT,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE TABLE user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      refresh_token_hash TEXT UNIQUE NOT NULL,
      access_jti TEXT NOT NULL,
      remember_me INTEGER NOT NULL DEFAULT 1,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE user_workspace_state (
      user_id TEXT PRIMARY KEY,
      last_page TEXT NOT NULL DEFAULT 'dashboard',
      active_filters_json TEXT NOT NULL DEFAULT '{}',
      draft_state_json TEXT NOT NULL DEFAULT '{}',
      preferences_json TEXT NOT NULL DEFAULT '{}',
      last_transaction_id TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE institution_transactions (
      id TEXT PRIMARY KEY, user_id TEXT, user_email TEXT, user_role TEXT, tx_type TEXT, symbol TEXT,
      title TEXT, summary TEXT, payload_json TEXT, status TEXT, page_context TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE trading_sessions (
      id TEXT PRIMARY KEY, user_id TEXT, user_email TEXT, account_ref TEXT, symbol TEXT, mode TEXT,
      opening_balance REAL, current_balance REAL, closing_balance REAL, realized_pnl REAL,
      operations_count INTEGER, status TEXT, opened_at TEXT, closed_at TEXT, notes TEXT,
      closing_report_id TEXT, updated_at TEXT
    );
    CREATE TABLE trading_session_operations (
      id TEXT PRIMARY KEY, session_id TEXT, user_id TEXT, side TEXT, symbol TEXT, volume REAL,
      entry_price REAL, exit_price REAL, pnl REAL, balance_after REAL, notes TEXT, status TEXT, created_at TEXT
    );
    CREATE TABLE trading_session_reports (
      id TEXT PRIMARY KEY, session_id TEXT, user_id TEXT, opening_balance REAL, closing_balance REAL,
      total_pnl REAL, total_operations INTEGER, buy_count INTEGER, sell_count INTEGER,
      summary_json TEXT, report_hash TEXT, created_at TEXT
    );
    CREATE TABLE strategies (id TEXT PRIMARY KEY);
    CREATE TABLE decisions (id TEXT PRIMARY KEY, created_at TEXT);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, created_at TEXT);
    CREATE TABLE memory_records (id TEXT PRIMARY KEY, created_at TEXT);
    CREATE TABLE institution_settings (key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT);
    CREATE TABLE accounts (id TEXT PRIMARY KEY);
    CREATE TABLE strategy_versions (id TEXT PRIMARY KEY);
    CREATE TABLE opportunities (id TEXT PRIMARY KEY);
    CREATE TABLE positions (id TEXT PRIMARY KEY);
    CREATE TABLE orders (id TEXT PRIMARY KEY);
    CREATE TABLE autonomous_cycles (id TEXT PRIMARY KEY);
    CREATE TABLE market_data (symbol TEXT, timeframe TEXT, ts INTEGER, data_source TEXT);
    CREATE TABLE risk_profiles (id TEXT PRIMARY KEY);
    CREATE TABLE risk_events (id TEXT PRIMARY KEY);
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, record_hash TEXT);
    CREATE TABLE system_events (id TEXT PRIMARY KEY);
  `);
  return testDb;
}

function createAuthMockPool() {
  const pgUsers = new Map<string, Record<string, unknown>>();
  const pgSessions = new Map<string, Record<string, unknown>>();
  const pgWorkspaces = new Map<string, Record<string, unknown>>();

  const query = async (sql: string, params: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>> }> => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    if (/^INSERT INTO pg_institution_users/i.test(clean)) {
      const [id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at] = params;
      const key = String(id);
      const existing = pgUsers.get(key);
      if (!existing) {
        pgUsers.set(key, { id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at });
      } else {
        pgUsers.set(key, {
          ...existing,
          email,
          full_name,
          password_hash,
          role_id,
          status,
          firebase_uid: firebase_uid ?? existing.firebase_uid,
          last_login_at: last_login_at ?? existing.last_login_at,
        });
      }
      return { rows: [] };
    }
    if (/^INSERT INTO pg_user_sessions/i.test(clean)) {
      const [
        id, user_id, refresh_token_hash, access_jti, remember_me,
        user_agent, expires_at, last_active_at, revoked_at, created_at,
      ] = params;
      const key = String(id);
      const existing = pgSessions.get(key);
      if (!existing) {
        pgSessions.set(key, {
          id, user_id, refresh_token_hash, access_jti, remember_me,
          user_agent, expires_at, last_active_at, revoked_at, created_at,
        });
      } else {
        const incomingNewer = String(last_active_at) >= String(existing.last_active_at);
        pgSessions.set(key, {
          ...existing,
          refresh_token_hash,
          access_jti: incomingNewer ? access_jti : existing.access_jti,
          expires_at: incomingNewer ? expires_at : existing.expires_at,
          last_active_at: incomingNewer ? last_active_at : existing.last_active_at,
          revoked_at: existing.revoked_at ?? revoked_at ?? null,
        });
      }
      return { rows: [] };
    }
    if (/^INSERT INTO pg_user_workspace_state/i.test(clean)) {
      const [user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at] = params;
      const key = String(user_id);
      const existing = pgWorkspaces.get(key);
      if (!existing || String(updated_at) >= String(existing.updated_at)) {
        pgWorkspaces.set(key, {
          user_id, last_page, active_filters_json, draft_state_json, preferences_json,
          last_transaction_id: last_transaction_id ?? existing?.last_transaction_id ?? null,
          updated_at,
        });
      }
      return { rows: [] };
    }
    if (/^SELECT \* FROM pg_institution_users/i.test(clean)) return { rows: [...pgUsers.values()] };
    if (/^SELECT \* FROM pg_user_sessions/i.test(clean)) return { rows: [...pgSessions.values()] };
    if (/^SELECT \* FROM pg_user_workspace_state/i.test(clean)) return { rows: [...pgWorkspaces.values()] };
    return { rows: [] };
  };

  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, pgUsers, pgSessions, pgWorkspaces };
}

describe('Render 512MB Memory Fix & Restart Persistence Guarantees', () => {
  const originalNodeOptions = process.env.NODE_OPTIONS;
  const originalAllowUnsafe = process.env.ALLOW_UNSAFE_512MB_RESEARCH;
  const originalAllowLocalSched = process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER;

  afterEach(() => {
    if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = originalNodeOptions;
    if (originalAllowUnsafe === undefined) delete process.env.ALLOW_UNSAFE_512MB_RESEARCH;
    else process.env.ALLOW_UNSAFE_512MB_RESEARCH = originalAllowUnsafe;
    if (originalAllowLocalSched === undefined) delete process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER;
    else process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER = originalAllowLocalSched;
    registerMasterCycleInFlightProbe(null);
    clearDukascopyArchiveCache();
  });

  it('detects Render --max-old-space-size=400 as memory-constrained and disables Dukascopy RAM cache', () => {
    process.env.NODE_OPTIONS = '--max-old-space-size=400';
    const profile = getRuntimeComputeProfile();
    expect(profile.heapLimitMb).toBe(400);
    expect(profile.isMemoryConstrained512).toBe(true);
    expect(profile.recommendedDukascopyCacheTimeframes).toBe(0);
    expect(profile.recommendedDukascopyCacheBytes).toBe(0);
  });

  it('computes identical lightweight inventory summary without caching full bar arrays', () => {
    const summary = getDukascopyArchiveInventorySummary();
    const d1Summary = summary.find((s) => s.timeframe === 'D1');
    expect(d1Summary).toBeDefined();
    if (d1Summary) {
      const full = loadDukascopyBidAskArchive('D1', { useCache: false });
      expect(d1Summary.rawRows).toBe(full.report.rawRows);
      expect(d1Summary.validBarsCount).toBe(full.report.validBarsCount);
      expect(d1Summary.excludedDuplicateTs).toBe(full.report.excludedDuplicateTs);
      expect(d1Summary.outOfOrderSortedCount).toBe(full.report.outOfOrderSortedCount);
      expect(d1Summary.unexplainedGapsCount).toBe(full.report.unexplainedGapsCount);
      expect(d1Summary.spreadSummary.medianUsd).toBe(full.report.spreadSummary.medianUsd);
    }
  });

  it('blocks M15/M5 heavy local research and offloads scheduler ticks on 512MB hosts while honoring master cycle guard', async () => {
    process.env.NODE_OPTIONS = '--max-old-space-size=400';
    delete process.env.ALLOW_UNSAFE_512MB_RESEARCH;
    delete process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER;

    await expect(
      runBoundedResearchCycle({ timeframe: 'M15', batchSize: 1, useCache: false })
    ).rejects.toThrow(/MEMORY_GUARD_BLOCKED.*GitHub Actions/i);

    const schedStatus = getResearchSchedulerStatus();
    expect(schedStatus.offloadedToGitHubActions).toBe(true);

    const offloadTick = await runResearchSchedulerTick();
    expect(offloadTick.status).toBe('SKIPPED_OFFLOADED_TO_GITHUB_ACTIONS');

    registerMasterCycleInFlightProbe(() => true);
    const inFlightTick = await runResearchSchedulerTick();
    expect(inFlightTick.status).toBe('SKIPPED_MASTER_CYCLE_IN_FLIGHT');
  });

  it('backfills users/sessions/workspaces to Postgres and preserves session revocations monotonically on hydrate', async () => {
    const testDb = createAuthTestSqliteDb();
    const { pool, pgUsers, pgSessions, pgWorkspaces } = createAuthMockPool();

    // 1. Seed a user, active session, and workspace locally (simulating creation during a PG blip)
    testDb
      .prepare(
        `INSERT INTO users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
         VALUES ('USR-1', 'owner@example.com', 'Owner', 'hash1', 'SUPER ADMIN', 'ACTIVE', NULL, '2026-06-01T00:00:00.000Z', '2026-06-01T01:00:00.000Z')`
      )
      .run();
    testDb
      .prepare(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at)
         VALUES ('SES-1', 'USR-1', 'rhash-1', 'jti-1', 1, 'UA', '2026-07-01T00:00:00.000Z', '2026-06-01T01:00:00.000Z', NULL, '2026-06-01T00:00:00.000Z')`
      )
      .run();
    testDb
      .prepare(
        `INSERT INTO user_workspace_state (user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at)
         VALUES ('USR-1', 'trading', '{}', '{}', '{"theme":"dark"}', 'TX-1', '2026-06-01T01:00:00.000Z')`
      )
      .run();

    // Push snapshot -> should backfill user, session, and workspace into Postgres
    await pushInstitutionSnapshotToPostgres(testDb, pool);
    expect(pgUsers.has('USR-1')).toBe(true);
    expect(pgSessions.has('SES-1')).toBe(true);
    expect(pgWorkspaces.has('USR-1')).toBe(true);

    // 2. Simulate role/firebase_uid update, session revocation, and newer workspace state in Postgres
    pgUsers.set('USR-1', {
      ...pgUsers.get('USR-1')!,
      firebase_uid: 'fb-uid-99',
      last_login_at: '2026-06-02T00:00:00.000Z',
    });
    pgSessions.set('SES-1', {
      ...pgSessions.get('SES-1')!,
      access_jti: 'jti-2',
      last_active_at: '2026-06-02T00:00:00.000Z',
      revoked_at: '2026-06-02T00:05:00.000Z',
    });
    pgWorkspaces.set('USR-1', {
      ...pgWorkspaces.get('USR-1')!,
      last_page: 'risk',
      updated_at: '2026-06-02T00:10:00.000Z',
    });

    // Also simulate a conflicting local user with the same email under a different id (ephemeral race)
    pgUsers.set('USR-OTHER', {
      id: 'USR-OTHER',
      email: 'owner@example.com',
      full_name: 'Duplicate',
      password_hash: 'h2',
      role_id: 'VIEWER',
      status: 'ACTIVE',
      firebase_uid: null,
      created_at: '2026-06-03T00:00:00.000Z',
      last_login_at: null,
    });

    // Hydrate into the SAME populated DB (previously INSERT OR IGNORE dropped all updates!)
    const hyd = await hydrateFromPostgresOnDemand(testDb, pool);
    expect(hyd.hydrated).toBe(true);

    const userRow = testDb.prepare(`SELECT firebase_uid, last_login_at FROM users WHERE id = 'USR-1'`).get() as {
      firebase_uid: string | null;
      last_login_at: string;
    };
    expect(userRow.firebase_uid).toBe('fb-uid-99');
    expect(userRow.last_login_at).toBe('2026-06-02T00:00:00.000Z');

    const sessRow = testDb.prepare(`SELECT access_jti, revoked_at FROM user_sessions WHERE id = 'SES-1'`).get() as {
      access_jti: string;
      revoked_at: string | null;
    };
    expect(sessRow.access_jti).toBe('jti-2');
    expect(sessRow.revoked_at).toBe('2026-06-02T00:05:00.000Z');

    const wsRow = testDb.prepare(`SELECT last_page FROM user_workspace_state WHERE user_id = 'USR-1'`).get() as {
      last_page: string;
    };
    expect(wsRow.last_page).toBe('risk');

    // Pushing an older local un-revoked state must NOT un-revoke the PG session
    testDb.prepare(`UPDATE user_sessions SET revoked_at = NULL, last_active_at = '2026-06-01T00:00:00.000Z' WHERE id = 'SES-1'`).run();
    await pushInstitutionSnapshotToPostgres(testDb, pool);
    expect(pgSessions.get('SES-1')?.revoked_at).toBe('2026-06-02T00:05:00.000Z');

    testDb.close();
  });
});
