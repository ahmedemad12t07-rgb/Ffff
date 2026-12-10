/**
 * EMP-015 – Causal Strategy Simulation, 7 Market Regimes Breakdown,
 * Parameter Sensitivity Matrix, Stress Testing, and Version Comparison.
 * STRICTLY CAUSAL: Signal evaluated strictly on closed bar i -> executed at bar i+1 open (no look-ahead).
 */
import {
  EMP015_MARKET_REGIMES,
  type CentContractSpec,
  type Emp015MarketRegime,
} from '../config/constants.ts';
import type {
  CostModelConfig,
  Emp015CandleBar,
  ParameterSensitivityCell,
  RegimeBreakdownRow,
  SimulatedTradeRecord,
  StrategyConfigParams,
  StressTestScenarioResult,
  UnifiedPerformanceMetrics,
  WalkForwardFoldResult,
} from '../types/index.ts';
import {
  computeTradeAccountingUsc,
  computeUnifiedMetrics,
  round2,
  round4,
  validateCentContractSpec,
} from '../utils/mathAndStats.ts';
import { buildWalkForwardWindows } from './antiLeakageAndSplits.ts';

/**
 * Classifies causal market regime up to index `idx` (strictly using bars <= idx, zero future leakage).
 */
export function classifyCausalRegime(bars: Emp015CandleBar[], idx: number): Emp015MarketRegime {
  if (idx < 25 || idx >= bars.length) return 'UNKNOWN';

  const atrPeriod = 14;
  let atrSum = 0;
  const ranges: number[] = [];
  for (let j = idx - atrPeriod + 1; j <= idx; j++) {
    const cur = bars[j];
    const prevClose = bars[j - 1].close;
    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prevClose), Math.abs(cur.low - prevClose));
    atrSum += tr;
    ranges.push(cur.high - cur.low);
  }
  const atr = atrSum / atrPeriod;
  const price = bars[idx].close;
  if (price <= 0 || !Number.isFinite(atr)) return 'UNKNOWN';

  const atrPct = (atr / price) * 100;
  const curBar = bars[idx];
  const curRange = curBar.high - curBar.low;
  const avgRange = ranges.reduce((a, b) => a + b, 0) / ranges.length;

  // Check for sudden spike / news-driven candle (> 3.2x recent average range)
  if (avgRange > 0 && curRange > avgRange * 3.2) {
    return 'NEWS_DRIVEN';
  }

  // Check directional efficiency over last 20 bars
  const lookback = 20;
  const netMove = Math.abs(bars[idx].close - bars[idx - lookback].close);
  let pathLength = 0;
  for (let j = idx - lookback + 1; j <= idx; j++) {
    pathLength += Math.abs(bars[j].close - bars[j - 1].close);
  }
  const efficiency = pathLength > 0 ? netMove / pathLength : 0;

  // Check erratic wicks / unstable regime
  let hugeWickCount = 0;
  for (let j = idx - 9; j <= idx; j++) {
    const b = bars[j];
    const body = Math.abs(b.close - b.open);
    const rng = b.high - b.low;
    if (rng > 0 && body / rng < 0.15) hugeWickCount++;
  }
  if (hugeWickCount >= 6) return 'UNSTABLE';

  if (atrPct >= 0.45) return 'HIGH_VOLATILITY';
  if (atrPct <= 0.12) return 'LOW_VOLATILITY';
  if (efficiency >= 0.38) return 'TRENDING';
  return 'RANGING';
}

export interface SimulationRunOutput {
  status: 'OK' | 'NO_TRADE' | 'REQUEST_MORE_DATA';
  reason: string | null;
  trades: SimulatedTradeRecord[];
  metrics: UnifiedPerformanceMetrics;
  barRegimes: Emp015MarketRegime[];
}

/**
 * Pure causal XAUUSD Cent-Account simulator.
 * Signal evaluated at closed bar `i-1`, filled at bar `i` open (zero look-ahead).
 */
