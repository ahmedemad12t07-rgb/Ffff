import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getRuntimeComputeProfile } from '../utils/runtimeProfile.ts';
import { isGoldMarketClosedUtc } from './freeGoldFeedEngine.ts';
import type { CandleBar } from './marketEngine.ts';

export type ArchiveTimeframe = 'M15' | 'H1' | 'H4';
export type ExtendedArchiveTimeframe = 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const ARCHIVE_CSV_DATA_SOURCE = 'ARCHIVE_CSV_SPOT_BID';
export const ARCHIVE_M1_SAMPLE_DATA_SOURCE = 'ARCHIVE_CSV_SPOT_M1_SAMPLE';

const ARCHIVE_FILES: Record<ArchiveTimeframe, string> = {
  M15: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-m15-bid-2025-12-10-2026-12-10_213ea498.csv'),
  H1: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-h1-bid-2025-12-10-2026-12-10_9e732eb9.csv'),
  H4: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-h4-bid-2025-12-10-2026-12-10_b5d13f80.csv'),
};

const EXTENDED_ARCHIVE_FILES: Record<ExtendedArchiveTimeframe, string> = {
  M15: ARCHIVE_FILES.M15,
  M30: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-m30-bid-2025-12-10-2026-12-10_7b3c8619.csv'),
  H1: ARCHIVE_FILES.H1,
  H4: ARCHIVE_FILES.H4,
  D1: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-d1-bid-2025-12-10-2026-12-10_364475df.csv'),
};

const M1_SAMPLE_FILE = path.resolve(process.cwd(), 'public/assets/aistudio/XAUUSD_M1_LAST_500_dcd0ab8d.csv');

export interface QuarantinedArchiveEntry {
  timeframe: string;
  filePath: string;
  sha256: string;
  rawRows: number;
  classification: 'GOLD_FUTURES_PROXY_GC_F';
  quarantineReason: string;
  evidenceSummary: string;
  allowedInSpotArchive: false;
  allowedInLiveMarketData: false;
}

export const QUARANTINED_ARCHIVE_FILES: readonly QuarantinedArchiveEntry[] = [
  {
    timeframe: 'M15',
    filePath: 'public/assets/aistudio/XAUUSD_M15_LAST_500_20bd6d8f.csv',
    sha256: '20bd6d8fd7a9d5be0a8a436979e11394a0ad1e4f737b9393081347b70fc26b43',
    rawRows: 500,
    classification: 'GOLD_FUTURES_PROXY_GC_F',
    quarantineReason: 'تم العزل الجنائي: الملف يمثل عقود ذهب آجلة (Futures Proxy) وليس Spot XAUUSD.',
    evidenceSummary:
      '381/500 صف بدقة IEEE float32 (مثل 3653.39990234375) وفارق سعري ثابت +$14.07 إلى +$16.08 فوق تغذية Deriv Spot frxXAUUSD على 18 شمعة متداخلة يوم 2026-12-24.',
    allowedInSpotArchive: false,
    allowedInLiveMarketData: false,
  },
];

const DEFAULT_EMBARGO_BARS: Record<ExtendedArchiveTimeframe, number> = {
  M15: 32, // 8 hours clean embargo gap between IS and OOS
  M30: 16, // 8 hours clean embargo gap
  H1: 16,  // 16 hours clean embargo gap
  H4: 8,   // 32 hours clean embargo gap
  D1: 5,   // 5 trading days clean embargo gap
};

export interface CsvArchiveLoadResult {
  timeframe: ExtendedArchiveTimeframe;
  filePath: string;
  sha256: string;
  dataSource: string;
  originNote: string;
  rawCount: number;
  validBarsCount: number;
  closedMarketFlatExcludedCount: number;
  validFlatBarsRetainedCount: number;
  activeNonFlatCount: number;
  invalidSyntaxCount: number;
  ohlcInvalidCount: number;
  duplicateTsCount: number;
  outOfOrderCount: number;
  firstTs: number | null;
  lastTs: number | null;
  firstIso: string | null;
  lastIso: string | null;
  bars: CandleBar[];
}

export interface CsvArchiveIsOosSplit {
  timeframe: ExtendedArchiveTimeframe;
  dataSource: string;
  sha256: string;
  totalCleanBars: number;
  inSampleBars: CandleBar[];
  embargoBars: CandleBar[];
  outOfSampleBars: CandleBar[];
  embargoCount: number;
  inSampleRange: { fromIso: string | null; toIso: string | null; count: number };
  oosRange: { fromIso: string | null; toIso: string | null; count: number };
  strictlyNonOverlapping: boolean;
  oosLockedFromTraining: true;
}

