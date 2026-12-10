/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Section 5: Instrument Specification Service (XAUUSD Configurable, No Guessing)
 * Section 7: Historical Data Management (CSV, JSON, Parquet Adapter Check, 14 Validations, Synthetic Demo Separation)
 */
import fs from 'node:fs';
import { db } from '../../server/db.ts';
import {
  appendEmp007AuditLog,
  canonicalJsonHash,
  EMP007_MODEL_VERSION,
  ensureEmp007Database,
  getCloudStorageAdapterStatus,
  resolveSafeEmp007StoragePath,
  sha256Hex,
} from './db.ts';
import type {
  DatasetQualityReport,
  DatasetRecord,
  Emp007Timeframe,
  InstrumentSpecification,
  MarketBar,
} from './types.ts';

const TIMEFRAME_MS: Record<Emp007Timeframe, number> = {
  TICK: 1_000,
  M1: 60_000,
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
};

export function createInstrumentSpecification(
  input: Partial<InstrumentSpecification>,
  actorId = 'OWNER',
  actorRole = 'SUPER ADMIN'
): InstrumentSpecification {
  ensureEmp007Database();
  if (input.symbol && input.symbol !== 'XAUUSD') {
    throw new Error('ERR_EXCLUSIVE_INSTRUMENT: EMP-007 operates exclusively on XAUUSD.');
  }

  const missingFields: string[] = [];
  if (!input.contractSize || input.contractSize <= 0) missingFields.push('contractSize');
  if (!input.tickSize || input.tickSize <= 0) missingFields.push('tickSize');
  if (!input.tickValue || input.tickValue <= 0) missingFields.push('tickValue');
  if (input.decimalPrecision === undefined || input.decimalPrecision < 0 || input.decimalPrecision > 8) {
    missingFields.push('decimalPrecision');
  }
  if (!input.quoteCurrency) missingFields.push('quoteCurrency');
  if (!input.accountCurrency) missingFields.push('accountCurrency');
  if (!input.brokerTimezone) missingFields.push('brokerTimezone');
  if (!input.priceFeed) missingFields.push('priceFeed');
  if (!input.effectiveDate) missingFields.push('effectiveDate');

  if (missingFields.length > 0) {
    throw new Error(`ERR_INCOMPLETE_INSTRUMENT_SPEC: Missing required broker parameters [${missingFields.join(', ')}].`);
  }

  const now = new Date().toISOString();
  const specId = input.specId?.trim() || `SPEC-XAUUSD-${Date.now()}`;
  const spec: InstrumentSpecification = {
    specId,
    symbol: 'XAUUSD',
    contractSize: Number(input.contractSize),
    tickSize: Number(input.tickSize),
    tickValue: Number(input.tickValue),
    decimalPrecision: Number(input.decimalPrecision),
    quoteCurrency: String(input.quoteCurrency),
    accountCurrency: String(input.accountCurrency),
    commissionModel: input.commissionModel || { type: 'PER_LOT_ROUND_TURN', rateUsd: 7.0 },
    swapModel: input.swapModel || { longPerLotNightUsd: -6.5, shortPerLotNightUsd: 1.8, tripleSwapDay: 'WEDNESDAY' },
    spreadModel: input.spreadModel || {
      mode: 'DYNAMIC_BY_SESSION',
      baselineSpreadPrice: 0.22,
      londonNySpreadPrice: 0.18,
      asianSpreadPrice: 0.34,
      rolloverSpreadPrice: 0.65,
    },
    tradingSessions: input.tradingSessions || [
      { name: 'ASIAN', startUtcHour: 0, endUtcHour: 7, liquidityProfile: 'LOW' },
      { name: 'LONDON', startUtcHour: 7, endUtcHour: 13, liquidityProfile: 'HIGH' },
      { name: 'OVERLAP', startUtcHour: 13, endUtcHour: 16, liquidityProfile: 'HIGH' },
      { name: 'NEW_YORK', startUtcHour: 16, endUtcHour: 21, liquidityProfile: 'NORMAL' },
      { name: 'ROLLOVER', startUtcHour: 21, endUtcHour: 24, liquidityProfile: 'LOW' },
    ],
    brokerTimezone: String(input.brokerTimezone),
    priceFeed: String(input.priceFeed),
    effectiveDate: String(input.effectiveDate),
    status: 'CONFIGURED',
    missingFields: [],
    createdAt: now,
  };

  db.prepare(
    `INSERT INTO emp007_instrument_specs (
      spec_id, symbol, contract_size, tick_size, tick_value, decimal_precision,
      quote_currency, account_currency, broker_timezone, price_feed, effective_date,
      status, spec_json, created_by, created_at
    ) VALUES (?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIGURED', ?, ?, ?)`
  ).run(
    spec.specId,
    spec.contractSize,
    spec.tickSize,
    spec.tickValue,
    spec.decimalPrecision,
    spec.quoteCurrency,
    spec.accountCurrency,
    spec.brokerTimezone,
    spec.priceFeed,
    spec.effectiveDate,
    JSON.stringify(spec),
    actorId,
    now
  );

  appendEmp007AuditLog(actorId, actorRole, 'CREATE_INSTRUMENT_SPEC', 'emp007_instrument_specs', spec.specId, {
    contractSize: spec.contractSize,
    tickSize: spec.tickSize,
    priceFeed: spec.priceFeed,
  });

  return spec;
}

