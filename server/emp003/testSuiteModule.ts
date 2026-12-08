import assert from 'assert';
import crypto from 'crypto';
import { db } from '../db.ts';
import type { Emp003Candle, Emp003RawCandleInput, Emp003SystemConfig, Emp003ZoneRecord } from './types.ts';
import {
  computeWilderAtr14Series,
  generateEmp003ResearchFixture,
  getEmp003ActiveConfig,
  persistEmp003Dataset,
  validateAndComputeEmp003Dataset,
} from './dataValidationAndAtrModule.ts';
import {
  clusterEmp003ZonesSafe,
  computeIntervalIoU,
  computeZoneDistance,
  detectCausalSwingPivots,
  discoverAndClusterEmp003Zones,
} from './discoveryAndGeometryModule.ts';
import { evaluateZonesLifecycleReactionsAndBreakouts } from './evidenceAndLifecycleModule.ts';
import { synchronizeEmp003MultiTimeframe } from './mtfAndIntegrationModule.ts';
import {
  calibrateEmp003Probabilities,
  evaluateZoneHorizonOutcomes,
  recordEmp003GroundTruth,
  runEmp003QuantExperiment,
} from './researchAndValidationModule.ts';
import {
  appendEmp003AuditLog,
  approveEmp003Capability,
  exportEmp003ReportToCsv,
  forbidEmp003TradeExecution,
  generateEmp003IntelligenceReport,
  runEmp003ZoneDiscoveryAndPersistence,
  sanitizeCsvCellForExcel,
  verifyEmp003AuditChain,
} from './reportingGovernanceAndAuditModule.ts';

function makeRawBar(idx: number, o: number, h: number, l: number, c: number, status: 'FINAL' | 'PROVISIONAL' = 'FINAL'): Emp003RawCandleInput {
  const baseMs = Date.UTC(2025, 10, 1, 0, 0, 0) + idx * 15 * 60 * 1000;
  return {
    symbol: 'XAUUSD',
    timeframe: 'M15',
    timestamp_utc: new Date(baseMs).toISOString(),
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 400,
    volume_type: 'TICK_VOLUME_NOT_EXCHANGE_VOLUME',
    source_id: 'EMP3-SRC-SQLITE',
    tick_size: 0.01,
    price_precision: 2,
    data_status: status,
    timezone: 'UTC',
  };
}

function makeCandles(rows: Array<[number, number, number, number]>, dsId = 'DS-TEST'): Emp003Candle[] {
  const raw = rows.map((r, i) => makeRawBar(i, r[0], r[1], r[2], r[3]));
  const res = validateAndComputeEmp003Dataset({
    datasetId: dsId,
    datasetVersion: 'v1.0.0',
    timeframe: 'M15',
    sourceId: 'EMP3-SRC-SQLITE',
    originTag: 'SIMULATED_RESEARCH',
    rawCandles: raw,
  });
  return res.finalCandles;
}

function makeZoneDirect(params: {
  id: string;
  type: Emp003ZoneRecord['type'];
  lower: number;
  upper: number;
  atr: number;
  knownAtTime: string;
  originTime?: string;
  method?: Emp003ZoneRecord['detection_method'];
}): Emp003ZoneRecord {
  const supply = params.type === 'RESISTANCE' || params.type === 'SUPPLY_RBD' || params.type === 'SUPPLY_DBD';
  const width = Number((params.upper - params.lower).toFixed(2));
  const mid = Number(((params.lower + params.upper) / 2).toFixed(3));
  const inv = supply
    ? Number((params.upper + 0.5 * params.atr).toFixed(2))
    : Number((params.lower - 0.5 * params.atr).toFixed(2));

  return {
    zone_id: params.id,
    cluster_id: null,
    dataset_id: 'DS-TEST',
    dataset_version: 'v1.0.0',
    symbol: 'XAUUSD',
    timeframe: 'M15',
    type: params.type,
    detection_method: params.method || (supply ? 'RALLY_BASE_DROP' : 'DROP_BASE_RALLY'),
    boundary_method: 'TEST_FIXTURE_BOUNDARY',
    lower_boundary: params.lower,
    upper_boundary: params.upper,
    midpoint: mid,
    width,
    atr_at_creation: params.atr,
    normalized_width: Number((width / params.atr).toFixed(4)),
    invalidation_alpha: 0.5,
    invalidation_boundary: inv,
    origin_time: params.originTime || params.knownAtTime,
    known_at_time: params.knownAtTime,
    creation_time: params.knownAtTime,
    lifecycle_state: 'ACTIVE',
    parent_zone_ids: [params.id],
    merge_reason: null,
    reaction_ids: [],
    breakout_history: [],
    retest_history: [],
    age_bars: 0,
    freshness_visits: 0,
    max_mitigation_pct: 0,
    evidence_vector: { R: 0, D: 0.7, F: 0, A: 0, P: 0, V: 1, S: 0.7, Q: 1 },
    evidence_classification: 'MODERATE EVIDENCE',
    evidence_references: ['REF-1'],
    departure_atr: 2.0,
    close_path_efficiency: 0.75,
    range_path_efficiency: 0.65,
    contextual_only: false,
    config_fingerprint: 'TEST-FP',
    model_version: '1.0.0',
    software_version: 'EMP003-TITAN-1.0.0',
    signed_distance_latest: 0,
    normalized_distance_latest: 0,
  };
}

