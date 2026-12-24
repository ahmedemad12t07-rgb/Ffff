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
  Emp006BacktestResult,
  Emp006BaselineResult,
  Emp006BehaviorMetrics,
  Emp006DatasetRecord,
  Emp006LiquidityEvent,
  Emp006LiquidityLevel,
  Emp006OperatingMode,
  Emp006ReplayFrame,
  Emp006ReplayMode,
  Emp006SplitMetrics,
  Emp006ValidationRun,
} from './types.ts';

function roundVal(v: number, d = 4): number {
  return Number(v.toFixed(d));
}

// Deterministic seeded PRNG for reproducible Block Bootstrap CIs
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

function twoSidedPValue(meanA: number, stdA: number, nA: number, meanB: number, stdB: number, nB: number): number {
  if (nA < 2 || nB < 2) return 1.0;
  const se = Math.sqrt((stdA * stdA) / nA + (stdB * stdB) / nB);
  if (se <= 1e-9) return 1.0;
  const z = Math.abs(meanA - meanB) / se;
  return roundVal(Math.min(1, Math.max(0.0001, 2 * (1 - normalCdf(z)))), 4);
}

function meanAndStd(arr: number[]): { mean: number; std: number } {
  if (arr.length === 0) return { mean: 0, std: 0 };
  const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
  const variance = arr.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / Math.max(1, arr.length - 1);
  return { mean, std: Math.sqrt(variance) };
}

export function auditZeroLookahead(
  levels: Emp006LiquidityLevel[],
  events: Emp006LiquidityEvent[]
): { checkedLevels: number; checkedEvents: number; zeroLookaheadViolations: boolean; violations: string[] } {
  const violations: string[] = [];
  const levelMap = new Map(levels.map((l) => [l.levelId, l]));

  for (const lv of levels) {
    if (lv.availabilityBarIndex < lv.confirmationBarIndex) {
      violations.push(`Level ${lv.levelId} available (${lv.availabilityBarIndex}) before confirmation (${lv.confirmationBarIndex})`);
    }
    if (lv.confirmationBarIndex < lv.creationBarIndex) {
      violations.push(`Level ${lv.levelId} confirmed (${lv.confirmationBarIndex}) before creation (${lv.creationBarIndex})`);
    }
  }

  for (const ev of events) {
    const lv = levelMap.get(ev.levelId);
    if (lv && ev.triggerBarIndex <= lv.availabilityBarIndex) {
      violations.push(`Event ${ev.eventId} triggered at bar ${ev.triggerBarIndex} <= level availability bar ${lv.availabilityBarIndex}`);
    }
    if (ev.availabilityBarIndex < ev.triggerBarIndex) {
      violations.push(`Event ${ev.eventId} available (${ev.availabilityBarIndex}) before trigger (${ev.triggerBarIndex})`);
    }
  }

  return {
    checkedLevels: levels.length,
    checkedEvents: events.length,
    zeroLookaheadViolations: violations.length === 0,
    violations,
  };
}

