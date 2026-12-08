import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';
import type {
  ConfigurationRevision,
  Emp002Direction,
  Emp002PatternFamily,
  PatternConfiguration,
  PatternDefinition,
} from './types.ts';

const REGISTRY_VERSION = 'PAT-REG-2.0.0';

function makeDef(
  id: string,
  nameEn: string,
  nameAr: string,
  family: Emp002PatternFamily,
  count: number,
  dir: Emp002Direction,
  bodyRules: Record<string, unknown>,
  wickRules: Record<string, unknown>,
  rangeRules: Record<string, unknown>,
  ratios: Record<string, unknown>,
  contextReq: string[],
  completionRule: string,
  invalidationRule: string,
  expirationBars: number,
  edgeCases: string[],
  ambiguousCases: string[],
  fixtureRef: string
): PatternDefinition {
  return {
    pattern_id: id,
    name_en: nameEn,
    name_ar: nameAr,
    family,
    required_candle_count: count,
    direction_bias: dir,
    body_rules: bodyRules,
    wick_rules: wickRules,
    range_rules: rangeRules,
    ratios,
    context_requirements: contextReq,
    completion_rule: completionRule,
    invalidation_rule: invalidationRule,
    expiration_bars: expirationBars,
    edge_cases: edgeCases,
    ambiguous_cases: ambiguousCases,
    test_fixtures_ref: fixtureRef,
    version: REGISTRY_VERSION,
    active: true,
    created_at: '2026-12-06T00:00:00.000Z',
  };
}

/**
 * Complete 37 Mathematical Pattern Definitions across all 4 required families.
 */
