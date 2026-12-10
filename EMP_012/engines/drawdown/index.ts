/**
 * ENGINE 006 – Drawdown Depth, Duration & Recovery Engine
 */
import type { EngineOutputEnvelope } from '../../types/index.ts';
import { roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface DrawdownEpisode {
  episodeIndex: number;
  peakIndex: number;
  troughIndex: number;
  recoveryIndex: number | null;
  peakEquity: number;
  troughEquity: number;
  drawdownAbs: number;
  drawdownPct: number;
  durationPoints: number;
  timeToRecoverPoints: number | null;
  recovered: boolean;
}

export interface DrawdownMetricsResult {
  pointsCount: number;
  initialEquity: number | null;
  finalEquity: number | null;
  peakEquity: number | null;
  maxDrawdownAbs: number | null;
  maxDrawdownPct: number | null;
  averageDrawdownPct: number | null;
  ulcerIndexPct: number | null;
  painIndexPct: number | null;
  calmarRatio: number | null;
  recoveryFactor: number | null;
  maxDurationPoints: number;
  longestUnderwaterPoints: number;
  currentlyInDrawdown: boolean;
  negativeEquityDetected: boolean;
  underwaterCurve: Array<{ index: number; equity: number; peak: number; drawdownAbs: number; drawdownPct: number }>;
  episodes: DrawdownEpisode[];
}

export function runEngine006Drawdown(
  equityCurve: number[],
  options: { periodsPerYear?: number } = {}
): EngineOutputEnvelope<DrawdownMetricsResult> {
  const n = equityCurve.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 2) {
    if (n === 0) {
      blockingReasons.push('EMPTY_EQUITY_CURVE');
      edgeCases.push('EMPTY_EQUITY_CURVE');
    } else {
      edgeCases.push('SINGLE_EQUITY_POINT');
      warnings.push('Only 1 equity point provided: drawdown depth is 0.');
    }
    return buildEngineEnvelope({
      engineId: 'ENGINE_006',
      engineCode: 'ENG-006',
      engineName: 'Drawdown Depth, Duration & Recovery Engine',
      status: n === 0 ? 'BLOCKED' : 'CALCULATED',
      unit: '% / Bars / USC',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'DD_t = (Peak_t - Equity_t) / Peak_t; Ulcer = sqrt(mean(DD%_t²))',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        pointsCount: n,
        initialEquity: n === 1 ? equityCurve[0] : null,
        finalEquity: n === 1 ? equityCurve[0] : null,
        peakEquity: n === 1 ? equityCurve[0] : null,
        maxDrawdownAbs: n === 1 ? 0 : null,
        maxDrawdownPct: n === 1 ? 0 : null,
        averageDrawdownPct: n === 1 ? 0 : null,
        ulcerIndexPct: n === 1 ? 0 : null,
        painIndexPct: n === 1 ? 0 : null,
        calmarRatio: null,
        recoveryFactor: null,
        maxDurationPoints: 0,
        longestUnderwaterPoints: 0,
        currentlyInDrawdown: false,
        negativeEquityDetected: n === 1 ? equityCurve[0] <= 0 : false,
        underwaterCurve: n === 1 ? [{ index: 0, equity: equityCurve[0], peak: equityCurve[0], drawdownAbs: 0, drawdownPct: 0 }] : [],
        episodes: [],
      },
    });
  }

  let runningPeak = equityCurve[0];
  let runningPeakIdx = 0;
  let maxDdAbs = 0;
  let maxDdPct = 0;
  let negativeEquityDetected = equityCurve[0] <= 0;

  const underwaterCurve: DrawdownMetricsResult['underwaterCurve'] = [];
  const episodes: DrawdownEpisode[] = [];

  let activeEpisode: {
    peakIndex: number;
    peakEquity: number;
    troughIndex: number;
    troughEquity: number;
    maxAbs: number;
    maxPct: number;
  } | null = null;

  for (let i = 0; i < n; i++) {
    const eq = equityCurve[i];
    if (eq <= 0) negativeEquityDetected = true;

    if (eq >= runningPeak) {
      if (activeEpisode) {
        episodes.push({
          episodeIndex: episodes.length + 1,
          peakIndex: activeEpisode.peakIndex,
          troughIndex: activeEpisode.troughIndex,
          recoveryIndex: i,
          peakEquity: roundTo(activeEpisode.peakEquity, 4),
          troughEquity: roundTo(activeEpisode.troughEquity, 4),
          drawdownAbs: roundTo(activeEpisode.maxAbs, 4),
          drawdownPct: roundTo(activeEpisode.maxPct, 6),
          durationPoints: i - activeEpisode.peakIndex,
          timeToRecoverPoints: i - activeEpisode.troughIndex,
          recovered: true,
        });
        activeEpisode = null;
      }
      runningPeak = eq;
      runningPeakIdx = i;
    }

    const ddAbs = Math.max(0, runningPeak - eq);
    const ddPct = runningPeak > 0 ? Math.min(100, (ddAbs / runningPeak) * 100) : ddAbs > 0 ? 100 : 0;

    if (ddAbs > 0) {
      if (!activeEpisode) {
        activeEpisode = {
          peakIndex: runningPeakIdx,
          peakEquity: runningPeak,
          troughIndex: i,
          troughEquity: eq,
          maxAbs: ddAbs,
          maxPct: ddPct,
        };
      } else if (ddAbs > activeEpisode.maxAbs) {
        activeEpisode.troughIndex = i;
        activeEpisode.troughEquity = eq;
        activeEpisode.maxAbs = ddAbs;
        activeEpisode.maxPct = ddPct;
      }
    }

    if (ddAbs > maxDdAbs) maxDdAbs = ddAbs;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    underwaterCurve.push({
      index: i,
      equity: roundTo(eq, 4),
      peak: roundTo(runningPeak, 4),
      drawdownAbs: roundTo(ddAbs, 4),
      drawdownPct: roundTo(ddPct, 6),
    });
  }

  if (activeEpisode) {
    episodes.push({
      episodeIndex: episodes.length + 1,
      peakIndex: activeEpisode.peakIndex,
      troughIndex: activeEpisode.troughIndex,
      recoveryIndex: null,
      peakEquity: roundTo(activeEpisode.peakEquity, 4),
      troughEquity: roundTo(activeEpisode.troughEquity, 4),
      drawdownAbs: roundTo(activeEpisode.maxAbs, 4),
      drawdownPct: roundTo(activeEpisode.maxPct, 6),
      durationPoints: n - 1 - activeEpisode.peakIndex,
      timeToRecoverPoints: null,
      recovered: false,
    });
  }

  if (maxDdAbs === 0) {
    edgeCases.push('ZERO_DRAWDOWN');
    warnings.push('Zero drawdown detected: Calmar Ratio and Recovery Factor are undefined (null).');
  }
  if (negativeEquityDetected) {
    edgeCases.push('NEGATIVE_OR_ZERO_EQUITY');
    warnings.push('Account equity reached <= 0 during evaluation window (effective account bust).');
  }

  const ddPcts = underwaterCurve.map((u) => u.drawdownPct);
  const painIndex = ddPcts.reduce((a, b) => a + b, 0) / n;
  const ulcerIndex = Math.sqrt(ddPcts.reduce((a, b) => a + b * b, 0) / n);

  const initialEq = equityCurve[0];
  const finalEq = equityCurve[n - 1];
  const netProfit = finalEq - initialEq;
  const totalReturnPct = initialEq > 0 ? (netProfit / initialEq) * 100 : null;
  const periods = options.periodsPerYear ?? 252;
  const annualizedReturnPct =
    totalReturnPct !== null && n > 1 ? totalReturnPct * (periods / (n - 1)) : null;

  const calmarRatio =
    annualizedReturnPct !== null && maxDdPct > 0 ? annualizedReturnPct / maxDdPct : null;
  const recoveryFactor = maxDdAbs > 0 ? netProfit / maxDdAbs : null;
  const maxDuration = episodes.length > 0 ? Math.max(...episodes.map((e) => e.durationPoints)) : 0;

  return buildEngineEnvelope({
    engineId: 'ENGINE_006',
    engineCode: 'ENG-006',
    engineName: 'Drawdown Depth, Duration & Recovery Engine',
    status: 'CALCULATED',
    unit: '% / Bars / USC',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'DD_t = Peak_t - Eq_t; DD%_t = ((Peak_t - Eq_t)/Peak_t)*100; Ulcer = sqrt(mean(DD%_t²)); RecoveryFactor = NetProfit / MaxDD_Abs',
    assumptions: [
      {
        key: 'POSITIVE_INITIAL_PEAK',
        description: 'Percentage drawdown requires positive initial capital.',
        satisfied: initialEq > 0,
        impactIfViolated: 'Percentage drawdown capped at 100% if peak <= 0.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      pointsCount: n,
      initialEquity: roundTo(initialEq, 4),
      finalEquity: roundTo(finalEq, 4),
      peakEquity: roundTo(runningPeak, 4),
      maxDrawdownAbs: roundTo(maxDdAbs, 4),
      maxDrawdownPct: roundTo(maxDdPct, 6),
      averageDrawdownPct: roundTo(painIndex, 6),
      ulcerIndexPct: roundTo(ulcerIndex, 6),
      painIndexPct: roundTo(painIndex, 6),
      calmarRatio: calmarRatio !== null ? roundTo(calmarRatio, 6) : null,
      recoveryFactor: recoveryFactor !== null ? roundTo(recoveryFactor, 6) : null,
      maxDurationPoints: maxDuration,
      longestUnderwaterPoints: maxDuration,
      currentlyInDrawdown: activeEpisode !== null,
      negativeEquityDetected,
      underwaterCurve,
      episodes,
    },
  });
}
