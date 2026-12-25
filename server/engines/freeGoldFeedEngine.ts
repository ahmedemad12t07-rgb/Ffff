import { appendAuditLog, db } from '../db.ts';
import { isOfflineBuildMode, setOfflineBuildMode } from '../offlineMode.ts';
import { derivEngine } from './derivEngine.ts';
import { validateExternalFeedUrl } from './marketEngine.ts';

export type SupportedGoldTimeframe = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export interface FreeGoldCandle {
  ts: number;
  timestamp_utc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isClosed: boolean;
}

export type GoldInstrumentType = 'SPOT_XAUUSD' | 'GOLD_FUTURES_PROXY' | 'MIXED_OR_UNKNOWN';

export interface GoldInstrumentMetadata {
  instrumentType: GoldInstrumentType;
  isFuturesProxy: boolean;
  instrumentLabelEn: string;
  instrumentLabelAr: string;
}

export function classifyGoldInstrument(dataSource?: string | null): GoldInstrumentMetadata {
  const src = String(dataSource || '').trim();
  const upper = src.toUpperCase();
  if (upper.includes('GC=F') && !upper.includes('BIQUOTE')) {
    return {
      instrumentType: 'GOLD_FUTURES_PROXY',
      isFuturesProxy: true,
      instrumentLabelEn: 'COMEX Gold Futures (GC=F) — NOT spot XAUUSD',
      instrumentLabelAr: 'عقود الذهب الآجلة COMEX (GC=F) — وليست سعر XAUUSD الفوري',
    };
  }
  if (upper.includes('DERIV') || upper.includes('FRXXAUUSD') || upper.includes('BIQUOTE')) {
    return {
      instrumentType: 'SPOT_XAUUSD',
      isFuturesProxy: false,
      instrumentLabelEn: 'Spot XAUUSD',
      instrumentLabelAr: 'ذهب فوري (Spot XAUUSD)',
    };
  }
  return {
    instrumentType: 'MIXED_OR_UNKNOWN',
    isFuturesProxy: false,
    instrumentLabelEn: src || 'Unknown Instrument',
    instrumentLabelAr: src || 'أداة غير محددة',
  };
}

export interface LiveGoldQuote {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  last: number;
  open: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  change: number | null;
  changePct: number | null;
  timestamp: string;
  latencyMs: number;
  dataSource: string;
  keySource: string;
  cached: boolean;
  isLive?: boolean;
  isStoredFallback?: boolean;
  ageSeconds?: number;
  staleReason?: string | null;
  dualSourceConfirmed?: boolean;
  instrumentType?: GoldInstrumentType;
  isFuturesProxy?: boolean;
  instrumentLabelEn?: string;
  instrumentLabelAr?: string;
  spreadReported?: boolean;
}

const YAHOO_TF_MAP: Record<SupportedGoldTimeframe, { interval: string; range: string; seconds: number }> = {
  M5: { interval: '5m', range: '5d', seconds: 300 },
  M15: { interval: '15m', range: '5d', seconds: 900 },
  M30: { interval: '30m', range: '1mo', seconds: 1800 },
  H1: { interval: '60m', range: '1mo', seconds: 3600 },
  H4: { interval: '1h', range: '3mo', seconds: 14400 },
  D1: { interval: '1d', range: '1y', seconds: 86400 },
};

const QUOTE_CACHE_TTL_MS = 8000;
export const MAX_LIVE_QUOTE_AGE_SECONDS = 180;
export const DEFAULT_MAX_AUTONOMOUS_SPREAD_USD = 0.6;
export const GOLD_MIN_REASONABLE_PRICE_USD = 1500;
export const GOLD_MAX_REASONABLE_PRICE_USD = 6500;
export const GOLD_MAX_SANITY_SPREAD_USD = 15;
export const GOLD_SHORT_WINDOW_SECONDS = 15 * 60;
export const GOLD_MAX_SHORT_JUMP_PCT = 2.5;
export const GOLD_MAX_GAP_JUMP_PCT = 5.0;
export const GOLD_DUAL_SOURCE_AGREEMENT_PCT = 1.0;

export type QuoteSanityReasonCode =
  | 'INVALID_BID_ASK'
  | 'ABNORMAL_SPREAD'
  | 'OUT_OF_RANGE_PRICE'
  | 'ABNORMAL_PRICE_JUMP'
  | 'UNCONFIRMED_GAP_JUMP';

export interface QuoteSanityEvaluation {
  valid: boolean;
  reasonCode: QuoteSanityReasonCode | null;
  detail: string;
  referencePrice: number | null;
  referenceAgeSeconds: number | null;
  deviationPct: number | null;
  allowedDeviationPct: number | null;
  dualSourceConfirmed: boolean;
}

export interface MarkToMarketQuoteEligibility {
  eligible: boolean;
  reasonCode: string | null;
  detail: string;
  sanity: QuoteSanityEvaluation;
}

export type AutonomousQuoteGuardReason =
  | 'MARKET_CLOSED_UTC'
  | 'STORED_FALLBACK_BLOCKED'
  | 'STALE_QUOTE'
  | 'NO_LIVE_QUOTE'
  | 'HIGH_SPREAD_BLOCKED'
  | 'SPREAD_UNAVAILABLE'
  | QuoteSanityReasonCode;

export interface GoldMarketHoursCheck {
  closed: boolean;
  reasonCode: 'MARKET_CLOSED_UTC' | null;
  windowName: string | null;
  utcIso: string;
  detail: string;
}

export interface AutonomousQuoteEvaluation {
  allowed: boolean;
  reasonCode: AutonomousQuoteGuardReason | null;
  detail: string;
  ageSeconds: number | null;
  spreadUsd: number | null;
  maxSpreadUsd: number;
}

let cachedQuote: LiveGoldQuote | null = null;
let cachedQuoteAtMs = 0;
let pendingQuotePromise: Promise<LiveGoldQuote> | null = null;

