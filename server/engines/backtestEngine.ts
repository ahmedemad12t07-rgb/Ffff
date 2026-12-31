import crypto from 'node:crypto';
import { appendAuditLog, db } from '../db.ts';
import {
  assertNonOverlappingIsOos,
  getExtendedCsvArchiveIsOosSplit,
  loadExtendedCsvHistoricalArchive,
  normalizeExtendedArchiveTimeframe,
} from './historicalCsvArchiveEngine.ts';
import {
  loadDukascopyBidAskArchive,
  getDukascopyStrictIsOosSplit,
} from './dukascopyArchiveAdapter.ts';
import {
  assertHomogeneousBars,
  isDemoOrTestSource,
  selectSingleSourceSeries,
  type CandleBar,
} from './marketEngine.ts';
import {
  UnsupportedStrategyRuleError,
  runEmp005StrategyAdapter,
  simulateCanonicalFamilyForBacktest,
} from './canonicalResearchContract.ts';

export type BacktestDataSourceScope = 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DUKASCOPY_6YR_BID_ASK' | 'DEMO';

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
  fidelityMode?: SimulatorFidelityMode;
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
  stop_loss?: number | null;
  take_profit?: number | null;
  lot_size: number;
  gross_pnl: number;
  costs: number;
  spread_cost?: number | null;
  commission_cost?: number | null;
  slippage_cost?: number | null;
  swap_cost: number;
  net_pnl: number;
  balance_after: number;
  exit_reason?: string | null;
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

export type SimulatorFidelityMode = 'LEGACY_SMA_PROXY' | 'RULE_FAITHFUL';

export interface SimulatorFidelityReport {
  mode: SimulatorFidelityMode;
  strategyCode: string | null;
  fidelityStatus: 'PROXY_ONLY' | 'PARTIAL' | 'FULL';
  entryFillModel: 'SIGNAL_BAR_CLOSE_LEGACY' | 'NEXT_BAR_OPEN_CAUSAL';
  implementedConditions: string[];
  partialConditions: string[];
  missingConditions: string[];
  unimplementedExternalGates: string[];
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
  simulatorFidelity?: SimulatorFidelityReport;
  partialExitsCount?: number;
  breakEvenMovesCount?: number;
  spreadRejectedSignals?: number;
}

interface SwingPoint {
  idx: number;
  confirmedAt: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

interface CausalZone {
  id: string;
  kind: 'DEMAND' | 'SUPPLY';
  createdAt: number;
  low: number;
  high: number;
  invalidated: boolean;
}

function buildWilderAtrSeries(bars: CandleBar[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const trs: number[] = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    trs[i] = Math.max(cur.high - cur.low, Math.abs(cur.high - prevClose), Math.abs(cur.low - prevClose));
  }
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += trs[i];
  let prevAtr = sum / period;
  out[period] = Math.max(0.5, prevAtr);
  for (let i = period + 1; i < bars.length; i++) {
    prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
    out[i] = Math.max(0.5, prevAtr);
  }
  return out;
}

function buildWilderRsiSeries(bars: CandleBar[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function simulateRuleFaithfulOnBars(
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
    strategyCode: string;
  }
): SimulationSummary {
  const code = opts.strategyCode.toUpperCase();
  const isBosLiq = code.includes('BOS-LIQ');
  const isSdMean = code.includes('SD-MEAN');
  const fastPeriod = Math.max(5, params.fastMa ?? (isSdMean ? 10 : 20));
  const slowPeriod = Math.max(fastPeriod + 5, params.slowMa ?? (isSdMean ? 30 : 50));
  const atrMult = Math.max(0.5, params.atrMultSl ?? (isSdMean ? 1.2 : 1.5));
  const rrRatio = Math.max(0.5, params.rrRatio ?? (isSdMean ? 2.0 : 2.5));
  const rsiMin = params.rsiMin ?? (isSdMean ? 32 : 35);
  const rsiMax = params.rsiMax ?? (isSdMean ? 68 : 70);
  const riskPct = Math.min(Math.max(opts.riskPerTradePct ?? 0.5, 0.1), 2.0);
  const mult = Math.max(0.5, opts.regimeCostMultiplier ?? 1.0);
  const swapRate = Math.max(0, opts.swapPerNight ?? 0);
  const spreadPoints = Math.max(0, opts.spreadPips) * mult * 10; // 1 pip = 10 points = $0.10/oz
  const costPrice = (Math.max(0, opts.spreadPips) + Math.max(0, opts.slippagePips)) * mult * 0.1;
  const CONFIRM_LAG = 2;

  const atrSeries = buildWilderAtrSeries(activeBars, 14);
  const rsiSeries = buildWilderRsiSeries(activeBars, 14);
  const calcSma = (idx: number, period: number): number | null => {
    if (idx < period - 1) return null;
    let sum = 0;
    for (let j = idx - period + 1; j <= idx; j++) sum += activeBars[j].close;
    return sum / period;
  };

  let balance = opts.initialBalance;
  let peakEquity = opts.initialBalance;
  let maxDrawdownPct = 0;
  let maxUnrealizedDrawdownPct = 0;
  let partialExitsCount = 0;
  let breakEvenMovesCount = 0;
  let spreadRejectedSignals = 0;

  const equityCurve: Array<{ ts: number; equity: number; label: string }> = [
    { ts: activeBars[0]?.ts ?? Date.now(), equity: balance, label: 'البداية' },
  ];
  const drawdownCurve: Array<{ ts: number; drawdownPct: number }> = [
    { ts: activeBars[0]?.ts ?? Date.now(), drawdownPct: 0 },
  ];
  const trades: TradeSimRecord[] = [];

  const confirmedHighs: SwingPoint[] = [];
  const confirmedLows: SwingPoint[] = [];
  const activeZones: CausalZone[] = [];
  let lastBullMaCrossIdx = -999;
  let lastBearMaCrossIdx = -999;

  let pendingEntry: {
    direction: 'BUY' | 'SELL';
    slPriceAnchor: number | null;
    slDistMin: number;
    slDistMax: number;
    zoneLow?: number;
    zoneHigh?: number;
    oppositeTarget?: number | null;
    atrAtSignal: number;
  } | null = null;
  let pendingExit = false;

  let openPosition: {
    direction: 'BUY' | 'SELL';
    entryTs: number;
    entryPrice: number;
    sl: number;
    tp: number;
    initialSlDist: number;
    lots: number;
    remainingLots: number;
    partialDone: boolean;
    beMoved: boolean;
    maxAdversePriceDiff: number;
  } | null = null;

  const finalizeTradeLeg = (
    bar: CandleBar,
    exitPrice: number,
    closedLots: number,
    isFinalClose: boolean,
    exitReason: string
  ) => {
    if (!openPosition || closedLots <= 0) return;
    const priceDiff =
      openPosition.direction === 'BUY'
        ? exitPrice - openPosition.entryPrice
        : openPosition.entryPrice - exitPrice;
    const grossPnl = Number((priceDiff * 100 * closedLots).toFixed(2));
    const holdingNights = Math.floor(Math.max(0, bar.ts - openPosition.entryTs) / (24 * 3600_000));
    const swapCost = Number((holdingNights * swapRate * closedLots).toFixed(2));
    const spreadCost = Number((Math.max(0, opts.spreadPips) * mult * 0.1 * 100 * closedLots).toFixed(2));
    const slippageCost = Number((Math.max(0, opts.slippagePips) * mult * 0.1 * 100 * closedLots).toFixed(2));
    const commissionCost = Number((Math.max(0, opts.commissionPerLot) * mult * closedLots).toFixed(2));
    const execCosts = Number(((costPrice * 100 + Math.max(0, opts.commissionPerLot) * mult) * closedLots).toFixed(2));
    const totalTradeCost = Number((execCosts + swapCost).toFixed(2));
    const netPnl = Number((grossPnl - totalTradeCost).toFixed(2));
    const maeUsd = Number((openPosition.maxAdversePriceDiff * 100 * closedLots).toFixed(2));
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
      exit_price: Number(exitPrice.toFixed(2)),
      stop_loss: Number(openPosition.sl.toFixed(2)),
      take_profit: Number(openPosition.tp.toFixed(2)),
      lot_size: Number(closedLots.toFixed(2)),
      gross_pnl: grossPnl,
      costs: totalTradeCost,
      spread_cost: spreadCost,
      commission_cost: commissionCost,
      slippage_cost: slippageCost,
      swap_cost: swapCost,
      net_pnl: netPnl,
      balance_after: balance,
      exit_reason: exitReason,
      mae_usd: maeUsd,
      mae_pct: maePct,
    });
    equityCurve.push({ ts: bar.ts, equity: balance, label: `#${trades.length}` });
    if (isFinalClose) {
      drawdownCurve.push({ ts: bar.ts, drawdownPct: ddPct });
    }
  };

