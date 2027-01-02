import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getRuntimeComputeProfile } from '../utils/runtimeProfile.ts';
import { isGoldMarketClosedUtc } from './freeGoldFeedEngine.ts';
import type { CandleBar } from './marketEngine.ts';

export type DukascopyTimeframe = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const DUKASCOPY_SOURCE_ID = 'DUKASCOPY_XAUUSD_SPOT_BID_ASK_6YR';
export const DUKASCOPY_DIR = path.resolve(
  process.cwd(),
  'data/research_historical/dukascopy_xauusd_m1/derived'
);

const DUKASCOPY_FILES: Record<DukascopyTimeframe, string> = {
  M5: path.join(DUKASCOPY_DIR, 'xauusd_m5_bid_ask_2020-01-01_2025-12-09.csv.gz'),
  M15: path.join(DUKASCOPY_DIR, 'xauusd_m15_bid_ask_2020-01-01_2025-12-09.csv.gz'),
  M30: path.join(DUKASCOPY_DIR, 'xauusd_m30_bid_ask_2020-01-01_2025-12-09.csv.gz'),
  H1: path.join(DUKASCOPY_DIR, 'xauusd_h1_bid_ask_2020-01-01_2025-12-09.csv.gz'),
  H4: path.join(DUKASCOPY_DIR, 'xauusd_h4_policy_classified_2020-01-01_2025-12-09.csv.gz'),
  D1: path.join(DUKASCOPY_DIR, 'xauusd_d1_session_classified_2020-01-01_2025-12-09.csv.gz'),
};

const TF_DURATION_MS: Record<DukascopyTimeframe, number> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

export interface DukascopyBidAskBar extends CandleBar {
  /** Bar close timestamp in UTC ms (feature availability timestamp for causal alignment) */
  closeTs: number;
  tsIsoUtc: string;
  bidOpen: number;
  bidHigh: number;
  bidLow: number;
  bidClose: number;
  askOpen: number;
  askHigh: number;
  askLow: number;
  askClose: number;
  spreadOpen: number;
  spreadClose: number;
  spreadMin: number;
  spreadMax: number;
  spreadMean: number;
  tickCount: number;
  m1BarsPresent: number | null;
  m1BarsExpected: number | null;
  isFullBucket: boolean;
  negSpreadTicks: number;
  policyClass: string | null;
}

export interface DukascopyIntegrityReport {
  timeframe: DukascopyTimeframe;
  filePath: string;
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  dataSource: typeof DUKASCOPY_SOURCE_ID;
  dataCategory: 'HISTORICAL_DUKASCOPY_BID_ASK';
  rawRows: number;
  validBarsCount: number;
  excludedInvalidSyntax: number;
  excludedInvalidOhlc: number;
  excludedNegativeSpread: number;
  excludedDuplicateTs: number;
  outOfOrderSortedCount: number;
  excludedPolicyPartialCount: number;
  unexplainedGapsCount: number;
  weekendOrClosedGapsCount: number;
  abnormalSpreadCount: number;
  firstTs: number | null;
  lastTs: number | null;
  firstIso: string | null;
  lastIso: string | null;
  spreadSummary: {
    minUsd: number | null;
    medianUsd: number | null;
    p95Usd: number | null;
    maxUsd: number | null;
    meanUsd: number | null;
  };
  futuresMixed: false;
  demoMixed: false;
}

export interface DukascopyLoadResult {
  report: DukascopyIntegrityReport;
  bars: DukascopyBidAskBar[];
}

export interface DukascopyIsOosSplit {
  timeframe: DukascopyTimeframe;
  sha256: string;
  dataSource: typeof DUKASCOPY_SOURCE_ID;
  inSampleWindowUtc: string;
  embargoWindowUtc: string;
  outOfSampleWindowUtc: string;
  inSampleBars: DukascopyBidAskBar[];
  embargoBars: DukascopyBidAskBar[];
  outOfSampleBars: DukascopyBidAskBar[];
  overlapBars: number;
  strictlyNonOverlapping: boolean;
  embargoGapHours: number;
}

export interface CausalMtfContext {
  m15Bar: DukascopyBidAskBar;
  h1Bar: DukascopyBidAskBar | null;
  h1Index: number;
  h1TrendDir: -1 | 0 | 1;
  h1Ema20: number | null;
  h1Ema50: number | null;
  h4Bar: DukascopyBidAskBar | null;
  h4Index: number;
  h4TrendDir: -1 | 0 | 1;
  h4Ema20: number | null;
  h4Ema50: number | null;
  alignedCausal: boolean;
}

function getArchiveCacheLimits() {
  const profile = getRuntimeComputeProfile();
  return {
    maxCachedTimeframes: profile.recommendedDukascopyCacheTimeframes,
    maxCacheBytes: profile.recommendedDukascopyCacheBytes,
  };
}

