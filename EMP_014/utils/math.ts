/**
 * EMP-014 – Deterministic Quantitative Calculation & Hashing Utility
 */
import crypto from 'node:crypto';

export function sha256Hex(data: unknown): string {
  const s = typeof data === 'string' ? data : JSON.stringify(data, Object.keys(data as object).sort());
  return crypto.createHash('sha256').update(s).digest('hex');
}

export function computeProfitFactor(trades: Array<{ netPnl: number }>): number {
  let grossProfit = 0;
  let grossLoss = 0;
  for (const t of trades) {
    if (t.netPnl > 0) grossProfit += t.netPnl;
    else grossLoss += Math.abs(t.netPnl);
  }
  if (grossLoss === 0) return grossProfit > 0 ? 999.99 : 0;
  return Math.round((grossProfit / grossLoss) * 100) / 100;
}

export function computeMaxDrawdownPct(equityCurve: number[]): number {
  if (!equityCurve || equityCurve.length === 0) return 0;
  let peak = equityCurve[0];
  let maxDd = 0;
  for (const eq of equityCurve) {
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }
  return Math.round(maxDd * 100) / 100;
}

export function computeExpectancy(trades: Array<{ netPnl: number }>): number {
  if (!trades || trades.length === 0) return 0;
  let total = 0;
  for (const t of trades) total += t.netPnl;
  return Math.round((total / trades.length) * 100) / 100;
}

export function computeWinRatePct(trades: Array<{ netPnl: number }>): number {
  if (!trades || trades.length === 0) return 0;
  const wins = trades.filter((t) => t.netPnl > 0).length;
  return Math.round((wins / trades.length) * 10000) / 100;
}

export function computeSharpeRatio(returns: number[], riskFreeRate = 0.02): number {
  if (!returns || returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const excess = mean - riskFreeRate / 252;
  const variance = returns.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (returns.length - 1);
  const stdev = Math.sqrt(variance);
  if (stdev === 0) return 0;
  return Math.round((excess / stdev) * Math.sqrt(252) * 100) / 100;
}