export function simulateCausalStrategy(params: {
  bars: Emp015CandleBar[];
  strategy: StrategyConfigParams;
  costs: CostModelConfig;
  spec: CentContractSpec;
  initialBalanceUsc: number;
}): SimulationRunOutput {
  const { bars, strategy, costs, spec, initialBalanceUsc } = params;

  const specCheck = validateCentContractSpec(spec);
  if (!specCheck.valid) {
    const emptyMetrics = computeUnifiedMetrics({
      trades: [],
      initialBalanceUsc,
      totalBarsDurationMs: 0,
    });
    return {
      status: 'REQUEST_MORE_DATA',
      reason: `REQUEST_MORE_DATA: ${specCheck.reasons.join(' | ')}`,
      trades: [],
      metrics: {
        ...emptyMetrics,
        status: 'REQUEST_MORE_DATA',
        statusReason: `REQUEST_MORE_DATA: ${specCheck.reasons.join(' | ')}`,
      },
      barRegimes: [],
    };
  }

  const fastPeriod = Math.max(3, strategy.fastMa);
  const slowPeriod = Math.max(fastPeriod + 3, strategy.slowMa);
  const atrPeriod = Math.max(5, strategy.atrPeriod ?? 14);
  const rsiPeriod = Math.max(5, strategy.rsiPeriod ?? 14);
  const minBarsRequired = Math.max(slowPeriod + 15, 60);

  if (bars.length < minBarsRequired) {
    const msg = `REQUEST_MORE_DATA: عدد الشموع (${bars.length}) أقل من الحد الأدنى المطلوب (${minBarsRequired}).`;
    const emptyMetrics = computeUnifiedMetrics({
      trades: [],
      initialBalanceUsc,
      totalBarsDurationMs: 0,
    });
    return {
      status: 'REQUEST_MORE_DATA',
      reason: msg,
      trades: [],
      metrics: {
        ...emptyMetrics,
        status: 'REQUEST_MORE_DATA',
        statusReason: msg,
      },
      barRegimes: [],
    };
  }

  const barRegimes: Emp015MarketRegime[] = bars.map((_, i) => classifyCausalRegime(bars, i));

  const sma = (idx: number, period: number): number | null => {
    if (idx < period - 1) return null;
    let sum = 0;
    for (let j = idx - period + 1; j <= idx; j++) sum += bars[j].close;
    return sum / period;
  };

  const atr = (idx: number): number => {
    if (idx < atrPeriod) return 2.5;
    let sum = 0;
    for (let j = idx - atrPeriod + 1; j <= idx; j++) {
      const c = bars[j];
      const p = bars[j - 1].close;
      sum += Math.max(c.high - c.low, Math.abs(c.high - p), Math.abs(c.low - p));
    }
    return Math.max(spec.tickSize * 10, sum / atrPeriod);
  };

  const rsi = (idx: number): number => {
    if (idx < rsiPeriod) return 50;
    let gains = 0;
    let losses = 0;
    for (let j = idx - rsiPeriod + 1; j <= idx; j++) {
      const diff = bars[j].close - bars[j - 1].close;
      if (diff >= 0) gains += diff;
      else losses += Math.abs(diff);
    }
    if (losses === 0) return gains > 0 ? 100 : 50;
    const rs = gains / losses;
    return 100 - 100 / (1 + rs);
  };

  let balanceUsc = initialBalanceUsc;
  const trades: SimulatedTradeRecord[] = [];
  let openPos: {
    direction: 'BUY' | 'SELL';
    signalTs: number;
    entryTs: number;
    entryPrice: number;
    sl: number;
    tp: number;
    lotSize: number;
    riskDistance: number;
    regime: Emp015MarketRegime;
  } | null = null;

  for (let i = slowPeriod + 1; i < bars.length; i++) {
    const curBar = bars[i];

    // Check open position exit inside curBar
    if (openPos) {
      let exitPrice: number | null = null;
      if (openPos.direction === 'BUY') {
        if (curBar.low <= openPos.sl) exitPrice = openPos.sl;
        else if (curBar.high >= openPos.tp) exitPrice = openPos.tp;
      } else {
        if (curBar.high >= openPos.sl) exitPrice = openPos.sl;
        else if (curBar.low <= openPos.tp) exitPrice = openPos.tp;
      }

      if (exitPrice !== null || i === bars.length - 1) {
        const finalExit = exitPrice ?? curBar.close;
        const holdingNights = Math.floor(Math.max(0, curBar.ts - openPos.entryTs) / (24 * 3600_000));
        const acct = computeTradeAccountingUsc({
          direction: openPos.direction,
          entryPrice: openPos.entryPrice,
          exitPrice: finalExit,
          lotSize: openPos.lotSize,
          holdingNights,
          spreadPips: costs.spreadPips,
          slippagePips: costs.slippagePips,
          commissionPerLotUsc: costs.commissionPerLotUsc,
          swapPerNightUsc: costs.swapPerNightUsc,
          spec,
        });

        balanceUsc = round2(balanceUsc + acct.netPnlUsc);
        const riskUsdUsc = Math.max(
          1,
          (openPos.riskDistance / spec.tickSize) * spec.tickValueUsc * openPos.lotSize
        );
        const rMultiple = round4(acct.netPnlUsc / riskUsdUsc);

        trades.push({
          tradeNo: trades.length + 1,
          direction: openPos.direction,
          signalTs: openPos.signalTs,
          entryTs: openPos.entryTs,
          exitTs: curBar.ts,
          entryPrice: round2(openPos.entryPrice),
          exitPrice: round2(finalExit),
          stopLoss: round2(openPos.sl),
          takeProfit: round2(openPos.tp),
          lotSize: openPos.lotSize,
          grossPnlUsc: acct.grossPnlUsc,
          spreadCostUsc: acct.spreadCostUsc,
          commissionCostUsc: acct.commissionCostUsc,
          slippageCostUsc: acct.slippageCostUsc,
          swapCostUsc: acct.swapCostUsc,
          totalCostUsc: acct.totalCostUsc,
          netPnlUsc: acct.netPnlUsc,
          balanceAfterUsc: balanceUsc,
          rMultiple,
          holdingMinutes: round2((curBar.ts - openPos.entryTs) / 60_000),
          regime: openPos.regime,
        });

        openPos = null;
      }
      continue;
    }

    // Evaluate signal STRICTLY at closed bar i-1 and i-2 (causal!) -> enter at curBar.open
    const sigIdx = i - 1;
    const fastNow = sma(sigIdx, fastPeriod);
    const fastPrev = sma(sigIdx - 1, fastPeriod);
    const slowNow = sma(sigIdx, slowPeriod);
    const slowPrev = sma(sigIdx - 1, slowPeriod);
    if (fastNow == null || fastPrev == null || slowNow == null || slowPrev == null) continue;

    const rsiVal = rsi(sigIdx);
    const rsiMin = strategy.rsiMin ?? 25;
    const rsiMax = strategy.rsiMax ?? 75;
    const atrVal = atr(sigIdx);
    const slDist = Math.max(spec.tickSize * 20, atrVal * strategy.atrMultSl);

    const riskBudgetUsc = Math.max(10, balanceUsc * (strategy.riskPerTradePct / 100));
    const slTicks = slDist / spec.tickSize;
    const riskPerLotUsc = Math.max(1, slTicks * spec.tickValueUsc);
    const rawLots = riskBudgetUsc / riskPerLotUsc;
    const steppedLots = Math.floor(rawLots / spec.lotStep) * spec.lotStep;
    const lotSize = round2(Math.min(spec.maxLot, Math.max(spec.minLot, steppedLots)));

    if (fastPrev <= slowPrev && fastNow > slowNow && rsiVal >= rsiMin && rsiVal <= rsiMax) {
      openPos = {
        direction: 'BUY',
        signalTs: bars[sigIdx].ts,
        entryTs: curBar.ts,
        entryPrice: curBar.open,
        sl: curBar.open - slDist,
        tp: curBar.open + slDist * strategy.rrRatio,
        lotSize,
        riskDistance: slDist,
        regime: barRegimes[sigIdx],
      };
    } else if (fastPrev >= slowPrev && fastNow < slowNow && rsiVal >= rsiMin && rsiVal <= rsiMax) {
      openPos = {
        direction: 'SELL',
        signalTs: bars[sigIdx].ts,
        entryTs: curBar.ts,
        entryPrice: curBar.open,
        sl: curBar.open + slDist,
        tp: curBar.open - slDist * strategy.rrRatio,
        lotSize,
        riskDistance: slDist,
        regime: barRegimes[sigIdx],
      };
    }
  }

  const totalBarsDurationMs = bars.length > 1 ? Math.max(0, bars[bars.length - 1].ts - bars[0].ts) : 0;
  const metrics = computeUnifiedMetrics({
    trades,
    initialBalanceUsc,
    totalBarsDurationMs,
  });

  return {
    status: metrics.status,
    reason: metrics.statusReason,
    trades,
    metrics,
    barRegimes,
  };
}

