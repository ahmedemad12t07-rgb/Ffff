import { createAlert, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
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

const TWELVEDATA_INTERVAL_MAP: Record<string, { interval: string; seconds: number }> = {
  M5: { interval: '5min', seconds: 300 },
  M15: { interval: '15min', seconds: 900 },
  M30: { interval: '30min', seconds: 1800 },
  H1: { interval: '1h', seconds: 3600 },
  H4: { interval: '4h', seconds: 14400 },
  D1: { interval: '1day', seconds: 86400 },
};

export function getTwelveDataKeyInfo(): {
  configured: boolean;
  envVar: 'INSTITUTIONAL_API_KEY' | 'TWELVE_DATA_API_KEY' | null;
  apiKey: string;
} {
  const institutional = process.env.INSTITUTIONAL_API_KEY?.trim() || '';
  if (institutional.length > 0) {
    return { configured: true, envVar: 'INSTITUTIONAL_API_KEY', apiKey: institutional };
  }
  const legacy = process.env.TWELVE_DATA_API_KEY?.trim() || '';
  if (legacy.length > 0) {
    return { configured: true, envVar: 'TWELVE_DATA_API_KEY', apiKey: legacy };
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

export async function fetchTwelveDataGoldCandles(
  timeframe = 'M15',
  outputsize = 180
): Promise<{
  candles: TwelveDataCandle[];
  latencyMs: number;
  interval: string;
  symbol: string;
  keySource: 'INSTITUTIONAL_API_KEY' | 'TWELVE_DATA_API_KEY';
}> {
  const keyInfo = getTwelveDataKeyInfo();
  if (isOfflineBuildMode()) {
    throw new Error('OFFLINE_BUILD_MODE_ACTIVE: تم إيقاف الطلبات الخارجية إلى Twelve Data مؤقتاً أثناء وضع التطوير غير المتصل مع إبقاء INSTITUTIONAL_API_KEY محفوظاً.');
  }
  if (!keyInfo.configured || !keyInfo.envVar) {
    throw new Error('متغير INSTITUTIONAL_API_KEY غير مهيأ في بيئة الخادم لجلب بيانات Twelve Data.');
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
  error?: string;
}> {
  const start = Date.now();
  const keyInfo = getTwelveDataKeyInfo();
  const now = new Date().toISOString();

  if (isOfflineBuildMode()) {
    const localBar = db
      .prepare(`SELECT close FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? ORDER BY ts DESC LIMIT 1`)
      .get(timeframe.toUpperCase()) as { close: number } | undefined;
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'OFFLINE_MODE', last_error = NULL, latency_ms = 0, data_freshness = 'LOCAL_INTERNAL_ONLY', health_status = 'STANDBY_OFFLINE', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(now);
    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'OFFLINE_PAUSED', required_setup = ?, updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run('وضع التطوير غير المتصل مفعّل (OFFLINE_BUILD_MODE = true) — المفتاح محفوظ.', now);
    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'OFFLINE_PAUSED', validation_evidence = ?, updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run('Paused by OFFLINE_BUILD_MODE = true (INSTITUTIONAL_API_KEY preserved).', now);

    return {
      connected: false,
      dataSource: 'LOCAL_OFFLINE_BUILD_MODE',
      candlesImported: 0,
      latestPrice: localBar?.close ?? null,
      changePct: null,
      latencyMs: 0,
      keySource: keyInfo.envVar,
      error: 'وضع التطوير غير المتصل مفعّل (OFFLINE_BUILD_MODE = true): تم إيقاف طلبات Twelve Data الخارجية مؤقتاً والاعتماد على البيانات الداخلية.',
    };
  }

  if (!keyInfo.configured) {
    const msg = 'متغير INSTITUTIONAL_API_KEY غير مهيأ في بيئة الخادم.';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', last_error = ?, latency_ms = ?, data_freshness = 'UNCONFIGURED', health_status = 'UNCONFIGURED', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(msg, Date.now() - start, now);

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'PENDING', required_setup = ?, updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run('INSTITUTIONAL_API_KEY غير مهيأ — يظل الاتصال PENDING دون تلفيق.', now);

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'NOT_CONNECTED', validation_evidence = ?, updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run('Not connected: INSTITUTIONAL_API_KEY is missing in server environment.', now);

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
       VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, NULL, 'Twelve Data (XAU/USD)', 0)`
    );

    const tx = db.transaction(() => {
      for (const b of res.candles) {
        insertBar.run(tfNorm, b.ts, b.open, b.high, b.low, b.close, b.volume);
      }
    });
    tx();

    const syncNow = new Date().toISOString();
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = 'LIVE_SYNCED', health_status = 'HEALTHY', updated_at = ?
       WHERE service_key IN ('historical_data_api', 'market_data_api')`
    ).run(syncNow, res.latencyMs, syncNow);

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'CONNECTED_LIVE', last_verification = ?, required_setup = ?, origin_tag = 'IMPORTED_HISTORICAL', updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(syncNow, `متصل بنجاح بـ Twelve Data (XAU/USD) عبر ${res.keySource}.`, syncNow);

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'CONNECTED_LIVE', last_successful_retrieval = ?, validation_evidence = ?, required_env_var = 'INSTITUTIONAL_API_KEY', updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(syncNow, `Connected live to Twelve Data XAU/USD (${res.candles.length} bars, ${res.latencyMs}ms) via ${res.keySource}.`, syncNow);

    db.prepare(
      `UPDATE agents SET status = 'ACTIVE', last_updated = ?, last_task = ? WHERE id IN ('MGR-001', 'EMP-001', 'EMP-002', 'EMP-003', 'EMP-004')`
    ).run(syncNow, `مزامنة بيانات XAUUSD التاريخية من Twelve Data (${tfNorm})`);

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
      'التحقق من صلاحية INSTITUTIONAL_API_KEY وحالة الشبكة الخارجية.'
    );

    return {
      connected: false,
      dataSource: 'TWELVE_DATA_UNAVAILABLE',
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      latencyMs,
      keySource: keyInfo.envVar,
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
  message: string;
}> {
  const keyInfo = getTwelveDataKeyInfo();
  const now = new Date().toISOString();

  if (isOfflineBuildMode()) {
    const localBar = db
      .prepare(`SELECT close FROM market_data WHERE symbol = 'XAUUSD' ORDER BY ts DESC LIMIT 1`)
      .get() as { close: number } | undefined;
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'OFFLINE_MODE', last_error = NULL, data_freshness = 'LOCAL_INTERNAL_ONLY', health_status = 'STANDBY_OFFLINE', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(now);
    db.prepare(
      `UPDATE emp003_market_sources SET connection_status = 'OFFLINE_PAUSED', required_setup = ?, updated_at = ? WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run('وضع التطوير غير المتصل مفعّل — INSTITUTIONAL_API_KEY محفوظ.', now);
    db.prepare(
      `UPDATE emp004_sources SET connection_status = 'OFFLINE_PAUSED', validation_evidence = ?, updated_at = ? WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run('Paused by OFFLINE_BUILD_MODE = true (INSTITUTIONAL_API_KEY preserved).', now);

    return {
      connected: false,
      configured: keyInfo.configured,
      keySource: keyInfo.envVar,
      latencyMs: 0,
      latestClose: localBar?.close ?? null,
      message: 'وضع التطوير غير المتصل مفعّل (OFFLINE_BUILD_MODE = true) — تم حفظ مفتاح Twelve Data دون إرسال طلبات خارجية.',
    };
  }

  if (!keyInfo.configured) {
    const msg = 'INSTITUTIONAL_API_KEY غير مهيأ في بيئة الخادم.';
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', last_error = ?, data_freshness = 'UNCONFIGURED', health_status = 'UNCONFIGURED', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(msg, now);
    db.prepare(
      `UPDATE emp003_market_sources SET connection_status = 'PENDING', required_setup = ?, updated_at = ? WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(msg, now);
    db.prepare(
      `UPDATE emp004_sources SET connection_status = 'NOT_CONNECTED', validation_evidence = ?, updated_at = ? WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run('Not connected: INSTITUTIONAL_API_KEY is missing in server environment.', now);

    return {
      connected: false,
      configured: false,
      keySource: null,
      latencyMs: 0,
      latestClose: null,
      message: msg,
    };
  }

  try {
    const res = await fetchTwelveDataGoldCandles('M15', 5);
    const latest = res.candles[res.candles.length - 1];
    const probeNow = new Date().toISOString();

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = 'LIVE_VERIFIED', health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'historical_data_api'`
    ).run(probeNow, res.latencyMs, probeNow);

    db.prepare(
      `UPDATE emp003_market_sources
       SET connection_status = 'CONNECTED_LIVE', last_verification = ?, required_setup = ?, updated_at = ?
       WHERE source_id = 'EMP3-SRC-TWELVEDATA'`
    ).run(probeNow, `تم التحقق الحي من Twelve Data (XAU/USD) عبر ${res.keySource}.`, probeNow);

    db.prepare(
      `UPDATE emp004_sources
       SET connection_status = 'CONNECTED_LIVE', last_successful_retrieval = ?, validation_evidence = ?, updated_at = ?
       WHERE source_id = 'EMP4-SRC-TWELVEDATA'`
    ).run(probeNow, `Live Twelve Data XAU/USD probe verified (${res.latencyMs}ms) via ${res.keySource}.`, probeNow);

    return {
      connected: true,
      configured: true,
      keySource: res.keySource,
      latencyMs: res.latencyMs,
      latestClose: latest.close,
      message: `متصل بـ Twelve Data (XAU/USD) · آخر إغلاق: $${latest.close}`,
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
      message: msg,
    };
  }
}
