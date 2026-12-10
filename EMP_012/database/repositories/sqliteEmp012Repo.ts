/**
 * EMP-012 – SQLite Durable Repository
 * Enforces append-only audit chain triggers, SHA-256 hash integrity,
 * dataset versioning, async job persistence, gate decisions, escalations, and reports.
 */
import crypto from 'node:crypto';
import { db } from '../../../server/db.ts';
import type {
  Emp012AuditEvent,
  QuantitativeAlertRecord,
  QuantitativeDatasetRecord,
  QuantitativeReportRecord,
  SimulationJobRecord,
  XauusdCentAccountSpec,
} from '../../types/index.ts';
import { sha256Hex } from '../../utils/math.ts';
import { buildXauusdCentSpec, previewAndValidateDataset } from '../../services/ingestion/index.ts';

let initialized = false;

export function ensureEmp012Database(): void {
  if (initialized) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp012_specs (
      spec_id TEXT PRIMARY KEY,
      broker_name TEXT NOT NULL,
      account_type TEXT NOT NULL,
      account_currency TEXT NOT NULL,
      is_verified INTEGER NOT NULL,
      validation_status TEXT NOT NULL,
      spec_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp012_datasets (
      dataset_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      instrument TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      data_scope TEXT NOT NULL,
      account_currency TEXT NOT NULL,
      initial_equity REAL NOT NULL,
      spec_id TEXT NOT NULL,
      raw_file_hash TEXT NOT NULL,
      dataset_hash TEXT NOT NULL,
      trade_count INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp012_jobs (
      job_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      job_type TEXT NOT NULL,
      status TEXT NOT NULL,
      progress_pct INTEGER NOT NULL,
      seed INTEGER NOT NULL,
      config_json TEXT NOT NULL,
      result_json TEXT,
      error_message TEXT,
      requested_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS emp012_gate_decisions (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      gate_id TEXT NOT NULL,
      approval_status TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      approved_role TEXT NOT NULL,
      decision_note TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      UNIQUE(dataset_id, gate_id)
    );

    CREATE TABLE IF NOT EXISTS emp012_escalations (
      escalation_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      target_authority TEXT NOT NULL,
      severity TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp012_alerts (
      alert_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      severity TEXT NOT NULL,
      source_engine TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      acknowledged_by TEXT
    );

    CREATE TABLE IF NOT EXISTS emp012_reports (
      report_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      report_type TEXT NOT NULL,
      title TEXT NOT NULL,
      dataset_hash TEXT NOT NULL,
      spec_hash TEXT NOT NULL,
      code_version TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp012_audit_logs (
      audit_id TEXT PRIMARY KEY,
      sequence_no INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      outcome TEXT NOT NULL,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp012_audit_no_update
    BEFORE UPDATE ON emp012_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT_LOG_UPDATE_FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp012_audit_no_delete
    BEFORE DELETE ON emp012_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT_LOG_DELETE_FORBIDDEN');
    END;
  `);

  initialized = true;
}

export function appendEmp012AuditEvent(input: {
  actorId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  outcome: Emp012AuditEvent['outcome'];
  details: Record<string, unknown>;
}): Emp012AuditEvent {
  ensureEmp012Database();
  const last = db
    .prepare('SELECT sequence_no, record_hash FROM emp012_audit_logs ORDER BY sequence_no DESC LIMIT 1')
    .get() as { sequence_no: number; record_hash: string } | undefined;

  const sequenceNo = (last?.sequence_no ?? 0) + 1;
  const prevHash = last?.record_hash ?? 'GENESIS_EMP012';
  const auditId = `AUD12_${sequenceNo}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const createdAtIso = new Date().toISOString();
  const detailsJson = JSON.stringify(input.details);

  const recordHash = sha256Hex({
    auditId,
    sequenceNo,
    actorId: input.actorId,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    outcome: input.outcome,
    detailsJson,
    prevHash,
    createdAtIso,
  });

  db.prepare(
    `INSERT INTO emp012_audit_logs
      (audit_id, sequence_no, actor_id, actor_role, action, target_type, target_id, outcome, details_json, prev_hash, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    auditId,
    sequenceNo,
    input.actorId,
    input.actorRole,
    input.action,
    input.targetType,
    input.targetId,
    input.outcome,
    detailsJson,
    prevHash,
    recordHash,
    createdAtIso
  );

  return {
    auditId,
    sequenceNo,
    actorId: input.actorId,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    outcome: input.outcome,
    detailsJson,
    prevHash,
    recordHash,
    createdAtIso,
  };
}

export function listEmp012AuditEvents(limit = 100): Emp012AuditEvent[] {
  ensureEmp012Database();
  const rows = db
    .prepare('SELECT * FROM emp012_audit_logs ORDER BY sequence_no DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    auditId: String(r.audit_id),
    sequenceNo: Number(r.sequence_no),
    actorId: String(r.actor_id),
    actorRole: String(r.actor_role),
    action: String(r.action),
    targetType: String(r.target_type),
    targetId: String(r.target_id),
    outcome: r.outcome as Emp012AuditEvent['outcome'],
    detailsJson: String(r.details_json),
    prevHash: String(r.prev_hash),
    recordHash: String(r.record_hash),
    createdAtIso: String(r.created_at),
  }));
}

export function verifyEmp012AuditChain(): { valid: boolean; totalEvents: number; brokenAtSequence: number | null } {
  ensureEmp012Database();
  const rows = db
    .prepare('SELECT * FROM emp012_audit_logs ORDER BY sequence_no ASC')
    .all() as Array<Record<string, unknown>>;
  let expectedPrev = 'GENESIS_EMP012';
  for (const r of rows) {
    if (String(r.prev_hash) !== expectedPrev) {
      return { valid: false, totalEvents: rows.length, brokenAtSequence: Number(r.sequence_no) };
    }
    const recomputed = sha256Hex({
      auditId: String(r.audit_id),
      sequenceNo: Number(r.sequence_no),
      actorId: String(r.actor_id),
      actorRole: String(r.actor_role),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: String(r.target_id),
      outcome: String(r.outcome),
      detailsJson: String(r.details_json),
      prevHash: String(r.prev_hash),
      createdAtIso: String(r.created_at),
    });
    if (recomputed !== String(r.record_hash)) {
      return { valid: false, totalEvents: rows.length, brokenAtSequence: Number(r.sequence_no) };
    }
    expectedPrev = String(r.record_hash);
  }
  return { valid: true, totalEvents: rows.length, brokenAtSequence: null };
}

export function saveEmp012Spec(spec: XauusdCentAccountSpec, createdBy: string): void {
  ensureEmp012Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp012_specs
      (spec_id, broker_name, account_type, account_currency, is_verified, validation_status, spec_hash, payload_json, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    spec.specId,
    spec.brokerName,
    spec.accountType,
    spec.accountCurrency,
    spec.isVerified ? 1 : 0,
    spec.validationStatus,
    spec.specHash,
    JSON.stringify(spec),
    createdBy,
    new Date().toISOString()
  );
}

export function listEmp012Specs(): XauusdCentAccountSpec[] {
  ensureEmp012Database();
  const rows = db.prepare('SELECT payload_json FROM emp012_specs ORDER BY created_at DESC').all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as XauusdCentAccountSpec);
}

export function getEmp012Spec(specId: string): XauusdCentAccountSpec | null {
  ensureEmp012Database();
  const row = db.prepare('SELECT payload_json FROM emp012_specs WHERE spec_id = ?').get(specId) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as XauusdCentAccountSpec) : null;
}

export function saveEmp012Dataset(dataset: QuantitativeDatasetRecord): void {
  ensureEmp012Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp012_datasets
      (dataset_id, version, name, strategy_id, instrument, timeframe, data_scope, account_currency, initial_equity, spec_id, raw_file_hash, dataset_hash, trade_count, payload_json, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    dataset.datasetId,
    dataset.version,
    dataset.name,
    dataset.strategyId,
    dataset.instrument,
    dataset.timeframe,
    dataset.dataScope,
    dataset.accountCurrency,
    dataset.initialEquity,
    dataset.specId,
    dataset.rawFileHash,
    dataset.datasetHash,
    dataset.tradeCount,
    JSON.stringify(dataset),
    dataset.createdBy,
    dataset.createdAtIso
  );
}

export function listEmp012Datasets(): Array<Omit<QuantitativeDatasetRecord, 'trades' | 'candles'>> {
  ensureEmp012Database();
  const rows = db.prepare('SELECT payload_json FROM emp012_datasets ORDER BY created_at DESC').all() as Array<{ payload_json: string }>;
  return rows.map((r) => {
    const parsed = JSON.parse(r.payload_json) as QuantitativeDatasetRecord;
    const { trades: _t, candles: _c, ...meta } = parsed;
    return meta;
  });
}

export function getEmp012Dataset(datasetId: string): QuantitativeDatasetRecord | null {
  ensureEmp012Database();
  const row = db.prepare('SELECT payload_json FROM emp012_datasets WHERE dataset_id = ?').get(datasetId) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as QuantitativeDatasetRecord) : null;
}

export function saveEmp012Job(job: SimulationJobRecord): void {
  ensureEmp012Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp012_jobs
      (job_id, dataset_id, strategy_id, job_type, status, progress_pct, seed, config_json, result_json, error_message, requested_by, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    job.jobId,
    job.datasetId,
    job.strategyId,
    job.jobType,
    job.status,
    job.progressPct,
    job.seed,
    job.configJson,
    job.resultJson,
    job.errorMessage,
    job.requestedBy,
    job.createdAtIso,
    job.updatedAtIso,
    job.completedAtIso
  );
}

export function getEmp012Job(jobId: string): SimulationJobRecord | null {
  ensureEmp012Database();
  const r = db.prepare('SELECT * FROM emp012_jobs WHERE job_id = ?').get(jobId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    jobId: String(r.job_id),
    datasetId: String(r.dataset_id),
    strategyId: String(r.strategy_id),
    jobType: r.job_type as SimulationJobRecord['jobType'],
    status: r.status as SimulationJobRecord['status'],
    progressPct: Number(r.progress_pct),
    seed: Number(r.seed),
    configJson: String(r.config_json),
    resultJson: r.result_json ? String(r.result_json) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    requestedBy: String(r.requested_by),
    createdAtIso: String(r.created_at),
    updatedAtIso: String(r.updated_at),
    completedAtIso: r.completed_at ? String(r.completed_at) : null,
  };
}

export function listEmp012Jobs(limit = 30): SimulationJobRecord[] {
  ensureEmp012Database();
  const rows = db.prepare('SELECT * FROM emp012_jobs ORDER BY created_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    jobId: String(r.job_id),
    datasetId: String(r.dataset_id),
    strategyId: String(r.strategy_id),
    jobType: r.job_type as SimulationJobRecord['jobType'],
    status: r.status as SimulationJobRecord['status'],
    progressPct: Number(r.progress_pct),
    seed: Number(r.seed),
    configJson: String(r.config_json),
    resultJson: r.result_json ? String(r.result_json) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    requestedBy: String(r.requested_by),
    createdAtIso: String(r.created_at),
    updatedAtIso: String(r.updated_at),
    completedAtIso: r.completed_at ? String(r.completed_at) : null,
  }));
}

export function saveEmp012GateDecision(input: {
  datasetId: string;
  gateId: string;
  approvalStatus: 'APPROVED' | 'REJECTED';
  approvedBy: string;
  approvedRole: string;
  decisionNote: string;
}): void {
  ensureEmp012Database();
  const id = `GD_${input.datasetId}_${input.gateId}`;
  db.prepare(
    `INSERT OR REPLACE INTO emp012_gate_decisions
      (id, dataset_id, gate_id, approval_status, approved_by, approved_role, decision_note, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.datasetId,
    input.gateId,
    input.approvalStatus,
    input.approvedBy,
    input.approvedRole,
    input.decisionNote,
    new Date().toISOString()
  );
}

export function getEmp012GateDecisionsMap(datasetId: string): Map<
  string,
  { approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED'; approvedBy: string | null; approvedRole: string | null; decisionNote: string | null; decidedAtIso: string | null }
> {
  ensureEmp012Database();
  const rows = db
    .prepare('SELECT * FROM emp012_gate_decisions WHERE dataset_id = ?')
    .all(datasetId) as Array<Record<string, unknown>>;
  const map = new Map<
    string,
    { approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED'; approvedBy: string | null; approvedRole: string | null; decisionNote: string | null; decidedAtIso: string | null }
  >();
  for (const r of rows) {
    map.set(String(r.gate_id), {
      approvalStatus: r.approval_status as 'APPROVED' | 'REJECTED',
      approvedBy: String(r.approved_by),
      approvedRole: String(r.approved_role),
      decisionNote: String(r.decision_note),
      decidedAtIso: String(r.decided_at),
    });
  }
  return map;
}

export function saveEmp012Escalation(input: {
  datasetId: string;
  targetAuthority: string;
  severity: string;
  reason: string;
  evidenceSummary: Record<string, unknown>;
  createdBy: string;
}): Record<string, unknown> {
  ensureEmp012Database();
  const escalationId = `ESC12_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp012_escalations
      (escalation_id, dataset_id, target_authority, severity, reason, evidence_json, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    escalationId,
    input.datasetId,
    input.targetAuthority,
    input.severity,
    input.reason,
    JSON.stringify(input.evidenceSummary),
    'OPEN',
    input.createdBy,
    createdAt
  );
  return {
    escalationId,
    datasetId: input.datasetId,
    targetAuthority: input.targetAuthority,
    severity: input.severity,
    reason: input.reason,
    status: 'OPEN',
    createdBy: input.createdBy,
    createdAtIso: createdAt,
  };
}

export function listEmp012Escalations(): Array<Record<string, unknown>> {
  ensureEmp012Database();
  return db.prepare('SELECT * FROM emp012_escalations ORDER BY created_at DESC LIMIT 50').all() as Array<Record<string, unknown>>;
}

export function saveEmp012Alert(alert: QuantitativeAlertRecord): void {
  ensureEmp012Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp012_alerts
      (alert_id, dataset_id, strategy_id, severity, source_engine, title, message, status, created_at, acknowledged_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    alert.alertId,
    alert.datasetId,
    alert.strategyId,
    alert.severity,
    alert.sourceEngine,
    alert.title,
    alert.message,
    alert.status,
    alert.createdAtIso,
    alert.acknowledgedBy
  );
}

export function listEmp012Alerts(): QuantitativeAlertRecord[] {
  ensureEmp012Database();
  const rows = db.prepare('SELECT * FROM emp012_alerts ORDER BY created_at DESC LIMIT 100').all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    alertId: String(r.alert_id),
    datasetId: String(r.dataset_id),
    strategyId: String(r.strategy_id),
    severity: r.severity as QuantitativeAlertRecord['severity'],
    sourceEngine: String(r.source_engine),
    title: String(r.title),
    message: String(r.message),
    status: r.status as QuantitativeAlertRecord['status'],
    createdAtIso: String(r.created_at),
    acknowledgedBy: r.acknowledged_by ? String(r.acknowledged_by) : null,
  }));
}

export function saveEmp012Report(report: QuantitativeReportRecord): void {
  ensureEmp012Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp012_reports
      (report_id, dataset_id, strategy_id, report_type, title, dataset_hash, spec_hash, code_version, report_hash, payload_json, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    report.reportId,
    report.datasetId,
    report.strategyId,
    report.reportType,
    report.title,
    report.datasetHash,
    report.specHash,
    report.codeVersion,
    report.reportHash,
    JSON.stringify(report.payload),
    report.createdBy,
    report.createdAtIso
  );
}

export function listEmp012Reports(): QuantitativeReportRecord[] {
  ensureEmp012Database();
  const rows = db.prepare('SELECT * FROM emp012_reports ORDER BY created_at DESC LIMIT 50').all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    reportId: String(r.report_id),
    datasetId: String(r.dataset_id),
    strategyId: String(r.strategy_id),
    reportType: r.report_type as QuantitativeReportRecord['reportType'],
    title: String(r.title),
    datasetHash: String(r.dataset_hash),
    specHash: String(r.spec_hash),
    codeVersion: String(r.code_version),
    reportHash: String(r.report_hash),
    payload: JSON.parse(String(r.payload_json)),
    createdBy: String(r.created_by),
    createdAtIso: String(r.created_at),
  }));
}

/**
 * Loads deterministic Backtest Verification Benchmark (strictly tagged BACKTEST,
 * verified XAUUSD Cent spec) ONLY when explicitly requested by user/test harness.
 */
export function loadDeterministicBenchmarkDataset(createdBy: string): {
  spec: XauusdCentAccountSpec;
  dataset: QuantitativeDatasetRecord;
} {
  const spec = buildXauusdCentSpec({
    specId: 'SPEC_XAUUSD_CENT_VERIFIED_V3',
    brokerName: 'Exness / Standard Cent Reference',
    accountType: 'CENT',
    accountCurrency: 'USC',
    contractSizeOz: 1,
    tickSize: 0.01,
    tickValueAccount: 1,
    pipSize: 0.1,
    pipValuePerLotAccount: 10,
    centConversionFactor: 100,
    verifiedSource: 'EXPLICIT_BROKER_CONTRACT_REGISTRY_V3',
    isVerified: true,
  });
  saveEmp012Spec(spec, createdBy);

  // 48 deterministic XAUUSD M15/H1 backtest trades with explicit ACTUAL costs & regime/session tags
  const baseTs = Date.UTC(2025, 0, 6, 8, 0, 0);
  const pattern = [
    180, -95, 240, 145, -110, -85, 310, 120, -105, 195, -90, 260,
    130, -140, -95, 285, 165, -80, 210, -115, 340, 95, -100, 175,
    -130, 225, 150, -90, -105, 295, 110, -85, 190, 240, -120, 160,
    -95, 215, 135, -110, 270, -85, 145, -100, 220, 185, -90, 250,
  ];
  const regimes = ['TREND_EXPANSION', 'LONDON_BREAKOUT', 'RANGE_MEAN_REVERT', 'NY_VOLATILITY'];
  const sessions = ['LONDON', 'NY_OVERLAP', 'NEW_YORK', 'ASIA'];
  const vols = ['NORMAL_ATR', 'HIGH_ATR', 'LOW_ATR'];

  const rawRows = pattern.map((gross, idx) => {
    const openMs = baseTs + idx * 4 * 3600_000;
    const closeMs = openMs + 45 * 60_000;
    const cost = 18;
    const net = gross - cost;
    return {
      tradeId: `BM_XAU_${String(idx + 1).padStart(3, '0')}`,
      strategyId: 'STRAT_TITAN_M15_LIQ_V3',
      symbol: 'XAUUSD',
      timeframe: idx % 4 === 0 ? 'H1' : 'M15',
      side: idx % 2 === 0 ? 'BUY' : 'SELL',
      openTime: new Date(openMs).toISOString(),
      closeTime: new Date(closeMs).toISOString(),
      signalTime: new Date(openMs - 60_000).toISOString(),
      featureAvailableTime: new Date(openMs - 120_000).toISOString(),
      openPrice: Number((2645.5 + (idx % 12) * 1.4).toFixed(2)),
      closePrice: Number((2645.5 + (idx % 12) * 1.4 + (net > 0 ? 3.2 : -1.8)).toFixed(2)),
      volumeLots: 0.1,
      grossPnl: gross,
      netPnl: net,
      commission: 6,
      spreadCost: 9,
      slippageCost: 3,
      swap: 0,
      costTag: 'ACTUAL',
      initialRiskAmount: 100,
      regimeTag: regimes[idx % regimes.length],
      sessionTag: sessions[idx % sessions.length],
      volatilityBucket: vols[idx % vols.length],
      dataScope: 'BACKTEST',
      datasetCurrency: 'USC',
    };
  });

  const rawText = JSON.stringify(rawRows);
  const preview = previewAndValidateDataset({
    rawRows,
    rawFileTextForHash: rawText,
    strategyId: 'STRAT_TITAN_M15_LIQ_V3',
    timeframe: 'M15',
    dataScope: 'BACKTEST',
    expectedCurrency: 'USC',
    initialEquity: 10_000,
  });

  const dataset: QuantitativeDatasetRecord = {
    datasetId: 'DS_EMP012_XAUUSD_CENT_BENCHMARK_V1',
    version: 1,
    name: 'XAUUSD Cent Benchmark Backtest (48 Verified Trades)',
    strategyId: 'STRAT_TITAN_M15_LIQ_V3',
    instrument: 'XAUUSD',
    timeframe: 'M15',
    dataScope: 'BACKTEST',
    accountCurrency: 'USC',
    initialEquity: 10_000,
    specId: spec.specId,
    rawFileHash: preview.validationReport.fileSha256,
    datasetHash: preview.validationReport.normalizedSha256,
    tradeCount: preview.normalizedTrades.length,
    startTimeIso: preview.normalizedTrades[0].openTimeIso,
    endTimeIso: preview.normalizedTrades[preview.normalizedTrades.length - 1].closeTimeIso,
    costQualitySummary: {
      actualCount: preview.normalizedTrades.length,
      estimatedCount: 0,
      assumedCount: 0,
      missingCount: 0,
    },
    validationReport: preview.validationReport,
    trades: preview.normalizedTrades,
    createdBy,
    createdAtIso: new Date().toISOString(),
  };

  saveEmp012Dataset(dataset);
  return { spec, dataset };
}
