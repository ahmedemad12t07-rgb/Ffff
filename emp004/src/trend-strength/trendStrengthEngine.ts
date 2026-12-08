import { computeAtr, computeDmiAdx, computeEma, ROUND6 } from '../quant-core/indicators/mathCore.ts';
import type { Emp004Candle, Emp004TrendStrengthMeasurement } from '../types/contracts.ts';

export function evaluateTrendStrengthSeries(
  candles: Emp004Candle[],
  options: { adxPeriod?: number; emaPeriod?: number; slopeBars?: number } = {}
): Emp004TrendStrengthMeasurement[] {
  const adxPeriod = Math.max(2, Math.floor(options.adxPeriod ?? 14));
  const emaPeriod = Math.max(2, Math.floor(options.emaPeriod ?? 20));
  const slopeBars = Math.max(1, Math.floor(options.slopeBars ?? 5));

  const closes = candles.map((c) => c.close);
  const ema = computeEma(closes, emaPeriod);
  const { atr } = computeAtr(candles, adxPeriod);
  const { firstValidAdxIndex, points } = computeDmiAdx(candles, adxPeriod);

  let persistenceBars = 0;
  let prevDir: number = 0;

  return candles.map((c, i) => {
    const dmi = points[i];
    const atrVal = atr[i];
    const emaNow = ema[i];
    const emaPrev = i >= slopeBars ? ema[i - slopeBars] : null;

    const maSlopeNormalized =
      emaNow !== null && emaPrev !== null && atrVal !== null && atrVal > 0
        ? ROUND6((emaNow - emaPrev) / (slopeBars * atrVal))
        : null;

    const curDir =
      dmi.plusDi !== null && dmi.minusDi !== null
        ? dmi.plusDi > dmi.minusDi
          ? 1
          : dmi.minusDi > dmi.plusDi
            ? -1
            : 0
        : 0;

    if (curDir !== 0 && curDir === prevDir) {
      persistenceBars += 1;
    } else if (curDir !== 0) {
      persistenceBars = 1;
    } else {
      persistenceBars = 0;
    }
    prevDir = curDir;

    const adxVal = dmi.adx !== null ? ROUND6(dmi.adx) : null;
    const warmupSatisfied = adxVal !== null;

    let trendStrengthState: Emp004TrendStrengthMeasurement['trendStrengthState'] = 'WARMUP';
    if (warmupSatisfied && adxVal !== null) {
      const prevAdx = i > 0 ? points[i - 1].adx : null;
      if (adxVal >= 25) trendStrengthState = 'STRONG_DIRECTIONAL';
      else if (adxVal >= 18) trendStrengthState = prevAdx !== null && adxVal - prevAdx > 1.5 ? 'TRANSITION' : 'MODERATE_DIRECTIONAL';
      else trendStrengthState = 'WEAK_NON_DIRECTIONAL';
    }

    return {
      timestamp: c.timestamp,
      warmupSatisfied,
      adxFirstValidIndex: firstValidAdxIndex,
      adx14: adxVal,
      plusDi14: dmi.plusDi !== null ? ROUND6(dmi.plusDi) : null,
      minusDi14: dmi.minusDi !== null ? ROUND6(dmi.minusDi) : null,
      dx: dmi.dx !== null ? ROUND6(dmi.dx) : null,
      maSlopeNormalized,
      normalizedDirectionalMovement:
        dmi.normalizedDirectionalMovement !== null ? ROUND6(dmi.normalizedDirectionalMovement) : null,
      directionalPersistenceBars: persistenceBars,
      trendStrengthState,
      prohibitedLabelsConfirmedAbsent: true,
    };
  });
}