const BYTES_PER_DECODED_BAR_EST = 420;
const decodedCache = new Map<string, { result: DukascopyLoadResult; estBytes: number }>();
const integrityReportCache = new Map<string, { sig: string; report: DukascopyIntegrityReport }>();
const sha256Cache = new Map<string, string>();

function getFileSignature(fp: string): string {
  const st = fs.statSync(fp);
  return `${st.size}:${Math.floor(st.mtimeMs)}`;
}

export interface DukascopyCacheTelemetry {
  cachedTimeframes: string[];
  estimatedCacheBytes: number;
  maxCacheBytes: number;
  maxCachedTimeframes: number;
  rssBytes: number;
  heapUsedBytes: number;
}

export function getDukascopyCacheTelemetry(): DukascopyCacheTelemetry {
  const mem = process.memoryUsage();
  const { maxCacheBytes, maxCachedTimeframes } = getArchiveCacheLimits();
  let estimatedCacheBytes = 0;
  for (const v of decodedCache.values()) estimatedCacheBytes += v.estBytes;
  return {
    cachedTimeframes: Array.from(decodedCache.keys()),
    estimatedCacheBytes,
    maxCacheBytes,
    maxCachedTimeframes,
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
  };
}

export function clearDukascopyArchiveCache(): void {
  decodedCache.clear();
}

export function getDukascopyFilePath(tf: DukascopyTimeframe): string {
  return DUKASCOPY_FILES[tf];
}

export function isDukascopyArchiveAvailable(tf: DukascopyTimeframe = 'M15'): boolean {
  try {
    return fs.existsSync(DUKASCOPY_FILES[tf]);
  } catch {
    return false;
  }
}

export function getDukascopyFileSha256(tf: DukascopyTimeframe): string {
  const fp = DUKASCOPY_FILES[tf];
  if (sha256Cache.has(fp)) return sha256Cache.get(fp)!;
  const buf = fs.readFileSync(fp);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  sha256Cache.set(fp, hash);
  return hash;
}

function parseFinite(raw: string | undefined): number | null {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * (sorted.length - 1))));
  return Number(sorted[idx].toFixed(4));
}

function cacheSet(key: string, val: DukascopyLoadResult): void {
  const { maxCacheBytes, maxCachedTimeframes } = getArchiveCacheLimits();
  if (maxCachedTimeframes <= 0 || maxCacheBytes <= 0) {
    decodedCache.clear();
    return;
  }
  if (decodedCache.has(key)) decodedCache.delete(key);
  const estBytes = val.bars.length * BYTES_PER_DECODED_BAR_EST;
  if (estBytes > maxCacheBytes) {
    // Archive exceeds current container cache budget: keep transient only
    decodedCache.clear();
    return;
  }
  while (decodedCache.size >= maxCachedTimeframes) {
    const oldestKey = decodedCache.keys().next().value;
    if (!oldestKey) break;
    decodedCache.delete(oldestKey);
  }
  let totalBytes = estBytes;
  for (const v of decodedCache.values()) totalBytes += v.estBytes;
  while (totalBytes > maxCacheBytes && decodedCache.size > 0) {
    const oldestKey = decodedCache.keys().next().value;
    if (!oldestKey) break;
    const evicted = decodedCache.get(oldestKey);
    decodedCache.delete(oldestKey);
    totalBytes -= evicted?.estBytes ?? 0;
  }
  decodedCache.set(key, { result: val, estBytes });
}

/**
 * Iterates UTF-8 lines directly over a decompressed Buffer without creating an
 * intermediate full-file JS string or 140k-element string array.
 */
function forEachBufferLine(buf: Buffer, cb: (line: string, lineIndex: number) => void): void {
  let start = 0;
  let lineIndex = 0;
  const len = buf.length;
  while (start < len) {
    const nl = buf.indexOf(0x0a, start);
    const end = nl === -1 ? len : nl;
    const trimEnd = end > start && buf[end - 1] === 0x0d ? end - 1 : end;
    if (trimEnd > start) {
      cb(buf.subarray(start, trimEnd).toString('utf8'), lineIndex);
      lineIndex++;
    }
    if (nl === -1) break;
    start = nl + 1;
  }
}

export interface CompactHigherTfSeries {
  timeframe: DukascopyTimeframe;
  closeTs: Float64Array;
  bidClose: Float64Array;
  sha256: string;
}

/**
 * Ultra-low-memory loader (<3MB for H1+H4 combined) used exclusively for causal
 * multi-timeframe trend alignment on M15 without retaining full H1/H4 candle objects.
 */
