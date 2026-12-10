import crypto from 'crypto';
import { db } from '../../server/db.ts';
import {
  appendEmp006AuditLog,
  ensureEmp006Database,
  getActiveAlgorithmParams,
  sha256Hex,
} from './db.ts';
import type {
  Emp006AlgorithmParams,
  Emp006Candle,
  Emp006DatasetRecord,
  Emp006EventCategory,
  Emp006EventState,
  Emp006LevelType,
  Emp006LiquidityEvent,
  Emp006LiquidityLevel,
  Emp006StateTransition,
} from './types.ts';

const ISO_WEEK_MS = 7 * 24 * 3600 * 1000;

function getIsoWeekKey(tsMs: number): string {
  const d = new Date(tsMs);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const weekNum = Math.floor((tsMs - yearStart) / ISO_WEEK_MS);
  return `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

function roundPrice(v: number, decimals = 2): number {
  return Number(v.toFixed(decimals));
}

export function computeEpsilonForEqualLevels(atr: number, params: Emp006AlgorithmParams): number {
  return roundPrice(
    Math.min(params.equalLevels.epsilonCapPrice, Math.max(params.tickSize, params.equalLevels.alphaAtr * atr)),
    4
  );
}

export function detectLiquidityReferenceLevels(
  dataset: Emp006DatasetRecord,
  customParams?: Emp006AlgorithmParams
): Emp006LiquidityLevel[] {
  const params = customParams ?? getActiveAlgorithmParams();
  const candles = dataset.candles;
  if (candles.length < 10) return [];

  const expiryBars =
    dataset.timeframe === 'M15'
      ? params.events.levelExpiryBarsM15
      : dataset.timeframe === 'H1'
      ? params.events.levelExpiryBarsH1
      : params.events.levelExpiryBarsH4;

  const levels: Emp006LiquidityLevel[] = [];
  const L = params.swing.leftWindowBars;
  const R = params.swing.rightWindowBars;

  const swingHighs: Emp006LiquidityLevel[] = [];
  const swingLows: Emp006LiquidityLevel[] = [];

  // 1. Causal Swing Highs & Swing Lows + BSL / SSL
  for (let i = L; i < candles.length - R; i++) {
    const c = candles[i];
    let isSwingHigh = true;
    let isSwingLow = true;
    for (let k = i - L; k <= i + R; k++) {
      if (k === i) continue;
      if (candles[k].high >= c.high) isSwingHigh = false;
      if (candles[k].low <= c.low) isSwingLow = false;
    }

    const confirmIdx = i + R;
    const availIdx = params.swing.causalDelayStrict ? confirmIdx : i;
    const confirmCandle = candles[confirmIdx];

    if (isSwingHigh) {
      const shId = `LVL-${dataset.datasetId}-SH-${i}`;
      const sh: Emp006LiquidityLevel = {
        levelId: shId,
        datasetId: dataset.datasetId,
        timeframe: dataset.timeframe,
        levelType: 'SWING_HIGH',
        side: 'BUY_SIDE',
        scope: 'INTERNAL',
        price: roundPrice(c.high),
        zoneLow: roundPrice(c.high - params.tickSize * 5),
        zoneHigh: roundPrice(c.high + params.tickSize * 5),
        epsilonUsed: params.tickSize * 5,
        touchCount: 1,
        testCount: 0,
        originReferenceIds: [shId],
        creationBarIndex: i,
        confirmationBarIndex: confirmIdx,
        availabilityBarIndex: availIdx,
        creationTimeIso: c.utcIso,
        confirmationTimeIso: confirmCandle.utcIso,
        availabilityTimeIso: candles[availIdx].utcIso,
        expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
        status: 'ACTIVE',
        ageBars: candles.length - 1 - availIdx,
        sessionTag: c.session,
        modelVersion: params.versionId,
        notes: `Causal Swing High (${L}/${R}); available strictly at bar ${availIdx}`,
      };
      swingHighs.push(sh);
      levels.push(sh);

      const bslId = `LVL-${dataset.datasetId}-BSL-${i}`;
      levels.push({
        ...sh,
        levelId: bslId,
        levelType: 'BSL',
        side: 'BUY_SIDE',
        originReferenceIds: [shId],
        notes: `Buy-Side Liquidity pool above Swing High #${i}`,
      });
    }

    if (isSwingLow) {
      const slId = `LVL-${dataset.datasetId}-SL-${i}`;
      const sl: Emp006LiquidityLevel = {
        levelId: slId,
        datasetId: dataset.datasetId,
        timeframe: dataset.timeframe,
        levelType: 'SWING_LOW',
        side: 'SELL_SIDE',
        scope: 'INTERNAL',
        price: roundPrice(c.low),
        zoneLow: roundPrice(c.low - params.tickSize * 5),
        zoneHigh: roundPrice(c.low + params.tickSize * 5),
        epsilonUsed: params.tickSize * 5,
        touchCount: 1,
        testCount: 0,
        originReferenceIds: [slId],
        creationBarIndex: i,
        confirmationBarIndex: confirmIdx,
        availabilityBarIndex: availIdx,
        creationTimeIso: c.utcIso,
        confirmationTimeIso: confirmCandle.utcIso,
        availabilityTimeIso: candles[availIdx].utcIso,
        expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
        status: 'ACTIVE',
        ageBars: candles.length - 1 - availIdx,
        sessionTag: c.session,
        modelVersion: params.versionId,
        notes: `Causal Swing Low (${L}/${R}); available strictly at bar ${availIdx}`,
      };
      swingLows.push(sl);
      levels.push(sl);

      const sslId = `LVL-${dataset.datasetId}-SSL-${i}`;
      levels.push({
        ...sl,
        levelId: sslId,
        levelType: 'SSL',
        side: 'SELL_SIDE',
        originReferenceIds: [slId],
        notes: `Sell-Side Liquidity pool below Swing Low #${i}`,
      });
    }
  }

  // 2. Equal Highs (EQH) & Equal Lows (EQL) with dispersion D <= epsilon
  const usedHighPairs = new Set<string>();
  for (let a = 0; a < swingHighs.length; a++) {
    for (let b = a + 1; b < swingHighs.length; b++) {
      const s1 = swingHighs[a];
      const s2 = swingHighs[b];
      if (s2.creationBarIndex - s1.creationBarIndex > params.equalLevels.clusterWindowBars) continue;
      const atrRef = candles[s2.confirmationBarIndex]?.atr || 1;
      const eps = computeEpsilonForEqualLevels(atrRef, params);
      const dispersion = Math.abs(s1.price - s2.price);
      if (dispersion <= eps) {
        const pairKey = `${s1.levelId}|${s2.levelId}`;
        if (usedHighPairs.has(pairKey)) continue;
        usedHighPairs.add(pairKey);
        const availIdx = Math.max(s1.availabilityBarIndex, s2.availabilityBarIndex);
        levels.push({
          levelId: `LVL-${dataset.datasetId}-EQH-${s1.creationBarIndex}-${s2.creationBarIndex}`,
          datasetId: dataset.datasetId,
          timeframe: dataset.timeframe,
          levelType: 'EQH',
          side: 'BUY_SIDE',
          scope: 'EXTERNAL',
          price: roundPrice((s1.price + s2.price) / 2),
          zoneLow: roundPrice(Math.min(s1.price, s2.price)),
          zoneHigh: roundPrice(Math.max(s1.price, s2.price)),
          epsilonUsed: eps,
          touchCount: 2,
          testCount: 0,
          originReferenceIds: [s1.levelId, s2.levelId],
          creationBarIndex: s1.creationBarIndex,
          confirmationBarIndex: availIdx,
          availabilityBarIndex: availIdx,
          creationTimeIso: s1.creationTimeIso,
          confirmationTimeIso: candles[availIdx].utcIso,
          availabilityTimeIso: candles[availIdx].utcIso,
          expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
          status: 'ACTIVE',
          ageBars: candles.length - 1 - availIdx,
          sessionTag: candles[availIdx].session,
          modelVersion: params.versionId,
          notes: `Equal Highs cluster (D=${roundPrice(dispersion, 3)} <= eps=${eps})`,
        });
      }
    }
  }

  const usedLowPairs = new Set<string>();
  for (let a = 0; a < swingLows.length; a++) {
    for (let b = a + 1; b < swingLows.length; b++) {
      const s1 = swingLows[a];
      const s2 = swingLows[b];
      if (s2.creationBarIndex - s1.creationBarIndex > params.equalLevels.clusterWindowBars) continue;
      const atrRef = candles[s2.confirmationBarIndex]?.atr || 1;
      const eps = computeEpsilonForEqualLevels(atrRef, params);
      const dispersion = Math.abs(s1.price - s2.price);
      if (dispersion <= eps) {
        const pairKey = `${s1.levelId}|${s2.levelId}`;
        if (usedLowPairs.has(pairKey)) continue;
        usedLowPairs.add(pairKey);
        const availIdx = Math.max(s1.availabilityBarIndex, s2.availabilityBarIndex);
        levels.push({
          levelId: `LVL-${dataset.datasetId}-EQL-${s1.creationBarIndex}-${s2.creationBarIndex}`,
          datasetId: dataset.datasetId,
          timeframe: dataset.timeframe,
          levelType: 'EQL',
          side: 'SELL_SIDE',
          scope: 'EXTERNAL',
          price: roundPrice((s1.price + s2.price) / 2),
          zoneLow: roundPrice(Math.min(s1.price, s2.price)),
          zoneHigh: roundPrice(Math.max(s1.price, s2.price)),
          epsilonUsed: eps,
          touchCount: 2,
          testCount: 0,
          originReferenceIds: [s1.levelId, s2.levelId],
          creationBarIndex: s1.creationBarIndex,
          confirmationBarIndex: availIdx,
          availabilityBarIndex: availIdx,
          creationTimeIso: s1.creationTimeIso,
          confirmationTimeIso: candles[availIdx].utcIso,
          availabilityTimeIso: candles[availIdx].utcIso,
          expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
          status: 'ACTIVE',
          ageBars: candles.length - 1 - availIdx,
          sessionTag: candles[availIdx].session,
          modelVersion: params.versionId,
          notes: `Equal Lows cluster (D=${roundPrice(dispersion, 3)} <= eps=${eps})`,
        });
      }
    }
  }

  // 3. PDH / PDL, PWH / PWL, Session High / Low (Available strictly AFTER prior bucket closes)
  const dayBuckets = new Map<string, Emp006Candle[]>();
  const weekBuckets = new Map<string, Emp006Candle[]>();
  const sessionBuckets: Array<{ key: string; session: string; bars: Emp006Candle[] }> = [];

  for (const c of candles) {
    if (!dayBuckets.has(c.nyDate)) dayBuckets.set(c.nyDate, []);
    dayBuckets.get(c.nyDate)!.push(c);

    const wk = getIsoWeekKey(c.tsMs);
    if (!weekBuckets.has(wk)) weekBuckets.set(wk, []);
    weekBuckets.get(wk)!.push(c);

    const sessKey = `${c.nyDate}_${c.session}`;
    const lastSess = sessionBuckets[sessionBuckets.length - 1];
    if (!lastSess || lastSess.key !== sessKey) {
      sessionBuckets.push({ key: sessKey, session: c.session, bars: [c] });
    } else {
      lastSess.bars.push(c);
    }
  }

  const dayEntries = Array.from(dayBuckets.entries());
  for (let d = 0; d < dayEntries.length - 1; d++) {
    const [dayKey, dayBars] = dayEntries[d];
    const nextDayFirstBar = dayEntries[d + 1][1][0];
    const availIdx = nextDayFirstBar.index;
    const highBar = dayBars.reduce((best, cur) => (cur.high > best.high ? cur : best), dayBars[0]);
    const lowBar = dayBars.reduce((best, cur) => (cur.low < best.low ? cur : best), dayBars[0]);

    levels.push({
      levelId: `LVL-${dataset.datasetId}-PDH-${dayKey}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'PDH',
      side: 'BUY_SIDE',
      scope: 'EXTERNAL',
      price: roundPrice(highBar.high),
      zoneLow: roundPrice(highBar.high - 0.1),
      zoneHigh: roundPrice(highBar.high + 0.1),
      epsilonUsed: 0.1,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`DAY-${dayKey}`],
      creationBarIndex: highBar.index,
      confirmationBarIndex: availIdx,
      availabilityBarIndex: availIdx,
      creationTimeIso: highBar.utcIso,
      confirmationTimeIso: nextDayFirstBar.utcIso,
      availabilityTimeIso: nextDayFirstBar.utcIso,
      expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
      status: 'ACTIVE',
      ageBars: candles.length - 1 - availIdx,
      sessionTag: 'NY_DAILY',
      modelVersion: params.versionId,
      notes: `Previous Day High (${dayKey}); available strictly at next day open bar ${availIdx}`,
    });

    levels.push({
      levelId: `LVL-${dataset.datasetId}-PDL-${dayKey}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'PDL',
      side: 'SELL_SIDE',
      scope: 'EXTERNAL',
      price: roundPrice(lowBar.low),
      zoneLow: roundPrice(lowBar.low - 0.1),
      zoneHigh: roundPrice(lowBar.low + 0.1),
      epsilonUsed: 0.1,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`DAY-${dayKey}`],
      creationBarIndex: lowBar.index,
      confirmationBarIndex: availIdx,
      availabilityBarIndex: availIdx,
      creationTimeIso: lowBar.utcIso,
      confirmationTimeIso: nextDayFirstBar.utcIso,
      availabilityTimeIso: nextDayFirstBar.utcIso,
      expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
      status: 'ACTIVE',
      ageBars: candles.length - 1 - availIdx,
      sessionTag: 'NY_DAILY',
      modelVersion: params.versionId,
      notes: `Previous Day Low (${dayKey}); available strictly at next day open bar ${availIdx}`,
    });
  }

  const weekEntries = Array.from(weekBuckets.entries());
  for (let w = 0; w < weekEntries.length - 1; w++) {
    const [wkKey, wkBars] = weekEntries[w];
    const nextWkFirstBar = weekEntries[w + 1][1][0];
    const availIdx = nextWkFirstBar.index;
    const highBar = wkBars.reduce((best, cur) => (cur.high > best.high ? cur : best), wkBars[0]);
    const lowBar = wkBars.reduce((best, cur) => (cur.low < best.low ? cur : best), wkBars[0]);

    levels.push({
      levelId: `LVL-${dataset.datasetId}-PWH-${wkKey}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'PWH',
      side: 'BUY_SIDE',
      scope: 'EXTERNAL',
      price: roundPrice(highBar.high),
      zoneLow: roundPrice(highBar.high - 0.15),
      zoneHigh: roundPrice(highBar.high + 0.15),
      epsilonUsed: 0.15,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`WEEK-${wkKey}`],
      creationBarIndex: highBar.index,
      confirmationBarIndex: availIdx,
      availabilityBarIndex: availIdx,
      creationTimeIso: highBar.utcIso,
      confirmationTimeIso: nextWkFirstBar.utcIso,
      availabilityTimeIso: nextWkFirstBar.utcIso,
      expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars * 2),
      status: 'ACTIVE',
      ageBars: candles.length - 1 - availIdx,
      sessionTag: 'WEEKLY',
      modelVersion: params.versionId,
      notes: `Previous Week High (${wkKey}); available strictly after weekly close`,
    });

    levels.push({
      levelId: `LVL-${dataset.datasetId}-PWL-${wkKey}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'PWL',
      side: 'SELL_SIDE',
      scope: 'EXTERNAL',
      price: roundPrice(lowBar.low),
      zoneLow: roundPrice(lowBar.low - 0.15),
      zoneHigh: roundPrice(lowBar.low + 0.15),
      epsilonUsed: 0.15,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`WEEK-${wkKey}`],
      creationBarIndex: lowBar.index,
      confirmationBarIndex: availIdx,
      availabilityBarIndex: availIdx,
      creationTimeIso: lowBar.utcIso,
      confirmationTimeIso: nextWkFirstBar.utcIso,
      availabilityTimeIso: nextWkFirstBar.utcIso,
      expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars * 2),
      status: 'ACTIVE',
      ageBars: candles.length - 1 - availIdx,
      sessionTag: 'WEEKLY',
      modelVersion: params.versionId,
      notes: `Previous Week Low (${wkKey}); available strictly after weekly close`,
    });
  }

  for (let s = 0; s < sessionBuckets.length - 1; s++) {
    const curSess = sessionBuckets[s];
    if (curSess.bars.length < 2) continue;
    const nextFirst = sessionBuckets[s + 1].bars[0];
    const availIdx = nextFirst.index;
    const highBar = curSess.bars.reduce((b, c) => (c.high > b.high ? c : b), curSess.bars[0]);
    const lowBar = curSess.bars.reduce((b, c) => (c.low < b.low ? c : b), curSess.bars[0]);

    levels.push({
      levelId: `LVL-${dataset.datasetId}-SESSH-${s}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'SESSION_HIGH',
      side: 'BUY_SIDE',
      scope: 'INTERNAL',
      price: roundPrice(highBar.high),
      zoneLow: roundPrice(highBar.high - 0.08),
      zoneHigh: roundPrice(highBar.high + 0.08),
      epsilonUsed: 0.08,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`SESS-${curSess.key}`],
      creationBarIndex: highBar.index,
      confirmationBarIndex: availIdx,
      availabilityBarIndex: availIdx,
      creationTimeIso: highBar.utcIso,
      confirmationTimeIso: nextFirst.utcIso,
      availabilityTimeIso: nextFirst.utcIso,
      expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
      status: 'ACTIVE',
      ageBars: candles.length - 1 - availIdx,
      sessionTag: curSess.session,
      modelVersion: params.versionId,
      notes: `${curSess.session} Session High (${curSess.key})`,
    });

    levels.push({
      levelId: `LVL-${dataset.datasetId}-SESSL-${s}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'SESSION_LOW',
      side: 'SELL_SIDE',
      scope: 'INTERNAL',
      price: roundPrice(lowBar.low),
      zoneLow: roundPrice(lowBar.low - 0.08),
      zoneHigh: roundPrice(lowBar.low + 0.08),
      epsilonUsed: 0.08,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`SESS-${curSess.key}`],
      creationBarIndex: lowBar.index,
      confirmationBarIndex: availIdx,
      availabilityBarIndex: availIdx,
      creationTimeIso: lowBar.utcIso,
      confirmationTimeIso: nextFirst.utcIso,
      availabilityTimeIso: nextFirst.utcIso,
      expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
      status: 'ACTIVE',
      ageBars: candles.length - 1 - availIdx,
      sessionTag: curSess.session,
      modelVersion: params.versionId,
      notes: `${curSess.session} Session Low (${curSess.key})`,
    });
  }

  // 4. Range High / Low / Midpoint & Internal vs External classification
  const rangeLookback = Math.min(40, Math.max(16, Math.floor(candles.length / 2)));
  const rangeAnchorIdx = rangeLookback - 1;
  const anchorSlice = candles.slice(0, rangeAnchorIdx + 1);
  const rHighBar = anchorSlice.reduce((b, c) => (c.high > b.high ? c : b), anchorSlice[0]);
  const rLowBar = anchorSlice.reduce((b, c) => (c.low < b.low ? c : b), anchorSlice[0]);
  const rMid = roundPrice((rHighBar.high + rLowBar.low) / 2);

  levels.push(
    {
      levelId: `LVL-${dataset.datasetId}-RANGEH-${rangeAnchorIdx}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'RANGE_HIGH',
      side: 'BUY_SIDE',
      scope: 'EXTERNAL',
      price: roundPrice(rHighBar.high),
      zoneLow: roundPrice(rHighBar.high - 0.1),
      zoneHigh: roundPrice(rHighBar.high + 0.1),
      epsilonUsed: 0.1,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`RANGE-0-${rangeAnchorIdx}`],
      creationBarIndex: rHighBar.index,
      confirmationBarIndex: rangeAnchorIdx,
      availabilityBarIndex: rangeAnchorIdx,
      creationTimeIso: rHighBar.utcIso,
      confirmationTimeIso: candles[rangeAnchorIdx].utcIso,
      availabilityTimeIso: candles[rangeAnchorIdx].utcIso,
      expiryBarIndex: candles.length - 1,
      status: 'ACTIVE',
      ageBars: candles.length - 1 - rangeAnchorIdx,
      sessionTag: candles[rangeAnchorIdx].session,
      modelVersion: params.versionId,
      notes: `Structural Range High (bars 0..${rangeAnchorIdx})`,
    },
    {
      levelId: `LVL-${dataset.datasetId}-RANGEL-${rangeAnchorIdx}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'RANGE_LOW',
      side: 'SELL_SIDE',
      scope: 'EXTERNAL',
      price: roundPrice(rLowBar.low),
      zoneLow: roundPrice(rLowBar.low - 0.1),
      zoneHigh: roundPrice(rLowBar.low + 0.1),
      epsilonUsed: 0.1,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`RANGE-0-${rangeAnchorIdx}`],
      creationBarIndex: rLowBar.index,
      confirmationBarIndex: rangeAnchorIdx,
      availabilityBarIndex: rangeAnchorIdx,
      creationTimeIso: rLowBar.utcIso,
      confirmationTimeIso: candles[rangeAnchorIdx].utcIso,
      availabilityTimeIso: candles[rangeAnchorIdx].utcIso,
      expiryBarIndex: candles.length - 1,
      status: 'ACTIVE',
      ageBars: candles.length - 1 - rangeAnchorIdx,
      sessionTag: candles[rangeAnchorIdx].session,
      modelVersion: params.versionId,
      notes: `Structural Range Low (bars 0..${rangeAnchorIdx})`,
    },
    {
      levelId: `LVL-${dataset.datasetId}-RANGEMID-${rangeAnchorIdx}`,
      datasetId: dataset.datasetId,
      timeframe: dataset.timeframe,
      levelType: 'RANGE_MIDPOINT',
      side: 'NEUTRAL',
      scope: 'RANGE',
      price: rMid,
      zoneLow: roundPrice(rMid - 0.1),
      zoneHigh: roundPrice(rMid + 0.1),
      epsilonUsed: 0.1,
      touchCount: 1,
      testCount: 0,
      originReferenceIds: [`LVL-${dataset.datasetId}-RANGEH-${rangeAnchorIdx}`, `LVL-${dataset.datasetId}-RANGEL-${rangeAnchorIdx}`],
      creationBarIndex: rangeAnchorIdx,
      confirmationBarIndex: rangeAnchorIdx,
      availabilityBarIndex: rangeAnchorIdx,
      creationTimeIso: candles[rangeAnchorIdx].utcIso,
      confirmationTimeIso: candles[rangeAnchorIdx].utcIso,
      availabilityTimeIso: candles[rangeAnchorIdx].utcIso,
      expiryBarIndex: candles.length - 1,
      status: 'ACTIVE',
      ageBars: candles.length - 1 - rangeAnchorIdx,
      sessionTag: candles[rangeAnchorIdx].session,
      modelVersion: params.versionId,
      notes: `Structural Range Midpoint Equilibrium (50%)`,
    }
  );

  // Classify swings clearly as INTERNAL_LIQUIDITY or EXTERNAL_LIQUIDITY markers
  for (const s of [...swingHighs, ...swingLows]) {
    const isExternal = s.price >= rHighBar.high - 0.25 || s.price <= rLowBar.low + 0.25;
    s.scope = isExternal ? 'EXTERNAL' : 'INTERNAL';
  }

  // 5. Zone Clustering while preserving >= 2 distinct originReferenceIds
  const activePool = levels.filter(
    (lv) => lv.side !== 'NEUTRAL' && lv.levelType !== 'SWING_HIGH' && lv.levelType !== 'SWING_LOW'
  );
  const clustered: Emp006LiquidityLevel[] = [];
  const consumed = new Set<string>();
  const sortedByPrice = [...activePool].sort((a, b) => a.price - b.price);

  for (let i = 0; i < sortedByPrice.length; i++) {
    const seed = sortedByPrice[i];
    if (consumed.has(seed.levelId)) continue;
    const atrHere = candles[seed.availabilityBarIndex]?.atr || 1;
    const mergeWidth = params.zones.mergeMultiplierAtr * atrHere;
    const group = [seed];
    for (let j = i + 1; j < sortedByPrice.length; j++) {
      const cand = sortedByPrice[j];
      if (cand.side !== seed.side) continue;
      if (Math.abs(cand.price - seed.price) <= mergeWidth) {
        group.push(cand);
        consumed.add(cand.levelId);
      }
    }
    if (group.length >= 2) {
      consumed.add(seed.levelId);
      const originIds = Array.from(new Set(group.flatMap((g) => g.originReferenceIds)));
      const availIdx = Math.max(...group.map((g) => g.availabilityBarIndex));
      const zoneLow = roundPrice(Math.min(...group.map((g) => g.zoneLow)));
      const zoneHigh = roundPrice(Math.max(...group.map((g) => g.zoneHigh)));
      clustered.push({
        levelId: `LVL-${dataset.datasetId}-CLUSTER-${clustered.length + 1}`,
        datasetId: dataset.datasetId,
        timeframe: dataset.timeframe,
        levelType: 'CLUSTER_ZONE',
        side: seed.side,
        scope: group.some((g) => g.scope === 'EXTERNAL') ? 'EXTERNAL' : 'INTERNAL',
        price: roundPrice((zoneLow + zoneHigh) / 2),
        zoneLow,
        zoneHigh,
        epsilonUsed: roundPrice(mergeWidth, 4),
        touchCount: group.reduce((s, g) => s + g.touchCount, 0),
        testCount: 0,
        originReferenceIds: originIds,
        creationBarIndex: Math.min(...group.map((g) => g.creationBarIndex)),
        confirmationBarIndex: availIdx,
        availabilityBarIndex: availIdx,
        creationTimeIso: candles[Math.min(...group.map((g) => g.creationBarIndex))].utcIso,
        confirmationTimeIso: candles[availIdx].utcIso,
        availabilityTimeIso: candles[availIdx].utcIso,
        expiryBarIndex: Math.min(candles.length - 1, availIdx + expiryBars),
        status: 'ACTIVE',
        ageBars: candles.length - 1 - availIdx,
        sessionTag: candles[availIdx].session,
        modelVersion: params.versionId,
        notes: `Merged Liquidity Zone Cluster (${originIds.length} origin references preserved)`,
      });
    }
  }

  return [...levels, ...clustered];
}

