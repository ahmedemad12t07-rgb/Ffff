import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import type {
  Emp004Candle,
  Emp004Timeframe,
  Emp004ValidationIssue,
  Emp004ValidationReport,
  Emp004VolumeType,
} from '../types/contracts.ts';

const MAX_CSV_BYTES = 5 * 1024 * 1024;
const TF_STEP_MS: Record<Emp004Timeframe, number> = {
  M15: 15 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
};

export interface RawEmp004CandleInput {
  instrument?: string;
  timeframe?: string;
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
  volumeType?: Emp004VolumeType;
  sourceId?: string;
  datasetVersion?: string;
  isClosed?: boolean;
}

export function parseCsvToEmp004Candles(
  csvText: string,
  defaults: {
    timeframe: Emp004Timeframe;
    sourceId?: string;
    datasetVersion?: string;
    volumeType?: Emp004VolumeType;
  }
): RawEmp004CandleInput[] {
  if (Buffer.byteLength(csvText, 'utf8') > MAX_CSV_BYTES) {
    throw new Error('حجم ملف CSV يتجاوز الحد الأقصى المسموح به (5MB).');
  }
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length < 2) {
    throw new Error('ملف CSV يجب أن يحتوي على سطر ترويسة وبيانات شموع صالحة.');
  }

  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idxTs = header.findIndex((h) => ['timestamp', 'timestamp_utc', 'time', 'date', 'datetime'].includes(h));
  const idxO = header.indexOf('open');
  const idxH = header.indexOf('high');
  const idxL = header.indexOf('low');
  const idxC = header.indexOf('close');
  const idxV = header.findIndex((h) => ['volume', 'tick_volume', 'vol'].includes(h));
  const idxClosed = header.findIndex((h) => ['isclosed', 'is_closed', 'closed'].includes(h));
  const idxSource = header.findIndex((h) => ['sourceid', 'source_id', 'provider'].includes(h));
  const idxInst = header.findIndex((h) => ['instrument', 'symbol'].includes(h));

  if (idxTs < 0 || idxO < 0 || idxH < 0 || idxL < 0 || idxC < 0) {
    throw new Error('أعمدة CSV الإلزامية مفقودة: timestamp, open, high, low, close.');
  }

  const out: RawEmp004CandleInput[] = [];
  for (let r = 1; r < lines.length; r++) {
    const cols = lines[r].split(',').map((c) => c.trim());
    if (cols.length < 5) continue;
    const isClosedRaw = idxClosed >= 0 ? cols[idxClosed]?.toLowerCase() : 'true';
    const isClosed = !['false', '0', 'no', 'open', 'provisional'].includes(isClosedRaw);
    out.push({
      instrument: idxInst >= 0 && cols[idxInst] ? cols[idxInst].toUpperCase() : 'XAUUSD',
      timeframe: defaults.timeframe,
      timestamp: cols[idxTs],
      open: Number(cols[idxO]),
      high: Number(cols[idxH]),
      low: Number(cols[idxL]),
      close: Number(cols[idxC]),
      volume: idxV >= 0 && cols[idxV] !== '' ? Number(cols[idxV]) : null,
      volumeType: defaults.volumeType || 'TICK',
      sourceId: idxSource >= 0 && cols[idxSource] ? cols[idxSource] : (defaults.sourceId || 'EMP4-SRC-CSV'),
      datasetVersion: defaults.datasetVersion || 'v1.0.0',
      isClosed,
    });
  }
  return out;
}

