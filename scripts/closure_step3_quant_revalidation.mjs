import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const DERIVED_DIR = path.resolve('data/research_historical/dukascopy_xauusd_m1/derived');
const EVIDENCE_DIR = path.resolve('data/research_evidence');

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Normal CDF (Abramowitz & Stegun)
function normCdf(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + p * ax);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

// Inverse Normal CDF (Acklam)
function normInv(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const plow = 0.02425, phigh = 1 - plow;
  let q, r;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1);
  } else if (p <= phigh) {
    q = p - 0.5; r = q * q;
    return (((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q / (((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1);
  }
}

function loadBidAskTf(tf) {
  let filePath;
  if (tf === 'H4') {
    filePath = path.join(DERIVED_DIR, 'xauusd_h4_policy_classified_2020-01-01_2025-12-09.csv.gz');
  } else {
    const map = {
      M15: 'xauusd_m15_bid_ask_2020-01-01_2025-12-09.csv.gz',
      M30: 'xauusd_m30_bid_ask_2020-01-01_2025-12-09.csv.gz',
      H1: 'xauusd_h1_bid_ask_2020-01-01_2025-12-09.csv.gz',
    };
    filePath = path.join(DERIVED_DIR, map[tf]);
  }
  const sha = sha256File(filePath);
  const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8').trim().split(/\r?\n/);
  const hdr = raw[0].split(',');
  const idx = Object.fromEntries(hdr.map((h, k) => [h, k]));
  const tsCol = idx.ts_utc_ms !== undefined ? idx.ts_utc_ms : idx.ts_ms;
  const bars = [];
  let policyExcluded = 0;

  for (let i = 1; i < raw.length; i++) {
    const c = raw[i].split(',');
    if (tf === 'H4') {
      // Explicit H4 rollover-aware policy: exclude WEEKEND_BOUNDARY_PARTIAL & HOLIDAY_OR_PARTIAL
      if (c[idx.is_rollover_aware_valid] !== '1') {
        policyExcluded++;
        continue;
      }
    }
    const ts = Number(c[tsCol]);
    const bo = Number(c[idx.bid_open]), bh = Number(c[idx.bid_high]), bl = Number(c[idx.bid_low]), bc = Number(c[idx.bid_close]);
    const ao = Number(c[idx.ask_open]), ah = Number(c[idx.ask_high]), al = Number(c[idx.ask_low]), ac = Number(c[idx.ask_close]);
    const spMean = Number(c[idx.spread_mean]);
    bars.push({
      ts,
      bo, bh, bl, bc,
      ao, ah, al, ac,
      open: (bo + ao) / 2,
      high: (bh + ah) / 2,
      low: (bl + al) / 2,
      close: (bc + ac) / 2,
      spMean: Number.isFinite(spMean) ? spMean : Math.max(0, ac - bc),
    });
  }
  return { tf, filePath: path.relative('.', filePath), sha256: sha, bars, policyExcluded };
}

function calcEma(arr, period) {
  const out = new Array(arr.length).fill(null);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    if (i < period - 1) { sum += arr[i]; continue; }
    if (i === period - 1) { sum += arr[i]; out[i] = sum / period; continue; }
    const k = 2 / (period + 1);
    out[i] = arr[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcSma(arr, period) {
  const out = new Array(arr.length).fill(null);
  let s = 0;
  for (let i = 0; i < arr.length; i++) {
    s += arr[i];
    if (i >= period) s -= arr[i - period];
    if (i >= period - 1) out[i] = s / period;
  }
  return out;
}

function calcAtr(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  const tr = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    tr[i] = i === 0 ? bars[i].high - bars[i].low : Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
    if (i === period - 1) { let s = 0; for (let j = 0; j < period; j++) s += tr[j]; out[i] = s / period; }
    else if (i >= period) out[i] = (out[i - 1] * (period - 1) + tr[i]) / period;
  }
  return out;
}

function calcRsi(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const ch = closes[i] - closes[i - 1];
    if (i <= period) {
      if (ch > 0) g += ch; else l -= ch;
      if (i === period) { g /= period; l /= period; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    } else {
      g = (g * (period - 1) + (ch > 0 ? ch : 0)) / period;
      l = (l * (period - 1) + (ch < 0 ? -ch : 0)) / period;
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
  }
  return out;
}

function calcAdx(bars, period = 14) {
  const n = bars.length;
  const adx = new Array(n).fill(null);
  const tr = new Array(n).fill(0), pdm = new Array(n).fill(0), ndm = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const dn = bars[i - 1].low - bars[i].low;
    pdm[i] = (up > dn && up > 0) ? up : 0;
    ndm[i] = (dn > up && dn > 0) ? dn : 0;
    tr[i] = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
  }
  let sTr = 0, sP = 0, sN = 0;
  const dx = [];
  for (let i = 1; i < n; i++) {
    if (i <= period) {
      sTr += tr[i]; sP += pdm[i]; sN += ndm[i];
      if (i === period) {
        const pdi = sTr > 0 ? (100 * sP / sTr) : 0;
        const ndi = sTr > 0 ? (100 * sN / sTr) : 0;
        dx.push(pdi + ndi > 0 ? 100 * Math.abs(pdi - ndi) / (pdi + ndi) : 0);
      }
    } else {
      sTr = sTr - sTr / period + tr[i];
      sP = sP - sP / period + pdm[i];
      sN = sN - sN / period + ndm[i];
      const pdi = sTr > 0 ? (100 * sP / sTr) : 0;
      const ndi = sTr > 0 ? (100 * sN / sTr) : 0;
      const dxi = pdi + ndi > 0 ? 100 * Math.abs(pdi - ndi) / (pdi + ndi) : 0;
      dx.push(dxi);
      if (dx.length === period) adx[i] = dx.reduce((a, b) => a + b, 0) / period;
      else if (dx.length > period) adx[i] = (adx[i - 1] * (period - 1) + dxi) / period;
    }
  }
  return adx;
}

function precomputeIndicators(bars) {
  const closes = bars.map(b => b.close);
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const ema200 = calcEma(closes, 200);
  const sma20 = calcSma(closes, 20);
  const atr = calcAtr(bars, 14);
  const rsi = calcRsi(closes, 14);
  const adx = calcAdx(bars, 14);
  const std20 = new Array(bars.length).fill(null);
  const bbWidth = new Array(bars.length).fill(null);
  for (let i = 19; i < bars.length; i++) {
    let v = 0;
    for (let j = i - 19; j <= i; j++) v += (closes[j] - sma20[i]) ** 2;
    std20[i] = Math.sqrt(v / 20);
    bbWidth[i] = sma20[i] > 0 ? (4 * std20[i]) / sma20[i] : 0;
  }
  const atrPctRank = new Array(bars.length).fill(null);
  for (let i = 64; i < bars.length; i++) {
    let le = 0;
    for (let j = i - 50; j < i; j++) {
      if (atr[j] !== null && atr[j] <= atr[i]) le++;
    }
    atrPctRank[i] = le / 50;
  }
  // Precompute Asia high/low per day up to each bar causally
  const asiaInfo = new Array(bars.length);
  let curDay = '';
  let aHi = -Infinity, aLo = Infinity, aCnt = 0;
  for (let i = 0; i < bars.length; i++) {
    const d = new Date(bars[i].ts);
    const dk = d.toISOString().slice(0, 10);
    const hr = d.getUTCHours();
    if (dk !== curDay) {
      curDay = dk; aHi = -Infinity; aLo = Infinity; aCnt = 0;
    }
    if (hr < 7) {
      if (bars[i].high > aHi) aHi = bars[i].high;
      if (bars[i].low < aLo) aLo = bars[i].low;
      aCnt++;
    }
    asiaInfo[i] = { day: dk, hr, aHi, aLo, aCnt };
  }
  return { closes, ema20, ema50, ema200, sma20, std20, bbWidth, atr, atrPctRank, rsi, adx, asiaInfo };
}

const HYPOTHESES = [
  {
    id: 'H1_EMA20_50_SL15_TP30_BASELINE',
    slMult: 1.5, tpMult: 3.0, minIdx: 50, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.ema20[i] === null || ind.ema50[i] === null || ind.atr[i] === null) return null;
      if (ind.ema20[i - 1] <= ind.ema50[i - 1] && ind.ema20[i] > ind.ema50[i]) return 'BUY';
      if (ind.ema20[i - 1] >= ind.ema50[i - 1] && ind.ema20[i] < ind.ema50[i]) return 'SELL';
      return null;
    },
  },
  {
    id: 'H2_EMA20_50_SL20_TP40_RETEST',
    slMult: 2.0, tpMult: 4.0, minIdx: 50, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.ema20[i] === null || ind.ema50[i] === null || ind.atr[i] === null) return null;
      if (ind.ema20[i - 1] <= ind.ema50[i - 1] && ind.ema20[i] > ind.ema50[i]) return 'BUY';
      if (ind.ema20[i - 1] >= ind.ema50[i - 1] && ind.ema20[i] < ind.ema50[i]) return 'SELL';
      return null;
    },
  },
  {
    id: 'H3_ZSCORE_MEAN_REV_VOL_GATED',
    slMult: 1.5, tpMult: 2.5, minIdx: 50, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.std20[i] === null || ind.std20[i] === 0 || ind.atr[i] === null || ind.adx[i] === null) return null;
      if (ind.adx[i] > 28) return null;
      const z = (ind.closes[i] - ind.sma20[i]) / ind.std20[i];
      if (z <= -1.75) return 'BUY';
      if (z >= 1.75) return 'SELL';
      return null;
    },
  },
  {
    id: 'H4_DONCHIAN20_EMA200_TREND',
    slMult: 2.0, tpMult: 4.0, minIdx: 200, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.ema200[i] === null || ind.atr[i] === null) return null;
      let hi = -Infinity, lo = Infinity;
      for (let j = i - 20; j < i; j++) {
        if (bars[j].high > hi) hi = bars[j].high;
        if (bars[j].low < lo) lo = bars[j].low;
      }
      if (ind.closes[i] > hi && ind.closes[i - 1] <= hi && ind.closes[i] > ind.ema200[i]) return 'BUY';
      if (ind.closes[i] < lo && ind.closes[i - 1] >= lo && ind.closes[i] < ind.ema200[i]) return 'SELL';
      return null;
    },
  },
  {
    id: 'H5_RSI14_PULLBACK_EMA50_200',
    slMult: 1.5, tpMult: 3.0, minIdx: 200, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.ema50[i] === null || ind.ema200[i] === null || ind.rsi[i] === null || ind.atr[i] === null) return null;
      if (ind.ema50[i] > ind.ema200[i] && ind.rsi[i - 1] < 38 && ind.rsi[i] >= 38) return 'BUY';
      if (ind.ema50[i] < ind.ema200[i] && ind.rsi[i - 1] > 62 && ind.rsi[i] <= 62) return 'SELL';
      return null;
    },
  },
  {
    id: 'H6_LIQUIDITY_SWEEP_RECLAIM_20',
    slMult: 1.5, tpMult: 3.0, minIdx: 50, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.atr[i] === null) return null;
      let hi = -Infinity, lo = Infinity;
      for (let j = i - 20; j < i; j++) {
        if (bars[j].high > hi) hi = bars[j].high;
        if (bars[j].low < lo) lo = bars[j].low;
      }
      if (bars[i].low < lo && bars[i].close > lo) return 'BUY';
      if (bars[i].high > hi && bars[i].close < hi) return 'SELL';
      return null;
    },
  },
  {
    id: 'H7_BOLLINGER_SQUEEZE_BREAKOUT',
    slMult: 1.5, tpMult: 3.0, minIdx: 100, tfs: ['M15', 'M30', 'H1', 'H4'],
    signal: (i, bars, ind) => {
      if (ind.bbWidth[i] === null || ind.atr[i] === null || ind.std20[i] === null) return null;
      const win = [];
      for (let j = i - 50; j < i; j++) if (ind.bbWidth[j] !== null) win.push(ind.bbWidth[j]);
      if (win.length < 30) return null;
      win.sort((a, b) => a - b);
      const q = win[Math.floor(0.25 * win.length)];
      if (ind.bbWidth[i - 1] > q) return null;
      const up = ind.sma20[i] + 2 * ind.std20[i];
      const dn = ind.sma20[i] - 2 * ind.std20[i];
      if (ind.closes[i] > up) return 'BUY';
      if (ind.closes[i] < dn) return 'SELL';
      return null;
    },
  },
  {
    id: 'H8_ASIA_RANGE_LONDON_BREAKOUT',
    slMult: 2.0, tpMult: 4.0, minIdx: 50, tfs: ['M15', 'M30', 'H1'],
    signal: (i, bars, ind, state) => {
      if (ind.atr[i] === null) return null;
      const info = ind.asiaInfo[i];
      if (info.hr < 7 || info.hr >= 18 || info.aCnt < 3 || state.seenDays.has(info.day)) return null;
      if (ind.closes[i] > info.aHi) { state.seenDays.add(info.day); return 'BUY'; }
      if (ind.closes[i] < info.aLo) { state.seenDays.add(info.day); return 'SELL'; }
      return null;
    },
  },
];

