import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import {
  InterMindBusError,
  isValidInstitutionalUnit,
  normalizeUnitId,
  sendInterMindMessage,
} from '../../../server/engines/interMindBus.ts';
import { loadEmp004Dataset } from '../datasets/dataValidationEngine.ts';
import { evaluateIndicatorDependencies } from '../dependency/dependencyEngine.ts';
import { listEmp004Formulas, listEmp004Indicators } from '../indicators/indicatorRegistry.ts';
import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import {
  computeEma,
  computeHma,
  computeSma,
  computeWma,
  ROUND6,
} from '../quant-core/indicators/mathCore.ts';
import { evaluateQuantitativeRegimes } from '../regime/regimeEngine.ts';
import { evaluateSignalReliability } from '../reliability/reliabilityEngine.ts';
import { evaluateStatisticalFeatureSeries } from '../statistical/statisticalFeatureEngine.ts';
import { evaluateTrendStrengthSeries } from '../trend-strength/trendStrengthEngine.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type {
  Emp004GateDecision,
  Emp004InstitutionalContractPayload,
  Emp004Timeframe,
} from '../types/contracts.ts';

export function appendEmp004AuditLog(
  actorId: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string | null,
  details: Record<string, unknown>
): string {
  const now = new Date().toISOString();
  const auditId = `AUD4-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const prevRow = db
    .prepare(`SELECT record_hash FROM emp004_audit_logs ORDER BY id DESC LIMIT 1`)
    .get() as { record_hash: string } | undefined;
  const prevHash = prevRow?.record_hash ?? 'GENESIS_EMP004_TITAN_SUPREME_V3';
  const detailsJson = JSON.stringify(details);
  const recordHash = crypto
    .createHash('sha256')
    .update(`${prevHash}|${auditId}|${actorId}|${actorRole}|${action}|${targetType}|${targetId ?? ''}|${detailsJson}|${now}`)
    .digest('hex');

  db.prepare(
    `INSERT INTO emp004_audit_logs (
      audit_id, actor_id, actor_role, action, target_type, target_id, details_json, prev_hash, record_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorId, actorRole, action, targetType, targetId, detailsJson, prevHash, recordHash, now);

  return auditId;
}

export function verifyEmp004AuditChain(): { valid: boolean; totalRecords: number; brokenAtAuditId: string | null } {
  const rows = db
    .prepare(`SELECT * FROM emp004_audit_logs ORDER BY id ASC`)
    .all() as Array<{
    audit_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    target_type: string;
    target_id: string | null;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at: string;
  }>;

  let expectedPrev = 'GENESIS_EMP004_TITAN_SUPREME_V3';
  for (const r of rows) {
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, totalRecords: rows.length, brokenAtAuditId: r.audit_id };
    }
    const recomputed = crypto
      .createHash('sha256')
      .update(
        `${r.prev_hash}|${r.audit_id}|${r.actor_id}|${r.actor_role}|${r.action}|${r.target_type}|${r.target_id ?? ''}|${r.details_json}|${r.created_at}`
      )
      .digest('hex');
    if (recomputed !== r.record_hash) {
      return { valid: false, totalRecords: rows.length, brokenAtAuditId: r.audit_id };
    }
    expectedPrev = r.record_hash;
  }
  return { valid: true, totalRecords: rows.length, brokenAtAuditId: null };
}