export function validateEmp004Dataset(params: {
  instrument?: string;
  timeframe: Emp004Timeframe;
  sourceId: string;
  datasetVersion: string;
  precisionDigits?: number;
  rawCandles: RawEmp004CandleInput[];
  storageMode?: 'TEMP_UPLOAD_CLOUD_STORAGE_NOT_CONFIGURED' | 'SQLITE_LOCAL';
}): {
  report: Emp004ValidationReport;
  closedCandles: Emp004Candle[];
  allCandles: Emp004Candle[];
} {
  const issues: Emp004ValidationIssue[] = [];
  const precisionDigits = params.precisionDigits ?? 2;
  const inst = (params.instrument || 'XAUUSD').toUpperCase();
  if (inst !== 'XAUUSD') {
    issues.push({
      code: 'INVALID_INSTRUMENT',
      severity: 'ERROR',
      message: `الأداة ${inst} مرفوضة: نطاق EMP-004 محصور حصرياً في XAUUSD.`,
    });
  }

  if (!['M15', 'H1', 'H4'].includes(params.timeframe)) {
    issues.push({
      code: 'INVALID_TIMEFRAME',
      severity: 'ERROR',
      message: `الإطار الزمني ${params.timeframe} غير مدعوم. المسموح: M15, H1, H4.`,
    });
  }

  const seenSources = new Set<string>();
  const seenTs = new Set<number>();
  let duplicateCount = 0;
  let prevMs = -Infinity;
  const closedCandles: Emp004Candle[] = [];
  const allCandles: Emp004Candle[] = [];
  const missingTimestamps: string[] = [];

  for (let i = 0; i < params.rawCandles.length; i++) {
    const raw = params.rawCandles[i];
    if (raw.instrument && raw.instrument.toUpperCase() !== 'XAUUSD') {
      issues.push({
        code: 'INVALID_INSTRUMENT',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `الصف ${i}: أداة غير مصرح بها (${raw.instrument}).`,
      });
      continue;
    }

    const rowSource = raw.sourceId || params.sourceId;
    seenSources.add(rowSource);
    if (seenSources.size > 1) {
      issues.push({
        code: 'MIXED_SOURCE_FORBIDDEN',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `يُمنع دمج مزودي XAUUSD مختلفين في نفس المجموعة دون تسوية صريحة (${Array.from(seenSources).join(', ')}).`,
      });
    }

    const ms = Date.parse(raw.timestamp);
    if (!Number.isFinite(ms)) {
      issues.push({
        code: 'INVALID_TIMESTAMP',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `الصف ${i}: طابع زمني غير صالح (${raw.timestamp}).`,
      });
      continue;
    }

    if (seenTs.has(ms)) {
      duplicateCount++;
      issues.push({
        code: 'DUPLICATE_TIMESTAMP',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `طابع زمني مكرر عند ${raw.timestamp}.`,
      });
      continue;
    }
    seenTs.add(ms);

    if (ms < prevMs) {
      issues.push({
        code: 'OUT_OF_ORDER_TIMESTAMP',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `ترتيب زمني معكوس عند ${raw.timestamp}.`,
      });
    }

    // Gap detection for closed consecutive cadence (ignoring regular FX weekend close >= 44h)
    const stepMs = TF_STEP_MS[params.timeframe] ?? 15 * 60 * 1000;
    if (prevMs > 0 && ms - prevMs > stepMs && ms - prevMs < 40 * 60 * 60 * 1000) {
      let cursor = prevMs + stepMs;
      let cap = 0;
      while (cursor < ms && cap < 32) {
        missingTimestamps.push(new Date(cursor).toISOString());
        cursor += stepMs;
        cap++;
      }
    }
    prevMs = ms;

    const { open, high, low, close } = raw;
    if (![open, high, low, close].every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      issues.push({
        code: 'NON_FINITE_OHLC',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `قيم OHLC غير منتهية أو سالبة/صفرية عند ${raw.timestamp}.`,
      });
      continue;
    }

    if (high < low || high < open || high < close || low > open || low > close) {
      issues.push({
        code: 'INVALID_OHLC_RELATION',
        severity: 'ERROR',
        index: i,
        timestamp: raw.timestamp,
        message: `علاقة OHLC باطلة عند ${raw.timestamp} (O=${open}, H=${high}, L=${low}, C=${close}).`,
      });
      continue;
    }

    // Precision check (flag if decimals exceed precisionDigits + 2 beyond standard gold tick)
    const scale = Math.pow(10, precisionDigits + 2);
    if ([open, high, low, close].some((v) => Math.abs(v * scale - Math.round(v * scale)) > 1e-4)) {
      issues.push({
        code: 'INVALID_PRECISION',
        severity: 'WARNING',
        index: i,
        timestamp: raw.timestamp,
        message: `دقة عشرية غير معتادة مقارنة بدقة المصدر (${precisionDigits}).`,
      });
    }

    const candle: Emp004Candle = {
      instrument: 'XAUUSD',
      timeframe: params.timeframe,
      timestamp: new Date(ms).toISOString(),
      open,
      high,
      low,
      close,
      volume: raw.volume ?? null,
      volumeType: raw.volumeType || 'TICK',
      sourceId: params.sourceId,
      datasetVersion: params.datasetVersion,
      isClosed: raw.isClosed !== false,
    };
    allCandles.push(candle);

    if (!candle.isClosed) {
      issues.push({
        code: 'INCOMPLETE_CANDLE_EXCLUDED',
        severity: 'WARNING',
        index: i,
        timestamp: candle.timestamp,
        message: `تم عزل شمعة غير مكتملة (${candle.timestamp}) عن الحسابات النهائية.`,
      });
    } else {
      closedCandles.push(candle);
    }
  }

  if (missingTimestamps.length > 0) {
    issues.push({
      code: 'MISSING_CANDLE_GAP',
      severity: 'WARNING',
      message: `تم رصد ${missingTimestamps.length} فجوة زمنية مفقودة بدون تعويض تلقائي.`,
    });
  }

  if (closedCandles.length < 2) {
    issues.push({
      code: 'INSUFFICIENT_OBSERVATIONS',
      severity: 'ERROR',
      message: `عدد الشموع المكتملة (${closedCandles.length}) غير كافٍ.`,
    });
  }

  const hasErrors = issues.some((x) => x.severity === 'ERROR');
  const hasWarnings = issues.some((x) => x.severity === 'WARNING');
  const blocked = hasErrors;
  const operationalState = blocked ? 'DATA INVALID' : hasWarnings ? 'DEGRADED' : 'NORMAL';

  const fingerprintSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ instrument: 'XAUUSD', timeframe: params.timeframe, sourceId: params.sourceId, candles: allCandles }))
    .digest('hex');

  return {
    report: {
      valid: !blocked,
      blocked,
      operationalState,
      instrument: 'XAUUSD',
      timeframe: params.timeframe,
      sourceId: params.sourceId,
      datasetVersion: params.datasetVersion,
      totalRows: params.rawCandles.length,
      closedCandleCount: closedCandles.length,
      incompleteCandleCount: allCandles.length - closedCandles.length,
      missingGapCount: missingTimestamps.length,
      duplicateCount,
      precisionDigits,
      fingerprintSha256,
      storageMode: params.storageMode || 'SQLITE_LOCAL',
      issues,
      missingTimestamps,
    },
    closedCandles,
    allCandles,
  };
}