export function loadCompactHigherTfCloses(tf: DukascopyTimeframe): CompactHigherTfSeries {
  const fp = DUKASCOPY_FILES[tf];
  if (!fs.existsSync(fp)) {
    throw new Error(`DUKASCOPY_ARCHIVE_MISSING: File not found for ${tf}: ${path.relative(process.cwd(), fp)}`);
  }
  let gzBuf: Buffer | null = fs.readFileSync(fp);
  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  sha256Cache.set(fp, sha256);
  const csvBuf = zlib.gunzipSync(gzBuf);
  gzBuf = null;
  const isH4Policy = tf === 'H4';
  const isD1Policy = tf === 'D1';
  const durationMs = TF_DURATION_MS[tf];
  const tsList: number[] = [];
  const closeList: number[] = [];
  let tsIdx = -1;
  let closeIdx = -1;
  let validIdx = -1;
  let policyIdx = -1;

  forEachBufferLine(csvBuf, (line, idx) => {
    if (idx === 0) {
      const header = line.split(',').map((h) => h.trim());
      tsIdx = header.indexOf(isH4Policy || isD1Policy ? 'ts_ms' : 'ts_utc_ms');
      closeIdx = header.indexOf('bid_close');
      validIdx = header.indexOf('is_rollover_aware_valid');
      policyIdx = header.indexOf('session_class');
      return;
    }
    const parts = line.split(',');
    const ts = parseFinite(tsIdx >= 0 ? parts[tsIdx] : undefined);
    const bc = parseFinite(closeIdx >= 0 ? parts[closeIdx] : undefined);
    if (ts === null || bc === null || bc <= 0) return;
    if (isH4Policy && validIdx >= 0 && parts[validIdx] !== '1') return;
    if (isD1Policy && policyIdx >= 0 && parts[policyIdx] === 'HOLIDAY_OR_PARTIAL') return;
    tsList.push(ts + durationMs);
    closeList.push(bc);
  });

  return {
    timeframe: tf,
    closeTs: Float64Array.from(tsList),
    bidClose: Float64Array.from(closeList),
    sha256,
  };
}

/**
 * Loads and strictly validates a timeframe from the 6-year Dukascopy Spot Bid+Ask archive.
 * Preserves Bid and Ask separately; excludes partial/holiday H4 bars, negative spreads,
 * invalid OHLC, and duplicates. Never substitutes futures data.
 */
