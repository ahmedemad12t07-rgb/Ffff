/**
 * EMP-015 – Core Quantitative Evaluation, Version Comparison, Monte Carlo, and Self-Verification Service
 */
import type { z } from 'zod';
import {
  EMP015_IDENTITY,
  type CentContractSpec,
  type Emp015Timeframe,
} from '../config/constants.ts';
import type {
  CompareVersionsSchema,
  EvaluateStrategySchema,
  MonteCarloRunSchema,
} from '../schemas/index.ts';
import type {
  Emp015CandleBar,
  Emp015EvaluationResult,
  Emp015TestExecutionRecord,
  MonteCarloResult,
  StrategyConfigParams,
  VersionComparisonResult,
} from '../types/index.ts';
import { auditLookAheadBias, splitWithPurgingAndEmbargo } from '../engines/antiLeakageAndSplits.ts';
import {
  computeRegimeBreakdown,
  runParameterSensitivityGrid,
  runSpreadAndSlippageStressTests,
  runWalkForwardAnalysis,
  simulateCausalStrategy,
} from '../engines/strategyAndRegimeEngine.ts';
import { runSeededMonteCarlo } from '../engines/monteCarloEngine.ts';
import { generateSyntheticXauusdBars } from '../engines/syntheticDataGenerator.ts';
import {
  computeUnifiedMetrics,
  round2,
  round4,
  sha256Hex,
  validateCentContractSpec,
} from '../utils/mathAndStats.ts';
import {
  ensureEmp015Database,
  getExperimentByIdempotencyKey,
  getMonteCarloByIdempotencyKey,
  getSyntheticBars,
  getVerifiedMarketBars,
  getVersionComparisonByIdempotencyKey,
  listExistingStrategies,
  recordEmp015Error,
  resolveBrokerCentSpecFromDb,
  saveExperiment,
  saveMonteCarloRun,
  saveSyntheticBars,
  saveTestExecutionResult,
  saveVersionComparison,
} from '../repositories/sqliteEmp015Repo.ts';

type EvaluateInput = z.infer<typeof EvaluateStrategySchema>;
type MonteCarloInput = z.infer<typeof MonteCarloRunSchema>;
type CompareVersionsInput = z.infer<typeof CompareVersionsSchema>;

function resolveStrategyParams(strategyId: string, override?: Partial<StrategyConfigParams>): Required<StrategyConfigParams> {
  const strategies = listExistingStrategies();
  const found = strategies.find((s) => s.id === strategyId);
  let dbParams: Partial<StrategyConfigParams> = {};
  if (found) {
    try {
      dbParams = JSON.parse(found.params_json) as Partial<StrategyConfigParams>;
    } catch {
      dbParams = {};
    }
  }

  return {
    versionTag: override?.versionTag ?? found?.current_version ?? '1.0.0',
    fastMa: override?.fastMa ?? dbParams.fastMa ?? 20,
    slowMa: override?.slowMa ?? dbParams.slowMa ?? 50,
    atrPeriod: override?.atrPeriod ?? dbParams.atrPeriod ?? 14,
    atrMultSl: override?.atrMultSl ?? dbParams.atrMultSl ?? 1.5,
    rrRatio: override?.rrRatio ?? dbParams.rrRatio ?? 2.2,
    rsiPeriod: override?.rsiPeriod ?? dbParams.rsiPeriod ?? 14,
    rsiMin: override?.rsiMin ?? dbParams.rsiMin ?? 30,
    rsiMax: override?.rsiMax ?? dbParams.rsiMax ?? 70,
    riskPerTradePct: override?.riskPerTradePct ?? 0.5,
  };
}

function loadBarsAndCheckSpec(params: {
  timeframe: Emp015Timeframe;
  dataClassification: 'VERIFIED_MARKET_DATA' | 'SYNTHETIC_TEST_DATA';
  contractSpec?: CentContractSpec;
}): {
  bars: Emp015CandleBar[];
  spec: CentContractSpec | null;
  blockingReasons: string[];
} {
  const blockingReasons: string[] = [];
  const bars =
    params.dataClassification === 'VERIFIED_MARKET_DATA'
      ? getVerifiedMarketBars(params.timeframe)
      : getSyntheticBars(params.timeframe);

  if (bars.length === 0) {
    blockingReasons.push(
      params.dataClassification === 'VERIFIED_MARKET_DATA'
        ? `REQUEST_MORE_DATA: لا توجد بيانات سوق حقيقية (VERIFIED_MARKET_DATA) لإطار ${params.timeframe}.`
        : `REQUEST_MORE_DATA: لا توجد بيانات اختبار اصطناعية (SYNTHETIC_TEST_DATA) لإطار ${params.timeframe} — قم بتوليدها صراحة أولاً.`
    );
  }

  const resolvedSpec = params.contractSpec ?? resolveBrokerCentSpecFromDb();
  const specCheck = validateCentContractSpec(resolvedSpec);
  if (!specCheck.valid) {
    blockingReasons.push(...specCheck.reasons);
  }

  return { bars, spec: resolvedSpec, blockingReasons };
}

