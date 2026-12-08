import crypto from 'crypto';
import { db } from '../db.ts';
import type {
  CanonicalCandle,
  Emp001Timeframe,
  RegimeAndLiquidityAssessment,
  StructuralEvent,
  StructureRegimeClassification,
  SwingPoint,
} from './types.ts';

export interface SwingConfigParams {
  paramVersion: string;
  atrPeriod: number;
  dcVolatilityMult: number;
  minSwingBars: number;
  validationStatus: string;
}

export function getActiveSwingConfig(paramVersion = 'DC-VOL-PROV-0.1.0'): SwingConfigParams {
  const row = db
    .prepare(`SELECT * FROM emp001_config_versions WHERE param_version = ?`)
    .get(paramVersion) as
    | {
        param_version: string;
        atr_period: number;
        dc_volatility_mult: number;
        min_swing_bars: number;
        validation_status: string;
      }
    | undefined;

  if (!row) {
    return {
      paramVersion: 'DC-VOL-PROV-0.1.0',
      atrPeriod: 14,
      dcVolatilityMult: 1.25,
      minSwingBars: 2,
      validationStatus: 'UNVALIDATED',
    };
  }
  return {
    paramVersion: row.param_version,
    atrPeriod: row.atr_period,
    dcVolatilityMult: row.dc_volatility_mult,
    minSwingBars: row.min_swing_bars,
    validationStatus: row.validation_status,
  };
}

/**
 * Wilder RMA ATR (Deterministic, Causal)
 */
export function computeWilderAtr(candles: CanonicalCandle[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length < 2) return out;

  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevC = candles[i - 1].close;
    const val = Math.max(c.high - c.low, Math.abs(c.high - prevC), Math.abs(c.low - prevC));
    tr.push(val);
  }

  if (candles.length <= period) return out;
  let atr = tr.slice(1, period + 1).reduce((s, v) => s + v, 0) / period;
  out[period] = Number(atr.toFixed(4));
  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = Number(atr.toFixed(4));
  }
  return out;
}

/**
 * Primary Swing Engine: Causal Directional Change with Volatility Normalization
 * Strictly separates CANDIDATE vs CONFIRMED and preserves point-in-time non-rewriting confirmation timestamps.
 */
