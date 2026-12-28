import { appendAuditLog, db } from '../db.ts';
import {
  assertNonOverlappingIsOos,
  getExtendedCsvArchiveIsOosSplit,
  loadExtendedCsvHistoricalArchive,
  normalizeExtendedArchiveTimeframe,
} from './historicalCsvArchiveEngine.ts';
import {
  assertHomogeneousBars,
  isDemoOrTestSource,
  selectSingleSourceSeries,
  type CandleBar,
} from './marketEngine.ts';

export type BacktestDataSourceScope = 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DEMO';

export interface BacktestRequest {
  strategyId: string;
  testType: string;
  timeframe: string;
  initialBalance: number;
  accountType: string;
  spreadPips: number;
  commissionPerLot: number;
  slippagePips: number;
  swapPerNight?: number;
  riskPerTradePct?: number;
  allowDemoData?: boolean;
  dataSourceScope?: BacktestDataSourceScope;
}

export interface StrategyParams {
  fastMa?: number;
  slowMa?: number;
  atrMultSl?: number;
  rrRatio?: number;
  rsiMin?: number;
  rsiMax?: number;
}

export interface TradeSimRecord {
  trade_no: number;
  direction: 'BUY' | 'SELL';
  entry_ts: number;
  exit_ts: number;
  entry_price: number;
  exit_price: number;
  lot_size: number;
  gross_pnl: number;
  costs: number;
  swap_cost: number;
  net_pnl: number;
  balance_after: number;
  mae_usd?: number;
  mae_pct?: number;
}

export interface WalkForwardFoldSummary {
  foldIndex: number;
  trainStartTs: number;
  trainEndTs: number;
  testStartTs: number;
  testEndTs: number;
  trainBars: number;
  testBars: number;
  embargoBars: number;
  netProfit: number;
  maxDrawdown: number;
  totalTrades: number;
  profitFactor: number;
}

export interface SimulationSummary {
  initialBalance: number;
  finalBalance: number;
  grossProfit: number;
  netProfit: number;
  totalCosts: number;
  totalSwapCost: number;
  grossProfitFactor: number;
  profitFactor: number;
  winRate: number;
  maxDrawdown: number;
  maxUnrealizedDrawdownPct?: number;
  intrabarModel?: string;
  expectancy: number;
  grossExpectancy: number;
  avgWin: number;
  avgLoss: number;
  totalTrades: number;
  avgHoldingMinutes: number;
  trades: TradeSimRecord[];
  equityCurve: Array<{ ts: number; equity: number; label: string }>;
  drawdownCurve: Array<{ ts: number; drawdownPct: number }>;
  monthlyReturns: Array<{ month: string; pnl: number }>;
  walkForwardFolds?: WalkForwardFoldSummary[];
}

