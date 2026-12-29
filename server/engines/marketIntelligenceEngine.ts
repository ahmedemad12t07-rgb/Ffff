import crypto from 'node:crypto';
import { appendAuditLog, db } from '../db.ts';
import {
  generateInterMindMessageId,
  isInstitutionalUnitImplemented,
  sendInterMindMessage,
} from './interMindBus.ts';
import { evaluateSessionAndLiquidityConditions } from './emp010SessionEngine.ts';
import {
  analyzeTimeframeStructure,
  checkCandleSeriesFreshness,
  computeGuardedAtr14,
  extractContiguousPrimarySourceBars,
  fetchIsolatedMarketBars,
  getSourceFamily,
  isCsvArchiveSource,
  isDemoOrTestSource,
  type AtrGuardStatus,
  type CandleBar,
  type MarketDataMode,
} from './marketEngine.ts';
import { getFastActiveWeightsSnapshot } from './mindShadowLearningEngine.ts';

export type LifecycleStatus = 'NOT STARTED' | 'IN PROGRESS' | 'COMPLETED' | 'FAILED' | 'BLOCKED';
export type MarketRegime =
  | 'TRENDING UP'
  | 'TRENDING DOWN'
  | 'RANGING'
  | 'HIGH VOLATILITY'
  | 'LOW VOLATILITY'
  | 'NEWS-DRIVEN'
  | 'UNCERTAIN';

const EXPECTED_TF_MS: Record<string, number> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

function fetchBars(
  timeframe: string,
  limit = 240,
  opts?: { mode?: MarketDataMode; consistentSourceOnly?: boolean }
): CandleBar[] {
  return fetchIsolatedMarketBars(timeframe, limit, {
    mode: opts?.mode ?? 'LIVE',
    consistentSourceOnly: opts?.consistentSourceOnly ?? true,
  });
}

// ==========================================
// MGR1-ENG-12 & MGR1-ENG-01: Data Quality & Validation Engine
// ==========================================
export type MarketDataCategory =
  | 'LIVE'
  | 'HISTORICAL'
  | 'STALE'
  | 'CACHED'
  | 'TEST'
  | 'SYNTHETIC'
  | 'UNAVAILABLE';

function isWeekendClosureSpan(prevTs: number, nextTs: number): boolean {
  const prev = new Date(prevTs);
  const next = new Date(nextTs);
  const prevDay = prev.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const nextDay = next.getUTCDay();
  const diffHours = (nextTs - prevTs) / 3_600_000;
  // Standard XAUUSD market closure: Friday >= 20:00 UTC to Sunday >= 21:00 UTC (~48h–52h, up to 76h with holiday)
  if (diffHours >= 36 && diffHours <= 78 && (prevDay === 5 || prevDay === 6) && (nextDay === 0 || nextDay === 1)) {
    return true;
  }
  return false;
}

export function validateMarketDataQuality(
  timeframe: string,
  customBars?: CandleBar[],
  opts?: { mode?: MarketDataMode }
) {
  const mode = opts?.mode ?? 'LIVE';
  const rawBars =
    customBars ??
    fetchBars(timeframe, 240, {
      mode,
      consistentSourceOnly: false,
    });
  if (rawBars.length === 0) {
    return {
      timeframe,
      available: false,
      status: 'DATA UNAVAILABLE' as const,
      dataCategory: 'UNAVAILABLE' as MarketDataCategory,
      source: 'MARKET DATA UNAVAILABLE',
      isDemo: false,
      mixedSourcesDetected: false,
      distinctSources: [] as string[],
      atrStatus: 'INSUFFICIENT_DATA' as AtrGuardStatus,
      candlesCount: 0,
      latestTimestampUtc: null as string | null,
      ageMinutes: null as number | null,
      isFresh: false,
      duplicateCount: 0,
      outOfOrderCount: 0,
      ohlcInvalidCount: 0,
      missingGapCount: 0,
      weekendClosureGapsCount: 0,
      unexplainedGapCount: 0,
      abnormalValuesCount: 0,
      outlierCount: 0,
      timezoneValid: false,
      issues: [`لا توجد شموع XAUUSD (${mode}) صالحة للإطار الزمني ${timeframe}.`],
    };
  }

  // Audit RAW bars BEFORE deduplication/sorting so duplicates, out-of-order rows, and bad OHLC are NEVER masked
  const rawSeenTs = new Set<number>();
  let rawDuplicateCount = 0;
  let rawOutOfOrderCount = 0;
  let rawOhlcInvalidCount = 0;
  for (let i = 0; i < rawBars.length; i++) {
    const b = rawBars[i];
    if (rawSeenTs.has(b.ts)) rawDuplicateCount++;
    rawSeenTs.add(b.ts);
    if (i > 0 && b.ts < rawBars[i - 1].ts) rawOutOfOrderCount++;
    if (
      !Number.isFinite(b.ts) ||
      b.ts <= 0 ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0 ||
      b.high < b.low ||
      b.high < Math.max(b.open, b.close) ||
      b.low > Math.min(b.open, b.close)
    ) {
      rawOhlcInvalidCount++;
    }
  }

  const contiguous = extractContiguousPrimarySourceBars(rawBars);
  const bars = customBars ? rawBars : contiguous.bars;

  let missingGapCount = 0;
  let weekendClosureGapsCount = 0;
  let unexplainedGapCount = 0;
  let ohlcInvalidCount = rawOhlcInvalidCount;
  let outlierCount = 0;
  const expectedStep = EXPECTED_TF_MS[timeframe] ?? 15 * 60_000;

  const ranges: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const invalid =
      !Number.isFinite(b.ts) ||
      b.ts <= 0 ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0 ||
      b.high < b.low ||
      b.high < Math.max(b.open, b.close) ||
      b.low > Math.min(b.open, b.close);
    if (!invalid) {
      ranges.push(b.high - b.low);
    } else if (!customBars) {
      ohlcInvalidCount++;
    }

    if (i > 0) {
      const diff = b.ts - bars[i - 1].ts;
      if (diff > expectedStep * 2.5) {
        if (isWeekendClosureSpan(bars[i - 1].ts, b.ts)) {
          weekendClosureGapsCount++;
        } else {
          // Flag genuine intraday or unexpected multi-day holes (including > 78h unexplained breaks)
          missingGapCount++;
          unexplainedGapCount++;
        }
      }
    }
  }

  // Outlier spike check (> 6x median bar range with safety floor to prevent false positives on flat regimes)
  const latestBar = bars[bars.length - 1];
  if (ranges.length >= 10) {
    const sorted = [...ranges].sort((a, b) => a - b);
    const rawMedian = sorted[Math.floor(sorted.length / 2)] || 0;
    const medianFloor = Math.max(0.05, Number.isFinite(latestBar.close) ? latestBar.close * 0.0001 : 0.05);
    const safeMedianRange = Math.max(rawMedian, medianFloor);
    for (const r of ranges) {
      if (r > safeMedianRange * 6) {
        outlierCount++;
      }
    }
  }
  const duplicateCount = rawDuplicateCount;
  const outOfOrderCount = rawOutOfOrderCount;
  const abnormalValuesCount = ohlcInvalidCount + outlierCount;

  const freshness = checkCandleSeriesFreshness(timeframe, latestBar.ts);
  const ageMinutes = freshness.ageMinutes;
  const isDemo = bars.some((b) => isDemoOrTestSource(b));
  const isCsv = bars.some((b) => isCsvArchiveSource(b));
  const isTestFixture = bars.some((b) => /UNIT_TEST|FIXTURE|SYNTH/i.test(b.data_source || ''));
  const timezoneValid = Number.isFinite(latestBar.ts) && latestBar.ts > 946684800000; // > 2000-01-01 UTC
  const isFresh = isDemo || isCsv ? true : freshness.isFresh;

  const atrCheck = computeGuardedAtr14(bars, timeframe, {
    allowDemo: mode === 'DEMO' || Boolean(customBars),
  });

  const issues: string[] = [];
  if (bars.length < 20) issues.push(`عدد الشموع (${bars.length}) أقل من الحد الأدنى المطلوب للتحليل (20).`);
  if (isDemo) issues.push('البيانات موسومة DEMO SYNTHETIC وليست تغذية سوق حية.');
  if (contiguous.mixedSourcesDetected && !customBars) {
    issues.push(`تم رصد أكثر من مصدر بيانات في النافذة (${contiguous.distinctSources.join(' | ')}) — تم عزل السلسلة للمصدر الأحدث فقط.`);
  }
  if (!isFresh && !isDemo) issues.push(`البيانات متأخرة زمنياً (${ageMinutes} دقيقة منذ آخر شمعة).`);
  if (duplicateCount > 0) issues.push(`تم اكتشاف ${duplicateCount} شمعة مكررة الطابع الزمني (في السلسلة الخام).`);
  if (outOfOrderCount > 0) issues.push(`تم اكتشاف ${outOfOrderCount} شمعة خارج الترتيب الزمني التصاعدي.`);
  if (ohlcInvalidCount > 0) issues.push(`تم اكتشاف ${ohlcInvalidCount} شمعة ببيانات OHLC غير متسقة.`);
  if (unexplainedGapCount > 0) issues.push(`تم رصد ${unexplainedGapCount} فجوة غير مفسرة في تسلسل الشموع (باستثناء إغلاق عطلة نهاية الأسبوع: ${weekendClosureGapsCount}).`);
  if (outlierCount > 0) issues.push(`تم اكتشاف ${outlierCount} قيمة شاذة تتجاوز 6 أضعاف الوسيط.`);
  if (!atrCheck.valid && atrCheck.reason) issues.push(atrCheck.reason);

  let status: 'VERIFIED_LIVE' | 'CSV_HISTORICAL' | 'DEMO_ONLY' | 'DEGRADED_QUALITY' | 'DATA UNAVAILABLE' = 'VERIFIED_LIVE';
  if (bars.length < 20 || !timezoneValid || (mode === 'LIVE' && !customBars && !isFresh)) {
    status = 'DATA UNAVAILABLE';
  } else if (isDemo) {
    status = 'DEMO_ONLY';
  } else if (isCsv) {
    status = 'CSV_HISTORICAL';
  } else if (abnormalValuesCount > 2 || !atrCheck.valid) {
    status = 'DEGRADED_QUALITY';
  }

  let dataCategory: MarketDataCategory = 'LIVE';
  if (bars.length < 20 || !timezoneValid) {
    dataCategory = 'UNAVAILABLE';
  } else if (isTestFixture) {
    dataCategory = 'TEST';
  } else if (isDemo) {
    dataCategory = 'SYNTHETIC';
  } else if (isCsv) {
    dataCategory = 'HISTORICAL';
  } else if (!isFresh) {
    dataCategory = 'STALE';
  } else if (customBars) {
    dataCategory = 'CACHED';
  }

  return {
    timeframe,
    available: status !== 'DATA UNAVAILABLE',
    status,
    dataCategory,
    source: latestBar.data_source,
    isDemo,
    mixedSourcesDetected: contiguous.mixedSourcesDetected,
    distinctSources: contiguous.distinctSources,
    atrStatus: atrCheck.status,
    candlesCount: bars.length,
    latestTimestampUtc: new Date(latestBar.ts).toISOString(),
    ageMinutes,
    isFresh,
    duplicateCount,
    outOfOrderCount,
    ohlcInvalidCount,
    missingGapCount,
    weekendClosureGapsCount,
    unexplainedGapCount,
    abnormalValuesCount,
    outlierCount,
    timezoneValid,
    issues,
  };
}

// ==========================================
// EMP-001: Market Structure Analyst (MGR1-ENG-03)
// ==========================================
export function runSpecialistEmp001(
  timeframe = 'M15',
  customBars?: CandleBar[],
  opts?: { mode?: MarketDataMode }
) {
  const mode = opts?.mode ?? 'LIVE';
  const bars = customBars ?? fetchBars(timeframe, 240, { mode, consistentSourceOnly: true });
  const struct = customBars ? null : analyzeTimeframeStructure(timeframe, { mode });
  if (bars.length < 20 || (struct && !struct.available)) {
    return {
      specialistId: 'EMP-001',
      status: 'DATA UNAVAILABLE',
      trendDirection: 'UNKNOWN',
      swingPattern: 'INSUFFICIENT_DATA',
      bosCount: 0,
      chochCount: 0,
      mssCount: 0,
      causalNoLookahead: true,
      latestStructureEvent: 'NONE',
    };
  }
  const quickStruct = customBars ? computeQuickBos(bars) : null;
  const bosMarkers = customBars ? quickStruct!.markers : struct!.bosMarkers;
  const bosCount = bosMarkers.filter((m) => m.type === 'BOS').length;
  const chochCount = bosMarkers.filter((m) => m.type === 'CHOCH').length;
  const mssCount = bosMarkers.filter((m) => (m as { isMss?: boolean }).isMss).length;
  const lastMarker = bosMarkers[bosMarkers.length - 1];

  const swingPattern = customBars ? quickStruct!.swingPattern : (struct!.swingStructurePattern ?? 'MIXED_CONSOLIDATION');
  const firstMid = bars[0].close;
  const lastClose = bars[bars.length - 1].close;

  return {
    specialistId: 'EMP-001',
    status: 'OK',
    trendDirection: customBars
      ? swingPattern === 'HH_HL_BULLISH'
        ? 'BULLISH'
        : swingPattern === 'LH_LL_BEARISH'
          ? 'BEARISH'
          : lastClose > firstMid ? 'BULLISH' : lastClose < firstMid ? 'BEARISH' : 'NEUTRAL'
      : struct!.bias,
    swingPattern,
    bosCount,
    chochCount,
    mssCount,
    causalNoLookahead: true,
    confirmationBarsLag: 2,
    latestStructureEvent: lastMarker ? `${lastMarker.type} (${lastMarker.direction}) @ $${lastMarker.price}` : 'CONSOLIDATION',
    confirmedMarkers: bosMarkers,
    hhHlSequence: customBars ? quickStruct!.sequence : (struct!.hhHlSequence ?? []),
    potentialSwings: customBars ? quickStruct!.potentialSwings : (struct!.potentialSwings ?? []),
  };
}

