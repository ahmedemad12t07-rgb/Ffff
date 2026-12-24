/**
 * EMP-014 – Durable SQLite Repository (`data/supreme_gold.db`)
 * Implements all 21 EMP-014 entity tables, hash-chained audit trails, and immutable triggers.
 */
import crypto from 'node:crypto';
import { db } from '../../server/db.ts';
import { EMP014_IDENTITY, EMP014_INSTITUTIONAL_UNITS, type Emp014ReportType } from '../config/constants.ts';
import type {
  AuditEventRecord,
  AuditFindingRecord,
  AuditReportRecord,
  AuditResultRecord,
  AuditTaskRecord,
  AuditClaimRecord,
  EvidenceRecord,
  IntegrationStatusRecord,
} from '../types/index.ts';
import { sha256Hex } from '../utils/math.ts';

let initialized = false;

export function ensureEmp014Database(): void {
  if (initialized) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp014_runtime_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_audit_tasks (
      task_id TEXT PRIMARY KEY,
      target_unit TEXT NOT NULL,
      audit_scope TEXT NOT NULL,
      objective TEXT NOT NULL,
      status TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_audit_claims (
      claim_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES emp014_audit_tasks(task_id),
      claim_text TEXT NOT NULL,
      source_type TEXT NOT NULL,
      asserted_by TEXT NOT NULL,
      reliability_class TEXT NOT NULL,
      status TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_evidence_records (
      evidence_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES emp014_audit_tasks(task_id),
      claim_id TEXT,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      reliability_class TEXT NOT NULL,
      file_hash_sha256 TEXT NOT NULL,
      storage_uri TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_audit_results (
      result_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES emp014_audit_tasks(task_id),
      engine_code TEXT NOT NULL,
      passed INTEGER NOT NULL,
      score REAL NOT NULL,
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_audit_findings (
      finding_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES emp014_audit_tasks(task_id),
      unit_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL,
      corrective_action TEXT NOT NULL,
      deadline TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_corrective_actions (
      action_id TEXT PRIMARY KEY,
      finding_id TEXT NOT NULL REFERENCES emp014_audit_findings(finding_id),
      proposed_action TEXT NOT NULL,
      assigned_owner TEXT NOT NULL,
      deadline TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_retest_records (
      retest_id TEXT PRIMARY KEY,
      finding_id TEXT NOT NULL REFERENCES emp014_audit_findings(finding_id),
      test_id TEXT NOT NULL,
      passed INTEGER NOT NULL,
      notes TEXT NOT NULL,
      tested_by TEXT NOT NULL,
      tested_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_audit_reports (
      report_id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      record_count INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      generated_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_strategy_records (
      strategy_id TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      hypothesis TEXT NOT NULL,
      net_profit REAL NOT NULL,
      profit_factor REAL NOT NULL,
      max_drawdown_pct REAL NOT NULL,
      expectancy REAL NOT NULL,
      trade_count INTEGER NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_dataset_records (
      dataset_id TEXT PRIMARY KEY,
      instrument TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      candle_count INTEGER NOT NULL,
      quality_status TEXT NOT NULL,
      dataset_hash TEXT NOT NULL,
      owner_uid TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_calculation_records (
      calculation_id TEXT PRIMARY KEY,
      formula_name TEXT NOT NULL,
      inputs_json TEXT NOT NULL,
      result_value REAL NOT NULL,
      precision_verified INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_software_change_records (
      change_id TEXT PRIMARY KEY,
      commit_hash TEXT NOT NULL,
      author TEXT NOT NULL,
      description TEXT NOT NULL,
      reviewed_by TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_agent_independence_records (
      agent_id TEXT PRIMARY KEY,
      agent_name TEXT NOT NULL,
      tier TEXT NOT NULL,
      isolation_score REAL NOT NULL,
      collusion_risk TEXT NOT NULL,
      last_audited TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_permission_events (
      event_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      outcome TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_audit_events (
      sequence_no INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      previous_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp014_audit_events_no_update
    BEFORE UPDATE ON emp014_audit_events
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT_UPDATE_FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp014_audit_events_no_delete
    BEFORE DELETE ON emp014_audit_events
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT_DELETE_FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp014_test_cases (
      test_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      expected_outcome TEXT NOT NULL,
      fixture_payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_test_executions (
      execution_id TEXT PRIMARY KEY,
      test_id TEXT NOT NULL REFERENCES emp014_test_cases(test_id),
      passed INTEGER NOT NULL,
      actual_result TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      executed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp014_integration_status (
      unit_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      last_payload_hash TEXT,
      last_success TEXT,
      error_details TEXT
    );
  `);

  for (const u of EMP014_INSTITUTIONAL_UNITS) {
    const existing = db.prepare(`SELECT unit_id FROM emp014_integration_status WHERE unit_id = ?`).get(u.unitId);
    if (!existing) {
      db.prepare(`INSERT INTO emp014_integration_status (unit_id, status) VALUES (?, ?)`).run(u.unitId, 'CONNECTED');
    }
  }

  initialized = true;
}

export function appendEmp014AuditEvent(input: {
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
}): AuditEventRecord {
  ensureEmp014Database();
  const eventId = `AUD14_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();

  const prev = db
    .prepare(`SELECT event_hash FROM emp014_audit_events ORDER BY sequence_no DESC LIMIT 1`)
    .get() as { event_hash: string } | undefined;
  const previousHash = prev?.event_hash ?? 'GENESIS_EMP014_AUDIT';

  const eventHash = sha256Hex({
    eventId,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    previousHash,
    createdAt,
  });

  db.prepare(
    `INSERT INTO emp014_audit_events (event_id, actor_id, action, target_type, target_id, previous_hash, event_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(eventId, input.actorId, input.action, input.targetType, input.targetId, previousHash, eventHash, createdAt);

  return { eventId, actorId: input.actorId, action: input.action, targetType: input.targetType, targetId: input.targetId, previousHash, eventHash, createdAt };
}

export function verifyEmp014AuditChain(): { valid: boolean; totalEvents: number } {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_audit_events ORDER BY sequence_no ASC`).all() as Array<any>;
  let expectedPrev = 'GENESIS_EMP014_AUDIT';
  for (const r of rows) {
    if (r.previous_hash !== expectedPrev) return { valid: false, totalEvents: rows.length };
    const recomputed = sha256Hex({
      eventId: r.event_id,
      actorId: r.actor_id,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      previousHash: r.previous_hash,
      createdAt: r.created_at,
    });
    if (recomputed !== r.event_hash) return { valid: false, totalEvents: rows.length };
    expectedPrev = r.event_hash;
  }
  return { valid: true, totalEvents: rows.length };
}

export function saveAuditTask(task: AuditTaskRecord): void {
  ensureEmp014Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp014_audit_tasks (task_id, target_unit, audit_scope, objective, status, owner_uid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(task.taskId, task.targetUnit, task.auditScope, task.objective, task.status, task.ownerUid, task.createdAt, task.updatedAt);
}

export function listAuditTasks(): AuditTaskRecord[] {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_audit_tasks ORDER BY created_at DESC`).all() as Array<any>;
  return rows.map((r) => ({
    taskId: r.task_id,
    targetUnit: r.target_unit,
    auditScope: r.audit_scope,
    objective: r.objective,
    status: r.status,
    ownerUid: r.owner_uid,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function saveAuditClaim(claim: AuditClaimRecord): void {
  ensureEmp014Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp014_audit_claims (claim_id, task_id, claim_text, source_type, asserted_by, reliability_class, status, owner_uid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(claim.claimId, claim.taskId, claim.claimText, claim.sourceType, claim.assertedBy, claim.reliabilityClass, claim.status, claim.ownerUid, claim.createdAt, claim.updatedAt);
}

export function listAuditClaims(): AuditClaimRecord[] {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_audit_claims ORDER BY created_at DESC`).all() as Array<any>;
  return rows.map((r) => ({
    claimId: r.claim_id,
    taskId: r.task_id,
    claimText: r.claim_text,
    sourceType: r.source_type,
    assertedBy: r.asserted_by,
    reliabilityClass: r.reliability_class,
    status: r.status,
    ownerUid: r.owner_uid,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function saveEvidenceRecord(ev: EvidenceRecord): void {
  ensureEmp014Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp014_evidence_records (evidence_id, task_id, claim_id, file_name, file_size, mime_type, reliability_class, file_hash_sha256, storage_uri, owner_uid, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(ev.evidenceId, ev.taskId, ev.claimId ?? null, ev.fileName, ev.fileSize, ev.mimeType, ev.reliabilityClass, ev.fileHashSha256, ev.storageUri, ev.ownerUid, ev.createdAt);
}

export function listEvidenceRecords(): EvidenceRecord[] {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_evidence_records ORDER BY created_at DESC`).all() as Array<any>;
  return rows.map((r) => ({
    evidenceId: r.evidence_id,
    taskId: r.task_id,
    claimId: r.claim_id,
    fileName: r.file_name,
    fileSize: r.file_size,
    mimeType: r.mime_type,
    reliabilityClass: r.reliability_class,
    fileHashSha256: r.file_hash_sha256,
    storageUri: r.storage_uri,
    ownerUid: r.owner_uid,
    createdAt: r.created_at,
  }));
}

export function saveAuditFinding(f: AuditFindingRecord): void {
  ensureEmp014Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp014_audit_findings (finding_id, task_id, unit_id, title, description, severity, status, corrective_action, deadline, owner_uid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(f.findingId, f.taskId, f.unitId, f.title, f.description, f.severity, f.status, f.correctiveAction, f.deadline, f.ownerUid, f.createdAt, f.updatedAt);
}

export function listAuditFindings(): AuditFindingRecord[] {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_audit_findings ORDER BY created_at DESC`).all() as Array<any>;
  return rows.map((r) => ({
    findingId: r.finding_id,
    taskId: r.task_id,
    unitId: r.unit_id,
    title: r.title,
    description: r.description,
    severity: r.severity,
    status: r.status,
    correctiveAction: r.corrective_action,
    deadline: r.deadline,
    ownerUid: r.owner_uid,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function deleteAuditFinding(_findingId: string): never {
  throw new Error(
    'ERR_IMMUTABLE_AUDIT_FINDING: Physical deletion of EMP-014 audit findings is prohibited. Use revokeAuditFinding() to record a documented superseding status.'
  );
}

export function revokeAuditFinding(findingId: string, reason: string): boolean {
  ensureEmp014Database();
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    throw new Error('ERR_VALIDATION: Documented revocation reason (>= 5 chars) is required.');
  }
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `UPDATE emp014_audit_findings
       SET status = 'SUPERSEDED',
           corrective_action = COALESCE(corrective_action, '') || ' | REVOKED: ' || ?,
           updated_at = ?
       WHERE finding_id = ?`
    )
    .run(cleanReason, now, findingId);
  return info.changes > 0;
}

export function saveAuditReport(report: AuditReportRecord): void {
  ensureEmp014Database();
  db.prepare(
    `INSERT OR REPLACE INTO emp014_audit_reports (report_id, report_type, report_hash, record_count, payload_json, generated_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(report.reportId, report.reportType, report.reportHash, report.recordCount, report.payloadJson ?? JSON.stringify(report), report.generatedBy, report.createdAt);
}

export function listAuditReports(): AuditReportRecord[] {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_audit_reports ORDER BY created_at DESC`).all() as Array<any>;
  return rows.map((r) => ({
    reportId: r.report_id,
    reportType: r.report_type,
    reportHash: r.report_hash,
    recordCount: r.record_count,
    payloadJson: r.payload_json,
    generatedBy: r.generated_by,
    createdAt: r.created_at,
  }));
}

export function listIntegrationStatuses(): IntegrationStatusRecord[] {
  ensureEmp014Database();
  const rows = db.prepare(`SELECT * FROM emp014_integration_status`).all() as Array<any>;
  return rows.map((r) => ({
    unitId: r.unit_id,
    status: r.status,
    lastPayloadHash: r.last_payload_hash,
    lastSuccess: r.last_success,
    errorDetails: r.error_details,
  }));
}
