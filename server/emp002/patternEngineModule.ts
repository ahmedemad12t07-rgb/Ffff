import { db } from '../db.ts';
import type {
  Candle,
  CandleMeasurement,
  Emp002Direction,
  Emp002LifecycleState,
  Emp002PatternFamily,
  Emp002Timeframe,
  PatternConfiguration,
  PatternEvent,
  SequenceState,
} from './types.ts';

interface RawDetectedMatch {
  pattern_id: string;
  pattern_name: string;
  family: Emp002PatternFamily;
  direction: Emp002Direction;
  startIndex: number;
  endIndex: number;
  intrabarAmbiguity: boolean;
  invalidationLevelLow?: number;
  invalidationLevelHigh?: number;
  expirationBars: number;
  initialCandidateOnly?: boolean;
  notes: string;
}

/**
 * Modules 7 & 8 + Section 10:
 * Deterministic Pattern Recognition, Completion, Invalidation, Expiration & Intrabar Ambiguity Engine
 * - Never confirms incomplete candles (completeness_status !== 'COMPLETE' -> FORMING/CANDIDATE max)
 * - Never looks into future candles (availability_time <= evaluationTimeMs)
 * - Flags AMBIGUOUS_INTRABAR_SEQUENCE whenever OHLC cannot prove High/Low ordering without Tick Data
 */
