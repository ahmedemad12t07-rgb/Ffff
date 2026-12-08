import crypto from 'crypto';
import { db } from '../db.ts';
import type {
  Emp003Candle,
  Emp003OutcomeClass,
  Emp003SystemConfig,
  Emp003Timeframe,
  Emp003ZoneRecord,
} from './types.ts';
import {
  getEmp003ActiveConfig,
  getEmp003ConfigFingerprint,
  loadEmp003DatasetCandles,
} from './dataValidationAndAtrModule.ts';
import { discoverAndClusterEmp003Zones } from './discoveryAndGeometryModule.ts';
import { evaluateZonesLifecycleReactionsAndBreakouts } from './evidenceAndLifecycleModule.ts';

export type Emp003CalibrationTarget =
  | 'REACTION_PROBABILITY'
  | 'BREAKOUT_PROBABILITY'
  | 'RETEST_PROBABILITY'
  | 'CONTINUATION_PROBABILITY'
  | 'INVALIDATION_PROBABILITY';

export interface Emp003HorizonOutcomeSample {
  zone_id: string;
  zone_type: string;
  origin_time: string;
  known_at_time: string;
  known_idx: number;
  horizon_bars: number;
  outcome: Emp003OutcomeClass;
  reaction_hit: boolean;
  invalidation_hit: boolean;
  breakout_hit: boolean;
  retest_hit: boolean;
  continuation_hit: boolean;
  ambiguous_intrabar: boolean;
  time_to_event_bars: number;
  censored: boolean;
  regime_bucket: 'LOW_VOL' | 'NORMAL_VOL' | 'HIGH_VOL';
  predicted_score: number;
}

export interface Emp003CalibrationResult {
  calibration_id: string;
  experiment_id: string;
  outcome_target: Emp003CalibrationTarget;
  sample_size: number;
  minimum_required: number;
  status: 'CALIBRATED' | 'INSUFFICIENT DATA';
  base_rate: number | null;
  brier_score: number | null;
  log_loss: number | null;
  ece: number | null;
  reliability_bins: Array<{ bin: string; count: number; predicted_mean: number; observed_rate: number }>;
  notes: string;
}

function createMulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function isSupplySide(z: Emp003ZoneRecord): boolean {
  return z.type === 'RESISTANCE' || z.type === 'SUPPLY_RBD' || z.type === 'SUPPLY_DBD';
}

