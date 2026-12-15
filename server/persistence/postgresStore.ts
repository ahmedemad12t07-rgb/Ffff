import { Pool, type PoolConfig } from 'pg';
import type Database from 'better-sqlite3';
import {
  ensureMindLearningPostgresSchema,
  registerMindLearningPostgresPoolProvider,
} from './mindLearningPostgres.ts';

let pgPool: Pool | null = null;
let pgInitAttempted = false;
let pgSchemaReady = false;
let pgLastError: string | null = null;
let snapshotTimer: NodeJS.Timeout | null = null;

function buildPostgresConfig(): PoolConfig | null {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const sslForced = process.env.PGSSLMODE?.trim().toLowerCase() === 'require';

  if (databaseUrl) {
    const needsSsl =
      sslForced ||
      /render\.com|sslmode=require|amazonaws\.com|neon\.tech|supabase\.co/i.test(databaseUrl);
    return {
      connectionString: databaseUrl,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
      max: 8,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    };
  }

  const host = process.env.SQL_HOST?.trim();
  const user = process.env.SQL_USER?.trim();
  const password = process.env.SQL_PASSWORD?.trim();
  const database = process.env.SQL_DB_NAME?.trim();
  const port = Number(process.env.SQL_PORT || '5432');

  if (!host || !user || !database) {
    return null;
  }

  const needsHostSsl = sslForced || /render\.com|amazonaws\.com|neon\.tech|supabase\.co/i.test(host);

  return {
    host,
    user,
    password: password || undefined,
    database,
    port: Number.isFinite(port) && port > 0 ? port : 5432,
    ssl: needsHostSsl ? { rejectUnauthorized: false } : undefined,
    max: 8,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };
}

export function isPostgresConfigured(): boolean {
  return buildPostgresConfig() !== null;
}

export async function getPostgresPool(): Promise<Pool | null> {
  const cfg = buildPostgresConfig();
  if (!cfg) {
    pgSchemaReady = false;
    return null;
  }

  if (!pgPool) {
    pgPool = new Pool(cfg);
    pgPool.on('error', (err) => {
      pgLastError = err.message;
      pgSchemaReady = false;
    });
  }

  if (!pgInitAttempted || !pgSchemaReady) {
    pgInitAttempted = true;
    try {
      await ensurePostgresSchema(pgPool);
      pgSchemaReady = true;
      pgLastError = null;
    } catch (err) {
      pgLastError = err instanceof Error ? err.message : String(err);
      pgSchemaReady = false;
      return null;
    }
  }

  return pgPool;
}

registerMindLearningPostgresPoolProvider(getPostgresPool);