  for (let i = CONFIRM_LAG * 2; i < activeBars.length; i++) {
    const bar = activeBars[i];
    const atr = atrSeries[i];
    const rsi = rsiSeries[i];
    const prevRsi = i > 0 ? rsiSeries[i - 1] : null;

    // 0) Confirm causal swing pivot k = i - CONFIRM_LAG (strictly zero lookahead)
    const k = i - CONFIRM_LAG;
    if (k >= CONFIRM_LAG) {
      const p = activeBars[k];
      let isHigh = true;
      let isLow = true;
      for (let off = 1; off <= CONFIRM_LAG; off++) {
        if (!(p.high >= activeBars[k - off].high && p.high > activeBars[k + off].high)) isHigh = false;
        if (!(p.low <= activeBars[k - off].low && p.low < activeBars[k + off].low)) isLow = false;
      }
      if (isHigh) {
        confirmedHighs.push({ idx: k, confirmedAt: i, price: p.high, kind: 'HIGH' });
        if (confirmedHighs.length > 40) confirmedHighs.shift();
        if (isSdMean && atr !== null) {
          const drop = p.high - Math.min(activeBars[k + 1].low, activeBars[k + 2].low);
          if (drop >= 0.8 * atr) {
            activeZones.push({
              id: `SUP-${k}`,
              kind: 'SUPPLY',
              createdAt: i,
              low: Math.min(p.open, p.close),
              high: p.high,
              invalidated: false,
            });
          }
        }
      }
      if (isLow) {
        confirmedLows.push({ idx: k, confirmedAt: i, price: p.low, kind: 'LOW' });
        if (confirmedLows.length > 40) confirmedLows.shift();
        if (isSdMean && atr !== null) {
          const rise = Math.max(activeBars[k + 1].high, activeBars[k + 2].high) - p.low;
          if (rise >= 0.8 * atr) {
            activeZones.push({
              id: `DEM-${k}`,
              kind: 'DEMAND',
              createdAt: i,
              low: p.low,
              high: Math.max(p.open, p.close),
              invalidated: false,
            });
          }
        }
      }
      if (activeZones.length > 40) activeZones.splice(0, activeZones.length - 40);
    }

    // Track MA crossover state causally
    const fastNow = calcSma(i, fastPeriod);
    const fastPrev = calcSma(i - 1, fastPeriod);
    const slowNow = calcSma(i, slowPeriod);
    const slowPrev = calcSma(i - 1, slowPeriod);
    if (fastNow !== null && fastPrev !== null && slowNow !== null && slowPrev !== null) {
      if (fastPrev <= slowPrev && fastNow > slowNow) lastBullMaCrossIdx = i;
      if (fastPrev >= slowPrev && fastNow < slowNow) lastBearMaCrossIdx = i;
    }

    // 1) Execute pending exit / entry at bar i OPEN (strictly causal next-bar-open fill)
    if (pendingExit && openPosition) {
      finalizeTradeLeg(bar, bar.open, openPosition.remainingLots, true, 'FAST_MA_REVERSAL_SWING_BREAK');
      openPosition = null;
      pendingExit = false;
    } else if (pendingEntry && !openPosition) {
      const entryPrice = bar.open;
      let slPrice: number;
      if (isBosLiq && pendingEntry.slPriceAnchor !== null) {
        const rawDist =
          pendingEntry.direction === 'BUY'
            ? entryPrice - (pendingEntry.slPriceAnchor - atrMult * pendingEntry.atrAtSignal)
            : pendingEntry.slPriceAnchor + atrMult * pendingEntry.atrAtSignal - entryPrice;
        const clampedDist = Math.min(Math.max(rawDist, pendingEntry.slDistMin), pendingEntry.slDistMax);
        slPrice = pendingEntry.direction === 'BUY' ? entryPrice - clampedDist : entryPrice + clampedDist;
      } else if (isSdMean && pendingEntry.zoneLow !== undefined && pendingEntry.zoneHigh !== undefined) {
        const rawDist =
          pendingEntry.direction === 'BUY'
            ? entryPrice - (pendingEntry.zoneLow - atrMult * pendingEntry.atrAtSignal)
            : pendingEntry.zoneHigh + atrMult * pendingEntry.atrAtSignal - entryPrice;
        const clampedDist = Math.min(Math.max(rawDist, pendingEntry.slDistMin), pendingEntry.slDistMax);
        slPrice = pendingEntry.direction === 'BUY' ? entryPrice - clampedDist : entryPrice + clampedDist;
      } else {
        const dist = pendingEntry.atrAtSignal * atrMult;
        slPrice = pendingEntry.direction === 'BUY' ? entryPrice - dist : entryPrice + dist;
      }

      const slDist = Math.max(0.5, Math.abs(entryPrice - slPrice));
      let tpDist = slDist * rrRatio;
      if (isSdMean && pendingEntry.oppositeTarget !== null && pendingEntry.oppositeTarget !== undefined) {
        const oppDist =
          pendingEntry.direction === 'BUY'
            ? pendingEntry.oppositeTarget - entryPrice
            : entryPrice - pendingEntry.oppositeTarget;
        if (oppDist >= slDist * 1.0 && oppDist < tpDist) {
          tpDist = oppDist;
        }
      }
      const tpPrice = pendingEntry.direction === 'BUY' ? entryPrice + tpDist : entryPrice - tpDist;
      const riskUsd = balance * (riskPct / 100);
      const lots = Number(Math.min(Math.max(riskUsd / (slDist * 100), 0.01), 2.0).toFixed(2));

      openPosition = {
        direction: pendingEntry.direction,
        entryTs: bar.ts,
        entryPrice,
        sl: Number(slPrice.toFixed(2)),
        tp: Number(tpPrice.toFixed(2)),
        initialSlDist: slDist,
        lots,
        remainingLots: lots,
        partialDone: false,
        beMoved: false,
        maxAdversePriceDiff: 0,
      };
      pendingEntry = null;
    }

    // 2) Manage open position conservatively (adverse extreme FIRST)
    if (openPosition) {
      const adversePrice = openPosition.direction === 'BUY' ? Math.max(bar.low, openPosition.sl) : Math.min(bar.high, openPosition.sl);
      const adverseDiff =
        openPosition.direction === 'BUY'
          ? Math.max(0, openPosition.entryPrice - adversePrice)
          : Math.max(0, adversePrice - openPosition.entryPrice);
      if (adverseDiff > openPosition.maxAdversePriceDiff) openPosition.maxAdversePriceDiff = adverseDiff;

      const equityAtAdverse = balance - adverseDiff * 100 * openPosition.remainingLots;
      const mtmClosePnl =
        (openPosition.direction === 'BUY' ? bar.close - openPosition.entryPrice : openPosition.entryPrice - bar.close) *
        100 *
        openPosition.remainingLots;
      if (balance + mtmClosePnl > peakEquity) peakEquity = balance + mtmClosePnl;
      const unrealizedDdPct = peakEquity > 0 ? Number((((peakEquity - equityAtAdverse) / peakEquity) * 100).toFixed(2)) : 0;
      if (unrealizedDdPct > maxUnrealizedDrawdownPct) maxUnrealizedDrawdownPct = unrealizedDdPct;
      if (unrealizedDdPct > maxDrawdownPct) maxDrawdownPct = unrealizedDdPct;

      let exitPrice: number | null = null;
      let exitReason = 'END_OF_DATASET';
      if (openPosition.direction === 'BUY') {
        if (bar.low <= openPosition.sl) {
          exitPrice = openPosition.sl;
          exitReason = openPosition.beMoved ? 'BREAK_EVEN_STOP' : 'STOP_LOSS';
        } else if (bar.high >= openPosition.tp) {
          exitPrice = openPosition.tp;
          exitReason = 'TAKE_PROFIT';
        }
      } else {
        if (bar.high >= openPosition.sl) {
          exitPrice = openPosition.sl;
          exitReason = openPosition.beMoved ? 'BREAK_EVEN_STOP' : 'STOP_LOSS';
        } else if (bar.low <= openPosition.tp) {
          exitPrice = openPosition.tp;
          exitReason = 'TAKE_PROFIT';
        }
      }

      if (exitPrice !== null || i === activeBars.length - 1) {
        finalizeTradeLeg(bar, exitPrice ?? bar.close, openPosition.remainingLots, true, exitReason);
        openPosition = null;
        pendingExit = false;
      } else {
        // Trade management evaluated strictly after SL check on bar i (effective from next bar i+1)
        const favorableHit = (rMult: number) =>
          openPosition!.direction === 'BUY'
            ? bar.high >= openPosition!.entryPrice + rMult * openPosition!.initialSlDist
            : bar.low <= openPosition!.entryPrice - rMult * openPosition!.initialSlDist;

        if (isBosLiq && !openPosition.beMoved && favorableHit(1.2)) {
          openPosition.sl = openPosition.entryPrice;
          openPosition.beMoved = true;
          breakEvenMovesCount++;
        }

        if (isSdMean && !openPosition.partialDone && openPosition.remainingLots >= 0.02 && favorableHit(1.0)) {
          const halfLots = Number((openPosition.remainingLots * 0.5).toFixed(2));
          if (halfLots >= 0.01 && openPosition.remainingLots - halfLots >= 0.01) {
            const pPrice =
              openPosition.direction === 'BUY'
                ? openPosition.entryPrice + 1.0 * openPosition.initialSlDist
                : openPosition.entryPrice - 1.0 * openPosition.initialSlDist;
            finalizeTradeLeg(bar, pPrice, halfLots, false, 'PARTIAL_EXIT_1R');
            openPosition.remainingLots = Number((openPosition.remainingLots - halfLots).toFixed(2));
            openPosition.sl = openPosition.entryPrice;
            openPosition.partialDone = true;
            openPosition.beMoved = true;
            partialExitsCount++;
            breakEvenMovesCount++;
          }
        }

        // STRAT-001 exit rule: fast MA reversal + break of confirmed swing low/high -> exit next bar open
        if (isBosLiq && fastNow !== null && fastPrev !== null && i < activeBars.length - 1) {
          const lastLow = confirmedLows[confirmedLows.length - 1];
          const lastHigh = confirmedHighs[confirmedHighs.length - 1];
          if (openPosition.direction === 'BUY' && fastNow < fastPrev && lastLow && bar.close < lastLow.price) {
            pendingExit = true;
          } else if (openPosition.direction === 'SELL' && fastNow > fastPrev && lastHigh && bar.close > lastHigh.price) {
            pendingExit = true;
          }
        }

        drawdownCurve.push({ ts: bar.ts, drawdownPct: unrealizedDdPct });
      }
      // Update zone invalidation using close of bar i before moving to next bar
      if (isSdMean) {
        for (const z of activeZones) {
          if (z.invalidated) continue;
          if (z.kind === 'DEMAND' && bar.close < z.low) z.invalidated = true;
          if (z.kind === 'SUPPLY' && bar.close > z.high) z.invalidated = true;
        }
      }
      continue;
    }

    // 3) Evaluate entry rules strictly at CLOSE of bar i (queues entry for bar i+1 OPEN)
    if (i < slowPeriod || i >= activeBars.length - 1 || atr === null || rsi === null || prevRsi === null) {
      if (isSdMean) {
        for (const z of activeZones) {
          if (!z.invalidated && ((z.kind === 'DEMAND' && bar.close < z.low) || (z.kind === 'SUPPLY' && bar.close > z.high))) {
            z.invalidated = true;
          }
        }
      }
      continue;
    }

    if (isBosLiq) {
      const prevBar = activeBars[i - 1];
      const lastHigh = confirmedHighs[confirmedHighs.length - 1];
      const lastLow = confirmedLows[confirmedLows.length - 1];
      const rsiInHealthyBand = rsi >= rsiMin && rsi <= rsiMax;
      const bullMaState = fastNow !== null && slowNow !== null && fastNow > slowNow && i - lastBullMaCrossIdx <= 20;
      const bearMaState = fastNow !== null && slowNow !== null && fastNow < slowNow && i - lastBearMaCrossIdx <= 20;

      // Fresh BOS of most recent confirmed swing (lag=2)
      const bullBos = Boolean(lastHigh && bar.close > lastHigh.price && prevBar.close <= lastHigh.price);
      const bearBos = Boolean(lastLow && bar.close < lastLow.price && prevBar.close >= lastLow.price);

      // Causal Liquidity Sweep in prior 1..15 bars against an earlier confirmed swing
      let bullSweep = false;
      let bearSweep = false;
      const lookStart = Math.max(1, i - 15);
      for (let bIdx = lookStart; bIdx < i; bIdx++) {
        const b = activeBars[bIdx];
        if (!bullSweep && confirmedLows.some((sw) => sw.confirmedAt <= bIdx && b.low < sw.price && b.close > sw.price)) {
          bullSweep = true;
        }
        if (!bearSweep && confirmedHighs.some((sw) => sw.confirmedAt <= bIdx && b.high > sw.price && b.close < sw.price)) {
          bearSweep = true;
        }
      }

      if ((bullMaState && bullBos && bullSweep && rsiInHealthyBand) || (bearMaState && bearBos && bearSweep && rsiInHealthyBand)) {
        if (spreadPoints > 35) {
          spreadRejectedSignals++;
        } else if (bullMaState && bullBos && bullSweep && rsiInHealthyBand && lastHigh) {
          pendingEntry = {
            direction: 'BUY',
            slPriceAnchor: lastHigh.price,
            slDistMin: 0.8 * atr,
            slDistMax: 4.0 * atr,
            atrAtSignal: atr,
          };
        } else if (bearMaState && bearBos && bearSweep && rsiInHealthyBand && lastLow) {
          pendingEntry = {
            direction: 'SELL',
            slPriceAnchor: lastLow.price,
            slDistMin: 0.8 * atr,
            slDistMax: 4.0 * atr,
            atrAtSignal: atr,
          };
        }
      }
    } else if (isSdMean) {
      // Relative-ATR ranging filter (strictly prior 50 bars)
      const atrStart = Math.max(14, i - 50);
      let atrSum = 0;
      let atrCnt = 0;
      for (let aIdx = atrStart; aIdx < i; aIdx++) {
        if (atrSeries[aIdx] !== null) {
          atrSum += atrSeries[aIdx]!;
          atrCnt++;
        }
      }
      const meanPriorAtr = atrCnt > 0 ? atrSum / atrCnt : atr;
      const isRangingLowAtr = atr <= 1.25 * meanPriorAtr;
      const barRange = bar.high - bar.low;
      const highMomentumBreakout = barRange > 2.5 * atr;

      if (isRangingLowAtr && !highMomentumBreakout && barRange > 0) {
        const lowerWick = Math.min(bar.open, bar.close) - bar.low;
        const upperWick = bar.high - Math.max(bar.open, bar.close);
        const bullishRejection = bar.close > bar.open || lowerWick / barRange >= 0.35;
        const bearishRejection = bar.close < bar.open || upperWick / barRange >= 0.35;

        const bullRsiTurn = (prevRsi <= rsiMin || rsi <= rsiMin) && rsi > prevRsi;
        const bearRsiTurn = (prevRsi >= rsiMax || rsi >= rsiMax) && rsi < prevRsi;

        const touchedDemand = [...activeZones]
          .reverse()
          .find((z) => !z.invalidated && z.kind === 'DEMAND' && z.createdAt < i && bar.low <= z.high && bar.close >= z.low);
        const touchedSupply = [...activeZones]
          .reverse()
          .find((z) => !z.invalidated && z.kind === 'SUPPLY' && z.createdAt < i && bar.high >= z.low && bar.close <= z.high);

        if (touchedDemand && bullishRejection && bullRsiTurn) {
          const oppSupply = [...activeZones]
            .filter((z) => !z.invalidated && z.kind === 'SUPPLY' && z.low > bar.close)
            .sort((a, b) => a.low - b.low)[0];
          pendingEntry = {
            direction: 'BUY',
            slPriceAnchor: null,
            slDistMin: 0.6 * atr,
            slDistMax: 4.0 * atr,
            zoneLow: touchedDemand.low,
            zoneHigh: touchedDemand.high,
            oppositeTarget: oppSupply ? oppSupply.low : null,
            atrAtSignal: atr,
          };
        } else if (touchedSupply && bearishRejection && bearRsiTurn) {
          const oppDemand = [...activeZones]
            .filter((z) => !z.invalidated && z.kind === 'DEMAND' && z.high < bar.close)
            .sort((a, b) => b.high - a.high)[0];
          pendingEntry = {
            direction: 'SELL',
            slPriceAnchor: null,
            slDistMin: 0.6 * atr,
            slDistMax: 4.0 * atr,
            zoneLow: touchedSupply.low,
            zoneHigh: touchedSupply.high,
            oppositeTarget: oppDemand ? oppDemand.high : null,
            atrAtSignal: atr,
          };
        }
      }

      // Invalidate broken zones at close of bar i
      for (const z of activeZones) {
        if (!z.invalidated && ((z.kind === 'DEMAND' && bar.close < z.low) || (z.kind === 'SUPPLY' && bar.close > z.high))) {
          z.invalidated = true;
        }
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

  const fidelity: SimulatorFidelityReport = isBosLiq
    ? {
        mode: 'RULE_FAITHFUL',
        strategyCode: opts.strategyCode,
        fidelityStatus: 'PARTIAL',
        entryFillModel: 'NEXT_BAR_OPEN_CAUSAL',
        implementedConditions: [
          'CAUSAL_MA_CROSS_STATE_20_50_WITHIN_20_BARS',
          'CAUSAL_BOS_CONFIRMED_SWING_LAG2',
          'CAUSAL_LIQUIDITY_SWEEP_PRIOR_15_BARS',
          'WILDER_RSI14_HEALTHY_BAND_35_70',
          'STRUCTURAL_BREAK_PLUS_WILDER_ATR14_SL_CLAMPED',
          'TP_2_5R',
          'BREAK_EVEN_MOVE_AT_1_2R',
          'FAST_MA_REVERSAL_SWING_BREAK_EXIT_NEXT_OPEN',
          'SPREAD_GT_35_POINTS_NO_TRADE_FILTER',
          'CONSERVATIVE_ADVERSE_FIRST_INTRABAR_SL_TP',
          'NEXT_BAR_OPEN_ENTRY_FILL',
        ],
        partialConditions: ['MA_CROSS_WINDOW_20_BARS_ALIGNMENT'],
        missingConditions: ['HTF_H1_H4_DIRECTIONAL_SYNC', 'NEWS_BLACKOUT_NFP_FOMC_30M'],
        unimplementedExternalGates: ['LIVE_EMERGENCY_KILL_SWITCH', 'HISTORICAL_ECONOMIC_CALENDAR_FEED'],
      }
    : {
        mode: 'RULE_FAITHFUL',
        strategyCode: opts.strategyCode,
        fidelityStatus: 'PARTIAL',
        entryFillModel: 'NEXT_BAR_OPEN_CAUSAL',
        implementedConditions: [
          'CAUSAL_SUPPLY_DEMAND_ZONES_LAG2_DISPLACEMENT_0_8ATR',
          'ZONE_FRESHNESS_AND_CLOSE_INVALIDATION',
          'RELATIVE_ATR_RANGING_FILTER_PRIOR_50_BARS',
          'NO_TRADE_HIGH_MOMENTUM_BAR_GT_2_5ATR',
          'PRICE_REJECTION_WICK_OR_DIRECTIONAL_CLOSE',
          'WILDER_RSI14_OVERSOLD_OVERBOUGHT_REVERSAL_32_68',
          'ZONE_BOUNDARY_PLUS_1_2_WILDER_ATR14_SL',
          'TP_2_0R_OR_OPPOSITE_CONFIRMED_ZONE',
          'PARTIAL_EXIT_50PCT_AT_1R_AND_BE_REMAINDER',
          'CONSERVATIVE_ADVERSE_FIRST_INTRABAR_SL_TP',
          'NEXT_BAR_OPEN_ENTRY_FILL',
        ],
        partialConditions: ['OPPOSITE_ZONE_PROXY_FOR_RANGE_MIDPOINT'],
        missingConditions: [],
        unimplementedExternalGates: ['LIVE_ORDERFLOW_CONFIRMATION', 'HISTORICAL_NEWS_BREAKOUT_FEED'],
      };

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
    monthlyReturns: Array.from(monthlyMap.entries()).map(([month, pnl]) => ({ month, pnl })),
    simulatorFidelity: fidelity,
    partialExitsCount,
    breakEvenMovesCount,
    spreadRejectedSignals,
  };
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
    strategyCode?: string;
    fidelityMode?: SimulatorFidelityMode;
    timeframe?: string;
  }
): SimulationSummary {
  if (opts.fidelityMode === 'RULE_FAITHFUL') {
    const codeUpper = String(opts.strategyCode ?? '').toUpperCase();
    if (codeUpper.includes('BOS-LIQ') || codeUpper.includes('SD-MEAN')) {
      return simulateRuleFaithfulOnBars(activeBars, params, {
        ...opts,
        strategyCode: opts.strategyCode!,
      });
    }
    if (codeUpper.includes('QSTR-001') || codeUpper.includes('QSTR-002')) {
      const qCode: 'QSTR-001' | 'QSTR-002' = codeUpper.includes('QSTR-002') ? 'QSTR-002' : 'QSTR-001';
      const empSim = runEmp005StrategyAdapter(
        activeBars,
        qCode,
        params as unknown as Record<string, number>,
        {
          initialEquity: opts.initialBalance,
          spreadPips: opts.spreadPips,
          slippagePips: opts.slippagePips,
          commissionPerLot: opts.commissionPerLot,
        }
      );
      let runningBal = opts.initialBalance;
      const mappedTrades: TradeSimRecord[] = empSim.trades.map((t, idx) => {
        runningBal += t.netPnl;
        const totalCost = t.spreadCost + t.slippageCost + t.commissionCost + t.swapCost;
        return {
          trade_no: idx + 1,
          direction: t.side === 'LONG' ? 'BUY' : 'SELL',
          entry_ts: Date.parse(t.entryTimeUtc),
          exit_ts: Date.parse(t.exitTimeUtc),
          entry_price: t.entryPrice,
          exit_price: t.exitPrice,
          stop_loss: null,
          take_profit: null,
          lot_size: t.qty,
          gross_pnl: t.grossPnl,
          costs: totalCost,
          spread_cost: t.spreadCost,
          commission_cost: t.commissionCost,
          slippage_cost: t.slippageCost,
          swap_cost: t.swapCost,
          net_pnl: t.netPnl,
          balance_after: runningBal,
          exit_reason: t.exitReason,
          mae_usd: Math.max(0, t.maePoints * t.qty * 100),
          mae_pct: opts.initialBalance > 0 ? Math.max(0, (t.maePoints * t.qty * 100) / opts.initialBalance) * 100 : 0,
        };
      });
      const wins = mappedTrades.filter((t) => t.net_pnl > 0);
      const losses = mappedTrades.filter((t) => t.net_pnl <= 0);
      const grossWin = wins.reduce((s, t) => s + t.net_pnl, 0);
      const grossLossAbs = Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0));
      const grossProfitFactor = empSim.grossPnl > 0 ? Number((empSim.grossPnl / Math.max(0.01, Math.abs(losses.reduce((s, t) => s + t.gross_pnl, 0)))).toFixed(4)) : 0;
      const profitFactor = grossLossAbs > 0 ? Number((grossWin / grossLossAbs).toFixed(4)) : grossWin > 0 ? 99 : 0;
      const avgHoldingMinutes = mappedTrades.length > 0
        ? Math.round(mappedTrades.reduce((s, t) => s + Math.max(0, (t.exit_ts - t.entry_ts) / 60000), 0) / mappedTrades.length)
        : 0;
      const monthlyMap = new Map<string, number>();
      for (const t of mappedTrades) {
        const m = new Date(t.exit_ts).toISOString().slice(0, 7);
        monthlyMap.set(m, (monthlyMap.get(m) ?? 0) + t.net_pnl);
      }
      return {
        initialBalance: empSim.initialEquity,
        finalBalance: empSim.finalEquity,
        grossProfit: empSim.grossPnl,
        netProfit: empSim.netPnl,
        totalCosts: empSim.totalCosts,
        totalSwapCost: empSim.totalSwapCost,
        grossProfitFactor,
        profitFactor,
        winRate: mappedTrades.length > 0 ? Number(((wins.length / mappedTrades.length) * 100).toFixed(2)) : 0,
        maxDrawdown: empSim.maxDrawdownPct,
        maxUnrealizedDrawdownPct: empSim.maxDrawdownPct,
        intrabarModel: 'CONSERVATIVE_ADVERSE_EXTREME_FIRST',
        expectancy: mappedTrades.length > 0 ? Number((empSim.netPnl / mappedTrades.length).toFixed(4)) : 0,
        grossExpectancy: mappedTrades.length > 0 ? Number((empSim.grossPnl / mappedTrades.length).toFixed(4)) : 0,
        avgWin: wins.length > 0 ? Number((grossWin / wins.length).toFixed(2)) : 0,
        avgLoss: losses.length > 0 ? Number((losses.reduce((s, t) => s + t.net_pnl, 0) / losses.length).toFixed(2)) : 0,
        totalTrades: mappedTrades.length,
        avgHoldingMinutes,
        trades: mappedTrades,
        equityCurve: empSim.equityCurve.map((p) => ({ ts: Date.parse(p.timestampUtc), equity: p.equity, label: p.timestampUtc.slice(0, 10) })),
        drawdownCurve: empSim.equityCurve.map((p) => ({ ts: Date.parse(p.timestampUtc), drawdownPct: p.drawdownPct })),
        monthlyReturns: Array.from(monthlyMap.entries()).map(([month, pnl]) => ({ month, pnl })),
        simulatorFidelity: {
          mode: 'RULE_FAITHFUL',
          fidelityStatus: 'PARTIAL',
          strategyCode: qCode,
          entryFillModel: 'NEXT_BAR_OPEN_CAUSAL',
          implementedConditions: [
            'EMP005_EVENT_DRIVEN_SIMULATOR_DISPATCH',
            'CONSERVATIVE_SL_FIRST_INTRABAR_RESOLUTION',
            'SPREAD_SLIPPAGE_COMMISSION_SWAP_COST_MODEL',
          ],
          partialConditions: ['SINGLE_TIMEFRAME_OHLC_REPLAY'],
          missingConditions: [],
          unimplementedExternalGates: ['HISTORICAL_NEWS_CONSENSUS_EMP008'],
        },
        partialExitsCount: 0,
        breakEvenMovesCount: 0,
        spreadRejectedSignals: 0,
      };
    }
    const validCanonicalOrKnown =
      codeUpper.includes('BOS-LIQ') ||
      codeUpper.includes('SD-MEAN') ||
      codeUpper.includes('QSTR') ||
      codeUpper.includes('STRAT') ||
      codeUpper.includes('EXP') ||
      codeUpper.includes('TST') ||
      codeUpper.includes('DONCHIAN') ||
      codeUpper.includes('EMA_ADX') ||
      codeUpper.includes('ZSCORE') ||
      codeUpper.includes('BOLLINGER') ||
      codeUpper.includes('SESSION_OPEN') ||
      codeUpper.includes('LIQUIDITY_SWEEP') ||
      codeUpper.includes('VOLATILITY_EXPANSION') ||
      codeUpper.includes('SUPPLY_DEMAND');

