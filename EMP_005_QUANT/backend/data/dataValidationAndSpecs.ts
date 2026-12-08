import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import type {
  Emp005CandleBar,
  Emp005DataOrigin,
  Emp005DataQualityStatus,
  Emp005InstrumentSpec,
  Emp005Timeframe,
} from '../../database/schemas/entities.ts';
import { sha256Hex, writeEmp005Artifact } from '../storage/artifactStore.ts';

export interface Emp005DataQualityReport {
  qualityStatus: Emp005DataQualityStatus;
  totalRows: number;
  validRows: number;
  invalidOhlcCount: number;
  duplicateCount: number;
  outOfOrderCount: number;
  gapCount: number;
  missingTimestamps: string[];
  spikeCount: number;
  bidAskViolationCount: number;
  blockingReasons: string[];
  warnings: string[];
  completenessPct: number;
}

const TF_MS: Record<Emp005Timeframe, number> = {
  M15: 15 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
};

export function parseEmp005CsvToCandles(csvText: string): Emp005CandleBar[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('ERR_EMPTY_CSV: At least header row and 1 candle row required.');
  }
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idxTime = headers.findIndex((h) => ['timestamp', 'timestamp_utc', 'time', 'date', 'datetime'].includes(h));
  const idxOpen = headers.indexOf('open');
  const idxHigh = headers.indexOf('high');
  const idxLow = headers.indexOf('low');
  const idxClose = headers.indexOf('close');
  const idxVol = headers.findIndex((h) => ['volume', 'tick_volume', 'vol'].includes(h));
  const idxSpread = headers.indexOf('spread');

  if (idxTime < 0 || idxOpen < 0 || idxHigh < 0 || idxLow < 0 || idxClose < 0) {
    throw new Error('ERR_INVALID_CSV_SCHEMA: Required columns timestamp, open, high, low, close.');
  }

  const candles: Emp005CandleBar[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const rawTs = cols[idxTime];
    const parsedMs = /^\d+$/.test(rawTs)
      ? Number(rawTs) > 1e12
        ? Number(rawTs)
        : Number(rawTs) * 1000
      : Date.parse(rawTs);
    const open = Number(cols[idxOpen]);
    const high = Number(cols[idxHigh]);
    const low = Number(cols[idxLow]);
    const close = Number(cols[idxClose]);
    const volume = idxVol >= 0 ? Number(cols[idxVol] ?? 0) : 100;
    const spread = idxSpread >= 0 && cols[idxSpread] !== '' ? Number(cols[idxSpread]) : undefined;

    candles.push({
      tsMs: parsedMs,
      timestampUtc: Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : `INVALID(${rawTs})`,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
      spread: spread !== undefined && Number.isFinite(spread) ? spread : undefined,
    });
  }
  return candles;
}