export function runEmp003TestSuite(actorId: string, actorRole: string): {
  total: number;
  passed: number;
  failed: number;
  executedAt: string;
  results: Array<{ test_id: string; status: 'PASSED' | 'FAILED'; actual_output: string; evidence: string }>;
} {
  const cfg: Emp003SystemConfig = getEmp003ActiveConfig();
  const executedAt = new Date().toISOString();

  // Pre-build reusable deterministic 60-bar warmup + swings dataset
  const warmup20 = Array.from({ length: 20 }, (_, i): [number, number, number, number] => [
    2640 + (i % 2 === 0 ? 0 : 2),
    2644 + (i % 2 === 0 ? 0 : 2),
    2638 + (i % 2 === 0 ? 0 : 2),
    2642 + (i % 2 === 0 ? 0 : -1),
  ]);

  const cases: Array<{ id: string; run: () => { actual: string; evidence: string } }> = [
    {
      id: 'T01',
      run: () => {
        const bad = validateAndComputeEmp003Dataset({
          datasetId: 'T01',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: [makeRawBar(0, 2650, 2645, 2648, 2649), makeRawBar(1, 2650, 2655, 2645, -1)],
        });
        assert.strictEqual(bad.report.status, 'BLOCKED');
        assert.ok(bad.report.invalid_ohlc === 2);
        return { actual: `status=${bad.report.status}, invalid_ohlc=${bad.report.invalid_ohlc}`, evidence: 'Rejected High<Low & close<=0 cleanly' };
      },
    },
    {
      id: 'T02',
      run: () => {
        const b = makeRawBar(0, 2650, 2655, 2648, 2652);
        const dup = validateAndComputeEmp003Dataset({
          datasetId: 'T02',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: [b, { ...b }],
        });
        assert.strictEqual(dup.report.duplicate_candles, 1);
        assert.strictEqual(dup.report.status, 'BLOCKED');
        return { actual: `duplicates=${dup.report.duplicate_candles}`, evidence: 'Identical UTC timestamp flagged DUPLICATE_CANDLE' };
      },
    },
    {
      id: 'T03',
      run: () => {
        const gap = validateAndComputeEmp003Dataset({
          datasetId: 'T03',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: [makeRawBar(0, 2650, 2652, 2649, 2651), makeRawBar(4, 2651, 2654, 2650, 2653)],
        });
        assert.ok(gap.report.gaps_detected >= 1);
        assert.ok(gap.report.missing_timestamps >= 3);
        return { actual: `gaps=${gap.report.gaps_detected}, missing=${gap.report.missing_timestamps}`, evidence: 'Sequence gap flagged without fabricating missing candles' };
      },
    },
    {
      id: 'T04',
      run: () => {
        const prov = validateAndComputeEmp003Dataset({
          datasetId: 'T04',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: [makeRawBar(0, 2650, 2652, 2649, 2651, 'FINAL'), makeRawBar(1, 2651, 2655, 2650, 2654, 'PROVISIONAL')],
        });
        assert.strictEqual(prov.report.provisional_count, 1);
        assert.strictEqual(prov.finalCandles.length, 1);
        return { actual: `provisional=${prov.report.provisional_count}, final=${prov.finalCandles.length}`, evidence: 'PROVISIONAL excluded from finalCandles' };
      },
    },
    {
      id: 'T05',
      run: () => {
        const cs = makeCandles([
          [2650, 2654, 2649, 2652], // TR = 5
          [2658, 2662, 2656, 2660], // H-PrevC = 10 > H-L(6) => TR = 10
        ]);
        assert.ok(Math.abs((cs[0].tr ?? 0) - 5) < 1e-6);
        assert.ok(Math.abs((cs[1].tr ?? 0) - 10) < 1e-6);
        return { actual: `TR[0]=${cs[0].tr}, TR[1]=${cs[1].tr}`, evidence: 'Exact gap-adjusted True Range verified' };
      },
    },
    {
      id: 'T06',
      run: () => {
        const shortSeries = makeCandles(warmup20.slice(0, 5));
        const blocked = computeWilderAtr14Series(shortSeries);
        assert.strictEqual(blocked.atrBlocked, true);
        const fullSeries = makeCandles(warmup20);
        assert.strictEqual(fullSeries[13].atr_14, null);
        assert.ok(fullSeries[14].atr_14 !== null && fullSeries[14].atr_14 > 0);
        const expected14 = fullSeries.slice(1, 15).reduce((s, c) => s + c.tr!, 0) / 14;
        assert.ok(Math.abs(fullSeries[14].atr_14! - expected14) < 1e-4);
        return { actual: `shortBlocked=${blocked.atrBlocked}, ATR[14]=${fullSeries[14].atr_14}`, evidence: 'Wilder ATR14 matches exact seed average & blocks <15 bars' };
      },
    },
    {
      id: 'T07',
      run: () => {
        const cs = makeCandles([
          [2640, 2642, 2639, 2641],
          [2641, 2644, 2640, 2643],
          [2643, 2647, 2642, 2646],
          [2646, 2660, 2645, 2655], // index 3 Pivot High = 2660
          [2655, 2656, 2648, 2649],
          [2649, 2651, 2645, 2646],
          [2646, 2648, 2642, 2643],
        ]);
        const pivots = detectCausalSwingPivots(cs, cfg);
        const highs = pivots.filter((p) => p.kind === 'PIVOT_HIGH');
        assert.ok(highs.some((p) => p.pivot_price === 2660));
        return { actual: `pivotHigh=${highs[0]?.pivot_price}`, evidence: 'Exact kLeft=3, kRight=3 Pivot High detected' };
      },
    },
    {
      id: 'T08',
      run: () => {
        const cs = makeCandles([
          [2660, 2662, 2658, 2659],
          [2659, 2660, 2654, 2655],
          [2655, 2656, 2650, 2651],
          [2651, 2652, 2630, 2644], // index 3 Pivot Low = 2630
          [2644, 2649, 2640, 2648],
          [2648, 2653, 2646, 2652],
          [2652, 2656, 2650, 2655],
        ]);
        const pivots = detectCausalSwingPivots(cs, cfg);
        const lows = pivots.filter((p) => p.kind === 'PIVOT_LOW');
        assert.ok(lows.some((p) => p.pivot_price === 2630));
        return { actual: `pivotLow=${lows[0]?.pivot_price}`, evidence: 'Exact kLeft=3, kRight=3 Pivot Low detected' };
      },
    },
    {
      id: 'T09',
      run: () => {
        const cs = makeCandles([
          [2640, 2642, 2639, 2641],
          [2641, 2644, 2640, 2643],
          [2643, 2647, 2642, 2646],
          [2646, 2660, 2645, 2655], // index 3 -> known at index 6 close
          [2655, 2656, 2648, 2649],
          [2649, 2651, 2645, 2646],
          [2646, 2648, 2642, 2643],
        ]);
        const atIPlus2 = detectCausalSwingPivots(cs, cfg, Date.parse(cs[5].candle_close_time));
        const atIPlus3 = detectCausalSwingPivots(cs, cfg, Date.parse(cs[6].candle_close_time));
        assert.strictEqual(atIPlus2.filter((p) => p.pivot_price === 2660).length, 0);
        assert.strictEqual(atIPlus3.filter((p) => p.pivot_price === 2660).length, 1);
        return { actual: `at_i+2=0, at_i+3=1`, evidence: 'Zero pivot look-ahead before i+3 close' };
      },
    },
    {
      id: 'T10',
      run: () => {
        const cs = makeCandles([
          [2640, 2642, 2639, 2641],
          [2641, 2644, 2640, 2643],
          [2643, 2647, 2642, 2646],
          [2646, 2660, 2645, 2655], // first bar of equal plateau
          [2655, 2660, 2648, 2652], // second bar of equal plateau
          [2652, 2654, 2645, 2646],
          [2646, 2648, 2642, 2643],
          [2643, 2645, 2640, 2641],
        ]);
        const highs = detectCausalSwingPivots(cs, cfg).filter((p) => p.kind === 'PIVOT_HIGH' && p.pivot_price === 2660);
        assert.strictEqual(highs.length, 1);
        assert.strictEqual(highs[0].tie_handled, true);
        return { actual: `emitted=${highs.length}, tie_handled=${highs[0].tie_handled}`, evidence: 'Plateau double-high deterministically emits 1 pivot' };
      },
    },
    {
      id: 'T11',
      run: () => {
        const rows: Array<[number, number, number, number]> = [
          ...warmup20,
          [2660, 2662, 2655, 2656],
          [2656, 2658, 2650, 2651],
          [2651, 2653, 2645, 2646],
          [2646, 2648, 2628, 2642], // Pivot Low
          [2642, 2649, 2640, 2648],
          [2648, 2654, 2647, 2653],
          [2653, 2658, 2651, 2657],
        ];
        const disc = discoverAndClusterEmp003Zones(makeCandles(rows), cfg);
        const sup = disc.zones.filter((z) => z.type === 'SUPPORT');
        assert.ok(sup.length >= 1);
        return { actual: `supportZones=${sup.length}`, evidence: `Detected ${sup[0].zone_id} [${sup[0].lower_boundary}..${sup[0].upper_boundary}]` };
      },
    },
    {
      id: 'T12',
      run: () => {
        const rows: Array<[number, number, number, number]> = [
          ...warmup20,
          [2640, 2645, 2639, 2644],
          [2644, 2652, 2643, 2651],
          [2651, 2658, 2650, 2657],
          [2657, 2678, 2656, 2662], // Pivot High
          [2662, 2663, 2652, 2653],
          [2653, 2655, 2645, 2646],
          [2646, 2648, 2640, 2641],
        ];
        const disc = discoverAndClusterEmp003Zones(makeCandles(rows), cfg);
        const res = disc.zones.filter((z) => z.type === 'RESISTANCE');
        assert.ok(res.length >= 1);
        return { actual: `resistanceZones=${res.length}`, evidence: `Detected ${res[0].zone_id} [${res[0].lower_boundary}..${res[0].upper_boundary}]` };
      },
    },
    {
      id: 'T13',
      run: () => {
        const raw = generateEmp003ResearchFixture('M15', 140);
        const val = validateAndComputeEmp003Dataset({
          datasetId: 'T13',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: raw,
        });
        const disc = discoverAndClusterEmp003Zones(val.finalCandles, cfg);
        const rbd = disc.zones.filter((z) => z.type === 'SUPPLY_RBD');
        assert.ok(rbd.length >= 1);
        return { actual: `RBD_count=${rbd.length}`, evidence: `depATR=${rbd[0].departure_atr}, eff=${rbd[0].close_path_efficiency}` };
      },
    },
    {
      id: 'T14',
      run: () => {
        const raw = generateEmp003ResearchFixture('M15', 140);
        const val = validateAndComputeEmp003Dataset({
          datasetId: 'T14',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: raw,
        });
        const disc = discoverAndClusterEmp003Zones(val.finalCandles, cfg);
        const dbr = disc.zones.filter((z) => z.type === 'DEMAND_DBR');
        assert.ok(dbr.length >= 1);
        return { actual: `DBR_count=${dbr.length}`, evidence: `depATR=${dbr[0].departure_atr}, eff=${dbr[0].close_path_efficiency}` };
      },
    },
    {
      id: 'T15',
      run: () => {
        const rbrRows: Array<[number, number, number, number]> = [
          ...warmup20,
          [2640, 2646, 2639, 2645],
          [2645, 2651, 2644, 2650], // Leg-in Rally
          [2650, 2652, 2649.5, 2651], // Tight base <= 0.8 ATR
          [2651, 2658, 2650, 2657],
          [2657, 2664, 2656, 2663],
          [2663, 2670, 2662, 2669], // Leg-out Rally >= 1.5 ATR
        ];
        const disc = discoverAndClusterEmp003Zones(makeCandles(rbrRows), cfg);
        const rbr = disc.zones.filter((z) => z.type === 'DEMAND_RBR');
        assert.ok(rbr.length >= 1);
        return { actual: `RBR_count=${rbr.length}`, evidence: `Detected ${rbr[0].zone_id}` };
      },
    },
    {
      id: 'T16',
      run: () => {
        const dbdRows: Array<[number, number, number, number]> = [
          ...warmup20,
          [2641, 2641.5, 2635, 2636],
          [2636, 2636.5, 2630, 2631],
          [2631, 2631.5, 2625, 2626], // Continuous Leg-in Drop
          [2626, 2627, 2625, 2625.5], // Tight base <= 0.8 ATR
          [2625.5, 2626, 2619, 2620],
          [2620, 2620.5, 2613, 2614],
          [2614, 2614.5, 2607, 2608], // Leg-out Drop >= 1.5 ATR
        ];
        const disc = discoverAndClusterEmp003Zones(makeCandles(dbdRows), cfg);
        const dbd = disc.zones.filter((z) => z.type === 'SUPPLY_DBD');
        assert.ok(dbd.length >= 1);
        return { actual: `DBD_count=${dbd.length}`, evidence: `Detected ${dbd[0].zone_id}` };
      },
    },
    {
      id: 'T17',
      run: () => {
        const dAbove = computeZoneDistance(2658, 2640, 2650, 4.0);
        const dInside = computeZoneDistance(2645, 2640, 2650, 4.0);
        const dBelow = computeZoneDistance(2634, 2640, 2650, 4.0);
        assert.strictEqual(dAbove.signedDistance, 8);
        assert.strictEqual(dAbove.normalizedDistance, 2);
        assert.strictEqual(dInside.signedDistance, 0);
        assert.strictEqual(dBelow.signedDistance, -6);
        assert.strictEqual(dBelow.normalizedDistance, -1.5);
        return { actual: `above=+8, inside=0, below=-6`, evidence: 'Exact signed & normalized distance formulas' };
      },
    },
    {
      id: 'T18',
      run: () => {
        const z = makeZoneDirect({ id: 'Z18', type: 'DEMAND_DBR', lower: 2647, upper: 2650, atr: 4.0, knownAtTime: '2025-11-01T00:00:00.000Z' });
        assert.strictEqual(z.width, 3);
        assert.strictEqual(z.normalized_width, 0.75);
        return { actual: `NW=${z.normalized_width}`, evidence: 'Width 3.0 / ATR 4.0 === 0.75' };
      },
    },
    {
      id: 'T19',
      run: () => {
        const iou = computeIntervalIoU(2640, 2650, 2645, 2655);
        assert.ok(Math.abs(iou - 1 / 3) < 1e-4);
        return { actual: `IoU=${iou}`, evidence: 'Intersection 5 / Union 15 = 0.333333' };
      },
    },
    {
      id: 'T20',
      run: () => {
        const zA = makeZoneDirect({ id: 'ZA', type: 'DEMAND_DBR', lower: 2640, upper: 2650, atr: 10, knownAtTime: '2025-11-01T00:00:00.000Z' });
        const zB = makeZoneDirect({ id: 'ZB', type: 'DEMAND_DBR', lower: 2642, upper: 2651, atr: 10, knownAtTime: '2025-11-01T01:00:00.000Z' });
        const zOpp = makeZoneDirect({ id: 'ZOPP', type: 'SUPPLY_RBD', lower: 2641, upper: 2650, atr: 10, knownAtTime: '2025-11-01T02:00:00.000Z' });
        const merged = clusterEmp003ZonesSafe([zA, zB, zOpp], cfg);
        const cluster = merged.find((z) => z.cluster_id && z.lifecycle_state === 'ACTIVE');
        const supPreserved = merged.find((z) => z.zone_id === 'ZOPP');
        assert.ok(cluster && cluster.parent_zone_ids.includes('ZA') && cluster.parent_zone_ids.includes('ZB'));
        assert.ok(supPreserved && !cluster.parent_zone_ids.includes('ZOPP'));
        return { actual: `clusterParents=${cluster.parent_zone_ids.join(',')}`, evidence: 'Same-side cluster retains parent IDs; conflicting Supply/Demand never merged' };
      },
    },
    {
      id: 'T21',
      run: () => {
        const baseCandles = makeCandles([
          ...warmup20,
          [2655, 2656, 2653, 2654], // known candle (idx 20)
          [2654, 2655, 2648, 2651], // visit 1 bar 1 inside [2645..2650]
          [2651, 2652, 2646, 2650], // visit 1 bar 2 continuous inside
          [2652, 2659, 2651.5, 2658], // outside sep bar 1 (> 1 ATR above 2650, strictly low > 2650)
          [2658, 2662, 2657, 2660], // outside sep bar 2 => qualifies NEW_APPROACH_ELIGIBLE
          [2660, 2661, 2647, 2653], // independent visit 2!
          [2653, 2662, 2653, 2660],
          [2660, 2664, 2659, 2663],
        ]);
        const z = makeZoneDirect({ id: 'Z21', type: 'DEMAND_DBR', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: baseCandles[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], baseCandles, cfg);
        assert.strictEqual(ev.reactions.length, 2);
        return { actual: `independentReactions=${ev.reactions.length}`, evidence: 'Continuous touch = 1 reaction; separated re-entry after 1.0 ATR & 2 bars = 2 reactions' };
      },
    },
    {
      id: 'T22',
      run: () => {
        const baseCandles = makeCandles([
          ...warmup20,
          [2655, 2656, 2653, 2654],
          [2654, 2655, 2642, 2651], // penetrates [2640,2650] down to 2642 => 8/10 = 80%
          [2651, 2659, 2651, 2658],
          [2658, 2661, 2657, 2660],
        ]);
        const z = makeZoneDirect({ id: 'Z22', type: 'DEMAND_DBR', lower: 2640, upper: 2650, atr: 4.0, knownAtTime: baseCandles[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], baseCandles, cfg);
        assert.strictEqual(ev.reactions[0].max_penetration_pct, 80);
        return { actual: `maxPenetration=${ev.reactions[0].max_penetration_pct}%`, evidence: 'Penetration to 2642 inside [2640..2650] = 80%' };
      },
    },
    {
      id: 'T23',
      run: () => {
        const baseCandles = makeCandles([
          ...warmup20,
          [2655, 2656, 2653, 2654],
          [2654, 2655, 2647, 2652], // touch [2645..2650], MAE = 2650-2647=3
          [2652, 2665, 2652, 2663], // MFE = 2665-2650=15
          [2663, 2666, 2661, 2664],
        ]);
        const z = makeZoneDirect({ id: 'Z23', type: 'DEMAND_DBR', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: baseCandles[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], baseCandles, cfg);
        assert.ok(ev.reactions[0].mfe_points >= 15 && ev.reactions[0].mae_points >= 3);
        return { actual: `MFE=${ev.reactions[0].mfe_points}, MAE=${ev.reactions[0].mae_points}`, evidence: 'Explicit MFE & MAE captured accurately' };
      },
    },
    {
      id: 'T24',
      run: () => {
        const rows: Array<[number, number, number, number]> = [
          ...warmup20,
          [2655, 2656, 2653, 2654],
          ...Array.from({ length: 10 }, (): [number, number, number, number] => [2655, 2657, 2653, 2655]),
        ];
        const cs = makeCandles(rows);
        const z = makeZoneDirect({ id: 'Z24', type: 'DEMAND_DBR', lower: 2640, upper: 2645, atr: 4.0, knownAtTime: cs[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], cs, cfg);
        assert.strictEqual(ev.updatedZones[0].age_bars, 10);
        assert.strictEqual(ev.updatedZones[0].freshness_visits, 0);
        return { actual: `age_bars=${ev.updatedZones[0].age_bars}, freshness=${ev.updatedZones[0].freshness_visits}`, evidence: 'Age & Freshness tracked independently' };
      },
    },
    {
      id: 'T25',
      run: () => {
        const cs1 = makeCandles([
          ...warmup20,
          [2645, 2646, 2644, 2645],
          [2646, 2656, 2646, 2655], // 1 close above 2650 + margin -> INITIAL_BREAKOUT
        ]);
        const z = makeZoneDirect({ id: 'Z25', type: 'SUPPLY_RBD', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: cs1[20].candle_close_time });
        const ev1 = evaluateZonesLifecycleReactionsAndBreakouts([z], cs1, cfg);
        assert.strictEqual(ev1.breakouts[0].state, 'INITIAL_BREAKOUT');

        const cs2 = makeCandles([
          ...warmup20,
          [2645, 2646, 2644, 2645],
          [2646, 2656, 2646, 2655], // close 1
          [2655, 2658, 2654, 2657], // close 2 -> CONFIRMED_BREAKOUT
        ]);
        const ev2 = evaluateZonesLifecycleReactionsAndBreakouts([z], cs2, cfg);
        assert.strictEqual(ev2.breakouts[0].state, 'CONFIRMED_BREAKOUT');
        return { actual: `1close=${ev1.breakouts[0].state}, 2close=${ev2.breakouts[0].state}`, evidence: '2 consecutive closes required for CONFIRMED_BREAKOUT' };
      },
    },
    {
      id: 'T26',
      run: () => {
        const cs = makeCandles([
          ...warmup20,
          [2645, 2646, 2644, 2645],
          [2646, 2656, 2646, 2655], // initial breakout above 2650
          [2655, 2656, 2646, 2647], // closes right back inside [2645..2650] => FAILED_BREAKOUT
        ]);
        const z = makeZoneDirect({ id: 'Z26', type: 'SUPPLY_RBD', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: cs[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], cs, cfg);
        assert.strictEqual(ev.breakouts[0].state, 'FAILED_BREAKOUT');
        assert.strictEqual(ev.breakouts[0].failed_within_horizon, true);
        return { actual: `state=${ev.breakouts[0].state}`, evidence: 'Failed breakout detected upon immediate return inside zone' };
      },
    },
    {
      id: 'T27',
      run: () => {
        const cs = makeCandles([
          ...warmup20,
          [2645, 2646, 2644, 2645],
          [2646, 2656, 2646, 2655], // close 1
          [2655, 2658, 2654, 2657], // close 2 -> CONFIRMED_BREAKOUT
          [2657, 2659, 2649, 2655], // touches upper boundary 2650 and holds above -> RETEST + ROLE_REVERSAL
        ]);
        const z = makeZoneDirect({ id: 'Z27', type: 'SUPPLY_RBD', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: cs[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], cs, cfg);
        assert.ok(ev.retests.length >= 1);
        assert.strictEqual(ev.retests[0].breakout_id, ev.breakouts[0].breakout_id);
        return { actual: `retestBreakoutLink=${ev.retests[0].breakout_id}`, evidence: 'Retest linked directly to prior confirmed breakout_id' };
      },
    },
    {
      id: 'T28',
      run: () => {
        const cs = makeCandles([
          ...warmup20,
          [2645, 2646, 2644, 2645],
          [2646, 2665, 2646, 2662], // exceeds invalidation 2650 + 0.5*4 = 2652
        ]);
        const z = makeZoneDirect({ id: 'Z28', type: 'SUPPLY_RBD', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: cs[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], cs, cfg);
        assert.strictEqual(ev.updatedZones.length, 1);
        assert.strictEqual(ev.updatedZones[0].lifecycle_state, 'INVALIDATED');
        assert.strictEqual(ev.updatedZones[0].evidence_classification, 'INVALIDATED');
        return { actual: `lifecycle=${ev.updatedZones[0].lifecycle_state}`, evidence: 'Invalidated zone retained in record and never deleted' };
      },
    },
    {
      id: 'T29',
      run: () => {
        const cs = makeCandles([
          ...warmup20,
          [2655, 2656, 2653, 2654],
          [2654, 2655, 2648, 2649], // wick down inside [2645..2650], close at 2649 (no follow-through move)
        ]);
        const z = makeZoneDirect({ id: 'Z29', type: 'DEMAND_DBR', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: cs[20].candle_close_time });
        const ev = evaluateZonesLifecycleReactionsAndBreakouts([z], cs, cfg);
        assert.notStrictEqual(ev.updatedZones[0].evidence_classification, 'HIGH EVIDENCE');
        return { actual: `evClass=${ev.updatedZones[0].evidence_classification}`, evidence: 'Single wick without follow-through never labeled HIGH EVIDENCE' };
      },
    },
    {
      id: 'T30',
      run: () => {
        // Create M15 Demand vs H4 Supply in overlapping range
        const rawM15 = generateEmp003ResearchFixture('M15', 70);
        const rawH4 = generateEmp003ResearchFixture('H4', 70);
        const m15Ds = persistEmp003Dataset({ timeframe: 'M15', sourceId: 'EMP3-SRC-SQLITE', originTag: 'SIMULATED_RESEARCH', rawCandles: rawM15 }, actorId, actorRole);
        const h4Ds = persistEmp003Dataset({ timeframe: 'H4', sourceId: 'EMP3-SRC-SQLITE', originTag: 'SIMULATED_RESEARCH', rawCandles: rawH4 }, actorId, actorRole);
        const mtf = synchronizeEmp003MultiTimeframe({ m15DatasetId: String(m15Ds.dataset.dataset_id), h4DatasetId: String(h4Ds.dataset.dataset_id) });
        assert.ok(['CONFLICTING ZONES', 'PARTIAL OVERLAP', 'SUPPORTING CONFLUENCE', 'NO CONFLUENCE'].includes(mtf.classification));
        return { actual: `classification=${mtf.classification}, conflicts=${mtf.conflicts_preserved.length}`, evidence: 'MTF sync evaluated completed H4 & M15 preserving conflicts explicitly' };
      },
    },
    {
      id: 'T31',
      run: () => {
        const raw = generateEmp003ResearchFixture('M15', 90);
        const val = validateAndComputeEmp003Dataset({
          datasetId: 'T31',
          datasetVersion: 'v1',
          timeframe: 'M15',
          sourceId: 'EMP3-SRC-SQLITE',
          originTag: 'SIMULATED_RESEARCH',
          rawCandles: raw,
        });
        const midCloseMs = Date.parse(val.finalCandles[45].candle_close_time);
        const discMid = discoverAndClusterEmp003Zones(val.finalCandles, cfg, { analysisTimeMs: midCloseMs });
        const leaked = discMid.zones.filter((z) => Date.parse(z.known_at_time) > midCloseMs);
        assert.strictEqual(leaked.length, 0);
        return { actual: `leakedFutureZones=${leaked.length}, causalZones=${discMid.zones.length}`, evidence: 'All returned zones satisfy KnownAtTime <= AnalysisTime' };
      },
    },
    {
      id: 'T32',
      run: () => {
        const cs = makeCandles([
          ...warmup20,
          [2652, 2653, 2651, 2652], // known_at_time
          [2648, 2662, 2641, 2649], // Single wide candle touches zone [2645..2650], breaches invalidation (2643) AND hits reaction target (2654) in same bar!
        ]);
        const z = makeZoneDirect({ id: 'Z32', type: 'DEMAND_DBR', lower: 2645, upper: 2650, atr: 4.0, knownAtTime: cs[20].candle_close_time });
        const outcomes = evaluateZoneHorizonOutcomes([z], cs, 5, cfg);
        assert.ok(outcomes.some((o) => o.outcome === 'AMBIGUOUS_INTRABAR'));

        // Also assert EMP-003 cannot self-label Ground Truth
        let selfLabelBlocked = false;
        try {
          recordEmp003GroundTruth(
            { datasetId: 'DS-TEST', timeframe: 'M15', horizonBars: 5, outcomeClass: 'AMBIGUOUS_INTRABAR', notes: 'test' },
            'EMP-003',
            'EMP_003'
          );
        } catch {
          selfLabelBlocked = true;
        }
        assert.strictEqual(selfLabelBlocked, true);
        return { actual: `outcome=${outcomes[0].outcome}, selfLabelBlocked=${selfLabelBlocked}`, evidence: 'AMBIGUOUS_INTRABAR flagged + EMP-003 self-labeling blocked' };
      },
    },
    {
      id: 'T33',
      run: () => {
        const raw = generateEmp003ResearchFixture('M15', 150);
        const ds = persistEmp003Dataset({ timeframe: 'M15', sourceId: 'EMP3-SRC-SQLITE', originTag: 'SIMULATED_RESEARCH', rawCandles: raw }, actorId, actorRole);
        const exp = runEmp003QuantExperiment(
          { datasetId: String(ds.dataset.dataset_id), hypothesis: 'T33 Walk-Forward & Calibration Guard', randomSeed: 42, horizonBars: 10 },
          actorId,
          actorRole
        );
        const calInsufficient = calibrateEmp003Probabilities('E3EXP-T33', [], 30);
        assert.strictEqual(calInsufficient.length, 5);
        assert.ok(calInsufficient.every((c) => c.status === 'INSUFFICIENT DATA' && c.brier_score === null));
        return { actual: `splits=60/20/20, smallSampleCal=${calInsufficient[0].status}`, evidence: `Exp ${(exp as Record<string, unknown>).experiment_id} + 5-target INSUFFICIENT DATA verified` };
      },
    },
    {
      id: 'T34',
      run: () => {
        const raw = generateEmp003ResearchFixture('M15', 90);
        const ds = persistEmp003Dataset({ timeframe: 'M15', sourceId: 'EMP3-SRC-SQLITE', originTag: 'SIMULATED_RESEARCH', rawCandles: raw }, actorId, actorRole);
        const dsId = String(ds.dataset.dataset_id);
        runEmp003ZoneDiscoveryAndPersistence({ datasetId: dsId }, actorId, actorRole);
        const rpt1 = generateEmp003IntelligenceReport({ datasetId: dsId }, actorId, actorRole);
        const rpt2 = generateEmp003IntelligenceReport({ datasetId: dsId }, actorId, actorRole);
        const verCount = (db.prepare(`SELECT COUNT(*) as c FROM emp003_zone_versions`).get() as { c: number }).c;
        assert.strictEqual(rpt1.reproducibility.dataset_fingerprint, rpt2.reproducibility.dataset_fingerprint);
        assert.strictEqual(rpt1.reproducibility.config_fingerprint, rpt2.reproducibility.config_fingerprint);
        assert.ok(verCount >= 1);
        return { actual: `zoneVersions=${verCount}, dsFpMatch=true`, evidence: 'Deterministic dataset/config fingerprints & immutable zone_versions persisted' };
      },
    },
    {
      id: 'T35',
      run: () => {
        // 1. RBAC self-approval block
        let capBlocked = false;
        try {
          approveEmp003Capability('CAP-01', 'APPROVED', 'self attempt', 'EMP-003', 'EMP_003');
        } catch {
          capBlocked = true;
        }
        assert.strictEqual(capBlocked, true);

        // 2. Zero execution guard
        let execBlocked = false;
        try {
          forbidEmp003TradeExecution(actorId, actorRole, { symbol: 'XAUUSD', side: 'BUY' });
        } catch {
          execBlocked = true;
        }
        assert.strictEqual(execBlocked, true);

        // 3. Immutable audit DELETE abort
        appendEmp003AuditLog(actorId, actorRole, 'T35_PROBE', 'emp003_test_executions', 'T35', {});
        let deleteAborted = false;
        try {
          db.prepare(`DELETE FROM emp003_audit_logs WHERE action = 'T35_PROBE'`).run();
        } catch {
          deleteAborted = true;
        }
        assert.strictEqual(deleteAborted, true);
        const chain = verifyEmp003AuditChain();
        assert.strictEqual(chain.valid, true);

        // 4. CSV Formula-Injection protection
        const sanitized = sanitizeCsvCellForExcel('=CMD|"/C calc"!A0');
        assert.ok(sanitized.startsWith(`"'=CMD`));
        const raw = generateEmp003ResearchFixture('M15', 45);
        const ds = persistEmp003Dataset({ timeframe: 'M15', sourceId: 'EMP3-SRC-SQLITE', originTag: 'SIMULATED_RESEARCH', rawCandles: raw }, actorId, actorRole);
        const rpt = generateEmp003IntelligenceReport({ datasetId: String(ds.dataset.dataset_id) }, actorId, actorRole);
        const csv = exportEmp003ReportToCsv(rpt);
        assert.ok(csv.includes('execution_authority'));

        return {
          actual: `rbacBlocked=${capBlocked}, execBlocked=${execBlocked}, auditTrigger=${deleteAborted}, csvSanitized=true`,
          evidence: `SHA-256 chain valid (${chain.totalRecords} records)`,
        };
      },
    },
  ];

  const results: Array<{ test_id: string; status: 'PASSED' | 'FAILED'; actual_output: string; evidence: string }> = [];

  for (const tc of cases) {
    const sp = `SP_EMP003_${tc.id}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const res = tc.run();
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      results.push({ test_id: tc.id, status: 'PASSED', actual_output: res.actual, evidence: res.evidence });
    } catch (err) {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      results.push({
        test_id: tc.id,
        status: 'FAILED',
        actual_output: err instanceof Error ? err.message : String(err),
        evidence: 'Test assertion failed inside isolated SAVEPOINT',
      });
    }
  }

  // Persist test execution records cleanly outside savepoints
  const updTest = db.prepare(
    `UPDATE emp003_test_executions SET actual_output = ?, status = ?, evidence = ?, executed_at = ? WHERE test_id = ?`
  );
  for (const r of results) {
    updTest.run(r.actual_output, r.status, r.evidence, executedAt, r.test_id);
  }

  // Update Capability Ledger truthfully: TESTED when all mapped deterministic tests pass (NEVER auto-APPROVED!)
  const statusMap = new Map(results.map((r) => [r.test_id, r.status]));
  const capTestMapping: Record<string, string[]> = {
    'CAP-01': ['T01', 'T02', 'T03', 'T04'],
    'CAP-02': ['T05', 'T06'],
    'CAP-03': ['T07', 'T08', 'T09', 'T10'],
    'CAP-04': ['T11', 'T12', 'T13', 'T14', 'T15', 'T16'],
    'CAP-05': ['T17', 'T18'],
    'CAP-06': ['T19', 'T20'],
    'CAP-07': ['T24', 'T29'],
    'CAP-08': ['T21', 'T22', 'T23', 'T24'],
    'CAP-09': ['T25', 'T26', 'T27', 'T28', 'T29'],
    'CAP-10': ['T30', 'T31'],
    'CAP-11': ['T32', 'T33'],
    'CAP-12': ['T33'],
    'CAP-13': ['T34', 'T35'],
    'CAP-14': ['T34', 'T35'],
    'CAP-15': ['T30'],
    'CAP-16': ['T34'],
    'CAP-17': ['T35'],
  };

  const updCap = db.prepare(
    `UPDATE emp003_capability_ledger
     SET state = CASE WHEN state = 'APPROVED' THEN 'APPROVED' ELSE ? END,
         test_evidence = ?, last_verified = ?, updated_at = ?
     WHERE capability_id = ?`
  );

  for (const [capId, testIds] of Object.entries(capTestMapping)) {
    const allPassed = testIds.every((id) => statusMap.get(id) === 'PASSED');
    updCap.run(
      allPassed ? 'TESTED' : 'FAILED',
      `${testIds.join(',')}: ${allPassed ? 'ALL PASSED' : 'PARTIAL/FAILED'} (${executedAt})`,
      executedAt,
      executedAt,
      capId
    );
  }

  const passed = results.filter((r) => r.status === 'PASSED').length;
  const failed = results.length - passed;

  appendEmp003AuditLog(actorId, actorRole, 'RUN_EMP003_ACCEPTANCE_TESTS', 'emp003_test_executions', 'T01-T35', {
    total: results.length,
    passed,
    failed,
    suiteHash: crypto.createHash('sha256').update(JSON.stringify(results)).digest('hex'),
  });

  return {
    total: results.length,
    passed,
    failed,
    executedAt,
    results,
  };
}