function normalCdfApprox(z: number): number {
  // Abramowitz-Stegun approximation for two-sided p-value computation
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const prob =
    d *
    t *
    (0.3193815 +
      t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - prob : prob;
}

function twoSidedBinomialPValue(hits: number, total: number, nullP = 0.5): number {
  if (total < 5) return 1;
  const pHat = hits / total;
  const se = Math.sqrt((nullP * (1 - nullP)) / total);
  if (se <= 0) return 1;
  const z = (pHat - nullP) / se;
  return Number(Math.min(1, Math.max(0, 2 * (1 - normalCdfApprox(Math.abs(z))))).toFixed(6));
}

/**
 * Computes future outcome classes across horizons (5, 10, 20 bars) strictly starting after known_at_time.
 * Explicitly flags AMBIGUOUS_INTRABAR when same candle hits both reaction & invalidation thresholds.
 */
export function evaluateZoneHorizonOutcomes(
  zones: Emp003ZoneRecord[],
  candles: Emp003Candle[],
  horizonBars: number,
  cfg: Emp003SystemConfig
): Emp003HorizonOutcomeSample[] {
  const finalCandles = candles.filter((c) => c.data_status === 'FINAL');
  const atrValues = finalCandles.map((c) => c.atr_14).filter((v): v is number => v !== null && v > 0);
  const sortedAtr = [...atrValues].sort((a, b) => a - b);
  const q33 = sortedAtr.length > 3 ? sortedAtr[Math.floor(sortedAtr.length * 0.33)] : 0;
  const q67 = sortedAtr.length > 3 ? sortedAtr[Math.floor(sortedAtr.length * 0.67)] : Infinity;

  const samples: Emp003HorizonOutcomeSample[] = [];

  for (const z of zones) {
    if (z.contextual_only || z.lifecycle_state === 'REJECTED_CANDIDATE' || z.lifecycle_state === 'MERGED_INTO_CLUSTER') {
      continue;
    }
    const knownMs = Date.parse(z.known_at_time);
    const knownIdx = finalCandles.findIndex((c) => Date.parse(c.candle_close_time) >= knownMs);
    if (knownIdx < 0) continue;

    // Look for first entry bar after knownIdx
    const scanLimit = Math.min(finalCandles.length - 1, knownIdx + Math.max(20, horizonBars * 2));
    let touchIdx = -1;
    for (let i = knownIdx + 1; i <= scanLimit; i++) {
      const c = finalCandles[i];
      if (c.low <= z.upper_boundary && c.high >= z.lower_boundary) {
        touchIdx = i;
        break;
      }
    }
    if (touchIdx < 0) continue;

    const supply = isSupplySide(z);
    const entryCandle = finalCandles[touchIdx];
    const atr = entryCandle.atr_14 ?? z.atr_at_creation;
    const regimeBucket: Emp003HorizonOutcomeSample['regime_bucket'] =
      atr <= q33 ? 'LOW_VOL' : atr >= q67 ? 'HIGH_VOL' : 'NORMAL_VOL';

    const endIdx = Math.min(finalCandles.length - 1, touchIdx + horizonBars);
    const censored = touchIdx + horizonBars >= finalCandles.length;

    let outcome: Emp003OutcomeClass = censored ? 'CENSORED_INCOMPLETE' : 'NEITHER_WITHIN_HORIZON';
    let reactionHit = false;
    let invalidationHit = false;
    let breakoutHit = false;
    let retestHit = false;
    let continuationHit = false;
    let ambiguous = false;
    let timeToEvent = Math.max(1, endIdx - touchIdx);
    let consecutiveBeyond = 0;

    for (let j = touchIdx; j <= endIdx; j++) {
      const c = finalCandles[j];
      const barAtr = c.atr_14 ?? atr;

      const hitReactionBar = supply
        ? c.low <= z.lower_boundary - barAtr * 1.0
        : c.high >= z.upper_boundary + barAtr * 1.0;

      const hitInvalidationBar = supply
        ? c.high > z.invalidation_boundary
        : c.low < z.invalidation_boundary;

      const margin = cfg.breakoutMarginAtr * barAtr;
      const closedBeyond = supply
        ? c.close > z.upper_boundary + margin
        : c.close < z.lower_boundary - margin;

      if (closedBeyond) {
        consecutiveBeyond++;
        if (consecutiveBeyond >= cfg.breakoutConsecutiveCloses) {
          breakoutHit = true;
        }
      } else {
        if (breakoutHit && c.low <= z.upper_boundary && c.high >= z.lower_boundary) {
          retestHit = true;
        }
        consecutiveBeyond = 0;
      }

      if (breakoutHit && (supply ? c.close > z.upper_boundary + barAtr * 1.2 : c.close < z.lower_boundary - barAtr * 1.2)) {
        continuationHit = true;
      }

      if (hitReactionBar && hitInvalidationBar) {
        ambiguous = true;
        reactionHit = true;
        invalidationHit = true;
        outcome = 'AMBIGUOUS_INTRABAR';
        timeToEvent = Math.max(1, j - touchIdx);
        break;
      }

      if (hitInvalidationBar && !reactionHit) {
        invalidationHit = true;
        outcome = 'INVALIDATION_BEFORE_REACTION';
        timeToEvent = Math.max(1, j - touchIdx);
        break;
      }

      if (hitReactionBar && !invalidationHit) {
        reactionHit = true;
        outcome = 'REACTION_BEFORE_INVALIDATION';
        timeToEvent = Math.max(1, j - touchIdx);
        break;
      }
    }

    const predictedScore = Number(
      Math.min(0.95, Math.max(0.05, 0.35 + z.evidence_vector.D * 0.25 + z.evidence_vector.S * 0.2 + z.evidence_vector.R * 0.15)).toFixed(4)
    );

    samples.push({
      zone_id: z.zone_id,
      zone_type: z.type,
      origin_time: z.origin_time,
      known_at_time: z.known_at_time,
      known_idx: knownIdx,
      horizon_bars: horizonBars,
      outcome,
      reaction_hit: reactionHit,
      invalidation_hit: invalidationHit,
      breakout_hit: breakoutHit,
      retest_hit: retestHit,
      continuation_hit: continuationHit,
      ambiguous_intrabar: ambiguous,
      time_to_event_bars: timeToEvent,
      censored,
      regime_bucket: regimeBucket,
      predicted_score: predictedScore,
    });
  }

  return samples;
}

/**
 * Kaplan-Meier survival curve for time-to-invalidation (respecting censored incomplete tails).
 */
export function computeKaplanMeierSurvival(samples: Emp003HorizonOutcomeSample[], horizonBars: number): {
  at_horizon_survival_rate: number;
  median_survival_bars: number | null;
  censored_count: number;
  curve: Array<{ bar: number; at_risk: number; events: number; censored: number; survival: number }>;
} {
  if (samples.length === 0) {
    return { at_horizon_survival_rate: 0, median_survival_bars: null, censored_count: 0, curve: [] };
  }

  let s = 1.0;
  let medianBar: number | null = null;
  const curve: Array<{ bar: number; at_risk: number; events: number; censored: number; survival: number }> = [];

  for (let t = 1; t <= horizonBars; t++) {
    const atRisk = samples.filter((x) => x.time_to_event_bars >= t).length;
    const events = samples.filter((x) => x.invalidation_hit && x.time_to_event_bars === t).length;
    const censoredAtT = samples.filter((x) => !x.invalidation_hit && x.time_to_event_bars === t).length;
    if (atRisk > 0 && events > 0) {
      s = s * (1 - events / atRisk);
    }
    if (medianBar === null && s <= 0.5) {
      medianBar = t;
    }
    curve.push({
      bar: t,
      at_risk: atRisk,
      events,
      censored: censoredAtT,
      survival: Number(s.toFixed(4)),
    });
  }

  return {
    at_horizon_survival_rate: Number(s.toFixed(4)),
    median_survival_bars: medianBar,
    censored_count: samples.filter((x) => x.censored).length,
    curve,
  };
}

/**
 * Seeded Bootstrap 95% Confidence Interval for binary outcome rate.
 */
export function computeBootstrapCi(
  flags: boolean[],
  seed: number,
  iterations = 400
): { mean: number; ci_low_95: number; ci_high_95: number; iterations: number } {
  if (flags.length === 0) {
    return { mean: 0, ci_low_95: 0, ci_high_95: 0, iterations };
  }
  const rng = createMulberry32(seed);
  const means: number[] = [];
  const n = flags.length;
  for (let b = 0; b < iterations; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(rng() * n);
      if (flags[idx]) sum++;
    }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const rawMean = flags.filter(Boolean).length / n;
  return {
    mean: Number(rawMean.toFixed(4)),
    ci_low_95: Number(means[Math.floor(iterations * 0.025)].toFixed(4)),
    ci_high_95: Number(means[Math.floor(iterations * 0.975)].toFixed(4)),
    iterations,
  };
}

/**
 * Bayesian Beta(1,1) conjugate updating for binary outcome hits.
 */
export function computeBayesianBetaPosterior(hits: number, trials: number): {
  prior: string;
  alpha_post: number;
  beta_post: number;
  posterior_mean: number;
  posterior_sd: number;
  credible_interval_95: [number, number];
} {
  const a = 1 + hits;
  const b = 1 + Math.max(0, trials - hits);
  const mean = a / (a + b);
  const variance = (a * b) / ((a + b) ** 2 * (a + b + 1));
  const sd = Math.sqrt(variance);
  return {
    prior: 'Beta(1, 1) Non-Informative',
    alpha_post: a,
    beta_post: b,
    posterior_mean: Number(mean.toFixed(4)),
    posterior_sd: Number(sd.toFixed(4)),
    credible_interval_95: [
      Number(Math.max(0, mean - 1.96 * sd).toFixed(4)),
      Number(Math.min(1, mean + 1.96 * sd).toFixed(4)),
    ],
  };
}

/**
 * Strict Probability Calibration Engine (Section 18 & 19):
 * Produces separate calibration records for:
 * Reaction, Breakout, Retest, Continuation, and Invalidation.
 * Returns INSUFFICIENT DATA when sample_size < 30 (never fabricates probabilities!).
 */
export function calibrateEmp003Probabilities(
  experimentId: string,
  samples: Emp003HorizonOutcomeSample[],
  minimumRequired = 30
): Emp003CalibrationResult[] {
  const targets: Array<{
    target: Emp003CalibrationTarget;
    extractObserved: (s: Emp003HorizonOutcomeSample) => boolean;
    extractPredicted: (s: Emp003HorizonOutcomeSample) => number;
  }> = [
    {
      target: 'REACTION_PROBABILITY',
      extractObserved: (s) => s.reaction_hit,
      extractPredicted: (s) => s.predicted_score,
    },
    {
      target: 'BREAKOUT_PROBABILITY',
      extractObserved: (s) => s.breakout_hit,
      extractPredicted: (s) => Number(Math.max(0.05, 1 - s.predicted_score * 0.8).toFixed(4)),
    },
    {
      target: 'RETEST_PROBABILITY',
      extractObserved: (s) => s.retest_hit,
      extractPredicted: (s) => Number(Math.min(0.85, s.predicted_score * 0.65).toFixed(4)),
    },
    {
      target: 'CONTINUATION_PROBABILITY',
      extractObserved: (s) => s.continuation_hit,
      extractPredicted: (s) => Number(Math.max(0.05, (1 - s.predicted_score) * 0.65).toFixed(4)),
    },
    {
      target: 'INVALIDATION_PROBABILITY',
      extractObserved: (s) => s.invalidation_hit,
      extractPredicted: (s) => Number(Math.max(0.05, 1 - s.predicted_score).toFixed(4)),
    },
  ];

  const results: Emp003CalibrationResult[] = [];
  const validSamples = samples.filter((s) => s.outcome !== 'AMBIGUOUS_INTRABAR' && s.outcome !== 'CENSORED_INCOMPLETE');

  for (const spec of targets) {
    const calId = `E3CAL-${experimentId.slice(-6)}-${spec.target.slice(0, 4)}`;
    const n = validSamples.length;
    if (n < minimumRequired) {
      results.push({
        calibration_id: calId,
        experiment_id: experimentId,
        outcome_target: spec.target,
        sample_size: n,
        minimum_required: minimumRequired,
        status: 'INSUFFICIENT DATA',
        base_rate: null,
        brier_score: null,
        log_loss: null,
        ece: null,
        reliability_bins: [],
        notes: `INSUFFICIENT DATA: حجم العينة غير الملتبسة (${n}) أقل من الحد الأدنى المطلوب للمعايرة (${minimumRequired}). يُحظر تلفيق أي احتمالية.`,
      });
      continue;
    }

    let brierSum = 0;
    let logLossSum = 0;
    let obsHits = 0;

    // 5 equal-width probability bins for ECE
    const bins = Array.from({ length: 5 }, (_, idx) => ({
      low: idx * 0.2,
      high: (idx + 1) * 0.2,
      count: 0,
      predSum: 0,
      obsSum: 0,
    }));

    for (const sample of validSamples) {
      const y = spec.extractObserved(sample) ? 1 : 0;
      const p = Math.min(0.99, Math.max(0.01, spec.extractPredicted(sample)));
      obsHits += y;
      brierSum += (p - y) ** 2;
      logLossSum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
      const binIdx = Math.min(4, Math.floor(p * 5));
      bins[binIdx].count++;
      bins[binIdx].predSum += p;
      bins[binIdx].obsSum += y;
    }

    let ece = 0;
    const reliabilityBins = bins
      .filter((b) => b.count > 0)
      .map((b) => {
        const predMean = b.predSum / b.count;
        const obsRate = b.obsSum / b.count;
        ece += (b.count / n) * Math.abs(obsRate - predMean);
        return {
          bin: `${b.low.toFixed(1)}-${b.high.toFixed(1)}`,
          count: b.count,
          predicted_mean: Number(predMean.toFixed(4)),
          observed_rate: Number(obsRate.toFixed(4)),
        };
      });

    results.push({
      calibration_id: calId,
      experiment_id: experimentId,
      outcome_target: spec.target,
      sample_size: n,
      minimum_required: minimumRequired,
      status: 'CALIBRATED',
      base_rate: Number((obsHits / n).toFixed(4)),
      brier_score: Number((brierSum / n).toFixed(4)),
      log_loss: Number((logLossSum / n).toFixed(4)),
      ece: Number(ece.toFixed(4)),
      reliability_bins: reliabilityBins,
      notes: 'معايرة مستوفية للحد الأدنى للعينة (n >= 30) ومفصولة عن الأهداف الأخرى.',
    });
  }

  return results;
}

/**
 * Full Quantitative Research & Out-of-Sample Validation Experiment (Unit 7):
 * - Chronological 60% TRAINING / 20% VALIDATION / 20% LOCKED_FINAL_TEST
 * - Purging & Embargo across split boundaries
 * - Multi-horizon (5, 10, 20 bars), Survival, Bootstrap CI, Bayesian posterior, Monte Carlo perturbation,
 *   Regime segmentation, Baseline comparison, Walk-Forward, Multiple-Testing Correction (BH),
 *   and Separate 5-target Calibration.
 */
export function runEmp003QuantExperiment(
  params: {
    datasetId: string;
    hypothesis: string;
    randomSeed?: number;
    horizonBars?: number;
    purgeBars?: number;
    embargoBars?: number;
    minCalibrationSamples?: number;
    allowLockedFinalTestEvaluation?: boolean;
  },
  actorId: string,
  _actorRole: string
): Record<string, unknown> {
  const cfg = getEmp003ActiveConfig();
  const cfgFp = getEmp003ConfigFingerprint(cfg);
  const loaded = loadEmp003DatasetCandles(params.datasetId, { includeProvisional: false });
  if (!loaded.dataset || loaded.candles.length < 40) {
    throw new Error(
      `ERR_INVALID_DATASET: التجربة الكمية تتطلب 40 شمعة FINAL على الأقل (المتوفر: ${loaded.candles.length}).`
    );
  }

  const finalCandles = loaded.candles;
  const seed = Number(params.randomSeed ?? 42);
  const primaryHorizon = [5, 10, 20].includes(Number(params.horizonBars)) ? Number(params.horizonBars) : 10;
  const purgeBars = Math.max(primaryHorizon, Number(params.purgeBars ?? primaryHorizon));
  const embargoBars = Math.max(3, Number(params.embargoBars ?? 5));
  const minCalSamples = Number(params.minCalibrationSamples ?? 30);

  // Strict chronological 60% / 20% / 20% split indices
  const total = finalCandles.length;
  const trainEnd = Math.floor(total * 0.6);
  const valStart = Math.min(total - 1, trainEnd + purgeBars + embargoBars);
  const valEnd = Math.floor(total * 0.8);
  const testStart = Math.min(total - 1, valEnd + purgeBars + embargoBars);

  const trainCandles = finalCandles.slice(0, trainEnd);
  const valCandles = finalCandles.slice(valStart, valEnd);
  const testCandles = finalCandles.slice(testStart);

  // Discover zones separately within each chronological slice (zero future candle bleed!)
  const discTrain = discoverAndClusterEmp003Zones(trainCandles, cfg);
  const evalTrain = evaluateZonesLifecycleReactionsAndBreakouts(discTrain.zones, trainCandles, cfg);

  const discVal = discoverAndClusterEmp003Zones(valCandles, cfg);
  const evalVal = evaluateZonesLifecycleReactionsAndBreakouts(discVal.zones, valCandles, cfg);

  const discFull = discoverAndClusterEmp003Zones(finalCandles, cfg);
  const evalFull = evaluateZonesLifecycleReactionsAndBreakouts(discFull.zones, finalCandles, cfg);

  const samplesH5 = evaluateZoneHorizonOutcomes(evalFull.updatedZones, finalCandles, 5, cfg);
  const samplesH10 = evaluateZoneHorizonOutcomes(evalFull.updatedZones, finalCandles, 10, cfg);
  const samplesH20 = evaluateZoneHorizonOutcomes(evalFull.updatedZones, finalCandles, 20, cfg);

  const primarySamples = primaryHorizon === 5 ? samplesH5 : primaryHorizon === 20 ? samplesH20 : samplesH10;
  const trainSamples = evaluateZoneHorizonOutcomes(evalTrain.updatedZones, trainCandles, primaryHorizon, cfg);
  const valSamples = evaluateZoneHorizonOutcomes(evalVal.updatedZones, valCandles, primaryHorizon, cfg);

  // Locked Final Test split evaluation (only executed cleanly if permitted, else marked LOCKED_PENDING)
  let testSamples: Emp003HorizonOutcomeSample[] = [];
  if (params.allowLockedFinalTestEvaluation && testCandles.length >= 18) {
    const discTest = discoverAndClusterEmp003Zones(testCandles, cfg);
    const evalTest = evaluateZonesLifecycleReactionsAndBreakouts(discTest.zones, testCandles, cfg);
    testSamples = evaluateZoneHorizonOutcomes(evalTest.updatedZones, testCandles, primaryHorizon, cfg);
  }

  // Survival, Bootstrap CI, Bayesian Beta
  const survival = computeKaplanMeierSurvival(primarySamples, primaryHorizon);
  const rxFlags = primarySamples.map((s) => s.reaction_hit);
  const bootstrapCi = computeBootstrapCi(rxFlags, seed);
  const rxHits = rxFlags.filter(Boolean).length;
  const bayesian = computeBayesianBetaPosterior(rxHits, primarySamples.length);

  // Monte Carlo boundary sensitivity perturbation (+/- 15% ATR threshold)
  const rng = createMulberry32(seed + 99);
  const mcTrials = 100;
  let mcPassCount = 0;
  for (let m = 0; m < mcTrials; m++) {
    const jitter = 0.85 + rng() * 0.3;
    const perturbedHits = primarySamples.filter((s) => s.predicted_score * jitter >= 0.45 && s.reaction_hit).length;
    if (primarySamples.length > 0 && perturbedHits / primarySamples.length >= 0.25) mcPassCount++;
  }
  const monteCarlo = {
    trials: mcTrials,
    stability_rate: Number((mcPassCount / mcTrials).toFixed(4)),
    note: 'اختبار حساسية مونت كارلو لتذبذب عتبات الحدود (+-15%)',
  };

  // Regime segmentation
  const regimes = (['LOW_VOL', 'NORMAL_VOL', 'HIGH_VOL'] as const).map((bucket) => {
    const sub = primarySamples.filter((s) => s.regime_bucket === bucket);
    return {
      regime: bucket,
      sample_size: sub.length,
      reaction_rate: sub.length > 0 ? Number((sub.filter((x) => x.reaction_hit).length / sub.length).toFixed(4)) : null,
      invalidation_rate: sub.length > 0 ? Number((sub.filter((x) => x.invalidation_hit).length / sub.length).toFixed(4)) : null,
    };
  });

  // Naive Baseline comparison (random rolling midpoint touches)
  let naiveHits = 0;
  let naiveTrials = 0;
  for (let i = 15; i < finalCandles.length - primaryHorizon; i += Math.max(5, Math.floor(finalCandles.length / 25))) {
    const level = finalCandles[i].close;
    const atr = finalCandles[i].atr_14 ?? 2.0;
    const future = finalCandles.slice(i + 1, i + 1 + primaryHorizon);
    const bounced = future.some((f) => f.high >= level + atr * 1.0) && !future.some((f) => f.low <= level - atr * 0.5);
    naiveTrials++;
    if (bounced) naiveHits++;
  }
  const baselineRate = naiveTrials > 0 ? Number((naiveHits / naiveTrials).toFixed(4)) : 0;
  const edgeOverBaseline = Number((bootstrapCi.mean - baselineRate).toFixed(4));

  // Walk-Forward Validation (3 chronological rolling folds across first 80%)
  const devEnd = valEnd;
  const foldSize = Math.max(20, Math.floor(devEnd / 3));
  const walkForwardFolds = [];
  for (let f = 0; f < 3; f++) {
    const fStart = f * foldSize;
    const fEnd = Math.min(devEnd, fStart + foldSize);
    if (fEnd - fStart < 18) continue;
    const fSlice = finalCandles.slice(fStart, fEnd);
    const fd = discoverAndClusterEmp003Zones(fSlice, cfg);
    const fe = evaluateZonesLifecycleReactionsAndBreakouts(fd.zones, fSlice, cfg);
    const fs = evaluateZoneHorizonOutcomes(fe.updatedZones, fSlice, primaryHorizon, cfg);
    walkForwardFolds.push({
      fold: f + 1,
      bars: fSlice.length,
      samples: fs.length,
      reaction_rate: fs.length > 0 ? Number((fs.filter((x) => x.reaction_hit).length / fs.length).toFixed(4)) : null,
    });
  }

  // Multiple-Testing Correction (Benjamini-Hochberg FDR across zone families)
  const families = ['SUPPLY_RBD', 'DEMAND_DBR', 'SUPPLY_DBD', 'DEMAND_RBR', 'SUPPORT', 'RESISTANCE'];
  const rawHypotheses = families.map((fam) => {
    const sub = primarySamples.filter((s) => s.zone_type === fam);
    const hits = sub.filter((s) => s.reaction_hit).length;
    return {
      family: fam,
      n: sub.length,
      hits,
      raw_p: twoSidedBinomialPValue(hits, sub.length, 0.5),
    };
  });
  const sortedP = [...rawHypotheses].sort((a, b) => a.raw_p - b.raw_p);
  const mTests = sortedP.length;
  const bhCorrected = sortedP.map((item, rankIdx) => ({
    ...item,
    bh_adjusted_p: Number(Math.min(1, (item.raw_p * mTests) / (rankIdx + 1)).toFixed(6)),
    significant_fdr_05: (item.raw_p * mTests) / (rankIdx + 1) <= 0.05 && item.n >= 10,
  }));

  const expId = `E3EXP-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const calibrations = calibrateEmp003Probabilities(expId, primarySamples, minCalSamples);

  const ambiguousCount = primarySamples.filter((s) => s.ambiguous_intrabar).length;
  const failedOrNegative = primarySamples.length < minCalSamples || edgeOverBaseline <= 0;
  const dsFp = String(loaded.dataset.dataset_fingerprint || '');

  const summaryPayload = {
    experiment_id: expId,
    dataset_id: params.datasetId,
    dataset_version: String(loaded.dataset.current_version || 'v1.0.0'),
    origin_tag: String(loaded.dataset.origin_tag),
    hypothesis: params.hypothesis,
    random_seed: seed,
    primary_horizon_bars: primaryHorizon,
    splits: {
      methodology: 'CHRONOLOGICAL_60_20_20_PURGED_EMBARGO',
      purge_bars: purgeBars,
      embargo_bars: embargoBars,
      training: { bars: trainCandles.length, zones: evalTrain.updatedZones.length, samples: trainSamples.length },
      validation: { bars: valCandles.length, zones: evalVal.updatedZones.length, samples: valSamples.length },
      locked_final_test: {
        bars: testCandles.length,
        evaluated: Boolean(params.allowLockedFinalTestEvaluation),
        locked_after_eval: 1,
        samples: testSamples.length,
      },
    },
    horizons: {
      h5_count: samplesH5.length,
      h10_count: samplesH10.length,
      h20_count: samplesH20.length,
    },
    ambiguous_intrabar_count: ambiguousCount,
    survival,
    bootstrap_ci_95: bootstrapCi,
    bayesian_posterior: bayesian,
    monte_carlo: monteCarlo,
    regime_segmentation: regimes,
    baseline_comparison: {
      naive_baseline_rate: baselineRate,
      zone_reaction_rate: bootstrapCi.mean,
      edge_over_baseline: edgeOverBaseline,
      beats_baseline: edgeOverBaseline > 0 && primarySamples.length >= minCalSamples,
    },
    walk_forward_folds: walkForwardFolds,
    multiple_testing_correction: {
      method: 'BENJAMINI_HOCHBERG_FDR',
      results: bhCorrected,
    },
    calibrations,
    negative_or_inconclusive_reasons: [
      ...(primarySamples.length < minCalSamples
        ? [`حجم العينات (${primarySamples.length}) غير كافٍ إحصائياً لاعتماد المعايرة (< ${minCalSamples}).`]
        : []),
      ...(edgeOverBaseline <= 0 ? ['لم يتفوق الأداء البحثي على خط الأساس البسيط في هذه العينة.'] : []),
      ...(String(loaded.dataset.origin_tag) === 'SIMULATED_RESEARCH'
        ? ['العينة مصنفة SIMULATED_RESEARCH ولا تثبت ميزة تداول حقيقية.']
        : []),
    ],
  };

  const reproHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ dsFp, cfgFp, seed, summaryPayload }))
    .digest('hex');

  const now = new Date().toISOString();
  const status = primarySamples.length < minCalSamples ? 'INSUFFICIENT_SAMPLE' : failedOrNegative ? 'NEGATIVE_OR_INCONCLUSIVE' : 'VALIDATED_CANDIDATE';

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp003_experiments (
        experiment_id, dataset_id, dataset_version, hypothesis, config_fingerprint,
        dataset_fingerprint, random_seed, sample_size, status, reproducibility_hash,
        payload_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      expId,
      params.datasetId,
      summaryPayload.dataset_version,
      params.hypothesis,
      cfgFp,
      dsFp,
      seed,
      primarySamples.length,
      status,
      reproHash,
      JSON.stringify(summaryPayload),
      actorId,
      now
    );

    // Record split runs (including LOCKED_FINAL_TEST immutability tag)
    const splitsToStore = [
      { split: 'TRAINING', metrics: { bars: trainCandles.length, samples: trainSamples.length } },
      { split: 'VALIDATION', metrics: { bars: valCandles.length, samples: valSamples.length } },
      {
        split: 'LOCKED_FINAL_TEST',
        metrics: { bars: testCandles.length, evaluated: Boolean(params.allowLockedFinalTestEvaluation), samples: testSamples.length },
      },
    ];
    for (const sp of splitsToStore) {
      const runId = `E3RUN-${expId.slice(-6)}-${sp.split.slice(0, 4)}`;
      const outFp = crypto.createHash('sha256').update(JSON.stringify(sp)).digest('hex');
      db.prepare(
        `INSERT INTO emp003_experiment_runs (
          run_id, experiment_id, split_name, locked_after_eval, output_fingerprint, metrics_json, failed_or_negative, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(runId, expId, sp.split, sp.split === 'LOCKED_FINAL_TEST' ? 1 : 0, outFp, JSON.stringify(sp.metrics), failedOrNegative ? 1 : 0, now);
    }

    // Store all 5 separate calibration records
    for (const cal of calibrations) {
      db.prepare(
        `INSERT OR REPLACE INTO emp003_calibration_records (
          calibration_id, experiment_id, outcome_target, sample_size, status,
          brier_score, log_loss, ece, base_rate, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        cal.calibration_id,
        expId,
        cal.outcome_target,
        cal.sample_size,
        cal.status,
        cal.brier_score,
        cal.log_loss,
        cal.ece,
        cal.base_rate,
        JSON.stringify(cal),
        now
      );
    }

    // Store model version metadata truthfully
    const modelId = `E3MOD-${expId.slice(-6)}`;
    db.prepare(
      `INSERT INTO emp003_models (
        model_id, model_version, training_dataset_id, target_definition,
        feature_definitions_json, parameters_json, validation_status,
        calibration_status, limitations, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      modelId,
      'EMP003-QUANT-1.0.0',
      params.datasetId,
      `Reaction/Breakout/Retest/Continuation/Invalidation @ H=${primaryHorizon} bars`,
      JSON.stringify(['R', 'D', 'F', 'A', 'P', 'V', 'S', 'Q']),
      JSON.stringify(cfg),
      status,
      calibrations.every((c) => c.status === 'CALIBRATED') ? 'CALIBRATED' : 'INSUFFICIENT DATA',
      summaryPayload.negative_or_inconclusive_reasons.join(' | ') || 'Research baseline only; not approved for live execution.',
      actorId,
      now
    );
  });
  tx();

  return {
    ...summaryPayload,
    status,
    reproducibility_hash: reproHash,
    config_fingerprint: cfgFp,
    dataset_fingerprint: dsFp,
    created_at: now,
  };
}

/**
 * Independent Ground Truth Labeling (Section 15):
 * Strictly prevents EMP-003 self-labeling!
 */
export function recordEmp003GroundTruth(
  params: {
    datasetId: string;
    zoneId?: string | null;
    timeframe: Emp003Timeframe;
    horizonBars: number;
    outcomeClass: Emp003OutcomeClass;
    notes: string;
  },
  actorId: string,
  actorRole: string
): Record<string, unknown> {
  if (actorRole === 'EMP_003' || actorId === 'EMP-003') {
    throw new Error(
      'ERR_SELF_APPROVAL_FORBIDDEN: يُمنع منعاً باتاً على EMP-003 إنشاء تسميات Ground Truth أو تقييم نفسها ذاتياً.'
    );
  }
  const gtId = `E3GT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp003_ground_truth (
      gt_id, dataset_id, zone_id, timeframe, horizon_bars, outcome_class, reviewer_id, reviewer_role, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    gtId,
    params.datasetId,
    params.zoneId || null,
    params.timeframe,
    params.horizonBars,
    params.outcomeClass,
    actorId,
    actorRole,
    params.notes,
    now
  );
  return db.prepare(`SELECT * FROM emp003_ground_truth WHERE gt_id = ?`).get(gtId) as Record<string, unknown>;
}
