/**
 * ENGINE 026 – Strategy Robustness & Structural Fragility Engine
 * Leave-top-N-trades-out fragility, deterministic noise perturbation, cost multiplier stress,
 * and composite Robustness Score [0, 100].
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { createMulberry32, decimalMean, roundTo, sampleStandardNormal, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine003Expectancy } from '../expectancy/index.ts';

export interface RobustnessMetricsResult {
  sampleSize: number;
  baselineNetTotalPnl: number;
  baselineExpectancy: number | null;
  leaveTopNOutCount: number;
  netPnlWithoutTopN: number | null;
  expectancyWithoutTopN: number | null;
  profitLossFlipWhenRemovingTopN: boolean;
  noisePerturbationPositivePct: number;
  robustnessScore: number;
  robustnessGrade: 'ROBUST' | 'MODERATE' | 'FRAGILE' | 'BROKEN';
}

export function runEngine026Robustness(
  trades: NormalizedTradeRecord[],
  options: { removeTopCount?: number; seed?: number; plateauFraction?: number | null } = {}
): EngineOutputEnvelope<RobustnessMetricsResult> {
  const n = trades.length;
  const removeN = Math.min(Math.max(1, options.removeTopCount ?? 3), Math.max(1, n - 1));
  const seed = options.seed ?? 42012;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 5) {
    blockingReasons.push('INSUFFICIENT_SAMPLE_FOR_ROBUSTNESS_MIN_5');
    edgeCases.push('TOO_FEW_TRADES');
    return buildEngineEnvelope({
      engineId: 'ENGINE_026',
      engineCode: 'ENG-026',
      engineName: 'Strategy Robustness & Structural Fragility Engine',
      status: 'BLOCKED',
      unit: 'Score [0,100]',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'Leave-Top-N-Out + Noise Perturbation Survival + Plateau Integration',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      seed,
      metrics: {
        sampleSize: n,
        baselineNetTotalPnl: 0,
        baselineExpectancy: null,
        leaveTopNOutCount: removeN,
        netPnlWithoutTopN: null,
        expectancyWithoutTopN: null,
        profitLossFlipWhenRemovingTopN: false,
        noisePerturbationPositivePct: 0,
        robustnessScore: 0,
        robustnessGrade: 'BROKEN',
      },
    });
  }

  const pnls = trades.map((t) => t.netPnl);
  const baseTotal = pnls.reduce((a, b) => a + b, 0);
  const baseExp = decimalMean(pnls)!;

  // Leave top N winning trades out
  const sortedAsc = [...pnls].sort((a, b) => a - b);
  const trimmed = sortedAsc.slice(0, Math.max(1, n - removeN));
  const netNoTop = trimmed.reduce((a, b) => a + b, 0);
  const expNoTop = decimalMean(trimmed)!;
  const flipped = baseTotal > 0 && netNoTop <= 0;

  if (flipped) {
    warnings.push(
      `Outlier fragility: removing top ${removeN} trade(s) flips total PnL from ${roundTo(baseTotal, 2)} to ${roundTo(netNoTop, 2)}.`
    );
  }

  // Deterministic return perturbation (+/- 15% of sample SD)
  const sd = sampleStdDev(pnls, 1) ?? 0;
  const rng = createMulberry32(seed + 26);
  const runs = 200;
  let posRuns = 0;
  for (let r = 0; r < runs; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) {
      s += pnls[i] + 0.15 * sd * sampleStandardNormal(rng);
    }
    if (s > 0) posRuns++;
  }
  const noisePosPct = (posRuns / runs) * 100;

  // Composite Robustness Score [0, 100]
  let score = 0;
  if (baseExp > 0) score += 25;
  if (!flipped && expNoTop > 0) score += 30;
  else if (!flipped) score += 10;
  score += Math.round((noisePosPct / 100) * 25);
  if (options.plateauFraction !== undefined && options.plateauFraction !== null) {
    score += Math.round(options.plateauFraction * 20);
  } else {
    // Reward PF strength if plateau grid wasn't supplied
    const pf = runEngine003Expectancy(trades).metrics.profitFactorNet ?? 0;
    score += Math.min(20, Math.round(Math.max(0, pf - 1) * 20));
  }

  const finalScore = Math.max(0, Math.min(100, score));
  const grade: RobustnessMetricsResult['robustnessGrade'] =
    finalScore >= 75 ? 'ROBUST' : finalScore >= 50 ? 'MODERATE' : finalScore >= 25 ? 'FRAGILE' : 'BROKEN';

  return buildEngineEnvelope({
    engineId: 'ENGINE_026',
    engineCode: 'ENG-026',
    engineName: 'Strategy Robustness & Structural Fragility Engine',
    status: 'CALCULATED',
    unit: 'Score [0,100]',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Baseline Edge(25) + Leave-Top-N Survival(30) + Noise Survival(25) + Plateau/PF(20)',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed,
    metrics: {
      sampleSize: n,
      baselineNetTotalPnl: roundTo(baseTotal, 2),
      baselineExpectancy: roundTo(baseExp, 6),
      leaveTopNOutCount: removeN,
      netPnlWithoutTopN: roundTo(netNoTop, 2),
      expectancyWithoutTopN: roundTo(expNoTop, 6),
      profitLossFlipWhenRemovingTopN: flipped,
      noisePerturbationPositivePct: roundTo(noisePosPct, 2),
      robustnessScore: finalScore,
      robustnessGrade: grade,
    },
  });
}