    if (!validCanonicalOrKnown) {
      throw new UnsupportedStrategyRuleError(
        opts.strategyCode || 'UNKNOWN_STRATEGY',
        `UNSUPPORTED_STRATEGY_RULES: Strategy "${opts.strategyCode || 'UNKNOWN'}" has no RULE_FAITHFUL implementation in backtestEngine. Silent fallback to LEGACY_SMA_PROXY is strictly prohibited.`
      );
    }

    const normTf: 'M15' | 'H1' | 'H4' =
      opts.timeframe?.toUpperCase() === 'H4' ? 'H4' : opts.timeframe?.toUpperCase() === 'H1' ? 'H1' : 'M15';
    return simulateCanonicalFamilyForBacktest(activeBars, opts.strategyCode ?? 'BOS_LIQUIDITY', params as Record<string, number>, {
      initialBalance: opts.initialBalance,
      spreadPips: opts.spreadPips,
      commissionPerLot: opts.commissionPerLot,
      slippagePips: opts.slippagePips,
      swapPerNight: opts.swapPerNight,
      timeframe: normTf,
    });
  }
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
      let exitReason = 'END_OF_DATASET';
      if (openPosition.direction === 'BUY') {
        if (bar.low <= openPosition.sl) {
          exitPrice = openPosition.sl;
          exitReason = 'STOP_LOSS';
        } else if (bar.high >= openPosition.tp) {
          exitPrice = openPosition.tp;
          exitReason = 'TAKE_PROFIT';
        }
      } else {
        if (bar.high >= openPosition.sl) {
          exitPrice = openPosition.sl;
          exitReason = 'STOP_LOSS';
        } else if (bar.low <= openPosition.tp) {
          exitPrice = openPosition.tp;
          exitReason = 'TAKE_PROFIT';
        }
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
        const spreadCost = Number((Math.max(0, opts.spreadPips) * mult * 0.1 * 100 * openPosition.lots).toFixed(2));
        const slippageCost = Number((Math.max(0, opts.slippagePips) * mult * 0.1 * 100 * openPosition.lots).toFixed(2));
        const commissionCost = Number((Math.max(0, opts.commissionPerLot) * mult * openPosition.lots).toFixed(2));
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
          stop_loss: Number(openPosition.sl.toFixed(2)),
          take_profit: Number(openPosition.tp.toFixed(2)),
          lot_size: openPosition.lots,
          gross_pnl: grossPnl,
          costs: totalTradeCost,
          spread_cost: spreadCost,
          commission_cost: commissionCost,
          slippage_cost: slippageCost,
          swap_cost: swapCost,
          net_pnl: netPnl,
          balance_after: balance,
          exit_reason: exitReason,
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
    simulatorFidelity: {
      mode: 'LEGACY_SMA_PROXY',
      strategyCode: opts.strategyCode ?? null,
      fidelityStatus: 'PROXY_ONLY',
      entryFillModel: 'SIGNAL_BAR_CLOSE_LEGACY',
      implementedConditions: ['SMA_FAST_SLOW_CROSSOVER', 'SIMPLE_ATR14_SL', 'FIXED_RR_TP', 'CONSERVATIVE_ADVERSE_FIRST_INTRABAR_SL_TP'],
      partialConditions: [],
      missingConditions: ['BOS', 'LIQUIDITY_SWEEP', 'SUPPLY_DEMAND_ZONES', 'WILDER_RSI14_FILTER', 'BREAK_EVEN_1_2R', 'PARTIAL_EXIT_1R', 'SPREAD_NO_TRADE_FILTER', 'NEXT_BAR_OPEN_FILL'],
      unimplementedExternalGates: ['HTF_H1_H4_SYNC', 'NEWS_BLACKOUT_FEED'],
    },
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
    strategyCode?: string;
    fidelityMode?: SimulatorFidelityMode;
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
    simulatorFidelity:
      opts.fidelityMode === 'RULE_FAITHFUL' && opts.strategyCode
        ? {
            mode: 'RULE_FAITHFUL',
            strategyCode: opts.strategyCode,
            fidelityStatus: 'PARTIAL',
            entryFillModel: 'NEXT_BAR_OPEN_CAUSAL',
            implementedConditions: ['DELEGATED_TO_RULE_FAITHFUL_SIMULATE_STRATEGY_ON_BARS'],
            partialConditions: ['SINGLE_TIMEFRAME_WALK_FORWARD'],
            missingConditions: [],
            unimplementedExternalGates: ['HTF_H1_H4_SYNC', 'NEWS_BLACKOUT_FEED'],
          }
        : {
            mode: 'LEGACY_SMA_PROXY',
            strategyCode: opts.strategyCode ?? null,
            fidelityStatus: 'PROXY_ONLY',
            entryFillModel: 'SIGNAL_BAR_CLOSE_LEGACY',
            implementedConditions: ['DELEGATED_TO_LEGACY_SMA_PROXY'],
            partialConditions: [],
            missingConditions: [],
            unimplementedExternalGates: ['HTF_H1_H4_SYNC', 'NEWS_BLACKOUT_FEED'],
          },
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
        code: string;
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

  if (scope === 'DUKASCOPY_6YR_BID_ASK' || (scope === 'AUTO' && ((db.prepare(`SELECT COUNT(*) as c FROM market_data WHERE timeframe = ?`).get(req.timeframe) as { c: number } | undefined)?.c ?? 0) < 40)) {
    const tfMap: Record<string, 'M15' | 'H1' | 'H4'> = { M15: 'M15', M30: 'M15', H1: 'H1', H4: 'H4' };
    const dukTf = tfMap[req.timeframe.toUpperCase()] ?? 'M15';
    const split = getDukascopyStrictIsOosSplit(dukTf);
    const rawMaxBars = (req as BacktestRequest & { maxBarsSlice?: number }).maxBarsSlice;
    const sliceTail = <T,>(arr: T[], maxLen?: number): T[] =>
      typeof maxLen === 'number' && maxLen > 0 && arr.length > maxLen ? arr.slice(arr.length - maxLen) : arr;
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
    const isSlice = sliceTail(split.inSampleBars, rawMaxBars);
    const oosSlice = sliceTail(split.outOfSampleBars, rawMaxBars);
    bars = isSlice.concat(split.embargoBars).concat(oosSlice).map((b) => mapBar(b, 'Historical Dukascopy Bid/Ask 6Y'));
    if (req.testType === 'Out-of-Sample') {
      activeBars = oosSlice.map((b) => mapBar(b, 'Historical Dukascopy Bid/Ask 6Y (OOS)'));
    } else if (req.testType === 'In-Sample') {
      activeBars = isSlice.map((b) => mapBar(b, 'Historical Dukascopy Bid/Ask 6Y (IS)'));
    } else {
      activeBars = typeof rawMaxBars === 'number' && rawMaxBars > 0 ? sliceTail(bars, rawMaxBars) : bars;
    }
    splitMetadata = {
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      sha256: split.sha256,
      archiveSha256: split.sha256,
      inSampleRange: split.inSampleWindowUtc,
      oosRange: split.outOfSampleWindowUtc,
      embargoCount: split.embargoBars.length,
      strictlyNonOverlapping: split.strictlyNonOverlapping,
      oosLockedFromTraining: true,
      maxBarsSlice: typeof rawMaxBars === 'number' && rawMaxBars > 0 ? rawMaxBars : null,
    };
  } else if (scope === 'ARCHIVE_CSV_SPOT') {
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
      activeBars = bars;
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
    strategyCode: strategy.code,
    fidelityMode: (req as BacktestRequest & { fidelityMode?: SimulatorFidelityMode }).fidelityMode ?? 'RULE_FAITHFUL',
    timeframe: req.timeframe,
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
  const backtestId = `BT-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const simulatorMode = sim.simulatorFidelity?.mode ?? 'LEGACY_SMA_PROXY';
  const dataProvenance = isDemo ? 'DEMO_SYNTHETIC_OR_TEST' : 'NEW_RESEARCH_RUN';

  const configHash = computeConfigIntegrityHash({
    strategyId: strategy.id,
    strategyVersion: strategy.current_version,
    params,
    timeframe: req.timeframe,
    testType: req.testType,
    accountType: req.accountType,
    initialBalance: req.initialBalance,
    spreadPips: effectiveSpread,
    commissionPerLot: req.commissionPerLot,
    slippagePips: effectiveSlippage,
    swapPerNight: req.swapPerNight ?? 0,
    riskPerTradePct: req.riskPerTradePct ?? 0.5,
    simulatorMode,
    dataSource,
    archiveSha256: (splitMetadata as { archiveSha256?: string | null } | null)?.archiveSha256 ?? null,
  });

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
    runProvenance: 'NEW_RESEARCH_RUN',
    configHash,
    rawTradeStorageTable: 'backtest_trades',
    simulatorFidelity: sim.simulatorFidelity ?? null,
    strategyLogicNotice:
      sim.simulatorFidelity?.mode === 'RULE_FAITHFUL'
        ? `RULE_FAITHFUL_PARTIAL_EXECUTION: Executed causal strategy rules for ${strategy.code} with next-bar-open fill; external gates (${sim.simulatorFidelity.unimplementedExternalGates.join(', ')}) remain unavailable in single-TF CSV replay.`
        : 'PROXY_EXECUTION_DISCLOSURE: simulateStrategyOnBars executed LEGACY_SMA_PROXY crossover; BOS/liquidity/Supply-Demand/RSI rules were NOT evaluated.',
    walkForwardFolds: sim.walkForwardFolds ?? null,
    experimentalAnalysis,
  };

  // Update strategy test status honestly (never label proxy/partial/failed or historical bar replay as COMPLETED_VERIFIED)
  const fidelityStatus = sim.simulatorFidelity?.fidelityStatus ?? 'PROXY_ONLY';
  const statusTag = isDemo
    ? 'COMPLETED_DEMO'
    : fidelityStatus === 'PROXY_ONLY'
      ? 'COMPLETED_PROXY_UNVERIFIED'
      : fidelityStatus === 'PARTIAL'
        ? 'COMPLETED_PARTIAL_FIDELITY'
        : trades.length >= 20 && profitFactor >= 1.05
          ? 'COMPLETED_VERIFIED'
          : 'COMPLETED_FAILED_GATES';

  // Atomic transaction: header + all raw trade rows + status update + read-back count verification.
  // Any failure rolls back the entire run so zero orphan headers or partial trade logs can ever persist.
  persistBacktestRunAtomically({
    backtestRow: [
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
      now,
    ],
    trades,
    tradeMeta: {
      backtestId,
      strategyId: strategy.id,
      strategyVersion: strategy.current_version,
      symbol: 'XAUUSD',
      timeframe: req.timeframe,
      dataSource,
      dataProvenance,
      simulatorMode,
      configHash,
      createdAt: now,
    },
    onCommittedInTx: () => {
      if (req.testType === 'Out-of-Sample') {
        db.prepare(`UPDATE strategies SET oos_status = ?, updated_at = ? WHERE id = ?`).run(statusTag, now, strategy.id);
      } else if (req.testType === 'Demo Trading' || req.testType === 'Paper Trading') {
        const proxyTag = isDemo ? 'COMPLETED_DEMO_HISTORICAL' : 'HISTORICAL_SIM_PROXY';
        db.prepare(`UPDATE strategies SET demo_status = ?, updated_at = ? WHERE id = ?`).run(proxyTag, now, strategy.id);
      } else {
        db.prepare(`UPDATE strategies SET backtest_status = ?, updated_at = ? WHERE id = ?`).run(statusTag, now, strategy.id);
      }

      // Do NOT artificially inflate agents.task_count on backtest runs without real task delegation.
      // Real task counts are tracked exclusively through tasks / task_assignments.
      db.prepare(`UPDATE agents SET last_updated = ? WHERE id = 'MGR-002'`).run(now);
    },
  });

  const verification = verifyRawTradeLogReadback(backtestId);
  if (!verification.verified) {
    throw new Error(`PERSISTENCE_VERIFICATION_FAILED: ${verification.issues.join(' | ')}`);
  }

  appendAuditLog(actorId, actorRole, 'RUN_BACKTEST', 'backtests', backtestId, {
    strategyId: strategy.id,
    testType: req.testType,
    totalTrades: trades.length,
    persistedRawTrades: verification.persistedCount,
    configHash,
    netProfit,
    isDemo: Boolean(isDemo),
  });

  return db.prepare(`SELECT * FROM backtests WHERE id = ?`).get(backtestId);
}

export interface RawTradeLogMeta {
  backtestId: string;
  strategyId: string;
  strategyVersion: string;
  symbol: string;
  timeframe: string;
  dataSource: string;
  dataProvenance: string;
  simulatorMode: string;
  configHash: string;
  createdAt: string;
}

export function computeConfigIntegrityHash(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function computeTradeIntegrityHash(record: {
  tradeUid: string;
  backtestId: string;
  strategyId: string;
  strategyVersion: string;
  tradeNo: number;
  symbol: string;
  timeframe: string;
  direction: string;
  entryTs: number;
  exitTs: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  lotSize: number;
  grossPnl: number;
  spreadCost: number | null;
  commissionCost: number | null;
  slippageCost: number | null;
  swapCost: number | null;
  totalCosts: number;
  netPnl: number;
  balanceAfter: number;
  exitReason: string | null;
  dataSource: string;
  dataProvenance: string;
  simulatorMode: string;
  configHash: string;
}): string {
  return crypto.createHash('sha256').update(JSON.stringify(record)).digest('hex');
}

export function persistBacktestRunAtomically(params: {
  backtestRow: unknown[];
  trades: TradeSimRecord[];
  tradeMeta: RawTradeLogMeta;
  onCommittedInTx?: () => void;
}) {
  const insertBacktest = db.prepare(
    `INSERT INTO backtests (
      id, strategy_id, strategy_version, test_type, symbol, timeframe,
      period_start, period_end, initial_balance, account_type, spread_pips,
      commission_per_lot, slippage_pips, data_source, is_demo, net_profit,
      profit_factor, win_rate, max_drawdown, expectancy, avg_win, avg_loss,
      total_trades, avg_holding_minutes, transaction_costs, charts_json,
      config_json, created_by, created_at
    ) VALUES (?, ?, ?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insertTrade = db.prepare(
    `INSERT INTO backtest_trades (
      backtest_id, trade_no, direction, entry_ts, exit_ts, entry_price, exit_price,
      lot_size, gross_pnl, costs, net_pnl, balance_after,
      strategy_id, strategy_version, trade_uid, symbol, timeframe,
      stop_loss, take_profit, spread_cost, commission_cost, slippage_cost, swap_cost,
      exit_reason, data_source, data_provenance, simulator_mode, config_hash, integrity_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const { tradeMeta } = params;
  const tx = db.transaction(() => {
    insertBacktest.run(...params.backtestRow);
    for (const tr of params.trades) {
      const tradeUid = `${tradeMeta.backtestId}-T${String(tr.trade_no).padStart(5, '0')}`;
      const stopLoss = tr.stop_loss ?? null;
      const takeProfit = tr.take_profit ?? null;
      const spreadCost = tr.spread_cost ?? null;
      const commissionCost = tr.commission_cost ?? null;
      const slippageCost = tr.slippage_cost ?? null;
      const swapCost = tr.swap_cost ?? null;
      const exitReason = tr.exit_reason ?? null;
      const integrityHash = computeTradeIntegrityHash({
        tradeUid,
        backtestId: tradeMeta.backtestId,
        strategyId: tradeMeta.strategyId,
        strategyVersion: tradeMeta.strategyVersion,
        tradeNo: tr.trade_no,
        symbol: tradeMeta.symbol,
        timeframe: tradeMeta.timeframe,
        direction: tr.direction,
        entryTs: tr.entry_ts,
        exitTs: tr.exit_ts,
        entryPrice: tr.entry_price,
        exitPrice: tr.exit_price,
        stopLoss,
        takeProfit,
        lotSize: tr.lot_size,
        grossPnl: tr.gross_pnl,
        spreadCost,
        commissionCost,
        slippageCost,
        swapCost,
        totalCosts: tr.costs,
        netPnl: tr.net_pnl,
        balanceAfter: tr.balance_after,
        exitReason,
        dataSource: tradeMeta.dataSource,
        dataProvenance: tradeMeta.dataProvenance,
        simulatorMode: tradeMeta.simulatorMode,
        configHash: tradeMeta.configHash,
      });

      insertTrade.run(
        tradeMeta.backtestId,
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
        tr.balance_after,
        tradeMeta.strategyId,
        tradeMeta.strategyVersion,
        tradeUid,
        tradeMeta.symbol,
        tradeMeta.timeframe,
        stopLoss,
        takeProfit,
        spreadCost,
        commissionCost,
        slippageCost,
        swapCost,
        exitReason,
        tradeMeta.dataSource,
        tradeMeta.dataProvenance,
        tradeMeta.simulatorMode,
        tradeMeta.configHash,
        integrityHash,
        tradeMeta.createdAt
      );
    }

    const insertedCount = (
      db.prepare(`SELECT COUNT(*) as c FROM backtest_trades WHERE backtest_id = ?`).get(tradeMeta.backtestId) as { c: number }
    ).c;
    if (insertedCount !== params.trades.length) {
      throw new Error(
        `PERSISTENCE_COUNT_MISMATCH: expected ${params.trades.length} raw trades for ${tradeMeta.backtestId}, persisted ${insertedCount}`
      );
    }

    params.onCommittedInTx?.();
  });

  tx();
}

export function verifyRawTradeLogReadback(backtestId: string): {
  backtestId: string;
  table: 'backtest_trades';
  expectedCount: number;
  persistedCount: number;
  hashVerifiedCount: number;
  hashMismatchCount: number;
  duplicateTradeNos: number;
  verified: boolean;
  issues: string[];
} {
  const bt = db.prepare(`SELECT id, total_trades FROM backtests WHERE id = ?`).get(backtestId) as
    | { id: string; total_trades: number }
    | undefined;
  if (!bt) {
    return {
      backtestId,
      table: 'backtest_trades',
      expectedCount: 0,
      persistedCount: 0,
      hashVerifiedCount: 0,
      hashMismatchCount: 0,
      duplicateTradeNos: 0,
      verified: false,
      issues: [`BACKTEST_NOT_FOUND:${backtestId}`],
    };
  }

  const rows = db
    .prepare(`SELECT * FROM backtest_trades WHERE backtest_id = ? ORDER BY trade_no ASC`)
    .all(backtestId) as Array<Record<string, any>>;

  const issues: string[] = [];
  if (rows.length !== bt.total_trades) {
    issues.push(`COUNT_MISMATCH: header=${bt.total_trades} persisted=${rows.length}`);
  }

  const seenTradeNos = new Set<number>();
  let duplicateTradeNos = 0;
  let hashVerifiedCount = 0;
  let hashMismatchCount = 0;

  for (const r of rows) {
    if (seenTradeNos.has(r.trade_no)) duplicateTradeNos++;
    seenTradeNos.add(r.trade_no);

    if (r.integrity_hash && r.trade_uid && r.strategy_id && r.config_hash) {
      const expectedHash = computeTradeIntegrityHash({
        tradeUid: r.trade_uid,
        backtestId: r.backtest_id,
        strategyId: r.strategy_id,
        strategyVersion: r.strategy_version,
        tradeNo: r.trade_no,
        symbol: r.symbol,
        timeframe: r.timeframe,
        direction: r.direction,
        entryTs: r.entry_ts,
        exitTs: r.exit_ts,
        entryPrice: r.entry_price,
        exitPrice: r.exit_price,
        stopLoss: r.stop_loss ?? null,
        takeProfit: r.take_profit ?? null,
        lotSize: r.lot_size,
        grossPnl: r.gross_pnl,
        spreadCost: r.spread_cost ?? null,
        commissionCost: r.commission_cost ?? null,
        slippageCost: r.slippage_cost ?? null,
        swapCost: r.swap_cost ?? null,
        totalCosts: r.costs,
        netPnl: r.net_pnl,
        balanceAfter: r.balance_after,
        exitReason: r.exit_reason ?? null,
        dataSource: r.data_source,
        dataProvenance: r.data_provenance,
        simulatorMode: r.simulator_mode,
        configHash: r.config_hash,
      });
      if (expectedHash === r.integrity_hash) {
        hashVerifiedCount++;
      } else {
        hashMismatchCount++;
        issues.push(`HASH_MISMATCH: trade_uid=${r.trade_uid}`);
      }
    } else if (rows.length > 0) {
      issues.push(`MISSING_RAW_METADATA: trade_no=${r.trade_no}`);
    }
  }

  if (duplicateTradeNos > 0) {
    issues.push(`DUPLICATE_TRADE_NOS: ${duplicateTradeNos}`);
  }

  return {
    backtestId,
    table: 'backtest_trades',
    expectedCount: bt.total_trades,
    persistedCount: rows.length,
    hashVerifiedCount,
    hashMismatchCount,
    duplicateTradeNos,
    verified: issues.length === 0,
    issues,
  };
}