function makeTransition(
  eventId: string,
  fromState: Emp006EventState | null,
  toState: Emp006EventState,
  barIndex: number,
  timestampIso: string,
  reason: string,
  actorUid: string
): Emp006StateTransition {
  return {
    transitionId: `TR-${eventId}-${barIndex}-${toState}-${crypto.randomBytes(2).toString('hex')}`,
    eventId,
    fromState,
    toState,
    barIndex,
    timestampIso,
    reason,
    actorUid,
    createdAt: new Date().toISOString(),
  };
}

export function detectLiquidityEvents(
  dataset: Emp006DatasetRecord,
  levels: Emp006LiquidityLevel[],
  actorUid = 'EMP-006_ENGINE',
  customParams?: Emp006AlgorithmParams
): { updatedLevels: Emp006LiquidityLevel[]; events: Emp006LiquidityEvent[] } {
  const params = customParams ?? getActiveAlgorithmParams();
  const candles = dataset.candles;
  const clonedLevels: Emp006LiquidityLevel[] = levels.map((lv) => ({ ...lv }));
  const events: Emp006LiquidityEvent[] = [];

  // Consider actionable liquidity pools (exclude raw SWING_HIGH/LOW duplicates of BSL/SSL and RANGE_MIDPOINT)
  const targetLevels = clonedLevels.filter(
    (lv) => !['SWING_HIGH', 'SWING_LOW', 'RANGE_MIDPOINT', 'CLUSTER_ZONE'].includes(lv.levelType)
  );

  const sweepCountsPerLevel = new Map<string, number>();

  for (const lv of targetLevels) {
    let active = true;
    const startBar = lv.availabilityBarIndex + 1;
    const endBar = Math.min(candles.length - 1, lv.expiryBarIndex);

    for (let i = startBar; i <= endBar && active; i++) {
      const c = candles[i];
      const atr = Math.max(c.atr, params.tickSize);

      if (i >= lv.expiryBarIndex && lv.status === 'ACTIVE') {
        lv.status = 'EXPIRED';
        active = false;
        break;
      }

      const bslDepth = lv.side === 'BUY_SIDE' ? Math.max(0, roundPrice(c.high - lv.price, 4)) : 0;
      const sslDepth = lv.side === 'SELL_SIDE' ? Math.max(0, roundPrice(lv.price - c.low, 4)) : 0;
      const sweepDepth = lv.side === 'BUY_SIDE' ? bslDepth : sslDepth;
      const normDepth = roundPrice(sweepDepth / atr, 4);

      if (sweepDepth < params.events.minSweepDepthAtr * atr) {
        continue;
      }

      lv.testCount += 1;
      const priorSweeps = sweepCountsPerLevel.get(lv.levelId) || 0;

      // Single-bar ambiguity check: did the candle breach BOTH above & below extreme bounds or violate causality?
      const sweptUpper = c.high > lv.price + params.events.minSweepDepthAtr * atr;
      const deepReverseLower = lv.side === 'BUY_SIDE' && c.low < lv.price - 2.2 * atr && c.close > lv.price;
      const deepReverseUpper = lv.side === 'SELL_SIDE' && c.high > lv.price + 2.2 * atr && c.close < lv.price;
      const intrabarAmbiguous = Boolean((sweptUpper && deepReverseLower) || deepReverseUpper);

      const evtId = `E6EVT-${dataset.datasetId}-${lv.levelId.split('-').slice(-2).join('-')}-${i}`;
      const transitions: Emp006StateTransition[] = [
        makeTransition(evtId, null, 'OBSERVED', i, c.utcIso, `Price interacted with ${lv.levelType} @ ${lv.price} (depth=${sweepDepth}, ${normDepth} ATR)`, actorUid),
      ];

      if (intrabarAmbiguous) {
        transitions.push(
          makeTransition(evtId, 'OBSERVED', 'UNVERIFIABLE', i, c.utcIso, 'INTRABAR_AMBIGUOUS: conflicting extreme extensions within single OHLC bar without tick sequence', actorUid)
        );
        events.push({
          eventId: evtId,
          datasetId: dataset.datasetId,
          timeframe: dataset.timeframe,
          levelId: lv.levelId,
          levelType: lv.levelType,
          levelPrice: lv.price,
          eventCategory: 'INTRABAR_AMBIGUOUS',
          direction: 'AMBIGUOUS',
          state: 'UNVERIFIABLE',
          triggerBarIndex: i,
          confirmationBarIndex: null,
          availabilityBarIndex: i,
          triggerTimeIso: c.utcIso,
          confirmationTimeIso: null,
          availabilityTimeIso: c.utcIso,
          bslDepth,
          sslDepth,
          sweepDepth,
          normalizedDepth: normDepth,
          atrAtEvent: atr,
          priceBasis: c.priceBasis,
          intrabarAmbiguous: true,
          ambiguityReason: 'Intra-bar order of highs/lows cannot be verified from OHLC bar alone',
          repeatCount: priorSweeps,
          overlapEventIds: [],
          heuristicQualityScore: 0,
          modelVersion: params.versionId,
          transitions,
        });
        continue;
      }

      const closeBeyondAtr =
        lv.side === 'BUY_SIDE'
          ? (c.close - lv.price) / atr
          : (lv.price - c.close) / atr;

      // Case A: Wick Sweep (closed back inside or minimal close beyond <= sweepMaxCloseBeyondLevelAtr)
      if (closeBeyondAtr <= params.events.sweepMaxCloseBeyondLevelAtr) {
        transitions.push(
          makeTransition(evtId, 'OBSERVED', 'CANDIDATE', i, c.utcIso, `Wick sweep candidate (closeBeyondAtr=${roundPrice(closeBeyondAtr, 3)})`, actorUid)
        );

        const nextBar = candles[i + 1];
        let finalState: Emp006EventState = 'CANDIDATE';
        let confirmBarIdx: number | null = i;
        let category: Emp006EventCategory = priorSweeps > 0 ? 'REPEATED_SWEEP' : 'SWEEP';

        if (nextBar) {
          const confirmReversed =
            lv.side === 'BUY_SIDE' ? nextBar.close < lv.price : nextBar.close > lv.price;
          const brokenOnNext =
            lv.side === 'BUY_SIDE'
              ? nextBar.close > lv.price + params.events.invalidateOnFullBodyCloseBeyondAtr * atr
              : nextBar.close < lv.price - params.events.invalidateOnFullBodyCloseBeyondAtr * atr;

          if (brokenOnNext) {
            finalState = 'INVALIDATED';
            confirmBarIdx = i + 1;
            transitions.push(
              makeTransition(evtId, 'CANDIDATE', 'INVALIDATED', i + 1, nextBar.utcIso, 'Follow-up bar closed beyond invalidation threshold', actorUid)
            );
          } else if (confirmReversed) {
            finalState = 'CONFIRMED';
            confirmBarIdx = i + 1;
            lv.status = 'SWEPT';
            transitions.push(
              makeTransition(evtId, 'CANDIDATE', 'CONFIRMED', i + 1, nextBar.utcIso, 'Confirmed rejection/reclaim inside reference level on next bar close', actorUid)
            );
          }
        }

        sweepCountsPerLevel.set(lv.levelId, priorSweeps + 1);
        const availIdx = confirmBarIdx ?? i;

        events.push({
          eventId: evtId,
          datasetId: dataset.datasetId,
          timeframe: dataset.timeframe,
          levelId: lv.levelId,
          levelType: lv.levelType,
          levelPrice: lv.price,
          eventCategory: category,
          direction: lv.side === 'BUY_SIDE' ? 'BEARISH_SWEEP' : 'BULLISH_SWEEP',
          state: finalState,
          triggerBarIndex: i,
          confirmationBarIndex: confirmBarIdx,
          availabilityBarIndex: availIdx,
          triggerTimeIso: c.utcIso,
          confirmationTimeIso: confirmBarIdx !== null ? candles[confirmBarIdx].utcIso : null,
          availabilityTimeIso: candles[availIdx].utcIso,
          bslDepth,
          sslDepth,
          sweepDepth,
          normalizedDepth: normDepth,
          atrAtEvent: atr,
          priceBasis: c.priceBasis,
          intrabarAmbiguous: false,
          ambiguityReason: null,
          repeatCount: priorSweeps + 1,
          overlapEventIds: [],
          heuristicQualityScore: roundPrice(Math.min(0.95, 0.4 + Math.min(normDepth, 1.5) * 0.25 + (finalState === 'CONFIRMED' ? 0.2 : 0)), 3),
          modelVersion: params.versionId,
          transitions,
        });

        if (lv.testCount >= params.events.maxTestsBeforeExhaustion) {
          lv.status = 'INVALIDATED';
          active = false;
        }
        continue;
      }

      // Case B: Apparent Breakout (strong close beyond level) -> distinguish BREAKOUT vs FAILED_BREAKOUT + RECLAIM
      if (closeBeyondAtr >= params.events.breakoutMinCloseBeyondLevelAtr) {
        transitions.push(
          makeTransition(evtId, 'OBSERVED', 'CANDIDATE', i, c.utcIso, `Body close beyond level (${roundPrice(closeBeyondAtr, 3)} ATR); evaluating continuation vs failed breakout`, actorUid)
        );

        let reclaimedWithinWindow = false;
        let reclaimBar = -1;
        const maxLook = Math.min(candles.length - 1, i + params.events.failedBreakoutMaxBars);
        for (let f = i + 1; f <= maxLook; f++) {
          const fc = candles[f];
          const backInside = lv.side === 'BUY_SIDE' ? fc.close < lv.price : fc.close > lv.price;
          if (backInside) {
            reclaimedWithinWindow = true;
            reclaimBar = f;
            break;
          }
        }

        if (reclaimedWithinWindow) {
          // STRICTLY FAILED_BREAKOUT (distinct from wick-only SWEEP)
          transitions.push(
            makeTransition(evtId, 'CANDIDATE', 'CONFIRMED', reclaimBar, candles[reclaimBar].utcIso, `FAILED_BREAKOUT confirmed via reclaim back inside level at bar ${reclaimBar}`, actorUid)
          );
          lv.status = 'SWEPT';
          events.push({
            eventId: evtId,
            datasetId: dataset.datasetId,
            timeframe: dataset.timeframe,
            levelId: lv.levelId,
            levelType: lv.levelType,
            levelPrice: lv.price,
            eventCategory: 'FAILED_BREAKOUT',
            direction: lv.side === 'BUY_SIDE' ? 'BEARISH_SWEEP' : 'BULLISH_SWEEP',
            state: 'CONFIRMED',
            triggerBarIndex: i,
            confirmationBarIndex: reclaimBar,
            availabilityBarIndex: reclaimBar,
            triggerTimeIso: c.utcIso,
            confirmationTimeIso: candles[reclaimBar].utcIso,
            availabilityTimeIso: candles[reclaimBar].utcIso,
            bslDepth,
            sslDepth,
            sweepDepth,
            normalizedDepth: normDepth,
            atrAtEvent: atr,
            priceBasis: c.priceBasis,
            intrabarAmbiguous: false,
            ambiguityReason: null,
            repeatCount: priorSweeps + 1,
            overlapEventIds: [],
            heuristicQualityScore: roundPrice(Math.min(0.95, 0.55 + Math.min(normDepth, 1.5) * 0.2), 3),
            modelVersion: params.versionId,
            transitions,
          });
          active = false;
          continue;
        }

        // Held outside -> Check BREAKOUT continuation
        const contIdx = Math.min(candles.length - 1, i + params.events.breakoutContinuationBars);
        const contCandle = candles[contIdx];
        const heldOutside =
          lv.side === 'BUY_SIDE' ? contCandle.close > lv.price : contCandle.close < lv.price;

        if (heldOutside && contIdx > i) {
          transitions.push(
            makeTransition(evtId, 'CANDIDATE', 'CONFIRMED', contIdx, contCandle.utcIso, `BREAKOUT continuation confirmed through bar ${contIdx}`, actorUid)
          );
          lv.status = 'BROKEN';
          events.push({
            eventId: evtId,
            datasetId: dataset.datasetId,
            timeframe: dataset.timeframe,
            levelId: lv.levelId,
            levelType: lv.levelType,
            levelPrice: lv.price,
            eventCategory: 'BREAKOUT',
            direction: lv.side === 'BUY_SIDE' ? 'BULLISH_BREAKOUT' : 'BEARISH_BREAKOUT',
            state: 'CONFIRMED',
            triggerBarIndex: i,
            confirmationBarIndex: contIdx,
            availabilityBarIndex: contIdx,
            triggerTimeIso: c.utcIso,
            confirmationTimeIso: contCandle.utcIso,
            availabilityTimeIso: contCandle.utcIso,
            bslDepth,
            sslDepth,
            sweepDepth,
            normalizedDepth: normDepth,
            atrAtEvent: atr,
            priceBasis: c.priceBasis,
            intrabarAmbiguous: false,
            ambiguityReason: null,
            repeatCount: 1,
            overlapEventIds: [],
            heuristicQualityScore: roundPrice(Math.min(0.95, 0.5 + Math.min(normDepth, 1.5) * 0.22), 3),
            modelVersion: params.versionId,
            transitions,
          });
          active = false;
          continue;
        }
      }
    }
  }

  // Mark overlapping events on the same bar
  const eventsByBar = new Map<number, Emp006LiquidityEvent[]>();
  for (const ev of events) {
    if (!eventsByBar.has(ev.triggerBarIndex)) eventsByBar.set(ev.triggerBarIndex, []);
    eventsByBar.get(ev.triggerBarIndex)!.push(ev);
  }
  for (const group of eventsByBar.values()) {
    if (group.length > 1) {
      const ids = group.map((g) => g.eventId);
      for (const g of group) {
        g.overlapEventIds = ids.filter((id) => id !== g.eventId);
      }
    }
  }

  events.sort((a, b) => a.triggerBarIndex - b.triggerBarIndex || a.eventId.localeCompare(b.eventId));
  return { updatedLevels: clonedLevels, events };
}

