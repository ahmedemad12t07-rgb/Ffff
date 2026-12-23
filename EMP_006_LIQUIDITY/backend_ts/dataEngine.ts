import crypto from 'crypto';
import fs from 'fs';
import { db } from '../../server/db.ts';
import { getUnifiedMarketHealth } from '../../server/engines/unifiedMarketDataHub.ts';
import { isOfflineBuildMode } from '../../server/offlineMode.ts';
import { getBackblazeB2Status } from '../../server/persistence/backblazeB2Storage.ts';
import {
  appendEmp006AuditLog,
  ensureEmp006Database,
  loadDefaultAlgorithmParams,
  resolveEmp006StoragePath,
  sha256Hex,
} from './db.ts';
import type {
  CsvColumnMapping,
  Emp006Candle,
  Emp006DataIssue,
  Emp006DataQualityStatus,
  Emp006DatasetRecord,
  Emp006SourceType,
  Emp006Timeframe,
} from './types.ts';

const TF_INTERVAL_MS: Record<Emp006Timeframe, number> = {
  M15: 15 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
};

const NY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZoneName: 'short',
});

export function getNyTimeContext(utcMs: number): {
  nyDate: string;
  nyHour: number;
  nyIsDst: boolean;
  session: Emp006Candle['session'];
} {
  const parts = NY_FORMATTER.formatToParts(new Date(utcMs));
  const lookup = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const nyDate = `${lookup.year}-${lookup.month}-${lookup.day}`;
  const nyHour = Number(lookup.hour === '24' ? '0' : lookup.hour);
  const tzName = String(lookup.timeZoneName || '');
  const nyIsDst = tzName.includes('EDT');

  let session: Emp006Candle['session'] = 'ASIA';
  if (nyHour >= 17 && nyHour < 18) session = 'ROLLOVER';
  else if (nyHour >= 18 || nyHour < 3) session = 'ASIA';
  else if (nyHour >= 3 && nyHour < 8) session = 'LONDON';
  else if (nyHour >= 8 && nyHour < 12) session = 'NY_AM';
  else session = 'NY_PM';

  return { nyDate, nyHour, nyIsDst, session };
}

function parseTimestampMs(raw: string): number {
  const trimmed = raw.trim();
  if (/^\d{10}$/.test(trimmed)) return Number(trimmed) * 1000;
  if (/^\d{13}$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed) ? trimmed : `${trimmed}Z`);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function isAlignedToTick(val: number, tickSize: number): boolean {
  const scaled = Math.round(val / tickSize);
  return Math.abs(val - scaled * tickSize) <= 1e-6;
}

export interface IngestDatasetInput {
  name: string;
  timeframe: Emp006Timeframe;
  sourceType: Emp006SourceType;
  isSyntheticDemo?: boolean;
  csvText?: string;
  mapping?: Partial<CsvColumnMapping>;
  candlesInput?: Array<{
    timestamp: string | number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
    bid?: number | null;
    ask?: number | null;
    bidTimestamp?: string | null;
    askTimestamp?: string | null;
    source?: string;
    feedDomain?: 'SPOT_XAUUSD' | 'COMEX_FUTURES';
  }>;
  ownerUid: string;
  actorRole: string;
}

