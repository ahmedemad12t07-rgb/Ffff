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
}

const YAHOO_TF_MAP: Record<SupportedGoldTimeframe, { interval: string; range: string; seconds: number }> = {
  M5: { interval: '5m', range: '5d', seconds: 300 },
  M15: { interval: '15m', range: '5d', seconds: 900 },
  M30: { interval: '30m', range: '1mo', seconds: 1800 },
  H1: { interval: '60m', range: '1mo', seconds: 3600 },
  H4: { interval: '1h', range: '3mo', seconds: 14400 },
  D1: { interval: '1d', range: '1y', seconds: 86400 },
};

const DEFAULT_HALF_SPREAD_BID = 0.17;
const DEFAULT_HALF_SPREAD_ASK = 0.18;
const QUOTE_CACHE_TTL_MS = 8000;

let cachedQuote: LiveGoldQuote | null = null;
let cachedQuoteAtMs = 0;
let pendingQuotePromise: Promise<LiveGoldQuote> | null = null;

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

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'CONNECTED_LIVE',
           last_verification = ?,
           required_setup = ?,
           origin_tag = 'IMPORTED_HISTORICAL',
           updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(now, `متصل حي مجاناً عبر ${providerLabel}.`, now);

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'CONNECTED_LIVE',
           last_successful_retrieval = ?,
           validation_evidence = ?,
           required_env_var = 'NONE_FREE_FEED',
           updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(now, `Connected live to free ${providerLabel} (${latencyMs}ms).`, now);
  } catch {
    // Non-fatal in minimal test setups
  }
}

