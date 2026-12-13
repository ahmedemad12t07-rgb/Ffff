import crypto from 'crypto';
import { db } from '../db.ts';
import type {
  Emp003Candle,
  Emp003DataQualityReport,
  Emp003DataStatus,
  Emp003OriginTag,
  Emp003RawCandleInput,
  Emp003SystemConfig,
  Emp003Timeframe,
  Emp003VolumeType,
} from './types.ts';

const TF_MS: Record<Emp003Timeframe, number> = {
  M15: 15 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
};

export function getEmp003ActiveConfig(): Emp003SystemConfig {
  const row = db
    .prepare(`SELECT settings_json FROM emp003_system_settings ORDER BY updated_at DESC LIMIT 1`)
    .get() as { settings_json: string } | undefined;
  if (row) {
    return JSON.parse(row.settings_json) as Emp003SystemConfig;
  }
  return {
    config_id: 'EMP003-CFG-1.0.0',
    version: '1.0.0-RESEARCH-BASELINE',
    kLeft: 3,
    kRight: 3,
    baseMinCandles: 1,
    baseMaxCandles: 6,
    maxNormalizedBaseRangeAtr: 0.8,
    minDepartureDisplacementAtr: 1.5,
    minClosePathEfficiency: 0.55,
    invalidationAlphaAtr: 0.5,
    iouMergeThreshold: 0.5,
    reactionSeparationAtr: 1.0,
    reactionSeparationBars: 2,
    breakoutConsecutiveCloses: 2,
    breakoutMarginAtr: 0.1,
    pipelinePaused: false,
  };
}

export function getEmp003ConfigFingerprint(cfg: Emp003SystemConfig): string {
  return crypto.createHash('sha256').update(JSON.stringify(cfg)).digest('hex');
}

function parseStrictFinitePositive(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function parseStrictOptionalNonNeg(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

/**
 * CSV Parser with size limit & strict null handling (never casts missing values to 0).
 */
export function parseCsvToEmp003RawCandles(csvText: string): Emp003RawCandleInput[] {
  if (csvText.length > 5_000_000) {
    throw new Error('ERR_LARGE_UPLOAD: حجم ملف CSV يتجاوز الحد المسموح (5MB).');
  }
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length < 2) {
    throw new Error('ERR_CORRUPTED_FILE: ملف CSV يجب أن يحتوي على سطر العناوين وسطراً واحداً من البيانات على الأقل.');
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idx = (names: string[]) => {
    for (const n of names) {
      const k = headers.indexOf(n);
      if (k >= 0) return k;
    }
    return -1;
  };

  const tsCol = idx(['timestamp_utc', 'timestamp', 'time', 'date', 'datetime']);
  const oCol = idx(['open', 'o']);
  const hCol = idx(['high', 'h']);
  const lCol = idx(['low', 'l']);
  const cCol = idx(['close', 'c']);
  const vCol = idx(['volume', 'tick_volume', 'vol']);
  const symCol = idx(['symbol', 'instrument']);
  const tfCol = idx(['timeframe', 'tf']);
  const statusCol = idx(['data_status', 'completeness_status', 'status']);
  const srcCol = idx(['source_id', 'provider']);
  const tzCol = idx(['timezone', 'tz']);

  if (tsCol < 0 || oCol < 0 || hCol < 0 || lCol < 0 || cCol < 0) {
    throw new Error('ERR_INVALID_DATASET: أعمدة timestamp_utc/timestamp, open, high, low, close مطلوبة في CSV.');
  }

  const out: Emp003RawCandleInput[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    out.push({
      symbol: symCol >= 0 ? cols[symCol] : 'XAUUSD',
      timeframe: tfCol >= 0 ? cols[tfCol] : undefined,
      timestamp_utc: cols[tsCol] ?? null,
      open: cols[oCol] ?? null,
      high: cols[hCol] ?? null,
      low: cols[lCol] ?? null,
      close: cols[cCol] ?? null,
      volume: vCol >= 0 ? cols[vCol] : null,
      data_status: statusCol >= 0 ? cols[statusCol] : 'FINAL',
      source_id: srcCol >= 0 ? cols[srcCol] : undefined,
      timezone: tzCol >= 0 ? cols[tzCol] : 'UTC',
    });
  }
  return out;
}

/**
 * Deterministic True Range + Wilder ATR(14).
 * TR = max(High - Low, abs(High - PrevClose), abs(Low - PrevClose))
 * Wilder ATR14 becomes available at index 14 (15th completed candle) using mean(TR[1..14]),
 * then ATR[i] = (ATR[i-1] * 13 + TR[i]) / 14.
 */
export function computeWilderAtr14Series(candles: Emp003Candle[]): {
  candles: Emp003Candle[];
  atrAvailableCount: number;
  atrBlocked: boolean;
} {
  if (candles.length === 0) {
    return { candles: [], atrAvailableCount: 0, atrBlocked: true };
  }

  const out: Emp003Candle[] = candles.map((c) => ({ ...c, tr: null, atr_14: null }));
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c.data_status !== 'FINAL') {
      continue; // PROVISIONAL candles never contribute to ATR14
    }
    const prev = i > 0 ? out[i - 1] : null;
    const tr = prev
      ? Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close))
      : c.high - c.low;
    c.tr = Number(tr.toFixed(6));
  }

  const finalIndices = out
    .map((c, idx) => (c.data_status === 'FINAL' && c.tr !== null ? idx : -1))
    .filter((idx) => idx >= 0);

  if (finalIndices.length < 15) {
    return { candles: out, atrAvailableCount: 0, atrBlocked: true };
  }

  // First Wilder ATR(14) computed at 15th final bar (indices 1..14 of finalIndices)
  let sumTr = 0;
  for (let k = 1; k <= 14; k++) {
    sumTr += out[finalIndices[k]].tr!;
  }
  let prevAtr = sumTr / 14;
  out[finalIndices[14]].atr_14 = Number(prevAtr.toFixed(6));
  let atrCount = 1;

  for (let k = 15; k < finalIndices.length; k++) {
    const idx = finalIndices[k];
    prevAtr = (prevAtr * 13 + out[idx].tr!) / 14;
    out[idx].atr_14 = Number(prevAtr.toFixed(6));
    atrCount++;
  }

  return {
    candles: out,
    atrAvailableCount: atrCount,
    atrBlocked: atrCount === 0,
  };
}

