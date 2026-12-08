import crypto from 'crypto';
import type {
  Emp003Candle,
  Emp003DetectionMethod,
  Emp003EvidenceVector,
  Emp003Pivot,
  Emp003SystemConfig,
  Emp003ZoneRecord,
  Emp003ZoneType,
} from './types.ts';
import { getEmp003ConfigFingerprint } from './dataValidationAndAtrModule.ts';

/**
 * Causal Swing Pivot Detection (Section 7):
 * kLeft = 3, kRight = 3.
 * Pivot High: H[i] = max(H[i-3..i+3]). Deterministic tie handling: emit first bar of plateau.
 * Pivot Low: L[i] = min(L[i-3..i+3]). Deterministic tie handling: emit first bar of plateau.
 * Strict causal availability: KnownAtTime = candles[i + kRight].candle_close_time.
 */
export function detectCausalSwingPivots(
  candles: Emp003Candle[],
  cfg: Emp003SystemConfig,
  analysisTimeMs = Infinity
): Emp003Pivot[] {
  const kL = cfg.kLeft;
  const kR = cfg.kRight;
  if (candles.length < kL + kR + 1) return [];

  const pivots: Emp003Pivot[] = [];
  for (let i = kL; i < candles.length - kR; i++) {
    const knownCandle = candles[i + kR];
    const knownMs = Date.parse(knownCandle.candle_close_time);
    if (knownMs > analysisTimeMs) continue; // Strict no look-ahead leakage

    const cur = candles[i];
    let windowMax = -Infinity;
    let windowMin = Infinity;
    for (let j = i - kL; j <= i + kR; j++) {
      if (candles[j].high > windowMax) windowMax = candles[j].high;
      if (candles[j].low < windowMin) windowMin = candles[j].low;
    }

    // Pivot High with deterministic plateau tie-handling (first bar achieving plateau max in left window)
    if (cur.high === windowMax) {
      let earlierEqualInLeft = false;
      let tieRight = false;
      for (let j = i - kL; j < i; j++) {
        if (candles[j].high === windowMax) earlierEqualInLeft = true;
      }
      for (let j = i + 1; j <= i + kR; j++) {
        if (candles[j].high === windowMax) tieRight = true;
      }
      if (!earlierEqualInLeft) {
        const srcIds = candles.slice(i - kL, i + kR + 1).map((c) => c.candle_id);
        pivots.push({
          pivot_id: `E3PVT-H-${cur.timeframe}-${cur.ts_ms}`,
          dataset_id: cur.dataset_id,
          timeframe: cur.timeframe,
          kind: 'PIVOT_HIGH',
          pivot_price: cur.high,
          origin_time: cur.candle_close_time,
          known_at_time: knownCandle.candle_close_time,
          detection_time: knownCandle.candle_close_time,
          source_candle_ids: srcIds,
          tie_handled: tieRight,
          detection_version: `SWING-k${kL}_${kR}-1.0.0`,
        });
      }
    }

    // Pivot Low with deterministic plateau tie-handling
    if (cur.low === windowMin) {
      let earlierEqualInLeft = false;
      let tieRight = false;
      for (let j = i - kL; j < i; j++) {
        if (candles[j].low === windowMin) earlierEqualInLeft = true;
      }
      for (let j = i + 1; j <= i + kR; j++) {
        if (candles[j].low === windowMin) tieRight = true;
      }
      if (!earlierEqualInLeft) {
        const srcIds = candles.slice(i - kL, i + kR + 1).map((c) => c.candle_id);
        pivots.push({
          pivot_id: `E3PVT-L-${cur.timeframe}-${cur.ts_ms}`,
          dataset_id: cur.dataset_id,
          timeframe: cur.timeframe,
          kind: 'PIVOT_LOW',
          pivot_price: cur.low,
          origin_time: cur.candle_close_time,
          known_at_time: knownCandle.candle_close_time,
          detection_time: knownCandle.candle_close_time,
          source_candle_ids: srcIds,
          tie_handled: tieRight,
          detection_version: `SWING-k${kL}_${kR}-1.0.0`,
        });
      }
    }
  }
  return pivots;
}

