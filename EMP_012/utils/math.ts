/**
 * EMP-012 – Deterministic Precision Math, Statistical Primitives, PRNG & Hashing
 * Pure TypeScript + Decimal.js. Zero random Math.random() calls anywhere.
 */
import crypto from 'node:crypto';
import Decimal from 'decimal.js';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && !Number.isNaN(v);
}

export function roundTo(value: number, decimals = 6): number {
  if (!isFiniteNumber(value)) return Number.NaN;
  return new Decimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber();
}

export function sha256Hex(input: unknown): string {
  const canonical = typeof input === 'string' ? input : canonicalJson(input);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

/**
 * Deterministic Mulberry32 PRNG (seeded, reproducible across Node & browser).
 */
export function createMulberry32(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Box-Muller standard normal draw using deterministic PRNG.
 */
export function sampleStandardNormal(rng: () => number): number {
  let u1 = rng();
  let u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  if (u2 < 1e-12) u2 = 1e-12;
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Student-t draw via normal / sqrt(chi2 / df), scaled for exact unit variance if requested.
 */
export function sampleStudentT(rng: () => number, df: number): number {
  const safeDf = Math.max(3, Math.floor(df));
  const z = sampleStandardNormal(rng);
  let chiSq = 0;
  for (let i = 0; i < safeDf; i++) {
    const g = sampleStandardNormal(rng);
    chiSq += g * g;
  }
  const raw = z / Math.sqrt(chiSq / safeDf);
  // Scale so theoretical variance = 1 when df > 2: Var(t_df) = df / (df - 2)
  const scale = Math.sqrt((safeDf - 2) / safeDf);
  return raw * scale;
}

export function kahanSum(values: number[]): number {
  let sum = 0;
  let c = 0;
  for (let i = 0; i < values.length; i++) {
    const y = values[i] - c;
    const t = sum + y;
    c = t - sum - y;
    sum = t;
  }
  return sum;
}

export function decimalMean(values: number[]): number | null {
  if (values.length === 0) return null;
  let acc = new Decimal(0);
  for (const v of values) {
    if (!isFiniteNumber(v)) return null;
    acc = acc.plus(v);
  }
  return acc.div(values.length).toNumber();
}

export function sampleVariance(values: number[], ddof = 1): number | null {
  if (values.length <= ddof) return null;
  const meanVal = decimalMean(values);
  if (meanVal === null) return null;
  const meanDec = new Decimal(meanVal);
  let sumSq = new Decimal(0);
  for (const v of values) {
    const diff = new Decimal(v).minus(meanDec);
    sumSq = sumSq.plus(diff.times(diff));
  }
  return sumSq.div(values.length - ddof).toNumber();
}

export function sampleStdDev(values: number[], ddof = 1): number | null {
  const v = sampleVariance(values, ddof);
  if (v === null || v < 0) return null;
  return Math.sqrt(v);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function quantileLinear(values: number[], q: number): number | null {
  if (values.length === 0 || q < 0 || q > 1) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function skewnessAndExcessKurtosis(values: number[]): {
  skewness: number | null;
  excessKurtosis: number | null;
  jarqueBera: number | null;
  jarqueBeraPValue: number | null;
} {
  const n = values.length;
  if (n < 4) {
    return { skewness: null, excessKurtosis: null, jarqueBera: null, jarqueBeraPValue: null };
  }
  const meanVal = decimalMean(values)!;
  const sdPop = sampleStdDev(values, 0);
  if (sdPop === null || sdPop === 0) {
    return { skewness: null, excessKurtosis: null, jarqueBera: null, jarqueBeraPValue: null };
  }
  let m3 = 0;
  let m4 = 0;
  for (const x of values) {
    const z = (x - meanVal) / sdPop;
    m3 += z * z * z;
    m4 += z * z * z * z;
  }
  const skew = m3 / n;
  const excessKurt = m4 / n - 3;
  // JB uses sample excess kurtosis + sample skewness
  const jb = (n / 6) * (skew * skew + (excessKurt * excessKurt) / 4);
  // Chi-square(df=2) survival function: exp(-jb / 2)
  const jbP = Math.exp(-jb / 2);
  return {
    skewness: roundTo(skew, 6),
    excessKurtosis: roundTo(excessKurt, 6),
    jarqueBera: roundTo(jb, 6),
    jarqueBeraPValue: roundTo(jbP, 8),
  };
}

export function erfApprox(x: number): number {
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1.0 / (1.0 + p * ax);
  const y = 1.0 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax));
  return sign * y;
}

export function normalCdf(x: number): number {
  return 0.5 * (1 + erfApprox(x / Math.SQRT2));
}

export function normalPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/**
 * Acklam's inverse normal CDF approximation (error < 1.15e-9).
 */
export function inverseNormalCdf(p: number): number {
  if (p <= 0 || p >= 1) return Number.NaN;
  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416,
  ];
  const plow = 0.02425;
  const phigh = 1 - plow;
  let q: number;
  let r: number;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p > phigh) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  q = p - 0.5;
  r = q * q;
  return (
    ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  );
}

/**
 * Cornish-Fisher z-score adjustment for skewness S and excess kurtosis K.
 */
export function cornishFisherZ(z: number, skew: number, excessKurt: number): number {
  const z2 = z * z;
  const z3 = z2 * z;
  return (
    z +
    ((z2 - 1) * skew) / 6 +
    ((z3 - 3 * z) * excessKurt) / 24 -
    (((2 * z3 - 5 * z) * skew * skew) / 36)
  );
}

export function pearsonCorrelation(x: number[], y: number[]): number | null {
  if (x.length !== y.length || x.length < 2) return null;
  const mx = decimalMean(x);
  const my = decimalMean(y);
  if (mx === null || my === null) return null;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  if (dx2 === 0 || dy2 === 0) return null;
  return Math.max(-1, Math.min(1, num / Math.sqrt(dx2 * dy2)));
}

export function averageRanks(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function spearmanCorrelation(x: number[], y: number[]): number | null {
  if (x.length !== y.length || x.length < 2) return null;
  return pearsonCorrelation(averageRanks(x), averageRanks(y));
}

export function kendallTau(x: number[], y: number[]): number | null {
  const n = x.length;
  if (n !== y.length || n < 2) return null;
  let concordant = 0;
  let discordant = 0;
  let tiesX = 0;
  let tiesY = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = x[i] - x[j];
      const dy = y[i] - y[j];
      if (dx === 0 && dy === 0) {
        tiesX++;
        tiesY++;
      } else if (dx === 0) {
        tiesX++;
      } else if (dy === 0) {
        tiesY++;
      } else if (dx * dy > 0) {
        concordant++;
      } else {
        discordant++;
      }
    }
  }
  const totalPairs = (n * (n - 1)) / 2;
  const denom = Math.sqrt((totalPairs - tiesX) * (totalPairs - tiesY));
  if (denom === 0) return null;
  return (concordant - discordant) / denom;
}

/**
 * Chi-square survival approximation (Wilson-Hilferty) for Ljung-Box p-value.
 */
export function chiSquareSurvival(chiSq: number, df: number): number {
  if (chiSq <= 0 || df <= 0) return 1;
  if (df === 2) return Math.exp(-chiSq / 2);
  const k = df;
  const z = (Math.pow(chiSq / k, 1 / 3) - (1 - 2 / (9 * k))) / Math.sqrt(2 / (9 * k));
  return Math.max(0, Math.min(1, 1 - normalCdf(z)));
}
