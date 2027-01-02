import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  auditLegacyLearningEvidence,
  classifyEvidenceProvenance,
  computeEvidenceHash,
  countVerifiedRewardEvaluationsForMind,
  countVerifiedShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  evaluateEvidenceGate,
  getActiveWeightVersion,
  insertChallengerReview,
  insertRewardEvaluation,
  insertShadowComparison,
  insertStressSimulation,
  insertValidationRun,
  insertWeightVersion,
  resetObservedPgMaxVersions,
  type LearningMindId,
} from '../../persistence/mindLearningPostgres.ts';
import { runCandidateStatisticalValidation } from '../learningStatisticalValidator.ts';
import {
  computeMetaLearningMetrics,
  evaluateMindDriftState,
  runIndependentChallengerReview,
} from '../mindChallengerAndMetaEngine.ts';
import {
  backfillUnresolvedCounterfactualWaitsAndComparisons,
  evaluateClosedTradeV2,
  evaluateMissingClosedPaperTrades,
} from '../mindRewardAndCounterfactualEngine.ts';
import {
  assertEmp005ZeroExecutionAuthority,
  computeWeightVersionHash,
  ensureMindLearningBaselines,
  getActiveMindWeights,
  invalidateMindWeightsCache,
  MIND_LEARNING_PROFILES,
  MIND_WEIGHT_SPECS,
  promoteOrRollbackMindWeights,
  recordShadowComparison,
  runWorstCaseStressForCandidate,
  updateShadowWeightsBounded,
} from '../mindShadowLearningEngine.ts';
import { runHonestStressScenarioReplay } from '../mindStressReplayEngine.ts';

function clearTestTables(): void {
  db.prepare(`DELETE FROM pg_mind_sync_outbox`).run();
  db.prepare(`DELETE FROM pg_mind_drift_events`).run();
  db.prepare(`DELETE FROM pg_mind_challenger_reviews`).run();
  db.prepare(`DELETE FROM pg_mind_validation_runs`).run();
  db.prepare(`DELETE FROM pg_mind_pending_deltas`).run();
  db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
  db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
  db.prepare(`DELETE FROM pg_mind_learning_memory`).run();
  db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
  db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
  db.prepare(`DELETE FROM autonomous_cycles`).run();
  db.prepare(`DELETE FROM market_data`).run();
  db.prepare(`DELETE FROM positions`).run();
  db.prepare(`UPDATE accounts SET balance = 10000, equity = 10000, available_margin = 10000, connection_status = 'DEMO_ACTIVE' WHERE id = 'ACC-PRIMARY'`).run();
}

function createShadowCandidate(mindId: LearningMindId = 'CEO-001') {
  ensureMindLearningBaselines();
  const res = updateShadowWeightsBounded(mindId, {
    evaluationMode: 'SHADOW',
    proposedDeltas: { confidenceThreshold: 1, defensiveWaitBias: 0.01 },
    changeReason: 'Test shadow candidate for evidence integrity verification',
  });
  return res.version;
}