export function simulateStrategyOnBars(
  activeBars: CandleBar[],
  params: StrategyParams,
  opts: {
    initialBalance: number;
    spreadPips: number;
    commissionPerLot: number;
    slippagePips: number;
    swapPerNight?: number;
    riskPerTradePct?: number;
    regimeCostMultiplier?: number;
  }
): SimulationSummary {
  const fastPeriod = Math.max(5, params.fastMa ?? 20);
  const slowPeriod = Math.max(fastPeriod + 5, params.slowMa ?? 50);
  const atrMult = params.atrMultSl ?? 1.5;
  const rrRatio = params.rrRatio ?? 2.2;
  const riskPct = Math.min(Math.max(opts.riskPerTradePct ?? 0.5, 0.1), 2.0);
  const mult = Math.max(0.5, opts.regimeCostMultiplier ?? 1.0);
  const swapRate = Math.max(0, opts.swapPerNight ?? 0);

  let balance = opts.initialBalance;
  let peakEquity = opts.initialBalance;
  let maxDrawdownPct = 0;
  let maxUnrealizedDrawdownPct = 0;

  const equityCurve: Array<{ ts: number; equity: number; label: string }> = [
    { ts: activeBars[0]?.ts ?? Date.now(), equity: balance, label: 'البداية' },
  ];
  const drawdownCurve: Array<{ ts: number; drawdownPct: number }> = [
    { ts: activeBars[0]?.ts ?? Date.now(), drawdownPct: 0 },
  ];

  const trades: TradeSimRecord[] = [];

  const calcSma = (idx: number, period: number) => {
    if (idx < period - 1) return null;
    let sum = 0;
    for (let j = idx - period + 1; j <= idx; j++) sum += activeBars[j].close;
    return sum / period;
  };

  const calcAtr = (idx: number, period = 14): number | null => {
    if (idx < period) return null;
    let sum = 0;
    for (let j = idx - period + 1; j <= idx; j++) {
      const cur = activeBars[j];
      const prev = activeBars[j - 1].close;
      sum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev), Math.abs(cur.low - prev));
    }
    return Math.max(0.5, sum / period);
  };

  let openPosition: {
    direction: 'BUY' | 'SELL';
    entryTs: number;
    entryPrice: number;
    sl: number;
    tp: number;
    lots: number;
    maxAdversePriceDiff: number;
  } | null = null;

  // Spread/Slippage in price units for Gold (1 pip = $0.10 per oz), scaled by market regime multiplier
  const costPrice = (Math.max(0, opts.spreadPips) + Math.max(0, opts.slippagePips)) * mult * 0.1;

  for (let i = slowPeriod; i < activeBars.length; i++) {
    const bar = activeBars[i];

    if (openPosition) {
      // Conservative intrabar model: evaluate adverse extreme first (BUY: bar.low, SELL: bar.high)
      // to capture true unrealized drawdown / MAE even if the trade later closes in profit.
      const adversePrice = openPosition.direction === 'BUY' ? Math.max(bar.low, openPosition.sl) : Math.min(bar.high, openPosition.sl);
      const adverseDiff =
        openPosition.direction === 'BUY'
          ? Math.max(0, openPosition.entryPrice - adversePrice)
          : Math.max(0, adversePrice - openPosition.entryPrice);
      if (adverseDiff > openPosition.maxAdversePriceDiff) {
        openPosition.maxAdversePriceDiff = adverseDiff;
      }

      const favorablePrice = openPosition.direction === 'BUY' ? Math.min(bar.high, openPosition.tp) : Math.max(bar.low, openPosition.tp);
      const favorablePnl =
        (openPosition.direction === 'BUY'
          ? favorablePrice - openPosition.entryPrice
          : openPosition.entryPrice - favorablePrice) *
        100 *
        openPosition.lots;
      const adverseUnrealizedPnl = -(adverseDiff * 100 * openPosition.lots);
      const equityAtAdverse = balance + adverseUnrealizedPnl;
      const mtmClosePnl =
        (openPosition.direction === 'BUY'
          ? bar.close - openPosition.entryPrice
          : openPosition.entryPrice - bar.close) *
        100 *
        openPosition.lots;
      const equityAtClose = balance + mtmClosePnl;

      if (balance + favorablePnl > peakEquity && bar.low > openPosition.sl && bar.high < openPosition.tp) {
        // Track favorable peak cautiously only using close-to-close unrealized peak to avoid impossible ordering
        if (equityAtClose > peakEquity) peakEquity = equityAtClose;
      } else if (equityAtClose > peakEquity) {
        peakEquity = equityAtClose;
      }

      const unrealizedDdPct =
        peakEquity > 0 ? Number((((peakEquity - equityAtAdverse) / peakEquity) * 100).toFixed(2)) : 0;
      if (unrealizedDdPct > maxUnrealizedDrawdownPct) maxUnrealizedDrawdownPct = unrealizedDdPct;
      if (unrealizedDdPct > maxDrawdownPct) maxDrawdownPct = unrealizedDdPct;

      let exitPrice: number | null = null;
      if (openPosition.direction === 'BUY') {
        if (bar.low <= openPosition.sl) exitPrice = openPosition.sl;
        else if (bar.high >= openPosition.tp) exitPrice = openPosition.tp;
      } else {
        if (bar.high >= openPosition.sl) exitPrice = openPosition.sl;
        else if (bar.low <= openPosition.tp) exitPrice = openPosition.tp;
      }

      if (exitPrice !== null || i === activeBars.length - 1) {
        const finalExit = exitPrice ?? bar.close;
        const priceDiff =
          openPosition.direction === 'BUY'
            ? finalExit - openPosition.entryPrice
            : openPosition.entryPrice - finalExit;
        const grossPnl = Number((priceDiff * 100 * openPosition.lots).toFixed(2));
        const holdingNights = Math.floor(Math.max(0, bar.ts - openPosition.entryTs) / (24 * 3600_000));
        const swapCost = Number((holdingNights * swapRate * openPosition.lots).toFixed(2));
        const execCosts = Number(((costPrice * 100 + Math.max(0, opts.commissionPerLot) * mult) * openPosition.lots).toFixed(2));
        const totalTradeCost = Number((execCosts + swapCost).toFixed(2));
        const netPnl = Number((grossPnl - totalTradeCost).toFixed(2));
        const maeUsd = Number((openPosition.maxAdversePriceDiff * 100 * openPosition.lots).toFixed(2));
        const maePct = balance > 0 ? Number(((maeUsd / balance) * 100).toFixed(2)) : 0;
        balance = Number((balance + netPnl).toFixed(2));
        if (balance > peakEquity) peakEquity = balance;
        const ddPct = peakEquity > 0 ? Number((((peakEquity - balance) / peakEquity) * 100).toFixed(2)) : 0;
        if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

        trades.push({
          trade_no: trades.length + 1,
          direction: openPosition.direction,
          entry_ts: openPosition.entryTs,
          exit_ts: bar.ts,
          entry_price: Number(openPosition.entryPrice.toFixed(2)),
          exit_price: Number(finalExit.toFixed(2)),
          lot_size: openPosition.lots,
          gross_pnl: grossPnl,
          costs: totalTradeCost,
          swap_cost: swapCost,
          net_pnl: netPnl,
          balance_after: balance,
          mae_usd: maeUsd,
          mae_pct: maePct,
        });

        equityCurve.push({ ts: bar.ts, equity: balance, label: `#${trades.length}` });
        drawdownCurve.push({ ts: bar.ts, drawdownPct: Math.max(ddPct, unrealizedDdPct) });
        openPosition = null;
      } else {
        drawdownCurve.push({ ts: bar.ts, drawdownPct: unrealizedDdPct });
      }
      continue;
    }

    const fastNow = calcSma(i, fastPeriod);
    const fastPrev = calcSma(i - 1, fastPeriod);
    const slowNow = calcSma(i, slowPeriod);
    const slowPrev = calcSma(i - 1, slowPeriod);

    if (fastNow && fastPrev && slowNow && slowPrev) {
      const atr = calcAtr(i);
      if (atr === null) continue;
      const slDist = atr * atrMult;
      const riskUsd = balance * (riskPct / 100);
      const lots = Number(Math.min(Math.max(riskUsd / (slDist * 100), 0.01), 2.0).toFixed(2));

      if (fastPrev <= slowPrev && fastNow > slowNow) {
        openPosition = {
          direction: 'BUY',
          entryTs: bar.ts,
          entryPrice: bar.close,
          sl: Number((bar.close - slDist).toFixed(2)),
          tp: Number((bar.close + slDist * rrRatio).toFixed(2)),
          lots,
          maxAdversePriceDiff: 0,
        };
      } else if (fastPrev >= slowPrev && fastNow < slowNow) {
        openPosition = {
          direction: 'SELL',
          entryTs: bar.ts,
          entryPrice: bar.close,
          sl: Number((bar.close + slDist).toFixed(2)),
          tp: Number((bar.close - slDist * rrRatio).toFixed(2)),
          lots,
          maxAdversePriceDiff: 0,
        };
      }
    }
  }

  const wins = trades.filter((t) => t.net_pnl > 0);
  const losses = trades.filter((t) => t.net_pnl <= 0);
  const netWinSum = wins.reduce((s, t) => s + t.net_pnl, 0);
  const netLossSum = Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0));

  const gWins = trades.filter((t) => t.gross_pnl > 0).reduce((s, t) => s + t.gross_pnl, 0);
  const gLosses = Math.abs(trades.filter((t) => t.gross_pnl <= 0).reduce((s, t) => s + t.gross_pnl, 0));

  const grossProfit = Number(trades.reduce((s, t) => s + t.gross_pnl, 0).toFixed(2));
  const netProfit = Number((balance - opts.initialBalance).toFixed(2));
  const totalCosts = Number(trades.reduce((s, t) => s + t.costs, 0).toFixed(2));
  const totalSwapCost = Number(trades.reduce((s, t) => s + t.swap_cost, 0).toFixed(2));

  const grossProfitFactor = gLosses > 0 ? Number((gWins / gLosses).toFixed(2)) : gWins > 0 ? 99 : 0;
  const profitFactor = netLossSum > 0 ? Number((netWinSum / netLossSum).toFixed(2)) : netWinSum > 0 ? 99 : 0;
  const winRate = trades.length > 0 ? Number(((wins.length / trades.length) * 100).toFixed(1)) : 0;
  const avgWin = wins.length > 0 ? Number((netWinSum / wins.length).toFixed(2)) : 0;
  const avgLoss = losses.length > 0 ? Number((netLossSum / losses.length).toFixed(2)) : 0;
  const expectancy = trades.length > 0 ? Number((netProfit / trades.length).toFixed(2)) : 0;
  const grossExpectancy = trades.length > 0 ? Number((grossProfit / trades.length).toFixed(2)) : 0;
  const avgHoldingMinutes =
    trades.length > 0
      ? Number((trades.reduce((s, t) => s + (t.exit_ts - t.entry_ts) / 60000, 0) / trades.length).toFixed(1))
      : 0;

  const monthlyMap = new Map<string, number>();
  for (const t of trades) {
    const d = new Date(t.exit_ts);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    monthlyMap.set(key, Number(((monthlyMap.get(key) ?? 0) + t.net_pnl).toFixed(2)));
  }
  const monthlyReturns = Array.from(monthlyMap.entries()).map(([month, pnl]) => ({ month, pnl }));

  return {
    initialBalance: opts.initialBalance,
    finalBalance: balance,
    grossProfit,
    netProfit,
    totalCosts,
    totalSwapCost,
    grossProfitFactor,
    profitFactor,
    winRate,
    maxDrawdown: maxDrawdownPct,
    maxUnrealizedDrawdownPct,
    intrabarModel: 'CONSERVATIVE_ADVERSE_EXTREME_FIRST',
    expectancy,
    grossExpectancy,
    avgWin,
    avgLoss,
    totalTrades: trades.length,
    avgHoldingMinutes,
    trades,
    equityCurve,
    drawdownCurve,
    monthlyReturns,
  };
}

