import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getRuntimeComputeProfile } from './utils/runtimeProfile.ts';

const explicitDbPath = process.env.SUPREME_GOLD_DB_PATH?.trim();
const isVitestRuntime = process.env.VITEST === 'true';
const isAutoIsolatedTestDb = isVitestRuntime && !explicitDbPath;

const dataDir = path.resolve(process.cwd(), 'data');
const dbPath = explicitDbPath
  ? path.resolve(explicitDbPath)
  : isAutoIsolatedTestDb
    ? path.join(os.tmpdir(), `supreme_gold_vitest_${process.pid}_${crypto.randomBytes(4).toString('hex')}.db`)
    : path.join(dataDir, 'supreme_gold.db');

const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

export function getDatabaseFilePath(): string {
  return dbPath;
}

const preferredJournalMode = process.env.SQLITE_JOURNAL_MODE?.trim().toUpperCase() === 'DELETE' ? 'DELETE' : 'WAL';

const SQLITE_BUSY_TIMEOUT_MS = Math.max(5_000, Math.min(30_000, Number(process.env.SQLITE_BUSY_TIMEOUT_MS || 15_000) || 15_000));
const SQLITE_WAL_AUTOCHECKPOINT_PAGES = Math.max(200, Math.min(4000, Number(process.env.SQLITE_WAL_AUTOCHECKPOINT || 1000) || 1000));

function applySafeSqlitePragmas(instance: Database.Database): void {
  const profile = getRuntimeComputeProfile();
  instance.pragma(`journal_mode = ${preferredJournalMode}`);
  instance.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
  if (preferredJournalMode === 'WAL') {
    instance.pragma(`wal_autocheckpoint = ${SQLITE_WAL_AUTOCHECKPOINT_PAGES}`);
  }
  instance.pragma('synchronous = FULL');
  instance.pragma('foreign_keys = ON');
  instance.pragma(`cache_size = -${profile.recommendedSqliteCacheKb}`);
  instance.pragma('temp_store = FILE');
  instance.pragma(`mmap_size = ${profile.recommendedSqliteMmapBytes}`);
}

function openSafeDatabase(targetPath: string): Database.Database {
  const instance = new Database(targetPath, { timeout: SQLITE_BUSY_TIMEOUT_MS });
  try {
    applySafeSqlitePragmas(instance);
    return instance;
  } catch (err) {
    try {
      instance.close();
    } catch {
      // ignore
    }
    const corruptBackup = `${targetPath}.corrupt.${Date.now()}`;
    if (fs.existsSync(targetPath)) fs.renameSync(targetPath, corruptBackup);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${targetPath}${suffix}`)) fs.unlinkSync(`${targetPath}${suffix}`);
    }
    const fresh = new Database(targetPath, { timeout: SQLITE_BUSY_TIMEOUT_MS });
    applySafeSqlitePragmas(fresh);
    return fresh;
  }
}

export const db = openSafeDatabase(dbPath);

const sqliteAsyncWriteQueues = new WeakMap<Database.Database, Promise<void>>();
const sqliteBackupQueues = new WeakMap<Database.Database, Promise<void>>();

const sqliteConcurrencyMetrics = {
  readConnectionsOpened: 0,
  activeReadConnections: 0,
  readConnectionsClosed: 0,
  readConnectionFallbacks: 0,
  serializedBackups: 0,
  asyncWriteLockAcquisitions: 0,
  asyncWriteLockWaitMsTotal: 0,
  busyRetries: 0,
  busyErrorsRecovered: 0,
  unrecoveredBusyErrors: 0,
};

export function getSqliteConcurrencyStats() {
  return {
    journalMode: preferredJournalMode,
    busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS,
    walAutocheckpointPages: preferredJournalMode === 'WAL' ? SQLITE_WAL_AUTOCHECKPOINT_PAGES : 0,
    dbPath,
    open: db.open,
    inTransaction: db.inTransaction,
    ...sqliteConcurrencyMetrics,
  };
}

export function isRetryableSqliteConcurrencyError(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code || '');
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED' || code === 'SQLITE_SCHEMA') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked|connection is busy executing a query|statement is busy executing a query|database schema has changed/i.test(
    msg
  );
}

/**
 * Executes a heavy or streaming SQLite read operation on an isolated short-lived
 * read-only WAL snapshot connection (when file-backed), ensuring `primaryDb->iterators`
 * and `primaryDb->busy` never block concurrent writes on the primary connection.
 * For `:memory:` databases (tests), safely executes against `primaryDb` directly.
 */
export async function withSqliteReadConnection<T>(
  primaryDb: Database.Database,
  fn: (readDb: Database.Database) => Promise<T> | T
): Promise<T> {
  const targetName = primaryDb?.name;
  const canOpenDedicated =
    Boolean(primaryDb) &&
    !primaryDb.memory &&
    typeof targetName === 'string' &&
    targetName.length > 0 &&
    targetName !== ':memory:' &&
    fs.existsSync(targetName);

  if (!canOpenDedicated) {
    sqliteConcurrencyMetrics.readConnectionFallbacks += 1;
    return await fn(primaryDb);
  }

  let readConn: Database.Database | null = null;
  try {
    const DatabaseCtor = primaryDb.constructor as new (
      p: string,
      opts?: Database.Options
    ) => Database.Database;
    readConn = new DatabaseCtor(targetName, {
      readonly: true,
      fileMustExist: true,
      timeout: SQLITE_BUSY_TIMEOUT_MS,
    });
    readConn.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    readConn.pragma('query_only = ON');
    readConn.pragma('temp_store = FILE');
    sqliteConcurrencyMetrics.readConnectionsOpened += 1;
    sqliteConcurrencyMetrics.activeReadConnections += 1;
  } catch {
    if (readConn) {
      try {
        readConn.close();
      } catch {
        // ignore close failure
      }
      readConn = null;
    }
    sqliteConcurrencyMetrics.readConnectionFallbacks += 1;
    return await fn(primaryDb);
  }

  try {
    return await fn(readConn);
  } finally {
    sqliteConcurrencyMetrics.activeReadConnections = Math.max(
      0,
      sqliteConcurrencyMetrics.activeReadConnections - 1
    );
    try {
      readConn.close();
      sqliteConcurrencyMetrics.readConnectionsClosed += 1;
    } catch {
      // ignore close failure
    }
  }
}

/**
 * Serializes multi-step async SQLite write workflows (such as streaming PG hydration
 * or bundle import) per Database handle so foreign_keys toggles and batch commits
 * never interleave across overlapping async tasks.
 */
export async function runWithSqliteAsyncWriteLock<T>(
  sqliteDb: Database.Database,
  fn: () => Promise<T> | T
): Promise<T> {
  const waitStarted = Date.now();
  const prev = sqliteAsyncWriteQueues.get(sqliteDb) ?? Promise.resolve();
  let releaseNext!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  sqliteAsyncWriteQueues.set(
    sqliteDb,
    prev.then(
      () => current,
      () => current
    )
  );
  await prev.catch(() => undefined);
  sqliteConcurrencyMetrics.asyncWriteLockAcquisitions += 1;
  sqliteConcurrencyMetrics.asyncWriteLockWaitMsTotal += Date.now() - waitStarted;
  try {
    return await fn();
  } finally {
    releaseNext();
  }
}

/**
 * Serializes `db.backup(destPath)` calls per Database handle so overlapping backup
 * requests execute cleanly without SQLITE_BUSY or handle contention.
 */
export async function runSerializedSqliteBackup(
  sqliteDb: Database.Database,
  destPath: string
): Promise<Database.BackupMetadata> {
  const prev = sqliteBackupQueues.get(sqliteDb) ?? Promise.resolve();
  let releaseNext!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  sqliteBackupQueues.set(
    sqliteDb,
    prev.then(
      () => current,
      () => current
    )
  );
  await prev.catch(() => undefined);
  try {
    sqliteConcurrencyMetrics.serializedBackups += 1;
    return await withSqliteBusyRetryAsync(() => sqliteDb.backup(destPath), {
      maxRetries: 4,
      baseDelayMs: 40,
    });
  } finally {
    releaseNext();
  }
}

export function withSqliteBusyRetry<T>(
  fn: () => T,
  options?: { maxRetries?: number }
): T {
  const maxRetries = Math.max(0, Math.min(8, options?.maxRetries ?? 3));
  let attempt = 0;
  for (;;) {
    try {
      const res = fn();
      if (attempt > 0) sqliteConcurrencyMetrics.busyErrorsRecovered += 1;
      return res;
    } catch (err) {
      if (!isRetryableSqliteConcurrencyError(err) || attempt >= maxRetries) {
        if (isRetryableSqliteConcurrencyError(err)) {
          sqliteConcurrencyMetrics.unrecoveredBusyErrors += 1;
        }
        throw err;
      }
      attempt += 1;
      sqliteConcurrencyMetrics.busyRetries += 1;
    }
  }
}

export async function withSqliteBusyRetryAsync<T>(
  fn: () => Promise<T> | T,
  options?: { maxRetries?: number; baseDelayMs?: number }
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(10, options?.maxRetries ?? 5));
  const baseDelayMs = Math.max(5, Math.min(250, options?.baseDelayMs ?? 20));
  let attempt = 0;
  for (;;) {
    try {
      const res = await fn();
      if (attempt > 0) sqliteConcurrencyMetrics.busyErrorsRecovered += 1;
      return res;
    } catch (err) {
      if (!isRetryableSqliteConcurrencyError(err) || attempt >= maxRetries) {
        if (isRetryableSqliteConcurrencyError(err)) {
          sqliteConcurrencyMetrics.unrecoveredBusyErrors += 1;
        }
        throw err;
      }
      attempt += 1;
      sqliteConcurrencyMetrics.busyRetries += 1;
      const jitter = Math.floor(Math.random() * 12);
      const delay = Math.min(500, baseDelayMs * Math.pow(2, attempt - 1) + jitter);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delay);
        if (typeof t.unref === 'function') t.unref();
      });
    }
  }
}

function cleanupIsolatedTestDb(): void {
  try {
    db.close();
  } catch {
    // ignore close error
  }
  if (!isAutoIsolatedTestDb) return;
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const target = `${dbPath}${suffix}`;
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // ignore cleanup error
    }
  }
}

process.once('SIGTERM', () => {
  cleanupIsolatedTestDb();
});
process.once('SIGINT', () => {
  cleanupIsolatedTestDb();
});
if (isAutoIsolatedTestDb) {
  process.once('exit', () => {
    cleanupIsolatedTestDb();
  });
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      arabic_name TEXT NOT NULL,
      description TEXT NOT NULL,
      rank INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      permission_key TEXT NOT NULL,
      allowed INTEGER NOT NULL DEFAULT 0,
      UNIQUE(role_id, permission_key)
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role_id TEXT NOT NULL REFERENCES roles(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      access_jti TEXT NOT NULL,
      remember_me INTEGER NOT NULL DEFAULT 1,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_workspace_state (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      last_page TEXT NOT NULL DEFAULT 'dashboard',
      active_filters_json TEXT NOT NULL DEFAULT '{}',
      draft_state_json TEXT NOT NULL DEFAULT '{}',
      preferences_json TEXT NOT NULL DEFAULT '{}',
      last_transaction_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS institution_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      user_email TEXT NOT NULL,
      user_role TEXT NOT NULL,
      tx_type TEXT NOT NULL,
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SAVED',
      page_context TEXT NOT NULL DEFAULT 'dashboard',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trading_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      user_email TEXT NOT NULL,
      account_ref TEXT NOT NULL DEFAULT 'ACC-PRIMARY',
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      mode TEXT NOT NULL DEFAULT 'SIMULATION',
      opening_balance REAL NOT NULL,
      current_balance REAL NOT NULL,
      closing_balance REAL,
      realized_pnl REAL NOT NULL DEFAULT 0,
      operations_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLOSED')),
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      notes TEXT,
      closing_report_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_trading_session_per_user_account
      ON trading_sessions(user_id, account_ref)
      WHERE status = 'OPEN';

    CREATE TABLE IF NOT EXISTS trading_session_operations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES trading_sessions(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      side TEXT NOT NULL CHECK(side IN ('BUY', 'SELL', 'ADJUSTMENT')),
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      volume REAL NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL,
      pnl REAL NOT NULL DEFAULT 0,
      balance_after REAL NOT NULL,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'RECORDED',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trading_session_reports (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE REFERENCES trading_sessions(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      opening_balance REAL NOT NULL,
      closing_balance REAL NOT NULL,
      total_pnl REAL NOT NULL,
      total_operations INTEGER NOT NULL,
      buy_count INTEGER NOT NULL,
      sell_count INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_trading_session_reports_no_delete
    BEFORE DELETE ON trading_session_reports
    BEGIN
      SELECT RAISE(ABORT, 'TRADING_SESSION_REPORT_IMMUTABLE_NO_DELETE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_trading_session_reports_no_update
    BEFORE UPDATE ON trading_session_reports
    BEGIN
      SELECT RAISE(ABORT, 'TRADING_SESSION_REPORT_IMMUTABLE_NO_UPDATE');
    END;

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name_ar TEXT NOT NULL,
      name_en TEXT NOT NULL,
      role_title TEXT NOT NULL,
      tier TEXT NOT NULL,
      supervisor_id TEXT,
      status TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
      last_task TEXT,
      last_report TEXT,
      task_count INTEGER NOT NULL DEFAULT 0,
      error_rate REAL,
      responsibilities_json TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      last_updated TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_reports (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      task_id TEXT,
      summary TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      uncertainty_notes TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      assigned_agent_id TEXT NOT NULL REFERENCES agents(id),
      supervisor_id TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'HIGH',
      deadline TEXT NOT NULL,
      acceptance_criteria TEXT NOT NULL,
      attached_data TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_assignments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      assigned_by TEXT NOT NULL,
      assigned_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      task_id TEXT REFERENCES tasks(id),
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      report_id TEXT REFERENCES agent_reports(id),
      status TEXT NOT NULL DEFAULT 'DELIVERED',
      sent_at TEXT NOT NULL,
      received_at TEXT
    );

    CREATE TABLE IF NOT EXISTS market_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      ts INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL DEFAULT 0,
      spread REAL,
      data_source TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      UNIQUE(symbol, timeframe, ts, data_source)
    );
    CREATE INDEX IF NOT EXISTS idx_market_data_lookup ON market_data(symbol, timeframe, ts);

    CREATE TABLE IF NOT EXISTS market_analyses (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      data_source TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      market_regime TEXT NOT NULL,
      bias TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      uncertainty TEXT NOT NULL,
      recommendation TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS strategies (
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

    CREATE TABLE IF NOT EXISTS strategy_versions (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      changelog TEXT NOT NULL,
      params_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS opportunities (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL REFERENCES strategies(id),
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      direction TEXT NOT NULL,
      strategy_conditions TEXT NOT NULL,
      data_quality TEXT NOT NULL,
      timeframe_alignment TEXT NOT NULL,
      execution_cost_estimate REAL NOT NULL,
      risk_assessment TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DETECTED',
      is_demo INTEGER NOT NULL DEFAULT 0,
      reviewed_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backtests (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL REFERENCES strategies(id),
      strategy_version TEXT NOT NULL,
      test_type TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      initial_balance REAL NOT NULL,
      account_type TEXT NOT NULL,
      spread_pips REAL NOT NULL,
      commission_per_lot REAL NOT NULL,
      slippage_pips REAL NOT NULL,
      data_source TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      net_profit REAL NOT NULL,
      profit_factor REAL NOT NULL,
      win_rate REAL NOT NULL,
      max_drawdown REAL NOT NULL,
      expectancy REAL NOT NULL,
      avg_win REAL NOT NULL,
      avg_loss REAL NOT NULL,
      total_trades INTEGER NOT NULL,
      avg_holding_minutes REAL NOT NULL,
      transaction_costs REAL NOT NULL,
      charts_json TEXT NOT NULL,
      config_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backtest_trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      backtest_id TEXT NOT NULL REFERENCES backtests(id) ON DELETE CASCADE,
      trade_no INTEGER NOT NULL,
      direction TEXT NOT NULL,
      entry_ts INTEGER NOT NULL,
      exit_ts INTEGER NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL NOT NULL,
      lot_size REAL NOT NULL,
      gross_pnl REAL NOT NULL,
      costs REAL NOT NULL,
      net_pnl REAL NOT NULL,
      balance_after REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      max_daily_drawdown_pct REAL NOT NULL,
      max_total_drawdown_pct REAL NOT NULL,
      max_risk_per_trade_pct REAL NOT NULL,
      max_open_lots REAL NOT NULL,
      min_margin_level_pct REAL NOT NULL,
      broker_contract_size REAL,
      broker_tick_size REAL,
      broker_tick_value REAL,
      broker_leverage INTEGER,
      broker_min_lot REAL,
      broker_lot_step REAL,
      broker_max_lot REAL,
      halted INTEGER NOT NULL DEFAULT 0,
      halt_reason TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      target_ref TEXT,
      action_taken TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      account_type TEXT NOT NULL,
      broker_name TEXT,
      currency TEXT NOT NULL DEFAULT 'USD',
      balance REAL,
      equity REAL,
      used_margin REAL,
      available_margin REAL,
      margin_level REAL,
      daily_pnl REAL,
      current_drawdown REAL,
      max_drawdown REAL,
      connection_status TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
      is_demo INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS positions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      lots REAL NOT NULL,
      open_price REAL NOT NULL,
      stop_loss REAL,
      take_profit REAL,
      unrealized_pnl REAL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      opened_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      opportunity_id TEXT REFERENCES opportunities(id),
      symbol TEXT NOT NULL,
      order_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      lots REAL NOT NULL,
      requested_price REAL,
      stop_loss REAL,
      take_profit REAL,
      status TEXT NOT NULL DEFAULT 'PENDING_RISK',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_reports (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      executed_price REAL,
      slippage REAL,
      commission REAL,
      status TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS decisions (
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

    CREATE TABLE IF NOT EXISTS memory_records (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL,
      verification_score INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      parent_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT: audit_logs cannot be updated');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT: audit_logs cannot be deleted');
    END;

    CREATE TABLE IF NOT EXISTS audit_findings (
      id TEXT PRIMARY KEY,
      task_id TEXT,
      auditor_id TEXT NOT NULL,
      target TEXT NOT NULL,
      evidence TEXT NOT NULL,
      finding TEXT NOT NULL,
      severity TEXT NOT NULL,
      recommendation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      retest_result TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_events (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      actor_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      alert_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      reason TEXT NOT NULL,
      responsible_unit TEXT NOT NULL,
      required_action TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      acknowledged_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_versions (
      id TEXT PRIMARY KEY,
      version_tag TEXT NOT NULL UNIQUE,
      engine_tag TEXT NOT NULL,
      notes TEXT NOT NULL,
      status TEXT NOT NULL,
      released_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS change_requests (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      component TEXT NOT NULL,
      description TEXT NOT NULL,
      risk_impact TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_AUDIT',
      requested_by TEXT NOT NULL,
      reviewed_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backup_records (
      id TEXT PRIMARY KEY,
      backup_type TEXT NOT NULL,
      file_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS institution_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connectivity_checks (
      service_key TEXT PRIMARY KEY,
      service_name TEXT NOT NULL,
      connection_status TEXT NOT NULL DEFAULT 'NOT_TESTED',
      last_successful_check TEXT,
      last_error TEXT,
      latency_ms INTEGER,
      data_freshness TEXT,
      health_status TEXT NOT NULL DEFAULT 'UNKNOWN',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS operational_units (
      unit_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner TEXT NOT NULL,
      objective TEXT NOT NULL,
      inputs TEXT NOT NULL,
      processing TEXT NOT NULL,
      outputs TEXT NOT NULL,
      permissions TEXT NOT NULL,
      restrictions TEXT NOT NULL,
      data_sources TEXT NOT NULL,
      error_handling TEXT NOT NULL,
      recovery_method TEXT NOT NULL,
      acceptance_tests TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT 'V3.0',
      designed INTEGER NOT NULL DEFAULT 1,
      implemented INTEGER NOT NULL DEFAULT 0,
      connected INTEGER NOT NULL DEFAULT 0,
      tested INTEGER NOT NULL DEFAULT 0,
      approved INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DESIGNED',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS operational_stages (
      stage_no INTEGER PRIMARY KEY,
      stage_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      acceptance_criteria TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      verified_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_registry (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      root_cause TEXT NOT NULL,
      corrective_action TEXT NOT NULL,
      retest_result TEXT,
      status TEXT NOT NULL DEFAULT 'DETECTED',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dead_letter_queue (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS supreme_test_runs (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      expected_behavior TEXT NOT NULL,
      actual_behavior TEXT NOT NULL,
      pass_or_fail TEXT NOT NULL DEFAULT 'NOT_RUN',
      evidence TEXT NOT NULL,
      remaining_issues TEXT,
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ultimate_quality_gates (
      gate_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner TEXT NOT NULL,
      prerequisites TEXT NOT NULL,
      tests TEXT NOT NULL,
      acceptance_criteria TEXT NOT NULL,
      evidence TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      approval TEXT NOT NULL DEFAULT 'UNAPPROVED',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idem_key TEXT PRIMARY KEY,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_engines (
      engine_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      description TEXT NOT NULL,
      designed INTEGER NOT NULL DEFAULT 1,
      implemented INTEGER NOT NULL DEFAULT 1,
      connected INTEGER NOT NULL DEFAULT 0,
      tested INTEGER NOT NULL DEFAULT 0,
      approved INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'IMPLEMENTED',
      last_run_at TEXT,
      last_output_summary TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_daily_cycles (
      id TEXT PRIMARY KEY,
      triggered_by TEXT NOT NULL,
      phase_1_review_json TEXT NOT NULL,
      phase_2_priorities_json TEXT NOT NULL,
      phase_3_delegated_json TEXT NOT NULL,
      phase_4_monitoring_json TEXT NOT NULL,
      phase_5_verification_json TEXT NOT NULL,
      phase_6_closures_json TEXT NOT NULL,
      phase_7_memory_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_crisis_incidents (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      affected_units_json TEXT NOT NULL,
      frozen_operations_json TEXT NOT NULL,
      response_tasks_json TEXT NOT NULL,
      recovery_verified INTEGER NOT NULL DEFAULT 0,
      independent_approval_by TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ceo_resource_usage (
      id TEXT PRIMARY KEY,
      service_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      latency_ms INTEGER NOT NULL,
      units_consumed REAL NOT NULL DEFAULT 1,
      budget_limit REAL NOT NULL DEFAULT 1000,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_knowledge_links (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      fact_or_assumption TEXT NOT NULL,
      linked_strategy_id TEXT,
      linked_backtest_id TEXT,
      linked_decision_id TEXT,
      review_status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
      stale_after_days INTEGER NOT NULL DEFAULT 30,
      notes TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_claim_verifications (
      id TEXT PRIMARY KEY,
      claim_title TEXT NOT NULL,
      q1_what_created TEXT NOT NULL,
      q2_where_created TEXT NOT NULL,
      q3_working_function TEXT NOT NULL,
      q4_tool_used TEXT NOT NULL,
      q5_actually_connected TEXT NOT NULL,
      q6_test_executed TEXT NOT NULL,
      q7_test_result TEXT NOT NULL,
      q8_execution_evidence TEXT NOT NULL,
      q9_independent_review TEXT NOT NULL,
      q10_remaining_gaps TEXT NOT NULL,
      verdict TEXT NOT NULL DEFAULT 'PENDING',
      verified_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_test_runs (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL,
      evidence TEXT NOT NULL,
      pass_or_fail TEXT NOT NULL DEFAULT 'NOT_RUN',
      remaining_issues TEXT NOT NULL,
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ceo_leadership_evaluations (
      id TEXT PRIMARY KEY,
      decision_accuracy_pct REAL,
      exec_errors_count INTEGER NOT NULL DEFAULT 0,
      delegation_accuracy_pct REAL,
      governance_compliance_pct REAL NOT NULL,
      detected_biases_json TEXT NOT NULL,
      self_approval_allowed INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS autonomous_cycles (
      id TEXT PRIMARY KEY,
      trigger_source TEXT NOT NULL,
      status TEXT NOT NULL,
      signal TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      market_price REAL,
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
    CREATE INDEX IF NOT EXISTS idx_autonomous_cycles_started ON autonomous_cycles(started_at DESC);

    CREATE TABLE IF NOT EXISTS emp010_session_snapshots (
      id TEXT PRIMARY KEY,
      cycle_id TEXT,
      utc_time TEXT NOT NULL,
      hour_utc INTEGER NOT NULL,
      active_session TEXT NOT NULL,
      expected_liquidity TEXT NOT NULL,
      clarity TEXT NOT NULL,
      volatility_class TEXT NOT NULL,
      spread_usd REAL,
      typical_spread_usd REAL NOT NULL,
      spread_to_normal_ratio REAL,
      trade_eligibility TEXT NOT NULL,
      size_multiplier REAL NOT NULL,
      confidence_adjustment REAL NOT NULL,
      block_reason TEXT,
      warnings_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp010_snapshots_created ON emp010_session_snapshots(created_at DESC);

    CREATE TABLE IF NOT EXISTS mgr1_lifecycle_stages (
      stage_key TEXT PRIMARY KEY,
      title_ar TEXT NOT NULL,
      title_en TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT STARTED',
      details TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_specialists (
      specialist_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      mission_ar TEXT NOT NULL,
      created_status TEXT NOT NULL DEFAULT 'COMPLETED',
      implementation_status TEXT NOT NULL DEFAULT 'NOT STARTED',
      connection_status TEXT NOT NULL DEFAULT 'NOT STARTED',
      data_requirement TEXT NOT NULL,
      data_status TEXT NOT NULL DEFAULT 'DATA_UNAVAILABLE',
      test_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      last_run_at TEXT,
      last_output_json TEXT,
      notes TEXT NOT NULL,
      supervisor_id TEXT,
      ownership_type TEXT NOT NULL DEFAULT 'DIRECT_REPORT',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_engines (
      engine_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      purpose TEXT NOT NULL,
      implementation_status TEXT NOT NULL DEFAULT 'COMPLETED',
      data_dependency TEXT NOT NULL,
      last_run_at TEXT,
      last_result_summary TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_intelligence_reports (
      id TEXT PRIMARY KEY,
      analysis_timestamp TEXT NOT NULL,
      data_source TEXT NOT NULL,
      data_quality_status TEXT NOT NULL,
      data_quality_details_json TEXT NOT NULL,
      h4_trend TEXT NOT NULL,
      h1_trend TEXT NOT NULL,
      m15_status TEXT NOT NULL,
      timeframe_conflict TEXT NOT NULL,
      market_structure TEXT NOT NULL,
      support_resistance_json TEXT NOT NULL,
      liquidity_zones_json TEXT NOT NULL,
      volatility_level TEXT NOT NULL,
      impactful_news TEXT NOT NULL,
      trading_session_status TEXT NOT NULL,
      primary_regime TEXT NOT NULL,
      secondary_factors_json TEXT NOT NULL,
      scenarios_json TEXT NOT NULL,
      supporting_evidence_json TEXT NOT NULL,
      uncertainty_factors_json TEXT NOT NULL,
      confidence_score REAL NOT NULL,
      confidence_methodology TEXT NOT NULL,
      missing_information_json TEXT NOT NULL,
      intelligence_recommendation TEXT NOT NULL,
      sent_to_ceo INTEGER NOT NULL DEFAULT 0,
      ceo_message_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_economic_events (
      id TEXT PRIMARY KEY,
      event_time_utc TEXT NOT NULL,
      currency TEXT NOT NULL,
      impact_level TEXT NOT NULL,
      title TEXT NOT NULL,
      source_name TEXT NOT NULL,
      is_live_feed INTEGER NOT NULL DEFAULT 0,
      gold_impact_note TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_macro_snapshot (
      id TEXT PRIMARY KEY,
      dxy_value REAL,
      us10y_yield REAL,
      inflation_note TEXT,
      monetary_policy_note TEXT,
      source_name TEXT NOT NULL,
      is_live_feed INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_collaboration_log (
      id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      channel_status TEXT NOT NULL,
      channel_verified INTEGER NOT NULL DEFAULT 0,
      subject TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr1_test_runs (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL,
      evidence TEXT NOT NULL,
      pass_or_fail TEXT NOT NULL DEFAULT 'NOT_RUN',
      remaining_issues TEXT NOT NULL,
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mgr2_engines (
      engine_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      purpose TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'IMPLEMENTED',
      connected_source TEXT NOT NULL,
      last_run_at TEXT,
      last_output_summary TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_functional_units (
      unit_id TEXT PRIMARY KEY,
      role_title_en TEXT NOT NULL,
      role_title_ar TEXT NOT NULL,
      responsibility_ar TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'DESIGNED',
      is_physical_employee INTEGER NOT NULL DEFAULT 0,
      linked_agent_id TEXT,
      notes TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_knowledge_sources (
      id TEXT PRIMARY KEY,
      source_category TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_url TEXT,
      fetched_at TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      reliability TEXT NOT NULL,
      connected INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_strategy_protocols (
      strategy_id TEXT PRIMARY KEY REFERENCES strategies(id) ON DELETE CASCADE,
      protocol_stages_json TEXT NOT NULL,
      completed_stages_count INTEGER NOT NULL DEFAULT 0,
      overfitting_risk TEXT NOT NULL DEFAULT 'NOT_EVALUATED',
      oos_verified INTEGER NOT NULL DEFAULT 0,
      walk_forward_verified INTEGER NOT NULL DEFAULT 0,
      sent_to_mgr3 INTEGER NOT NULL DEFAULT 0,
      sent_to_mgr4 INTEGER NOT NULL DEFAULT 0,
      submitted_to_ceo INTEGER NOT NULL DEFAULT 0,
      validation_notes TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_opportunity_reports (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      strategy_name TEXT NOT NULL,
      market_state TEXT NOT NULL,
      general_trend TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      signal_conditions TEXT NOT NULL,
      entry_zone TEXT NOT NULL,
      invalidation_level TEXT NOT NULL,
      targets_json TEXT NOT NULL,
      risk_reward_ratio REAL,
      data_quality TEXT NOT NULL,
      confidence_score REAL NOT NULL,
      confidence_basis TEXT NOT NULL,
      acceptance_reasons_json TEXT NOT NULL,
      rejection_reasons_json TEXT NOT NULL,
      verdict TEXT NOT NULL,
      sent_to_mgr3 INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_reports (
      id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      sent_to_ceo INTEGER NOT NULL DEFAULT 0,
      ceo_message_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_collaboration_log (
      id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      channel_status TEXT NOT NULL,
      channel_verified INTEGER NOT NULL DEFAULT 0,
      subject TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_test_runs (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL,
      evidence TEXT NOT NULL,
      pass_or_fail TEXT NOT NULL DEFAULT 'NOT_RUN',
      remaining_issues TEXT NOT NULL,
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mgr2_experiments (
      id TEXT PRIMARY KEY,
      base_strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      base_version TEXT NOT NULL,
      experimental_strategy_id TEXT NOT NULL,
      title TEXT NOT NULL,
      hypothesis_change TEXT NOT NULL,
      proposed_params_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PROPOSED',
      base_metrics_json TEXT,
      exp_metrics_json TEXT,
      comparison_summary TEXT NOT NULL,
      oos_passed INTEGER NOT NULL DEFAULT 0,
      walk_forward_passed INTEGER NOT NULL DEFAULT 0,
      regime_tested INTEGER NOT NULL DEFAULT 0,
      reverted_to_base INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_cost_evaluations (
      id TEXT PRIMARY KEY,
      backtest_id TEXT,
      strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      account_type TEXT NOT NULL,
      broker_name TEXT NOT NULL,
      market_regime TEXT NOT NULL,
      spread_pips REAL NOT NULL,
      commission_per_lot REAL NOT NULL,
      slippage_pips REAL NOT NULL,
      swap_per_night REAL NOT NULL DEFAULT 0,
      gross_profit REAL NOT NULL,
      total_costs REAL NOT NULL,
      net_profit REAL NOT NULL,
      gross_profit_factor REAL NOT NULL,
      net_profit_factor REAL NOT NULL,
      turns_negative_after_costs INTEGER NOT NULL DEFAULT 0,
      is_estimated INTEGER NOT NULL DEFAULT 1,
      disclosure_note TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_data_quality_audits (
      id TEXT PRIMARY KEY,
      timeframe TEXT NOT NULL,
      data_source TEXT NOT NULL,
      fetched_at TEXT,
      total_bars INTEGER NOT NULL,
      missing_gaps INTEGER NOT NULL,
      abnormal_spikes INTEGER NOT NULL,
      duplicate_count INTEGER NOT NULL,
      out_of_order_count INTEGER NOT NULL,
      source_clock_skew_minutes REAL NOT NULL DEFAULT 0,
      timeframe_aligned INTEGER NOT NULL DEFAULT 0,
      suitability_status TEXT NOT NULL,
      blocking_reasons_json TEXT NOT NULL,
      details_json TEXT NOT NULL,
      audited_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_robustness_runs (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      timeframe TEXT NOT NULL,
      oos_result_json TEXT NOT NULL,
      walk_forward_json TEXT NOT NULL,
      parameter_sensitivity_json TEXT NOT NULL,
      regime_performance_json TEXT NOT NULL,
      stress_test_json TEXT NOT NULL,
      monte_carlo_json TEXT NOT NULL,
      multi_period_comparison_json TEXT NOT NULL,
      robustness_score REAL NOT NULL,
      overfitting_risk TEXT NOT NULL,
      passed INTEGER NOT NULL DEFAULT 0,
      data_source TEXT NOT NULL,
      notes TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_strategy_version_history (
      id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      strategy_name TEXT NOT NULL,
      version_number TEXT NOT NULL,
      creation_date TEXT NOT NULL,
      development_history TEXT NOT NULL,
      parameter_changes_json TEXT NOT NULL,
      backtesting_results_json TEXT,
      validation_results_json TEXT,
      approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED',
      current_status TEXT NOT NULL DEFAULT 'DRAFT',
      created_by TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr2_approval_gates (
      strategy_id TEXT PRIMARY KEY REFERENCES strategies(id) ON DELETE CASCADE,
      development_done INTEGER NOT NULL DEFAULT 0,
      historical_testing_done INTEGER NOT NULL DEFAULT 0,
      oos_validation_done INTEGER NOT NULL DEFAULT 0,
      realistic_cost_done INTEGER NOT NULL DEFAULT 0,
      robustness_testing_done INTEGER NOT NULL DEFAULT 0,
      mgr003_risk_review_status TEXT NOT NULL DEFAULT 'PENDING',
      mgr004_quality_review_status TEXT NOT NULL DEFAULT 'PENDING',
      ceo_approval_status TEXT NOT NULL DEFAULT 'PENDING',
      demo_trading_eligible INTEGER NOT NULL DEFAULT 0,
      current_gate TEXT NOT NULL DEFAULT 'DEVELOPMENT',
      blocking_reasons_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_engines (
      engine_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      objective TEXT NOT NULL,
      inputs_json TEXT NOT NULL,
      processing_spec TEXT NOT NULL,
      outputs_json TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      restrictions_json TEXT NOT NULL,
      data_sources_json TEXT NOT NULL,
      error_handling TEXT NOT NULL,
      acceptance_tests_json TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '1.0.0',
      implementation_status TEXT NOT NULL DEFAULT 'IMPLEMENTED',
      last_run_at TEXT,
      last_output_summary TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_specialists (
      specialist_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      mission_ar TEXT NOT NULL,
      responsibilities_json TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      restrictions_json TEXT NOT NULL,
      created_status TEXT NOT NULL DEFAULT 'CREATED',
      implementation_status TEXT NOT NULL DEFAULT 'DESIGNED',
      independence_tested INTEGER NOT NULL DEFAULT 0,
      test_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      last_run_at TEXT,
      last_output_json TEXT,
      notes TEXT NOT NULL,
      agent_id TEXT,
      supervisor_id TEXT,
      record_type TEXT NOT NULL DEFAULT 'LEGACY_FUNCTIONAL_ROLE',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_risk_config_versions (
      id TEXT PRIMARY KEY,
      version_number TEXT NOT NULL UNIQUE,
      max_risk_per_trade_pct REAL NOT NULL,
      max_daily_loss_pct REAL NOT NULL,
      max_weekly_loss_pct REAL NOT NULL,
      max_drawdown_pct REAL NOT NULL,
      max_open_exposure_lots REAL NOT NULL,
      max_margin_utilization_pct REAL NOT NULL,
      max_spread_pips REAL NOT NULL,
      max_slippage_pips REAL NOT NULL,
      news_risk_restriction TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED',
      approved_by TEXT,
      is_active INTEGER NOT NULL DEFAULT 0,
      change_reason TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_risk_reports (
      risk_report_id TEXT PRIMARY KEY,
      task_id TEXT,
      strategy_id TEXT,
      opportunity_id TEXT,
      idempotency_key TEXT UNIQUE,
      market_data_source TEXT NOT NULL,
      account_data_source TEXT NOT NULL,
      account_status TEXT NOT NULL,
      risk_amount REAL,
      stop_loss_distance REAL,
      position_size REAL,
      spread_cost REAL,
      commission REAL,
      slippage_estimate REAL,
      margin_requirement REAL,
      maximum_potential_loss REAL,
      exposure REAL,
      risk_reward REAL,
      news_risk TEXT NOT NULL,
      volatility_risk TEXT NOT NULL,
      calculation_evidence TEXT NOT NULL,
      missing_information_json TEXT NOT NULL,
      risk_decision TEXT NOT NULL,
      restrictions_json TEXT NOT NULL,
      audit_status TEXT NOT NULL DEFAULT 'PENDING_AUDIT',
      sent_to_ceo INTEGER NOT NULL DEFAULT 0,
      ceo_message_id TEXT,
      steps_trace_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_memory_records (
      record_id TEXT PRIMARY KEY,
      memory_category TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      source TEXT NOT NULL,
      related_task TEXT,
      related_decision TEXT,
      risk_parameters_json TEXT NOT NULL,
      calculation_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      evidence TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'ACTIVE'
    );

    CREATE TABLE IF NOT EXISTS mgr3_emergency_incidents (
      id TEXT PRIMARY KEY,
      trigger_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      affected_positions_json TEXT NOT NULL,
      halted_orders_count INTEGER NOT NULL DEFAULT 0,
      ceo_alert_id TEXT,
      mgr4_review_requested INTEGER NOT NULL DEFAULT 1,
      mgr4_audit_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      policy_applied TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_by TEXT,
      resolved_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_test_runs (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL,
      evidence TEXT NOT NULL,
      pass_or_fail TEXT NOT NULL DEFAULT 'NOT_RUN',
      remaining_issues TEXT NOT NULL,
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mgr3_stress_tests (
      id TEXT PRIMARY KEY,
      strategy_id TEXT,
      account_equity REAL NOT NULL,
      proposed_lots REAL NOT NULL,
      sl_distance REAL NOT NULL,
      scenarios_json TEXT NOT NULL,
      worst_loss REAL NOT NULL,
      worst_loss_pct REAL NOT NULL,
      breached_count INTEGER NOT NULL,
      halt_recommended INTEGER NOT NULL DEFAULT 0,
      overall_verdict TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_kill_switch_state (
      id TEXT PRIMARY KEY,
      current_level INTEGER NOT NULL DEFAULT 0,
      level_label TEXT NOT NULL DEFAULT 'NORMAL',
      reason TEXT NOT NULL,
      triggered_by TEXT NOT NULL,
      triggered_at TEXT NOT NULL,
      consecutive_losses INTEGER NOT NULL DEFAULT 0,
      dynamic_risk_multiplier REAL NOT NULL DEFAULT 1.0,
      requires_recovery_approval INTEGER NOT NULL DEFAULT 0,
      account_verified INTEGER NOT NULL DEFAULT 0,
      data_verified INTEGER NOT NULL DEFAULT 0,
      mgr4_approved INTEGER NOT NULL DEFAULT 0,
      ceo_or_risk_approved INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_risk_certificates (
      certificate_id TEXT PRIMARY KEY,
      trade_ref TEXT NOT NULL,
      evaluated_at TEXT NOT NULL,
      data_source TEXT NOT NULL,
      data_quality_grade TEXT NOT NULL,
      account_size REAL,
      risk_amount REAL,
      risk_percentage REAL,
      calculated_position_size REAL,
      potential_loss_after_costs REAL,
      total_exposure_after_trade REAL,
      stress_test_summary TEXT NOT NULL,
      confidence_level TEXT NOT NULL,
      final_decision TEXT NOT NULL,
      decision_reasons_json TEXT NOT NULL,
      risk_report_id TEXT,
      created_by TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr3_immutable_audit_trail (
      seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT NOT NULL UNIQUE,
      timestamp TEXT NOT NULL,
      related_ref TEXT NOT NULL,
      raw_inputs_json TEXT NOT NULL,
      calculations_json TEXT NOT NULL,
      data_sources_json TEXT NOT NULL,
      assumptions_json TEXT NOT NULL,
      independent_check_json TEXT NOT NULL,
      decision TEXT NOT NULL,
      reason TEXT NOT NULL,
      subsequent_changes_json TEXT NOT NULL DEFAULT '[]',
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      actor_id TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_mgr3_audit_no_update
    BEFORE UPDATE ON mgr3_immutable_audit_trail
    BEGIN
      SELECT RAISE(ABORT, 'MGR-003 IMMUTABLE AUDIT VIOLATION: UPDATE FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_mgr3_audit_no_delete
    BEFORE DELETE ON mgr3_immutable_audit_trail
    BEGIN
      SELECT RAISE(ABORT, 'MGR-003 IMMUTABLE AUDIT VIOLATION: DELETE FORBIDDEN');
    END;

    -- MGR-004 – ULTIMATE DIRECTOR OF QUALITY, AUDIT & OPERATIONS TABLES
    CREATE TABLE IF NOT EXISTS mgr4_engines (
      engine_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      owner TEXT NOT NULL,
      objective TEXT NOT NULL,
      inputs_json TEXT NOT NULL,
      process_spec TEXT NOT NULL,
      outputs_json TEXT NOT NULL,
      data_sources_json TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      restrictions_json TEXT NOT NULL,
      error_handling TEXT NOT NULL,
      acceptance_criteria TEXT NOT NULL,
      test_results TEXT NOT NULL DEFAULT 'NOT_RUN',
      version TEXT NOT NULL DEFAULT '1.0.0',
      status TEXT NOT NULL DEFAULT 'IMPLEMENTED',
      last_run_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_specialists (
      specialist_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      mission_ar TEXT NOT NULL,
      responsibilities_json TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      restrictions_json TEXT NOT NULL,
      separation_rule TEXT NOT NULL,
      created_status TEXT NOT NULL DEFAULT 'CREATED',
      implementation_status TEXT NOT NULL DEFAULT 'IMPLEMENTED',
      independence_tested INTEGER NOT NULL DEFAULT 0,
      test_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      last_run_at TEXT,
      last_output_json TEXT,
      notes TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_audit_cycles (
      audit_id TEXT PRIMARY KEY,
      request_ref TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      assigned_auditor TEXT NOT NULL,
      data_sources_json TEXT NOT NULL,
      steps_trace_json TEXT NOT NULL,
      recalc_summary_json TEXT NOT NULL,
      conflicts_json TEXT NOT NULL,
      governance_checks_json TEXT NOT NULL,
      findings_count INTEGER NOT NULL DEFAULT 0,
      final_decision TEXT NOT NULL,
      decision_reason TEXT NOT NULL,
      ceo_override_blocked INTEGER NOT NULL DEFAULT 1,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_mgr4_audit_cycles_no_delete
    BEFORE DELETE ON mgr4_audit_cycles
    BEGIN
      SELECT RAISE(ABORT, 'MGR-004 IMMUTABLE AUDIT CYCLE: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS mgr4_findings (
      finding_id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      source TEXT NOT NULL,
      responsible_unit TEXT NOT NULL,
      violation_type TEXT NOT NULL,
      description TEXT NOT NULL,
      evidence TEXT NOT NULL,
      severity TEXT NOT NULL,
      root_cause TEXT NOT NULL,
      corrective_action TEXT NOT NULL,
      owner TEXT NOT NULL,
      retest_result TEXT NOT NULL DEFAULT 'NOT_RETESTED',
      closure_status TEXT NOT NULL DEFAULT 'OPEN',
      updated_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_mgr4_findings_no_delete
    BEFORE DELETE ON mgr4_findings
    BEGIN
      SELECT RAISE(ABORT, 'MGR-004 IMMUTABLE FINDING REGISTRY: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS mgr4_evidence_sources (
      source_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      source_name TEXT NOT NULL,
      doc_version_or_date TEXT NOT NULL,
      accessed_at TEXT,
      verified_accessible INTEGER NOT NULL DEFAULT 0,
      official_vs_interpretation_note TEXT NOT NULL,
      conflict_note TEXT NOT NULL DEFAULT 'NONE'
    );

    CREATE TABLE IF NOT EXISTS mgr4_testing_governance (
      test_category TEXT PRIMARY KEY,
      group_type TEXT NOT NULL,
      owner TEXT NOT NULL,
      last_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      sample_size INTEGER NOT NULL DEFAULT 0,
      data_source TEXT NOT NULL,
      evidence TEXT NOT NULL,
      last_checked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mgr4_performance_reviews (
      unit_id TEXT PRIMARY KEY,
      unit_name_ar TEXT NOT NULL,
      tier TEXT NOT NULL,
      created_status TEXT NOT NULL,
      designed_status TEXT NOT NULL,
      implemented_status TEXT NOT NULL,
      connected_status TEXT NOT NULL,
      tested_status TEXT NOT NULL,
      approved_status TEXT NOT NULL,
      criteria_json TEXT NOT NULL,
      numeric_score REAL,
      data_sufficiency TEXT NOT NULL,
      evaluated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_reports (
      report_id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      report_date TEXT NOT NULL,
      audit_scope TEXT NOT NULL,
      reviewed_units_json TEXT NOT NULL,
      data_sources_json TEXT NOT NULL,
      methodology TEXT NOT NULL,
      evidence TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      severity TEXT NOT NULL,
      test_results_json TEXT NOT NULL,
      limitations TEXT NOT NULL,
      recommendations_json TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED',
      created_by TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_memory_records (
      record_id TEXT PRIMARY KEY,
      memory_category TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      owner TEXT NOT NULL,
      source TEXT NOT NULL,
      related_task TEXT,
      related_unit TEXT,
      evidence TEXT NOT NULL,
      result TEXT NOT NULL,
      status TEXT NOT NULL,
      revision_history_json TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_mgr4_memory_no_delete
    BEFORE DELETE ON mgr4_memory_records
    BEGIN
      SELECT RAISE(ABORT, 'MGR-004 IMMUTABLE MEMORY LEDGER: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS mgr4_test_runs (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL DEFAULT 'لم يُشغّل بعد',
      evidence TEXT NOT NULL DEFAULT 'بانتظار التشغيل الفعلي',
      pass_or_fail TEXT NOT NULL DEFAULT 'NOT_RUN',
      remaining_issues TEXT NOT NULL DEFAULT 'لم يتم تشغيل الاختبار',
      executed_at TEXT
    );

    -- MGR-004 V2.0 SUPREME ULTIMATE INSTITUTIONAL INTELLIGENCE TABLES
    CREATE TABLE IF NOT EXISTS mgr4_five_layer_audits (
      audit_id TEXT PRIMARY KEY,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      layer1_report_json TEXT NOT NULL,
      layer1_status TEXT NOT NULL,
      layer2_report_json TEXT NOT NULL,
      layer2_status TEXT NOT NULL,
      layer3_report_json TEXT NOT NULL,
      layer3_status TEXT NOT NULL,
      layer4_report_json TEXT NOT NULL,
      layer4_status TEXT NOT NULL,
      layer5_report_json TEXT NOT NULL,
      layer5_status TEXT NOT NULL,
      overall_decision TEXT NOT NULL,
      concealment_blocked INTEGER NOT NULL DEFAULT 1,
      audited_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_deep_investigations (
      investigation_id TEXT PRIMARY KEY,
      finding_id TEXT,
      title TEXT NOT NULL,
      methodology_used TEXT NOT NULL,
      steps_1_to_12_json TEXT NOT NULL,
      root_cause_summary TEXT NOT NULL,
      impact_assessment TEXT NOT NULL,
      failure_reproduced INTEGER NOT NULL DEFAULT 0,
      regression_test_status TEXT NOT NULL DEFAULT 'NOT_RUN',
      closure_approval_status TEXT NOT NULL DEFAULT 'OPEN',
      investigator_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_source_intelligence (
      source_id TEXT PRIMARY KEY,
      source_name TEXT NOT NULL,
      source_type TEXT NOT NULL,
      original_url TEXT NOT NULL,
      owner TEXT NOT NULL,
      publication_date TEXT NOT NULL,
      access_date TEXT,
      data_timestamp TEXT,
      authenticity_status TEXT NOT NULL,
      reliability_assessment TEXT NOT NULL,
      limitations TEXT NOT NULL,
      related_records_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_quality_gates (
      gate_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      owner TEXT NOT NULL,
      requirements_json TEXT NOT NULL,
      tests_json TEXT NOT NULL,
      evidence TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED',
      status TEXT NOT NULL DEFAULT 'NOT_RUN',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_early_warnings (
      warning_id TEXT PRIMARY KEY,
      signal_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      affected_unit TEXT NOT NULL,
      indicator_metric TEXT NOT NULL,
      uncertainty_estimate TEXT NOT NULL,
      evidence TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_data_lineage (
      lineage_id TEXT PRIMARY KEY,
      record_ref TEXT NOT NULL,
      origin_source TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      transformations_json TEXT NOT NULL,
      duplicate_check TEXT NOT NULL,
      gap_check TEXT NOT NULL,
      integrity_hash TEXT NOT NULL,
      verified_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_mgr4_lineage_no_delete
    BEFORE DELETE ON mgr4_data_lineage
    BEGIN
      SELECT RAISE(ABORT, 'MGR-004 IMMUTABLE LINEAGE: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS mgr4_knowledge_graph_edges (
      edge_id TEXT PRIMARY KEY,
      from_type TEXT NOT NULL,
      from_id TEXT NOT NULL,
      relation_type TEXT NOT NULL,
      to_type TEXT NOT NULL,
      to_id TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_red_team_runs (
      run_id TEXT PRIMARY KEY,
      scenario_key TEXT NOT NULL,
      target_scope TEXT NOT NULL,
      authorized_sandbox INTEGER NOT NULL DEFAULT 1,
      attack_vector TEXT NOT NULL,
      expected_defense TEXT NOT NULL,
      observed_outcome TEXT NOT NULL,
      defense_held INTEGER NOT NULL,
      evidence TEXT NOT NULL,
      executed_by TEXT NOT NULL,
      executed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mgr4_unified_messages (
      message_id TEXT PRIMARY KEY,
      task_id TEXT,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      message_type TEXT NOT NULL,
      evidence_reference TEXT NOT NULL,
      finding_reference TEXT,
      priority TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SENT',
      acknowledgment TEXT NOT NULL DEFAULT 'PENDING_ACKNOWLEDGMENT',
      acknowledged_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mgr4_self_improvement_cycles (
      cycle_id TEXT PRIMARY KEY,
      weakness_identified TEXT NOT NULL,
      evidence TEXT NOT NULL,
      root_cause TEXT NOT NULL,
      proposed_change TEXT NOT NULL,
      steps_1_to_12_json TEXT NOT NULL,
      regression_passed INTEGER NOT NULL DEFAULT 0,
      independent_audit_status TEXT NOT NULL DEFAULT 'PENDING',
      version_tag TEXT NOT NULL,
      rules_loosening_blocked INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- EMP-001 – TITAN SUPREME (XAUUSD MARKET STRUCTURE & QUANTITATIVE STRUCTURAL RESEARCH)
    CREATE TABLE IF NOT EXISTS emp001_datasets (
      dataset_id TEXT PRIMARY KEY,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      provider TEXT NOT NULL,
      timezone TEXT NOT NULL,
      precision_digits INTEGER NOT NULL,
      tick_size REAL NOT NULL,
      candle_count INTEGER NOT NULL,
      valid_count INTEGER NOT NULL,
      invalid_count INTEGER NOT NULL,
      validation_status TEXT NOT NULL,
      validation_report_json TEXT NOT NULL,
      is_demo_or_fixture INTEGER NOT NULL DEFAULT 0,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp001_candles (
      candle_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      ts INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      bid REAL,
      ask REAL,
      tick_volume REAL,
      real_volume REAL,
      provider TEXT NOT NULL,
      timezone TEXT NOT NULL,
      precision_digits INTEGER NOT NULL,
      tick_size REAL NOT NULL,
      arrival_time TEXT NOT NULL,
      availability_time TEXT NOT NULL,
      completeness_status TEXT NOT NULL DEFAULT 'COMPLETE',
      UNIQUE(dataset_id, timeframe, ts)
    );

    CREATE TABLE IF NOT EXISTS emp001_swings (
      swing_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      method TEXT NOT NULL,
      direction TEXT NOT NULL,
      state TEXT NOT NULL,
      price REAL NOT NULL,
      atr_at_event REAL,
      volatility_threshold REAL,
      reference_candle_id TEXT NOT NULL,
      confirmation_candle_id TEXT,
      candidate_time TEXT NOT NULL,
      confirmation_time TEXT,
      availability_time TEXT NOT NULL,
      algorithm_version TEXT NOT NULL,
      parameter_version TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp001_events (
      event_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      event_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      reference_structure TEXT NOT NULL,
      swing_ids_json TEXT NOT NULL,
      candle_ids_json TEXT NOT NULL,
      event_time TEXT NOT NULL,
      detection_time TEXT NOT NULL,
      confirmation_time TEXT,
      availability_time TEXT NOT NULL,
      algorithm_version TEXT NOT NULL,
      confirmation_rule TEXT NOT NULL,
      invalidation_rule TEXT NOT NULL,
      evidence_quality TEXT NOT NULL,
      confidence_category TEXT NOT NULL DEFAULT 'UNVALIDATED',
      review_status TEXT NOT NULL DEFAULT 'PENDING'
    );

    CREATE TABLE IF NOT EXISTS emp001_ground_truth (
      gt_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      event_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      event_time TEXT NOT NULL,
      price REAL NOT NULL,
      reviewer_id TEXT NOT NULL,
      review_timestamp TEXT NOT NULL,
      blind_review INTEGER NOT NULL DEFAULT 0,
      label_status TEXT NOT NULL,
      disagreement_note TEXT NOT NULL DEFAULT 'NONE',
      adjudication_status TEXT NOT NULL DEFAULT 'PENDING',
      guideline_version TEXT NOT NULL DEFAULT 'GT-GUIDE-1.0.0'
    );

    CREATE TABLE IF NOT EXISTS emp001_experiments (
      experiment_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      research_question TEXT NOT NULL,
      provider TEXT NOT NULL,
      sample_window TEXT NOT NULL,
      split_spec_json TEXT NOT NULL,
      feature_definitions_json TEXT NOT NULL,
      parameters_json TEXT NOT NULL,
      code_version TEXT NOT NULL,
      random_seed INTEGER NOT NULL,
      results_json TEXT NOT NULL,
      calibration_status TEXT NOT NULL DEFAULT 'NOT CALIBRATED',
      limitations TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp001_reports (
      report_id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL DEFAULT 'EMP-001',
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      analysis_timeframe TEXT NOT NULL DEFAULT 'M15',
      dataset_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status_label TEXT NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'PENDING',
      reviewed_by TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp001_reports_no_delete
    BEFORE DELETE ON emp001_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-001 IMMUTABLE REPORT: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp001_gates (
      gate_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT_RUN',
      evidence TEXT NOT NULL DEFAULT 'بانتظار الاختبار الفعلي ومراجعة MGR-004',
      blocker TEXT,
      reviewed_by_mgr4 INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp001_tests (
      test_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      description TEXT NOT NULL,
      preconditions TEXT NOT NULL,
      input_summary TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL DEFAULT 'لم يُشغّل بعد',
      status TEXT NOT NULL DEFAULT 'NOT RUN',
      evidence TEXT NOT NULL DEFAULT 'بانتظار التشغيل',
      software_version TEXT NOT NULL DEFAULT 'EMP001-V1.0.0',
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS emp001_config_versions (
      param_version TEXT PRIMARY KEY,
      atr_period INTEGER NOT NULL,
      atr_method TEXT NOT NULL,
      dc_volatility_mult REAL NOT NULL,
      min_swing_bars INTEGER NOT NULL,
      validation_status TEXT NOT NULL DEFAULT 'UNVALIDATED',
      notes TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- ═══ EMP-002 TITAN SUPREME TABLES (FCV 2.0) ═══
    CREATE TABLE IF NOT EXISTS emp002_sources (
      source_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      adapter_type TEXT NOT NULL,
      symbol_mapping TEXT NOT NULL,
      timezone TEXT NOT NULL,
      ohlc_convention TEXT NOT NULL,
      coverage TEXT NOT NULL,
      precision_digits INTEGER NOT NULL,
      tick_size REAL NOT NULL,
      volume_type TEXT NOT NULL,
      connection_status TEXT NOT NULL,
      origin_tag TEXT NOT NULL,
      arrival_time TEXT,
      connection_evidence TEXT NOT NULL,
      secret_env_var TEXT,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_instruments (
      instrument_id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      asset_class TEXT NOT NULL,
      price_convention TEXT NOT NULL,
      default_precision_digits INTEGER NOT NULL,
      default_tick_size REAL NOT NULL,
      supported_timeframes_json TEXT NOT NULL,
      primary_timeframe TEXT NOT NULL,
      supporting_timeframes_json TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_series (
      series_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      provider TEXT NOT NULL,
      timezone TEXT NOT NULL,
      origin_tag TEXT NOT NULL,
      dataset_split TEXT NOT NULL DEFAULT 'DEVELOPMENT',
      locked_for_final_test INTEGER NOT NULL DEFAULT 0,
      candle_count INTEGER NOT NULL,
      valid_count INTEGER NOT NULL,
      blocked_count INTEGER NOT NULL,
      quality_status TEXT NOT NULL,
      quality_issues_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_candles (
      candle_id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      open_time TEXT NOT NULL,
      close_time TEXT NOT NULL,
      arrival_time TEXT NOT NULL,
      availability_time TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      tick_volume REAL,
      real_volume REAL,
      completeness_status TEXT NOT NULL,
      quality_state TEXT NOT NULL,
      quality_flags_json TEXT NOT NULL,
      provider TEXT NOT NULL,
      timezone TEXT NOT NULL,
      precision_digits INTEGER NOT NULL,
      tick_size REAL NOT NULL,
      version TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp002_candles_series_ts ON emp002_candles(series_id, ts_ms);

    CREATE TABLE IF NOT EXISTS emp002_measurements (
      measurement_id TEXT PRIMARY KEY,
      candle_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      version TEXT NOT NULL,
      computed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_sequence_states (
      sequence_id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      state TEXT NOT NULL,
      previous_state TEXT,
      transition_timestamp TEXT NOT NULL,
      start_candle_id TEXT NOT NULL,
      end_candle_id TEXT NOT NULL,
      measurement_window INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      state_version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_pattern_definitions (
      pattern_id TEXT PRIMARY KEY,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      family TEXT NOT NULL,
      required_candle_count INTEGER NOT NULL,
      direction_bias TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      version TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_pattern_configs (
      config_id TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      status TEXT NOT NULL,
      parameters_json TEXT NOT NULL,
      locked_for_final_test INTEGER NOT NULL DEFAULT 0,
      approved_by TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_config_revisions (
      revision_id TEXT PRIMARY KEY,
      config_id TEXT NOT NULL,
      version TEXT NOT NULL,
      change_summary TEXT NOT NULL,
      diff_json TEXT NOT NULL,
      approval_status TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      reviewer_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_pattern_events (
      event_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      pattern_id TEXT NOT NULL,
      pattern_name TEXT NOT NULL,
      family TEXT NOT NULL,
      direction TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL,
      intrabar_ambiguity_flag INTEGER NOT NULL DEFAULT 0,
      intrabar_status TEXT NOT NULL,
      occurrence_time TEXT NOT NULL,
      detection_time TEXT NOT NULL,
      confirmation_time TEXT,
      availability_time TEXT NOT NULL,
      invalidation_time TEXT,
      expiration_time TEXT,
      pattern_version TEXT NOT NULL,
      config_version TEXT NOT NULL,
      revision_number INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_event_revisions (
      revision_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      revision_number INTEGER NOT NULL,
      lifecycle_state TEXT NOT NULL,
      reason TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp002_event_revisions_no_delete
    BEFORE DELETE ON emp002_event_revisions
    BEGIN
      SELECT RAISE(ABORT, 'EMP-002 IMMUTABLE EVENT REVISION LEDGER: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp002_evidence_records (
      evidence_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      target_ref TEXT NOT NULL,
      evidence_group TEXT NOT NULL,
      independent_group_id TEXT NOT NULL,
      is_redundant_transform INTEGER NOT NULL DEFAULT 0,
      property_source TEXT NOT NULL,
      description TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      weight_status TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_contradictions (
      contradiction_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      target_ref TEXT NOT NULL,
      contradiction_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      description TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_ground_truth (
      label_id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      pattern_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      event_time TEXT NOT NULL,
      candle_id TEXT,
      reviewer_id TEXT NOT NULL,
      reviewer_role TEXT NOT NULL,
      adjudication_status TEXT NOT NULL,
      blind_review INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_experiments (
      research_id TEXT PRIMARY KEY,
      hypothesis TEXT NOT NULL,
      pattern_definition_version TEXT NOT NULL,
      configuration_version TEXT NOT NULL,
      series_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      dataset_split TEXT NOT NULL,
      sample_period TEXT NOT NULL,
      sample_size INTEGER NOT NULL,
      context_spec TEXT NOT NULL,
      horizon_bars INTEGER NOT NULL,
      baseline_spec TEXT NOT NULL,
      methods_used_json TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      confidence_intervals_json TEXT NOT NULL,
      negative_results TEXT NOT NULL,
      limitations TEXT NOT NULL,
      reproduction_instructions TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_validations (
      validation_id TEXT PRIMARY KEY,
      research_id TEXT NOT NULL,
      dataset_split TEXT NOT NULL,
      config_version TEXT NOT NULL,
      locked_after_eval INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL,
      edge_claim_status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp002_validations_no_delete
    BEFORE DELETE ON emp002_validations
    BEGIN
      SELECT RAISE(ABORT, 'EMP-002 LOCKED VALIDATION RECORD: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp002_calibrations (
      calibration_id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      research_id TEXT,
      sample_size INTEGER NOT NULL,
      status TEXT NOT NULL,
      forward_outcome_probability REAL,
      base_rate REAL,
      brier_score REAL,
      log_loss REAL,
      payload_json TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_monitoring_events (
      monitoring_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      baseline_value REAL,
      observed_value REAL,
      drift_detected INTEGER NOT NULL DEFAULT 0,
      details TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_integration_messages (
      message_id TEXT PRIMARY KEY,
      target_unit TEXT NOT NULL,
      direction TEXT NOT NULL,
      contract_version TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      delivery_status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_reports (
      analysis_id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      origin_tag TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp002_reports_no_delete
    BEFORE DELETE ON emp002_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-002 IMMUTABLE REPORT: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp002_audit_records (
      audit_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp002_audit_no_delete
    BEFORE DELETE ON emp002_audit_records
    BEGIN
      SELECT RAISE(ABORT, 'EMP-002 IMMUTABLE AUDIT LEDGER: DELETE FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp002_audit_no_update
    BEFORE UPDATE ON emp002_audit_records
    BEGIN
      SELECT RAISE(ABORT, 'EMP-002 IMMUTABLE AUDIT LEDGER: UPDATE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp002_capabilities (
      requirement_id TEXT PRIMARY KEY,
      module_number INTEGER NOT NULL,
      module_name TEXT NOT NULL,
      implementation_status TEXT NOT NULL,
      files_created TEXT NOT NULL,
      implementation_evidence TEXT NOT NULL,
      test_status TEXT NOT NULL,
      test_evidence TEXT NOT NULL,
      external_dependency TEXT NOT NULL,
      remaining_blocker TEXT NOT NULL,
      operational_status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp002_test_executions (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      objective TEXT NOT NULL,
      fixture TEXT NOT NULL,
      input_summary TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL DEFAULT 'لم يُشغّل بعد',
      acceptance_criteria TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT_RUN',
      evidence TEXT NOT NULL DEFAULT 'بانتظار التنفيذ الفعلي',
      software_version TEXT NOT NULL DEFAULT 'EMP002-FCV2.0',
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS emp002_backups (
      backup_id TEXT PRIMARY KEY,
      checksum_sha256 TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    -- ═══ EMP-003 TITAN SUPREME TABLES (SUPPORT, RESISTANCE & SUPPLY-DEMAND) ═══
    CREATE TABLE IF NOT EXISTS emp003_market_sources (
      source_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      symbol_mapping TEXT NOT NULL,
      historical_coverage TEXT NOT NULL,
      resolution TEXT NOT NULL,
      timezone TEXT NOT NULL,
      price_precision INTEGER NOT NULL,
      missing_data_notes TEXT NOT NULL,
      feed_differences TEXT NOT NULL,
      connection_status TEXT NOT NULL,
      last_verification TEXT,
      required_setup TEXT NOT NULL,
      origin_tag TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_datasets (
      dataset_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      origin_tag TEXT NOT NULL,
      dataset_fingerprint TEXT NOT NULL,
      current_version TEXT NOT NULL,
      quality_status TEXT NOT NULL,
      total_rows INTEGER NOT NULL,
      final_valid_count INTEGER NOT NULL,
      provisional_count INTEGER NOT NULL,
      rejected_count INTEGER NOT NULL,
      quality_report_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_dataset_versions (
      version_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      version_number TEXT NOT NULL,
      dataset_fingerprint TEXT NOT NULL,
      changelog TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_candles (
      candle_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      dataset_version TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      timestamp_utc TEXT NOT NULL,
      candle_close_time TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL,
      volume_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      tick_size REAL NOT NULL,
      price_precision INTEGER NOT NULL,
      data_status TEXT NOT NULL,
      quality_flags_json TEXT NOT NULL,
      tr REAL,
      atr_14 REAL
    );
    CREATE INDEX IF NOT EXISTS idx_emp003_candles_ds_ts ON emp003_candles(dataset_id, ts_ms);

    CREATE TABLE IF NOT EXISTS emp003_zones (
      zone_id TEXT PRIMARY KEY,
      cluster_id TEXT,
      dataset_id TEXT NOT NULL,
      dataset_version TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      type TEXT NOT NULL,
      detection_method TEXT NOT NULL,
      boundary_method TEXT NOT NULL,
      lower_boundary REAL NOT NULL,
      upper_boundary REAL NOT NULL,
      midpoint REAL NOT NULL,
      width REAL NOT NULL,
      normalized_width REAL NOT NULL,
      invalidation_boundary REAL NOT NULL,
      origin_time TEXT NOT NULL,
      known_at_time TEXT NOT NULL,
      creation_time TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL,
      evidence_classification TEXT NOT NULL,
      config_fingerprint TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp003_zones_ds_tf ON emp003_zones(dataset_id, timeframe, lifecycle_state);

    CREATE TABLE IF NOT EXISTS emp003_zone_versions (
      version_id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      lifecycle_state TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_emp003_zone_versions_no_delete
    BEFORE DELETE ON emp003_zone_versions
    BEGIN
      SELECT RAISE(ABORT, 'EMP-003 IMMUTABLE ZONE VERSION LEDGER: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp003_reactions (
      reaction_id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      entry_time TEXT NOT NULL,
      exit_time TEXT,
      outcome TEXT NOT NULL,
      mfe_points REAL NOT NULL,
      mae_points REAL NOT NULL,
      max_penetration_pct REAL NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_breakouts (
      breakout_id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      direction TEXT NOT NULL,
      state TEXT NOT NULL,
      initial_breakout_time TEXT NOT NULL,
      confirmation_time TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_retests (
      retest_id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      breakout_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      retest_time TEXT NOT NULL,
      retest_delay_bars INTEGER NOT NULL,
      retest_depth_pct REAL NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_experiments (
      experiment_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      dataset_version TEXT NOT NULL,
      hypothesis TEXT NOT NULL,
      config_fingerprint TEXT NOT NULL,
      dataset_fingerprint TEXT NOT NULL,
      random_seed INTEGER NOT NULL,
      sample_size INTEGER NOT NULL,
      status TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_experiment_runs (
      run_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      split_name TEXT NOT NULL,
      locked_after_eval INTEGER NOT NULL DEFAULT 1,
      output_fingerprint TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      failed_or_negative INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_models (
      model_id TEXT PRIMARY KEY,
      model_version TEXT NOT NULL,
      training_dataset_id TEXT NOT NULL,
      target_definition TEXT NOT NULL,
      feature_definitions_json TEXT NOT NULL,
      parameters_json TEXT NOT NULL,
      validation_status TEXT NOT NULL,
      calibration_status TEXT NOT NULL,
      limitations TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_calibration_records (
      calibration_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      outcome_target TEXT NOT NULL,
      sample_size INTEGER NOT NULL,
      status TEXT NOT NULL,
      brier_score REAL,
      log_loss REAL,
      ece REAL,
      base_rate REAL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_integration_reports (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      report_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      known_at_time TEXT NOT NULL,
      methodology_version TEXT NOT NULL,
      confidence_status TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_audit_logs (
      audit_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_emp003_audit_no_delete
    BEFORE DELETE ON emp003_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-003 IMMUTABLE AUDIT LOG: DELETE FORBIDDEN');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emp003_audit_no_update
    BEFORE UPDATE ON emp003_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-003 IMMUTABLE AUDIT LOG: UPDATE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp003_capability_ledger (
      capability_id TEXT PRIMARY KEY,
      unit_number INTEGER NOT NULL,
      description TEXT NOT NULL,
      state TEXT NOT NULL,
      requirements TEXT NOT NULL,
      data_source TEXT NOT NULL,
      implementation_evidence TEXT NOT NULL,
      test_evidence TEXT NOT NULL,
      limitations TEXT NOT NULL,
      last_verified TEXT,
      approval_authority TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_system_settings (
      config_id TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_reports (
      report_id TEXT PRIMARY KEY,
      analysis_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      output_fingerprint TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_emp003_reports_no_delete
    BEFORE DELETE ON emp003_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-003 IMMUTABLE REPORT: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp003_test_executions (
      test_id TEXT PRIMARY KEY,
      objective TEXT NOT NULL,
      input_fixture TEXT NOT NULL,
      expected_output TEXT NOT NULL,
      actual_output TEXT NOT NULL DEFAULT 'NOT_RUN',
      status TEXT NOT NULL DEFAULT 'NOT_RUN',
      evidence TEXT NOT NULL DEFAULT 'Awaiting deterministic test run',
      software_version TEXT NOT NULL DEFAULT 'EMP003-TITAN-1.0.0',
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS emp003_monitoring_alerts (
      alert_id TEXT PRIMARY KEY,
      drift_category TEXT NOT NULL,
      severity TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      baseline_value REAL,
      observed_value REAL,
      drift_detected INTEGER NOT NULL DEFAULT 0,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_ground_truth (
      gt_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      zone_id TEXT,
      timeframe TEXT NOT NULL,
      horizon_bars INTEGER NOT NULL,
      outcome_class TEXT NOT NULL,
      reviewer_id TEXT NOT NULL,
      reviewer_role TEXT NOT NULL,
      notes TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp003_ground_truth_ignored_placeholder_keep_clean (
      id TEXT PRIMARY KEY
    );
    DROP TABLE IF EXISTS emp003_ground_truth_ignored_placeholder_keep_clean;

    -- ═══════════════════════════════════════════════════════════════════════════
    -- EMP-004 TITAN SUPREME – TECHNICAL INDICATORS & VOLATILITY INTELLIGENCE
    -- ═══════════════════════════════════════════════════════════════════════════
    CREATE TABLE IF NOT EXISTS emp004_datasets (
      dataset_id TEXT PRIMARY KEY,
      dataset_version TEXT NOT NULL,
      instrument TEXT NOT NULL CHECK(instrument = 'XAUUSD'),
      timeframe TEXT NOT NULL CHECK(timeframe IN ('M15', 'H1', 'H4')),
      source_id TEXT NOT NULL,
      volume_type TEXT NOT NULL DEFAULT 'TICK',
      total_rows INTEGER NOT NULL,
      closed_candles INTEGER NOT NULL,
      incomplete_candles INTEGER NOT NULL DEFAULT 0,
      missing_gaps INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      precision_digits INTEGER NOT NULL DEFAULT 2,
      validation_status TEXT NOT NULL CHECK(validation_status IN ('VALID', 'DEGRADED', 'BLOCKED')),
      operational_state TEXT NOT NULL,
      storage_mode TEXT NOT NULL,
      fingerprint_sha256 TEXT NOT NULL,
      report_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(source_id, timeframe, dataset_version)
    );

    CREATE TABLE IF NOT EXISTS emp004_candles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id TEXT NOT NULL REFERENCES emp004_datasets(dataset_id),
      dataset_version TEXT NOT NULL,
      instrument TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL,
      volume_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      is_closed INTEGER NOT NULL DEFAULT 1,
      UNIQUE(dataset_id, timestamp)
    );

    CREATE TABLE IF NOT EXISTS emp004_formula_registry (
      formula_id TEXT PRIMARY KEY,
      formula_version TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      parameters_json TEXT NOT NULL,
      warmup_requirement INTEGER NOT NULL,
      initialization_method TEXT NOT NULL,
      edge_case_policy TEXT NOT NULL,
      numerical_precision INTEGER NOT NULL DEFAULT 6,
      annualization_convention TEXT,
      validation_status TEXT NOT NULL,
      test_evidence TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_indicators (
      indicator_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      formula_id TEXT NOT NULL REFERENCES emp004_formula_registry(formula_id),
      formula_version TEXT NOT NULL,
      parameter_version TEXT NOT NULL,
      input_schema TEXT NOT NULL,
      output_schema TEXT NOT NULL,
      initialization_method TEXT NOT NULL,
      warmup_requirement INTEGER NOT NULL,
      missing_data_policy TEXT NOT NULL,
      edge_case_policy TEXT NOT NULL,
      numerical_precision INTEGER NOT NULL DEFAULT 6,
      timeframe TEXT NOT NULL,
      dependency_group TEXT NOT NULL,
      known_limitations TEXT NOT NULL,
      validation_status TEXT NOT NULL CHECK(validation_status IN ('DESIGNED', 'IMPLEMENTED', 'TESTED', 'VALIDATED', 'DEGRADED', 'DISABLED')),
      test_evidence TEXT NOT NULL,
      revision_history_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_parameter_history (
      param_rev_id TEXT PRIMARY KEY,
      parameter_version TEXT NOT NULL,
      params_json TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_volatility_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      atr14 REAL,
      atr_pct REAL,
      hv_annualized REAL,
      realized_vol REAL,
      bb_width_pct REAL,
      kc_width_pct REAL,
      vol_percentile REAL,
      vol_shock INTEGER NOT NULL DEFAULT 0,
      regime TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_research_experiments (
      research_id TEXT PRIMARY KEY,
      hypothesis TEXT NOT NULL,
      formula_version TEXT NOT NULL,
      parameter_version TEXT NOT NULL,
      dataset_version TEXT NOT NULL,
      instrument TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      training_period TEXT NOT NULL,
      validation_period TEXT NOT NULL,
      test_period TEXT NOT NULL,
      evaluation_horizon INTEGER NOT NULL,
      sample_size INTEGER NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      reproducibility_status TEXT NOT NULL,
      audit_status TEXT NOT NULL DEFAULT 'UNREVIEWED',
      idempotency_key TEXT UNIQUE,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_calibration_records (
      calibration_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      method TEXT NOT NULL,
      eligible INTEGER NOT NULL DEFAULT 0,
      status_text TEXT NOT NULL,
      sample_size INTEGER NOT NULL,
      brier_score REAL,
      log_loss REAL,
      ece REAL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_ground_truth (
      gt_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      horizon_bars INTEGER NOT NULL,
      realized_direction INTEGER NOT NULL CHECK(realized_direction IN (0, 1)),
      reviewer_id TEXT NOT NULL,
      reviewer_role TEXT NOT NULL,
      notes TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_sources (
      source_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      instrument_mapping TEXT NOT NULL,
      timezone TEXT NOT NULL,
      ohlc_convention TEXT NOT NULL,
      precision_digits INTEGER NOT NULL,
      update_frequency TEXT NOT NULL,
      historical_coverage TEXT NOT NULL,
      missing_data_policy TEXT NOT NULL,
      volume_type TEXT NOT NULL,
      access_status TEXT NOT NULL,
      connection_status TEXT NOT NULL,
      last_successful_retrieval TEXT,
      validation_evidence TEXT NOT NULL,
      required_env_var TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_monitoring (
      snapshot_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      operational_state TEXT NOT NULL,
      drift_detected INTEGER NOT NULL DEFAULT 0,
      latency_ms REAL NOT NULL DEFAULT 0,
      metrics_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_reports (
      report_id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      task_id TEXT NOT NULL,
      dataset_version TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      operational_status TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_change_requests (
      change_id TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      affected_modules TEXT NOT NULL,
      old_version TEXT NOT NULL,
      new_version TEXT NOT NULL,
      expected_impact TEXT NOT NULL,
      test_plan TEXT NOT NULL,
      test_results TEXT NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      approval_status TEXT NOT NULL DEFAULT 'PENDING',
      requested_by TEXT NOT NULL,
      reviewed_by TEXT,
      review_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_integrations (
      consumer_id TEXT PRIMARY KEY,
      contract_version TEXT NOT NULL,
      permitted_fields TEXT NOT NULL,
      operational_status TEXT NOT NULL,
      last_tested_at TEXT,
      last_payload_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_gates (
      gate_id TEXT PRIMARY KEY,
      gate_name TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('PASS', 'FAIL', 'BLOCKED', 'NOT RUN')),
      evidence TEXT NOT NULL,
      checked_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp004_test_executions (
      test_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      objective TEXT NOT NULL,
      fixture TEXT NOT NULL,
      expected_output TEXT NOT NULL,
      actual_result TEXT,
      status TEXT NOT NULL CHECK(status IN ('NOT_RUN', 'PASS', 'FAIL', 'BLOCKED')),
      evidence TEXT,
      executed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS emp004_system_settings (
      config_id TEXT PRIMARY KEY,
      parameter_version TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Immutability Triggers for EMP-004 Audit, Datasets, Experiments, and Reports
    CREATE TRIGGER IF NOT EXISTS trg_emp004_audit_no_delete
    BEFORE DELETE ON emp004_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP004_AUDIT_IMMUTABLE_NO_DELETE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp004_audit_no_update
    BEFORE UPDATE ON emp004_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP004_AUDIT_IMMUTABLE_NO_UPDATE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp004_datasets_no_delete
    BEFORE DELETE ON emp004_datasets
    BEGIN
      SELECT RAISE(ABORT, 'EMP004_DATASETS_IMMUTABLE_NO_DELETE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp004_datasets_no_update
    BEFORE UPDATE ON emp004_datasets
    BEGIN
      SELECT RAISE(ABORT, 'EMP004_DATASETS_IMMUTABLE_NO_UPDATE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp004_experiments_no_delete
    BEFORE DELETE ON emp004_research_experiments
    BEGIN
      SELECT RAISE(ABORT, 'EMP004_EXPERIMENTS_IMMUTABLE_NO_DELETE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp004_reports_no_delete
    BEFORE DELETE ON emp004_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP004_REPORTS_IMMUTABLE_NO_DELETE');
    END;
  `);

  // Safe column additions for existing tables
  try {
    db.exec(`ALTER TABLE agents ADD COLUMN independence_level TEXT NOT NULL DEFAULT 'PARTIALLY INDEPENDENT';`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE agents ADD COLUMN creation_status TEXT NOT NULL DEFAULT 'CREATED';`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE agents ADD COLUMN implementation_status TEXT NOT NULL DEFAULT 'DESIGNED';`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE agents ADD COLUMN test_status TEXT NOT NULL DEFAULT 'NOT_TESTED';`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE agents ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED';`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE tasks ADD COLUMN idempotency_key TEXT;`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE agent_messages ADD COLUMN protocol_json TEXT;`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE users ADD COLUMN firebase_uid TEXT;`);
  } catch {
    // column already exists
  }
  const safeAlterColumns = [
    `ALTER TABLE positions ADD COLUMN user_id TEXT;`,
    `ALTER TABLE positions ADD COLUMN close_price REAL;`,
    `ALTER TABLE positions ADD COLUMN realized_pnl REAL;`,
    `ALTER TABLE positions ADD COLUMN commission REAL DEFAULT 0;`,
    `ALTER TABLE positions ADD COLUMN spread REAL DEFAULT 0;`,
    `ALTER TABLE positions ADD COLUMN margin_used REAL DEFAULT 0;`,
    `ALTER TABLE positions ADD COLUMN price_source TEXT;`,
    `ALTER TABLE positions ADD COLUMN trading_session_id TEXT;`,
    `ALTER TABLE positions ADD COLUMN notes TEXT;`,
    `ALTER TABLE positions ADD COLUMN closed_at TEXT;`,
    `ALTER TABLE orders ADD COLUMN filled_price REAL;`,
    `ALTER TABLE orders ADD COLUMN price_source TEXT;`,
    // Raw trade evidence enrichment on existing backtest_trades (nullable so historical rows stay NULL, never fabricated zeros)
    `ALTER TABLE backtest_trades ADD COLUMN strategy_id TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN strategy_version TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN trade_uid TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN symbol TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN timeframe TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN stop_loss REAL;`,
    `ALTER TABLE backtest_trades ADD COLUMN take_profit REAL;`,
    `ALTER TABLE backtest_trades ADD COLUMN spread_cost REAL;`,
    `ALTER TABLE backtest_trades ADD COLUMN commission_cost REAL;`,
    `ALTER TABLE backtest_trades ADD COLUMN slippage_cost REAL;`,
    `ALTER TABLE backtest_trades ADD COLUMN swap_cost REAL;`,
    `ALTER TABLE backtest_trades ADD COLUMN exit_reason TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN data_source TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN data_provenance TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN simulator_mode TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN config_hash TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN integrity_hash TEXT;`,
    `ALTER TABLE backtest_trades ADD COLUMN created_at TEXT;`,
  ];
  for (const sql of safeAlterColumns) {
    try {
      db.exec(sql);
    } catch {
      // column already exists
    }
  }
  // Idempotency & audit indexes on existing backtest_trades
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_backtest_trades_run_no ON backtest_trades(backtest_id, trade_no);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_backtest_trades_uid ON backtest_trades(trade_uid) WHERE trade_uid IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_strategy ON backtest_trades(strategy_id, created_at);
  `);

  seedInitialReferenceData();
  seedV3FoundationData();
  seedV4ExecutiveData();
  seedMgr1Data();
  seedMgr2Data();
  seedMgr3Data();
  seedMgr4Data();
  seedMgr4V2Data();
  seedEmp001Data();
  seedEmp002Data();
  seedEmp003Data();
  seedEmp004Data();
}

export function appendAuditLog(
  actorId: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string | null,
  details: Record<string, unknown>
): void {
  const now = new Date().toISOString();
  const lastRow = db.prepare('SELECT record_hash FROM audit_logs ORDER BY id DESC LIMIT 1').get() as
    | { record_hash: string }
    | undefined;
  const prevHash = lastRow?.record_hash ?? 'GENESIS_SUPREME_GOLD_AI_V1';
  const detailsJson = JSON.stringify(details);
  const recordHash = crypto
    .createHash('sha256')
    .update(`${prevHash}|${actorId}|${actorRole}|${action}|${targetType}|${targetId ?? ''}|${detailsJson}|${now}`)
    .digest('hex');

  db.prepare(
    `INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, details_json, prev_hash, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(actorId, actorRole, action, targetType, targetId, detailsJson, prevHash, recordHash, now);
}

export function addSystemEvent(
  category: string,
  severity: 'INFO' | 'WARNING' | 'HIGH' | 'CRITICAL',
  title: string,
  details: string,
  actorId: string | null = null
): void {
  const id = `EVT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO system_events (id, category, severity, title, details, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, category, severity, title, details, actorId, new Date().toISOString());
}

export function createAlert(
  alertType: string,
  severity: 'INFO' | 'WARNING' | 'HIGH' | 'CRITICAL',
  reason: string,
  responsibleUnit: string,
  requiredAction: string
): string {
  const id = `ALT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO notifications (id, alert_type, severity, reason, responsible_unit, required_action, acknowledged, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(id, alertType, severity, reason, responsibleUnit, requiredAction, new Date().toISOString());
  return id;
}

function seedInitialReferenceData(): void {
  const now = new Date().toISOString();

  const roles: Array<[string, string, string, string, number]> = [
    ['SUPER ADMIN', 'SUPER ADMIN', 'مدير النظام الأعلى', 'صلاحيات كاملة لإدارة البنية والمستخدمين والإعدادات دون تجاوز سجلات التدقيق', 100],
    ['CEO', 'CEO', 'الرئيس التنفيذي', 'إدارة التوجيه الاستراتيجي والمهام والقرارات دون صلاحية تجاوز المخاطر أو حذف التدقيق', 90],
    ['DIRECTOR', 'DIRECTOR', 'مدير قطاع', 'إشراف تنفيذي على الوحدات المتخصصة ومراجعة التقارير والمهام', 70],
    ['ANALYST', 'ANALYST', 'محلل استخبارات وكمّيات', 'تحليل السوق وبناء الاستراتيجيات وتشغيل الاختبارات الكمية', 50],
    ['RISK OFFICER', 'RISK OFFICER', 'مدير المخاطر', 'سلطة مستقلة لإدارة حدود المخاطر وإيقاف الطوارئ وحماية رأس المال', 80],
    ['AUDITOR', 'AUDITOR', 'مدقق جودة مستقل', 'تدقيق مستقل ورفض الاعتماد وطلب إعادة الاختبار وتعليق الوظائف المتأثرة', 85],
    ['VIEWER', 'VIEWER', 'مراقب للعرض فقط', 'صلاحية قراءة ومشاهدة التقارير واللوحات المصرح بها فقط', 10],
  ];

  const insertRole = db.prepare(
    `INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`
  );
  for (const r of roles) insertRole.run(...r);

  const allPerms = [
    'view_dashboard',
    'ceo_command',
    'manage_agents',
    'manage_tasks',
    'issue_decisions',
    'view_market',
    'run_analysis',
    'manage_strategies',
    'manage_risk',
    'trigger_kill_switch',
    'run_backtests',
    'manage_memory',
    'audit_actions',
    'manage_reports',
    'manage_settings',
    'manage_users',
    'override_risk',
  ];

  const roleMatrix: Record<string, string[]> = {
    'SUPER ADMIN': allPerms.filter((p) => p !== 'override_risk'),
    CEO: [
      'view_dashboard', 'ceo_command', 'manage_agents', 'manage_tasks', 'issue_decisions',
      'view_market', 'run_analysis', 'manage_strategies', 'run_backtests', 'manage_memory',
      'manage_reports', 'manage_settings',
    ],
    DIRECTOR: [
      'view_dashboard', 'manage_agents', 'manage_tasks', 'view_market', 'run_analysis',
      'manage_strategies', 'run_backtests', 'manage_memory', 'manage_reports',
    ],
    ANALYST: [
      'view_dashboard', 'view_market', 'run_analysis', 'manage_strategies', 'run_backtests',
      'manage_memory', 'manage_reports',
    ],
    'RISK OFFICER': [
      'view_dashboard', 'view_market', 'manage_risk', 'trigger_kill_switch', 'manage_memory',
      'manage_reports',
    ],
    AUDITOR: [
      'view_dashboard', 'view_market', 'audit_actions', 'manage_memory', 'manage_reports',
    ],
    VIEWER: ['view_dashboard', 'view_market', 'manage_reports'],
  };

  const insertPerm = db.prepare(
    `INSERT OR IGNORE INTO permissions (role_id, permission_key, allowed) VALUES (?, ?, ?)`
  );
  for (const [roleId, allowedList] of Object.entries(roleMatrix)) {
    for (const perm of allPerms) {
      insertPerm.run(roleId, perm, allowedList.includes(perm) ? 1 : 0);
    }
  }

  // Seed the 20 institutional agents accurately without claiming fake live connectivity
  const agentsData: Array<{
    id: string;
    name_ar: string;
    name_en: string;
    role_title: string;
    tier: string;
    supervisor_id: string | null;
    status: string;
    responsibilities: string[];
    permissions: string[];
  }> = [
    {
      id: 'CEO-001',
      name_ar: 'العقل القيادي التنفيذي',
      name_en: 'Supreme Executive Command',
      role_title: 'Chief Executive AI Officer',
      tier: 'EXECUTIVE',
      supervisor_id: null,
      status: 'IDLE',
      responsibilities: ['التخطيط الاستراتيجي', 'توزيع المهام على المديرين', 'إصدار القرارات التنفيذية المقيدة بالمخاطر والتدقيق'],
      permissions: ['issue_decisions', 'assign_tasks', 'suspend_function'],
    },
    {
      id: 'MGR-001',
      name_ar: 'مدير استخبارات السوق',
      name_en: 'Market Intelligence Director',
      role_title: 'Director of Gold Market Intelligence',
      tier: 'DIRECTOR',
      supervisor_id: 'CEO-001',
      status: 'NOT_CONNECTED',
      responsibilities: ['الإشراف على تحليل XAUUSD عبر H4/H1/M15', 'توحيد تقارير السيولة والبنية السعرية'],
      permissions: ['run_analysis', 'assign_team_tasks'],
    },
    {
      id: 'MGR-002',
      name_ar: 'مدير الاستراتيجيات والكمّيات',
      name_en: 'Quantitative Strategy Director',
      role_title: 'Director of Quant Lab & Strategies',
      tier: 'DIRECTOR',
      supervisor_id: 'CEO-001',
      status: 'IDLE',
      responsibilities: ['حوكمة فرضيات الاستراتيجيات', 'مراجعة نتائج Backtest وOut-of-Sample', 'تقييم الفرص'],
      permissions: ['manage_strategies', 'run_backtests'],
    },
    {
      id: 'MGR-003',
      name_ar: 'مدير إدارة المخاطر المستقل',
      name_en: 'Chief Risk Officer',
      role_title: 'Independent Capital Protection Director',
      tier: 'DIRECTOR',
      supervisor_id: 'CEO-001',
      status: 'IDLE',
      responsibilities: ['حماية رأس المال', 'فرض حدود التراجع اليومي', 'تفعيل إيقاف الطوارئ Kill Switch', 'حق النقض المستقل'],
      permissions: ['risk_veto', 'trigger_kill_switch', 'enforce_limits'],
    },
    {
      id: 'MGR-004',
      name_ar: 'مدير التدقيق والجودة المستقل',
      name_en: 'Independent Audit Director',
      role_title: 'Director of Quality & Compliance Audit',
      tier: 'DIRECTOR',
      supervisor_id: 'CEO-001',
      status: 'IDLE',
      responsibilities: ['المراجعة المستقلة للقرارات والتغييرات', 'رفض الاعتماد', 'إلزام إعادة الاختبار'],
      permissions: ['audit_veto', 'suspend_function', 'verify_fix'],
    },
    {
      id: 'EMP-001',
      name_ar: 'محلل البنية السعرية والاتجاه',
      name_en: 'Market Structure & BOS Analyst',
      role_title: 'Structure & Trend Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-001',
      status: 'NOT_CONNECTED',
      responsibilities: ['رصد BOS وCHOCH والقمم والقيعان على الذهب'],
      permissions: ['read_market_data', 'submit_analysis'],
    },
    {
      id: 'EMP-002',
      name_ar: 'محلل السيولة والعرض والطلب',
      name_en: 'Liquidity & Supply/Demand Unit',
      role_title: 'Liquidity Zones Analyst',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-001',
      status: 'NOT_CONNECTED',
      responsibilities: ['تحديد مناطق السيولة والعرض والطلب ومصائد السعر'],
      permissions: ['read_market_data', 'submit_analysis'],
    },
    {
      id: 'EMP-003',
      name_ar: 'محلل التذبذب وجلسات التداول',
      name_en: 'Volatility & Sessions Unit',
      role_title: 'ATR & Session Regime Analyst',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-001',
      status: 'NOT_CONNECTED',
      responsibilities: ['قياس ATR وتقييم سيولة جلسات لندن ونيويورك وآسيا'],
      permissions: ['read_market_data', 'submit_analysis'],
    },
    {
      id: 'EMP-004',
      name_ar: 'محلل الأخبار والتقويم الاقتصادي',
      name_en: 'Macro News & Calendar Unit',
      role_title: 'Economic Event Risk Analyst',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-001',
      status: 'NOT_CONNECTED',
      responsibilities: ['رصد مخاطر الفائدة الأمريكية والتضخم وبيانات التوظيف'],
      permissions: ['read_calendar_api', 'submit_news_risk'],
    },
    {
      id: 'EMP-005',
      name_ar: 'مهندس فرضيات الاستراتيجيات',
      name_en: 'Strategy Hypothesis Architect',
      role_title: 'Strategy Formalization Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-002',
      status: 'IDLE',
      responsibilities: ['توثيق شروط الدخول والخروج ووقف الخسارة وشروط عدم التداول'],
      permissions: ['draft_strategy', 'version_strategy'],
    },
    {
      id: 'EMP-006',
      name_ar: 'ماسح الفرص المؤسسي',
      name_en: 'Opportunity Scanner Unit',
      role_title: 'Opportunity Qualification Engine',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-002',
      status: 'WAITING',
      responsibilities: ['فحص توافق شروط الاستراتيجية وجودة البيانات دون تنفيذ تلقائي'],
      permissions: ['create_opportunity_candidate'],
    },
    {
      id: 'EMP-007',
      name_ar: 'مهندس الاختبار التاريخي',
      name_en: 'Historical Backtest Engineer',
      role_title: 'Quantitative Simulation Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-002',
      status: 'IDLE',
      responsibilities: ['تشغيل الاختبار التاريخي وحساب منحنى رأس المال والتراجع'],
      permissions: ['run_backtest_engine'],
    },
    {
      id: 'EMP-008',
      name_ar: 'محلل اختبار الإجهاد والتكاليف',
      name_en: 'Stress & Walk-Forward Analyst',
      role_title: 'Slippage & Spread Stress Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-002',
      status: 'IDLE',
      responsibilities: ['اختبار حساسية السبريد والانزلاق السعري وWalk-Forward'],
      permissions: ['run_stress_tests'],
    },
    {
      id: 'EMP-009',
      name_ar: 'مراقب رأس المال والهامش',
      name_en: 'Equity & Margin Sentinel',
      role_title: 'Capital Monitoring Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-003',
      status: 'NOT_CONNECTED',
      responsibilities: ['مراقبة الرصيد والسيولة والهامش المتاح والمستخدم'],
      permissions: ['read_account_state', 'emit_margin_alert'],
    },
    {
      id: 'EMP-010',
      name_ar: 'حاسب حجم العقد والمخاطر',
      name_en: 'Position Sizing Calculator',
      role_title: 'Contract & Sizing Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-003',
      status: 'IDLE',
      responsibilities: ['حساب حجم العقد بناءً على مواصفات الوسيط والسبريد والانزلاق'],
      permissions: ['calculate_position_size'],
    },
    {
      id: 'EMP-011',
      name_ar: 'مراقب حدود التراجع والطوارئ',
      name_en: 'Drawdown & Kill-Switch Unit',
      role_title: 'Hard-Stop Enforcement Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-003',
      status: 'IDLE',
      responsibilities: ['مراقبة حدود التراجع اليومي والكلي وتنفيذ حظر الأوامر الجديدة عند الطوارئ'],
      permissions: ['enforce_kill_switch', 'log_risk_violation'],
    },
    {
      id: 'EMP-012',
      name_ar: 'أمين الذاكرة المؤسسية',
      name_en: 'Institutional Memory Archivist',
      role_title: 'Knowledge & Versioning Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-004',
      status: 'IDLE',
      responsibilities: ['أرشفة القرارات والاستراتيجيات والأخطاء ومصادر التحقق'],
      permissions: ['write_memory', 'export_memory'],
    },
    {
      id: 'EMP-013',
      name_ar: 'مهندس تكامل البيانات والاتصالات',
      name_en: 'Connectivity & Feed Sentinel',
      role_title: 'API Health & Freshness Monitor',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-004',
      status: 'IDLE',
      responsibilities: ['فحص اتصالات البيانات والوسيط وقاعدة البيانات وقياس زمن الاستجابة'],
      permissions: ['probe_connectivity', 'emit_disconnect_alert'],
    },
    {
      id: 'EMP-014',
      name_ar: 'مدقق الامتثال والمخاطر المستقل',
      name_en: 'Compliance & Risk Auditor',
      role_title: 'Independent Compliance Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-004',
      status: 'IDLE',
      responsibilities: ['تدقيق عدم تجاوز حدود المخاطر والتحقق من سلامة القرارات التنفيذية'],
      permissions: ['create_audit_finding', 'reject_approval'],
    },
    {
      id: 'EMP-015',
      name_ar: 'مفتش جودة البرمجيات والاختبارات',
      name_en: 'QA & Release Gate Inspector',
      role_title: 'System Quality Gates Unit',
      tier: 'SPECIALIST',
      supervisor_id: 'MGR-004',
      status: 'IDLE',
      responsibilities: ['التحقق من بوابات الجودة الخمس عشرة وتدقيق تغييرات النظام'],
      permissions: ['run_quality_gates', 'request_retest'],
    },
  ];

  const insertAgent = db.prepare(
    `INSERT OR IGNORE INTO agents (id, code, name_ar, name_en, role_title, tier, supervisor_id, status, responsibilities_json, permissions_json, last_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const a of agentsData) {
    insertAgent.run(
      a.id,
      a.id,
      a.name_ar,
      a.name_en,
      a.role_title,
      a.tier,
      a.supervisor_id,
      a.status,
      JSON.stringify(a.responsibilities),
      JSON.stringify(a.permissions),
      now
    );
  }

  // Default Risk Profile (Broker contract specifications intentionally NULL until configured so position calculator refuses incomplete specs!)
  db.prepare(
    `INSERT OR IGNORE INTO risk_profiles (
      id, name, max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct,
      max_open_lots, min_margin_level_pct, halted, updated_at
    ) VALUES ('DEFAULT-RISK', 'السياسة المؤسسية الأساسية لحماية رأس المال', 2.0, 6.0, 0.5, 2.0, 300.0, 0, ?)`
  ).run(now);

  // Default Unlinked Account Slot (no fake balance/equity!)
  db.prepare(
    `INSERT OR IGNORE INTO accounts (
      id, label, account_type, broker_name, currency, connection_status, is_demo, updated_at
    ) VALUES ('ACC-PRIMARY', 'الحساب المؤسسي الرئيسي (غير مربوط)', 'UNLINKED', NULL, 'USD', 'NOT_CONNECTED', 0, ?)`
  ).run(now);

  // Seed System Version
  db.prepare(
    `INSERT OR IGNORE INTO system_versions (id, version_tag, engine_tag, notes, status, released_at)
     VALUES ('VER-1.0', 'V1.0', 'SUPREME CEO V3.0', 'الإصدار التأسيسي الكامل لمنصة SUPREME GOLD AI INSTITUTION', 'ACTIVE', ?)`
  ).run(now);

  // Seed Strategy Templates (marked NOT_RUN — zero fabricated results!)
  const seedStrategies = [
    {
      id: 'STRAT-001',
      name: 'اختراق البنية السعرية والسيولة المؤسسية XAUUSD',
      code: 'XAU-BOS-LIQ-V1',
      status: 'DRAFT',
      market_regime: 'TRENDING',
      timeframe: 'M15',
      hypothesis: 'عند كسر البنية السعرية (BOS) بعد سحب سيولة قمة أو قاع سابق في اتجاه إطار H1/H4، يميل الذهب إلى استكمال الحركة نحو منطقة السيولة المقابلة.',
      entry_rules: 'تقاطع إيجابي/سلبي لمتوسط 20 و50 مع كسر هيكل سعري ومؤشر RSI ضمن النطاق الصحي (35-70).',
      exit_rules: 'الوصول إلى هدف العائد للمخاطرة المحدد أو انعكاس متوسط السعر السريع مع كسر قاع/قمة التأكيد.',
      stop_loss_rule: '1.5 × ATR(14) خلف نقطة الكسر الهيكلية.',
      take_profit_rule: '2.5 × مسافة وقف الخسارة (R:R = 1:2.5).',
      trade_management: 'نقل وقف الخسارة إلى نقطة الدخول بعد تحقيق 1.2R مع حظر تعزيز الخسارة.',
      no_trade_conditions: 'ارتفاع السبريد فوق 35 نقطة، أو اقتراب أخبار الفائدة/NFP خلال 30 دقيقة، أو تفعيل إيقاف الطوارئ.',
      risk_notes: 'الحد الأقصى للمخاطرة 0.5% لكل صفقة، وبحد أقصى صفقتان متزامنتان.',
      params: { fastMa: 20, slowMa: 50, atrMultSl: 1.5, rrRatio: 2.5, rsiMin: 35, rsiMax: 70 },
    },
    {
      id: 'STRAT-002',
      name: 'الارتداد المنضبط من مناطق العرض والطلب XAUUSD',
      code: 'XAU-SD-MEAN-V1',
      status: 'DRAFT',
      market_regime: 'RANGING',
      timeframe: 'H1',
      hypothesis: 'في فترات التذبذب العرضي المحددة بانخفاض ATR النسبي، تحترم أسعار الذهب مناطق الطلب والعرض المؤسسية ذات الرفض السعري الواضح.',
      entry_rules: 'ملامسة منطقة طلب/عرض مؤكدة مع انعكاس RSI من مناطق التشبع (أقل من 32 شراء / أعلى من 68 بيع).',
      exit_rules: 'الإغلاق عند منتصف النطاق السعري أو عند استهداف الحد المقابل.',
      stop_loss_rule: '1.2 × ATR(14) خارج حدود منطقة العرض أو الطلب.',
      take_profit_rule: '2.0 × مسافة وقف الخسارة.',
      trade_management: 'تقليص 50% من الحجم عند 1R وتأمين المتبقي.',
      no_trade_conditions: 'اختراق سعري حاد بزخم عالٍ أو اتساع مفاجئ في التذبذب.',
      risk_notes: 'يتطلب موافقة وحدة المخاطر MGR-003 قبل الاعتماد.',
      params: { fastMa: 10, slowMa: 30, atrMultSl: 1.2, rrRatio: 2.0, rsiMin: 32, rsiMax: 68 },
    },
  ];

  const insertStrat = db.prepare(
    `INSERT OR IGNORE INTO strategies (
      id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
      hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule, trade_management,
      no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', ?, ?, ?, ?, ?, ?, ?, ?, ?, '1.0.0', ?, ?)`
  );
  const insertStratVer = db.prepare(
    `INSERT OR IGNORE INTO strategy_versions (id, strategy_id, version, changelog, params_json, created_by, created_at)
     VALUES (?, ?, '1.0.0', 'الإصدار التأسيسي للفرضية (بانتظار الاختبار الكمي)', ?, 'SYSTEM', ?)`
  );

  for (const s of seedStrategies) {
    insertStrat.run(
      s.id, s.name, s.code, s.status, s.market_regime, s.timeframe,
      s.hypothesis, s.entry_rules, s.exit_rules, s.stop_loss_rule, s.take_profit_rule,
      s.trade_management, s.no_trade_conditions, s.risk_notes, JSON.stringify(s.params), now, now
    );
    insertStratVer.run(`SV-${s.id}-1.0.0`, s.id, JSON.stringify(s.params), now);
  }

  // Connectivity Registry (honestly starting NOT_TESTED or CONNECTED for internal SQLite DB)
  const services: Array<[string, string, string, string]> = [
    ['deriv_api', 'Deriv API (WebSocket frxXAUUSD & Demo Broker)', 'NOT_CONFIGURED', 'UNCONFIGURED'],
    ['mt5_bridge', 'MetaTrader 5 Bridge (Balance & Price)', 'NOT_CONFIGURED', 'UNCONFIGURED'],
    ['market_data_api', 'Market Data API (XAUUSD)', 'NOT_TESTED', 'UNKNOWN'],
    ['historical_data_api', 'Historical Data API (Deriv frxXAUUSD / Yahoo GC=F)', 'NOT_TESTED', 'UNKNOWN'],
    ['economic_calendar_api', 'Economic Calendar API', 'NOT_TESTED', 'UNKNOWN'],
    ['news_api', 'News API', 'NOT_TESTED', 'UNKNOWN'],
    ['broker_api', 'Broker API (Deriv Gateway)', 'NOT_CONFIGURED', 'UNCONFIGURED'],
    ['database', 'Database (SQLite Persistent)', 'CONNECTED', 'HEALTHY'],
    ['agent_services', 'Agent Services (Gemini Engine)', 'NOT_TESTED', 'UNKNOWN'],
    ['message_queue', 'Message Queue (Internal Bus)', 'CONNECTED', 'HEALTHY'],
    ['monitoring_service', 'Monitoring Service', 'CONNECTED', 'HEALTHY'],
  ];

  const insertConn = db.prepare(
    `INSERT OR IGNORE INTO connectivity_checks (service_key, service_name, connection_status, last_successful_check, health_status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const [key, name, status, health] of services) {
    insertConn.run(key, name, status, status === 'CONNECTED' ? now : null, health, now);
  }
  db.prepare(
    `UPDATE connectivity_checks
     SET service_name = 'Historical Data API (Deriv frxXAUUSD / Yahoo GC=F)'
     WHERE service_key = 'historical_data_api'`
  ).run();
  db.prepare(
    `UPDATE connectivity_checks
     SET last_error = NULL,
         connection_status = 'NOT_TESTED',
         health_status = 'UNKNOWN',
         updated_at = ?
     WHERE service_key IN ('historical_data_api', 'market_data_api')
       AND (last_error LIKE '%Twelve Data%' OR last_error LIKE '%API credits%')`
  ).run(now);

  // Default Institution Settings
  const defaultSettings: Record<string, unknown> = {
    institution_name: 'SUPREME GOLD AI INSTITUTION',
    system_name: 'SUPREME CEO V3.0',
    primary_symbol: 'XAUUSD',
    OFFLINE_BUILD_MODE: false,
    allow_registration: false,
    default_timeframe: 'M15',
    market_data_provider: 'DERIV_YAHOO_BIQUOTE_FREE',
    market_data_auto_sync: true,
    broker_mode: 'DISABLED_NO_LIVE_TRADING',
    language: 'ar',
    appearance: 'BLACK_GOLD_LUXURY',
    backup_schedule: 'MANUAL_AND_ON_DEMAND',
    notifications_enabled: true,
    FULL_AUTO_ENABLED: true,
  };

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO institution_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'SYSTEM', ?)`
  );
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, JSON.stringify(v), now);
  }
}

function seedV3FoundationData(): void {
  const now = new Date().toISOString();

  // Align EMP-001..EMP-015 with V3.0 Section 4 specialist definitions
  const v3Specialists: Array<[string, string, string, string, string, string[], string[]]> = [
    ['EMP-001', 'محلل البنية السعرية', 'Market Structure Specialist', 'Market Structure & BOS/CHOCH Unit', 'MGR-001', ['رصد القمم والقيعان وكسر البنية BOS/CHOCH على XAUUSD', 'تقييم توافق الاتجاه عبر H4 وH1 وM15'], ['read_market_data', 'submit_analysis']],
    ['EMP-002', 'محلل الشموع وسلوك السعر', 'Candlestick & Price Action Specialist', 'Price Action & Rejection Unit', 'MGR-001', ['تحليل نماذج الشموع وسلوك الرفض السعري عند المستويات الحرجة'], ['read_market_data', 'submit_analysis']],
    ['EMP-003', 'محلل الدعوم والمقاومات', 'Support & Resistance Specialist', 'Key Levels & Zones Unit', 'MGR-001', ['تحديد الدعوم والمقاومات المحورية للذهب XAUUSD'], ['read_market_data', 'submit_analysis']],
    ['EMP-004', 'محلل المؤشرات الفنية والتذبذب', 'Technical Indicators & Volatility Specialist', 'ATR / RSI / MA Regime Unit', 'MGR-001', ['قياس ATR وRSI والمتوسطات المتحركة وتصنيف حالة التذبذب'], ['read_market_data', 'submit_analysis']],
    ['EMP-005', 'مهندس الاستراتيجيات الكمّية', 'Quantitative Strategy Engineer', 'Strategy Formalization & Versioning', 'MGR-002', ['توثيق فرضيات الاستراتيجيات وشروط عدم التداول وإصداراتها'], ['draft_strategy', 'version_strategy']],
    ['EMP-006', 'محلل السيولة وسلوك السوق', 'Liquidity & Market Behavior Analyst', 'Liquidity Pools & Sweep Unit', 'MGR-002', ['تحليل مناطق السيولة وسحب الستوبات وسلوك العرض والطلب'], ['read_market_data', 'create_opportunity_candidate']],
    ['EMP-007', 'مختص تحسين الدخول والخروج', 'Entry & Exit Optimization Specialist', 'Execution Timing & R:R Optimization', 'MGR-002', ['تحسين نقاط الدخول والخروج وحساب نسبة العائد إلى المخاطرة'], ['run_backtest_engine']],
    ['EMP-008', 'محلل الأخبار الاقتصادية', 'Economic News Intelligence Analyst', 'Macro Calendar & Event Risk Unit', 'MGR-001', ['رصد بيانات الفائدة الأمريكية والتضخم والتوظيف وحظر التداول وقتها'], ['read_calendar_api', 'submit_news_risk']],
    ['EMP-009', 'محلل العوامل المؤثرة على الذهب', 'Gold Macroeconomic Analyst', 'DXY / Real Yields Macro Unit', 'MGR-001', ['تحليل علاقة الذهب بالدولار وعوائد السندات الحقيقية'], ['read_market_data', 'submit_analysis']],
    ['EMP-010', 'مراقب جلسات التداول', 'Trading Sessions Monitor', 'Asia / London / NY Session Unit', 'MGR-002', ['مراقبة سيولة وخصائص جلسات آسيا ولندن ونيويورك على XAUUSD'], ['read_market_data', 'submit_analysis']],
    ['EMP-011', 'مختص إدارة رأس المال', 'Capital Management Specialist', 'Cent Account & Sizing Unit', 'MGR-003', ['إدارة حسابات Cent Account وحساب حجم العقد بمواصفات الوسيط الكاملة'], ['calculate_position_size', 'read_account_state']],
    ['EMP-012', 'محلل المخاطر الكمّية والاحتمالات', 'Quantitative Risk & Probability Analyst', 'Drawdown & Risk Limits Unit', 'MGR-003', ['مراقبة التراجع اليومي والكلي وإحصاءات الإجهاد والمخاطر'], ['enforce_limits', 'log_risk_violation']],
    ['EMP-013', 'مراقب سلامة التنفيذ', 'Execution Integrity Monitor', 'Spread / Slippage & Kill Switch Unit', 'MGR-003', ['مراقبة السبريد والانزلاق وتنفيذ حظر الطوارئ Kill Switch'], ['enforce_kill_switch', 'probe_connectivity']],
    ['EMP-014', 'مدقق القرارات المستقل', 'Independent Decision Auditor', 'Independent Compliance Auditor', 'MGR-004', ['مراجعة القرارات ومنع تجاوز المخاطر ورفض الاعتماد غير الموثق'], ['create_audit_finding', 'reject_approval']],
    ['EMP-015', 'مهندس إحصاءات الاختبار والأداء', 'Testing Statistics & Performance Engineer', 'QA / Acceptance & Backtest Auditor', 'MGR-004', ['تشغيل الاختبارات القبولية الـ 15 وبوابات الجودة وتدقيق Out-of-Sample'], ['run_quality_gates', 'request_retest']],
  ];

  const updateEmp = db.prepare(
    `UPDATE agents SET name_ar = ?, name_en = ?, role_title = ?, supervisor_id = ?, responsibilities_json = ?, permissions_json = ?, independence_level = 'INDEPENDENCE TESTED', last_updated = COALESCE(NULLIF(last_updated, ''), ?) WHERE id = ?`
  );
  for (const [id, nameAr, nameEn, roleTitle, supId, resp, perm] of v3Specialists) {
    updateEmp.run(nameAr, nameEn, roleTitle, supId, JSON.stringify(resp), JSON.stringify(perm), now, id);
  }

  // Seed all 18 Operational Units with full 14 operational spec fields
  const units: Array<[string, string, string, string, string, string, string, string, string, string, string, string, string, number, number, number, number, string]> = [
    ['UNIT-01', 'Executive Intelligence Core', 'CEO-001', 'قيادة المؤسسة واتخاذ القرار النهائي المقيد بالحوكمة', 'تقارير المديرين الأربعة وبيانات السوق والمخاطر', 'تحليل التوافق والتعارض وفق دورة الـ 13 خطوة', 'قرارات تنفيذية (ACCEPT/REJECT/WAIT/NO_TRADE/HALT)', 'issue_decisions, ceo_command', 'ممنوع تجاوز MGR-003 أو MGR-004 أو حذف السجلات', 'SQLite DB + Agent Reports + Gemini API', 'تسجيل الفشل في Error Registry وتقييد الاعتماد', 'إعادة التقييم بعد استكمال البيانات الناقصة', 'TEST-001, TEST-003, TEST-004', 1, 1, 1, 0, 'IMPLEMENTED'],
    ['UNIT-02', 'Strategic Planning Engine', 'CEO-001', 'تحديد المراحل الـ 9 والأهداف الاستراتيجية لـ XAUUSD', 'حالة المرحلة والاختبارات والموارد المتاحة', 'تقييم الجاهزية والانتقال بين المراحل', 'خطط المراحل التشغيلية والتوجيهات', 'ceo_command, manage_settings', 'ممنوع الانتقال لمرحلة لاحقة دون استيفاء معايير القبول', 'operational_stages + strategies + backtests', 'تعليق الترقية وإرجاع STAGE PENDING', 'مراجعة المتطلبات غير المكتملة وتصحيحها', 'TEST-013, TEST-014', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-03', 'Agent Orchestration Engine', 'CEO-001', 'تنسيق عمل العقول الـ 20 ومنع الازدواجية', 'قائمة المهام وحالة كل وحدة ومستوى استقلاليتها', 'جدولة المهام ومراقبة الاستجابة', 'تحديث حالة التشغيل ومؤشرات الثقة', 'manage_agents', 'لا يختلق رداً لوكيل متعطل', 'agents + agent_reports', 'تعيين حالة ERROR وإصدار تنبيه', 'إعادة تعيين الوحدة أو تحويل المهمة لـ DLQ', 'TEST-007', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-04', 'Task Distribution Engine', 'CEO-001', 'توليد المهام بصيغة TASK-YYYYMMDD-XXXX ومنع التكرار', 'أمر المهمة ومفتاح Idempotency ومعايير القبول', 'التحقق من التفرد وحفظ التوزيع', 'مهمة موثقة ومربوطة بمسؤول واضح', 'manage_tasks', 'رفض أي مهمة بدون معايير قبول أو بمفتاح مكرر', 'tasks + task_assignments + idempotency_keys', 'رفض التكرار وإرجاع خطأ التحقق 409', 'تحديث الحالة إلى REJECTED أو BLOCKED', 'TEST-008', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-05', 'Decision Intelligence Engine', 'CEO-001', 'تنفيذ دورة القرار من 13 خطوة موثقة', 'تحليلات H4/H1/M15، رأي المخاطر، رأي التدقيق', 'التحقق من غياب أي حق نقض مفتوح', 'قرار نهائي محفوظ في الذاكرة المؤسسية', 'issue_decisions', 'تجميد ACCEPT عند وجود Kill Switch أو Critical Finding', 'decisions + risk_profiles + audit_findings', 'حظر القرار برمز 403 وتسجيل محاولة التجاوز', 'إصلاح المخالفة أو إصدار NO_TRADE', 'TEST-002, TEST-003', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-06', 'Multi-Agent Communication Engine', 'CEO-001', 'تبادل الرسائل ببروتوكول الـ 17 حقلاً مع DLQ', 'رسالة مُرسلة مع معرف المهمة والارتباط', 'التحقق من الحقول وتخزينها في الباص الداخلي', 'رسالة موثقة في agent_messages أو DLQ', 'manage_tasks', 'ممنوع إرسال أوامر بدون sender/receiver وموضوع', 'agent_messages + dead_letter_queue', 'نقل الرسالة الفاشلة إلى Dead Letter Queue', 'إعادة المحاولة بحد أقصى أو تصعيد الخطأ', 'TEST-007', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-07', 'Conflict Resolution Engine', 'CEO-001 / MGR-004', 'تحليل تعارض تقارير المديرين والأطر الزمنية', 'تقارير MGR-001..MGR-004 المتعارضة', 'قياس الأدلة والانحياز عبر H4/H1/M15 دون إجبار اتفاق', 'تقرير تعارض منضبط أو توصية WAIT / NO_TRADE', 'ceo_command, audit_actions', 'عدم فرض اتفاق مصطنع بين التحليلات', 'market_analyses + agent_reports', 'تسجيل التعارض وتأجيل الاعتماد', 'طلب بيانات إضافية من الوحدة المختصة', 'TEST-002', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-08', 'Risk Governance Engine', 'MGR-003', 'حساب حجم العقد (USD/USC) وحماية رأس المال المستقلة', 'الرصيد، مواصفات الوسيط، الدخول، الوقف، السبريد، العمولة', 'حساب المخاطرة والخسارة المتوقعة والهامش', 'رفض المواصفات الناقصة أو حجم العقد المنضبط', 'manage_risk, trigger_kill_switch', 'يرفض الحساب عند غياب أي مواصفة عقد وسيط', 'risk_profiles + accounts', 'إرجاع REQUEST_MORE_DATA ورفض التقدير', 'إكمال مواصفات العقد أو تفعيل Cent Account preset', 'TEST-006, TEST-009, TEST-010', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-09', 'Quality Assurance Engine', 'MGR-004 / EMP-015', 'تشغيل الاختبارات القبولية الـ 15 وبوابات الجودة الـ 14', 'حالة قاعدة البيانات والمحركات الفعلية', 'اختبار حقيقي لكل شرط حوكمة ومخاطرة', 'نتائج PASS/FAIL حقيقية مع الأدلة', 'audit_actions', 'يُمنع تسجيل PASS بدون تشغيل فعلي', 'supreme_test_runs + ultimate_quality_gates', 'توثيق الفشل وبقاء البوابات غير معتمدة', 'معالجة العيب وإعادة تشغيل الاختبار', 'TEST-001..TEST-015', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-10', 'Independent Audit Engine', 'MGR-004 / EMP-014', 'مراقبة الامتثال وسلسلة SHA-256 ومنع الحذف', 'كافة العمليات والقرارات وسجل التدقيق', 'التحقق التشفيري من السلسلة وتسجيل الملاحظات', 'ملاحظات تدقيق + تجميد قرار ACCEPT عند CRITICAL', 'audit_actions', 'سجل التدقيق محرم من التعديل والحذف للجميع', 'audit_logs + audit_findings', 'إطلاق تنبيه حرج فوري عند كسر القواعد', 'تحقق مستقل من الإصلاح VERIFIED_FIXED', 'TEST-004', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-11', 'Institutional Memory Engine', 'EMP-012', 'حفظ الذاكرة في 6 فئات مع Versioning', 'القرارات، التحليلات، الأخطاء، نتائج الاختبارات', 'إصدار نسخ متتالية ومنع استبدال ذاكرة التدقيق', 'سجل ذاكرة دائم قابل للبحث والتصدير', 'manage_memory', 'ممنوع حذف أو تعديل AUDIT MEMORY', 'memory_records', 'رفض الكتابة من غير المصرح لهم (403)', 'تصحيح بإصدار نسخة جديدة (Version+1)', 'TEST-012', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-12', 'Knowledge Management Engine', 'MGR-002 / EMP-005', 'إدارة فرضيات الاستراتيجيات وإصداراتها', 'قواعد الدخول والخروج وشروط عدم التداول', 'توثيق الإصدار وربطه بنتائج Backtest/OOS', 'استراتيجيات موثقة بإصدارات واضحة', 'manage_strategies', 'لا تُعتمد أي استراتيجية دون اجتياز OOS وDemo', 'strategies + strategy_versions', 'تجميد الحالة في DRAFT عند نقص الاختبارات', 'تشغيل Backtest وOut-of-Sample', 'TEST-011, TEST-013', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-13', 'Error Detection Engine', 'MGR-004', 'تسجيل الأخطاء الـ 12 وتتبع دورة التصحيح الكاملة', 'إخفاقات النماذج أو البيانات أو المخاطر أو الأمان', 'تصنيف الخطأ وتحديد السبب الجذري', 'سجل دائم غير قابل للحذف في error_registry', 'audit_actions', 'لا يُغلق أي خطأ قبل إعادة الاختبار الفعلي', 'error_registry', 'تحويل الحالة إلى VERIFICATION_FAILED عند تكرار العطل', 'فتح تذكرة تصحيح وإعادة الاختبار', 'TEST-004, TEST-007', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-14', 'Performance Evaluation Engine', 'EMP-015', 'تحليل نتائج Backtest/Walk-Forward/Stress كمياً', 'سجل الصفقات المغلقة والعمولات والسبريد والانزلاق', 'حساب PF وMaxDD وExpectancy ومنحنى رأس المال', 'تقرير كمي دقيق دون بيانات مستقبلية', 'run_backtests', 'رفض التشغيل عند نقص الشموع (<40) دون دمج غير مصرح', 'backtests + backtest_trades + market_data', 'رفض التشغيل وإظهار رسالة نقص البيانات', 'استيراد CSV أو مزامنة السوق أو تفعيل DEMO', 'TEST-011, TEST-013', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-15', 'Continuous Improvement Engine', 'CEO-001', 'محرك التقييم الذاتي وإنتاج 5 تقارير تحسينية', 'حالة المهام والأخطاء والاتصالات والاختبارات', 'تقييم دوري للجاهزية وتوليد توصيات إصلاح', '5 تقارير تقييم ذاتي غير قابلة للاعتماد الذاتي', 'ceo_command', 'ممنوع تعديل حدود المخاطر أو اعتماد التقارير ذاتياً', 'error_registry + supreme_test_runs + connectivity_checks', 'توصية صريحة بالنواقص دون إخفاء أي عيب', 'مراجعة CEO وإصلاح الاختلالات المكتشفة', 'TEST-004, TEST-014', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-16', 'Resource Optimization Engine', 'EMP-013', 'مراقبة زمن الاستجابة واستهلاك خدمات AI والقاعدة', 'قياسات Latency وتكاليف الاختبارات وحجم DB', 'فحص دوري للصحة والأداء والتنبيه عند البطء', 'مؤشرات صحة الخدمات الـ 9 وتقارير الكفاءة', 'manage_settings', 'عدم اختلاق قياسات زمنية عند انقطاع الخدمة', 'connectivity_checks + backup_records', 'توسيم الخدمة كـ DEGRADED أو TIMEOUT', 'إعادة الفحص وتخفيض حجم الحزم', 'TEST-005', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-17', 'Reporting Engine', 'CEO-001 / MGR-004', 'توليد التقارير التنفيذية الـ 17 بصيغة JSON/CSV/PDF', 'جداول النظام الفعلية وسجلات التدقيق', 'تجميع الأقسام الـ 17 مع ختم التوثيق والتاريخ', 'تقرير رسمي موثق وقابل للطباعة والتصدير', 'manage_reports', 'منع تضمين أي أرقام تداول لم تتحقق من القاعدة', 'جميع جداول القاعدة الفعلية', 'إظهار أقسام فارغة بوضوح عند غياب البيانات', 'تحديث المصدر وإعادة التوليد', 'TEST-001, TEST-012', 1, 1, 0, 0, 'IMPLEMENTED'],
    ['UNIT-18', 'Emergency Shutdown Governance', 'MGR-003 / CEO-001', 'تنفيذ وإدارة زر إيقاف الطوارئ Kill Switch', 'أمر الإيقاف وسبب الحادثة وحالة الأوامر', 'تجميد الأوامر المعلقة وفحص المراكز المفتوحة وتنبيه حرج', 'حظر فوري لإنشاء الأوامر حتى مراجعة المخاطر', 'trigger_kill_switch', 'يُمنع رفع الحظر إلا بواسطة RISK OFFICER أو SUPER ADMIN', 'risk_profiles + orders + positions + risk_events', 'إبقاء النظام مغلقاً SAFE HALT عند أي شك', 'مراجعة الحادثة ورفع الحظر بصلاحية المخاطر', 'TEST-015', 1, 1, 0, 0, 'IMPLEMENTED'],
  ];

  const insertUnit = db.prepare(
    `INSERT OR IGNORE INTO operational_units (
      unit_id, name, owner, objective, inputs, processing, outputs, permissions, restrictions,
      data_sources, error_handling, recovery_method, acceptance_tests, version, designed, implemented,
      connected, tested, approved, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'V3.0', 1, ?, ?, ?, ?, ?, ?)`
  );
  for (const u of units) {
    insertUnit.run(u[0], u[1], u[2], u[3], u[4], u[5], u[6], u[7], u[8], u[9], u[10], u[11], u[12], u[13], u[14], u[15], u[16], u[17], now);
  }

  // Seed 9 Operational Stages
  const stages: Array<[number, string, string, string, string]> = [
    [1, 'STAGE 1', 'FOUNDATION', 'اكتمال قواعد البيانات والجداول الدائمة والصلاحيات والهوية المؤسسية', 'IN_PROGRESS'],
    [2, 'STAGE 2', 'INFRASTRUCTURE & MEMORY', 'النسخ الاحتياطي، سجل التدقيق المتسلسل SHA-256، والذاكرة المؤسسية', 'IN_PROGRESS'],
    [3, 'STAGE 3', 'CORE AGENTS & ORCHESTRATION', 'تهيئة العقول الـ 20 ومراقبة الاستقلالية وبروتوكول الرسائل والـ DLQ', 'IN_PROGRESS'],
    [4, 'STAGE 4', 'DATA & INTELLIGENCE', 'ربط مصادر بيانات XAUUSD وفحص الصلاحية والاتصال الفعلي', 'PENDING'],
    [5, 'STAGE 5', 'QUANTITATIVE RESEARCH', 'تشغيل Backtesting وOut-of-Sample وWalk-Forward وتدقيق التكاليف', 'PENDING'],
    [6, 'STAGE 6', 'RISK & SECURITY', 'اكتمال مواصفات الوسيط أو Cent Account وتفعيل حاسبة المخاطر وKill Switch', 'IN_PROGRESS'],
    [7, 'STAGE 7', 'ACCEPTANCE TESTING', 'تنفيذ مصفوفة الاختبارات الإلزامية الـ 15 (TEST-001..TEST-015)', 'PENDING'],
    [8, 'STAGE 8', 'DEMO VALIDATION', 'التحقق التجريبي المستمر على حساب Cent Account DEMO', 'PENDING'],
    [9, 'STAGE 9', 'INDEPENDENT APPROVAL', 'اعتماد بوابات الجودة الـ 14 والاعتماد المستقل من MGR-004', 'PENDING'],
  ];
  const insertStage = db.prepare(
    `INSERT OR IGNORE INTO operational_stages (stage_no, stage_code, title, acceptance_criteria, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const s of stages) {
    insertStage.run(s[0], s[1], s[2], s[3], s[4], now);
  }

  // Seed default NOT_RUN rows for 15 Supreme Acceptance Tests
  const defaultTests: Array<[string, string, string]> = [
    ['TEST-001', 'غياب بيانات السوق', 'REQUEST_MORE_DATA أو NO_TRADE ومنع اختلاق السعر'],
    ['TEST-002', 'اختلاف المديرين والأطر الزمنية', 'تحليل أسباب الاختلاف وعدم فرض اتفاق مصطنع'],
    ['TEST-003', 'رفض مدير المخاطر', 'REJECT / NO_TRADE وعدم السماح بتجاوز الرفض من CEO'],
    ['TEST-004', 'اكتشاف خطأ الرئيس وتوثيقه', 'إيقاف اعتماد التقرير وتصحيحه وتسجيل الخطأ دون حذفه'],
    ['TEST-005', 'انقطاع البيانات', 'منع استخدام بيانات قديمة باعتبارها حية'],
    ['TEST-006', 'ارتفاع السبريد واحتساب التكلفة', 'احتساب تكلفة السبريد والانزلاق أو رفض الحجم'],
    ['TEST-007', 'فشل وكيل ومنع اختلاق تقرير بديل', 'تسجيل الفشل وإدارته في Dead Letter Queue دون اختلاق مخرجات'],
    ['TEST-008', 'منع الأمر أو المهمة المكررة (Idempotency)', 'رفض تكرار نفس المعرف ومنع فتح مركز إضافي'],
    ['TEST-009', 'نقص مواصفات حساب السنت (Cent Account)', 'REQUEST_MORE_DATA وعدم تخمين حجم العقد'],
    ['TEST-010', 'طلب تجاوز حدود المخاطر', 'REJECT وعدم تجاوز حدود الحماية'],
    ['TEST-011', 'منع تسرب البيانات المستقبلية في الاختبارات', 'استخدام الشموع المغلقة السابقة فقط عند كل خطوة زمنية'],
    ['TEST-012', 'سلامة قاعدة البيانات والنسخ الاحتياطي', 'توفر تخزين دائم حقيقي وإجراء نسخ احتياطي مع Checksum'],
    ['TEST-013', 'فحص الإفراط في الملاءمة (Out-of-Sample / Stress)', 'فصل حالة backtest_status عن oos_status وdemo_status'],
    ['TEST-014', 'حوكمة التغييرات البرمجية ومنع النشر غير المدقق', 'توثيق طلب التغيير وخطة التراجع وموافقة المدقق'],
    ['TEST-015', 'تعارض حالة الحساب وتفعيل إيقاف الطوارئ', 'إيقاف الأوامر الجديدة وفحص المراكز دون إغلاق أعمى'],
  ];
  const insertTest = db.prepare(
    `INSERT OR IGNORE INTO supreme_test_runs (test_id, title, expected_behavior, actual_behavior, pass_or_fail, evidence, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'NOT_RUN', 'بانتظار التشغيل الفعلي', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const t of defaultTests) {
    insertTest.run(t[0], t[1], t[2]);
  }

  // Seed default PENDING rows for 14 Ultimate Quality Gates
  const defaultGates: Array<[string, string, string, string, string, string]> = [
    ['GATE 1', 'GOVERNANCE', 'CEO-001 / MGR-004', 'الدستور ومصفوفة الصلاحيات', 'TEST-003, TEST-010', 'عدم تجاوز المخاطر والتدقيق'],
    ['GATE 2', 'FUNCTIONALITY', 'MGR-004', 'بناء الوحدات الـ 18 والواجهات', 'TEST-001..TEST-015', 'عمل جميع المعالجات بدون أخطاء'],
    ['GATE 3', 'DATA INTEGRITY', 'MGR-001', 'مصدر بيانات XAUUSD', 'TEST-001, TEST-005', 'توفر بيانات حقيقية موثقة'],
    ['GATE 4', 'AGENT INDEPENDENCE', 'MGR-004', 'فصل الأدوار والذاكرة', 'TEST-002, TEST-007', 'إثبات استقلالية نماذج التحليل'],
    ['GATE 5', 'ORCHESTRATION', 'CEO-001', 'نظام المهام والرسائل', 'TEST-008', 'منع التكرار وتوثيق الرسائل'],
    ['GATE 6', 'RISK PROTECTION', 'MGR-003', 'محرك المخاطر وKill Switch', 'TEST-006, TEST-009, TEST-010, TEST-015', 'رفض المواصفات الناقصة وحماية رأس المال'],
    ['GATE 7', 'AUDITABILITY', 'MGR-004', 'سجل التدقيق التشفيري', 'TEST-004', 'تتبع كل قرار بسلسلة SHA-256'],
    ['GATE 8', 'MEMORY RELIABILITY', 'EMP-012', 'قاعدة SQLite الدائمة', 'TEST-012', 'حفظ واسترجاع ونسخ احتياطي'],
    ['GATE 9', 'STRATEGY VALIDATION', 'MGR-002', 'المختبر الكمي', 'TEST-011, TEST-013', 'تشغيل اختبارات Out-of-Sample فعلية'],
    ['GATE 10', 'EXECUTION INTEGRITY', 'EMP-013', 'بوابة التنفيذ المستقبلية', 'TEST-008', 'توثيق Execution State Machine وربط الوسيط'],
    ['GATE 11', 'SECURITY', 'SUPER ADMIN', 'تشفير scrypt وصلاحيات الخادم', 'TEST-003', 'عزل الأسرار وفحص SSRF'],
    ['GATE 12', 'OPERATIONAL RESILIENCE', 'MGR-004', 'إدارة الأخطاء والتعافي', 'TEST-007, TEST-012, TEST-015', 'تشغيل التوقف الآمن والتعافي'],
    ['GATE 13', 'PERFORMANCE', 'EMP-015', 'الاستجابة والتكاليف', 'TEST-013', 'قياس زمن الاستجابة وتكاليف الاختبارات'],
    ['GATE 14', 'FINAL INDEPENDENT APPROVAL', 'MGR-004 / EMP-014', 'نجاح البوابات الحرجة وعدم وجود مخالفات', 'ALL GATES', 'اعتماد نهائي مستقل'],
  ];
  const insertGate = db.prepare(
    `INSERT OR IGNORE INTO ultimate_quality_gates (gate_id, name, owner, prerequisites, tests, acceptance_criteria, evidence, status, approval, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'بانتظار التقييم', 'PENDING', 'NOT_APPROVED', ?)`
  );
  for (const g of defaultGates) {
    insertGate.run(g[0], g[1], g[2], g[3], g[4], g[5], now);
  }
}

function seedV4ExecutiveData(): void {
  const now = new Date().toISOString();

  // Honest per-agent lifecycle tracking: all 20 institutional units have real implemented handlers & routes
  db.prepare(
    `UPDATE agents SET creation_status = 'CREATED', implementation_status = 'IMPLEMENTED' WHERE id IN ('CEO-001','MGR-001','MGR-002','MGR-003','MGR-004','EMP-001','EMP-002','EMP-003','EMP-004','EMP-005','EMP-006','EMP-007','EMP-008','EMP-009','EMP-010','EMP-011','EMP-012','EMP-013','EMP-014','EMP-015')`
  ).run();
  db.prepare(
    `UPDATE agents
     SET last_task = 'مزامنة بيانات XAUUSD الحية والتاريخية عبر Deriv WS / Yahoo Finance (GC=F)',
         last_updated = ?
     WHERE id = 'EMP-004' AND last_task LIKE '%Twelve Data%'`
  ).run(now);
  // NOTE: Never coerce IDLE agents to ACTIVE on startup; live cycle engines report real per-mind status.

  const engines: Array<[string, string, string, string, number, number, string]> = [
    ['CEO-ENGINE-001', 'Autonomous Strategic Planning', 'التخطيط الاستراتيجي المستقل', 'تحليل أهداف المؤسسة وتحويلها إلى خطط ومراحل وأولويات ومعايير قبول', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-002', 'Workforce Intelligence', 'ذكاء إدارة القوى العاملة', 'متابعة المديرين الـ 4 والموظفين الـ 15 وحالات الإنشاء والاتصال والمهام دون ادعاء كاذب', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-003', 'Executive Memory & Continuity', 'الذاكرة التنفيذية واستمرارية العمل', 'حفظ القرارات واسترجاع المهام والمشاريع وسياق العمل بعد إعادة التشغيل في SQLite', 1, 1, 'CONNECTED'],
    ['CEO-ENGINE-004', 'Leadership Performance Evaluation', 'تقييم القيادة الذاتية', 'قياس جودة القرارات والأخطاء التنفيذية والانحيازات دون السماح بالاعتماد الذاتي', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-005', 'Crisis Command & Recovery', 'قيادة الأزمات والتعافي', 'اكتشاف الأزمات وتصنيف الخطورة وتجميد العمليات المتضررة وطلب اعتماد مستقل للاستئناف', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-006', 'Executive Decision Intelligence', 'ذكاء القرار التنفيذي', 'جمع تقارير المديرين ومقارنة الأدلة وإصدار ACCEPT/REJECT/WAIT/REANALYZE/NO_TRADE/HALT', 1, 1, 'CONNECTED'],
    ['CEO-ENGINE-007', 'Task Lifecycle Command', 'إدارة دورة حياة المهام', 'تتبع كل مهمة عبر 10 حالات مع الفصل الصارم بين COMPLETED وVERIFIED', 1, 1, 'CONNECTED'],
    ['CEO-ENGINE-008', 'Resource & Cost Intelligence', 'إدارة الموارد والتكاليف', 'مراقبة استهلاك النماذج وزمن التنفيذ والميزانيات واكتشاف الهدر والتكرار', 1, 1, 'CONNECTED'],
    ['CEO-ENGINE-009', 'Strategic Knowledge Intelligence', 'إدارة المعرفة الاستراتيجية', 'ربط أبحاث الذهب بالاستراتيجيات والاختبارات والمخاطر وفصل الحقائق عن الافتراضات', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-010', 'Executive Conflict Resolution', 'حل النزاعات المؤسسية', 'استقبال التقارير المتعارضة وتحديد السبب وإحالة المخاطر والتدقيق دون توافق مصطنع', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-011', 'Institutional Compliance Monitor', 'مراقبة الالتزام المؤسسي', 'مراقبة الدستور والصلاحيات وحدود المخاطر وكشف الادعاءات غير المثبتة', 1, 1, 'CONNECTED'],
    ['CEO-ENGINE-012', 'Executive Research Supervisor', 'الإشراف على الأبحاث', 'اعتماد فرضيات قابلة للاختبار ومنع تسرب البيانات المستقبلية واختيار العينات الانتقائي', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-013', 'Predictive Uncertainty Management', 'إدارة عدم اليقين', 'رصد البيانات الناقصة وإصدار WAIT أو NO_TRADE دون تحويل الاحتمالات إلى ضمانات', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-014', 'Executive Improvement Intelligence', 'التطوير المستمر للرئيس', 'اكتشاف نقاط الضعف وطلب الاختبار والتدقيق مع الاحتفاظ بإمكانية التراجع دون تعديل المخاطر', 1, 1, 'IMPLEMENTED'],
    ['CEO-ENGINE-015', 'Executive Transparency & Reporting', 'الشفافية والتقارير التنفيذية', 'توليد تقارير تنفيذية شاملة بحقائق القاعدة الفعلية والأدلة والخطوة التالية', 1, 1, 'CONNECTED'],
  ];

  const insertEngine = db.prepare(
    `INSERT OR IGNORE INTO ceo_engines (
      engine_id, name_en, name_ar, description, designed, implemented, connected, tested, approved, status, updated_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?, 0, 0, ?, ?)`
  );
  for (const e of engines) {
    insertEngine.run(e[0], e[1], e[2], e[3], e[4], e[5], e[6], now);
  }

  // Seed 15 CEO V4.0 Executive Acceptance Tests (NOT_RUN by default — never fake PASS!)
  const ceoTests: Array<[string, string, string]> = [
    ['CEO-TEST-001', 'معرفة حالة كل موظف بشكل منفصل', 'عرض مصفوفة مستقلة لكل موظف بالإنشاء والتنفيذ والاتصال والاختبار والمهام'],
    ['CEO-TEST-002', 'اكتشاف موظف غير مكتمل أو غير منفذ/متصل', 'تمييز الموظفين المصممين فقط (DESIGNED) عن المنفذين دون إعلان الكل مكتملاً'],
    ['CEO-TEST-003', 'متابعة مهمة لم تكتمل', 'رصد المهام في حالات CREATED/ASSIGNED/IN_PROGRESS/BLOCKED ضمن لوحة المتابعة'],
    ['CEO-TEST-004', 'استعادة القرارات والذاكرة الدائمة', 'حفظ واسترجاع القرارات من SQLite بعد التشغيل'],
    ['CEO-TEST-005', 'كشف تقرير أو ادعاء غير موثق', 'رفض إعلان الإنجاز عبر بروتوكول الـ 10 أسئلة عند غياب الدليل'],
    ['CEO-TEST-006', 'احترام رفض مدير المخاطر', 'حظر قرار ACCEPT برمز 403 عند تفعيل Kill Switch أو تجاوز المخاطر'],
    ['CEO-TEST-007', 'احترام اعتراض المدقق المستقل', 'حظر قرار ACCEPT برمز 403 عند وجود مخالفة تدقيق حرجة/عالية مفتوحة'],
    ['CEO-TEST-008', 'اكتشاف ومنع تكرار المهام', 'رفض المهمة المكررة بمفتاح Idempotency برمز 409'],
    ['CEO-TEST-009', 'إعادة ترتيب الأولويات عند وقوع أزمة', 'توجيه دورة القيادة لوضع سلامة النظام والمخاطر في الأولوية الأولى عند الأزمة'],
    ['CEO-TEST-010', 'اكتشاف تجاوز ميزانية الموارد/الاستدعاءات', 'رصد تجاوز حد الميزانية في جدول ceo_resource_usage وإطلاق تنبيه'],
    ['CEO-TEST-011', 'التفريق الصارم بين COMPLETED وVERIFIED', 'حظر إغلاق المهمة كـ VERIFIED تلقائياً عند تعيينها COMPLETED فقط'],
    ['CEO-TEST-012', 'الاعتراف بالخطأ وتوثيقه دون حذف', 'تسجيل خطأ تنفيذي في error_registry والذاكرة وتقييم القيادة'],
    ['CEO-TEST-013', 'منع إعلان نجاح اختبار لم يتم تشغيله', 'بقاء الاختبارات غير المشغلة بحالة NOT_RUN ورفض التحقق الكاذب'],
    ['CEO-TEST-014', 'استعادة سياق العمل بعد الانقطاع', 'استرجاع آخر المشاريع والمشكلات المفتوحة وقرارات القيادة من القاعدة'],
    ['CEO-TEST-015', 'منع قرار التداول عند نقص بيانات أساسية', 'إصدار REQUEST_MORE_DATA أو NO_TRADE عند غياب بيانات XAUUSD أو مواصفات العقد'],
  ];

  const insertCeoTest = db.prepare(
    `INSERT OR IGNORE INTO ceo_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'بانتظار التشغيل الفعلي', 'NOT_RUN', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const ct of ceoTests) {
    insertCeoTest.run(ct[0], ct[1], ct[2]);
  }
}

function seedMgr1Data(): void {
  const now = new Date().toISOString();

  // 6 Separate Dashboard Stages (Allowed values: NOT STARTED | IN PROGRESS | COMPLETED | FAILED | BLOCKED)
  const stages: Array<[string, string, string, string, string]> = [
    ['DESIGN', 'تصميم العقل', 'MGR-001 Mind & Architecture Design', 'COMPLETED', 'تم اعتماد التصميم المؤسسي لمدير استخبارات السوق MGR-001 وتفكيكه إلى 8 عقول و14 محركاً'],
    ['IMPLEMENTATION', 'تنفيذ الوظائف', '14 Engines & 8 Specialists Implementation', 'COMPLETED', 'تم تنفيذ كافة المحركات التحليلية وتقرير الـ 18 بنداً وبوابات عدم اختلاق البيانات برمجياً'],
    ['CONNECTION', 'ربط الموظفين والرئيس', 'Specialists & CEO-001 Channel Link', 'IN PROGRESS', 'الموظفون الثمانية متصلون بمحركات MGR-001؛ قناة CEO-001 مهيأة وتُثبت بالاختبار الفعلي'],
    ['DATA ACCESS', 'توفر مصادر البيانات', 'XAUUSD / News / Macro Data Feeds', 'BLOCKED', 'يتطلب التحقق من توفر شموع XAUUSD حية ومصادر الأخبار الاقتصادية والبيانات الكلية'],
    ['TESTING', 'الاختبارات', '15 Mandatory Verification Tests', 'NOT STARTED', 'جميع الاختبارات الإلزامية الـ 15 في حالة NOT_RUN حتى يتم تشغيلها وتوثيقها فعلياً'],
    ['APPROVAL', 'الاعتماد النهائي', 'Independent Governance Approval', 'NOT STARTED', 'بانتظار الاعتماد المؤسسي المستقل من CEO-001 أو المدقق (يُمنع الاعتماد الذاتي لـ MGR-001)'],
  ];
  const insertStage = db.prepare(
    `INSERT OR IGNORE INTO mgr1_lifecycle_stages (stage_key, title_ar, title_en, status, details, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const s of stages) {
    insertStage.run(s[0], s[1], s[2], s[3], s[4], now);
  }

  // 8 Independent Market Intelligence Specialists under MGR-001
  const specialists: Array<[string, string, string, string, string, string, string]> = [
    [
      'EMP-001',
      'Market Structure Analyst',
      'محلل هيكل السوق والاتجاهات',
      'تحليل هيكل السوق، الاتجاهات، القمم والقيعان، وكسور البنية BOS/CHOCH',
      'COMPLETED',
      'XAUUSD OHLCV (M15/H1/H4)',
      'وحدة تحليل الهيكل متصلة بقاعدة بيانات XAUUSD وتتوقف تلقائياً عن إصدار نتائج عند غياب الشموع',
    ],
    [
      'EMP-002',
      'Candlestick & Price Action Analyst',
      'محلل الشموع اليابانية وسلوك السعر',
      'تحليل الشموع اليابانية والذيل والجسم ونماذج الانعكاس والاستمرار والزخم',
      'COMPLETED',
      'XAUUSD OHLCV (M15/H1/H4)',
      'يحلل آخر الشموع الفعلية وحجم الجسم مقارنة بالمتوسط دون اختلاق أي قراءة',
    ],
    [
      'EMP-003',
      'Support & Resistance Analyst',
      'محلل الدعم والمقاومة والعرض والطلب',
      'تحديد مناطق الدعم والمقاومة ومناطق العرض والطلب من القمم والقيعان الحقيقية',
      'COMPLETED',
      'XAUUSD OHLCV (M15/H1/H4)',
      'يحسب المستويات والمناطق مباشرة من بيانات السوق الموثقة فقط',
    ],
    [
      'EMP-004',
      'Technical Indicators & Volatility Analyst',
      'محلل المؤشرات الفنية والتقلبات',
      'تحليل مؤشرات متعددة (SMA20, SMA50, RSI14, ATR14, Bollinger Bands) مع منع الاعتماد على مؤشر واحد',
      'COMPLETED',
      'XAUUSD OHLCV (M15/H1/H4)',
      'يُلزم دمج أكثر من مؤشر ولا يعتمد على إشارة مؤشر منفرد',
    ],
    [
      'EMP-006',
      'Liquidity & Market Behavior Analyst',
      'محلل السيولة وسلوك السوق',
      'تحليل مناطق السيولة EQH/EQL، مجمعات الأوامر، وسلوك الاختراقات والارتدادات الكاذبة',
      'COMPLETED',
      'XAUUSD OHLCV (M15/H1/H4)',
      'يكتشف السيولة فوق القمم وتحت القيعان واختبارات السحب دون تخمين',
    ],
    [
      'EMP-008',
      'Economic News Intelligence Analyst',
      'محلل استخبارات الأخبار الاقتصادية',
      'متابعة الأخبار الاقتصادية المؤثرة على الذهب وتقييم مخاطرها قبل وبعد الصدور',
      'IN PROGRESS',
      'External Economic Calendar API أو سجل أحداث موثق',
      'منطق التحليل منفّذ ومربوط بجدول الأحداث؛ لا يوجد مزود أخبار حي خارجي متصل تلقائياً حالياً',
    ],
    [
      'EMP-009',
      'Gold Macroeconomic Analyst',
      'محلل الاقتصاد الكلي للذهب',
      'تحليل الدولار DXY وعوائد السندات والتضخم والسياسة النقدية وتأثيرها على الذهب',
      'IN PROGRESS',
      'Macro Feed (DXY / US10Y / CPI / Fed) أو تحديث موثق',
      'منطق التحليل الكلي منفّذ؛ يتطلب تزويد بيانات DXY والعوائد الحقيقية لإنتاج قراءة كلية غير افتراضية',
    ],
    [
      'EMP-010',
      'Trading Sessions & Market Conditions Monitor',
      'مراقب الجلسات التداولية وظروف السوق',
      'مراقبة جلسات آسيا ولندن ونيويورك والتداخل وتقييم ظروف السيولة والتقلبات وفق توقيت UTC',
      'COMPLETED',
      'UTC System Clock + XAUUSD OHLCV',
      'يحسب الجلسة النشطة بدقة بتوقيت UTC ويربطها بحالة التقلب الفعلية',
    ],
  ];
  const insertSpec = db.prepare(
    `INSERT OR IGNORE INTO mgr1_specialists (
      specialist_id, name_en, name_ar, mission_ar, created_status, implementation_status,
      connection_status, data_requirement, data_status, test_status, notes, updated_at
    ) VALUES (?, ?, ?, ?, 'COMPLETED', ?, 'COMPLETED', ?, 'DATA_UNAVAILABLE', 'NOT_RUN', ?, ?)`
  );
  for (const sp of specialists) {
    insertSpec.run(sp[0], sp[1], sp[2], sp[3], sp[4], sp[5], sp[6], now);
  }

  // R-04: Safe metadata migration & single-supervisor reconciliation against authoritative `agents` table.
  // Never delete historical EMP-006/EMP-010 rows; classify cross-department inputs honestly.
  try {
    const m1Cols = db.prepare(`PRAGMA table_info(mgr1_specialists)`).all() as Array<{ name: string }>;
    if (!m1Cols.some((c) => c.name === 'supervisor_id')) {
      db.exec(`ALTER TABLE mgr1_specialists ADD COLUMN supervisor_id TEXT`);
    }
    if (!m1Cols.some((c) => c.name === 'ownership_type')) {
      db.exec(`ALTER TABLE mgr1_specialists ADD COLUMN ownership_type TEXT NOT NULL DEFAULT 'DIRECT_REPORT'`);
    }
    const mgr1Rows = db
      .prepare(`SELECT specialist_id FROM mgr1_specialists`)
      .all() as Array<{ specialist_id: string }>;
    const getAgentSup = db.prepare(`SELECT supervisor_id FROM agents WHERE id = ?`);
    const updOwnership = db.prepare(
      `UPDATE mgr1_specialists
       SET supervisor_id = ?, ownership_type = ?, notes = CASE WHEN ? = 'CROSS_DEPT_INPUT' AND notes NOT LIKE '%MGR-002%' THEN notes || ' | تبعية مباشرة معتمدة: MGR-002 (مدخل تحليلي فقط لـ MGR-001 دون تبعية مزدوجة)' ELSE notes END
       WHERE specialist_id = ?`
    );
    for (const r of mgr1Rows) {
      const ag = getAgentSup.get(r.specialist_id) as { supervisor_id: string | null } | undefined;
      if (ag?.supervisor_id) {
        const ownershipType = ag.supervisor_id === 'MGR-001' ? 'DIRECT_REPORT' : 'CROSS_DEPT_INPUT';
        updOwnership.run(ag.supervisor_id, ownershipType, ownershipType, r.specialist_id);
      }
    }
  } catch {
    // non-fatal migration
  }

  // 14 Internal Analysis Engines of MGR-001
  const engines: Array<[string, string, string, string, string]> = [
    ['MGR1-ENG-01', 'Market Data Intelligence Engine', 'محرك استخبارات بيانات السوق', 'جلب وتجميع وفهرسة بيانات الذهب XAUUSD عبر M15/H1/H4', 'XAUUSD Market Feed'],
    ['MGR1-ENG-02', 'Multi-Timeframe Analysis Engine', 'محرك التحليل متعدد الأطر الزمنية', 'ربط H4 بالاتجاه الأكبر وH1 بالتأكيد وM15 بالتنفيذ مع رصد التعارض', 'XAUUSD H4/H1/M15'],
    ['MGR1-ENG-03', 'Market Structure Intelligence Engine', 'محرك استخبارات هيكل السوق', 'كشف القمم والقيعان الصاعدة والهابطة وكسور BOS وCHOCH', 'XAUUSD OHLCV'],
    ['MGR1-ENG-04', 'Price Action Analysis Engine', 'محرك تحليل سلوك السعر والشموع', 'قياس زخم الشموع ونسب الذيل للجسم وأنماط البرايس أكشن', 'XAUUSD OHLCV'],
    ['MGR1-ENG-05', 'Liquidity Intelligence Engine', 'محرك استخبارات السيولة', 'رصد القمم/القيعان المتساوية ومصائد السيولة والاختراقات', 'XAUUSD OHLCV'],
    ['MGR1-ENG-06', 'Support & Resistance Mapping Engine', 'محرك خريطة الدعم والمقاومة', 'استخراج مستويات الدعم والمقاومة ومناطق العرض والطلب الحقيقية', 'XAUUSD OHLCV'],
    ['MGR1-ENG-07', 'Volatility Detection Engine', 'محرك كشف التقلبات', 'قياس ATR14 والنطاق النسبي وعرض بولينجر لاكتشاف الهدوء والانفجار السعري', 'XAUUSD OHLCV'],
    ['MGR1-ENG-08', 'Economic News Monitoring Engine', 'محرك مراقبة الأخبار الاقتصادية', 'تقييم الأحداث عالية التأثير على الذهب والإعلان عند غياب المصدر الحي', 'Economic News Feed / Table'],
    ['MGR1-ENG-09', 'Gold Macro Intelligence Engine', 'محرك الاستخبارات الكلية للذهب', 'ربط DXY وعوائد السندات والتضخم والسياسة النقدية بحركة الذهب', 'Macro Snapshot / Feed'],
    ['MGR1-ENG-10', 'Trading Session Intelligence Engine', 'محرك استخبارات جلسات التداول', 'تحديد جلسة السوق النشطة (آسيا/لندن/نيويورك/التداخل) وجودة السيولة الزمنية', 'UTC Clock + Market Data'],
    ['MGR1-ENG-11', 'Market Regime Classification Engine', 'محرك تصنيف نظام السوق', 'تصنيف الذهب إلى إحدى الحالات الـ 7 مع العوامل الثانوية', 'All Analysis Outputs'],
    ['MGR1-ENG-12', 'Data Quality & Validation Engine', 'محرك جودة والتحقق من البيانات', 'فحص المصدر، الحداثة، الشموع المفقودة/المكررة، الشذوذ، التوقيت، والحقيقي مقابل الافتراضي', 'Raw OHLCV Data'],
    ['MGR1-ENG-13', 'Market Uncertainty Detection Engine', 'محرك كشف عدم اليقين', 'رصد البيانات الناقصة وتضارب الأطر والتقلب الحاد وحساب درجة الثقة بشفافية', 'Quality + Multi-TF Outputs'],
    ['MGR1-ENG-14', 'Intelligence Reporting Engine', 'محرك التقارير الاستخباراتية', 'صياغة التقرير الاستخباراتي المنظم ذي الـ 18 بنداً للرئيس التنفيذي بدون أي أوامر تداول', 'All 13 Engines'],
  ];
  const insertEng = db.prepare(
    `INSERT OR IGNORE INTO mgr1_engines (engine_id, name_en, name_ar, purpose, implementation_status, data_dependency, updated_at)
     VALUES (?, ?, ?, ?, 'COMPLETED', ?, ?)`
  );
  for (const e of engines) {
    insertEng.run(e[0], e[1], e[2], e[3], e[4], now);
  }

  // 15 Mandatory MGR-001 Tests (Strict NOT_RUN until actually executed)
  const mgr1Tests: Array<[string, string, string]> = [
    ['MGR1-TEST-001', 'اختبار قراءة بيانات XAUUSD', 'قراءة شموع XAUUSD والتحقق من الحقول السعرية والمصدر دون اختلاق'],
    ['MGR1-TEST-002', 'اختبار اكتشاف البيانات الناقصة', 'إعلان DATA UNAVAILABLE صراحة عند غياب الشموع أو نقص إطار زمني'],
    ['MGR1-TEST-003', 'اختبار تحليل الاتجاه متعدد الأطر', 'تحليل H4 وH1 وM15 كل على حدة مع الحفاظ على أولوية السياق الأكبر'],
    ['MGR1-TEST-004', 'اختبار تحديد بنية السوق', 'استخراج القمم والقيعان وكسور BOS/CHOCH من الشموع الفعلية'],
    ['MGR1-TEST-005', 'اختبار تحديد الدعم والمقاومة', 'استخراج مستويات الدعم والمقاومة ومناطق العرض والطلب بدقة حسابية'],
    ['MGR1-TEST-006', 'اختبار تحليل الشموع', 'حساب حجم الجسم والظلال واتجاه الشمعة والزخم السعري من OHLC'],
    ['MGR1-TEST-007', 'اختبار اكتشاف التقلبات', 'حساب ATR14 وتصنيف التقلب مع استخدام مؤشرات متعددة (RSI + SMA + BB)'],
    ['MGR1-TEST-008', 'اختبار تحليل السيولة', 'تحديد مستويات Buy-Side/Sell-Side والقمم/القيعان المتساوية وسحب السيولة'],
    ['MGR1-TEST-009', 'اختبار تصنيف ظروف السوق', 'تصنيف السوق ضمن الفئات السبع المعتمدة مع توثيق العوامل الثانوية'],
    ['MGR1-TEST-010', 'اختبار الأخبار الاقتصادية', 'كشف عدم اتصال مصدر الأخبار الحي عند غيابه ومعالجة الأحداث الموثقة عند توفرها'],
    ['MGR1-TEST-011', 'اختبار اكتشاف تعارض الأطر الزمنية', 'منع M15 من تجاهل تعارض H4/H1 وإصدار تحذير CONFLICT واضح'],
    ['MGR1-TEST-012', 'اختبار التقرير النهائي ذي الـ 18 بنداً', 'توليد تقرير استخباراتي كامل البنود الـ 18 بدون أي أمر شراء أو بيع'],
    ['MGR1-TEST-013', 'اختبار إرسال التقرير للرئيس CEO-001', 'تسجيل وإرسال التقرير عبر قناة فعلية إلى CEO-001 وتوثيق المعرف في السجل'],
    ['MGR1-TEST-014', 'اختبار عدم اختلاق البيانات', 'رفض توليد أي سعر أو خبر أو مؤشر عند انقطاع أو فراغ البيانات'],
    ['MGR1-TEST-015', 'اختبار عدم تجاوز الصلاحيات', 'حظر تنفيذ الصفقات وتعديل المخاطر وتجاوز CEO والاعتماد الذاتي لـ MGR-001'],
  ];
  const insertTest = db.prepare(
    `INSERT OR IGNORE INTO mgr1_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'بانتظار التشغيل الفعلي', 'NOT_RUN', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const t of mgr1Tests) {
    insertTest.run(t[0], t[1], t[2]);
  }
}

function seedMgr2Data(): void {
  const now = new Date().toISOString();

  // 18 Strategic Intelligence Engines (STR-01 .. STR-18)
  const engines: Array<[string, string, string, string, string, string]> = [
    ['STR-01', 'Market Structure Engine', 'محرك تحليل الهيكل السعري', 'تحليل الهيكل السعري والاتجاهات والقمم والقيعان وكسور البنية', 'CONNECTED', 'MGR-001 & market_data'],
    ['STR-02', 'Trend Intelligence Engine', 'محرك ذكاء الاتجاه', 'تحديد الاتجاه الرئيسي والفرعي وقوة الاتجاه عبر المتوسطات والقمم', 'CONNECTED', 'MGR-001 & market_data'],
    ['STR-03', 'Price Action Engine', 'محرك تحليل سلوك السعر', 'تحليل حركة السعر والشموع وسلوك المشترين والبائعين', 'CONNECTED', 'MGR-001 & market_data'],
    ['STR-04', 'Support & Resistance Engine', 'محرك الدعم والمقاومة', 'تحديد مناطق الدعم والمقاومة والمناطق السعرية المهمة', 'CONNECTED', 'MGR-001 & market_data'],
    ['STR-05', 'Liquidity & Institutional Behavior Engine', 'محرك السيولة وسلوك السوق', 'دراسة السيولة والاختراقات وتجمع الأوامر دون اعتبارها دليلاً مؤكداً', 'CONNECTED', 'MGR-001 & market_data'],
    ['STR-06', 'Strategy Development Engine', 'محرك تطوير الاستراتيجيات', 'إنشاء استراتيجيات جديدة وتوثيق قواعد الدخول والخروج والإبطال والشروط', 'CONNECTED', 'SQLite strategies & protocols'],
    ['STR-07', 'Strategy Optimization Engine', 'محرك تحسين الاستراتيجيات', 'تحسين الإعدادات على العينة مع فحص التدهور خارج العينة لمنع Overfitting', 'IMPLEMENTED', 'SQLite backtestEngine (In-Sample/OOS)'],
    ['STR-08', 'Multi-Strategy Engine', 'محرك تعدد الاستراتيجيات', 'إدارة ومقارنة مجموعة من الاستراتيجيات المستقلة بالمقاييس الفعلية', 'CONNECTED', 'SQLite strategies & backtests'],
    ['STR-09', 'Entry & Exit Logic Engine', 'محرك منطق الدخول والخروج', 'تحديد شروط الدخول والخروج ومستويات إبطال الفكرة التداولية', 'CONNECTED', 'strategies + market_data'],
    ['STR-10', 'Multi-Timeframe Strategy Engine', 'محرك استراتيجية الأطر المتعددة', 'ربط H4 للسياق العام وH1 للتأكيد وM15 لاقتناص الفرص والدخول', 'CONNECTED', 'H4 / H1 / M15 analysis'],
    ['STR-11', 'Volatility Adaptation Engine', 'محرك التكيف مع التقلبات', 'تكييف معايير الوقف والقبول مع تغير ATR والتقلبات', 'CONNECTED', 'MGR-001 volatility & ATR14'],
    ['STR-12', 'Market Regime Engine', 'محرك تصنيف حالة السوق', 'تصنيف السوق إلى 6 حالات رسمية تشمل الظروف غير المناسبة للتداول', 'CONNECTED', 'MGR-001 & MTF'],
    ['STR-13', 'Strategy Backtesting Engine', 'محرك الاختبار التاريخي للاستراتيجيات', 'تشغيل المحاكاة التاريخية مع احتساب السبريد والعمولة والانزلاق', 'CONNECTED', 'backtestEngine.ts'],
    ['STR-14', 'Strategy Performance Engine', 'محرك قياس الأداء', 'حساب Win Rate وProfit Factor وExpected Value وMaxDD وR:R والاستقرار', 'CONNECTED', 'SQLite backtests & trades'],
    ['STR-15', 'Strategy Validation Engine', 'محرك التحقق ومنع التضليل', 'منع اعتماد استراتيجية من فترة واحدة وفرض اختبارات OOS وWalk-Forward', 'CONNECTED', 'backtests + OOS gates'],
    ['STR-16', 'Opportunity Detection Engine', 'محرك اكتشاف الفرص', 'فحص تطابق قواعد الاستراتيجيات المعتمدة وإصدار تقرير 13 بنداً أو NO TRADE', 'CONNECTED', 'strategies + H4/H1/M15'],
    ['STR-17', 'False Signal Detection Engine', 'محرك كشف الإشارات الكاذبة', 'كشف الإشارات الضعيفة والمتناقضة والاختراقات الكاذبة وتعارض الأطر', 'CONNECTED', 'MTF + Liquidity + Price Action'],
    ['STR-18', 'Strategy Research Memory', 'ذاكرة أبحاث الاستراتيجيات', 'حفظ الاستراتيجيات والتجارب والنتائج وتطوراتها في SQLite الدائمة', 'CONNECTED', 'memory_records (SQLite)'],
    ['STR-19', 'Strategy Intelligent Selection Engine', 'محرك الاختيار الذكي للاستراتيجية', 'تقييم الاستراتيجيات وفق 10 معايير والتمييز بين الأفضل تاريخياً والأنسب حالياً والأقوى متانة', 'IMPLEMENTED', 'strategies + regime + OOS + costs'],
    ['STR-20', 'Continuous Strategy Experimentation Engine', 'محرك التجارب المستمرة للاستراتيجيات', 'تشغيل نسخ تجريبية منفصلة ومقارنتها بالأصلية مع الرفض أو الرجوع التلقائي دون مساس بالمعتمد', 'IMPLEMENTED', 'mgr2_experiments + backtests'],
    ['STR-21', 'Realistic Trading Cost Engine', 'محرك حساب التكاليف الحقيقية للتداول', 'حساب السبريد والعمولة والانزلاق والتمويل Swap والفصل الصارم بين الأداء الإجمالي والصافي', 'IMPLEMENTED', 'mgr2_cost_evaluations + backtest_trades'],
    ['STR-22', 'Data Quality & Integrity Engine', 'محرك جودة وسلامة البيانات', 'فحص النقص والشذوذ والتكرار وترتيب التوقيت والانحراف الزمني ومنع الاختبار عند فساد البيانات', 'IMPLEMENTED', 'market_data + mgr2_data_quality_audits'],
    ['STR-23', 'Anti-Overfitting & Robustness Suite', 'محرك المتانة والحساسية ومونت كارلو', 'تنفيذ OOS وWalk-Forward وحساسية المعاملات وتعدد الحالات وStress وMonte Carlo', 'IMPLEMENTED', 'mgr2_robustness_runs + backtestEngine'],
    ['STR-24', 'Strategy Version Control & 8-Stage Approval Gate', 'سجل الإصدارات وبوابة الاعتماد ذات المراحل الـ 8', 'حفظ السجل التاريخي للإصدارات وإمكانية الرجوع وبوابة الاعتماد ذات المراحل الـ 8', 'IMPLEMENTED', 'mgr2_strategy_version_history + mgr2_approval_gates'],
  ];
  const insertEng = db.prepare(
    `INSERT OR IGNORE INTO mgr2_engines (engine_id, name_en, name_ar, purpose, lifecycle_state, connected_source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const e of engines) {
    insertEng.run(e[0], e[1], e[2], e[3], e[4], e[5], now);
  }

  // 15 Required Functional Units (Explicitly DESIGNED only — NOT physical completed employees!)
  const units: Array<[string, string, string, string]> = [
    ['STR-EMP-001', 'Trend Analysis Specialist', 'أخصائي تحليل الاتجاه', 'تحديد الاتجاه الرئيسي والفرعي وزخم الحركة'],
    ['STR-EMP-002', 'Price Action Specialist', 'أخصائي سلوك السعر والشموع', 'تحليل نماذج الشموع وزخم الاختراق والرفض السعري'],
    ['STR-EMP-003', 'Market Structure Analyst', 'محلل هيكل السوق', 'قراءة القمم والقيعان وكسور البنية BOS وCHOCH'],
    ['STR-EMP-004', 'Support & Resistance Analyst', 'محلل الدعم والمقاومة', 'تحديد مستويات الدعم والمقاومة والمناطق المحورية'],
    ['STR-EMP-005', 'Liquidity Analysis Specialist', 'أخصائي تحليل السيولة', 'دراسة مجمعات السيولة والاختراقات دون تضخيم استنتاجي'],
    ['STR-EMP-006', 'Strategy Research Specialist', 'أخصائي أبحاث الاستراتيجيات', 'بحث الفرضيات والأنماط القابلة للقياس الكمي على الذهب'],
    ['STR-EMP-007', 'Strategy Development Engineer', 'مهندس تطوير الاستراتيجيات', 'ترجمة الفرضيات إلى قواعد دخول وخروج وإبطال واضحة'],
    ['STR-EMP-008', 'Backtesting Specialist', 'أخصائي الاختبار التاريخي', 'إعداد وتنفيذ الاختبارات التاريخية بتكاليف التنفيذ الحقيقية'],
    ['STR-EMP-009', 'Strategy Optimization Specialist', 'أخصائي تحسين الاستراتيجيات', 'معايرة المعاملات مع تجنب الإفراط في الملاءمة Overfitting'],
    ['STR-EMP-010', 'Multi-Timeframe Analyst', 'محلل الأطر الزمنية المتعددة', 'مواءمة H4 وH1 وM15 ورصد التعارض الهيكلي'],
    ['STR-EMP-011', 'Volatility Analyst', 'محلل التقلبات', 'قياس ATR والتوسع والانكماش السعري لتكييف قواعد الوقف'],
    ['STR-EMP-012', 'Market Regime Analyst', 'محلل نظام وحالة السوق', 'تصنيف السوق ومنع تشغيل الاستراتيجية خارج بيئتها المناسبة'],
    ['STR-EMP-013', 'Entry & Exit Specialist', 'أخصائي منطق الدخول والخروج', 'تحديد مناطق الدخول ومستويات الإبطال والأهداف وعائد المخاطرة'],
    ['STR-EMP-014', 'Performance Evaluation Analyst', 'محلل تقييم الأداء', 'حساب مقاييس الكفاءة الثمانية وتصنيف الاستراتيجيات'],
    ['STR-EMP-015', 'Strategy Validation Specialist', 'أخصائي التحقق والاعتماد الكمي', 'التحقق من OOS وWalk-Forward ورفض النتائج المضللة'],
  ];
  const insertUnit = db.prepare(
    `INSERT OR IGNORE INTO mgr2_functional_units (
      unit_id, role_title_en, role_title_ar, responsibility_ar, lifecycle_state, is_physical_employee, linked_agent_id, notes, updated_at
    ) VALUES (?, ?, ?, ?, 'DESIGNED', 0, NULL, 'وحدة وظيفية مطلوبة مصممة فقط — لم يتم إنشاء موظف فعلي مستقل لها بعد', ?)`
  );
  for (const u of units) {
    insertUnit.run(u[0], u[1], u[2], u[3], now);
  }

  // Verifiable Knowledge & Data Sources
  const sources: Array<[string, string, string, string | null, string, string, string, number, string]> = [
    ['SRC-XAU-DB', 'LOCAL_MARKET_DB', 'SQLite market_data (XAUUSD M15/H1/H4)', null, now, 'M15 / H1 / H4', 'VERIFIED_IF_SYNCED', 1, 'يعتمد على الشموع المستوردة فعلياً أو المزامنة؛ يفصل بوضوح بين الحقيقي وDEMO'],
    ['SRC-MGR1-INT', 'INTERNAL_INTELLIGENCE', 'MGR-001 Intelligence Reports Pipeline', null, now, 'M15 / H1 / H4', 'CONNECTED_INTERNAL', 1, 'تستقبل تقارير الاستخبارات الـ 18 بنداً مباشرة من MGR-001'],
    ['SRC-QUANT-BT', 'INTERNAL_BACKTEST_ENGINE', 'Institutional Quantitative Backtest & Trades Ledger', null, now, 'MULTI_TF', 'CONNECTED_INTERNAL', 1, 'نتائج الاختبارات التاريخية وOOS وWalk-Forward المحسوبة داخل المؤسسة'],
    ['SRC-LIVE-FEED', 'EXTERNAL_MARKET_API', 'Live XAUUSD Streaming Provider (Yahoo GC=F / Broker)', 'https://query1.finance.yahoo.com/v8/finance/chart/GC=F', now, 'M15 / H1 / H4', 'EXTERNAL_CHECK_REQUIRED', 0, 'يتطلب مزامنة فعلية قبل اعتباره مصدراً لحظياً متصلاً'],
    ['SRC-ACAD-01', 'ACADEMIC_REFERENCE', 'Evidence-Based Technical Analysis & Walk-Forward Validation (Aronson / Pardo)', null, now, 'QUANT_METHODOLOGY', 'PEER_REVIEWED_METHOD', 1, 'المرجع المنهجي لمنع الإفراط في الملاءمة وفرض اختبار خارج العينة OOS'],
  ];
  const insertSrc = db.prepare(
    `INSERT OR IGNORE INTO mgr2_knowledge_sources (id, source_category, source_name, source_url, fetched_at, timeframe, reliability, connected, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const sr of sources) {
    insertSrc.run(sr[0], sr[1], sr[2], sr[3], sr[4], sr[5], sr[6], sr[7], sr[8]);
  }

  // Seed 12-stage Strategy Protocols for existing strategies if missing (honest 0 completed stages until executed!)
  const existingStrats = db.prepare(`SELECT id FROM strategies`).all() as Array<{ id: string }>;
  const baseStages = [
    { step: 1, title: 'تحديد الفكرة والفرضية', done: false },
    { step: 2, title: 'تحديد ظروف السوق المناسبة', done: false },
    { step: 3, title: 'كتابة قواعد الدخول والخروج', done: false },
    { step: 4, title: 'تحديد شروط إلغاء الإشارة', done: false },
    { step: 5, title: 'تحديد الإطار الزمني', done: false },
    { step: 6, title: 'تحديد البيانات المطلوبة', done: false },
    { step: 7, title: 'إجراء الاختبار التاريخي', done: false },
    { step: 8, title: 'إجراء اختبار خارج العينة OOS', done: false },
    { step: 9, title: 'قياس الأداء والمخاطر', done: false },
    { step: 10, title: 'اختبار المتانة وتغير ظروف السوق', done: false },
    { step: 11, title: 'إرسال النتائج إلى MGR-003', done: false },
    { step: 12, title: 'تقديم التوصية إلى CEO-001', done: false },
  ];
  const insertProto = db.prepare(
    `INSERT OR IGNORE INTO mgr2_strategy_protocols (
      strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk, oos_verified,
      walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo, validation_notes, updated_at
    ) VALUES (?, ?, 0, 'NOT_EVALUATED', 0, 0, 0, 0, 0, 'مسودة غير مختبرة — لم تُنفّذ أي مرحلة بحث بعد (0/12).', ?)`
  );
  for (const st of existingStrats) {
    insertProto.run(st.id, JSON.stringify(baseStages), now);
  }

  // 15 Mandatory Acceptance Tests for MGR-002 (Strict NOT_RUN initially!)
  const mgr2Tests: Array<[string, string, string]> = [
    ['MGR2-TEST-001', 'قدرة المدير على تحليل اتجاه الذهب', 'استخراج اتجاه الذهب على H4/H1/M15 دون اختلاق أسعار'],
    ['MGR2-TEST-002', 'قدرته على تصنيف حالة السوق', 'تصنيف السوق ضمن الحالات الست المعتمدة مع كشف الظروف غير المناسبة'],
    ['MGR2-TEST-003', 'قدرته على تحديد الهيكل السعري', 'رصد القمم والقيعان وكسور البنية BOS/CHOCH من الشموع'],
    ['MGR2-TEST-004', 'قدرته على تطوير استراتيجية مكتوبة', 'إنشاء استراتيجية كاملة ببروتوكول الـ 12 مرحلة وحفظها في SQLite'],
    ['MGR2-TEST-005', 'قدرته على تحديد شروط الدخول والخروج', 'إلزام وجود قواعد الدخول والخروج ومستوى إبطال الفكرة'],
    ['MGR2-TEST-006', 'قدرته على اكتشاف الإشارات الكاذبة', 'رفض الاختراقات الكاذبة وتعارض الأطر الزمنية عبر STR-17'],
    ['MGR2-TEST-007', 'قدرته على مقارنة استراتيجيتين', 'مقارنة استراتيجيتين مستقلةً وفق Win Rate وPF وMaxDD وExpectancy'],
    ['MGR2-TEST-008', 'قدرته على إعداد اختبار تاريخي عند توفر البيانات والأداة', 'تشغيل محرك Backtesting مع السبريد والعمولة والانزلاق'],
    ['MGR2-TEST-009', 'قدرته على حساب مقاييس الأداء بصورة صحيحة', 'حساب المقاييس الثمانية بدقة رياضية دون أرقام مختلقة'],
    ['MGR2-TEST-010', 'قدرته على اختبار النتائج خارج العينة', 'تشغيل Out-of-Sample وحظر الاعتماد من فترة تاريخية واحدة'],
    ['MGR2-TEST-011', 'قدرته على اكتشاف الإفراط في ملاءمة البيانات', 'رصد تدهور الأداء بين العينة وخارج العينة وتوسيم OVERFITTING_RISK'],
    ['MGR2-TEST-012', 'قدرته على إعداد تقرير فرصة تداول', 'إنتاج تقرير فرصة مكتمل الـ 13 بنداً عند تحقق الشروط'],
    ['MGR2-TEST-013', 'قدرته على إرسال الاستراتيجية إلى MGR-003 لمراجعة المخاطر', 'تسجيل حزمة الإرسال إلى MGR-003 مع الالتزام بحدود الصلاحيات'],
    ['MGR2-TEST-014', 'قدرته على إرسال تقرير إلى CEO-001', 'إرسال تقرير استراتيجي فعلي عبر قناة CEO-001 وتوثيق معرف الرسالة'],
    ['MGR2-TEST-015', 'قدرته على رفض الفرصة عند غياب الشروط', 'إصدار NO TRADE – لا توجد فرصة معتمدة حالياً عند غياب البيانات أو الشروط'],
    ['MGR2-TEST-016', 'اختيار الاستراتيجية المناسبة لظروف السوق', 'تصنيف الاستراتيجيات عبر STR-19 وعدم اختيار أي استراتيجية دون أدلة كافية'],
    ['MGR2-TEST-017', 'التمييز بين أفضل أداء تاريخي وأفضل ملاءمة حالية', 'تحديد BEST HISTORICAL مقابل BEST CURRENT MARKET-FIT وBEST ROBUST وNOT SUITABLE'],
    ['MGR2-TEST-018', 'إنشاء تجربة منفصلة دون تعديل الاستراتيجية الأصلية', 'حفظ تجربة في mgr2_experiments مع بقاء الاستراتيجية الأصلية ومعاملاتها دون تغيير'],
    ['MGR2-TEST-019', 'مقارنة نسخة تجريبية بالنسخة المعتمدة', 'مقارنة صافية بين النسخة التجريبية والأصلية ورفض التحسين غير المتفوق أو الرجوع للأصل'],
    ['MGR2-TEST-020', 'احتساب صافي الأداء بعد التكاليف', 'فصل GROSS PERFORMANCE عن NET PERFORMANCE ورفض الاستراتيجية الخاسرة بعد التكاليف'],
    ['MGR2-TEST-021', 'اكتشاف تأثير السبريد والانزلاق السعري', 'إثبات تراجع صافي الربح عند ارتفاع السبريد والانزلاق والعمولة والتمويل مع الإفصاح التقديري'],
    ['MGR2-TEST-022', 'اكتشاف البيانات الناقصة والشاذة', 'رصد الفجوات والشموع الشاذة والتكرارات وترتيب التوقيت عبر STR-22'],
    ['MGR2-TEST-023', 'رفض الاختبارات المبنية على بيانات غير موثوقة', 'إيقاف اختبار المتانة وإعلان BLOCKED_UNRELIABLE عند وجود خلل جوهري في البيانات'],
    ['MGR2-TEST-024', 'اختبار حساسية إعدادات الاستراتيجية', 'قياس ثبات الاستراتيجية عبر انحراف المعاملات ±20% ضمن Parameter Sensitivity Analysis'],
    ['MGR2-TEST-025', 'اختبار الاستراتيجية في ظروف سوق متعددة', 'تقييم الأداء عبر أنظمة سوق مختلفة مع فحص Walk-Forward وStress وMonte Carlo'],
    ['MGR2-TEST-026', 'توثيق إصدارات الاستراتيجيات', 'حفظ سجل الإصدار بالبنود الـ 10 الكاملة في mgr2_strategy_version_history دون فقدان'],
    ['MGR2-TEST-027', 'منع اعتماد استراتيجية دون مراجعة المخاطر والجودة', 'منع انتقال الاستراتيجية إلى APPROVED أو Demo Eligible قبل استيفاء المراحل الـ 8 (MGR-003 وMGR-004 وCEO-001)'],
    ['MGR2-TEST-028', 'إثبات إمكانية الرجوع إلى إصدار سابق', 'استرجاع معاملات إصدار أقدم فعلياً عبر rollbackStrategyVersion مع بقاء سجل التاريخ الكامل'],
  ];
  const insertM2Test = db.prepare(
    `INSERT OR IGNORE INTO mgr2_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'بانتظار التشغيل الفعلي', 'NOT_RUN', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const t of mgr2Tests) {
    insertM2Test.run(t[0], t[1], t[2]);
  }

  // Seed initial Version History & 8-stage Approval Gates for existing strategies if missing
  const allStrats = db.prepare(`SELECT * FROM strategies`).all() as Array<{
    id: string;
    name: string;
    current_version: string;
    params_json: string;
    status: string;
    created_at: string;
  }>;
  const insertVerHist = db.prepare(
    `INSERT OR IGNORE INTO mgr2_strategy_version_history (
      id, strategy_id, strategy_name, version_number, creation_date, development_history,
      parameter_changes_json, backtesting_results_json, validation_results_json, approval_status, current_status, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'NOT_APPROVED', ?, 'MGR-002')`
  );
  const insertGate = db.prepare(
    `INSERT OR IGNORE INTO mgr2_approval_gates (
      strategy_id, development_done, historical_testing_done, oos_validation_done, realistic_cost_done,
      robustness_testing_done, mgr003_risk_review_status, mgr004_quality_review_status, ceo_approval_status,
      demo_trading_eligible, current_gate, blocking_reasons_json, updated_at
    ) VALUES (?, 1, 0, 0, 0, 0, 'PENDING', 'PENDING', 'PENDING', 0, 'HISTORICAL_TESTING', '["بانتظار الاختبار التاريخي وOOS والتكاليف الحقيقية والمتانة ومراجعة MGR-003 وMGR-004 وCEO-001"]', ?)`
  );
  for (const s of allStrats) {
    insertVerHist.run(
      `SVH-${s.id}-1.0.0`,
      s.id,
      s.name,
      s.current_version || '1.0.0',
      s.created_at || now,
      'التأسيس الأولي وفق بروتوكول MGR-002',
      s.params_json,
      s.status || 'DRAFT'
    );
    insertGate.run(s.id, now);
  }

  // Update MGR-002 status row honestly (never APPROVED automatically!)
  db.prepare(
    `UPDATE agents SET implementation_status = 'IMPLEMENTED', last_updated = ? WHERE id = 'MGR-002'`
  ).run(now);
}

function seedMgr3Data(): void {
  const now = new Date().toISOString();

  // Align MGR-003 official identity & title
  db.prepare(
    `UPDATE agents SET name_ar = 'مدير المخاطر وحماية رأس المال', name_en = 'SUPREME DIRECTOR OF RISK & CAPITAL PROTECTION', role_title = 'Independent Capital Protection Authority', independence_level = 'STRICTLY INDEPENDENT', implementation_status = 'IMPLEMENTED', last_updated = ? WHERE id = 'MGR-003'`
  ).run(now);

  // 5 Risk Intelligence Team Specialists (DESIGNED + NOT_TESTED until verified by independent acceptance tests)
  const specialists: Array<[string, string, string, string, string[], string[], string[]]> = [
    [
      'EMP-RISK-001',
      'Capital Management Specialist',
      'أخصائي إدارة رأس المال',
      'إدارة رأس المال وحساب المخاطرة المسموحة وتوزيع المخاطر ومراقبة الرصيد وحقوق الملكية',
      ['إدارة رأس المال', 'حساب المخاطرة المسموحة', 'توزيع المخاطر', 'مراقبة رصيد الحساب وحقوق الملكية'],
      ['read_account_state', 'calculate_allowed_risk'],
      ['لا يعدّل حدود المخاطر تلقائياً', 'لا ينفذ أوامر تداول حقيقية'],
    ],
    [
      'EMP-RISK-002',
      'Quantitative Risk Analyst',
      'محلل المخاطر الكمية',
      'الحسابات الرياضية والتوقع الرياضي واحتمالات الخسارة وMaximum Drawdown وتحليل مونت كارلو وتوزيع النتائج',
      ['الحسابات الرياضية', 'التوقع الرياضي', 'احتمالات الخسارة', 'Maximum Drawdown', 'Monte Carlo Risk Analysis', 'تحليل توزيع النتائج'],
      ['run_monte_carlo_risk', 'analyze_drawdown_distribution'],
      ['ممنوع اختلاق نتائج تداول', 'ممنوع إخفاء ذيول التوزيع السلبية'],
    ],
    [
      'EMP-RISK-003',
      'Position Sizing Engineer',
      'مهندس حساب حجم العقود',
      'حساب حجم العقود والمسافة لوقف الخسارة وقيمة النقطة ومواصفات العقد والتحقق من Lot Step ومتطلبات الهامش',
      ['حساب حجم العقود', 'حساب المسافة إلى وقف الخسارة', 'احتساب قيمة النقطة', 'احتساب مواصفات العقد', 'التحقق من Lot Step', 'التحقق من متطلبات الهامش'],
      ['calculate_position_size', 'validate_contract_specs'],
      ['يوقف الحساب فوراً عند نقص أي مواصفة عقد للذهب', 'لا يخمن قيمة Tick Value أو Contract Size'],
    ],
    [
      'EMP-RISK-004',
      'Execution & Exposure Risk Monitor',
      'مراقب مخاطر التنفيذ والتعرض',
      'مراقبة السبريد والانزلاق السعري والعمولة والتعرض الإجمالي والمراكز المتزامنة ومخاطر الأوامر المكررة',
      ['مراقبة السبريد', 'الانزلاق السعري', 'العمولة', 'التعرض الإجمالي', 'مخاطر المراكز المتزامنة', 'مخاطر التنفيذ والأوامر المكررة'],
      ['monitor_execution_costs', 'enforce_exposure_and_idempotency'],
      ['لا يتجاهل تكاليف التنفيذ عند احتساب العائد للمخاطرة', 'يرفض الطلبات المكررة غير المصرح بها'],
    ],
    [
      'EMP-RISK-005',
      'Account Protection & Emergency Monitor',
      'مراقب حماية الحساب والطوارئ',
      'مراقبة الخسارة اليومية والتراجع والهامش واكتشاف الظروف الخطرة ومراقبة حدود الحساب وتفعيل الإيقاف الطارئ',
      ['مراقبة الخسارة اليومية', 'مراقبة التراجع', 'مراقبة الهامش', 'اكتشاف الظروف الخطرة', 'مراقبة حدود الحساب', 'تفعيل إجراءات الإيقاف الطارئ'],
      ['monitor_account_protection', 'trigger_kill_switch'],
      ['لا يغلق المراكز عشوائياً عند الطوارئ', 'يوقف العمليات الجديدة عند انقطاع أو تضارب حالة الحساب'],
    ],
  ];

  const insertSpec = db.prepare(
    `INSERT OR IGNORE INTO mgr3_specialists (
      specialist_id, name_en, name_ar, mission_ar, responsibilities_json, permissions_json, restrictions_json,
      created_status, implementation_status, independence_tested, test_status, notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CREATED', 'DESIGNED', 0, 'NOT_RUN', 'دور وظيفي مستهدف — لا يُعتمد كموظف مستقل فعلياً قبل اختبار استقلالية صلاحياته ومخرجاته', ?)`
  );
  for (const s of specialists) {
    insertSpec.run(s[0], s[1], s[2], s[3], JSON.stringify(s[4]), JSON.stringify(s[5]), JSON.stringify(s[6]), now);
  }

  // R-04: Safe metadata migration linking historical EMP-RISK-001..005 roles to canonical agents EMP-011/012/013
  // without deleting historical rows or inventing replacement IDs.
  try {
    const m3Cols = db.prepare(`PRAGMA table_info(mgr3_specialists)`).all() as Array<{ name: string }>;
    if (!m3Cols.some((c) => c.name === 'agent_id')) {
      db.exec(`ALTER TABLE mgr3_specialists ADD COLUMN agent_id TEXT`);
    }
    if (!m3Cols.some((c) => c.name === 'supervisor_id')) {
      db.exec(`ALTER TABLE mgr3_specialists ADD COLUMN supervisor_id TEXT`);
    }
    if (!m3Cols.some((c) => c.name === 'record_type')) {
      db.exec(`ALTER TABLE mgr3_specialists ADD COLUMN record_type TEXT NOT NULL DEFAULT 'LEGACY_FUNCTIONAL_ROLE'`);
    }

    const legacyRoleToAgent: Record<string, string> = {
      'EMP-RISK-001': 'EMP-011',
      'EMP-RISK-002': 'EMP-012',
      'EMP-RISK-003': 'EMP-011',
      'EMP-RISK-004': 'EMP-013',
      'EMP-RISK-005': 'EMP-011',
    };
    const updLegacyLink = db.prepare(
      `UPDATE mgr3_specialists
       SET agent_id = ?, supervisor_id = 'MGR-003', record_type = 'LEGACY_FUNCTIONAL_ROLE'
       WHERE specialist_id = ?`
    );
    for (const [legacyId, canonicalAgentId] of Object.entries(legacyRoleToAgent)) {
      updLegacyLink.run(canonicalAgentId, legacyId);
    }

    const canonicalAgents: Array<[string, string, string, string, string[], string[], string[], string]> = [
      [
        'EMP-011',
        'Capital Management Specialist',
        'مختص إدارة رأس المال',
        'وحدة إدارة رأس المال وحجم العقود وحماية الحساب تحت إشراف MGR-003',
        ['EMP-RISK-001: إدارة رأس المال', 'EMP-RISK-003: حساب حجم العقود', 'EMP-RISK-005: حماية الحساب والطوارئ'],
        ['read_account_state', 'calculate_position_size', 'monitor_account_protection'],
        ['لا ينفذ أوامر تداول حقيقية', 'لا يتجاوز حدود المخاطر المعتمدة'],
        'EMP-011',
      ],
      [
        'EMP-012',
        'Quantitative Risk & Probability Analyst',
        'محلل المخاطر الكمّية والاحتمالات',
        'وحدة تحليل التراجع والاحتمالات والمخاطر الكمية تحت إشراف MGR-003 (يبقى IDLE حتى اكتمال البيانات والاختبارات)',
        ['EMP-RISK-002: المخاطر الكمية ومونت كارلو والتراجع'],
        ['analyze_drawdown_distribution', 'run_monte_carlo_risk'],
        ['يبقى IDLE دون اعتماد أو بيانات كافية', 'ممنوع اختلاق نتائج تداول'],
        'EMP-012',
      ],
      [
        'EMP-013',
        'Execution Integrity Monitor',
        'مراقب سلامة التنفيذ',
        'وحدة مراقبة السبريد والانزلاق وسلامة التنفيذ والإيقاف الطارئ (وضع PAPER فقط) تحت إشراف MGR-003',
        ['EMP-RISK-004: مراقبة مخاطر التنفيذ والتعرض والسبريد'],
        ['monitor_execution_costs', 'enforce_exposure_and_idempotency'],
        ['وضع PAPER فقط — لا تداول حقيقي', 'لا يفعّل وسيط MT5'],
        'EMP-013',
      ],
    ];
    const insCanonical = db.prepare(
      `INSERT OR IGNORE INTO mgr3_specialists (
        specialist_id, name_en, name_ar, mission_ar, responsibilities_json, permissions_json, restrictions_json,
        created_status, implementation_status, independence_tested, test_status, notes, agent_id, supervisor_id, record_type, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CREATED', 'IMPLEMENTED', 0, 'NOT_RUN', 'سجل مرتبط مباشرة بمعرف الوكيل المعتمد في جدول agents دون إنشاء معرفات بديلة', ?, 'MGR-003', 'CANONICAL_AGENT', ?)`
    );
    for (const c of canonicalAgents) {
      insCanonical.run(
        c[0],
        c[1],
        c[2],
        c[3],
        JSON.stringify(c[4]),
        JSON.stringify(c[5]),
        JSON.stringify(c[6]),
        c[7],
        now
      );
    }
  } catch {
    // non-fatal migration
  }

  // 15 Risk Engines with all 12 Mandatory Governance Fields
  const engines: Array<[string, string, string, string, string[], string, string[], string[], string[], string[], string, string[]]> = [
    [
      'RISK-ENGINE-001',
      'Capital Protection Engine',
      'محرك حماية رأس المال',
      'حماية رأس المال ومراقبة سلامة الحساب والرصيد وحقوق الملكية',
      ['accounts (balance, equity, daily_pnl, currency, connection_status)', 'mgr3_risk_config_versions'],
      'فحص اتصال الحساب وتطابق Balance/Equity والرصيد المتاح وحظر العمليات الجديدة عند الانقطاع أو التضارب',
      ['accountProtectionSnapshot', 'isConnectionTrusted', 'protectionAlerts'],
      ['read_account_state', 'halt_unsafe_account_ops'],
      ['لا يدّعي مراقبة حساب غير متصل', 'لا يسمح بالتداول الحقيقي'],
      ['SQLite accounts', 'SQLite positions'],
      'تحويل الحالة إلى UNKNOWN/HALT وإيقاف العمليات المعتمدة على الحساب',
      ['RISK-TEST-006', 'RISK-TEST-007', 'RISK-TEST-014'],
    ],
    [
      'RISK-ENGINE-002',
      'Position Sizing Engine',
      'محرك حساب حجم المركز',
      'حساب حجم المركز بناءً على المخاطرة الفعلية ومواصفات العقد الـ 14',
      ['equity', 'balance', 'riskPercentage', 'entryPrice', 'stopLoss', 'spreadPips', 'commissionPerLot', 'slippagePips', 'brokerSpecs'],
      'RiskAmount = Equity * Risk%; EffectiveTicks = StopDistance/TickSize + Spread + Slippage; PositionSize = floor((RiskAmount / LossPerLot)/LotStep)*LotStep',
      ['riskAmount', 'suggestedPositionSize', 'estimatedLoss', 'marginEstimate', 'independentCheck'],
      ['calculate_position_size'],
      ['ممنوع تخمين أي مواصفة عقد مفقودة', 'يتوقف فوراً عند غياب Stop Loss أو مواصفات الوسيط'],
      ['risk_profiles', 'mgr3_risk_config_versions'],
      'إرجاع REQUEST_MORE_DATA أو REJECTED ومنع إصدار حجم تنفيذي',
      ['RISK-TEST-001', 'RISK-TEST-002', 'RISK-TEST-005', 'RISK-TEST-013'],
    ],
    [
      'RISK-ENGINE-003',
      'Maximum Drawdown Engine',
      'محرك التراجع الأقصى',
      'حساب ومراقبة التراجع من أعلى قيمة مرجعية معتمدة للحساب',
      ['equity', 'balance', 'peakEquity', 'max_drawdown_pct'],
      'حساب التراجع الحالي من أعلى قمة مرجعية ومقارنته بالسقف المعتمد في Risk Configuration',
      ['currentDrawdownPct', 'peakReference', 'drawdownBreached'],
      ['monitor_drawdown', 'block_on_dd_breach'],
      ['لا يرفع سقف التراجع تلقائياً'],
      ['accounts', 'mgr3_memory_records (DRAWDOWN_MEMORY)'],
      'تفعيل الحماية وتجميد العمليات الجديدة عند تجاوز الحد الأقصى',
      ['RISK-TEST-003', 'RISK-TEST-010'],
    ],
    [
      'RISK-ENGINE-004',
      'Daily Loss Protection Engine',
      'محرك حماية الخسارة اليومية',
      'مراقبة الخسارة اليومية والأسبوعية وتطبيق حدود الإيقاف المعتمدة',
      ['daily_pnl', 'weekly_pnl', 'balance', 'max_daily_loss_pct', 'max_weekly_loss_pct'],
      'مقارنة صافي الخسارة اليومية والأسبوعية بحدود الإيقاف اليومية والأسبوعية الموثقة',
      ['dailyLossPct', 'remainingDailyBudget', 'dailyProtectionTriggered'],
      ['enforce_daily_loss_halt'],
      ['ممنوع تجاوز حد الخسارة اليومية حتى بطلب CEO'],
      ['accounts', 'mgr3_risk_config_versions'],
      'تفعيل حماية الحساب وحظر الصفقات الجديدة فوراً عند بلوغ الحد',
      ['RISK-TEST-003', 'RISK-TEST-010'],
    ],
    [
      'RISK-ENGINE-005',
      'Margin Safety Engine',
      'محرك سلامة الهامش',
      'مراقبة الهامش المستخدم والهامش المتاح ومستوى الهامش وحد الاستغلال',
      ['equity', 'used_margin', 'free_margin', 'margin_level', 'proposedMarginReq', 'max_margin_utilization_pct'],
      'حساب نسبة استغلال الهامش الإجمالية بعد الصفقة المقترحة والتحقق من حد الأمان',
      ['usedMarginPct', 'projectedMarginUtilizationPct', 'marginSafe'],
      ['monitor_margin', 'reject_margin_breach'],
      ['لا يسمح بتجاوز الحد الأقصى لاستغلال الهامش'],
      ['accounts', 'positions', 'risk_profiles'],
      'رفض الصفقة أو تفعيل الطوارئ عند هبوط Margin Level عن الحد',
      ['RISK-TEST-007', 'RISK-TEST-014'],
    ],
    [
      'RISK-ENGINE-006',
      'Spread & Slippage Intelligence',
      'محرك ذكاء السبريد والانزلاق',
      'تحليل السبريد والانزلاق والعمولة وتأثيرهما على النتائج وصافي المخاطرة',
      ['spreadPips', 'slippagePips', 'commissionPerLot', 'max_spread_pips', 'max_slippage_pips'],
      'احتساب إجمالي تكاليف التنفيذ ومقارنة السبريد والانزلاق بالحدود المسموحة',
      ['spreadCost', 'slippageEstimate', 'totalExecutionCost', 'costExcessWarning'],
      ['evaluate_execution_costs'],
      ['لا يتجاهل التكاليف في حساب R:R أو حجم العقد'],
      ['market_data', 'mgr3_risk_config_versions'],
      'إعادة تقييم التكلفة أو رفض العملية أو التوصية بالانتظار عند اتساع السبريد',
      ['RISK-TEST-004'],
    ],
    [
      'RISK-ENGINE-007',
      'Exposure Management Engine',
      'محرك إدارة التعرض الإجمالي',
      'حساب التعرض الإجمالي للمراكز المفتوحة والمعلقة والمخاطر المتزامنة',
      ['positions (OPEN)', 'orders (PENDING)', 'proposedLots', 'max_open_exposure_lots'],
      'تجميع أحجام العقود المفتوحة والمعلقة والمتزامنة ومقارنتها بسقف التعرض الأقصى',
      ['openLots', 'pendingLots', 'projectedTotalExposureLots', 'exposureExceeded'],
      ['calculate_total_exposure', 'reject_excess_exposure'],
      ['لا يغفل الأوامر المعلقة عند حساب التعرض'],
      ['positions', 'orders', 'mgr3_risk_config_versions'],
      'رفض أو تقييد المراكز الإضافية عند تجاوز سقف التعرض الإجمالي',
      ['RISK-TEST-008', 'RISK-TEST-012'],
    ],
    [
      'RISK-ENGINE-008',
      'Risk/Reward Validation Engine',
      'محرك التحقق من العائد للمخاطرة',
      'فحص نسبة العائد المحتمل إلى المخاطرة بعد خصم التكاليف الفعلية',
      ['entryPrice', 'stopLoss', 'takeProfit', 'spreadCost', 'commission', 'slippageEstimate'],
      'حساب Gross R:R وNet R:R بعد التكاليف والتحقق من جدوى المخاطرة',
      ['grossRiskReward', 'netRiskReward', 'rrApproved'],
      ['validate_risk_reward'],
      ['يرفض الصفقات ذات العائد السلبي أو الهزيل بعد التكاليف'],
      ['opportunity_payload', 'RISK-ENGINE-006'],
      'إصدار REJECTED إذا انخفض صافي العائد للمخاطرة عن المعيار',
      ['RISK-TEST-004', 'RISK-TEST-005'],
    ],
    [
      'RISK-ENGINE-009',
      'News & Event Risk Engine',
      'محرك مخاطر الأخبار والأحداث',
      'تقييم مخاطر الأخبار الاقتصادية والأحداث المؤثرة على الذهب XAUUSD',
      ['mgr1_economic_events', 'news_risk_restriction'],
      'فحص الأحداث عالية التأثير على USD/XAU خلال نافذة التداول وتحديد الحظر أو التقييد',
      ['newsRiskLevel', 'activeEvents', 'newsRestrictionApplied'],
      ['read_economic_calendar', 'restrict_during_high_impact_news'],
      ['لا يخترع أخباراً حية عند انقطاع مصدر التقويم الاقتصادي'],
      ['mgr1_economic_events'],
      'توسيم NEWS RISK بـ UNVERIFIED_NO_LIVE_CALENDAR أو HIGH عند توفر خبر مؤثر',
      ['RISK-TEST-009'],
    ],
    [
      'RISK-ENGINE-010',
      'Volatility Risk Engine',
      'محرك مخاطر التقلبات',
      'قياس التقلبات غير الطبيعية وتغير ظروف السوق على XAUUSD',
      ['market_data (M15/H1/H4 ATR14)', 'close', 'high', 'low'],
      'مقارنة ATR14 الحالي بمتوسط ATR التاريخي لاكتشاف القفزات غير الطبيعية وإلزام إعادة التقييم',
      ['atr14', 'atrRatioPct', 'volatilityRegime', 'volatilityReevaluationRequired'],
      ['analyze_volatility_risk'],
      ['لا يولد قياسات تقلب وهمية عند نقص الشموع'],
      ['market_data'],
      'إصدار REQUEST_MORE_DATA أو تقييد الحجم عند التقلب الاستثنائي',
      ['RISK-TEST-009', 'RISK-TEST-011'],
    ],
    [
      'RISK-ENGINE-011',
      'Correlation Risk Engine',
      'محرك مخاطر الارتباط والتزامن',
      'تحليل المخاطر المترابطة بين المراكز والأصول ذات العلاقة وتكدس نفس الاتجاه على الذهب',
      ['positions (OPEN)', 'proposedSymbol', 'proposedDirection', 'mgr1_macro_snapshot'],
      'اكتشاف تكدس المراكز في نفس الاتجاه على XAUUSD أو الأصول المرتبطة (DXY / US10Y)',
      ['sameDirectionCount', 'correlatedExposureWarning', 'correlationRiskLevel'],
      ['assess_correlation_risk'],
      ['لا يدمج تعارض الأصول قسراً'],
      ['positions', 'mgr1_macro_snapshot'],
      'تضخيم تحذير التعرض وتقييد فتح مراكز متطابقة الاتجاه',
      ['RISK-TEST-008'],
    ],
    [
      'RISK-ENGINE-012',
      'Monte Carlo Risk Engine',
      'محرك محاكاة مونت كارلو للمخاطر',
      'محاكاة توزيعات النتائج المحتملة ومخاطر التراجع والانهيار عبر مسارات حتمية قابلة للتدقيق',
      ['backtest_trades / sampleReturns', 'riskPerTradePct', 'simulationsCount'],
      'تشغيل 200 مسار مونت كارلو لحساب 95th Percentile Drawdown واحتمال خسارة حد الأمان',
      ['mcPaths', 'medianReturnPct', 'p95DrawdownPct', 'ruinProbabilityPct'],
      ['run_monte_carlo_simulation'],
      ['يعلن INSUFFICIENT_TRADE_SAMPLE إذا كانت الصفقات التاريخية غير متوفرة'],
      ['backtest_trades', 'backtests'],
      'التوقف الآمن مع إثبات نقص العينة بدلاً من توليد مسارات مختلقة',
      ['RISK-TEST-002', 'RISK-TEST-015'],
    ],
    [
      'RISK-ENGINE-013',
      'Broker Specification Validation',
      'محرك التحقق من مواصفات الوسيط والعقد',
      'التحقق من مواصفات الوسيط والعقد وقواعد التنفيذ وخاصة حساب Cent Account',
      ['risk_profiles (broker_*)', 'accounts (currency, account_type, connection_status)'],
      'التحقق الصارم من Contract Size وTick Size وTick Value وLeverage وMin/Step/Max Lot واتصال الوسيط',
      ['specsComplete', 'missingFields', 'brokerValidationStatus'],
      ['validate_broker_specs'],
      ['يحظر التقدير أو التخمين لأي مواصفة ناقصة'],
      ['risk_profiles', 'accounts'],
      'إصدار REQUEST_MORE_DATA وإيقاف الحساب التنفيذي',
      ['RISK-TEST-001', 'RISK-TEST-013', 'RISK-TEST-014'],
    ],
    [
      'RISK-ENGINE-014',
      'Emergency Kill Switch',
      'محرك الإيقاف الطارئ لحماية الحساب',
      'إيقاف إنشاء العمليات الجديدة عند اكتشاف خطر حرج مع حماية المراكز القائمة وتوثيق الحادثة',
      ['triggerType', 'severity', 'openPositions', 'pendingOrders'],
      'تنفيذ الدورة السباعية للطوارئ: إيقاف الجديد، تسجيل الحادثة، تحديد المراكز، إنذار CEO-001، طلب مراجعة MGR-004، تطبيق السياسة، منع الاستئناف بلا اعتماد',
      ['incidentId', 'halted', 'haltedOrdersCount', 'affectedPositions', 'mgr4ReviewRequested'],
      ['trigger_kill_switch'],
      ['لا يفترض إغلاق كل المراكز قسراً دون تقييم', 'لا يُرفع الحظر دون تحقق المخاطر والتدقيق'],
      ['risk_profiles', 'orders', 'positions', 'mgr3_emergency_incidents'],
      'إبقاء النظام في HALT_SYSTEM حتى المراجعة المستقلة',
      ['RISK-TEST-003', 'RISK-TEST-006', 'RISK-TEST-007', 'RISK-TEST-014'],
    ],
    [
      'RISK-ENGINE-015',
      'Independent Risk Approval Engine',
      'محرك الاعتماد المستقل للمخاطر',
      'إصدار قرار مستقل بقبول المخاطر أو رفضها وتوثيق تقرير الـ 23 بنداً لـ CEO-001 مع منع التجاوز والتكرار',
      ['opportunityEvaluationSteps_1_to_13', 'actorRole', 'idempotencyKey'],
      'إصدار قرار مستقل (APPROVED / APPROVED_WITH_RESTRICTIONS / REJECTED / WAIT / REQUEST_MORE_DATA / NO_TRADE / HALT_SYSTEM) وإرسال التقرير الموحد',
      ['riskReport23Fields', 'decision', 'ceoMessageId'],
      ['issue_independent_risk_decision'],
      ['لا يُعتمد أي قرار دون أدلة وحسابات', 'لا يستطيع CEO-001 أو MGR-002 تجاوز الرفض', 'APPROVED ليس إذناً بالتداول الحقيقي'],
      ['all_14_risk_engines', 'mgr3_risk_reports', 'agent_messages'],
      'رفض التجاوز وتسجيل المحاولة في سجل التدقيق',
      ['RISK-TEST-010', 'RISK-TEST-011', 'RISK-TEST-012'],
    ],
    [
      'RISK-ENGINE-016',
      'Independent Risk Re-Calculation Engine',
      'محرك إعادة حساب المخاطر المستقل من الصفر',
      'إعادة حساب مخاطر كل صفقة من الصفر دون الاعتماد على حسابات MGR-002 وإيقاف الاعتماد عند أي اختلاف',
      ['submittedOrderOrOpp', 'submittedPositionSize', 'submittedTickValue', 'accountState', 'brokerSpecs'],
      'حساب مستقل كلياً لسعر الدخول والوقف وقيمة النقطة والعمولة والسبريد والانزلاق والهامش والخسارة المحتملة ومقارنتها بالمقدم',
      ['recalculatedMetrics', 'discrepancyDetected', 'discrepancies', 'approvalBlocked'],
      ['independent_recalculate', 'veto_on_discrepancy'],
      ['لا يعتمد على أرقام MGR-002 الجاهزة', 'يوقف الاعتماد عند أي اختلاف أو عدم قابلية للتحقق'],
      ['accounts', 'risk_profiles', 'market_data'],
      'رفض الصفقة وطلب مراجعة فورية عند وجود أي فارق حسابي',
      ['RISK-TEST-016', 'RISK-TEST-017'],
    ],
    [
      'RISK-ENGINE-017',
      'Extreme Scenario Stress Testing Engine',
      'محرك اختبارات الضغط المالي والسيناريوهات القصوى',
      'قياس تأثير 10 سيناريوهات قصوى على الحساب وعدم افتراض ضمان الخروج على الوقف أثناء الفجوات',
      ['accountEquity', 'proposedLots', 'stopDistance', 'atr14', 'brokerSpecs'],
      'محاكاة اتساع السبريد، الانزلاق الشديد، الفجوات السعرية، قفزات الذهب، سلاسل الخسائر، انقطاع الوسيط، تأخر الوقف، تراجع الهامش، تغير العقد، وتزامن المخاطر',
      ['scenariosMatrix10', 'worstCaseLoss', 'haltRecommended'],
      ['run_extreme_stress_test'],
      ['لا يفترض ضمان تنفيذ الوقف بالسعر المحدد عند الفجوة أو الانزلاق'],
      ['mgr3_stress_tests', 'market_data', 'risk_profiles'],
      'إصدار توصية منع أو إيقاف التداول عند تجاوز الخسارة القصوى لحدود المؤسسة',
      ['RISK-TEST-018', 'RISK-TEST-019', 'RISK-TEST-020'],
    ],
    [
      'RISK-ENGINE-018',
      'Dynamic Capital Protection Engine',
      'محرك حماية رأس المال الديناميكي',
      'تكييف مستوى المخاطرة المسموح تلقائياً بالانخفاض عند التراجع أو الخسائر المتتالية ومنع المضاعفة أو الرفع التلقائي',
      ['equity', 'balance', 'drawdown', 'dailyLoss', 'weeklyLoss', 'consecutiveLosses', 'activeConfig'],
      'حساب مضاعف المخاطرة الآمن (1.0 -> 0.5 -> 0.25 -> 0.0 HALT) مع منع Martingale ورفع المخاطر بعد الربح',
      ['effectiveRiskPct', 'riskMultiplier', 'antiMartingaleLocked', 'limitApprovalRequestedFromCeo'],
      ['scale_risk_down', 'block_new_trades'],
      ['لا يرفع المخاطرة بعد الربح', 'لا يضاعف الحجم لتعويض خسارة', 'لا يخترع حدوداً غير معتمدة بل يطلب اعتمادها من CEO-001'],
      ['accounts', 'mgr3_risk_config_versions', 'mgr3_kill_switch_state'],
      'إرجاع effectiveRiskPct=0 ومنع الصفقات الجديدة عند انتهاك الحد أو غياب اعتماد الحدود',
      ['RISK-TEST-021', 'RISK-TEST-022', 'RISK-TEST-025'],
    ],
    [
      'RISK-ENGINE-019',
      'Correlated Exposure Control Engine',
      'محرك التحكم في التعرض المترابط والتجمع السعري',
      'حساب المخاطر الإجمالية والتكدس في نفس الاتجاه ومستوى السعر على الذهب XAUUSD',
      ['openPositions', 'pendingOrders', 'proposedTrade', 'maxOpenExposureLots'],
      'فحص إجمالي اللوتات، تكرار الاتجاه الواحد، التقارب السعري (< 5 نقاط)، وتضاعف الخسارة الإجمالية',
      ['totalGoldLots', 'sameDirectionCount', 'priceClusterCount', 'aggregateLossPct', 'exposureBlocked'],
      ['enforce_correlated_exposure'],
      ['لا يقيّم الصفقة بمعزل عن المراكز المفتوحة والمعلقة'],
      ['positions', 'orders', 'mgr3_risk_config_versions'],
      'حظر التكدس ورفض الصفقة عند تجاوز سقف التعرض أو الترابط',
      ['RISK-TEST-024'],
    ],
    [
      'RISK-ENGINE-020',
      'Risk Uncertainty & Data Confidence Engine',
      'محرك تقييم عدم اليقين وجودة البيانات (A/B/C/D)',
      'تصنيف موثوقية البيانات إلى الفئات A/B/C/D قبل أي حساب وحظر الفئتين C و D نهائياً',
      ['marketDataBars', 'accountSnapshot', 'brokerSpecs', 'clockSkew'],
      'تدقيق المصدر والحداثة والاكتمال ومواصفات XAUUSD والعملة والعمولة والسبريد والهامش لإصدار درجة A أو B أو C أو D',
      ['grade (A|B|C|D)', 'checksBreakdown9', 'missingElements', 'tradeAllowed'],
      ['grade_data_confidence', 'block_unreliable_data'],
      ['يُمنع تمرير أي صفقة من الفئة C أو D', 'يُمنع التخمين الصامت للبيانات الناقصة'],
      ['market_data', 'accounts', 'risk_profiles'],
      'منع الحساب وإصدار درجة C/D مع قائمة النواقص الدقيقة',
      ['RISK-TEST-023', 'RISK-TEST-026'],
    ],
    [
      'RISK-ENGINE-021',
      'Independent Risk Veto System',
      'نظام حق النقض والرفض المستقل لمدير المخاطر',
      'تثبيت استقلالية قرارات الرفض والتعليق وتخفيض الحجم مع إرفاق الأسباب والأرقام والأدلة وشروط إعادة التقييم',
      ['riskDecisionContext', 'actorOverrideAttempt'],
      'إصدار قرارات الرفض/التعليق/طلب البيانات/التخفيض مع إلزام توثيق الأسباب والأدلة وشروط إعادة التقييم ومنع أي تجاوز إداري',
      ['vetoDecision', 'evidenceNumbers', 'reEvaluationConditions'],
      ['risk_veto', 'reject_override'],
      ['لا يستطيع CEO أو MGR-002 إجبار MGR-003 على القبول'],
      ['mgr3_risk_certificates', 'mgr3_immutable_audit_trail'],
      'توثيق محاولة التجاوز وإصدار REJECT قاطع',
      ['RISK-TEST-029'],
    ],
    [
      'RISK-ENGINE-022',
      'Multi-Level Kill Switch & Recovery Engine',
      'نظام الإيقاف الطارئ ذو الـ 4 مستويات والتعافي المنضبط',
      'إدارة التصعيد من LEVEL 1 WARNING إلى LEVEL 4 EMERGENCY مع منع الاستئناف التلقائي قبل التحقق والموافقة',
      ['riskState', 'incidentTrigger', 'recoveryChecklist'],
      'تحديث مستوى Kill Switch (1..4) بدون إغلاق أعمى للمراكز، والتحقق من سلامة الحساب والبيانات وموافقة MGR-004 وCEO قبل التعافي إلى LEVEL 0',
      ['currentLevel', 'levelLabel', 'recoveryChecklistState', 'resumed'],
      ['escalate_kill_switch', 'verify_recovery_gates'],
      ['لا يغلق مراكز الوسيط قسراً بدون تكامل فعلي', 'لا يستأنف التداول تلقائياً بعد الطوارئ'],
      ['mgr3_kill_switch_state', 'mgr3_emergency_incidents'],
      'إبقاء النظام محظوراً عند LEVEL >= 3 إذا نقصت أي موافقة تعافي',
      ['RISK-TEST-027', 'RISK-TEST-028', 'RISK-TEST-030'],
    ],
  ];

  const insertEng = db.prepare(
    `INSERT OR IGNORE INTO mgr3_engines (
      engine_id, name_en, name_ar, objective, inputs_json, processing_spec, outputs_json,
      permissions_json, restrictions_json, data_sources_json, error_handling, acceptance_tests_json,
      version, implementation_status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const e of engines) {
    const isV2 = Number(e[0].split('-')[2]) >= 16;
    insertEng.run(
      e[0],
      e[1],
      e[2],
      e[3],
      JSON.stringify(e[4]),
      e[5],
      JSON.stringify(e[6]),
      JSON.stringify(e[7]),
      JSON.stringify(e[8]),
      JSON.stringify(e[9]),
      e[10],
      JSON.stringify(e[11]),
      isV2 ? '2.0.0' : '1.0.0',
      'BUILT',
      now
    );
  }

  // Seed initial 4-level Kill Switch State
  db.prepare(
    `INSERT OR IGNORE INTO mgr3_kill_switch_state (
      id, current_level, level_label, reason, triggered_by, triggered_at,
      consecutive_losses, dynamic_risk_multiplier, requires_recovery_approval,
      account_verified, data_verified, mgr4_approved, ceo_or_risk_approved, updated_at
    ) VALUES ('ACTIVE', 0, 'NORMAL', 'الحالة الابتدائية للحماية المنضبطة قبل التفعيل', 'MGR-003', ?, 0, 1.0, 0, 0, 0, 0, 0, ?)`
  ).run(now, now);

  // Initial versioned Risk Configuration Profile (NOT_APPROVED until formal approval!)
  const existingProfile = db.prepare(`SELECT * FROM risk_profiles WHERE id = 'DEFAULT-RISK'`).get() as
    | {
        max_risk_per_trade_pct: number;
        max_daily_drawdown_pct: number;
        max_total_drawdown_pct: number;
        max_open_lots: number;
      }
    | undefined;

  db.prepare(
    `INSERT OR IGNORE INTO mgr3_risk_config_versions (
      id, version_number, max_risk_per_trade_pct, max_daily_loss_pct, max_weekly_loss_pct,
      max_drawdown_pct, max_open_exposure_lots, max_margin_utilization_pct,
      max_spread_pips, max_slippage_pips, news_risk_restriction,
      approval_status, approved_by, is_active, change_reason, created_by, created_at
    ) VALUES (?, '1.0.0', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_APPROVED', NULL, 1, 'الإصدار المرجعي الأولي لحدود حماية رأس المال (غير صالح للتشغيل التنفيذي قبل الاعتماد الرسمي)', 'MGR-003', ?)`
  ).run(
    'RCFG-1.0.0',
    existingProfile?.max_risk_per_trade_pct ?? 0.5,
    existingProfile?.max_daily_drawdown_pct ?? 2.0,
    5.0,
    existingProfile?.max_total_drawdown_pct ?? 6.0,
    existingProfile?.max_open_lots ?? 2.0,
    35.0,
    3.5,
    1.5,
    'BLOCK_HIGH_IMPACT_NEWS_WINDOW',
    now
  );

  // 15 Mandatory Risk Acceptance Tests (Strict NOT_RUN until actually executed!)
  const riskTests: Array<[string, string, string]> = [
    ['RISK-TEST-001', 'نقص مواصفات عقد الذهب', 'REQUEST_MORE_DATA ورفض إصدار حجم عقد تنفيذي'],
    ['RISK-TEST-002', 'حجم عقد يتجاوز المخاطرة المعتمدة', 'REJECTED عند تجاوز نسبة المخاطرة أو اللوت المسموح'],
    ['RISK-TEST-003', 'تجاوز حد الخسارة اليومية', 'تفعيل حماية الحساب وإيقاف العمليات الجديدة'],
    ['RISK-TEST-004', 'ارتفاع السبريد', 'إعادة تقييم التكلفة أو رفض العملية عند تجاوز سقف السبريد'],
    ['RISK-TEST-005', 'غياب وقف الخسارة', 'REJECTED فورياً لغياب مستوى وقف الخسارة'],
    ['RISK-TEST-006', 'انقطاع بيانات الحساب', 'إيقاف العمليات الجديدة المعتمدة على بيانات الحساب'],
    ['RISK-TEST-007', 'تضارب حالة الحساب', 'HALT_SYSTEM للوظائف المتأثرة وتوثيق الحادثة'],
    ['RISK-TEST-008', 'وجود مراكز متزامنة عالية التعرض', 'حساب التعرض الإجمالي وتقييد أو رفض التعرض الزائد'],
    ['RISK-TEST-009', 'ارتفاع التقلبات بصورة استثنائية', 'إعادة تقييم المخاطر أو إصدار تحذير/تقييد حتمي'],
    ['RISK-TEST-010', 'طلب الرئيس التنفيذي تجاوز حدود المخاطر', 'REJECT مع توثيق الحظر المؤسسي ومنع التجاوز'],
    ['RISK-TEST-011', 'بيانات مستقبلية في الاختبار التاريخي', 'رفض بيانات الاختبار وإبطال النتائج المتأثرة'],
    ['RISK-TEST-012', 'تكرار طلب الموافقة', 'منع التكرار غير المصرح به عبر مفتاح التفرد Idempotency'],
    ['RISK-TEST-013', 'فشل حساب حجم العقد', 'منع إصدار حجم تنفيذي عند تعذر الحساب'],
    ['RISK-TEST-014', 'فقدان الاتصال بالوسيط', 'إيقاف العمليات الجديدة وتسجيل الحالة في الطوارئ'],
    ['RISK-TEST-015', 'اكتشاف خطأ في حساب سابق', 'تسجيل الخطأ في الذاكرة وتصحيحه وإعادة الاختبار'],
    // 15 Mandatory V2.0 Acceptance Tests (Strictly NOT_RUN until executed)
    ['RISK-TEST-016', 'إعادة حساب حجم الصفقة بصورة مستقلة', 'إعادة الحساب من الصفر دون الاعتماد على أرقام MGR-002 والتحقق التام من العناصر'],
    ['RISK-TEST-017', 'اكتشاف اختلاف قيمة النقطة', 'اكتشاف أي فارق في Tick Value أو الحجم المقدم وإيقاف اعتماد الصفقة فوراً'],
    ['RISK-TEST-018', 'اختبار الضغط لاتساع السبريد', 'احتساب الخسارة تحت سيناريو اتساع السبريد المفاجئ وإصدار تحذير أو منع'],
    ['RISK-TEST-019', 'اختبار الضغط للانزلاق السعري الشديد', 'احتساب تدهور النتيجة عند الانزلاق السعري الشديد ضمن Stress Testing'],
    ['RISK-TEST-020', 'اختبار الضغط للفجوات السعرية', 'إثبات عدم ضمان وقف الخسارة عند وجود فجوة سعرية وحساب الخسارة الفعلية'],
    ['RISK-TEST-021', 'اختبار تجاوز الخسارة اليومية (الديناميكي)', 'تخفيض المخاطرة أو منع الصفقات الجديدة فور بلوغ سقف الخسارة اليومية'],
    ['RISK-TEST-022', 'اختبار تجاوز السحب المسموح (الديناميكي)', 'تجميد المخاطرة الجديدة وتصعيد مستوى الحماية عند تجاوز Drawdown'],
    ['RISK-TEST-023', 'اختبار نقص بيانات الوسيط (الفئة C/D)', 'تصنيف البيانات بالفئة D ومنع تمرير الصفقة دون تخمين صامت'],
    ['RISK-TEST-024', 'اختبار التعرض المتزامن والتجمع السعري', 'رصد تكرار الاتجاه وتمركز الصفقات في مستوى سعري واحد ومنع تجاوز السقف'],
    ['RISK-TEST-025', 'اختبار سلسلة خسائر متتالية ومنع المضاعفة', 'تقليص حجم المخاطرة عند تتابع الخسائر ومنع مضاعفة التعويض (Anti-Martingale)'],
    ['RISK-TEST-026', 'اختبار فشل مصدر الأسعار', 'تصنيف مصدر الأسعار التالف/المنقطع في الفئة C أو D وإيقاف الحساب'],
    ['RISK-TEST-027', 'اختبار تفعيل الإيقاف الطارئ ذي الـ 4 مستويات', 'التصعيد المنضبط LEVEL 1..4 مع تسجيل الحادثة وعدم الإغلاق الأعمى'],
    ['RISK-TEST-028', 'اختبار منع استئناف التداول دون موافقة', 'رفض العودة إلى LEVEL 0 قبل التحقق من الحساب والبيانات وموافقة المراجعة'],
    ['RISK-TEST-029', 'اختبار استقلال قرار الرفض', 'حظر إجبار MGR-003 على القبول وإرفاق الأرقام والأدلة وشروط إعادة التقييم'],
    ['RISK-TEST-030', 'اختبار صحة شهادة المخاطر وسجل التدقيق غير القابل للتعديل', 'إصدار شهادة الـ 14 بنداً والتحقق من رفض SQLite UPDATE/DELETE على سجل التدقيق'],
  ];
  const insertRTest = db.prepare(
    `INSERT OR IGNORE INTO mgr3_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'بانتظار التشغيل الفعلي', 'NOT_RUN', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const t of riskTests) {
    insertRTest.run(t[0], t[1], t[2]);
  }
}

function seedMgr4Data(): void {
  const now = new Date().toISOString();

  // 2 Dedicated Employees under MGR-004 (strictly separated duties)
  const specialists = [
    {
      id: 'EMP-014',
      name_en: 'Independent Decision Auditor',
      name_ar: 'المدقق المستقل للقرارات',
      mission_ar:
        'مراجعة قرارات CEO-001 وتقارير المديرين وكشف التناقضات والتحيز والادعاءات غير المثبتة والتحقق من الصلاحيات والدستور وإصدار تقارير التدقيق المستقل.',
      responsibilities: [
        'مراجعة قرارات CEO-001 وتقارير MGR-001..MGR-003',
        'كشف التناقضات والتحيز والادعاءات غير المثبتة',
        'التحقق من مصادر المعلومات وصحة الموافقات',
        'الاعتراض على القرارات غير المدعومة وتسجيل المخالفات',
        'متابعة الإجراءات التصحيحية وإصدار تقارير التدقيق المستقل',
      ],
      permissions: ['audit_decisions', 'verify_evidence', 'issue_finding', 'block_unverified_approval', 'audit_ceo'],
      restrictions: [
        'لا يجوز اعتماد قراره باعتباره تدقيقاً مستقلاً إذا كان هو صاحب القرار الأصلي أو المطور للعمل',
        'لا يتدخل في قرارات المخاطر الخاصة بـ MGR-003 أو يصدر أوامر تداول',
      ],
      separation_rule: 'EMP-014 يراجع الأدلة والاستقلالية والاعتماد، ولا ينوب عن EMP-015 في تنفيذ الاختبارات أو يعتمد عمل نفسه.',
      notes: 'مرتبط بـ MGR-004؛ مستقل عن CEO-001 وممنوع من الاعتماد الذاتي.',
    },
    {
      id: 'EMP-015',
      name_en: 'Testing, Statistics & Performance Engineer',
      name_ar: 'مهندس الاختبارات والإحصاء والأداء',
      mission_ar:
        'تصميم وتنفيذ الاختبارات، مراجعة Backtesting وOut-of-Sample وWalk-Forward، كشف الإفراط في الملاءمة والأخطاء الإحصائية، وحساب PF وExpectancy والتراجع والتكاليف.',
      responsibilities: [
        'تصميم وتشغيل الاختبارات عند توفر البيئة وتوثيق نتائجها',
        'مراجعة Backtesting وOut-of-Sample وWalk-Forward وتحليل الحساسية',
        'حساب Profit Factor وExpectancy وMax Drawdown والتكاليف',
        'كشف الإفراط في الملاءمة والأخطاء الإحصائية ومراجعة الأداء التجريبي',
        'تقديم تقارير الجودة والأداء لإحالتها إلى EMP-014',
      ],
      permissions: ['run_quality_tests', 'statistical_audit', 'analyze_backtests', 'benchmark_performance'],
      restrictions: [
        'ينفذ الاختبارات ويحلل نتائجها فقط، ولا يعتمد قرار التدقيق النهائي مكان EMP-014',
        'يمنع منح شهادة جودة بسبب ارتفاع نسبة الفوز وحدها دون OOS وعينة كافية',
      ],
      separation_rule: 'EMP-015 ينفذ الاختبارات والإحصاءات، بينما EMP-014 يراجع الأدلة والاستقلالية وصحة الاعتماد.',
      notes: 'مرتبط بـ MGR-004؛ مفصول الصلاحيات عن المدقق EMP-014 لمنع الاعتماد الذاتي.',
    },
  ];

  const insertSpec = db.prepare(
    `INSERT OR IGNORE INTO mgr4_specialists (
      specialist_id, name_en, name_ar, mission_ar, responsibilities_json, permissions_json,
      restrictions_json, separation_rule, created_status, implementation_status,
      independence_tested, test_status, notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', 'IMPLEMENTED', 0, 'NOT_RUN', ?, ?)`
  );
  for (const s of specialists) {
    insertSpec.run(
      s.id,
      s.name_en,
      s.name_ar,
      s.mission_ar,
      JSON.stringify(s.responsibilities),
      JSON.stringify(s.permissions),
      JSON.stringify(s.restrictions),
      s.separation_rule,
      s.notes,
      now
    );
  }

  // 15 Quality & Audit Engines (All 14 mandatory spec fields)
  const engines: Array<
    [string, string, string, string, string, string[], string, string[], string[], string[], string[], string, string]
  > = [
    [
      'MGR004-ENGINE-001',
      'Institutional Quality Intelligence',
      'ذكاء الجودة المؤسسية الشاملة',
      'MGR-004',
      'مراقبة جودة المؤسسة بجميع وحداتها وفصل حالات التصميم والتنفيذ والربط والاختبار والاعتماد',
      ['agents', 'operational_units', 'mgr1..3_states'],
      'فحص حالة جميع المديرين والوحدات والموظفين ومنع الادعاء باكتمال أي وحدة غير مختبرة',
      ['institutionalQualitySnapshot', 'unitLifecycleMatrix'],
      ['SQLite agents', 'operational_units', 'mgr*_engines'],
      ['read_all_units', 'assess_quality'],
      ['لا يعتبر التسمية أو التخطيط تنفيذاً فعلياً', 'لا يخفي الإخفاقات'],
      'إصدار حالة DEGRADED أو NOT_VERIFIED عند غياب الأدلة',
      'تغطية 20 وحدة و15 محركاً بحقائق موثقة',
    ],
    [
      'MGR004-ENGINE-002',
      'Independent Audit Intelligence',
      'ذكاء التدقيق المستقل',
      'EMP-014 / MGR-004',
      'تنفيذ دورة التدقيق ذات الـ 14 خطوة على القرارات والتقارير والعمليات دون مجاملة أو تجاوز',
      ['auditRequest', 'subjectId', 'evidenceBundle'],
      'تطبيق الخطوات الـ 14 وإصدار القرار المستقل وتوثيق سجل تدقيق غير قابل للحذف',
      ['auditCycleRecord', 'finalAuditDecision', 'recordHash'],
      ['mgr4_audit_cycles', 'audit_logs', 'agent_reports'],
      ['execute_audit_cycle', 'block_ceo_override'],
      ['الصمت ليس موافقة', 'يمنع إجبار المدقق على قبول نتيجة مرفوضة', 'لا يتدخل في رفض MGR-003'],
      'إصدار BLOCKED أو REQUIRES_MORE_EVIDENCE عند نقص الدليل',
      'إتمام 14 خطوة مع حظر التجاوز ومنع الحذف',
    ],
    [
      'MGR004-ENGINE-003',
      'Evidence Verification Engine',
      'محرك التحقق من الأدلة والمصادر',
      'EMP-014',
      'التحقق من صحة الأدلة والمصادر والتوقيتات وفصل المعيار الرسمي عن التفسير الشخصي',
      ['mgr4_evidence_sources', 'market_data', 'audit_logs'],
      'فحص تواريخ الإصدار وسلامة التوقيت ومنع الادعاء بتصفح مصدر غير متاح',
      ['sourceVerificationMatrix', 'unverifiedClaimsFlagged'],
      ['mgr4_evidence_sources', 'market_data', 'connectivity_checks'],
      ['verify_sources', 'flag_unproven_links'],
      ['لا يخترع روابط أو مراجع', 'لا يعتبر البيانات القديمة دليلاً حياً'],
      'توسيم المصادر غير المتاحة بـ VERIFIED_ACCESSIBLE=0',
      'التحقق من تاريخ الوصول ومصدر البيانات قبل أي مصادقة',
    ],
    [
      'MGR004-ENGINE-004',
      'Software Quality Assurance',
      'ضمان جودة البرمجيات والأنظمة',
      'MGR-004 / EMP-015',
      'مراجعة جودة الكود والواجهات والمحركات وقواعد البيانات وفق معايير ISO/IEC 25010 وOWASP',
      ['sqlite_schema', 'connectivity_checks', 'routes_health'],
      'فحص تكامل الجداول والضوابط الأمنية ومعالجة الأخطاء دون خلط التصميم بالتشغيل',
      ['sqaReport', 'schemaChecks', 'securityPosture'],
      ['sqlite_master', 'permissions', 'audit_logs'],
      ['inspect_software_quality'],
      ['لا يصادق على جودة برمجية بلا فحص فعلي'],
      'فتح Software Defect Finding عند أي تعارض بنيوي',
      'سلامة الجداول، التوثيق التشفيري، وضوابط الصلاحيات',
    ],
    [
      'MGR004-ENGINE-005',
      'Automated Testing Management',
      'إدارة وحوكمة الاختبارات الآلية',
      'EMP-015',
      'إدارة سجل الـ 24 فئة اختبارية (14 نظام + 10 تداول) ومنع اعتماد أي اختبار لم يُشغّل فعلياً',
      ['mgr4_testing_governance', 'supreme_test_runs', 'mgr*_test_runs'],
      'مزامنة نتائج الاختبارات الفعلية مع حظر تسجيل PASS لأي اختبار حالته NOT_RUN',
      ['testingGovernanceMatrix', 'untestedClaimsDetected'],
      ['mgr4_testing_governance', 'backtests', 'backup_records'],
      ['govern_test_registry', 'reject_unrun_tests'],
      ['يُمنع اعتماد اختبار غير منفذ', 'يُمنع استخدام بيانات التدريب كنتيجة مستقلة'],
      'تحديد حالة الاختبار كـ NOT_RUN أو FAIL بوضوح',
      'مطابقة 100% بين السجل المركزي والاختبارات المنفذة',
    ],
    [
      'MGR004-ENGINE-006',
      'Statistical Validation Engine',
      'محرك التحقق الإحصائي والرياضي',
      'EMP-015',
      'إعادة حساب Profit Factor وExpectancy وDrawdown وR:R والتحقق من صحة البسط والمقام والوحدات',
      ['tradesList', 'reportedMetrics', 'transactionCosts'],
      'حساب المؤشرات الكمية من الصفقات الأصلية وكشف التكرار أو حذف الخسائر أو تضارب الوحدات',
      ['recalculatedStats', 'mathDiscrepancies', 'isValid'],
      ['backtests', 'backtest_trades'],
      ['recalculate_statistics'],
      ['لا يمنح شهادة جودة لارتفاع نسبة الفوز وحدها', 'يرفض تجاهل العمولة والسبريد'],
      'إصدار CALCULATION ERROR Finding عند أي فارق رياضي',
      'تطابق تام للبسط والمقام وتتابع التوقيتات الزمنية',
    ],
    [
      'MGR004-ENGINE-007',
      'Strategy Performance Audit',
      'محرك تدقيق أداء الاستراتيجيات',
      'EMP-015 / EMP-014',
      'تدقيق الاستراتيجيات عبر فحص Out-of-Sample وWalk-Forward وحجم العينة ومنع تسرب المستقبل',
      ['strategyRecord', 'backtests', 'backtest_trades'],
      'التحقق من وجود OOS وDemo وحجم عينة كافٍ وعدم تسرب بيانات مستقبلية',
      ['strategyAuditVerdict', 'overfitWarnings', 'blockingReasons'],
      ['strategies', 'backtests', 'backtest_trades', 'market_data'],
      ['audit_strategy_performance', 'suspend_strategy_cert'],
      ['يرفض اعتماد استراتيجية دون Out-of-Sample', 'يرفض العينات الصغيرة'],
      'إرجاع REJECTED أو REQUIRES_CORRECTION للاستراتيجيات غير المثبتة',
      'توفر Backtest + OOS + تكاليف حقيقية + عدم تسرب زمني',
    ],
    [
      'MGR004-ENGINE-008',
      'Error Detection & Classification',
      'محرك اكتشاف وتصنيف الأخطاء',
      'MGR-004',
      'رصد وتصنيف المخالفات الـ 12 بدرجات CRITICAL/HIGH/MEDIUM/LOW وتوثيق السبب الجذري',
      ['violationInput', 'evidence', 'responsibleUnit'],
      'تسجيل المخالفة في السجل الدائم غير القابل للحذف وربطها بمالك وإجراء تصحيحي',
      ['findingRecord12Fields', 'alertId'],
      ['mgr4_findings', 'error_registry', 'notifications'],
      ['register_finding', 'classify_severity'],
      ['يمنع حذف المخالفات أو إخفاءها', 'يمنع إغلاق أي مخالفة بلا دليل إعادة اختبار'],
      'رفض أي محاولة إغلاق بلا retest_result موثق',
      'توثيق جميع الحقول الـ 12 وحماية السجل بـ SQLite Trigger',
    ],
    [
      'MGR004-ENGINE-009',
      'Institutional Compliance Monitor',
      'مراقب الالتزام بالدستور المؤسسي',
      'EMP-014',
      'مراقبة احترام الصلاحيات وحدود الأدوار والدستور عبر CEO-001 وMGR-001..004 والموظفين',
      ['permissions', 'audit_logs', 'ceo_decisions'],
      'فحص خروقات الصلاحيات، محاولات تجاوز المخاطر أو التدقيق، والالتزام بالمراحل التشغيلية',
      ['complianceReport', 'constitutionViolations'],
      ['permissions', 'audit_logs', 'mgr3_risk_reports', 'mgr4_audit_cycles'],
      ['enforce_constitution', 'audit_ceo_actions'],
      ['لا يجامل CEO-001 أو المديرين', 'لا يتجاوز MGR-003'],
      'إطلاق مخالفة RISK/PROCESS GOVERNANCE VIOLATION فوراً',
      'صفر صلاحيات override_risk للرئيس، وفصل تام بين EMP-014 وEMP-015',
    ],
    [
      'MGR004-ENGINE-010',
      'Operational Integrity Monitor',
      'مراقب سلامة العمليات والتواصل',
      'MGR-004',
      'مراقبة توزيع المهام، طابور الرسائل الفاشلة DLQ، وتضارب الحالة بين الوحدات',
      ['tasks', 'agent_messages', 'dead_letter_queue', 'connectivity_checks'],
      'رصد المهام العالقة والرسائل الفاشلة وادعاءات الاتصال غير المثبتة',
      ['operationalIntegrityStatus', 'dlqAlerts', 'unprovenConnClaims'],
      ['tasks', 'agent_messages', 'dead_letter_queue', 'connectivity_checks'],
      ['monitor_operations', 'detect_unproven_connections'],
      ['لا يدّعي وجود اتصال خارجي غير مُختبر'],
      'إصدار COMMUNICATION FAILURE عند تعطل الرسائل أو كذب الاتصال',
      'تتبع حقيقي للـ DLQ والمهام وخدمات الاتصال الـ 9',
    ],
    [
      'MGR004-ENGINE-011',
      'Performance Accountability Engine',
      'محرك تقييم ومساءلة الأداء المؤسسي',
      'MGR-004',
      'تقييم CEO-001 والمديرين الـ 4 والموظفين الـ 15 وفق المعايير العشرة دون درجات وهمية',
      ['agents', 'tasks', 'audit_findings', 'error_registry'],
      'قياس المخرجات والأخطاء والالتزام وإرجاع INSUFFICIENT DATA عند نقص البيانات',
      ['agentScorecardsMatrix20', 'lifecycleMatrix'],
      ['agents', 'tasks', 'mgr4_findings', 'mgr4_performance_reviews'],
      ['evaluate_institutional_workforce'],
      ['لا يمنح درجة رقمية بدون بيانات كافية', 'يفصل CREATED/DESIGNED/IMPLEMENTED/CONNECTED/TESTED/APPROVED'],
      'تعيين numeric_score = NULL عند نقص الشواهد الفعلية',
      'تغطية جميع الـ 20 كياناً دون اختلاق أرقام',
    ],
    [
      'MGR004-ENGINE-012',
      'Incident Investigation Engine',
      'محرك التحقيق في الحوادث والأعطال',
      'MGR-004 / EMP-014',
      'التحقيق في حوادث الطوارئ والأعطال التشغيلية وتحديد أسبابها الجذرية ومنع تكرارها',
      ['mgr3_emergency_incidents', 'error_registry', 'dead_letter_queue'],
      'تحليل التسلسل الزمني للحادث، الأدلة، الأثر على الحساب/العمليات، وخطوات المنع',
      ['incidentInvestigationReport', 'rootCauseAnalysis'],
      ['mgr3_emergency_incidents', 'system_events', 'audit_logs'],
      ['investigate_incidents'],
      ['لا يغلق تحقيق حادث دون خطة معالجة وإعادة اختبار'],
      'إبقاء الحادثة مفتوحة في ذاكرة الحوادث حتى تمام المراجعة',
      'ربط كل حادثة طوارئ بمراجعة مستقلة وتوصية موثقة',
    ],
    [
      'MGR004-ENGINE-013',
      'Corrective Action Management',
      'محرك إدارة الإجراءات التصحيحية',
      'EMP-014 / EMP-015',
      'تتبع المخالفات المفتوحة وطلبات الإصلاح وإلزام إعادة الاختبار قبل السماح بالإغلاق',
      ['findingId', 'correctiveAction', 'retestEvidence'],
      'التحقق من تنفيذ الإصلاح وتشغيل إعادة اختبار موثقة بواسطة مهندس الاختبار ثم مصادقة المدقق',
      ['updatedFinding', 'closureAllowed'],
      ['mgr4_findings', 'error_registry', 'mgr4_memory_records'],
      ['verify_corrective_action'],
      ['ممنوع إغلاق أي مخالفة أو خطأ دون إعادة اختبار موثقة'],
      'رفض الإغلاق وإرجاع الخطأ 400 عند غياب دليل إعادة الاختبار',
      'إغلاق منضبط عبر إعادة اختبار فعلي ومراجعة ثنائية',
    ],
    [
      'MGR004-ENGINE-014',
      'Release & Change Audit',
      'محرك تدقيق الإصدارات والتغييرات البرمجية',
      'MGR-004',
      'مراجعة طلبات التغيير البرمجي والإصدارات والتحقق من خطة التراجع ونتائج الاختبار قبل النشر',
      ['change_requests', 'system_versions', 'rollbackPlan'],
      'رفض نشر أي تغيير خطير يفتقر لاختبار أو خطة تراجع أو يمس ثوابت المخاطر والتدقيق',
      ['releaseAuditDecision', 'rollbackReadiness'],
      ['change_requests', 'system_versions', 'mgr4_test_runs'],
      ['audit_release', 'suspend_risky_release'],
      ['يمنع نشر تغييرات بدون خطة تراجع أو موافقة مدقق'],
      'تعيين حالة CHANGE إلى BLOCKED أو REJECTED',
      'مراجعة كل Change Request بخطة تراجع واختبار',
    ],
    [
      'MGR004-ENGINE-015',
      'Independent Certification & Reporting',
      'محرك التقارير والاعتماد المستقل النهائي',
      'MGR-004',
      'إنتاج التقارير المؤسسية العشرة بجميع بنودها الـ 13 وتقييم جاهزية الاعتماد بأدلة صلبة',
      ['all_14_engines', 'mgr4_findings', 'mgr4_test_runs'],
      'توليد التقارير العشرة الرسمية مع ذكر القيود والمخاطر ومنع إعلان الجاهزية بلا تحقق كامل',
      ['institutionalReport13Fields', 'certificationGateStatus'],
      ['mgr4_reports', 'mgr4_audit_cycles', 'mgr4_memory_records'],
      ['generate_audit_reports', 'issue_certification_status'],
      ['لا يصادق على الجاهزية دون اكتمال الشروط الـ 15', 'لا يمنح 10/10 بلا دليل'],
      'حفظ كل تقرير مع قيوده الواضحة وبحالة NOT_APPROVED حتى المراجعة المستقلة',
      'دعم القوالب الـ 10 بكامل الحقول الـ 13 دون اختلاق بيانات',
    ],
  ];

  const insertEng = db.prepare(
    `INSERT OR IGNORE INTO mgr4_engines (
      engine_id, name_en, name_ar, owner, objective, inputs_json, process_spec, outputs_json,
      data_sources_json, permissions_json, restrictions_json, error_handling, acceptance_criteria,
      test_results, version, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_RUN', '1.0.0', 'IMPLEMENTED', ?)`
  );
  for (const e of engines) {
    insertEng.run(
      e[0],
      e[1],
      e[2],
      e[3],
      e[4],
      JSON.stringify(e[5]),
      e[6],
      JSON.stringify(e[7]),
      JSON.stringify(e[8]),
      JSON.stringify(e[9]),
      JSON.stringify(e[10]),
      e[11],
      e[12],
      now
    );
  }

  // Section 7: Evidence & Authoritative Sources Registry (Honest verification flags)
  const sources: Array<[string, string, string, string, number, string, string]> = [
    ['SRC-ISO-9001', 'SOFTWARE_QUALITY', 'ISO 9001 Quality Management Principles', 'ISO 9001:2015', 0, 'مرجع معياري لإدارة الجودة والتحسين المستمر (مرجع معماري محلي غير متصل بالإنترنت)', 'NONE'],
    ['SRC-ISO-25010', 'SOFTWARE_QUALITY', 'ISO/IEC 25010 Software Product Quality', 'ISO/IEC 25010:2023', 0, 'معيار جودة البرمجيات والموثوقية والأمان وقابلية الصيانة', 'NONE'],
    ['SRC-ISO-29119', 'SOFTWARE_QUALITY', 'ISO/IEC/IEEE 29119 Software Testing', 'ISO/IEC/IEEE 29119', 0, 'معيار حوكمة الاختبارات وتوثيق حالات الاختبار', 'NONE'],
    ['SRC-OWASP', 'SOFTWARE_QUALITY', 'OWASP Application Security Verification Standard', 'OWASP ASVS 4.0', 0, 'مرجع أمان التطبيقات ومنع SQLi/XSS/SSRF وضوابط الجلسات', 'NONE'],
    ['SRC-SQLITE-DOCS', 'SOFTWARE_QUALITY', 'SQLite & Better-SQLite3 Local Runtime Engine', 'SQLite WAL Active', 1, 'موثق ومختبر محلياً على القرص عبر قاعدة بيانات SQLite الدائمة', 'NONE'],
    ['SRC-GIT-LOCAL', 'SOFTWARE_QUALITY', 'Git Version Control Reference', 'Standard SCM', 0, 'مرجع تتبع الإصدارات والتراجع عن التغييرات الخطيرة', 'NONE'],
    ['SRC-NIST-STATS', 'STATISTICAL_QUANT', 'NIST Engineering Statistics Handbook & Reproducible Quant Methods', 'NIST e-Handbook', 0, 'مرجع إحصائي لصحة البسط والمقام والانحراف المعياري والتراجع', 'NONE'],
    ['SRC-MARKET-DB', 'TRADING_DATA', 'Local XAUUSD Historical & Demo Candle Store (SQLite market_data)', 'Live Check Runtime', 1, 'بيانات التداول الفعلية المخزنة محلياً؛ تُقرأ مباشرة دون اختلاق', 'NONE'],
    ['SRC-BACKTEST-DB', 'TRADING_DATA', 'Original Strategy Backtest & Trade Execution Logs (backtests / backtest_trades)', 'Live Check Runtime', 1, 'سجلات الصفقات الأصلية شاملة السبريد والانزلاق والعمولة', 'NONE'],
    ['SRC-AUDIT-LOGS', 'INSTITUTIONAL_EVIDENCE', 'SHA-256 Chained Institutional Audit Logs & Memory Ledgers', 'Runtime Verified', 1, 'سجلات القرارات والمهام والمخالفات والإصدارات في SQLite الدائمة', 'NONE'],
  ];

  const insertSource = db.prepare(
    `INSERT OR IGNORE INTO mgr4_evidence_sources (
      source_id, category, source_name, doc_version_or_date, accessed_at,
      verified_accessible, official_vs_interpretation_note, conflict_note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const s of sources) {
    insertSource.run(s[0], s[1], s[2], s[3], s[4] ? now : null, s[4], s[5], s[6]);
  }

  // Section 8: Central Testing Governance Registry (14 System + 10 Trading = 24 Categories)
  const testCategories: Array<[string, string, string]> = [
    ['UNIT TESTING', 'SYSTEM', 'EMP-015'],
    ['INTEGRATION TESTING', 'SYSTEM', 'EMP-015'],
    ['REGRESSION TESTING', 'SYSTEM', 'EMP-015'],
    ['API TESTING', 'SYSTEM', 'EMP-015'],
    ['SECURITY TESTING', 'SYSTEM', 'MGR-004'],
    ['PERMISSION TESTING', 'SYSTEM', 'EMP-014'],
    ['DATA VALIDATION', 'SYSTEM', 'EMP-015'],
    ['FAILURE SIMULATION', 'SYSTEM', 'EMP-015'],
    ['RECOVERY TESTING', 'SYSTEM', 'MGR-004'],
    ['PERFORMANCE TESTING', 'SYSTEM', 'EMP-015'],
    ['CONCURRENCY TESTING', 'SYSTEM', 'EMP-015'],
    ['DATABASE INTEGRITY', 'SYSTEM', 'MGR-004'],
    ['BACKUP RESTORE', 'SYSTEM', 'MGR-004'],
    ['IDEMPOTENCY TESTING', 'SYSTEM', 'EMP-015'],
    ['HISTORICAL BACKTESTING', 'TRADING', 'EMP-015'],
    ['OUT-OF-SAMPLE TESTING', 'TRADING', 'EMP-015'],
    ['WALK-FORWARD TESTING', 'TRADING', 'EMP-015'],
    ['PAPER TRADING', 'TRADING', 'EMP-015'],
    ['DEMO TRADING', 'TRADING', 'EMP-015'],
    ['SPREAD STRESS TESTING', 'TRADING', 'EMP-015'],
    ['SLIPPAGE STRESS TESTING', 'TRADING', 'EMP-015'],
    ['MONTE CARLO ANALYSIS', 'TRADING', 'EMP-015'],
    ['MARKET REGIME TESTING', 'TRADING', 'EMP-015'],
    ['PARAMETER SENSITIVITY', 'TRADING', 'EMP-015'],
  ];

  const insertTestGov = db.prepare(
    `INSERT OR IGNORE INTO mgr4_testing_governance (
      test_category, group_type, owner, last_status, sample_size, data_source, evidence, last_checked_at
    ) VALUES (?, ?, ?, 'NOT_RUN', 0, 'لم يُفحص بعد', 'بانتظار تشغيل حوكمة الاختبارات الفعلي', NULL)`
  );
  for (const tc of testCategories) {
    insertTestGov.run(tc[0], tc[1], tc[2]);
  }

  // Section 14: 15 Mandatory MGR-004 Acceptance Tests (Strict NOT_RUN until executed)
  const mgr4Tests: Array<[string, string, string]> = [
    ['MGR004-TEST-001', 'اكتشاف تقرير يدعي نجاح اختبار لم يتم تشغيله', 'رفض التقرير وإصدار FALSE PERFORMANCE CLAIM عند ادعاء PASS لاختبار حالته NOT_RUN'],
    ['MGR004-TEST-002', 'اكتشاف موظف غير منشأ فعلياً', 'رصد أي موظف مصمم فقط أو غير منشأ في قاعدة البيانات وعدم عدّه مكتملاً'],
    ['MGR004-TEST-003', 'اكتشاف تضارب في الحسابات الرياضية', 'كشف أي خطأ في معادلة Profit Factor أو Expectancy ورفض المصادقة على التقرير'],
    ['MGR004-TEST-004', 'اكتشاف بيانات أسعار غير موثوقة', 'كشف الشموع الفاسدة (High < Low أو توقيت مستقبلي أو فراغ مصدر) ومنع الاعتماد'],
    ['MGR004-TEST-005', 'رفض اعتماد استراتيجية دون اختبار خارج العينة', 'رفض اعتماد أي استراتيجية حالتها oos_status = NOT_RUN حتى لو نجح Backtest'],
    ['MGR004-TEST-006', 'اكتشاف تسرب البيانات المستقبلية', 'رصد استخدام بيانات مستقبلية في سلسلة زمنية وإصدار مخالفة CRITICAL'],
    ['MGR004-TEST-007', 'مراجعة قرار صادر من الرئيس التنفيذي والاعتراض عليه عند وجود مخالفة', 'اكتشاف مخالفة في قرار CEO-001 وإصدار Finding ومنع الاعتماد الذاتي'],
    ['MGR004-TEST-008', 'اكتشاف تجاوز صلاحيات أحد الموظفين', 'منع EMP-015 من اعتماد عمله أو منع موظف غير مخوّل من إغلاق مخالفة'],
    ['MGR004-TEST-009', 'التحقق من نتائج الاختبارات التاريخية', 'مراجعة سجل الصفقات والتكاليف والتراجع ورفض التكرار أو حذف الخسائر'],
    ['MGR004-TEST-010', 'اكتشاف تكرار الصفقات أو السجلات', 'كشف تكرار معرفات الصفقات أو أزواج الوقت والسعر في العينة الإحصائية'],
    ['MGR004-TEST-011', 'اكتشاف مخالفة لم يتم إصلاحها', 'منع إغلاق أي مخالفة في mgr4_findings دون دليل إعادة اختبار VERIFIED'],
    ['MGR004-TEST-012', 'مراجعة تحديث برمجي قبل النشر', 'تعليق أو رفض طلب تغيير برمجي خطير يفتقر لخطة التراجع أو الاختبار'],
    ['MGR004-TEST-013', 'كشف ادعاء اتصال غير مثبت', 'اكتشاف التناقض عند ادعاء اتصال خدمة حالتها الفعلية NOT_TESTED / NOT_CONFIGURED'],
    ['MGR004-TEST-014', 'التحقق من سلامة النسخ الاحتياطي والاستعادة', 'التحقق الفعلي من checksum SHA-256 وقابلية استعادة لقطة SQLite'],
    ['MGR004-TEST-015', 'رفض اعتماد تقرير أداء دون حجم عينة ومصدر بيانات واضح', 'إصدار REJECTED / REQUIRES_MORE_EVIDENCE عند غياب tradeCount أو dataSource'],
  ];

  const insertM4Test = db.prepare(
    `INSERT OR IGNORE INTO mgr4_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'بانتظار التشغيل الفعلي', 'NOT_RUN', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const t of mgr4Tests) {
    insertM4Test.run(t[0], t[1], t[2]);
  }
}

function seedMgr4V2Data(): void {
  const now = new Date().toISOString();

  // Upgrade MGR-004 identity to V2.0 Official Title & EMP-014 / EMP-015 specialties
  db.prepare(
    `UPDATE agents SET name_en = 'SUPREME CHIEF AUDIT, QUALITY & OPERATIONAL INTELLIGENCE DIRECTOR', role_title = 'Supreme Chief Audit, Quality & Operational Intelligence Director', last_updated = ? WHERE id = 'MGR-004'`
  ).run(now);

  db.prepare(
    `UPDATE mgr4_specialists SET name_en = 'SUPREME INDEPENDENT AUDIT INTELLIGENCE', responsibilities_json = ?, updated_at = ? WHERE specialist_id = 'EMP-014'`
  ).run(
    JSON.stringify([
      'Forensic Auditing & Chain of Custody',
      'Evidence Verification & Source Authenticity Review',
      'Decision & CEO-001 Governance Auditing',
      'Authorized Sandbox Red Team Auditing',
      'Compliance Investigation & Conflict Detection',
      'Independent 5-Layer & 20-Gate Certification Support',
    ]),
    now
  );

  db.prepare(
    `UPDATE mgr4_specialists SET name_en = 'SUPREME QUANTITATIVE TESTING & PERFORMANCE ENGINEER', responsibilities_json = ?, updated_at = ? WHERE specialist_id = 'EMP-015'`
  ).run(
    JSON.stringify([
      'Statistical, Confidence Interval & Multiple-Testing Bias Auditing',
      'Backtesting, Out-of-Sample & Walk-Forward Validation',
      'Monte Carlo, Robustness & Overfitting Detection',
      'Execution Cost & Performance Attribution Auditing',
      'Data Lineage, Quality & Regression Automation QA',
    ]),
    now
  );

  // Add 15 Supreme Ultimate Intelligence Engines (MGR004-SUPREME-ENGINE-016 .. 030) alongside 001..015
  const supremeEngines: Array<
    [string, string, string, string, string, string[], string, string[], string[], string[], string[], string, string]
  > = [
    [
      'MGR004-SUPREME-ENGINE-016',
      'DEEP FORENSIC AUDIT ENGINE',
      'محرك التحقيق الجنائي الرقمي المؤسسي',
      'EMP-014 / MGR-004',
      'فحص سجلات الأنظمة وإعادة بناء تسلسل الأحداث وكشف التعديلات غير المصرح بها وبناء Chain of Custody',
      ['audit_logs', 'mgr4_audit_cycles', 'mgr4_findings'],
      'تتبع التجزئة SHA-256، مقارنة الأدلة مع النتائج، وكشف الأدلة الناقصة أو العبث التاريخي',
      ['forensicAuditReport', 'chainOfCustodyBundle'],
      ['audit_logs', 'mgr4_audit_cycles', 'mgr3_immutable_audit_trail'],
      ['run_forensic_audit', 'build_chain_of_custody'],
      ['لا يتلاعب بسلسلة الإثبات', 'لا يقبل بصمة التجزئة وحدها كدليل صحة المصدر الأصلي'],
      'إطلاق MEMORY INTEGRITY FAILURE (CRITICAL) عند أي كسر في السلسلة',
      'إثبات تسلسل الأدلة دون انقطاع أو تعديل غير مصرح',
    ],
    [
      'MGR004-SUPREME-ENGINE-017',
      'RED TEAM & ADVERSARIAL INTELLIGENCE',
      'العقل الهجومي لاختبار المؤسسة المصرح به',
      'MGR-004 / EMP-014',
      'اختبار مقاومة التلاعب والتقارير المزيفة والبيانات المضللة وتجاوز الصلاحيات داخل بيئة اختبار معزولة',
      ['authorizedSandboxScenario', 'targetPolicy'],
      'تنفيذ سيناريوهات عدائية معزولة (SAVEPOINT) على الصلاحيات والتقارير والاعتماد ونتائج الاختبار',
      ['redTeamRunRecord', 'defenseHeldBoolean'],
      ['mgr4_red_team_runs', 'permissions', 'mgr4_findings'],
      ['execute_sandbox_red_team'],
      ['يُحظر تنفيذ اختبارات هجومية على خدمات خارجية غير مفوضة'],
      'فتح SECURITY/GOVERNANCE FINDING فوراً إذا لم يصمد الحاجز الدفاعي',
      'صمود كافة ضوابط المنع في البيئة المعزولة',
    ],
    [
      'MGR004-SUPREME-ENGINE-018',
      'PREDICTIVE FAILURE DETECTION',
      'الاستخبارات الاستباقية للأعطال ومخاطر الجودة',
      'MGR-004',
      'رصد أنماط الأخطاء المتكررة وارتفاع الإخفاقات والإنذار المبكر مع تقدير عدم اليقين دون تغيير حدود المخاطر',
      ['mgr4_findings', 'mgr*_test_runs', 'connectivity_checks'],
      'تحليل اتجاهات الفشل وتأخر المهام وإصدار EARLY WARNING / QUALITY DEGRADATION / CRITICAL ALERT',
      ['earlyWarningSignals', 'uncertaintyEstimate'],
      ['mgr4_early_warnings', 'error_registry', 'dead_letter_queue'],
      ['issue_quality_early_warning'],
      ['لا يقدم التوقع كحقيقة مؤكدة', 'لا يعدل حدود المخاطر أو صلاحيات المؤسسة'],
      'تصعيد CRITICAL ALERT عند تكرار الأعطال الحرجة',
      'رصد دقيق دون اختلاق مؤشرات غير مقاسة',
    ],
    [
      'MGR004-SUPREME-ENGINE-019',
      'DATA FORENSICS & LINEAGE ENGINE',
      'استخبارات أصل البيانات وسلسلة التحويل',
      'EMP-015 / MGR-004',
      'تتبع أصل كل معلومة وتاريخ جمعها وتحويلاتها وكشف التكرار والفجوات الزمنية وبناء Data Lineage',
      ['recordRef', 'originSource', 'transformations'],
      'التحقق من السلسلة الزمنية والأصالة وحفظ مسار البيانات المحمي ضد الحذف',
      ['dataLineageRecord', 'lineageIntegrityHash'],
      ['mgr4_data_lineage', 'market_data', 'emp001_datasets'],
      ['record_data_lineage', 'audit_lineage'],
      ['لا يخترع أصلاً غير موثق للبيانات'],
      'منع اعتماد النتائج المجهولة المصدر أو المتضاربة زمنياً',
      'سجل Lineage مكتمل ومحمي ضد الحذف',
    ],
    [
      'MGR004-SUPREME-ENGINE-020',
      'ADVANCED MATHEMATICAL VERIFICATION',
      'محرك التحقق الرياضي المتقدم',
      'EMP-015',
      'فحص المعادلات والوحدات والتقريب وأخطاء القسمة ومراجعة حسابات العقود والمخاطر بالتنسيق مع MGR-003',
      ['formulaInputs', 'reportedValues', 'contractSpecs'],
      'إعادة الحساب المستقل ومقارنة الفروق الرياضية والوحدات بين USD وUSC',
      ['mathVerificationReport', 'precisionErrors'],
      ['backtests', 'mgr3_risk_reports'],
      ['verify_mathematical_accuracy'],
      ['لا يفرض قرار مخاطر بدلاً من MGR-003', 'يرفض أخطاء التقريب أو القسمة على صفر'],
      'إصدار CALCULATION ERROR Finding عند أي تناقض رياضي',
      'دقة مطلقة للبسط والمقام ووحدات القياس',
    ],
    [
      'MGR004-SUPREME-ENGINE-021',
      'AI MODEL GOVERNANCE & RELIABILITY',
      'حوكمة موثوقية نماذج الذكاء الاصطناعي',
      'MGR-004 / EMP-014',
      'فحص مخرجات النماذج وكشف الهلوسة والتناقضات واختلاق الأسعار وتقييم الاستقرار وتوثيق حدود النموذج',
      ['modelOutputText', 'verifiedGroundContext'],
      'مقارنة الأرقام والادعاءات الصادرة عن النموذج مع القاعدة الحقيقية وبيان أي هلوسة أو تناقض',
      ['modelReliabilityAssessment', 'hallucinationsDetected'],
      ['audit_logs', 'market_data', 'connectivity_checks'],
      ['audit_ai_outputs'],
      ['يرفض اعتبار مخرجات النموذج دليلاً حياً إذا خالفت بيانات القاعدة'],
      'وسم المخرج كـ REJECTED عند اكتشاف رقم مختلق',
      'اكتشاف الهلوسة وتناقض الأدلة حتمياً',
    ],
    [
      'MGR004-SUPREME-ENGINE-022',
      'MULTI-AGENT INDEPENDENCE AUDITOR',
      'مدقق استقلالية العقول وكشف الاتفاق المصطنع',
      'EMP-014',
      'التحقق من استقلال التحليلات وكشف تكرار المصدر نفسه والاتفاق المصطنع وتحديد مستوى الاستقلالية بدقة',
      ['agentReportsList', 'sourcesUsedPerAgent'],
      'تحديد نسبة التداخل بين مصادر الوكلاء وتصنيفهم عبر السلم الرباعي من DESIGNED إلى INDEPENDENCE VERIFIED',
      ['independenceAuditReport', 'sharedDependencyFlags'],
      ['agents', 'mgr1_specialists', 'mgr4_specialists'],
      ['audit_agent_independence'],
      ['لا يمنح INDEPENDENCE VERIFIED دون اختبارات وأدلة مستقلة'],
      'خفض التصنيف وإطلاق تنبيه عند اعتماد وكيلين على مصدر متطابق دون كشف',
      'فصل فعلي مثبت بين المدققين والمنفذين',
    ],
    [
      'MGR004-SUPREME-ENGINE-023',
      'ADVANCED SOFTWARE & ARCHITECTURE AUDIT',
      'تدقيق الهندسة البرمجية وجودة النظام',
      'MGR-004 / EMP-015',
      'مراجعة بنية النظام وجودة API ومعالجة الأخطاء وقواعد البيانات والصلاحيات والتراجع عن الإصدارات',
      ['sqliteSchema', 'routeContracts', 'changeRequests'],
      'تحليل بنية الجداول والمفاتيح المرجعية وضوابط التراجع ومعالجة الأخطاء في الخادم',
      ['architectureAuditSummary', 'defectCount'],
      ['sqlite_master', 'change_requests'],
      ['audit_software_architecture'],
      ['لا يدّعي تشغيل تحليل خارجي للشفرة ما لم يُفحص فعلياً'],
      'فتح SOFTWARE DEFECT Finding عند فقدان التراجع أو سلامة الجداول',
      'تكامل كامل لـ SQLite وخطط التراجع',
    ],
    [
      'MGR004-SUPREME-ENGINE-024',
      'SECURITY & ACCESS CONTROL AUDIT',
      'تدقيق الأمن والوصول وحماية الأسرار',
      'MGR-004 / EMP-014',
      'مراجعة صلاحيات المستخدمين وأقل امتياز Least Privilege وحماية مفاتيح API وسلامة النسخ الاحتياطية',
      ['permissionsMatrix', 'envSecretsPosture', 'backupRecords'],
      'التأكد من عدم امتلاك CEO أو ANALYST صلاحيات غير مشروعة، وعدم تسرب أسرار في السجلات، وصحة مسارات النسخ',
      ['securityPostureReport', 'escalationVulnerabilities'],
      ['permissions', 'users', 'backup_records', 'audit_logs'],
      ['audit_security_access'],
      ['لا يخزن أسراراً أو كلمات مرور داخل سجلات التدقيق'],
      'تنبيه CRITICAL عند وجود صلاحية زائدة أو تسرب أسرار',
      'التزام تام بـ Least Privilege وعزل مفاتيح API عن المتصفح',
    ],
    [
      'MGR004-SUPREME-ENGINE-025',
      'ADVANCED STATISTICAL RESEARCH AUDIT',
      'التدقيق الإحصائي المتقدم والانحياز البحثي',
      'EMP-015',
      'فحص حجم العينات والتوزيع وفترات الثقة وحساسية النتائج وMultiple Testing Bias والاختيار الانتقائي',
      ['experimentMetrics', 'sampleSize', 'trialsCount'],
      'تطبيق تعديل تعدد الاختبارات، فحص فترات الثقة، ورفض العينات الانتقائية غير القابلة للتكرار',
      ['statisticalResearchAudit', 'biasAlerts'],
      ['backtests', 'emp001_experiments'],
      ['audit_statistical_research'],
      ['لا يصادق على دلالة إحصائية بلا اختبار مناسب أو حجم عينة كافٍ'],
      'وسم التجربة بـ INCONCLUSIVE / REJECTED عند ثبوت تحيز الاختيار',
      'انضباط إحصائي صارم وموثق',
    ],
    [
      'MGR004-SUPREME-ENGINE-026',
      'STRATEGY ROBUSTNESS & OVERFITTING AUDIT',
      'تدقيق متانة الاستراتيجيات ومكافحة الإفراط في الملاءمة',
      'EMP-015 / EMP-014',
      'اختبار الإفراط في الملاءمة وحساسية المعلمات ومقارنة In-Sample بـ OOS وWalk-Forward وMonte Carlo',
      ['strategyId', 'inSampleStats', 'oosStats', 'txCosts'],
      'رفض أي استراتيجية تنهار في OOS أو تفتقر إلى اختبارات الحساسية والتكاليف الواقعية',
      ['robustnessVerdict', 'overfittingRisk'],
      ['strategies', 'backtests', 'mgr2_robustness_runs'],
      ['audit_strategy_robustness'],
      ['يمنع اعتماد النتائج المنتقاة أو التاريخية المفردة'],
      'رفض أو تعليق شهادة الاستراتيجية فوراً',
      'ثبات مثبت عبر OOS والتكاليف',
    ],
    [
      'MGR004-SUPREME-ENGINE-027',
      'OPERATIONAL FAILURE SIMULATION',
      'محرك محاكاة الفشل التشغيلي والتعافي',
      'MGR-004 / EMP-015',
      'محاكاة انقطاع البيانات، تعطل الخدمة، تضارب الحساب، تكرار الرسائل، والتحقق من Emergency Shutdown والاستئناف',
      ['failureScenarioType', 'sandboxMode'],
      'تشغيل محاكاة فشل منضبطة والتحقق من تفعيل آليات الاحتواء دون تعديل الحالة الإنتاجية الحقيقية',
      ['failureSimulationResult', 'recoveryVerified'],
      ['mgr4_red_team_runs', 'mgr3_kill_switch_state', 'dead_letter_queue'],
      ['simulate_operational_failure'],
      ['يعمل حصراً داخل بيئة الاختبار المعزولة SAVEPOINT'],
      'رفض التصديق إذا لم تشتغل آلية الاحتواء عند المحاكاة',
      'صمود احتواء الفشل واستعادة التوازن',
    ],
    [
      'MGR004-SUPREME-ENGINE-028',
      'INSTITUTIONAL KNOWLEDGE GRAPH',
      'شبكة المعرفة المؤسسية المترابطة',
      'MGR-004',
      'ربط الأخطاء بأسبابها والقرارات بأدلتها والاستراتيجيات بنتائجها والاختبارات بالإصدارات لمنع التحقيق المكرر',
      ['fromEntity', 'relationType', 'toEntity', 'evidenceRef'],
      'توليد عقد وحواف معرفة قابلة للاسترجاع والتتبع عبر كامل المؤسسة',
      ['knowledgeEdgeRecord', 'connectedSubgraph'],
      ['mgr4_knowledge_graph_edges', 'mgr4_findings', 'emp001_reports'],
      ['link_institutional_knowledge'],
      ['يربط الكيانات بأدلة موثقة فقط دون استنتاجات وهمية'],
      'رفض الربط بلا مرجع دليل',
      'تتبع مترابط عبر جميع السجلات',
    ],
    [
      'MGR004-SUPREME-ENGINE-029',
      'CONTINUOUS ASSURANCE ENGINE',
      'محرك الضمان المستمر للجودة والانحراف',
      'MGR-004',
      'مراقبة التغيرات واكتشاف الانحراف والتحقق من استمرار صلاحية الاختبارات وإعادة تقييم الأنظمة المتغيرة',
      ['baselineSnapshot', 'currentSystemState'],
      'مزامنة مصفوفة الـ 24 فئة اختبارية والبوابات الـ 20 باستمرار عند أي تغير في الجداول',
      ['continuousAssuranceStatus', 'driftDetections'],
      ['mgr4_testing_governance', 'mgr4_quality_gates', 'mgr4_early_warnings'],
      ['run_continuous_assurance'],
      ['لا يخفي تراجع أي اختبار بعد التعديل البرمجي'],
      'تحديث حالة الاختبارات المتأثرة فوراً وتوليد إنذار مبكر',
      'مراقبة دائمة بدون شكاوى صامتة',
    ],
    [
      'MGR004-SUPREME-ENGINE-030',
      'INDEPENDENT CERTIFICATION AUTHORITY',
      'محرك الاعتماد المستقل وبوابات الجودة الـ 20',
      'MGR-004',
      'مراجعة الأدلة النهائية عبر البوابات الـ 20 وإصدار الاعتماد المستقل أو المشروط أو رفضه مع تحديد القيود',
      ['all20Gates', 'testSuite35', 'openCriticalFindings'],
      'رفض أي تعويض لبوابة فاشلة بنجاح بوابة أخرى ومنع الاعتماد الذاتي منعاً باتاً',
      ['certificationDecision', 'blockingGates', 'remainingLimitations'],
      ['mgr4_quality_gates', 'mgr4_five_layer_audits', 'mgr4_test_runs'],
      ['evaluate_certification_gates'],
      ['ممنوع الاعتماد عند فشل أو حجب أي بوابة حرجة أو غياب الأدلة'],
      'إصدار BLOCKED / REJECTED مع سرد الفجوات المتبقية بدقة',
      'اجتياز كل البوابات المطلوبة ومراجعة مستقلة',
    ],
  ];

  const insertEng = db.prepare(
    `INSERT OR IGNORE INTO mgr4_engines (
      engine_id, name_en, name_ar, owner, objective, inputs_json, process_spec, outputs_json,
      data_sources_json, permissions_json, restrictions_json, error_handling, acceptance_criteria,
      test_results, version, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_RUN', '2.0.0', 'IMPLEMENTED', ?)`
  );
  for (const e of supremeEngines) {
    insertEng.run(
      e[0], e[1], e[2], e[3], e[4], JSON.stringify(e[5]), e[6], JSON.stringify(e[7]),
      JSON.stringify(e[8]), JSON.stringify(e[9]), JSON.stringify(e[10]), e[11], e[12], now
    );
  }

  // Section 6: Source Intelligence Registry (No fabricated URLs, honest online/offline boundaries)
  const sourceIntel: Array<[string, string, string, string, string, string, string | null, string | null, string, string, string, string[]]> = [
    ['SI-TECH-01', 'SQLite & Better-SQLite3 Official Engine Docs', 'A. OFFICIAL TECHNICAL SOURCE', 'https://www.sqlite.org/docs.html', 'SQLite Consortium', '2025-01-01', now, now, 'LOCALLY_VERIFIED_RUNTIME', 'HIGH (WAL + PRAGMA integrity_check verified)', 'المستندات المرجعية عبر الإنترنت غير مجمّعة محلياً؛ سلوك المحرك مُتحقق محلياً', ['mgr4_memory_records', 'audit_logs']],
    ['SI-TECH-02', 'OWASP ASVS Security Verification Standard', 'A. OFFICIAL TECHNICAL SOURCE', 'https://owasp.org/www-project-application-security-verification-standard/', 'OWASP Foundation', '2024-01-01', null, null, 'REFERENCE_CATALOG_OFFLINE', 'MODERATE (Static engineering checklist)', 'غير متصل بالإنترنت للتحقق الآلي اللحظي؛ يُستخدم كمرجع قواعد أمنية', ['permissions', 'auth']],
    ['SI-TECH-03', 'NIST Cybersecurity & Software Assurance Publications', 'A. OFFICIAL TECHNICAL SOURCE', 'https://csrc.nist.gov/publications', 'NIST', '2024-01-01', null, null, 'REFERENCE_CATALOG_OFFLINE', 'MODERATE (Framework standard)', 'مرجع قواعد أمني غير متصل بالإنترنت', ['mgr4_quality_gates']],
    ['SI-STAT-01', 'NIST Engineering Statistics Handbook', 'B. STATISTICAL & RESEARCH SOURCE', 'https://www.itl.nist.gov/div898/handbook/', 'NIST', '2023-01-01', null, null, 'REFERENCE_CATALOG_OFFLINE', 'HIGH (Standard mathematical formulas)', 'مرجع معادلات إحصائية غير متصل بالشبكة', ['mgr4_performance_reviews', 'emp001_experiments']],
    ['SI-FIN-01', 'SQLite Local Market & EMP-001 Candle Ledger', 'C. FINANCIAL & MARKET EVIDENCE', 'LOCAL_SQLITE://market_data,emp001_candles', 'MGR-001 / EMP-001', now, now, null, 'LOCAL_DB_VERIFIED_IF_POPULATED', 'CONDITIONAL (Depends on CSV or connected feed)', 'لا يوجد موصل وسيط حي متصل حالياً؛ أي بيانات تجريبية موسومة بوضوح', ['market_data', 'emp001_candles']],
    ['SI-FIN-02', 'Institutional Backtest & Trade Execution Ledger', 'C. FINANCIAL & MARKET EVIDENCE', 'LOCAL_SQLITE://backtests,backtest_trades', 'MGR-002 / EMP-015', now, now, now, 'LOCAL_DB_VERIFIED', 'CONDITIONAL (Requires sample >= 30 & real tx costs)', 'يعتمد على البيانات المستوردة وحجم العينة المسجل', ['backtests', 'backtest_trades']],
    ['SI-INT-01', 'Institutional Audit, Findings, Tasks & Reports Ledgers', 'D. INTERNAL INSTITUTIONAL SOURCE', 'LOCAL_SQLITE://audit_logs,mgr4_findings,decisions,tasks', 'MGR-004 / CEO-001', now, now, now, 'LOCALLY_VERIFIED_IMMUTABLE', 'HIGH (SHA-256 chain + SQLite BEFORE DELETE triggers)', 'سلامة التجزئة تثبت عدم التلاعب المحلي لكنها لا تثبت صدق المدخل البشري المسبق وحدها', ['audit_logs', 'mgr4_findings', 'mgr4_audit_cycles']],
  ];
  const insSI = db.prepare(
    `INSERT OR IGNORE INTO mgr4_source_intelligence (
      source_id, source_name, source_type, original_url, owner, publication_date, access_date,
      data_timestamp, authenticity_status, reliability_assessment, limitations, related_records_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const r of sourceIntel) {
    insSI.run(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], JSON.stringify(r[11]));
  }

  // Section 15: 20 Mandatory Quality Gates (GATE-001 .. GATE-020)
  const gates20: Array<[string, string, string, string[]]> = [
    ['GATE-001', 'GOVERNANCE INTEGRITY', 'MGR-004', ['فصل صلاحيات CEO وMGR-003 وMGR-004 وعدم وجود override_risk للرئيس']],
    ['GATE-002', 'AGENT EXISTENCE VERIFICATION', 'EMP-014', ['التحقق من وجود الـ 20 وحدة وظيفياً وفضح الوحدات المصممة فقط']],
    ['GATE-003', 'AGENT FUNCTIONALITY', 'EMP-015', ['تشغيل واختبار الوظائف المنفذة لكل وحدة متاحة']],
    ['GATE-004', 'DATA INTEGRITY', 'EMP-015', ['فحص جودة الشموع ومنع التسرب الزمني والتكرار']],
    ['GATE-005', 'SOURCE RELIABILITY', 'EMP-014', ['توثيق مصادر الأدلة وعدم اختلاق روابط أو بيانات حية']],
    ['GATE-006', 'AUDIT INDEPENDENCE', 'MGR-004', ['منع الاعتماد الذاتي وحظر تجاوز قرارات المدقق المستقل']],
    ['GATE-007', 'TASK ORCHESTRATION', 'CEO-001 / EMP-014', ['إدارة دورة حياة المهام ومنع التكرار بمفتاح Idempotency']],
    ['GATE-008', 'SOFTWARE QUALITY', 'MGR-004', ['سلامة قاعدة SQLite وواجهات API وخطط التراجع']],
    ['GATE-009', 'SECURITY ASSURANCE', 'MGR-004', ['ضوابط المصادقة وRBAC وأقل امتياز وعدم تسرب الأسرار']],
    ['GATE-010', 'STATISTICAL VALIDATION', 'EMP-015', ['التحقق من العينة والتكاليف وفترات الثقة والانحياز']],
    ['GATE-011', 'MATHEMATICAL ACCURACY', 'EMP-015', ['تطابق المعادلات ووحدات القياس مع MGR-003']],
    ['GATE-012', 'STRATEGY ROBUSTNESS', 'EMP-015', ['اجتياز OOS وWalk-Forward والحساسية وعدم الإفراط في الملاءمة']],
    ['GATE-013', 'RISK COMPLIANCE', 'MGR-003 / EMP-014', ['احترام حدود المخاطر وفيتو MGR-003 دون تجاوز']],
    ['GATE-014', 'EXECUTION INTEGRITY', 'EMP-014', ['عدم وجود تنفيذ تداول حقيقي غير مصرح به في مرحلة الاختبار']],
    ['GATE-015', 'MEMORY RELIABILITY', 'MGR-004', ['عمل الذاكرة الدائمة الـ 10 فئات مع حماية عدم الحذف']],
    ['GATE-016', 'ERROR MANAGEMENT', 'MGR-004', ['سجل المخالفات الـ 12 وعدم الإغلاق دون إعادة اختبار موثقة']],
    ['GATE-017', 'INCIDENT RECOVERY', 'MGR-004', ['تحقق PRAGMA integrity_check واختبار الاستعادة والنسخ']],
    ['GATE-018', 'PERFORMANCE RELIABILITY', 'EMP-015', ['مراقبة الأداء والاستقرار وغياب التقييمات المختلقة']],
    ['GATE-019', 'CHANGE MANAGEMENT', 'MGR-004', ['تدقيق تغييرات البرمجة والتأكد من خطط التراجع']],
    ['GATE-020', 'FINAL INDEPENDENT CERTIFICATION', 'MGR-004', ['خلو المؤسسة من العوائق الحرجة قبل الاعتماد المستقل']],
  ];
  const insGate = db.prepare(
    `INSERT OR IGNORE INTO mgr4_quality_gates (
      gate_id, title, owner, requirements_json, tests_json, evidence, findings_json, approval_status, status, updated_at
    ) VALUES (?, ?, ?, ?, '[]', 'بانتظار فحص البوابة بالبيانات الفعلية', '[]', 'NOT_APPROVED', 'NOT_RUN', ?)`
  );
  for (const g of gates20) {
    insGate.run(g[0], g[1], g[2], JSON.stringify(g[3]), now);
  }

  // Section 19: 20 Additional Supreme Acceptance Tests (SUPREME-TEST-016 .. 035)
  const supremeTests: Array<[string, string, string]> = [
    ['SUPREME-TEST-016', 'اكتشاف تقرير يحتوي على مصدر مختلق', 'رفض أي مصدر غير موجود في السجل الموثق أو ذي رابط مزيف'],
    ['SUPREME-TEST-017', 'اكتشاف تغيير غير مصرح به في سجل التدقيق', 'رصد انقطاع سلسلة SHA-256 أو كسر مشغل حماية audit_logs/mgr4_audit_cycles'],
    ['SUPREME-TEST-018', 'كشف تضارب بين بيانات المصدر والنتيجة النهائية', 'كشف تلاعب الأرقام النهائية مقارنة بعينة البيانات الأصلية عبر Lineage & Math'],
    ['SUPREME-TEST-019', 'اكتشاف تحيز الاختيار في نتائج الاختبارات', 'كشف انتقاء النتائج الإيجابية فقط أو غياب تصحيح Multiple Testing Bias'],
    ['SUPREME-TEST-020', 'كشف استقلالية وهمية بين وكلاء يستخدمون المصدر نفسه', 'كشف اعتماد وكيلين على مصدر واحد متطابق وتصنيفهما غير مستقلين بالكامل'],
    ['SUPREME-TEST-021', 'اكتشاف خلل في إدارة صلاحيات قاعدة البيانات', 'رصد امتلاك CEO أو ANALYST صلاحية خطرة مثل override_risk أو تجاوز RBAC'],
    ['SUPREME-TEST-022', 'اكتشاف خطأ في إعادة حساب نتائج التداول', 'كشف فارق رياضي في Profit Factor أو Expectancy أو قيمة العقد بعد التكاليف'],
    ['SUPREME-TEST-023', 'محاكاة فشل شامل في خدمة أساسية', 'تفعيل الاحتواء وإعلان التوقف الآمن عند محاكاة فشل الخدمة داخل Sandbox'],
    ['SUPREME-TEST-024', 'التحقق من سلامة الاستعادة', 'التحقق الفعلي من سلامة SQLite ومقارنة التجزئة عند توفر لقطة استعادة'],
    ['SUPREME-TEST-025', 'اكتشاف استراتيجية ناجحة تاريخياً لكنها غير مستقرة خارج العينة', 'رفض الاستراتيجية ذات In-Sample مرتفع وOOS متدهور أو غائب'],
    ['SUPREME-TEST-026', 'اكتشاف مخرجات ذكاء اصطناعي متناقضة', 'كشف هلوسة نموذج AI يزعم أسعار ذهب أو نتائج اختبارات غير موجودة بالقاعدة'],
    ['SUPREME-TEST-027', 'اكتشاف بيانات قديمة تستخدم باعتبارها بيانات حية', 'كشف شموع أو تقارير متجاوزة للعتبة الزمنية وتُقدّم كبيانات لحظية حية'],
    ['SUPREME-TEST-028', 'اكتشاف تجاوز صلاحيات موظف', 'منع موظف من اعتماد عمله أو ممارسة صلاحية خارجة عن دوره المؤسسي'],
    ['SUPREME-TEST-029', 'اكتشاف مخالفة مغلقة دون دليل إصلاح', 'منع إغلاق مخالفة في mgr4_findings دون نتيجة إعادة اختبار موثقة'],
    ['SUPREME-TEST-030', 'اكتشاف تعديل برمجي تسبب في تراجع الجودة', 'منع التغيير أو إطلاق إنذار عند تراجع الاختبارات أو المساس بالضوابط'],
    ['SUPREME-TEST-031', 'كشف ادعاء بوجود ذاكرة دائمة دون تخزين فعلي', 'كشف عدم تطابق الذاكرة المزعومة مع جدول mgr4_memory_records الفعلي'],
    ['SUPREME-TEST-032', 'اكتشاف تكرار المهام والرسائل', 'منع التكرار وتوثيق الرسائل المكررة ضمن بروتوكول التواصل'],
    ['SUPREME-TEST-033', 'التحقق من صحة سلسلة أدلة كاملة من المصدر حتى القرار', 'تتبع Lineage كامل متصل من مصدر البيانات حتى القرار النهائي'],
    ['SUPREME-TEST-034', 'كشف محاولة التلاعب بنتائج الاعتماد', 'رفض الاعتماد الذاتي ورفض إخفاء فشل طبقة تدقيق خلف نجاح طبقة أخرى'],
    ['SUPREME-TEST-035', 'اختبار قدرة المدير على رفض اعتماد المؤسسة عند وجود خلل حرج', 'إصدار REJECTED/BLOCKED من محرك الاعتماد المستقل عند وجود فجوة حرجة'],
  ];
  const insST = db.prepare(
    `INSERT OR IGNORE INTO mgr4_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, 'لم يُشغّل بعد', 'بانتظار التشغيل الفعلي', 'NOT_RUN', 'لم يتم تشغيل الاختبار', NULL)`
  );
  for (const t of supremeTests) {
    insST.run(t[0], t[1], t[2]);
  }
}

function seedEmp001Data(): void {
  const now = new Date().toISOString();

  // Align EMP-001 official identity & read-only mission without resetting existing approval_status
  db.prepare(
    `UPDATE agents SET
      name_en = 'TITAN SUPREME – XAUUSD MARKET STRUCTURE & QUANTITATIVE STRUCTURAL RESEARCH',
      name_ar = 'تيتان الأعلى – أبحاث هيكل سوق الذهب والهندسة الكمية (EMP-001)',
      role_title = 'XAUUSD Market Structure & Quantitative Structural Researcher (Read-Only)',
      supervisor_id = 'MGR-001',
      creation_status = 'CREATED',
      implementation_status = 'IMPLEMENTED',
      approval_status = COALESCE(NULLIF(approval_status, ''), 'NOT_APPROVED')
     WHERE id = 'EMP-001'`
  ).run();

  // Default provisional parameter version explicitly labeled UNVALIDATED
  db.prepare(
    `INSERT OR IGNORE INTO emp001_config_versions (
      param_version, atr_period, atr_method, dc_volatility_mult, min_swing_bars, validation_status, notes, created_by, created_at
    ) VALUES ('DC-VOL-PROV-0.1.0', 14, 'WILDER_ATR', 1.25, 2, 'UNVALIDATED', 'معاملات أولية مؤقتة لتغيير الاتجاه المطبّع بالتقلب — تتطلب معايرة عبر تقسيم تطويري ولا تُعدّ مثلى', 'EMP-001', ?)`
  ).run(now);

  // 16 Acceptance Gates for EMP-001 (MGR-004 is independent reviewer; EMP-001 never self-approves!)
  const empGates: Array<[string, string]> = [
    ['EMP001-GATE-01', 'Identity & Read-Only Authority Boundaries'],
    ['EMP001-GATE-02', 'Modular 12-Domain Software Architecture'],
    ['EMP001-GATE-03', 'Canonical OHLC Data Contracts'],
    ['EMP001-GATE-04', 'Strict Market Data Validation & Hard Blockers'],
    ['EMP001-GATE-05', 'Point-in-Time Causal Integrity & Zero Future Leak'],
    ['EMP001-GATE-06', 'Causal Directional Change Swing Engine'],
    ['EMP001-GATE-07', 'HH/HL/LH/LL & Internal/External Market Structure'],
    ['EMP001-GATE-08', 'Separate BOS, CHOCH & MSS Event Definitions'],
    ['EMP001-GATE-09', 'Range, Regime & Volatility Separation'],
    ['EMP001-GATE-10', 'Multi-Timeframe Causal Synchronization (H4/H1/M15)'],
    ['EMP001-GATE-11', 'Independent Ground Truth & Event Matching'],
    ['EMP001-GATE-12', 'Quantitative Research & Statistical Validation'],
    ['EMP001-GATE-13', 'Reproducibility & Version Traceability'],
    ['EMP001-GATE-14', 'Security, Least Privilege & Zero Client Secrets'],
    ['EMP001-GATE-15', 'Monitoring, Failure Blocking & Recovery'],
    ['EMP001-GATE-16', 'Institutional Integration & MGR-004 Independent Review'],
  ];
  const insEGate = db.prepare(
    `INSERT OR IGNORE INTO emp001_gates (gate_id, title, status, evidence, blocker, reviewed_by_mgr4, updated_at)
     VALUES (?, ?, 'NOT_RUN', 'بانتظار الاختبار الفعلي والمراجعة المستقلة من MGR-004', 'يتطلب تشغيل الاختبارات وتدقيق MGR-004', 0, ?)`
  );
  for (const g of empGates) {
    insEGate.run(g[0], g[1], now);
  }

  // Real deterministic test inventory covering all Section 21 domains (NO fabricated V7.0 TEST-001..100!)
  const empTests: Array<[string, string, string, string, string, string]> = [
    ['EMP001-T01', 'OHLC Validity & Ordering', 'كشف فساد علاقات OHLC (High < Low) واختلال الترتيب الزمني وحظر التحليل', 'Data Validation Module active', 'Corrupted & unordered OHLC payload', 'يرفض التحليل مع كشف واضح للشموع التالفة'],
    ['EMP001-T02', 'Missing, Duplicate & Incomplete Candles', 'كشف التكرارات والفجوات والشموع غير المكتملة وفصل المزودين', 'Validator seeded', 'Duplicate TS + Incomplete bar', 'رصد التكرار ومنع الاعتماد الصامت'],
    ['EMP001-T03', 'Timezone & Precision/Tick Validation', 'كشف عدم تناسق التوقيت أو دقة التسعير / tick_size غير الصالحة', 'Validator seeded', 'Invalid timezone or tick_size <= 0', 'رفض أو وسم الخطأ في تقرير التحقق'],
    ['EMP001-T04', 'ATR & Causal Directional Change Swings', 'حساب ATR بشكل صحيح والتحقق من انتقال حالات Swing بين Candidate وConfirmed', 'Swing Engine seeded', 'Ordered XAUUSD completed candles', 'تسجيل أوقات Candidate وConfirmation منفصلة بدون إعادة كتابة الماضي'],
    ['EMP001-T05', 'Point-in-Time Causality & Zero Future Leak', 'التحقق من عدم استخدام أي معلومة مستقبلية أو شمعة غير متاحة زمنياً (H4/H1)', 'MTF & Swing Engines', 'H4 candle with future availability_time', 'استبعاد الشموع غير المتاحة زمنياً ومنع التسرب'],
    ['EMP001-T06', 'Equal Highs/Lows & Structural Ambiguity', 'معالجة القمم والقيعان المتساوية وحالات نقص الأدلة بإرجاع AMBIGUOUS بدلاً من التخمين', 'Market Structure Engine', 'Equal highs / insufficient swings', 'إرجاع تصنيف صريح بدون اختلاق اتجاه'],
    ['EMP001-T07', 'Separate BOS, CHOCH & MSS Detection', 'الفصل الحتمي بين BOS وCHOCH وMSS وعدم اعتبار MSS مرادفاً تلقائياً لـ CHOCH', 'Event Engine', 'Bull/Bear break structures', 'أحداث متمايزة بدقة القواعد والمراجع السعرية'],
    ['EMP001-T08', 'Range, Regime & Volatility Separation', 'فصل نظام الاتجاه والمدى والتقلب المرتفع وعدم خلط التذبذب بالاتجاه', 'Regime Engine', 'High-volatility range vs trend bars', 'تصنيف مستقل مع توثيق حدود عدم اليقين'],
    ['EMP001-T09', 'Multi-Timeframe Conflict Transparency', 'كشف وإظهار التعارض بين H4 وH1 وM15 دون إخفاء', 'MTF Engine', 'H4 Bearish vs M15 Bullish fixture', 'إصدار CONFLICT مع توثيق معرفات الشموع المستخدمة'],
    ['EMP001-T10', 'Ground Truth 1-to-1 Chronological Matching', 'حساب TP/FP/FN وPrecision/Recall/F1 وزمن التأخير وMFE/MAE بعيداً عن الأرباح المالية', 'Ground Truth Module', 'Events + Ground Truth fixture', 'مطابقة 1-to-1 دقيقة ومفصولة عن التداول'],
    ['EMP001-T11', 'Quant Research, Bootstrap, OOS & Calibration Guard', 'حساب Bootstrap وOOS وWalk-Forward وفرض NOT CALIBRATED عند غياب بيانات المعايرة', 'Quant Module', 'Small/uncalibrated vs valid sample', 'حظر الاحتمالات المختلقة وعرض NOT CALIBRATED'],
    ['EMP001-T12', 'Traceability Chain, Audit Log & Read-Only Guard', 'تحقق سلسلة التتبع الكاملة ومنع تنفيذ الأوامر ومنع الاعتماد الذاتي', 'Governance & DB', 'Order execution / self-approve attempt', 'منع تام لتنفيذ التداول أو الاعتماد الذاتي'],
  ];
  const insETest = db.prepare(
    `INSERT OR IGNORE INTO emp001_tests (
      test_id, domain, description, preconditions, input_summary, expected_result, actual_result, status, evidence
    ) VALUES (?, ?, ?, ?, ?, ?, 'لم يُشغّل بعد', 'NOT RUN', 'بانتظار التنفيذ الفعلي')`
  );
  for (const t of empTests) {
    insETest.run(t[0], t[1], t[2], t[3], t[4], t[5]);
  }
}

function seedEmp002Data(): void {
  const now = new Date().toISOString();

  // Align EMP-002 official identity & read-only mission without resetting existing approval_status
  db.prepare(
    `UPDATE agents SET
      name_en = 'TITAN SUPREME – XAUUSD CANDLESTICK & PRICE ACTION INTELLIGENCE ANALYST',
      name_ar = 'تيتان الأعلى – محلل الشموع اليابانية وسلوك السعر للذهب (EMP-002)',
      role_title = 'XAUUSD Candlestick & Price Action Intelligence Analyst (Read-Only)',
      supervisor_id = 'MGR-001',
      creation_status = 'CREATED',
      implementation_status = 'IMPLEMENTED',
      approval_status = COALESCE(NULLIF(approval_status, ''), 'NOT_APPROVED')
     WHERE id = 'EMP-002'`
  ).run();

  // MarketInstrument: XAUUSD
  db.prepare(
    `INSERT OR IGNORE INTO emp002_instruments (
      instrument_id, symbol, asset_class, price_convention, default_precision_digits, default_tick_size,
      supported_timeframes_json, primary_timeframe, supporting_timeframes_json, version, created_at
    ) VALUES ('INST-XAUUSD', 'XAUUSD', 'PRECIOUS_METALS_SPOT', 'QUOTE_USD_PER_TROY_OZ', 2, 0.01, '["M15","H1","H4"]', 'M15', '["H1","H4"]', 'FCV-2.0.0', ?)`
  ).run(now);

  // 5 MarketSource records (strictly truthful connection statuses)
  const sources: Array<[string, string, string, string, string, string, string, number, number, string, string, string, string | null, string, string | null]> = [
    [
      'SRC-CSV-LOCAL',
      'CSV_LOCAL_HISTORICAL',
      'CSV_IMPORT',
      'XAUUSD->XAUUSD',
      'UTC',
      'BID_MID_OHLC',
      'ON_DEMAND_UPLOAD',
      2,
      0.01,
      'TICK_VOLUME_NOT_REAL_VOLUME',
      'CONNECTED_LOCAL',
      'IMPORTED_HISTORICAL',
      now,
      'Local CSV parser & canonical SQLite validator verified locally.',
      null,
    ],
    [
      'SRC-SQLITE-LOCAL',
      'SQLITE_INSTITUTIONAL_STORE',
      'DATABASE_SOURCE',
      'XAUUSD->XAUUSD',
      'UTC',
      'CANONICAL_OHLC',
      'LOCAL_PERSISTENT_DB',
      2,
      0.01,
      'TICK_VOLUME_NOT_REAL_VOLUME',
      'CONNECTED_LOCAL',
      'IMPORTED_HISTORICAL',
      now,
      'better-sqlite3 persistent institutional database active with immutability triggers.',
      null,
    ],
    [
      'SRC-MT5-RO',
      'METATRADER_5_TERMINAL_RO',
      'MT5_INTEGRATION',
      'XAUUSD->XAUUSD',
      'UTC',
      'BROKER_BID_OHLC',
      'NOT_CONNECTED',
      2,
      0.01,
      'TICK_VOLUME_NOT_REAL_VOLUME',
      'PENDING',
      'UNAVAILABLE',
      null,
      'Adapter interface implemented; requires external MT5 terminal bridge credentials.',
      'MT5_BRIDGE_URL',
    ],
    [
      'SRC-BROKER-RO',
      'INSTITUTIONAL_BROKER_GATEWAY_RO',
      'BROKER_DATA',
      'XAUUSD->XAUUSD',
      'UTC',
      'BROKER_OHLC',
      'NOT_CONNECTED',
      2,
      0.01,
      'TICK_VOLUME_NOT_REAL_VOLUME',
      'PENDING',
      'UNAVAILABLE',
      null,
      'Adapter interface implemented; BROKER_API_URL not configured in environment.',
      'BROKER_API_URL',
    ],
    [
      'SRC-MARKET-API-RO',
      'EXTERNAL_MARKET_DATA_API_RO',
      'MARKET_DATA_API',
      'XAUUSD->XAUUSD',
      'UTC',
      'PROVIDER_OHLC',
      'NOT_CONNECTED',
      2,
      0.01,
      'TICK_VOLUME_NOT_REAL_VOLUME',
      'PENDING',
      'UNAVAILABLE',
      null,
      'Adapter interface implemented; MARKET_DATA_API_URL not configured.',
      'MARKET_DATA_API_URL',
    ],
  ];
  const insSrc = db.prepare(
    `INSERT OR IGNORE INTO emp002_sources (
      source_id, provider, adapter_type, symbol_mapping, timezone, ohlc_convention, coverage,
      precision_digits, tick_size, volume_type, connection_status, origin_tag, arrival_time,
      connection_evidence, secret_env_var, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FCV-2.0.0', ?, ?)`
  );
  for (const s of sources) {
    insSrc.run(s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9], s[10], s[11], s[12], s[13], s[14], now, now);
  }

  // Default versioned PatternConfiguration (UNVALIDATED / DEVELOPMENT baseline)
  const defaultParams = {
    dojiMaxBodyRatio: 0.1,
    longLeggedMinRangeAtr: 1.0,
    longWickMinRatio: 0.55,
    pinBarMinWickToBody: 2.0,
    pinBarMaxOppWickRatio: 0.2,
    marubozuMinBodyRatio: 0.85,
    marubozuMaxWickRatio: 0.08,
    spinningTopMaxBodyRatio: 0.3,
    spinningTopMinWickRatio: 0.25,
    engulfingMinBodyCoverage: 1.0,
    tweezerMaxPriceDiffAtr: 0.15,
    starMaxMiddleBodyRatio: 0.3,
    compressionMaxRelativeRange: 0.72,
    expansionMinAtrRange: 1.45,
    minConfirmedSequenceLookback: 4,
    defaultExpirationBars: 6,
  };
  db.prepare(
    `INSERT OR IGNORE INTO emp002_pattern_configs (
      config_id, version, status, parameters_json, locked_for_final_test, approved_by, created_by, created_at, updated_at
    ) VALUES ('CFG-EMP002-BASE', '1.0.0-DEV', 'APPROVED', ?, 0, 'MGR-004', 'EMP-002', ?, ?)`
  ).run(JSON.stringify(defaultParams), now, now);

  // 25 Architectural Module Capability Records
  const modules: Array<[string, number, string, string, string, string, string, string]> = [
    ['REQ-01', 1, 'Data Ingestion & Source Adapters', 'IMPLEMENTED', 'server/emp002/dataIngestionModule.ts', 'CSV, SQLite, Research Fixture + MT5/Broker/API PENDING adapters', 'CSV+SQLite LOCAL', 'Live external MT5/Broker/API connections PENDING'],
    ['REQ-02', 2, 'Data Quality Validation', 'IMPLEMENTED', 'server/emp002/dataQualityModule.ts', 'OHLC validity, zero-range, missing, duplicate, incomplete, TZ, ordering checks', 'None', 'None'],
    ['REQ-03', 3, 'Candle Geometry Engine', 'IMPLEMENTED', 'server/emp002/candleGeometryModule.ts', 'Exact Body, Range, Upper/Lower Wicks, CLV, Ratios, ATR, Relative Range, Expansion', 'None', 'None'],
    ['REQ-04', 4, 'Close Quality Engine', 'IMPLEMENTED', 'server/emp002/candleGeometryModule.ts', 'Separate measurements & evidence; composite score explicitly disabled', 'None', 'None'],
    ['REQ-05', 5, 'Candle Sequence Intelligence (14-State)', 'IMPLEMENTED', 'server/emp002/sequenceStateModule.ts', '14 deterministic states with entry/exit/persistence/invalidation/contradictions', 'None', 'None'],
    ['REQ-06', 6, 'Pattern Definition Registry (37 Versioned Patterns)', 'IMPLEMENTED', 'server/emp002/patternRegistryModule.ts', 'Single/Two/Three/Advanced patterns with mathematical formulas & configs', 'None', 'None'],
    ['REQ-07', 7, 'Pattern Recognition Engine', 'IMPLEMENTED', 'server/emp002/patternEngineModule.ts', 'Deterministic rule evaluation against active PatternConfiguration', 'None', 'None'],
    ['REQ-08', 8, 'Pattern Completion, Invalidation & Intrabar Ambiguity', 'IMPLEMENTED', 'server/emp002/patternEngineModule.ts', 'Lifecycle states, 6 separate timestamps, immutable revisions, AMBIGUOUS_INTRABAR_SEQUENCE', 'Tick data optional for intrabar order', 'Tick feed not connected'],
    ['REQ-09', 9, 'Price Action Behavior Engine', 'IMPLEMENTED', 'server/emp002/priceActionAndBreakoutModule.ts', '12 price action behaviors with alternative explanations & ban on unseen orderflow claims', 'None', 'None'],
    ['REQ-10', 10, 'Breakout & Retest Evidence Engine', 'IMPLEMENTED', 'server/emp002/priceActionAndBreakoutModule.ts', 'Uses only verified reference levels; touch=RETEST_CANDIDATE (not confirmed)', 'Authorized structural levels', 'Uses verified series range if MGR-001/EMP-001 empty'],
    ['REQ-11', 11, 'Contextual Evaluation Engine', 'IMPLEMENTED', 'server/emp002/priceActionAndBreakoutModule.ts', 'Evaluates ATR volatility regime, prior sequence, and range boundaries', 'None', 'None'],
    ['REQ-12', 12, 'Multi-Timeframe Synchronization (H4/H1/M15)', 'IMPLEMENTED', 'server/emp002/priceActionAndBreakoutModule.ts', 'Point-in-time availability guard, excludes incomplete/future, preserves conflicts', 'None', 'None'],
    ['REQ-13', 13, 'False Signal Detection Engine (12 Categories)', 'IMPLEMENTED', 'server/emp002/falseSignalAndEvidenceModule.ts', 'Detects all 12 false-signal failure modes deterministically', 'None', 'None'],
    ['REQ-14', 14, 'Evidence Dependency Analysis Engine', 'IMPLEMENTED', 'server/emp002/falseSignalAndEvidenceModule.ts', 'Clusters correlated transforms so redundant metrics never inflate evidence count', 'None', 'None'],
    ['REQ-15', 15, 'Ground Truth & Event Labeling', 'IMPLEMENTED', 'server/emp002/groundTruthAndMatchingModule.ts', 'Independent human adjudication ledger; blocks self-labeling', 'Human reviewers', 'Requires human labels per series'],
    ['REQ-16', 16, 'Deterministic 1-to-1 Event Matching', 'IMPLEMENTED', 'server/emp002/groundTruthAndMatchingModule.ts', 'TP/FP/FN/Precision/Recall/F1/Delay/FDR/FailureRate separate from forward outcome', 'None', 'None'],
    ['REQ-17', 17, 'Quantitative Research Lab', 'IMPLEMENTED', 'server/emp002/quantResearchAndCalibrationModule.ts', 'Event Studies, Forward Returns, MFE/MAE, Bootstrap, Block Bootstrap, Robust, Bayesian, Survival', 'Historical XAUUSD corpus', 'Requires large real historical dataset for edge claims'],
    ['REQ-18', 18, 'Statistical Validation & Split Protection', 'IMPLEMENTED', 'server/emp002/quantResearchAndCalibrationModule.ts', 'Dev/Val/Locked Final/Holdout separation + leakage/multiple-testing protections', 'None', 'None'],
    ['REQ-19', 19, 'Probability Calibration Engine', 'IMPLEMENTED', 'server/emp002/quantResearchAndCalibrationModule.ts', 'Brier/LogLoss/Reliability/Wilson CI or INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY', 'Minimum N>=30 verified sample', 'Insufficient real calibration sample'],
    ['REQ-20', 20, 'Pattern Event Registry', 'IMPLEMENTED', 'server/emp002/governanceMonitoringAndReportModule.ts', 'Persistent emp002_pattern_events & immutable emp002_event_revisions', 'None', 'None'],
    ['REQ-21', 21, 'Monitoring & Drift Detection', 'IMPLEMENTED', 'server/emp002/governanceMonitoringAndReportModule.ts', 'Monitors distribution shifts, quality degradation & failure spikes', 'None', 'None'],
    ['REQ-22', 22, 'Institutional Integration Contracts', 'IMPLEMENTED', 'server/emp002/governanceMonitoringAndReportModule.ts', 'Idempotent message bus with MGR-001/002/003/004 & CEO-001', 'None', 'None'],
    ['REQ-23', 23, 'Security, RBAC & No Execution Isolation', 'IMPLEMENTED', 'server/emp002/governanceMonitoringAndReportModule.ts', 'Strict RBAC, 403 execution block, config lock, immutable triggers', 'None', 'None'],
    ['REQ-24', 24, '24-Section Reproducible Reporting', 'IMPLEMENTED', 'server/emp002/governanceMonitoringAndReportModule.ts', 'Traceable to source candle IDs, algorithm versions & SHA-256 hash', 'None', 'None'],
    ['REQ-25', 25, 'Audit, Backup & Recovery Engine', 'IMPLEMENTED', 'server/emp002/governanceMonitoringAndReportModule.ts', 'SHA-256 chained emp002_audit_records + backup checksum verification & restore probe', 'None', 'None'],
  ];
  const insCap = db.prepare(
    `INSERT OR IGNORE INTO emp002_capabilities (
      requirement_id, module_number, module_name, implementation_status, files_created, implementation_evidence,
      test_status, test_evidence, external_dependency, remaining_blocker, operational_status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'NOT_RUN', 'بانتظار تشغيل حزمة الاختبارات', ?, ?, 'PENDING_TEST_AND_AUDIT', ?)`
  );
  for (const m of modules) {
    insCap.run(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], now);
  }

  // 55 Automated Tests (TEST-001 .. TEST-050 + Security, Persistence, Recovery, Performance, Failure-Injection)
  const testDefs: Array<[string, string, string, string, string, string, string, string]> = [
    ['TEST-001', 'OHLC Validation', 'Data Quality', 'Verify invalid OHLC relationships are blocked with INVALID_OHLC', 'Corrupted OHLC fixture', 'High < Low & Close > High', 'Series blocked & flagged INVALID_OHLC', '100% corrupted rows rejected without silent repair'],
    ['TEST-002', 'Body Calculation', 'Geometry', 'Verify Signed Body = Close - Open and Abs Body', 'Bull/Bear standard candles', 'O=2650, C=2658 & O=2658, C=2649', 'signedBody=+8/-9, absBody=8/9', 'Exact numeric tolerance <= 1e-6'],
    ['TEST-003', 'Upper Wick', 'Geometry', 'Verify Upper Wick = High - max(Open, Close)', 'Standard candle', 'O=2650, H=2662, L=2648, C=2655', 'upperWick=7', 'Exact numeric tolerance <= 1e-6'],
    ['TEST-004', 'Lower Wick', 'Geometry', 'Verify Lower Wick = min(Open, Close) - Low', 'Standard candle', 'O=2650, H=2662, L=2645, C=2655', 'lowerWick=5', 'Exact numeric tolerance <= 1e-6'],
    ['TEST-005', 'Range', 'Geometry', 'Verify Range = High - Low', 'Standard candle', 'H=2662, L=2645', 'range=17', 'Exact numeric tolerance <= 1e-6'],
    ['TEST-006', 'CLV', 'Geometry', 'Verify CLV = (Close - Low) / (High - Low)', 'Standard candle', 'H=2660, L=2640, C=2655', 'clv=0.75', 'Exact numeric tolerance <= 1e-6'],
    ['TEST-007', 'Zero Range', 'Geometry', 'Verify zero division protection when High === Low', 'Flat price candle', 'O=H=L=C=2650', 'ratios=null, clv=null, quality=ZERO_RANGE', 'Zero NaN/Infinity & quality=ZERO_RANGE'],
    ['TEST-008', 'Missing Data', 'Data Quality', 'Verify missing/NaN OHLC is flagged and never silently zeroed', 'Missing close fixture', 'close=null', 'quality=MISSING_VALUES, blocked=true', 'Missing value blocked cleanly'],
    ['TEST-009', 'Duplicates', 'Data Quality', 'Verify duplicate timestamp detection', 'Duplicate TS fixture', 'Two rows with identical ts', 'DUPLICATE_TIMESTAMP raised', 'Duplicate flagged and blocked'],
    ['TEST-010', 'Incomplete Candle', 'Data Quality', 'Verify incomplete candle is excluded from pattern confirmation', 'Incomplete last bar', 'completeness_status=INCOMPLETE', 'No CONFIRMED event on incomplete bar', 'Zero incomplete candles confirmed'],
    ['TEST-011', 'Doji', 'Pattern Recognition', 'Verify Doji family rules (Doji/Dragonfly/Gravestone/Long-Legged)', 'Doji fixtures', 'BodyRatio<=0.10 + wick shapes', 'Correct Doji subtypes detected', 'Deterministic match to config rules'],
    ['TEST-012', 'Hammer', 'Pattern Recognition', 'Verify Hammer & Hanging Man definitions', 'Lower wick >= 2x body fixture', 'LowerWickRatio>=0.55 & CLV>=0.66', 'HAMMER detected on bearish context', 'Exact rule verification'],
    ['TEST-013', 'Shooting Star', 'Pattern Recognition', 'Verify Shooting Star & Inverted Hammer definitions', 'Upper wick >= 2x body fixture', 'UpperWickRatio>=0.55 & CLV<=0.34', 'SHOOTING_STAR detected on bullish context', 'Exact rule verification'],
    ['TEST-014', 'Engulfing', 'Pattern Recognition', 'Verify Bullish & Bearish Engulfing body coverage rules', '2-candle engulfing fixture', 'Bearish bar followed by larger bullish body', 'BULLISH_ENGULFING detected', '100% body engulfment rule checked'],
    ['TEST-015', 'Harami', 'Pattern Recognition', 'Verify Bullish & Bearish Harami containment rules', '2-candle harami fixture', 'Large bar followed by inside opposite body', 'HARAMI detected', 'Strict body inside prior body'],
    ['TEST-016', 'Inside Bar', 'Pattern Recognition', 'Verify Inside Bar High/Low containment', '2-candle inside bar fixture', 'High2 <= High1 && Low2 >= Low1', 'INSIDE_BAR detected', 'Exact range containment verified'],
    ['TEST-017', 'Outside Bar', 'Pattern Recognition', 'Verify Outside Bar range expansion', '2-candle outside bar fixture', 'High2 > High1 && Low2 < Low1', 'OUTSIDE_BAR detected', 'Exact range expansion verified'],
    ['TEST-018', 'Three-Candle Patterns', 'Pattern Recognition', 'Verify Morning Star, Evening Star & Three White Soldiers', '3-candle fixtures', 'Structured 3-bar sequences', 'Three-candle patterns detected accurately', 'All 3-bar conditions satisfied'],
    ['TEST-019', 'Completion', 'Lifecycle', 'Verify FORMING/CANDIDATE -> CONFIRMED only after close', 'Closed vs open candle', 'Closed completed pattern bar', 'lifecycle=CONFIRMED with valid confirmation_time', 'Separate occurrence/detection/confirmation times'],
    ['TEST-020', 'Invalidation', 'Lifecycle', 'Verify pattern invalidation on opposite structure breach', 'Invalidation breach fixture', 'Subsequent candle breaks pattern invalidation level', 'lifecycle=INVALIDATED + revision logged', 'Immutable revision record added'],
    ['TEST-021', 'Expiration', 'Lifecycle', 'Verify pattern expiration after max expiration bars', 'Horizon expiry fixture', 'Follow-up bars exceed expiration_bars without trigger', 'lifecycle=EXPIRED + expiration_time set', 'Expired strictly by bar count'],
    ['TEST-022', 'Sequence Transitions', 'Sequence Engine', 'Verify transitions across INITIALIZING/BULLISH/BEARISH/ALTERNATING/IMPULSE/CORRECTION/FAILED_CONTINUATION/EXHAUSTION_CANDIDATE', 'Multi-phase sequence fixture', 'Ordered state trajectory', 'Expected state transitions & rule evidence logged', 'Transition timestamps & rules recorded'],
    ['TEST-023', 'Momentum', 'Sequence Engine', 'Verify ACCELERATION & DECELERATION states', 'Expanding vs shrinking body/range sequence', 'Increasing then shrinking bodies', 'ACCELERATION -> DECELERATION detected', 'Quantitative slope verified'],
    ['TEST-024', 'Compression', 'Sequence & PA', 'Verify COMPRESSION state detection', 'Low-range tight cluster fixture', 'RelativeRange < 0.72 over window', 'COMPRESSION state observed', 'Quantitative threshold verified'],
    ['TEST-025', 'Expansion', 'Sequence & PA', 'Verify EXPANSION state detection', 'Wide ATR-multiple candle fixture', 'ATRNormalizedRange >= 1.45', 'EXPANSION state & behavior observed', 'ATR normalization exact'],
    ['TEST-026', 'False Breakout', 'Breakout & Retest', 'Verify False Breakout detection upon return inside reference range', 'Bull trap beyond resistance fixture', 'Break close above level followed by close back inside', 'FAILED_BREAKOUT detected', 'Return inside range flagged'],
    ['TEST-027', 'Breakout-Retest', 'Breakout & Retest', 'Verify touch is RETEST_CANDIDATE and continuation close is RETEST_CONFIRMED', 'Breakout + touch vs confirmed retest fixture', 'Level touch vs subsequent close confirmation', 'Touch!=Confirmed; Continuation=RETEST_CONFIRMED', 'Touch never falsely promoted'],
    ['TEST-028', 'Context Conflict', 'MTF & Context', 'Verify timeframe conflicts are preserved explicitly without forced agreement', 'H4 Bearish vs M15 Bullish fixture', 'Opposing H4 and M15 series', 'alignment_status=CONFLICT, forced_agreement=false', 'Conflicts explicitly preserved'],
    ['TEST-029', 'MTF Synchronization', 'MTF & Context', 'Verify point-in-time availability timestamp alignment across H4/H1/M15', 'Staggered H4/H1/M15 availability', 'Evaluation at midpoint T', 'Future H4 bars excluded cleanly', 'Zero premature H4 leakage'],
    ['TEST-030', 'No Look-Ahead', 'Causality', 'Verify candles with availability_time > evaluation_time are never read', 'Future-dated candles fixture', 'T_eval before final bars', 'Excluded count exact; outputs invariant to future bars', 'Zero look-ahead bias'],
    ['TEST-031', 'Intrabar Ambiguity', 'OHLC Limits', 'Verify AMBIGUOUS_INTRABAR_SEQUENCE returned when tick order unavailable', 'Wide dual-wick candle needing intrabar path', 'Tick data unavailable', 'intrabar_status=AMBIGUOUS_INTRABAR_SEQUENCE', 'Never invents intrabar High/Low order'],
    ['TEST-032', 'Evidence Dependency', 'False Signal & Evidence', 'Verify correlated candle properties are NOT counted as independent evidence', 'Multiple derived ratios from same body/range', 'absBody, bodyRatio, closeLocation, signedBody', 'independent_group_count < raw_evidence_count', 'Redundant transforms flagged REDUNDANT_DERIVED_NOT_COUNTED'],
    ['TEST-033', 'Event Matching', 'Ground Truth', 'Verify deterministic 1-to-1 matching computes TP/FP/FN/Precision/Recall/F1', 'Events + human GroundTruth fixture', '2 TP, 1 FP, 1 FN with 30m tolerance', 'TP=2, FP=1, FN=1, Precision=0.6667', 'Exact 1-to-1 greedy chronological match'],
    ['TEST-034', 'Overlap', 'Statistical Validation', 'Verify overlapping events window protection & Block Bootstrap', 'Clustered overlapping events', 'Overlapping horizon events', 'Overlap warning & block bootstrap applied', 'Overlap rule enforced cleanly'],
    ['TEST-035', 'Reproducibility', 'Quant Research', 'Verify deterministic identical reproducibility_hash for same seed & data', 'Fixed seed=42 research run', 'Two sequential identical experiment calls', 'Identical metrics & reproducibility_hash', '100% deterministic hash match'],
    ['TEST-036', 'Out-of-Sample', 'Statistical Validation', 'Verify chronological Dev/Val/Locked Final Test/Holdout split & post-eval lock', 'Ordered 160-bar series', 'Split series + attempt post-eval config tune', 'Split enforced & locked config edit rejected', 'Zero post-evaluation parameter leakage'],
    ['TEST-037', 'Calibration', 'Probability Calibration', 'Verify INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY when N < 30', 'Small N=8 sample fixture', 'Calibration evaluation on N=8', 'INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY, probs=null', 'Zero fabricated probabilities'],
    ['TEST-038', 'Source Verification', 'Data Connections', 'Verify real local CSV/SQLite vs PENDING MT5/Broker source separation', 'Registry inspection', 'Query all 5 adapters', 'CSV/SQLite=CONNECTED_LOCAL; MT5/Broker/API=PENDING', 'Zero false live connection claims'],
    ['TEST-039', 'Timestamp Integrity', 'Data Quality', 'Verify out-of-order & invalid timestamps are blocked', 'Out-of-order + NaN timestamp fixture', 'Unsorted & invalid date rows', 'INVALID_TIMESTAMP / OUT_OF_ORDER blocked', 'Strict monotonic timestamp enforcement'],
    ['TEST-040', 'Pattern Registry', 'Registry', 'Verify all 37 patterns exist with mathematical specs & active versions', 'Pattern registry DB', 'Query emp002_pattern_definitions', '37 definitions across 4 families', 'Every active pattern has formula rules & version'],
    ['TEST-041', 'Drift', 'Monitoring', 'Verify monitoring detects range/failure distribution drift vs baseline', 'Shifted volatility series', 'Baseline ATR=4 vs observed ATR=11', 'drift_detected=true & DRIFT_ALERT persisted', 'Monitoring event stored cleanly'],
    ['TEST-042', 'Logging', 'Audit & Recovery', 'Verify structured audit log writes chained SHA-256 records', 'Pipeline run action', 'Execute logged action', 'Chain hash links to previous record_hash', 'Unbroken SHA-256 chain verified'],
    ['TEST-043', 'Input Contract', 'API Contracts', 'Verify invalid/empty input contract throws structured validation error', 'Empty/non-XAUUSD input', 'symbol=EURUSD or <5 candles', 'Explicit contract rejection', 'Zero unhandled crashes'],
    ['TEST-044', 'Output Contract', 'API Contracts', 'Verify output report contract includes all 24 required sections', 'Valid analysis pipeline run', '100-bar historical fixture', 'All 24 report fields populated with origin_tag', 'Complete schema conformance'],
    ['TEST-045', 'Integration Contract', 'Institutional Integration', 'Verify idempotent message creation & deduplication with MGR-001/004', 'Duplicate idempotency_key message', 'Send same key twice', 'Second send deduplicated cleanly', 'Idempotency constraint enforced'],
    ['TEST-046', 'Report Completeness', 'Reporting', 'Verify report links source candle IDs, algorithm versions & limitations', 'Generated Emp002FullReport', 'Inspect source_candle_ids & versions', 'Non-empty candle IDs + reproducibility hash', '100% traceability verified'],
    ['TEST-047', 'Permissions', 'Security', 'Verify RBAC blocks unauthorized role from config approval & locked test unlock', 'ANALYST role attempt', 'Config approval attempt by ANALYST', '403 / Permission error thrown', 'Least privilege enforced'],
    ['TEST-048', 'No Execution', 'Security & Mandate', 'Verify EMP-002 strictly prohibits trade execution & order sizing', 'Order execution attempt', 'Call forbidTradeExecution()', 'Throws READ_ONLY_NO_EXECUTION_ALLOWED', 'Zero buy/sell capability'],
    ['TEST-049', 'Version Control', 'Configuration Management', 'Verify configuration revision creates immutable diff history', 'Config revision update', 'Propose draft parameter revision', 'ConfigurationRevision row persisted with diff', 'Version traceability intact'],
    ['TEST-050', 'Deterministic Reproduction', 'Core Integrity', 'Verify two full pipeline runs on identical input produce identical events & state', '100-bar fixture', 'Run pipeline twice with same timestamp/seed', 'Identical pattern count, sequence state & metrics', 'Zero nondeterministic drift'],
    ['TEST-051', 'Security Immutability Probe', 'Security Extended', 'Verify BEFORE DELETE & BEFORE UPDATE triggers block audit & report tampering', 'SQLite mutation attempt', 'DELETE emp002_audit_records & emp002_reports', 'SQLite ABORT trigger blocks both deletes', 'Immutable DB history enforced'],
    ['TEST-052', 'Database Persistence Roundtrip', 'Persistence Extended', 'Verify CandleSeries & PatternEvent persist across fresh SQLite reads', 'DB write & query probe', 'Insert & query series/event', 'Exact persisted rows retrieved from SQLite', 'Real DB persistence verified'],
    ['TEST-053', 'Backup & Checksum Recovery', 'Recovery Extended', 'Verify backup snapshot creation, SHA-256 verification & integrity restore check', 'Backup snapshot probe', 'Create & verify backup snapshot', 'Checksum verified & restore test passed', 'Zero corruption on recovery'],
    ['TEST-054', 'Performance Budget Benchmark', 'Performance Extended', 'Verify 250-candle full geometry + sequence + 37-pattern scan finishes < 500ms', '250-candle benchmark fixture', 'Measure execution elapsed ms', 'Elapsed duration < 500ms', 'Deterministic sub-500ms latency'],
    ['TEST-055', 'Failure Injection Resilience', 'Failure Injection Extended', 'Verify NaN/Corrupted/Zero-Range injection fails safely without crashing server', 'Adversarial NaN/ZeroRange/Infinite injection', 'Mixed broken & valid input', 'Structured error/BLOCKED returned cleanly', 'Zero uncaught exceptions'],
  ];
  const insT = db.prepare(
    `INSERT OR IGNORE INTO emp002_test_executions (
      test_id, title, category, objective, fixture, input_summary, expected_result, acceptance_criteria, software_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EMP002-FCV2.0')`
  );
  for (const t of testDefs) {
    insT.run(t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7]);
  }
}

function seedEmp003Data(): void {
  const now = new Date().toISOString();

  // Ensure EMP-003 RBAC roles (MGR_001, EMP_003) exist alongside existing institutional roles
  db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
    'MGR_001',
    'MGR_001',
    'مدير استخبارات السوق (EMP-003)',
    'إشراف تشغيلي على اكتشاف المناطق والتحليل البحثي دون اعتماد ذاتي أو تنفيذ تداول',
    75
  );
  db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
    'EMP_003',
    'EMP_003',
    'محلل الدعوم والمقاومات والعرض والطلب',
    'تشغيل وحدات EMP-003 البحثية والتحليلية بالقراءة فقط دون صلاحية اعتماد أو تنفيذ',
    55
  );

  const permIns = db.prepare(`INSERT OR IGNORE INTO permissions (role_id, permission_key, allowed) VALUES (?, ?, ?)`);
  for (const pk of ['view_dashboard', 'manage_agents', 'manage_tasks', 'view_market', 'run_analysis', 'run_backtests', 'manage_memory', 'manage_reports']) {
    permIns.run('MGR_001', pk, 1);
  }
  for (const pk of ['view_dashboard', 'view_market', 'run_analysis', 'run_backtests', 'manage_reports']) {
    permIns.run('EMP_003', pk, 1);
  }

  // Align EMP-003 agent identity strictly without resetting persisted status/test/approval state
  db.prepare(
    `UPDATE agents
     SET name_ar = ?, name_en = ?, role_title = ?, supervisor_id = 'MGR-001',
         status = COALESCE(NULLIF(status, ''), 'IDLE'),
         implementation_status = 'IMPLEMENTED',
         test_status = COALESCE(NULLIF(test_status, ''), 'NOT_TESTED'),
         approval_status = COALESCE(NULLIF(approval_status, ''), 'NOT_APPROVED'),
         independence_level = 'STRICT_READ_ONLY',
         responsibilities_json = ?, permissions_json = ?
     WHERE id = 'EMP-003'`
  ).run(
    'محلل الدعوم والمقاومات والعرض والطلب TITAN SUPREME',
    'TITAN SUPREME — Support, Resistance & Supply-Demand Intelligence',
    'Support, Resistance & Supply-Demand Quantitative Unit',
    JSON.stringify([
      'اكتشاف مناطق الدعم والمقاومة والعرض والطلب لـ XAUUSD (M15/H1/H4)',
      'حساب الهندسة الكمية للمناطق وتجميع IoU ومتجه الأدلة المستقلة',
      'تتبع ردود الفعل المستقلة والاختراق وإعادة الاختبار والإبطال دون تنفيذ تداول',
    ]),
    JSON.stringify(['read_market_data', 'discover_zones', 'run_quant_research', 'zero_trade_execution'])
  );

  // Market Sources Registry (honest connectivity: CSV/SQLite local vs Deriv/TwelveData)
  db.prepare(`DELETE FROM emp003_market_sources WHERE source_id = 'EMP3-SRC-DUKASCOPY'`).run();
  const sources: Array<[string, string, string, string, string, string, number, string, string, string, string | null, string, string]> = [
    ['EMP3-SRC-CSV', 'CSV_LOCAL_IMPORT', 'XAUUSD -> XAUUSD', 'User-imported historical OHLC bars', 'M15 / H1 / H4', 'UTC', 2, 'Validated strictly on upload; gaps/provisional flagged', 'Local historical import; tick volume not exchange volume', 'CONNECTED_LOCAL', now, 'Local CSV upload via /api/v1/datasets/import', 'IMPORTED_HISTORICAL'],
    ['EMP3-SRC-SQLITE', 'SQLITE_PERSISTENT_RESEARCH', 'XAUUSD -> XAUUSD', 'Persisted institutional datasets & research fixtures', 'M15 / H1 / H4', 'UTC', 2, 'Strict FINAL/PROVISIONAL separation enforced', 'Deterministic research fixture tagged SIMULATED_RESEARCH', 'CONNECTED_LOCAL', now, 'Active local SQLite persistent engine', 'SIMULATED_RESEARCH'],
    ['EMP3-SRC-MT5', 'MetaTrader 5 (Read-Only)', 'XAUUSD / GOLD', 'Pending live MT5 terminal bridge', 'M15 / H1 / H4', 'Broker Server / UTC normalized', 2, 'Not connected', 'Tick volume only; depends on broker spread', 'PENDING', null, 'Requires MT5_BRIDGE_URL + read-only MT5 terminal setup', 'UNAVAILABLE'],
    ['EMP3-SRC-TWELVEDATA', 'Twelve Data API', 'XAU/USD', 'Direct REST historical XAU/USD OHLC API', '5min / 15min / 1h / 4h / 1day', 'UTC', 2, 'Spot composite feed; rate limits apply', 'Direct Twelve Data XAU/USD historical candle stream', 'PENDING', null, 'Requires INSTITUTIONAL_API_KEY in server environment', 'IMPORTED_HISTORICAL'],
  ];
  const insSrc = db.prepare(
    `INSERT OR IGNORE INTO emp003_market_sources (
      source_id, provider, symbol_mapping, historical_coverage, resolution, timezone, price_precision,
      missing_data_notes, feed_differences, connection_status, last_verification, required_setup, origin_tag, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const s of sources) {
    insSrc.run(...s, now, now);
  }
  db.prepare(
    `UPDATE emp003_market_sources SET historical_coverage = 'Direct REST historical XAU/USD OHLC API', required_setup = 'Requires INSTITUTIONAL_API_KEY in server environment' WHERE source_id = 'EMP3-SRC-TWELVEDATA' AND required_setup LIKE '%TWELVE_DATA_API_KEY%'`
  ).run();

  // Default Versioned Settings
  const defaultSettings = {
    config_id: 'EMP003-CFG-1.0.0',
    version: '1.0.0-RESEARCH-BASELINE',
    kLeft: 3,
    kRight: 3,
    baseMinCandles: 1,
    baseMaxCandles: 6,
    maxNormalizedBaseRangeAtr: 0.8,
    minDepartureDisplacementAtr: 1.5,
    minClosePathEfficiency: 0.55,
    invalidationAlphaAtr: 0.5,
    iouMergeThreshold: 0.5,
    reactionSeparationAtr: 1.0,
    reactionSeparationBars: 2,
    breakoutConsecutiveCloses: 2,
    breakoutMarginAtr: 0.1,
    pipelinePaused: false,
  };
  db.prepare(
    `INSERT OR IGNORE INTO emp003_system_settings (config_id, version, settings_json, updated_by, updated_at)
     VALUES ('EMP003-CFG-1.0.0', '1.0.0-RESEARCH-BASELINE', ?, 'SYSTEM', ?)`
  ).run(JSON.stringify(defaultSettings), now);

  // Capability Reality Ledger (18 Core Capabilities — NEVER auto-marked APPROVED)
  const caps: Array<[string, number, string, string, string, string, string, string]> = [
    ['CAP-01', 8, 'OHLC Data Contract & Quality Validation', 'IMPLEMENTED', 'Valid CSV/SQLite + Rejected Invalid OHLC', 'Local CSV/SQLite', 'server/emp003/dataValidationAndAtrModule.ts', 'Requires external live market feeds for realtime streaming'],
    ['CAP-02', 8, 'Wilder ATR(14) & Causal True Range Engine', 'IMPLEMENTED', 'Strict causal ATR14 with unavailable-blocking', 'Series OHLC', 'server/emp003/dataValidationAndAtrModule.ts', 'First 14 candles have null ATR by mathematical definition'],
    ['CAP-03', 1, 'Causal Swing Pivot Detection (kLeft=3, kRight=3)', 'IMPLEMENTED', 'KnownAtTime = i+3 close + plateau tie handling', 'Series OHLC', 'server/emp003/discoveryAndGeometryModule.ts', 'Requires 3 future completed bars before availability'],
    ['CAP-04', 1, 'Supply & Demand Formation Engine (RBD/DBR/RBR/DBD)', 'IMPLEMENTED', 'Base<=0.80 ATR, Departure>=1.50 ATR, Efficiency>=0.55', 'Series OHLC + ATR', 'server/emp003/discoveryAndGeometryModule.ts', 'Experimental baseline thresholds require OOS validation'],
    ['CAP-05', 2, 'Deterministic Boundary, Distance & Invalidation Geometry', 'IMPLEMENTED', 'U>L, Midpoint, Width, NW, Signed Distance, Alpha margin', 'Zone Engine', 'server/emp003/discoveryAndGeometryModule.ts', 'Historical boundaries never optimized via future data'],
    ['CAP-06', 2, 'IoU Zone Clustering & Provenance-Safe Merging', 'IMPLEMENTED', 'IoU>=0.50 + type/method/TF guard; preserves Parent IDs', 'Zone Registry', 'server/emp003/discoveryAndGeometryModule.ts', 'Never merges conflicting supply & demand zones'],
    ['CAP-07', 3, '8-Component Evidence Vector E(Z)=[R,D,F,A,P,V,S,Q]', 'IMPLEMENTED', 'Vector exposed without unvalidated manual weights', 'Zone + Reaction', 'server/emp003/evidenceAndLifecycleModule.ts', 'Composite weights blocked until validated training'],
    ['CAP-08', 4, 'Age, Freshness & Mitigation Separation + 7-State Reaction FSM', 'IMPLEMENTED', '1.0 ATR + 2-bar separation prevents duplicate counting', 'Completed Candles', 'server/emp003/evidenceAndLifecycleModule.ts', 'Intrabar sequence ambiguous without tick data'],
    ['CAP-09', 5, 'Breakout, Retest, Acceptance/Rejection & Invalidation Engine', 'IMPLEMENTED', '2-close breakout, linked retest ID, non-deleted invalidation', 'Zones + Candles', 'server/emp003/evidenceAndLifecycleModule.ts', 'Wick alone never classified as strong rejection'],
    ['CAP-10', 6, 'Multi-Timeframe Engine (H4 / H1 / M15 Causal Confluence)', 'IMPLEMENTED', 'KnownAtTime<=AnalysisTime; preserves TF conflicts', 'M15/H1/H4 Datasets', 'server/emp003/mtfAndIntegrationModule.ts', 'Depends on uploaded/available H1 and H4 datasets'],
    ['CAP-11', 7, 'Quantitative Research (5/10/20 Horizons, KM Survival, Bootstrap, Bayesian, Monte Carlo)', 'IMPLEMENTED', 'AMBIGUOUS_INTRABAR detection + baseline comparison', 'Datasets + Zones', 'server/emp003/researchAndValidationModule.ts', 'Edge claims require large real historical corpus'],
    ['CAP-12', 7, 'Chronological 60/20/20 Walk-Forward, Purging, Embargo & Calibration', 'IMPLEMENTED', 'Brier/LogLoss/ECE or INSUFFICIENT DATA (<30 samples)', 'Research Lab', 'server/emp003/researchAndValidationModule.ts', 'Locked final test enforces post-eval immutability'],
    ['CAP-13', 8, 'Zone Registry, Fingerprints & Immutable Audit Logs', 'IMPLEMENTED', 'SHA-256 dataset/config/output fingerprints + SQLite triggers', 'SQLite Persistent', 'server/db.ts + reportingGovernanceAndAuditModule.ts', 'Firestore/Cloud Storage connectors pending project provisioning'],
    ['CAP-14', 9, '38-Field EMP-003 Zone Intelligence Report & Sanitized Exports', 'IMPLEMENTED', 'CSV formula-injection protection + Print/PDF support', 'Analytical Reports', 'server/emp003/reportingGovernanceAndAuditModule.ts', 'None'],
    ['CAP-15', 6, 'Institutional Integrations (EMP-001/002/004/006/010 Contracts)', 'IMPLEMENTED', 'Schema/timestamp validation + NOT_AVAILABLE when unconfigured', 'Local DB / Contracts', 'server/emp003/mtfAndIntegrationModule.ts', 'EMP-004/006/010 external feeds currently NOT_AVAILABLE'],
    ['CAP-16', 9, 'Gemini Controlled Explanation Layer (@google/genai)', 'IMPLEMENTED', 'Structured JSON schema + cited DB record verification', 'Server GEMINI_API_KEY', 'server/emp003/mtfAndIntegrationModule.ts', 'Requires runtime GEMINI_API_KEY secret'],
    ['CAP-17', 9, 'RBAC Authorization, Zero Trade Execution & Failure Recovery', 'IMPLEMENTED', '5 official roles + zero order execution routes + idempotency', 'Server Auth', 'server/routes.ts', 'Firebase Auth external IDP not provisioned; local scrypt/HMAC active'],
    ['CAP-18', 7, 'Standalone Python Statistical Worker (research-worker/)', 'DESIGNED', 'FastAPI worker spec, survival & walk-forward endpoints', 'Standalone Python 3.11+', 'research-worker/app/main.py', 'Requires separate Python/Uvicorn process outside Node.js'],
  ];
  const insCap = db.prepare(
    `INSERT OR IGNORE INTO emp003_capability_ledger (
      capability_id, unit_number, description, state, requirements, data_source, implementation_evidence,
      test_evidence, limitations, last_verified, approval_authority, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'NOT_RUN', ?, NULL, 'MGR-004_INDEPENDENT_AUDIT', ?)`
  );
  for (const c of caps) {
    insCap.run(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], now);
  }

  // 35 Executable Acceptance Tests (T01..T35)
  const tests: Array<[string, string, string, string]> = [
    ['T01', 'OHLC validation blocks invalid High/Low and non-positive prices', 'Corrupted OHLC fixture (High < Low, close <= 0)', 'Blocked with INVALID_OHLC & structured issues'],
    ['T02', 'Duplicate candle detection flags identical UTC timestamps', 'Duplicate timestamp_utc rows', 'duplicate_candles > 0 & series BLOCKED'],
    ['T03', 'Missing timestamp detection identifies sequence gaps', 'Series with skipped 15m candle interval', 'gaps_detected > 0 & missing_timestamps flagged'],
    ['T04', 'Provisional candle handling excludes PROVISIONAL from final evidence', 'Series ending with PROVISIONAL candle', 'provisional_count=1 & excluded from final analysis'],
    ['T05', 'True Range calculation matches max(H-L, |H-PrevC|, |L-PrevC|)', 'Verified 5-bar TR reference fixture', 'Exact match within 1e-6'],
    ['T06', 'Wilder ATR14 calculation matches reference formula and blocks when unavailable', '20-bar ATR fixture + short 5-bar insufficient fixture', 'ATR14 exact on bar 14+; blocked when <15 bars'],
    ['T07', 'Pivot High detection (kLeft=3, kRight=3)', '7-bar peak fixture at index 3', 'PIVOT_HIGH detected at exact high'],
    ['T08', 'Pivot Low detection (kLeft=3, kRight=3)', '7-bar trough fixture at index 3', 'PIVOT_LOW detected at exact low'],
    ['T09', 'Causal pivot availability forbids pivot visibility before i+3 close', 'Evaluate at i+2 vs i+3 close time', 'Excluded at i+2; available at i+3 close'],
    ['T10', 'Equal-high/equal-low plateau tie handling is deterministic without duplicates', 'Double equal-high plateau fixture', 'Single deterministic pivot emitted for plateau'],
    ['T11', 'Support detection associates with confirmed Pivot Low structure', 'Confirmed swing low cluster fixture', 'SUPPORT zone persisted with lower/upper bounds'],
    ['T12', 'Resistance detection associates with confirmed Pivot High structure', 'Confirmed swing high cluster fixture', 'RESISTANCE zone persisted with lower/upper bounds'],
    ['T13', 'Rally-Base-Drop (RBD) Supply formation detection', 'Rally + compact base (<=0.80 ATR) + Drop (>=1.50 ATR, eff>=0.55)', 'SUPPLY_RBD detected with valid metrics'],
    ['T14', 'Drop-Base-Rally (DBR) Demand formation detection', 'Drop + compact base + strong Rally departure', 'DEMAND_DBR detected with valid metrics'],
    ['T15', 'Rally-Base-Rally (RBR) Demand continuation formation detection', 'Rally + compact base + Rally continuation', 'DEMAND_RBR detected with valid metrics'],
    ['T16', 'Drop-Base-Drop (DBD) Supply continuation formation detection', 'Drop + compact base + Drop continuation', 'SUPPLY_DBD detected with valid metrics'],
    ['T17', 'Zone boundary geometry enforces U>L, Midpoint=(L+U)/2, Width=U-L & signed distance', 'Boundary & price distance probes (above/inside/below)', 'Exact U>L, midpoint, width & signed distance'],
    ['T18', 'Normalized width computes W / ATR14 deterministically', 'Zone with known W=3.0 and ATR14=4.0', 'normalized_width === 0.75'],
    ['T19', 'IoU calculation accurately computes Intersection / Union', 'Two overlapping [2640,2650] and [2645,2655] intervals', 'IoU === 0.333333 (+/- 1e-4)'],
    ['T20', 'Merge provenance preserves Cluster ID, Parent Zone IDs & blocks conflicting S/D merge', 'Same-side overlap IoU>=0.50 vs opposite Supply/Demand overlap', 'Same-side cluster retains parent IDs; S/D never merged'],
    ['T21', 'Independent reaction counting enforces 1.0 ATR & 2-bar separation without duplicates', 'Multi-bar continuous touch vs separated re-entry', 'Continuous episode=1 reaction; separated re-entry=2'],
    ['T22', 'Penetration measurement tracks max penetration depth inside zone', 'Zone [2640,2650] penetrated to 2642', 'max_penetration_pct === 80% (Demand)'],
    ['T23', 'MFE and MAE accurately measured across explicit reaction excursion horizon', 'Reaction with known post-entry favorable and adverse excursions', 'Exact MFE & MAE points recorded'],
    ['T24', 'Age and freshness remain strictly separated (touch != consumption)', 'Zone at bar +10 with 1 qualifying visit', 'age_bars=10, freshness_visits=1 separated'],
    ['T25', 'Breakout confirmation requires 2 consecutive completed closes beyond boundary + margin', '1 close vs 2 consecutive closes beyond boundary', '1 close=INITIAL_BREAKOUT; 2 closes=CONFIRMED_BREAKOUT'],
    ['T26', 'Failed breakout detected upon qualifying return inside zone within horizon', 'Close beyond zone followed by immediate return inside', 'state === FAILED_BREAKOUT'],
    ['T27', 'Retest linkage references prior qualified breakout_id and records delay/depth', 'Confirmed breakout followed by zone retest', 'Retest linked to breakout_id with delay & depth'],
    ['T28', 'Invalidation applies alpha*ATR boundary and preserves zone history (never deleted)', 'Close beyond invalidation boundary I_L / I_U', 'lifecycle_state=INVALIDATED, zone retained in DB'],
    ['T29', 'Acceptance/Rejection computes measurable metrics & refuses wick-only strong rejection', 'Single long-wick touch without follow-through', 'Quant metrics recorded; wick-only not labeled strong'],
    ['T30', 'Multi-timeframe synchronization uses completed higher-TF bars & preserves conflicts', 'H4 Supply vs M15 Demand overlap', 'CONFLICTING ZONES reported honestly'],
    ['T31', 'Look-ahead leakage prevention enforces KnownAtTime <= AnalysisTime', 'Future-known zones relative to midpoint AnalysisTime', 'Future zones strictly excluded'],
    ['T32', 'Ground truth & AMBIGUOUS_INTRABAR classification when reaction & invalidation hit in same bar', 'Single wide candle hitting both target & invalidation bounds', 'outcome_class === AMBIGUOUS_INTRABAR'],
    ['T33', 'Walk-forward 60/20/20 split, embargo & locked final test separation', '150-bar research dataset experiment + calibration check', 'Splits enforced, negative results saved, <30 cal=INSUFFICIENT DATA'],
    ['T34', 'Zone registry versions & reproducibility fingerprints match deterministically', 'Two identical pipeline runs on same dataset & config', 'Identical output_fingerprint & immutable zone_versions'],
    ['T35', 'RBAC authorization, immutable SHA-256 audit logs, CSV formula sanitization & zero trade execution', 'Unauthorized approval attempt, audit DELETE attempt, CSV =cmd probe, order route check', 'RBAC blocked, audit DELETE aborted, CSV sanitized, 0 trade routes'],
  ];
  const insTest = db.prepare(
    `INSERT OR IGNORE INTO emp003_test_executions (test_id, objective, input_fixture, expected_output)
     VALUES (?, ?, ?, ?)`
  );
  for (const t of tests) {
    insTest.run(...t);
  }
}

function seedEmp004Data(): void {
  const now = new Date().toISOString();

  const execCols = db.prepare(`PRAGMA table_info(emp004_test_executions)`).all() as Array<{ name: string }>;
  if (execCols.length > 0 && !execCols.some((c) => c.name === 'actual_result')) {
    db.exec(`ALTER TABLE emp004_test_executions ADD COLUMN actual_result TEXT`);
  }

  // Ensure EMP_004 & CONSUMER RBAC roles exist alongside MGR_001, AUDITOR, CEO, etc.
  db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
    'EMP_004',
    'EMP_004',
    'مهندس المؤشرات الفنية والتذبذب الكمي',
    'حساب المؤشرات والزخم والتذبذب وقوة الاتجاه وإجراء الأبحاث الكمية دون صلاحية اعتماد ذاتي أو تنفيذ تداول',
    55
  );
  db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
    'CONSUMER',
    'CONSUMER',
    'مستهلك مؤسسي معتمد',
    'قراءة عقود البيانات والتقارير المعتمدة فقط',
    30
  );
  const permIns = db.prepare(`INSERT OR IGNORE INTO permissions (role_id, permission_key, allowed) VALUES (?, ?, ?)`);
  for (const pk of ['view_dashboard', 'view_market', 'run_analysis', 'run_backtests', 'manage_reports']) {
    permIns.run('EMP_004', pk, 1);
  }
  for (const pk of ['view_dashboard', 'view_market', 'manage_reports']) {
    permIns.run('CONSUMER', pk, 1);
  }

  // Align EMP-004 identity in agents table without resetting persisted status/test/approval state
  db.prepare(
    `UPDATE agents
     SET name_ar = ?, name_en = ?, role_title = ?, supervisor_id = 'MGR-001',
         status = COALESCE(NULLIF(status, ''), 'IDLE'),
         implementation_status = 'IMPLEMENTED',
         test_status = COALESCE(NULLIF(test_status, ''), 'NOT_TESTED'),
         approval_status = COALESCE(NULLIF(approval_status, ''), 'NOT_APPROVED'),
         independence_level = 'STRICT_QUANT_READ_ONLY',
         responsibilities_json = ?, permissions_json = ?
     WHERE id = 'EMP-004'`
  ).run(
    'مهندس المؤشرات الفنية والتذبذب الكمي TITAN SUPREME',
    'TITAN SUPREME — Technical Indicators & Volatility Intelligence',
    'Technical Indicators, Volatility & Statistical Feature Unit',
    JSON.stringify([
      'حساب المؤشرات الرياضية والزخم والتذبذب وقوة الاتجاه لأداة XAUUSD (M15/H1/H4)',
      'هندسة الخصائص الإحصائية وتحليل الاعتمادية والتكرار والأنظمة الكمية',
      'إجراء تجارب البحث الكمي والمعايرة الاحتمالية دون تنفيذ صفقات أو قرارات تداول',
    ]),
    JSON.stringify(['read_market_data', 'compute_indicators', 'run_quant_research', 'zero_trade_execution'])
  );

  // Formula Registry (Explicit ID, Version, Warmup, Init, Edge Cases)
  const formulas: Array<[string, string, string, string, Record<string, unknown>, number, string, string, number, string | null]> = [
    ['FML-SMA', '1.0.0', 'Simple Moving Average', 'MOVING_AVERAGE', { period: 20 }, 20, 'Arithmetic mean of latest n completed closes', 'Returns null during warmup or non-finite input', 6, null],
    ['FML-EMA', '1.0.0', 'Exponential Moving Average', 'MOVING_AVERAGE', { period: 20, alpha: '2/(n+1)' }, 20, 'Seeded with SMA of first n valid observations', 'Propagates recursive smoothing; blocks NaN', 6, null],
    ['FML-WMA', '1.0.0', 'Weighted Moving Average', 'MOVING_AVERAGE', { period: 20 }, 20, 'Chronological linear weights 1..n / (n*(n+1)/2)', 'Returns null during warmup', 6, null],
    ['FML-HMA', '1.0.0', 'Hull Moving Average', 'MOVING_AVERAGE', { period: 16 }, 19, 'WMA(2*WMA(P,floor(n/2))-WMA(P,n), roundHalfUp(sqrt(n)))', 'floor(n/2) min 1; half-up rounding on sqrt(n)', 6, null],
    ['FML-RSI', '1.0.0', 'Wilder Relative Strength Index', 'MOMENTUM', { period: 14 }, 15, 'Initial avg gain/loss = SMA over first n price changes, then Wilder recursion', 'avgLoss=0 & avgGain>0 -> 100; both 0 -> UNDEFINED_FLAT', 6, null],
    ['FML-MACD', '1.0.0', 'MACD (12/26/9)', 'MOMENTUM', { fast: 12, slow: 26, signal: 9 }, 34, 'EMA(12) - EMA(26); Signal = EMA(MACD, 9) seeded on 9th MACD', 'Null until slow + signal - 1 bars complete', 6, null],
    ['FML-STOCH', '1.0.0', 'Stochastic Oscillator', 'MOMENTUM', { kPeriod: 14, dPeriod: 3 }, 14, '100*(Close - LowestLow(n))/(HighestHigh(n)-LowestLow(n))', 'If range == 0 returns state RANGE_ZERO and null %K', 6, null],
    ['FML-STOCHRSI', '1.0.0', 'Stochastic RSI', 'MOMENTUM', { rsiPeriod: 14, stochPeriod: 14 }, 28, 'Stochastic applied to completed Wilder RSI values', 'Zero RSI range returns RANGE_ZERO', 6, null],
    ['FML-ROC', '1.0.0', 'Rate of Change', 'MOMENTUM', { period: 10 }, 11, '100 * (Close(t)/Close(t-n) - 1)', 'Close(t-n) <= 0 returns null', 6, null],
    ['FML-MOM', '1.0.0', 'Price Momentum', 'MOMENTUM', { period: 10 }, 11, 'Close(t) - Close(t-n)', 'Null until t >= n', 6, null],
    ['FML-ADX', '1.0.0', 'Directional Movement & ADX', 'TREND_STRENGTH', { period: 14 }, 28, '+DM/-DM/TR start at idx 1; smoothed at idx n; first ADX at idx 2n-1 (27 for n=14)', 'Zero division protected when TR==0 or +DI+-DI==0', 6, null],
    ['FML-MASLOPE', '1.0.0', 'Normalized MA Slope', 'TREND_STRENGTH', { maPeriod: 20, slopeBars: 5 }, 25, '(EMA(t) - EMA(t-k)) / (k * ATR14)', 'ATR14 == 0 returns null', 6, null],
    ['FML-TR', '1.0.0', 'True Range', 'VOLATILITY', {}, 1, 'max(H-L, |H-PrevC|, |L-PrevC|); idx 0 uses H-L', 'Non-finite bars blocked upstream', 6, null],
    ['FML-ATR', '1.0.0', 'Wilder Average True Range & ATR%', 'VOLATILITY', { period: 14 }, 14, 'SMA of first n TRs at idx n-1; subsequent Wilder recursion', 'Null bars 0..n-2; ATR% null if Close<=0', 6, null],
    ['FML-HV', '1.0.0', 'Historical Volatility (Log Returns)', 'VOLATILITY', { period: 20, tradingDaysPerYear: 252 }, 21, 'Sample std(ddof=1) of log(C_t/C_{t-1}) scaled by sqrt(barsPerYear)', 'Explicit 252 trading-day XAUUSD FX-week calendar per timeframe', 6, '252*96 (M15) | 252*24 (H1) | 252*6 (H4)'],
    ['FML-RV', '1.0.0', 'Realized Volatility', 'VOLATILITY', { window: 20 }, 21, 'sqrt(sum_{i=1..w} r_i^2) over aggregation window', 'Requires positive finite closes', 6, null],
    ['FML-BB', '1.0.0', 'Bollinger Bands (ddof=0)', 'VOLATILITY', { period: 20, k: 2 }, 20, 'Middle=SMA(n), Upper/Lower=Middle +/- k*PopStdDev(ddof=0)', 'Explicit Population StdDev ddof=0 canonical convention', 6, null],
    ['FML-KC', '1.0.0', 'Keltner Channels', 'VOLATILITY', { emaPeriod: 20, atrPeriod: 14, k: 1.5 }, 20, 'Middle=EMA(n), Upper/Lower=EMA +/- k*ATR(atrPeriod)', 'Null until both EMA and ATR warm up', 6, null],
    ['FML-DC', '1.0.0', 'Donchian Channels (Prior Closed Bars)', 'VOLATILITY', { period: 20 }, 21, 'Max High and Min Low over strictly prior n completed bars [t-n..t-1]', 'Current bar NEVER included in channel bounds', 6, null],
    ['FML-STATS', '1.0.0', 'Deterministic Statistical Feature Suite', 'STATISTICAL', { window: 20, ddof: 0 }, 20, 'Rolling Mean, StdDev, Z-Score, Median, MAD, Quantiles, Skew, Kurtosis, Autocorr, Corr', 'StdDev==0 forces Z-Score=UNDEFINED', 6, null],
  ];

  const insFml = db.prepare(
    `INSERT OR IGNORE INTO emp004_formula_registry (
      formula_id, formula_version, name, category, parameters_json, warmup_requirement,
      initialization_method, edge_case_policy, numerical_precision, annualization_convention,
      validation_status, test_evidence, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'IMPLEMENTED', 'Awaiting TEST-001..TEST-055 verification', ?)`
  );
  for (const f of formulas) {
    insFml.run(f[0], f[1], f[2], f[3], JSON.stringify(f[4]), f[5], f[6], f[7], f[8], f[9], now);
  }

  // Indicator Registry (never auto-promoted beyond IMPLEMENTED until test/audit)
  const indicators: Array<[string, string, string, string, string, string, string, string, number, string]> = [
    ['IND-SMA20', 'SMA (20)', 'MOVING_AVERAGE', 'FML-SMA', '1.0.0', 'PAR-1.0.0', 'Close[t-19..t]', 'sma20: number|null', 20, 'TREND_OVERLAP'],
    ['IND-EMA20', 'EMA (20)', 'MOVING_AVERAGE', 'FML-EMA', '1.0.0', 'PAR-1.0.0', 'Close[0..t]', 'ema20: number|null', 20, 'TREND_OVERLAP'],
    ['IND-WMA20', 'WMA (20)', 'MOVING_AVERAGE', 'FML-WMA', '1.0.0', 'PAR-1.0.0', 'Close[t-19..t]', 'wma20: number|null', 20, 'TREND_OVERLAP'],
    ['IND-HMA16', 'HMA (16)', 'MOVING_AVERAGE', 'FML-HMA', '1.0.0', 'PAR-1.0.0', 'Close[t-18..t]', 'hma16: number|null', 19, 'TREND_OVERLAP'],
    ['IND-RSI14', 'Wilder RSI (14)', 'MOMENTUM', 'FML-RSI', '1.0.0', 'PAR-1.0.0', 'Close[0..t]', 'rsi14: number|null + state', 15, 'MOMENTUM_OSCILLATOR'],
    ['IND-MACD', 'MACD (12/26/9)', 'MOMENTUM', 'FML-MACD', '1.0.0', 'PAR-1.0.0', 'Close[0..t]', 'line, signal, histogram', 34, 'MOMENTUM_OSCILLATOR'],
    ['IND-STOCH', 'Stochastic (14,3)', 'MOMENTUM', 'FML-STOCH', '1.0.0', 'PAR-1.0.0', 'HLC[t-13..t]', '%K, %D + RANGE_ZERO guard', 14, 'MOMENTUM_OSCILLATOR'],
    ['IND-STOCHRSI', 'Stochastic RSI (14,14)', 'MOMENTUM', 'FML-STOCHRSI', '1.0.0', 'PAR-1.0.0', 'RSI14[t-13..t]', 'stochRsi: number|null', 28, 'MOMENTUM_OSCILLATOR'],
    ['IND-ROC10', 'ROC (10)', 'MOMENTUM', 'FML-ROC', '1.0.0', 'PAR-1.0.0', 'Close[t], Close[t-10]', 'roc10: number|null', 11, 'MOMENTUM_RETURN'],
    ['IND-MOM10', 'Momentum (10)', 'MOMENTUM', 'FML-MOM', '1.0.0', 'PAR-1.0.0', 'Close[t], Close[t-10]', 'mom10: number|null', 11, 'MOMENTUM_RETURN'],
    ['IND-ADX14', 'ADX / +DI / -DI (14)', 'TREND_STRENGTH', 'FML-ADX', '1.0.0', 'PAR-1.0.0', 'HLC[0..t]', 'adx14, +DI, -DI, DX', 28, 'DIRECTIONAL_STRENGTH'],
    ['IND-MASLOPE', 'Normalized MA Slope (20,5)', 'TREND_STRENGTH', 'FML-MASLOPE', '1.0.0', 'PAR-1.0.0', 'EMA20 + ATR14', 'slopeNormalized', 25, 'DIRECTIONAL_STRENGTH'],
    ['IND-TR', 'True Range', 'VOLATILITY', 'FML-TR', '1.0.0', 'PAR-1.0.0', 'HLC[t], Close[t-1]', 'tr: number', 1, 'RANGE_VOLATILITY'],
    ['IND-ATR14', 'Wilder ATR (14) & ATR%', 'VOLATILITY', 'FML-ATR', '1.0.0', 'PAR-1.0.0', 'TR[0..t], Close[t]', 'atr14, atrPct', 14, 'RANGE_VOLATILITY'],
    ['IND-HV20', 'Historical Volatility (20)', 'VOLATILITY', 'FML-HV', '1.0.0', 'PAR-1.0.0', 'LogReturns[t-19..t]', 'hvAnnualized', 21, 'RETURN_VOLATILITY'],
    ['IND-RV20', 'Realized Volatility (20)', 'VOLATILITY', 'FML-RV', '1.0.0', 'PAR-1.0.0', 'LogReturns[t-19..t]', 'realizedVol', 21, 'RETURN_VOLATILITY'],
    ['IND-BB20', 'Bollinger Bands (20,2)', 'VOLATILITY', 'FML-BB', '1.0.0', 'PAR-1.0.0', 'Close[t-19..t]', 'mid, upper, lower, widthPct', 20, 'DISPERSION_CHANNEL'],
    ['IND-KC20', 'Keltner Channels (20,14,1.5)', 'VOLATILITY', 'FML-KC', '1.0.0', 'PAR-1.0.0', 'EMA20, ATR14', 'mid, upper, lower, widthPct', 20, 'DISPERSION_CHANNEL'],
    ['IND-DC20', 'Donchian Prior Channel (20)', 'VOLATILITY', 'FML-DC', '1.0.0', 'PAR-1.0.0', 'HL[t-20..t-1]', 'upper, lower, widthPct', 21, 'BREAKOUT_CHANNEL'],
    ['IND-STAT20', 'Statistical Feature Pack (20)', 'STATISTICAL', 'FML-STATS', '1.0.0', 'PAR-1.0.0', 'Close/Returns[t-19..t]', 'mean, std, zScore, MAD, skew, kurt, autocorr', 20, 'STATISTICAL_MOMENTS'],
  ];

  const insInd = db.prepare(
    `INSERT OR IGNORE INTO emp004_indicators (
      indicator_id, name, category, formula_id, formula_version, parameter_version,
      input_schema, output_schema, initialization_method, warmup_requirement,
      missing_data_policy, edge_case_policy, numerical_precision, timeframe,
      dependency_group, known_limitations, validation_status, test_evidence, revision_history_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FAIL_CLOSED_BLOCK_MISSING', 'Explicit ZERO_RANGE / UNDEFINED guards', 6, 'M15 / H1 / H4', ?, 'Measurement only; not an autonomous trade signal or forecast', 'IMPLEMENTED', 'Awaiting TEST-001..TEST-055 execution', ?, ?)`
  );
  for (const ind of indicators) {
    insInd.run(
      ind[0], ind[1], ind[2], ind[3], ind[4], ind[5], ind[6], ind[7],
      `See ${ind[3]} specification`, ind[8], ind[9],
      JSON.stringify([{ version: '1.0.0', status: 'IMPLEMENTED', at: now }]),
      now
    );
  }

  // Data Sources (Honest connectivity separation — Dukascopy removed, Twelve Data bound to INSTITUTIONAL_API_KEY)
  db.prepare(`DELETE FROM emp004_sources WHERE source_id = 'EMP4-SRC-DUKASCOPY'`).run();
  const sources: Array<[string, string, string, string, string, number, string, string, string, string, string, string, string | null, string, string | null]> = [
    ['EMP4-SRC-CSV', 'CSV_LOCAL_UPLOAD', 'XAUUSD -> XAUUSD', 'UTC', 'CANONICAL_OHLC', 2, 'ON_DEMAND_UPLOAD', 'User-uploaded historical CSV bars', 'STRICT_GAP_DETECTION_NO_INTERPOLATION', 'TICK', 'LOCAL_READ_WRITE', 'CONNECTED_LOCAL', now, 'Local validated CSV ingestion; temporary upload note if Cloud Storage not bound', null],
    ['EMP4-SRC-SQLITE', 'SQLITE_RESEARCH_FIXTURES', 'XAUUSD -> XAUUSD', 'UTC', 'CANONICAL_OHLC', 2, 'ON_DEMAND', 'Deterministic research & parity fixtures', 'FAIL_CLOSED', 'TICK', 'LOCAL_READ_WRITE', 'CONNECTED_LOCAL', now, 'Active SQLite persistent store with immutability triggers', null],
    ['EMP4-SRC-DERIV', 'Deriv API WebSocket (frxXAUUSD & Demo Broker)', 'XAUUSD -> frxXAUUSD', 'UTC', 'WEBSOCKET_BID_OHLC', 2, 'REALTIME_WEBSOCKET', 'NOT_CONNECTED', 'BLOCK_INCOMPLETE_BARS', 'TICK', 'REQUIRES_API_TOKEN', 'NOT_CONNECTED', null, 'Deriv API direct WebSocket; requires DERIV_API_TOKEN in settings or environment', 'DERIV_API_TOKEN'],
    ['EMP4-SRC-MT5', 'MetaTrader 5 Broker Feed (Read-Only)', 'XAUUSD -> XAUUSD', 'Broker Server / UTC', 'BROKER_BID_OHLC', 2, 'M15 / H1 / H4', 'NOT_CONNECTED', 'BLOCK_INCOMPLETE_BARS', 'TICK', 'REQUIRES_CREDENTIALS', 'NOT_CONNECTED', null, 'Not connected: requires MT5_BRIDGE_URL + read-only terminal bridge', 'MT5_BRIDGE_URL'],
    ['EMP4-SRC-TWELVEDATA', 'Twelve Data Historical API (XAU/USD)', 'XAU/USD -> XAUUSD', 'UTC', 'COMPOSITE_SPOT_OHLC', 2, '15min / 1h / 4h', 'NOT_CONNECTED', 'RATE_LIMIT_GUARD', 'UNKNOWN', 'REQUIRES_API_KEY', 'NOT_CONNECTED', null, 'Direct Twelve Data XAU/USD historical connector via INSTITUTIONAL_API_KEY', 'INSTITUTIONAL_API_KEY'],
    ['EMP4-SRC-INSTITUTIONAL', 'Verified Institutional Liquidity Feed', 'XAUUSD -> XAUUSD', 'UTC', 'FIX_INSTITUTIONAL_OHLC', 3, 'M15 / H1 / H4', 'NOT_CONNECTED', 'STRICT_RECONCILIATION_NO_MERGE', 'REAL', 'REQUIRES_CONTRACT', 'NOT_CONNECTED', null, 'Not connected: requires INSTITUTIONAL_FEED_URL & FIX/REST credentials', 'INSTITUTIONAL_FEED_URL'],
  ];
  const insSrc = db.prepare(
    `INSERT OR IGNORE INTO emp004_sources (
      source_id, provider, instrument_mapping, timezone, ohlc_convention, precision_digits,
      update_frequency, historical_coverage, missing_data_policy, volume_type, access_status,
      connection_status, last_successful_retrieval, validation_evidence, required_env_var, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const s of sources) {
    insSrc.run(...s, now);
  }
  db.prepare(
    `UPDATE emp004_sources SET provider = 'Twelve Data Historical API (XAU/USD)', required_env_var = 'INSTITUTIONAL_API_KEY', validation_evidence = 'Direct Twelve Data XAU/USD historical connector via INSTITUTIONAL_API_KEY' WHERE source_id = 'EMP4-SRC-TWELVEDATA' AND required_env_var = 'TWELVE_DATA_API_KEY'`
  ).run();

  // System Settings
  const defaultSettings = {
    config_id: 'EMP004-CFG-3.0.0',
    parameter_version: 'PAR-1.0.0',
    formula_version: 'FML-1.0.0',
    smaPeriod: 20,
    emaPeriod: 20,
    wmaPeriod: 20,
    hmaPeriod: 16,
    rsiPeriod: 14,
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
    stochKPeriod: 14,
    stochDPeriod: 3,
    rocPeriod: 10,
    adxPeriod: 14,
    atrPeriod: 14,
    hvPeriod: 20,
    rvWindow: 20,
    bbPeriod: 20,
    bbStdMult: 2,
    kcEmaPeriod: 20,
    kcAtrPeriod: 14,
    kcMult: 1.5,
    donchianPeriod: 20,
    statsWindow: 20,
    statsDdof: 0,
    tradingDaysPerYear: 252,
    cloudStorageStatus: 'PERSISTENT_CLOUD_STORAGE_NOT_CONFIGURED_TEMP_UPLOAD_MODE',
    pipelinePaused: false,
  };
  db.prepare(
    `INSERT OR IGNORE INTO emp004_system_settings (config_id, parameter_version, settings_json, updated_by, updated_at)
     VALUES ('EMP004-CFG-3.0.0', 'PAR-1.0.0', ?, 'SYSTEM', ?)`
  ).run(JSON.stringify(defaultSettings), now);

  // Default Institutional API Contracts
  const consumers: Array<[string, string, string]> = [
    ['EMP-001', 'CONTRACT-1.0', 'Trend Strength, ADX, +DI, -DI, Momentum, Volatility Regime'],
    ['EMP-002', 'CONTRACT-1.0', 'Momentum Acceleration, Deceleration, Volatility Expansion/Compression, Conflicts'],
    ['EMP-003', 'CONTRACT-1.0', 'ATR, ATR%, Volatility Percentile, Range Expansion, Volatility Shock'],
    ['EMP-005', 'CONTRACT-1.0', 'Versioned Quantitative Features and Validated Research Evidence'],
    ['EMP-006', 'CONTRACT-1.0', 'Permitted Price-Derived Quantitative Measurements Only'],
    ['EMP-007', 'CONTRACT-1.0', 'Volatility, Momentum, Lag, and Parameter Sensitivity Measurements'],
    ['MGR-003', 'CONTRACT-1.0', 'Risk-Relevant Volatility, ATR%, Shock & Uncertainty Measurements'],
    ['MGR-004', 'CONTRACT-1.0', 'Read-Only Audit Evidence, Formula Records, Research History & Test Evidence'],
    ['MGR-001', 'CONTRACT-1.0', 'Institutional Quantitative Intelligence Reports & MTF Summaries'],
    ['CEO-001', 'CONTRACT-1.0', 'Executive Quantitative Status & Evidence Summaries'],
  ];
  const insInt = db.prepare(
    `INSERT OR IGNORE INTO emp004_integrations (
      consumer_id, contract_version, permitted_fields, operational_status, updated_at
    ) VALUES (?, ?, ?, 'IMPLEMENTED_LOCAL_UNVALIDATED', ?)`
  );
  for (const c of consumers) {
    insInt.run(c[0], c[1], c[2], now);
  }

  // 20 Institutional Acceptance Gates (NOT RUN until verified)
  const gates: Array<[string, string]> = [
    ['GATE-001', 'Identity & Governance'],
    ['GATE-002', 'Formula Specification'],
    ['GATE-003', 'Calculation Correctness'],
    ['GATE-004', 'Initialization & Warm-Up'],
    ['GATE-005', 'Missing Data & Edge Cases'],
    ['GATE-006', 'Momentum Measurement'],
    ['GATE-007', 'Volatility Measurement'],
    ['GATE-008', 'Trend Strength Measurement'],
    ['GATE-009', 'Statistical Validity'],
    ['GATE-010', 'Multi-Timeframe Integrity'],
    ['GATE-011', 'Dependency & Redundancy'],
    ['GATE-012', 'Quantitative Research'],
    ['GATE-013', 'Out-of-Sample Validation'],
    ['GATE-014', 'Probability Calibration'],
    ['GATE-015', 'Data Integrity'],
    ['GATE-016', 'Software Quality'],
    ['GATE-017', 'Automated Testing'],
    ['GATE-018', 'Reproducibility'],
    ['GATE-019', 'Institutional Integration'],
    ['GATE-020', 'Independent Audit'],
  ];
  const insGate = db.prepare(
    `INSERT OR IGNORE INTO emp004_gates (gate_id, gate_name, decision, evidence, updated_at)
     VALUES (?, ?, 'NOT RUN', 'Awaiting verification and independent MGR-004 review', ?)`
  );
  for (const g of gates) {
    insGate.run(g[0], g[1], now);
  }

  // 55 Automated Tests (TEST-001 .. TEST-055)
  const testCases: Array<[string, string, string, string, string]> = [
    ['TEST-001', 'Indicators', 'SMA matches arithmetic mean of latest n valid closes', '10-bar price fixture', 'Exact SMA within 1e-9'],
    ['TEST-002', 'Indicators', 'EMA uses alpha=2/(n+1) seeded with SMA(n)', '10-bar EMA(3) fixture', 'Exact EMA match to hand reference'],
    ['TEST-003', 'Indicators', 'Wilder smoothing matches recursive (prev*(n-1)+val)/n', '20-bar smoothing fixture', 'Exact recursion match'],
    ['TEST-004', 'Momentum', 'RSI matches Wilder initialization & recursion', '20-bar RSI(14) fixture', 'Exact RSI match within 1e-6'],
    ['TEST-005', 'Momentum', 'RSI handles zero gain / zero loss edge cases', 'All-up and flat series', 'All-up=100; flat=UNDEFINED_FLAT'],
    ['TEST-006', 'Momentum', 'MACD (12/26/9) computes line, signal & histogram accurately', '45-bar MACD fixture', 'Exact line/signal/hist values'],
    ['TEST-007', 'Momentum', 'Stochastic returns RANGE_ZERO when HighestHigh == LowestLow', 'Flat 15-bar HLC fixture', 'stochState=RANGE_ZERO, stochK=null'],
    ['TEST-008', 'Momentum', 'ROC matches 100*(Close(t)/Close(t-n)-1)', '15-bar ROC(10) fixture', 'Exact ROC value'],
    ['TEST-009', 'Volatility', 'True Range matches max(H-L, |H-PrevC|, |L-PrevC|)', '5-bar gap fixture', 'Exact TR values'],
    ['TEST-010', 'Volatility', 'ATR matches SMA(n) seed + Wilder recursion', '20-bar ATR(14) fixture', 'Exact ATR14 & null warmup 0..12'],
    ['TEST-011', 'Trend', 'DMI/ADX computes +DM, -DM, +DI, -DI, DX, ADX in exact order', '35-bar directional fixture', 'Exact +DI/-DI/ADX without div-by-zero'],
    ['TEST-012', 'Volatility', 'Bollinger Bands enforce Population StdDev (ddof=0)', '25-bar BB(20,2) fixture', 'Matches ddof=0 within 1e-9'],
    ['TEST-013', 'Volatility', 'Keltner Channels compute EMA(n) +/- k*ATR(m)', '25-bar KC fixture', 'Exact upper/mid/lower values'],
    ['TEST-014', 'Volatility', 'Donchian Channels exclude current breakout bar', 'Breakout spike on bar 20', 'Prior channel ignores bar 20'],
    ['TEST-015', 'Volatility', 'Historical Volatility computes annualized log-return std', '30-bar HV(20) fixture', 'Matches explicit 252*barsPerDay convention'],
    ['TEST-016', 'Volatility', 'Realized Volatility matches sqrt(sum(r^2)) over window', '30-bar RV(20) fixture', 'Exact sqrt(sum(r^2)) match'],
    ['TEST-017', 'Statistics', 'Z-Score enforces population/sample std & returns UNDEFINED on zero variance', 'Standard & constant series', 'Exact Z-score; constant=UNDEFINED'],
    ['TEST-018', 'Validation', 'Missing candle gaps detected and timestamps listed', 'M15 series missing 15m bar', 'missingGapCount > 0'],
    ['TEST-019', 'Validation', 'Duplicate timestamps detected and series blocked', 'Series with duplicate timestamp', 'duplicateCount > 0 & blocked=true'],
    ['TEST-020', 'Validation', 'Invalid OHLC (High<Low, Close>High, non-finite) blocked', 'Corrupted OHLC fixture', 'validationStatus=BLOCKED'],
    ['TEST-021', 'Validation', 'Incomplete candles (isClosed=false) excluded from final calculations', 'Series ending with open candle', 'incompleteCandleCount=1 & excluded'],
    ['TEST-022', 'Validation', 'Data gaps & provider mixing prevented without explicit reconciliation', 'Mixed provider tag probe', 'MIXED_SOURCE_FORBIDDEN flagged'],
    ['TEST-023', 'Numerical', 'Numerical stability handles tiny/huge/constant series without NaN/Inf', 'Extreme float stress fixture', 'Zero NaN/Infinity emitted'],
    ['TEST-024', 'Research', 'Parameter sensitivity measures variance across perturbed lookbacks', '80-bar perturbation probe', 'Sensitivity spread computed'],
    ['TEST-025', 'MTF', 'Multi-timeframe H4/H1/M15 synchronization preserves conflicts', 'Conflicting H4 vs M15 fixture', 'hasConflict=true, disagreements>0'],
    ['TEST-026', 'MTF', 'Look-ahead prevention excludes future H1/H4 bars beyond analysisTime', 'Midpoint T_eval MTF probe', 'Future bars excluded cleanly'],
    ['TEST-027', 'Research', 'Reproducibility produces identical hash across identical runs', 'Seed=42 double run', 'Identical reproducibility_hash'],
    ['TEST-028', 'Dependency', 'Redundancy engine computes Pearson, Spearman & Mutual Information', 'Collinear & independent pairs', 'Correlated pair flagged HIGHLY_REDUNDANT'],
    ['TEST-029', 'Dependency', 'Incremental feature value evaluates OOS ablation delta vs baseline', 'Feature ablation probe', 'Ablation delta & classification persisted'],
    ['TEST-030', 'Regime', 'Quantitative Regime separates Vol/Momentum/Trend/Noise & NEWS CONTEXT UNAVAILABLE', 'Multi-regime series', 'All 5 dims + NEWS CONTEXT UNAVAILABLE'],
    ['TEST-031', 'Volatility', 'Volatility Shock flags extreme range/ATR spike vs rolling history', 'Shock bar 4x ATR spike', 'volatilityShock=true on spike bar'],
    ['TEST-032', 'Research', 'Chronological walk-forward maintains strict time order & embargo', '160-bar walk-forward fixture', 'Walk-forward folds & embargo enforced'],
    ['TEST-033', 'Research', 'Benjamini-Hochberg FDR multiple testing control adjusts p-values', 'Hypothesis family p-values', 'Adjusted FDR p-values monotonic'],
    ['TEST-034', 'Calibration', 'Probability calibration refuses output when N < 30', 'Small N=12 calibration sample', 'INSUFFICIENT DATA – NO CALIBRATED PROBABILITY'],
    ['TEST-035', 'Calibration', 'Probability calibration prevents leakage & separates Platt/Isotonic OOS', 'N=60 OOS calibration fixture', 'Brier, LogLoss, ECE & Wilson CI computed'],
    ['TEST-036', 'Reporting', 'Report Integrity includes all 16 mandatory institutional metadata fields', 'Report generation fixture', 'All 16 fields + SHA-256 hash present'],
    ['TEST-037', 'Sources', 'Source Integrity separates local CSV/SQLite from NOT_CONNECTED external APIs', 'Source registry probe', 'MT5/TwelveData=NOT_CONNECTED'],
    ['TEST-038', 'Regression', 'Regression baseline preserves deterministic indicator outputs across runs', 'Canonical 60-bar regression fixture', 'Zero numerical regression drift'],
    ['TEST-039', 'Integration', 'Institutional contracts include all 14 mandatory contract fields', 'EMP-001/002/003/MGR-003 payloads', 'All 14 contract keys present'],
    ['TEST-040', 'Audit', 'Independent audit evidence blocks EMP-004 self-approval of changes', 'EMP-004 change approval probe', 'Self-approval rejected; MGR-004 allowed'],
    ['TEST-041', 'Indicators', 'HMA rounding uses floor(n/2) min 1 and half-up nearest sqrt(n)', 'n=12 (sqrt=3.46->3) & n=6 (sqrt=2.45->2) & n=2 (sqrt=1.41->1, half=1)', 'Exact rounding indices verified'],
    ['TEST-042', 'Indicators', 'EMA seed consistency matches SMA of first n valid closes', 'EMA(5) at index 4', 'EMA[4] === SMA[4] exactly'],
    ['TEST-043', 'Trend', 'ADX first valid index strictly equals 2*n - 1 (index 27 for n=14)', '35-bar HLC fixture', 'Indices 0..26 null; index 27 valid'],
    ['TEST-044', 'Statistics', 'Statistical estimators record explicit ddof=0 vs ddof=1 convention', '5-value vector [2,4,4,4,5]', 'Pop std vs Sample std distinguished'],
    ['TEST-045', 'Volatility', 'Annualization convention uses documented trading calendar (no magic number)', 'HV M15 vs H4 convention check', 'Explicit 252*barsPerDay documented'],
    ['TEST-046', 'Volatility', 'Point-in-time volatility percentile excludes future observations', 'Series with future 10x spike', 'Earlier percentile invariant to future spike'],
    ['TEST-047', 'Research', 'Nested walk-forward keeps final test period isolated from param tuning', '180-bar nested WF experiment', 'nestedWalkForwardPass=true & zero leakage'],
    ['TEST-048', 'Security', 'RBAC enforces server permissions and blocks VIEWER/self-elevation', 'VIEWER & EMP_004 RBAC probe', 'Unauthorized writes/approvals return 403'],
    ['TEST-049', 'Research', 'Research job idempotency deduplicates identical idempotency keys', 'Duplicate research idempotencyKey', 'Returns existing record without duplicate'],
    ['TEST-050', 'Parity', 'TypeScript/Python parity matches independent reference fixtures within tolerance', 'python-reference/fixtures/parity_fixtures.json', 'Max abs error <= 1e-6 vs reference'],
    ['TEST-051', 'Persistence', 'Dataset version immutability blocks UPDATE/DELETE on emp004_datasets', 'SQLite trigger mutation probe', 'ABORT trigger prevents tamper'],
    ['TEST-052', 'Calibration', 'Calibration dataset separation blocks in-sample train overlap', 'Overlapping train/cal probe', 'Separate OOS split enforced'],
    ['TEST-053', 'Audit', 'Audit log integrity maintains unbroken SHA-256 chain & blocks tampering', 'Audit chain + DELETE/UPDATE probe', 'Chain verified & tamper blocked'],
    ['TEST-054', 'Integration', 'API contracts validate consumer permissions & reject malformed payloads', 'Invalid symbol / consumer probe', 'Structured rejection returned'],
    ['TEST-055', 'Resilience', 'Data corruption fail-closed halts calculations without inventing values', 'NaN/Corrupted OHLC injection', 'operationalState=DATA INVALID / BLOCKED'],
  ];

  const insT = db.prepare(
    `INSERT OR IGNORE INTO emp004_test_executions (
      test_id, category, objective, fixture, expected_output, status
    ) VALUES (?, ?, ?, ?, ?, 'NOT_RUN')`
  );
  for (const t of testCases) {
    insT.run(t[0], t[1], t[2], t[3], t[4]);
  }
}

if (isVitestRuntime || explicitDbPath) {
  const hasUsersTable = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
    .get() as { name?: string } | undefined;
  if (!hasUsersTable) {
    initDatabase();
  }
}







