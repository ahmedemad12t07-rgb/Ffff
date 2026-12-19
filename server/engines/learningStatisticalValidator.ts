import crypto from 'crypto';
import {
  ALLOWED_LEARNING_MINDS,
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  generateLearningRecordId,
  getActiveWeightVersion,
  getWeightVersionById,
  insertValidationRun,
  listRewardEvaluations,
  listShadowComparisons,
  listValidationRuns,
  updateWeightVersionStatus,
  type LearningMindId,
  type MindValidationRunRecord,
} from '../persistence/mindLearningPostgres.ts';
import { buildPurgedEmbargoFolds } from '../../EMP_005_QUANT/backend/validation/statisticalAndValidationEngine.ts';
import { round2 } from './mindWeightSpecs.ts';

function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

function deterministicSeedFromString(input: string): number {
  const hex = crypto.createHash('sha256').update(input).digest('hex').slice(0, 8);
  return (parseInt(hex, 16) >>> 0) || 42197;
}

export function computeBootstrapCI(
  values: number[],
  seedStr: string,
  resamples = 800
): { mean: number; ciLow: number; ciHigh: number } {
  if (values.length === 0) return { mean: 0, ciLow: 0, ciHigh: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (values.length === 1) {
    return { mean: round2(mean), ciLow: round2(mean), ciHigh: round2(mean) };
  }

  let seed = deterministicSeedFromString(seedStr);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const sampleMeans: number[] = [];
  for (let i = 0; i < resamples; i++) {
    let sum = 0;
    for (let j = 0; j < values.length; j++) {
      const idx = Math.floor(nextRand() * values.length);
      sum += values[idx];
    }
    sampleMeans.push(sum / values.length);
  }
  sampleMeans.sort((a, b) => a - b);
  return {
    mean: Number(mean.toFixed(4)),
    ciLow: Number(sampleMeans[Math.floor(resamples * 0.025)].toFixed(4)),
    ciHigh: Number(sampleMeans[Math.floor(resamples * 0.975)].toFixed(4)),
  };
}

export function computeWilcoxonSignedRank(diffs: number[]): {
  stat: number;
  pValue: number;
  nonZeroN: number;
} {
  const nonZero = diffs.filter((d) => Math.abs(d) > 1e-9);
  const n = nonZero.length;
  if (n === 0) {
    return { stat: 0, pValue: 1.0, nonZeroN: 0 };
  }

  const ranked = nonZero
    .map((d) => ({ sign: d >= 0 ? 1 : -1, abs: Math.abs(d) }))
    .sort((a, b) => a.abs - b.abs);

  let wPos = 0;
  let wNeg = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(ranked[j + 1].abs - ranked[i].abs) < 1e-9) {
      j += 1;
    }
    const avgRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k++) {
      if (ranked[k].sign > 0) wPos += avgRank;
      else wNeg += avgRank;
    }
    i = j + 1;
  }

  const stat = Math.min(wPos, wNeg);
  const meanW = (n * (n + 1)) / 4;
  const sdW = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24);
  if (sdW <= 1e-9) {
    return { stat: Number(stat.toFixed(4)), pValue: 1.0, nonZeroN: n };
  }
  const z = (Math.max(wPos, wNeg) - meanW - 0.5) / sdW;
  const pTwoSided = Math.min(1, Math.max(0.0001, 2 * (1 - normalCdf(Math.abs(z)))));
  return {
    stat: Number(wPos.toFixed(4)),
    pValue: Number(pTwoSided.toFixed(6)),
    nonZeroN: n,
  };
}

export function computeBenjaminiHochbergQValue(targetPValue: number, peerPValues: number[]): number {
  const all = [...peerPValues.filter((p) => Number.isFinite(p) && p >= 0 && p <= 1), targetPValue].sort(
    (a, b) => a - b
  );
  const m = Math.max(1, all.length);
  const rank = all.findIndex((p) => Math.abs(p - targetPValue) < 1e-9) + 1;
  const q = Math.min(1, (targetPValue * m) / Math.max(1, rank));
  return Number(q.toFixed(6));
}

export function computeCalibrationBrierAndEce(
  pairs: Array<{ prob: number; won: boolean }>
): { brierScore: number | null; ece: number | null; count: number } {
  if (pairs.length === 0) return { brierScore: null, ece: null, count: 0 };
  let brierSum = 0;
  const bins = Array.from({ length: 5 }, () => ({ count: 0, confSum: 0, accSum: 0 }));

  for (const item of pairs) {
    const p = Math.min(0.99, Math.max(0.01, item.prob));
    const y = item.won ? 1 : 0;
    brierSum += (p - y) ** 2;
    const binIdx = Math.min(4, Math.floor(p * 5));
    bins[binIdx].count += 1;
    bins[binIdx].confSum += p;
    bins[binIdx].accSum += y;
  }

  let ece = 0;
  for (const b of bins) {
    if (b.count === 0) continue;
    const avgConf = b.confSum / b.count;
    const avgAcc = b.accSum / b.count;
    ece += (b.count / pairs.length) * Math.abs(avgConf - avgAcc);
  }

  return {
    brierScore: Number((brierSum / pairs.length).toFixed(4)),
    ece: Number(ece.toFixed(4)),
    count: pairs.length,
  };
}

