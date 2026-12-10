/**
 * ENGINE 008 – Consecutive Winning Streak & Streak Probability Engine
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { createMulberry32, roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { exactIidMaxStreakAtLeastK } from '../losing-streak/index.ts';

export interface WinningStreakMetricsResult {
  sampleSize: number;
  observedMaxWinningStreak: number;
  observedAverageWinningStreak: number | null;
  observedWinningStreakCount: number;
  winProbability: number | null;
  conditionalWinAfterWinProb: number | null;
  conditionalWinAfterLossProb: number | null;
  horizonTradesEvaluated: number;
  streakProbabilities: Array<{
    streakLength: number;
    exactIidProbabilityHorizon: number;
    markovDependenceProbabilityHorizon: number | null;
  }>;
}

export function runEngine008WinningStreak(
  returns: number[],
  options: { horizonTrades?: number; seed?: number; maxK?: number } = {}
): EngineOutputEnvelope<WinningStreakMetricsResult> {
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
      engineId: 'ENGINE_008',
      engineCode: 'ENG-008',
      engineName: 'Consecutive Winning Streak & Streak Probability Engine',
      status: 'BLOCKED',
      unit: 'Count / Probability',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Exact IID DP P(max_win_run >= k in N trials) + Markov win-clustering simulation',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        observedMaxWinningStreak: 0,
        observedAverageWinningStreak: null,
        observedWinningStreakCount: 0,
        winProbability: null,
        conditionalWinAfterWinProb: null,
        conditionalWinAfterLossProb: null,
        horizonTradesEvaluated: horizon,
        streakProbabilities: [],
      },
    });
  }

  const streaks: number[] = [];
  let cur = 0;
  for (const r of returns) {
    if (r > 0) {
      cur++;
    } else if (cur > 0) {
      streaks.push(cur);
      cur = 0;
    }
  }
  if (cur > 0) streaks.push(cur);

  const observedMax = streaks.length > 0 ? Math.max(...streaks) : 0;
  const avgStreak = streaks.length > 0 ? streaks.reduce((a, b) => a + b, 0) / streaks.length : null;
  const winCount = returns.filter((r) => r > 0).length;
  const winProb = winCount / n;

  let afterWinTotal = 0;
  let afterWinIsWin = 0;
  let afterNonWinTotal = 0;
  let afterNonWinIsWin = 0;
  for (let i = 1; i < n; i++) {
    const prevWin = returns[i - 1] > 0;
    const curWin = returns[i] > 0;
    if (prevWin) {
      afterWinTotal++;
      if (curWin) afterWinIsWin++;
    } else {
      afterNonWinTotal++;
      if (curWin) afterNonWinIsWin++;
    }
  }

  const pWinGivenWin = afterWinTotal > 0 ? afterWinIsWin / afterWinTotal : null;
  const pWinGivenLoss = afterNonWinTotal > 0 ? afterNonWinIsWin / afterNonWinTotal : null;

  const markovCounts = new Array<number>(maxK + 1).fill(0);
  const mcRuns = 1000;
  const hasMarkov = pWinGivenWin !== null && pWinGivenLoss !== null;
  if (hasMarkov) {
    const rng = createMulberry32(seed + 8);
    for (let sim = 0; sim < mcRuns; sim++) {
      let inWin = rng() < winProb;
      let run = inWin ? 1 : 0;
      let simMax = run;
      for (let t = 1; t < horizon; t++) {
        const pNext = inWin ? pWinGivenWin! : pWinGivenLoss!;
        inWin = rng() < pNext;
        run = inWin ? run + 1 : 0;
        if (run > simMax) simMax = run;
      }
      for (let k = 1; k <= maxK; k++) {
        if (simMax >= k) markovCounts[k]++;
      }
    }
  }

  const streakProbabilities: WinningStreakMetricsResult['streakProbabilities'] = [];
  for (let k = 1; k <= maxK; k++) {
    streakProbabilities.push({
      streakLength: k,
      exactIidProbabilityHorizon: roundTo(exactIidMaxStreakAtLeastK(horizon, winProb, k), 6),
      markovDependenceProbabilityHorizon: hasMarkov ? roundTo(markovCounts[k] / mcRuns, 6) : null,
    });
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_008',
    engineCode: 'ENG-008',
    engineName: 'Consecutive Winning Streak & Streak Probability Engine',
    status: 'CALCULATED',
    unit: 'Count / Probability',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Exact IID DP P(max_win_run >= k in N trials) + Markov conditional win-streak simulation',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    seed,
    metrics: {
      sampleSize: n,
      observedMaxWinningStreak: observedMax,
      observedAverageWinningStreak: avgStreak !== null ? roundTo(avgStreak, 4) : null,
      observedWinningStreakCount: streaks.length,
      winProbability: roundTo(winProb, 6),
      conditionalWinAfterWinProb: pWinGivenWin !== null ? roundTo(pWinGivenWin, 6) : null,
      conditionalWinAfterLossProb: pWinGivenLoss !== null ? roundTo(pWinGivenLoss, 6) : null,
      horizonTradesEvaluated: horizon,
      streakProbabilities,
    },
  });
}
