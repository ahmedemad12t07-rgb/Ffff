import os from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDatabaseFilePath, initDatabase } from '../../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  countLearningMirrorErrors,
  ensureMindLearningBaselines,
  evaluateMindDriftState,
  getLearningErrorDiagnostics,
  getMindLearningOverview,
  listLearningMirrorErrors,
  persistCandidateFreezeForMind,
  promoteOrRollbackMindWeights,
  recordLearningMirrorFailure,
  updateShadowWeightsBounded,
} from '../mindShadowLearningEngine.ts';
import {
  ensureMindLearningSqliteSchema,
  getActiveWeightVersion,
  getWeightVersionById,
  insertRewardEvaluation,
  insertStressSimulation,
  insertWeightVersion,
  listPendingDeltas,
} from '../../persistence/mindLearningPostgres.ts';

describe('Six Minds Learning Repair V4 — Drift, Deduplication, Persistent Mirror Errors, Freeze & Honesty', () => {
  beforeAll(() => {
    expect(getDatabaseFilePath().startsWith(os.tmpdir())).toBe(true);
    initDatabase();
    ensureMindLearningSqliteSchema();
    ensureMindLearningBaselines();
  });

  it('deduplicates (sourceType, sourceRefId) and blocks false DEGRADED_PAUSE_LEARNING on small clean samples (<12)', () => {
    const baseMs = Date.now() - 60_000;
    const active = getActiveWeightVersion('CEO-001')!;

    // 3 ACTIVE losses + 2 ACTIVE wins + 1 unique SHADOW win + 1 duplicate SHADOW copy of TRD-V4-W-1 = 7 raw rows, 6 unique evals
    for (let i = 0; i < 3; i++) {
      insertRewardEvaluation({
        id: `EV-V4-LOSS-${Date.now()}-${i}`,
        mindId: 'CEO-001',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: `TRD-V4-L-${i}`,
        weightVersionId: active.id,
        evaluationMode: 'ACTIVE',
        rewardPoints: 0,
        penaltyPoints: 2.5,
        netScore: -2.5,
        outcomePnl: -80,
        outcomeClassification: 'BAD_DECISION_LOSS',
        regimeLabel: 'TRENDING_UP',
        reason: 'small loss',
        metrics: { rewardConfigVersion: 'REWARD_V3_SPECIALIZED' },
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId: 'DS-V4-DEDUP',
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        evidenceHash: `hash-v4-loss-${i}`,
        createdAt: new Date(baseMs + i * 1000).toISOString(),
      });
    }
    for (let i = 0; i < 3; i++) {
      insertRewardEvaluation({
        id: `EV-V4-WIN-${Date.now()}-${i}`,
        mindId: 'CEO-001',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: `TRD-V4-W-${i}`,
        weightVersionId: active.id,
        evaluationMode: i < 2 ? 'ACTIVE' : 'SHADOW',
        rewardPoints: 2.2,
        penaltyPoints: 0,
        netScore: 2.2,
        outcomePnl: 50,
        outcomeClassification: 'GOOD_DECISION_WIN',
        regimeLabel: 'TRENDING_UP',
        reason: i < 2 ? 'small win' : 'unique shadow win',
        metrics: { rewardConfigVersion: 'REWARD_V3_SPECIALIZED' },
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId: 'DS-V4-DEDUP',
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        evidenceHash: `hash-v4-win-${i}`,
        createdAt: new Date(baseMs + (10 + i) * 1000).toISOString(),
      });
    }
    // Duplicate SHADOW copy of ACTIVE trade TRD-V4-W-1 (cross-mode dedup must keep ACTIVE and remove SHADOW)
    insertRewardEvaluation({
      id: `EV-V4-WIN-DUP-${Date.now()}`,
      mindId: 'CEO-001',
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'TRD-V4-W-1',
      weightVersionId: active.id,
      evaluationMode: 'SHADOW',
      rewardPoints: 2.2,
      penaltyPoints: 0,
      netScore: 2.2,
      outcomePnl: 50,
      outcomeClassification: 'GOOD_DECISION_WIN',
      regimeLabel: 'TRENDING_UP',
      reason: 'duplicate shadow copy',
      metrics: { rewardConfigVersion: 'REWARD_V3_SPECIALIZED' },
      evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      datasetId: 'DS-V4-DEDUP',
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      evidenceHash: 'hash-v4-win-dup',
      createdAt: new Date(baseMs + 15_000).toISOString(),
    });

    const drift = evaluateMindDriftState('CEO-001');
    expect(drift.driftState).toBe('NORMAL');
    expect(drift.details.driftCause).toBe('INSUFFICIENT_HISTORY');
    expect(drift.details.duplicatesRemovedCount).toBe(1);
    expect(drift.details.uniqueEvaluationsCount).toBe(6);
  });

  it('distinguishes POSITIVE_PERFORMANCE_SHIFT (NORMAL) from real negative drift (DEGRADED_PAUSE_LEARNING)', () => {
    const baseMs = Date.now() - 120_000;
    const activeMgr1 = getActiveWeightVersion('MGR-001')!;
    // 6 losses then 6 wins => KS=1.0, Z>0 => POSITIVE_PERFORMANCE_SHIFT (do NOT pause!)
    for (let i = 0; i < 12; i++) {
      const isWin = i >= 6;
      insertRewardEvaluation({
        id: `EV-V4-POS-${Date.now()}-${i}`,
        mindId: 'MGR-001',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: `TRD-V4-POS-${i}`,
        weightVersionId: activeMgr1.id,
        evaluationMode: 'ACTIVE',
        rewardPoints: isWin ? 2.4 : 0,
        penaltyPoints: isWin ? 0 : 2.2,
        netScore: isWin ? 2.4 : -2.2,
        outcomePnl: isWin ? 60 : -60,
        outcomeClassification: isWin ? 'GOOD_DECISION_WIN' : 'BAD_DECISION_LOSS',
        regimeLabel: 'TRENDING_UP',
        reason: isWin ? 'win' : 'loss',
        metrics: { rewardConfigVersion: 'REWARD_V3_SPECIALIZED' },
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId: 'DS-V4-POS-SHIFT',
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        evidenceHash: `hash-v4-pos-${i}`,
        createdAt: new Date(baseMs + i * 1000).toISOString(),
      });
    }
    const posDrift = evaluateMindDriftState('MGR-001');
    expect(posDrift.driftState).toBe('NORMAL');
    expect(posDrift.details.driftCause).toBe('POSITIVE_PERFORMANCE_SHIFT');
    expect(posDrift.details.isPositiveShift).toBe(true);
    expect(Number(posDrift.ksStat)).toBe(1);
    expect(Number(posDrift.rewardDriftZ)).toBeGreaterThan(0);

    // Real negative shift on MGR-002: 6 wins then 6 losses => MUST still pause!
    const activeMgr2 = getActiveWeightVersion('MGR-002')!;
    for (let i = 0; i < 12; i++) {
      const isWin = i < 6;
      insertRewardEvaluation({
        id: `EV-V4-NEG-${Date.now()}-${i}`,
        mindId: 'MGR-002',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: `TRD-V4-NEG-${i}`,
        weightVersionId: activeMgr2.id,
        evaluationMode: 'ACTIVE',
        rewardPoints: isWin ? 2.2 : 0,
        penaltyPoints: isWin ? 0 : 2.8,
        netScore: isWin ? 2.2 : -2.8,
        outcomePnl: isWin ? 55 : -85,
        outcomeClassification: isWin ? 'GOOD_DECISION_WIN' : 'BAD_DECISION_LOSS',
        regimeLabel: 'VOLATILE',
        reason: isWin ? 'win' : 'loss',
        metrics: { rewardConfigVersion: 'REWARD_V3_SPECIALIZED' },
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId: 'DS-V4-NEG-SHIFT',
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        evidenceHash: `hash-v4-neg-${i}`,
        createdAt: new Date(baseMs + i * 1000).toISOString(),
      });
    }
    const negDrift = evaluateMindDriftState('MGR-002');
    expect(negDrift.driftState).toBe('DEGRADED_PAUSE_LEARNING');
    expect(negDrift.details.driftCause).toBe('REAL_DISTRIBUTION_SHIFT');
    expect(Number(negDrift.rewardDriftZ)).toBeLessThan(-1.5);
  });

  it('persists mirror errors permanently with source/errorCode and redacts credentials/secrets', () => {
    const beforeCount = countLearningMirrorErrors();
    recordLearningMirrorFailure(
      new Error('connect ECONNREFUSED postgresql://admin:supersecret@db.internal:5432/prod api_key=sk_live_123456'),
      {
        source: 'TEST_PG_MIRROR',
        errorCode: 'ECONNREFUSED',
        mindId: 'EMP-005',
        context: { attempt: 1 },
      }
    );

    const afterCount = countLearningMirrorErrors();
    expect(afterCount).toBe(beforeCount + 1);

    const logs = listLearningMirrorErrors(5);
    expect(logs[0].source).toBe('TEST_PG_MIRROR');
    expect(logs[0].errorCode).toBe('ECONNREFUSED');
    expect(logs[0].mindId).toBe('EMP-005');
    expect(logs[0].errorMessage).toContain('postgresql://[REDACTED]');
    expect(logs[0].errorMessage).toContain('api_key=[REDACTED]');
    expect(logs[0].errorMessage).not.toContain('supersecret');
    expect(logs[0].errorMessage).not.toContain('sk_live_123456');

    const diag = getLearningErrorDiagnostics();
    expect(diag.persistentMirrorErrorCount).toBe(afterCount);
    expect(diag.recentMirrorErrors.length).toBeGreaterThanOrEqual(1);
  });

  it('persists isFrozen=true on legacy unfrozen SHADOW candidates and queues deltas without creating duplicate candidates', () => {
    const active = getActiveWeightVersion('EMP-007')!;
    const legacyCandidateId = `MWV-EMP-007-V2-LEGACY-${Date.now()}`;
    insertWeightVersion({
      id: legacyCandidateId,
      mindId: 'EMP-007',
      versionNumber: active.versionNumber + 1,
      status: 'SHADOW',
      lifecycleState: 'SHADOW',
      weights: { ...active.weights },
      bounds: { ...active.bounds },
      parentVersionId: active.id,
      sha256Hash: `hash-${legacyCandidateId}`,
      rewardScoreAtSave: 0.5,
      changeReason: 'legacy unfrozen shadow candidate',
      isFrozen: false,
      frozenAt: null,
      evidenceTargetEvals: 15,
      evidenceTargetComparisons: 10,
      mgr003Cleared: false,
      mgr004Cleared: false,
      lastStressSimId: null,
      promotedBy: null,
      promotedAt: null,
      createdAt: new Date().toISOString(),
    });

    const freezeReport = persistCandidateFreezeForMind('EMP-007');
    expect(freezeReport[0].candidateId).toBe(legacyCandidateId);
    expect(freezeReport[0].wasFrozen).toBe(false);
    expect(freezeReport[0].persistedNow).toBe(true);

    const persisted = getWeightVersionById(legacyCandidateId)!;
    expect(persisted.isFrozen).toBe(true);
    expect(persisted.frozenAt).not.toBeNull();

    // Subsequent update MUST queue into pg_mind_pending_deltas without replacing candidate ID
    const updateRes = updateShadowWeightsBounded('EMP-007', {
      evaluationMode: 'SHADOW',
      minEvaluationsRequired: 0,
      proposedDeltas: { tpRrRatio: 0.05 },
      sourceType: 'MANUAL_PROPOSED',
      sourceRefId: `REF-V4-${Date.now()}`,
      changeReason: 'attempt update while frozen',
    });
    expect(updateRes.frozen).toBe(true);
    expect(updateRes.version.id).toBe(legacyCandidateId);
    expect(updateRes.queuedToPending).toBe(true);
    expect(listPendingDeltas('EMP-007', 'PENDING').length).toBeGreaterThanOrEqual(1);

    // Unverified candidate MUST be strictly blocked from promotion
    const promo = promoteOrRollbackMindWeights('EMP-007', legacyCandidateId, 'TEST_ACTOR');
    expect(promo.promoted).toBe(false);
    expect(promo.action).toBe('BLOCKED');
    expect(promo.blockedBy.length).toBeGreaterThan(0);
  });

  it('explicitly separates SYNTHETIC_ONLY stress evidence and exposes honest Brier/ECE unavailability across all 6 minds', () => {
    const activeEmp5 = getActiveWeightVersion('EMP-005')!;
    insertStressSimulation({
      id: `SIM-V4-SYN-${Date.now()}`,
      mindId: 'EMP-005',
      candidateVersionId: activeEmp5.id,
      scenarioCode: 'SYNTHETIC_CHECK',
      scenarioLabel: 'Synthetic check',
      passed: true,
      worstDrawdownPct: 1.5,
      worstLossUsd: 25,
      riskCapBreached: false,
      costMultiplier: 3,
      provenance: 'SYNTHETIC_SCENARIO',
      details: { isRealMarketData: false },
      createdAt: new Date().toISOString(),
    });

    const overview = getMindLearningOverview();
    expect(overview).toHaveLength(ALLOWED_LEARNING_MINDS.length);
    const emp5 = overview.find((m) => m.mindId === 'EMP-005')!;
    expect(emp5.stressEvidenceTier).toBe('SYNTHETIC_ONLY');
    expect(emp5.syntheticOnlyStress).toBe(true);
    expect(emp5.brierEceAvailable).toBe(false);
    expect(emp5.validationStatusReason).toBe('NO_VALIDATION_RUN_YET_REQUIRES_CANDIDATE_EVIDENCE');
  });
});