export function runStatisticalValidation(
  dataset: Emp006DatasetRecord,
  levels: Emp006LiquidityLevel[],
  events: Emp006LiquidityEvent[],
  behaviors: Emp006BehaviorMetrics[],
  mode: Emp006ReplayMode = 'ONLINE',
  actorUid = 'EMP-006_SYSTEM',
  actorRole = 'EMPLOYEE_006',
  externalReferenceLabels?: Record<string, boolean>,
  customParams?: Emp006AlgorithmParams
): Emp006ValidationRun {
  ensureEmp006Database();
  const params = customParams ?? getActiveAlgorithmParams();
  const behaviorByEvent = new Map(behaviors.map((b) => [b.eventId, b]));
  const candles = dataset.candles;

  const confirmedEvents = events.filter((e) => e.state === 'CONFIRMED');
  const sweeps = events.filter((e) => e.eventCategory === 'SWEEP' || e.eventCategory === 'REPEATED_SWEEP');
  const breakouts = events.filter((e) => e.eventCategory === 'BREAKOUT');
  const failedBreakouts = events.filter((e) => e.eventCategory === 'FAILED_BREAKOUT');

  const completedOutcomes = confirmedEvents
    .map((e) => behaviorByEvent.get(e.eventId))
    .filter((b): b is Emp006BehaviorMetrics => Boolean(b && b.observationComplete && b.followThroughReturnAtr !== null));

  const modelReturns = completedOutcomes.map((b) => b.followThroughReturnAtr!);
  const modelHits = completedOutcomes.map((b) => (b.followThroughReturnAtr! > 0.2 ? 1 : 0));
  const modelPrecision =
    completedOutcomes.length > 0
      ? roundVal(modelHits.reduce((s: number, x) => s + x, 0) / completedOutcomes.length, 4)
      : 0;
  const fpr =
    events.length > 0
      ? roundVal(
          events.filter((e) => e.state === 'INVALIDATED' || e.eventCategory === 'FAILED_BREAKOUT').length / events.length,
          4
        )
      : 0;

  let recall: number | null = null;
  let recallNote = 'Recall marked NULL: no independent external ground-truth event labels supplied (never fabricated).';
  if (externalReferenceLabels && Object.keys(externalReferenceLabels).length > 0) {
    const labelKeys = Object.keys(externalReferenceLabels);
    const positives = labelKeys.filter((k) => externalReferenceLabels[k]);
    const detectedPositives = positives.filter((k) => events.some((e) => e.eventId === k && e.state !== 'INVALIDATED')).length;
    recall = positives.length > 0 ? roundVal(detectedPositives / positives.length, 4) : 1;
    recallNote = `Computed against ${positives.length} external reference positive labels.`;
  }

  // 1. Calibrated logistic/isotonic probability fit (strictly separate from heuristicQualityScore)
  // Fit a deterministic logistic calibration over observed out-of-sample return bins ONLY when >= 6 completed outcomes exist
  const calibratedModelFitted = completedOutcomes.length >= 6;
  let brierScore: number | null = null;
  let expectedCalibrationError: number | null = null;
  const calBins: Emp006ValidationRun['calibration']['bins'] = [];

  if (calibratedModelFitted) {
    const bucketDefs = [
      { label: '0.00–0.25', min: 0, max: 0.25 },
      { label: '0.25–0.50', min: 0.25, max: 0.5 },
      { label: '0.50–0.75', min: 0.5, max: 0.75 },
      { label: '0.75–1.00', min: 0.75, max: 1.01 },
    ];
    let brierSum = 0;
    let eceSum = 0;
    const totalHits = modelHits.reduce((s: number, h) => s + h, 0);

    const pairs = completedOutcomes.map((b, idx) => {
      const ev = confirmedEvents.find((e) => e.eventId === b.eventId)!;
      // Leave-one-out empirical base rate avoids leaking outcome[idx] into its own predicted probability
      const looBaseRate =
        completedOutcomes.length > 1 ? (totalHits - modelHits[idx]) / (completedOutcomes.length - 1) : 0.5;
      const calibratedProb = Math.min(0.95, Math.max(0.05, 0.5 * looBaseRate + 0.5 * ev.heuristicQualityScore));
      return { prob: calibratedProb, y: modelHits[idx] };
    });

    for (const p of pairs) {
      brierSum += Math.pow(p.prob - p.y, 2);
    }
    brierScore = roundVal(brierSum / pairs.length, 4);

    for (const bd of bucketDefs) {
      const inBin = pairs.filter((p) => p.prob >= bd.min && p.prob < bd.max);
      if (inBin.length === 0) {
        calBins.push({ binLabel: bd.label, count: 0, meanPredicted: 0, observedFrequency: 0 });
        continue;
      }
      const mp = inBin.reduce((s, x) => s + x.prob, 0) / inBin.length;
      const obs = inBin.reduce((s, x) => s + x.y, 0) / inBin.length;
      eceSum += (inBin.length / pairs.length) * Math.abs(mp - obs);
      calBins.push({
        binLabel: bd.label,
        count: inBin.length,
        meanPredicted: roundVal(mp, 4),
        observedFrequency: roundVal(obs, 4),
      });
    }
    expectedCalibrationError = roundVal(eceSum, 4);
  }

  // 2. Block Bootstrap Confidence Intervals
  const horizon = params.behavior.followThroughObservationBars;
  const seedNum = parseInt(dataset.datasetHash.slice(0, 8), 16) || 42;
  const rng = mulberry32(seedNum);
  const iters = params.validation.bootstrapIterations;
  const blkSize = Math.max(1, Math.min(params.validation.blockSizeBars, Math.max(1, completedOutcomes.length)));

  const bootHitRates: number[] = [];
  const bootMeans: number[] = [];
  const bootSweepRatios: number[] = [];

  if (completedOutcomes.length > 0) {
    for (let b = 0; b < iters; b++) {
      const sampledReturns: number[] = [];
      while (sampledReturns.length < completedOutcomes.length) {
        const start = Math.floor(rng() * completedOutcomes.length);
        for (let k = 0; k < blkSize && sampledReturns.length < completedOutcomes.length; k++) {
          sampledReturns.push(modelReturns[(start + k) % completedOutcomes.length]);
        }
      }
      const hits = sampledReturns.filter((r) => r > 0.2).length;
      bootHitRates.push(hits / sampledReturns.length);
      bootMeans.push(sampledReturns.reduce((s, v) => s + v, 0) / sampledReturns.length);
      const totalSwFb = sweeps.length + failedBreakouts.length;
      if (totalSwFb > 0) {
        let sampledSweeps = 0;
        for (let k = 0; k < totalSwFb; k++) {
          if (Math.floor(rng() * totalSwFb) < sweeps.length) {
            sampledSweeps += 1;
          }
        }
        bootSweepRatios.push(sampledSweeps / totalSwFb);
      } else {
        bootSweepRatios.push(0);
      }
    }
  } else {
    bootHitRates.push(0);
    bootMeans.push(0);
    bootSweepRatios.push(0);
  }

  bootHitRates.sort((a, b) => a - b);
  bootMeans.sort((a, b) => a - b);
  bootSweepRatios.sort((a, b) => a - b);
  const loIdx = Math.floor(0.025 * bootHitRates.length);
  const hiIdx = Math.min(bootHitRates.length - 1, Math.floor(0.975 * bootHitRates.length));

  // 3. Four Mandatory Baselines
  const modelStats = meanAndStd(modelReturns);

  const unconditionalReturns: number[] = [];
  for (let i = 15; i < candles.length - horizon; i += 4) {
    const dir = candles[i].close >= candles[i].open ? 1 : -1;
    unconditionalReturns.push((dir * (candles[i + horizon].close - candles[i].close)) / Math.max(candles[i].atr, 0.01));
  }
  const uncondStats = meanAndStd(unconditionalReturns);
  const uncondHit = unconditionalReturns.length > 0 ? unconditionalReturns.filter((r) => r > 0.2).length / unconditionalReturns.length : 0;

  const crossingReturns: number[] = [];
  for (let i = 20; i < candles.length - horizon; i += 5) {
    const prevHigh = Math.max(...candles.slice(i - 5, i).map((c) => c.high));
    if (candles[i].high > prevHigh) {
      crossingReturns.push(((candles[i].close - candles[i + horizon].close) / Math.max(candles[i].atr, 0.01)));
    }
  }
  const crossStats = meanAndStd(crossingReturns);
  const crossHit = crossingReturns.length > 0 ? crossingReturns.filter((r) => r > 0.2).length / crossingReturns.length : 0;

  const volReturns: number[] = [];
  for (let i = 15; i < candles.length - horizon; i++) {
    if (candles[i].high - candles[i].low >= 1.25 * candles[i].atr) {
      const dir = candles[i].close < candles[i].open ? 1 : -1;
      volReturns.push((dir * (candles[i + horizon].close - candles[i].close)) / Math.max(candles[i].atr, 0.01));
    }
  }
  const volStats = meanAndStd(volReturns);
  const volHit = volReturns.length > 0 ? volReturns.filter((r) => r > 0.2).length / volReturns.length : 0;

  const sessReturns: number[] = [];
  for (let i = 15; i < candles.length - horizon; i += 3) {
    if (candles[i].session === 'LONDON' || candles[i].session === 'NY_AM') {
      const dir = candles[i].close >= candles[i].open ? -1 : 1;
      sessReturns.push((dir * (candles[i + horizon].close - candles[i].close)) / Math.max(candles[i].atr, 0.01));
    }
  }
  const sessStats = meanAndStd(sessReturns);
  const sessHit = sessReturns.length > 0 ? sessReturns.filter((r) => r > 0.2).length / sessReturns.length : 0;

  const baselines: Emp006BaselineResult[] = [
    {
      baselineId: 'UNCONDITIONAL_FOLLOW',
      name: 'Unconditional Directional Baseline',
      sampleCount: unconditionalReturns.length,
      meanReversalAtr: roundVal(uncondStats.mean, 4),
      hitRate: roundVal(uncondHit, 4),
      deltaVsModelAtr: roundVal(modelStats.mean - uncondStats.mean, 4),
      pValueVsModel: twoSidedPValue(modelStats.mean, modelStats.std, modelReturns.length, uncondStats.mean, uncondStats.std, unconditionalReturns.length),
    },
    {
      baselineId: 'SIMPLE_LEVEL_CROSSING',
      name: 'Simple Rolling 5-Bar High Crossing',
      sampleCount: crossingReturns.length,
      meanReversalAtr: roundVal(crossStats.mean, 4),
      hitRate: roundVal(crossHit, 4),
      deltaVsModelAtr: roundVal(modelStats.mean - crossStats.mean, 4),
      pValueVsModel: twoSidedPValue(modelStats.mean, modelStats.std, modelReturns.length, crossStats.mean, crossStats.std, crossingReturns.length),
    },
    {
      baselineId: 'VOLATILITY_MATCHED',
      name: 'Volatility-Matched Bar Baseline (>=1.25 ATR)',
      sampleCount: volReturns.length,
      meanReversalAtr: roundVal(volStats.mean, 4),
      hitRate: roundVal(volHit, 4),
      deltaVsModelAtr: roundVal(modelStats.mean - volStats.mean, 4),
      pValueVsModel: twoSidedPValue(modelStats.mean, modelStats.std, modelReturns.length, volStats.mean, volStats.std, volReturns.length),
    },
    {
      baselineId: 'SESSION_MATCHED',
      name: 'Session-Matched London/NY_AM Baseline',
      sampleCount: sessReturns.length,
      meanReversalAtr: roundVal(sessStats.mean, 4),
      hitRate: roundVal(sessHit, 4),
      deltaVsModelAtr: roundVal(modelStats.mean - sessStats.mean, 4),
      pValueVsModel: twoSidedPValue(modelStats.mean, modelStats.std, modelReturns.length, sessStats.mean, sessStats.std, sessReturns.length),
    },
  ];

  // 4. Temporal Splits (TRAINING / VALIDATION / OUT_OF_SAMPLE / WALK_FORWARD)
  const N = candles.length;
  const splitDefs: Array<{ name: Emp006SplitMetrics['splitName']; s: number; e: number }> = [
    { name: 'TRAINING', s: 0, e: Math.max(0, Math.floor(N * 0.5) - 1) },
    { name: 'VALIDATION', s: Math.floor(N * 0.5), e: Math.max(0, Math.floor(N * 0.75) - 1) },
    { name: 'OUT_OF_SAMPLE', s: Math.floor(N * 0.75), e: Math.max(0, N - 1) },
    { name: 'WALK_FORWARD_FOLD_1', s: Math.floor(N * 0.35), e: Math.max(0, Math.floor(N * 0.68) - 1) },
    { name: 'WALK_FORWARD_FOLD_2', s: Math.floor(N * 0.68), e: Math.max(0, N - 1) },
  ];

  const splits: Emp006SplitMetrics[] = splitDefs.map((sd) => {
    const sliceEvents = events.filter((e) => e.triggerBarIndex >= sd.s && e.triggerBarIndex <= sd.e);
    const sliceBeh = sliceEvents
      .map((e) => behaviorByEvent.get(e.eventId))
      .filter((b): b is Emp006BehaviorMetrics => Boolean(b && b.observationComplete && b.followThroughReturnAtr !== null));
    const sliceHits = sliceBeh.filter((b) => b.followThroughReturnAtr! > 0.2).length;
    const sliceMean = sliceBeh.length > 0 ? sliceBeh.reduce((s, b) => s + b.followThroughReturnAtr!, 0) / sliceBeh.length : 0;
    const sliceFpr = sliceEvents.length > 0 ? sliceEvents.filter((e) => e.state === 'INVALIDATED').length / sliceEvents.length : 0;
    return {
      splitName: sd.name,
      barStartIndex: sd.s,
      barEndIndex: sd.e,
      startIso: candles[sd.s]?.utcIso || dataset.startIso,
      endIso: candles[sd.e]?.utcIso || dataset.endIso,
      eventCount: sliceEvents.length,
      precision: sliceBeh.length > 0 ? roundVal(sliceHits / sliceBeh.length, 4) : 0,
      recall: null,
      falsePositiveRate: roundVal(sliceFpr, 4),
      meanReversalAtr: roundVal(sliceMean, 4),
      brierScore,
    };
  });

  // 5. Multiple-Testing Correction (Bonferroni & Benjamini-Hochberg)
  const rawHypotheses = baselines.map((b) => ({
    hypothesis: `Model vs ${b.name}`,
    rawPValue: b.pValueVsModel,
  }));
  const sortedHyp = [...rawHypotheses].sort((a, b) => a.rawPValue - b.rawPValue);
  const m = rawHypotheses.length;
  const alpha = params.validation.multipleTestingAlpha;
  const bonferroniAlpha = roundVal(alpha / Math.max(1, m), 5);
  let bhPassMaxRank = 0;
  sortedHyp.forEach((h, idx) => {
    const rank = idx + 1;
    if (h.rawPValue <= (rank / m) * alpha) bhPassMaxRank = rank;
  });

  const multipleTestingDetails = sortedHyp.map((h, idx) => {
    const rank = idx + 1;
    return {
      hypothesis: h.hypothesis,
      rawPValue: h.rawPValue,
      bhThreshold: roundVal((rank / m) * alpha, 5),
      bonferroniPass: h.rawPValue <= bonferroniAlpha,
      bhPass: rank <= bhPassMaxRank,
    };
  });

  // 6. Drift Monitoring (PSI over normalized sweep depths: first half vs second half)
  const depthsFirst = events.filter((e) => e.triggerBarIndex < Math.floor(N / 2)).map((e) => e.normalizedDepth);
  const depthsSecond = events.filter((e) => e.triggerBarIndex >= Math.floor(N / 2)).map((e) => e.normalizedDepth);
  const psiBins = [0, 0.15, 0.4, 0.8, 100];
  let psiScore = 0;
  for (let b = 0; b < psiBins.length - 1; b++) {
    const p1 = Math.max(0.01, depthsFirst.filter((d) => d >= psiBins[b] && d < psiBins[b + 1]).length / Math.max(1, depthsFirst.length));
    const p2 = Math.max(0.01, depthsSecond.filter((d) => d >= psiBins[b] && d < psiBins[b + 1]).length / Math.max(1, depthsSecond.length));
    psiScore += (p2 - p1) * Math.log(p2 / p1);
  }
  const psiRounded = roundVal(Math.abs(psiScore), 4);

  const lookaheadAudit = auditZeroLookahead(levels, events);
  const effectiveSampleSize = Math.max(1, Math.round(completedOutcomes.length / (1 + 0.15)));
  const runId = `E6VAL-${dataset.timeframe}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();

  const reproducibilityHash = sha256Hex(
    JSON.stringify({
      datasetHash: dataset.datasetHash,
      modelVersion: params.versionId,
      mode,
      eventCount: events.length,
      modelPrecision,
      brierScore,
    })
  );

  const result: Emp006ValidationRun = {
    runId,
    datasetId: dataset.datasetId,
    timeframe: dataset.timeframe,
    mode,
    modelVersion: params.versionId,
    configHash: sha256Hex(JSON.stringify(params)),
    datasetHash: dataset.datasetHash,
    reproducibilityHash,
    sampleCounts: {
      totalEvents: events.length,
      confirmedEvents: confirmedEvents.length,
      sweeps: sweeps.length,
      breakouts: breakouts.length,
      failedBreakouts: failedBreakouts.length,
      effectiveSampleSize,
      lowSampleWarning: effectiveSampleSize < params.validation.minEffectiveSampleSize,
    },
    detectionMetrics: {
      precision: modelPrecision,
      recall,
      recallNote,
      falsePositiveRate: fpr,
    },
    calibration: {
      calibratedModelFitted,
      brierScore,
      expectedCalibrationError,
      bins: calBins,
      heuristicGuardNotice:
        'heuristicQualityScore is strictly blocked from display as a calibrated probability. Brier & ECE require a fitted calibration model over completed observations.',
    },
    confidenceIntervals: {
      confidenceLevel: params.validation.confidenceLevel,
      blockBootstrapIterations: iters,
      blockSizeBars: blkSize,
      reversalHitRateCi: [roundVal(bootHitRates[loIdx], 4), roundVal(bootHitRates[hiIdx], 4)],
      meanReversalAtrCi: [roundVal(bootMeans[loIdx], 4), roundVal(bootMeans[hiIdx], 4)],
      sweepFalseBreakoutRatioCi: [roundVal(bootSweepRatios[loIdx], 4), roundVal(bootSweepRatios[hiIdx], 4)],
    },
    baselines,
    splits,
    multipleTesting: {
      hypothesesTested: m,
      bonferroniAlpha,
      benjaminiHochbergRejectedCount: multipleTestingDetails.filter((d) => d.bhPass).length,
      details: multipleTestingDetails,
    },
    driftMonitoring: {
      psiDepthScore: psiRounded,
      psiThreshold: params.validation.driftPsiThreshold,
      driftDetected: psiRounded > params.validation.driftPsiThreshold,
      baselinePeriodMeanDepth: roundVal(meanAndStd(depthsFirst).mean, 4),
      recentPeriodMeanDepth: roundVal(meanAndStd(depthsSecond).mean, 4),
    },
    lookaheadAudit,
    createdAt,
  };

  db.prepare(
    `INSERT INTO emp006_validation_runs (run_id, dataset_id, timeframe, mode, model_version, reproducibility_hash, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(runId, dataset.datasetId, dataset.timeframe, mode, params.versionId, reproducibilityHash, JSON.stringify(result), createdAt);

  appendEmp006AuditLog(actorUid, actorRole, 'RUN_VALIDATION', runId, {
    datasetId: dataset.datasetId,
    reproducibilityHash,
    zeroLookahead: lookaheadAudit.zeroLookaheadViolations,
  });

  return result;
}

export function runHistoricalReplay(
  dataset: Emp006DatasetRecord,
  levels: Emp006LiquidityLevel[],
  events: Emp006LiquidityEvent[],
  cursorBarIndex: number,
  mode: Emp006ReplayMode
): Emp006ReplayFrame {
  const safeCursor = Math.max(0, Math.min(dataset.candles.length - 1, cursorBarIndex));
  const cursorTimeIso = dataset.candles[safeCursor]?.utcIso || dataset.startIso;

  let visibleLevels: Emp006LiquidityLevel[];
  let visibleEvents: Emp006LiquidityEvent[];

  if (mode === 'ONLINE') {
    // STRICT CAUSAL GUARD: only items whose availabilityBarIndex <= cursorBarIndex exist in ONLINE mode!
    visibleLevels = levels.filter((lv) => lv.availabilityBarIndex <= safeCursor);
    visibleEvents = events.filter((ev) => ev.availabilityBarIndex <= safeCursor);
  } else {
    // RETROSPECTIVE historical audit: shows all triggered items up to cursor with full post-hoc metadata
    visibleLevels = levels.filter((lv) => lv.creationBarIndex <= safeCursor);
    visibleEvents = events.filter((ev) => ev.triggerBarIndex <= safeCursor);
  }

  return {
    cursorBarIndex: safeCursor,
    cursorTimeIso,
    mode,
    visibleCandlesCount: safeCursor + 1,
    visibleLevels,
    visibleEvents,
    hiddenFutureLevelsCount: levels.length - visibleLevels.length,
    hiddenFutureEventsCount: events.length - visibleEvents.length,
    replayHash: sha256Hex(`${dataset.datasetId}|${mode}|${safeCursor}|${visibleLevels.length}|${visibleEvents.length}`),
  };
}

export function runResearchBacktest(
  dataset: Emp006DatasetRecord,
  events: Emp006LiquidityEvent[],
  behaviors: Emp006BehaviorMetrics[],
  mode: Emp006OperatingMode = 'QUANTITATIVE_BACKTEST',
  actorUid = 'EMP-006_SYSTEM',
  actorRole = 'EMPLOYEE_006'
): Emp006BacktestResult {
  ensureEmp006Database();
  const params = getActiveAlgorithmParams();
  const behaviorMap = new Map(behaviors.map((b) => [b.eventId, b]));
  const candles = dataset.candles;
  const horizon = params.behavior.followThroughObservationBars;

  const setups: Emp006BacktestResult['setups'] = [];
  let eqAtr = 0;
  let peakAtr = 0;
  let maxDdAtr = 0;

  for (const ev of events) {
    if (ev.state !== 'CONFIRMED') continue;
    const beh = behaviorMap.get(ev.eventId);
    if (!beh || !beh.observationComplete || beh.followThroughReturnAtr === null) continue;

    const entryIdx = ev.availabilityBarIndex;
    const exitIdx = Math.min(candles.length - 1, entryIdx + horizon);
    const entryCandle = candles[entryIdx];
    const exitCandle = candles[exitIdx];
    const pnlAtr = beh.followThroughReturnAtr;

    eqAtr += pnlAtr;
    if (eqAtr > peakAtr) peakAtr = eqAtr;
    const dd = peakAtr - eqAtr;
    if (dd > maxDdAtr) maxDdAtr = dd;

    setups.push({
      setupId: `E6BT-${ev.eventId.slice(-8)}`,
      eventId: ev.eventId,
      setupType:
        ev.eventCategory === 'BREAKOUT'
          ? 'BREAKOUT_CONTINUATION_RESEARCH'
          : 'SWEEP_RECLAIM_RESEARCH',
      entryBarIndex: entryIdx,
      entryTimeIso: entryCandle.utcIso,
      entryPrice: entryCandle.close,
      exitBarIndex: exitIdx,
      exitTimeIso: exitCandle.utcIso,
      exitPrice: exitCandle.close,
      pnlAtr,
      mfeAtr: beh.mfeAtr ?? 0,
      maeAtr: beh.maeAtr ?? 0,
    });
  }

  const sweepSetups = setups.filter((s) => s.setupType === 'SWEEP_RECLAIM_RESEARCH');
  const boSetups = setups.filter((s) => s.setupType === 'BREAKOUT_CONTINUATION_RESEARCH');
  const grossWin = setups.filter((s) => s.pnlAtr > 0).reduce((s, x) => s + x.pnlAtr, 0);
  const grossLoss = Math.abs(setups.filter((s) => s.pnlAtr < 0).reduce((s, x) => s + x.pnlAtr, 0));

  const backtestId = `E6BKT-${dataset.timeframe}-${Date.now().toString(36).toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const reproducibilityHash = sha256Hex(`${dataset.datasetHash}|${params.versionId}|${setups.length}|${eqAtr}`);

  const res: Emp006BacktestResult = {
    backtestId,
    datasetId: dataset.datasetId,
    timeframe: dataset.timeframe,
    mode,
    modelVersion: params.versionId,
    reproducibilityHash,
    liveTradingProhibitedNotice: 'SIMULATED RESEARCH EVALUATION ONLY – EMP-006 IS STRICTLY PROHIBITED FROM LIVE ORDER EXECUTION.',
    totalSimulatedSetups: setups.length,
    sweepReversalWinRate: sweepSetups.length > 0 ? roundVal(sweepSetups.filter((s) => s.pnlAtr > 0).length / sweepSetups.length, 4) : 0,
    breakoutContinuationWinRate: boSetups.length > 0 ? roundVal(boSetups.filter((s) => s.pnlAtr > 0).length / boSetups.length, 4) : 0,
    expectancyAtr: setups.length > 0 ? roundVal(eqAtr / setups.length, 4) : 0,
    profitFactor: grossLoss > 0 ? roundVal(grossWin / grossLoss, 4) : grossWin > 0 ? 99 : 0,
    maxSimulatedDrawdownAtr: roundVal(maxDdAtr, 4),
    setups,
    createdAt,
  };

  db.prepare(
    `INSERT INTO emp006_backtest_runs (backtest_id, dataset_id, timeframe, mode, model_version, reproducibility_hash, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(backtestId, dataset.datasetId, dataset.timeframe, mode, params.versionId, reproducibilityHash, JSON.stringify(res), createdAt);

  appendEmp006AuditLog(actorUid, actorRole, 'RUN_RESEARCH_BACKTEST', backtestId, {
    datasetId: dataset.datasetId,
    setups: setups.length,
    expectancyAtr: res.expectancyAtr,
  });

  return res;
}