// Real Bid/Ask execution simulator (12 oz, +$0.15/oz round-trip slippage = $0.075 entry + $0.075 exit)
function simulateSegment(bars, ind, hyp, startIdx, endIdx, { lotOz = 12, extraSpreadUsd = 0, slipPerOzRoundTrip = 0.15 } = {}) {
  const slipHalf = slipPerOzRoundTrip / 2;
  const extraHalf = extraSpreadUsd / 2;
  const maxHold = 48;
  const state = { seenDays: new Set() };
  let pos = null;
  const trades = [];

  for (let i = Math.max(startIdx, hyp.minIdx); i <= endIdx; i++) {
    const b = bars[i];
    if (pos) {
      let exitPrice = null;
      let reason = null;
      if (pos.dir === 'BUY') {
        // Monitored causally against Bid; conservative SL-first intrabar
        if (b.bl - extraHalf <= pos.sl) {
          exitPrice = pos.sl - slipHalf - extraHalf;
          reason = 'SL';
        } else if (b.bh - extraHalf >= pos.tp) {
          exitPrice = pos.tp - slipHalf - extraHalf;
          reason = 'TP';
        }
      } else {
        // Short monitored against Ask; conservative SL-first intrabar
        if (b.ah + extraHalf >= pos.sl) {
          exitPrice = pos.sl + slipHalf + extraHalf;
          reason = 'SL';
        } else if (b.al + extraHalf <= pos.tp) {
          exitPrice = pos.tp + slipHalf + extraHalf;
          reason = 'TP';
        }
      }
      if (exitPrice === null && (i - pos.entryIdx >= maxHold || i === endIdx)) {
        exitPrice = pos.dir === 'BUY' ? b.bc - slipHalf - extraHalf : b.ac + slipHalf + extraHalf;
        reason = i === endIdx ? 'SEG_END' : 'TIMEOUT';
      }
      if (exitPrice !== null) {
        const netPnl = (pos.dir === 'BUY' ? exitPrice - pos.entryExec : pos.entryExec - exitPrice) * lotOz;
        // Also compute mid-to-mid gross & actual spread+slippage breakdown
        const exitMid = reason === 'SL' || reason === 'TP' ? (pos.dir === 'BUY' ? exitPrice + pos.exitSpreadHalfEst : exitPrice - pos.exitSpreadHalfEst) : b.close;
        const grossMid = (pos.dir === 'BUY' ? b.close - pos.entryMid : pos.entryMid - b.close) * lotOz;
        const hr = new Date(pos.entryTs).getUTCHours();
        const sess = hr < 7 ? 'ASIA' : hr < 13 ? 'LONDON' : hr < 16 ? 'OVERLAP' : hr < 21 ? 'NY' : 'LATE';
        const yr = new Date(pos.entryTs).getUTCFullYear();
        trades.push({
          entryTs: pos.entryTs,
          exitTs: b.ts,
          dir: pos.dir,
          entrySpreadUsd: pos.entrySpreadUsd,
          regime: pos.regime,
          volBucket: pos.volBucket,
          sess,
          yr,
          netPnl: Number(netPnl.toFixed(2)),
          spreadCostEntryUsd: Number((pos.entrySpreadUsd * lotOz).toFixed(2)),
          slipCostUsd: Number((slipPerOzRoundTrip * lotOz).toFixed(2)),
          grossMidEst: Number(grossMid.toFixed(2)),
        });
        pos = null;
        continue;
      }
    }

    if (!pos && i + 1 <= endIdx) {
      const dir = hyp.signal(i, bars, ind, state);
      if (dir) {
        const nextBar = bars[i + 1];
        const atrVal = ind.atr[i];
        const entryExec = dir === 'BUY' ? (nextBar.ao + slipHalf + extraHalf) : (nextBar.bo - slipHalf - extraHalf);
        const entrySpreadUsd = nextBar.ao - nextBar.bo;
        const regime = (ind.adx[i] ?? 20) >= 25 ? 'TRENDING' : 'RANGING';
        const volBucket = (ind.atrPctRank[i] ?? 0.5) >= 0.5 ? 'HIGH_VOL' : 'LOW_VOL';
        pos = {
          dir,
          entryExec,
          entryMid: nextBar.open,
          entryTs: nextBar.ts,
          entryIdx: i + 1,
          entrySpreadUsd,
          exitSpreadHalfEst: entrySpreadUsd / 2,
          regime,
          volBucket,
          sl: dir === 'BUY' ? entryExec - hyp.slMult * atrVal : entryExec + hyp.slMult * atrVal,
          tp: dir === 'BUY' ? entryExec + hyp.tpMult * atrVal : entryExec - hyp.tpMult * atrVal,
        };
      }
    }
  }
  return trades;
}