/**
 * Validates OHLC Dataset against Section 5 & Section 6 contracts.
 * - Rejects non-XAUUSD symbols
 * - Validates High >= max(O,C), Low <= min(O,C), High >= Low, finite > 0
 * - Detects missing/invalid timestamps, duplicates, TZ inconsistencies, out-of-order, gaps, PROVISIONAL, source conflicts
 * - Separates FINAL vs PROVISIONAL (PROVISIONAL never treated as final evidence)
 */
export function validateAndComputeEmp003Dataset(params: {
  datasetId: string;
  datasetVersion: string;
  symbol?: string;
  timeframe: Emp003Timeframe;
  sourceId: string;
  originTag: Emp003OriginTag;
  rawCandles: Emp003RawCandleInput[];
  tickSize?: number;
  pricePrecision?: number;
}): {
  report: Emp003DataQualityReport;
  candles: Emp003Candle[];
  finalCandles: Emp003Candle[];
} {
  const issues: Emp003DataQualityReport['issues'] = [];
  const symbol = (params.symbol || 'XAUUSD').toUpperCase();
  if (symbol !== 'XAUUSD') {
    issues.push({
      code: 'ERR_UNSUPPORTED_SYMBOL',
      severity: 'HARD_BLOCKER',
      message: `الرمز ${symbol} غير مدعوم؛ EMP-003 مخصص حصراً لأداة XAUUSD.`,
    });
  }

  const tfMs = TF_MS[params.timeframe];
  const tickSize = Number(params.tickSize ?? 0.01);
  const pricePrecision = Number(params.pricePrecision ?? 2);

  let missingTimestamps = 0;
  let duplicateCandles = 0;
  let invalidTimestamps = 0;
  let invalidOhlc = 0;
  let tzInconsistencies = 0;
  let outOfOrder = 0;
  let gapsDetected = 0;
  let incompleteCandles = 0;
  let provisionalCount = 0;
  let sourceConflicts = 0;
  let rejectedCount = 0;

  const seenTs = new Set<number>();
  let prevTs = -Infinity;
  const parsedCandles: Emp003Candle[] = [];

  for (let i = 0; i < params.rawCandles.length; i++) {
    const r = params.rawCandles[i];
    const flags: string[] = [];

    if (r.symbol && String(r.symbol).toUpperCase() !== 'XAUUSD') {
      issues.push({ code: 'ERR_UNSUPPORTED_SYMBOL', severity: 'HARD_BLOCKER', message: `رمز صف غير مدعوم (${r.symbol})`, row_index: i });
      rejectedCount++;
      continue;
    }
    if (r.source_id && String(r.source_id).trim() && String(r.source_id).trim() !== params.sourceId) {
      sourceConflicts++;
      flags.push('SOURCE_CONFLICT');
      issues.push({ code: 'SOURCE_CONFLICT', severity: 'WARNING', message: `تعارض source_id في الصف ${i}: ${r.source_id} != ${params.sourceId}`, row_index: i });
    }
    if (r.timezone && String(r.timezone).toUpperCase() !== 'UTC') {
      tzInconsistencies++;
      flags.push('TIMEZONE_INCONSISTENCY');
      issues.push({ code: 'TIMEZONE_INCONSISTENCY', severity: 'WARNING', message: `المنطقة الزمنية غير UTC (${r.timezone}) في الصف ${i}`, row_index: i });
    }

    // Parse UTC timestamp strictly
    let tsMs = NaN;
    if (r.timestamp_utc === null || r.timestamp_utc === undefined || r.timestamp_utc === '') {
      missingTimestamps++;
      invalidTimestamps++;
      rejectedCount++;
      issues.push({ code: 'MISSING_TIMESTAMP', severity: 'HARD_BLOCKER', message: `طابع زمني مفقود في الصف ${i}`, row_index: i });
      continue;
    } else if (typeof r.timestamp_utc === 'number') {
      tsMs = r.timestamp_utc > 1e12 ? r.timestamp_utc : r.timestamp_utc * 1000;
    } else {
      const s = String(r.timestamp_utc).trim();
      const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
      tsMs = Date.parse(normalized);
    }

    if (!Number.isFinite(tsMs) || tsMs <= 0) {
      invalidTimestamps++;
      rejectedCount++;
      issues.push({ code: 'INVALID_TIMESTAMP', severity: 'HARD_BLOCKER', message: `طابع زمني غير صالح في الصف ${i}`, row_index: i });
      continue;
    }

    if (seenTs.has(tsMs)) {
      duplicateCandles++;
      rejectedCount++;
      issues.push({ code: 'DUPLICATE_CANDLE', severity: 'HARD_BLOCKER', message: `تكرار شمعة لنفس الطابع الزمني UTC (${new Date(tsMs).toISOString()})`, row_index: i });
      continue;
    }
    seenTs.add(tsMs);

    if (tsMs < prevTs) {
      outOfOrder++;
      flags.push('OUT_OF_ORDER');
      issues.push({ code: 'OUT_OF_ORDER', severity: 'HARD_BLOCKER', message: `ترتيب زمني معكوس في الصف ${i}`, row_index: i });
    }
    if (prevTs > -Infinity && tsMs > prevTs && tsMs - prevTs > tfMs * 1.05) {
      const missedBars = Math.round((tsMs - prevTs) / tfMs) - 1;
      if (missedBars > 0) {
        gapsDetected++;
        missingTimestamps += missedBars;
        flags.push('TIMESTAMP_GAP');
        issues.push({
          code: 'TIMESTAMP_GAP',
          severity: 'WARNING',
          message: `فجوة زمنية بمقدار ${missedBars} شمعة مفقودة قبل ${new Date(tsMs).toISOString()} (لم يتم تلفيق شموع بديلة)`,
          row_index: i,
        });
      }
    }
    if (tsMs > prevTs) prevTs = tsMs;

    const o = parseStrictFinitePositive(r.open);
    const h = parseStrictFinitePositive(r.high);
    const l = parseStrictFinitePositive(r.low);
    const c = parseStrictFinitePositive(r.close);

    if (o === null || h === null || l === null || c === null) {
      invalidOhlc++;
      rejectedCount++;
      issues.push({ code: 'INVALID_OHLC_NON_POSITIVE_OR_MISSING', severity: 'HARD_BLOCKER', message: `قيم OHLC ناقصة أو غير موجبة في الصف ${i}`, row_index: i });
      continue;
    }

    if (h < Math.max(o, c) || l > Math.min(o, c) || h < l) {
      invalidOhlc++;
      rejectedCount++;
      issues.push({
        code: 'INVALID_OHLC',
        severity: 'HARD_BLOCKER',
        message: `علاقة OHLC مستحيلة في الصف ${i} (O=${o}, H=${h}, L=${l}, C=${c})`,
        row_index: i,
      });
      continue;
    }

    const rawStatus = String(r.data_status || 'FINAL').toUpperCase();
    const isProvisional = rawStatus === 'PROVISIONAL' || rawStatus === 'INCOMPLETE';
    if (isProvisional) {
      provisionalCount++;
      incompleteCandles++;
      flags.push('PROVISIONAL_EXCLUDED_FROM_FINAL_EVIDENCE');
    }

    const vol = parseStrictOptionalNonNeg(r.volume);
    const volumeType: Emp003VolumeType =
      vol === null
        ? 'NONE'
        : r.volume_type === 'REAL_EXCHANGE_VOLUME'
          ? 'TICK_VOLUME_NOT_EXCHANGE_VOLUME' // Spot XAUUSD never treated as centralized exchange volume
          : 'TICK_VOLUME_NOT_EXCHANGE_VOLUME';

    const openIso = new Date(tsMs).toISOString();
    const closeIso = r.candle_close_time && Number.isFinite(Date.parse(r.candle_close_time))
      ? new Date(Date.parse(r.candle_close_time)).toISOString()
      : new Date(tsMs + tfMs).toISOString();

    const dataStatus: Emp003DataStatus = isProvisional ? 'PROVISIONAL' : 'FINAL';
    parsedCandles.push({
      candle_id: `E3C-${params.datasetId}-${params.timeframe}-${tsMs}-${i}`,
      dataset_id: params.datasetId,
      dataset_version: params.datasetVersion,
      symbol: 'XAUUSD',
      timeframe: params.timeframe,
      ts_ms: tsMs,
      timestamp_utc: openIso,
      candle_close_time: closeIso,
      open: Number(o.toFixed(pricePrecision)),
      high: Number(h.toFixed(pricePrecision)),
      low: Number(l.toFixed(pricePrecision)),
      close: Number(c.toFixed(pricePrecision)),
      volume: vol,
      volume_type: volumeType,
      source_id: params.sourceId,
      tick_size: tickSize,
      price_precision: pricePrecision,
      data_status: dataStatus,
      quality_flags: flags,
      tr: null,
      atr_14: null,
    });
  }

  // Compute True Range & Wilder ATR14 across sorted candles if not out-of-order blocked
  const atrResult = computeWilderAtr14Series(parsedCandles);
  const finalCandles = atrResult.candles.filter((c) => c.data_status === 'FINAL');

  if (atrResult.atrBlocked && parsedCandles.length > 0) {
    issues.push({
      code: 'ERR_UNAVAILABLE_ATR',
      severity: 'WARNING',
      message: `Wilder ATR(14) غير متاح (عدد الشموع النهائية ${finalCandles.length} < 15): العمليات المعتمدة على ATR محجوبة لهذه السلسلة.`,
    });
  }

  const hasHardBlocker = issues.some((x) => x.severity === 'HARD_BLOCKER');
  const status: Emp003DataQualityReport['status'] = hasHardBlocker || finalCandles.length === 0
    ? 'BLOCKED'
    : issues.length > 0 || provisionalCount > 0
      ? 'VALID_WITH_WARNINGS'
      : 'VALID';

  const fingerprint = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        symbol,
        timeframe: params.timeframe,
        sourceId: params.sourceId,
        originTag: params.originTag,
        bars: atrResult.candles.map((c) => [c.ts_ms, c.open, c.high, c.low, c.close, c.data_status]),
      })
    )
    .digest('hex');

  return {
    report: {
      dataset_id: params.datasetId,
      dataset_version: params.datasetVersion,
      symbol,
      timeframe: params.timeframe,
      source_id: params.sourceId,
      origin_tag: params.originTag,
      total_rows: params.rawCandles.length,
      final_valid_count: finalCandles.length,
      provisional_count: provisionalCount,
      rejected_count: rejectedCount,
      missing_timestamps: missingTimestamps,
      duplicate_candles: duplicateCandles,
      invalid_timestamps: invalidTimestamps,
      invalid_ohlc: invalidOhlc,
      timezone_inconsistencies: tzInconsistencies,
      out_of_order_records: outOfOrder,
      gaps_detected: gapsDetected,
      incomplete_candles: incompleteCandles,
      source_conflicts: sourceConflicts,
      atr_available_count: atrResult.atrAvailableCount,
      atr_error_blocked: atrResult.atrBlocked,
      status,
      issues,
      dataset_fingerprint: fingerprint,
    },
    candles: atrResult.candles,
    finalCandles,
  };
}

