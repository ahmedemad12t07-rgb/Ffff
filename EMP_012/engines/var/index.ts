/**
 * ENGINE 011 – Value at Risk (VaR) Engine
 * Historical Empirical, Parametric Normal, Cornish-Fisher Non-Normal, & Monte Carlo VaR.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import {
  cornishFisherZ,
  createMulberry32,
  decimalMean,
  inverseNormalCdf,
  quantileLinear,
  roundTo,
  sampleStdDev,
  skewnessAndExcessKurtosis,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface VarLevelEstimates {
  confidenceLevel: number;
  tailAlpha: number;
  historicalVarLoss: number;
  parametricNormalVarLoss: number | null;
  cornishFisherVarLoss: number | null;
  monteCarloVarLoss: number;
  historicalVarPctOfCapital: number;
}

export interface VarMetricsResult {
  sampleSize: number;
  capitalBase: number;
  seed: number;
  levels: VarLevelEstimates[];
  primaryConfidenceLevel: number;
  primaryHistoricalVarLoss: number | null;
  primaryCornishFisherVarLoss: number | null;
}

export function runEngine011Var(
  returns: number[],
  options: { confidenceLevel?: number; capitalBase?: number; seed?: number; simulationIterations?: number } = {}
): EngineOutputEnvelope<VarMetricsResult> {
  const n = returns.length;
  const primaryConf = options.confidenceLevel ?? 0.95;
  const capitalBase = options.capitalBase ?? 10_000;
  const seed = options.seed ?? 42012;
  const simCount = options.simulationIterations ?? 2000;

  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_011',
      engineCode: 'ENG-011',
      engineName: 'Value at Risk (VaR) Engine',
      status: 'BLOCKED',
      unit: 'USC / %',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Loss_t = max(0, -PnL_t); Historical Q_{1-alpha}; Parametric Normal & Cornish-Fisher',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      seed,
      metrics: {
        sampleSize: 0,
        capitalBase,
        seed,
        levels: [],
        primaryConfidenceLevel: primaryConf,
        primaryHistoricalVarLoss: null,
        primaryCornishFisherVarLoss: null,
      },
    });
  }

  if (n < 20) {
    warnings.push(`Small sample n=${n}: 99% VaR tail estimation relies on few observations.`);
  }

  // Positive loss convention: loss = -return (so loss > 0 means losing trade)
  const losses = returns.map((r) => -r);
  const meanLoss = decimalMean(losses)!;
  const sdLoss = sampleStdDev(losses, 1);
  const moments = skewnessAndExcessKurtosis(returns);

  const rng = createMulberry32(seed + 11);
  const mcLosses = new Array<number>(simCount);
  for (let i = 0; i < simCount; i++) {
    mcLosses[i] = losses[Math.floor(rng() * n)];
  }

  const confSet = Array.from(new Set([primaryConf, 0.95, 0.99, 0.995])).sort((a, b) => a - b);
  const levels: VarLevelEstimates[] = confSet.map((conf) => {
    const alpha = 1 - conf;
    const histVarRaw = quantileLinear(losses, conf) ?? 0;
    const histVar = Math.max(0, histVarRaw);
    const mcVar = Math.max(0, quantileLinear(mcLosses, conf) ?? 0);

    let paramVar: number | null = null;
    let cfVar: number | null = null;
    if (sdLoss !== null && sdLoss >= 0) {
      const z = inverseNormalCdf(conf);
      paramVar = Math.max(0, meanLoss + z * sdLoss);
      if (moments.skewness !== null && moments.excessKurtosis !== null) {
        // Losses have negated skewness relative to returns
        const zCf = cornishFisherZ(z, -moments.skewness, moments.excessKurtosis);
        cfVar = Math.max(0, meanLoss + zCf * sdLoss);
      }
    }

    return {
      confidenceLevel: conf,
      tailAlpha: roundTo(alpha, 4),
      historicalVarLoss: roundTo(histVar, 4),
      parametricNormalVarLoss: paramVar !== null ? roundTo(paramVar, 4) : null,
      cornishFisherVarLoss: cfVar !== null ? roundTo(cfVar, 4) : null,
      monteCarloVarLoss: roundTo(mcVar, 4),
      historicalVarPctOfCapital: capitalBase > 0 ? roundTo((histVar / capitalBase) * 100, 4) : 0,
    };
  });

  const primary = levels.find((l) => l.confidenceLevel === primaryConf) ?? levels[0];

  return buildEngineEnvelope({
    engineId: 'ENGINE_011',
    engineCode: 'ENG-011',
    engineName: 'Value at Risk (VaR) Engine',
    status: 'CALCULATED',
    unit: 'USC / %',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Loss = -PnL; HistVaR_c = Q_c(Loss); ParamVaR_c = μ_loss + z_c * σ; CornishFisher adjusts for skewness & excess kurtosis',
    assumptions: [
      {
        key: 'NON_SUBADDITIVE_WARNING',
        description: 'VaR is not coherent for fat tails; inspect ENG-012 (CVaR/ES) alongside VaR.',
        satisfied: true,
        impactIfViolated: 'Tail severity beyond VaR cutoff hidden if CVaR ignored.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed,
    metrics: {
      sampleSize: n,
      capitalBase,
      seed,
      levels,
      primaryConfidenceLevel: primaryConf,
      primaryHistoricalVarLoss: primary.historicalVarLoss,
      primaryCornishFisherVarLoss: primary.cornishFisherVarLoss,
    },
  });
}
