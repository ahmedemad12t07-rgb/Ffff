import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parquetReadObjects, parquetMetadataAsync } from '/tmp/pqtool/node_modules/hyparquet/src/index.js';
import { compressors } from '/tmp/pqtool/node_modules/hyparquet-compressors/src/index.js';

const REPO_ID = 'Henrik404/dukascopy-ticks';
const COMMIT_SHA = '5b39dfc0a8f0eb7196bf092807aba9a15912d54a';
const BASE_URL = `https://huggingface.co/datasets/${REPO_ID}/resolve/${COMMIT_SHA}/data/XAUUSD`;
const OUT_ROOT = path.resolve('data/research_historical/dukascopy_xauusd_m1');
const M1_DIR = path.join(OUT_ROOT, 'monthly_m1');
const META_DIR = path.join(OUT_ROOT, 'monthly_meta');
const TMP_DL = '/tmp/dukas_pq_dl';

fs.mkdirSync(M1_DIR, { recursive: true });
fs.mkdirSync(META_DIR, { recursive: true });
fs.mkdirSync(TMP_DL, { recursive: true });

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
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

function makeFileBuf(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const byteLength = fs.fstatSync(fd).size;
  return {
    byteLength,
    slice(start, end = byteLength) {
      const len = end - start;
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, start);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + len);
    },
    close() {
      fs.closeSync(fd);
    },
  };
}

function downloadWithRetry(url, destPath, retries = 4) {
  const tmpPath = `${destPath}.part`;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      execFileSync(
        'curl',
        ['-fSL', '--connect-timeout', '20', '--max-time', '180', '--retry', '2', '-o', tmpPath, url],
        { stdio: ['ignore', 'ignore', 'pipe'] }
      );
      fs.renameSync(tmpPath, destPath);
      return fs.statSync(destPath).size;
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      if (attempt === retries) throw err;
      const sleepMs = attempt * 2000;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sleepMs);
    }
  }
}

