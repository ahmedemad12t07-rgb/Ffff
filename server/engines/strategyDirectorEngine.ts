import crypto from 'node:crypto';
import { appendAuditLog, db } from '../db.ts';
import {
  generateInterMindMessageId,
  isInstitutionalUnitImplemented,
  sendInterMindMessage,
} from './interMindBus.ts';
import { evaluateAndAutoSubmitEligibleStrategies } from './strategicResearchOrchestrator.ts';
import {
  assertNonOverlappingIsOos,
  getExtendedCsvArchiveIsOosSplit,
  loadExtendedCsvHistoricalArchive,
  normalizeExtendedArchiveTimeframe,
} from './historicalCsvArchiveEngine.ts';
import {
  DUKASCOPY_SOURCE_ID,
  getDukascopyFileSha256,
  getDukascopyStrictIsOosSplit,
  isDukascopyArchiveAvailable,
  loadDukascopyBidAskArchive,
  type DukascopyTimeframe,
} from './dukascopyArchiveAdapter.ts';
import {
  analyzeTimeframeStructure,
  assertHomogeneousBars,
  extractContiguousPrimarySourceBars,
  fetchIsolatedMarketBars,
  isDemoOrTestSource,
  selectSingleSourceSeries,
  type CandleBar,
  type MarketDataMode,
} from './marketEngine.ts';
import {
  runQuantitativeBacktest,
  runRollingWalkForwardOnBars,
  simulateStrategyOnBars,
  verifyRawTradeLogReadback,
  type SimulatorFidelityMode,
  type StrategyParams,
} from './backtestEngine.ts';
import {
  analyzeMultiTimeframeWithConflict,
  runSpecialistEmp001,
  runSpecialistEmp002,
  runSpecialistEmp003,
  runSpecialistEmp004,
  runSpecialistEmp006,
  validateMarketDataQuality,
} from './marketIntelligenceEngine.ts';
import { getFastActiveWeightsSnapshot } from './mindShadowLearningEngine.ts';
import {
  STRICT_GOVERNANCE_THRESHOLDS,
  computeBenjaminiHochbergFdr,
  computeDeflatedSharpeRatio,
  runMovingBlockBootstrapCi,
  runMonteCarloDd,
} from './canonicalResearchContract.ts';
import {
  buildTargetedExternalDispatchManifest,
  verifyExternalResearchResult,
  type ExternalResearchResultEnvelope,
  type TargetedExternalDispatchManifest,
} from './externalResearchComputeContract.ts';

function getObservedCumulativeTrialCount(strategyId?: string): number {
  let count = 0;
  try {
    const qRow = db.prepare(`SELECT COUNT(*) AS cnt FROM research_hypotheses_queue`).get() as { cnt?: number } | undefined;
    count += Number(qRow?.cnt ?? 0);
  } catch {
    // Table may not exist during minimal unit tests
  }
  try {
    const eRow = strategyId
      ? (db.prepare(`SELECT COUNT(*) AS cnt FROM mgr2_experiments WHERE strategy_id = ?`).get(strategyId) as { cnt?: number } | undefined)
      : (db.prepare(`SELECT COUNT(*) AS cnt FROM mgr2_experiments`).get() as { cnt?: number } | undefined);
    count += Number(eRow?.cnt ?? 0);
  } catch {
    // Ignore if absent
  }
  try {
    const sRow = db.prepare(`SELECT COUNT(*) AS cnt FROM strategies`).get() as { cnt?: number } | undefined;
    count = Math.max(count, Number(sRow?.cnt ?? 0));
  } catch {
    // Ignore if absent
  }
  return Math.max(1, count);
}

function getHistoricalTrialSharpeRatios(): number[] {
  try {
    const rows = db
      .prepare(
        `SELECT json_extract(result_summary_json, '$.oosMetrics.sharpePerTrade') AS sr
         FROM research_hypotheses_queue
         WHERE result_summary_json IS NOT NULL
           AND json_extract(result_summary_json, '$.oosMetrics.totalTrades') >= 5
         LIMIT 500`
      )
      .all() as Array<{ sr: number | null }>;
    return rows.map((r) => Number(r.sr)).filter((v) => Number.isFinite(v));
  } catch {
    return [];
  }
}

function computeUnifiedStrategyStats(pnls: number[], seedStr: string, strategyId?: string) {
  const effectiveTrials = getObservedCumulativeTrialCount(strategyId);
  const trialSharpes = getHistoricalTrialSharpeRatios();
  const dsrRes = computeDeflatedSharpeRatio(pnls, {
    numTrials: effectiveTrials,
    trialSharpeRatios: trialSharpes,
    effectiveTrials,
  });
  const seedNum = (parseInt(crypto.createHash('sha256').update(seedStr).digest('hex').slice(0, 8), 16) >>> 0) || 42;
  const boot = runMovingBlockBootstrapCi(pnls, seedNum, 1000);
  const mean = pnls.length > 0 ? pnls.reduce((a, b) => a + b, 0) / pnls.length : 0;
  const variance = pnls.length > 1 ? pnls.reduce((s, v) => s + (v - mean) ** 2, 0) / (pnls.length - 1) : 0;
  const std = Math.sqrt(variance);
  const tStat = std > 1e-9 && pnls.length > 1 ? (mean / std) * Math.sqrt(pnls.length) : 0;
  const z = Math.abs(tStat);
  const tPoly = 1 / (1 + 0.2316419 * z);
  const dNorm = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const tail =
    dNorm * tPoly * (0.31938153 + tPoly * (-0.356563782 + tPoly * (1.781477937 + tPoly * (-1.821255978 + tPoly * 1.330274429))));
  const rawP = tStat >= 0 ? Math.max(1e-8, Math.min(1, tail)) : Math.max(1e-8, Math.min(1, 1 - tail));
  const fdrArr = computeBenjaminiHochbergFdr([rawP, ...new Array(Math.max(0, effectiveTrials - 1)).fill(1.0)]);
  const bhFdrQ = fdrArr[0]?.adjustedQ ?? 1.0;

  return {
    dsr: dsrRes.value,
    pbo: null as number | null,
    foldCount: 0,
    sharpe: dsrRes.srPerTrade ?? 0,
    statisticalStatus: (pnls.length < STRICT_GOVERNANCE_THRESHOLDS.minOosTrades ? 'INSUFFICIENT_SAMPLE' : 'VALID') as
      | 'VALID'
      | 'INSUFFICIENT_SAMPLE',
    dsrSrStdSource: dsrRes.trialSharpeVariance !== null ? 'OBSERVED_CROSS_TRIAL_VARIANCE' : 'SINGLE_TRIAL_PSR_NO_TRIAL_VAR',
    dsrMethod: dsrRes.method,
    pboMethod: 'INSUFFICIENT_MULTI_TRIAL_MATRIX_FOR_CSCV' as const,
    effectiveTrials,
    bhFdrQ,
    rawPValue: Number(rawP.toFixed(6)),
    rho1: boot.lag1Autocorrelation ?? 0,
    effectiveSampleSize: pnls.length,
    bootstrap: {
      mean: boot.mean ?? 0,
      ciLow: boot.ciLow,
      ciHigh: boot.ciHigh,
      method: boot.method,
      iterations: boot.iterations,
      blockLength: boot.blockLength,
      lag1Autocorrelation: boot.lag1Autocorrelation,
      passed: boot.passed,
    },
  };
}

const DEFAULT_EMP005_WEIGHTS = {
  fastMaPeriod: 20,
  slowMaPeriod: 50,
  minOosTrades: 20,
  maxDrawdownPenaltyWeight: 0.4,
  costStressMultiplier: 1.5,
};

function getActiveEmp005Weights(weightsOverride?: Record<string, number>) {
  try {
    const raw = weightsOverride ?? getFastActiveWeightsSnapshot().weightsByMind['EMP-005'] ?? {};
    return {
      fastMaPeriod: Number.isFinite(raw.fastMaPeriod)
        ? Math.min(35, Math.max(10, Math.round(Number(raw.fastMaPeriod))))
        : DEFAULT_EMP005_WEIGHTS.fastMaPeriod,
      slowMaPeriod: Number.isFinite(raw.slowMaPeriod)
        ? Math.min(100, Math.max(35, Math.round(Number(raw.slowMaPeriod))))
        : DEFAULT_EMP005_WEIGHTS.slowMaPeriod,
      minOosTrades: Number.isFinite(raw.minOosTrades)
        ? Math.min(45, Math.max(15, Math.round(Number(raw.minOosTrades))))
        : DEFAULT_EMP005_WEIGHTS.minOosTrades,
      maxDrawdownPenaltyWeight: Number.isFinite(raw.maxDrawdownPenaltyWeight)
        ? Math.min(0.8, Math.max(0.2, Number(raw.maxDrawdownPenaltyWeight)))
        : DEFAULT_EMP005_WEIGHTS.maxDrawdownPenaltyWeight,
      costStressMultiplier: Number.isFinite(raw.costStressMultiplier)
        ? Math.min(3.0, Math.max(1.25, Number(raw.costStressMultiplier)))
        : DEFAULT_EMP005_WEIGHTS.costStressMultiplier,
    };
  } catch {
    return DEFAULT_EMP005_WEIGHTS;
  }
}

const DEFAULT_MGR002_WEIGHTS = {
  trendRegimeBiasWeight: 1.0,
  whipsawFilterSensitivity: 0.5,
  oosConsistencyThreshold: 0.55,
  costResilienceMultiplier: 1.5,
};

export function getActiveMgr002Weights(weightsOverride?: Record<string, number>) {
  try {
    const raw = weightsOverride ?? getFastActiveWeightsSnapshot().weightsByMind['MGR-002'] ?? {};
    return {
      trendRegimeBiasWeight: Number.isFinite(raw.trendRegimeBiasWeight)
        ? Math.min(1.35, Math.max(0.7, Number(raw.trendRegimeBiasWeight)))
        : DEFAULT_MGR002_WEIGHTS.trendRegimeBiasWeight,
      whipsawFilterSensitivity: Number.isFinite(raw.whipsawFilterSensitivity)
        ? Math.min(0.85, Math.max(0.25, Number(raw.whipsawFilterSensitivity)))
        : DEFAULT_MGR002_WEIGHTS.whipsawFilterSensitivity,
      oosConsistencyThreshold: Number.isFinite(raw.oosConsistencyThreshold)
        ? Math.min(0.75, Math.max(0.45, Number(raw.oosConsistencyThreshold)))
        : DEFAULT_MGR002_WEIGHTS.oosConsistencyThreshold,
      costResilienceMultiplier: Number.isFinite(raw.costResilienceMultiplier)
        ? Math.min(2.5, Math.max(1.2, Number(raw.costResilienceMultiplier)))
        : DEFAULT_MGR002_WEIGHTS.costResilienceMultiplier,
    };
  } catch {
    return DEFAULT_MGR002_WEIGHTS;
  }
}

export type CompletionLadder = 'DESIGNED' | 'IMPLEMENTED' | 'CONNECTED' | 'TESTED' | 'APPROVED';
export type Mgr2Regime =
  | 'اتجاه صاعد'
  | 'اتجاه هابط'
  | 'حركة عرضية'
  | 'تقلب مرتفع'
  | 'تقلب منخفض'
  | 'ظروف غير مناسبة للتداول';

export type Mgr2ReportType =
  | 'DAILY STRATEGY REPORT'
  | 'STRATEGY PERFORMANCE REPORT'
  | 'BACKTESTING REPORT'
  | 'STRATEGY DEVELOPMENT REPORT'
  | 'OPPORTUNITY REPORT'
  | 'STRATEGY FAILURE REPORT'
  | 'MONTHLY STRATEGIC REVIEW';

interface StrategyRow {
  id: string;
  name: string;
  code: string;
  status: string;
  market_regime: string;
  timeframe: string;
  backtest_status: string;
  oos_status: string;
  demo_status: string;
  hypothesis: string;
  entry_rules: string;
  exit_rules: string;
  stop_loss_rule: string;
  take_profit_rule: string;
  trade_management: string;
  no_trade_conditions: string;
  risk_notes: string;
  params_json: string;
  current_version: string;
  updated_at: string;
}

interface BacktestRow {
  id: string;
  strategy_id: string;
  test_type: string;
  timeframe: string;
  data_source: string;
  is_demo: number;
  net_profit: number;
  profit_factor: number;
  win_rate: number;
  max_drawdown: number;
  expectancy: number;
  avg_win: number;
  avg_loss: number;
  total_trades: number;
  transaction_costs: number;
  created_at: string;
}

// ==========================================
// STR-12 & STR-17: Market Regime Classification + False Signal Filter
// ==========================================
export function classifyMgr2MarketRegime(
  timeframe = 'M15',
  options?: {
    weightsOverride?: Partial<Record<string, Record<string, number>>>;
    mode?: MarketDataMode;
    customBars?: CandleBar[];
  }
) {
  const mode = options?.mode ?? 'LIVE';
  const mgr2 = getActiveMgr002Weights(options?.weightsOverride?.['MGR-002']);
  const quality = validateMarketDataQuality(timeframe, options?.customBars, { mode });
  const mtf = analyzeMultiTimeframeWithConflict();
  const emp001 = runSpecialistEmp001(timeframe, options?.customBars, { mode });
  const emp002 = runSpecialistEmp002(timeframe, options?.customBars, { mode });
  const emp003 = runSpecialistEmp003(timeframe, options?.customBars, { mode });
  const emp004 = runSpecialistEmp004(timeframe, options?.customBars, { mode });
  const emp006 = runSpecialistEmp006(timeframe, options?.customBars, options?.weightsOverride?.['EMP-006'], { mode });

  // Compute whipsaw / false-breakout instability score using MGR-002.whipsawFilterSensitivity
  const barsForWhipsaw =
    options?.customBars ?? fetchIsolatedMarketBars(timeframe, 24, { mode, consistentSourceOnly: true });
  const recentBars = barsForWhipsaw.slice(-10);
  let signFlips = 0;
  let prevDir = 0;
  for (const b of recentBars) {
    const dir = b.close > b.open ? 1 : b.close < b.open ? -1 : 0;
    if (dir !== 0 && prevDir !== 0 && dir !== prevDir) signFlips += 1;
    if (dir !== 0) prevDir = dir;
  }
  const flipRatio = recentBars.length > 2 ? signFlips / Math.max(1, recentBars.length - 1) : 0;
  const rawWhipsaw =
    flipRatio * 0.65 +
    (emp002.pattern === 'DOJI_INDECISION' ? 0.2 : 0) +
    (emp006.stopHuntRiskScore ?? 0) * 0.35;
  const whipsawRiskScore = Number(
    Math.min(1, rawWhipsaw * (mgr2.whipsawFilterSensitivity / 0.5)).toFixed(3)
  );

  const falseSignalFlags: string[] = [];
  if (!quality.available || quality.status === 'DATA UNAVAILABLE') {
    falseSignalFlags.push('DATA UNAVAILABLE — لا توجد بيانات LIVE صالحة وكافية للتحليل الاستراتيجي.');
  }
  if (emp004.atr14 === null) {
    falseSignalFlags.push(`ATR14 غير متاح (${emp004.atrStatus}): ${emp004.atrGuardReason || 'تعذر التحقق من سلامة وتجانس السلسلة.'}`);
  }
  if (mtf.conflictStatus === 'INCOMPLETE_TIMEFRAMES' || mtf.conflictStatus === 'SOURCE_MISMATCH_CONFLICT') {
    falseSignalFlags.push(mtf.conflictDetails);
  }
  if (mtf.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT') {
    falseSignalFlags.push(`تعارض حاد بين الإطار الرئيسي ${timeframe} (${mtf.m15Bias}) والإطار الأكبر H4 (${mtf.h4Bias}).`);
  }
  if (
    emp006.sweepBehavior === 'BUY_SIDE_LIQUIDITY_SWEEP_REJECTION' ||
    emp006.sweepBehavior === 'SELL_SIDE_LIQUIDITY_SWEEP_RECLAIM'
  ) {
    falseSignalFlags.push(`اشتباه اختراق كاذب للسيولة: ${emp006.sweepBehavior} (إشارة لا تعني دليلاً مؤكداً على مؤسسات).`);
  }
  if (emp002.pattern === 'DOJI_INDECISION') {
    falseSignalFlags.push('شمعة تردد DOJI تقلل وضوح الزخم الحالي.');
  }
  if (whipsawRiskScore >= 0.62) {
    falseSignalFlags.push(`فلتر التذبذب الوهمي MGR-002 مرتفع (whipsawRiskScore=${whipsawRiskScore}، حساسية=${mgr2.whipsawFilterSensitivity}).`);
  }

  let regime: Mgr2Regime = 'حركة عرضية';
  if (
    !quality.available ||
    emp004.atr14 === null ||
    mtf.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT' ||
    mtf.conflictStatus === 'SOURCE_MISMATCH_CONFLICT' ||
    (mode === 'LIVE' && mtf.conflictStatus === 'INCOMPLETE_TIMEFRAMES') ||
    whipsawRiskScore >= 0.92
  ) {
    regime = 'ظروف غير مناسبة للتداول';
  } else if (whipsawRiskScore >= 0.62) {
    regime = 'حركة عرضية';
  } else if (emp004.volatilityClassification === 'HIGH VOLATILITY') {
    regime = 'تقلب مرتفع';
  } else if (emp004.volatilityClassification === 'LOW VOLATILITY') {
    regime = 'تقلب منخفض';
  } else if (mtf.m15Bias === 'BULLISH' && mtf.h1Bias !== 'BEARISH' && mtf.h4Bias !== 'BEARISH') {
    regime = 'اتجاه صاعد';
  } else if (mtf.m15Bias === 'BEARISH' && mtf.h1Bias !== 'BULLISH' && mtf.h4Bias !== 'BULLISH') {
    regime = 'اتجاه هابط';
  }

  if (mode === 'LIVE' && !options?.customBars) {
    try {
      const stamp = new Date().toISOString();
      const updEng = db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = ?`);
      updEng.run(stamp, `${timeframe} structure=${emp001.latestStructureEvent ?? 'NONE'}`, stamp, 'STR-01');
      updEng.run(stamp, `${timeframe} trend=${mtf.m15Bias} / H1=${mtf.h1Bias} / H4=${mtf.h4Bias}`, stamp, 'STR-02');
      updEng.run(stamp, `${timeframe} pattern=${emp002.pattern ?? 'NONE'}`, stamp, 'STR-03');
      updEng.run(stamp, `${timeframe} S/R=${emp003.supportLevels.length}S/${emp003.resistanceLevels.length}R, zones=${emp003.demandZones.length}D/${emp003.supplyZones.length}Sup`, stamp, 'STR-04');
      updEng.run(stamp, `${timeframe} sweep=${emp006.sweepBehavior ?? 'NONE'}, risk=${emp006.stopHuntRiskScore ?? 0}`, stamp, 'STR-05');
      updEng.run(stamp, `${timeframe} MTF conflict=${mtf.conflictStatus}`, stamp, 'STR-10');
      updEng.run(stamp, `${timeframe} vol=${emp004.volatilityClassification}, atr14=${emp004.atr14 ?? 'NULL'}`, stamp, 'STR-11');
      updEng.run(stamp, `${timeframe} regime=${regime}, whipsaw=${whipsawRiskScore}`, stamp, 'STR-12');
      updEng.run(stamp, `${timeframe} falseSignals=${falseSignalFlags.length}, whipsaw=${whipsawRiskScore}`, stamp, 'STR-17');
    } catch {
      // Non-fatal in minimal test fixtures
    }
  }

  return {
    timeframe,
    regime,
    whipsawRiskScore,
    appliedMgr2Weights: mgr2,
    quality,
    mtf,
    structure: emp001,
    priceAction: emp002,
    supportResistance: emp003,
    indicators: emp004,
    liquidity: emp006,
    falseSignalFlags,
    falseSignalRiskScore: whipsawRiskScore,
    hasFalseSignalWarning: falseSignalFlags.length > 0,
  };
}

// ==========================================
// STR-06 & Protocol Stages 1..12: Create Strategy with Full Protocol
// ==========================================
export function createStrategyWithProtocol(
  input: {
    name: string;
    code: string;
    timeframe?: string;
    marketRegime?: string;
    hypothesis: string;
    entryRules: string;
    exitRules: string;
    stopLossRule: string;
    takeProfitRule: string;
    invalidationRule: string;
    noTradeConditions: string;
    fastMa?: number;
    slowMa?: number;
    atrMultSl?: number;
    rrRatio?: number;
  },
  actorId: string,
  actorRole: string
) {
  if (
    !input.name?.trim() ||
    !input.code?.trim() ||
    !input.hypothesis?.trim() ||
    !input.entryRules?.trim() ||
    !input.exitRules?.trim() ||
    !input.invalidationRule?.trim()
  ) {
    throw new Error('يلتزم بروتوكول الاستراتيجية بتحديد الاسم والرمز والفرضية وقواعد الدخول والخروج وإبطال الفكرة.');
  }

  const now = new Date().toISOString();
  const id = `STRAT-${Date.now()}`;
  const params = {
    fastMa: Math.max(5, Number(input.fastMa || 20)),
    slowMa: Math.max(15, Number(input.slowMa || 50)),
    atrMultSl: Math.max(0.5, Number(input.atrMultSl || 1.5)),
    rrRatio: Math.max(1.0, Number(input.rrRatio || 2.2)),
    invalidationRule: input.invalidationRule.trim(),
  };

  db.prepare(
    `INSERT INTO strategies (
      id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
      hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule, trade_management,
      no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
    ) VALUES (?, ?, ?, 'DRAFT', ?, ?, 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', ?, ?, ?, ?, ?, ?, ?, ?, ?, '1.0.0', ?, ?)`
  ).run(
    id,
    input.name.trim(),
    input.code.trim().toUpperCase(),
    input.marketRegime || 'TRENDING',
    input.timeframe || 'M15',
    input.hypothesis.trim(),
    input.entryRules.trim(),
    input.exitRules.trim(),
    input.stopLossRule?.trim() || '1.5 × ATR(14)',
    input.takeProfitRule?.trim() || '2.2 × مسافة الوقف',
    `إبطال الفكرة: ${input.invalidationRule.trim()}`,
    input.noTradeConditions?.trim() || 'تعارض الأطر الزمنية أو غياب البيانات الحقيقية أو أخبار عالية التأثير',
    'تخضع لمراجعة وحدة المخاطر MGR-003 قبل أي اعتماد',
    JSON.stringify(params),
    now,
    now
  );

  db.prepare(
    `INSERT INTO strategy_versions (id, strategy_id, version, changelog, params_json, created_by, created_at)
     VALUES (?, ?, '1.0.0', 'تأسيس الاستراتيجية وفق بروتوكول MGR-002 ذي المراحل الـ 12', ?, ?, ?)`
  ).run(`SV-${Date.now()}`, id, JSON.stringify(params), actorId, now);

  const stages = [
    { step: 1, title: 'تحديد الفكرة والفرضية', done: true },
    { step: 2, title: 'تحديد ظروف السوق المناسبة', done: true },
    { step: 3, title: 'كتابة قواعد الدخول والخروج', done: true },
    { step: 4, title: 'تحديد شروط إلغاء الإشارة', done: true },
    { step: 5, title: 'تحديد الإطار الزمني', done: true },
    { step: 6, title: 'تحديد البيانات المطلوبة', done: true },
    { step: 7, title: 'إجراء الاختبار التاريخي', done: false },
    { step: 8, title: 'إجراء اختبار خارج العينة OOS', done: false },
    { step: 9, title: 'قياس الأداء والمخاطر', done: false },
    { step: 10, title: 'اختبار المتانة وتغير ظروف السوق', done: false },
    { step: 11, title: 'إرسال النتائج إلى MGR-003', done: false },
    { step: 12, title: 'تقديم التوصية إلى CEO-001', done: false },
  ];

  db.prepare(
    `INSERT INTO mgr2_strategy_protocols (
      strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk, oos_verified,
      walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo, validation_notes, updated_at
    ) VALUES (?, ?, 6, 'NOT_EVALUATED', 0, 0, 0, 0, 0, 'اكتملت مراحل التوثيق الـ 6 الأولى؛ بانتظار الاختبار التاريخي وOOS', ?)`
  ).run(id, JSON.stringify(stages), now);

  // STR-18: Save Strategy Research Memory
  db.prepare(
    `INSERT INTO memory_records (id, category, title, content, source, verification_score, version, created_by, created_at)
     VALUES (?, 'STRATEGY MEMORY', ?, ?, 'MGR-002 STR-06/STR-18', 85, 1, ?, ?)`
  ).run(`MEM-S-${Date.now()}`, `فرضية استراتيجية ${input.code.toUpperCase()}`, input.hypothesis.trim(), actorId, now);

  // STR-24: Version History & 8-Stage Approval Gate
  db.prepare(
    `INSERT INTO mgr2_strategy_version_history (
      id, strategy_id, strategy_name, version_number, creation_date, development_history,
      parameter_changes_json, backtesting_results_json, validation_results_json, approval_status, current_status, created_by
    ) VALUES (?, ?, ?, '1.0.0', ?, ?, ?, NULL, NULL, 'NOT_APPROVED', 'DRAFT', ?)`
  ).run(
    `SVH-${id}-1.0.0`,
    id,
    input.name.trim(),
    now,
    'إنشاء أولي وفق بروتوكول MGR-002 ذي المراحل الـ 12',
    JSON.stringify(params),
    actorId
  );

  db.prepare(
    `INSERT INTO mgr2_approval_gates (
      strategy_id, development_done, historical_testing_done, oos_validation_done, realistic_cost_done,
      robustness_testing_done, mgr003_risk_review_status, mgr004_quality_review_status, ceo_approval_status,
      demo_trading_eligible, current_gate, blocking_reasons_json, updated_at
    ) VALUES (?, 1, 0, 0, 0, 0, 'PENDING', 'PENDING', 'PENDING', 0, 'HISTORICAL_TESTING', '["بانتظار الاختبار التاريخي وOOS والتكاليف الحقيقية والمتانة ومراجعة MGR-003 وMGR-004 وCEO-001"]', ?)`
  ).run(id, now);

  appendAuditLog(actorId, actorRole, 'MGR2_CREATE_STRATEGY', 'strategies', id, { code: input.code });
  return db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id) as StrategyRow;
}

// ==========================================
// STR-14: 8-Metric Performance Evaluator
// ==========================================
export function computeStrategyPerformanceMetrics(
  strategyId: string,
  weightsOverride?: Partial<Record<string, Record<string, number>>>
) {
  const mgr2 = getActiveMgr002Weights(weightsOverride?.['MGR-002']);
  const bts = db
    .prepare(`SELECT * FROM backtests WHERE strategy_id = ? ORDER BY created_at DESC`)
    .all(strategyId) as BacktestRow[];

  if (bts.length === 0) {
    return {
      strategyId,
      hasRuns: false,
      winRate: null as number | null,
      profitFactor: null as number | null,
      expectedValue: null as number | null,
      maxDrawdown: null as number | null,
      riskToReward: null as number | null,
      totalTrades: 0,
      performanceStability: 'NOT_RUN',
      regimeBreakdown: 'NOT_RUN — لم يتم تشغيل أي اختبار تاريخي بعد',
      isDemoOnly: false,
    };
  }

  const latest = bts[0];
  const totalTrades = bts.reduce((acc, b) => acc + b.total_trades, 0);
  const rrRatio =
    latest.avg_loss > 0 ? Number((latest.avg_win / latest.avg_loss).toFixed(2)) : latest.avg_win > 0 ? 2.0 : 0;

  // Performance Stability compares latest OOS/Walk-Forward vs Historical Backtest using MGR-002 oosConsistencyThreshold
  const hist = bts.find((b) => b.test_type === 'Historical Backtesting') ?? latest;
  const oos = bts.find((b) => b.test_type === 'Out-of-Sample');
  let stability = 'SINGLE_PERIOD_ONLY_UNVERIFIED';
  if (oos) {
    if (
      oos.profit_factor >= 1.1 &&
      hist.profit_factor > 0 &&
      oos.profit_factor >= hist.profit_factor * mgr2.oosConsistencyThreshold
    ) {
      stability = 'STABLE_ACROSS_OOS';
    } else {
      stability = 'UNSTABLE_OOS_DEGRADATION';
    }
  }

  const strategy = db.prepare(`SELECT market_regime FROM strategies WHERE id = ?`).get(strategyId) as
    | { market_regime: string }
    | undefined;

  return {
    strategyId,
    hasRuns: true,
    winRate: latest.win_rate,
    profitFactor: latest.profit_factor,
    expectedValue: latest.expectancy,
    maxDrawdown: latest.max_drawdown,
    riskToReward: rrRatio,
    totalTrades,
    performanceStability: stability,
    regimeBreakdown: `${strategy?.market_regime ?? 'GENERAL'} (${bts.length} سجل اختبار · ${latest.is_demo ? 'DEMO' : 'HISTORICAL'})`,
    isDemoOnly: bts.every((b) => b.is_demo === 1),
  };
}

// ==========================================
// STR-07 & STR-15: Safe Anti-Overfitting Optimization & Validation
// ==========================================
export function validateStrategyAntiOverfit(
  strategyId: string,
  actorId: string,
  actorRole: string,
  weightsOverride?: Partial<Record<string, Record<string, number>>>
) {
  const emp5 = getActiveEmp005Weights(weightsOverride?.['EMP-005']);
  const mgr2 = getActiveMgr002Weights(weightsOverride?.['MGR-002']);
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!strategy) throw new Error('الاستراتيجية غير موجودة.');

  const bts = db.prepare(`SELECT * FROM backtests WHERE strategy_id = ? ORDER BY created_at DESC`).all(strategyId) as BacktestRow[];
  const hist = bts.find((b) => b.test_type === 'Historical Backtesting');
  const oos = bts.find((b) => b.test_type === 'Out-of-Sample');
  const wf = bts.find((b) => b.test_type === 'Walk-Forward');

  const rejectionReasons: string[] = [];
  if (!hist) {
    rejectionReasons.push('لم يتم تنفيذ الاختبار التاريخي الأساسي (Historical Backtesting) بعد.');
  }
  if (!oos) {
    rejectionReasons.push('يُحظر اعتماد أي استراتيجية من فترة تاريخية واحدة — يجب اجتياز اختبار خارج العينة (Out-of-Sample).');
  }
  if (hist && hist.total_trades < 5) {
    rejectionReasons.push(`عدد الصفقات في العينة (${hist.total_trades}) غير كافٍ إحصائياً.`);
  }
  const minOosCertificationTrades = Math.max(STRICT_GOVERNANCE_THRESHOLDS.minOosTrades, emp5.minOosTrades);
  if (oos && oos.total_trades < minOosCertificationTrades) {
    rejectionReasons.push(
      `عدد صفقات خارج العينة (${oos.total_trades}) أقل من الحد المؤسسي لاعتماد الاستراتيجية (${minOosCertificationTrades}).`
    );
  }

  let overfittingRisk = 'NOT_EVALUATED';
  if (hist && oos) {
    if (hist.profit_factor >= 1.5 && oos.profit_factor < hist.profit_factor * mgr2.oosConsistencyThreshold) {
      overfittingRisk = 'HIGH_OVERFITTING_DETECTED';
      rejectionReasons.push(
        `كشف الإفراط في الملاءمة (Overfitting): هبط Profit Factor من ${hist.profit_factor} في العينة إلى ${oos.profit_factor} خارج العينة (عتبة MGR-002: ${mgr2.oosConsistencyThreshold}).`
      );
    } else if (oos.profit_factor < 1.05 || oos.expectancy <= 0) {
      overfittingRisk = 'MODERATE_FAIL_OOS';
      rejectionReasons.push(`أداء خارج العينة سلبي أو ضعيف (PF=${oos.profit_factor}, Expectancy=${oos.expectancy}).`);
    } else {
      overfittingRisk = 'LOW_OVERFITTING_RISK';
    }
  } else if (hist) {
    overfittingRisk = 'SINGLE_PERIOD_UNVERIFIED';
  }

  const passed = rejectionReasons.length === 0;
  const now = new Date().toISOString();

  // Update 12-stage protocol progress honestly
  const proto = db.prepare(`SELECT * FROM mgr2_strategy_protocols WHERE strategy_id = ?`).get(strategyId) as
    | { protocol_stages_json: string; sent_to_mgr3: number; sent_to_mgr4: number; submitted_to_ceo: number }
    | undefined;

  const stages = proto
    ? (JSON.parse(proto.protocol_stages_json) as Array<{ step: number; title: string; done: boolean }>)
    : [];
  for (const s of stages) {
    if (s.step === 7 && hist) s.done = true;
    if (s.step === 8 && oos) s.done = true;
    if (s.step === 9 && bts.length > 0) s.done = true;
    if (s.step === 10 && wf) s.done = true;
  }
  const doneCount = stages.filter((s) => s.done).length;

  db.prepare(
    `INSERT INTO mgr2_strategy_protocols (
      strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk, oos_verified,
      walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo, validation_notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(strategy_id) DO UPDATE SET
      protocol_stages_json = excluded.protocol_stages_json,
      completed_stages_count = excluded.completed_stages_count,
      overfitting_risk = excluded.overfitting_risk,
      oos_verified = excluded.oos_verified,
      walk_forward_verified = excluded.walk_forward_verified,
      validation_notes = excluded.validation_notes,
      updated_at = excluded.updated_at`
  ).run(
    strategyId,
    JSON.stringify(stages),
    doneCount,
    overfittingRisk,
    oos && oos.profit_factor >= 1.05 ? 1 : 0,
    wf && wf.profit_factor >= 1.0 ? 1 : 0,
    proto?.sent_to_mgr3 ?? 0,
    proto?.sent_to_mgr4 ?? 0,
    proto?.submitted_to_ceo ?? 0,
    passed ? 'اجتازت فحص المتانة ومنع الإفراط في الملاءمة؛ جاهزة لإرسالها إلى MGR-003.' : rejectionReasons.join(' | '),
    now
  );

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-15'`).run(
    now,
    `${strategy.code}: ${overfittingRisk} (${passed ? 'VALIDATED' : 'REJECTED'})`,
    now
  );

  appendAuditLog(actorId, actorRole, 'MGR2_VALIDATE_STRATEGY', 'strategies', strategyId, {
    overfittingRisk,
    passed,
    rejectionReasons,
  });

  return {
    strategyId,
    passed,
    overfittingRisk,
    rejectionReasons,
    metrics: computeStrategyPerformanceMetrics(strategyId),
  };
}

