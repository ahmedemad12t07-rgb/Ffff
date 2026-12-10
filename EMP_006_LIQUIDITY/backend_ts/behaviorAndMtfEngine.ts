import { getActiveAlgorithmParams, loadDefaultAlgorithmParams } from './db.ts';
import type {
  Emp006AlgorithmParams,
  Emp006BehaviorMetrics,
  Emp006Candle,
  Emp006DatasetRecord,
  Emp006LiquidityEvent,
  Emp006LiquidityLevel,
  Emp006MicrostructureReport,
  Emp006MtfAlignmentReport,
  Emp006Timeframe,
} from './types.ts';

function roundVal(v: number, d = 4): number {
  return Number(v.toFixed(d));
}

export function computeRangeAndBodyRatio(candle: Emp006Candle, atr: number): {
  rangeRatio: number;
  bodyRatio: number;
} {
  const safeAtr = Math.max(atr, 0.01);
  const fullRange = candle.high - candle.low;
  const rangeRatio = roundVal(fullRange / safeAtr, 4);
  const bodyRatio = fullRange <= 1e-8 ? 0 : roundVal(Math.abs(candle.close - candle.open) / fullRange, 4);
  return { rangeRatio, bodyRatio };
}

export function analyzePostEventBehavior(
  dataset: Emp006DatasetRecord,
  events: Emp006LiquidityEvent[],
  levels: Emp006LiquidityLevel[],
  customParams?: Emp006AlgorithmParams
): Emp006BehaviorMetrics[] {
  const params = customParams ?? getActiveAlgorithmParams();
  const candles = dataset.candles;
  const horizon = params.behavior.followThroughObservationBars;
  const mfeHorizon = params.behavior.mfeMaeHorizonBars;
  const levelById = new Map(levels.map((l) => [l.levelId, l]));

  return events.map((ev) => {
    const startIdx = ev.availabilityBarIndex;
    const anchorCandle = candles[startIdx] || candles[ev.triggerBarIndex];
    const atr = Math.max(ev.atrAtEvent, params.tickSize);
    const availableBars = candles.length - 1 - startIdx;

    // Look for max displacement candle in [triggerBarIndex .. min(len-1, startIdx + 2)]
    let maxRangeRatio = 0;
    let maxBodyRatio = 0;
    let displacementDetected = false;
    for (let k = ev.triggerBarIndex; k <= Math.min(candles.length - 1, startIdx + 2); k++) {
      const ratios = computeRangeAndBodyRatio(candles[k], atr);
      if (ratios.rangeRatio > maxRangeRatio) maxRangeRatio = ratios.rangeRatio;
      if (ratios.bodyRatio > maxBodyRatio) maxBodyRatio = ratios.bodyRatio;
      if (
        ratios.rangeRatio >= params.behavior.displacementRangeAtrThreshold &&
        ratios.bodyRatio >= params.behavior.displacementBodyRatioThreshold
      ) {
        displacementDetected = true;
      }
    }

    // FVG / Liquidity Void check around trigger..start+2
    let voidFvgDetected = false;
    let voidFvgTop: number | null = null;
    let voidFvgBottom: number | null = null;
    const checkStart = Math.max(0, ev.triggerBarIndex);
    const checkEnd = Math.min(candles.length - 3, startIdx + 2);
    for (let k = checkStart; k <= checkEnd; k++) {
      const c1 = candles[k];
      const c3 = candles[k + 2];
      if (c3.low - c1.high >= params.behavior.fvgMinGapAtr * atr) {
        voidFvgDetected = true;
        voidFvgBottom = roundVal(c1.high, 2);
        voidFvgTop = roundVal(c3.low, 2);
        break;
      }
      if (c1.low - c3.high >= params.behavior.fvgMinGapAtr * atr) {
        voidFvgDetected = true;
        voidFvgBottom = roundVal(c3.high, 2);
        voidFvgTop = roundVal(c1.low, 2);
        break;
      }
    }

    const researchHypotheses: Emp006BehaviorMetrics['researchHypotheses'] = [];
    const lv = levelById.get(ev.levelId);
    if (lv && lv.scope === 'INTERNAL' && ev.eventCategory === 'SWEEP') {
      researchHypotheses.push({
        tag: 'RESEARCH_HYPOTHESIS',
        label: 'INDUCEMENT_PATTERN',
        rationale: `Internal ${lv.levelType} @ ${lv.price} swept prior to external liquidity draw; strictly marked as research hypothesis requiring OOS validation.`,
        requiresValidation: true,
      });
    }
    const oppositePool = levels.find(
      (other) =>
        other.levelId !== ev.levelId &&
        other.status === 'ACTIVE' &&
        other.availabilityBarIndex <= startIdx &&
        ((ev.direction === 'BEARISH_SWEEP' && other.side === 'SELL_SIDE' && other.price < anchorCandle.close) ||
          (ev.direction === 'BULLISH_SWEEP' && other.side === 'BUY_SIDE' && other.price > anchorCandle.close))
    );
    if (oppositePool) {
      researchHypotheses.push({
        tag: 'RESEARCH_HYPOTHESIS',
        label: 'LIQUIDITY_MAGNET_DRAW',
        rationale: `Opposing unmitigated ${oppositePool.levelType} @ ${oppositePool.price} identified as potential draw-on-liquidity target (RESEARCH_HYPOTHESIS).`,
        requiresValidation: true,
      });
    }

    if (availableBars < horizon) {
      return {
        eventId: ev.eventId,
        levelId: ev.levelId,
        eventCategory: ev.eventCategory,
        direction: ev.direction,
        observationComplete: false,
        observationHorizonBars: horizon,
        availableBarsAfterEvent: availableBars,
        blockedReason: `Follow-through blocked until observation window completes (${availableBars}/${horizon} bars observed).`,
        rangeRatio: maxRangeRatio,
        bodyRatio: maxBodyRatio,
        displacementDetected,
        followThroughOutcome: 'BLOCKED_INCOMPLETE_WINDOW',
        followThroughReturnAtr: null,
        mfePricePoints: null,
        mfeAtr: null,
        mfeTimestampIso: null,
        maePricePoints: null,
        maeAtr: null,
        maeTimestampIso: null,
        barsToReversal: null,
        voidFvgDetected,
        voidFvgTop,
        voidFvgBottom,
        priceBasis: ev.priceBasis,
        researchHypotheses,
      };
    }

    // Favorable direction relative to event hypothesis:
    // BEARISH_SWEEP / BEARISH_BREAKOUT -> lower price is favorable (-1)
    // BULLISH_SWEEP / BULLISH_BREAKOUT -> higher price is favorable (+1)
    const dirSign =
      ev.direction === 'BEARISH_SWEEP' || ev.direction === 'BEARISH_BREAKOUT' ? -1 : 1;
    const entryRef = anchorCandle.close;

    let bestFavorable = -Infinity;
    let bestFavorableTs = anchorCandle.utcIso;
    let worstAdverse = Infinity;
    let worstAdverseTs = anchorCandle.utcIso;
    let barsToReversal: number | null = null;

    const endObs = Math.min(candles.length - 1, startIdx + mfeHorizon);
    for (let k = startIdx + 1; k <= endObs; k++) {
      const c = candles[k];
      const favCandidate =
        dirSign === 1 ? c.high - entryRef : entryRef - c.low;
      const advCandidate =
        dirSign === 1 ? c.low - entryRef : entryRef - c.high;

      if (favCandidate > bestFavorable) {
        bestFavorable = favCandidate;
        bestFavorableTs = c.utcIso;
      }
      if (advCandidate < worstAdverse) {
        worstAdverse = advCandidate;
        worstAdverseTs = c.utcIso;
      }
      if (barsToReversal === null) {
        const retHere = dirSign * (c.close - entryRef);
        if (retHere >= 0.5 * atr) {
          barsToReversal = k - startIdx;
        }
      }
    }

    const horizonEndCandle = candles[Math.min(candles.length - 1, startIdx + horizon)];
    const followThroughReturnAtr = roundVal((dirSign * (horizonEndCandle.close - entryRef)) / atr, 4);
    const mfePts = roundVal(bestFavorable === -Infinity ? 0 : bestFavorable, 3);
    const maePts = roundVal(worstAdverse === Infinity ? 0 : worstAdverse, 3);

    const followThroughOutcome: Emp006BehaviorMetrics['followThroughOutcome'] =
      followThroughReturnAtr >= 0.35
        ? 'CONTINUATION'
        : followThroughReturnAtr <= -0.35
        ? 'REVERSAL'
        : 'CHOP';

    return {
      eventId: ev.eventId,
      levelId: ev.levelId,
      eventCategory: ev.eventCategory,
      direction: ev.direction,
      observationComplete: true,
      observationHorizonBars: horizon,
      availableBarsAfterEvent: availableBars,
      blockedReason: null,
      rangeRatio: maxRangeRatio,
      bodyRatio: maxBodyRatio,
      displacementDetected,
      followThroughOutcome,
      followThroughReturnAtr,
      mfePricePoints: mfePts,
      mfeAtr: roundVal(mfePts / atr, 4),
      mfeTimestampIso: bestFavorableTs,
      maePricePoints: maePts,
      maeAtr: roundVal(maePts / atr, 4),
      maeTimestampIso: worstAdverseTs,
      barsToReversal,
      voidFvgDetected,
      voidFvgTop,
      voidFvgBottom,
      priceBasis: ev.priceBasis,
      researchHypotheses,
    };
  });
}

