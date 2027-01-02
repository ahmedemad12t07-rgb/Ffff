import os from 'os';
import path from 'path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, getDatabaseFilePath, initDatabase } from '../../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  checkAndTriggerAutoRollback,
  computeWeightVersionHash,
  ensureMindLearningBaselines,
  evaluateAndPromoteEligibleShadowMinds,
  evaluateClosedTradeForMinds,
  evaluateCounterfactualWaitCycles,
  getActiveMindWeights,
  getLearningErrorDiagnostics,
  getMindLearningOverview,
  getShadowMindWeights,
  MIN_EVALUATIONS_FOR_PROMOTION,
  MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
  promoteOrRollbackMindWeights,
  recordLearningHookFailure,
  recordLearningMirrorFailure,
  recordShadowComparison,
  rollbackMindWeights,
  runWorstCaseStressForCandidate,
  updateShadowWeightsBounded,
  type LearningMindId,
} from '../mindShadowLearningEngine.ts';
import { runSpecialistEmp006 } from '../marketIntelligenceEngine.ts';
import { selectIntelligentStrategies, validateStrategyAntiOverfit } from '../strategyDirectorEngine.ts';
import {
  assertLearningMindId,
  ensureMindLearningSqliteSchema,
  listRewardEvaluations,
  listShadowComparisons,
  listStressSimulations,
  listWeightVersions,
} from '../../persistence/mindLearningPostgres.ts';

