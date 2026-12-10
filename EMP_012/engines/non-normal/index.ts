/**
 * ENGINE 025 – Non-Normal Return & Fat-Tail Diagnostic Engine
 * Computes QQ normal-vs-empirical points, Tail Ratio (P95/|P05|), and Gaussian model failure alerts.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  decimalMean,
  inverseNormalCdf,
  quantileLinear,
  roundTo,
  sampleStdDev,
  skewnessAndExcessKurtosis,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface NonNormalDiagnosticMetricsResult {
  sampleSize: number;
  skewness: number | null;
  excessKurtosis: number | null;
  tailRatioP95OverAbsP05: number | null;
  gaussianModelFailureAlert: boolean;
  failureReasons: string[];
  qqPoints: Array<{ theoreticalNormalZ: number; empiricalZ: number; empiricalValue: number }>;
}

export function runEngine025NonNormal(
  returns: number[]
): EngineOutputEnvelope<NonNormalDiagnosticMetricsResult> {
  const n = returns.length;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 8) {
    if (n === 0) blockingReasons.push('EMPTY_SERIES');
    else edgeCases.push('SMALL_SAMPLE_NON_NORMAL');
    warnings.push(`n=${n}: fat-tail diagnostics require >= 8 observations for reliable quantiles.`);
    return buildEngineEnvelope({
      engineId: 'ENGINE_025',
      engineCode: 'ENG-025',
      engineName: 'Non-Normal Return & Fat-Tail Diagnostic Engine',
      status: n === 0 ? 'BLOCKED' : 'CALCULATED',
      unit: 'Diagnostic / Tail Ratio',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'QQ(Φ^{-1}((i-0.5)/n), z_i); TailRatio = |P95| / |P05|',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: n,
        skewness: null,
        excessKurtosis: null,
        tailRatioP95OverAbsP05: null,
        gaussianModelFailureAlert: false,
        failureReasons: [],
        qqPoints: [],
      },
    });
  }

  const mu = decimalMean(returns)!;
  const sd = sampleStdDev(returns, 1)!;
  const moments = skewnessAndExcessKurtosis(returns);
  const p05 = quantileLinear(returns, 0.05)!;
  const p95 = quantileLinear(returns, 0.95)!;
  const tailRatio = Math.abs(p05) > 0 ? Math.abs(p95) / Math.abs(p05) : null;

  const sorted = [...returns].sort((a, b) => a - b);
  const step = Math.max(1, Math.floor(n / 20));
  const qqPoints: NonNormalDiagnosticMetricsResult['qqPoints'] = [];
  for (let i = 0; i < n; i += step) {
    const p = (i + 0.5) / n;
    const zTheo = inverseNormalCdf(p);
    const zEmp = sd > 0 ? (sorted[i] - mu) / sd : 0;
    qqPoints.push({
      theoreticalNormalZ: roundTo(zTheo, 4),
      empiricalZ: roundTo(zEmp, 4),
      empiricalValue: roundTo(sorted[i], 4),
    });
  }

  const failureReasons: string[] = [];
  if (moments.excessKurtosis !== null && moments.excessKurtosis > 1.0) {
    failureReasons.push(`Leptokurtic fat tails (excess kurtosis = ${moments.excessKurtosis} > 1.0).`);
  }
  if (moments.skewness !== null && moments.skewness < -0.5) {
    failureReasons.push(`Negative left-tail skewness (${moments.skewness} < -0.5).`);
  }
  if (moments.jarqueBeraPValue !== null && moments.jarqueBeraPValue < 0.05) {
    failureReasons.push(`Jarque-Bera normality rejected (p = ${moments.jarqueBeraPValue}).`);
  }

  const alert = failureReasons.length > 0;
  if (alert) {
    warnings.push('Gaussian normality assumption fails: prefer Cornish-Fisher / Empirical CVaR over Normal VaR.');
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_025',
    engineCode: 'ENG-025',
    engineName: 'Non-Normal Return & Fat-Tail Diagnostic Engine',
    status: 'CALCULATED',
    unit: 'Diagnostic / Tail Ratio',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Normal QQ Quantile Alignment, Excess Kurtosis > 1 Check, TailRatio = |P95|/|P05|',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      skewness: moments.skewness,
      excessKurtosis: moments.excessKurtosis,
      tailRatioP95OverAbsP05: tailRatio !== null ? roundTo(tailRatio, 4) : null,
      gaussianModelFailureAlert: alert,
      failureReasons,
      qqPoints,
    },
  });
}
