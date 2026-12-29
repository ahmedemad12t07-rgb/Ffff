import net from 'net';
import { createAlert, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import {
  fetchFreeLiveGoldQuote,
  isGoldMarketClosedUtc,
  syncFreeGoldCandlesToDb,
} from './freeGoldFeedEngine.ts';

export type MarketDataMode = 'LIVE' | 'DEMO' | 'ARCHIVE';

export type AtrGuardStatus =
  | 'VALID'
  | 'INSUFFICIENT_DATA'
  | 'CORRUPT_OHLC'
  | 'DEMO_DATA_REJECTED'
  | 'DUPLICATE_TIMESTAMP'
  | 'OUT_OF_ORDER_TIMESTAMPS'
  | 'MIXED_DATA_SOURCES'
  | 'TIME_CONTINUITY_GAP'
  | 'ABNORMAL_PRICE_GAP'
  | 'ABNORMAL_VOLATILITY_SPIKE'
  | 'STALE_DATA';

export interface AtrGuardResult {
  atr14: number | null;
  valid: boolean;
  status: AtrGuardStatus;
  reason: string | null;
  dataSource: string | null;
  period: number;
}

export const DEMO_SOURCE_NAMES = new Set([
  'DEMO SYNTHETIC DATASET',
  'M2_UNIT_TEST_FIXTURE',
  'UNIT_TEST_FIXTURE',
]);

export const CSV_SOURCE_NAMES = new Set(['CSV_HISTORICAL_UPLOAD']);

export const EXPECTED_TF_MS: Record<string, number> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

export function isDemoOrTestSource(bar: Pick<CandleBar, 'data_source' | 'is_demo'>): boolean {
  return (
    bar.is_demo === 1 ||
    DEMO_SOURCE_NAMES.has(bar.data_source) ||
    bar.data_source.toUpperCase().includes('DEMO')
  );
}

export function isCsvArchiveSource(bar: Pick<CandleBar, 'data_source'>): boolean {
  return (
    CSV_SOURCE_NAMES.has(bar.data_source) ||
    bar.data_source === 'ARCHIVE_CSV_SPOT_BID' ||
    bar.data_source.toUpperCase().includes('CSV')
  );
}

export function getSourceFamily(dataSource: string): string {
  const s = String(dataSource || '').trim();
  if (!s) return 'UNKNOWN';
  if (s === 'ARCHIVE_CSV_SPOT_M1_SAMPLE') return 'ARCHIVE_CSV_SPOT_M1_SAMPLE';
  if (s === 'ARCHIVE_CSV_SPOT_BID' || s.toUpperCase().includes('ARCHIVE_CSV')) return 'ARCHIVE_CSV_SPOT';
  if (s.startsWith('Deriv')) return 'DERIV_SPOT';
  if (s.includes('GC=F') || s.includes('Yahoo Finance')) return 'YAHOO_GCF';
  if (s.includes('Twelve Data')) return 'TWELVEDATA_SPOT';
  if (s.includes('biquote')) return 'BIQUOTE_SPOT';
  if (s.toUpperCase().includes('CSV')) return 'CSV_ARCHIVE';
  if (DEMO_SOURCE_NAMES.has(s) || s.toUpperCase().includes('DEMO')) return 'DEMO_SYNTHETIC';
  return s;
}

export interface CandleBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  spread: number | null;
  data_source: string;
  is_demo: number;
}

const ALLOWLISTED_MARKET_HOSTS = new Set([
  'api.twelvedata.com',
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'api.metals.live',
  'data-asg.goldprice.org',
  'biquote.io',
]);

export function validateExternalFeedUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('يُسمح فقط بروابط HTTPS الموثوقة.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '169.254.169.254' ||
    net.isIP(host) !== 0
  ) {
    throw new Error('عنوان الشبكة غير مسموح به أمنياً.');
  }
  if (!ALLOWLISTED_MARKET_HOSTS.has(host)) {
    throw new Error(`المضيف ${host} غير مدرج ضمن قائمة مزودي البيانات المعتمدين.`);
  }
  return parsed;
}

const TIMEFRAME_MAP: Record<string, { interval: string; range: string; seconds: number }> = {
  M5: { interval: '5m', range: '5d', seconds: 300 },
  M15: { interval: '15m', range: '5d', seconds: 900 },
  M30: { interval: '30m', range: '1mo', seconds: 1800 },
  H1: { interval: '60m', range: '1mo', seconds: 3600 },
  H4: { interval: '1h', range: '3mo', seconds: 14400 },
  D1: { interval: '1d', range: '1y', seconds: 86400 },
};

export async function syncBiquoteMarketFeed(timeframe = 'M15'): Promise<{
  connected: boolean;
  dataSource: string;
  candlesImported: number;
  latestPrice: number | null;
  changePct: number | null;
  latencyMs: number;
  error?: string;
}> {
  const start = Date.now();
  const endpoint = 'https://biquote.io/api/XAUUSD';
  try {
    validateExternalFeedUrl(endpoint);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    const response = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SupremeGoldInstitution/3.0',
        Accept: 'application/json',
      },
    });
    clearTimeout(timeout);
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      throw new Error(`Biquote HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      symbol?: string;
      bid?: number;
      ask?: number;
      mid?: number;
      high?: number;
      low?: number;
      dayDiffPercent?: number;
      timestamp?: string;
      source?: string;
    };

    const price = Number(payload.mid || payload.bid || payload.ask || 0);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('قيمة السعر العائدة من biquote.io غير صالحة.');
    }

    const high = Number(payload.high || price);
    const low = Number(payload.low || price);
    const nowMs = payload.timestamp ? Date.parse(payload.timestamp) : Date.now();
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
    const syncNow = new Date().toISOString();
    const bidVal = Number(payload.bid || price);
    const askVal = Number(payload.ask || price);
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'BIQUOTE_SYNC', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      JSON.stringify({
        symbol: 'XAUUSD',
        bid: Number(bidVal.toFixed(2)),
        ask: Number(askVal.toFixed(2)),
        mid: Number(price.toFixed(2)),
        spread: Number(Math.max(0.05, askVal - bidVal).toFixed(2)),
        last: Number(price.toFixed(2)),
        high: Number.isFinite(high) ? Number(high.toFixed(2)) : null,
        low: Number.isFinite(low) ? Number(low.toFixed(2)) : null,
        timestamp: new Date(safeNowMs).toISOString(),
        dataSource: 'biquote.io (XAUUSD)',
        keySource: 'BIQUOTE_FREE_SPOT',
        cached: false,
      }),
      syncNow
    );
    const barsToSaveCount = 0;

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = 'LIVE_SYNCED', health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'market_data_api'`
    ).run(syncNow, latencyMs, syncNow);

    return {
      connected: true,
      dataSource: 'biquote.io',
      candlesImported: barsToSaveCount,
      latestPrice: price,
      changePct: Number(payload.dayDiffPercent || 0),
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : 'فشل الاتصال بـ biquote.io';
    return {
      connected: false,
      dataSource: 'BIQUOTE_UNAVAILABLE',
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      latencyMs,
      error: msg,
    };
  }
}

