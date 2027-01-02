import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';
import pg, { Pool, type PoolClient, type PoolConfig } from 'pg';
import type Database from 'better-sqlite3';
import { runWithSqliteAsyncWriteLock, withSqliteReadConnection } from '../db.ts';
import { getRuntimeComputeProfile } from '../utils/runtimeProfile.ts';
import {
  ensureMindLearningPostgresSchema,
  flushMindLearningMirrorQueue,
  hydrateMindLearningFromPostgres,
  pushMindLearningToPostgres,
  registerMindLearningPostgresHealthProvider,
  registerMindLearningPostgresPoolProvider,
} from './mindLearningPostgres.ts';

let pgPool: Pool | null = null;
let pgPoolInitPromise: Promise<Pool | null> | null = null;
let pgInitAttempted = false;
let pgSchemaReady = false;
let pgLastError: string | null = null;
let snapshotTimer: NodeJS.Timeout | null = null;
let lastScheduledSqliteDb: Database.Database | null = null;
let activeSnapshotSyncPromise: Promise<boolean> | null = null;
let queuedSnapshotSyncDb: Database.Database | null = null;
let queuedSnapshotSyncPromise: Promise<boolean> | null = null;
let resolveQueuedSnapshotSync: ((ok: boolean) => void) | null = null;
let pgConnectedLogged = false;
let pgNextRetryAt = 0;
let pgBackoffReason: string | null = null;
let pgLastWarnedDnsHost: string | null = null;
let pgInternalHostBlocked = false;
let activeHydrationPromise: Promise<{ hydrated: boolean; restoredCounts: Record<string, number> }> | null = null;

const pgConcurrencyMetrics = {
  totalClientCheckouts: 0,
  activeCheckedOutClients: 0,
  totalTransactionsCommitted: 0,
  totalTransactionsRolledBack: 0,
  poolExhaustionOrTimeoutErrors: 0,
  poolErrorEvents: 0,
  coalescedSnapshotSyncs: 0,
};

/**
 * Raw JSON/JSONB type parser override for node-postgres.
 * Prevents V8 JsonParser::ParseJson from exploding every JSON/JSONB column into heap objects
 * when rows are immediately stored as JSON text in SQLite or streamed as text.
 * OID 114 = json, OID 3802 = jsonb.
 */
const RAW_JSON_PG_TYPES: PoolConfig['types'] = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === 114 || oid === 3802) {
      return (val: string) => val;
    }
    return pg.types.getTypeParser(oid as Parameters<typeof pg.types.getTypeParser>[0], format);
  },
};

const BARE_RENDER_INTERNAL_HOST_RE = /^dpg-[a-z0-9]+-[a-z]$/i;
const DNS_FAILURE_RE = /ENOTFOUND|EAI_AGAIN|getaddrinfo/i;
const TRANSIENT_TERMINATION_RE =
  /Connection terminated|connection timeout|timeout expired|57P01|ECONNRESET|ETIMEDOUT|ECONNREFUSED|terminating connection/i;
const DNS_BACKOFF_MS = 5 * 60_000;
const TRANSIENT_BACKOFF_MS = 15_000;

function extractHostFromDatabaseUrl(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

function isUnresolvableInternalRenderHost(host: string | null): boolean {
  if (!host) return false;
  if (process.env.RENDER === 'true') return false;
  return BARE_RENDER_INTERNAL_HOST_RE.test(host);
}

function buildPostgresConfig(): PoolConfig | null {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const sslForced = process.env.PGSSLMODE?.trim().toLowerCase() === 'require';

  const strictSsl =
    process.env.PGSSL_REJECT_UNAUTHORIZED?.trim().toLowerCase() === 'true' ||
    /sslmode=verify-(full|ca)/i.test(databaseUrl || '');

  if (databaseUrl) {
    const host = extractHostFromDatabaseUrl(databaseUrl);
    if (isUnresolvableInternalRenderHost(host)) {
      pgInternalHostBlocked = true;
      pgLastError = `PostgreSQL hostname "${host}" is a Render internal-only address that cannot resolve outside Render. Use the External Database URL when connecting from outside Render's private network.`;
      if (pgLastWarnedDnsHost !== host) {
        pgLastWarnedDnsHost = host;
        console.warn(`[PostgresStore] ${pgLastError} Continuing on local SQLite.`);
      }
      return null;
    }
    pgInternalHostBlocked = false;
    const needsSsl =
      sslForced ||
      strictSsl ||
      /render\.com|sslmode=require|amazonaws\.com|neon\.tech|supabase\.co/i.test(databaseUrl);
    const connectTimeoutMs = Math.max(
      5_000,
      Math.min(60_000, Number(process.env.PG_CONNECT_TIMEOUT_MS || 15_000))
    );
    const statementTimeoutMs = Math.max(
      10_000,
      Math.min(120_000, Number(process.env.PG_STATEMENT_TIMEOUT_MS || 30_000))
    );
    const runtimeProfile = getRuntimeComputeProfile();
    const poolMax = runtimeProfile.recommendedPgPoolMax;
    return {
      connectionString: databaseUrl,
      ssl: needsSsl ? { rejectUnauthorized: strictSsl } : undefined,
      max: poolMax,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: connectTimeoutMs,
      statement_timeout: statementTimeoutMs,
      query_timeout: statementTimeoutMs,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      allowExitOnIdle: true,
      types: RAW_JSON_PG_TYPES,
    };
  }

  const host = process.env.SQL_HOST?.trim();
  const user = process.env.SQL_USER?.trim();
  const password = process.env.SQL_PASSWORD?.trim();
  const database = process.env.SQL_DB_NAME?.trim();
  const port = Number(process.env.SQL_PORT || '5432');

  if (!host || !user || !database) {
    pgInternalHostBlocked = false;
    return null;
  }

  if (isUnresolvableInternalRenderHost(host)) {
    pgInternalHostBlocked = true;
    pgLastError = `PostgreSQL hostname "${host}" is a Render internal-only address that cannot resolve outside Render. Use the External Database URL when connecting from outside Render's private network.`;
    if (pgLastWarnedDnsHost !== host) {
      pgLastWarnedDnsHost = host;
      console.warn(`[PostgresStore] ${pgLastError} Continuing on local SQLite.`);
    }
    return null;
  }
  pgInternalHostBlocked = false;

  const needsHostSsl = sslForced || strictSsl || /render\.com|amazonaws\.com|neon\.tech|supabase\.co/i.test(host);
  const connectTimeoutMs = Math.max(
    5_000,
    Math.min(60_000, Number(process.env.PG_CONNECT_TIMEOUT_MS || 15_000))
  );
  const statementTimeoutMs = Math.max(
    10_000,
    Math.min(120_000, Number(process.env.PG_STATEMENT_TIMEOUT_MS || 30_000))
  );

  const runtimeProfile = getRuntimeComputeProfile();
  const hostPoolMax = runtimeProfile.recommendedPgPoolMax;
  return {
    host,
    user,
    password: password || undefined,
    database,
    port: Number.isFinite(port) && port > 0 ? port : 5432,
    ssl: needsHostSsl ? { rejectUnauthorized: strictSsl } : undefined,
    max: hostPoolMax,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: connectTimeoutMs,
    statement_timeout: statementTimeoutMs,
    query_timeout: statementTimeoutMs,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    allowExitOnIdle: true,
    types: RAW_JSON_PG_TYPES,
  };
}

export function isPostgresConfigured(): boolean {
  return buildPostgresConfig() !== null;
}

export interface PostgresPoolHealthSnapshot {
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  inBackoff: boolean;
  backoffReason: string | null;
  backoffRemainingMs: number;
  lastError: string | null;
  poolTotalCount: number;
  poolIdleCount: number;
  poolWaitingCount: number;
  concurrencyMetrics: {
    totalClientCheckouts: number;
    activeCheckedOutClients: number;
    totalTransactionsCommitted: number;
    totalTransactionsRolledBack: number;
    poolExhaustionOrTimeoutErrors: number;
    poolErrorEvents: number;
    coalescedSnapshotSyncs: number;
  };
}

export function getPostgresPoolHealth(): PostgresPoolHealthSnapshot {
  const configured = isPostgresConfigured();
  const remaining = Math.max(0, pgNextRetryAt - Date.now());
  return {
    configured,
    connected: Boolean(configured && pgPool && pgSchemaReady && remaining === 0),
    schemaReady: pgSchemaReady,
    inBackoff: remaining > 0,
    backoffReason: remaining > 0 ? pgBackoffReason : null,
    backoffRemainingMs: remaining,
    lastError: pgLastError,
    poolTotalCount: pgPool?.totalCount ?? 0,
    poolIdleCount: pgPool?.idleCount ?? 0,
    poolWaitingCount: pgPool?.waitingCount ?? 0,
    concurrencyMetrics: { ...pgConcurrencyMetrics },
  };
}

export function getPostgresPoolConcurrencyStats() {
  return {
    ...pgConcurrencyMetrics,
    poolTotalCount: pgPool?.totalCount ?? 0,
    poolIdleCount: pgPool?.idleCount ?? 0,
    poolWaitingCount: pgPool?.waitingCount ?? 0,
  };
}

/**
 * Acquires a PostgreSQL client from `pool`, executes `fn` inside BEGIN/COMMIT,
 * rolls back safely if `fn` throws, and guarantees idempotent `client.release()`.
 */
export async function withPostgresTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
  } catch (err) {
    pgConcurrencyMetrics.poolExhaustionOrTimeoutErrors += 1;
    throw err;
  }
  pgConcurrencyMetrics.totalClientCheckouts += 1;
  pgConcurrencyMetrics.activeCheckedOutClients += 1;
  let released = false;
  let hasFatalError = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    pgConcurrencyMetrics.totalTransactionsCommitted += 1;
    return result;
  } catch (err) {
    pgConcurrencyMetrics.totalTransactionsRolledBack += 1;
    const msg = err instanceof Error ? err.message : String(err);
    if (TRANSIENT_TERMINATION_RE.test(msg)) {
      hasFatalError = true;
    }
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    pgConcurrencyMetrics.activeCheckedOutClients = Math.max(0, pgConcurrencyMetrics.activeCheckedOutClients - 1);
    if (!released) {
      released = true;
      try {
        (client as { release: (err?: Error | boolean) => void }).release(hasFatalError ? true : undefined);
      } catch {
        // ignore double-release or dead client cleanup
      }
    }
  }
}

function resetDeadPostgresPool(reasonMsg: string, backoffMs: number, backoffReason: string): void {
  pgLastError = reasonMsg;
  pgSchemaReady = false;
  pgConnectedLogged = false;
  pgNextRetryAt = Date.now() + backoffMs;
  pgBackoffReason = backoffReason;
  const stale = pgPool;
  pgPool = null;
  pgInitAttempted = false;
  if (stale) {
    void stale.end().catch(() => undefined);
  }
}

export async function closePostgresPool(): Promise<void> {
  if (snapshotTimer) {
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
  }
  const active = pgPool;
  pgPool = null;
  pgInitAttempted = false;
  pgSchemaReady = false;
  pgConnectedLogged = false;
  if (active) {
    await active.end().catch(() => undefined);
  }
}

export async function getPostgresPool(): Promise<Pool | null> {
  const cfg = buildPostgresConfig();
  if (!cfg) {
    pgSchemaReady = false;
    return null;
  }

  if (pgNextRetryAt > Date.now()) {
    return null;
  }

  if (pgPool && pgInitAttempted && pgSchemaReady) {
    return pgPool;
  }

  if (pgPoolInitPromise) {
    return pgPoolInitPromise;
  }

  pgPoolInitPromise = (async (): Promise<Pool | null> => {
    try {
      if (!pgPool) {
        const created = new Pool(cfg);
        created.on('error', (err) => {
          pgConcurrencyMetrics.poolErrorEvents += 1;
          const msg = err?.message || String(err);
          if (TRANSIENT_TERMINATION_RE.test(msg)) {
            pgConcurrencyMetrics.poolExhaustionOrTimeoutErrors += 1;
            resetDeadPostgresPool(msg, TRANSIENT_BACKOFF_MS, 'POOL_TRANSIENT_ERROR');
          } else {
            pgLastError = msg;
            pgSchemaReady = false;
          }
        });
        pgPool = created;
      }

      if (!pgInitAttempted || !pgSchemaReady) {
        pgInitAttempted = true;
        await ensurePostgresSchema(pgPool);
        pgSchemaReady = true;
        pgLastError = null;
        pgNextRetryAt = 0;
        pgBackoffReason = null;
        pgLastWarnedDnsHost = null;
        if (!pgConnectedLogged) {
          pgConnectedLogged = true;
          console.log('[PostgresStore] Connected and PostgreSQL schema verified.');
        }
      }

      return pgPool;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (DNS_FAILURE_RE.test(msg)) {
        resetDeadPostgresPool(msg, DNS_BACKOFF_MS, 'DNS_RESOLUTION_FAILED');
        if (pgLastWarnedDnsHost !== msg) {
          pgLastWarnedDnsHost = msg;
          console.warn(
            `[PostgresStore] PostgreSQL DNS lookup failed (${msg}). Backing off for 5 minutes and continuing on local SQLite.`
          );
        }
      } else if (TRANSIENT_TERMINATION_RE.test(msg)) {
        resetDeadPostgresPool(msg, TRANSIENT_BACKOFF_MS, 'CONNECTION_TIMEOUT_OR_TERMINATED');
        console.warn(`[PostgresStore] Transient PG connection termination (${msg}); backing off 15s and resetting pool.`);
      } else {
        pgLastError = msg;
        pgSchemaReady = false;
        pgConnectedLogged = false;
        pgNextRetryAt = Date.now() + TRANSIENT_BACKOFF_MS;
        pgBackoffReason = 'SCHEMA_OR_CONNECT_ERROR';
        console.error('[PostgresStore] Connection/schema error:', msg);
      }
      return null;
    } finally {
      pgPoolInitPromise = null;
    }
  })();

  return pgPoolInitPromise;
}

registerMindLearningPostgresPoolProvider(getPostgresPool);
registerMindLearningPostgresHealthProvider(getPostgresPoolHealth);

function toIsoTimestamp(value: unknown, fallback = new Date().toISOString()): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return fallback;
}

function toOptionalIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return null;
}

function toJsonText(value: unknown, fallback = '{}'): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.stringify(value);
  } catch {
    return fallback;
  }
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toIntFlag(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const num = Number(value);
  return Number.isFinite(num) && num !== 0 ? 1 : 0;
}

function isUntouchedSeedAccount(row: Record<string, unknown> | undefined): boolean {
  if (!row) return false;
  return (
    String(row.id) === 'ACC-PRIMARY' &&
    String(row.account_type || '') === 'UNLINKED' &&
    String(row.connection_status || '') === 'NOT_CONNECTED' &&
    (row.balance === null || row.balance === undefined)
  );
}

function isUntouchedSeedRiskProfile(row: Record<string, unknown> | undefined): boolean {
  if (!row) return false;
  return (
    String(row.id) === 'DEFAULT-RISK' &&
    (row.broker_contract_size === null || row.broker_contract_size === undefined) &&
    (row.updated_by === null || row.updated_by === undefined || row.updated_by === '')
  );
}

function isUntouchedSeedStrategy(row: Record<string, unknown> | undefined): boolean {
  if (!row) return false;
  const id = String(row.id || '');
  return (
    (id === 'STRAT-001' || id === 'STRAT-002') &&
    String(row.status || '') === 'DRAFT' &&
    String(row.backtest_status || '') === 'NOT_RUN' &&
    String(row.oos_status || '') === 'NOT_RUN' &&
    String(row.demo_status || '') === 'NOT_RUN'
  );
}