export function loadDukascopyBidAskArchive(
  tf: DukascopyTimeframe,
  opts?: { useCache?: boolean; dateFromMs?: number; dateToMs?: number }
): DukascopyLoadResult {
  const fp = DUKASCOPY_FILES[tf];
  if (!fs.existsSync(fp)) {
    throw new Error(`DUKASCOPY_ARCHIVE_MISSING: File not found for ${tf}: ${path.relative(process.cwd(), fp)}`);
  }

  const isFiltered = typeof opts?.dateFromMs === 'number' || typeof opts?.dateToMs === 'number';
  const cacheKey = `${tf}:${opts?.dateFromMs ?? 'ALL'}:${opts?.dateToMs ?? 'ALL'}`;
  if (opts?.useCache !== false && !isFiltered && decodedCache.has(cacheKey)) {
    return decodedCache.get(cacheKey)!.result;
  }

  let gzBuf: Buffer | null = fs.readFileSync(fp);
  const gzSizeBytes = gzBuf.length;
  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  sha256Cache.set(fp, sha256);

  const csvBuf = zlib.gunzipSync(gzBuf);
  gzBuf = null;
  if (csvBuf.length === 0) {
    throw new Error(`DUKASCOPY_ARCHIVE_EMPTY: ${tf} archive contains no rows.`);
  }

  const isH4Policy = tf === 'H4';
  const isD1Policy = tf === 'D1';
  const durationMs = TF_DURATION_MS[tf];

  const colIdx = new Map<string, number>();
  const getCol = (parts: string[], name: string): string | undefined => {
    const idx = colIdx.get(name);
    return idx !== undefined ? parts[idx] : undefined;
  };

  let rawRows = 0;
  let excludedInvalidSyntax = 0;
  let excludedInvalidOhlc = 0;
  let excludedNegativeSpread = 0;
  let excludedDuplicateTs = 0;
  let outOfOrderSortedCount = 0;
  let excludedPolicyPartialCount = 0;
  let abnormalSpreadCount = 0;

  const seenTs = new Set<number>();
  const bars: DukascopyBidAskBar[] = [];
  let prevTs = -1;
  let headerParsed = false;

  forEachBufferLine(csvBuf, (line, lineIndex) => {
    if (lineIndex === 0) {
      const header = line.split(',').map((h) => h.trim());
      header.forEach((h, i) => colIdx.set(h, i));
      headerParsed = true;
      return;
    }
    rawRows++;
    const parts = line.split(',');

    const ts = parseFinite(getCol(parts, isH4Policy || isD1Policy ? 'ts_ms' : 'ts_utc_ms'));
    const bidOpen = parseFinite(getCol(parts, 'bid_open'));
    const bidHigh = parseFinite(getCol(parts, 'bid_high'));
    const bidLow = parseFinite(getCol(parts, 'bid_low'));
    const bidClose = parseFinite(getCol(parts, 'bid_close'));
    const askOpen = parseFinite(getCol(parts, 'ask_open'));
    const askHigh = parseFinite(getCol(parts, 'ask_high'));
    const askLow = parseFinite(getCol(parts, 'ask_low'));
    const askClose = parseFinite(getCol(parts, 'ask_close'));

    if (
      ts === null ||
      bidOpen === null ||
      bidHigh === null ||
      bidLow === null ||
      bidClose === null ||
      askOpen === null ||
      askHigh === null ||
      askLow === null ||
      askClose === null
    ) {
      excludedInvalidSyntax++;
      return;
    }

    if (opts?.dateFromMs !== undefined && ts < opts.dateFromMs) return;
    if (opts?.dateToMs !== undefined && ts > opts.dateToMs) return;

    // Policy exclusion for H4/D1 classified archives
    let policyClass: string | null = null;
    if (isH4Policy) {
      policyClass = getCol(parts, 'policy_class') ?? null;
      const rolloverAwareValid = getCol(parts, 'is_rollover_aware_valid');
      if (rolloverAwareValid !== '1') {
        excludedPolicyPartialCount++;
        return;
      }
    } else if (isD1Policy) {
      policyClass = getCol(parts, 'session_class') ?? null;
      if (policyClass === 'HOLIDAY_OR_PARTIAL') {
        excludedPolicyPartialCount++;
        return;
      }
    }

    if (
      bidHigh < bidLow ||
      askHigh < askLow ||
      bidHigh < Math.max(bidOpen, bidClose) - 1e-6 ||
      bidLow > Math.min(bidOpen, bidClose) + 1e-6 ||
      askHigh < Math.max(askOpen, askClose) - 1e-6 ||
      askLow > Math.min(askOpen, askClose) + 1e-6 ||
      bidOpen <= 0 ||
      askOpen <= 0
    ) {
      excludedInvalidOhlc++;
      return;
    }

    const negSpreadTicks = Number(getCol(parts, 'neg_spread_ticks') ?? '0') || 0;
    const spreadOpen = parseFinite(getCol(parts, 'spread_open')) ?? askOpen - bidOpen;
    const spreadClose = parseFinite(getCol(parts, 'spread_close')) ?? askClose - bidClose;
    const spreadMean = parseFinite(getCol(parts, 'spread_mean')) ?? (spreadOpen + spreadClose) / 2;
    const spreadMin = parseFinite(getCol(parts, 'spread_min')) ?? Math.min(spreadOpen, spreadClose);
    const spreadMax = parseFinite(getCol(parts, 'spread_max')) ?? Math.max(spreadOpen, spreadClose);

    if (askOpen < bidOpen - 1e-6 || askClose < bidClose - 1e-6 || spreadMean < -1e-6 || negSpreadTicks > 0) {
      excludedNegativeSpread++;
      return;
    }

    if (seenTs.has(ts)) {
      excludedDuplicateTs++;
      return;
    }
    seenTs.add(ts);

    if (prevTs > 0 && ts < prevTs) {
      outOfOrderSortedCount++;
    }
    prevTs = ts;

    if (spreadMean > 3.0) {
      abnormalSpreadCount++;
    }

    const tickCount = Number(getCol(parts, 'tick_count') ?? '0') || 0;
    const m1Present = parseFinite(getCol(parts, isH4Policy || isD1Policy ? 'minutes_present' : 'm1_bars_present'));
    const m1Expected = parseFinite(getCol(parts, 'm1_bars_expected'));
    const isFullBucket = getCol(parts, 'is_full_bucket') === '1' || policyClass === 'COMPLETE_240M' || policyClass === 'FULL_SESSION_TRADING_DAY';

    bars.push({
      ts,
      closeTs: ts + durationMs,
      tsIsoUtc: new Date(ts).toISOString(),
      open: bidOpen,
      high: bidHigh,
      low: bidLow,
      close: bidClose,
      volume: tickCount,
      spread: Number(Math.max(0, spreadMean).toFixed(4)),
      data_source: DUKASCOPY_SOURCE_ID,
      is_demo: 0,
      bidOpen,
      bidHigh,
      bidLow,
      bidClose,
      askOpen,
      askHigh,
      askLow,
      askClose,
      spreadOpen: Math.max(0, spreadOpen),
      spreadClose: Math.max(0, spreadClose),
      spreadMin: Math.max(0, spreadMin),
      spreadMax: Math.max(0, spreadMax),
      spreadMean: Math.max(0, spreadMean),
      tickCount,
      m1BarsPresent: m1Present,
      m1BarsExpected: m1Expected,
      isFullBucket,
      negSpreadTicks,
      policyClass,
    });
  });

  if (!headerParsed || rawRows === 0) {
    throw new Error(`DUKASCOPY_ARCHIVE_EMPTY: ${tf} archive contains no rows.`);
  }
  seenTs.clear();

  if (outOfOrderSortedCount > 0) {
    bars.sort((a, b) => a.ts - b.ts);
  }

  let unexplainedGapsCount = 0;
  let weekendOrClosedGapsCount = 0;
  const spreadVals: number[] = [];
  let spreadSum = 0;

  for (let i = 0; i < bars.length; i++) {
    spreadVals.push(bars[i].spreadMean);
    spreadSum += bars[i].spreadMean;
    if (i > 0) {
      const gap = bars[i].ts - bars[i - 1].ts;
      if (gap > durationMs * 1.5) {
        const midGapTs = Math.floor((bars[i].ts + bars[i - 1].ts) / 2);
        if (isGoldMarketClosedUtc(midGapTs).closed || gap >= 2 * 24 * 3600_000) {
          weekendOrClosedGapsCount++;
        } else {
          unexplainedGapsCount++;
        }
      }
    }
  }
  spreadVals.sort((a, b) => a - b);

  const report: DukascopyIntegrityReport = {
    timeframe: tf,
    filePath: fp,
    relativePath: path.relative(process.cwd(), fp),
    sha256,
    sizeBytes: gzSizeBytes,
    dataSource: DUKASCOPY_SOURCE_ID,
    dataCategory: 'HISTORICAL_DUKASCOPY_BID_ASK',
    rawRows,
    validBarsCount: bars.length,
    excludedInvalidSyntax,
    excludedInvalidOhlc,
    excludedNegativeSpread,
    excludedDuplicateTs,
    outOfOrderSortedCount,
    excludedPolicyPartialCount,
    unexplainedGapsCount,
    weekendOrClosedGapsCount,
    abnormalSpreadCount,
    firstTs: bars[0]?.ts ?? null,
    lastTs: bars[bars.length - 1]?.ts ?? null,
    firstIso: bars[0]?.tsIsoUtc ?? null,
    lastIso: bars[bars.length - 1]?.tsIsoUtc ?? null,
    spreadSummary: {
      minUsd: spreadVals.length ? Number(spreadVals[0].toFixed(4)) : null,
      medianUsd: percentile(spreadVals, 50),
      p95Usd: percentile(spreadVals, 95),
      maxUsd: spreadVals.length ? Number(spreadVals[spreadVals.length - 1].toFixed(4)) : null,
      meanUsd: spreadVals.length ? Number((spreadSum / spreadVals.length).toFixed(4)) : null,
    },
    futuresMixed: false,
    demoMixed: false,
  };

  if (!isFiltered) {
    try {
      integrityReportCache.set(tf, { sig: getFileSignature(fp), report });
    } catch {
      // non-fatal
    }
  }

  const result: DukascopyLoadResult = { report, bars };
  if (opts?.useCache !== false && !isFiltered) {
    cacheSet(cacheKey, result);
  }
  return result;
}