export function detectCausalDcVolatilitySwings(
  candles: CanonicalCandle[],
  runId: string,
  config: SwingConfigParams,
  evaluationTimeMs: number
): {
  swings: SwingPoint[];
  atrSeries: Array<number | null>;
  excludedFutureCandles: number;
  excludedIncompleteCandles: number;
} {
  const eligible = candles.filter((c) => {
    const availMs = Date.parse(c.availability_time);
    return Number.isFinite(availMs) && availMs <= evaluationTimeMs && c.completeness_status === 'COMPLETE';
  });
  const excludedFutureCandles = candles.filter((c) => Date.parse(c.availability_time) > evaluationTimeMs).length;
  const excludedIncompleteCandles = candles.filter(
    (c) => Date.parse(c.availability_time) <= evaluationTimeMs && c.completeness_status !== 'COMPLETE'
  ).length;

  const atrSeries = computeWilderAtr(eligible, config.atrPeriod);
  const swings: SwingPoint[] = [];
  if (eligible.length < config.atrPeriod + 3) {
    return { swings, atrSeries, excludedFutureCandles, excludedIncompleteCandles };
  }

  const startIdx = config.atrPeriod;
  let trendDir: 'UP' | 'DOWN' = eligible[startIdx].close >= eligible[startIdx - 1].close ? 'UP' : 'DOWN';
  let extremeIdx = startIdx;
  let extremePrice = trendDir === 'UP' ? eligible[startIdx].high : eligible[startIdx].low;

  const algoVer = 'CAUSAL-DC-VOL-1.0.0';

  for (let i = startIdx + 1; i < eligible.length; i++) {
    const bar = eligible[i];
    const atr = atrSeries[i] ?? atrSeries[i - 1] ?? Math.max(1, bar.high - bar.low);
    const threshold = Number((atr * config.dcVolatilityMult).toFixed(4));

    if (trendDir === 'UP') {
      if (bar.high > extremePrice) {
        extremePrice = bar.high;
        extremeIdx = i;
      } else if (extremePrice - bar.low >= threshold && i - extremeIdx >= config.minSwingBars) {
        // Confirm the Swing HIGH causally at bar i (NEVER backdate confirmation_time!)
        const refBar = eligible[extremeIdx];
        swings.push({
          swing_id: `E1SW-${runId}-${swings.length + 1}`,
          run_id: runId,
          dataset_id: refBar.dataset_id,
          timeframe: refBar.timeframe,
          method: 'CAUSAL_DC_VOLATILITY',
          direction: 'HIGH',
          state: 'CONFIRMED',
          price: extremePrice,
          atr_at_event: atr,
          volatility_threshold: threshold,
          reference_candle_id: refBar.candle_id,
          confirmation_candle_id: bar.candle_id,
          candidate_time: refBar.candle_close_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: algoVer,
          parameter_version: config.paramVersion,
          hierarchy: 'EXTERNAL',
        });
        trendDir = 'DOWN';
        extremeIdx = i;
        extremePrice = bar.low;
      }
    } else {
      if (bar.low < extremePrice) {
        extremePrice = bar.low;
        extremeIdx = i;
      } else if (bar.high - extremePrice >= threshold && i - extremeIdx >= config.minSwingBars) {
        const refBar = eligible[extremeIdx];
        swings.push({
          swing_id: `E1SW-${runId}-${swings.length + 1}`,
          run_id: runId,
          dataset_id: refBar.dataset_id,
          timeframe: refBar.timeframe,
          method: 'CAUSAL_DC_VOLATILITY',
          direction: 'LOW',
          state: 'CONFIRMED',
          price: extremePrice,
          atr_at_event: atr,
          volatility_threshold: threshold,
          reference_candle_id: refBar.candle_id,
          confirmation_candle_id: bar.candle_id,
          candidate_time: refBar.candle_close_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: algoVer,
          parameter_version: config.paramVersion,
          hierarchy: 'EXTERNAL',
        });
        trendDir = 'UP';
        extremeIdx = i;
        extremePrice = bar.high;
      }
    }
  }

  // Append active unconfirmed candidate at current evaluation frontier
  const candBar = eligible[extremeIdx];
  const lastBar = eligible[eligible.length - 1];
  swings.push({
    swing_id: `E1SW-${runId}-CAND`,
    run_id: runId,
    dataset_id: candBar.dataset_id,
    timeframe: candBar.timeframe,
    method: 'CAUSAL_DC_VOLATILITY',
    direction: trendDir === 'UP' ? 'HIGH' : 'LOW',
    state: 'CANDIDATE',
    price: extremePrice,
    atr_at_event: atrSeries[eligible.length - 1],
    volatility_threshold: atrSeries[eligible.length - 1]
      ? Number((atrSeries[eligible.length - 1]! * config.dcVolatilityMult).toFixed(4))
      : null,
    reference_candle_id: candBar.candle_id,
    confirmation_candle_id: null,
    candidate_time: candBar.candle_close_time,
    confirmation_time: null,
    availability_time: lastBar.availability_time,
    algorithm_version: algoVer,
    parameter_version: config.paramVersion,
    hierarchy: 'INTERNAL',
  });

  // Label HH / HL / LH / LL / EQH / EQL on CONFIRMED swings
  let prevHigh: number | null = null;
  let prevLow: number | null = null;
  for (const sw of swings) {
    if (sw.state !== 'CONFIRMED') continue;
    const eqTol = (sw.atr_at_event ?? 2.0) * 0.35;
    if (sw.direction === 'HIGH') {
      if (prevHigh === null) sw.label_tag = 'INITIAL';
      else if (Math.abs(sw.price - prevHigh) <= eqTol) sw.label_tag = 'EQH';
      else if (sw.price > prevHigh) sw.label_tag = 'HH';
      else sw.label_tag = 'LH';
      prevHigh = sw.price;
    } else {
      if (prevLow === null) sw.label_tag = 'INITIAL';
      else if (Math.abs(sw.price - prevLow) <= eqTol) sw.label_tag = 'EQL';
      else if (sw.price > prevLow) sw.label_tag = 'HL';
      else sw.label_tag = 'LL';
      prevLow = sw.price;
    }
  }

  return { swings, atrSeries, excludedFutureCandles, excludedIncompleteCandles };
}

