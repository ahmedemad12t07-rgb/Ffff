import { addSystemEvent, appendAuditLog, db } from '../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  assertLearningMindId,
  auditLegacyLearningEvidence,
  classifyEvidenceProvenance,
  computeEvidenceHash,
  countLifetimeRewardEvaluationsForMind,
  countLifetimeShadowComparisonsForMind,
  countLearningMirrorErrors,
  countPendingDeltas,
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  countUnresolvedShadowComparisonsForMind,
  countVerifiedRewardEvaluationsForMind,
  countVerifiedShadowComparisonsForMind,
  deduplicateAndFilterEvaluations,
  ensureMindLearningSqliteSchema,
  evaluateEvidenceGate,
  generateLearningRecordId,
  getActiveWeightVersion,
  getLatestShadowWeightVersion,
  getLearningErrorDiagnostics,
  getStressSimulationById,
  getValidationRunById,
  getWeightVersionById,
  getNextWeightVersionNumber,
  insertDriftEvent,
  insertPendingDeltaIdempotent,
  insertShadowComparison,
  insertStressSimulation,
  insertWeightVersion,
  listActiveVersionEvaluationsForMind,
  listChallengerReviews,
  listDriftEvents,
  listLearningMirrorErrors,
  listMindLearningMemory,
  listPendingDeltas,
  listRewardEvaluations,
  listShadowComparisons,
  listStressSimulations,
  listValidationRuns,
  listWeightVersions,
  markPendingDeltasResolvedTransactional,
  promoteWeightVersionTransactional,
  recordLearningHookFailure,
  recordLearningMirrorFailure,
  registerMindCacheInvalidator,
  rollbackWeightVersionTransactional,
  updateWeightVersionStatus,
  type LearningMindId,
  type MindChallengerReviewRecord,
  type MindDriftEventRecord,
  type MindEvaluationMode,
  type MindEvidenceProvenance,
  type MindMirrorErrorRecord,
  type MindPendingDeltaRecord,
  type MindPendingDeltaSourceType,
  type MindRewardEvaluationRecord,
  type MindShadowComparisonRecord,
  type MindStressSimulationRecord,
  type MindValidationRunRecord,
  type MindWeightVersionRecord,
  type WeightBoundSpec,
  ALL_MEMORY_EVIDENCE_STATUSES,
  isValidMemoryEvidenceStatus,
} from '../persistence/mindLearningPostgres.ts';
import { ensureEmp011Database, getActiveEmergencyHalt } from '../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database, listAuditFindings } from '../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { detectInstitutionalIntegrityAnomalies } from './qualityAuditDirectorEngine.ts';
import { getActiveRiskConfig } from './riskDirectorEngine.ts';
import { getRiskProfile } from './riskEngine.ts';
import {
  MIND_WEIGHT_SPECS,
  computeWeightVersionHash,
  round2,
  roundWeight,
  validateAndNormalizeWeights,
  type MindLearningSpec,
  type MindWeightDefinition,
} from './mindWeightSpecs.ts';
import {
  REWARD_CONFIG_VERSION,
  assertExplicitEvaluationMode,
  backfillUnresolvedCounterfactualWaitsAndComparisons,
  evaluateClosedTradeV2,
  evaluateCounterfactualWaitV2,
  evaluateMissingClosedPaperTrades,
  isMarketClosedOrStaleReason,
  scoreClosedTradeMultiDimensional,
  type MindComponentScores,
} from './mindRewardAndCounterfactualEngine.ts';
import {
  computeBenjaminiHochbergQValue,
  computeBootstrapCI,
  computeCalibrationBrierAndEce,
  computePurgedDsrAndPbo,
  computeWilcoxonSignedRank,
  runCandidateStatisticalValidation,
} from './learningStatisticalValidator.ts';
import {
  ALL_MIND_MEMORY_CATEGORIES,
  buildMindMemoryContextHints,
  detectAndFlagMemoryConflicts,
  reclassifyMindMemoryStatus,
  recordInstitutionalLesson,
  retrieveContextualMindMemory,
  type MindMemoryContextHints,
} from './mindMemoryService.ts';
import {
  MIND_LEARNING_PROFILES,
  assertEmp005ZeroExecutionAuthority,
  computeSpecializedAdaptiveDeltas,
  getMindLearningProfileMetadata,
} from './mindLearningProfiles.ts';
import {
  runHonestStressScenarioReplay,
  type StressReplayTradeInput,
} from './mindStressReplayEngine.ts';
import {
  computeMetaLearningMetrics,
  evaluateDriftRecoveryEligibility,
  evaluateMindDriftState,
  runIndependentChallengerReview,
} from './mindChallengerAndMetaEngine.ts';

export {
  ALL_MEMORY_EVIDENCE_STATUSES,
  ALL_MIND_MEMORY_CATEGORIES,
  ALLOWED_LEARNING_MINDS,
  MIND_LEARNING_PROFILES,
  MIND_WEIGHT_SPECS,
  REWARD_CONFIG_VERSION,
  assertEmp005ZeroExecutionAuthority,
  assertExplicitEvaluationMode,
  backfillUnresolvedCounterfactualWaitsAndComparisons,
  buildMindMemoryContextHints,
  computeBenjaminiHochbergQValue,
  computeBootstrapCI,
  computeCalibrationBrierAndEce,
  computeMetaLearningMetrics,
  computePurgedDsrAndPbo,
  computeWeightVersionHash,
  computeWilcoxonSignedRank,
  countLearningMirrorErrors,
  countPendingDeltas,
  deduplicateAndFilterEvaluations,
  detectAndFlagMemoryConflicts,
  evaluateDriftRecoveryEligibility,
  evaluateMindDriftState,
  evaluateMissingClosedPaperTrades,
  getLearningErrorDiagnostics,
  getMindLearningProfileMetadata,
  insertPendingDeltaIdempotent,
  isMarketClosedOrStaleReason,
  isValidMemoryEvidenceStatus,
  listLearningMirrorErrors,
  listPendingDeltas,
  reclassifyMindMemoryStatus,
  recordInstitutionalLesson,
  recordLearningHookFailure,
  recordLearningMirrorFailure,
  retrieveContextualMindMemory,
  roundWeight,
  runCandidateStatisticalValidation,
  runHonestStressScenarioReplay,
  runIndependentChallengerReview,
  scoreClosedTradeMultiDimensional,
  type LearningMindId,
  type MindComponentScores,
  type MindLearningSpec,
  type MindMemoryContextHints,
  type MindMirrorErrorRecord,
  type MindPendingDeltaRecord,
  type MindPendingDeltaSourceType,
  type MindWeightDefinition,
};

export interface ClosedTradeEvaluationInput {
  tradeId: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  netPnl: number;
  grossPnl?: number;
  spreadAtEntryUsd?: number;
  slippageUsd?: number;
  maxFavorableExcursionUsd?: number;
  maxAdverseExcursionUsd?: number;
  regimeLabel?: string;
  hadLiquiditySweep?: boolean;
  hadDirectorConflict?: boolean;
  confidenceAtEntry?: number;
  holdMinutes?: number;
  closedReason?: string;
  evaluationMode?: MindEvaluationMode;
  targetMinds?: LearningMindId[];
  candleSource?: string | null;
  priceSource?: string | null;
  datasetId?: string | null;
  isDemo?: boolean | number | null;
  isSynthetic?: boolean | null;
  claimedEvidenceProvenance?: MindEvidenceProvenance;
  cycleIntegrityValid?: boolean | null;
  ohlcValid?: boolean | null;
  noLookahead?: boolean | null;
  horizonComplete?: boolean | null;
}

export interface CounterfactualWaitInput {
  cycleId: string;
  intendedDirection: 'BUY' | 'SELL' | 'WAIT';
  priceAtDecision: number;
  priceAfterHorizon: number | null;
  spreadAtDecisionUsd?: number;
  atr14?: number | null;
  regimeLabel?: string;
  waitReason?: string;
  hardGovernanceBlocked?: boolean;
  evaluationMode?: MindEvaluationMode;
  targetMinds?: LearningMindId[];
  candleSource?: string | null;
  datasetId?: string | null;
  isDemo?: boolean | number | null;
  isSynthetic?: boolean | null;
  claimedEvidenceProvenance?: MindEvidenceProvenance;
  ohlcValid?: boolean | null;
  noLookahead?: boolean | null;
  horizonComplete?: boolean | null;
  evaluationHorizon?: string | null;
}

export interface ShadowComparisonInput {
  mindId: LearningMindId;
  cycleOrTradeId: string;
  activeDecision: string;
  shadowDecision: string;
  activeConfidence?: number | null;
  shadowConfidence?: number | null;
  simulatedPnlDelta?: number | null;
  details?: Record<string, unknown>;
  createdAt?: string;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluationHorizon?: string | null;
  evidenceProvenance?: MindEvidenceProvenance;
  isDemo?: boolean | number | null;
  isSynthetic?: boolean | null;
  ohlcValid?: boolean | null;
  noLookahead?: boolean | null;
  horizonComplete?: boolean | null;
  cycleIntegrityValid?: boolean | null;
}

export interface CustomStressTradeSample extends StressReplayTradeInput {}

export interface GovernanceClearanceResult {
  cleared: boolean;
  reasons: string[];
  details: Record<string, unknown>;
}

export const MIN_EVALUATIONS_FOR_PROMOTION = 15;
export const MIN_SHADOW_COMPARISONS_FOR_PROMOTION = 10;

export type PromotionBlockedByCode =
  | 'PROVENANCE_GATE'
  | 'STRESS_GATE'
  | 'SAMPLE_SIZE_GATE'
  | 'STATISTICAL_GATE'
  | 'CHALLENGER_GATE'
  | 'DRIFT_GATE'
  | 'MGR-003/EMP-011'
  | 'MGR-004/EMP-014'
  | 'STATUS_GATE';

export interface PromotionOrRollbackResult {
  action: 'PROMOTED' | 'BLOCKED' | 'ROLLED_BACK' | 'NO_OP';
  promoted: boolean;
  rejected?: boolean;
  rolledBack: boolean;
  mindId: LearningMindId;
  version: MindWeightVersionRecord | null;
  blockedBy: PromotionBlockedByCode[];
  reasons: string[];
  sampleCounts?: {
    evaluations: number;
    minEvaluations: number;
    shadowComparisons: number;
    minShadowComparisons: number;
  };
  validationRun?: MindValidationRunRecord | null;
  challengerReview?: MindChallengerReviewRecord | null;
  mgr003Clearance?: GovernanceClearanceResult;
  mgr004Clearance?: GovernanceClearanceResult;
}

export interface MindPromotionEvaluationItem {
  mindId: LearningMindId;
  activeVersionNumber: number | null;
  candidateVersionId: string;
  candidateVersionNumber: number;
  evaluationCount: number;
  shadowComparisonCount: number;
  stressPassed: boolean;
  outcome: 'PROMOTED' | 'BLOCKED' | 'STRESS_FAILED';
  promotionResult: PromotionOrRollbackResult | null;
  reason: string;
  nextCandidateVersionId?: string | null;
  nextCandidateVersionNumber?: number | null;
  appliedPendingDeltasCount?: number;
}

export interface BatchShadowPromotionEvaluationResult {
  evaluatedAt: string;
  actorId: string;
  evaluated: number;
  promotedCount: number;
  results: MindPromotionEvaluationItem[];
}



export function ensureMindLearningBaselines(): Record<LearningMindId, MindWeightVersionRecord> {
  ensureMindLearningSqliteSchema();
  const out = {} as Record<LearningMindId, MindWeightVersionRecord>;

  for (const mindId of ALLOWED_LEARNING_MINDS) {
    let active = getActiveWeightVersion(mindId);
    if (!active) {
      const existingAny = listWeightVersions(mindId, 5);
      const v1 = existingAny.find((v) => v.versionNumber === 1);
      if (v1) {
        active =
          updateWeightVersionStatus({
            id: v1.id,
            status: 'ACTIVE',
            promotedBy: 'SYSTEM_BASELINE_SEED',
            promotedAt: v1.promotedAt || new Date().toISOString(),
          }) || v1;
      } else {
        const spec = MIND_WEIGHT_SPECS[mindId];
        const now = new Date().toISOString();
        const weights = { ...spec.defaultWeights };
        const bounds = { ...spec.bounds };
        const sha256Hash = computeWeightVersionHash({
          mindId,
          versionNumber: 1,
          parentVersionId: null,
          weights,
          bounds,
        });
        active = insertWeightVersion({
          id: generateLearningRecordId(`MWV-${mindId}-V1`),
          mindId,
          versionNumber: 1,
          parentVersionId: null,
          status: 'ACTIVE',
          weights,
          bounds,
          rewardScoreAtSave: 0,
          lastStressSimId: null,
          mgr003Cleared: true,
          mgr004Cleared: true,
          sha256Hash,
          changeReason: `خط الأساس المؤسسي الأولي (Baseline v1) لوحدة ${mindId}`,
          promotedBy: 'SYSTEM_BASELINE_SEED',
          createdAt: now,
          promotedAt: now,
        });
      }
    }
    out[mindId] = active;
  }

  return out;
}