function computeStats(trades, rngSeed, initialBalance = 10000) {
  const n = trades.length;
  if (n === 0) {
    return {
      trades: 0, wins: 0, winRatePct: 0, netPnl: 0, totalSpreadCostUsd: 0, totalSlipCostUsd: 0,
      pf: 0, expectancy: 0, stdPnl: 0, sharpePerTrade: 0, maxDdPct: 0,
      tStat: 0, pValue: 1, skew: 0, kurt: 3, bootCiLow: 0, bootCiHigh: 0,
    };
  }
  let wins = 0, sumWin = 0, sumLoss = 0, netSum = 0, spreadSum = 0, slipSum = 0;
  let eq = initialBalance, peak = initialBalance, maxDdPct = 0;
  const pnls = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = trades[i].netPnl;
    pnls[i] = p;
    netSum += p;
    spreadSum += trades[i].spreadCostEntryUsd;
    slipSum += trades[i].slipCostUsd;
    if (p > 0) { wins++; sumWin += p; } else if (p < 0) sumLoss += Math.abs(p);
    eq += p;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  }
  const mean = netSum / n;
  let m2 = 0, m3 = 0, m4 = 0;
  for (let i = 0; i < n; i++) {
    const d = pnls[i] - mean;
    m2 += d * d; m3 += d * d * d; m4 += d * d * d * d;
  }
  const variance = n > 1 ? m2 / (n - 1) : 0;
  const sd = Math.sqrt(variance);
  const sharpe = sd > 0 ? mean / sd : 0;
  const tStat = sd > 0 ? mean / (sd / Math.sqrt(n)) : 0;
  const pValue = Math.min(1, 2 * (1 - normCdf(Math.abs(tStat))));
  const skew = m2 > 0 ? (m3 / n) / Math.pow(m2 / n, 1.5) : 0;
  const kurt = m2 > 0 ? (m4 / n) / Math.pow(m2 / n, 2) : 3;
  const pf = sumLoss > 0 ? sumWin / sumLoss : (sumWin > 0 ? 99 : 0);

  // 2000 bootstrap CI of mean trade PnL
  const rng = makeRng(rngSeed);
  const bootMeans = new Array(2000);
  for (let b = 0; b < 2000; b++) {
    let s = 0;
    for (let k = 0; k < n; k++) s += pnls[Math.floor(rng() * n)];
    bootMeans[b] = s / n;
  }
  bootMeans.sort((a, b) => a - b);

  return {
    trades: n,
    wins,
    winRatePct: Number(((wins / n) * 100).toFixed(2)),
    netPnl: Number(netSum.toFixed(2)),
    totalSpreadCostUsd: Number(spreadSum.toFixed(2)),
    totalSlipCostUsd: Number(slipSum.toFixed(2)),
    avgEntrySpreadUsd: Number((spreadSum / (n * 12)).toFixed(4)),
    pf: Number(pf.toFixed(3)),
    expectancy: Number(mean.toFixed(3)),
    stdPnl: Number(sd.toFixed(3)),
    sharpePerTrade: Number(sharpe.toFixed(4)),
    maxDdPct: Number(maxDdPct.toFixed(2)),
    tStat: Number(tStat.toFixed(3)),
    pValue: Number(pValue.toFixed(6)),
    skew: Number(skew.toFixed(3)),
    kurt: Number(kurt.toFixed(3)),
    bootCiLow: Number(bootMeans[Math.floor(0.025 * 2000)].toFixed(3)),
    bootCiHigh: Number(bootMeans[Math.floor(0.975 * 2000)].toFixed(3)),
  };
}

