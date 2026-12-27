import {
  ALLOWED_LEARNING_MINDS,
  assertLearningMindId,
  deduplicateAndFilterEvaluations,
  ensureMindLearningSqliteSchema,
  generateLearningRecordId,
  getActiveWeightVersion,
  getLatestShadowWeightVersion,
  getWeightVersionById,
  insertChallengerReview,
  insertDriftEvent,
  listChallengerReviews,
  listDriftEvents,
  listRewardEvaluations,
  listShadowComparisons,
  listValidationRuns,
  listWeightVersions,
  updateWeightVersionStatus,
  type LearningMindId,
  type MindChallengerReviewRecord,
  type MindDriftEventRecord,
  type MindDriftState,
} from '../persistence/mindLearningPostgres.ts';
import { MIND_WEIGHT_SPECS, round2 } from './mindWeightSpecs.ts';

export function runIndependentChallengerReview(
  mindId: LearningMindId,
  candidateVersionId: string,
  options?: { persistStatusTransition?: boolean }
): MindChallengerReviewRecord {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const candidate = getWeightVersionById(candidateVersionId);
  if (!candidate || candidate.mindId !== safeMind) {
    throw new Error(`CHALLENGER_CANDIDATE_NOT_FOUND: (${safeMind} / ${candidateVersionId}).`);
  }

  const rawEvals = listRewardEvaluations(safeMind, 300, 'SHADOW', candidateVersionId);
  const {
    unique: evals,
    duplicatesRemovedCount,
    unresolvedExcludedCount,
  } = deduplicateAndFilterEvaluations(rawEvals, { excludeUnresolved: true, preferActive: false });
  const rawComparisons = listShadowComparisons(safeMind, 300, candidateVersionId);
  const cmpByRef = new Map<string, (typeof rawComparisons)[number]>();
  for (const c of rawComparisons) {
    const prev = cmpByRef.get(c.cycleOrTradeId);
    if (!prev || c.createdAt >= prev.createdAt) {
      cmpByRef.set(c.cycleOrTradeId, c);
    }
  }
  const comparisons = Array.from(cmpByRef.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const parent = candidate.parentVersionId ? getWeightVersionById(candidate.parentVersionId) : getActiveWeightVersion(safeMind);
  const spec = MIND_WEIGHT_SPECS[safeMind];

  const riskFlags: string[] = [];
  const leakageFlags: string[] = [];

  if (evals.length < 15) {
    const rec: MindChallengerReviewRecord = {
      id: generateLearningRecordId(`MCR-${safeMind}`),
      mindId: safeMind,
      candidateVersionId,
      verdict: 'NEEDS_EVIDENCE',
      riskFlags: [`INSUFFICIENT_CANDIDATE_EVALUATIONS (${evals.length}/15)`],
      concentrationScore: 0,
      singleWeightSensitivity: 0,
      costCollapseFlag: false,
      temporalInstabilityScore: 0,
      leakageFlags: [],
      details: {
        evalsCount: evals.length,
        rawEvalsCount: rawEvals.length,
        duplicatesRemovedCount,
        unresolvedExcludedCount,
        comparisonsCount: comparisons.length,
      },
      createdAt: new Date().toISOString(),
    };
    insertChallengerReview(rec);
    return rec;
  }

  // 1. Check for leakage or look-ahead violations inside metrics / comparisons
  for (const ev of evals) {
    if (ev.metrics?.futureLeakage === true || ev.metrics?.lookAheadViolation === true) {
      leakageFlags.push(`EVAL_LEAKAGE:${ev.id}`);
    }
    if (ev.metrics?.unpurgedOverlap === true) {
      leakageFlags.push(`UNPURGED_OVERLAP:${ev.id}`);
    }
  }
  for (const cmp of comparisons) {
    if (cmp.details?.futureLeakage === true || cmp.details?.lookAheadViolation === true) {
      leakageFlags.push(`CMP_LEAKAGE:${cmp.id}`);
    }
  }
  if (leakageFlags.length > 0) {
    riskFlags.push('FUTURE_LEAKAGE_DETECTED');
  }

  // 2. Single-trade gain concentration check
  const positives = evals.map((e) => Math.max(0, e.netScore));
  const totalPos = positives.reduce((a, b) => a + b, 0);
  const maxSinglePos = positives.length > 0 ? Math.max(...positives) : 0;
  const singleTradeConc = totalPos > 0 ? maxSinglePos / totalPos : 0;
  if (singleTradeConc > 0.45) {
    riskFlags.push(`SINGLE_TRADE_CONCENTRATION:${round2(singleTradeConc * 100)}%`);
  }

  // 3. Single-regime concentration check
  const regimePos = new Map<string, number>();
  for (const ev of evals) {
    if (ev.netScore <= 0) continue;
    const reg = ev.regimeLabel || 'UNSPECIFIED';
    regimePos.set(reg, (regimePos.get(reg) ?? 0) + ev.netScore);
  }
  let maxRegimeConc = 0;
  if (regimePos.size >= 2 && totalPos > 0) {
    maxRegimeConc = Math.max(...Array.from(regimePos.values())) / totalPos;
    if (maxRegimeConc > 0.85) {
      riskFlags.push(`SINGLE_REGIME_CONCENTRATION:${round2(maxRegimeConc * 100)}%`);
    }
  }
  const concentrationScore = Number(Math.max(singleTradeConc, maxRegimeConc).toFixed(4));

  // 4. Single-weight sensitivity jump check vs parent
  let maxRelShift = 0;
  let shiftedKeysCount = 0;
  if (parent) {
    for (const [k, bound] of Object.entries(spec.bounds)) {
      const diff = Math.abs((candidate.weights[k] ?? 0) - (parent.weights[k] ?? 0));
      if (diff > 1e-6) {
        shiftedKeysCount += 1;
        const rel = diff / Math.max(1e-6, bound.stepLimit);
        if (rel > maxRelShift) maxRelShift = rel;
      }
    }
  }
  const singleWeightSensitivity = Number(maxRelShift.toFixed(4));
  if (maxRelShift > 1.25 && shiftedKeysCount === 1) {
    riskFlags.push(`SINGLE_WEIGHT_CLIFF_SENSITIVITY:${singleWeightSensitivity}x`);
  }

  // 5. Post-cost collapse check (1.5x and 2x dimensionless cost-ratio stress)
  const meanNet = evals.reduce((s, e) => s + e.netScore, 0) / evals.length;
  const costRatios = evals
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
    costRatios.length > 0 ? 'OBSERVED_SPREAD_TO_RISK' : 'FALLBACK_DEFAULT_0_08';
  const avgCostRatio =
    costRatios.length > 0 ? costRatios.reduce((a, b) => a + b, 0) / costRatios.length : 0.08;
  const unitCostStressPenalty = Math.max(0.05, avgCostRatio * 1.2);
  const netAfter1_5x = meanNet - unitCostStressPenalty * 0.5;
  const netAfter2x = meanNet - unitCostStressPenalty * 1.0;
  const costCollapseFlag = netAfter1_5x <= 0 || netAfter2x < -0.25;
  if (costCollapseFlag) {
    riskFlags.push(`POST_COST_COLLAPSE:1.5x=${round2(netAfter1_5x)},2x=${round2(netAfter2x)}`);
  }

  // 6. Temporal split instability (first half vs second half)
  const half = Math.floor(evals.length / 2);
  const firstHalfMean =
    evals.slice(0, half).reduce((s, e) => s + e.netScore, 0) / Math.max(1, half);
  const secondHalfMean =
    evals.slice(half).reduce((s, e) => s + e.netScore, 0) / Math.max(1, evals.length - half);
  const temporalInstabilityScore = Number(Math.abs(firstHalfMean - secondHalfMean).toFixed(4));
  if (temporalInstabilityScore > 1.75 || (firstHalfMean > 0.5 && secondHalfMean < -0.2)) {
    riskFlags.push(`TEMPORAL_INSTABILITY:h1=${round2(firstHalfMean)},h2=${round2(secondHalfMean)}`);
  }

  // 7. Noise / baseline non-dominance check
  if (meanNet <= 0) {
    riskFlags.push(`NON_POSITIVE_EXPECTANCY:meanNet=${round2(meanNet)}`);
  }

  const hardReject =
    leakageFlags.length > 0 ||
    costCollapseFlag ||
    singleTradeConc > 0.5 ||
    maxRegimeConc > 0.88 ||
    meanNet <= 0 ||
    (firstHalfMean > 0.5 && secondHalfMean < -0.2);

  const verdict: MindChallengerReviewRecord['verdict'] = hardReject ? 'REJECTED' : 'PASSED';

  const rec: MindChallengerReviewRecord = {
    id: generateLearningRecordId(`MCR-${safeMind}`),
    mindId: safeMind,
    candidateVersionId,
    verdict,
    riskFlags,
    concentrationScore,
    singleWeightSensitivity,
    costCollapseFlag,
    temporalInstabilityScore,
    leakageFlags,
    details: {
      evalsCount: evals.length,
      comparisonsCount: comparisons.length,
      meanNet: round2(meanNet),
      firstHalfMean: round2(firstHalfMean),
      secondHalfMean: round2(secondHalfMean),
      singleTradeConc: round2(singleTradeConc),
      maxRegimeConc: round2(maxRegimeConc),
      netAfter1_5x: round2(netAfter1_5x),
      netAfter2x: round2(netAfter2x),
      costRatioSource,
      avgCostRatio: Number(avgCostRatio.toFixed(4)),
      challengerNetAfter2xFloor: -0.25,
      validatorScore2xFloor: -0.15,
    },
    createdAt: new Date().toISOString(),
  };

  insertChallengerReview(rec);

  if (options?.persistStatusTransition !== false && candidate.status !== 'ACTIVE' && candidate.status !== 'ARCHIVED') {
    updateWeightVersionStatus({
      id: candidate.id,
      status: verdict === 'REJECTED' ? 'REJECTED' : candidate.status,
      lifecycleState: verdict === 'REJECTED' ? 'REJECTED' : 'PENDING_GOVERNANCE_APPROVAL',
      challengerVerdict: verdict,
      challengerRunId: rec.id,
      changeReason:
        verdict === 'PASSED'
          ? `${candidate.changeReason} | اجتاز مراجعة Challenger المستقلة`
          : `${candidate.changeReason} | مرفوض من Challenger: ${riskFlags.join(' ; ')}`,
    });
  }

  return rec;
}

function computePsi(baseline: number[], recent: number[]): number {
  if (baseline.length < 4 || recent.length < 4) return 0;
  const combined = [...baseline, ...recent].sort((a, b) => a - b);
  const q1 = combined[Math.floor(combined.length * 0.25)];
  const q2 = combined[Math.floor(combined.length * 0.5)];
  const q3 = combined[Math.floor(combined.length * 0.75)];
  const bucket = (v: number) => (v <= q1 ? 0 : v <= q2 ? 1 : v <= q3 ? 2 : 3);

  const bCounts = [0, 0, 0, 0];
  const rCounts = [0, 0, 0, 0];
  for (const v of baseline) bCounts[bucket(v)] += 1;
  for (const v of recent) rCounts[bucket(v)] += 1;

  let psi = 0;
  for (let i = 0; i < 4; i++) {
    const bp = Math.max(0.01, bCounts[i] / baseline.length);
    const rp = Math.max(0.01, rCounts[i] / recent.length);
    psi += (rp - bp) * Math.log(rp / bp);
  }
  return Number(Math.max(0, psi).toFixed(4));
}

function computeKsStat(sampleA: number[], sampleB: number[]): number {
  if (sampleA.length === 0 || sampleB.length === 0) return 0;
  const all = Array.from(new Set([...sampleA, ...sampleB])).sort((a, b) => a - b);
  let maxDiff = 0;
  for (const x of all) {
    const cdfA = sampleA.filter((v) => v <= x).length / sampleA.length;
    const cdfB = sampleB.filter((v) => v <= x).length / sampleB.length;
    maxDiff = Math.max(maxDiff, Math.abs(cdfA - cdfB));
  }
  return Number(maxDiff.toFixed(4));
}

export function evaluateMindDriftState(
  mindId: LearningMindId,
  options?: {
    dataQualityCorrupted?: boolean;
    missingTelemetry?: boolean;
    forceCheck?: boolean;
    onAutoRollback?: (mindId: LearningMindId, reason: string) => void;
  }
): MindDriftEventRecord {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const active = getActiveWeightVersion(safeMind);
  const shadow = getLatestShadowWeightVersion(safeMind);

  const activeEvals = active ? listRewardEvaluations(safeMind, 60, 'ACTIVE', active.id).reverse() : [];
  const rawEvals = activeEvals.length >= 6 ? activeEvals : listRewardEvaluations(safeMind, 60, undefined).reverse();
  const {
    unique: resolvedEvals,
    duplicatesRemovedCount,
    unresolvedExcludedCount,
  } = deduplicateAndFilterEvaluations(rawEvals, { excludeUnresolved: true, preferActive: true });

  const legacySharedWaitCount = resolvedEvals.filter(
    (e) =>
      e.sourceType === 'COUNTERFACTUAL_WAIT' &&
      e.metrics?.rewardConfigVersion !== 'REWARD_V3_SPECIALIZED'
  ).length;
  const specializedOrTradeEvals = resolvedEvals.filter(
    (e) =>
      e.sourceType === 'CLOSED_TRADE' ||
      e.metrics?.rewardConfigVersion === 'REWARD_V3_SPECIALIZED'
  );
  const evals = specializedOrTradeEvals.length >= 6 ? specializedOrTradeEvals : resolvedEvals;
  const sharedWaitContamination =
    specializedOrTradeEvals.length < 6 &&
    resolvedEvals.length > 0 &&
    legacySharedWaitCount / resolvedEvals.length >= 0.5;

  // Fail-closed rule: missing/corrupted telemetry must NEVER return NORMAL
  if (options?.dataQualityCorrupted || options?.missingTelemetry) {
    const nextState: MindDriftState = options.dataQualityCorrupted ? 'DEGRADED_PAUSE_LEARNING' : 'VALIDATION_REQUIRED';
    const reason = options.dataQualityCorrupted
      ? 'FAIL_CLOSED_CORRUPTED_TELEMETRY: تعليق التعلّم فوراً لوجود خلل في جودة بيانات التقييم.'
      : 'FAIL_CLOSED_MISSING_TELEMETRY: تعذر التحقق من سلامة الانجراف لغياب القياسات الحية.';
    const ev: MindDriftEventRecord = {
      id: generateLearningRecordId(`MDR-${safeMind}`),
      mindId: safeMind,
      driftState: nextState,
      psiScore: null,
      ksStat: null,
      rewardDriftZ: null,
      calibrationDecay: null,
      dataQualityScore: options.dataQualityCorrupted ? 0.1 : 0.35,
      actionTaken: nextState,
      details: {
        reason,
        failClosed: true,
        duplicatesRemovedCount,
        monitoringStatus: options.dataQualityCorrupted ? 'DATA_QUALITY_FAILURE' : 'MONITORING_UNAVAILABLE',
      },
      createdAt: new Date().toISOString(),
    };
    insertDriftEvent(ev);
    if (active) updateWeightVersionStatus({ id: active.id, status: active.status, lifecycleState: active.lifecycleState, driftState: nextState });
    if (shadow) updateWeightVersionStatus({ id: shadow.id, status: shadow.status, lifecycleState: shadow.lifecycleState, driftState: nextState });
    return ev;
  }

  // If malformed numbers exist, fail-closed immediately regardless of sample size
  const malformedCount = evals.filter((e) => !Number.isFinite(e.netScore)).length;
  if (malformedCount > 0) {
    const ev: MindDriftEventRecord = {
      id: generateLearningRecordId(`MDR-${safeMind}`),
      mindId: safeMind,
      driftState: 'DEGRADED_PAUSE_LEARNING',
      psiScore: null,
      ksStat: null,
      rewardDriftZ: null,
      calibrationDecay: null,
      dataQualityScore: 0.2,
      actionTaken: 'PAUSE_LEARNING_INVALID_NUMERICS',
      details: { malformedCount, duplicatesRemovedCount, monitoringStatus: 'DATA_QUALITY_FAILURE' },
      createdAt: new Date().toISOString(),
    };
    insertDriftEvent(ev);
    if (active) updateWeightVersionStatus({ id: active.id, status: active.status, lifecycleState: active.lifecycleState, driftState: 'DEGRADED_PAUSE_LEARNING' });
    return ev;
  }

  const MIN_DRIFT_UNIQUE_EVALS = 12;
  if (evals.length < 6 || (!sharedWaitContamination && evals.length < MIN_DRIFT_UNIQUE_EVALS)) {
    const ev: MindDriftEventRecord = {
      id: generateLearningRecordId(`MDR-${safeMind}`),
      mindId: safeMind,
      driftState: 'NORMAL',
      psiScore: null,
      ksStat: null,
      rewardDriftZ: null,
      calibrationDecay: null,
      dataQualityScore: sharedWaitContamination ? 0.45 : null,
      actionTaken: evals.length < 6 ? 'INSUFFICIENT_HISTORY_MONITORING' : 'INSUFFICIENT_UNIQUE_SAMPLE_MONITORING',
      details: {
        monitoringStatus: 'INSUFFICIENT_HISTORY',
        evalsCount: evals.length,
        uniqueEvaluationsCount: evals.length,
        duplicatesRemovedCount,
        minRequiredForDrift: MIN_DRIFT_UNIQUE_EVALS,
        driftCause: 'INSUFFICIENT_HISTORY',
        sharedWaitContamination,
        legacySharedWaitCount,
        specializedOrTradeCount: specializedOrTradeEvals.length,
      },
      createdAt: new Date().toISOString(),
    };
    insertDriftEvent(ev);
    return ev;
  }

  const split = Math.max(3, Math.floor(evals.length / 2));
  const baselineSlice = evals.slice(0, split);
  const recentSlice = evals.slice(split);

  const baseScores = baselineSlice.map((e) => e.netScore);
  const recentScores = recentSlice.map((e) => e.netScore);

  const psiScore = computePsi(baseScores, recentScores);
  const ksStat = computeKsStat(baseScores, recentScores);

  const baseMean = baseScores.reduce((a, b) => a + b, 0) / baseScores.length;
  const recentMean = recentScores.reduce((a, b) => a + b, 0) / recentScores.length;
  const baseStd = Math.sqrt(
    baseScores.reduce((s, v) => s + (v - baseMean) ** 2, 0) / Math.max(1, baseScores.length - 1)
  );
  const denom = Math.max(0.35, baseStd);
  const rewardDriftZ = Number(((recentMean - baseMean) / denom).toFixed(4));

  const avgBrier = (arr: typeof evals) => {
    const vals = arr
      .map((e) => e.metrics?.brierContribution)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  const calibrationDecay = Number(Math.max(0, avgBrier(recentSlice) - avgBrier(baselineSlice)).toFixed(4));

  const last3Active = activeEvals.slice(-3);
  const consecutiveActiveNeg = last3Active.length >= 3 && last3Active.every((r) => r.netScore < 0);
  const isPositiveShift = recentMean > baseMean && rewardDriftZ > 0 && !consecutiveActiveNeg;

  let driftState: MindDriftState = 'NORMAL';
  let actionTaken = 'MONITORING_NOMINAL';

  if ((consecutiveActiveNeg || rewardDriftZ <= -2.2) && active && active.versionNumber > 1) {
    driftState = 'AUTO_ROLLBACK';
    actionTaken = `AUTO_ROLLBACK_TRIGGERED_V${active.versionNumber}`;
  } else if (sharedWaitContamination && (psiScore >= 0.45 || ksStat >= 0.45 || rewardDriftZ <= -1.5)) {
    driftState = 'DEGRADED_PAUSE_LEARNING';
    actionTaken = 'PAUSE_LEARNING_UPDATES';
  } else if (calibrationDecay >= 0.14) {
    driftState = 'VALIDATION_REQUIRED';
    actionTaken = 'REQUIRES_REVALIDATION';
  } else if (isPositiveShift && (psiScore >= 0.25 || ksStat >= 0.3)) {
    // Two-sided KS/PSI detected distribution movement, but mean reward improved strongly; do NOT pause learning!
    driftState = 'NORMAL';
    actionTaken = 'POSITIVE_SHIFT_MONITORING';
  } else if (psiScore >= 0.45 || ksStat >= 0.45 || rewardDriftZ <= -1.5) {
    driftState = 'DEGRADED_PAUSE_LEARNING';
    actionTaken = 'PAUSE_LEARNING_UPDATES';
  } else if (psiScore >= 0.25 || ksStat >= 0.3 || rewardDriftZ <= -0.9) {
    driftState = 'DEGRADED';
    actionTaken = 'WARN_MODERATE_DRIFT';
  }

  const driftCause =
    driftState === 'NORMAL'
      ? isPositiveShift && (psiScore >= 0.25 || ksStat >= 0.3)
        ? 'POSITIVE_PERFORMANCE_SHIFT'
        : 'NOMINAL'
      : sharedWaitContamination
        ? 'LEGACY_SHARED_WAIT_CONTAMINATION'
        : driftState === 'AUTO_ROLLBACK'
          ? 'CONSECUTIVE_NEGATIVE_PERFORMANCE'
          : driftState === 'VALIDATION_REQUIRED'
            ? 'CALIBRATION_DECAY'
            : 'REAL_DISTRIBUTION_SHIFT';

  const ev: MindDriftEventRecord = {
    id: generateLearningRecordId(`MDR-${safeMind}`),
    mindId: safeMind,
    driftState,
    psiScore,
    ksStat,
    rewardDriftZ,
    calibrationDecay,
    dataQualityScore: sharedWaitContamination ? 0.45 : 1,
    actionTaken,
    details: {
      baselineCount: baseScores.length,
      recentCount: recentScores.length,
      uniqueEvaluationsCount: evals.length,
      duplicatesRemovedCount,
      unresolvedExcludedCount,
      minRequiredForDrift: MIN_DRIFT_UNIQUE_EVALS,
      baseMean: round2(baseMean),
      recentMean: round2(recentMean),
      consecutiveActiveNeg,
      isPositiveShift,
      driftCause,
      monitoringStatus:
        driftState === 'NORMAL'
          ? 'NORMAL'
          : sharedWaitContamination
            ? 'DATA_QUALITY_FAILURE'
            : 'DRIFT_DETECTED',
      sharedWaitContamination,
      legacySharedWaitCount,
      specializedOrTradeCount: specializedOrTradeEvals.length,
    },
    createdAt: new Date().toISOString(),
  };

  insertDriftEvent(ev);
  if (active) {
    updateWeightVersionStatus({
      id: active.id,
      status: active.status,
      lifecycleState: active.lifecycleState,
      driftState,
    });
  }
  if (shadow) {
    updateWeightVersionStatus({
      id: shadow.id,
      status: shadow.status,
      lifecycleState: shadow.lifecycleState,
      driftState,
    });
  }

  if (driftState === 'AUTO_ROLLBACK' && options?.onAutoRollback) {
    options.onAutoRollback(
      safeMind,
      `تدهور انجرافي حرج (rewardDriftZ=${rewardDriftZ}, consecutiveActiveNeg=${consecutiveActiveNeg})`
    );
  }

  return ev;
}

export function evaluateDriftRecoveryEligibility(mindId: LearningMindId): {
  mindId: LearningMindId;
  currentState: MindDriftState;
  eligibleForManualRecovery: boolean;
  blockers: string[];
  specializedOrTradeCount: number;
  latestDriftCause: string;
} {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const latestDrift = listDriftEvents(safeMind, 1)[0] ?? null;
  const currentState: MindDriftState = latestDrift?.driftState ?? 'NORMAL';
  const latestDriftCause = String(latestDrift?.details?.driftCause ?? 'UNKNOWN');

  const evals = listRewardEvaluations(safeMind, 60, undefined);
  const malformed = evals.filter((e) => !Number.isFinite(e.netScore)).length;
  const specializedOrTrade = evals.filter(
    (e) =>
      e.outcomeClassification !== 'UNRESOLVED' &&
      (e.sourceType === 'CLOSED_TRADE' || e.metrics?.rewardConfigVersion === 'REWARD_V3_SPECIALIZED')
  );

  const blockers: string[] = [];
  if (malformed > 0) blockers.push(`MALFORMED_EVALUATIONS:${malformed}`);
  if (specializedOrTrade.length < 6) {
    blockers.push(`INSUFFICIENT_SPECIALIZED_EVIDENCE:${specializedOrTrade.length}/6`);
  }
  if (latestDrift?.details?.failClosed === true) {
    blockers.push('FAIL_CLOSED_TELEMETRY_ACTIVE');
  }
  if (currentState === 'GOVERNANCE_BLOCKED') {
    blockers.push('GOVERNANCE_BLOCK_REQUIRES_ADMIN_CLEARANCE');
  }

  return {
    mindId: safeMind,
    currentState,
    eligibleForManualRecovery:
      (currentState === 'DEGRADED_PAUSE_LEARNING' || currentState === 'VALIDATION_REQUIRED') &&
      blockers.length === 0,
    blockers,
    specializedOrTradeCount: specializedOrTrade.length,
    latestDriftCause,
  };
}

export function computeMetaLearningMetrics() {
  ensureMindLearningSqliteSchema();
  const perMind = ALLOWED_LEARNING_MINDS.map((mindId) => {
    const versions = listWeightVersions(mindId, 100);
    const valRuns = listValidationRuns(mindId, undefined, 50);
    const chReviews = listChallengerReviews(mindId, undefined, 50);
    const driftEvents = listDriftEvents(mindId, 20);
    const active = getActiveWeightVersion(mindId);

    const promotedVersions = versions.filter((v) => v.versionNumber > 1 && (v.status === 'ACTIVE' || v.status === 'ARCHIVED' || v.status === 'ROLLED_BACK'));
    const promotedCount = promotedVersions.length;
    const historicalUnverifiedPromotionsCount = promotedVersions.filter(
      (v) => !v.validationRunId || !v.challengerRunId
    ).length;
    const rolledBackCount = versions.filter((v) => v.status === 'ROLLED_BACK').length;
    const rejectedCount = versions.filter((v) => v.status === 'REJECTED').length;

    const valPassedCount = valRuns.filter((r) => r.passed).length;
    const challengerRejectedCount = chReviews.filter((r) => r.verdict === 'REJECTED').length;

    const evaluatedCandidates = Math.max(
      versions.filter((v) => v.versionNumber > 1).length,
      rejectedCount + promotedCount
    );
    const falsePromotionRate = promotedCount > 0 ? Number(Math.min(1, Math.max(0, rolledBackCount / promotedCount)).toFixed(3)) : 0;
    const rejectionRate = evaluatedCandidates > 0 ? Number(Math.min(1, Math.max(0, rejectedCount / evaluatedCandidates)).toFixed(3)) : 0;
    const validationPassRate = valRuns.length > 0 ? Number(Math.min(1, Math.max(0, valPassedCount / valRuns.length)).toFixed(3)) : 0;
    const latestDrift = driftEvents[0] ?? null;
    const driftMonitoringStatus = latestDrift
      ? String(
          latestDrift.details?.monitoringStatus ||
            (latestDrift.actionTaken?.includes('INSUFFICIENT_') || latestDrift.psiScore === null
              ? 'INSUFFICIENT_HISTORY'
              : latestDrift.driftState === 'NORMAL'
                ? 'NORMAL'
                : 'DRIFT_DETECTED')
        )
      : 'INSUFFICIENT_HISTORY';

    return {
      mindId,
      activeVersionNumber: active?.versionNumber ?? 1,
      driftState: latestDrift?.driftState ?? active?.driftState ?? 'NORMAL',
      driftMonitoringStatus,
      latestDriftCause: String(latestDrift?.details?.driftCause ?? (latestDrift ? 'UNKNOWN' : 'INSUFFICIENT_HISTORY')),
      totalVersions: versions.length,
      promotedCount,
      historicalUnverifiedPromotionsCount,
      rolledBackCount,
      rejectedCount,
      validationRunsCount: valRuns.length,
      validationPassRate,
      challengerReviewsCount: chReviews.length,
      challengerRejectionRate:
        chReviews.length > 0 ? Number((challengerRejectedCount / chReviews.length).toFixed(3)) : 0,
      falsePromotionRate,
      rejectionRate,
      calibrationDecay: latestDrift?.calibrationDecay ?? 0,
      versionStabilityScore: Number(Math.max(0, 1 - falsePromotionRate * 0.7 - rejectionRate * 0.2).toFixed(3)),
    };
  });

  const avgFalsePromo =
    perMind.reduce((s, m) => s + m.falsePromotionRate, 0) / Math.max(1, perMind.length);
  const avgStability =
    perMind.reduce((s, m) => s + m.versionStabilityScore, 0) / Math.max(1, perMind.length);
  const pausedOrRolledBackCount = perMind.filter(
    (m) => m.driftState === 'DEGRADED_PAUSE_LEARNING' || m.driftState === 'AUTO_ROLLBACK' || m.driftState === 'GOVERNANCE_BLOCKED'
  ).length;
  const totalHistoricalUnverifiedPromotions = perMind.reduce(
    (s, m) => s + m.historicalUnverifiedPromotionsCount,
    0
  );

  return {
    computedAt: new Date().toISOString(),
    aggregate: {
      totalMinds: ALLOWED_LEARNING_MINDS.length,
      avgFalsePromotionRate: Number(avgFalsePromo.toFixed(3)),
      avgVersionStabilityScore: Number(avgStability.toFixed(3)),
      pausedOrRolledBackMinds: pausedOrRolledBackCount,
      totalHistoricalUnverifiedPromotions,
      learningInstabilityScore: Number(
        Math.min(1, avgFalsePromo * 0.6 + (pausedOrRolledBackCount / ALLOWED_LEARNING_MINDS.length) * 0.4).toFixed(3)
      ),
    },
    perMind,
  };
}