export function computePurgedDsrAndPbo(
  returnsSeries: number[],
  numTrials = 6
): { dsr: number; pbo: number; foldCount: number; sharpe: number } {
  if (returnsSeries.length < 10) {
    return { dsr: 0, pbo: 1, foldCount: 0, sharpe: 0 };
  }
  const n = returnsSeries.length;
  const mean = returnsSeries.reduce((a, b) => a + b, 0) / n;
  const variance = returnsSeries.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);
  const sr = std > 1e-9 ? (mean / std) * Math.sqrt(n) : mean > 0 ? 2.5 : -2.5;

  // Deflated Sharpe penalty for multiple candidate testing (Bailey & Lopez de Prado style)
  const expectedMaxSr = Math.sqrt(2 * Math.log(Math.max(2, numTrials)));
  const srStdErr = Math.sqrt((1 + 0.5 * sr * sr) / Math.max(2, n - 1));
  const dsrZ = srStdErr > 1e-9 ? (sr - expectedMaxSr * 0.25) / srStdErr : sr;
  const dsr = Number(Math.max(-1, Math.min(1, normalCdf(dsrZ) * 2 - 1)).toFixed(4));

  let foldCount = 0;
  let underperformingOosFolds = 0;

  if (n >= 50) {
    const folds = buildPurgedEmbargoFolds(n, 5, 2, 1);
    foldCount = folds.length;
    for (const f of folds) {
      const oosMean =
        f.testIndices.reduce((s, idx) => s + (returnsSeries[idx] ?? 0), 0) /
        Math.max(1, f.testIndices.length);
      if (oosMean <= 0) underperformingOosFolds += 1;
    }
  } else {
    // Use 3 sequential purged chunks with 1-observation embargo for smaller evaluation sets (15..49)
    const k = 3;
    const step = Math.floor(n / k);
    foldCount = k;
    for (let f = 0; f < k; f++) {
      const start = f * step + (f > 0 ? 1 : 0);
      const end = f === k - 1 ? n : (f + 1) * step;
      const slice = returnsSeries.slice(start, end);
      const oosMean = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
      if (oosMean <= 0) underperformingOosFolds += 1;
    }
  }

  const pbo = Number((underperformingOosFolds / Math.max(1, foldCount)).toFixed(4));
  return {
    dsr,
    pbo,
    foldCount,
    sharpe: Number(sr.toFixed(4)),
  };
}