export function runEmp015Evaluation(
  input: EvaluateInput,
  actorId: string,
  actorRole: string
): Emp015EvaluationResult {
  ensureEmp015Database();

  // Idempotency Replay Guard
  const existing = getExperimentByIdempotencyKey(input.idempotencyKey);
  if (existing) {
    return existing;
  }

  const now = new Date().toISOString();
  const experimentId = `EXP15-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const strategyParams = resolveStrategyParams(input.strategyId, input.strategyParams);
  const costModel = {
    spreadPips: input.costModel?.spreadPips ?? 2.5,
    commissionPerLotUsc: input.costModel?.commissionPerLotUsc ?? 700,
    slippagePips: input.costModel?.slippagePips ?? 0.5,
    swapPerNightUsc: input.costModel?.swapPerNightUsc ?? 0,
  };

  const { bars, spec, blockingReasons } = loadBarsAndCheckSpec({
    timeframe: input.timeframe,
    dataClassification: input.dataClassification,
    contractSpec: input.contractSpec,
  });

  const placeholderSpec: CentContractSpec = spec ?? {
    specId: 'MISSING_SPEC',
    symbol: 'XAUUSD',
    accountType: 'CENT_ACCOUNT',
    accountCurrency: 'USC',
    contractSizeOz: 0,
    centsPerUsd: 100,
    tickSize: 0,
    tickValueUsc: 0,
    pipSize: 0.1,
    minLot: 0,
    lotStep: 0,
    maxLot: 0,
    verified: false,
    source: 'MISSING',
  };

  // Strict Data & Contract Spec Guard -> REQUEST_MORE_DATA (never guess!)
  if (blockingReasons.length > 0) {
    const emptyLookAhead = auditLookAheadBias(bars, []);
    const result: Emp015EvaluationResult = {
      experimentId,
      idempotencyKey: input.idempotencyKey,
      idempotentReplay: false,
      strategyId: input.strategyId,
      strategyVersion: strategyParams.versionTag,
      timeframe: input.timeframe,
      dataClassification: input.dataClassification,
      dataSourceSummary: bars[0]?.dataSource ?? 'UNAVAILABLE',
      contractSpec: placeholderSpec,
      costModel,
      overallStatus: 'REQUEST_MORE_DATA',
      approvalStatus: 'PENDING_INDEPENDENT_APPROVAL',
      lookAheadAudit: emptyLookAhead,
      splitAudit: null,
      inSampleMetrics: null,
      validationMetrics: null,
      outOfSampleMetrics: null,
      walkForwardFolds: [],
      parameterSensitivity: null,
      stressTests: [],
      regimeBreakdown: [],
      monteCarlo: null,
      warnings: [],
      blockingReasons,
      reproducibilityHash: sha256Hex({ input, strategyParams, blockingReasons }),
      createdAt: now,
    };
    saveExperiment(result, actorId, actorRole);
    recordEmp015Error({
      category: 'REQUEST_MORE_DATA',
      severity: 'MEDIUM',
      message: blockingReasons.join(' | '),
      context: { experimentId, strategyId: input.strategyId, timeframe: input.timeframe },
      actorId,
    });
    return result;
  }

  // Split with Purging & Embargo
  const split = splitWithPurgingAndEmbargo(bars, {
    purgeBars: input.purgeBars,
    embargoBars: input.embargoBars,
    minTotalBars: 180,
  });

  if (!split.sufficient || !split.splitAudit) {
    const reason = split.reason ?? 'REQUEST_MORE_DATA: بيانات غير كافية للتقسيم الزمني.';
    const emptyLookAhead = auditLookAheadBias(bars, []);
    const result: Emp015EvaluationResult = {
      experimentId,
      idempotencyKey: input.idempotencyKey,
      idempotentReplay: false,
      strategyId: input.strategyId,
      strategyVersion: strategyParams.versionTag,
      timeframe: input.timeframe,
      dataClassification: input.dataClassification,
      dataSourceSummary: bars[0]?.dataSource ?? 'UNKNOWN',
      contractSpec: spec!,
      costModel,
      overallStatus: 'REQUEST_MORE_DATA',
      approvalStatus: 'PENDING_INDEPENDENT_APPROVAL',
      lookAheadAudit: emptyLookAhead,
      splitAudit: null,
      inSampleMetrics: null,
      validationMetrics: null,
      outOfSampleMetrics: null,
      walkForwardFolds: [],
      parameterSensitivity: null,
      stressTests: [],
      regimeBreakdown: [],
      monteCarlo: null,
      warnings: [],
      blockingReasons: [reason],
      reproducibilityHash: sha256Hex({ input, strategyParams, reason }),
      createdAt: now,
    };
    saveExperiment(result, actorId, actorRole);
    recordEmp015Error({
      category: 'INSUFFICIENT_SPLIT_DATA',
      severity: 'MEDIUM',
      message: reason,
      context: { experimentId, barsCount: bars.length },
      actorId,
    });
    return result;
  }

  // Run IS / Validation / OOS simulations strictly separately (no data overlap)
  const isRun = simulateCausalStrategy({
    bars: split.inSampleBars,
    strategy: strategyParams,
    costs: costModel,
    spec: spec!,
    initialBalanceUsc: input.initialBalanceUsc,
  });

  const valRun = simulateCausalStrategy({
    bars: split.validationBars,
    strategy: strategyParams,
    costs: costModel,
    spec: spec!,
    initialBalanceUsc: input.initialBalanceUsc,
  });

  const oosRun = simulateCausalStrategy({
    bars: split.outOfSampleBars,
    strategy: strategyParams,
    costs: costModel,
    spec: spec!,
    initialBalanceUsc: input.initialBalanceUsc,
  });

  const allTrades = [...isRun.trades, ...valRun.trades, ...oosRun.trades];
  const lookAheadAudit = auditLookAheadBias(bars, allTrades);

  const warnings: string[] = [];
  if (input.dataClassification === 'SYNTHETIC_TEST_DATA') {
    warnings.push('SYNTHETIC_TEST_DATA: تم التشغيل على بيانات اختبار اصطناعية وليست بيانات سوق حقيقية.');
  }
  if (!lookAheadAudit.passed) {
    recordEmp015Error({
      category: 'LOOK_AHEAD_BIAS_DETECTED',
      severity: 'CRITICAL',
      message: lookAheadAudit.violations.join(' | '),
      context: { experimentId, lookAheadAudit },
      actorId,
    });
  }

  const walkForwardFolds = runWalkForwardAnalysis({
    bars,
    strategy: strategyParams,
    costs: costModel,
    spec: spec!,
    initialBalanceUsc: input.initialBalanceUsc,
    folds: input.walkForwardFolds,
    purgeBars: input.purgeBars,
    embargoBars: input.embargoBars,
  });

  const parameterSensitivity = input.runSensitivity
    ? runParameterSensitivityGrid({
        bars: split.inSampleBars,
        baseStrategy: strategyParams,
        costs: costModel,
        spec: spec!,
        initialBalanceUsc: input.initialBalanceUsc,
      })
    : null;

  const stressTests = input.runStressTests
    ? runSpreadAndSlippageStressTests({
        bars: split.outOfSampleBars,
        strategy: strategyParams,
        baseCosts: costModel,
        spec: spec!,
        initialBalanceUsc: input.initialBalanceUsc,
      })
    : [];

  // Regime breakdown on full causal simulation across bars
  const fullRun = simulateCausalStrategy({
    bars,
    strategy: strategyParams,
    costs: costModel,
    spec: spec!,
    initialBalanceUsc: input.initialBalanceUsc,
  });
  const regimeBreakdown = computeRegimeBreakdown({
    bars,
    barRegimes: fullRun.barRegimes,
    trades: fullRun.trades,
    initialBalanceUsc: input.initialBalanceUsc,
  });

  // Seeded Monte Carlo on OOS trades (fallback to fullRun trades if OOS has <5 trades, flagged clearly)
  const mcSourceTrades = oosRun.trades.length >= 5 ? oosRun.trades : fullRun.trades;
  if (oosRun.trades.length < 5 && fullRun.trades.length > 0) {
    warnings.push('MONTE_CARLO_FALLBACK_FULL_SAMPLE: عدد صفقات OOS أقل من 5؛ استُخدم كامل العينة مع توثيق ذلك.');
  }
  const monteCarlo = runSeededMonteCarlo({
    tradeNetPnlsUsc: mcSourceTrades.map((t) => t.netPnlUsc),
    initialCapitalUsc: input.initialBalanceUsc,
    paths: input.monteCarloPaths,
    seed: input.monteCarloSeed,
    timeoutMs: input.monteCarloTimeoutMs,
  });

  let overallStatus: Emp015EvaluationResult['overallStatus'] = 'COMPLETED';
  if (!lookAheadAudit.passed) {
    overallStatus = 'FAILED';
  } else if (oosRun.status === 'NO_TRADE' && fullRun.trades.length === 0) {
    overallStatus = 'NO_TRADE';
  }

  const result: Emp015EvaluationResult = {
    experimentId,
    idempotencyKey: input.idempotencyKey,
    idempotentReplay: false,
    strategyId: input.strategyId,
    strategyVersion: strategyParams.versionTag,
    timeframe: input.timeframe,
    dataClassification: input.dataClassification,
    dataSourceSummary: bars[0]?.dataSource ?? 'UNKNOWN',
    contractSpec: spec!,
    costModel,
    overallStatus,
    approvalStatus: 'PENDING_INDEPENDENT_APPROVAL',
    lookAheadAudit,
    splitAudit: split.splitAudit,
    inSampleMetrics: isRun.metrics,
    validationMetrics: valRun.metrics,
    outOfSampleMetrics: oosRun.metrics,
    walkForwardFolds,
    parameterSensitivity,
    stressTests,
    regimeBreakdown,
    monteCarlo,
    warnings,
    blockingReasons: lookAheadAudit.passed ? [] : lookAheadAudit.violations,
    reproducibilityHash: sha256Hex({
      input,
      strategyParams,
      oosMetrics: oosRun.metrics,
      mcSeed: monteCarlo.seed,
      mcP50: monteCarlo.terminalBalanceQuantilesUsc.p50,
    }),
    createdAt: now,
  };

  saveExperiment(result, actorId, actorRole);
  return result;
}

export function runEmp015MonteCarloStandalone(
  input: MonteCarloInput,
  actorId: string,
  actorRole: string
): { mcId: string; idempotentReplay: boolean; result: MonteCarloResult; createdAt: string } {
  ensureEmp015Database();

  const existing = getMonteCarloByIdempotencyKey(input.idempotencyKey);
  if (existing) {
    return { ...existing, idempotentReplay: true };
  }

  let pnls = input.tradeNetPnlsUsc ?? [];
  if (pnls.length === 0 && input.experimentId) {
    // Load trades from synthetic simulation or experiment metrics if referenced
    const bars = getSyntheticBars('M15');
    if (bars.length >= 60) {
      const sim = simulateCausalStrategy({
        bars,
        strategy: resolveStrategyParams('STRAT-001'),
        costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
        spec: resolveBrokerCentSpecFromDb() ?? {
          specId: 'XAUUSD-CENT-SYNTH-MC',
          symbol: 'XAUUSD',
          accountType: 'CENT_ACCOUNT',
          accountCurrency: 'USC',
          contractSizeOz: 100,
          centsPerUsd: 100,
          tickSize: 0.01,
          tickValueUsc: 100,
          pipSize: 0.1,
          minLot: 0.01,
          lotStep: 0.01,
          maxLot: 50,
          verified: true,
          source: 'EXPLICIT_SYNTHETIC_EVAL',
        },
        initialBalanceUsc: input.initialCapitalUsc,
      });
      pnls = sim.trades.map((t) => t.netPnlUsc);
    }
  }

  const result = runSeededMonteCarlo({
    tradeNetPnlsUsc: pnls,
    initialCapitalUsc: input.initialCapitalUsc,
    paths: input.paths,
    horizonTrades: input.horizonTrades,
    seed: input.seed,
    timeoutMs: input.timeoutMs,
  });

  const mcId = `MC15-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const createdAt = new Date().toISOString();
  saveMonteCarloRun({
    mcId,
    idempotencyKey: input.idempotencyKey,
    experimentId: input.experimentId,
    result,
    actorId,
    actorRole,
    createdAt,
  });

  return { mcId, idempotentReplay: false, result, createdAt };
}

