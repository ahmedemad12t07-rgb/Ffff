import type { Emp004Candle, Emp004Timeframe } from '../../types/contracts.ts';

export const ROUND6 = (v: number): number => Math.round(v * 1e6) / 1e6;

export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

export function getBarsPerDay(timeframe: Emp004Timeframe): number {
  if (timeframe === 'M15') return 96;
  if (timeframe === 'H1') return 24;
  return 6; // H4
}

export function getAnnualizationFactor(timeframe: Emp004Timeframe, tradingDaysPerYear = 252): number {
  return tradingDaysPerYear * getBarsPerDay(timeframe);
}

/** FML-SMA (1.0.0): Arithmetic mean of latest n valid observations */
export function computeSma(values: Array<number | null>, period: number): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  const out: Array<number | null> = new Array(values.length).fill(null);
  let sum = 0;
  let validCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      sum = 0;
      validCount = 0;
      continue;
    }
    sum += v;
    validCount += 1;
    if (validCount > n) {
      const old = values[i - n];
      if (old !== null && Number.isFinite(old)) {
        sum -= old;
        validCount -= 1;
      }
    }
    if (validCount === n) {
      out[i] = sum / n;
    }
  }
  return out;
}

/** FML-EMA (1.0.0): alpha = 2/(n+1), seeded with SMA of first n valid observations */
export function computeEma(values: Array<number | null>, period: number): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  const alpha = 2 / (n + 1);
  const out: Array<number | null> = new Array(values.length).fill(null);

  let consecValid = 0;
  let seedSum = 0;
  let emaPrev: number | null = null;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      consecValid = 0;
      seedSum = 0;
      emaPrev = null;
      continue;
    }
    if (emaPrev === null) {
      consecValid += 1;
      seedSum += v;
      if (consecValid === n) {
        emaPrev = seedSum / n;
        out[i] = emaPrev;
      }
    } else {
      emaPrev = alpha * v + (1 - alpha) * emaPrev;
      out[i] = emaPrev;
    }
  }
  return out;
}

/** FML-WMA (1.0.0): Linearly weighted chronological average */
export function computeWma(values: Array<number | null>, period: number): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  const denom = (n * (n + 1)) / 2;
  const out: Array<number | null> = new Array(values.length).fill(null);

  for (let i = n - 1; i < values.length; i++) {
    let weighted = 0;
    let ok = true;
    for (let k = 0; k < n; k++) {
      const val = values[i - n + 1 + k];
      if (val === null || !Number.isFinite(val)) {
        ok = false;
        break;
      }
      weighted += val * (k + 1);
    }
    if (ok) out[i] = weighted / denom;
  }
  return out;
}

/**
 * FML-HMA (1.0.0): WMA(2*WMA(P, floor(n/2)) - WMA(P, n), roundHalfUp(sqrt(n)))
 * floor(n/2) clamped to min 1; sqrt(n) rounded to nearest integer with halves rounded upward.
 */
export function computeHma(values: Array<number | null>, period: number): {
  values: Array<number | null>;
  halfPeriod: number;
  sqrtPeriod: number;
} {
  const n = Math.max(1, Math.floor(period));
  const halfPeriod = Math.max(1, Math.floor(n / 2));
  const sqrtPeriod = Math.max(1, roundHalfUp(Math.sqrt(n)));

  const wmaHalf = computeWma(values, halfPeriod);
  const wmaFull = computeWma(values, n);
  const diff: Array<number | null> = values.map((_, i) => {
    const a = wmaHalf[i];
    const b = wmaFull[i];
    if (a === null || b === null) return null;
    return 2 * a - b;
  });

  return {
    values: computeWma(diff, sqrtPeriod),
    halfPeriod,
    sqrtPeriod,
  };
}