function persistQuoteToDb(quote: LiveGoldQuote): void {
  try {
    const parsedTs = Date.parse(quote.timestamp);
    const epochMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();
    const bucketMs = Math.floor(epochMs / (15 * 60 * 1000)) * (15 * 60 * 1000);
    db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, 1, ?, ?, 0)
       ON CONFLICT(symbol, timeframe, ts, data_source) DO UPDATE SET
         high = MAX(high, excluded.high),
         low = MIN(low, excluded.low),
         close = excluded.close,
         spread = excluded.spread,
         is_demo = 0`
    ).run(
      bucketMs,
      quote.open ?? quote.mid,
      Math.max(quote.high ?? quote.mid, quote.ask, quote.mid),
      Math.min(quote.low ?? quote.mid, quote.bid, quote.mid),
      quote.mid,
      quote.spread,
      quote.dataSource
    );

    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'SYSTEM', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(JSON.stringify(quote), new Date().toISOString());
  } catch {
    // Non-fatal
  }
}

export function getStoredLatestGoldQuote(): LiveGoldQuote | null {
  if (cachedQuote) return cachedQuote;
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'latest_xauusd_quote'`)
      .get() as { value_json: string } | undefined;
    if (row?.value_json) {
      return JSON.parse(row.value_json) as LiveGoldQuote;
    }
  } catch {
    // Ignore parse error
  }

  try {
    const bar = db
      .prepare(`SELECT close, open, high, low, ts, data_source FROM market_data WHERE symbol = 'XAUUSD' ORDER BY ts DESC LIMIT 1`)
      .get() as { close: number; open: number; high: number; low: number; ts: number; data_source: string } | undefined;
    if (bar && Number.isFinite(bar.close)) {
      const mid = round2(bar.close);
      return {
        symbol: 'XAUUSD',
        bid: round2(mid - DEFAULT_HALF_SPREAD_BID),
        ask: round2(mid + DEFAULT_HALF_SPREAD_ASK),
        mid,
        spread: round2(DEFAULT_HALF_SPREAD_BID + DEFAULT_HALF_SPREAD_ASK),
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
        keySource: 'FREE_MARKET_FEED',
        cached: true,
      };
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

  const res = await fetch(endpoint, {
    signal: controller.signal,
    headers: {
      'User-Agent': 'SupremeGoldInstitution/3.0',
      Accept: 'application/json',
    },
  });
  clearTimeout(timer);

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
  const mid = Number.isFinite(rawMid) && rawMid > 0 ? round2(rawMid) : Number.isFinite(rawBid) && rawBid > 0 ? round2(rawBid + DEFAULT_HALF_SPREAD_BID) : 0;
  if (!Number.isFinite(mid) || mid <= 0) {
    throw new Error('سعر biquote.io غير صالح.');
  }
  const bid = Number.isFinite(rawBid) && rawBid > 0 ? round2(rawBid) : round2(mid - DEFAULT_HALF_SPREAD_BID);
  const ask = Number.isFinite(rawAsk) && rawAsk > 0 ? round2(rawAsk) : round2(mid + DEFAULT_HALF_SPREAD_ASK);
  const spread = round2(Math.max(0.05, ask - bid));
  const changePct = Number.isFinite(Number(payload.dayDiffPercent)) ? round2(Number(payload.dayDiffPercent)) : null;

  return {
    symbol: 'XAUUSD',
    bid,
    ask,
    mid,
    spread,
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
  const res = await fetch(endpoint, {
    signal: controller.signal,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; SupremeGoldInstitution/3.0)',
      Accept: 'application/json',
    },
  });
  clearTimeout(timer);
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
    return { ...cachedQuote, cached: true };
  }
  if (pendingQuotePromise) {
    return pendingQuotePromise;
  }

  const runFetch = async (): Promise<LiveGoldQuote> => {
    // 1. Primary: Deriv WebSocket (frxXAUUSD)
    try {
      const derivTick = await derivEngine.fetchLivePublicQuote(true);
      const hasToken = Boolean(derivEngine.getEffectiveToken());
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
        keySource: hasToken ? 'DERIV_API_TOKEN' : 'DERIV_PUBLIC_WS',
        cached: false,
      };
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

    let quote: LiveGoldQuote;
    if (bq) {
      const prevClose = yf?.previousClose ?? null;
      const change = prevClose !== null ? round2(bq.mid - prevClose) : null;
      const changePct =
        bq.changePct !== null
          ? bq.changePct
          : prevClose && prevClose > 0
            ? round2(((bq.mid - prevClose) / prevClose) * 100)
            : null;
      quote = {
        ...bq,
        open: yf?.candles[yf.candles.length - 1]?.open ?? null,
        high: bq.high ?? yf?.candles[yf.candles.length - 1]?.high ?? null,
        low: bq.low ?? yf?.candles[yf.candles.length - 1]?.low ?? null,
        previousClose: prevClose,
        change,
        changePct,
        dataSource: yf ? 'Yahoo Finance (GC=F) + biquote.io' : 'biquote.io (XAUUSD)',
        keySource: yf ? 'YAHOO_BIQUOTE_FREE' : 'BIQUOTE_FREE_SPOT',
      };
    } else {
      const yfData = yf!;
      const lastBar = yfData.candles[yfData.candles.length - 1];
      const mid = yfData.latestPrice;
      const bid = round2(mid - DEFAULT_HALF_SPREAD_BID);
      const ask = round2(mid + DEFAULT_HALF_SPREAD_ASK);
      quote = {
        symbol: 'XAUUSD',
        bid,
        ask,
        mid,
        spread: round2(ask - bid),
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
      };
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
    const derivRes = await derivEngine.fetchLiveCandles(tf, safeCount, true);
    return {
      candles: derivRes.candles.map((c) => ({ ...c, isClosed: true })),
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
    dataSource: 'Yahoo Finance (GC=F) + biquote.io',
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
      for (const c of candles) {
        insertBar.run(tf, c.ts, c.open, c.high, c.low, c.close, c.volume, fetched.dataSource);
      }
    });
    tx();

    const latestBar = candles[candles.length - 1];
    const firstBar = candles[0];
    const latestPrice = liveSpot?.mid ?? latestBar.close;
    const changePct =
      liveSpot?.changePct ??
      (firstBar.open > 0 ? round2(((latestPrice - firstBar.open) / firstBar.open) * 100) : 0);

    markFreeMarketConnectivityHealthy(
      fetched.latencyMs,
      fetched.dataSource,
      `Synced ${candles.length} ${tf} candles via ${fetched.dataSource}`
    );

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE agents SET status = 'ACTIVE', last_updated = ?, last_task = ? WHERE id IN ('MGR-001', 'EMP-001', 'EMP-002', 'EMP-003')`
    ).run(now, `مزامنة بيانات XAUUSD (${tf}) عبر ${fetched.dataSource}`);

    return {
      connected: true,
      timeframe: tf,
      candlesImported: candles.length,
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
