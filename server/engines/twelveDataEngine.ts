import { appendAuditLog, createAlert, db } from '../db.ts';
import { isOfflineBuildMode, setOfflineBuildMode } from '../offlineMode.ts';
import { validateExternalFeedUrl } from './marketEngine.ts';

export interface TwelveDataCandle {
  ts: number;
  timestamp_utc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isClosed: boolean;
}

export interface TwelveDataLiveQuote {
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
  dataSource: 'Twelve Data (XAU/USD)';
  keySource: 'TWELVE_DATA_API_KEY' | 'INSTITUTIONAL_API_KEY';
  cached: boolean;
}

const TWELVEDATA_INTERVAL_MAP: Record<string, { interval: string; seconds: number }> = {
  M5: { interval: '5min', seconds: 300 },
  M15: { interval: '15min', seconds: 900 },
  M30: { interval: '30min', seconds: 1800 },
  H1: { interval: '1h', seconds: 3600 },
  H4: { interval: '4h', seconds: 14400 },
  D1: { interval: '1day', seconds: 86400 },
};

const DEFAULT_XAUUSD_HALF_SPREAD_BID = 0.17;
const DEFAULT_XAUUSD_HALF_SPREAD_ASK = 0.18;
const QUOTE_CACHE_TTL_MS = 8000;

let cachedQuote: TwelveDataLiveQuote | null = null;
let cachedQuoteAtMs = 0;
let pendingQuotePromise: Promise<TwelveDataLiveQuote> | null = null;

function isPlaceholderKey(val: string): boolean {
  const norm = val.trim().toLowerCase();
  return (
    norm.length === 0 ||
    norm === 'my_institutional_api_key' ||
    norm === 'my_twelve_data_api_key' ||
    norm === 'your_api_key' ||
    norm === 'demo'
  );
}

/**
 * Priority: TWELVE_DATA_API_KEY (primary user secret) -> INSTITUTIONAL_API_KEY (fallback).
 */
export function getTwelveDataKeyInfo(): {
  configured: boolean;
  envVar: 'TWELVE_DATA_API_KEY' | 'INSTITUTIONAL_API_KEY' | null;
  apiKey: string;
} {
  const tdKey = process.env.TWELVE_DATA_API_KEY?.trim() || '';
  if (!isPlaceholderKey(tdKey)) {
    return { configured: true, envVar: 'TWELVE_DATA_API_KEY', apiKey: tdKey };
  }
  const institutional = process.env.INSTITUTIONAL_API_KEY?.trim() || '';
  if (!isPlaceholderKey(institutional)) {
    return { configured: true, envVar: 'INSTITUTIONAL_API_KEY', apiKey: institutional };
  }
  return { configured: false, envVar: null, apiKey: '' };
}

function parseTwelveDataUtc(datetimeStr: string): number {
  const normalized = datetimeStr.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return Date.parse(`${normalized}T00:00:00Z`);
  }
  const isoCandidate = normalized.includes('T') ? normalized : normalized.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoCandidate) ? isoCandidate : `${isoCandidate}Z`;
  return Date.parse(withZone);
}