export function analyzeMultiTimeframeConfluence(
  datasetsByTf: Partial<Record<Emp006Timeframe, Emp006DatasetRecord>>,
  levelsByTf: Partial<Record<Emp006Timeframe, Emp006LiquidityLevel[]>>
): Emp006MtfAlignmentReport {
  const h4 = datasetsByTf.H4 ?? null;
  const h1 = datasetsByTf.H1 ?? null;
  const m15 = datasetsByTf.M15 ?? null;

  const completions: Emp006MtfAlignmentReport['timeframeCompletions'] = (['H4', 'H1', 'M15'] as const).map((tf) => {
    const ds = datasetsByTf[tf];
    return {
      timeframe: tf,
      barCount: ds?.candleCount ?? 0,
      latestCompletedBarIso: ds && ds.candles.length > 0 ? ds.candles[ds.candles.length - 1].utcIso : null,
    };
  });

  const crossTfMatches: Emp006MtfAlignmentReport['crossTfMatches'] = [];
  const pairs: Array<[Emp006Timeframe, Emp006Timeframe]> = [
    ['H4', 'H1'],
    ['H4', 'M15'],
    ['H1', 'M15'],
  ];

  const deduplicatedRootKeys = new Set<string>();
  let rawOverlapCount = 0;

  for (const [hiTf, loTf] of pairs) {
    const hiLevels = levelsByTf[hiTf] ?? [];
    const loLevels = levelsByTf[loTf] ?? [];
    for (const hl of hiLevels.slice(0, 60)) {
      for (const ll of loLevels.slice(0, 80)) {
        if (hl.side !== ll.side || hl.side === 'NEUTRAL') continue;
        const delta = Math.abs(hl.price - ll.price);
        if (delta <= 1.25) {
          rawOverlapCount++;
          const sharedOrigins = Array.from(new Set([...hl.originReferenceIds, ...ll.originReferenceIds]));
          const rootKey = `${hl.side}|${Math.round(hl.price * 2) / 2}`;
          const alreadyCounted = deduplicatedRootKeys.has(rootKey);
          deduplicatedRootKeys.add(rootKey);

          const availAt =
            hl.availabilityTimeIso > ll.availabilityTimeIso ? hl.availabilityTimeIso : ll.availabilityTimeIso;

          crossTfMatches.push({
            matchId: `MTF-${hiTf}-${loTf}-${crossTfMatches.length + 1}`,
            higherTf: hiTf,
            lowerTf: loTf,
            higherLevelId: hl.levelId,
            lowerLevelId: ll.levelId,
            higherLevelType: hl.levelType,
            lowerLevelType: ll.levelType,
            priceDelta: roundVal(delta, 2),
            sharedOriginIds: sharedOrigins,
            deduplicatedCountedOnce: !alreadyCounted,
            availableAtIso: availAt,
          });
        }
      }
    }
  }

  const biasFor = (ds: Emp006DatasetRecord | null): string => {
    if (!ds || ds.candles.length < 10) return 'UNAVAILABLE';
    const first = ds.candles[Math.max(0, ds.candles.length - 12)].close;
    const last = ds.candles[ds.candles.length - 1].close;
    if (last > first + 1.0) return 'BULLISH';
    if (last < first - 1.0) return 'BEARISH';
    return 'RANGING';
  };

  const bH4 = biasFor(h4);
  const bH1 = biasFor(h1);
  const bM15 = biasFor(m15);

  const conflicts: Emp006MtfAlignmentReport['conflicts'] = [];
  if (bH4 !== 'UNAVAILABLE' && bM15 !== 'UNAVAILABLE' && bH4 !== 'RANGING' && bM15 !== 'RANGING' && bH4 !== bM15) {
    conflicts.push({
      conflictId: `CONF-H4-M15`,
      higherTf: 'H4',
      lowerTf: 'M15',
      higherBias: bH4,
      lowerBias: bM15,
      description: `External H4 context (${bH4}) diverges from operational M15 context (${bM15}); operational counter-trend liquidity sweeps carry elevated reversal risk.`,
      severity: 'HIGH',
    });
  }
  if (bH1 !== 'UNAVAILABLE' && bM15 !== 'UNAVAILABLE' && bH1 !== 'RANGING' && bM15 !== 'RANGING' && bH1 !== bM15) {
    conflicts.push({
      conflictId: `CONF-H1-M15`,
      higherTf: 'H1',
      lowerTf: 'M15',
      higherBias: bH1,
      lowerBias: bM15,
      description: `Intermediate H1 flow (${bH1}) opposes M15 micro-structure (${bM15}).`,
      severity: 'MEDIUM',
    });
  }

  const nodes: Emp006MtfAlignmentReport['dependencyGraph']['nodes'] = [];
  const edges: Emp006MtfAlignmentReport['dependencyGraph']['edges'] = [];
  if (h4) nodes.push({ id: `TF-H4`, timeframe: 'H4', label: `H4 External (${bH4})`, category: 'EXTERNAL_CONTEXT' });
  if (h1) nodes.push({ id: `TF-H1`, timeframe: 'H1', label: `H1 Intermediate (${bH1})`, category: 'INTERMEDIATE_CONTEXT' });
  if (m15) nodes.push({ id: `TF-M15`, timeframe: 'M15', label: `M15 Operational (${bM15})`, category: 'OPERATIONAL_CONTEXT' });
  if (h4 && h1) edges.push({ from: 'TF-H4', to: 'TF-H1', relation: 'EXTERNAL_FRAMES_INTERMEDIATE', deduplicated: true });
  if (h1 && m15) edges.push({ from: 'TF-H1', to: 'TF-M15', relation: 'INTERMEDIATE_GATES_OPERATIONAL', deduplicated: true });
  if (h4 && m15) edges.push({ from: 'TF-H4', to: 'TF-M15', relation: 'EXTERNAL_MAGNET_DRAW', deduplicated: true });

  return {
    alignmentId: `MTFALIGN-${Date.now().toString(36).toUpperCase()}`,
    h4DatasetId: h4?.datasetId ?? null,
    h1DatasetId: h1?.datasetId ?? null,
    m15DatasetId: m15?.datasetId ?? null,
    timeframeCompletions: completions,
    crossTfMatches: crossTfMatches.slice(0, 60),
    deduplicatedLiquidityCount: deduplicatedRootKeys.size,
    rawOverlapCount,
    conflicts,
    dependencyGraph: { nodes, edges },
  };
}

