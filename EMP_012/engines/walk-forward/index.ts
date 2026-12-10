/**
 * ENGINE 017 – Walk-Forward Stability Engine
 * Executes Rolling & Anchored chronological walk-forward folds.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { decimalMean, median, roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine003Expectancy } from '../expectancy/index.ts';

export interface WalkForwardFoldResult {
  foldNumber: number;
  mode: 'ROLLING' | 'ANCHORED';
  isCount: number;
  oosCount: number;
  isExpectancy: number | null;
  oosExpectancy: number | null;
  oosProfitFactor: number | null;
  oosNetPnl: number;
  isPositiveOos: boolean;
}

export interface WalkForwardMetricsResult {
  mode: 'ROLLING' | 'ANCHORED';
  requestedFolds: number;
  executedFolds: number;
  positiveOosFoldsCount: number;
  positiveOosFoldsPct: number | null;
  meanOosExpectancy: number | null;
  medianOosExpectancy: number | null;
  walkForwardEfficiencyRatio: number | null;
  folds: WalkForwardFoldResult[];
}

export function runEngine017WalkForward(
  trades: NormalizedTradeRecord[],
  options: { mode?: 'ROLLING' | 'ANCHORED'; folds?: number; oosFraction?: number } = {}
): EngineOutputEnvelope<WalkForwardMetricsResult> {
  const mode = options.mode ?? 'ROLLING';
  const requestedFolds = Math.min(20, Math.max(3, options.folds ?? 5));
  const oosFraction = Math.min(0.5, Math.max(0.15, options.oosFraction ?? 0.3));
  const n = trades.length;
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n < 12) {
    blockingReasons.push('INSUFFICIENT_SAMPLE_FOR_WALK_FORWARD_MIN_12');
    edgeCases.push('TOO_FEW_TRADES_FOR_WALK_FORWARD');
    return buildEngineEnvelope({
      engineId: 'ENGINE_017',
      engineCode: 'ENG-017',
      engineName: 'Walk-Forward Stability Engine',
      status: 'BLOCKED',
      unit: 'Fold Matrix / Ratio',
      dataBasis: 'NET',
      sampleSize: n,
      formulaDescription: 'Sequential Rolling / Anchored folds; WFE = mean(OOS_E) / mean(|IS_E|)',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        mode,
        requestedFolds,
        executedFolds: 0,
        positiveOosFoldsCount: 0,
        positiveOosFoldsPct: null,
        meanOosExpectancy: null,
        medianOosExpectancy: null,
        walkForwardEfficiencyRatio: null,
        folds: [],
      },
    });
  }

  const ordered = [...trades].sort((a, b) => a.closeTs - b.closeTs);
  const oosWindowSize = Math.max(2, Math.floor((n * 0.65) / requestedFolds));
  const isBaseSize = Math.max(4, Math.floor(oosWindowSize / oosFraction) - oosWindowSize);

  const folds: WalkForwardFoldResult[] = [];
  for (let f = 0; f < requestedFolds; f++) {
    const oosEnd = n - (requestedFolds - 1 - f) * oosWindowSize;
    const oosStart = oosEnd - oosWindowSize;
    const isStart = mode === 'ANCHORED' ? 0 : Math.max(0, oosStart - isBaseSize);
    const isEnd = oosStart;
    if (isEnd - isStart < 3 || oosEnd - oosStart < 2) continue;

    const isSlice = ordered.slice(isStart, isEnd);
    const oosSlice = ordered.slice(oosStart, oosEnd);
    const isExp = runEngine003Expectancy(isSlice).metrics.netExpectancyPerTrade;
    const oosExpEnv = runEngine003Expectancy(oosSlice);
    const oosExp = oosExpEnv.metrics.netExpectancyPerTrade;
    const oosNet = oosSlice.reduce((a, t) => a + t.netPnl, 0);

    folds.push({
      foldNumber: folds.length + 1,
      mode,
      isCount: isSlice.length,
      oosCount: oosSlice.length,
      isExpectancy: isExp,
      oosExpectancy: oosExp,
      oosProfitFactor: oosExpEnv.metrics.profitFactorNet,
      oosNetPnl: roundTo(oosNet, 2),
      isPositiveOos: (oosExp ?? -1) > 0,
    });
  }

  const posCount = folds.filter((f) => f.isPositiveOos).length;
  const oosExps = folds.map((f) => f.oosExpectancy).filter((v): v is number => v !== null);
  const isExps = folds.map((f) => f.isExpectancy).filter((v): v is number => v !== null);

  const meanOos = decimalMean(oosExps);
  const medOos = median(oosExps);
  const meanIsAbs = isExps.length > 0 ? Math.abs(decimalMean(isExps)!) : null;
  const wfe = meanOos !== null && meanIsAbs !== null && meanIsAbs > 0 ? meanOos / meanIsAbs : null;
  const posPct = folds.length > 0 ? (posCount / folds.length) * 100 : null;

  if (posPct !== null && posPct < 60) {
    warnings.push(`Only ${roundTo(posPct, 1)}% of walk-forward OOS folds are profitable (< 60% institutional floor).`);
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_017',
    engineCode: 'ENG-017',
    engineName: 'Walk-Forward Stability Engine',
    status: 'CALCULATED',
    unit: 'Fold Matrix / Ratio',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Rolling & Anchored Walk-Forward Windows; WFE = mean(OOS_Expectancy) / |mean(IS_Expectancy)|',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      mode,
      requestedFolds,
      executedFolds: folds.length,
      positiveOosFoldsCount: posCount,
      positiveOosFoldsPct: posPct !== null ? roundTo(posPct, 2) : null,
      meanOosExpectancy: meanOos !== null ? roundTo(meanOos, 6) : null,
      medianOosExpectancy: medOos !== null ? roundTo(medOos, 6) : null,
      walkForwardEfficiencyRatio: wfe !== null ? roundTo(wfe, 4) : null,
      folds,
    },
  });
}