function activateOnlineModeFromTwelveData(latencyMs: number, reason: string, keySource: string): void {
  const now = new Date().toISOString();
  try {
    if (isOfflineBuildMode()) {
      setOfflineBuildMode(false, 'TWELVE_DATA_AUTO_ONLINE');
      appendAuditLog('SYSTEM', 'SYSTEM', 'AUTO_EXIT_OFFLINE_MODE', 'institution_settings', 'OFFLINE_BUILD_MODE', {
        reason,
        provider: 'Twelve Data (XAU/USD)',
        keySource,
        latencyMs,
      });
    }

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED',
           last_successful_check = ?,
           last_error = NULL,
           latency_ms = ?,
           data_freshness = 'LIVE_SYNCED',
           health_status = 'HEALTHY',
           updated_at = ?
       WHERE service_key IN ('market_data_api', 'historical_data_api')`
    ).run(now, latencyMs, now);

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'CONNECTED_LIVE',
           last_verification = ?,
           required_setup = ?,
           origin_tag = 'IMPORTED_HISTORICAL',
           updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(now, `متصل حي بـ Twelve Data (XAU/USD) عبر ${keySource}.`, now);

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'CONNECTED_LIVE',
           last_successful_retrieval = ?,
           validation_evidence = ?,
           required_env_var = ?,
           updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(now, `Connected live to Twelve Data XAU/USD (${latencyMs}ms) via ${keySource}.`, keySource, now);
  } catch {
    // Non-fatal in minimal test environments
  }
}

function persistQuoteTickToDb(quote: TwelveDataLiveQuote): void {
  try {
    const parsedTs = Date.parse(quote.timestamp);
    const epochMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();
    const bucketMs = Math.floor(epochMs / (15 * 60 * 1000)) * (15 * 60 * 1000);
    db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, 1, ?, 'Twelve Data (XAU/USD)', 0)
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
      quote.spread
    );

    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'TWELVE_DATA_ENGINE', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(JSON.stringify(quote), new Date().toISOString());
  } catch {
    // Best-effort database upsert
  }
}

/**
 * Fetches real-time XAU/USD spot quote directly from Twelve Data using TWELVE_DATA_API_KEY.
 * Automatically transitions the institution out of OFFLINE_MODE upon success.
 */
export async function fetchTwelveDataLiveQuote(force = false): Promise<TwelveDataLiveQuote> {
  if (!force && cachedQuote && Date.now() - cachedQuoteAtMs < QUOTE_CACHE_TTL_MS) {
    return { ...cachedQuote, cached: true };
  }

  if (!force && pendingQuotePromise) {
    return pendingQuotePromise;
  }

  const keyInfo = getTwelveDataKeyInfo();
  if (!keyInfo.configured || !keyInfo.envVar) {
    throw new Error('متغير TWELVE_DATA_API_KEY غير مهيأ في متغيرات البيئة/الأسرار لجلب سعر XAU/USD.');
  }

  const runFetch = async (): Promise<TwelveDataLiveQuote> => {
    const start = Date.now();
    const quoteUrl = new URL('https://api.twelvedata.com/quote');
    quoteUrl.searchParams.set('symbol', 'XAU/USD');
    quoteUrl.searchParams.set('apikey', keyInfo.apiKey);
    validateExternalFeedUrl(quoteUrl.toString());

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);
    let response: Response;
    try {
      response = await fetch(quoteUrl.toString(), {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'SupremeGoldInstitution/3.0',
        },
      });
    } finally {
      clearTimeout(timeout);
    }

    const payload = (await response.json()) as {
      status?: string;
      code?: number;
      message?: string;
      symbol?: string;
      datetime?: string;
      timestamp?: number;
      open?: string | number;
      high?: string | number;
      low?: string | number;
      close?: string | number;
      previous_close?: string | number;
      change?: string | number;
      percent_change?: string | number;
    };

    let mid = Number(payload.close);

    // Fallback to /price endpoint if /quote didn't return close cleanly
    if (!response.ok || payload.status === 'error' || !Number.isFinite(mid) || mid <= 0) {
      const priceUrl = new URL('https://api.twelvedata.com/price');
      priceUrl.searchParams.set('symbol', 'XAU/USD');
      priceUrl.searchParams.set('apikey', keyInfo.apiKey);
      validateExternalFeedUrl(priceUrl.toString());

      const pCtrl = new AbortController();
      const pTimer = setTimeout(() => pCtrl.abort(), 8000);
      let pRes: Response;
      try {
        pRes = await fetch(priceUrl.toString(), {
          signal: pCtrl.signal,
          headers: { Accept: 'application/json', 'User-Agent': 'SupremeGoldInstitution/3.0' },
        });
      } finally {
        clearTimeout(pTimer);
      }
      const pJson = (await pRes.json()) as { status?: string; message?: string; price?: string | number };
      const pVal = Number(pJson.price);
      if (!pRes.ok || pJson.status === 'error' || !Number.isFinite(pVal) || pVal <= 0) {
        throw new Error(pJson.message || payload.message || `Twelve Data HTTP ${response.status}`);
      }
      mid = pVal;
    }

    const latencyMs = Date.now() - start;
    const bid = Number((mid - DEFAULT_XAUUSD_HALF_SPREAD_BID).toFixed(2));
    const ask = Number((mid + DEFAULT_XAUUSD_HALF_SPREAD_ASK).toFixed(2));
    const spread = Number((ask - bid).toFixed(2));
    const prevClose = payload.previous_close !== undefined ? Number(payload.previous_close) : null;
    const rawChangePct = payload.percent_change !== undefined ? Number(payload.percent_change) : null;
    const rawChange = payload.change !== undefined ? Number(payload.change) : null;

    let isoTs = new Date().toISOString();
    if (typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp) && payload.timestamp > 0) {
      isoTs = new Date(payload.timestamp * 1000).toISOString();
    } else if (payload.datetime) {
      const parsed = parseTwelveDataUtc(payload.datetime);
      if (Number.isFinite(parsed)) {
        isoTs = new Date(parsed).toISOString();
      }
    }

    const liveQuote: TwelveDataLiveQuote = {
      symbol: 'XAUUSD',
      bid,
      ask,
      mid: Number(mid.toFixed(2)),
      spread,
      last: Number(mid.toFixed(2)),
      open: Number.isFinite(Number(payload.open)) ? Number(Number(payload.open).toFixed(2)) : null,
      high: Number.isFinite(Number(payload.high)) ? Number(Number(payload.high).toFixed(2)) : null,
      low: Number.isFinite(Number(payload.low)) ? Number(Number(payload.low).toFixed(2)) : null,
      previousClose: prevClose !== null && Number.isFinite(prevClose) ? Number(prevClose.toFixed(2)) : null,
      change: rawChange !== null && Number.isFinite(rawChange) ? Number(rawChange.toFixed(2)) : null,
      changePct: rawChangePct !== null && Number.isFinite(rawChangePct) ? Number(rawChangePct.toFixed(2)) : null,
      timestamp: isoTs,
      latencyMs,
      dataSource: 'Twelve Data (XAU/USD)',
      keySource: keyInfo.envVar!,
      cached: false,
    };

    cachedQuote = liveQuote;
    cachedQuoteAtMs = Date.now();

    activateOnlineModeFromTwelveData(latencyMs, 'Live XAU/USD quote fetched from Twelve Data', keyInfo.envVar!);
    persistQuoteTickToDb(liveQuote);

    return liveQuote;
  };

  const promise = runFetch();
  pendingQuotePromise = promise;
  try {
    return await promise;
  } finally {
    if (pendingQuotePromise === promise) {
      pendingQuotePromise = null;
    }
  }
}

export function getStoredLatestGoldQuote(): TwelveDataLiveQuote | null {
  if (cachedQuote) return cachedQuote;
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'latest_xauusd_quote'`)
      .get() as { value_json: string } | undefined;
    if (row?.value_json) {
      return JSON.parse(row.value_json) as TwelveDataLiveQuote;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function fetchTwelveDataGoldCandles(
  timeframe = 'M15',
  outputsize = 180,
  options?: { respectOfflineMode?: boolean }
): Promise<{
  candles: TwelveDataCandle[];
  latencyMs: number;
  interval: string;
  symbol: string;
  keySource: 'TWELVE_DATA_API_KEY' | 'INSTITUTIONAL_API_KEY';
}> {
  const keyInfo = getTwelveDataKeyInfo();
  if (options?.respectOfflineMode && isOfflineBuildMode()) {
    throw new Error('OFFLINE_BUILD_MODE_ACTIVE: تم إيقاف الطلبات الخارجية إلى Twelve Data مؤقتاً أثناء وضع التطوير غير المتصل.');
  }
  if (!keyInfo.configured || !keyInfo.envVar) {
    throw new Error('متغير TWELVE_DATA_API_KEY غير مهيأ في بيئة الخادم لجلب بيانات Twelve Data.');
  }

  const tfKey = timeframe.toUpperCase();
  const tfCfg = TWELVEDATA_INTERVAL_MAP[tfKey] ?? TWELVEDATA_INTERVAL_MAP.M15;
  const clampedCount = Math.min(5000, Math.max(5, Math.floor(Number(outputsize) || 180)));

  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', 'XAU/USD');
  url.searchParams.set('interval', tfCfg.interval);
  url.searchParams.set('outputsize', String(clampedCount));
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('order', 'ASC');
  url.searchParams.set('apikey', keyInfo.apiKey);

  validateExternalFeedUrl(url.toString());

  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SupremeGoldInstitution/3.0',
      },
    });
  } finally {
    clearTimeout(timeout);
  }

  const latencyMs = Date.now() - start;
  const payload = (await response.json()) as {
    status?: string;
    code?: number;
    message?: string;
    meta?: { symbol?: string; interval?: string };
    values?: Array<{
      datetime?: string;
      open?: string | number;
      high?: string | number;
      low?: string | number;
      close?: string | number;
      volume?: string | number;
    }>;
  };

  if (!response.ok || payload.status === 'error') {
    throw new Error(payload.message || `Twelve Data HTTP ${response.status}`);
  }

  if (!Array.isArray(payload.values) || payload.values.length === 0) {
    throw new Error('لم يرجع Twelve Data أي شموع تاريخية صالحة لـ XAU/USD.');
  }

  const bars: TwelveDataCandle[] = [];
  for (const row of payload.values) {
    if (!row.datetime) continue;
    const ts = parseTwelveDataUtc(row.datetime);
    const o = Number(row.open);
    const h = Number(row.high);
    const l = Number(row.low);
    const c = Number(row.close);
    const v = row.volume !== undefined && row.volume !== null ? Number(row.volume) : 0;

    if (!Number.isFinite(ts) || ![o, h, l, c].every(Number.isFinite)) {
      continue;
    }

    bars.push({
      ts,
      timestamp_utc: new Date(ts).toISOString(),
      open: Number(o.toFixed(2)),
      high: Number(h.toFixed(2)),
      low: Number(l.toFixed(2)),
      close: Number(c.toFixed(2)),
      volume: Number.isFinite(v) ? v : 0,
      isClosed: true,
    });
  }

  bars.sort((a, b) => a.ts - b.ts);
  if (bars.length === 0) {
    throw new Error('تعذر تحليل قيم OHLC العائدة من Twelve Data.');
  }

  return {
    candles: bars,
    latencyMs,
    interval: tfCfg.interval,
    symbol: payload.meta?.symbol || 'XAU/USD',
    keySource: keyInfo.envVar,
  };
}