export function ingestAndValidateDataset(input: IngestDatasetInput): {
  dataset: Emp006DatasetRecord;
  duplicateOfDatasetId: string | null;
} {
  ensureEmp006Database();
  const params = loadDefaultAlgorithmParams();
  const expectedInterval = TF_INTERVAL_MS[input.timeframe];
  const isDemo = Boolean(input.isSyntheticDemo || input.sourceType === 'SYNTHETIC_DEMO');

  let rawRows: Array<{
    tsRaw: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    bid: number | null;
    ask: number | null;
    bidTsMs: number | null;
    askTsMs: number | null;
    sourceId: string;
    feedDomain: 'SPOT_XAUUSD' | 'COMEX_FUTURES';
  }> = [];

  if (input.csvText && input.csvText.trim().length > 0) {
    const lines = input.csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) {
      throw new Error('ERR_EMPTY_OR_HEADER_ONLY_CSV');
    }
    const headers = lines[0].split(',').map((h) => h.trim());
    const map: CsvColumnMapping = {
      timestamp: input.mapping?.timestamp || headers.find((h) => /time|date|ts/i.test(h)) || 'timestamp',
      open: input.mapping?.open || headers.find((h) => /^open$/i.test(h)) || 'open',
      high: input.mapping?.high || headers.find((h) => /^high$/i.test(h)) || 'high',
      low: input.mapping?.low || headers.find((h) => /^low$/i.test(h)) || 'low',
      close: input.mapping?.close || headers.find((h) => /^close$/i.test(h)) || 'close',
      volume: input.mapping?.volume || headers.find((h) => /vol/i.test(h)) || 'volume',
      bid: input.mapping?.bid || headers.find((h) => /^bid$/i.test(h)) || 'bid',
      ask: input.mapping?.ask || headers.find((h) => /^ask$/i.test(h)) || 'ask',
      bidTimestamp: input.mapping?.bidTimestamp || headers.find((h) => /bid_ts|bid_time/i.test(h)),
      askTimestamp: input.mapping?.askTimestamp || headers.find((h) => /ask_ts|ask_time/i.test(h)),
      source: input.mapping?.source || headers.find((h) => /^source/i.test(h)),
      feedDomain: input.mapping?.feedDomain || headers.find((h) => /domain|feed/i.test(h)),
    };
    const idx = {
      ts: headers.indexOf(map.timestamp),
      o: headers.indexOf(map.open),
      h: headers.indexOf(map.high),
      l: headers.indexOf(map.low),
      c: headers.indexOf(map.close),
      v: map.volume ? headers.indexOf(map.volume) : -1,
      bid: map.bid ? headers.indexOf(map.bid) : -1,
      ask: map.ask ? headers.indexOf(map.ask) : -1,
      bidTs: map.bidTimestamp ? headers.indexOf(map.bidTimestamp) : -1,
      askTs: map.askTimestamp ? headers.indexOf(map.askTimestamp) : -1,
      src: map.source ? headers.indexOf(map.source) : -1,
      domain: map.feedDomain ? headers.indexOf(map.feedDomain) : -1,
    };
    if (idx.ts < 0 || idx.o < 0 || idx.h < 0 || idx.l < 0 || idx.c < 0) {
      throw new Error(`ERR_CSV_MAPPING_FAILED: Missing required OHLC/timestamp columns (${JSON.stringify(map)})`);
    }

    rawRows = lines.slice(1).map((line) => {
      const cols = line.split(',').map((c) => c.trim());
      const domainVal = idx.domain >= 0 ? cols[idx.domain]?.toUpperCase() : '';
      return {
        tsRaw: cols[idx.ts] || '',
        open: Number(cols[idx.o]),
        high: Number(cols[idx.h]),
        low: Number(cols[idx.l]),
        close: Number(cols[idx.c]),
        volume: idx.v >= 0 && cols[idx.v] !== '' ? Number(cols[idx.v]) : 0,
        bid: idx.bid >= 0 && cols[idx.bid] !== '' ? Number(cols[idx.bid]) : null,
        ask: idx.ask >= 0 && cols[idx.ask] !== '' ? Number(cols[idx.ask]) : null,
        bidTsMs: idx.bidTs >= 0 && cols[idx.bidTs] ? parseTimestampMs(cols[idx.bidTs]) : null,
        askTsMs: idx.askTs >= 0 && cols[idx.askTs] ? parseTimestampMs(cols[idx.askTs]) : null,
        sourceId: idx.src >= 0 && cols[idx.src] ? cols[idx.src] : input.sourceType,
        feedDomain: domainVal === 'COMEX_FUTURES' ? 'COMEX_FUTURES' : 'SPOT_XAUUSD',
      };
    });
  } else if (input.candlesInput && input.candlesInput.length > 0) {
    rawRows = input.candlesInput.map((c) => ({
      tsRaw: String(c.timestamp),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume ?? 0),
      bid: c.bid !== undefined && c.bid !== null ? Number(c.bid) : null,
      ask: c.ask !== undefined && c.ask !== null ? Number(c.ask) : null,
      bidTsMs: c.bidTimestamp ? parseTimestampMs(c.bidTimestamp) : null,
      askTsMs: c.askTimestamp ? parseTimestampMs(c.askTimestamp) : null,
      sourceId: c.source || input.sourceType,
      feedDomain: c.feedDomain || 'SPOT_XAUUSD',
    }));
  } else {
    throw new Error('ERR_NO_MARKET_DATA_PROVIDED');
  }

  // Strictly validate WITHOUT silent repair
  const issues: Emp006DataIssue[] = [];
  const candles: Emp006Candle[] = [];
  const seenSources = new Set<string>();
  const seenDomains = new Set<string>();
  const seenTs = new Set<number>();
  const dstFlags = new Set<boolean>();

  let gapCount = 0;
  let duplicateCount = 0;
  let ohlcViolationCount = 0;
  let jumpOutlierCount = 0;
  let bidAskQuoteCount = 0;
  let quoteDesyncCount = 0;

  let prevTs: number | null = null;
  let prevClose: number | null = null;
  let prevNyIsDst: boolean | null = null;
  let dstTransitionDays = 0;
  const trueRanges: number[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const tsMs = parseTimestampMs(r.tsRaw);
    const utcIso = Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : null;

    if (!Number.isFinite(tsMs)) {
      issues.push({
        code: 'INVALID_TIMESTAMP',
        severity: 'ERROR',
        barIndex: i,
        timestampIso: null,
        message: `Row ${i} has unparseable timestamp "${r.tsRaw}". Silent repair refused.`,
      });
      ohlcViolationCount++;
      continue;
    }

    if (seenTs.has(tsMs)) {
      duplicateCount++;
      issues.push({
        code: 'DUPLICATE_TIMESTAMP',
        severity: 'ERROR',
        barIndex: i,
        timestampIso: utcIso,
        message: `Duplicate timestamp detected at bar ${i} (${utcIso}).`,
      });
    }
    seenTs.add(tsMs);

    if (prevTs !== null) {
      if (tsMs < prevTs) {
        issues.push({
          code: 'UNSORTED_TIMESTAMP',
          severity: 'ERROR',
          barIndex: i,
          timestampIso: utcIso,
          message: `Non-monotonic timestamp at bar ${i}: ${utcIso} < previous ${new Date(prevTs).toISOString()}.`,
        });
      } else {
        const diff = tsMs - prevTs;
        // Allow weekend closure (~48h) on market close without flagging an intra-week gap
        if (diff > expectedInterval * 1.5 && diff < 36 * 3600 * 1000) {
          gapCount++;
          issues.push({
            code: 'MISSING_BAR_GAP',
            severity: 'WARN',
            barIndex: i,
            timestampIso: utcIso,
            message: `Missing bar gap of ${Math.round(diff / 60000)} minutes before ${utcIso}.`,
          });
        }
      }
    }

    const nums = [r.open, r.high, r.low, r.close];
    const invalidNum = nums.some((n) => !Number.isFinite(n) || n <= 0);
    const maxOC = Math.max(r.open, r.close);
    const minOC = Math.min(r.open, r.close);
    if (invalidNum || r.high < maxOC - 1e-8 || r.low > minOC + 1e-8 || r.high < r.low) {
      ohlcViolationCount++;
      issues.push({
        code: 'INVALID_OHLC_STRUCTURE',
        severity: 'ERROR',
        barIndex: i,
        timestampIso: utcIso,
        message: `Invalid OHLC at bar ${i} (O=${r.open}, H=${r.high}, L=${r.low}, C=${r.close}).`,
      });
    }

    if (
      !isAlignedToTick(r.open, params.tickSize) ||
      !isAlignedToTick(r.high, params.tickSize) ||
      !isAlignedToTick(r.low, params.tickSize) ||
      !isAlignedToTick(r.close, params.tickSize)
    ) {
      issues.push({
        code: 'TICK_SIZE_PRECISION_WARN',
        severity: 'WARN',
        barIndex: i,
        timestampIso: utcIso,
        message: `Price precision deviates from XAUUSD tick_size=${params.tickSize} at bar ${i}.`,
      });
    }

    if (prevClose !== null && prevClose > 0) {
      const jumpPct = Math.abs(r.close - prevClose) / prevClose;
      if (jumpPct > 0.04) {
        jumpOutlierCount++;
        issues.push({
          code: 'ABNORMAL_PRICE_JUMP',
          severity: 'WARN',
          barIndex: i,
          timestampIso: utcIso,
          message: `Price jump of ${(jumpPct * 100).toFixed(2)}% detected at bar ${i}.`,
        });
      }
    }

    seenSources.add(r.sourceId);
    seenDomains.add(r.feedDomain);

    let spread: number | null = null;
    let priceBasis: Emp006Candle['priceBasis'] = 'OHLC_PROXY';
    if (r.bid !== null && r.ask !== null) {
      bidAskQuoteCount++;
      if (r.ask < r.bid) {
        quoteDesyncCount++;
        issues.push({
          code: 'INVERTED_BID_ASK',
          severity: 'ERROR',
          barIndex: i,
          timestampIso: utcIso,
          message: `Inverted quote ask (${r.ask}) < bid (${r.bid}) at bar ${i}.`,
        });
      } else {
        spread = Number((r.ask - r.bid).toFixed(4));
        priceBasis = 'BID_ASK_MID';
      }
      if (r.bidTsMs !== null && r.askTsMs !== null) {
        const desyncSec = Math.abs(r.askTsMs - r.bidTsMs) / 1000;
        if (desyncSec > params.microstructure.maxQuoteDesyncSeconds) {
          quoteDesyncCount++;
          issues.push({
            code: 'BID_ASK_TIMESTAMP_DESYNC',
            severity: 'WARN',
            barIndex: i,
            timestampIso: utcIso,
            message: `Bid/Ask timestamps desynchronized by ${desyncSec.toFixed(1)}s (> ${params.microstructure.maxQuoteDesyncSeconds}s).`,
          });
        }
      }
    }

    const tr = prevClose === null
      ? r.high - r.low
      : Math.max(r.high - r.low, Math.abs(r.high - prevClose), Math.abs(r.low - prevClose));
    trueRanges.push(Math.max(tr, params.tickSize));
    const atrSlice = trueRanges.slice(Math.max(0, trueRanges.length - params.atrPeriod));
    const atr = Number((atrSlice.reduce((s, v) => s + v, 0) / atrSlice.length).toFixed(4));

    const nyCtx = getNyTimeContext(tsMs);
    dstFlags.add(nyCtx.nyIsDst);
    if (prevNyIsDst !== null && prevNyIsDst !== nyCtx.nyIsDst) {
      dstTransitionDays++;
    }
    prevNyIsDst = nyCtx.nyIsDst;

    candles.push({
      index: candles.length,
      tsMs,
      utcIso: utcIso!,
      nyDate: nyCtx.nyDate,
      nyHour: nyCtx.nyHour,
      nyIsDst: nyCtx.nyIsDst,
      session: nyCtx.session,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: Number.isFinite(r.volume) ? r.volume : 0,
      bid: r.bid,
      ask: r.ask,
      spread,
      atr,
      sourceId: r.sourceId,
      feedDomain: r.feedDomain,
      priceBasis,
    });

    prevTs = tsMs;
    prevClose = r.close;
  }

  const mixedSourceCount = seenSources.size > 1 ? seenSources.size : 0;
  const comexSpotMixedCount = seenDomains.size > 1 ? seenDomains.size : 0;
  if (mixedSourceCount > 1) {
    issues.push({
      code: 'MIXED_SOURCE_CONTAMINATION',
      severity: 'WARN',
      barIndex: null,
      timestampIso: null,
      message: `Mixed market sources detected (${Array.from(seenSources).join(', ')}).`,
    });
  }
  if (comexSpotMixedCount > 1) {
    issues.push({
      code: 'COMEX_SPOT_MIXED',
      severity: 'ERROR',
      barIndex: null,
      timestampIso: null,
      message: 'COMEX futures and SPOT XAUUSD candles mixed in a single stream. Must isolate domains.',
    });
  }

  const hasError = issues.some((x) => x.severity === 'ERROR') || candles.length < 15;
  const hasWarn = issues.some((x) => x.severity === 'WARN');
  if (candles.length < 15) {
    issues.push({
      code: 'INSUFFICIENT_CANDLE_COUNT',
      severity: 'ERROR',
      barIndex: null,
      timestampIso: null,
      message: `Minimum 15 candles required for ATR-14 liquidity engine; got ${candles.length}.`,
    });
  }
  const qualityStatus: Emp006DataQualityStatus = hasError ? 'BLOCKED' : hasWarn ? 'DEGRADED' : 'VALID';

  const canonicalPayload = JSON.stringify({
    timeframe: input.timeframe,
    sourceType: input.sourceType,
    isSyntheticDemo: isDemo,
    candles: candles.map((c) => [c.utcIso, c.open, c.high, c.low, c.close, c.volume, c.bid, c.ask]),
  });
  const datasetHash = sha256Hex(canonicalPayload);

  // Check duplicate dataset hash idempotently
  const dup = db
    .prepare(`SELECT dataset_id FROM emp006_datasets WHERE dataset_hash = ? LIMIT 1`)
    .get(datasetHash) as { dataset_id: string } | undefined;

  if (dup) {
    const existing = getEmp006DatasetById(dup.dataset_id)!;
    return { dataset: existing, duplicateOfDatasetId: dup.dataset_id };
  }

  const datasetId = `E6DS-${input.timeframe}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const storagePath = resolveEmp006StoragePath('datasets', `${datasetId}.json`);
  const b2Status = getBackblazeB2Status();
  const storageMode: Emp006DatasetRecord['storageMode'] = b2Status.configured
    ? 'BACKBLAZE_B2'
    : 'TEMP_LOCAL_B2_NOT_BOUND';
  const storageTargetUri =
    b2Status.configured && b2Status.bucketName
      ? `b2://${b2Status.bucketName}/emp006/datasets/${datasetId}.json`
      : `local://EMP_006_LIQUIDITY/storage/datasets/${datasetId}.json`;

  const dataset: Emp006DatasetRecord = {
    datasetId,
    name: input.name.trim() || `XAUUSD_${input.timeframe}_${datasetId}`,
    instrument: 'XAUUSD',
    timeframe: input.timeframe,
    sourceType: input.sourceType,
    isSyntheticDemo: isDemo,
    candleCount: candles.length,
    startIso: candles[0]?.utcIso || now,
    endIso: candles[candles.length - 1]?.utcIso || now,
    qualityStatus,
    datasetHash,
    storageMode,
    storagePath,
    gcsTargetUri: storageTargetUri,
    issues,
    stats: {
      gapCount,
      duplicateCount,
      ohlcViolationCount,
      jumpOutlierCount,
      mixedSourceCount,
      comexSpotMixedCount,
      bidAskQuoteCount,
      quoteDesyncCount,
      dstTransitionDays,
    },
    candles,
    ownerUid: input.ownerUid,
    createdAt: now,
  };

  fs.writeFileSync(storagePath, JSON.stringify(dataset, null, 2), 'utf8');

  db.prepare(
    `INSERT INTO emp006_datasets (
      dataset_id, name, instrument, timeframe, source_type, is_synthetic_demo,
      candle_count, start_iso, end_iso, quality_status, dataset_hash,
      storage_mode, storage_path, gcs_target_uri, issues_json, stats_json, candles_json,
      owner_uid, created_at
    ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    dataset.datasetId,
    dataset.name,
    dataset.timeframe,
    dataset.sourceType,
    dataset.isSyntheticDemo ? 1 : 0,
    dataset.candleCount,
    dataset.startIso,
    dataset.endIso,
    dataset.qualityStatus,
    dataset.datasetHash,
    dataset.storageMode,
    dataset.storagePath,
    dataset.gcsTargetUri,
    JSON.stringify(dataset.issues),
    JSON.stringify(dataset.stats),
    JSON.stringify(dataset.candles),
    dataset.ownerUid,
    dataset.createdAt
  );

  appendEmp006AuditLog(input.ownerUid, input.actorRole, 'INGEST_DATASET', dataset.datasetId, {
    timeframe: dataset.timeframe,
    sourceType: dataset.sourceType,
    isSyntheticDemo: dataset.isSyntheticDemo,
    qualityStatus: dataset.qualityStatus,
    datasetHash: dataset.datasetHash,
  });

  return { dataset, duplicateOfDatasetId: null };
}

export function listEmp006Datasets(includeCandles = false): Array<Omit<Emp006DatasetRecord, 'candles'> & { candles?: Emp006Candle[] }> {
  ensureEmp006Database();
  const cols = includeCandles
    ? `*`
    : `dataset_id, name, instrument, timeframe, source_type, is_synthetic_demo, candle_count, start_iso, end_iso, quality_status, dataset_hash, storage_mode, storage_path, gcs_target_uri, issues_json, stats_json, owner_uid, created_at`;
  const rows = db.prepare(`SELECT ${cols} FROM emp006_datasets ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    datasetId: String(r.dataset_id),
    name: String(r.name),
    instrument: 'XAUUSD',
    timeframe: r.timeframe as Emp006Timeframe,
    sourceType: r.source_type as Emp006SourceType,
    isSyntheticDemo: Number(r.is_synthetic_demo) === 1,
    candleCount: Number(r.candle_count),
    startIso: String(r.start_iso),
    endIso: String(r.end_iso),
    qualityStatus: r.quality_status as Emp006DataQualityStatus,
    datasetHash: String(r.dataset_hash),
    storageMode: r.storage_mode as Emp006DatasetRecord['storageMode'],
    storagePath: String(r.storage_path),
    gcsTargetUri: String(r.gcs_target_uri),
    issues: JSON.parse(String(r.issues_json)) as Emp006DataIssue[],
    stats: JSON.parse(String(r.stats_json)) as Emp006DatasetRecord['stats'],
    ownerUid: String(r.owner_uid),
    createdAt: String(r.created_at),
    ...(includeCandles ? { candles: JSON.parse(String(r.candles_json)) as Emp006Candle[] } : {}),
  }));
}