/**
 * Aggregates performance strictly across the 7 official market regimes.
 */
export function computeRegimeBreakdown(params: {
  bars: Emp015CandleBar[];
  barRegimes: Emp015MarketRegime[];
  trades: SimulatedTradeRecord[];
  initialBalanceUsc: number;
}): RegimeBreakdownRow[] {
  return EMP015_MARKET_REGIMES.map((regime) => {
    const barsCount = params.barRegimes.filter((r) => r === regime).length;
    const regTrades = params.trades.filter((t) => t.regime === regime);
    const m = computeUnifiedMetrics({
      trades: regTrades,
      initialBalanceUsc: params.initialBalanceUsc,
      totalBarsDurationMs: 0,
    });
    return {
      regime,
      barsCount,
      tradeCount: m.tradeCount,
      netProfitUsc: m.netProfitUsc,
      winRatePct: m.winRatePct,
      profitFactor: m.profitFactor,
      maxDrawdownUsc: m.maxDrawdownUsc,
      maxDrawdownPct: m.maxDrawdownPct,
    };
  });
}

/**
 * Evaluates rolling Walk-Forward folds with Purge + Embargo separation.
 */
export function runWalkForwardAnalysis(params: {
  bars: Emp015CandleBar[];
  strategy: StrategyConfigParams;
  costs: CostModelConfig;
  spec: CentContractSpec;
  initialBalanceUsc: number;
  folds: number;
  purgeBars: number;
  embargoBars: number;
}): WalkForwardFoldResult[] {
  const windows = buildWalkForwardWindows(params.bars, {
    folds: params.folds,
    purgeBars: params.purgeBars,
    embargoBars: params.embargoBars,
  });

  return windows.map((w) => {
    const isRun = simulateCausalStrategy({
      bars: w.trainBars,
      strategy: params.strategy,
      costs: params.costs,
      spec: params.spec,
      initialBalanceUsc: params.initialBalanceUsc,
    });
    const oosRun = simulateCausalStrategy({
      bars: w.testBars,
      strategy: params.strategy,
      costs: params.costs,
      spec: params.spec,
      initialBalanceUsc: params.initialBalanceUsc,
    });

    let degradationPct: number | null = null;
    if (isRun.metrics.profitFactor && isRun.metrics.profitFactor > 0 && oosRun.metrics.profitFactor != null) {
      degradationPct = round2(
        ((oosRun.metrics.profitFactor - isRun.metrics.profitFactor) / isRun.metrics.profitFactor) * 100
      );
    }

    return {
      foldNo: w.foldNo,
      trainBars: w.trainBars.length,
      purgeBars: w.purgeBars,
      embargoBars: w.embargoBars,
      testBars: w.testBars.length,
      trainStartIso: new Date(w.trainBars[0].ts).toISOString(),
      trainEndIso: new Date(w.trainBars[w.trainBars.length - 1].ts).toISOString(),
      testStartIso: new Date(w.testBars[0].ts).toISOString(),
      testEndIso: new Date(w.testBars[w.testBars.length - 1].ts).toISOString(),
      inSampleMetrics: isRun.metrics,
      outOfSampleMetrics: oosRun.metrics,
      degradationPct,
    };
  });
}