export function isGoldMarketClosedUtc(dateInput: Date | number = Date.now()): GoldMarketHoursCheck {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const utcIso = Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  const day = d.getUTCDay(); // 0 = Sun, 1 = Mon ... 5 = Fri, 6 = Sat
  const minutesOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();

  const isWeekendClosed =
    (day === 5 && minutesOfDay >= 21 * 60 + 55) ||
    day === 6 ||
    (day === 0 && minutesOfDay < 23 * 60 + 5);

  if (isWeekendClosed) {
    return {
      closed: true,
      reasonCode: 'MARKET_CLOSED_UTC',
      windowName: 'WEEKEND_CLOSE_FRI_2155_TO_SUN_2305_UTC',
      utcIso,
      detail: `سوق الذهب العالمي مغلق لعطلة نهاية الأسبوع (من الجمعة 21:55 UTC حتى الأحد 23:05 UTC) · التوقيت الحالي: ${utcIso}`,
    };
  }

  const isDailyRolloverBreak =
    day >= 1 &&
    day <= 4 &&
    minutesOfDay >= 21 * 60 + 58 &&
    minutesOfDay < 23 * 60 + 2;

  if (isDailyRolloverBreak) {
    return {
      closed: true,
      reasonCode: 'MARKET_CLOSED_UTC',
      windowName: 'DAILY_ROLLOVER_2158_TO_2302_UTC',
      utcIso,
      detail: `سوق الذهب في فترة الاستراحة اليومية Rollover (الإثنين–الخميس 21:58–23:02 UTC) · التوقيت الحالي: ${utcIso}`,
    };
  }

  return {
    closed: false,
    reasonCode: null,
    windowName: null,
    utcIso,
    detail: `سوق الذهب مفتوح حالياً بتوقيت UTC (${utcIso})`,
  };
}

export function annotateQuoteLiveStatus(
  quote: LiveGoldQuote,
  options?: { isStoredFallback?: boolean; maxAgeSeconds?: number; nowMs?: number }
): LiveGoldQuote {
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeSeconds = options?.maxAgeSeconds ?? MAX_LIVE_QUOTE_AGE_SECONDS;
  const parsedTs = Date.parse(quote.timestamp);
  const hasValidTs = Number.isFinite(parsedTs);
  const ageMs = hasValidTs ? Math.max(0, nowMs - parsedTs) : Number.POSITIVE_INFINITY;
  const ageSeconds = hasValidTs ? Number((ageMs / 1000).toFixed(1)) : undefined;

  const isStoredFallback = Boolean(
    options?.isStoredFallback ??
      quote.isStoredFallback ??
      (quote.keySource === 'STORED_DB_FALLBACK' || quote.keySource === 'FREE_MARKET_FEED')
  );
  const isStale = !hasValidTs || ageMs > maxAgeSeconds * 1000;
  const isLive = !isStoredFallback && !isStale;
  const staleReason = isStoredFallback
    ? 'STORED_DB_FALLBACK'
    : isStale
      ? 'STALE_QUOTE'
      : null;

  const instrument = classifyGoldInstrument(quote.dataSource);

  return {
    ...quote,
    isLive,
    isStoredFallback,
    ageSeconds,
    staleReason,
    instrumentType: quote.instrumentType ?? instrument.instrumentType,
    isFuturesProxy: quote.isFuturesProxy ?? instrument.isFuturesProxy,
    instrumentLabelEn: quote.instrumentLabelEn ?? instrument.instrumentLabelEn,
    instrumentLabelAr: quote.instrumentLabelAr ?? instrument.instrumentLabelAr,
  };
}

export function evaluateLiveQuoteForAutonomousTrade(
  quote: LiveGoldQuote | null | undefined,
  options?: {
    maxAgeSeconds?: number;
    maxSpreadUsd?: number;
    nowMs?: number;
    referenceQuote?: { mid: number; timestamp: string } | null;
  }
): AutonomousQuoteEvaluation {
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeSeconds = options?.maxAgeSeconds ?? MAX_LIVE_QUOTE_AGE_SECONDS;
  const maxSpreadUsd = Number.isFinite(Number(options?.maxSpreadUsd)) && Number(options?.maxSpreadUsd) > 0
    ? Number(Number(options?.maxSpreadUsd).toFixed(2))
    : DEFAULT_MAX_AUTONOMOUS_SPREAD_USD;

  const marketHours = isGoldMarketClosedUtc(nowMs);
  if (marketHours.closed) {
    const rawDiff = quote && Number.isFinite(quote.ask) && Number.isFinite(quote.bid) ? round2(Math.max(0, quote.ask - quote.bid)) : null;
    const spreadUsd = quote && Number.isFinite(quote.spread) ? round2(Math.max(quote.spread, rawDiff ?? 0)) : rawDiff;
    const parsedTs = quote ? Date.parse(quote.timestamp) : NaN;
    const ageSeconds = Number.isFinite(parsedTs) ? Number((Math.max(0, nowMs - parsedTs) / 1000).toFixed(1)) : null;
    return {
      allowed: false,
      reasonCode: 'MARKET_CLOSED_UTC',
      detail: marketHours.detail,
      ageSeconds,
      spreadUsd,
      maxSpreadUsd,
    };
  }

  if (!quote) {
    return {
      allowed: false,
      reasonCode: 'NO_LIVE_QUOTE',
      detail: 'لا يتوفر سعر حي من المزود لفتح صفقة تلقائية.',
      ageSeconds: null,
      spreadUsd: null,
      maxSpreadUsd,
    };
  }

  const parsedTs = Date.parse(quote.timestamp);
  const hasValidTs = Number.isFinite(parsedTs);
  const ageMs = hasValidTs ? Math.max(0, nowMs - parsedTs) : Number.POSITIVE_INFINITY;
  const ageSeconds = hasValidTs ? Number((ageMs / 1000).toFixed(1)) : null;

  const rawDiff = Number.isFinite(quote.ask) && Number.isFinite(quote.bid) ? round2(Math.max(0, quote.ask - quote.bid)) : 0;
  const spreadUsd = Number.isFinite(quote.spread) ? round2(Math.max(quote.spread, rawDiff)) : rawDiff;

  const isStoredFallback =
    quote.isStoredFallback === true ||
    quote.keySource === 'STORED_DB_FALLBACK' ||
    quote.keySource === 'FREE_MARKET_FEED';

  if (isStoredFallback) {
    const staleNote =
      ageSeconds === null || ageSeconds > maxAgeSeconds
        ? ` · عمر السعر: ${ageSeconds ?? 'غير معروف'}ث (STALE_QUOTE)`
        : '';
    return {
      allowed: false,
      reasonCode: 'STORED_FALLBACK_BLOCKED',
      detail: `مصدر السعر احتياطي من قاعدة البيانات (${quote.dataSource}) وليس تغذية حية${staleNote}.`,
      ageSeconds,
      spreadUsd,
      maxSpreadUsd,
    };
  }

  if (!hasValidTs || ageMs > maxAgeSeconds * 1000) {
    return {
      allowed: false,
      reasonCode: 'STALE_QUOTE',
      detail: `السعر متقادم زمنياً (STALE_QUOTE): عمر الطابع الزمني ${ageSeconds ?? 'غير صالح'} ثانية يتجاوز الحد الأقصى (${maxAgeSeconds} ثانية).`,
      ageSeconds,
      spreadUsd,
      maxSpreadUsd,
    };
  }

  if (quote.isLive === false) {
    return {
      allowed: false,
      reasonCode: quote.staleReason === 'STALE_QUOTE' ? 'STALE_QUOTE' : 'STORED_FALLBACK_BLOCKED',
      detail: `السعر الحالي موسوم كغير حي (${quote.staleReason || 'NON_LIVE'}) من المصدر ${quote.dataSource}.`,
      ageSeconds,
      spreadUsd,
      maxSpreadUsd,
    };
  }

  if (quote.spreadReported === false) {
    return {
      allowed: false,
      reasonCode: 'SPREAD_UNAVAILABLE',
      detail: 'السبريد الفعلي غير متوفر من مصدر السعر الحالي (bid/ask غير مُبلّغ)؛ تم حظر التنفيذ التلقائي.',
      ageSeconds,
      spreadUsd: null,
      maxSpreadUsd,
    };
  }

  if (spreadUsd > maxSpreadUsd) {
    return {
      allowed: false,
      reasonCode: 'HIGH_SPREAD_BLOCKED',
      detail: `السبريد الحالي ($${spreadUsd.toFixed(2)}) يتجاوز الحد الأقصى المسموح به للذهب ($${maxSpreadUsd.toFixed(2)}).`,
      ageSeconds,
      spreadUsd,
      maxSpreadUsd,
    };
  }

  const sanity = validateGoldQuoteSanity(quote, {
    nowMs,
    referenceQuote: options?.referenceQuote,
  });
  if (!sanity.valid) {
    return {
      allowed: false,
      reasonCode: sanity.reasonCode,
      detail: sanity.detail,
      ageSeconds,
      spreadUsd,
      maxSpreadUsd,
    };
  }

  return {
    allowed: true,
    reasonCode: null,
    detail: `LIVE_FRESH_SPREAD_OK (age=${ageSeconds}s, spread=$${spreadUsd.toFixed(2)} <= $${maxSpreadUsd.toFixed(2)})`,
    ageSeconds,
    spreadUsd,
    maxSpreadUsd,
  };
}