export async function syncRealGoldMarketFeed(timeframe = 'M15'): Promise<{
  connected: boolean;
  offlineMode?: boolean;
  dataSource: string;
  candlesImported: number;
  latestPrice: number | null;
  changePct: number | null;
  latencyMs: number;
  error?: string;
}> {
  if (isOfflineBuildMode()) {
    const now = new Date().toISOString();
    const localBars = (
      db
        .prepare(`SELECT open, close FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? AND is_demo = 0 ORDER BY ts DESC LIMIT 300`)
        .all(timeframe) as Array<{ open: number; close: number }>
    ).reverse();
    const latestLocal = localBars[localBars.length - 1];
    const firstLocal = localBars[0];
    const changePct =
      latestLocal && firstLocal && firstLocal.open > 0
        ? Number((((latestLocal.close - firstLocal.open) / firstLocal.open) * 100).toFixed(2))
        : null;

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'OFFLINE_MODE', last_error = NULL, latency_ms = 0, data_freshness = 'LOCAL_INTERNAL_ONLY', health_status = 'STANDBY_OFFLINE', updated_at = ?
       WHERE service_key IN ('market_data_api', 'historical_data_api')`
    ).run(now);

    return {
      connected: false,
      offlineMode: true,
      dataSource: 'LOCAL_SQLITE_OFFLINE_BUILD',
      candlesImported: localBars.length,
      latestPrice: latestLocal?.close ?? null,
      changePct,
      latencyMs: 0,
      error: 'وضع التطوير غير المتصل مفعّل (OFFLINE_BUILD_MODE = true): الاعتماد على البيانات الداخلية فقط دون طلبات خارجية.',
    };
  }

  // Primary: Deriv WebSocket (frxXAUUSD) -> Secondary Fallback: Yahoo Finance (GC=F) + biquote.io
  const [histRes, quoteRes] = await Promise.allSettled([
    syncFreeGoldCandlesToDb(timeframe, 240),
    fetchFreeLiveGoldQuote(true),
  ]);

  const hist = histRes.status === 'fulfilled' ? histRes.value : null;
  const quote = quoteRes.status === 'fulfilled' ? quoteRes.value : null;

  if (hist?.connected || quote) {
    return {
      connected: true,
      offlineMode: false,
      dataSource: hist?.dataSource || quote?.dataSource || 'Deriv WS / Yahoo+Biquote',
      candlesImported: hist?.candlesImported ?? 0,
      latestPrice: quote?.mid ?? hist?.latestPrice ?? null,
      changePct: quote?.changePct ?? hist?.changePct ?? null,
      latencyMs: quote?.latencyMs ?? hist?.latencyMs ?? 0,
    };
  }

  // Extra direct fallback: biquote.io Live XAUUSD Feed
  const biqResult = await syncBiquoteMarketFeed(timeframe);
  if (biqResult.connected) {
    return biqResult;
  }

  const start = Date.now();
  const tf = TIMEFRAME_MAP[timeframe] ?? TIMEFRAME_MAP.M15;
  const endpoint = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=${tf.interval}&range=${tf.range}`;

  try {
    validateExternalFeedUrl(endpoint);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);

    const response = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SupremeGoldInstitution/1.0)',
        Accept: 'application/json',
      },
    });
    clearTimeout(timeout);

    const latencyMs = Date.now() - start;
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} من مزود بيانات السوق`);
    }

    const payload = (await response.json()) as {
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
    const quote = result?.indicators?.quote?.[0];

    if (!result || !quote || timestamps.length === 0) {
      throw new Error(payload.chart?.error?.description || 'لم يرجع المزود شموعاً صالحة.');
    }

    const rawBars: Array<{ ts: number; open: number; high: number; low: number; close: number; volume: number }> = [];
    for (let i = 0; i < timestamps.length; i++) {
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      const v = quote.volume?.[i] ?? 0;
      if (o != null && h != null && l != null && c != null && Number.isFinite(c)) {
        rawBars.push({
          ts: timestamps[i] * 1000,
          open: Number(o.toFixed(2)),
          high: Number(h.toFixed(2)),
          low: Number(l.toFixed(2)),
          close: Number(c.toFixed(2)),
          volume: Number(v || 0),
        });
      }
    }

    // Aggregate 1h bars into H4 if H4 requested
    const barsToSave =
      timeframe === 'H4'
        ? aggregateBars(rawBars, 4)
        : rawBars;

    const insertBar = db.prepare(
      `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, NULL, 'Yahoo Finance (GC=F)', 0)`
    );

    const tx = db.transaction(() => {
      for (const b of barsToSave) {
        insertBar.run(timeframe, b.ts, b.open, b.high, b.low, b.close, b.volume);
      }
    });
    tx();

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'CONNECTED', last_successful_check = ?, last_error = NULL, latency_ms = ?, data_freshness = 'LIVE_SYNCED', health_status = 'HEALTHY', updated_at = ?
       WHERE service_key = 'market_data_api'`
    ).run(now, latencyMs, now);

    // Market candle sync updates market_data & connectivity_checks without overwriting specialist analysis telemetry.

    const latest = barsToSave[barsToSave.length - 1];
    const prevClose = result.meta?.chartPreviousClose ?? barsToSave[0]?.open ?? latest.close;
    const changePct = prevClose > 0 ? Number((((latest.close - prevClose) / prevClose) * 100).toFixed(2)) : 0;

    return {
      connected: true,
      dataSource: 'Yahoo Finance (GC=F)',
      candlesImported: barsToSave.length,
      latestPrice: latest.close,
      changePct,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const message = err instanceof Error ? err.message : 'تعذر الاتصال بمزود بيانات السوق';
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'DISCONNECTED', last_error = ?, latency_ms = ?, data_freshness = 'UNAVAILABLE', health_status = 'OFFLINE', updated_at = ?
       WHERE service_key = 'market_data_api'`
    ).run(message, latencyMs, now);

    createAlert(
      'Data Disconnection',
      'HIGH',
      `انقطاع أو فشل الاتصال بمصدر بيانات الذهب XAUUSD: ${message}`,
      'MGR-001 / EMP-013',
      'التحقق من اتصال الشبكة أو استيراد بيانات CSV تاريخية أو تفعيل وضع DEMO الصريح للاختبار.'
    );

    return {
      connected: false,
      dataSource: 'MARKET DATA UNAVAILABLE',
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      latencyMs,
      error: message,
    };
  }
}

function aggregateBars(
  bars: Array<{ ts: number; open: number; high: number; low: number; close: number; volume: number }>,
  groupSize: number
) {
  const out: typeof bars = [];
  for (let i = 0; i < bars.length; i += groupSize) {
    const slice = bars.slice(i, i + groupSize);
    if (slice.length === 0) continue;
    out.push({
      ts: slice[0].ts,
      open: slice[0].open,
      high: Math.max(...slice.map((s) => s.high)),
      low: Math.min(...slice.map((s) => s.low)),
      close: slice[slice.length - 1].close,
      volume: slice.reduce((acc, s) => acc + s.volume, 0),
    });
  }
  return out;
}

export function generateExplicitDemoCandles(timeframe: string): number {
  const tf = TIMEFRAME_MAP[timeframe] ?? TIMEFRAME_MAP.M15;
  const count = 180;
  const nowMs = Date.now();
  let price = 2642.5;
  let seed = 4219 + timeframe.charCodeAt(0) * 17;

  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const insertBar = db.prepare(
    `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
     VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, 0.28, 'DEMO SYNTHETIC DATASET', 1)`
  );

  const tx = db.transaction(() => {
    // Clear older demo bars for this timeframe so chart stays clean
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? AND is_demo = 1`).run(timeframe);
    for (let i = count; i >= 1; i--) {
      const ts = nowMs - i * tf.seconds * 1000;
      const drift = Math.sin(i / 14) * 1.15;
      const shock = (nextRand() - 0.49) * (timeframe === 'D1' ? 16 : timeframe === 'H4' ? 9 : 4.2);
      const open = price;
      const close = Number(Math.max(1800, open + drift + shock).toFixed(2));
      const wickUp = Number((nextRand() * (timeframe === 'D1' ? 8 : 2.6)).toFixed(2));
      const wickDown = Number((nextRand() * (timeframe === 'D1' ? 8 : 2.6)).toFixed(2));
      const high = Number((Math.max(open, close) + wickUp).toFixed(2));
      const low = Number((Math.min(open, close) - wickDown).toFixed(2));
      const volume = Math.round(450 + nextRand() * 1900);
      insertBar.run(timeframe, ts, Number(open.toFixed(2)), high, low, close, volume);
      price = close;
    }
  });
  tx();
  return count;
}