function calcDsr(sr, nTrades, skew, kurt, numTrials = 31) {
  if (nTrades < 5 || sr <= 0) return 0;
  const euler = 0.5772156649;
  const sr0 = Math.sqrt(1 / Math.max(2, nTrades)) * ((1 - euler) * normInv(1 - 1 / numTrials) + euler * normInv(1 - 1 / (numTrials * Math.E)));
  const denomSq = Math.max(1e-9, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr);
  const z = ((sr - sr0) * Math.sqrt(nTrades - 1)) / Math.sqrt(denomSq);
  return Number(normCdf(z).toFixed(4));
}

function monteCarlo(trades, paths = 5000, seed = 20261243, initBal = 10000, ruinUsd = 5000) {
  const n = trades.length;
  if (n === 0) return null;
  const pnls = trades.map(t => t.netPnl);
  const rng = makeRng(seed);
  const finals = new Array(paths);
  const dds = new Array(paths);
  let ruinCount = 0;
  for (let p = 0; p < paths; p++) {
    let eq = initBal, peak = initBal, maxDd = 0, ruined = false;
    for (let k = 0; k < n; k++) {
      eq += pnls[Math.floor(rng() * n)];
      if (eq <= ruinUsd) ruined = true;
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }
    finals[p] = eq;
    dds[p] = maxDd;
    if (ruined) ruinCount++;
  }
  finals.sort((a, b) => a - b);
  dds.sort((a, b) => a - b);
  return {
    paths,
    seed,
    tradesPerPath: n,
    p5Final: Number(finals[Math.floor(0.05 * paths)].toFixed(2)),
    p50Final: Number(finals[Math.floor(0.50 * paths)].toFixed(2)),
    p95Final: Number(finals[Math.floor(0.95 * paths)].toFixed(2)),
    p95DdPct: Number(dds[Math.floor(0.95 * paths)].toFixed(2)),
    p99DdPct: Number(dds[Math.floor(0.99 * paths)].toFixed(2)),
    ruinProbPct: Number(((ruinCount / paths) * 100).toFixed(2)),
  };
}

