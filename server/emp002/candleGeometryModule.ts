import type {
  Candle,
  CandleMeasurement,
  CloseQualityAssessment,
  Emp002Direction,
  Emp002SequenceStateName,
} from './types.ts';

function round6(n: number): number {
  return Number(n.toFixed(6));
}

/**
 * Deterministic Wilder ATR (14-period default) over ordered candles
 */
export function computeWilderAtrSeries(candles: Candle[], period = 14): Array<number | null> {
  if (candles.length === 0) return [];
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      trs.push(c.high - c.low);
    } else {
      const prevClose = candles[i - 1].close;
      trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
    }
  }
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let prevAtr = sum / period;
  out[period - 1] = round6(prevAtr);
  for (let i = period; i < candles.length; i++) {
    prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
    out[i] = round6(prevAtr);
  }
  return out;
}

/**
 * Module 3: Exact Deterministic Candle Geometry Engine
 * Strict Zero-Division Protection: When High - Low === 0, returns null ratios & ZERO_RANGE state.
 */
export function computeCandleMeasurements(
  candles: Candle[],
  options?: { rollingWindow?: number; atrPeriod?: number }
): CandleMeasurement[] {
  const rollingWin = options?.rollingWindow ?? 14;
  const atrPeriod = options?.atrPeriod ?? 14;
  const atrSeries = computeWilderAtrSeries(candles, atrPeriod);
  const nowIso = new Date().toISOString();
  const measurements: CandleMeasurement[] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const validNums =
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high >= c.low &&
      c.high >= Math.max(c.open, c.close) &&
      c.low <= Math.min(c.open, c.close);

    if (!validNums) {
      measurements.push({
        measurement_id: `E2MEAS-${c.candle_id}`,
        candle_id: c.candle_id,
        series_id: c.series_id,
        timeframe: c.timeframe,
        ts_ms: c.ts_ms,
        open_time: c.open_time,
        close_time: c.close_time,
        completeness_status: c.completeness_status,
        quality_state: 'INVALID_OHLC',
        signed_body: null,
        abs_body: null,
        range: null,
        upper_wick: null,
        lower_wick: null,
        clv: null,
        body_ratio: null,
        upper_wick_ratio: null,
        lower_wick_ratio: null,
        candle_direction: 'UNKNOWN',
        close_location: 'UNKNOWN',
        atr_14: atrSeries[i],
        atr_normalized_range: null,
        rolling_range_mean: null,
        relative_range: null,
        prev_candle_range_ratio: null,
        prev_candle_body_ratio: null,
        candle_body_expansion: null,
        wick_dominance: 'UNKNOWN',
        version: 'GEOM-2.0.0',
        computed_at: nowIso,
      });
      continue;
    }

    const signedBody = round6(c.close - c.open);
    const absBody = round6(Math.abs(signedBody));
    const range = round6(c.high - c.low);
    const upperWick = round6(c.high - Math.max(c.open, c.close));
    const lowerWick = round6(Math.min(c.open, c.close) - c.low);

    const isZeroRange = range === 0;
    const clv = isZeroRange ? null : round6((c.close - c.low) / range);
    const bodyRatio = isZeroRange ? null : round6(absBody / range);
    const upperWickRatio = isZeroRange ? null : round6(upperWick / range);
    const lowerWickRatio = isZeroRange ? null : round6(lowerWick / range);

    const candleDirection: Emp002Direction =
      signedBody > 0 ? 'BULLISH' : signedBody < 0 ? 'BEARISH' : 'NEUTRAL';

    let closeLocation: CandleMeasurement['close_location'] = 'ZERO_RANGE';
    if (!isZeroRange && clv !== null) {
      if (clv >= 0.999999) closeLocation = 'EXACT_HIGH';
      else if (clv <= 0.000001) closeLocation = 'EXACT_LOW';
      else if (clv >= 2 / 3) closeLocation = 'TOP_THIRD';
      else if (clv <= 1 / 3) closeLocation = 'BOTTOM_THIRD';
      else closeLocation = 'MIDDLE_THIRD';
    }

    const atr14 = atrSeries[i];
    const atrNormalizedRange = atr14 !== null && atr14 > 0 ? round6(range / atr14) : null;

    // Rolling range mean strictly causal over prior [max(0, i-rollingWin) .. i-1]
    let rollingRangeMean: number | null = null;
    if (i > 0) {
      const start = Math.max(0, i - rollingWin);
      let rSum = 0;
      for (let j = start; j < i; j++) rSum += candles[j].high - candles[j].low;
      rollingRangeMean = round6(rSum / (i - start));
    }
    const relativeRange = rollingRangeMean !== null && rollingRangeMean > 0 ? round6(range / rollingRangeMean) : null;

    let prevRangeRatio: number | null = null;
    let prevBodyRatio: number | null = null;
    let bodyExpansion: number | null = null;
    if (i > 0) {
      const prevMeas = measurements[i - 1];
      if (prevMeas.range !== null && prevMeas.range > 0) {
        prevRangeRatio = round6(range / prevMeas.range);
      }
      if (prevMeas.abs_body !== null && prevMeas.abs_body > 0) {
        prevBodyRatio = round6(absBody / prevMeas.abs_body);
      }
      const startB = Math.max(0, i - rollingWin);
      let bSum = 0;
      let bCnt = 0;
      for (let j = startB; j < i; j++) {
        if (measurements[j].abs_body !== null) {
          bSum += measurements[j].abs_body!;
          bCnt++;
        }
      }
      const meanBody = bCnt > 0 ? bSum / bCnt : 0;
      if (meanBody > 0) bodyExpansion = round6(absBody / meanBody);
    }

    let wickDominance: CandleMeasurement['wick_dominance'] = 'ZERO_RANGE';
    if (!isZeroRange && upperWickRatio !== null && lowerWickRatio !== null && bodyRatio !== null) {
      if (bodyRatio >= 0.65) wickDominance = 'BODY_DOMINANT';
      else if (upperWickRatio > lowerWickRatio * 1.4 && upperWickRatio > bodyRatio) wickDominance = 'UPPER_WICK_DOMINANT';
      else if (lowerWickRatio > upperWickRatio * 1.4 && lowerWickRatio > bodyRatio) wickDominance = 'LOWER_WICK_DOMINANT';
      else wickDominance = 'BALANCED';
    }

    measurements.push({
      measurement_id: `E2MEAS-${c.candle_id}`,
      candle_id: c.candle_id,
      series_id: c.series_id,
      timeframe: c.timeframe,
      ts_ms: c.ts_ms,
      open_time: c.open_time,
      close_time: c.close_time,
      completeness_status: c.completeness_status,
      quality_state: isZeroRange ? 'ZERO_RANGE' : c.quality_state,
      signed_body: signedBody,
      abs_body: absBody,
      range,
      upper_wick: upperWick,
      lower_wick: lowerWick,
      clv,
      body_ratio: bodyRatio,
      upper_wick_ratio: upperWickRatio,
      lower_wick_ratio: lowerWickRatio,
      candle_direction: candleDirection,
      close_location: closeLocation,
      atr_14: atr14,
      atr_normalized_range: atrNormalizedRange,
      rolling_range_mean: rollingRangeMean,
      relative_range: relativeRange,
      prev_candle_range_ratio: prevRangeRatio,
      prev_candle_body_ratio: prevBodyRatio,
      candle_body_expansion: bodyExpansion,
      wick_dominance: wickDominance,
      version: 'GEOM-2.0.0',
      computed_at: nowIso,
    });
  }

  return measurements;
}