/** Wilder recursive average: initial SMA over first n non-null observations, then (prev*(n-1)+val)/n */
export function computeWilderAverage(values: Array<number | null>, period: number): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  const out: Array<number | null> = new Array(values.length).fill(null);
  let consec = 0;
  let sum = 0;
  let prev: number | null = null;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      consec = 0;
      sum = 0;
      prev = null;
      continue;
    }
    if (prev === null) {
      consec += 1;
      sum += v;
      if (consec === n) {
        prev = sum / n;
        out[i] = prev;
      }
    } else {
      prev = (prev * (n - 1) + v) / n;
      out[i] = prev;
    }
  }
  return out;
}

/** Wilder recursive sum: initial SUM over first n non-null observations, then prev - prev/n + val */
export function computeWilderSum(values: Array<number | null>, period: number): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  const out: Array<number | null> = new Array(values.length).fill(null);
  let consec = 0;
  let sum = 0;
  let prev: number | null = null;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      consec = 0;
      sum = 0;
      prev = null;
      continue;
    }
    if (prev === null) {
      consec += 1;
      sum += v;
      if (consec === n) {
        prev = sum;
        out[i] = prev;
      }
    } else {
      prev = prev - prev / n + v;
      out[i] = prev;
    }
  }
  return out;
}

export interface RsiSeriesPoint {
  value: number | null;
  state: 'VALID' | 'UNDEFINED_FLAT' | 'WARMUP';
}

/**
 * FML-RSI (1.0.0):
 * Initial avg gain/loss = SMA over first n price changes (indices 1..n).
 * avgLoss===0 && avgGain>0 -> 100; avgGain===0 && avgLoss===0 -> UNDEFINED_FLAT (null).
 */
export function computeRsi(closes: number[], period = 14): RsiSeriesPoint[] {
  const n = Math.max(1, Math.floor(period));
  const out: RsiSeriesPoint[] = closes.map(() => ({ value: null, state: 'WARMUP' }));
  if (closes.length <= n) return out;

  const gains: Array<number | null> = [null];
  const losses: Array<number | null> = [null];
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }

  const avgGains = computeWilderAverage(gains, n);
  const avgLosses = computeWilderAverage(losses, n);

  for (let i = 0; i < closes.length; i++) {
    const g = avgGains[i];
    const l = avgLosses[i];
    if (g === null || l === null) {
      out[i] = { value: null, state: 'WARMUP' };
    } else if (g === 0 && l === 0) {
      out[i] = { value: null, state: 'UNDEFINED_FLAT' };
    } else if (l === 0) {
      out[i] = { value: 100, state: 'VALID' };
    } else {
      const rs = g / l;
      out[i] = { value: 100 - 100 / (1 + rs), state: 'VALID' };
    }
  }
  return out;
}

/** FML-MACD (1.0.0): EMA(fast) - EMA(slow), Signal = EMA(MACD, signalPeriod), Histogram = MACD - Signal */
export function computeMacd(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): Array<{ line: number | null; signal: number | null; histogram: number | null }> {
  const emaFast = computeEma(closes, fastPeriod);
  const emaSlow = computeEma(closes, slowPeriod);
  const macdLine = closes.map((_, i) =>
    emaFast[i] !== null && emaSlow[i] !== null ? (emaFast[i] as number) - (emaSlow[i] as number) : null
  );
  const signalLine = computeEma(macdLine, signalPeriod);
  return closes.map((_, i) => {
    const line = macdLine[i];
    const sig = signalLine[i];
    const hist = line !== null && sig !== null ? line - sig : null;
    return { line, signal: sig, histogram: hist };
  });
}

