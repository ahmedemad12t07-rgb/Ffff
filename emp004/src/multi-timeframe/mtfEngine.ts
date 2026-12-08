import { loadEmp004Dataset } from '../datasets/dataValidationEngine.ts';
import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import { evaluateTrendStrengthSeries } from '../trend-strength/trendStrengthEngine.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type {
  Emp004Candle,
  Emp004MtfMeasurementRow,
  Emp004MtfSyncResult,
  Emp004Timeframe,
} from '../types/contracts.ts';

const TF_DURATION_MS: Record<Emp004Timeframe, number> = {
  M15: 15 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
};

function evaluateSingleTfAsOf(
  tf: Emp004Timeframe,
  datasetId: string | undefined,
  analysisMs: number
): { row: Emp004MtfMeasurementRow; excluded: number } {
  if (!datasetId) {
    return {
      excluded: 0,
      row: {
        timeframe: tf,
        datasetId: null,
        datasetVersion: null,
        dataTimestamp: null,
        closedBarStatus: 'UNAVAILABLE',
        warmupStatus: 'INSUFFICIENT',
        lagStatus: 'UNAVAILABLE',
        quality: 'NO CONCLUSION',
        uncertainty: `لم يتم تحديد مجموعة بيانات لإطار ${tf}.`,
        atr14: null,
        rsi14: null,
        adx14: null,
        volatilityRegime: 'UNKNOWN',
        momentumDirection: 'UNAVAILABLE',
      },
    };
  }

  const loaded = loadEmp004Dataset(datasetId);
  if (!loaded.dataset || loaded.closedCandles.length === 0) {
    return {
      excluded: 0,
      row: {
        timeframe: tf,
        datasetId,
        datasetVersion: (loaded.dataset?.dataset_version as string) ?? null,
        dataTimestamp: null,
        closedBarStatus: 'UNAVAILABLE',
        warmupStatus: 'INSUFFICIENT',
        lagStatus: 'UNAVAILABLE',
        quality: 'DATA INVALID',
        uncertainty: 'المجموعة غير متاحة أو محجوبة لعدم اكتمال التحقق.',
        atr14: null,
        rsi14: null,
        adx14: null,
        volatilityRegime: 'UNKNOWN',
        momentumDirection: 'UNAVAILABLE',
      },
    };
  }

  const barStep = TF_DURATION_MS[tf];
  // Strictly causal: only completed bars whose close time (openTs + barStep) <= analysisMs
  const eligible: Emp004Candle[] = [];
  let excluded = 0;
  for (const c of loaded.closedCandles) {
    const closeMs = Date.parse(c.timestamp) + barStep;
    if (closeMs <= analysisMs) {
      eligible.push(c);
    } else {
      excluded++;
    }
  }

  if (eligible.length === 0) {
    return {
      excluded,
      row: {
        timeframe: tf,
        datasetId,
        datasetVersion: String(loaded.dataset.dataset_version),
        dataTimestamp: null,
        closedBarStatus: 'UNAVAILABLE',
        warmupStatus: 'INSUFFICIENT',
        lagStatus: 'UNAVAILABLE',
        quality: 'NO CONCLUSION',
        uncertainty: `لا توجد شموع مكتملة لإطار ${tf} قبل وقت التحليل المحدد.`,
        atr14: null,
        rsi14: null,
        adx14: null,
        volatilityRegime: 'UNKNOWN',
        momentumDirection: 'UNAVAILABLE',
      },
    };
  }

  const mom = evaluateMomentumSeries(eligible);
  const vol = evaluateVolatilitySeries(eligible);
  const trend = evaluateTrendStrengthSeries(eligible);

  const lastM = mom[mom.length - 1];
  const lastV = vol[vol.length - 1];
  const lastT = trend[trend.length - 1];
  const lastTs = eligible[eligible.length - 1].timestamp;
  const lagDiff = analysisMs - (Date.parse(lastTs) + barStep);

  const warmupSatisfied = lastM.warmupSatisfied && lastV.warmupSatisfied && lastT.warmupSatisfied;

  return {
    excluded,
    row: {
      timeframe: tf,
      datasetId,
      datasetVersion: String(loaded.dataset.dataset_version),
      dataTimestamp: lastTs,
      closedBarStatus: 'CLOSED_ONLY',
      warmupStatus: warmupSatisfied ? 'SATISFIED' : 'INSUFFICIENT',
      lagStatus: lagDiff <= barStep * 2 ? 'POINT_IN_TIME_SYNCED' : 'LAGGING',
      quality: warmupSatisfied ? 'NORMAL' : 'DEGRADED',
      uncertainty: warmupSatisfied
        ? 'Point-in-time completed-bar evaluation; excludes ongoing intrabar path'
        : 'Warm-up incomplete on some long-period indicators (MACD/ADX)',
      atr14: lastV.atr14,
      rsi14: lastM.indicatorValues.rsi14,
      adx14: lastT.adx14,
      volatilityRegime: lastV.regime,
      momentumDirection: lastM.direction,
    },
  };
}

