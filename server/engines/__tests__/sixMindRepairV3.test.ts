import os from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, getDatabaseFilePath, initDatabase } from '../../db.ts';
import {
  ALL_MEMORY_EVIDENCE_STATUSES,
  ALLOWED_LEARNING_MINDS,
  REWARD_CONFIG_VERSION,
  auditHistoricalLearningIntegrity,
  buildMindMemoryContextHints,
  computeMetaLearningMetrics,
  detectAndFlagMemoryConflicts,
  ensureMindLearningBaselines,
  evaluateCounterfactualWaitCycles,
  evaluateDriftRecoveryEligibility,
  evaluateMindDriftState,
  evaluateMissingClosedPaperTrades,
  getMindLearningOverview,
  isMarketClosedOrStaleReason,
  isValidMemoryEvidenceStatus,
  reclassifyMindMemoryStatus,
  recordInstitutionalLesson,
  retrieveContextualMindMemory,
  scoreClosedTradeMultiDimensional,
} from '../mindShadowLearningEngine.ts';
import {
  ensureMindLearningSqliteSchema,
  getActiveWeightVersion,
  insertDriftEvent,
  insertRewardEvaluation,
  listMindLearningMemory,
  listRewardEvaluations,
} from '../../persistence/mindLearningPostgres.ts';

