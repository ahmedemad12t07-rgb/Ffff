import type { Pool } from 'pg';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  MIND_WEIGHT_SPECS,
  assertEmp005ZeroExecutionAuthority,
  computeWeightVersionHash,
  countPendingDeltas,
  ensureMindLearningBaselines,
  evaluateAndPromoteEligibleShadowMinds,
  evaluateClosedTradeForMinds,
  getActiveMindWeights,
  getMindLearningOverview,
  getShadowMindWeights,
  insertPendingDeltaIdempotent,
  listPendingDeltas,
  materializeNextShadowCandidateFromPendingQueue,
  MIN_EVALUATIONS_FOR_PROMOTION,
  MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
  promoteOrRollbackMindWeights,
  recordShadowComparison,
  rollbackMindWeights,
  runWorstCaseStressForCandidate,
  updateShadowWeightsBounded,
  type LearningMindId,
} from '../mindShadowLearningEngine.ts';
import {
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  hydrateMindLearningFromPostgres,
  insertRewardEvaluation,
  listWeightVersions,
  pushMindLearningToPostgres,
  resetObservedPgMaxVersions,
} from '../../persistence/mindLearningPostgres.ts';

ensureMindLearningSqliteSchema();

function pickFirstDeltaKey(mindId: LearningMindId): { key: string; delta: number } {
  const spec = MIND_WEIGHT_SPECS[mindId];
  const entries = Object.entries(spec.bounds);
  const [key, bound] = entries[0];
  return { key, delta: bound.stepLimit };
}