/**
 * Executes true Rolling Walk-Forward validation with strictly non-overlapping sequential
 * train -> embargo -> OOS test windows so test bars never leak into training windows.
 */
export function runRollingWalkForwardOnBars(
  bars: CandleBar[],
  params: StrategyParams,
  opts: {
    initialBalance: number;
    spreadPips: number;
    commissionPerLot: number;
    slippagePips: number;
    swapPerNight?: number;
    riskPerTradePct?: number;
    foldCount?: number;
    embargoBars?: number;
  }
): SimulationSummary & { walkForwardFolds: WalkForwardFoldSummary[] } {
  const folds: WalkForwardFoldSummary[] = [];
  const allTrades: TradeSimRecord[] = [];
  const allEquity: Array<{ ts: number; equity: number; label: string }> = [
    { ts: bars[0]?.ts ?? Date.now(), equity: opts.initialBalance, label: 'WF-Start' },
  ];
  const allDd: Array<{ ts: number; drawdownPct: number }> = [
    { ts: bars[0]?.ts ?? Date.now(), drawdownPct: 0 },
  ];

  const desiredFolds = Math.max(2, Math.min(6, opts.foldCount ?? 3));
  const embargo = Math.max(1, opts.embargoBars ?? Math.min(8, Math.floor(bars.length * 0.02)));
  const minWindow = Math.max(25, Math.floor(bars.length / (desiredFolds + 2)));
  let runningBalance = opts.initialBalance;
  let runningPeak = opts.initialBalance;
  let maxDd = 0;

  for (let f = 0; f < desiredFolds; f++) {
    const trainStart = f * minWindow;
    const trainEnd = trainStart + minWindow * 2;
    const testStart = trainEnd + embargo;
    const testEnd = f === desiredFolds - 1 ? bars.length : Math.min(bars.length, testStart + minWindow);
    if (trainEnd >= bars.length || testStart >= testEnd || testEnd - testStart < 15) break;

    const trainSlice = bars.slice(trainStart, trainEnd);
    const testSlice = bars.slice(testStart, testEnd);
    assertNonOverlappingIsOos(trainSlice, testSlice);

    const foldSim = simulateStrategyOnBars(testSlice, params, {
      ...opts,
      initialBalance: runningBalance,
    });
    runningBalance = foldSim.finalBalance;
    if (runningBalance > runningPeak) runningPeak = runningBalance;
    if (foldSim.maxDrawdown > maxDd) maxDd = foldSim.maxDrawdown;

    for (const t of foldSim.trades) {
      allTrades.push({ ...t, trade_no: allTrades.length + 1 });
    }
    allEquity.push(...foldSim.equityCurve.slice(1));
    allDd.push(...foldSim.drawdownCurve.slice(1));

    folds.push({
      foldIndex: f + 1,
      trainStartTs: trainSlice[0].ts,
      trainEndTs: trainSlice[trainSlice.length - 1].ts,
      testStartTs: testSlice[0].ts,
      testEndTs: testSlice[testSlice.length - 1].ts,
      trainBars: trainSlice.length,
      testBars: testSlice.length,
      embargoBars: embargo,
      netProfit: foldSim.netProfit,
      maxDrawdown: foldSim.maxDrawdown,
      totalTrades: foldSim.totalTrades,
      profitFactor: foldSim.profitFactor,
    });
  }

  const wins = allTrades.filter((t) => t.net_pnl > 0);
  const losses = allTrades.filter((t) => t.net_pnl <= 0);
  const netWinSum = wins.reduce((s, t) => s + t.net_pnl, 0);
  const netLossSum = Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0));
  const gWins = allTrades.filter((t) => t.gross_pnl > 0).reduce((s, t) => s + t.gross_pnl, 0);
  const gLosses = Math.abs(allTrades.filter((t) => t.gross_pnl <= 0).reduce((s, t) => s + t.gross_pnl, 0));
  const grossProfit = Number(allTrades.reduce((s, t) => s + t.gross_pnl, 0).toFixed(2));
  const netProfit = Number((runningBalance - opts.initialBalance).toFixed(2));
  const totalCosts = Number(allTrades.reduce((s, t) => s + t.costs, 0).toFixed(2));
  const totalSwapCost = Number(allTrades.reduce((s, t) => s + t.swap_cost, 0).toFixed(2));

  return {
    initialBalance: opts.initialBalance,
    finalBalance: runningBalance,
    grossProfit,
    netProfit,
    totalCosts,
    totalSwapCost,
    grossProfitFactor: gLosses > 0 ? Number((gWins / gLosses).toFixed(2)) : gWins > 0 ? 99 : 0,
    profitFactor: netLossSum > 0 ? Number((netWinSum / netLossSum).toFixed(2)) : netWinSum > 0 ? 99 : 0,
    winRate: allTrades.length > 0 ? Number(((wins.length / allTrades.length) * 100).toFixed(1)) : 0,
    maxDrawdown: maxDd,
    maxUnrealizedDrawdownPct: maxDd,
    intrabarModel: 'CONSERVATIVE_ADVERSE_EXTREME_FIRST',
    expectancy: allTrades.length > 0 ? Number((netProfit / allTrades.length).toFixed(2)) : 0,
    grossExpectancy: allTrades.length > 0 ? Number((grossProfit / allTrades.length).toFixed(2)) : 0,
    avgWin: wins.length > 0 ? Number((netWinSum / wins.length).toFixed(2)) : 0,
    avgLoss: losses.length > 0 ? Number((netLossSum / losses.length).toFixed(2)) : 0,
    totalTrades: allTrades.length,
    avgHoldingMinutes:
      allTrades.length > 0
        ? Number((allTrades.reduce((s, t) => s + (t.exit_ts - t.entry_ts) / 60000, 0) / allTrades.length).toFixed(1))
        : 0,
    trades: allTrades,
    equityCurve: allEquity,
    drawdownCurve: allDd,
    monthlyReturns: [],
    walkForwardFolds: folds,
  };
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export interface MonteCarloAnalysis {
  kind: 'MONTE_CARLO';
  available: boolean;
  reason?: string;
  seed: number;
  iterations: number;
  tradeSampleSize: number;
  netProfitP5: number;
  netProfitP50: number;
  netProfitP95: number;
  maxDrawdownP50Pct: number;
  maxDrawdownP95Pct: number;
  probabilityOfLossPct: number;
}