export function listInstrumentSpecifications(): InstrumentSpecification[] {
  ensureEmp007Database();
  const rows = db.prepare(`SELECT spec_json FROM emp007_instrument_specs ORDER BY created_at DESC`).all() as Array<{
    spec_json: string;
  }>;
  return rows.map((r) => JSON.parse(r.spec_json) as InstrumentSpecification);
}

export function getInstrumentSpecification(specId: string | null): InstrumentSpecification | null {
  if (!specId) return null;
  ensureEmp007Database();
  const row = db.prepare(`SELECT spec_json FROM emp007_instrument_specs WHERE spec_id = ?`).get(specId) as
    | { spec_json: string }
    | undefined;
  return row ? (JSON.parse(row.spec_json) as InstrumentSpecification) : null;
}

function parseRawTimestamp(raw: unknown): { ts: number | null; tzIssue?: string } {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const normalized = raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
    return { ts: normalized };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ts: null };
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return { ts: n < 1e12 ? n * 1000 : n };
    }
    const hasExplicitTz = /(?:Z|[+\-]\d{2}:?\d{2})$/i.test(trimmed);
    const parsed = Date.parse(hasExplicitTz ? trimmed : `${trimmed}Z`);
    if (!Number.isFinite(parsed)) return { ts: null };
    return {
      ts: parsed,
      tzIssue: hasExplicitTz ? undefined : `Timestamp "${trimmed}" lacked explicit timezone offset; normalized as UTC.`,
    };
  }
  return { ts: null };
}

function parseCsvToRawRows(csvText: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    return { headers: [], rows: [] };
  }
  const delimiter = lines[0].includes(';') ? ';' : ',';
  const headers = lines[0].split(delimiter).map((h) => h.trim().toLowerCase());
  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(delimiter).map((c) => c.trim());
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      rec[headers[c]] = cols[c] ?? '';
    }
    rows.push(rec);
  }
  return { headers, rows };
}