/** FML-STOCH (1.0.0): Rolling highest high / lowest low; zero range returns RANGE_ZERO */
export function computeStochastic(
  candles: Pick<Emp004Candle, 'high' | 'low' | 'close'>[],
  kPeriod = 14,
  dPeriod = 3
): Array<{ k: number | null; d: number | null; state: 'VALID' | 'RANGE_ZERO' | 'WARMUP' }> {
  const kp = Math.max(1, Math.floor(kPeriod));
  const dp = Math.max(1, Math.floor(dPeriod));
  const kValues: Array<number | null> = new Array(candles.length).fill(null);
  const states: Array<'VALID' | 'RANGE_ZERO' | 'WARMUP'> = new Array(candles.length).fill('WARMUP');

  for (let i = kp - 1; i < candles.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - kp + 1; j <= i; j++) {
      if (candles[j].high > hh) hh = candles[j].high;
      if (candles[j].low < ll) ll = candles[j].low;
    }
    const range = hh - ll;
    if (range === 0) {
      kValues[i] = null;
      states[i] = 'RANGE_ZERO';
    } else {
      kValues[i] = (100 * (candles[i].close - ll)) / range;
      states[i] = 'VALID';
    }
  }
  const dValues = computeSma(kValues, dp);
  return candles.map((_, i) => ({
    k: kValues[i],
    d: dValues[i],
    state: states[i],
  }));
}

/** FML-STOCHRSI (1.0.0) */
export function computeStochRsi(
  closes: number[],
  rsiPeriod = 14,
  stochPeriod = 14
): Array<{ value: number | null; state: 'VALID' | 'RANGE_ZERO' | 'WARMUP' }> {
  const rsiSeries = computeRsi(closes, rsiPeriod);
  const p = Math.max(1, Math.floor(stochPeriod));
  return rsiSeries.map((pt, i) => {
    if (pt.value === null || i < p - 1) return { value: null, state: 'WARMUP' };
    let maxR = -Infinity;
    let minR = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      const r = rsiSeries[j].value;
      if (r === null) return { value: null, state: 'WARMUP' };
      if (r > maxR) maxR = r;
      if (r < minR) minR = r;
    }
    const range = maxR - minR;
    if (range === 0) return { value: null, state: 'RANGE_ZERO' };
    return { value: (100 * (pt.value - minR)) / range, state: 'VALID' };
  });
}

/** FML-ROC (1.0.0): 100 * (Close(t)/Close(t-n) - 1) */
export function computeRoc(closes: number[], period = 10): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  return closes.map((c, i) => {
    if (i < n || closes[i - n] <= 0) return null;
    return 100 * (c / closes[i - n] - 1);
  });
}

/** FML-MOM (1.0.0): Close(t) - Close(t-n) */
export function computeMomentum(closes: number[], period = 10): Array<number | null> {
  const n = Math.max(1, Math.floor(period));
  return closes.map((c, i) => (i < n ? null : c - closes[i - n]));
}

/** FML-TR (1.0.0): max(H-L, |H-PrevC|, |L-PrevC|); index 0 uses H-L */
export function computeTrueRange(candles: Pick<Emp004Candle, 'high' | 'low' | 'close'>[]): number[] {
  return candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prevC = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prevC), Math.abs(c.low - prevC));
  });
}

/** FML-ATR (1.0.0): Initial ATR = SMA of first n TR observations (at index n-1), then Wilder recursion */
export function computeAtr(
  candles: Pick<Emp004Candle, 'high' | 'low' | 'close'>[],
  period = 14
): { tr: number[]; atr: Array<number | null>; atrPct: Array<number | null> } {
  const tr = computeTrueRange(candles);
  const atr = computeWilderAverage(tr, period);
  const atrPct = atr.map((a, i) =>
    a !== null && candles[i].close > 0 ? (a / candles[i].close) * 100 : null
  );
  return { tr, atr, atrPct };
}

export interface DmiAdxPoint {
  plusDm: number | null;
  minusDm: number | null;
  plusDi: number | null;
  minusDi: number | null;
  dx: number | null;
  adx: number | null;
  normalizedDirectionalMovement: number | null;
}

/**
 * FML-ADX (1.0.0):
 * Index 0: undefined (+DM/-DM require previous bar).
 * Indices 1..n: first Wilder sums TR_n, +DM_n, -DM_n produced at index n.
 * Indices n..2n-1: +DI, -DI, DX defined; first ADX = SMA(DX[n .. 2n-1]) at index 2*n - 1 (27 for n=14).
 */
