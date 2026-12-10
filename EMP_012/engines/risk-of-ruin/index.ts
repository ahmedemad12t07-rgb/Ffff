/**
 * ENGINE 010 – Risk of Ruin Engine
 * Evaluates ruin probability across multiple capital thresholds (25%, 30%, 50%, 100%)
 * under baseline net returns and cost-stressed returns, plus analytical bound.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { decimalMean, roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine009MonteCarlo } from '../monte-carlo/index.ts';

export interface RiskOfRuinMetricsResult {
  sampleSize: number;
  initialCapital: number;
  horizonTrades: number;
  seed: number;
  analyticalGamblerRuinBound100Pct: number | null;
  baselineRuinCurve: Array<{ thresholdLossPct: number; probability: number; mcse: number }>;
  stressedCostRuinCurve: Array<{ thresholdLossPct: number; probability: number; mcse: number }>;
  ruinAt30Pct: number;
  ruinAt50Pct: number;
  ruinAt100Pct: number;
  medianMaxDrawdownPct: number;
  p95MaxDrawdownPct: number;
}

export function runEngine010RiskOfRuin(
  returns: number[],
  options: {
    initialCapital?: number;
    horizonTrades?: number;
    iterations?: number;
    seed?: number;
    slippageShockExtraPerTrade?: number;
  } = {}
): EngineOutputEnvelope<RiskOfRuinMetricsResult> {
  const n = returns.length;
  const initialCapital = options.initialCapital ?? 10_000;
  const horizonTrades = options.horizonTrades ?? Math.max(100, n);
  const iterations = options.iterations ?? 2000;
  const seed = options.seed ?? 42012;

  if (n === 0) {
    return buildEngineEnvelope({
      engineId: 'ENGINE_010',
      engineCode: 'ENG-010',
      engineName: 'Risk of Ruin Engine',
      status: 'BLOCKED',
      unit: 'Probability [0,1]',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Monte Carlo hitting-time barrier ruin + analytical Gambler Ruin bound',
      assumptions: [],
      edgeCasesTriggered: ['EMPTY_DATASET'],
      warnings: [],
      blockingReasons: ['EMPTY_SERIES'],
      seed,
      metrics: {
        sampleSize: 0,
        initialCapital,
        horizonTrades,
        seed,
        analyticalGamblerRuinBound100Pct: null,
        baselineRuinCurve: [],
        stressedCostRuinCurve: [],
        ruinAt30Pct: 0,
        ruinAt50Pct: 0,
        ruinAt100Pct: 0,
        medianMaxDrawdownPct: 0,
        p95MaxDrawdownPct: 0,
      },
    });
  }

  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const thresholds = [25, 30, 50, 75, 100];

  const baseMc = runEngine009MonteCarlo(returns, {
    mode: 'CIRCULAR_BLOCK_BOOTSTRAP',
    iterations,
    horizonTrades,
    seed,
    initialCapital,
    ruinThresholdsPct: thresholds,
    slippageShockExtraPerTrade: 0,
  });

  const meanAbsTrade = Math.abs(decimalMean(returns) ?? 0);
  const avgLossSize =
    returns.filter((r) => r < 0).length > 0
      ? returns.filter((r) => r < 0).reduce((a, b) => a + Math.abs(b), 0) /
        returns.filter((r) => r < 0).length
      : 0;
  const shockPerTrade =
    options.slippageShockExtraPerTrade ?? Math.max(meanAbsTrade * 0.25, avgLossSize * 0.05);

  const stressMc = runEngine009MonteCarlo(returns, {
    mode: 'CIRCULAR_BLOCK_BOOTSTRAP',
    iterations,
    horizonTrades,
    seed: seed + 101,
    initialCapital,
    ruinThresholdsPct: thresholds,
    slippageShockExtraPerTrade: shockPerTrade,
  });

  // Analytical unit-risk Gambler's Ruin approximation: ((1 - Edge)/(1 + Edge))^Units
  const wins = returns.filter((r) => r > 0);
  const losses = returns.filter((r) => r < 0);
  let analyticalBound: number | null = null;
  if (losses.length === 0) {
    analyticalBound = 0;
    edgeCases.push('ZERO_LOSSES_ZERO_RUIN');
  } else if (wins.length === 0) {
    analyticalBound = 1;
    edgeCases.push('ALL_LOSSES_CERTAIN_RUIN');
  } else {
    const pW = wins.length / n;
    const avgW = wins.reduce((a, b) => a + b, 0) / wins.length;
    const avgL = Math.abs(losses.reduce((a, b) => a + b, 0) / losses.length);
    const units = Math.max(1, initialCapital / avgL);
    const edge = pW * (avgW / avgL) - (1 - pW);
    if (edge <= 0) {
      analyticalBound = 1;
      warnings.push('Negative or zero mathematical edge yields theoretical asymptotic ruin probability = 1.0.');
    } else if (edge >= 1) {
      analyticalBound = 0;
    } else {
      analyticalBound = Math.pow((1 - edge) / (1 + edge), units);
    }
  }

  const getProb = (pct: number) =>
    baseMc.metrics.ruinProbabilities.find((r) => r.thresholdLossPct === pct)?.probability ?? 0;

  return buildEngineEnvelope({
    engineId: 'ENGINE_010',
    engineCode: 'ENG-010',
    engineName: 'Risk of Ruin Engine',
    status: 'CALCULATED',
    unit: 'Probability [0,1]',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Barrier hitting-time P(min_t Equity_t <= (1 - L)*Cap0) via block bootstrap + analytical bound ((1-e)/(1+e))^U',
    assumptions: [
      {
        key: 'UNIT_CONSISTENCY',
        description: 'Initial capital and trade PnL must share identical currency units (USC or USD).',
        satisfied: true,
        impactIfViolated: 'Cent-vs-USD mismatch distorts ruin barriers by 100x.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings: [...warnings, ...baseMc.warnings],
    blockingReasons: [],
    seed,
    metrics: {
      sampleSize: n,
      initialCapital,
      horizonTrades,
      seed,
      analyticalGamblerRuinBound100Pct: analyticalBound !== null ? roundTo(analyticalBound, 8) : null,
      baselineRuinCurve: baseMc.metrics.ruinProbabilities,
      stressedCostRuinCurve: stressMc.metrics.ruinProbabilities,
      ruinAt30Pct: getProb(30),
      ruinAt50Pct: getProb(50),
      ruinAt100Pct: getProb(100),
      medianMaxDrawdownPct: baseMc.metrics.maxDrawdownDistributionPct.median,
      p95MaxDrawdownPct: baseMc.metrics.maxDrawdownDistributionPct.p95,
    },
  });
}