export function importCsvCandles(timeframe: string, csvContent: string): number {
  const lines = csvContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('ملف CSV يجب أن يحتوي على سطر العناوين وبيانات شموع صالحة.');
  }

  const insertBar = db.prepare(
    `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
     VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, NULL, 'CSV_HISTORICAL_UPLOAD', 0)`
  );

  let imported = 0;
  const tx = db.transaction(() => {
    for (let idx = 0; idx < lines.length; idx++) {
      const parts = lines[idx].split(',').map((p) => p.trim());
      if (parts.length < 5) continue;
      if (idx === 0 && Number.isNaN(Number(parts[1]))) continue; // skip header row

      const rawTs = parts[0];
      const parsedTs = /^\d+$/.test(rawTs)
        ? rawTs.length <= 10
          ? Number(rawTs) * 1000
          : Number(rawTs)
        : Date.parse(rawTs);
      const o = Number(parts[1]);
      const h = Number(parts[2]);
      const l = Number(parts[3]);
      const c = Number(parts[4]);
      const v = Number(parts[5] ?? 0);

      if (!Number.isFinite(parsedTs) || ![o, h, l, c].every(Number.isFinite)) continue;
      insertBar.run(timeframe, parsedTs, o, h, l, c, Number.isFinite(v) ? v : 0);
      imported++;
    }
  });
  tx();

  if (imported === 0) {
    throw new Error('لم يتم التعرف على أي شموع OHLC صالحة داخل الملف.');
  }
  return imported;
}

export function extractContiguousPrimarySourceBars(bars: CandleBar[]): {
  bars: CandleBar[];
  primarySource: string;
  mixedSourcesDetected: boolean;
  distinctSources: string[];
} {
  if (bars.length === 0) {
    return { bars: [], primarySource: 'MARKET DATA UNAVAILABLE', mixedSourcesDetected: false, distinctSources: [] };
  }

  const distinctSources = Array.from(new Set(bars.map((b) => b.data_source)));
  const mixedSourcesDetected = distinctSources.length > 1;

  // Prefer the newest bar's source when it has >= 20 contiguous trailing bars;
  // otherwise select the freshest source with >= 20 bars so 1 orphaned fallback tick does not discard 200 primary candles.
  const dedupAscending = (rows: CandleBar[]): CandleBar[] => {
    const byTs = new Map<number, CandleBar>();
    for (const r of rows) {
      byTs.set(r.ts, r);
    }
    return Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
  };

  const countBySource = new Map<string, CandleBar[]>();
  for (const b of bars) {
    const arr = countBySource.get(b.data_source) ?? [];
    arr.push(b);
    countBySource.set(b.data_source, arr);
  }

  const latestBar = bars[bars.length - 1];
  const latestSource = latestBar.data_source;
  const latestIsDemo = latestBar.is_demo;
  const trailingSameSource: CandleBar[] = [];
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i].data_source === latestSource && bars[i].is_demo === latestIsDemo) {
      trailingSameSource.unshift(bars[i]);
    } else {
      break;
    }
  }

  const isSpotTickOnly = (src: string) => src === 'biquote.io' || src === 'biquote.io (XAUUSD)';
  const hasRealOhlcPool = Array.from(countBySource.entries()).some(
    ([src, list]) => !isSpotTickOnly(src) && list.length >= 20
  );

  // Extract homogeneous contiguous sequence for latestSource (up to 7-day weekend/holiday gap)
  // so older interleaved fallback bars (e.g., earlier Yahoo GC=F rows) do not truncate Deriv WS history.
  const sameSourceOrdered = dedupAscending(
    bars.filter((b) => b.data_source === latestSource && b.is_demo === latestIsDemo)
  );
  const MAX_CONTIGUOUS_GAP_MS = 7 * 24 * 60 * 60_000;
  const homogeneousTail: CandleBar[] = [];
  for (let i = sameSourceOrdered.length - 1; i >= 0; i--) {
    const cur = sameSourceOrdered[i];
    if (homogeneousTail.length === 0 || homogeneousTail[0].ts - cur.ts <= MAX_CONTIGUOUS_GAP_MS) {
      homogeneousTail.unshift(cur);
    } else {
      break;
    }
  }

  if (
    ((homogeneousTail.length >= 20 || trailingSameSource.length >= 20) &&
      !(isSpotTickOnly(latestSource) && hasRealOhlcPool)) ||
    !mixedSourcesDetected
  ) {
    const selectedTail = homogeneousTail.length >= trailingSameSource.length ? homogeneousTail : dedupAscending(trailingSameSource);
    return {
      bars: selectedTail,
      primarySource: latestSource,
      mixedSourcesDetected,
      distinctSources,
    };
  }

  // Find freshest real OHLC source with >= 20 bars
  let bestSource = latestSource;
  let bestMaxTs = -1;
  for (const [src, list] of countBySource.entries()) {
    if (isSpotTickOnly(src) && hasRealOhlcPool) continue;
    if (list.length >= 20) {
      const maxTs = list[list.length - 1].ts;
      if (maxTs > bestMaxTs) {
        bestMaxTs = maxTs;
        bestSource = src;
      }
    }
  }

  const chosen = dedupAscending(countBySource.get(bestSource) ?? trailingSameSource);
  return {
    bars: chosen,
    primarySource: bestSource,
    mixedSourcesDetected,
    distinctSources,
  };
}

