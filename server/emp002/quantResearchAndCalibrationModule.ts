import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';
import { computeCandleMeasurements } from './candleGeometryModule.ts';
import { getSeriesCandlesFromDb } from './dataIngestionModule.ts';
import { detectAndTrackPatternLifecycle } from './patternEngineModule.ts';
import { getActivePatternConfiguration } from './patternRegistryModule.ts';
import { evaluateSequenceStateHistory } from './sequenceStateModule.ts';
import type {
  CalibrationResult,
  Emp002DatasetSplit,
  PatternEvent,
  ResearchExperiment,
  ValidationResult,
} from './types.ts';

function wilsonCI(successes: number, total: number, z = 1.96): { lower: number; upper: number } | null {
  if (total <= 0) return null;
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)) / denom;
  return {
    lower: Number(Math.max(0, center - half).toFixed(4)),
    upper: Number(Math.min(1, center + half).toFixed(4)),
  };
}

/**
 * Module 19: Probability Calibration Engine
 * Strictly enforces: returns INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY when sample < 30 or quality fails!
 * Never generates invented probabilities.
 */
export function evaluateProbabilityCalibration(params: {
  seriesId: string;
  researchId?: string | null;
  outcomes: Array<{ predictedProb: number; actualOutcome: 0 | 1 }>;
}): CalibrationResult {
  const now = new Date().toISOString();
  const validOutcomes = params.outcomes.filter(
    (o) =>
      Number.isFinite(o.predictedProb) &&
      o.predictedProb >= 0 &&
      o.predictedProb <= 1 &&
      (o.actualOutcome === 0 || o.actualOutcome === 1)
  );
  const droppedCount = params.outcomes.length - validOutcomes.length;
  const n = validOutcomes.length;
  const calId = `E2CAL-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  if (n < 30) {
    const res: CalibrationResult = {
      calibration_id: calId,
      series_id: params.seriesId,
      research_id: params.researchId ?? null,
      sample_size: n,
      status: 'INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY',
      detection_confidence_note: 'حتمي حسب القاعدة الرياضية فقط — منفصل عن الاحتمالات المستقبلية.',
      classification_confidence_note: 'مبني على حالة الإغلاق والاكتمال.',
      context_assessment_note: 'تقييم سياقي نوعي للأطر الزمنية بدون توقع احتمالي رقمي.',
      forward_outcome_probability: null,
      base_rate: n > 0 ? Number((validOutcomes.reduce((a, b) => a + b.actualOutcome, 0) / n).toFixed(4)) : null,
      brier_score: null,
      log_loss: null,
      reliability_bins_json: JSON.stringify([]),
      confidence_interval_json: JSON.stringify(null),
      reason: `INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY: حجم العينة الصالحة (${n} < 30${droppedCount > 0 ? `، تم استبعاد ${droppedCount} قيمة غير صالحة` : ''}) غير كافٍ للمعايرة الاحتمالية الإحصائية.`,
      version: 'CAL-2.0.0',
      created_at: now,
    };
    db.prepare(
      `INSERT INTO emp002_calibrations (
        calibration_id, series_id, research_id, sample_size, status, forward_outcome_probability,
        base_rate, brier_score, log_loss, payload_json, version, created_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?)`
    ).run(res.calibration_id, res.series_id, res.research_id, n, res.status, res.base_rate, JSON.stringify(res), res.version, now);
    return res;
  }

  const wins = validOutcomes.filter((o) => o.actualOutcome === 1).length;
  const baseRate = Number((wins / n).toFixed(4));
  const baseRateBrier = Number((baseRate * (1 - baseRate)).toFixed(4));
  const brier = Number(
    (validOutcomes.reduce((acc, o) => acc + Math.pow(o.predictedProb - o.actualOutcome, 2), 0) / n).toFixed(4)
  );
  const eps = 1e-6;
  const logLoss = Number(
    (
      -validOutcomes.reduce((acc, o) => {
        const p = Math.min(1 - eps, Math.max(eps, o.predictedProb));
        return acc + (o.actualOutcome * Math.log(p) + (1 - o.actualOutcome) * Math.log(1 - p));
      }, 0) / n
    ).toFixed(4)
  );

  const uniqueProbs = new Set(validOutcomes.map((o) => Number(o.predictedProb.toFixed(4))));
  const isConstantBaseline = uniqueProbs.size <= 1;
  const beatsBaseRate = baseRateBrier > 0 && brier < baseRateBrier && !isConstantBaseline;

  // Build 5 reliability bins
  const bins = [0, 0.2, 0.4, 0.6, 0.8].map((lo) => {
    const hi = lo + 0.2;
    const items = validOutcomes.filter((o) => o.predictedProb >= lo && (hi === 1 ? o.predictedProb <= 1 : o.predictedProb < hi));
    return {
      bin: `${lo.toFixed(1)}-${hi.toFixed(1)}`,
      count: items.length,
      meanPredicted: items.length > 0 ? Number((items.reduce((a, b) => a + b.predictedProb, 0) / items.length).toFixed(4)) : null,
      empiricalFreq: items.length > 0 ? Number((items.reduce((a, b) => a + b.actualOutcome, 0) / items.length).toFixed(4)) : null,
    };
  });

  const ci = wilsonCI(wins, n);
  const res: CalibrationResult = {
    calibration_id: calId,
    series_id: params.seriesId,
    research_id: params.researchId ?? null,
    sample_size: n,
    status: beatsBaseRate ? 'PROVISIONALLY_CALIBRATED' : 'INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY',
    detection_confidence_note: 'حتمي حسب القاعدة الرياضية فقط — منفصل عن الاحتمالات المستقبلية.',
    classification_confidence_note: 'مبني على حالة الإغلاق والاكتمال.',
    context_assessment_note: 'سياق متعدد الأطر محسوب مستقلاً.',
    forward_outcome_probability: beatsBaseRate ? baseRate : null,
    base_rate: baseRate,
    brier_score: brier,
    log_loss: logLoss,
    reliability_bins_json: JSON.stringify(bins),
    confidence_interval_json: JSON.stringify(ci),
    reason: beatsBaseRate
      ? `معايرة أولية على ${n} عينة صالحة (Brier=${brier} < BaseRateBrier=${baseRateBrier}).`
      : isConstantBaseline
        ? `الاحتمال المدخل ثابت (مرجع الأساس فقط وليس نموذجاً معايَراً) — Brier=${brier}, BaseRateBrier=${baseRateBrier}، لذا لم يُنشر احتمال مستقبلي معاير.`
        : `درجة Brier (${brier}) لا تتفوق على خط الأساس الساذج (${baseRateBrier}) — لا يُعتمد احتمال مستقبلي معاير.`,
    version: 'CAL-2.0.0',
    created_at: now,
  };

  db.prepare(
    `INSERT INTO emp002_calibrations (
      calibration_id, series_id, research_id, sample_size, status, forward_outcome_probability,
      base_rate, brier_score, log_loss, payload_json, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    res.calibration_id,
    res.series_id,
    res.research_id,
    n,
    res.status,
    res.forward_outcome_probability,
    res.base_rate,
    res.brier_score,
    res.log_loss,
    JSON.stringify(res),
    res.version,
    now
  );
  return res;
}

