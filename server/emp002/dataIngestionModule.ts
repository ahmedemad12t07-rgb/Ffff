import crypto from 'crypto';
import { db } from '../db.ts';
import { mt5BridgeEngine } from '../engines/mt5BridgeEngine.ts';
import { getUnifiedMarketHealth } from '../engines/unifiedMarketDataHub.ts';
import type {
  Candle,
  Emp002DatasetSplit,
  Emp002OriginTag,
  Emp002Timeframe,
  MarketSource,
  RawCandleInput,
} from './types.ts';

export const TF_DURATION_MS: Record<Emp002Timeframe, number> = {
  M15: 15 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
};

/**
 * External Read-Only Source Adapter Registry Verification
 * Strictly inspects actual runtime environment & unified hub telemetry — never invents live connections.
 */
export function inspectAndSyncMarketSources(): MarketSource[] {
  const now = new Date().toISOString();
  const hasBrokerApi = Boolean(process.env.BROKER_API_URL?.trim());
  const mt5Status = mt5BridgeEngine.getStatus();
  const hasMt5Bridge = mt5Status.configured && mt5Status.source !== 'FREE_FEED' && mt5Status.source !== 'NONE';
  const mt5Live = hasMt5Bridge && mt5Status.connected && mt5Status.cachedAccount?.server === 'MT5-Bridge';
  const unified = getUnifiedMarketHealth();
  const unifiedQuote = unified.unifiedFeed.latestQuote;
  const unifiedConnected =
    !unified.offlineBuildMode &&
    unified.unifiedFeed.operational &&
    unifiedQuote !== null &&
    unifiedQuote.fresh === true;

  // Update external source connection statuses honestly based on real env config (without claiming CONNECTED_LIVE until MT5 Bridge itself is verified)
  db.prepare(
    `UPDATE emp002_sources SET connection_status = ?, connection_evidence = ?, updated_at = ? WHERE source_id = 'SRC-MT5-RO'`
  ).run(
    mt5Live ? 'CONNECTED_LIVE' : 'PENDING',
    mt5Live
      ? `MT5_BRIDGE_URL متصل ونشط (${mt5Status.bridgeUrlMasked}) - تم التحقق من الرصيد والأسعار الحية`
      : hasMt5Bridge
        ? `MT5_BRIDGE_URL مهيأ (${mt5Status.bridgeUrlMasked})؛ في انتظار فحص الاتصال المباشر بجسر MT5 (المسار الاحتياطي المجاني نشط).`
        : 'Adapter interface implemented; MT5_BRIDGE_URL not configured in environment/settings.',
    now
  );
  db.prepare(
    `UPDATE emp002_sources SET connection_status = ?, connection_evidence = ?, updated_at = ? WHERE source_id = 'SRC-BROKER-RO'`
  ).run(
    'PENDING',
    hasBrokerApi
      ? 'BROKER_API_URL configured in server env; live OHLC probe not yet verified (broker disabled under governance).'
      : 'Adapter interface implemented; BROKER_API_URL not configured in environment (read-only governance).',
    now
  );
  db.prepare(
    `UPDATE emp002_sources SET connection_status = ?, connection_evidence = ?, updated_at = ? WHERE source_id = 'SRC-MARKET-API-RO'`
  ).run(
    unifiedConnected ? 'CONNECTED_LIVE' : 'PENDING',
    unifiedConnected
      ? `المركز الموحد للذهب نشط وطازج (${unifiedQuote?.dataSource || 'UNIFIED_XAUUSD'}, mid=$${unifiedQuote?.mid}, age=${unifiedQuote?.ageSeconds}s) | M15=${unified.timeframes.M15.candleCount}, H1=${unified.timeframes.H1.candleCount}, H4=${unified.timeframes.H4.candleCount}`
      : unified.offlineBuildMode
        ? 'OFFLINE_BUILD_MODE نشط — تغذية المركز الموحد في وضع القراءة المحلية فقط.'
        : unifiedQuote && !unifiedQuote.fresh
          ? `آخر تسعيرة متاحة ليست طازجة (age=${unifiedQuote.ageSeconds}s) — لا يُعلن CONNECTED_LIVE.`
          : 'Adapter interface implemented; unified XAUUSD market feed awaiting live sync.',
    now
  );

  return db.prepare(`SELECT * FROM emp002_sources ORDER BY source_id ASC`).all() as MarketSource[];
}