export const DUKASCOPY_IS_END_MS = Date.parse('2023-12-31T23:59:59.999Z');
export const DUKASCOPY_EMBARGO_START_MS = Date.parse('2024-01-01T00:00:00.000Z');
export const DUKASCOPY_OOS_START_MS = Date.parse('2024-01-08T00:00:00.000Z');

/**
 * Strictly non-overlapping chronological split with 7-day embargo:
 * IS:      2020-01-01 .. 2023-12-31 UTC
 * Embargo: 2024-01-01 .. 2024-01-07 UTC (excluded)
 * OOS:     2024-01-08 .. 2025-12-09 UTC
 */
export function getDukascopyStrictIsOosSplit(
  tf: DukascopyTimeframe,
  preloaded?: DukascopyLoadResult
): DukascopyIsOosSplit {
  const loaded = preloaded ?? loadDukascopyBidAskArchive(tf);
  const inSampleBars: DukascopyBidAskBar[] = [];
  const embargoBars: DukascopyBidAskBar[] = [];
  const outOfSampleBars: DukascopyBidAskBar[] = [];

  for (const b of loaded.bars) {
    if (b.ts <= DUKASCOPY_IS_END_MS) inSampleBars.push(b);
    else if (b.ts < DUKASCOPY_OOS_START_MS) embargoBars.push(b);
    else outOfSampleBars.push(b);
  }

  const maxIs = inSampleBars[inSampleBars.length - 1]?.ts ?? 0;
  const minOos = outOfSampleBars[0]?.ts ?? 0;
  const overlapBars = maxIs > 0 && minOos > 0 && minOos <= maxIs ? 1 : 0;
  const embargoGapHours =
    maxIs > 0 && minOos > maxIs ? Number(((minOos - maxIs) / 3600_000).toFixed(2)) : 0;

  return {
    timeframe: tf,
    sha256: loaded.report.sha256,
    dataSource: DUKASCOPY_SOURCE_ID,
    inSampleWindowUtc: '2020-01-01..2023-12-31',
    embargoWindowUtc: '2024-01-01..2024-01-07 (7 days)',
    outOfSampleWindowUtc: '2024-01-08..2025-12-09',
    inSampleBars,
    embargoBars,
    outOfSampleBars,
    overlapBars,
    strictlyNonOverlapping: overlapBars === 0 && inSampleBars.length > 0 && outOfSampleBars.length > 0,
    embargoGapHours,
  };
}

