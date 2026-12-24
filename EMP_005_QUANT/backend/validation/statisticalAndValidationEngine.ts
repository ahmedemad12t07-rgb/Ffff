import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import type { Emp005CostModelType, Emp005StrategyRuleSpec } from '../../database/schemas/entities.ts';
import {
  runDeterministicEventSimulation,
  type BacktestSimulationOutput,
  type SimTradeRecord,
} from '../backtester/eventDrivenSimulator.ts';
import { loadEmp005Dataset, validateInstrumentSpecCompleteness } from '../data/dataValidationAndSpecs.ts';
import { getEmp005StrategySpec } from '../research/hypothesisAndStrategyEngine.ts';
import { sha256Hex } from '../storage/artifactStore.ts';

// ═════════════════════════════════════════════════════════════════════════════
// ENG-13: RESEARCH INTEGRITY, SPLITS & PURGED EMBARGO CROSS-VALIDATION
// ═════════════════════════════════════════════════════════════════════════════

export interface PurgedCvFold {
  foldIndex: number;
  trainIndices: number[];
  testIndices: number[];
  purgedCount: number;
  embargoBars: number;
}

export function buildPurgedEmbargoFolds(
  totalBars: number,
  kFolds = 5,
  labelHorizonBars = 8,
  embargoBars = 4
): PurgedCvFold[] {
  if (totalBars < kFolds * 10) {
    throw new Error(`ERR_INSUFFICIENT_BARS_FOR_CV: Need >= ${kFolds * 10} bars.`);
  }
  const foldSize = Math.floor(totalBars / kFolds);
  const folds: PurgedCvFold[] = [];

  for (let f = 0; f < kFolds; f++) {
    const testStart = f * foldSize;
    const testEnd = f === kFolds - 1 ? totalBars - 1 : (f + 1) * foldSize - 1;
    const purgeStart = Math.max(0, testStart - labelHorizonBars);
    const embargoEnd = Math.min(totalBars - 1, testEnd + embargoBars);

    const testIndices: number[] = [];
    for (let i = testStart; i <= testEnd; i++) testIndices.push(i);

    const trainIndices: number[] = [];
    let purgedCount = 0;
    for (let i = 0; i < totalBars; i++) {
      if (i >= testStart && i <= testEnd) continue;
      if (i >= purgeStart && i <= embargoEnd) {
        purgedCount++;
        continue;
      }
      trainIndices.push(i);
    }

    folds.push({
      foldIndex: f + 1,
      trainIndices,
      testIndices,
      purgedCount,
      embargoBars,
    });
  }
  return folds;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-14: STATISTICAL VALIDATION ENGINE
// ═════════════════════════════════════════════════════════════════════════════

export interface StatisticalValidationSummary {
  tradeCount: number;
  insufficientSampleWarning: boolean;
  winRatePct: number;
  lossRatePct: number;
  expectancyDollar: number;
  profitFactor: number;
  grossPnl: number;
  netPnl: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  avgDrawdownPct: number;
  maxDrawdownDurationBars: number;
  sharpeRatio: number;
  tStatistic: number;
  sortinoRatio: number;
  calmarRatio: number;
  var95Pct: number;
  cvar95Pct: number;
  meanTradeReturnPct: number;
  medianTradeReturnPct: number;
  stdTradeReturnPct: number;
  skewness: number;
  excessKurtosis: number;
  avgMaePoints: number;
  avgMfePoints: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  expectancy95CiLow: number;
  expectancy95CiHigh: number;
  annualizationAssumption: string;
  riskFreeRateAnnualPct: number;
}

export function computeStatisticalValidation(
  sim: BacktestSimulationOutput,
  riskFreeAnnualPct = 0
): StatisticalValidationSummary {
  const trades = sim.trades;
  const n = trades.length;
  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl <= 0);
  const sumWin = wins.reduce((s, t) => s + t.netPnl, 0);
  const sumLoss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));

  const rets = trades.map((t) => t.returnPct);
  const sortedRets = [...rets].sort((a, b) => a - b);
  const meanRet = n > 0 ? rets.reduce((s, r) => s + r, 0) / n : 0;
  const medianRet =
    n === 0 ? 0 : n % 2 === 1 ? sortedRets[Math.floor(n / 2)] : (sortedRets[n / 2 - 1] + sortedRets[n / 2]) / 2;

  const varSample = n > 1 ? rets.reduce((s, r) => s + (r - meanRet) ** 2, 0) / (n - 1) : 0;
  const stdRet = Math.sqrt(varSample);

  const rfPerTrade = riskFreeAnnualPct / Math.max(1, n);
  const excessRets = rets.map((r) => r - rfPerTrade);
  const meanExcess = n > 0 ? excessRets.reduce((s, r) => s + r, 0) / n : 0;
  const downSquares = excessRets.map((r) => (r < 0 ? r * r : 0));
  const downsideDev = n > 1 ? Math.sqrt(downSquares.reduce((s, v) => s + v, 0) / n) : 0;

  const perTradeSharpe = stdRet > 1e-9 ? meanExcess / stdRet : 0;
  const tStatistic = n > 1 && stdRet > 1e-9 ? Number((perTradeSharpe * Math.sqrt(n)).toFixed(4)) : 0;
  const sharpeRatio = stdRet > 1e-9 ? Number(perTradeSharpe.toFixed(4)) : 0;
  const sortinoRatio = downsideDev > 1e-9 ? Number((meanExcess / downsideDev).toFixed(4)) : 0;
  const totalReturnPct = Number((((sim.finalEquity - sim.initialEquity) / sim.initialEquity) * 100).toFixed(4));
  const calmarRatio = sim.maxDrawdownPct > 0.01 ? Number((totalReturnPct / sim.maxDrawdownPct).toFixed(4)) : 0;

  // Historical VaR(95%) and CVaR(95%) from empirical left tail
  let var95Pct = 0;
  let cvar95Pct = 0;
  if (n > 0) {
    const tailCount = Math.max(1, Math.floor(n * 0.05));
    var95Pct = Number(sortedRets[tailCount - 1].toFixed(4));
    cvar95Pct = Number((sortedRets.slice(0, tailCount).reduce((s, x) => s + x, 0) / tailCount).toFixed(4));
  }

  let m3 = 0;
  let m4 = 0;
  if (n > 2 && stdRet > 1e-9) {
    for (const r of rets) {
      const z = (r - meanRet) / stdRet;
      m3 += z ** 3;
      m4 += z ** 4;
    }
    m3 /= n;
    m4 = m4 / n - 3;
  }

  // Max consecutive wins / losses
  let curW = 0;
  let curL = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  for (const t of trades) {
    if (t.netPnl > 0) {
      curW++;
      curL = 0;
      maxConsecutiveWins = Math.max(maxConsecutiveWins, curW);
    } else {
      curL++;
      curW = 0;
      maxConsecutiveLosses = Math.max(maxConsecutiveLosses, curL);
    }
  }

  // Drawdown duration & average
  let avgDrawdownPct = 0;
  let maxDrawdownDurationBars = 0;
  let curDdBars = 0;
  if (sim.equityCurve.length > 0) {
    avgDrawdownPct = Number(
      (sim.equityCurve.reduce((s, p) => s + p.drawdownPct, 0) / sim.equityCurve.length).toFixed(4)
    );
    for (const p of sim.equityCurve) {
      if (p.drawdownPct > 0) {
        curDdBars++;
        maxDrawdownDurationBars = Math.max(maxDrawdownDurationBars, curDdBars);
      } else {
        curDdBars = 0;
      }
    }
  }

  const pnls = trades.map((t) => t.netPnl);
  const exp = n > 0 ? sim.netPnl / n : 0;
  const stdPnl = n > 1 ? Math.sqrt(pnls.reduce((s, p) => s + (p - exp) ** 2, 0) / (n - 1)) : 0;
  const se = n > 1 ? stdPnl / Math.sqrt(n) : 0;

  return {
    tradeCount: n,
    insufficientSampleWarning: n < 30,
    winRatePct: n > 0 ? Number(((wins.length / n) * 100).toFixed(2)) : 0,
    lossRatePct: n > 0 ? Number(((losses.length / n) * 100).toFixed(2)) : 0,
    expectancyDollar: Number(exp.toFixed(4)),
    profitFactor: sumLoss > 0 ? Number((sumWin / sumLoss).toFixed(4)) : sumWin > 0 ? 99 : 0,
    grossPnl: sim.grossPnl,
    netPnl: sim.netPnl,
    totalReturnPct,
    maxDrawdownPct: sim.maxDrawdownPct,
    avgDrawdownPct,
    maxDrawdownDurationBars,
    sharpeRatio,
    tStatistic,
    sortinoRatio,
    calmarRatio,
    var95Pct,
    cvar95Pct,
    meanTradeReturnPct: Number(meanRet.toFixed(4)),
    medianTradeReturnPct: Number(medianRet.toFixed(4)),
    stdTradeReturnPct: Number(stdRet.toFixed(4)),
    skewness: Number(m3.toFixed(4)),
    excessKurtosis: Number(m4.toFixed(4)),
    avgMaePoints: n > 0 ? Number((trades.reduce((s, t) => s + t.maePoints, 0) / n).toFixed(3)) : 0,
    avgMfePoints: n > 0 ? Number((trades.reduce((s, t) => s + t.mfePoints, 0) / n).toFixed(3)) : 0,
    maxConsecutiveWins,
    maxConsecutiveLosses,
    expectancy95CiLow: Number((exp - 1.96 * se).toFixed(4)),
    expectancy95CiHigh: Number((exp + 1.96 * se).toFixed(4)),
    annualizationAssumption: 'Per-trade non-annualized Sharpe (mean excess / stdDev); t-statistic reported separately without sqrt(N) inflation',
    riskFreeRateAnnualPct: riskFreeAnnualPct,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-15: OUT-OF-SAMPLE & WALK-FORWARD ENGINE (ROLLING & EXPANDING)
// ═════════════════════════════════════════════════════════════════════════════

export function runWalkForwardAnalysis(params: {
  strategyId: string;
  datasetId: string;
  specId: string;
  mode: 'ROLLING' | 'EXPANDING';
  windowsCount?: number;
  costModel?: Emp005CostModelType;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  const ds = loadEmp005Dataset(params.datasetId);
  const spec = validateInstrumentSpecCompleteness(params.specId);
  const strat = getEmp005StrategySpec(params.strategyId);
  const k = Math.max(2, Math.min(8, params.windowsCount ?? 4));
  const total = ds.candles.length;
  if (total < 120) {
    throw new Error(`ERR_INSUFFICIENT_BARS_FOR_WF: Need >= 120 bars for Walk-Forward (have ${total}).`);
  }

  const maxWindows = Math.max(2, Math.floor((total - 40) / 30));
  const effectiveK = Math.min(k, maxWindows);
  const oosSpan = Math.max(30, Math.floor((total * 0.48) / effectiveK));
  const initialTrainSpan = Math.max(40, total - effectiveK * oosSpan);

  const windows: Array<{
    windowIndex: number;
    trainRange: string;
    oosRange: string;
    isNetPnl: number;
    oosNetPnl: number;
    isSharpe: number;
    oosSharpe: number;
    oosTrades: number;
  }> = [];

  for (let w = 0; w < effectiveK; w++) {
    const oosStart = initialTrainSpan + w * oosSpan;
    const oosEnd = w === effectiveK - 1 ? total : oosStart + oosSpan;
    const trainStart = params.mode === 'ROLLING' ? w * oosSpan : 0;
    const trainSlice = ds.candles.slice(trainStart, oosStart);
    const oosSlice = ds.candles.slice(oosStart, oosEnd);

    if (trainSlice.length < 35 || oosSlice.length < 30) continue;

    const isSim = runDeterministicEventSimulation({
      candles: trainSlice,
      strategy: strat.spec,
      spec,
      costModel: params.costModel ?? 'REALISTIC_BROKER_SPEC_MODEL',
      randomSeed: 42 + w,
    });
    const oosSim = runDeterministicEventSimulation({
      candles: oosSlice,
      strategy: strat.spec,
      spec,
      costModel: params.costModel ?? 'REALISTIC_BROKER_SPEC_MODEL',
      randomSeed: 42 + w,
    });
    const isStats = computeStatisticalValidation(isSim);
    const oosStats = computeStatisticalValidation(oosSim);

    windows.push({
      windowIndex: w + 1,
      trainRange: `${trainStart}..${oosStart - 1} (${trainSlice.length})`,
      oosRange: `${oosStart}..${oosEnd - 1} (${oosSlice.length})`,
      isNetPnl: isSim.netPnl,
      oosNetPnl: oosSim.netPnl,
      isSharpe: isStats.sharpeRatio,
      oosSharpe: oosStats.sharpeRatio,
      oosTrades: oosSim.totalTrades,
    });
  }

  const avgIsSharpe = windows.length ? windows.reduce((s, w) => s + w.isSharpe, 0) / windows.length : 0;
  const avgOosSharpe = windows.length ? windows.reduce((s, w) => s + w.oosSharpe, 0) / windows.length : 0;
  const oosPositiveWindows = windows.filter((w) => w.oosNetPnl > 0).length;
  const retentionRatio =
    Math.abs(avgIsSharpe) > 1e-6 ? Number((avgOosSharpe / Math.abs(avgIsSharpe)).toFixed(4)) : 0;
  const passed = windows.length >= 2 && oosPositiveWindows >= Math.ceil(windows.length * 0.5) && avgOosSharpe > 0;

  const wfId = `WF5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  const payload = {
    wfId,
    mode: params.mode,
    windows,
    avgIsSharpe: Number(avgIsSharpe.toFixed(4)),
    avgOosSharpe: Number(avgOosSharpe.toFixed(4)),
    oosRetentionRatio: retentionRatio,
    passed,
    originTag: ds.originTag,
  };

  db.prepare(
    `INSERT INTO emp005_walk_forward_runs (
      wf_id, strategy_id, dataset_id, mode, windows_count, oos_retention_ratio, passed, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(wfId, strat.strategyId, ds.datasetId, params.mode, windows.length, retentionRatio, passed ? 1 : 0, JSON.stringify(payload), now);

  appendEmp005AuditLog(params.actorId, params.actorRole, 'RUN_WALK_FORWARD', 'emp005_walk_forward_runs', wfId, {
    mode: params.mode,
    windowsCount: windows.length,
    passed,
  });

  return payload;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-16 + ENG-17: PARAMETER OPTIMIZATION + OVERFITTING DETECTION (DSR & PBO)
// ═════════════════════════════════════════════════════════════════════════════

function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - prob : prob;
}

/**
 * Computes Bailey & Lopez de Prado Deflated Sharpe Ratio (DSR) and Probability of Backtest Overfitting (PBO)
 */
export function computeOverfittingDiagnostics(params: {
  trials: Array<{
    isSharpe: number;
    oosSharpe: number;
    fastPeriod: number;
    slowPeriod: number;
    stopAtrMult: number;
    netPnl: number;
  }>;
  sampleLengthTrades: number;
}) {
  const m = params.trials.length;
  if (m < 2) {
    return {
      deflatedSharpeRatio: 0,
      pboScore: 1,
      neighborStabilityScore: 0,
      isOosDecayRatio: 1,
      overfittingWarning: true,
      reasons: ['INSUFFICIENT_TRIALS (<2)'],
    };
  }

  const isSharpes = params.trials.map((t) => t.isSharpe);
  const meanIs = isSharpes.reduce((s, x) => s + x, 0) / m;
  const stdIs = Math.sqrt(isSharpes.reduce((s, x) => s + (x - meanIs) ** 2, 0) / Math.max(1, m - 1));
  const best = [...params.trials].sort((a, b) => b.isSharpe - a.isSharpe)[0];

  // Expected max Sharpe under null hypothesis across m trials (Euler-Mascheroni approximation)
  const expectedMaxSr = stdIs > 1e-6 ? stdIs * Math.sqrt(2 * Math.log(Math.max(2, m))) : 0;
  const tObs = Math.max(10, params.sampleLengthTrades);
  const srStdErr = Math.sqrt((1 + 0.5 * best.isSharpe * best.isSharpe) / Math.max(2, tObs - 1));
  const dsrZ = srStdErr > 1e-9 ? (best.isSharpe - expectedMaxSr) / srStdErr : 0;
  const deflatedSharpeRatio = Number(normalCdf(dsrZ).toFixed(4));

  // PBO: fraction of trials where top IS quartile ranks below median OOS
  const sortedByOos = [...params.trials].sort((a, b) => a.oosSharpe - b.oosSharpe);
  const medianOos = sortedByOos[Math.floor(m / 2)].oosSharpe;
  const topQuartile = [...params.trials].sort((a, b) => b.isSharpe - a.isSharpe).slice(0, Math.max(1, Math.ceil(m * 0.25)));
  const belowMedianCount = topQuartile.filter((t) => t.oosSharpe <= medianOos).length;
  const pboScore = Number((belowMedianCount / topQuartile.length).toFixed(4));

  // Neighbor stability: compare best trial vs immediate neighbors in parameter grid
  const neighbors = params.trials.filter(
    (t) =>
      t !== best &&
      Math.abs(t.fastPeriod - best.fastPeriod) <= 4 &&
      Math.abs(t.slowPeriod - best.slowPeriod) <= 8
  );
  const avgNeighborPnl = neighbors.length
    ? neighbors.reduce((s, n) => s + n.netPnl, 0) / neighbors.length
    : best.netPnl;
  const neighborStabilityScore =
    Math.abs(best.netPnl) > 1e-6
      ? Number(Math.max(0, Math.min(1, avgNeighborPnl / Math.max(1, Math.abs(best.netPnl)))).toFixed(4))
      : 0;

  const isOosDecayRatio =
    Math.abs(best.isSharpe) > 1e-6 ? Number(((best.isSharpe - best.oosSharpe) / Math.abs(best.isSharpe)).toFixed(4)) : 1;

  const reasons: string[] = [];
  if (deflatedSharpeRatio < 0.5) reasons.push(`LOW_DEFLATED_SHARPE (${deflatedSharpeRatio})`);
  if (pboScore >= 0.5) reasons.push(`HIGH_PBO (${pboScore})`);
  if (best.oosSharpe <= 0) reasons.push(`NEGATIVE_BEST_OOS_SHARPE (${best.oosSharpe})`);
  if (neighborStabilityScore < 0.35) reasons.push(`ISOLATED_PARAMETER_PEAK (${neighborStabilityScore})`);

  return {
    deflatedSharpeRatio,
    pboScore,
    neighborStabilityScore,
    isOosDecayRatio,
    overfittingWarning: reasons.length > 0,
    reasons,
  };
}

export function runParameterOptimization(params: {
  strategyId: string;
  datasetId: string;
  specId: string;
  method: 'GRID' | 'RANDOM' | 'BAYESIAN_SURROGATE';
  costModel?: Emp005CostModelType;
  randomSeed?: number;
  maxTrials?: number;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  const ds = loadEmp005Dataset(params.datasetId);
  const spec = validateInstrumentSpecCompleteness(params.specId);
  const strat = getEmp005StrategySpec(params.strategyId);
  const seed = params.randomSeed ?? 42;
  const costModel = params.costModel ?? 'REALISTIC_BROKER_SPEC_MODEL';

  const splitIdx = Math.floor(ds.candles.length * 0.65);
  const isCandles = ds.candles.slice(0, splitIdx);
  const oosCandles = ds.candles.slice(splitIdx);
  if (isCandles.length < 40 || oosCandles.length < 30) {
    throw new Error('ERR_INSUFFICIENT_BARS_FOR_OPT: Need >= 75 bars for IS/OOS optimization.');
  }

  let candidates: Array<{ fastPeriod: number; slowPeriod: number; stopAtrMult: number; tpAtrMult: number }> = [];
  if (params.method === 'GRID') {
    for (const f of [8, 12, 16]) {
      for (const s of [20, 26, 34]) {
        if (f >= s) continue;
        for (const sl of [1.2, 1.8]) {
          candidates.push({ fastPeriod: f, slowPeriod: s, stopAtrMult: sl, tpAtrMult: Number((sl * 1.7).toFixed(2)) });
        }
      }
    }
  } else {
    let st = seed >>> 0;
    const rng = () => {
      st = (1664525 * st + 1013904223) >>> 0;
      return st / 4294967296;
    };
    const nTrials = Math.min(20, Math.max(6, params.maxTrials ?? 12));
    for (let i = 0; i < nTrials; i++) {
      const f = 6 + Math.floor(rng() * 12);
      const s = f + 8 + Math.floor(rng() * 18);
      const sl = Number((1.0 + rng() * 1.4).toFixed(2));
      const tp = Number((sl * (1.3 + rng() * 1.2)).toFixed(2));
      candidates.push({ fastPeriod: f, slowPeriod: s, stopAtrMult: sl, tpAtrMult: tp });
    }
    if (params.method === 'BAYESIAN_SURROGATE' && candidates.length >= 6) {
      // Surrogate refinement step around top-scoring early trial
      const probeSlice = candidates.slice(0, Math.floor(candidates.length / 2));
      let bestProbe = probeSlice[0];
      let bestScore = -Infinity;
      for (const c of probeSlice) {
        const sim = runDeterministicEventSimulation({
          candles: isCandles,
          strategy: { ...strat.spec, parameters: { ...strat.spec.parameters, ...c } },
          spec,
          costModel,
          randomSeed: seed,
        });
        if (sim.netPnl > bestScore) {
          bestScore = sim.netPnl;
          bestProbe = c;
        }
      }
      candidates = [
        ...probeSlice,
        { ...bestProbe, fastPeriod: Math.max(4, bestProbe.fastPeriod - 1) },
        { ...bestProbe, fastPeriod: bestProbe.fastPeriod + 1 },
        { ...bestProbe, slowPeriod: bestProbe.slowPeriod + 2 },
        { ...bestProbe, stopAtrMult: Number((bestProbe.stopAtrMult + 0.15).toFixed(2)) },
      ];
    }
  }

  const experimentId = `EXP5-OPT-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  const trialRecords: Array<{
    trialIndex: number;
    params: typeof candidates[number];
    isSharpe: number;
    oosSharpe: number;
    isNetPnl: number;
    oosNetPnl: number;
    totalTrades: number;
    rejected: boolean;
  }> = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const p = candidates[idx];
    const modSpec: Emp005StrategyRuleSpec = {
      ...strat.spec,
      parameters: { ...strat.spec.parameters, ...p },
    };
    const isSim = runDeterministicEventSimulation({ candles: isCandles, strategy: modSpec, spec, costModel, randomSeed: seed });
    const oosSim = runDeterministicEventSimulation({ candles: oosCandles, strategy: modSpec, spec, costModel, randomSeed: seed });
    const isSt = computeStatisticalValidation(isSim);
    const oosSt = computeStatisticalValidation(oosSim);
    const rejected = oosSim.netPnl <= 0 || isSim.totalTrades < 3;

    trialRecords.push({
      trialIndex: idx + 1,
      params: p,
      isSharpe: isSt.sharpeRatio,
      oosSharpe: oosSt.sharpeRatio,
      isNetPnl: isSim.netPnl,
      oosNetPnl: oosSim.netPnl,
      totalTrades: isSim.totalTrades + oosSim.totalTrades,
      rejected,
    });
  }

  const overfit = computeOverfittingDiagnostics({
    trials: trialRecords.map((t) => ({
      isSharpe: t.isSharpe,
      oosSharpe: t.oosSharpe,
      fastPeriod: t.params.fastPeriod,
      slowPeriod: t.params.slowPeriod,
      stopAtrMult: t.params.stopAtrMult,
      netPnl: t.isNetPnl,
    })),
    sampleLengthTrades: Math.max(10, trialRecords[0]?.totalTrades ?? 10),
  });

  const bestTrial = [...trialRecords].sort((a, b) => b.oosSharpe - a.oosSharpe)[0];
  const summary = {
    experimentId,
    method: params.method,
    totalTrialsLogged: trialRecords.length,
    rejectedTrialsCount: trialRecords.filter((t) => t.rejected).length,
    bestTrial,
    overfittingDiagnostics: overfit,
    originTag: ds.originTag,
  };

  db.prepare(
    `INSERT INTO emp005_experiments (
      experiment_id, project_id, hypothesis_id, strategy_id, strategy_version, dataset_id,
      experiment_type, data_hash, config_hash, output_hash, random_seed, code_version,
      status, summary_json, artifact_uri, created_by, created_at
    ) VALUES (?, 'PRJ-EMP5-001', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EMP005-V3.0', 'COMPLETED', ?, NULL, ?, ?)`
  ).run(
    experimentId,
    strat.spec.hypothesisId || null,
    strat.strategyId,
    strat.version,
    ds.datasetId,
    `OPTIMIZATION_${params.method}`,
    ds.dataHash,
    strat.configHash,
    sha256Hex(summary),
    seed,
    JSON.stringify(summary),
    params.actorId,
    now
  );

  const insTrial = db.prepare(
    `INSERT INTO emp005_experiment_trials (
      trial_id, experiment_id, trial_index, params_json, metrics_json, objective_score, is_rejected, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const t of trialRecords) {
    insTrial.run(
      `${experimentId}:T${t.trialIndex}`,
      experimentId,
      t.trialIndex,
      JSON.stringify(t.params),
      JSON.stringify({ isSharpe: t.isSharpe, oosSharpe: t.oosSharpe, isNetPnl: t.isNetPnl, oosNetPnl: t.oosNetPnl, totalTrades: t.totalTrades }),
      t.oosSharpe,
      t.rejected ? 1 : 0,
      now
    );
  }

  appendEmp005AuditLog(params.actorId, params.actorRole, 'RUN_PARAMETER_OPTIMIZATION', 'emp005_experiments', experimentId, {
    method: params.method,
    trialsCount: trialRecords.length,
    overfittingWarning: overfit.overfittingWarning,
  });

  return summary;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-18: ROBUSTNESS & STRESS TESTING ENGINE
// ═════════════════════════════════════════════════════════════════════════════

export function runRobustnessStressSuite(params: {
  strategyId: string;
  datasetId: string;
  specId: string;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  const ds = loadEmp005Dataset(params.datasetId);
  const spec = validateInstrumentSpecCompleteness(params.specId);
  const strat = getEmp005StrategySpec(params.strategyId);

  const base = runDeterministicEventSimulation({
    candles: ds.candles,
    strategy: strat.spec,
    spec,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL',
  });
  const shock15x = runDeterministicEventSimulation({
    candles: ds.candles,
    strategy: strat.spec,
    spec,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL',
    costMultiplier: 1.5,
  });
  const shock20x = runDeterministicEventSimulation({
    candles: ds.candles,
    strategy: strat.spec,
    spec,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL',
    costMultiplier: 2.0,
  });

  const pPlus15 = runDeterministicEventSimulation({
    candles: ds.candles,
    strategy: {
      ...strat.spec,
      parameters: {
        ...strat.spec.parameters,
        fastPeriod: Math.round(strat.spec.parameters.fastPeriod * 1.15),
        slowPeriod: Math.round(strat.spec.parameters.slowPeriod * 1.15),
      },
    },
    spec,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL',
  });

  const pMinus15 = runDeterministicEventSimulation({
    candles: ds.candles,
    strategy: {
      ...strat.spec,
      parameters: {
        ...strat.spec.parameters,
        fastPeriod: Math.max(3, Math.round(strat.spec.parameters.fastPeriod * 0.85)),
        slowPeriod: Math.max(8, Math.round(strat.spec.parameters.slowPeriod * 0.85)),
      },
    },
    spec,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL',
  });

  // Regime breakdown from baseline trades
  const regimeMap = new Map<string, { trades: number; netPnl: number }>();
  for (const t of base.trades) {
    const cur = regimeMap.get(t.regimeAtEntry) ?? { trades: 0, netPnl: 0 };
    cur.trades++;
    cur.netPnl = Number((cur.netPnl + t.netPnl).toFixed(2));
    regimeMap.set(t.regimeAtEntry, cur);
  }

  const report = {
    strategyId: strat.strategyId,
    datasetId: ds.datasetId,
    originTag: ds.originTag,
    scenarios: [
      { scenario: 'BASELINE_1.0X_COST', netPnl: base.netPnl, maxDdPct: base.maxDrawdownPct, trades: base.totalTrades },
      { scenario: 'STRESS_1.5X_COST', netPnl: shock15x.netPnl, maxDdPct: shock15x.maxDrawdownPct, trades: shock15x.totalTrades },
      { scenario: 'STRESS_2.0X_COST', netPnl: shock20x.netPnl, maxDdPct: shock20x.maxDrawdownPct, trades: shock20x.totalTrades },
      { scenario: 'PARAM_PERTURB_+15%', netPnl: pPlus15.netPnl, maxDdPct: pPlus15.maxDrawdownPct, trades: pPlus15.totalTrades },
      { scenario: 'PARAM_PERTURB_-15%', netPnl: pMinus15.netPnl, maxDdPct: pMinus15.maxDrawdownPct, trades: pMinus15.totalTrades },
    ],
    regimeBreakdown: Array.from(regimeMap.entries()).map(([regime, stats]) => ({ regime, ...stats })),
    costErodedUnder2x: base.netPnl > 0 && shock20x.netPnl <= 0,
    fragileUnderPerturbation: base.netPnl > 0 && (pPlus15.netPnl <= 0 || pMinus15.netPnl <= 0),
  };

  appendEmp005AuditLog(params.actorId, params.actorRole, 'RUN_STRESS_SUITE', 'emp005_strategies', strat.strategyId, {
    costErodedUnder2x: report.costErodedUnder2x,
    fragileUnderPerturbation: report.fragileUnderPerturbation,
  });

  return report;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-19: MONTE CARLO SIMULATION ENGINE (SEEDED TRADE & BLOCK BOOTSTRAP)
// ═════════════════════════════════════════════════════════════════════════════

export function runMonteCarloSimulation(params: {
  backtestId: string;
  simulationsCount?: number;
  mode?: 'TRADE_RESAMPLE' | 'BLOCK_BOOTSTRAP' | 'RETURN_COST_PERTURB';
  blockSize?: number;
  randomSeed?: number;
  initialEquity?: number;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  const tradeRows = db
    .prepare(`SELECT net_pnl, spread_cost, slippage_cost FROM emp005_trades WHERE backtest_id = ?`)
    .all(params.backtestId) as Array<{ net_pnl: number; spread_cost: number; slippage_cost: number }>;

  if (tradeRows.length < 3) {
    throw new Error(`ERR_INSUFFICIENT_TRADES_FOR_MC: Backtest ${params.backtestId} has < 3 trades (${tradeRows.length}).`);
  }

  const sims = Math.min(3000, Math.max(100, params.simulationsCount ?? 1000));
  const seed = params.randomSeed ?? 42;
  const startEq = params.initialEquity ?? 10_000;
  const mode = params.mode ?? 'BLOCK_BOOTSTRAP';
  const blockSize = Math.max(2, Math.min(tradeRows.length, params.blockSize ?? 3));

  let state = seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };

  const finalEquities: number[] = [];
  const maxDds: number[] = [];
  let ruinCount = 0;
  const n = tradeRows.length;

  for (let s = 0; s < sims; s++) {
    let eq = startEq;
    let peak = startEq;
    let maxDd = 0;
    let count = 0;

    while (count < n) {
      if (mode === 'BLOCK_BOOTSTRAP') {
        const startIdx = Math.floor(rand() * n);
        for (let b = 0; b < blockSize && count < n; b++) {
          const row = tradeRows[(startIdx + b) % n];
          eq += row.net_pnl;
          peak = Math.max(peak, eq);
          const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 100;
          maxDd = Math.max(maxDd, dd);
          count++;
        }
      } else {
        const row = tradeRows[Math.floor(rand() * n)];
        const jitter = mode === 'RETURN_COST_PERTURB' ? (rand() - 0.5) * 0.25 * Math.abs(row.net_pnl) - row.spread_cost * rand() * 0.2 : 0;
        eq += row.net_pnl + jitter;
        peak = Math.max(peak, eq);
        const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 100;
        maxDd = Math.max(maxDd, dd);
        count++;
      }
    }

    if (eq <= startEq * 0.5) ruinCount++;
    finalEquities.push(Number(eq.toFixed(2)));
    maxDds.push(Number(maxDd.toFixed(2)));
  }

  finalEquities.sort((a, b) => a - b);
  maxDds.sort((a, b) => a - b);

  const p5FinalEquity = finalEquities[Math.floor(sims * 0.05)];
  const p50FinalEquity = finalEquities[Math.floor(sims * 0.5)];
  const p95FinalEquity = finalEquities[Math.floor(sims * 0.95)];
  const p95MaxDdPct = maxDds[Math.floor(sims * 0.95)];
  const ruinProbability = Number((ruinCount / sims).toFixed(4));

  const mcId = `MC5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  const payload = {
    mcId,
    backtestId: params.backtestId,
    mode,
    simulationsCount: sims,
    randomSeed: seed,
    p5FinalEquity,
    p50FinalEquity,
    p95FinalEquity,
    p95MaxDdPct,
    ruinProbability,
    sampleTradesCount: n,
  };

  db.prepare(
    `INSERT INTO emp005_monte_carlo_runs (
      mc_id, backtest_id, simulations_count, random_seed,
      p5_final_equity, p50_final_equity, p95_final_equity, p95_max_dd_pct, ruin_probability, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    mcId,
    params.backtestId,
    sims,
    seed,
    p5FinalEquity,
    p50FinalEquity,
    p95FinalEquity,
    p95MaxDdPct,
    ruinProbability,
    JSON.stringify(payload),
    now
  );

  appendEmp005AuditLog(params.actorId, params.actorRole, 'RUN_MONTE_CARLO', 'emp005_monte_carlo_runs', mcId, {
    backtestId: params.backtestId,
    seed,
    p5FinalEquity,
    p95MaxDdPct,
  });

  return payload;
}

export function validateBacktestStatistically(params: {
  backtestId: string;
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  const bt = db
    .prepare(`SELECT * FROM emp005_backtests WHERE backtest_id = ?`)
    .get(params.backtestId) as Record<string, unknown> | undefined;
  if (!bt) throw new Error(`ERR_BACKTEST_NOT_FOUND: ${params.backtestId}`);

  const tradeRows = db
    .prepare(`SELECT * FROM emp005_trades WHERE backtest_id = ?`)
    .all(params.backtestId) as Array<Record<string, unknown>>;
  const equityCurve = JSON.parse(String(bt.equity_curve_json)) as Array<{ barIndex: number; timestampUtc: string; equity: number; drawdownPct: number }>;

  const trades: SimTradeRecord[] = tradeRows.map((r) => ({
    tradeId: String(r.trade_id),
    positionId: String(r.position_id),
    side: String(r.side) as 'LONG' | 'SHORT',
    qty: Number(r.qty),
    entryTimeUtc: String(r.entry_time_utc),
    exitTimeUtc: String(r.exit_time_utc),
    entryPrice: Number(r.entry_price),
    exitPrice: Number(r.exit_price),
    grossPnl: Number(r.gross_pnl),
    spreadCost: Number(r.spread_cost),
    slippageCost: Number(r.slippage_cost),
    commissionCost: Number(r.commission_cost),
    swapCost: Number(r.swap_cost),
    netPnl: Number(r.net_pnl),
    maePoints: Number(r.mae_points),
    mfePoints: Number(r.mfe_points),
    exitReason: String(r.exit_reason),
    ambiguousIntrabar: Number(r.ambiguous_intrabar) === 1,
    entryBarIndex: 0,
    exitBarIndex: 0,
    regimeAtEntry: 'UNKNOWN',
    returnPct: Number(((Number(r.net_pnl) / 10000) * 100).toFixed(4)),
  }));

  const stats = computeStatisticalValidation({
    dataHash: String(bt.data_hash),
    configHash: String(bt.config_hash),
    outputHash: String(bt.output_hash),
    randomSeed: Number(bt.random_seed),
    initialEquity: 10_000,
    finalEquity: 10_000 + Number(bt.net_pnl),
    totalTrades: trades.length,
    grossPnl: Number(bt.gross_pnl),
    totalSpreadCost: 0,
    totalSlippageCost: 0,
    totalCommissionCost: 0,
    totalSwapCost: 0,
    totalCosts: Number(bt.total_costs),
    netPnl: Number(bt.net_pnl),
    maxDrawdownPct: Number(bt.max_drawdown_pct),
    ambiguousIntrabarCount: 0,
    ruinHalted: false,
    costModel: String(bt.cost_model) as Emp005CostModelType,
    conflictPolicy: 'CONSERVATIVE_SL_FIRST',
    events: [],
    orders: [],
    fills: [],
    positions: [],
    trades,
    equityCurve,
  });

  const validationId = `VAL5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const passed = !stats.insufficientSampleWarning && stats.profitFactor > 1.0 && stats.netPnl > 0;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO emp005_validation_runs (
      validation_id, backtest_id, validation_type, passed, deflated_sharpe, pbo_score, overfitting_warning, payload_json, created_at
    ) VALUES (?, ?, 'STATISTICAL_VALIDATION', ?, NULL, NULL, ?, ?, ?)`
  ).run(validationId, params.backtestId, passed ? 1 : 0, stats.insufficientSampleWarning ? 1 : 0, JSON.stringify(stats), now);

  appendEmp005AuditLog(params.actorId, params.actorRole, 'VALIDATE_BACKTEST_STATS', 'emp005_validation_runs', validationId, {
    backtestId: params.backtestId,
    passed,
    tradeCount: stats.tradeCount,
  });

  return { validationId, passed, stats };
}
