/**
 * ENGINE 004 – Return Distribution & Moments Engine
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  decimalMean,
  quantileLinear,
  roundTo,
  sampleStdDev,
  skewnessAndExcessKurtosis,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface DistributionMetricsResult {
  sampleSize: number;
  mean: number | null;
  stdDevSample: number | null;
  skewness: number | null;
  excessKurtosis: number | null;
  jarqueBeraStat: number | null;
  jarqueBeraPValue: number | null;
  isGaussianRejectedAt5Pct: boolean | null;
  quantiles: {
    p01: number | null;
    p05: number | null;
    p10: number | null;
    p25: number | null;
    p50: number | null;
    p75: number | null;
    p90: number | null;
    p95: number | null;
    p99: number | null;
  };
  histogramBins: Array<{ range: string; start: number; end: number; count: number; densityPct: number }>;
}

export function runEngine004Distribution(returns: number[]): EngineOutputEnvelope<DistributionMetricsResult> {
  const n = returns.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
  } else if (n < 4) {
    edgeCases.push('INSUFFICIENT_SAMPLE_FOR_MOMENTS');
    warnings.push(`Sample size n=${n} < 4: skewness, excess kurtosis, and Jarque-Bera are undefined (null).`);
  }

  const sd = sampleStdDev(returns, 1);
  if (n >= 2 && sd === 0) {
    edgeCases.push('ZERO_VARIANCE');
    warnings.push('Zero variance series: higher standardized moments are undefined (null).');
  }

  const moments = skewnessAndExcessKurtosis(returns);
  const quantiles = {
    p01: quantileLinear(returns, 0.01) !== null ? roundTo(quantileLinear(returns, 0.01)!, 6) : null,
    p05: quantileLinear(returns, 0.05) !== null ? roundTo(quantileLinear(returns, 0.05)!, 6) : null,
    p10: quantileLinear(returns, 0.1) !== null ? roundTo(quantileLinear(returns, 0.1)!, 6) : null,
    p25: quantileLinear(returns, 0.25) !== null ? roundTo(quantileLinear(returns, 0.25)!, 6) : null,
    p50: quantileLinear(returns, 0.5) !== null ? roundTo(quantileLinear(returns, 0.5)!, 6) : null,
    p75: quantileLinear(returns, 0.75) !== null ? roundTo(quantileLinear(returns, 0.75)!, 6) : null,
    p90: quantileLinear(returns, 0.9) !== null ? roundTo(quantileLinear(returns, 0.9)!, 6) : null,
    p95: quantileLinear(returns, 0.95) !== null ? roundTo(quantileLinear(returns, 0.95)!, 6) : null,
    p99: quantileLinear(returns, 0.99) !== null ? roundTo(quantileLinear(returns, 0.99)!, 6) : null,
  };

  const histogramBins: DistributionMetricsResult['histogramBins'] = [];
  if (n > 0) {
    const min = Math.min(...returns);
    const max = Math.max(...returns);
    if (min === max) {
      histogramBins.push({
        range: `${roundTo(min, 4)}`,
        start: roundTo(min, 4),
        end: roundTo(max, 4),
        count: n,
        densityPct: 100,
      });
    } else {
      const bins = Math.min(12, Math.max(5, Math.round(Math.sqrt(n))));
      const step = (max - min) / bins;
      for (let i = 0; i < bins; i++) {
        const s = min + i * step;
        const e = min + (i + 1) * step;
        const count = returns.filter((v) =>
          i === bins - 1 ? v >= s && v <= e : v >= s && v < e
        ).length;
        histogramBins.push({
          range: `${roundTo(s, 3)}..${roundTo(e, 3)}`,
          start: roundTo(s, 4),
          end: roundTo(e, 4),
          count,
          densityPct: roundTo((count / n) * 100, 2),
        });
      }
    }
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_004',
    engineCode: 'ENG-004',
    engineName: 'Return Distribution & Moments Engine',
    status: blockingReasons.length > 0 ? 'BLOCKED' : 'CALCULATED',
    unit: 'USC / Return',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Skew = (1/n)Σ((x-μ)/σ)^3; ExcessKurt = (1/n)Σ((x-μ)/σ)^4 - 3; JB = (n/6)(S² + K²/4)',
    assumptions: [
      {
        key: 'MINIMUM_N_4_FOR_JB',
        description: 'At least 4 non-constant observations are required for higher moments.',
        satisfied: n >= 4 && sd !== 0,
        impactIfViolated: 'Higher moments returned as null rather than fabricated.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      mean: decimalMean(returns) !== null ? roundTo(decimalMean(returns)!, 6) : null,
      stdDevSample: sd !== null ? roundTo(sd, 6) : null,
      skewness: moments.skewness,
      excessKurtosis: moments.excessKurtosis,
      jarqueBeraStat: moments.jarqueBera,
      jarqueBeraPValue: moments.jarqueBeraPValue,
      isGaussianRejectedAt5Pct:
        moments.jarqueBeraPValue !== null ? moments.jarqueBeraPValue < 0.05 : null,
      quantiles,
      histogramBins,
    },
  });
}
