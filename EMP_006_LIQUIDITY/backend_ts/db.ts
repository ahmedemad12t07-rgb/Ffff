import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from '../../server/db.ts';
import type {
  Emp006AlgorithmParams,
  Emp006ModelVersionRecord,
  Emp006Role,
} from './types.ts';

const STORAGE_ROOT = path.resolve(process.cwd(), 'EMP_006_LIQUIDITY', 'storage');
const CONFIG_ALGO_PATH = path.resolve(
  process.cwd(),
  'EMP_006_LIQUIDITY',
  'config',
  'algorithms',
  'emp006_liquidity_v3.json'
);

let initialized = false;

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function resolveEmp006StoragePath(subDir: 'datasets' | 'artifacts' | 'exports' | 'manifests', fileName: string): string {
  const safeBase = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!safeBase || safeBase.startsWith('.')) {
    throw new Error('ERR_INVALID_STORAGE_FILENAME');
  }
  const targetDir = path.resolve(STORAGE_ROOT, subDir);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const resolved = path.resolve(targetDir, safeBase);
  if (!resolved.startsWith(targetDir + path.sep) && resolved !== targetDir) {
    throw new Error('ERR_PATH_TRAVERSAL_BLOCKED');
  }
  return resolved;
}

export function loadDefaultAlgorithmParams(): Emp006AlgorithmParams {
  if (fs.existsSync(CONFIG_ALGO_PATH)) {
    return JSON.parse(fs.readFileSync(CONFIG_ALGO_PATH, 'utf8')) as Emp006AlgorithmParams;
  }
  return {
    versionId: 'EMP6-ALG-V3.0.0',
    instrument: 'XAUUSD',
    tickSize: 0.01,
    pipSize: 0.1,
    pointDecimals: 2,
    atrPeriod: 14,
    swing: { leftWindowBars: 3, rightWindowBars: 3, causalDelayStrict: true },
    equalLevels: { alphaAtr: 0.15, epsilonCapPrice: 1.25, minTouches: 2, clusterWindowBars: 48 },
    zones: { mergeMultiplierAtr: 0.2, preserveOriginReferenceIds: true },
    events: {
      minSweepDepthAtr: 0.03,
      sweepMaxCloseBeyondLevelAtr: 0.05,
      breakoutMinCloseBeyondLevelAtr: 0.12,
      breakoutContinuationBars: 2,
      failedBreakoutMaxBars: 3,
      reclaimBars: 2,
      levelExpiryBarsM15: 96,
      levelExpiryBarsH1: 48,
      levelExpiryBarsH4: 24,
      maxTestsBeforeExhaustion: 4,
      invalidateOnFullBodyCloseBeyondAtr: 0.35,
    },
    behavior: {
      displacementRangeAtrThreshold: 1.5,
      displacementBodyRatioThreshold: 0.65,
      followThroughObservationBars: 8,
      mfeMaeHorizonBars: 12,
      fvgMinGapAtr: 0.15,
    },
    microstructure: {
      spreadAnomalyZThreshold: 2.5,
      maxQuoteDesyncSeconds: 5,
      tickVolumeIsNonExchangeDisclaimer: true,
      comexSpotSeparated: true,
    },
    validation: {
      bootstrapIterations: 250,
      blockSizeBars: 6,
      confidenceLevel: 0.95,
      multipleTestingAlpha: 0.05,
      driftPsiThreshold: 0.25,
      minEffectiveSampleSize: 10,
    },
  };
}