export function validateEmp005Candles(
  candles: Emp005CandleBar[],
  timeframe: Emp005Timeframe
): Emp005DataQualityReport {
  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      qualityStatus: 'INVALID',
      totalRows: 0,
      validRows: 0,
      invalidOhlcCount: 0,
      duplicateCount: 0,
      outOfOrderCount: 0,
      gapCount: 0,
      missingTimestamps: [],
      spikeCount: 0,
      bidAskViolationCount: 0,
      blockingReasons: ['EMPTY_DATASET: Zero candles provided.'],
      warnings: [],
      completenessPct: 0,
    };
  }

  let invalidOhlcCount = 0;
  let duplicateCount = 0;
  let outOfOrderCount = 0;
  let gapCount = 0;
  let spikeCount = 0;
  let bidAskViolationCount = 0;
  const missingTimestamps: string[] = [];
  const seenTs = new Set<number>();
  let prevTs: number | null = null;
  let prevClose: number | null = null;
  const expectedStep = TF_MS[timeframe];

  for (const c of candles) {
    const finiteOhlc =
      Number.isFinite(c.tsMs) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close);

    const positive = c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0;
    const geomValid = c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close) && c.low <= c.high;

    if (!finiteOhlc || !positive || !geomValid) {
      invalidOhlcCount++;
    }
    if (c.bid !== undefined && c.ask !== undefined && (!Number.isFinite(c.bid) || !Number.isFinite(c.ask) || c.bid > c.ask)) {
      bidAskViolationCount++;
    }
    if (seenTs.has(c.tsMs)) {
      duplicateCount++;
    } else {
      seenTs.add(c.tsMs);
    }

    if (prevTs !== null) {
      if (c.tsMs < prevTs) {
        outOfOrderCount++;
      } else if (c.tsMs > prevTs + expectedStep * 1.05) {
        // Ignore expected weekend close gaps (~48h) in XAUUSD while flagging intraday/missing gaps
        const diffMs = c.tsMs - prevTs;
        const isWeekendGap = diffMs >= 44 * 3600_000 && diffMs <= 56 * 3600_000;
        if (!isWeekendGap) {
          const missedBars = Math.min(20, Math.round(diffMs / expectedStep) - 1);
          gapCount += Math.max(1, missedBars);
          if (missingTimestamps.length < 25) {
            missingTimestamps.push(new Date(prevTs + expectedStep).toISOString());
          }
        }
      }
    }

    if (prevClose !== null && prevClose > 0 && Number.isFinite(c.close)) {
      const pctMove = Math.abs(c.close - prevClose) / prevClose;
      if (pctMove > 0.08) {
        spikeCount++;
      }
    }

    if (Number.isFinite(c.tsMs)) prevTs = c.tsMs;
    if (Number.isFinite(c.close) && c.close > 0) prevClose = c.close;
  }

  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  if (invalidOhlcCount > 0) blockingReasons.push(`INVALID_OHLC_ROWS (${invalidOhlcCount})`);
  if (duplicateCount > 0) blockingReasons.push(`DUPLICATE_TIMESTAMPS (${duplicateCount})`);
  if (outOfOrderCount > 0) blockingReasons.push(`OUT_OF_ORDER_TIMESTAMPS (${outOfOrderCount})`);
  if (bidAskViolationCount > 0) blockingReasons.push(`BID_EXCEEDS_ASK (${bidAskViolationCount})`);
  if (candles.length < 20) warnings.push(`LOW_BAR_COUNT (${candles.length} bars)`);
  if (gapCount > 0) warnings.push(`MISSING_TIMESTAMPS_DETECTED (${gapCount} missing bars)`);
  if (spikeCount > 0) warnings.push(`ABNORMAL_PRICE_SPIKES (${spikeCount})`);

  const validRows = Math.max(0, candles.length - invalidOhlcCount - duplicateCount);
  const completenessPct = Number(((validRows / (candles.length + gapCount)) * 100).toFixed(2));

  let qualityStatus: Emp005DataQualityStatus = 'EXCELLENT';
  if (blockingReasons.length > 0) {
    qualityStatus = 'INVALID';
  } else if (gapCount > Math.max(3, candles.length * 0.05) || spikeCount > 2 || candles.length < 30) {
    qualityStatus = 'DEGRADED';
  } else if (gapCount > 0 || spikeCount > 0) {
    qualityStatus = 'ACCEPTABLE';
  }

  return {
    qualityStatus,
    totalRows: candles.length,
    validRows,
    invalidOhlcCount,
    duplicateCount,
    outOfOrderCount,
    gapCount,
    missingTimestamps,
    spikeCount,
    bidAskViolationCount,
    blockingReasons,
    warnings,
    completenessPct,
  };
}

