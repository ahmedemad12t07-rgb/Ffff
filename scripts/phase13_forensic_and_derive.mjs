import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const ROOT = path.resolve('data/research_historical/dukascopy_xauusd_m1');
const M1_DIR = path.join(ROOT, 'monthly_m1');
const META_DIR = path.join(ROOT, 'monthly_meta');
const DERIVED_DIR = path.join(ROOT, 'derived');
fs.mkdirSync(DERIVED_DIR, { recursive: true });

const START_MS = Date.parse('2020-01-01T00:00:00.000Z');
const END_MS = Date.parse('2025-12-09T23:59:59.999Z');

function sha256File(fp) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(fp, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function fmt(n, d = 3) {
  return Number.isFinite(n) ? n.toFixed(d) : '';
}

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number(sorted[idx].toFixed(4));
}

function isWeekendGap(prevMs, nextMs) {
  const d1 = new Date(prevMs);
  const d2 = new Date(nextMs);
  const dow1 = d1.getUTCDay();
  const dow2 = d2.getUTCDay();
  const hrs = (nextMs - prevMs) / 3600000;
  return dow1 === 5 && (dow2 === 0 || dow2 === 1) && hrs >= 40 && hrs <= 80;
}

function isDailyRollover(prevMs, nextMs) {
  const hrs = (nextMs - prevMs) / 3600000;
  const h1 = new Date(prevMs).getUTCHours();
  return hrs >= 0.75 && hrs <= 1.5 && h1 >= 20 && h1 <= 23;
}

function isKnownHolidayWindow(prevMs, nextMs) {
  const pIso = new Date(prevMs).toISOString();
  const nIso = new Date(nextMs).toISOString();
  const pMd = pIso.slice(5, 10);
  const nMd = nIso.slice(5, 10);
  if ((pMd >= '12-24' && pMd <= '12-26') || (nMd >= '12-25' && nMd <= '12-27')) return true;
  if (pMd === '12-31' || nMd === '01-01' || nMd === '01-02') return true;
  const d1 = new Date(prevMs);
  const hrs = (nextMs - prevMs) / 3600000;
  if ((d1.getUTCMonth() === 2 || d1.getUTCMonth() === 3) && (d1.getUTCDay() === 4 || d1.getUTCDay() === 5) && hrs >= 20) return true;
  return false;
}

async function writeGzLines(outPath, producer) {
  return new Promise((resolve, reject) => {
    const gz = zlib.createGzip({ level: 6 });
    const out = fs.createWriteStream(outPath);
    out.on('error', reject);
    gz.on('error', reject);
    out.on('finish', resolve);
    gz.pipe(out);
    producer(gz);
    gz.end();
  });
}

// 1. Load & verify all 72 monthly metas
const yms = [];
for (let y = 2020; y <= 2025; y++) {
  for (let m = 1; m <= 12; m++) yms.push(`${y}-${String(m).padStart(2, '0')}`);
}
const metas = [];
let totalRawBytes = 0, totalExtractedBytes = 0, totalRawTicksAll72 = 0;
let totalDupTicks = 0, totalOooTicks = 0, totalNegSpreadTicks = 0, totalInvalidPriceTicks = 0, totalBadOhlcMonthly = 0;
const missingMonths = [];

for (const ym of yms) {
  const mp = path.join(META_DIR, `${ym}.json`);
  const gp = path.join(M1_DIR, `xauusd_m1_bid_ask_${ym}.csv.gz`);
  if (!fs.existsSync(mp) || !fs.existsSync(gp)) {
    missingMonths.push(ym);
    continue;
  }
  const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const actualSha = sha256File(gp);
  if (actualSha !== meta.extractedSha256) {
    throw new Error(`SHA-256 mismatch for ${gp}`);
  }
  metas.push(meta);
  totalRawBytes += meta.rawBytes;
  totalExtractedBytes += meta.extractedBytes;
  totalRawTicksAll72 += meta.rawTicks;
  totalDupTicks += meta.duplicateTicks;
  totalOooTicks += meta.outOfOrderTicks;
  totalNegSpreadTicks += meta.negSpreadTicks;
  totalInvalidPriceTicks += meta.invalidPriceTicks;
  totalBadOhlcMonthly += meta.badOhlcBars;
}
if (missingMonths.length) throw new Error(`Missing months: ${missingMonths.join(', ')}`);