export interface ParameterSensitivityRow {
  label: string;
  fastMa: number;
  slowMa: number;
  atrMultSl: number;
  rrRatio: number;
  netProfit: number;
  profitFactor: number;
  maxDrawdown: number;
  totalTrades: number;
}

export interface ParameterSensitivityAnalysis {
  kind: 'PARAMETER_SENSITIVITY';
  available: boolean;
  profitableRatioPct: number;
  netProfitMin: number;
  netProfitMax: number;
  rows: ParameterSensitivityRow[];
}

export interface MarketRegimeBucket {
  regime: 'HIGH_VOLATILITY' | 'LOW_VOLATILITY';
  trades: number;
  winRate: number;
  netProfit: number;
  avgPnl: number;
  profitFactor: number;
}

export interface MarketRegimeAnalysis {
  kind: 'MARKET_REGIME';
  available: boolean;
  reason?: string;
  atrPeriod: number;
  atrMedian: number;
  buckets: MarketRegimeBucket[];
}

export type ExperimentalAnalysis =
  | MonteCarloAnalysis
  | ParameterSensitivityAnalysis
  | MarketRegimeAnalysis;

function computeMonteCarloAnalysis(
  trades: TradeSimRecord[],
  initialBalance: number,
  seed = 42,
  iterations = 500
): MonteCarloAnalysis {
  if (trades.length < 2) {
    return {
      kind: 'MONTE_CARLO',
      available: false,
      reason: 'INSUFFICIENT_TRADES',
      seed,
      iterations: 0,
      tradeSampleSize: trades.length,
      netProfitP5: 0,
      netProfitP50: 0,
      netProfitP95: 0,
      maxDrawdownP50Pct: 0,
      maxDrawdownP95Pct: 0,
      probabilityOfLossPct: 0,
    };
  }

  const rng = mulberry32(seed);
  const pnls = trades.map((t) => t.net_pnl);
  const n = pnls.length;
  const finalNetProfits: number[] = [];
  const maxDrawdownsPct: number[] = [];
  let lossRuns = 0;

  for (let iter = 0; iter < iterations; iter++) {
    let eq = initialBalance;
    let peak = initialBalance;
    let maxDd = 0;
    for (let k = 0; k < n; k++) {
      const idx = Math.floor(rng() * n);
      eq += pnls[idx];
      if (eq > peak) peak = eq;
      if (peak > 0) {
        const dd = ((peak - eq) / peak) * 100;
        if (dd > maxDd) maxDd = dd;
      }
    }
    const net = eq - initialBalance;
    if (net < 0) lossRuns++;
    finalNetProfits.push(net);
    maxDrawdownsPct.push(maxDd);
  }

  finalNetProfits.sort((a, b) => a - b);
  maxDrawdownsPct.sort((a, b) => a - b);

  return {
    kind: 'MONTE_CARLO',
    available: true,
    seed,
    iterations,
    tradeSampleSize: n,
    netProfitP5: round2(quantileSorted(finalNetProfits, 0.05)),
    netProfitP50: round2(quantileSorted(finalNetProfits, 0.5)),
    netProfitP95: round2(quantileSorted(finalNetProfits, 0.95)),
    maxDrawdownP50Pct: round2(quantileSorted(maxDrawdownsPct, 0.5)),
    maxDrawdownP95Pct: round2(quantileSorted(maxDrawdownsPct, 0.95)),
    probabilityOfLossPct: round2((lossRuns / iterations) * 100),
  };
}