export interface SupplementarySampleResult {
  timeframe: 'M1';
  filePath: string;
  sha256: string;
  dataSource: string;
  originNote: string;
  hasVolume: true;
  rawCount: number;
  validBarsCount: number;
  invalidSyntaxCount: number;
  ohlcInvalidCount: number;
  duplicateTsCount: number;
  outOfOrderCount: number;
  firstTs: number | null;
  lastTs: number | null;
  firstIso: string | null;
  lastIso: string | null;
  crossCheckNote: string;
  bars: CandleBar[];
}

function getCsvCacheLimits() {
  const profile = getRuntimeComputeProfile();
  return {
    maxCachedArchives: profile.recommendedCsvCacheArchives,
    maxCacheBytes: profile.recommendedCsvCacheBytes,
  };
}
const MAX_SAMPLE_CACHE_ENTRIES = 1;
const BYTES_PER_CSV_BAR_EST = 260;

const archiveCache = new Map<string, { value: CsvArchiveLoadResult; estBytes: number }>();
const sampleCache = new Map<string, { value: SupplementarySampleResult; estBytes: number }>();

export interface CsvArchiveCacheTelemetry {
  cachedArchives: string[];
  cachedSamples: string[];
  estimatedArchiveBytes: number;
  estimatedSampleBytes: number;
  estimatedTotalBytes: number;
  maxCacheBytes: number;
  maxCachedArchives: number;
  maxCachedSamples: number;
}

function setBoundedByteCache<T>(
  cache: Map<string, { value: T; estBytes: number }>,
  key: string,
  value: T,
  estBytes: number,
  maxEntries: number,
  maxBytes: number
): void {
  if (cache.has(key)) {
    cache.delete(key);
  }
  if (estBytes > maxBytes) {
    // Entry alone exceeds budget — do not pin in RAM
    return;
  }
  while (cache.size >= maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  let totalBytes = estBytes;
  for (const entry of cache.values()) totalBytes += entry.estBytes;
  while (totalBytes > maxBytes && cache.size > 0) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = cache.get(oldestKey);
    cache.delete(oldestKey);
    totalBytes -= evicted?.estBytes ?? 0;
  }
  cache.set(key, { value, estBytes });
}

export function getCsvArchiveCacheTelemetry(): CsvArchiveCacheTelemetry {
  const { maxCachedArchives, maxCacheBytes } = getCsvCacheLimits();
  let estimatedArchiveBytes = 0;
  for (const e of archiveCache.values()) estimatedArchiveBytes += e.estBytes;
  let estimatedSampleBytes = 0;
  for (const e of sampleCache.values()) estimatedSampleBytes += e.estBytes;
  return {
    cachedArchives: Array.from(archiveCache.keys()),
    cachedSamples: Array.from(sampleCache.keys()),
    estimatedArchiveBytes,
    estimatedSampleBytes,
    estimatedTotalBytes: estimatedArchiveBytes + estimatedSampleBytes,
    maxCacheBytes,
    maxCachedArchives,
    maxCachedSamples: MAX_SAMPLE_CACHE_ENTRIES,
  };
}

export function clearCsvArchiveCache(): void {
  archiveCache.clear();
  sampleCache.clear();
}

export function normalizeArchiveTimeframe(tf: string): ArchiveTimeframe | null {
  const upper = String(tf || '').trim().toUpperCase();
  if (upper === 'M15' || upper === 'H1' || upper === 'H4') {
    return upper;
  }
  return null;
}

export function normalizeExtendedArchiveTimeframe(tf: string): ExtendedArchiveTimeframe | null {
  const upper = String(tf || '').trim().toUpperCase();
  if (upper === 'M15' || upper === 'M30' || upper === 'H1' || upper === 'H4' || upper === 'D1') {
    return upper;
  }
  return null;
}

function isClosedMarketTimestamp(ms: number): boolean {
  const hoursCheck = isGoldMarketClosedUtc(ms);
  if (hoursCheck.closed) return true;
  const d = new Date(ms);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  return day === 6 || (day === 0 && hour < 23);
}