function groupBreakdown(trades, keyFn) {
  const map = {};
  for (const t of trades) {
    const k = keyFn(t);
    if (!map[k]) map[k] = { trades: 0, wins: 0, netPnl: 0 };
    map[k].trades++;
    if (t.netPnl > 0) map[k].wins++;
    map[k].netPnl = Number((map[k].netPnl + t.netPnl).toFixed(2));
  }
  return map;
}

// Compute CSCV PBO across S=16 chronological blocks over 6 years (C(16,8) = 12,870 combinations)
function computeCscvPbo(blockSharpesByTrial) {
  // blockSharpesByTrial: [T][16] mean returns or Sharpe proxy per block
  const T = blockSharpesByTrial.length;
  const S = 16;
  const half = 8;
  // Generate all 12,870 8-of-16 subsets
  const combos = [];
  function gen(start, cur) {
    if (cur.length === half) { combos.push([...cur]); return; }
    for (let i = start; i <= S - (half - cur.length); i++) { cur.push(i); gen(i + 1, cur); cur.pop(); }
  }
  gen(0, []);
  let overfitCount = 0;
  for (const isSet of combos) {
    const isMask = new Uint8Array(S);
    for (const b of isSet) isMask[b] = 1;
    let bestT = 0, bestIs = -Infinity;
    const oosPerf = new Array(T);
    for (let t = 0; t < T; t++) {
      let sIs = 0, sOos = 0;
      for (let b = 0; b < S; b++) {
        if (isMask[b]) sIs += blockSharpesByTrial[t][b];
        else sOos += blockSharpesByTrial[t][b];
      }
      if (sIs > bestIs) { bestIs = sIs; bestT = t; }
      oosPerf[t] = sOos;
    }
    const winnerOos = oosPerf[bestT];
    const sortedOos = [...oosPerf].sort((a, b) => a - b);
    const medianOos = (sortedOos[Math.floor((T - 1) / 2)] + sortedOos[Math.ceil((T - 1) / 2)]) / 2;
    if (winnerOos <= medianOos) overfitCount++;
  }
  return {
    method: 'BAILEY_LOPEZ_DE_PRADO_CSCV_16_BLOCKS',
    blocksS: S,
    combinationsCount: combos.length,
    overfitInversions: overfitCount,
    pboPct: Number(((overfitCount / combos.length) * 100).toFixed(2)),
  };
}