export function probeExternalAdapterHandshake(sourceId: string): {
  source_id: string;
  connection_status: 'PENDING' | 'BLOCKED' | 'CONNECTED_LIVE';
  tested: boolean;
  evidence: string;
  timestamp: string;
} {
  const now = new Date().toISOString();
  if (sourceId === 'SRC-MARKET-API-RO') {
    inspectAndSyncMarketSources();
  }
  const row = db.prepare(`SELECT * FROM emp002_sources WHERE source_id = ?`).get(sourceId) as MarketSource | undefined;
  if (!row) {
    return {
      source_id: sourceId,
      connection_status: 'BLOCKED',
      tested: true,
      evidence: `Unknown source_id: ${sourceId}`,
      timestamp: now,
    };
  }
  if (row.adapter_type === 'CSV_IMPORT' || row.adapter_type === 'DATABASE_SOURCE') {
    return {
      source_id: sourceId,
      connection_status: 'CONNECTED_LIVE', // local store operational
      tested: true,
      evidence: row.connection_evidence,
      timestamp: now,
    };
  }
  if (sourceId === 'SRC-MARKET-API-RO' && row.connection_status === 'CONNECTED_LIVE') {
    return {
      source_id: sourceId,
      connection_status: 'CONNECTED_LIVE',
      tested: true,
      evidence: row.connection_evidence,
      timestamp: now,
    };
  }
  // Honest PENDING report when external credentials/endpoints are not configured
  const envName = row.secret_env_var;
  const val = envName ? process.env[envName]?.trim() : '';
  if (!val) {
    return {
      source_id: sourceId,
      connection_status: 'PENDING',
      tested: true,
      evidence: `EXTERNAL_CREDENTIALS_UNAVAILABLE: ${envName || 'ENDPOINT'} is unset; marking adapter PENDING rather than inventing connection.`,
      timestamp: now,
    };
  }
  return {
    source_id: sourceId,
    connection_status: 'PENDING',
    tested: true,
    evidence: `${envName} present, awaiting authorized live read-only feed verification handshake.`,
    timestamp: now,
  };
}

/**
 * Deterministic CSV Parser for Historical XAUUSD OHLC
 * Preserves null/NaN fields explicitly so validator catches MISSING_VALUES instead of silently casting to 0!
 */
export function parseCsvToEmp002RawCandles(csvText: string): RawCandleInput[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error('ملف CSV فارغ أو لا يحتوي على ترويسة وصفوف كافية.');
  }

  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idxTs = header.findIndex((h) => ['timestamp', 'time', 'date', 'datetime', 'ts'].includes(h));
  const idxO = header.indexOf('open');
  const idxH = header.indexOf('high');
  const idxL = header.indexOf('low');
  const idxC = header.indexOf('close');
  const idxTv = header.findIndex((h) => ['tick_volume', 'volume', 'vol'].includes(h));
  const idxComp = header.findIndex((h) => ['completeness_status', 'complete', 'status'].includes(h));

  if (idxTs < 0 || idxO < 0 || idxH < 0 || idxL < 0 || idxC < 0) {
    throw new Error('أعمدة CSV المطلوبة غير مكتملة (timestamp, open, high, low, close).');
  }

  const parseNumStrict = (raw: string | undefined): number | null => {
    if (raw === undefined) return null;
    const t = raw.trim();
    if (!t || t.toLowerCase() === 'null' || t.toLowerCase() === 'nan') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : Number.NaN;
  };

  const out: RawCandleInput[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const rawComp = idxComp >= 0 ? (cols[idxComp] || 'COMPLETE').toUpperCase() : 'COMPLETE';
    out.push({
      timestamp: cols[idxTs] ?? null,
      open: parseNumStrict(cols[idxO]),
      high: parseNumStrict(cols[idxH]),
      low: parseNumStrict(cols[idxL]),
      close: parseNumStrict(cols[idxC]),
      tick_volume: idxTv >= 0 ? parseNumStrict(cols[idxTv]) : null,
      real_volume: null, // Never confuse Tick Volume with Real Volume
      completeness_status: rawComp === 'INCOMPLETE' || rawComp === 'OPEN' || rawComp === 'FALSE' ? 'INCOMPLETE' : 'COMPLETE',
    });
  }
  return out;
}