export function synchronizeEmp004MultiTimeframe(
  params: {
    m15DatasetId?: string;
    h1DatasetId?: string;
    h4DatasetId?: string;
    analysisTimeUtc?: string;
  }
): Emp004MtfSyncResult {
  const m15Loaded = params.m15DatasetId ? loadEmp004Dataset(params.m15DatasetId) : null;
  const defaultAnalysisMs =
    m15Loaded && m15Loaded.closedCandles.length > 0
      ? Date.parse(m15Loaded.closedCandles[m15Loaded.closedCandles.length - 1].timestamp) + TF_DURATION_MS.M15
      : Date.now();
  const analysisMs = params.analysisTimeUtc ? Date.parse(params.analysisTimeUtc) : defaultAnalysisMs;

  const rM15 = evaluateSingleTfAsOf('M15', params.m15DatasetId, analysisMs);
  const rH1 = evaluateSingleTfAsOf('H1', params.h1DatasetId, analysisMs);
  const rH4 = evaluateSingleTfAsOf('H4', params.h4DatasetId, analysisMs);

  const disagreements: string[] = [];
  if (
    rH4.row.momentumDirection !== 'UNAVAILABLE' &&
    rM15.row.momentumDirection !== 'UNAVAILABLE' &&
    rH4.row.momentumDirection !== 'NEUTRAL' &&
    rM15.row.momentumDirection !== 'NEUTRAL' &&
    rH4.row.momentumDirection !== rM15.row.momentumDirection
  ) {
    disagreements.push(`تعارض اتجاه الزخم: H4=${rH4.row.momentumDirection} مقابل M15=${rM15.row.momentumDirection}`);
  }
  if (
    rH1.row.momentumDirection !== 'UNAVAILABLE' &&
    rM15.row.momentumDirection !== 'UNAVAILABLE' &&
    rH1.row.momentumDirection !== 'NEUTRAL' &&
    rM15.row.momentumDirection !== 'NEUTRAL' &&
    rH1.row.momentumDirection !== rM15.row.momentumDirection
  ) {
    disagreements.push(`تعارض اتجاه الزخم: H1=${rH1.row.momentumDirection} مقابل M15=${rM15.row.momentumDirection}`);
  }
  if (
    rH4.row.volatilityRegime !== 'UNKNOWN' &&
    rM15.row.volatilityRegime !== 'UNKNOWN' &&
    rH4.row.volatilityRegime !== rM15.row.volatilityRegime
  ) {
    disagreements.push(`اختلاف نظام التذبذب: H4=${rH4.row.volatilityRegime} مقابل M15=${rM15.row.volatilityRegime}`);
  }

  return {
    analysisTimeUtc: new Date(analysisMs).toISOString(),
    primaryTimeframe: 'M15',
    lookAheadPrevented: true,
    excludedFutureBarsCount: rM15.excluded + rH1.excluded + rH4.excluded,
    timeframes: {
      H4: rH4.row,
      H1: rH1.row,
      M15: rM15.row,
    },
    disagreements,
    hasConflict: disagreements.length > 0,
    operationalState: rM15.row.quality === 'NORMAL' ? 'NORMAL' : rM15.row.quality,
  };
}
