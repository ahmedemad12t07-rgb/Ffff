/**
 * ENGINE 007 – Consecutive Losing Streak & Streak Probability Engine
 * Computes historical streak distribution, exact IID DP probability,
 * and Markov dependence-adjusted streak simulation.
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { createMulberry32, roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface StreakLevelProbability {
  streakLength: number;
  exactIidProbabilityHorizon: number;
  markovDependenceProbabilityHorizon: number | null;
  expectedOccurrencesInHorizon: number;
}

export interface LosingStreakMetricsResult {
  sampleSize: number;
  observedMaxLosingStreak: number;
  observedAverageLosingStreak: number | null;
  observedLosingStreakCount: number;
  lossProbability: number | null;
  conditionalLossAfterLossProb: number | null;
  conditionalLossAfterWinProb: number | null;
  dependenceDelta: number | null;
  horizonTradesEvaluated: number;
  streakProbabilities: StreakLevelProbability[];
}

/**
 * Exact probability of experiencing AT LEAST ONE consecutive run of length >= k
 * of event with probability q across N independent trials via DP.
 */
export function exactIidMaxStreakAtLeastK(nTrials: number, q: number, k: number): number {
  if (k <= 0) return 1;
  if (nTrials < k || q <= 0) return 0;
  if (q >= 1) return 1;

  // dp[r] = probability of NOT having reached streak k yet and ending with current run length r (0 <= r < k)
  let dp = new Float64Array(k);
  dp[0] = 1.0;

  for (let t = 0; t < nTrials; t++) {
    const next = new Float64Array(k);
    let stayZero = 0;
    for (let r = 0; r < k; r++) {
      const prob = dp[r];
      if (prob === 0) continue;
      stayZero += prob * (1 - q);
      if (r + 1 < k) {
        next[r + 1] += prob * q;
      }
      // if r + 1 === k, path enters absorbing "streak >= k reached" state
    }
    next[0] += stayZero;
    dp = next;
  }

  let probNoStreak = 0;
  for (let r = 0; r < k; r++) probNoStreak += dp[r];
  return Math.max(0, Math.min(1, 1 - probNoStreak));
}