/**
 * Deterministic Multi-Pattern Historical Research Fixture Generator
 * ALWAYS tagged SIMULATED_RESEARCH — NEVER labeled as REAL_DATA!
 */
export function generateEmp002ResearchFixture(
  timeframe: Emp002Timeframe,
  count = 160,
  seedOffset = 0,
  anchorEndMs?: number
): RawCandleInput[] {
  const tfMs = TF_DURATION_MS[timeframe];
  const endBase = anchorEndMs ?? Math.floor(Date.now() / tfMs) * tfMs - 2 * tfMs;
  const startBase = endBase - count * tfMs;
  const candles: RawCandleInput[] = [];
  let price = 2642.0 + seedOffset * 1.5;

  for (let i = 0; i < count; i++) {
    const ts = startBase + i * tfMs;
    let open = Number(price.toFixed(2));
    let close = open;
    let high = open;
    let low = open;

    // Seed deterministic rich price action phases across the fixture for empirical testing
    if (i === 18) {
      // Clear Hammer on bearish pullback
      open = Number((price - 0.8).toFixed(2));
      close = Number((open + 1.2).toFixed(2));
      high = Number((close + 0.3).toFixed(2));
      low = Number((open - 6.8).toFixed(2));
    } else if (i === 35) {
      // Clear Doji
      open = Number(price.toFixed(2));
      close = Number((open + 0.15).toFixed(2));
      high = Number((open + 2.6).toFixed(2));
      low = Number((open - 2.5).toFixed(2));
    } else if (i >= 52 && i <= 62) {
      // Compression cluster (narrow ranges)
      const step = i % 2 === 0 ? 0.55 : -0.45;
      close = Number((open + step).toFixed(2));
      high = Number((Math.max(open, close) + 0.55).toFixed(2));
      low = Number((Math.min(open, close) - 0.5).toFixed(2));
    } else if (i === 63) {
      // Expansion / Compression Breakout Marubozu
      close = Number((open + 12.4).toFixed(2));
      high = Number((close + 0.35).toFixed(2));
      low = Number((open - 0.3).toFixed(2));
    } else if (i === 88) {
      // Shooting Star at local top
      open = Number((price + 1.1).toFixed(2));
      close = Number((open - 0.9).toFixed(2));
      high = Number((open + 7.2).toFixed(2));
      low = Number((close - 0.4).toFixed(2));
    } else if (i === 104) {
      // Bearish candle setting up Bullish Engulfing at 105
      close = Number((open - 3.6).toFixed(2));
      high = Number((open + 0.8).toFixed(2));
      low = Number((close - 0.7).toFixed(2));
    } else if (i === 105) {
      // Bullish Engulfing
      open = Number((price - 0.4).toFixed(2));
      close = Number((open + 7.4).toFixed(2));
      high = Number((close + 0.9).toFixed(2));
      low = Number((open - 0.6).toFixed(2));
    } else {
      const regime = i < 45 ? 0.55 : i < 75 ? 1.1 : i < 105 ? -0.95 : 0.6;
      const wave = Math.sin((i + seedOffset) * 0.52) * 3.1 + regime;
      close = Number((open + wave).toFixed(2));
      high = Number((Math.max(open, close) + 1.4 + (i % 3) * 0.45).toFixed(2));
      low = Number((Math.min(open, close) - 1.3 - ((i + 1) % 3) * 0.45).toFixed(2));
    }

    candles.push({
      timestamp: ts,
      open,
      high,
      low,
      close,
      tick_volume: 380 + (i % 19) * 28,
      real_volume: null,
      completeness_status: 'COMPLETE',
      provider: 'SIMULATED_RESEARCH_FIXTURE',
      timezone: 'UTC',
    });
    price = close;
  }
  return candles;
}

