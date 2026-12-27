import type { Pool } from 'pg';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  type LearningMindId,
  ensureMindLearningSqliteSchema,
  getActiveWeightVersion,
  getLearningErrorDiagnostics,
  getNextWeightVersionNumber,
  hydrateMindLearningFromPostgres,
  insertRewardEvaluation,
  insertWeightVersion,
  recordObservedPgMaxVersion,
  registerMindLearningPostgresPoolProvider,
  resetObservedPgMaxVersions,
} from '../../persistence/mindLearningPostgres.ts';
import { runCandidateStatisticalValidation } from '../learningStatisticalValidator.ts';
import { evaluateMindDriftState, runIndependentChallengerReview } from '../mindChallengerAndMetaEngine.ts';
import { backfillUnresolvedCounterfactualWaitsAndComparisons } from '../mindRewardAndCounterfactualEngine.ts';
import {
  getActiveMindWeights,
  getMindLearningOverview,
  invalidateMindWeightsCache,
} from '../mindShadowLearningEngine.ts';

function clearLearningTables(): void {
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
}

function seedBaseline(mindId: LearningMindId): ReturnType<typeof getActiveMindWeights>['version'] {
  return getActiveMindWeights(mindId).version;
}

describe('Six-Mind Forensic Audit Repairs', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    resetObservedPgMaxVersions();
    invalidateMindWeightsCache();
    registerMindLearningPostgresPoolProvider(async () => null);
    clearLearningTables();
  });

  afterEach(() => {
    resetObservedPgMaxVersions();
    registerMindLearningPostgresPoolProvider(async () => null);
  });

  it('tracks PG high-water marks so getNextWeightVersionNumber never collides with remote versions', () => {
    const base = seedBaseline('CEO-001');
    expect(base.versionNumber).toBe(1);
    expect(getNextWeightVersionNumber('CEO-001')).toBe(2);

    recordObservedPgMaxVersion('CEO-001', 866);
    expect(getNextWeightVersionNumber('CEO-001')).toBe(867);
    // Other minds remain isolated at their own high-water mark (baseline v1 was seeded across all 6 minds)
    expect(getNextWeightVersionNumber('MGR-001')).toBe(2);

    // Lower observed version never regresses high-water mark
    recordObservedPgMaxVersion('CEO-001', 12);
    expect(getNextWeightVersionNumber('CEO-001')).toBe(867);
  });

  it('suppresses 23505 version_number mirror conflicts and quarantines conflicting ACTIVE rows as SHADOW', async () => {
    const insertedRows: Array<{ id: string; mindId: string; versionNumber: number; status: string }> = [];
    const existingRemoteActive = {
      id: 'MWV-REMOTE-ACTIVE-CEO',
      mind_id: 'CEO-001',
      version_number: 863,
      status: 'ACTIVE',
    };
    const failuresBefore = getLearningErrorDiagnostics().learningMirrorFailures;

    const mockPool = {
      query: async (sql: string, params: unknown[] = []) => {
        const clean = sql.replace(/\s+/g, ' ').trim();
        if (/SELECT id FROM pg_mind_weight_versions WHERE mind_id = \$1 AND version_number = \$2/i.test(clean)) {
          const [mId, ver] = params;
          if (mId === 'CEO-001' && Number(ver) === 863) {
            return { rows: [{ id: existingRemoteActive.id }] };
          }
          return { rows: [] };
        }
        if (/SELECT id FROM pg_mind_weight_versions WHERE mind_id = \$1 AND status = 'ACTIVE' AND id != \$2/i.test(clean)) {
          const [mId] = params;
          if (mId === 'CEO-001') {
            return { rows: [{ id: existingRemoteActive.id }] };
          }
          return { rows: [] };
        }
        if (/^INSERT INTO pg_mind_weight_versions/i.test(clean)) {
          const [id, mindId, ver, , status] = params;
          if (id === 'MWV-LOCAL-RACE-23505') {
            const err = Object.assign(
              new Error('duplicate key value violates unique constraint "pg_mind_weight_versions_mind_id_version_number_key"'),
              { code: '23505' }
            );
            throw err;
          }
          insertedRows.push({
            id: String(id),
            mindId: String(mindId),
            versionNumber: Number(ver),
            status: String(status),
          });
          return { rows: [] };
        }
        return { rows: [] };
      },
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    } as unknown as Pool;

    registerMindLearningPostgresPoolProvider(async () => mockPool);

    // 1. Conflicting (CEO-001, 863) should be skipped cleanly and advance high-water mark
    insertWeightVersion({
      id: 'MWV-LOCAL-COLLIDE-863',
      mindId: 'CEO-001',
      versionNumber: 863,
      parentVersionId: null,
      status: 'SHADOW',
      weights: { regimeAlignmentWeight: 1.0 },
      bounds: { regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 } },
      rewardScoreAtSave: 0,
      lastStressSimId: null,
      mgr003Cleared: false,
      mgr004Cleared: false,
      sha256Hash: 'hash-863',
      changeReason: 'Collision test',
      promotedBy: null,
      createdAt: '2026-12-26T00:00:00.000Z',
      promotedAt: null,
    });

    // 2. Conflicting ACTIVE at v864 must be quarantined as SHADOW in PG mirror (preserving remote ACTIVE)
    insertWeightVersion({
      id: 'MWV-LOCAL-ACTIVE-864',
      mindId: 'CEO-001',
      versionNumber: 864,
      parentVersionId: null,
      status: 'ACTIVE',
      weights: { regimeAlignmentWeight: 1.05 },
      bounds: { regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 } },
      rewardScoreAtSave: 1,
      lastStressSimId: null,
      mgr003Cleared: false,
      mgr004Cleared: false,
      sha256Hash: 'hash-864',
      changeReason: 'Quarantine active test',
      promotedBy: null,
      createdAt: '2026-12-26T00:01:00.000Z',
      promotedAt: null,
    });

    // 3. Direct 23505 race inside INSERT must be suppressed idempotently without incrementing mirror failures
    insertWeightVersion({
      id: 'MWV-LOCAL-RACE-23505',
      mindId: 'CEO-001',
      versionNumber: 865,
      parentVersionId: null,
      status: 'SHADOW',
      weights: { regimeAlignmentWeight: 1.02 },
      bounds: { regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 } },
      rewardScoreAtSave: 0.5,
      lastStressSimId: null,
      mgr003Cleared: false,
      mgr004Cleared: false,
      sha256Hash: 'hash-865',
      changeReason: 'Race 23505 test',
      promotedBy: null,
      createdAt: '2026-12-26T00:02:00.000Z',
      promotedAt: null,
    });

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(getLearningErrorDiagnostics().learningMirrorFailures).toBe(failuresBefore);
    expect(insertedRows.some((r) => r.id === 'MWV-LOCAL-COLLIDE-863')).toBe(false);
    const quarantined = insertedRows.find((r) => r.id === 'MWV-LOCAL-ACTIVE-864');
    expect(quarantined?.status).toBe('SHADOW');
    expect(getNextWeightVersionNumber('CEO-001')).toBe(866);
  });

  it('hydrates weight versions per mind so one mind with 866 versions never starves peer minds', async () => {
    const pgRows: Array<Record<string, unknown>> = [];
    for (let v = 1; v <= 866; v += 1) {
      pgRows.push({
        id: `MWV-CEO-${v}`,
        mind_id: 'CEO-001',
        version_number: v,
        parent_version_id: v > 1 ? `MWV-CEO-${v - 1}` : null,
        status: v === 863 ? 'ACTIVE' : v === 866 ? 'SHADOW' : 'ARCHIVED',
        lifecycle_state: v === 863 ? 'ACTIVE' : v === 866 ? 'SHADOW' : 'ARCHIVED',
        weights_json: { regimeAlignmentWeight: 1.0 },
        bounds_json: { regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 } },
        reward_score_at_save: 0,
        last_stress_sim_id: null,
        mgr003_cleared: false,
        mgr004_cleared: false,
        sha256_hash: `h-ceo-${v}`,
        change_reason: 'Test',
        promoted_by: v === 863 ? 'MGR-004' : null,
        created_at: new Date('2026-12-26T00:00:00.000Z'),
        promoted_at: v === 863 ? new Date('2026-12-26T00:00:00.000Z') : null,
      });
    }
    for (const peer of ALLOWED_LEARNING_MINDS.filter((m) => m !== 'CEO-001')) {
      pgRows.push({
        id: `MWV-${peer}-1`,
        mind_id: peer,
        version_number: 1,
        parent_version_id: null,
        status: 'ACTIVE',
        lifecycle_state: 'ACTIVE',
        weights_json: { testWeight: 1.0 },
        bounds_json: { testWeight: { min: 0.5, max: 1.5, stepLimit: 0.1 } },
        reward_score_at_save: 0,
        last_stress_sim_id: null,
        mgr003_cleared: false,
        mgr004_cleared: false,
        sha256_hash: `h-${peer}-1`,
        change_reason: 'Baseline',
        promoted_by: 'SYSTEM_BASELINE_SEED',
        created_at: new Date('2026-12-26T00:00:00.000Z'),
        promoted_at: new Date('2026-12-26T00:00:00.000Z'),
      });
    }

    const mockPool = {
      query: async (sql: string, params: unknown[] = []) => {
        const clean = sql.replace(/\s+/g, ' ').trim();
        if (/SELECT \* FROM pg_mind_weight_versions WHERE mind_id = \$1 AND status IN/i.test(clean)) {
          const [mId, limit] = params;
          const limMatch = clean.match(/LIMIT (\d+)/i);
          const cap = Number(limit ?? limMatch?.[1] ?? 10);
          const rows = pgRows
            .filter((r) => r.mind_id === mId && ['ACTIVE', 'SHADOW', 'STRESS_PASSED'].includes(String(r.status)))
            .sort((a, b) => Number(b.version_number) - Number(a.version_number))
            .slice(0, cap);
          return { rows };
        }
        if (/SELECT \* FROM pg_mind_weight_versions WHERE mind_id = \$1 ORDER BY version_number DESC/i.test(clean)) {
          const [mId, limit] = params;
          const limMatch = clean.match(/LIMIT (\d+)/i);
          const cap = Number(limit ?? limMatch?.[1] ?? 25);
          const rows = pgRows
            .filter((r) => r.mind_id === mId)
            .sort((a, b) => Number(b.version_number) - Number(a.version_number))
            .slice(0, cap);
          return { rows };
        }
        if (/SELECT mind_id, COALESCE\(MAX\(version_number\), 0\) AS max_ver/i.test(clean)) {
          const maxMap = new Map<string, number>();
          for (const r of pgRows) {
            const m = String(r.mind_id);
            maxMap.set(m, Math.max(maxMap.get(m) ?? 0, Number(r.version_number)));
          }
          return {
            rows: Array.from(maxMap.entries()).map(([mind_id, max_ver]) => ({ mind_id, max_ver })),
          };
        }
        return { rows: [] };
      },
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    } as unknown as Pool;

    const res = await hydrateMindLearningFromPostgres(mockPool, db);
    expect(res.hydrated).toBe(true);

    for (const mId of ALLOWED_LEARNING_MINDS) {
      const active = getActiveWeightVersion(mId);
      expect(active).not.toBeNull();
      if (mId === 'CEO-001') {
        expect(active?.versionNumber).toBe(863);
        expect(getNextWeightVersionNumber('CEO-001')).toBe(867);
      } else {
        expect(active?.versionNumber).toBe(1);
        expect(getNextWeightVersionNumber(mId)).toBe(2);
      }
    }
  });

  it('skips duplicate UNRESOLVED wait rows when horizon bar is missing and recovers once the real bar arrives', () => {
    for (const mId of ALLOWED_LEARNING_MINDS) {
      seedBaseline(mId);
    }

    const decisionTs = Date.now() - 45 * 60_000;
    const decisionIso = new Date(decisionTs).toISOString();
    db.prepare(
      `INSERT INTO autonomous_cycles (
        id, trigger_source, status, signal, confidence, market_price, market_regime,
        audit_approval_status, trade_skip_reason, steps_json, duration_ms, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'CYC-WAIT-RECOVER-1',
      'SCHEDULER',
      'COMPLETED',
      'WAIT',
      60,
      2750.0,
      'RANGING',
      'NOT_APPLICABLE',
      'CONFLICTING_SIGNALS',
      '[]',
      150,
      decisionIso,
      decisionIso
    );

    // Pass 1: No real Deriv M15 horizon bar yet -> records UNRESOLVED once
    const pass1 = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-CURRENT-1',
      currentMarketPrice: 2755.0,
      spreadUsd: 0.25,
      atr14: 4.5,
      regimeLabel: 'RANGING',
      horizonMs: 15 * 60_000,
      evaluationMode: 'SHADOW',
    });
    expect(pass1.waitEvaluationRecords.length).toBeGreaterThan(0);
    expect(
      pass1.waitEvaluationRecords.every((r) => r.outcomeClassification === 'UNRESOLVED')
    ).toBe(true);
    const countAfterPass1 = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations
           WHERE source_type = 'COUNTERFACTUAL_WAIT' AND source_ref_id = 'CYC-WAIT-RECOVER-1'`
        )
        .get() as { cnt: number }
    ).cnt;

    // Pass 2: Still no bar -> must NOT insert duplicate UNRESOLVED rows
    const pass2 = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-CURRENT-2',
      currentMarketPrice: 2756.0,
      spreadUsd: 0.25,
      atr14: 4.5,
      regimeLabel: 'RANGING',
      horizonMs: 15 * 60_000,
      evaluationMode: 'SHADOW',
    });
    expect(pass2.waitEvaluationRecords.length).toBe(0);
    const countAfterPass2 = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations
           WHERE source_type = 'COUNTERFACTUAL_WAIT' AND source_ref_id = 'CYC-WAIT-RECOVER-1'`
        )
        .get() as { cnt: number }
    ).cnt;
    expect(countAfterPass2).toBe(countAfterPass1);

    // Pass 3: Real Deriv M15 bar arrives within horizon -> resolves cleanly!
    db.prepare(
      `INSERT INTO market_data (
        symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'XAUUSD',
      'M15',
      decisionTs + 15 * 60_000,
      2750.0,
      2754.5,
      2749.2,
      2753.8,
      200,
      0.25,
      'Deriv WebSocket (frxXAUUSD)',
      0
    );

    const pass3 = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-CURRENT-3',
      currentMarketPrice: 2758.0,
      spreadUsd: 0.25,
      atr14: 4.5,
      regimeLabel: 'RANGING',
      horizonMs: 15 * 60_000,
      evaluationMode: 'SHADOW',
    });
    expect(pass3.evaluatedWaitsCount).toBe(1);
    expect(
      pass3.waitEvaluationRecords.some(
        (r) => r.outcomeClassification !== 'UNRESOLVED' && r.outcomeClassification !== 'INSUFFICIENT_EVIDENCE'
      )
    ).toBe(true);
  });

  it('reports null drift metrics and INSUFFICIENT_HISTORY when fewer than 12 unique evaluations exist', () => {
    const base = seedBaseline('MGR-001');
    insertRewardEvaluation({
      id: 'MRE-DRIFT-SMALL-1',
      mindId: 'MGR-001',
      sourceType: 'CLOSED_TRADE',
      sourceRefId: 'POS-SMALL-1',
      weightVersionId: base.id,
      evaluationMode: 'ACTIVE',
      outcomeClassification: 'GOOD_DECISION_WIN',
      rewardPoints: 1.5,
      penaltyPoints: 0,
      netScore: 1.5,
      outcomePnl: 45,
      regimeLabel: 'TRENDING',
      metrics: {},
      reason: 'Small sample test',
      createdAt: '2026-12-26T01:00:00.000Z',
    });

    const drift = evaluateMindDriftState('MGR-001');
    expect(drift.psiScore).toBeNull();
    expect(drift.ksStat).toBeNull();
    expect(drift.rewardDriftZ).toBeNull();
    expect(drift.calibrationDecay).toBeNull();
    expect(drift.dataQualityScore).toBeNull();
    expect(drift.details.monitoringStatus).toBe('INSUFFICIENT_HISTORY');
    expect(drift.details.driftCause).toBe('INSUFFICIENT_HISTORY');
  });

  it('exposes costRatioSource, costStressStatus, and NOT_APPLICABLE calibration for non-probabilistic minds without lowering thresholds', () => {
    for (const mId of ['EMP-005', 'MGR-002', 'EMP-007'] as LearningMindId[]) {
      const base = seedBaseline(mId);
      const shadow = insertWeightVersion({
        id: `MWV-${mId}-CAND-2`,
        mindId: mId,
        versionNumber: 2,
        parentVersionId: base.id,
        status: 'SHADOW',
        weights: { ...base.weights },
        bounds: { ...base.bounds },
        rewardScoreAtSave: 0,
        lastStressSimId: null,
        mgr003Cleared: false,
        mgr004Cleared: false,
        sha256Hash: `hash-${mId}-2`,
        changeReason: 'Cost stress transparency test',
        promotedBy: null,
        createdAt: '2026-12-26T02:00:00.000Z',
        promotedAt: null,
      });

      for (let i = 0; i < 15; i += 1) {
        insertRewardEvaluation({
          id: `MRE-${mId}-VAL-${i}`,
          mindId: mId,
          sourceType: 'CLOSED_TRADE',
          sourceRefId: `POS-${mId}-${i}`,
          weightVersionId: shadow.id,
          evaluationMode: 'SHADOW',
          outcomeClassification: 'GOOD_DECISION_WIN',
          rewardPoints: 0.02,
          penaltyPoints: 0,
          netScore: 0.02,
          outcomePnl: 2,
          regimeLabel: i % 2 === 0 ? 'TRENDING' : 'RANGING',
          metrics: {}, // intentionally missing spread/sl to exercise FALLBACK_DEFAULT_0_08
          reason: 'Fallback cost ratio trace',
          evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
          datasetId: 'DS-FORENSIC-COST-TEST',
          candleSource: 'Deriv WebSocket (frxXAUUSD)',
          evidenceHash: `evhash-${mId}-${i}`,
          createdAt: new Date(Date.UTC(2026, 11, 26, 2, i)).toISOString(),
        });
      }

      const val = runCandidateStatisticalValidation(mId, shadow.id, { persistStatusTransition: false });
      expect(val.brierScore).toBeNull();
      expect(val.ece).toBeNull();
      expect(val.details.calibrationStatus).toBe('NOT_APPLICABLE');
      expect(val.details.costRatioSource).toBe('FALLBACK_DEFAULT_0_08');
      expect(val.details.costStressStatus).toBe('FAIL'); // 0.02 - 0.048 <= 0 => strict 1.5x/2x gate still rejects
      expect(val.details.validatorScore2xFloor).toBe(-0.15);

      const ch = runIndependentChallengerReview(mId, shadow.id, { persistStatusTransition: false });
      expect(ch.details.costRatioSource).toBe('FALLBACK_DEFAULT_0_08');
      expect(ch.details.challengerNetAfter2xFloor).toBe(-0.25);
      expect(ch.costCollapseFlag).toBe(true);
      expect(ch.verdict).toBe('REJECTED');
    }
  });

  it('surfaces explicit promotionEligibility blockers, driftMonitoringStatus, and preserves EMP-005 zero trade authority', () => {
    const overview = getMindLearningOverview();
    expect(overview).toHaveLength(6);

    for (const item of overview) {
      expect(item.driftMonitoringStatus).toBe('INSUFFICIENT_HISTORY');
      expect(item.promotionEligibility.eligible).toBe(false);
      expect(item.promotionEligibility.blockers).toContain('NO_ACTIVE_SHADOW_CANDIDATE');
      expect(item.activeVersion.status).toBe('ACTIVE');
      expect(item.shadowVersion).toBeNull();
    }

    const emp5 = overview.find((m) => m.mindId === 'EMP-005');
    expect(emp5).toBeDefined();
    expect(emp5?.profile.zeroExecutionAuthority).toBe(true);
    expect(emp5?.profile.forbiddenActions).toContain('LIVE_TRADE_EXECUTION');
  });
});