export function computeDmiAdx(
  candles: Pick<Emp004Candle, 'high' | 'low' | 'close'>[],
  period = 14
): { firstValidAdxIndex: number; points: DmiAdxPoint[] } {
  const n = Math.max(2, Math.floor(period));
  const firstValidAdxIndex = 2 * n - 1;
  const trRaw = computeTrueRange(candles);

  const trForDmi: Array<number | null> = [null];
  const plusDmRaw: Array<number | null> = [null];
  const minusDmRaw: Array<number | null> = [null];

  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDmRaw.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDmRaw.push(downMove > upMove && downMove > 0 ? downMove : 0);
    trForDmi.push(trRaw[i]);
  }

  const smoothTr = computeWilderSum(trForDmi, n);
  const smoothPlusDm = computeWilderSum(plusDmRaw, n);
  const smoothMinusDm = computeWilderSum(minusDmRaw, n);

  const plusDi: Array<number | null> = new Array(candles.length).fill(null);
  const minusDi: Array<number | null> = new Array(candles.length).fill(null);
  const dx: Array<number | null> = new Array(candles.length).fill(null);

  for (let i = n; i < candles.length; i++) {
    const sTr = smoothTr[i];
    const sP = smoothPlusDm[i];
    const sM = smoothMinusDm[i];
    if (sTr === null || sP === null || sM === null || sTr <= 0) {
      plusDi[i] = 0;
      minusDi[i] = 0;
      dx[i] = 0;
      continue;
    }
    const pdi = (100 * sP) / sTr;
    const mdi = (100 * sM) / sTr;
    plusDi[i] = pdi;
    minusDi[i] = mdi;
    const sumDi = pdi + mdi;
    dx[i] = sumDi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / sumDi;
  }

  const adx = computeWilderAverage(dx, n);

  const points: DmiAdxPoint[] = candles.map((_, i) => {
    const pdi = plusDi[i];
    const mdi = minusDi[i];
    const ndm = pdi !== null && mdi !== null ? (pdi - mdi) / 100 : null;
    return {
      plusDm: plusDmRaw[i],
      minusDm: minusDmRaw[i],
      plusDi: pdi,
      minusDi: mdi,
      dx: dx[i],
      adx: adx[i],
      normalizedDirectionalMovement: ndm,
    };
  });

  return { firstValidAdxIndex, points };
}

/** Deterministic mean & stdDev with explicit ddof=0 (population) or ddof=1 (sample) */
export function computeStdDev(arr: number[], ddof: 0 | 1 = 0): { mean: number; std: number } {
  const n = arr.length;
  if (n === 0) return { mean: 0, std: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  if (n <= ddof) return { mean, std: 0 };
  let sq = 0;
  for (const x of arr) sq += (x - mean) * (x - mean);
  return { mean, std: Math.sqrt(sq / (n - ddof)) };
}

/** FML-BB (1.0.0): Bollinger Bands with Population StdDev (ddof=0) canonical convention */
export function computeBollingerBands(
  closes: number[],
  period = 20,
  k = 2
): Array<{ middle: number | null; upper: number | null; lower: number | null; widthPct: number | null }> {
  const n = Math.max(2, Math.floor(period));
  return closes.map((_, i) => {
    if (i < n - 1) return { middle: null, upper: null, lower: null, widthPct: null };
    const win = closes.slice(i - n + 1, i + 1);
    const { mean, std } = computeStdDev(win, 0);
    const upper = mean + k * std;
    const lower = mean - k * std;
    const widthPct = mean > 0 ? ((upper - lower) / mean) * 100 : null;
    return { middle: mean, upper, lower, widthPct };
  });
}

/** FML-KC (1.0.0): Middle=EMA(n), Upper/Lower = EMA +/- k*ATR */
export function computeKeltnerChannels(
  candles: Pick<Emp004Candle, 'high' | 'low' | 'close'>[],
  emaPeriod = 20,
  atrPeriod = 14,
  k = 1.5
): Array<{ middle: number | null; upper: number | null; lower: number | null; widthPct: number | null }> {
  const closes = candles.map((c) => c.close);
  const ema = computeEma(closes, emaPeriod);
  const { atr } = computeAtr(candles, atrPeriod);
  return candles.map((_, i) => {
    const m = ema[i];
    const a = atr[i];
    if (m === null || a === null) return { middle: null, upper: null, lower: null, widthPct: null };
    const upper = m + k * a;
    const lower = m - k * a;
    const widthPct = m > 0 ? ((upper - lower) / m) * 100 : null;
    return { middle: m, upper, lower, widthPct };
  });
}

/** FML-DC (1.0.0): Strictly prior completed bars [i-n .. i-1]; NEVER includes current bar i */
export function computeDonchianPrior(
  candles: Pick<Emp004Candle, 'high' | 'low' | 'close'>[],
  period = 20
): Array<{ upper: number | null; lower: number | null; widthPct: number | null }> {
  const n = Math.max(1, Math.floor(period));
  return candles.map((c, i) => {
    if (i < n) return { upper: null, lower: null, widthPct: null };
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - n; j < i; j++) {
      if (candles[j].high > hh) hh = candles[j].high;
      if (candles[j].low < ll) ll = candles[j].low;
    }
    const mid = (hh + ll) / 2;
    const widthPct = mid > 0 ? ((hh - ll) / mid) * 100 : null;
    return { upper: hh, lower: ll, widthPct };
  });
}