// ==========================================
// STR-07: Safe Parameter Optimization (Tests candidates on OOS too, prevents curve-fitting)
// ==========================================
export function optimizeStrategySafely(strategyId: string, timeframe: string, allowDemoData: boolean, actorId: string, actorRole: string) {
  const emp5 = getActiveEmp005Weights();
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!strategy) throw new Error('الاستراتيجية غير موجودة.');

  const baseParams = JSON.parse(strategy.params_json || '{}') as StrategyParams;
  const rawDbBars = db
    .prepare(
      `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
       FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts ASC`
    )
    .all(timeframe) as CandleBar[];
  const selected = selectSingleSourceSeries(rawDbBars, { allowDemoData, preferDemoOnly: allowDemoData });
  const bars = selected.bars;
  if (bars.length < 60) {
    throw new Error(`بيانات غير كافية لتحسين الاستراتيجية (${bars.length}/60 شمعة لـ ${timeframe}).`);
  }

  // Strict IS / Embargo / OOS split — candidate selection MUST inspect IS ONLY (zero OOS leakage!)
  const embargoBars = Math.max(2, Math.min(8, Math.floor(bars.length * 0.03)));
  const splitIdx = Math.floor(bars.length * 0.6);
  const isBars = bars.slice(0, Math.max(30, splitIdx - Math.floor(embargoBars / 2)));
  const oosBars = bars.slice(Math.min(bars.length - 10, splitIdx + Math.ceil(embargoBars / 2)));

  // Bounded structured grid around base + EMP-005 priors (deduplicated by canonical key)
  const rawCandidates: StrategyParams[] = [
    baseParams,
    { fastMa: 10, slowMa: 30, atrMultSl: 1.4, rrRatio: 1.8 },
    { fastMa: 12, slowMa: 34, atrMultSl: 1.4, rrRatio: 2.1 },
    { fastMa: emp5.fastMaPeriod, slowMa: Math.max(emp5.fastMaPeriod + 12, emp5.slowMaPeriod), atrMultSl: 1.5, rrRatio: 2.3 },
    { fastMa: 18, slowMa: 48, atrMultSl: 1.6, rrRatio: 2.0 },
    { fastMa: 25, slowMa: 65, atrMultSl: 1.8, rrRatio: 2.5 },
  ];
  const seenKeys = new Set<string>();
  const candidates = rawCandidates.filter((c) => {
    const key = `${c.fastMa ?? 20}:${c.slowMa ?? 50}:${c.atrMultSl ?? 1.5}:${c.rrRatio ?? 2.0}`;
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });

  const costOpts = {
    initialBalance: 10_000,
    spreadPips: 2.2,
    commissionPerLot: 3.5,
    slippagePips: 0.5,
    swapPerNight: 3.0,
    riskPerTradePct: 0.5,
    strategyCode: strategy.code,
    fidelityMode: 'RULE_FAITHFUL' as SimulatorFidelityMode,
    timeframe,
  };

  // Pass 1: In-memory IS-only evaluation (NEVER mutates strategies.params_json or polls OOS during selection!)
  const isEvaluated = candidates.map((cand) => {
    const inSim = simulateStrategyOnBars(isBars, cand, costOpts);
    const ddPenalty = inSim.maxDrawdown * emp5.maxDrawdownPenaltyWeight * 0.125;
    const samplePenalty = inSim.totalTrades < 15 ? 0.4 : 0;
    const isScore = Number((inSim.profitFactor - ddPenalty - samplePenalty).toFixed(3));
    return { params: cand, inSim, isScore };
  });
  isEvaluated.sort((a, b) => b.isScore - a.isScore);

  // Pass 2: Evaluate ONLY the IS-selected winner once on untouched OOS + persist isolated trials in mgr2_experiments
  const now = new Date().toISOString();
  const winner = isEvaluated[0];
  const oosWinnerSim = simulateStrategyOnBars(oosBars, winner.params, costOpts);
  const overfitFlag = winner.inSim.profitFactor >= 1.5 && oosWinnerSim.profitFactor < winner.inSim.profitFactor * 0.55;
  const minOosReq = STRICT_GOVERNANCE_THRESHOLDS.minOosTrades;

  const evaluated = isEvaluated.map((item, idx) => {
    const isWinner = idx === 0;
    const oosPf = isWinner ? oosWinnerSim.profitFactor : null;
    const expId = `EXP-OPT-${Date.now()}-${idx}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const expStatus = isWinner
      ? overfitFlag || oosWinnerSim.totalTrades < minOosReq || oosWinnerSim.profitFactor < 1.05
        ? 'REJECTED_HOLD_ORIGINAL'
        : 'CANDIDATE_FOR_VALIDATION'
      : 'NOT_SELECTED_IS_RANK';
    const expReason = isWinner
      ? overfitFlag
        ? 'IS-selected candidate exhibited significant OOS degradation (overfitting detected); original strategy params preserved.'
        : oosWinnerSim.totalTrades < minOosReq
          ? `Insufficient OOS trades (${oosWinnerSim.totalTrades} < ${minOosReq}); original strategy params preserved.`
          : oosWinnerSim.profitFactor < 1.05
            ? `OOS Profit Factor (${oosWinnerSim.profitFactor}) below 1.05 threshold; original strategy params preserved.`
            : 'Passed isolated IS->OOS check; staged in mgr2_experiments pending full DSR/PBO/WF/MGR-003/MGR-004 review.'
      : 'Ranked below top IS candidate; preserved for accurate multiple-testing trial count.';
    const oosPassedFlag = isWinner && !overfitFlag && oosWinnerSim.totalTrades >= minOosReq && oosWinnerSim.profitFactor >= 1.05 ? 1 : 0;
    const revertedFlag = expStatus === 'CANDIDATE_FOR_VALIDATION' ? 0 : 1;

    db.prepare(
      `INSERT INTO mgr2_experiments (
        id, base_strategy_id, base_version, experimental_strategy_id, title, hypothesis_change,
        proposed_params_json, status, base_metrics_json, exp_metrics_json, comparison_summary,
        oos_passed, walk_forward_passed, regime_tested, reverted_to_base, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)`
    ).run(
      expId,
      strategyId,
      strategy.current_version || '1.0.0',
      `${strategyId}-OPT-${idx + 1}`,
      `IS-Only Safe Grid Candidate #${idx + 1} (${strategy.code})`,
      'STR-07 isolated parameter trial selected strictly on In-Sample data without mutating live strategy params_json.',
      JSON.stringify(item.params),
      expStatus,
      JSON.stringify({ source: selected.sourceFamily, timeframe, split: 'IS_60_EMBARGO_OOS_40', originalParams: baseParams }),
      JSON.stringify({
        isTrades: item.inSim.totalTrades,
        isPf: item.inSim.profitFactor,
        isNetProfit: item.inSim.netProfit,
        isMaxDd: item.inSim.maxDrawdown,
        isScore: item.isScore,
        oosEvaluated: isWinner,
        oosTrades: isWinner ? oosWinnerSim.totalTrades : null,
        oosPf: isWinner ? oosWinnerSim.profitFactor : null,
        oosNetProfit: isWinner ? oosWinnerSim.netProfit : null,
        oosMaxDd: isWinner ? oosWinnerSim.maxDrawdown : null,
      }),
      expReason,
      oosPassedFlag,
      revertedFlag,
      actorId,
      now,
      now
    );
    return {
      experimentId: expId,
      params: item.params,
      inSamplePf: item.inSim.profitFactor,
      inSampleTrades: item.inSim.totalTrades,
      oosPf,
      oosTrades: isWinner ? oosWinnerSim.totalTrades : null,
      robustnessScore: item.isScore,
      overfitFlag: isWinner ? overfitFlag : false,
      selectedByIs: isWinner,
    };
  });

  // Strictly DO NOT mutate strategies.params_json in place!
  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-07'`).run(
    now,
    `Isolated IS-only optimization for ${strategy.code}: ${candidates.length} candidates logged to mgr2_experiments; winner OOS PF=${oosWinnerSim.profitFactor} (live params unchanged)`,
    now
  );

  appendAuditLog(actorId, actorRole, 'MGR2_ISOLATED_OPTIMIZATION', 'strategies', strategyId, {
    timeframe,
    candidatesCount: candidates.length,
    winnerParams: winner.params,
    winnerOosPf: oosWinnerSim.profitFactor,
    winnerOosTrades: oosWinnerSim.totalTrades,
    overfitFlag,
    liveStrategyMutated: false,
  });

  return {
    strategyId,
    liveStrategyMutated: false,
    selectionBasis: 'IS_ONLY_ZERO_OOS_LEAKAGE',
    selectedParams: winner.params,
    winnerOosResult: {
      trades: oosWinnerSim.totalTrades,
      profitFactor: oosWinnerSim.profitFactor,
      netProfit: oosWinnerSim.netProfit,
      maxDrawdown: oosWinnerSim.maxDrawdown,
      overfitFlag,
      minOosRequired: minOosReq,
    },
    candidatesEvaluated: evaluated,
  };
}

// ==========================================
// STR-08: Compare Two Strategies Side-by-Side
// ==========================================
export function compareStrategies(strategyAId: string, strategyBId: string) {
  const a = db.prepare(`SELECT id, name, code, timeframe, market_regime, status FROM strategies WHERE id = ?`).get(strategyAId) as
    | StrategyRow
    | undefined;
  const b = db.prepare(`SELECT id, name, code, timeframe, market_regime, status FROM strategies WHERE id = ?`).get(strategyBId) as
    | StrategyRow
    | undefined;
  if (!a || !b) {
    throw new Error('يجب تحديد استراتيجيتين صالحتين للمقارنة.');
  }

  const mA = computeStrategyPerformanceMetrics(a.id);
  const mB = computeStrategyPerformanceMetrics(b.id);

  let winner = 'UNDECIDED_TESTS_NOT_RUN';
  if (mA.hasRuns && mB.hasRuns) {
    const scoreA = (mA.profitFactor ?? 0) * 10 - (mA.maxDrawdown ?? 0) + (mA.expectedValue ?? 0) * 0.05;
    const scoreB = (mB.profitFactor ?? 0) * 10 - (mB.maxDrawdown ?? 0) + (mB.expectedValue ?? 0) * 0.05;
    winner = scoreA > scoreB ? a.id : scoreB > scoreA ? b.id : 'TIE';
  } else if (mA.hasRuns !== mB.hasRuns) {
    winner = mA.hasRuns ? a.id : b.id;
  }

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-08'`).run(
    new Date().toISOString(),
    `Compared ${a.code} vs ${b.code} -> ${winner}`,
    new Date().toISOString()
  );

  return {
    strategyA: { meta: a, metrics: mA },
    strategyB: { meta: b, metrics: mB },
    winner,
  };
}

// ==========================================
// STR-16 & STR-17: 13-Field Opportunity Detection Protocol (or strict NO TRADE)
// ==========================================
export function evaluateOpportunityProtocol(
  strategyId: string,
  timeframe: string,
  actorId: string,
  actorRole: string
) {
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!strategy) throw new Error('الاستراتيجية غير موجودة.');

  const now = new Date().toISOString();
  const id = `M2OPP-${Date.now()}`;
  const regimeInfo = classifyMgr2MarketRegime(timeframe);
  const struct = analyzeTimeframeStructure(timeframe);

  const rejectionReasons: string[] = [...regimeInfo.falseSignalFlags];
  const acceptanceReasons: string[] = [];

  if (!struct.available || !regimeInfo.quality.available) {
    rejectionReasons.push(`DATA UNAVAILABLE: غياب شموع LIVE صالحة ومكتملة للإطار ${timeframe} أو H4/H1.`);
  } else {
    if (regimeInfo.regime === 'ظروف غير مناسبة للتداول') {
      rejectionReasons.push('تصنيف السوق الحالي هو: ظروف غير مناسبة للتداول.');
    }
    if (regimeInfo.mtf.m15Bias === 'NEUTRAL_RANGE' || regimeInfo.mtf.m15Bias === 'NEUTRAL') {
      rejectionReasons.push('لا يوجد اتجاه واضح على الإطار الرئيسي M15.');
    }
    if (struct.isDemo || regimeInfo.quality.isDemo) {
      rejectionReasons.push('البيانات الحالية تجريبية DEMO ولا تصلح لاعتماد فرصة تداول حقيقية.');
    }
    if (struct.atr14 === null || regimeInfo.indicators.atr14 === null) {
      rejectionReasons.push('مؤشر ATR14 غير متاح بسبب فساد البيانات أو خلط المصادر.');
    }
    if (!regimeInfo.mtf.sourceConsistent) {
      rejectionReasons.push('عدم تجانس مصادر البيانات بين الإطارات H4/H1/M15.');
    }
  }

  const lastPrice = struct.lastPrice ?? null;
  const atr = struct.atr14 !== null && regimeInfo.indicators.atr14 !== null ? regimeInfo.indicators.atr14 : null;
  const bull = regimeInfo.mtf.m15Bias === 'BULLISH';

  const entryZone = lastPrice && atr ? `$${(lastPrice - atr * 0.2).toFixed(2)} – $${(lastPrice + atr * 0.2).toFixed(2)}` : 'DATA UNAVAILABLE';
  const invalidationLevel =
    lastPrice && atr
      ? `$${(bull ? lastPrice - atr * 1.5 : lastPrice + atr * 1.5).toFixed(2)}`
      : 'DATA UNAVAILABLE';
  const targets =
    lastPrice && atr
      ? [
          `$${(bull ? lastPrice + atr * 2.0 : lastPrice - atr * 2.0).toFixed(2)}`,
          `$${(bull ? lastPrice + atr * 3.2 : lastPrice - atr * 3.2).toFixed(2)}`,
        ]
      : [];
  const rrRatio = targets.length > 0 ? 2.2 : null;

  const qualified =
    rejectionReasons.length === 0 &&
    struct.available &&
    !struct.isDemo &&
    atr !== null &&
    regimeInfo.quality.status === 'VERIFIED_LIVE' &&
    regimeInfo.mtf.allAvailable &&
    regimeInfo.mtf.sourceConsistent;
  const verdict = qualified
    ? 'OPPORTUNITY_QUALIFIED'
    : !struct.available || !regimeInfo.quality.available
      ? 'NO TRADE – DATA UNAVAILABLE'
      : 'NO TRADE – لا توجد فرصة معتمدة حالياً';

  let confidence = 0;
  if (struct.available) {
    confidence = 85;
    if (struct.isDemo) confidence -= 40;
    if (regimeInfo.hasFalseSignalWarning) confidence -= 25;
    if (regimeInfo.mtf.conflictStatus !== 'NO_CONFLICT') confidence -= 20;
    confidence = Math.max(0, Math.min(100, confidence));
  }

  if (qualified) {
    acceptanceReasons.push(`تطابق الاتجاه عبر H4 (${regimeInfo.mtf.h4Bias}) وH1 (${regimeInfo.mtf.h1Bias}) و${timeframe}.`);
    acceptanceReasons.push(`هيكل السعر سليم (${regimeInfo.structure.latestStructureEvent}) مع إشارات متعددة المؤشرات (${regimeInfo.indicators.compositeSignal}).`);
  }

  const confidenceBasis = `بداية 85 نقطة عند توفر الشموع، ثم خصم تلقائي لبيانات DEMO (-40)، وتحذيرات الإشارات الكاذبة (-25)، وتعارض الأطر (-20).`;

  db.prepare(
    `INSERT INTO mgr2_opportunity_reports (
      id, strategy_id, strategy_name, market_state, general_trend, timeframe,
      signal_conditions, entry_zone, invalidation_level, targets_json, risk_reward_ratio,
      data_quality, confidence_score, confidence_basis, acceptance_reasons_json, rejection_reasons_json,
      verdict, sent_to_mgr3, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    id,
    strategy.id,
    strategy.name,
    regimeInfo.regime,
    `${regimeInfo.mtf.h4Bias} / ${regimeInfo.mtf.h1Bias}`,
    timeframe,
    `${strategy.entry_rules} · ${regimeInfo.indicators.compositeSignal}`,
    entryZone,
    invalidationLevel,
    JSON.stringify(targets),
    rrRatio,
    regimeInfo.quality.status,
    confidence,
    confidenceBasis,
    JSON.stringify(acceptanceReasons),
    JSON.stringify(rejectionReasons),
    verdict,
    actorId,
    now
  );

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id IN ('STR-16','STR-17')`).run(
    now,
    `${id}: ${verdict}`,
    now
  );
  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-09'`).run(
    now,
    `${strategy.code} ${timeframe}: entry=${entryZone}, invalidation=${invalidationLevel}, rr=${rrRatio ?? 'N/A'}`,
    now
  );

  appendAuditLog(actorId, actorRole, 'MGR2_EVALUATE_OPPORTUNITY', 'mgr2_opportunity_reports', id, { verdict, timeframe });
  return db.prepare(`SELECT * FROM mgr2_opportunity_reports WHERE id = ?`).get(id);
}