export function persistEmp005Dataset(params: {
  datasetVersion: string;
  timeframe: Emp005Timeframe;
  sourceName: string;
  originTag: Emp005DataOrigin;
  candles: Emp005CandleBar[];
  actorId: string;
  actorRole: string;
  splitLocked?: boolean;
}) {
  ensureEmp005Database();
  const report = validateEmp005Candles(params.candles, params.timeframe);
  const datasetId = `E5DS-${params.timeframe}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  const dataHash = sha256Hex({
    instrument: 'XAUUSD',
    timeframe: params.timeframe,
    originTag: params.originTag,
    candles: params.candles,
  });

  const artifact = writeEmp005Artifact('datasets', `${datasetId}.json`, {
    datasetId,
    datasetVersion: params.datasetVersion,
    instrument: 'XAUUSD',
    timeframe: params.timeframe,
    sourceName: params.sourceName,
    originTag: params.originTag,
    dataHash,
    qualityReport: report,
    candles: params.candles,
    createdAt: now,
  });

  db.prepare(
    `INSERT INTO emp005_datasets (
      dataset_id, dataset_version, instrument, timeframe, source_name, origin_tag,
      candle_count, quality_status, quality_report_json, data_hash, storage_uri, candles_json,
      split_locked, created_by, created_at
    ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    datasetId,
    params.datasetVersion,
    params.timeframe,
    params.sourceName,
    params.originTag,
    params.candles.length,
    report.qualityStatus,
    JSON.stringify(report),
    dataHash,
    artifact.uri,
    JSON.stringify(params.candles),
    params.splitLocked ? 1 : 0,
    params.actorId,
    now
  );

  const manifestId = `MAN-${datasetId}`;
  const manifestObj = {
    manifestId,
    datasetId,
    dataHash,
    artifactSha256: artifact.sha256,
    storageUri: artifact.uri,
    bytes: artifact.bytes,
    candleCount: params.candles.length,
    originTag: params.originTag,
    qualityStatus: report.qualityStatus,
    createdAt: now,
  };
  db.prepare(
    `INSERT INTO emp005_dataset_manifests (manifest_id, dataset_id, manifest_json, manifest_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(manifestId, datasetId, JSON.stringify(manifestObj), sha256Hex(manifestObj), now);

  appendEmp005AuditLog(params.actorId, params.actorRole, 'INGEST_DATASET', 'emp005_datasets', datasetId, {
    timeframe: params.timeframe,
    originTag: params.originTag,
    qualityStatus: report.qualityStatus,
    dataHash,
  });

  return {
    datasetId,
    manifestId,
    dataHash,
    storageUri: artifact.uri,
    qualityReport: report,
  };
}

export function importMarketDbToEmp005Dataset(
  timeframe: Emp005Timeframe,
  actorId: string,
  actorRole: string
) {
  ensureEmp005Database();
  const rows = db
    .prepare(
      `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo
       FROM market_data
       WHERE symbol = 'XAUUSD' AND timeframe = ?
       ORDER BY ts ASC`
    )
    .all(timeframe) as Array<{
    ts: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    spread: number | null;
    data_source: string;
    is_demo: number;
  }>;

  if (rows.length === 0) {
    throw new Error(`ERR_NO_MARKET_DATA: No XAUUSD ${timeframe} bars stored in market_data. Sync Twelve Data or Deriv feed first.`);
  }

  const allReal = rows.every((r) => r.is_demo === 0);
  const originTag: Emp005DataOrigin = allReal ? 'REAL_MARKET_DATA' : 'IMPORTED_HISTORICAL';
  const candles: Emp005CandleBar[] = rows.map((r) => ({
    tsMs: r.ts,
    timestampUtc: new Date(r.ts).toISOString(),
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
    spread: r.spread ?? 0.25,
    bid: Number((r.close - (r.spread ?? 0.25) / 2).toFixed(3)),
    ask: Number((r.close + (r.spread ?? 0.25) / 2).toFixed(3)),
  }));

  return persistEmp005Dataset({
    datasetVersion: `MKTDB-${timeframe}-${new Date().toISOString().slice(0, 10)}`,
    timeframe,
    sourceName: rows[rows.length - 1].data_source || 'MARKET_DB',
    originTag,
    candles,
    actorId,
    actorRole,
  });
}

/**
 * Generates an explicitly labeled SYNTHETIC_TEST_DATA XAUUSD fixture for deterministic research & verification.
 * Never tagged as real market data.
 */
export function buildSyntheticResearchXauusdCandles(
  count = 240,
  timeframe: Emp005Timeframe = 'M15',
  seed = 42,
  mode: 'MIXED_TREND_RANGE' | 'PURE_NOISE' = 'MIXED_TREND_RANGE'
): Emp005CandleBar[] {
  const stepMs = TF_MS[timeframe];
  const startMs = Date.UTC(2025, 0, 6, 0, 0, 0);
  let state = seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };

  let price = 2640.0;
  const bars: Emp005CandleBar[] = [];
  for (let i = 0; i < count; i++) {
    const tsMs = startMs + i * stepMs;
    const cycle = mode === 'PURE_NOISE' ? 0 : Math.sin(i / 22) * 1.45 + (i % 90 < 45 ? 0.35 : -0.32);
    const shock = (rand() - 0.5) * 3.1;
    const open = Number(price.toFixed(2));
    const close = Number(Math.max(1500, open + cycle + shock).toFixed(2));
    const wickUp = 0.6 + rand() * 1.7;
    const wickDn = 0.6 + rand() * 1.7;
    const high = Number((Math.max(open, close) + wickUp).toFixed(2));
    const low = Number((Math.min(open, close) - wickDn).toFixed(2));
    const spread = 0.25;
    bars.push({
      tsMs,
      timestampUtc: new Date(tsMs).toISOString(),
      open,
      high,
      low,
      close,
      volume: Math.round(120 + rand() * 480),
      spread,
      bid: Number((close - spread / 2).toFixed(2)),
      ask: Number((close + spread / 2).toFixed(2)),
    });
    price = close;
  }
  return bars;
}

export function validateInstrumentSpecCompleteness(specId: string): Emp005InstrumentSpec {
  ensureEmp005Database();
  const row = db
    .prepare(`SELECT * FROM emp005_instrument_specs WHERE spec_id = ?`)
    .get(specId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error(`BLOCKED_MISSING_INSTRUMENT_SPEC: Spec ${specId} does not exist.`);
  }

  const requiredNumericFields = [
    'pip_size',
    'tick_size',
    'tick_value',
    'point_value',
    'contract_size',
    'lot_min',
    'lot_max',
    'lot_step',
    'price_decimals',
    'commission_per_lot',
    'swap_long_points',
    'swap_short_points',
    'margin_requirement_pct',
  ];

  const missing: string[] = [];
  for (const f of requiredNumericFields) {
    if (row[f] === null || row[f] === undefined || !Number.isFinite(Number(row[f]))) {
      missing.push(f);
    }
  }
  if (Number(row.is_complete) !== 1 || missing.length > 0) {
    throw new Error(
      `BLOCKED_MISSING_INSTRUMENT_SPEC: Spec ${specId} is incomplete (missing: ${missing.join(', ') || 'flag is_complete=0'}). Broker specs are mandatory before calculation.`
    );
  }

  return {
    specId: String(row.spec_id),
    symbol: 'XAUUSD',
    version: String(row.version),
    brokerName: String(row.broker_name),
    pipSize: Number(row.pip_size),
    tickSize: Number(row.tick_size),
    tickValue: Number(row.tick_value),
    pointValue: Number(row.point_value),
    contractSize: Number(row.contract_size),
    lotMin: Number(row.lot_min),
    lotMax: Number(row.lot_max),
    lotStep: Number(row.lot_step),
    priceDecimals: Number(row.price_decimals),
    commissionPerLot: Number(row.commission_per_lot),
    swapLongPoints: Number(row.swap_long_points),
    swapShortPoints: Number(row.swap_short_points),
    sessionHoursUtc: JSON.parse(String(row.session_hours_json)),
    marginRequirementPct: Number(row.margin_requirement_pct),
    isComplete: true,
  };
}

export function loadEmp005Dataset(datasetId: string): {
  datasetId: string;
  datasetVersion: string;
  timeframe: Emp005Timeframe;
  sourceName: string;
  originTag: Emp005DataOrigin;
  qualityStatus: Emp005DataQualityStatus;
  dataHash: string;
  splitLocked: boolean;
  candles: Emp005CandleBar[];
} {
  ensureEmp005Database();
  const row = db
    .prepare(`SELECT * FROM emp005_datasets WHERE dataset_id = ?`)
    .get(datasetId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error(`ERR_DATASET_NOT_FOUND: ${datasetId}`);
  }
  return {
    datasetId: String(row.dataset_id),
    datasetVersion: String(row.dataset_version),
    timeframe: String(row.timeframe) as Emp005Timeframe,
    sourceName: String(row.source_name),
    originTag: String(row.origin_tag) as Emp005DataOrigin,
    qualityStatus: String(row.quality_status) as Emp005DataQualityStatus,
    dataHash: String(row.data_hash),
    splitLocked: Number(row.split_locked) === 1,
    candles: JSON.parse(String(row.candles_json)) as Emp005CandleBar[],
  };
}