export function validateAndIngestHistoricalDataset(params: {
  name: string;
  timeframe: Emp007Timeframe;
  format: 'CSV' | 'JSON' | 'PARQUET_ADAPTER' | 'SYNTHETIC_DEMO';
  rawContent: string | Buffer;
  specId?: string | null;
  isSyntheticDemo?: boolean;
  actorId?: string;
  actorRole?: string;
}): { dataset: DatasetRecord; qualityReport: DatasetQualityReport; bars: MarketBar[] } {
  ensureEmp007Database();
  const actorId = params.actorId || 'OWNER';
  const actorRole = params.actorRole || 'SUPER ADMIN';
  const now = new Date().toISOString();
  const datasetId = `DS7-${params.timeframe}-${Date.now()}`;
  const storageAdapter = getCloudStorageAdapterStatus();

  // Honest Parquet Binary Check
  if (params.format === 'PARQUET_ADAPTER') {
    const buf = Buffer.isBuffer(params.rawContent) ? params.rawContent : Buffer.from(params.rawContent, 'utf8');
    const magic = buf.subarray(0, 4).toString('ascii');
    throw new Error(
      magic === 'PAR1'
        ? 'ERR_PARQUET_BINARY_ADAPTER_NOT_BOUND: Valid PAR1 Parquet header detected, but binary Apache Arrow/Parquet decoding requires an external Python/Arrow worker (not installed in pure Node runtime). Export dataset to CSV or JSON.'
        : 'ERR_PARQUET_INVALID_HEADER: File does not start with valid Parquet PAR1 magic bytes.'
    );
  }

  const rawString = Buffer.isBuffer(params.rawContent) ? params.rawContent.toString('utf8') : params.rawContent;
  const originalExt = params.format === 'JSON' ? 'json' : 'csv';
  const originalFilePath = resolveSafeEmp007StoragePath('originals', `${datasetId}_raw.${originalExt}`);
  fs.writeFileSync(originalFilePath, rawString, 'utf8');

  let rawObjects: Array<Record<string, unknown>> = [];
  let formatValid = true;
  let missingColumns: string[] = [];
  const limitations: string[] = [];

  if (params.format === 'CSV') {
    const parsed = parseCsvToRawRows(rawString);
    const hasTime = parsed.headers.some((h) => ['timestamp', 'ts', 'time', 'date', 'datetime'].includes(h));
    if (!hasTime) missingColumns.push('timestamp|time|ts');
    for (const reqCol of ['open', 'high', 'low', 'close']) {
      if (!parsed.headers.includes(reqCol)) missingColumns.push(reqCol);
    }
    if (parsed.headers.length === 0 || parsed.rows.length === 0) formatValid = false;
    rawObjects = parsed.rows;
  } else {
    try {
      const parsed = JSON.parse(rawString);
      if (Array.isArray(parsed)) {
        rawObjects = parsed as Array<Record<string, unknown>>;
      } else if (parsed && Array.isArray(parsed.bars)) {
        rawObjects = parsed.bars as Array<Record<string, unknown>>;
      } else {
        formatValid = false;
      }
    } catch {
      formatValid = false;
    }
    if (rawObjects.length === 0) {
      formatValid = false;
    } else {
      const keys = Object.keys(rawObjects[0]).map((k) => k.toLowerCase());
      if (!keys.some((k) => ['timestamp', 'ts', 'time', 'date', 'datetime'].includes(k))) {
        missingColumns.push('timestamp|time|ts');
      }
      for (const reqCol of ['open', 'high', 'low', 'close']) {
        if (!keys.includes(reqCol)) missingColumns.push(reqCol);
      }
    }
  }

  const seenTs = new Set<number>();
  const duplicateTimestamps: number[] = [];
  const tzConflictsSet = new Set<string>();
  let invalidPricesCount = 0;
  let missingRecordsCount = 0;
  let chronologicalErrors = 0;
  let ohlcIntegrityErrors = 0;
  const detectedGaps: Array<{ fromTs: number; toTs: number; gapMinutes: number; expectedMinutes: number }> = [];
  const bars: MarketBar[] = [];

  let prevTs: number | null = null;
  const expectedIntervalMs = TIMEFRAME_MS[params.timeframe];

  for (let idx = 0; idx < rawObjects.length; idx++) {
    const rowLower: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawObjects[idx])) {
      rowLower[k.toLowerCase()] = v;
    }
    const tsRaw = rowLower.ts ?? rowLower.timestamp ?? rowLower.time ?? rowLower.datetime ?? rowLower.date;
    const { ts, tzIssue } = parseRawTimestamp(tsRaw);
    if (tzIssue && tzConflictsSet.size < 5) {
      tzConflictsSet.add(tzIssue);
    }

    const open = Number(rowLower.open);
    const high = Number(rowLower.high);
    const low = Number(rowLower.low);
    const close = Number(rowLower.close);
    const spreadPrice = rowLower.spread !== undefined && rowLower.spread !== '' ? Number(rowLower.spread) : 0.22;
    const volume = rowLower.volume !== undefined && rowLower.volume !== '' ? Number(rowLower.volume) : 0;
    const isClosed = rowLower.isclosed === false || rowLower.isclosed === 'false' || rowLower.is_closed === 0 ? false : true;

    if (ts === null) {
      missingRecordsCount++;
      continue;
    }
    if (seenTs.has(ts)) {
      duplicateTimestamps.push(ts);
      continue;
    }
    seenTs.add(ts);

    if (prevTs !== null && ts < prevTs) {
      chronologicalErrors++;
    }
    if (prevTs !== null && ts > prevTs && params.timeframe !== 'TICK') {
      const diff = ts - prevTs;
      // Allow weekend closure (~48-55h) without blocking, but flag regular missing intervals
      if (diff > expectedIntervalMs * 1.5 && diff < 40 * 3600_000) {
        detectedGaps.push({
          fromTs: prevTs,
          toTs: ts,
          gapMinutes: Math.round(diff / 60_000),
          expectedMinutes: Math.round(expectedIntervalMs / 60_000),
        });
      }
    }
    prevTs = ts;

    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 100 && v < 100000)) {
      invalidPricesCount++;
      continue;
    }

    if (high < low || open > high || open < low || close > high || close < low) {
      ohlcIntegrityErrors++;
      continue;
    }

    bars.push({
      ts,
      isoTime: new Date(ts).toISOString(),
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      spreadPrice: Number.isFinite(spreadPrice) && spreadPrice >= 0 ? Number(spreadPrice.toFixed(3)) : 0.22,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      isClosed,
    });
  }

  // Chronologically sort normalized bars if needed, keeping chronologicalErrors count honest
  bars.sort((a, b) => a.ts - b.ts);

  let qualityStatus: 'VALID' | 'DEGRADED' | 'BLOCKED' = 'VALID';
  if (
    !formatValid ||
    missingColumns.length > 0 ||
    duplicateTimestamps.length > 0 ||
    ohlcIntegrityErrors > 0 ||
    invalidPricesCount > 0 ||
    bars.length < 5
  ) {
    qualityStatus = 'BLOCKED';
    if (duplicateTimestamps.length > 0) limitations.push(`Blocked: ${duplicateTimestamps.length} duplicate timestamps detected.`);
    if (ohlcIntegrityErrors > 0) limitations.push(`Blocked: ${ohlcIntegrityErrors} OHLC integrity violations detected.`);
    if (invalidPricesCount > 0) limitations.push(`Blocked: ${invalidPricesCount} invalid/non-finite prices detected.`);
    if (missingColumns.length > 0) limitations.push(`Blocked: Missing required columns [${missingColumns.join(', ')}].`);
    if (bars.length < 5) limitations.push('Blocked: Fewer than 5 valid normalized bars.');
  } else if (detectedGaps.length > 0 || chronologicalErrors > 0 || missingRecordsCount > 0 || tzConflictsSet.size > 0) {
    qualityStatus = 'DEGRADED';
    if (detectedGaps.length > 0) limitations.push(`Degraded: ${detectedGaps.length} intra-week missing bar gaps detected.`);
    if (chronologicalErrors > 0) limitations.push(`Degraded: ${chronologicalErrors} out-of-order records re-sorted cleanly.`);
    if (tzConflictsSet.size > 0) limitations.push(`Normalized ${tzConflictsSet.size} implicit timestamps to UTC.`);
  }

  const spec = getInstrumentSpecification(params.specId ?? null);
  if (!spec) {
    limitations.push('INSTRUMENT SPECIFICATION MISSING: Dataset has no bound broker specification; money & tick simulations require explicit specification binding.');
  }

  const normalizedVersion = `NORM-V1-${sha256Hex(JSON.stringify(bars)).slice(0, 12)}`;
  const datasetHash = sha256Hex(JSON.stringify({ instrument: 'XAUUSD', timeframe: params.timeframe, bars }));
  const isDemo = Boolean(params.isSyntheticDemo || params.format === 'SYNTHETIC_DEMO');

  const manifestPath = resolveSafeEmp007StoragePath('manifests', `${datasetId}_manifest.json`);
  const datasetPath = resolveSafeEmp007StoragePath('datasets', `${datasetId}_normalized.json`);

  const dataset: DatasetRecord = {
    datasetId,
    name: params.name,
    instrument: 'XAUUSD',
    timeframe: params.timeframe,
    sourceType: isDemo ? 'SYNTHETIC_DEMO' : params.format === 'JSON' ? 'HISTORICAL_JSON' : 'HISTORICAL_CSV',
    dataClass: isDemo ? 'DEMONSTRATION DATA' : 'HISTORICAL_UPLOAD',
    isSyntheticDemo: isDemo,
    specId: spec ? spec.specId : null,
    candleCount: bars.length,
    startTs: bars[0]?.ts ?? null,
    endTs: bars[bars.length - 1]?.ts ?? null,
    qualityStatus,
    datasetHash,
    normalizedVersion,
    originalFilePath,
    storageMode: storageAdapter.mode,
    createdBy: actorId,
    createdAt: now,
  };

  const qualityReport: DatasetQualityReport = {
    reportId: `DQ7-${Date.now()}`,
    datasetId,
    format: params.format,
    formatValid,
    missingColumns,
    duplicateTimestamps,
    invalidPricesCount,
    missingRecordsCount,
    chronologicalErrors,
    ohlcIntegrityErrors,
    timezoneConflicts: Array.from(tzConflictsSet),
    detectedGaps,
    qualityStatus,
    limitations,
    datasetHash,
    originalStoragePath: originalFilePath,
    normalizedVersion,
    createdAt: now,
  };

  fs.writeFileSync(datasetPath, JSON.stringify({ dataset, bars }, null, 2), 'utf8');
  fs.writeFileSync(manifestPath, JSON.stringify(qualityReport, null, 2), 'utf8');

  const insertTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp007_datasets (
        dataset_id, name, instrument, timeframe, source_type, data_class, is_synthetic_demo,
        spec_id, candle_count, start_ts, end_ts, quality_status, dataset_hash,
        normalized_version, original_file_path, storage_mode, created_by, created_at
      ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      dataset.datasetId,
      dataset.name,
      dataset.timeframe,
      dataset.sourceType,
      dataset.dataClass,
      dataset.isSyntheticDemo ? 1 : 0,
      dataset.specId,
      dataset.candleCount,
      dataset.startTs,
      dataset.endTs,
      dataset.qualityStatus,
      dataset.datasetHash,
      dataset.normalizedVersion,
      dataset.originalFilePath,
      dataset.storageMode,
      dataset.createdBy,
      dataset.createdAt
    );

    const insBar = db.prepare(
      `INSERT OR IGNORE INTO emp007_dataset_bars (
        dataset_id, ts, iso_time, open, high, low, close, spread_price, volume, is_closed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const b of bars) {
      insBar.run(datasetId, b.ts, b.isoTime, b.open, b.high, b.low, b.close, b.spreadPrice, b.volume, b.isClosed ? 1 : 0);
    }

    db.prepare(
      `INSERT INTO emp007_data_quality_reports (report_id, dataset_id, quality_status, report_json, dataset_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(qualityReport.reportId, datasetId, qualityStatus, JSON.stringify(qualityReport), datasetHash, now);
  });

  insertTx();

  appendEmp007AuditLog(actorId, actorRole, 'INGEST_DATASET', 'emp007_datasets', datasetId, {
    timeframe: params.timeframe,
    candleCount: bars.length,
    qualityStatus,
    dataClass: dataset.dataClass,
    datasetHash,
  });

  return { dataset, qualityReport, bars };
}

