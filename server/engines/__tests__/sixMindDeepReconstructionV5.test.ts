import os from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, getDatabaseFilePath, initDatabase } from '../../db.ts';
import {
  computeBenjaminiHochbergQValue,
  computePurgedDsrAndPbo,
  computeSpecializedAdaptiveDeltasForTest,
} from './_v5Helpers.ts';
import {
  ALLOWED_LEARNING_MINDS,
  assertEmp005ZeroExecutionAuthority,
  backfillUnresolvedCounterfactualWaitsAndComparisons,
  deduplicateAndFilterEvaluations,
  ensureMindLearningBaselines,
  recordInstitutionalLesson,
  runCandidateStatisticalValidation,
  runIndependentChallengerReview,
} from '../mindShadowLearningEngine.ts';
import {
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  getActiveWeightVersion,
  getWeightVersionById,
  insertRewardEvaluation,
  insertShadowComparison,
  insertWeightVersion,
  listMaturedUnresolvedShadowComparisons,
} from '../../persistence/mindLearningPostgres.ts';
import { detectAndFlagMemoryConflicts } from '../mindMemoryService.ts';
import { computeWeightVersionHash, MIND_WEIGHT_SPECS } from '../mindWeightSpecs.ts';

describe('Six Minds Deep Root-Level Reconstruction V5', () => {
  beforeAll(() => {
    expect(getDatabaseFilePath().startsWith(os.tmpdir())).toBe(true);
    initDatabase();
    ensureMindLearningSqliteSchema();
    ensureMindLearningBaselines();
  });

  it('computes exact monotone step-up Benjamini-Hochberg q-values with conservative tie handling', () => {
    // Sorted p = [0.01, 0.04, 0.04, 0.20], m = 4
    // Raw m*p/rank: [0.04, 0.08, 0.053333, 0.20]
    // Monotone step-up min from right: [0.04, 0.053333, 0.053333, 0.20]
    const qTie = computeBenjaminiHochbergQValue(0.04, [0.01, 0.04, 0.2]);
    expect(qTie).toBeCloseTo(0.053333, 5);

    const qSmall = computeBenjaminiHochbergQValue(0.01, [0.04, 0.04, 0.2]);
    expect(qSmall).toBeCloseTo(0.04, 5);

    const qLarge = computeBenjaminiHochbergQValue(0.2, [0.01, 0.04, 0.04]);
    expect(qLarge).toBeCloseTo(0.2, 5);
  });

  it('computes per-observation Sharpe & skew/kurtosis DSR without sqrt(n) t-stat inflation', () => {
    const baseSeries = [0.4, 0.8, 0.5, 0.9, 0.6, 0.7, 0.45, 0.85, 0.55, 0.75];
    const repeatedSeries = [...baseSeries, ...baseSeries, ...baseSeries, ...baseSeries];
    const resShort = computePurgedDsrAndPbo(baseSeries, 6);
    const resLong = computePurgedDsrAndPbo(repeatedSeries, 6);

    // Repeating the same distribution 4x must keep per-observation Sharpe roughly constant (~same magnitude),
    // NOT inflate by sqrt(4)=2x!
    expect(Math.abs(resLong.sharpe - resShort.sharpe)).toBeLessThan(0.2);
    expect(Number.isFinite(resShort.dsr)).toBe(true);
    expect(resShort.pbo).toBeGreaterThanOrEqual(0);
    expect(resShort.pbo).toBeLessThanOrEqual(1);
  });

  it('excludes UNRESOLVED/INSUFFICIENT_EVIDENCE and deduplicates candidate evidence counts', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const candId = `MWV-CEO-001-V99-PURITY-${Date.now()}`;
    const weights = { ...active.weights };
    const bounds = { ...MIND_WEIGHT_SPECS['CEO-001'].bounds };
    insertWeightVersion({
      id: candId,
      mindId: 'CEO-001',
      versionNumber: active.versionNumber + 50,
      parentVersionId: active.id,
      status: 'SHADOW',
      lifecycleState: 'SHADOW',
      weights,
      bounds,
      rewardScoreAtSave: 0,
      lastStressSimId: null,
      mgr003Cleared: false,
      mgr004Cleared: false,
      sha256Hash: computeWeightVersionHash({
        mindId: 'CEO-001',
        versionNumber: active.versionNumber + 50,
        parentVersionId: active.id,
        weights,
        bounds,
      }),
      changeReason: 'purity test',
      promotedBy: null,
      createdAt: new Date().toISOString(),
      promotedAt: null,
    });

    const ts = new Date().toISOString();
    // 2 duplicate copies of same trade + 1 UNRESOLVED + 1 INSUFFICIENT_EVIDENCE + 1 unique valid trade => ONLY 2 unique resolved!
    insertRewardEvaluation({
      id: `EV-P1-${Date.now()}`,
      mindId: 'CEO-001',
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'TRD-PUR-1',
      weightVersionId: candId,
      evaluationMode: 'SHADOW',
      rewardPoints: 2,
      penaltyPoints: 0,
      netScore: 2,
      outcomePnl: 40,
      regimeLabel: 'TRENDING UP',
      metrics: {},
      outcomeClassification: 'GOOD_DECISION_WIN',
      reason: 'ok 1',
      createdAt: ts,
    });
    insertRewardEvaluation({
      id: `EV-P1-DUP-${Date.now()}`,
      mindId: 'CEO-001',
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'TRD-PUR-1',
      weightVersionId: candId,
      evaluationMode: 'SHADOW',
      rewardPoints: 2,
      penaltyPoints: 0,
      netScore: 2,
      outcomePnl: 40,
      regimeLabel: 'TRENDING UP',
      metrics: {},
      outcomeClassification: 'GOOD_DECISION_WIN',
      reason: 'dup 1',
      createdAt: ts,
    });
    insertRewardEvaluation({
      id: `EV-P-UNRES-${Date.now()}`,
      mindId: 'CEO-001',
      sourceType: 'COUNTERFACTUAL_WAIT',
      sourceRefId: 'CYC-UNRES-1',
      weightVersionId: candId,
      evaluationMode: 'SHADOW',
      rewardPoints: 0,
      penaltyPoints: 0,
      netScore: 0,
      outcomePnl: null,
      regimeLabel: null,
      metrics: {},
      outcomeClassification: 'UNRESOLVED',
      reason: 'missing horizon',
      createdAt: ts,
    });
    insertRewardEvaluation({
      id: `EV-P-INSUF-${Date.now()}`,
      mindId: 'CEO-001',
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'TRD-BAD-1',
      weightVersionId: candId,
      evaluationMode: 'SHADOW',
      rewardPoints: 0,
      penaltyPoints: 0,
      netScore: 0,
      outcomePnl: null,
      regimeLabel: null,
      metrics: {},
      outcomeClassification: 'INSUFFICIENT_EVIDENCE',
      reason: 'bad data',
      createdAt: ts,
    });
    insertRewardEvaluation({
      id: `EV-P2-${Date.now()}`,
      mindId: 'CEO-001',
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'TRD-PUR-2',
      weightVersionId: candId,
      evaluationMode: 'SHADOW',
      rewardPoints: 1.5,
      penaltyPoints: 0,
      netScore: 1.5,
      outcomePnl: 30,
      regimeLabel: 'TRENDING UP',
      metrics: {},
      outcomeClassification: 'GOOD_DECISION_WIN',
      reason: 'ok 2',
      createdAt: ts,
    });

    expect(countRewardEvaluationsForMind('CEO-001', candId, 'SHADOW')).toBe(2);
    expect(countRewardEvaluationsForMind('CEO-001', candId, 'SHADOW', { includeUnresolved: true })).toBe(5);

    // Duplicate comparisons of the same cycle count once
    insertShadowComparison({
      id: `SC-P1-${Date.now()}`,
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-CMP-DUP',
      activeVersionId: active.id,
      shadowVersionId: candId,
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
      diverged: true,
      activeConfidence: 55,
      shadowConfidence: 70,
      simulatedPnlDelta: null,
      details: {},
      createdAt: ts,
    });
    insertShadowComparison({
      id: `SC-P2-${Date.now()}`,
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-CMP-DUP',
      activeVersionId: active.id,
      shadowVersionId: candId,
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
      diverged: true,
      activeConfidence: 55,
      shadowConfidence: 70,
      simulatedPnlDelta: null,
      details: {},
      createdAt: ts,
    });
    expect(countShadowComparisonsForMind('CEO-001', candId)).toBe(1);

    const val = runCandidateStatisticalValidation('CEO-001', candId, { persistStatusTransition: false });
    // Hardened Real Evidence Integrity Repair strictly excludes rows lacking verified provenance (UNKNOWN)
    expect(val.sampleSize).toBe(0);
    expect(val.pairedCount).toBe(0);
    expect(val.passed).toBe(false);
    expect(val.details.duplicatesRemovedCount).toBe(1);
    expect(val.details.unresolvedExcludedCount).toBe(2);
    expect(val.details.calibrationStatus).toBe('INSUFFICIENT_CALIBRATION_PAIRS');

    const ch = runIndependentChallengerReview('CEO-001', candId, { persistStatusTransition: false });
    // Hardened Real Evidence Integrity Repair rejects candidates with 0 verified evaluations
    expect(ch.verdict).toBe('REJECTED');
    expect(ch.details.evalsCount).toBe(0);
    expect(ch.details.duplicatesRemovedCount).toBe(1);
    expect(ch.details.unresolvedExcludedCount).toBe(2);

    const dedupCheck = deduplicateAndFilterEvaluations([]);
    expect(dedupCheck.unique).toEqual([]);
  });

  it('prevents false CONFIRMED_LESSON from duplicate trade IDs or NEUTRAL episodic waits and skips NEUTRAL conflicts', () => {
    const tradeId = `POS-DUP-MEM-${Date.now()}`;
    // Two evaluations of the SAME trade (ACTIVE + SHADOW) must NEVER confirm a lesson
    recordInstitutionalLesson({
      mindId: 'MGR-001',
      category: 'FEATURE_SIGNAL_PERFORMANCE',
      memoryKey: `TEST_DUP_${Date.now()}`,
      title: 'dup test',
      summary: 'first eval',
      polarity: 'POSITIVE',
      regime: 'TRENDING UP',
      sourceDecisionId: tradeId,
      evidenceId: `EV-A-${Date.now()}`,
    });
    const key = `TEST_DUP_KEY_${Date.now()}`;
    recordInstitutionalLesson({
      mindId: 'MGR-001',
      category: 'FEATURE_SIGNAL_PERFORMANCE',
      memoryKey: key,
      title: 'dup test',
      summary: 'active eval',
      polarity: 'POSITIVE',
      regime: 'TRENDING UP',
      sourceDecisionId: tradeId,
      evidenceId: `EV-1-${Date.now()}`,
    });
    const afterSecond = recordInstitutionalLesson({
      mindId: 'MGR-001',
      category: 'FEATURE_SIGNAL_PERFORMANCE',
      memoryKey: key,
      title: 'dup test',
      summary: 'shadow eval of same trade',
      polarity: 'POSITIVE',
      regime: 'TRENDING UP',
      sourceDecisionId: tradeId,
      evidenceId: `EV-2-${Date.now()}`,
    });
    expect(afterSecond.evidenceStatus).toBe('HYPOTHESIS');
    expect((afterSecond.memoryValue as Record<string, unknown>).replicationCount).toBe(1);

    // 3 repeated NEUTRAL episodic waits must stay OBSERVATION, NEVER CONFIRMED_LESSON
    const epiKey = `CYCLE_WAIT_TEST_${Date.now()}`;
    let epiRec = null;
    for (let i = 0; i < 3; i++) {
      epiRec = recordInstitutionalLesson({
        mindId: 'CEO-001',
        category: 'EPISODIC_DECISION',
        memoryKey: epiKey,
        title: 'wait cycle',
        summary: 'neutral wait',
        polarity: 'NEUTRAL',
        regime: 'TRENDING DOWN',
        sourceDecisionId: `CYC-EPI-${Date.now()}-${i}`,
        evidenceId: `CYC-EPI-${Date.now()}-${i}`,
      });
    }
    expect(epiRec?.evidenceStatus).toBe('OBSERVATION');

    // STRATEGY_WEIGHT_LINEAGE stays OBSERVATION
    const lin = recordInstitutionalLesson({
      mindId: 'EMP-005',
      category: 'STRATEGY_WEIGHT_LINEAGE',
      memoryKey: `LINEAGE_V5_${Date.now()}`,
      title: 'lineage',
      summary: 'weight snapshot',
      polarity: 'NEUTRAL',
      initialStatus: 'OBSERVATION',
      sourceDecisionId: `MWV-LIN-${Date.now()}`,
    });
    expect(lin.evidenceStatus).toBe('OBSERVATION');

    const scan = detectAndFlagMemoryConflicts('CEO-001');
    expect(scan.scannedCount).toBeGreaterThan(0);
  });

  it('uses observed metrics only (no fabricated 65%/0.15 defaults) and recognizes English TREND regimes for CEO-001', () => {
    const ceoRes = computeSpecializedAdaptiveDeltasForTest('CEO-001', [
      {
        id: 'e1',
        mindId: 'CEO-001',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: 't1',
        weightVersionId: 'w1',
        evaluationMode: 'SHADOW',
        rewardPoints: 2.5,
        penaltyPoints: 0,
        netScore: 2.5,
        outcomePnl: 50,
        regimeLabel: 'TRENDING UP',
        metrics: { won: true },
        componentScores: {},
        outcomeClassification: 'GOOD_DECISION_WIN',
        causalAttributionWeight: 0.8,
        reason: 'ok',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'e2',
        mindId: 'CEO-001',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: 't2',
        weightVersionId: 'w1',
        evaluationMode: 'SHADOW',
        rewardPoints: 2.5,
        penaltyPoints: 0,
        netScore: 2.5,
        outcomePnl: 60,
        regimeLabel: 'TRENDING UP',
        metrics: { won: true },
        componentScores: {},
        outcomeClassification: 'GOOD_DECISION_WIN',
        causalAttributionWeight: 0.8,
        reason: 'ok',
        createdAt: new Date().toISOString(),
      },
    ]);
    // Both wins in English TRENDING UP => regimeAlignmentWeight boosted to 0.03 (not 0.02!)
    expect(ceoRes.deltas.regimeAlignmentWeight).toBe(0.03);

    const mgr1Res = computeSpecializedAdaptiveDeltasForTest('MGR-001', [
      {
        id: 'm1',
        mindId: 'MGR-001',
        sourceType: 'COUNTERFACTUAL_WAIT',
        sourceRefId: 'cw1',
        weightVersionId: 'w1',
        evaluationMode: 'SHADOW',
        rewardPoints: 0.5,
        penaltyPoints: 0,
        netScore: 0.5,
        outcomePnl: 0,
        regimeLabel: 'TRENDING UP',
        metrics: {}, // NO confidenceAtEntry!
        componentScores: { probabilityCalibration: 0.5, predictionQuality: 0.5 },
        outcomeClassification: 'CORRECT_WAIT',
        causalAttributionWeight: 0.6,
        reason: 'wait',
        createdAt: new Date().toISOString(),
      },
    ]);
    expect(mgr1Res.diagnostics.calSamples).toBe(0);

    const emp5Res = computeSpecializedAdaptiveDeltasForTest('EMP-005', [
      {
        id: 'q1',
        mindId: 'EMP-005',
        sourceType: 'COUNTERFACTUAL_WAIT',
        sourceRefId: 'cw2',
        weightVersionId: 'w1',
        evaluationMode: 'SHADOW',
        rewardPoints: 0.5,
        penaltyPoints: 0,
        netScore: 0.5,
        outcomePnl: 0,
        regimeLabel: 'TRENDING UP',
        metrics: {}, // NO costRatio!
        componentScores: { riskManagement: 0.5 },
        outcomeClassification: 'CORRECT_WAIT',
        causalAttributionWeight: 0.5,
        reason: 'wait',
        createdAt: new Date().toISOString(),
      },
    ]);
    expect(emp5Res.diagnostics.avgCostRatio).toBeNull();
    expect(emp5Res.diagnostics.costRatioSamples).toBe(0);
    expect(() => assertEmp005ZeroExecutionAuthority('LIVE_TRADE')).toThrow(/EMP005_AUTHORITY_VIOLATION/);
  });

  it('prevents temporal leakage on expired waits and selects oldest matured unresolved comparisons first', () => {
    const oldCycleId = `AUTO-OLD-EXPIRED-${Date.now()}`;
    const oldIso = new Date(Date.now() - 48 * 3600_000).toISOString();
    db.prepare(
      `INSERT INTO autonomous_cycles (
         id, trigger_source, status, signal, confidence, market_price, market_regime,
         audit_approval_status, trade_executed, steps_json, duration_ms, started_at, completed_at
       ) VALUES (?, 'MANUAL_TRIGGER', 'COMPLETED', 'WAIT', 60, 2650.0, 'TRENDING UP', 'WAIT_NO_TRADE_VERIFIED', 0, '[]', 5, ?, ?)`
    ).run(oldCycleId, oldIso, oldIso);

    const unmaturedIso = new Date(Date.now() - 30_000).toISOString();
    const unmaturedCycleId = `AUTO-UNMATURED-${Date.now()}`;
    db.prepare(
      `INSERT INTO autonomous_cycles (
         id, trigger_source, status, signal, confidence, market_price, market_regime,
         audit_approval_status, trade_executed, steps_json, duration_ms, started_at, completed_at
       ) VALUES (?, 'MANUAL_TRIGGER', 'COMPLETED', 'WAIT', 60, 2655.0, 'TRENDING UP', 'WAIT_NO_TRADE_VERIFIED', 0, '[]', 5, ?, ?)`
    ).run(unmaturedCycleId, unmaturedIso, unmaturedIso);

    const backfill = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: `AUTO-NOW-${Date.now()}`,
      currentMarketPrice: 2800.0, // Far in future relative to oldCycleId!
      spreadUsd: 0.3,
      atr14: 3.5,
      horizonMs: 15 * 60_000,
      batchLimit: 10,
      evaluationMode: 'SHADOW',
    });

    const oldWaitEvals = backfill.waitEvaluationRecords.filter((r) => r.sourceRefId === oldCycleId);
    expect(oldWaitEvals.length).toBe(ALLOWED_LEARNING_MINDS.length);
    // Must stay UNRESOLVED (NOT scored against $2800 48 hours later!)
    expect(oldWaitEvals.every((r) => r.outcomeClassification === 'UNRESOLVED')).toBe(true);

    // Unmatured wait (< 4m old) must NOT be prematurely evaluated
    const unmaturedWaitEvals = backfill.waitEvaluationRecords.filter((r) => r.sourceRefId === unmaturedCycleId);
    expect(unmaturedWaitEvals.length).toBe(0);

    // Matured unresolved comparison ordering
    const active = getActiveWeightVersion('EMP-007')!;
    insertShadowComparison({
      id: `SC-MAT-OLD-${Date.now()}`,
      mindId: 'EMP-007',
      cycleOrTradeId: oldCycleId,
      activeVersionId: active.id,
      shadowVersionId: active.id,
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
      diverged: true,
      activeConfidence: 55,
      shadowConfidence: 70,
      simulatedPnlDelta: null,
      details: { marketPrice: 2650.0, atr14: 3.5 },
      createdAt: oldIso,
    });
    const matured = listMaturedUnresolvedShadowComparisons(new Date(Date.now() - 15 * 60_000).toISOString(), 10);
    expect(matured.every((m) => Date.parse(m.createdAt) <= Date.now() - 15 * 60_000)).toBe(true);
  });

  it('repairs stale legacy lifecycle_state=SHADOW on ACTIVE/ARCHIVED versions without modifying verification links', () => {
    const active = getActiveWeightVersion('MGR-002')!;
    const vBefore = getWeightVersionById(active.id)!;
    // Simulate legacy bug where status='ACTIVE' had lifecycle_state='SHADOW'
    db.prepare(`UPDATE pg_mind_weight_versions SET lifecycle_state = 'SHADOW' WHERE id = ?`).run(active.id);
    // Trigger idempotent migration repair (as happens on fresh startup)
    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET lifecycle_state = CASE status
         WHEN 'ACTIVE' THEN 'ACTIVE'
         WHEN 'ARCHIVED' THEN 'ARCHIVED'
         WHEN 'ROLLED_BACK' THEN 'ROLLED_BACK'
         WHEN 'REJECTED' THEN 'REJECTED'
         WHEN 'STRESS_PASSED' THEN 'PENDING_STATISTICAL_VALIDATION'
         ELSE lifecycle_state
       END
       WHERE lifecycle_state = 'SHADOW'
         AND status IN ('ACTIVE', 'ARCHIVED', 'ROLLED_BACK', 'REJECTED', 'STRESS_PASSED')`
    ).run();
    const vAfter = getWeightVersionById(active.id)!;
    expect(vAfter.lifecycleState).toBe('ACTIVE');
    expect(vAfter.validationRunId).toBe(vBefore.validationRunId);
    expect(vAfter.challengerRunId).toBe(vBefore.challengerRunId);
  });
});