export function getActiveMindWeights(mindId: LearningMindId): {
  version: MindWeightVersionRecord;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();
  const active = getActiveWeightVersion(safeMind);
  if (!active) {
    throw new Error(`ACTIVE_WEIGHTS_MISSING: لا يوجد إصدار نشط لوحدة ${safeMind}.`);
  }
  return {
    version: active,
    weights: { ...active.weights },
    bounds: { ...active.bounds },
  };
}

export interface MindWeightsSnapshot {
  weightsByMind: Record<LearningMindId, Record<string, number>>;
  versionsByMind: Record<LearningMindId, number>;
  loadedAtMs: number;
  source: 'CACHE' | 'DB' | 'DEFAULT_FALLBACK';
}

let cachedActiveSnapshot: MindWeightsSnapshot | null = null;
let cachedShadowSnapshot: MindWeightsSnapshot | null = null;

export function invalidateMindWeightsCache(): void {
  cachedActiveSnapshot = null;
  cachedShadowSnapshot = null;
}

registerMindCacheInvalidator(invalidateMindWeightsCache);

export function getDefaultMindWeightsSnapshot(): MindWeightsSnapshot {
  const weightsByMind = {} as Record<LearningMindId, Record<string, number>>;
  const versionsByMind = {} as Record<LearningMindId, number>;
  for (const id of ALLOWED_LEARNING_MINDS) {
    weightsByMind[id] = { ...MIND_WEIGHT_SPECS[id].defaultWeights };
    versionsByMind[id] = 1;
  }
  return {
    weightsByMind,
    versionsByMind,
    loadedAtMs: Date.now(),
    source: 'DEFAULT_FALLBACK',
  };
}

export function getFastActiveWeightsSnapshot(ttlMs = 30_000): MindWeightsSnapshot {
  const now = Date.now();
  if (cachedActiveSnapshot && now - cachedActiveSnapshot.loadedAtMs < ttlMs) {
    return {
      ...cachedActiveSnapshot,
      source: 'CACHE',
    };
  }
  try {
    if (!db.open) return getDefaultMindWeightsSnapshot();
    const baselines = ensureMindLearningBaselines();
    const weightsByMind = {} as Record<LearningMindId, Record<string, number>>;
    const versionsByMind = {} as Record<LearningMindId, number>;
    for (const id of ALLOWED_LEARNING_MINDS) {
      const rec = baselines[id];
      weightsByMind[id] = { ...MIND_WEIGHT_SPECS[id].defaultWeights, ...rec.weights };
      versionsByMind[id] = rec.versionNumber;
    }
    cachedActiveSnapshot = {
      weightsByMind,
      versionsByMind,
      loadedAtMs: now,
      source: 'DB',
    };
    return cachedActiveSnapshot;
  } catch {
    return getDefaultMindWeightsSnapshot();
  }
}

export function getFastShadowWeightsSnapshot(ttlMs = 30_000): MindWeightsSnapshot {
  const now = Date.now();
  if (cachedShadowSnapshot && now - cachedShadowSnapshot.loadedAtMs < ttlMs) {
    return {
      ...cachedShadowSnapshot,
      source: 'CACHE',
    };
  }
  try {
    if (!db.open) return getDefaultMindWeightsSnapshot();
    ensureMindLearningBaselines();
    const weightsByMind = {} as Record<LearningMindId, Record<string, number>>;
    const versionsByMind = {} as Record<LearningMindId, number>;
    for (const id of ALLOWED_LEARNING_MINDS) {
      const s = getShadowMindWeights(id);
      weightsByMind[id] = { ...MIND_WEIGHT_SPECS[id].defaultWeights, ...s.weights };
      versionsByMind[id] = s.version.versionNumber;
    }
    cachedShadowSnapshot = {
      weightsByMind,
      versionsByMind,
      loadedAtMs: now,
      source: 'DB',
    };
    return cachedShadowSnapshot;
  } catch {
    return getDefaultMindWeightsSnapshot();
  }
}

export function getShadowMindWeights(mindId: LearningMindId): {
  version: MindWeightVersionRecord;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
  isShadowCandidate: boolean;
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();
  const shadow = getLatestShadowWeightVersion(safeMind);
  if (shadow) {
    return {
      version: shadow,
      weights: { ...shadow.weights },
      bounds: { ...shadow.bounds },
      isShadowCandidate: true,
    };
  }
  const active = getActiveMindWeights(safeMind);
  return {
    version: active.version,
    weights: active.weights,
    bounds: active.bounds,
    isShadowCandidate: false,
  };
}

export function evaluateClosedTradeForMinds(
  input: ClosedTradeEvaluationInput
): {
  evaluations: MindRewardEvaluationRecord[];
  autoRollbacks: Array<{ mindId: LearningMindId; rolledBackToVersion: number }>;
} {
  ensureMindLearningBaselines();
  const mode = assertExplicitEvaluationMode(input.evaluationMode, 'evaluateClosedTradeForMinds');
  const v2Result = evaluateClosedTradeV2(
    {
      ...input,
      evaluationMode: mode,
    },
    {
      onActiveEvaluation: (mindId) => {
        const rb = checkAndTriggerAutoRollback(mindId);
        return rb.rolledBack && rb.version ? { rolledBackToVersion: rb.version.versionNumber } : null;
      },
    }
  );

  // Persist episodic / failure taxonomy / causal memory safely without affecting execution
  for (const ev of v2Result.evaluations) {
    try {
      const won = (ev.outcomePnl ?? 0) > 0;
      const category = won
        ? ev.mindId === 'CEO-001' || ev.mindId === 'MGR-001'
          ? 'FEATURE_SIGNAL_PERFORMANCE'
          : 'EPISODIC_DECISION'
        : 'FAILURE_TAXONOMY';
      recordInstitutionalLesson({
        mindId: ev.mindId,
        category,
        memoryKey: `${won ? 'WIN' : 'LOSS'}_${ev.regimeLabel || 'UNKNOWN'}_${ev.outcomeClassification || 'STANDARD'}`,
        title: `${ev.mindId}: ${ev.outcomeClassification || (won ? 'WIN' : 'LOSS')} (${ev.regimeLabel || 'UNKNOWN'})`,
        summary: ev.reason,
        polarity: won ? 'POSITIVE' : 'NEGATIVE',
        regime: ev.regimeLabel,
        errorClass: won ? null : ev.outcomeClassification || 'LOSS',
        sourceDecisionId: input.tradeId,
        versionId: ev.weightVersionId,
        evidenceId: ev.id,
        payload: {
          netScore: ev.netScore,
          outcomePnl: ev.outcomePnl,
          evaluationMode: ev.evaluationMode,
        },
      });
    } catch (err) {
      recordLearningHookFailure(`mindShadowLearningEngine.recordTradeLesson.${ev.mindId}`, err);
    }
  }

  return v2Result;
}

export function evaluateCounterfactualWaitCycles(
  input: CounterfactualWaitInput
): MindRewardEvaluationRecord[] {
  ensureMindLearningBaselines();
  const mode = assertExplicitEvaluationMode(input.evaluationMode, 'evaluateCounterfactualWaitCycles');
  const recs = evaluateCounterfactualWaitV2({
    ...input,
    evaluationMode: mode,
  });

  for (const ev of recs) {
    try {
      recordInstitutionalLesson({
        mindId: ev.mindId,
        category: 'COUNTERFACTUAL',
        memoryKey: `WAIT_${ev.outcomeClassification || 'CORRECT_WAIT'}_${ev.regimeLabel || 'UNKNOWN'}`,
        title: `انتظار بديل ${ev.mindId}: ${ev.outcomeClassification}`,
        summary: ev.reason,
        polarity: ev.netScore > 0 ? 'POSITIVE' : ev.netScore < 0 ? 'NEGATIVE' : 'NEUTRAL',
        regime: ev.regimeLabel,
        sourceDecisionId: input.cycleId,
        versionId: ev.weightVersionId,
        evidenceId: ev.id,
        payload: {
          netScore: ev.netScore,
          outcomePnl: ev.outcomePnl,
          evaluationMode: ev.evaluationMode,
        },
      });
    } catch (err) {
      recordLearningHookFailure(`mindShadowLearningEngine.recordWaitLesson.${ev.mindId}`, err);
    }
  }

  return recs;
}

function isMindDriftPausedForMutation(mindId: LearningMindId, fallbackDriftState?: string): boolean {
  const latestDrift = listDriftEvents(mindId, 1)[0];
  const activeDriftState = latestDrift?.driftState ?? fallbackDriftState ?? 'NORMAL';
  return (
    activeDriftState === 'DEGRADED_PAUSE_LEARNING' ||
    activeDriftState === 'GOVERNANCE_BLOCKED' ||
    activeDriftState === 'AUTO_ROLLBACK'
  );
}

function clampCombinedDeltasForMind(
  mindId: LearningMindId,
  baseWeights: Record<string, number>,
  rawDeltas: Record<string, number>
): {
  nextWeights: Record<string, number>;
  clampedDetails: Array<{ key: string; requestedDelta: number; appliedDelta: number; oldValue: number; newValue: number }>;
  queuedDeltaMap: Record<string, number>;
  hasNumericChange: boolean;
} {
  const spec = MIND_WEIGHT_SPECS[mindId];
  const nextWeights: Record<string, number> = { ...baseWeights };
  const clampedDetails: Array<{
    key: string;
    requestedDelta: number;
    appliedDelta: number;
    oldValue: number;
    newValue: number;
  }> = [];
  const queuedDeltaMap: Record<string, number> = {};

  for (const [key, bound] of Object.entries(spec.bounds)) {
    const reqDelta = Number(rawDeltas[key] ?? 0);
    if (!Number.isFinite(reqDelta) || reqDelta === 0) continue;

    const oldValue = Number(baseWeights[key] ?? spec.defaultWeights[key]);
    const stepClampedDelta = Math.max(-bound.stepLimit, Math.min(bound.stepLimit, reqDelta));
    const boundedStep = roundWeight(stepClampedDelta, bound.stepLimit);
    if (boundedStep !== 0) {
      queuedDeltaMap[key] = boundedStep;
    }

    const boundedTarget = Math.min(bound.max, Math.max(bound.min, oldValue + stepClampedDelta));
    const newValue = roundWeight(boundedTarget, bound.stepLimit);
    nextWeights[key] = newValue;
    clampedDetails.push({
      key,
      requestedDelta: reqDelta,
      appliedDelta: roundWeight(newValue - oldValue, bound.stepLimit),
      oldValue,
      newValue,
    });
  }

  const hasNumericChange = clampedDetails.some((d) => d.appliedDelta !== 0);
  return { nextWeights, clampedDetails, queuedDeltaMap, hasNumericChange };
}