export function analyzeMicrostructure(
  dataset: Emp006DatasetRecord,
  customParams?: Emp006AlgorithmParams
): Emp006MicrostructureReport {
  const params = customParams ?? loadDefaultAlgorithmParams();
  const candles = dataset.candles;
  const spreads = candles
    .map((c) => ({ barIndex: c.index, timestampIso: c.utcIso, spread: c.spread, session: c.session }))
    .filter((s): s is { barIndex: number; timestampIso: string; spread: number; session: Emp006Candle['session'] } => s.spread !== null);

  let meanSpread: number | null = null;
  let medianSpread: number | null = null;
  let p95Spread: number | null = null;
  let maxSpread: number | null = null;
  const spreadAnomalies: Emp006MicrostructureReport['spreadAnomalies'] = [];

  if (spreads.length > 0) {
    const vals = spreads.map((s) => s.spread);
    const sorted = [...vals].sort((a, b) => a - b);
    meanSpread = roundVal(vals.reduce((a, b) => a + b, 0) / vals.length, 4);
    medianSpread = sorted[Math.floor(sorted.length / 2)];
    p95Spread = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    maxSpread = sorted[sorted.length - 1];
    const variance = vals.reduce((acc, v) => acc + Math.pow(v - meanSpread!, 2), 0) / Math.max(1, vals.length);
    const std = Math.sqrt(variance);

    for (const s of spreads) {
      const z = std > 1e-6 ? (s.spread - meanSpread) / std : 0;
      if (z >= params.microstructure.spreadAnomalyZThreshold) {
        spreadAnomalies.push({
          barIndex: s.barIndex,
          timestampIso: s.timestampIso,
          spread: s.spread,
          zScore: roundVal(z, 2),
          session: s.session,
        });
      }
    }
  }

  const totalTickVolume = candles.reduce((s, c) => s + c.volume, 0);
  const spotBars = candles.filter((c) => c.feedDomain === 'SPOT_XAUUSD').length;
  const comexBars = candles.filter((c) => c.feedDomain === 'COMEX_FUTURES').length;
  const isolatedCleanly = !(spotBars > 0 && comexBars > 0);
  const invertedQuoteCount = dataset.issues.filter((i) => i.code === 'INVERTED_BID_ASK').length;

  return {
    datasetId: dataset.datasetId,
    timeframe: dataset.timeframe,
    hasRealBidAsk: spreads.length > 0,
    spreadStats: {
      meanSpread,
      medianSpread,
      p95Spread,
      maxSpread,
      anomalyCount: spreadAnomalies.length,
    },
    quoteSyncStats: {
      desyncCount: dataset.stats.quoteDesyncCount,
      invertedQuoteCount,
      maxDesyncSecondsAllowed: params.microstructure.maxQuoteDesyncSeconds,
    },
    tickVolumeMetrics: {
      totalTickVolume,
      meanTickVolume: candles.length > 0 ? roundVal(totalTickVolume / candles.length, 2) : 0,
      disclaimer: 'TICK_VOLUME_ONLY: Tick counts reflect price-update frequency, NOT centralized COMEX exchange contract volume.',
      isExchangeVolume: false,
    },
    comexSpotIsolation: {
      spotBars,
      comexBars,
      isolatedCleanly,
      warning: isolatedCleanly ? null : 'COMEX Futures and SPOT XAUUSD feeds were mixed; analysis accuracy compromised.',
    },
    orderBookVerification: {
      snapshotAvailable: false,
      status: 'UNVERIFIABLE',
      rule: 'No L2/L3 order-book resting liquidity snapshot present. Stop-loss clusters cannot be verified from OHLC bars alone.',
    },
    spreadAnomalies,
  };
}