/**
 * Loads historical XAUUSD Bid CSV archive strictly READ-ONLY from disk.
 * Never modifies original CSV files and never writes archive rows into live SQLite `market_data`.
 * Distinguishes closed-market flat padding from valid in-session flat candles.
 */
export function loadCsvHistoricalArchive(
  timeframe: ArchiveTimeframe,
  opts?: { excludeClosedMarketFlatBars?: boolean; bypassCache?: boolean }
): CsvArchiveLoadResult {
  return loadExtendedCsvHistoricalArchive(timeframe, opts);
}

export function loadExtendedCsvHistoricalArchive(
  timeframe: ExtendedArchiveTimeframe,
  opts?: { excludeClosedMarketFlatBars?: boolean; bypassCache?: boolean }
): CsvArchiveLoadResult {
  const excludeClosedFlat = opts?.excludeClosedMarketFlatBars !== false;
  const filePath = EXTENDED_ARCHIVE_FILES[timeframe];
  if (!fs.existsSync(filePath)) {
    throw new Error(`ملف الأرشيف التاريخي غير موجود للإطار ${timeframe}: ${filePath}`);
  }

  const rawBuffer = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(rawBuffer).digest('hex');
  const cacheKey = `${timeframe}:${excludeClosedFlat ? 'CLEAN' : 'ALL'}:${sha256}`;
  if (!opts?.bypassCache && archiveCache.has(cacheKey)) {
    const hit = archiveCache.get(cacheKey)!;
    // Refresh recency order for LRU eviction
    archiveCache.delete(cacheKey);
    archiveCache.set(cacheKey, hit);
    return hit.value;
  }

  const lines = rawBuffer.toString('utf8').split(/\r?\n/).filter((l) => l.length > 0);
  const dataLines = lines.length > 0 && lines[0].toLowerCase().includes('timestamp') ? lines.slice(1) : lines;

  let rawCount = 0;
  let invalidSyntaxCount = 0;
  let ohlcInvalidCount = 0;
  let duplicateTsCount = 0;
  let outOfOrderCount = 0;
  let closedMarketFlatExcludedCount = 0;
  let validFlatBarsRetainedCount = 0;
  let activeNonFlatCount = 0;

  let prevTs = -Infinity;
  const seenTs = new Set<number>();
  const bars: CandleBar[] = [];

  for (const line of dataLines) {
    rawCount++;
    const parts = line.split(',');
    if (parts.length < 5) {
      invalidSyntaxCount++;
      continue;
    }
    const rawTs = parts[0].trim();
    const ts = /^\d+$/.test(rawTs) ? (rawTs.length <= 10 ? Number(rawTs) * 1000 : Number(rawTs)) : Date.parse(rawTs);
    const open = Number(parts[1]);
    const high = Number(parts[2]);
    const low = Number(parts[3]);
    const close = Number(parts[4]);
    const volume = parts[5] !== undefined ? Number(parts[5]) : 0;

    if (
      !Number.isFinite(ts) ||
      ts <= 0 ||
      ![open, high, low, close].every(Number.isFinite) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0
    ) {
      invalidSyntaxCount++;
      continue;
    }

    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) {
      ohlcInvalidCount++;
      continue;
    }

    if (seenTs.has(ts)) {
      duplicateTsCount++;
      continue;
    }
    seenTs.add(ts);

    if (ts < prevTs) {
      outOfOrderCount++;
    }
    prevTs = Math.max(prevTs, ts);

    const isFlat = high === low && open === high && close === high;
    const isClosedMarketPad = isFlat && isClosedMarketTimestamp(ts);

    if (isClosedMarketPad && excludeClosedFlat) {
      closedMarketFlatExcludedCount++;
      continue;
    }

    if (isFlat) {
      validFlatBarsRetainedCount++;
    } else {
      activeNonFlatCount++;
    }

    bars.push({
      ts,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
      spread: null,
      data_source: ARCHIVE_CSV_DATA_SOURCE,
      is_demo: 0,
    });
  }

  if (outOfOrderCount > 0) {
    bars.sort((a, b) => a.ts - b.ts);
  }

  const result: CsvArchiveLoadResult = {
    timeframe,
    filePath,
    sha256,
    dataSource: ARCHIVE_CSV_DATA_SOURCE,
    originNote: 'Read-only Spot XAUUSD Bid CSV archive (2025-12-10 to 2026-12-09 UTC; vendor unattributed)',
    rawCount,
    validBarsCount: bars.length,
    closedMarketFlatExcludedCount,
    validFlatBarsRetainedCount,
    activeNonFlatCount,
    invalidSyntaxCount,
    ohlcInvalidCount,
    duplicateTsCount,
    outOfOrderCount,
    firstTs: bars[0]?.ts ?? null,
    lastTs: bars[bars.length - 1]?.ts ?? null,
    firstIso: bars[0] ? new Date(bars[0].ts).toISOString() : null,
    lastIso: bars[bars.length - 1] ? new Date(bars[bars.length - 1].ts).toISOString() : null,
    bars,
  };

  const { maxCachedArchives, maxCacheBytes } = getCsvCacheLimits();
  setBoundedByteCache(
    archiveCache,
    cacheKey,
    result,
    bars.length * BYTES_PER_CSV_BAR_EST,
    maxCachedArchives,
    maxCacheBytes
  );
  return result;
}

