import os from 'os';
import path from 'path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, getDatabaseFilePath, initDatabase } from '../../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  checkAndTriggerAutoRollback,
  computeWeightVersionHash,
  ensureMindLearningBaselines,
  evaluateClosedTradeForMinds,
  evaluateCounterfactualWaitCycles,
  getActiveMindWeights,
  getMindLearningOverview,
  getShadowMindWeights,
  promoteOrRollbackMindWeights,
  recordShadowComparison,
  rollbackMindWeights,
  runWorstCaseStressForCandidate,
  updateShadowWeightsBounded,
} from '../mindShadowLearningEngine.ts';
import {
  assertLearningMindId,
  ensureMindLearningSqliteSchema,
  listRewardEvaluations,
  listShadowComparisons,
  listStressSimulations,
  listWeightVersions,
} from '../../persistence/mindLearningPostgres.ts';

describe('6-Mind Shadow Learning & PostgreSQL/SQLite Mirror Engine', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    // Reset risk halt & audit findings state cleanly inside isolated temp DB
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
    db.prepare(`DELETE FROM audit_findings`).run();
    db.prepare(`DELETE FROM mgr4_findings`).run();
    try {
      db.prepare(`DELETE FROM emp014_audit_findings`).run();
    } catch {
      // ignore if not initialized yet
    }
    try {
      db.prepare(`DELETE FROM emp011_emergency_events`).run();
    } catch {
      // ignore if not initialized yet
    }

    // Clear learning tables cleanly between tests (comparisons & weights have FK refs)
    db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
    db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
    db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
    db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
  });

  it('uses an isolated os.tmpdir() SQLite DB under Vitest instead of data/supreme_gold.db', () => {
    const activeDbPath = getDatabaseFilePath();
    expect(activeDbPath.startsWith(os.tmpdir())).toBe(true);
    expect(activeDbPath).not.toBe(path.resolve(process.cwd(), 'data', 'supreme_gold.db'));
  });

  it('strictly allows only the 6 designated minds and rejects all other 14 minds', () => {
    expect(ALLOWED_LEARNING_MINDS).toEqual([
      'CEO-001',
      'MGR-001',
      'MGR-002',
      'EMP-005',
      'EMP-006',
      'EMP-007',
    ]);

    const disallowed = ['EMP-001', 'EMP-002', 'EMP-008', 'EMP-010', 'EMP-011', 'EMP-013', 'EMP-014', 'MGR-003', 'MGR-004'];
    for (const id of disallowed) {
      expect(() => assertLearningMindId(id)).toThrow(/MIND_LEARNING_FORBIDDEN/);
    }
  });

  it('seeds immutable v1 baselines with valid SHA-256 hashes for all 6 minds', () => {
    const baselines = ensureMindLearningBaselines();
    for (const mindId of ALLOWED_LEARNING_MINDS) {
      const v1 = baselines[mindId];
      expect(v1.versionNumber).toBe(1);
      expect(v1.status).toBe('ACTIVE');
      expect(v1.mgr003Cleared).toBe(true);
      expect(v1.mgr004Cleared).toBe(true);
      const expectedHash = computeWeightVersionHash({
        mindId,
        versionNumber: v1.versionNumber,
        parentVersionId: v1.parentVersionId,
        weights: v1.weights,
        bounds: v1.bounds,
      });
      expect(v1.sha256Hash).toBe(expectedHash);
    }
  });

  it('evaluates closed trades and counterfactual WAIT cycles without touching live trading state', () => {
    const tradeEval = evaluateClosedTradeForMinds({
      tradeId: 'TRD-SHADOW-101',
      direction: 'BUY',
      entryPrice: 2700,
      exitPrice: 2710,
      stopLoss: 2695,
      takeProfit: 2710,
      netPnl: 50,
      spreadAtEntryUsd: 0.35,
      hadLiquiditySweep: true,
      hadDirectorConflict: false,
      confidenceAtEntry: 78,
      holdMinutes: 25,
      closedReason: 'TP',
      evaluationMode: 'SHADOW',
    });

    expect(tradeEval.evaluations).toHaveLength(6);
    expect(tradeEval.evaluations.every((e) => e.netScore > 0)).toBe(true);

    const govWait = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-WAIT-GOV-1',
      intendedDirection: 'BUY',
      priceAtDecision: 2700,
      priceAfterHorizon: 2718,
      hardGovernanceBlocked: true,
      waitReason: 'EMP008_NEWS_BLOCK',
    });
    expect(govWait.every((e) => e.rewardPoints > 0 && e.penaltyPoints === 0)).toBe(true);

    const missedWait = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-WAIT-MISS-2',
      intendedDirection: 'BUY',
      priceAtDecision: 2700,
      priceAfterHorizon: 2712,
      spreadAtDecisionUsd: 0.3,
      hardGovernanceBlocked: false,
      targetMinds: ['CEO-001', 'MGR-001'],
    });
    expect(missedWait).toHaveLength(2);
    expect(missedWait.every((e) => e.penaltyPoints > 0 && e.netScore < 0)).toBe(true);
    expect(listRewardEvaluations('CEO-001', 10).length).toBeGreaterThanOrEqual(3);
  });

  it('clamps shadow updates to stepLimit and bounds_json and records shadow comparisons', () => {
    ensureMindLearningBaselines();
    const { version: shadowV2, clampedDetails } = updateShadowWeightsBounded('EMP-007', {
      proposedDeltas: {
        slAtrMultiplier: -5.0, // tries to remove SL violently -> clamped by stepLimit (-0.10)
        tpRrRatio: 9.0, // clamped by stepLimit (+0.12)
        maxSpreadToleranceRatio: 5.0, // clamped by stepLimit (+0.05) and max 1.0
      },
      changeReason: 'اختبار التقييد الصارم لحدود التغيير',
    });

    expect(shadowV2.status).toBe('SHADOW');
    expect(shadowV2.versionNumber).toBe(2);
    expect(shadowV2.weights.slAtrMultiplier).toBe(1.4); // 1.5 - 0.1
    expect(shadowV2.weights.tpRrRatio).toBe(2.12); // 2.0 + 0.12
    expect(shadowV2.weights.maxSpreadToleranceRatio).toBe(0.9); // 0.85 + 0.05
    expect(clampedDetails.length).toBe(3);

    // Active weights must remain untouched at baseline v1 while shadow v2 is tested
    const active = getActiveMindWeights('EMP-007');
    expect(active.version.versionNumber).toBe(1);
    expect(active.weights.slAtrMultiplier).toBe(1.5);

    const shadow = getShadowMindWeights('EMP-007');
    expect(shadow.isShadowCandidate).toBe(true);
    expect(shadow.version.id).toBe(shadowV2.id);

    const cmp = recordShadowComparison({
      mindId: 'EMP-007',
      cycleOrTradeId: 'CYC-CMP-1',
      activeDecision: 'BUY',
      shadowDecision: 'WAIT',
      activeConfidence: 64,
      shadowConfidence: 55,
      simulatedPnlDelta: 12.5,
    });
    expect(cmp.diverged).toBe(true);
    expect(listShadowComparisons('EMP-007', 5)).toHaveLength(1);
  });

  it('blocks promotion if stress test is skipped, fails risk caps, or MGR-003/MGR-004 block it', () => {
    ensureMindLearningBaselines();
    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });

    // 1. Cannot promote SHADOW directly without stress simulation
    const unTested = promoteOrRollbackMindWeights('CEO-001', v2.id);
    expect(unTested.promoted).toBe(false);
    expect(unTested.blockedBy).toContain('STRESS_GATE');

    // 2. Failing stress test (catastrophic drawdown breach under 3x costs) rejects candidate
    const failedStress = runWorstCaseStressForCandidate('CEO-001', v2.id, [
      { netPnl: -450, costs: 40 },
      { netPnl: -500, costs: 40 },
      { netPnl: -450, costs: 40 },
    ]);
    expect(failedStress.passed).toBe(false);
    expect(failedStress.candidate.status).toBe('REJECTED');

    // 3. Create v3 passing stress test, then verify MGR-003 Kill Switch blocks promotion
    const { version: v3 } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });
    const passedStress = runWorstCaseStressForCandidate('CEO-001', v3.id);
    expect(passedStress.passed).toBe(true);
    expect(passedStress.candidate.status).toBe('STRESS_PASSED');
    expect(listStressSimulations('CEO-001', v3.id)).toHaveLength(2);

    db.prepare(`UPDATE risk_profiles SET halted = 1, halt_reason = 'TEST_HALT' WHERE id = 'DEFAULT-RISK'`).run();
    const mgr3Blocked = promoteOrRollbackMindWeights('CEO-001', v3.id);
    expect(mgr3Blocked.promoted).toBe(false);
    expect(mgr3Blocked.blockedBy).toContain('MGR-003/EMP-011');
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();

    // 4. Verify MGR-004 open CRITICAL audit finding blocks promotion
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO audit_findings (id, auditor_id, target, evidence, finding, severity, recommendation, status, created_at, updated_at)
       VALUES ('AUD-CRIT-1', 'MGR-004', 'CEO-001', 'Evidence trace', 'Test Critical Finding', 'CRITICAL', 'Fix immediately', 'OPEN', ?, ?)`
    ).run(nowIso, nowIso);
    const mgr4Blocked = promoteOrRollbackMindWeights('CEO-001', v3.id);
    expect(mgr4Blocked.promoted).toBe(false);
    expect(mgr4Blocked.blockedBy).toContain('MGR-004/EMP-014');
    db.prepare(`DELETE FROM audit_findings WHERE id = 'AUD-CRIT-1'`).run();

    // 5. Once both clear, promotion succeeds cleanly
    const promoted = promoteOrRollbackMindWeights('CEO-001', v3.id, 'TEST_PROMOTER');
    expect(promoted.promoted).toBe(true);
    expect(promoted.action).toBe('PROMOTED');
    expect(promoted.version?.status).toBe('ACTIVE');
    expect(promoted.version?.versionNumber).toBe(3);

    const activeNow = getActiveMindWeights('CEO-001');
    expect(activeNow.version.id).toBe(v3.id);
  });

  it('supports manual rollback and automatic rollback after 3 consecutive negative active evaluations', () => {
    ensureMindLearningBaselines();

    // Promote v2 for MGR-002
    const { version: v2 } = updateShadowWeightsBounded('MGR-002', {
      proposedDeltas: { whipsawFilterSensitivity: 0.05 },
    });
    const stress = runWorstCaseStressForCandidate('MGR-002', v2.id);
    expect(stress.passed).toBe(true);
    const promoted = promoteOrRollbackMindWeights('MGR-002', v2.id);
    expect(promoted.promoted).toBe(true);
    expect(getActiveMindWeights('MGR-002').version.versionNumber).toBe(2);

    // Trigger 3 consecutive negative ACTIVE evaluations -> automatic rollback to v1!
    for (let i = 1; i <= 3; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `TRD-FAIL-ACTIVE-${i}`,
        direction: 'SELL',
        entryPrice: 2700,
        exitPrice: 2706,
        stopLoss: 2706,
        takeProfit: 2688,
        netPnl: -30,
        holdMinutes: 8,
        regimeLabel: 'RANGING',
        closedReason: 'SL',
        evaluationMode: 'ACTIVE',
        targetMinds: ['MGR-002'],
      });
    }

    const activeAfterAutoRb = getActiveMindWeights('MGR-002');
    expect(activeAfterAutoRb.version.versionNumber).toBe(1);
    expect(activeAfterAutoRb.version.status).toBe('ACTIVE');

    const versions = listWeightVersions('MGR-002', 10);
    const rolledBackV2 = versions.find((v) => v.versionNumber === 2);
    expect(rolledBackV2?.status).toBe('ROLLED_BACK');

    // Manual rollback on v1 should safely be a NO_OP (cannot drop below baseline v1)
    const manualOnV1 = rollbackMindWeights('MGR-002', 'Manual test on baseline');
    expect(manualOnV1.action).toBe('NO_OP');
    expect(manualOnV1.rolledBack).toBe(false);

    // Check overview structure
    const overview = getMindLearningOverview('MGR-002');
    expect(overview).toHaveLength(1);
    expect(overview[0].mindId).toBe('MGR-002');
    expect(overview[0].activeVersion.versionNumber).toBe(1);

    // Extra safety assertion for direct checkAndTriggerAutoRollback call
    expect(checkAndTriggerAutoRollback('MGR-002').action).toBe('NO_OP');
  });
});
