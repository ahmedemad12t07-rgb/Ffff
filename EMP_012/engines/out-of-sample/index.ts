/**
 * ENGINE 016 – Out-of-Sample Validation Engine
 * Strictly enforces chronological IS -> OOS separation with zero future leakage.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine006Drawdown } from '../drawdown/index.ts';
import { runEngine003Expectancy } from '../expectancy/index.ts';
import { runEngine005Volatility } from '../volatility/index.ts';

export interface SplitPerformanceSummary {
  tradeCount: number;
  startIso: string | null;
  endIso: string | null;
  netTotalPnl: number | null;
  netExpectancy: number | null;
  winRatePct: number | null;
  profitFactor: number | null;
  sharpePerTrade: number | null;
  maxDrawdownPct: number | null;
}

export interface OutOfSampleMetricsResult {
  totalTrades: number;
  inSampleRatio: number;
  chronologicalSplitTimestampIso: string | null;
  inSample: SplitPerformanceSummary;
  outOfSample: SplitPerformanceSummary;
  expectancyRetentionRatio: number | null;
  expectancyDecayPct: number | null;
  profitFactorRetentionRatio: number | null;
  oosPassedMinimumViability: boolean;
}

function summarizeSlice(slice: NormalizedTradeRecord[], initialEq: number): SplitPerformanceSummary {
  if (slice.length === 0) {
    return {
      tradeCount: 0,
      startIso: null,
      endIso: null,
      netTotalPnl: null,
      netExpectancy: null,
      winRatePct: null,
      profitFactor: null,
      sharpePerTrade: null,
      maxDrawdownPct: null,
    };
  }
  const pnls = slice.map((t) => t.netPnl);
  const exp = runEngine003Expectancy(slice);
  const vol = runEngine005Volatility(pnls);
  const eqCurve = [initialEq];
  let eq = initialEq;
  for (const p of pnls) {
    eq += p;
    eqCurve.push(eq);
  }
  const dd = runEngine006Drawdown(eqCurve);

  return {
    tradeCount: slice.length,
    startIso: slice[0].openTimeIso,
    endIso: slice[slice.length - 1].closeTimeIso,
    netTotalPnl: roundTo(pnls.reduce((a, b) => a + b, 0), 2),
    netExpectancy: exp.metrics.netExpectancyPerTrade,
    winRatePct:
      exp.metrics.winRate !== null ? roundTo(exp.metrics.winRate * 100, 2) : null,
    profitFactor: exp.metrics.profitFactorNet,
    sharpePerTrade: vol.metrics.sharpePerTrade,
    maxDrawdownPct: dd.metrics.maxDrawdownPct,
  };
}

export function runEngine016OutOfSample(
  trades: NormalizedTradeRecord[],
  options: { inSampleRatio?: number; initialEquity?: number } = {}
): EngineOutputEnvelope<OutOfSampleMetricsResult> {
  const ratio = Math.min(0.9, Math.max(0.4, options.inSampleRatio ?? 0.7));
  const initialEq = options.initialEquity ?? 10_000;
  const n = trades.length;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 10) {
    blockingReasons.push('INSUFFICIENT_SAMPLE_FOR_OOS_SPLIT_MIN_10');
    edgeCases.push('TOO_FEW_TRADES_FOR_OOS');
    const emptySummary = summarizeSlice([], initialEq);
    return buildEngineEnvelope({
      engineId: 'ENGINE_016',
      engineCode: 'ENG-016',
      engineName: 'Out-of-Sample Validation Engine',
      status: 'BLOCKED',
      unit: 'Ratio / Degradation %',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'Strict chronological split: IS=[0..k), OOS=[k..n); Decay% = (IS_E - OOS_E)/|IS_E|*100',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        totalTrades: n,
        inSampleRatio: ratio,
        chronologicalSplitTimestampIso: null,
        inSample: emptySummary,
        outOfSample: emptySummary,
        expectancyRetentionRatio: null,
        expectancyDecayPct: null,
        profitFactorRetentionRatio: null,
        oosPassedMinimumViability: false,
      },
    });
  }

  // Sort strictly chronologically by closeTs (realized order)
  const ordered = [...trades].sort((a, b) => a.closeTs - b.closeTs);
  const splitIdx = Math.max(5, Math.min(n - 5, Math.floor(n * ratio)));
  const isSlice = ordered.slice(0, splitIdx);
  const oosSlice = ordered.slice(splitIdx);

  const isSum = summarizeSlice(isSlice, initialEq);
  const oosSum = summarizeSlice(oosSlice, initialEq);

  let expRetention: number | null = null;
  let expDecayPct: number | null = null;
  if (isSum.netExpectancy !== null && oosSum.netExpectancy !== null && isSum.netExpectancy !== 0) {
    expRetention = oosSum.netExpectancy / Math.abs(isSum.netExpectancy);
    expDecayPct = ((isSum.netExpectancy - oosSum.netExpectancy) / Math.abs(isSum.netExpectancy)) * 100;
  }

  let pfRetention: number | null = null;
  if (isSum.profitFactor !== null && oosSum.profitFactor !== null && isSum.profitFactor > 0) {
    pfRetention = oosSum.profitFactor / isSum.profitFactor;
  }

  const passed =
    oosSum.netExpectancy !== null &&
    oosSum.netExpectancy > 0 &&
    (expDecayPct === null || expDecayPct <= 50);

  if (!passed) {
    warnings.push('Out-of-sample expectancy failed positive threshold or decayed > 50% vs in-sample.');
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_016',
    engineCode: 'ENG-016',
    engineName: 'Out-of-Sample Validation Engine',
    status: 'CALCULATED',
    unit: 'Ratio / Degradation %',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription:
      'Strict chronological non-overlapping split: Retention = OOS_E / |IS_E|; Decay% = (IS_E - OOS_E)/|IS_E|*100',
    assumptions: [
      {
        key: 'STRICT_CHRONOLOGICAL_ORDER',
        description: 'OOS trades closed strictly after IS cutoff timestamp.',
        satisfied: true,
        impactIfViolated: 'Look-ahead data leakage invalidates OOS claim.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      totalTrades: n,
      inSampleRatio: ratio,
      chronologicalSplitTimestampIso: oosSlice[0]?.openTimeIso ?? null,
      inSample: isSum,
      outOfSample: oosSum,
      expectancyRetentionRatio: expRetention !== null ? roundTo(expRetention, 4) : null,
      expectancyDecayPct: expDecayPct !== null ? roundTo(expDecayPct, 2) : null,
      profitFactorRetentionRatio: pfRetention !== null ? roundTo(pfRetention, 4) : null,
      oosPassedMinimumViability: passed,
    },
  });
}