export function detectAndTrackPatternLifecycle(params: {
  runId: string;
  seriesId: string;
  timeframe: Emp002Timeframe;
  candles: Candle[];
  measurements: CandleMeasurement[];
  sequenceStates: SequenceState[];
  config: PatternConfiguration;
  evaluationTimeMs: number;
  tickDataAvailable?: boolean;
}): {
  events: PatternEvent[];
  revisions: Array<{
    revision_id: string;
    event_id: string;
    revision_number: number;
    lifecycle_state: Emp002LifecycleState;
    reason: string;
    snapshot_json: string;
    created_at: string;
  }>;
} {
  const { candles, measurements, config, evaluationTimeMs } = params;
  const p = config.parameters;
  const tickAvail = Boolean(params.tickDataAvailable);
  const nowIso = new Date().toISOString();
  const events: PatternEvent[] = [];
  const revisions: Array<{
    revision_id: string;
    event_id: string;
    revision_number: number;
    lifecycle_state: Emp002LifecycleState;
    reason: string;
    snapshot_json: string;
    created_at: string;
  }> = [];

  const getPriorBias = (idx: number): 'BULLISH' | 'BEARISH' | 'NEUTRAL' => {
    const start = Math.max(0, idx - p.minConfirmedSequenceLookback);
    if (idx <= start) return 'NEUTRAL';
    const net = candles[idx - 1].close - candles[start].open;
    const atr = measurements[idx - 1].atr_14 ?? 3.0;
    if (net > atr * 0.35) return 'BULLISH';
    if (net < -atr * 0.35) return 'BEARISH';
    return 'NEUTRAL';
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const m = measurements[i];
    const availMs = Date.parse(c.availability_time);
    if (availMs > evaluationTimeMs) continue; // Strict no look-ahead
    if (m.quality_state === 'INVALID_OHLC' || m.quality_state === 'ZERO_RANGE' || m.range === null || m.body_ratio === null) {
      continue;
    }

    const atr = m.atr_14 ?? (m.rolling_range_mean ?? m.range);
    const priorBias = getPriorBias(i);
    const matches: RawDetectedMatch[] = [];

    // ── SINGLE CANDLE PATTERNS ──────────────────────────────────────────────
    const ur = m.upper_wick_ratio ?? 0;
    const lr = m.lower_wick_ratio ?? 0;
    const br = m.body_ratio ?? 0;
    const absB = m.abs_body ?? 0;
    const clv = m.clv ?? 0.5;

    if (br <= p.dojiMaxBodyRatio) {
      if (lr >= 0.65 && ur <= 0.15 && clv >= 0.78) {
        matches.push({
          pattern_id: 'PAT-SGL-DRAGONFLY-DOJI',
          pattern_name: 'Dragonfly Doji',
          family: 'SINGLE_CANDLE',
          direction: 'BULLISH',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelLow: c.low,
          expirationBars: 5,
          initialCandidateOnly: priorBias !== 'BEARISH',
          notes: `CLV=${clv}, LowerWickRatio=${lr}`,
        });
      } else if (ur >= 0.65 && lr <= 0.15 && clv <= 0.22) {
        matches.push({
          pattern_id: 'PAT-SGL-GRAVESTONE-DOJI',
          pattern_name: 'Gravestone Doji',
          family: 'SINGLE_CANDLE',
          direction: 'BEARISH',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelHigh: c.high,
          expirationBars: 5,
          initialCandidateOnly: priorBias !== 'BULLISH',
          notes: `CLV=${clv}, UpperWickRatio=${ur}`,
        });
      } else if (ur >= 0.35 && lr >= 0.35 && (m.atr_normalized_range ?? 1) >= p.longLeggedMinRangeAtr) {
        matches.push({
          pattern_id: 'PAT-SGL-LONG-LEGGED-DOJI',
          pattern_name: 'Long-Legged Doji',
          family: 'SINGLE_CANDLE',
          direction: 'AMBIGUOUS',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: !tickAvail,
          expirationBars: 4,
          initialCandidateOnly: true,
          notes: `Wide two-sided wicks without tick ordering`,
        });
      } else if (ur >= 0.25 && lr >= 0.25) {
        matches.push({
          pattern_id: 'PAT-SGL-DOJI',
          pattern_name: 'Doji',
          family: 'SINGLE_CANDLE',
          direction: 'NEUTRAL',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: false,
          expirationBars: 4,
          notes: `Balanced Doji BodyRatio=${br}`,
        });
      }
    } else {
      // Hammer / Hanging Man
      const lowerWickToBody = absB > 0 ? (m.lower_wick ?? 0) / absB : 0;
      const upperWickToBody = absB > 0 ? (m.upper_wick ?? 0) / absB : 0;

      if (br <= 0.4 && lr >= p.longWickMinRatio && lowerWickToBody >= p.pinBarMinWickToBody && ur <= p.pinBarMaxOppWickRatio) {
        if (priorBias === 'BULLISH') {
          matches.push({
            pattern_id: 'PAT-SGL-HANGING-MAN',
            pattern_name: 'Hanging Man',
            family: 'SINGLE_CANDLE',
            direction: 'BEARISH',
            startIndex: i,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: c.high,
            expirationBars: 4,
            initialCandidateOnly: true,
            notes: `Hammer geometry at top context; requires bearish follow-through`,
          });
        } else {
          matches.push({
            pattern_id: 'PAT-SGL-HAMMER',
            pattern_name: 'Hammer',
            family: 'SINGLE_CANDLE',
            direction: 'BULLISH',
            startIndex: i,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: c.low,
            expirationBars: 5,
            initialCandidateOnly: priorBias !== 'BEARISH',
            notes: `LowerWick=${m.lower_wick}, LowerWick/Body=${lowerWickToBody.toFixed(2)}`,
          });
        }
      } else if (br <= 0.4 && ur >= p.longWickMinRatio && upperWickToBody >= p.pinBarMinWickToBody && lr <= p.pinBarMaxOppWickRatio) {
        if (priorBias === 'BEARISH') {
          matches.push({
            pattern_id: 'PAT-SGL-INVERTED-HAMMER',
            pattern_name: 'Inverted Hammer',
            family: 'SINGLE_CANDLE',
            direction: 'BULLISH',
            startIndex: i,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: c.low,
            expirationBars: 4,
            initialCandidateOnly: true,
            notes: `Upper wick rejection in downtrend; awaits bullish confirmation bar`,
          });
        } else {
          matches.push({
            pattern_id: 'PAT-SGL-SHOOTING-STAR',
            pattern_name: 'Shooting Star',
            family: 'SINGLE_CANDLE',
            direction: 'BEARISH',
            startIndex: i,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: c.high,
            expirationBars: 5,
            initialCandidateOnly: priorBias !== 'BULLISH',
            notes: `UpperWick=${m.upper_wick}, UpperWick/Body=${upperWickToBody.toFixed(2)}`,
          });
        }
      } else if (
        br >= p.marubozuMinBodyRatio &&
        ur <= p.marubozuMaxWickRatio &&
        lr <= p.marubozuMaxWickRatio &&
        (m.atr_normalized_range === null || m.atr_normalized_range >= 0.75)
      ) {
        matches.push({
          pattern_id: 'PAT-SGL-MARUBOZU',
          pattern_name: 'Marubozu',
          family: 'SINGLE_CANDLE',
          direction: m.candle_direction,
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelLow: m.candle_direction === 'BULLISH' ? c.low : undefined,
          invalidationLevelHigh: m.candle_direction === 'BEARISH' ? c.high : undefined,
          expirationBars: 5,
          notes: `BodyRatio=${br}, Directional=${m.candle_direction}`,
        });
      } else if (br <= p.spinningTopMaxBodyRatio && ur >= p.spinningTopMinWickRatio && lr >= p.spinningTopMinWickRatio) {
        matches.push({
          pattern_id: 'PAT-SGL-SPINNING-TOP',
          pattern_name: 'Spinning Top',
          family: 'SINGLE_CANDLE',
          direction: 'AMBIGUOUS',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: !tickAvail,
          expirationBars: 3,
          initialCandidateOnly: true,
          notes: `Indecision spinning top (BodyRatio=${br})`,
        });
      } else if (ur >= p.longWickMinRatio && br <= 0.45) {
        matches.push({
          pattern_id: 'PAT-SGL-LONG-UPPER-WICK',
          pattern_name: 'Long Upper Wick Rejection',
          family: 'SINGLE_CANDLE',
          direction: 'BEARISH',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelHigh: c.high,
          expirationBars: 4,
          notes: `UpperWickRatio=${ur}`,
        });
      } else if (lr >= p.longWickMinRatio && br <= 0.45) {
        matches.push({
          pattern_id: 'PAT-SGL-LONG-LOWER-WICK',
          pattern_name: 'Long Lower Wick Rejection',
          family: 'SINGLE_CANDLE',
          direction: 'BULLISH',
          startIndex: i,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelLow: c.low,
          expirationBars: 4,
          notes: `LowerWickRatio=${lr}`,
        });
      }
    }

    // ── TWO-CANDLE PATTERNS ─────────────────────────────────────────────────
    if (i >= 1) {
      const c1 = candles[i - 1];
      const m1 = measurements[i - 1];
      const gapTol = atr * 0.08;

      if (m1.quality_state !== 'INVALID_OHLC' && m1.quality_state !== 'ZERO_RANGE' && m1.abs_body !== null) {
        // Bullish / Bearish Engulfing
        if (
          m1.candle_direction === 'BEARISH' &&
          m.candle_direction === 'BULLISH' &&
          c.open <= c1.close + gapTol &&
          c.close > c1.open &&
          absB >= m1.abs_body * p.engulfingMinBodyCoverage
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-BULL-ENGULFING',
            pattern_name: 'Bullish Engulfing',
            family: 'TWO_CANDLE',
            direction: 'BULLISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: Math.min(c1.low, c.low),
            expirationBars: 6,
            notes: `Bullish body (${absB}) engulfs C1 bearish body (${m1.abs_body})`,
          });
        } else if (
          m1.candle_direction === 'BULLISH' &&
          m.candle_direction === 'BEARISH' &&
          c.open >= c1.close - gapTol &&
          c.close < c1.open &&
          absB >= m1.abs_body * p.engulfingMinBodyCoverage
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-BEAR-ENGULFING',
            pattern_name: 'Bearish Engulfing',
            family: 'TWO_CANDLE',
            direction: 'BEARISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: Math.max(c1.high, c.high),
            expirationBars: 6,
            notes: `Bearish body (${absB}) engulfs C1 bullish body (${m1.abs_body})`,
          });
        }

        // Harami
        const c1BodyTop = Math.max(c1.open, c1.close);
        const c1BodyBot = Math.min(c1.open, c1.close);
        const c2BodyTop = Math.max(c.open, c.close);
        const c2BodyBot = Math.min(c.open, c.close);
        if (
          (m1.body_ratio ?? 0) >= 0.45 &&
          m1.candle_direction !== m.candle_direction &&
          m.candle_direction !== 'NEUTRAL' &&
          c2BodyTop < c1BodyTop &&
          c2BodyBot > c1BodyBot
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-HARAMI',
            pattern_name: 'Harami',
            family: 'TWO_CANDLE',
            direction: m.candle_direction,
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: c1.low,
            invalidationLevelHigh: c1.high,
            expirationBars: 5,
            initialCandidateOnly: true,
            notes: `C2 body strictly inside C1 body (${c1BodyBot}..${c1BodyTop})`,
          });
        }

        // Piercing Line & Dark Cloud Cover
        const c1Mid = (c1.open + c1.close) / 2;
        if (
          m1.candle_direction === 'BEARISH' &&
          (m1.body_ratio ?? 0) >= 0.5 &&
          m.candle_direction === 'BULLISH' &&
          c.open <= c1.close + gapTol &&
          c.close > c1Mid &&
          c.close <= c1.open
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-PIERCING-LINE',
            pattern_name: 'Piercing Line',
            family: 'TWO_CANDLE',
            direction: 'BULLISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: Math.min(c1.low, c.low),
            expirationBars: 5,
            notes: `Close (${c.close}) above C1 midpoint (${c1Mid.toFixed(2)})`,
          });
        } else if (
          m1.candle_direction === 'BULLISH' &&
          (m1.body_ratio ?? 0) >= 0.5 &&
          m.candle_direction === 'BEARISH' &&
          c.open >= c1.close - gapTol &&
          c.close < c1Mid &&
          c.close >= c1.open
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-DARK-CLOUD',
            pattern_name: 'Dark Cloud Cover',
            family: 'TWO_CANDLE',
            direction: 'BEARISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: Math.max(c1.high, c.high),
            expirationBars: 5,
            notes: `Close (${c.close}) below C1 midpoint (${c1Mid.toFixed(2)})`,
          });
        }

        // Tweezer Top & Bottom
        if (
          m1.candle_direction === 'BULLISH' &&
          m.candle_direction === 'BEARISH' &&
          Math.abs(c.high - c1.high) <= atr * p.tweezerMaxPriceDiffAtr
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-TWEEZER-TOP',
            pattern_name: 'Tweezer Top',
            family: 'TWO_CANDLE',
            direction: 'BEARISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: Math.max(c1.high, c.high),
            expirationBars: 5,
            notes: `Matching Highs (${c1.high} vs ${c.high})`,
          });
        } else if (
          m1.candle_direction === 'BEARISH' &&
          m.candle_direction === 'BULLISH' &&
          Math.abs(c.low - c1.low) <= atr * p.tweezerMaxPriceDiffAtr
        ) {
          matches.push({
            pattern_id: 'PAT-TWO-TWEEZER-BOTTOM',
            pattern_name: 'Tweezer Bottom',
            family: 'TWO_CANDLE',
            direction: 'BULLISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: Math.min(c1.low, c.low),
            expirationBars: 5,
            notes: `Matching Lows (${c1.low} vs ${c.low})`,
          });
        }

        // Inside Bar & Outside Bar
        if (c.high <= c1.high && c.low >= c1.low) {
          matches.push({
            pattern_id: 'PAT-TWO-INSIDE-BAR',
            pattern_name: 'Inside Bar',
            family: 'TWO_CANDLE',
            direction: 'AMBIGUOUS',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            expirationBars: 5,
            initialCandidateOnly: true,
            notes: `Contained within Mother Bar (${c1.low}..${c1.high})`,
          });
        } else if (c.high > c1.high && c.low < c1.low) {
          matches.push({
            pattern_id: 'PAT-TWO-OUTSIDE-BAR',
            pattern_name: 'Outside Bar',
            family: 'TWO_CANDLE',
            direction: m.candle_direction,
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: !tickAvail,
            invalidationLevelLow: m.candle_direction === 'BULLISH' ? c.low : undefined,
            invalidationLevelHigh: m.candle_direction === 'BEARISH' ? c.high : undefined,
            expirationBars: 5,
            notes: `Range expands outside C1; OHLC cannot prove High vs Low hit first without tick data`,
          });
        }
      }
    }

    // ── THREE-CANDLE PATTERNS ───────────────────────────────────────────────
    if (i >= 2) {
      const c1 = candles[i - 2];
      const c2 = candles[i - 1];
      const c3 = c;
      const m1 = measurements[i - 2];
      const m2 = measurements[i - 1];
      const m3 = m;

      if (m1.body_ratio !== null && m2.body_ratio !== null && m3.body_ratio !== null) {
        const c1Mid = (c1.open + c1.close) / 2;

        // Morning Star & Evening Star
        if (
          m1.candle_direction === 'BEARISH' &&
          m1.body_ratio >= 0.45 &&
          m2.body_ratio <= p.starMaxMiddleBodyRatio &&
          m3.candle_direction === 'BULLISH' &&
          m3.body_ratio >= 0.45 &&
          c3.close >= c1Mid
        ) {
          matches.push({
            pattern_id: 'PAT-THR-MORNING-STAR',
            pattern_name: 'Morning Star',
            family: 'THREE_CANDLE',
            direction: 'BULLISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: Math.min(c1.low, c2.low, c3.low),
            expirationBars: 6,
            notes: `3-bar Morning Star closing >= C1 midpoint`,
          });
        } else if (
          m1.candle_direction === 'BULLISH' &&
          m1.body_ratio >= 0.45 &&
          m2.body_ratio <= p.starMaxMiddleBodyRatio &&
          m3.candle_direction === 'BEARISH' &&
          m3.body_ratio >= 0.45 &&
          c3.close <= c1Mid
        ) {
          matches.push({
            pattern_id: 'PAT-THR-EVENING-STAR',
            pattern_name: 'Evening Star',
            family: 'THREE_CANDLE',
            direction: 'BEARISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: Math.max(c1.high, c2.high, c3.high),
            expirationBars: 6,
            notes: `3-bar Evening Star closing <= C1 midpoint`,
          });
        }

        // Three White Soldiers / Three Black Crows (strict registry alignment: opensInsidePriorBody & CLV)
        const opensInsideC1 = c2.open >= Math.min(c1.open, c1.close) && c2.open <= Math.max(c1.open, c1.close);
        const opensInsideC2 = c3.open >= Math.min(c2.open, c2.close) && c3.open <= Math.max(c2.open, c2.close);
        if (
          m1.candle_direction === 'BULLISH' &&
          m2.candle_direction === 'BULLISH' &&
          m3.candle_direction === 'BULLISH' &&
          m1.body_ratio >= 0.55 &&
          m2.body_ratio >= 0.55 &&
          m3.body_ratio >= 0.55 &&
          c2.close > c1.close &&
          c3.close > c2.close &&
          opensInsideC1 &&
          opensInsideC2 &&
          (m1.clv ?? 0) >= 0.65 &&
          (m2.clv ?? 0) >= 0.65 &&
          (m3.clv ?? 0) >= 0.65 &&
          (m1.upper_wick_ratio ?? 1) <= 0.3 &&
          (m2.upper_wick_ratio ?? 1) <= 0.3 &&
          (m3.upper_wick_ratio ?? 1) <= 0.3
        ) {
          matches.push({
            pattern_id: 'PAT-THR-WHITE-SOLDIERS',
            pattern_name: 'Three White Soldiers',
            family: 'THREE_CANDLE',
            direction: 'BULLISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: c1.low,
            expirationBars: 6,
            notes: `Progressive strong bullish closes opening inside prior body (CLV>=0.65)`,
          });
        } else if (
          m1.candle_direction === 'BEARISH' &&
          m2.candle_direction === 'BEARISH' &&
          m3.candle_direction === 'BEARISH' &&
          m1.body_ratio >= 0.55 &&
          m2.body_ratio >= 0.55 &&
          m3.body_ratio >= 0.55 &&
          c2.close < c1.close &&
          c3.close < c2.close &&
          opensInsideC1 &&
          opensInsideC2 &&
          (m1.clv ?? 1) <= 0.35 &&
          (m2.clv ?? 1) <= 0.35 &&
          (m3.clv ?? 1) <= 0.35 &&
          (m1.lower_wick_ratio ?? 1) <= 0.3 &&
          (m2.lower_wick_ratio ?? 1) <= 0.3 &&
          (m3.lower_wick_ratio ?? 1) <= 0.3
        ) {
          matches.push({
            pattern_id: 'PAT-THR-BLACK-CROWS',
            pattern_name: 'Three Black Crows',
            family: 'THREE_CANDLE',
            direction: 'BEARISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: c1.high,
            expirationBars: 6,
            notes: `Progressive strong bearish closes opening inside prior body (CLV<=0.35)`,
          });
        }

        // Three Inside Up / Down
        if (
          m1.candle_direction === 'BEARISH' &&
          m1.body_ratio >= 0.45 &&
          Math.max(c2.open, c2.close) < c1.open &&
          Math.min(c2.open, c2.close) > c1.close &&
          m3.candle_direction === 'BULLISH' &&
          c3.close > c1.high
        ) {
          matches.push({
            pattern_id: 'PAT-THR-INSIDE-UP',
            pattern_name: 'Three Inside Up',
            family: 'THREE_CANDLE',
            direction: 'BULLISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: c1.low,
            expirationBars: 6,
            notes: `Confirmed Harami breakout above C1 high`,
          });
        } else if (
          m1.candle_direction === 'BULLISH' &&
          m1.body_ratio >= 0.45 &&
          Math.max(c2.open, c2.close) < c1.close &&
          Math.min(c2.open, c2.close) > c1.open &&
          m3.candle_direction === 'BEARISH' &&
          c3.close < c1.low
        ) {
          matches.push({
            pattern_id: 'PAT-THR-INSIDE-DOWN',
            pattern_name: 'Three Inside Down',
            family: 'THREE_CANDLE',
            direction: 'BEARISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: c1.high,
            expirationBars: 6,
            notes: `Confirmed Harami breakdown below C1 low`,
          });
        }

        // Abandoned Baby (strict non-overlapping range gaps)
        if (
          m2.body_ratio <= 0.12 &&
          ((c2.high < c1.low && c2.high < c3.low && m1.candle_direction === 'BEARISH' && m3.candle_direction === 'BULLISH') ||
            (c2.low > c1.high && c2.low > c3.high && m1.candle_direction === 'BULLISH' && m3.candle_direction === 'BEARISH'))
        ) {
          const dir = m3.candle_direction;
          matches.push({
            pattern_id: 'PAT-THR-ABANDONED-BABY',
            pattern_name: 'Abandoned Baby',
            family: 'THREE_CANDLE',
            direction: dir,
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: dir === 'BULLISH' ? c2.low : undefined,
            invalidationLevelHigh: dir === 'BEARISH' ? c2.high : undefined,
            expirationBars: 6,
            notes: `True non-overlapping Doji gap reversal`,
          });
        }
      }
    }

    // ── ADVANCED PRICE ACTION PATTERNS ──────────────────────────────────────
    if (i >= 3) {
      const prevSlice = measurements.slice(i - 3, i);
      const compCount = prevSlice.filter((x) => (x.relative_range ?? 1) <= p.compressionMaxRelativeRange).length;
      if (compCount >= 3 && (m.atr_normalized_range ?? m.relative_range ?? 1) >= 1.25 && br >= 0.6) {
        const boxHigh = Math.max(...candles.slice(i - 3, i).map((x) => x.high));
        const boxLow = Math.min(...candles.slice(i - 3, i).map((x) => x.low));
        if (c.close > boxHigh || c.close < boxLow) {
          matches.push({
            pattern_id: 'PAT-ADV-COMPRESSION-BREAKOUT',
            pattern_name: 'Compression Breakout',
            family: 'ADVANCED_PRICE_ACTION',
            direction: c.close > boxHigh ? 'BULLISH' : 'BEARISH',
            startIndex: i - 3,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: c.close > boxHigh ? boxLow : undefined,
            invalidationLevelHigh: c.close < boxLow ? boxHigh : undefined,
            expirationBars: 6,
            notes: `Breakout after ${compCount}-bar compression cluster`,
          });
        }
      }

      // Multi-Candle Rejection (2+ consecutive bars rejecting same zone within 0.35 ATR with >=0.42 aligned wick)
      const prev1 = measurements[i - 1];
      const proxMax = m.atr_14 !== null ? m.atr_14 * 0.35 : Infinity;
      if (
        (prev1.upper_wick_ratio ?? 0) >= 0.42 &&
        ur >= 0.42 &&
        Math.abs(c.high - candles[i - 1].high) <= proxMax
      ) {
        matches.push({
          pattern_id: 'PAT-ADV-MULTI-REJECTION',
          pattern_name: 'Multi-Candle Rejection',
          family: 'ADVANCED_PRICE_ACTION',
          direction: 'BEARISH',
          startIndex: i - 1,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelHigh: Math.max(candles[i - 1].high, c.high),
          expirationBars: 5,
          notes: `Repeated upper rejection wicks near same zone (${prev1.upper_wick_ratio}, ${ur})`,
        });
      } else if (
        (prev1.lower_wick_ratio ?? 0) >= 0.42 &&
        lr >= 0.42 &&
        Math.abs(c.low - candles[i - 1].low) <= proxMax
      ) {
        matches.push({
          pattern_id: 'PAT-ADV-MULTI-REJECTION',
          pattern_name: 'Multi-Candle Rejection',
          family: 'ADVANCED_PRICE_ACTION',
          direction: 'BULLISH',
          startIndex: i - 1,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelLow: Math.min(candles[i - 1].low, c.low),
          expirationBars: 5,
          notes: `Repeated lower rejection wicks near same zone (${prev1.lower_wick_ratio}, ${lr})`,
        });
      }

      // Failed Continuation
      if (
        (prev1.body_ratio ?? 0) >= 0.55 &&
        prev1.candle_direction !== m.candle_direction &&
        m.candle_direction !== 'NEUTRAL' &&
        ((prev1.candle_direction === 'BULLISH' && c.close < candles[i - 1].open) ||
          (prev1.candle_direction === 'BEARISH' && c.close > candles[i - 1].open))
      ) {
        matches.push({
          pattern_id: 'PAT-ADV-FAILED-CONTINUATION',
          pattern_name: 'Failed Continuation',
          family: 'ADVANCED_PRICE_ACTION',
          direction: m.candle_direction,
          startIndex: i - 1,
          endIndex: i,
          intrabarAmbiguity: false,
          invalidationLevelLow: m.candle_direction === 'BULLISH' ? c.low : undefined,
          invalidationLevelHigh: m.candle_direction === 'BEARISH' ? c.high : undefined,
          expirationBars: 5,
          notes: `Full close negation of strong prior directional bar`,
        });
      }

      // PAT-ADV-FAILED-REVERSAL: prior strong reversal bar invalidated within 3 bars by opposite close
      if (i >= 3) {
        const revBar = candles[i - 1];
        const revMeas = measurements[i - 1];
        const priorRunBar = candles[i - 2];
        const prevBullRev =
          (revMeas.lower_wick_ratio ?? 0) >= 0.5 &&
          (revMeas.body_ratio ?? 1) <= 0.4 &&
          revBar.close < priorRunBar.open;
        const prevBearRev =
          (revMeas.upper_wick_ratio ?? 0) >= 0.5 &&
          (revMeas.body_ratio ?? 1) <= 0.4 &&
          revBar.close > priorRunBar.open;
        if (prevBullRev && c.close < revBar.low) {
          matches.push({
            pattern_id: 'PAT-ADV-FAILED-REVERSAL',
            pattern_name: 'Failed Reversal',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'BEARISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: revBar.high,
            expirationBars: 5,
            notes: `Prior bullish reversal wick bar failed below low (${revBar.low})`,
          });
        } else if (prevBearRev && c.close > revBar.high) {
          matches.push({
            pattern_id: 'PAT-ADV-FAILED-REVERSAL',
            pattern_name: 'Failed Reversal',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'BULLISH',
            startIndex: i - 2,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: revBar.low,
            expirationBars: 5,
            notes: `Prior bearish reversal wick bar failed above high (${revBar.high})`,
          });
        }
      }

      // PAT-ADV-EXHAUSTION-CANDIDATE: extended directional run ending in wide bar with >=0.48 adverse wick
      if (i >= 4) {
        const runSlice = measurements.slice(i - 3, i);
        const bullRun = runSlice.every((x) => x.candle_direction === 'BULLISH');
        const bearRun = runSlice.every((x) => x.candle_direction === 'BEARISH');
        const relR = m.relative_range ?? 0;
        if (relR >= 1.1 && ((bullRun && ur >= 0.48) || (bearRun && lr >= 0.48))) {
          matches.push({
            pattern_id: 'PAT-ADV-EXHAUSTION-CANDIDATE',
            pattern_name: 'Exhaustion Candidate',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'AMBIGUOUS',
            startIndex: i - 3,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: bullRun ? c.high : undefined,
            invalidationLevelLow: bearRun ? c.low : undefined,
            expirationBars: 4,
            initialCandidateOnly: true,
            notes: `Climactic wide bar (relRange=${relR}) with adverse wick after 3-bar run`,
          });
        }
      }

      // PAT-ADV-FAILED-BREAKOUT: close beyond strictly prior range [i-8..i-2], then close back inside within 3 bars
      if (i >= 6) {
        const refStart = Math.max(0, i - 10);
        const refEnd = i - 1;
        const refSlice = candles.slice(refStart, refEnd);
        if (refSlice.length >= 4) {
          const refHigh = Math.max(...refSlice.map((x) => x.high));
          const refLow = Math.min(...refSlice.map((x) => x.low));
          const brkBar = candles[i - 1];
          if (brkBar.close > refHigh && c.close < refHigh) {
            matches.push({
              pattern_id: 'PAT-ADV-FAILED-BREAKOUT',
              pattern_name: 'Failed Breakout',
              family: 'ADVANCED_PRICE_ACTION',
              direction: 'BEARISH',
              startIndex: i - 1,
              endIndex: i,
              intrabarAmbiguity: false,
              invalidationLevelHigh: brkBar.high,
              expirationBars: 5,
              notes: `Close above prior high (${refHigh}) reverted inside on next bar`,
            });
          } else if (brkBar.close < refLow && c.close > refLow) {
            matches.push({
              pattern_id: 'PAT-ADV-FAILED-BREAKOUT',
              pattern_name: 'Failed Breakout',
              family: 'ADVANCED_PRICE_ACTION',
              direction: 'BULLISH',
              startIndex: i - 1,
              endIndex: i,
              intrabarAmbiguity: false,
              invalidationLevelLow: brkBar.low,
              expirationBars: 5,
              notes: `Close below prior low (${refLow}) reverted inside on next bar`,
            });
          }
        }
      }

      // PAT-ADV-BREAKOUT-RETEST: prior range [i-10..i-3] -> breakout at i-2 -> retest touch at i-1 -> continuation close at i
      if (i >= 8) {
        const refSlice = candles.slice(Math.max(0, i - 10), i - 2);
        if (refSlice.length >= 4) {
          const refHigh = Math.max(...refSlice.map((x) => x.high));
          const refLow = Math.min(...refSlice.map((x) => x.low));
          const brk = candles[i - 2];
          const ret = candles[i - 1];
          const tol = (m.atr_14 ?? 4) * 0.25;
          const bullBrkRet =
            brk.close > refHigh &&
            ret.low <= refHigh + tol &&
            ret.low >= refHigh - tol &&
            ret.close >= refHigh &&
            c.close > brk.close;
          const bearBrkRet =
            brk.close < refLow &&
            ret.high >= refLow - tol &&
            ret.high <= refLow + tol &&
            ret.close <= refLow &&
            c.close < brk.close;
          if (bullBrkRet) {
            matches.push({
              pattern_id: 'PAT-ADV-BREAKOUT-RETEST',
              pattern_name: 'Breakout-Retest Continuation',
              family: 'ADVANCED_PRICE_ACTION',
              direction: 'BULLISH',
              startIndex: i - 2,
              endIndex: i,
              intrabarAmbiguity: false,
              invalidationLevelLow: refHigh - tol,
              expirationBars: 8,
              notes: `Causal breakout > ${refHigh}, retest touch, and continuation close > ${brk.close}`,
            });
          } else if (bearBrkRet) {
            matches.push({
              pattern_id: 'PAT-ADV-BREAKOUT-RETEST',
              pattern_name: 'Breakout-Retest Continuation',
              family: 'ADVANCED_PRICE_ACTION',
              direction: 'BEARISH',
              startIndex: i - 2,
              endIndex: i,
              intrabarAmbiguity: false,
              invalidationLevelHigh: refLow + tol,
              expirationBars: 8,
              notes: `Causal breakdown < ${refLow}, retest touch, and continuation close < ${brk.close}`,
            });
          }
        }
      }

      // PAT-ADV-IMPULSE-PULLBACK-CONT: 2-bar impulse -> shallow counter-pullback (<=65%) -> resumption close
      if (i >= 4) {
        const imp1 = candles[i - 3];
        const imp2 = candles[i - 2];
        const pb = candles[i - 1];
        const imp1M = measurements[i - 3];
        const imp2M = measurements[i - 2];
        const atrRef = m.atr_14 ?? 4;
        const bullImpulseMove = imp2.close - imp1.open;
        const bearImpulseMove = imp1.open - imp2.close;
        if (
          imp1M.candle_direction === 'BULLISH' &&
          imp2M.candle_direction === 'BULLISH' &&
          bullImpulseMove >= atrRef * 1.1 &&
          pb.close < imp2.close &&
          imp2.close - pb.low <= bullImpulseMove * 0.65 &&
          c.close > imp2.close
        ) {
          matches.push({
            pattern_id: 'PAT-ADV-IMPULSE-PULLBACK-CONT',
            pattern_name: 'Impulse-Pullback-Continuation',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'BULLISH',
            startIndex: i - 3,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: imp1.open,
            expirationBars: 6,
            notes: `Bullish impulse (${bullImpulseMove.toFixed(2)}) + shallow pullback (<=65%) + resumption close`,
          });
        } else if (
          imp1M.candle_direction === 'BEARISH' &&
          imp2M.candle_direction === 'BEARISH' &&
          bearImpulseMove >= atrRef * 1.1 &&
          pb.close > imp2.close &&
          pb.high - imp2.close <= bearImpulseMove * 0.65 &&
          c.close < imp2.close
        ) {
          matches.push({
            pattern_id: 'PAT-ADV-IMPULSE-PULLBACK-CONT',
            pattern_name: 'Impulse-Pullback-Continuation',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'BEARISH',
            startIndex: i - 3,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: imp1.open,
            expirationBars: 6,
            notes: `Bearish impulse (${bearImpulseMove.toFixed(2)}) + shallow pullback (<=65%) + resumption close`,
          });
        }
      }

      // PAT-ADV-CONTEXT-REVERSAL: reversal candle combined with decelerating/exhausted sequence & follow-through close
      // Strictly causal: only inspect sequence states resolved at or before candle i!
      if (i >= 4) {
        const candleTsById = new Map<string, number>();
        for (let k = 0; k <= i; k++) candleTsById.set(candles[k].candle_id, candles[k].ts_ms);
        let seqNow: SequenceState | undefined;
        for (let sIdx = params.sequenceStates.length - 1; sIdx >= 0; sIdx--) {
          const st = params.sequenceStates[sIdx];
          if (candleTsById.has(st.end_candle_id)) {
            seqNow = st;
            break;
          }
        }
        const ctxDecel =
          seqNow !== undefined &&
          (seqNow.state === 'DECELERATION' ||
            seqNow.state === 'EXHAUSTION_CANDIDATE' ||
            seqNow.state === 'FAILED_CONTINUATION');
        const prevRevLow = (prev1.lower_wick_ratio ?? 0) >= 0.5 && (prev1.body_ratio ?? 1) <= 0.4;
        const prevRevHigh = (prev1.upper_wick_ratio ?? 0) >= 0.5 && (prev1.body_ratio ?? 1) <= 0.4;
        const minAtrOk = m.atr_normalized_range === null || m.atr_normalized_range >= 0.8;
        if (ctxDecel && seqNow && minAtrOk && prevRevLow && c.close > candles[i - 1].high) {
          matches.push({
            pattern_id: 'PAT-ADV-CONTEXT-REVERSAL',
            pattern_name: 'Contextual Reversal Structure',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'BULLISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelLow: candles[i - 1].low,
            expirationBars: 6,
            notes: `Reversal pivot confirmed with sequence=${seqNow.state} and bullish follow-through`,
          });
        } else if (ctxDecel && seqNow && minAtrOk && prevRevHigh && c.close < candles[i - 1].low) {
          matches.push({
            pattern_id: 'PAT-ADV-CONTEXT-REVERSAL',
            pattern_name: 'Contextual Reversal Structure',
            family: 'ADVANCED_PRICE_ACTION',
            direction: 'BEARISH',
            startIndex: i - 1,
            endIndex: i,
            intrabarAmbiguity: false,
            invalidationLevelHigh: candles[i - 1].high,
            expirationBars: 6,
            notes: `Reversal pivot confirmed with sequence=${seqNow.state} and bearish follow-through`,
          });
        }
      }
    }

    // ── LIFECYCLE RESOLUTION (FORMING / CANDIDATE / CONFIRMED / INVALIDATED / EXPIRED) ──
    for (const match of matches) {
      const eventId = `E2EVT-${params.runId}-${i}-${match.pattern_id}`;
      const usedCandles = candles.slice(match.startIndex, match.endIndex + 1);
      const isClosed = c.completeness_status === 'COMPLETE';

      let lifecycle: Emp002LifecycleState = !isClosed
        ? 'FORMING'
        : match.intrabarAmbiguity
          ? 'AMBIGUOUS'
          : match.initialCandidateOnly
            ? 'CANDIDATE'
            : 'CONFIRMED';

      const occurrenceTime = usedCandles[0].open_time;
      const detectionTime = c.close_time;
      let confirmationTime: string | null = lifecycle === 'CONFIRMED' ? c.close_time : null;
      let invalidationTime: string | null = null;
      let expirationTime: string | null = null;
      let invalidationReason: string | null = null;
      let revNum = 1;

      revisions.push({
        revision_id: `E2EVR-${eventId}-R1`,
        event_id: eventId,
        revision_number: 1,
        lifecycle_state: lifecycle,
        reason: `Initial detection (${match.notes})`,
        snapshot_json: JSON.stringify({ lifecycle, occurrenceTime, detectionTime, confirmationTime }),
        created_at: nowIso,
      });

      // Scan strictly causal closed bars strictly AFTER detection up to evaluationTimeMs
      // for confirmation (if initially CANDIDATE), invalidation, or expiration!
      if (isClosed && (lifecycle === 'CONFIRMED' || lifecycle === 'CANDIDATE')) {
        const maxLookIdx = Math.min(candles.length - 1, i + match.expirationBars);
        let resolved = false;
        let invalidated = false;

        for (let f = i + 1; f <= maxLookIdx; f++) {
          const fc = candles[f];
          if (Date.parse(fc.availability_time) > evaluationTimeMs || fc.completeness_status !== 'COMPLETE') break;

          // Promote CANDIDATE if follow-through candle confirms direction
          if (lifecycle === 'CANDIDATE') {
            if (match.direction === 'BULLISH' && fc.close > c.high) {
              lifecycle = 'CONFIRMED';
              confirmationTime = fc.close_time;
              revNum++;
              revisions.push({
                revision_id: `E2EVR-${eventId}-R${revNum}`,
                event_id: eventId,
                revision_number: revNum,
                lifecycle_state: 'CONFIRMED',
                reason: `Follow-through close (${fc.close}) above pattern high (${c.high})`,
                snapshot_json: JSON.stringify({ lifecycle, confirmationTime, candleId: fc.candle_id }),
                created_at: nowIso,
              });
              resolved = true;
            } else if (match.direction === 'BEARISH' && fc.close < c.low) {
              lifecycle = 'CONFIRMED';
              confirmationTime = fc.close_time;
              revNum++;
              revisions.push({
                revision_id: `E2EVR-${eventId}-R${revNum}`,
                event_id: eventId,
                revision_number: revNum,
                lifecycle_state: 'CONFIRMED',
                reason: `Follow-through close (${fc.close}) below pattern low (${c.low})`,
                snapshot_json: JSON.stringify({ lifecycle, confirmationTime, candleId: fc.candle_id }),
                created_at: nowIso,
              });
              resolved = true;
            }
          }

          // Check structural invalidation strictly on closed bars
          if (match.invalidationLevelLow !== undefined && fc.close < match.invalidationLevelLow) {
            lifecycle = 'INVALIDATED';
            invalidationTime = fc.close_time;
            invalidationReason = `إغلاق كسر مستوى الإبطال السفلي (${fc.close} < ${match.invalidationLevelLow})`;
            revNum++;
            revisions.push({
              revision_id: `E2EVR-${eventId}-R${revNum}`,
              event_id: eventId,
              revision_number: revNum,
              lifecycle_state: 'INVALIDATED',
              reason: invalidationReason,
              snapshot_json: JSON.stringify({ lifecycle, invalidationTime, candleId: fc.candle_id }),
              created_at: nowIso,
            });
            invalidated = true;
            break;
          }
          if (match.invalidationLevelHigh !== undefined && fc.close > match.invalidationLevelHigh) {
            lifecycle = 'INVALIDATED';
            invalidationTime = fc.close_time;
            invalidationReason = `إغلاق تجاوز مستوى الإبطال العلوي (${fc.close} > ${match.invalidationLevelHigh})`;
            revNum++;
            revisions.push({
              revision_id: `E2EVR-${eventId}-R${revNum}`,
              event_id: eventId,
              revision_number: revNum,
              lifecycle_state: 'INVALIDATED',
              reason: invalidationReason,
              snapshot_json: JSON.stringify({ lifecycle, invalidationTime, candleId: fc.candle_id }),
              created_at: nowIso,
            });
            invalidated = true;
            break;
          }
        }

        // Check expiration if pattern reached expiration window without follow-through resolution
        const lastAvailableFollow = Math.min(candles.length - 1, i + match.expirationBars);
        if (
          !invalidated &&
          lifecycle === 'CANDIDATE' &&
          !resolved &&
          lastAvailableFollow - i >= match.expirationBars &&
          Date.parse(candles[lastAvailableFollow].availability_time) <= evaluationTimeMs
        ) {
          lifecycle = 'EXPIRED';
          expirationTime = candles[lastAvailableFollow].close_time;
          revNum++;
          revisions.push({
            revision_id: `E2EVR-${eventId}-R${revNum}`,
            event_id: eventId,
            revision_number: revNum,
            lifecycle_state: 'EXPIRED',
            reason: `انقضاء نافذة الانتظار (${match.expirationBars} شموع) دون تأكيد`,
            snapshot_json: JSON.stringify({ lifecycle, expirationTime }),
            created_at: nowIso,
          });
        }
      }

      // Strict causality: event availability_time must NEVER precede its latest resolved state transition!
      const transitionTimestamps = [c.availability_time, confirmationTime, invalidationTime, expirationTime].filter(
        (t): t is string => Boolean(t)
      );
      const effectiveAvailabilityTime = transitionTimestamps.reduce((latest, cur) =>
        Date.parse(cur) > Date.parse(latest) ? cur : latest
      );

      events.push({
        event_id: eventId,
        run_id: params.runId,
        series_id: params.seriesId,
        timeframe: params.timeframe,
        pattern_id: match.pattern_id,
        pattern_name: match.pattern_name,
        family: match.family,
        direction: match.direction,
        lifecycle_state: lifecycle,
        intrabar_ambiguity_flag: match.intrabarAmbiguity,
        intrabar_status: tickAvail
          ? 'TICK_VERIFIED'
          : match.intrabarAmbiguity
            ? 'AMBIGUOUS_INTRABAR_SEQUENCE'
            : 'NOT_APPLICABLE',
        candle_ids: usedCandles.map((x) => x.candle_id),
        occurrence_time: occurrenceTime,
        detection_time: detectionTime,
        confirmation_time: confirmationTime,
        availability_time: effectiveAvailabilityTime,
        invalidation_time: invalidationTime,
        expiration_time: expirationTime,
        invalidation_reason: invalidationReason,
        detection_confidence_label: isClosed ? 'RULE_MATCH_DETERMINISTIC' : 'INCOMPLETE_FORMING',
        classification_confidence_label:
          lifecycle === 'CONFIRMED'
            ? 'CONFIRMED_CLOSED_GEOMETRY'
            : lifecycle === 'AMBIGUOUS'
              ? 'AMBIGUOUS_INTRABAR_OR_BIAS'
              : lifecycle,
        pattern_version: 'PAT-REG-2.0.0',
        config_version: config.version,
        evidence_ids: [],
        contradiction_ids: [],
        revision_number: revNum,
        created_at: nowIso,
      });
    }
  }

  return { events, revisions };
}