function isWithinReasonableGoldBounds(price: number): boolean {
  return Number.isFinite(price) && price >= GOLD_MIN_REASONABLE_PRICE_USD && price <= GOLD_MAX_REASONABLE_PRICE_USD;
}

export function getReliableReferenceGoldQuote(): { mid: number; timestamp: string } | null {
  if (
    cachedQuote &&
    isWithinReasonableGoldBounds(cachedQuote.mid) &&
    Number.isFinite(cachedQuote.bid) &&
    Number.isFinite(cachedQuote.ask) &&
    cachedQuote.bid > 0 &&
    cachedQuote.ask >= cachedQuote.bid
  ) {
    return { mid: cachedQuote.mid, timestamp: cachedQuote.timestamp };
  }

  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'latest_xauusd_quote'`)
      .get() as { value_json?: string } | undefined;
    if (row?.value_json) {
      const parsed = JSON.parse(row.value_json) as Partial<LiveGoldQuote>;
      const mid = Number(parsed.mid ?? 0);
      if (isWithinReasonableGoldBounds(mid) && typeof parsed.timestamp === 'string') {
        return { mid, timestamp: parsed.timestamp };
      }
    }
  } catch {
    // ignore parse failure
  }

  try {
    const bar = db
      .prepare(
        `SELECT close, ts FROM market_data
         WHERE symbol = 'XAUUSD' AND close >= ? AND close <= ?
         ORDER BY ts DESC LIMIT 1`
      )
      .get(GOLD_MIN_REASONABLE_PRICE_USD, GOLD_MAX_REASONABLE_PRICE_USD) as { close: number; ts: number } | undefined;
    if (bar && isWithinReasonableGoldBounds(bar.close)) {
      return { mid: round2(bar.close), timestamp: new Date(bar.ts).toISOString() };
    }
  } catch {
    // ignore query error
  }

  return null;
}

export function validateGoldQuoteSanity(
  quote: LiveGoldQuote | null | undefined,
  options?: {
    referenceQuote?: { mid: number; timestamp: string } | null;
    dualSourceConfirmed?: boolean;
    nowMs?: number;
  }
): QuoteSanityEvaluation {
  const dualSourceConfirmed = Boolean(options?.dualSourceConfirmed ?? quote?.dualSourceConfirmed);

  if (
    !quote ||
    !Number.isFinite(quote.bid) ||
    !Number.isFinite(quote.ask) ||
    !Number.isFinite(quote.mid) ||
    quote.bid <= 0 ||
    quote.ask < quote.bid ||
    quote.mid <= 0
  ) {
    return {
      valid: false,
      reasonCode: 'INVALID_BID_ASK',
      detail: 'رفض السعر لعدم صلاحية قيم العرض والطلب (bid <= 0 أو ask < bid).',
      referencePrice: null,
      referenceAgeSeconds: null,
      deviationPct: null,
      allowedDeviationPct: null,
      dualSourceConfirmed,
    };
  }

  const computedSpread = round2(quote.ask - quote.bid);
  const spreadUsd = Number.isFinite(quote.spread) ? round2(Math.max(quote.spread, computedSpread)) : computedSpread;
  if (spreadUsd > GOLD_MAX_SANITY_SPREAD_USD) {
    return {
      valid: false,
      reasonCode: 'ABNORMAL_SPREAD',
      detail: `رفض السعر لارتفاع السبريد بشكل شاذ ($${spreadUsd.toFixed(2)} > $${GOLD_MAX_SANITY_SPREAD_USD.toFixed(2)}).`,
      referencePrice: null,
      referenceAgeSeconds: null,
      deviationPct: null,
      allowedDeviationPct: null,
      dualSourceConfirmed,
    };
  }

  if (
    !isWithinReasonableGoldBounds(quote.bid) ||
    !isWithinReasonableGoldBounds(quote.ask) ||
    !isWithinReasonableGoldBounds(quote.mid)
  ) {
    return {
      valid: false,
      reasonCode: 'OUT_OF_RANGE_PRICE',
      detail: `رفض السعر لخروجه عن النطاق المنطقي للذهب ($${GOLD_MIN_REASONABLE_PRICE_USD}–$${GOLD_MAX_REASONABLE_PRICE_USD}): $${quote.mid.toFixed(2)}.`,
      referencePrice: null,
      referenceAgeSeconds: null,
      deviationPct: null,
      allowedDeviationPct: null,
      dualSourceConfirmed,
    };
  }

  const ref = options?.referenceQuote !== undefined ? options.referenceQuote : getReliableReferenceGoldQuote();
  if (!ref || !isWithinReasonableGoldBounds(ref.mid)) {
    return {
      valid: true,
      reasonCode: null,
      detail: 'SANITY_OK_NO_PRIOR_REFERENCE',
      referencePrice: null,
      referenceAgeSeconds: null,
      deviationPct: null,
      allowedDeviationPct: GOLD_MAX_SHORT_JUMP_PCT,
      dualSourceConfirmed,
    };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const quoteTsMs = Date.parse(quote.timestamp);
  const effectiveQuoteMs = Number.isFinite(quoteTsMs) ? quoteTsMs : nowMs;
  const refTsMs = Date.parse(ref.timestamp);
  const referenceAgeSeconds = Number.isFinite(refTsMs)
    ? Number((Math.max(0, effectiveQuoteMs - refTsMs) / 1000).toFixed(1))
    : Number.POSITIVE_INFINITY;

  const deviationPct = Number(((Math.abs(quote.mid - ref.mid) / ref.mid) * 100).toFixed(3));
  const isShortWindow = referenceAgeSeconds <= GOLD_SHORT_WINDOW_SECONDS;
  const allowedDeviationPct = isShortWindow ? GOLD_MAX_SHORT_JUMP_PCT : GOLD_MAX_GAP_JUMP_PCT;

  if (isShortWindow && deviationPct > GOLD_MAX_SHORT_JUMP_PCT) {
    return {
      valid: false,
      reasonCode: 'ABNORMAL_PRICE_JUMP',
      detail: `رفض سعر شاذ ($${quote.mid.toFixed(2)}): ينحرف بنسبة ${deviationPct}% عن آخر سعر موثوق ($${ref.mid.toFixed(2)}) خلال ${Math.round(referenceAgeSeconds)}ث (الحد المسموح ±${GOLD_MAX_SHORT_JUMP_PCT}%).`,
      referencePrice: ref.mid,
      referenceAgeSeconds,
      deviationPct,
      allowedDeviationPct,
      dualSourceConfirmed,
    };
  }

  if (!isShortWindow && deviationPct > GOLD_MAX_GAP_JUMP_PCT) {
    return {
      valid: false,
      reasonCode: 'ABNORMAL_PRICE_JUMP',
      detail: `رفض سعر شاذ ($${quote.mid.toFixed(2)}): ينحرف بنسبة ${deviationPct}% عن المرجع ($${ref.mid.toFixed(2)}) متجاوزاً حد الفجوة القصوى ±${GOLD_MAX_GAP_JUMP_PCT}%.`,
      referencePrice: ref.mid,
      referenceAgeSeconds: Number.isFinite(referenceAgeSeconds) ? referenceAgeSeconds : null,
      deviationPct,
      allowedDeviationPct,
      dualSourceConfirmed,
    };
  }

  if (!isShortWindow && deviationPct > GOLD_MAX_SHORT_JUMP_PCT && !dualSourceConfirmed) {
    return {
      valid: false,
      reasonCode: 'UNCONFIRMED_GAP_JUMP',
      detail: `رفض فجوة سعرية غير مؤكدة ($${quote.mid.toFixed(2)}، انحراف ${deviationPct}% عن $${ref.mid.toFixed(2)}) لعدم تطابق مصدرين مستقلين.`,
      referencePrice: ref.mid,
      referenceAgeSeconds: Number.isFinite(referenceAgeSeconds) ? referenceAgeSeconds : null,
      deviationPct,
      allowedDeviationPct,
      dualSourceConfirmed,
    };
  }

  return {
    valid: true,
    reasonCode: null,
    detail: `SANITY_OK (dev=${deviationPct}% <= ±${allowedDeviationPct}%)`,
    referencePrice: ref.mid,
    referenceAgeSeconds: Number.isFinite(referenceAgeSeconds) ? referenceAgeSeconds : null,
    deviationPct,
    allowedDeviationPct,
    dualSourceConfirmed,
  };
}

export function isQuoteEligibleForMarkToMarket(
  quote: LiveGoldQuote | null | undefined,
  options?: {
    maxAgeSeconds?: number;
    referenceQuote?: { mid: number; timestamp: string } | null;
    dualSourceConfirmed?: boolean;
    nowMs?: number;
  }
): MarkToMarketQuoteEligibility {
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeSeconds = options?.maxAgeSeconds ?? MAX_LIVE_QUOTE_AGE_SECONDS;
  const sanity = validateGoldQuoteSanity(quote, {
    referenceQuote: options?.referenceQuote,
    dualSourceConfirmed: options?.dualSourceConfirmed,
    nowMs,
  });

  if (!quote) {
    return {
      eligible: false,
      reasonCode: 'NO_LIVE_QUOTE',
      detail: 'لا يتوفر سعر حي لتقييم الصفقات المفتوحة.',
      sanity,
    };
  }

  const isStoredFallback =
    quote.isStoredFallback === true ||
    quote.keySource === 'STORED_DB_FALLBACK' ||
    quote.keySource === 'FREE_MARKET_FEED';

  if (isStoredFallback) {
    return {
      eligible: false,
      reasonCode: 'STORED_FALLBACK_BLOCKED',
      detail: `ممنوع تقييم أو إغلاق الصفقات بسعر مخزون قاعدة البيانات الاحتياطي (${quote.dataSource}).`,
      sanity,
    };
  }

  const parsedTs = Date.parse(quote.timestamp);
  const hasValidTs = Number.isFinite(parsedTs);
  const ageMs = hasValidTs ? Math.max(0, nowMs - parsedTs) : Number.POSITIVE_INFINITY;
  if (!hasValidTs || ageMs > maxAgeSeconds * 1000 || quote.staleReason === 'STALE_QUOTE' || quote.isLive === false) {
    return {
      eligible: false,
      reasonCode: 'STALE_QUOTE',
      detail: `ممنوع تقييم أو إغلاق الصفقات بسعر متقادم أو غير حي (STALE_QUOTE).`,
      sanity,
    };
  }

  if (!sanity.valid) {
    return {
      eligible: false,
      reasonCode: sanity.reasonCode,
      detail: sanity.detail,
      sanity,
    };
  }

  return {
    eligible: true,
    reasonCode: null,
    detail: 'ELIGIBLE_LIVE_SANITY_VERIFIED',
    sanity,
  };
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function normalizeTimeframe(tf: string): SupportedGoldTimeframe {
  const upper = tf.trim().toUpperCase();
  if (upper in YAHOO_TF_MAP) {
    return upper as SupportedGoldTimeframe;
  }
  return 'M15';
}

function aggregateBars4H(bars: FreeGoldCandle[]): FreeGoldCandle[] {
  const bucketMs = 4 * 3600 * 1000;
  const groups = new Map<number, FreeGoldCandle[]>();
  for (const b of bars) {
    const key = Math.floor(b.ts / bucketMs) * bucketMs;
    const arr = groups.get(key) ?? [];
    arr.push(b);
    groups.set(key, arr);
  }
  const out: FreeGoldCandle[] = [];
  for (const [bucketTs, list] of groups.entries()) {
    list.sort((a, b) => a.ts - b.ts);
    out.push({
      ts: bucketTs,
      timestamp_utc: new Date(bucketTs).toISOString(),
      open: list[0].open,
      high: Math.max(...list.map((x) => x.high)),
      low: Math.min(...list.map((x) => x.low)),
      close: list[list.length - 1].close,
      volume: list.reduce((sum, x) => sum + x.volume, 0),
      isClosed: true,
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

function markFreeMarketConnectivityHealthy(latencyMs: number, providerLabel: string, reason: string): void {
  const now = new Date().toISOString();
  try {
    if (isOfflineBuildMode()) {
      const offlineMeta = db
        .prepare(`SELECT updated_by FROM institution_settings WHERE key = 'OFFLINE_BUILD_MODE'`)
        .get() as { updated_by?: string } | undefined;
      if (offlineMeta && offlineMeta.updated_by && offlineMeta.updated_by !== 'SYSTEM') {
        return;
      }
      setOfflineBuildMode(false, 'FREE_MARKET_AUTO_ONLINE');
      appendAuditLog('SYSTEM', 'SYSTEM', 'AUTO_EXIT_OFFLINE_MODE', 'institution_settings', 'OFFLINE_BUILD_MODE', {
        reason,
        provider: providerLabel,
        latencyMs,
      });
    }

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED',
           last_successful_check = ?,
           last_error = NULL,
           latency_ms = ?,
           data_freshness = ?,
           health_status = 'HEALTHY',
           updated_at = ?
       WHERE service_key IN ('market_data_api', 'historical_data_api')`
    ).run(now, latencyMs, `${providerLabel} (FREE)`, now);

    // Do NOT overwrite EMP3-SRC-TWELVEDATA / EMP4-SRC-TWELVEDATA when using Deriv/Yahoo/biquote;
    // Twelve Data API remains disconnected unless TWELVE_DATA_API_KEY is explicitly configured.
  } catch {
    // Non-fatal in minimal test setups
  }
}

