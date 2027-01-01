import crypto from 'crypto';
import {
  ALLOWED_LEARNING_MINDS,
  computeEvidenceHash,
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  deduplicateAndFilterEvaluations,
  ensureMindLearningSqliteSchema,
  evaluateEvidenceGate,
  generateLearningRecordId,
  getActiveWeightVersion,
  getWeightVersionById,
  insertValidationRun,
  listRewardEvaluations,
  listShadowComparisons,
  listValidationRuns,
  updateWeightVersionStatus,
  type LearningMindId,
  type MindEvidenceProvenance,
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

/**
 * INTERNAL_MIND_LEARNING_ONLY: IID bootstrap helper strictly scoped to internal
 * mind shadow learning comparisons (EMP-005..EMP-010). Strategy certification
 * gates in MGR-002 MUST use canonical moving-block bootstrap from
 * `canonicalResearchContract.ts` (`runMovingBlockBootstrapCi`).
 */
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
  wPos: number;
  wNeg: number;
  pValue: number;
  nonZeroN: number;
  tieCorrection: number;
} {
  const nonZero = diffs.filter((d) => Number.isFinite(d) && Math.abs(d) > 1e-9);
  const n = nonZero.length;
  if (n === 0) {
    return { stat: 0, wPos: 0, wNeg: 0, pValue: 1.0, nonZeroN: 0, tieCorrection: 0 };
  }

  const ranked = nonZero
    .map((d) => ({ sign: d >= 0 ? 1 : -1, abs: Math.abs(d) }))
    .sort((a, b) => a.abs - b.abs);

  let wPos = 0;
  let wNeg = 0;
  let tieSumCubed = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(ranked[j + 1].abs - ranked[i].abs) < 1e-9) {
      j += 1;
    }
    const groupSize = j - i + 1;
    if (groupSize > 1) {
      tieSumCubed += groupSize ** 3 - groupSize;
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
  const tieCorrection = tieSumCubed / 48;
  const varW = (n * (n + 1) * (2 * n + 1)) / 24 - tieCorrection;
  if (varW <= 1e-9) {
    return {
      stat: Number(stat.toFixed(4)),
      wPos: Number(wPos.toFixed(4)),
      wNeg: Number(wNeg.toFixed(4)),
      pValue: 1.0,
      nonZeroN: n,
      tieCorrection: Number(tieCorrection.toFixed(6)),
    };
  }
  const sdW = Math.sqrt(varW);
  const diffFromMean = Math.abs(wPos - meanW);
  const z = Math.max(0, diffFromMean - 0.5) / sdW;
  const pTwoSided = Math.min(1, Math.max(0.0001, 2 * (1 - normalCdf(z))));
  return {
    stat: Number(stat.toFixed(4)),
    wPos: Number(wPos.toFixed(4)),
    wNeg: Number(wNeg.toFixed(4)),
    pValue: Number(pTwoSided.toFixed(6)),
    nonZeroN: n,
    tieCorrection: Number(tieCorrection.toFixed(6)),
  };
}

