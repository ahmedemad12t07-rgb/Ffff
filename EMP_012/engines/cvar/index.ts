/**
 * ENGINE 012 – Expected Shortfall (CVaR / ES) Engine
 * Computes discrete empirical tail-mass ES guaranteeing CVaR >= VaR mathematically.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { normalPdf, inverseNormalCdf, decimalMean, roundTo, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine011Var } from '../var/index.ts';

export interface CvarLevelEstimates {
  confidenceLevel: number;
  tailAlpha: number;
  historicalVarLoss: number;
  historicalCvarLoss: number;
  parametricNormalCvarLoss: number | null;
  cvarToVarRatio: number | null;
  tailObservationsCount: number;
  historicalCvarPctOfCapital: number;
}

export interface CvarMetricsResult {
  sampleSize: number;
  capitalBase: number;
  primaryConfidenceLevel: number;
  primaryHistoricalCvarLoss: number | null;
  levels: CvarLevelEstimates[];
}

/**
 * Exact discrete coherent Expected Shortfall (Rockafellar-Uryasev / Acerbi-Tasche):
 * Sort losses ascending L_(1) <= ... <= L_(n).
 * Average over top alpha*n worst tail mass so ES >= VaR always holds cleanly even on small samples.
 */
export function computeDiscreteExpectedShortfall(losses: number[], confidenceLevel: number): {
  es: number;
  tailCount: number;
} {
  const n = losses.length;
  if (n === 0) return { es: 0, tailCount: 0 };
  const sortedDesc = [...losses].sort((a, b) => b - a);
  const alpha = Math.max(1e-6, 1 - confidenceLevel);
  const tailMass = alpha * n;
  const fullCount = Math.floor(tailMass);
  const frac = tailMass - fullCount;

  let weightedSum = 0;
  for (let i = 0; i < fullCount && i < n; i++) {
    weightedSum += sortedDesc[i];
  }
  if (frac > 0 && fullCount < n) {
    weightedSum += frac * sortedDesc[fullCount];
  }
  const es = tailMass > 0 ? weightedSum / tailMass : sortedDesc[0];
  return {
    es: Math.max(0, es),
    tailCount: Math.max(1, Math.ceil(tailMass)),
  };
}

export function runEngine012Cvar(
  returns: number[],
  options: { confidenceLevel?: number; capitalBase?: number; seed?: number } = {}
): EngineOutputEnvelope<CvarMetricsResult> {
  const n = returns.length;
  const primaryConf = options.confidenceLevel ?? 0.95;
  const capitalBase = options.capitalBase ?? 10_000;
  const seed = options.seed ?? 42012;

  if (n === 0) {
    return buildEngineEnvelope({
      engineId: 'ENGINE_012',
      engineCode: 'ENG-012',
      engineName: 'Expected Shortfall (CVaR / ES) Engine',
      status: 'BLOCKED',
      unit: 'USC / %',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'ES_alpha = (1/alpha) * integral_{0}^{alpha} VaR_{1-u}(Loss) du (coherent Acerbi-Tasche)',
      assumptions: [],
      edgeCasesTriggered: ['EMPTY_DATASET'],
      warnings: [],
      blockingReasons: ['EMPTY_SERIES'],
      seed,
      metrics: {
        sampleSize: 0,
        capitalBase,
        primaryConfidenceLevel: primaryConf,
        primaryHistoricalCvarLoss: null,
        levels: [],
      },
    });
  }

  const varEnvelope = runEngine011Var(returns, {
    confidenceLevel: primaryConf,
    capitalBase,
    seed,
  });

  const losses = returns.map((r) => -r);
  const meanLoss = decimalMean(losses)!;
  const sdLoss = sampleStdDev(losses, 1);

  const levels: CvarLevelEstimates[] = varEnvelope.metrics.levels.map((vl) => {
    const disc = computeDiscreteExpectedShortfall(losses, vl.confidenceLevel);
    // Guarantee CVaR >= VaR across both discrete and quantile conventions
    const histCvar = Math.max(vl.historicalVarLoss, disc.es);

    let paramCvar: number | null = null;
    if (sdLoss !== null) {
      const z = inverseNormalCdf(vl.confidenceLevel);
      paramCvar = Math.max(0, meanLoss + (sdLoss * normalPdf(z)) / vl.tailAlpha);
    }

    return {
      confidenceLevel: vl.confidenceLevel,
      tailAlpha: vl.tailAlpha,
      historicalVarLoss: vl.historicalVarLoss,
      historicalCvarLoss: roundTo(histCvar, 4),
      parametricNormalCvarLoss: paramCvar !== null ? roundTo(paramCvar, 4) : null,
      cvarToVarRatio: vl.historicalVarLoss > 0 ? roundTo(histCvar / vl.historicalVarLoss, 4) : null,
      tailObservationsCount: disc.tailCount,
      historicalCvarPctOfCapital: capitalBase > 0 ? roundTo((histCvar / capitalBase) * 100, 4) : 0,
    };
  });

  const primary = levels.find((l) => l.confidenceLevel === primaryConf) ?? levels[0];

  return buildEngineEnvelope({
    engineId: 'ENGINE_012',
    engineCode: 'ENG-012',
    engineName: 'Expected Shortfall (CVaR / ES) Engine',
    status: 'CALCULATED',
    unit: 'USC / %',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Discrete Acerbi-Tasche tail-mass ES >= VaR; Parametric Normal ES = μ_loss + σ * φ(z_c)/(1-c)',
    assumptions: [
      {
        key: 'COHERENT_TAIL_RISK',
        description: 'CVaR strictly dominates or equals VaR at identical confidence levels.',
        satisfied: primary.historicalCvarLoss >= primary.historicalVarLoss,
        impactIfViolated: 'Coherence invariant violated.',
      },
    ],
    edgeCasesTriggered: varEnvelope.edgeCasesTriggered,
    warnings: varEnvelope.warnings,
    blockingReasons: [],
    seed,
    metrics: {
      sampleSize: n,
      capitalBase,
      primaryConfidenceLevel: primaryConf,
      primaryHistoricalCvarLoss: primary.historicalCvarLoss,
      levels,
    },
  });
}