// 2. Streaming pass: write combined M1 gz, flush completed derived buckets incrementally, run full forensic checks
const combinedM1Path = path.join(ROOT, 'xauusd_m1_bid_ask_2020-01-01_2025-12-09.csv.gz');
const m1Header = 'ts_utc_ms,ts_iso_utc,bid_open,bid_high,bid_low,bid_close,ask_open,ask_high,ask_low,ask_close,tick_count,bid_vol_sum,ask_vol_sum,spread_open,spread_close,spread_min,spread_max,spread_mean,neg_spread_ticks\n';
const tfHeader = 'ts_utc_ms,ts_iso_utc,bid_open,bid_high,bid_low,bid_close,ask_open,ask_high,ask_low,ask_close,tick_count,bid_vol_sum,ask_vol_sum,spread_open,spread_close,spread_min,spread_max,spread_mean,m1_bars_present,m1_bars_expected,is_full_bucket,neg_spread_ticks\n';

const tfs = [
  { name: 'm5', ms: 5 * 60000, expectedM1: 5 },
  { name: 'm15', ms: 15 * 60000, expectedM1: 15 },
  { name: 'm30', ms: 30 * 60000, expectedM1: 30 },
  { name: 'h1', ms: 60 * 60000, expectedM1: 60 },
  { name: 'h4', ms: 240 * 60000, expectedM1: 240 },
  { name: 'd1', ms: 1440 * 60000, expectedM1: 1440 },
].map(tf => {
  const outPath = path.join(DERIVED_DIR, `xauusd_${tf.name}_bid_ask_2020-01-01_2025-12-09.csv.gz`);
  const gz = zlib.createGzip({ level: 6 });
  const ws = fs.createWriteStream(outPath);
  const done = new Promise((res, rej) => { ws.on('finish', res); ws.on('error', rej); gz.on('error', rej); });
  gz.pipe(ws);
  gz.write(tfHeader);
  return {
    ...tf,
    outPath,
    gz,
    ws,
    done,
    cur: null,
    totalBuckets: 0,
    fullBuckets: 0,
    partialBuckets: 0,
    firstUtc: null,
    lastUtc: null,
  };
});

function flushTfBucket(tf) {
  const x = tf.cur;
  if (!x) return;
  const iso = new Date(x.ts).toISOString();
  if (!tf.firstUtc) tf.firstUtc = iso;
  tf.lastUtc = iso;
  const isFull = x.m1Count === tf.expectedM1;
  tf.totalBuckets++;
  if (isFull) tf.fullBuckets++; else tf.partialBuckets++;
  tf.gz.write(
    `${x.ts},${iso},${fmt(x.bo)},${fmt(x.bh)},${fmt(x.bl)},${fmt(x.bc)},${fmt(x.ao)},${fmt(x.ah)},${fmt(x.al)},${fmt(x.ac)},${x.ticks},${fmt(x.bv,6)},${fmt(x.av,6)},${fmt(x.spO)},${fmt(x.spC)},${fmt(x.spMin)},${fmt(x.spMax)},${fmt(x.spWeightedSum / x.ticks,4)},${x.m1Count},${tf.expectedM1},${isFull ? 1 : 0},${x.neg}\n`
  );
  tf.cur = null;
}

const m1Gz = zlib.createGzip({ level: 6 });
const m1Ws = fs.createWriteStream(combinedM1Path);
const m1Done = new Promise((res, rej) => { m1Ws.on('finish', res); m1Ws.on('error', rej); m1Gz.on('error', rej); });
m1Gz.pipe(m1Ws);
m1Gz.write(m1Header);

let m1Count = 0, firstBarUtc = null, lastBarUtc = null;
let prevTs = -1, prevIso = null, prevBc = 0;
let duplicateM1Ts = 0, outOfOrderM1 = 0, badOhlcM1 = 0, crossedCloseM1 = 0, zeroTickM1 = 0, nonFiniteM1 = 0;
let totalMissingMinutes = 0, weekendGaps = 0, dailyRolloverGaps = 0, holidayOrLongClosures = 0;
const unexpectedIntraweekGaps = [];
const extremeJumps = [];
const perYear = {};
const spreadSamplesAll = [];
let spGt060 = 0, spGt1 = 0, spGt2 = 0, spGt5 = 0, spGt10 = 0;
let maxSpreadBar = null;
const overlapDecBars = [];
let dec9First = null, dec9Last = null, dec10First = null;
const spreadHistIdx = { n: 0 };

