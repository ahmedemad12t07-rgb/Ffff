import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isGoldMarketClosedUtc } from './freeGoldFeedEngine.ts';
import type { CandleBar } from './marketEngine.ts';

export type ArchiveTimeframe = 'M15' | 'H1' | 'H4';

export const ARCHIVE_CSV_DATA_SOURCE = 'ARCHIVE_CSV_SPOT_BID';

const ARCHIVE_FILES: Record<ArchiveTimeframe, string> = {
  M15: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-m15-bid-2025-12-10-2026-12-10_213ea498.csv'),
  H1: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-h1-bid-2025-12-10-2026-12-10_9e732eb9.csv'),
  H4: path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-h4-bid-2025-12-10-2026-12-10_b5d13f80.csv'),
};

const DEFAULT_EMBARGO_BARS: Record<ArchiveTimeframe, number> = {
  M15: 32, // 8 hours clean embargo gap between IS and OOS
  H1: 16,  // 16 hours clean embargo gap
  H4: 8,   // 32 hours clean embargo gap
};

export interface CsvArchiveLoadResult {
  timeframe: ArchiveTimeframe;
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
  timeframe: ArchiveTimeframe;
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

const archiveCache = new Map<string, CsvArchiveLoadResult>();

export function normalizeArchiveTimeframe(tf: string): ArchiveTimeframe | null {
  const upper = String(tf || '').trim().toUpperCase();
  if (upper === 'M15' || upper === 'H1' || upper === 'H4') {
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
  const excludeClosedFlat = opts?.excludeClosedMarketFlatBars !== false;
  const filePath = ARCHIVE_FILES[timeframe];
  if (!fs.existsSync(filePath)) {
    throw new Error(`ملف الأرشيف التاريخي غير موجود للإطار ${timeframe}: ${filePath}`);
  }

  const rawBuffer = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(rawBuffer).digest('hex');
  const cacheKey = `${timeframe}:${excludeClosedFlat ? 'CLEAN' : 'ALL'}:${sha256}`;
  if (!opts?.bypassCache && archiveCache.has(cacheKey)) {
    return archiveCache.get(cacheKey)!;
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

  archiveCache.set(cacheKey, result);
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
  const archive = loadCsvHistoricalArchive(timeframe, { excludeClosedMarketFlatBars: true });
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

export function getArchiveSummaryAllTimeframes() {
  return (['M15', 'H1', 'H4'] as ArchiveTimeframe[]).map((tf) => {
    const res = loadCsvHistoricalArchive(tf, { excludeClosedMarketFlatBars: true });
    const split = getCsvArchiveIsOosSplit(tf);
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
  });
}
