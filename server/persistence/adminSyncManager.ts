import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type Database from 'better-sqlite3';
import type { Pool } from 'pg';
import { runWithSqliteAsyncWriteLock } from '../db.ts';
import { processMindSyncOutbox } from './mindLearningPostgres.ts';
import {
  runPostgresInternalSelfTest,
  type PostgresInternalSelfTestReport,
} from './postgresSelfTest.ts';
import {
  EXTENDED_SNAPSHOT_KEY,
  getPostgresPool,
  pushInstitutionSnapshotToPostgres,
} from './postgresStore.ts';

export const SAFE_SYNC_BUNDLE_FORMAT = 'supreme-gold-safe-sync-bundle-v1';
export const MAX_COMPRESSED_BUNDLE_BYTES = 4 * 1024 * 1024; // 4 MB compressed ceiling
export const MAX_DECOMPRESSED_BUNDLE_BYTES = 50 * 1024 * 1024; // 50 MB zip-bomb protection

const SAFE_SQLITE_IDENT_RE = /^[a-zA-Z0-9_]+$/;
const SECRET_COLUMN_VALUE_KEY_RE = /^(?:internal_session_signing_key)$|(?:signing_key|secret|private_key|api_key|api_token|password)/i;

// Auth, session, settings, and direct-secret tables are ALWAYS excluded from the export/import bundle
const STRICTLY_EXCLUDED_TABLES = new Set<string>([
  'users',
  'user_sessions',
  'user_workspace_state',
  'password_resets',
  'email_verifications',
  'institution_settings',
]);

// Core normalized pg_* tables (except mind learning tables, which are explicitly bundled separately)
const CORE_DIRECT_PG_TABLES = new Set<string>([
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
  'institution_transactions',
  'trading_sessions',
  'trading_session_operations',
  'trading_session_reports',
]);

const MIND_TABLES_TO_BUNDLE = [
  'pg_mind_stress_simulations',
  'pg_mind_weight_versions',
  'pg_mind_reward_evaluations',
  'pg_mind_shadow_comparisons',
  'pg_mind_learning_memory',
  'pg_mind_validation_runs',
  'pg_mind_challenger_reviews',
  'pg_mind_drift_events',
  'pg_mind_pending_deltas',
  'pg_mind_sync_state',
] as const;

let activeSyncOperation: { name: string; startedAt: string; actorId: string } | null = null;
let lastVerifiedBackupInfo: {
  backupKey: string;
  sha256: string;
  createdAt: string;
  rowCounts: Record<string, number>;
} | null = null;

export function getActiveSyncOperation() {
  return activeSyncOperation;
}

export function getLastVerifiedBackupInfo() {
  return lastVerifiedBackupInfo;
}

export function acquireSyncLock(name: string, actorId: string): boolean {
  if (activeSyncOperation) return false;
  activeSyncOperation = { name, startedAt: new Date().toISOString(), actorId };
  return true;
}

export function releaseSyncLock(name: string): void {
  if (activeSyncOperation?.name === name) {
    activeSyncOperation = null;
  }
}

export interface SafeSyncBundlePayload {
  format: typeof SAFE_SYNC_BUNDLE_FORMAT;
  exportedAt: string;
  exportedByUserId: string;
  exportedByRole: string;
  extendedTables: Record<string, Array<Record<string, unknown>>>;
  mindTables: Record<string, Array<Record<string, unknown>>>;
  outboxPendingRows: Array<Record<string, unknown>>;
  meta: {
    extendedTableCount: number;
    extendedRowCount: number;
    mindTableCount: number;
    mindRowCount: number;
    outboxPendingCount: number;
    excludedSecurityTables: string[];
  };
}

function isAllowedExtendedTable(tableName: string): boolean {
  if (!SAFE_SQLITE_IDENT_RE.test(tableName)) return false;
  if (tableName.startsWith('sqlite_') || tableName.startsWith('pg_')) return false;
  if (STRICTLY_EXCLUDED_TABLES.has(tableName)) return false;
  if (CORE_DIRECT_PG_TABLES.has(tableName)) return false;
  return true;
}

