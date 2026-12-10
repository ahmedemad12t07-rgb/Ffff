/**
 * ENGINE 023 – Confidence Intervals, Statistical Power & Sample Sufficiency Engine
 * Computes t-CI, Seeded Bootstrap Percentile CI, Bayesian Beta-Binomial Win-Rate Credible Interval,
 * statistical power, and Minimum Detectable Effect / required sample N.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  createMulberry32,
  decimalMean,
  inverseNormalCdf,
  normalCdf,
  quantileLinear,
  roundTo,
  sampleStdDev,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface ConfidencePowerMetricsResult {
  sampleSize: number;
  confidenceLevel: number;
  meanNetPnl: number | null;
  standardError: number | null;
  normalTApproxCi: { lower: number | null; upper: number | null };
  bootstrap95Ci: { lower: number | null; upper: number | null };
  bayesianWinRateCredible95: { posteriorMean: number; lower: number; upper: number } | null;
  statisticalPowerObserved: number | null;
  minimumDetectableEffectAt80Power: number | null;
  requiredSampleSizeFor80Power: number | null;
  isSampleSufficient: boolean;
}

export function runEngine023Confidence(
  returns: number[],
  options: { confidenceLevel?: number; seed?: number; targetPower?: number } = {}
): EngineOutputEnvelope<ConfidencePowerMetricsResult> {
  const n = returns.length;
  const conf = options.confidenceLevel ?? 0.95;
  const seed = options.seed ?? 42012;
  const targetPower = options.targetPower ?? 0.8;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 2) {
    if (n === 0) blockingReasons.push('EMPTY_SERIES');
    else blockingReasons.push('MINIMUM_2_TRADES_REQUIRED_FOR_CI');
    edgeCases.push(n === 0 ? 'EMPTY_DATASET' : 'SINGLE_TRADE');
    return buildEngineEnvelope({
      engineId: 'ENGINE_023',
      engineCode: 'ENG-023',
      engineName: 'Confidence Intervals, Statistical Power & Sample Sufficiency Engine',
      status: 'BLOCKED',
      unit: 'Interval / Sample N',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'Mean ± t*SE; Bootstrap 1000 resamples; Beta(1+W, 1+L); Power = Φ(|μ|*sqrt(n)/σ - z_{1-α/2})',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      seed,
      metrics: {
        sampleSize: n,
        confidenceLevel: conf,
        meanNetPnl: n === 1 ? returns[0] : null,
        standardError: null,
        normalTApproxCi: { lower: null, upper: null },
        bootstrap95Ci: { lower: null, upper: null },
        bayesianWinRateCredible95: null,
        statisticalPowerObserved: null,
        minimumDetectableEffectAt80Power: null,
        requiredSampleSizeFor80Power: null,
        isSampleSufficient: false,
      },
    });
  }

  const mu = decimalMean(returns)!;
  const sd = sampleStdDev(returns, 1)!;
  const se = sd / Math.sqrt(n);

  const zAlpha = inverseNormalCdf(1 - (1 - conf) / 2);
  // Small-sample t adjustment factor
  const tFactor = n < 30 ? zAlpha * (1 + (zAlpha * zAlpha + 1) / (4 * Math.max(1, n - 1))) : zAlpha;
  const tLower = mu - tFactor * se;
  const tUpper = mu + tFactor * se;

  // Bootstrap 1000 resamples
  const rng = createMulberry32(seed + 23);
  const bootMeans = new Array<number>(1000);
  for (let b = 0; b < 1000; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) {
      s += returns[Math.floor(rng() * n)];
    }
    bootMeans[b] = s / n;
  }
  const bootLower = quantileLinear(bootMeans, (1 - conf) / 2)!;
  const bootUpper = quantileLinear(bootMeans, 1 - (1 - conf) / 2)!;

  // Bayesian Beta(1 + W, 1 + L) normal approximation for win rate credible interval
  const wins = returns.filter((r) => r > 0).length;
  const losses = returns.length - wins;
  const aPost = 1 + wins;
  const bPost = 1 + losses;
  const postMean = aPost / (aPost + bPost);
  const postSd = Math.sqrt((aPost * bPost) / ((aPost + bPost) ** 2 * (aPost + bPost + 1)));
  const bayesInterval = {
    posteriorMean: roundTo(postMean, 6),
    lower: roundTo(Math.max(0, postMean - 1.959964 * postSd), 6),
    upper: roundTo(Math.min(1, postMean + 1.959964 * postSd), 6),
  };

  let power: number | null = null;
  let mde: number | null = null;
  let reqN: number | null = null;
  if (sd > 0) {
    const zTwoSided = inverseNormalCdf(0.975); // alpha=0.05
    const zBeta = inverseNormalCdf(targetPower); // 0.8416 for 80%
    const effect = Math.abs(mu) / sd;
    power = normalCdf(effect * Math.sqrt(n) - zTwoSided);
    mde = ((zTwoSided + zBeta) * sd) / Math.sqrt(n);
    reqN = effect > 0 ? Math.ceil(((zTwoSided + zBeta) / effect) ** 2) : null;
  } else {
    edgeCases.push('ZERO_VARIANCE');
    warnings.push('Zero variance series: power and MDE require positive dispersion.');
  }

  const sufficient = n >= 30 && (power === null || power >= 0.7);
  if (!sufficient) {
    warnings.push(`Insufficient sample / low statistical power (n=${n}, power=${power !== null ? roundTo(power, 3) : 'N/A'}).`);
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_023',
    engineCode: 'ENG-023',
    engineName: 'Confidence Intervals, Statistical Power & Sample Sufficiency Engine',
    status: 'CALCULATED',
    unit: 'Interval / Sample N',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      't-CI = μ ± t*SE; Seeded Bootstrap CI (B=1000); Beta(1+W,1+L); Power = Φ((|μ|/σ)*sqrt(n) - z_{0.975})',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed,
    metrics: {
      sampleSize: n,
      confidenceLevel: conf,
      meanNetPnl: roundTo(mu, 6),
      standardError: roundTo(se, 6),
      normalTApproxCi: { lower: roundTo(tLower, 6), upper: roundTo(tUpper, 6) },
      bootstrap95Ci: { lower: roundTo(bootLower, 6), upper: roundTo(bootUpper, 6) },
      bayesianWinRateCredible95: bayesInterval,
      statisticalPowerObserved: power !== null ? roundTo(power, 6) : null,
      minimumDetectableEffectAt80Power: mde !== null ? roundTo(mde, 6) : null,
      requiredSampleSizeFor80Power: reqN,
      isSampleSufficient: sufficient,
    },
  });
}
