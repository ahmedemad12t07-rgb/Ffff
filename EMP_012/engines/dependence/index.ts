/**
 * ENGINE 015 – Trade Dependence, Autocorrelation & Clustering Engine
 * Computes Lag-1..5 ACF, Ljung-Box Q statistic, Wald-Wolfowitz runs test,
 * loss clustering index, and lower tail dependence.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  chiSquareSurvival,
  decimalMean,
  normalCdf,
  quantileLinear,
  roundTo,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface DependenceMetricsResult {
  sampleSize: number;
  acfLags: Array<{ lag: number; acf: number | null }>;
  ljungBoxQ: number | null;
  ljungBoxPValue: number | null;
  serialDependenceDetected: boolean;
  runsTestTotalRuns: number;
  runsTestExpectedRuns: number | null;
  runsTestZScore: number | null;
  runsTestPValue: number | null;
  lossClusterRatio: number | null;
  empiricalLowerTailDependence20Pct: number | null;
}

export function runEngine015Dependence(returns: number[]): EngineOutputEnvelope<DependenceMetricsResult> {
  const n = returns.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_015',
      engineCode: 'ENG-015',
      engineName: 'Trade Dependence, Autocorrelation & Clustering Engine',
      status: 'BLOCKED',
      unit: 'Statistic / p-value',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'ACF(k), Ljung-Box Q = n(n+2) Σ ρ_k²/(n-k), Wald-Wolfowitz Runs Z',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        acfLags: [],
        ljungBoxQ: null,
        ljungBoxPValue: null,
        serialDependenceDetected: false,
        runsTestTotalRuns: 0,
        runsTestExpectedRuns: null,
        runsTestZScore: null,
        runsTestPValue: null,
        lossClusterRatio: null,
        empiricalLowerTailDependence20Pct: null,
      },
    });
  }

  const mu = decimalMean(returns)!;
  const denom = returns.reduce((acc, r) => acc + (r - mu) * (r - mu), 0);
  const maxLag = Math.min(5, Math.max(1, n - 2));
  const acfLags: Array<{ lag: number; acf: number | null }> = [];

  let lbSum = 0;
  let validLags = 0;
  for (let lag = 1; lag <= 5; lag++) {
    if (lag > maxLag || denom === 0) {
      acfLags.push({ lag, acf: null });
      continue;
    }
    let num = 0;
    for (let t = lag; t < n; t++) {
      num += (returns[t] - mu) * (returns[t - lag] - mu);
    }
    const rho = num / denom;
    acfLags.push({ lag, acf: roundTo(rho, 6) });
    if (n - lag > 0) {
      lbSum += (rho * rho) / (n - lag);
      validLags++;
    }
  }

  if (denom === 0) {
    edgeCases.push('ZERO_VARIANCE');
    warnings.push('Zero variance series: ACF & Ljung-Box undefined (null).');
  }

  const ljungBoxQ = validLags > 0 ? n * (n + 2) * lbSum : null;
  const ljungBoxPValue = ljungBoxQ !== null ? chiSquareSurvival(ljungBoxQ, validLags) : null;

  // Wald-Wolfowitz runs test on signs (>0 vs <=0)
  const signs = returns.map((r) => (r > 0 ? 1 : 0));
  const n1 = signs.filter((s) => s === 1).length;
  const n0 = signs.length - n1;
  let runs = signs.length > 0 ? 1 : 0;
  for (let i = 1; i < signs.length; i++) {
    if (signs[i] !== signs[i - 1]) runs++;
  }

  let expRuns: number | null = null;
  let runsZ: number | null = null;
  let runsP: number | null = null;
  if (n1 > 0 && n0 > 0 && n > 1) {
    expRuns = (2 * n1 * n0) / n + 1;
    const varRuns = (2 * n1 * n0 * (2 * n1 * n0 - n)) / (n * n * (n - 1));
    if (varRuns > 0) {
      runsZ = (runs - expRuns) / Math.sqrt(varRuns);
      runsP = 2 * (1 - normalCdf(Math.abs(runsZ)));
    }
  }

  // Loss cluster ratio: P(Loss_t | Loss_{t-1}) / P(Loss)
  const lossP = returns.filter((r) => r < 0).length / n;
  let prevLossCount = 0;
  let consecLossCount = 0;
  for (let i = 1; i < n; i++) {
    if (returns[i - 1] < 0) {
      prevLossCount++;
      if (returns[i] < 0) consecLossCount++;
    }
  }
  const condLoss = prevLossCount > 0 ? consecLossCount / prevLossCount : null;
  const clusterRatio = condLoss !== null && lossP > 0 ? condLoss / lossP : null;

  // Empirical lower 20% tail persistence P(R_t <= Q20 | R_{t-1} <= Q20)
  let lowerTailDep: number | null = null;
  if (n >= 10) {
    const q20 = quantileLinear(returns, 0.2)!;
    let tailPrev = 0;
    let tailBoth = 0;
    for (let i = 1; i < n; i++) {
      if (returns[i - 1] <= q20) {
        tailPrev++;
        if (returns[i] <= q20) tailBoth++;
      }
    }
    if (tailPrev > 0) lowerTailDep = tailBoth / tailPrev;
  }

  const serialDetected =
    (ljungBoxPValue !== null && ljungBoxPValue < 0.05) ||
    (runsP !== null && runsP < 0.05) ||
    (clusterRatio !== null && clusterRatio > 1.35);

  if (serialDetected) {
    warnings.push(
      'Statistically meaningful serial dependence or loss clustering detected; prefer Block Bootstrap over IID.'
    );
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_015',
    engineCode: 'ENG-015',
    engineName: 'Trade Dependence, Autocorrelation & Clustering Engine',
    status: 'CALCULATED',
    unit: 'Statistic / p-value',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Ljung-Box Q = n(n+2)Σ(ρ_k²/(n-k)); Wald-Wolfowitz Runs Z; Loss Cluster Ratio = P(L_t|L_{t-1})/P(L)',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      acfLags,
      ljungBoxQ: ljungBoxQ !== null ? roundTo(ljungBoxQ, 4) : null,
      ljungBoxPValue: ljungBoxPValue !== null ? roundTo(ljungBoxPValue, 6) : null,
      serialDependenceDetected: serialDetected,
      runsTestTotalRuns: runs,
      runsTestExpectedRuns: expRuns !== null ? roundTo(expRuns, 4) : null,
      runsTestZScore: runsZ !== null ? roundTo(runsZ, 4) : null,
      runsTestPValue: runsP !== null ? roundTo(runsP, 6) : null,
      lossClusterRatio: clusterRatio !== null ? roundTo(clusterRatio, 4) : null,
      empiricalLowerTailDependence20Pct: lowerTailDep !== null ? roundTo(lowerTailDep, 4) : null,
    },
  });
}