/**
 * Chronological In-Sample (Train) / Embargo / Out-of-Sample (OOS) split.
 * Enforces zero timestamp overlap and an embargo buffer so OOS is strictly locked from training/optimization.
 */
export function getCsvArchiveIsOosSplit(
  timeframe: ArchiveTimeframe,
  opts?: { inSampleRatio?: number; embargoBars?: number }
): CsvArchiveIsOosSplit {
  return getExtendedCsvArchiveIsOosSplit(timeframe, opts);
}

export function getExtendedCsvArchiveIsOosSplit(
  timeframe: ExtendedArchiveTimeframe,
  opts?: { inSampleRatio?: number; embargoBars?: number }
): CsvArchiveIsOosSplit {
  const archive = loadExtendedCsvHistoricalArchive(timeframe, { excludeClosedMarketFlatBars: true });
  const bars = archive.bars;
  const ratio = Math.min(0.75, Math.max(0.5, opts?.inSampleRatio ?? 0.6));
  const embargoTarget = Math.max(4, Math.floor(opts?.embargoBars ?? DEFAULT_EMBARGO_BARS[timeframe]));

  if (bars.length < embargoTarget + 80) {
    throw new Error(`بيانات الأرشيف للإطار ${timeframe} غير كافية للفصل الزمني IS/OOS مع Embargo.`);
  }

  const rawSplitIdx = Math.floor(bars.length * ratio);
  const halfBefore = Math.floor(embargoTarget / 2);
  const halfAfter = embargoTarget - halfBefore;

  const isEndIdx = Math.max(40, rawSplitIdx - halfBefore);
  const oosStartIdx = Math.min(bars.length - 40, rawSplitIdx + halfAfter);

  const inSampleBars = bars.slice(0, isEndIdx);
  const embargoBars = bars.slice(isEndIdx, oosStartIdx);
  const outOfSampleBars = bars.slice(oosStartIdx);

  assertNonOverlappingIsOos(inSampleBars, outOfSampleBars, embargoBars.length > 0 ? 1 : 0);

  return {
    timeframe,
    dataSource: archive.dataSource,
    sha256: archive.sha256,
    totalCleanBars: bars.length,
    inSampleBars,
    embargoBars,
    outOfSampleBars,
    embargoCount: embargoBars.length,
    inSampleRange: {
      fromIso: inSampleBars[0] ? new Date(inSampleBars[0].ts).toISOString() : null,
      toIso: inSampleBars[inSampleBars.length - 1] ? new Date(inSampleBars[inSampleBars.length - 1].ts).toISOString() : null,
      count: inSampleBars.length,
    },
    oosRange: {
      fromIso: outOfSampleBars[0] ? new Date(outOfSampleBars[0].ts).toISOString() : null,
      toIso: outOfSampleBars[outOfSampleBars.length - 1] ? new Date(outOfSampleBars[outOfSampleBars.length - 1].ts).toISOString() : null,
      count: outOfSampleBars.length,
    },
    strictlyNonOverlapping: true,
    oosLockedFromTraining: true,
  };
}

/**
 * Loads the isolated 1-day M1 XAUUSD Spot OHLCV sample (500 bars, 2026-09-25).
 * Kept strictly separated from the 1-year Spot Bid archive (different schema with volume).
 */