export function getEmp006DatasetById(datasetId: string): Emp006DatasetRecord | null {
  ensureEmp006Database();
  const r = db.prepare(`SELECT * FROM emp006_datasets WHERE dataset_id = ?`).get(datasetId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    datasetId: String(r.dataset_id),
    name: String(r.name),
    instrument: 'XAUUSD',
    timeframe: r.timeframe as Emp006Timeframe,
    sourceType: r.source_type as Emp006SourceType,
    isSyntheticDemo: Number(r.is_synthetic_demo) === 1,
    candleCount: Number(r.candle_count),
    startIso: String(r.start_iso),
    endIso: String(r.end_iso),
    qualityStatus: r.quality_status as Emp006DataQualityStatus,
    datasetHash: String(r.dataset_hash),
    storageMode: r.storage_mode as Emp006DatasetRecord['storageMode'],
    storagePath: String(r.storage_path),
    gcsTargetUri: String(r.gcs_target_uri),
    issues: JSON.parse(String(r.issues_json)) as Emp006DataIssue[],
    stats: JSON.parse(String(r.stats_json)) as Emp006DatasetRecord['stats'],
    candles: JSON.parse(String(r.candles_json)) as Emp006Candle[],
    ownerUid: String(r.owner_uid),
    createdAt: String(r.created_at),
  };
}

