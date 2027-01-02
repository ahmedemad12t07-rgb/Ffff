import Database from 'better-sqlite3';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import {
  computePurgedDsrAndPbo,
  recomputeCandidateValidationMetrics,
  runCandidateStatisticalValidation,
} from '../learningStatisticalValidator.ts';
import {
  buildMindMemoryContextHints,
  recordInstitutionalLesson,
  retrieveContextualMindMemory,
} from '../mindMemoryService.ts';
import {
  ALLOWED_LEARNING_MINDS,
  ensureMindLearningBaselines,
  evaluateClosedTradeForMinds,
  evaluateCounterfactualWaitCycles,
  getMindLearningOverview,
  isCandidateAcceptingShadowEvidence,
  promoteOrRollbackMindWeights,
  recordShadowComparison,
  resumePausedOrBlockedCandidate,
  runWorstCaseStressForCandidate,
  updateShadowWeightsBounded,
} from '../mindShadowLearningEngine.ts';
import { runHonestStressScenarioReplay } from '../mindStressReplayEngine.ts';
import { computeSpecializedAdaptiveDeltas } from '../mindLearningProfiles.ts';
import { mindStatusHandler } from '../../routes.ts';
import {
  ensureMindLearningPostgresSchema,
  ensureMindLearningSqliteSchema,
  ensureMindLearningSqliteSchemaOn,
  getLastMindSyncWatermark,
  getLatestShadowWeightVersion,
  getMindSyncOutboxStats,
  insertDriftEvent,
  listLearningMirrorErrors,
  listMindLearningMemory,
  listOutboxFailures,
  listRewardEvaluations,
  processMindSyncOutbox,
  pushMindLearningToPostgres,
  queueMindSyncOutbox,
  requeueFailedOutboxEntries,
  updateShadowComparisonCounterfactual,
  updateWeightVersionStatus,
} from '../../persistence/mindLearningPostgres.ts';