export const MASTER_PATTERN_DEFINITIONS: PatternDefinition[] = [
  // ── FAMILY 1: SINGLE CANDLE (12) ─────────────────────────────────────────
  makeDef(
    'PAT-SGL-DOJI',
    'Doji',
    'دوجي متوازن',
    'SINGLE_CANDLE',
    1,
    'NEUTRAL',
    { maxBodyRatio: 'config.dojiMaxBodyRatio' },
    { minUpperWickRatio: 0.25, minLowerWickRatio: 0.25 },
    { minRangeGtZero: true },
    { bodyToRangeMax: 0.1 },
    ['ANY_CLOSED_CANDLE'],
    'Candle closed with bodyRatio <= dojiMaxBodyRatio and non-zero range.',
    'Subsequent candle closes strictly inside next impulse exceeding Doji range.',
    4,
    ['ZERO_RANGE excluded cleanly'],
    ['Extreme asymmetry routes to Dragonfly or Gravestone'],
    'TEST-011'
  ),
  makeDef(
    'PAT-SGL-DRAGONFLY-DOJI',
    'Dragonfly Doji',
    'دوجي اليعسوب',
    'SINGLE_CANDLE',
    1,
    'BULLISH',
    { maxBodyRatio: 'config.dojiMaxBodyRatio' },
    { minLowerWickRatio: 0.65, maxUpperWickRatio: 0.15 },
    { minRangeGtZero: true },
    { minClv: 0.78 },
    ['PRIOR_BEARISH_SEQUENCE_OR_PULLBACK'],
    'Closed Doji with dominant lower wick >= 65% and CLV >= 0.78.',
    'Subsequent candle closes below Dragonfly low.',
    5,
    ['Small upper tick allowed <= 15%'],
    ['Without prior down-swing yields CANDIDATE/AMBIGUOUS'],
    'TEST-011'
  ),
  makeDef(
    'PAT-SGL-GRAVESTONE-DOJI',
    'Gravestone Doji',
    'دوجي شاهد القبر',
    'SINGLE_CANDLE',
    1,
    'BEARISH',
    { maxBodyRatio: 'config.dojiMaxBodyRatio' },
    { minUpperWickRatio: 0.65, maxLowerWickRatio: 0.15 },
    { minRangeGtZero: true },
    { maxClv: 0.22 },
    ['PRIOR_BULLISH_SEQUENCE_OR_RALLY'],
    'Closed Doji with dominant upper wick >= 65% and CLV <= 0.22.',
    'Subsequent candle closes above Gravestone high.',
    5,
    ['Small lower tick allowed <= 15%'],
    ['Without prior up-swing yields CANDIDATE/AMBIGUOUS'],
    'TEST-011'
  ),
  makeDef(
    'PAT-SGL-LONG-LEGGED-DOJI',
    'Long-Legged Doji',
    'دوجي طويل الأرجل',
    'SINGLE_CANDLE',
    1,
    'AMBIGUOUS',
    { maxBodyRatio: 'config.dojiMaxBodyRatio' },
    { minUpperWickRatio: 0.35, minLowerWickRatio: 0.35 },
    { minAtrNormalizedRange: 'config.longLeggedMinRangeAtr' },
    { bodyToRangeMax: 0.1 },
    ['HIGH_VOLATILITY_OR_RANGE_EXPANSION'],
    'Closed wide Doji with both wicks >= 35% of range and Range >= 1.0x ATR.',
    'Confirmed breakout outside both wick extremes.',
    4,
    ['Intrabar path is always AMBIGUOUS_INTRABAR_SEQUENCE without tick data'],
    ['Directional bias inherently AMBIGUOUS'],
    'TEST-011'
  ),
  makeDef(
    'PAT-SGL-HAMMER',
    'Hammer',
    'مطرقة صاعدة',
    'SINGLE_CANDLE',
    1,
    'BULLISH',
    { minBodyRatio: 0.1, maxBodyRatio: 0.4 },
    { lowerWickMinToBody: 'config.pinBarMinWickToBody', maxUpperWickRatio: 'config.pinBarMaxOppWickRatio' },
    { minRangeGtZero: true },
    { minLowerWickRatio: 'config.longWickMinRatio', minClv: 0.65 },
    ['BEARISH_OR_CORRECTION_CONTEXT'],
    'Closed candle in pullback/downtrend with lower wick >= 2x body & upper wick <= 20%.',
    'Subsequent candle closes strictly below Hammer low.',
    5,
    ['Zero body classified as Dragonfly Doji instead'],
    ['Context neutrality marks CANDIDATE'],
    'TEST-012'
  ),
  makeDef(
    'PAT-SGL-HANGING-MAN',
    'Hanging Man',
    'الرجل المشنوق',
    'SINGLE_CANDLE',
    1,
    'BEARISH',
    { minBodyRatio: 0.1, maxBodyRatio: 0.4 },
    { lowerWickMinToBody: 'config.pinBarMinWickToBody', maxUpperWickRatio: 'config.pinBarMaxOppWickRatio' },
    { minRangeGtZero: true },
    { minLowerWickRatio: 'config.longWickMinRatio' },
    ['BULLISH_OR_IMPULSE_TOP_CONTEXT'],
    'Hammer geometry occurring strictly after bullish upswing; requires bearish next close confirmation.',
    'Next candle closes above Hanging Man high.',
    4,
    ['Cannot confirm without next bearish bar'],
    ['Single bar alone remains CANDIDATE'],
    'TEST-012'
  ),
  makeDef(
    'PAT-SGL-SHOOTING-STAR',
    'Shooting Star',
    'الشهاب الهابط',
    'SINGLE_CANDLE',
    1,
    'BEARISH',
    { minBodyRatio: 0.1, maxBodyRatio: 0.4 },
    { upperWickMinToBody: 'config.pinBarMinWickToBody', maxLowerWickRatio: 'config.pinBarMaxOppWickRatio' },
    { minRangeGtZero: true },
    { minUpperWickRatio: 'config.longWickMinRatio', maxClv: 0.35 },
    ['BULLISH_OR_RALLY_CONTEXT'],
    'Closed candle after rally with upper wick >= 2x body, lower wick <= 20%, CLV <= 0.35.',
    'Subsequent candle closes strictly above Shooting Star high.',
    5,
    ['Zero body classified as Gravestone Doji instead'],
    ['Neutral context yields CANDIDATE'],
    'TEST-013'
  ),
  makeDef(
    'PAT-SGL-INVERTED-HAMMER',
    'Inverted Hammer',
    'المطرقة المقلوبة',
    'SINGLE_CANDLE',
    1,
    'BULLISH',
    { minBodyRatio: 0.1, maxBodyRatio: 0.4 },
    { upperWickMinToBody: 'config.pinBarMinWickToBody', maxLowerWickRatio: 'config.pinBarMaxOppWickRatio' },
    { minRangeGtZero: true },
    { minUpperWickRatio: 'config.longWickMinRatio' },
    ['BEARISH_DOWNTREND_CONTEXT'],
    'Upper-wick rejection bar after decline; confirmed only when followed by bullish close above body.',
    'Next candle closes below Inverted Hammer low.',
    4,
    ['Needs follow-through candle to confirm'],
    ['Single candle stays CANDIDATE'],
    'TEST-013'
  ),
  makeDef(
    'PAT-SGL-MARUBOZU',
    'Marubozu',
    'ماروبوزو مكتمل الجسم',
    'SINGLE_CANDLE',
    1,
    'NEUTRAL',
    { minBodyRatio: 'config.marubozuMinBodyRatio' },
    { maxUpperWickRatio: 'config.marubozuMaxWickRatio', maxLowerWickRatio: 'config.marubozuMaxWickRatio' },
    { minAtrNormalizedRange: 0.75 },
    { bodyToRangeMin: 0.85 },
    ['ANY_CLOSED_CANDLE'],
    'Closed candle with bodyRatio >= 0.85 and both wicks <= 0.08 of range.',
    'Next candle fully engulfs Marubozu body in opposite direction.',
    5,
    ['Direction inherits signedBody sign (BULLISH/BEARISH)'],
    ['Extreme >2.5 ATR expansion triggers noise warning'],
    'TEST-025'
  ),
  makeDef(
    'PAT-SGL-SPINNING-TOP',
    'Spinning Top',
    'قمة دوارة',
    'SINGLE_CANDLE',
    1,
    'AMBIGUOUS',
    { minBodyRatio: 0.101, maxBodyRatio: 'config.spinningTopMaxBodyRatio' },
    { minUpperWickRatio: 'config.spinningTopMinWickRatio', minLowerWickRatio: 'config.spinningTopMinWickRatio' },
    { minRangeGtZero: true },
    { bodyRatioRange: [0.101, 0.3] },
    ['ANY_CLOSED_CANDLE'],
    'Small body (10%..30% range) flanked by balanced upper and lower wicks >= 25% each.',
    'Directional breakout past high or low.',
    3,
    ['Indecision bar, not an independent reversal command'],
    ['Inherent indecision'],
    'TEST-011'
  ),
  makeDef(
    'PAT-SGL-LONG-UPPER-WICK',
    'Long Upper Wick Rejection',
    'ذيل علوي طويل رافض',
    'SINGLE_CANDLE',
    1,
    'BEARISH',
    { maxBodyRatio: 0.45 },
    { minUpperWickRatio: 'config.longWickMinRatio' },
    { minRangeGtZero: true },
    { upperWickMin: 0.55 },
    ['ANY_CLOSED_CANDLE'],
    'Upper wick accounts for >= 55% of total candle range.',
    'Close strictly above high of rejection wick.',
    4,
    ['Distinct from Shooting Star when lower wick > 20%'],
    ['Large opposite wick marks AMBIGUOUS'],
    'TEST-003'
  ),
  makeDef(
    'PAT-SGL-LONG-LOWER-WICK',
    'Long Lower Wick Rejection',
    'ذيل سفلي طويل رافض',
    'SINGLE_CANDLE',
    1,
    'BULLISH',
    { maxBodyRatio: 0.45 },
    { minLowerWickRatio: 'config.longWickMinRatio' },
    { minRangeGtZero: true },
    { lowerWickMin: 0.55 },
    ['ANY_CLOSED_CANDLE'],
    'Lower wick accounts for >= 55% of total candle range.',
    'Close strictly below low of rejection wick.',
    4,
    ['Distinct from Hammer when upper wick > 20%'],
    ['Large opposite wick marks AMBIGUOUS'],
    'TEST-004'
  ),

  // ── FAMILY 2: TWO CANDLE (9) ─────────────────────────────────────────────
  makeDef(
    'PAT-TWO-BULL-ENGULFING',
    'Bullish Engulfing',
    'ابتلاع شرائي',
    'TWO_CANDLE',
    2,
    'BULLISH',
    { c1Direction: 'BEARISH', c2Direction: 'BULLISH', c2BodyCoversC1Body: true },
    { c2CloseAboveC1Open: true, c2OpenAtOrBelowC1Close: true },
    { c2RangeMinGtZero: true },
    { minBodyCoverage: 'config.engulfingMinBodyCoverage' },
    ['BEARISH_OR_CORRECTION_PRIOR'],
    'C1 bearish closed; C2 bullish closes above C1 open while opening <= C1 close.',
    'Close strictly below min(C1.low, C2.low).',
    6,
    ['Tiny gap tolerance 0.05*ATR on XAUUSD'],
    ['If C1 body near-zero (<5% range) treated cautiously'],
    'TEST-014'
  ),
  makeDef(
    'PAT-TWO-BEAR-ENGULFING',
    'Bearish Engulfing',
    'ابتلاع بيعي',
    'TWO_CANDLE',
    2,
    'BEARISH',
    { c1Direction: 'BULLISH', c2Direction: 'BEARISH', c2BodyCoversC1Body: true },
    { c2CloseBelowC1Open: true, c2OpenAtOrAboveC1Close: true },
    { c2RangeMinGtZero: true },
    { minBodyCoverage: 'config.engulfingMinBodyCoverage' },
    ['BULLISH_OR_RALLY_PRIOR'],
    'C1 bullish closed; C2 bearish closes below C1 open while opening >= C1 close.',
    'Close strictly above max(C1.high, C2.high).',
    6,
    ['Tiny gap tolerance 0.05*ATR on XAUUSD'],
    ['If C1 body near-zero (<5% range) treated cautiously'],
    'TEST-014'
  ),
  makeDef(
    'PAT-TWO-HARAMI',
    'Harami (Bullish & Bearish)',
    'هارامي داخلي',
    'TWO_CANDLE',
    2,
    'NEUTRAL',
    { c1MinBodyRatio: 0.45, c2OppositeDirection: true, c2BodyStrictlyInsideC1Body: true },
    { allowC2SmallWickProtrusion: true },
    { c1RangeGtZero: true },
    { c2BodyMaxRatioOfC1: 0.65 },
    ['PRIOR_DIRECTIONAL_BAR'],
    'C2 opposite body strictly contained inside C1 body high/low.',
    'Breakout closing beyond C1 extreme opposite to C2.',
    5,
    ['Inherits reversal bias of C2'],
    ['Does not confirm reversal until C1 range breaks'],
    'TEST-015'
  ),
  makeDef(
    'PAT-TWO-PIERCING-LINE',
    'Piercing Line',
    'الخط الثاقب الصاعد',
    'TWO_CANDLE',
    2,
    'BULLISH',
    { c1Direction: 'BEARISH', c2Direction: 'BULLISH', c2CloseAboveC1Midpoint: true, c2CloseBelowC1Open: true },
    { c2OpenBelowOrNearC1Close: true },
    { c1MinBodyRatio: 0.5 },
    { minPenetrationRatio: 0.5 },
    ['BEARISH_SEQUENCE_CONTEXT'],
    'C1 strong bearish; C2 opens <= C1.close and closes strictly above C1 body midpoint (>50%) below C1.open.',
    'Close strictly below min(C1.low, C2.low).',
    5,
    ['Closing >= C1.open upgrades to Bullish Engulfing'],
    ['Insufficient penetration (<50%) rejected'],
    'TEST-014'
  ),
  makeDef(
    'PAT-TWO-DARK-CLOUD',
    'Dark Cloud Cover',
    'السحابة القاتمة',
    'TWO_CANDLE',
    2,
    'BEARISH',
    { c1Direction: 'BULLISH', c2Direction: 'BEARISH', c2CloseBelowC1Midpoint: true, c2CloseAboveC1Open: true },
    { c2OpenAboveOrNearC1Close: true },
    { c1MinBodyRatio: 0.5 },
    { minPenetrationRatio: 0.5 },
    ['BULLISH_SEQUENCE_CONTEXT'],
    'C1 strong bullish; C2 opens >= C1.close and closes strictly below C1 body midpoint above C1.open.',
    'Close strictly above max(C1.high, C2.high).',
    5,
    ['Closing <= C1.open upgrades to Bearish Engulfing'],
    ['Insufficient penetration (<50%) rejected'],
    'TEST-014'
  ),
  makeDef(
    'PAT-TWO-TWEEZER-TOP',
    'Tweezer Top',
    'ملقط علوي',
    'TWO_CANDLE',
    2,
    'BEARISH',
    { c1Direction: 'BULLISH', c2Direction: 'BEARISH' },
    { highsMatchWithinTolerance: 'config.tweezerMaxPriceDiffAtr' },
    { bothNonZero: true },
    { maxHighDiffAtr: 0.15 },
    ['UP_SWING_RESISTANCE'],
    'C1 bullish followed by C2 bearish sharing matching High within 0.15*ATR.',
    'Subsequent close strictly above shared Tweezer high.',
    5,
    ['Handles small floating spread differences cleanly'],
    ['Without bearish C2 body stays CANDIDATE'],
    'TEST-014'
  ),
  makeDef(
    'PAT-TWO-TWEEZER-BOTTOM',
    'Tweezer Bottom',
    'ملقط سفلي',
    'TWO_CANDLE',
    2,
    'BULLISH',
    { c1Direction: 'BEARISH', c2Direction: 'BULLISH' },
    { lowsMatchWithinTolerance: 'config.tweezerMaxPriceDiffAtr' },
    { bothNonZero: true },
    { maxLowDiffAtr: 0.15 },
    ['DOWN_SWING_SUPPORT'],
    'C1 bearish followed by C2 bullish sharing matching Low within 0.15*ATR.',
    'Subsequent close strictly below shared Tweezer low.',
    5,
    ['Handles small floating spread differences cleanly'],
    ['Without bullish C2 body stays CANDIDATE'],
    'TEST-014'
  ),
  makeDef(
    'PAT-TWO-INSIDE-BAR',
    'Inside Bar',
    'شمعة داخلية',
    'TWO_CANDLE',
    2,
    'AMBIGUOUS',
    { anyDirection: true },
    { c2HighLteC1High: true, c2LowGteC1Low: true },
    { c1RangeGtZero: true },
    { c2RangeLteC1Range: 1.0 },
    ['COMPRESSION_INDICATION'],
    'C2 high <= C1 high and C2 low >= C1 low with C1 non-zero range.',
    'Breakout closing beyond C1 mother high/low.',
    5,
    ['Non-directional compression until mother bar breaks'],
    ['Directional bias AMBIGUOUS until breakout closes'],
    'TEST-016'
  ),
  makeDef(
    'PAT-TWO-OUTSIDE-BAR',
    'Outside Bar',
    'شمعة خارجية',
    'TWO_CANDLE',
    2,
    'NEUTRAL',
    { c2DirectionDeterminesBias: true },
    { c2HighGtC1High: true, c2LowLtC1Low: true },
    { c2RangeGtC1Range: true },
    { c2RangeRatioMin: 1.01 },
    ['VOLATILITY_EXPANSION'],
    'C2 high > C1 high and C2 low < C1 low with C2 closed.',
    'Return and close inside opposing tail.',
    5,
    ['Without tick data intrabar high/low order is AMBIGUOUS_INTRABAR_SEQUENCE'],
    ['High/low sweep order unknowable from OHLC alone'],
    'TEST-017'
  ),

  // ── FAMILY 3: THREE CANDLE (7) ───────────────────────────────────────────
  makeDef(
    'PAT-THR-MORNING-STAR',
    'Morning Star',
    'نجمة الصباح',
    'THREE_CANDLE',
    3,
    'BULLISH',
    { c1BearishStrong: true, c2SmallIndecision: true, c3BullishAboveC1Mid: true },
    { c2SmallBodyRatioMax: 'config.starMaxMiddleBodyRatio' },
    { c1MinBodyRatio: 0.45, c3MinBodyRatio: 0.45 },
    { c3ClosePenetrationC1: 0.5 },
    ['PRIOR_BEARISH_TREND'],
    'C1 bearish body >=45%, C2 small star <=30%, C3 bullish closing >= C1 midpoint.',
    'Close strictly below star low.',
    6,
    ['Works smoothly in continuous XAUUSD markets without strict gap requirement'],
    ['Weak C3 close stays CANDIDATE'],
    'TEST-018'
  ),
  makeDef(
    'PAT-THR-EVENING-STAR',
    'Evening Star',
    'نجمة المساء',
    'THREE_CANDLE',
    3,
    'BEARISH',
    { c1BullishStrong: true, c2SmallIndecision: true, c3BearishBelowC1Mid: true },
    { c2SmallBodyRatioMax: 'config.starMaxMiddleBodyRatio' },
    { c1MinBodyRatio: 0.45, c3MinBodyRatio: 0.45 },
    { c3ClosePenetrationC1: 0.5 },
    ['PRIOR_BULLISH_TREND'],
    'C1 bullish body >=45%, C2 small star <=30%, C3 bearish closing <= C1 midpoint.',
    'Close strictly above star high.',
    6,
    ['Works in continuous spot gold feeds'],
    ['Weak C3 close stays CANDIDATE'],
    'TEST-018'
  ),
  makeDef(
    'PAT-THR-WHITE-SOLDIERS',
    'Three White Soldiers',
    'الجنود الثلاثة البيض',
    'THREE_CANDLE',
    3,
    'BULLISH',
    { allThreeBullish: true, progressiveHigherCloses: true, opensInsidePriorBody: true },
    { maxUpperWickRatioEach: 0.3 },
    { minBodyRatioEach: 0.55 },
    { minClvEach: 0.65 },
    ['NON_EXHAUSTED_RECOVERY'],
    'Three consecutive strong bullish bodies opening within prior body and closing near highs.',
    'Close below C1 low or C2 midpoint rejection.',
    6,
    ['Flags overextended ATR spike warning if > 2.5 ATR'],
    ['Excessive final upper wick weakens signal'],
    'TEST-018'
  ),
  makeDef(
    'PAT-THR-BLACK-CROWS',
    'Three Black Crows',
    'الغربان الثلاثة السود',
    'THREE_CANDLE',
    3,
    'BEARISH',
    { allThreeBearish: true, progressiveLowerCloses: true, opensInsidePriorBody: true },
    { maxLowerWickRatioEach: 0.3 },
    { minBodyRatioEach: 0.55 },
    { maxClvEach: 0.35 },
    ['NON_EXHAUSTED_DECLINE'],
    'Three consecutive strong bearish bodies opening within prior body and closing near lows.',
    'Close above C1 high.',
    6,
    ['Flags overextended ATR spike warning if > 2.5 ATR'],
    ['Excessive final lower wick weakens signal'],
    'TEST-018'
  ),
  makeDef(
    'PAT-THR-INSIDE-UP',
    'Three Inside Up',
    'ثلاثة للداخل صعوداً',
    'THREE_CANDLE',
    3,
    'BULLISH',
    { c1Bearish: true, c2BullishInsideC1: true, c3BullishCloseAboveC1High: true },
    { confirmedHaramiBreakout: true },
    { c1MinBodyRatio: 0.45 },
    { breakoutAboveC1High: true },
    ['BEARISH_PRIOR'],
    'Bullish Harami (C1-C2) confirmed by C3 closing strictly above C1 high.',
    'Close below C1 low.',
    6,
    ['Explicitly requires C3 close breakout'],
    ['Failure to clear C1.high omits confirmation'],
    'TEST-018'
  ),
  makeDef(
    'PAT-THR-INSIDE-DOWN',
    'Three Inside Down',
    'ثلاثة للداخل هبوطاً',
    'THREE_CANDLE',
    3,
    'BEARISH',
    { c1Bullish: true, c2BearishInsideC1: true, c3BearishCloseBelowC1Low: true },
    { confirmedHaramiBreakout: true },
    { c1MinBodyRatio: 0.45 },
    { breakoutBelowC1Low: true },
    ['BULLISH_PRIOR'],
    'Bearish Harami (C1-C2) confirmed by C3 closing strictly below C1 low.',
    'Close above C1 high.',
    6,
    ['Explicitly requires C3 close breakdown'],
    ['Failure to clear C1.low omits confirmation'],
    'TEST-018'
  ),
  makeDef(
    'PAT-THR-ABANDONED-BABY',
    'Abandoned Baby',
    'الطفل المهجور',
    'THREE_CANDLE',
    3,
    'NEUTRAL',
    { c2DojiMaxBodyRatio: 0.12 },
    { nonOverlappingMiddleCandleWithGaps: true },
    { strictGapSeparation: true },
    { dojiBodyMax: 0.12 },
    ['SESSION_GAP_OR_DISCONTINUITY'],
    'C2 Doji whose full High-Low range strictly gaps clear of both C1 and C3 ranges.',
    'Close inside the gap zone.',
    6,
    ['Rare in continuous 24h XAUUSD feeds outside weekend opens'],
    ['Without true non-overlapping gap never fires falsely'],
    'TEST-018'
  ),

  // ── FAMILY 4: ADVANCED PRICE ACTION (9) ──────────────────────────────────
  makeDef(
    'PAT-ADV-MULTI-REJECTION',
    'Multi-Candle Rejection',
    'رفض سعري متعدد الشموع',
    'ADVANCED_PRICE_ACTION',
    3,
    'NEUTRAL',
    { repeatedRejectionWicks: true, minBarsWithLongWick: 2 },
    { alignedWickRatioMin: 0.42 },
    { boundaryProximityAtr: 0.35 },
    { consecutiveAlignedRejections: 2 },
    ['SEQUENCE_ACTIVE'],
    '2+ consecutive candles rejecting identical high/low zone with >=42% aligned wicks.',
    'Full close beyond rejected zone.',
    6,
    ['Checks upper and lower rejection separately'],
    ['Bidirectional opposing rejections yield AMBIGUOUS'],
    'TEST-022'
  ),
  makeDef(
    'PAT-ADV-COMPRESSION-BREAKOUT',
    'Compression Breakout',
    'اختراق الانضغاط السعري',
    'ADVANCED_PRICE_ACTION',
    4,
    'NEUTRAL',
    { priorCompressionBarsMin: 3, breakoutBodyRatioMin: 0.6 },
    { closeBeyondCompressionRange: true },
    { breakoutAtrRangeMin: 1.25 },
    { compressionRelRangeMax: 'config.compressionMaxRelativeRange' },
    ['COMPRESSION_CLUSTER'],
    '3+ tight bars (RelRange <= 0.72) followed by high-body expansion close outside cluster.',
    'Immediate return close back inside compression box.',
    6,
    ['Direction assigned from breakout close'],
    ['Wide wicks on breakout candle downgrade to CANDIDATE'],
    'TEST-024'
  ),
  makeDef(
    'PAT-ADV-FAILED-BREAKOUT',
    'Failed Breakout',
    'اختراق كاذب (فاشل)',
    'ADVANCED_PRICE_ACTION',
    3,
    'NEUTRAL',
    { breakoutFollowedByReturnClose: true },
    { closedBackInsideReferenceRange: true },
    { validReferenceLevelRequired: true },
    { lookbackBars: 3 },
    ['VERIFIED_REFERENCE_LEVEL'],
    'Candle closes outside verified reference level, then subsequent bar closes back inside within 3 bars.',
    'Re-break and close back outside level.',
    5,
    ['Requires verified reference level — never invents synthetic level'],
    ['Single wick poke without close beyond level is NOT a breakout attempt'],
    'TEST-026'
  ),
  makeDef(
    'PAT-ADV-BREAKOUT-RETEST',
    'Breakout-Retest Continuation',
    'اختراق وإعادة اختبار مؤكدة',
    'ADVANCED_PRICE_ACTION',
    4,
    'NEUTRAL',
    { confirmedBreakoutBar: true, retestTouch: true, continuationClose: true },
    { continuationCloseBeyondBreakoutClose: true },
    { minBars: 3 },
    { retestZoneToleranceAtr: 0.25 },
    ['VERIFIED_REFERENCE_LEVEL'],
    'Confirmed close beyond verified level -> pullback touching level -> continuation close beyond breakout close.',
    'Close strictly back inside prior range.',
    8,
    ['Touch alone yields CANDIDATE, never CONFIRMED'],
    ['No continuation close keeps retest CANDIDATE'],
    'TEST-027'
  ),
  makeDef(
    'PAT-ADV-IMPULSE-PULLBACK-CONT',
    'Impulse-Pullback-Continuation',
    'اندفاع ثم تصحيح ثم استمرار',
    'ADVANCED_PRICE_ACTION',
    5,
    'NEUTRAL',
    { impulseBarsMin: 2, pullbackContainedWithinImpulse: true, continuationBreakClose: true },
    { orderedStructure: true },
    { impulseAtrMin: 1.1 },
    { maxPullbackRetracement: 0.65 },
    ['IMPULSE_CONTEXT'],
    'Directional impulse followed by shallow counter-pullback (<=65%) and directional resumption close.',
    'Close beyond impulse origin.',
    6,
    ['Tracks bullish and bearish impulses symmetrically'],
    ['Deep pullback > 65% negates'],
    'TEST-022'
  ),
  makeDef(
    'PAT-ADV-FAILED-CONTINUATION',
    'Failed Continuation',
    'فشل الاستمرارية',
    'ADVANCED_PRICE_ACTION',
    3,
    'NEUTRAL',
    { impulseBarNegatedByOppositeClose: true },
    { closeReversesPriorImpulseOrigin: true },
    { priorBodyRatioMin: 0.55 },
    { reversalCoverageMin: 1.0 },
    ['IMPULSE_OR_BULLISH_OR_BEARISH'],
    'Strong directional bar followed immediately by opposite close past prior open.',
    'Reversal bar engulfed back.',
    5,
    ['Directly aligns with FAILED_CONTINUATION sequence state'],
    ['Low range bars excluded'],
    'TEST-022'
  ),
  makeDef(
    'PAT-ADV-EXHAUSTION-CANDIDATE',
    'Exhaustion Candidate',
    'مرشح استنفاد الزخم',
    'ADVANCED_PRICE_ACTION',
    3,
    'AMBIGUOUS',
    { priorTrendRun: true, climaticRejectionBar: true },
    { adverseWickRatioMin: 0.48 },
    { relativeRangeMin: 1.1 },
    { wickMin: 0.48 },
    ['IMPULSE_OR_ACCELERATION'],
    'Extended directional run culminates in wide bar with >=48% adverse rejection wick.',
    'Continuation close past rejection wick tip.',
    4,
    ['Explicitly labeled CANDIDATE unless opposite close follows'],
    ['Requires next bar confirmation'],
    'TEST-022'
  ),
  makeDef(
    'PAT-ADV-FAILED-REVERSAL',
    'Failed Reversal',
    'انعكاس فاشل',
    'ADVANCED_PRICE_ACTION',
    3,
    'NEUTRAL',
    { reversalAttemptBar: true, invalidatedByOriginalTrendClose: true },
    { originalTrendResumption: true },
    { rangeMinGtZero: true },
    { invalidationWindowBars: 3 },
    ['PRIOR_REVERSAL_CANDIDATE'],
    'Prior reversal candle (Hammer/Shooting Star/Engulfing) invalidated within 3 bars by opposite close.',
    'Secondary reversal pattern.',
    5,
    ['Important false-signal warning input'],
    ['None'],
    'TEST-020'
  ),
  makeDef(
    'PAT-ADV-CONTEXT-REVERSAL',
    'Contextual Reversal Structure',
    'بنية انعكاس سياقية',
    'ADVANCED_PRICE_ACTION',
    4,
    'NEUTRAL',
    { reversalPatternPresent: true, sequenceShiftConfirmed: true },
    { multiBarConfirmation: true },
    { minAtrRatio: 0.8 },
    { compositeEvidenceMinGroups: 2 },
    ['SEQUENCE_AND_PATTERN_ALIGNMENT'],
    'Closed reversal pattern combined with sequence momentum deceleration & follow-through close.',
    'Close past extreme of reversal pivot.',
    6,
    ['Requires independent evidence groups'],
    ['Suppressed to CANDIDATE if higher TF conflicts'],
    'TEST-028'
  ),
];

