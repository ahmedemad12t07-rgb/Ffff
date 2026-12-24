/**
 * EMP-015 – Deterministic Financial Math, Unified Cent-Account Metrics & Statistical Confidence
 * Enforces Decimal.js precision, strict zero-double-deduction cost accounting,
 * safe division guards, and exact peak-to-trough drawdown (both monetary USC & %).
 */
import crypto from 'node:crypto';
import Decimal from 'decimal.js';
import type { CentContractSpec } from '../config/constants.ts';
import type { SimulatedTradeRecord, UnifiedPerformanceMetrics } from '../types/index.ts';

Decimal.set({ precision: 24, rounding: Decimal.ROUND_HALF_UP });

export function round2(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function round4(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return new Decimal(v).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber();
}

export function sha256Hex(payload: unknown): string {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/**
 * Deterministic Seeded PRNG (Mulberry32) for 100% reproducible Monte Carlo & synthetic test bars.
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Validates that contract specification is complete and verified for XAUUSD Cent Account.
 */
export function validateCentContractSpec(spec?: CentContractSpec | null): {
  valid: boolean;
  reasons: string[];
} {
  if (!spec) {
    return { valid: false, reasons: ['MISSING_CONTRACT_SPEC: مواصفات عقد XAUUSD غير متوفرة.'] };
  }
  const reasons: string[] = [];
  if (spec.symbol !== 'XAUUSD') reasons.push('SYMBOL_NOT_XAUUSD');
  if (spec.accountType !== 'CENT_ACCOUNT') reasons.push('ACCOUNT_TYPE_NOT_CENT_ACCOUNT');
  if (spec.accountCurrency !== 'USC') reasons.push('CURRENCY_NOT_USC');
  if (!Number.isFinite(spec.contractSizeOz) || spec.contractSizeOz <= 0) reasons.push('INVALID_CONTRACT_SIZE');
  if (!Number.isFinite(spec.tickSize) || spec.tickSize <= 0) reasons.push('INVALID_TICK_SIZE');
  if (!Number.isFinite(spec.tickValueUsc) || spec.tickValueUsc <= 0) reasons.push('INVALID_TICK_VALUE_USC');
  if (!Number.isFinite(spec.pipSize) || spec.pipSize <= 0) reasons.push('INVALID_PIP_SIZE');
  if (!Number.isFinite(spec.minLot) || spec.minLot <= 0) reasons.push('INVALID_MIN_LOT');
  if (!spec.verified) reasons.push('CONTRACT_SPEC_UNVERIFIED: يجب تأكيد مواصفات العقد الموثقة قبل الحساب.');
  return { valid: reasons.length === 0, reasons };
}

/**
 * Computes exact trade monetary components in Cent Account currency (USC).
 * Spread, Commission, Slippage, and Swap are NEVER deducted twice.
 * - `grossPnlUsc`: pure price difference at midpoint/raw entry->exit before spread/commission/slippage/swap.
 * - `spreadCostUsc`: spreadPips * pipPrice * ticksPerPriceUnit * tickValueUsc * lotSize
 * - `slippageCostUsc`: slippagePips * pipPrice * ticksPerPriceUnit * tickValueUsc * lotSize
 * - `commissionCostUsc`: commissionPerLotUsc * lotSize
 * - `swapCostUsc`: holdingNights * swapPerNightUsc * lotSize
 * - `totalCostUsc` = spreadCostUsc + commissionCostUsc + slippageCostUsc + swapCostUsc
 * - `netPnlUsc` = grossPnlUsc - totalCostUsc
 */
export function computeTradeAccountingUsc(params: {
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number;
  lotSize: number;
  holdingNights: number;
  spreadPips: number;
  slippagePips: number;
  commissionPerLotUsc: number;
  swapPerNightUsc: number;
  spec: CentContractSpec;
}): {
  grossPnlUsc: number;
  spreadCostUsc: number;
  commissionCostUsc: number;
  slippageCostUsc: number;
  swapCostUsc: number;
  totalCostUsc: number;
  netPnlUsc: number;
} {
  const { spec, lotSize } = params;
  const priceDiff =
    params.direction === 'BUY'
      ? new Decimal(params.exitPrice).minus(params.entryPrice)
      : new Decimal(params.entryPrice).minus(params.exitPrice);

  const ticksMoved = priceDiff.div(spec.tickSize);
  const valuePerTick = new Decimal(spec.tickValueUsc).mul(lotSize);
  const grossPnlDec = ticksMoved.mul(valuePerTick);

  const ticksPerPip = new Decimal(spec.pipSize).div(spec.tickSize);
  const spreadDec = new Decimal(Math.max(0, params.spreadPips)).mul(ticksPerPip).mul(valuePerTick);
  const slippageDec = new Decimal(Math.max(0, params.slippagePips)).mul(ticksPerPip).mul(valuePerTick);
  const commissionDec = new Decimal(Math.max(0, params.commissionPerLotUsc)).mul(lotSize);
  const swapDec = new Decimal(Math.max(0, params.holdingNights)).mul(Math.max(0, params.swapPerNightUsc)).mul(lotSize);

  const totalCostDec = spreadDec.plus(slippageDec).plus(commissionDec).plus(swapDec);
  const netPnlDec = grossPnlDec.minus(totalCostDec);

  return {
    grossPnlUsc: grossPnlDec.toDecimalPlaces(2).toNumber(),
    spreadCostUsc: spreadDec.toDecimalPlaces(2).toNumber(),
    commissionCostUsc: commissionDec.toDecimalPlaces(2).toNumber(),
    slippageCostUsc: slippageDec.toDecimalPlaces(2).toNumber(),
    swapCostUsc: swapDec.toDecimalPlaces(2).toNumber(),
    totalCostUsc: totalCostDec.toDecimalPlaces(2).toNumber(),
    netPnlUsc: netPnlDec.toDecimalPlaces(2).toNumber(),
  };
}

/**
 * Computes all mandatory unified quantitative performance metrics from closed trades.
 * Returns status 'NO_TRADE' when trades.length === 0 (never fabricates metrics).
 */
export function computeUnifiedMetrics(params: {
  trades: SimulatedTradeRecord[];
  initialBalanceUsc: number;
  totalBarsDurationMs: number;
}): UnifiedPerformanceMetrics {
  const { trades, initialBalanceUsc, totalBarsDurationMs } = params;

  if (trades.length === 0) {
    return {
      status: 'NO_TRADE',
      statusReason: 'NO_TRADE: لم تتولد أي صفقات ضمن هذه النافذة أو الشروط.',
      accountCurrency: 'USC',
      initialBalanceUsc: round2(initialBalanceUsc),
      finalBalanceUsc: round2(initialBalanceUsc),
      netProfitUsc: 0,
      grossProfitUsc: 0,
      grossLossUsc: 0,
      grossTotalUsc: 0,
      profitFactor: null,
      profitFactorNote: 'NO_TRADES_EXECUTED',
      expectancyUsc: 0,
      riskRewardRatio: 0,
      winRatePct: 0,
      lossRatePct: 0,
      averageWinUsc: 0,
      averageLossUsc: 0,
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      exposurePct: 0,
      avgHoldingMinutes: 0,
      transactionCosts: {
        totalUsc: 0,
        spreadUsc: 0,
        commissionUsc: 0,
        slippageUsc: 0,
        swapUsc: 0,
        doubleDeductionCheckPassed: true,
      },
      maxDrawdownUsc: 0,
      maxDrawdownPct: 0,
      sharpeRatio: null,
      sortinoRatio: null,
      calmarRatio: null,
      confidence95: {
        meanTradePnlLowUsc: 0,
        meanTradePnlHighUsc: 0,
        winRateLowPct: 0,
        winRateHighPct: 0,
      },
    };
  }

  let netProfitDec = new Decimal(0);
  let grossTotalDec = new Decimal(0);
  let grossWinningSumDec = new Decimal(0);
  let grossLosingSumDec = new Decimal(0);

  let netWinningSumDec = new Decimal(0);
  let netLosingAbsSumDec = new Decimal(0);
  let winCount = 0;
  let lossCount = 0;

  let spreadSum = new Decimal(0);
  let commSum = new Decimal(0);
  let slipSum = new Decimal(0);
  let swapSum = new Decimal(0);
  let totalCostSum = new Decimal(0);
  let totalHoldingMs = 0;

  let equity = new Decimal(initialBalanceUsc);
  let peak = equity;
  let maxDdUsc = new Decimal(0);
  let maxDdPct = new Decimal(0);

  const netPnls: number[] = [];

  for (const t of trades) {
    const netDec = new Decimal(t.netPnlUsc);
    const grossDec = new Decimal(t.grossPnlUsc);

    netProfitDec = netProfitDec.plus(netDec);
    grossTotalDec = grossTotalDec.plus(grossDec);
    if (grossDec.gt(0)) grossWinningSumDec = grossWinningSumDec.plus(grossDec);
    else grossLosingSumDec = grossLosingSumDec.plus(grossDec);

    if (netDec.gt(0)) {
      winCount++;
      netWinningSumDec = netWinningSumDec.plus(netDec);
    } else {
      lossCount++;
      netLosingAbsSumDec = netLosingAbsSumDec.plus(netDec.abs());
    }

    spreadSum = spreadSum.plus(t.spreadCostUsc);
    commSum = commSum.plus(t.commissionCostUsc);
    slipSum = slipSum.plus(t.slippageCostUsc);
    swapSum = swapSum.plus(t.swapCostUsc);
    totalCostSum = totalCostSum.plus(t.totalCostUsc);
    totalHoldingMs += Math.max(0, t.exitTs - t.entryTs);

    equity = equity.plus(netDec);
    if (equity.gt(peak)) {
      peak = equity;
    }
    const ddUsc = peak.minus(equity);
    if (ddUsc.gt(maxDdUsc)) {
      maxDdUsc = ddUsc;
    }
    if (peak.gt(0)) {
      const ddPct = ddUsc.div(peak).mul(100);
      if (ddPct.gt(maxDdPct)) {
        maxDdPct = ddPct;
      }
    }

    netPnls.push(t.netPnlUsc);
  }

  const n = trades.length;
  const winRateRatio = winCount / n;
  const lossRateRatio = lossCount / n;
  const avgWinUsc = winCount > 0 ? netWinningSumDec.div(winCount).toDecimalPlaces(2).toNumber() : 0;
  const avgLossUsc = lossCount > 0 ? netLosingAbsSumDec.div(lossCount).toDecimalPlaces(2).toNumber() : 0;

  // Expectancy = (Win Rate * Average Win) - (Loss Rate * Average Loss)
  const expectancyUsc = round2(winRateRatio * avgWinUsc - lossRateRatio * avgLossUsc);

  // Profit Factor = Gross Win / |Gross Loss| (safe zero division guard)
  let profitFactor: number | null = null;
  let profitFactorNote: string | null = null;
  if (netLosingAbsSumDec.gt(0)) {
    profitFactor = netWinningSumDec.div(netLosingAbsSumDec).toDecimalPlaces(4).toNumber();
  } else if (netWinningSumDec.gt(0)) {
    profitFactor = null;
    profitFactorNote = 'NO_LOSING_TRADES_DIVISION_BY_ZERO_GUARDED';
  } else {
    profitFactor = 0;
    profitFactorNote = 'ZERO_PROFIT_AND_ZERO_LOSS';
  }

  const riskRewardRatio = avgLossUsc > 0 ? round4(avgWinUsc / avgLossUsc) : avgWinUsc > 0 ? 0 : 0;

  // Double-deduction verification: grossTotal - totalCost == netProfit (within rounding tolerance)
  const expectedNet = grossTotalDec.minus(totalCostSum);
  const doubleDeductionCheckPassed = expectedNet.minus(netProfitDec).abs().lte(n * 0.05 + 0.05);

  const exposurePct =
    totalBarsDurationMs > 0 ? Math.min(100, round2((totalHoldingMs / totalBarsDurationMs) * 100)) : 0;
  const avgHoldingMinutes = round2(totalHoldingMs / 60_000 / n);

  // Statistical ratios & 95% confidence intervals
  const meanPnl = netPnls.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? netPnls.reduce((acc, x) => acc + (x - meanPnl) ** 2, 0) / (n - 1) : 0;
  const stdDev = Math.sqrt(Math.max(0, variance));
  const downsideSq =
    n > 1
      ? netPnls.reduce((acc, x) => acc + (x < 0 ? x * x : 0), 0) / (n - 1)
      : 0;
  const downsideDev = Math.sqrt(Math.max(0, downsideSq));

  // Per-trade Sharpe & Sortino ratios (NOT inflated into t-statistics by multiplying by sqrt(n))
  const sharpeRatio = stdDev > 0 ? round4(meanPnl / stdDev) : null;
  const sortinoRatio = downsideDev > 0 ? round4(meanPnl / downsideDev) : null;
  const calmarRatio =
    maxDdUsc.gt(0) ? round4(netProfitDec.div(maxDdUsc).toNumber()) : null;

  const se = n > 1 ? stdDev / Math.sqrt(n) : 0;
  const z95 = 1.96;
  const meanLow = round2(meanPnl - z95 * se);
  const meanHigh = round2(meanPnl + z95 * se);

  // Wilson score interval 95% for Win Rate
  const p = winRateRatio;
  const z2 = z95 * z95;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const half = z95 * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  const wrLow = round2(Math.max(0, ((center - half) / denom) * 100));
  const wrHigh = round2(Math.min(100, ((center + half) / denom) * 100));

  return {
    status: 'OK',
    statusReason: null,
    accountCurrency: 'USC',
    initialBalanceUsc: round2(initialBalanceUsc),
    finalBalanceUsc: round2(initialBalanceUsc + netProfitDec.toNumber()),
    netProfitUsc: netProfitDec.toDecimalPlaces(2).toNumber(),
    grossProfitUsc: netWinningSumDec.toDecimalPlaces(2).toNumber(),
    grossLossUsc: netLosingAbsSumDec.negated().toDecimalPlaces(2).toNumber(),
    grossTotalUsc: grossTotalDec.toDecimalPlaces(2).toNumber(),
    profitFactor,
    profitFactorNote,
    expectancyUsc,
    riskRewardRatio,
    winRatePct: round2(winRateRatio * 100),
    lossRatePct: round2(lossRateRatio * 100),
    averageWinUsc: avgWinUsc,
    averageLossUsc: avgLossUsc,
    tradeCount: n,
    winCount,
    lossCount,
    exposurePct,
    avgHoldingMinutes,
    transactionCosts: {
      totalUsc: totalCostSum.toDecimalPlaces(2).toNumber(),
      spreadUsc: spreadSum.toDecimalPlaces(2).toNumber(),
      commissionUsc: commSum.toDecimalPlaces(2).toNumber(),
      slippageUsc: slipSum.toDecimalPlaces(2).toNumber(),
      swapUsc: swapSum.toDecimalPlaces(2).toNumber(),
      doubleDeductionCheckPassed,
    },
    maxDrawdownUsc: maxDdUsc.toDecimalPlaces(2).toNumber(),
    maxDrawdownPct: maxDdPct.toDecimalPlaces(2).toNumber(),
    sharpeRatio,
    sortinoRatio,
    calmarRatio,
    confidence95: {
      meanTradePnlLowUsc: meanLow,
      meanTradePnlHighUsc: meanHigh,
      winRateLowPct: wrLow,
      winRateHighPct: wrHigh,
    },
  };
}