export function materializeNextShadowCandidateFromPendingQueue(
  mindId: LearningMindId,
  actorId = 'AUTONOMOUS_QUEUE_DRAIN'
): {
  created: boolean;
  version: MindWeightVersionRecord | null;
  appliedCount: number;
  discardedCount: number;
  reason: string;
} {
  const safeMind = assertLearningMindId(mindId);
  if (safeMind === 'EMP-005') {
    assertEmp005ZeroExecutionAuthority('RESEARCH_CALIBRATION');
  }
  ensureMindLearningBaselines();

  const activeInit = getActiveMindWeights(safeMind);
  if (isMindDriftPausedForMutation(safeMind, activeInit.version.driftState)) {
    return { created: false, version: null, appliedCount: 0, discardedCount: 0, reason: 'DRIFT_PAUSED' };
  }

  const pendingPrecheck = listPendingDeltas(safeMind, 'PENDING', 200);
  if (pendingPrecheck.length === 0) {
    return { created: false, version: null, appliedCount: 0, discardedCount: 0, reason: 'QUEUE_EMPTY' };
  }

  const result = db.transaction(() => {
    const active = getActiveMindWeights(safeMind);
    const existingShadow = getLatestShadowWeightVersion(safeMind);
    if (existingShadow && existingShadow.versionNumber > active.version.versionNumber) {
      return {
        created: false,
        version: existingShadow,
        appliedCount: 0,
        discardedCount: 0,
        reason: 'CANDIDATE_STILL_FROZEN',
      };
    }

    const pendingRows = listPendingDeltas(safeMind, 'PENDING', 200);
    if (pendingRows.length === 0) {
      return { created: false, version: null, appliedCount: 0, discardedCount: 0, reason: 'QUEUE_EMPTY' };
    }

    const combinedRaw: Record<string, number> = {};
    let scoreSum = 0;
    for (const row of pendingRows) {
      scoreSum += Number(row.avgNetScore || 0);
      for (const [k, v] of Object.entries(row.proposedDeltas || {})) {
        const num = Number(v);
        if (Number.isFinite(num)) {
          combinedRaw[k] = (combinedRaw[k] ?? 0) + num;
        }
      }
    }

    const { nextWeights, clampedDetails, hasNumericChange } = clampCombinedDeltasForMind(
      safeMind,
      active.weights,
      combinedRaw
    );
    const nowIso = new Date().toISOString();
    const pendingIds = pendingRows.map((r) => r.id);

    if (!hasNumericChange) {
      const discardedCount = markPendingDeltasResolvedTransactional({
        mindId: safeMind,
        deltaIds: pendingIds,
        targetStatus: 'DISCARDED',
        appliedToVersionId: null,
        resolutionNote: 'NET_ZERO_DELTA_CANCELLED',
        appliedAt: nowIso,
      });
      return {
        created: false,
        version: null,
        appliedCount: 0,
        discardedCount,
        reason: 'NET_ZERO_DELTA_CANCELLED',
      };
    }

    const spec = MIND_WEIGHT_SPECS[safeMind];
    const normalized = validateAndNormalizeWeights(safeMind, nextWeights);
    const versionNumber = getNextWeightVersionNumber(safeMind);
    const parentVersionId = active.version.id;
    const avgNetScore = round2(scoreSum / pendingRows.length);
    const sha256Hash = computeWeightVersionHash({
      mindId: safeMind,
      versionNumber,
      parentVersionId,
      weights: normalized.weights,
      bounds: spec.bounds,
    });

    const saved = insertWeightVersion({
      id: generateLearningRecordId(`MWV-${safeMind}-V${versionNumber}`),
      mindId: safeMind,
      versionNumber,
      parentVersionId,
      status: 'SHADOW',
      lifecycleState: 'SHADOW',
      validationRunId: null,
      challengerVerdict: null,
      challengerRunId: null,
      driftState: 'NORMAL',
      provenance: 'PENDING_QUEUE_DRAIN',
      weights: normalized.weights,
      bounds: { ...spec.bounds },
      rewardScoreAtSave: avgNetScore,
      lastStressSimId: null,
      mgr003Cleared: false,
      mgr004Cleared: false,
      isFrozen: true,
      frozenAt: nowIso,
      evidenceTargetEvals: MIN_EVALUATIONS_FOR_PROMOTION,
      evidenceTargetComparisons: MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
      sha256Hash,
      changeReason: `تكوين مرشح الظل التالي من طابور التعديلات المؤجلة (${pendingRows.length} تعديلات مجمّعة) من v${active.version.versionNumber}`,
      promotedBy: null,
      createdAt: nowIso,
      promotedAt: null,
    });

    const appliedCount = markPendingDeltasResolvedTransactional({
      mindId: safeMind,
      deltaIds: pendingIds,
      targetStatus: 'APPLIED',
      appliedToVersionId: saved.id,
      resolutionNote: `APPLIED_TO_${saved.id}_BY_${actorId}`,
      appliedAt: nowIso,
    });

    cachedShadowSnapshot = null;

    try {
      recordInstitutionalLesson({
        mindId: safeMind,
        category: 'STRATEGY_WEIGHT_LINEAGE',
        memoryKey: `VERSION_${saved.versionNumber}`,
        title: `سلالة أوزان ${safeMind} v${saved.versionNumber} (طابور مؤجل)`,
        summary: saved.changeReason,
        polarity: 'NEUTRAL',
        initialStatus: 'OBSERVATION',
        versionId: saved.id,
        evidenceId: saved.id,
        payload: {
          parentVersionId,
          clampedDetails,
          appliedPendingIds: pendingIds,
          actorId,
        },
      });
    } catch (err) {
      recordLearningHookFailure(`mindShadowLearningEngine.queueDrainLineage.${safeMind}`, err);
    }

    console.log(
      `[MindLearning] SHADOW materialized from queue: ${safeMind} v${saved.versionNumber} (${saved.id}) | appliedPending=${appliedCount} | delta=${clampedDetails.map((d) => `${d.key}:${d.oldValue}->${d.newValue}`).join(', ')}`
    );

    return {
      created: true,
      version: saved,
      appliedCount,
      discardedCount: 0,
      reason: 'CREATED_FROM_PENDING_QUEUE',
    };
  })();

  return result;
}

export function updateShadowWeightsBounded(
  mindId: LearningMindId,
  options?: {
    proposedDeltas?: Record<string, number>;
    changeReason?: string;
    lookbackEvaluations?: number;
    evaluationMode?: MindEvaluationMode;
    minEvaluationsRequired?: number;
    sourceType?: MindPendingDeltaSourceType;
    sourceRefId?: string | null;
    idempotencyKey?: string;
  }
): {
  version: MindWeightVersionRecord;
  clampedDetails: Array<{ key: string; requestedDelta: number; appliedDelta: number; oldValue: number; newValue: number }>;
  pausedByDrift?: boolean;
  algorithmUsed?: string;
  frozen?: boolean;
  queuedToPending?: boolean;
  frozenCandidateId?: string | null;
  pendingDelta?: MindPendingDeltaRecord | null;
  appliedPendingDeltaIds?: string[];
} {
  const safeMind = assertLearningMindId(mindId);
  if (safeMind === 'EMP-005') {
    assertEmp005ZeroExecutionAuthority('RESEARCH_CALIBRATION');
  }
  const explicitMode = assertExplicitEvaluationMode(options?.evaluationMode, 'updateShadowWeightsBounded');
  if (explicitMode !== 'SHADOW') {
    throw new Error(
      `SHADOW_MODE_ONLY: تحديثات الأوزان الظلية محصورة في evaluationMode='SHADOW' فقط (تم تمرير: ${explicitMode}).`
    );
  }
  ensureMindLearningBaselines();

  const currentShadow = getShadowMindWeights(safeMind);
  const spec = MIND_WEIGHT_SPECS[safeMind];

  // Drift guard: pause shadow weight mutation when drift state pauses learning
  if (isMindDriftPausedForMutation(safeMind, currentShadow.version.driftState)) {
    return {
      version: currentShadow.version,
      clampedDetails: [],
      pausedByDrift: true,
      algorithmUsed: MIND_LEARNING_PROFILES[safeMind].algorithmName,
      frozen: currentShadow.isShadowCandidate,
      queuedToPending: false,
      frozenCandidateId: currentShadow.isShadowCandidate ? currentShadow.version.id : null,
      pendingDelta: null,
    };
  }

  const recentEvals = listRewardEvaluations(
    safeMind,
    Math.max(3, options?.lookbackEvaluations ?? 8),
    explicitMode
  );
  const minReq = options?.minEvaluationsRequired ?? 0;
  if (!options?.proposedDeltas && minReq > 0 && recentEvals.length < minReq) {
    return {
      version: currentShadow.version,
      clampedDetails: [],
      frozen: currentShadow.isShadowCandidate,
      queuedToPending: false,
      frozenCandidateId: currentShadow.isShadowCandidate ? currentShadow.version.id : null,
      pendingDelta: null,
    };
  }

  const avgNetScore =
    recentEvals.length > 0
      ? recentEvals.reduce((acc, r) => acc + r.netScore, 0) / recentEvals.length
      : 0;

  const specialized = options?.proposedDeltas
    ? {
        deltas: options.proposedDeltas,
        algorithmUsed: 'BOUNDED_PROPOSED_DELTAS',
        diagnostics: {},
      }
    : computeSpecializedAdaptiveDeltas(safeMind, recentEvals);

  const rawDeltas = specialized.deltas;

  return db.transaction(() => {
    const active = getActiveMindWeights(safeMind);
    const latestShadow = getLatestShadowWeightVersion(safeMind);
    const activeFrozenCandidate =
      latestShadow && latestShadow.versionNumber > active.version.versionNumber ? latestShadow : null;

    // ---------------------------------------------------------------------------
    // CANDIDATE FREEZE PATH:
    // While an active SHADOW / STRESS_PASSED candidate is under evaluation, its
    // id, identity, and weights MUST stay 100% frozen. Non-zero updates enqueue
    // cleanly into pg_mind_pending_deltas without creating a new candidate.
    // ---------------------------------------------------------------------------
    if (activeFrozenCandidate) {
      // Persist freeze flag cleanly to SQLite & PostgreSQL without touching weights or historical versions
      if (!activeFrozenCandidate.isFrozen) {
        const freezeTs = activeFrozenCandidate.frozenAt ?? new Date().toISOString();
        updateWeightVersionStatus({
          id: activeFrozenCandidate.id,
          status: activeFrozenCandidate.status,
          lifecycleState: activeFrozenCandidate.lifecycleState,
          isFrozen: true,
          frozenAt: freezeTs,
        });
        activeFrozenCandidate.isFrozen = true;
        activeFrozenCandidate.frozenAt = freezeTs;
      }

      const { clampedDetails, queuedDeltaMap, hasNumericChange } = clampCombinedDeltasForMind(
        safeMind,
        activeFrozenCandidate.weights,
        rawDeltas
      );

      if (!options?.proposedDeltas && (Object.keys(queuedDeltaMap).length === 0 || !hasNumericChange)) {
        return {
          version: activeFrozenCandidate,
          clampedDetails,
          algorithmUsed: specialized.algorithmUsed,
          frozen: true,
          queuedToPending: false,
          frozenCandidateId: activeFrozenCandidate.id,
          pendingDelta: null,
        };
      }

      if (Object.keys(queuedDeltaMap).length === 0) {
        return {
          version: activeFrozenCandidate,
          clampedDetails,
          algorithmUsed: specialized.algorithmUsed,
          frozen: true,
          queuedToPending: false,
          frozenCandidateId: activeFrozenCandidate.id,
          pendingDelta: null,
        };
      }

      const nowIso = new Date().toISOString();
      const sourceType: MindPendingDeltaSourceType =
        options?.sourceType ?? (options?.proposedDeltas ? 'MANUAL_PROPOSED' : 'SYSTEM_ADJUSTMENT');
      const sourceRefId = options?.sourceRefId ?? null;
      const idempotencyKey =
        options?.idempotencyKey?.trim() ||
        (sourceRefId
          ? `${sourceType}:${safeMind}:${sourceRefId}:${activeFrozenCandidate.id}`
          : generateLearningRecordId(`PDK-${safeMind}`));

      const reasonText =
        options?.changeReason?.trim() ||
        `تعديل مؤجل أثناء تجميد المرشح ${activeFrozenCandidate.id} (${specialized.algorithmUsed}، متوسط التقييم ${round2(avgNetScore)})`;

      const queued = insertPendingDeltaIdempotent({
        id: generateLearningRecordId(`MPD-${safeMind}`),
        mindId: safeMind,
        frozenCandidateId: activeFrozenCandidate.id,
        sourceType,
        sourceRefId,
        idempotencyKey,
        proposedDeltas: queuedDeltaMap,
        algorithmUsed: specialized.algorithmUsed,
        avgNetScore: round2(avgNetScore),
        changeReason: reasonText,
        createdAt: nowIso,
      });

      if (queued.inserted) {
        console.log(
          `[MindLearning] CANDIDATE FROZEN (${safeMind} ${activeFrozenCandidate.id} v${activeFrozenCandidate.versionNumber}): queued delta ${queued.record.id} -> pg_mind_pending_deltas`
        );
      }

      return {
        version: activeFrozenCandidate,
        clampedDetails,
        algorithmUsed: specialized.algorithmUsed,
        frozen: true,
        queuedToPending: queued.inserted || queued.record.status === 'PENDING',
        frozenCandidateId: activeFrozenCandidate.id,
        pendingDelta: queued.record,
      };
    }

    // ---------------------------------------------------------------------------
    // NEW CANDIDATE MATERIALIZATION PATH:
    // No SHADOW candidate is frozen. Combine any previously queued PENDING deltas
    // with current rawDeltas cleanly within stepLimit & bounds_json, create the
    // new frozen SHADOW candidate, and mark claimed queue items APPLIED.
    // ---------------------------------------------------------------------------
    const pendingRows = listPendingDeltas(safeMind, 'PENDING', 200);
    const mergedRawDeltas: Record<string, number> = { ...rawDeltas };
    let pendingScoreSum = 0;
    for (const row of pendingRows) {
      pendingScoreSum += Number(row.avgNetScore || 0);
      for (const [k, v] of Object.entries(row.proposedDeltas || {})) {
        const num = Number(v);
        if (Number.isFinite(num)) {
          mergedRawDeltas[k] = (mergedRawDeltas[k] ?? 0) + num;
        }
      }
    }

    const { nextWeights, clampedDetails, hasNumericChange } = clampCombinedDeltasForMind(
      safeMind,
      active.weights,
      mergedRawDeltas
    );

    if (!options?.proposedDeltas && pendingRows.length === 0 && (clampedDetails.length === 0 || !hasNumericChange)) {
      return {
        version: active.version,
        clampedDetails,
        algorithmUsed: specialized.algorithmUsed,
        frozen: false,
        queuedToPending: false,
        frozenCandidateId: null,
        pendingDelta: null,
      };
    }

    if (!options?.proposedDeltas && pendingRows.length > 0 && !hasNumericChange) {
      const nowIso = new Date().toISOString();
      markPendingDeltasResolvedTransactional({
        mindId: safeMind,
        deltaIds: pendingRows.map((p) => p.id),
        targetStatus: 'DISCARDED',
        appliedToVersionId: null,
        resolutionNote: 'NET_ZERO_DELTA_CANCELLED',
        appliedAt: nowIso,
      });
      return {
        version: active.version,
        clampedDetails,
        algorithmUsed: specialized.algorithmUsed,
        frozen: false,
        queuedToPending: false,
        frozenCandidateId: null,
        pendingDelta: null,
      };
    }

    const nowIso = new Date().toISOString();
    const normalized = validateAndNormalizeWeights(safeMind, nextWeights);
    const versionNumber = getNextWeightVersionNumber(safeMind);
    const parentVersionId = active.version.id;
    const effectiveAvgScore =
      pendingRows.length > 0
        ? (avgNetScore + pendingScoreSum) / (pendingRows.length + 1)
        : avgNetScore;

    const sha256Hash = computeWeightVersionHash({
      mindId: safeMind,
      versionNumber,
      parentVersionId,
      weights: normalized.weights,
      bounds: spec.bounds,
    });

    const saved = insertWeightVersion({
      id: generateLearningRecordId(`MWV-${safeMind}-V${versionNumber}`),
      mindId: safeMind,
      versionNumber,
      parentVersionId,
      status: 'SHADOW',
      lifecycleState: 'SHADOW',
      validationRunId: null,
      challengerVerdict: null,
      challengerRunId: null,
      driftState: 'NORMAL',
      provenance: options?.proposedDeltas ? 'BOUNDED_PROPOSED_DELTAS' : specialized.algorithmUsed,
      weights: normalized.weights,
      bounds: { ...spec.bounds },
      rewardScoreAtSave: round2(effectiveAvgScore),
      lastStressSimId: null,
      mgr003Cleared: false,
      mgr004Cleared: false,
      isFrozen: true,
      frozenAt: nowIso,
      evidenceTargetEvals: MIN_EVALUATIONS_FOR_PROMOTION,
      evidenceTargetComparisons: MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
      sha256Hash,
      changeReason:
        options?.changeReason?.trim() ||
        `تحديث ظل مقيد (${specialized.algorithmUsed}) من v${active.version.versionNumber} (متوسط التقييم ${round2(effectiveAvgScore)})`,
      promotedBy: null,
      createdAt: nowIso,
      promotedAt: null,
    });

    const appliedPendingDeltaIds = pendingRows.map((p) => p.id);
    if (appliedPendingDeltaIds.length > 0) {
      markPendingDeltasResolvedTransactional({
        mindId: safeMind,
        deltaIds: appliedPendingDeltaIds,
        targetStatus: 'APPLIED',
        appliedToVersionId: saved.id,
        resolutionNote: `APPLIED_ON_CREATION_${saved.id}`,
        appliedAt: nowIso,
      });
    }

    cachedShadowSnapshot = null;

    try {
      recordInstitutionalLesson({
        mindId: safeMind,
        category: 'STRATEGY_WEIGHT_LINEAGE',
        memoryKey: `VERSION_${saved.versionNumber}`,
        title: `سلالة أوزان ${safeMind} v${saved.versionNumber}`,
        summary: saved.changeReason,
        polarity: 'NEUTRAL',
        initialStatus: 'OBSERVATION',
        versionId: saved.id,
        evidenceId: saved.id,
        payload: {
          parentVersionId,
          clampedDetails,
          algorithmUsed: specialized.algorithmUsed,
          appliedPendingDeltaIds,
        },
      });
    } catch (err) {
      recordLearningHookFailure(`mindShadowLearningEngine.lineageMemory.${safeMind}`, err);
    }

    console.log(
      `[MindLearning] SHADOW created & frozen: ${safeMind} v${saved.versionNumber} (${saved.id}) | avgScore=${round2(effectiveAvgScore)} | mode=${explicitMode} | algo=${specialized.algorithmUsed} | appliedQueue=${appliedPendingDeltaIds.length} | delta=${clampedDetails.map((d) => `${d.key}:${d.oldValue}->${d.newValue}`).join(', ') || 'custom'}`
    );

    return {
      version: saved,
      clampedDetails,
      algorithmUsed: specialized.algorithmUsed,
      frozen: true,
      queuedToPending: false,
      frozenCandidateId: saved.id,
      pendingDelta: null,
      appliedPendingDeltaIds,
    };
  })();
}