/**
 * Lightweight metadata-only report builder that avoids allocating full 20-field
 * DukascopyBidAskBar JS objects when only integrity stats are needed.
 */
function buildDukascopyIntegrityReportOnly(tf: DukascopyTimeframe): DukascopyIntegrityReport {
  const fp = DUKASCOPY_FILES[tf];
  if (!fs.existsSync(fp)) {
    throw new Error(`DUKASCOPY_ARCHIVE_MISSING: File not found for ${tf}: ${path.relative(process.cwd(), fp)}`);
  }
  const sig = getFileSignature(fp);
  const cached = integrityReportCache.get(tf);
  if (cached && cached.sig === sig) {
    return cached.report;
  }

  let gzBuf: Buffer | null = fs.readFileSync(fp);
  const gzSizeBytes = gzBuf.length;
  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  sha256Cache.set(fp, sha256);
  const csvBuf = zlib.gunzipSync(gzBuf);
  gzBuf = null;
  if (csvBuf.length === 0) {
    throw new Error(`DUKASCOPY_ARCHIVE_EMPTY: ${tf} archive contains no rows.`);
  }

  const isH4Policy = tf === 'H4';
  const isD1Policy = tf === 'D1';
  const durationMs = TF_DURATION_MS[tf];
  const colIdx = new Map<string, number>();
  const getCol = (parts: string[], name: string): string | undefined => {
    const idx = colIdx.get(name);
    return idx !== undefined ? parts[idx] : undefined;
  };

  let rawRows = 0;
  let excludedInvalidSyntax = 0;
  let excludedInvalidOhlc = 0;
  let excludedNegativeSpread = 0;
  let excludedDuplicateTs = 0;
  let outOfOrderSortedCount = 0;
  let excludedPolicyPartialCount = 0;
  let abnormalSpreadCount = 0;
  let prevTs = -1;
  let headerParsed = false;

  const seenTs = new Set<number>();
  const tsList: number[] = [];
  const spreadVals: number[] = [];
  let spreadSum = 0;

  forEachBufferLine(csvBuf, (line, lineIndex) => {
    if (lineIndex === 0) {
      const header = line.split(',').map((h) => h.trim());
      header.forEach((h, i) => colIdx.set(h, i));
      headerParsed = true;
      return;
    }
    rawRows++;
    const parts = line.split(',');
    const ts = parseFinite(getCol(parts, isH4Policy || isD1Policy ? 'ts_ms' : 'ts_utc_ms'));
    const bidOpen = parseFinite(getCol(parts, 'bid_open'));
    const bidHigh = parseFinite(getCol(parts, 'bid_high'));
    const bidLow = parseFinite(getCol(parts, 'bid_low'));
    const bidClose = parseFinite(getCol(parts, 'bid_close'));
    const askOpen = parseFinite(getCol(parts, 'ask_open'));
    const askHigh = parseFinite(getCol(parts, 'ask_high'));
    const askLow = parseFinite(getCol(parts, 'ask_low'));
    const askClose = parseFinite(getCol(parts, 'ask_close'));

    if (
      ts === null ||
      bidOpen === null ||
      bidHigh === null ||
      bidLow === null ||
      bidClose === null ||
      askOpen === null ||
      askHigh === null ||
      askLow === null ||
      askClose === null
    ) {
      excludedInvalidSyntax++;
      return;
    }

    if (isH4Policy) {
      if (getCol(parts, 'is_rollover_aware_valid') !== '1') {
        excludedPolicyPartialCount++;
        return;
      }
    } else if (isD1Policy) {
      if ((getCol(parts, 'session_class') ?? null) === 'HOLIDAY_OR_PARTIAL') {
        excludedPolicyPartialCount++;
        return;
      }
    }

    if (
      bidHigh < bidLow ||
      askHigh < askLow ||
      bidHigh < Math.max(bidOpen, bidClose) - 1e-6 ||
      bidLow > Math.min(bidOpen, bidClose) + 1e-6 ||
      askHigh < Math.max(askOpen, askClose) - 1e-6 ||
      askLow > Math.min(askOpen, askClose) + 1e-6 ||
      bidOpen <= 0 ||
      askOpen <= 0
    ) {
      excludedInvalidOhlc++;
      return;
    }

    const negSpreadTicks = Number(getCol(parts, 'neg_spread_ticks') ?? '0') || 0;
    const spreadOpen = parseFinite(getCol(parts, 'spread_open')) ?? askOpen - bidOpen;
    const spreadClose = parseFinite(getCol(parts, 'spread_close')) ?? askClose - bidClose;
    const spreadMean = parseFinite(getCol(parts, 'spread_mean')) ?? (spreadOpen + spreadClose) / 2;

    if (askOpen < bidOpen - 1e-6 || askClose < bidClose - 1e-6 || spreadMean < -1e-6 || negSpreadTicks > 0) {
      excludedNegativeSpread++;
      return;
    }

    if (seenTs.has(ts)) {
      excludedDuplicateTs++;
      return;
    }
    seenTs.add(ts);

    if (prevTs > 0 && ts < prevTs) {
      outOfOrderSortedCount++;
    }
    prevTs = ts;

    if (spreadMean > 3.0) {
      abnormalSpreadCount++;
    }

    const clampedSpread = Math.max(0, spreadMean);
    tsList.push(ts);
    spreadVals.push(clampedSpread);
    spreadSum += clampedSpread;
  });

  if (!headerParsed || rawRows === 0) {
    throw new Error(`DUKASCOPY_ARCHIVE_EMPTY: ${tf} archive contains no rows.`);
  }
  seenTs.clear();

  if (outOfOrderSortedCount > 0) {
    tsList.sort((a, b) => a - b);
  }

  let unexplainedGapsCount = 0;
  let weekendOrClosedGapsCount = 0;
  for (let i = 1; i < tsList.length; i++) {
    const gap = tsList[i] - tsList[i - 1];
    if (gap > durationMs * 1.5) {
      const midGapTs = Math.floor((tsList[i] + tsList[i - 1]) / 2);
      if (isGoldMarketClosedUtc(midGapTs).closed || gap >= 2 * 24 * 3600_000) {
        weekendOrClosedGapsCount++;
      } else {
        unexplainedGapsCount++;
      }
    }
  }
  spreadVals.sort((a, b) => a - b);

  const firstTs = tsList[0] ?? null;
  const lastTs = tsList[tsList.length - 1] ?? null;
  const report: DukascopyIntegrityReport = {
    timeframe: tf,
    filePath: fp,
    relativePath: path.relative(process.cwd(), fp),
    sha256,
    sizeBytes: gzSizeBytes,
    dataSource: DUKASCOPY_SOURCE_ID,
    dataCategory: 'HISTORICAL_DUKASCOPY_BID_ASK',
    rawRows,
    validBarsCount: tsList.length,
    excludedInvalidSyntax,
    excludedInvalidOhlc,
    excludedNegativeSpread,
    excludedDuplicateTs,
    outOfOrderSortedCount,
    excludedPolicyPartialCount,
    unexplainedGapsCount,
    weekendOrClosedGapsCount,
    abnormalSpreadCount,
    firstTs,
    lastTs,
    firstIso: firstTs !== null ? new Date(firstTs).toISOString() : null,
    lastIso: lastTs !== null ? new Date(lastTs).toISOString() : null,
    spreadSummary: {
      minUsd: spreadVals.length ? Number(spreadVals[0].toFixed(4)) : null,
      medianUsd: percentile(spreadVals, 50),
      p95Usd: percentile(spreadVals, 95),
      maxUsd: spreadVals.length ? Number(spreadVals[spreadVals.length - 1].toFixed(4)) : null,
      meanUsd: spreadVals.length ? Number((spreadSum / spreadVals.length).toFixed(4)) : null,
    },
    futuresMixed: false,
    demoMixed: false,
  };

  integrityReportCache.set(tf, { sig, report });
  return report;
}