function seedVerifiedRealEvidence(mindId: LearningMindId, candidateId: string, activeId: string, count = 16) {
  const source = 'Deriv WebSocket (frxXAUUSD)';
  const datasetId = 'MARKET_DATA_XAUUSD_M15_VERIFIED_TEST';
  const now = new Date().toISOString();
  for (let i = 0; i < count; i++) {
    const tradeId = `TRD-VER-${mindId}-${i}`;
    evaluateClosedTradeV2({
      tradeId,
      direction: 'BUY',
      entryPrice: 2650 + i * 0.5,
      exitPrice: 2658 + i * 0.5,
      stopLoss: 2645 + i * 0.5,
      takeProfit: 2662 + i * 0.5,
      netPnl: 38 + (i % 5) * 4,
      spreadAtEntryUsd: 0.25,
      slippageUsd: 0.05,
      confidenceAtEntry: 78,
      holdMinutes: 25,
      closedReason: 'TP',
      regimeLabel: i % 2 === 0 ? 'TRENDING_BULL' : 'EXPANSION',
      evaluationMode: 'SHADOW',
      targetMinds: [mindId],
      weightVersionIdOverride: candidateId,
      candleSource: source,
      priceSource: source,
      datasetId,
      claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
    if (i < 12) {
      const cmpHash = computeEvidenceHash({ mindId, tradeId, datasetId, source, i });
      insertShadowComparison({
        id: `MSC-VER-${mindId}-${i}`,
        mindId,
        cycleOrTradeId: tradeId,
        activeVersionId: activeId,
        shadowVersionId: candidateId,
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        diverged: true,
        activeConfidence: 55,
        shadowConfidence: 78,
        simulatedPnlDelta: 22 + (i % 4) * 5,
        provenance: 'DETERMINISTIC_BAR_REPLAY',
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId,
        candleSource: source,
        evaluationHorizon: '30m',
        evaluatedAt: now,
        evidenceHash: cmpHash,
        counterfactualDetails: { status: 'REPLAYED' },
        details: { verifiedTest: true },
        createdAt: new Date(Date.now() - (count - i) * 60_000).toISOString(),
      });
    }
  }
}

function seedSyntheticEvidence(mindId: LearningMindId, candidateId: string, activeId: string, count = 16) {
  const now = new Date().toISOString();
  for (let i = 0; i < count; i++) {
    const tradeId = `TRD-SYN-${mindId}-${i}`;
    evaluateClosedTradeV2({
      tradeId,
      direction: 'BUY',
      entryPrice: 2650,
      exitPrice: 2662,
      stopLoss: 2645,
      takeProfit: 2665,
      netPnl: 55,
      spreadAtEntryUsd: 0.2,
      confidenceAtEntry: 80,
      closedReason: 'TP',
      regimeLabel: 'TRENDING_BULL',
      evaluationMode: 'SHADOW',
      targetMinds: [mindId],
      weightVersionIdOverride: candidateId,
      candleSource: 'DEMO SYNTHETIC DATASET',
      isDemo: true,
      isSynthetic: true,
    });
    if (i < 12) {
      insertShadowComparison({
        id: `MSC-SYN-${mindId}-${i}`,
        mindId,
        cycleOrTradeId: tradeId,
        activeVersionId: activeId,
        shadowVersionId: candidateId,
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        diverged: true,
        activeConfidence: null,
        shadowConfidence: null,
        simulatedPnlDelta: 45,
        provenance: 'LIVE_CYCLE_SHADOW_COMPARE',
        evidenceProvenance: 'SYNTHETIC',
        datasetId: null,
        candleSource: 'DEMO SYNTHETIC DATASET',
        evaluationHorizon: '30m',
        evaluatedAt: now,
        evidenceHash: computeEvidenceHash({ syn: true, i }),
        counterfactualDetails: {},
        details: { isSynthetic: true },
        createdAt: new Date(Date.now() - (count - i) * 60_000).toISOString(),
      });
    }
  }
}

describe('Six-Mind Real Evidence Integrity Repair (12 Mandatory Gates)', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    resetObservedPgMaxVersions();
    invalidateMindWeightsCache();
    clearTestTables();
    ensureMindLearningBaselines();
  });

  it('1. SYN cannot create promotion-eligible Reward evaluations', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const candidate = createShadowCandidate('CEO-001');
    seedSyntheticEvidence('CEO-001', candidate.id, active.id, 16);

    expect(countVerifiedRewardEvaluationsForMind('CEO-001', candidate.id, 'SHADOW')).toBe(0);
    expect(countVerifiedShadowComparisonsForMind('CEO-001', candidate.id, active.id)).toBe(0);

    // Unverified closed position in positions table must also be skipped
    db.prepare(
      `INSERT INTO positions (id, account_id, symbol, direction, lots, open_price, close_price, stop_loss, take_profit, realized_pnl, status, opened_at, closed_at, price_source)
       VALUES ('POS-DEMO-1', 'ACC-PRIMARY', 'XAUUSD', 'BUY', 0.05, 2650, 2655, 2645, 2660, 25, 'CLOSED_TP', ?, ?, 'DEMO SYNTHETIC DATASET')`
    ).run(new Date(Date.now() - 3600_000).toISOString(), new Date().toISOString());

    const backfill = evaluateMissingClosedPaperTrades({ evaluationMode: 'SHADOW', targetMinds: ['CEO-001'] });
    expect(backfill.evaluatedTradesCount).toBe(0);
    expect(backfill.skippedUnverifiedSource).toBe(1);
  });

  it('2. SYN cannot pass Statistical Validation', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const candidate = createShadowCandidate('CEO-001');
    seedSyntheticEvidence('CEO-001', candidate.id, active.id, 18);

    const val = runCandidateStatisticalValidation('CEO-001', candidate.id, { persistStatusTransition: false });
    expect(val.passed).toBe(false);
    expect(val.evidenceProvenance).toBe('SYNTHETIC');
    expect(val.sampleSize).toBe(0);
    expect(val.pairedCount).toBe(0);
    expect(Number(val.details.excludedSyntheticCount)).toBeGreaterThanOrEqual(18);
    expect(val.details.statisticalStatus).toBe('PROVENANCE_REJECTED');
  });

  it('3. SYN cannot pass Challenger Review', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const candidate = createShadowCandidate('CEO-001');
    seedSyntheticEvidence('CEO-001', candidate.id, active.id, 18);

    const ch = runIndependentChallengerReview('CEO-001', candidate.id, { persistStatusTransition: false });
    expect(ch.verdict).toBe('REJECTED');
    expect(ch.evidenceProvenance).toBe('SYNTHETIC');
    expect(Number(ch.details.excludedSyntheticCount)).toBeGreaterThanOrEqual(18);
    expect(ch.riskFlags.some((f) => f.includes('PROVENANCE_EXCLUDED_SYNTHETIC'))).toBe(true);
  });

  it('4. SYN cannot pass Promotion even with passing SYNTHETIC_SCENARIO or BLOCK_BOOTSTRAP_MC stress', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const candidate = createShadowCandidate('CEO-001');
    seedSyntheticEvidence('CEO-001', candidate.id, active.id, 18);

    const stressSyn = runWorstCaseStressForCandidate('CEO-001', candidate.id, undefined, {
      preferSyntheticOnly: true,
    });
    expect(stressSyn.simulations.every((s) => s.evidenceProvenance === 'SYNTHETIC')).toBe(true);

    const promo = promoteOrRollbackMindWeights('CEO-001', candidate.id, 'TEST_ACTOR');
    expect(promo.promoted).toBe(false);
    expect(promo.blockedBy).toContain('PROVENANCE_GATE');

    // BLOCK_BOOTSTRAP_MC must also be classified as SYNTHETIC for promotion evidence
    const customReplay = runHonestStressScenarioReplay({
      mindId: 'CEO-001',
      candidateId: candidate.id,
      candidateWeights: candidate.weights,
      weightsValid: true,
      scenarioCode: 'WORST_CONSECUTIVE_CLUSTER',
      scenarioLabel: 'Cluster Test',
      limits: { maxTotalDrawdownPct: 20, maxRiskPerTradePct: 1, equity: 10000 },
      customTrades: Array.from({ length: 10 }, (_, idx) => ({ netPnl: idx % 2 === 0 ? 15 : -8, costs: 0.4 })),
    });
    expect(customReplay.provenance).toBe('BLOCK_BOOTSTRAP_MC');
    expect(customReplay.evidenceProvenance).toBe('SYNTHETIC');
  });

  it('5. UNKNOWN provenance cannot pass any promotion gate', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const candidate = createShadowCandidate('CEO-001');

    // Legacy / missing provenance defaults to UNKNOWN
    for (let i = 0; i < 16; i++) {
      evaluateClosedTradeV2({
        tradeId: `TRD-UNK-${i}`,
        direction: 'BUY',
        entryPrice: 2650,
        exitPrice: 2660,
        stopLoss: 2645,
        takeProfit: 2662,
        netPnl: 40,
        confidenceAtEntry: 75,
        closedReason: 'TP',
        evaluationMode: 'SHADOW',
        targetMinds: ['CEO-001'],
        weightVersionIdOverride: candidate.id,
      });
      if (i < 12) {
        recordShadowComparison({
          mindId: 'CEO-001',
          cycleOrTradeId: `TRD-UNK-${i}`,
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          simulatedPnlDelta: 20,
        });
      }
    }

    expect(countVerifiedRewardEvaluationsForMind('CEO-001', candidate.id, 'SHADOW')).toBe(0);
    expect(countVerifiedShadowComparisonsForMind('CEO-001', candidate.id, active.id)).toBe(0);

    const val = runCandidateStatisticalValidation('CEO-001', candidate.id, { persistStatusTransition: false });
    expect(val.passed).toBe(false);
    expect(val.evidenceProvenance).toBe('UNKNOWN');

    const ch = runIndependentChallengerReview('CEO-001', candidate.id, { persistStatusTransition: false });
    expect(ch.verdict).toBe('REJECTED');
    expect(ch.evidenceProvenance).toBe('UNKNOWN');

    const promo = promoteOrRollbackMindWeights('CEO-001', candidate.id, 'TEST_ACTOR');
    expect(promo.promoted).toBe(false);
    expect(promo.blockedBy).toContain('PROVENANCE_GATE');
  });

  it('6. Unverified HIST (missing source, datasetId, hash, or invalid OHLC) is rejected', () => {
    const missingDataset = classifyEvidenceProvenance({
      claimedProvenance: 'REAL_HISTORICAL_VERIFIED',
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: null,
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
    expect(missingDataset.provenance).toBe('UNKNOWN');

    const badOhlc = classifyEvidenceProvenance({
      claimedProvenance: 'REAL_HISTORICAL_VERIFIED',
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: 'DS-1',
      ohlcValid: false,
      noLookahead: true,
      horizonComplete: true,
    });
    expect(badOhlc.provenance).toBe('UNKNOWN');

    const gateMissingHash = evaluateEvidenceGate({
      stage: 'PROMOTION',
      evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: 'DS-1',
      evidenceHash: null,
    });
    expect(gateMissingHash.allowed).toBe(false);
    expect(gateMissingHash.status).toBe('INVALID_PROVENANCE_METADATA');
  });

  it('7. Verified HIST is accepted ONLY when source + OHLC + no-lookahead + complete horizon + hash are all valid', () => {
    const active = getActiveWeightVersion('MGR-001')!;
    const candidate = createShadowCandidate('MGR-001');
    seedVerifiedRealEvidence('MGR-001', candidate.id, active.id, 16);

    expect(countVerifiedRewardEvaluationsForMind('MGR-001', candidate.id, 'SHADOW')).toBe(16);
    expect(countVerifiedShadowComparisonsForMind('MGR-001', candidate.id, active.id)).toBe(12);

    const val = runCandidateStatisticalValidation('MGR-001', candidate.id, { persistStatusTransition: false });
    expect(val.evidenceProvenance).toBe('REAL_HISTORICAL_VERIFIED');
    expect(Number(val.details.excludedSyntheticCount)).toBe(0);
    expect(Number(val.details.excludedUnknownCount)).toBe(0);
    expect(val.sampleSize).toBe(16);
    expect(val.pairedCount).toBe(12);

    // Drift also accepts verified real evidence and records excluded counts
    const drift = evaluateMindDriftState('MGR-001');
    expect(drift.details.excludedByProvenanceCount).toBe(0);
  });

  it('8. Comparisons never mix the 6 minds (no CEO-001 fallback during counterfactual backfill)', () => {
    const now = Date.now();
    const decisionTs = now - 60 * 60_000;
    const cycleId = 'CYC-ISOLATE-1';
    const baseActive = getActiveWeightVersion('CEO-001')!;

    db.prepare(
      `INSERT INTO autonomous_cycles (id, trigger_source, status, signal, confidence, market_price, market_regime, audit_approval_status, trade_skip_reason, started_at, completed_at, steps_json)
       VALUES (?, 'SCHEDULER', 'COMPLETED', 'WAIT', 65, 2650, 'TRENDING_BULL', 'APPROVED', 'MIND_WAIT', ?, ?, '[]')`
    ).run(cycleId, new Date(decisionTs).toISOString(), new Date(decisionTs).toISOString());

    // Valid real historical horizon bar (+$12 move)
    db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, is_demo, data_source)
       VALUES ('XAUUSD', 'M15', ?, 2650, 2663, 2649, 2662, 100, 0.3, 0, 'Deriv WebSocket (frxXAUUSD)')`
    ).run(decisionTs + 15 * 60_000);

    // Only CEO-001 has rawSignal='BUY'; peer minds have NO comparison row and must stay WAIT (never inherit CEO-001's BUY)
    insertShadowComparison({
      id: 'MSC-CEO-ISO',
      mindId: 'CEO-001',
      cycleOrTradeId: cycleId,
      activeVersionId: baseActive.id,
      shadowVersionId: baseActive.id,
      activeDecision: 'WAIT',
      shadowDecision: 'WAIT',
      diverged: false,
      activeConfidence: null,
      shadowConfidence: null,
      simulatedPnlDelta: null,
      provenance: 'LIVE_CYCLE_SHADOW_COMPARE',
      evidenceProvenance: 'LIVE_MARKET_VERIFIED',
      datasetId: `DS-${cycleId}`,
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      evidenceHash: computeEvidenceHash({ cycleId, mind: 'CEO-001' }),
      details: { rawSignal: 'BUY', atr14: 4.0 },
      createdAt: new Date(decisionTs).toISOString(),
    });

    const out = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-CURRENT',
      currentMarketPrice: 2662,
      spreadUsd: 0.3,
      atr14: 4.0,
      horizonMs: 30 * 60_000,
      evaluationMode: 'SHADOW',
    });

    const ceoRec = out.waitEvaluationRecords.find((r) => r.mindId === 'CEO-001');
    const mgrRec = out.waitEvaluationRecords.find((r) => r.mindId === 'MGR-001');
    expect(ceoRec?.metrics.intendedDirection).toBe('BUY');
    expect(mgrRec?.metrics.intendedDirection).toBe('WAIT');
    expect(ceoRec?.evidenceProvenance).toBe('REAL_HISTORICAL_VERIFIED');
    expect(mgrRec?.evidenceProvenance).toBe('REAL_HISTORICAL_VERIFIED');
  });

  it('9. Meta-learning metrics exclude synthetic/unverified records and return INSUFFICIENT_EVIDENCE when verified=0', () => {
    const active = getActiveWeightVersion('EMP-006')!;
    const spec = MIND_WEIGHT_SPECS['EMP-006'];
    const synSimId = 'MSS-SYN-META-1';
    const valId = 'MVR-SYN-META-1';
    const chId = 'MCR-SYN-META-1';
    const v2Id = 'MWV-EMP-006-V2-META';
    const now = new Date().toISOString();

    insertStressSimulation({
      id: synSimId,
      mindId: 'EMP-006',
      candidateVersionId: v2Id,
      scenarioCode: 'SYN_TEST',
      scenarioLabel: 'Synthetic',
      passed: true,
      worstDrawdownPct: 1.5,
      worstLossUsd: 40,
      riskCapBreached: false,
      costMultiplier: 3,
      provenance: 'SYNTHETIC_SCENARIO',
      evidenceProvenance: 'SYNTHETIC',
      details: {},
      createdAt: now,
    });
    insertValidationRun({
      id: valId,
      mindId: 'EMP-006',
      candidateVersionId: v2Id,
      baselineVersionId: active.id,
      passed: true,
      sampleSize: 20,
      pairedCount: 15,
      pValue: 0.01,
      fdrQValue: 0.02,
      ciLow: 0.2,
      ciHigh: 1.0,
      wilcoxonStat: 1,
      dsr: 0.8,
      pbo: 0.1,
      brierScore: 0.15,
      ece: 0.05,
      costStressPassed: true,
      reproducibilityHash: 'abc',
      evidenceProvenance: 'SYNTHETIC',
      details: {},
      createdAt: now,
    });
    insertChallengerReview({
      id: chId,
      mindId: 'EMP-006',
      candidateVersionId: v2Id,
      verdict: 'PASSED',
      riskFlags: [],
      concentrationScore: 0.1,
      singleWeightSensitivity: 0.2,
      costCollapseFlag: false,
      temporalInstabilityScore: 0.1,
      leakageFlags: [],
      evidenceProvenance: 'SYNTHETIC',
      details: {},
      createdAt: now,
    });
    insertWeightVersion({
      id: v2Id,
      mindId: 'EMP-006',
      versionNumber: 2,
      parentVersionId: active.id,
      status: 'ARCHIVED',
      validationRunId: valId,
      challengerRunId: chId,
      lastStressSimId: synSimId,
      weights: { ...spec.defaultWeights },
      bounds: { ...spec.bounds },
      rewardScoreAtSave: 1,
      mgr003Cleared: true,
      mgr004Cleared: true,
      sha256Hash: computeWeightVersionHash({
        mindId: 'EMP-006',
        versionNumber: 2,
        parentVersionId: active.id,
        weights: { ...spec.defaultWeights },
        bounds: { ...spec.bounds },
      }),
      changeReason: 'Synthetic historical promoted record',
      promotedBy: 'LEGACY_TEST',
      createdAt: now,
      promotedAt: now,
    });

    const meta = computeMetaLearningMetrics();
    expect(meta.metaStatus).toBe('INSUFFICIENT_EVIDENCE');
    expect(meta.aggregate.verifiedPromotedCount).toBe(0);
    expect(meta.aggregate.avgFalsePromotionRate).toBeNull();
    expect(meta.aggregate.avgVersionStabilityScore).toBeNull();
    expect(meta.aggregate.excludedRecordsCount).toBe(1);
    expect(meta.aggregate.excludedByReason.SYNTHETIC_STRESS).toBe(1);
  });

  it('10. ACTIVE versions remain untouched when synthetic/unknown repair gates reject promotion', () => {
    const beforeActives = new Map(ALLOWED_LEARNING_MINDS.map((m) => [m, getActiveWeightVersion(m)!.id]));
    const cand = createShadowCandidate('EMP-007');
    seedSyntheticEvidence('EMP-007', cand.id, beforeActives.get('EMP-007')!, 16);
    const promo = promoteOrRollbackMindWeights('EMP-007', cand.id, 'TEST');
    expect(promo.promoted).toBe(false);

    for (const m of ALLOWED_LEARNING_MINDS) {
      expect(getActiveWeightVersion(m)!.id).toBe(beforeActives.get(m));
    }
  });

  it('11. EMP-005 stays strictly RESEARCH_ONLY with zero execution authority', () => {
    expect(MIND_LEARNING_PROFILES['EMP-005'].zeroExecutionAuthority).toBe(true);
    expect(() => assertEmp005ZeroExecutionAuthority('RESEARCH_CALIBRATION')).not.toThrow();
    expect(() => assertEmp005ZeroExecutionAuthority('EXECUTE_LIVE_TRADE')).toThrow();
  });

  it('12. Old records are never deleted during legacy evidence audit classification', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const cand = createShadowCandidate('CEO-001');
    seedSyntheticEvidence('CEO-001', cand.id, active.id, 3);
    seedVerifiedRealEvidence('CEO-001', cand.id, active.id, 2);

    const beforeCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations`).get() as { cnt: number }
    ).cnt;
    const audit = auditLegacyLearningEvidence();
    const afterCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations`).get() as { cnt: number }
    ).cnt;

    expect(afterCount).toBe(beforeCount);
    expect(audit.tables.pg_mind_reward_evaluations.SYNTHETIC).toBe(3);
    expect(audit.tables.pg_mind_reward_evaluations.VERIFIED_REAL).toBe(2);
    expect(audit.tables.pg_mind_reward_evaluations.excludedFromPromotion).toBeGreaterThanOrEqual(3);
  });
});