for (const ym of yms) {
  const gp = path.join(M1_DIR, `xauusd_m1_bid_ask_${ym}.csv.gz`);
  const txt = zlib.gunzipSync(fs.readFileSync(gp)).toString('utf8');
  const lines = txt.split('\n');
  const chunkLines = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const c = line.split(',');
    const ts = Number(c[0]);
    const iso = c[1];
    const bo = Number(c[2]), bh = Number(c[3]), bl = Number(c[4]), bc = Number(c[5]);
    const ao = Number(c[6]), ah = Number(c[7]), al = Number(c[8]), ac = Number(c[9]);
    const ticks = Number(c[10]);
    const bv = Number(c[11]), av = Number(c[12]);
    const spO = Number(c[13]), spC = Number(c[14]), spMin = Number(c[15]), spMax = Number(c[16]), spMean = Number(c[17]);
    const neg = Number(c[18]);

    if (ts > END_MS) {
      if (!dec10First && iso === '2025-12-10T00:00:00.000Z') dec10First = { bo, bh, bl, bc };
      overlapDecBars.push({ ts, bo, bh, bl, bc });
      continue;
    }
    if (ts < START_MS) continue;
    if (ts === prevTs) { duplicateM1Ts++; continue; }
    if (ts < prevTs) { outOfOrderM1++; continue; }

    if (!Number.isFinite(bo) || !Number.isFinite(bh) || !Number.isFinite(bl) || !Number.isFinite(bc) ||
        !Number.isFinite(ao) || !Number.isFinite(ah) || !Number.isFinite(al) || !Number.isFinite(ac) ||
        bo <= 0 || ao <= 0) {
      nonFiniteM1++;
      continue;
    }
    if (bh < Math.max(bo, bc) || bl > Math.min(bo, bc) || ah < Math.max(ao, ac) || al > Math.min(ao, ac)) badOhlcM1++;
    if (ac < bc) crossedCloseM1++;
    if (ticks <= 0) zeroTickM1++;

    if (iso === '2025-12-09T00:00:00.000Z') dec9First = { bo, bh, bl, bc };
    if (iso === '2025-12-09T23:59:00.000Z') dec9Last = { bo, bh, bl, bc };

    // Gaps & jumps
    if (prevTs > 0) {
      const diffMin = Math.round((ts - prevTs) / 60000) - 1;
      if (diffMin > 0) {
        totalMissingMinutes += diffMin;
        if (diffMin >= 59) {
          const hrs = Number(((ts - prevTs) / 3600000).toFixed(2));
          if (isWeekendGap(prevTs, ts)) weekendGaps++;
          else if (isDailyRollover(prevTs, ts)) dailyRolloverGaps++;
          else if (isKnownHolidayWindow(prevTs, ts)) holidayOrLongClosures++;
          else {
            unexpectedIntraweekGaps.push({
              fromUtc: prevIso,
              toUtc: iso,
              gapMinutes: diffMin,
              gapHours: hrs,
              fromDow: new Date(prevTs).toUTCString().slice(0, 3),
              toDow: new Date(ts).toUTCString().slice(0, 3),
            });
          }
        }
      }
      const gapMin = (ts - prevTs) / 60000;
      const pctJump = Math.abs((bc - prevBc) / prevBc) * 100;
      if (pctJump >= 1.5 && gapMin <= 5 && extremeJumps.length < 100) {
        extremeJumps.push({ iso, prevIso, gapMin, prevClose: prevBc, close: bc, pctJump: Number(pctJump.toFixed(3)) });
      }
    }

    prevTs = ts;
    prevIso = iso;
    prevBc = bc;
    if (!firstBarUtc) firstBarUtc = iso;
    lastBarUtc = iso;
    m1Count++;

    const yr = iso.slice(0, 4);
    let py = perYear[yr];
    if (!py) {
      py = perYear[yr] = { m1Bars: 0, ticks: 0, spreads: [], spGt060: 0, minBid: Infinity, maxBid: -Infinity, firstUtc: iso, lastUtc: iso, negBars: 0 };
    }
    py.m1Bars++;
    py.ticks += ticks;
    py.lastUtc = iso;
    if (bl < py.minBid) py.minBid = bl;
    if (bh > py.maxBid) py.maxBid = bh;
    if (neg > 0) py.negBars++;
    if (spMean > 0.60) { py.spGt060++; spGt060++; }
    if (spMean > 1.0) spGt1++;
    if (spMean > 2.0) spGt2++;
    if (spMean > 5.0) spGt5++;
    if (spMean > 10.0) spGt10++;
    if (!maxSpreadBar || spMax > maxSpreadBar.spMax) {
      maxSpreadBar = { iso, spMax, spMean, bc, ac, ticks };
    }
    if (spreadHistIdx.n % 5 === 0) py.spreads.push(spMean);
    if (spreadHistIdx.n % 10 === 0) spreadSamplesAll.push(spMean);
    spreadHistIdx.n++;

    chunkLines.push(line);

    // Feed monotonic sorted M1 bar into all derived timeframes
    for (let t = 0; t < tfs.length; t++) {
      const tf = tfs[t];
      const bucketTs = Math.floor(ts / tf.ms) * tf.ms;
      if (tf.cur && tf.cur.ts !== bucketTs) {
        flushTfBucket(tf);
      }
      if (!tf.cur) {
        tf.cur = {
          ts: bucketTs,
          bo, bh, bl, bc,
          ao, ah, al, ac,
          ticks, bv, av,
          spO, spC, spMin, spMax, spWeightedSum: spMean * ticks,
          m1Count: 1, neg,
        };
      } else {
        const x = tf.cur;
        if (bh > x.bh) x.bh = bh;
        if (bl < x.bl) x.bl = bl;
        x.bc = bc;
        if (ah > x.ah) x.ah = ah;
        if (al < x.al) x.al = al;
        x.ac = ac;
        x.ticks += ticks;
        x.bv += bv;
        x.av += av;
        x.spC = spC;
        if (spMin < x.spMin) x.spMin = spMin;
        if (spMax > x.spMax) x.spMax = spMax;
        x.spWeightedSum += spMean * ticks;
        x.m1Count++;
        x.neg += neg;
      }
    }
  }
  if (chunkLines.length) {
    const ok = m1Gz.write(chunkLines.join('\n') + '\n');
    if (!ok) await new Promise(r => m1Gz.once('drain', r));
  }
}

