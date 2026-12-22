import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import {
  InterMindBusError,
  sendInterMindMessage,
} from '../../../server/engines/interMindBus.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import { getPostgresConnectionStatus } from '../../database/repositories/postgresEmp005Repo.ts';
import {
  EMP005_REPORT_TYPES,
  type Emp005ConflictPolicy,
  type Emp005CostModelType,
  type Emp005FailureCategory,
  type Emp005ReportType,
} from '../../database/schemas/entities.ts';
import { runDeterministicEventSimulation } from '../backtester/eventDrivenSimulator.ts';
import { loadEmp005Dataset, validateInstrumentSpecCompleteness } from '../data/dataValidationAndSpecs.ts';
import { probeEmp005PythonWorker } from '../integrations/pythonWorkerClient.ts';
import {
  computePearsonCorrelation,
  getEmp005StrategySpec,
} from '../research/hypothesisAndStrategyEngine.ts';
import { sha256Hex, writeEmp005Artifact } from '../storage/artifactStore.ts';

// ═════════════════════════════════════════════════════════════════════════════
// ENG-20: PORTFOLIO RESEARCH (SIMULATION ONLY — NOT APPROVED POSITION SIZING)
// ═════════════════════════════════════════════════════════════════════════════

export function runPortfolioResearchComparison(params: {
  backtestIds: string[];
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  if (!Array.isArray(params.backtestIds) || params.backtestIds.length < 2) {
    throw new Error('ERR_PORTFOLIO_MIN_2: Provide at least 2 backtestIds for portfolio correlation & overlap research.');
  }

  const loaded = params.backtestIds.map((id) => {
    const bt = db.prepare(`SELECT * FROM emp005_backtests WHERE backtest_id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!bt) throw new Error(`ERR_BACKTEST_NOT_FOUND: ${id}`);
    const eq = JSON.parse(String(bt.equity_curve_json)) as Array<{ barIndex: number; equity: number; drawdownPct: number }>;
    const rets: number[] = [];
    for (let i = 1; i < eq.length; i++) {
      const prev = Math.max(1, eq[i - 1].equity);
      rets.push((eq[i].equity - prev) / prev);
    }
    const trades = db
      .prepare(`SELECT entry_time_utc, exit_time_utc, net_pnl FROM emp005_trades WHERE backtest_id = ?`)
      .all(id) as Array<{ entry_time_utc: string; exit_time_utc: string; net_pnl: number }>;
    return {
      backtestId: id,
      strategyId: String(bt.strategy_id),
      netPnl: Number(bt.net_pnl),
      maxDrawdownPct: Number(bt.max_drawdown_pct),
      sharpeRatio: Number(bt.sharpe_ratio ?? 0),
      returns: rets,
      trades,
    };
  });

  const correlationMatrix: Array<{ a: string; b: string; correlation: number; overlapTrades: number }> = [];
  for (let i = 0; i < loaded.length; i++) {
    for (let j = i + 1; j < loaded.length; j++) {
      const corr = computePearsonCorrelation(loaded[i].returns, loaded[j].returns);
      let overlapTrades = 0;
      for (const ta of loaded[i].trades) {
        const aStart = Date.parse(ta.entry_time_utc);
        const aEnd = Date.parse(ta.exit_time_utc);
        for (const tb of loaded[j].trades) {
          const bStart = Date.parse(tb.entry_time_utc);
          const bEnd = Date.parse(tb.exit_time_utc);
          if (Math.max(aStart, bStart) <= Math.min(aEnd, bEnd)) {
            overlapTrades++;
          }
        }
      }
      correlationMatrix.push({
        a: loaded[i].backtestId,
        b: loaded[j].backtestId,
        correlation: corr,
        overlapTrades,
      });
    }
  }

  // Equal-weight research blend ONLY (explicitly NOT approved sizing)
  const minLen = Math.min(...loaded.map((l) => l.returns.length));
  const combinedRets: number[] = [];
  for (let k = 0; k < minLen; k++) {
    const avg = loaded.reduce((s, l) => s + l.returns[k], 0) / loaded.length;
    combinedRets.push(avg);
  }
  const meanComb = minLen > 0 ? combinedRets.reduce((s, x) => s + x, 0) / minLen : 0;
  const stdComb = minLen > 1 ? Math.sqrt(combinedRets.reduce((s, x) => s + (x - meanComb) ** 2, 0) / (minLen - 1)) : 0;
  const combinedSharpe = stdComb > 1e-9 ? Number(((meanComb / stdComb) * Math.sqrt(minLen)).toFixed(4)) : 0;

  const result = {
    disclaimer: 'RESEARCH_SIMULATION_ONLY – NOT APPROVED POSITION SIZING (MGR-003 EXCLUSIVE AUTHORITY)',
    strategies: loaded.map((l) => ({
      backtestId: l.backtestId,
      strategyId: l.strategyId,
      netPnl: l.netPnl,
      maxDrawdownPct: l.maxDrawdownPct,
      sharpeRatio: l.sharpeRatio,
    })),
    correlationMatrix,
    equalWeightResearchSharpe: combinedSharpe,
  };

  appendEmp005AuditLog(params.actorId, params.actorRole, 'PORTFOLIO_RESEARCH_SIMULATION', 'emp005_backtests', params.backtestIds.join(','), {
    combinedSharpe,
  });
  return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-21: FAILURE INTELLIGENCE ENGINE
// ═════════════════════════════════════════════════════════════════════════════

export function recordStrategyFailure(params: {
  strategyId: string;
  backtestId?: string | null;
  category: Emp005FailureCategory;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  evidenceSummary: string;
  remediationNote: string;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  const failureId = `FAIL5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp005_failure_records (
      failure_id, strategy_id, backtest_id, failure_category, severity, evidence_summary, remediation_note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    failureId,
    params.strategyId,
    params.backtestId || null,
    params.category,
    params.severity,
    params.evidenceSummary,
    params.remediationNote,
    now
  );
  appendEmp005AuditLog(params.actorId, params.actorRole, 'RECORD_STRATEGY_FAILURE', 'emp005_failure_records', failureId, {
    strategyId: params.strategyId,
    category: params.category,
    severity: params.severity,
  });
  return { failureId };
}

export function classifyBacktestFailures(backtestId: string, actorId: string, actorRole: string) {
  ensureEmp005Database();
  const bt = db.prepare(`SELECT * FROM emp005_backtests WHERE backtest_id = ?`).get(backtestId) as Record<string, unknown> | undefined;
  if (!bt) throw new Error(`ERR_BACKTEST_NOT_FOUND: ${backtestId}`);

  const gross = Number(bt.gross_pnl);
  const net = Number(bt.net_pnl);
  const trades = Number(bt.total_trades);
  const maxDd = Number(bt.max_drawdown_pct);
  const strategyId = String(bt.strategy_id);

  let category: Emp005FailureCategory | null = null;
  let evidence = '';
  let remediation = '';

  if (trades < 30) {
    category = 'LOW_SAMPLE';
    evidence = `Sample size N=${trades} < 30 minimum statistical reliability floor.`;
    remediation = 'Expand historical XAUUSD sample window before drawing statistical conclusions.';
  } else if (gross > 0 && net <= 0) {
    category = 'COST_ERODED';
    evidence = `Gross PnL positive ($${gross}) but turned negative ($${net}) after spread/slippage/commission/swap ($${bt.total_costs}).`;
    remediation = 'Increase average trade excursion or restrict entries to tighter spread sessions.';
  } else if (net <= 0) {
    category = 'NO_EDGE';
    evidence = `Negative gross ($${gross}) and net PnL ($${net}) across ${trades} simulated trades.`;
    remediation = 'Reject hypothesis or revise core entry/exit signal structure.';
  } else if (maxDd > 25) {
    category = 'TAIL_RISK';
    evidence = `Peak drawdown ${maxDd}% exceeds conservative research tolerance.`;
    remediation = 'Review invalidation and volatility shock filters.';
  }

  if (!category) {
    return { failed: false, message: 'No automatic failure triggers hit on basic metrics; check OOS/PBO/Stress.' };
  }
  const rec = recordStrategyFailure({
    strategyId,
    backtestId,
    category,
    severity: category === 'NO_EDGE' || category === 'TAIL_RISK' ? 'HIGH' : 'MEDIUM',
    evidenceSummary: evidence,
    remediationNote: remediation,
    actorId,
    actorRole,
  });
  return { failed: true, failureId: rec.failureId, category, evidence, remediation };
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-22 & ENG-23: MONITORING / DRIFT & REPRODUCIBILITY REPLAY
// ═════════════════════════════════════════════════════════════════════════════

export function verifyBacktestReproducibility(backtestId: string, actorId: string, actorRole: string) {
  ensureEmp005Database();
  const bt = db.prepare(`SELECT * FROM emp005_backtests WHERE backtest_id = ?`).get(backtestId) as Record<string, unknown> | undefined;
  if (!bt) throw new Error(`ERR_BACKTEST_NOT_FOUND: ${backtestId}`);

  const ds = loadEmp005Dataset(String(bt.dataset_id));
  const spec = validateInstrumentSpecCompleteness(String(bt.spec_id));
  const strat = getEmp005StrategySpec(String(bt.strategy_id), String(bt.strategy_version));

  const splitType = String(bt.split_type);
  let targetCandles = ds.candles;
  if (splitType === 'DEVELOPMENT') targetCandles = ds.candles.slice(0, Math.floor(ds.candles.length * 0.6));
  else if (splitType === 'VALIDATION') targetCandles = ds.candles.slice(Math.floor(ds.candles.length * 0.6), Math.floor(ds.candles.length * 0.8));
  else if (splitType === 'LOCKED_FINAL_TEST') targetCandles = ds.candles.slice(Math.floor(ds.candles.length * 0.8));

  const replay = runDeterministicEventSimulation({
    candles: targetCandles,
    strategy: strat.spec,
    spec,
    costModel: String(bt.cost_model) as Emp005CostModelType,
    conflictPolicy: String(bt.conflict_policy) as Emp005ConflictPolicy,
    randomSeed: Number(bt.random_seed),
  });

  const exactOutputMatch = replay.outputHash === String(bt.output_hash);
  const exactDataMatch = replay.dataHash === String(bt.data_hash);

  appendEmp005AuditLog(actorId, actorRole, 'VERIFY_REPRODUCIBILITY', 'emp005_backtests', backtestId, {
    exactOutputMatch,
    exactDataMatch,
    storedHash: bt.output_hash,
    replayedHash: replay.outputHash,
  });

  return {
    backtestId,
    reproducible: exactOutputMatch && exactDataMatch,
    storedOutputHash: String(bt.output_hash),
    replayedOutputHash: replay.outputHash,
    storedDataHash: String(bt.data_hash),
    replayedDataHash: replay.dataHash,
    randomSeed: Number(bt.random_seed),
  };
}

export async function runEmp005MonitoringSnapshot() {
  ensureEmp005Database();
  const recentBacktests = db
    .prepare(`SELECT backtest_id, strategy_id, net_pnl, max_drawdown_pct, sharpe_ratio, created_at FROM emp005_backtests ORDER BY created_at DESC LIMIT 10`)
    .all() as Array<{ backtest_id: string; strategy_id: string; net_pnl: number; max_drawdown_pct: number; sharpe_ratio: number; created_at: string }>;
  const degradedDatasets = db
    .prepare(`SELECT COUNT(*) AS cnt FROM emp005_datasets WHERE quality_status IN ('DEGRADED', 'INVALID')`)
    .get() as { cnt: number };
  const overfitWarnings = db
    .prepare(`SELECT COUNT(*) AS cnt FROM emp005_validation_runs WHERE overfitting_warning = 1`)
    .get() as { cnt: number };

  const pythonBridge = await probeEmp005PythonWorker();
  const postgresStatus = getPostgresConnectionStatus();

  const alerts: Array<{ severity: string; code: string; message: string }> = [];
  if (!pythonBridge.reachable) {
    alerts.push({ severity: 'WARN', code: 'PYTHON_WORKER_OFFLINE', message: pythonBridge.detail });
  }
  if (!postgresStatus.connected) {
    alerts.push({ severity: 'INFO', code: 'POSTGRES_NOT_PROVISIONED', message: postgresStatus.reason });
  }
  if (degradedDatasets.cnt > 0) {
    alerts.push({ severity: 'WARN', code: 'DEGRADED_OR_INVALID_DATASETS', message: `${degradedDatasets.cnt} dataset(s) flagged DEGRADED/INVALID.` });
  }
  for (const b of recentBacktests) {
    if (b.max_drawdown_pct > 25) {
      alerts.push({ severity: 'HIGH', code: 'DRAWDOWN_EXCEEDANCE', message: `Backtest ${b.backtest_id} MaxDD=${b.max_drawdown_pct}%` });
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    overallHealth: pythonBridge.reachable ? 'NORMAL' : 'DEGRADED_REMOTE_PYTHON_OFFLINE',
    pythonBridge,
    postgresStatus,
    recentBacktestsCount: recentBacktests.length,
    overfitWarningsCount: overfitWarnings.cnt,
    alerts,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-24: 16-TYPE INSTITUTIONAL REPORTING + CSV FORMULA SANITIZATION
// ═════════════════════════════════════════════════════════════════════════════

export function csvSafeCell(val: unknown): string {
  const s = String(val ?? '');
  const trimmed = s.replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function generateEmp005Report(params: {
  reportType: Emp005ReportType;
  strategyId?: string;
  datasetId?: string;
  backtestId?: string;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  if (!EMP005_REPORT_TYPES.includes(params.reportType)) {
    throw new Error(`ERR_UNSUPPORTED_REPORT_TYPE: ${params.reportType}`);
  }

  const bt = params.backtestId
    ? (db.prepare(`SELECT * FROM emp005_backtests WHERE backtest_id = ?`).get(params.backtestId) as Record<string, unknown> | undefined)
    : (db.prepare(`SELECT * FROM emp005_backtests ORDER BY created_at DESC LIMIT 1`).get() as Record<string, unknown> | undefined);

  const dsId = params.datasetId || (bt ? String(bt.dataset_id) : null);
  const ds = dsId
    ? (db.prepare(`SELECT dataset_id, origin_tag, quality_status, data_hash, candle_count FROM emp005_datasets WHERE dataset_id = ?`).get(dsId) as Record<string, unknown> | undefined)
    : undefined;

  const stratId = params.strategyId || (bt ? String(bt.strategy_id) : 'EMP5-STRAT-001');
  const dataOrigin = ds ? String(ds.origin_tag) : 'SYNTHETIC_TEST_DATA';
  const now = new Date().toISOString();
  const reportId = `RPT5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;

  const payload = {
    reportId,
    reportType: params.reportType,
    employeeId: 'EMP-005',
    officialName: 'TITAN QUANT SUPREME',
    managerAuthority: 'MGR-002',
    ceoAuthority: 'CEO-001',
    instrument: 'XAUUSD',
    timeframe: 'M15 (H1/H4 supporting)',
    strategyId: stratId,
    dataset: ds ?? null,
    backtestSummary: bt
      ? {
          backtestId: bt.backtest_id,
          totalTrades: bt.total_trades,
          grossPnl: bt.gross_pnl,
          totalCosts: bt.total_costs,
          netPnl: bt.net_pnl,
          profitFactor: bt.profit_factor,
          sharpeRatio: bt.sharpe_ratio,
          maxDrawdownPct: bt.max_drawdown_pct,
          outputHash: bt.output_hash,
        }
      : null,
    mandateBoundary: 'ZERO LIVE TRADING AUTHORITY — HISTORICAL & PAPER RESEARCH ONLY',
    dataOrigin,
    limitations: [
      'Historical backtesting and Monte Carlo simulation cannot guarantee future XAUUSD live liquidity.',
      'External Python worker & PostgreSQL Cloud SQL are reported honestly according to live configuration state.',
    ],
    generatedAt: now,
  };

  const outputHash = sha256Hex(payload);
  const artifact = writeEmp005Artifact('reports', `${reportId}.json`, payload);

  db.prepare(
    `INSERT INTO emp005_reports (
      report_id, report_type, strategy_id, dataset_id, operational_status, data_origin,
      payload_json, output_hash, artifact_uri, created_by, created_at
    ) VALUES (?, ?, ?, ?, 'GENERATED', ?, ?, ?, ?, ?, ?)`
  ).run(reportId, params.reportType, stratId, dsId, dataOrigin, JSON.stringify(payload), outputHash, artifact.uri, params.actorId, now);

  appendEmp005AuditLog(params.actorId, params.actorRole, 'GENERATE_REPORT', 'emp005_reports', reportId, {
    reportType: params.reportType,
    outputHash,
  });

  return { reportId, outputHash, artifactUri: artifact.uri, payload };
}

export function exportEmp005ReportCsv(reportId: string): string {
  ensureEmp005Database();
  const row = db.prepare(`SELECT report_id, report_type, strategy_id, data_origin, payload_json, output_hash, created_at FROM emp005_reports WHERE report_id = ?`).get(reportId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new Error(`ERR_REPORT_NOT_FOUND: ${reportId}`);
  const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
  const lines = [
    'field,value',
    `${csvSafeCell('report_id')},${csvSafeCell(row.report_id)}`,
    `${csvSafeCell('report_type')},${csvSafeCell(row.report_type)}`,
    `${csvSafeCell('strategy_id')},${csvSafeCell(row.strategy_id)}`,
    `${csvSafeCell('data_origin')},${csvSafeCell(row.data_origin)}`,
    `${csvSafeCell('output_hash')},${csvSafeCell(row.output_hash)}`,
    `${csvSafeCell('created_at')},${csvSafeCell(row.created_at)}`,
    `${csvSafeCell('mandate_boundary')},${csvSafeCell(payload.mandateBoundary)}`,
    `${csvSafeCell('payload_summary')},${csvSafeCell(JSON.stringify(payload.backtestSummary ?? payload.dataset ?? {}))}`,
  ];
  return lines.join('\n');
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-25: INSTITUTIONAL HANDOFFS & SEPARATION OF DUTIES APPROVALS
// ═════════════════════════════════════════════════════════════════════════════

const EMP005_ALLOWED_HANDOFF_TARGETS = [
  'MGR-002',
  'MGR-003',
  'MGR-004',
  'EMP-007',
  'EMP-014',
  'EMP-015',
  'EMP-001..004',
] as const;

export function dispatchInstitutionalHandoff(params: {
  targetUnit: 'MGR-002' | 'MGR-003' | 'MGR-004' | 'EMP-007' | 'EMP-014' | 'EMP-015' | 'EMP-001..004';
  strategyId: string;
  summary: string;
  metricsPayload: Record<string, unknown>;
  actorId: string;
  actorRole: string;
  idempotencyKey?: string;
}) {
  ensureEmp005Database();
  const targetUnit = String(params.targetUnit ?? '').trim().toUpperCase();
  if (!EMP005_ALLOWED_HANDOFF_TARGETS.includes(targetUnit as (typeof EMP005_ALLOWED_HANDOFF_TARGETS)[number])) {
    throw new InterMindBusError(
      'ERR_INVALID_HANDOFF_TARGET',
      `الوحدة المستهدفة (${targetUnit || 'EMPTY'}) غير مسموحة لتسليم حزم EMP-005.`,
      400
    );
  }

  const idemKey = params.idempotencyKey?.trim() || '';
  const now = new Date().toISOString();

  return db.transaction(() => {
    if (idemKey) {
      const existing = db
        .prepare(`SELECT resource_id FROM idempotency_keys WHERE idem_key = ?`)
        .get(idemKey) as { resource_id: string } | undefined;
      if (existing) {
        const prevRow = db
          .prepare(`SELECT payload_json FROM emp005_handoffs WHERE handoff_id = ?`)
          .get(existing.resource_id) as { payload_json: string } | undefined;
        if (prevRow) {
          return JSON.parse(prevRow.payload_json) as {
            handoffId: string;
            fromEmployee: string;
            targetUnit: string;
            strategyId: string;
            summary: string;
            metricsPayload: Record<string, unknown>;
            authorityNotice: string;
            dispatchedAt: string;
          };
        }
        throw new InterMindBusError('ERR_IDEMPOTENCY_CONFLICT', `مفتاح منع التكرار (${idemKey}) مستخدم مسبقاً.`, 409);
      }
    }

    const handoffId = `HO5-${targetUnit.replace(/[^A-Z0-9]/g, '')}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const body = {
      handoffId,
      fromEmployee: 'EMP-005',
      targetUnit,
      strategyId: params.strategyId,
      summary: params.summary,
      metricsPayload: params.metricsPayload,
      authorityNotice: 'Research evidence package only; requires independent review by target authority.',
      dispatchedAt: now,
    };

    if (idemKey) {
      db.prepare(
        `INSERT INTO idempotency_keys (idem_key, resource_type, resource_id, created_at)
         VALUES (?, 'EMP005_HANDOFF', ?, ?)`
      ).run(idemKey, handoffId, now);
    }

    db.prepare(
      `INSERT INTO emp005_handoffs (
        handoff_id, target_unit, contract_version, strategy_id, payload_json, status, created_by, created_at
      ) VALUES (?, ?, 'EMP005-HANDOFF-3.0', ?, ?, 'DELIVERED', ?, ?)`
    ).run(handoffId, targetUnit, params.strategyId, JSON.stringify(body), params.actorId, now);

    const recipients = targetUnit === 'EMP-001..004' ? ['EMP-001', 'EMP-002', 'EMP-003', 'EMP-004'] : [targetUnit];
    for (const receiverId of recipients) {
      sendInterMindMessage({
        senderId: 'EMP-005',
        receiverId,
        subject: `حزمة تسليم كمي من EMP-005 (${params.strategyId})`,
        body: params.summary,
        messageType: 'EMP005_HANDOFF',
        correlationId: handoffId,
        priority: receiverId === 'MGR-003' || receiverId === 'MGR-004' ? 'HIGH' : 'MEDIUM',
        payload: body,
        confidenceLevel: 'RESEARCH_EVIDENCE',
        uncertaintyNotes: body.authorityNotice,
        requiredAction: 'REVIEW_EVIDENCE',
        idPrefix: 'MSG-E5',
        humanActorId: params.actorId,
      });
    }

    appendEmp005AuditLog(params.actorId, params.actorRole, 'DISPATCH_HANDOFF', 'emp005_handoffs', handoffId, {
      targetUnit,
      recipients,
      strategyId: params.strategyId,
    });

    return body;
  })();
}

export function recordIndependentApprovalDecision(params: {
  targetType: 'STRATEGY' | 'EMP005_SYSTEM';
  targetId: string;
  decision: 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION';
  notes: string;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  // STRICT SEPARATION OF DUTIES: EMP_005 cannot self-approve!
  if (params.actorRole === 'EMP_005' || params.actorRole === 'ANALYST') {
    throw new Error('403_SEPARATION_OF_DUTIES_VIOLATION: EMP-005 cannot self-approve strategies or validation gates. Requires MGR_002 / MGR_003 / MGR_004 / EMP_014 / CEO / SUPER ADMIN.');
  }

  const allowedApprovers = ['MGR_002', 'MGR_003', 'MGR_004', 'EMP_014', 'DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN'];
  if (!allowedApprovers.includes(params.actorRole)) {
    throw new Error(`403_FORBIDDEN_APPROVER_ROLE: Role ${params.actorRole} lacks independent approval authority.`);
  }

  const approvalId = `APR5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp005_approval_records (
      approval_id, target_type, target_id, authority_role, decision, notes, decided_by, decided_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(approvalId, params.targetType, params.targetId, params.actorRole, params.decision, params.notes, params.actorId, now);

  if (params.targetType === 'STRATEGY') {
    const revStatus = params.decision === 'APPROVED' ? 'REVIEWED_APPROVED' : 'REVIEWED_REJECTED';
    db.prepare(
      `UPDATE emp005_strategies SET review_status = ?, approval_status = ?, updated_at = ? WHERE strategy_id = ?`
    ).run(revStatus, params.decision, now, params.targetId);
  } else if (params.targetType === 'EMP005_SYSTEM') {
    const testRow = db.prepare(`SELECT test_status FROM agents WHERE id = 'EMP-005'`).get() as { test_status: string } | undefined;
    if (params.decision === 'APPROVED' && testRow?.test_status !== 'TESTED') {
      throw new Error('BLOCKED_UNVERIFIED_APPROVAL: Cannot approve EMP-005 system before automated tests pass.');
    }
    db.prepare(`UPDATE agents SET approval_status = ?, last_updated = ? WHERE id = 'EMP-005'`).run(
      params.decision === 'APPROVED' ? 'APPROVED' : 'NOT_APPROVED',
      now
    );
  }

  appendEmp005AuditLog(params.actorId, params.actorRole, 'INDEPENDENT_APPROVAL', 'emp005_approval_records', approvalId, {
    targetType: params.targetType,
    targetId: params.targetId,
    decision: params.decision,
  });

  return { approvalId, decision: params.decision, authorityRole: params.actorRole };
}