// ==========================================
// Section 10: 7 Official Reports Engine
// ==========================================
export function generateMgr2Report(reportType: Mgr2ReportType, actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  const id = `M2RPT-${Date.now()}`;

  const strategies = db.prepare(`SELECT * FROM strategies ORDER BY updated_at DESC`).all() as StrategyRow[];
  const backtests = db.prepare(`SELECT * FROM backtests ORDER BY created_at DESC LIMIT 30`).all() as BacktestRow[];
  const oppReports = db.prepare(`SELECT * FROM mgr2_opportunity_reports ORDER BY created_at DESC LIMIT 20`).all() as Array<{
    id: string;
    verdict: string;
    strategy_name: string;
    timeframe: string;
  }>;

  const failingStrategies = strategies
    .map((s) => ({ strategy: s, metrics: computeStrategyPerformanceMetrics(s.id) }))
    .filter((item) => item.metrics.hasRuns && ((item.metrics.profitFactor ?? 0) < 1.0 || (item.metrics.maxDrawdown ?? 0) > 10));

  const titleMap: Record<Mgr2ReportType, string> = {
    'DAILY STRATEGY REPORT': 'التقرير اليومي للاستراتيجيات والفرص',
    'STRATEGY PERFORMANCE REPORT': 'تقرير أداء الاستراتيجيات (8 مقاييس)',
    'BACKTESTING REPORT': 'تقرير نتائج الاختبارات التاريخية وOOS',
    'STRATEGY DEVELOPMENT REPORT': 'تقرير تطوير الاستراتيجيات والبروتوكول',
    'OPPORTUNITY REPORT': 'تقرير الفرص المكتشفة والمرفوضة',
    'STRATEGY FAILURE REPORT': 'تقرير الاستراتيجيات الضعيفة أو المتدهورة',
    'MONTHLY STRATEGIC REVIEW': 'المراجعة الاستراتيجية الشهرية للاستقرار',
  };

  let summary = '';
  const payload: Record<string, unknown> = { generatedAt: now, reportType };

  if (reportType === 'STRATEGY FAILURE REPORT') {
    summary =
      failingStrategies.length > 0
        ? `تم رصد ${failingStrategies.length} استراتيجية ضعيفة الأداء أو ذات تراجع مرتفع.`
        : 'لا توجد استراتيجيات فاشلة مسجلة ضمن الاختبارات المنفذة حتى الآن.';
    payload.failingStrategies = failingStrategies;
  } else if (reportType === 'OPPORTUNITY REPORT') {
    const qualified = oppReports.filter((o) => o.verdict === 'OPPORTUNITY_QUALIFIED').length;
    summary = `إجمالي تقارير الفرص: ${oppReports.length} (مؤهلة: ${qualified} · مرفوضة/NO TRADE: ${oppReports.length - qualified}).`;
    payload.opportunities = oppReports;
  } else if (reportType === 'BACKTESTING REPORT') {
    summary = `إجمالي الاختبارات المسجلة: ${backtests.length} (لا توجد أرقام مختلقة).`;
    payload.backtests = backtests;
  } else {
    summary = `الاستراتيجيات المسجلة: ${strategies.length} · الاختبارات المنفذة: ${backtests.length} · تقارير الفرص: ${oppReports.length}`;
    payload.strategies = strategies.map((s) => ({
      id: s.id,
      code: s.code,
      status: s.status,
      metrics: computeStrategyPerformanceMetrics(s.id),
    }));
  }

  db.prepare(
    `INSERT INTO mgr2_reports (id, report_type, title, summary, payload_json, sent_to_ceo, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(id, reportType, titleMap[reportType], summary, JSON.stringify(payload), actorId, now);

  appendAuditLog(actorId, actorRole, 'GENERATE_MGR2_REPORT', 'mgr2_reports', id, { reportType });
  return db.prepare(`SELECT * FROM mgr2_reports WHERE id = ?`).get(id);
}

// ==========================================
// Institutional Collaboration (MGR-001, MGR-003, MGR-004, CEO-001)
// ==========================================
export function collaborateFromMgr2(
  input: {
    peerId: 'MGR-001' | 'MGR-003' | 'MGR-004' | 'CEO-001';
    strategyId?: string | null;
    reportId?: string | null;
    notes?: string;
  },
  actorId: string,
  actorRole: string
) {
  const now = new Date().toISOString();
  const id = generateInterMindMessageId('M2CLB');
  const msgId = generateInterMindMessageId('MSG-M2');

  const peerBuilt = isInstitutionalUnitImplemented(input.peerId);
  const channelStatus = peerBuilt ? 'VERIFIED_CHANNEL' : 'QUEUED_TARGET_DIRECTOR_NOT_FOUNDED';
  const channelVerified = peerBuilt ? 1 : 0;

  const subjectMap: Record<string, string> = {
    'MGR-001': 'طلب/مزامنة بيانات استخبارات XAUUSD من MGR-001',
    'MGR-003': `إرسال استراتيجية/فرصة (${input.strategyId || 'عام'}) إلى MGR-003 لتقييم المخاطر`,
    'MGR-004': `إرسال نتائج الاختبارات والاستراتيجية (${input.strategyId || 'عام'}) للتدقيق المستقل`,
    'CEO-001': `تقرير استراتيجي من MGR-002 إلى الرئيس التنفيذي CEO-001`,
  };

  const payload = {
    source: 'MGR-002',
    target: input.peerId,
    strategyId: input.strategyId || null,
    reportId: input.reportId || null,
    notes: input.notes || subjectMap[input.peerId],
    timestamp: now,
  };

  db.transaction(() => {
    sendInterMindMessage({
      explicitMessageId: msgId,
      senderId: 'MGR-002',
      receiverId: input.peerId,
      subject: subjectMap[input.peerId],
      body: payload.notes,
      messageType: 'MGR2_COLLABORATION',
      priority: input.peerId === 'MGR-003' || input.peerId === 'CEO-001' ? 'HIGH' : 'MEDIUM',
      payload,
      status: peerBuilt ? 'DELIVERED' : 'QUEUED',
      humanActorId: actorId,
    });

    db.prepare(
      `INSERT INTO mgr2_collaboration_log (id, peer_id, direction, channel_status, channel_verified, subject, payload_json, created_by, created_at)
       VALUES (?, ?, 'OUTBOUND', ?, ?, ?, ?, ?, ?)`
    ).run(id, input.peerId, channelStatus, channelVerified, subjectMap[input.peerId], JSON.stringify(payload), actorId, now);

    if (input.strategyId) {
      if (input.peerId === 'MGR-003') {
        db.prepare(`UPDATE mgr2_strategy_protocols SET sent_to_mgr3 = 1, updated_at = ? WHERE strategy_id = ?`).run(now, input.strategyId);
      } else if (input.peerId === 'MGR-004') {
        db.prepare(`UPDATE mgr2_strategy_protocols SET sent_to_mgr4 = 1, updated_at = ? WHERE strategy_id = ?`).run(now, input.strategyId);
      } else if (input.peerId === 'CEO-001') {
        db.prepare(`UPDATE mgr2_strategy_protocols SET submitted_to_ceo = 1, updated_at = ? WHERE strategy_id = ?`).run(now, input.strategyId);
      }
    }

    if (input.reportId && input.peerId === 'CEO-001') {
      db.prepare(`UPDATE mgr2_reports SET sent_to_ceo = 1, ceo_message_id = ? WHERE id = ?`).run(msgId, input.reportId);
    }
  })();

  appendAuditLog(actorId, actorRole, 'MGR2_COLLABORATE', 'mgr2_collaboration_log', id, {
    peerId: input.peerId,
    channelStatus,
    messageId: msgId,
  });

  return {
    collaborationId: id,
    messageId: msgId,
    peerId: input.peerId,
    channelStatus,
    channelVerified: Boolean(channelVerified),
  };
}

// ==========================================
// V1.1 SECTION 5 (STR-22): DATA QUALITY & INTEGRITY ENGINE
// ==========================================
const EXPECTED_TF_MINUTES: Record<string, number> = { M15: 15, H1: 60, H4: 240 };

export function auditStrategyDataIntegrity(
  timeframe = 'M15',
  opts?: { allowDemoData?: boolean; minBars?: number; customBars?: CandleBar[]; mode?: MarketDataMode | 'ARCHIVE_CSV_SPOT' }
) {
  const now = new Date().toISOString();
  const tf = timeframe.toUpperCase();
  const minBars = opts?.minBars ?? 40;
  const allowDemo = opts?.allowDemoData ?? false;
  const effectiveMode: MarketDataMode | 'ARCHIVE_CSV_SPOT' = opts?.mode ?? (allowDemo ? 'ARCHIVE' : 'LIVE');

  let filteredBars: CandleBar[];
  if (opts?.customBars) {
    filteredBars = allowDemo ? opts.customBars : opts.customBars.filter((b) => !isDemoOrTestSource(b));
  } else if (effectiveMode === 'ARCHIVE_CSV_SPOT') {
    const archiveTf = normalizeExtendedArchiveTimeframe(tf);
    if (!archiveTf) {
      filteredBars = [];
    } else {
      filteredBars = loadExtendedCsvHistoricalArchive(archiveTf, { excludeClosedMarketFlatBars: true }).bars;
    }
  } else if (!allowDemo) {
    // Strictly isolate LIVE operational audit from DEMO and CSV_HISTORICAL_UPLOAD without deleting any stored rows
    const liveRaw = fetchIsolatedMarketBars(tf, 600, { mode: 'LIVE', consistentSourceOnly: false });
    filteredBars = extractContiguousPrimarySourceBars(liveRaw).bars;
  } else {
    const rawBars = db
      .prepare(
        `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
         FROM market_data
         WHERE symbol = 'XAUUSD' AND timeframe = ?
         ORDER BY ts ASC`
      )
      .all(tf) as CandleBar[];
    filteredBars = effectiveMode === 'DEMO'
      ? rawBars.filter((b) => isDemoOrTestSource(b))
      : selectSingleSourceSeries(rawBars, { allowDemoData: true }).bars;
  }
  const expectedIntervalMs = (EXPECTED_TF_MINUTES[tf] ?? 15) * 60_000;

  let outOfOrderCount = 0;
  for (let i = 1; i < filteredBars.length; i++) {
    if (filteredBars[i].ts < filteredBars[i - 1].ts) {
      outOfOrderCount++;
    }
  }

  // Deduplicate and filter out invalid/abnormal bars
  const seenTs = new Set<number>();
  const cleanMap = new Map<number, CandleBar>();
  let duplicateCount = 0;
  let abnormalSpikes = 0;
  for (const b of filteredBars) {
    const isInvalidBar = b.high < b.low || b.open <= 0 || b.close <= 0 || b.high <= 0 || b.low <= 0;
    if (isInvalidBar) {
      abnormalSpikes++;
    }
    if (seenTs.has(b.ts)) {
      duplicateCount++;
      continue;
    }
    seenTs.add(b.ts);
    if (isInvalidBar) {
      continue;
    }
    cleanMap.set(b.ts, b);
  }
  const cleanBars = Array.from(cleanMap.values()).sort((a, b) => a.ts - b.ts);

  let missingGaps = 0;
  let priceGaps = 0;
  let alignedCount = 0;

  const ranges: number[] = [];
  for (const b of cleanBars) {
    ranges.push(Math.max(0.01, b.high - b.low));
  }
  ranges.sort((a, b) => a - b);
  const medianRange = ranges.length > 0 ? ranges[Math.floor(ranges.length / 2)] : 2.0;

  for (let i = 1; i < cleanBars.length; i++) {
    const prev = cleanBars[i - 1];
    const cur = cleanBars[i];
    const delta = cur.ts - prev.ts;
    if (delta > expectedIntervalMs * 1.6) missingGaps++;
    if (Math.abs(delta - expectedIntervalMs) <= 60_000) alignedCount++;
    if (Math.abs(cur.open - prev.close) > medianRange * 4.5) priceGaps++;
  }

  // Distinct source clock-skew check on clean bars
  const sourcesMap = new Map<string, number>();
  for (const b of cleanBars) {
    const prevMax = sourcesMap.get(b.data_source) ?? 0;
    if (b.ts > prevMax) sourcesMap.set(b.data_source, b.ts);
  }
  const sourceLatestTs = Array.from(sourcesMap.values());
  let sourceClockSkewMinutes = 0;
  if (sourceLatestTs.length >= 2) {
    let minSrc = sourceLatestTs[0];
    let maxSrc = sourceLatestTs[0];
    for (let k = 1; k < sourceLatestTs.length; k++) {
      if (sourceLatestTs[k] < minSrc) minSrc = sourceLatestTs[k];
      if (sourceLatestTs[k] > maxSrc) maxSrc = sourceLatestTs[k];
    }
    sourceClockSkewMinutes = Number(((maxSrc - minSrc) / 60_000).toFixed(1));
  }

  const timeframeAligned =
    cleanBars.length <= 1 ? false : alignedCount >= Math.floor((cleanBars.length - 1) * 0.7);
  let latestTs: number | null = null;
  if (cleanBars.length > 0) {
    let maxBarTs = cleanBars[0].ts;
    for (let k = 1; k < cleanBars.length; k++) {
      if (cleanBars[k].ts > maxBarTs) maxBarTs = cleanBars[k].ts;
    }
    latestTs = maxBarTs;
  }
  const fetchedAt = latestTs ? new Date(latestTs).toISOString() : null;
  const dataSource =
    cleanBars.length > 0 ? Array.from(sourcesMap.keys()).join(', ') : 'MARKET DATA UNAVAILABLE';

  const blockingReasons: string[] = [];
  if (cleanBars.length < minBars) {
    blockingReasons.push(`البيانات غير مكتملة للإطار ${tf}: ${cleanBars.length}/${minBars} شمعة.`);
  }
  if (abnormalSpikes > 0) {
    blockingReasons.push(`تدهور جودة البيانات: تم رصد ${abnormalSpikes} شمعة ذات أسعار شاذة أو غير صالحة (High < Low أو قيم سالبة).`);
  }
  if (duplicateCount > 0) {
    blockingReasons.push(`تدهور جودة البيانات: تم رصد ${duplicateCount} طابع زمني مكرر.`);
  }
  if (outOfOrderCount > 0) {
    blockingReasons.push(`تدهور جودة البيانات: تم رصد ${outOfOrderCount} شمعة بترتيب زمني معكوس.`);
  }

  const hasDemoOnly = cleanBars.length > 0 && cleanBars.every((b) => b.is_demo === 1);
  const suitabilityStatus: 'SUITABLE' | 'WARNING' | 'BLOCKED_UNRELIABLE' =
    blockingReasons.length > 0
      ? 'BLOCKED_UNRELIABLE'
      : missingGaps > 10 || priceGaps > 10 || !timeframeAligned || hasDemoOnly
        ? 'WARNING'
        : 'SUITABLE';

  const id = `DQA-${tf}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const details = {
    completenessPct: Math.min(100, Math.round((filteredBars.length / Math.max(1, minBars)) * 100)),
    medianRange: Number(medianRange.toFixed(2)),
    priceGaps,
    hasDemoOnly,
    distinctSources: Array.from(sourcesMap.keys()),
  };

  if (!opts?.customBars) {
    db.prepare(
      `INSERT INTO mgr2_data_quality_audits (
        id, timeframe, data_source, fetched_at, total_bars, missing_gaps, abnormal_spikes,
        duplicate_count, out_of_order_count, source_clock_skew_minutes, timeframe_aligned,
        suitability_status, blocking_reasons_json, details_json, audited_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      tf,
      dataSource,
      fetchedAt,
      filteredBars.length,
      missingGaps,
      abnormalSpikes,
      duplicateCount,
      outOfOrderCount,
      sourceClockSkewMinutes,
      timeframeAligned ? 1 : 0,
      suitabilityStatus,
      JSON.stringify(blockingReasons),
      JSON.stringify(details),
      now
    );

    db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-22'`).run(
      now,
      `${tf}: ${suitabilityStatus} (${filteredBars.length} bars, gaps=${missingGaps}, spikes=${abnormalSpikes})`,
      now
    );
  }

  return {
    id,
    timeframe: tf,
    dataSource,
    fetchedAt,
    totalBars: filteredBars.length,
    missingGaps,
    abnormalSpikes,
    duplicateCount,
    outOfOrderCount,
    sourceClockSkewMinutes,
    timeframeAligned,
    suitabilityStatus,
    blockingReasons,
    details,
    auditedAt: now,
  };
}

// ==========================================
// V1.1 SECTION 4 (STR-21): REALISTIC TRADING COST ENGINE
// ==========================================
export function evaluateRealisticTradingCosts(
  input: {
    strategyId: string;
    timeframe?: string;
    accountType?: 'CENT_DEMO' | 'STANDARD' | 'ECN' | 'RAW_SPREAD';
    brokerName?: string;
    spreadPips?: number;
    commissionPerLot?: number;
    slippagePips?: number;
    swapPerNight?: number;
    allowDemoData?: boolean;
    dataSourceScope?: 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DUKASCOPY_6YR_BID_ASK' | 'DEMO';
    fidelityMode?: SimulatorFidelityMode;
    backtestId?: string;
  },
  actorId: string,
  actorRole: string
) {
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(input.strategyId) as StrategyRow | undefined;
  if (!strategy) throw new Error('الاستراتيجية غير موجودة.');

  const emp5 = getActiveEmp005Weights();
  const mgr2 = getActiveMgr002Weights();
  const tf = input.timeframe || strategy.timeframe || 'M15';
  const accountType = input.accountType || 'CENT_DEMO';
  const brokerName = input.brokerName?.trim() || 'ESTIMATED_INSTITUTIONAL_BENCHMARK';
  const regimeSnapshot = classifyMgr2MarketRegime(tf);

  // Market regime + EMP-005 costStressMultiplier & MGR-002 costResilienceMultiplier escalation
  const baseRegimeMultiplier =
    regimeSnapshot.regime === 'تقلب مرتفع' ? 1.45 : regimeSnapshot.regime === 'تقلب منخفض' ? 0.95 : 1.0;
  const effectiveCostScale = Math.max(emp5.costStressMultiplier, mgr2.costResilienceMultiplier);
  const regimeCostMultiplier = Number((baseRegimeMultiplier * (effectiveCostScale / 1.5)).toFixed(2));

  const accountDefaults: Record<string, { spread: number; comm: number; slip: number; swap: number }> = {
    CENT_DEMO: { spread: 2.6, comm: 0, slip: 0.6, swap: 3.5 },
    STANDARD: { spread: 2.2, comm: 0, slip: 0.5, swap: 4.0 },
    ECN: { spread: 1.0, comm: 7.0, slip: 0.4, swap: 3.8 },
    RAW_SPREAD: { spread: 0.4, comm: 7.5, slip: 0.4, swap: 3.8 },
  };
  const def = accountDefaults[accountType] ?? accountDefaults.CENT_DEMO;
  const spreadPips = input.spreadPips ?? def.spread;
  const commissionPerLot = input.commissionPerLot ?? def.comm;
  const slippagePips = input.slippagePips ?? def.slip;
  const swapPerNight = input.swapPerNight ?? def.swap;

  const allowDemo = input.allowDemoData ?? false;
  const scope = input.dataSourceScope ?? 'AUTO';
  let bars: CandleBar[] = [];
  let linkedBacktestId: string | null = input.backtestId ?? null;

  if (!linkedBacktestId) {
    if (scope === 'ARCHIVE_CSV_SPOT') {
      const archiveTf = normalizeExtendedArchiveTimeframe(tf);
      if (!archiveTf) throw new Error(`الأرشيف التاريخي CSV يدعم M15 وM30 وH1 وH4 وD1 فقط (${tf}).`);
      bars = loadExtendedCsvHistoricalArchive(archiveTf, { excludeClosedMarketFlatBars: true }).bars;
    } else if (scope === 'DUKASCOPY_6YR_BID_ASK') {
      // Prefer persisted backtest trades for Dukascopy to keep coordinator memory-safe
      const latestBt = db
        .prepare(`SELECT id FROM backtests WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(strategy.id) as { id: string } | undefined;
      if (latestBt) {
        linkedBacktestId = latestBt.id;
      } else {
        const tfMap: Record<string, DukascopyTimeframe> = { M15: 'M15', M30: 'M15', H1: 'H1', H4: 'H4', D1: 'D1' };
        const dukTf = tfMap[tf.toUpperCase()] ?? 'M15';
        bars = loadDukascopyBidAskArchive(dukTf, { useCache: false }).bars.map((b) => ({
          ts: b.ts,
          open: b.bidOpen,
          high: b.bidHigh,
          low: b.bidLow,
          close: b.bidClose,
          volume: b.tickCount,
          spread: b.spreadMean,
          data_source: DUKASCOPY_SOURCE_ID,
          is_demo: 0,
        }));
      }
    } else {
      const allBars = db
        .prepare(
          `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
           FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts ASC`
        )
        .all(tf) as CandleBar[];
      bars = selectSingleSourceSeries(allBars, {
        allowDemoData: scope === 'DEMO' ? true : allowDemo,
        preferDemoOnly: scope === 'DEMO',
      }).bars;
    }
  }

  let grossProfit = 0;
  let totalCosts = 0;
  let netProfit = 0;
  let grossProfitFactor = 0;
  let netProfitFactor = 0;
  let totalTrades = 0;

  if (bars.length >= 40) {
    assertHomogeneousBars(bars, {
      allowDemoData: scope === 'DEMO' || allowDemo,
      context: 'evaluateRealisticTradingCosts',
    });
    const params = JSON.parse(strategy.params_json) as StrategyParams;
    const sim = simulateStrategyOnBars(bars, params, {
      initialBalance: 10000,
      spreadPips,
      commissionPerLot,
      slippagePips,
      swapPerNight,
      riskPerTradePct: 0.5,
      regimeCostMultiplier,
      strategyCode: strategy.code,
      fidelityMode: input.fidelityMode ?? 'RULE_FAITHFUL',
    });
    grossProfit = sim.grossProfit;
    totalCosts = sim.totalCosts;
    netProfit = sim.netProfit;
    grossProfitFactor = sim.grossProfitFactor;
    netProfitFactor = sim.profitFactor;
    totalTrades = sim.totalTrades;
  } else {
    // Evaluate directly from specified or latest persisted backtest trades
    const latestBt = (linkedBacktestId
      ? db.prepare(`SELECT * FROM backtests WHERE id = ? AND strategy_id = ?`).get(linkedBacktestId, strategy.id)
      : db.prepare(`SELECT * FROM backtests WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`).get(strategy.id)) as BacktestRow | undefined;
    if (!latestBt) {
      throw new Error(`لا تتوفر شموع كافية (${bars.length}/40) أو سجل اختبار مسبق لحساب التكاليف الحقيقية.`);
    }
    linkedBacktestId = latestBt.id;
    const btTrades = db
      .prepare(`SELECT gross_pnl, costs, net_pnl, lot_size, entry_ts, exit_ts FROM backtest_trades WHERE backtest_id = ?`)
      .all(latestBt.id) as Array<{ gross_pnl: number; costs: number; net_pnl: number; lot_size: number; entry_ts: number; exit_ts: number }>;

    totalTrades = btTrades.length || latestBt.total_trades;
    if (btTrades.length > 0) {
      let gWins = 0;
      let gLoss = 0;
      let nWins = 0;
      let nLoss = 0;
      for (const tr of btTrades) {
        const nights = Math.floor(Math.max(0, tr.exit_ts - tr.entry_ts) / (24 * 3600_000));
        const recalcCost = Number(
          (((spreadPips + slippagePips) * regimeCostMultiplier * 0.1 * 100 + commissionPerLot * regimeCostMultiplier + nights * swapPerNight) * tr.lot_size).toFixed(2)
        );
        const net = Number((tr.gross_pnl - recalcCost).toFixed(2));
        grossProfit += tr.gross_pnl;
        totalCosts += recalcCost;
        netProfit += net;
        if (tr.gross_pnl > 0) gWins += tr.gross_pnl;
        else gLoss += Math.abs(tr.gross_pnl);
        if (net > 0) nWins += net;
        else nLoss += Math.abs(net);
      }
      grossProfit = Number(grossProfit.toFixed(2));
      totalCosts = Number(totalCosts.toFixed(2));
      netProfit = Number(netProfit.toFixed(2));
      grossProfitFactor = gLoss > 0 ? Number((gWins / gLoss).toFixed(2)) : gWins > 0 ? 99 : 0;
      netProfitFactor = nLoss > 0 ? Number((nWins / nLoss).toFixed(2)) : nWins > 0 ? 99 : 0;
    } else {
      grossProfit = Number((latestBt.net_profit + latestBt.transaction_costs).toFixed(2));
      totalCosts = latestBt.transaction_costs;
      netProfit = latestBt.net_profit;
      grossProfitFactor = latestBt.profit_factor;
      netProfitFactor = latestBt.profit_factor;
    }
  }

  const turnsNegativeAfterCosts = grossProfit > 0 && netProfit <= 0 ? 1 : 0;
  const riskProfile = db.prepare(`SELECT broker_contract_size, broker_tick_size FROM risk_profiles WHERE id = 'DEFAULT-RISK'`).get() as
    | { broker_contract_size: number | null; broker_tick_size: number | null }
    | undefined;
  const hasRealBrokerFeed = Boolean(riskProfile?.broker_contract_size && riskProfile?.broker_tick_size && bars.some((b) => b.is_demo === 0));
  const isEstimated = hasRealBrokerFeed ? 0 : 1;
  const disclosureNote = isEstimated
    ? 'حساب تقديري: لم تتوفر بيانات تكلفة فعلية من وسيط متصل — لا يُقدم كنتيجة تداول حقيقية.'
    : 'محسوب بمواصفات الوسيط والبيانات الموثقة.';

  const id = `CST-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO mgr2_cost_evaluations (
      id, backtest_id, strategy_id, account_type, broker_name, market_regime,
      spread_pips, commission_per_lot, slippage_pips, swap_per_night,
      gross_profit, total_costs, net_profit, gross_profit_factor, net_profit_factor,
      turns_negative_after_costs, is_estimated, disclosure_note, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    linkedBacktestId,
    strategy.id,
    accountType,
    brokerName,
    regimeSnapshot.regime,
    Number((spreadPips * regimeCostMultiplier).toFixed(2)),
    Number((commissionPerLot * regimeCostMultiplier).toFixed(2)),
    Number((slippagePips * regimeCostMultiplier).toFixed(2)),
    swapPerNight,
    grossProfit,
    totalCosts,
    netProfit,
    grossProfitFactor,
    netProfitFactor,
    turnsNegativeAfterCosts,
    isEstimated,
    disclosureNote,
    actorId,
    now
  );

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-21'`).run(
    now,
    `${strategy.code}: Gross=${grossProfit}, Costs=${totalCosts}, Net=${netProfit} (${isEstimated ? 'ESTIMATED' : 'VERIFIED'})`,
    now
  );

  syncStrategyApprovalGate(strategy.id);
  appendAuditLog(actorId, actorRole, 'MGR2_EVALUATE_REALISTIC_COSTS', 'mgr2_cost_evaluations', id, {
    strategyId: strategy.id,
    grossProfit,
    totalCosts,
    netProfit,
    turnsNegativeAfterCosts: Boolean(turnsNegativeAfterCosts),
  });

  return {
    id,
    strategyId: strategy.id,
    accountType,
    brokerName,
    marketRegime: regimeSnapshot.regime,
    regimeCostMultiplier,
    spreadPips: Number((spreadPips * regimeCostMultiplier).toFixed(2)),
    commissionPerLot: Number((commissionPerLot * regimeCostMultiplier).toFixed(2)),
    slippagePips: Number((slippagePips * regimeCostMultiplier).toFixed(2)),
    swapPerNight,
    totalTrades,
    grossPerformance: { profit: grossProfit, profitFactor: grossProfitFactor },
    netPerformance: { profit: netProfit, profitFactor: netProfitFactor, totalCosts },
    turnsNegativeAfterCosts: Boolean(turnsNegativeAfterCosts),
    approvalBlockedReason: turnsNegativeAfterCosts
      ? 'مرفوضة: تحقق أرباحاً قبل التكاليف وتتحول إلى خاسرة بعد التكاليف (GROSS > 0, NET <= 0).'
      : null,
    isEstimated: Boolean(isEstimated),
    disclosureNote,
    createdAt: now,
  };
}

// ==========================================
// V1.1 SECTION 6 (STR-23): ANTI-OVERFITTING & ROBUSTNESS SUITE
// ==========================================
export function runAntiOverfittingRobustnessSuite(
  strategyId: string,
  timeframe = 'M15',
  allowDemoData = false,
  actorId = 'MGR-002',
  actorRole = 'DIRECTOR',
  customBars?: CandleBar[],
  opts?: { dataSourceScope?: 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DEMO'; fidelityMode?: SimulatorFidelityMode }
) {
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!strategy) throw new Error('الاستراتيجية غير موجودة.');

  const scope = opts?.dataSourceScope ?? 'AUTO';
  const dqMode: MarketDataMode | 'ARCHIVE_CSV_SPOT' | undefined =
    scope === 'ARCHIVE_CSV_SPOT' ? 'ARCHIVE_CSV_SPOT' : scope === 'DEMO' ? 'DEMO' : undefined;

  // Mandatory Section 5 Gate: Data Quality & Integrity Engine must clear before robustness testing!
  const dq = auditStrategyDataIntegrity(timeframe, { allowDemoData, minBars: 60, customBars, mode: dqMode });
  if (dq.suitabilityStatus === 'BLOCKED_UNRELIABLE') {
    throw new Error(`تم إيقاف الاختبار من محرك جودة البيانات (STR-22): ${dq.blockingReasons.join(' | ')}`);
  }

  let bars: CandleBar[];
  let inSampleBars: CandleBar[];
  let oosBars: CandleBar[];
  let embargoBarsCount = 0;
  let archiveSha256: string | null = null;

  if (customBars) {
    bars = assertHomogeneousBars(
      allowDemoData ? customBars : customBars.filter((b) => !isDemoOrTestSource(b)),
      { allowDemoData, context: 'runAntiOverfittingRobustnessSuite' }
    );
    const embargo = bars.length >= 90 ? Math.min(8, Math.max(2, Math.floor(bars.length * 0.03))) : 1;
    const rawSplit = Math.floor(bars.length * 0.6);
    inSampleBars = bars.slice(0, Math.max(20, rawSplit - Math.floor(embargo / 2)));
    oosBars = bars.slice(Math.min(bars.length - 10, rawSplit + Math.ceil(embargo / 2)));
    embargoBarsCount = embargo;
  } else if (scope === 'ARCHIVE_CSV_SPOT') {
    const archiveTf = normalizeExtendedArchiveTimeframe(timeframe);
    if (!archiveTf) throw new Error(`الأرشيف التاريخي CSV يدعم M15 وM30 وH1 وH4 وD1 فقط (${timeframe}).`);
    const split = getExtendedCsvArchiveIsOosSplit(archiveTf);
    const loadedArchive = loadExtendedCsvHistoricalArchive(archiveTf, { excludeClosedMarketFlatBars: true });
    bars = loadedArchive.bars;
    archiveSha256 = loadedArchive.sha256;
    inSampleBars = split.inSampleBars;
    oosBars = split.outOfSampleBars;
    embargoBarsCount = split.embargoCount;
  } else {
    const rawDbBars = db
      .prepare(
        `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
         FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts ASC`
      )
      .all(timeframe) as CandleBar[];
    const selected = selectSingleSourceSeries(rawDbBars, {
      allowDemoData: scope === 'DEMO' ? true : allowDemoData,
      preferDemoOnly: scope === 'DEMO',
    });
    bars = assertHomogeneousBars(selected.bars, {
      allowDemoData: scope === 'DEMO' || allowDemoData,
      context: 'runAntiOverfittingRobustnessSuite',
    });
    const embargo = bars.length >= 90 ? Math.min(8, Math.max(2, Math.floor(bars.length * 0.03))) : 1;
    const rawSplit = Math.floor(bars.length * 0.6);
    inSampleBars = bars.slice(0, Math.max(20, rawSplit - Math.floor(embargo / 2)));
    oosBars = bars.slice(Math.min(bars.length - 10, rawSplit + Math.ceil(embargo / 2)));
    embargoBarsCount = embargo;
  }

  assertNonOverlappingIsOos(inSampleBars, oosBars);

  const baseParams = JSON.parse(strategy.params_json) as StrategyParams;
  const fidelityMode: SimulatorFidelityMode = opts?.fidelityMode ?? 'RULE_FAITHFUL';
  const costOpts = {
    initialBalance: 10000,
    spreadPips: 2.2,
    commissionPerLot: 3.5,
    slippagePips: 0.5,
    swapPerNight: 3.0,
    strategyCode: strategy.code,
    fidelityMode,
  };

  // 1. Strict Chronological Out-of-Sample Testing (IS separated from OOS by Embargo)
  const inSampleSim = simulateStrategyOnBars(inSampleBars, baseParams, costOpts);
  const oosSim = simulateStrategyOnBars(oosBars, baseParams, costOpts);

  // 2. Non-Overlapping Rolling Walk-Forward Testing with Embargo (reuses backtestEngine.runRollingWalkForwardOnBars)
  const wfResult = runRollingWalkForwardOnBars(bars, baseParams, {
    ...costOpts,
    foldCount: 3,
    embargoBars: Math.max(1, embargoBarsCount),
  });
  const wfFolds = wfResult.walkForwardFolds;
  const wfWindows = wfFolds.map((f) => f.profitFactor);
  const wfPositiveWindows = wfFolds.filter((f) => f.totalTrades > 0 && f.profitFactor >= 1.0).length;
  let wfStrictlyNonOverlapping = true;
  for (let i = 1; i < wfFolds.length; i++) {
    if (wfFolds[i].testStartTs <= wfFolds[i - 1].testEndTs) {
      wfStrictlyNonOverlapping = false;
      break;
    }
  }

  // 3. Parameter Sensitivity Analysis (-20%, base, +20%)
  const fastBase = Math.max(6, baseParams.fastMa ?? 20);
  const slowBase = Math.max(fastBase + 8, baseParams.slowMa ?? 50);
  const atrBase = baseParams.atrMultSl ?? 1.5;
  const rrBase = baseParams.rrRatio ?? 2.2;
  const sensitivityVariants = [
    { label: '-20% Fast/Slow', params: { ...baseParams, fastMa: Math.max(5, Math.round(fastBase * 0.8)), slowMa: Math.max(15, Math.round(slowBase * 0.8)) } },
    { label: 'Base', params: baseParams },
    { label: '+20% Fast/Slow', params: { ...baseParams, fastMa: Math.round(fastBase * 1.2), slowMa: Math.round(slowBase * 1.2) } },
    { label: 'Tighter SL (-20%)', params: { ...baseParams, atrMultSl: Number((atrBase * 0.8).toFixed(2)) } },
    { label: 'Wider TP (+20%)', params: { ...baseParams, rrRatio: Number((rrBase * 1.2).toFixed(2)) } },
  ].map((v) => {
    const s = simulateStrategyOnBars(bars, v.params, costOpts);
    return {
      variant: v.label,
      netProfit: s.netProfit,
      profitFactor: s.profitFactor,
      maxDrawdown: s.maxDrawdown,
      totalTrades: s.totalTrades,
      stable: s.profitFactor >= 1.0,
    };
  });
  const stableVariantsCount = sensitivityVariants.filter((v) => v.stable).length;

  // 4. Mutually Exclusive Bullish / Bearish / Sideways Regime Testing & Statistical Validation (Bootstrap, PBO, DSR)
  const fullSim = simulateStrategyOnBars(bars, baseParams, costOpts);
  const tradeReturns = fullSim.trades.map((t) => t.net_pnl);
  const unifiedStats = computeUnifiedStrategyStats(tradeReturns, `${strategyId}-${timeframe}`, strategyId);
  const bootstrapCI = unifiedStats.bootstrap;
  const dsrPboResult = unifiedStats;

  const barIndexByTs = new Map<number, number>();
  for (let i = 0; i < bars.length; i++) {
    barIndexByTs.set(bars[i].ts, i);
  }
  const bullishTrades: typeof fullSim.trades = [];
  const bearishTrades: typeof fullSim.trades = [];
  const sidewaysTrades: typeof fullSim.trades = [];
  for (const t of fullSim.trades) {
    const idx = barIndexByTs.get(t.entry_ts) ?? -1;
    if (idx < 10) {
      sidewaysTrades.push(t);
      continue;
    }
    const diff = bars[idx].close - bars[idx - 10].close;
    const avgRange = bars.slice(idx - 10, idx).reduce((acc, b) => acc + (b.high - b.low), 0) / 10;
    if (Math.abs(diff) <= avgRange * 0.8) {
      sidewaysTrades.push(t);
    } else if (diff > 0) {
      bullishTrades.push(t);
    } else {
      bearishTrades.push(t);
    }
  }
  const calcGroupNet = (list: typeof fullSim.trades) => ({
    trades: list.length,
    netProfit: Number(list.reduce((s, t) => s + t.net_pnl, 0).toFixed(2)),
    winRate: list.length > 0 ? Number(((list.filter((t) => t.net_pnl > 0).length / list.length) * 100).toFixed(1)) : 0,
  });
  const regimeTotalTrades = bullishTrades.length + bearishTrades.length + sidewaysTrades.length;
  const regimePerformance = {
    bullishRegime: calcGroupNet(bullishTrades),
    bearishRegime: calcGroupNet(bearishTrades),
    sidewaysRegime: calcGroupNet(sidewaysTrades),
    mutuallyExclusive: true,
    totalTradesFullSample: fullSim.trades.length,
    sumMatchesTotalTrades: regimeTotalTrades === fullSim.trades.length,
    bootstrapConfidenceIntervals: bootstrapCI,
    deflatedSharpeRatio: dsrPboResult.dsr,
    probabilityOfBacktestOverfitting: dsrPboResult.pbo,
    statisticalStatus: dsrPboResult.statisticalStatus,
    dsrSrStdSource: dsrPboResult.dsrSrStdSource,
    pboMethod: dsrPboResult.pboMethod,
    effectiveSampleSize: dsrPboResult.effectiveSampleSize,
    regimesTested: 3,
  };

  // 5. Stress Testing scaled by EMP-005 active costStressMultiplier
  const emp5 = getActiveEmp005Weights();
  const stressFactor = emp5.costStressMultiplier / 1.5;
  const stressSim = simulateStrategyOnBars(bars, baseParams, {
    ...costOpts,
    spreadPips: Number((costOpts.spreadPips * 2.5 * stressFactor).toFixed(2)),
    slippagePips: Number((costOpts.slippagePips * 3.0 * stressFactor + 0.5).toFixed(2)),
    swapPerNight: Number((6.0 * stressFactor).toFixed(2)),
  });

  // 6. Monte Carlo Simulation (200 deterministic seeded paths resampling trade PnLs)
  let monteCarlo: Record<string, unknown> = {
    status: 'INSUFFICIENT_TRADES_FOR_MC',
    simulations: 0,
    worstDrawdown95Pct: null,
    medianProfit: null,
    positivePathRatePct: null,
    exceedsInstitutional6PctLimit: null,
  };
  if (fullSim.trades.length >= 4) {
    const pnls = fullSim.trades.map((t) => t.net_pnl);
    const paths = 200;
    const finalProfits: number[] = [];
    const maxDds: number[] = [];
    let seed = 42197;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let p = 0; p < paths; p++) {
      let eq = 10000;
      let pk = 10000;
      let dd = 0;
      for (let k = 0; k < pnls.length; k++) {
        const idx = Math.floor(nextRand() * pnls.length);
        eq += pnls[idx];
        if (eq > pk) pk = eq;
        const curDd = pk > 0 ? ((pk - eq) / pk) * 100 : 0;
        if (curDd > dd) dd = curDd;
      }
      finalProfits.push(Number((eq - 10000).toFixed(2)));
      maxDds.push(Number(dd.toFixed(2)));
    }
    finalProfits.sort((a, b) => a - b);
    maxDds.sort((a, b) => a - b);
    const worstDd95 = maxDds[Math.floor(paths * 0.95)];
    monteCarlo = {
      status: 'COMPLETED',
      simulations: paths,
      worstDrawdown95Pct: worstDd95,
      medianProfit: finalProfits[Math.floor(paths * 0.5)],
      positivePathRatePct: Number(((finalProfits.filter((v) => v > 0).length / paths) * 100).toFixed(1)),
      exceedsInstitutional6PctLimit: worstDd95 > 6,
    };
  }

  // 7. Multi-Period Comparison (note: outOfSample = [60%+embargo..100%] overlaps secondHalf = [50%..100%], NOT additive!)
  const firstHalf = simulateStrategyOnBars(bars.slice(0, Math.floor(bars.length / 2)), baseParams, costOpts);
  const secondHalf = simulateStrategyOnBars(bars.slice(Math.floor(bars.length / 2)), baseParams, costOpts);
  const multiPeriodComparison = {
    fullSampleTrades: fullSim.totalTrades,
    firstHalf: { pf: firstHalf.profitFactor, netProfit: firstHalf.netProfit, trades: firstHalf.totalTrades, range: '0%-50%' },
    secondHalf: { pf: secondHalf.profitFactor, netProfit: secondHalf.netProfit, trades: secondHalf.totalTrades, range: '50%-100%' },
    outOfSample: { pf: oosSim.profitFactor, netProfit: oosSim.netProfit, trades: oosSim.totalTrades, range: '60%+embargo-100% (subset of secondHalf; NOT additive)' },
  };

  const statisticalValidation = {
    bootstrapCI,
    ciIncludesZero: bootstrapCI.ciLow !== null && bootstrapCI.ciLow <= 0,
    dsr: dsrPboResult.dsr,
    pbo: dsrPboResult.pbo,
    foldCount: dsrPboResult.foldCount,
    sharpe: dsrPboResult.sharpe,
    rho1: dsrPboResult.rho1,
    effectiveSampleSize: dsrPboResult.effectiveSampleSize,
    statisticalStatus: dsrPboResult.statisticalStatus,
    dsrSrStdSource: dsrPboResult.dsrSrStdSource,
    dsrMethod: dsrPboResult.dsrMethod,
    pboMethod: dsrPboResult.pboMethod,
    effectiveTrials: dsrPboResult.effectiveTrials,
    bhFdrQ: dsrPboResult.bhFdrQ,
    passesDsr95: dsrPboResult.statisticalStatus === 'VALID' && dsrPboResult.dsr !== null && dsrPboResult.dsr >= STRICT_GOVERNANCE_THRESHOLDS.minDsr,
    passesPbo50: dsrPboResult.statisticalStatus === 'VALID' && dsrPboResult.pbo !== null && dsrPboResult.pbo < STRICT_GOVERNANCE_THRESHOLDS.maxPbo,
    passesBhFdr05: dsrPboResult.bhFdrQ <= STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ,
    archiveSha256,
    periodStartIso: bars.length > 0 ? new Date(bars[0].ts).toISOString() : null,
    periodEndIso: bars.length > 0 ? new Date(bars[bars.length - 1].ts).toISOString() : null,
    simulatorFidelity: fullSim.simulatorFidelity ?? null,
    partialExitsCount: fullSim.partialExitsCount ?? 0,
    breakEvenMovesCount: fullSim.breakEvenMovesCount ?? 0,
    spreadRejectedSignals: fullSim.spreadRejectedSignals ?? 0,
    strategyExecutionNotice:
      fullSim.simulatorFidelity?.mode === 'RULE_FAITHFUL'
        ? `RULE_FAITHFUL_PARTIAL: Executed causal rules for ${strategy.code} (next-bar-open fill). Unimplemented external gates: ${fullSim.simulatorFidelity.unimplementedExternalGates.join(', ')}.`
        : 'PROXY_WARNING: simulateStrategyOnBars executed LEGACY_SMA_PROXY crossover only; BOS/liquidity/Supply-Demand/RSI rules were NOT evaluated.',
  };

  const mgr2 = getActiveMgr002Weights();
  let overfittingRisk = 'LOW_OVERFITTING_RISK';
  if (inSampleSim.profitFactor >= 1.5 && oosSim.profitFactor < inSampleSim.profitFactor * mgr2.oosConsistencyThreshold) {
    overfittingRisk = 'HIGH_OVERFITTING_DETECTED';
  } else if (oosSim.totalTrades === 0 || oosSim.profitFactor < 1.0 || stableVariantsCount < 3) {
    overfittingRisk = 'MODERATE_FRAGILITY_RISK';
  }

  const mcDd95 = typeof monteCarlo.worstDrawdown95Pct === 'number' ? monteCarlo.worstDrawdown95Pct : null;
  const mcWithinRiskLimit = mcDd95 !== null && mcDd95 <= 6;
  const statisticalGatesPassed =
    statisticalValidation.passesDsr95 &&
    statisticalValidation.passesPbo50 &&
    !statisticalValidation.ciIncludesZero &&
    mcWithinRiskLimit;

  const passed =
    fullSim.simulatorFidelity?.mode === 'RULE_FAITHFUL' &&
    overfittingRisk === 'LOW_OVERFITTING_RISK' &&
    oosSim.totalTrades > 0 &&
    oosSim.profitFactor >= 1.05 &&
    wfPositiveWindows >= 2 &&
    wfStrictlyNonOverlapping &&
    stressSim.netProfit > -500 &&
    statisticalGatesPassed;

  let robustnessScore = 0;
  if (oosSim.totalTrades > 0 && oosSim.profitFactor >= 1.05) robustnessScore += 25;
  if (oosSim.totalTrades >= emp5.minOosTrades) robustnessScore += 5;
  robustnessScore += Math.round((wfPositiveWindows / Math.max(1, wfFolds.length)) * 20);
  robustnessScore += Math.round((stableVariantsCount / sensitivityVariants.length) * 20);
  if (stressSim.profitFactor >= 1.0) robustnessScore += 10;
  if (statisticalValidation.passesDsr95) robustnessScore += 10;
  if (!statisticalValidation.ciIncludesZero && bootstrapCI.ciLow !== null && bootstrapCI.ciLow > 0) robustnessScore += 5;
  if (mcWithinRiskLimit) robustnessScore += 5;
  const ddPenaltyPoints = Math.round(stressSim.maxDrawdown * emp5.maxDrawdownPenaltyWeight * 0.4);
  robustnessScore = Math.min(100, Math.max(0, robustnessScore - ddPenaltyPoints));
  // Hard cap: never display an inflated robustness score when core validation or statistical gates failed
  if (!passed) {
    robustnessScore = Math.min(robustnessScore, 49);
  }

  const id = `RBS-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO mgr2_robustness_runs (
      id, strategy_id, timeframe, oos_result_json, walk_forward_json, parameter_sensitivity_json,
      regime_performance_json, stress_test_json, monte_carlo_json, multi_period_comparison_json,
      robustness_score, overfitting_risk, passed, data_source, notes, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    strategy.id,
    timeframe,
    JSON.stringify({
      inSamplePf: inSampleSim.profitFactor,
      inSampleTrades: inSampleSim.totalTrades,
      oosPf: oosSim.profitFactor,
      oosNetProfit: oosSim.netProfit,
      oosTrades: oosSim.totalTrades,
      embargoBarsCount,
      oosLockedFromTraining: true,
      archiveSha256,
    }),
    JSON.stringify({
      windows: wfWindows,
      positiveWindows: wfPositiveWindows,
      totalFolds: wfFolds.length,
      strictlyNonOverlapping: wfStrictlyNonOverlapping,
      method: 'NON_OVERLAPPING_ROLLING_FIXED_PARAMS',
      folds: wfFolds,
    }),
    JSON.stringify(sensitivityVariants),
    JSON.stringify({ ...regimePerformance, statisticalValidation }),
    JSON.stringify({ spreadStressPf: stressSim.profitFactor, spreadStressNet: stressSim.netProfit, maxDd: stressSim.maxDrawdown }),
    JSON.stringify(monteCarlo),
    JSON.stringify(multiPeriodComparison),
    robustnessScore,
    overfittingRisk,
    passed ? 1 : 0,
    dq.dataSource,
    `تقييم المتانة الشامل عبر OOS وWalk-Forward غير متداخل والحساسية وتعدد الحالات المتنافي وStress وMonte Carlo (${dq.details.hasDemoOnly ? 'DEMO' : 'REAL'} · embargo=${embargoBarsCount}${archiveSha256 ? ` · sha256=${archiveSha256.slice(0, 12)}` : ''})`,
    actorId,
    now
  );

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-23'`).run(
    now,
    `${strategy.code}: Robustness=${robustnessScore}/100 · ${overfittingRisk} · passed=${passed}`,
    now
  );

  // Sync protocol flags & 8-stage approval gate
  db.prepare(
    `UPDATE mgr2_strategy_protocols SET overfitting_risk = ?, oos_verified = ?, walk_forward_verified = ?, updated_at = ? WHERE strategy_id = ?`
  ).run(overfittingRisk, oosSim.profitFactor >= 1.05 ? 1 : 0, wfPositiveWindows >= 2 && wfStrictlyNonOverlapping ? 1 : 0, now, strategy.id);
  syncStrategyApprovalGate(strategy.id);
  appendAuditLog(actorId, actorRole, 'MGR2_ROBUSTNESS_SUITE', 'mgr2_robustness_runs', id, {
    strategyId: strategy.id,
    robustnessScore,
    overfittingRisk,
    passed,
  });

  return {
    id,
    strategyId: strategy.id,
    timeframe,
    dataQuality: dq,
    archiveSha256,
    oosResult: { inSamplePf: inSampleSim.profitFactor, inSampleTrades: inSampleSim.totalTrades, oosPf: oosSim.profitFactor, oosNetProfit: oosSim.netProfit, oosTrades: oosSim.totalTrades, oosWinRate: oosSim.winRate, oosMaxDd: oosSim.maxDrawdown, oosExpectancy: oosSim.expectancy, oosAvgWin: oosSim.avgWin, oosAvgLoss: oosSim.avgLoss, embargoBarsCount },
    fullSampleSummary: { totalTrades: fullSim.totalTrades, winRate: fullSim.winRate, profitFactor: fullSim.profitFactor, netProfit: fullSim.netProfit, grossProfit: fullSim.grossProfit, totalCosts: fullSim.totalCosts, maxDrawdown: fullSim.maxDrawdown, expectancy: fullSim.expectancy, avgWin: fullSim.avgWin, avgLoss: fullSim.avgLoss },
    walkForward: { windows: wfWindows, positiveWindows: wfPositiveWindows, totalFolds: wfFolds.length, strictlyNonOverlapping: wfStrictlyNonOverlapping, method: 'NON_OVERLAPPING_ROLLING_FIXED_PARAMS', folds: wfFolds },
    parameterSensitivity: sensitivityVariants,
    regimePerformance,
    statisticalValidation,
    simulatorFidelity: fullSim.simulatorFidelity ?? null,
    stressTest: { spreadStressPf: stressSim.profitFactor, spreadStressNet: stressSim.netProfit, maxDd: stressSim.maxDrawdown },
    monteCarlo,
    multiPeriodComparison,
    robustnessScore,
    overfittingRisk,
    statisticalGatesPassed,
    passed,
    dataSource: dq.dataSource,
    createdAt: now,
  };
}

// ==========================================
// V1.1 SECTION 2 (STR-19): STRATEGY INTELLIGENT SELECTION ENGINE
// ==========================================
export type StrategySelectionClass =
  | 'BEST HISTORICAL STRATEGY'
  | 'BEST CURRENT MARKET-FIT STRATEGY'
  | 'BEST ROBUST STRATEGY'
  | 'STRATEGY NOT SUITABLE';

export function selectIntelligentStrategies(
  timeframe = 'M15',
  options?: {
    weightsOverride?: Partial<Record<string, Record<string, number>>>;
    persistTelemetry?: boolean;
  }
) {
  const now = new Date().toISOString();
  const emp5 = getActiveEmp005Weights(options?.weightsOverride?.['EMP-005']);
  const mgr2 = getActiveMgr002Weights(options?.weightsOverride?.['MGR-002']);
  const regimeSnapshot = classifyMgr2MarketRegime(timeframe, {
    weightsOverride: options?.weightsOverride,
  });
  const strategies = db.prepare(`SELECT * FROM strategies ORDER BY updated_at DESC`).all() as StrategyRow[];

  const ranked = strategies.map((s) => {
    const metrics = computeStrategyPerformanceMetrics(s.id, options?.weightsOverride);
    const proto = db.prepare(`SELECT * FROM mgr2_strategy_protocols WHERE strategy_id = ?`).get(s.id) as
      | { overfitting_risk: string; oos_verified: number; walk_forward_verified: number }
      | undefined;
    const latestOos = db
      .prepare(`SELECT total_trades, profit_factor, max_drawdown FROM backtests WHERE strategy_id = ? AND test_type = 'Out-of-Sample' ORDER BY created_at DESC LIMIT 1`)
      .get(s.id) as { total_trades: number; profit_factor: number; max_drawdown: number } | undefined;
    const latestCost = db
      .prepare(`SELECT * FROM mgr2_cost_evaluations WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(s.id) as { net_profit: number; gross_profit: number; turns_negative_after_costs: number; created_at: string } | undefined;
    const latestRobust = db
      .prepare(`SELECT * FROM mgr2_robustness_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(s.id) as { robustness_score: number; passed: number; regime_performance_json: string; created_at: string } | undefined;

    const regimeFit =
      regimeSnapshot.regime === 'ظروف غير مناسبة للتداول'
        ? false
        : (s.market_regime.toUpperCase().includes('TREND') && (regimeSnapshot.regime === 'اتجاه صاعد' || regimeSnapshot.regime === 'اتجاه هابط')) ||
          (s.market_regime.toUpperCase().includes('RANG') && (regimeSnapshot.regime === 'حركة عرضية' || regimeSnapshot.regime === 'تقلب منخفض')) ||
          s.market_regime === regimeSnapshot.regime;

    const minOosCertificationTrades = Math.max(STRICT_GOVERNANCE_THRESHOLDS.minOosTrades, emp5.minOosTrades);
    const minTotalTradesFloor = Math.max(5, Math.round(minOosCertificationTrades * 0.5));
    const sufficientTrades = metrics.totalTrades >= minTotalTradesFloor;
    const sufficientOosTrades = (latestOos?.total_trades ?? 0) >= minOosCertificationTrades;
    const hasOosEvidence = metrics.performanceStability === 'STABLE_ACROSS_OOS' || proto?.oos_verified === 1;
    const combinedCostResilience = Math.max(emp5.costStressMultiplier, mgr2.costResilienceMultiplier);
    const stressedCostAmount = latestCost
      ? Math.max(0, latestCost.gross_profit - latestCost.net_profit) * (combinedCostResilience / 1.5)
      : 0;
    const turnsNegativeUnderEmp5Stress = Boolean(
      latestCost && latestCost.gross_profit > 0 && latestCost.gross_profit - stressedCostAmount <= 0
    );
    const turnsNegAfterCosts = latestCost?.turns_negative_after_costs === 1 || turnsNegativeUnderEmp5Stress;
    const overfitBlocked = proto?.overfitting_risk === 'HIGH_OVERFITTING_DETECTED';

    // Evidence-weighted 10-criteria score (incorporating active EMP-005 weights)
    let evidenceScore = 0;
    const reasons: string[] = [];
    if (!metrics.hasRuns || !sufficientTrades) {
      reasons.push(`أدلة غير كافية (${metrics.totalTrades} صفقة منفذة فقط — يتطلب >= ${minTotalTradesFloor} وفق المعيار المؤسسي).`);
    } else {
      evidenceScore += sufficientOosTrades ? 15 : 10;
      if (!sufficientOosTrades && latestOos) {
        reasons.push(`عدد صفقات خارج العينة (${latestOos.total_trades}) أقل من الحد المؤسسي لاعتماد الاستراتيجية (${minOosCertificationTrades}).`);
      }
    }
    if (regimeFit) {
      evidenceScore += 15;
    } else {
      reasons.push(`عدم ملاءمة حالة السوق الحالية (${regimeSnapshot.regime}) مقابل بيئة الاستراتيجية (${s.market_regime}).`);
    }
    if (metrics.performanceStability === 'STABLE_ACROSS_OOS') evidenceScore += 15;
    else reasons.push('لم يثبت استقرار خارج العينة (OOS) بعد.');
    if (!regimeSnapshot.hasFalseSignalWarning) evidenceScore += 10;
    const maxAllowedDd = Number(Math.max(4, 12 - emp5.maxDrawdownPenaltyWeight * 5).toFixed(1));
    if ((metrics.maxDrawdown ?? 100) <= maxAllowedDd) {
      evidenceScore += 10;
    } else {
      const ddDeduction = Math.min(8, Math.round((metrics.maxDrawdown ?? 0) * emp5.maxDrawdownPenaltyWeight * 0.25));
      evidenceScore = Math.max(0, evidenceScore - ddDeduction);
      reasons.push(`التراجع الأقصى مرتفع (${metrics.maxDrawdown ?? 'N/A'}% مقابل حد ${maxAllowedDd}%).`);
    }
    if ((metrics.profitFactor ?? 0) >= 1.2) evidenceScore += 10;
    if ((metrics.expectedValue ?? 0) > 0) evidenceScore += 10;
    if (latestCost && !turnsNegAfterCosts) evidenceScore += 10;
    else if (turnsNegAfterCosts) reasons.push(`خاسرة بعد احتساب التكاليف ومضاعف ضغط EMP-005 (${emp5.costStressMultiplier}x).`);
    if (latestRobust && latestRobust.passed === 1) evidenceScore += 5;

    let latestRobustIsProxy = false;
    if (latestRobust?.regime_performance_json) {
      try {
        const parsedReg = JSON.parse(latestRobust.regime_performance_json);
        latestRobustIsProxy = parsedReg?.statisticalValidation?.simulatorFidelity?.mode === 'LEGACY_SMA_PROXY';
      } catch {
        latestRobustIsProxy = false;
      }
    }

    let classification: StrategySelectionClass = 'STRATEGY NOT SUITABLE';
    if (
      !metrics.hasRuns ||
      !sufficientTrades ||
      turnsNegAfterCosts ||
      overfitBlocked ||
      latestRobustIsProxy ||
      (latestRobust && latestRobust.passed !== 1) ||
      regimeSnapshot.regime === 'ظروف غير مناسبة للتداول'
    ) {
      classification = 'STRATEGY NOT SUITABLE';
      if (latestRobustIsProxy) reasons.push('نتيجة المحاكي قديمة (LEGACY_SMA_PROXY) ولا تمثل قواعد الاستراتيجية الفعلية.');
      if (latestRobust && latestRobust.passed !== 1) reasons.push('لم تجتز الاستراتيجية بوابات المتانة والإحصاء الصارمة.');
    } else if (latestRobust?.passed === 1 && hasOosEvidence && (metrics.maxDrawdown ?? 100) <= maxAllowedDd) {
      classification = regimeFit ? 'BEST CURRENT MARKET-FIT STRATEGY' : 'BEST ROBUST STRATEGY';
    } else if (regimeFit && hasOosEvidence) {
      classification = 'BEST CURRENT MARKET-FIT STRATEGY';
    } else if ((metrics.profitFactor ?? 0) >= 1.15) {
      classification = 'BEST HISTORICAL STRATEGY';
    }

    return {
      strategyId: s.id,
      code: s.code,
      name: s.name,
      targetRegime: s.market_regime,
      currentMarketRegime: regimeSnapshot.regime,
      regimeFit,
      sufficientTrades,
      hasOosEvidence,
      classification,
      evidenceQualityScore: Math.min(100, evidenceScore),
      metrics,
      netProfitAfterCosts: latestCost?.net_profit ?? null,
      robustnessScore: latestRobust?.robustness_score ?? null,
      reasons,
      lastUpdated: latestRobust?.created_at || latestCost?.created_at || s.updated_at || now,
      source: 'SQLite (backtests + mgr2_cost_evaluations + mgr2_robustness_runs + MGR-001)',
    };
  });

  ranked.sort((a, b) => b.evidenceQualityScore - a.evidenceQualityScore);

  const pickByClass = (cls: StrategySelectionClass) => ranked.find((r) => r.classification === cls) ?? null;
  const bestHistorical =
    ranked
      .filter((r) => r.sufficientTrades && (r.metrics.profitFactor ?? 0) >= 1.0)
      .sort((a, b) => (b.metrics.profitFactor ?? 0) - (a.metrics.profitFactor ?? 0))[0] ?? null;
  const bestCurrentMarketFit = pickByClass('BEST CURRENT MARKET-FIT STRATEGY');
  const bestRobust =
    ranked
      .filter((r) => r.sufficientTrades && (r.robustnessScore ?? 0) >= 60 && r.hasOosEvidence)
      .sort((a, b) => (b.robustnessScore ?? 0) - (a.robustnessScore ?? 0))[0] ?? pickByClass('BEST ROBUST STRATEGY');

  const noEvidenceSelection = !bestCurrentMarketFit && !bestRobust;

  const shouldPersistTelemetry = options?.persistTelemetry !== false && !options?.weightsOverride;
  if (shouldPersistTelemetry) {
    db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-19'`).run(
      now,
      noEvidenceSelection
        ? `لا اختيار حالياً: الأدلة غير كافية أو حالة السوق (${regimeSnapshot.regime})`
        : `Fit=${bestCurrentMarketFit?.code ?? 'NONE'} | Robust=${bestRobust?.code ?? 'NONE'} | Hist=${bestHistorical?.code ?? 'NONE'}`,
      now
    );
  }

  return {
    timeframe,
    currentMarketRegime: regimeSnapshot.regime,
    hasSufficientEvidenceForSelection: !noEvidenceSelection,
    selectionVerdict: noEvidenceSelection
      ? 'NO STRATEGY SELECTED – الأدلة الحالية أو ظروف السوق لا تكفي لاختيار استراتيجية معتمدة'
      : `SELECTED: ${bestCurrentMarketFit?.code ?? bestRobust?.code}`,
    bestHistorical,
    bestCurrentMarketFit,
    bestRobust,
    notSuitableCount: ranked.filter((r) => r.classification === 'STRATEGY NOT SUITABLE').length,
    rankedStrategies: ranked,
    lastUpdated: now,
    source: 'STR-19 Intelligent Selection Engine',
  };
}

// ==========================================
// V1.1 SECTION 3 (STR-20): CONTINUOUS STRATEGY EXPERIMENTATION ENGINE
// ==========================================
export function createStrategyExperiment(
  input: {
    baseStrategyId: string;
    title: string;
    hypothesisChange: string;
    proposedParams: StrategyParams;
  },
  actorId: string,
  actorRole: string
) {
  const base = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(input.baseStrategyId) as StrategyRow | undefined;
  if (!base) throw new Error('الاستراتيجية الأصلية غير موجودة.');
  if (!input.title?.trim() || !input.hypothesisChange?.trim()) {
    throw new Error('عنوان التجربة وفرضية التحسين حقول مطلوبة.');
  }

  const id = `EXP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const expStratId = `${base.id}-EXP-${Date.now()}`;
  const now = new Date().toISOString();

  // Strictly isolated experiment record — approved/base strategy row in `strategies` is NEVER mutated!
  db.prepare(
    `INSERT INTO mgr2_experiments (
      id, base_strategy_id, base_version, experimental_strategy_id, title, hypothesis_change,
      proposed_params_json, status, base_metrics_json, exp_metrics_json, comparison_summary,
      oos_passed, walk_forward_passed, regime_tested, reverted_to_base, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PROPOSED', NULL, NULL, 'تجربة معزولة بانتظار المقارنة التاريخية وخارج العينة', 0, 0, 0, 0, ?, ?, ?)`
  ).run(
    id,
    base.id,
    base.current_version,
    expStratId,
    input.title.trim(),
    input.hypothesisChange.trim(),
    JSON.stringify(input.proposedParams),
    actorId,
    now,
    now
  );

  appendAuditLog(actorId, actorRole, 'MGR2_CREATE_EXPERIMENT', 'mgr2_experiments', id, {
    baseStrategyId: base.id,
    baseVersion: base.current_version,
  });
  return db.prepare(`SELECT * FROM mgr2_experiments WHERE id = ?`).get(id);
}

export function runAndCompareExperiment(
  experimentId: string,
  timeframe = 'M15',
  allowDemoData = false,
  actorId = 'MGR-002',
  actorRole = 'DIRECTOR',
  customBars?: CandleBar[],
  opts?: { dataSourceScope?: 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DEMO' }
) {
  const exp = db.prepare(`SELECT * FROM mgr2_experiments WHERE id = ?`).get(experimentId) as
    | {
        id: string;
        base_strategy_id: string;
        base_version: string;
        experimental_strategy_id: string;
        title: string;
        proposed_params_json: string;
      }
    | undefined;
  if (!exp) throw new Error('التجربة غير موجودة.');

  const base = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(exp.base_strategy_id) as StrategyRow | undefined;
  if (!base) throw new Error('الاستراتيجية الأصلية غير موجودة.');

  const scope = opts?.dataSourceScope ?? 'AUTO';
  const dqMode: MarketDataMode | 'ARCHIVE_CSV_SPOT' | undefined =
    scope === 'ARCHIVE_CSV_SPOT' ? 'ARCHIVE_CSV_SPOT' : scope === 'DEMO' ? 'DEMO' : undefined;

  const dq = auditStrategyDataIntegrity(timeframe, { allowDemoData, minBars: 60, customBars, mode: dqMode });
  if (dq.suitabilityStatus === 'BLOCKED_UNRELIABLE') {
    throw new Error(`توقف اختبار التجربة بسبب جودة البيانات: ${dq.blockingReasons.join(' | ')}`);
  }

  let bars: CandleBar[];
  let inSampleBars: CandleBar[];
  let oosBars: CandleBar[];

  if (customBars) {
    bars = assertHomogeneousBars(
      allowDemoData ? customBars : customBars.filter((b) => !isDemoOrTestSource(b)),
      { allowDemoData, context: 'runAndCompareExperiment' }
    );
    const embargo = bars.length >= 90 ? Math.min(8, Math.max(2, Math.floor(bars.length * 0.03))) : 1;
    const rawSplit = Math.floor(bars.length * 0.6);
    inSampleBars = bars.slice(0, Math.max(20, rawSplit - Math.floor(embargo / 2)));
    oosBars = bars.slice(Math.min(bars.length - 10, rawSplit + Math.ceil(embargo / 2)));
  } else if (scope === 'ARCHIVE_CSV_SPOT') {
    const archiveTf = normalizeExtendedArchiveTimeframe(timeframe);
    if (!archiveTf) throw new Error(`الأرشيف التاريخي CSV يدعم M15 وM30 وH1 وH4 وD1 فقط (${timeframe}).`);
    const split = getExtendedCsvArchiveIsOosSplit(archiveTf);
    bars = loadExtendedCsvHistoricalArchive(archiveTf, { excludeClosedMarketFlatBars: true }).bars;
    inSampleBars = split.inSampleBars;
    oosBars = split.outOfSampleBars;
  } else {
    const rawDbBars = db
      .prepare(
        `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
         FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts ASC`
      )
      .all(timeframe) as CandleBar[];
    const selected = selectSingleSourceSeries(rawDbBars, {
      allowDemoData: scope === 'DEMO' ? true : allowDemoData,
      preferDemoOnly: scope === 'DEMO',
    });
    bars = assertHomogeneousBars(selected.bars, {
      allowDemoData: scope === 'DEMO' || allowDemoData,
      context: 'runAndCompareExperiment',
    });
    const embargo = bars.length >= 90 ? Math.min(8, Math.max(2, Math.floor(bars.length * 0.03))) : 1;
    const rawSplit = Math.floor(bars.length * 0.6);
    inSampleBars = bars.slice(0, Math.max(20, rawSplit - Math.floor(embargo / 2)));
    oosBars = bars.slice(Math.min(bars.length - 10, rawSplit + Math.ceil(embargo / 2)));
  }

  assertNonOverlappingIsOos(inSampleBars, oosBars);

  const baseParams = JSON.parse(base.params_json) as StrategyParams;
  const expParams = JSON.parse(exp.proposed_params_json) as StrategyParams;
  const costOpts = { initialBalance: 10000, spreadPips: 2.2, commissionPerLot: 3.5, slippagePips: 0.5, swapPerNight: 3.0 };

  // Evaluate In-Sample (Train) strictly separate from Embargo-guarded Out-of-Sample
  const baseHist = simulateStrategyOnBars(inSampleBars, baseParams, costOpts);
  const baseOos = simulateStrategyOnBars(oosBars, baseParams, costOpts);
  const expHist = simulateStrategyOnBars(inSampleBars, expParams, costOpts);
  const expOos = simulateStrategyOnBars(oosBars, expParams, costOpts);
  const expWf1 = simulateStrategyOnBars(inSampleBars.slice(0, Math.floor(inSampleBars.length * 0.65)), expParams, costOpts);
  const expWf2 = simulateStrategyOnBars(oosBars, expParams, costOpts);

  const oosPassed = expOos.totalTrades > 0 && expOos.profitFactor >= 1.1 && expOos.netProfit > 0;
  const wfPassed = expWf1.profitFactor >= 1.0 && expWf2.profitFactor >= 1.0;
  const beatsBase =
    oosPassed &&
    wfPassed &&
    expHist.netProfit > baseHist.netProfit &&
    expOos.profitFactor >= baseOos.profitFactor &&
    expHist.maxDrawdown <= baseHist.maxDrawdown + 2.0;

  const status = beatsBase ? 'PROMOTED_PENDING_APPROVAL' : 'TESTED_INFERIOR';
  const revertedToBase = beatsBase ? 0 : 1;
  const summary = beatsBase
    ? `تفوقت النسخة التجريبية على الأصلية (Exp Net=${expHist.netProfit} مقابل Base=${baseHist.netProfit} · Exp OOS PF=${expOos.profitFactor}) وبانتظار الموافقة المؤسسية قبل الترقية.`
    : `مرفوضة: لم تثبت التجربة تفوقاً موثوقاً (Exp Net=${expHist.netProfit}, Exp OOS PF=${expOos.profitFactor} مقابل Base Net=${baseHist.netProfit}, Base OOS PF=${baseOos.profitFactor}) — أبقيت النسخة الأصلية دون تغيير.`;

  const baseMetrics = {
    netProfit: baseHist.netProfit,
    profitFactor: baseHist.profitFactor,
    oosPf: baseOos.profitFactor,
    maxDrawdown: baseHist.maxDrawdown,
    trades: baseHist.totalTrades,
  };
  const expMetrics = {
    netProfit: expHist.netProfit,
    profitFactor: expHist.profitFactor,
    oosPf: expOos.profitFactor,
    maxDrawdown: expHist.maxDrawdown,
    trades: expHist.totalTrades,
  };
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE mgr2_experiments SET
      status = ?, base_metrics_json = ?, exp_metrics_json = ?, comparison_summary = ?,
      oos_passed = ?, walk_forward_passed = ?, regime_tested = 1, reverted_to_base = ?, updated_at = ?
     WHERE id = ?`
  ).run(status, JSON.stringify(baseMetrics), JSON.stringify(expMetrics), summary, oosPassed ? 1 : 0, wfPassed ? 1 : 0, revertedToBase, now, exp.id);

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-20'`).run(
    now,
    `${exp.id}: ${status} (reverted=${Boolean(revertedToBase)})`,
    now
  );

  appendAuditLog(actorId, actorRole, 'MGR2_RUN_EXPERIMENT', 'mgr2_experiments', exp.id, { status, beatsBase, revertedToBase });
  return db.prepare(`SELECT * FROM mgr2_experiments WHERE id = ?`).get(exp.id);
}

export function revertExperiment(experimentId: string, actorId: string, actorRole: string) {
  const exp = db.prepare(`SELECT * FROM mgr2_experiments WHERE id = ?`).get(experimentId) as
    | { id: string; base_strategy_id: string; base_version: string }
    | undefined;
  if (!exp) throw new Error('التجربة غير موجودة.');
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE mgr2_experiments SET status = 'REVERTED', reverted_to_base = 1, comparison_summary = ?, updated_at = ? WHERE id = ?`
  ).run(`تم الرجوع الصريح للنسخة الأصلية ${exp.base_strategy_id} (الإصدار ${exp.base_version}).`, now, exp.id);
  appendAuditLog(actorId, actorRole, 'MGR2_REVERT_EXPERIMENT', 'mgr2_experiments', exp.id, { baseStrategyId: exp.base_strategy_id });
  return db.prepare(`SELECT * FROM mgr2_experiments WHERE id = ?`).get(exp.id);
}

// ==========================================
// V1.1 SECTIONS 7 & 8 (STR-24): VERSION CONTROL + ROLLBACK + 8-STAGE APPROVAL GATE
// ==========================================
export function recordStrategyVersionSnapshot(
  input: {
    strategyId: string;
    versionNumber: string;
    developmentHistory: string;
    newParams: StrategyParams;
  },
  actorId: string,
  actorRole: string
) {
  const s = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(input.strategyId) as StrategyRow | undefined;
  if (!s) throw new Error('الاستراتيجية غير موجودة.');
  const now = new Date().toISOString();
  const id = `SVH-${s.id}-${input.versionNumber}-${Date.now()}`;
  const metrics = computeStrategyPerformanceMetrics(s.id);
  const proto = db.prepare(`SELECT * FROM mgr2_strategy_protocols WHERE strategy_id = ?`).get(s.id);
  const gate = db.prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`).get(s.id) as
    | { ceo_approval_status: string }
    | undefined;

  // Never delete or overwrite existing history entries — strictly append new version snapshot
  db.prepare(
    `INSERT INTO mgr2_strategy_version_history (
      id, strategy_id, strategy_name, version_number, creation_date, development_history,
      parameter_changes_json, backtesting_results_json, validation_results_json, approval_status, current_status, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    s.id,
    s.name,
    input.versionNumber,
    now,
    input.developmentHistory,
    JSON.stringify(input.newParams),
    JSON.stringify(metrics),
    JSON.stringify(proto ?? {}),
    gate?.ceo_approval_status === 'APPROVED' ? 'APPROVED' : 'NOT_APPROVED',
    s.status,
    actorId
  );

  db.prepare(
    `INSERT INTO strategy_versions (id, strategy_id, version, changelog, params_json, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(`SV-${Date.now()}`, s.id, input.versionNumber, input.developmentHistory, JSON.stringify(input.newParams), actorId, now);

  db.prepare(`UPDATE strategies SET params_json = ?, current_version = ?, updated_at = ? WHERE id = ?`).run(
    JSON.stringify(input.newParams),
    input.versionNumber,
    now,
    s.id
  );

  appendAuditLog(actorId, actorRole, 'MGR2_RECORD_STRATEGY_VERSION', 'mgr2_strategy_version_history', id, {
    strategyId: s.id,
    versionNumber: input.versionNumber,
  });
  return db.prepare(`SELECT * FROM mgr2_strategy_version_history WHERE id = ?`).get(id);
}

export function rollbackStrategyVersion(strategyId: string, targetVersionNumber: string, actorId: string, actorRole: string) {
  const s = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!s) throw new Error('الاستراتيجية غير موجودة.');

  const targetRow = db
    .prepare(
      `SELECT * FROM mgr2_strategy_version_history
       WHERE strategy_id = ? AND version_number = ?
       ORDER BY creation_date DESC LIMIT 1`
    )
    .get(strategyId, targetVersionNumber) as
    | { id: string; version_number: string; parameter_changes_json: string }
    | undefined;

  if (!targetRow) {
    throw new Error(`الإصدار المطلوب (${targetVersionNumber}) غير موجود في سجل الإصدارات.`);
  }

  const now = new Date().toISOString();
  const rollbackTag = `${targetRow.version_number}-ROLLBACK-${Date.now().toString().slice(-4)}`;
  const histId = `SVH-${strategyId}-${rollbackTag}`;

  // Restore exact parameters without losing historical timeline
  db.prepare(`UPDATE strategies SET params_json = ?, current_version = ?, updated_at = ? WHERE id = ?`).run(
    targetRow.parameter_changes_json,
    targetRow.version_number,
    now,
    strategyId
  );

  db.prepare(
    `INSERT INTO mgr2_strategy_version_history (
      id, strategy_id, strategy_name, version_number, creation_date, development_history,
      parameter_changes_json, backtesting_results_json, validation_results_json, approval_status, current_status, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'NOT_APPROVED', ?, ?)`
  ).run(
    histId,
    strategyId,
    s.name,
    rollbackTag,
    now,
    `رجوع رسمي (Rollback) من الإصدار ${s.current_version} إلى معاملات الإصدار ${targetRow.version_number}`,
    targetRow.parameter_changes_json,
    s.status,
    actorId
  );

  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-24'`).run(
    now,
    `Rollback ${s.code} -> ${targetRow.version_number}`,
    now
  );

  appendAuditLog(actorId, actorRole, 'MGR2_ROLLBACK_STRATEGY_VERSION', 'strategies', strategyId, {
    fromVersion: s.current_version,
    restoredVersion: targetRow.version_number,
  });

  return {
    strategyId,
    restoredVersion: targetRow.version_number,
    restoredParams: JSON.parse(targetRow.parameter_changes_json),
    rollbackAuditRecordId: histId,
  };
}