export function getDukascopyArchiveInventorySummary(
  timeframes: DukascopyTimeframe[] = ['M15', 'M30', 'H1', 'H4', 'D1']
): DukascopyIntegrityReport[] {
  return timeframes.map((tf) => buildDukascopyIntegrityReportOnly(tf));
}

/**
 * Compact causal MTF trend array (Int8Array: -1, 0, +1 per M15 bar) using
 * Float64Array H1/H4 close series — reduces MTF alignment RAM from ~45MB to <1.5MB.
 */
export function computeCausalMtfTrendDirsCompact(
  m15Bars: DukascopyBidAskBar[],
  h1Series: CompactHigherTfSeries,
  h4Series: CompactHigherTfSeries
): { h1Dirs: Int8Array; h4Dirs: Int8Array; mtfCausalVerified: boolean } {
  const emaArray = (vals: Float64Array, period: number): Float64Array => {
    const out = new Float64Array(vals.length);
    out.fill(NaN);
    if (vals.length < period) return out;
    const alpha = 2 / (period + 1);
    let sum = 0;
    for (let i = 0; i < period; i++) sum += vals[i];
    let prev = sum / period;
    out[period - 1] = prev;
    for (let i = period; i < vals.length; i++) {
      prev = vals[i] * alpha + prev * (1 - alpha);
      out[i] = prev;
    }
    return out;
  };

  const h1e20 = emaArray(h1Series.bidClose, 20);
  const h1e50 = emaArray(h1Series.bidClose, 50);
  const h4e20 = emaArray(h4Series.bidClose, 20);
  const h4e50 = emaArray(h4Series.bidClose, 50);

  const h1Dirs = new Int8Array(m15Bars.length);
  const h4Dirs = new Int8Array(m15Bars.length);
  let h1Ptr = -1;
  let h4Ptr = -1;
  let verified = true;

  for (let i = 0; i < m15Bars.length; i++) {
    const cutoff = m15Bars[i].closeTs;
    while (h1Ptr + 1 < h1Series.closeTs.length && h1Series.closeTs[h1Ptr + 1] <= cutoff) h1Ptr++;
    while (h4Ptr + 1 < h4Series.closeTs.length && h4Series.closeTs[h4Ptr + 1] <= cutoff) h4Ptr++;
    if (h1Ptr >= 0) {
      if (h1Series.closeTs[h1Ptr] > cutoff) verified = false;
      const a = h1e20[h1Ptr];
      const b = h1e50[h1Ptr];
      if (!Number.isNaN(a) && !Number.isNaN(b)) h1Dirs[i] = a > b ? 1 : a < b ? -1 : 0;
    }
    if (h4Ptr >= 0) {
      if (h4Series.closeTs[h4Ptr] > cutoff) verified = false;
      const a = h4e20[h4Ptr];
      const b = h4e50[h4Ptr];
      if (!Number.isNaN(a) && !Number.isNaN(b)) h4Dirs[i] = a > b ? 1 : a < b ? -1 : 0;
    }
  }
  return { h1Dirs, h4Dirs, mtfCausalVerified: verified };
}

