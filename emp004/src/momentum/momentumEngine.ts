import {
  computeAtr,
  computeMacd,
  computeMomentum,
  computeRoc,
  computeRsi,
  computeStochastic,
  computeStochRsi,
  ROUND6,
} from '../quant-core/indicators/mathCore.ts';
import type { Emp004Candle, Emp004MomentumMeasurement } from '../types/contracts.ts';

export function evaluateMomentumSeries(
  candles: Emp004Candle[],
  options: {
    rsiPeriod?: number;
    macdFast?: number;
    macdSlow?: number;
    macdSignal?: number;
    stochKPeriod?: number;
    stochDPeriod?: number;
    rocPeriod?: number;
  } = {}
): Emp004MomentumMeasurement[] {
  const rsiPeriod = options.rsiPeriod ?? 14;
  const macdFast = options.macdFast ?? 12;
  const macdSlow = options.macdSlow ?? 26;
  const macdSignal = options.macdSignal ?? 9;
  const stochK = options.stochKPeriod ?? 14;
  const stochD = options.stochDPeriod ?? 3;
  const rocPeriod = options.rocPeriod ?? 10;

  const closes = candles.map((c) => c.close);
  const rsi = computeRsi(closes, rsiPeriod);
  const macd = computeMacd(closes, macdFast, macdSlow, macdSignal);
  const stoch = computeStochastic(candles, stochK, stochD);
  const stochRsi = computeStochRsi(closes, rsiPeriod, stochK);
  const roc = computeRoc(closes, rocPeriod);
  const mom = computeMomentum(closes, rocPeriod);
  const { atr } = computeAtr(candles, 14);

  let persistenceBars = 0;
  let prevSign = 0;

  return candles.map((c, i) => {
    const r = rsi[i];
    const m = macd[i];
    const st = stoch[i];
    const sRsi = stochRsi[i];
    const rocVal = roc[i];
    const momVal = mom[i];
    const atrVal = atr[i];

    const magnitudeNormalized =
      momVal !== null && atrVal !== null && atrVal > 0 ? ROUND6(momVal / atrVal) : null;

    const prevMom = i > 0 ? mom[i - 1] : null;
    const prevAtr = i > 0 ? atr[i - 1] : null;
    const prevNorm =
      prevMom !== null && prevAtr !== null && prevAtr > 0 ? prevMom / prevAtr : null;

    const acceleration =
      magnitudeNormalized !== null && prevNorm !== null
        ? ROUND6(magnitudeNormalized - prevNorm)
        : null;

    const sign =
      magnitudeNormalized === null
        ? 0
        : magnitudeNormalized > 0.05
          ? 1
          : magnitudeNormalized < -0.05
            ? -1
            : 0;

    if (sign !== 0 && sign === prevSign) persistenceBars += 1;
    else if (sign !== 0) persistenceBars = 1;
    else persistenceBars = 0;
    prevSign = sign;

    const warmupSatisfied = r.state !== 'WARMUP' && m.histogram !== null;
    const decelerationFlag =
      acceleration !== null &&
      magnitudeNormalized !== null &&
      ((magnitudeNormalized > 0 && acceleration < 0) || (magnitudeNormalized < 0 && acceleration > 0));

    let momentumState: Emp004MomentumMeasurement['momentumState'] = 'INSUFFICIENT_WARMUP';
    if (warmupSatisfied) {
      if (sign > 0) momentumState = acceleration !== null && acceleration >= 0 ? 'ACCELERATING_UP' : 'DECELERATING_UP';
      else if (sign < 0) momentumState = acceleration !== null && acceleration <= 0 ? 'ACCELERATING_DOWN' : 'DECELERATING_DOWN';
      else momentumState = 'FLAT_NEUTRAL';
    }

    // Never treat overbought/oversold as confirmed reversal
    let signalClassification: Emp004MomentumMeasurement['signalClassification'] = 'NO_SIGNAL';
    let reversalCharacteristic: Emp004MomentumMeasurement['reversalCharacteristic'] = 'NONE';
    if (r.value !== null) {
      if (r.value >= 70) {
        signalClassification = 'OVERBOUGHT_EXTREME_UNCONFIRMED';
        reversalCharacteristic = 'EXTREME_WITHOUT_REVERSAL_PROOF';
      } else if (r.value <= 30) {
        signalClassification = 'OVERSOLD_EXTREME_UNCONFIRMED';
        reversalCharacteristic = 'EXTREME_WITHOUT_REVERSAL_PROOF';
      } else if (magnitudeNormalized !== null && Math.abs(magnitudeNormalized) >= 1.5 && !decelerationFlag) {
        signalClassification = 'EXPANSION_IMPULSE';
      } else if (decelerationFlag) {
        signalClassification = 'MEAN_REVERTING_DRIFT';
        reversalCharacteristic = 'MOMENTUM_DIVERGENCE_CANDIDATE';
      }
    }

    return {
      timestamp: c.timestamp,
      warmupSatisfied,
      indicatorValues: {
        rsi14: r.value !== null ? ROUND6(r.value) : null,
        rsiState: r.state,
        macdLine: m.line !== null ? ROUND6(m.line) : null,
        macdSignal: m.signal !== null ? ROUND6(m.signal) : null,
        macdHistogram: m.histogram !== null ? ROUND6(m.histogram) : null,
        stochK: st.k !== null ? ROUND6(st.k) : null,
        stochD: st.d !== null ? ROUND6(st.d) : null,
        stochState: st.state,
        stochRsi: sRsi.value !== null ? ROUND6(sRsi.value) : null,
        roc10: rocVal !== null ? ROUND6(rocVal) : null,
        momentum10: momVal !== null ? ROUND6(momVal) : null,
      },
      momentumState,
      signalClassification,
      outcomeProbability: 'INSUFFICIENT DATA – NO CALIBRATED PROBABILITY',
      direction: sign > 0 ? 'POSITIVE' : sign < 0 ? 'NEGATIVE' : 'NEUTRAL',
      magnitudeNormalized,
      acceleration,
      decelerationFlag,
      persistenceBars,
      reversalCharacteristic,
      lagBars: Math.max(rsiPeriod, macdSlow),
      reliabilityNote: 'Correlated oscillators counted as single dependency cluster unless proven incremental OOS',
    };
  });
}