async function processMonth(ym) {
  const outCsvGz = path.join(M1_DIR, `xauusd_m1_bid_ask_${ym}.csv.gz`);
  const outMeta = path.join(META_DIR, `${ym}.json`);
  if (fs.existsSync(outCsvGz) && fs.existsSync(outMeta)) {
    const m = JSON.parse(fs.readFileSync(outMeta, 'utf8'));
    if (m.status === 'OK' && m.extractedSha256 === sha256File(outCsvGz)) {
      console.log(`SKIP ${ym} (already verified: ${m.m1Bars} bars, ${m.rawTicks} ticks)`);
      return m;
    }
  }

  const t0 = Date.now();
  const fileName = `XAUUSD_${ym}.parquet`;
  const url = `${BASE_URL}/${fileName}`;
  const pqPath = path.join(TMP_DL, fileName);

  let rawBytes;
  // Reuse sample if already downloaded for 2025-12
  const samplePath = `/tmp/pq_sample/${fileName}`;
  if (fs.existsSync(samplePath) && !fs.existsSync(pqPath)) {
    fs.copyFileSync(samplePath, pqPath);
    rawBytes = fs.statSync(pqPath).size;
  } else if (fs.existsSync(pqPath)) {
    rawBytes = fs.statSync(pqPath).size;
  } else {
    rawBytes = downloadWithRetry(url, pqPath);
  }
  const tDl = Date.now();
  const rawSha256 = sha256File(pqPath);

  const ab = makeFileBuf(pqPath);
  let meta;
  const m1 = new Map();
  let rawTicks = 0;
  let duplicateTicks = 0;
  let outOfOrderTicks = 0;
  let negSpreadTicks = 0;
  let zeroBidOrAskTicks = 0;
  let zeroQuoteLotVolTicks = 0;
  let invalidPriceTicks = 0;
  let spreadSum = 0;
  let spreadMin = Infinity;
  let spreadMax = -Infinity;
  let prevTs = -1;
  let prevTupleKey = '';
  let minTs = Infinity;
  let maxTs = -Infinity;
  const sampledSpreads = [];

  try {
    meta = await parquetMetadataAsync(ab);
    const totalRows = Number(meta.num_rows);
    let offset = 0;
    for (let g = 0; g < meta.row_groups.length; g++) {
      const cnt = Number(meta.row_groups[g].num_rows);
      const rows = await parquetReadObjects({
        file: ab,
        compressors,
        rowStart: offset,
        rowEnd: offset + cnt,
      });
      offset += cnt;

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const tsVal = r.timestamp instanceof Date ? r.timestamp.getTime() : Number(r.timestamp);
        const askInt = Number(r.ask);
        const bidInt = Number(r.bid);
        const av = Number(r.ask_volume) || 0;
        const bv = Number(r.bid_volume) || 0;

        rawTicks++;
        if (!Number.isFinite(tsVal) || !Number.isFinite(askInt) || !Number.isFinite(bidInt) || askInt <= 0 || bidInt <= 0) {
          invalidPriceTicks++;
          if (askInt <= 0 || bidInt <= 0) zeroBidOrAskTicks++;
          continue;
        }
        const tupleKey = `${tsVal}|${bidInt}|${askInt}|${bv}|${av}`;
        if (tsVal === prevTs && tupleKey === prevTupleKey) {
          duplicateTicks++;
          continue;
        }
        if (tsVal < prevTs) {
          outOfOrderTicks++;
        }
        prevTs = tsVal;
        prevTupleKey = tupleKey;
        if (tsVal < minTs) minTs = tsVal;
        if (tsVal > maxTs) maxTs = tsVal;

        const bid = bidInt / 1000.0;
        const ask = askInt / 1000.0;
        const sp = ask - bid;
        if (sp < 0) negSpreadTicks++;
        if (bv <= 0 && av <= 0) zeroQuoteLotVolTicks++;
        if (sp < spreadMin) spreadMin = sp;
        if (sp > spreadMax) spreadMax = sp;
        spreadSum += sp;
        if (rawTicks % 100 === 0) sampledSpreads.push(sp);

        const minMs = Math.floor(tsVal / 60000) * 60000;
        let b = m1.get(minMs);
        if (!b) {
          m1.set(minMs, {
            bo: bid, bh: bid, bl: bid, bc: bid,
            ao: ask, ah: ask, al: ask, ac: ask,
            bv, av, ticks: 1,
            spO: sp, spC: sp, spMin: sp, spMax: sp, spSum: sp,
            neg: sp < 0 ? 1 : 0,
            lastTs: tsVal, firstTs: tsVal,
          });
        } else {
          if (tsVal < b.firstTs) { b.bo = bid; b.ao = ask; b.spO = sp; b.firstTs = tsVal; }
          if (tsVal >= b.lastTs) { b.bc = bid; b.ac = ask; b.spC = sp; b.lastTs = tsVal; }
          if (bid > b.bh) b.bh = bid;
          if (bid < b.bl) b.bl = bid;
          if (ask > b.ah) b.ah = ask;
          if (ask < b.al) b.al = ask;
          b.bv += bv;
          b.av += av;
          b.ticks++;
          if (sp < b.spMin) b.spMin = sp;
          if (sp > b.spMax) b.spMax = sp;
          b.spSum += sp;
          if (sp < 0) b.neg++;
        }
      }
    }
    if (offset !== totalRows) {
      throw new Error(`Row count mismatch in ${ym}: read ${offset} vs meta ${totalRows}`);
    }
  } finally {
    ab.close();
  }

  // Sort ascending strictly by UTC minute
  const keys = [...m1.keys()].sort((a, b) => a - b);
  const lines = [
    'ts_utc_ms,ts_iso_utc,bid_open,bid_high,bid_low,bid_close,ask_open,ask_high,ask_low,ask_close,tick_count,bid_vol_sum,ask_vol_sum,spread_open,spread_close,spread_min,spread_max,spread_mean,neg_spread_ticks',
  ];
  let badOhlcBars = 0;
  let crossedBarClose = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const b = m1.get(k);
    if (b.bh < Math.max(b.bo, b.bc) || b.bl > Math.min(b.bo, b.bc) || b.ah < Math.max(b.ao, b.ac) || b.al > Math.min(b.ao, b.ac)) {
      badOhlcBars++;
    }
    if (b.ac < b.bc) crossedBarClose++;
    lines.push(
      `${k},${new Date(k).toISOString()},${b.bo.toFixed(3)},${b.bh.toFixed(3)},${b.bl.toFixed(3)},${b.bc.toFixed(3)},${b.ao.toFixed(3)},${b.ah.toFixed(3)},${b.al.toFixed(3)},${b.ac.toFixed(3)},${b.ticks},${b.bv.toFixed(6)},${b.av.toFixed(6)},${b.spO.toFixed(3)},${b.spC.toFixed(3)},${b.spMin.toFixed(3)},${b.spMax.toFixed(3)},${(b.spSum / b.ticks).toFixed(4)},${b.neg}`
    );
  }

  const csvContent = lines.join('\n') + '\n';
  const gzBuf = zlib.gzipSync(Buffer.from(csvContent, 'utf8'), { level: 6 });
  const tmpOut = `${outCsvGz}.part`;
  fs.writeFileSync(tmpOut, gzBuf);
  fs.renameSync(tmpOut, outCsvGz);
  const extractedSha256 = sha256File(outCsvGz);

  // Remove raw parquet file immediately after hashing & extraction to keep /tmp & repo lean
  try { fs.unlinkSync(pqPath); } catch {}

  sampledSpreads.sort((a, b) => a - b);
  const q = p => sampledSpreads.length ? Number(sampledSpreads[Math.min(sampledSpreads.length - 1, Math.floor(sampledSpreads.length * p))].toFixed(4)) : null;

  const validTicks = rawTicks - invalidPriceTicks - duplicateTicks;
  const result = {
    ym,
    status: 'OK',
    sourceRepo: REPO_ID,
    sourceCommitSha: COMMIT_SHA,
    sourceUrl: url,
    rawFileName: fileName,
    rawBytes,
    rawSha256,
    extractedFile: `monthly_m1/xauusd_m1_bid_ask_${ym}.csv.gz`,
    extractedBytes: gzBuf.length,
    extractedSha256,
    rawTicks,
    validTicks,
    duplicateTicks,
    outOfOrderTicks,
    invalidPriceTicks,
    zeroBidOrAskTicks,
    negSpreadTicks,
    zeroQuoteLotVolTicks,
    zeroQuoteLotVolPct: validTicks > 0 ? Number(((zeroQuoteLotVolTicks / validTicks) * 100).toFixed(2)) : 0,
    m1Bars: keys.length,
    badOhlcBars,
    crossedBarClose,
    minTickTsUtc: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    maxTickTsUtc: Number.isFinite(maxTs) ? new Date(maxTs).toISOString() : null,
    firstBarUtc: keys.length ? new Date(keys[0]).toISOString() : null,
    lastBarUtc: keys.length ? new Date(keys[keys.length - 1]).toISOString() : null,
    spreadStats: {
      min: Number.isFinite(spreadMin) ? Number(spreadMin.toFixed(4)) : null,
      mean: validTicks > 0 ? Number((spreadSum / validTicks).toFixed(4)) : null,
      p50: q(0.5),
      p95: q(0.95),
      p99: q(0.99),
      max: Number.isFinite(spreadMax) ? Number(spreadMax.toFixed(4)) : null,
    },
    downloadMs: tDl - t0,
    parseAndWriteMs: Date.now() - tDl,
  };
  fs.writeFileSync(outMeta, JSON.stringify(result, null, 2));
  console.log(
    `OK ${ym} | ${(rawBytes / 1e6).toFixed(1)}MB -> ${(gzBuf.length / 1e6).toFixed(2)}MB | ticks=${rawTicks} m1=${keys.length} negSp=${negSpreadTicks} ooo=${outOfOrderTicks} dup=${duplicateTicks} badOHLC=${badOhlcBars} zeroLotVol=${result.zeroQuoteLotVolPct}% spP50=${result.spreadStats.p50} | dl=${result.downloadMs}ms parse=${result.parseAndWriteMs}ms`
  );
  return result;
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: node scripts/phase13_dukascopy_mirror_pipeline.mjs 2020-01 2020-02 ...');
  process.exit(1);
}

for (const ym of args) {
  await processMonth(ym);
}