export function isCandidateAcceptingShadowEvidence(
  candidate: MindWeightVersionRecord | null | undefined,
  counts?: { evals?: number; comparisons?: number }
): boolean {
  if (!candidate) return false;
  if (candidate.status !== 'SHADOW' && candidate.status !== 'STRESS_PASSED') return false;
  if (candidate.lifecycleState === 'PAUSED' || candidate.lifecycleState === 'GOVERNANCE_BLOCKED') {
    return false;
  }
  const maxEvalsCap = Math.max(45, (candidate.evidenceTargetEvals || 15) * 3);
  const maxCmpCap = Math.max(30, (candidate.evidenceTargetComparisons || 10) * 3);
  const evalsCount = counts?.evals ?? countRewardEvaluationsForMind(candidate.mindId, candidate.id, 'SHADOW');
  const cmpCount = counts?.comparisons ?? countShadowComparisonsForMind(candidate.mindId, candidate.id);
  return evalsCount < maxEvalsCap && cmpCount < maxCmpCap;
}

export function recordShadowComparison(input: ShadowComparisonInput): MindShadowComparisonRecord {
  const safeMind = assertLearningMindId(input.mindId);
  ensureMindLearningBaselines();
  const active = getActiveMindWeights(safeMind).version;
  const shadow = getShadowMindWeights(safeMind).version;
  if (active.mindId !== safeMind || shadow.mindId !== safeMind) {
    throw new Error(
      `CROSS_MIND_COMPARISON_FORBIDDEN: تعارض هوية العقل في مقارنة الظل (${safeMind} != ${active.mindId}/${shadow.mindId}).`
    );
  }
  const diverged =
    input.activeDecision !== input.shadowDecision ||
    Math.abs((input.activeConfidence ?? 0) - (input.shadowConfidence ?? 0)) >= 5;

  const createdAt = input.createdAt ?? new Date().toISOString();
  const provCheck = classifyEvidenceProvenance({
    claimedProvenance: input.evidenceProvenance,
    candleSource: input.candleSource,
    datasetId: input.datasetId,
    isDemo: input.isDemo,
    isSynthetic: input.isSynthetic,
    ohlcValid: input.ohlcValid,
    noLookahead: input.noLookahead,
    horizonComplete: input.horizonComplete,
    cycleIntegrityValid: input.cycleIntegrityValid,
  });
  const datasetId = input.datasetId ?? null;
  const candleSource = input.candleSource ?? null;
  const evaluationHorizon = input.evaluationHorizon ?? null;
  const evidenceHash = computeEvidenceHash({
    mindId: safeMind,
    cycleOrTradeId: input.cycleOrTradeId,
    activeVersionId: active.id,
    shadowVersionId: shadow.id,
    datasetId,
    candleSource,
    evaluationHorizon,
    evidenceProvenance: provCheck.provenance,
    simulatedPnlDelta: input.simulatedPnlDelta ?? null,
    createdAt,
  });

  return insertShadowComparison({
    id: generateLearningRecordId(`MSC-${safeMind}`),
    mindId: safeMind,
    cycleOrTradeId: input.cycleOrTradeId,
    activeVersionId: active.id,
    shadowVersionId: shadow.id,
    activeDecision: input.activeDecision,
    shadowDecision: input.shadowDecision,
    diverged,
    activeConfidence: input.activeConfidence ?? null,
    shadowConfidence: input.shadowConfidence ?? null,
    simulatedPnlDelta: input.simulatedPnlDelta ?? null,
    provenance: 'LIVE_CYCLE_SHADOW_COMPARE',
    evidenceProvenance: provCheck.provenance,
    datasetId,
    candleSource,
    evaluationHorizon,
    evaluatedAt: createdAt,
    evidenceHash,
    counterfactualDetails: {},
    details: {
      ...(input.details ?? {}),
      evidenceProvenance: provCheck.provenance,
      provenanceReasons: provCheck.reasons,
      datasetId,
      candleSource,
      evaluationHorizon,
      evidenceHash,
    },
    createdAt,
  });
}