/**
 * Deterministic Synthetic XAUUSD Demonstration Generator (Explicitly labeled DEMONSTRATION DATA).
 * Uses a fixed Mulberry32 PRNG so repeated runs are 100% reproducible.
 */
export function buildSyntheticDemoBars(timeframe: Emp007Timeframe, count: number, seed = 7007): MarketBar[] {
  let state = seed >>> 0;
  const rand = (): number => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const intervalMs = TIMEFRAME_MS[timeframe];
  const startMs = Date.UTC(2026, 1, 2, 0, 0, 0); // Fixed deterministic Monday UTC
  const bars: MarketBar[] = [];
  let price = 2845.0;

  for (let i = 0; i < count; i++) {
    const ts = startMs + i * intervalMs;
    const utcHour = new Date(ts).getUTCHours();
    // Deterministic cyclic wave + microstructure swings + liquidity sweep impulses
    const regimeWave = Math.sin(i / 14) * 2.1 + Math.cos(i / 31) * 1.4;
    const shock = i % 29 === 0 ? (rand() > 0.5 ? 5.2 : -5.4) : (rand() - 0.49) * 3.1;
    const open = Number(price.toFixed(2));
    const close = Number((open + regimeWave * 0.45 + shock).toFixed(2));
    const wickUp = 0.6 + rand() * 2.4;
    const wickDown = 0.6 + rand() * 2.4;
    const high = Number((Math.max(open, close) + wickUp).toFixed(2));
    const low = Number((Math.min(open, close) - wickDown).toFixed(2));
    const spreadPrice = utcHour >= 21 ? 0.62 : utcHour < 7 ? 0.34 : 0.2;
    const volume = Math.round(140 + rand() * 520 + (utcHour >= 13 && utcHour < 16 ? 380 : 0));

    bars.push({
      ts,
      isoTime: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      bidOpen: open,
      bidHigh: high,
      bidLow: low,
      bidClose: close,
      askOpen: Number((open + spreadPrice).toFixed(2)),
      askHigh: Number((high + spreadPrice).toFixed(2)),
      askLow: Number((low + spreadPrice).toFixed(2)),
      askClose: Number((close + spreadPrice).toFixed(2)),
      spreadPrice,
      volume,
      isClosed: true,
    });
    price = close;
  }

  return bars;
}

