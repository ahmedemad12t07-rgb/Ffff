import { appendAuditLog, db } from '../db.ts';
import { buildSeriesId, TF_DURATION_MS } from './dataIngestionModule.ts';
import type {
  Candle,
  CandleSeries,
  Emp002DataQualityState,
  Emp002DatasetSplit,
  Emp002OriginTag,
  Emp002Timeframe,
  RawCandleInput,
} from './types.ts';

export interface DataQualityIssue {
  rowIndex: number;
  code: Emp002DataQualityState;
  severity: 'HARD_BLOCKER' | 'WARNING';
  message: string;
}

export interface DataQualityValidationResult {
  blocked: boolean;
  quality_status: Emp002DataQualityState;
  total_count: number;
  valid_count: number;
  blocked_count: number;
  zero_range_count: number;
  incomplete_count: number;
  issues: DataQualityIssue[];
  candles: Candle[];
}

function parseTimestampMs(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    // Detect seconds vs milliseconds epoch safely
    return raw < 10_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  const s = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return n < 10_000_000_000 ? Math.round(n * 1000) : Math.round(n);
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function isStrictFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Strict Data Quality Validator for XAUUSD Candles
 * - Rejects missing OHLC values (never replaces missing values with 0!)
 * - Rejects invalid OHLC relationships (High < max(O,C), Low > min(O,C), High < Low, <= 0)
 * - Rejects duplicate & out-of-order timestamps
 * - Explicitly flags ZERO_RANGE and INCOMPLETE_CANDLE
 */
export function validateEmp002CandleSeries(params: {
  seriesId: string;
  timeframe: Emp002Timeframe;
  provider: string;
  timezone: string;
  precisionDigits: number;
  tickSize: number;
  rawCandles: RawCandleInput[];
}): DataQualityValidationResult {
  const issues: DataQualityIssue[] = [];
  const candles: Candle[] = [];
  const seenTs = new Set<number>();
  const tfMs = TF_DURATION_MS[params.timeframe];
  const nowIso = new Date().toISOString();

  if (!Array.isArray(params.rawCandles) || params.rawCandles.length === 0) {
    return {
      blocked: true,
      quality_status: 'BLOCKED',
      total_count: 0,
      valid_count: 0,
      blocked_count: 0,
      zero_range_count: 0,
      incomplete_count: 0,
      issues: [{ rowIndex: -1, code: 'BLOCKED', severity: 'HARD_BLOCKER', message: 'لا توجد شموع لإجراء التحقق.' }],
      candles: [],
    };
  }

  let prevTs: number | null = null;
  let zeroRangeCount = 0;
  let incompleteCount = 0;
  let blockedRows = 0;
  let primaryBlockerState: Emp002DataQualityState | null = null;

  const setBlocker = (state: Emp002DataQualityState) => {
    if (!primaryBlockerState) primaryBlockerState = state;
  };

  params.rawCandles.forEach((raw, idx) => {
    const tsMs = parseTimestampMs(raw.timestamp);
    if (tsMs === null || tsMs <= 0) {
      blockedRows++;
      setBlocker('INVALID_TIMESTAMP');
      issues.push({ rowIndex: idx, code: 'INVALID_TIMESTAMP', severity: 'HARD_BLOCKER', message: `الصف ${idx}: طابع زمني غير صالح.` });
      return;
    }

    if (seenTs.has(tsMs)) {
      blockedRows++;
      setBlocker('DUPLICATE_TIMESTAMP');
      issues.push({ rowIndex: idx, code: 'DUPLICATE_TIMESTAMP', severity: 'HARD_BLOCKER', message: `الصف ${idx}: طابع زمني مكرر (${new Date(tsMs).toISOString()}).` });
      return;
    }
    seenTs.add(tsMs);

    const prevTsBeforeUpdate = prevTs;
    if (prevTs !== null && tsMs <= prevTs) {
      blockedRows++;
      setBlocker('OUT_OF_ORDER');
      issues.push({ rowIndex: idx, code: 'OUT_OF_ORDER', severity: 'HARD_BLOCKER', message: `الصف ${idx}: ترتيب زمني مختل.` });
      return;
    }
    prevTs = tsMs;

    const o = typeof raw.open === 'string' ? Number(raw.open) : raw.open;
    const h = typeof raw.high === 'string' ? Number(raw.high) : raw.high;
    const l = typeof raw.low === 'string' ? Number(raw.low) : raw.low;
    const c = typeof raw.close === 'string' ? Number(raw.close) : raw.close;

    // Never silently replace missing OHLC with 0!
    if (!isStrictFiniteNumber(o) || !isStrictFiniteNumber(h) || !isStrictFiniteNumber(l) || !isStrictFiniteNumber(c)) {
      blockedRows++;
      setBlocker('MISSING_VALUES');
      issues.push({ rowIndex: idx, code: 'MISSING_VALUES', severity: 'HARD_BLOCKER', message: `الصف ${idx}: قيم OHLC ناقصة أو غير عددية (يُمنع الاستبدال بالصفر).` });
      return;
    }

    if (o <= 0 || h <= 0 || l <= 0 || c <= 0 || h < l || h < Math.max(o, c) || l > Math.min(o, c)) {
      blockedRows++;
      setBlocker('INVALID_OHLC');
      issues.push({ rowIndex: idx, code: 'INVALID_OHLC', severity: 'HARD_BLOCKER', message: `الصف ${idx}: علاقات OHLC فاسدة (O=${o}, H=${h}, L=${l}, C=${c}).` });
      return;
    }

    const flags: string[] = [];
    let qState: Emp002DataQualityState = 'VALID';

    if (prevTsBeforeUpdate !== null && tsMs - prevTsBeforeUpdate > tfMs) {
      const gapBars = Math.floor((tsMs - prevTsBeforeUpdate) / tfMs) - 1;
      if (gapBars >= 1) {
        flags.push('TIMEFRAME_GAP');
        issues.push({
          rowIndex: idx,
          code: 'VALID_WITH_WARNINGS',
          severity: 'WARNING',
          message: `الصف ${idx}: فجوة زمنية بمقدار ${gapBars} شمعة بين الطابع السابق والحالي.`,
        });
      }
    }

    if (h - l === 0) {
      zeroRangeCount++;
      flags.push('ZERO_RANGE');
      qState = 'ZERO_RANGE';
      issues.push({ rowIndex: idx, code: 'ZERO_RANGE', severity: 'WARNING', message: `الصف ${idx}: نطاق صفري (High === Low) — لن يتم تقسيم أي نسبة على صفر.` });
    }

    const rawComp = String(raw.completeness_status ?? '').trim().toUpperCase();
    const compStatus: 'COMPLETE' | 'INCOMPLETE' = rawComp === 'INCOMPLETE' ? 'INCOMPLETE' : 'COMPLETE';
    if (compStatus === 'INCOMPLETE') {
      incompleteCount++;
      flags.push('INCOMPLETE_CANDLE');
      qState = 'INCOMPLETE_CANDLE';
      issues.push({ rowIndex: idx, code: 'INCOMPLETE_CANDLE', severity: 'WARNING', message: `الصف ${idx}: شمعة غير مكتملة — مستبعدة من التأكيد.` });
    }

    const rowProvider = (raw.provider || params.provider).trim();
    if (rowProvider !== params.provider) {
      blockedRows++;
      setBlocker('BLOCKED');
      issues.push({ rowIndex: idx, code: 'BLOCKED', severity: 'HARD_BLOCKER', message: `الصف ${idx}: تداخل مزود بيانات (${rowProvider} != ${params.provider}).` });
      return;
    }

    const openIso = new Date(tsMs).toISOString();
    const closeMs = tsMs + tfMs;
    const closeIso = new Date(closeMs).toISOString();
    let availIso = closeIso;
    if (raw.availability_time !== undefined && raw.availability_time !== null && String(raw.availability_time).trim() !== '') {
      const parsedAvailMs = parseTimestampMs(raw.availability_time);
      if (parsedAvailMs === null || parsedAvailMs < closeMs) {
        blockedRows++;
        setBlocker('INVALID_TIMESTAMP');
        issues.push({
          rowIndex: idx,
          code: 'INVALID_TIMESTAMP',
          severity: 'HARD_BLOCKER',
          message: `الصف ${idx}: availability_time غير صالح أو سابق لإغلاق الشمعة (خرق سببية/Lookahead).`,
        });
        return;
      }
      availIso = new Date(parsedAvailMs).toISOString();
    }
    const arrivalIso = raw.arrival_time ? String(raw.arrival_time) : nowIso;

    const tickVol = raw.tick_volume === null || raw.tick_volume === undefined ? null : Number(raw.tick_volume);
    const realVol = raw.real_volume === null || raw.real_volume === undefined ? null : Number(raw.real_volume);
    if ((tickVol !== null && (!Number.isFinite(tickVol) || tickVol < 0)) || (realVol !== null && (!Number.isFinite(realVol) || realVol < 0))) {
      blockedRows++;
      setBlocker('BLOCKED');
      issues.push({
        rowIndex: idx,
        code: 'BLOCKED',
        severity: 'HARD_BLOCKER',
        message: `الصف ${idx}: قيمة حجم تداول سالبة أو غير صالحة.`,
      });
      return;
    }

    candles.push({
      candle_id: `E2C-${params.seriesId}-${idx}-${tsMs}`,
      series_id: params.seriesId,
      instrument: 'XAUUSD',
      timeframe: params.timeframe,
      ts_ms: tsMs,
      open_time: openIso,
      close_time: closeIso,
      arrival_time: arrivalIso,
      availability_time: availIso,
      open: o,
      high: h,
      low: l,
      close: c,
      tick_volume: tickVol !== null && Number.isFinite(tickVol) ? tickVol : null,
      real_volume: realVol !== null && Number.isFinite(realVol) ? realVol : null,
      completeness_status: compStatus,
      quality_state: qState,
      quality_flags: flags,
      provider: params.provider,
      timezone: params.timezone,
      precision_digits: params.precisionDigits,
      tick_size: params.tickSize,
      version: 'FCV-2.0.0',
    });
  });

  const hasHardBlocker = issues.some((i) => i.severity === 'HARD_BLOCKER');
  const status: Emp002DataQualityState = hasHardBlocker
    ? primaryBlockerState || 'BLOCKED'
    : issues.length > 0
      ? 'VALID_WITH_WARNINGS'
      : 'VALID';

  return {
    blocked: hasHardBlocker,
    quality_status: status,
    total_count: params.rawCandles.length,
    valid_count: candles.length,
    blocked_count: blockedRows,
    zero_range_count: zeroRangeCount,
    incomplete_count: incompleteCount,
    issues,
    candles,
  };
}

export function ingestAndPersistEmp002Series(
  params: {
    seriesId?: string;
    sourceId: string;
    timeframe: Emp002Timeframe;
    provider: string;
    timezone: string;
    precisionDigits: number;
    tickSize: number;
    originTag: Emp002OriginTag;
    datasetSplit?: Emp002DatasetSplit;
    rawCandles: RawCandleInput[];
  },
  actorId = 'SYSTEM',
  actorRole = 'SYSTEM'
): {
  series: CandleSeries;
  validation: DataQualityValidationResult;
} {
  const now = new Date().toISOString();
  const seriesId = params.seriesId || buildSeriesId(params.timeframe, params.originTag);
  const split = params.datasetSplit || 'DEVELOPMENT';

  const validation = validateEmp002CandleSeries({
    seriesId,
    timeframe: params.timeframe,
    provider: params.provider,
    timezone: params.timezone,
    precisionDigits: params.precisionDigits,
    tickSize: params.tickSize,
    rawCandles: params.rawCandles,
  });

  const series: CandleSeries = {
    series_id: seriesId,
    source_id: params.sourceId,
    instrument: 'XAUUSD',
    timeframe: params.timeframe,
    provider: params.provider,
    timezone: params.timezone,
    origin_tag: params.originTag,
    dataset_split: split,
    locked_for_final_test: split === 'LOCKED_FINAL_TEST',
    candle_count: validation.total_count,
    valid_count: validation.valid_count,
    blocked_count: validation.blocked_count,
    quality_status: validation.quality_status,
    quality_issues_json: JSON.stringify(validation.issues),
    created_by: actorId,
    version: 'FCV-2.0.0',
    created_at: now,
  };

  db.prepare(
    `INSERT OR REPLACE INTO emp002_series (
      series_id, source_id, instrument, timeframe, provider, timezone, origin_tag, dataset_split,
      locked_for_final_test, candle_count, valid_count, blocked_count, quality_status, quality_issues_json,
      created_by, version, created_at
    ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FCV-2.0.0', ?)`
  ).run(
    series.series_id,
    series.source_id,
    series.timeframe,
    series.provider,
    series.timezone,
    series.origin_tag,
    series.dataset_split,
    series.locked_for_final_test ? 1 : 0,
    series.candle_count,
    series.valid_count,
    series.blocked_count,
    series.quality_status,
    series.quality_issues_json,
    actorId,
    now
  );

  if (!validation.blocked) {
    const insC = db.prepare(
      `INSERT OR REPLACE INTO emp002_candles (
        candle_id, series_id, instrument, timeframe, ts_ms, open_time, close_time, arrival_time, availability_time,
        open, high, low, close, tick_volume, real_volume, completeness_status, quality_state, quality_flags_json,
        provider, timezone, precision_digits, tick_size, version
      ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const tx = db.transaction(() => {
      for (const c of validation.candles) {
        insC.run(
          c.candle_id,
          c.series_id,
          c.timeframe,
          c.ts_ms,
          c.open_time,
          c.close_time,
          c.arrival_time,
          c.availability_time,
          c.open,
          c.high,
          c.low,
          c.close,
          c.tick_volume,
          c.real_volume,
          c.completeness_status,
          c.quality_state,
          JSON.stringify(c.quality_flags),
          c.provider,
          c.timezone,
          c.precision_digits,
          c.tick_size,
          c.version
        );
      }
    });
    tx();
  }

  appendAuditLog(actorId, actorRole, 'EMP002_INGEST_SERIES', 'emp002_series', seriesId, {
    timeframe: params.timeframe,
    originTag: params.originTag,
    qualityStatus: validation.quality_status,
    validCount: validation.valid_count,
  });

  return { series, validation };
}