/**
 * Module 4: Close Quality Engine
 * Exposes quantitative measurements and qualitative evidence separately.
 * Prohibits arbitrary composite score until independent research proves value.
 */
export function assessCloseQuality(
  measurement: CandleMeasurement,
  prevMeasurement: CandleMeasurement | null,
  sequenceContext: Emp002SequenceStateName
): CloseQualityAssessment {
  const supporting: string[] = [];
  const contradictory: string[] = [];

  if (measurement.quality_state === 'ZERO_RANGE' || measurement.clv === null) {
    contradictory.push('نطاق الشمعة صفري (ZERO_RANGE) — لا يمكن تقييم قوة الإغلاق نسبياً.');
  } else {
    if (measurement.candle_direction === 'BULLISH' && measurement.clv >= 0.7) {
      supporting.push(`إغلاق صاعد في الثلث العلوي (CLV=${measurement.clv}).`);
    } else if (measurement.candle_direction === 'BEARISH' && measurement.clv <= 0.3) {
      supporting.push(`إغلاق هابط في الثلث السفلي (CLV=${measurement.clv}).`);
    } else {
      contradictory.push(`موقع الإغلاق غير حاسم بالاتجاه (CLV=${measurement.clv}).`);
    }

    if (measurement.body_ratio !== null && measurement.body_ratio >= 0.65) {
      supporting.push(`هيمنة جسم واضح على النطاق (BodyRatio=${measurement.body_ratio}).`);
    } else if (measurement.body_ratio !== null && measurement.body_ratio < 0.35) {
      contradictory.push(`جسم ضعيف نسبياً مع هيمنة ذيول (BodyRatio=${measurement.body_ratio}).`);
    }

    if (measurement.upper_wick_ratio !== null && measurement.upper_wick_ratio >= 0.4 && measurement.candle_direction === 'BULLISH') {
      contradictory.push(`وجود ذيل علوي مؤثر يقلل من نقاء الإغلاق الصاعد (UpperWickRatio=${measurement.upper_wick_ratio}).`);
    }
    if (measurement.lower_wick_ratio !== null && measurement.lower_wick_ratio >= 0.4 && measurement.candle_direction === 'BEARISH') {
      contradictory.push(`وجود ذيل سفلي مؤثر يقلل من نقاء الإغلاق الهابط (LowerWickRatio=${measurement.lower_wick_ratio}).`);
    }
  }

  let prevRelation = 'NO_PRIOR_CANDLE';
  if (prevMeasurement && measurement.range !== null && prevMeasurement.range !== null && prevMeasurement.range > 0) {
    const ratio = Number((measurement.range / prevMeasurement.range).toFixed(3));
    prevRelation = `RANGE_VS_PREV=${ratio}x, PREV_DIR=${prevMeasurement.candle_direction}`;
  }

  return {
    candle_id: measurement.candle_id,
    close_time: measurement.close_time,
    close_location: measurement.close_location,
    clv: measurement.clv,
    body_ratio: measurement.body_ratio,
    upper_wick_ratio: measurement.upper_wick_ratio,
    lower_wick_ratio: measurement.lower_wick_ratio,
    direction: measurement.candle_direction,
    range_relative_to_atr: measurement.atr_normalized_range,
    prev_candle_relation: prevRelation,
    sequence_context: sequenceContext,
    measurements: {
      clv: measurement.clv,
      body_ratio: measurement.body_ratio,
      upper_wick_ratio: measurement.upper_wick_ratio,
      lower_wick_ratio: measurement.lower_wick_ratio,
      atr_normalized_range: measurement.atr_normalized_range,
      prev_candle_range_ratio: measurement.prev_candle_range_ratio,
    },
    supporting_evidence: supporting,
    contradictory_evidence: contradictory,
    composite_score_enabled: false,
    composite_score_note: 'COMPOSITE_SCORE_DISABLED_PENDING_INDEPENDENT_RESEARCH',
  };
}