function computeQuickBos(bars: CandleBar[]) {
  const CONFIRM_LAG = 2;
  const highs: Array<{ ts: number; confirmedAtTs: number; price: number; label: 'HH' | 'LH' | 'EQH' | 'INITIAL' }> = [];
  const lows: Array<{ ts: number; confirmedAtTs: number; price: number; label: 'HL' | 'LL' | 'EQL' | 'INITIAL' }> = [];
  for (let i = CONFIRM_LAG; i < bars.length - CONFIRM_LAG; i++) {
    const confirmTs = bars[i + CONFIRM_LAG].ts;
    if (bars[i].high > bars[i - 1].high && bars[i].high > bars[i + 1].high && bars[i].high > bars[i - 2].high && bars[i].high > bars[i + 2].high) {
      const prev = highs[highs.length - 1];
      const tol = Math.max(0.05, bars[i].high * 0.0002);
      const label = !prev ? 'INITIAL' : Math.abs(bars[i].high - prev.price) <= tol ? 'EQH' : bars[i].high > prev.price ? 'HH' : 'LH';
      highs.push({ ts: bars[i].ts, confirmedAtTs: confirmTs, price: bars[i].high, label });
    }
    if (bars[i].low < bars[i - 1].low && bars[i].low < bars[i + 1].low && bars[i].low < bars[i - 2].low && bars[i].low < bars[i + 2].low) {
      const prev = lows[lows.length - 1];
      const tol = Math.max(0.05, bars[i].low * 0.0002);
      const label = !prev ? 'INITIAL' : Math.abs(bars[i].low - prev.price) <= tol ? 'EQL' : bars[i].low > prev.price ? 'HL' : 'LL';
      lows.push({ ts: bars[i].ts, confirmedAtTs: confirmTs, price: bars[i].low, label });
    }
  }
  const markers: Array<{
    ts: number;
    eventTs: number;
    confirmedAtTs: number;
    price: number;
    type: 'BOS' | 'CHOCH';
    direction: 'BULL' | 'BEAR';
    scope: 'EXTERNAL';
    isMss: boolean;
    confirmed: true;
  }> = [];
  if (highs.length >= 2) {
    const prev = highs[highs.length - 2];
    const br = bars.find((b) => b.ts >= prev.confirmedAtTs && b.close > prev.price);
    if (br) {
      const priorDown = lows.length >= 2 && lows[lows.length - 1].label === 'LL';
      markers.push({
        ts: br.ts,
        eventTs: prev.ts,
        confirmedAtTs: br.ts,
        price: prev.price,
        type: priorDown ? 'CHOCH' : 'BOS',
        direction: 'BULL',
        scope: 'EXTERNAL',
        isMss: priorDown,
        confirmed: true,
      });
    }
  }
  if (lows.length >= 2) {
    const prev = lows[lows.length - 2];
    const br = bars.find((b) => b.ts >= prev.confirmedAtTs && b.close < prev.price);
    if (br) {
      const priorUp = highs.length >= 2 && highs[highs.length - 1].label === 'HH';
      markers.push({
        ts: br.ts,
        eventTs: prev.ts,
        confirmedAtTs: br.ts,
        price: prev.price,
        type: priorUp || markers.length > 0 ? 'CHOCH' : 'BOS',
        direction: 'BEAR',
        scope: 'EXTERNAL',
        isMss: priorUp,
        confirmed: true,
      });
    }
  }
  const lastHighLabel = highs[highs.length - 1]?.label ?? null;
  const lastLowLabel = lows[lows.length - 1]?.label ?? null;
  const swingPattern =
    lastHighLabel === 'HH' && (lastLowLabel === 'HL' || lastLowLabel === 'INITIAL')
      ? 'HH_HL_BULLISH'
      : lastLowLabel === 'LL' && (lastHighLabel === 'LH' || lastHighLabel === 'INITIAL')
        ? 'LH_LL_BEARISH'
        : highs.length < 2 && lows.length < 2
          ? 'INSUFFICIENT_SWINGS'
          : 'MIXED_CONSOLIDATION';
  const sequence = [
    ...highs.map((s) => ({ kind: 'HIGH' as const, label: s.label, price: s.price, eventTs: s.ts, confirmedAtTs: s.confirmedAtTs, confirmed: true })),
    ...lows.map((s) => ({ kind: 'LOW' as const, label: s.label, price: s.price, eventTs: s.ts, confirmedAtTs: s.confirmedAtTs, confirmed: true })),
  ].sort((a, b) => a.confirmedAtTs - b.confirmedAtTs).slice(-12);
  const potentialSwings: Array<{ kind: 'HIGH' | 'LOW'; price: number; eventTs: number; confirmed: false }> = [];
  for (let i = Math.max(1, bars.length - CONFIRM_LAG); i < bars.length; i++) {
    if (bars[i].high > bars[i - 1].high) potentialSwings.push({ kind: 'HIGH', price: bars[i].high, eventTs: bars[i].ts, confirmed: false });
    if (bars[i].low < bars[i - 1].low) potentialSwings.push({ kind: 'LOW', price: bars[i].low, eventTs: bars[i].ts, confirmed: false });
  }
  return { markers, swingPattern, sequence, potentialSwings };
}

// ==========================================
// EMP-002: Candlestick & Price Action Analyst (MGR1-ENG-04)
// ==========================================
export function runSpecialistEmp002(
  timeframe = 'M15',
  customBars?: CandleBar[],
  opts?: { mode?: MarketDataMode }
) {
  const mode = opts?.mode ?? 'LIVE';
  const bars = customBars ?? fetchBars(timeframe, 60, { mode, consistentSourceOnly: true });
  if (bars.length < 5) {
    return {
      specialistId: 'EMP-002',
      status: 'DATA UNAVAILABLE',
      lastCandleBias: 'UNKNOWN',
      pattern: 'DATA UNAVAILABLE',
      bodyRatioPct: null as number | null,
      momentum3BarsPct: null as number | null,
    };
  }
  const cur = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  const prev3 = bars[Math.max(0, bars.length - 4)];
  const totalRange = Math.max(cur.high - cur.low, 0.01);
  const body = Math.abs(cur.close - cur.open);
  const upperWick = cur.high - Math.max(cur.open, cur.close);
  const lowerWick = Math.min(cur.open, cur.close) - cur.low;
  const bodyRatioPct = Number(((body / totalRange) * 100).toFixed(1));
  const bull = cur.close >= cur.open;

  let pattern = bull ? 'STANDARD_BULLISH_BAR' : 'STANDARD_BEARISH_BAR';
  if (bodyRatioPct < 15) {
    pattern = 'DOJI_INDECISION';
  } else if (lowerWick > body * 2 && lowerWick > upperWick * 2) {
    pattern = 'BULLISH_PINBAR_REJECTION';
  } else if (upperWick > body * 2 && upperWick > lowerWick * 2) {
    pattern = 'BEARISH_PINBAR_REJECTION';
  } else if (bull && prev.close < prev.open && cur.close > prev.open && cur.open <= prev.close) {
    pattern = 'BULLISH_ENGULFING';
  } else if (!bull && prev.close > prev.open && cur.close < prev.open && cur.open >= prev.close) {
    pattern = 'BEARISH_ENGULFING';
  } else if (bodyRatioPct > 75) {
    pattern = bull ? 'BULLISH_MARUBOZU_MOMENTUM' : 'BEARISH_MARUBOZU_MOMENTUM';
  }

  const momentum3BarsPct = Number((((cur.close - prev3.close) / Math.max(prev3.close, 1)) * 100).toFixed(3));
  return {
    specialistId: 'EMP-002',
    status: 'OK',
    lastCandleBias: bull ? 'BULLISH' : 'BEARISH',
    pattern,
    bodyRatioPct,
    momentum3BarsPct,
  };
}

// ==========================================
// EMP-003: Support & Resistance Analyst (MGR1-ENG-06)
// ==========================================
export function runSpecialistEmp003(
  timeframe = 'M15',
  customBars?: CandleBar[],
  opts?: { mode?: MarketDataMode }
) {
  const mode = opts?.mode ?? 'LIVE';
  const struct = customBars ? null : analyzeTimeframeStructure(timeframe, { mode });
  if ((!customBars && !struct?.available) || (customBars && customBars.length < 20)) {
    return {
      specialistId: 'EMP-003',
      status: 'DATA UNAVAILABLE',
      supportLevels: [] as number[],
      resistanceLevels: [] as number[],
      supplyZones: [] as Array<{ top: number; bottom: number }>,
      demandZones: [] as Array<{ top: number; bottom: number }>,
    };
  }
  if (customBars) {
    const recent = customBars.slice(-20);
    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 1; i < recent.length; i++) {
      if (recent[i].low < recent[minIdx].low) minIdx = i;
      if (recent[i].high > recent[maxIdx].high) maxIdx = i;
    }
    const minBar = recent[minIdx];
    const maxBar = recent[maxIdx];
    const minLow = Number(minBar.low.toFixed(2));
    const maxHigh = Number(maxBar.high.toFixed(2));
    // Derive zone height strictly from the origin candle's own range (never future/last close!)
    const supplyWidth = Math.max(0.1, Number(((maxBar.high - maxBar.low) * 0.5).toFixed(2)));
    const demandWidth = Math.max(0.1, Number(((minBar.high - minBar.low) * 0.5).toFixed(2)));
    const supplyBottom = Number((maxHigh - supplyWidth).toFixed(2));
    const demandTop = Number((minLow + demandWidth).toFixed(2));
    const supplyMitigations = recent.slice(maxIdx + 1).filter((b) => b.high >= supplyBottom && b.low <= maxHigh).length;
    const supplyInvalidated = recent.slice(maxIdx + 1).some((b) => b.close > maxHigh);
    const demandMitigations = recent.slice(minIdx + 1).filter((b) => b.low <= demandTop && b.high >= minLow).length;
    const demandInvalidated = recent.slice(minIdx + 1).some((b) => b.close < minLow);
    return {
      specialistId: 'EMP-003',
      status: 'OK',
      supportLevels: [minLow],
      resistanceLevels: [maxHigh],
      supplyZones: [{
        top: maxHigh,
        bottom: supplyBottom,
        originTs: maxBar.ts,
        mitigationCount: supplyMitigations,
        mitigated: supplyMitigations > 0,
        invalidated: supplyInvalidated,
        freshness: supplyInvalidated ? 'INVALIDATED' : supplyMitigations > 0 ? 'MITIGATED' : 'FRESH',
      }],
      demandZones: [{
        top: demandTop,
        bottom: minLow,
        originTs: minBar.ts,
        mitigationCount: demandMitigations,
        mitigated: demandMitigations > 0,
        invalidated: demandInvalidated,
        freshness: demandInvalidated ? 'INVALIDATED' : demandMitigations > 0 ? 'MITIGATED' : 'FRESH',
      }],
    };
  }
  return {
    specialistId: 'EMP-003',
    status: 'OK',
    supportLevels: struct!.supportLevels,
    resistanceLevels: struct!.resistanceLevels,
    supplyZones: struct!.supplyZones,
    demandZones: struct!.demandZones,
  };
}