export function persistEmp004Dataset(
  params: {
    instrument?: string;
    timeframe: Emp004Timeframe;
    sourceId: string;
    datasetVersion?: string;
    precisionDigits?: number;
    rawCandles: RawEmp004CandleInput[];
    storageMode?: 'TEMP_UPLOAD_CLOUD_STORAGE_NOT_CONFIGURED' | 'SQLITE_LOCAL';
  },
  actorId: string
): {
  datasetId: string;
  validationReport: Emp004ValidationReport;
  closedCandleCount: number;
} {
  const version = params.datasetVersion || `v1.${Date.now()}`;
  const validated = validateEmp004Dataset({
    instrument: params.instrument,
    timeframe: params.timeframe,
    sourceId: params.sourceId,
    datasetVersion: version,
    precisionDigits: params.precisionDigits,
    rawCandles: params.rawCandles,
    storageMode: params.storageMode,
  });

  const datasetId = `DS4-${params.timeframe}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const status = validated.report.blocked ? 'BLOCKED' : validated.report.operationalState === 'DEGRADED' ? 'DEGRADED' : 'VALID';

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp004_datasets (
        dataset_id, dataset_version, instrument, timeframe, source_id, volume_type,
        total_rows, closed_candles, incomplete_candles, missing_gaps, duplicate_count,
        precision_digits, validation_status, operational_state, storage_mode,
        fingerprint_sha256, report_json, created_by, created_at
      ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      datasetId,
      version,
      params.timeframe,
      params.sourceId,
      params.rawCandles[0]?.volumeType || 'TICK',
      validated.report.totalRows,
      validated.report.closedCandleCount,
      validated.report.incompleteCandleCount,
      validated.report.missingGapCount,
      validated.report.duplicateCount,
      validated.report.precisionDigits,
      status,
      validated.report.operationalState,
      validated.report.storageMode,
      validated.report.fingerprintSha256,
      JSON.stringify(validated.report),
      actorId,
      now
    );

    if (!validated.report.blocked) {
      const insC = db.prepare(
        `INSERT INTO emp004_candles (
          dataset_id, dataset_version, instrument, timeframe, timestamp,
          open, high, low, close, volume, volume_type, source_id, is_closed
        ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const c of validated.allCandles) {
        insC.run(
          datasetId,
          c.datasetVersion,
          c.timeframe,
          c.timestamp,
          c.open,
          c.high,
          c.low,
          c.close,
          c.volume ?? null,
          c.volumeType,
          c.sourceId,
          c.isClosed ? 1 : 0
        );
      }
    }
  });
  tx();

  return {
    datasetId,
    validationReport: validated.report,
    closedCandleCount: validated.closedCandles.length,
  };
}