export function persistLevelsAndEvents(
  datasetId: string,
  levels: Emp006LiquidityLevel[],
  events: Emp006LiquidityEvent[],
  actorUid: string,
  actorRole: string
): void {
  ensureEmp006Database();
  const now = new Date().toISOString();

  const insertLevel = db.prepare(
    `INSERT OR REPLACE INTO emp006_levels (
      level_id, dataset_id, timeframe, level_type, price, availability_time_iso, model_version, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertEvent = db.prepare(
    `INSERT OR REPLACE INTO emp006_events (
      event_id, dataset_id, timeframe, event_category, state, normalized_depth, model_version, payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertTransition = db.prepare(
    `INSERT OR IGNORE INTO emp006_event_transitions (
      transition_id, event_id, from_state, to_state, bar_index, timestamp_iso, reason, actor_uid, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const tx = db.transaction(() => {
    for (const lv of levels) {
      insertLevel.run(
        lv.levelId,
        datasetId,
        lv.timeframe,
        lv.levelType,
        lv.price,
        lv.availabilityTimeIso,
        lv.modelVersion,
        JSON.stringify(lv),
        now
      );
    }
    for (const ev of events) {
      insertEvent.run(
        ev.eventId,
        datasetId,
        ev.timeframe,
        ev.eventCategory,
        ev.state,
        ev.normalizedDepth,
        ev.modelVersion,
        JSON.stringify(ev),
        now,
        now
      );
      for (const tr of ev.transitions) {
        insertTransition.run(
          tr.transitionId,
          ev.eventId,
          tr.fromState,
          tr.toState,
          tr.barIndex,
          tr.timestampIso,
          tr.reason,
          tr.actorUid,
          tr.createdAt
        );
      }
    }
  });
  tx();

  appendEmp006AuditLog(actorUid, actorRole, 'DETECT_LEVELS_AND_EVENTS', datasetId, {
    levelsCount: levels.length,
    eventsCount: events.length,
    hash: sha256Hex(`${datasetId}|${levels.length}|${events.length}`),
  });
}

export function getStoredLevelsForDataset(datasetId: string): Emp006LiquidityLevel[] {
  ensureEmp006Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp006_levels WHERE dataset_id = ?`)
    .all(datasetId) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Emp006LiquidityLevel);
}

export function getStoredEventsForDataset(datasetId: string): Emp006LiquidityEvent[] {
  ensureEmp006Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp006_events WHERE dataset_id = ?`)
    .all(datasetId) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Emp006LiquidityEvent);
}