/**
 * Validates that a bar series never mixes Spot, Futures, Deriv, CSV, or DEMO/SYNTHETIC sources.
 * Throws explicitly when heterogeneous source families or mixed DEMO/REAL rows are supplied.
 */
export function assertHomogeneousBars(
  bars: CandleBar[],
  opts?: { allowDemoData?: boolean; context?: string }
): CandleBar[] {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const allowDemo = opts?.allowDemoData ?? false;
  const ctx = opts?.context || 'quant_evaluation';

  const hasDemo = bars.some((b) => isDemoOrTestSource(b));
  const hasReal = bars.some((b) => !isDemoOrTestSource(b));

  if (hasDemo && !allowDemo) {
    throw new Error(`[${ctx}] مرفوض: احتواء السلسلة على بيانات DEMO/SYNTHETIC في مسار يتطلب بيانات حقيقية فقط.`);
  }
  if (hasDemo && hasReal) {
    throw new Error(`[${ctx}] مرفوض: لا يُسمح بخلط بيانات DEMO/SYNTHETIC مع بيانات حقيقية في نفس السلسلة.`);
  }

  const families = new Set(bars.map((b) => getSourceFamily(b.data_source)));
  if (families.size > 1) {
    throw new Error(
      `[${ctx}] مرفوض: رصد خلط بين مصادر أسعار مستقلة (${Array.from(families).join(' + ')}). يجب فصل Spot وFutures وDeriv.`
    );
  }
  return bars;
}

/**
 * Selects one clean, homogeneous, contiguous primary-source series from mixed DB rows
 * without ever concatenating Spot + Futures + Deriv or DEMO + REAL rows together.
 */
export function selectSingleSourceSeries(
  bars: CandleBar[],
  opts?: { allowDemoData?: boolean; preferDemoOnly?: boolean }
): {
  bars: CandleBar[];
  primarySource: string;
  sourceFamily: string;
  mixedSourcesDetected: boolean;
  distinctSources: string[];
} {
  const allowDemo = opts?.allowDemoData ?? false;
  const preferDemoOnly = opts?.preferDemoOnly ?? false;

  const realBars = bars.filter((b) => !isDemoOrTestSource(b));
  const demoBars = bars.filter((b) => isDemoOrTestSource(b));

  let candidatePool: CandleBar[];
  if (preferDemoOnly) {
    candidatePool = demoBars;
  } else if (!allowDemo) {
    candidatePool = realBars;
  } else {
    // Even when allowDemoData=true, NEVER concatenate DEMO and REAL bars together:
    // prefer contiguous REAL primary source if >= 40 bars exist; otherwise use isolated DEMO pool.
    const realPrimary = extractContiguousPrimarySourceBars(realBars);
    if (realPrimary.bars.length >= 40) {
      return {
        ...realPrimary,
        sourceFamily: getSourceFamily(realPrimary.primarySource),
      };
    }
    candidatePool = demoBars.length > 0 ? demoBars : realBars;
  }

  const primary = extractContiguousPrimarySourceBars(candidatePool);
  return {
    ...primary,
    sourceFamily: getSourceFamily(primary.primarySource),
  };
}

export function fetchIsolatedMarketBars(
  timeframe: string,
  limit = 240,
  opts?: { mode?: MarketDataMode; consistentSourceOnly?: boolean }
): CandleBar[] {
  const mode = opts?.mode ?? 'LIVE';
  const tf = timeframe.toUpperCase();
  const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));

  const queryLimit = opts?.consistentSourceOnly === false ? safeLimit : Math.min(2000, safeLimit * 3);

  let rows: CandleBar[];
  if (mode === 'LIVE') {
    rows = (
      db
        .prepare(
          `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
           FROM market_data
           WHERE symbol = 'XAUUSD'
             AND timeframe = ?
             AND is_demo = 0
             AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE', 'CSV_HISTORICAL_UPLOAD')
             AND UPPER(data_source) NOT LIKE '%DEMO%'
             AND UPPER(data_source) NOT LIKE '%CSV%'
             AND LOWER(data_source) NOT LIKE 'biquote.io%'
           ORDER BY ts DESC
           LIMIT ?`
        )
        .all(tf, queryLimit) as CandleBar[]
    ).reverse();
  } else if (mode === 'DEMO') {
    rows = (
      db
        .prepare(
          `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
           FROM market_data
           WHERE symbol = 'XAUUSD'
             AND timeframe = ?
             AND (is_demo = 1 OR data_source IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE'))
           ORDER BY ts DESC
           LIMIT ?`
        )
        .all(tf, queryLimit) as CandleBar[]
    ).reverse();
  } else {
    rows = (
      db
        .prepare(
          `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
           FROM market_data
           WHERE symbol = 'XAUUSD'
             AND timeframe = ?
             AND (data_source = 'CSV_HISTORICAL_UPLOAD' OR (is_demo = 0 AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE')))
           ORDER BY ts DESC
           LIMIT ?`
        )
        .all(tf, queryLimit) as CandleBar[]
    ).reverse();
  }

  if (opts?.consistentSourceOnly === false) {
    return rows.slice(-safeLimit);
  }
  return extractContiguousPrimarySourceBars(rows).bars.slice(-safeLimit);
}