m1Gz.end();
await m1Done;
for (const tf of tfs) {
  flushTfBucket(tf);
  tf.gz.end();
  await tf.done;
}

const combinedM1Sha = sha256File(combinedM1Path);
const combinedM1Bytes = fs.statSync(combinedM1Path).size;

const derivedSummary = {};
for (const tf of tfs) {
  derivedSummary[tf.name.toUpperCase()] = {
    file: `derived/xauusd_${tf.name}_bid_ask_2020-01-01_2025-12-09.csv.gz`,
    bytes: fs.statSync(tf.outPath).size,
    sha256: sha256File(tf.outPath),
    totalBuckets: tf.totalBuckets,
    fullBuckets: tf.fullBuckets,
    partialBucketsFlaggedNotHidden: tf.partialBuckets,
    firstUtc: tf.firstUtc,
    lastUtc: tf.lastUtc,
  };
}

// 3. Cross-check Dec 10–31, 2025 against existing public/assets/aistudio/*.csv
function crossCheckExisting(tfMs, csvRelPath) {
  const buckets = new Map();
  for (const b of overlapDecBars) {
    const k = Math.floor(b.ts / tfMs) * tfMs;
    let x = buckets.get(k);
    if (!x) buckets.set(k, { o: b.bo, h: b.bh, l: b.bl, c: b.bc, mins: 1 });
    else {
      if (b.bh > x.h) x.h = b.bh;
      if (b.bl < x.l) x.l = b.bl;
      x.c = b.bc;
      x.mins++;
    }
  }
  const lines = fs.readFileSync(csvRelPath, 'utf8').trim().split(/\r?\n/);
  let compared = 0, exact = 0, flatSkipped = 0, maxDiff = 0;
  const diffSamples = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const ts = Number(c[0]);
    if (ts >= Date.parse('2026-01-01T00:00:00.000Z')) break;
    const x = buckets.get(ts);
    if (!x) { flatSkipped++; continue; }
    compared++;
    const co = Number(c[1]), ch = Number(c[2]), cl = Number(c[3]), cc = Number(c[4]);
    const d = Math.max(Math.abs(co - x.o), Math.abs(ch - x.h), Math.abs(cl - x.l), Math.abs(cc - x.c));
    if (d <= 0.0011) exact++;
    else if (diffSamples.length < 5) {
      diffSamples.push({
        iso: new Date(ts).toISOString(),
        csv: [co, ch, cl, cc],
        mirror: [Number(x.o.toFixed(3)), Number(x.h.toFixed(3)), Number(x.l.toFixed(3)), Number(x.c.toFixed(3))],
        mins: x.mins,
        maxDiff: Number(d.toFixed(4)),
      });
    }
    if (d > maxDiff) maxDiff = d;
  }
  return { csvPath: csvRelPath, compared, exactMatchWithin0001: exact, diffCount: compared - exact, flatSkippedInCsv: flatSkipped, maxDiff: Number(maxDiff.toFixed(4)), diffSamples };
}