function getEffectiveRiskLimitsForStress(): {
  maxTotalDrawdownPct: number;
  maxRiskPerTradePct: number;
  equity: number;
} {
  const profile = getRiskProfile();
  const activeCfg = getActiveRiskConfig();
  const acct = db.prepare(`SELECT equity, balance FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as
    | { equity?: number | null; balance?: number | null }
    | undefined;
  const rawEquity = acct?.equity ?? acct?.balance;
  if (rawEquity === null || rawEquity === undefined || !Number.isFinite(Number(rawEquity)) || Number(rawEquity) <= 0) {
    throw Object.assign(
      new Error('REQUEST_MORE_DATA: رصيد/سيولة الحساب غير متوفرة لاختبار الضغط — تم منع افتراض 10000.'),
      { code: 'REQUEST_MORE_DATA', missingFields: ['equity'] }
    );
  }
  const equity = Number(rawEquity);

  return {
    maxTotalDrawdownPct: Math.max(
      20,
      Math.min(
        Number(profile?.max_total_drawdown_pct || 15),
        Number(activeCfg?.max_drawdown_pct || 15)
      )
    ),
    maxRiskPerTradePct: Math.min(
      Number(profile?.max_risk_per_trade_pct || 1),
      Number(activeCfg?.max_risk_per_trade_pct || 1)
    ),
    equity: Math.max(1000, equity),
  };
}

export function runWorstCaseStressForCandidate(
  mindId: LearningMindId,
  candidateVersionId: string,
  customTrades?: CustomStressTradeSample[],
  options?: { preferSyntheticOnly?: boolean }
): {
  passed: boolean;
  simulations: MindStressSimulationRecord[];
  candidate: MindWeightVersionRecord;
  reasons: string[];
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const candidate = getWeightVersionById(candidateVersionId);
  if (!candidate || candidate.mindId !== safeMind) {
    throw new Error(`STRESS_CANDIDATE_NOT_FOUND: لم يتم العثور على الإصدار (${candidateVersionId}) لوحدة ${safeMind}.`);
  }

  const limits = getEffectiveRiskLimitsForStress();
  const validation = validateAndNormalizeWeights(safeMind, candidate.weights);
  const spec = MIND_WEIGHT_SPECS[safeMind];
  const now = new Date().toISOString();
  const simulations: MindStressSimulationRecord[] = [];
  const failureReasons: string[] = [...validation.violations];

  for (const scenario of spec.stressScenarios) {
    const replay = runHonestStressScenarioReplay({
      mindId: safeMind,
      candidateId: candidate.id,
      candidateWeights: candidate.weights,
      weightsValid: validation.valid,
      scenarioCode: scenario.code,
      scenarioLabel: scenario.label,
      limits,
      customTrades,
      preferSyntheticOnly: options?.preferSyntheticOnly,
    });

    if (!replay.passed) {
      failureReasons.push(
        `فشل سيناريو ${scenario.code} [${replay.provenance}]: أقصى تراجع ${replay.worstDrawdownPct}% (الحد ${limits.maxTotalDrawdownPct}%)، أو خسارة صفقة $${replay.worstLossUsd}.`
      );
    }

    const sim = insertStressSimulation({
      id: generateLearningRecordId(`MSS-${safeMind}`),
      mindId: safeMind,
      candidateVersionId: candidate.id,
      scenarioCode: replay.scenarioCode,
      scenarioLabel: replay.scenarioLabel,
      passed: replay.passed,
      worstDrawdownPct: replay.worstDrawdownPct,
      worstLossUsd: replay.worstLossUsd,
      riskCapBreached: replay.riskCapBreached,
      costMultiplier: replay.costMultiplier,
      provenance: replay.provenance,
      evidenceProvenance: replay.evidenceProvenance,
      datasetId: replay.datasetId,
      candleSource: replay.candleSource,
      evaluatedAt: replay.evaluatedAt,
      evidenceHash: replay.evidenceHash,
      details: {
        ...replay.details,
        evidenceProvenance: replay.evidenceProvenance,
        datasetId: replay.datasetId,
        candleSource: replay.candleSource,
        evidenceHash: replay.evidenceHash,
        limits,
        weightsSnapshot: candidate.weights,
      },
      createdAt: now,
    });
    simulations.push(sim);
  }

  const allPassed = simulations.length > 0 && simulations.every((s) => s.passed) && validation.valid;
  const lastSim = simulations[simulations.length - 1];
  const updatedCandidate =
    updateWeightVersionStatus({
      id: candidate.id,
      status: allPassed ? 'STRESS_PASSED' : 'REJECTED',
      lifecycleState: allPassed ? 'PENDING_STATISTICAL_VALIDATION' : 'REJECTED',
      isFrozen: allPassed,
      lastStressSimId: lastSim?.id ?? null,
      changeReason: allPassed
        ? `${candidate.changeReason} | اجتاز اختبار أسوأ السيناريوهات (${lastSim?.scenarioCode}:${lastSim?.provenance})`
        : `${candidate.changeReason} | مرفوض في اختبار الضغط: ${failureReasons.join(' ; ')}`,
    }) || candidate;
  if (!allPassed) {
    invalidateMindWeightsCache();
  }

  console.log(
    `[MindLearning] STRESS ${allPassed ? 'PASSED' : 'FAILED'}: ${safeMind} v${candidate.versionNumber} (${candidate.id}) | sims=${simulations.length} | provenance=${lastSim?.provenance ?? 'N/A'}${allPassed ? '' : ` | reason=${failureReasons[0] ?? 'BREACH'}`}`
  );

  return {
    passed: allPassed,
    simulations,
    candidate: updatedCandidate,
    reasons: failureReasons,
  };
}

export function checkMgr003AndEmp011PromotionClearance(
  mindId: LearningMindId,
  candidateWeights: Record<string, number>,
  stressSim: MindStressSimulationRecord | null
): GovernanceClearanceResult {
  const safeMind = assertLearningMindId(mindId);
  const reasons: string[] = [];

  const profile = getRiskProfile();
  if (profile.halted === 1) {
    reasons.push(`إيقاف الطوارئ MGR-003 (Kill Switch) مفعل: ${profile.halt_reason || 'Emergency Halt'}.`);
  }

  try {
    ensureEmp011Database();
  } catch {
    // non-fatal
  }
  const emp011Halt = getActiveEmergencyHalt();
  if (emp011Halt.halted) {
    reasons.push(`توقف طوارئ EMP-011 مفعل (${emp011Halt.protectionLevel}).`);
  }

  const validation = validateAndNormalizeWeights(safeMind, candidateWeights);
  if (!validation.valid) {
    reasons.push(...validation.violations);
  }

  // Verify candidate values remain inside strict registered bounds
  const bounds = MIND_WEIGHT_SPECS[safeMind].bounds;
  for (const [k, b] of Object.entries(bounds)) {
    const val = candidateWeights[k];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < b.min || val > b.max) {
      reasons.push(`المعامل ${k}=${val} خارج النطاق المعتمد [${b.min}, ${b.max}].`);
    }
  }

  if (!stressSim || !stressSim.passed || stressSim.riskCapBreached) {
    reasons.push('لم يجتز المرشح اختبار محاكاة أسوأ السيناريوهات المطلوب من MGR-003.');
  }

  return {
    cleared: reasons.length === 0,
    reasons,
    details: {
      mgr003Halted: profile.halted === 1,
      emp011Halted: emp011Halt.halted,
      stressSimId: stressSim?.id ?? null,
      stressPassed: stressSim?.passed ?? false,
    },
  };
}

export function checkMgr004AndEmp014PromotionClearance(): GovernanceClearanceResult {
  const reasons: string[] = [];

  try {
    ensureEmp014Database();
  } catch {
    // non-fatal
  }

  const integrity = detectInstitutionalIntegrityAnomalies();
  const criticalAnomalies = integrity.anomalies.filter((a) => a.severity === 'CRITICAL');
  if (!integrity.auditChainValid) {
    reasons.push('انقطاع سلامة سلسلة التجزئة SHA-256 في audit_logs.');
  }
  if (criticalAnomalies.length > 0) {
    reasons.push(`شذوذات نزاهة حرجة MGR-004: ${criticalAnomalies.map((a) => a.detail).join(' | ')}`);
  }

  const openCriticalLegacy = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL', 'HIGH')`)
      .get() as { cnt: number }
  ).cnt;
  if (openCriticalLegacy > 0) {
    reasons.push(`توجد ${openCriticalLegacy} مخالفة حرجة/عالية مفتوحة في audit_findings.`);
  }

  const openCriticalMgr4 = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM mgr4_findings WHERE severity IN ('CRITICAL', 'HIGH') AND closure_status != 'VERIFIED_FIXED'`
      )
      .get() as { cnt: number }
  ).cnt;
  if (openCriticalMgr4 > 0) {
    reasons.push(`توجد ${openCriticalMgr4} مخالفة حرجة/عالية غير مغلقة في mgr4_findings.`);
  }

  const emp014Blockers = listAuditFindings().filter(
    (f) =>
      (f.severity === 'CRITICAL' || f.severity === 'HIGH') &&
      !['CLOSED', 'VERIFIED_FIXED', 'RESOLVED'].includes(String(f.status).toUpperCase())
  );
  if (emp014Blockers.length > 0) {
    reasons.push(`EMP-014 رصد ${emp014Blockers.length} مخالفة حرجة/عالية مفتوحة (${emp014Blockers[0].findingId}).`);
  }

  return {
    cleared: reasons.length === 0,
    reasons,
    details: {
      auditChainValid: integrity.auditChainValid,
      criticalAnomalies: criticalAnomalies.length,
      openCriticalLegacy,
      openCriticalMgr4,
      emp014Blockers: emp014Blockers.length,
    },
  };
}

export function promoteOrRollbackMindWeights(
  mindId: LearningMindId,
  candidateVersionId: string,
  actorId = 'AUTONOMOUS_PROMOTION_GATE'
): PromotionOrRollbackResult {
  const safeMind = assertLearningMindId(mindId);
  if (safeMind === 'EMP-005') {
    assertEmp005ZeroExecutionAuthority('PROMOTE_RESEARCH_WEIGHTS');
  }
  ensureMindLearningBaselines();

  const candidate = getWeightVersionById(candidateVersionId);
  if (!candidate || candidate.mindId !== safeMind) {
    return {
      action: 'BLOCKED',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: null,
      blockedBy: ['STATUS_GATE'],
      reasons: [`الإصدار (${candidateVersionId}) غير موجود لوحدة ${safeMind}.`],
    };
  }

  const blockedBy: PromotionBlockedByCode[] = [];
  const reasons: string[] = [];

  const activeVersion = getActiveWeightVersion(safeMind);
  // Candidate-scoped evidence ONLY (old history on previous versions NEVER qualifies a new candidate)
  const evaluationCount = countRewardEvaluationsForMind(safeMind, candidate.id, 'SHADOW');
  const shadowComparisonCount = countShadowComparisonsForMind(safeMind, candidate.id);
  const verifiedEvaluationCount = countVerifiedRewardEvaluationsForMind(safeMind, candidate.id, 'SHADOW');
  const verifiedShadowComparisonCount = countVerifiedShadowComparisonsForMind(
    safeMind,
    candidate.id,
    activeVersion?.id ?? null
  );
  const sampleCounts = {
    evaluations: verifiedEvaluationCount,
    rawEvaluations: evaluationCount,
    minEvaluations: MIN_EVALUATIONS_FOR_PROMOTION,
    shadowComparisons: verifiedShadowComparisonCount,
    rawShadowComparisons: shadowComparisonCount,
    minShadowComparisons: MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
  };

  if (
    evaluationCount < MIN_EVALUATIONS_FOR_PROMOTION ||
    shadowComparisonCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION
  ) {
    blockedBy.push('SAMPLE_SIZE_GATE');
    reasons.push(
      `حجم عينة المرشح (${candidate.id}) غير كافٍ للترقية (${evaluationCount}/${MIN_EVALUATIONS_FOR_PROMOTION} تقييم، و${shadowComparisonCount}/${MIN_SHADOW_COMPARISONS_FOR_PROMOTION} مقارنة ظل خاصة بالمرشح).`
    );
  }

  // HARD PROVENANCE GATE: strictly require verified real evidence (never SYNTHETIC, UNKNOWN, or INSUFFICIENT_EVIDENCE)
  if (
    verifiedEvaluationCount < MIN_EVALUATIONS_FOR_PROMOTION ||
    verifiedShadowComparisonCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION
  ) {
    if (!blockedBy.includes('PROVENANCE_GATE')) blockedBy.push('PROVENANCE_GATE');
    reasons.push(
      `PROVENANCE_GATE: الأدلة الحقيقية الموثقة غير كافية (${verifiedEvaluationCount}/${MIN_EVALUATIONS_FOR_PROMOTION} تقييم موثق، ${verifiedShadowComparisonCount}/${MIN_SHADOW_COMPARISONS_FOR_PROMOTION} مقارنة ظل موثقة مطابقة للإصدار النشط).`
    );
  }

  if (candidate.status !== 'STRESS_PASSED') {
    blockedBy.push('STRESS_GATE');
    reasons.push(`يجب أن تكون حالة المرشح STRESS_PASSED قبل الترقية (الحالة الحالية: ${candidate.status}).`);
  }

  const stressSim = candidate.lastStressSimId ? getStressSimulationById(candidate.lastStressSimId) : null;
  if (!stressSim || !stressSim.passed) {
    if (!blockedBy.includes('STRESS_GATE')) blockedBy.push('STRESS_GATE');
    reasons.push('لا يوجد سجل اختبار ضغط ناجح مرتبط بهذا الإصدار.');
  } else {
    const isSyntheticStress =
      stressSim.provenance === 'SYNTHETIC_SCENARIO' ||
      stressSim.provenance === 'BLOCK_BOOTSTRAP_MC' ||
      stressSim.evidenceProvenance === 'SYNTHETIC';
    const stressProvGate = evaluateEvidenceGate({
      stage: 'PROMOTION',
      evidenceProvenance: isSyntheticStress ? 'SYNTHETIC' : stressSim.evidenceProvenance,
      datasetId: stressSim.datasetId,
      candleSource: stressSim.candleSource,
      evidenceHash: stressSim.evidenceHash,
    });
    if (!stressProvGate.allowed) {
      if (!blockedBy.includes('PROVENANCE_GATE')) blockedBy.push('PROVENANCE_GATE');
      reasons.push(
        `PROVENANCE_GATE_STRESS: اختبار الضغط (${stressSim.provenance}/${stressSim.evidenceProvenance ?? 'UNKNOWN'}) غير مؤهل لإثبات الترقية — مسموح فقط باختبار السلامة الاصطناعي أو يتطلب إعادة تاريخية موثقة.`
      );
    }
  }

  // Drift gate: block promotion if mind is in degraded/paused/rollback drift state
  const latestDrift = listDriftEvents(safeMind, 1)[0];
  const driftState = latestDrift?.driftState ?? candidate.driftState;
  if (
    driftState === 'DEGRADED_PAUSE_LEARNING' ||
    driftState === 'AUTO_ROLLBACK' ||
    driftState === 'GOVERNANCE_BLOCKED' ||
    driftState === 'VALIDATION_REQUIRED'
  ) {
    blockedBy.push('DRIFT_GATE');
    reasons.push(`بوابة الانجراف تمنع الترقية في الحالة (${driftState}).`);
  }

  // Scientific & Statistical Validation Gate (re-run if candidate has no run yet OR gained new evidence since last run)
  let validationRun: MindValidationRunRecord | null = candidate.validationRunId
    ? getValidationRunById(candidate.validationRunId)
    : listValidationRuns(safeMind, candidate.id, 1)[0] ?? null;
  const validationStale =
    validationRun &&
    (validationRun.sampleSize !== verifiedEvaluationCount ||
      validationRun.pairedCount !== verifiedShadowComparisonCount);
  if ((!validationRun || validationStale) && candidate.status !== 'REJECTED') {
    validationRun = runCandidateStatisticalValidation(safeMind, candidate.id, {
      minSample: MIN_EVALUATIONS_FOR_PROMOTION,
      minPaired: MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
      persistStatusTransition: false,
    });
  }
  if (!validationRun || !validationRun.passed) {
    blockedBy.push('STATISTICAL_GATE');
    const valFails = Array.isArray(validationRun?.details?.failureReasons)
      ? (validationRun!.details.failureReasons as string[])
      : ['فشل أو غياب التحقق الإحصائي المستقل للمرشح.'];
    reasons.push(...valFails);
  } else {
    const valProvGate = evaluateEvidenceGate({
      stage: 'PROMOTION',
      evidenceProvenance: validationRun.evidenceProvenance,
      datasetId: validationRun.datasetId,
      candleSource: validationRun.candleSource,
      evidenceHash: validationRun.evidenceHash,
    });
    if (!valProvGate.allowed) {
      if (!blockedBy.includes('PROVENANCE_GATE')) blockedBy.push('PROVENANCE_GATE');
      reasons.push(`PROVENANCE_GATE_VALIDATION: ${valProvGate.reason}`);
    }
  }

  // Independent Challenger Review Gate (re-run if missing or previously NEEDS_EVIDENCE before sample completed)
  let challengerReview: MindChallengerReviewRecord | null =
    listChallengerReviews(safeMind, candidate.id, 1)[0] ?? null;
  const challengerStale =
    challengerReview &&
    (challengerReview.verdict === 'NEEDS_EVIDENCE' ||
      Number(challengerReview.details?.evalsCount ?? -1) !== verifiedEvaluationCount);
  if ((!challengerReview || challengerStale) && validationRun?.passed && candidate.status !== 'REJECTED') {
    challengerReview = runIndependentChallengerReview(safeMind, candidate.id, {
      persistStatusTransition: false,
    });
  }
  if (!challengerReview || challengerReview.verdict !== 'PASSED') {
    blockedBy.push('CHALLENGER_GATE');
    const chReasons =
      challengerReview?.riskFlags?.length
        ? challengerReview.riskFlags
        : ['فشل أو غياب مراجعة Challenger المستقلة للمرشح.'];
    reasons.push(...chReasons);
  } else {
    const chProvGate = evaluateEvidenceGate({
      stage: 'PROMOTION',
      evidenceProvenance: challengerReview.evidenceProvenance,
      datasetId: challengerReview.datasetId,
      candleSource: challengerReview.candleSource,
      evidenceHash: challengerReview.evidenceHash,
    });
    if (!chProvGate.allowed) {
      if (!blockedBy.includes('PROVENANCE_GATE')) blockedBy.push('PROVENANCE_GATE');
      reasons.push(`PROVENANCE_GATE_CHALLENGER: ${chProvGate.reason}`);
    }
  }

  const mgr003Clearance = checkMgr003AndEmp011PromotionClearance(safeMind, candidate.weights, stressSim);
  if (!mgr003Clearance.cleared) {
    blockedBy.push('MGR-003/EMP-011');
    reasons.push(...mgr003Clearance.reasons);
  }

  const mgr004Clearance = checkMgr004AndEmp014PromotionClearance();
  if (!mgr004Clearance.cleared) {
    blockedBy.push('MGR-004/EMP-014');
    reasons.push(...mgr004Clearance.reasons);
  }

  // Verify SHA-256 hash integrity before activation
  const expectedHash = computeWeightVersionHash({
    mindId: safeMind,
    versionNumber: candidate.versionNumber,
    parentVersionId: candidate.parentVersionId,
    weights: candidate.weights,
    bounds: candidate.bounds,
  });
  const shaHashMismatch = candidate.sha256Hash !== expectedHash;
  if (shaHashMismatch) {
    blockedBy.push('MGR-004/EMP-014');
    reasons.push('فشل التحقق من بصمة SHA-256 لإصدار الأوزان المرشح.');
  }

  if (blockedBy.length > 0) {
    const sampleComplete =
      evaluationCount >= MIN_EVALUATIONS_FOR_PROMOTION &&
      shadowComparisonCount >= MIN_SHADOW_COMPARISONS_FOR_PROMOTION;
    const substantiveCandidateFailure =
      blockedBy.includes('STATISTICAL_GATE') ||
      blockedBy.includes('CHALLENGER_GATE') ||
      blockedBy.includes('STRESS_GATE') ||
      shaHashMismatch;

    let finalCandidateRecord = candidate;
    let rejected = false;

    if (
      sampleComplete &&
      substantiveCandidateFailure &&
      (candidate.status === 'SHADOW' || candidate.status === 'STRESS_PASSED')
    ) {
      finalCandidateRecord =
        updateWeightVersionStatus({
          id: candidate.id,
          status: 'REJECTED',
          lifecycleState: 'REJECTED',
          isFrozen: false,
          validationRunId: validationRun?.id ?? candidate.validationRunId,
          challengerRunId: challengerReview?.id ?? candidate.challengerRunId,
          challengerVerdict: challengerReview?.verdict ?? candidate.challengerVerdict,
          changeReason: `${candidate.changeReason} | رُفض المرشح بعد استيفاء العينة (${blockedBy.join(', ')})`,
        }) || candidate;
      rejected = true;
      invalidateMindWeightsCache();
    } else if (
      sampleComplete &&
      !substantiveCandidateFailure &&
      (blockedBy.includes('MGR-003/EMP-011') || blockedBy.includes('MGR-004/EMP-014')) &&
      candidate.lifecycleState !== 'GOVERNANCE_BLOCKED'
    ) {
      finalCandidateRecord =
        updateWeightVersionStatus({
          id: candidate.id,
          status: candidate.status,
          lifecycleState: 'GOVERNANCE_BLOCKED',
          validationRunId: validationRun?.id ?? candidate.validationRunId,
          challengerRunId: challengerReview?.id ?? candidate.challengerRunId,
          challengerVerdict: challengerReview?.verdict ?? candidate.challengerVerdict,
        }) || candidate;
    } else if (
      blockedBy.includes('DRIFT_GATE') &&
      (driftState === 'DEGRADED_PAUSE_LEARNING' || driftState === 'AUTO_ROLLBACK') &&
      candidate.lifecycleState !== 'PAUSED'
    ) {
      finalCandidateRecord =
        updateWeightVersionStatus({
          id: candidate.id,
          status: candidate.status,
          lifecycleState: 'PAUSED',
          driftState,
        }) || candidate;
    }

    appendAuditLog(
      actorId,
      'GOVERNANCE_GATE',
      rejected ? 'MIND_WEIGHT_CANDIDATE_REJECTED' : 'MIND_WEIGHT_PROMOTION_BLOCKED',
      'MIND_LEARNING',
      candidate.id,
      {
        mindId: safeMind,
        candidateVersionNumber: candidate.versionNumber,
        blockedBy,
        rejected,
        reasons,
        sampleCounts,
        validationRunId: validationRun?.id ?? null,
        challengerRunId: challengerReview?.id ?? null,
      }
    );
    return {
      action: 'BLOCKED',
      promoted: false,
      rejected,
      rolledBack: false,
      mindId: safeMind,
      version: finalCandidateRecord,
      blockedBy,
      reasons,
      sampleCounts,
      validationRun,
      challengerReview,
      mgr003Clearance,
      mgr004Clearance,
    };
  }

  const promotedAt = new Date().toISOString();
  const promotedVersion = promoteWeightVersionTransactional({
    mindId: safeMind,
    candidateVersionId: candidate.id,
    validationRunId: validationRun?.id ?? null,
    challengerRunId: challengerReview?.id ?? null,
    challengerVerdict: challengerReview?.verdict ?? null,
    mgr003Cleared: true,
    mgr004Cleared: true,
    promotedBy: actorId,
    promotedAt,
  });

  invalidateMindWeightsCache();

  appendAuditLog(actorId, 'GOVERNANCE_GATE', 'MIND_WEIGHT_PROMOTED', 'MIND_LEARNING', promotedVersion.id, {
    mindId: safeMind,
    versionNumber: promotedVersion.versionNumber,
    parentVersionId: promotedVersion.parentVersionId,
    sha256Hash: promotedVersion.sha256Hash,
    stressSimId: stressSim?.id,
    validationRunId: validationRun?.id ?? null,
    challengerRunId: challengerReview?.id ?? null,
    sampleCounts,
  });
  addSystemEvent(
    'MIND_LEARNING',
    'INFO',
    `ترقية أوزان ${safeMind} إلى v${promotedVersion.versionNumber}`,
    `تم اعتماد الأوزان بعد استيفاء عينة المرشح والتحقق الإحصائي ومراجعة Challenger واختبار الضغط وموافقة MGR-003/EMP-011 و MGR-004/EMP-014.`,
    actorId
  );
  console.log(
    `[MindLearning] PROMOTED: ${safeMind} -> v${promotedVersion.versionNumber} (${promotedVersion.id}) by ${actorId}`
  );

  return {
    action: 'PROMOTED',
    promoted: true,
    rolledBack: false,
    mindId: safeMind,
    version: promotedVersion,
    blockedBy: [],
    reasons: [],
    sampleCounts,
    validationRun,
    challengerReview,
    mgr003Clearance,
    mgr004Clearance,
  };
}

export function evaluateAndPromoteEligibleShadowMinds(
  actorId = 'AUTONOMOUS_PROMOTION_GATE'
): BatchShadowPromotionEvaluationResult {
  ensureMindLearningBaselines();
  const evaluatedAt = new Date().toISOString();
  const results: MindPromotionEvaluationItem[] = [];
  let promotedCount = 0;

  for (const mindId of ALLOWED_LEARNING_MINDS) {
    const active = getActiveWeightVersion(mindId);
    const candidate = getLatestShadowWeightVersion(mindId);

    // Pause / governance halt check: mark frozen candidate explicitly PAUSED / GOVERNANCE_BLOCKED so it stops accepting noisy cycles
    const latestDrift = listDriftEvents(mindId, 1)[0];
    const driftState = latestDrift?.driftState ?? candidate?.driftState ?? active?.driftState ?? 'NORMAL';
    if (
      driftState === 'DEGRADED_PAUSE_LEARNING' ||
      driftState === 'AUTO_ROLLBACK' ||
      driftState === 'GOVERNANCE_BLOCKED'
    ) {
      if (candidate) {
        const pausedLifecycle = driftState === 'GOVERNANCE_BLOCKED' ? 'GOVERNANCE_BLOCKED' : 'PAUSED';
        if (candidate.lifecycleState !== pausedLifecycle || candidate.driftState !== driftState) {
          updateWeightVersionStatus({
            id: candidate.id,
            status: candidate.status,
            lifecycleState: pausedLifecycle,
            driftState,
          });
        }
      }
      continue;
    }

    if (!candidate || (active && candidate.versionNumber <= active.versionNumber)) {
      if (countPendingDeltas(mindId, 'PENDING') > 0) {
        try {
          materializeNextShadowCandidateFromPendingQueue(mindId, actorId);
        } catch (err) {
          recordLearningHookFailure(`mindShadowLearningEngine.materializePending.${mindId}`, err);
        }
      }
      continue;
    }

    if (candidate.lifecycleState === 'PAUSED' || candidate.lifecycleState === 'GOVERNANCE_BLOCKED') {
      // Check whether transient governance block cleared automatically while remaining conservative on drift PAUSED
      if (candidate.lifecycleState === 'GOVERNANCE_BLOCKED') {
        const promotionResult = promoteOrRollbackMindWeights(mindId, candidate.id, actorId);
        if (promotionResult.promoted) {
          promotedCount++;
        }
        results.push({
          mindId,
          activeVersionNumber: active?.versionNumber ?? null,
          candidateVersionId: candidate.id,
          candidateVersionNumber: candidate.versionNumber,
          evaluationCount: countRewardEvaluationsForMind(mindId, candidate.id, 'SHADOW'),
          shadowComparisonCount: countShadowComparisonsForMind(mindId, candidate.id),
          stressPassed: candidate.status === 'STRESS_PASSED',
          outcome: promotionResult.promoted ? 'PROMOTED' : 'BLOCKED',
          promotionResult,
          reason: promotionResult.promoted
            ? `تمت الترقية بعد زوال الحظر إلى v${promotionResult.version?.versionNumber ?? candidate.versionNumber}`
            : promotionResult.reasons.join(' | '),
          nextCandidateVersionId: null,
          nextCandidateVersionNumber: null,
          appliedPendingDeltasCount: 0,
        });
      }
      continue;
    }

    // Candidate-scoped evidence check ONLY (Candidate remains frozen until 15/10 are accumulated)
    const evaluationCount = countRewardEvaluationsForMind(mindId, candidate.id, 'SHADOW');
    const shadowComparisonCount = countShadowComparisonsForMind(mindId, candidate.id);
    if (
      evaluationCount < MIN_EVALUATIONS_FOR_PROMOTION ||
      shadowComparisonCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION
    ) {
      continue;
    }

    let stressPassed = candidate.status === 'STRESS_PASSED';
    let stressReason = '';
    if (candidate.status === 'SHADOW') {
      const stressRes = runWorstCaseStressForCandidate(mindId, candidate.id);
      stressPassed = stressRes.passed;
      stressReason = stressRes.reasons.join(' | ');
    }

    if (!stressPassed) {
      const nextFromQueue = materializeNextShadowCandidateFromPendingQueue(mindId, actorId);
      results.push({
        mindId,
        activeVersionNumber: active?.versionNumber ?? null,
        candidateVersionId: candidate.id,
        candidateVersionNumber: candidate.versionNumber,
        evaluationCount,
        shadowComparisonCount,
        stressPassed: false,
        outcome: 'STRESS_FAILED',
        promotionResult: null,
        reason: stressReason || 'فشل اختبار الضغط لنسخة الظل المرشحة.',
        nextCandidateVersionId: nextFromQueue.version?.id ?? null,
        nextCandidateVersionNumber: nextFromQueue.version?.versionNumber ?? null,
        appliedPendingDeltasCount: nextFromQueue.appliedCount,
      });
      continue;
    }

    const promotionResult = promoteOrRollbackMindWeights(mindId, candidate.id, actorId);
    if (promotionResult.promoted) {
      promotedCount++;
    }

    let nextFromQueue: ReturnType<typeof materializeNextShadowCandidateFromPendingQueue> | null = null;
    if (promotionResult.promoted || promotionResult.rejected) {
      nextFromQueue = materializeNextShadowCandidateFromPendingQueue(mindId, actorId);
    }

    results.push({
      mindId,
      activeVersionNumber: active?.versionNumber ?? null,
      candidateVersionId: candidate.id,
      candidateVersionNumber: candidate.versionNumber,
      evaluationCount,
      shadowComparisonCount,
      stressPassed: true,
      outcome: promotionResult.promoted ? 'PROMOTED' : 'BLOCKED',
      promotionResult,
      reason: promotionResult.promoted
        ? `تمت الترقية إلى v${promotionResult.version?.versionNumber ?? candidate.versionNumber}`
        : promotionResult.reasons.join(' | '),
      nextCandidateVersionId: nextFromQueue?.version?.id ?? null,
      nextCandidateVersionNumber: nextFromQueue?.version?.versionNumber ?? null,
      appliedPendingDeltasCount: nextFromQueue?.appliedCount ?? 0,
    });
  }

  return {
    evaluatedAt,
    actorId,
    evaluated: results.length,
    promotedCount,
    results,
  };
}

export function rollbackMindWeights(
  mindId: LearningMindId,
  reason: string,
  actorId = 'AUTO_ROLLBACK_GUARD'
): PromotionOrRollbackResult {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const currentActive = getActiveWeightVersion(safeMind);
  if (!currentActive) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: null,
      blockedBy: [],
      reasons: [`لا يوجد إصدار نشط لوحدة ${safeMind}.`],
    };
  }

  if (currentActive.versionNumber <= 1) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: ['ALREADY_AT_BASELINE_V1: الإصدار الحالي هو خط الأساس الأولي v1 ولا يمكن التراجع أدنى منه.'],
    };
  }

  const allVersions = listWeightVersions(safeMind, 50);
  let target = currentActive.parentVersionId ? getWeightVersionById(currentActive.parentVersionId) : null;
  if (!target || target.id === currentActive.id || target.status === 'REJECTED') {
    target =
      allVersions.find(
        (v) =>
          v.id !== currentActive.id &&
          v.versionNumber < currentActive.versionNumber &&
          (v.status === 'ARCHIVED' || v.versionNumber === 1)
      ) ||
      allVersions.find((v) => v.versionNumber === 1) ||
      null;
  }

  if (!target) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: ['لم يتم العثور على إصدار أب آمن للاستعادة.'],
    };
  }

  const nowIso = new Date().toISOString();
  const restored = rollbackWeightVersionTransactional({
    mindId: safeMind,
    currentActiveVersionId: currentActive.id,
    targetVersionId: target.id,
    reason,
    actorId,
    nowIso,
  });

  invalidateMindWeightsCache();

  appendAuditLog(actorId, 'AUTO_ROLLBACK', 'MIND_WEIGHT_ROLLED_BACK', 'MIND_LEARNING', restored.id, {
    mindId: safeMind,
    rolledBackFromVersion: currentActive.versionNumber,
    rolledBackFromId: currentActive.id,
    restoredToVersion: restored.versionNumber,
    restoredToId: restored.id,
    reason,
  });
  addSystemEvent(
    'MIND_LEARNING',
    'WARNING',
    `تراجع فوري لأوزان ${safeMind} من v${currentActive.versionNumber} إلى v${restored.versionNumber}`,
    reason,
    actorId
  );
  console.warn(
    `[MindLearning] ROLLBACK: ${safeMind} v${currentActive.versionNumber} -> v${restored.versionNumber} by ${actorId} | ${reason}`
  );

  return {
    action: 'ROLLED_BACK',
    promoted: false,
    rolledBack: true,
    mindId: safeMind,
    version: restored,
    blockedBy: [],
    reasons: [reason],
  };
}

export function checkAndTriggerAutoRollback(
  mindId: LearningMindId,
  consecutivePenaltyThreshold = 3
): PromotionOrRollbackResult {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const currentActive = getActiveWeightVersion(safeMind);
  if (!currentActive || currentActive.versionNumber <= 1) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: [],
    };
  }

  const threshold = Math.max(2, Math.floor(consecutivePenaltyThreshold));
  const recent = listActiveVersionEvaluationsForMind(safeMind, currentActive.id, threshold);
  if (recent.length < threshold) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: [],
    };
  }

  const allNegative = recent.every((r) => r.netScore < 0);
  if (!allNegative) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: [],
    };
  }

  return rollbackMindWeights(
    safeMind,
    `تراجع تلقائي: تسجيل ${threshold} تقييمات متتالية سالبة الصافي على الإصدار النشط v${currentActive.versionNumber}.`,
    'AUTO_ROLLBACK_GUARD'
  );
}

export function persistCandidateFreezeForMind(mindId?: LearningMindId): Array<{
  mindId: LearningMindId;
  candidateId: string | null;
  wasFrozen: boolean;
  persistedNow: boolean;
}> {
  ensureMindLearningBaselines();
  const targets = mindId ? [assertLearningMindId(mindId)] : [...ALLOWED_LEARNING_MINDS];
  const out: Array<{ mindId: LearningMindId; candidateId: string | null; wasFrozen: boolean; persistedNow: boolean }> = [];

  for (const id of targets) {
    const active = getActiveWeightVersion(id);
    const latestShadow = getLatestShadowWeightVersion(id);
    const candidate = active && latestShadow && latestShadow.versionNumber > active.versionNumber ? latestShadow : null;
    if (!candidate) {
      out.push({ mindId: id, candidateId: null, wasFrozen: false, persistedNow: false });
      continue;
    }
    if (candidate.isFrozen) {
      out.push({ mindId: id, candidateId: candidate.id, wasFrozen: true, persistedNow: false });
      continue;
    }
    const freezeTs = candidate.frozenAt ?? new Date().toISOString();
    updateWeightVersionStatus({
      id: candidate.id,
      status: candidate.status,
      lifecycleState: candidate.lifecycleState,
      isFrozen: true,
      frozenAt: freezeTs,
    });
    out.push({ mindId: id, candidateId: candidate.id, wasFrozen: false, persistedNow: true });
  }
  return out;
}

export function auditHistoricalLearningIntegrity() {
  ensureMindLearningSqliteSchema();
  const pendingOutboxCount = (() => {
    try {
      return (
        db.prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_sync_outbox WHERE status = 'PENDING'`).get() as {
          cnt: number;
        }
      ).cnt;
    } catch {
      return 0;
    }
  })();

  const perMind = ALLOWED_LEARNING_MINDS.map((mindId) => {
    const versions = listWeightVersions(mindId, 200);
    const active = getActiveWeightVersion(mindId);
    const historicalUnverifiedPromotions = versions.filter(
      (v) => v.versionNumber > 1 && (v.status === 'ACTIVE' || v.status === 'ARCHIVED') && (!v.validationRunId || !v.challengerRunId)
    ).length;
    const unfrozenCount = versions.filter((v) => !v.isFrozen).length;
    const activeUnverified = Boolean(
      active && active.versionNumber > 1 && (!active.validationRunId || !active.challengerRunId)
    );
    const stressSims = listStressSimulations(mindId, undefined, 200);
    const syntheticStress = stressSims.filter((s) => s.provenance === 'SYNTHETIC_SCENARIO').length;
    const historicalStress = stressSims.filter((s) => s.provenance === 'HISTORICAL_REPLAY').length;
    const bootstrapStress = stressSims.filter((s) => s.provenance === 'BLOCK_BOOTSTRAP_MC').length;
    return {
      mindId,
      activeVersionNumber: active?.versionNumber ?? 1,
      activeUnverified,
      historicalUnverifiedPromotions,
      unfrozenVersionsCount: unfrozenCount,
      syntheticStress,
      historicalStress,
      bootstrapStress,
    };
  });

  return {
    architectureType: 'BOUNDED_RULE_BASED_HEURISTIC_ADJUSTMENT',
    isDeepLearning: false,
    pendingOutboxCount,
    totalHistoricalUnverifiedPromotions: perMind.reduce((s, m) => s + m.historicalUnverifiedPromotions, 0),
    perMind,
  };
}