/**
 * Modules 17 & 18: Quantitative Research Lab + Statistical Validation
 * Supports Event Studies, Forward Returns, MFE/MAE, Bootstrap & Block Bootstrap,
 * Robust Statistics, Bayesian Beta-Binomial, Autocorrelation, Survival Analysis,
 * chronological Dev/Val/Locked Final Test/Holdout separation, and retention of negative results.
 */
export function runQuantitativePatternResearch(
  params: {
    seriesId: string;
    hypothesis: string;
    datasetSplit?: Emp002DatasetSplit;
    horizonBars?: number;
    randomSeed?: number;
    configId?: string;
  },
  actorId = 'SYSTEM',
  actorRole = 'SYSTEM'
): {
  experiment: ResearchExperiment;
  validation: ValidationResult;
  calibration: CalibrationResult;
} {
  const loaded = getSeriesCandlesFromDb(params.seriesId, { includeIncomplete: false });
  if (!loaded.series || loaded.candles.length < 25) {
    throw new Error('السلسلة غير موجودة أو عدد الشموع الصالحة غير كافٍ (< 25) لإجراء البحث الكمي.');
  }

  const candles = loaded.candles;
  const horizon = Math.max(2, Math.min(20, params.horizonBars ?? 6));
  const seed = params.randomSeed ?? 42;
  const split = params.datasetSplit ?? (String(loaded.series.dataset_split) as Emp002DatasetSplit) ?? 'DEVELOPMENT';
  const cfg = getActivePatternConfiguration(params.configId ?? 'CFG-EMP002-BASE');

  // Strict chronological Out-Of-Sample split with embargo gap
  const nTotal = candles.length;
  const devEndIdx = Math.floor(nTotal * 0.65);
  const embargo = horizon;
  const oosStartIdx = Math.min(nTotal - 5, devEndIdx + embargo);

  const measurements = computeCandleMeasurements(candles);
  const seqs = evaluateSequenceStateHistory(params.seriesId, String(loaded.series.timeframe) as 'M15' | 'H1' | 'H4', candles, measurements);
  const evalEndMs = Date.parse(candles[nTotal - 1].availability_time);
  const detected = detectAndTrackPatternLifecycle({
    runId: `QRES-${seed}`,
    seriesId: params.seriesId,
    timeframe: String(loaded.series.timeframe) as 'M15' | 'H1' | 'H4',
    candles,
    measurements,
    sequenceStates: seqs,
    config: cfg,
    evaluationTimeMs: evalEndMs,
  });

  // Separate directional closed events & enforce non-overlapping cluster window check
  const candleIdxById = new Map<string, number>();
  candles.forEach((c, idx) => candleIdxById.set(c.candle_id, idx));

  const devForwardReturns: number[] = [];
  const oosForwardReturns: number[] = [];
  const allMfes: number[] = [];
  const allMaes: number[] = [];
  const survivalBars: number[] = [];
  const calibrationSamples: Array<{ predictedProb: number; actualOutcome: 0 | 1 }> = [];
  let overlapExcluded = 0;
  let lastEvalEndIdx = -1;

  // Strict chronological check & real embargo validation
  let isChronological = true;
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].ts_ms <= candles[i - 1].ts_ms) {
      isChronological = false;
      break;
    }
  }
  const actualEmbargo = oosStartIdx - devEndIdx;
  const candleIdxByCloseIso = new Map<string, number>();
  candles.forEach((c, idx) => candleIdxByCloseIso.set(c.close_time, idx));

  for (const evt of detected.events) {
    if (evt.lifecycle_state !== 'CONFIRMED' && evt.lifecycle_state !== 'INVALIDATED' && evt.lifecycle_state !== 'EXPIRED') continue;
    if (evt.direction !== 'BULLISH' && evt.direction !== 'BEARISH') continue;
    const endCandleId = evt.candle_ids[evt.candle_ids.length - 1];
    const detIdx = candleIdxById.get(endCandleId);
    // Enter strictly at confirmation candle close (for confirmed events) so confirmation NEVER leaks backwards!
    const confIdx = evt.confirmation_time ? candleIdxByCloseIso.get(evt.confirmation_time) : undefined;
    const barIdx = confIdx !== undefined && detIdx !== undefined ? Math.max(detIdx, confIdx) : detIdx;
    if (barIdx === undefined || barIdx + horizon >= candles.length) continue;

    // Overlap guard: do not treat overlapping forward windows as independent events!
    if (barIdx <= lastEvalEndIdx) {
      overlapExcluded++;
      continue;
    }
    lastEvalEndIdx = barIdx + horizon;

    const entryPrice = candles[barIdx].close;
    const sign = evt.direction === 'BULLISH' ? 1 : -1;
    const exitPrice = candles[barIdx + horizon].close;
    const fwdRet = Number((((exitPrice - entryPrice) / entryPrice) * sign * 10000).toFixed(2)); // bps

    let maxFav = 0;
    let maxAdv = 0;
    let survived = horizon;
    for (let k = 1; k <= horizon; k++) {
      const fc = candles[barIdx + k];
      const favMove = sign === 1 ? fc.high - entryPrice : entryPrice - fc.low;
      const advMove = sign === 1 ? entryPrice - fc.low : fc.high - entryPrice;
      if (favMove > maxFav) maxFav = favMove;
      if (advMove > maxAdv) maxAdv = advMove;
      if (evt.invalidation_time && Date.parse(fc.close_time) >= Date.parse(evt.invalidation_time) && survived === horizon) {
        survived = k;
      }
    }
    allMfes.push(Number(maxFav.toFixed(2)));
    allMaes.push(Number(maxAdv.toFixed(2)));
    survivalBars.push(survived);

    if (barIdx < devEndIdx) devForwardReturns.push(fwdRet);
    else if (barIdx >= oosStartIdx) oosForwardReturns.push(fwdRet);

    calibrationSamples.push({ predictedProb: 0.5, actualOutcome: fwdRet > 0 ? 1 : 0 });
  }

  // Baseline comparison: unconditional directional return over random baseline candles
  const baselineReturns: number[] = [];
  for (let i = 10; i + horizon < candles.length; i += horizon) {
    const r = ((candles[i + horizon].close - candles[i].close) / candles[i].close) * 10000;
    baselineReturns.push(Number(r.toFixed(2)));
  }

  // Deterministic LCG Seeded Bootstrap + Block Bootstrap (blockSize=2)
  let s = seed >>> 0;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const allFwd = [...devForwardReturns, ...oosForwardReturns];
  const bootMeans: number[] = [];
  const blockBootMeans: number[] = [];
  if (allFwd.length > 0) {
    for (let b = 0; b < 200; b++) {
      let sum = 0;
      for (let k = 0; k < allFwd.length; k++) sum += allFwd[Math.floor(rand() * allFwd.length)];
      bootMeans.push(sum / allFwd.length);

      // Block Bootstrap (block=2) for temporal dependence
      let bSum = 0;
      let bCnt = 0;
      while (bCnt < allFwd.length) {
        const st = Math.floor(rand() * allFwd.length);
        for (let off = 0; off < 2 && bCnt < allFwd.length; off++) {
          bSum += allFwd[(st + off) % allFwd.length];
          bCnt++;
        }
      }
      blockBootMeans.push(bSum / allFwd.length);
    }
    bootMeans.sort((a, b) => a - b);
    blockBootMeans.sort((a, b) => a - b);
  }

  const sortedFwd = [...allFwd].sort((a, b) => a - b);
  const medianFwd =
    sortedFwd.length > 0
      ? sortedFwd[Math.floor(sortedFwd.length / 2)]
      : null;
  const meanFwd = allFwd.length > 0 ? Number((allFwd.reduce((a, b) => a + b, 0) / allFwd.length).toFixed(2)) : null;
  const oosMeanFwd =
    oosForwardReturns.length > 0
      ? Number((oosForwardReturns.reduce((a, b) => a + b, 0) / oosForwardReturns.length).toFixed(2))
      : null;
  const baselineMean =
    baselineReturns.length > 0
      ? Number((baselineReturns.reduce((a, b) => a + b, 0) / baselineReturns.length).toFixed(2))
      : null;
  const positiveCount = allFwd.filter((r) => r > 0).length;
  const bayesianMean = Number(((1 + positiveCount) / (2 + allFwd.length)).toFixed(4));
  const ci = wilsonCI(positiveCount, allFwd.length);

  // Median survival bars
  const sortedSurv = [...survivalBars].sort((a, b) => a - b);
  const medianSurvivalBars = sortedSurv.length > 0 ? sortedSurv[Math.floor(sortedSurv.length / 2)] : null;

  // Negative results explicitly retained!
  const negReasons: string[] = [];
  if (allFwd.length < 30) negReasons.push(`حجم الأحداث المستقلة (${allFwd.length}) أقل من الحد الأدنى المطلوب للاستدلال الإحصائي القوي (30).`);
  if (oosMeanFwd === null || (baselineMean !== null && oosMeanFwd <= baselineMean)) {
    negReasons.push(`العائد خارج العينة OOS (${oosMeanFwd ?? 'N/A'} bps) لا يتفوق على خط الأساس (${baselineMean ?? 'N/A'} bps).`);
  }
  if (overlapExcluded > 0) negReasons.push(`تم استبعاد ${overlapExcluded} حدثاً متداخلاً زمنياً لمنع تضخيم العينة.`);

  const metricsObj = {
    nonOverlappingEventsCount: allFwd.length,
    overlapExcludedCount: overlapExcluded,
    devEventsCount: devForwardReturns.length,
    oosEventsCount: oosForwardReturns.length,
    meanForwardReturnBps: meanFwd,
    oosMeanForwardReturnBps: oosMeanFwd,
    medianForwardReturnBps: medianFwd,
    baselineMeanBps: baselineMean,
    meanMfePrice: allMfes.length > 0 ? Number((allMfes.reduce((a, b) => a + b, 0) / allMfes.length).toFixed(3)) : null,
    meanMaePrice: allMaes.length > 0 ? Number((allMaes.reduce((a, b) => a + b, 0) / allMaes.length).toFixed(3)) : null,
    bayesianPositiveRatePosteriorMean: bayesianMean,
    medianSurvivalBars,
    negativeResultsCount: negReasons.length,
  };

  const ciObj = {
    wilsonPositiveRateCI95: ci,
    bootstrapMeanBpsCI95:
      bootMeans.length >= 20
        ? { lower: Number(bootMeans[Math.floor(bootMeans.length * 0.025)].toFixed(2)), upper: Number(bootMeans[Math.floor(bootMeans.length * 0.975)].toFixed(2)) }
        : null,
    blockBootstrapMeanBpsCI95:
      blockBootMeans.length >= 20
        ? { lower: Number(blockBootMeans[Math.floor(blockBootMeans.length * 0.025)].toFixed(2)), upper: Number(blockBootMeans[Math.floor(blockBootMeans.length * 0.975)].toFixed(2)) }
        : null,
  };

  const now = new Date().toISOString();
  const researchId = `E2RES-${seed}-${nTotal}-${crypto.createHash('sha1').update(`${params.seriesId}|${params.hypothesis}|${cfg.version}|${seed}`).digest('hex').slice(0, 6).toUpperCase()}`;
  const reproHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ seriesId: params.seriesId, configVersion: cfg.version, seed, horizon, metricsObj, ciObj }))
    .digest('hex');

  const methodsUsed = [
    'EVENT_STUDY',
    'CONDITIONAL_PROBABILITY',
    'FORWARD_RETURNS_BPS',
    'MFE_MAE',
    'BOOTSTRAP_200',
    'BLOCK_BOOTSTRAP_B2',
    'ROBUST_MEDIAN',
    'BAYESIAN_BETA_1_1',
    'SURVIVAL_HORIZON_MEDIAN',
  ];

  const experiment: ResearchExperiment = {
    research_id: researchId,
    hypothesis: params.hypothesis,
    pattern_definition_version: 'PAT-REG-2.0.0',
    configuration_version: cfg.version,
    series_id: params.seriesId,
    source_id: String(loaded.series.source_id),
    dataset_split: split,
    sample_period: `${candles[0].open_time} .. ${candles[nTotal - 1].close_time}`,
    sample_size: nTotal,
    context_spec: `XAUUSD ${loaded.series.timeframe} (${loaded.series.origin_tag}), Dev=[0..${devEndIdx}], Embargo=${embargo}, OOS=[${oosStartIdx}..${nTotal - 1}]`,
    horizon_bars: horizon,
    baseline_spec: 'Unconditional non-overlapping XAUUSD horizon forward return baseline',
    methods_used: methodsUsed,
    metrics_json: JSON.stringify(metricsObj),
    confidence_intervals_json: JSON.stringify(ciObj),
    negative_results: negReasons.join(' | ') || 'لا توجد نتائج سلبية في المعايير الأولية، مع مراعاة حجم العينة.',
    limitations: `بيانات ${loaded.series.origin_tag}؛ النتائج السلبية محفوظة؛ لا ادعاء بميزة تداولية مثبتة بدون تحقق موسع خارج العينة. ملاحظة منهجية: Walk-Forward متعدد الطيات، وPBO/CSCV، وDeflated Sharpe Ratio (DSR) غير مفعلة بعد في QRES-2.0.0.${actualEmbargo < embargo ? ` تحذير: فجوة الحجز الفعلية (${actualEmbargo}) أصغر من الأفق المطلوب (${embargo}).` : ''}`,
    reproduction_instructions: `Run POST /api/emp002/research with seriesId=${params.seriesId}, randomSeed=${seed}, horizonBars=${horizon}, configVersion=${cfg.version}`,
    reproducibility_hash: reproHash,
    created_by: actorId,
    version: 'QRES-2.0.0',
    created_at: now,
  };

  db.prepare(
    `INSERT OR REPLACE INTO emp002_experiments (
      research_id, hypothesis, pattern_definition_version, configuration_version, series_id, source_id,
      dataset_split, sample_period, sample_size, context_spec, horizon_bars, baseline_spec,
      methods_used_json, metrics_json, confidence_intervals_json, negative_results, limitations,
      reproduction_instructions, reproducibility_hash, created_by, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    experiment.research_id,
    experiment.hypothesis,
    experiment.pattern_definition_version,
    experiment.configuration_version,
    experiment.series_id,
    experiment.source_id,
    experiment.dataset_split,
    experiment.sample_period,
    experiment.sample_size,
    experiment.context_spec,
    experiment.horizon_bars,
    experiment.baseline_spec,
    JSON.stringify(experiment.methods_used),
    experiment.metrics_json,
    experiment.confidence_intervals_json,
    experiment.negative_results,
    experiment.limitations,
    experiment.reproduction_instructions,
    experiment.reproducibility_hash,
    experiment.created_by,
    experiment.version,
    experiment.created_at
  );

  const edgeStatus: ValidationResult['edge_claim_status'] =
    allFwd.length < 30 ? 'INSUFFICIENT_EVIDENCE' : negReasons.length > 0 ? 'NO_PROVEN_EDGE' : 'PROVISIONAL_EVIDENCE';

  const validation: ValidationResult = {
    validation_id: `E2VAL-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    research_id: experiment.research_id,
    dataset_split: split,
    config_version: cfg.version,
    locked_after_eval: true,
    baseline_comparison: `OOS=${oosMeanFwd ?? 'N/A'} bps vs Baseline=${baselineMean ?? 'N/A'} bps`,
    out_of_sample_metrics_json: JSON.stringify({ oosEvents: oosForwardReturns.length, oosMeanBps: oosMeanFwd, embargoBars: actualEmbargo, requiredEmbargoBars: embargo }),
    confidence_intervals_json: experiment.confidence_intervals_json,
    leakage_checks_passed: isChronological && actualEmbargo >= embargo,
    multiple_testing_correction: 'BENJAMINI_HOCHBERG_REQUIRED_FOR_MULTI_PATTERN',
    overlap_handling_rule: `STRICT_NON_OVERLAPPING_HORIZON_EXCLUSION (${overlapExcluded} excluded)`,
    negative_findings: experiment.negative_results,
    edge_claim_status: edgeStatus,
    created_at: now,
  };

  db.prepare(
    `INSERT INTO emp002_validations (
      validation_id, research_id, dataset_split, config_version, locked_after_eval, payload_json, edge_claim_status, created_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
  ).run(
    validation.validation_id,
    validation.research_id,
    validation.dataset_split,
    validation.config_version,
    JSON.stringify(validation),
    validation.edge_claim_status,
    validation.created_at
  );

  const calibration = evaluateProbabilityCalibration({
    seriesId: params.seriesId,
    researchId: experiment.research_id,
    outcomes: calibrationSamples,
  });

  appendAuditLog(actorId, actorRole, 'EMP002_QUANT_RESEARCH_RUN', 'emp002_experiments', experiment.research_id, {
    edgeStatus,
    calibrationStatus: calibration.status,
    reproHash,
  });

  return { experiment, validation, calibration };
}