/**
 * Persists Dataset + Version + Validated Candles to SQLite.
 */
export function persistEmp003Dataset(
  params: {
    datasetId?: string;
    symbol?: string;
    timeframe: Emp003Timeframe;
    sourceId: string;
    originTag: Emp003OriginTag;
    rawCandles: Emp003RawCandleInput[];
    tickSize?: number;
    pricePrecision?: number;
    changelog?: string;
  },
  actorId: string,
  _actorRole: string
): {
  dataset: Record<string, unknown>;
  qualityReport: Emp003DataQualityReport;
  candles: Emp003Candle[];
  finalCandles: Emp003Candle[];
} {
  const now = new Date().toISOString();
  const datasetId =
    params.datasetId ||
    `E3DS-${params.timeframe}-${params.originTag === 'SIMULATED_RESEARCH' ? 'SIM' : 'IMP'}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const version = 'v1.0.0';

  const validated = validateAndComputeEmp003Dataset({
    datasetId,
    datasetVersion: version,
    symbol: params.symbol,
    timeframe: params.timeframe,
    sourceId: params.sourceId,
    originTag: params.originTag,
    rawCandles: params.rawCandles,
    tickSize: params.tickSize,
    pricePrecision: params.pricePrecision,
  });

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO emp003_datasets (
        dataset_id, source_id, symbol, timeframe, origin_tag, dataset_fingerprint,
        current_version, quality_status, total_rows, final_valid_count, provisional_count,
        rejected_count, quality_report_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      datasetId,
      params.sourceId,
      validated.report.symbol,
      params.timeframe,
      params.originTag,
      validated.report.dataset_fingerprint,
      version,
      validated.report.status,
      validated.report.total_rows,
      validated.report.final_valid_count,
      validated.report.provisional_count,
      validated.report.rejected_count,
      JSON.stringify(validated.report),
      actorId,
      now
    );

    db.prepare(
      `INSERT OR REPLACE INTO emp003_dataset_versions (
        version_id, dataset_id, version_number, dataset_fingerprint, changelog, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `E3DV-${datasetId}-${version}`,
      datasetId,
      version,
      validated.report.dataset_fingerprint,
      params.changelog || `Initial ingestion from ${params.sourceId} (${params.originTag})`,
      actorId,
      now
    );

    db.prepare(`DELETE FROM emp003_candles WHERE dataset_id = ?`).run(datasetId);
    const insC = db.prepare(
      `INSERT INTO emp003_candles (
        candle_id, dataset_id, dataset_version, symbol, timeframe, ts_ms, timestamp_utc, candle_close_time,
        open, high, low, close, volume, volume_type, source_id, tick_size, price_precision,
        data_status, quality_flags_json, tr, atr_14
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of validated.candles) {
      insC.run(
        c.candle_id,
        c.dataset_id,
        c.dataset_version,
        c.symbol,
        c.timeframe,
        c.ts_ms,
        c.timestamp_utc,
        c.candle_close_time,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
        c.volume_type,
        c.source_id,
        c.tick_size,
        c.price_precision,
        c.data_status,
        JSON.stringify(c.quality_flags),
        c.tr,
        c.atr_14
      );
    }
  });
  tx();

  const dsRow = db.prepare(`SELECT * FROM emp003_datasets WHERE dataset_id = ?`).get(datasetId) as Record<string, unknown>;
  return {
    dataset: dsRow,
    qualityReport: validated.report,
    candles: validated.candles,
    finalCandles: validated.finalCandles,
  };
}

export function loadEmp003DatasetCandles(
  datasetId: string,
  options?: { maxAnalysisTimeMs?: number; includeProvisional?: boolean }
): {
  dataset: Record<string, unknown> | undefined;
  candles: Emp003Candle[];
  excludedFuture: number;
  excludedProvisional: number;
} {
  const dataset = db.prepare(`SELECT * FROM emp003_datasets WHERE dataset_id = ?`).get(datasetId) as Record<string, unknown> | undefined;
  if (!dataset) return { dataset: undefined, candles: [], excludedFuture: 0, excludedProvisional: 0 };

  const rows = db
    .prepare(`SELECT * FROM emp003_candles WHERE dataset_id = ? ORDER BY ts_ms ASC`)
    .all(datasetId) as Array<Record<string, unknown>>;

  const maxMs = options?.maxAnalysisTimeMs ?? Infinity;
  let excludedFuture = 0;
  let excludedProvisional = 0;
  const candles: Emp003Candle[] = [];

  for (const r of rows) {
    const closeMs = Date.parse(String(r.candle_close_time));
    if (closeMs > maxMs) {
      excludedFuture++;
      continue;
    }
    const status = String(r.data_status) as Emp003DataStatus;
    if (!options?.includeProvisional && status !== 'FINAL') {
      excludedProvisional++;
      continue;
    }
    candles.push({
      candle_id: String(r.candle_id),
      dataset_id: String(r.dataset_id),
      dataset_version: String(r.dataset_version),
      symbol: 'XAUUSD',
      timeframe: String(r.timeframe) as Emp003Timeframe,
      ts_ms: Number(r.ts_ms),
      timestamp_utc: String(r.timestamp_utc),
      candle_close_time: String(r.candle_close_time),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: r.volume === null ? null : Number(r.volume),
      volume_type: String(r.volume_type) as Emp003VolumeType,
      source_id: String(r.source_id),
      tick_size: Number(r.tick_size),
      price_precision: Number(r.price_precision),
      data_status: status,
      quality_flags: JSON.parse(String(r.quality_flags_json || '[]')),
      tr: r.tr === null ? null : Number(r.tr),
      atr_14: r.atr_14 === null ? null : Number(r.atr_14),
    });
  }

  return { dataset, candles, excludedFuture, excludedProvisional };
}

/**
 * Deterministic SIMULATED_RESEARCH XAUUSD generator specifically built to exercise
 * Support, Resistance, RBD, DBR, RBR, DBD, reactions, breakouts, and retests.
 */
export function generateEmp003ResearchFixture(timeframe: Emp003Timeframe, count = 150): Emp003RawCandleInput[] {
  const tfMs = TF_MS[timeframe];
  const baseStartMs = Date.UTC(2025, 9, 1, 0, 0, 0);
  const bars: Emp003RawCandleInput[] = [];
  let price = 2645.0;

  for (let i = 0; i < count; i++) {
    const ts = baseStartMs + i * tfMs;
    const mod = i % 36;
    let delta = 0.4;
    let wickUp = 1.2;
    let wickDown = 1.2;

    if (i < 16) {
      // Initial volatility warm-up so Wilder ATR14 settles around ~3.5-4.5
      delta = i % 2 === 0 ? 1.4 : -1.1;
      wickUp = 1.5;
      wickDown = 1.5;
    } else if (mod >= 16 && mod <= 18) {
      // Strong Rally into RBD base
      delta = 4.6;
      wickUp = 0.6;
      wickDown = 0.5;
    } else if (mod >= 19 && mod <= 20) {
      // Tight Base (<= 0.80 ATR)
      delta = mod === 19 ? 0.35 : -0.3;
      wickUp = 0.35;
      wickDown = 0.35;
    } else if (mod >= 21 && mod <= 23) {
      // Sharp Drop departure (>= 1.50 ATR, high close path efficiency) -> RBD Supply + DBR setup
      delta = -4.8;
      wickUp = 0.4;
      wickDown = 0.6;
    } else if (mod >= 24 && mod <= 25) {
      // Tight Demand Base
      delta = mod === 24 ? -0.25 : 0.35;
      wickUp = 0.3;
      wickDown = 0.35;
    } else if (mod >= 26 && mod <= 28) {
      // Strong Rally departure -> DBR Demand!
      delta = 4.7;
      wickUp = 0.5;
      wickDown = 0.4;
    } else if (mod >= 29 && mod <= 30) {
      // Pullback retest toward DBR/RBD
      delta = -2.2;
      wickUp = 0.8;
      wickDown = 1.4;
    } else {
      // Oscillating swings & RBR / DBD legs
      delta = Math.sin(i * 0.55) * 1.9 + (mod % 5 === 0 ? 0.8 : -0.4);
      wickUp = 1.1;
      wickDown = 1.1;
    }

    const open = Number(price.toFixed(2));
    const close = Number((open + delta).toFixed(2));
    const high = Number((Math.max(open, close) + wickUp).toFixed(2));
    const low = Number((Math.min(open, close) - wickDown).toFixed(2));
    price = close;

    bars.push({
      symbol: 'XAUUSD',
      timeframe,
      timestamp_utc: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: 380 + ((i * 37) % 420),
      volume_type: 'TICK_VOLUME_NOT_EXCHANGE_VOLUME',
      source_id: 'EMP3-SRC-SQLITE',
      tick_size: 0.01,
      price_precision: 2,
      data_status: 'FINAL',
      timezone: 'UTC',
    });
  }
  return bars;
}