function computeParameterSensitivityAnalysis(
  activeBars: CandleBar[],
  baseParams: StrategyParams,
  simOpts: Parameters<typeof simulateStrategyOnBars>[2]
): ParameterSensitivityAnalysis {
  const baseFast = Math.max(5, Math.round(baseParams.fastMa ?? 20));
  const baseSlow = Math.max(baseFast + 5, Math.round(baseParams.slowMa ?? 50));
  const baseAtr = Math.max(0.5, baseParams.atrMultSl ?? 1.5);
  const baseRr = Math.max(0.5, baseParams.rrRatio ?? 2.2);

  const variants: Array<{ label: string; fastMa: number; slowMa: number; atrMultSl: number; rrRatio: number }> = [
    { label: 'BASELINE', fastMa: baseFast, slowMa: baseSlow, atrMultSl: baseAtr, rrRatio: baseRr },
    { label: 'fastMa -20%', fastMa: Math.max(5, Math.round(baseFast * 0.8)), slowMa: baseSlow, atrMultSl: baseAtr, rrRatio: baseRr },
    { label: 'fastMa +20%', fastMa: Math.min(baseSlow - 5, Math.max(5, Math.round(baseFast * 1.2))), slowMa: baseSlow, atrMultSl: baseAtr, rrRatio: baseRr },
    { label: 'slowMa -20%', fastMa: baseFast, slowMa: Math.max(baseFast + 5, Math.round(baseSlow * 0.8)), atrMultSl: baseAtr, rrRatio: baseRr },
    { label: 'slowMa +20%', fastMa: baseFast, slowMa: Math.round(baseSlow * 1.2), atrMultSl: baseAtr, rrRatio: baseRr },
    { label: 'atrMultSl -20%', fastMa: baseFast, slowMa: baseSlow, atrMultSl: round2(Math.max(0.5, baseAtr * 0.8)), rrRatio: baseRr },
    { label: 'atrMultSl +20%', fastMa: baseFast, slowMa: baseSlow, atrMultSl: round2(baseAtr * 1.2), rrRatio: baseRr },
    { label: 'rrRatio -20%', fastMa: baseFast, slowMa: baseSlow, atrMultSl: baseAtr, rrRatio: round2(Math.max(0.5, baseRr * 0.8)) },
    { label: 'rrRatio +20%', fastMa: baseFast, slowMa: baseSlow, atrMultSl: baseAtr, rrRatio: round2(baseRr * 1.2) },
  ];

  const rows: ParameterSensitivityRow[] = variants.map((v) => {
    const out = simulateStrategyOnBars(
      activeBars,
      {
        ...baseParams,
        fastMa: v.fastMa,
        slowMa: v.slowMa,
        atrMultSl: v.atrMultSl,
        rrRatio: v.rrRatio,
      },
      simOpts
    );
    return {
      label: v.label,
      fastMa: v.fastMa,
      slowMa: v.slowMa,
      atrMultSl: v.atrMultSl,
      rrRatio: v.rrRatio,
      netProfit: round2(out.netProfit),
      profitFactor: round2(out.profitFactor),
      maxDrawdown: round2(out.maxDrawdown),
      totalTrades: out.totalTrades,
    };
  });

  const profitableCount = rows.filter((r) => r.netProfit > 0).length;
  const profits = rows.map((r) => r.netProfit);
  return {
    kind: 'PARAMETER_SENSITIVITY',
    available: rows.length > 0,
    profitableRatioPct: round2((profitableCount / Math.max(1, rows.length)) * 100),
    netProfitMin: round2(Math.min(...profits)),
    netProfitMax: round2(Math.max(...profits)),
    rows,
  };
}

