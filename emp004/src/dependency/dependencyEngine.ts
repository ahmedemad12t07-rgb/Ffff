import { evaluateMomentumSeries } from '../momentum/momentumEngine.ts';
import {
  computePearson,
  computeSpearman,
  ROUND6,
} from '../quant-core/indicators/mathCore.ts';
import { evaluateTrendStrengthSeries } from '../trend-strength/trendStrengthEngine.ts';
import { evaluateVolatilitySeries } from '../volatility/volatilityEngine.ts';
import type {
  Emp004Candle,
  Emp004DependencyClass,
  Emp004DependencyPair,
} from '../types/contracts.ts';

/** Quantile-binned Shannon Mutual Information in bits */
export function computeMutualInformationBits(xs: number[], ys: number[], bins = 4): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 20) return null;

  const binSeries = (arr: number[]) => {
    const sorted = [...arr].sort((a, b) => a - b);
    return arr.map((v) => {
      for (let b = 1; b < bins; b++) {
        const thresh = sorted[Math.floor((b * (sorted.length - 1)) / bins)];
        if (v <= thresh) return b - 1;
      }
      return bins - 1;
    });
  };

  const bx = binSeries(xs.slice(0, n));
  const by = binSeries(ys.slice(0, n));
  const joint = new Map<string, number>();
  const px = new Map<number, number>();
  const py = new Map<number, number>();

  for (let i = 0; i < n; i++) {
    const key = `${bx[i]}_${by[i]}`;
    joint.set(key, (joint.get(key) || 0) + 1);
    px.set(bx[i], (px.get(bx[i]) || 0) + 1);
    py.set(by[i], (py.get(by[i]) || 0) + 1);
  }

  let mi = 0;
  for (const [k, cnt] of joint.entries()) {
    const [ix, iy] = k.split('_').map(Number);
    const pxy = cnt / n;
    const pX = (px.get(ix) || 1) / n;
    const pY = (py.get(iy) || 1) / n;
    mi += pxy * Math.log2(pxy / (pX * pY));
  }
  return Math.max(0, ROUND6(mi));
}

function logisticSignPredictAccuracy(features: number[][], targets: number[], splitIdx: number): number {
  if (splitIdx < 15 || features.length - splitIdx < 10) return 0.5;
  const cols = features[0].length;
  // Simple standardized linear mean-difference classifier trained strictly on [0..splitIdx-1]
  const weights = new Array<number>(cols).fill(0);
  for (let c = 0; c < cols; c++) {
    let posSum = 0;
    let posCnt = 0;
    let negSum = 0;
    let negCnt = 0;
    for (let i = 0; i < splitIdx; i++) {
      if (targets[i] === 1) {
        posSum += features[i][c];
        posCnt++;
      } else {
        negSum += features[i][c];
        negCnt++;
      }
    }
    const posMean = posCnt > 0 ? posSum / posCnt : 0;
    const negMean = negCnt > 0 ? negSum / negCnt : 0;
    weights[c] = posMean - negMean;
  }

  let correct = 0;
  let total = 0;
  for (let i = splitIdx; i < features.length; i++) {
    let score = 0;
    for (let c = 0; c < cols; c++) score += weights[c] * features[i][c];
    const pred = score >= 0 ? 1 : 0;
    if (pred === targets[i]) correct++;
    total++;
  }
  return total > 0 ? correct / total : 0.5;
}

