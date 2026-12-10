/**
 * EMP-015 – Seeded Reproducible Monte Carlo Engine
 * Default: 10,000 paths with deterministic Mulberry32 PRNG,
 * explicit timeout & resource guard, uncertainty quantiles (P05..P99),
 * and explicit non-guarantee disclaimer.
 */
import { MONTE_CARLO_DEFAULTS } from '../config/constants.ts';
import type { MonteCarloResult } from '../types/index.ts';
import { createSeededRng, round2 } from '../utils/mathAndStats.ts';

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, q));
  const pos = (sorted.length - 1) * clamped;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const w = pos - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
}

export function runSeededMonteCarlo(params: {
  tradeNetPnlsUsc: number[];
  initialCapitalUsc: number;
  paths?: number;
  horizonTrades?: number;
  seed?: number;
  timeoutMs?: number;
}): MonteCarloResult {
  const requestedPaths = Math.min(
    MONTE_CARLO_DEFAULTS.maxPaths,
    Math.max(MONTE_CARLO_DEFAULTS.minPaths, params.paths ?? MONTE_CARLO_DEFAULTS.defaultPaths)
  );
  const seed = params.seed ?? MONTE_CARLO_DEFAULTS.defaultSeed;
  const timeoutLimitMs = Math.min(10_000, Math.max(100, params.timeoutMs ?? MONTE_CARLO_DEFAULTS.maxDurationMs));
  const disclaimer =
    'الاحتمالات الإحصائية وفواصل عدم اليقين (P50 / P95 / P99) مشتقة من إعادة معاينة الصفقات المتاحة ولا تمثل ضماناً أو وعداً بالأداء المستقبلي.';

  if (params.tradeNetPnlsUsc.length === 0) {
    return {
      status: 'NO_TRADE',
      seed,
      requestedPaths,
      completedPaths: 0,
      horizonTrades: 0,
      initialCapitalUsc: round2(params.initialCapitalUsc),
      elapsedMs: 0,
      timeoutLimitMs,
      resourceGuardTriggered: false,
      disclaimer,
      terminalBalanceQuantilesUsc: { min: 0, p05: 0, p25: 0, p50: 0, p75: 0, p95: 0, p99: 0, max: 0, mean: 0 },
      netProfitQuantilesUsc: { p05: 0, p50: 0, p95: 0, p99: 0 },
      maxDrawdownPctQuantiles: { p50: 0, p95: 0, p99: 0, worst: 0 },
      maxDrawdownUscQuantiles: { p50: 0, p95: 0, p99: 0, worst: 0 },
      probabilityOfProfitPct: 0,
      probabilityOf20PctDrawdownPct: 0,
      histogramBuckets: [],
    };
  }

  const horizonTrades = Math.min(
    MONTE_CARLO_DEFAULTS.maxHorizonTrades,
    Math.max(5, params.horizonTrades ?? params.tradeNetPnlsUsc.length)
  );
  const nTrades = params.tradeNetPnlsUsc.length;
  const rng = createSeededRng(seed);
  const startTime = Date.now();

  const terminalBalances: number[] = [];
  const netProfits: number[] = [];
  const maxDdsPct: number[] = [];
  const maxDdsUsc: number[] = [];
  let profitPaths = 0;
  let dd20Paths = 0;
  let resourceGuardTriggered = false;

  for (let p = 0; p < requestedPaths; p++) {
    // Check timeout every 250 iterations to keep overhead near zero while protecting event loop
    if (p > 0 && p % 250 === 0 && Date.now() - startTime >= timeoutLimitMs) {
      resourceGuardTriggered = true;
      break;
    }

    let equity = params.initialCapitalUsc;
    let peak = equity;
    let maxDdUsc = 0;
    let maxDdPct = 0;

    for (let step = 0; step < horizonTrades; step++) {
      const idx = Math.floor(rng() * nTrades);
      equity += params.tradeNetPnlsUsc[idx];
      if (equity > peak) peak = equity;
      const ddUsc = peak - equity;
      if (ddUsc > maxDdUsc) maxDdUsc = ddUsc;
      if (peak > 0) {
        const ddPct = (ddUsc / peak) * 100;
        if (ddPct > maxDdPct) maxDdPct = ddPct;
      }
    }

    terminalBalances.push(equity);
    netProfits.push(equity - params.initialCapitalUsc);
    maxDdsUsc.push(maxDdUsc);
    maxDdsPct.push(maxDdPct);
    if (equity > params.initialCapitalUsc) profitPaths++;
    if (maxDdPct >= 20) dd20Paths++;
  }

  const elapsedMs = Date.now() - startTime;
  const completedPaths = terminalBalances.length;

  const sortedBal = [...terminalBalances].sort((a, b) => a - b);
  const sortedNet = [...netProfits].sort((a, b) => a - b);
  const sortedDdPct = [...maxDdsPct].sort((a, b) => a - b);
  const sortedDdUsc = [...maxDdsUsc].sort((a, b) => a - b);

  const meanBal = completedPaths > 0 ? terminalBalances.reduce((a, b) => a + b, 0) / completedPaths : 0;

  // Build 10 histogram buckets for terminal balance distribution
  const minVal = sortedBal[0] ?? 0;
  const maxVal = sortedBal[sortedBal.length - 1] ?? 0;
  const span = Math.max(1, maxVal - minVal);
  const bucketCount = 10;
  const step = span / bucketCount;
  const counts = new Array<number>(bucketCount).fill(0);
  for (const val of sortedBal) {
    const idx = Math.min(bucketCount - 1, Math.floor((val - minVal) / step));
    counts[idx]++;
  }
  const histogramBuckets = counts.map((count, i) => {
    const bMin = round2(minVal + i * step);
    const bMax = round2(minVal + (i + 1) * step);
    return {
      rangeLabel: `${bMin}..${bMax}`,
      minUsc: bMin,
      maxUsc: bMax,
      count,
      pct: completedPaths > 0 ? round2((count / completedPaths) * 100) : 0,
    };
  });

  return {
    status: resourceGuardTriggered ? 'TIMEOUT_GUARD_PARTIAL' : 'COMPLETED',
    seed,
    requestedPaths,
    completedPaths,
    horizonTrades,
    initialCapitalUsc: round2(params.initialCapitalUsc),
    elapsedMs,
    timeoutLimitMs,
    resourceGuardTriggered,
    disclaimer,
    terminalBalanceQuantilesUsc: {
      min: round2(sortedBal[0] ?? 0),
      p05: round2(quantile(sortedBal, 0.05)),
      p25: round2(quantile(sortedBal, 0.25)),
      p50: round2(quantile(sortedBal, 0.5)),
      p75: round2(quantile(sortedBal, 0.75)),
      p95: round2(quantile(sortedBal, 0.95)),
      p99: round2(quantile(sortedBal, 0.99)),
      max: round2(sortedBal[sortedBal.length - 1] ?? 0),
      mean: round2(meanBal),
    },
    netProfitQuantilesUsc: {
      p05: round2(quantile(sortedNet, 0.05)),
      p50: round2(quantile(sortedNet, 0.5)),
      p95: round2(quantile(sortedNet, 0.95)),
      p99: round2(quantile(sortedNet, 0.99)),
    },
    maxDrawdownPctQuantiles: {
      p50: round2(quantile(sortedDdPct, 0.5)),
      p95: round2(quantile(sortedDdPct, 0.95)),
      p99: round2(quantile(sortedDdPct, 0.99)),
      worst: round2(sortedDdPct[sortedDdPct.length - 1] ?? 0),
    },
    maxDrawdownUscQuantiles: {
      p50: round2(quantile(sortedDdUsc, 0.5)),
      p95: round2(quantile(sortedDdUsc, 0.95)),
      p99: round2(quantile(sortedDdUsc, 0.99)),
      worst: round2(sortedDdUsc[sortedDdUsc.length - 1] ?? 0),
    },
    probabilityOfProfitPct: completedPaths > 0 ? round2((profitPaths / completedPaths) * 100) : 0,
    probabilityOf20PctDrawdownPct: completedPaths > 0 ? round2((dd20Paths / completedPaths) * 100) : 0,
    histogramBuckets,
  };
}