export function persistPatternEventsAndRevisions(
  events: PatternEvent[],
  revisions: Array<{
    revision_id: string;
    event_id: string;
    revision_number: number;
    lifecycle_state: Emp002LifecycleState;
    reason: string;
    snapshot_json: string;
    created_at: string;
  }>
): void {
  const insEvt = db.prepare(
    `INSERT OR REPLACE INTO emp002_pattern_events (
      event_id, run_id, series_id, timeframe, pattern_id, pattern_name, family, direction,
      lifecycle_state, intrabar_ambiguity_flag, intrabar_status, occurrence_time, detection_time,
      confirmation_time, availability_time, invalidation_time, expiration_time, pattern_version,
      config_version, revision_number, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insRev = db.prepare(
    `INSERT OR IGNORE INTO emp002_event_revisions (
      revision_id, event_id, revision_number, lifecycle_state, reason, snapshot_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  const tx = db.transaction(() => {
    for (const e of events) {
      insEvt.run(
        e.event_id,
        e.run_id,
        e.series_id,
        e.timeframe,
        e.pattern_id,
        e.pattern_name,
        e.family,
        e.direction,
        e.lifecycle_state,
        e.intrabar_ambiguity_flag ? 1 : 0,
        e.intrabar_status,
        e.occurrence_time,
        e.detection_time,
        e.confirmation_time,
        e.availability_time,
        e.invalidation_time,
        e.expiration_time,
        e.pattern_version,
        e.config_version,
        e.revision_number,
        JSON.stringify(e),
        e.created_at
      );
    }
    for (const r of revisions) {
      insRev.run(r.revision_id, r.event_id, r.revision_number, r.lifecycle_state, r.reason, r.snapshot_json, r.created_at);
    }
  });
  tx();
}