function gunzipWithLimit(gzBuffer: Buffer, maxBytes: number): Buffer {
  return zlib.gunzipSync(gzBuffer, { maxOutputLength: maxBytes });
}

function redactRowIfSensitiveKeyColumn(row: Record<string, unknown>): Record<string, unknown> {
  const keyVal = row.key;
  if (typeof keyVal === 'string' && SECRET_COLUMN_VALUE_KEY_RE.test(keyVal)) {
    return { ...row, value_json: null };
  }
  return row;
}

export function exportSafeSyncBundle(
  sqliteDb: Database.Database,
  actor: { id: string; roleId: string }
): {
  gzipBuffer: Buffer;
  bundleBase64: string;
  payloadSha256: string;
  meta: SafeSyncBundlePayload['meta'];
  exportedAt: string;
  gzipBytes: number;
} {
  const allTables = sqliteDb
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .all() as Array<{ name: string }>;
  const existingSet = new Set(allTables.map((t) => t.name));

  const extendedTables: Record<string, Array<Record<string, unknown>>> = {};
  let extendedTableCount = 0;
  let extendedRowCount = 0;

  for (const { name } of allTables) {
    if (!isAllowedExtendedTable(name)) continue;
    try {
      const rows = sqliteDb.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>;
      if (rows.length > 0) {
        extendedTables[name] = rows.map(redactRowIfSensitiveKeyColumn);
        extendedTableCount += 1;
        extendedRowCount += rows.length;
      }
    } catch {
      // Skip unreadable virtual tables
    }
  }

  const mindTables: Record<string, Array<Record<string, unknown>>> = {};
  let mindTableCount = 0;
  let mindRowCount = 0;
  for (const tName of MIND_TABLES_TO_BUNDLE) {
    if (!existingSet.has(tName)) continue;
    try {
      const rows = sqliteDb.prepare(`SELECT * FROM "${tName}"`).all() as Array<Record<string, unknown>>;
      if (rows.length > 0) {
        mindTables[tName] = rows;
        mindTableCount += 1;
        mindRowCount += rows.length;
      }
    } catch {
      // Skip if absent
    }
  }

  let outboxPendingRows: Array<Record<string, unknown>> = [];
  if (existingSet.has('pg_mind_sync_outbox')) {
    outboxPendingRows = sqliteDb
      .prepare(`SELECT * FROM pg_mind_sync_outbox WHERE status = 'PENDING' ORDER BY created_at ASC, rowid ASC`)
      .all() as Array<Record<string, unknown>>;
  }

  const exportedAt = new Date().toISOString();
  const payload: SafeSyncBundlePayload = {
    format: SAFE_SYNC_BUNDLE_FORMAT,
    exportedAt,
    exportedByUserId: actor.id,
    exportedByRole: actor.roleId,
    extendedTables,
    mindTables,
    outboxPendingRows,
    meta: {
      extendedTableCount,
      extendedRowCount,
      mindTableCount,
      mindRowCount,
      outboxPendingCount: outboxPendingRows.length,
      excludedSecurityTables: Array.from(STRICTLY_EXCLUDED_TABLES),
    },
  };

  const rawJson = JSON.stringify(payload);
  const payloadSha256 = crypto.createHash('sha256').update(rawJson, 'utf8').digest('hex');
  const gzipBuffer = zlib.gzipSync(Buffer.from(rawJson, 'utf8'));

  return {
    gzipBuffer,
    bundleBase64: gzipBuffer.toString('base64'),
    payloadSha256,
    meta: payload.meta,
    exportedAt,
    gzipBytes: gzipBuffer.length,
  };
}

