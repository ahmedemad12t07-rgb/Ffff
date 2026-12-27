import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';
import { InterMindBusError, isValidInstitutionalUnit, normalizeUnitId, sendInterMindMessage } from '../engines/interMindBus.ts';
import { assessCloseQuality, computeCandleMeasurements } from './candleGeometryModule.ts';
import { getSeriesCandlesFromDb, inspectAndSyncMarketSources } from './dataIngestionModule.ts';
import { buildEvidenceWithDependencyControl, detectFalseSignalsAndContradictions } from './falseSignalAndEvidenceModule.ts';
import { detectAndTrackPatternLifecycle, persistPatternEventsAndRevisions } from './patternEngineModule.ts';
import { ensurePatternDefinitionsSeeded, getActivePatternConfiguration, listPatternDefinitions } from './patternRegistryModule.ts';
import { evaluateBreakoutAndRetest, evaluatePriceActionBehaviors, synchronizeMultiTimeframeContext } from './priceActionAndBreakoutModule.ts';
import { evaluateProbabilityCalibration } from './quantResearchAndCalibrationModule.ts';
import { evaluateSequenceStateHistory } from './sequenceStateModule.ts';
import type {
  AuditRecord,
  Emp002FullReport,
  Emp002OriginTag,
  Emp002Timeframe,
  IntegrationMessage,
  MonitoringEvent,
  ReferenceLevelInput,
} from './types.ts';

/**
 * Module 23: Strict Mandate Guard — EMP-002 NEVER has trading execution authority
 */
export function forbidEmp002TradeExecution(actorId: string, actorRole: string, attemptedPayload: unknown): never {
  appendEmp002AuditRecord(actorId, actorRole, 'BLOCKED_EXECUTION_ATTEMPT', 'execution_guard', 'EMP-002', {
    attemptedPayload,
    reason: 'EMP-002 is strictly analytical read-only.',
  });
  throw new Error('READ_ONLY_NO_EXECUTION_ALLOWED: يُحظر نهائياً إنشاء أو تنفيذ أوامر بيع أو شراء عبر EMP-002.');
}

/**
 * Module 25 (Audit): SHA-256 Chained Immutable Audit Trail
 */
export function appendEmp002AuditRecord(
  actorId: string,
  actorRole: string,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown>
): AuditRecord {
  const now = new Date().toISOString();
  const last = db.prepare(`SELECT record_hash FROM emp002_audit_records ORDER BY rowid DESC LIMIT 1`).get() as
    | { record_hash: string }
    | undefined;
  const prevHash = last?.record_hash ?? 'GENESIS_EMP002_FCV2';
  const detailsJson = JSON.stringify(details);
  const recordHash = crypto
    .createHash('sha256')
    .update(`${prevHash}|${actorId}|${actorRole}|${action}|${entityType}|${entityId}|${detailsJson}|${now}`)
    .digest('hex');
  const auditId = `E2AUD-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  db.prepare(
    `INSERT INTO emp002_audit_records (
      audit_id, actor_id, actor_role, action, entity_type, entity_id, details_json, record_hash, prev_hash, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AUD-2.0.0', ?)`
  ).run(auditId, actorId, actorRole, action, entityType, entityId, detailsJson, recordHash, prevHash, now);

  appendAuditLog(actorId, actorRole, action, entityType, entityId, details);

  return {
    audit_id: auditId,
    actor_id: actorId,
    actor_role: actorRole,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details_json: detailsJson,
    record_hash: recordHash,
    prev_hash: prevHash,
    version: 'AUD-2.0.0',
    created_at: now,
  };
}

export function verifyEmp002AuditChain(): { valid: boolean; count: number; brokenAtId: string | null } {
  const rows = db.prepare(`SELECT * FROM emp002_audit_records ORDER BY rowid ASC`).all() as Array<Record<string, unknown>>;
  let expectedPrev = 'GENESIS_EMP002_FCV2';
  for (const r of rows) {
    if (String(r.prev_hash) !== expectedPrev) {
      return { valid: false, count: rows.length, brokenAtId: String(r.audit_id) };
    }
    const recomputed = crypto
      .createHash('sha256')
      .update(
        `${String(r.prev_hash)}|${String(r.actor_id)}|${String(r.actor_role)}|${String(r.action)}|${String(r.entity_type)}|${String(r.entity_id)}|${String(r.details_json)}|${String(r.created_at)}`
      )
      .digest('hex');
    if (String(r.record_hash) !== recomputed) {
      return { valid: false, count: rows.length, brokenAtId: String(r.audit_id) };
    }
    expectedPrev = String(r.record_hash);
  }
  return { valid: true, count: rows.length, brokenAtId: null };
}

