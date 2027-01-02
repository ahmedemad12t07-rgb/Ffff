import http from 'node:http';
import express from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { signSessionToken } from '../../auth.ts';
import { db, initDatabase } from '../../db.ts';
import { setOfflineBuildMode } from '../../offlineMode.ts';
import { registerApiRoutes } from '../../routes.ts';
import { approveEmergencyRecovery, ensureEmp011Database } from '../../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';
import { EMP008_CALENDAR_SYNC_STATE_KEY } from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import * as postgresStore from '../../persistence/postgresStore.ts';
import { runMasterAutonomousCycle } from '../autonomousLoopEngine.ts';
import { closeDemoTrade, ensureDemoAccountReady, openDemoTrade } from '../demoTradingEngine.ts';
import {
  ensureMindLearningBaselines,
  evaluateClosedTradeForMinds,
  evaluateCounterfactualWaitCycles,
  getActiveMindWeights,
  getFastActiveWeightsSnapshot,
  getShadowMindWeights,
  invalidateMindWeightsCache,
  MIN_EVALUATIONS_FOR_PROMOTION,
  MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
  promoteOrRollbackMindWeights,
  recordShadowComparison,
  runWorstCaseStressForCandidate,
  updateShadowWeightsBounded,
  type LearningMindId,
} from '../mindShadowLearningEngine.ts';
import { runSpecialistEmp006 } from '../marketIntelligenceEngine.ts';
import { selectIntelligentStrategies } from '../strategyDirectorEngine.ts';
import { evaluateUnifiedPreExecutionGate } from '../preExecutionGate.ts';
import {
  ensureMindLearningSqliteSchema,
  listRewardEvaluations,
  listShadowComparisons,
} from '../../persistence/mindLearningPostgres.ts';

const MARKET_OPEN_MS = Date.parse('2026-12-15T14:00:00.000Z');

function buildTestQuote(nowMs: number, midOverride = 3705.18): freeGoldFeed.LiveGoldQuote {
  const bid = Number((midOverride - 0.175).toFixed(2));
  const ask = Number((midOverride + 0.175).toFixed(2));
  return {
    symbol: 'XAUUSD',
    bid,
    ask,
    mid: Number(midOverride.toFixed(2)),
    spread: 0.35,
    last: Number(midOverride.toFixed(2)),
    open: 3700.0,
    high: 3706.0,
    low: 3699.0,
    previousClose: 3698.0,
    change: 7.18,
    changePct: 0.19,
    timestamp: new Date(nowMs - 4_000).toISOString(),
    latencyMs: 18,
    dataSource: 'Deriv WebSocket (frxXAUUSD)',
    keySource: 'DERIV_PUBLIC_WS',
    cached: false,
    isLive: true,
    isStoredFallback: false,
    ageSeconds: 4,
    staleReason: null,
    dualSourceConfirmed: true,
  };
}

function seedNeutralCandles(nowMs: number) {
  db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
  const ins = db.prepare(
    `INSERT INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 100, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
  );
  const tx = db.transaction(() => {
    for (const tf of ['M15', 'H1', 'H4']) {
      const step = tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
      for (let i = 0; i < 65; i++) {
        const ts = nowMs - (64 - i) * step;
        const delta = i % 2 === 0 ? 1.2 : -1.2;
        const open = 3705.0;
        const close = Number((3705.0 + delta).toFixed(2));
        ins.run(tf, ts, open, Math.max(open, close) + 2.0, Math.min(open, close) - 2.0, close);
      }
    }
  });
  tx();
}

function startApiServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  registerApiRoutes(app);
  const server = http.createServer(app);
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function createSignedUserToken(roleId: 'VIEWER' | 'ANALYST' | 'AUDITOR' | 'SUPER ADMIN', idSuffix: string) {
  const userId = `USR-LEARN-${roleId.replace(/\s+/g, '')}-${idSuffix}`;
  const email = `${userId.toLowerCase()}@test.local`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES (?, ?, ?, 'TEST_HASH', ?, 'ACTIVE', ?)`
  ).run(userId, email, `Test ${roleId}`, roleId, now);

  const token = signSessionToken({
    id: userId,
    email,
    full_name: `Test ${roleId}`,
    role_id: roleId,
    status: 'ACTIVE',
  });
  return { userId, token };
}