export async function syncTwelveDataHistoricalToMarketDb(
  timeframe = 'M15',
  outputsize = 180
): Promise<{
  connected: boolean;
  dataSource: string;
  candlesImported: number;
  latestPrice: number | null;
  changePct: number | null;
  latencyMs: number;
  keySource: string | null;
  offlineBuildMode?: boolean;
  error?: string;
}> {
  const start = Date.now();
  const keyInfo = getTwelveDataKeyInfo();
  const now = new Date().toISOString();

  if (!keyInfo.configured) {
    if (isOfflineBuildMode()) {
      const localBar = db
        .prepare(`SELECT close FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts DESC LIMIT 1`)
        .get(timeframe.toUpperCase()) as { close: number } | undefined;
      return {
        connected: false,
        dataSource: 'LOCAL_OFFLINE_BUILD_MODE',
        candlesImported: 0,
        latestPrice: localBar?.close ?? null,
        changePct: null,
        latencyMs: 0,
        keySource: null,
        offlineBuildMode: true,
        error: 'وضع التطوير غير المتصل مفعّل ومفتاح TWELVE_DATA_API_KEY غير مهيأ.',
      };
    }

    const msg = 'متغير TWELVE_DATA_API_KEY غير مهيأ (اختياري — تغذية XAUUSD الموحدة نشطة بدونه).';
    const unifiedActive = db
      .prepare(
        `SELECT 1 FROM connectivity_checks
         WHERE service_key IN ('market_data_api', 'historical_data_api')
           AND connection_status = 'CONNECTED'
         LIMIT 1`
      )
      .get();

    if (!unifiedActive) {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'NOT_CONFIGURED', last_error = ?, latency_ms = ?, data_freshness = 'UNCONFIGURED', health_status = 'UNCONFIGURED', updated_at = ?
         WHERE service_key = 'historical_data_api'`
      ).run(msg, Date.now() - start, now);
    }

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = ?, required_setup = ?, updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(
      unifiedActive ? 'OPTIONAL_STANDBY' : 'PENDING',
      'TWELVE_DATA_API_KEY اختياري — المصدر الموحّد Drive / Free XAUUSD نشط بدون قيود.',
      now
    );

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = ?, validation_evidence = ?, updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(
      unifiedActive ? 'OPTIONAL_STANDBY' : 'NOT_CONNECTED',
      'Optional key TWELVE_DATA_API_KEY is unset; unified Drive / Free XAUUSD feed handles institutional data.',
      now
    );

    return {
      connected: false,
      dataSource: 'TWELVE_DATA_UNCONFIGURED',
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      latencyMs: Date.now() - start,
      keySource: null,
      error: msg,
    };
  }

  try {
    const res = await fetchTwelveDataGoldCandles(timeframe, outputsize);
    const tfNorm = timeframe.toUpperCase();

    const insertBar = db.prepare(
      `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, 'Twelve Data (XAU/USD)', 0)`
    );

    const spread = Number((DEFAULT_XAUUSD_HALF_SPREAD_BID + DEFAULT_XAUUSD_HALF_SPREAD_ASK).toFixed(2));
    const tx = db.transaction(() => {
      for (const b of res.candles) {
        insertBar.run(tfNorm, b.ts, b.open, b.high, b.low, b.close, b.volume, spread);
      }
    });
    tx();

    // Automatically bring institution out of OFFLINE_MODE and mark connectivity CONNECTED
    activateOnlineModeFromTwelveData(res.latencyMs, `Twelve Data ${tfNorm} historical sync succeeded`, res.keySource);

    // Historical candle sync updates market_data & connectivity_checks without overwriting specialist analysis telemetry.

    const latest = res.candles[res.candles.length - 1];
    const first = res.candles[0];
    const changePct = first.open > 0 ? Number((((latest.close - first.open) / first.open) * 100).toFixed(2)) : 0;

    return {
      connected: true,
      dataSource: 'Twelve Data (XAU/USD)',
      candlesImported: res.candles.length,
      latestPrice: latest.close,
      changePct,
      latencyMs: res.latencyMs,
      keySource: res.keySource,
      offlineBuildMode: false,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const message = err instanceof Error ? err.message : 'تعذر جلب البيانات التاريخية من Twelve Data';
    const failNow = new Date().toISOString();

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'DISCONNECTED', last_error = ?, latency_ms = ?, data_freshness = 'UNAVAILABLE', health_status = 'OFFLINE', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(message, latencyMs, failNow);

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'ERROR', last_verification = ?, required_setup = ?, updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(failNow, `فشل الاتصال بـ Twelve Data: ${message}`, failNow);

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'CONNECTION_ERROR', validation_evidence = ?, updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(`Twelve Data probe failed: ${message}`, failNow);

    createAlert(
      'Historical Data Disconnection',
      'HIGH',
      `تعذر جلب بيانات XAUUSD التاريخية من Twelve Data: ${message}`,
      'MGR-001 / EMP-003 / EMP-004',
      'التحقق من صلاحية TWELVE_DATA_API_KEY وحالة الشبكة الخارجية.'
    );

    return {
      connected: false,
      dataSource: 'TWELVE_DATA_UNAVAILABLE',
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      latencyMs,
      keySource: keyInfo.envVar,
      offlineBuildMode: isOfflineBuildMode(),
      error: message,
    };
  }
}

export async function probeTwelveDataConnection(): Promise<{
  connected: boolean;
  configured: boolean;
  keySource: string | null;
  latencyMs: number;
  latestClose: number | null;
  offlineBuildMode: boolean;
  message: string;
}> {
  const keyInfo = getTwelveDataKeyInfo();
  const now = new Date().toISOString();

  if (!keyInfo.configured) {
    if (isOfflineBuildMode()) {
      const localBar = db
        .prepare(`SELECT close FROM market_data WHERE symbol = 'XAUUSD' ORDER BY ts DESC LIMIT 1`)
        .get() as { close: number } | undefined;
      return {
        connected: false,
        configured: false,
        keySource: null,
        latencyMs: 0,
        latestClose: localBar?.close ?? null,
        offlineBuildMode: true,
        message: 'وضع التطوير غير المتصل مفعّل ولم يتم العثور على TWELVE_DATA_API_KEY.',
      };
    }

    const msg = 'TWELVE_DATA_API_KEY غير مهيأ (اختياري — التغذية الموحدة تعمل بدونه).';
    const unifiedActive = db
      .prepare(
        `SELECT 1 FROM connectivity_checks
         WHERE service_key IN ('market_data_api', 'historical_data_api')
           AND connection_status = 'CONNECTED'
         LIMIT 1`
      )
      .get();

    if (!unifiedActive) {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'NOT_CONFIGURED', last_error = ?, data_freshness = 'UNCONFIGURED', health_status = 'UNCONFIGURED', updated_at = ?
         WHERE service_key = 'historical_data_api'`
      ).run(msg, now);
    }
    db.prepare(
      `UPDATE emp003_market_sources SET connection_status = ?, required_setup = ?, updated_at = ? WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(unifiedActive ? 'OPTIONAL_STANDBY' : 'PENDING', msg, now);
    db.prepare(
      `UPDATE emp004_sources SET connection_status = ?, validation_evidence = ?, updated_at = ? WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(
      unifiedActive ? 'OPTIONAL_STANDBY' : 'NOT_CONNECTED',
      'Optional key TWELVE_DATA_API_KEY is unset; unified Drive / Free XAUUSD feed handles institutional data.',
      now
    );

    return {
      connected: false,
      configured: false,
      keySource: null,
      latencyMs: 0,
      latestClose: null,
      offlineBuildMode: isOfflineBuildMode(),
      message: msg,
    };
  }

  try {
    const quote = await fetchTwelveDataLiveQuote(true);
    return {
      connected: true,
      configured: true,
      keySource: quote.keySource,
      latencyMs: quote.latencyMs,
      latestClose: quote.mid,
      offlineBuildMode: false,
      message: `متصل حي بـ Twelve Data (XAU/USD) · Bid $${quote.bid} / Ask $${quote.ask}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل التحقق من Twelve Data';
    const failNow = new Date().toISOString();
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'DISCONNECTED', last_error = ?, data_freshness = 'UNAVAILABLE', health_status = 'OFFLINE', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(msg, failNow);
    db.prepare(
      `UPDATE emp003_market_sources SET connection_status = 'ERROR', last_verification = ?, required_setup = ?, updated_at = ? WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(failNow, `فشل الاتصال بـ Twelve Data: ${msg}`, failNow);
    db.prepare(
      `UPDATE emp004_sources SET connection_status = 'CONNECTION_ERROR', validation_evidence = ?, updated_at = ? WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(`Twelve Data probe failed: ${msg}`, failNow);

    return {
      connected: false,
      configured: true,
      keySource: keyInfo.envVar,
      latencyMs: 0,
      latestClose: null,
      offlineBuildMode: isOfflineBuildMode(),
      message: msg,
    };
  }
}
