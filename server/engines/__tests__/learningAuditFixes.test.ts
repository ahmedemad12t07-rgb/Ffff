import http from 'node:http';
import express from 'express';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signSessionToken } from '../../auth.ts';
import { db, initDatabase } from '../../db.ts';
import { registerApiRoutes } from '../../routes.ts';
import {
  countUnresolvedShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  getActiveWeightVersion,
  insertShadowComparison,
  insertValidationRun,
  listMindLearningMemory,
  processMindSyncOutbox,
  queueMindSyncOutbox,
  saveMindLearningMemory,
  updateShadowComparisonCounterfactual,
} from '../../persistence/mindLearningPostgres.ts';
import { backfillUnresolvedCounterfactualWaitsAndComparisons } from '../mindRewardAndCounterfactualEngine.ts';
import { runCandidateStatisticalValidation } from '../learningStatisticalValidator.ts';
import {
  ensureMindLearningBaselines,
  getMindLearningOverview,
  updateShadowWeightsBounded,
} from '../mindShadowLearningEngine.ts';

function resetAuditLearningTables() {
  ensureMindLearningSqliteSchema();
  db.prepare(`DELETE FROM pg_mind_sync_outbox`).run();
  db.prepare(`DELETE FROM pg_mind_mirror_errors`).run();
  db.prepare(`DELETE FROM pg_mind_learning_memory`).run();
  db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
  db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
  db.prepare(`DELETE FROM pg_mind_validation_runs`).run();
  db.prepare(`DELETE FROM pg_mind_challenger_reviews`).run();
  db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
  db.prepare(`DELETE FROM pg_mind_drift_events`).run();
  db.prepare(`DELETE FROM pg_mind_pending_deltas`).run();
  db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
  db.prepare(`DELETE FROM autonomous_cycles`).run();
  db.prepare(`DELETE FROM market_data`).run();
  ensureMindLearningBaselines();
}