function persistQuoteToDb(quote: LiveGoldQuote): void {
  const sanity = validateGoldQuoteSanity(quote, { dualSourceConfirmed: quote.dualSourceConfirmed });
  if (!sanity.valid) {
    return;
  }
  try {
    // Store spot quote exclusively in institution_settings.latest_xauusd_quote so 1-tick spot
    // updates (e.g. biquote.io) never interleave or pollute OHLC historical series in market_data.
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'SYSTEM', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(JSON.stringify(quote), new Date().toISOString());
  } catch {
    // Non-fatal
  }
}

export function getStoredLatestGoldQuote(nowMs?: number): LiveGoldQuote | null {
  if (cachedQuote) {
    return annotateQuoteLiveStatus(
      { ...cachedQuote, cached: true },
      { isStoredFallback: true, nowMs }
    );
  }
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'latest_xauusd_quote'`)
      .get() as { value_json: string } | undefined;
    if (row?.value_json) {
      const parsed = JSON.parse(row.value_json) as LiveGoldQuote;
      const bid = Number(parsed.bid);
      const ask = Number(parsed.ask);
      const hasRealSpread = Number.isFinite(Number(parsed.spread)) || (Number.isFinite(ask) && Number.isFinite(bid) && ask >= bid);
      const normalizedSpread = Number.isFinite(Number(parsed.spread))
        ? round2(Math.max(0, Number(parsed.spread)))
        : Number.isFinite(ask) && Number.isFinite(bid) && ask >= bid
          ? round2(Math.max(0, ask - bid))
          : 0;
      const spreadReported = parsed.spreadReported === false ? false : hasRealSpread;
      return annotateQuoteLiveStatus(
        { ...parsed, spread: normalizedSpread, spreadReported, cached: true },
        { isStoredFallback: true, nowMs }
      );
    }
  } catch {
    // Ignore parse error
  }

  try {
    const bar = db
      .prepare(
        `SELECT close, open, high, low, spread, ts, data_source
         FROM market_data
         WHERE symbol = 'XAUUSD' AND is_demo = 0
           AND UPPER(data_source) NOT LIKE '%DEMO%'
           AND UPPER(data_source) NOT LIKE '%CSV%'
         ORDER BY ts DESC LIMIT 1`
      )
      .get() as { close: number; open: number; high: number; low: number; spread?: number | null; ts: number; data_source: string } | undefined;
    if (bar && Number.isFinite(bar.close)) {
      const mid = round2(bar.close);
      const rawSpread =
        bar.spread !== null && bar.spread !== undefined ? Number(bar.spread) : NaN;
      const spreadReported = Number.isFinite(rawSpread) && rawSpread >= 0;
      const spread = spreadReported ? round2(rawSpread) : 0;
      return annotateQuoteLiveStatus(
        {
          symbol: 'XAUUSD',
          bid: round2(mid - spread / 2),
          ask: round2(mid + spread / 2),
          mid,
          spread,
          spreadReported,
          last: mid,
          open: round2(bar.open),
          high: round2(bar.high),
          low: round2(bar.low),
          previousClose: null,
          change: null,
          changePct: null,
          timestamp: new Date(bar.ts).toISOString(),
          latencyMs: 0,
          dataSource: bar.data_source || 'Deriv / Yahoo+Biquote',
          keySource: 'STORED_DB_FALLBACK',
          cached: true,
        },
        { isStoredFallback: true, nowMs }
      );
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchBiquoteSpotQuote(): Promise<LiveGoldQuote> {
  const endpoint = 'https://biquote.io/api/XAUUSD';
  validateExternalFeedUrl(endpoint);
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  let res: Response;
  try {
    res = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SupremeGoldInstitution/3.0',
        Accept: 'application/json',
      },
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new Error(`biquote.io HTTP ${res.status}`);
  }
  const payload = (await res.json()) as {
    bid?: number;
    ask?: number;
    mid?: number;
    high?: number;
    low?: number;
    spread?: number;
    dayDiffPercent?: number;
    timestamp?: string;
  };
  const latencyMs = Date.now() - start;
  const rawMid = Number(payload.mid || 0);
  const rawBid = Number(payload.bid || 0);
  const rawAsk = Number(payload.ask || 0);
  const mid = Number.isFinite(rawMid) && rawMid > 0 ? round2(rawMid) : Number.isFinite(rawBid) && rawBid > 0 ? round2(rawBid) : 0;
  if (!Number.isFinite(mid) || mid <= 0) {
    throw new Error('سعر biquote.io غير صالح.');
  }
  const hasBid = Number.isFinite(rawBid) && rawBid > 0;
  const hasAsk = Number.isFinite(rawAsk) && rawAsk > 0;
  const spreadReported = hasBid && hasAsk && rawAsk >= rawBid;
  const bid = hasBid ? round2(rawBid) : mid;
  const ask = hasAsk ? round2(rawAsk) : mid;
  const spread = spreadReported ? round2(Math.max(0, ask - bid)) : 0;
  const changePct = Number.isFinite(Number(payload.dayDiffPercent)) ? round2(Number(payload.dayDiffPercent)) : null;

  return {
    symbol: 'XAUUSD',
    bid,
    ask,
    mid,
    spread,
    spreadReported,
    last: mid,
    open: null,
    high: Number.isFinite(Number(payload.high)) && Number(payload.high) > 0 ? round2(Number(payload.high)) : null,
    low: Number.isFinite(Number(payload.low)) && Number(payload.low) > 0 ? round2(Number(payload.low)) : null,
    previousClose: null,
    change: null,
    changePct,
    timestamp: payload.timestamp || new Date().toISOString(),
    latencyMs,
    dataSource: 'Yahoo Finance (GC=F) + biquote.io',
    keySource: 'BIQUOTE_FREE_SPOT',
    cached: false,
  };
}

async function fetchYahooGoldCandlesRaw(
  timeframe: SupportedGoldTimeframe,
  limitCount = 180
): Promise<{
  candles: FreeGoldCandle[];
  latestPrice: number;
  previousClose: number | null;
  changePct: number | null;
  latencyMs: number;
}> {
  const tf = YAHOO_TF_MAP[timeframe] ?? YAHOO_TF_MAP.M15;
  const endpoint = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=${tf.interval}&range=${tf.range}`;
  validateExternalFeedUrl(endpoint);

  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  let res: Response;
  try {
    res = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SupremeGoldInstitution/3.0)',
        Accept: 'application/json',
      },
    });
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = Date.now() - start;

  if (!res.ok) {
    throw new Error(`Yahoo Finance HTTP ${res.status}`);
  }

  const payload = (await res.json()) as {
    chart?: {
      result?: Array<{
        meta?: { regularMarketPrice?: number; chartPreviousClose?: number };
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
      error?: { description?: string };
    };
  };

  const result = payload.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const q = result?.indicators?.quote?.[0];
  if (!result || !q || timestamps.length === 0) {
    throw new Error(payload.chart?.error?.description || 'لم يرجع Yahoo Finance شموعاً صالحة.');
  }

  const rawBars: FreeGoldCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    const v = q.volume?.[i] ?? 0;
    if (o != null && h != null && l != null && c != null && Number.isFinite(c)) {
      const ts = timestamps[i] * 1000;
      rawBars.push({
        ts,
        timestamp_utc: new Date(ts).toISOString(),
        open: round2(o),
        high: round2(h),
        low: round2(l),
        close: round2(c),
        volume: Number(v || 0),
        isClosed: true,
      });
    }
  }

  const bars = timeframe === 'H4' ? aggregateBars4H(rawBars) : rawBars;
  const sliced = bars.slice(-Math.min(500, Math.max(20, limitCount)));
  if (sliced.length === 0) {
    throw new Error('لم تتوفر شموع صالحة من Yahoo Finance.');
  }

  const lastBar = sliced[sliced.length - 1];
  const latestPrice = Number.isFinite(Number(result.meta?.regularMarketPrice))
    ? round2(Number(result.meta?.regularMarketPrice))
    : lastBar.close;
  const previousClose = Number.isFinite(Number(result.meta?.chartPreviousClose))
    ? round2(Number(result.meta?.chartPreviousClose))
    : sliced[0]?.open ?? null;
  const changePct =
    previousClose && previousClose > 0
      ? round2(((latestPrice - previousClose) / previousClose) * 100)
      : null;

  return {
    candles: sliced,
    latestPrice,
    previousClose,
    changePct,
    latencyMs,
  };
}

