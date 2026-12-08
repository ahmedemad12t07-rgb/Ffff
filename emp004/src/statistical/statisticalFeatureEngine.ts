import {
  computeLogReturns,
  computePearson,
  computeQuantileSorted,
  computeStdDev,
  ROUND6,
} from '../quant-core/indicators/mathCore.ts';
import type { Emp004Candle, Emp004StatisticalFeatures } from '../types/contracts.ts';

export function evaluateStatisticalFeatureSeries(
  candles: Emp004Candle[],
  options: { window?: number; ddof?: 0 | 1 } = {}
): Emp004StatisticalFeatures[] {
  const window = Math.max(4, Math.floor(options.window ?? 20));
  const ddof: 0 | 1 = options.ddof === 1 ? 1 : 0;
  const closes = candles.map((c) => c.close);
  const logReturns = computeLogReturns(closes);
  const ranges = candles.map((c) => c.high - c.low);

  return candles.map((c, i) => {
    if (i < window - 1) {
      return {
        timestamp: c.timestamp,
        window,
        convention: ddof === 1 ? 'SAMPLE_DDOF_1' : 'POPULATION_DDOF_0',
        rollingMean: null,
        rollingStdDev: null,
        zScore: null,
        zScoreStatus: 'WARMUP',
        percentileRank: null,
        quantile25: null,
        quantile50: null,
        quantile75: null,
        skewness: null,
        kurtosisExcess: null,
        autocorrelationLag1: null,
        rollingCorrelationRetRange: null,
        median: null,
        mad: null,
      };
    }

    const slice = closes.slice(i - window + 1, i + 1);
    const { mean, std } = computeStdDev(slice, ddof);
    const zScoreStatus: Emp004StatisticalFeatures['zScoreStatus'] = std === 0 ? 'UNDEFINED' : 'VALID';
    const zScore = std === 0 ? null : ROUND6((c.close - mean) / std);

    const sorted = [...slice].sort((a, b) => a - b);
    const q25 = computeQuantileSorted(sorted, 0.25);
    const median = computeQuantileSorted(sorted, 0.5);
    const q75 = computeQuantileSorted(sorted, 0.75);
    const leqCount = slice.filter((v) => v <= c.close).length;
    const percentileRank = ROUND6((leqCount / slice.length) * 100);

    const absDevs = slice.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
    const mad = computeQuantileSorted(absDevs, 0.5);

    // Skewness & excess kurtosis using population central moments when stdPop > 0
    const { std: stdPop } = computeStdDev(slice, 0);
    let skewness: number | null = null;
    let kurtosisExcess: number | null = null;
    if (stdPop > 0) {
      let m3 = 0;
      let m4 = 0;
      for (const x of slice) {
        const z = (x - mean) / stdPop;
        m3 += z * z * z;
        m4 += z * z * z * z;
      }
      skewness = ROUND6(m3 / slice.length);
      kurtosisExcess = ROUND6(m4 / slice.length - 3);
    }

    // Lag-1 return autocorrelation & rolling correlation(|return|, range)
    let autocorrelationLag1: number | null = null;
    let rollingCorrelationRetRange: number | null = null;
    if (i >= window) {
      const rets: number[] = [];
      const rngs: number[] = [];
      for (let j = i - window + 1; j <= i; j++) {
        const r = logReturns[j];
        if (r !== null) {
          rets.push(r);
          rngs.push(ranges[j]);
        }
      }
      if (rets.length >= 6) {
        const ac = computePearson(rets.slice(1), rets.slice(0, rets.length - 1));
        autocorrelationLag1 = ac !== null ? ROUND6(ac) : null;
        const rc = computePearson(rets.map(Math.abs), rngs);
        rollingCorrelationRetRange = rc !== null ? ROUND6(rc) : null;
      }
    }

    return {
      timestamp: c.timestamp,
      window,
      convention: ddof === 1 ? 'SAMPLE_DDOF_1' : 'POPULATION_DDOF_0',
      rollingMean: ROUND6(mean),
      rollingStdDev: ROUND6(std),
      zScore,
      zScoreStatus,
      percentileRank,
      quantile25: ROUND6(q25),
      quantile50: ROUND6(median),
      quantile75: ROUND6(q75),
      skewness,
      kurtosisExcess,
      autocorrelationLag1,
      rollingCorrelationRetRange,
      median: ROUND6(median),
      mad: ROUND6(mad),
    };
  });
}
