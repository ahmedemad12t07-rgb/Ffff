import dns from 'node:dns/promises';
import zlib from 'node:zlib';
import type Database from 'better-sqlite3';
import type { Pool } from 'pg';
import { getLearningErrorDiagnostics } from './mindLearningPostgres.ts';
import {
  EXTENDED_SNAPSHOT_KEY,
  getPostgresPool,
  isPostgresConfigured,
} from './postgresStore.ts';

const EXPECTED_PG_TABLES = [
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
] as const;

const SIX_MIND_IDS = ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007'] as const;

const SENSITIVE_KEY_RE = /^(?:internal_session_signing_key)$|(?:signing_key|secret|private_key|api_key|api_token|password)/i;
const BARE_RENDER_INTERNAL_HOST_RE = /^dpg-[a-z0-9]+-[a-z]$/i;
const SAFE_IDENT_RE = /^[a-zA-Z0-9_]+$/;

function getSafeHostMetadata(): {
  host: string | null;
  isInternalRenderHost: boolean;
  sslForced: boolean;
  inRenderRuntime: boolean;
  renderRegion: string | null;
} {
  const raw = process.env.DATABASE_URL?.trim() || '';
  let host: string | null = null;
  if (raw) {
    try {
      host = new URL(raw).hostname || null;
    } catch {
      host = null;
    }
  } else if (process.env.SQL_HOST?.trim()) {
    host = process.env.SQL_HOST.trim();
  }
  return {
    host,
    isInternalRenderHost: Boolean(host && BARE_RENDER_INTERNAL_HOST_RE.test(host)),
    sslForced: process.env.PGSSLMODE?.trim().toLowerCase() === 'require',
    inRenderRuntime: process.env.RENDER === 'true',
    renderRegion: process.env.RENDER_REGION?.trim() || null,
  };
}

function safeSqliteCount(sqliteDb: Database.Database, sql: string): number {
  try {
    const row = sqliteDb.prepare(sql).get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  } catch {
    return 0;
  }
}

export interface PostgresInternalSelfTestReport {
  timestamp: string;
  overallOk: boolean;
  blockers: string[];
  runtime: {
    nodeEnv: string;
    inRenderRuntime: boolean;
    renderRegion: string | null;
    sessionSecretConfigured: boolean;
    databaseHost: string | null;
    isInternalRenderHost: boolean;
    sslForced: boolean;
  };
  sqlite: {
    integrity: string;
    tableCount: number;
    pendingOutboxCount: number;
    processingOutboxCount: number;
    failedOutboxCount: number;
    deadLetterOutboxCount: number;
    outboxV7ColumnsReady: boolean;
    activeMindsCount: number;
    pendingDeltasTableExists: boolean;
  };
  postgresql: {
    configured: boolean;
    dnsResolved: boolean | null;
    dnsAddress: string | null;
    connected: boolean;
    databaseName: string | null;
    serverTime: string | null;
    readWriteRollbackVerified: boolean;
    probeError: string | null;
    existingPgTablesCount: number;
    missingPgTables: string[];
    coreRowCounts: Record<string, number>;
    coreStateHasSensitiveKeys: boolean;
    extendedSnapshot: {
      present: boolean;
      formatValid: boolean;
      tableCount: number;
      totalRows: number;
      updatedAt: string | null;
      gzipBytes: number;
      containsExcludedSecretTables: boolean;
      compatibleTables: number;
      compatibleRows: number;
      incompatibleTables: string[];
    };
    remoteOutboxPending: number | null;
    remoteOutboxProcessing: number | null;
    remoteOutboxFailed: number | null;
    remoteOutboxV7ColumnsReady: boolean | null;
  };
  minds: Array<{
    mindId: string;
    localActiveVersions: number;
    localTotalVersions: number;
    localEvaluations: number;
    localShadowComparisons: number;
    localPendingDeltas: number;
  }>;
  learningDiagnostics: ReturnType<typeof getLearningErrorDiagnostics>;
}

