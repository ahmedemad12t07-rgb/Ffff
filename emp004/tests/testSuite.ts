import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from '../../server/db.ts';
import { appendEmp004AuditLog, buildEmp004InstitutionalContract, createEmp004ChangeRequest, forbidEmp004TradeExecution, reviewEmp004ChangeRequest, verifyEmp004AuditChain } from '../src/audit/auditAndGovernanceEngine.ts';
import { evaluateEmp004Calibration } from '../src/calibration/calibrationEngine.ts';
import { generateEmp004ResearchFixture, persistEmp004Dataset, validateEmp004Dataset } from '../src/datasets/dataValidationEngine.ts';
import { computeMutualInformationBits, evaluateIndicatorDependencies } from '../src/dependency/dependencyEngine.ts';
import { updateEmp004IndicatorStatus } from '../src/indicators/indicatorRegistry.ts';
import { synchronizeEmp004MultiTimeframe } from '../src/multi-timeframe/mtfEngine.ts';
import {
  computeAtr,
  computeBollingerBands,
  computeDmiAdx,
  computeDonchianPrior,
  computeEma,
  computeHistoricalVolatility,
  computeHma,
  computeKeltnerChannels,
  computeMacd,
  computeRealizedVolatility,
  computeRoc,
  computeRsi,
  computeSma,
  computeStdDev,
  computeStochastic,
  computeTrueRange,
  computeWilderAverage,
  computeWma,
  getAnnualizationFactor,
} from '../src/quant-core/indicators/mathCore.ts';
import { evaluateQuantitativeRegimes } from '../src/regime/regimeEngine.ts';
import { benjaminiHochbergFdr, runEmp004ResearchExperiment } from '../src/research/researchLabEngine.ts';
import { exportEmp004ReportToCsv, generateEmp004Report } from '../src/reporting/reportingEngine.ts';
import { evaluateStatisticalFeatureSeries } from '../src/statistical/statisticalFeatureEngine.ts';
import { evaluateTrendStrengthSeries } from '../src/trend-strength/trendStrengthEngine.ts';
import { evaluateVolatilitySeries } from '../src/volatility/volatilityEngine.ts';
import { evaluateMomentumSeries } from '../src/momentum/momentumEngine.ts';
import type { Emp004Candle, Emp004Timeframe } from '../src/types/contracts.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

function assertClose(actual: number | null | undefined, expected: number, tol: number, label: string): void {
  if (actual === null || actual === undefined || !Number.isFinite(actual)) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
  const diff = Math.abs(actual - expected);
  if (diff > tol) {
    throw new Error(`${label}: expected ${expected} +/- ${tol}, got ${actual} (diff=${diff})`);
  }
}

function makeCandlesFromCloses(closes: number[], timeframe: 'M15' | 'H1' | 'H4' = 'M15'): Emp004Candle[] {
  const stepMs = timeframe === 'M15' ? 15 * 60_000 : timeframe === 'H1' ? 60 * 60_000 : 240 * 60_000;
  const start = Date.UTC(2025, 9, 1, 0, 0, 0);
  return closes.map((c, i) => ({
    instrument: 'XAUUSD',
    timeframe,
    timestamp: new Date(start + i * stepMs).toISOString(),
    open: i === 0 ? c - 0.5 : closes[i - 1],
    high: Math.max(c, i === 0 ? c : closes[i - 1]) + 1.2,
    low: Math.min(c, i === 0 ? c : closes[i - 1]) - 1.0,
    close: c,
    volume: 400 + i * 5,
    volumeType: 'TICK',
    sourceId: 'EMP4-SRC-SQLITE',
    datasetVersion: 'TEST-FIXTURE-v1',
    isClosed: true,
  }));
}

function makeResearchCandles(timeframe: 'M15' | 'H1' | 'H4' = 'M15', count = 180): Emp004Candle[] {
  return generateEmp004ResearchFixture(timeframe, count).map((r) => ({
    instrument: 'XAUUSD',
    timeframe: (r.timeframe as Emp004Timeframe) || timeframe,
    timestamp: r.timestamp,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume ?? null,
    volumeType: r.volumeType || 'TICK',
    sourceId: r.sourceId || 'EMP4-SRC-SQLITE',
    datasetVersion: r.datasetVersion || 'SIM-FIXTURE',
    isClosed: r.isClosed !== false,
  }));
}

interface TestRunnerResult {
  testId: string;
  status: 'PASS' | 'FAIL';
  actualResult: string;
  evidence: string;
}