export function resumePausedOrBlockedCandidate(
  mindId: LearningMindId,
  actorId = 'GOVERNANCE_OPERATOR',
  reason = 'استئناف صريح للمرشح المعلق بعد التحقق من الجاهزية'
): {
  resumed: boolean;
  mindId: LearningMindId;
  candidate: MindWeightVersionRecord | null;
  reason: string;
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const mgr004 = checkMgr004AndEmp014PromotionClearance();
  if (!mgr004.cleared) {
    return {
      resumed: false,
      mindId: safeMind,
      candidate: getLatestShadowWeightVersion(safeMind),
      reason: `MGR004_NOT_CLEARED: ${mgr004.reasons.join(' | ')}`,
    };
  }

  const profile = getRiskProfile();
  const emp011 = getActiveEmergencyHalt();
  if (profile.halted === 1 || emp011.halted) {
    return {
      resumed: false,
      mindId: safeMind,
      candidate: getLatestShadowWeightVersion(safeMind),
      reason: `MGR003_EMERGENCY_HALT_ACTIVE: ${profile.halt_reason || emp011.protectionLevel}`,
    };
  }

  const active = getActiveWeightVersion(safeMind);
  const candidate = getLatestShadowWeightVersion(safeMind);

  insertDriftEvent({
    id: generateLearningRecordId(`MDR-${safeMind}`),
    mindId: safeMind,
    driftState: 'NORMAL',
    psiScore: 0,
    ksStat: 0,
    rewardDriftZ: 0,
    calibrationDecay: 0,
    dataQualityScore: 1,
    actionTaken: 'MANUAL_OR_GOVERNANCE_RESUME',
    details: { actorId, reason, driftCause: 'RESUMED_NOMINAL' },
    createdAt: new Date().toISOString(),
  });

  if (active && active.driftState !== 'NORMAL') {
    updateWeightVersionStatus({
      id: active.id,
      status: active.status,
      lifecycleState: active.lifecycleState,
      driftState: 'NORMAL',
    });
  }

  let updatedCandidate = candidate;
  if (candidate && (candidate.status === 'SHADOW' || candidate.status === 'STRESS_PASSED')) {
    const restoredLifecycle = candidate.status === 'STRESS_PASSED' ? 'PENDING_STATISTICAL_VALIDATION' : 'SHADOW';
    updatedCandidate =
      updateWeightVersionStatus({
        id: candidate.id,
        status: candidate.status,
        lifecycleState: restoredLifecycle,
        driftState: 'NORMAL',
        changeReason: `${candidate.changeReason} | ${reason}`,
      }) || candidate;
  }

  invalidateMindWeightsCache();
  appendAuditLog(actorId, 'MIND_LEARNING_CONTROL', 'CANDIDATE_RESUMED', 'MIND_LEARNING', updatedCandidate?.id ?? active?.id ?? safeMind, {
    mindId: safeMind,
    actorId,
    reason,
  });

  return {
    resumed: true,
    mindId: safeMind,
    candidate: updatedCandidate,
    reason: 'RESUMED_TO_ACTIVE_EVALUATION',
  };
}