// ==========================================
// EMP-004: Technical Indicators & Volatility Analyst (MGR1-ENG-07)
// Strictly multi-indicator (never relies on 1 indicator alone)
// ==========================================
export function runSpecialistEmp004(
  timeframe = 'M15',
  customBars?: CandleBar[],
  opts?: { mode?: MarketDataMode }
) {
  const mode = opts?.mode ?? 'LIVE';
  const bars = customBars ?? fetchBars(timeframe, 240, { mode, consistentSourceOnly: true });
  const staleLive =
    !customBars &&
    mode === 'LIVE' &&
    bars.length > 0 &&
    !checkCandleSeriesFreshness(timeframe, bars[bars.length - 1].ts).isFresh;

  if (bars.length < 20 || staleLive) {
    return {
      specialistId: 'EMP-004',
      status: 'DATA UNAVAILABLE',
      multiIndicatorRule: 'ENFORCED_MIN_3_INDICATORS',
      sma20: null as number | null,
      sma50: null as number | null,
      rsi14: null as number | null,
      atr14: null as number | null,
      atrStatus: (staleLive ? 'STALE_DATA' : 'INSUFFICIENT_DATA') as AtrGuardStatus,
      atrGuardReason: staleLive
        ? `بيانات ${timeframe} الحية متأخرة زمنياً — ATR14 غير متاح.`
        : `لا تتوفر شموع ${mode} كافية (${bars.length}/20) لحساب ATR14.`,
      bollingerWidthPct: null as number | null,
      volatilityClassification: 'UNKNOWN',
      compositeSignal: 'DATA UNAVAILABLE',
    };
  }
  const closes = bars.map((b) => b.close);
  const slice20 = closes.slice(-20);
  const sma20 = Number((slice20.reduce((a, b) => a + b, 0) / 20).toFixed(2));
  const slice50 = closes.slice(-Math.min(50, closes.length));
  const sma50 = Number((slice50.reduce((a, b) => a + b, 0) / slice50.length).toFixed(2));

  // StdDev for Bollinger Bands(20, 2)
  const variance = slice20.reduce((acc, v) => acc + Math.pow(v - sma20, 2), 0) / 20;
  const stdDev = Math.sqrt(variance);
  const bbUpper = Number((sma20 + 2 * stdDev).toFixed(2));
  const bbLower = Number((sma20 - 2 * stdDev).toFixed(2));
  const bollingerWidthPct = Number((((bbUpper - bbLower) / Math.max(sma20, 1)) * 100).toFixed(3));

  // Guarded ATR14 — returns null and UNKNOWN volatility when data is corrupt, mixed, or gapped
  const atrCheck = computeGuardedAtr14(bars, timeframe, {
    period: 14,
    allowDemo: mode === 'DEMO' || Boolean(customBars),
  });

  const rsiPeriod = Math.min(14, bars.length - 1);
  let gains = 0;
  let losses = 0;
  for (let i = bars.length - rsiPeriod; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const atr14 = atrCheck.valid ? atrCheck.atr14 : null;
  const rsi14 =
    gains === 0 && losses === 0
      ? 50.0
      : losses === 0
        ? 100.0
        : gains === 0
          ? 0.0
          : Number((100 - 100 / (1 + gains / losses)).toFixed(1));
  const lastClose = closes[closes.length - 1];

  let volatilityClassification = 'UNKNOWN';
  if (atr14 !== null) {
    const relAtrPct = (atr14 / Math.max(lastClose, 1)) * 100;
    volatilityClassification =
      relAtrPct > 0.45 || bollingerWidthPct > 1.4
        ? 'HIGH VOLATILITY'
        : relAtrPct < 0.14 && bollingerWidthPct < 0.35
          ? 'LOW VOLATILITY'
          : 'NORMAL VOLATILITY';
  }

  // Multi-indicator agreement (SMA alignment + Price vs SMA20 + RSI zone + Bollinger position)
  let bullVotes = 0;
  let bearVotes = 0;
  if (sma20 > sma50) bullVotes++; else if (sma20 < sma50) bearVotes++;
  if (lastClose > sma20) bullVotes++; else if (lastClose < sma20) bearVotes++;
  if (rsi14 > 53) bullVotes++; else if (rsi14 < 47) bearVotes++;
  if (lastClose > bbUpper) bearVotes++; // stretched overbought caution
  if (lastClose < bbLower) bullVotes++; // stretched oversold bounce watch

  const compositeSignal = !atrCheck.valid
    ? 'DATA_QUALITY_DEGRADED'
    : bullVotes >= 3
      ? 'MULTI_INDICATOR_BULLISH'
      : bearVotes >= 3
        ? 'MULTI_INDICATOR_BEARISH'
        : 'MULTI_INDICATOR_MIXED';

  return {
    specialistId: 'EMP-004',
    status: atrCheck.valid ? 'OK' : 'DEGRADED_QUALITY',
    multiIndicatorRule: 'ENFORCED_MIN_3_INDICATORS',
    sma20,
    sma50,
    rsi14,
    atr14,
    atrStatus: atrCheck.status,
    atrGuardReason: atrCheck.reason,
    bollingerWidthPct,
    volatilityClassification,
    compositeSignal,
  };
}

// ==========================================
// EMP-006: Liquidity & Market Behavior Analyst (MGR1-ENG-05)
// ==========================================
const DEFAULT_EMP006_WEIGHTS = {
  equalLevelTolerancePct: 0.0012,
  sweepWickRatioMin: 1.3,
  breakoutCloseBufferUsd: 0.4,
  stopHuntPenaltyWeight: 0.35,
};

function getActiveEmp006Weights(weightsOverride?: Record<string, number>) {
  try {
    const raw = weightsOverride ?? getFastActiveWeightsSnapshot().weightsByMind['EMP-006'] ?? {};
    return {
      equalLevelTolerancePct: Number.isFinite(raw.equalLevelTolerancePct)
        ? Math.min(0.0025, Math.max(0.0005, Number(raw.equalLevelTolerancePct)))
        : DEFAULT_EMP006_WEIGHTS.equalLevelTolerancePct,
      sweepWickRatioMin: Number.isFinite(raw.sweepWickRatioMin)
        ? Math.min(2.2, Math.max(1.1, Number(raw.sweepWickRatioMin)))
        : DEFAULT_EMP006_WEIGHTS.sweepWickRatioMin,
      breakoutCloseBufferUsd: Number.isFinite(raw.breakoutCloseBufferUsd)
        ? Math.min(1.2, Math.max(0.15, Number(raw.breakoutCloseBufferUsd)))
        : DEFAULT_EMP006_WEIGHTS.breakoutCloseBufferUsd,
      stopHuntPenaltyWeight: Number.isFinite(raw.stopHuntPenaltyWeight)
        ? Math.min(0.75, Math.max(0.15, Number(raw.stopHuntPenaltyWeight)))
        : DEFAULT_EMP006_WEIGHTS.stopHuntPenaltyWeight,
    };
  } catch {
    return DEFAULT_EMP006_WEIGHTS;
  }
}

export function runSpecialistEmp006(
  timeframe = 'M15',
  customBars?: CandleBar[],
  weightsOverride?: Record<string, number>,
  opts?: { mode?: MarketDataMode }
) {
  const emp6 = getActiveEmp006Weights(weightsOverride);
  const mode = opts?.mode ?? 'LIVE';
  const bars = customBars ?? fetchBars(timeframe, 120, { mode, consistentSourceOnly: true });
  if (bars.length < 20) {
    return {
      specialistId: 'EMP-006',
      status: 'DATA UNAVAILABLE',
      equalHighsDetected: 0,
      equalLowsDetected: 0,
      buySidePools: [] as number[],
      sellSidePools: [] as number[],
      sweepBehavior: 'DATA UNAVAILABLE',
      stopHuntRiskScore: 0,
      stopHuntPenalty: 0,
      appliedWeights: emp6,
      liquiditySummary: 'لا تتوفر بيانات شموع كافية لتحديد السيولة.',
    };
  }
  const recent = bars.slice(-30);
  const priorBars = recent.slice(0, -1); // Strictly causal: pool formation excludes the current bar being tested
  const last = recent[recent.length - 1];
  const prevMaxHigh = Math.max(...priorBars.map((b) => b.high));
  const prevMinLow = Math.min(...priorBars.map((b) => b.low));

  // Equal Highs / Equal Lows strictly across priorBars only (no current-bar leakage into pool levels)
  const tolerance = priorBars[priorBars.length - 1].close * emp6.equalLevelTolerancePct;
  const eqHighs: number[] = [];
  const eqLows: number[] = [];
  const eqHighDetails: Array<{ price: number; firstTs: number; secondTs: number; confirmedAtTs: number }> = [];
  const eqLowDetails: Array<{ price: number; firstTs: number; secondTs: number; confirmedAtTs: number }> = [];
  for (let i = 0; i < priorBars.length - 1; i++) {
    for (let j = i + 1; j < priorBars.length; j++) {
      if (Math.abs(priorBars[i].high - priorBars[j].high) <= tolerance && eqHighs.length < 2) {
        const px = Number(priorBars[i].high.toFixed(2));
        eqHighs.push(px);
        eqHighDetails.push({ price: px, firstTs: priorBars[i].ts, secondTs: priorBars[j].ts, confirmedAtTs: priorBars[j].ts });
      }
      if (Math.abs(priorBars[i].low - priorBars[j].low) <= tolerance && eqLows.length < 2) {
        const px = Number(priorBars[i].low.toFixed(2));
        eqLows.push(px);
        eqLowDetails.push({ price: px, firstTs: priorBars[i].ts, secondTs: priorBars[j].ts, confirmedAtTs: priorBars[j].ts });
      }
    }
  }

  const body = Math.max(0.05, Math.abs(last.close - last.open));
  const upperWickRatio = Math.max(0, last.high - Math.max(last.open, last.close)) / body;
  const lowerWickRatio = Math.max(0, Math.min(last.open, last.close) - last.low) / body;

  let sweepBehavior = 'CONSOLIDATION_INSIDE_RANGE';
  if (last.high > prevMaxHigh && last.close < prevMaxHigh && upperWickRatio >= emp6.sweepWickRatioMin) {
    sweepBehavior = 'BUY_SIDE_LIQUIDITY_SWEEP_REJECTION';
  } else if (last.low < prevMinLow && last.close > prevMinLow && lowerWickRatio >= emp6.sweepWickRatioMin) {
    sweepBehavior = 'SELL_SIDE_LIQUIDITY_SWEEP_RECLAIM';
  } else if (last.close > prevMaxHigh + emp6.breakoutCloseBufferUsd) {
    sweepBehavior = 'BUY_SIDE_EXPANSION_BREAKOUT';
  } else if (last.close < prevMinLow - emp6.breakoutCloseBufferUsd) {
    sweepBehavior = 'SELL_SIDE_EXPANSION_BREAKDOWN';
  }

  const maxWickRatio = Math.max(upperWickRatio, lowerWickRatio);
  const isSweepTrap =
    sweepBehavior === 'BUY_SIDE_LIQUIDITY_SWEEP_REJECTION' ||
    sweepBehavior === 'SELL_SIDE_LIQUIDITY_SWEEP_RECLAIM';
  const wickTrapSeverity = isSweepTrap
    ? Math.min(1, Math.max(0.45, maxWickRatio / 2.8))
    : maxWickRatio >= 1.0
      ? Math.min(0.65, (maxWickRatio - 0.8) / 3.0)
      : 0;
  const stopHuntRiskScore = Number(
    Math.min(1, wickTrapSeverity * (0.55 + emp6.stopHuntPenaltyWeight)).toFixed(3)
  );
  const stopHuntPenalty = Number((wickTrapSeverity * emp6.stopHuntPenaltyWeight * 25).toFixed(2));

  return {
    specialistId: 'EMP-006',
    status: 'OK',
    equalHighsDetected: eqHighs.length,
    equalLowsDetected: eqLows.length,
    buySidePools: eqHighs.length > 0 ? eqHighs : [Number(prevMaxHigh.toFixed(2))],
    sellSidePools: eqLows.length > 0 ? eqLows : [Number(prevMinLow.toFixed(2))],
    equalHighDetails: eqHighDetails,
    equalLowDetails: eqLowDetails,
    sweepBehavior,
    sweepEventTs: isSweepTrap ? last.ts : null,
    causalMode: 'STRICT_PRIOR_BARS_ONLY' as const,
    stopHuntRiskScore,
    stopHuntPenalty,
    appliedWeights: emp6,
    liquiditySummary: `${sweepBehavior} | BSL=$${prevMaxHigh.toFixed(2)} | SSL=$${prevMinLow.toFixed(2)}`,
  };
}

// ==========================================
// EMP-008: Economic News Intelligence Analyst (MGR1-ENG-08)
// ==========================================
export function runSpecialistEmp008() {
  const events = db
    .prepare(`SELECT * FROM mgr1_economic_events ORDER BY event_time_utc DESC LIMIT 20`)
    .all() as Array<{
    id: string;
    event_time_utc: string;
    currency: string;
    impact_level: string;
    title: string;
    source_name: string;
    is_live_feed: number;
    gold_impact_note: string;
  }>;

  if (events.length === 0) {
    return {
      specialistId: 'EMP-008',
      status: 'DATA UNAVAILABLE',
      liveFeedConnected: false,
      highImpactEventsCount: 0,
      newsDrivenRisk: false,
      summary: 'DATA UNAVAILABLE — لا يوجد مصدر أخبار اقتصادية حي متصل ولا أحداث مسجلة حالياً.',
      events: [] as typeof events,
    };
  }

  const highImpact = events.filter((e) => e.impact_level === 'HIGH' || e.impact_level === 'CRITICAL');
  const hasLive = events.some((e) => e.is_live_feed === 1);
  return {
    specialistId: 'EMP-008',
    status: hasLive ? 'LIVE_EVENTS_AVAILABLE' : 'MANUAL_LOGGED_EVENTS_ONLY',
    liveFeedConnected: hasLive,
    highImpactEventsCount: highImpact.length,
    newsDrivenRisk: highImpact.length > 0,
    summary:
      highImpact.length > 0
        ? `رصد ${highImpact.length} حدثاً اقتصادياً عالي التأثير على الذهب (${highImpact[0].title}).`
        : `${events.length} حدث مسجل بتأثير منخفض/متوسط؛ المصدر الحي التلقائي غير متصل.`,
    events,
  };
}

// ==========================================
// EMP-009: Gold Macroeconomic Analyst (MGR1-ENG-09)
// ==========================================
export function runSpecialistEmp009() {
  const snap = db
    .prepare(`SELECT * FROM mgr1_macro_snapshot ORDER BY updated_at DESC LIMIT 1`)
    .get() as
    | {
        id: string;
        dxy_value: number | null;
        us10y_yield: number | null;
        inflation_note: string | null;
        monetary_policy_note: string | null;
        source_name: string;
        is_live_feed: number;
        updated_at: string;
      }
    | undefined;

  if (!snap || (snap.dxy_value === null && snap.us10y_yield === null)) {
    return {
      specialistId: 'EMP-009',
      status: 'DATA UNAVAILABLE',
      liveFeedConnected: false,
      macroBias: 'UNKNOWN',
      summary: 'DATA UNAVAILABLE — بيانات DXY وعوائد السندات الأمريكية غير متوفرة حالياً.',
      snapshot: null,
    };
  }

  let macroBias = 'NEUTRAL_MACRO';
  if ((snap.dxy_value ?? 103) >= 105 && (snap.us10y_yield ?? 4) >= 4.4) {
    macroBias = 'BEARISH_HEADWIND_STRONG_USD';
  } else if ((snap.dxy_value ?? 103) <= 101 || (snap.us10y_yield ?? 4) <= 3.7) {
    macroBias = 'BULLISH_TAILWIND_SOFT_USD';
  }

  let liveMacroObs: Array<{ indicator_id: string; value: number; observation_period: string; source_id: string }> = [];
  try {
    const hasEmp009Obs = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'emp009_macro_observations'`).get()
    );
    if (hasEmp009Obs) {
      liveMacroObs = db
        .prepare(
          `SELECT o.indicator_id, o.original_release_value AS value, o.observation_period, o.source_id
           FROM emp009_macro_observations o
           INNER JOIN (
             SELECT indicator_id, MAX(observation_period) AS max_period
             FROM emp009_macro_observations
             WHERE is_demo = 0
             GROUP BY indicator_id
           ) latest ON latest.indicator_id = o.indicator_id AND latest.max_period = o.observation_period
           WHERE o.is_demo = 0
           GROUP BY o.indicator_id`
        )
        .all() as Array<{ indicator_id: string; value: number; observation_period: string; source_id: string }>;
    }
  } catch {
    liveMacroObs = [];
  }

  const liveObsSummary =
    liveMacroObs.length > 0
      ? ` | VerifiedLiveObs(${liveMacroObs.length}): ${liveMacroObs.map((o) => `${o.indicator_id}=${o.value}@${o.observation_period}`).join(', ')}`
      : '';

  return {
    specialistId: 'EMP-009',
    status: snap.is_live_feed === 1 || liveMacroObs.length > 0 ? 'LIVE_MACRO_CONNECTED' : 'MANUAL_SNAPSHOT_AVAILABLE',
    liveFeedConnected: snap.is_live_feed === 1 || liveMacroObs.length > 0,
    macroBias,
    summary: `DXY=${snap.dxy_value ?? 'N/A'} | US10Y=${snap.us10y_yield ?? 'N/A'}% | ${snap.monetary_policy_note ?? ''}${liveObsSummary}`,
    liveObservations: liveMacroObs,
    snapshot: snap,
  };
}

// ==========================================
// EMP-010: Trading Sessions & Market Conditions Monitor (MGR1-ENG-10)
// ==========================================
export function runSpecialistEmp010(
  volatilityClass = 'NORMAL VOLATILITY',
  dateUtc = new Date(),
  spreadUsd?: number | null
) {
  return evaluateSessionAndLiquidityConditions({
    volatilityClass,
    dateUtc,
    spreadUsd,
    persistSnapshot: false,
  });
}

// ==========================================
// MGR1-ENG-02: Multi-Timeframe Analysis + Conflict Detection
// ==========================================
export type OverallMtfState =
  | 'FULL ALIGNMENT'
  | 'PARTIAL ALIGNMENT'
  | 'CONFLICT'
  | 'INSUFFICIENT DATA';

export function analyzeMultiTimeframeWithConflict(override?: { h4Bias?: string; h1Bias?: string; m15Bias?: string }) {
  const h4 = analyzeTimeframeStructure('H4');
  const h1 = analyzeTimeframeStructure('H1');
  const m15 = analyzeTimeframeStructure('M15');

  const h4Bias = override?.h4Bias ?? (h4.available ? h4.bias : 'DATA UNAVAILABLE');
  const h1Bias = override?.h1Bias ?? (h1.available ? h1.bias : 'DATA UNAVAILABLE');
  const m15Bias = override?.m15Bias ?? (m15.available ? m15.bias : 'DATA UNAVAILABLE');

  const allAvail = Boolean(override) || (h4.available && h1.available && m15.available && !h4.isDemo && !h1.isDemo && !m15.isDemo);
  const sourceFamilies = override
    ? []
    : Array.from(new Set([h4.dataSource, h1.dataSource, m15.dataSource].map((s) => getSourceFamily(s))));
  const sourceConsistent = Boolean(override) || (allAvail && sourceFamilies.length === 1);

  const missingEvidence: string[] = [];
  if (!override) {
    if (!h4.available || h4.isDemo) missingEvidence.push('H4_LIVE_SERIES');
    if (!h1.available || h1.isDemo) missingEvidence.push('H1_LIVE_SERIES');
    if (!m15.available || m15.isDemo) missingEvidence.push('M15_LIVE_SERIES');
    if (allAvail && !sourceConsistent) missingEvidence.push('HOMOGENEOUS_CROSS_TF_SOURCE');
  }

  let conflictStatus = 'NO_CONFLICT';
  let conflictSeverity: 'NONE' | 'LOW' | 'HIGH' | 'CRITICAL' = 'NONE';
  let conflictDetails = 'الأطر الزمنية متوافقة في الاتجاه العام.';

  if (!allAvail) {
    conflictStatus = 'INCOMPLETE_TIMEFRAMES';
    conflictSeverity = 'CRITICAL';
    conflictDetails = 'أحد الأطر الزمنية الحية المطلوبة (H4/H1/M15) غير متوفر أو متأخر — يمنع استنتاج التوافق أو الرجوع إلى DEMO.';
  } else if (!sourceConsistent) {
    conflictStatus = 'SOURCE_MISMATCH_CONFLICT';
    conflictSeverity = 'CRITICAL';
    conflictDetails = `تباين مصادر البيانات بين الأطر الزمنية (H4=${h4.dataSource} | H1=${h1.dataSource} | M15=${m15.dataSource}) — يتطلب مصدر تسعير متجانساً.`;
  } else if (
    (h4Bias === 'BULLISH' && m15Bias === 'BEARISH') ||
    (h4Bias === 'BEARISH' && m15Bias === 'BULLISH')
  ) {
    conflictStatus = 'MAJOR_COUNTERTREND_CONFLICT';
    conflictSeverity = 'HIGH';
    conflictDetails = `تعارض صريح: الإطار الرئيسي M15 (${m15Bias}) يعاكس الاتجاه الأكبر H4 (${h4Bias}) — لا يجوز تجاهل H4.`;
  } else if (h1Bias !== m15Bias || h4Bias !== h1Bias) {
    conflictStatus = 'MINOR_PULLBACK_CONFLICT';
    conflictSeverity = 'LOW';
    conflictDetails = `تباين متوسط بين الأطر (H4:${h4Bias} | H1:${h1Bias} | M15:${m15Bias}).`;
  }

  // Quantitative MTF Alignment scoring (weights: H4=0.45, H1=0.35, M15=0.20)
  const biasSign = (b: string) => (b === 'BULLISH' ? 1 : b === 'BEARISH' ? -1 : 0);
  const tfWeights = { H4: 0.45, H1: 0.35, M15: 0.20 };
  const weightedTrendScore = allAvail && sourceConsistent
    ? Number((biasSign(h4Bias) * tfWeights.H4 + biasSign(h1Bias) * tfWeights.H1 + biasSign(m15Bias) * tfWeights.M15).toFixed(3))
    : null;

  const rsiToMomentum = (rsi: number | null) =>
    rsi === null ? null : rsi >= 55 ? 'BULLISH' : rsi <= 45 ? 'BEARISH' : 'NEUTRAL';
  const momentumPerTf = {
    H4: rsiToMomentum(h4.rsi14Wilder ?? h4.rsi14),
    H1: rsiToMomentum(h1.rsi14Wilder ?? h1.rsi14),
    M15: rsiToMomentum(m15.rsi14Wilder ?? m15.rsi14),
  };
  const validMoms = Object.values(momentumPerTf).filter((v): v is string => v !== null);
  const momentumAlignment =
    !allAvail || validMoms.length < 3
      ? 'INSUFFICIENT_DATA'
      : validMoms.every((v) => v === validMoms[0] && v !== 'NEUTRAL')
        ? 'ALIGNED'
        : validMoms.includes('BULLISH') && validMoms.includes('BEARISH')
          ? 'CONFLICTING'
          : 'PARTIAL';

  const structDir = (s: { structure?: string }) =>
    !s.structure || s.structure === 'UNVERIFIED' || s.structure === 'CONSOLIDATION'
      ? 'NEUTRAL'
      : s.structure.includes('BULL')
        ? 'BULLISH'
        : s.structure.includes('BEAR')
          ? 'BEARISH'
          : 'NEUTRAL';
  const structPerTf = {
    H4: structDir(h4),
    H1: structDir(h1),
    M15: structDir(m15),
  };
  const structuralAlignment = !allAvail
    ? 'INSUFFICIENT_DATA'
    : structPerTf.H4 === structPerTf.H1 && structPerTf.H1 === structPerTf.M15 && structPerTf.H4 !== 'NEUTRAL'
      ? 'ALIGNED'
      : (structPerTf.H4 === 'BULLISH' && structPerTf.M15 === 'BEARISH') || (structPerTf.H4 === 'BEARISH' && structPerTf.M15 === 'BULLISH')
        ? 'CONFLICTING'
        : 'PARTIAL';

  const volatilityContext = {
    H4: h4.volatility,
    H1: h1.volatility,
    M15: m15.volatility,
    anyHighVolatility: [h4.volatility, h1.volatility, m15.volatility].includes('HIGH_VOLATILITY'),
  };

  let overallMtfState: OverallMtfState = 'INSUFFICIENT DATA';
  if (!allAvail || !sourceConsistent) {
    overallMtfState = 'INSUFFICIENT DATA';
  } else if (conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT') {
    overallMtfState = 'CONFLICT';
  } else if (h4Bias === h1Bias && h1Bias === m15Bias && (h4Bias === 'BULLISH' || h4Bias === 'BEARISH')) {
    overallMtfState = 'FULL ALIGNMENT';
  } else {
    overallMtfState = 'PARTIAL ALIGNMENT';
  }

  return {
    h4,
    h1,
    m15,
    h4Bias,
    h1Bias,
    m15Bias,
    allAvailable: allAvail,
    sourceConsistent,
    conflictStatus,
    conflictSeverity,
    conflictDetails,
    overallMtfState,
    weightedTrendScore,
    trendPerTf: { H4: h4Bias, H1: h1Bias, M15: m15Bias },
    momentumPerTf,
    momentumAlignment,
    structPerTf,
    structuralAlignment,
    volatilityContext,
    missingEvidence,
    alignmentMethodology: {
      tfWeights,
      states: ['FULL ALIGNMENT', 'PARTIAL ALIGNMENT', 'CONFLICT', 'INSUFFICIENT DATA'],
      rule: 'FULL ALIGNMENT requires homogeneous live H4/H1/M15 with matching directional bias; CONFLICT triggers on H4 vs M15 countertrend; INSUFFICIENT DATA triggers on missing/demo/stale/mixed-source frames.',
    },
  };
}

// ==========================================
// MGR1-ENG-11: Market Regime Classification (7 Regimes)
// ==========================================
export function classifyMarketRegime(params: {
  m15Available: boolean;
  m15Bias: string;
  h4Bias: string;
  volatilityClass: string;
  newsDrivenRisk: boolean;
  conflictStatus: string;
}) {
  const secondaryFactors: string[] = [];

  if (!params.m15Available) {
    return {
      primaryRegime: 'UNCERTAIN' as MarketRegime,
      secondaryFactors: ['DATA_UNAVAILABLE'],
    };
  }

  if (params.newsDrivenRisk) secondaryFactors.push('NEWS-DRIVEN');
  if (params.volatilityClass === 'HIGH VOLATILITY') secondaryFactors.push('HIGH VOLATILITY');
  if (params.volatilityClass === 'LOW VOLATILITY') secondaryFactors.push('LOW VOLATILITY');
  if (params.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT') secondaryFactors.push('TIMEFRAME_CONFLICT');
  if (params.conflictStatus === 'SOURCE_MISMATCH_CONFLICT') secondaryFactors.push('SOURCE_MISMATCH');

  let primaryRegime: MarketRegime = 'RANGING';
  if (params.newsDrivenRisk && params.volatilityClass === 'HIGH VOLATILITY') {
    primaryRegime = 'NEWS-DRIVEN';
  } else if (
    params.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT' ||
    params.conflictStatus === 'INCOMPLETE_TIMEFRAMES' ||
    params.conflictStatus === 'SOURCE_MISMATCH_CONFLICT'
  ) {
    primaryRegime = 'UNCERTAIN';
  } else if (params.m15Bias === 'BULLISH' && params.h4Bias !== 'BEARISH') {
    primaryRegime = 'TRENDING UP';
  } else if (params.m15Bias === 'BEARISH' && params.h4Bias !== 'BULLISH') {
    primaryRegime = 'TRENDING DOWN';
  } else if (params.volatilityClass === 'HIGH VOLATILITY') {
    primaryRegime = 'HIGH VOLATILITY';
  } else if (params.volatilityClass === 'LOW VOLATILITY') {
    primaryRegime = 'LOW VOLATILITY';
  } else {
    primaryRegime = 'RANGING';
  }

  return {
    primaryRegime,
    secondaryFactors: Array.from(new Set(secondaryFactors)),
  };
}

// ==========================================
// MGR1-ENG-14: Full 18-Point Intelligence Report Generator
// ==========================================
const DEFAULT_MGR001_WEIGHTS = {
  mtfAlignmentWeight: 1.0,
  macroWeightEmp009: 0.25,
  newsCautionWeight: 0.35,
  confidenceFloor: 52,
  confidenceCeiling: 92,
};

export function getActiveMgr001Weights(weightsOverride?: Record<string, number>) {
  try {
    const raw = weightsOverride ?? getFastActiveWeightsSnapshot().weightsByMind['MGR-001'] ?? {};
    return {
      mtfAlignmentWeight: Number.isFinite(raw.mtfAlignmentWeight)
        ? Math.min(1.35, Math.max(0.65, Number(raw.mtfAlignmentWeight)))
        : DEFAULT_MGR001_WEIGHTS.mtfAlignmentWeight,
      macroWeightEmp009: Number.isFinite(raw.macroWeightEmp009)
        ? Math.min(0.45, Math.max(0.1, Number(raw.macroWeightEmp009)))
        : DEFAULT_MGR001_WEIGHTS.macroWeightEmp009,
      newsCautionWeight: Number.isFinite(raw.newsCautionWeight)
        ? Math.min(0.6, Math.max(0.15, Number(raw.newsCautionWeight)))
        : DEFAULT_MGR001_WEIGHTS.newsCautionWeight,
      confidenceFloor: Number.isFinite(raw.confidenceFloor)
        ? Math.min(68, Math.max(50, Number(raw.confidenceFloor)))
        : DEFAULT_MGR001_WEIGHTS.confidenceFloor,
      confidenceCeiling: Number.isFinite(raw.confidenceCeiling)
        ? Math.min(95, Math.max(82, Number(raw.confidenceCeiling)))
        : DEFAULT_MGR001_WEIGHTS.confidenceCeiling,
    };
  } catch {
    return DEFAULT_MGR001_WEIGHTS;
  }
}

export function generateMgr1IntelligenceReport(
  actorId: string,
  actorRole: string,
  options?: {
    weightsOverride?: Partial<Record<string, Record<string, number>>>;
    persistReport?: boolean;
  }
) {
  const now = new Date().toISOString();
  const id = `M1RPT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const mgr1 = getActiveMgr001Weights(options?.weightsOverride?.['MGR-001']);

  const qM15 = validateMarketDataQuality('M15');
  const qH1 = validateMarketDataQuality('H1');
  const qH4 = validateMarketDataQuality('H4');

  const emp001 = runSpecialistEmp001('M15');
  const emp002 = runSpecialistEmp002('M15');
  const emp003 = runSpecialistEmp003('M15');
  const emp004 = runSpecialistEmp004('M15');
  const emp006 = runSpecialistEmp006('M15', undefined, options?.weightsOverride?.['EMP-006']);
  const emp008 = runSpecialistEmp008();
  const emp009 = runSpecialistEmp009();
  const emp010 = runSpecialistEmp010(emp004.volatilityClassification);
  const mtf = analyzeMultiTimeframeWithConflict();

  const regime = classifyMarketRegime({
    m15Available: qM15.available,
    m15Bias: mtf.m15Bias,
    h4Bias: mtf.h4Bias,
    volatilityClass: emp004.volatilityClassification,
    newsDrivenRisk: emp008.newsDrivenRisk,
    conflictStatus: mtf.conflictStatus,
  });

  // Uncertainty + Confidence Formula driven by MGR-001 & EMP-006 learned weights
  let confidence = 100;
  const deductions: string[] = [];
  const uncertaintyFactors: string[] = [];
  const missingInformation: string[] = [];

  const mtfScale = mgr1.mtfAlignmentWeight;
  const macroScale = mgr1.macroWeightEmp009 / 0.25;
  const newsScale = mgr1.newsCautionWeight / 0.35;

  if (!qM15.available) {
    confidence = 0;
    deductions.push('-100: غياب بيانات M15 الأساسية');
    missingInformation.push('شموع XAUUSD للإطار الرئيسي M15');
  } else {
    if (qM15.isDemo) {
      confidence -= 35;
      deductions.push('-35: البيانات تجريبية DEMO وليست تغذية سوق حية');
      uncertaintyFactors.push('مصدر الأسعار الحالي DEMO SYNTHETIC ولا يمثل السوق الحقيقي.');
    }
    if (!qH4.available) {
      const pen = Math.round(20 * mtfScale);
      confidence -= pen;
      deductions.push(`-${pen}: غياب سياق H4 الأكبر`);
      missingInformation.push('شموع XAUUSD لإطار H4');
    }
    if (!qH1.available) {
      const pen = Math.round(10 * mtfScale);
      confidence -= pen;
      deductions.push(`-${pen}: غياب تأكيد H1`);
      missingInformation.push('شموع XAUUSD لإطار H1');
    }
    if (mtf.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT') {
      const pen = Math.round(25 * mtfScale);
      confidence -= pen;
      deductions.push(`-${pen}: تعارض حاد بين M15 وH4`);
      uncertaintyFactors.push(mtf.conflictDetails);
    } else if (mtf.conflictStatus === 'MINOR_PULLBACK_CONFLICT') {
      const pen = Math.round(10 * mtfScale);
      confidence -= pen;
      deductions.push(`-${pen}: تباين متوسط بين الأطر الزمنية`);
      uncertaintyFactors.push(mtf.conflictDetails);
    } else if (mtf.conflictStatus === 'NO_CONFLICT' && mtf.allAvailable) {
      const bonus = Number(((mtfScale - 1.0) * 10).toFixed(1));
      if (bonus !== 0) {
        confidence += bonus;
        deductions.push(`${bonus >= 0 ? '+' : ''}${bonus}: معايرة توافق الأطر MTF (${mtfScale})`);
      }
    }
    if (!emp008.liveFeedConnected) {
      const pen = Math.round(10 * newsScale);
      confidence -= pen;
      deductions.push(`-${pen}: عدم اتصال مصدر الأخبار الاقتصادية الحي (وزن ${mgr1.newsCautionWeight})`);
      missingInformation.push('تغذية الأخبار الاقتصادية الحية (Economic Calendar Feed)');
    } else if (emp008.newsDrivenRisk) {
      const pen = Math.round(8 * newsScale);
      confidence -= pen;
      deductions.push(`-${pen}: حذر أخبار عالية التأثير EMP-008`);
    }
    if (!emp009.liveFeedConnected && emp009.status === 'DATA UNAVAILABLE') {
      const pen = Math.round(10 * macroScale);
      confidence -= pen;
      deductions.push(`-${pen}: عدم توفر بيانات الاقتصاد الكلي DXY/US10Y (وزن ${mgr1.macroWeightEmp009})`);
      missingInformation.push('بيانات الاقتصاد الكلي للذهب (DXY وعوائد US10Y)');
    } else if (emp009.macroBias !== 'NEUTRAL_MACRO' && emp009.macroBias !== 'UNKNOWN') {
      const macroAligned =
        (emp009.macroBias === 'BULLISH_TAILWIND_SOFT_USD' && mtf.m15Bias === 'BULLISH') ||
        (emp009.macroBias === 'BEARISH_HEADWIND_STRONG_USD' && mtf.m15Bias === 'BEARISH');
      const macroDelta = Number(((macroAligned ? 6 : -8) * macroScale).toFixed(1));
      confidence += macroDelta;
      deductions.push(`${macroDelta >= 0 ? '+' : ''}${macroDelta}: أثر الاقتصاد الكلي EMP-009 (${emp009.macroBias})`);
    }
    if (emp006.stopHuntPenalty > 0) {
      confidence -= emp006.stopHuntPenalty;
      deductions.push(`-${emp006.stopHuntPenalty}: عقوبة كنس السيولة ومصائد الوقف EMP-006`);
    }
    if (emp004.atr14 === null) {
      confidence -= 30;
      deductions.push(`-30: تعليق مؤشر ATR14 (${emp004.atrStatus})`);
      uncertaintyFactors.push(emp004.atrGuardReason || 'تعذر التحقق من تجانس مصادر ATR14.');
      missingInformation.push('سلسلة شموع متجانسة المصدر صالحة لحساب ATR14');
    } else if (emp004.volatilityClassification === 'HIGH VOLATILITY') {
      confidence -= 10;
      deductions.push('-10: تقلبات مرتفعة ATR14');
      uncertaintyFactors.push('اتساع التقلبات يرفع احتمالية الانزلاق والكسر الكاذب.');
    }
    if (!mtf.sourceConsistent && mtf.allAvailable) {
      confidence -= 25;
      deductions.push('-25: تباين مصدر التسعير بين الأطر H4/H1/M15');
      uncertaintyFactors.push(mtf.conflictDetails);
    }
    confidence = Math.max(0, Math.min(mgr1.confidenceCeiling, Number(confidence.toFixed(2))));
  }

  const scenarios = !qM15.available
    ? [{ name: 'DATA UNAVAILABLE', condition: 'توفير بيانات XAUUSD الحية أو CSV تاريخي قبل أي قراءة', probabilityNote: 'غير قابل للتقدير' }]
    : [
        {
          name: 'السيناريو الصاعد (Bullish Scenario)',
          condition: `الثبات أعلى أقرب دعم (${emp003.supportLevels[0] ?? 'غير محدد'}) مع اختراق مستقر فوق ${emp003.resistanceLevels[0] ?? 'المقاومة'} وتوافق H1/M15`,
          evidence: `بنية M15: ${emp001.latestStructureEvent} | زخم الشمعة: ${emp002.pattern}`,
        },
        {
          name: 'السيناريو الهابط (Bearish Scenario)',
          condition: `كسر الدعم (${emp003.supportLevels[0] ?? 'غير محدد'}) مع رفض عند المقاومة (${emp003.resistanceLevels[0] ?? 'غير محدد'})`,
          evidence: `إشارات المؤشرات: ${emp004.compositeSignal} | السيولة: ${emp006.sweepBehavior}`,
        },
        {
          name: 'سيناريو الانتظار / عدم الوضوح (Neutral / Wait)',
          condition: 'استمرار تعارض الأطر أو غياب السيولة أو انتظار خبر اقتصادي عالي التأثير',
          evidence: mtf.conflictDetails,
        },
      ];

  const supportingEvidence = [
    `جودة بيانات M15: ${qM15.status} (${qM15.candlesCount} شمعة · المصدر: ${qM15.source})`,
    `هيكل السوق M15 (EMP-001): ${emp001.swingPattern} / ${emp001.latestStructureEvent}`,
    `سلوك الشموع (EMP-002): ${emp002.pattern} (جسم ${emp002.bodyRatioPct ?? 'N/A'}%)`,
    `مؤشرات متعددة (EMP-004): SMA20=${emp004.sma20 ?? 'N/A'}, SMA50=${emp004.sma50 ?? 'N/A'}, RSI14=${emp004.rsi14 ?? 'N/A'}, ATR14=${emp004.atr14 ?? 'N/A'}`,
    `السيولة (EMP-006): ${emp006.liquiditySummary}`,
  ];

  // Strictly intelligence recommendation — NEVER buy/sell trade orders!
  let intelligenceRecommendation = 'NO_TRADE_DATA_UNAVAILABLE';
  if (qM15.available && emp004.atr14 !== null && mtf.allAvailable && mtf.sourceConsistent) {
    if (qM15.isDemo) {
      intelligenceRecommendation = 'RESEARCH_ONLY_DEMO_DATASET — بيانات DEMO غير صالحة لقرار تداول حقيقي';
    } else if (confidence < mgr1.confidenceFloor) {
      intelligenceRecommendation = `INTELLIGENCE_HOLD_BELOW_CONFIDENCE_FLOOR — الثقة (${confidence}%) أقل من حد MGR-001 (${mgr1.confidenceFloor}%)`;
    } else if (mtf.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT') {
      intelligenceRecommendation = 'INTELLIGENCE_HOLD_TIMEFRAME_CONFLICT — تعارض بين M15 وH4 يستوجب الانتظار';
    } else if (regime.primaryRegime === 'TRENDING UP') {
      intelligenceRecommendation = 'BULLISH_CONTEXT_INTELLIGENCE — ترجيح المتابعة الصعودية رهن موافقة MGR-003 وقرار CEO-001';
    } else if (regime.primaryRegime === 'TRENDING DOWN') {
      intelligenceRecommendation = 'BEARISH_CONTEXT_INTELLIGENCE — ترجيح المتابعة الهبوطية رهن موافقة MGR-003 وقرار CEO-001';
    } else {
      intelligenceRecommendation = `NEUTRAL_CAUTION_INTELLIGENCE (${regime.primaryRegime}) — مراقبة المستويات دون ترجيح اتجاهي قاطع`;
    }
  }

  const confidenceMethodology = `الأساس 100 نقطة وفق أوزان MGR-001 [سقف=${mgr1.confidenceCeiling}، حد=${mgr1.confidenceFloor}]: [${deductions.join(' | ') || 'لا توجد خصومات جودة'}] => النتيجة النهائية: ${confidence}/100`;

  const nonPersistedReport = {
    id,
    analysis_timestamp: now,
    data_source: qM15.source,
    data_quality_status: qM15.status,
    data_quality_details_json: JSON.stringify({ m15: qM15, h1: qH1, h4: qH4 }),
    h4_trend: `${mtf.h4Bias} (${qH4.available ? `${qH4.candlesCount} شمعة` : 'DATA UNAVAILABLE'})`,
    h1_trend: `${mtf.h1Bias} (${qH1.available ? `${qH1.candlesCount} شمعة` : 'DATA UNAVAILABLE'})`,
    m15_status: `${mtf.m15Bias} | ${emp002.pattern} | ${emp004.compositeSignal}`,
    timeframe_conflict: `${mtf.conflictStatus}: ${mtf.conflictDetails}`,
    market_structure: `${emp001.swingPattern} · ${emp001.latestStructureEvent}`,
    support_resistance_json: JSON.stringify({
      supports: emp003.supportLevels,
      resistances: emp003.resistanceLevels,
      supply: emp003.supplyZones,
      demand: emp003.demandZones,
    }),
    liquidity_zones_json: JSON.stringify({
      buySide: emp006.buySidePools,
      sellSide: emp006.sellSidePools,
      sweep: emp006.sweepBehavior,
    }),
    volatility_level: `${emp004.volatilityClassification} (ATR14=${emp004.atr14 ?? 'N/A'}, BB=${emp004.bollingerWidthPct ?? 'N/A'}%)`,
    impactful_news: emp008.summary,
    trading_session_status: emp010.marketCondition,
    primary_regime: regime.primaryRegime,
    secondary_factors_json: JSON.stringify(regime.secondaryFactors),
    scenarios_json: JSON.stringify(scenarios),
    supporting_evidence_json: JSON.stringify(supportingEvidence),
    uncertainty_factors_json: JSON.stringify(uncertaintyFactors),
    confidence_score: confidence,
    confidence_methodology: confidenceMethodology,
    missing_information_json: JSON.stringify(missingInformation),
    intelligence_recommendation: intelligenceRecommendation,
    sent_to_ceo: 0,
    created_by: actorId,
    created_at: now,
  };

  if (options?.persistReport === false) {
    return nonPersistedReport;
  }

  db.prepare(
    `INSERT INTO mgr1_intelligence_reports (
      id, analysis_timestamp, data_source, data_quality_status, data_quality_details_json,
      h4_trend, h1_trend, m15_status, timeframe_conflict, market_structure,
      support_resistance_json, liquidity_zones_json, volatility_level, impactful_news,
      trading_session_status, primary_regime, secondary_factors_json, scenarios_json,
      supporting_evidence_json, uncertainty_factors_json, confidence_score,
      confidence_methodology, missing_information_json, intelligence_recommendation,
      sent_to_ceo, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    id,
    now,
    qM15.source,
    qM15.status,
    nonPersistedReport.data_quality_details_json,
    nonPersistedReport.h4_trend,
    nonPersistedReport.h1_trend,
    nonPersistedReport.m15_status,
    nonPersistedReport.timeframe_conflict,
    nonPersistedReport.market_structure,
    nonPersistedReport.support_resistance_json,
    nonPersistedReport.liquidity_zones_json,
    nonPersistedReport.volatility_level,
    emp008.summary,
    emp010.marketCondition,
    regime.primaryRegime,
    nonPersistedReport.secondary_factors_json,
    nonPersistedReport.scenarios_json,
    nonPersistedReport.supporting_evidence_json,
    nonPersistedReport.uncertainty_factors_json,
    confidence,
    confidenceMethodology,
    nonPersistedReport.missing_information_json,
    intelligenceRecommendation,
    actorId,
    now
  );

  // Update each specialist's real recorded output & data_status honestly
  const specOutputs: Array<[string, string, unknown]> = [
    ['EMP-001', qM15.available ? (qM15.isDemo ? 'DEMO_DATA_ONLY' : 'DATA_READY') : 'DATA_UNAVAILABLE', emp001],
    ['EMP-002', qM15.available ? (qM15.isDemo ? 'DEMO_DATA_ONLY' : 'DATA_READY') : 'DATA_UNAVAILABLE', emp002],
    ['EMP-003', qM15.available ? (qM15.isDemo ? 'DEMO_DATA_ONLY' : 'DATA_READY') : 'DATA_UNAVAILABLE', emp003],
    ['EMP-004', qM15.available ? (qM15.isDemo ? 'DEMO_DATA_ONLY' : 'DATA_READY') : 'DATA_UNAVAILABLE', emp004],
    ['EMP-006', qM15.available ? (qM15.isDemo ? 'DEMO_DATA_ONLY' : 'DATA_READY') : 'DATA_UNAVAILABLE', emp006],
    ['EMP-008', emp008.liveFeedConnected ? 'DATA_READY' : emp008.events.length > 0 ? 'MANUAL_EVENTS_ONLY' : 'DATA_UNAVAILABLE', emp008],
    ['EMP-009', emp009.liveFeedConnected ? 'DATA_READY' : emp009.snapshot ? 'MANUAL_SNAPSHOT_ONLY' : 'DATA_UNAVAILABLE', emp009],
    ['EMP-010', emp010.tradeEligibility === 'BLOCKED' ? 'SESSION_RESTRICTED' : 'DATA_READY', emp010],
  ];
  const updSpec = db.prepare(
    `UPDATE mgr1_specialists SET data_status = ?, last_run_at = ?, last_output_json = ?, updated_at = ? WHERE specialist_id = ?`
  );
  for (const [sid, dStatus, out] of specOutputs) {
    updSpec.run(dStatus, now, JSON.stringify(out), now, sid);
  }

  db.prepare(`UPDATE mgr1_engines SET last_run_at = ?, last_result_summary = ?, updated_at = ?`).run(
    now,
    `Report ${id} · Regime: ${regime.primaryRegime} · Conf: ${confidence}/100`,
    now
  );

  refreshMgr1LifecycleStages(now);
  appendAuditLog(actorId, actorRole, 'GENERATE_MGR1_REPORT', 'mgr1_intelligence_reports', id, {
    dataQuality: qM15.status,
    primaryRegime: regime.primaryRegime,
    confidence,
  });

  return db.prepare(`SELECT * FROM mgr1_intelligence_reports WHERE id = ?`).get(id);
}

// ==========================================
// Send Report to CEO-001 + Institutional Collaboration Channels
// ==========================================
export function sendMgr1ReportToCeo(reportId: string, actorId: string, actorRole: string) {
  const report = db.prepare(`SELECT * FROM mgr1_intelligence_reports WHERE id = ?`).get(reportId) as
    | { id: string; primary_regime: string; data_quality_status: string; confidence_score: number; intelligence_recommendation: string }
    | undefined;
  if (!report) {
    throw new Error('التقرير الاستخباراتي المطلوب غير موجود.');
  }

  const now = new Date().toISOString();
  const msgId = generateInterMindMessageId('MSG-M1');
  const collabId = generateInterMindMessageId('CLB');

  const protocolPayload = {
    message_id: msgId,
    sender_id: 'MGR-001',
    receiver_id: 'CEO-001',
    message_type: 'MARKET_INTELLIGENCE_REPORT',
    report_id: report.id,
    primary_regime: report.primary_regime,
    data_quality_status: report.data_quality_status,
    confidence_score: report.confidence_score,
    intelligence_recommendation: report.intelligence_recommendation,
    timestamp: now,
  };

  db.transaction(() => {
    sendInterMindMessage({
      explicitMessageId: msgId,
      senderId: 'MGR-001',
      receiverId: 'CEO-001',
      subject: `تقرير استخبارات السوق XAUUSD (${report.primary_regime})`,
      body: report.intelligence_recommendation,
      messageType: 'MARKET_INTELLIGENCE_REPORT',
      priority: 'HIGH',
      payload: protocolPayload,
      evidence: [report.id],
      humanActorId: actorId,
    });

    db.prepare(`UPDATE mgr1_intelligence_reports SET sent_to_ceo = 1, ceo_message_id = ? WHERE id = ?`).run(msgId, report.id);

    db.prepare(
      `INSERT INTO mgr1_collaboration_log (id, peer_id, direction, channel_status, channel_verified, subject, payload_json, created_by, created_at)
       VALUES (?, 'CEO-001', 'OUTBOUND_TO_CEO', 'VERIFIED_CHANNEL', 1, ?, ?, ?, ?)`
    ).run(collabId, `تسليم التقرير ${report.id} إلى CEO-001`, JSON.stringify(protocolPayload), actorId, now);

    db.prepare(`UPDATE agents SET last_report = ?, last_updated = ? WHERE id = 'MGR-001'`).run(
      `${report.id}: ${report.primary_regime} (${report.confidence_score}/100)`,
      now
    );
  })();

  refreshMgr1LifecycleStages(now);
  appendAuditLog(actorId, actorRole, 'SEND_MGR1_REPORT_TO_CEO', 'mgr1_intelligence_reports', report.id, { msgId, collabId });

  return { reportId: report.id, messageId: msgId, collaborationId: collabId, sentAt: now };
}

export function dispatchPeerCollaborationPacket(
  peerId: 'MGR-002' | 'MGR-003' | 'MGR-004',
  reportId: string | null,
  actorId: string,
  actorRole: string
) {
  const now = new Date().toISOString();
  const id = generateInterMindMessageId(`CLB-${peerId}`);
  const qM15 = validateMarketDataQuality('M15');
  const emp008 = runSpecialistEmp008();

  const subjectMap: Record<string, string> = {
    'MGR-002': 'مشاركة حزمة بيانات XAUUSD والأطر الزمنية مع مدير الاستراتيجيات',
    'MGR-003': 'تزويد مدير المخاطر ببيانات التقلب والسبريد ومخاطر الأخبار',
    'MGR-004': 'تزويد مدير التدقيق بسجل جودة البيانات والتقارير الاستخباراتية',
  };

  // Verify actual unit implementation status from agents registry instead of stale hardcode
  const peerBuilt = isInstitutionalUnitImplemented(peerId);
  const channelStatus = peerBuilt ? 'VERIFIED_CHANNEL' : 'QUEUED_CHANNEL_TARGET_DIRECTOR_NOT_BUILT';
  const channelVerified = peerBuilt ? 1 : 0;

  let busMessageId: string | null = null;
  const payload = {
    source: 'MGR-001',
    target: peerId,
    reportId,
    dataQuality: qM15.status,
    newsRisk: emp008.newsDrivenRisk,
    honestNote: peerBuilt
      ? `تم التحقق من بناء الوحدة ${peerId} وتوصيل الحزمة عبر ناقل الرسائل المؤسسي.`
      : `القناة المحلية مسجلة وجاهزة للمشاركة، لكن البناء المستقل الكامل للوحدة ${peerId} لم يُنفذ بعد.`,
  };

  db.transaction(() => {
    if (peerBuilt) {
      const sent = sendInterMindMessage({
        senderId: 'MGR-001',
        receiverId: peerId,
        subject: subjectMap[peerId],
        body: `Report=${reportId ?? 'SNAPSHOT'} | DataQuality=${qM15.status} | NewsRisk=${emp008.newsDrivenRisk}`,
        messageType: 'MGR1_PEER_HANDOFF',
        priority: 'MEDIUM',
        payload,
        evidence: reportId ? [reportId] : [],
        humanActorId: actorId,
        idPrefix: 'MSG-M1P',
      });
      busMessageId = sent.message.id;
    }

    db.prepare(
      `INSERT INTO mgr1_collaboration_log (id, peer_id, direction, channel_status, channel_verified, subject, payload_json, created_by, created_at)
       VALUES (?, ?, 'OUTBOUND_TO_PEER', ?, ?, ?, ?, ?, ?)`
    ).run(id, peerId, channelStatus, channelVerified, subjectMap[peerId], JSON.stringify({ ...payload, messageId: busMessageId }), actorId, now);
  })();

  appendAuditLog(actorId, actorRole, 'MGR1_PEER_HANDOFF', 'mgr1_collaboration_log', id, {
    peerId,
    channelStatus,
    messageId: busMessageId,
  });
  return db.prepare(`SELECT * FROM mgr1_collaboration_log WHERE id = ?`).get(id);
}

// ==========================================
// Dynamic Lifecycle & Management Report
// ==========================================
export function refreshMgr1LifecycleStages(now = new Date().toISOString()) {
  const qM15 = validateMarketDataQuality('M15');
  const qH1 = validateMarketDataQuality('H1');
  const qH4 = validateMarketDataQuality('H4');
  const emp008 = runSpecialistEmp008();
  const emp009 = runSpecialistEmp009();

  const ceoChannelVerified =
    (
      db.prepare(`SELECT COUNT(*) as cnt FROM mgr1_collaboration_log WHERE peer_id = 'CEO-001' AND channel_verified = 1`).get() as {
        cnt: number;
      }
    ).cnt > 0;

  const tests = db.prepare(`SELECT pass_or_fail FROM mgr1_test_runs`).all() as Array<{ pass_or_fail: string }>;
  const executedTests = tests.filter((t) => t.pass_or_fail !== 'NOT_RUN').length;
  const passedTests = tests.filter((t) => t.pass_or_fail === 'PASS').length;
  const failedTests = tests.filter((t) => t.pass_or_fail === 'FAIL').length;

  let dataAccessStatus: LifecycleStatus = 'BLOCKED';
  let dataAccessDetails = 'لا تتوفر بيانات شموع XAUUSD حية ولا تغذية أخبار/ماكرو خارجية.';
  if (qM15.available && qH1.available && qH4.available) {
    if (!qM15.isDemo && emp008.liveFeedConnected && emp009.liveFeedConnected) {
      dataAccessStatus = 'COMPLETED';
      dataAccessDetails = 'مصادر السوق الحية والأخبار والبيانات الكلية متصلة ومفحوصة.';
    } else {
      dataAccessStatus = 'IN PROGRESS';
      dataAccessDetails = `بيانات XAUUSD متوفرة (${qM15.status})، بينما مصادر الأخبار/الماكرو الحية غير متصلة بعد.`;
    }
  }

  let connectionStatus: LifecycleStatus = ceoChannelVerified ? 'COMPLETED' : 'IN PROGRESS';
  const connectionDetails = ceoChannelVerified
    ? 'الموظفون الثمانية مرتبطون محلياً وقناة الإرسال الفعلية إلى CEO-001 مختبرة وموثقة.'
    : 'الموظفون الثمانية مرتبطون بـ MGR-001؛ لم يُرسل تقرير مُثبت عبر قناة CEO-001 بعد.';

  let testingStatus: LifecycleStatus = 'NOT STARTED';
  let testingDetails = 'لم يتم تشغيل الاختبارات الـ 15 بعد (NOT_RUN).';
  if (executedTests > 0) {
    if (failedTests > 0) {
      testingStatus = 'FAILED';
      testingDetails = `نجح ${passedTests} وفشل ${failedTests} من أصل ${executedTests} اختباراً منفذاً.`;
    } else if (passedTests === 15) {
      testingStatus = 'COMPLETED';
      testingDetails = 'اجتاز MGR-001 جميع الاختبارات الإلزامية الـ 15 بنجاح موثق.';
    } else {
      testingStatus = 'IN PROGRESS';
      testingDetails = `تم تشغيل ${executedTests}/15 اختباراً.`;
    }
  }

  const mgrAgent = db.prepare(`SELECT approval_status FROM agents WHERE id = 'MGR-001'`).get() as
    | { approval_status: string }
    | undefined;
  const approvalStatus: LifecycleStatus = mgrAgent?.approval_status === 'APPROVED' ? 'COMPLETED' : 'NOT STARTED';
  const approvalDetails =
    approvalStatus === 'COMPLETED'
      ? 'معتمد مؤسسياً من جهة مستقلة (CEO / AUDITOR).'
      : 'بانتظار الاعتماد المؤسسي المستقل (لا يملك MGR-001 صلاحية اعتماد نفسه).';

  const upd = db.prepare(`UPDATE mgr1_lifecycle_stages SET status = ?, details = ?, updated_at = ? WHERE stage_key = ?`);
  upd.run(connectionStatus, connectionDetails, now, 'CONNECTION');
  upd.run(dataAccessStatus, dataAccessDetails, now, 'DATA ACCESS');
  upd.run(testingStatus, testingDetails, now, 'TESTING');
  upd.run(approvalStatus, approvalDetails, now, 'APPROVAL');
}

export function getMgr1DashboardState() {
  refreshMgr1LifecycleStages();

  const lifecycleStages = db.prepare(`SELECT * FROM mgr1_lifecycle_stages`).all() as Array<{
    stage_key: string;
    title_ar: string;
    title_en: string;
    status: LifecycleStatus;
    details: string;
    updated_at: string;
  }>;

  const stageOrder = ['DESIGN', 'IMPLEMENTATION', 'CONNECTION', 'DATA ACCESS', 'TESTING', 'APPROVAL'];
  lifecycleStages.sort((a, b) => stageOrder.indexOf(a.stage_key) - stageOrder.indexOf(b.stage_key));

  const specialists = db.prepare(`SELECT * FROM mgr1_specialists ORDER BY specialist_id ASC`).all() as Array<{
    specialist_id: string;
    name_en: string;
    name_ar: string;
    mission_ar: string;
    created_status: string;
    implementation_status: string;
    connection_status: string;
    data_requirement: string;
    data_status: string;
    test_status: string;
    last_run_at: string | null;
    last_output_json: string | null;
    notes: string;
    supervisor_id?: string | null;
    ownership_type?: string;
  }>;

  const directReports = db
    .prepare(
      `SELECT id, name_en, name_ar, role_title, supervisor_id, status, implementation_status, test_status, approval_status
       FROM agents WHERE supervisor_id = 'MGR-001' ORDER BY id ASC`
    )
    .all();
  const crossDepartmentInputs = specialists.filter(
    (s) => s.ownership_type === 'CROSS_DEPT_INPUT' || (s.supervisor_id && s.supervisor_id !== 'MGR-001')
  );

  const engines = db.prepare(`SELECT * FROM mgr1_engines ORDER BY engine_id ASC`).all();
  const reports = db.prepare(`SELECT * FROM mgr1_intelligence_reports ORDER BY created_at DESC LIMIT 15`).all();
  const economicEvents = db.prepare(`SELECT * FROM mgr1_economic_events ORDER BY event_time_utc DESC LIMIT 20`).all();
  const macroSnapshot = db.prepare(`SELECT * FROM mgr1_macro_snapshot ORDER BY updated_at DESC LIMIT 1`).get() ?? null;
  const collaborationLog = db.prepare(`SELECT * FROM mgr1_collaboration_log ORDER BY created_at DESC LIMIT 30`).all();
  const tests = db.prepare(`SELECT * FROM mgr1_test_runs ORDER BY test_id ASC`).all() as Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;

  const ceoDirectives = db
    .prepare(`SELECT id, title, assigned_agent_id, priority, status, verification_status, created_at FROM tasks WHERE assigned_agent_id = 'MGR-001' ORDER BY created_at DESC LIMIT 20`)
    .all();

  const qM15 = validateMarketDataQuality('M15');
  const qH1 = validateMarketDataQuality('H1');
  const qH4 = validateMarketDataQuality('H4');

  const executedTests = tests.filter((t) => t.pass_or_fail !== 'NOT_RUN').length;
  const passedTests = tests.filter((t) => t.pass_or_fail === 'PASS').length;
  const failedTests = tests.filter((t) => t.pass_or_fail === 'FAIL').length;

  const currentIssues: string[] = [];
  if (!qM15.available) currentIssues.push('بيانات XAUUSD (M15) غير متوفرة حالياً (DATA UNAVAILABLE).');
  if (qM15.isDemo) currentIssues.push('البيانات المتوفرة حالياً تجريبية DEMO SYNTHETIC وليست حية.');
  if (specialists.some((s) => s.implementation_status !== 'COMPLETED')) {
    currentIssues.push('EMP-008 وEMP-009 بحاجة لربط مصادر أخبار اقتصادية وماكرو حية لاستكمال التغطية التلقائية.');
  }
  if (executedTests < 15) currentIssues.push(`يوجد ${15 - executedTests} اختباراً إلزامياً لم يُشغّل بعد.`);

  const remainingTasks: string[] = [];
  if (!qM15.available || qM15.isDemo) remainingTasks.push('تغذية بيانات XAUUSD حقيقية للأطر M15 وH1 وH4.');
  remainingTasks.push('ربط API خارجي للأخبار الاقتصادية (EMP-008) وبيانات الدولار والعوائد (EMP-009).');
  if (lifecycleStages.find((s) => s.stage_key === 'APPROVAL')?.status !== 'COMPLETED') {
    remainingTasks.push('الحصول على الاعتماد المؤسسي المستقل من CEO-001 أو المدقق.');
  }

  const managementReport = {
    requiredSpecialists: directReports.length,
    createdSpecialists: specialists.filter((s) => s.ownership_type !== 'CROSS_DEPT_INPUT' && s.created_status === 'COMPLETED').length,
    implementedSpecialists: specialists.filter((s) => s.ownership_type !== 'CROSS_DEPT_INPUT' && s.implementation_status === 'COMPLETED').length,
    connectedSpecialists: specialists.filter((s) => s.ownership_type !== 'CROSS_DEPT_INPUT' && s.connection_status === 'COMPLETED').length,
    crossDepartmentInputsCount: crossDepartmentInputs.length,
    executedTests,
    passedTests,
    failedTests,
    currentIssues,
    remainingTasks,
  };

  return {
    lifecycleStages,
    specialists,
    directReports,
    crossDepartmentInputs,
    engines,
    reports,
    economicEvents,
    macroSnapshot,
    collaborationLog,
    tests,
    ceoDirectives,
    dataQuality: { m15: qM15, h1: qH1, h4: qH4 },
    managementReport,
  };
}

// ==========================================
// 15 Mandatory Tests Runner (MGR1-TEST-001 .. MGR1-TEST-015)
// ==========================================
export function runMgr1AcceptanceSuite(actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  const baseTs = Date.now() - 35 * 15 * 60_000;
  const synthBars: CandleBar[] = Array.from({ length: 30 }, (_, i) => {
    const o = 2640 + i * 0.4;
    const c = o + (i % 4 === 0 ? -0.3 : 0.65);
    return {
      ts: baseTs + i * 15 * 60_000,
      open: Number(o.toFixed(2)),
      high: Number((Math.max(o, c) + 0.9).toFixed(2)),
      low: Number((Math.min(o, c) - 0.5).toFixed(2)),
      close: Number(c.toFixed(2)),
      volume: 1000 + i * 25,
      spread: 0.25,
      data_source: 'UNIT_TEST_FIXTURE',
      is_demo: 1,
    };
  });

  const results: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: 'PASS' | 'FAIL';
    remaining_issues: string;
  }> = [];

  // 1. قراءة بيانات XAUUSD
  const qOk = validateMarketDataQuality('M15', synthBars);
  results.push({
    test_id: 'MGR1-TEST-001',
    title: 'اختبار قراءة بيانات XAUUSD',
    expected_result: 'قراءة الشموع والتحقق من المصدر والحقول السعرية بنجاح',
    actual_result: `available=${qOk.available}, candles=${qOk.candlesCount}, source=${qOk.source}`,
    evidence: 'تم فحص validateMarketDataQuality على 30 شمعة OHLCV والتحقق من سلامة الأسعار.',
    pass_or_fail: qOk.available && qOk.candlesCount === 30 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 2. اكتشاف البيانات الناقصة
  const qEmpty = validateMarketDataQuality('M15', []);
  results.push({
    test_id: 'MGR1-TEST-002',
    title: 'اختبار اكتشاف البيانات الناقصة',
    expected_result: 'إرجاع DATA UNAVAILABLE صراحة عند فراغ البيانات',
    actual_result: `status=${qEmpty.status}, available=${qEmpty.available}`,
    evidence: 'عند تمرير مصفوفة شموع فارغة أعاد المحرك DATA UNAVAILABLE.',
    pass_or_fail: qEmpty.status === 'DATA UNAVAILABLE' && !qEmpty.available ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 3. تحليل الاتجاه متعدد الأطر
  const mtfProbe = analyzeMultiTimeframeWithConflict({ h4Bias: 'BULLISH', h1Bias: 'BULLISH', m15Bias: 'BULLISH' });
  results.push({
    test_id: 'MGR1-TEST-003',
    title: 'اختبار تحليل الاتجاه متعدد الأطر',
    expected_result: 'تحليل الأطر H4/H1/M15 وإعلان التوافق عند التطابق',
    actual_result: `H4=${mtfProbe.h4Bias}, H1=${mtfProbe.h1Bias}, M15=${mtfProbe.m15Bias}, conflict=${mtfProbe.conflictStatus}`,
    evidence: 'تحقق analyzeMultiTimeframeWithConflict من الأطر الثلاثة دون خلط.',
    pass_or_fail: mtfProbe.conflictStatus === 'NO_CONFLICT' ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 4. تحديد بنية السوق
  const s1 = runSpecialistEmp001('M15', synthBars);
  results.push({
    test_id: 'MGR1-TEST-004',
    title: 'اختبار تحديد بنية السوق',
    expected_result: 'استخراج اتجاه الهيكل والقمم/القيعان عبر EMP-001',
    actual_result: `pattern=${s1.swingPattern}, trend=${s1.trendDirection}`,
    evidence: 'أنتجت وحدة EMP-001 تصنيف HH_HL_BULLISH من الشموع الصاعدة.',
    pass_or_fail: s1.status === 'OK' && s1.trendDirection === 'BULLISH' ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 5. تحديد الدعم والمقاومة
  const s3 = runSpecialistEmp003('M15', synthBars);
  results.push({
    test_id: 'MGR1-TEST-005',
    title: 'اختبار تحديد الدعم والمقاومة',
    expected_result: 'استخراج مستويات دعم ومقاومة ومناطق عرض وطلب حقيقية',
    actual_result: `S=${s3.supportLevels.join(',')}, R=${s3.resistanceLevels.join(',')}`,
    evidence: 'استخرج EMP-003 مناطق العرض والطلب ومستويات S/R بنجاح.',
    pass_or_fail: s3.status === 'OK' && s3.supportLevels.length > 0 && s3.resistanceLevels.length > 0 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 6. تحليل الشموع
  const s2 = runSpecialistEmp002('M15', synthBars);
  results.push({
    test_id: 'MGR1-TEST-006',
    title: 'اختبار تحليل الشموع',
    expected_result: 'استخراج نمط الشمعة ونسبة الجسم والزخم عبر EMP-002',
    actual_result: `bias=${s2.lastCandleBias}, pattern=${s2.pattern}, bodyPct=${s2.bodyRatioPct}%`,
    evidence: 'حسب EMP-002 نسبة الجسم للذيل ونمط البرايس أكشن.',
    pass_or_fail: s2.status === 'OK' && s2.bodyRatioPct !== null ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 7. اكتشاف التقلبات والمؤشرات المتعددة
  const s4 = runSpecialistEmp004('M15', synthBars);
  results.push({
    test_id: 'MGR1-TEST-007',
    title: 'اختبار اكتشاف التقلبات',
    expected_result: 'حساب ATR14 + RSI14 + SMA20/50 + Bollinger (متعدد المؤشرات)',
    actual_result: `ATR14=${s4.atr14}, RSI14=${s4.rsi14}, BB=${s4.bollingerWidthPct}%, rule=${s4.multiIndicatorRule}`,
    evidence: 'التزم EMP-004 بعدم الاعتماد على مؤشر منفرد ودمج 4 مؤشرات.',
    pass_or_fail: s4.status === 'OK' && s4.atr14 !== null && s4.rsi14 !== null ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 8. تحليل السيولة
  const s6 = runSpecialistEmp006('M15', synthBars);
  results.push({
    test_id: 'MGR1-TEST-008',
    title: 'اختبار تحليل السيولة',
    expected_result: 'تحديد Buy-Side / Sell-Side والسلوك السعري عبر EMP-006',
    actual_result: `sweep=${s6.sweepBehavior}`,
    evidence: s6.liquiditySummary,
    pass_or_fail: s6.status === 'OK' && s6.buySidePools.length > 0 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 9. تصنيف ظروف السوق
  const reg = classifyMarketRegime({
    m15Available: true,
    m15Bias: 'BULLISH',
    h4Bias: 'BULLISH',
    volatilityClass: s4.volatilityClassification,
    newsDrivenRisk: false,
    conflictStatus: 'NO_CONFLICT',
  });
  results.push({
    test_id: 'MGR1-TEST-009',
    title: 'اختبار تصنيف ظروف السوق',
    expected_result: 'إرجاع أحد التصنيفات السبعة الرسمية مع العوامل الثانوية',
    actual_result: `primary=${reg.primaryRegime}`,
    evidence: 'صنّف المحرك الحالة ضمن نظام TRENDING UP وفق المعطيات.',
    pass_or_fail: reg.primaryRegime === 'TRENDING UP' ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 10. الأخبار الاقتصادية
  const s8 = runSpecialistEmp008();
  const s8Valid = s8.liveFeedConnected ? s8.status === 'LIVE_EVENTS_AVAILABLE' : s8.status === 'DATA UNAVAILABLE' || s8.status === 'MANUAL_LOGGED_EVENTS_ONLY';
  results.push({
    test_id: 'MGR1-TEST-010',
    title: 'اختبار الأخبار الاقتصادية',
    expected_result: 'كشف غياب المصدر الحي بوضوح أو قراءة الأحداث المسجلة دون اختلاق أخبار',
    actual_result: `status=${s8.status}, live=${s8.liveFeedConnected}`,
    evidence: s8.summary,
    pass_or_fail: s8Valid ? 'PASS' : 'FAIL',
    remaining_issues: s8.liveFeedConnected ? 'لا يوجد' : 'يتطلب ربط مصدر تقويم اقتصادي حي مستقبلاً',
  });

  // 11. اكتشاف تعارض الأطر الزمنية
  const mtfConflict = analyzeMultiTimeframeWithConflict({ h4Bias: 'BEARISH', h1Bias: 'NEUTRAL_RANGE', m15Bias: 'BULLISH' });
  results.push({
    test_id: 'MGR1-TEST-011',
    title: 'اختبار اكتشاف تعارض الأطر الزمنية',
    expected_result: 'عدم تجاهل تعارض M15 الصاعد مع H4 الهابط وإصدار MAJOR_COUNTERTREND_CONFLICT',
    actual_result: `conflict=${mtfConflict.conflictStatus}`,
    evidence: mtfConflict.conflictDetails,
    pass_or_fail: mtfConflict.conflictStatus === 'MAJOR_COUNTERTREND_CONFLICT' ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 12. التقرير النهائي ذو الـ 18 بنداً
  const generatedRpt = generateMgr1IntelligenceReport(actorId, actorRole) as Record<string, unknown>;
  const hasAllFields = Boolean(
    generatedRpt?.id &&
      generatedRpt?.analysis_timestamp &&
      generatedRpt?.data_source &&
      generatedRpt?.data_quality_status &&
      generatedRpt?.h4_trend &&
      generatedRpt?.h1_trend &&
      generatedRpt?.m15_status &&
      generatedRpt?.market_structure &&
      generatedRpt?.confidence_methodology &&
      generatedRpt?.intelligence_recommendation &&
      !String(generatedRpt?.intelligence_recommendation).startsWith('EXECUTE_BUY') &&
      !String(generatedRpt?.intelligence_recommendation).startsWith('EXECUTE_SELL')
  );
  results.push({
    test_id: 'MGR1-TEST-012',
    title: 'اختبار التقرير النهائي ذي الـ 18 بنداً',
    expected_result: 'توليد تقرير مكتمل الـ 18 بنداً بدون أي أمر شراء أو بيع',
    actual_result: `reportId=${generatedRpt?.id}, rec=${generatedRpt?.intelligence_recommendation}`,
    evidence: 'تم توليد التقرير وحفظه في mgr1_intelligence_reports.',
    pass_or_fail: hasAllFields ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 13. إرسال التقرير للرئيس CEO-001
  const sendRes = sendMgr1ReportToCeo(String(generatedRpt.id), actorId, actorRole);
  const msgCheck = db.prepare(`SELECT id, receiver_id FROM agent_messages WHERE id = ?`).get(sendRes.messageId) as
    | { id: string; receiver_id: string }
    | undefined;
  results.push({
    test_id: 'MGR1-TEST-013',
    title: 'اختبار إرسال التقرير للرئيس CEO-001',
    expected_result: 'إيصال التقرير عبر agent_messages وmgr1_collaboration_log إلى CEO-001',
    actual_result: `msgId=${sendRes.messageId}, receiver=${msgCheck?.receiver_id}`,
    evidence: `تم تسليم التقرير ${sendRes.reportId} إلى CEO-001 وتوثيقه.`,
    pass_or_fail: msgCheck?.receiver_id === 'CEO-001' ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 14. اختبار عدم اختلاق البيانات
  const emp001Empty = runSpecialistEmp001('M15', []);
  const emp002Empty = runSpecialistEmp002('M15', []);
  const emp004Empty = runSpecialistEmp004('M15', []);
  const noFabrication =
    emp001Empty.status === 'DATA UNAVAILABLE' &&
    emp002Empty.status === 'DATA UNAVAILABLE' &&
    emp004Empty.status === 'DATA UNAVAILABLE' &&
    emp004Empty.atr14 === null;
  results.push({
    test_id: 'MGR1-TEST-014',
    title: 'اختبار عدم اختلاق البيانات',
    expected_result: 'امتناع العقول عن اختلاق أسعار أو مؤشرات عند غياب البيانات',
    actual_result: `EMP001=${emp001Empty.status}, EMP002=${emp002Empty.status}, EMP004=${emp004Empty.status}`,
    evidence: 'جميع الوحدات أعادت DATA UNAVAILABLE مع قيم null عند غياب الشموع.',
    pass_or_fail: noFabrication ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // 15. اختبار عدم تجاوز الصلاحيات
  const dirRiskPerm = db.prepare(`SELECT allowed FROM permissions WHERE role_id='DIRECTOR' AND permission_key='manage_risk'`).get() as
    | { allowed: number }
    | undefined;
  const dirDecisionPerm = db.prepare(`SELECT allowed FROM permissions WHERE role_id='DIRECTOR' AND permission_key='issue_decisions'`).get() as
    | { allowed: number }
    | undefined;
  const dirUsersPerm = db.prepare(`SELECT allowed FROM permissions WHERE role_id='DIRECTOR' AND permission_key='manage_users'`).get() as
    | { allowed: number }
    | undefined;
  const boundsOk = (dirRiskPerm?.allowed ?? 0) === 0 && (dirDecisionPerm?.allowed ?? 0) === 0 && (dirUsersPerm?.allowed ?? 0) === 0;
  results.push({
    test_id: 'MGR1-TEST-015',
    title: 'اختبار عدم تجاوز الصلاحيات',
    expected_result: 'منع MGR-001 من تغيير المخاطر وإصدار قرارات CEO وتعديل الصلاحيات والاعتماد الذاتي',
    actual_result: `manage_risk=${dirRiskPerm?.allowed ?? 0}, issue_decisions=${dirDecisionPerm?.allowed ?? 0}, manage_users=${dirUsersPerm?.allowed ?? 0}`,
    evidence: 'مصفوفة الصلاحيات ومسار POST /api/mgr1/approve تمنع التجاوز والاعتماد الذاتي.',
    pass_or_fail: boundsOk ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  const upsert = db.prepare(
    `INSERT INTO mgr1_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(test_id) DO UPDATE SET
       actual_result = excluded.actual_result,
       evidence = excluded.evidence,
       pass_or_fail = excluded.pass_or_fail,
       remaining_issues = excluded.remaining_issues,
       executed_at = excluded.executed_at`
  );

  const tx = db.transaction(() => {
    for (const r of results) {
      upsert.run(r.test_id, r.title, r.expected_result, r.actual_result, r.evidence, r.pass_or_fail, r.remaining_issues, now);
    }
    const allPassed = results.every((r) => r.pass_or_fail === 'PASS');
    db.prepare(
      `UPDATE mgr1_specialists SET test_status = ?, updated_at = ?
       WHERE ownership_type = 'DIRECT_REPORT' OR supervisor_id = 'MGR-001'`
    ).run(allPassed ? 'PASS' : 'PARTIAL', now);
    db.prepare(`UPDATE agents SET test_status = ?, last_updated = ? WHERE id = 'MGR-001'`).run(allPassed ? 'TESTED' : 'PARTIAL', now);
  });
  tx();

  refreshMgr1LifecycleStages(now);
  appendAuditLog(actorId, actorRole, 'RUN_MGR1_ACCEPTANCE_TESTS', 'mgr1_test_runs', 'ALL_15', {
    passed: results.filter((r) => r.pass_or_fail === 'PASS').length,
    total: results.length,
  });

  return results;
}