export function computeLogReturns(closes: number[]): Array<number | null> {
  return closes.map((c, i) => {
    if (i === 0 || c <= 0 || closes[i - 1] <= 0) return null;
    return Math.log(c / closes[i - 1]);
  });
}

/** FML-HV (1.0.0): Sample std (ddof=1) of log returns * sqrt(annualizationFactor) */
export function computeHistoricalVolatility(
  closes: number[],
  period = 20,
  timeframe: Emp004Timeframe = 'M15',
  tradingDaysPerYear = 252
): { hv: Array<number | null>; annualizationFactor: number; convention: string } {
  const n = Math.max(2, Math.floor(period));
  const annualizationFactor = getAnnualizationFactor(timeframe, tradingDaysPerYear);
  const sqrtAnn = Math.sqrt(annualizationFactor);
  const rets = computeLogReturns(closes);
  const hv: Array<number | null> = closes.map(() => null);

  for (let i = n; i < closes.length; i++) {
    const win: number[] = [];
    let ok = true;
    for (let j = i - n + 1; j <= i; j++) {
      const r = rets[j];
      if (r === null) {
        ok = false;
        break;
      }
      win.push(r);
    }
    if (ok) {
      const { std } = computeStdDev(win, 1);
      hv[i] = std * sqrtAnn;
    }
  }

  return {
    hv,
    annualizationFactor,
    convention: `${tradingDaysPerYear} trading days * ${getBarsPerDay(timeframe)} bars/day = ${annualizationFactor} periods/year`,
  };
}

/** FML-RV (1.0.0): sqrt(sum of squared log returns over window) */
export function computeRealizedVolatility(closes: number[], window = 20): Array<number | null> {
  const w = Math.max(2, Math.floor(window));
  const rets = computeLogReturns(closes);
  return closes.map((_, i) => {
    if (i < w) return null;
    let sumSq = 0;
    for (let j = i - w + 1; j <= i; j++) {
      const r = rets[j];
      if (r === null) return null;
      sumSq += r * r;
    }
    return Math.sqrt(sumSq);
  });
}

export function computeQuantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function computePearson(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const { mean: mx, std: sx } = computeStdDev(xs.slice(0, n), 0);
  const { mean: my, std: sy } = computeStdDev(ys.slice(0, n), 0);
  if (sx === 0 || sy === 0) return null;
  let cov = 0;
  for (let i = 0; i < n; i++) cov += (xs[i] - mx) * (ys[i] - my);
  return cov / (n * sx * sy);
}

export function computeRanks(arr: number[]): number[] {
  const indexed = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(arr.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avgRank;
    i = j + 1;
  }
  return ranks;
}

export function computeSpearman(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  return computePearson(computeRanks(xs.slice(0, n)), computeRanks(ys.slice(0, n)));
}