const crossChecks = {
  M15: crossCheckExisting(15 * 60000, 'public/assets/aistudio/xauusd-m15-bid-2025-12-10-2026-12-10_213ea498.csv'),
  H1: crossCheckExisting(60 * 60000, 'public/assets/aistudio/xauusd-h1-bid-2025-12-10-2026-12-10_9e732eb9.csv'),
  D1: crossCheckExisting(1440 * 60000, 'public/assets/aistudio/xauusd-d1-bid-2025-12-10-2026-12-10_364475df.csv'),
};

const yearSummary = {};
for (const yr of Object.keys(perYear).sort()) {
  const py = perYear[yr];
  py.spreads.sort((a, b) => a - b);
  yearSummary[yr] = {
    m1Bars: py.m1Bars,
    totalTicks: py.ticks,
    minBid: Number(py.minBid.toFixed(3)),
    maxBid: Number(py.maxBid.toFixed(3)),
    firstUtc: py.firstUtc,
    lastUtc: py.lastUtc,
    negSpreadBars: py.negBars,
    spreadP50: quantile(py.spreads, 0.5),
    spreadP95: quantile(py.spreads, 0.95),
    spreadP99: quantile(py.spreads, 0.99),
    spreadGt060Pct: Number(((py.spGt060 / py.m1Bars) * 100).toFixed(2)),
  };
}
spreadSamplesAll.sort((a, b) => a - b);

const zeroLotMonths = metas.map(m => ({ ym: m.ym, zeroQuoteLotVolPct: m.zeroQuoteLotVolPct, m1Bars: m.m1Bars, rawTicks: m.rawTicks }));
const octNov2025Gaps = unexpectedIntraweekGaps.filter(g => g.fromUtc.startsWith('2025-10') || g.fromUtc.startsWith('2025-11') || g.toUtc.startsWith('2025-10') || g.toUtc.startsWith('2025-11'));

const criticalDefects = [];
if (missingMonths.length) criticalDefects.push(`MISSING_MONTHS:${missingMonths.length}`);
if (badOhlcM1 > 0) criticalDefects.push(`BAD_OHLC_M1:${badOhlcM1}`);
if (totalNegSpreadTicks > 0) criticalDefects.push(`NEG_SPREAD_TICKS:${totalNegSpreadTicks}`);
if (outOfOrderM1 > 0) criticalDefects.push(`OUT_OF_ORDER_M1:${outOfOrderM1}`);
if (duplicateM1Ts > 0) criticalDefects.push(`DUPLICATE_M1:${duplicateM1Ts}`);
if (nonFiniteM1 > 0) criticalDefects.push(`NON_FINITE_M1:${nonFiniteM1}`);

const acceptanceWarnings = [];
if (unexpectedIntraweekGaps.length > 0) acceptanceWarnings.push(`UNEXPECTED_INTRAWEEK_GAPS:${unexpectedIntraweekGaps.length}`);
if (zeroLotMonths.some(m => m.zeroQuoteLotVolPct > 50)) acceptanceWarnings.push(`QUOTE_LOT_VOLUME_ZEROS_POST_2022_PRESENT_TRUE_TICK_COUNT_PRESERVED`);
acceptanceWarnings.push(`MIRROR_LICENSE_UNKNOWN_HENRIK404_DUKASCOPY_TICKS`);
acceptanceWarnings.push(`SPREAD_EXCEEDS_060_CAP_ON_${((spGt060 / m1Count) * 100).toFixed(2)}%_OF_M1_BARS`);