/**
 * Generates an explicit SYNTHETIC DEMO DATA fixture with structured BSL/SSL/EQH/EQL sweeps,
 * breakouts, failed breakouts, displacement, and Bid/Ask spread ticks so every analytical screen
 * can be exercised deterministically while OFFLINE_BUILD_MODE = true.
 */
export function generateSyntheticDemoDataset(
  timeframe: Emp006Timeframe,
  barsCount: number,
  ownerUid: string,
  actorRole: string,
  seedTag = 'V3_GOLD'
): Emp006DatasetRecord {
  const safeBars = Math.max(80, Math.min(400, barsCount));
  const stepMs = TF_INTERVAL_MS[timeframe];
  const baseStartMs = Date.UTC(2025, 2, 7, 0, 0, 0); // Includes US DST switch March 9, 2025!
  const candlesInput: NonNullable<IngestDatasetInput['candlesInput']> = [];

  let price = 2912.0;
  for (let i = 0; i < safeBars; i++) {
    const tsMs = baseStartMs + i * stepMs;
    const wave = Math.sin(i * 0.27) * 2.4 + Math.cos(i * 0.13) * 1.6;
    let open = Number(price.toFixed(2));
    let close = Number((price + wave * 0.38).toFixed(2));
    let high = Number((Math.max(open, close) + 0.9 + (i % 4) * 0.25).toFixed(2));
    let low = Number((Math.min(open, close) - 0.85 - (i % 3) * 0.22).toFixed(2));

    // Guarantee clean 3-bar neighborhood for EQH @ 2918.50 (bars 18 & 30) and EQL @ 2906.20 (bars 22 & 34)
    if ((i >= 15 && i <= 21) || (i >= 27 && i <= 33)) {
      if (i === 18 || i === 30) {
        high = 2918.5;
        open = 2916.2;
        close = 2917.1;
        low = 2915.4;
      } else {
        high = Math.min(high, 2916.8);
        open = Math.min(open, 2916.0);
        close = Math.min(close, 2916.2);
      }
    }
    if ((i >= 19 && i <= 25) || (i >= 31 && i <= 37)) {
      if (i === 22 || i === 34) {
        low = 2906.2;
        open = 2908.2;
        close = 2907.6;
        high = Math.max(high, 2909.5);
      } else if (i !== 18 && i !== 30) {
        low = Math.max(low, 2907.8);
        open = Math.max(open, 2908.4);
        close = Math.max(close, 2908.3);
      }
    }
    // Inject bearish BSL sweep + displacement reclaim around bar 42
    if (i === 42) {
      open = 2917.1;
      high = 2920.85;
      low = 2914.9;
      close = 2915.6;
    }
    if (i === 43) {
      open = 2915.6;
      high = 2915.9;
      low = 2908.1;
      close = 2908.8;
    }
    // Inject bullish SSL sweep + strong reversal at bar 56
    if (i === 56) {
      open = 2907.8;
      low = 2903.4;
      high = 2911.2;
      close = 2910.4;
    }
    if (i === 57) {
      open = 2910.4;
      low = 2910.1;
      high = 2918.9;
      close = 2918.1;
    }
    // Inject breakout + continuation around bar 68..70
    if (i === 68) {
      open = 2917.4;
      low = 2917.0;
      high = 2924.8;
      close = 2923.9;
    }
    if (i === 69) {
      open = 2923.9;
      low = 2923.1;
      high = 2929.4;
      close = 2928.6;
    }

    const halfSpread = i % 29 === 0 ? 0.48 : 0.14;
    const mid = (high + low) / 2;
    const bid = Number((mid - halfSpread).toFixed(2));
    const ask = Number((mid + halfSpread).toFixed(2));

    candlesInput.push({
      timestamp: new Date(tsMs).toISOString(),
      open,
      high,
      low,
      close,
      volume: 120 + (i % 19) * 23,
      bid,
      ask,
      bidTimestamp: new Date(tsMs).toISOString(),
      askTimestamp: new Date(tsMs + 400).toISOString(),
      source: `SYNTHETIC_DEMO_${seedTag}`,
      feedDomain: 'SPOT_XAUUSD',
    });

    price = close;
  }

  const { dataset } = ingestAndValidateDataset({
    name: `SYNTHETIC DEMO DATA – XAUUSD ${timeframe} (${safeBars} bars · ${seedTag})`,
    timeframe,
    sourceType: 'SYNTHETIC_DEMO',
    isSyntheticDemo: true,
    candlesInput,
    ownerUid,
    actorRole,
  });

  return dataset;
}