function createTestToken(roleId: 'VIEWER' | 'SUPER ADMIN', idSuffix: string) {
  const userId = `USR-AUDIT-${roleId.replace(/\s+/g, '')}-${idSuffix}`;
  const email = `${userId.toLowerCase()}@test.local`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES (?, ?, ?, 'TEST_HASH', ?, 'ACTIVE', ?)`
  ).run(userId, email, `Test ${roleId}`, roleId, now);

  return signSessionToken({
    id: userId,
    email,
    full_name: `Test ${roleId}`,
    role_id: roleId,
    status: 'ACTIVE',
  });
}

async function httpJson(
  server: http.Server,
  method: string,
  path: string,
  opts?: { token?: string; body?: Record<string, unknown> }
): Promise<{ status: number; body: any }> {
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Server not bound');
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts?.body ? { body: JSON.stringify(opts.body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}

describe('Institutional Learning Audit Fixes', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    resetAuditLearningTables();
  });

  it('prevents primary-key collisions for distinct Arabic memoryKeys while preserving ASCII legacy IDs', () => {
    const ascii = saveMindLearningMemory('CEO-001', 'COUNTERFACTUAL', 'WAIT_CORRECT_WAIT_TRENDING', {
      title: 'ASCII key',
    });
    expect(ascii.id).toBe('MEM-CEO-001-COUNTERFACTUAL-WAIT_CORRECT_WAIT_TRENDING');

    const ar1 = saveMindLearningMemory('CEO-001', 'COUNTERFACTUAL', 'WAIT_CORRECT_WAIT_اتجاه صاعد', {
      title: 'صاعد',
    });
    const ar2 = saveMindLearningMemory('CEO-001', 'COUNTERFACTUAL', 'WAIT_CORRECT_WAIT_اتجاه هابط', {
      title: 'هابط',
    });

    expect(ar1.id).not.toBe(ar2.id);
    const loss1 = saveMindLearningMemory('MGR-001', 'FAILURE_TAXONOMY', 'LOSS_عرضي_SL', { title: 'عرضي' });
    const loss2 = saveMindLearningMemory('MGR-001', 'FAILURE_TAXONOMY', 'LOSS_صاعد_SL', { title: 'صاعد' });
    expect(loss1.id).not.toBe(loss2.id);

    const ceoMems = listMindLearningMemory('CEO-001', 'COUNTERFACTUAL');
    expect(ceoMems.length).toBe(3);
  });

  it('makes updateShadowComparisonCounterfactual idempotent on unchanged unresolved payloads', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const shadow = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { regimeAlignmentWeight: 0.02 },
      changeReason: 'audit-idempotency',
      evaluationMode: 'SHADOW',
    }).version;

    insertShadowComparison({
      id: 'SC-IDEMP-1',
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-IDEMP-1',
      activeVersionId: active.id,
      shadowVersionId: shadow.id,
      activeDecision: 'WAIT',
      shadowDecision: 'WAIT',
      diverged: false,
      activeConfidence: 50,
      shadowConfidence: 50,
      simulatedPnlDelta: null,
      details: { marketPrice: 3590, atr14: 3.5 },
      createdAt: new Date(Date.now() - 40 * 60_000).toISOString(),
    });

    db.prepare(`DELETE FROM pg_mind_sync_outbox`).run();

    const first = updateShadowComparisonCounterfactual({
      id: 'SC-IDEMP-1',
      simulatedPnlDelta: null,
      provenance: 'UNRESOLVED_NO_HORIZON_BARS',
      counterfactualDetails: {
        status: 'UNRESOLVED',
        unresolvedReason: 'NO_HISTORICAL_BARS_IN_HORIZON',
      },
    });
    const second = updateShadowComparisonCounterfactual({
      id: 'SC-IDEMP-1',
      simulatedPnlDelta: null,
      provenance: 'UNRESOLVED_NO_HORIZON_BARS',
      counterfactualDetails: {
        status: 'UNRESOLVED',
        unresolvedReason: 'NO_HISTORICAL_BARS_IN_HORIZON',
      },
    });

    expect(first).toBe(true);
    expect(second).toBe(false);

    const outboxCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_sync_outbox WHERE event_type = 'MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED'`)
        .get() as { cnt: number }
    ).cnt;
    expect(outboxCount).toBe(1);
  });

  it('prevents duplicate outbox rows on repeated backfill when horizon bars are missing', () => {
    const active = getActiveWeightVersion('CEO-001')!;
    const shadow = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { regimeAlignmentWeight: 0.01 },
      changeReason: 'audit-backfill-spam',
      evaluationMode: 'SHADOW',
    }).version;

    const oldIso = new Date(Date.now() - 10 * 60_000).toISOString();
    insertShadowComparison({
      id: 'SC-NO-BARS-1',
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-NO-BARS-1',
      activeVersionId: active.id,
      shadowVersionId: shadow.id,
      activeDecision: 'WAIT',
      shadowDecision: 'WAIT',
      diverged: false,
      activeConfidence: 52,
      shadowConfidence: 53,
      simulatedPnlDelta: null,
      details: { marketPrice: 3592.62, atr14: 3.5 },
      createdAt: oldIso,
    });

    db.prepare(`DELETE FROM pg_mind_sync_outbox`).run();

    const r1 = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-NOW-1',
      currentMarketPrice: 3590,
      spreadUsd: 0.35,
      atr14: 3.5,
      evaluationMode: 'SHADOW',
    });
    const r2 = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-NOW-2',
      currentMarketPrice: 3589.5,
      spreadUsd: 0.35,
      atr14: 3.5,
      evaluationMode: 'SHADOW',
    });

    expect(r1.unresolvedComparisonsCount).toBe(1);
    expect(r2.unresolvedComparisonsCount).toBe(1);

    const outboxCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_sync_outbox WHERE event_type = 'MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED'`)
        .get() as { cnt: number }
    ).cnt;
    expect(outboxCount).toBe(1);
  });

  it('persists COUNTERFACTUAL institutional lessons when backfilling resolved WAIT cycles and skips UNRESOLVED waits', () => {
    const resolvedWaitTs = Date.now() - 35 * 60_000;
    const resolvedWaitAt = new Date(resolvedWaitTs).toISOString();
    const closedMarketWaitAt = new Date(Date.now() - 37 * 60_000).toISOString();

    db.prepare(
      `INSERT INTO market_data (
         symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
       ) VALUES ('XAUUSD', 'M15', ?, 3600, 3602, 3596, 3598, 100, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
    ).run(resolvedWaitTs + 15 * 60_000);

    db.prepare(
      `INSERT INTO autonomous_cycles (
         id, trigger_source, status, signal, confidence, market_price, market_regime,
         audit_approval_status, trade_skip_reason, steps_json, started_at, completed_at
       ) VALUES (?, 'SCHEDULER', 'COMPLETED', 'WAIT', 55, 3600, 'اتجاه صاعد', 'APPROVED', 'LOW_CONFIDENCE', '[]', ?, ?)`
    ).run('CYC-WAIT-RESOLVED', resolvedWaitAt, resolvedWaitAt);

    db.prepare(
      `INSERT INTO autonomous_cycles (
         id, trigger_source, status, signal, confidence, market_price, market_regime,
         audit_approval_status, trade_skip_reason, steps_json, started_at, completed_at
       ) VALUES (?, 'SCHEDULER', 'COMPLETED', 'WAIT', 50, 3600, 'عرضي', 'APPROVED', 'MARKET_CLOSED_WEEKEND', '[]', ?, ?)`
    ).run('CYC-WAIT-UNRESOLVED', closedMarketWaitAt, closedMarketWaitAt);

    const res = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-WAIT-CUR',
      currentMarketPrice: 3598,
      spreadUsd: 0.35,
      atr14: 3.5,
      regimeLabel: 'اتجاه صاعد',
      evaluationMode: 'SHADOW',
    });

    expect(res.evaluatedWaitsCount).toBe(2);

    const ceoLessons = listMindLearningMemory('CEO-001', 'COUNTERFACTUAL');
    expect(ceoLessons.length).toBeGreaterThanOrEqual(1);
    const hasUnresolvedLesson = ceoLessons.some((m) => m.memoryKey.includes('UNRESOLVED'));
    expect(hasUnresolvedLesson).toBe(false);
    expect(ceoLessons.some((m) => m.sourceDecisionId === 'CYC-WAIT-RESOLVED')).toBe(true);
  });

  it('updates all memory metadata columns in MIND_MEMORY_SAVED outbox PG upsert', async () => {
    saveMindLearningMemory(
      'CEO-001',
      'COUNTERFACTUAL',
      'META_PG_SYNC_KEY',
      { title: 'v2' },
      db,
      {
        memoryCategory: 'COUNTERFACTUAL',
        evidenceStatus: 'OBSERVATION',
        confidence: 0.82,
        regime: 'TRENDING',
        sessionName: 'LONDON',
        errorClass: 'EARLY_EXIT',
        sourceDecisionId: 'CYC-META-1',
        relatedVersionIds: ['VER-1'],
        evidenceIds: ['EV-1'],
        expiresAt: '2027-01-01T00:00:00.000Z',
        conflictFlag: true,
        staleFlag: false,
      }
    );

    const capturedQueries: Array<{ sql: string; params: unknown[] }> = [];
    const fakePool = {
      query: async (sql: string, params: unknown[] = []) => {
        capturedQueries.push({ sql, params });
        return { rows: [], rowCount: 1 };
      },
    } as any;

    const result = await processMindSyncOutbox(fakePool, db, 10);
    expect(result.processed).toBeGreaterThanOrEqual(1);

    const memQuery = capturedQueries.find((q) => q.sql.includes('INSERT INTO pg_mind_learning_memory'));
    expect(memQuery).toBeTruthy();
    const sql = memQuery!.sql;
    expect(sql).toContain('regime = COALESCE(EXCLUDED.regime, pg_mind_learning_memory.regime)');
    expect(sql).toContain('session_name = COALESCE(EXCLUDED.session_name, pg_mind_learning_memory.session_name)');
    expect(sql).toContain('error_class = COALESCE(EXCLUDED.error_class, pg_mind_learning_memory.error_class)');
    expect(sql).toContain('source_decision_id = COALESCE(EXCLUDED.source_decision_id, pg_mind_learning_memory.source_decision_id)');
    expect(sql).toContain('related_version_ids_json = EXCLUDED.related_version_ids_json');
    expect(sql).toContain('evidence_ids_json = EXCLUDED.evidence_ids_json');
    expect(sql).toContain('expires_at = EXCLUDED.expires_at');
    expect(sql).toContain('conflict_flag = EXCLUDED.conflict_flag');
    expect(sql).toContain('stale_flag = EXCLUDED.stale_flag');
  });

  it('exposes POST /api/learning/outbox/requeue with RBAC enforcement and requeues FAILED/DEAD_LETTER rows', async () => {
    const viewerToken = createTestToken('VIEWER', 'REQUEUE');
    const adminToken = createTestToken('SUPER ADMIN', 'REQUEUE');

    queueMindSyncOutbox('MIND_MEMORY_SAVED', 'MEM-TEST', { id: 'MEM-TEST' });
    db.prepare(`UPDATE pg_mind_sync_outbox SET status = 'DEAD_LETTER', attempts = 5 WHERE aggregate_id = 'MEM-TEST'`).run();

    const app = express();
    app.use(express.json());
    registerApiRoutes(app);
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const unauth = await httpJson(server, 'POST', '/api/learning/outbox/requeue');
      expect(unauth.status).toBe(401);

      const forbidden = await httpJson(server, 'POST', '/api/learning/outbox/requeue', { token: viewerToken });
      expect(forbidden.status).toBe(403);

      const ok = await httpJson(server, 'POST', '/api/learning/outbox/requeue', {
        token: adminToken,
        body: { limit: 25 },
      });
      expect(ok.status).toBe(200);
      expect(ok.body.requeuedCount).toBe(1);
      expect(ok.body.outboxStats.pending).toBeGreaterThanOrEqual(1);
      expect(ok.body.outboxStats.deadLetter).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('counts unresolved shadow comparisons beyond the 40-row UI slice and maps INSUFFICIENT_SAMPLE reason', () => {
    const active = getActiveWeightVersion('EMP-006')!;
    const shadow = updateShadowWeightsBounded('EMP-006', {
      proposedDeltas: { sweepWickRatioMin: 0.02 },
      changeReason: 'audit-unresolved-count',
      evaluationMode: 'SHADOW',
    }).version;

    const baseTs = Date.now() - 100 * 60_000;
    for (let i = 0; i < 45; i++) {
      insertShadowComparison({
        id: `SC-BULK-${i}`,
        mindId: 'EMP-006',
        cycleOrTradeId: `CYC-BULK-${i}`,
        activeVersionId: active.id,
        shadowVersionId: shadow.id,
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        diverged: true,
        activeConfidence: 50,
        shadowConfidence: 60,
        simulatedPnlDelta: null,
        details: {},
        createdAt: new Date(baseTs + i * 60_000).toISOString(),
      });
    }

    expect(countUnresolvedShadowComparisonsForMind('EMP-006')).toBe(45);
    const [overview] = getMindLearningOverview('EMP-006');
    expect(overview.unresolvedShadowComparisonsCount).toBe(45);

    const val = runCandidateStatisticalValidation('EMP-006', shadow.id, { persistStatusTransition: false });
    expect(val.details.rawComparisonsCount).toBe(45);
    expect(val.details.resolvedPairedCount).toBe(0);
    expect(val.details.unresolvedShadowComparisonsCount).toBe(45);
    expect(Number(val.details.excludedUnknownCount)).toBe(45);

    const [overviewAfterVal] = getMindLearningOverview('EMP-006');
    expect(overviewAfterVal.validationStatusReason).toBe('VALIDATION_FAILED');
  });

  it('queries BH-FDR peer p-values per mind even when one mind has >24 recent validation runs', () => {
    const emp5Active = getActiveWeightVersion('EMP-005')!;
    const emp6Active = getActiveWeightVersion('EMP-006')!;
    const now = Date.now();

    // Older peer validation run for EMP-006
    insertValidationRun({
      id: 'MVR-PEER-EMP6',
      mindId: 'EMP-006',
      candidateVersionId: emp6Active.id,
      baselineVersionId: null,
      passed: false,
      sampleSize: 10,
      pairedCount: 10,
      pValue: 0.04,
      fdrQValue: 0.04,
      ciLow: null,
      ciHigh: null,
      wilcoxonStat: null,
      dsr: null,
      pbo: null,
      brierScore: null,
      ece: null,
      costStressPassed: true,
      reproducibilityHash: 'hash-emp6',
      details: {},
      createdAt: new Date(now - 60 * 60_000).toISOString(),
    });

    // Flood 30 newer validation runs on EMP-005 to push EMP-006 out of any global LIMIT 24 window
    for (let i = 0; i < 30; i++) {
      insertValidationRun({
        id: `MVR-FLOOD-EMP5-${i}`,
        mindId: 'EMP-005',
        candidateVersionId: emp5Active.id,
        baselineVersionId: null,
        passed: false,
        sampleSize: 5,
        pairedCount: 5,
        pValue: 0.25,
        fdrQValue: 0.25,
        ciLow: null,
        ciHigh: null,
        wilcoxonStat: null,
        dsr: null,
        pbo: null,
        brierScore: null,
        ece: null,
        costStressPassed: true,
        reproducibilityHash: `hash-emp5-${i}`,
        details: {},
        createdAt: new Date(now - (30 - i) * 1000).toISOString(),
      });
    }

    const ceoActive = getActiveWeightVersion('CEO-001')!;
    const ceoShadow = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { regimeAlignmentWeight: 0.02 },
      changeReason: 'audit-fdr-peers',
      evaluationMode: 'SHADOW',
    }).version;

    // Insert 4 distinct positive replayed comparisons so CEO-001 gets a non-null pValue and BH-FDR runs across peers
    for (let i = 0; i < 4; i++) {
      insertShadowComparison({
        id: `SC-FDR-${i}`,
        mindId: 'CEO-001',
        cycleOrTradeId: `CYC-FDR-${i}`,
        activeVersionId: ceoActive.id,
        shadowVersionId: ceoShadow.id,
        activeDecision: 'WAIT',
        shadowDecision: 'BUY',
        diverged: true,
        activeConfidence: 50,
        shadowConfidence: 65,
        simulatedPnlDelta: 12 + i,
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        datasetId: 'DS-AUDIT-FDR',
        candleSource: 'Deriv WebSocket (frxXAUUSD)',
        evidenceHash: `fdr-hash-${i}`,
        details: {},
        createdAt: new Date(now - (10 - i) * 60_000).toISOString(),
      });
    }

    const run = runCandidateStatisticalValidation('CEO-001', ceoShadow.id, { persistStatusTransition: false });
    expect(run.pValue).not.toBeNull();
    expect(run.fdrQValue).not.toBeNull();
    // With EMP-005 (0.25) and EMP-006 (0.04) both included, BH-FDR adjusts strictly upward above raw pValue
    expect(run.fdrQValue!).toBeGreaterThan(run.pValue!);
  });
});