const forensic = {
  generatedAt: new Date().toISOString(),
  instrument: 'XAUUSD',
  instrumentType: 'SPOT_XAUUSD',
  isFuturesProxy: false,
  sourceType: 'DUKASCOPY_SPOT_TICK_MIRROR_HF',
  sourceRepo: 'Henrik404/dukascopy-ticks',
  sourceCommitSha: '5b39dfc0a8f0eb7196bf092807aba9a15912d54a',
  sourceLicenseTag: 'unknown',
  directDukascopyStatus: {
    sampleFetched: 'https://datafeed.dukascopy.com/datafeed/XAUUSD/2025/11/09/BID_candles_min_1.bi5 (HTTP 200, 17,058 bytes, 1,440 M1 rows)',
    bulkStatus: 'BLOCKED_HTTP_503_AND_TIMEOUT_FROM_SANDBOX_PROXY',
    jettaStatus: 'BLOCKED_HTTP_403',
    freeservStatus: 'BLOCKED_HTTP_403',
  },
  requestedRangeUtc: { start: '2020-01-01T00:00:00.000Z', end: '2025-12-09T23:59:59.999Z' },
  actualRangeUtc: { firstBar: firstBarUtc, lastBar: lastBarUtc },
  monthsExpected: 72,
  monthsDownloadedAndVerified: metas.length,
  missingMonths,
  totals: {
    rawParquetBytes: totalRawBytes,
    rawParquetGb: Number((totalRawBytes / 1e9).toFixed(3)),
    monthlyExtractedBytes: totalExtractedBytes,
    rawTicksAll72Months: totalRawTicksAll72,
    m1BarsInTargetRange: m1Count,
    m1BarsDec10To31Overlap: overlapDecBars.length,
    combinedM1File: 'xauusd_m1_bid_ask_2020-01-01_2025-12-09.csv.gz',
    combinedM1Bytes,
    combinedM1Sha256: combinedM1Sha,
  },
  integrityChecks: {
    duplicateTicksRemoved: totalDupTicks,
    outOfOrderTicks: totalOooTicks,
    invalidPriceTicks: totalInvalidPriceTicks,
    negSpreadTicks: totalNegSpreadTicks,
    badOhlcMonthly: totalBadOhlcMonthly,
    duplicateM1Ts,
    outOfOrderM1,
    nonFiniteM1,
    badOhlcM1,
    crossedCloseM1,
    zeroTickM1,
  },
  directDukascopyBi5CrossProof: {
    bi5_2025_12_09_00_00: { expected: [4194.435, 4194.875, 4193.795, 4194.025], mirror: dec9First ? [dec9First.bo, dec9First.bh, dec9First.bl, dec9First.bc] : null, exactMatch: dec9First ? (dec9First.bo===4194.435 && dec9First.bh===4194.875 && dec9First.bl===4193.795 && dec9First.bc===4194.025) : false },
    bi5_2025_12_09_23_59: { expected: [4210.548, 4210.885, 4210.275, 4210.448], mirror: dec9Last ? [dec9Last.bo, dec9Last.bh, dec9Last.bl, dec9Last.bc] : null, exactMatch: dec9Last ? (dec9Last.bo===4210.548 && dec9Last.bh===4210.885 && dec9Last.bl===4210.275 && dec9Last.bc===4210.448) : false },
    csv_2025_12_10_00_00_open: { expected: 4210.448, mirror: dec10First ? dec10First.bo : null, exactMatch: dec10First ? dec10First.bo === 4210.448 : false },
  },
  existingCsvCrossChecksDec10To31: crossChecks,
  spreadDistributionTargetRange: {
    p50: quantile(spreadSamplesAll, 0.5),
    p95: quantile(spreadSamplesAll, 0.95),
    p99: quantile(spreadSamplesAll, 0.99),
    barsGt060: spGt060,
    barsGt060Pct: Number(((spGt060 / m1Count) * 100).toFixed(2)),
    barsGt100: spGt1,
    barsGt200: spGt2,
    barsGt500: spGt5,
    barsGt1000: spGt10,
    maxSpreadBar,
  },
  extremeIntraSessionJumpsGt1_5Pct: {
    count: extremeJumps.length,
    samples: extremeJumps.slice(0, 20),
  },
  gapAnalysis: {
    totalMissingMinutes,
    weekendGaps,
    dailyRolloverGaps,
    holidayOrLongClosures,
    unexpectedIntraweekGapsCount: unexpectedIntraweekGaps.length,
    unexpectedIntraweekGapsTop25: [...unexpectedIntraweekGaps].sort((a, b) => b.gapMinutes - a.gapMinutes).slice(0, 25),
    octNov2025UnexpectedGaps: octNov2025Gaps,
  },
  yearSummary,
  quoteLotVolumeNotes: {
    warning: 'Mirror bid_volume/ask_volume are 0.0 on many ticks starting 2022-01 (and 100% on 2024-07, 2025-02..07, 2025-11). True tick_count (exact Bid/Ask tick arrivals per minute) is 100% populated on every single bar.',
    monthsZeroLotGt50Pct: zeroLotMonths.filter(m => m.zeroQuoteLotVolPct > 50).length,
    monthsZeroLot100Pct: zeroLotMonths.filter(m => m.zeroQuoteLotVolPct >= 99.9).map(m => m.ym),
  },
  derivedTimeframes: derivedSummary,
  acceptanceGate: {
    criticalDefects,
    warnings: acceptanceWarnings,
    verdict: criticalDefects.length === 0 ? 'ACCEPTED_WITH_DISCLOSED_WARNINGS' : 'REJECTED',
    readyForResearchIngestion: criticalDefects.length === 0,
  },
};