export function evaluateIndicatorDependencies(
  candles: Emp004Candle[],
  horizonBars = 5
): {
  pairs: Emp004DependencyPair[];
  sampleCount: number;
  baselineOosAccuracy: number;
} {
  const mom = evaluateMomentumSeries(candles);
  const vol = evaluateVolatilitySeries(candles);
  const trend = evaluateTrendStrengthSeries(candles);

  // Align complete feature rows with future OOS target (Close[t+h] > Close[t])
  const rows: Array<{
    rsi14: number;
    stochK: number;
    roc10: number;
    macdHist: number;
    atrPct: number;
    bbWidth: number;
    adx14: number;
    volRegimeHigh: number;
    targetUp: number;
  }> = [];

  for (let i = 0; i + horizonBars < candles.length; i++) {
    const r = mom[i].indicatorValues.rsi14;
    const st = mom[i].indicatorValues.stochK;
    const roc = mom[i].indicatorValues.roc10;
    const macdH = mom[i].indicatorValues.macdHistogram;
    const atrP = vol[i].atrPct;
    const bbw = vol[i].bollinger.widthPct;
    const adx = trend[i].adx14;

    if (
      r === null ||
      st === null ||
      roc === null ||
      macdH === null ||
      atrP === null ||
      bbw === null ||
      adx === null
    ) {
      continue;
    }

    rows.push({
      rsi14: r,
      stochK: st,
      roc10: roc,
      macdHist: macdH,
      atrPct: atrP,
      bbWidth: bbw,
      adx14: adx,
      volRegimeHigh: ['ELEVATED', 'HIGH', 'EXTREME'].includes(vol[i].regime) ? 1 : 0,
      targetUp: candles[i + horizonBars].close > candles[i].close ? 1 : 0,
    });
  }

  if (rows.length < 30) {
    return {
      sampleCount: rows.length,
      baselineOosAccuracy: 0.5,
      pairs: [
        {
          featureA: 'RSI(14)',
          featureB: 'Stochastic(%K)',
          pearson: null,
          spearman: null,
          rollingCorrLatest: null,
          rollingCorrMean: null,
          mutualInformationBits: null,
          conditionalInformationBits: null,
          ablationDeltaAccuracy: null,
          incrementalPredictiveValue: null,
          stabilityAcrossRegimes: 'INSUFFICIENT',
          classification: 'INSUFFICIENT EVIDENCE',
          negativeFindingNote: `العينة المكتملة (${rows.length}) أقل من الحد الأدنى المطلوب (30) لتقييم الاعتمادية.`,
        },
      ],
    };
  }

  const splitIdx = Math.floor(rows.length * 0.65);
  const targets = rows.map((r) => r.targetUp);
  const majorityUp = targets.slice(0, splitIdx).filter((t) => t === 1).length >= splitIdx / 2 ? 1 : 0;
  let baseCorrect = 0;
  for (let i = splitIdx; i < rows.length; i++) if (targets[i] === majorityUp) baseCorrect++;
  const baselineOosAccuracy = ROUND6(baseCorrect / (rows.length - splitIdx));

  const featureDefs: Array<{ key: keyof (typeof rows)[number]; label: string }> = [
    { key: 'rsi14', label: 'RSI(14)' },
    { key: 'stochK', label: 'Stochastic(%K)' },
    { key: 'roc10', label: 'ROC(10)' },
    { key: 'macdHist', label: 'MACD_Histogram' },
    { key: 'atrPct', label: 'ATR%' },
    { key: 'bbWidth', label: 'Bollinger_Width%' },
    { key: 'adx14', label: 'ADX(14)' },
  ];

  const fullMatrix = rows.map((r) => featureDefs.map((f) => r[f.key]));
  const fullOosAcc = logisticSignPredictAccuracy(fullMatrix, targets, splitIdx);

  const pairsSpec: Array<[number, number]> = [
    [0, 1], // RSI vs Stoch
    [0, 2], // RSI vs ROC
    [2, 3], // ROC vs MACD Hist
    [4, 5], // ATR% vs BB Width
    [0, 4], // RSI vs ATR%
    [0, 6], // RSI vs ADX
    [4, 6], // ATR% vs ADX
  ];

  const pairs: Emp004DependencyPair[] = pairsSpec.map(([ia, ib]) => {
    const fA = featureDefs[ia];
    const fB = featureDefs[ib];
    const xs = rows.map((r) => r[fA.key]);
    const ys = rows.map((r) => r[fB.key]);

    const pearson = computePearson(xs, ys);
    const spearman = computeSpearman(xs, ys);
    const mi = computeMutualInformationBits(xs, ys);

    // Rolling correlation (window = 20)
    const rollingVals: number[] = [];
    for (let i = 19; i < rows.length; i++) {
      const c = computePearson(xs.slice(i - 19, i + 1), ys.slice(i - 19, i + 1));
      if (c !== null) rollingVals.push(c);
    }
    const rollingCorrLatest = rollingVals.length > 0 ? ROUND6(rollingVals[rollingVals.length - 1]) : null;
    const rollingCorrMean =
      rollingVals.length > 0 ? ROUND6(rollingVals.reduce((a, b) => a + b, 0) / rollingVals.length) : null;

    // Conditional MI split by high/low volatility regime
    const lowRegIdx = rows.map((r, i) => (r.volRegimeHigh === 0 ? i : -1)).filter((i) => i >= 0);
    const highRegIdx = rows.map((r, i) => (r.volRegimeHigh === 1 ? i : -1)).filter((i) => i >= 0);
    const corrLow =
      lowRegIdx.length >= 12
        ? computePearson(
            lowRegIdx.map((i) => xs[i]),
            lowRegIdx.map((i) => ys[i])
          )
        : null;
    const corrHigh =
      highRegIdx.length >= 12
        ? computePearson(
            highRegIdx.map((i) => xs[i]),
            highRegIdx.map((i) => ys[i])
          )
        : null;

    const miLow =
      lowRegIdx.length >= 20
        ? computeMutualInformationBits(
            lowRegIdx.map((i) => xs[i]),
            lowRegIdx.map((i) => ys[i])
          )
        : null;
    const miHigh =
      highRegIdx.length >= 20
        ? computeMutualInformationBits(
            highRegIdx.map((i) => xs[i]),
            highRegIdx.map((i) => ys[i])
          )
        : null;
    const condMi =
      miLow !== null && miHigh !== null
        ? ROUND6((miLow * lowRegIdx.length + miHigh * highRegIdx.length) / rows.length)
        : mi;

    // Ablation delta: accuracy drop when removing featureB from full model
    const ablatedMatrix = rows.map((r) => featureDefs.filter((_, idx) => idx !== ib).map((f) => r[f.key]));
    const ablatedAcc = logisticSignPredictAccuracy(ablatedMatrix, targets, splitIdx);
    const ablationDeltaAccuracy = ROUND6(fullOosAcc - ablatedAcc);
    const incrementalPredictiveValue = ROUND6(fullOosAcc - baselineOosAccuracy);

    const stabilityAcrossRegimes: Emp004DependencyPair['stabilityAcrossRegimes'] =
      corrLow === null || corrHigh === null
        ? 'INSUFFICIENT'
        : Math.abs(corrLow - corrHigh) <= 0.25
          ? 'STABLE'
          : 'REGIME_DEPENDENT';

    const absP = Math.abs(pearson ?? 0);
    let classification: Emp004DependencyClass;
    let negativeFindingNote = 'لا توجد ملاحظة سلبية خاصة.';

    if (ablationDeltaAccuracy <= 0 && incrementalPredictiveValue <= 0.01) {
      classification = 'NO DEMONSTRATED INCREMENTAL VALUE';
      negativeFindingNote = `النتيجة السلبية محفوظة: إزالة ${fB.label} لم تخفض الدقة خارج العينة عن الأساس (${baselineOosAccuracy}).`;
    } else if (absP >= 0.75 || (mi !== null && mi >= 0.65)) {
      classification = 'HIGHLY REDUNDANT';
      negativeFindingNote = `تكرار إحصائي مرتفع (r=${pearson !== null ? ROUND6(pearson) : 'N/A'}) — لا يجوز عده دليلاً مستقلاً.`;
    } else if (absP >= 0.45) {
      classification = 'PARTIALLY REDUNDANT';
    } else {
      classification = 'UNIQUE INFORMATION';
    }

    return {
      featureA: fA.label,
      featureB: fB.label,
      pearson: pearson !== null ? ROUND6(pearson) : null,
      spearman: spearman !== null ? ROUND6(spearman) : null,
      rollingCorrLatest,
      rollingCorrMean,
      mutualInformationBits: mi,
      conditionalInformationBits: condMi,
      ablationDeltaAccuracy,
      incrementalPredictiveValue,
      stabilityAcrossRegimes,
      classification,
      negativeFindingNote,
    };
  });

  return {
    sampleCount: rows.length,
    baselineOosAccuracy,
    pairs,
  };
}