async function ensurePostgresSchema(pool: Pool): Promise<void> {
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
  `);

  await ensureMindLearningPostgresSchema(pool);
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
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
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
    await client.query('COMMIT');
    return { configured: true, deleted: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    pgLastError = msg;
    return { configured: true, deleted: false, error: msg };
  } finally {
    client.release();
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
         access_jti = EXCLUDED.access_jti,
         expires_at = EXCLUDED.expires_at,
         last_active_at = EXCLUDED.last_active_at,
         revoked_at = EXCLUDED.revoked_at`,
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

export function schedulePostgresSnapshotSync(sqliteDb: Database.Database): void {
  if (!isPostgresConfigured()) return;
  if (snapshotTimer) clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(() => {
    void pushInstitutionSnapshotToPostgres(sqliteDb);
  }, 1500);
}

export async function pushInstitutionSnapshotToPostgres(sqliteDb: Database.Database): Promise<boolean> {
  const pool = await getPostgresPool();
  if (!pool) return false;
  try {
    const payload = {
      strategies: sqliteDb.prepare(`SELECT * FROM strategies`).all(),
      decisions: sqliteDb.prepare(`SELECT * FROM decisions ORDER BY created_at DESC LIMIT 200`).all(),
      tasks: sqliteDb.prepare(`SELECT * FROM tasks ORDER BY created_at DESC LIMIT 200`).all(),
      memory_records: sqliteDb.prepare(`SELECT * FROM memory_records ORDER BY created_at DESC LIMIT 200`).all(),
      institution_settings: sqliteDb.prepare(`SELECT * FROM institution_settings`).all(),
    };
    await pool.query(
      `INSERT INTO pg_institution_snapshots (snapshot_key, payload_json, updated_at)
       VALUES ('CORE_STATE', $1, $2)
       ON CONFLICT (snapshot_key) DO UPDATE SET
         payload_json = EXCLUDED.payload_json,
         updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(payload), new Date().toISOString()]
    );
    return true;
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export async function hydrateFromPostgresOnDemand(sqliteDb: Database.Database): Promise<{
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
  };
  const pool = await getPostgresPool();
  if (!pool) {
    return { hydrated: false, restoredCounts };
  }

  try {
    const usersRes = await pool.query(`SELECT * FROM pg_institution_users`);
    const insUser = sqliteDb.prepare(
      `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const u of usersRes.rows) {
      const info = insUser.run(u.id, u.email, u.full_name, u.password_hash, u.role_id, u.status, u.firebase_uid ?? null, u.created_at, u.last_login_at ?? null);
      restoredCounts.users += info.changes;
    }

    const sessRes = await pool.query(`SELECT * FROM pg_user_sessions`);
    const insSess = sqliteDb.prepare(
      `INSERT OR IGNORE INTO user_sessions (id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of sessRes.rows) {
      const info = insSess.run(s.id, s.user_id, s.refresh_token_hash, s.access_jti, s.remember_me ?? 1, s.user_agent ?? null, s.expires_at, s.last_active_at, s.revoked_at ?? null, s.created_at);
      restoredCounts.sessions += info.changes;
    }

    const wsRes = await pool.query(`SELECT * FROM pg_user_workspace_state`);
    const insWs = sqliteDb.prepare(
      `INSERT OR IGNORE INTO user_workspace_state (user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const w of wsRes.rows) {
      const info = insWs.run(w.user_id, w.last_page, w.active_filters_json, w.draft_state_json, w.preferences_json, w.last_transaction_id ?? null, w.updated_at);
      restoredCounts.workspaces += info.changes;
    }

    const txRes = await pool.query(`SELECT * FROM pg_institution_transactions`);
    const insTx = sqliteDb.prepare(
      `INSERT OR IGNORE INTO institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const t of txRes.rows) {
      const info = insTx.run(t.id, t.user_id, t.user_email, t.user_role, t.tx_type, t.symbol, t.title, t.summary, t.payload_json, t.status, t.page_context, t.created_at, t.updated_at);
      restoredCounts.transactions += info.changes;
    }

    const tsRes = await pool.query(`SELECT * FROM pg_trading_sessions`);
    const insTs = sqliteDb.prepare(
      `INSERT OR IGNORE INTO trading_sessions (id, user_id, user_email, account_ref, symbol, mode, opening_balance, current_balance, closing_balance, realized_pnl, operations_count, status, opened_at, closed_at, notes, closing_report_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of tsRes.rows) {
      const info = insTs.run(r.id, r.user_id, r.user_email, r.account_ref, r.symbol, r.mode, r.opening_balance, r.current_balance, r.closing_balance ?? null, r.realized_pnl ?? 0, r.operations_count ?? 0, r.status, r.opened_at, r.closed_at ?? null, r.notes ?? null, r.closing_report_id ?? null, r.updated_at);
      restoredCounts.tradingSessions += info.changes;
    }

    const opRes = await pool.query(`SELECT * FROM pg_trading_session_operations`);
    const insOp = sqliteDb.prepare(
      `INSERT OR IGNORE INTO trading_session_operations (id, session_id, user_id, side, symbol, volume, entry_price, exit_price, pnl, balance_after, notes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const op of opRes.rows) {
      const info = insOp.run(op.id, op.session_id, op.user_id, op.side, op.symbol, op.volume, op.entry_price, op.exit_price ?? null, op.pnl ?? 0, op.balance_after, op.notes ?? null, op.status, op.created_at);
      restoredCounts.tradingOperations += info.changes;
    }

    const repRes = await pool.query(`SELECT * FROM pg_trading_session_reports`);
    const insRep = sqliteDb.prepare(
      `INSERT OR IGNORE INTO trading_session_reports (id, session_id, user_id, opening_balance, closing_balance, total_pnl, total_operations, buy_count, sell_count, summary_json, report_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const rep of repRes.rows) {
      const info = insRep.run(rep.id, rep.session_id, rep.user_id, rep.opening_balance, rep.closing_balance, rep.total_pnl, rep.total_operations, rep.buy_count, rep.sell_count, rep.summary_json, rep.report_hash, rep.created_at);
      restoredCounts.tradingReports += info.changes;
    }

    const snapRes = await pool.query(`SELECT payload_json FROM pg_institution_snapshots WHERE snapshot_key = 'CORE_STATE'`);
    if (snapRes.rows.length > 0 && snapRes.rows[0]?.payload_json) {
      try {
        const parsed = JSON.parse(snapRes.rows[0].payload_json as string) as {
          institution_settings?: Array<{ key: string; value_json: string; updated_by: string; updated_at: string }>;
        };
        if (Array.isArray(parsed.institution_settings)) {
          const getLocalSetting = sqliteDb.prepare(`SELECT updated_at FROM institution_settings WHERE key = ?`);
          const upsertSetting = sqliteDb.prepare(
            `INSERT INTO institution_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
          );
          for (const st of parsed.institution_settings) {
            if (!st?.key) continue;
            const local = getLocalSetting.get(st.key) as { updated_at?: string } | undefined;
            if (!local || (st.updated_at && (!local.updated_at || st.updated_at > local.updated_at))) {
              upsertSetting.run(st.key, st.value_json, st.updated_by || 'PG_RESTORE', st.updated_at || new Date().toISOString());
            }
          }
        }
      } catch {
        // ignore snapshot parse mismatch
      }
    }

    return { hydrated: true, restoredCounts };
  } catch (err) {
    pgLastError = err instanceof Error ? err.message : String(err);
    return { hydrated: false, restoredCounts };
  }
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

  const counts = {
    users: (sqliteDb.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c,
    activeAuthSessions: (sqliteDb.prepare(`SELECT COUNT(*) as c FROM user_sessions WHERE revoked_at IS NULL`).get() as { c: number }).c,
    transactions: (sqliteDb.prepare(`SELECT COUNT(*) as c FROM institution_transactions`).get() as { c: number }).c,
    openTradingSessions: (sqliteDb.prepare(`SELECT COUNT(*) as c FROM trading_sessions WHERE status = 'OPEN'`).get() as { c: number }).c,
    archivedTradingSessions: (sqliteDb.prepare(`SELECT COUNT(*) as c FROM trading_sessions WHERE status = 'CLOSED'`).get() as { c: number }).c,
  };

  return {
    sqlite: {
      active: true,
      dbPath: dbFilePath,
      nonDestructiveStartup: true,
    },
    postgresql: {
      configured,
      connected: pgConnected,
      mode: pgConnected ? 'ACTIVE_DUAL_PERSISTENCE' : configured ? 'CONNECTION_ERROR' : 'NOT_CONFIGURED_ENV_VARS_NEEDED',
      error: pgLastError,
    },
    firestoreCloudSync: {
      enabled: true,
      projectId: 'gen-lang-client-0145742209',
      mode: 'CLIENT_VERIFIED_SYNC',
    },
    counts,
  };
}
