import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import { computeStdDev, ROUND6 } from '../quant-core/indicators/mathCore.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type { Emp004Candle } from '../types/contracts.ts';

export interface Emp004SignalReliabilitySummary {
  horizonBars: number;
  eventsEvaluated: number;
  hitRateVsBaseline: number;
  baselineRate: number;
  meanForwardReturnBps: number;
  stdForwardReturnBps: number;
  meanMfeAtr: number;
  meanMaeAtr: number;
  averageLagBars: number;
  regimeBreakdown: Array<{ regime: string; count: number; hitRate: number }>;
  negativeFindings: string[];
}

export function evaluateSignalReliability(
  candles: Emp004Candle[],
  horizonBars = 10
): Emp004SignalReliabilitySummary {
  const mom = evaluateMomentumSeries(candles);
  const vol = evaluateVolatilitySeries(candles);

  const returnsBps: number[] = [];
  const mfeAtr: number[] = [];
  const maeAtr: number[] = [];
  const hits: number[] = [];
  const allBaseUp: number[] = [];
  const byRegime = new Map<string, number[]>();

  for (let i = 0; i + horizonBars < candles.length; i++) {
    const m = mom[i];
    const v = vol[i];
    if (!m.warmupSatisfied || v.atr14 === null || v.atr14 <= 0) continue;

    const fwdDir = candles[i + horizonBars].close > candles[i].close ? 1 : 0;
    allBaseUp.push(fwdDir);

    if (m.direction === 'NEUTRAL') continue;
    const expectedUp = m.direction === 'POSITIVE' ? 1 : 0;
    const isHit = fwdDir === expectedUp ? 1 : 0;
    hits.push(isHit);

    const signedRetBps =
      ((candles[i + horizonBars].close - candles[i].close) / candles[i].close) *
      10000 *
      (expectedUp === 1 ? 1 : -1);
    returnsBps.push(signedRetBps);

    let maxFav = 0;
    let maxAdv = 0;
    for (let k = 1; k <= horizonBars; k++) {
      const bar = candles[i + k];
      const fav = expectedUp === 1 ? bar.high - candles[i].close : candles[i].close - bar.low;
      const adv = expectedUp === 1 ? candles[i].close - bar.low : bar.high - candles[i].close;
      if (fav > maxFav) maxFav = fav;
      if (adv > maxAdv) maxAdv = adv;
    }
    mfeAtr.push(maxFav / v.atr14);
    maeAtr.push(maxAdv / v.atr14);

    const arr = byRegime.get(v.regime) || [];
    arr.push(isHit);
    byRegime.set(v.regime, arr);
  }

  const baselineRate =
    allBaseUp.length > 0 ? ROUND6(allBaseUp.filter((x) => x === 1).length / allBaseUp.length) : 0.5;
  const hitRate = hits.length > 0 ? ROUND6(hits.filter((x) => x === 1).length / hits.length) : 0;
  const { mean: meanRet, std: stdRet } = computeStdDev(returnsBps, 0);

  const negativeFindings: string[] = [];
  if (hits.length < 30) {
    negativeFindings.push(`حجم العينة (${hits.length}) غير كافٍ لاستخلاص تفوق إحصائي موثوق.`);
  }
  if (hitRate <= baselineRate) {
    negativeFindings.push(`معدل إصابة الإشارة (${hitRate}) لا يتجاوز خط الأساس العشوائي (${baselineRate}).`);
  }

  return {
    horizonBars,
    eventsEvaluated: hits.length,
    hitRateVsBaseline: hitRate,
    baselineRate,
    meanForwardReturnBps: ROUND6(meanRet),
    stdForwardReturnBps: ROUND6(stdRet),
    meanMfeAtr: mfeAtr.length > 0 ? ROUND6(mfeAtr.reduce((a, b) => a + b, 0) / mfeAtr.length) : 0,
    meanMaeAtr: maeAtr.length > 0 ? ROUND6(maeAtr.reduce((a, b) => a + b, 0) / maeAtr.length) : 0,
    averageLagBars: mom[mom.length - 1]?.lagBars ?? 14,
    regimeBreakdown: Array.from(byRegime.entries()).map(([regime, vals]) => ({
      regime,
      count: vals.length,
      hitRate: ROUND6(vals.reduce((a, b) => a + b, 0) / vals.length),
    })),
    negativeFindings,
  };
}