export function checkCandleSeriesFreshness(
  timeframe: string,
  latestTs: number,
  nowMs = Date.now()
): { isFresh: boolean; ageMinutes: number; maxStaleMins: number; weekendAdjusted: boolean } {
  const tf = timeframe.toUpperCase();
  const maxStaleMins =
    tf === 'M5' ? 90 : tf === 'M15' ? 180 : tf === 'M30' ? 240 : tf === 'H1' ? 360 : tf === 'H4' ? 720 : 2880;
  const ageMinutes = Number(((nowMs - latestTs) / 60_000).toFixed(1));
  if (!Number.isFinite(latestTs) || latestTs <= 0 || ageMinutes < -15) {
    return { isFresh: false, ageMinutes, maxStaleMins, weekendAdjusted: false };
  }
  if (ageMinutes <= maxStaleMins) {
    return { isFresh: true, ageMinutes, maxStaleMins, weekendAdjusted: false };
  }
  // Allow Friday close -> Sunday open weekend market closure without falsely invalidating closed-market candles
  const marketClosedCheck = isGoldMarketClosedUtc(nowMs);
  const latestDay = new Date(latestTs).getUTCDay();
  const latestHour = new Date(latestTs).getUTCHours();
  const closedOverWeekend =
    (marketClosedCheck.closed || (latestDay === 5 && latestHour >= 19)) && ageMinutes <= 60 * 60;
  if (closedOverWeekend) {
    return { isFresh: true, ageMinutes, maxStaleMins, weekendAdjusted: true };
  }
  return { isFresh: false, ageMinutes, maxStaleMins, weekendAdjusted: false };
}

export function computeGuardedAtr14(
  bars: CandleBar[],
  timeframe = 'M15',
  opts?: { period?: number; allowDemo?: boolean }
): AtrGuardResult {
  const period = Math.max(1, opts?.period ?? 14);
  if (!Array.isArray(bars) || bars.length < period + 1) {
    return {
      atr14: null,
      valid: false,
      status: 'INSUFFICIENT_DATA',
      reason: `عدد الشموع (${bars?.length ?? 0}) أقل من الحد الأدنى المطلوب لحساب ATR(${period}) (${period + 1}).`,
      dataSource: bars?.[bars.length - 1]?.data_source ?? null,
      period,
    };
  }

  const tf = timeframe.toUpperCase();
  const expectedStep = EXPECTED_TF_MS[tf] ?? 15 * 60_000;
  const allowDemo = opts?.allowDemo ?? false;

  // Compute baseline median bar range over up to last 60 valid bars for outlier comparison
  const baselineRanges: number[] = [];
  for (const b of bars.slice(-Math.min(60, bars.length))) {
    if (
      Number.isFinite(b.open) &&
      Number.isFinite(b.high) &&
      Number.isFinite(b.low) &&
      Number.isFinite(b.close) &&
      b.high >= b.low &&
      b.low > 0
    ) {
      baselineRanges.push(b.high - b.low);
    }
  }
  baselineRanges.sort((a, b) => a - b);
  const rawMedian = baselineRanges.length > 0 ? baselineRanges[Math.floor(baselineRanges.length / 2)] : 2.0;
  const latestCloseRef = bars[bars.length - 1]?.close || 3000;
  const medianRange = Math.max(rawMedian, Math.max(0.5, latestCloseRef * 0.0005));

  const windowBars = bars.slice(-(period + 1));

  for (const b of windowBars) {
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
      return {
        atr14: null,
        valid: false,
        status: 'CORRUPT_OHLC',
        reason: 'رصد قيم OHLC غير صالحة أو فاسدة داخل نافذة ATR14.',
        dataSource: b.data_source ?? null,
        period,
      };
    }

    if (!allowDemo && isDemoOrTestSource(b)) {
      return {
        atr14: null,
        valid: false,
        status: 'DEMO_DATA_REJECTED',
        reason: `رفض حساب ATR14 لاحتواء النافذة على شمعة تجريبية DEMO (${b.data_source}).`,
        dataSource: b.data_source,
        period,
      };
    }
  }

  const isHigherTf = tf === 'H4' || tf === 'D1';
  const maxGapPct = isHigherTf ? 0.03 : 0.015;
  const maxTrPct = isHigherTf ? 0.045 : 0.025;
  const maxGapMult = isHigherTf ? 10 : 8;
  const maxTrMult = isHigherTf ? 12 : 10;
  const maxMissingTimeMs = tf === 'D1' ? 7 * 24 * 3600_000 : 72 * 3600_000;

  let trSum = 0;
  for (let i = 1; i < windowBars.length; i++) {
    const prev = windowBars[i - 1];
    const cur = windowBars[i];

    if (cur.ts === prev.ts) {
      return {
        atr14: null,
        valid: false,
        status: 'DUPLICATE_TIMESTAMP',
        reason: `طابع زمني مكرر داخل نافذة ATR14 (${cur.ts}).`,
        dataSource: cur.data_source,
        period,
      };
    }
    if (cur.ts < prev.ts) {
      return {
        atr14: null,
        valid: false,
        status: 'OUT_OF_ORDER_TIMESTAMPS',
        reason: 'تسلسل زمني معكوس داخل نافذة ATR14.',
        dataSource: cur.data_source,
        period,
      };
    }
    if (cur.data_source !== prev.data_source || cur.is_demo !== prev.is_demo) {
      return {
        atr14: null,
        valid: false,
        status: 'MIXED_DATA_SOURCES',
        reason: `رفض حساب ATR14 لوجود خلط مصادر داخل النافذة (${prev.data_source} -> ${cur.data_source}).`,
        dataSource: cur.data_source,
        period,
      };
    }

    const deltaMs = cur.ts - prev.ts;
    if (deltaMs > maxMissingTimeMs) {
      return {
        atr14: null,
        valid: false,
        status: 'TIME_CONTINUITY_GAP',
        reason: `انقطاع زمني كبير (${Math.round(deltaMs / 3600_000)} ساعة) يمنع استمرار سلسلة ATR14 بشكل موثوق.`,
        dataSource: cur.data_source,
        period,
      };
    }

    const openGap = Math.abs(cur.open - prev.close);
    const maxAllowedGap = Math.max(medianRange * maxGapMult, prev.close * maxGapPct);
    if (openGap > maxAllowedGap) {
      return {
        atr14: null,
        valid: false,
        status: 'ABNORMAL_PRICE_GAP',
        reason: `رصد فجوة سعرية غير طبيعية ($${openGap.toFixed(2)}) تتجاوز الحد الفيزيائي للسلسلة (${expectedStep / 60_000}m).`,
        dataSource: cur.data_source,
        period,
      };
    }

    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
    const maxAllowedTr = Math.max(medianRange * maxTrMult, cur.close * maxTrPct);
    if (tr > maxAllowedTr) {
      return {
        atr14: null,
        valid: false,
        status: 'ABNORMAL_VOLATILITY_SPIKE',
        reason: `رصد True Range شاذ ($${tr.toFixed(2)}) يتجاوز عتبة السلامة — تعليق ATR14 لمنع قيمة مضللة.`,
        dataSource: cur.data_source,
        period,
      };
    }

    trSum += tr;
  }

  return {
    atr14: Number((trSum / period).toFixed(2)),
    valid: true,
    status: 'VALID',
    reason: null,
    dataSource: windowBars[windowBars.length - 1].data_source,
    period,
  };
}