export function ensureSeededDemoDatasets(): { m15Id: string; h1Id: string; h4Id: string } {
  ensureEmp007Database();
  const existing = db
    .prepare(`SELECT dataset_id, timeframe FROM emp007_datasets WHERE is_synthetic_demo = 1 ORDER BY created_at ASC`)
    .all() as Array<{ dataset_id: string; timeframe: Emp007Timeframe }>;

  const findTf = (tf: Emp007Timeframe) => existing.find((e) => e.timeframe === tf)?.dataset_id;
  let m15Id = findTf('M15');
  let h1Id = findTf('H1');
  let h4Id = findTf('H4');

  if (!m15Id) {
    const bars = buildSyntheticDemoBars('M15', 240, 7015);
    m15Id = validateAndIngestHistoricalDataset({
      name: 'DEMONSTRATION DATA – XAUUSD M15 Synthetic Benchmark (240 Bars)',
      timeframe: 'M15',
      format: 'SYNTHETIC_DEMO',
      rawContent: JSON.stringify(bars),
      specId: 'SPEC-XAUUSD-DEMO-V1',
      isSyntheticDemo: true,
      actorId: 'SYSTEM_BOOTSTRAP',
      actorRole: 'SYSTEM',
    }).dataset.datasetId;
  }
  if (!h1Id) {
    const bars = buildSyntheticDemoBars('H1', 120, 7060);
    h1Id = validateAndIngestHistoricalDataset({
      name: 'DEMONSTRATION DATA – XAUUSD H1 Supporting Context (120 Bars)',
      timeframe: 'H1',
      format: 'SYNTHETIC_DEMO',
      rawContent: JSON.stringify(bars),
      specId: 'SPEC-XAUUSD-DEMO-V1',
      isSyntheticDemo: true,
      actorId: 'SYSTEM_BOOTSTRAP',
      actorRole: 'SYSTEM',
    }).dataset.datasetId;
  }
  if (!h4Id) {
    const bars = buildSyntheticDemoBars('H4', 60, 7240);
    h4Id = validateAndIngestHistoricalDataset({
      name: 'DEMONSTRATION DATA – XAUUSD H4 Higher Timeframe Context (60 Bars)',
      timeframe: 'H4',
      format: 'SYNTHETIC_DEMO',
      rawContent: JSON.stringify(bars),
      specId: 'SPEC-XAUUSD-DEMO-V1',
      isSyntheticDemo: true,
      actorId: 'SYSTEM_BOOTSTRAP',
      actorRole: 'SYSTEM',
    }).dataset.datasetId;
  }

  return { m15Id, h1Id, h4Id };
}