const forensicPath = path.join(ROOT, 'forensic_validation_report.json');
fs.writeFileSync(forensicPath, JSON.stringify(forensic, null, 2));

const manifest = {
  archiveId: 'DUKASCOPY-XAUUSD-SPOT-M1-2020-2025',
  generatedAt: forensic.generatedAt,
  sourceRepo: forensic.sourceRepo,
  sourceCommitSha: forensic.sourceCommitSha,
  sourceLicenseTag: forensic.sourceLicenseTag,
  rangeUtc: forensic.requestedRangeUtc,
  combinedM1File: forensic.totals.combinedM1File,
  combinedM1Sha256: combinedM1Sha,
  combinedM1Bytes,
  m1Bars: m1Count,
  rawTicksAll72Months: totalRawTicksAll72,
  derivedTimeframes: derivedSummary,
  forensicReportSha256: sha256File(forensicPath),
  monthlyFiles: metas.map(m => ({
    ym: m.ym,
    rawFileName: m.rawFileName,
    rawBytes: m.rawBytes,
    rawSha256: m.rawSha256,
    extractedFile: m.extractedFile,
    extractedBytes: m.extractedBytes,
    extractedSha256: m.extractedSha256,
    rawTicks: m.rawTicks,
    m1Bars: m.m1Bars,
    negSpreadTicks: m.negSpreadTicks,
    outOfOrderTicks: m.outOfOrderTicks,
    duplicateTicks: m.duplicateTicks,
    zeroQuoteLotVolPct: m.zeroQuoteLotVolPct,
    spreadP50: m.spreadStats.p50,
  })),
};
const manifestPath = path.join(ROOT, 'manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

console.log(JSON.stringify({
  verdict: forensic.acceptanceGate.verdict,
  criticalDefects,
  warnings: acceptanceWarnings,
  actualRangeUtc: forensic.actualRangeUtc,
  m1BarsInTargetRange: m1Count,
  rawTicksAll72Months: totalRawTicksAll72,
  combinedM1Bytes,
  combinedM1Sha256: combinedM1Sha,
  forensicSha256: sha256File(forensicPath),
  manifestSha256: sha256File(manifestPath),
  bi5Proof: forensic.directDukascopyBi5CrossProof,
  csvCrossChecks: {
    M15: `${crossChecks.M15.exactMatchWithin0001}/${crossChecks.M15.compared} exact (maxDiff=${crossChecks.M15.maxDiff})`,
    H1: `${crossChecks.H1.exactMatchWithin0001}/${crossChecks.H1.compared} exact (maxDiff=${crossChecks.H1.maxDiff})`,
    D1: `${crossChecks.D1.exactMatchWithin0001}/${crossChecks.D1.compared} exact (maxDiff=${crossChecks.D1.maxDiff})`,
  },
  spreadDist: forensic.spreadDistributionTargetRange,
  unexpectedGapsCount: unexpectedIntraweekGaps.length,
  octNov2025UnexpectedGaps: octNov2025Gaps,
  topUnexpectedGaps: forensic.gapAnalysis.unexpectedIntraweekGapsTop25.slice(0, 10),
  yearSummary,
  derivedTimeframes: Object.fromEntries(Object.entries(derivedSummary).map(([k, v]) => [k, { total: v.totalBuckets, full: v.fullBuckets, partial: v.partialBucketsFlaggedNotHidden, bytes: v.bytes }])),
}, null, 2));