export function analyzeTimeframeStructure(
  timeframe: string,
  opts?: { mode?: MarketDataMode; customBars?: CandleBar[]; allowStale?: boolean }
) {
  const mode = opts?.mode ?? 'LIVE';
  const bars =
    opts?.customBars ??
    fetchIsolatedMarketBars(timeframe, 240, {
      mode,
      consistentSourceOnly: true,
    });

  const unavailableResult = (reasonStatus: AtrGuardStatus, sourceLabel = 'MARKET DATA UNAVAILABLE', isDemo = false) => ({
    timeframe,
    available: false,
    status: 'DATA UNAVAILABLE' as const,
    isDemo,
    dataSource: sourceLabel,
    bias: 'INSUFFICIENT_DATA',
    structure: 'UNVERIFIED',
    swingStructurePattern: 'INSUFFICIENT_DATA',
    volatility: 'UNKNOWN',
    liquidityStatus: 'UNVERIFIED',
    atr14: null as number | null,
    atrStatus: reasonStatus,
    atrGuardReason:
      reasonStatus === 'STALE_DATA'
        ? `بيانات ${timeframe} الحية متأخرة زمنياً عن حد الحداثة المسموح.`
        : `لا تتوفر بيانات ${mode} صالحة وكافية (${bars.length}/20) لإطار ${timeframe}.`,
    rsi14: null as number | null,
    rsi14Wilder: null as number | null,
    rsiMethod: 'SIMPLE_SUM_14_LEGACY_COMPAT (Wilder exposed in rsi14Wilder)',
    sma20: null as number | null,
    sma50: null as number | null,
    supportLevels: [] as number[],
    resistanceLevels: [] as number[],
    supplyZones: [] as Array<{
      top: number;
      bottom: number;
      originTs?: number;
      confirmedAtTs?: number;
      mitigationCount?: number;
      mitigated?: boolean;
      invalidated?: boolean;
      invalidatedAtTs?: number | null;
      freshness?: 'FRESH' | 'MITIGATED' | 'INVALIDATED';
      breakerCandidate?: boolean;
      invalidationRule?: string;
    }>,
    demandZones: [] as Array<{
      top: number;
      bottom: number;
      originTs?: number;
      confirmedAtTs?: number;
      mitigationCount?: number;
      mitigated?: boolean;
      invalidated?: boolean;
      invalidatedAtTs?: number | null;
      freshness?: 'FRESH' | 'MITIGATED' | 'INVALIDATED';
      breakerCandidate?: boolean;
      invalidationRule?: string;
    }>,
    bosMarkers: [] as Array<{
      ts: number;
      eventTs?: number;
      confirmedAtTs?: number;
      price: number;
      type: 'BOS' | 'CHOCH';
      direction: 'BULL' | 'BEAR';
      scope?: 'INTERNAL' | 'EXTERNAL';
      isMss?: boolean;
      confirmed?: true;
    }>,
    mssMarkers: [] as Array<{
      ts: number;
      eventTs?: number;
      confirmedAtTs?: number;
      price: number;
      type: 'BOS' | 'CHOCH';
      direction: 'BULL' | 'BEAR';
      scope?: 'INTERNAL' | 'EXTERNAL';
      isMss?: boolean;
      confirmed?: true;
    }>,
    internalStructure: {
      latestBullBreak: null as { ts: number; price: number } | null,
      latestBearBreak: null as { ts: number; price: number } | null,
      confirmationBarsLag: 1,
    },
    externalStructure: {
      swingHighsCount: 0,
      swingLowsCount: 0,
      lastHighLabel: null as 'HH' | 'LH' | 'EQH' | 'INITIAL' | null,
      lastLowLabel: null as 'HL' | 'LL' | 'EQL' | 'INITIAL' | null,
      confirmationBarsLag: 2,
      causalNoLookahead: true,
    },
    hhHlSequence: [] as Array<{
      kind: 'HIGH' | 'LOW';
      label: 'HH' | 'LH' | 'EQH' | 'HL' | 'LL' | 'EQL' | 'INITIAL';
      price: number;
      eventTs: number;
      confirmedAtTs: number;
      confirmed: true;
    }>,
    potentialSwings: [] as Array<{
      kind: 'HIGH' | 'LOW';
      price: number;
      eventTs: number;
      confirmed: false;
      reason: string;
    }>,
    lastPrice: undefined as number | undefined,
    lastTs: undefined as number | undefined,
  });

  if (bars.length < 20) {
    return unavailableResult('INSUFFICIENT_DATA');
  }

  // Strict production guard: never accept DEMO rows when mode === 'LIVE' and never auto-fallback to DEMO
  const isDemo = mode === 'DEMO' || bars.some((b) => isDemoOrTestSource(b));
  if (mode === 'LIVE' && !opts?.customBars && isDemo) {
    return unavailableResult('DEMO_DATA_REJECTED');
  }

  if (mode === 'LIVE' && !opts?.customBars && !opts?.allowStale) {
    const latestTs = bars[bars.length - 1].ts;
    const freshness = checkCandleSeriesFreshness(timeframe, latestTs);
    if (!freshness.isFresh) {
      return unavailableResult('STALE_DATA');
    }
  }

  const closes = bars.map((b) => b.close);
  const sma = (period: number) => {
    if (closes.length < period) return null;
    const slice = closes.slice(-period);
    return Number((slice.reduce((a, b) => a + b, 0) / period).toFixed(2));
  };

  const sma20 = sma(20);
  const sma50 = sma(Math.min(50, closes.length));

  // Guarded ATR(14) — returns null when source mixing, discontinuities, or OHLC corruption are detected
  const atrCheck = computeGuardedAtr14(bars, timeframe, {
    period: 14,
    allowDemo: mode === 'DEMO' || Boolean(opts?.customBars),
  });
  const atr14 = atrCheck.valid ? atrCheck.atr14 : null;

  // Real RSI(14) — preserve legacy simple-sum rsi14 for backwards compatibility and also expose Wilder-smoothed rsi14Wilder
  const rsiPeriod = Math.min(14, bars.length - 1);
  let gains = 0;
  let losses = 0;
  for (let i = bars.length - rsiPeriod; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const rsi14 =
    gains === 0 && losses === 0
      ? 50.0
      : losses === 0
        ? 100.0
        : gains === 0
          ? 0.0
          : Number((100 - 100 / (1 + gains / losses)).toFixed(1));

  let rsi14Wilder: number | null = null;
  if (bars.length > 14) {
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= 14; i++) {
      const d = bars[i].close - bars[i - 1].close;
      if (d >= 0) avgGain += d;
      else avgLoss += Math.abs(d);
    }
    avgGain /= 14;
    avgLoss /= 14;
    for (let i = 15; i < bars.length; i++) {
      const d = bars[i].close - bars[i - 1].close;
      avgGain = (avgGain * 13 + (d >= 0 ? d : 0)) / 14;
      avgLoss = (avgLoss * 13 + (d < 0 ? Math.abs(d) : 0)) / 14;
    }
    rsi14Wilder =
      avgGain === 0 && avgLoss === 0
        ? 50.0
        : avgLoss === 0
          ? 100.0
          : avgGain === 0
            ? 0.0
            : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(1));
  }

  // Strictly causal Swing Highs / Lows (pivot i is confirmed only at bar i + 2 close)
  const CONFIRM_LAG = 2;
  const swingHighs: Array<{ ts: number; confirmedAtTs: number; barIndex: number; price: number; label: 'HH' | 'LH' | 'EQH' | 'INITIAL' }> = [];
  const swingLows: Array<{ ts: number; confirmedAtTs: number; barIndex: number; price: number; label: 'HL' | 'LL' | 'EQL' | 'INITIAL' }> = [];
  for (let i = CONFIRM_LAG; i < bars.length - CONFIRM_LAG; i++) {
    const confirmTs = bars[i + CONFIRM_LAG].ts;
    if (
      bars[i].high > bars[i - 1].high &&
      bars[i].high > bars[i + 1].high &&
      bars[i].high > bars[i - 2].high &&
      bars[i].high > bars[i + 2].high
    ) {
      const prev = swingHighs[swingHighs.length - 1];
      const tol = Math.max(0.05, bars[i].high * 0.0002);
      const label: 'HH' | 'LH' | 'EQH' | 'INITIAL' = !prev
        ? 'INITIAL'
        : Math.abs(bars[i].high - prev.price) <= tol
          ? 'EQH'
          : bars[i].high > prev.price
            ? 'HH'
            : 'LH';
      swingHighs.push({ ts: bars[i].ts, confirmedAtTs: confirmTs, barIndex: i, price: bars[i].high, label });
    }
    if (
      bars[i].low < bars[i - 1].low &&
      bars[i].low < bars[i + 1].low &&
      bars[i].low < bars[i - 2].low &&
      bars[i].low < bars[i + 2].low
    ) {
      const prev = swingLows[swingLows.length - 1];
      const tol = Math.max(0.05, bars[i].low * 0.0002);
      const label: 'HL' | 'LL' | 'EQL' | 'INITIAL' = !prev
        ? 'INITIAL'
        : Math.abs(bars[i].low - prev.price) <= tol
          ? 'EQL'
          : bars[i].low > prev.price
            ? 'HL'
            : 'LL';
      swingLows.push({ ts: bars[i].ts, confirmedAtTs: confirmTs, barIndex: i, price: bars[i].low, label });
    }
  }

  // Chronological HH/HL/LH/LL swing sequence (strictly confirmed pivots only)
  const hhHlSequence = [
    ...swingHighs.map((s) => ({ kind: 'HIGH' as const, label: s.label, price: s.price, eventTs: s.ts, confirmedAtTs: s.confirmedAtTs, confirmed: true })),
    ...swingLows.map((s) => ({ kind: 'LOW' as const, label: s.label, price: s.price, eventTs: s.ts, confirmedAtTs: s.confirmedAtTs, confirmed: true })),
  ].sort((a, b) => a.confirmedAtTs - b.confirmedAtTs);

  // Unconfirmed edge candidates in the last CONFIRM_LAG bars (separated from confirmed events to prevent repainting claims)
  const potentialSwings: Array<{ kind: 'HIGH' | 'LOW'; price: number; eventTs: number; confirmed: false; reason: string }> = [];
  if (bars.length >= 4) {
    const tailStart = Math.max(1, bars.length - CONFIRM_LAG);
    for (let i = tailStart; i < bars.length; i++) {
      if (bars[i].high > bars[i - 1].high) {
        potentialSwings.push({ kind: 'HIGH', price: bars[i].high, eventTs: bars[i].ts, confirmed: false, reason: 'AWAITING_RIGHT_CONFIRMATION_BARS' });
      }
      if (bars[i].low < bars[i - 1].low) {
        potentialSwings.push({ kind: 'LOW', price: bars[i].low, eventTs: bars[i].ts, confirmed: false, reason: 'AWAITING_RIGHT_CONFIRMATION_BARS' });
      }
    }
  }

  const lastClose = bars[bars.length - 1].close;
  const supportLevels = swingLows
    .filter((s) => s.price < lastClose)
    .slice(-3)
    .map((s) => s.price);
  const resistanceLevels = swingHighs
    .filter((s) => s.price > lastClose)
    .slice(-3)
    .map((s) => s.price);

  // Supply/Demand zones with real coordinates, confirmation timestamps, mitigation count, freshness, and invalidation
  const evaluateZoneLifecycle = (kind: 'SUPPLY' | 'DEMAND', top: number, bottom: number, originTs: number, confirmedAtTs: number, originIdx: number) => {
    let mitigationCount = 0;
    let invalidated = false;
    let invalidatedAtTs: number | null = null;
    for (let k = originIdx + CONFIRM_LAG + 1; k < bars.length; k++) {
      const b = bars[k];
      if (kind === 'SUPPLY') {
        if (b.close > top) {
          invalidated = true;
          invalidatedAtTs = b.ts;
          break;
        }
        if (b.high >= bottom && b.low <= top) mitigationCount++;
      } else {
        if (b.close < bottom) {
          invalidated = true;
          invalidatedAtTs = b.ts;
          break;
        }
        if (b.low <= top && b.high >= bottom) mitigationCount++;
      }
    }
    const freshness: 'FRESH' | 'MITIGATED' | 'INVALIDATED' = invalidated
      ? 'INVALIDATED'
      : mitigationCount > 0
        ? 'MITIGATED'
        : 'FRESH';
    return {
      top,
      bottom,
      originTs,
      confirmedAtTs,
      mitigationCount,
      mitigated: mitigationCount > 0,
      invalidated,
      invalidatedAtTs,
      freshness,
      breakerCandidate: invalidated,
      invalidationRule: kind === 'SUPPLY' ? 'CLOSE_ABOVE_ZONE_TOP' : 'CLOSE_BELOW_ZONE_BOTTOM',
    };
  };

  const supplyZones =
    atr14 !== null
      ? swingHighs.slice(-2).map((h) => {
          const top = h.price;
          const bottom = Number((h.price - atr14 * 0.45).toFixed(2));
          return evaluateZoneLifecycle('SUPPLY', top, bottom, h.ts, h.confirmedAtTs, h.barIndex);
        })
      : [];
  const demandZones =
    atr14 !== null
      ? swingLows.slice(-2).map((l) => {
          const top = Number((l.price + atr14 * 0.45).toFixed(2));
          const bottom = l.price;
          return evaluateZoneLifecycle('DEMAND', top, bottom, l.ts, l.confirmedAtTs, l.barIndex);
        })
      : [];

  // Strictly causal BOS / CHOCH / MSS detection: only check bars AFTER confirmedAtTs of the swing pivot
  const bosMarkers: Array<{
    ts: number;
    eventTs: number;
    confirmedAtTs: number;
    price: number;
    type: 'BOS' | 'CHOCH';
    direction: 'BULL' | 'BEAR';
    scope: 'INTERNAL' | 'EXTERNAL';
    isMss: boolean;
    confirmed: true;
  }> = [];

  if (swingHighs.length >= 2) {
    const prevHigh = swingHighs[swingHighs.length - 2];
    const breakBar = bars.find((b) => b.ts >= prevHigh.confirmedAtTs && b.close > prevHigh.price);
    if (breakBar) {
      const priorDownward = swingLows.length >= 2 && swingLows[swingLows.length - 1].label === 'LL';
      bosMarkers.push({
        ts: breakBar.ts,
        eventTs: prevHigh.ts,
        confirmedAtTs: breakBar.ts,
        price: prevHigh.price,
        type: priorDownward ? 'CHOCH' : 'BOS',
        direction: 'BULL',
        scope: 'EXTERNAL',
        isMss: priorDownward,
        confirmed: true,
      });
    }
  }
  if (swingLows.length >= 2) {
    const prevLow = swingLows[swingLows.length - 2];
    const breakBar = bars.find((b) => b.ts >= prevLow.confirmedAtTs && b.close < prevLow.price);
    if (breakBar) {
      const priorUpward = swingHighs.length >= 2 && swingHighs[swingHighs.length - 1].label === 'HH';
      bosMarkers.push({
        ts: breakBar.ts,
        eventTs: prevLow.ts,
        confirmedAtTs: breakBar.ts,
        price: prevLow.price,
        type: priorUpward || bosMarkers.length > 0 ? 'CHOCH' : 'BOS',
        direction: 'BEAR',
        scope: 'EXTERNAL',
        isMss: priorUpward,
        confirmed: true,
      });
    }
  }

  // Internal structure over last 30 bars (1-bar pivot lag, strictly causal)
  const internalStart = Math.max(1, bars.length - 30);
  let internalBullBreak: { ts: number; price: number } | null = null;
  let internalBearBreak: { ts: number; price: number } | null = null;
  for (let i = internalStart; i < bars.length - 2; i++) {
    if (bars[i].high > bars[i - 1].high && bars[i].high > bars[i + 1].high) {
      const confTs = bars[i + 1].ts;
      const br = bars.find((b) => b.ts >= confTs && b.close > bars[i].high);
      if (br) internalBullBreak = { ts: br.ts, price: bars[i].high };
    }
    if (bars[i].low < bars[i - 1].low && bars[i].low < bars[i + 1].low) {
      const confTs = bars[i + 1].ts;
      const br = bars.find((b) => b.ts >= confTs && b.close < bars[i].low);
      if (br) internalBearBreak = { ts: br.ts, price: bars[i].low };
    }
  }

  const lastHighLabel = swingHighs[swingHighs.length - 1]?.label ?? null;
  const lastLowLabel = swingLows[swingLows.length - 1]?.label ?? null;
  const swingStructurePattern =
    lastHighLabel === 'HH' && (lastLowLabel === 'HL' || lastLowLabel === 'INITIAL')
      ? 'HH_HL_BULLISH'
      : lastLowLabel === 'LL' && (lastHighLabel === 'LH' || lastHighLabel === 'INITIAL')
        ? 'LH_LL_BEARISH'
        : swingHighs.length < 2 && swingLows.length < 2
          ? 'INSUFFICIENT_SWINGS'
          : 'MIXED_CONSOLIDATION';

  const bias =
    sma20 !== null && sma50 !== null
      ? lastClose > sma20 && sma20 > sma50
        ? 'BULLISH'
        : lastClose < sma20 && sma20 < sma50
          ? 'BEARISH'
          : 'NEUTRAL_RANGE'
      : 'NEUTRAL';

  let volatility = 'UNKNOWN';
  if (atr14 !== null) {
    const relAtrPct = (atr14 / lastClose) * 100;
    volatility = relAtrPct > 0.45 ? 'HIGH_VOLATILITY' : relAtrPct < 0.15 ? 'LOW_VOLATILITY' : 'NORMAL_VOLATILITY';
  }

  const recentHigh = Math.max(...bars.slice(-20).map((b) => b.high));
  const recentLow = Math.min(...bars.slice(-20).map((b) => b.low));
  const liquidityStatus =
    atr14 === null
      ? 'UNVERIFIED'
      : Math.abs(lastClose - recentHigh) < atr14 * 0.5
        ? 'NEAR_BUY_SIDE_LIQUIDITY'
        : Math.abs(lastClose - recentLow) < atr14 * 0.5
          ? 'NEAR_SELL_SIDE_LIQUIDITY'
          : 'BALANCED_LIQUIDITY';

  const dataSource = bars[bars.length - 1].data_source;

  return {
    timeframe,
    available: true,
    status: atrCheck.valid ? ('VERIFIED' as const) : ('DEGRADED_QUALITY' as const),
    isDemo,
    dataSource,
    bias,
    structure: bosMarkers.length > 0 ? `${bosMarkers[bosMarkers.length - 1].type} (${bosMarkers[bosMarkers.length - 1].direction})` : 'CONSOLIDATION',
    swingStructurePattern,
    volatility,
    liquidityStatus,
    atr14,
    atrStatus: atrCheck.status,
    atrGuardReason: atrCheck.reason,
    rsi14,
    rsi14Wilder,
    rsiMethod: 'SIMPLE_SUM_14_LEGACY_COMPAT (Wilder exposed in rsi14Wilder)',
    sma20,
    sma50,
    supportLevels,
    resistanceLevels,
    supplyZones,
    demandZones,
    bosMarkers,
    mssMarkers: bosMarkers.filter((m) => m.isMss),
    internalStructure: {
      latestBullBreak: internalBullBreak,
      latestBearBreak: internalBearBreak,
      confirmationBarsLag: 1,
    },
    externalStructure: {
      swingHighsCount: swingHighs.length,
      swingLowsCount: swingLows.length,
      lastHighLabel,
      lastLowLabel,
      confirmationBarsLag: CONFIRM_LAG,
      causalNoLookahead: true,
    },
    hhHlSequence: hhHlSequence.slice(-12),
    potentialSwings,
    lastPrice: lastClose,
    lastTs: bars[bars.length - 1].ts,
  };
}
