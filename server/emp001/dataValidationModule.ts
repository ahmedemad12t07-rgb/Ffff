import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';
import { schedulePostgresSnapshotSync } from '../persistence/postgresStore.ts';
import type {
  CanonicalCandle,
  DataValidationIssue,
  DataValidationSummary,
  Emp001Timeframe,
  MarketDataAdapterDescriptor,
} from './types.ts';

const TF_DURATION_MS: Record<Emp001Timeframe, number> = {
  M15: 15 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

export const READ_ONLY_MARKET_ADAPTERS: MarketDataAdapterDescriptor[] = [
  {
    adapterId: 'ADAPTER-CSV-LOCAL',
    name: 'Local CSV Canonical XAUUSD OHLC Importer',
    mode: 'READ_ONLY',
    executionAllowed: false,
    connectionStatus: 'CONNECTED_LOCAL_CSV',
    supportedInstrument: 'XAUUSD',
    notes: 'مستورد ملفات CSV المحلية للشموع التاريخية الخاضع لقواعد التحقق الصارمة.',
  },
  {
    adapterId: 'ADAPTER-DRIVE-UNIFIED',
    name: 'Institutional Unified Drive/Deriv + Free Live XAUUSD Feed (Read-Only)',
    mode: 'READ_ONLY',
    executionAllowed: false,
    connectionStatus: 'PENDING',
    supportedInstrument: 'XAUUSD',
    notes: 'بوابة القراءة الموحدة لـ XAUUSD (Deriv WS primary مع التحويل التلقائي لـ Yahoo GC=F / biquote.io؛ التنفيذ محظور دائماً).',
  },
  {
    adapterId: 'ADAPTER-MT5-RO',
    name: 'MetaTrader 5 Read-Only Terminal Feed',
    mode: 'READ_ONLY',
    executionAllowed: false,
    connectionStatus: 'PENDING',
    supportedInstrument: 'XAUUSD',
    notes: 'يتطلب موصل وسيط خارجي / جسر محطة MT5 للقراءة فقط (غير متصل حالياً؛ صلاحية تنفيذ الأوامر محظورة دائماً).',
  },
  {
    adapterId: 'ADAPTER-BROKER-REST-RO',
    name: 'External Institutional OHLC REST API',
    mode: 'READ_ONLY',
    executionAllowed: false,
    connectionStatus: 'NOT_CONFIGURED',
    supportedInstrument: 'XAUUSD',
    notes: 'اختياري (TWELVE_DATA_API_KEY) — يعمل النظام مركزياً عبر المزود الموحد دون إلزامية هذا المفتاح.',
  },
];

export function getEmp001ReadOnlyAdapters(): MarketDataAdapterDescriptor[] {
  const checks = db
    .prepare(
      `SELECT service_key, connection_status, data_freshness FROM connectivity_checks
       WHERE service_key IN ('market_data_api', 'historical_data_api', 'deriv_api')`
    )
    .all() as Array<{ service_key: string; connection_status: string; data_freshness: string | null }>;
  const map = new Map(checks.map((c) => [c.service_key, c]));
  const mkt = map.get('market_data_api');
  const hist = map.get('historical_data_api');
  const deriv = map.get('deriv_api');
  const unifiedLive =
    mkt?.connection_status === 'CONNECTED' || hist?.connection_status === 'CONNECTED' || deriv?.connection_status === 'CONNECTED';
  const offline = mkt?.connection_status === 'OFFLINE_MODE' || hist?.connection_status === 'OFFLINE_MODE';

  return READ_ONLY_MARKET_ADAPTERS.map((a) => {
    if (a.adapterId !== 'ADAPTER-DRIVE-UNIFIED') return a;
    return {
      ...a,
      connectionStatus: unifiedLive ? 'CONNECTED_UNIFIED_LIVE' : offline ? 'STANDBY_OFFLINE' : 'PENDING',
      notes: unifiedLive
        ? `متصل بالمركز الموحد للذهب (${hist?.data_freshness || mkt?.data_freshness || 'XAUUSD_LIVE'}) للقراءة فقط؛ صلاحية تنفيذ الصفقات محظورة.`
        : offline
          ? 'وضع OFFLINE_BUILD_MODE نشط — البوابة الموحدة متوقفة عن الطلبات الخارجية وتعمل بالبيانات المحلية فقط.'
          : a.notes,
    };
  });
}

export interface RawCandleInput {
  timestamp: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
  tick_volume?: number | null;
  real_volume?: number | null;
  bid?: number | null;
  ask?: number | null;
  completeness_status?: string;
  arrival_time?: string;
  instrument?: string;
  provider?: string;
}

export function parseCsvToRawCandles(csvText: string): RawCandleInput[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error('ملف CSV فارغ أو لا يحتوي على صفوف شموع كافية بعد الترويسة.');
  }
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const col = (names: string[]) => headers.findIndex((h) => names.includes(h));

  const tsIdx = col(['timestamp', 'time', 'ts', 'date', 'datetime']);
  const oIdx = col(['open', 'o']);
  const hIdx = col(['high', 'h']);
  const lIdx = col(['low', 'l']);
  const cIdx = col(['close', 'c']);
  const tvIdx = col(['tick_volume', 'tickvol', 'volume', 'vol']);
  const rvIdx = col(['real_volume', 'realvol']);
  const compIdx = col(['completeness_status', 'complete', 'status']);
  const instIdx = col(['instrument', 'symbol']);
  const provIdx = col(['provider', 'source']);

  if (tsIdx === -1 || oIdx === -1 || hIdx === -1 || lIdx === -1 || cIdx === -1) {
    throw new Error('أعمدة OHLC الأساسية مفقودة في CSV (المطلوب: timestamp, open, high, low, close).');
  }

  const rows: RawCandleInput[] = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',').map((p) => p.trim());
    if (parts.length < 5) continue;
    rows.push({
      timestamp: parts[tsIdx],
      open: Number(parts[oIdx]),
      high: Number(parts[hIdx]),
      low: Number(parts[lIdx]),
      close: Number(parts[cIdx]),
      tick_volume: tvIdx !== -1 && parts[tvIdx] !== '' ? Number(parts[tvIdx]) : null,
      real_volume: rvIdx !== -1 && parts[rvIdx] !== '' ? Number(parts[rvIdx]) : null,
      completeness_status: compIdx !== -1 ? parts[compIdx] : 'COMPLETE',
      instrument: instIdx !== -1 ? parts[instIdx] : 'XAUUSD',
      provider: provIdx !== -1 ? parts[provIdx] : undefined,
    });
  }
  return rows;
}