/**
 * Parameter Sensitivity Matrix around base parameters (never hides unprofitable cells).
 */
export function runParameterSensitivityGrid(params: {
  bars: Emp015CandleBar[];
  baseStrategy: StrategyConfigParams;
  costs: CostModelConfig;
  spec: CentContractSpec;
  initialBalanceUsc: number;
}): {
  cells: ParameterSensitivityCell[];
  profitableCellsPct: number;
  stabilityScore: number;
} {
  const fastOffsets = [-4, 0, 4];
  const slowOffsets = [-10, 0, 10];
  const cells: ParameterSensitivityCell[] = [];

  for (const df of fastOffsets) {
    for (const ds of slowOffsets) {
      const fastMa = Math.max(5, params.baseStrategy.fastMa + df);
      const slowMa = Math.max(fastMa + 5, params.baseStrategy.slowMa + ds);
      const sim = simulateCausalStrategy({
        bars: params.bars,
        strategy: {
          ...params.baseStrategy,
          fastMa,
          slowMa,
        },
        costs: params.costs,
        spec: params.spec,
        initialBalanceUsc: params.initialBalanceUsc,
      });
      cells.push({
        fastMa,
        slowMa,
        atrMultSl: params.baseStrategy.atrMultSl,
        rrRatio: params.baseStrategy.rrRatio,
        tradeCount: sim.metrics.tradeCount,
        netProfitUsc: sim.metrics.netProfitUsc,
        profitFactor: sim.metrics.profitFactor,
        maxDrawdownPct: sim.metrics.maxDrawdownPct,
        status: sim.status,
      });
    }
  }

  const evaluated = cells.filter((c) => c.status === 'OK');
  const profitable = evaluated.filter((c) => c.netProfitUsc > 0);
  const profitableCellsPct = evaluated.length > 0 ? round2((profitable.length / evaluated.length) * 100) : 0;
  const stabilityScore =
    evaluated.length > 0
      ? round2(
          evaluated.filter((c) => c.profitFactor !== null && c.profitFactor >= 1.0 && c.maxDrawdownPct <= 25).length /
            evaluated.length *
            100
        )
      : 0;

  return {
    cells,
    profitableCellsPct,
    stabilityScore,
  };
}