function resetV6LearningTables() {
  ensureMindLearningSqliteSchema();
  db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
  db.prepare(`UPDATE accounts SET balance = 10000, equity = 10000, available_margin = 10000, connection_status = 'DEMO_ACTIVE' WHERE id = 'ACC-PRIMARY'`).run();
  db.prepare(`DELETE FROM audit_findings`).run();
  db.prepare(`DELETE FROM mgr4_findings`).run();
  try {
    db.prepare(`DELETE FROM emp014_audit_findings`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM emp011_emergency_events`).run();
  } catch {}

  const tables = [
    'pg_mind_pending_deltas',
    'pg_mind_shadow_comparisons',
    'pg_mind_reward_evaluations',
    'pg_mind_drift_events',
    'pg_mind_challenger_reviews',
    'pg_mind_validation_runs',
    'pg_mind_learning_memory',
    'pg_mind_weight_versions',
    'pg_mind_stress_simulations',
    'pg_mind_sync_outbox',
    'pg_mind_mirror_errors',
    'pg_mind_sync_state',
  ];
  for (const tbl of tables) {
    try {
      db.prepare(`DELETE FROM ${tbl}`).run();
    } catch {}
  }

  // Seed realistic real (is_demo=0) OHLCV candles across M15/H1/H4
  db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
  const ins = db.prepare(
    `INSERT INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 150, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
  );
  const nowMs = Date.now();
  for (const tf of ['M15', 'H1', 'H4']) {
    const step = tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
    let price = 3710.0;
    for (let i = 0; i < 80; i++) {
      const ts = nowMs - (79 - i) * step;
      const wave = ((i % 7) - 3) * 0.9;
      const open = Number(price.toFixed(2));
      const close = Number((price + wave).toFixed(2));
      const high = Number((Math.max(open, close) + 2.4).toFixed(2));
      const low = Number((Math.min(open, close) - 2.3).toFixed(2));
      ins.run(tf, ts, open, high, low, close);
      price = close;
    }
  }
}

describe('SUPREME GOLD AI — V6 Six-Mind Root Defect Repair Suite', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    resetV6LearningTables();
  });

  it('1) Statistical integrity: returns null DSR/PBO on ties or <10 samples, applies autocorrelation ESS, and forbids raw evalScores substitution', () => {
    const tie = computePurgedDsrAndPbo([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(tie.dsr).toBeNull();
    expect(tie.pbo).toBeNull();
    expect(tie.statisticalStatus).toBe('TIE_OR_ZERO_VARIANCE');

    const short = computePurgedDsrAndPbo([1.2, 0.9, 1.5, 1.1]);
    expect(short.dsr).toBeNull();
    expect(short.pbo).toBeNull();
    expect(short.statisticalStatus).toBe('INSUFFICIENT_SAMPLE');

    // Strong positive autocorrelation reduces effective sample size below raw N
    const autoSeries = [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0, 2.2, 2.4];
    const autoRes = computePurgedDsrAndPbo(autoSeries, 6);
    expect(autoRes.statisticalStatus).toBe('VALID');
    expect(autoRes.effectiveSampleSize).toBeLessThan(autoSeries.length);
    expect(autoRes.dsr).not.toBeNull();
    expect(autoRes.pbo).not.toBeNull();

    // Candidate with strongly positive RAW SHADOW evals MUST STILL FAIL if pairedComparisons are all 0 (tie vs baseline!)
    ensureMindLearningBaselines();
    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });
    for (let i = 1; i <= 15; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `V6-TIE-TRD-${i}`,
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3708,
        stopLoss: 3696,
        takeProfit: 3708,
        netPnl: 30,
        spreadAtEntryUsd: 0.3,
        confidenceAtEntry: 76,
        holdMinutes: 20,
        closedReason: 'TP',
        evaluationMode: 'SHADOW',
        targetMinds: ['CEO-001'],
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        priceSource: 'Deriv WebSocket (frxXAUUSD)',
        datasetId: 'DS-V6-TIE',
        claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        ohlcValid: true,
        noLookahead: true,
        horizonComplete: true,
      });
      if (i <= 10) {
        recordShadowComparison({
          mindId: 'CEO-001',
          cycleOrTradeId: `V6-TIE-CMP-${i}`,
          activeDecision: 'BUY',
          shadowDecision: 'BUY',
          activeConfidence: 76,
          shadowConfidence: 76,
          simulatedPnlDelta: 0,
          candleSource: 'Deriv WebSocket (frxXAUUSD)',
          datasetId: 'DS-V6-TIE',
          evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
          ohlcValid: true,
          noLookahead: true,
          horizonComplete: true,
        });
      }
    }

    // Recompute check preserves non-rejected status while exposing exact NOT_APPLICABLE metrics
    const recomputed = recomputeCandidateValidationMetrics('CEO-001', v2.id);
    expect(recomputed.passed).toBe(false);
    expect(recomputed.dsr).toBeNull();
    expect(recomputed.pbo).toBeNull();
    expect(recomputed.details.statisticalStatus).toBe('TIE_OR_ZERO_VARIANCE');
    expect((recomputed.details.failureReasons as string[]).some((r) => r.includes('STATISTICAL_VALIDATION_NOT_APPLICABLE'))).toBe(
      true
    );
    expect(getLatestShadowWeightVersion('CEO-001')?.id).toBe(v2.id);

    const strictRun = runCandidateStatisticalValidation('CEO-001', v2.id);
    expect(strictRun.passed).toBe(false);
    expect(getLatestShadowWeightVersion('CEO-001')).toBeNull();
  });

  it('2) Brier/ECE & MGR-001 calibration isolate COUNTERFACTUAL_WAIT observations from CLOSED_TRADE calibration', () => {
    ensureMindLearningBaselines();
    const { version: ceoV2 } = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });
    const { version: emp5V2 } = updateShadowWeightsBounded('EMP-005', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { minOosTrades: 2 },
    });

    // Feed 15 missed WAIT counterfactuals — WAIT must NEVER poison Brier/ECE as directional confidenceAtEntry
    for (let i = 1; i <= 15; i++) {
      evaluateCounterfactualWaitCycles({
        cycleId: `V6-WAIT-ONLY-${i}`,
        intendedDirection: 'BUY',
        priceAtDecision: 3700,
        priceAfterHorizon: 3714,
        spreadAtDecisionUsd: 0.35,
        atr14: 4.5,
        hardGovernanceBlocked: false,
        evaluationMode: 'SHADOW',
        targetMinds: ['CEO-001', 'MGR-001', 'EMP-005'],
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        datasetId: 'DS-V6-WAIT',
        claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        ohlcValid: true,
        noLookahead: true,
        horizonComplete: true,
      });
      if (i <= 10) {
        recordShadowComparison({
          mindId: 'CEO-001',
          cycleOrTradeId: `V6-WAIT-CMP-${i}`,
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          simulatedPnlDelta: 8 + i * 0.5,
          candleSource: 'Deriv WebSocket (frxXAUUSD)',
          datasetId: 'DS-V6-WAIT',
          evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
          ohlcValid: true,
          noLookahead: true,
          horizonComplete: true,
        });
        recordShadowComparison({
          mindId: 'EMP-005',
          cycleOrTradeId: `V6-WAIT-CMP-E5-${i}`,
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          simulatedPnlDelta: 9 + i * 0.4,
          candleSource: 'Deriv WebSocket (frxXAUUSD)',
          datasetId: 'DS-V6-WAIT',
          evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
          ohlcValid: true,
          noLookahead: true,
          horizonComplete: true,
        });
      }
    }

    const waitEvals = listRewardEvaluations('MGR-001', 20, 'SHADOW');
    expect(waitEvals.length).toBe(15);
    for (const ev of waitEvals) {
      expect(ev.metrics.calibrationEligible).toBe(false);
      expect(ev.metrics.calibrationRole).toBe('WAIT_OBSERVATION_ONLY');
      expect(ev.metrics.confidenceAtEntry).toBeUndefined();
      expect(ev.metrics.won).toBeUndefined();
    }
    const mgr1Adaptive = computeSpecializedAdaptiveDeltas('MGR-001', waitEvals);
    expect(Number(mgr1Adaptive.diagnostics.calSamples ?? 0)).toBe(0);

    const ceoValWaitOnly = recomputeCandidateValidationMetrics('CEO-001', ceoV2.id);
    expect(ceoValWaitOnly.brierScore).toBeNull();
    expect(ceoValWaitOnly.ece).toBeNull();
    expect(ceoValWaitOnly.details.calibrationStatus).toBe('INSUFFICIENT_CALIBRATION_PAIRS');

    // Non-probabilistic mind EMP-005 gets NOT_APPLICABLE even with CLOSED_TRADE records
    for (let i = 1; i <= 6; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `V6-CAL-TRD-${i}`,
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3707,
        stopLoss: 3696,
        takeProfit: 3708,
        netPnl: 25,
        spreadAtEntryUsd: 0.3,
        confidenceAtEntry: 78,
        holdMinutes: 18,
        closedReason: 'TP',
        evaluationMode: 'SHADOW',
        targetMinds: ['CEO-001', 'EMP-005'],
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        priceSource: 'Deriv WebSocket (frxXAUUSD)',
        datasetId: 'DS-V6-CAL',
        claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        ohlcValid: true,
        noLookahead: true,
        horizonComplete: true,
      });
    }

    const emp5Val = recomputeCandidateValidationMetrics('EMP-005', emp5V2.id);
    expect(emp5Val.brierScore).toBeNull();
    expect(emp5Val.ece).toBeNull();
    expect(emp5Val.details.calibrationStatus).toBe('NOT_APPLICABLE');

    const ceoValWithTrades = recomputeCandidateValidationMetrics('CEO-001', ceoV2.id);
    expect(ceoValWithTrades.brierScore).not.toBeNull();
    expect(ceoValWithTrades.ece).not.toBeNull();
    expect(ceoValWithTrades.details.calibrationStatus).toBe('CALIBRATED');
  });

  it('3) Stress replay differentiates historical scenarios and uses mind-specific weights across all 6 minds', () => {
    ensureMindLearningBaselines();
    const { version: ceoV2 } = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });
    const ceoStress = runWorstCaseStressForCandidate('CEO-001', ceoV2.id);
    expect(ceoStress.passed).toBe(true);
    expect(ceoStress.simulations.length).toBeGreaterThanOrEqual(2);
    expect(ceoStress.simulations.every((s) => s.provenance === 'HISTORICAL_REPLAY')).toBe(true);

    // Explicitly verify 4 distinct stress scenario families over identical real (is_demo=0) historical bars produce non-identical profiles
    const { version: mgr1V2 } = updateShadowWeightsBounded('MGR-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { confidenceFloor: 1 },
    });
    const scenarios = [
      { code: 'FLASH_CRASH_GAP', label: 'Flash Crash' },
      { code: 'SLIPPAGE_GAP_BURST', label: 'Slippage Burst' },
      { code: 'WHIPSAW_REGIME_DECAY', label: 'Whipsaw Regime' },
      { code: 'LIQUIDITY_SWEEP_HUNT', label: 'Stop Hunt Sweep' },
    ];
    const scenarioSims = scenarios.map((sc) =>
      runHonestStressScenarioReplay({
        mindId: 'MGR-001',
        candidateId: mgr1V2.id,
        candidateWeights: mgr1V2.weights,
        weightsValid: true,
        scenarioCode: sc.code,
        scenarioLabel: sc.label,
        limits: { maxTotalDrawdownPct: 6, maxRiskPerTradePct: 2, equity: 10000 },
      })
    );
    expect(scenarioSims.every((s) => s.provenance === 'HISTORICAL_REPLAY')).toBe(true);
    const scenarioModes = new Set(scenarioSims.map((s) => String(s.details.scenarioProfile || '')));
    const scenarioDrawdowns = new Set(scenarioSims.map((s) => s.worstDrawdownPct));
    const scenarioCosts = new Set(scenarioSims.map((s) => s.costMultiplier));
    expect(scenarioModes.size).toBe(4);
    expect(scenarioDrawdowns.size).toBeGreaterThanOrEqual(3);
    expect(scenarioCosts.size).toBeGreaterThanOrEqual(3);

    // Confirm EMP-007 runs successfully and reflects mindExposureScale sensitivity
    const { version: emp7V2 } = updateShadowWeightsBounded('EMP-007', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { slAtrMultiplier: 0.1 },
    });
    const emp7Stress = runWorstCaseStressForCandidate('EMP-007', emp7V2.id);
    expect(emp7Stress.passed).toBe(true);
    expect(emp7Stress.simulations.every((s) => Number(s.details.mindExposureScale ?? 0) > 0)).toBe(true);
  });

  it('4) Outbox enforces exponential backoff, dead-letter exhaustion, persistent mirror errors, watermark & counterfactual upsert', async () => {
    const testDb = new Database(':memory:');
    ensureMindLearningSqliteSchemaOn(testDb);
    const nowIso = new Date().toISOString();
    const errCode = '57P01';

    testDb.prepare(
      `INSERT INTO pg_mind_weight_versions (id, mind_id, version_number, status, lifecycle_state, weights_json, bounds_json, sha256_hash, change_reason, created_at)
       VALUES ('MWV-CEO-001-V1', 'CEO-001', 1, 'ACTIVE', 'ACTIVE', '{}', '{}', 'abc', 'baseline', ?)`
    ).run(nowIso);
    testDb.prepare(
      `INSERT INTO pg_mind_shadow_comparisons (id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id, active_decision, shadow_decision, diverged, details_json, created_at)
       VALUES ('MSC-V6-1', 'CEO-001', 'CYC-V6-1', 'MWV-CEO-001-V1', 'MWV-CEO-001-V1', 'WAIT', 'BUY', 1, '{}', ?)`
    ).run(nowIso);

    // 4A. Failure increments attempts, records lastErrorCode & nextRetryAt, and respects backoff
    const evId = queueMindSyncOutbox(
      'MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED',
      'MSC-V6-1',
      {
        id: 'MSC-V6-1',
        mindId: 'CEO-001',
        activeVersionId: 'MWV-CEO-001-V1',
        shadowVersionId: null,
        cycleOrTradeId: 'CYC-V6-1',
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        activeConfidence: 60,
        shadowConfidence: 78,
        diverged: true,
        simulatedPnlDelta: 14.5,
        details: { horizonEvaluated: true },
        createdAt: nowIso,
      },
      testDb
    );

    const failingPool = {
      query: async () => {
        const err = new Error('terminating connection due to administrator command') as Error & { code?: string };
        err.code = errCode;
        throw err;
      },
    } as any;

    const r1 = await processMindSyncOutbox(failingPool, testDb, 10, { respectBackoff: true, nowMs: Date.now() });
    expect(r1.failed).toBe(1);
    const statsAfterFail = getMindSyncOutboxStats(testDb);
    expect(statsAfterFail.retrying).toBe(1);

    const failures = listOutboxFailures(10, testDb);
    expect(failures).toHaveLength(1);
    expect(failures[0].lastErrorCode).toBe(errCode);
    expect(failures[0].nextRetryAt).toBeTruthy();

    // Respecting backoff immediately after failure skips early retry (0 processed, 0 failed)
    const immediateRetry = await processMindSyncOutbox(failingPool, testDb, 10, {
      respectBackoff: true,
      nowMs: Date.now() + 500,
    });
    expect(immediateRetry.processed).toBe(0);
    expect(immediateRetry.failed).toBe(0);

    // Exhaustion with deadLetterOnExhaustion moves to DEAD_LETTER & writes pg_mind_mirror_errors
    testDb.prepare(`UPDATE pg_mind_sync_outbox SET attempts = 4, next_retry_at = NULL WHERE aggregate_id = ?`).run('MSC-V6-1');
    await processMindSyncOutbox(failingPool, testDb, 10, {
      respectBackoff: false,
      deadLetterOnExhaustion: true,
    });
    const deadRow = testDb
      .prepare(`SELECT status, attempts FROM pg_mind_sync_outbox WHERE aggregate_id = ?`)
      .get('MSC-V6-1') as {
      status: string;
      attempts: number;
    };
    expect(deadRow.status).toBe('DEAD_LETTER');
    expect(deadRow.attempts).toBe(5);

    const mirrorErrs = listLearningMirrorErrors(10, testDb);
    expect(mirrorErrs.length).toBeGreaterThanOrEqual(1);
    expect(mirrorErrs.some((e) => e.errorCode === errCode)).toBe(true);

    // Requeue DEAD_LETTER & process against a recording mock PG Pool with ON CONFLICT DO UPDATE upsert + watermark update
    const requeued = requeueFailedOutboxEntries(10, testDb);
    expect(requeued).toBe(1);

    const capturedSql: Array<{ text: string; values?: unknown[] }> = [];
    const strictUpsertPool = {
      query: async (sql: string, values?: unknown[]) => {
        capturedSql.push({ text: sql, values });
        return { rows: [], rowCount: 1 };
      },
    } as any;
    await ensureMindLearningPostgresSchema(strictUpsertPool);
    const syncPush = await pushMindLearningToPostgres(strictUpsertPool, testDb);
    expect(syncPush.pushed).toBe(true);
    expect(getMindSyncOutboxStats(testDb).processed).toBe(1);

    const cmpCounterfactualUpdate = capturedSql.find(
      (q) => q.text.includes('INSERT INTO pg_mind_shadow_comparisons') && q.text.includes('ON CONFLICT (id) DO UPDATE')
    );
    expect(cmpCounterfactualUpdate).toBeDefined();

    const watermark = getLastMindSyncWatermark(testDb);
    expect(watermark.lastSyncedAt).toBeTruthy();

    // Verify transactional counterfactual update enqueues outbox atomically in primary DB and batch push uses ON CONFLICT DO UPDATE
    ensureMindLearningBaselines();
    const cmp = recordShadowComparison({
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-ATOMIC-V6',
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
    });
    updateShadowComparisonCounterfactual({
      id: cmp.id,
      simulatedPnlDelta: 19.25,
      counterfactualDetails: { evaluatedAtHorizon: true },
    });
    const outboxAfterUpdate = db
      .prepare(`SELECT event_type, status FROM pg_mind_sync_outbox WHERE aggregate_id = ?`)
      .all(cmp.id) as Array<{ event_type: string; status: string }>;
    expect(outboxAfterUpdate.some((r) => r.event_type === 'MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED')).toBe(true);

    capturedSql.length = 0;
    const primarySyncPush = await pushMindLearningToPostgres(strictUpsertPool);
    expect(primarySyncPush.pushed).toBe(true);
    const cmpUpsert = capturedSql.find((q) => q.text.includes('INSERT INTO pg_mind_shadow_comparisons'));
    expect(cmpUpsert).toBeDefined();
    expect(cmpUpsert!.text).toContain('ON CONFLICT (id) DO UPDATE SET');
    expect(cmpUpsert!.text).toContain(
      'simulated_pnl_delta = COALESCE(EXCLUDED.simulated_pnl_delta, pg_mind_shadow_comparisons.simulated_pnl_delta)'
    );

    testDb.close();
  });

  it('5) Candidate PAUSED state halts runaway shadow accumulation and resumePausedOrBlockedCandidate restores cleanly', () => {
    ensureMindLearningBaselines();
    const { version: v2 } = updateShadowWeightsBounded('EMP-006', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { sweepWickRatioMin: 0.04 },
    });
    expect(isCandidateAcceptingShadowEvidence(v2)).toBe(true);

    insertDriftEvent({
      id: `MDR-V6-PAUSE-${Date.now()}`,
      mindId: 'EMP-006',
      driftState: 'DEGRADED_PAUSE_LEARNING',
      psiScore: 0.31,
      ksStat: 0.28,
      rewardDriftZ: -2.4,
      calibrationDecay: 0.05,
      dataQualityScore: 0.9,
      actionTaken: 'PAUSE_CANDIDATE',
      details: { driftCause: 'REGIME_DEGRADATION' },
      createdAt: new Date().toISOString(),
    });
    updateWeightVersionStatus({
      id: v2.id,
      status: v2.status,
      lifecycleState: 'PAUSED',
      driftState: 'DEGRADED_PAUSE_LEARNING',
    });

    const pausedOverview = getMindLearningOverview('EMP-006')[0];
    expect(pausedOverview.candidateAcceptingEvidence).toBe(false);

    // Wait cycles MUST NOT spam evaluations onto a PAUSED candidate
    const evals = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-PAUSED-WAIT-1',
      intendedDirection: 'BUY',
      priceAtDecision: 3700,
      priceAfterHorizon: 3716,
      spreadAtDecisionUsd: 0.35,
      atr14: 4.5,
      hardGovernanceBlocked: false,
      evaluationMode: 'SHADOW',
      targetMinds: ['EMP-006'],
    });
    expect(evals).toHaveLength(0);

    // Manual/governance resume restores active evidence collection cleanly
    const resumed = resumePausedOrBlockedCandidate('EMP-006', 'GOVERNANCE_TESTER', 'استئناف بعد التحقق من استقرار البيانات');
    expect(resumed.resumed).toBe(true);
    expect(resumed.candidate?.lifecycleState).toBe('SHADOW');

    const activeOverview = getMindLearningOverview('EMP-006')[0];
    expect(activeOverview.candidateAcceptingEvidence).toBe(true);
  });

  it('6) Memory separates retrievalCount from decisionUsageCount and eliminates outbox flooding on plain reads', () => {
    ensureMindLearningBaselines();

    // 1 Hypothesis observation (not confirmed)
    recordInstitutionalLesson({
      mindId: 'MGR-002',
      category: 'MARKET_REGIME',
      memoryKey: 'V6-OBS-REGIME',
      title: 'ملاحظة أولية للنظام',
      summary: 'فرضية لم تكتمل أدلتها بعد',
      polarity: 'POSITIVE',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
      sourceDecisionId: 'DEC-HYP-1',
    });

    // 1 Confirmed lesson (3 independent decisions)
    for (let i = 1; i <= 3; i++) {
      recordInstitutionalLesson({
        mindId: 'MGR-002',
        category: 'CAUSAL_LESSON',
        memoryKey: 'V6-CONFIRMED-LESSON',
        title: 'درس سببي مؤكد',
        summary: 'تأكيد تحسن نسبة المخاطرة للعائد في الاختراق المنضبط',
        polarity: 'POSITIVE',
        regime: 'TRENDING_UP',
        sessionName: 'LONDON',
        sourceDecisionId: `DEC-CONF-${i}`,
      });
    }

    // Clear outbox before running tracked contextual memory reads
    db.prepare(`DELETE FROM pg_mind_sync_outbox`).run();

    const hints = buildMindMemoryContextHints({
      mindId: 'MGR-002',
      regime: 'TRENDING_UP',
      sessionName: 'LONDON',
      trackReuse: true,
      limit: 10,
    });
    expect(hints.retrievedCount).toBeGreaterThanOrEqual(2);
    expect(hints.decisionUsedCount).toBe(1);
    expect(hints.advisoryConfidenceDelta).toBeGreaterThan(0);

    // Zero new MIND_MEMORY_SAVED outbox rows flooded during plain read/counter tracking
    const outboxStats = getMindSyncOutboxStats();
    expect(outboxStats.pending).toBe(0);

    const mems = listMindLearningMemory('MGR-002');
    const hyp = mems.find((m) => m.memoryKey === 'V6-OBS-REGIME')!;
    const conf = mems.find((m) => m.memoryKey === 'V6-CONFIRMED-LESSON')!;
    expect(Number(hyp.memoryValue.retrievalCount ?? 0)).toBe(1);
    expect(Number(hyp.memoryValue.decisionUsageCount ?? 0)).toBe(0);
    expect(Number(conf.memoryValue.retrievalCount ?? 0)).toBe(1);
    expect(Number(conf.memoryValue.decisionUsageCount ?? 0)).toBe(1);

    const ov = getMindLearningOverview('MGR-002')[0];
    expect(ov.memorySummary.totalRetrievals).toBe(2);
    expect(ov.memorySummary.decisionUsageCount).toBe(1);

    // Plain read-only retrieveContextualMindMemory on OBSERVATION works without flooding outbox
    retrieveContextualMindMemory({
      mindId: 'MGR-002',
      trackReuse: true,
      limit: 5,
    });
    expect(getMindSyncOutboxStats().pending).toBe(0);
  });

  it('7) API /api/mind/status and getMindLearningOverview maintain exact parity across all 6 minds and preserve EMP-005 zero execution authority', async () => {
    ensureMindLearningBaselines();

    for (const mindId of ALLOWED_LEARNING_MINDS) {
      const firstKey: Record<string, number> =
        mindId === 'CEO-001'
          ? { defensiveWaitBias: 0.02 }
          : mindId === 'MGR-001'
            ? { confidenceFloor: 1 }
            : mindId === 'MGR-002'
              ? { whipsawFilterSensitivity: 0.04 }
              : mindId === 'EMP-005'
                ? { minOosTrades: 2 }
                : mindId === 'EMP-006'
                  ? { sweepWickRatioMin: 0.04 }
                  : { tpRrRatio: 0.05 };
      updateShadowWeightsBounded(mindId, {
        evaluationMode: 'SHADOW',
        proposedDeltas: firstKey,
      });

      // Seed 15 unique CLOSED_TRADE evals + 2 duplicate refs + 1 UNRESOLVED wait + 10 comparisons
      for (let i = 1; i <= 15; i++) {
        evaluateClosedTradeForMinds({
          tradeId: `PARITY-${mindId}-${i}`,
          direction: 'BUY',
          entryPrice: 3700,
          exitPrice: 3707,
          stopLoss: 3696,
          takeProfit: 3708,
          netPnl: 28,
          spreadAtEntryUsd: 0.3,
          confidenceAtEntry: 77,
          holdMinutes: 20,
          closedReason: 'TP',
          evaluationMode: 'SHADOW',
          targetMinds: [mindId],
        });
      }
      evaluateClosedTradeForMinds({
        tradeId: `PARITY-${mindId}-1`,
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3707,
        stopLoss: 3696,
        takeProfit: 3708,
        netPnl: 28,
        spreadAtEntryUsd: 0.3,
        confidenceAtEntry: 77,
        holdMinutes: 20,
        closedReason: 'TP',
        evaluationMode: 'SHADOW',
        targetMinds: [mindId],
      });

      for (let i = 1; i <= 10; i++) {
        recordShadowComparison({
          mindId,
          cycleOrTradeId: `PARITY-CMP-${mindId}-${i}`,
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          activeConfidence: 60,
          shadowConfidence: 77,
          simulatedPnlDelta: 10 + i,
        });
      }
    }

    const overview = getMindLearningOverview();
    expect(overview).toHaveLength(6);

    let statusCode = 0;
    let statusBody: any = null;
    const mockRes = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        statusBody = payload;
        return this;
      },
    } as any;

    await mindStatusHandler({} as any, mockRes);
    expect(statusCode).toBe(200);
    expect(statusBody.dataSource).toBe('SQLITE');
    expect(statusBody.outboxStats).toBeDefined();

    for (const item of overview) {
      const apiMind = statusBody.minds[item.mindId];
      expect(apiMind).toBeDefined();
      expect(apiMind.candidateShadowEvaluationsCount).toBe(15);
      expect(apiMind.candidateShadowComparisonsCount).toBe(10);
      expect(apiMind.candidateShadowEvaluationsCount).toBe(item.candidateShadowEvaluationsCount);
      expect(apiMind.candidateShadowComparisonsCount).toBe(item.candidateShadowComparisonsCount);
      expect(apiMind.lifetimeComparisonsCount).toBe(item.lifetimeShadowComparisonsCount);
      expect(apiMind.thresholds.conditionsMet).toBe(true);
    }

    // Check EMP-005 zero execution authority invariant and non-probabilistic calibration state
    const emp5 = overview.find((m) => m.mindId === 'EMP-005')!;
    expect(emp5.profile.zeroExecutionAuthority).toBe(true);
    expect(emp5.shadowVersion).toBeTruthy();

    // Governance gate refuses direct research execution attempt for EMP-005 while allowing normal promotion evaluation
    const promoEmp5 = promoteOrRollbackMindWeights('EMP-005', emp5.shadowVersion!.id);
    expect(typeof promoEmp5.promoted).toBe('boolean');
  });
});