/**
 * Research Comparison Only: Classic Symmetrical Fractal (NEVER live causal source due to lag=left/right bars)
 */
export function detectFractalResearchOnly(candles: CanonicalCandle[], runId: string, wing = 2): SwingPoint[] {
  const out: SwingPoint[] = [];
  for (let i = wing; i < candles.length - wing; i++) {
    const mid = candles[i];
    const conf = candles[i + wing];
    let isHigh = true;
    let isLow = true;
    for (let k = i - wing; k <= i + wing; k++) {
      if (k === i) continue;
      if (candles[k].high >= mid.high) isHigh = false;
      if (candles[k].low <= mid.low) isLow = false;
    }
    if (isHigh || isLow) {
      out.push({
        swing_id: `E1FRAC-${runId}-${i}`,
        run_id: runId,
        dataset_id: mid.dataset_id,
        timeframe: mid.timeframe,
        method: 'FRACTAL_RESEARCH_ONLY',
        direction: isHigh ? 'HIGH' : 'LOW',
        state: 'CONFIRMED',
        price: isHigh ? mid.high : mid.low,
        atr_at_event: null,
        volatility_threshold: null,
        reference_candle_id: mid.candle_id,
        confirmation_candle_id: conf.candle_id,
        candidate_time: mid.candle_close_time,
        confirmation_time: conf.availability_time,
        availability_time: conf.availability_time,
        algorithm_version: 'FRACTAL-RESEARCH-ONLY-1.0',
        parameter_version: `WING-${wing}`,
      });
    }
  }
  return out;
}

/**
 * Market Structure Classifier + Strictly Separated BOS / CHOCH / MSS Event Detectors
 */