export function loadM1SpotSampleArchive(opts?: { bypassCache?: boolean }): SupplementarySampleResult {
  if (!fs.existsSync(M1_SAMPLE_FILE)) {
    throw new Error(`ملف عينة M1 التاريخية غير موجود: ${M1_SAMPLE_FILE}`);
  }
  const rawBuffer = fs.readFileSync(M1_SAMPLE_FILE);
  const sha256 = crypto.createHash('sha256').update(rawBuffer).digest('hex');
  const cacheKey = `M1_SAMPLE:${sha256}`;
  if (!opts?.bypassCache && sampleCache.has(cacheKey)) {
    const hit = sampleCache.get(cacheKey)!;
    sampleCache.delete(cacheKey);
    sampleCache.set(cacheKey, hit);
    return hit.value;
  }

  const lines = rawBuffer.toString('utf8').split(/\r?\n/).filter((l) => l.length > 0);
  const dataLines = lines.length > 0 && lines[0].toLowerCase().includes('timestamp') ? lines.slice(1) : lines;

  let rawCount = 0;
  let invalidSyntaxCount = 0;
  let ohlcInvalidCount = 0;
  let duplicateTsCount = 0;
  let outOfOrderCount = 0;
  let prevTs = -Infinity;
  const seenTs = new Set<number>();
  const bars: CandleBar[] = [];

  for (const line of dataLines) {
    rawCount++;
    const parts = line.split(',');
    if (parts.length < 5) {
      invalidSyntaxCount++;
      continue;
    }
    const rawTs = parts[0].trim();
    const ts = /^\d+$/.test(rawTs) ? (rawTs.length <= 10 ? Number(rawTs) * 1000 : Number(rawTs)) : Date.parse(rawTs);
    const open = Number(parts[1]);
    const high = Number(parts[2]);
    const low = Number(parts[3]);
    const close = Number(parts[4]);
    const volume = parts[5] !== undefined ? Number(parts[5]) : 0;

    if (!Number.isFinite(ts) || ts <= 0 || ![open, high, low, close].every(Number.isFinite) || open <= 0 || high <= 0 || low <= 0 || close <= 0) {
      invalidSyntaxCount++;
      continue;
    }
    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) {
      ohlcInvalidCount++;
      continue;
    }
    if (seenTs.has(ts)) {
      duplicateTsCount++;
      continue;
    }
    seenTs.add(ts);
    if (ts < prevTs) outOfOrderCount++;
    prevTs = Math.max(prevTs, ts);

    bars.push({
      ts,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      spread: null,
      data_source: ARCHIVE_M1_SAMPLE_DATA_SOURCE,
      is_demo: 0,
    });
  }

  if (outOfOrderCount > 0) bars.sort((a, b) => a.ts - b.ts);

  const result: SupplementarySampleResult = {
    timeframe: 'M1',
    filePath: M1_SAMPLE_FILE,
    sha256,
    dataSource: ARCHIVE_M1_SAMPLE_DATA_SOURCE,
    originNote: 'Isolated single-day Spot XAUUSD M1 OHLCV sample (2026-09-25 12:25–20:44 UTC; includes tick volume; vendor unattributed)',
    hasVolume: true,
    rawCount,
    validBarsCount: bars.length,
    invalidSyntaxCount,
    ohlcInvalidCount,
    duplicateTsCount,
    outOfOrderCount,
    firstTs: bars[0]?.ts ?? null,
    lastTs: bars[bars.length - 1]?.ts ?? null,
    firstIso: bars[0] ? new Date(bars[0].ts).toISOString() : null,
    lastIso: bars[bars.length - 1] ? new Date(bars[bars.length - 1].ts).toISOString() : null,
    crossCheckNote: 'Matched 33 full 15-bar buckets against xauusd-m15-bid on 2026-09-25: mean abs close diff $0.233, max $1.005 (normal Spot bid/mid spread).',
    bars,
  };

  setBoundedByteCache(
    sampleCache,
    cacheKey,
    result,
    bars.length * BYTES_PER_CSV_BAR_EST,
    MAX_SAMPLE_CACHE_ENTRIES,
    4 * 1024 * 1024
  );
  return result;
}

/**
 * Guard invariant ensuring IS (training) and OOS (validation) datasets never overlap
 * and retain a positive chronological embargo gap.
 */