/**
 * Fetches live XAU/USD quote.
 * Priority 1: Deriv WebSocket (frxXAUUSD) — public free connection (or DERIV_API_TOKEN if present).
 * Priority 2: biquote.io Spot XAU/USD + Yahoo Finance (GC=F) fallback.
 * Never calls Twelve Data.
 */
export async function fetchFreeLiveGoldQuote(force = false): Promise<LiveGoldQuote> {
  const nowMs = Date.now();
  if (!force && cachedQuote && nowMs - cachedQuoteAtMs < QUOTE_CACHE_TTL_MS) {
    return annotateQuoteLiveStatus({ ...cachedQuote, cached: true }, { isStoredFallback: false, nowMs });
  }
  if (pendingQuotePromise) {
    return pendingQuotePromise;
  }

  const runFetch = async (): Promise<LiveGoldQuote> => {
    // 1. Primary: Deriv WebSocket (frxXAUUSD)
    try {
      const derivTick = await derivEngine.fetchLivePublicQuote(true);
      const hasToken = Boolean(derivEngine.getEffectiveToken());
      let quote = annotateQuoteLiveStatus(
        {
          symbol: 'XAUUSD',
          bid: derivTick.bid,
          ask: derivTick.ask,
          mid: derivTick.quote,
          spread: derivTick.spread,
          last: derivTick.quote,
          open: null,
          high: null,
          low: null,
          previousClose: null,
          change: null,
          changePct: null,
          timestamp: derivTick.timestamp,
          latencyMs: derivTick.latencyMs,
          dataSource: 'Deriv WebSocket (frxXAUUSD)',
          keySource: hasToken ? 'DERIV_API_TOKEN' : 'DERIV_PUBLIC_WS',
          cached: false,
          dualSourceConfirmed: false,
        },
        { isStoredFallback: false }
      );
      let sanity = validateGoldQuoteSanity(quote);
      if (!sanity.valid && sanity.reasonCode === 'UNCONFIRMED_GAP_JUMP') {
        const confirmSpot = await fetchBiquoteSpotQuote().catch(() => null);
        const confirmYf = confirmSpot ? null : await fetchYahooGoldCandlesRaw('M15', 10).catch(() => null);
        const secondPrice = confirmSpot?.mid ?? confirmYf?.latestPrice ?? null;
        if (
          secondPrice !== null &&
          quote.mid > 0 &&
          (Math.abs(quote.mid - secondPrice) / quote.mid) * 100 <= GOLD_DUAL_SOURCE_AGREEMENT_PCT
        ) {
          quote = { ...quote, dualSourceConfirmed: true };
          sanity = validateGoldQuoteSanity(quote, { dualSourceConfirmed: true });
        }
      }
      if (!sanity.valid) {
        throw new Error(sanity.detail);
      }
      cachedQuote = quote;
      cachedQuoteAtMs = Date.now();
      persistQuoteToDb(quote);
      markFreeMarketConnectivityHealthy(derivTick.latencyMs, 'Deriv WebSocket (frxXAUUSD)', 'Live frxXAUUSD quote fetched');
      return quote;
    } catch {
      // Fallback transparently to biquote.io + Yahoo Finance
    }

    // 2. Secondary Fallback: biquote.io Spot + Yahoo Finance (GC=F)
    const [bqRes, yfRes] = await Promise.allSettled([
      fetchBiquoteSpotQuote(),
      fetchYahooGoldCandlesRaw('M15', 30),
    ]);

    const bq = bqRes.status === 'fulfilled' ? bqRes.value : null;
    const yf = yfRes.status === 'fulfilled' ? yfRes.value : null;

    if (!bq && !yf) {
      const bqErr = bqRes.status === 'rejected' ? (bqRes.reason instanceof Error ? bqRes.reason.message : String(bqRes.reason)) : '';
      const yfErr = yfRes.status === 'rejected' ? (yfRes.reason instanceof Error ? yfRes.reason.message : String(yfRes.reason)) : '';
      throw new Error(`تعذر جلب سعر XAUUSD من Deriv والبدائل المجانية (${bqErr} | ${yfErr})`);
    }

    const dualSourceConfirmed = Boolean(
      bq &&
        yf &&
        bq.mid > 0 &&
        yf.latestPrice > 0 &&
        (Math.abs(bq.mid - yf.latestPrice) / bq.mid) * 100 <= GOLD_DUAL_SOURCE_AGREEMENT_PCT
    );

    let quote: LiveGoldQuote;
    if (bq) {
      // Keep Spot quote values strictly from biquote.io (never mix GC=F Futures open/prevClose into Spot XAUUSD price)
      quote = {
        ...bq,
        open: null,
        high: bq.high,
        low: bq.low,
        previousClose: null,
        change: null,
        changePct: bq.changePct,
        dataSource: 'biquote.io (XAUUSD)',
        keySource: yf ? 'YAHOO_BIQUOTE_FREE' : 'BIQUOTE_FREE_SPOT',
        dualSourceConfirmed,
      };
    } else {
      const yfData = yf!;
      const lastBar = yfData.candles[yfData.candles.length - 1];
      const mid = yfData.latestPrice;
      const bid = mid;
      const ask = mid;
      quote = {
        symbol: 'XAUUSD',
        bid,
        ask,
        mid,
        spread: 0,
        spreadReported: false,
        last: mid,
        open: lastBar.open,
        high: lastBar.high,
        low: lastBar.low,
        previousClose: yfData.previousClose,
        change: yfData.previousClose !== null ? round2(mid - yfData.previousClose) : null,
        changePct: yfData.changePct,
        timestamp: lastBar.timestamp_utc,
        latencyMs: yfData.latencyMs,
        dataSource: 'Yahoo Finance (GC=F)',
        keySource: 'YAHOO_GC_F_FREE',
        cached: false,
        dualSourceConfirmed: false,
      };
    }

    quote = annotateQuoteLiveStatus(quote, { isStoredFallback: false });
    const secondarySanity = validateGoldQuoteSanity(quote, { dualSourceConfirmed });
    if (!secondarySanity.valid) {
      throw new Error(secondarySanity.detail);
    }
    cachedQuote = quote;
    cachedQuoteAtMs = Date.now();
    persistQuoteToDb(quote);
    markFreeMarketConnectivityHealthy(quote.latencyMs, quote.dataSource, `Live XAUUSD quote fetched from ${quote.dataSource}`);
    return quote;
  };

  pendingQuotePromise = runFetch().finally(() => {
    pendingQuotePromise = null;
  });
  return pendingQuotePromise;
}