/**
 * Signed Distance & Normalized Distance (Section 8):
 * P > U => D = P - U
 * L <= P <= U => D = 0
 * P < L => D = P - L
 */
export function computeZoneDistance(
  price: number,
  lower: number,
  upper: number,
  atr: number | null
): { signedDistance: number; normalizedDistance: number | null } {
  const signedDistance = price > upper ? price - upper : price < lower ? price - lower : 0;
  const normalizedDistance = atr && atr > 0 ? Number((signedDistance / atr).toFixed(6)) : null;
  return {
    signedDistance: Number(signedDistance.toFixed(6)),
    normalizedDistance,
  };
}

/**
 * Interval IoU = Intersection / Union (Section 9).
 */
export function computeIntervalIoU(aLow: number, aHigh: number, bLow: number, bHigh: number): number {
  const inter = Math.max(0, Math.min(aHigh, bHigh) - Math.max(aLow, bLow));
  const union = Math.max(aHigh, bHigh) - Math.min(aLow, bLow);
  if (union <= 0) return 0;
  return Number((inter / union).toFixed(6));
}

function isSupplyOrResistance(t: Emp003ZoneType): boolean {
  return t === 'RESISTANCE' || t === 'SUPPLY_RBD' || t === 'SUPPLY_DBD';
}

function isDemandOrSupport(t: Emp003ZoneType): boolean {
  return t === 'SUPPORT' || t === 'DEMAND_DBR' || t === 'DEMAND_RBR';
}

function defaultEvidenceVector(dScore: number, sScore: number, qScore: number): Emp003EvidenceVector {
  return {
    R: 0,
    D: Number(dScore.toFixed(4)),
    F: 0,
    A: 0,
    P: 0,
    V: 1,
    S: Number(sScore.toFixed(4)),
    Q: Number(qScore.toFixed(4)),
  };
}