export function computeEmp004FullAnalysis(datasetId: string) {
  const loaded = loadEmp004Dataset(datasetId);
  if (!loaded.dataset) {
    throw new Error(`مجموعة البيانات ${datasetId} غير موجودة.`);
  }
  if (loaded.dataset.validation_status === 'BLOCKED' || loaded.closedCandles.length === 0) {
    return {
      dataset: loaded.dataset,
      blocked: true,
      operationalState: 'DATA INVALID',
      candles: [],
      series: [],
      latest: null,
      dependency: null,
      reliability: null,
    };
  }

  const settingsRow = db
    .prepare(`SELECT settings_json FROM emp004_system_settings WHERE config_id = 'EMP004-CFG-3.0.0'`)
    .get() as { settings_json: string } | undefined;
  const cfg = settingsRow ? (JSON.parse(settingsRow.settings_json) as Record<string, number>) : {};

  const candles = loaded.closedCandles;
  const closes = candles.map((c) => c.close);
  const sma = computeSma(closes, cfg.smaPeriod ?? 20);
  const ema = computeEma(closes, cfg.emaPeriod ?? 20);
  const wma = computeWma(closes, cfg.wmaPeriod ?? 20);
  const hma = computeHma(closes, cfg.hmaPeriod ?? 16);

  const momentum = evaluateMomentumSeries(candles, {
    rsiPeriod: cfg.rsiPeriod ?? 14,
    macdFast: cfg.macdFast ?? 12,
    macdSlow: cfg.macdSlow ?? 26,
    macdSignal: cfg.macdSignal ?? 9,
    stochKPeriod: cfg.stochKPeriod ?? 14,
    stochDPeriod: cfg.stochDPeriod ?? 3,
    rocPeriod: cfg.rocPeriod ?? 10,
  });
  const volatility = evaluateVolatilitySeries(candles, {
    atrPeriod: cfg.atrPeriod ?? 14,
    hvPeriod: cfg.hvPeriod ?? 20,
    rvWindow: cfg.rvWindow ?? 20,
    bbPeriod: cfg.bbPeriod ?? 20,
    bbStdMult: cfg.bbStdMult ?? 2,
    kcEmaPeriod: cfg.kcEmaPeriod ?? 20,
    kcAtrPeriod: cfg.kcAtrPeriod ?? 14,
    kcMult: cfg.kcMult ?? 1.5,
    donchianPeriod: cfg.donchianPeriod ?? 20,
    tradingDaysPerYear: cfg.tradingDaysPerYear ?? 252,
  });
  const trendStrength = evaluateTrendStrengthSeries(candles, {
    adxPeriod: cfg.adxPeriod ?? 14,
    emaPeriod: cfg.emaPeriod ?? 20,
  });
  const statistical = evaluateStatisticalFeatureSeries(candles, {
    window: cfg.statsWindow ?? 20,
    ddof: (cfg.statsDdof === 1 ? 1 : 0),
  });
  const regimes = evaluateQuantitativeRegimes(candles);
  const dependency = evaluateIndicatorDependencies(candles);
  const reliability = evaluateSignalReliability(candles, 10);

  const series = candles.map((c, i) => ({
    timestamp: c.timestamp,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    sma20: sma[i] !== null ? ROUND6(sma[i] as number) : null,
    ema20: ema[i] !== null ? ROUND6(ema[i] as number) : null,
    wma20: wma[i] !== null ? ROUND6(wma[i] as number) : null,
    hma16: hma.values[i] !== null ? ROUND6(hma.values[i] as number) : null,
    momentum: momentum[i],
    volatility: volatility[i],
    trendStrength: trendStrength[i],
    statistical: statistical[i],
    regime: regimes[i],
  }));

  return {
    dataset: loaded.dataset,
    blocked: false,
    operationalState: loaded.dataset.operational_state,
    candles,
    series,
    latest: series[series.length - 1] ?? null,
    dependency,
    reliability,
  };
}

export function createEmp004ChangeRequest(
  params: {
    reason: string;
    affectedModules: string;
    oldVersion: string;
    newVersion: string;
    expectedImpact: string;
    testPlan: string;
  },
  actorId: string,
  actorRole: string
) {
  const changeId = `CHG4-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp004_change_requests (
      change_id, reason, affected_modules, old_version, new_version, expected_impact,
      test_plan, test_results, review_status, approval_status, requested_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_TEST', 'PENDING_REVIEW', 'PENDING', ?, ?, ?)`
  ).run(
    changeId,
    params.reason,
    params.affectedModules,
    params.oldVersion,
    params.newVersion,
    params.expectedImpact,
    params.testPlan,
    actorId,
    now,
    now
  );
  appendEmp004AuditLog(actorId, actorRole, 'CREATE_CHANGE_REQUEST', 'emp004_change_requests', changeId, params);
  return db.prepare(`SELECT * FROM emp004_change_requests WHERE change_id = ?`).get(changeId);
}

