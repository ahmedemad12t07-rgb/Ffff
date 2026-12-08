import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import { evaluateStatisticalFeatureSeries } from '../statistical/statisticalFeatureEngine.ts';
import { evaluateTrendStrengthSeries } from '../trend-strength/trendStrengthEngine.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type { Emp004Candle, Emp004RegimeSnapshot } from '../types/contracts.ts';

export function evaluateQuantitativeRegimes(candles: Emp004Candle[]): Emp004RegimeSnapshot[] {
  const vol = evaluateVolatilitySeries(candles);
  const mom = evaluateMomentumSeries(candles);
  const trend = evaluateTrendStrengthSeries(candles);
  const stats = evaluateStatisticalFeatureSeries(candles);

  let prevComposite = '';

  return candles.map((c, i) => {
    const v = vol[i];
    const m = mom[i];
    const t = trend[i];
    const s = stats[i];

    let noiseLevel: Emp004RegimeSnapshot['noiseLevel'] = 'UNKNOWN';
    if (s.autocorrelationLag1 !== null && t.adx14 !== null) {
      if (t.adx14 < 18 && Math.abs(s.autocorrelationLag1) < 0.12) noiseLevel = 'HIGH_NOISE';
      else if (t.adx14 >= 25) noiseLevel = 'LOW_NOISE';
      else noiseLevel = 'MODERATE_NOISE';
    }

    const composite = `${v.regime}|${t.trendStrengthState}|${m.momentumState}`;
    const transitionState: Emp004RegimeSnapshot['transitionState'] =
      v.regime === 'UNKNOWN'
        ? 'UNKNOWN'
        : prevComposite && prevComposite !== composite && (v.regime === 'TRANSITION' || t.trendStrengthState === 'TRANSITION')
          ? 'TRANSITION_DETECTED'
          : 'STABLE_REGIME';
    prevComposite = composite;

    return {
      timestamp: c.timestamp,
      volatility: v.regime,
      momentum: m.momentumState,
      directionalStrength: t.trendStrengthState,
      noiseLevel,
      transitionState,
      newsContext: 'NEWS CONTEXT UNAVAILABLE',
    };
  });
}