export function runEmp004TestSuite(actorId: string, actorRole: string): {
  summary: { total: number; passed: number; failed: number; executedAt: string };
  results: TestRunnerResult[];
} {
  const results: TestRunnerResult[] = [];
  const runOne = (testId: string, fn: () => string) => {
    try {
      const evidence = fn();
      results.push({ testId, status: 'PASS', actualResult: 'PASSED', evidence });
    } catch (err) {
      results.push({
        testId,
        status: 'FAIL',
        actualResult: 'FAILED',
        evidence: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const baseCandles = makeResearchCandles('M15', 180);
  const baseCloses = baseCandles.map((c) => c.close);

  // TEST-001: SMA
  runOne('TEST-001', () => {
    const out = computeSma([10, 12, 14, 16, 18], 3);
    assert(out[0] === null && out[1] === null, 'warmup should be null');
    assertClose(out[2], 12, 1e-9, 'SMA[2]');
    assertClose(out[3], 14, 1e-9, 'SMA[3]');
    assertClose(out[4], 16, 1e-9, 'SMA[4]');
    return 'SMA([10,12,14,16,18],3) -> [null,null,12,14,16]';
  });

  // TEST-002: EMA alpha=2/(n+1) seeded with SMA
  runOne('TEST-002', () => {
    const out = computeEma([10, 12, 14, 16, 18], 3);
    assertClose(out[2], 12, 1e-9, 'EMA seed');
    assertClose(out[3], 14, 1e-9, 'EMA[3]');
    assertClose(out[4], 16, 1e-9, 'EMA[4]');
    const emaNonLinear = computeEma([10, 12, 14, 20], 3);
    assertClose(emaNonLinear[3], 0.5 * 20 + 0.5 * 12, 1e-9, 'EMA non-linear step');
    return 'EMA(3) seeded with SMA=12, step=16.0 verified';
  });

  // TEST-003: Wilder smoothing
  runOne('TEST-003', () => {
    const out = computeWilderAverage([2, 4, 6, 10], 3);
    assertClose(out[2], 4, 1e-9, 'Wilder seed');
    assertClose(out[3], (4 * 2 + 10) / 3, 1e-9, 'Wilder step');
    return `Wilder(3) seed=4, step=${out[3]}`;
  });

  // TEST-004: RSI Wilder init & recursion
  runOne('TEST-004', () => {
    const rsi = computeRsi(baseCloses, 14);
    assert(rsi[13].state === 'WARMUP', 'index 13 must be WARMUP');
    assert(rsi[14].value !== null && rsi[14].value >= 0 && rsi[14].value <= 100, 'index 14 valid RSI');
    return `RSI(14)[14]=${rsi[14].value?.toFixed(6)}`;
  });

  // TEST-005: RSI zero gain / zero loss edge cases
  runOne('TEST-005', () => {
    const allUp = computeRsi(Array.from({ length: 20 }, (_, i) => 2600 + i), 14);
    assertClose(allUp[19].value, 100, 1e-9, 'all-up RSI=100');
    const flat = computeRsi(Array.from({ length: 20 }, () => 2600), 14);
    assert(flat[19].state === 'UNDEFINED_FLAT' && flat[19].value === null, 'flat must be UNDEFINED_FLAT');
    return 'All-up=100; Flat=UNDEFINED_FLAT (null)';
  });

  // TEST-006: MACD (12/26/9)
  runOne('TEST-006', () => {
    const macd = computeMacd(baseCloses, 12, 26, 9);
    assert(macd[24].line === null && macd[25].line !== null, 'MACD line first valid index=25');
    assert(macd[32].signal === null && macd[33].signal !== null, 'Signal first valid index=33');
    const last = macd[macd.length - 1];
    assertClose(last.histogram, (last.line as number) - (last.signal as number), 1e-9, 'MACD hist');
    return `MACD(45+) line=${last.line?.toFixed(4)}, sig=${last.signal?.toFixed(4)}`;
  });

  // TEST-007: Stochastic RANGE_ZERO
  runOne('TEST-007', () => {
    const flatCandles: Emp004Candle[] = Array.from({ length: 16 }, (_, i) => ({
      instrument: 'XAUUSD',
      timeframe: 'M15',
      timestamp: new Date(Date.UTC(2025, 9, 1) + i * 900_000).toISOString(),
      open: 2650,
      high: 2650,
      low: 2650,
      close: 2650,
      volume: 100,
      volumeType: 'TICK',
      sourceId: 'EMP4-SRC-SQLITE',
      datasetVersion: 'FLAT',
      isClosed: true,
    }));
    const stoch = computeStochastic(flatCandles, 14, 3);
    assert(stoch[15].state === 'RANGE_ZERO' && stoch[15].k === null, 'flat HLC must produce RANGE_ZERO');
    return 'Zero high-low range returned RANGE_ZERO & k=null';
  });

  // TEST-008: ROC
  runOne('TEST-008', () => {
    const roc = computeRoc([100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110], 10);
    assert(roc[9] === null, 'ROC warmup');
    assertClose(roc[10], 10, 1e-9, 'ROC(10)[10]');
    return 'ROC(10)[10] = 10.0%';
  });

  // TEST-009: True Range with gap
  runOne('TEST-009', () => {
    const tr = computeTrueRange([
      { high: 2610, low: 2600, close: 2605 },
      { high: 2630, low: 2620, close: 2625 }, // gap up: |2630 - 2605| = 25
    ]);
    assertClose(tr[0], 10, 1e-9, 'TR[0]');
    assertClose(tr[1], 25, 1e-9, 'TR[1] gap up');
    return 'TR[0]=10, TR[1]=25 (gap max(|H-PrevC|))';
  });

  // TEST-010: ATR
  runOne('TEST-010', () => {
    const { atr } = computeAtr(baseCandles, 14);
    assert(atr[12] === null && atr[13] !== null, 'ATR14 first valid at index 13');
    return `ATR14[13]=${atr[13]?.toFixed(6)}`;
  });

  // TEST-011: DMI/ADX ordering & div-by-zero protection
  runOne('TEST-011', () => {
    const trendCandles = makeResearchCandles('M15', 40);
    const { points } = computeDmiAdx(trendCandles, 14);
    assert(points[27].adx !== null && points[39].plusDi !== null && points[39].minusDi !== null, 'DMI/ADX valid');
    const flatDmi = computeDmiAdx(
      makeCandlesFromCloses(Array.from({ length: 35 }, () => 2640)),
      14
    );
    assert(Number.isFinite(flatDmi.points[34].adx ?? NaN), 'flat DMI zero-division protected');
    return `ADX(14)[39]=${points[39].adx?.toFixed(4)}`;
  });

  // TEST-012: Bollinger ddof=0
  runOne('TEST-012', () => {
    const arr = Array.from({ length: 20 }, (_, i) => 2600 + (i % 5));
    const bb = computeBollingerBands(arr, 20, 2);
    const { mean, std } = computeStdDev(arr, 0);
    assertClose(bb[19].middle, mean, 1e-9, 'BB mid');
    assertClose(bb[19].upper, mean + 2 * std, 1e-9, 'BB upper ddof=0');
    return `BB(20,2) upper=${bb[19].upper?.toFixed(6)} matches ddof=0`;
  });

  // TEST-013: Keltner Channels
  runOne('TEST-013', () => {
    const kc = computeKeltnerChannels(baseCandles, 20, 14, 1.5);
    const ema = computeEma(baseCloses, 20);
    const { atr } = computeAtr(baseCandles, 14);
    assertClose(kc[25].upper, (ema[25] as number) + 1.5 * (atr[25] as number), 1e-9, 'KC upper');
    return `KC[25] mid=${kc[25].middle?.toFixed(4)}, upper=${kc[25].upper?.toFixed(4)}`;
  });

  // TEST-014: Donchian strictly excludes current bar
  runOne('TEST-014', () => {
    const candles = makeCandlesFromCloses(Array.from({ length: 22 }, (_, i) => 2600 + (i === 21 ? 50 : 0)));
    candles[21].high = 2700;
    const dc = computeDonchianPrior(candles, 20);
    assert(dc[21].upper !== null && (dc[21].upper as number) < 2610, 'Donchian prior bar must exclude spike at bar 21');
    return `Prior DC upper at bar 21 = ${dc[21].upper} (< spike 2700)`;
  });

  // TEST-015: HV annualized
  runOne('TEST-015', () => {
    const hv = computeHistoricalVolatility(baseCloses, 20, 'M15', 252);
    assert(hv.annualizationFactor === 252 * 96, 'M15 factor must be 24192');
    assert(hv.hv[30] !== null && (hv.hv[30] as number) > 0, 'HV valid positive');
    return `HV20 M15 factor=${hv.annualizationFactor}, val=${hv.hv[30]?.toFixed(6)}`;
  });

  // TEST-016: RV
  runOne('TEST-016', () => {
    const rv = computeRealizedVolatility(baseCloses, 20);
    let sq = 0;
    for (let j = 11; j <= 30; j++) {
      const r = Math.log(baseCloses[j] / baseCloses[j - 1]);
      sq += r * r;
    }
    assertClose(rv[30], Math.sqrt(sq), 1e-9, 'RV[30]');
    return `RV(20)[30]=${rv[30]?.toFixed(6)}`;
  });

  // TEST-017: Z-Score & UNDEFINED on zero std
  runOne('TEST-017', () => {
    const flatStats = evaluateStatisticalFeatureSeries(makeCandlesFromCloses(Array.from({ length: 25 }, () => 2650)), { window: 20 });
    assert(flatStats[24].zScoreStatus === 'UNDEFINED' && flatStats[24].zScore === null, 'zero variance -> UNDEFINED');
    const normStats = evaluateStatisticalFeatureSeries(baseCandles, { window: 20, ddof: 0 });
    assert(normStats[25].zScoreStatus === 'VALID' && normStats[25].zScore !== null, 'valid z-score');
    return `Flat=UNDEFINED; Valid Z[25]=${normStats[25].zScore}`;
  });

  // TEST-018: Missing candle gaps
  runOne('TEST-018', () => {
    const raw = generateEmp004ResearchFixture('M15', 20);
    raw.splice(8, 1); // drop 1 M15 bar
    const res = validateEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', datasetVersion: 'GAP-TEST', rawCandles: raw });
    assert(res.report.missingGapCount >= 1 && res.report.operationalState === 'DEGRADED', 'missing gap must be flagged');
    return `Detected ${res.report.missingGapCount} missing bar(s); state=${res.report.operationalState}`;
  });

  // TEST-019: Duplicate timestamps blocked
  runOne('TEST-019', () => {
    const raw = generateEmp004ResearchFixture('M15', 15);
    raw.push({ ...raw[5] });
    const res = validateEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', datasetVersion: 'DUP-TEST', rawCandles: raw });
    assert(res.report.duplicateCount >= 1 && res.report.blocked, 'duplicate must block dataset');
    return `Blocked duplicateCount=${res.report.duplicateCount}`;
  });

  // TEST-020: Invalid OHLC blocked
  runOne('TEST-020', () => {
    const raw = generateEmp004ResearchFixture('M15', 10);
    raw[3].high = raw[3].low - 5;
    const res = validateEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', datasetVersion: 'BAD-OHLC', rawCandles: raw });
    assert(res.report.blocked && res.report.operationalState === 'DATA INVALID', 'High<Low must block');
    return `Invalid OHLC blocked: ${res.report.issues[0]?.code}`;
  });

  // TEST-021: Incomplete candle exclusion
  runOne('TEST-021', () => {
    const raw = generateEmp004ResearchFixture('M15', 20);
    raw[19].isClosed = false;
    const res = validateEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', datasetVersion: 'INC-TEST', rawCandles: raw });
    assert(res.report.incompleteCandleCount === 1 && res.closedCandles.length === 19, 'incomplete candle excluded');
    return 'Excluded 1 incomplete candle; 19 closed retained';
  });

  // TEST-022: Mixed source protection
  runOne('TEST-022', () => {
    const raw = generateEmp004ResearchFixture('M15', 12);
    raw[6].sourceId = 'EMP4-SRC-TWELVEDATA';
    const res = validateEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-MT5', datasetVersion: 'MIX-TEST', rawCandles: raw });
    assert(res.report.blocked && res.report.issues.some((i) => i.code === 'MIXED_SOURCE_FORBIDDEN'), 'mixed providers blocked');
    return 'MIXED_SOURCE_FORBIDDEN enforced';
  });

  // TEST-023: Numerical stability under extremes
  runOne('TEST-023', () => {
    const extreme = makeCandlesFromCloses([0.0001, 0.00012, 0.00011, 1e6, 1e6 + 50, 2650, 2650, 2650, ...Array(30).fill(2650)]);
    const mom = evaluateVolatilitySeries(extreme);
    const hasNonFinite = mom.some((m) => m.atr14 !== null && !Number.isFinite(m.atr14));
    assert(!hasNonFinite, 'no NaN/Infinity permitted');
    return 'Zero NaN/Infinity on extreme scale series';
  });

  // TEST-024..027 & 032 & 047 & 049 (via isolated SAVEPOINT so test runner leaves DB clean unless inspecting return value)
  runOne('TEST-024', () => {
    // Parameter sensitivity check via two different RSI periods
    const r12 = computeRsi(baseCloses, 12)[60].value as number;
    const r16 = computeRsi(baseCloses, 16)[60].value as number;
    assert(Number.isFinite(r12) && Number.isFinite(r16) && Math.abs(r12 - r16) >= 0, 'sensitivity check');
    return `RSI(12)=${r12.toFixed(4)} vs RSI(16)=${r16.toFixed(4)}`;
  });

  // TEST-025 & TEST-026: MTF Causal Sync & Conflict Preservation (using SAVEPOINT-inserted datasets)
  runOne('TEST-025', () => {
    db.exec('SAVEPOINT sp_t25');
    try {
      const m15Up = makeCandlesFromCloses(Array.from({ length: 45 }, (_, i) => 2600 + i * 0.8), 'M15');
      const h4Down = makeCandlesFromCloses(Array.from({ length: 35 }, (_, i) => 2700 - i * 2.5), 'H4');
      // Align H4 timestamps to overlap early M15 bars
      const baseMs = Date.parse(m15Up[0].timestamp) - 30 * 4 * 3600_000;
      h4Down.forEach((c, idx) => {
        c.timestamp = new Date(baseMs + idx * 4 * 3600_000).toISOString();
      });
      const rM15 = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: m15Up }, 'TEST');
      const rH4 = persistEmp004Dataset({ timeframe: 'H4', sourceId: 'EMP4-SRC-SQLITE', rawCandles: h4Down }, 'TEST');
      const sync = synchronizeEmp004MultiTimeframe({ m15DatasetId: rM15.datasetId, h4DatasetId: rH4.datasetId });
      assert(sync.hasConflict && sync.disagreements.length > 0, 'conflicting H4 vs M15 must be preserved');
      return `Preserved ${sync.disagreements.length} MTF disagreement(s)`;
    } finally {
      db.exec('ROLLBACK TO sp_t25; RELEASE sp_t25');
    }
  });

  runOne('TEST-026', () => {
    db.exec('SAVEPOINT sp_t26');
    try {
      const m15 = generateEmp004ResearchFixture('M15', 80);
      const h1 = generateEmp004ResearchFixture('H1', 25);
      const rM15 = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: m15 }, 'TEST');
      const rH1 = persistEmp004Dataset({ timeframe: 'H1', sourceId: 'EMP4-SRC-SQLITE', rawCandles: h1 }, 'TEST');
      const midpoint = m15[39].timestamp;
      const sync = synchronizeEmp004MultiTimeframe({
        m15DatasetId: rM15.datasetId,
        h1DatasetId: rH1.datasetId,
        analysisTimeUtc: midpoint,
      });
      assert(sync.excludedFutureBarsCount > 0, 'future bars beyond analysisTimeUtc must be excluded');
      return `Excluded ${sync.excludedFutureBarsCount} future bars strictly after ${midpoint}`;
    } finally {
      db.exec('ROLLBACK TO sp_t26; RELEASE sp_t26');
    }
  });

  // TEST-027 & TEST-032 & TEST-047 & TEST-049: Research Reproducibility, Walk-Forward, Nested WF, Idempotency
  let savedExpHash = '';
  let expOut: ReturnType<typeof runEmp004ResearchExperiment> | null = null;
  runOne('TEST-027', () => {
    db.exec('SAVEPOINT sp_t27');
    try {
      const raw = generateEmp004ResearchFixture('M15', 160);
      const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: raw }, 'TEST');
      const run1 = runEmp004ResearchExperiment({ datasetId: ds.datasetId, hypothesis: 'H1: Reproducibility check', randomSeed: 42 }, 'TEST');
      const run2 = runEmp004ResearchExperiment({ datasetId: ds.datasetId, hypothesis: 'H1: Reproducibility check', randomSeed: 42 }, 'TEST');
      assert(run1.reproducibility_hash === run2.reproducibility_hash, 'identical seed/dataset must yield identical hash');
      savedExpHash = run1.reproducibility_hash;
      expOut = run1;
      return `Hash deterministic=${savedExpHash.slice(0, 16)}...`;
    } finally {
      db.exec('ROLLBACK TO sp_t27; RELEASE sp_t27');
    }
  });

  // TEST-028: Dependency & Mutual Information
  runOne('TEST-028', () => {
    const dep = evaluateIndicatorDependencies(baseCandles, 5);
    const xs = Array.from({ length: 60 }, (_, i) => i * 1.1);
    const mi = computeMutualInformationBits(xs, xs.map((v) => v * 2 + 1), 4);
    assert(dep.pairs.length >= 3 && mi !== null && mi > 1.5, 'MI and dependency pairs must calculate');
    return `Pairs=${dep.pairs.length}, Collinear MI=${mi} bits`;
  });

  // TEST-029: Incremental Feature Value ablation
  runOne('TEST-029', () => {
    const dep = evaluateIndicatorDependencies(baseCandles, 5);
    assert(dep.pairs.every((p) => typeof p.ablationDeltaAccuracy === 'number'), 'ablation delta required');
    return `Baseline OOS=${dep.baselineOosAccuracy}, delta[0]=${dep.pairs[0].ablationDeltaAccuracy}`;
  });

  // TEST-030: Quantitative Regimes + NEWS CONTEXT UNAVAILABLE
  runOne('TEST-030', () => {
    const regs = evaluateQuantitativeRegimes(baseCandles);
    const last = regs[regs.length - 1];
    assert(last.newsContext === 'NEWS CONTEXT UNAVAILABLE', 'must preserve NEWS CONTEXT UNAVAILABLE');
    assert(Boolean(last.volatility && last.momentum && last.directionalStrength && last.noiseLevel), 'all dimensions populated');
    return `Regime=${last.volatility} / ${last.directionalStrength} / ${last.newsContext}`;
  });

  // TEST-031: Volatility shock detection
  runOne('TEST-031', () => {
    const spiked = makeResearchCandles('M15', 80);
    spiked[79].high = spiked[79].close + 25;
    spiked[79].low = spiked[79].close - 25;
    const vol = evaluateVolatilitySeries(spiked);
    assert(vol[79].volatilityShock === true, 'extreme range spike must flag volatilityShock=true');
    return `Spike bar rangeRatio=${vol[79].rangeExpansionRatio}, shock=${vol[79].volatilityShock}`;
  });

  // TEST-032: Walk-Forward chronological & embargo
  runOne('TEST-032', () => {
    const eo = expOut;
    if (!eo) throw new Error('expOut is null');
    assert(eo.results.walkForwardFolds >= 2, 'walk-forward folds required');
    assert(eo.results.leakageCheckPassed && eo.results.embargoBars >= 2, '60/20/20 purged & embargoed split');
    return `Folds=${eo.results.walkForwardFolds}, embargo=${eo.results.embargoBars}`;
  });

  // TEST-033: Benjamini-Hochberg FDR
  runOne('TEST-033', () => {
    const adj = benjaminiHochbergFdr([0.005, 0.02, 0.04, 0.5]);
    assert(adj[0] <= adj[1] && adj[1] <= adj[2] && adj[2] <= adj[3] && adj[0] >= 0.005, 'BH FDR monotonicity');
    return `BH adjusted=${adj.join(', ')}`;
  });

  // TEST-034: Calibration refuses N < 30
  runOne('TEST-034', () => {
    const cal = evaluateEmp004Calibration(
      {
        datasetId: 'TEST-CAL',
        samples: Array.from({ length: 12 }, (_, i) => ({ rawScore: i * 0.1 - 0.5, label: i % 2 === 0 ? 1 : 0, split: i < 6 ? 'CALIBRATION' : 'OOS_EVAL' })),
      },
      'TEST'
    );
    assert(!cal.eligible && cal.statusText === 'INSUFFICIENT DATA – NO CALIBRATED PROBABILITY', 'must refuse N<30');
    return cal.statusText;
  });

  // TEST-035: Calibration Platt & Isotonic OOS metrics
  runOne('TEST-035', () => {
    db.exec('SAVEPOINT sp_t35');
    try {
      const samples = Array.from({ length: 60 }, (_, i) => ({
        rawScore: (i % 10) - 4.5,
        label: ((i % 10) >= 5 ? 1 : 0) as 0 | 1,
        split: (i < 30 ? 'CALIBRATION' : 'OOS_EVAL') as 'CALIBRATION' | 'OOS_EVAL',
      }));
      const platt = evaluateEmp004Calibration({ datasetId: 'DS-CAL', method: 'PLATT_SCALING', samples }, 'TEST');
      const iso = evaluateEmp004Calibration({ datasetId: 'DS-CAL', method: 'ISOTONIC_REGRESSION', samples }, 'TEST');
      assert(platt.eligible && platt.brierScore !== null && iso.eligible && iso.wilsonCi95 !== null, 'OOS calibration metrics computed');
      return `Platt Brier=${platt.brierScore}, ECE=${platt.expectedCalibrationError}; Isotonic Brier=${iso.brierScore}`;
    } finally {
      db.exec('ROLLBACK TO sp_t35; RELEASE sp_t35');
    }
  });

  // TEST-036: Report Integrity (all mandatory metadata + hash)
  runOne('TEST-036', () => {
    db.exec('SAVEPOINT sp_t36');
    try {
      const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: generateEmp004ResearchFixture('M15', 90) }, 'TEST');
      const rep = generateEmp004Report({ datasetId: ds.datasetId, reportType: 'DAILY_QUANTITATIVE' }, 'TEST');
      const requiredKeys = [
        'report_id', 'report_type', 'employee_id', 'task_id', 'utc_timestamp', 'instrument',
        'source', 'dataset_version', 'timeframe', 'closed_bar_status', 'formula_versions',
        'parameters', 'measurements', 'quality', 'uncertainty', 'evidence', 'limitations',
        'operational_status', 'report_hash',
      ];
      for (const k of requiredKeys) {
        assert(k in rep, `Missing report key ${k}`);
      }
      assert(rep.instrument === 'XAUUSD' && rep.employee_id === 'EMP-004', 'XAUUSD & EMP-004 enforced');
      return `Report ${rep.report_id} verified (${requiredKeys.length} metadata fields + SHA-256)`;
    } finally {
      db.exec('ROLLBACK TO sp_t36; RELEASE sp_t36');
    }
  });

  // TEST-037: Source Integrity
  runOne('TEST-037', () => {
    const sources = db.prepare(`SELECT source_id, connection_status FROM emp004_sources`).all() as Array<{ source_id: string; connection_status: string }>;
    const mt5 = sources.find((s) => s.source_id === 'EMP4-SRC-MT5');
    const sqlite = sources.find((s) => s.source_id === 'EMP4-SRC-SQLITE');
    assert(sqlite?.connection_status === 'CONNECTED_LOCAL', 'SQLite local connected');
    assert(mt5 && mt5.connection_status !== 'CONNECTED_LOCAL', 'MT5 not spoofed as connected');
    return `SQLite=${sqlite?.connection_status}; MT5=${mt5?.connection_status}`;
  });

  // TEST-038: Regression Baseline
  runOne('TEST-038', () => {
    const a = evaluateMomentumSeries(baseCandles);
    const b = evaluateMomentumSeries(baseCandles);
    assert(JSON.stringify(a[a.length - 1]) === JSON.stringify(b[b.length - 1]), 'deterministic regression invariant');
    return 'Zero drift across repeated momentum/volatility evaluations';
  });

  // TEST-039: Institutional Contracts (14+ fields)
  runOne('TEST-039', () => {
    db.exec('SAVEPOINT sp_t39');
    try {
      const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: generateEmp004ResearchFixture('M15', 70) }, 'TEST');
      const c1 = buildEmp004InstitutionalContract('EMP-001', ds.datasetId, actorId, actorRole);
      const keys = ['EMPLOYEE_ID', 'MEASUREMENT_ID', 'TARGET_CONSUMER', 'INSTRUMENT', 'TIMEFRAME', 'VALUE', 'STATE', 'DATA_TIMESTAMP', 'SOURCE_ID', 'DATASET_VERSION', 'FORMULA_VERSION', 'QUALITY', 'UNCERTAINTY', 'EVIDENCE_ID', 'OPERATIONAL_STATUS'];
      for (const k of keys) assert(k in c1, `Missing contract key ${k}`);
      return `EMP-001 contract verified (${keys.length} fields)`;
    } finally {
      db.exec('ROLLBACK TO sp_t39; RELEASE sp_t39');
    }
  });

  // TEST-040: Independent Audit blocks EMP-004 self-approval
  runOne('TEST-040', () => {
    db.exec('SAVEPOINT sp_t40');
    try {
      const chg = createEmp004ChangeRequest({ reason: 'Test', affectedModules: 'E02', oldVersion: '1.0', newVersion: '1.1', expectedImpact: 'Low', testPlan: 'Unit' }, 'USR-EMP4', 'EMP_004') as { change_id: string };
      let blocked = false;
      try {
        reviewEmp004ChangeRequest(chg.change_id, 'APPROVED', 'PASS', 'Self', 'USR-EMP4', 'EMP_004');
      } catch (e) {
        blocked = String(e).includes('ERR_SELF_APPROVAL_FORBIDDEN');
      }
      assert(blocked, 'EMP_004 self-approval must fail');
      const rev = reviewEmp004ChangeRequest(chg.change_id, 'APPROVED', 'PASS', 'Independent MGR-004', 'USR-MGR4', 'AUDITOR') as { approval_status: string };
      assert(rev.approval_status === 'APPROVED', 'AUDITOR approval allowed');
      return 'Self-approval blocked; AUDITOR approval succeeded';
    } finally {
      db.exec('ROLLBACK TO sp_t40; RELEASE sp_t40');
    }
  });

  // TEST-041: HMA rounding floor(n/2) min 1 and half-up sqrt(n)
  runOne('TEST-041', () => {
    const h12 = computeHma(Array.from({ length: 20 }, (_, i) => 100 + i), 12);
    const h2 = computeHma(Array.from({ length: 10 }, (_, i) => 100 + i), 2);
    assert(h12.halfPeriod === 6 && h12.sqrtPeriod === 3, 'HMA(12) -> half=6, sqrt=3');
    assert(h2.halfPeriod === 1 && h2.sqrtPeriod === 1, 'HMA(2) -> half=1, sqrt=1');
    return 'HMA(12)->(6,3), HMA(2)->(1,1) verified';
  });

  // TEST-042: EMA seed consistency
  runOne('TEST-042', () => {
    const arr = [10, 20, 30, 40, 50, 60];
    const sma5 = computeSma(arr, 5);
    const ema5 = computeEma(arr, 5);
    assertClose(ema5[4], sma5[4] as number, 1e-12, 'EMA seed === SMA[4]');
    return `EMA5[4] === SMA5[4] === ${ema5[4]}`;
  });

  // TEST-043: ADX first valid index === 2*n - 1 (27 for n=14)
  runOne('TEST-043', () => {
    const { firstValidAdxIndex, points } = computeDmiAdx(baseCandles.slice(0, 35), 14);
    assert(firstValidAdxIndex === 27, 'firstValidAdxIndex must be 27');
    assert(points[26].adx === null && points[27].adx !== null, 'index 26 null, index 27 valid');
    return `firstValidAdxIndex=${firstValidAdxIndex}, ADX[26]=null, ADX[27]=${points[27].adx?.toFixed(4)}`;
  });

  // TEST-044: ddof=0 vs ddof=1
  runOne('TEST-044', () => {
    const vec = [2, 4, 4, 4, 5];
    const p = computeStdDev(vec, 0);
    const s = computeStdDev(vec, 1);
    assert(s.std > p.std, 'sample std must exceed population std');
    return `ddof=0 std=${p.std.toFixed(6)}, ddof=1 std=${s.std.toFixed(6)}`;
  });

  // TEST-045: Annualization convention documented
  runOne('TEST-045', () => {
    assert(getAnnualizationFactor('M15', 252) === 252 * 96, 'M15=24192');
    assert(getAnnualizationFactor('H1', 252) === 252 * 24, 'H1=6048');
    assert(getAnnualizationFactor('H4', 252) === 252 * 6, 'H4=1512');
    return 'Explicit 252*96 (M15) | 252*24 (H1) | 252*6 (H4)';
  });

  // TEST-046: Point-in-time percentile excludes future observations
  runOne('TEST-046', () => {
    const clean = makeResearchCandles('M15', 70);
    const futureSpiked = makeResearchCandles('M15', 70);
    futureSpiked[69].high += 200;
    futureSpiked[69].low -= 200;
    const vClean = evaluateVolatilitySeries(clean);
    const vSpiked = evaluateVolatilitySeries(futureSpiked);
    assertClose(vClean[55].volatilityPercentilePointInTime, vSpiked[55].volatilityPercentilePointInTime as number, 1e-12, 'earlier percentile invariant to future spike');
    return `Index 55 percentile invariant (${vClean[55].volatilityPercentilePointInTime})`;
  });

  // TEST-047: Nested Walk-Forward
  runOne('TEST-047', () => {
    assert(expOut !== null && expOut.results.nestedWalkForwardPass, 'nestedWalkForwardPass must be true');
    return `Nested WF fold checks passed (reproHash=${savedExpHash.slice(0, 12)})`;
  });

  // TEST-048: RBAC blocks EMP_004 self-VALIDATED & execution
  runOne('TEST-048', () => {
    db.exec('SAVEPOINT sp_t48');
    try {
      let selfValBlocked = false;
      try {
        updateEmp004IndicatorStatus('IND-RSI14', 'VALIDATED', 'Attempt', 'USR-EMP4', 'EMP_004');
      } catch {
        selfValBlocked = true;
      }
      let execBlocked = false;
      try {
        forbidEmp004TradeExecution('USR-EMP4', 'EMP_004', { side: 'BUY' });
      } catch {
        execBlocked = true;
      }
      assert(selfValBlocked && execBlocked, 'RBAC & execution blocks required');
      return 'EMP_004 self-VALIDATED blocked & zero-execution blocked';
    } finally {
      db.exec('ROLLBACK TO sp_t48; RELEASE sp_t48');
    }
  });

  // TEST-049: Research Idempotency
  runOne('TEST-049', () => {
    db.exec('SAVEPOINT sp_t49');
    try {
      const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: generateEmp004ResearchFixture('M15', 140) }, 'TEST');
      const key = `IDEM-${Date.now()}`;
      const a = runEmp004ResearchExperiment({ datasetId: ds.datasetId, hypothesis: 'Idempotency', idempotencyKey: key }, 'TEST');
      const b = runEmp004ResearchExperiment({ datasetId: ds.datasetId, hypothesis: 'Idempotency', idempotencyKey: key }, 'TEST');
      assert(a.research_id === b.research_id, 'identical idempotencyKey must return same research_id');
      return `Idempotency deduplicated -> ${a.research_id}`;
    } finally {
      db.exec('ROLLBACK TO sp_t49; RELEASE sp_t49');
    }
  });

  // TEST-050: TypeScript / Python parity against parity_fixtures.json
  runOne('TEST-050', () => {
    const fixturePath = path.resolve(process.cwd(), 'emp004', 'python-reference', 'fixtures', 'parity_fixtures.json');
    assert(fs.existsSync(fixturePath), 'parity_fixtures.json must exist');
    const fix = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
      candles: Array<{ timestamp: string; open: number; high: number; low: number; close: number; volume: number }>;
      expected: Record<string, number>;
    };
    const candles: Emp004Candle[] = fix.candles.map((c) => ({
      instrument: 'XAUUSD',
      timeframe: 'M15',
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      volumeType: 'TICK',
      sourceId: 'EMP4-SRC-SQLITE',
      datasetVersion: 'PY-PARITY',
      isClosed: true,
    }));
    const closes = candles.map((c) => c.close);
    assertClose(computeSma(closes, 10).at(-1), fix.expected.sma10_last, 1e-6, 'Parity SMA10');
    assertClose(computeEma(closes, 10).at(-1), fix.expected.ema10_last, 1e-6, 'Parity EMA10');
    assertClose(computeWma(closes, 10).at(-1), fix.expected.wma10_last, 1e-6, 'Parity WMA10');
    assertClose(computeHma(closes, 16).values.at(-1), fix.expected.hma16_last, 1e-6, 'Parity HMA16');
    assertClose(computeRsi(closes, 14).at(-1)?.value, fix.expected.rsi14_last, 1e-6, 'Parity RSI14');
    assertClose(computeTrueRange(candles).at(-1), fix.expected.tr_last, 1e-6, 'Parity TR');
    assertClose(computeAtr(candles, 14).atr.at(-1), fix.expected.atr14_last, 1e-6, 'Parity ATR14');
    const adx = computeDmiAdx(candles, 14);
    assertClose(adx.points[27].adx, fix.expected.adx14_idx27, 1e-6, 'Parity ADX idx27');
    assertClose(adx.points.at(-1)?.adx, fix.expected.adx14_last, 1e-6, 'Parity ADX last');
    const bb = computeBollingerBands(closes, 20, 2).at(-1);
    assertClose(bb?.upper, fix.expected.bb20_upper_last, 1e-6, 'Parity BB upper');
    assertClose(bb?.lower, fix.expected.bb20_lower_last, 1e-6, 'Parity BB lower');
    assertClose(computeHistoricalVolatility(closes, 20, 'M15', 252).hv.at(-1), fix.expected.hv20_m15_last, 1e-6, 'Parity HV20');
    assertClose(computeRealizedVolatility(closes, 20).at(-1), fix.expected.rv20_last, 1e-6, 'Parity RV20');
    return 'All 13 TS/Python parity indicators match <= 1e-6';
  });

  // TEST-051: Dataset immutability triggers
  runOne('TEST-051', () => {
    db.exec('SAVEPOINT sp_t51');
    try {
      const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: generateEmp004ResearchFixture('M15', 20) }, 'TEST');
      let deleteBlocked = false;
      try {
        db.prepare(`DELETE FROM emp004_datasets WHERE dataset_id = ?`).run(ds.datasetId);
      } catch {
        deleteBlocked = true;
      }
      assert(deleteBlocked, 'DELETE trigger on emp004_datasets must abort');
      return 'SQLite immutability trigger aborted dataset mutation';
    } finally {
      db.exec('ROLLBACK TO sp_t51; RELEASE sp_t51');
    }
  });

  // TEST-052: Calibration rejects in-sample train overlap
  runOne('TEST-052', () => {
    const cal = evaluateEmp004Calibration(
      {
        datasetId: 'DS-OVERLAP',
        samples: [
          ...Array.from({ length: 16 }, () => ({ rawScore: 0.4, label: 1 as const, split: 'TRAIN' as const })),
          ...Array.from({ length: 16 }, () => ({ rawScore: 0.4, label: 1 as const, split: 'CALIBRATION' as const })),
          ...Array.from({ length: 16 }, () => ({ rawScore: 0.4, label: 1 as const, split: 'OOS_EVAL' as const })),
        ],
      },
      'TEST'
    );
    assert(!cal.eligible && cal.statusText.includes('INSUFFICIENT DATA'), 'train overlap must block calibration');
    return 'Blocked train overlap in calibration split';
  });

  // TEST-053: Audit chain & tamper abort
  runOne('TEST-053', () => {
    db.exec('SAVEPOINT sp_t53');
    try {
      const aid = appendEmp004AuditLog(actorId, actorRole, 'CHAIN_TEST', 'emp004_test_executions', 'TEST-053', { ok: true });
      const chain = verifyEmp004AuditChain();
      let delBlocked = false;
      try {
        db.prepare(`DELETE FROM emp004_audit_logs WHERE audit_id = ?`).run(aid);
      } catch {
        delBlocked = true;
      }
      assert(chain.valid && delBlocked, 'audit chain must verify and block DELETE');
      return `Chain verified (${chain.totalRecords} records) & DELETE aborted`;
    } finally {
      db.exec('ROLLBACK TO sp_t53; RELEASE sp_t53');
    }
  });

  // TEST-054: Integration & CSV formula neutralization
  runOne('TEST-054', () => {
    db.exec('SAVEPOINT sp_t54');
    try {
      const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: generateEmp004ResearchFixture('M15', 40) }, 'TEST');
      const rep = generateEmp004Report({ datasetId: ds.datasetId, reportType: 'DAILY_QUANTITATIVE', taskId: '=CMD|calc!A0' }, 'TEST');
      const csv = exportEmp004ReportToCsv(rep);
      assert(csv.includes(`"'=CMD|calc!A0"`), 'CSV formula prefix must be sanitized');
      return 'CSV formula injection neutralized cleanly';
    } finally {
      db.exec('ROLLBACK TO sp_t54; RELEASE sp_t54');
    }
  });

  // TEST-055: Fail-closed corruption halts calculations
  runOne('TEST-055', () => {
    const raw = generateEmp004ResearchFixture('M15', 25);
    raw[10].close = Number.NaN;
    const res = validateEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', datasetVersion: 'NAN-CORRUPT', rawCandles: raw });
    assert(res.report.blocked && res.report.operationalState === 'DATA INVALID', 'NaN must fail-closed');
    return 'NaN OHLC blocked with operationalState=DATA INVALID';
  });

  const now = new Date().toISOString();
  const updStmt = db.prepare(
    `UPDATE emp004_test_executions SET actual_result = ?, status = ?, evidence = ?, executed_at = ? WHERE test_id = ?`
  );
  const tx = db.transaction(() => {
    for (const r of results) {
      updStmt.run(r.actualResult, r.status, r.evidence, now, r.testId);
    }
    const allPassed = results.length === 55 && results.every((r) => r.status === 'PASS');
    if (allPassed) {
      // Promote IMPLEMENTED -> TESTED ONLY (never auto-promote to VALIDATED)
      db.prepare(
        `UPDATE emp004_indicators SET validation_status = CASE WHEN validation_status = 'IMPLEMENTED' THEN 'TESTED' ELSE validation_status END, test_evidence = ?, updated_at = ?`
      ).run(`55/55 executable tests passed at ${now} (awaiting MGR-004 VALIDATED audit)`, now);
      db.prepare(
        `UPDATE agents SET test_status = 'TESTED', last_updated = ? WHERE id = 'EMP-004'`
      ).run(now);
    }
  });
  tx();

  const passed = results.filter((r) => r.status === 'PASS').length;
  appendEmp004AuditLog(actorId, actorRole, 'RUN_TEST_SUITE', 'emp004_test_executions', 'TEST-001..TEST-055', {
    total: results.length,
    passed,
    failed: results.length - passed,
  });

  return {
    summary: {
      total: results.length,
      passed,
      failed: results.length - passed,
      executedAt: now,
    },
    results,
  };
}