describe('Six Minds Complete Learning Repair V3 Regression Suite', () => {
  beforeAll(() => {
    expect(getDatabaseFilePath().startsWith(os.tmpdir())).toBe(true);
    initDatabase();
    ensureMindLearningSqliteSchema();
    ensureMindLearningBaselines();
  });

  it('produces specialized distinct WAIT rewards across all six minds under missed opportunity and adverse protection', () => {
    const missedCycleId = `CYC-V3-MISSED-${Date.now()}`;
    const missedEvals = evaluateCounterfactualWaitCycles({
      cycleId: missedCycleId,
      intendedDirection: 'BUY',
      priceAtDecision: 2650.0,
      priceAfterHorizon: 2662.0,
      spreadAtDecisionUsd: 0.35,
      atr14: 2.5,
      regimeLabel: 'TRENDING_UP',
      waitReason: 'NO_SIGNAL_THRESHOLD',
      hardGovernanceBlocked: false,
      evaluationMode: 'ACTIVE',
    });

    expect(missedEvals).toHaveLength(6);
    const missedScores = missedEvals.map((e) => e.netScore);
    const uniqueMissedScores = new Set(missedScores.map((s) => s.toFixed(4)));
    expect(uniqueMissedScores.size).toBeGreaterThanOrEqual(4);
    for (const e of missedEvals) {
      expect(e.metrics.rewardConfigVersion).toBe(REWARD_CONFIG_VERSION);
      expect(e.outcomeClassification).toBe('MISSED_OPPORTUNITY');
    }

    const protectedCycleId = `CYC-V3-PROT-${Date.now()}`;
    const protEvals = evaluateCounterfactualWaitCycles({
      cycleId: protectedCycleId,
      intendedDirection: 'BUY',
      priceAtDecision: 2650.0,
      priceAfterHorizon: 2641.0,
      spreadAtDecisionUsd: 0.35,
      atr14: 2.5,
      regimeLabel: 'VOLATILE',
      waitReason: 'HIGH_SPREAD_WAIT',
      hardGovernanceBlocked: false,
      evaluationMode: 'ACTIVE',
    });

    expect(protEvals).toHaveLength(6);
    const uniqueProtScores = new Set(protEvals.map((e) => e.netScore.toFixed(4)));
    expect(uniqueProtScores.size).toBeGreaterThanOrEqual(4);
    for (const e of protEvals) {
      expect(e.rewardPoints).toBeGreaterThan(0);
      expect(e.penaltyPoints).toBe(0);
    }
  });

  it('blocks rewarding neutral waits (< $0.05 move) and market-closed / stale waits as UNRESOLVED', () => {
    expect(isMarketClosedOrStaleReason('MARKET_CLOSED: عطلة نهاية الأسبوع')).toBe(true);
    expect(isMarketClosedOrStaleReason('FEED_STALE_QUOTE')).toBe(true);
    expect(isMarketClosedOrStaleReason('NORMAL_SPREAD_HOLD')).toBe(false);

    const neutral = evaluateCounterfactualWaitCycles({
      cycleId: `CYC-V3-NEUTRAL-${Date.now()}`,
      intendedDirection: 'BUY',
      priceAtDecision: 2650.0,
      priceAfterHorizon: 2650.02,
      atr14: 2.0,
      waitReason: 'NORMAL_WAIT',
      evaluationMode: 'ACTIVE',
    });
    expect(neutral).toHaveLength(6);
    for (const e of neutral) {
      expect(e.outcomeClassification).toBe('UNRESOLVED');
      expect(e.rewardPoints).toBe(0);
      expect(e.penaltyPoints).toBe(0);
      expect(e.netScore).toBe(0);
    }

    const closed = evaluateCounterfactualWaitCycles({
      cycleId: `CYC-V3-CLOSED-${Date.now()}`,
      intendedDirection: 'BUY',
      priceAtDecision: 2650.0,
      priceAfterHorizon: 2665.0,
      atr14: 2.0,
      waitReason: 'MARKET_CLOSED: weekend',
      evaluationMode: 'ACTIVE',
    });
    expect(closed).toHaveLength(6);
    for (const e of closed) {
      expect(e.outcomeClassification).toBe('UNRESOLVED');
      expect(e.outcomePnl).toBeNull();
      expect(e.netScore).toBe(0);
      expect(e.metrics.provenance).toBe('MISSING_DATA');
    }
  });

  it('guards MGR-002 against awarding full regime alignment bonus when regime is UNKNOWN', () => {
    const known = scoreClosedTradeMultiDimensional('MGR-002', {
      tradeId: 'TRD-V3-KNOWN',
      direction: 'BUY',
      entryPrice: 2650,
      exitPrice: 2660,
      stopLoss: 2645,
      takeProfit: 2665,
      netPnl: 40,
      regimeLabel: 'TRENDING_UP',
      evaluationMode: 'ACTIVE',
    });
    const unknown = scoreClosedTradeMultiDimensional('MGR-002', {
      tradeId: 'TRD-V3-UNKNOWN',
      direction: 'BUY',
      entryPrice: 2650,
      exitPrice: 2660,
      stopLoss: 2645,
      takeProfit: 2665,
      netPnl: 40,
      regimeLabel: 'UNKNOWN',
      evaluationMode: 'ACTIVE',
    });

    expect(unknown.rewardPoints).toBeLessThan(known.rewardPoints);
    expect(unknown.reason).toContain('UNKNOWN');
  });

  it('supports all 6 memory evidence statuses, expiry to OUTDATED_KNOWLEDGE, reuse tracking, and confirmation guard', () => {
    expect(ALL_MEMORY_EVIDENCE_STATUSES).toHaveLength(6);
    for (const s of ALL_MEMORY_EVIDENCE_STATUSES) {
      expect(isValidMemoryEvidenceStatus(s)).toBe(true);
    }
    expect(isValidMemoryEvidenceStatus('FABRICATED_STATUS')).toBe(false);

    const keyPrefix = `V3-MEM-${Date.now()}`;
    recordInstitutionalLesson({
      mindId: 'CEO-001',
      category: 'CAUSAL_LESSON',
      memoryKey: `${keyPrefix}-HYP`,
      title: 'Hypothesis lesion',
      summary: 'Single unverified hypothesis',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
      evidenceId: 'EV-1',
    });

    // Cannot promote directly to CONFIRMED_LESSON without validationRunId or >=3 evidenceIds
    expect(() =>
      reclassifyMindMemoryStatus({
        mindId: 'CEO-001',
        category: 'CAUSAL_LESSON',
        memoryKey: `${keyPrefix}-HYP`,
        targetStatus: 'CONFIRMED_LESSON',
        reason: 'Attempted premature promotion',
        actorId: 'TEST_ACTOR',
      })
    ).toThrow(/MEMORY_CONFIRMATION_BLOCKED/);

    // Record rejected & expired lessons
    recordInstitutionalLesson({
      mindId: 'CEO-001',
      category: 'CAUSAL_LESSON',
      memoryKey: `${keyPrefix}-REJ`,
      title: 'Rejected pattern',
      summary: 'Disproved during replay',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
    });
    reclassifyMindMemoryStatus({
      mindId: 'CEO-001',
      category: 'CAUSAL_LESSON',
      memoryKey: `${keyPrefix}-REJ`,
      targetStatus: 'REJECTED_LESSON',
      reason: 'Disproved in out-of-sample test',
      actorId: 'TEST_ACTOR',
    });
    recordInstitutionalLesson({
      mindId: 'CEO-001',
      category: 'CAUSAL_LESSON',
      memoryKey: `${keyPrefix}-EXP`,
      title: 'Expired pattern',
      summary: 'Past expiry timestamp',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
      expiresAt: '2020-01-01T00:00:00.000Z',
    });

    detectAndFlagMemoryConflicts('CEO-001');
    const allRecs = listMindLearningMemory('CEO-001');
    const expiredRec = allRecs.find((r) => r.memoryKey === `${keyPrefix}-EXP`);
    expect(expiredRec?.evidenceStatus).toBe('OUTDATED_KNOWLEDGE');
    expect(expiredRec?.staleFlag).toBe(true);

    const rejectedRec = allRecs.find((r) => r.memoryKey === `${keyPrefix}-REJ`);
    expect(rejectedRec?.evidenceStatus).toBe('REJECTED_LESSON');

    const hints = buildMindMemoryContextHints({
      mindId: 'CEO-001',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
      trackReuse: true,
      limit: 10,
    });
    expect(hints).toBeDefined();

    const retrieved = retrieveContextualMindMemory({
      mindId: 'CEO-001',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
      trackReuse: true,
      limit: 20,
    });
    expect(retrieved.some((r) => r.memoryKey === `${keyPrefix}-REJ`)).toBe(false);
    expect(retrieved.some((r) => r.memoryKey === `${keyPrefix}-EXP`)).toBe(false);

    const hypAfterReuse = listMindLearningMemory('CEO-001').find((r) => r.memoryKey === `${keyPrefix}-HYP`);
    expect(Number((hypAfterReuse?.memoryValue as Record<string, unknown>)?.retrievalCount ?? 0)).toBeGreaterThanOrEqual(1);
  });

  it('classifies legacy shared WAIT contamination in drift checks and enforces strict recovery eligibility', () => {
    const activeEmp006 = getActiveWeightVersion('EMP-006')!;
    for (let i = 0; i < 6; i++) {
      const score = i < 3 ? 1.5 : -4;
      insertRewardEvaluation({
        id: `EV-LEGACY-V3-${Date.now()}-${i}`,
        mindId: 'EMP-006',
        weightVersionId: activeEmp006.id,
        evaluationMode: 'ACTIVE',
        sourceType: 'COUNTERFACTUAL_WAIT',
        sourceRefId: `CYC-LEGACY-${i}`,
        outcomeClassification: i < 3 ? 'CORRECT_WAIT' : 'MISSED_OPPORTUNITY',
        outcomePnl: i < 3 ? 10 : -20,
        rewardPoints: i < 3 ? score : 0,
        penaltyPoints: i < 3 ? 0 : 4,
        netScore: score,
        regimeLabel: 'TRENDING_UP',
        reason: 'legacy shared wait',
        metrics: {}, // intentionally missing rewardConfigVersion => legacy shared wait
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId: 'DS-V3-LEGACY-WAIT',
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        evidenceHash: `hash-legacy-wait-v3-${i}`,
        createdAt: new Date(Date.now() - (10 - i) * 1000).toISOString(),
      });
    }

    const drift = evaluateMindDriftState('EMP-006');
    expect(drift.details.sharedWaitContamination).toBe(true);
    expect(drift.details.driftCause).toBe('LEGACY_SHARED_WAIT_CONTAMINATION');
    expect(drift.dataQualityScore).toBe(0.45);

    insertDriftEvent({
      id: `DRIFT-PAUSE-V3-${Date.now()}`,
      mindId: 'EMP-005',
      driftState: 'DEGRADED_PAUSE_LEARNING',
      psiScore: 0.4,
      ksStat: 0.4,
      rewardDriftZ: -3.2,
      calibrationDecay: 0.25,
      dataQualityScore: 0.45,
      actionTaken: 'PAUSE_LEARNING',
      details: { driftCause: 'LEGACY_SHARED_WAIT_CONTAMINATION' },
      createdAt: new Date().toISOString(),
    });
    const rec = evaluateDriftRecoveryEligibility('EMP-005');
    expect(rec.mindId).toBe('EMP-005');
    expect(rec.currentState).toBe('DEGRADED_PAUSE_LEARNING');
    expect(rec.eligibleForManualRecovery).toBe(false);
    expect(rec.blockers.length).toBeGreaterThan(0);
  });

  it('idempotently evaluates missing closed paper trades without fabricating missing fields', () => {
    const unverifiedTradeId = `POS-V3-UNVERIFIED-${Date.now()}`;
    const verifiedTradeId = `POS-V3-BACKFILL-${Date.now()}`;
    const now = new Date().toISOString();
    const acct = db.prepare(`SELECT id FROM accounts LIMIT 1`).get() as { id: string } | undefined;
    const accountId = acct?.id ?? 'ACC-V3-TEST';
    if (!acct) {
      db.prepare(
        `INSERT OR IGNORE INTO accounts (id, label, broker, mode, balance, equity, currency, updated_at)
         VALUES (?, 'V3 Test Account', 'DEMO', 'DEMO', 10000, 10000, 'USD', ?)`
      ).run(accountId, now);
    }
    db.prepare(
      `INSERT INTO positions (id, account_id, symbol, direction, lots, open_price, close_price, stop_loss, take_profit, realized_pnl, spread, status, opened_at, closed_at, price_source)
       VALUES (?, ?, 'XAUUSD', 'BUY', 0.1, 2650.0, 2645.0, 2645.0, 2665.0, -50.0, 0.35, 'CLOSED_SL', ?, ?, 'TEST_FEED')`
    ).run(unverifiedTradeId, accountId, now, now);
    db.prepare(
      `INSERT INTO positions (id, account_id, symbol, direction, lots, open_price, close_price, stop_loss, take_profit, realized_pnl, spread, status, opened_at, closed_at, price_source)
       VALUES (?, ?, 'XAUUSD', 'BUY', 0.1, 2650.0, 2645.0, 2645.0, 2665.0, -50.0, 0.35, 'CLOSED_SL', ?, ?, 'Deriv WebSocket (frxXAUUSD)')`
    ).run(verifiedTradeId, accountId, now, now);

    const first = evaluateMissingClosedPaperTrades({ evaluationMode: 'ACTIVE', limit: 50 });
    expect(first.skippedUnverifiedSource).toBeGreaterThanOrEqual(1);
    expect(first.evaluatedTradesCount).toBeGreaterThanOrEqual(1);
    expect(first.recordsCreated).toBeGreaterThanOrEqual(6);

    const second = evaluateMissingClosedPaperTrades({ evaluationMode: 'ACTIVE', limit: 50 });
    expect(second.recordsCreated).toBe(0);
    expect(second.skippedAlreadyEvaluated).toBeGreaterThanOrEqual(1);

    const ceoEvals = listRewardEvaluations('CEO-001', 100);
    expect(ceoEvals.some((e) => e.sourceType === 'CLOSED_TRADE' && e.sourceRefId === verifiedTradeId)).toBe(true);
    expect(ceoEvals.some((e) => e.sourceType === 'CLOSED_TRADE' && e.sourceRefId === unverifiedTradeId)).toBe(false);
  });

  it('exposes honest architecture type, integrity audit, and provenance summaries across overview and meta metrics', () => {
    const audit = auditHistoricalLearningIntegrity();
    expect(audit.architectureType).toBe('BOUNDED_RULE_BASED_HEURISTIC_ADJUSTMENT');
    expect(audit.isDeepLearning).toBe(false);
    expect(audit.perMind).toHaveLength(6);

    const overview = getMindLearningOverview();
    expect(overview).toHaveLength(ALLOWED_LEARNING_MINDS.length);
    for (const m of overview) {
      expect(m.rewardConfigVersion).toBe(REWARD_CONFIG_VERSION);
      expect(m.stressProvenanceSummary).toBeDefined();
      expect(typeof m.driftCause).toBe('string');
      expect(typeof m.historicalUnverifiedPromotion).toBe('boolean');
      expect(typeof m.memorySummary.totalRetrievals).toBe('number');
    }

    const meta = computeMetaLearningMetrics();
    expect(typeof meta.aggregate.totalHistoricalUnverifiedPromotions).toBe('number');
  });
});
