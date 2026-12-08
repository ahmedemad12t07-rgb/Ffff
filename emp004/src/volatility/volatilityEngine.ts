import {
  computeAtr,
  computeBollingerBands,
  computeDonchianPrior,
  computeHistoricalVolatility,
  computeKeltnerChannels,
  computePearson,
  computeRealizedVolatility,
  ROUND6,
} from '../quant-core/indicators/mathCore.ts';
import type {
  Emp004Candle,
  Emp004VolatilityMeasurement,
  Emp004VolatilityRegime,
} from '../types/contracts.ts';

export function evaluateVolatilitySeries(
  candles: Emp004Candle[],
  options: {
    atrPeriod?: number;
    hvPeriod?: number;
    rvWindow?: number;
    bbPeriod?: number;
    bbStdMult?: number;
    kcEmaPeriod?: number;
    kcAtrPeriod?: number;
    kcMult?: number;
    donchianPeriod?: number;
    percentileLookback?: number;
    tradingDaysPerYear?: number;
  } = {}
): Emp004VolatilityMeasurement[] {
  const atrPeriod = options.atrPeriod ?? 14;
  const hvPeriod = options.hvPeriod ?? 20;
  const rvWindow = options.rvWindow ?? 20;
  const bbPeriod = options.bbPeriod ?? 20;
  const bbK = options.bbStdMult ?? 2;
  const kcEmaPeriod = options.kcEmaPeriod ?? 20;
  const kcAtrPeriod = options.kcAtrPeriod ?? 14;
  const kcK = options.kcMult ?? 1.5;
  const dcPeriod = options.donchianPeriod ?? 20;
  const pctLookback = options.percentileLookback ?? 60;
  const tf = candles[0]?.timeframe || 'M15';

  const closes = candles.map((c) => c.close);
  const { tr, atr, atrPct } = computeAtr(candles, atrPeriod);
  const { hv, convention } = computeHistoricalVolatility(
    closes,
    hvPeriod,
    tf,
    options.tradingDaysPerYear ?? 252
  );
  const rv = computeRealizedVolatility(closes, rvWindow);
  const bb = computeBollingerBands(closes, bbPeriod, bbK);
  const kc = computeKeltnerChannels(candles, kcEmaPeriod, kcAtrPeriod, kcK);
  const dc = computeDonchianPrior(candles, dcPeriod);

  let prevRegime: Emp004VolatilityRegime = 'UNKNOWN';

  return candles.map((c, i) => {
    const curTr = tr[i];
    const curAtr = atr[i];
    const curAtrPct = atrPct[i];
    const rangeExpansionRatio =
      curAtr !== null && curAtr > 0 ? ROUND6(curTr / curAtr) : null;

    // Strictly point-in-time rolling percentile: ONLY uses indices <= i (zero full-sample leakage)
    let volatilityPercentilePointInTime: number | null = null;
    if (curAtr !== null) {
      const start = Math.max(0, i - pctLookback + 1);
      const history: number[] = [];
      for (let j = start; j <= i; j++) {
        if (atr[j] !== null) history.push(atr[j] as number);
      }
      if (history.length >= 10) {
        const leq = history.filter((v) => v <= curAtr).length;
        volatilityPercentilePointInTime = ROUND6((leq / history.length) * 100);
      }
    }

    // Volatility clustering: rolling lag-1 autocorrelation of True Range
    let volatilityClusteringAutocorr: number | null = null;
    if (i >= 20) {
      const winA = tr.slice(i - 19, i);
      const winB = tr.slice(i - 20, i - 1);
      const corr = computePearson(winA, winB);
      volatilityClusteringAutocorr = corr !== null ? ROUND6(corr) : null;
    }

    const bbWidth = bb[i].widthPct;
    const kcWidth = kc[i].widthPct;
    const rangeCompressionFlag =
      (rangeExpansionRatio !== null && rangeExpansionRatio < 0.6) ||
      (bbWidth !== null && kcWidth !== null && bbWidth < kcWidth * 0.9);

    const volatilityShock =
      (rangeExpansionRatio !== null && rangeExpansionRatio >= 2.2) ||
      (volatilityPercentilePointInTime !== null && volatilityPercentilePointInTime >= 97 && (rangeExpansionRatio ?? 0) >= 1.6);

    let regime: Emp004VolatilityRegime = 'UNKNOWN';
    if (volatilityPercentilePointInTime !== null) {
      if (volatilityShock || volatilityPercentilePointInTime >= 95) regime = 'EXTREME';
      else if (volatilityPercentilePointInTime >= 80) regime = 'HIGH';
      else if (volatilityPercentilePointInTime >= 65) regime = 'ELEVATED';
      else if (volatilityPercentilePointInTime >= 35) regime = 'NORMAL';
      else if (volatilityPercentilePointInTime >= 15) regime = 'LOW';
      else regime = 'VERY LOW';

      if (prevRegime !== 'UNKNOWN' && prevRegime !== regime && prevRegime !== 'TRANSITION' && Math.abs((rangeExpansionRatio ?? 1) - 1) > 0.65) {
        regime = 'TRANSITION';
      }
    }
    prevRegime = regime;

    return {
      timestamp: c.timestamp,
      warmupSatisfied: curAtr !== null && bb[i].middle !== null,
      trueRange: ROUND6(curTr),
      atr14: curAtr !== null ? ROUND6(curAtr) : null,
      atrPct: curAtrPct !== null ? ROUND6(curAtrPct) : null,
      historicalVolatilityAnnualized: hv[i] !== null ? ROUND6(hv[i] as number) : null,
      annualizationConvention: convention,
      realizedVolatility: rv[i] !== null ? ROUND6(rv[i] as number) : null,
      bollinger: {
        middle: bb[i].middle !== null ? ROUND6(bb[i].middle as number) : null,
        upper: bb[i].upper !== null ? ROUND6(bb[i].upper as number) : null,
        lower: bb[i].lower !== null ? ROUND6(bb[i].lower as number) : null,
        widthPct: bbWidth !== null ? ROUND6(bbWidth) : null,
        stdConvention: 'POPULATION_DDOF_0',
      },
      keltner: {
        middle: kc[i].middle !== null ? ROUND6(kc[i].middle as number) : null,
        upper: kc[i].upper !== null ? ROUND6(kc[i].upper as number) : null,
        lower: kc[i].lower !== null ? ROUND6(kc[i].lower as number) : null,
        widthPct: kcWidth !== null ? ROUND6(kcWidth) : null,
      },
      donchianPrior: {
        upper: dc[i].upper !== null ? ROUND6(dc[i].upper as number) : null,
        lower: dc[i].lower !== null ? ROUND6(dc[i].lower as number) : null,
        widthPct: dc[i].widthPct !== null ? ROUND6(dc[i].widthPct) : null,
        excludesCurrentBar: true,
      },
      rangeExpansionRatio,
      rangeCompressionFlag,
      volatilityPercentilePointInTime,
      volatilityShock,
      volatilityClusteringAutocorr,
      regime,
      measurementVsForecastNotice: 'CURRENT_MEASUREMENT_ONLY_NOT_A_FORECAST',
    };
  });
}