/**
 * Spread & Slippage Stress Testing across progressive execution shock multipliers.
 */
export function runSpreadAndSlippageStressTests(params: {
  bars: Emp015CandleBar[];
  strategy: StrategyConfigParams;
  baseCosts: CostModelConfig;
  spec: CentContractSpec;
  initialBalanceUsc: number;
}): StressTestScenarioResult[] {
  const scenarios = [
    { name: 'BASE_REALISTIC', spreadMult: 1.0, slipMult: 1.0 },
    { name: 'MODERATE_STRESS_1.5X', spreadMult: 1.5, slipMult: 1.5 },
    { name: 'HIGH_STRESS_2X', spreadMult: 2.0, slipMult: 2.0 },
    { name: 'SEVERE_NEWS_SHOCK_3X', spreadMult: 3.0, slipMult: 3.0 },
    { name: 'EXTREME_ILLIQUIDITY_5X', spreadMult: 5.0, slipMult: 5.0 },
  ];

  return scenarios.map((sc) => {
    const effectiveSpread = round2(params.baseCosts.spreadPips * sc.spreadMult);
    const effectiveSlippage = round2(params.baseCosts.slippagePips * sc.slipMult);
    const sim = simulateCausalStrategy({
      bars: params.bars,
      strategy: params.strategy,
      costs: {
        ...params.baseCosts,
        spreadPips: effectiveSpread,
        slippagePips: effectiveSlippage,
      },
      spec: params.spec,
      initialBalanceUsc: params.initialBalanceUsc,
    });

    const survivalPassed =
      sim.status === 'OK' &&
      sim.metrics.netProfitUsc > 0 &&
      sim.metrics.maxDrawdownPct < 30;

    return {
      scenarioName: sc.name,
      spreadMultiplier: sc.spreadMult,
      slippageMultiplier: sc.slipMult,
      effectiveSpreadPips: effectiveSpread,
      effectiveSlippagePips: effectiveSlippage,
      metrics: sim.metrics,
      survivalPassed,
    };
  });
}