function computeMarketRegimeAnalysis(
  activeBars: CandleBar[],
  trades: TradeSimRecord[],
  atrPeriod = 14
): MarketRegimeAnalysis {
  if (activeBars.length <= atrPeriod + 1) {
    return {
      kind: 'MARKET_REGIME',
      available: false,
      reason: 'INSUFFICIENT_BARS_FOR_ATR',
      atrPeriod,
      atrMedian: 0,
      buckets: [],
    };
  }

  const atrByTs = new Map<number, number>();
  const atrValues: number[] = [];
  for (let i = atrPeriod; i < activeBars.length; i++) {
    let sum = 0;
    for (let j = i - atrPeriod + 1; j <= i; j++) {
      const cur = activeBars[j];
      const prev = activeBars[j - 1].close;
      sum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev), Math.abs(cur.low - prev));
    }
    const atr = sum / atrPeriod;
    atrByTs.set(activeBars[i].ts, atr);
    atrValues.push(atr);
  }
  atrValues.sort((a, b) => a - b);
  const atrMedian = quantileSorted(atrValues, 0.5);

  const highVolTrades: TradeSimRecord[] = [];
  const lowVolTrades: TradeSimRecord[] = [];
  for (const tr of trades) {
    const atr = atrByTs.get(tr.entry_ts);
    if (atr === undefined) continue;
    if (atr >= atrMedian) highVolTrades.push(tr);
    else lowVolTrades.push(tr);
  }

  const summarize = (regime: 'HIGH_VOLATILITY' | 'LOW_VOLATILITY', list: TradeSimRecord[]): MarketRegimeBucket => {
    const wins = list.filter((t) => t.net_pnl > 0);
    const losses = list.filter((t) => t.net_pnl <= 0);
    const netProfit = list.reduce((s, t) => s + t.net_pnl, 0);
    const grossWin = wins.reduce((s, t) => s + t.net_pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0));
    return {
      regime,
      trades: list.length,
      winRate: list.length > 0 ? round2((wins.length / list.length) * 100) : 0,
      netProfit: round2(netProfit),
      avgPnl: list.length > 0 ? round2(netProfit / list.length) : 0,
      profitFactor: grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? 99.99 : 0,
    };
  };

  return {
    kind: 'MARKET_REGIME',
    available: highVolTrades.length > 0 || lowVolTrades.length > 0,
    reason: highVolTrades.length === 0 && lowVolTrades.length === 0 ? 'NO_TRADES_IN_REGIMES' : undefined,
    atrPeriod,
    atrMedian: round2(atrMedian),
    buckets: [summarize('HIGH_VOLATILITY', highVolTrades), summarize('LOW_VOLATILITY', lowVolTrades)],
  };
}