export function ensureEmp006Database(): void {
  if (initialized) return;

  for (const sub of ['datasets', 'artifacts', 'exports', 'manifests'] as const) {
    const dir = path.resolve(STORAGE_ROOT, sub);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp006_roles (
      user_id TEXT PRIMARY KEY,
      emp006_role TEXT NOT NULL,
      assigned_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_datasets (
      dataset_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      instrument TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      source_type TEXT NOT NULL,
      is_synthetic_demo INTEGER NOT NULL,
      candle_count INTEGER NOT NULL,
      start_iso TEXT NOT NULL,
      end_iso TEXT NOT NULL,
      quality_status TEXT NOT NULL,
      dataset_hash TEXT NOT NULL,
      storage_mode TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      gcs_target_uri TEXT NOT NULL,
      issues_json TEXT NOT NULL,
      stats_json TEXT NOT NULL,
      candles_json TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_levels (
      level_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      level_type TEXT NOT NULL,
      price REAL NOT NULL,
      availability_time_iso TEXT NOT NULL,
      model_version TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_events (
      event_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      event_category TEXT NOT NULL,
      state TEXT NOT NULL,
      normalized_depth REAL NOT NULL,
      model_version TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_event_transitions (
      transition_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      bar_index INTEGER NOT NULL,
      timestamp_iso TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_uid TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_validation_runs (
      run_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      mode TEXT NOT NULL,
      model_version TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_backtest_runs (
      backtest_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      mode TEXT NOT NULL,
      model_version TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_model_versions (
      version_id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      approval_status TEXT NOT NULL,
      created_by_uid TEXT NOT NULL,
      reviewed_by_uid TEXT,
      review_notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_reports (
      report_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      validation_run_id TEXT NOT NULL,
      model_version TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_contracts (
      packet_id TEXT PRIMARY KEY,
      target_employee TEXT NOT NULL,
      contract_type TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      model_version TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by_uid TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_audit_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT NOT NULL UNIQUE,
      actor_uid TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_id TEXT,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp006_failure_log (
      failure_id TEXT PRIMARY KEY,
      component TEXT NOT NULL,
      severity TEXT NOT NULL,
      error_code TEXT NOT NULL,
      message TEXT NOT NULL,
      recovery_action TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp006_transitions_no_update
    BEFORE UPDATE ON emp006_event_transitions
    BEGIN SELECT RAISE(ABORT, 'EMP006_IMMUTABLE_TRANSITION_LOG'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp006_transitions_no_delete
    BEFORE DELETE ON emp006_event_transitions
    BEGIN SELECT RAISE(ABORT, 'EMP006_IMMUTABLE_TRANSITION_LOG'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp006_audit_no_update
    BEFORE UPDATE ON emp006_audit_logs
    BEGIN SELECT RAISE(ABORT, 'EMP006_IMMUTABLE_AUDIT_LOG'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp006_audit_no_delete
    BEFORE DELETE ON emp006_audit_logs
    BEGIN SELECT RAISE(ABORT, 'EMP006_IMMUTABLE_AUDIT_LOG'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp006_reports_no_update
    BEFORE UPDATE ON emp006_reports
    BEGIN SELECT RAISE(ABORT, 'EMP006_IMMUTABLE_REPORTS'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp006_reports_no_delete
    BEFORE DELETE ON emp006_reports
    BEGIN SELECT RAISE(ABORT, 'EMP006_IMMUTABLE_REPORTS'); END;
  `);

  // Seed default approved model version EMP6-ALG-V3.0.0 if absent
  const existingVer = db
    .prepare(`SELECT version_id FROM emp006_model_versions WHERE version_id = ?`)
    .get('EMP6-ALG-V3.0.0') as { version_id: string } | undefined;

  if (!existingVer) {
    const defaultCfg = loadDefaultAlgorithmParams();
    const cfgJson = JSON.stringify(defaultCfg);
    const cfgHash = sha256Hex(cfgJson);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO emp006_model_versions (version_id, config_json, config_hash, change_reason, approval_status, created_by_uid, reviewed_by_uid, review_notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'APPROVED', 'SYSTEM_ARCHITECT', 'MGR-004_INITIAL', 'Initial baseline release v3.0.0', ?, ?)`
    ).run(defaultCfg.versionId, cfgJson, cfgHash, 'Initial approved EMP-006 v3.0.0 specification', now, now);
  }

  // Ensure EMP-006 agent row exists/active in institutional registry without breaking other agents
  try {
    const now = new Date().toISOString();
    const existingAgent = db.prepare(`SELECT id FROM agents WHERE id = 'EMP-006'`).get();
    if (existingAgent) {
      db.prepare(
        `UPDATE agents SET role_title = ?, status = COALESCE(NULLIF(status, ''), 'ACTIVE'), last_updated = ? WHERE id = 'EMP-006'`
      ).run('TITAN LIQUIDITY SUPREME – XAUUSD Liquidity & Behavior Analyst', now);
    }
  } catch {
    // Ignore if agents table is not present in isolated test run
  }

  initialized = true;
}

export function resolveEmp006Role(userId: string, institutionalRole: string): Emp006Role {
  ensureEmp006Database();
  const explicit = db
    .prepare(`SELECT emp006_role FROM emp006_roles WHERE user_id = ?`)
    .get(userId) as { emp006_role: Emp006Role } | undefined;
  if (explicit) return explicit.emp006_role;

  const norm = institutionalRole.toUpperCase();
  if (norm === 'SUPER ADMIN' || norm === 'CEO' || norm === 'INSTITUTION_ADMIN') {
    return 'INSTITUTION_ADMIN';
  }
  if (norm === 'AUDITOR' || norm === 'MGR-004') {
    return 'AUDITOR';
  }
  if (norm === 'EMPLOYEE_006' || norm === 'EMP-006' || norm === 'QUANT' || norm === 'MGR-002' || norm === 'MGR-001') {
    return 'EMPLOYEE_006';
  }
  return 'READ_ONLY_REVIEWER';
}

export function appendEmp006AuditLog(
  actorUid: string,
  actorRole: string,
  action: string,
  targetId: string | null,
  details: Record<string, unknown>
): string {
  ensureEmp006Database();
  const last = db.prepare(`SELECT record_hash FROM emp006_audit_logs ORDER BY seq DESC LIMIT 1`).get() as
    | { record_hash: string }
    | undefined;
  const prevHash = last?.record_hash ?? 'GENESIS_EMP006_TITAN_LIQUIDITY_V3';
  const createdAt = new Date().toISOString();
  const detailsJson = JSON.stringify(details);
  const recordHash = sha256Hex(`${prevHash}|${actorUid}|${actorRole}|${action}|${targetId ?? ''}|${detailsJson}|${createdAt}`);
  const auditId = `E6AUD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  db.prepare(
    `INSERT INTO emp006_audit_logs (audit_id, actor_uid, actor_role, action, target_id, details_json, prev_hash, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorUid, actorRole, action, targetId, detailsJson, prevHash, recordHash, createdAt);
  return auditId;
}

export function recordEmp006Failure(
  component: string,
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
  errorCode: string,
  message: string,
  recoveryAction: string
): string {
  ensureEmp006Database();
  const failureId = `E6FAIL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp006_failure_log (failure_id, component, severity, error_code, message, recovery_action, resolved, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(failureId, component, severity, errorCode, message, recoveryAction, createdAt);
  return failureId;
}

export function getActiveAlgorithmParams(requestedVersionId?: string): Emp006AlgorithmParams {
  ensureEmp006Database();
  if (requestedVersionId) {
    const row = db
      .prepare(`SELECT config_json FROM emp006_model_versions WHERE version_id = ?`)
      .get(requestedVersionId) as { config_json: string } | undefined;
    if (row) return JSON.parse(row.config_json) as Emp006AlgorithmParams;
  }
  const latestApproved = db
    .prepare(
      `SELECT config_json FROM emp006_model_versions
       WHERE approval_status = 'APPROVED'
       ORDER BY created_at DESC LIMIT 1`
    )
    .get() as { config_json: string } | undefined;
  if (latestApproved) return JSON.parse(latestApproved.config_json) as Emp006AlgorithmParams;
  return loadDefaultAlgorithmParams();
}

export function listEmp006ModelVersions(): Emp006ModelVersionRecord[] {
  ensureEmp006Database();
  const rows = db
    .prepare(`SELECT * FROM emp006_model_versions ORDER BY created_at DESC`)
    .all() as Array<{
    version_id: string;
    config_json: string;
    config_hash: string;
    change_reason: string;
    approval_status: 'PENDING_AUDIT' | 'APPROVED' | 'REJECTED';
    created_by_uid: string;
    reviewed_by_uid: string | null;
    review_notes: string | null;
    created_at: string;
    updated_at: string;
  }>;
  return rows.map((r) => ({
    versionId: r.version_id,
    configJson: r.config_json,
    configHash: r.config_hash,
    changeReason: r.change_reason,
    approvalStatus: r.approval_status,
    createdByUid: r.created_by_uid,
    reviewedByUid: r.reviewed_by_uid,
    reviewNotes: r.review_notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}