export function loadEmp004Dataset(datasetId: string): {
  dataset: Record<string, unknown> | null;
  closedCandles: Emp004Candle[];
  allCandles: Emp004Candle[];
} {
  const ds = db.prepare(`SELECT * FROM emp004_datasets WHERE dataset_id = ?`).get(datasetId) as
    | Record<string, unknown>
    | undefined;
  if (!ds) return { dataset: null, closedCandles: [], allCandles: [] };

  const rows = db
    .prepare(`SELECT * FROM emp004_candles WHERE dataset_id = ? ORDER BY timestamp ASC`)
    .all(datasetId) as Array<{
    instrument: 'XAUUSD';
    timeframe: Emp004Timeframe;
    timestamp: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number | null;
    volume_type: Emp004VolumeType;
    source_id: string;
    dataset_version: string;
    is_closed: number;
  }>;

  const allCandles: Emp004Candle[] = rows.map((r) => ({
    instrument: 'XAUUSD',
    timeframe: r.timeframe,
    timestamp: r.timestamp,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
    volumeType: r.volume_type,
    sourceId: r.source_id,
    datasetVersion: r.dataset_version,
    isClosed: r.is_closed === 1,
  }));

  return {
    dataset: ds,
    allCandles,
    closedCandles: allCandles.filter((c) => c.isClosed),
  };
}

/** Deterministic synthetic research fixture explicitly tagged SQLITE_RESEARCH_FIXTURES (never real market data) */
export function generateEmp004ResearchFixture(
  timeframe: Emp004Timeframe = 'M15',
  count = 180
): RawEmp004CandleInput[] {
  const stepMs = TF_STEP_MS[timeframe];
  const startMs = Date.UTC(2025, 9, 1, 0, 0, 0);
  const candles: RawEmp004CandleInput[] = [];
  let price = 2640.0;

  for (let i = 0; i < count; i++) {
    // Deterministic multi-regime pattern (trend, pullback, shock, compression)
    const cycle = Math.sin(i * 0.14) * 2.2 + Math.cos(i * 0.05) * 1.4;
    const trend = i < count * 0.45 ? 0.45 : i < count * 0.72 ? -0.35 : 0.25;
    const shock = i === Math.floor(count * 0.8) ? 7.5 : 0;
    const delta = trend + cycle * 0.45 + shock;
    const open = Number(price.toFixed(2));
    const close = Number((open + delta).toFixed(2));
    const wickPad = i > count * 0.6 && i < count * 0.7 ? 0.55 : Math.abs(shock) > 0 ? 3.2 : 1.35;
    const high = Number((Math.max(open, close) + wickPad + Math.abs(Math.sin(i)) * 0.8).toFixed(2));
    const low = Number((Math.min(open, close) - wickPad - Math.abs(Math.cos(i)) * 0.7).toFixed(2));
    candles.push({
      instrument: 'XAUUSD',
      timeframe,
      timestamp: new Date(startMs + i * stepMs).toISOString(),
      open,
      high,
      low,
      close,
      volume: 320 + ((i * 37) % 450),
      volumeType: 'TICK',
      sourceId: 'EMP4-SRC-SQLITE',
      datasetVersion: `SIM-FIXTURE-${timeframe}-v1`,
      isClosed: true,
    });
    price = close;
  }
  return candles;
}
