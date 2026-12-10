/**
 * ENGINE 021 – Data Snooping & Selection Bias Engine
 * Evaluates selection-bias inflation across M tested strategy variants via
 * White's Reality Check style stationary bootstrap and effective independent trial adjustment.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  createMulberry32,
  decimalMean,
  normalCdf,
  roundTo,
  sampleStdDev,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface DataSnoopingMetricsResult {
  sampleSize: number;
  trialsTestedM: number;
  observedMeanReturn: number | null;
  observedTStatistic: number | null;
  naiveSingleTestPValue: number | null;
  realityCheckBootstrapPValue: number | null;
  expectedMaxFalseSharpePerTrade: number | null;
  selectionBiasSignificantAt5Pct: boolean | null;
}

export function runEngine021DataSnooping(
  returns: number[],
  options: { trialsTestedM?: number; seed?: number; bootstrapIterations?: number } = {}
): EngineOutputEnvelope<DataSnoopingMetricsResult> {
  const n = returns.length;
  const M = Math.max(1, Math.floor(options.trialsTestedM ?? 10));
  const seed = options.seed ?? 42012;
  const iters = Math.min(2000, Math.max(200, options.bootstrapIterations ?? 600));
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 5) {
    blockingReasons.push('INSUFFICIENT_SAMPLE_FOR_SNOOPING_TEST_MIN_5');
    edgeCases.push('TOO_FEW_TRADES');
    return buildEngineEnvelope({
      engineId: 'ENGINE_021',
      engineCode: 'ENG-021',
      engineName: 'Data Snooping & Selection Bias Engine',
      status: 'BLOCKED',
      unit: 'Adjusted p-value',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: "Zero-centered stationary bootstrap Reality Check over M tested variants",
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      seed,
      metrics: {
        sampleSize: n,
        trialsTestedM: M,
        observedMeanReturn: null,
        observedTStatistic: null,
        naiveSingleTestPValue: null,
        realityCheckBootstrapPValue: null,
        expectedMaxFalseSharpePerTrade: null,
        selectionBiasSignificantAt5Pct: null,
      },
    });
  }

  const mu = decimalMean(returns)!;
  const sd = sampleStdDev(returns, 1);
  if (sd === null || sd === 0) {
    edgeCases.push('ZERO_VARIANCE');
    warnings.push('Zero variance series: selection bias t-statistic undefined.');
    return buildEngineEnvelope({
      engineId: 'ENGINE_021',
      engineCode: 'ENG-021',
      engineName: 'Data Snooping & Selection Bias Engine',
      status: 'CALCULATED',
      unit: 'Adjusted p-value',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 't = sqrt(n)*mean/sd; White Reality Check max_m bootstrap',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      seed,
      metrics: {
        sampleSize: n,
        trialsTestedM: M,
        observedMeanReturn: roundTo(mu, 6),
        observedTStatistic: null,
        naiveSingleTestPValue: null,
        realityCheckBootstrapPValue: null,
        expectedMaxFalseSharpePerTrade: null,
        selectionBiasSignificantAt5Pct: null,
      },
    });
  }

  const tStat = (Math.sqrt(n) * mu) / sd;
  const naiveP = Math.max(0, Math.min(1, 1 - normalCdf(tStat)));

  // Zero-centered bootstrap under H0: true mean <= 0, taking max across M trials
  const centered = returns.map((r) => r - mu);
  const rng = createMulberry32(seed + 21);
  let exceedCount = 0;
  for (let b = 0; b < iters; b++) {
    let maxBootT = -Infinity;
    for (let m = 0; m < M; m++) {
      let sum = 0;
      let sumSq = 0;
      for (let i = 0; i < n; i++) {
        const val = centered[Math.floor(rng() * n)];
        sum += val;
        sumSq += val * val;
      }
      const bMean = sum / n;
      const bVar = Math.max(1e-12, sumSq / n - bMean * bMean);
      const bT = (Math.sqrt(n) * bMean) / Math.sqrt(bVar);
      if (bT > maxBootT) maxBootT = bT;
    }
    if (maxBootT >= tStat) exceedCount++;
  }

  const rcP = exceedCount / iters;
  // Expected max standard normal order statistic E[max Z_1..Z_M] ≈ sqrt(2 ln M)
  const expectedMaxFalseSr = M > 1 ? Math.sqrt(2 * Math.log(M)) / Math.sqrt(n) : 0;

  if (naiveP < 0.05 && rcP >= 0.05) {
    warnings.push(
      `Naive single-test p=${roundTo(naiveP, 4)} looked significant, but Data Snooping Reality Check p=${roundTo(rcP, 4)} rejects statistical significance for M=${M} trials.`
    );
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_021',
    engineCode: 'ENG-021',
    engineName: 'Data Snooping & Selection Bias Engine',
    status: 'CALCULATED',
    unit: 'Adjusted p-value',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Zero-centered bootstrap max_{1..M}(t*_m) compared to observed t; E[max False SR] ≈ sqrt(2 ln M / n)',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed,
    metrics: {
      sampleSize: n,
      trialsTestedM: M,
      observedMeanReturn: roundTo(mu, 6),
      observedTStatistic: roundTo(tStat, 6),
      naiveSingleTestPValue: roundTo(naiveP, 6),
      realityCheckBootstrapPValue: roundTo(rcP, 6),
      expectedMaxFalseSharpePerTrade: roundTo(expectedMaxFalseSr, 6),
      selectionBiasSignificantAt5Pct: rcP < 0.05,
    },
  });
}
