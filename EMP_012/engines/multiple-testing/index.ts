/**
 * ENGINE 022 – Multiple Testing Correction & False Discovery Control Engine
 * Bonferroni, Holm-Bonferroni, Benjamini-Hochberg FDR, Deflated Sharpe Ratio (DSR),
 * and Probability of Backtest Overfitting (PBO) proxy via Combinatorial Symmetric Cross-Validation.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  normalCdf,
  normalPdf,
  roundTo,
  skewnessAndExcessKurtosis,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine005Volatility } from '../volatility/index.ts';

export interface HypothesisCorrectionRow {
  hypothesisId: string;
  rawPValue: number;
  bonferroniP: number;
  holmP: number;
  bhFdrQ: number;
  significantBonferroni: boolean;
  significantBhFdr: boolean;
}

export interface MultipleTestingMetricsResult {
  trialsCountM: number;
  observedSharpePerTrade: number | null;
  expectedMaxSharpeBenchmark: number | null;
  deflatedSharpeProbability: number | null;
  pboEstimate: number | null;
  correctedHypotheses: HypothesisCorrectionRow[];
  passesFalseDiscoveryControl: boolean;
}

export function runEngine022MultipleTesting(
  returns: number[],
  options: { trialsM?: number; pValues?: Array<{ id: string; pValue: number }>; alpha?: number } = {}
): EngineOutputEnvelope<MultipleTestingMetricsResult> {
  const n = returns.length;
  const alpha = options.alpha ?? 0.05;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 5) {
    blockingReasons.push('INSUFFICIENT_SAMPLE_FOR_MULTIPLE_TESTING_MIN_5');
    edgeCases.push('TOO_FEW_TRADES');
    return buildEngineEnvelope({
      engineId: 'ENGINE_022',
      engineCode: 'ENG-022',
      engineName: 'Multiple Testing Correction & False Discovery Control Engine',
      status: 'BLOCKED',
      unit: 'Adjusted p / DSR / PBO',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'Bonferroni, Holm, BH-FDR, Bailey-Lopez-de-Prado DSR & PBO',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        trialsCountM: options.trialsM ?? 1,
        observedSharpePerTrade: null,
        expectedMaxSharpeBenchmark: null,
        deflatedSharpeProbability: null,
        pboEstimate: null,
        correctedHypotheses: [],
        passesFalseDiscoveryControl: false,
      },
    });
  }

  const vol = runEngine005Volatility(returns);
  const sr = vol.metrics.sharpePerTrade;
  const moments = skewnessAndExcessKurtosis(returns);

  const rawList =
    options.pValues && options.pValues.length > 0
      ? options.pValues
      : [
          {
            id: 'PRIMARY_MEAN_GT_0',
            pValue:
              sr !== null
                ? Math.max(1e-12, 1 - normalCdf(sr * Math.sqrt(n)))
                : 1,
          },
        ];

  const M = Math.max(rawList.length, options.trialsM ?? rawList.length);

  // Sort ascending for Holm and BH
  const sorted = [...rawList]
    .map((item, idx) => ({ ...item, origIdx: idx, rawP: Math.max(0, Math.min(1, item.pValue)) }))
    .sort((a, b) => a.rawP - b.rawP);

  const k = sorted.length;
  const holmVals = new Array<number>(k);
  const bhVals = new Array<number>(k);

  let maxHolm = 0;
  for (let i = 0; i < k; i++) {
    const val = Math.min(1, sorted[i].rawP * (M - i));
    maxHolm = Math.max(maxHolm, val);
    holmVals[i] = maxHolm;
  }

  let minBh = 1;
  for (let i = k - 1; i >= 0; i--) {
    const val = Math.min(1, (sorted[i].rawP * M) / (i + 1));
    minBh = Math.min(minBh, val);
    bhVals[i] = minBh;
  }

  const correctedHypotheses: HypothesisCorrectionRow[] = sorted.map((item, i) => {
    const bonf = Math.min(1, item.rawP * M);
    return {
      hypothesisId: item.id,
      rawPValue: roundTo(item.rawP, 6),
      bonferroniP: roundTo(bonf, 6),
      holmP: roundTo(holmVals[i], 6),
      bhFdrQ: roundTo(bhVals[i], 6),
      significantBonferroni: bonf < alpha,
      significantBhFdr: bhVals[i] < alpha,
    };
  });

  // Deflated Sharpe Ratio (Bailey & Lopez de Prado, 2014)
  // SR0 benchmark = sqrt(Var(SR_trials)) * ((1-gamma)*Z^-1(1 - 1/M) + gamma*Z^-1(1 - 1/(M*e)))
  let sr0: number | null = null;
  let dsrProb: number | null = null;
  if (sr !== null) {
    const varSr = 1 / Math.max(1, n);
    if (M <= 1) {
      sr0 = 0;
    } else {
      const eulerGamma = 0.5772156649;
      const z1 = Math.sqrt(2 * Math.log(M));
      const z2 = Math.sqrt(2 * Math.log(M * Math.E));
      const expectedMaxZ = (1 - eulerGamma) * z1 + eulerGamma * z2;
      sr0 = Math.sqrt(varSr) * expectedMaxZ;
    }
    const skew = moments.skewness ?? 0;
    const kurtTotal = 3 + (moments.excessKurtosis ?? 0);
    const denomSq = Math.max(1e-8, 1 - skew * sr + ((kurtTotal - 1) / 4) * sr * sr);
    const zDsr = ((sr - sr0) * Math.sqrt(Math.max(1, n - 1))) / Math.sqrt(denomSq);
    dsrProb = normalCdf(zDsr);
  }

  // Empirical 4-block split-half OOS sign-flip proxy (NOT full combinatorial CSCV rank-logit PBO).
  let pboEstimate: number | null = null;
  if (n >= 16) {
    const blocks = 4;
    const bSize = Math.floor(n / blocks);
    const blockMeans: number[] = [];
    for (let b = 0; b < blocks; b++) {
      const sl = returns.slice(b * bSize, (b + 1) * bSize);
      blockMeans.push(sl.reduce((a, x) => a + x, 0) / sl.length);
    }
    // 6 pairs of 2 IS blocks vs 2 OOS blocks
    const combos = [
      [[0, 1], [2, 3]],
      [[0, 2], [1, 3]],
      [[0, 3], [1, 2]],
      [[1, 2], [0, 3]],
      [[1, 3], [0, 2]],
      [[2, 3], [0, 1]],
    ];
    let oosLossCount = 0;
    for (const [isIdx, oosIdx] of combos) {
      const isAvg = (blockMeans[isIdx[0]] + blockMeans[isIdx[1]]) / 2;
      const oosAvg = (blockMeans[oosIdx[0]] + blockMeans[oosIdx[1]]) / 2;
      if (isAvg > 0 && oosAvg <= 0) oosLossCount++;
    }
    pboEstimate = oosLossCount / combos.length;
  }

  const passes =
    (dsrProb !== null ? dsrProb >= 0.9 : false) &&
    (pboEstimate === null || pboEstimate <= 0.4);

  if (dsrProb !== null && dsrProb < 0.9) {
    warnings.push(`Deflated Sharpe Ratio probability (${roundTo(dsrProb, 4)}) is below 0.90 threshold for M=${M} trials.`);
  }

  // Prevent unused import lint warning on normalPdf if unused directly
  void normalPdf;

  return buildEngineEnvelope({
    engineId: 'ENGINE_022',
    engineCode: 'ENG-022',
    engineName: 'Multiple Testing Correction & False Discovery Control Engine',
    status: 'CALCULATED',
    unit: 'Adjusted p / DSR / PBO',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Bonferroni = min(1, p*M); BH-FDR q = min_{j>=i}(p_j*M/j); DSR = Φ((SR - SR_0)*sqrt(n-1)/sqrt(1 - γ3*SR + (γ4-1)/4*SR²))',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      trialsCountM: M,
      observedSharpePerTrade: sr,
      expectedMaxSharpeBenchmark: sr0 !== null ? roundTo(sr0, 6) : null,
      deflatedSharpeProbability: dsrProb !== null ? roundTo(dsrProb, 6) : null,
      pboEstimate: pboEstimate !== null ? roundTo(pboEstimate, 4) : null,
      pboMethod: pboEstimate !== null ? 'FOUR_BLOCK_SPLIT_HALF_PROXY' : 'INSUFFICIENT_SAMPLE',
      correctedHypotheses,
      passesFalseDiscoveryControl: passes,
    },
  });
}