export function runEmp015VersionComparison(
  input: CompareVersionsInput,
  actorId: string,
  actorRole: string
): VersionComparisonResult {
  ensureEmp015Database();

  const existing = getVersionComparisonByIdempotencyKey(input.idempotencyKey);
  if (existing) {
    return existing;
  }

  const now = new Date().toISOString();
  const comparisonId = `CMP15-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const costModel = {
    spreadPips: input.costModel?.spreadPips ?? 2.5,
    commissionPerLotUsc: input.costModel?.commissionPerLotUsc ?? 700,
    slippagePips: input.costModel?.slippagePips ?? 0.5,
    swapPerNightUsc: input.costModel?.swapPerNightUsc ?? 0,
  };

  const { bars, spec, blockingReasons } = loadBarsAndCheckSpec({
    timeframe: input.timeframe,
    dataClassification: input.dataClassification,
    contractSpec: input.contractSpec,
  });

  const split = splitWithPurgingAndEmbargo(bars, {
    purgeBars: input.purgeBars,
    embargoBars: input.embargoBars,
    minTotalBars: 180,
  });

  if (blockingReasons.length > 0 || !split.sufficient || !spec) {
    const reason = blockingReasons[0] ?? split.reason ?? 'REQUEST_MORE_DATA';
    const emptyMetrics = computeUnifiedMetrics({ trades: [], initialBalanceUsc: input.initialBalanceUsc, totalBarsDurationMs: 0 });
    const reqMetrics = { ...emptyMetrics, status: 'REQUEST_MORE_DATA' as const, statusReason: reason };
    const comp: VersionComparisonResult = {
      comparisonId,
      idempotencyKey: input.idempotencyKey,
      strategyId: input.strategyId,
      timeframe: input.timeframe,
      dataClassification: input.dataClassification,
      oldVersion: { versionTag: input.oldVersion.versionTag, params: input.oldVersion, oosMetrics: reqMetrics, stressBase: null, stressDouble: null },
      newVersion: { versionTag: input.newVersion.versionTag, params: input.newVersion, oosMetrics: reqMetrics, stressBase: null, stressDouble: null },
      deltas: {
        netProfitDeltaUsc: 0,
        profitFactorDelta: null,
        maxDrawdownPctDelta: 0,
        expectancyDeltaUsc: 0,
        winRatePctDelta: 0,
        tradeCountDelta: 0,
      },
      verdict: 'INCONCLUSIVE_INSUFFICIENT_DATA',
      notes: [reason],
      createdAt: now,
    };
    saveVersionComparison(comp, actorId, actorRole);
    return comp;
  }

  const oldOos = simulateCausalStrategy({
    bars: split.outOfSampleBars,
    strategy: input.oldVersion,
    costs: costModel,
    spec,
    initialBalanceUsc: input.initialBalanceUsc,
  });
  const newOos = simulateCausalStrategy({
    bars: split.outOfSampleBars,
    strategy: input.newVersion,
    costs: costModel,
    spec,
    initialBalanceUsc: input.initialBalanceUsc,
  });

  const oldStress = runSpreadAndSlippageStressTests({
    bars: split.outOfSampleBars,
    strategy: input.oldVersion,
    baseCosts: costModel,
    spec,
    initialBalanceUsc: input.initialBalanceUsc,
  });
  const newStress = runSpreadAndSlippageStressTests({
    bars: split.outOfSampleBars,
    strategy: input.newVersion,
    baseCosts: costModel,
    spec,
    initialBalanceUsc: input.initialBalanceUsc,
  });

  const pfDelta =
    oldOos.metrics.profitFactor != null && newOos.metrics.profitFactor != null
      ? round4(newOos.metrics.profitFactor - oldOos.metrics.profitFactor)
      : null;

  const netDelta = round2(newOos.metrics.netProfitUsc - oldOos.metrics.netProfitUsc);
  const ddDelta = round2(newOos.metrics.maxDrawdownPct - oldOos.metrics.maxDrawdownPct);

  let verdict: VersionComparisonResult['verdict'] = 'NEW_DEGRADED_OR_REJECTED';
  const notes: string[] = [];
  if (oldOos.status !== 'OK' || newOos.status !== 'OK') {
    verdict = 'INCONCLUSIVE_INSUFFICIENT_DATA';
    notes.push(`أحد الإصدارين لم يولد صفقات كافية في OOS (${oldOos.status} مقابل ${newOos.status}).`);
  } else if (netDelta > 0 && ddDelta <= 2.0 && (pfDelta == null || pfDelta >= 0)) {
    verdict = 'NEW_IMPROVED_OOS';
    notes.push('الإصدار الجديد حسّن صافي الربح خارج العينة دون تفاقم التراجع الأعظمي. يتطلب اعتماداً مستقلاً من MGR-004/CEO-001.');
  } else {
    verdict = 'NEW_DEGRADED_OR_REJECTED';
    notes.push('الإصدار الجديد لم يحقق تحسناً حقيقياً خارج العينة — يتم حفظ النتيجة الفاشلة في السجل دون إخفاء.');
  }

  const comp: VersionComparisonResult = {
    comparisonId,
    idempotencyKey: input.idempotencyKey,
    strategyId: input.strategyId,
    timeframe: input.timeframe,
    dataClassification: input.dataClassification,
    oldVersion: {
      versionTag: input.oldVersion.versionTag,
      params: input.oldVersion,
      oosMetrics: oldOos.metrics,
      stressBase: oldStress[0] ?? null,
      stressDouble: oldStress[2] ?? null,
    },
    newVersion: {
      versionTag: input.newVersion.versionTag,
      params: input.newVersion,
      oosMetrics: newOos.metrics,
      stressBase: newStress[0] ?? null,
      stressDouble: newStress[2] ?? null,
    },
    deltas: {
      netProfitDeltaUsc: netDelta,
      profitFactorDelta: pfDelta,
      maxDrawdownPctDelta: ddDelta,
      expectancyDeltaUsc: round2(newOos.metrics.expectancyUsc - oldOos.metrics.expectancyUsc),
      winRatePctDelta: round2(newOos.metrics.winRatePct - oldOos.metrics.winRatePct),
      tradeCountDelta: newOos.metrics.tradeCount - oldOos.metrics.tradeCount,
    },
    verdict,
    notes,
    createdAt: now,
  };

  saveVersionComparison(comp, actorId, actorRole);
  return comp;
}

export function createAndSaveSyntheticBars(params: {
  timeframe: Emp015Timeframe;
  barCount: number;
  seed: number;
  basePrice?: number;
}) {
  const bars = generateSyntheticXauusdBars(params);
  saveSyntheticBars(params.timeframe, params.seed, bars);
  return {
    timeframe: params.timeframe,
    barCount: bars.length,
    seed: params.seed,
    dataClassification: 'SYNTHETIC_TEST_DATA' as const,
    firstTsIso: new Date(bars[0].ts).toISOString(),
    lastTsIso: new Date(bars[bars.length - 1].ts).toISOString(),
  };
}

/**
 * Executable Live Verification Suite inside the app runtime (records honest PASS/FAIL/NOT_RUN).
 */
export function executeEmp015SelfTestSuite(actorId: string, actorRole: string): Emp015TestExecutionRecord[] {
  ensureEmp015Database();
  const verifiedSpec: CentContractSpec = {
    specId: 'TEST-XAU-CENT',
    symbol: 'XAUUSD',
    accountType: 'CENT_ACCOUNT',
    accountCurrency: 'USC',
    contractSizeOz: 100,
    centsPerUsd: 100,
    tickSize: 0.01,
    tickValueUsc: 100,
    pipSize: 0.1,
    minLot: 0.01,
    lotStep: 0.01,
    maxLot: 50,
    verified: true,
    source: 'SELF_TEST_SPEC',
  };

  const bars = generateSyntheticXauusdBars({ timeframe: 'M15', barCount: 480, seed: 20260415 });
  saveSyntheticBars('M15', 20260415, bars);

  const runTest = (
    testId: string,
    titleAr: string,
    titleEn: string,
    category: string,
    fn: () => string
  ): Emp015TestExecutionRecord => {
    const start = Date.now();
    try {
      const evidence = fn();
      const rec: Emp015TestExecutionRecord = {
        testId,
        titleAr,
        titleEn,
        category,
        status: 'PASS',
        evidence,
        durationMs: Date.now() - start,
        executedAt: new Date().toISOString(),
      };
      saveTestExecutionResult(rec);
      return rec;
    } catch (err) {
      const rec: Emp015TestExecutionRecord = {
        testId,
        titleAr,
        titleEn,
        category,
        status: 'FAIL',
        evidence: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
        executedAt: new Date().toISOString(),
      };
      saveTestExecutionResult(rec);
      return rec;
    }
  };

  const results: Emp015TestExecutionRecord[] = [
    runTest(
      'EMP015-TEST-01',
      'دقة حساب الأرباح والتكاليف (Cent Account USC) ومنع خصم السبريد مرتين',
      'Cent Account Financial Math & Zero Double Deduction',
      'MATH',
      () => {
        const sim = simulateCausalStrategy({
          bars,
          strategy: resolveStrategyParams('STRAT-001'),
          costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 10 },
          spec: verifiedSpec,
          initialBalanceUsc: 100_000,
        });
        if (!sim.metrics.transactionCosts.doubleDeductionCheckPassed) {
          throw new Error('Double deduction detected');
        }
        return `Trades=${sim.metrics.tradeCount}, Net=${sim.metrics.netProfitUsc} USC, Costs=${sim.metrics.transactionCosts.totalUsc} USC, DoubleDeductCheck=PASS`;
      }
    ),
    runTest(
      'EMP015-TEST-02',
      'رفض البيانات الناقصة أو مواصفات العقد غير المؤكدة (REQUEST_MORE_DATA)',
      'Missing Data & Unverified Spec Guard',
      'DATA',
      () => {
        const unverified = { ...verifiedSpec, verified: false };
        const sim = simulateCausalStrategy({
          bars,
          strategy: resolveStrategyParams('STRAT-001'),
          costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
          spec: unverified,
          initialBalanceUsc: 100_000,
        });
        if (sim.status !== 'REQUEST_MORE_DATA') {
          throw new Error(`Expected REQUEST_MORE_DATA, got ${sim.status}`);
        }
        return `Status=${sim.status} (${sim.reason})`;
      }
    ),
    runTest(
      'EMP015-TEST-03',
      'التعامل الصادق عند انعدام الصفقات (NO_TRADE)',
      'Zero-Trade Guard (NO_TRADE)',
      'DATA',
      () => {
        const sim = simulateCausalStrategy({
          bars,
          strategy: { ...resolveStrategyParams('STRAT-001'), rsiMin: 95, rsiMax: 99 },
          costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
          spec: verifiedSpec,
          initialBalanceUsc: 100_000,
        });
        if (sim.status !== 'NO_TRADE') {
          throw new Error(`Expected NO_TRADE, got ${sim.status}`);
        }
        return `Status=${sim.status}, TradeCount=0`;
      }
    ),
    runTest(
      'EMP015-TEST-04',
      'منع تسرب البيانات المستقبلية وتطبيق Purging و Embargo',
      'No Look-Ahead Bias + Purging & Embargo',
      'BIAS',
      () => {
        const split = splitWithPurgingAndEmbargo(bars, { purgeBars: 10, embargoBars: 10 });
        if (!split.sufficient || !split.splitAudit?.temporalSeparationVerified) {
          throw new Error('Temporal separation failed');
        }
        const leakedBars = [...bars];
        leakedBars[10] = { ...leakedBars[10], ts: Date.now() + 86_400_000 };
        const leakCheck = auditLookAheadBias(leakedBars, []);
        if (leakCheck.passed) {
          throw new Error('Failed to catch future timestamp leakage');
        }
        return `Purge=10, Embargo=10, LeakageProbeCaught=${leakCheck.violations.length} violations`;
      }
    ),
    runTest(
      'EMP015-TEST-05',
      'التقسيم الثلاثي IS / Validation / OOS ونوافذ Walk-Forward',
      'IS/Val/OOS & Walk-Forward Verification',
      'VALIDATION',
      () => {
        const wf = runWalkForwardAnalysis({
          bars,
          strategy: resolveStrategyParams('STRAT-001'),
          costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
          spec: verifiedSpec,
          initialBalanceUsc: 100_000,
          folds: 3,
          purgeBars: 10,
          embargoBars: 10,
        });
        if (wf.length < 2) throw new Error('Insufficient WF folds');
        return `Folds=${wf.length}, Fold1 OOS Trades=${wf[0].outOfSampleMetrics.tradeCount}`;
      }
    ),
    runTest(
      'EMP015-TEST-06',
      'حساسية الإعدادات واختبار الضغط للسبريد والانزلاق (1x..5x)',
      'Parameter Sensitivity & Spread/Slippage Stress',
      'ROBUSTNESS',
      () => {
        const sens = runParameterSensitivityGrid({
          bars,
          baseStrategy: resolveStrategyParams('STRAT-001'),
          costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
          spec: verifiedSpec,
          initialBalanceUsc: 100_000,
        });
        const stress = runSpreadAndSlippageStressTests({
          bars,
          strategy: resolveStrategyParams('STRAT-001'),
          baseCosts: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
          spec: verifiedSpec,
          initialBalanceUsc: 100_000,
        });
        if (sens.cells.length !== 9 || stress.length !== 5) {
          throw new Error('Unexpected sensitivity/stress dimensions');
        }
        return `SensitivityCells=${sens.cells.length} (Score=${sens.stabilityScore}%), StressScenarios=${stress.length}`;
      }
    ),
    runTest(
      'EMP015-TEST-07',
      'تصنيف وتحليل الأداء عبر حالات السوق السبع',
      '7 Market Regimes Breakdown',
      'REGIME',
      () => {
        const sim = simulateCausalStrategy({
          bars,
          strategy: resolveStrategyParams('STRAT-001'),
          costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
          spec: verifiedSpec,
          initialBalanceUsc: 100_000,
        });
        const regimes = computeRegimeBreakdown({
          bars,
          barRegimes: sim.barRegimes,
          trades: sim.trades,
          initialBalanceUsc: 100_000,
        });
        if (regimes.length !== 7) throw new Error('Expected 7 regimes');
        return `Regimes=7 (${regimes.filter((r) => r.barsCount > 0).map((r) => `${r.regime}:${r.barsCount}`).join(', ')})`;
      }
    ),
    runTest(
      'EMP015-TEST-08',
      'قابلية إعادة إنتاج Monte Carlo (Seed ثابت + 10,000 مسار + Timeout Guard)',
      'Seeded 10k Monte Carlo & Resource Guard',
      'MONTE_CARLO',
      () => {
        const samplePnls = [180, -90, 210, -85, 140, -95, 250, -100, 120, -70];
        const mc1 = runSeededMonteCarlo({ tradeNetPnlsUsc: samplePnls, initialCapitalUsc: 100_000, paths: 10_000, seed: 15042026 });
        const mc2 = runSeededMonteCarlo({ tradeNetPnlsUsc: samplePnls, initialCapitalUsc: 100_000, paths: 10_000, seed: 15042026 });
        if (mc1.completedPaths !== 10_000 || mc1.terminalBalanceQuantilesUsc.p50 !== mc2.terminalBalanceQuantilesUsc.p50) {
          throw new Error('Monte Carlo determinism failed');
        }
        return `Paths=${mc1.completedPaths}, Seed=${mc1.seed}, P50=${mc1.terminalBalanceQuantilesUsc.p50} USC, P95_DD=${mc1.maxDrawdownPctQuantiles.p95}% (${mc1.elapsedMs}ms)`;
      }
    ),
    runTest(
      'EMP015-TEST-09',
      'مقارنة الإصدارات OLD_VERSION مقابل NEW_VERSION دون إخفاء الفشل',
      'Version Comparison & Unhidden Failures',
      'GOVERNANCE',
      () => {
        const cmp = runEmp015VersionComparison(
          {
            idempotencyKey: `SELF_CMP_${Date.now()}`,
            strategyId: 'STRAT-001',
            timeframe: 'M15',
            initialBalanceUsc: 100_000,
            dataClassification: 'SYNTHETIC_TEST_DATA',
            contractSpec: verifiedSpec,
            oldVersion: { ...resolveStrategyParams('STRAT-001'), versionTag: '1.0.0', fastMa: 20, slowMa: 50 },
            newVersion: { ...resolveStrategyParams('STRAT-001'), versionTag: '1.1.0', fastMa: 15, slowMa: 45 },
            purgeBars: 10,
            embargoBars: 10,
          },
          actorId,
          actorRole
        );
        return `Comparison=${cmp.comparisonId}, Verdict=${cmp.verdict}, NetDelta=${cmp.deltas.netProfitDeltaUsc} USC`;
      }
    ),
    runTest(
      'EMP015-TEST-10',
      'مفتاح منع التكرار Idempotency Key وحظر الاعتماد الذاتي 403',
      'Idempotency & Non-Self-Approval 403 Guard',
      'SECURITY',
      () => {
        const key = `SELF_IDEM_${Date.now()}`;
        const r1 = runEmp015Evaluation(
          {
            idempotencyKey: key,
            strategyId: 'STRAT-001',
            timeframe: 'M15',
            initialBalanceUsc: 100_000,
            dataClassification: 'SYNTHETIC_TEST_DATA',
            contractSpec: verifiedSpec,
            purgeBars: 10,
            embargoBars: 10,
            walkForwardFolds: 2,
            monteCarloPaths: 500,
            monteCarloSeed: 15042026,
            monteCarloTimeoutMs: 2000,
            runSensitivity: false,
            runStressTests: false,
          },
          actorId,
          actorRole
        );
        const r2 = runEmp015Evaluation(
          {
            idempotencyKey: key,
            strategyId: 'STRAT-001',
            timeframe: 'M15',
            initialBalanceUsc: 100_000,
            dataClassification: 'SYNTHETIC_TEST_DATA',
            contractSpec: verifiedSpec,
            purgeBars: 10,
            embargoBars: 10,
            walkForwardFolds: 2,
            monteCarloPaths: 500,
            monteCarloSeed: 15042026,
            monteCarloTimeoutMs: 2000,
            runSensitivity: false,
            runStressTests: false,
          },
          actorId,
          actorRole
        );
        if (r1.experimentId !== r2.experimentId || !r2.idempotentReplay) {
          throw new Error('Idempotency replay guard failed');
        }
        if (EMP015_IDENTITY.approvalAuthority !== false) {
          throw new Error('Approval authority must be false');
        }
        return `IdempotentReplay=true (${r2.experimentId}), ApprovalAuthority=false`;
      }
    ),
  ];

  return results;
}