export function listEmp007Datasets(): Array<DatasetRecord & { qualityReport?: DatasetQualityReport }> {
  ensureEmp007Database();
  const rows = db.prepare(`SELECT * FROM emp007_datasets ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const qRow = db
      .prepare(`SELECT report_json FROM emp007_data_quality_reports WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(r.dataset_id) as { report_json: string } | undefined;
    return {
      datasetId: String(r.dataset_id),
      name: String(r.name),
      instrument: 'XAUUSD',
      timeframe: String(r.timeframe) as Emp007Timeframe,
      sourceType: String(r.source_type) as DatasetRecord['sourceType'],
      dataClass: String(r.data_class) as DatasetRecord['dataClass'],
      isSyntheticDemo: Number(r.is_synthetic_demo) === 1,
      specId: r.spec_id ? String(r.spec_id) : null,
      candleCount: Number(r.candle_count),
      startTs: r.start_ts ? Number(r.start_ts) : null,
      endTs: r.end_ts ? Number(r.end_ts) : null,
      qualityStatus: String(r.quality_status) as DatasetRecord['qualityStatus'],
      datasetHash: String(r.dataset_hash),
      normalizedVersion: String(r.normalized_version),
      originalFilePath: String(r.original_file_path),
      storageMode: String(r.storage_mode) as DatasetRecord['storageMode'],
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
      qualityReport: qRow ? (JSON.parse(qRow.report_json) as DatasetQualityReport) : undefined,
    };
  });
}