function seedPositiveCandidateEvidence(
  mindId: LearningMindId,
  evalCount = MIN_EVALUATIONS_FOR_PROMOTION,
  cmpCount = MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
  prefix = 'PASS'
) {
  for (let i = 1; i <= evalCount; i++) {
    evaluateClosedTradeForMinds({
      tradeId: `${prefix}-TRD-${mindId}-${i}-${Date.now()}`,
      direction: 'BUY',
      entryPrice: 3700,
      exitPrice: 3707,
      stopLoss: 3696,
      takeProfit: 3708,
      netPnl: 28,
      spreadAtEntryUsd: 0.35,
      confidenceAtEntry: 78,
      holdMinutes: 22,
      regimeLabel: i % 2 === 0 ? 'TRENDING' : 'EXPANSION',
      closedReason: 'TP',
      evaluationMode: 'SHADOW',
      targetMinds: [mindId],
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      priceSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: `DS-FREEZE-${prefix}-${mindId}`,
      claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
  }
  for (let i = 1; i <= cmpCount; i++) {
    recordShadowComparison({
      mindId,
      cycleOrTradeId: `${prefix}-CMP-${mindId}-${i}-${Date.now()}`,
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
      activeConfidence: 60,
      shadowConfidence: 78,
      simulatedPnlDelta: 16,
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: `DS-FREEZE-${prefix}-${mindId}`,
      evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
      details: { futureLeakage: false },
    });
  }
}

function resetLearningTablesCleanly() {
  ensureMindLearningSqliteSchema();
  resetObservedPgMaxVersions();
  db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
  db.prepare(`UPDATE accounts SET balance = 10000, equity = 10000, available_margin = 10000, connection_status = 'DEMO_ACTIVE' WHERE id = 'ACC-PRIMARY'`).run();
  db.prepare(`DELETE FROM audit_findings`).run();
  db.prepare(`DELETE FROM mgr4_findings`).run();
  try {
    db.prepare(`DELETE FROM emp014_audit_findings`).run();
  } catch {
    // non-fatal
  }
  try {
    db.prepare(`DELETE FROM emp011_emergency_events`).run();
  } catch {
    // non-fatal
  }

  try {
    db.prepare(`DELETE FROM pg_mind_pending_deltas`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_drift_events`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_challenger_reviews`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_validation_runs`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_learning_memory`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
  } catch {}
  try {
    db.prepare(`DELETE FROM pg_mind_sync_outbox`).run();
  } catch {}

  // Seed clean real candles for stress replay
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
}

describe('Shadow Candidate Freeze & Pending Deltas Lifecycle (Six-Mind Production Fix)', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    resetLearningTablesCleanly();
  });

  it('1) Candidate Freeze prevents creating any new candidate before 15 evals & 10 comparisons across ALL 6 minds', () => {
    ensureMindLearningBaselines();

    for (const mindId of ALLOWED_LEARNING_MINDS) {
      const { key, delta } = pickFirstDeltaKey(mindId);

      // Initial candidate v2 creation & automatic freeze
      const first = updateShadowWeightsBounded(mindId, {
        evaluationMode: 'SHADOW',
        proposedDeltas: { [key]: delta },
        sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
        sourceRefId: `CYC-INIT-${mindId}`,
        idempotencyKey: `INIT-${mindId}`,
      });

      expect(first.version.versionNumber).toBe(2);
      expect(first.version.status).toBe('SHADOW');
      expect(first.version.isFrozen).toBe(true);
      expect(first.frozen).toBe(true);
      expect(first.queuedToPending).toBe(false);

      const frozenSnapshotWeights = { ...first.version.weights };
      const frozenHash = first.version.sha256Hash;

      // Partial evidence: 9 evals (< 15), 6 comparisons (< 10)
      seedPositiveCandidateEvidence(mindId, 9, 6, 'PARTIAL');

      // Repeated updates while candidate is frozen MUST NOT change candidate.id or weights
      for (let cycle = 1; cycle <= 4; cycle++) {
        const subsequent = updateShadowWeightsBounded(mindId, {
          evaluationMode: 'SHADOW',
          proposedDeltas: { [key]: delta },
          sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
          sourceRefId: `CYC-FROZEN-${mindId}-${cycle}`,
          idempotencyKey: `FROZEN-${mindId}-${cycle}`,
        });

        expect(subsequent.version.id).toBe(first.version.id);
        expect(subsequent.version.versionNumber).toBe(2);
        expect(subsequent.version.weights).toEqual(frozenSnapshotWeights);
        expect(subsequent.version.sha256Hash).toBe(frozenHash);
        expect(subsequent.frozen).toBe(true);
        expect(subsequent.queuedToPending).toBe(true);
      }

      // Only v1 (ACTIVE) + v2 (SHADOW) exist — zero v3/v4 inflation!
      expect(listWeightVersions(mindId, 20)).toHaveLength(2);
      expect(countPendingDeltas(mindId, 'PENDING')).toBe(4);

      // Promotion batch must leave candidate frozen & NOT replace it at 9/6
      const batch = evaluateAndPromoteEligibleShadowMinds('TEST_FREEZE');
      expect(batch.results.some((r) => r.mindId === mindId)).toBe(false);
      expect(getShadowMindWeights(mindId).version.id).toBe(first.version.id);
    }
  });

  it('2) Evaluations & shadow comparisons accumulate steadily on the exact same frozen candidate.id without resetting', () => {
    ensureMindLearningBaselines();
    const { key, delta } = pickFirstDeltaKey('EMP-006');
    const created = updateShadowWeightsBounded('EMP-006', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { [key]: delta },
    });
    const candidateId = created.version.id;

    for (let step = 1; step <= MIN_EVALUATIONS_FOR_PROMOTION; step++) {
      seedPositiveCandidateEvidence('EMP-006', 1, step <= MIN_SHADOW_COMPARISONS_FOR_PROMOTION ? 1 : 0, `STEP-${step}`);
      // Interleave weight update triggers every 3 cycles (exact production bug cadence)
      if (step % 3 === 0) {
        const res = updateShadowWeightsBounded('EMP-006', {
          evaluationMode: 'SHADOW',
          proposedDeltas: { [key]: delta },
          sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
          sourceRefId: `CYC-STEP-${step}`,
          idempotencyKey: `STEP-QUEUED-${step}`,
        });
        expect(res.version.id).toBe(candidateId);
        expect(res.queuedToPending).toBe(true);
      }
    }

    expect(getShadowMindWeights('EMP-006').version.id).toBe(candidateId);
    expect(countRewardEvaluationsForMind('EMP-006', candidateId, 'SHADOW')).toBe(MIN_EVALUATIONS_FOR_PROMOTION);
    expect(countShadowComparisonsForMind('EMP-006', candidateId)).toBe(MIN_SHADOW_COMPARISONS_FOR_PROMOTION);
  });

  it('3) Pending Deltas queue records deferred improvements cleanly while frozen weights stay untouched', () => {
    ensureMindLearningBaselines();
    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });
    const originalWeights = { ...v2.weights };

    const q1 = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.01, regimeAlignmentWeight: 0.03 },
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'TRD-Q-1',
      idempotencyKey: 'KEY-Q-1',
      changeReason: 'Queued trade improvement 1',
    });

    const q2 = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.015 },
      sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
      sourceRefId: 'CYC-Q-2',
      idempotencyKey: 'KEY-Q-2',
      changeReason: 'Queued cycle improvement 2',
    });

    expect(q1.queuedToPending).toBe(true);
    expect(q2.queuedToPending).toBe(true);

    const queue = listPendingDeltas('CEO-001', 'PENDING', 50);
    expect(queue).toHaveLength(2);
    expect(queue[0].frozenCandidateId).toBe(v2.id);
    expect(queue[0].sourceType).toBe('CLOSED_TRADE');
    expect(queue[0].proposedDeltas).toEqual({ defensiveWaitBias: 0.01, regimeAlignmentWeight: 0.03 });
    expect(queue[1].sourceType).toBe('AUTONOMOUS_WAIT_BACKFILL');

    // Candidate weights & overview remain untouched while queued
    expect(getShadowMindWeights('CEO-001').version.weights).toEqual(originalWeights);
    const [overview] = getMindLearningOverview('CEO-001');
    expect(overview.candidateFrozen).toBe(true);
    expect(overview.pendingDeltasCount).toBe(2);
    expect(overview.recentPendingDeltas).toHaveLength(2);
  });

  it('4) Next candidate is created ONLY after current finishes and drains bounded pending deltas (and cancels net-zero)', () => {
    ensureMindLearningBaselines();
    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });

    // Queue multiple deltas exceeding stepLimit to verify single-step clamping on next creation
    const stepLimit = MIND_WEIGHT_SPECS['CEO-001'].bounds.defensiveWaitBias.stepLimit;
    updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: stepLimit },
      idempotencyKey: 'DRAIN-1',
    });
    updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: stepLimit },
      idempotencyKey: 'DRAIN-2',
    });

    // Cannot drain prematurely while v2 is still frozen
    const earlyDrain = materializeNextShadowCandidateFromPendingQueue('CEO-001');
    expect(earlyDrain.created).toBe(false);
    expect(earlyDrain.reason).toBe('CANDIDATE_STILL_FROZEN');

    // Seed full evidence & run batch evaluation -> v2 promoted to ACTIVE, v3 created from queue!
    seedPositiveCandidateEvidence('CEO-001');
    const batch = evaluateAndPromoteEligibleShadowMinds('PROMO_AND_DRAIN');
    expect(batch.promotedCount).toBe(1);
    const item = batch.results.find((r) => r.mindId === 'CEO-001')!;
    expect(item.outcome).toBe('PROMOTED');
    expect(item.appliedPendingDeltasCount).toBe(2);
    expect(item.nextCandidateVersionNumber).toBe(3);

    const activeV2 = getActiveMindWeights('CEO-001').version;
    expect(activeV2.id).toBe(v2.id);
    expect(activeV2.isFrozen).toBe(false);

    const nextV3 = getShadowMindWeights('CEO-001').version;
    expect(nextV3.versionNumber).toBe(3);
    expect(nextV3.isFrozen).toBe(true);
    // Clamped cleanly to <= activeV2 + stepLimit
    expect(nextV3.weights.defensiveWaitBias).toBeLessThanOrEqual(activeV2.weights.defensiveWaitBias + stepLimit + 1e-6);
    expect(countPendingDeltas('CEO-001', 'PENDING')).toBe(0);
    expect(countPendingDeltas('CEO-001', 'APPLIED')).toBe(2);

    // Also verify net-zero cancellation marks pending deltas DISCARDED without creating a bogus candidate
    updateShadowWeightsBounded('MGR-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { confidenceFloor: 1 },
    });
    updateShadowWeightsBounded('MGR-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { confidenceFloor: 1 },
      idempotencyKey: 'ZERO-POS',
    });
    updateShadowWeightsBounded('MGR-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { confidenceFloor: -1 },
      idempotencyKey: 'ZERO-NEG',
    });
    // Fail MGR-001 stress so candidate ends as REJECTED and drains queue
    runWorstCaseStressForCandidate('MGR-001', getShadowMindWeights('MGR-001').version.id, [
      { netPnl: -450, costs: 40 },
      { netPnl: -450, costs: 40 },
    ]);
    const zeroDrain = materializeNextShadowCandidateFromPendingQueue('MGR-001');
    expect(zeroDrain.created).toBe(false);
    expect(zeroDrain.reason).toBe('NET_ZERO_DELTA_CANCELLED');
    expect(zeroDrain.discardedCount).toBe(2);
    expect(countPendingDeltas('MGR-001', 'DISCARDED')).toBe(2);
  });

  it('5) Concurrency & idempotency checks prevent duplicate active SHADOW candidates or duplicate queue items', async () => {
    ensureMindLearningBaselines();

    // Parallel creation race -> still creates exactly ONE SHADOW v2; subsequent callers queue into pending deltas
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        Promise.resolve().then(() =>
          updateShadowWeightsBounded('MGR-002', {
            evaluationMode: 'SHADOW',
            proposedDeltas: { whipsawFilterSensitivity: 0.05 },
            sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
            sourceRefId: `RACE-${idx}`,
            idempotencyKey: idx < 3 ? 'SHARED-IDEMPOTENCY-KEY' : `UNIQUE-RACE-${idx}`,
          })
        )
      )
    );

    const shadowVersions = listWeightVersions('MGR-002', 20).filter(
      (v) => v.status === 'SHADOW' || v.status === 'STRESS_PASSED'
    );
    expect(shadowVersions).toHaveLength(1);
    expect(shadowVersions[0].versionNumber).toBe(2);
    expect(results.every((r) => r.version.id === shadowVersions[0].id)).toBe(true);

    // First call creates v2 (not queued); idx 1 & 2 share idempotency key with each other -> 1 row inserted,
    // idx 3, 4, 5 each have unique keys -> 3 more rows inserted => 4 distinct pending rows total.
    const dupRes = insertPendingDeltaIdempotent({
      id: 'MPD-DUP-CHECK',
      mindId: 'MGR-002',
      frozenCandidateId: shadowVersions[0].id,
      sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
      sourceRefId: 'RACE-1',
      idempotencyKey: 'SHARED-IDEMPOTENCY-KEY',
      proposedDeltas: { whipsawFilterSensitivity: 0.05 },
      algorithmUsed: 'TEST',
      avgNetScore: 1,
      changeReason: 'Duplicate idempotency retry check',
      createdAt: new Date().toISOString(),
    });
    expect(dupRes.inserted).toBe(false);
    expect(countPendingDeltas('MGR-002', 'PENDING')).toBe(4);
  });

  it('6) Restart / PostgreSQL sync hydration preserves frozen candidate, evidence counts, and pending queue', async () => {
    ensureMindLearningBaselines();
    const { version: v2 } = updateShadowWeightsBounded('EMP-005', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { costStressMultiplier: 0.1 },
    });
    seedPositiveCandidateEvidence('EMP-005', 11, 7, 'PG-RESTART');
    updateShadowWeightsBounded('EMP-005', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { costStressMultiplier: 0.1 },
      sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
      sourceRefId: 'CYC-PG-1',
      idempotencyKey: 'PG-HYDRATE-KEY-1',
    });

    // In-memory store backing mock PostgreSQL Pool queries cleanly
    const mockPgStore: Record<string, any[]> = {
      pg_mind_weight_versions: [],
      pg_mind_reward_evaluations: [],
      pg_mind_stress_simulations: [],
      pg_mind_shadow_comparisons: [],
      pg_mind_learning_memory: [],
      pg_mind_validation_runs: [],
      pg_mind_challenger_reviews: [],
      pg_mind_drift_events: [],
      pg_mind_pending_deltas: [],
    };

    const mockPool = {
      query: async (sql: string, params: any[] = []) => {
        const trimmed = sql.trim();
        if (trimmed.startsWith('INSERT INTO pg_mind_weight_versions')) {
          if (!mockPgStore.pg_mind_weight_versions.some((r) => r.id === params[0])) {
            mockPgStore.pg_mind_weight_versions.push({
              id: params[0],
              mind_id: params[1],
              version_number: params[2],
              parent_version_id: params[3],
              status: params[4],
              lifecycle_state: params[5],
              validation_run_id: params[6],
              challenger_verdict: params[7],
              challenger_run_id: params[8],
              drift_state: params[9],
              provenance: params[10],
              weights_json: JSON.parse(params[11]),
              bounds_json: JSON.parse(params[12]),
              reward_score_at_save: params[13],
              last_stress_sim_id: params[14],
              mgr003_cleared: params[15],
              mgr004_cleared: params[16],
              is_frozen: params[17],
              frozen_at: params[18],
              evidence_target_evals: params[19],
              evidence_target_comparisons: params[20],
              sha256_hash: params[21],
              change_reason: params[22],
              promoted_by: params[23],
              created_at: params[24],
              promoted_at: params[25],
            });
          }
          return { rows: [] };
        }
        if (trimmed.startsWith('INSERT INTO pg_mind_reward_evaluations')) {
          if (!mockPgStore.pg_mind_reward_evaluations.some((r) => r.id === params[0])) {
            mockPgStore.pg_mind_reward_evaluations.push({
              id: params[0],
              mind_id: params[1],
              source_type: params[2],
              source_ref_id: params[3],
              weight_version_id: params[4],
              evaluation_mode: params[5],
              reward_points: params[6],
              penalty_points: params[7],
              net_score: params[8],
              outcome_pnl: params[9],
              regime_label: params[10],
              metrics_json: JSON.parse(params[11]),
              component_scores_json: JSON.parse(params[12]),
              outcome_classification: params[13],
              causal_attribution_weight: params[14],
              reason: params[15],
              created_at: params[16],
            });
          }
          return { rows: [] };
        }
        if (trimmed.startsWith('INSERT INTO pg_mind_shadow_comparisons')) {
          if (!mockPgStore.pg_mind_shadow_comparisons.some((r) => r.id === params[0])) {
            mockPgStore.pg_mind_shadow_comparisons.push({
              id: params[0],
              mind_id: params[1],
              cycle_or_trade_id: params[2],
              active_version_id: params[3],
              shadow_version_id: params[4],
              active_decision: params[5],
              shadow_decision: params[6],
              diverged: params[7],
              active_confidence: params[8],
              shadow_confidence: params[9],
              simulated_pnl_delta: params[10],
              provenance: params[11],
              counterfactual_details_json: JSON.parse(params[12]),
              details_json: JSON.parse(params[13]),
              created_at: params[14],
            });
          }
          return { rows: [] };
        }
        if (trimmed.startsWith('INSERT INTO pg_mind_pending_deltas')) {
          if (!mockPgStore.pg_mind_pending_deltas.some((r) => r.idempotency_key === params[5])) {
            mockPgStore.pg_mind_pending_deltas.push({
              id: params[0],
              mind_id: params[1],
              frozen_candidate_id: params[2],
              source_type: params[3],
              source_ref_id: params[4],
              idempotency_key: params[5],
              proposed_deltas_json: JSON.parse(params[6]),
              algorithm_used: params[7],
              avg_net_score: params[8],
              change_reason: params[9],
              status: params[10],
              applied_to_version_id: params[11],
              resolution_note: params[12],
              created_at: params[13],
              applied_at: params[14],
            });
          }
          return { rows: [] };
        }
        if (trimmed.includes('FROM pg_mind_weight_versions') && trimmed.includes('version_number = $2')) {
          const match = mockPgStore.pg_mind_weight_versions.filter(
            (r) => r.mind_id === params[0] && Number(r.version_number) === Number(params[1])
          );
          return { rows: match };
        }
        if (trimmed.includes('FROM pg_mind_weight_versions') && trimmed.includes("status = 'ACTIVE'")) {
          const match = mockPgStore.pg_mind_weight_versions.filter(
            (r) => r.mind_id === params[0] && r.status === 'ACTIVE' && r.id !== params[1]
          );
          return { rows: match };
        }
        for (const tbl of Object.keys(mockPgStore)) {
          if (trimmed.includes(`FROM ${tbl}`)) {
            return { rows: mockPgStore[tbl] };
          }
        }
        return { rows: [] };
      },
    } as unknown as Pool;

    const pushRes = await pushMindLearningToPostgres(mockPool);
    expect(pushRes.pushedPendingDeltas).toBe(1);
    expect(pushRes.pushedVersions).toBeGreaterThanOrEqual(7);

    // Simulate blank process restart in SQLite and hydrate back from PostgreSQL
    resetLearningTablesCleanly();
    const hydrateRes = await hydrateMindLearningFromPostgres(mockPool);
    expect(hydrateRes.hydrated).toBe(true);
    expect(hydrateRes.counts.pendingDeltas).toBe(1);

    const restoredShadow = getShadowMindWeights('EMP-005');
    expect(restoredShadow.isShadowCandidate).toBe(true);
    expect(restoredShadow.version.id).toBe(v2.id);
    expect(restoredShadow.version.isFrozen).toBe(true);
    expect(restoredShadow.version.evidenceTargetEvals).toBe(15);
    expect(restoredShadow.version.evidenceTargetComparisons).toBe(10);
    expect(countRewardEvaluationsForMind('EMP-005', v2.id, 'SHADOW')).toBe(11);
    expect(countShadowComparisonsForMind('EMP-005', v2.id)).toBe(7);

    const restoredQueue = listPendingDeltas('EMP-005', 'PENDING', 10);
    expect(restoredQueue).toHaveLength(1);
    expect(restoredQueue[0].idempotencyKey).toBe('PG-HYDRATE-KEY-1');
  });

  it('7) Full successful promotion works across all 6 minds and preserves lifecycle completion + queue drain', () => {
    ensureMindLearningBaselines();

    for (const mindId of ALLOWED_LEARNING_MINDS) {
      const { key, delta } = pickFirstDeltaKey(mindId);
      const { version: v2 } = updateShadowWeightsBounded(mindId, {
        evaluationMode: 'SHADOW',
        proposedDeltas: { [key]: delta },
      });
      // Enqueue a deferred update while candidate is frozen
      updateShadowWeightsBounded(mindId, {
        evaluationMode: 'SHADOW',
        proposedDeltas: { [key]: delta },
        idempotencyKey: `FULL-PASS-QUEUE-${mindId}`,
      });
      // Complete 15 evals & 10 comparisons on frozen v2
      seedPositiveCandidateEvidence(mindId);

      // Evaluate batch -> v2 becomes ACTIVE, pending delta drains into v3 SHADOW
      const batch = evaluateAndPromoteEligibleShadowMinds('SIX_MIND_COMPLETE');
      const resItem = batch.results.find((r) => r.mindId === mindId)!;
      expect(resItem.outcome).toBe('PROMOTED');
      expect(getActiveMindWeights(mindId).version.id).toBe(v2.id);
      expect(getActiveMindWeights(mindId).version.isFrozen).toBe(false);
      expect(getShadowMindWeights(mindId).isShadowCandidate).toBe(true);
      expect(getShadowMindWeights(mindId).version.versionNumber).toBe(3);
      expect(countPendingDeltas(mindId, 'PENDING')).toBe(0);
    }
  });

  it('8) Gate rejection vs blocking: Stress/Statistical/Challenger failures REJECT at 15/10 and unlock queue; Governance blocks keep frozen', () => {
    ensureMindLearningBaselines();

    // A) Statistical Failure at 15/10 -> REJECTED + drains queue into next SHADOW candidate v3
    const { version: statFailV2 } = updateShadowWeightsBounded('EMP-007', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { slAtrMultiplier: 0.1 },
    });
    updateShadowWeightsBounded('EMP-007', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { slAtrMultiplier: 0.1 },
      idempotencyKey: 'AFTER-STAT-FAIL',
    });
    for (let i = 1; i <= 15; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `STAT-FAIL-TRD-${i}`,
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3695,
        stopLoss: 3695,
        takeProfit: 3710,
        netPnl: -25,
        holdMinutes: 10,
        closedReason: 'SL',
        evaluationMode: 'SHADOW',
        targetMinds: ['EMP-007'],
      });
    }
    for (let i = 1; i <= 10; i++) {
      recordShadowComparison({
        mindId: 'EMP-007',
        cycleOrTradeId: `STAT-FAIL-CMP-${i}`,
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        activeConfidence: 60,
        shadowConfidence: 65,
        simulatedPnlDelta: -10,
      });
    }

    const statBatch = evaluateAndPromoteEligibleShadowMinds('GATE_REJECT_TEST');
    const statItem = statBatch.results.find((r) => r.mindId === 'EMP-007')!;
    expect(statItem.outcome).toBe('BLOCKED');
    expect(statItem.promotionResult?.rejected).toBe(true);
    expect(statItem.promotionResult?.version?.status).toBe('REJECTED');
    expect(statItem.promotionResult?.version?.isFrozen).toBe(false);
    // Queue immediately formed v3 after rejection!
    expect(statItem.nextCandidateVersionNumber).toBe(3);
    expect(getActiveMindWeights('EMP-007').version.versionNumber).toBe(1);

    // B) Challenger Failure at 15/10 -> REJECTED + drains queue
    const { version: chFailV2 } = updateShadowWeightsBounded('MGR-002', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { whipsawFilterSensitivity: 0.05 },
    });
    updateShadowWeightsBounded('MGR-002', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { whipsawFilterSensitivity: 0.05 },
      idempotencyKey: 'AFTER-CH-FAIL',
    });
    for (let i = 1; i <= 15; i++) {
      insertRewardEvaluation({
        id: `CH-CONC-EV-${i}`,
        mindId: 'MGR-002',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: `CH-TRD-${i}`,
        weightVersionId: chFailV2.id,
        evaluationMode: 'SHADOW',
        rewardPoints: i === 1 ? 10 : 0.05,
        penaltyPoints: 0,
        netScore: i === 1 ? 10 : 0.05,
        outcomePnl: i === 1 ? 250 : 1,
        regimeLabel: 'TRENDING',
        metrics: { spreadAtEntryUsd: 0.35, confidenceAtEntry: 76, won: true, futureLeakage: i === 1 },
        reason: 'Outlier concentration test',
        createdAt: new Date(Date.now() + i * 1000).toISOString(),
      });
    }
    for (let i = 1; i <= 10; i++) {
      recordShadowComparison({
        mindId: 'MGR-002',
        cycleOrTradeId: `CH-CMP-${i}`,
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        simulatedPnlDelta: i === 1 ? 50 : 2,
      });
    }

    const chBatch = evaluateAndPromoteEligibleShadowMinds('GATE_CH_REJECT');
    const chItem = chBatch.results.find((r) => r.mindId === 'MGR-002')!;
    expect(chItem.promotionResult?.rejected).toBe(true);
    expect(chItem.promotionResult?.version?.status).toBe('REJECTED');
    expect(chItem.nextCandidateVersionNumber).toBe(3);

    // C) Transient Governance Block (MGR-003 halt) keeps candidate frozen & promotes once cleared
    const { version: govV2 } = updateShadowWeightsBounded('CEO-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { defensiveWaitBias: 0.02 },
    });
    seedPositiveCandidateEvidence('CEO-001');
    runWorstCaseStressForCandidate('CEO-001', govV2.id);

    db.prepare(`UPDATE risk_profiles SET halted = 1, halt_reason = 'GOVERNANCE_TEST' WHERE id = 'DEFAULT-RISK'`).run();
    const haltedPromo = promoteOrRollbackMindWeights('CEO-001', govV2.id);
    expect(haltedPromo.promoted).toBe(false);
    expect(haltedPromo.rejected).toBe(false);
    expect(haltedPromo.blockedBy).toContain('MGR-003/EMP-011');
    expect(getShadowMindWeights('CEO-001').version.isFrozen).toBe(true);

    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
    const unhaltedPromo = promoteOrRollbackMindWeights('CEO-001', govV2.id);
    expect(unhaltedPromo.promoted).toBe(true);
  });

  it('9) ACTIVE weights protection & Rollback integrity remain intact', () => {
    ensureMindLearningBaselines();
    const v1Active = getActiveMindWeights('MGR-001').version;
    const { version: v2 } = updateShadowWeightsBounded('MGR-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { confidenceFloor: 1 },
    });

    // While v2 is frozen + queued updates occur, ACTIVE v1 weights cannot mutate
    updateShadowWeightsBounded('MGR-001', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { confidenceFloor: 1 },
      idempotencyKey: 'RB-QUEUE-1',
    });
    expect(getActiveMindWeights('MGR-001').version.weights).toEqual(v1Active.weights);
    expect(getActiveMindWeights('MGR-001').version.sha256Hash).toBe(
      computeWeightVersionHash({
        mindId: 'MGR-001',
        versionNumber: v1Active.versionNumber,
        parentVersionId: v1Active.parentVersionId,
        weights: v1Active.weights,
        bounds: v1Active.bounds,
      })
    );

    // Promote v2, verify unfreeze, then trigger rollback to restore v1 cleanly
    seedPositiveCandidateEvidence('MGR-001');
    expect(runWorstCaseStressForCandidate('MGR-001', v2.id).passed).toBe(true);
    const promo = promoteOrRollbackMindWeights('MGR-001', v2.id);
    expect(promo.promoted).toBe(true);
    expect(promo.version?.isFrozen).toBe(false);

    const rb = rollbackMindWeights('MGR-001', 'Rollback verification check', 'TEST_RB');
    expect(rb.rolledBack).toBe(true);
    expect(rb.version?.versionNumber).toBe(1);
    expect(getActiveMindWeights('MGR-001').version.id).toBe(v1Active.id);
  });

  it('10) Preserves EMP-005 ZERO LIVE EXEC invariant throughout Candidate Freeze and Pending Queue execution', () => {
    ensureMindLearningBaselines();

    expect(() => assertEmp005ZeroExecutionAuthority('EXECUTE_REAL')).toThrow(/EMP005_/);
    expect(() => assertEmp005ZeroExecutionAuthority('OPEN_DEMO_TRADE')).toThrow(/EMP005_/);

    // Research calibration & shadow freeze lifecycle allowed for EMP-005
    const { version: emp5V2 } = updateShadowWeightsBounded('EMP-005', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { minOosTrades: 2 },
    });
    expect(emp5V2.isFrozen).toBe(true);

    updateShadowWeightsBounded('EMP-005', {
      evaluationMode: 'SHADOW',
      proposedDeltas: { minOosTrades: 2 },
      idempotencyKey: 'EMP5-Q-1',
    });
    expect(countPendingDeltas('EMP-005', 'PENDING')).toBe(1);

    seedPositiveCandidateEvidence('EMP-005');
    const batch = evaluateAndPromoteEligibleShadowMinds('EMP5_SAFETY');
    const emp5Res = batch.results.find((r) => r.mindId === 'EMP-005')!;
    expect(emp5Res.outcome).toBe('PROMOTED');
    expect(emp5Res.nextCandidateVersionNumber).toBe(3);

    // Authority ban still strictly enforced after promotion & queue drain
    expect(() => assertEmp005ZeroExecutionAuthority('EXECUTE_REAL')).toThrow(/EMP005_/);
    expect(() => assertEmp005ZeroExecutionAuthority('OPEN_DEMO_TRADE')).toThrow(/EMP005_/);
  });
});