export function runQuantitativeBacktest(req: BacktestRequest, actorId: string, actorRole: string) {
  const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(req.strategyId) as
    | {
        id: string;
        name: string;
        current_version: string;
        params_json: string;
      }
    | undefined;

  if (!strategy) {
    throw new Error('الاستراتيجية المحددة غير موجودة.');
  }

  const scope: BacktestDataSourceScope = req.dataSourceScope ?? 'AUTO';
  let bars: CandleBar[] = [];
  let activeBars: CandleBar[] = [];
  let splitMetadata: Record<string, unknown> | null = null;

  if (scope === 'ARCHIVE_CSV_SPOT') {
    const archiveTf = normalizeExtendedArchiveTimeframe(req.timeframe);
    if (!archiveTf) {
      throw new Error(`الأرشيف التاريخي CSV يدعم M15 وM30 وH1 وH4 وD1 فقط (المطلوب: ${req.timeframe}).`);
    }
    const archive = loadExtendedCsvHistoricalArchive(archiveTf, { excludeClosedMarketFlatBars: true });
    const split = getExtendedCsvArchiveIsOosSplit(archiveTf);
    bars = archive.bars;

    if (req.testType === 'Out-of-Sample') {
      assertNonOverlappingIsOos(split.inSampleBars, split.outOfSampleBars);
      activeBars = split.outOfSampleBars;
    } else if (req.testType === 'In-Sample') {
      assertNonOverlappingIsOos(split.inSampleBars, split.outOfSampleBars);
      activeBars = split.inSampleBars;
    } else if (req.testType === 'Walk-Forward') {
      activeBars = split.outOfSampleBars;
    } else {
      activeBars = bars;
    }

    splitMetadata = {
      dataSourceScope: 'ARCHIVE_CSV_SPOT',
      archiveSha256: archive.sha256,
      closedMarketFlatExcludedCount: archive.closedMarketFlatExcludedCount,
      validFlatBarsRetainedCount: archive.validFlatBarsRetainedCount,
      inSampleRange: split.inSampleRange,
      embargoCount: split.embargoCount,
      oosRange: split.oosRange,
      oosLockedFromTraining: true,
    };
  } else {
    const allBars = db
      .prepare(
        `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
         FROM market_data
         WHERE symbol = 'XAUUSD' AND timeframe = ?
         ORDER BY ts ASC`
      )
      .all(req.timeframe) as CandleBar[];

    const preferDemoOnly =
      scope === 'DEMO' ||
      (Boolean(req.allowDemoData) &&
        req.accountType.toUpperCase() === 'DEMO' &&
        allBars.some((b) => isDemoOrTestSource(b)));

    const selected = selectSingleSourceSeries(allBars, {
      allowDemoData: scope === 'DEMO' ? true : Boolean(req.allowDemoData),
      preferDemoOnly,
    });
    bars = selected.bars;

    if (bars.length < 40) {
      throw new Error(
        req.allowDemoData
          ? `لا توجد شموع متجانسة كافية (${bars.length}/40) لإطار ${req.timeframe}. يرجى استخدام الأرشيف التاريخي CSV أو تحميل مجموعة DEMO صراحةً.`
          : `لا توجد بيانات تاريخية حقيقية متجانسة كافية (${bars.length}/40) لإطار ${req.timeframe}. يمكنك تحديد ARCHIVE_CSV_SPOT أو مزامنة مصدر سوقي واحد متسق.`
      );
    }

    const embargo = bars.length >= 100 ? Math.min(8, Math.max(2, Math.floor(bars.length * 0.03))) : 0;
    const rawSplit = Math.floor(bars.length * 0.6);

    if (req.testType === 'Out-of-Sample') {
      const isBars = bars.slice(0, Math.max(10, rawSplit - Math.floor(embargo / 2)));
      const oosBars = bars.slice(rawSplit + Math.ceil(embargo / 2));
      if (isBars.length > 0 && oosBars.length > 0) {
        assertNonOverlappingIsOos(isBars, oosBars);
      }
      activeBars = oosBars;
      splitMetadata = {
        dataSourceScope: scope,
        sourceFamily: selected.sourceFamily,
        embargoCount: embargo,
        oosLockedFromTraining: true,
      };
    } else if (req.testType === 'In-Sample' && embargo > 0 && rawSplit - Math.floor(embargo / 2) >= 40) {
      activeBars = bars.slice(0, rawSplit - Math.floor(embargo / 2));
    } else if (req.testType === 'Walk-Forward') {
      activeBars = bars.slice(Math.floor(bars.length * 0.35));
    } else {
      activeBars = bars;
    }
  }

  assertHomogeneousBars(activeBars, {
    allowDemoData: scope === 'DEMO' || Boolean(req.allowDemoData),
    context: 'runQuantitativeBacktest',
  });

  // Cost stress scaling by test type
  let effectiveSpread = Math.max(0, req.spreadPips);
  let effectiveSlippage = Math.max(0, req.slippagePips);
  if (req.testType === 'Spread Stress') {
    effectiveSpread = effectiveSpread * 2.5;
  } else if (req.testType === 'Slippage Stress') {
    effectiveSlippage = effectiveSlippage * 3.0 + 0.5;
  }

  const params = JSON.parse(strategy.params_json) as StrategyParams;
  const simOpts = {
    initialBalance: req.initialBalance,
    spreadPips: effectiveSpread,
    commissionPerLot: req.commissionPerLot,
    slippagePips: effectiveSlippage,
    swapPerNight: req.swapPerNight ?? 0,
    riskPerTradePct: req.riskPerTradePct ?? 0.5,
  };

  const sim =
    req.testType === 'Walk-Forward'
      ? runRollingWalkForwardOnBars(bars, params, simOpts)
      : simulateStrategyOnBars(activeBars, params, simOpts);

  const {
    grossProfit,
    netProfit,
    profitFactor,
    winRate,
    maxDrawdown: maxDrawdownPct,
    expectancy,
    avgWin,
    avgLoss,
    trades,
    totalCosts: transactionCosts,
    avgHoldingMinutes,
    equityCurve,
    drawdownCurve,
    monthlyReturns,
  } = sim;

  let experimentalAnalysis: ExperimentalAnalysis | null = null;
  if (req.testType === 'Monte Carlo') {
    experimentalAnalysis = computeMonteCarloAnalysis(trades, req.initialBalance, 42, 500);
  } else if (req.testType === 'Parameter Sensitivity') {
    experimentalAnalysis = computeParameterSensitivityAnalysis(activeBars, params, simOpts);
  } else if (req.testType === 'Market Regime Testing') {
    experimentalAnalysis = computeMarketRegimeAnalysis(activeBars, trades, 14);
  }

  const simulationProvenance =
    req.testType === 'Paper Trading' || req.testType === 'Demo Trading'
      ? 'HISTORICAL_SIMULATION_PROXY'
      : req.testType === 'Walk-Forward'
        ? 'WALK_FORWARD_ROLLING'
        : experimentalAnalysis
          ? 'EXPERIMENTAL_ANALYSIS'
          : 'HISTORICAL_BACKTEST';

  const isDemo = activeBars.some((b) => isDemoOrTestSource(b)) ? 1 : 0;
  const dataSource = activeBars[activeBars.length - 1].data_source;
  const backtestId = `BT-${Date.now()}`;
  const now = new Date().toISOString();

  const charts = {
    equityCurve,
    drawdownCurve,
    monthlyReturns,
    grossProfit,
    grossProfitFactor: sim.grossProfitFactor,
    winLossDistribution: { wins: trades.filter((t) => t.net_pnl > 0).length, losses: trades.filter((t) => t.net_pnl <= 0).length },
    tradeDistribution: trades.map((t) => ({ no: t.trade_no, pnl: t.net_pnl, grossPnl: t.gross_pnl, direction: t.direction })),
    splitMetadata,
    simulationProvenance,
    walkForwardFolds: sim.walkForwardFolds ?? null,
    experimentalAnalysis,
  };

  db.prepare(
    `INSERT INTO backtests (
      id, strategy_id, strategy_version, test_type, symbol, timeframe,
      period_start, period_end, initial_balance, account_type, spread_pips,
      commission_per_lot, slippage_pips, data_source, is_demo, net_profit,
      profit_factor, win_rate, max_drawdown, expectancy, avg_win, avg_loss,
      total_trades, avg_holding_minutes, transaction_costs, charts_json,
      config_json, created_by, created_at
    ) VALUES (?, ?, ?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    backtestId,
    strategy.id,
    strategy.current_version,
    req.testType,
    req.timeframe,
    new Date(activeBars[0].ts).toISOString(),
    new Date(activeBars[activeBars.length - 1].ts).toISOString(),
    req.initialBalance,
    req.accountType,
    effectiveSpread,
    req.commissionPerLot,
    effectiveSlippage,
    dataSource,
    isDemo,
    netProfit,
    profitFactor,
    winRate,
    maxDrawdownPct,
    expectancy,
    avgWin,
    avgLoss,
    trades.length,
    avgHoldingMinutes,
    transactionCosts,
    JSON.stringify(charts),
    JSON.stringify(params),
    actorId,
    now
  );

  const insertTrade = db.prepare(
    `INSERT INTO backtest_trades (
      backtest_id, trade_no, direction, entry_ts, exit_ts, entry_price, exit_price,
      lot_size, gross_pnl, costs, net_pnl, balance_after
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const tx = db.transaction(() => {
    for (const tr of trades) {
      insertTrade.run(
        backtestId,
        tr.trade_no,
        tr.direction,
        tr.entry_ts,
        tr.exit_ts,
        tr.entry_price,
        tr.exit_price,
        tr.lot_size,
        tr.gross_pnl,
        tr.costs,
        tr.net_pnl,
        tr.balance_after
      );
    }
  });
  tx();

  // Update strategy test status honestly (never label historical bar replay as live forward paper trading)
  const statusTag = isDemo ? 'COMPLETED_DEMO' : 'COMPLETED_VERIFIED';
  if (req.testType === 'Out-of-Sample') {
    db.prepare(`UPDATE strategies SET oos_status = ?, updated_at = ? WHERE id = ?`).run(statusTag, now, strategy.id);
  } else if (req.testType === 'Demo Trading' || req.testType === 'Paper Trading') {
    const proxyTag = isDemo ? 'COMPLETED_DEMO_HISTORICAL' : 'HISTORICAL_SIM_PROXY';
    db.prepare(`UPDATE strategies SET demo_status = ?, updated_at = ? WHERE id = ?`).run(proxyTag, now, strategy.id);
  } else {
    db.prepare(`UPDATE strategies SET backtest_status = ?, updated_at = ? WHERE id = ?`).run(statusTag, now, strategy.id);
  }

  db.prepare(
    `UPDATE agents SET status = 'ACTIVE', task_count = task_count + 1, last_task = ?, last_updated = ? WHERE id IN ('MGR-002', 'EMP-007')`
  ).run(`${req.testType} · ${strategy.id}`, now);

  appendAuditLog(actorId, actorRole, 'RUN_BACKTEST', 'backtests', backtestId, {
    strategyId: strategy.id,
    testType: req.testType,
    totalTrades: trades.length,
    netProfit,
    isDemo: Boolean(isDemo),
  });

  return db.prepare(`SELECT * FROM backtests WHERE id = ?`).get(backtestId);
}