/** EMP-004 cannot independently approve its own changes — MGR-004 (AUDITOR) or SUPER ADMIN required */
export function reviewEmp004ChangeRequest(
  changeId: string,
  decision: 'APPROVED' | 'REJECTED',
  testResults: string,
  reviewNote: string,
  actorId: string,
  actorRole: string
) {
  if (!['AUDITOR', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: اعتماد أو رفض التغييرات مقصور على المدقق المستقل MGR-004 (AUDITOR).');
  }
  const existing = db
    .prepare(`SELECT * FROM emp004_change_requests WHERE change_id = ?`)
    .get(changeId) as { requested_by: string } | undefined;
  if (!existing) {
    throw new Error(`طلب التغيير ${changeId} غير موجود.`);
  }
  if (existing.requested_by === actorId) {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: لا يمكن لمقدم الطلب اعتماد تغييره ذاتياً.');
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE emp004_change_requests
     SET test_results = ?, review_status = 'REVIEWED', approval_status = ?, reviewed_by = ?, review_note = ?, updated_at = ?
     WHERE change_id = ?`
  ).run(testResults, decision, actorId, reviewNote, now, changeId);

  appendEmp004AuditLog(actorId, actorRole, 'REVIEW_CHANGE_REQUEST', 'emp004_change_requests', changeId, {
    decision,
    reviewNote,
  });
  return db.prepare(`SELECT * FROM emp004_change_requests WHERE change_id = ?`).get(changeId);
}

export function buildEmp004InstitutionalContract(
  rawConsumerId: string,
  datasetId: string,
  actorId: string,
  actorRole: string
): Emp004InstitutionalContractPayload {
  const consumerId = normalizeUnitId(rawConsumerId);
  if (!consumerId) {
    throw new InterMindBusError('ERR_UNKNOWN_CONSUMER', 'معرف الوحدة المستهلكة مطلوب.', 400);
  }
  const integrationRow = db
    .prepare(`SELECT consumer_id FROM emp004_integrations WHERE consumer_id = ?`)
    .get(consumerId) as { consumer_id: string } | undefined;
  if (!integrationRow || !isValidInstitutionalUnit(consumerId)) {
    throw new InterMindBusError(
      'ERR_UNKNOWN_CONSUMER',
      `الوحدة المستهلكة (${consumerId}) غير مسجلة في عقود EMP-004 أو سجل الوحدات المؤسسية.`,
      400
    );
  }

  const analysis = computeEmp004FullAnalysis(datasetId);
  const latest = analysis.latest;
  const ds = analysis.dataset as Record<string, unknown>;
  const now = new Date().toISOString();

  let value: Record<string, number | string | boolean | null> = {};
  let state = 'NO_CONCLUSION';

  if (latest) {
    if (consumerId === 'EMP-001') {
      value = {
        adx14: latest.trendStrength.adx14,
        plusDi14: latest.trendStrength.plusDi14,
        minusDi14: latest.trendStrength.minusDi14,
        rsi14: latest.momentum.indicatorValues.rsi14,
        atr14: latest.volatility.atr14,
        volatilityRegime: latest.volatility.regime,
      };
      state = latest.trendStrength.trendStrengthState;
    } else if (consumerId === 'EMP-002') {
      value = {
        momentumAcceleration: latest.momentum.acceleration,
        decelerationFlag: latest.momentum.decelerationFlag,
        rangeExpansionRatio: latest.volatility.rangeExpansionRatio,
        rangeCompressionFlag: latest.volatility.rangeCompressionFlag,
      };
      state = latest.momentum.momentumState;
    } else if (consumerId === 'EMP-003') {
      value = {
        atr14: latest.volatility.atr14,
        atrPct: latest.volatility.atrPct,
        volatilityPercentile: latest.volatility.volatilityPercentilePointInTime,
        rangeExpansionRatio: latest.volatility.rangeExpansionRatio,
        volatilityShock: latest.volatility.volatilityShock,
      };
      state = latest.volatility.regime;
    } else if (consumerId === 'MGR-003') {
      value = {
        atr14: latest.volatility.atr14,
        atrPct: latest.volatility.atrPct,
        historicalVolatility: latest.volatility.historicalVolatilityAnnualized,
        volatilityShock: latest.volatility.volatilityShock,
      };
      state = latest.volatility.regime;
    } else {
      value = {
        atr14: latest.volatility.atr14,
        rsi14: latest.momentum.indicatorValues.rsi14,
        adx14: latest.trendStrength.adx14,
        zScore: latest.statistical.zScore,
        regime: latest.regime.volatility,
      };
      state = latest.regime.volatility;
    }
  }

  const payload: Emp004InstitutionalContractPayload = {
    EMPLOYEE_ID: 'EMP-004',
    MEASUREMENT_ID: `MEAS4-${consumerId}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    TARGET_CONSUMER: consumerId,
    INSTRUMENT: 'XAUUSD',
    TIMEFRAME: String(ds.timeframe) as Emp004Timeframe,
    VALUE: value,
    STATE: state,
    DATA_TIMESTAMP: latest?.timestamp || now,
    SOURCE_ID: String(ds.source_id),
    DATASET_VERSION: String(ds.dataset_version),
    FORMULA_VERSION: 'FML-1.0.0',
    QUALITY: analysis.blocked ? 'DATA INVALID' : 'NORMAL',
    UNCERTAINTY: 'Point-in-time closed-candle measurement only; non-forecasting contract',
    EVIDENCE_ID: String(ds.fingerprint_sha256).slice(0, 24),
    OPERATIONAL_STATUS: analysis.blocked ? 'BLOCKED' : 'CONTRACT_VALIDATED_LOCAL',
  };

  db.transaction(() => {
    db.prepare(
      `UPDATE emp004_integrations SET operational_status = ?, last_tested_at = ?, last_payload_json = ?, updated_at = ?
       WHERE consumer_id = ?`
    ).run(payload.OPERATIONAL_STATUS, now, JSON.stringify(payload), now, consumerId);

    if (!analysis.blocked) {
      sendInterMindMessage({
        senderId: 'EMP-004',
        receiverId: consumerId,
        subject: `عقد قياسات كمية من EMP-004 (${String(ds.timeframe)})`,
        body: `STATE=${state} | QUALITY=${payload.QUALITY} | DATASET=${datasetId}`,
        messageType: 'EMP004_CONTRACT',
        priority: 'MEDIUM',
        payload: payload as unknown as Record<string, unknown>,
        confidenceLevel: 'POINT_IN_TIME_MEASUREMENT',
        uncertaintyNotes: payload.UNCERTAINTY,
        requiredAction: 'CONSUME_MEASUREMENT',
        idPrefix: 'MSG-E4',
        humanActorId: actorId,
      });
    }

    appendEmp004AuditLog(actorId, actorRole, 'DISPATCH_CONTRACT', 'emp004_integrations', consumerId, {
      datasetId,
      measurementId: payload.MEASUREMENT_ID,
      status: payload.OPERATIONAL_STATUS,
    });
  })();

  return payload;
}

export async function probeEmp004Source(sourceId: string) {
  const src = db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId) as
    | { source_id: string; required_env_var: string | null; connection_status: string }
    | undefined;
  if (!src) throw new Error(`المصدر ${sourceId} غير موجود.`);

  if (sourceId === 'EMP4-SRC-TWELVEDATA') {
    const { probeTwelveDataConnection } = await import('../../../server/engines/twelveDataEngine.ts');
    await probeTwelveDataConnection();
    return db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId);
  }

  const now = new Date().toISOString();
  if (sourceId === 'EMP4-SRC-DERIV' || sourceId === 'EMP4-SRC-INSTITUTIONAL') {
    const { getUnifiedMarketHealth, getUnifiedXauusdQuote } = await import('../../../server/engines/unifiedMarketDataHub.ts');
    const healthBefore = getUnifiedMarketHealth();
    if (healthBefore.offlineBuildMode) {
      db.prepare(
        `UPDATE emp004_sources SET connection_status = 'OFFLINE_MODE', validation_evidence = ?, updated_at = ? WHERE source_id = ?`
      ).run('OFFLINE_BUILD_MODE_ACTIVE: outbound market probe suppressed.', now, sourceId);
      return db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId);
    }
    try {
      const q = await getUnifiedXauusdQuote({ forceRefresh: false });
      const derivConnected = q.primaryStatus === 'CONNECTED' && q.isLive;
      const status =
        sourceId === 'EMP4-SRC-DERIV'
          ? (derivConnected ? 'CONNECTED_LIVE' : 'STANDBY_FALLBACK_ACTIVE')
          : q.isLive
            ? 'CONNECTED_LIVE'
            : 'CONNECTED_CACHED';
      const evidence =
        sourceId === 'EMP4-SRC-DERIV' && !derivConnected
          ? `Deriv WS fallback active via ${q.dataSource} ($${q.mid}); primary WS awaiting direct edge acceptance.`
          : `Unified XAUUSD Hub active via ${q.dataSource} ($${q.mid}, live=${q.isLive}).`;
      db.prepare(
        `UPDATE emp004_sources SET connection_status = ?, last_successful_retrieval = ?, validation_evidence = ?, updated_at = ? WHERE source_id = ?`
      ).run(status, now, evidence, now, sourceId);
      return db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unified XAUUSD hub unavailable';
      db.prepare(
        `UPDATE emp004_sources SET connection_status = 'NOT_CONNECTED', validation_evidence = ?, updated_at = ? WHERE source_id = ?`
      ).run(msg, now, sourceId);
      return db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId);
    }
  }

  if (!src.required_env_var) {
    db.prepare(`UPDATE emp004_sources SET last_successful_retrieval = ?, updated_at = ? WHERE source_id = ?`).run(
      now,
      now,
      sourceId
    );
    return db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId);
  }

  const configured = Boolean(process.env[src.required_env_var]?.trim());
  const status = configured ? 'CONFIGURED_AWAITING_AUTH_FETCH' : 'NOT_CONNECTED';
  const evidence = configured
    ? `Environment variable ${src.required_env_var} present; requires live authenticated endpoint validation.`
    : `Not connected: ${src.required_env_var} is missing in server environment.`;

  db.prepare(
    `UPDATE emp004_sources SET connection_status = ?, validation_evidence = ?, updated_at = ? WHERE source_id = ?`
  ).run(status, evidence, now, sourceId);
  return db.prepare(`SELECT * FROM emp004_sources WHERE source_id = ?`).get(sourceId);
}