function seedPromotionSampleEvidence(mindId: LearningMindId, evalCount = MIN_EVALUATIONS_FOR_PROMOTION, cmpCount = MIN_SHADOW_COMPARISONS_FOR_PROMOTION) {
  for (let i = 1; i <= evalCount; i++) {
    evaluateClosedTradeForMinds({
      tradeId: `SEED-TRD-${mindId}-${i}-${Date.now()}`,
      direction: 'BUY',
      entryPrice: 2700,
      exitPrice: 2706,
      stopLoss: 2696,
      takeProfit: 2708,
      netPnl: 25,
      spreadAtEntryUsd: 0.35,
      confidenceAtEntry: 76,
      holdMinutes: 20,
      closedReason: 'TP',
      evaluationMode: 'SHADOW',
      targetMinds: [mindId],
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      priceSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: `DS-MSL-${mindId}`,
      claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
  }
  for (let i = 1; i <= cmpCount; i++) {
    recordShadowComparison({
      mindId,
      cycleOrTradeId: `SEED-CMP-${mindId}-${i}-${Date.now()}`,
      activeDecision: 'BUY',
      shadowDecision: 'BUY',
      activeConfidence: 74,
      shadowConfidence: 76,
      simulatedPnlDelta: 12.5,
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: `DS-MSL-${mindId}`,
      evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
  }
}

describe('6-Mind Shadow Learning & PostgreSQL/SQLite Mirror Engine', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    // Reset risk halt & audit findings state cleanly inside isolated temp DB
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL, max_total_drawdown_pct = 25, max_risk_per_trade_pct = 5 WHERE id = 'DEFAULT-RISK'`).run();
    db.prepare(`UPDATE accounts SET balance = 10000, equity = 10000, available_margin = 10000, connection_status = 'DEMO_ACTIVE' WHERE id = 'ACC-PRIMARY'`).run();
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

    // Seed clean historical candles for stress tests
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    const ins = db.prepare(
      `INSERT INTO market_data (
         symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
       ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 100, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
    );
    const nowMs = Date.now();
    for (const tf of ['M15', 'H1', 'H4']) {
      const step = tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
      for (let i = 0; i < 70; i++) {
        const ts = nowMs - (69 - i) * step;
        const delta = i % 2 === 0 ? 1.2 : -1.2;
        const open = 3705.0;
        const close = Number((3705.0 + delta).toFixed(2));
        ins.run(tf, ts, open, Math.max(open, close) + 2.0, Math.min(open, close) - 2.0, close);
      }
    }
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
      evaluationMode: 'SHADOW',
    });
    expect(govWait.every((e) => e.rewardPoints > 0 && e.penaltyPoints === 0)).toBe(true);

    const missedWait = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-WAIT-MISS-2',
      intendedDirection: 'BUY',
      priceAtDecision: 2700,
      priceAfterHorizon: 2712,
      spreadAtDecisionUsd: 0.3,
      hardGovernanceBlocked: false,
      evaluationMode: 'SHADOW',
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
      evaluationMode: 'SHADOW',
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
      evaluationMode: 'SHADOW',
    });

    // 1. Cannot promote SHADOW directly without stress simulation
    const unTested = promoteOrRollbackMindWeights('CEO-001', v2.id);
    expect(unTested.promoted).toBe(false);
    expect(unTested.blockedBy).toContain('STRESS_GATE');

    // 2. Failing stress test (catastrophic drawdown breach under 3x costs) rejects candidate
    const failedStress = runWorstCaseStressForCandidate('CEO-001', v2.id, [
      { netPnl: -2500, costs: 150 },
      { netPnl: -3000, costs: 150 },
      { netPnl: -2500, costs: 150 },
    ]);
    expect(failedStress.passed).toBe(false);
    expect(failedStress.candidate.status).toBe('REJECTED');

    // 3. Create v3 passing stress test, then verify MGR-003 Kill Switch blocks promotion
    const { version: v3 } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
      evaluationMode: 'SHADOW',
    });
    const passedStress = runWorstCaseStressForCandidate('CEO-001', v3.id);
    expect(passedStress.passed).toBe(true);
    expect(passedStress.simulations.every((s) => s.evidenceProvenance === 'REAL_HISTORICAL_VERIFIED')).toBe(true);
    expect(['VALIDATING', 'PROMOTION_PENDING', 'STRESS_PASSED']).toContain(passedStress.candidate.status);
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

    // 5. Sample-size gate blocks promotion until >= 15 evaluations and >= 10 shadow comparisons
    const sampleBlocked = promoteOrRollbackMindWeights('CEO-001', v3.id, 'TEST_PROMOTER');
    expect(sampleBlocked.promoted).toBe(false);
    expect(sampleBlocked.blockedBy).toContain('SAMPLE_SIZE_GATE');

    // 6. Seed sufficient sample size -> promotion succeeds cleanly
    seedPromotionSampleEvidence('CEO-001');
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

    // Promote v2 for MGR-002 (seed candidate-specific evidence after v2 creation)
    const { version: v2 } = updateShadowWeightsBounded('MGR-002', {
      proposedDeltas: { whipsawFilterSensitivity: 0.05 },
      evaluationMode: 'SHADOW',
    });
    seedPromotionSampleEvidence('MGR-002');
    const stress = runWorstCaseStressForCandidate('MGR-002', v2.id);
    expect(stress.passed).toBe(true);
    expect(stress.simulations.every((s) => s.evidenceProvenance === 'REAL_HISTORICAL_VERIFIED')).toBe(true);
    const promoted = promoteOrRollbackMindWeights('MGR-002', v2.id);
    if (!promoted.promoted) console.log('MGR-002 PROMOTED FAIL:', promoted.reasons);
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

  it('evaluates & promotes eligible shadow minds in batch and applies live EMP-006 / EMP-005 active weights', () => {
    ensureMindLearningBaselines();

    // EMP-006 has shadow update AND sufficient candidate-scoped evidence -> batch evaluator must stress + promote it
    const { version: emp6V2 } = updateShadowWeightsBounded('EMP-006', {
      proposedDeltas: { breakoutCloseBufferUsd: 0.08, sweepWickRatioMin: 0.08 },
      evaluationMode: 'SHADOW',
    });
    seedPromotionSampleEvidence('EMP-006');
    expect(['SHADOW', 'SHADOW_TESTING']).toContain(emp6V2.status);

    // EMP-005 has shadow update WITHOUT enough sample evidence -> skipped cleanly without mutation
    const { version: emp5V2 } = updateShadowWeightsBounded('EMP-005', {
      proposedDeltas: { minOosTrades: 2, costStressMultiplier: 0.15 },
      evaluationMode: 'SHADOW',
    });
    expect(['SHADOW', 'SHADOW_TESTING']).toContain(emp5V2.status);

    const batch = evaluateAndPromoteEligibleShadowMinds('BATCH_TEST');
    expect(batch.evaluated).toBe(1);
    expect(batch.promotedCount).toBe(1);
    expect(batch.results[0].mindId).toBe('EMP-006');
    expect(batch.results[0].outcome).toBe('PROMOTED');
    expect(getActiveMindWeights('EMP-006').version.versionNumber).toBe(2);
    expect(getActiveMindWeights('EMP-005').version.versionNumber).toBe(1);

    // Verify runSpecialistEmp006 uses promoted EMP-006 ACTIVE weights (breakoutCloseBufferUsd = 0.48)
    const nowTs = Date.now();
    const synthBars = Array.from({ length: 30 }, (_, i) => {
      const base = 2700;
      const isLast = i === 29;
      return {
        ts: nowTs - (29 - i) * 15 * 60_000,
        open: isLast ? 2701.0 : base,
        high: isLast ? 2702.6 : 2702.0,
        low: isLast ? 2700.5 : 2699.0,
        // Close at 2702.42: above prevMaxHigh (2702.0) by +0.42 (< 0.48 promoted breakoutCloseBufferUsd)
        close: isLast ? 2702.42 : 2701.0,
        volume: 500,
        spread: 0.35,
        data_source: 'TEST',
        is_demo: 1,
      };
    });
    const emp6Snap = runSpecialistEmp006('M15', synthBars);
    expect(emp6Snap.appliedWeights.breakoutCloseBufferUsd).toBe(0.48);
    expect(emp6Snap.sweepBehavior).toBe('CONSOLIDATION_INSIDE_RANGE');

    // Seed EMP-005 evidence and promote EMP-005 -> verify validateStrategyAntiOverfit & selectIntelligentStrategies read it
    seedPromotionSampleEvidence('EMP-005');
    const batch2 = evaluateAndPromoteEligibleShadowMinds('BATCH_TEST_2');
    expect(batch2.promotedCount).toBe(1);
    expect(getActiveMindWeights('EMP-005').weights.minOosTrades).toBe(22);

    const stratRow = db.prepare(`SELECT id FROM strategies LIMIT 1`).get() as { id: string } | undefined;
    if (stratRow) {
      const sel = selectIntelligentStrategies('M15');
      expect(sel.rankedStrategies.length).toBeGreaterThan(0);
      const val = validateStrategyAntiOverfit(stratRow.id, 'TEST_ACTOR', 'SUPER ADMIN');
      expect(val.strategyId).toBe(stratRow.id);
    }
  });

  it('normalizes counterfactual WAIT thresholds via ATR14 and tracks learning error diagnostics', () => {
    ensureMindLearningBaselines();

    // High ATR (12): missedOpportunityThresholdUsd = 0.9 * 12 = 10.8, calmThresholdUsd = 0.45 * 12 = 5.4
    // A +6.0 move (-0.35 spread = +5.65) is within high-ATR noise, NOT penalized like static $5.0
    const highAtrEval = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-ATR-HIGH',
      intendedDirection: 'BUY',
      priceAtDecision: 2700,
      priceAfterHorizon: 2706,
      spreadAtDecisionUsd: 0.35,
      atr14: 12,
      evaluationMode: 'SHADOW',
      targetMinds: ['CEO-001'],
    });
    expect(highAtrEval[0].penaltyPoints).toBe(0);
    expect(highAtrEval[0].metrics.calmThresholdUsd).toBe(5.4);
    expect(highAtrEval[0].metrics.missedOpportunityThresholdUsd).toBe(10.8);

    // Low ATR (2): clamped safely at calmThresholdUsd=1.5 and missedOpportunityThresholdUsd=3.0
    const lowAtrMissed = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-ATR-LOW',
      intendedDirection: 'BUY',
      priceAtDecision: 2700,
      priceAfterHorizon: 2704,
      spreadAtDecisionUsd: 0.35,
      atr14: 2,
      evaluationMode: 'SHADOW',
      targetMinds: ['CEO-001'],
    });
    expect(lowAtrMissed[0].metrics.calmThresholdUsd).toBe(1.5);
    expect(lowAtrMissed[0].metrics.missedOpportunityThresholdUsd).toBe(3.0);
    expect(lowAtrMissed[0].penaltyPoints).toBeGreaterThan(0);

    // Learning diagnostics counters update cleanly on recorded mirror/hook failures
    const before = getLearningErrorDiagnostics();
    recordLearningMirrorFailure(new Error('Simulated PG timeout'));
    recordLearningHookFailure('testHook', new Error('Simulated hook failure'));
    const after = getLearningErrorDiagnostics();
    expect(after.learningMirrorFailures).toBe(before.learningMirrorFailures + 1);
    expect(after.learningHookFailures).toBe(before.learningHookFailures + 1);
    expect(after.lastLearningError).toContain('Simulated hook failure');
    expect(after.lastLearningErrorAt).toBeTruthy();
  });
});