export async function runPostgresInternalSelfTest(
  sqliteDb: Database.Database,
  poolOverride?: Pool | null
): Promise<PostgresInternalSelfTestReport> {
  const blockers: string[] = [];
  const meta = getSafeHostMetadata();
  const timestamp = new Date().toISOString();

  // Local SQLite diagnostics (read-only)
  let integrity = 'unknown';
  try {
    integrity = String(sqliteDb.pragma('integrity_check', { simple: true }) ?? 'unknown');
  } catch (err) {
    integrity = `error: ${err instanceof Error ? err.message : String(err)}`;
  }
  const sqliteTableNames = (
    sqliteDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
  const sqliteTableSet = new Set(sqliteTableNames);
  const pendingOutboxCount = safeSqliteCount(
    sqliteDb,
    `SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`
  );
  const processingOutboxCount = safeSqliteCount(
    sqliteDb,
    `SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'PROCESSING'`
  );
  const failedOutboxCount = safeSqliteCount(
    sqliteDb,
    `SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'FAILED'`
  );
  const deadLetterOutboxCount = safeSqliteCount(
    sqliteDb,
    `SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'DEAD_LETTER'`
  );
  const outboxCols = sqliteTableSet.has('pg_mind_sync_outbox')
    ? new Set(
        (sqliteDb.prepare(`PRAGMA table_info(pg_mind_sync_outbox)`).all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      )
    : new Set<string>();
  const outboxV7ColumnsReady =
    outboxCols.has('processing_started_at') &&
    outboxCols.has('processing_worker_id') &&
    outboxCols.has('sync_duration_ms');
  const pendingDeltasTableExists = sqliteTableSet.has('pg_mind_pending_deltas');

  const minds = SIX_MIND_IDS.map((mindId) => ({
    mindId,
    localActiveVersions:
      (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_weight_versions WHERE mind_id = ? AND status = 'ACTIVE'`).get(mindId) as { c: number } | undefined)?.c ?? 0,
    localTotalVersions:
      (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_weight_versions WHERE mind_id = ?`).get(mindId) as { c: number } | undefined)?.c ?? 0,
    localEvaluations:
      (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_reward_evaluations WHERE mind_id = ?`).get(mindId) as { c: number } | undefined)?.c ?? 0,
    localShadowComparisons:
      (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_shadow_comparisons WHERE mind_id = ?`).get(mindId) as { c: number } | undefined)?.c ?? 0,
    localPendingDeltas: pendingDeltasTableExists
      ? ((sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_pending_deltas WHERE mind_id = ? AND status = 'PENDING'`).get(mindId) as { c: number } | undefined)?.c ?? 0)
      : 0,
  }));
  const activeMindsCount = minds.filter((m) => m.localActiveVersions === 1).length;

  const report: PostgresInternalSelfTestReport = {
    timestamp,
    overallOk: false,
    blockers,
    runtime: {
      nodeEnv: process.env.NODE_ENV || 'development',
      inRenderRuntime: meta.inRenderRuntime,
      renderRegion: meta.renderRegion,
      sessionSecretConfigured: Boolean(process.env.SESSION_SECRET?.trim()),
      databaseHost: meta.host,
      isInternalRenderHost: meta.isInternalRenderHost,
      sslForced: meta.sslForced,
    },
    sqlite: {
      integrity,
      tableCount: sqliteTableNames.length,
      pendingOutboxCount,
      processingOutboxCount,
      failedOutboxCount,
      deadLetterOutboxCount,
      outboxV7ColumnsReady,
      activeMindsCount,
      pendingDeltasTableExists,
    },
    postgresql: {
      configured: poolOverride !== undefined ? Boolean(poolOverride) : isPostgresConfigured(),
      dnsResolved: null,
      dnsAddress: null,
      connected: false,
      databaseName: null,
      serverTime: null,
      readWriteRollbackVerified: false,
      probeError: null,
      existingPgTablesCount: 0,
      missingPgTables: [],
      coreRowCounts: {},
      coreStateHasSensitiveKeys: false,
      extendedSnapshot: {
        present: false,
        formatValid: false,
        tableCount: 0,
        totalRows: 0,
        updatedAt: null,
        gzipBytes: 0,
        containsExcludedSecretTables: false,
        compatibleTables: 0,
        compatibleRows: 0,
        incompatibleTables: [],
      },
      remoteOutboxPending: null,
      remoteOutboxProcessing: null,
      remoteOutboxFailed: null,
      remoteOutboxV7ColumnsReady: null,
    },
    minds,
    learningDiagnostics: getLearningErrorDiagnostics(),
  };

  if (integrity !== 'ok') {
    blockers.push(`SQLite integrity check returned "${integrity}"`);
  }
  if (!report.runtime.sessionSecretConfigured) {
    blockers.push('SESSION_SECRET environment variable is not configured');
  }
  if (meta.isInternalRenderHost && !meta.inRenderRuntime) {
    blockers.push(
      `DATABASE_URL host "${meta.host}" is a Render internal-only address and cannot resolve outside Render`
    );
  }

  // Optional DNS check when using real env host (skip for mock pool overrides)
  if (poolOverride === undefined && meta.host && (!meta.isInternalRenderHost || meta.inRenderRuntime)) {
    try {
      const lookup = await dns.lookup(meta.host);
      report.postgresql.dnsResolved = true;
      report.postgresql.dnsAddress = lookup.address;
    } catch (err) {
      report.postgresql.dnsResolved = false;
      report.postgresql.probeError = err instanceof Error ? err.message : String(err);
      blockers.push(`DNS lookup failed for "${meta.host}": ${report.postgresql.probeError}`);
      return report;
    }
  }

  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) {
    blockers.push('PostgreSQL pool is unavailable or DATABASE_URL is not configured in this runtime');
    return report;
  }

  // 1 & 2. Connection + non-destructive read/write probe inside TEMP TABLE + ROLLBACK
  const client = await pool.connect();
  try {
    const readRes = await client.query(`SELECT current_database() AS db, now() AS server_time`);
    report.postgresql.connected = true;
    report.postgresql.databaseName = readRes.rows[0]?.db ? String(readRes.rows[0].db) : null;
    report.postgresql.serverTime = readRes.rows[0]?.server_time
      ? new Date(String(readRes.rows[0].server_time)).toISOString()
      : null;

    await client.query('BEGIN');
    try {
      await client.query(
        `CREATE TEMP TABLE _sg_internal_pg_probe (id INTEGER PRIMARY KEY, probe_note TEXT NOT NULL)`
      );
      await client.query(`INSERT INTO _sg_internal_pg_probe (id, probe_note) VALUES ($1, $2)`, [
        1,
        'render-selftest-ok',
      ]);
      const checkRes = await client.query(`SELECT probe_note FROM _sg_internal_pg_probe WHERE id = $1`, [1]);
      report.postgresql.readWriteRollbackVerified = checkRes.rows[0]?.probe_note === 'render-selftest-ok';
    } finally {
      await client.query('ROLLBACK');
    }

    // 3. Schema table coverage check
    const tblRes = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'pg_%' ORDER BY table_name`
    );
    const existingPgTables = new Set(tblRes.rows.map((r) => String(r.table_name)));
    report.postgresql.existingPgTablesCount = existingPgTables.size;
    report.postgresql.missingPgTables = EXPECTED_PG_TABLES.filter((t) => !existingPgTables.has(t));
    if (report.postgresql.missingPgTables.length > 0) {
      blockers.push(`Missing PostgreSQL tables: ${report.postgresql.missingPgTables.join(', ')}`);
    }

    // Core table counts (safe fixed allowlist)
    const countTables = [
      'pg_institution_users',
      'pg_autonomous_cycles',
      'pg_positions',
      'pg_orders',
      'pg_market_data',
      'pg_audit_logs',
      'pg_mind_weight_versions',
      'pg_mind_reward_evaluations',
      'pg_mind_shadow_comparisons',
      'pg_mind_pending_deltas',
    ];
    for (const t of countTables) {
      if (!existingPgTables.has(t)) continue;
      const cRes = await client.query(`SELECT COUNT(*)::int AS c FROM ${t}`);
      report.postgresql.coreRowCounts[t] = Number(cRes.rows[0]?.c ?? 0);
    }

    // Remote outbox pending/processing/failed counts & V7 column check
    if (existingPgTables.has('pg_mind_sync_outbox')) {
      const pRes = await client.query(`SELECT COUNT(*)::int AS c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`);
      const prRes = await client.query(`SELECT COUNT(*)::int AS c FROM pg_mind_sync_outbox WHERE status = 'PROCESSING'`);
      const fRes = await client.query(`SELECT COUNT(*)::int AS c FROM pg_mind_sync_outbox WHERE status IN ('FAILED', 'DEAD_LETTER')`);
      const colRes = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pg_mind_sync_outbox'`
      );
      const pgOutboxCols = new Set(colRes.rows.map((r) => String(r.column_name)));
      report.postgresql.remoteOutboxPending = Number(pRes.rows[0]?.c ?? 0);
      report.postgresql.remoteOutboxProcessing = Number(prRes.rows[0]?.c ?? 0);
      report.postgresql.remoteOutboxFailed = Number(fRes.rows[0]?.c ?? 0);
      report.postgresql.remoteOutboxV7ColumnsReady =
        pgOutboxCols.has('processing_started_at') &&
        pgOutboxCols.has('processing_worker_id') &&
        pgOutboxCols.has('sync_duration_ms');
    }

    // 4. Snapshot integrity + secret-free + dry-run restore compatibility
    if (existingPgTables.has('pg_institution_snapshots')) {
      const coreSnap = await client.query(
        `SELECT payload_json FROM pg_institution_snapshots WHERE snapshot_key = $1`,
        ['CORE_STATE']
      );
      if (coreSnap.rows.length > 0 && coreSnap.rows[0]?.payload_json) {
        const raw = coreSnap.rows[0].payload_json;
        const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
          institution_settings?: Array<{ key?: string }>;
        };
        const settings = Array.isArray(parsed?.institution_settings) ? parsed.institution_settings : [];
        report.postgresql.coreStateHasSensitiveKeys = settings.some(
          (row) => row?.key && SENSITIVE_KEY_RE.test(String(row.key))
        );
        if (report.postgresql.coreStateHasSensitiveKeys) {
          blockers.push('CORE_STATE snapshot in PostgreSQL still contains sensitive setting keys');
        }
      }

      const extSnap = await client.query(
        `SELECT payload_json, updated_at FROM pg_institution_snapshots WHERE snapshot_key = $1`,
        [EXTENDED_SNAPSHOT_KEY]
      );
      if (extSnap.rows.length > 0 && extSnap.rows[0]?.payload_json) {
        report.postgresql.extendedSnapshot.present = true;
        report.postgresql.extendedSnapshot.updatedAt = extSnap.rows[0].updated_at
          ? String(extSnap.rows[0].updated_at)
          : null;
        const raw = extSnap.rows[0].payload_json;
        const envelope = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
          format?: string;
          tableCount?: number;
          totalRows?: number;
          data?: string;
        };
        if (envelope?.format === 'gzip-base64-json-v1' && typeof envelope.data === 'string' && envelope.data) {
          const gzBuf = Buffer.from(envelope.data, 'base64');
          const decoded = JSON.parse(zlib.gunzipSync(gzBuf).toString('utf8')) as Record<string, Array<Record<string, unknown>>>;
          report.postgresql.extendedSnapshot.formatValid = true;
          report.postgresql.extendedSnapshot.gzipBytes = gzBuf.length;
          report.postgresql.extendedSnapshot.tableCount = Number(envelope.tableCount ?? Object.keys(decoded).length);
          report.postgresql.extendedSnapshot.totalRows = Number(envelope.totalRows ?? 0);

          const forbiddenTables = ['users', 'user_sessions', 'password_resets', 'institution_settings'];
          report.postgresql.extendedSnapshot.containsExcludedSecretTables = forbiddenTables.some(
            (ft) => Object.prototype.hasOwnProperty.call(decoded, ft)
          );
          if (report.postgresql.extendedSnapshot.containsExcludedSecretTables) {
            blockers.push('EXTENDED_SQLITE_TABLES_GZ_V1 unexpectedly contains excluded auth/settings tables');
          }

          let compatibleTables = 0;
          let compatibleRows = 0;
          const incompatibleTables: string[] = [];
          for (const [tbl, rows] of Object.entries(decoded)) {
            if (!SAFE_IDENT_RE.test(tbl) || !sqliteTableSet.has(tbl) || !Array.isArray(rows)) {
              incompatibleTables.push(tbl);
              continue;
            }
            compatibleTables += 1;
            compatibleRows += rows.length;
          }
          report.postgresql.extendedSnapshot.compatibleTables = compatibleTables;
          report.postgresql.extendedSnapshot.compatibleRows = compatibleRows;
          report.postgresql.extendedSnapshot.incompatibleTables = incompatibleTables;
        } else {
          blockers.push('EXTENDED_SQLITE_TABLES_GZ_V1 format is invalid');
        }
      } else {
        blockers.push('EXTENDED_SQLITE_TABLES_GZ_V1 snapshot is not yet stored in PostgreSQL');
      }
    }

    if (!report.postgresql.readWriteRollbackVerified) {
      blockers.push('PostgreSQL TEMP TABLE read/write/rollback probe failed');
    }
  } catch (err) {
    report.postgresql.probeError = err instanceof Error ? err.message : String(err);
    blockers.push(`PostgreSQL self-test probe error: ${report.postgresql.probeError}`);
  } finally {
    client.release();
  }

  report.overallOk =
    report.postgresql.connected &&
    report.postgresql.readWriteRollbackVerified &&
    blockers.length === 0;

  return report;
}