function computeCausalEma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const alpha = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * alpha + prev * (1 - alpha);
    out[i] = prev;
  }
  return out;
}

/**
 * Strictly causal M15/H1/H4 multi-timeframe synchronizer.
 * For every M15 bar ending at `m15Bar.closeTs`, ONLY attaches the most recently COMPLETED
 * H1 and H4 bar whose `closeTs <= m15Bar.closeTs`. Mathematically guarantees zero lookahead.
 */
export function alignCausalMultiTimeframeBars(
  m15Bars: DukascopyBidAskBar[],
  h1Bars: DukascopyBidAskBar[],
  h4Bars: DukascopyBidAskBar[]
): CausalMtfContext[] {
  const h1Closes = h1Bars.map((b) => b.bidClose);
  const h4Closes = h4Bars.map((b) => b.bidClose);
  const h1Ema20 = computeCausalEma(h1Closes, 20);
  const h1Ema50 = computeCausalEma(h1Closes, 50);
  const h4Ema20 = computeCausalEma(h4Closes, 20);
  const h4Ema50 = computeCausalEma(h4Closes, 50);

  let h1Ptr = -1;
  let h4Ptr = -1;

  const out: CausalMtfContext[] = new Array(m15Bars.length);
  for (let i = 0; i < m15Bars.length; i++) {
    const m = m15Bars[i];
    const cutoff = m.closeTs;
    while (h1Ptr + 1 < h1Bars.length && h1Bars[h1Ptr + 1].closeTs <= cutoff) {
      h1Ptr++;
    }
    while (h4Ptr + 1 < h4Bars.length && h4Bars[h4Ptr + 1].closeTs <= cutoff) {
      h4Ptr++;
    }

    const h1 = h1Ptr >= 0 ? h1Bars[h1Ptr] : null;
    const h4 = h4Ptr >= 0 ? h4Bars[h4Ptr] : null;
    const h1e20 = h1Ptr >= 0 ? h1Ema20[h1Ptr] : null;
    const h1e50 = h1Ptr >= 0 ? h1Ema50[h1Ptr] : null;
    const h4e20 = h4Ptr >= 0 ? h4Ema20[h4Ptr] : null;
    const h4e50 = h4Ptr >= 0 ? h4Ema50[h4Ptr] : null;

    const h1TrendDir: -1 | 0 | 1 =
      h1e20 !== null && h1e50 !== null ? (h1e20 > h1e50 ? 1 : h1e20 < h1e50 ? -1 : 0) : 0;
    const h4TrendDir: -1 | 0 | 1 =
      h4e20 !== null && h4e50 !== null ? (h4e20 > h4e50 ? 1 : h4e20 < h4e50 ? -1 : 0) : 0;

    const alignedCausal =
      (h1 === null || h1.closeTs <= m.closeTs) && (h4 === null || h4.closeTs <= m.closeTs);

    out[i] = {
      m15Bar: m,
      h1Bar: h1,
      h1Index: h1Ptr,
      h1TrendDir,
      h1Ema20: h1e20,
      h1Ema50: h1e50,
      h4Bar: h4,
      h4Index: h4Ptr,
      h4TrendDir,
      h4Ema20: h4e20,
      h4Ema50: h4e50,
      alignedCausal,
    };
  }
  return out;
}