/**
 * Fetches historical candles without mutating market_data (for EMP-003 / EMP-004 dataset imports).
 * Priority: Deriv WebSocket (frxXAUUSD) -> Yahoo Finance (GC=F).
 */
export async function fetchFreeGoldCandlesOnly(
  timeframe = 'M15',
  count = 180
): Promise<{
  candles: FreeGoldCandle[];
  dataSource: string;
  keySource: string;
  latencyMs: number;
}> {
  const tf = normalizeTimeframe(timeframe);
  const safeCount = Math.min(500, Math.max(20, Math.floor(count)));

  try {
    const tfMsMap: Record<SupportedGoldTimeframe, number> = {
      M5: 5 * 60_000,
      M15: 15 * 60_000,
      M30: 30 * 60_000,
      H1: 60 * 60_000,
      H4: 4 * 60 * 60_000,
      D1: 24 * 60 * 60_000,
    };
    const tfMs = tfMsMap[tf] ?? 15 * 60_000;
    const nowMs = Date.now();
    const derivRes = await derivEngine.fetchLiveCandles(tf, safeCount, true);
    return {
      candles: derivRes.candles.map((c) => ({ ...c, isClosed: c.ts + tfMs <= nowMs })),
      dataSource: 'Deriv WebSocket (frxXAUUSD)',
      keySource: derivEngine.getEffectiveToken() ? 'DERIV_API_TOKEN' : 'DERIV_PUBLIC_WS',
      latencyMs: derivRes.latencyMs,
    };
  } catch {
    // Secondary fallback to Yahoo Finance real OHLC candles
  }

  const yf = await fetchYahooGoldCandlesRaw(tf, safeCount);
  return {
    candles: yf.candles,
    dataSource: 'Yahoo Finance (GC=F)',
    keySource: 'YAHOO_GC_F_FREE',
    latencyMs: yf.latencyMs,
  };
}