export function runCandidateStatisticalValidation(
  mindId: LearningMindId,
  candidateVersionId: string,
  options?: {
    minSample?: number;
    minPaired?: number;
    persistStatusTransition?: boolean;
  }
): MindValidationRunRecord {
  ensureMindLearningSqliteSchema();
  const candidate = getWeightVersionById(candidateVersionId);
  if (!candidate || candidate.mindId !== mindId) {
    throw new Error(`VALIDATION_CANDIDATE_NOT_FOUND: (${mindId} / ${candidateVersionId}).`);
  }

  const baseline = candidate.parentVersionId
    ? getWeightVersionById(candidate.parentVersionId)
    : getActiveWeightVersion(mindId);

  const minSample = options?.minSample ?? 15;
  const minPaired = options?.minPaired ?? 10;

  const sampleSize = countRewardEvaluationsForMind(mindId, candidateVersionId, 'SHADOW');
  const pairedComparisonsCount = countShadowComparisonsForMind(mindId, candidateVersionId);

  const candidateEvals = listRewardEvaluations(mindId, 300, 'SHADOW', candidateVersionId).reverse();
  const comparisons = listShadowComparisons(mindId, 300, candidateVersionId).reverse();

  // Build paired advantage series:
  // 1) Prefer shadow comparisons with finite simulatedPnlDelta when sufficient
  const replayedDeltas = comparisons
    .map((c) => c.simulatedPnlDelta)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  let pairedAdvantages: number[] = [];
  let pairingSource = 'SHADOW_EVAL_VS_BASELINE';

  if (replayedDeltas.length >= minPaired) {
    pairedAdvantages = replayedDeltas.map((d) => Number((d / 10).toFixed(4)));
    pairingSource = 'COUNTERFACTUAL_PNL_DELTA';
  } else if (comparisons.length >= minPaired && candidateEvals.length >= minPaired) {
    // Pair candidate shadow evaluation netScores against active/baseline netScores
    const baselineEvals = baseline
      ? listRewardEvaluations(mindId, 300, 'ACTIVE', baseline.id).reverse()
      : [];
    const baselineMean =
      baselineEvals.length > 0
        ? baselineEvals.reduce((s, r) => s + r.netScore, 0) / baselineEvals.length
        : 0;
    pairedAdvantages = candidateEvals.map((e, idx) => {
      const baseVal = baselineEvals[idx]?.netScore ?? baselineMean;
      return Number((e.netScore - baseVal).toFixed(4));
    });
    pairingSource = baselineEvals.length >= minPaired ? 'PAIRED_ACTIVE_BASELINE' : 'CANDIDATE_SHADOW_SERIES';
  } else if (candidateEvals.length > 0) {
    pairedAdvantages = candidateEvals.map((e) => e.netScore);
    pairingSource = 'INSUFFICIENT_PAIRED_COMPARISONS';
  }

  const effectivePairedCount = Math.max(pairedComparisonsCount, replayedDeltas.length);
  const bootstrap = computeBootstrapCI(pairedAdvantages, `${mindId}-${candidateVersionId}`);
  const wilcoxon = computeWilcoxonSignedRank(pairedAdvantages);

  // Gather peer p-values from recent validation runs of other minds for BH FDR correction
  const peerRuns = listValidationRuns(undefined, undefined, 24);
  const peerPValues: number[] = [];
  for (const m of ALLOWED_LEARNING_MINDS) {
    if (m === mindId) continue;
    const latestPeer = peerRuns.find((r) => r.mindId === m && r.pValue !== null);
    if (latestPeer && latestPeer.pValue !== null) peerPValues.push(latestPeer.pValue);
  }
  const fdrQValue = computeBenjaminiHochbergQValue(wilcoxon.pValue, peerPValues);

  const evalScores = candidateEvals.map((e) => e.netScore);
  const { dsr, pbo, foldCount, sharpe } = computePurgedDsrAndPbo(
    evalScores.length >= 10 ? evalScores : pairedAdvantages,
    ALLOWED_LEARNING_MINDS.length
  );

  // Calibration metrics (Brier & ECE)
  const calPairs: Array<{ prob: number; won: boolean }> = [];
  for (const ev of candidateEvals) {
    const conf = ev.metrics?.confidenceAtEntry;
    const won = ev.metrics?.won;
    if (typeof conf === 'number' && Number.isFinite(conf) && typeof won === 'boolean') {
      calPairs.push({ prob: conf / 100, won });
    }
  }
  const calibration = computeCalibrationBrierAndEce(calPairs);
  const isProbMind = mindId === 'CEO-001' || mindId === 'MGR-001' || mindId === 'EMP-006';
  const calibrationPassed =
    !isProbMind ||
    calibration.count < 5 ||
    ((calibration.brierScore ?? 1) <= 0.28 && (calibration.ece ?? 1) <= 0.26);

  // Cost stress resilience across 1x, 1.5x, 2x spread penalty
  const meanScore = evalScores.length > 0 ? evalScores.reduce((a, b) => a + b, 0) / evalScores.length : 0;
  const avgSpreadImpact =
    candidateEvals.length > 0
      ? candidateEvals.reduce((s, e) => s + Number(e.metrics?.spreadAtEntryUsd ?? 0.35), 0) /
        candidateEvals.length
      : 0.35;
  const score1_5x = meanScore - avgSpreadImpact * 0.5;
  const score2x = meanScore - avgSpreadImpact * 1.0;
  const costStressPassed = meanScore > 0 && score1_5x > 0 && score2x > -0.15;

  // Regime stratification check (if multiple regimes present, ensure no catastrophic regime collapse)
  const regimeMap = new Map<string, number[]>();
  for (const ev of candidateEvals) {
    const reg = ev.regimeLabel || 'UNSPECIFIED';
    const arr = regimeMap.get(reg) ?? [];
    arr.push(ev.netScore);
    regimeMap.set(reg, arr);
  }
  const regimeSummaries = Array.from(regimeMap.entries()).map(([regime, scores]) => ({
    regime,
    count: scores.length,
    meanNetScore: Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(3)),
  }));
  const regimeCollapseDetected =
    regimeSummaries.length >= 2 &&
    regimeSummaries.some((r) => r.count >= 4 && r.meanNetScore < -1.0);

  const failureReasons: string[] = [];
  if (sampleSize < minSample) {
    failureReasons.push(`SAMPLE_INSUFFICIENT: ${sampleSize}/${minSample} تقييم SHADOW للمرشح ${candidateVersionId}.`);
  }
  if (effectivePairedCount < minPaired) {
    failureReasons.push(`PAIRED_COMPARISONS_INSUFFICIENT: ${effectivePairedCount}/${minPaired} مقارنة مقترنة للمرشح.`);
  }
  if (bootstrap.mean <= 0) {
    failureReasons.push(`NEGATIVE_OR_ZERO_ADVANTAGE: متوسط التفوق (${bootstrap.mean}) غير موجب.`);
  }
  if (wilcoxon.pValue > 0.1) {
    failureReasons.push(`STATISTICAL_SIGNIFICANCE_FAILED: p-value=${wilcoxon.pValue} > 0.10.`);
  }
  if (fdrQValue > 0.15) {
    failureReasons.push(`FDR_FAILED: Benjamini-Hochberg q=${fdrQValue} > 0.15.`);
  }
  if (bootstrap.ciLow < -0.25) {
    failureReasons.push(`BOOTSTRAP_CI_UNSTABLE: الحد الأدنى لثقة 95% (${bootstrap.ciLow}) دون -0.25.`);
  }
  if (pbo > 0.5) {
    failureReasons.push(`PBO_TOO_HIGH: احتمالية الإفراط في الملاءمة PBO=${pbo} > 0.50.`);
  }
  if (dsr < -0.25) {
    failureReasons.push(`DSR_LOW: نسبة شارب المنقحة DSR=${dsr} ضعيفة.`);
  }
  if (!costStressPassed) {
    failureReasons.push(`COST_STRESS_FAILED: انهار الأداء تحت ضغط التكلفة 1.5x/2x (mean=${round2(meanScore)}, 2x=${round2(score2x)}).`);
  }
  if (!calibrationPassed) {
    failureReasons.push(`CALIBRATION_FAILED: Brier=${calibration.brierScore}, ECE=${calibration.ece}.`);
  }
  if (regimeCollapseDetected) {
    failureReasons.push('REGIME_STRATIFICATION_COLLAPSE: تدهور حاد في أحد أنظمة السوق.');
  }

  const passed = failureReasons.length === 0;
  const createdAt = new Date().toISOString();

  const reproPayload = {
    mindId,
    candidateVersionId,
    candidateHash: candidate.sha256Hash,
    sampleSize,
    pairedCount: effectivePairedCount,
    pValue: wilcoxon.pValue,
    fdrQValue,
    ciLow: bootstrap.ciLow,
    ciHigh: bootstrap.ciHigh,
    dsr,
    pbo,
    brierScore: calibration.brierScore,
    ece: calibration.ece,
    costStressPassed,
    passed,
  };
  const reproducibilityHash = crypto.createHash('sha256').update(JSON.stringify(reproPayload)).digest('hex');

  const record: MindValidationRunRecord = {
    id: generateLearningRecordId(`MVR-${mindId}`),
    mindId,
    candidateVersionId,
    baselineVersionId: baseline?.id ?? null,
    passed,
    sampleSize,
    pairedCount: effectivePairedCount,
    pValue: wilcoxon.pValue,
    fdrQValue,
    ciLow: bootstrap.ciLow,
    ciHigh: bootstrap.ciHigh,
    wilcoxonStat: wilcoxon.stat,
    dsr,
    pbo,
    brierScore: calibration.brierScore,
    ece: calibration.ece,
    costStressPassed,
    reproducibilityHash,
    details: {
      pairingSource,
      bootstrapMean: bootstrap.mean,
      sharpe,
      purgedFoldsCount: foldCount,
      calibrationCount: calibration.count,
      scoreAt1x: round2(meanScore),
      scoreAt1_5x: round2(score1_5x),
      scoreAt2x: round2(score2x),
      regimeSummaries,
      failureReasons,
    },
    createdAt,
  };

  insertValidationRun(record);

  if (options?.persistStatusTransition !== false && candidate.status !== 'ACTIVE' && candidate.status !== 'ARCHIVED') {
    updateWeightVersionStatus({
      id: candidate.id,
      status: passed ? candidate.status : 'REJECTED',
      lifecycleState: passed ? 'PENDING_CHALLENGER_REVIEW' : 'REJECTED',
      validationRunId: record.id,
      changeReason: passed
        ? `${candidate.changeReason} | اجتاز التحقق الإحصائي (p=${wilcoxon.pValue}, q=${fdrQValue}, PBO=${pbo})`
        : `${candidate.changeReason} | فشل التحقق الإحصائي: ${failureReasons[0] ?? 'VALIDATION_FAILED'}`,
    });
  }

  return record;
}