function buildZoneId(ds: string, tf: string, method: string, originTime: string, idx: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${ds}|${tf}|${method}|${originTime}|${idx}`)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();
  return `E3ZN-${tf}-${hash}`;
}

/**
 * Units 1 & 2: Zone Discovery (Support, Resistance, RBD, DBR, RBR, DBD, Psychological Candidates),
 * Deterministic Boundary Geometry, and Provenance-Safe IoU Clustering.
 */
export function discoverAndClusterEmp003Zones(
  candles: Emp003Candle[],
  cfg: Emp003SystemConfig,
  options?: { analysisTimeMs?: number; includePsychologicalCandidates?: boolean }
): {
  pivots: Emp003Pivot[];
  zones: Emp003ZoneRecord[];
  rejectedCandidates: Emp003ZoneRecord[];
  atrBlocked: boolean;
} {
  const analysisTimeMs = options?.analysisTimeMs ?? Infinity;
  const eligible = candles.filter(
    (c) => c.data_status === 'FINAL' && Date.parse(c.candle_close_time) <= analysisTimeMs
  );

  // Check ATR availability strictly (Section 6: if ATR unavailable, block dependent calculations)
  const atrValidCandles = eligible.filter((c) => c.atr_14 !== null && c.atr_14 > 0);
  if (atrValidCandles.length === 0) {
    return { pivots: [], zones: [], rejectedCandidates: [], atrBlocked: true };
  }

  const cfgFp = getEmp003ConfigFingerprint(cfg);
  const pivots = detectCausalSwingPivots(eligible, cfg, analysisTimeMs);
  const zones: Emp003ZoneRecord[] = [];
  const rejectedCandidates: Emp003ZoneRecord[] = [];
  const latestCandle = eligible[eligible.length - 1];
  const latestAtr = latestCandle.atr_14 ?? atrValidCandles[atrValidCandles.length - 1].atr_14!;
  const tf = latestCandle.timeframe;
  const dsId = latestCandle.dataset_id;
  const dsVer = latestCandle.dataset_version;
  const candleMap = new Map(eligible.map((c, idx) => [c.candle_id, { c, idx }]));

  // 1. Support & Resistance Discovery from Confirmed Swing Pivots
  for (let pIdx = 0; pIdx < pivots.length; pIdx++) {
    const p = pivots[pIdx];
    const originCandleId = p.source_candle_ids[cfg.kLeft];
    const entry = candleMap.get(originCandleId);
    if (!entry) continue;
    const { c } = entry;
    const knownCandle = eligible.find((x) => x.candle_close_time === p.known_at_time) ?? c;
    const atr = knownCandle.atr_14 ?? c.atr_14;
    if (!atr || atr <= 0) continue; // ATR unavailable -> skip dependent zone

    let lower: number;
    let upper: number;
    let type: Emp003ZoneType;
    let method: Emp003DetectionMethod;
    let invBound: number;

    if (p.kind === 'PIVOT_LOW') {
      type = 'SUPPORT';
      method = 'PIVOT_CLUSTER_SUPPORT';
      lower = c.low;
      const bodyLow = Math.min(c.open, c.close);
      upper = bodyLow > lower ? bodyLow : Number((lower + Math.max(c.tick_size * 2, atr * 0.15)).toFixed(c.price_precision));
      invBound = Number((lower - cfg.invalidationAlphaAtr * atr).toFixed(c.price_precision));
    } else {
      type = 'RESISTANCE';
      method = 'PIVOT_CLUSTER_RESISTANCE';
      upper = c.high;
      const bodyHigh = Math.max(c.open, c.close);
      lower = upper > bodyHigh ? bodyHigh : Number((upper - Math.max(c.tick_size * 2, atr * 0.15)).toFixed(c.price_precision));
      invBound = Number((upper + cfg.invalidationAlphaAtr * atr).toFixed(c.price_precision));
    }

    if (upper <= lower) {
      upper = Number((lower + Math.max(c.tick_size, atr * 0.1)).toFixed(c.price_precision));
    }
    const midpoint = Number(((lower + upper) / 2).toFixed(c.price_precision + 1));
    const width = Number((upper - lower).toFixed(c.price_precision));
    const nw = Number((width / atr).toFixed(4));
    const dist = computeZoneDistance(latestCandle.close, lower, upper, latestAtr);
    const zId = buildZoneId(dsId, tf, method, p.origin_time, pIdx);

    zones.push({
      zone_id: zId,
      cluster_id: null,
      dataset_id: dsId,
      dataset_version: dsVer,
      symbol: 'XAUUSD',
      timeframe: tf,
      type,
      detection_method: method,
      boundary_method: 'PIVOT_EXTREME_TO_BODY_RANGE_V1',
      lower_boundary: Number(lower.toFixed(c.price_precision)),
      upper_boundary: Number(upper.toFixed(c.price_precision)),
      midpoint,
      width,
      atr_at_creation: Number(atr.toFixed(4)),
      normalized_width: nw,
      invalidation_alpha: cfg.invalidationAlphaAtr,
      invalidation_boundary: invBound,
      origin_time: p.origin_time,
      known_at_time: p.known_at_time,
      creation_time: p.known_at_time,
      lifecycle_state: 'CANDIDATE', // Single pivot alone is CANDIDATE, never strong institutional evidence without reactions/cluster
      parent_zone_ids: [zId],
      merge_reason: null,
      reaction_ids: [],
      breakout_history: [],
      retest_history: [],
      age_bars: Math.max(0, eligible.length - 1 - (entry.idx + cfg.kRight)),
      freshness_visits: 0,
      max_mitigation_pct: 0,
      evidence_vector: defaultEvidenceVector(0.3, 0.35, c.quality_flags.length === 0 ? 1.0 : 0.7),
      evidence_classification: 'LOW EVIDENCE',
      evidence_references: [p.pivot_id, ...p.source_candle_ids],
      departure_atr: null,
      close_path_efficiency: null,
      range_path_efficiency: null,
      contextual_only: false,
      config_fingerprint: cfgFp,
      model_version: 'EMP003-SR-1.0.0',
      software_version: 'EMP003-TITAN-1.0.0',
      signed_distance_latest: dist.signedDistance,
      normalized_distance_latest: dist.normalizedDistance,
    });
  }

  // 2. Supply & Demand Formation Engine: RBD, DBR, RBR, DBD
  // Base candles: 1..6, max norm base range <= 0.80 ATR, departure >= 1.50 ATR, close path efficiency >= 0.55
  const seenFormationEnds = new Set<number>();
  for (let baseStart = 3; baseStart < eligible.length - 3; baseStart++) {
    for (let bLen = cfg.baseMinCandles; bLen <= cfg.baseMaxCandles; bLen++) {
      const baseEnd = baseStart + bLen - 1;
      if (baseEnd + 2 >= eligible.length) break;

      const baseSlice = eligible.slice(baseStart, baseEnd + 1);
      const baseHigh = Math.max(...baseSlice.map((b) => b.high));
      const baseLow = Math.min(...baseSlice.map((b) => b.low));
      const baseRange = baseHigh - baseLow;

      const atrAtBase = eligible[baseEnd].atr_14;
      if (!atrAtBase || atrAtBase <= 0) continue;

      const normBaseRange = baseRange / atrAtBase;

      // Leg-In: 2..3 candles immediately preceding base
      const legInStart = Math.max(0, baseStart - 3);
      const legIn = eligible.slice(legInStart, baseStart);
      if (legIn.length < 2) continue;
      const legInDisp = legIn[legIn.length - 1].close - legIn[0].open;
      const legInDir: 'RALLY' | 'DROP' | 'FLAT' =
        legInDisp >= atrAtBase * 0.7 ? 'RALLY' : legInDisp <= -atrAtBase * 0.7 ? 'DROP' : 'FLAT';
      if (legInDir === 'FLAT') continue;

      // Leg-Out (Departure): scan 2..3 completed candles immediately after base
      const depEnd = Math.min(eligible.length - 1, baseEnd + 3);
      const depSlice = eligible.slice(baseEnd, depEnd + 1); // starts at last base candle to depEnd for close path
      if (depSlice.length < 3) continue;

      const depAtr = eligible[depEnd].atr_14 ?? atrAtBase;
      const pStart = eligible[baseEnd].close;
      const pEnd = eligible[depEnd].close;
      const signedDep = pEnd - pStart;
      const departureAtr = Math.abs(signedDep) / depAtr;
      const legOutDir: 'RALLY' | 'DROP' = signedDep >= 0 ? 'RALLY' : 'DROP';

      // Close Path Efficiency: E = abs(C_end - C_start) / sum(abs(C_j - C_{j-1}))
      let sumAbsCloseDiff = 0;
      let sumCandleRange = 0;
      for (let j = 1; j < depSlice.length; j++) {
        sumAbsCloseDiff += Math.abs(depSlice[j].close - depSlice[j - 1].close);
        sumCandleRange += depSlice[j].high - depSlice[j].low;
      }
      const closePathEff = sumAbsCloseDiff > 0 ? Math.abs(pEnd - pStart) / sumAbsCloseDiff : 0;
      const rangePathEff = sumCandleRange > 0 ? Math.abs(pEnd - pStart) / sumCandleRange : 0;

      let type: Emp003ZoneType;
      let method: Emp003DetectionMethod;
      if (legInDir === 'RALLY' && legOutDir === 'DROP') {
        type = 'SUPPLY_RBD';
        method = 'RALLY_BASE_DROP';
      } else if (legInDir === 'DROP' && legOutDir === 'RALLY') {
        type = 'DEMAND_DBR';
        method = 'DROP_BASE_RALLY';
      } else if (legInDir === 'RALLY' && legOutDir === 'RALLY') {
        type = 'DEMAND_RBR';
        method = 'RALLY_BASE_RALLY';
      } else {
        type = 'SUPPLY_DBD';
        method = 'DROP_BASE_DROP';
      }

      const isSupply = type === 'SUPPLY_RBD' || type === 'SUPPLY_DBD';
      let lower = isSupply
        ? Math.min(...baseSlice.map((b) => Math.min(b.open, b.close)))
        : baseLow;
      let upper = isSupply
        ? baseHigh
        : Math.max(...baseSlice.map((b) => Math.max(b.open, b.close)));
      if (upper <= lower) {
        lower = baseLow;
        upper = Math.max(baseHigh, lower + eligible[depEnd].tick_size * 2);
      }

      const midpoint = Number(((lower + upper) / 2).toFixed(eligible[depEnd].price_precision + 1));
      const width = Number((upper - lower).toFixed(eligible[depEnd].price_precision));
      const nw = Number((width / depAtr).toFixed(4));
      const invBound = isSupply
        ? Number((upper + cfg.invalidationAlphaAtr * depAtr).toFixed(eligible[depEnd].price_precision))
        : Number((lower - cfg.invalidationAlphaAtr * depAtr).toFixed(eligible[depEnd].price_precision));
      const dist = computeZoneDistance(latestCandle.close, lower, upper, latestAtr);

      const passesBase = normBaseRange <= cfg.maxNormalizedBaseRangeAtr;
      const passesDep = departureAtr >= cfg.minDepartureDisplacementAtr;
      const passesEff = closePathEff >= cfg.minClosePathEfficiency;
      const passesAll = passesBase && passesDep && passesEff;

      if (passesAll && seenFormationEnds.has(baseEnd)) {
        continue; // Keep shortest valid compact base ending at baseEnd
      }

      const zId = buildZoneId(dsId, tf, method, eligible[baseStart].candle_close_time, baseEnd * 10 + bLen);
      const zoneObj: Emp003ZoneRecord = {
        zone_id: zId,
        cluster_id: null,
        dataset_id: dsId,
        dataset_version: dsVer,
        symbol: 'XAUUSD',
        timeframe: tf,
        type,
        detection_method: method,
        boundary_method: isSupply ? 'BASE_BODY_LOW_TO_HIGH_V1' : 'BASE_LOW_TO_BODY_HIGH_V1',
        lower_boundary: Number(lower.toFixed(eligible[depEnd].price_precision)),
        upper_boundary: Number(upper.toFixed(eligible[depEnd].price_precision)),
        midpoint,
        width,
        atr_at_creation: Number(depAtr.toFixed(4)),
        normalized_width: nw,
        invalidation_alpha: cfg.invalidationAlphaAtr,
        invalidation_boundary: invBound,
        origin_time: eligible[baseStart].candle_close_time,
        known_at_time: eligible[depEnd].candle_close_time,
        creation_time: eligible[depEnd].candle_close_time,
        lifecycle_state: passesAll ? 'ACTIVE' : 'REJECTED_CANDIDATE',
        parent_zone_ids: [zId],
        merge_reason: passesAll ? null : `REJECTED(baseATR=${normBaseRange.toFixed(2)},depATR=${departureAtr.toFixed(2)},eff=${closePathEff.toFixed(2)})`,
        reaction_ids: [],
        breakout_history: [],
        retest_history: [],
        age_bars: Math.max(0, eligible.length - 1 - depEnd),
        freshness_visits: 0,
        max_mitigation_pct: 0,
        evidence_vector: defaultEvidenceVector(
          Math.min(1, departureAtr / 3.0),
          isSupply ? 0.65 : 0.65,
          1.0
        ),
        evidence_classification: passesAll ? 'MODERATE EVIDENCE' : 'INSUFFICIENT DATA',
        evidence_references: [...baseSlice.map((b) => b.candle_id), ...depSlice.map((d) => d.candle_id)],
        departure_atr: Number(departureAtr.toFixed(4)),
        close_path_efficiency: Number(closePathEff.toFixed(4)),
        range_path_efficiency: Number(rangePathEff.toFixed(4)),
        contextual_only: false,
        config_fingerprint: cfgFp,
        model_version: 'EMP003-SD-1.0.0',
        software_version: 'EMP003-TITAN-1.0.0',
        signed_distance_latest: dist.signedDistance,
        normalized_distance_latest: dist.normalizedDistance,
      };

      if (passesAll) {
        seenFormationEnds.add(baseEnd);
        zones.push(zoneObj);
        break; // Found valid base ending at baseStart..baseEnd
      } else if (rejectedCandidates.length < 40 && normBaseRange <= 1.2 && departureAtr >= 1.0) {
        rejectedCandidates.push(zoneObj);
      }
    }
  }

  // 3. Optional Psychological Round Levels (CONTEXTUAL CANDIDATE ONLY)
  if (options?.includePsychologicalCandidates && eligible.length > 0) {
    const step = 50; // $50 XAUUSD round figure
    const center = Math.round(latestCandle.close / step) * step;
    const band = Math.max(0.5, latestAtr * 0.25);
    const l = Number((center - band).toFixed(2));
    const u = Number((center + band).toFixed(2));
    const dist = computeZoneDistance(latestCandle.close, l, u, latestAtr);
    const zId = buildZoneId(dsId, tf, 'PSYCHOLOGICAL_LEVEL', latestCandle.candle_close_time, center);
    zones.push({
      zone_id: zId,
      cluster_id: null,
      dataset_id: dsId,
      dataset_version: dsVer,
      symbol: 'XAUUSD',
      timeframe: tf,
      type: 'PSYCHOLOGICAL_CANDIDATE',
      detection_method: 'PSYCHOLOGICAL_LEVEL',
      boundary_method: 'CONTEXTUAL_ROUND_50_BAND',
      lower_boundary: l,
      upper_boundary: u,
      midpoint: center,
      width: Number((u - l).toFixed(2)),
      atr_at_creation: Number(latestAtr.toFixed(4)),
      normalized_width: Number(((u - l) / latestAtr).toFixed(4)),
      invalidation_alpha: cfg.invalidationAlphaAtr,
      invalidation_boundary: Number((l - cfg.invalidationAlphaAtr * latestAtr).toFixed(2)),
      origin_time: latestCandle.candle_close_time,
      known_at_time: latestCandle.candle_close_time,
      creation_time: latestCandle.candle_close_time,
      lifecycle_state: 'CANDIDATE',
      parent_zone_ids: [zId],
      merge_reason: 'CONTEXTUAL_ONLY_EVALUATE_AGAINST_NON_PSYCH_BASELINE',
      reaction_ids: [],
      breakout_history: [],
      retest_history: [],
      age_bars: 0,
      freshness_visits: 0,
      max_mitigation_pct: 0,
      evidence_vector: defaultEvidenceVector(0, 0.2, 1),
      evidence_classification: 'INSUFFICIENT DATA',
      evidence_references: [latestCandle.candle_id],
      departure_atr: null,
      close_path_efficiency: null,
      range_path_efficiency: null,
      contextual_only: true,
      config_fingerprint: cfgFp,
      model_version: 'EMP003-PSYCH-1.0.0',
      software_version: 'EMP003-TITAN-1.0.0',
      signed_distance_latest: dist.signedDistance,
      normalized_distance_latest: dist.normalizedDistance,
    });
  }

  // 4. Provenance-Safe Clustering & Merging (Section 9)
  const clustered = clusterEmp003ZonesSafe(zones, cfg);
  return {
    pivots,
    zones: clustered,
    rejectedCandidates,
    atrBlocked: false,
  };
}

/**
 * Clustering & Zone Merging (Section 9):
 * - Evaluates IoU >= threshold (0.50), midpoint distance/ATR <= 0.50, type polarity, timeframe, detection method, source identity.
 * - NEVER merges conflicting supply and demand identities automatically.
 * - Preserves Cluster ID, all Parent Zone IDs, original boundaries, and merge reason.
 */
export function clusterEmp003ZonesSafe(
  zones: Emp003ZoneRecord[],
  cfg: Emp003SystemConfig
): Emp003ZoneRecord[] {
  const result: Emp003ZoneRecord[] = [];
  const consumed = new Set<string>();

  for (let i = 0; i < zones.length; i++) {
    const a = zones[i];
    if (consumed.has(a.zone_id)) continue;
    if (a.contextual_only) {
      result.push(a);
      continue;
    }

    const group: Emp003ZoneRecord[] = [a];
    for (let j = i + 1; j < zones.length; j++) {
      const b = zones[j];
      if (consumed.has(b.zone_id) || b.contextual_only) continue;

      // Never merge conflicting Supply vs Demand / Resistance vs Support identities
      const bothSupplySide = isSupplyOrResistance(a.type) && isSupplyOrResistance(b.type);
      const bothDemandSide = isDemandOrSupport(a.type) && isDemandOrSupport(b.type);
      if (!bothSupplySide && !bothDemandSide) continue;

      // Same timeframe & dataset provenance guard
      if (a.timeframe !== b.timeframe || a.dataset_id !== b.dataset_id) continue;

      // IoU alone must NEVER trigger merge: also check ATR-normalized midpoint distance & method compatibility
      const iou = computeIntervalIoU(a.lower_boundary, a.upper_boundary, b.lower_boundary, b.upper_boundary);
      const midDistAtr = Math.abs(a.midpoint - b.midpoint) / Math.max(0.01, a.atr_at_creation);
      const sameCategoryMethod =
        a.detection_method === b.detection_method ||
        (a.type === b.type);

      if (iou >= cfg.iouMergeThreshold && midDistAtr <= 0.5 && sameCategoryMethod) {
        group.push(b);
        consumed.add(b.zone_id);
      }
    }

    if (group.length === 1) {
      result.push(a);
      continue;
    }

    // Create Cluster record preserving all Parent Zone IDs and original boundaries
    const clusterId = `E3CLU-${a.timeframe}-${crypto
      .createHash('sha256')
      .update(group.map((g) => g.zone_id).join('|'))
      .digest('hex')
      .slice(0, 8)
      .toUpperCase()}`;

    const mergedLower = Math.min(...group.map((g) => g.lower_boundary));
    const mergedUpper = Math.max(...group.map((g) => g.upper_boundary));
    const mergedMid = Number(((mergedLower + mergedUpper) / 2).toFixed(3));
    const mergedWidth = Number((mergedUpper - mergedLower).toFixed(2));
    const latestKnown = group
      .map((g) => g.known_at_time)
      .sort()
      .slice(-1)[0];
    const earliestOrigin = group
      .map((g) => g.origin_time)
      .sort()[0];
    const isSup = isSupplyOrResistance(a.type);
    const mergedInv = isSup
      ? Number((mergedUpper + a.invalidation_alpha * a.atr_at_creation).toFixed(2))
      : Number((mergedLower - a.invalidation_alpha * a.atr_at_creation).toFixed(2));

    // Preserve originals as MERGED_INTO_CLUSTER
    for (const parent of group) {
      result.push({
        ...parent,
        cluster_id: clusterId,
        lifecycle_state: 'MERGED_INTO_CLUSTER',
        merge_reason: `Merged into cluster ${clusterId} (IoU>=${cfg.iouMergeThreshold}, midDistATR<=0.50, compatible provenance)`,
      });
    }

    result.push({
      ...a,
      zone_id: clusterId,
      cluster_id: clusterId,
      lower_boundary: mergedLower,
      upper_boundary: mergedUpper,
      midpoint: mergedMid,
      width: mergedWidth,
      normalized_width: Number((mergedWidth / a.atr_at_creation).toFixed(4)),
      invalidation_boundary: mergedInv,
      origin_time: earliestOrigin,
      known_at_time: latestKnown,
      creation_time: latestKnown,
      lifecycle_state: 'ACTIVE',
      parent_zone_ids: group.flatMap((g) => g.parent_zone_ids),
      merge_reason: `Clustered ${group.length} same-polarity zones (${group.map((g) => g.zone_id).join(', ')}) with IoU>=${cfg.iouMergeThreshold}`,
      evidence_references: Array.from(new Set(group.flatMap((g) => g.evidence_references))),
      evidence_vector: {
        ...a.evidence_vector,
        S: Math.min(1, Number((a.evidence_vector.S + 0.15).toFixed(4))),
      },
    });
  }

  return result;
}