export function getSeriesCandlesFromDb(
  seriesId: string,
  options?: { maxEvaluationTimeMs?: number; includeIncomplete?: boolean }
): {
  series: Record<string, unknown> | null;
  candles: Candle[];
  excludedFutureCount: number;
  excludedIncompleteCount: number;
} {
  const series = db.prepare(`SELECT * FROM emp002_series WHERE series_id = ?`).get(seriesId) as Record<string, unknown> | undefined;
  if (!series) {
    return { series: null, candles: [], excludedFutureCount: 0, excludedIncompleteCount: 0 };
  }
  const rows = db
    .prepare(`SELECT * FROM emp002_candles WHERE series_id = ? ORDER BY ts_ms ASC`)
    .all(seriesId) as Array<Record<string, unknown>>;

  let excludedFutureCount = 0;
  let excludedIncompleteCount = 0;
  const candles: Candle[] = [];
  const cutoff = options?.maxEvaluationTimeMs ?? Infinity;

  for (const r of rows) {
    const availMs = Date.parse(String(r.availability_time));
    if (Number.isFinite(cutoff) && availMs > cutoff) {
      excludedFutureCount++;
      continue;
    }
    const comp = String(r.completeness_status) as 'COMPLETE' | 'INCOMPLETE';
    if (!options?.includeIncomplete && comp !== 'COMPLETE') {
      excludedIncompleteCount++;
      continue;
    }
    candles.push({
      candle_id: String(r.candle_id),
      series_id: String(r.series_id),
      instrument: 'XAUUSD',
      timeframe: String(r.timeframe) as Emp002Timeframe,
      ts_ms: Number(r.ts_ms),
      open_time: String(r.open_time),
      close_time: String(r.close_time),
      arrival_time: String(r.arrival_time),
      availability_time: String(r.availability_time),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      tick_volume: r.tick_volume === null ? null : Number(r.tick_volume),
      real_volume: r.real_volume === null ? null : Number(r.real_volume),
      completeness_status: comp,
      quality_state: String(r.quality_state) as Candle['quality_state'],
      quality_flags: JSON.parse(String(r.quality_flags_json || '[]')) as string[],
      provider: String(r.provider),
      timezone: String(r.timezone),
      precision_digits: Number(r.precision_digits),
      tick_size: Number(r.tick_size),
      version: String(r.version),
    });
  }

  return { series, candles, excludedFutureCount, excludedIncompleteCount };
}

export function buildSeriesId(tf: Emp002Timeframe, origin: Emp002OriginTag): string {
  const tag = origin === 'SIMULATED_RESEARCH' ? 'SIM' : origin === 'IMPORTED_HISTORICAL' ? 'CSV' : 'SER';
  return `E2SER-${tf}-${tag}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

export function assignSeriesDatasetSplit(
  seriesId: string,
  split: Emp002DatasetSplit,
  lockFinalTest = false
): Record<string, unknown> {
  const existing = db.prepare(`SELECT * FROM emp002_series WHERE series_id = ?`).get(seriesId) as Record<string, unknown> | undefined;
  if (!existing) throw new Error(`Series ${seriesId} not found.`);
  if (Number(existing.locked_for_final_test) === 1) {
    throw new Error(`SERIES_LOCKED: ${seriesId} is locked for final test evaluation and cannot be reassigned.`);
  }
  db.prepare(`UPDATE emp002_series SET dataset_split = ?, locked_for_final_test = ? WHERE series_id = ?`).run(
    split,
    lockFinalTest || split === 'LOCKED_FINAL_TEST' ? 1 : 0,
    seriesId
  );
  return db.prepare(`SELECT * FROM emp002_series WHERE series_id = ?`).get(seriesId) as Record<string, unknown>;
}
