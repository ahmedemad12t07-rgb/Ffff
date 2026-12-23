import { addSystemEvent, createAlert, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import { derivEngine } from './derivEngine.ts';
import {
  classifyGoldInstrument,
  fetchFreeLiveGoldQuote,
  getStoredLatestGoldQuote,
  isGoldMarketClosedUtc,
  MAX_LIVE_QUOTE_AGE_SECONDS,
  syncFreeGoldCandlesToDb,
  type GoldInstrumentType,
  type LiveGoldQuote,
  type SupportedGoldTimeframe,
} from './freeGoldFeedEngine.ts';
import {
  EXPECTED_TF_MS,
  fetchIsolatedMarketBars,
  getSourceFamily,
  type CandleBar,
  type MarketDataMode,
} from './marketEngine.ts';
import { getTwelveDataKeyInfo } from './twelveDataEngine.ts';

export type UnifiedTimeframe = SupportedGoldTimeframe;

export type DrivePrimaryStatus =
  | 'CONNECTED'
  | 'UNAVAILABLE_FALLBACK_ACTIVE'
  | 'DISCONNECTED'
  | 'OFFLINE_MODE';

export interface UnifiedMarketQuote extends LiveGoldQuote {
  primaryProvider: 'DERIV_WS';
  primaryStatus: DrivePrimaryStatus;
  activeProvider: string;
  fallbackActive: boolean;
  derivWsUrl: string;
  derivError: string | null;
  twelveDataConfigured: boolean;
  twelveDataOptional: true;
}

export interface UnifiedCandlesResult {
  symbol: 'XAUUSD';
  timeframe: SupportedGoldTimeframe;
  mode: MarketDataMode;
  available: boolean;
  bars: CandleBar[];
  candleCount: number;
  dataSource: string;
  sourceFamily: string;
  latestTs: number | null;
  latestTimestampUtc: string | null;
  ageSeconds: number | null;
  isStale: boolean;
  staleThresholdMinutes: number;
  isLiveSource: boolean;
  isMonotonic: boolean;
  hasDuplicateTimestamps: boolean;
  instrumentType: GoldInstrumentType;
  isFuturesProxy: boolean;
  instrumentLabelEn: string;
  instrumentLabelAr: string;
}

export interface UnifiedTimeframeSyncOutcome {
  timeframe: SupportedGoldTimeframe;
  connected: boolean;
  candlesImported: number;
  latestPrice: number | null;
  changePct: number | null;
  latencyMs: number;
  dataSource: string;
  error?: string;
}

const VALID_TIMEFRAMES: SupportedGoldTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
const CORE_TIMEFRAMES: Array<'M15' | 'H1' | 'H4'> = ['M15', 'H1', 'H4'];

let autoRefreshTimer: NodeJS.Timeout | null = null;
let autoRefreshInFlight = false;
let lastAutoSyncTimeframesMs = 0;

export function normalizeUnifiedTimeframe(tf?: string): SupportedGoldTimeframe {
  const upper = String(tf || 'M15').trim().toUpperCase() as SupportedGoldTimeframe;
  return VALID_TIMEFRAMES.includes(upper) ? upper : 'M15';
}

function getStaleThresholdMinutes(timeframe: SupportedGoldTimeframe): number {
  switch (timeframe) {
    case 'M5':
      return 60;
    case 'M15':
      return 180;
    case 'M30':
      return 240;
    case 'H1':
      return 360;
    case 'H4':
      return 960;
    case 'D1':
      return 72 * 60;
  }
}

/**
 * Primary institution-wide live quote resolver.
 * Priority:
 *  1) Drive (Deriv WebSocket frxXAUUSD) when reachable
 *  2) Explicit dual-confirmed free live fallback (biquote.io + Yahoo Finance GC=F)
 *  3) Explicitly tagged stored SQLite fallback (isLive=false, isStoredFallback=true)
 * Never falsifies offline/cached quotes as live Deriv WS ticks.
 */
export async function getUnifiedXauusdQuote(options?: {
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<UnifiedMarketQuote> {
  const nowMs = options?.nowMs ?? Date.now();
  const forceRefresh = options?.forceRefresh !== false;
  const derivStatus = derivEngine.getStatus();
  const twelveInfo = getTwelveDataKeyInfo();

  if (isOfflineBuildMode()) {
    const stored = getStoredLatestGoldQuote(nowMs);
    if (stored) {
      return {
        ...stored,
        isLive: false,
        isStoredFallback: true,
        primaryProvider: 'DERIV_WS',
        primaryStatus: 'OFFLINE_MODE',
        activeProvider: stored.dataSource || 'OFFLINE_LOCAL_DB',
        fallbackActive: true,
        derivWsUrl: derivStatus.wsUrl,
        derivError: 'OFFLINE_BUILD_MODE is active',
        twelveDataConfigured: twelveInfo.configured,
        twelveDataOptional: true,
      };
    }

    const latestLiveRow = db
      .prepare(`SELECT close, spread, ts, data_source FROM market_data WHERE symbol = 'XAUUSD' AND is_demo = 0 ORDER BY ts DESC LIMIT 1`)
      .get() as { close?: number; spread?: number | null; ts?: number; data_source?: string } | undefined;
    const mid = Number(latestLiveRow?.close ?? 0);
    const spread = Number(latestLiveRow?.spread ?? 0.35);
    const bid = mid > 0 ? Number((mid - spread / 2).toFixed(2)) : 0;
    const ask = mid > 0 ? Number((mid + spread / 2).toFixed(2)) : 0;
    const tsIso = latestLiveRow?.ts ? new Date(latestLiveRow.ts).toISOString() : new Date(nowMs).toISOString();

    return {
      symbol: 'XAUUSD',
      bid,
      ask,
      mid,
      spread: Number(spread.toFixed(2)),
      last: mid,
      open: mid || null,
      high: mid || null,
      low: mid || null,
      previousClose: null,
      change: null,
      changePct: null,
      timestamp: tsIso,
      latencyMs: 0,
      dataSource: latestLiveRow?.data_source || 'OFFLINE_LOCAL_DB',
      keySource: 'OFFLINE_LOCAL_DB',
      cached: true,
      isLive: false,
      isStoredFallback: true,
      ageSeconds: latestLiveRow?.ts ? Number((Math.max(0, nowMs - latestLiveRow.ts) / 1000).toFixed(1)) : undefined,
      staleReason: 'OFFLINE_BUILD_MODE',
      dualSourceConfirmed: false,
      primaryProvider: 'DERIV_WS',
      primaryStatus: 'OFFLINE_MODE',
      activeProvider: 'OFFLINE_LOCAL_DB',
      fallbackActive: true,
      derivWsUrl: derivStatus.wsUrl,
      derivError: 'OFFLINE_BUILD_MODE is active',
      twelveDataConfigured: twelveInfo.configured,
      twelveDataOptional: true,
    };
  }

  let derivErr: string | null = null;
  if (forceRefresh) {
    try {
      const derivTick = await derivEngine.fetchLivePublicQuote(true);
      const quote: LiveGoldQuote = {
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
        keySource: derivEngine.getEffectiveToken() ? 'DERIV_API_TOKEN' : 'DERIV_PUBLIC_WS',
        cached: false,
        dualSourceConfirmed: true,
        isLive: true,
        isStoredFallback: false,
        ageSeconds: Number((Math.max(0, nowMs - Date.parse(derivTick.timestamp)) / 1000).toFixed(1)),
        staleReason: null,
        ...classifyGoldInstrument('Deriv WebSocket (frxXAUUSD)'),
      };
      return {
        ...quote,
        primaryProvider: 'DERIV_WS',
        primaryStatus: 'CONNECTED',
        activeProvider: 'Deriv WebSocket (frxXAUUSD)',
        fallbackActive: false,
        derivWsUrl: derivStatus.wsUrl,
        derivError: null,
        twelveDataConfigured: twelveInfo.configured,
        twelveDataOptional: true,
      };
    } catch (err) {
      derivErr = err instanceof Error ? err.message : 'Deriv WebSocket connection failed';
    }
  }

  // Fallback to dual-confirmed live feed (biquote.io + Yahoo GC=F)
  try {
    const liveQuote = await fetchFreeLiveGoldQuote(forceRefresh);
    const isDeriv = liveQuote.dataSource.startsWith('Deriv');
    return {
      ...liveQuote,
      primaryProvider: 'DERIV_WS',
      primaryStatus: isDeriv ? 'CONNECTED' : 'UNAVAILABLE_FALLBACK_ACTIVE',
      activeProvider: liveQuote.dataSource,
      fallbackActive: !isDeriv,
      derivWsUrl: derivStatus.wsUrl,
      derivError: isDeriv ? null : derivErr || derivEngine.getConnectionTelemetry().lastError || 'Deriv WebSocket unavailable',
      twelveDataConfigured: twelveInfo.configured,
      twelveDataOptional: true,
    };
  } catch (liveErr) {
    const stored = getStoredLatestGoldQuote(nowMs);
    const fallbackErr = liveErr instanceof Error ? liveErr.message : 'Live market quote unavailable';
    if (stored) {
      return {
        ...stored,
        isLive: false,
        isStoredFallback: true,
        staleReason: stored.staleReason || 'LIVE_FEED_UNAVAILABLE_USING_STORED_FALLBACK',
        primaryProvider: 'DERIV_WS',
        primaryStatus: 'DISCONNECTED',
        activeProvider: `${stored.dataSource} (STORED_FALLBACK)`,
        fallbackActive: true,
        derivWsUrl: derivStatus.wsUrl,
        derivError: derivErr || fallbackErr,
        twelveDataConfigured: twelveInfo.configured,
        twelveDataOptional: true,
      };
    }
    throw new Error(`UNIFIED_MARKET_QUOTE_UNAVAILABLE: Deriv=${derivErr || 'N/A'} | Fallback=${fallbackErr}`);
  }
}

/**
 * Single-source homogeneous OHLC bar loader across the entire institution.
 * Guarantees LIVE vs DEMO separation and prevents mixed-source indicator corruption.
 */
export function getUnifiedXauusdCandles(
  timeframe = 'M15',
  options?: {
    limit?: number;
    mode?: MarketDataMode;
    nowMs?: number;
  }
): UnifiedCandlesResult {
  const tf = normalizeUnifiedTimeframe(timeframe);
  const mode = options?.mode ?? 'LIVE';
  const limit = Math.max(10, Math.min(500, Math.floor(options?.limit ?? 240)));
  const nowMs = options?.nowMs ?? Date.now();

  const bars = fetchIsolatedMarketBars(tf, limit, {
    mode,
    consistentSourceOnly: true,
  });

  const seenTs = new Set<number>();
  let hasDuplicateTimestamps = false;
  let isMonotonic = true;
  let prevTs = -1;
  for (const b of bars) {
    if (seenTs.has(b.ts)) hasDuplicateTimestamps = true;
    seenTs.add(b.ts);
    if (b.ts <= prevTs) isMonotonic = false;
    prevTs = b.ts;
  }

  const latestBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const dataSource = latestBar ? latestBar.data_source : 'MARKET DATA UNAVAILABLE';
  const sourceFamily = latestBar ? getSourceFamily(dataSource) : 'UNKNOWN';
  const latestTs = latestBar ? latestBar.ts : null;
  const ageMs = latestTs !== null ? Math.max(0, nowMs - latestTs) : null;
  const ageSeconds = ageMs !== null ? Number((ageMs / 1000).toFixed(1)) : null;

  const marketHours = isGoldMarketClosedUtc(nowMs);
  const staleThresholdMinutes = getStaleThresholdMinutes(tf);
  const effectiveMaxAgeMinutes = marketHours.closed ? Math.max(staleThresholdMinutes, 72 * 60) : staleThresholdMinutes;
  const isStale =
    mode === 'LIVE'
      ? ageMs === null || ageMs > effectiveMaxAgeMinutes * 60_000
      : false;

  const instrument = classifyGoldInstrument(dataSource);

  return {
    symbol: 'XAUUSD',
    timeframe: tf,
    mode,
    available: bars.length > 0 && isMonotonic && !hasDuplicateTimestamps && (mode !== 'LIVE' || !isStale),
    bars,
    candleCount: bars.length,
    dataSource,
    sourceFamily,
    latestTs,
    latestTimestampUtc: latestTs !== null ? new Date(latestTs).toISOString() : null,
    ageSeconds,
    isStale,
    staleThresholdMinutes: effectiveMaxAgeMinutes,
    isLiveSource: mode === 'LIVE' && bars.length > 0 && !isStale,
    isMonotonic,
    hasDuplicateTimestamps,
    instrumentType: instrument.instrumentType,
    isFuturesProxy: instrument.isFuturesProxy,
    instrumentLabelEn: instrument.instrumentLabelEn,
    instrumentLabelAr: instrument.instrumentLabelAr,
  };
}

/**
 * Synchronizes M15 / H1 / H4 (or specified timeframes) cleanly from Deriv WS primary -> Yahoo GC=F fallback.
 */
export async function syncUnifiedXauusdTimeframes(options?: {
  timeframes?: SupportedGoldTimeframe[];
  count?: number;
}): Promise<{
  syncedAt: string;
  offlineMode: boolean;
  results: UnifiedTimeframeSyncOutcome[];
  allConnected: boolean;
  sourceConsistentAcrossCore: boolean;
}> {
  const timeframes = options?.timeframes && options.timeframes.length > 0 ? options.timeframes : CORE_TIMEFRAMES;
  const count = Math.min(500, Math.max(40, Math.floor(options?.count ?? 240)));

  if (isOfflineBuildMode()) {
    return {
      syncedAt: new Date().toISOString(),
      offlineMode: true,
      results: timeframes.map((tf) => ({
        timeframe: normalizeUnifiedTimeframe(tf),
        connected: false,
        candlesImported: 0,
        latestPrice: null,
        changePct: null,
        latencyMs: 0,
        dataSource: 'OFFLINE_BUILD_MODE',
        error: 'OFFLINE_BUILD_MODE is active',
      })),
      allConnected: false,
      sourceConsistentAcrossCore: true,
    };
  }

  const settled = await Promise.all(
    timeframes.map(async (rawTf): Promise<UnifiedTimeframeSyncOutcome> => {
      const tf = normalizeUnifiedTimeframe(rawTf);
      const res = await syncFreeGoldCandlesToDb(tf, count);
      return {
        timeframe: tf,
        connected: res.connected,
        candlesImported: res.candlesImported,
        latestPrice: res.latestPrice,
        changePct: res.changePct,
        latencyMs: res.latencyMs,
        dataSource: res.dataSource,
        error: res.error,
      };
    })
  );

  const allConnected = settled.every((r) => r.connected);
  if (!allConnected) {
    const failedTfs = settled.filter((r) => !r.connected).map((r) => `${r.timeframe}: ${r.error || 'failed'}`);
    try {
      createAlert(
        'Unified Market Sync Degraded',
        'HIGH',
        `تعذر تحديث بعض أطر XAUUSD الموحدة: ${failedTfs.join(' | ')}`,
        'MGR-001 / EMP-013',
        'مراقبة إعادة المحاولة التلقائية أو التحقق من اتصال المزود الخارجي.'
      );
    } catch {
      // Non-fatal in minimal contexts
    }
  }

  const coreFamilies = new Set(
    CORE_TIMEFRAMES.map((tf) => getUnifiedXauusdCandles(tf, { limit: 40, mode: 'LIVE' }).sourceFamily).filter((f) => f !== 'UNKNOWN')
  );

  return {
    syncedAt: new Date().toISOString(),
    offlineMode: false,
    results: settled,
    allConnected,
    sourceConsistentAcrossCore: coreFamilies.size === 1,
  };
}

/**
 * Full institutional health snapshot of the Drive / Unified XAUUSD Market Data Hub.
 */
export function getUnifiedMarketHealth(nowMs = Date.now()) {
  const derivStatus = derivEngine.getStatus();
  const derivTelemetry = derivEngine.getConnectionTelemetry();
  const storedQuote = getStoredLatestGoldQuote(nowMs);
  const twelveInfo = getTwelveDataKeyInfo();
  const offline = isOfflineBuildMode();

  const timeframes = {
    M15: getUnifiedXauusdCandles('M15', { limit: 240, mode: 'LIVE', nowMs }),
    H1: getUnifiedXauusdCandles('H1', { limit: 240, mode: 'LIVE', nowMs }),
    H4: getUnifiedXauusdCandles('H4', { limit: 240, mode: 'LIVE', nowMs }),
  };

  const activeFamilies = Array.from(
    new Set([timeframes.M15.sourceFamily, timeframes.H1.sourceFamily, timeframes.H4.sourceFamily].filter((f) => f !== 'UNKNOWN'))
  );
  const sourceConsistent = activeFamilies.length === 1;

  const quoteFresh =
    storedQuote !== null &&
    storedQuote.ageSeconds !== undefined &&
    storedQuote.ageSeconds <= MAX_LIVE_QUOTE_AGE_SECONDS;

  const allCoreCandlesReady =
    timeframes.M15.available &&
    timeframes.H1.available &&
    timeframes.H4.available &&
    timeframes.M15.candleCount >= 20 &&
    timeframes.H1.candleCount >= 20 &&
    timeframes.H4.candleCount >= 20;

  return {
    checkedAt: new Date(nowMs).toISOString(),
    offlineBuildMode: offline,
    primaryDriveSource: {
      provider: 'DERIV_WS',
      symbol: 'frxXAUUSD',
      wsUrl: derivStatus.wsUrl,
      tokenConfigured: derivStatus.configured,
      connected: derivTelemetry.lastSuccessAt !== null && derivTelemetry.consecutiveFailures === 0,
      status: offline
        ? 'OFFLINE_MODE'
        : derivTelemetry.consecutiveFailures === 0 && derivTelemetry.lastSuccessAt
          ? 'CONNECTED'
          : 'UNAVAILABLE_FALLBACK_ACTIVE',
      lastSuccessAt: derivTelemetry.lastSuccessAt,
      lastAttemptAt: derivTelemetry.lastAttemptAt,
      lastLatencyMs: derivTelemetry.lastLatencyMs,
      lastError: derivTelemetry.lastError,
      consecutiveFailures: derivTelemetry.consecutiveFailures,
      retryCountLastAttempt: derivTelemetry.retryCountLastAttempt,
    },
    unifiedFeed: {
      operational: !offline && allCoreCandlesReady && sourceConsistent && storedQuote !== null,
      fallbackActive: !(derivTelemetry.consecutiveFailures === 0 && derivTelemetry.lastSuccessAt !== null),
      activeQuoteSource: storedQuote?.dataSource ?? 'UNAVAILABLE',
      activeCandleSource: timeframes.M15.dataSource,
      sourceConsistentAcrossM15H1H4: sourceConsistent,
      activeSourceFamilies: activeFamilies,
      latestQuote: storedQuote
        ? {
            bid: storedQuote.bid,
            ask: storedQuote.ask,
            mid: storedQuote.mid,
            spread: storedQuote.spread,
            timestamp: storedQuote.timestamp,
            ageSeconds: storedQuote.ageSeconds,
            fresh: quoteFresh,
            dualSourceConfirmed: Boolean(storedQuote.dualSourceConfirmed),
            dataSource: storedQuote.dataSource,
          }
        : null,
    },
    timeframes: {
      M15: {
        available: timeframes.M15.available,
        candleCount: timeframes.M15.candleCount,
        dataSource: timeframes.M15.dataSource,
        latestTimestampUtc: timeframes.M15.latestTimestampUtc,
        ageSeconds: timeframes.M15.ageSeconds,
        isStale: timeframes.M15.isStale,
        isMonotonic: timeframes.M15.isMonotonic,
        hasDuplicateTimestamps: timeframes.M15.hasDuplicateTimestamps,
      },
      H1: {
        available: timeframes.H1.available,
        candleCount: timeframes.H1.candleCount,
        dataSource: timeframes.H1.dataSource,
        latestTimestampUtc: timeframes.H1.latestTimestampUtc,
        ageSeconds: timeframes.H1.ageSeconds,
        isStale: timeframes.H1.isStale,
        isMonotonic: timeframes.H1.isMonotonic,
        hasDuplicateTimestamps: timeframes.H1.hasDuplicateTimestamps,
      },
      H4: {
        available: timeframes.H4.available,
        candleCount: timeframes.H4.candleCount,
        dataSource: timeframes.H4.dataSource,
        latestTimestampUtc: timeframes.H4.latestTimestampUtc,
        ageSeconds: timeframes.H4.ageSeconds,
        isStale: timeframes.H4.isStale,
        isMonotonic: timeframes.H4.isMonotonic,
        hasDuplicateTimestamps: timeframes.H4.hasDuplicateTimestamps,
      },
    },
    optionalTwelveData: {
      configured: twelveInfo.configured,
      envVar: twelveInfo.envVar,
      requiredForInstitutionalOperation: false,
      note: 'TWELVE_DATA_API_KEY is optional; unified Drive / Free XAUUSD feed serves all 20 institutional units without blocking.',
    },
  };
}

/**
 * Keeps live XAUUSD quotes and M15/H1/H4 candles fresh continuously in background
 * without interfering with Vitest test runs.
 */
export function startUnifiedMarketAutoRefresh(intervalMs = 60_000): void {
  if (process.env.VITEST || autoRefreshTimer) return;

  const runTick = async () => {
    if (autoRefreshInFlight || isOfflineBuildMode()) return;
    autoRefreshInFlight = true;
    try {
      await getUnifiedXauusdQuote({ forceRefresh: true }).catch(() => null);
      const now = Date.now();
      const m15 = getUnifiedXauusdCandles('M15', { limit: 40, mode: 'LIVE', nowMs: now });
      const m15AgeMs = m15.latestTs !== null ? now - m15.latestTs : Infinity;
      const needsCandleRefresh =
        !m15.available ||
        m15.candleCount < 60 ||
        m15AgeMs > EXPECTED_TF_MS.M15 ||
        now - lastAutoSyncTimeframesMs >= 5 * 60_000;

      if (needsCandleRefresh) {
        await syncUnifiedXauusdTimeframes({ timeframes: ['M15', 'H1', 'H4'], count: 240 });
        lastAutoSyncTimeframesMs = Date.now();
      }
    } catch (err) {
      addSystemEvent(
        'UNIFIED_MARKET_HUB',
        'WARNING',
        'تذبذب مؤقت في التحديث التلقائي لبيانات السوق الموحدة',
        err instanceof Error ? err.message : String(err),
        'SYSTEM'
      );
    } finally {
      autoRefreshInFlight = false;
    }
  };

  autoRefreshTimer = setInterval(runTick, Math.max(15_000, intervalMs));
  autoRefreshTimer.unref?.();
}

export function stopUnifiedMarketAutoRefresh(): void {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}