export function getMindLearningOverview(mindId?: LearningMindId) {
  ensureMindLearningBaselines();
  const targets = mindId ? [assertLearningMindId(mindId)] : [...ALLOWED_LEARNING_MINDS];

  return targets.map((id) => {
    const active = getActiveMindWeights(id);
    const shadow = getShadowMindWeights(id);
    const versions = listWeightVersions(id, 15);
    const evaluations = listRewardEvaluations(id, 15);
    const stressSimulations = listStressSimulations(id, undefined, 30);
    const comparisons = listShadowComparisons(id, 40);
    const validationRuns = listValidationRuns(id, shadow.isShadowCandidate ? shadow.version.id : undefined, 5);
    const challengerReviews = listChallengerReviews(id, shadow.isShadowCandidate ? shadow.version.id : undefined, 5);
    const driftEvents = listDriftEvents(id, 5);
    const memoryRecords = listMindLearningMemory(id);

    const candidateShadowEvaluationsCount = shadow.isShadowCandidate
      ? countRewardEvaluationsForMind(id, shadow.version.id, 'SHADOW')
      : 0;
    const candidateShadowComparisonsCount = shadow.isShadowCandidate
      ? countShadowComparisonsForMind(id, shadow.version.id)
      : 0;
    const pendingDeltas = listPendingDeltas(id, 'PENDING', 50);

    const allVersions = listWeightVersions(id, 100);
    const historicalUnverifiedPromotionsCount = allVersions.filter(
      (v) => v.versionNumber > 1 && (v.status === 'ACTIVE' || v.status === 'ARCHIVED') && (!v.validationRunId || !v.challengerRunId)
    ).length;
    const historicalUnverifiedPromotion = Boolean(
      active.version.versionNumber > 1 && (!active.version.validationRunId || !active.version.challengerRunId)
    );

    const syntheticStress = stressSimulations.filter((s) => s.provenance === 'SYNTHETIC_SCENARIO').length;
    const historicalStress = stressSimulations.filter((s) => s.provenance === 'HISTORICAL_REPLAY').length;
    const bootstrapMcStress = stressSimulations.filter((s) => s.provenance === 'BLOCK_BOOTSTRAP_MC').length;

    const shadowDirectionDivergenceCount = comparisons.filter(
      (c) => c.activeDecision !== c.shadowDecision
    ).length;
    const unresolvedShadowComparisonsCount = countUnresolvedShadowComparisonsForMind(id);

    const stressEvidenceTier: 'REAL_HISTORICAL_PRESENT' | 'BOOTSTRAP_ONLY' | 'SYNTHETIC_ONLY' | 'NONE' =
      historicalStress > 0
        ? 'REAL_HISTORICAL_PRESENT'
        : bootstrapMcStress > 0
          ? 'BOOTSTRAP_ONLY'
          : syntheticStress > 0
            ? 'SYNTHETIC_ONLY'
            : 'NONE';
    const syntheticOnlyStress = stressSimulations.length > 0 && historicalStress === 0 && bootstrapMcStress === 0;
    const latestVal = validationRuns[0] ?? null;
    const brierEceAvailable = Boolean(
      latestVal && latestVal.brierScore !== null && latestVal.ece !== null
    );
    const validationStatusReason = latestVal
      ? latestVal.passed
        ? 'VALIDATED'
        : String(latestVal.details?.statisticalStatus || '') === 'TIE_OR_ZERO_VARIANCE'
          ? 'TIE_OR_ZERO_VARIANCE_NOT_APPLICABLE'
          : String(latestVal.details?.statisticalStatus || '') === 'INSUFFICIENT_SAMPLE'
            ? 'INSUFFICIENT_SAMPLE_NOT_APPLICABLE'
            : 'VALIDATION_FAILED'
      : 'NO_VALIDATION_RUN_YET_REQUIRES_CANDIDATE_EVIDENCE';

    const latestDrift = driftEvents[0] ?? null;
    const driftState = latestDrift?.driftState ?? active.version.driftState ?? 'NORMAL';
    const driftMonitoringStatus = latestDrift
      ? String(
          latestDrift.details?.monitoringStatus ||
            (latestDrift.actionTaken?.includes('INSUFFICIENT_') || latestDrift.psiScore === null
              ? 'INSUFFICIENT_HISTORY'
              : latestDrift.details?.failClosed
                ? 'DATA_QUALITY_FAILURE'
                : driftState === 'NORMAL'
                  ? 'NORMAL'
                  : 'DRIFT_DETECTED')
        )
      : 'INSUFFICIENT_HISTORY';
    const driftCause = String(latestDrift?.details?.driftCause ?? (latestDrift ? 'UNKNOWN' : 'INSUFFICIENT_HISTORY'));

    const verifiedCandidateEvaluationsCount = shadow.isShadowCandidate
      ? countVerifiedRewardEvaluationsForMind(id, shadow.version.id, 'SHADOW')
      : 0;
    const verifiedCandidateComparisonsCount = shadow.isShadowCandidate
      ? countVerifiedShadowComparisonsForMind(id, shadow.version.id, active.version.id)
      : 0;
    const latestStressSim =
      shadow.isShadowCandidate && shadow.version.lastStressSimId
        ? getStressSimulationById(shadow.version.lastStressSimId)
        : null;
    const stressEvidenceVerified = Boolean(
      latestStressSim &&
        latestStressSim.provenance !== 'SYNTHETIC_SCENARIO' &&
        latestStressSim.provenance !== 'BLOCK_BOOTSTRAP_MC' &&
        evaluateEvidenceGate({
          stage: 'PROMOTION',
          evidenceProvenance: latestStressSim.evidenceProvenance,
          datasetId: latestStressSim.datasetId,
          candleSource: latestStressSim.candleSource,
          evidenceHash: latestStressSim.evidenceHash,
        }).allowed
    );

    const promotionBlockers: string[] = [];
    if (!shadow.isShadowCandidate) {
      promotionBlockers.push('NO_ACTIVE_SHADOW_CANDIDATE');
    } else {
      if (shadow.version.lifecycleState === 'PAUSED') promotionBlockers.push('CANDIDATE_PAUSED');
      if (shadow.version.lifecycleState === 'GOVERNANCE_BLOCKED') promotionBlockers.push('GOVERNANCE_BLOCKED');
      if (candidateShadowEvaluationsCount < MIN_EVALUATIONS_FOR_PROMOTION) {
        promotionBlockers.push(`CANDIDATE_EVIDENCE_INSUFFICIENT (${candidateShadowEvaluationsCount}/${MIN_EVALUATIONS_FOR_PROMOTION})`);
      }
      if (verifiedCandidateEvaluationsCount < MIN_EVALUATIONS_FOR_PROMOTION) {
        promotionBlockers.push(`PROVENANCE_GATE:VERIFIED_EVALS (${verifiedCandidateEvaluationsCount}/${MIN_EVALUATIONS_FOR_PROMOTION})`);
      }
      if (candidateShadowComparisonsCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION) {
        promotionBlockers.push(`PAIRED_COMPARISONS_INSUFFICIENT (${candidateShadowComparisonsCount}/${MIN_SHADOW_COMPARISONS_FOR_PROMOTION})`);
      }
      if (verifiedCandidateComparisonsCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION) {
        promotionBlockers.push(`PROVENANCE_GATE:VERIFIED_COMPARISONS (${verifiedCandidateComparisonsCount}/${MIN_SHADOW_COMPARISONS_FOR_PROMOTION})`);
      }
      if (shadow.version.status !== 'STRESS_PASSED') {
        promotionBlockers.push('STRESS_TEST_NOT_PASSED');
      } else if (!stressEvidenceVerified) {
        promotionBlockers.push('PROVENANCE_GATE:STRESS_NOT_VERIFIED_REAL');
      }
      if (!latestVal?.passed) {
        promotionBlockers.push(`STATISTICAL_VALIDATION:${validationStatusReason}`);
      }
      const latestCh = challengerReviews[0] ?? null;
      if (latestCh?.verdict !== 'PASSED') {
        promotionBlockers.push(`CHALLENGER:${latestCh?.verdict ?? 'PENDING'}`);
      }
    }
    if (driftMonitoringStatus === 'DRIFT_DETECTED' || driftMonitoringStatus === 'DATA_QUALITY_FAILURE') {
      promotionBlockers.push(`DRIFT:${driftState}`);
    }
    const promotionEligibility = {
      eligible: shadow.isShadowCandidate && promotionBlockers.length === 0,
      blockers: promotionBlockers,
      nextRequiredAction: promotionBlockers[0] ?? 'READY_FOR_GOVERNANCE_PROMOTION',
    };
    const evidenceAudit = auditLegacyLearningEvidence();
    const evidenceIntegrity = {
      verifiedCandidateEvaluationsCount,
      verifiedCandidateComparisonsCount,
      stressEvidenceVerified,
      legacyAuditTotals: evidenceAudit.totals,
      legacyAuditByTable: evidenceAudit.tables,
    };
    const totalRetrievals = memoryRecords.reduce(
      (sum, m) => sum + Number((m.memoryValue as Record<string, unknown>)?.retrievalCount ?? 0),
      0
    );
    const totalDecisionUsages = memoryRecords.reduce(
      (sum, m) => sum + Number((m.memoryValue as Record<string, unknown>)?.decisionUsageCount ?? 0),
      0
    );

    return {
      mindId: id,
      titleAr: MIND_WEIGHT_SPECS[id].titleAr,
      roleFocus: MIND_WEIGHT_SPECS[id].roleFocus,
      profile: MIND_LEARNING_PROFILES[id],
      weightDefinitions: MIND_WEIGHT_SPECS[id].definitions,
      activeVersion: active.version,
      shadowVersion: shadow.isShadowCandidate ? shadow.version : null,
      candidateFrozen: shadow.isShadowCandidate ? shadow.version.isFrozen : false,
      candidateAcceptingEvidence: shadow.isShadowCandidate
        ? isCandidateAcceptingShadowEvidence(shadow.version, {
            evals: candidateShadowEvaluationsCount,
            comparisons: candidateShadowComparisonsCount,
          })
        : false,
      historicalUnverifiedPromotion,
      historicalUnverifiedPromotionsCount,
      rewardConfigVersion: REWARD_CONFIG_VERSION,
      pendingDeltasCount: pendingDeltas.length,
      recentPendingDeltas: pendingDeltas,
      versionsCount: versions.length,
      candidateShadowEvaluationsCount,
      candidateShadowComparisonsCount,
      lifetimeEvaluationsCount: countLifetimeRewardEvaluationsForMind(id),
      lifetimeShadowComparisonsCount: countLifetimeShadowComparisonsForMind(id),
      shadowDirectionDivergenceCount,
      unresolvedShadowComparisonsCount,
      stressEvidenceTier,
      syntheticOnlyStress,
      stressProvenanceSummary: {
        synthetic: syntheticStress,
        historical: historicalStress,
        bootstrapMc: bootstrapMcStress,
      },
      latestValidationRun: latestVal,
      brierEceAvailable,
      calibrationStatus: String(latestVal?.details?.calibrationStatus || (brierEceAvailable ? 'CALIBRATED' : 'NOT_APPLICABLE')),
      statisticalStatus: String(latestVal?.details?.statisticalStatus || (latestVal ? 'VALID' : 'NOT_APPLICABLE')),
      validationStatusReason,
      latestChallengerReview: challengerReviews[0] ?? null,
      latestDriftEvent: latestDrift,
      driftState,
      driftMonitoringStatus,
      driftCause,
      promotionEligibility,
      evidenceIntegrity,
      memorySummary: {
        totalRecords: memoryRecords.length,
        confirmedCount: memoryRecords.filter((m) => m.evidenceStatus === 'CONFIRMED_LESSON').length,
        verifiedFactCount: memoryRecords.filter((m) => m.evidenceStatus === 'VERIFIED_FACT').length,
        observationCount: memoryRecords.filter((m) => m.evidenceStatus === 'OBSERVATION').length,
        hypothesisCount: memoryRecords.filter((m) => m.evidenceStatus === 'HYPOTHESIS').length,
        rejectedCount: memoryRecords.filter((m) => m.evidenceStatus === 'REJECTED_LESSON').length,
        outdatedCount: memoryRecords.filter((m) => m.evidenceStatus === 'OUTDATED_KNOWLEDGE').length,
        conflictCount: memoryRecords.filter((m) => m.conflictFlag).length,
        staleCount: memoryRecords.filter((m) => m.staleFlag).length,
        totalRetrievals,
        decisionUsageCount: totalDecisionUsages,
      },
      recentEvaluations: evaluations,
      recentStressSimulations: stressSimulations.slice(0, 10),
      recentShadowComparisons: comparisons.slice(0, 10),
    };
  });
}