export function loadDatasetBars(datasetId: string): { dataset: DatasetRecord; bars: MarketBar[]; spec: InstrumentSpecification | null } {
  ensureEmp007Database();
  const dsRow = db.prepare(`SELECT * FROM emp007_datasets WHERE dataset_id = ?`).get(datasetId) as Record<string, unknown> | undefined;
  if (!dsRow) {
    throw new Error(`ERR_DATASET_NOT_FOUND: ${datasetId}`);
  }
  const barRows = db
    .prepare(`SELECT ts, iso_time, open, high, low, close, spread_price, volume, is_closed FROM emp007_dataset_bars WHERE dataset_id = ? ORDER BY ts ASC`)
    .all(datasetId) as Array<Record<string, unknown>>;

  const bars: MarketBar[] = barRows.map((b) => {
    const spreadPrice = Number(b.spread_price);
    const open = Number(b.open);
    const high = Number(b.high);
    const low = Number(b.low);
    const close = Number(b.close);
    return {
      ts: Number(b.ts),
      isoTime: String(b.iso_time),
      open,
      high,
      low,
      close,
      bidOpen: open,
      bidHigh: high,
      bidLow: low,
      bidClose: close,
      askOpen: Number((open + spreadPrice).toFixed(3)),
      askHigh: Number((high + spreadPrice).toFixed(3)),
      askLow: Number((low + spreadPrice).toFixed(3)),
      askClose: Number((close + spreadPrice).toFixed(3)),
      spreadPrice,
      volume: Number(b.volume),
      isClosed: Number(b.is_closed) === 1,
    };
  });

  // Compute causal ATR(14) up to each closed bar without future look-ahead
  for (let i = 0; i < bars.length; i++) {
    if (i < 14) continue;
    let sumTr = 0;
    for (let j = i - 13; j <= i; j++) {
      const prevClose = bars[j - 1].close;
      const tr = Math.max(
        bars[j].high - bars[j].low,
        Math.abs(bars[j].high - prevClose),
        Math.abs(bars[j].low - prevClose)
      );
      sumTr += tr;
    }
    bars[i].atr14 = Number((sumTr / 14).toFixed(3));
  }

  const dataset: DatasetRecord = {
    datasetId: String(dsRow.dataset_id),
    name: String(dsRow.name),
    instrument: 'XAUUSD',
    timeframe: String(dsRow.timeframe) as Emp007Timeframe,
    sourceType: String(dsRow.source_type) as DatasetRecord['sourceType'],
    dataClass: String(dsRow.data_class) as DatasetRecord['dataClass'],
    isSyntheticDemo: Number(dsRow.is_synthetic_demo) === 1,
    specId: dsRow.spec_id ? String(dsRow.spec_id) : null,
    candleCount: Number(dsRow.candle_count),
    startTs: dsRow.start_ts ? Number(dsRow.start_ts) : null,
    endTs: dsRow.end_ts ? Number(dsRow.end_ts) : null,
    qualityStatus: String(dsRow.quality_status) as DatasetRecord['qualityStatus'],
    datasetHash: String(dsRow.dataset_hash),
    normalizedVersion: String(dsRow.normalized_version),
    originalFilePath: String(dsRow.original_file_path),
    storageMode: String(dsRow.storage_mode) as DatasetRecord['storageMode'],
    createdBy: String(dsRow.created_by),
    createdAt: String(dsRow.created_at),
  };

  return {
    dataset,
    bars,
    spec: getInstrumentSpecification(dataset.specId),
  };
}