/**
 * Module 25 (Backup & Recovery): Create SHA-256 Checksum Backup & Verify Integrity
 */
export function createAndVerifyEmp002Backup(actorId = 'SYSTEM', actorRole = 'SYSTEM'): {
  backup_id: string;
  checksum_sha256: string;
  verified: boolean;
  counts: Record<string, number>;
  created_at: string;
} {
  const now = new Date().toISOString();
  const snapshot = {
    series: db.prepare(`SELECT * FROM emp002_series`).all(),
    configs: db.prepare(`SELECT * FROM emp002_pattern_configs`).all(),
    events: db.prepare(`SELECT event_id, series_id, pattern_id, lifecycle_state FROM emp002_pattern_events`).all(),
    reports: db.prepare(`SELECT analysis_id, reproducibility_hash FROM emp002_reports`).all(),
    auditCount: (db.prepare(`SELECT COUNT(*) as c FROM emp002_audit_records`).get() as { c: number }).c,
  };
  const snapshotJson = JSON.stringify(snapshot);
  const checksum = crypto.createHash('sha256').update(snapshotJson).digest('hex');
  const backupId = `E2BKP-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  db.prepare(
    `INSERT INTO emp002_backups (backup_id, checksum_sha256, snapshot_json, verified, created_by, created_at)
     VALUES (?, ?, ?, 1, ?, ?)`
  ).run(backupId, checksum, snapshotJson, actorId, now);

  // Verify round-trip read + SHA-256 re-verification
  const stored = db.prepare(`SELECT checksum_sha256, snapshot_json FROM emp002_backups WHERE backup_id = ?`).get(backupId) as
    | { checksum_sha256: string; snapshot_json: string }
    | undefined;
  const recomputed = stored ? crypto.createHash('sha256').update(stored.snapshot_json).digest('hex') : '';
  const verified = Boolean(stored && stored.checksum_sha256 === recomputed);

  appendEmp002AuditRecord(actorId, actorRole, 'EMP002_BACKUP_VERIFY', 'emp002_backups', backupId, {
    verified,
    checksum,
  });

  return {
    backup_id: backupId,
    checksum_sha256: checksum,
    verified,
    counts: {
      series: snapshot.series.length,
      configs: snapshot.configs.length,
      events: snapshot.events.length,
      reports: snapshot.reports.length,
      auditRecords: snapshot.auditCount,
    },
    created_at: now,
  };
}

/**
 * Module 21: Monitoring & Drift Detection
 */
export function evaluateMonitoringAndDrift(params: {
  seriesId: string;
  baselineAtr: number;
  observedAtr: number | null;
  falseSignalCount: number;
  qualityBlocked: boolean;
}): MonitoringEvent {
  const now = new Date().toISOString();
  const mId = `E2MON-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  let eventType: MonitoringEvent['event_type'] = 'BASELINE_OK';
  let severity: MonitoringEvent['severity'] = 'INFO';
  let driftDetected = false;
  let details = 'المقاييس ضمن النطاق المرجعي الطبيعي.';

  if (params.qualityBlocked) {
    eventType = 'DATA_QUALITY_DEGRADATION';
    severity = 'CRITICAL';
    driftDetected = true;
    details = `تدهور جودة بيانات السلسلة ${params.seriesId}؛ تم حجب التحليل المؤكد.`;
  } else if (
    params.observedAtr !== null &&
    params.baselineAtr > 0 &&
    (params.observedAtr / params.baselineAtr >= 1.8 || params.observedAtr / params.baselineAtr <= 0.45)
  ) {
    eventType = 'DRIFT_ALERT';
    severity = 'WARNING';
    driftDetected = true;
    details = `رصد انحراف تقلب ATR: المرجعي=${params.baselineAtr.toFixed(2)} مقابل المرصود=${params.observedAtr.toFixed(2)}.`;
  } else if (params.falseSignalCount >= 4) {
    eventType = 'FAILURE_SPIKE';
    severity = 'WARNING';
    driftDetected = true;
    details = `ارتفاع عدد مؤشرات الخطر/الإشارات الكاذبة (${params.falseSignalCount}) في السلسلة ${params.seriesId}.`;
  }

  const evt: MonitoringEvent = {
    monitoring_id: mId,
    event_type: eventType,
    severity,
    metric_name: 'ATR_AND_FALSE_SIGNAL_MONITOR',
    baseline_value: params.baselineAtr,
    observed_value: params.observedAtr,
    drift_detected: driftDetected,
    details,
    version: 'MON-2.0.0',
    created_at: now,
  };

  // Deduplicate identical alert type for same details within 15 minutes
  const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const recentDup = db
    .prepare(
      `SELECT * FROM emp002_monitoring_events
       WHERE event_type = ? AND details = ? AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(evt.event_type, evt.details, cutoffIso) as Record<string, unknown> | undefined;
  if (recentDup) {
    return {
      monitoring_id: String(recentDup.monitoring_id),
      event_type: String(recentDup.event_type) as MonitoringEvent['event_type'],
      severity: String(recentDup.severity) as MonitoringEvent['severity'],
      metric_name: String(recentDup.metric_name),
      baseline_value: Number(recentDup.baseline_value),
      observed_value: recentDup.observed_value === null ? null : Number(recentDup.observed_value),
      drift_detected: Number(recentDup.drift_detected) === 1,
      details: String(recentDup.details),
      version: String(recentDup.version),
      created_at: String(recentDup.created_at),
    };
  }

  db.prepare(
    `INSERT INTO emp002_monitoring_events (
      monitoring_id, event_type, severity, metric_name, baseline_value, observed_value, drift_detected, details, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    evt.monitoring_id,
    evt.event_type,
    evt.severity,
    evt.metric_name,
    evt.baseline_value,
    evt.observed_value,
    evt.drift_detected ? 1 : 0,
    evt.details,
    evt.version,
    evt.created_at
  );

  return evt;
}

/**
 * Module 22: Idempotent Institutional Integration Messaging
 */
export function sendEmp002IntegrationMessage(
  params: {
    targetUnit: IntegrationMessage['target_unit'];
    direction: IntegrationMessage['direction'];
    payload: Record<string, unknown>;
    idempotencyKey: string;
  },
  actorId = 'EMP-002',
  actorRole = 'ANALYST'
): { message: IntegrationMessage; deduplicated: boolean } {
  const cleanIdemKey = String(params.idempotencyKey ?? '').trim();
  const targetUnit = normalizeUnitId(params.targetUnit) as IntegrationMessage['target_unit'];
  if (!cleanIdemKey) {
    throw new InterMindBusError('ERR_MISSING_IDEMPOTENCY_KEY', 'مفتاح منع التكرار (idempotencyKey) مطلوب.', 400);
  }
  if (!isValidInstitutionalUnit(targetUnit)) {
    throw new InterMindBusError('ERR_UNKNOWN_RECEIVER', `الوحدة المستهدفة (${targetUnit}) غير مسجلة في agents.`, 400);
  }

  const existing = db
    .prepare(`SELECT * FROM emp002_integration_messages WHERE idempotency_key = ?`)
    .get(cleanIdemKey) as IntegrationMessage | undefined;
  if (existing) {
    return { message: existing, deduplicated: true };
  }

  const now = new Date().toISOString();
  const msg: IntegrationMessage = {
    message_id: `E2MSG-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    target_unit: targetUnit,
    direction: params.direction,
    contract_version: 'EMP002-INT-2.0.0',
    payload_json: JSON.stringify(params.payload),
    delivery_status: 'SENT_LOCAL_BUS',
    idempotency_key: cleanIdemKey,
    created_by: actorId,
    created_at: now,
  };

  let busMessageId: string | null = null;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO emp002_integration_messages (
        message_id, target_unit, direction, contract_version, payload_json, delivery_status, idempotency_key, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      msg.message_id,
      msg.target_unit,
      msg.direction,
      msg.contract_version,
      msg.payload_json,
      msg.delivery_status,
      msg.idempotency_key,
      msg.created_by,
      msg.created_at
    );

    const busRes = sendInterMindMessage({
      senderId: 'EMP-002',
      receiverId: targetUnit,
      subject: `[EMP-002] ${params.direction} (${msg.message_id})`,
      body: JSON.stringify(params.payload ?? {}),
      messageType: params.direction,
      priority: 'MEDIUM',
      payload: { ...(params.payload ?? {}), contractVersion: msg.contract_version, emp002MessageId: msg.message_id },
      idPrefix: 'MSG-E2',
      idempotencyKey: `E2BUS-${cleanIdemKey}`,
      humanActorId: actorId,
    });
    busMessageId = busRes.message.id;
  })();

  appendEmp002AuditRecord(actorId, actorRole, 'EMP002_INTEGRATION_MESSAGE', 'emp002_integration_messages', msg.message_id, {
    targetUnit,
    idempotencyKey: cleanIdemKey,
    busMessageId,
  });

  return { message: msg, deduplicated: false };
}

/**
 * Input Contract Validator
 */
export function validateEmp002AnalysisInputContract(input: {
  seriesId?: string;
  instrument?: string;
  minCandlesRequired?: number;
}): { seriesId: string } {
  if (input.instrument && input.instrument !== 'XAUUSD') {
    throw new Error(`INPUT_CONTRACT_ERROR: EMP-002 مخصص حصراً لأداة XAUUSD (المستلم: ${input.instrument}).`);
  }
  if (!input.seriesId || !input.seriesId.trim()) {
    throw new Error('INPUT_CONTRACT_ERROR: معرف السلسلة seriesId مطلوب.');
  }
  const s = db.prepare(`SELECT * FROM emp002_series WHERE series_id = ?`).get(input.seriesId) as Record<string, unknown> | undefined;
  if (!s) {
    throw new Error(`INPUT_CONTRACT_ERROR: السلسلة ${input.seriesId} غير موجودة.`);
  }
  if (String(s.quality_status) === 'BLOCKED' || Number(s.valid_count) < (input.minCandlesRequired ?? 5)) {
    throw new Error(`INPUT_CONTRACT_ERROR: السلسلة ${input.seriesId} محجوبة أو عدد شموعها أقل من الحد الأدنى (${s.valid_count}).`);
  }
  return { seriesId: input.seriesId };
}

/**
 * Full Deterministic Pipeline: Runs Geometry -> Close Quality -> Sequence -> Patterns -> PA -> Breakout/Retest -> MTF -> False Signals -> Evidence Dependency -> Drift -> 24-Section Reproducible Report
 */
export function runEmp002FullAnalysisPipeline(
  input: {
    seriesId: string;
    instrument?: string;
    h1SeriesId?: string;
    h4SeriesId?: string;
    evaluationTimeIso?: string;
    configId?: string;
    referenceLevels?: ReferenceLevelInput[];
    tickDataAvailable?: boolean;
    deterministicRunTag?: string;
  },
  actorId = 'SYSTEM',
  actorRole = 'SYSTEM'
): Emp002FullReport {
  ensurePatternDefinitionsSeeded();
  validateEmp002AnalysisInputContract({ seriesId: input.seriesId, instrument: input.instrument, minCandlesRequired: 5 });

  const evalIso = input.evaluationTimeIso || new Date().toISOString();
  const evalMs = Date.parse(evalIso);
  if (!Number.isFinite(evalMs)) {
    throw new Error('INPUT_CONTRACT_ERROR: evaluationTimeIso غير صالح.');
  }

  const loaded = getSeriesCandlesFromDb(input.seriesId, { maxEvaluationTimeMs: evalMs, includeIncomplete: false });
  if (!loaded.series || loaded.candles.length < 5) {
    throw new Error('لا توجد شموع مكتملة متاحة زمنياً قبل evaluationTime.');
  }

  const candles = loaded.candles;
  const tf = String(loaded.series.timeframe) as Emp002Timeframe;
  const originTag = String(loaded.series.origin_tag) as Emp002OriginTag;
  const config = getActivePatternConfiguration(input.configId ?? 'CFG-EMP002-BASE');

  const runTag =
    input.deterministicRunTag ||
    `${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const runId = `E2RUN-${runTag}`;

  // 1. Candle Geometry & Measurements
  const measurements = computeCandleMeasurements(candles);
  const latestMeas = measurements[measurements.length - 1] ?? null;
  const prevMeas = measurements.length >= 2 ? measurements[measurements.length - 2] : null;

  const insMeas = db.prepare(
    `INSERT OR REPLACE INTO emp002_measurements (measurement_id, candle_id, series_id, timeframe, ts_ms, payload_json, version, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const txMeas = db.transaction(() => {
    for (const m of measurements) {
      insMeas.run(m.measurement_id, m.candle_id, m.series_id, m.timeframe, m.ts_ms, JSON.stringify(m), m.version, m.computed_at);
    }
  });
  txMeas();

  // 2. Sequence State Machine
  const seqHistory = evaluateSequenceStateHistory(input.seriesId, tf, candles, measurements);
  const latestSeq = seqHistory[seqHistory.length - 1] ?? null;
  const insSeq = db.prepare(
    `INSERT OR REPLACE INTO emp002_sequence_states (
      sequence_id, series_id, timeframe, state, previous_state, transition_timestamp, start_candle_id, end_candle_id,
      measurement_window, payload_json, state_version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const txSeq = db.transaction(() => {
    for (const s of seqHistory) {
      insSeq.run(
        s.sequence_id,
        s.series_id,
        s.timeframe,
        s.state,
        s.previous_state,
        s.transition_timestamp,
        s.start_candle_id,
        s.end_candle_id,
        s.measurement_window,
        JSON.stringify(s),
        s.state_version,
        s.created_at
      );
    }
  });
  txSeq();

  // 3. Close Quality Assessment
  const closeQuality = latestMeas ? assessCloseQuality(latestMeas, prevMeas, latestSeq?.state ?? 'UNKNOWN') : null;

  // 4. Pattern Recognition + Completion / Invalidation / Expiration + Intrabar Ambiguity
  const { events, revisions } = detectAndTrackPatternLifecycle({
    runId,
    seriesId: input.seriesId,
    timeframe: tf,
    candles,
    measurements,
    sequenceStates: seqHistory,
    config,
    evaluationTimeMs: evalMs,
    tickDataAvailable: input.tickDataAvailable,
  });
  persistPatternEventsAndRevisions(events, revisions);

  // 5. Breakout & Retest + Price Action Behavior
  const breakoutRetests = evaluateBreakoutAndRetest(candles, measurements, input.referenceLevels ?? [], {
    timeframe: tf,
    evaluationTimeMs: evalMs,
  });
  const priceAction = evaluatePriceActionBehaviors(candles, measurements, seqHistory, breakoutRetests);

  // 6. MTF Sync
  const mtf = synchronizeMultiTimeframeContext(
    { m15SeriesId: input.seriesId, h1SeriesId: input.h1SeriesId, h4SeriesId: input.h4SeriesId },
    evalIso
  );

  // 7. False Signal Detection & Evidence Dependency Analysis
  const qualityIssues = JSON.parse(String(loaded.series.quality_issues_json || '[]')) as Array<{ severity?: string }>;
  const hardQualityIssuesCount = qualityIssues.filter((q) => q.severity === 'HARD_BLOCKER').length;
  const { falseSignals, contradictions } = detectFalseSignalsAndContradictions({
    runId,
    seriesId: input.seriesId,
    candles,
    measurements,
    events,
    sequenceStates: seqHistory,
    breakouts: breakoutRetests,
    mtf,
    qualityIssuesCount: hardQualityIssuesCount,
    excludedIncompleteCount: loaded.excludedIncompleteCount,
  });

  const evidenceDeps = buildEvidenceWithDependencyControl({
    runId,
    seriesId: input.seriesId,
    latestMeasurement: latestMeas,
    latestSequence: latestSeq,
    mtf,
    breakouts: breakoutRetests,
  });

  const insEvd = db.prepare(
    `INSERT OR REPLACE INTO emp002_evidence_records (
      evidence_id, run_id, series_id, target_ref, evidence_group, independent_group_id,
      is_redundant_transform, property_source, description, metrics_json, weight_status, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insCtr = db.prepare(
    `INSERT OR REPLACE INTO emp002_contradictions (
      contradiction_id, run_id, series_id, target_ref, contradiction_type, severity, description, evidence_ref, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const txE = db.transaction(() => {
    for (const ev of evidenceDeps.evidenceRecords) {
      insEvd.run(
        ev.evidence_id,
        ev.run_id,
        ev.series_id,
        ev.target_ref,
        ev.evidence_group,
        ev.independent_group_id,
        ev.is_redundant_transform ? 1 : 0,
        ev.property_source,
        ev.description,
        ev.metrics_json,
        ev.weight_status,
        ev.version,
        ev.created_at
      );
    }
    for (const ct of contradictions) {
      insCtr.run(ct.contradiction_id, ct.run_id, ct.series_id, ct.target_ref, ct.contradiction_type, ct.severity, ct.description, ct.evidence_ref, ct.version, ct.created_at);
    }
  });
  txE();

  // 8. Calibration Check (never fabricates probability on insufficient data)
  const calibration = evaluateProbabilityCalibration({
    seriesId: input.seriesId,
    researchId: null,
    outcomes: [],
  });

  // 9. Drift Monitoring
  const baselineAtr =
    measurements.find((m) => m.atr_14 !== null)?.atr_14 ?? latestMeas?.atr_14 ?? 4.0;
  evaluateMonitoringAndDrift({
    seriesId: input.seriesId,
    baselineAtr,
    observedAtr: latestMeas?.atr_14 ?? null,
    falseSignalCount: falseSignals.length,
    qualityBlocked: String(loaded.series.quality_status) === 'BLOCKED',
  });

  // 10. Build Reproducible 24-Section Report
  const compSummary = {
    forming: events.filter((e) => e.lifecycle_state === 'FORMING').length,
    candidate: events.filter((e) => e.lifecycle_state === 'CANDIDATE').length,
    confirmed: events.filter((e) => e.lifecycle_state === 'CONFIRMED').length,
    invalidated: events.filter((e) => e.lifecycle_state === 'INVALIDATED').length,
    expired: events.filter((e) => e.lifecycle_state === 'EXPIRED').length,
    ambiguous: events.filter((e) => e.lifecycle_state === 'AMBIGUOUS').length,
  };

  const candleIds = candles.map((c) => c.candle_id);
  const algorithmVersions = {
    geometry: 'GEOM-2.0.0',
    sequence: 'SEQ-FSM-2.0.0',
    patternRegistry: 'PAT-REG-2.0.0',
    patternConfig: config.version,
    evidenceDependency: 'EVID-DEP-2.0.0',
    calibration: 'CAL-2.0.0',
  };

  const reproPayload = {
    seriesId: input.seriesId,
    candleIds,
    algorithmVersions,
    configParameters: config.parameters,
    seqState: latestSeq?.state ?? 'UNKNOWN',
    eventsSignature: events.map((e) => `${e.pattern_id}:${e.lifecycle_state}:${e.occurrence_time}:${e.confirmation_time ?? ''}:${e.invalidation_time ?? ''}`),
    mtfSignature: {
      alignment: mtf.alignment_status,
      h4: mtf.h4_context.bias,
      h1: mtf.h1_context.bias,
      m15: mtf.m15_primary.bias,
    },
    breakoutSignature: breakoutRetests.map((b) => `${b.level_id}:${b.confirmation_status}`),
    evidenceIndependentGroups: evidenceDeps.independentGroupCount,
    contradictionsSignature: contradictions.map((c) => `${c.contradiction_type}:${c.severity}`),
  };
  const reproHash = crypto.createHash('sha256').update(JSON.stringify(reproPayload)).digest('hex');

  const timeframesUsed: Emp002Timeframe[] = [tf];
  if (input.h1SeriesId && !timeframesUsed.includes('H1')) timeframesUsed.push('H1');
  if (input.h4SeriesId && !timeframesUsed.includes('H4')) timeframesUsed.push('H4');

  const analysisId = `E2RPT-${runTag}`;
  const now = new Date().toISOString();
  const report: Emp002FullReport = {
    analysis_id: analysisId,
    timestamp: evalIso,
    instrument: 'XAUUSD',
    timeframes: timeframesUsed,
    source: {
      source_id: String(loaded.series.source_id),
      provider: String(loaded.series.provider),
      origin_tag: originTag,
      timezone: String(loaded.series.timezone),
    },
    data_quality: {
      status: String(loaded.series.quality_status) as Emp002FullReport['data_quality']['status'],
      valid_count: candles.length,
      total_count: Number(loaded.series.candle_count),
      issues: qualityIssues.map((q: any) => String(q.message || q.code || '')),
    },
    geometry_summary: {
      analyzed_candles: measurements.length,
      zero_range_count: measurements.filter((m) => m.quality_state === 'ZERO_RANGE').length,
      latest_measurement: latestMeas,
    },
    close_quality: closeQuality,
    sequence: latestSeq,
    patterns: events,
    completion_summary: compSummary,
    confirmation_summary: events
      .filter((e) => e.lifecycle_state === 'CONFIRMED')
      .slice(-8)
      .map((e) => `${e.pattern_name} (${e.direction}) @ ${e.confirmation_time}`),
    invalidation_summary: events
      .filter((e) => e.lifecycle_state === 'INVALIDATED')
      .slice(-8)
      .map((e) => `${e.pattern_name}: ${e.invalidation_reason}`),
    price_action: priceAction,
    breakout_and_retest: breakoutRetests,
    supporting_evidence: evidenceDeps.evidenceRecords,
    independent_evidence_group_count: evidenceDeps.independentGroupCount,
    raw_evidence_record_count: evidenceDeps.rawEvidenceCount,
    contradictions,
    context_summary: `Sequence=${latestSeq?.state ?? 'UNKNOWN'} | MTF=${mtf.alignment_status} | FalseSignalRisks=${falseSignals.length}`,
    mtf,
    false_signal_risks: falseSignals,
    research_status: 'UNVALIDATED_PENDING_LARGE_HISTORICAL_CORPUS',
    statistical_evidence: 'الأرقام الإحصائية والانحراف متاحة فقط عند تنفيذ تجربة كمية بمقارنة Out-of-Sample وخط الأساس.',
    calibration,
    limitations: [
      originTag === 'SIMULATED_RESEARCH'
        ? 'تنبيه إلزامي: هذا التقرير مبني على عينة بحثية محاكاة (SIMULATED_RESEARCH) وليست بيانات سوق حية.'
        : `مصدر البيانات: ${originTag}.`,
      'بيانات OHLC لا تثبت الترتيب الزمني الداخلي للقمة والقاع داخل نفس الشمعة بدون Tick Data.',
      'التصنيفات السعرية تحليلية فقط ولا تمثل أي توصية أو أمر تنفيذ تداول.',
      calibration.reason,
    ],
    conclusion: `تم تحليل ${candles.length} شمعة XAUUSD (${tf}) بحالة تسلسل ${latestSeq?.state ?? 'UNKNOWN'}، ورصد ${compSummary.confirmed} نمطاً مؤكداً و${compSummary.candidate} مرشحاً و${compSummary.invalidated} مبطلاً ضمن ${evidenceDeps.independentGroupCount} مجموعة أدلة مستقلة فقط.`,
    reproducibility_hash: reproHash,
    algorithm_versions: algorithmVersions,
    source_candle_ids: candleIds,
    origin_tag: originTag,
    execution_authority: 'NONE_ANALYTICAL_ONLY',
  };

  db.prepare(
    `INSERT INTO emp002_reports (
      analysis_id, series_id, instrument, origin_tag, reproducibility_hash, payload_json, created_by, created_at
    ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?)`
  ).run(analysisId, input.seriesId, originTag, reproHash, JSON.stringify(report), actorId, now);

  appendEmp002AuditRecord(actorId, actorRole, 'EMP002_FULL_ANALYSIS_REPORT', 'emp002_reports', analysisId, {
    seriesId: input.seriesId,
    reproHash,
    eventsCount: events.length,
    independentEvidenceGroups: evidenceDeps.independentGroupCount,
  });

  return report;
}

/**
 * Complete Dashboard State for all 23 UI Sections + Honest 9-Counter Breakdown
 */
export function getEmp002DashboardState() {
  ensurePatternDefinitionsSeeded();
  const sources = inspectAndSyncMarketSources();
  const agentRow = db.prepare(`SELECT * FROM agents WHERE id = 'EMP-002'`).get() as Record<string, unknown> | undefined;
  const patternDefs = listPatternDefinitions();
  const configs = db.prepare(`SELECT * FROM emp002_pattern_configs ORDER BY updated_at DESC`).all() as Array<Record<string, unknown>>;
  const configRevisions = db.prepare(`SELECT * FROM emp002_config_revisions ORDER BY created_at DESC LIMIT 30`).all();
  const series = db.prepare(`SELECT * FROM emp002_series ORDER BY created_at DESC LIMIT 20`).all();
  const measurements = db.prepare(`SELECT payload_json FROM emp002_measurements ORDER BY ts_ms DESC LIMIT 40`).all() as Array<{ payload_json: string }>;
  const sequences = db.prepare(`SELECT payload_json FROM emp002_sequence_states ORDER BY created_at DESC LIMIT 30`).all() as Array<{ payload_json: string }>;
  const events = db.prepare(`SELECT payload_json FROM emp002_pattern_events ORDER BY created_at DESC LIMIT 60`).all() as Array<{ payload_json: string }>;
  const eventRevisions = db.prepare(`SELECT * FROM emp002_event_revisions ORDER BY created_at DESC LIMIT 40`).all();
  const evidence = db.prepare(`SELECT * FROM emp002_evidence_records ORDER BY created_at DESC LIMIT 40`).all();
  const contradictions = db.prepare(`SELECT * FROM emp002_contradictions ORDER BY created_at DESC LIMIT 30`).all();
  const groundTruth = db.prepare(`SELECT * FROM emp002_ground_truth ORDER BY created_at DESC LIMIT 30`).all();
  const experiments = db.prepare(`SELECT * FROM emp002_experiments ORDER BY created_at DESC LIMIT 20`).all();
  const validations = db.prepare(`SELECT * FROM emp002_validations ORDER BY created_at DESC LIMIT 20`).all();
  const calibrations = db.prepare(`SELECT * FROM emp002_calibrations ORDER BY created_at DESC LIMIT 20`).all();
  const monitoring = db.prepare(`SELECT * FROM emp002_monitoring_events ORDER BY created_at DESC LIMIT 30`).all();
  const integrations = db.prepare(`SELECT * FROM emp002_integration_messages ORDER BY created_at DESC LIMIT 30`).all();
  const reports = db.prepare(`SELECT * FROM emp002_reports ORDER BY created_at DESC LIMIT 15`).all() as Array<Record<string, unknown>>;
  const auditRecords = db.prepare(`SELECT * FROM emp002_audit_records ORDER BY rowid DESC LIMIT 40`).all();
  const capabilities = db.prepare(`SELECT * FROM emp002_capabilities ORDER BY module_number ASC`).all() as Array<Record<string, unknown>>;
  const tests = db.prepare(`SELECT * FROM emp002_test_executions ORDER BY test_id ASC`).all() as Array<Record<string, unknown>>;
  const backups = db.prepare(`SELECT backup_id, checksum_sha256, verified, created_by, created_at FROM emp002_backups ORDER BY created_at DESC LIMIT 10`).all();
  const chainStatus = verifyEmp002AuditChain();

  // Separate status counters (NEVER combined!)
  const passedTests = tests.filter((t) => t.status === 'PASSED').length;
  const failedTests = tests.filter((t) => t.status === 'FAILED').length;
  const blockedTests = tests.filter((t) => t.status === 'BLOCKED').length;
  const notRunTests = tests.filter((t) => t.status === 'NOT_RUN').length;
  const testedCount = tests.filter((t) => t.status !== 'NOT_RUN').length;
  const connectedLocal = sources.filter((s) => s.connection_status === 'CONNECTED_LOCAL').length;
  const connectedLive = sources.filter((s) => s.connection_status === 'CONNECTED_LIVE').length;
  const pendingSources = sources.filter((s) => s.connection_status === 'PENDING').length;

  const statusBreakdown = {
    designed: 3, // External MT5/Broker/MarketAPI integration bridges designed as adapters
    implemented: capabilities.filter((c) => c.implementation_status === 'IMPLEMENTED').length,
    connected_local: connectedLocal,
    connected_live: connectedLive,
    tested: testedCount,
    passed: passedTests,
    failed: failedTests,
    blocked: blockedTests,
    pending: pendingSources,
    not_run: notRunTests,
  };

  return {
    identity: {
      employeeId: 'EMP-002',
      officialTitle: 'TITAN SUPREME CANDLESTICK & PRICE ACTION INTELLIGENCE ANALYST',
      organization: 'SUPREME GOLD AI INSTITUTION',
      directManager: 'MGR-001',
      executiveSupervision: 'CEO-001',
      independentAuditor: 'MGR-004',
      instrument: 'XAUUSD',
      primaryTimeframe: 'M15',
      supportingTimeframes: ['H1', 'H4'],
      analyticalOnly: true,
      executionForbidden: true,
      approvalStatus: agentRow?.approval_status ?? 'NOT_APPROVED',
      testStatus: agentRow?.test_status ?? 'NOT_TESTED',
    },
    statusBreakdown,
    sources,
    patternDefinitions: patternDefs,
    configs: configs.map((c) => ({ ...c, parameters: JSON.parse(String(c.parameters_json)) })),
    configRevisions,
    series,
    measurements: measurements.map((m) => JSON.parse(m.payload_json)),
    sequences: sequences.map((s) => JSON.parse(s.payload_json)),
    events: events.map((e) => JSON.parse(e.payload_json)),
    eventRevisions,
    evidence,
    contradictions,
    groundTruth,
    experiments,
    validations,
    calibrations,
    monitoring,
    integrations,
    reports: reports.map((r) => JSON.parse(String(r.payload_json))),
    auditRecords,
    auditChainValid: chainStatus,
    capabilities,
    tests,
    backups,
  };
}