export function updateEmp004Settings(
  patch: Record<string, unknown>,
  actorId: string,
  actorRole: string
) {
  if (!['MGR_001', 'DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('RBAC_DENIED: تعديل إعدادات ومعاملات EMP-004 مقصور على الإدارة والرقابة.');
  }
  const row = db
    .prepare(`SELECT * FROM emp004_system_settings WHERE config_id = 'EMP004-CFG-3.0.0'`)
    .get() as { parameter_version: string; settings_json: string };
  const current = JSON.parse(row.settings_json) as Record<string, unknown>;
  const next = { ...current, ...patch };
  const now = new Date().toISOString();
  const nextParamVer = `PAR-1.${Date.now().toString().slice(-4)}.0`;
  next.parameter_version = nextParamVer;

  db.prepare(
    `UPDATE emp004_system_settings SET parameter_version = ?, settings_json = ?, updated_by = ?, updated_at = ? WHERE config_id = 'EMP004-CFG-3.0.0'`
  ).run(nextParamVer, JSON.stringify(next), actorId, now);

  db.prepare(
    `INSERT INTO emp004_parameter_history (param_rev_id, parameter_version, params_json, changed_by, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(`PREV-${Date.now()}`, nextParamVer, JSON.stringify(next), actorId, String(patch.reason || 'Configuration update'), now);

  appendEmp004AuditLog(actorId, actorRole, 'UPDATE_SETTINGS', 'emp004_system_settings', 'EMP004-CFG-3.0.0', patch);
  return next;
}

export function evaluateEmp004Gates(actorId: string, actorRole: string) {
  if (!['AUDITOR', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: تقييم واعتماد بوابات القبول مقصور على المدقق المستقل MGR-004 (AUDITOR).');
  }
  const tests = db.prepare(`SELECT test_id, status FROM emp004_test_executions`).all() as Array<{
    test_id: string;
    status: string;
  }>;
  const passedCount = tests.filter((t) => t.status === 'PASS').length;
  const all55Passed = tests.length === 55 && passedCount === 55;
  const chain = verifyEmp004AuditChain();

  const updateGate = (id: string, decision: Emp004GateDecision, evidence: string) => {
    db.prepare(
      `UPDATE emp004_gates SET decision = ?, evidence = ?, checked_by = ?, updated_at = ? WHERE gate_id = ?`
    ).run(decision, evidence, actorId, new Date().toISOString(), id);
  };

  if (!all55Passed) {
    for (let i = 1; i <= 20; i++) {
      const id = `GATE-${String(i).padStart(3, '0')}`;
      updateGate(id, 'NOT RUN', `Only ${passedCount}/55 tests passed; run full suite before gate clearance.`);
    }
  } else {
    for (let i = 1; i <= 19; i++) {
      const id = `GATE-${String(i).padStart(3, '0')}`;
      updateGate(id, 'PASS', `Verified via ${passedCount}/55 executed tests and deterministic TS core.`);
    }
    updateGate('GATE-020', chain.valid ? 'PASS' : 'FAIL', `Audit chain valid=${chain.valid}, records=${chain.totalRecords}`);
  }

  appendEmp004AuditLog(actorId, actorRole, 'EVALUATE_GATES', 'emp004_gates', null, {
    passedCount,
    chainValid: chain.valid,
  });
  return db.prepare(`SELECT * FROM emp004_gates ORDER BY gate_id ASC`).all();
}

export function recordEmp004GroundTruth(
  params: {
    datasetId: string;
    timeframe: Emp004Timeframe;
    timestamp: string;
    horizonBars: number;
    realizedDirection: 0 | 1;
    notes: string;
  },
  actorId: string,
  actorRole: string
) {
  if (actorRole === 'EMP_004') {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: لا يمكن لـ EMP-004 تصنيف الحقيقة المرجعية (Ground Truth) لنفسه.');
  }
  const gtId = `GT4-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp004_ground_truth (gt_id, dataset_id, timeframe, timestamp, horizon_bars, realized_direction, reviewer_id, reviewer_role, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(gtId, params.datasetId, params.timeframe, params.timestamp, params.horizonBars, params.realizedDirection, actorId, actorRole, params.notes, now);
  appendEmp004AuditLog(actorId, actorRole, 'RECORD_GROUND_TRUTH', 'emp004_ground_truth', gtId, params);
  return db.prepare(`SELECT * FROM emp004_ground_truth WHERE gt_id = ?`).get(gtId);
}

export function forbidEmp004TradeExecution(actorId: string, actorRole: string, body: unknown): never {
  appendEmp004AuditLog(actorId, actorRole, 'BLOCKED_TRADE_EXECUTION_ATTEMPT', 'emp004', 'READ_ONLY_UNIT', {
    body: body || {},
  });
  throw new Error('ERR_ZERO_EXECUTION_VIOLATION: EMP-004 نظام قياس وأبحاث مؤشرات كمية فقط ويُحظر عليه نهائياً تنفيذ أي أمر تداول.');
}

export function getEmp004DashboardState() {
  const settingsRow = db
    .prepare(`SELECT * FROM emp004_system_settings WHERE config_id = 'EMP004-CFG-3.0.0'`)
    .get() as { config_id: string; parameter_version: string; settings_json: string; updated_by: string; updated_at: string } | undefined;

  return {
    agent: db.prepare(`SELECT * FROM agents WHERE id = 'EMP-004'`).get(),
    datasets: db.prepare(`SELECT * FROM emp004_datasets ORDER BY created_at DESC LIMIT 40`).all(),
    formulas: listEmp004Formulas(),
    indicators: listEmp004Indicators(),
    experiments: db.prepare(`SELECT * FROM emp004_research_experiments ORDER BY created_at DESC LIMIT 40`).all(),
    calibrations: db.prepare(`SELECT * FROM emp004_calibration_records ORDER BY created_at DESC LIMIT 30`).all(),
    groundTruth: db.prepare(`SELECT * FROM emp004_ground_truth ORDER BY created_at DESC LIMIT 40`).all(),
    monitoring: db.prepare(`SELECT * FROM emp004_monitoring ORDER BY created_at DESC LIMIT 30`).all(),
    reports: db.prepare(`SELECT * FROM emp004_reports ORDER BY created_at DESC LIMIT 40`).all(),
    sources: db.prepare(`SELECT * FROM emp004_sources ORDER BY source_id ASC`).all(),
    integrations: db.prepare(`SELECT * FROM emp004_integrations ORDER BY consumer_id ASC`).all(),
    changeRequests: db.prepare(`SELECT * FROM emp004_change_requests ORDER BY created_at DESC LIMIT 30`).all(),
    parameterHistory: db.prepare(`SELECT * FROM emp004_parameter_history ORDER BY created_at DESC LIMIT 20`).all(),
    auditLogs: db.prepare(`SELECT * FROM emp004_audit_logs ORDER BY id DESC LIMIT 60`).all(),
    auditChain: verifyEmp004AuditChain(),
    gates: db.prepare(`SELECT * FROM emp004_gates ORDER BY gate_id ASC`).all(),
    tests: db.prepare(`SELECT * FROM emp004_test_executions ORDER BY test_id ASC`).all(),
    settings: settingsRow ? JSON.parse(settingsRow.settings_json) : {},
  };
}