export function validateCanonicalOhlcSeries(params: {
  datasetId: string;
  instrument: string;
  timeframe: Emp001Timeframe;
  provider: string;
  timezone: string;
  precisionDigits: number;
  tickSize: number;
  rawCandles: RawCandleInput[];
  nowMs?: number;
}): { summary: DataValidationSummary; candles: CanonicalCandle[] } {
  const issues: DataValidationIssue[] = [];
  const nowMs = params.nowMs ?? Date.now();
  const tfMs = TF_DURATION_MS[params.timeframe];

  if (params.instrument.toUpperCase() !== 'XAUUSD') {
    issues.push({
      code: 'INSTRUMENT_NOT_XAUUSD',
      severity: 'HARD_BLOCKER',
      detail: `نطاق EMP-001 مقصور حصرياً على XAUUSD؛ تم رفض الأداة (${params.instrument}).`,
    });
  }
  if (!params.timezone || !['UTC', 'ETC/UTC', 'GMT', 'UTC+0', 'UTC+2', 'UTC+3'].includes(params.timezone.toUpperCase())) {
    issues.push({
      code: 'INVALID_TIMEZONE',
      severity: 'HARD_BLOCKER',
      detail: `المنطقة الزمنية غير معيارية أو مفقودة (${params.timezone}). يجب تحديد UTC أو منطقة موثقة.`,
    });
  }
  if (!Number.isInteger(params.precisionDigits) || params.precisionDigits < 1 || params.precisionDigits > 5 || params.tickSize <= 0) {
    issues.push({
      code: 'INVALID_PRECISION_OR_TICK',
      severity: 'HARD_BLOCKER',
      detail: `دقة التسعير (${params.precisionDigits}) أو حجم التيك (${params.tickSize}) غير صالح.`,
    });
  }
  if (!params.provider || params.provider.trim() === '') {
    issues.push({
      code: 'MISSING_FIELD',
      severity: 'HARD_BLOCKER',
      detail: 'اسم مزود البيانات (provider) مفقود.',
    });
  }
  if (params.rawCandles.length === 0) {
    issues.push({
      code: 'MISSING_FIELD',
      severity: 'HARD_BLOCKER',
      detail: 'السلسلة لا تحتوي على أي شموع.',
    });
  }

  const seenTs = new Set<number>();
  const providersSeen = new Set<string>();
  const validCandles: CanonicalCandle[] = [];
  let prevTs: number | null = null;
  let incompleteCount = 0;
  let gapCount = 0;
  let hasRealVolume = false;

  for (let i = 0; i < params.rawCandles.length; i++) {
    const r = params.rawCandles[i];
    if (r.instrument && r.instrument.toUpperCase() !== 'XAUUSD') {
      issues.push({
        code: 'INSTRUMENT_NOT_XAUUSD',
        severity: 'HARD_BLOCKER',
        detail: `صف رقم ${i + 1} يحتوي أداة غير XAUUSD (${r.instrument}).`,
      });
      continue;
    }
    if (r.provider) providersSeen.add(r.provider);

    const parsedTs =
      typeof r.timestamp === 'number'
        ? r.timestamp > 1e12
          ? r.timestamp
          : r.timestamp * 1000
        : Date.parse(String(r.timestamp));

    if (!Number.isFinite(parsedTs)) {
      issues.push({
        code: 'MISSING_FIELD',
        severity: 'HARD_BLOCKER',
        detail: `طابع زمني غير صالح في الصف ${i + 1}: ${String(r.timestamp)}`,
      });
      continue;
    }

    if (parsedTs > nowMs + 60_000) {
      issues.push({
        code: 'FUTURE_TIMESTAMP',
        severity: 'HARD_BLOCKER',
        candleTs: parsedTs,
        detail: `تسرب زمني مستقبلي عند ${new Date(parsedTs).toISOString()}`,
      });
    }

    if (seenTs.has(parsedTs)) {
      issues.push({
        code: 'DUPLICATE_TIMESTAMP',
        severity: 'HARD_BLOCKER',
        candleTs: parsedTs,
        detail: `تكرار الطابع الزمني للشمعة عند ${new Date(parsedTs).toISOString()}`,
      });
      continue;
    }
    seenTs.add(parsedTs);

    if (prevTs !== null && parsedTs <= prevTs) {
      issues.push({
        code: 'OUT_OF_ORDER',
        severity: 'HARD_BLOCKER',
        candleTs: parsedTs,
        detail: `اختلال الترتيب الزمني: ${new Date(parsedTs).toISOString()} سبق أو طابق ${new Date(prevTs).toISOString()}`,
      });
    }

    if (prevTs !== null && parsedTs - prevTs > tfMs * 1.5) {
      // Distinguish expected weekend gap (> 40h) from unexpected intra-week gap in warnings
      gapCount++;
      issues.push({
        code: 'TIME_GAP',
        severity: 'WARNING',
        candleTs: parsedTs,
        detail: `فجوة زمنية بمقدار ${((parsedTs - prevTs) / tfMs).toFixed(1)} شمعة قبل ${new Date(parsedTs).toISOString()}`,
      });
    }
    prevTs = parsedTs;

    if (![r.open, r.high, r.low, r.close].every((v) => Number.isFinite(v))) {
      issues.push({
        code: 'MISSING_FIELD',
        severity: 'HARD_BLOCKER',
        candleTs: parsedTs,
        detail: `قيم OHLC ناقصة أو غير رقمية عند ${new Date(parsedTs).toISOString()}`,
      });
      continue;
    }

    if (r.open <= 0 || r.high <= 0 || r.low <= 0 || r.close <= 0) {
      issues.push({
        code: 'NON_POSITIVE_PRICE',
        severity: 'HARD_BLOCKER',
        candleTs: parsedTs,
        detail: `أسعار غير موجبة عند ${new Date(parsedTs).toISOString()}`,
      });
      continue;
    }

    if (r.high < r.low || r.high < r.open || r.high < r.close || r.low > r.open || r.low > r.close) {
      issues.push({
        code: 'INVALID_OHLC',
        severity: 'HARD_BLOCKER',
        candleTs: parsedTs,
        detail: `فساد علاقة OHLC عند ${new Date(parsedTs).toISOString()} (O=${r.open}, H=${r.high}, L=${r.low}, C=${r.close})`,
      });
      continue;
    }

    const comp = String(r.completeness_status || 'COMPLETE').toUpperCase() === 'INCOMPLETE' ? 'INCOMPLETE' : 'COMPLETE';
    if (comp === 'INCOMPLETE') {
      incompleteCount++;
      issues.push({
        code: 'INCOMPLETE_CANDLE',
        severity: 'WARNING',
        candleTs: parsedTs,
        detail: `شمعة غير مكتملة عند ${new Date(parsedTs).toISOString()} — مستبعدة من إغلاقات التأكيد الصارمة`,
      });
    }

    const closeIso = new Date(parsedTs + tfMs).toISOString();
    const arrivalIso = r.arrival_time || closeIso;
    if (Date.parse(arrivalIso) - Date.parse(closeIso) > 5 * 60_000) {
      issues.push({
        code: 'DELAYED_ARRIVAL',
        severity: 'WARNING',
        candleTs: parsedTs,
        detail: `تأخر وصول الشمعة (${arrivalIso}) مقارنة بوقت الإغلاق (${closeIso})`,
      });
    }

    if (r.real_volume !== undefined && r.real_volume !== null && r.real_volume > 0) {
      hasRealVolume = true;
    }

    const cid = `E1C-${params.datasetId}-${params.timeframe}-${parsedTs}`;
    validCandles.push({
      candle_id: cid,
      dataset_id: params.datasetId,
      instrument: 'XAUUSD',
      timeframe: params.timeframe,
      ts: parsedTs,
      candle_close_time: closeIso,
      availability_time: Date.parse(arrivalIso) > Date.parse(closeIso) ? arrivalIso : closeIso,
      arrival_time: arrivalIso,
      open: Number(r.open.toFixed(params.precisionDigits)),
      high: Number(r.high.toFixed(params.precisionDigits)),
      low: Number(r.low.toFixed(params.precisionDigits)),
      close: Number(r.close.toFixed(params.precisionDigits)),
      bid: r.bid ?? null,
      ask: r.ask ?? null,
      tick_volume: r.tick_volume ?? null,
      real_volume: r.real_volume ?? null,
      provider: params.provider,
      timezone: params.timezone,
      precision_digits: params.precisionDigits,
      tick_size: params.tickSize,
      completeness_status: comp,
    });
  }

  if (providersSeen.size > 1) {
    issues.push({
      code: 'MIXED_PROVIDERS',
      severity: 'HARD_BLOCKER',
      detail: `تم اكتشاف خلط غير مصرح به بين مزودي بيانات متعددين: ${Array.from(providersSeen).join(', ')}`,
    });
  }

  const hardBlockers = issues.filter((x) => x.severity === 'HARD_BLOCKER');
  const blocked = hardBlockers.length > 0 || validCandles.length === 0;

  return {
    summary: {
      valid: !blocked,
      blocked,
      totalRows: params.rawCandles.length,
      validCount: validCandles.length,
      invalidCount: params.rawCandles.length - validCandles.length,
      incompleteCount,
      gapCount,
      tickVolumeOnly: !hasRealVolume,
      issues,
    },
    candles: validCandles,
  };
}