export async function runBackupAndCheckInPostgres(
  sqliteDb: Database.Database,
  actor: { id: string; roleId: string },
  poolOverride?: Pool | null
): Promise<{
  ok: boolean;
  backupKey: string | null;
  backupSha256: string | null;
  createdAt: string;
  rowCounts: Record<string, number>;
  error: string | null;
  preCheck: PostgresInternalSelfTestReport;
}> {
  const createdAt = new Date().toISOString();
  const preCheck = await runPostgresInternalSelfTest(sqliteDb, poolOverride);
  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool || !preCheck.postgresql.connected) {
    return {
      ok: false,
      backupKey: null,
      backupSha256: null,
      createdAt,
      rowCounts: {},
      error: preCheck.postgresql.probeError || 'PostgreSQL غير متصل حالياً داخل هذه البيئة.',
      preCheck,
    };
  }

  const backupTables = [
    'pg_mind_weight_versions',
    'pg_mind_reward_evaluations',
    'pg_mind_shadow_comparisons',
    'pg_mind_stress_simulations',
    'pg_mind_learning_memory',
    'pg_mind_drift_events',
    'pg_mind_pending_deltas',
    'pg_mind_validation_runs',
    'pg_mind_challenger_reviews',
    'pg_mind_sync_outbox',
    'pg_institution_snapshots',
  ];

  const existingSetRes = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'pg_%'`
  );
  const existingSet = new Set(existingSetRes.rows.map((r) => String(r.table_name)));

  const rowCounts: Record<string, number> = {};
  const snapshotData: Record<string, Array<Record<string, unknown>>> = {};
  for (const tbl of backupTables) {
    if (!existingSet.has(tbl)) continue;
    if (tbl === 'pg_institution_snapshots') {
      // Avoid recursive self-backup bloat: store only metadata for existing snapshot keys
      const snapMeta = await pool.query(
        `SELECT snapshot_key, updated_at, length(payload_json) AS payload_bytes
         FROM pg_institution_snapshots
         WHERE snapshot_key IN ('CORE_STATE', $1)`,
        [EXTENDED_SNAPSHOT_KEY]
      );
      snapshotData[tbl] = snapMeta.rows as Array<Record<string, unknown>>;
      rowCounts[tbl] = snapMeta.rows.length;
      continue;
    }
    const res = await pool.query(`SELECT * FROM ${tbl}`);
    snapshotData[tbl] = res.rows as Array<Record<string, unknown>>;
    rowCounts[tbl] = res.rows.length;
  }

  const rawBackup = JSON.stringify({
    kind: 'PRE_SYNC_LOGICAL_BACKUP_V1',
    createdAt,
    createdByUserId: actor.id,
    createdByRole: actor.roleId,
    rowCounts,
    data: snapshotData,
  });
  const backupSha256 = crypto.createHash('sha256').update(rawBackup, 'utf8').digest('hex');
  const gzBackup = zlib.gzipSync(Buffer.from(rawBackup, 'utf8'));
  const backupKey = `PRE_SYNC_BACKUP_${createdAt.replace(/[:.]/g, '-')}`;

  const envelope = JSON.stringify({
    format: 'gzip-base64-json-v1',
    sha256: backupSha256,
    createdAt,
    rowCounts,
    data: gzBackup.toString('base64'),
  });

  await pool.query(
    `INSERT INTO pg_institution_snapshots (snapshot_key, payload_json, updated_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (snapshot_key) DO NOTHING`,
    [backupKey, envelope, createdAt]
  );

  // Verify read-back integrity
  const verifyRes = await pool.query(
    `SELECT payload_json FROM pg_institution_snapshots WHERE snapshot_key = $1`,
    [backupKey]
  );
  if (verifyRes.rows.length === 0 || !verifyRes.rows[0]?.payload_json) {
    throw new Error('Backup write verification failed: snapshot key not readable after insert.');
  }
  const verifyEnv = JSON.parse(String(verifyRes.rows[0].payload_json)) as { sha256?: string; data?: string };
  const verifiedRaw = gunzipWithLimit(Buffer.from(String(verifyEnv.data || ''), 'base64'), MAX_DECOMPRESSED_BUNDLE_BYTES).toString('utf8');
  const verifiedSha = crypto.createHash('sha256').update(verifiedRaw, 'utf8').digest('hex');
  if (verifiedSha !== backupSha256) {
    throw new Error('Backup SHA-256 read-back verification mismatch.');
  }

  lastVerifiedBackupInfo = { backupKey, sha256: backupSha256, createdAt, rowCounts };

  return {
    ok: true,
    backupKey,
    backupSha256,
    createdAt,
    rowCounts,
    error: null,
    preCheck,
  };
}

export async function checkMigration03Status(pool: Pool): Promise<{
  applied: boolean;
  hasPendingDeltas: boolean;
  hasIsFrozen: boolean;
  hasFrozenAt: boolean;
}> {
  const res = await pool.query(
    `SELECT
       EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = 'pg_mind_pending_deltas'
       ) AS has_pending_deltas,
       EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions' AND column_name = 'is_frozen'
       ) AS has_is_frozen,
       EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'pg_mind_weight_versions' AND column_name = 'frozen_at'
       ) AS has_frozen_at`
  );
  const row = res.rows[0] as {
    has_pending_deltas?: boolean;
    has_is_frozen?: boolean;
    has_frozen_at?: boolean;
  };
  const hasPendingDeltas = Boolean(row?.has_pending_deltas);
  const hasIsFrozen = Boolean(row?.has_is_frozen);
  const hasFrozenAt = Boolean(row?.has_frozen_at);
  return {
    applied: hasPendingDeltas && hasIsFrozen && hasFrozenAt,
    hasPendingDeltas,
    hasIsFrozen,
    hasFrozenAt,
  };
}

export async function applyMigration03Safely(poolOverride?: Pool | null): Promise<{
  ok: boolean;
  alreadyApplied: boolean;
  status: {
    applied: boolean;
    hasPendingDeltas: boolean;
    hasIsFrozen: boolean;
    hasFrozenAt: boolean;
  };
  error: string | null;
}> {
  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) {
    return {
      ok: false,
      alreadyApplied: false,
      status: { applied: false, hasPendingDeltas: false, hasIsFrozen: false, hasFrozenAt: false },
      error: 'PostgreSQL غير متصل حالياً داخل هذه البيئة.',
    };
  }

  const before = await checkMigration03Status(pool);
  if (before.applied) {
    return { ok: true, alreadyApplied: true, status: before, error: null };
  }

  const migrationPath = path.resolve(
    process.cwd(),
    'server',
    'persistence',
    'migrations',
    '03_shadow_candidate_freeze_and_pending_queue.sql'
  );
  const sqlContent = fs.readFileSync(migrationPath, 'utf8');
  const client = await pool.connect();
  let released = false;
  let destroyOnErr = false;
  try {
    await client.query('BEGIN');
    await client.query(sqlContent);
    await client.query('COMMIT');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Connection terminated|timeout|ECONNRESET|ETIMEDOUT|57P01/i.test(msg)) {
      destroyOnErr = true;
    }
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    if (!released) {
      released = true;
      try {
        (client as { release: (err?: Error | boolean) => void }).release(destroyOnErr ? true : undefined);
      } catch {
        // ignore double-release
      }
    }
  }

  const after = await checkMigration03Status(pool);
  return {
    ok: after.applied,
    alreadyApplied: false,
    status: after,
    error: after.applied ? null : 'Migration 03 ran but post-check did not confirm all expected objects.',
  };
}

function insertRowsIgnoreIntoSqlite(
  sqliteDb: Database.Database,
  tableName: string,
  rows: Array<Record<string, unknown>>,
  existingTables: Set<string>
): number {
  if (!SAFE_SQLITE_IDENT_RE.test(tableName) || !existingTables.has(tableName) || rows.length === 0) {
    return 0;
  }
  const tableCols = (sqliteDb.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  const colSet = new Set(tableCols);
  const keys = Object.keys(rows[0] || {}).filter((k) => SAFE_SQLITE_IDENT_RE.test(k) && colSet.has(k));
  if (keys.length === 0) return 0;

  const quotedCols = keys.map((c) => `"${c}"`).join(', ');
  const placeholders = keys.map(() => '?').join(', ');
  const stmt = sqliteDb.prepare(`INSERT OR IGNORE INTO "${tableName}" (${quotedCols}) VALUES (${placeholders})`);

  let inserted = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const vals = keys.map((col) => {
      const v = row[col];
      if (v === undefined) return null;
      if (v !== null && typeof v === 'object') return JSON.stringify(v);
      return v;
    });
    inserted += stmt.run(...vals).changes;
  }
  return inserted;
}

export function decodeAndValidateSafeSyncBundle(
  bundleBase64: string,
  expectedSha256?: string
): { payload: SafeSyncBundlePayload; payloadSha256: string; compressedBytes: number } {
  if (typeof bundleBase64 !== 'string' || !bundleBase64.trim()) {
    throw new Error('ملف الحزمة فارغ أو غير صالح.');
  }
  const gzBuffer = Buffer.from(bundleBase64.trim(), 'base64');
  if (gzBuffer.length === 0 || gzBuffer.length > MAX_COMPRESSED_BUNDLE_BYTES) {
    throw new Error('حجم الحزمة المضغوطة غير مسموح به أو يتجاوز الحد الآمن (4 MB).');
  }
  const rawBuffer = gunzipWithLimit(gzBuffer, MAX_DECOMPRESSED_BUNDLE_BYTES);
  const rawJson = rawBuffer.toString('utf8');
  const payloadSha256 = crypto.createHash('sha256').update(rawJson, 'utf8').digest('hex');

  if (expectedSha256 && expectedSha256.trim().toLowerCase() !== payloadSha256.toLowerCase()) {
    throw new Error('فشل التحقق من سلامة نقل الحزمة (عدم تطابق SHA-256).');
  }

  const parsed = JSON.parse(rawJson) as SafeSyncBundlePayload;
  if (!parsed || parsed.format !== SAFE_SYNC_BUNDLE_FORMAT) {
    throw new Error('تنسيق الحزمة غير معروف أو غير متوافق.');
  }
  if (!parsed.extendedTables || typeof parsed.extendedTables !== 'object') {
    throw new Error('حقل الجداول الإضافية مفقود داخل الحزمة.');
  }

  // Reject any bundle attempting to smuggle excluded auth/secret tables
  for (const tbl of Object.keys(parsed.extendedTables)) {
    if (STRICTLY_EXCLUDED_TABLES.has(tbl) || !isAllowedExtendedTable(tbl)) {
      throw new Error(`تم رفض الحزمة: تحتوي على جدول غير مسموح باستيراده (${tbl}).`);
    }
  }

  return { payload: parsed, payloadSha256, compressedBytes: gzBuffer.length };
}

export async function importSafeBundleResumably(
  sqliteDb: Database.Database,
  options: {
    bundleBase64?: string;
    expectedSha256?: string;
    stage: 'IMPORT_BUNDLE' | 'DRAIN_OUTBOX' | 'PUSH_AND_VERIFY';
    outboxBatchSize?: number;
  },
  poolOverride?: Pool | null
): Promise<{
  ok: boolean;
  stage: string;
  imported?: {
    extendedTablesTouched: number;
    extendedRowsInserted: number;
    mindTablesTouched: number;
    mindRowsInserted: number;
    outboxRowsInserted: number;
    payloadSha256: string;
  };
  outbox?: {
    processed: number;
    failed: number;
    remainingPending: number;
    done: boolean;
  };
  snapshotOk?: boolean;
  selfTest?: PostgresInternalSelfTestReport;
  error?: string;
}> {
  const pool = poolOverride !== undefined ? poolOverride : await getPostgresPool();
  if (!pool) {
    return {
      ok: false,
      stage: options.stage,
      error: 'PostgreSQL غير متصل حالياً داخل هذه البيئة.',
    };
  }

  const mig = await checkMigration03Status(pool);
  if (!mig.applied) {
    return {
      ok: false,
      stage: options.stage,
      error: 'يجب تطبيق Migration 03 أولاً قبل الاستيراد والمزامنة.',
    };
  }

  if (options.stage === 'IMPORT_BUNDLE') {
    const { payload, payloadSha256 } = decodeAndValidateSafeSyncBundle(
      options.bundleBase64 || '',
      options.expectedSha256
    );

    const {
      extendedTablesTouched,
      extendedRowsInserted,
      mindTablesTouched,
      mindRowsInserted,
      outboxRowsInserted,
      remainingPending,
    } = await runWithSqliteAsyncWriteLock(sqliteDb, () => {
      const existingTables = new Set(
        (sqliteDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
          (r) => r.name
        )
      );

      let extTables = 0;
      let extRows = 0;
      let mTables = 0;
      let mRows = 0;
      let obRows = 0;

      const prevFk = Number(sqliteDb.pragma('foreign_keys', { simple: true }) || 0);
      if (prevFk) sqliteDb.pragma('foreign_keys = OFF');
      try {
        const tx = sqliteDb.transaction(() => {
          for (const [tbl, rows] of Object.entries(payload.extendedTables)) {
            if (!Array.isArray(rows) || rows.length === 0) continue;
            const inserted = insertRowsIgnoreIntoSqlite(sqliteDb, tbl, rows, existingTables);
            if (inserted > 0) {
              extTables += 1;
              extRows += inserted;
            }
          }
          if (payload.mindTables && typeof payload.mindTables === 'object') {
            for (const [tbl, rows] of Object.entries(payload.mindTables)) {
              if (!(MIND_TABLES_TO_BUNDLE as readonly string[]).includes(tbl) || !Array.isArray(rows)) continue;
              const inserted = insertRowsIgnoreIntoSqlite(sqliteDb, tbl, rows, existingTables);
              if (inserted > 0) {
                mTables += 1;
                mRows += inserted;
              }
            }
          }
          if (Array.isArray(payload.outboxPendingRows) && payload.outboxPendingRows.length > 0) {
            obRows = insertRowsIgnoreIntoSqlite(
              sqliteDb,
              'pg_mind_sync_outbox',
              payload.outboxPendingRows,
              existingTables
            );
          }
        });
        tx();
      } finally {
        if (prevFk) sqliteDb.pragma('foreign_keys = ON');
      }

      const pendingCount = Number(
        (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`).get() as { c: number })
          .c
      );

      return {
        extendedTablesTouched: extTables,
        extendedRowsInserted: extRows,
        mindTablesTouched: mTables,
        mindRowsInserted: mRows,
        outboxRowsInserted: obRows,
        remainingPending: pendingCount,
      };
    });

    return {
      ok: true,
      stage: options.stage,
      imported: {
        extendedTablesTouched,
        extendedRowsInserted,
        mindTablesTouched,
        mindRowsInserted,
        outboxRowsInserted,
        payloadSha256,
      },
      outbox: {
        processed: 0,
        failed: 0,
        remainingPending,
        done: remainingPending === 0,
      },
    };
  }

  if (options.stage === 'DRAIN_OUTBOX') {
    const batchSize = Math.min(100, Math.max(10, Number(options.outboxBatchSize || 50)));
    const batchRes = await processMindSyncOutbox(pool, sqliteDb, batchSize);
    const remainingPending = Number(
      (sqliteDb.prepare(`SELECT COUNT(*) AS c FROM pg_mind_sync_outbox WHERE status = 'PENDING'`).get() as { c: number })
        .c
    );
    return {
      ok: batchRes.failed === 0,
      stage: options.stage,
      outbox: {
        processed: batchRes.processed,
        failed: batchRes.failed,
        remainingPending,
        done: remainingPending === 0,
      },
    };
  }

  // PUSH_AND_VERIFY: single non-destructive push with REMOTE_RICHER_GUARD + live PG verification
  const snapshotOk = await pushInstitutionSnapshotToPostgres(sqliteDb, pool);
  const selfTest = await runPostgresInternalSelfTest(sqliteDb, pool);
  return {
    ok: snapshotOk && selfTest.overallOk,
    stage: options.stage,
    snapshotOk,
    selfTest,
  };
}