export function runEngine007LosingStreak(
  returns: number[],
  options: { horizonTrades?: number; seed?: number; maxK?: number } = {}
): EngineOutputEnvelope<LosingStreakMetricsResult> {
  const n = returns.length;
  const horizon = options.horizonTrades ?? Math.max(100, n);
  const seed = options.seed ?? 42012;
  const maxK = Math.min(15, options.maxK ?? 10);

  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_SERIES');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_007',
      engineCode: 'ENG-007',
      engineName: 'Consecutive Losing Streak & Streak Probability Engine',
      status: 'BLOCKED',
      unit: 'Count / Probability',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Exact IID DP recurrence + 1st-order Markov transition matrix P(Loss_t | Loss_{t-1})',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        observedMaxLosingStreak: 0,
        observedAverageLosingStreak: null,
        observedLosingStreakCount: 0,
        lossProbability: null,
        conditionalLossAfterLossProb: null,
        conditionalLossAfterWinProb: null,
        dependenceDelta: null,
        horizonTradesEvaluated: horizon,
        streakProbabilities: [],
      },
    });
  }

  const streaks: number[] = [];
  let cur = 0;
  for (const r of returns) {
    if (r < 0) {
      cur++;
    } else if (cur > 0) {
      streaks.push(cur);
      cur = 0;
    }
  }
  if (cur > 0) streaks.push(cur);

  const observedMax = streaks.length > 0 ? Math.max(...streaks) : 0;
  const avgStreak = streaks.length > 0 ? streaks.reduce((a, b) => a + b, 0) / streaks.length : null;
  const lossCount = returns.filter((r) => r < 0).length;
  const lossProb = lossCount / n;

  // Estimate 1st-order Markov transitions: P(Loss | Loss) and P(Loss | Non-Loss)
  let afterLossTotal = 0;
  let afterLossIsLoss = 0;
  let afterNonLossTotal = 0;
  let afterNonLossIsLoss = 0;
  for (let i = 1; i < n; i++) {
    const prevLoss = returns[i - 1] < 0;
    const curLoss = returns[i] < 0;
    if (prevLoss) {
      afterLossTotal++;
      if (curLoss) afterLossIsLoss++;
    } else {
      afterNonLossTotal++;
      if (curLoss) afterNonLossIsLoss++;
    }
  }

  const pLossGivenLoss = afterLossTotal > 0 ? afterLossIsLoss / afterLossTotal : null;
  const pLossGivenWin = afterNonLossTotal > 0 ? afterNonLossIsLoss / afterNonLossTotal : null;
  const dependenceDelta =
    pLossGivenLoss !== null && pLossGivenWin !== null ? pLossGivenLoss - pLossGivenWin : null;

  if (dependenceDelta !== null && Math.abs(dependenceDelta) > 0.1) {
    warnings.push(
      `Serial streak dependence detected: P(Loss|Loss)=${roundTo(pLossGivenLoss!, 3)} vs P(Loss|Win)=${roundTo(pLossGivenWin!, 3)}.`
    );
  }
  if (lossCount === 0) {
    edgeCases.push('ZERO_LOSSES');
  }

  // Deterministic Markov simulation (1000 paths) when transitions exist
  const markovCounts = new Array<number>(maxK + 1).fill(0);
  const mcRuns = 1000;
  const hasMarkov = pLossGivenLoss !== null && pLossGivenWin !== null;
  if (hasMarkov) {
    const rng = createMulberry32(seed + 7);
    for (let sim = 0; sim < mcRuns; sim++) {
      let inLoss = rng() < lossProb;
      let run = inLoss ? 1 : 0;
      let simMax = run;
      for (let t = 1; t < horizon; t++) {
        const pNext = inLoss ? pLossGivenLoss! : pLossGivenWin!;
        inLoss = rng() < pNext;
        run = inLoss ? run + 1 : 0;
        if (run > simMax) simMax = run;
      }
      for (let k = 1; k <= maxK; k++) {
        if (simMax >= k) markovCounts[k]++;
      }
    }
  }

  const streakProbabilities: StreakLevelProbability[] = [];
  for (let k = 1; k <= maxK; k++) {
    const exactProb = exactIidMaxStreakAtLeastK(horizon, lossProb, k);
    const expectedOcc = horizon * Math.pow(lossProb, k) * (1 - lossProb);
    streakProbabilities.push({
      streakLength: k,
      exactIidProbabilityHorizon: roundTo(exactProb, 6),
      markovDependenceProbabilityHorizon: hasMarkov ? roundTo(markovCounts[k] / mcRuns, 6) : null,
      expectedOccurrencesInHorizon: roundTo(Math.max(0, expectedOcc), 4),
    });
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_007',
    engineCode: 'ENG-007',
    engineName: 'Consecutive Losing Streak & Streak Probability Engine',
    status: 'CALCULATED',
    unit: 'Count / Probability',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Exact DP P(max_loss_run >= k in N IID trials) + 1st-order Markov transition simulation seeded by Mulberry32',
    assumptions: [
      {
        key: 'DEPENDENCE_ADJUSTED',
        description: 'Reports both IID exact probability and Markov dependence-adjusted estimate.',
        satisfied: true,
        impactIfViolated: 'IID underestimates streak risk when losses cluster.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed,
    metrics: {
      sampleSize: n,
      observedMaxLosingStreak: observedMax,
      observedAverageLosingStreak: avgStreak !== null ? roundTo(avgStreak, 4) : null,
      observedLosingStreakCount: streaks.length,
      lossProbability: roundTo(lossProb, 6),
      conditionalLossAfterLossProb: pLossGivenLoss !== null ? roundTo(pLossGivenLoss, 6) : null,
      conditionalLossAfterWinProb: pLossGivenWin !== null ? roundTo(pLossGivenWin, 6) : null,
      dependenceDelta: dependenceDelta !== null ? roundTo(dependenceDelta, 6) : null,
      horizonTradesEvaluated: horizon,
      streakProbabilities,
    },
  });
}