export async function ensurePostgresSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pg_institution_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      firebase_uid TEXT,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pg_user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      access_jti TEXT NOT NULL,
      remember_me INTEGER NOT NULL DEFAULT 1,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_user_workspace_state (
      user_id TEXT PRIMARY KEY,
      last_page TEXT NOT NULL,
      active_filters_json TEXT NOT NULL,
      draft_state_json TEXT NOT NULL,
      preferences_json TEXT NOT NULL,
      last_transaction_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_institution_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_email TEXT NOT NULL,
      user_role TEXT NOT NULL,
      tx_type TEXT NOT NULL,
      symbol TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      page_context TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_trading_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_email TEXT NOT NULL,
      account_ref TEXT NOT NULL,
      symbol TEXT NOT NULL,
      mode TEXT NOT NULL,
      opening_balance DOUBLE PRECISION NOT NULL,
      current_balance DOUBLE PRECISION NOT NULL,
      closing_balance DOUBLE PRECISION,
      realized_pnl DOUBLE PRECISION NOT NULL DEFAULT 0,
      operations_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      notes TEXT,
      closing_report_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_trading_session_operations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      side TEXT NOT NULL,
      symbol TEXT NOT NULL,
      volume DOUBLE PRECISION NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      exit_price DOUBLE PRECISION,
      pnl DOUBLE PRECISION NOT NULL DEFAULT 0,
      balance_after DOUBLE PRECISION NOT NULL,
      notes TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_trading_session_reports (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      opening_balance DOUBLE PRECISION NOT NULL,
      closing_balance DOUBLE PRECISION NOT NULL,
      total_pnl DOUBLE PRECISION NOT NULL,
      total_operations INTEGER NOT NULL,
      buy_count INTEGER NOT NULL,
      sell_count INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_institution_snapshots (
      snapshot_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_accounts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      account_type TEXT NOT NULL,
      broker_name TEXT,
      currency TEXT NOT NULL DEFAULT 'USD',
      balance DOUBLE PRECISION,
      equity DOUBLE PRECISION,
      used_margin DOUBLE PRECISION,
      available_margin DOUBLE PRECISION,
      margin_level DOUBLE PRECISION,
      daily_pnl DOUBLE PRECISION,
      current_drawdown DOUBLE PRECISION,
      max_drawdown DOUBLE PRECISION,
      connection_status TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
      is_demo INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_strategies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      market_regime TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      backtest_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      oos_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      demo_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      hypothesis TEXT NOT NULL,
      entry_rules TEXT NOT NULL,
      exit_rules TEXT NOT NULL,
      stop_loss_rule TEXT NOT NULL,
      take_profit_rule TEXT NOT NULL,
      trade_management TEXT NOT NULL,
      no_trade_conditions TEXT NOT NULL,
      risk_notes TEXT NOT NULL,
      params_json TEXT NOT NULL,
      current_version TEXT NOT NULL DEFAULT '1.0.0',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_strategy_versions (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      version TEXT NOT NULL,
      changelog TEXT NOT NULL,
      params_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_opportunities (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      direction TEXT NOT NULL,
      strategy_conditions TEXT NOT NULL,
      data_quality TEXT NOT NULL,
      timeframe_alignment TEXT NOT NULL,
      execution_cost_estimate DOUBLE PRECISION NOT NULL,
      risk_assessment TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DETECTED',
      is_demo INTEGER NOT NULL DEFAULT 0,
      reviewed_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_positions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      lots DOUBLE PRECISION NOT NULL,
      open_price DOUBLE PRECISION NOT NULL,
      stop_loss DOUBLE PRECISION,
      take_profit DOUBLE PRECISION,
      unrealized_pnl DOUBLE PRECISION,
      status TEXT NOT NULL DEFAULT 'OPEN',
      opened_at TEXT NOT NULL,
      user_id TEXT,
      close_price DOUBLE PRECISION,
      realized_pnl DOUBLE PRECISION,
      commission DOUBLE PRECISION DEFAULT 0,
      spread DOUBLE PRECISION DEFAULT 0,
      margin_used DOUBLE PRECISION DEFAULT 0,
      price_source TEXT,
      trading_session_id TEXT,
      notes TEXT,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pg_orders (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      opportunity_id TEXT,
      symbol TEXT NOT NULL,
      order_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      lots DOUBLE PRECISION NOT NULL,
      requested_price DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      take_profit DOUBLE PRECISION,
      status TEXT NOT NULL DEFAULT 'PENDING_RISK',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      filled_price DOUBLE PRECISION,
      price_source TEXT
    );

    CREATE TABLE IF NOT EXISTS pg_autonomous_cycles (
      id TEXT PRIMARY KEY,
      trigger_source TEXT NOT NULL,
      status TEXT NOT NULL,
      signal TEXT NOT NULL,
      confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
      market_price DOUBLE PRECISION,
      market_regime TEXT,
      decision_id TEXT,
      opportunity_id TEXT,
      leadership_cycle_id TEXT,
      audit_approval_status TEXT NOT NULL,
      trade_executed INTEGER NOT NULL DEFAULT 0,
      trade_position_id TEXT,
      trade_skip_reason TEXT,
      steps_json TEXT NOT NULL,
      error_message TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      completed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_autonomous_cycles_started ON pg_autonomous_cycles (started_at DESC);

    CREATE TABLE IF NOT EXISTS pg_decisions (
      id TEXT PRIMARY KEY,
      decision_type TEXT NOT NULL,
      title TEXT NOT NULL,
      rationale TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      risk_clearance TEXT NOT NULL,
      audit_clearance TEXT NOT NULL,
      issued_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_market_data (
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      ts BIGINT NOT NULL,
      open DOUBLE PRECISION NOT NULL,
      high DOUBLE PRECISION NOT NULL,
      low DOUBLE PRECISION NOT NULL,
      close DOUBLE PRECISION NOT NULL,
      volume DOUBLE PRECISION NOT NULL DEFAULT 0,
      spread DOUBLE PRECISION,
      data_source TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (symbol, timeframe, ts, data_source)
    );
    CREATE INDEX IF NOT EXISTS idx_pg_market_data_lookup ON pg_market_data (symbol, timeframe, ts DESC);

    CREATE TABLE IF NOT EXISTS pg_risk_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      max_daily_drawdown_pct DOUBLE PRECISION NOT NULL,
      max_total_drawdown_pct DOUBLE PRECISION NOT NULL,
      max_risk_per_trade_pct DOUBLE PRECISION NOT NULL,
      max_open_lots DOUBLE PRECISION NOT NULL,
      min_margin_level_pct DOUBLE PRECISION NOT NULL,
      broker_contract_size DOUBLE PRECISION,
      broker_tick_size DOUBLE PRECISION,
      broker_tick_value DOUBLE PRECISION,
      broker_leverage INTEGER,
      broker_min_lot DOUBLE PRECISION,
      broker_lot_step DOUBLE PRECISION,
      broker_max_lot DOUBLE PRECISION,
      halted INTEGER NOT NULL DEFAULT 0,
      halt_reason TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_risk_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      target_ref TEXT,
      action_taken TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_audit_logs (
      record_hash TEXT PRIMARY KEY,
      source_seq BIGINT NOT NULL DEFAULT 0,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_audit_logs_prev ON pg_audit_logs (prev_hash);
    CREATE INDEX IF NOT EXISTS idx_pg_audit_logs_order ON pg_audit_logs (created_at ASC, source_seq ASC);

    CREATE TABLE IF NOT EXISTS pg_system_events (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      actor_id TEXT,
      created_at TEXT NOT NULL
    );
  `);

  await ensureMindLearningPostgresSchema(pool);
}

export async function awaitBoundedPostgresSync<T>(promise: Promise<T>, timeoutMs = 3000): Promise<T | null> {
  if (!isPostgresConfigured()) return null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function syncUserToPostgres(user: {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role_id: string;
  status: string;
  firebase_uid?: string | null;
  created_at: string;
  last_login_at?: string | null;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_institution_users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         full_name = EXCLUDED.full_name,
         password_hash = EXCLUDED.password_hash,
         role_id = EXCLUDED.role_id,
         status = EXCLUDED.status,
         firebase_uid = COALESCE(EXCLUDED.firebase_uid, pg_institution_users.firebase_uid),
         last_login_at = COALESCE(EXCLUDED.last_login_at, pg_institution_users.last_login_at)`,
      [
        user.id,
        user.email,
        user.full_name,
        user.password_hash,
        user.role_id,
        user.status,
        user.firebase_uid ?? null,
        user.created_at,
        user.last_login_at ?? null,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    console.warn(`[PostgresStore] syncUserToPostgres failed for ${user.id}:`, pgLastError);
    return false;
  }
}

export async function revokeUserSessionsInPostgres(userId: string, revokedAt: string): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `UPDATE pg_user_sessions
       SET revoked_at = $2
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId, revokedAt]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function deleteUserFromPostgres(userId: string): Promise<{
  configured: boolean;
  deleted: boolean;
  error?: string;
}> {
  if (!isPostgresConfigured()) {
    return { configured: false, deleted: false };
  }
  const pool = await getPostgresPool();
  if (!pool) {
    return { configured: true, deleted: false, error: pgLastError || 'PostgreSQL pool unavailable' };
  }
  try {
    await withPostgresTransaction(pool, async (client) => {
      await client.query(
        `DELETE FROM pg_trading_session_operations
         WHERE user_id = $1
            OR session_id IN (SELECT id FROM pg_trading_sessions WHERE user_id = $1)`,
        [userId]
      );
      await client.query(`DELETE FROM pg_trading_session_reports WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM pg_trading_sessions WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM pg_institution_transactions WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM pg_user_sessions WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM pg_user_workspace_state WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM pg_institution_users WHERE id = $1`, [userId]);
    });
    return { configured: true, deleted: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pgLastError = msg;
    return { configured: true, deleted: false, error: msg };
  }
}

export async function syncSessionToPostgres(session: {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  access_jti: string;
  remember_me: number;
  user_agent?: string | null;
  expires_at: string;
  last_active_at: string;
  revoked_at?: string | null;
  created_at: string;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_user_sessions (id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET
         refresh_token_hash = EXCLUDED.refresh_token_hash,
         access_jti = CASE
           WHEN EXCLUDED.last_active_at >= pg_user_sessions.last_active_at THEN EXCLUDED.access_jti
           ELSE pg_user_sessions.access_jti
         END,
         expires_at = CASE
           WHEN EXCLUDED.last_active_at >= pg_user_sessions.last_active_at THEN EXCLUDED.expires_at
           ELSE pg_user_sessions.expires_at
         END,
         last_active_at = CASE
           WHEN EXCLUDED.last_active_at >= pg_user_sessions.last_active_at THEN EXCLUDED.last_active_at
           ELSE pg_user_sessions.last_active_at
         END,
         revoked_at = COALESCE(pg_user_sessions.revoked_at, EXCLUDED.revoked_at)`,
      [
        session.id,
        session.user_id,
        session.refresh_token_hash,
        session.access_jti,
        session.remember_me,
        session.user_agent ?? null,
        session.expires_at,
        session.last_active_at,
        session.revoked_at ?? null,
        session.created_at,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    console.warn(`[PostgresStore] syncSessionToPostgres failed for ${session.id}:`, pgLastError);
    return false;
  }
}

export async function syncWorkspaceToPostgres(ws: {
  user_id: string;
  last_page: string;
  active_filters_json: string;
  draft_state_json: string;
  preferences_json: string;
  last_transaction_id?: string | null;
  updated_at: string;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_user_workspace_state (user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (user_id) DO UPDATE SET
         last_page = EXCLUDED.last_page,
         active_filters_json = EXCLUDED.active_filters_json,
         draft_state_json = EXCLUDED.draft_state_json,
         preferences_json = EXCLUDED.preferences_json,
         last_transaction_id = COALESCE(EXCLUDED.last_transaction_id, pg_user_workspace_state.last_transaction_id),
         updated_at = EXCLUDED.updated_at`,
      [
        ws.user_id,
        ws.last_page,
        ws.active_filters_json,
        ws.draft_state_json,
        ws.preferences_json,
        ws.last_transaction_id ?? null,
        ws.updated_at,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function syncTransactionToPostgres(tx: {
  id: string;
  user_id: string;
  user_email: string;
  user_role: string;
  tx_type: string;
  symbol: string;
  title: string;
  summary: string;
  payload_json: string;
  status: string;
  page_context: string;
  created_at: string;
  updated_at: string;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         summary = EXCLUDED.summary,
         payload_json = EXCLUDED.payload_json,
         updated_at = EXCLUDED.updated_at`,
      [
        tx.id,
        tx.user_id,
        tx.user_email,
        tx.user_role,
        tx.tx_type,
        tx.symbol,
        tx.title,
        tx.summary,
        tx.payload_json,
        tx.status,
        tx.page_context,
        tx.created_at,
        tx.updated_at,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function syncTradingSessionToPostgres(session: {
  id: string;
  user_id: string;
  user_email: string;
  account_ref: string;
  symbol: string;
  mode: string;
  opening_balance: number;
  current_balance: number;
  closing_balance: number | null;
  realized_pnl: number;
  operations_count: number;
  status: string;
  opened_at: string;
  closed_at: string | null;
  notes: string | null;
  closing_report_id: string | null;
  updated_at: string;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_trading_sessions (
         id, user_id, user_email, account_ref, symbol, mode, opening_balance, current_balance,
         closing_balance, realized_pnl, operations_count, status, opened_at, closed_at, notes, closing_report_id, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       ON CONFLICT (id) DO UPDATE SET
         current_balance = EXCLUDED.current_balance,
         closing_balance = EXCLUDED.closing_balance,
         realized_pnl = EXCLUDED.realized_pnl,
         operations_count = EXCLUDED.operations_count,
         status = EXCLUDED.status,
         closed_at = EXCLUDED.closed_at,
         notes = EXCLUDED.notes,
         closing_report_id = EXCLUDED.closing_report_id,
         updated_at = EXCLUDED.updated_at`,
      [
        session.id,
        session.user_id,
        session.user_email,
        session.account_ref,
        session.symbol,
        session.mode,
        session.opening_balance,
        session.current_balance,
        session.closing_balance,
        session.realized_pnl,
        session.operations_count,
        session.status,
        session.opened_at,
        session.closed_at,
        session.notes,
        session.closing_report_id,
        session.updated_at,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function syncTradingOperationToPostgres(op: {
  id: string;
  session_id: string;
  user_id: string;
  side: string;
  symbol: string;
  volume: number;
  entry_price: number;
  exit_price: number | null;
  pnl: number;
  balance_after: number;
  notes: string | null;
  status: string;
  created_at: string;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_trading_session_operations (
         id, session_id, user_id, side, symbol, volume, entry_price, exit_price, pnl, balance_after, notes, status, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO NOTHING`,
      [
        op.id,
        op.session_id,
        op.user_id,
        op.side,
        op.symbol,
        op.volume,
        op.entry_price,
        op.exit_price,
        op.pnl,
        op.balance_after,
        op.notes,
        op.status,
        op.created_at,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function syncTradingReportToPostgres(rep: {
  id: string;
  session_id: string;
  user_id: string;
  opening_balance: number;
  closing_balance: number;
  total_pnl: number;
  total_operations: number;
  buy_count: number;
  sell_count: number;
  summary_json: string;
  report_hash: string;
  created_at: string;
}): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    await pool.query(
      `INSERT INTO pg_trading_session_reports (
         id, session_id, user_id, opening_balance, closing_balance, total_pnl,
         total_operations, buy_count, sell_count, summary_json, report_hash, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO NOTHING`,
      [
        rep.id,
        rep.session_id,
        rep.user_id,
        rep.opening_balance,
        rep.closing_balance,
        rep.total_pnl,
        rep.total_operations,
        rep.buy_count,
        rep.sell_count,
        rep.summary_json,
        rep.report_hash,
        rep.created_at,
      ]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

function runSnapshotSyncTracked(sqliteDb: Database.Database): Promise<boolean> {
  if (activeSnapshotSyncPromise) {
    pgConcurrencyMetrics.coalescedSnapshotSyncs += 1;
    queuedSnapshotSyncDb = sqliteDb;
    if (!queuedSnapshotSyncPromise) {
      queuedSnapshotSyncPromise = new Promise<boolean>((resolve) => {
        resolveQueuedSnapshotSync = resolve;
      });
    }
    return queuedSnapshotSyncPromise;
  }

  const executeOne = (target: Database.Database): Promise<boolean> =>
    pushInstitutionSnapshotToPostgres(target)
      .then((ok) => {
        if (!ok && pgLastError && !pgInternalHostBlocked && pgNextRetryAt <= Date.now()) {
          console.warn('[PostgresStore] Snapshot sync finished with section error:', pgLastError);
        }
        return ok;
      })
      .catch((err) => {
        pgLastError = err instanceof Error ? err.message : String(err);
        console.error('[PostgresStore] Snapshot sync failed:', pgLastError);
        return false;
      });

  const promise = (async () => {
    const firstResult = await executeOne(sqliteDb);
    while (queuedSnapshotSyncDb) {
      const nextDb = queuedSnapshotSyncDb;
      const nextResolve = resolveQueuedSnapshotSync;
      queuedSnapshotSyncDb = null;
      queuedSnapshotSyncPromise = null;
      resolveQueuedSnapshotSync = null;
      const nextOk = await executeOne(nextDb);
      if (nextResolve) nextResolve(nextOk);
    }
    return firstResult;
  })().finally(() => {
    if (activeSnapshotSyncPromise === promise) {
      activeSnapshotSyncPromise = null;
    }
  });

  activeSnapshotSyncPromise = promise;
  return promise;
}

export function schedulePostgresSnapshotSync(sqliteDb: Database.Database): void {
  if (!isPostgresConfigured()) return;
  lastScheduledSqliteDb = sqliteDb;
  if (snapshotTimer) clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    void runSnapshotSyncTracked(sqliteDb);
  }, 1500);
  if (typeof snapshotTimer.unref === 'function') snapshotTimer.unref();
}

export async function flushPostgresSync(
  sqliteDb?: Database.Database,
  timeoutMs = 4000
): Promise<void> {
  const targetDb = sqliteDb ?? lastScheduledSqliteDb;
  const tasks: Array<Promise<unknown>> = [];

  if (snapshotTimer) {
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
    if (targetDb && isPostgresConfigured()) {
      tasks.push(runSnapshotSyncTracked(targetDb));
    }
  } else if (activeSnapshotSyncPromise) {
    tasks.push(activeSnapshotSyncPromise);
    if (queuedSnapshotSyncPromise) tasks.push(queuedSnapshotSyncPromise);
  }

  tasks.push(flushMindLearningMirrorQueue(Math.min(2500, Math.max(200, timeoutMs))));

  await Promise.race([
    Promise.allSettled(tasks),
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, Math.max(200, timeoutMs));
      if (typeof t.unref === 'function') t.unref();
    }),
  ]);
}

const isSensitiveSettingKey = (key: string): boolean =>
  key === 'internal_session_signing_key' ||
  key === 'emp008_internal_backup_key' ||
  /(?:backup_key|encryption_key|signing_key|secret|private_key|api_key|api_token|password)/i.test(key);

export const EXTENDED_SNAPSHOT_KEY = 'EXTENDED_SQLITE_TABLES_GZ_V1';

const SAFE_SQLITE_IDENT_RE = /^[a-zA-Z0-9_]+$/;

const EXCLUDED_FROM_EXTENDED_SNAPSHOT = new Set<string>([
  'users',
  'user_sessions',
  'user_workspace_state',
  'institution_transactions',
  'trading_sessions',
  'trading_session_operations',
  'trading_session_reports',
  'accounts',
  'strategies',
  'strategy_versions',
  'opportunities',
  'positions',
  'orders',
  'autonomous_cycles',
  'decisions',
  'market_data',
  'risk_profiles',
  'risk_events',
  'audit_logs',
  'system_events',
  'institution_settings',
  'password_resets',
  'email_verifications',
]);

interface ExtendedSnapshotEnvelope {
  format: 'gzip-base64-json-v1';
  tableCount: number;
  totalRows: number;
  tableRowCounts?: Record<string, number>;
  direction?: 'SQLITE_TO_PG';
  syncReason?: string;
  createdAt: string;
  data: string;
}

const IMMUTABLE_AUDIT_TABLE_RE = /(?:^audit_logs$|_audit(?:_logs|_events|_trail|_records)?$|^emp014_evidence_)/i;

function isImmutableAuditTable(tableName: string): boolean {
  return IMMUTABLE_AUDIT_TABLE_RE.test(tableName);
}

function shouldIncludeInExtendedSnapshot(tableName: string): boolean {
  if (!SAFE_SQLITE_IDENT_RE.test(tableName)) return false;
  if (tableName.startsWith('sqlite_') || tableName.startsWith('pg_')) return false;
  if (EXCLUDED_FROM_EXTENDED_SNAPSHOT.has(tableName)) return false;
  return true;
}

interface ExtendedEnvelopeMetadata {
  format?: string;
  tableCount?: number;
  totalRows?: number;
  tableRowCounts?: Record<string, number>;
}

/**
 * Extracts small metadata fields from a serialized ExtendedSnapshotEnvelope
 * WITHOUT calling JSON.parse on the multi-megabyte base64 "data" field.
 */
function extractEnvelopeMetadata(raw: unknown): ExtendedEnvelopeMetadata {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<ExtendedSnapshotEnvelope>;
    return {
      format: obj.format,
      tableCount: Number(obj.tableCount || 0),
      totalRows: Number(obj.totalRows || 0),
      tableRowCounts: obj.tableRowCounts && typeof obj.tableRowCounts === 'object' ? obj.tableRowCounts : undefined,
    };
  }
  if (typeof raw !== 'string' || !raw) return {};

  const range = findEnvelopeDataRange(raw);
  const headerSlice = range ? raw.slice(0, range.start) : raw.slice(0, 65536);

  const fmtMatch = headerSlice.match(/"format"\s*:\s*"([^"]+)"/);
  const tcMatch = headerSlice.match(/"tableCount"\s*:\s*(\d+)/);
  const trMatch = headerSlice.match(/"totalRows"\s*:\s*(\d+)/);

  let tableRowCounts: Record<string, number> | undefined;
  const countsKeyIdx = headerSlice.indexOf('"tableRowCounts"');
  if (countsKeyIdx >= 0) {
    const braceStart = headerSlice.indexOf('{', countsKeyIdx);
    const braceEnd = braceStart >= 0 ? headerSlice.indexOf('}', braceStart) : -1;
    if (braceStart >= 0 && braceEnd > braceStart) {
      try {
        const parsedCounts = JSON.parse(headerSlice.slice(braceStart, braceEnd + 1)) as Record<string, unknown>;
        tableRowCounts = {};
        for (const [k, v] of Object.entries(parsedCounts)) {
          tableRowCounts[k] = Number(v || 0);
        }
      } catch {
        tableRowCounts = undefined;
      }
    }
  }

  return {
    format: fmtMatch?.[1],
    tableCount: tcMatch ? Number(tcMatch[1]) : 0,
    totalRows: trMatch ? Number(trMatch[1]) : 0,
    tableRowCounts,
  };
}

/**
 * Locates the base64 character bounds of the "data" field inside an envelope JSON string
 * without allocating a parsed envelope object or copying the base64 payload.
 */
function findEnvelopeDataRange(raw: string): { start: number; end: number } | null {
  let searchPos = 0;
  while (searchPos < raw.length) {
    const keyIdx = raw.indexOf('"data"', searchPos);
    if (keyIdx === -1) return null;
    searchPos = keyIdx + 6;
    if (keyIdx > 0 && raw[keyIdx - 1] === '\\') continue;

    // Verify preceding non-whitespace token is ',' or '{' (i.e. a JSON object key)
    let prevIdx = keyIdx - 1;
    while (prevIdx >= 0 && (raw[prevIdx] === ' ' || raw[prevIdx] === '\t' || raw[prevIdx] === '\r' || raw[prevIdx] === '\n')) {
      prevIdx -= 1;
    }
    if (prevIdx < 0 || (raw[prevIdx] !== ',' && raw[prevIdx] !== '{')) continue;

    // Verify ':' then opening '"'
    let idx = keyIdx + 6;
    while (idx < raw.length && (raw[idx] === ' ' || raw[idx] === '\t' || raw[idx] === '\r' || raw[idx] === '\n')) {
      idx += 1;
    }
    if (raw[idx] !== ':') continue;
    idx += 1;
    while (idx < raw.length && (raw[idx] === ' ' || raw[idx] === '\t' || raw[idx] === '\r' || raw[idx] === '\n')) {
      idx += 1;
    }
    if (raw[idx] !== '"') continue;

    const openQuote = idx;
    const closeQuote = raw.indexOf('"', openQuote + 1);
    if (closeQuote === -1 || closeQuote <= openQuote + 1) continue;

    // Verify closing '"' is followed by ',' or '}'
    let afterIdx = closeQuote + 1;
    while (afterIdx < raw.length && (raw[afterIdx] === ' ' || raw[afterIdx] === '\t' || raw[afterIdx] === '\r' || raw[afterIdx] === '\n')) {
      afterIdx += 1;
    }
    if (afterIdx >= raw.length || (raw[afterIdx] !== ',' && raw[afterIdx] !== '}')) continue;

    return { start: openQuote + 1, end: closeQuote };
  }
  return null;
}

/**
 * Streams SQLite tables into a gzipped JSON archive using O(chunk) memory.
 * Concurrency guarantees:
 * 1. Runs against an isolated short-lived WAL read-only connection via `withSqliteReadConnection`
 *    when file-backed so live writers on `sqliteDb` are never blocked or contended.
 * 2. Uses synchronous bounded keyset/page `stmt.all(...)` chunks and NEVER holds an open
 *    `stmt.iterate()` cursor across any `await` — preventing better-sqlite3's
 *    `This database connection is busy executing a query` (`db->iterators > 0`) error
 *    even on `:memory:` databases.
 */
async function gzipSqliteTablesStreaming(
  sqliteDb: Database.Database,
  tableNames: string[]
): Promise<{
  gzipBuffer: Buffer;
  tableCount: number;
  totalRows: number;
  tableRowCounts: Record<string, number>;
}> {
  const PAGE_ROWS = 250;
  return await withSqliteReadConnection(sqliteDb, async (readDb) => {
    const gzip = zlib.createGzip({ level: 6, chunkSize: 16 * 1024 });
    const chunks: Buffer[] = [];
    let streamError: Error | null = null;

    const finishPromise = new Promise<void>((resolve, reject) => {
      gzip.on('data', (chunk: Buffer) => chunks.push(chunk));
      gzip.on('end', () => resolve());
      gzip.on('error', (err) => {
        streamError = err;
        reject(err);
      });
    });

    const writeChunk = async (str: string): Promise<void> => {
      if (streamError) throw streamError;
      if (!gzip.write(str, 'utf8')) {
        await new Promise<void>((resolve) => gzip.once('drain', resolve));
      }
    };

    const tableRowCounts: Record<string, number> = {};
    let tableCount = 0;
    let totalRows = 0;
    let wroteFirstTable = false;

    await writeChunk('{');
    for (const name of tableNames) {
      try {
        const countRow = readDb.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get() as { c?: number } | undefined;
        const rowCount = Number(countRow?.c || 0);
        tableRowCounts[name] = rowCount;
        if (rowCount === 0) continue;

        let useRowIdKeyset = false;
        try {
          readDb.prepare(`SELECT rowid AS "__pg_exp_rid__" FROM "${name}" LIMIT 1`).get();
          useRowIdKeyset = true;
        } catch {
          useRowIdKeyset = false;
        }

        const keysetStmt = useRowIdKeyset
          ? readDb.prepare(`SELECT rowid AS "__pg_exp_rid__", * FROM "${name}" WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`)
          : null;
        const offsetStmt = !useRowIdKeyset
          ? readDb.prepare(`SELECT * FROM "${name}" LIMIT ? OFFSET ?`)
          : null;

        if (wroteFirstTable) await writeChunk(',');
        wroteFirstTable = true;
        await writeChunk(`${JSON.stringify(name)}:[`);

        let firstRow = true;
        let actualRows = 0;
        let lastRowId = Number.MIN_SAFE_INTEGER;
        let offset = 0;

        for (;;) {
          // Fetch the batch SYNCHRONOUSLY before awaiting writeChunk so no SQLite cursor stays open across await
          const pageRows = keysetStmt
            ? (keysetStmt.all(lastRowId, PAGE_ROWS) as Array<Record<string, unknown>>)
            : (offsetStmt!.all(PAGE_ROWS, offset) as Array<Record<string, unknown>>);

          if (pageRows.length === 0) break;

          if (keysetStmt) {
            const tailRid = pageRows[pageRows.length - 1].__pg_exp_rid__;
            if (typeof tailRid === 'number' || typeof tailRid === 'bigint') {
              lastRowId = Number(tailRid);
            } else {
              break;
            }
          } else {
            offset += pageRows.length;
          }

          let batchJson = '';
          for (let idx = 0; idx < pageRows.length; idx++) {
            const row = pageRows[idx];
            if (useRowIdKeyset && Object.prototype.hasOwnProperty.call(row, '__pg_exp_rid__')) {
              delete row.__pg_exp_rid__;
            }
            if (!firstRow) batchJson += ',';
            firstRow = false;
            batchJson += JSON.stringify(row);
            actualRows += 1;
          }
          if (batchJson) {
            await writeChunk(batchJson);
          }
          if (pageRows.length < PAGE_ROWS) break;
        }

        await writeChunk(']');
        tableRowCounts[name] = actualRows;
        if (actualRows > 0) {
          tableCount += 1;
          totalRows += actualRows;
        }
      } catch {
        // Skip unreadable virtual/transient tables
      }
    }
    await writeChunk('}');
    gzip.end();
    await finishPromise;

    const gzipBuffer = Buffer.concat(chunks);
    chunks.length = 0;
    return { gzipBuffer, tableCount, totalRows, tableRowCounts };
  });
}

export async function pushExtendedSqliteSnapshotToPostgres(
  sqliteDb: Database.Database,
  poolOverride?: Pool | null,
  options?: { force?: boolean; allowShrink?: boolean; syncReason?: string }
): Promise<{
  pushed: boolean;
  skippedReason?: string;
  tableCount: number;
  totalRows: number;
  tableRowCounts: Record<string, number>;
  gzipBytes: number;
}> {
  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) {
    return { pushed: false, skippedReason: 'PG_UNAVAILABLE', tableCount: 0, totalRows: 0, tableRowCounts: {}, gzipBytes: 0 };
  }

  const { allTables, tableRowCounts, tableCount, totalRows, nonEmptyTables } = await withSqliteReadConnection(
    sqliteDb,
    (readDb) => {
      const tables = (
        readDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>
      )
        .map((t) => t.name)
        .filter(shouldIncludeInExtendedSnapshot);

      const counts: Record<string, number> = {};
      let tCount = 0;
      let rowsSum = 0;
      const nonEmpty: string[] = [];
      for (const name of tables) {
        try {
          const cnt = Number((readDb.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get() as { c?: number } | undefined)?.c || 0);
          counts[name] = cnt;
          if (cnt > 0) {
            tCount += 1;
            rowsSum += cnt;
            nonEmpty.push(name);
          }
        } catch {
          // Skip unreadable virtual/transient tables
        }
      }
      return { allTables: tables, tableRowCounts: counts, tableCount: tCount, totalRows: rowsSum, nonEmptyTables: nonEmpty };
    }
  );
  void allTables;

  if (totalRows === 0) {
    return { pushed: false, skippedReason: 'LOCAL_EMPTY', tableCount: 0, totalRows: 0, tableRowCounts, gzipBytes: 0 };
  }

  if (!options?.force && !options?.allowShrink) {
    try {
      let remoteRaw: unknown = null;
      try {
        // Fetch ONLY the header prefix (< 64KB) so the multi-MB base64 payload never crosses the wire
        const headRes = await pool.query(
          `SELECT left(payload_json, 65536) AS payload_json FROM pg_institution_snapshots WHERE snapshot_key = $1`,
          [EXTENDED_SNAPSHOT_KEY]
        );
        if (headRes.rows.length > 0 && headRes.rows[0]?.payload_json) {
          remoteRaw = headRes.rows[0].payload_json;
        }
      } catch {
        // Fallback for mock pools without left() SQL function
        const remoteRes = await pool.query(
          `SELECT payload_json FROM pg_institution_snapshots WHERE snapshot_key = $1`,
          [EXTENDED_SNAPSHOT_KEY]
        );
        if (remoteRes.rows.length > 0 && remoteRes.rows[0]?.payload_json) {
          remoteRaw = remoteRes.rows[0].payload_json;
        }
      }

      if (remoteRaw) {
        const parsed = extractEnvelopeMetadata(remoteRaw);
        remoteRaw = null;
        const remoteRows = Number(parsed?.totalRows || 0);
        const remoteCounts = parsed?.tableRowCounts || {};
        const shrinkingTables = Object.keys(remoteCounts).filter((t) => {
          const rem = Number(remoteCounts[t] || 0);
          const loc = Number(tableRowCounts[t] || 0);
          return isImmutableAuditTable(t) && rem > loc;
        });
        if (shrinkingTables.length > 0) {
          console.warn(
            `[PostgresStore] Blocked extended snapshot push: immutable audit table(s) shrunk locally (${shrinkingTables.join(', ')}).`
          );
          return {
            pushed: false,
            skippedReason: 'AUDIT_SHRINK_GUARD',
            tableCount,
            totalRows,
            tableRowCounts,
            gzipBytes: 0,
          };
        }
        const remoteTableCount = Number(parsed?.tableCount || 0);
        const isProbableColdStartWipe =
          remoteRows > 0 &&
          ((remoteTableCount >= 4 && tableCount < Math.floor(remoteTableCount * 0.5)) ||
            totalRows < Math.floor(remoteRows * 0.5));
        if (isProbableColdStartWipe) {
          console.warn(
            `[PostgresStore] Skipped extended snapshot push due to probable cold-boot wipe (localTables=${tableCount}/${remoteTableCount}, localRows=${totalRows}/${remoteRows}). Pass allowShrink=true for intentional purge.`
          );
          return {
            pushed: false,
            skippedReason: 'COLD_BOOT_WIPE_GUARD',
            tableCount,
            totalRows,
            tableRowCounts,
            gzipBytes: 0,
          };
        }
      }
    } catch (err) {
      console.warn('[PostgresStore] Extended snapshot remote pre-check warning:', err instanceof Error ? err.message : err);
    }
  }

  const now = new Date().toISOString();
  const streamed = await gzipSqliteTablesStreaming(sqliteDb, nonEmptyTables);
  const gzipBytes = streamed.gzipBuffer.length;
  const headerObj = {
    format: 'gzip-base64-json-v1' as const,
    tableCount: streamed.tableCount,
    totalRows: streamed.totalRows,
    tableRowCounts: streamed.tableRowCounts,
    direction: 'SQLITE_TO_PG' as const,
    syncReason: options?.syncReason || (options?.allowShrink ? 'EXPLICIT_SYNC_WITH_DELETIONS' : 'SCHEDULED_SYNC'),
    createdAt: now,
  };
  // Build envelope string without intermediate cloned object containing base64 data
  const headerPrefix = JSON.stringify(headerObj).slice(0, -1);
  let payloadText: string | null = `${headerPrefix},"data":"${streamed.gzipBuffer.toString('base64')}"}`;
  // Release raw gzip buffer before issuing the network query to lower peak memory on 512MB hosts
  (streamed as { gzipBuffer: Buffer | null }).gzipBuffer = null;

  try {
    await pool.query(
      `INSERT INTO pg_institution_snapshots (snapshot_key, payload_json, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (snapshot_key) DO UPDATE SET
         payload_json = EXCLUDED.payload_json,
         updated_at = EXCLUDED.updated_at`,
      [EXTENDED_SNAPSHOT_KEY, payloadText, now]
    );
  } finally {
    payloadText = null;
  }

  return {
    pushed: true,
    tableCount: streamed.tableCount,
    totalRows: streamed.totalRows,
    tableRowCounts: streamed.tableRowCounts,
    gzipBytes,
  };
}

/**
 * Streaming table-by-table importer fed by zlib.createGunzip().
 * Parses ONE row object at a time and flushes SQLite transactions in bounded 100-row batches.
 * Peak V8 heap remains ~O(100 rows) even for multi-dozen-MB snapshots.
 */
async function streamRestoreExtendedSnapshotTables(
  sqliteDb: Database.Database,
  base64Source: string | { raw: string; start: number; end: number },
  maxDecompressedBytes: number
): Promise<{
  tablesRestored: number;
  rowsRestored: number;
  skippedMissingTables: string[];
  tableCounts: Record<string, number>;
}> {
  return await runWithSqliteAsyncWriteLock(sqliteDb, async () => {
  const existingTables = new Set(
    (sqliteDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
      (r) => r.name
    )
  );
  const triggerImmutableTables = new Set(
    (
      sqliteDb
        .prepare(`SELECT DISTINCT tbl_name FROM sqlite_master WHERE type = 'trigger' AND lower(sql) LIKE '%before update%'`)
        .all() as Array<{ tbl_name: string }>
    ).map((r) => String(r.tbl_name))
  );

  const SEED_MUTABLE_STATE_TABLES = new Set<string>([
    'agents',
    'emp001_tests',
    'emp001_gates',
    'emp001_config_versions',
    'emp002_tests',
    'emp002_gates',
    'emp003_tests',
    'emp003_gates',
    'mgr1_specialists',
    'mgr1_engines',
    'mgr1_lifecycle',
    'mgr1_tests',
    'mgr2_gates',
    'mgr3_gates',
    'mgr4_quality_gates',
    'mgr4_test_runs',
    'mgr4_ultimate_gates',
  ]);

  const toSqlValue = (v: unknown): unknown => {
    if (v === undefined) return null;
    if (v !== null && typeof v === 'object') return JSON.stringify(v);
    return v;
  };

  const isSeedStateValue = (val: unknown): boolean => {
    const s = String(val ?? '').trim().toUpperCase();
    return (
      s === '' ||
      s === 'NOT_TESTED' ||
      s === 'NOT_APPROVED' ||
      s === 'NOT RUN' ||
      s === 'NOT_RUN' ||
      s === 'NOT STARTED' ||
      s === 'PENDING' ||
      s === 'UNVALIDATED'
    );
  };

  const isRemoteRowFresherOrSeedOverwrite = (
    tableName: string,
    localRow: Record<string, unknown>,
    remoteRow: Record<string, unknown>
  ): boolean => {
    if (tableName === 'agents') {
      const localUntouched = isSeedStateValue(localRow.test_status) && isSeedStateValue(localRow.approval_status);
      const remoteHasProgress =
        !isSeedStateValue(remoteRow.test_status) || !isSeedStateValue(remoteRow.approval_status);
      if (localUntouched && remoteHasProgress) return true;
    } else if (
      tableName.endsWith('_tests') ||
      tableName.endsWith('_gates') ||
      tableName === 'mgr1_specialists'
    ) {
      const localState = tableName === 'mgr1_specialists' ? localRow.test_status : localRow.status;
      const remoteState = tableName === 'mgr1_specialists' ? remoteRow.test_status : remoteRow.status;
      if (isSeedStateValue(localState) && !isSeedStateValue(remoteState)) return true;
    }
    for (const tsCol of ['executed_at', 'updated_at', 'last_updated', 'last_run_at', 'created_at']) {
      if (remoteRow[tsCol] !== undefined) {
        const remoteTs = String(remoteRow[tsCol] ?? '');
        const localTs = String(localRow[tsCol] ?? '');
        if (remoteTs && (!localTs || remoteTs > localTs)) return true;
      }
    }
    return false;
  };

  let tablesRestored = 0;
  let rowsRestored = 0;
  const skippedMissingTables: string[] = [];
  const tableCounts: Record<string, number> = {};

  interface ActiveTableWriter {
    tableName: string;
    valid: boolean;
    changed: number;
    sampleKeys: string[];
    pkCols: string[];
    updateCols: string[];
    canSafeUpdate: boolean;
    stmt: Database.Statement | null;
    selectExistingStmt: Database.Statement | null;
    updateStmt: Database.Statement | null;
    tableInfo: Array<{ name: string; pk: number }>;
    colSet: Set<string>;
    batch: Array<Record<string, unknown>>;
  }

  let activeWriter: ActiveTableWriter | null = null;
  const BATCH_SIZE = 100;

  const prepareTableWriter = (tableName: string): ActiveTableWriter => {
    if (!shouldIncludeInExtendedSnapshot(tableName)) {
      return {
        tableName,
        valid: false,
        changed: 0,
        sampleKeys: [],
        pkCols: [],
        updateCols: [],
        canSafeUpdate: false,
        stmt: null,
        selectExistingStmt: null,
        updateStmt: null,
        tableInfo: [],
        colSet: new Set(),
        batch: [],
      };
    }
    if (!existingTables.has(tableName)) {
      skippedMissingTables.push(tableName);
      return {
        tableName,
        valid: false,
        changed: 0,
        sampleKeys: [],
        pkCols: [],
        updateCols: [],
        canSafeUpdate: false,
        stmt: null,
        selectExistingStmt: null,
        updateStmt: null,
        tableInfo: [],
        colSet: new Set(),
        batch: [],
      };
    }
    const tableInfo = sqliteDb.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string; pk: number }>;
    return {
      tableName,
      valid: true,
      changed: 0,
      sampleKeys: [],
      pkCols: [],
      updateCols: [],
      canSafeUpdate: false,
      stmt: null,
      selectExistingStmt: null,
      updateStmt: null,
      tableInfo,
      colSet: new Set(tableInfo.map((c) => c.name)),
      batch: [],
    };
  };

  const ensureStatementsInitialized = (w: ActiveTableWriter, firstRow: Record<string, unknown>) => {
    if (w.stmt) return;
    w.sampleKeys = Object.keys(firstRow || {}).filter((k) => SAFE_SQLITE_IDENT_RE.test(k) && w.colSet.has(k));
    if (w.sampleKeys.length === 0) {
      w.valid = false;
      return;
    }
    const quotedCols = w.sampleKeys.map((c) => `"${c}"`).join(', ');
    const placeholders = w.sampleKeys.map(() => '?').join(', ');
    w.stmt = sqliteDb.prepare(`INSERT OR IGNORE INTO "${w.tableName}" (${quotedCols}) VALUES (${placeholders})`);

    w.pkCols = w.tableInfo
      .filter((c) => Number(c.pk) > 0 && SAFE_SQLITE_IDENT_RE.test(c.name))
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((c) => c.name);
    const pkSet = new Set(w.pkCols);
    w.updateCols = w.sampleKeys.filter((c) => !pkSet.has(c));
    w.canSafeUpdate =
      !isImmutableAuditTable(w.tableName) &&
      !triggerImmutableTables.has(w.tableName) &&
      w.pkCols.length > 0 &&
      w.pkCols.every((pk) => w.sampleKeys.includes(pk)) &&
      w.updateCols.length > 0 &&
      (SEED_MUTABLE_STATE_TABLES.has(w.tableName) ||
        ['updated_at', 'last_updated', 'executed_at', 'last_run_at', 'completed_at', 'last_verified_at', 'last_scanned_at', 'created_at'].some(
          (col) => w.colSet.has(col)
        ));

    if (w.canSafeUpdate) {
      const whereClause = w.pkCols.map((pk) => `"${pk}" = ?`).join(' AND ');
      w.selectExistingStmt = sqliteDb.prepare(`SELECT * FROM "${w.tableName}" WHERE ${whereClause}`);
      w.updateStmt = sqliteDb.prepare(
        `UPDATE "${w.tableName}" SET ${w.updateCols.map((c) => `"${c}" = ?`).join(', ')} WHERE ${whereClause}`
      );
    }
  };

  const flushBatch = (w: ActiveTableWriter) => {
    if (!w.valid || w.batch.length === 0) {
      w.batch.length = 0;
      return;
    }
    ensureStatementsInitialized(w, w.batch[0]);
    if (!w.valid || !w.stmt) {
      w.batch.length = 0;
      return;
    }
    const tx = sqliteDb.transaction((rows: Array<Record<string, unknown>>) => {
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const values = w.sampleKeys.map((col) => toSqlValue(row[col]));
        const info = w.stmt!.run(...values);
        if (info.changes > 0) {
          w.changed += info.changes;
          continue;
        }
        if (w.canSafeUpdate && w.selectExistingStmt && w.updateStmt) {
          const pkVals = w.pkCols.map((pk) => toSqlValue(row[pk]));
          const localExisting = w.selectExistingStmt.get(...pkVals) as Record<string, unknown> | undefined;
          if (localExisting && isRemoteRowFresherOrSeedOverwrite(w.tableName, localExisting, row)) {
            const updVals = [...w.updateCols.map((col) => toSqlValue(row[col])), ...pkVals];
            const updInfo = w.updateStmt.run(...updVals);
            w.changed += updInfo.changes;
          }
        }
      }
    });
    const prevFk = Number(sqliteDb.pragma('foreign_keys', { simple: true }) || 0);
    if (prevFk) sqliteDb.pragma('foreign_keys = OFF');
    try {
      tx(w.batch);
    } finally {
      if (prevFk) sqliteDb.pragma('foreign_keys = ON');
    }
    w.batch.length = 0;
  };

  const finalizeTable = () => {
    if (!activeWriter) return;
    flushBatch(activeWriter);
    if (activeWriter.valid) {
      tableCounts[activeWriter.tableName] = activeWriter.changed;
      if (activeWriter.changed > 0) {
        tablesRestored += 1;
        rowsRestored += activeWriter.changed;
      }
    }
    activeWriter = null;
  };

  // Streaming JSON state machine for `{ "table": [ { ...row }, ... ], ... }`
  type ParseState =
    | 'ROOT_EXPECT_BRACE'
    | 'ROOT_EXPECT_KEY_OR_END'
    | 'READING_KEY'
    | 'TABLE_EXPECT_COLON'
    | 'TABLE_EXPECT_ARRAY'
    | 'ARRAY_EXPECT_VALUE_OR_END'
    | 'CAPTURING_ROW'
    | 'DONE';

  let state: ParseState = 'ROOT_EXPECT_BRACE';
  let keyBuf = '';
  let rowBuf = '';
  let inString = false;
  let escapeNext = false;
  let braceDepth = 0;
  let decompressedBytes = 0;
  const decoder = new StringDecoder('utf8');

  const isWs = (ch: string) => ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t';

  const processText = (text: string) => {
    let i = 0;
    const len = text.length;
    while (i < len && state !== 'DONE') {
      const ch = text[i];
      if (state === 'CAPTURING_ROW') {
        const start = i;
        while (i < len) {
          const c = text[i];
          if (inString) {
            if (escapeNext) {
              escapeNext = false;
            } else if (c === '\\') {
              escapeNext = true;
            } else if (c === '"') {
              inString = false;
            }
          } else {
            if (c === '"') {
              inString = true;
            } else if (c === '{') {
              braceDepth += 1;
            } else if (c === '}') {
              braceDepth -= 1;
              if (braceDepth === 0) {
                rowBuf += text.slice(start, i + 1);
                if (activeWriter?.valid) {
                  try {
                    const parsedRow = JSON.parse(rowBuf) as Record<string, unknown>;
                    activeWriter.batch.push(parsedRow);
                    if (activeWriter.batch.length >= BATCH_SIZE) {
                      flushBatch(activeWriter);
                    }
                  } catch {
                    // Skip malformed row without failing entire restore
                  }
                }
                rowBuf = '';
                state = 'ARRAY_EXPECT_VALUE_OR_END';
                i += 1;
                break;
              }
            }
          }
          i += 1;
        }
        if (state === 'CAPTURING_ROW' && start < len) {
          rowBuf += text.slice(start);
        }
        continue;
      }

      if (state === 'READING_KEY') {
        if (escapeNext) {
          keyBuf += ch;
          escapeNext = false;
        } else if (ch === '\\') {
          keyBuf += ch;
          escapeNext = true;
        } else if (ch === '"') {
          let tableName = keyBuf;
          try {
            tableName = JSON.parse(`"${keyBuf}"`) as string;
          } catch {
            // keep raw
          }
          keyBuf = '';
          activeWriter = prepareTableWriter(tableName);
          state = 'TABLE_EXPECT_COLON';
        } else {
          keyBuf += ch;
        }
        i += 1;
        continue;
      }

      if (isWs(ch)) {
        i += 1;
        continue;
      }

      if (state === 'ROOT_EXPECT_BRACE') {
        if (ch === '{') state = 'ROOT_EXPECT_KEY_OR_END';
        i += 1;
      } else if (state === 'ROOT_EXPECT_KEY_OR_END') {
        if (ch === '}') state = 'DONE';
        else if (ch === '"') {
          keyBuf = '';
          escapeNext = false;
          state = 'READING_KEY';
        }
        i += 1;
      } else if (state === 'TABLE_EXPECT_COLON') {
        if (ch === ':') state = 'TABLE_EXPECT_ARRAY';
        i += 1;
      } else if (state === 'TABLE_EXPECT_ARRAY') {
        if (ch === '[') state = 'ARRAY_EXPECT_VALUE_OR_END';
        i += 1;
      } else if (state === 'ARRAY_EXPECT_VALUE_OR_END') {
        if (ch === ']') {
          finalizeTable();
          state = 'ROOT_EXPECT_KEY_OR_END';
        } else if (ch === '{') {
          rowBuf = '';
          inString = false;
          escapeNext = false;
          braceDepth = 1;
          rowBuf = '{';
          state = 'CAPTURING_ROW';
        }
        i += 1;
      } else {
        i += 1;
      }
    }
  };

  const gunzip = zlib.createGunzip({ chunkSize: 16 * 1024 });
  await new Promise<void>((resolve, reject) => {
    let aborted = false;
    const fail = (err: unknown) => {
      if (aborted) return;
      aborted = true;
      gunzip.destroy();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    gunzip.on('data', (chunk: Buffer) => {
      if (aborted) return;
      decompressedBytes += chunk.length;
      if (decompressedBytes > maxDecompressedBytes) {
        fail(new Error(`Decompressed snapshot exceeded safety ceiling (${maxDecompressedBytes} bytes)`));
        return;
      }
      try {
        processText(decoder.write(chunk));
      } catch (err) {
        fail(err);
      }
    });

    gunzip.on('end', () => {
      if (aborted) return;
      try {
        const tail = decoder.end();
        if (tail) processText(tail);
        finalizeTable();
        resolve();
      } catch (err) {
        fail(err);
      }
    });

    gunzip.on('error', fail);

    // Decode base64 in bounded 64KB slices (multiples of 4 chars) directly into gunzip stream
    const feedBase64 = async () => {
      const CHUNK_CHARS = 65536;
      const src = typeof base64Source === 'string' ? base64Source : base64Source.raw;
      const startPos = typeof base64Source === 'string' ? 0 : base64Source.start;
      const endPos = typeof base64Source === 'string' ? src.length : base64Source.end;
      for (let pos = startPos; pos < endPos && !aborted; pos += CHUNK_CHARS) {
        const slice = src.slice(pos, Math.min(endPos, pos + CHUNK_CHARS));
        const buf = Buffer.from(slice, 'base64');
        if (!gunzip.write(buf) && !aborted) {
          await new Promise<void>((r) => gunzip.once('drain', r));
        }
      }
      if (!aborted) gunzip.end();
    };

    void feedBase64().catch(fail);
  });

  return { tablesRestored, rowsRestored, skippedMissingTables, tableCounts };
  });
}

export async function hydrateExtendedSqliteSnapshotFromPostgres(
  sqliteDb: Database.Database,
  poolOverride?: Pool | null
): Promise<{
  hydrated: boolean;
  tablesRestored: number;
  rowsRestored: number;
  skippedMissingTables: string[];
  tableCounts: Record<string, number>;
}> {
  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };

  if (process.env.SKIP_EXTENDED_PG_HYDRATE === 'true') {
    console.warn('[PostgresStore] Extended snapshot hydration skipped (SKIP_EXTENDED_PG_HYDRATE=true).');
    return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
  }

  // Streaming keeps peak heap O(100 rows), so we can safely restore much larger archives without OOM
  const maxDecompressedBytes = Math.max(
    8 * 1024 * 1024,
    Math.min(256 * 1024 * 1024, Number(process.env.PG_MAX_EXTENDED_DECOMPRESSED_BYTES || 128 * 1024 * 1024) || 128 * 1024 * 1024)
  );
  const maxEnvelopeBytes = Math.max(
    4 * 1024 * 1024,
    Math.min(128 * 1024 * 1024, Number(process.env.PG_MAX_EXTENDED_SNAPSHOT_BYTES || 64 * 1024 * 1024) || 64 * 1024 * 1024)
  );

  try {
    const sizeRes = await pool.query(
      `SELECT octet_length(payload_json) AS payload_bytes FROM pg_institution_snapshots WHERE snapshot_key = $1`,
      [EXTENDED_SNAPSHOT_KEY]
    );
    const rawBytes = sizeRes?.rows?.[0]?.payload_bytes;
    if (typeof rawBytes === 'number' || (typeof rawBytes === 'string' && /^\d+$/.test(rawBytes))) {
      const byteLen = Number(rawBytes);
      if (byteLen === 0) {
        return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
      }
      if (byteLen > maxEnvelopeBytes) {
        console.warn(
          `[PostgresStore] Skipped extended snapshot boot hydration (${byteLen} bytes > ${maxEnvelopeBytes} byte safety limit).`
        );
        return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
      }
    }
  } catch {
    // Fallback for mock pools without octet_length support
  }

  const remoteRes = await pool.query(
    `SELECT payload_json FROM pg_institution_snapshots WHERE snapshot_key = $1`,
    [EXTENDED_SNAPSHOT_KEY]
  );
  if (remoteRes.rows.length === 0 || !remoteRes.rows[0]?.payload_json) {
    return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
  }

  let raw: unknown = remoteRes.rows[0].payload_json;
  remoteRes.rows.length = 0;

  let base64Source: string | { raw: string; start: number; end: number } | null = null;
  if (typeof raw === 'string') {
    const meta = extractEnvelopeMetadata(raw);
    if (meta.format !== 'gzip-base64-json-v1') {
      raw = null;
      return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
    }
    const range = findEnvelopeDataRange(raw);
    if (!range) {
      raw = null;
      return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
    }
    base64Source = { raw, start: range.start, end: range.end };
  } else if (raw && typeof raw === 'object') {
    const env = raw as Partial<ExtendedSnapshotEnvelope>;
    if (env.format !== 'gzip-base64-json-v1' || typeof env.data !== 'string' || !env.data) {
      raw = null;
      return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
    }
    base64Source = env.data;
    env.data = '';
  }
  raw = null;

  if (!base64Source) {
    return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
  }

  let result: {
    tablesRestored: number;
    rowsRestored: number;
    skippedMissingTables: string[];
    tableCounts: Record<string, number>;
  };
  try {
    result = await streamRestoreExtendedSnapshotTables(sqliteDb, base64Source, maxDecompressedBytes);
  } catch (err) {
    console.warn(
      `[PostgresStore] Skipped extended snapshot streaming restore to protect RAM (${err instanceof Error ? err.message : String(err)}).`
    );
    return { hydrated: false, tablesRestored: 0, rowsRestored: 0, skippedMissingTables: [], tableCounts: {} };
  } finally {
    base64Source = null;
  }

  if (result.skippedMissingTables.length > 0) {
    console.warn(
      `[PostgresStore] Extended snapshot hydration skipped ${result.skippedMissingTables.length} missing local table(s): ${result.skippedMissingTables.join(', ')}`
    );
  }

  return { hydrated: true, ...result };
}

/**
 * Full-history zero-truncation keyset-paginated reader for PostgreSQL `pg_market_data`.
 * Enables research & backtesting across 100% of multi-year candles with O(batchSize) RAM.
 */
export async function streamAllMarketDataFromPostgres(
  options: {
    symbol?: string;
    timeframe?: string;
    batchSize?: number;
    poolOverride?: Pool | null;
  },
  onBatch: (rows: Array<Record<string, unknown>>) => void | Promise<void>
): Promise<{ batches: number; totalRows: number }> {
  const pool = options.poolOverride !== undefined ? options.poolOverride : await getPostgresPool();
  if (!pool) return { batches: 0, totalRows: 0 };

  const batchSize = Math.max(100, Math.min(2000, Number(options.batchSize || 500) || 500));
  let cursorTs: string | null = null;
  let cursorSymbol = '';
  let cursorTf = '';
  let cursorSrc = '';
  let batches = 0;
  let totalRows = 0;

  for (;;) {
    const conds: string[] = [];
    const params: unknown[] = [];
    if (options.symbol) {
      params.push(options.symbol);
      conds.push(`symbol = $${params.length}`);
    }
    if (options.timeframe) {
      params.push(options.timeframe);
      conds.push(`timeframe = $${params.length}`);
    }
    if (cursorTs !== null) {
      params.push(cursorTs, cursorSymbol, cursorTf, cursorSrc);
      const p1 = params.length - 3;
      const p2 = params.length - 2;
      const p3 = params.length - 1;
      const p4 = params.length;
      conds.push(`(ts, symbol, timeframe, data_source) > ($${p1}::bigint, $${p2}, $${p3}, $${p4})`);
    }
    params.push(batchSize);
    const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const sql = `SELECT symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
                 FROM pg_market_data ${whereSql}
                 ORDER BY ts ASC, symbol ASC, timeframe ASC, data_source ASC
                 LIMIT $${params.length}`;
    const res = await pool.query(sql, params);
    if (!res.rows || res.rows.length === 0) break;

    batches += 1;
    totalRows += res.rows.length;
    const last = res.rows[res.rows.length - 1];
    cursorTs = String(last.ts);
    cursorSymbol = String(last.symbol || '');
    cursorTf = String(last.timeframe || '');
    cursorSrc = String(last.data_source || '');

    await onBatch(res.rows);
    if (res.rows.length < batchSize) break;
  }

  return { batches, totalRows };
}

export async function pushInstitutionSnapshotToPostgres(
  sqliteDb: Database.Database,
  poolOverride?: Pool | null
): Promise<boolean> {
  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) return false;

  let hasAnyError = false;
  const recordSectionError = (err: unknown) => {
    hasAnyError = true;
    pgLastError = err instanceof Error ? err.message : String(err);
    console.warn('[PostgresStore] Snapshot section error:', pgLastError);
  };

  try {
    const rawSettings = sqliteDb.prepare(`SELECT * FROM institution_settings`).all() as Array<{
      key?: string;
      [k: string]: unknown;
    }>;
    const safeSettings = rawSettings.filter((row) => !row?.key || !isSensitiveSettingKey(String(row.key)));
    const payload = {
      strategies: sqliteDb.prepare(`SELECT * FROM strategies`).all(),
      decisions: sqliteDb.prepare(`SELECT * FROM decisions ORDER BY created_at DESC LIMIT 200`).all(),
      tasks: sqliteDb.prepare(`SELECT * FROM tasks ORDER BY created_at DESC LIMIT 200`).all(),
      memory_records: sqliteDb.prepare(`SELECT * FROM memory_records ORDER BY created_at DESC LIMIT 200`).all(),
      institution_settings: safeSettings,
    };
    await pool.query(
      `INSERT INTO pg_institution_snapshots (snapshot_key, payload_json, updated_at)
       VALUES ('CORE_STATE', $1, $2)
       ON CONFLICT (snapshot_key) DO UPDATE SET
         payload_json = EXCLUDED.payload_json,
         updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(payload), new Date().toISOString()]
    );
  } catch (err) {
    recordSectionError(err);
  }

  // 0. Backfill users, user_sessions, and user_workspace_state so transient PG blips never lose accounts/sessions
  try {
    const hasUsersTable = sqliteDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'`).get();
    if (hasUsersTable) {
      const localUsers = sqliteDb
        .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at FROM users`)
        .all() as Array<Record<string, unknown>>;
      for (const u of localUsers) {
        try {
          await pool.query(
            `INSERT INTO pg_institution_users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (id) DO UPDATE SET
               email = EXCLUDED.email,
               full_name = EXCLUDED.full_name,
               password_hash = EXCLUDED.password_hash,
               role_id = EXCLUDED.role_id,
               status = EXCLUDED.status,
               firebase_uid = COALESCE(EXCLUDED.firebase_uid, pg_institution_users.firebase_uid),
               last_login_at = COALESCE(EXCLUDED.last_login_at, pg_institution_users.last_login_at)`,
            [
              String(u.id),
              String(u.email),
              String(u.full_name),
              String(u.password_hash),
              String(u.role_id),
              String(u.status),
              u.firebase_uid == null ? null : String(u.firebase_uid),
              toIsoTimestamp(u.created_at),
              toOptionalIsoTimestamp(u.last_login_at),
            ]
          );
        } catch (userErr) {
          console.warn(
            `[PostgresStore] Backfill user skipped (${String(u.id)}):`,
            userErr instanceof Error ? userErr.message : String(userErr)
          );
        }
      }
    }

    const hasSessionsTable = sqliteDb
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_sessions'`)
      .get();
    if (hasSessionsTable) {
      const localSessions = sqliteDb
        .prepare(
          `SELECT id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at
           FROM user_sessions
           ORDER BY last_active_at DESC
           LIMIT 500`
        )
        .all() as Array<Record<string, unknown>>;
      for (const s of localSessions) {
        try {
          await pool.query(
            `INSERT INTO pg_user_sessions (id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (id) DO UPDATE SET
               refresh_token_hash = EXCLUDED.refresh_token_hash,
               access_jti = CASE
                 WHEN EXCLUDED.last_active_at >= pg_user_sessions.last_active_at THEN EXCLUDED.access_jti
                 ELSE pg_user_sessions.access_jti
               END,
               expires_at = CASE
                 WHEN EXCLUDED.last_active_at >= pg_user_sessions.last_active_at THEN EXCLUDED.expires_at
                 ELSE pg_user_sessions.expires_at
               END,
               last_active_at = CASE
                 WHEN EXCLUDED.last_active_at >= pg_user_sessions.last_active_at THEN EXCLUDED.last_active_at
                 ELSE pg_user_sessions.last_active_at
               END,
               revoked_at = COALESCE(pg_user_sessions.revoked_at, EXCLUDED.revoked_at)`,
            [
              String(s.id),
              String(s.user_id),
              String(s.refresh_token_hash),
              String(s.access_jti),
              toIntFlag(s.remember_me, 1),
              s.user_agent == null ? null : String(s.user_agent),
              toIsoTimestamp(s.expires_at),
              toIsoTimestamp(s.last_active_at),
              toOptionalIsoTimestamp(s.revoked_at),
              toIsoTimestamp(s.created_at),
            ]
          );
        } catch (sessErr) {
          console.warn(
            `[PostgresStore] Backfill session skipped (${String(s.id)}):`,
            sessErr instanceof Error ? sessErr.message : String(sessErr)
          );
        }
      }
    }

    const hasWsTable = sqliteDb
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_workspace_state'`)
      .get();
    if (hasWsTable) {
      const localWs = sqliteDb
        .prepare(
          `SELECT user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at
           FROM user_workspace_state`
        )
        .all() as Array<Record<string, unknown>>;
      for (const w of localWs) {
        try {
          await pool.query(
            `INSERT INTO pg_user_workspace_state (user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (user_id) DO UPDATE SET
               last_page = EXCLUDED.last_page,
               active_filters_json = EXCLUDED.active_filters_json,
               draft_state_json = EXCLUDED.draft_state_json,
               preferences_json = EXCLUDED.preferences_json,
               last_transaction_id = COALESCE(EXCLUDED.last_transaction_id, pg_user_workspace_state.last_transaction_id),
               updated_at = EXCLUDED.updated_at
             WHERE EXCLUDED.updated_at >= pg_user_workspace_state.updated_at`,
            [
              String(w.user_id),
              String(w.last_page),
              toJsonText(w.active_filters_json, '{}'),
              toJsonText(w.draft_state_json, '{}'),
              toJsonText(w.preferences_json, '{}'),
              w.last_transaction_id == null ? null : String(w.last_transaction_id),
              toIsoTimestamp(w.updated_at),
            ]
          );
        } catch (wsErr) {
          console.warn(
            `[PostgresStore] Backfill workspace skipped (${String(w.user_id)}):`,
            wsErr instanceof Error ? wsErr.message : String(wsErr)
          );
        }
      }
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 1. accounts
  try {
    const accounts = sqliteDb.prepare(`SELECT * FROM accounts`).all() as Array<Record<string, unknown>>;
    for (const a of accounts) {
      await pool.query(
        `INSERT INTO pg_accounts (
          id, label, account_type, broker_name, currency, balance, equity,
          used_margin, available_margin, margin_level, daily_pnl, current_drawdown,
          max_drawdown, connection_status, is_demo, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (id) DO UPDATE SET
          label = EXCLUDED.label,
          account_type = EXCLUDED.account_type,
          broker_name = EXCLUDED.broker_name,
          currency = EXCLUDED.currency,
          balance = EXCLUDED.balance,
          equity = EXCLUDED.equity,
          used_margin = EXCLUDED.used_margin,
          available_margin = EXCLUDED.available_margin,
          margin_level = EXCLUDED.margin_level,
          daily_pnl = EXCLUDED.daily_pnl,
          current_drawdown = EXCLUDED.current_drawdown,
          max_drawdown = EXCLUDED.max_drawdown,
          connection_status = EXCLUDED.connection_status,
          is_demo = EXCLUDED.is_demo,
          updated_at = EXCLUDED.updated_at
        WHERE (
          pg_accounts.account_type = 'UNLINKED'
          AND pg_accounts.connection_status = 'NOT_CONNECTED'
          AND pg_accounts.balance IS NULL
        ) OR (
          NOT (
            EXCLUDED.account_type = 'UNLINKED'
            AND EXCLUDED.connection_status = 'NOT_CONNECTED'
            AND EXCLUDED.balance IS NULL
          )
          AND EXCLUDED.updated_at >= pg_accounts.updated_at
        )`,
        [
          String(a.id),
          String(a.label),
          String(a.account_type),
          a.broker_name ?? null,
          String(a.currency || 'USD'),
          toNullableNumber(a.balance),
          toNullableNumber(a.equity),
          toNullableNumber(a.used_margin),
          toNullableNumber(a.available_margin),
          toNullableNumber(a.margin_level),
          toNullableNumber(a.daily_pnl),
          toNullableNumber(a.current_drawdown),
          toNullableNumber(a.max_drawdown),
          String(a.connection_status || 'NOT_CONNECTED'),
          toIntFlag(a.is_demo, 0),
          toIsoTimestamp(a.updated_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 2. strategies
  try {
    const strategies = sqliteDb.prepare(`SELECT * FROM strategies`).all() as Array<Record<string, unknown>>;
    for (const s of strategies) {
      await pool.query(
        `INSERT INTO pg_strategies (
          id, name, code, status, market_regime, timeframe,
          backtest_status, oos_status, demo_status, hypothesis, entry_rules,
          exit_rules, stop_loss_rule, take_profit_rule, trade_management,
          no_trade_conditions, risk_notes, params_json, current_version,
          created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          code = EXCLUDED.code,
          status = EXCLUDED.status,
          market_regime = EXCLUDED.market_regime,
          timeframe = EXCLUDED.timeframe,
          backtest_status = EXCLUDED.backtest_status,
          oos_status = EXCLUDED.oos_status,
          demo_status = EXCLUDED.demo_status,
          hypothesis = EXCLUDED.hypothesis,
          entry_rules = EXCLUDED.entry_rules,
          exit_rules = EXCLUDED.exit_rules,
          stop_loss_rule = EXCLUDED.stop_loss_rule,
          take_profit_rule = EXCLUDED.take_profit_rule,
          trade_management = EXCLUDED.trade_management,
          no_trade_conditions = EXCLUDED.no_trade_conditions,
          risk_notes = EXCLUDED.risk_notes,
          params_json = EXCLUDED.params_json,
          current_version = EXCLUDED.current_version,
          updated_at = EXCLUDED.updated_at
        WHERE (
          pg_strategies.status = 'DRAFT'
          AND pg_strategies.backtest_status = 'NOT_RUN'
          AND pg_strategies.oos_status = 'NOT_RUN'
          AND pg_strategies.demo_status = 'NOT_RUN'
        ) OR (
          NOT (
            EXCLUDED.status = 'DRAFT'
            AND EXCLUDED.backtest_status = 'NOT_RUN'
            AND EXCLUDED.oos_status = 'NOT_RUN'
            AND EXCLUDED.demo_status = 'NOT_RUN'
          )
          AND EXCLUDED.updated_at >= pg_strategies.updated_at
        )`,
        [
          String(s.id),
          String(s.name),
          String(s.code),
          String(s.status || 'DRAFT'),
          String(s.market_regime),
          String(s.timeframe),
          String(s.backtest_status || 'NOT_RUN'),
          String(s.oos_status || 'NOT_RUN'),
          String(s.demo_status || 'NOT_RUN'),
          String(s.hypothesis),
          String(s.entry_rules),
          String(s.exit_rules),
          String(s.stop_loss_rule),
          String(s.take_profit_rule),
          String(s.trade_management),
          String(s.no_trade_conditions),
          String(s.risk_notes),
          toJsonText(s.params_json, '{}'),
          String(s.current_version || '1.0.0'),
          toIsoTimestamp(s.created_at),
          toIsoTimestamp(s.updated_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 3. strategy_versions
  try {
    const stratVers = sqliteDb.prepare(`SELECT * FROM strategy_versions`).all() as Array<Record<string, unknown>>;
    for (const sv of stratVers) {
      await pool.query(
        `INSERT INTO pg_strategy_versions (id, strategy_id, version, changelog, params_json, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(sv.id),
          String(sv.strategy_id),
          String(sv.version),
          String(sv.changelog),
          toJsonText(sv.params_json, '{}'),
          String(sv.created_by),
          toIsoTimestamp(sv.created_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 4. opportunities
  try {
    const opportunities = sqliteDb
      .prepare(`SELECT * FROM opportunities ORDER BY updated_at DESC LIMIT 500`)
      .all() as Array<Record<string, unknown>>;
    for (const o of opportunities) {
      await pool.query(
        `INSERT INTO pg_opportunities (
          id, strategy_id, symbol, timeframe, direction, strategy_conditions,
          data_quality, timeframe_alignment, execution_cost_estimate, risk_assessment,
          status, is_demo, reviewed_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          reviewed_by = COALESCE(EXCLUDED.reviewed_by, pg_opportunities.reviewed_by),
          risk_assessment = EXCLUDED.risk_assessment,
          updated_at = EXCLUDED.updated_at
        WHERE EXCLUDED.updated_at >= pg_opportunities.updated_at`,
        [
          String(o.id),
          String(o.strategy_id),
          String(o.symbol),
          String(o.timeframe),
          String(o.direction),
          String(o.strategy_conditions),
          String(o.data_quality),
          String(o.timeframe_alignment),
          Number(o.execution_cost_estimate ?? 0),
          String(o.risk_assessment),
          String(o.status || 'DETECTED'),
          toIntFlag(o.is_demo, 0),
          o.reviewed_by ?? null,
          toIsoTimestamp(o.created_at),
          toIsoTimestamp(o.updated_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 5. positions
  try {
    const positions = sqliteDb
      .prepare(`SELECT * FROM positions ORDER BY opened_at DESC LIMIT 1000`)
      .all() as Array<Record<string, unknown>>;
    for (const p of positions) {
      await pool.query(
        `INSERT INTO pg_positions (
          id, account_id, symbol, direction, lots, open_price, stop_loss, take_profit,
          unrealized_pnl, status, opened_at, user_id, close_price, realized_pnl,
          commission, spread, margin_used, price_source, trading_session_id, notes, closed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (id) DO UPDATE SET
          stop_loss = EXCLUDED.stop_loss,
          take_profit = EXCLUDED.take_profit,
          unrealized_pnl = EXCLUDED.unrealized_pnl,
          status = EXCLUDED.status,
          close_price = COALESCE(EXCLUDED.close_price, pg_positions.close_price),
          realized_pnl = COALESCE(EXCLUDED.realized_pnl, pg_positions.realized_pnl),
          commission = EXCLUDED.commission,
          spread = EXCLUDED.spread,
          margin_used = EXCLUDED.margin_used,
          notes = COALESCE(EXCLUDED.notes, pg_positions.notes),
          closed_at = COALESCE(EXCLUDED.closed_at, pg_positions.closed_at)
        WHERE pg_positions.status != 'CLOSED' OR EXCLUDED.status = 'CLOSED'`,
        [
          String(p.id),
          String(p.account_id),
          String(p.symbol),
          String(p.direction),
          Number(p.lots),
          Number(p.open_price),
          toNullableNumber(p.stop_loss),
          toNullableNumber(p.take_profit),
          toNullableNumber(p.unrealized_pnl),
          String(p.status || 'OPEN'),
          toIsoTimestamp(p.opened_at),
          p.user_id ?? null,
          toNullableNumber(p.close_price),
          toNullableNumber(p.realized_pnl),
          Number(p.commission ?? 0),
          Number(p.spread ?? 0),
          Number(p.margin_used ?? 0),
          p.price_source ?? null,
          p.trading_session_id ?? null,
          p.notes ?? null,
          toOptionalIsoTimestamp(p.closed_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 6. orders
  try {
    const orders = sqliteDb
      .prepare(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 1000`)
      .all() as Array<Record<string, unknown>>;
    for (const o of orders) {
      await pool.query(
        `INSERT INTO pg_orders (
          id, account_id, opportunity_id, symbol, order_type, direction, lots,
          requested_price, stop_loss, take_profit, status, created_by, created_at,
          filled_price, price_source
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          filled_price = COALESCE(EXCLUDED.filled_price, pg_orders.filled_price),
          price_source = COALESCE(EXCLUDED.price_source, pg_orders.price_source)
        WHERE pg_orders.status = 'PENDING_RISK' OR EXCLUDED.status != 'PENDING_RISK'`,
        [
          String(o.id),
          String(o.account_id),
          o.opportunity_id ?? null,
          String(o.symbol),
          String(o.order_type),
          String(o.direction),
          Number(o.lots),
          toNullableNumber(o.requested_price),
          toNullableNumber(o.stop_loss),
          toNullableNumber(o.take_profit),
          String(o.status || 'PENDING_RISK'),
          String(o.created_by),
          toIsoTimestamp(o.created_at),
          toNullableNumber(o.filled_price),
          o.price_source ?? null,
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 7. autonomous_cycles
  try {
    const cycles = sqliteDb
      .prepare(`SELECT * FROM autonomous_cycles ORDER BY started_at DESC LIMIT 500`)
      .all() as Array<Record<string, unknown>>;
    for (const c of cycles) {
      await pool.query(
        `INSERT INTO pg_autonomous_cycles (
          id, trigger_source, status, signal, confidence, market_price, market_regime,
          decision_id, opportunity_id, leadership_cycle_id, audit_approval_status,
          trade_executed, trade_position_id, trade_skip_reason, steps_json,
          error_message, duration_ms, started_at, completed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
        ON CONFLICT (id) DO NOTHING`,
        [
          String(c.id),
          String(c.trigger_source),
          String(c.status),
          String(c.signal),
          Number(c.confidence ?? 0),
          toNullableNumber(c.market_price),
          c.market_regime ?? null,
          c.decision_id ?? null,
          c.opportunity_id ?? null,
          c.leadership_cycle_id ?? null,
          String(c.audit_approval_status),
          toIntFlag(c.trade_executed, 0),
          c.trade_position_id ?? null,
          c.trade_skip_reason ?? null,
          toJsonText(c.steps_json, '[]'),
          c.error_message ?? null,
          Number(c.duration_ms ?? 0),
          toIsoTimestamp(c.started_at),
          toIsoTimestamp(c.completed_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 8. decisions
  try {
    const decisions = sqliteDb
      .prepare(`SELECT * FROM decisions ORDER BY created_at DESC LIMIT 500`)
      .all() as Array<Record<string, unknown>>;
    for (const d of decisions) {
      await pool.query(
        `INSERT INTO pg_decisions (
          id, decision_type, title, rationale, target_type, target_id,
          risk_clearance, audit_clearance, issued_by, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (id) DO NOTHING`,
        [
          String(d.id),
          String(d.decision_type),
          String(d.title),
          String(d.rationale),
          d.target_type ?? null,
          d.target_id ?? null,
          String(d.risk_clearance),
          String(d.audit_clearance),
          String(d.issued_by),
          toIsoTimestamp(d.created_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 9. market_data (full history paginated in chronological 500-row batches, no LIMIT 2500 truncation)
  try {
    type NormalizedMarketCandle = {
      id: number;
      symbol: string;
      timeframe: string;
      ts: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      spread: number | null;
      data_source: string;
      is_demo: number;
    };

    const CHUNK = 500;
    const selectBatchStmt = sqliteDb.prepare(
      `SELECT rowid AS _cursor_rowid, * FROM market_data
       WHERE (ts > ?)
          OR (ts = ? AND symbol > ?)
          OR (ts = ? AND symbol = ? AND timeframe > ?)
          OR (ts = ? AND symbol = ? AND timeframe = ? AND data_source > ?)
          OR (ts = ? AND symbol = ? AND timeframe = ? AND data_source = ? AND rowid > ?)
       ORDER BY ts ASC, symbol ASC, timeframe ASC, data_source ASC, rowid ASC
       LIMIT ?`
    );
    const selectFirstStmt = sqliteDb.prepare(
      `SELECT rowid AS _cursor_rowid, * FROM market_data ORDER BY ts ASC, symbol ASC, timeframe ASC, data_source ASC, rowid ASC LIMIT ?`
    );

    let lastTs: number | null = null;
    let lastSym = '';
    let lastTf = '';
    let lastSrc = '';
    let lastRowId = -1;
    let offset = 0;

    for (;;) {
      const rawCandles = (
        lastTs === null
          ? selectFirstStmt.all(CHUNK)
          : selectBatchStmt.all(
              lastTs,
              lastTs, lastSym,
              lastTs, lastSym, lastTf,
              lastTs, lastSym, lastTf, lastSrc,
              lastTs, lastSym, lastTf, lastSrc, lastRowId,
              CHUNK
            )
      ) as Array<Record<string, unknown>>;
      if (rawCandles.length === 0) break;
      const tailRow = rawCandles[rawCandles.length - 1];
      lastTs = Number(tailRow.ts);
      lastSym = String(tailRow.symbol ?? '');
      lastTf = String(tailRow.timeframe ?? '');
      lastSrc = String(tailRow.data_source ?? '');
      lastRowId = Number(tailRow._cursor_rowid ?? -1);
      offset += rawCandles.length;

      const dedupedCandlesMap = new Map<string, NormalizedMarketCandle>();
      for (let idx = 0; idx < rawCandles.length; idx++) {
        const r = rawCandles[idx];
        const symbol = String(r.symbol ?? '');
        const timeframe = String(r.timeframe ?? '');
        const dataSource = String(r.data_source ?? '');
        const rawTs = Number(r.ts);
        const open = Number(r.open);
        const high = Number(r.high);
        const low = Number(r.low);
        const close = Number(r.close);

        if (
          !symbol ||
          !timeframe ||
          !dataSource ||
          !Number.isFinite(rawTs) ||
          !Number.isFinite(open) ||
          !Number.isFinite(high) ||
          !Number.isFinite(low) ||
          !Number.isFinite(close)
        ) {
          continue;
        }

        const ts = Math.trunc(rawTs);
        const volumeRaw = Number(r.volume ?? 0);
        const volume = Number.isFinite(volumeRaw) ? volumeRaw : 0;
        const spread = toNullableNumber(r.spread);
        const isDemo = toIntFlag(r.is_demo, 0);
        const rowId = toNullableNumber(r.id) ?? offset + idx;

        const conflictKey = `${symbol}\u0000${timeframe}\u0000${ts}\u0000${dataSource}`;
        const existing = dedupedCandlesMap.get(conflictKey);
        if (!existing) {
          dedupedCandlesMap.set(conflictKey, {
            id: rowId,
            symbol,
            timeframe,
            ts,
            open,
            high,
            low,
            close,
            volume,
            spread,
            data_source: dataSource,
            is_demo: isDemo,
          });
        } else {
          const incomingIsNewer = rowId >= existing.id;
          existing.high = Math.max(existing.high, high);
          existing.low = Math.min(existing.low, low);
          existing.volume = Math.max(existing.volume, volume);
          if (incomingIsNewer) {
            existing.id = rowId;
            existing.open = open;
            existing.close = close;
            existing.spread = spread ?? existing.spread;
            existing.is_demo = isDemo;
          } else {
            existing.spread = existing.spread ?? spread;
          }
        }
      }

      const slice = Array.from(dedupedCandlesMap.values());
      if (slice.length === 0) continue;
      await pool.query(
        `INSERT INTO pg_market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::bigint[], $4::double precision[], $5::double precision[],
           $6::double precision[], $7::double precision[], $8::double precision[], $9::double precision[],
           $10::text[], $11::integer[]
         )
         ON CONFLICT (symbol, timeframe, ts, data_source) DO UPDATE SET
           high = GREATEST(pg_market_data.high, EXCLUDED.high),
           low = LEAST(pg_market_data.low, EXCLUDED.low),
           close = EXCLUDED.close,
           volume = GREATEST(pg_market_data.volume, EXCLUDED.volume),
           spread = COALESCE(EXCLUDED.spread, pg_market_data.spread)`,
        [
          slice.map((r) => r.symbol),
          slice.map((r) => r.timeframe),
          slice.map((r) => r.ts),
          slice.map((r) => r.open),
          slice.map((r) => r.high),
          slice.map((r) => r.low),
          slice.map((r) => r.close),
          slice.map((r) => r.volume),
          slice.map((r) => r.spread),
          slice.map((r) => r.data_source),
          slice.map((r) => r.is_demo),
        ]
      );
      if (rawCandles.length < CHUNK) break;
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 10. risk_profiles
  try {
    const profiles = sqliteDb.prepare(`SELECT * FROM risk_profiles`).all() as Array<Record<string, unknown>>;
    for (const rp of profiles) {
      await pool.query(
        `INSERT INTO pg_risk_profiles (
          id, name, max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct,
          max_open_lots, min_margin_level_pct, broker_contract_size, broker_tick_size,
          broker_tick_value, broker_leverage, broker_min_lot, broker_lot_step, broker_max_lot,
          halted, halt_reason, updated_by, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          max_daily_drawdown_pct = EXCLUDED.max_daily_drawdown_pct,
          max_total_drawdown_pct = EXCLUDED.max_total_drawdown_pct,
          max_risk_per_trade_pct = EXCLUDED.max_risk_per_trade_pct,
          max_open_lots = EXCLUDED.max_open_lots,
          min_margin_level_pct = EXCLUDED.min_margin_level_pct,
          broker_contract_size = EXCLUDED.broker_contract_size,
          broker_tick_size = EXCLUDED.broker_tick_size,
          broker_tick_value = EXCLUDED.broker_tick_value,
          broker_leverage = EXCLUDED.broker_leverage,
          broker_min_lot = EXCLUDED.broker_min_lot,
          broker_lot_step = EXCLUDED.broker_lot_step,
          broker_max_lot = EXCLUDED.broker_max_lot,
          halted = EXCLUDED.halted,
          halt_reason = EXCLUDED.halt_reason,
          updated_by = EXCLUDED.updated_by,
          updated_at = EXCLUDED.updated_at
        WHERE (
          pg_risk_profiles.broker_contract_size IS NULL
          AND pg_risk_profiles.updated_by IS NULL
        ) OR (
          NOT (
            EXCLUDED.broker_contract_size IS NULL
            AND EXCLUDED.updated_by IS NULL
          )
          AND EXCLUDED.updated_at >= pg_risk_profiles.updated_at
        )`,
        [
          String(rp.id),
          String(rp.name),
          Number(rp.max_daily_drawdown_pct),
          Number(rp.max_total_drawdown_pct),
          Number(rp.max_risk_per_trade_pct),
          Number(rp.max_open_lots),
          Number(rp.min_margin_level_pct),
          toNullableNumber(rp.broker_contract_size),
          toNullableNumber(rp.broker_tick_size),
          toNullableNumber(rp.broker_tick_value),
          toNullableNumber(rp.broker_leverage),
          toNullableNumber(rp.broker_min_lot),
          toNullableNumber(rp.broker_lot_step),
          toNullableNumber(rp.broker_max_lot),
          toIntFlag(rp.halted, 0),
          rp.halt_reason ?? null,
          rp.updated_by ?? null,
          toIsoTimestamp(rp.updated_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 11. risk_events
  try {
    const riskEvents = sqliteDb
      .prepare(`SELECT * FROM risk_events ORDER BY created_at DESC LIMIT 500`)
      .all() as Array<Record<string, unknown>>;
    for (const re of riskEvents) {
      await pool.query(
        `INSERT INTO pg_risk_events (id, event_type, severity, message, target_ref, action_taken, actor_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(re.id),
          String(re.event_type),
          String(re.severity),
          String(re.message),
          re.target_ref ?? null,
          String(re.action_taken),
          String(re.actor_id),
          toIsoTimestamp(re.created_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 12. audit_logs (keep earliest genesis head + latest tail so SHA-256 chain remains unbroken)
  try {
    const totalAudit = (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM audit_logs`).get() as { c: number }).c;
    let auditRows: Array<Record<string, unknown>>;
    if (totalAudit <= 2500) {
      auditRows = sqliteDb.prepare(`SELECT * FROM audit_logs ORDER BY id ASC`).all() as Array<Record<string, unknown>>;
    } else {
      const head = sqliteDb.prepare(`SELECT * FROM audit_logs ORDER BY id ASC LIMIT 500`).all() as Array<Record<string, unknown>>;
      const tail = sqliteDb.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 2000`).all() as Array<Record<string, unknown>>;
      const seen = new Set<number>();
      auditRows = [...head, ...tail.reverse()].filter((row) => {
        const id = Number(row.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }
    const CHUNK = 500;
    for (let i = 0; i < auditRows.length; i += CHUNK) {
      const slice = auditRows.slice(i, i + CHUNK);
      await pool.query(
        `INSERT INTO pg_audit_logs (record_hash, source_seq, actor_id, actor_role, action, target_type, target_id, details_json, prev_hash, created_at)
         SELECT * FROM UNNEST(
           $1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::text[], $9::text[], $10::text[]
         )
         ON CONFLICT (record_hash) DO NOTHING`,
        [
          slice.map((r) => String(r.record_hash)),
          slice.map((r) => Number(r.id ?? 0)),
          slice.map((r) => String(r.actor_id)),
          slice.map((r) => String(r.actor_role)),
          slice.map((r) => String(r.action)),
          slice.map((r) => String(r.target_type)),
          slice.map((r) => (r.target_id !== null && r.target_id !== undefined ? String(r.target_id) : null)),
          slice.map((r) => toJsonText(r.details_json, '{}')),
          slice.map((r) => String(r.prev_hash)),
          slice.map((r) => toIsoTimestamp(r.created_at)),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 13. system_events
  try {
    const sysEvents = sqliteDb
      .prepare(`SELECT * FROM system_events ORDER BY created_at DESC LIMIT 500`)
      .all() as Array<Record<string, unknown>>;
    for (const se of sysEvents) {
      await pool.query(
        `INSERT INTO pg_system_events (id, category, severity, title, details, actor_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(se.id),
          String(se.category),
          String(se.severity),
          String(se.title),
          String(se.details),
          se.actor_id ?? null,
          toIsoTimestamp(se.created_at),
        ]
      );
    }
  } catch (err) {
    recordSectionError(err);
  }

  // 14. Mind shadow learning tables
  try {
    await pushMindLearningToPostgres(pool, sqliteDb);
  } catch (err) {
    recordSectionError(err);
  }

  // Extended institutional SQLite tables snapshot (gzipped in pg_institution_snapshots)
  try {
    await pushExtendedSqliteSnapshotToPostgres(sqliteDb, pool);
  } catch (err) {
    recordSectionError(err);
  }

  if (!hasAnyError) {
    pgLastError = null;
  }
  return !hasAnyError;
}

export async function hydrateFromPostgresOnDemand(
  sqliteDb: Database.Database,
  poolOverride?: Pool | null
): Promise<{
  hydrated: boolean;
  restoredCounts: Record<string, number>;
}> {
  if (!poolOverride && activeHydrationPromise) {
    return activeHydrationPromise;
  }

  const run = () => runHydrateFromPostgresOnDemandImpl(sqliteDb, poolOverride);
  if (poolOverride) {
    return run();
  }
  const p = run().finally(() => {
    if (activeHydrationPromise === p) activeHydrationPromise = null;
  });
  activeHydrationPromise = p;
  return p;
}

async function runHydrateFromPostgresOnDemandImpl(
  sqliteDb: Database.Database,
  poolOverride?: Pool | null
): Promise<{
  hydrated: boolean;
  restoredCounts: Record<string, number>;
}> {
  const restoredCounts: Record<string, number> = {
    users: 0,
    sessions: 0,
    workspaces: 0,
    transactions: 0,
    tradingSessions: 0,
    tradingOperations: 0,
    tradingReports: 0,
    accounts: 0,
    strategies: 0,
    strategyVersions: 0,
    opportunities: 0,
    positions: 0,
    orders: 0,
    autonomousCycles: 0,
    decisions: 0,
    marketData: 0,
    riskProfiles: 0,
    riskEvents: 0,
    auditLogs: 0,
    systemEvents: 0,
    institutionSettings: 0,
    mindStressSimulations: 0,
    mindWeightVersions: 0,
    mindRewardEvaluations: 0,
    mindShadowComparisons: 0,
    extendedTables: 0,
    extendedRows: 0,
  };

  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) {
    return { hydrated: false, restoredCounts };
  }

  let anySectionSucceeded = false;

  // Existing auth/workspace/session tables (batched inside synchronous SQLite transaction after PG queries)
  try {
    const [usersRes, sessRes, wsRes, txRes, tsRes, opRes, repRes] = await Promise.all([
      pool.query(`SELECT * FROM pg_institution_users`),
      pool.query(`SELECT * FROM pg_user_sessions ORDER BY last_active_at DESC LIMIT 500`),
      pool.query(`SELECT * FROM pg_user_workspace_state`),
      pool.query(`SELECT * FROM pg_institution_transactions ORDER BY updated_at DESC LIMIT 500`),
      pool.query(`SELECT * FROM pg_trading_sessions`),
      pool.query(`SELECT * FROM pg_trading_session_operations ORDER BY created_at DESC LIMIT 500`),
      pool.query(`SELECT * FROM pg_trading_session_reports ORDER BY created_at DESC LIMIT 250`),
    ]);

    const applyAuthAndSessionBatch = sqliteDb.transaction(() => {
      const findUserByEmail = sqliteDb.prepare(`SELECT id FROM users WHERE email = ?`);
      const upsertUser = sqliteDb.prepare(
        `INSERT INTO users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           email = excluded.email,
           full_name = excluded.full_name,
           password_hash = excluded.password_hash,
           role_id = excluded.role_id,
           status = excluded.status,
           firebase_uid = COALESCE(excluded.firebase_uid, users.firebase_uid),
           last_login_at = CASE
             WHEN excluded.last_login_at IS NOT NULL AND (users.last_login_at IS NULL OR excluded.last_login_at >= users.last_login_at)
               THEN excluded.last_login_at
             ELSE users.last_login_at
           END`
      );
      const validUserIds = new Set<string>(
        (sqliteDb.prepare(`SELECT id FROM users`).all() as Array<{ id: string }>).map((r) => r.id)
      );
      for (const u of usersRes.rows) {
        const emailOwner = findUserByEmail.get(u.email) as { id: string } | undefined;
        if (emailOwner && emailOwner.id !== u.id) {
          console.warn(
            `[PostgresStore] Hydration skipped user ${String(u.id)}: email ${String(u.email)} already bound locally to ${emailOwner.id}.`
          );
          continue;
        }
        const info = upsertUser.run(
          u.id,
          u.email,
          u.full_name,
          u.password_hash,
          u.role_id,
          u.status,
          u.firebase_uid ?? null,
          toIsoTimestamp(u.created_at),
          toOptionalIsoTimestamp(u.last_login_at)
        );
        validUserIds.add(String(u.id));
        restoredCounts.users += info.changes;
      }

      const findSessionByRefreshHash = sqliteDb.prepare(`SELECT id FROM user_sessions WHERE refresh_token_hash = ?`);
      const upsertSess = sqliteDb.prepare(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           refresh_token_hash = excluded.refresh_token_hash,
           access_jti = CASE
             WHEN excluded.last_active_at >= user_sessions.last_active_at THEN excluded.access_jti
             ELSE user_sessions.access_jti
           END,
           expires_at = CASE
             WHEN excluded.last_active_at >= user_sessions.last_active_at THEN excluded.expires_at
             ELSE user_sessions.expires_at
           END,
           last_active_at = CASE
             WHEN excluded.last_active_at >= user_sessions.last_active_at THEN excluded.last_active_at
             ELSE user_sessions.last_active_at
           END,
           revoked_at = COALESCE(user_sessions.revoked_at, excluded.revoked_at)`
      );
      for (const s of sessRes.rows) {
        if (!validUserIds.has(String(s.user_id))) {
          continue;
        }
        const hashOwner = findSessionByRefreshHash.get(s.refresh_token_hash) as { id: string } | undefined;
        if (hashOwner && hashOwner.id !== s.id) {
          console.warn(
            `[PostgresStore] Hydration skipped session ${String(s.id)}: refresh_token_hash already belongs to ${hashOwner.id}.`
          );
          continue;
        }
        const info = upsertSess.run(
          s.id,
          s.user_id,
          s.refresh_token_hash,
          s.access_jti,
          toIntFlag(s.remember_me, 1),
          s.user_agent ?? null,
          toIsoTimestamp(s.expires_at),
          toIsoTimestamp(s.last_active_at),
          toOptionalIsoTimestamp(s.revoked_at),
          toIsoTimestamp(s.created_at)
        );
        restoredCounts.sessions += info.changes;
      }

      const upsertWs = sqliteDb.prepare(
        `INSERT INTO user_workspace_state (user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           last_page = excluded.last_page,
           active_filters_json = excluded.active_filters_json,
           draft_state_json = excluded.draft_state_json,
           preferences_json = excluded.preferences_json,
           last_transaction_id = COALESCE(excluded.last_transaction_id, user_workspace_state.last_transaction_id),
           updated_at = excluded.updated_at
         WHERE excluded.updated_at >= user_workspace_state.updated_at`
      );
      for (const w of wsRes.rows) {
        if (!validUserIds.has(String(w.user_id))) {
          continue;
        }
        const info = upsertWs.run(
          w.user_id,
          w.last_page,
          toJsonText(w.active_filters_json, '{}'),
          toJsonText(w.draft_state_json, '{}'),
          toJsonText(w.preferences_json, '{}'),
          w.last_transaction_id ?? null,
          toIsoTimestamp(w.updated_at)
        );
        restoredCounts.workspaces += info.changes;
      }

      const insTx = sqliteDb.prepare(
        `INSERT OR IGNORE INTO institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const t of txRes.rows) {
        const info = insTx.run(
          t.id,
          t.user_id,
          t.user_email,
          t.user_role,
          t.tx_type,
          t.symbol,
          t.title,
          t.summary,
          toJsonText(t.payload_json, '{}'),
          t.status,
          t.page_context,
          toIsoTimestamp(t.created_at),
          toIsoTimestamp(t.updated_at)
        );
        restoredCounts.transactions += info.changes;
      }

      const insTs = sqliteDb.prepare(
        `INSERT OR IGNORE INTO trading_sessions (id, user_id, user_email, account_ref, symbol, mode, opening_balance, current_balance, closing_balance, realized_pnl, operations_count, status, opened_at, closed_at, notes, closing_report_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of tsRes.rows) {
        const info = insTs.run(
          r.id,
          r.user_id,
          r.user_email,
          r.account_ref,
          r.symbol,
          r.mode,
          Number(r.opening_balance),
          Number(r.current_balance),
          toNullableNumber(r.closing_balance),
          Number(r.realized_pnl ?? 0),
          Number(r.operations_count ?? 0),
          r.status,
          toIsoTimestamp(r.opened_at),
          toOptionalIsoTimestamp(r.closed_at),
          r.notes ?? null,
          r.closing_report_id ?? null,
          toIsoTimestamp(r.updated_at)
        );
        restoredCounts.tradingSessions += info.changes;
      }

      const insOp = sqliteDb.prepare(
        `INSERT OR IGNORE INTO trading_session_operations (id, session_id, user_id, side, symbol, volume, entry_price, exit_price, pnl, balance_after, notes, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const op of opRes.rows) {
        const info = insOp.run(
          op.id,
          op.session_id,
          op.user_id,
          op.side,
          op.symbol,
          Number(op.volume),
          Number(op.entry_price),
          toNullableNumber(op.exit_price),
          Number(op.pnl ?? 0),
          Number(op.balance_after),
          op.notes ?? null,
          op.status,
          toIsoTimestamp(op.created_at)
        );
        restoredCounts.tradingOperations += info.changes;
      }

      const insRep = sqliteDb.prepare(
        `INSERT OR IGNORE INTO trading_session_reports (id, session_id, user_id, opening_balance, closing_balance, total_pnl, total_operations, buy_count, sell_count, summary_json, report_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const rep of repRes.rows) {
        const info = insRep.run(
          rep.id,
          rep.session_id,
          rep.user_id,
          Number(rep.opening_balance),
          Number(rep.closing_balance),
          Number(rep.total_pnl),
          Number(rep.total_operations),
          Number(rep.buy_count),
          Number(rep.sell_count),
          toJsonText(rep.summary_json, '{}'),
          rep.report_hash,
          toIsoTimestamp(rep.created_at)
        );
        restoredCounts.tradingReports += info.changes;
      }
    });
    applyAuthAndSessionBatch();
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    console.warn('[PostgresStore] Auth/session hydration section error:', pgLastError);
  }

  // 1. accounts (parent FK for positions & orders)
  try {
    const res = await pool.query(`SELECT * FROM pg_accounts`);
    const getLocal = sqliteDb.prepare(`SELECT * FROM accounts WHERE id = ?`);
    const insAcc = sqliteDb.prepare(
      `INSERT INTO accounts (
        id, label, account_type, broker_name, currency, balance, equity, used_margin,
        available_margin, margin_level, daily_pnl, current_drawdown, max_drawdown,
        connection_status, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updAcc = sqliteDb.prepare(
      `UPDATE accounts SET
        label = ?, account_type = ?, broker_name = ?, currency = ?, balance = ?,
        equity = ?, used_margin = ?, available_margin = ?, margin_level = ?,
        daily_pnl = ?, current_drawdown = ?, max_drawdown = ?, connection_status = ?,
        is_demo = ?, updated_at = ?
       WHERE id = ?`
    );
    for (const a of res.rows) {
      const id = String(a.id);
      const local = getLocal.get(id) as Record<string, unknown> | undefined;
      const remoteUpdatedAt = toIsoTimestamp(a.updated_at);
      if (!local) {
        const info = insAcc.run(
          id,
          String(a.label),
          String(a.account_type),
          a.broker_name ?? null,
          String(a.currency || 'USD'),
          toNullableNumber(a.balance),
          toNullableNumber(a.equity),
          toNullableNumber(a.used_margin),
          toNullableNumber(a.available_margin),
          toNullableNumber(a.margin_level),
          toNullableNumber(a.daily_pnl),
          toNullableNumber(a.current_drawdown),
          toNullableNumber(a.max_drawdown),
          String(a.connection_status || 'NOT_CONNECTED'),
          toIntFlag(a.is_demo, 0),
          remoteUpdatedAt
        );
        restoredCounts.accounts += info.changes;
        continue;
      }
      const localIsSeed = isUntouchedSeedAccount(local);
      const remoteIsSeed = isUntouchedSeedAccount(a);
      const localUpdatedAt = String(local.updated_at || '');
      if (!remoteIsSeed && (localIsSeed || remoteUpdatedAt > localUpdatedAt)) {
        const info = updAcc.run(
          String(a.label),
          String(a.account_type),
          a.broker_name ?? null,
          String(a.currency || 'USD'),
          toNullableNumber(a.balance),
          toNullableNumber(a.equity),
          toNullableNumber(a.used_margin),
          toNullableNumber(a.available_margin),
          toNullableNumber(a.margin_level),
          toNullableNumber(a.daily_pnl),
          toNullableNumber(a.current_drawdown),
          toNullableNumber(a.max_drawdown),
          String(a.connection_status || 'NOT_CONNECTED'),
          toIntFlag(a.is_demo, 0),
          remoteUpdatedAt,
          id
        );
        restoredCounts.accounts += info.changes;
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 2. strategies (parent FK for strategy_versions & opportunities)
  try {
    const res = await pool.query(`SELECT * FROM pg_strategies`);
    const getById = sqliteDb.prepare(`SELECT * FROM strategies WHERE id = ?`);
    const getByCode = sqliteDb.prepare(`SELECT * FROM strategies WHERE code = ?`);
    const insStrat = sqliteDb.prepare(
      `INSERT INTO strategies (
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status,
        demo_status, hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
        trade_management, no_trade_conditions, risk_notes, params_json, current_version,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updStrat = sqliteDb.prepare(
      `UPDATE strategies SET
        name = ?, status = ?, market_regime = ?, timeframe = ?, backtest_status = ?,
        oos_status = ?, demo_status = ?, hypothesis = ?, entry_rules = ?, exit_rules = ?,
        stop_loss_rule = ?, take_profit_rule = ?, trade_management = ?, no_trade_conditions = ?,
        risk_notes = ?, params_json = ?, current_version = ?, updated_at = ?
       WHERE id = ?`
    );

    for (const s of res.rows) {
      const id = String(s.id);
      const code = String(s.code);
      const remoteUpdatedAt = toIsoTimestamp(s.updated_at);
      const remoteIsSeed = isUntouchedSeedStrategy(s);
      const localById = getById.get(id) as Record<string, unknown> | undefined;
      const localByCode = !localById ? (getByCode.get(code) as Record<string, unknown> | undefined) : undefined;
      const local = localById ?? localByCode;

      if (!local) {
        const info = insStrat.run(
          id,
          String(s.name),
          code,
          String(s.status || 'DRAFT'),
          String(s.market_regime),
          String(s.timeframe),
          String(s.backtest_status || 'NOT_RUN'),
          String(s.oos_status || 'NOT_RUN'),
          String(s.demo_status || 'NOT_RUN'),
          String(s.hypothesis),
          String(s.entry_rules),
          String(s.exit_rules),
          String(s.stop_loss_rule),
          String(s.take_profit_rule),
          String(s.trade_management),
          String(s.no_trade_conditions),
          String(s.risk_notes),
          toJsonText(s.params_json, '{}'),
          String(s.current_version || '1.0.0'),
          toIsoTimestamp(s.created_at),
          remoteUpdatedAt
        );
        restoredCounts.strategies += info.changes;
        continue;
      }

      const localIsSeed = isUntouchedSeedStrategy(local);
      const localUpdatedAt = String(local.updated_at || '');
      if (!remoteIsSeed && (localIsSeed || remoteUpdatedAt > localUpdatedAt)) {
        const info = updStrat.run(
          String(s.name),
          String(s.status || 'DRAFT'),
          String(s.market_regime),
          String(s.timeframe),
          String(s.backtest_status || 'NOT_RUN'),
          String(s.oos_status || 'NOT_RUN'),
          String(s.demo_status || 'NOT_RUN'),
          String(s.hypothesis),
          String(s.entry_rules),
          String(s.exit_rules),
          String(s.stop_loss_rule),
          String(s.take_profit_rule),
          String(s.trade_management),
          String(s.no_trade_conditions),
          String(s.risk_notes),
          toJsonText(s.params_json, '{}'),
          String(s.current_version || '1.0.0'),
          remoteUpdatedAt,
          String(local.id)
        );
        restoredCounts.strategies += info.changes;
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 3. strategy_versions
  try {
    const res = await pool.query(`SELECT * FROM pg_strategy_versions ORDER BY created_at ASC`);
    const hasStrategy = sqliteDb.prepare(`SELECT 1 FROM strategies WHERE id = ?`);
    const insSv = sqliteDb.prepare(
      `INSERT OR IGNORE INTO strategy_versions (id, strategy_id, version, changelog, params_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const sv of res.rows) {
      if (!hasStrategy.get(String(sv.strategy_id))) continue;
      const info = insSv.run(
        String(sv.id),
        String(sv.strategy_id),
        String(sv.version),
        String(sv.changelog),
        toJsonText(sv.params_json, '{}'),
        String(sv.created_by),
        toIsoTimestamp(sv.created_at)
      );
      restoredCounts.strategyVersions += info.changes;
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 4. opportunities (parent FK for orders.opportunity_id)
  try {
    const res = await pool.query(`SELECT * FROM pg_opportunities ORDER BY updated_at DESC LIMIT 500`);
    const hasStrategy = sqliteDb.prepare(`SELECT 1 FROM strategies WHERE id = ?`);
    const getOpp = sqliteDb.prepare(`SELECT updated_at FROM opportunities WHERE id = ?`);
    const insOpp = sqliteDb.prepare(
      `INSERT INTO opportunities (
        id, strategy_id, symbol, timeframe, direction, strategy_conditions, data_quality,
        timeframe_alignment, execution_cost_estimate, risk_assessment, status, is_demo,
        reviewed_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updOpp = sqliteDb.prepare(
      `UPDATE opportunities SET status = ?, reviewed_by = COALESCE(?, reviewed_by), risk_assessment = ?, updated_at = ? WHERE id = ?`
    );
    for (const o of res.rows) {
      if (!hasStrategy.get(String(o.strategy_id))) continue;
      const id = String(o.id);
      const remoteUpdatedAt = toIsoTimestamp(o.updated_at);
      const local = getOpp.get(id) as { updated_at?: string } | undefined;
      if (!local) {
        const info = insOpp.run(
          id,
          String(o.strategy_id),
          String(o.symbol),
          String(o.timeframe),
          String(o.direction),
          String(o.strategy_conditions),
          String(o.data_quality),
          String(o.timeframe_alignment),
          Number(o.execution_cost_estimate ?? 0),
          String(o.risk_assessment),
          String(o.status || 'DETECTED'),
          toIntFlag(o.is_demo, 0),
          o.reviewed_by ?? null,
          toIsoTimestamp(o.created_at),
          remoteUpdatedAt
        );
        restoredCounts.opportunities += info.changes;
      } else if (remoteUpdatedAt > String(local.updated_at || '')) {
        const info = updOpp.run(
          String(o.status || 'DETECTED'),
          o.reviewed_by ?? null,
          String(o.risk_assessment),
          remoteUpdatedAt,
          id
        );
        restoredCounts.opportunities += info.changes;
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 5. positions
  try {
    const res = await pool.query(`SELECT * FROM pg_positions ORDER BY opened_at DESC LIMIT 1000`);
    const hasAccount = sqliteDb.prepare(`SELECT 1 FROM accounts WHERE id = ?`);
    const getPos = sqliteDb.prepare(`SELECT status, closed_at FROM positions WHERE id = ?`);
    const insPos = sqliteDb.prepare(
      `INSERT INTO positions (
        id, account_id, symbol, direction, lots, open_price, stop_loss, take_profit,
        unrealized_pnl, status, opened_at, user_id, close_price, realized_pnl,
        commission, spread, margin_used, price_source, trading_session_id, notes, closed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updPosClose = sqliteDb.prepare(
      `UPDATE positions SET
        status = ?, close_price = COALESCE(?, close_price), realized_pnl = COALESCE(?, realized_pnl),
        unrealized_pnl = ?, commission = ?, spread = ?, notes = COALESCE(?, notes),
        closed_at = COALESCE(?, closed_at)
       WHERE id = ?`
    );
    for (const p of res.rows) {
      if (!hasAccount.get(String(p.account_id))) continue;
      const id = String(p.id);
      const remoteStatus = String(p.status || 'OPEN');
      const remoteClosedAt = toOptionalIsoTimestamp(p.closed_at);
      const local = getPos.get(id) as { status?: string; closed_at?: string | null } | undefined;
      if (!local) {
        const info = insPos.run(
          id,
          String(p.account_id),
          String(p.symbol),
          String(p.direction),
          Number(p.lots),
          Number(p.open_price),
          toNullableNumber(p.stop_loss),
          toNullableNumber(p.take_profit),
          toNullableNumber(p.unrealized_pnl),
          remoteStatus,
          toIsoTimestamp(p.opened_at),
          p.user_id ?? null,
          toNullableNumber(p.close_price),
          toNullableNumber(p.realized_pnl),
          Number(p.commission ?? 0),
          Number(p.spread ?? 0),
          Number(p.margin_used ?? 0),
          p.price_source ?? null,
          p.trading_session_id ?? null,
          p.notes ?? null,
          remoteClosedAt
        );
        restoredCounts.positions += info.changes;
      } else {
        const remoteClosedProgression = local.status !== 'CLOSED' && remoteStatus === 'CLOSED';
        const remoteNewerClose = Boolean(remoteClosedAt && (!local.closed_at || remoteClosedAt > local.closed_at));
        if (remoteClosedProgression || remoteNewerClose) {
          const info = updPosClose.run(
            remoteStatus,
            toNullableNumber(p.close_price),
            toNullableNumber(p.realized_pnl),
            toNullableNumber(p.unrealized_pnl),
            Number(p.commission ?? 0),
            Number(p.spread ?? 0),
            p.notes ?? null,
            remoteClosedAt,
            id
          );
          restoredCounts.positions += info.changes;
        }
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 6. orders
  try {
    const res = await pool.query(`SELECT * FROM pg_orders ORDER BY created_at DESC LIMIT 1000`);
    const hasAccount = sqliteDb.prepare(`SELECT 1 FROM accounts WHERE id = ?`);
    const hasOpp = sqliteDb.prepare(`SELECT 1 FROM opportunities WHERE id = ?`);
    const getOrd = sqliteDb.prepare(`SELECT status FROM orders WHERE id = ?`);
    const insOrd = sqliteDb.prepare(
      `INSERT INTO orders (
        id, account_id, opportunity_id, symbol, order_type, direction, lots,
        requested_price, stop_loss, take_profit, status, created_by, created_at,
        filled_price, price_source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updOrd = sqliteDb.prepare(
      `UPDATE orders SET status = ?, filled_price = COALESCE(?, filled_price), price_source = COALESCE(?, price_source) WHERE id = ?`
    );
    for (const o of res.rows) {
      if (!hasAccount.get(String(o.account_id))) continue;
      const oppId = o.opportunity_id && hasOpp.get(String(o.opportunity_id)) ? String(o.opportunity_id) : null;
      const id = String(o.id);
      const remoteStatus = String(o.status || 'PENDING_RISK');
      const local = getOrd.get(id) as { status?: string } | undefined;
      if (!local) {
        const info = insOrd.run(
          id,
          String(o.account_id),
          oppId,
          String(o.symbol),
          String(o.order_type),
          String(o.direction),
          Number(o.lots),
          toNullableNumber(o.requested_price),
          toNullableNumber(o.stop_loss),
          toNullableNumber(o.take_profit),
          remoteStatus,
          String(o.created_by),
          toIsoTimestamp(o.created_at),
          toNullableNumber(o.filled_price),
          o.price_source ?? null
        );
        restoredCounts.orders += info.changes;
      } else if (local.status === 'PENDING_RISK' && remoteStatus !== 'PENDING_RISK') {
        const info = updOrd.run(
          remoteStatus,
          toNullableNumber(o.filled_price),
          o.price_source ?? null,
          id
        );
        restoredCounts.orders += info.changes;
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 7. autonomous_cycles
  try {
    const res = await pool.query(`SELECT * FROM pg_autonomous_cycles ORDER BY started_at DESC LIMIT 500`);
    const insCycle = sqliteDb.prepare(
      `INSERT OR IGNORE INTO autonomous_cycles (
        id, trigger_source, status, signal, confidence, market_price, market_regime,
        decision_id, opportunity_id, leadership_cycle_id, audit_approval_status,
        trade_executed, trade_position_id, trade_skip_reason, steps_json,
        error_message, duration_ms, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of res.rows) {
      const info = insCycle.run(
        String(c.id),
        String(c.trigger_source),
        String(c.status),
        String(c.signal),
        Number(c.confidence ?? 0),
        toNullableNumber(c.market_price),
        c.market_regime ?? null,
        c.decision_id ?? null,
        c.opportunity_id ?? null,
        c.leadership_cycle_id ?? null,
        String(c.audit_approval_status),
        toIntFlag(c.trade_executed, 0),
        c.trade_position_id ?? null,
        c.trade_skip_reason ?? null,
        toJsonText(c.steps_json, '[]'),
        c.error_message ?? null,
        Number(c.duration_ms ?? 0),
        toIsoTimestamp(c.started_at),
        toIsoTimestamp(c.completed_at)
      );
      restoredCounts.autonomousCycles += info.changes;
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 8. decisions
  try {
    const res = await pool.query(`SELECT * FROM pg_decisions ORDER BY created_at DESC LIMIT 500`);
    const insDec = sqliteDb.prepare(
      `INSERT OR IGNORE INTO decisions (
        id, decision_type, title, rationale, target_type, target_id,
        risk_clearance, audit_clearance, issued_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const d of res.rows) {
      const info = insDec.run(
        String(d.id),
        String(d.decision_type),
        String(d.title),
        String(d.rationale),
        d.target_type ?? null,
        d.target_id ?? null,
        String(d.risk_clearance),
        String(d.audit_clearance),
        String(d.issued_by),
        toIsoTimestamp(d.created_at)
      );
      restoredCounts.decisions += info.changes;
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 9. market_data (bounded startup hydration: latest candles per timeframe to keep RAM low on 512MB hosts)
  try {
    const insCandle = sqliteDb.prepare(
      `INSERT OR IGNORE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const applyCandles = sqliteDb.transaction((rows: Array<Record<string, unknown>>) => {
      for (const m of rows) {
        const info = insCandle.run(
          String(m.symbol),
          String(m.timeframe),
          Number(m.ts),
          Number(m.open),
          Number(m.high),
          Number(m.low),
          Number(m.close),
          Number(m.volume ?? 0),
          toNullableNumber(m.spread),
          String(m.data_source),
          toIntFlag(m.is_demo, 0)
        );
        restoredCounts.marketData += info.changes;
      }
    });

    const perTfLimit = Math.max(
      50,
      Math.min(500, Number(process.env.PG_STARTUP_MARKET_DATA_LIMIT || 300) || 300)
    );
    let timeframes: string[] = [];
    try {
      const tfRes = await pool.query(`SELECT DISTINCT timeframe FROM pg_market_data LIMIT 12`);
      timeframes = (tfRes?.rows || [])
        .map((r) => String(r.timeframe || '').trim())
        .filter((tf) => tf.length > 0);
    } catch {
      timeframes = [];
    }

    if (timeframes.length > 0) {
      for (const tf of timeframes) {
        const res = await pool.query(
          `SELECT * FROM pg_market_data WHERE timeframe = $1 ORDER BY ts DESC, symbol ASC, data_source ASC LIMIT $2`,
          [tf, perTfLimit]
        );
        if (res?.rows && res.rows.length > 0) {
          applyCandles([...res.rows].reverse());
        }
      }
    } else {
      const res = await pool.query(
        `SELECT * FROM pg_market_data ORDER BY ts DESC, symbol ASC, timeframe ASC, data_source ASC LIMIT $1`,
        [Math.min(500, perTfLimit)]
      );
      if (res?.rows && res.rows.length > 0) {
        applyCandles([...res.rows].reverse());
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 10. risk_profiles
  try {
    const res = await pool.query(`SELECT * FROM pg_risk_profiles`);
    const getRp = sqliteDb.prepare(`SELECT * FROM risk_profiles WHERE id = ?`);
    const insRp = sqliteDb.prepare(
      `INSERT INTO risk_profiles (
        id, name, max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct,
        max_open_lots, min_margin_level_pct, broker_contract_size, broker_tick_size,
        broker_tick_value, broker_leverage, broker_min_lot, broker_lot_step, broker_max_lot,
        halted, halt_reason, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updRp = sqliteDb.prepare(
      `UPDATE risk_profiles SET
        name = ?, max_daily_drawdown_pct = ?, max_total_drawdown_pct = ?, max_risk_per_trade_pct = ?,
        max_open_lots = ?, min_margin_level_pct = ?, broker_contract_size = ?, broker_tick_size = ?,
        broker_tick_value = ?, broker_leverage = ?, broker_min_lot = ?, broker_lot_step = ?,
        broker_max_lot = ?, halted = ?, halt_reason = ?, updated_by = ?, updated_at = ?
       WHERE id = ?`
    );
    for (const rp of res.rows) {
      const id = String(rp.id);
      const local = getRp.get(id) as Record<string, unknown> | undefined;
      const remoteUpdatedAt = toIsoTimestamp(rp.updated_at);
      if (!local) {
        const info = insRp.run(
          id,
          String(rp.name),
          Number(rp.max_daily_drawdown_pct),
          Number(rp.max_total_drawdown_pct),
          Number(rp.max_risk_per_trade_pct),
          Number(rp.max_open_lots),
          Number(rp.min_margin_level_pct),
          toNullableNumber(rp.broker_contract_size),
          toNullableNumber(rp.broker_tick_size),
          toNullableNumber(rp.broker_tick_value),
          toNullableNumber(rp.broker_leverage),
          toNullableNumber(rp.broker_min_lot),
          toNullableNumber(rp.broker_lot_step),
          toNullableNumber(rp.broker_max_lot),
          toIntFlag(rp.halted, 0),
          rp.halt_reason ?? null,
          rp.updated_by ?? null,
          remoteUpdatedAt
        );
        restoredCounts.riskProfiles += info.changes;
        continue;
      }
      const localIsSeed = isUntouchedSeedRiskProfile(local);
      const remoteIsSeed = isUntouchedSeedRiskProfile(rp);
      const localUpdatedAt = String(local.updated_at || '');
      if (!remoteIsSeed && (localIsSeed || remoteUpdatedAt > localUpdatedAt)) {
        const info = updRp.run(
          String(rp.name),
          Number(rp.max_daily_drawdown_pct),
          Number(rp.max_total_drawdown_pct),
          Number(rp.max_risk_per_trade_pct),
          Number(rp.max_open_lots),
          Number(rp.min_margin_level_pct),
          toNullableNumber(rp.broker_contract_size),
          toNullableNumber(rp.broker_tick_size),
          toNullableNumber(rp.broker_tick_value),
          toNullableNumber(rp.broker_leverage),
          toNullableNumber(rp.broker_min_lot),
          toNullableNumber(rp.broker_lot_step),
          toNullableNumber(rp.broker_max_lot),
          toIntFlag(rp.halted, 0),
          rp.halt_reason ?? null,
          rp.updated_by ?? null,
          remoteUpdatedAt,
          id
        );
        restoredCounts.riskProfiles += info.changes;
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 11. risk_events
  try {
    const res = await pool.query(`SELECT * FROM pg_risk_events ORDER BY created_at DESC LIMIT 500`);
    const insRe = sqliteDb.prepare(
      `INSERT OR IGNORE INTO risk_events (id, event_type, severity, message, target_ref, action_taken, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const re of res.rows) {
      const info = insRe.run(
        String(re.id),
        String(re.event_type),
        String(re.severity),
        String(re.message),
        re.target_ref ?? null,
        String(re.action_taken),
        String(re.actor_id),
        toIsoTimestamp(re.created_at)
      );
      restoredCounts.riskEvents += info.changes;
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 12. system_events
  try {
    const res = await pool.query(`SELECT * FROM pg_system_events ORDER BY created_at DESC LIMIT 500`);
    const insSe = sqliteDb.prepare(
      `INSERT OR IGNORE INTO system_events (id, category, severity, title, details, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const se of res.rows) {
      const info = insSe.run(
        String(se.id),
        String(se.category),
        String(se.severity),
        String(se.title),
        String(se.details),
        se.actor_id ?? null,
        toIsoTimestamp(se.created_at)
      );
      restoredCounts.systemEvents += info.changes;
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 13. audit_logs (strict SHA-256 chain continuity restoration, bounded to latest 500 rows for startup RAM safety)
  try {
    const res = await pool.query(`SELECT * FROM pg_audit_logs ORDER BY created_at DESC, source_seq DESC LIMIT 500`);
    const auditRows = res.rows.length > 0 ? [...res.rows].reverse() : [];
    if (auditRows.length > 0) {
      const localAudits = sqliteDb
        .prepare(`SELECT id, prev_hash, record_hash FROM audit_logs ORDER BY id ASC`)
        .all() as Array<{ id: number; prev_hash: string; record_hash: string }>;
      const seenHashes = new Set(localAudits.map((row) => row.record_hash));
      const byPrevHash = new Map<string, Array<Record<string, unknown>>>();
      for (const row of auditRows) {
        const prev = String(row.prev_hash);
        const list = byPrevHash.get(prev);
        if (list) list.push(row);
        else byPrevHash.set(prev, [row]);
      }

      const insAudit = sqliteDb.prepare(
        `INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, details_json, prev_hash, record_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      const applyAuditChain = sqliteDb.transaction(() => {
        let cursorHash =
          localAudits.length === 0
            ? 'GENESIS_SUPREME_GOLD_AI_V1'
            : localAudits[localAudits.length - 1].record_hash;
        if (localAudits.length === 0 && auditRows.length > 0 && !byPrevHash.has(cursorHash)) {
          // Do NOT substitute a mid-chain prev_hash for GENESIS: hydrating a truncated window breaks verifyCoreAuditLogChain().
          console.warn(
            `[PostgresStore] Skipping truncated audit_logs hydration window (missing GENESIS_SUPREME_GOLD_AI_V1 anchor; fetched=${auditRows.length}).`
          );
          return;
        }
        let safetyCounter = auditRows.length + 1;
        while (safetyCounter-- > 0) {
          const candidates = byPrevHash.get(cursorHash);
          if (!candidates || candidates.length === 0) break;
          const next = candidates.find((c) => !seenHashes.has(String(c.record_hash)));
          if (!next) break;
          const actorId = String(next.actor_id);
          const actorRole = String(next.actor_role);
          const action = String(next.action);
          const targetType = String(next.target_type);
          const targetId = next.target_id == null ? null : String(next.target_id);
          const detailsJson = toJsonText(next.details_json, '{}');
          const prevHash = String(next.prev_hash);
          const recordHash = String(next.record_hash);
          const createdAt = toIsoTimestamp(next.created_at);
          const recomputed = crypto
            .createHash('sha256')
            .update(`${prevHash}|${actorId}|${actorRole}|${action}|${targetType}|${targetId ?? ''}|${detailsJson}|${createdAt}`)
            .digest('hex');
          if (recomputed !== recordHash) {
            console.warn(
              `[PostgresStore] Halting audit_logs hydration before row with mismatched SHA-256 hash (action=${action}, created_at=${createdAt}); likely JSONB/timestamp canonicalization mismatch.`
            );
            break;
          }
          const info = insAudit.run(
            actorId,
            actorRole,
            action,
            targetType,
            targetId,
            detailsJson,
            prevHash,
            recordHash,
            createdAt
          );
          restoredCounts.auditLogs += info.changes;
          seenHashes.add(recordHash);
          cursorHash = recordHash;
        }
      });
      applyAuditChain();
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 14. institution_settings from CORE_STATE snapshot (size-guarded to prevent JsonParser::ParseJson spikes)
  try {
    const maxCoreStateBytes = Math.max(
      1024 * 1024,
      Math.min(32 * 1024 * 1024, Number(process.env.PG_MAX_CORE_STATE_BYTES || 8 * 1024 * 1024) || 8 * 1024 * 1024)
    );
    let skipCoreFetch = false;
    try {
      const sizeRes = await pool.query(
        `SELECT octet_length(payload_json) AS payload_bytes FROM pg_institution_snapshots WHERE snapshot_key = 'CORE_STATE'`
      );
      const rawBytes = sizeRes?.rows?.[0]?.payload_bytes;
      if (typeof rawBytes === 'number' || (typeof rawBytes === 'string' && /^\d+$/.test(rawBytes))) {
        const byteLen = Number(rawBytes);
        if (byteLen > maxCoreStateBytes) {
          console.warn(`[PostgresStore] Skipped CORE_STATE JSON.parse (${byteLen} bytes > ${maxCoreStateBytes} RAM guard).`);
          skipCoreFetch = true;
        }
      }
    } catch {
      // Fallback for mock pools without octet_length
    }
    const snapRes = skipCoreFetch
      ? { rows: [] as Array<Record<string, unknown>> }
      : await pool.query(`SELECT payload_json FROM pg_institution_snapshots WHERE snapshot_key = 'CORE_STATE'`);
    if (snapRes.rows.length > 0 && snapRes.rows[0]?.payload_json) {
      let raw: unknown = snapRes.rows[0].payload_json;
      snapRes.rows.length = 0;
      const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
        institution_settings?: Array<{ key: string; value_json: string; updated_by: string; updated_at: string }>;
      };
      raw = null;
      if (Array.isArray(parsed?.institution_settings)) {
        const getLocalSetting = sqliteDb.prepare(`SELECT updated_at FROM institution_settings WHERE key = ?`);
        const upsertSetting = sqliteDb.prepare(
          `INSERT INTO institution_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
        );
        for (const st of parsed.institution_settings) {
          if (!st?.key || isSensitiveSettingKey(st.key)) continue;
          const local = getLocalSetting.get(st.key) as { updated_at?: string } | undefined;
          const remoteUpdatedAt = toIsoTimestamp(st.updated_at);
          if (!local || (remoteUpdatedAt && (!local.updated_at || remoteUpdatedAt > local.updated_at))) {
            const info = upsertSetting.run(
              st.key,
              toJsonText(st.value_json, '{}'),
              st.updated_by || 'PG_RESTORE',
              remoteUpdatedAt
            );
            restoredCounts.institutionSettings += info.changes;
          }
        }
      }
    }
    anySectionSucceeded = true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 15. Mind shadow learning tables
  try {
    const mindHydration = await hydrateMindLearningFromPostgres(pool, sqliteDb);
    if (mindHydration.hydrated) {
      restoredCounts.mindStressSimulations = mindHydration.counts.stressSimulations;
      restoredCounts.mindWeightVersions = mindHydration.counts.weightVersions;
      restoredCounts.mindRewardEvaluations = mindHydration.counts.rewardEvaluations;
      restoredCounts.mindShadowComparisons = mindHydration.counts.shadowComparisons;
      restoredCounts.mindLearningMemory = mindHydration.counts.learningMemory;
      anySectionSucceeded = true;
    }
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  // 16. Extended institutional SQLite tables snapshot (Render Free ephemeral recovery)
  try {
    const extHydration = await hydrateExtendedSqliteSnapshotFromPostgres(sqliteDb, pool);
    if (extHydration.hydrated) {
      restoredCounts.extendedTables = extHydration.tablesRestored;
      restoredCounts.extendedRows = extHydration.rowsRestored;
      anySectionSucceeded = true;
    }
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
  }

  if (anySectionSucceeded) {
    console.log(
      `[PostgresStore] Startup hydration completed: users=${restoredCounts.users}, cycles=${restoredCounts.autonomousCycles}, positions=${restoredCounts.positions}, mindVersions=${restoredCounts.mindWeightVersions}, mindEvals=${restoredCounts.mindRewardEvaluations}, extendedTables=${restoredCounts.extendedTables}, extendedRows=${restoredCounts.extendedRows}`
    );
  }

  return { hydrated: anySectionSucceeded, restoredCounts };
}

export async function getPersistenceStatus(sqliteDb: Database.Database, dbFilePath: string) {
  const configured = isPostgresConfigured();
  let pgConnected = false;
  if (configured) {
    const pool = await getPostgresPool();
    if (pool) {
      try {
        await pool.query('SELECT 1');
        pgConnected = true;
      } catch (err) {
        pgLastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const safeCount = (sql: string): number => {
    try {
      return (sqliteDb.prepare(sql).get() as { c: number }).c;
    } catch {
      return 0;
    }
  };

  const counts = {
    users: safeCount(`SELECT COUNT(*) as c FROM users`),
    activeAuthSessions: safeCount(`SELECT COUNT(*) as c FROM user_sessions WHERE revoked_at IS NULL`),
    transactions: safeCount(`SELECT COUNT(*) as c FROM institution_transactions`),
    openTradingSessions: safeCount(`SELECT COUNT(*) as c FROM trading_sessions WHERE status = 'OPEN'`),
    archivedTradingSessions: safeCount(`SELECT COUNT(*) as c FROM trading_sessions WHERE status = 'CLOSED'`),
    accounts: safeCount(`SELECT COUNT(*) as c FROM accounts`),
    positions: safeCount(`SELECT COUNT(*) as c FROM positions`),
    orders: safeCount(`SELECT COUNT(*) as c FROM orders`),
    autonomousCycles: safeCount(`SELECT COUNT(*) as c FROM autonomous_cycles`),
    decisions: safeCount(`SELECT COUNT(*) as c FROM decisions`),
    opportunities: safeCount(`SELECT COUNT(*) as c FROM opportunities`),
    marketDataCandles: safeCount(`SELECT COUNT(*) as c FROM market_data`),
    strategies: safeCount(`SELECT COUNT(*) as c FROM strategies`),
    riskProfiles: safeCount(`SELECT COUNT(*) as c FROM risk_profiles`),
    auditLogs: safeCount(`SELECT COUNT(*) as c FROM audit_logs`),
    mindWeightVersions: safeCount(`SELECT COUNT(*) as c FROM pg_mind_weight_versions`),
    mindRewardEvaluations: safeCount(`SELECT COUNT(*) as c FROM pg_mind_reward_evaluations`),
  };

  const outboxPendingCount = safeCount(`SELECT COUNT(*) as c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`);
  const outboxFailedOrDeadLetterCount = safeCount(
    `SELECT COUNT(*) as c FROM pg_mind_sync_outbox WHERE status IN ('FAILED', 'DEAD_LETTER')`
  );
  const backoffActive = Date.now() < pgNextRetryAt;
  const silentFallbackActive = !pgConnected && (configured || pgInternalHostBlocked || Boolean(pgLastError));
  const fallbackReason = pgConnected
    ? null
    : pgInternalHostBlocked
      ? 'INTERNAL_RENDER_HOST_UNREACHABLE_OUTSIDE_RENDER'
      : backoffActive
        ? pgBackoffReason || 'POSTGRES_BACKOFF_ACTIVE'
        : configured
          ? pgLastError || 'POSTGRES_CONNECTION_UNAVAILABLE'
          : 'DATABASE_URL_NOT_CONFIGURED_SQLITE_ONLY';

  return {
    activePrimaryReadWriteStore: 'SQLITE_LOCAL',
    sqlite: {
      active: true,
      dbPath: dbFilePath,
      nonDestructiveStartup: true,
      ephemeralCacheOnRenderFree: true,
    },
    postgresql: {
      configured,
      connected: pgConnected,
      mode: pgConnected
        ? 'ACTIVE_DUAL_PERSISTENCE'
        : pgInternalHostBlocked
          ? 'UNREACHABLE_INTERNAL_RENDER_HOST'
          : configured
            ? 'CONNECTION_ERROR'
            : 'NOT_CONFIGURED_ENV_VARS_NEEDED',
      silentFallbackActive,
      fallbackReason,
      backoffActive,
      backoffReason: backoffActive ? pgBackoffReason : null,
      inRenderRuntime: process.env.RENDER === 'true',
      sslMode: process.env.PGSSLMODE?.trim() || 'auto',
      error: pgLastError,
      extendedSnapshotKey: EXTENDED_SNAPSHOT_KEY,
      outboxPendingCount,
      outboxFailedOrDeadLetterCount,
    },
    renderFreeCompatible: pgConnected,
    firestoreCloudSync: {
      enabled: true,
      projectId: 'gen-lang-client-0145742209',
      mode: 'CLIENT_VERIFIED_SYNC',
    },
    counts,
  };
}