export function assertNonOverlappingIsOos(
  inSampleBars: CandleBar[],
  outOfSampleBars: CandleBar[],
  minEmbargoGapMs = 1
): void {
  if (inSampleBars.length === 0 || outOfSampleBars.length === 0) {
    throw new Error('لا يمكن قبول تقسيم IS/OOS عندما تكون إحدى المجموعتين فارغة.');
  }
  const maxIsTs = inSampleBars[inSampleBars.length - 1].ts;
  const minOosTs = outOfSampleBars[0].ts;
  if (minOosTs <= maxIsTs) {
    throw new Error(`تداخل زمني غير مسموح بين بيانات التدريب IS (${new Date(maxIsTs).toISOString()}) وبيانات الاختبار OOS (${new Date(minOosTs).toISOString()}).`);
  }
  if (minOosTs - maxIsTs < minEmbargoGapMs) {
    throw new Error('انتهاك حد العزل الزمني (Embargo) بين بيانات التدريب IS وبيانات الاختبار OOS.');
  }
}

function summarizeExtendedTimeframe(tf: ExtendedArchiveTimeframe) {
  const res = loadExtendedCsvHistoricalArchive(tf, { excludeClosedMarketFlatBars: true });
  const split = getExtendedCsvArchiveIsOosSplit(tf);
  return {
    timeframe: tf,
    filePath: path.relative(process.cwd(), res.filePath),
    sha256: res.sha256,
    dataSource: res.dataSource,
    rawCount: res.rawCount,
    validBarsCount: res.validBarsCount,
    closedMarketFlatExcludedCount: res.closedMarketFlatExcludedCount,
    validFlatBarsRetainedCount: res.validFlatBarsRetainedCount,
    activeNonFlatCount: res.activeNonFlatCount,
    invalidSyntaxCount: res.invalidSyntaxCount,
    ohlcInvalidCount: res.ohlcInvalidCount,
    duplicateTsCount: res.duplicateTsCount,
    outOfOrderCount: res.outOfOrderCount,
    firstIso: res.firstIso,
    lastIso: res.lastIso,
    inSampleRange: split.inSampleRange,
    embargoCount: split.embargoCount,
    oosRange: split.oosRange,
  };
}

export function getArchiveSummaryAllTimeframes() {
  return (['M15', 'H1', 'H4'] as ArchiveTimeframe[]).map((tf) => summarizeExtendedTimeframe(tf));
}

export function getExtendedArchiveSummaryAllTimeframes() {
  return (['M15', 'M30', 'H1', 'H4', 'D1'] as ExtendedArchiveTimeframe[]).map((tf) => summarizeExtendedTimeframe(tf));
}

export function getFullHistoricalArchiveInventory() {
  const extendedArchives = getExtendedArchiveSummaryAllTimeframes();
  const m1Sample = loadM1SpotSampleArchive();
  const supplementarySamples = [
    {
      timeframe: m1Sample.timeframe,
      filePath: path.relative(process.cwd(), m1Sample.filePath),
      sha256: m1Sample.sha256,
      dataSource: m1Sample.dataSource,
      hasVolume: m1Sample.hasVolume,
      rawCount: m1Sample.rawCount,
      validBarsCount: m1Sample.validBarsCount,
      invalidSyntaxCount: m1Sample.invalidSyntaxCount,
      ohlcInvalidCount: m1Sample.ohlcInvalidCount,
      duplicateTsCount: m1Sample.duplicateTsCount,
      outOfOrderCount: m1Sample.outOfOrderCount,
      firstIso: m1Sample.firstIso,
      lastIso: m1Sample.lastIso,
      crossCheckNote: m1Sample.crossCheckNote,
    },
  ];
  const totalRawSpotBidRows = extendedArchives.reduce((sum, a) => sum + a.rawCount, 0);
  const totalCleanSpotBidRows = extendedArchives.reduce((sum, a) => sum + a.validBarsCount, 0);
  const totalQuarantinedRows = QUARANTINED_ARCHIVE_FILES.reduce((sum, q) => sum + q.rawRows, 0);

  return {
    totalCsvFiles: extendedArchives.length + supplementarySamples.length + QUARANTINED_ARCHIVE_FILES.length,
    coveredTimeframes: ['M1', 'M15', 'M30', 'H1', 'H4', 'D1'] as const,
    totalRawCsvRows: totalRawSpotBidRows + m1Sample.rawCount + totalQuarantinedRows,
    totalRawSpotBidRows,
    totalCleanSpotBidRows,
    extendedArchives,
    supplementarySamples,
    quarantinedFiles: QUARANTINED_ARCHIVE_FILES,
  };
}