export function computeBenjaminiHochbergQValue(targetPValue: number, peerPValues: number[]): number {
  const safeTarget = Number.isFinite(targetPValue) ? Math.min(1, Math.max(0, targetPValue)) : 1;
  const all = [...peerPValues.filter((p) => Number.isFinite(p) && p >= 0 && p <= 1), safeTarget].sort(
    (a, b) => a - b
  );
  const m = Math.max(1, all.length);
  // Exact monotone step-up Benjamini-Hochberg: q_(k) = min(1, min_{j >= k} (m * p_(j) / j))
  const qValues = new Array<number>(m).fill(1);
  let runningMin = 1;
  for (let idx = m - 1; idx >= 0; idx--) {
    const rank = idx + 1;
    const rawQ = (all[idx] * m) / rank;
    runningMin = Math.min(runningMin, rawQ);
    qValues[idx] = Math.min(1, Math.max(0, runningMin));
  }
  // Conservative tie handling: use the LAST index matching targetPValue
  let targetIdx = -1;
  for (let idx = m - 1; idx >= 0; idx--) {
    if (Math.abs(all[idx] - safeTarget) < 1e-12) {
      targetIdx = idx;
      break;
    }
  }
  const q = targetIdx >= 0 ? qValues[targetIdx] : Math.min(1, safeTarget * m);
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

export type StatisticalComputationStatus =
  | 'VALID'
  | 'INSUFFICIENT_SAMPLE'
  | 'INSUFFICIENT_EVIDENCE'
  | 'PROVENANCE_REJECTED'
  | 'TIE_OR_ZERO_VARIANCE';

/**
 * INTERNAL_MIND_LEARNING_ONLY: Purged fold loss-proxy PBO & single-series DSR
 * strictly scoped to internal mind shadow learning (EMP-005..EMP-010).
 * Strategy certification gates in MGR-002 MUST use canonical Bailey (2014) DSR,
 * CSCV PBO, and BH-FDR from `canonicalResearchContract.ts`.
 */
export function computePurgedDsrAndPbo(
  returnsSeries: number[],
  numTrials = 6,
  crossTrialSrStd?: number
): {
  dsr: number | null;
  pbo: number | null;
  foldCount: number;
  sharpe: number;
  statisticalStatus: StatisticalComputationStatus;
  nonZeroCount: number;
  effectiveSampleSize: number;
  rho1: number;
  pboMethod: 'PURGED_EMBARGO_FOLD_LOSS_PROXY' | 'INSUFFICIENT_SAMPLE';
  dsrSrStdSource: 'OBSERVED_CROSS_TRIAL_STD' | 'HEURISTIC_SINGLE_SERIES_FALLBACK' | 'INSUFFICIENT_SAMPLE';
} {
  const nonZeroCount = returnsSeries.filter((v) => Number.isFinite(v) && Math.abs(v) > 1e-9).length;
  if (returnsSeries.length < 10) {
    return {
      dsr: null,
      pbo: null,
      foldCount: 0,
      sharpe: 0,
      statisticalStatus: 'INSUFFICIENT_SAMPLE',
      nonZeroCount,
      effectiveSampleSize: returnsSeries.length,
      rho1: 0,
      pboMethod: 'INSUFFICIENT_SAMPLE',
      dsrSrStdSource: 'INSUFFICIENT_SAMPLE',
    };
  }

  const n = returnsSeries.length;
  const mean = returnsSeries.reduce((a, b) => a + b, 0) / n;
  const variance = returnsSeries.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);

  // Zero-variance ties or near-all-zero (< 3 non-zero values) CANNOT claim statistical superiority
  if (nonZeroCount < 3 || (std <= 1e-9 && Math.abs(mean) <= 1e-9)) {
    return {
      dsr: null,
      pbo: null,
      foldCount: 0,
      sharpe: 0,
      statisticalStatus: 'TIE_OR_ZERO_VARIANCE',
      nonZeroCount,
      effectiveSampleSize: n,
      rho1: 0,
      pboMethod: 'INSUFFICIENT_SAMPLE',
      dsrSrStdSource: 'INSUFFICIENT_SAMPLE',
    };
  }

  const effectiveStd = std > 1e-9 ? std : Math.max(0.05, Math.abs(mean) * 0.25);

  // Lag-1 autocorrelation adjustment for effective independent sample size
  let cov1 = 0;
  for (let i = 1; i < n; i++) {
    cov1 += (returnsSeries[i] - mean) * (returnsSeries[i - 1] - mean);
  }
  cov1 /= Math.max(1, n - 1);
  const rho1 = std > 1e-9 ? Math.max(-0.5, Math.min(0.95, variance > 1e-12 ? cov1 / variance : 0)) : 0;
  const effectiveSampleSize =
    rho1 > 0.05 ? Math.max(2, Math.min(n, Math.round((n * (1 - rho1)) / (1 + rho1)))) : n;

  // Per-observation Sharpe ratio (NOT t-stat inflated by sqrt(n))
  const sr = mean / effectiveStd;

  // Sample skewness & kurtosis (excess + 3) for Bailey & López de Prado (2014) DSR SE
  let m3 = 0;
  let m4 = 3;
  if (std > 1e-9) {
    m4 = 0;
    for (const r of returnsSeries) {
      const z = (r - mean) / std;
      m3 += z ** 3;
      m4 += z ** 4;
    }
    m3 /= n;
    m4 /= n;
  }

  const EULER_GAMMA = 0.5772156649;
  const trials = Math.max(2, numTrials);
  const hasObservedCrossTrialStd =
    typeof crossTrialSrStd === 'number' && Number.isFinite(crossTrialSrStd) && crossTrialSrStd > 0;
  const srStdCross = hasObservedCrossTrialStd
    ? crossTrialSrStd!
    : Math.max(0.15, Math.abs(sr) * 0.35 + 0.25);
  const dsrSrStdSource: 'OBSERVED_CROSS_TRIAL_STD' | 'HEURISTIC_SINGLE_SERIES_FALLBACK' =
    hasObservedCrossTrialStd ? 'OBSERVED_CROSS_TRIAL_STD' : 'HEURISTIC_SINGLE_SERIES_FALLBACK';
  const z1 = Math.sqrt(Math.max(0, 2 * Math.log(trials)));
  const z2 = Math.sqrt(Math.max(0, 2 * Math.log(trials / Math.E)));
  const expectedMaxSr = srStdCross * ((1 - EULER_GAMMA) * z1 + EULER_GAMMA * z2) * 0.35;
  const varianceTerm = Math.max(1e-4, 1 - m3 * sr + ((m4 - 1) / 4) * sr * sr);
  const srStdErr = Math.sqrt(varianceTerm / Math.max(2, effectiveSampleSize - 1));
  const dsrZ = srStdErr > 1e-9 ? (sr - expectedMaxSr) / srStdErr : sr;
  // Bailey & López de Prado (2014) Deflated Sharpe Ratio probability on [0, 1]
  const dsr = Number(Math.max(0, Math.min(1, normalCdf(dsrZ))).toFixed(4));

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
    statisticalStatus: 'VALID',
    nonZeroCount,
    effectiveSampleSize,
    rho1: Number(rho1.toFixed(4)),
    pboMethod: 'PURGED_EMBARGO_FOLD_LOSS_PROXY',
    dsrSrStdSource,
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

  const rawCandidateSampleCount = countRewardEvaluationsForMind(mindId, candidateVersionId, 'SHADOW');
  const rawComparisonsCount = countShadowComparisonsForMind(mindId, candidateVersionId);

  const rawCandidateEvals = listRewardEvaluations(mindId, 300, 'SHADOW', candidateVersionId);
  const {
    unique: dedupedCandidateEvals,
    duplicatesRemovedCount,
    unresolvedExcludedCount,
  } = deduplicateAndFilterEvaluations(rawCandidateEvals, { excludeUnresolved: true, preferActive: false });

  // Strict evidence provenance gate — NEVER admit SYNTHETIC / UNKNOWN / INSUFFICIENT_EVIDENCE into validation
  let excludedSyntheticCount = 0;
  let excludedUnknownCount = 0;
  let excludedInsufficientCount = 0;
  const exclusionReasons = new Set<string>();
  const verifiedEvals = dedupedCandidateEvals.filter((ev) => {
    const decision = evaluateEvidenceGate({
      stage: 'STATISTICAL_VALIDATION',
      evidenceProvenance: ev.evidenceProvenance,
      datasetId: ev.datasetId,
      candleSource: ev.candleSource,
      evidenceHash: ev.evidenceHash,
    });
    if (!decision.allowed) {
      if (decision.status === 'EXCLUDED_SYNTHETIC') excludedSyntheticCount += 1;
      else if (decision.status === 'INSUFFICIENT_EVIDENCE') excludedInsufficientCount += 1;
      else excludedUnknownCount += 1;
      exclusionReasons.add(decision.status);
      return false;
    }
    return true;
  });
  const candidateEvals = verifiedEvals;
  const sampleSize = candidateEvals.length;

  const rawComparisons = listShadowComparisons(mindId, 300, candidateVersionId);
  const cmpByRef = new Map<string, (typeof rawComparisons)[number]>();
  for (const c of rawComparisons) {
    const prev = cmpByRef.get(c.cycleOrTradeId);
    if (!prev || c.createdAt >= prev.createdAt) {
      cmpByRef.set(c.cycleOrTradeId, c);
    }
  }
  const comparisons = Array.from(cmpByRef.values())
    .filter((c) => {
      const decision = evaluateEvidenceGate({
        stage: 'STATISTICAL_VALIDATION',
        evidenceProvenance: c.evidenceProvenance,
        datasetId: c.datasetId,
        candleSource: c.candleSource,
        evidenceHash: c.evidenceHash,
      });
      if (!decision.allowed) {
        if (decision.status === 'EXCLUDED_SYNTHETIC') excludedSyntheticCount += 1;
        else if (decision.status === 'INSUFFICIENT_EVIDENCE') excludedInsufficientCount += 1;
        else excludedUnknownCount += 1;
        exclusionReasons.add(decision.status);
        return false;
      }
      return true;
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const pairedComparisonsCount = comparisons.length;

  // Separate CLOSED_TRADE vs COUNTERFACTUAL_WAIT vs BACKTEST_CHECK cleanly for audit visibility
  const closedTradeCount = candidateEvals.filter((e) => e.sourceType === 'CLOSED_TRADE').length;
  const counterfactualWaitCount = candidateEvals.filter((e) => e.sourceType === 'COUNTERFACTUAL_WAIT').length;
  const backtestCheckCount = candidateEvals.filter((e) => e.sourceType === 'BACKTEST_CHECK').length;

  // Build paired advantage series STRICTLY from verified candidate-vs-baseline comparisons.
  // NEVER substitute raw candidate evalScores into pairedAdvantages when paired data are insufficient.
  const replayedDeltas = comparisons
    .map((c) => c.simulatedPnlDelta)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  const rawBaselineEvals =
    baseline && baseline.id !== candidate.id
      ? listRewardEvaluations(mindId, 300, 'ACTIVE', baseline.id)
      : [];
  const baselineUnique = deduplicateAndFilterEvaluations(rawBaselineEvals, {
    excludeUnresolved: true,
    preferActive: true,
  }).unique.filter(
    (b) =>
      evaluateEvidenceGate({
        stage: 'STATISTICAL_VALIDATION',
        evidenceProvenance: b.evidenceProvenance,
        datasetId: b.datasetId,
        candleSource: b.candleSource,
        evidenceHash: b.evidenceHash,
      }).allowed
  );
  const baselineByRef = new Map(baselineUnique.map((b) => [b.sourceRefId, b.netScore]));
  const matchedPairs: number[] = [];
  for (const ev of candidateEvals) {
    const baseVal = baselineByRef.get(ev.sourceRefId);
    if (typeof baseVal === 'number' && Number.isFinite(baseVal)) {
      matchedPairs.push(Number((ev.netScore - baseVal).toFixed(4)));
    }
  }

  let pairedAdvantages: number[] = [];
  let pairingSource = 'INSUFFICIENT_PAIRED_COMPARISONS';
  let pairingUnit = 'NOT_APPLICABLE';

  if (replayedDeltas.length >= minPaired) {
    pairedAdvantages = replayedDeltas.map((d) => Number((Math.tanh(d / 25) * 2.5).toFixed(4)));
    pairingSource = 'COUNTERFACTUAL_PNL_DELTA';
    pairingUnit = 'TANH_NORMALIZED_REWARD_EQUIVALENT';
  } else if (matchedPairs.length >= minPaired) {
    pairedAdvantages = matchedPairs;
    pairingSource = 'PAIRED_SOURCE_REF_ACTIVE_BASELINE';
    pairingUnit = 'REWARD_POINTS';
  } else if (
    comparisons.length >= minPaired &&
    candidateEvals.length >= minPaired &&
    baseline &&
    baseline.id !== candidate.id &&
    baselineUnique.length >= minPaired
  ) {
    const baselineMean =
      baselineUnique.reduce((s, r) => s + r.netScore, 0) / baselineUnique.length;
    pairedAdvantages = candidateEvals.map((e) => Number((e.netScore - baselineMean).toFixed(4)));
    pairingSource = 'BASELINE_MEAN_CONTRAST';
    pairingUnit = 'UNPAIRED_MEAN_CONTRAST_REWARD_POINTS';
  } else {
    // Only retain whatever genuine paired observations exist; NEVER substitute raw evalScores
    if (matchedPairs.length > 0) {
      pairedAdvantages = matchedPairs;
    } else if (replayedDeltas.length > 0) {
      pairedAdvantages = replayedDeltas.map((d) => Number((Math.tanh(d / 25) * 2.5).toFixed(4)));
    } else {
      pairedAdvantages = [];
    }
    pairingSource = 'INSUFFICIENT_PAIRED_COMPARISONS';
    pairingUnit = pairedAdvantages.length > 0 ? 'PARTIAL_PAIRED_ONLY' : 'NOT_APPLICABLE';
  }

  const effectivePairedCount = Math.max(pairedComparisonsCount, replayedDeltas.length, matchedPairs.length);
  const hasPairedInferenceSeries = pairedAdvantages.length >= 2;
  const rawBootstrap = computeBootstrapCI(pairedAdvantages, `${mindId}-${candidateVersionId}`);
  const rawWilcoxon = computeWilcoxonSignedRank(pairedAdvantages);

  // Gather peer p-values from latest validation run per peer mind for BH FDR correction
  const peerPValues: number[] = [];
  for (const m of ALLOWED_LEARNING_MINDS) {
    if (m === mindId) continue;
    const latestPeer = listValidationRuns(m, undefined, 10).find((r) => r.pValue !== null);
    if (latestPeer && latestPeer.pValue !== null) peerPValues.push(latestPeer.pValue);
  }
  const rawFdrQValue = computeBenjaminiHochbergQValue(rawWilcoxon.pValue, peerPValues);

  const exposedBootstrapMean: number | null = hasPairedInferenceSeries ? rawBootstrap.mean : null;
  const exposedCiLow: number | null = hasPairedInferenceSeries ? rawBootstrap.ciLow : null;
  const exposedCiHigh: number | null = hasPairedInferenceSeries ? rawBootstrap.ciHigh : null;
  const exposedPValue: number | null = hasPairedInferenceSeries ? rawWilcoxon.pValue : null;
  const exposedFdrQValue: number | null = hasPairedInferenceSeries ? rawFdrQValue : null;
  const exposedWilcoxonStat: number | null = hasPairedInferenceSeries ? rawWilcoxon.stat : null;

  const evalScores = candidateEvals.map((e) => e.netScore);
  // Strictly evaluate DSR & PBO on the genuine paired candidate-vs-baseline advantage series
  const {
    dsr,
    pbo,
    foldCount,
    sharpe,
    statisticalStatus,
    nonZeroCount,
    effectiveSampleSize,
    rho1,
    pboMethod,
    dsrSrStdSource,
  } = computePurgedDsrAndPbo(pairedAdvantages, ALLOWED_LEARNING_MINDS.length);

  // Calibration metrics (Brier & ECE): strictly directional CLOSED_TRADE calibration-eligible entries
  const calPairs: Array<{ prob: number; won: boolean }> = [];
  for (const ev of candidateEvals) {
    if (ev.sourceType !== 'CLOSED_TRADE') continue;
    if (ev.metrics?.calibrationEligible === false) continue;
    const conf = ev.metrics?.confidenceAtEntry;
    const won = ev.metrics?.won;
    if (typeof conf === 'number' && Number.isFinite(conf) && typeof won === 'boolean') {
      calPairs.push({ prob: conf / 100, won });
    }
  }
  const calibration = computeCalibrationBrierAndEce(calPairs);
  const isProbMind = mindId === 'CEO-001' || mindId === 'MGR-001' || mindId === 'EMP-006';
  const calibrationStatus: 'CALIBRATED' | 'INSUFFICIENT_CALIBRATION_PAIRS' | 'NOT_APPLICABLE' =
    !isProbMind
      ? 'NOT_APPLICABLE'
      : calibration.count >= 5
        ? 'CALIBRATED'
        : 'INSUFFICIENT_CALIBRATION_PAIRS';
  const exposedBrierScore = calibrationStatus === 'CALIBRATED' ? calibration.brierScore : null;
  const exposedEce = calibrationStatus === 'CALIBRATED' ? calibration.ece : null;
  const calibrationPassed =
    !isProbMind ||
    calibration.count < 5 ||
    ((exposedBrierScore ?? 1) <= 0.28 && (exposedEce ?? 1) <= 0.26);

  // Dimensionless cost stress resilience across 1x, 1.5x, 2x using relative spread-to-risk ratio
  const meanScore = evalScores.length > 0 ? evalScores.reduce((a, b) => a + b, 0) / evalScores.length : 0;
  const costRatioVals = candidateEvals
    .map((e) => {
      const cr = Number(e.metrics?.costRatio);
      if (Number.isFinite(cr) && cr >= 0) return Math.min(1.0, cr);
      const sp = Number(e.metrics?.spreadAtEntryUsd ?? e.metrics?.spreadAtDecisionUsd);
      const slDist = Number(e.metrics?.slDistanceUsd);
      if (Number.isFinite(sp) && Number.isFinite(slDist) && slDist > 0) {
        return Math.min(1.0, sp / slDist);
      }
      return null;
    })
    .filter((v): v is number => v !== null);
  const costRatioSource: 'OBSERVED_SPREAD_TO_RISK' | 'FALLBACK_DEFAULT_0_08' =
    costRatioVals.length > 0 ? 'OBSERVED_SPREAD_TO_RISK' : 'FALLBACK_DEFAULT_0_08';
  const avgCostRatio =
    costRatioVals.length > 0
      ? costRatioVals.reduce((a, b) => a + b, 0) / costRatioVals.length
      : 0.08;
  const unitCostStressPenalty = Math.max(0.05, avgCostRatio * 1.2);
  const score1_5x = meanScore - unitCostStressPenalty * 0.5;
  const score2x = meanScore - unitCostStressPenalty * 1.0;
  const costStressPassed = evalScores.length > 0 && meanScore > 0 && score1_5x > 0 && score2x > -0.15;
  const costStressStatus: 'PASS' | 'FAIL' | 'INSUFFICIENT_EVIDENCE' =
    evalScores.length < 3 ? 'INSUFFICIENT_EVIDENCE' : costStressPassed ? 'PASS' : 'FAIL';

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
  const hasProvenanceExclusion = excludedSyntheticCount > 0 || excludedUnknownCount > 0;
  if (excludedSyntheticCount > 0) {
    failureReasons.push(
      `PROVENANCE_EXCLUDED_SYNTHETIC: تم استبعاد ${excludedSyntheticCount} سجل/مقارنة اصطناعية من التحقق الإحصائي.`
    );
  }
  if (excludedUnknownCount > 0) {
    failureReasons.push(
      `PROVENANCE_EXCLUDED_UNKNOWN: تم استبعاد ${excludedUnknownCount} سجل/مقارنة غير موثقة المصدر من التحقق الإحصائي.`
    );
  }
  if (sampleSize < minSample) {
    failureReasons.push(`SAMPLE_INSUFFICIENT: ${sampleSize}/${minSample} تقييم SHADOW حقيقي موثق للمرشح ${candidateVersionId}.`);
  }
  if (effectivePairedCount < minPaired) {
    failureReasons.push(`PAIRED_COMPARISONS_INSUFFICIENT: ${effectivePairedCount}/${minPaired} مقارنة مقترنة حقيقية موثقة للمرشح.`);
  }
  if (pairingSource === 'INSUFFICIENT_PAIRED_COMPARISONS' || !hasPairedInferenceSeries) {
    failureReasons.push(
      `PAIRED_ADVANTAGES_UNAVAILABLE: لا توجد سلسلة تفوق مقترنة موثقة كافية (${pairedAdvantages.length}/${minPaired})؛ تم منع تعويضها بـ evalScores.`
    );
  }
  if (statisticalStatus !== 'VALID') {
    failureReasons.push(
      `STATISTICAL_VALIDATION_NOT_APPLICABLE: حالة السلسلة (${statisticalStatus}) غير كافية أو متعادلة (nonZero=${nonZeroCount}).`
    );
  }
  if (exposedBootstrapMean !== null && exposedBootstrapMean <= 0) {
    failureReasons.push(`NEGATIVE_OR_ZERO_ADVANTAGE: متوسط التفوق (${exposedBootstrapMean}) غير موجب.`);
  }
  if (exposedPValue === null || exposedPValue > 0.1) {
    failureReasons.push(`STATISTICAL_SIGNIFICANCE_FAILED: p-value=${exposedPValue ?? 'NOT_APPLICABLE'} (> 0.10 أو غير متاح).`);
  }
  if (exposedFdrQValue === null || exposedFdrQValue > 0.15) {
    failureReasons.push(`FDR_FAILED: Benjamini-Hochberg q=${exposedFdrQValue ?? 'NOT_APPLICABLE'} (> 0.15 أو غير متاح).`);
  }
  if (exposedCiLow === null || exposedCiLow < -0.25) {
    failureReasons.push(`BOOTSTRAP_CI_UNSTABLE: الحد الأدنى لثقة 95% (${exposedCiLow ?? 'NOT_APPLICABLE'}) دون -0.25 أو غير متاح.`);
  }
  if (pbo === null || pbo > 0.5) {
    failureReasons.push(`PBO_TOO_HIGH: احتمالية الإفراط في الملاءمة PBO=${pbo ?? 'N/A'} > 0.50.`);
  }
  if (dsr === null || dsr < 0.375) {
    failureReasons.push(`DSR_LOW: احتمالية شارب المنقحة DSR=${dsr ?? 'N/A'} (< 0.375 أو غير متاحة).`);
  }
  if (!costStressPassed) {
    failureReasons.push(`COST_STRESS_FAILED: انهار الأداء تحت ضغط التكلفة 1.5x/2x (mean=${round2(meanScore)}, 2x=${round2(score2x)}).`);
  }
  if (!calibrationPassed) {
    failureReasons.push(`CALIBRATION_FAILED: Brier=${exposedBrierScore}, ECE=${exposedEce}.`);
  }
  if (regimeCollapseDetected) {
    failureReasons.push('REGIME_STRATIFICATION_COLLAPSE: تدهور حاد في أحد أنظمة السوق.');
  }

  const passed = failureReasons.length === 0;
  const createdAt = new Date().toISOString();

  // Derive honest run-level evidenceProvenance (never upgrade synthetic/unknown/incomplete)
  const verifiedProvSet = new Set<MindEvidenceProvenance>();
  for (const ev of candidateEvals) {
    if (ev.evidenceProvenance) verifiedProvSet.add(ev.evidenceProvenance);
  }
  for (const c of comparisons) {
    if (c.evidenceProvenance) verifiedProvSet.add(c.evidenceProvenance);
  }
  const runEvidenceProvenance: MindEvidenceProvenance =
    sampleSize === 0
      ? excludedSyntheticCount > 0
        ? 'SYNTHETIC'
        : excludedUnknownCount > 0
          ? 'UNKNOWN'
          : 'INSUFFICIENT_EVIDENCE'
      : sampleSize < minSample || effectivePairedCount < minPaired
        ? 'INSUFFICIENT_EVIDENCE'
        : verifiedProvSet.has('REAL_HISTORICAL_VERIFIED')
          ? 'REAL_HISTORICAL_VERIFIED'
          : verifiedProvSet.has('LIVE_MARKET_VERIFIED')
            ? 'LIVE_MARKET_VERIFIED'
            : 'UNKNOWN';

  const runDatasetIds = Array.from(
    new Set(
      [...candidateEvals.map((e) => e.datasetId), ...comparisons.map((c) => c.datasetId)].filter(
        (v): v is string => Boolean(v && v.trim())
      )
    )
  );
  const runCandleSources = Array.from(
    new Set(
      [...candidateEvals.map((e) => e.candleSource), ...comparisons.map((c) => c.candleSource)].filter(
        (v): v is string => Boolean(v && v.trim())
      )
    )
  );
  const runDatasetId = runDatasetIds.length > 0 ? runDatasetIds.slice(0, 3).join('|') : null;
  const runCandleSource = runCandleSources.length === 1 ? runCandleSources[0] : runCandleSources.length > 0 ? runCandleSources[0] : null;
  const effectiveStatisticalStatus: StatisticalComputationStatus =
    runEvidenceProvenance === 'SYNTHETIC' || runEvidenceProvenance === 'UNKNOWN'
      ? 'PROVENANCE_REJECTED'
      : runEvidenceProvenance === 'INSUFFICIENT_EVIDENCE' && sampleSize < minSample
        ? 'INSUFFICIENT_EVIDENCE'
        : statisticalStatus;

  const reproPayload = {
    mindId,
    candidateVersionId,
    candidateHash: candidate.sha256Hash,
    sampleSize,
    pairedCount: effectivePairedCount,
    pairingSource,
    pValue: exposedPValue,
    fdrQValue: exposedFdrQValue,
    ciLow: exposedCiLow,
    ciHigh: exposedCiHigh,
    dsr,
    pbo,
    statisticalStatus: effectiveStatisticalStatus,
    evidenceProvenance: runEvidenceProvenance,
    datasetId: runDatasetId,
    candleSource: runCandleSource,
    effectiveSampleSize,
    rho1,
    brierScore: exposedBrierScore,
    ece: exposedEce,
    costStressPassed,
    passed,
  };
  const reproducibilityHash = crypto.createHash('sha256').update(JSON.stringify(reproPayload)).digest('hex');
  const evidenceHash = computeEvidenceHash(reproPayload);

  const record: MindValidationRunRecord = {
    id: generateLearningRecordId(`MVR-${mindId}`),
    mindId,
    candidateVersionId,
    baselineVersionId: baseline?.id ?? null,
    passed,
    sampleSize,
    pairedCount: effectivePairedCount,
    pValue: exposedPValue,
    fdrQValue: exposedFdrQValue,
    ciLow: exposedCiLow,
    ciHigh: exposedCiHigh,
    wilcoxonStat: exposedWilcoxonStat,
    dsr,
    pbo,
    brierScore: exposedBrierScore,
    ece: exposedEce,
    costStressPassed,
    reproducibilityHash,
    evidenceProvenance: runEvidenceProvenance,
    datasetId: runDatasetId,
    candleSource: runCandleSource,
    evaluatedAt: createdAt,
    evidenceHash,
    details: {
      pairingSource,
      pairingUnit,
      pairedAdvantageCount: pairedAdvantages.length,
      isTrulyPaired: pairingSource === 'COUNTERFACTUAL_PNL_DELTA' || pairingSource === 'PAIRED_SOURCE_REF_ACTIVE_BASELINE',
      resolvedPairedCount: Math.max(replayedDeltas.length, matchedPairs.length),
      rawCandidateSampleCount,
      rawComparisonsCount,
      rawShadowComparisonsCount: pairedComparisonsCount,
      unresolvedShadowComparisonsCount: Math.max(0, rawComparisonsCount - replayedDeltas.length),
      rawEvalCount: candidateEvals.length,
      closedTradeCount,
      counterfactualWaitCount,
      backtestCheckCount,
      duplicatesRemovedCount,
      unresolvedExcludedCount,
      excludedSyntheticCount,
      excludedUnknownCount,
      excludedInsufficientCount,
      hasProvenanceExclusion,
      exclusionReasons: Array.from(exclusionReasons),
      evidenceProvenance: runEvidenceProvenance,
      datasetId: runDatasetId,
      candleSource: runCandleSource,
      evidenceHash,
      statisticalStatus: effectiveStatisticalStatus,
      nonZeroCount,
      effectiveSampleSize,
      rho1,
      bootstrapMean: exposedBootstrapMean,
      sharpe,
      dsrScale: 'PROBABILITY_0_TO_1',
      dsrSrStdSource,
      pboMethod,
      pboNote:
        pboMethod === 'PURGED_EMBARGO_FOLD_LOSS_PROXY'
          ? 'Purged/embargoed OOS fold-loss fraction proxy; full CSCV requires a multi-trial strategy returns matrix.'
          : 'Insufficient sample size for PBO estimation.',
      purgedFoldsCount: foldCount,
      calibrationCount: calibration.count,
      calibrationStatus,
      costRatioSource,
      costStressStatus,
      validatorScore2xFloor: -0.15,
      avgCostRatio: Number(avgCostRatio.toFixed(4)),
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
        ? `${candidate.changeReason} | اجتاز التحقق الإحصائي (p=${exposedPValue}, q=${exposedFdrQValue}, PBO=${pbo})`
        : `${candidate.changeReason} | فشل التحقق الإحصائي: ${failureReasons[0] ?? 'VALIDATION_FAILED'}`,
    });
  }

  return record;
}

export function recomputeCandidateValidationMetrics(
  mindId: LearningMindId,
  candidateVersionId: string
): MindValidationRunRecord {
  return runCandidateStatisticalValidation(mindId, candidateVersionId, {
    persistStatusTransition: false,
  });
}