async function flushImmediate() {
  vi.runAllTimers();
  await new Promise<void>((resolve) => setImmediate(() => resolve()));
  await new Promise<void>((resolve) => setImmediate(() => resolve()));
}

function seedPromotionSampleEvidence(mindId: LearningMindId) {
  for (let i = 1; i <= MIN_EVALUATIONS_FOR_PROMOTION; i++) {
    evaluateClosedTradeForMinds({
      tradeId: `INT-TRD-${mindId}-${i}`,
      direction: 'BUY',
      entryPrice: 3700,
      exitPrice: 3706,
      stopLoss: 3696,
      takeProfit: 3708,
      netPnl: 25,
      spreadAtEntryUsd: 0.35,
      confidenceAtEntry: 75,
      holdMinutes: 20,
      closedReason: 'TP',
      evaluationMode: 'SHADOW',
      targetMinds: [mindId],
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      priceSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: `DS-INT-${mindId}`,
      claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
  }
  for (let i = 1; i <= MIN_SHADOW_COMPARISONS_FOR_PROMOTION; i++) {
    recordShadowComparison({
      mindId,
      cycleOrTradeId: `INT-CMP-${mindId}-${i}`,
      activeDecision: 'BUY',
      shadowDecision: 'BUY',
      activeConfidence: 74,
      shadowConfidence: 76,
      simulatedPnlDelta: 12.5,
      candleSource: 'Deriv WebSocket (frxXAUUSD)',
      datasetId: `DS-INT-${mindId}`,
      evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
      ohlcValid: true,
      noLookahead: true,
      horizonComplete: true,
    });
  }
}

describe('Step 3 & Step 4: Non-Blocking Learning Hooks, Fast Cache, Governance Sovereignty & API Routes', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
    ensureEmp008Database();
    ensureEmp011Database();
    ensureEmp014Database();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(MARKET_OPEN_MS));
    invalidateMindWeightsCache();
    ensureDemoAccountReady(10000);

    db.prepare(`DELETE FROM positions WHERE account_id = 'ACC-PRIMARY'`).run();
    db.prepare(
      `DELETE FROM execution_reports WHERE order_id IN (SELECT id FROM orders WHERE account_id = 'ACC-PRIMARY')`
    ).run();
    db.prepare(`DELETE FROM orders WHERE account_id = 'ACC-PRIMARY'`).run();
    db.prepare(
      `UPDATE risk_profiles
       SET halted = 0, halt_reason = NULL, max_total_drawdown_pct = 25, max_risk_per_trade_pct = 5,
           broker_contract_size = 100, broker_tick_size = 0.01, broker_tick_value = 1,
           broker_leverage = 100, broker_min_lot = 0.01, broker_lot_step = 0.01, broker_max_lot = 50
       WHERE id = 'DEFAULT-RISK'`
    ).run();
    db.prepare(`DELETE FROM audit_findings`).run();
    db.prepare(`DELETE FROM mgr4_findings`).run();
    db.prepare(`DELETE FROM emp014_audit_findings`).run();
    db.prepare(`DELETE FROM emp008_economic_calendar`).run();
    db.prepare(`DELETE FROM mgr1_economic_events`).run();
    const freshSyncIso = new Date(MARKET_OPEN_MS).toISOString();
    db.prepare(
      `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
       VALUES (?, ?, 'EMP-008', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      EMP008_CALENDAR_SYNC_STATE_KEY,
      JSON.stringify({
        status: 'SUCCESS',
        providerId: 'LICENSED_NEWS_PROVIDER',
        lastAttemptAt: freshSyncIso,
        lastSuccessAt: freshSyncIso,
        lastError: null,
        eventsSynced: 0,
        triggerSource: 'TEST_FIXTURE',
      }),
      freshSyncIso
    );
    approveEmergencyRecovery({
      actorId: 'TEST-CLEAN',
      actorRole: 'ADMIN',
      reason: 'Reset test fixture',
      verifiedConditions: ['CLEAN'],
    });
    setOfflineBuildMode(false, 'SYSTEM');

    db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
    db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
    db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
    db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('serves active mind weights from fast memory cache and invalidates cleanly on promotion/rollback', () => {
    const first = getFastActiveWeightsSnapshot(30_000);
    expect(first.source).toBe('DB');
    expect(first.versionsByMind['CEO-001']).toBe(1);

    const second = getFastActiveWeightsSnapshot(30_000);
    expect(second.source).toBe('CACHE');

    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.03 },
      evaluationMode: 'SHADOW',
    });
    seedNeutralCandles(MARKET_OPEN_MS);
    seedPromotionSampleEvidence('CEO-001');
    const stress = runWorstCaseStressForCandidate('CEO-001', v2.id);
    expect(stress.passed).toBe(true);
    vi.advanceTimersByTime(31 * 60_000);
    const promo = promoteOrRollbackMindWeights('CEO-001', v2.id, 'CACHE_TEST');
    expect(promo.promoted).toBe(true);

    // Cache should have been invalidated and reflect v2 immediately
    const afterPromo = getFastActiveWeightsSnapshot(30_000);
    expect(afterPromo.source).toBe('DB');
    expect(afterPromo.versionsByMind['CEO-001']).toBe(2);
  });

  it('triggers non-blocking shadow evaluation & bounded update when closing a demo trade', async () => {
    ensureMindLearningBaselines();
    seedNeutralCandles(MARKET_OPEN_MS);
    const quote = buildTestQuote(MARKET_OPEN_MS);
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(quote);

    const { userId } = createSignedUserToken('SUPER ADMIN', 'CLOSE1');
    const opened = await openDemoTrade({
      userId,
      userEmail: 'close@test.local',
      userRole: 'SUPER ADMIN',
      direction: 'BUY',
      lots: 0.05,
      prefetchedQuote: quote,
    });

    // Close on slightly profitable exit quote
    const closeQuote: freeGoldFeed.LiveGoldQuote = {
      ...quote,
      bid: 3711.0,
      ask: 3711.35,
      mid: 3711.18,
    };
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(closeQuote);

    const closed = await closeDemoTrade({
      positionId: opened.position.id,
      userId,
      userEmail: 'close@test.local',
      userRole: 'SUPER ADMIN',
    });
    expect(closed.position.status).toBe('CLOSED');

    await flushImmediate();

    const activeEvals = listRewardEvaluations(undefined, 20, 'ACTIVE').filter((e) => e.sourceRefId === opened.position.id);
    const shadowEvals = listRewardEvaluations(undefined, 20, 'SHADOW').filter((e) => e.sourceRefId === opened.position.id);
    expect(activeEvals).toHaveLength(6);
    expect(shadowEvals).toHaveLength(6);
    expect([...activeEvals, ...shadowEvals].every((e) => e.sourceType === 'CLOSED_TRADE')).toBe(true);
  });

  it('keeps MGR-003 and MGR-004 sovereign over learned weights and records non-blocking shadow comparisons & WAIT counterfactuals', async () => {
    ensureMindLearningBaselines();
    seedNeutralCandles(MARKET_OPEN_MS);
    const quote = buildTestQuote(MARKET_OPEN_MS);

    // Promote MGR-001 v2 with looser confidence floor (50) — MGR-003 & MGR-004 MUST still block when halted
    const { version: mgr1V2 } = updateShadowWeightsBounded('MGR-001', {
      proposedDeltas: { confidenceFloor: -2 },
      evaluationMode: 'SHADOW',
    });
    seedPromotionSampleEvidence('MGR-001');
    const stress = runWorstCaseStressForCandidate('MGR-001', mgr1V2.id);
    expect(stress.passed).toBe(true);
    vi.advanceTimersByTime(31 * 60_000);
    expect(promoteOrRollbackMindWeights('MGR-001', mgr1V2.id).promoted).toBe(true);

    // Verify Kill Switch blocks pre-execution gate even with promoted MGR-001 weights
    db.prepare(`UPDATE risk_profiles SET halted = 1, halt_reason = 'SOVEREIGN_CHECK' WHERE id = 'DEFAULT-RISK'`).run();
    const haltedGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 85,
      quote,
      nowMs: MARKET_OPEN_MS,
      requestedLots: 0.05,
    });
    expect(haltedGate.allowed).toBe(false);
    expect(haltedGate.hardGovernanceBlocked).toBe(true);
    expect(haltedGate.primaryBlockCode).toBe('MGR003_KILL_SWITCH_HALTED');
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();

    // Restore clock to MARKET_OPEN_MS after the 31m promotion cooldown check so cycle1 has a fresh quote and cycle2 advances forward by 5m
    vi.setSystemTime(new Date(MARKET_OPEN_MS));

    // Run autonomous cycle with WAIT neutral market and confirm non-blocking telemetry runs after cycle finishes
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(quote);
    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockResolvedValue({
      connected: true,
      timeframe: 'M15',
      candlesImported: 0,
      latestPrice: quote.mid,
      changePct: 0.19,
      dataSource: 'TestMockFeed',
      latencyMs: 4,
    });
    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
      db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all() as any
    );

    const cycle1 = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle1.status).toBe('COMPLETED');
    expect(cycle1.signal).toBe('WAIT');

    await flushImmediate();

    const comparisons = listShadowComparisons(undefined, 20).filter((c) => c.cycleOrTradeId === cycle1.id);
    expect(comparisons).toHaveLength(6);

    // Cycle 1 MUST NOT be evaluated immediately during cycle 1
    const immediateWaitEvals = listRewardEvaluations(undefined, 20).filter(
      (e) => e.sourceType === 'COUNTERFACTUAL_WAIT' && e.sourceRefId === cycle1.id
    );
    expect(immediateWaitEvals).toHaveLength(0);

    // Advance 15 minutes (matching M15 horizonMs) and seed the matured M15 candle -> cycle 1 WAIT is evaluated honestly
    const cycle2TsMs = MARKET_OPEN_MS + 15 * 60_000;
    vi.setSystemTime(new Date(cycle2TsMs));
    const quote2 = buildTestQuote(cycle2TsMs);
    db.prepare(
      `INSERT INTO market_data (
         symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
       ) VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, 100, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
    ).run(cycle2TsMs, 3705.0, quote2.mid + 2.0, quote2.mid - 2.0, quote2.mid);
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(quote2);
    const cycle2 = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle2.status).toBe('COMPLETED');

    await flushImmediate();

    const waitEvals = listRewardEvaluations(undefined, 20).filter(
      (e) => e.sourceType === 'COUNTERFACTUAL_WAIT' && e.sourceRefId === cycle1.id
    );
    expect(waitEvals).toHaveLength(6);
  });

  it('creates bounded SHADOW v2+ automatically after 3 real M15 WAIT evaluations and isolates EMP-005/EMP-006 weightsOverride', async () => {
    ensureMindLearningBaselines();
    seedNeutralCandles(MARKET_OPEN_MS);

    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
      db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all() as any
    );

    // Run 5 autonomous WAIT cycles separated by 15 minutes (matching M15 horizon) with corresponding M15 candles
    for (let i = 0; i < 5; i++) {
      const tsMs = MARKET_OPEN_MS + i * 15 * 60_000;
      vi.setSystemTime(new Date(tsMs));
      const q = buildTestQuote(tsMs, 3705.18 + i * 1.1);
      if (i > 0) {
        db.prepare(
          `INSERT INTO market_data (
             symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
           ) VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, 100, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
        ).run(tsMs, Number((q.mid - 0.5).toFixed(2)), q.mid + 2.0, q.mid - 2.0, q.mid);
      }
      vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(q);
      vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockResolvedValue({
        connected: true,
        timeframe: 'M15',
        candlesImported: 0,
        latestPrice: q.mid,
        changePct: 0.19,
        dataSource: 'TestMockFeed',
        latencyMs: 4,
      });
      const cyc = await runMasterAutonomousCycle('MANUAL_TRIGGER');
      expect(cyc.status).toBe('COMPLETED');
      await flushImmediate();
    }

    // With 3+ matured M15 SHADOW WAIT evaluations and V3 specialized per-mind scoring:
    // ACTIVE must remain strictly at v1 for all minds, and specialized minds with qualifying signal create frozen SHADOW v2+ independently.
    let shadowCreatedCount = 0;
    for (const mindId of ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-006', 'EMP-007'] as LearningMindId[]) {
      expect(getActiveMindWeights(mindId).version.versionNumber).toBe(1);
      if (getShadowMindWeights(mindId).version.versionNumber >= 2) {
        shadowCreatedCount += 1;
      }
    }
    expect(shadowCreatedCount).toBeGreaterThanOrEqual(3);

    // Verify isolated EMP-006 / EMP-005 override does not mutate DB or active snapshot
    const beforeEmp6 = getActiveMindWeights('EMP-006').weights.breakoutCloseBufferUsd;
    const nowTs = Date.now();
    const synthBars = Array.from({ length: 30 }, (_, idx) => {
      const isLast = idx === 29;
      return {
        ts: nowTs - (29 - idx) * 15 * 60_000,
        open: isLast ? 2701.0 : 2700.0,
        high: isLast ? 2702.6 : 2702.0,
        low: isLast ? 2700.5 : 2699.0,
        close: isLast ? 2702.45 : 2701.0,
        volume: 500,
        spread: 0.35,
        data_source: 'TEST',
        is_demo: 1,
      };
    });
    const activeEmp6Run = runSpecialistEmp006('M15', synthBars);
    const shadowEmp6Run = runSpecialistEmp006('M15', synthBars, { breakoutCloseBufferUsd: 0.6 });
    expect(activeEmp6Run.sweepBehavior).toBe('BUY_SIDE_EXPANSION_BREAKOUT');
    expect(shadowEmp6Run.sweepBehavior).toBe('CONSOLIDATION_INSIDE_RANGE');
    expect(getActiveMindWeights('EMP-006').weights.breakoutCloseBufferUsd).toBe(beforeEmp6);

    const str19Before = db.prepare(`SELECT last_run_at, last_output_summary FROM mgr2_engines WHERE engine_id = 'STR-19'`).get() as
      | { last_run_at: string | null; last_output_summary: string | null }
      | undefined;
    selectIntelligentStrategies('M15', {
      weightsOverride: { 'EMP-005': { minOosTrades: 35 }, 'EMP-006': { breakoutCloseBufferUsd: 0.6 } },
      persistTelemetry: false,
    });
    const str19After = db.prepare(`SELECT last_run_at, last_output_summary FROM mgr2_engines WHERE engine_id = 'STR-19'`).get() as
      | { last_run_at: string | null; last_output_summary: string | null }
      | undefined;
    expect(str19After).toEqual(str19Before);

    // Ensure evaluationMode filter separates ACTIVE from SHADOW in updateShadowWeightsBounded
    evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-FILTER-TEST',
      intendedDirection: 'BUY',
      priceAtDecision: 2700,
      priceAfterHorizon: 2715,
      evaluationMode: 'ACTIVE',
      targetMinds: ['EMP-005'],
    });
    const shadowOnly = listRewardEvaluations('EMP-005', 20, 'SHADOW');
    expect(shadowOnly.every((e) => e.evaluationMode === 'SHADOW')).toBe(true);
  });

  it('catches rejected async routes via Express global error middleware and returns structured 500 JSON', async () => {
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    registerApiRoutes(app);

    // Trigger unhandled rejection on an actual unwrapped async route (/api/persistence/hydrate-from-cloud)
    vi.spyOn(postgresStore, 'hydrateFromPostgresOnDemand').mockRejectedValue(
      new Error('Simulated PostgreSQL socket reset during hydration')
    );
    const auditor = createSignedUserToken('AUDITOR', 'ERR500');

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/persistence/hydrate-from-cloud`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auditor.token}` },
      });
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error_code: string; error: string };
      expect(body.error_code).toBe('INTERNAL_SERVER_ERROR');
      expect(body.error).toBeTruthy();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('enforces auth, mind allowlist, and role permissions on /api/learning monitoring and rollback routes', async () => {
    ensureMindLearningBaselines();
    // Promote CEO-001 to v2 so rollback has a valid parent v1
    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
      evaluationMode: 'SHADOW',
    });
    seedNeutralCandles(MARKET_OPEN_MS);
    seedPromotionSampleEvidence('CEO-001');
    expect(runWorstCaseStressForCandidate('CEO-001', v2.id).passed).toBe(true);
    vi.advanceTimersByTime(31 * 60_000);
    expect(promoteOrRollbackMindWeights('CEO-001', v2.id).promoted).toBe(true);
    expect(getActiveMindWeights('CEO-001').version.versionNumber).toBe(2);

    const srv = await startApiServer();
    try {
      const viewer = createSignedUserToken('VIEWER', 'API1');
      const analyst = createSignedUserToken('ANALYST', 'API1');
      const auditor = createSignedUserToken('AUDITOR', 'API1');

      // 1. Unauthenticated -> 401
      const unauth = await fetch(`${srv.baseUrl}/api/learning/overview`);
      expect(unauth.status).toBe(401);

      // 2. Authenticated overview -> 200 with all 6 minds and diagnostics
      const overviewRes = await fetch(`${srv.baseUrl}/api/learning/overview`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(overviewRes.status).toBe(200);
      const overviewJson = (await overviewRes.json()) as {
        allowedMinds: string[];
        minds: any[];
        diagnostics: {
          learningMirrorFailures: number;
          learningHookFailures: number;
          lastLearningError: string | null;
          lastLearningErrorAt: string | null;
        };
      };
      expect(overviewJson.allowedMinds).toHaveLength(6);
      expect(overviewJson.minds).toHaveLength(6);
      expect(typeof overviewJson.diagnostics.learningMirrorFailures).toBe('number');
      expect(typeof overviewJson.diagnostics.learningHookFailures).toBe('number');

      const persistRes = await fetch(`${srv.baseUrl}/api/persistence/status`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(persistRes.status).toBe(200);
      const persistJson = (await persistRes.json()) as {
        learningDiagnostics: {
          learningMirrorFailures: number;
          learningHookFailures: number;
          lastLearningError: string | null;
          lastLearningErrorAt: string | null;
        };
      };
      expect(typeof persistJson.learningDiagnostics.learningMirrorFailures).toBe('number');
      expect(typeof persistJson.learningDiagnostics.learningHookFailures).toBe('number');

      // 3. Disallowed mind query -> 400
      const badMind = await fetch(`${srv.baseUrl}/api/learning/minds/MGR-003`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(badMind.status).toBe(400);

      // 4. VIEWER and ANALYST forbidden from manual rollback -> 403
      const viewerRb = await fetch(`${srv.baseUrl}/api/learning/minds/CEO-001/rollback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${viewer.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Unauthorized attempt' }),
      });
      expect(viewerRb.status).toBe(403);

      const analystRb = await fetch(`${srv.baseUrl}/api/learning/minds/CEO-001/rollback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${analyst.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Analyst unauthorized attempt' }),
      });
      expect(analystRb.status).toBe(403);

      // 5. Missing reason -> 400
      const emptyReasonRb = await fetch(`${srv.baseUrl}/api/learning/minds/CEO-001/rollback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auditor.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: '   ' }),
      });
      expect(emptyReasonRb.status).toBe(400);

      // 6. AUDITOR authorized manual rollback -> 200 & reverts CEO-001 v2 back to v1
      const okRb = await fetch(`${srv.baseUrl}/api/learning/minds/CEO-001/rollback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auditor.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'تراجع إداري وتدقيقي مخطط للاختبار' }),
      });
      expect(okRb.status).toBe(200);
      const okJson = (await okRb.json()) as { action: string; rolledBack: boolean; version: { versionNumber: number } };
      expect(okJson.action).toBe('ROLLED_BACK');
      expect(okJson.rolledBack).toBe(true);
      expect(okJson.version.versionNumber).toBe(1);
      expect(getActiveMindWeights('CEO-001').version.versionNumber).toBe(1);

      // 7. POST /api/learning/evaluate-promotions enforces role permissions & promotes eligible candidates
      const viewerEval = await fetch(`${srv.baseUrl}/api/learning/evaluate-promotions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(viewerEval.status).toBe(403);

      updateShadowWeightsBounded('CEO-001', {
        proposedDeltas: { defensiveWaitBias: 0.02 },
        evaluationMode: 'SHADOW',
      });
      seedPromotionSampleEvidence('CEO-001');
      const auditorEval = await fetch(`${srv.baseUrl}/api/learning/evaluate-promotions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auditor.token}` },
      });
      expect(auditorEval.status).toBe(200);
      const evalJson = (await auditorEval.json()) as {
        evaluated: number;
        promotedCount: number;
        results: Array<{ mindId: string; outcome: string }>;
      };
      expect(evalJson.evaluated).toBe(1);
      expect(evalJson.promotedCount).toBe(1);
      expect(evalJson.results[0].mindId).toBe('CEO-001');
      expect(evalJson.results[0].outcome).toBe('PROMOTED');
    } finally {
      await srv.close();
    }
  });
});