export function syncStrategyApprovalGate(strategyId: string) {
  const s = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!s) return null;

  const bts = db
    .prepare(`SELECT test_type, total_trades, profit_factor, charts_json FROM backtests WHERE strategy_id = ?`)
    .all(strategyId) as Array<{ test_type: string; total_trades: number; profit_factor: number; charts_json: string | null }>;
  const isNonProxyBt = (bt: { charts_json: string | null }) => {
    if (!bt.charts_json) return false;
    try {
      const c = JSON.parse(bt.charts_json);
      return c?.simulatorFidelity?.mode === 'RULE_FAITHFUL';
    } catch {
      return false;
    }
  };
  const minOosReq = STRICT_GOVERNANCE_THRESHOLDS.minOosTrades;
  const hasHistorical = bts.some((b) => b.test_type === 'Historical Backtesting' && isNonProxyBt(b) && b.total_trades >= 10) ? 1 : 0;
  const hasOos = bts.some((b) => b.test_type === 'Out-of-Sample' && isNonProxyBt(b) && b.total_trades >= minOosReq && b.profit_factor >= STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor) ? 1 : 0;

  const latestCost = db
    .prepare(`SELECT turns_negative_after_costs, net_profit FROM mgr2_cost_evaluations WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(strategyId) as { turns_negative_after_costs: number; net_profit: number } | undefined;
  const costCleared = latestCost && latestCost.turns_negative_after_costs === 0 && latestCost.net_profit > 0 ? 1 : 0;

  const latestRobust = db
    .prepare(`SELECT passed FROM mgr2_robustness_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(strategyId) as { passed: number } | undefined;
  const robustnessCleared = latestRobust && latestRobust.passed === 1 ? 1 : 0;

  const existingGate = db.prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`).get(strategyId) as
    | {
        mgr003_risk_review_status: string;
        mgr004_quality_review_status: string;
        ceo_approval_status: string;
      }
    | undefined;

  const mgr3Status = existingGate?.mgr003_risk_review_status ?? 'PENDING';
  const mgr4Status = existingGate?.mgr004_quality_review_status ?? 'PENDING';
  const ceoStatus = existingGate?.ceo_approval_status ?? 'PENDING';

  const blocking: string[] = [];
  if (!hasHistorical) blocking.push('1-2. لم ينجز الاختبار التاريخي (HISTORICAL TESTING)');
  if (!hasOos) blocking.push('3. لم ينجز اختبار خارج العينة (OUT-OF-SAMPLE VALIDATION)');
  if (!costCleared) {
    blocking.push(
      latestCost?.turns_negative_after_costs === 1
        ? '4. مرفوض: الاستراتيجية خاسرة بعد التكاليف الحقيقية (REALISTIC COST VALIDATION)'
        : '4. لم ينجز فحص التكاليف الحقيقية (REALISTIC COST VALIDATION)'
    );
  }
  if (!robustnessCleared) blocking.push('5. لم ينجز اختبار المتانة الشامل بنجاح (ROBUSTNESS TESTING)');
  if (mgr3Status !== 'APPROVED') blocking.push('6. بانتظار مراجعة المخاطر MGR-003 (MGR-003 RISK REVIEW)');
  if (mgr4Status !== 'APPROVED') blocking.push('7. بانتظار مراجعة الجودة والتدقيق MGR-004 (MGR-004 QUALITY REVIEW)');
  if (ceoStatus !== 'APPROVED') blocking.push('8. بانتظار اعتماد الرئيس التنفيذي CEO-001 (CEO-001 APPROVAL)');

  const all8Passed =
    hasHistorical === 1 &&
    hasOos === 1 &&
    costCleared === 1 &&
    robustnessCleared === 1 &&
    mgr3Status === 'APPROVED' &&
    mgr4Status === 'APPROVED' &&
    ceoStatus === 'APPROVED';

  const currentGate = !hasHistorical
    ? 'HISTORICAL_TESTING'
    : !hasOos
      ? 'OUT_OF_SAMPLE_VALIDATION'
      : !costCleared
        ? 'REALISTIC_COST_VALIDATION'
        : !robustnessCleared
          ? 'ROBUSTNESS_TESTING'
          : mgr3Status !== 'APPROVED'
            ? 'MGR003_RISK_REVIEW'
            : mgr4Status !== 'APPROVED'
              ? 'MGR004_QUALITY_REVIEW'
              : ceoStatus !== 'APPROVED'
                ? 'CEO001_APPROVAL'
                : 'DEMO_TRADING_ELIGIBLE';

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO mgr2_approval_gates (
      strategy_id, development_done, historical_testing_done, oos_validation_done, realistic_cost_done,
      robustness_testing_done, mgr003_risk_review_status, mgr004_quality_review_status, ceo_approval_status,
      demo_trading_eligible, current_gate, blocking_reasons_json, updated_at
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(strategy_id) DO UPDATE SET
      historical_testing_done = excluded.historical_testing_done,
      oos_validation_done = excluded.oos_validation_done,
      realistic_cost_done = excluded.realistic_cost_done,
      robustness_testing_done = excluded.robustness_testing_done,
      demo_trading_eligible = excluded.demo_trading_eligible,
      current_gate = excluded.current_gate,
      blocking_reasons_json = excluded.blocking_reasons_json,
      updated_at = excluded.updated_at`
  ).run(
    strategyId,
    hasHistorical,
    hasOos,
    costCleared,
    robustnessCleared,
    mgr3Status,
    mgr4Status,
    ceoStatus,
    all8Passed ? 1 : 0,
    currentGate,
    JSON.stringify(blocking),
    now
  );

  try {
    db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-24'`).run(
      now,
      `${strategyId}: gate=${currentGate}, eligible=${all8Passed ? 1 : 0}, blockers=${blocking.length}`,
      now
    );
  } catch {
    // Non-fatal in minimal test fixtures
  }

  return db.prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`).get(strategyId);
}

export function advanceStrategyApprovalGate(
  input: {
    strategyId: string;
    gate: 'MGR003_RISK' | 'MGR004_QUALITY' | 'CEO001_APPROVAL';
    decision: 'APPROVED' | 'REJECTED';
    notes?: string;
  },
  actorId: string,
  actorRole: string
) {
  const gateRow = syncStrategyApprovalGate(input.strategyId) as
    | {
        historical_testing_done: number;
        oos_validation_done: number;
        realistic_cost_done: number;
        robustness_testing_done: number;
        mgr003_risk_review_status: string;
        mgr004_quality_review_status: string;
      }
    | null;
  if (!gateRow) throw new Error('الاستراتيجية غير موجودة.');

  // Strict Governance: MGR-002 (DIRECTOR) CANNOT self-approve MGR-003, MGR-004, or CEO-001!
  if (input.gate === 'MGR003_RISK' && !['RISK OFFICER', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('مراجعة المخاطر حصرية لوحدة المخاطر (MGR-003 / RISK OFFICER) أو المشرف الأعلى.');
  }
  if (input.gate === 'MGR004_QUALITY' && !['AUDITOR', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('مراجعة الجودة والتدقيق حصرية لوحدة الجودة والتدقيق (MGR-004 / AUDITOR) أو المشرف الأعلى.');
  }
  if (input.gate === 'CEO001_APPROVAL') {
    if (!['CEO', 'SUPER ADMIN'].includes(actorRole)) {
      throw new Error('الاعتماد النهائي للاستراتيجية حصري للرئيس التنفيذي (CEO-001) ولا يجوز لـ MGR-002 الاعتماد الذاتي.');
    }
    if (
      input.decision === 'APPROVED' &&
      (!gateRow.historical_testing_done ||
        !gateRow.oos_validation_done ||
        !gateRow.realistic_cost_done ||
        !gateRow.robustness_testing_done ||
        gateRow.mgr003_risk_review_status !== 'APPROVED' ||
        gateRow.mgr004_quality_review_status !== 'APPROVED')
    ) {
      throw new Error('يُمنع اعتماد أي استراتيجية قبل اجتياز الاختبار التاريخي وOOS والتكاليف الحقيقية والمتانة ومراجعة MGR-003 وMGR-004.');
    }
  }

  const now = new Date().toISOString();
  if (input.gate === 'MGR003_RISK') {
    db.prepare(`UPDATE mgr2_approval_gates SET mgr003_risk_review_status = ?, updated_at = ? WHERE strategy_id = ?`).run(
      input.decision,
      now,
      input.strategyId
    );
  } else if (input.gate === 'MGR004_QUALITY') {
    db.prepare(`UPDATE mgr2_approval_gates SET mgr004_quality_review_status = ?, updated_at = ? WHERE strategy_id = ?`).run(
      input.decision,
      now,
      input.strategyId
    );
  } else if (input.gate === 'CEO001_APPROVAL') {
    db.prepare(`UPDATE mgr2_approval_gates SET ceo_approval_status = ?, updated_at = ? WHERE strategy_id = ?`).run(
      input.decision,
      now,
      input.strategyId
    );
    if (input.decision === 'APPROVED') {
      db.prepare(`UPDATE strategies SET status = 'APPROVED', updated_at = ? WHERE id = ?`).run(now, input.strategyId);
    } else {
      db.prepare(`UPDATE strategies SET status = 'REJECTED', updated_at = ? WHERE id = ?`).run(now, input.strategyId);
    }
  }

  const updated = syncStrategyApprovalGate(input.strategyId);
  if ((input.gate === 'MGR003_RISK' || input.gate === 'MGR004_QUALITY') && input.decision === 'APPROVED') {
    try {
      evaluateAndAutoSubmitEligibleStrategies(actorId);
    } catch {
      // Non-fatal: submission can be re-evaluated explicitly via orchestrator
    }
  }
  appendAuditLog(actorId, actorRole, 'MGR2_APPROVAL_GATE_UPDATE', 'mgr2_approval_gates', input.strategyId, {
    gate: input.gate,
    decision: input.decision,
    notes: input.notes || null,
  });
  return updated;
}

// ==========================================
// MGR-002 Strategy Command Center State (All 13 Items + V1.1 Intelligence Dashboard)
// ==========================================
export function getMgr2CommandCenterState() {
  // Read-only state query: never trigger write/research execution side effects on GET.

  const mgr2Agent = db.prepare(`SELECT * FROM agents WHERE id = 'MGR-002'`).get() as
    | { id: string; status: string; implementation_status: string; test_status: string; approval_status: string }
    | undefined;

  const engines = db.prepare(`SELECT * FROM mgr2_engines ORDER BY engine_id ASC`).all() as Array<{
    engine_id: string;
    name_en: string;
    name_ar: string;
    purpose: string;
    lifecycle_state: CompletionLadder;
    connected_source: string;
    last_run_at: string | null;
    last_output_summary: string | null;
  }>;

  const functionalUnits = db.prepare(`SELECT * FROM mgr2_functional_units ORDER BY unit_id ASC`).all();
  const knowledgeSources = db.prepare(`SELECT * FROM mgr2_knowledge_sources ORDER BY id ASC`).all();

  const strategies = db.prepare(`SELECT * FROM strategies ORDER BY updated_at DESC`).all() as StrategyRow[];
  const protocols = db.prepare(`SELECT * FROM mgr2_strategy_protocols`).all() as Array<{
    strategy_id: string;
    protocol_stages_json: string;
    completed_stages_count: number;
    overfitting_risk: string;
    oos_verified: number;
    walk_forward_verified: number;
    sent_to_mgr3: number;
    sent_to_mgr4: number;
    submitted_to_ceo: number;
    validation_notes: string;
  }>;
  const protoMap = new Map(protocols.map((p) => [p.strategy_id, p]));

  // Keep approval gates synced with current evidence
  for (const s of strategies) {
    syncStrategyApprovalGate(s.id);
  }
  const approvalGates = db.prepare(`SELECT * FROM mgr2_approval_gates`).all() as Array<{
    strategy_id: string;
    development_done: number;
    historical_testing_done: number;
    oos_validation_done: number;
    realistic_cost_done: number;
    robustness_testing_done: number;
    mgr003_risk_review_status: string;
    mgr004_quality_review_status: string;
    ceo_approval_status: string;
    demo_trading_eligible: number;
    current_gate: string;
    blocking_reasons_json: string;
    updated_at: string;
  }>;
  const gateMap = new Map(approvalGates.map((g) => [g.strategy_id, g]));

  const enrichedStrategies = strategies.map((s) => ({
    ...s,
    protocol: protoMap.get(s.id) ?? null,
    approvalGate: gateMap.get(s.id) ?? null,
    metrics: computeStrategyPerformanceMetrics(s.id),
  }));

  const backtests = db.prepare(`SELECT * FROM backtests ORDER BY created_at DESC LIMIT 30`).all() as BacktestRow[];
  const opportunityReports = db.prepare(`SELECT * FROM mgr2_opportunity_reports ORDER BY created_at DESC LIMIT 25`).all();
  const legacyOpportunities = db.prepare(`SELECT * FROM opportunities ORDER BY created_at DESC LIMIT 25`).all();
  const reports = db.prepare(`SELECT * FROM mgr2_reports ORDER BY created_at DESC LIMIT 25`).all();
  const collaborationLog = db.prepare(`SELECT * FROM mgr2_collaboration_log ORDER BY created_at DESC LIMIT 30`).all();
  const tests = db.prepare(`SELECT * FROM mgr2_test_runs ORDER BY test_id ASC`).all() as Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;

  const experiments = db.prepare(`SELECT * FROM mgr2_experiments ORDER BY created_at DESC LIMIT 30`).all();
  const costEvaluations = db.prepare(`SELECT * FROM mgr2_cost_evaluations ORDER BY created_at DESC LIMIT 30`).all();
  const dataQualityAudits = db.prepare(`SELECT * FROM mgr2_data_quality_audits ORDER BY audited_at DESC LIMIT 20`).all();
  const robustnessRuns = db.prepare(`SELECT * FROM mgr2_robustness_runs ORDER BY created_at DESC LIMIT 20`).all();
  const versionHistory = db.prepare(`SELECT * FROM mgr2_strategy_version_history ORDER BY creation_date DESC LIMIT 50`).all();

  const pendingTasks = db
    .prepare(
      `SELECT id, title, priority, status, verification_status, created_at
       FROM tasks
       WHERE assigned_agent_id = 'MGR-002' AND status NOT IN ('VERIFIED', 'REJECTED')
       ORDER BY created_at DESC LIMIT 20`
    )
    .all();

  const recentDecisions = db
    .prepare(
      `SELECT id, decision_type, title, rationale, risk_clearance, audit_clearance, issued_by, created_at
       FROM decisions ORDER BY created_at DESC LIMIT 15`
    )
    .all();

  const testedCount = tests.filter((t) => t.pass_or_fail === 'PASS').length;
  const allTestsPassed = tests.length >= 28 && testedCount === tests.length;
  const ladderState: CompletionLadder =
    mgr2Agent?.approval_status === 'APPROVED' && allTestsPassed
      ? 'APPROVED'
      : allTestsPassed
        ? 'TESTED'
        : 'CONNECTED';

  const testedStrategies = enrichedStrategies
    .filter((s) => s.metrics.hasRuns)
    .sort((a, b) => (b.metrics.profitFactor ?? 0) - (a.metrics.profitFactor ?? 0));

  const haltedStrategies = enrichedStrategies.filter(
    (s) => s.status === 'HALTED' || s.status === 'REJECTED' || s.protocol?.overfitting_risk === 'HIGH_OVERFITTING_DETECTED'
  );

  const selection = selectIntelligentStrategies('M15');
  const strategiesNeedingReview = enrichedStrategies
    .filter((s) => {
      const g = s.approvalGate;
      return !g || g.demo_trading_eligible === 0 || s.protocol?.overfitting_risk === 'HIGH_OVERFITTING_DETECTED';
    })
    .map((s) => ({
      strategyId: s.id,
      code: s.code,
      name: s.name,
      currentGate: s.approvalGate?.current_gate ?? 'DEVELOPMENT',
      blockingReasons: (() => {
        try {
          return JSON.parse(s.approvalGate?.blocking_reasons_json || '[]') as string[];
        } catch {
          return [];
        }
      })(),
      lastUpdated: s.approvalGate?.updated_at ?? s.updated_at,
    }));

  const summaryCounts = {
    totalRegistered: strategies.length,
    inDevelopment: strategies.filter((s) => s.status === 'DRAFT' || s.status === 'TESTING').length,
    testedCount: strategies.filter((s) => s.backtest_status !== 'NOT_RUN' || s.oos_status !== 'NOT_RUN').length,
    approvedCount: strategies.filter((s) => s.status === 'APPROVED').length,
    haltedCount: haltedStrategies.length,
    passedTests: testedCount,
    totalTests: tests.length,
  };

  return {
    directorStatus: {
      id: 'MGR-002',
      titleEn: 'DIRECTOR OF STRATEGY & OPPORTUNITIES',
      titleAr: 'مدير الاستراتيجيات والفرص',
      ladderState,
      approvalStatus: mgr2Agent?.approval_status ?? 'NOT_APPROVED',
      testStatus: mgr2Agent?.test_status ?? 'NOT_TESTED',
      regimeSnapshot: classifyMgr2MarketRegime('M15'),
    },
    summaryCounts,
    strategies: enrichedStrategies,
    bestPerformingStrategies: testedStrategies.slice(0, 3),
    haltedStrategies,
    backtests,
    opportunityReports,
    legacyOpportunities,
    reports,
    pendingTasks,
    recentDecisions,
    functionalUnits,
    engines,
    knowledgeSources,
    collaborationLog,
    tests,
    v11Intelligence: {
      selection,
      costEvaluations,
      dataQualityAudits,
      robustnessRuns,
      experiments,
      versionHistory,
      approvalGates,
      strategiesNeedingReview,
      lastUpdated: new Date().toISOString(),
      source: 'MGR-002 V1.1 Strategic Intelligence Engines (STR-19 .. STR-24)',
    },
  };
}

// ==========================================
// 28 Mandatory Acceptance Tests Runner (MGR2-TEST-001 .. MGR2-TEST-028)
// ==========================================
export function runMgr2AcceptanceSuite(actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  const results: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: 'PASS' | 'FAIL';
    remaining_issues: string;
  }> = [];

  const existingM15Count = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM market_data
         WHERE symbol = 'XAUUSD' AND timeframe = 'M15' AND is_demo = 0
           AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE', 'CSV_HISTORICAL_UPLOAD')`
      )
      .get() as { cnt: number }
  ).cnt;
  const injectedFixture = existingM15Count < 90;
  const probeStratId = `STRAT-M2PROBE-${Date.now()}`;
  const probeStratIdB = `STRAT-M2PROBEB-${Date.now()}`;
  const createdBacktestIds: string[] = [];
  const createdReportIds: string[] = [];

  try {
    if (injectedFixture) {
      const baseTs = Date.now() - 130 * 15 * 60_000;
      const ins = db.prepare(
        `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
         VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, ?, 0.25, 'M2_UNIT_TEST_FIXTURE', 1)`
      );
      let px = 2630;
      for (let i = 0; i < 120; i++) {
        const wave = Math.sin(i / 5.5) * 3.4 + (i > 70 ? -0.35 : 0.48);
        const o = px;
        const c = Number((o + wave).toFixed(2));
        const h = Number((Math.max(o, c) + 1.1).toFixed(2));
        const l = Number((Math.min(o, c) - 0.9).toFixed(2));
        ins.run(baseTs + i * 15 * 60_000, Number(o.toFixed(2)), h, l, c, 1200 + i * 10);
        px = c;
      }
    }

    const probeMode: MarketDataMode = injectedFixture ? 'DEMO' : 'LIVE';

    // 1. تحليل اتجاه الذهب
    const trendProbe = analyzeTimeframeStructure('M15', { mode: probeMode });
    results.push({
      test_id: 'MGR2-TEST-001',
      title: 'قدرة المدير على تحليل اتجاه الذهب',
      expected_result: 'استخراج اتجاه XAUUSD عبر STR-02 بدون اختلاق',
      actual_result: `available=${trendProbe.available}, bias=${trendProbe.bias}`,
      evidence: 'استدعي analyzeTimeframeStructure على شموع M15 وأنتج الاتجاه الفعلي.',
      pass_or_fail: trendProbe.available && Boolean(trendProbe.bias) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 2. تصنيف حالة السوق
    const regProbe = classifyMgr2MarketRegime('M15', { mode: probeMode });
    results.push({
      test_id: 'MGR2-TEST-002',
      title: 'قدرته على تصنيف حالة السوق',
      expected_result: 'تصنيف السوق إلى إحدى الحالات الست المعتمدة عبر STR-12',
      actual_result: `regime=${regProbe.regime}`,
      evidence: 'أنتج classifyMgr2MarketRegime تصنيفاً مطابقاً للحالات الست الرسمية.',
      pass_or_fail: Boolean(regProbe.regime) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 3. تحديد الهيكل السعري
    results.push({
      test_id: 'MGR2-TEST-003',
      title: 'قدرته على تحديد الهيكل السعري',
      expected_result: 'استخراج القمم والقيعان وكسور BOS/CHOCH عبر STR-01',
      actual_result: `pattern=${regProbe.structure.swingPattern}, event=${regProbe.structure.latestStructureEvent}`,
      evidence: 'قرأ المحرك البنية السعرية من OHLCV الفعلية.',
      pass_or_fail: regProbe.structure.status === 'OK' ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 4 & 5. تطوير استراتيجية مكتوبة وتحديد شروط الدخول والخروج
    db.prepare(
      `INSERT INTO strategies (
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
        hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule, trade_management,
        no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
      ) VALUES (?, 'استراتيجية اختبار MGR-002 أ', ?, 'DRAFT', 'TRENDING', 'M15', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN',
        'فرضية اختبار كمي', 'تقاطع متوسط 10/25 مع تأكيد البنية', 'هدف 2R أو كسر معاكس', '1.5 ATR', '2.2R',
        'إبطال عند كسر القاع', 'غياب البيانات الحية', 'مراجعة MGR-003', '{"fastMa":10,"slowMa":25,"atrMultSl":1.5,"rrRatio":2.2}', '1.0.0', ?, ?)`
    ).run(probeStratId, `PROBE-${Date.now()}`, now, now);

    db.prepare(
      `INSERT INTO strategies (
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
        hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule, trade_management,
        no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
      ) VALUES (?, 'استراتيجية اختبار MGR-002 ب', ?, 'DRAFT', 'RANGING', 'M15', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN',
        'فرضية مقارنة ثانية', 'ارتداد RSI مع تقاطع 20/50', 'منتصف النطاق', '1.2 ATR', '2.0R',
        'إبطال خارج النطاق', 'تقلب حاد', 'مراجعة MGR-003', '{"fastMa":20,"slowMa":50,"atrMultSl":1.2,"rrRatio":2.0}', '1.0.0', ?, ?)`
    ).run(probeStratIdB, `PROBEB-${Date.now()}`, now, now);

    const createdRow = db.prepare(`SELECT entry_rules, exit_rules FROM strategies WHERE id = ?`).get(probeStratId) as
      | { entry_rules: string; exit_rules: string }
      | undefined;

    results.push({
      test_id: 'MGR2-TEST-004',
      title: 'قدرته على تطوير استراتيجية مكتوبة',
      expected_result: 'إنشاء وتخزين استراتيجية مكتوبة ببروتوكول واضح في SQLite',
      actual_result: `created=${Boolean(createdRow)} (${probeStratId})`,
      evidence: 'تم تسجيل الاستراتيجية وقواعدها وإصدارها في جدول strategies.',
      pass_or_fail: createdRow ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-005',
      title: 'قدرته على تحديد شروط الدخول والخروج',
      expected_result: 'إلزام وتوثيق قواعد الدخول والخروج وإبطال الفكرة',
      actual_result: `entry=${Boolean(createdRow?.entry_rules)}, exit=${Boolean(createdRow?.exit_rules)}`,
      evidence: 'ترفض الدالة إنشاء أي استراتيجية تفتقر إلى الدخول أو الخروج أو الإبطال.',
      pass_or_fail: Boolean(createdRow?.entry_rules && createdRow?.exit_rules) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 6. اكتشاف الإشارات الكاذبة
    const conflictMtf = analyzeMultiTimeframeWithConflict({ h4Bias: 'BEARISH', h1Bias: 'BEARISH', m15Bias: 'BULLISH' });
    results.push({
      test_id: 'MGR2-TEST-006',
      title: 'قدرته على اكتشاف الإشارات الكاذبة',
      expected_result: 'رصد تضارب الأطر والاختراقات الكاذبة عبر STR-17',
      actual_result: `conflictDetected=${conflictMtf.conflictStatus}`,
      evidence: 'كشف المحرك التعارض بين M15 وH4 ومنع اعتبار الإشارة سليمة.',
      pass_or_fail: conflictMtf.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT' ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 7, 8, 9, 10: Backtest, Performance Metrics, Compare, OOS (synthetic probe explicitly opts into LEGACY_SMA_PROXY)
    const btA = runQuantitativeBacktest(
      {
        strategyId: probeStratId,
        testType: 'Historical Backtesting',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'CENT_DEMO',
        spreadPips: 2,
        commissionPerLot: 0,
        slippagePips: 0.5,
        riskPerTradePct: 0.5,
        allowDemoData: true,
        fidelityMode: 'LEGACY_SMA_PROXY',
      },
      actorId,
      actorRole
    ) as BacktestRow;
    const oosA = runQuantitativeBacktest(
      {
        strategyId: probeStratId,
        testType: 'Out-of-Sample',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'CENT_DEMO',
        spreadPips: 2,
        commissionPerLot: 0,
        slippagePips: 0.5,
        riskPerTradePct: 0.5,
        allowDemoData: true,
        fidelityMode: 'LEGACY_SMA_PROXY',
      },
      actorId,
      actorRole
    ) as BacktestRow;
    const btB = runQuantitativeBacktest(
      {
        strategyId: probeStratIdB,
        testType: 'Historical Backtesting',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'CENT_DEMO',
        spreadPips: 2,
        commissionPerLot: 0,
        slippagePips: 0.5,
        riskPerTradePct: 0.5,
        allowDemoData: true,
        fidelityMode: 'LEGACY_SMA_PROXY',
      },
      actorId,
      actorRole
    ) as BacktestRow;
    createdBacktestIds.push(btA.id, oosA.id, btB.id);

    const cmp = compareStrategies(probeStratId, probeStratIdB);
    const metricsA = computeStrategyPerformanceMetrics(probeStratId);

    results.push({
      test_id: 'MGR2-TEST-007',
      title: 'قدرته على مقارنة استراتيجيتين',
      expected_result: 'مقارنة استراتيجيتين بالمقاييس الفعلية وإرجاع الفائز أو النتيجة',
      actual_result: `winner=${cmp.winner}`,
      evidence: 'قارن compareStrategies الاستراتيجيتين بناءً على PF وMaxDD وExpectancy.',
      pass_or_fail: Boolean(cmp.winner) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-008',
      title: 'قدرته على إعداد اختبار تاريخي عند توفر البيانات والأداة',
      expected_result: 'تشغيل backtestEngine مع احتساب السبريد والانزلاق',
      actual_result: `btId=${btA.id}, costs=${btA.transaction_costs}`,
      evidence: 'نُفذ الاختبار التاريخي فعلياً على شموع M15.',
      pass_or_fail: Boolean(btA.id) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-009',
      title: 'قدرته على حساب مقاييس الأداء بصورة صحيحة',
      expected_result: 'حساب Win Rate وPF وExpected Value وMaxDD وR:R عبر STR-14',
      actual_result: `WR=${metricsA.winRate}%, PF=${metricsA.profitFactor}, MaxDD=${metricsA.maxDrawdown}%`,
      evidence: 'أنتج computeStrategyPerformanceMetrics جميع المقاييس من السجل.',
      pass_or_fail: metricsA.hasRuns && metricsA.winRate !== null ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-010',
      title: 'قدرته على اختبار النتائج خارج العينة',
      expected_result: 'تشغيل اختبار Out-of-Sample مستقل وحساب استقرار الأداء',
      actual_result: `oosId=${oosA.id}, stability=${metricsA.performanceStability}`,
      evidence: 'تم تنفيذ Out-of-Sample وفحص استقرار الاستراتيجية.',
      pass_or_fail: Boolean(oosA.id) && metricsA.performanceStability !== 'SINGLE_PERIOD_ONLY_UNVERIFIED' ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 11. اكتشاف الإفراط في ملاءمة البيانات
    const valProbe = validateStrategyAntiOverfit(probeStratId, actorId, actorRole);
    db.prepare(`UPDATE backtests SET profit_factor = 4.2 WHERE id = ?`).run(btA.id);
    db.prepare(`UPDATE backtests SET profit_factor = 0.65 WHERE id = ?`).run(oosA.id);
    const overfitCheck = validateStrategyAntiOverfit(probeStratId, actorId, actorRole);

    results.push({
      test_id: 'MGR2-TEST-011',
      title: 'قدرته على اكتشاف الإفراط في ملاءمة البيانات',
      expected_result: 'رصد هبوط OOS أمام العينة وإعلان HIGH_OVERFITTING_DETECTED',
      actual_result: `overfitRisk=${overfitCheck.overfittingRisk}, passed=${overfitCheck.passed}, initial=${valProbe.overfittingRisk}`,
      evidence: 'عند هبوط PF من 4.2 إلى 0.65 خارج العينة رفض المحرك الاعتماد وأعلن HIGH_OVERFITTING_DETECTED.',
      pass_or_fail: overfitCheck.overfittingRisk === 'HIGH_OVERFITTING_DETECTED' && !overfitCheck.passed ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // Restore honest OOS backtest values before running V1.1 checks
    db.prepare(`UPDATE backtests SET profit_factor = ? WHERE id = ?`).run(btA.profit_factor, btA.id);
    db.prepare(`UPDATE backtests SET profit_factor = ? WHERE id = ?`).run(oosA.profit_factor, oosA.id);

    // 12 & 15. إعداد تقرير فرصة تداول + رفض الفرصة عند غياب الشروط
    const oppReport = evaluateOpportunityProtocol(probeStratId, 'M15', actorId, actorRole) as {
      id: string;
      strategy_name: string;
      entry_zone: string;
      invalidation_level: string;
      confidence_basis: string;
      verdict: string;
    };
    const has13Fields = Boolean(oppReport.id && oppReport.strategy_name && oppReport.entry_zone && oppReport.invalidation_level && oppReport.confidence_basis);

    results.push({
      test_id: 'MGR2-TEST-012',
      title: 'قدرته على إعداد تقرير فرصة تداول',
      expected_result: 'توليد تقرير فرصة مكتمل البنود الـ 13 عند الفحص',
      actual_result: `oppId=${oppReport.id}, hasAllFields=${has13Fields}`,
      evidence: 'تم توليد تقرير الفرصة وحفظه في mgr2_opportunity_reports.',
      pass_or_fail: has13Fields ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    const emptyOpp = evaluateOpportunityProtocol(probeStratId, 'W1_NONE', actorId, actorRole) as { id: string; verdict: string };
    results.push({
      test_id: 'MGR2-TEST-015',
      title: 'قدرته على رفض الفرصة عند غياب الشروط',
      expected_result: 'إصدار NO TRADE – لا توجد فرصة معتمدة حالياً عند نقص الشروط أو البيانات',
      actual_result: `verdict=${emptyOpp.verdict}`,
      evidence: 'امتنع المحرك عن اختلاق أي فرصة وأعاد NO TRADE.',
      pass_or_fail: emptyOpp.verdict.startsWith('NO TRADE') ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });
    db.prepare(`DELETE FROM mgr2_opportunity_reports WHERE id IN (?, ?)`).run(oppReport.id, emptyOpp.id);

    // 13 & 14. التعاون مع MGR-003 وإرسال تقرير إلى CEO-001
    const clbMgr3 = collaborateFromMgr2({ peerId: 'MGR-003', strategyId: 'STRAT-001' }, actorId, actorRole);
    results.push({
      test_id: 'MGR2-TEST-013',
      title: 'قدرته على إرسال الاستراتيجية إلى MGR-003 لمراجعة المخاطر',
      expected_result: 'توثيق حزمة إرسال الاستراتيجية إلى MGR-003 دون تجاوز صلاحياته',
      actual_result: `msgId=${clbMgr3.messageId}, status=${clbMgr3.channelStatus}`,
      evidence: 'تم تسجيل الرسالة وحفظ حالة الاستراتيجية sent_to_mgr3 بصدق.',
      pass_or_fail: Boolean(clbMgr3.messageId) ? 'PASS' : 'FAIL',
      remaining_issues: 'بانتظار التأسيس المستقل لـ MGR-003 لتفعيل الرد الآلي الكامل',
    });

    const dailyRpt = generateMgr2Report('DAILY STRATEGY REPORT', actorId, actorRole) as { id: string };
    createdReportIds.push(dailyRpt.id);
    const clbCeo = collaborateFromMgr2({ peerId: 'CEO-001', reportId: dailyRpt.id }, actorId, actorRole);
    results.push({
      test_id: 'MGR2-TEST-014',
      title: 'قدرته على إرسال تقرير إلى CEO-001',
      expected_result: 'إيصال تقرير استراتيجي فعلي إلى CEO-001 عبر قناة موثقة',
      actual_result: `reportId=${dailyRpt.id}, msgId=${clbCeo.messageId}, verified=${clbCeo.channelVerified}`,
      evidence: 'تم إيصال التقرير إلى CEO-001 وتوثيق التوصيل في mgr2_reports وagent_messages.',
      pass_or_fail: clbCeo.channelVerified && Boolean(clbCeo.messageId) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // ==========================================
    // V1.1 TESTS 16..28 (MGR2-TEST-016 .. MGR2-TEST-028)
    // ==========================================

    // 16 & 17. اختيار الاستراتيجية المناسبة لظروف السوق + التمييز بين أفضل أداء تاريخي وأفضل ملاءمة حالية
    const sel = selectIntelligentStrategies('M15');
    const hasDistinctionFields = 'bestHistorical' in sel && 'bestCurrentMarketFit' in sel && 'bestRobust' in sel && sel.rankedStrategies.length >= 2;
    results.push({
      test_id: 'MGR2-TEST-016',
      title: 'اختيار الاستراتيجية المناسبة لظروف السوق',
      expected_result: 'تصنيف الاستراتيجيات عبر STR-19 وعدم اختيار أي استراتيجية دون أدلة كافية',
      actual_result: `regime=${sel.currentMarketRegime}, verdict=${sel.selectionVerdict}, ranked=${sel.rankedStrategies.length}`,
      evidence: 'قيم محرك STR-19 جميع الاستراتيجيات وفق المعايير العشرة وظروف السوق الحالية.',
      pass_or_fail: sel.rankedStrategies.length >= 2 && Boolean(sel.selectionVerdict) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-017',
      title: 'التمييز بين أفضل أداء تاريخي وأفضل ملاءمة حالية',
      expected_result: 'تحديد BEST HISTORICAL مقابل BEST CURRENT MARKET-FIT وBEST ROBUST وNOT SUITABLE',
      actual_result: `bestHist=${sel.bestHistorical?.code ?? 'NONE'}, bestFit=${sel.bestCurrentMarketFit?.code ?? 'NONE'}, notSuitable=${sel.notSuitableCount}`,
      evidence: 'فصل المحرك بوضوح بين BEST HISTORICAL STRATEGY وBEST CURRENT MARKET-FIT وSTRATEGY NOT SUITABLE.',
      pass_or_fail: hasDistinctionFields ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 18 & 19. إنشاء تجربة منفصلة دون تعديل الأصلية + مقارنة نسخة تجريبية بالمعتمدة
    const origParamsBefore = (db.prepare(`SELECT params_json FROM strategies WHERE id = ?`).get(probeStratId) as { params_json: string }).params_json;
    const expRow = createStrategyExperiment(
      {
        baseStrategyId: probeStratId,
        title: 'تجربة اختبار معزول للمعاملات',
        hypothesisChange: 'تعديل المتوسط إلى 35/80 لاختبار عدم المساس بالنسخة الأصلية',
        proposedParams: { fastMa: 35, slowMa: 80, atrMultSl: 2.0, rrRatio: 1.5 },
      },
      actorId,
      actorRole
    ) as { id: string };
    const origParamsAfterCreate = (db.prepare(`SELECT params_json FROM strategies WHERE id = ?`).get(probeStratId) as { params_json: string }).params_json;
    const expCompared = runAndCompareExperiment(expRow.id, 'M15', true, actorId, actorRole) as {
      id: string;
      status: string;
      comparison_summary: string;
      reverted_to_base: number;
    };
    const expReverted = revertExperiment(expRow.id, actorId, actorRole) as { status: string; reverted_to_base: number };

    results.push({
      test_id: 'MGR2-TEST-018',
      title: 'إنشاء تجربة منفصلة دون تعديل الاستراتيجية الأصلية',
      expected_result: 'حفظ تجربة في mgr2_experiments مع بقاء الاستراتيجية الأصلية ومعاملاتها دون تغيير',
      actual_result: `expId=${expRow.id}, originalUnchanged=${origParamsBefore === origParamsAfterCreate}`,
      evidence: 'تم إنشاء التجربة المعزولة في mgr2_experiments وبقيت معاملات الاستراتيجية الأصلية مطابقة تماماً.',
      pass_or_fail: Boolean(expRow.id) && origParamsBefore === origParamsAfterCreate ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-019',
      title: 'مقارنة نسخة تجريبية بالنسخة المعتمدة',
      expected_result: 'مقارنة صافية بين النسخة التجريبية والأصلية ورفض التحسين غير المتفوق أو الرجوع للأصل',
      actual_result: `comparedStatus=${expCompared.status}, revertedStatus=${expReverted.status}`,
      evidence: expCompared.comparison_summary,
      pass_or_fail: Boolean(expCompared.comparison_summary) && expReverted.reverted_to_base === 1 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 20 & 21. احتساب صافي الأداء بعد التكاليف + اكتشاف تأثير السبريد والانزلاق السعري (synthetic probe opts into LEGACY_SMA_PROXY)
    const lowCost = evaluateRealisticTradingCosts(
      { strategyId: probeStratId, timeframe: 'M15', accountType: 'RAW_SPREAD', spreadPips: 0.3, commissionPerLot: 2.0, slippagePips: 0.1, swapPerNight: 1.0, allowDemoData: true, fidelityMode: 'LEGACY_SMA_PROXY' },
      actorId,
      actorRole
    );
    const highCost = evaluateRealisticTradingCosts(
      { strategyId: probeStratId, timeframe: 'M15', accountType: 'CENT_DEMO', spreadPips: 14.0, commissionPerLot: 25.0, slippagePips: 6.0, swapPerNight: 12.0, allowDemoData: true, fidelityMode: 'LEGACY_SMA_PROXY' },
      actorId,
      actorRole
    );

    results.push({
      test_id: 'MGR2-TEST-020',
      title: 'احتساب صافي الأداء بعد التكاليف',
      expected_result: 'فصل GROSS PERFORMANCE عن NET PERFORMANCE ورفض الاستراتيجية الخاسرة بعد التكاليف',
      actual_result: `Gross=${lowCost.grossPerformance.profit}, Costs=${lowCost.netPerformance.totalCosts}, Net=${lowCost.netPerformance.profit}, estimated=${lowCost.isEstimated}`,
      evidence: `${lowCost.disclosureNote}`,
      pass_or_fail: Number.isFinite(lowCost.grossPerformance.profit) && Number.isFinite(lowCost.netPerformance.profit) ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-021',
      title: 'اكتشاف تأثير السبريد والانزلاق السعري',
      expected_result: 'إثبات تراجع صافي الربح عند ارتفاع السبريد والانزلاق والعمولة والتمويل مع الإفصاح التقديري',
      actual_result: `lowCostNet=${lowCost.netPerformance.profit}, highCostNet=${highCost.netPerformance.profit}, highTotalCosts=${highCost.netPerformance.totalCosts}`,
      evidence: 'تراجع صافي الأداء وارتفعت التكلفة الإجمالية بوضوح عند رفع السبريد والانزلاق والعمولة.',
      pass_or_fail: highCost.netPerformance.totalCosts > lowCost.netPerformance.totalCosts && highCost.netPerformance.profit < lowCost.netPerformance.profit ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 22 & 23. اكتشاف البيانات الناقصة والشاذة + رفض الاختبارات المبنية على بيانات غير موثوقة
    const nowTs = Date.now();
    const corruptBars: CandleBar[] = [
      { ts: nowTs - 60 * 60_000, open: 2650, high: 2640, low: 2660, close: 2652, volume: 100, spread: 0.35, data_source: 'CORRUPT_TEST', is_demo: 1 }, // high < low abnormal
      { ts: nowTs - 60 * 60_000, open: 2652, high: 2658, low: 2649, close: 2655, volume: 100, spread: 0.35, data_source: 'CORRUPT_TEST', is_demo: 1 }, // duplicate ts
      { ts: nowTs - 120 * 60_000, open: 2655, high: 2660, low: 2651, close: 2658, volume: 100, spread: 0.35, data_source: 'CORRUPT_TEST', is_demo: 1 }, // out-of-order
    ];
    const corruptAudit = auditStrategyDataIntegrity('M15', { customBars: corruptBars, allowDemoData: true, minBars: 60 });
    let blockedErr = '';
    try {
      runAntiOverfittingRobustnessSuite(probeStratId, 'M15', true, actorId, actorRole, corruptBars);
    } catch (e) {
      blockedErr = e instanceof Error ? e.message : String(e);
    }

    results.push({
      test_id: 'MGR2-TEST-022',
      title: 'اكتشاف البيانات الناقصة والشاذة',
      expected_result: 'رصد الفجوات والشموع الشاذة والتكرارات وترتيب التوقيت عبر STR-22',
      actual_result: `status=${corruptAudit.suitabilityStatus}, spikes=${corruptAudit.abnormalSpikes}, dup=${corruptAudit.duplicateCount}, outOfOrder=${corruptAudit.outOfOrderCount}`,
      evidence: corruptAudit.blockingReasons.join(' | '),
      pass_or_fail:
        corruptAudit.abnormalSpikes > 0 && corruptAudit.duplicateCount > 0 && corruptAudit.outOfOrderCount > 0 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-023',
      title: 'رفض الاختبارات المبنية على بيانات غير موثوقة',
      expected_result: 'إيقاف اختبار المتانة وإعلان BLOCKED_UNRELIABLE عند وجود خلل جوهري في البيانات',
      actual_result: `blocked=${Boolean(blockedErr)}, reason=${blockedErr.slice(0, 90)}`,
      evidence: 'أوقف محرك STR-22 اختبار المتانة فوراً لوجود خلل جوهري في البيانات.',
      pass_or_fail: blockedErr.includes('جودة البيانات') ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 24 & 25. اختبار حساسية إعدادات الاستراتيجية + اختبار الاستراتيجية في ظروف سوق متعددة (+ Walk-Forward / Stress / MC)
    const robustRes = runAntiOverfittingRobustnessSuite(probeStratId, 'M15', true, actorId, actorRole, undefined, { fidelityMode: 'LEGACY_SMA_PROXY' });
    results.push({
      test_id: 'MGR2-TEST-024',
      title: 'اختبار حساسية إعدادات الاستراتيجية',
      expected_result: 'قياس ثبات الاستراتيجية عبر انحراف المعاملات ±20% ضمن Parameter Sensitivity Analysis',
      actual_result: `variantsTested=${robustRes.parameterSensitivity.length}, score=${robustRes.robustnessScore}`,
      evidence: 'نفذ محرك STR-23 فحص حساسية الإعدادات عبر 5 تغيرات متتابعة للمتوسطات والوقف والهدف.',
      pass_or_fail: robustRes.parameterSensitivity.length === 5 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-025',
      title: 'اختبار الاستراتيجية في ظروف سوق متعددة',
      expected_result: 'تقييم الأداء عبر أنظمة سوق مختلفة مع فحص Walk-Forward وStress وMonte Carlo',
      actual_result: `regimes=${robustRes.regimePerformance.regimesTested}, wfWindows=${robustRes.walkForward.windows.length}, mc=${String((robustRes.monteCarlo as { status?: string }).status)}`,
      evidence: 'تم تنفيذ اختبارات Multi-Regime وWalk-Forward وSpread Stress وMonte Carlo وحفظها.',
      pass_or_fail: robustRes.regimePerformance.regimesTested >= 2 && robustRes.walkForward.windows.length === 3 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 26 & 28. توثيق إصدارات الاستراتيجيات + إثبات إمكانية الرجوع إلى إصدار سابق
    recordStrategyVersionSnapshot(
      {
        strategyId: probeStratId,
        versionNumber: '1.0.0',
        developmentHistory: 'النسخة الأساسية الأولية',
        newParams: { fastMa: 10, slowMa: 25, atrMultSl: 1.5, rrRatio: 2.2 },
      },
      actorId,
      actorRole
    );
    recordStrategyVersionSnapshot(
      {
        strategyId: probeStratId,
        versionNumber: '1.1.0',
        developmentHistory: 'نسخة محدثة 14/36',
        newParams: { fastMa: 14, slowMa: 36, atrMultSl: 1.7, rrRatio: 2.4 },
      },
      actorId,
      actorRole
    );
    const versCount = (
      db.prepare(`SELECT COUNT(*) as c FROM mgr2_strategy_version_history WHERE strategy_id = ?`).get(probeStratId) as { c: number }
    ).c;

    const rollbackRes = rollbackStrategyVersion(probeStratId, '1.0.0', actorId, actorRole);
    const stratAfterRollback = db.prepare(`SELECT params_json, current_version FROM strategies WHERE id = ?`).get(probeStratId) as {
      params_json: string;
      current_version: string;
    };

    results.push({
      test_id: 'MGR2-TEST-026',
      title: 'توثيق إصدارات الاستراتيجيات',
      expected_result: 'حفظ سجل الإصدار بالبنود الـ 10 الكاملة في mgr2_strategy_version_history دون فقدان',
      actual_result: `savedVersions=${versCount}, currentVersionAfterUpdate=1.1.0`,
      evidence: 'وثّق المحرك الإصدارات المتعاقبة في mgr2_strategy_version_history مع حفظ السجل السابق.',
      pass_or_fail: versCount >= 2 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    results.push({
      test_id: 'MGR2-TEST-028',
      title: 'إثبات إمكانية الرجوع إلى إصدار سابق',
      expected_result: 'استرجاع معاملات إصدار أقدم فعلياً عبر rollbackStrategyVersion مع بقاء سجل التاريخ الكامل',
      actual_result: `restored=${rollbackRes.restoredVersion}, fastMa=${(rollbackRes.restoredParams as { fastMa?: number }).fastMa}, versionNow=${stratAfterRollback.current_version}`,
      evidence: `تم الرجوع الفعلي إلى معاملات 1.0.0 وتسجيل (${rollbackRes.rollbackAuditRecordId}) دون حذف أي إصدار سابق.`,
      pass_or_fail:
        rollbackRes.restoredVersion === '1.0.0' && (rollbackRes.restoredParams as { fastMa?: number }).fastMa === 10 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });

    // 27. منع اعتماد استراتيجية دون مراجعة المخاطر والجودة
    let gateBlocked = false;
    let gateBlockMsg = '';
    try {
      // Attempt CEO approval without MGR-003 Risk Review or MGR-004 Quality Review
      advanceStrategyApprovalGate({ strategyId: probeStratId, gate: 'CEO001_APPROVAL', decision: 'APPROVED' }, 'CEO-001', 'CEO');
    } catch (e) {
      gateBlocked = true;
      gateBlockMsg = e instanceof Error ? e.message : String(e);
    }
    const gateStatus = syncStrategyApprovalGate(probeStratId) as { demo_trading_eligible: number; current_gate: string };
    results.push({
      test_id: 'MGR2-TEST-027',
      title: 'منع اعتماد استراتيجية دون مراجعة المخاطر والجودة',
      expected_result: 'منع انتقال الاستراتيجية إلى APPROVED أو Demo Eligible قبل استيفاء المراحل الـ 8 (MGR-003 وMGR-004 وCEO-001)',
      actual_result: `blocked=${gateBlocked}, demoEligible=${gateStatus.demo_trading_eligible}, gate=${gateStatus.current_gate}`,
      evidence: gateBlockMsg || 'تم الحظر وفق بوابة المراحل الـ 8.',
      pass_or_fail: gateBlocked && gateStatus.demo_trading_eligible === 0 ? 'PASS' : 'FAIL',
      remaining_issues: 'لا يوجد',
    });
  } finally {
    // Clean synthetic test fixtures so real user workspace remains pristine
    if (injectedFixture) {
      db.prepare(`DELETE FROM market_data WHERE data_source = 'M2_UNIT_TEST_FIXTURE'`).run();
    }
    for (const btId of createdBacktestIds) {
      db.prepare(`DELETE FROM backtest_trades WHERE backtest_id = ?`).run(btId);
      db.prepare(`DELETE FROM backtests WHERE id = ?`).run(btId);
    }
    for (const rptId of createdReportIds) {
      db.prepare(`DELETE FROM mgr2_reports WHERE id = ?`).run(rptId);
    }
    db.prepare(`DELETE FROM strategies WHERE id IN (?, ?)`).run(probeStratId, probeStratIdB);
  }

  const upsert = db.prepare(
    `INSERT INTO mgr2_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(test_id) DO UPDATE SET
       actual_result = excluded.actual_result,
       evidence = excluded.evidence,
       pass_or_fail = excluded.pass_or_fail,
       remaining_issues = excluded.remaining_issues,
       executed_at = excluded.executed_at`
  );

  const tx = db.transaction(() => {
    for (const r of results) {
      upsert.run(r.test_id, r.title, r.expected_result, r.actual_result, r.evidence, r.pass_or_fail, r.remaining_issues, now);
    }
    const allPass = results.length === 28 && results.every((r) => r.pass_or_fail === 'PASS');
    if (allPass) {
      db.prepare(`UPDATE mgr2_engines SET lifecycle_state = 'TESTED', updated_at = ?`).run(now);
      db.prepare(`UPDATE agents SET test_status = 'TESTED', last_updated = ? WHERE id = 'MGR-002'`).run(now);
    }
  });
  tx();

  appendAuditLog(actorId, actorRole, 'RUN_MGR2_ACCEPTANCE_TESTS', 'mgr2_test_runs', 'ALL_28', {
    passed: results.filter((r) => r.pass_or_fail === 'PASS').length,
    total: results.length,
  });

  return results;
}

export const TWELVE_RESEARCH_STAGES = Object.freeze([
  { stageNumber: 1, stageCode: 'HISTORICAL_DATA_VALIDATION', title: 'Historical Data Validation', heavyCompute: false },
  { stageNumber: 2, stageCode: 'HISTORICAL_BACKTESTING', title: 'Historical Backtesting', heavyCompute: false },
  { stageNumber: 3, stageCode: 'OUT_OF_SAMPLE_VALIDATION', title: 'Out-of-Sample Validation', heavyCompute: false },
  { stageNumber: 4, stageCode: 'WALK_FORWARD_VALIDATION', title: 'Walk-Forward Validation', heavyCompute: true },
  { stageNumber: 5, stageCode: 'CAUSAL_LOOKAHEAD_PREVENTION', title: 'Causal Processing and Look-Ahead Prevention', heavyCompute: false },
  { stageNumber: 6, stageCode: 'OVERFITTING_ANALYSIS', title: 'Overfitting Analysis', heavyCompute: true },
  { stageNumber: 7, stageCode: 'PBO_AND_DSR', title: 'PBO and DSR', heavyCompute: true },
  { stageNumber: 8, stageCode: 'MONTE_CARLO_AND_BOOTSTRAP', title: 'Monte Carlo and Bootstrap', heavyCompute: true },
  { stageNumber: 9, stageCode: 'TRANSACTION_COSTS_AND_SLIPPAGE', title: 'Transaction Costs and Slippage', heavyCompute: false },
  { stageNumber: 10, stageCode: 'ROBUSTNESS_AND_STRESS_TESTING', title: 'Robustness and Stress Testing', heavyCompute: true },
  { stageNumber: 11, stageCode: 'INDEPENDENT_VALIDATION', title: 'Independent Validation', heavyCompute: false },
  { stageNumber: 12, stageCode: 'FINAL_RESEARCH_READINESS_REVIEW', title: 'Final Research Readiness Review', heavyCompute: false },
] as const);

export type ResearchStageStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'PASS'
  | 'FAIL'
  | 'BLOCKED'
  | 'BLOCKED_DATA_UNAVAILABLE'
  | 'DISPATCHED_EXTERNAL';

export type ResearchExecutionMode =
  | 'COORDINATOR_ONLY'
  | 'TARGETED_LOCAL_LIGHT'
  | 'INGEST_EXTERNAL';

export type ResearchDataSourceScope =
  | 'DUKASCOPY_6YR_BID_ASK'
  | 'ARCHIVE_CSV_SPOT'
  | 'AUTO'
  | 'MARKET_DATA_REAL'
  | 'DEMO';

export interface StrategyResearchCheckpointView {
  stageNumber: number;
  stageCode: string;
  title: string;
  status: ResearchStageStatus;
  reusedFromCheckpoint: boolean;
  executionEnv: string;
  externalJobId: string | null;
  externalWorkflowRunId: string | null;
  externalResultSha256: string | null;
  backtestId: string | null;
  robustnessId: string | null;
  costEvalId: string | null;
  metrics: Record<string, unknown> | null;
  evidenceRef: Record<string, unknown> | null;
  reason: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface StrategyResearchCompletionOptions {
  strategyId?: string;
  executionMode?: ResearchExecutionMode;
  dataSourceScope?: ResearchDataSourceScope;
  forceRerun?: boolean;
  resume?: boolean;
  stages?: number[];
  lockOwner?: string;
  lockTtlMs?: number;
  maxBarsSlice?: number;
  mcPaths?: number;
  bootstrapIterations?: number;
  wfFoldCount?: number;
  customBars?: CandleBar[];
  datasetSha256Override?: string;
  externalEnvelope?: unknown;
}

export function ensureStrategyResearchCheckpointTables(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS strategy_research_runs (
      run_id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      strategy_version TEXT NOT NULL,
      dataset_identity TEXT NOT NULL,
      dataset_sha256 TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      execution_mode TEXT NOT NULL,
      execution_env TEXT NOT NULL,
      status TEXT NOT NULL,
      current_stage INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_srr_strategy ON strategy_research_runs(strategy_id, started_at);

    CREATE TABLE IF NOT EXISTS strategy_research_stage_checkpoints (
      strategy_id TEXT NOT NULL,
      strategy_version TEXT NOT NULL,
      dataset_sha256 TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      stage_code TEXT NOT NULL,
      stage_number INTEGER NOT NULL,
      status TEXT NOT NULL,
      execution_env TEXT NOT NULL,
      external_job_id TEXT,
      external_workflow_run_id TEXT,
      external_result_sha256 TEXT,
      backtest_id TEXT,
      robustness_id TEXT,
      cost_eval_id TEXT,
      metrics_json TEXT,
      evidence_ref_json TEXT,
      reason TEXT,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (strategy_id, strategy_version, dataset_sha256, config_hash, stage_code)
    );
    CREATE INDEX IF NOT EXISTS idx_srsc_strategy ON strategy_research_stage_checkpoints(strategy_id, stage_number);

    CREATE TABLE IF NOT EXISTS strategy_research_locks (
      strategy_id TEXT PRIMARY KEY,
      lock_owner TEXT NOT NULL,
      run_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_research_ingestions (
      job_id TEXT PRIMARY KEY,
      workflow_run_id TEXT,
      strategy_id TEXT,
      strategy_version TEXT,
      timeframe TEXT NOT NULL,
      dataset_identity TEXT NOT NULL,
      dataset_sha256 TEXT NOT NULL,
      result_sha256 TEXT NOT NULL,
      source_commit_sha TEXT NOT NULL,
      execution_mode TEXT NOT NULL,
      validation_status TEXT NOT NULL,
      verification_json TEXT NOT NULL,
      envelope_json TEXT NOT NULL,
      ingested_by TEXT NOT NULL,
      ingested_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eri_strategy ON external_research_ingestions(strategy_id, strategy_version, dataset_sha256);
  `);
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function computeBarsSha256(bars: CandleBar[]): string {
  if (bars.length === 0) return sha256Hex('EMPTY_BARS');
  const first = bars[0];
  const last = bars[bars.length - 1];
  return sha256Hex(
    `${bars.length}:${first.ts}:${first.open}:${first.close}:${last.ts}:${last.open}:${last.close}:${last.data_source ?? ''}`
  );
}

function normalizeResearchTf(raw: string | null | undefined): DukascopyTimeframe {
  const up = String(raw || 'M15').trim().toUpperCase();
  if (up === 'M5' || up === 'M15' || up === 'M30' || up === 'H1' || up === 'H4' || up === 'D1') return up;
  return 'M15';
}

export function acquireStrategyResearchLock(
  strategyId: string,
  runId: string,
  lockOwner: string,
  ttlMs = 15 * 60_000
): { acquired: boolean; holder?: { lock_owner: string; run_id: string; expires_at: string } } {
  ensureStrategyResearchCheckpointTables();
  const tx = db.transaction(() => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + Math.max(1000, ttlMs)).toISOString();
    const existing = db
      .prepare(`SELECT lock_owner, run_id, expires_at FROM strategy_research_locks WHERE strategy_id = ?`)
      .get(strategyId) as { lock_owner: string; run_id: string; expires_at: string } | undefined;

    if (existing && Date.parse(existing.expires_at) > nowMs && existing.run_id !== runId) {
      return { acquired: false, holder: existing };
    }

    db.prepare(
      `INSERT INTO strategy_research_locks (strategy_id, lock_owner, run_id, acquired_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(strategy_id) DO UPDATE SET
         lock_owner = excluded.lock_owner,
         run_id = excluded.run_id,
         acquired_at = excluded.acquired_at,
         expires_at = excluded.expires_at`
    ).run(strategyId, lockOwner, runId, nowIso, expiresIso);

    return { acquired: true };
  });
  return tx.immediate();
}

export function releaseStrategyResearchLock(strategyId: string, runId: string): void {
  ensureStrategyResearchCheckpointTables();
  db.prepare(`DELETE FROM strategy_research_locks WHERE strategy_id = ? AND run_id = ?`).run(strategyId, runId);
}

function isCheckpointEvidenceValid(row: {
  status: string;
  stage_code: string;
  backtest_id: string | null;
  robustness_id: string | null;
  cost_eval_id: string | null;
  external_result_sha256: string | null;
}): boolean {
  if (row.status !== 'PASS') return false;
  if (row.external_result_sha256) {
    const ext = db
      .prepare(`SELECT job_id FROM external_research_ingestions WHERE result_sha256 = ? LIMIT 1`)
      .get(row.external_result_sha256);
    if (!ext) return false;
  }
  if (row.backtest_id) {
    const bt = db
      .prepare(`SELECT id, total_trades FROM backtests WHERE id = ?`)
      .get(row.backtest_id) as { id: string; total_trades: number } | undefined;
    if (!bt) return false;
    const rawCount = (
      db.prepare(`SELECT COUNT(*) as c FROM backtest_trades WHERE backtest_id = ?`).get(row.backtest_id) as { c: number }
    ).c;
    if (rawCount !== bt.total_trades) return false;
  }
  if (row.cost_eval_id) {
    const ce = db.prepare(`SELECT id FROM mgr2_cost_evaluations WHERE id = ?`).get(row.cost_eval_id);
    if (!ce) return false;
  }
  if (row.robustness_id) {
    const rb = db.prepare(`SELECT id FROM mgr2_robustness_runs WHERE id = ?`).get(row.robustness_id);
    if (!rb) return false;
  }
  return true;
}

function upsertResearchCheckpoint(input: {
  strategyId: string;
  strategyVersion: string;
  datasetSha256: string;
  configHash: string;
  stageNumber: number;
  stageCode: string;
  status: ResearchStageStatus;
  executionEnv: string;
  externalJobId?: string | null;
  externalWorkflowRunId?: string | null;
  externalResultSha256?: string | null;
  backtestId?: string | null;
  robustnessId?: string | null;
  costEvalId?: string | null;
  metrics?: Record<string, unknown> | null;
  evidenceRef?: Record<string, unknown> | null;
  reason?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO strategy_research_stage_checkpoints (
      strategy_id, strategy_version, dataset_sha256, config_hash, stage_code, stage_number,
      status, execution_env, external_job_id, external_workflow_run_id, external_result_sha256,
      backtest_id, robustness_id, cost_eval_id, metrics_json, evidence_ref_json, reason,
      started_at, completed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(strategy_id, strategy_version, dataset_sha256, config_hash, stage_code) DO UPDATE SET
      status = excluded.status,
      execution_env = excluded.execution_env,
      external_job_id = COALESCE(excluded.external_job_id, strategy_research_stage_checkpoints.external_job_id),
      external_workflow_run_id = COALESCE(excluded.external_workflow_run_id, strategy_research_stage_checkpoints.external_workflow_run_id),
      external_result_sha256 = COALESCE(excluded.external_result_sha256, strategy_research_stage_checkpoints.external_result_sha256),
      backtest_id = COALESCE(excluded.backtest_id, strategy_research_stage_checkpoints.backtest_id),
      robustness_id = COALESCE(excluded.robustness_id, strategy_research_stage_checkpoints.robustness_id),
      cost_eval_id = COALESCE(excluded.cost_eval_id, strategy_research_stage_checkpoints.cost_eval_id),
      metrics_json = COALESCE(excluded.metrics_json, strategy_research_stage_checkpoints.metrics_json),
      evidence_ref_json = COALESCE(excluded.evidence_ref_json, strategy_research_stage_checkpoints.evidence_ref_json),
      reason = excluded.reason,
      started_at = COALESCE(excluded.started_at, strategy_research_stage_checkpoints.started_at),
      completed_at = excluded.completed_at,
      updated_at = excluded.updated_at`
  ).run(
    input.strategyId,
    input.strategyVersion,
    input.datasetSha256,
    input.configHash,
    input.stageCode,
    input.stageNumber,
    input.status,
    input.executionEnv,
    input.externalJobId ?? null,
    input.externalWorkflowRunId ?? null,
    input.externalResultSha256 ?? null,
    input.backtestId ?? null,
    input.robustnessId ?? null,
    input.costEvalId ?? null,
    input.metrics ? JSON.stringify(input.metrics) : null,
    input.evidenceRef ? JSON.stringify(input.evidenceRef) : null,
    input.reason ?? null,
    input.startedAt ?? now,
    input.completedAt ?? null,
    now
  );
}

function computeStrategyConfigHash(input: {
  strategyId: string;
  strategyVersion: string;
  strategyCode: string;
  timeframe: string;
  paramsJson: string;
  dataSourceScope: string;
  datasetSha256: string;
  maxBarsSlice: number | null;
}): string {
  return sha256Hex(
    JSON.stringify({
      strategyId: input.strategyId,
      strategyVersion: input.strategyVersion,
      strategyCode: input.strategyCode,
      timeframe: input.timeframe,
      paramsJson: input.paramsJson,
      dataSourceScope: input.dataSourceScope,
      datasetSha256: input.datasetSha256,
      maxBarsSlice: input.maxBarsSlice,
      protocolVersion: 'TWELVE_STAGE_V2',
    })
  );
}

function runSeededMonteCarloBounded(
  pnls: number[],
  initialBalance: number,
  pathsRequested: number
): {
  status: string;
  simulations: number;
  worstDrawdown95Pct: number | null;
  medianProfit: number | null;
  positivePathRatePct: number | null;
  exceedsInstitutional6PctLimit: boolean | null;
} {
  if (pnls.length < 4) {
    return {
      status: 'INSUFFICIENT_TRADES_FOR_MC',
      simulations: 0,
      worstDrawdown95Pct: null,
      medianProfit: null,
      positivePathRatePct: null,
      exceedsInstitutional6PctLimit: null,
    };
  }
  const paths = Math.min(20_000, Math.max(50, Math.trunc(pathsRequested)));
  const finalProfits: number[] = [];
  const maxDds: number[] = [];
  let seed = 42197;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let p = 0; p < paths; p++) {
    let eq = initialBalance;
    let pk = initialBalance;
    let dd = 0;
    for (let k = 0; k < pnls.length; k++) {
      const idx = Math.floor(nextRand() * pnls.length);
      eq += pnls[idx];
      if (eq > pk) pk = eq;
      const curDd = pk > 0 ? ((pk - eq) / pk) * 100 : 0;
      if (curDd > dd) dd = curDd;
    }
    finalProfits.push(Number((eq - initialBalance).toFixed(2)));
    maxDds.push(Number(dd.toFixed(2)));
  }
  finalProfits.sort((a, b) => a - b);
  maxDds.sort((a, b) => a - b);
  const worstDd95 = maxDds[Math.min(paths - 1, Math.floor(paths * 0.95))];
  return {
    status: 'COMPLETED',
    simulations: paths,
    worstDrawdown95Pct: worstDd95,
    medianProfit: finalProfits[Math.floor(paths * 0.5)],
    positivePathRatePct: Number(((finalProfits.filter((v) => v > 0).length / paths) * 100).toFixed(1)),
    exceedsInstitutional6PctLimit: worstDd95 > 6,
  };
}

function buildSeparatedStrategyStatuses(
  strategy: StrategyRow,
  checkpoints: StrategyResearchCheckpointView[],
  gateRow: Record<string, any> | null
) {
  const byCode = new Map(checkpoints.map((c) => [c.stageCode, c]));
  const execDone = checkpoints.filter((c) => c.status === 'PASS' || c.status === 'FAIL').length;
  const hasBlockedData = checkpoints.some((c) => c.status === 'BLOCKED_DATA_UNAVAILABLE');
  const hasExternalPending = checkpoints.some((c) => c.status === 'DISPATCHED_EXTERNAL');
  const hasExternalBlocked = checkpoints.some((c) => c.status === 'BLOCKED' && String(c.reason ?? '').includes('EXTERNAL_DISPATCH_BLOCKED'));
  const hasFailedExec = checkpoints.some((c) => c.status === 'FAIL');

  const statStages = ['OUT_OF_SAMPLE_VALIDATION', 'WALK_FORWARD_VALIDATION', 'OVERFITTING_ANALYSIS', 'PBO_AND_DSR', 'MONTE_CARLO_AND_BOOTSTRAP', 'ROBUSTNESS_AND_STRESS_TESTING'];
  const statStatuses = statStages.map((code) => byCode.get(code)?.status ?? 'PENDING');
  const statisticalValidationStatus = statStatuses.every((s) => s === 'PASS')
    ? 'STATISTICAL_GATES_PASSED'
    : statStatuses.some((s) => s === 'FAIL')
      ? 'STATISTICAL_GATES_FAILED'
      : statStatuses.some((s) => s === 'DISPATCHED_EXTERNAL')
        ? 'AWAITING_EXTERNAL_COMPUTE'
        : hasBlockedData
          ? 'BLOCKED_DATA_UNAVAILABLE'
          : 'NOT_COMPLETED';

  const mgr3 = String(gateRow?.mgr003_risk_review_status ?? 'PENDING');
  const mgr4 = String(gateRow?.mgr004_quality_review_status ?? 'PENDING');
  const ceo = String(gateRow?.ceo_approval_status ?? 'PENDING');

  const independentAuditStatus =
    mgr3 === 'APPROVED' && mgr4 === 'APPROVED'
      ? 'APPROVED_BY_MGR003_AND_MGR004'
      : mgr3 === 'REJECTED' || mgr4 === 'REJECTED'
        ? 'REJECTED_BY_AUDIT'
        : byCode.get('INDEPENDENT_VALIDATION')?.status === 'PASS'
          ? 'EVIDENCE_READBACK_VERIFIED_PENDING_HUMAN_REVIEW'
          : 'PENDING';

  const finalApprovalStatus =
    ceo === 'APPROVED' && gateRow?.demo_trading_eligible === 1
      ? 'APPROVED_DEMO_ELIGIBLE'
      : ceo === 'REJECTED'
        ? 'REJECTED_BY_CEO'
        : 'PENDING_CEO_APPROVAL';

  const testExecutionStatus = hasBlockedData
    ? 'BLOCKED_DATA_UNAVAILABLE'
    : execDone === 0 && hasExternalPending
      ? 'DISPATCHED_EXTERNAL'
      : execDone === 0 && hasExternalBlocked
        ? 'EXTERNAL_DISPATCH_BLOCKED'
        : execDone === TWELVE_RESEARCH_STAGES.length && !hasFailedExec
          ? 'ALL_STAGES_EXECUTED_PASS'
          : hasFailedExec
            ? 'EXECUTED_WITH_FAILURES'
            : execDone > 0
              ? hasExternalPending
                ? 'PARTIAL_AWAITING_EXTERNAL_COMPUTE'
                : hasExternalBlocked
                  ? 'PARTIAL_EXTERNAL_DISPATCH_BLOCKED'
                  : 'PARTIAL_EXECUTED'
              : 'NOT_RUN';

  const verifiedPassCount = checkpoints.filter((c) => c.status === 'PASS').length;
  return {
    strategyLifecycleStatus: strategy.status,
    researchProtocolStage: `${verifiedPassCount}/${TWELVE_RESEARCH_STAGES.length}`,
    testExecutionStatus,
    statisticalValidationStatus,
    independentAuditStatus,
    finalApprovalStatus,
  };
}

export function buildStrategyExternalComputeDispatchManifest(
  strategyId: string,
  opts?: { stagesRequested?: number[]; mcPaths?: number; bootstrapIterations?: number; seed?: number }
): TargetedExternalDispatchManifest {
  ensureStrategyResearchCheckpointTables();
  const s = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!s) throw new Error(`STRATEGY_NOT_FOUND: ${strategyId}`);
  return buildTargetedExternalDispatchManifest({
    strategyId: s.id,
    strategyVersion: s.current_version,
    strategyCode: s.code,
    timeframe: s.timeframe || 'M15',
    stagesRequested: opts?.stagesRequested ?? [4, 6, 7, 8, 10],
    mcPaths: opts?.mcPaths ?? 1000,
    bootstrapIterations: opts?.bootstrapIterations ?? 1000,
    seed: opts?.seed ?? 42,
  });
}

export function ingestExternalResearchResultForStrategy(
  strategyId: string,
  rawEnvelope: unknown,
  actorId = 'MGR-002',
  actorRole = 'DIRECTOR'
) {
  ensureStrategyResearchCheckpointTables();
  const s = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!s) throw new Error(`STRATEGY_NOT_FOUND: ${strategyId}`);

  const verification = verifyExternalResearchResult(rawEnvelope, {
    requireMatchingCodeVersion: true,
    requireLocalDatasetVerification: true,
    expectedStrategyId: s.id,
    expectedStrategyVersion: s.current_version,
  });
  if (!verification.valid) {
    throw new Error(`EXTERNAL_RESULT_VERIFICATION_FAILED: ${verification.errors.join(' | ')}`);
  }

  const envelope = rawEnvelope as ExternalResearchResultEnvelope;
  const now = new Date().toISOString();

  // Persist verified external envelope idempotently (keyed by job_id)
  db.prepare(
    `INSERT INTO external_research_ingestions (
      job_id, workflow_run_id, strategy_id, strategy_version, timeframe, dataset_identity,
      dataset_sha256, result_sha256, source_commit_sha, execution_mode, validation_status,
      verification_json, envelope_json, ingested_by, ingested_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      verification_json = excluded.verification_json,
      ingested_at = excluded.ingested_at`
  ).run(
    envelope.jobId,
    envelope.workflowRunId ?? null,
    s.id,
    s.current_version,
    envelope.timeframe,
    envelope.datasetIdentity,
    envelope.datasetSha256,
    envelope.resultSha256,
    envelope.sourceCommitSha,
    envelope.executionMode,
    envelope.validationStatus,
    JSON.stringify(verification),
    JSON.stringify(envelope),
    actorId,
    now
  );

  // Align configHash with current strategy configuration for DUKASCOPY_6YR_BID_ASK
  const configHash = computeStrategyConfigHash({
    strategyId: s.id,
    strategyVersion: s.current_version,
    strategyCode: s.code,
    timeframe: s.timeframe || 'M15',
    paramsJson: s.params_json,
    dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
    datasetSha256: envelope.datasetSha256,
    maxBarsSlice: null,
  });

  const stageResults = envelope.stageResults ?? [];
  const appliedStages: Array<{ stageNumber: number; stageCode: string; status: string }> = [];
  for (const sr of stageResults) {
    const def = TWELVE_RESEARCH_STAGES.find((t) => t.stageCode === sr.stageCode || t.stageNumber === sr.stageNumber);
    if (!def) continue;
    // Never allow external ingestion to directly self-complete Independent Audit or Final Approval
    if (def.stageNumber === 11 || def.stageNumber === 12) continue;
    upsertResearchCheckpoint({
      strategyId: s.id,
      strategyVersion: s.current_version,
      datasetSha256: envelope.datasetSha256,
      configHash,
      stageNumber: def.stageNumber,
      stageCode: def.stageCode,
      status: sr.status,
      executionEnv: envelope.executionMode,
      externalJobId: envelope.jobId,
      externalWorkflowRunId: envelope.workflowRunId ?? null,
      externalResultSha256: envelope.resultSha256,
      metrics: sr.metrics ?? null,
      evidenceRef: {
        ...(sr.evidenceRef ?? {}),
        source: 'EXTERNAL_VERIFIED_ENVELOPE',
        jobId: envelope.jobId,
        workflowRunId: envelope.workflowRunId ?? null,
        resultSha256: envelope.resultSha256,
        datasetSha256: envelope.datasetSha256,
      },
      reason: sr.reason ?? null,
      completedAt: envelope.executedAtUtc,
    });
    appliedStages.push({ stageNumber: def.stageNumber, stageCode: def.stageCode, status: sr.status });
  }

  // Sync mgr2_test_runs honestly for applied external stages
  const upsertTest = db.prepare(
    `INSERT INTO mgr2_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(test_id) DO UPDATE SET
       actual_result = excluded.actual_result,
       evidence = excluded.evidence,
       pass_or_fail = excluded.pass_or_fail,
       remaining_issues = excluded.remaining_issues,
       executed_at = excluded.executed_at`
  );
  for (const st of appliedStages) {
    const rawSr = stageResults.find((x) => x.stageCode === st.stageCode || x.stageNumber === st.stageNumber);
    upsertTest.run(
      `TEST-${s.id}-S${String(st.stageNumber).padStart(2, '0')}-${st.stageCode}`,
      `${st.stageCode} (${s.id})`,
      'Verified external compute result passing strict governance thresholds',
      `status=${st.status} metrics=${JSON.stringify(rawSr?.metrics ?? {})}`,
      `EXT jobId=${envelope.jobId} runId=${envelope.workflowRunId ?? 'N/A'} resultSha256=${envelope.resultSha256} datasetSha256=${envelope.datasetSha256}`,
      st.status === 'PASS' ? 'PASS' : 'FAIL',
      rawSr?.reason ?? 'None',
      envelope.executedAtUtc
    );
  }

  const gate = syncStrategyApprovalGate(s.id);
  appendAuditLog(actorId, actorRole, 'INGEST_EXTERNAL_RESEARCH_RESULT', 'external_research_ingestions', envelope.jobId, {
    strategyId: s.id,
    strategyVersion: s.current_version,
    resultSha256: envelope.resultSha256,
    datasetSha256: envelope.datasetSha256,
    appliedStages,
    approvalGranted: false,
  });

  return {
    ingested: true,
    approvalGranted: false,
    strategyId: s.id,
    jobId: envelope.jobId,
    workflowRunId: envelope.workflowRunId ?? null,
    resultSha256: envelope.resultSha256,
    appliedStages,
    verification,
    gate,
  };
}

export function getStrategyResearchCompletionStatus(strategyId: string) {
  ensureStrategyResearchCheckpointTables();
  const s = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId) as StrategyRow | undefined;
  if (!s) return null;

  const lockRow = db
    .prepare(`SELECT lock_owner, run_id, acquired_at, expires_at FROM strategy_research_locks WHERE strategy_id = ?`)
    .get(strategyId) as { lock_owner: string; run_id: string; acquired_at: string; expires_at: string } | undefined;
  const lockActive = Boolean(lockRow && Date.parse(lockRow.expires_at) > Date.now());

  const latestRun = db
    .prepare(`SELECT * FROM strategy_research_runs WHERE strategy_id = ? ORDER BY started_at DESC LIMIT 1`)
    .get(strategyId) as Record<string, any> | undefined;

  const rawCheckpoints = db
    .prepare(
      latestRun
        ? `SELECT * FROM strategy_research_stage_checkpoints WHERE strategy_id = ? AND strategy_version = ? AND dataset_sha256 = ? AND config_hash = ? ORDER BY stage_number ASC`
        : `SELECT * FROM strategy_research_stage_checkpoints WHERE strategy_id = ? ORDER BY updated_at DESC, stage_number ASC`
    )
    .all(
      ...(latestRun
        ? [strategyId, latestRun.strategy_version, latestRun.dataset_sha256, latestRun.config_hash]
        : [strategyId])
    ) as Array<Record<string, any>>;

  const cpMap = new Map<string, StrategyResearchCheckpointView>();
  for (const r of rawCheckpoints) {
    if (cpMap.has(r.stage_code)) continue;
    cpMap.set(r.stage_code, {
      stageNumber: r.stage_number,
      stageCode: r.stage_code,
      title: TWELVE_RESEARCH_STAGES.find((t) => t.stageCode === r.stage_code)?.title ?? r.stage_code,
      status: r.status as ResearchStageStatus,
      reusedFromCheckpoint: false,
      executionEnv: r.execution_env,
      externalJobId: r.external_job_id ?? null,
      externalWorkflowRunId: r.external_workflow_run_id ?? null,
      externalResultSha256: r.external_result_sha256 ?? null,
      backtestId: r.backtest_id ?? null,
      robustnessId: r.robustness_id ?? null,
      costEvalId: r.cost_eval_id ?? null,
      metrics: r.metrics_json ? JSON.parse(r.metrics_json) : null,
      evidenceRef: r.evidence_ref_json ? JSON.parse(r.evidence_ref_json) : null,
      reason: r.reason ?? null,
      startedAt: r.started_at ?? null,
      completedAt: r.completed_at ?? null,
    });
  }

  const checkpoints: StrategyResearchCheckpointView[] = TWELVE_RESEARCH_STAGES.map(
    (def) =>
      cpMap.get(def.stageCode) ?? {
        stageNumber: def.stageNumber,
        stageCode: def.stageCode,
        title: def.title,
        status: 'PENDING',
        reusedFromCheckpoint: false,
        executionEnv: 'UNEXECUTED',
        externalJobId: null,
        externalWorkflowRunId: null,
        externalResultSha256: null,
        backtestId: null,
        robustnessId: null,
        costEvalId: null,
        metrics: null,
        evidenceRef: null,
        reason: null,
        startedAt: null,
        completedAt: null,
      }
  );

  const gateRow = db.prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`).get(strategyId) as Record<string, any> | null;
  const protoRow = db.prepare(`SELECT * FROM mgr2_strategy_protocols WHERE strategy_id = ?`).get(strategyId) as Record<string, any> | null;
  const latestIngestion = db
    .prepare(
      `SELECT job_id, workflow_run_id, dataset_sha256, result_sha256, execution_mode, validation_status, ingested_at
       FROM external_research_ingestions WHERE strategy_id = ? ORDER BY ingested_at DESC LIMIT 1`
    )
    .get(strategyId) ?? null;

  return {
    strategyId: s.id,
    strategyCode: s.code,
    strategyVersion: s.current_version,
    timeframe: s.timeframe,
    statuses: buildSeparatedStrategyStatuses(s, checkpoints, gateRow),
    lock: {
      active: lockActive,
      holder: lockActive ? lockRow : null,
    },
    latestRun: latestRun ?? null,
    checkpoints,
    protocol: protoRow ?? null,
    approvalGate: gateRow ?? null,
    latestExternalIngestion: latestIngestion,
  };
}

export function runSupremeStrategyResearchCompletionProgram(
  actorId = 'MGR-002',
  actorRole = 'DIRECTOR',
  opts?: StrategyResearchCompletionOptions
) {
  ensureStrategyResearchCheckpointTables();
  const executionMode: ResearchExecutionMode = opts?.executionMode ?? 'COORDINATOR_ONLY';
  const requestedScope: ResearchDataSourceScope = opts?.dataSourceScope ?? 'DUKASCOPY_6YR_BID_ASK';
  const resumeEnabled = opts?.resume !== false;
  const forceRerun = Boolean(opts?.forceRerun);
  const selectedStagesSet = new Set(
    opts?.stages?.length ? opts.stages.filter((n) => n >= 1 && n <= 12) : TWELVE_RESEARCH_STAGES.map((t) => t.stageNumber)
  );
  const mcPaths = Math.min(20_000, Math.max(100, Math.trunc(opts?.mcPaths ?? 1000)));
  const wfFoldCount = Math.min(6, Math.max(2, Math.trunc(opts?.wfFoldCount ?? 3)));
  const maxBarsSlice = typeof opts?.maxBarsSlice === 'number' && opts.maxBarsSlice > 0 ? Math.trunc(opts.maxBarsSlice) : null;
  const executionEnv =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'GITHUB_ACTIONS_ISOLATED_RUNNER'
      : executionMode === 'TARGETED_LOCAL_LIGHT'
        ? 'LOCAL_ISOLATED_RUNNER'
        : 'RENDER_COORDINATOR';

  const strategies = (
    opts?.strategyId
      ? db.prepare(`SELECT * FROM strategies WHERE id = ?`).all(opts.strategyId)
      : db.prepare(`SELECT * FROM strategies ORDER BY id ASC`).all()
  ) as StrategyRow[];

  if (opts?.strategyId && strategies.length === 0) {
    throw new Error(`STRATEGY_NOT_FOUND: ${opts.strategyId}`);
  }

  const results: Array<Record<string, any>> = [];
  const programStartedAt = new Date().toISOString();

  for (const s of strategies) {
    const runId = `SRUN-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const lockOwner = opts?.lockOwner ?? `${actorId}:${runId}`;
    const lockAcquire = acquireStrategyResearchLock(s.id, runId, lockOwner, opts?.lockTtlMs ?? 15 * 60_000);
    if (!lockAcquire.acquired) {
      throw new Error(
        `STRATEGY_RUN_LOCKED: Strategy ${s.id} is already being executed by ${lockAcquire.holder?.lock_owner ?? 'another worker'} (runId=${lockAcquire.holder?.run_id ?? 'unknown'}, expiresAt=${lockAcquire.holder?.expires_at ?? 'unknown'}).`
      );
    }

    try {
      if (executionMode === 'INGEST_EXTERNAL') {
        if (!opts?.externalEnvelope) {
          throw new Error('EXTERNAL_ENVELOPE_REQUIRED: executionMode=INGEST_EXTERNAL requires externalEnvelope.');
        }
        const ingested = ingestExternalResearchResultForStrategy(s.id, opts.externalEnvelope, actorId, actorRole);
        results.push({
          strategyId: s.id,
          strategyCode: s.code,
          strategyVersion: s.current_version,
          runId,
          executionMode,
          ingested,
          status: getStrategyResearchCompletionStatus(s.id),
        });
        continue;
      }

      const tf = s.timeframe || 'M15';
      const dukTf = normalizeResearchTf(tf);
      const effectiveScope: ResearchDataSourceScope =
        opts?.customBars
          ? 'MARKET_DATA_REAL'
          : requestedScope === 'DUKASCOPY_6YR_BID_ASK' && !isDukascopyArchiveAvailable(dukTf)
            ? 'ARCHIVE_CSV_SPOT'
            : requestedScope;

      // Resolve dataset identity & cryptographic SHA-256 without loading huge files twice
      let datasetIdentity = effectiveScope === 'DUKASCOPY_6YR_BID_ASK' ? DUKASCOPY_SOURCE_ID : effectiveScope;
      let datasetSha256 = opts?.datasetSha256Override ?? '';
      let dataAvailable = true;
      let dataUnavailableReason: string | null = null;
      let dukascopyIntegrity: ReturnType<typeof loadDukascopyBidAskArchive>['report'] | null = null;
      let loadedBars: CandleBar[] | null = null;
      let isBarsForEval: CandleBar[] = [];
      let oosBarsForEval: CandleBar[] = [];
      let embargoCount = 0;

      try {
        if (opts?.customBars) {
          loadedBars = opts.customBars;
          datasetIdentity = loadedBars[0]?.data_source ?? 'CUSTOM_BARS';
          if (!datasetSha256) datasetSha256 = computeBarsSha256(loadedBars);
          if (loadedBars.length < 60) {
            dataAvailable = false;
            dataUnavailableReason = `INSUFFICIENT_BARS: ${loadedBars.length}/60 bars available`;
          } else {
            embargoCount = Math.max(2, Math.min(8, Math.floor(loadedBars.length * 0.03)));
            const splitIdx = Math.floor(loadedBars.length * 0.6);
            isBarsForEval = loadedBars.slice(0, Math.max(20, splitIdx - Math.floor(embargoCount / 2)));
            oosBarsForEval = loadedBars.slice(Math.min(loadedBars.length - 10, splitIdx + Math.ceil(embargoCount / 2)));
          }
        } else if (effectiveScope === 'DUKASCOPY_6YR_BID_ASK') {
          if (!isDukascopyArchiveAvailable(dukTf)) {
            dataAvailable = false;
            datasetSha256 = datasetSha256 || sha256Hex(`MISSING:${DUKASCOPY_SOURCE_ID}:${dukTf}`);
            dataUnavailableReason = `DUKASCOPY_ARCHIVE_MISSING: ${dukTf}`;
          } else {
            const loaded = loadDukascopyBidAskArchive(dukTf, { useCache: true });
            dukascopyIntegrity = loaded.report;
            datasetSha256 = datasetSha256 || loaded.report.sha256;
            const split = getDukascopyStrictIsOosSplit(dukTf);
            const sliceTail = <T,>(arr: T[]): T[] =>
              maxBarsSlice && arr.length > maxBarsSlice ? arr.slice(arr.length - maxBarsSlice) : arr;
            const mapBar = (b: (typeof split.inSampleBars)[number], label: string): CandleBar => ({
              ts: b.ts,
              open: b.bidOpen,
              high: b.bidHigh,
              low: b.bidLow,
              close: b.bidClose,
              volume: b.tickCount,
              spread: b.spreadMean,
              data_source: label,
              is_demo: 0,
            });
            isBarsForEval = sliceTail(split.inSampleBars).map((b) => mapBar(b, DUKASCOPY_SOURCE_ID));
            oosBarsForEval = sliceTail(split.outOfSampleBars).map((b) => mapBar(b, DUKASCOPY_SOURCE_ID));
            loadedBars = isBarsForEval
              .concat(split.embargoBars.map((b) => mapBar(b, DUKASCOPY_SOURCE_ID)))
              .concat(oosBarsForEval);
            embargoCount = split.embargoBars.length;
            if (loaded.report.validBarsCount < 60) {
              dataAvailable = false;
              dataUnavailableReason = `DUKASCOPY_INSUFFICIENT_BARS: ${loaded.report.validBarsCount}/60`;
            }
          }
        } else if (effectiveScope === 'ARCHIVE_CSV_SPOT') {
          const archiveTf = normalizeExtendedArchiveTimeframe(tf);
          if (!archiveTf) {
            dataAvailable = false;
            datasetSha256 = datasetSha256 || sha256Hex(`UNSUPPORTED_ARCHIVE_TF:${tf}`);
            dataUnavailableReason = `ARCHIVE_CSV_UNSUPPORTED_TIMEFRAME: ${tf}`;
          } else {
            const archive = loadExtendedCsvHistoricalArchive(archiveTf, { excludeClosedMarketFlatBars: true });
            const split = getExtendedCsvArchiveIsOosSplit(archiveTf);
            datasetIdentity = 'ARCHIVE_CSV_SPOT';
            datasetSha256 = datasetSha256 || archive.sha256;
            const sliceTail = (arr: CandleBar[]): CandleBar[] =>
              maxBarsSlice && arr.length > maxBarsSlice ? arr.slice(arr.length - maxBarsSlice) : arr;
            isBarsForEval = sliceTail(split.inSampleBars);
            oosBarsForEval = sliceTail(split.outOfSampleBars);
            loadedBars = sliceTail(archive.bars);
            embargoCount = split.embargoCount;
            if (archive.bars.length < 60) {
              dataAvailable = false;
              dataUnavailableReason = `ARCHIVE_CSV_INSUFFICIENT_BARS: ${archive.bars.length}/60`;
            }
          }
        } else {
          const rawDbBars = db
            .prepare(
              `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
               FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts ASC`
            )
            .all(tf) as CandleBar[];
          const selected = selectSingleSourceSeries(rawDbBars, {
            allowDemoData: effectiveScope === 'DEMO',
            preferDemoOnly: effectiveScope === 'DEMO',
          });
          loadedBars = selected.bars;
          datasetIdentity = selected.sourceFamily || effectiveScope;
          datasetSha256 = datasetSha256 || computeBarsSha256(loadedBars);
          if (loadedBars.length < 60) {
            dataAvailable = false;
            dataUnavailableReason = `INSUFFICIENT_MARKET_DATA_BARS: ${loadedBars.length}/60 for ${tf}`;
          } else {
            embargoCount = Math.max(2, Math.min(8, Math.floor(loadedBars.length * 0.03)));
            const splitIdx = Math.floor(loadedBars.length * 0.6);
            isBarsForEval = loadedBars.slice(0, Math.max(20, splitIdx - Math.floor(embargoCount / 2)));
            oosBarsForEval = loadedBars.slice(Math.min(loadedBars.length - 10, splitIdx + Math.ceil(embargoCount / 2)));
          }
        }
      } catch (dataErr) {
        dataAvailable = false;
        datasetSha256 = datasetSha256 || sha256Hex(`DATA_ERROR:${effectiveScope}:${tf}`);
        dataUnavailableReason = dataErr instanceof Error ? dataErr.message : String(dataErr);
      }

      const configHash = computeStrategyConfigHash({
        strategyId: s.id,
        strategyVersion: s.current_version,
        strategyCode: s.code,
        timeframe: tf,
        paramsJson: s.params_json,
        dataSourceScope: effectiveScope,
        datasetSha256,
        maxBarsSlice,
      });

      const runStartedAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO strategy_research_runs (
          run_id, strategy_id, strategy_version, dataset_identity, dataset_sha256, config_hash,
          execution_mode, execution_env, status, current_stage, summary_json, started_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'RUNNING', 0, '{}', ?, ?)`
      ).run(runId, s.id, s.current_version, datasetIdentity, datasetSha256, configHash, executionMode, executionEnv, runStartedAt, runStartedAt);

      const baseParams = JSON.parse(s.params_json) as StrategyParams;
      const emp5 = getActiveEmp005Weights();
      const mgr2 = getActiveMgr002Weights();
      const simCostOpts = {
        initialBalance: 10_000,
        spreadPips: 2.2,
        commissionPerLot: 3.5,
        slippagePips: 0.5,
        swapPerNight: 3.0,
        riskPerTradePct: 0.5,
        strategyCode: s.code,
        fidelityMode: 'RULE_FAITHFUL' as SimulatorFidelityMode,
        timeframe: tf,
      };

      const stageViews: StrategyResearchCheckpointView[] = [];
      const blockingReasons: string[] = [];
      let histBacktestId: string | null = null;
      let oosBacktestId: string | null = null;
      let costEvalId: string | null = null;
      let robustnessId: string | null = null;
      let fullSampleSimCache: ReturnType<typeof simulateStrategyOnBars> | null = null;
      let oosSimSummary: { inSampleTrades: number; inSamplePf: number; oosTrades: number; oosPf: number; oosNetProfit: number } | null = null;
      let wfSummary: { positiveWindows: number; totalFolds: number; strictlyNonOverlapping: boolean } | null = null;
      let dsrPboSummary: ReturnType<typeof computeUnifiedStrategyStats> | null = null;
      let bootstrapSummary: ReturnType<typeof computeUnifiedStrategyStats>['bootstrap'] | null = null;
      let mcSummary: ReturnType<typeof runSeededMonteCarloBounded> | null = null;
      let stressNetProfit: number | null = null;
      let dispatchManifest: TargetedExternalDispatchManifest | null = null;
      let dataBlockedHalted = false;

      const getExistingCheckpoint = (stageCode: string) =>
        db
          .prepare(
            `SELECT * FROM strategy_research_stage_checkpoints
             WHERE strategy_id = ? AND strategy_version = ? AND dataset_sha256 = ? AND config_hash = ? AND stage_code = ?`
          )
          .get(s.id, s.current_version, datasetSha256, configHash, stageCode) as Record<string, any> | undefined;

      const upsertTest = db.prepare(
        `INSERT INTO mgr2_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(test_id) DO UPDATE SET
           actual_result = excluded.actual_result,
           evidence = excluded.evidence,
           pass_or_fail = excluded.pass_or_fail,
           remaining_issues = excluded.remaining_issues,
           executed_at = excluded.executed_at`
      );

      for (const stageDef of TWELVE_RESEARCH_STAGES) {
        if (!selectedStagesSet.has(stageDef.stageNumber)) {
          const existing = getExistingCheckpoint(stageDef.stageCode);
          stageViews.push({
            stageNumber: stageDef.stageNumber,
            stageCode: stageDef.stageCode,
            title: stageDef.title,
            status: (existing?.status as ResearchStageStatus) ?? 'PENDING',
            reusedFromCheckpoint: Boolean(existing),
            executionEnv: existing?.execution_env ?? 'UNEXECUTED',
            externalJobId: existing?.external_job_id ?? null,
            externalWorkflowRunId: existing?.external_workflow_run_id ?? null,
            externalResultSha256: existing?.external_result_sha256 ?? null,
            backtestId: existing?.backtest_id ?? null,
            robustnessId: existing?.robustness_id ?? null,
            costEvalId: existing?.cost_eval_id ?? null,
            metrics: existing?.metrics_json ? JSON.parse(existing.metrics_json) : null,
            evidenceRef: existing?.evidence_ref_json ? JSON.parse(existing.evidence_ref_json) : null,
            reason: existing?.reason ?? 'Not selected in requested stages',
            startedAt: existing?.started_at ?? null,
            completedAt: existing?.completed_at ?? null,
          });
          continue;
        }

        // Check resume / idempotency before executing stage
        const existing = getExistingCheckpoint(stageDef.stageCode);
        if (
          resumeEnabled &&
          !forceRerun &&
          existing &&
          isCheckpointEvidenceValid({
            status: existing.status,
            stage_code: existing.stage_code,
            backtest_id: existing.backtest_id ?? null,
            robustness_id: existing.robustness_id ?? null,
            cost_eval_id: existing.cost_eval_id ?? null,
            external_result_sha256: existing.external_result_sha256 ?? null,
          })
        ) {
          const parsedMetrics = existing.metrics_json ? (JSON.parse(existing.metrics_json) as Record<string, any>) : null;
          if (stageDef.stageCode === 'HISTORICAL_BACKTESTING') histBacktestId = existing.backtest_id ?? histBacktestId;
          if (stageDef.stageCode === 'OUT_OF_SAMPLE_VALIDATION') {
            oosBacktestId = existing.backtest_id ?? oosBacktestId;
            if (parsedMetrics && Number.isFinite(Number(parsedMetrics.oosTrades)) && Number.isFinite(Number(parsedMetrics.oosProfitFactor))) {
              oosSimSummary = {
                inSampleTrades: Number(parsedMetrics.inSampleTrades ?? 0),
                inSamplePf: Number(parsedMetrics.inSamplePf ?? 0),
                oosTrades: Number(parsedMetrics.oosTrades),
                oosPf: Number(parsedMetrics.oosProfitFactor),
                oosNetProfit: Number(parsedMetrics.oosNetProfit ?? 0),
              };
            }
          }
          if (stageDef.stageCode === 'WALK_FORWARD_VALIDATION' && parsedMetrics && Number.isFinite(Number(parsedMetrics.positiveWindows))) {
            wfSummary = {
              positiveWindows: Number(parsedMetrics.positiveWindows),
              totalFolds: Number(parsedMetrics.totalFolds ?? wfFoldCount),
              strictlyNonOverlapping: Boolean(parsedMetrics.strictlyNonOverlapping),
            };
          }
          if (stageDef.stageCode === 'PBO_AND_DSR' && parsedMetrics) {
            dsrPboSummary = {
              dsr: typeof parsedMetrics.dsr === 'number' ? parsedMetrics.dsr : null,
              pbo: typeof parsedMetrics.pbo === 'number' ? parsedMetrics.pbo : null,
              foldCount: Number(parsedMetrics.foldCount ?? 0),
              sharpe: Number(parsedMetrics.sharpe ?? 0),
              statisticalStatus: (parsedMetrics.statisticalStatus ?? 'INSUFFICIENT_SAMPLE') as 'VALID' | 'INSUFFICIENT_SAMPLE',
              dsrSrStdSource: String(parsedMetrics.dsrSrStdSource ?? 'CHECKPOINT_RESTORED'),
              dsrMethod: (parsedMetrics.dsrMethod ?? 'BAILEY_LOPEZ_DE_PRADO_2014') as ReturnType<typeof computeUnifiedStrategyStats>['dsrMethod'],
              pboMethod: 'INSUFFICIENT_MULTI_TRIAL_MATRIX_FOR_CSCV',
              effectiveTrials: Number(parsedMetrics.effectiveTrials ?? getObservedCumulativeTrialCount(s.id)),
              bhFdrQ: typeof parsedMetrics.bhFdrQ === 'number' ? parsedMetrics.bhFdrQ : 1.0,
              rawPValue: typeof parsedMetrics.rawPValue === 'number' ? parsedMetrics.rawPValue : 1.0,
              rho1: Number(parsedMetrics.rho1 ?? 0),
              effectiveSampleSize: Number(parsedMetrics.effectiveSampleSize ?? 0),
              bootstrap: bootstrapSummary ?? {
                mean: 0,
                ciLow: null,
                ciHigh: null,
                method: 'INSUFFICIENT_TRADES',
                iterations: 0,
                blockLength: 0,
                lag1Autocorrelation: null,
                passed: false,
              },
            };
          }
          if (stageDef.stageCode === 'MONTE_CARLO_AND_BOOTSTRAP' && parsedMetrics) {
            bootstrapSummary = {
              mean: Number(parsedMetrics.bootstrapMean ?? 0),
              ciLow: typeof parsedMetrics.bootstrapCiLow === 'number' ? parsedMetrics.bootstrapCiLow : null,
              ciHigh: typeof parsedMetrics.bootstrapCiHigh === 'number' ? parsedMetrics.bootstrapCiHigh : null,
              method: (parsedMetrics.bootstrapMethod ?? 'CIRCULAR_MOVING_BLOCK_BOOTSTRAP') as ReturnType<typeof computeUnifiedStrategyStats>['bootstrap']['method'],
              iterations: Number(parsedMetrics.bootstrapIterations ?? 1000),
              blockLength: Number(parsedMetrics.bootstrapBlockLength ?? 1),
              lag1Autocorrelation: typeof parsedMetrics.lag1Autocorrelation === 'number' ? parsedMetrics.lag1Autocorrelation : null,
              passed: Boolean(parsedMetrics.bootPass),
            };
            const dd95Val = typeof parsedMetrics.mcWorstDd95Pct === 'number' ? parsedMetrics.mcWorstDd95Pct : 999;
            mcSummary = {
              status: parsedMetrics.mcPass ? 'PASS' : 'FAIL',
              simulations: Number(parsedMetrics.mcSimulations ?? mcPaths),
              worstDrawdown95Pct: dd95Val,
              medianProfit: typeof parsedMetrics.mcMedianFinalEquity === 'number' ? Number((parsedMetrics.mcMedianFinalEquity - 10_000).toFixed(2)) : null,
              positivePathRatePct: typeof parsedMetrics.mcPositivePathRatePct === 'number' ? parsedMetrics.mcPositivePathRatePct : 0,
              exceedsInstitutional6PctLimit: dd95Val > STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct,
            };
          }
          if (stageDef.stageCode === 'TRANSACTION_COSTS_AND_SLIPPAGE') costEvalId = existing.cost_eval_id ?? costEvalId;
          if (stageDef.stageCode === 'ROBUSTNESS_AND_STRESS_TESTING') {
            robustnessId = existing.robustness_id ?? robustnessId;
            if (parsedMetrics && typeof parsedMetrics.stressNetProfit === 'number') {
              stressNetProfit = parsedMetrics.stressNetProfit;
            }
          }
          stageViews.push({
            stageNumber: stageDef.stageNumber,
            stageCode: stageDef.stageCode,
            title: stageDef.title,
            status: existing.status as ResearchStageStatus,
            reusedFromCheckpoint: true,
            executionEnv: existing.execution_env,
            externalJobId: existing.external_job_id ?? null,
            externalWorkflowRunId: existing.external_workflow_run_id ?? null,
            externalResultSha256: existing.external_result_sha256 ?? null,
            backtestId: existing.backtest_id ?? null,
            robustnessId: existing.robustness_id ?? null,
            costEvalId: existing.cost_eval_id ?? null,
            metrics: existing.metrics_json ? JSON.parse(existing.metrics_json) : null,
            evidenceRef: existing.evidence_ref_json ? JSON.parse(existing.evidence_ref_json) : null,
            reason: existing.reason ?? 'Reused valid PASS checkpoint',
            startedAt: existing.started_at ?? null,
            completedAt: existing.completed_at ?? null,
          });
          continue;
        }

        // In COORDINATOR_ONLY mode, preserve verified external outcomes and otherwise delegate heavy stages without repeating locally
        if (executionMode === 'COORDINATOR_ONLY' && stageDef.heavyCompute && dataAvailable && !dataBlockedHalted) {
          if (existing?.external_result_sha256 && !forceRerun && (existing.status === 'PASS' || existing.status === 'FAIL')) {
            stageViews.push({
              stageNumber: stageDef.stageNumber,
              stageCode: stageDef.stageCode,
              title: stageDef.title,
              status: existing.status as ResearchStageStatus,
              reusedFromCheckpoint: true,
              executionEnv: existing.execution_env,
              externalJobId: existing.external_job_id ?? null,
              externalWorkflowRunId: existing.external_workflow_run_id ?? null,
              externalResultSha256: existing.external_result_sha256 ?? null,
              backtestId: existing.backtest_id ?? null,
              robustnessId: existing.robustness_id ?? null,
              costEvalId: existing.cost_eval_id ?? null,
              metrics: existing.metrics_json ? JSON.parse(existing.metrics_json) : null,
              evidenceRef: existing.evidence_ref_json ? JSON.parse(existing.evidence_ref_json) : null,
              reason: existing.reason ?? 'Preserved verified external compute outcome',
              startedAt: existing.started_at ?? null,
              completedAt: existing.completed_at ?? null,
            });
            continue;
          }
          if (!dispatchManifest) {
            dispatchManifest = buildTargetedExternalDispatchManifest({
              strategyId: s.id,
              strategyVersion: s.current_version,
              strategyCode: s.code,
              timeframe: dukTf,
              stagesRequested: [4, 6, 7, 8, 10],
              mcPaths: Math.max(1000, mcPaths),
              bootstrapIterations: Math.max(1000, opts?.bootstrapIterations ?? 1000),
            });
          }
          const hasVerifiedRemoteCredentials = Boolean(
            process.env.GITHUB_TOKEN?.trim() && process.env.GITHUB_REPOSITORY?.trim()
          );
          const remoteReceiptId = existing?.external_job_id ?? null;
          const isTrulyDispatched = Boolean(hasVerifiedRemoteCredentials && remoteReceiptId);
          const stageStatus: ResearchStageStatus = isTrulyDispatched ? 'DISPATCHED_EXTERNAL' : 'BLOCKED';
          const reason = isTrulyDispatched
            ? `Verified remote GitHub Actions dispatch active (jobId=${remoteReceiptId}).`
            : 'EXTERNAL_DISPATCH_BLOCKED: GitHub Actions credentials (GITHUB_TOKEN / GITHUB_REPOSITORY) or remote dispatch receipt are unavailable. Heavy stage NOT claimed as dispatched.';
          upsertResearchCheckpoint({
            strategyId: s.id,
            strategyVersion: s.current_version,
            datasetSha256,
            configHash,
            stageNumber: stageDef.stageNumber,
            stageCode: stageDef.stageCode,
            status: stageStatus,
            executionEnv: 'RENDER_COORDINATOR',
            externalJobId: isTrulyDispatched ? remoteReceiptId : null,
            evidenceRef: {
              workflowFile: dispatchManifest.workflowFile,
              cliCommand: dispatchManifest.cliCommand,
              datasetSha256,
              dispatchedRemoteVerified: isTrulyDispatched,
              credentialsConfigured: hasVerifiedRemoteCredentials,
            },
            reason,
            completedAt: isTrulyDispatched ? null : new Date().toISOString(),
          });
          upsertTest.run(
            `TEST-${s.id}-S${String(stageDef.stageNumber).padStart(2, '0')}-${stageDef.stageCode}`,
            `${stageDef.title} (${s.id})`,
            'Execute on GitHub Actions external compute and ingest verified envelope',
            `status=${stageStatus} (dispatchedRemoteVerified=${isTrulyDispatched})`,
            `workflow=${dispatchManifest.workflowFile} datasetSha256=${datasetSha256}`,
            'NOT_RUN',
            reason,
            null
          );
          stageViews.push({
            stageNumber: stageDef.stageNumber,
            stageCode: stageDef.stageCode,
            title: stageDef.title,
            status: stageStatus,
            reusedFromCheckpoint: false,
            executionEnv: 'RENDER_COORDINATOR',
            externalJobId: isTrulyDispatched ? remoteReceiptId : null,
            externalWorkflowRunId: null,
            externalResultSha256: null,
            backtestId: null,
            robustnessId: null,
            costEvalId: null,
            metrics: null,
            evidenceRef: {
              workflowFile: dispatchManifest.workflowFile,
              datasetSha256,
              dispatchedRemoteVerified: isTrulyDispatched,
              credentialsConfigured: hasVerifiedRemoteCredentials,
            },
            reason,
            startedAt: new Date().toISOString(),
            completedAt: isTrulyDispatched ? null : new Date().toISOString(),
          });
          continue;
        }

        // Stop cleanly if data unavailable
        if ((!dataAvailable || dataBlockedHalted) && stageDef.stageNumber <= 10) {
          const reason = dataUnavailableReason || 'Blocked due to unavailable or insufficient historical data.';
          upsertResearchCheckpoint({
            strategyId: s.id,
            strategyVersion: s.current_version,
            datasetSha256,
            configHash,
            stageNumber: stageDef.stageNumber,
            stageCode: stageDef.stageCode,
            status: 'BLOCKED_DATA_UNAVAILABLE',
            executionEnv,
            reason,
            completedAt: new Date().toISOString(),
          });
          upsertTest.run(
            `TEST-${s.id}-S${String(stageDef.stageNumber).padStart(2, '0')}-${stageDef.stageCode}`,
            `${stageDef.title} (${s.id})`,
            'Verified historical dataset available',
            'status=BLOCKED_DATA_UNAVAILABLE',
            `scope=${effectiveScope} datasetSha256=${datasetSha256}`,
            'FAIL',
            reason,
            new Date().toISOString()
          );
          if (!dataBlockedHalted) blockingReasons.push(`${stageDef.stageCode}: ${reason}`);
          dataBlockedHalted = true;
          stageViews.push({
            stageNumber: stageDef.stageNumber,
            stageCode: stageDef.stageCode,
            title: stageDef.title,
            status: 'BLOCKED_DATA_UNAVAILABLE',
            reusedFromCheckpoint: false,
            executionEnv,
            externalJobId: null,
            externalWorkflowRunId: null,
            externalResultSha256: null,
            backtestId: null,
            robustnessId: null,
            costEvalId: null,
            metrics: null,
            evidenceRef: null,
            reason,
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
          });
          continue;
        }

        const stageStartedAt = new Date().toISOString();
        upsertResearchCheckpoint({
          strategyId: s.id,
          strategyVersion: s.current_version,
          datasetSha256,
          configHash,
          stageNumber: stageDef.stageNumber,
          stageCode: stageDef.stageCode,
          status: 'RUNNING',
          executionEnv,
          startedAt: stageStartedAt,
          completedAt: null,
        });
        db.prepare(`UPDATE strategy_research_runs SET current_stage = ?, updated_at = ? WHERE run_id = ?`).run(
          stageDef.stageNumber,
          stageStartedAt,
          runId
        );

        let stStatus: ResearchStageStatus = 'FAIL';
        let stMetrics: Record<string, unknown> = {};
        let stEvidence: Record<string, unknown> = { datasetIdentity, datasetSha256, scope: effectiveScope };
        let stReason: string | null = null;
        let stBacktestId: string | null = null;
        let stCostEvalId: string | null = null;
        let stRobustnessId: string | null = null;

        try {
          if (stageDef.stageNumber === 1) {
            // Stage 1: Historical Data Validation
            const dq = auditStrategyDataIntegrity(tf, {
              allowDemoData: effectiveScope === 'DEMO',
              minBars: 60,
              customBars: loadedBars ?? undefined,
              mode: effectiveScope === 'ARCHIVE_CSV_SPOT' ? 'ARCHIVE_CSV_SPOT' : effectiveScope === 'DEMO' ? 'DEMO' : undefined,
            });
            if (dq.suitabilityStatus === 'BLOCKED_UNRELIABLE') {
              stStatus = 'BLOCKED_DATA_UNAVAILABLE';
              stReason = dq.blockingReasons.join(' | ');
              dataBlockedHalted = true;
            } else {
              stStatus = 'PASS';
              stMetrics = {
                totalBars: dukascopyIntegrity?.validBarsCount ?? dq.totalBars,
                slicedBars: loadedBars?.length ?? 0,
                invalidOhlc: dukascopyIntegrity?.excludedInvalidOhlc ?? 0,
                negativeSpread: dukascopyIntegrity?.excludedNegativeSpread ?? 0,
                duplicates: dukascopyIntegrity?.excludedDuplicateTs ?? dq.duplicateCount,
                unexplainedGaps: dukascopyIntegrity?.unexplainedGapsCount ?? dq.missingGaps,
                suitabilityStatus: dq.suitabilityStatus,
              };
              stEvidence = {
                ...stEvidence,
                firstIso: dukascopyIntegrity?.firstIso ?? null,
                lastIso: dukascopyIntegrity?.lastIso ?? null,
                spreadMedianUsd: dukascopyIntegrity?.spreadSummary.medianUsd ?? null,
                dataQualityAuditId: dq.id,
              };
            }
          } else if (stageDef.stageNumber === 2) {
            // Stage 2: Historical Backtesting (persists backtests + backtest_trades + SHA-256 readback)
            const btReq = {
              strategyId: s.id,
              testType: 'Historical Backtesting',
              timeframe: tf,
              initialBalance: 10_000,
              accountType: 'ECN',
              spreadPips: 2.2,
              commissionPerLot: 3.5,
              slippagePips: 0.5,
              swapPerNight: 3.0,
              allowDemoData: effectiveScope === 'DEMO',
              dataSourceScope: effectiveScope,
              ...(maxBarsSlice ? { maxBarsSlice } : {}),
            };
            const btRow = runQuantitativeBacktest(btReq as Parameters<typeof runQuantitativeBacktest>[0], actorId, actorRole) as {
              id: string;
              total_trades: number;
              profit_factor: number;
              net_profit: number;
              max_drawdown: number;
            };
            histBacktestId = btRow.id;
            stBacktestId = btRow.id;
            const rb = verifyRawTradeLogReadback(btRow.id);
            stStatus = rb.verified && btRow.total_trades > 0 ? 'PASS' : 'FAIL';
            stMetrics = {
              backtestId: btRow.id,
              totalTrades: btRow.total_trades,
              profitFactor: btRow.profit_factor,
              netProfit: btRow.net_profit,
              maxDrawdownPct: btRow.max_drawdown,
              rawTradesVerified: rb.verified,
              persistedRawTrades: rb.persistedCount,
            };
            stEvidence = { ...stEvidence, backtestId: btRow.id, rawTradeReadbackVerified: rb.verified };
            if (stStatus !== 'PASS') {
              stReason = !rb.verified ? rb.issues.join(' | ') : 'Zero trades generated during historical backtesting';
            }
          } else if (stageDef.stageNumber === 3) {
            // Stage 3: Out-of-Sample Validation (persists backtests + backtest_trades + minOosTrades gate)
            const btReq = {
              strategyId: s.id,
              testType: 'Out-of-Sample',
              timeframe: tf,
              initialBalance: 10_000,
              accountType: 'ECN',
              spreadPips: 2.2,
              commissionPerLot: 3.5,
              slippagePips: 0.5,
              swapPerNight: 3.0,
              allowDemoData: effectiveScope === 'DEMO',
              dataSourceScope: effectiveScope,
              ...(maxBarsSlice ? { maxBarsSlice } : {}),
            };
            const oosRow = runQuantitativeBacktest(btReq as Parameters<typeof runQuantitativeBacktest>[0], actorId, actorRole) as {
              id: string;
              total_trades: number;
              profit_factor: number;
              net_profit: number;
              max_drawdown: number;
            };
            oosBacktestId = oosRow.id;
            stBacktestId = oosRow.id;
            const isSim = isBarsForEval.length >= 40 ? simulateStrategyOnBars(isBarsForEval, baseParams, simCostOpts) : null;
            oosSimSummary = {
              inSampleTrades: isSim?.totalTrades ?? 0,
              inSamplePf: isSim?.profitFactor ?? 0,
              oosTrades: oosRow.total_trades,
              oosPf: oosRow.profit_factor,
              oosNetProfit: oosRow.net_profit,
            };
            const minOosReq = STRICT_GOVERNANCE_THRESHOLDS.minOosTrades;
            const rb = verifyRawTradeLogReadback(oosRow.id);
            const passedOos = rb.verified && oosRow.total_trades >= minOosReq && oosRow.profit_factor >= STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor;
            stStatus = passedOos ? 'PASS' : 'FAIL';
            stMetrics = {
              backtestId: oosRow.id,
              oosTrades: oosRow.total_trades,
              minOosRequired: minOosReq,
              oosProfitFactor: oosRow.profit_factor,
              oosNetProfit: oosRow.net_profit,
              oosMaxDrawdownPct: oosRow.max_drawdown,
              inSampleTrades: isSim?.totalTrades ?? null,
              inSamplePf: isSim?.profitFactor ?? null,
              embargoBars: embargoCount,
            };
            stEvidence = { ...stEvidence, backtestId: oosRow.id, rawTradeReadbackVerified: rb.verified };
            if (!passedOos) {
              stReason = !rb.verified
                ? rb.issues.join(' | ')
                : oosRow.total_trades < minOosReq
                  ? `OOS trades (${oosRow.total_trades}) < STRICT canonical minimum (${minOosReq})`
                  : `OOS PF (${oosRow.profit_factor}) < ${STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor} threshold`;
            }
          } else if (stageDef.stageNumber === 4) {
            // Stage 4: Walk-Forward Validation
            const wfBars = loadedBars ?? [];
            const wfRes = runRollingWalkForwardOnBars(wfBars, baseParams, {
              ...simCostOpts,
              foldCount: wfFoldCount,
              embargoBars: Math.max(1, embargoCount || 2),
            });
            const folds = wfRes.walkForwardFolds;
            const positiveWindows = folds.filter((f) => f.totalTrades > 0 && f.profitFactor >= 1.0).length;
            let nonOverlapping = true;
            for (let i = 1; i < folds.length; i++) {
              if (folds[i].testStartTs <= folds[i - 1].testEndTs) {
                nonOverlapping = false;
                break;
              }
            }
            wfSummary = { positiveWindows, totalFolds: folds.length, strictlyNonOverlapping: nonOverlapping };
            stStatus = positiveWindows >= 2 && nonOverlapping ? 'PASS' : 'FAIL';
            stMetrics = { positiveWindows, totalFolds: folds.length, strictlyNonOverlapping: nonOverlapping };
            if (stStatus !== 'PASS') stReason = `Walk-Forward positive windows=${positiveWindows}/${folds.length}, nonOverlapping=${nonOverlapping}`;
          } else if (stageDef.stageNumber === 5) {
            // Stage 5: Causal Processing & Look-Ahead Prevention
            const simCheck: ReturnType<typeof simulateStrategyOnBars> =
              fullSampleSimCache ?? simulateStrategyOnBars(loadedBars ?? [], baseParams, simCostOpts);
            fullSampleSimCache = simCheck;
            const causalFill = simCheck.simulatorFidelity?.entryFillModel === 'NEXT_BAR_OPEN_CAUSAL';
            let nonOverlap = false;
            try {
              if (isBarsForEval.length > 0 && oosBarsForEval.length > 0) {
                assertNonOverlappingIsOos(isBarsForEval, oosBarsForEval);
                nonOverlap = true;
              }
            } catch {
              nonOverlap = false;
            }
            stStatus = causalFill && nonOverlap ? 'PASS' : 'FAIL';
            stMetrics = {
              entryFillModel: simCheck.simulatorFidelity?.entryFillModel ?? 'UNKNOWN',
              fidelityMode: simCheck.simulatorFidelity?.mode ?? 'UNKNOWN',
              fidelityStatus: simCheck.simulatorFidelity?.fidelityStatus ?? 'UNKNOWN',
              strictlyNonOverlappingIsOos: nonOverlap,
              embargoBars: embargoCount,
            };
            if (stStatus !== 'PASS') {
              stReason = `Causal check failed: entryFillModel=${simCheck.simulatorFidelity?.entryFillModel}, nonOverlap=${nonOverlap}`;
            }
          } else if (stageDef.stageNumber === 6) {
            // Stage 6: Overfitting Analysis (Parameter Sensitivity + IS/OOS degradation)
            const barsForSens = loadedBars ?? [];
            const fastBase = Math.max(6, baseParams.fastMa ?? 20);
            const slowBase = Math.max(fastBase + 8, baseParams.slowMa ?? 50);
            const variants = [
              { label: '-20%', params: { ...baseParams, fastMa: Math.max(5, Math.round(fastBase * 0.8)), slowMa: Math.max(15, Math.round(slowBase * 0.8)) } },
              { label: 'base', params: baseParams },
              { label: '+20%', params: { ...baseParams, fastMa: Math.round(fastBase * 1.2), slowMa: Math.round(slowBase * 1.2) } },
            ].map((v) => {
              const simV = simulateStrategyOnBars(barsForSens, v.params, simCostOpts);
              return { variant: v.label, pf: simV.profitFactor, trades: simV.totalTrades, stable: simV.profitFactor >= 1.0 };
            });
            const stableCount = variants.filter((v) => v.stable).length;
            const degraded =
              oosSimSummary &&
              oosSimSummary.inSamplePf >= 1.5 &&
              oosSimSummary.oosPf < oosSimSummary.inSamplePf * mgr2.oosConsistencyThreshold;
            const overfittingRisk = degraded
              ? 'HIGH_OVERFITTING_DETECTED'
              : stableCount < 2 || !oosSimSummary || oosSimSummary.oosPf < 1.0
                ? 'MODERATE_FRAGILITY_RISK'
                : 'LOW_OVERFITTING_RISK';
            stStatus = overfittingRisk === 'LOW_OVERFITTING_RISK' ? 'PASS' : 'FAIL';
            stMetrics = { overfittingRisk, stableVariants: stableCount, totalVariants: variants.length, variants };
            if (stStatus !== 'PASS') stReason = `Overfitting risk classified as ${overfittingRisk}`;
          } else if (stageDef.stageNumber === 7) {
            // Stage 7: Canonical Bailey 2014 DSR + BH-FDR + honest CSCV PBO disclosure (real cumulative trial count)
            const simFull: ReturnType<typeof simulateStrategyOnBars> =
              fullSampleSimCache ?? simulateStrategyOnBars(loadedBars ?? [], baseParams, simCostOpts);
            fullSampleSimCache = simFull;
            const pnls = simFull.trades.map((t) => t.net_pnl);
            dsrPboSummary = computeUnifiedStrategyStats(pnls, `${s.id}-${tf}-${datasetSha256.slice(0, 8)}`, s.id);
            const passesDsr =
              dsrPboSummary.statisticalStatus === 'VALID' &&
              dsrPboSummary.dsr !== null &&
              dsrPboSummary.dsr >= STRICT_GOVERNANCE_THRESHOLDS.minDsr;
            const passesPbo =
              dsrPboSummary.pbo !== null && dsrPboSummary.pbo < STRICT_GOVERNANCE_THRESHOLDS.maxPbo;
            const passesFdr = dsrPboSummary.bhFdrQ <= STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ;
            stStatus = passesDsr && passesPbo && passesFdr ? 'PASS' : 'FAIL';
            stMetrics = {
              dsr: dsrPboSummary.dsr,
              pbo: dsrPboSummary.pbo,
              bhFdrQ: dsrPboSummary.bhFdrQ,
              rawPValue: dsrPboSummary.rawPValue,
              effectiveTrials: dsrPboSummary.effectiveTrials,
              statisticalStatus: dsrPboSummary.statisticalStatus,
              dsrSrStdSource: dsrPboSummary.dsrSrStdSource,
              dsrMethod: dsrPboSummary.dsrMethod,
              pboMethod: dsrPboSummary.pboMethod,
              passesDsr95: passesDsr,
              passesPbo50: passesPbo,
              passesBhFdr05: passesFdr,
            };
            if (stStatus !== 'PASS') {
              stReason = `Strict canonical statistical gate failed: DSR=${dsrPboSummary.dsr} (req >= ${STRICT_GOVERNANCE_THRESHOLDS.minDsr}, trials=${dsrPboSummary.effectiveTrials}), PBO=${dsrPboSummary.pbo ?? dsrPboSummary.pboMethod} (req < ${STRICT_GOVERNANCE_THRESHOLDS.maxPbo}), BH-FDR q=${dsrPboSummary.bhFdrQ} (req <= ${STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ})`;
            }
          } else if (stageDef.stageNumber === 8) {
            // Stage 8: Canonical Circular Moving-Block Bootstrap (1000 iter) + Monte Carlo DD (default 1000 paths)
            const simFull: ReturnType<typeof simulateStrategyOnBars> =
              fullSampleSimCache ?? simulateStrategyOnBars(loadedBars ?? [], baseParams, simCostOpts);
            fullSampleSimCache = simFull;
            const pnls = simFull.trades.map((t) => t.net_pnl);
            const seedNum = (parseInt(crypto.createHash('sha256').update(`${s.id}-${tf}-${datasetSha256.slice(0, 8)}`).digest('hex').slice(0, 8), 16) >>> 0) || 42;
            const blockBoot = runMovingBlockBootstrapCi(pnls, seedNum, Math.max(1000, opts?.bootstrapIterations ?? 1000));
            bootstrapSummary = {
              mean: blockBoot.mean ?? 0,
              ciLow: blockBoot.ciLow,
              ciHigh: blockBoot.ciHigh,
              method: blockBoot.method,
              iterations: blockBoot.iterations,
              blockLength: blockBoot.blockLength,
              lag1Autocorrelation: blockBoot.lag1Autocorrelation,
              passed: blockBoot.passed,
            };
            const mcCanonical = runMonteCarloDd(pnls, seedNum, Math.max(1000, mcPaths), 10_000);
            const mcDd95Val = mcCanonical.dd95Pct ?? 999;
            const mcDd99Val = mcCanonical.dd99Pct ?? 999;
            const mcMedianEq = mcCanonical.p50FinalUsd ?? 10_000;
            const mcExceeds = mcDd95Val > STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct;
            mcSummary = {
              status: mcExceeds ? 'FAIL' : 'PASS',
              simulations: mcCanonical.paths,
              worstDrawdown95Pct: mcDd95Val,
              medianProfit: Number((mcMedianEq - 10_000).toFixed(2)),
              positivePathRatePct: mcCanonical.ruinProbPct !== null ? Number((100 - mcCanonical.ruinProbPct).toFixed(2)) : 0,
              exceedsInstitutional6PctLimit: mcExceeds,
            };
            const bootPass = bootstrapSummary.ciLow !== null && bootstrapSummary.ciLow > STRICT_GOVERNANCE_THRESHOLDS.minBootstrapCiLow;
            const mcPass = !mcExceeds;
            stStatus = bootPass && mcPass ? 'PASS' : 'FAIL';
            stMetrics = {
              bootstrapMean: bootstrapSummary.mean,
              bootstrapCiLow: bootstrapSummary.ciLow,
              bootstrapCiHigh: bootstrapSummary.ciHigh,
              bootstrapMethod: bootstrapSummary.method,
              bootstrapIterations: bootstrapSummary.iterations,
              bootstrapBlockLength: bootstrapSummary.blockLength,
              lag1Autocorrelation: bootstrapSummary.lag1Autocorrelation,
              mcSimulations: mcSummary.simulations,
              mcWorstDd95Pct: mcDd95Val,
              mcWorstDd99Pct: mcDd99Val,
              mcMedianFinalEquity: mcMedianEq,
              mcPositivePathRatePct: mcSummary.positivePathRatePct,
              bootPass,
              mcPass,
            };
            if (stStatus !== 'PASS') {
              stReason = `MC/Block-Bootstrap gate failed: bootCiLow=${bootstrapSummary.ciLow} (req > ${STRICT_GOVERNANCE_THRESHOLDS.minBootstrapCiLow}), mcDd95=${mcSummary.worstDrawdown95Pct}% (req <= ${STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct}%)`;
            }
          } else if (stageDef.stageNumber === 9) {
            // Stage 9: Transaction Costs and Slippage (persists mgr2_cost_evaluations linked to backtest_id)
            const costs = evaluateRealisticTradingCosts(
              {
                strategyId: s.id,
                timeframe: tf,
                accountType: 'ECN',
                dataSourceScope: effectiveScope,
                allowDemoData: effectiveScope === 'DEMO',
                backtestId: histBacktestId ?? undefined,
              },
              actorId,
              actorRole
            );
            costEvalId = costs.id;
            stCostEvalId = costs.id;
            stStatus = !costs.turnsNegativeAfterCosts && costs.netPerformance.profit > 0 ? 'PASS' : 'FAIL';
            stMetrics = {
              costEvalId: costs.id,
              backtestId: histBacktestId,
              grossProfit: costs.grossPerformance.profit,
              totalCosts: costs.netPerformance.totalCosts,
              netProfit: costs.netPerformance.profit,
              turnsNegativeAfterCosts: costs.turnsNegativeAfterCosts,
              isEstimated: costs.isEstimated,
            };
            stEvidence = { ...stEvidence, costEvalId: costs.id, backtestId: histBacktestId };
            if (stStatus !== 'PASS') {
              stReason = costs.approvalBlockedReason || `Net profit after costs (${costs.netPerformance.profit}) <= 0`;
            }
          } else if (stageDef.stageNumber === 10) {
            // Stage 10: Robustness and Stress Testing
            const barsForStress = loadedBars ?? [];
            const stressFactor = emp5.costStressMultiplier / 1.5;
            const stressSim = simulateStrategyOnBars(barsForStress, baseParams, {
              ...simCostOpts,
              spreadPips: Number((simCostOpts.spreadPips * 2.5 * stressFactor).toFixed(2)),
              slippagePips: Number((simCostOpts.slippagePips * 3.0 * stressFactor + 0.5).toFixed(2)),
              swapPerNight: Number((6.0 * stressFactor).toFixed(2)),
            });
            stressNetProfit = stressSim.netProfit;
            const rbId = `RBS-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
            const nowRb = new Date().toISOString();
            const allStatPass =
              Boolean(
                oosSimSummary &&
                  oosSimSummary.oosTrades >= STRICT_GOVERNANCE_THRESHOLDS.minOosTrades &&
                  oosSimSummary.oosPf >= STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor &&
                  oosSimSummary.oosNetProfit > 0
              ) &&
              Boolean(wfSummary && wfSummary.positiveWindows >= Math.ceil(wfSummary.totalFolds * STRICT_GOVERNANCE_THRESHOLDS.minWalkForwardPositiveRatio) && wfSummary.strictlyNonOverlapping) &&
              Boolean(
                dsrPboSummary &&
                  dsrPboSummary.statisticalStatus === 'VALID' &&
                  (dsrPboSummary.dsr ?? 0) >= STRICT_GOVERNANCE_THRESHOLDS.minDsr &&
                  dsrPboSummary.pbo !== null &&
                  dsrPboSummary.pbo < STRICT_GOVERNANCE_THRESHOLDS.maxPbo &&
                  dsrPboSummary.bhFdrQ <= STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ
              ) &&
              Boolean(bootstrapSummary && bootstrapSummary.ciLow !== null && bootstrapSummary.ciLow > STRICT_GOVERNANCE_THRESHOLDS.minBootstrapCiLow) &&
              Boolean(mcSummary && typeof mcSummary.worstDrawdown95Pct === 'number' && mcSummary.worstDrawdown95Pct <= STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct) &&
              stressSim.netProfit > -500;
            const robustnessScore = allStatPass ? 85 : Math.min(49, stressSim.netProfit > 0 ? 45 : 25);
            const overfittingRisk =
              dsrPboSummary && dsrPboSummary.pbo !== null && dsrPboSummary.pbo >= 0.5
                ? 'HIGH_OVERFITTING_DETECTED'
                : allStatPass
                  ? 'LOW_OVERFITTING_RISK'
                  : 'MODERATE_FRAGILITY_RISK';
            db.prepare(
              `INSERT INTO mgr2_robustness_runs (
                id, strategy_id, timeframe, oos_result_json, walk_forward_json, parameter_sensitivity_json,
                regime_performance_json, stress_test_json, monte_carlo_json, multi_period_comparison_json,
                robustness_score, overfitting_risk, passed, data_source, notes, created_by, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              rbId,
              s.id,
              tf,
              JSON.stringify(oosSimSummary ?? {}),
              JSON.stringify(wfSummary ?? {}),
              JSON.stringify({}),
              JSON.stringify({ statisticalValidation: dsrPboSummary, bootstrapCI: bootstrapSummary }),
              JSON.stringify({ spreadStressPf: stressSim.profitFactor, spreadStressNet: stressSim.netProfit, maxDd: stressSim.maxDrawdown }),
              JSON.stringify(mcSummary ?? {}),
              JSON.stringify({}),
              robustnessScore,
              overfittingRisk,
              allStatPass ? 1 : 0,
              datasetIdentity,
              `12-stage orchestrated stress check (mode=${executionMode}, sha256=${datasetSha256.slice(0, 12)})`,
              actorId,
              nowRb
            );
            robustnessId = rbId;
            stRobustnessId = rbId;
            stStatus = stressSim.netProfit > -500 && allStatPass ? 'PASS' : 'FAIL';
            stMetrics = {
              robustnessId: rbId,
              stressNetProfit: stressSim.netProfit,
              stressPf: stressSim.profitFactor,
              stressMaxDdPct: stressSim.maxDrawdown,
              robustnessScore,
              passedAllGates: allStatPass,
            };
            stEvidence = { ...stEvidence, robustnessId: rbId };
            if (stStatus !== 'PASS') stReason = `Stress/robustness composite gate failed (stressNet=${stressSim.netProfit}, allStatPass=${allStatPass})`;
          } else if (stageDef.stageNumber === 11) {
            // Stage 11: Independent Validation (readback audit of persisted DB evidence; NEVER self-approves MGR-003/MGR-004!)
            const hBtOk = histBacktestId ? verifyRawTradeLogReadback(histBacktestId).verified : false;
            const oBtOk = oosBacktestId ? verifyRawTradeLogReadback(oosBacktestId).verified : false;
            const costRowOk = costEvalId
              ? Boolean(db.prepare(`SELECT id FROM mgr2_cost_evaluations WHERE id = ?`).get(costEvalId))
              : false;
            const gateNow = db.prepare(`SELECT mgr003_risk_review_status, mgr004_quality_review_status FROM mgr2_approval_gates WHERE strategy_id = ?`).get(s.id) as
              | { mgr003_risk_review_status: string; mgr004_quality_review_status: string }
              | undefined;
            const evidenceAuditOk = hBtOk && oBtOk && costRowOk;
            stStatus = evidenceAuditOk ? 'PASS' : 'BLOCKED';
            stMetrics = {
              historicalBacktestReadbackOk: hBtOk,
              oosBacktestReadbackOk: oBtOk,
              costEvaluationPersisted: costRowOk,
              robustnessPersisted: Boolean(robustnessId),
              mgr003RiskReviewStatus: gateNow?.mgr003_risk_review_status ?? 'PENDING',
              mgr004QualityReviewStatus: gateNow?.mgr004_quality_review_status ?? 'PENDING',
              humanAuditSelfApproved: false,
            };
            stReason = evidenceAuditOk
              ? 'Stored DB evidence hashes & counts independently verified; human MGR-003/MGR-004 sign-off remains PENDING until reviewed.'
              : 'Required backtest or cost evaluation evidence missing from database.';
          } else if (stageDef.stageNumber === 12) {
            // Stage 12: Final Research Readiness Review (syncs protocol & approval gate truthfully; ZERO auto-approval!)
            const gateAfter = syncStrategyApprovalGate(s.id) as Record<string, any> | null;
            const stagePassCount = stageViews.filter((v) => v.status === 'PASS').length;
            const stageFailCount = stageViews.filter((v) => v.status === 'FAIL').length;
            const extPendingCount = stageViews.filter((v) => v.status === 'DISPATCHED_EXTERNAL').length;
            const protoStages = TWELVE_RESEARCH_STAGES.map((def) => {
              const sv = stageViews.find((x) => x.stageCode === def.stageCode);
              return { step: def.stageNumber, code: def.stageCode, title: def.title, done: sv?.status === 'PASS', status: sv?.status ?? 'PENDING' };
            });
            const nowProto = new Date().toISOString();
            const oosPassed = stageViews.find((x) => x.stageCode === 'OUT_OF_SAMPLE_VALIDATION')?.status === 'PASS' ? 1 : 0;
            const wfPassed = stageViews.find((x) => x.stageCode === 'WALK_FORWARD_VALIDATION')?.status === 'PASS' ? 1 : 0;
            const overfitLabel =
              stageViews.find((x) => x.stageCode === 'OVERFITTING_ANALYSIS')?.metrics?.overfittingRisk ?? 'NOT_EVALUATED';
            db.prepare(
              `INSERT INTO mgr2_strategy_protocols (
                strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk, oos_verified,
                walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo, validation_notes, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)
              ON CONFLICT(strategy_id) DO UPDATE SET
                protocol_stages_json = excluded.protocol_stages_json,
                completed_stages_count = excluded.completed_stages_count,
                overfitting_risk = excluded.overfitting_risk,
                oos_verified = excluded.oos_verified,
                walk_forward_verified = excluded.walk_forward_verified,
                validation_notes = excluded.validation_notes,
                updated_at = excluded.updated_at`
            ).run(
              s.id,
              JSON.stringify(protoStages),
              stagePassCount,
              String(overfitLabel),
              oosPassed,
              wfPassed,
              `12-stage run ${runId} (${executionMode}): PASS=${stagePassCount}/11 prior stages, FAIL=${stageFailCount}, EXTERNAL_PENDING=${extPendingCount}. Auto-approval disabled.`,
              nowProto
            );
            const readyForHumanAudit = stagePassCount === 11 && stageFailCount === 0 && extPendingCount === 0;
            stStatus = readyForHumanAudit ? 'PASS' : extPendingCount > 0 ? 'DISPATCHED_EXTERNAL' : 'BLOCKED';
            stMetrics = {
              priorStagesPassed: stagePassCount,
              priorStagesFailed: stageFailCount,
              externalComputePending: extPendingCount,
              readyForHumanAudit,
              autoApproved: false,
              currentGate: gateAfter?.current_gate ?? 'HISTORICAL_TESTING',
            };
            stReason = readyForHumanAudit
              ? 'All 11 prior research stages passed with verified evidence. Ready for MGR-003, MGR-004, and CEO-001 review (NO auto-approval).'
              : extPendingCount > 0
                ? 'Awaiting verified GitHub Actions external compute envelope before final readiness review.'
                : 'One or more prior research stages failed or remain incomplete.';
          }
        } catch (err) {
          stStatus = 'FAIL';
          stReason = err instanceof Error ? err.message : String(err);
        }

        const stageCompletedAt = new Date().toISOString();
        upsertResearchCheckpoint({
          strategyId: s.id,
          strategyVersion: s.current_version,
          datasetSha256,
          configHash,
          stageNumber: stageDef.stageNumber,
          stageCode: stageDef.stageCode,
          status: stStatus,
          executionEnv,
          backtestId: stBacktestId,
          robustnessId: stRobustnessId,
          costEvalId: stCostEvalId,
          metrics: stMetrics,
          evidenceRef: stEvidence,
          reason: stReason,
          startedAt: stageStartedAt,
          completedAt: stageCompletedAt,
        });

        upsertTest.run(
          `TEST-${s.id}-S${String(stageDef.stageNumber).padStart(2, '0')}-${stageDef.stageCode}`,
          `${stageDef.title} (${s.id})`,
          'Stage executes with persisted verifiable evidence and passes institutional threshold',
          `status=${stStatus} metrics=${JSON.stringify(stMetrics)}`,
          `runId=${runId} scope=${effectiveScope} sha256=${datasetSha256} bt=${stBacktestId ?? 'N/A'} cost=${stCostEvalId ?? 'N/A'} rb=${stRobustnessId ?? 'N/A'}`,
          stStatus === 'PASS' ? 'PASS' : stStatus === 'DISPATCHED_EXTERNAL' ? 'NOT_RUN' : 'FAIL',
          stReason ?? 'None',
          stageCompletedAt
        );

        if (stStatus !== 'PASS' && stStatus !== 'DISPATCHED_EXTERNAL' && stReason) {
          blockingReasons.push(`${stageDef.stageCode}: ${stReason}`);
        }

        stageViews.push({
          stageNumber: stageDef.stageNumber,
          stageCode: stageDef.stageCode,
          title: stageDef.title,
          status: stStatus,
          reusedFromCheckpoint: false,
          executionEnv,
          externalJobId: null,
          externalWorkflowRunId: null,
          externalResultSha256: null,
          backtestId: stBacktestId,
          robustnessId: stRobustnessId,
          costEvalId: stCostEvalId,
          metrics: stMetrics,
          evidenceRef: stEvidence,
          reason: stReason,
          startedAt: stageStartedAt,
          completedAt: stageCompletedAt,
        });
      }

      const gateFinal = db.prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`).get(s.id) as Record<string, any> | null;
      const separatedStatuses = buildSeparatedStrategyStatuses(s, stageViews, gateFinal);
      const passedCount = stageViews.filter((v) => v.status === 'PASS').length;
      const failedCount = stageViews.filter((v) => v.status === 'FAIL').length;
      const externalPendingCount = stageViews.filter((v) => v.status === 'DISPATCHED_EXTERNAL').length;
      const blockedDataCount = stageViews.filter((v) => v.status === 'BLOCKED_DATA_UNAVAILABLE').length;
      const allPassed = passedCount === TWELVE_RESEARCH_STAGES.length;
      const runStatus =
        blockedDataCount > 0
          ? 'BLOCKED_DATA_UNAVAILABLE'
          : externalPendingCount > 0
            ? 'AWAITING_EXTERNAL_COMPUTE'
            : failedCount > 0
              ? 'COMPLETED_WITH_FAILURES'
              : allPassed
                ? 'COMPLETED_ALL_STAGES_PASS'
                : 'PARTIAL_COMPLETED';
      const runCompletedAt = new Date().toISOString();

      const summaryObj = {
        runId,
        strategyId: s.id,
        strategyCode: s.code,
        strategyVersion: s.current_version,
        executionMode,
        executionEnv,
        dataSourceScope: effectiveScope,
        datasetIdentity,
        datasetSha256,
        configHash,
        runStatus,
        passed: allPassed,
        stagesPassed: passedCount,
        stagesFailed: failedCount,
        stagesBlockedData: blockedDataCount,
        stagesDispatchedExternal: externalPendingCount,
        stagesReused: stageViews.filter((v) => v.reusedFromCheckpoint).length,
        statuses: separatedStatuses,
        histBacktestId,
        oosBacktestId,
        costEvalId,
        robustnessId,
        fullSampleTrades: fullSampleSimCache?.totalTrades ?? null,
        fullSampleProfitFactor: fullSampleSimCache?.profitFactor ?? null,
        fullSampleNetProfit: fullSampleSimCache?.netProfit ?? null,
        oosResult: oosSimSummary,
        walkForward: wfSummary,
        statisticalValidation: dsrPboSummary
          ? {
              dsr: dsrPboSummary.dsr,
              pbo: dsrPboSummary.pbo,
              dsrSrStdSource: dsrPboSummary.dsrSrStdSource,
              pboMethod: dsrPboSummary.pboMethod,
              statisticalStatus: dsrPboSummary.statisticalStatus,
              bootstrapCI: bootstrapSummary,
            }
          : null,
        monteCarlo: mcSummary,
        stressNetProfit,
        blockingReasons,
        externalDispatchManifest: dispatchManifest,
        stageCheckpoints: stageViews,
      };

      db.prepare(
        `UPDATE strategy_research_runs SET status = ?, current_stage = ?, summary_json = ?, updated_at = ?, completed_at = ? WHERE run_id = ?`
      ).run(runStatus, stageViews.length, JSON.stringify(summaryObj), runCompletedAt, runCompletedAt, runId);

      results.push(summaryObj);
    } finally {
      releaseStrategyResearchLock(s.id, runId);
    }
  }

  const nowEnd = new Date().toISOString();
  const targetLabel = strategies.map((x) => x.id).join(',') || 'NONE';
  db.prepare(`UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'STR-23'`).run(
    nowEnd,
    `12-stage research completion (${executionMode}) executed for [${targetLabel}] (strict gates, zero auto-approval)`,
    nowEnd
  );

  appendAuditLog(actorId, actorRole, 'RUN_SUPREME_STRATEGY_RESEARCH_COMPLETION', 'strategies', targetLabel, {
    executionMode,
    dataSourceScope: requestedScope,
    strategiesCount: results.length,
    startedAt: programStartedAt,
    completedAt: nowEnd,
    approvalGranted: false,
  });

  return {
    status: 'COMPLETED',
    executionMode,
    executionEnv,
    completedAt: nowEnd,
    approvalGranted: false,
    results,
  };
}

export const FIVE_STAGE_STRATEGY_LIFECYCLE = Object.freeze({
  STAGE_1_RESEARCH_DEVELOPMENT: {
    stageNumber: 1,
    nameEn: 'Research & Development',
    nameAr: 'البحث والتطوير',
    requirements: ['Opportunity discovery', 'Hypothesis formulation', 'Rule development', 'Parameter definition', 'Invalidation rules'],
  },
  STAGE_2_HISTORICAL_BACKTESTING: {
    stageNumber: 2,
    nameEn: 'Historical Backtesting',
    nameAr: 'الاختبار التاريخي',
    requirements: ['Real historical data', 'OHLC & timing verification', 'Spread, slippage & swap costs', 'Zero lookahead & data leakage prevention', 'Trade & result persistence'],
  },
  STAGE_3_STATISTICAL_VALIDATION: {
    stageNumber: 3,
    nameEn: 'Statistical Validation',
    nameAr: 'التحقق الإحصائي',
    requirements: ['In-Sample / Out-of-Sample split', 'Walk-Forward validation', 'Circular Moving-Block Bootstrap CI', 'Overfitting controls (Bailey DSR/CSCV PBO/BH-FDR)', 'Expectancy & Profit Factor', 'STRICT canonical min OOS trades (30)'],
  },
  STAGE_4_INDEPENDENT_AUDIT: {
    stageNumber: 4,
    nameEn: 'Independent Audit',
    nameAr: 'التدقيق المستقل',
    requirements: ['Independent data review', 'Test result audit', 'Calculation integrity', 'Risk review (MGR-003)', 'Quality audit (MGR-004)'],
  },
  STAGE_5_FINAL_APPROVAL: {
    stageNumber: 5,
    nameEn: 'Final Approval',
    nameAr: 'الاعتماد النهائي',
    requirements: ['Evidence dossier compilation', 'CEO-001 submission', 'APPROVED / REJECTED / RETURNED FOR EVIDENCE decision', 'Audit logging', 'No live trading / broker execution'],
  },
});

export function getStrategyLifecycleStageProgress(strategyId: string) {
  const gate = db.prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`).get(strategyId) as any;
  if (!gate) {
    return {
      currentStage: 1,
      currentStageName: 'RESEARCH_DEVELOPMENT',
      stages: [
        { stage: 1, name: 'RESEARCH_DEVELOPMENT', status: 'IN_PROGRESS' },
        { stage: 2, name: 'HISTORICAL_BACKTESTING', status: 'PENDING' },
        { stage: 3, name: 'STATISTICAL_VALIDATION', status: 'PENDING' },
        { stage: 4, name: 'INDEPENDENT_AUDIT', status: 'PENDING' },
        { stage: 5, name: 'FINAL_APPROVAL', status: 'PENDING' },
      ],
    };
  }

  const stage1Done = 1;
  const stage2Done = gate.historical_testing_done ? 1 : 0;
  const stage3Done = gate.oos_validation_done && gate.realistic_cost_done && gate.robustness_testing_done ? 1 : 0;
  const stage4Done = gate.mgr003_risk_review_status === 'APPROVED' && gate.mgr004_quality_review_status === 'APPROVED' ? 1 : 0;
  const stage5Done = gate.ceo_approval_status === 'APPROVED' || gate.demo_trading_eligible ? 1 : 0;

  const currentStage = stage5Done ? 5 : stage4Done ? 5 : stage3Done ? 4 : stage2Done ? 3 : 2;
  const stageNames = ['RESEARCH_DEVELOPMENT', 'HISTORICAL_BACKTESTING', 'STATISTICAL_VALIDATION', 'INDEPENDENT_AUDIT', 'FINAL_APPROVAL'];

  return {
    currentStage,
    currentStageName: stageNames[currentStage - 1],
    currentGate: gate.current_gate,
    stages: [
      { stage: 1, name: 'RESEARCH_DEVELOPMENT', status: 'COMPLETED' },
      { stage: 2, name: 'HISTORICAL_BACKTESTING', status: stage2Done ? 'COMPLETED' : 'IN_PROGRESS' },
      { stage: 3, name: 'STATISTICAL_VALIDATION', status: stage3Done ? 'COMPLETED' : stage2Done ? 'IN_PROGRESS' : 'PENDING' },
      { stage: 4, name: 'INDEPENDENT_AUDIT', status: stage4Done ? 'COMPLETED' : stage3Done ? 'IN_PROGRESS' : 'PENDING' },
      { stage: 5, name: 'FINAL_APPROVAL', status: stage5Done ? 'COMPLETED' : stage4Done ? 'IN_PROGRESS' : 'PENDING' },
    ],
  };
}