export function listPatternDefinitions(): PatternDefinition[] {
  const rows = db.prepare(`SELECT * FROM emp002_pattern_definitions ORDER BY family, pattern_id`).all() as Array<Record<string, unknown>>;
  if (rows.length >= MASTER_PATTERN_DEFINITIONS.length) {
    return rows.map((r) => {
      const spec = JSON.parse(String(r.spec_json)) as Omit<
        PatternDefinition,
        'pattern_id' | 'name_en' | 'name_ar' | 'family' | 'required_candle_count' | 'direction_bias' | 'version' | 'active' | 'created_at'
      >;
      return {
        pattern_id: String(r.pattern_id),
        name_en: String(r.name_en),
        name_ar: String(r.name_ar),
        family: String(r.family) as Emp002PatternFamily,
        required_candle_count: Number(r.required_candle_count),
        direction_bias: String(r.direction_bias) as Emp002Direction,
        ...spec,
        version: String(r.version),
        active: Number(r.active) === 1,
        created_at: String(r.created_at),
      };
    });
  }
  return MASTER_PATTERN_DEFINITIONS;
}

export function ensurePatternDefinitionsSeeded(): void {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO emp002_pattern_definitions (
      pattern_id, name_en, name_ar, family, required_candle_count, direction_bias, spec_json, version, active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const tx = db.transaction(() => {
    for (const p of MASTER_PATTERN_DEFINITIONS) {
      const spec = {
        body_rules: p.body_rules,
        wick_rules: p.wick_rules,
        range_rules: p.range_rules,
        ratios: p.ratios,
        context_requirements: p.context_requirements,
        completion_rule: p.completion_rule,
        invalidation_rule: p.invalidation_rule,
        expiration_bars: p.expiration_bars,
        edge_cases: p.edge_cases,
        ambiguous_cases: p.ambiguous_cases,
        test_fixtures_ref: p.test_fixtures_ref,
      };
      ins.run(
        p.pattern_id,
        p.name_en,
        p.name_ar,
        p.family,
        p.required_candle_count,
        p.direction_bias,
        JSON.stringify(spec),
        p.version,
        p.active ? 1 : 0,
        p.created_at
      );
    }
  });
  tx();
}

export function getActivePatternConfiguration(configId = 'CFG-EMP002-BASE'): PatternConfiguration {
  const row = db.prepare(`SELECT * FROM emp002_pattern_configs WHERE config_id = ?`).get(configId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new Error(`Configuration ${configId} not found.`);
  }
  return {
    config_id: String(row.config_id),
    version: String(row.version),
    status: String(row.status) as PatternConfiguration['status'],
    parameters: JSON.parse(String(row.parameters_json)) as PatternConfiguration['parameters'],
    locked_for_final_test: Number(row.locked_for_final_test) === 1,
    approved_by: row.approved_by ? String(row.approved_by) : null,
    created_by: String(row.created_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function proposeOrApproveConfigRevision(
  params: {
    configId: string;
    newVersion: string;
    changeSummary: string;
    parameterOverrides: Partial<PatternConfiguration['parameters']>;
    action: 'PROPOSE' | 'APPROVE_AND_ACTIVATE' | 'LOCK_FOR_FINAL_TEST';
  },
  actorId: string,
  actorRole: string
): { config: PatternConfiguration; revision: ConfigurationRevision } {
  const current = getActivePatternConfiguration(params.configId);

  // Absolute rule: never tune locked final-test configuration after evaluation!
  if (current.locked_for_final_test && params.action !== 'APPROVE_AND_ACTIVATE') {
    throw new Error('LOCKED_FINAL_TEST_VIOLATION: يُحظر تعديل معاملات تكوين مقفل للاختبار النهائي.');
  }
  if (current.locked_for_final_test && Object.keys(params.parameterOverrides || {}).length > 0) {
    throw new Error('LOCKED_FINAL_TEST_VIOLATION: التكوين مقفل ولا يقبل تعديل المعاملات.');
  }

  // RBAC: Only SUPER ADMIN, AUDITOR (MGR-004), or CEO may approve or lock configurations
  if (params.action === 'APPROVE_AND_ACTIVATE' || params.action === 'LOCK_FOR_FINAL_TEST') {
    if (!['SUPER ADMIN', 'AUDITOR', 'CEO'].includes(actorRole)) {
      throw new Error(`RBAC_DENIED: الدور ${actorRole} غير مخول باعتماد أو قفل إعدادات EMP-002.`);
    }
  }

  const mergedParams = { ...current.parameters, ...(params.parameterOverrides || {}) };
  const now = new Date().toISOString();
  const revId = `E2CREV-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const approvalStatus: ConfigurationRevision['approval_status'] =
    params.action === 'PROPOSE' ? 'PENDING_REVIEW' : 'APPROVED';

  const revision: ConfigurationRevision = {
    revision_id: revId,
    config_id: params.configId,
    version: params.newVersion,
    change_summary: params.changeSummary,
    diff_json: JSON.stringify({ before: current.parameters, after: mergedParams }),
    approval_status: approvalStatus,
    actor_id: actorId,
    reviewer_id: approvalStatus === 'APPROVED' ? actorId : null,
    created_at: now,
  };

  db.prepare(
    `INSERT INTO emp002_config_revisions (
      revision_id, config_id, version, change_summary, diff_json, approval_status, actor_id, reviewer_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    revision.revision_id,
    revision.config_id,
    revision.version,
    revision.change_summary,
    revision.diff_json,
    revision.approval_status,
    revision.actor_id,
    revision.reviewer_id,
    revision.created_at
  );

  if (approvalStatus === 'APPROVED') {
    const newStatus = params.action === 'LOCK_FOR_FINAL_TEST' ? 'LOCKED_FINAL_TEST' : 'APPROVED';
    const isLocked = params.action === 'LOCK_FOR_FINAL_TEST' ? 1 : current.locked_for_final_test ? 1 : 0;
    db.prepare(
      `UPDATE emp002_pattern_configs
       SET version = ?, status = ?, parameters_json = ?, locked_for_final_test = ?, approved_by = ?, updated_at = ?
       WHERE config_id = ?`
    ).run(params.newVersion, newStatus, JSON.stringify(mergedParams), isLocked, actorId, now, params.configId);
  }

  appendAuditLog(actorId, actorRole, `EMP002_CONFIG_${params.action}`, 'emp002_pattern_configs', params.configId, {
    revisionId: revId,
    newVersion: params.newVersion,
  });

  return { config: getActivePatternConfiguration(params.configId), revision };
}