export interface LiveFeedAdapterStatus {
  offlineBuildMode: boolean;
  connected: boolean;
  provider: 'TWELVE_DATA' | 'DERIV_WS' | 'UNIFIED_XAUUSD_HUB' | 'DISCONNECTED';
  status: 'OFFLINE_BUILD_MODE_ACTIVE' | 'CONNECTED_UNIFIED_HUB' | 'NOT_CONFIGURED' | 'READY_NO_AUTOMATIC_FETCH';
  message: string;
}

export function getLiveMarketAdapterStatus(): LiveFeedAdapterStatus {
  if (isOfflineBuildMode()) {
    return {
      offlineBuildMode: true,
      connected: false,
      provider: 'DISCONNECTED',
      status: 'OFFLINE_BUILD_MODE_ACTIVE',
      message: 'OFFLINE_BUILD_MODE = true is active. External market requests to Deriv / Twelve Data are strictly disabled.',
    };
  }
  const unified = getUnifiedMarketHealth();
  const hasKey = Boolean(process.env.INSTITUTIONAL_API_KEY?.trim() || process.env.TWELVE_DATA_API_KEY?.trim());
  const hubConnected =
    unified.unifiedFeed.operational ||
    unified.primaryDriveSource.connected ||
    unified.unifiedFeed.latestQuote !== null;
  if (hubConnected) {
    const provider = unified.primaryDriveSource.connected ? 'DERIV_WS' : 'UNIFIED_XAUUSD_HUB';
    return {
      offlineBuildMode: false,
      connected: true,
      provider,
      status: 'CONNECTED_UNIFIED_HUB',
      message: `Unified XAUUSD Hub active (${unified.unifiedFeed.activeQuoteSource || 'Deriv WS / Yahoo GC=F'}; M15=${unified.timeframes.M15.candleCount}, H1=${unified.timeframes.H1.candleCount}, H4=${unified.timeframes.H4.candleCount}). Twelve Data key optional.`,
    };
  }
  return {
    offlineBuildMode: false,
    connected: false,
    provider: hasKey ? 'TWELVE_DATA' : 'DERIV_WS',
    status: 'READY_NO_AUTOMATIC_FETCH',
    message: hasKey
      ? 'Twelve Data + Unified Hub ready; use manual sync endpoint to import verified bars.'
      : 'Unified Drive/Deriv + Free XAUUSD Hub ready; use /api/emp006/datasets/sync-live to import single-source bars.',
  };
}