async function main() {
  const IS_END = Date.parse('2023-12-31T23:59:59.999Z');
  const OOS_START = Date.parse('2024-01-08T00:00:00.000Z'); // 7-day strict embargo (Jan 1..Jan 7 2024 excluded)

  const tfData = {};
  const splitSummary = {};
  for (const tf of ['M15', 'M30', 'H1', 'H4']) {
    const loaded = loadBidAskTf(tf);
    const bars = loaded.bars;
    const ind = precomputeIndicators(bars);
    let isEndIdx = -1, oosStartIdx = -1;
    for (let i = 0; i < bars.length; i++) {
      if (bars[i].ts <= IS_END) isEndIdx = i;
      if (oosStartIdx === -1 && bars[i].ts >= OOS_START) oosStartIdx = i;
    }
    const embargoBars = oosStartIdx - isEndIdx - 1;
    const gapHours = Number(((bars[oosStartIdx].ts - bars[isEndIdx].ts) / 3600000).toFixed(2));
    tfData[tf] = { ...loaded, ind, isEndIdx, oosStartIdx };
    splitSummary[tf] = {
      file: loaded.filePath,
      sha256: loaded.sha256,
      totalBarsLoaded: bars.length,
      h4PolicyExcluded: loaded.policyExcluded,
      isCount: isEndIdx + 1,
      isRangeUtc: [new Date(bars[0].ts).toISOString(), new Date(bars[isEndIdx].ts).toISOString()],
      embargoExcludedBars: embargoBars,
      embargoGapHours: gapHours,
      oosCount: bars.length - oosStartIdx,
      oosRangeUtc: [new Date(bars[oosStartIdx].ts).toISOString(), new Date(bars[bars.length - 1].ts).toISOString()],
      overlapBars: 0,
      strictlyNonOverlapping: bars[isEndIdx].ts < bars[oosStartIdx].ts && embargoBars > 0,
    };
  }

  const allTrials = [];
  const blockPerf16ByTrial = [];
  const trialFullTradesMap = new Map();
  let trialCounter = 0;

  for (const hyp of HYPOTHESES) {
    for (const tf of hyp.tfs) {
      trialCounter++;
      const d = tfData[tf];
      const bars = d.bars;
      const isTrades = simulateSegment(bars, d.ind, hyp, 0, d.isEndIdx);
      const oosTrades = simulateSegment(bars, d.ind, hyp, d.oosStartIdx, bars.length - 1);
      const fullTrades = simulateSegment(bars, d.ind, hyp, 0, bars.length - 1);
      const trialKey = `${hyp.id}__${tf}`;
      trialFullTradesMap.set(trialKey, { hyp, tf, fullTrades, oosTrades, d });

      const isStats = computeStats(isTrades, 20261229 + trialCounter * 13);
      const oosStats = computeStats(oosTrades, 20261229 + trialCounter * 37);
      const fullStats = computeStats(fullTrades, 20261229 + trialCounter * 71);

      // 5-fold Walk-Forward across full 6-year archive (expanding-free 20% folds)
      const wfFolds = [];
      let wfPos = 0;
      const foldSize = Math.floor(bars.length / 5);
      for (let f = 0; f < 5; f++) {
        const s = f * foldSize;
        const e = f === 4 ? bars.length - 1 : (f + 1) * foldSize - 1;
        const ft = simulateSegment(bars, d.ind, hyp, s, e);
        const fsStats = computeStats(ft, 20265000 + f);
        if (fsStats.netPnl > 0 && fsStats.trades >= 5) wfPos++;
        wfFolds.push({
          fold: f + 1,
          fromIso: new Date(bars[s].ts).toISOString().slice(0, 10),
          toIso: new Date(bars[e].ts).toISOString().slice(0, 10),
          trades: fsStats.trades,
          netPnl: fsStats.netPnl,
          pf: fsStats.pf,
          expectancy: fsStats.expectancy,
        });
      }

      // 16-block vector for Bailey-Lopez de Prado CSCV PBO
      const blockSize = Math.floor(bars.length / 16);
      const bVec = new Array(16).fill(0);
      for (let b = 0; b < 16; b++) {
        const bStart = bars[b * blockSize].ts;
        const bEnd = b === 15 ? bars[bars.length - 1].ts : bars[(b + 1) * blockSize - 1].ts;
        let sum = 0;
        for (const t of fullTrades) if (t.entryTs >= bStart && t.entryTs <= bEnd) sum += t.netPnl;
        bVec[b] = sum;
      }
      blockPerf16ByTrial.push(bVec);

      const dsr = calcDsr(oosStats.sharpePerTrade, oosStats.trades, oosStats.skew, oosStats.kurt, 31);

      allTrials.push({
        hypothesis: hyp.id,
        timeframe: tf,
        is: isStats,
        oos: oosStats,
        full6Yr: fullStats,
        walkForward5Fold: {
          positiveFolds: wfPos,
          totalFolds: 5,
          folds: wfFolds,
        },
        oosByYear: groupBreakdown(oosTrades, t => String(t.yr)),
        fullByYear: groupBreakdown(fullTrades, t => String(t.yr)),
        oosByRegime: groupBreakdown(oosTrades, t => t.regime),
        oosByVol: groupBreakdown(oosTrades, t => t.volBucket),
        oosBySession: groupBreakdown(oosTrades, t => t.sess),
        multipleTesting: {
          totalTrialsN: 31,
          rawP: oosStats.pValue,
          bonferroniP: Number(Math.min(1, oosStats.pValue * 31).toFixed(6)),
          bhFdrQ: null, // populated below
          deflatedSharpeDSR: dsr,
        },
        verdict: null,
      });
    }
  }

  // BH-FDR q-value across N = 31 trials
  const indexed = allTrials.map((t, i) => ({ i, p: t.multipleTesting.rawP })).sort((a, b) => a.p - b.p);
  const N = indexed.length;
  const qVals = new Array(N);
  let minQ = 1;
  for (let rank = N; rank >= 1; rank--) {
    const rawQ = (indexed[rank - 1].p * N) / rank;
    minQ = Math.min(minQ, rawQ);
    qVals[indexed[rank - 1].i] = Number(minQ.toFixed(6));
  }

  const pboResult = computeCscvPbo(blockPerf16ByTrial);

  let strictPass = 0, exploratoryWeak = 0, rejected = 0;
  for (let i = 0; i < allTrials.length; i++) {
    const t = allTrials[i];
    t.multipleTesting.bhFdrQ = qVals[i];
    const passStrict =
      t.oos.trades >= 100 &&
      t.oos.netPnl > 0 &&
      t.oos.pf >= 1.25 &&
      t.oos.bootCiLow > 0 &&
      t.walkForward5Fold.positiveFolds >= 4 &&
      t.multipleTesting.deflatedSharpeDSR >= 0.95 &&
      t.multipleTesting.bhFdrQ <= 0.05 &&
      pboResult.pboPct <= 25;

    if (passStrict) {
      t.verdict = 'STRICT_STATISTICAL_PASS_READY_FOR_SHADOW';
      strictPass++;
    } else if (t.oos.netPnl > 0 && t.oos.pf >= 1.05 && t.walkForward5Fold.positiveFolds >= 3 && t.oos.trades >= 30) {
      t.verdict = 'EXPLORATORY_WEAK_NOT_CERTIFIED';
      exploratoryWeak++;
    } else {
      t.verdict = 'REJECTED_INSUFFICIENT_EDGE';
      rejected++;
    }
  }

  // Top candidates stress & Monte Carlo (5,000 paths)
  const rankedOos = [...allTrials].sort((a, b) => b.oos.netPnl - a.oos.netPnl);
  const topTrialMeta = rankedOos[0];
  const topBundle = trialFullTradesMap.get(`${topTrialMeta.hypothesis}__${topTrialMeta.timeframe}`);
  const costSweep = [];
  for (const extraSp of [0, 0.3, 0.6, 1.0]) {
    const swTrades = simulateSegment(topBundle.d.bars, topBundle.d.ind, topBundle.hyp, topBundle.d.oosStartIdx, topBundle.d.bars.length - 1, { extraSpreadUsd: extraSp });
    const swStats = computeStats(swTrades, 20269999);
    costSweep.push({
      extraSpreadUsd: extraSp,
      effectiveSpreadNote: extraSp === 0 ? 'Historical Bid/Ask exact' : `Historical Bid/Ask + $${extraSp.toFixed(2)}`,
      trades: swStats.trades,
      netPnl: swStats.netPnl,
      pf: swStats.pf,
      expectancy: swStats.expectancy,
    });
  }
  const mcTop5000 = monteCarlo(topBundle.oosTrades, 5000, 20262006);
  const h2H1Bundle = trialFullTradesMap.get('H2_EMA20_50_SL20_TP40_RETEST__H1');
  const mcH2H15000 = monteCarlo(h2H1Bundle.oosTrades, 5000, 20261243);

  // Compare side-by-side against OLD Phase 7 (1-year Bid CSV)
  const p7 = JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, 'phase7_continuous_research.json'), 'utf8'));
  const oldVsNewComparison = allTrials.map(nT => {
    const oldT = p7.allTrials.find(o => o.hypothesis === nT.hypothesis && o.timeframe === nT.timeframe);
    return {
      hypothesis: nT.hypothesis,
      timeframe: nT.timeframe,
      old1YrBid: oldT ? {
        isTrades: oldT.is.trades, oosTrades: oldT.oos.trades, oosNetPnl: oldT.oos.netPnl,
        oosPf: oldT.oos.pf, wf: `${oldT.walkForward5Fold.positiveFolds}/5`,
        dsr: oldT.multipleTesting.deflatedSharpeDSR, bhFdrQ: oldT.multipleTesting.bhFdrQ, verdict: oldT.verdict,
      } : null,
      new6YrBidAsk: {
        isTrades: nT.is.trades, oosTrades: nT.oos.trades, fullTrades: nT.full6Yr.trades,
        oosNetPnl: nT.oos.netPnl, oosPf: nT.oos.pf, oosExpectancy: nT.oos.expectancy,
        bootCiLow: nT.oos.bootCiLow, bootCiHigh: nT.oos.bootCiHigh,
        wf: `${nT.walkForward5Fold.positiveFolds}/5`,
        dsr: nT.multipleTesting.deflatedSharpeDSR, bhFdrQ: nT.multipleTesting.bhFdrQ,
        avgEntrySpreadUsd: nT.oos.avgEntrySpreadUsd,
        verdict: nT.verdict,
      },
    };
  });

  const output = {
    reportId: 'CLOSURE-QUANT-31-REVALIDATION-6YR-20261228',
    generatedAt: new Date().toISOString(),
    dataProvenance: {
      source: 'Dukascopy XAUUSD Spot 6-Year M1 Bid+Ask Archive (2020-01-01..2025-12-09 UTC)',
      executionModel: 'True Historical Per-Bar Bid/Ask Execution (BUY @ Ask+slip/2, SELL @ Bid-slip/2) + $0.15/oz round-trip slippage at 12 oz (0.12 lots)',
      h4PolicyApplied: 'COMPLETE_240M + ROLLOVER_EXPECTED_180M (8,721 bars); excluded 597 WEEKEND_BOUNDARY_PARTIAL & 187 HOLIDAY_OR_PARTIAL',
      futuresMixed: false,
      demoMixed: false,
    },
    strictSplitIntegrity: {
      inSampleWindowUtc: '2020-01-01..2023-12-31',
      embargoWindowUtc: '2024-01-01..2024-01-07 (7 days)',
      outOfSampleWindowUtc: '2024-01-08..2025-12-09',
      perTimeframe: splitSummary,
    },
    acceptanceCriteria: {
      oosTradesMin: 100, oosNetPnlGt: 0, oosPfMin: 1.25, bootCiLowGt: 0,
      wfPositiveFoldsMin: '4/5', dsrMin: 0.95, bhFdrQMax: 0.05, cscvPboPctMax: 25,
    },
    summary: {
      totalTrialsTested: allTrials.length,
      strictPassCount: strictPass,
      exploratoryWeakCount: exploratoryWeak,
      rejectedCount: rejected,
      cscv16BlockPbo: pboResult,
      topOosByNetPnl: {
        hypothesis: topTrialMeta.hypothesis,
        timeframe: topTrialMeta.timeframe,
        oosTrades: topTrialMeta.oos.trades,
        oosNetPnl: topTrialMeta.oos.netPnl,
        oosPf: topTrialMeta.oos.pf,
        boot95CI: [topTrialMeta.oos.bootCiLow, topTrialMeta.oos.bootCiHigh],
        dsr: topTrialMeta.multipleTesting.deflatedSharpeDSR,
        bhFdrQ: topTrialMeta.multipleTesting.bhFdrQ,
        verdict: topTrialMeta.verdict,
      },
      overallConclusion: strictPass > 0
        ? `${strictPass}/31 candidate(s) passed strict 6-year multi-testing gate (subject to independent audit)`
        : 'NO_STATISTICALLY_SIGNIFICANT_REPRODUCIBLE_EDGE_AFTER_6YR_BID_ASK_COSTS_AND_MULTIPLE_TESTING',
    },
    topCandidateCostStress: costSweep,
    topCandidateMonteCarlo5000: mcTop5000,
    h2Sl20Tp40H1MonteCarlo5000: mcH2H15000,
    oldVsNew31Comparison: oldVsNewComparison,
    allTrials,
  };

  const outPath = path.join(EVIDENCE_DIR, 'closure_quant_31_revalidation.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  const outHash = sha256File(outPath);
  console.log('SAVED:', outPath, 'SHA256:', outHash);
  console.log('SUMMARY:', JSON.stringify(output.summary, null, 2));
  console.log('TOP 5 BY OOS PF (with >= 30 trades):');
  console.log(rankedOos.filter(t => t.oos.trades >= 30).slice(0, 5).map(t => ({
    hyp: t.hypothesis, tf: t.timeframe, isTr: t.is.trades, oosTr: t.oos.trades,
    oosNet: t.oos.netPnl, pf: t.oos.pf, ci: [t.oos.bootCiLow, t.oos.bootCiHigh],
    wf: `${t.walkForward5Fold.positiveFolds}/5`, dsr: t.multipleTesting.deflatedSharpeDSR,
    fdr: t.multipleTesting.bhFdrQ, verdict: t.verdict,
  })));
}

main();