export function persistCanonicalDataset(
  params: {
    datasetId?: string;
    timeframe: Emp001Timeframe;
    provider: string;
    timezone: string;
    precisionDigits: number;
    tickSize: number;
    rawCandles: RawCandleInput[];
    isDemoOrFixture: boolean;
  },
  actorId = 'SYSTEM',
  actorRole = 'SYSTEM'
) {
  const now = new Date().toISOString();
  const datasetId =
    params.datasetId ||
    `E1DS-${params.timeframe}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const { summary, candles } = validateCanonicalOhlcSeries({
    datasetId,
    instrument: 'XAUUSD',
    timeframe: params.timeframe,
    provider: params.provider,
    timezone: params.timezone,
    precisionDigits: params.precisionDigits,
    tickSize: params.tickSize,
    rawCandles: params.rawCandles,
  });

  const validationStatus = summary.blocked
    ? 'BLOCKED'
    : summary.issues.length > 0
      ? 'VALID_WITH_WARNINGS'
      : 'VALID';

  db.prepare(
    `INSERT OR REPLACE INTO emp001_datasets (
      dataset_id, instrument, timeframe, provider, timezone, precision_digits, tick_size,
      candle_count, valid_count, invalid_count, validation_status, validation_report_json,
      is_demo_or_fixture, uploaded_by, created_at
    ) VALUES (?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    datasetId,
    params.timeframe,
    params.provider,
    params.timezone,
    params.precisionDigits,
    params.tickSize,
    summary.totalRows,
    summary.validCount,
    summary.invalidCount,
    validationStatus,
    JSON.stringify(summary),
    params.isDemoOrFixture ? 1 : 0,
    actorId,
    now
  );

  if (!summary.blocked) {
    const insC = db.prepare(
      `INSERT OR REPLACE INTO emp001_candles (
        candle_id, dataset_id, instrument, timeframe, ts, open, high, low, close,
        bid, ask, tick_volume, real_volume, provider, timezone, precision_digits, tick_size,
        arrival_time, availability_time, completeness_status
      ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const tx = db.transaction(() => {
      for (const c of candles) {
        insC.run(
          c.candle_id,
          c.dataset_id,
          c.timeframe,
          c.ts,
          c.open,
          c.high,
          c.low,
          c.close,
          c.bid ?? null,
          c.ask ?? null,
          c.tick_volume,
          c.real_volume,
          c.provider,
          c.timezone,
          c.precision_digits,
          c.tick_size,
          c.arrival_time,
          c.availability_time,
          c.completeness_status
        );
      }
    });
    tx();
  }

  appendAuditLog(actorId, actorRole, 'EMP001_INGEST_DATASET', 'emp001_datasets', datasetId, {
    timeframe: params.timeframe,
    validationStatus,
    validCount: summary.validCount,
    isDemoOrFixture: params.isDemoOrFixture,
  });
  schedulePostgresSnapshotSync(db);

  return { datasetId, validationStatus, summary, storedCandles: summary.blocked ? 0 : candles.length };
}

/**
 * Deterministic Historical Research Fixture Generator (EXPLICITLY marked is_demo_or_fixture = true)
 * Never presented as live broker feed; exists strictly so users & tests can evaluate structure logic offline.
 */
export function generateExplicitDemoResearchFixture(timeframe: Emp001Timeframe, count = 140): RawCandleInput[] {
  const tfMs = TF_DURATION_MS[timeframe];
  const baseStart = Date.now() - (count + 4) * tfMs;
  const candles: RawCandleInput[] = [];
  let price = 2640.0;

  // Structured deterministic trajectory: Uptrend -> Equal Highs Range -> Bearish MSS/CHOCH -> Recovery
  for (let i = 0; i < count; i++) {
    const ts = baseStart + i * tfMs;
    const phase = i < 45 ? 1 : i < 75 ? 0 : i < 110 ? -1 : 0.7;
    const wave = Math.sin(i * 0.45) * 4.8 + phase * 1.35;
    const open = Number(price.toFixed(2));
    const close = Number((open + wave).toFixed(2));
    const high = Number((Math.max(open, close) + 1.8 + (i % 4) * 0.6).toFixed(2));
    const low = Number((Math.min(open, close) - 1.7 - ((i + 2) % 4) * 0.5).toFixed(2));
    candles.push({
      timestamp: ts,
      open,
      high,
      low,
      close,
      tick_volume: 420 + (i % 17) * 35,
      real_volume: null, // Honest: no real exchange orderbook volume in fixture
      completeness_status: 'COMPLETE',
      instrument: 'XAUUSD',
    });
    price = close;
  }
  return candles;
}