export function classifyStructureAndDetectEvents(params: {
  candles: CanonicalCandle[];
  swings: SwingPoint[];
  atrSeries: Array<number | null>;
  runId: string;
  timeframe: Emp001Timeframe;
}): {
  structureClassification: StructureRegimeClassification;
  dominantDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  events: StructuralEvent[];
  regimeAndLiquidity: RegimeAndLiquidityAssessment;
} {
  const confirmed = params.swings.filter((s) => s.state === 'CONFIRMED');
  const highs = confirmed.filter((s) => s.direction === 'HIGH');
  const lows = confirmed.filter((s) => s.direction === 'LOW');
  const events: StructuralEvent[] = [];

  // Default honest fallback if evidence insufficient
  let structureClassification: StructureRegimeClassification = 'AMBIGUOUS_OR_UNKNOWN';
  let dominantDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';

  if (highs.length >= 2 && lows.length >= 2) {
    const lastH = highs[highs.length - 1];
    const prevH = highs[highs.length - 2];
    const lastL = lows[lows.length - 1];
    const prevL = lows[lows.length - 2];

    if (lastH.label_tag === 'HH' && lastL.label_tag === 'HL') {
      structureClassification = 'CONTINUATION';
      dominantDirection = 'BULLISH';
    } else if (lastH.label_tag === 'LH' && lastL.label_tag === 'LL') {
      structureClassification = 'CONTINUATION';
      dominantDirection = 'BEARISH';
    } else if (lastH.label_tag === 'EQH' || lastL.label_tag === 'EQL') {
      structureClassification = 'RANGE';
    } else if ((prevH.label_tag === 'HH' && lastH.label_tag === 'LH') || (prevL.label_tag === 'LL' && lastL.label_tag === 'HL')) {
      structureClassification = 'WEAKENING';
    } else if ((lastH.label_tag === 'HH' && lastL.label_tag === 'LL') || (lastH.label_tag === 'LH' && lastL.label_tag === 'HL')) {
      structureClassification = 'TRANSITION';
    }
  }

  // Causal candle-by-candle BOS, CHOCH, MSS detection against prior CONFIRMED swings whose confirmation_time <= candle.availability_time
  let activeTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let lastChochSide: 'BULLISH' | 'BEARISH' | null = null;
  let lastChochTs = 0;
  const triggeredSwingIds = new Set<string>();

  for (let i = 1; i < params.candles.length; i++) {
    const bar = params.candles[i];
    if (bar.completeness_status !== 'COMPLETE') continue;
    const barAvailMs = Date.parse(bar.availability_time);
    const atr = params.atrSeries[i] ?? 2.5;

    const priorConfirmedHighs = highs.filter((s) => Date.parse(s.confirmation_time || s.availability_time) <= barAvailMs);
    const priorConfirmedLows = lows.filter((s) => Date.parse(s.confirmation_time || s.availability_time) <= barAvailMs);
    if (priorConfirmedHighs.length === 0 || priorConfirmedLows.length === 0) continue;

    const refHigh = priorConfirmedHighs[priorConfirmedHighs.length - 1];
    const refLow = priorConfirmedLows[priorConfirmedLows.length - 1];

    if (activeTrend === 'NEUTRAL' && priorConfirmedHighs.length >= 2 && priorConfirmedLows.length >= 2) {
      const h1 = priorConfirmedHighs[priorConfirmedHighs.length - 1].price;
      const h0 = priorConfirmedHighs[priorConfirmedHighs.length - 2].price;
      const l1 = priorConfirmedLows[priorConfirmedLows.length - 1].price;
      const l0 = priorConfirmedLows[priorConfirmedLows.length - 2].price;
      if (h1 > h0 && l1 > l0) activeTrend = 'BULLISH';
      else if (h1 < h0 && l1 < l0) activeTrend = 'BEARISH';
    }

    // 1. Bullish Break above latest confirmed Swing High
    if (!triggeredSwingIds.has(refHigh.swing_id) && bar.close > refHigh.price) {
      triggeredSwingIds.add(refHigh.swing_id);
      const breakDist = bar.close - refHigh.price;
      const bodyImpulse = Math.abs(bar.close - bar.open);

      if (activeTrend === 'BULLISH') {
        // Continuation Break of Structure (BOS)
        events.push({
          event_id: `E1EVT-${params.runId}-${events.length + 1}`,
          run_id: params.runId,
          dataset_id: bar.dataset_id,
          instrument: 'XAUUSD',
          timeframe: params.timeframe,
          event_type: 'BOS',
          direction: 'BULLISH',
          reference_structure: `Continuation close above Swing High ${refHigh.price} (${refHigh.swing_id})`,
          swing_ids: [refHigh.swing_id],
          candle_ids: [refHigh.reference_candle_id, bar.candle_id],
          event_time: bar.candle_close_time,
          detection_time: bar.availability_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: 'BOS-CAUSAL-1.0',
          confirmation_rule: 'Completed candle close strictly > prior confirmed external high in BULLISH trend',
          invalidation_rule: `Reversal close below prior higher low (${refLow.price})`,
          evidence_quality: breakDist >= 0.25 * atr ? 'STRONG' : 'MODERATE',
          confidence_category: 'UNVALIDATED',
          break_price: refHigh.price,
        });
      } else if (activeTrend === 'BEARISH') {
        // First break of opposing structural high in bearish regime -> CHOCH (distinct from MSS!)
        events.push({
          event_id: `E1EVT-${params.runId}-${events.length + 1}`,
          run_id: params.runId,
          dataset_id: bar.dataset_id,
          instrument: 'XAUUSD',
          timeframe: params.timeframe,
          event_type: 'CHOCH',
          direction: 'BULLISH',
          reference_structure: `Initial counter-trend break above LH ${refHigh.price} (${refHigh.swing_id})`,
          swing_ids: [refHigh.swing_id, refLow.swing_id],
          candle_ids: [refHigh.reference_candle_id, bar.candle_id],
          event_time: bar.candle_close_time,
          detection_time: bar.availability_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: 'CHOCH-CAUSAL-1.0',
          confirmation_rule: 'First completed close > prior lower-high within BEARISH structure (character change only)',
          invalidation_rule: `New lower low close below ${refLow.price}`,
          evidence_quality: 'MODERATE',
          confidence_category: 'UNVALIDATED',
          break_price: refHigh.price,
        });
        lastChochSide = 'BULLISH';
        lastChochTs = bar.ts;
        activeTrend = 'BULLISH';
      }

      // Separate MSS detector: requires prior CHOCH/shift within recent window + impulsive displacement >= 0.9 * ATR
      if (lastChochSide === 'BULLISH' && bar.ts >= lastChochTs && bodyImpulse >= 0.9 * atr && priorConfirmedLows.length >= 2) {
        events.push({
          event_id: `E1EVT-${params.runId}-${events.length + 1}`,
          run_id: params.runId,
          dataset_id: bar.dataset_id,
          instrument: 'XAUUSD',
          timeframe: params.timeframe,
          event_type: 'MSS',
          direction: 'BULLISH',
          reference_structure: `Impulsive Market Structure Shift above ${refHigh.price} with displacement=${bodyImpulse.toFixed(2)} >= 0.9*ATR`,
          swing_ids: [refHigh.swing_id, refLow.swing_id],
          candle_ids: [bar.candle_id],
          event_time: bar.candle_close_time,
          detection_time: bar.availability_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: 'MSS-CAUSAL-1.0',
          confirmation_rule: 'Requires BOTH prior CHOCH regime transition AND impulsive body displacement >= 0.9*ATR',
          invalidation_rule: `Close back below shifted higher low ${refLow.price}`,
          evidence_quality: 'STRONG',
          confidence_category: 'UNVALIDATED',
          break_price: refHigh.price,
        });
        structureClassification = 'REVERSAL';
        lastChochSide = null;
      }
    }

    // 2. Bearish Break below latest confirmed Swing Low
    if (!triggeredSwingIds.has(refLow.swing_id) && bar.close < refLow.price) {
      triggeredSwingIds.add(refLow.swing_id);
      const breakDist = refLow.price - bar.close;
      const bodyImpulse = Math.abs(bar.close - bar.open);

      if (activeTrend === 'BEARISH') {
        events.push({
          event_id: `E1EVT-${params.runId}-${events.length + 1}`,
          run_id: params.runId,
          dataset_id: bar.dataset_id,
          instrument: 'XAUUSD',
          timeframe: params.timeframe,
          event_type: 'BOS',
          direction: 'BEARISH',
          reference_structure: `Continuation close below Swing Low ${refLow.price} (${refLow.swing_id})`,
          swing_ids: [refLow.swing_id],
          candle_ids: [refLow.reference_candle_id, bar.candle_id],
          event_time: bar.candle_close_time,
          detection_time: bar.availability_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: 'BOS-CAUSAL-1.0',
          confirmation_rule: 'Completed candle close strictly < prior confirmed external low in BEARISH trend',
          invalidation_rule: `Reversal close above prior lower high (${refHigh.price})`,
          evidence_quality: breakDist >= 0.25 * atr ? 'STRONG' : 'MODERATE',
          confidence_category: 'UNVALIDATED',
          break_price: refLow.price,
        });
      } else if (activeTrend === 'BULLISH') {
        events.push({
          event_id: `E1EVT-${params.runId}-${events.length + 1}`,
          run_id: params.runId,
          dataset_id: bar.dataset_id,
          instrument: 'XAUUSD',
          timeframe: params.timeframe,
          event_type: 'CHOCH',
          direction: 'BEARISH',
          reference_structure: `Initial counter-trend break below HL ${refLow.price} (${refLow.swing_id})`,
          swing_ids: [refLow.swing_id, refHigh.swing_id],
          candle_ids: [refLow.reference_candle_id, bar.candle_id],
          event_time: bar.candle_close_time,
          detection_time: bar.availability_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: 'CHOCH-CAUSAL-1.0',
          confirmation_rule: 'First completed close < prior higher-low within BULLISH structure (character change only)',
          invalidation_rule: `New higher high close above ${refHigh.price}`,
          evidence_quality: 'MODERATE',
          confidence_category: 'UNVALIDATED',
          break_price: refLow.price,
        });
        lastChochSide = 'BEARISH';
        lastChochTs = bar.ts;
        activeTrend = 'BEARISH';
      }

      if (lastChochSide === 'BEARISH' && bar.ts >= lastChochTs && bodyImpulse >= 0.9 * atr && priorConfirmedHighs.length >= 2) {
        events.push({
          event_id: `E1EVT-${params.runId}-${events.length + 1}`,
          run_id: params.runId,
          dataset_id: bar.dataset_id,
          instrument: 'XAUUSD',
          timeframe: params.timeframe,
          event_type: 'MSS',
          direction: 'BEARISH',
          reference_structure: `Impulsive Market Structure Shift below ${refLow.price} with displacement=${bodyImpulse.toFixed(2)} >= 0.9*ATR`,
          swing_ids: [refLow.swing_id, refHigh.swing_id],
          candle_ids: [bar.candle_id],
          event_time: bar.candle_close_time,
          detection_time: bar.availability_time,
          confirmation_time: bar.availability_time,
          availability_time: bar.availability_time,
          algorithm_version: 'MSS-CAUSAL-1.0',
          confirmation_rule: 'Requires BOTH prior CHOCH regime transition AND impulsive body displacement >= 0.9*ATR',
          invalidation_rule: `Close back above shifted lower high ${refHigh.price}`,
          evidence_quality: 'STRONG',
          confidence_category: 'UNVALIDATED',
          break_price: refLow.price,
        });
        structureClassification = 'REVERSAL';
        lastChochSide = null;
      }
    }

    // Wick-only test without close -> explicit NOT CONFIRMED (anti-guessing rule)
    if (bar.high > refHigh.price && bar.close <= refHigh.price && events.length < 40) {
      events.push({
        event_id: `E1EVT-${params.runId}-${crypto.randomBytes(2).toString('hex')}`,
        run_id: params.runId,
        dataset_id: bar.dataset_id,
        instrument: 'XAUUSD',
        timeframe: params.timeframe,
        event_type: 'NOT CONFIRMED',
        direction: 'NEUTRAL',
        reference_structure: `Wick pierce above ${refHigh.price} without candle close confirmation`,
        swing_ids: [refHigh.swing_id],
        candle_ids: [bar.candle_id],
        event_time: bar.candle_close_time,
        detection_time: bar.availability_time,
        confirmation_time: null,
        availability_time: bar.availability_time,
        algorithm_version: 'STRICT-CLOSE-GUARD-1.0',
        confirmation_rule: 'Wick breach alone does NOT confirm BOS/CHOCH',
        invalidation_rule: 'Remains NOT CONFIRMED until completed body close',
        evidence_quality: 'WEAK_OR_AMBIGUOUS',
        confidence_category: 'UNVALIDATED',
        break_price: refHigh.price,
      });
    }
  }

  // Regime, Volatility & Observed Equal-H/L Liquidity Cluster Assessment
  const validAtrs = params.atrSeries.filter((x): x is number => x !== null).sort((a, b) => a - b);
  const atrCurrent = params.atrSeries[params.atrSeries.length - 1] ?? null;
  const medianAtr = validAtrs.length > 0 ? validAtrs[Math.floor(validAtrs.length / 2)] : null;
  const atrRatio = atrCurrent !== null && medianAtr && medianAtr > 0 ? Number((atrCurrent / medianAtr).toFixed(3)) : null;

  let regime: RegimeAndLiquidityAssessment['regime'] = 'UNKNOWN';
  if (atrRatio !== null && atrRatio >= 1.75) {
    regime = 'HIGH_VOLATILITY_DISTURBED';
  } else if (structureClassification === 'CONTINUATION') {
    regime = 'TREND';
  } else if (structureClassification === 'RANGE') {
    regime = 'RANGE';
  } else if (structureClassification === 'TRANSITION' || structureClassification === 'REVERSAL' || structureClassification === 'WEAKENING') {
    regime = 'TRANSITION';
  }

  const recentCandles = params.candles.slice(-24);
  const rangeBound =
    recentCandles.length > 0
      ? (() => {
          const hi = Math.max(...recentCandles.map((c) => c.high));
          const lo = Math.min(...recentCandles.map((c) => c.low));
          return { high: hi, low: lo, midpoint: Number(((hi + lo) / 2).toFixed(2)) };
        })()
      : null;

  // Observed Equal Highs/Lows clusters strictly distinguished from unverified resting-order hypotheses
  const observedClusters: RegimeAndLiquidityAssessment['observedLiquidityClusters'] = [];
  const tol = (atrCurrent ?? 2.5) * 0.4;
  for (let i = 1; i < highs.length; i++) {
    if (Math.abs(highs[i].price - highs[i - 1].price) <= tol) {
      observedClusters.push({
        type: 'EQUAL_HIGHS_OBSERVED',
        levelPrice: Number(((highs[i].price + highs[i - 1].price) / 2).toFixed(2)),
        touchCount: 2,
        swingIds: [highs[i - 1].swing_id, highs[i].swing_id],
        observedFactNote: 'حقيقة مرصودة في السعر: قمتان متقاربتان سعرياً ضمن 0.4*ATR؛ لا يثبت وجود سيولة حقيقية في دفتر الأوامر.',
      });
    }
  }
  for (let i = 1; i < lows.length; i++) {
    if (Math.abs(lows[i].price - lows[i - 1].price) <= tol) {
      observedClusters.push({
        type: 'EQUAL_LOWS_OBSERVED',
        levelPrice: Number(((lows[i].price + lows[i - 1].price) / 2).toFixed(2)),
        touchCount: 2,
        swingIds: [lows[i - 1].swing_id, lows[i].swing_id],
        observedFactNote: 'حقيقة مرصودة في السعر: قاعان متقاربان سعرياً ضمن 0.4*ATR؛ لا يثبت وجود أوامر وقف فعلية دون دفتر أوامر.',
      });
    }
  }

  return {
    structureClassification,
    dominantDirection,
    events,
    regimeAndLiquidity: {
      regime,
      atrCurrent,
      atrRatioVsMedian: atrRatio,
      rangeBound,
      observedLiquidityClusters: observedClusters.slice(-6),
      unverifiedHypotheses: [
        'NO_ORDER_BOOK_DEPTH_CONNECTED: أي تفسير لتراكم أوامر وقف الخسارة عند القمم/القيعان المتساوية هو فرضية بحثية غير مؤكدة بدون بيانات عمق السوق.',
      ],
      orderBookConnected: false,
    },
  };
}