/**
 * Syncs real historical XAU/USD candles for M5, M15, M30, H1, H4, D1 into SQLite market_data.
 * Priority 1: Deriv WebSocket (frxXAUUSD).
 * Priority 2: Yahoo Finance (GC=F) + biquote.io live quote.
 * Never calls Twelve Data.
 */
export async function syncFreeGoldCandlesToDb(
  timeframe = 'M15',
  count = 180
): Promise<{
  connected: boolean;
  timeframe: string;
  candlesImported: number;
  latestPrice: number | null;
  changePct: number | null;
  latencyMs: number;
  dataSource: string;
  keySource?: string;
  error?: string;
}> {
  const tf = normalizeTimeframe(timeframe);
  const safeCount = Math.min(500, Math.max(20, Math.floor(count)));

  try {
    const fetched = await fetchFreeGoldCandlesOnly(tf, safeCount);
    const candles = fetched.candles;
    const dedupMap = new Map<number, FreeGoldCandle>();
    for (const c of candles) {
      if (
        !Number.isFinite(c.ts) ||
        c.ts <= 0 ||
        ![c.open, c.high, c.low, c.close].every(Number.isFinite) ||
        c.open <= 0 ||
        c.high < c.low
      ) {
        continue;
      }
      dedupMap.set(Math.trunc(c.ts), { ...c, ts: Math.trunc(c.ts) });
    }
    const cleanCandles = Array.from(dedupMap.values()).sort((a, b) => a.ts - b.ts);
    if (cleanCandles.length === 0) {
      throw new Error(`لم تنتج مزامنة ${tf} أي شموع OHLC صالحة.`);
    }

    // Also try to enrich/get live spot quote from biquote if source is Yahoo fallback
    let liveSpot: LiveGoldQuote | null = null;
    if (!fetched.dataSource.startsWith('Deriv')) {
      liveSpot = await fetchBiquoteSpotQuote().catch(() => null);
    }

    const insertBar = db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0)
       ON CONFLICT(symbol, timeframe, ts, data_source) DO UPDATE SET
         open = excluded.open,
         high = excluded.high,
         low = excluded.low,
         close = excluded.close,
         volume = excluded.volume,
         is_demo = 0`
    );

    const tx = db.transaction(() => {
      db.prepare(
        `DELETE FROM market_data
         WHERE symbol = 'XAUUSD' AND timeframe = ? AND is_demo = 0
           AND data_source IN ('biquote.io (XAUUSD)', 'biquote.io') AND volume <= 1`
      ).run(tf);
      for (const c of cleanCandles) {
        insertBar.run(tf, c.ts, c.open, c.high, c.low, c.close, c.volume, fetched.dataSource);
      }
    });
    tx();

    const latestBar = cleanCandles[cleanCandles.length - 1];
    const firstBar = cleanCandles[0];
    const latestPrice = liveSpot?.mid ?? latestBar.close;
    const changePct =
      liveSpot?.changePct ??
      (firstBar.open > 0 ? round2(((latestPrice - firstBar.open) / firstBar.open) * 100) : 0);

    markFreeMarketConnectivityHealthy(
      fetched.latencyMs,
      fetched.dataSource,
      `Synced ${cleanCandles.length} ${tf} candles via ${fetched.dataSource}`
    );

    // Market candle sync updates market_data & connectivity_checks without overwriting specialist analysis telemetry.

    return {
      connected: true,
      timeframe: tf,
      candlesImported: cleanCandles.length,
      latestPrice,
      changePct,
      latencyMs: fetched.latencyMs,
      dataSource: fetched.dataSource,
      keySource: fetched.keySource,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'تعذر مزامنة الشموع التاريخية المجانية';
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'DISCONNECTED',
           last_error = ?,
           latency_ms = 0,
           data_freshness = 'UNAVAILABLE',
           health_status = 'OFFLINE',
           updated_at = ?
       WHERE service_key IN ('market_data_api', 'historical_data_api')`
    ).run(msg, now);

    return {
      connected: false,
      timeframe: tf,
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      latencyMs: 0,
      dataSource: 'MARKET DATA UNAVAILABLE',
      error: msg,
    };
  }
}

export async function probeFreeMarketConnectivity(): Promise<{
  connected: boolean;
  provider: string;
  latencyMs: number;
  error?: string;
}> {
  try {
    const [quote, hist] = await Promise.all([
      fetchFreeLiveGoldQuote(true),
      syncFreeGoldCandlesToDb('M15', 180),
    ]);
    return {
      connected: true,
      provider: hist.connected ? hist.dataSource : quote.dataSource,
      latencyMs: quote.latencyMs || hist.latencyMs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل الاتصال بمصادر السوق المجانية';
    return {
      connected: false,
      provider: 'Deriv (frxXAUUSD) / Yahoo+Biquote',
      latencyMs: 0,
      error: msg,
    };
  }
}
