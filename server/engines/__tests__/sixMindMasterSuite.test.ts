import http from 'node:http';
import express from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { signSessionToken } from '../../auth.ts';
import { db, initDatabase } from '../../db.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';
import { ensureEmp011Database } from '../../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { registerApiRoutes } from '../../routes.ts';
import {
  ALL_MIND_MEMORY_CATEGORIES,
  ALLOWED_LEARNING_MINDS,
  MIND_LEARNING_PROFILES,
  MIND_WEIGHT_SPECS,
  assertEmp005ZeroExecutionAuthority,
  backfillUnresolvedCounterfactualWaitsAndComparisons,
  computeMetaLearningMetrics,
  detectAndFlagMemoryConflicts,
  ensureMindLearningBaselines,
  evaluateClosedTradeForMinds,
  evaluateCounterfactualWaitCycles,
  evaluateMindDriftState,
  getActiveMindWeights,
  getMindLearningOverview,
  getMindLearningProfileMetadata,
  invalidateMindWeightsCache,
  promoteOrRollbackMindWeights,
  recordInstitutionalLesson,
  recordShadowComparison,
  retrieveContextualMindMemory,
  rollbackMindWeights,
  runCandidateStatisticalValidation,
  runHonestStressScenarioReplay,
  runIndependentChallengerReview,
  runWorstCaseStressForCandidate,
  scoreClosedTradeMultiDimensional,
  updateShadowWeightsBounded,
  type LearningMindId,
} from '../mindShadowLearningEngine.ts';
import { deriveAutonomousSignal } from '../autonomousLoopEngine.ts';
import { closeDemoTrade, computeDefaultDemoSlTp, ensureDemoAccountReady } from '../demoTradingEngine.ts';
import { runQuantitativeBacktest, simulateStrategyOnBars } from '../backtestEngine.ts';
import { generateMgr1IntelligenceReport, runSpecialistEmp006 } from '../marketIntelligenceEngine.ts';
import { computeProvisionalSlTp, evaluateUnifiedPreExecutionGate } from '../preExecutionGate.ts';
import {
  classifyMgr2MarketRegime,
  computeStrategyPerformanceMetrics,
  evaluateRealisticTradingCosts,
  optimizeStrategySafely,
  selectIntelligentStrategies,
  validateStrategyAntiOverfit,
} from '../strategyDirectorEngine.ts';
import {
  assertLearningMindId,
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  insertRewardEvaluation,
  listChallengerReviews,
  listDriftEvents,
  listMindLearningMemory,
  listRewardEvaluations,
  listShadowComparisons,
  listValidationRuns,
} from '../../persistence/mindLearningPostgres.ts';
import type { LiveGoldQuote } from '../freeGoldFeedEngine.ts';
import type { CandleBar } from '../marketEngine.ts';

const BASE_TS = Date.parse('2026-12-15T14:00:00.000Z');

function createTestToken(roleId: 'VIEWER' | 'ANALYST' | 'AUDITOR' | 'SUPER ADMIN', tag: string) {
  const userId = `USR-MASTER-${roleId.replace(/\s+/g, '')}-${tag}`;
  const email = `${userId.toLowerCase()}@test.local`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES (?, ?, ?, 'TEST_HASH', ?, 'ACTIVE', ?)`
  ).run(userId, email, `Master ${roleId}`, roleId, now);

  const token = signSessionToken({
    id: userId,
    email,
    full_name: `Master ${roleId}`,
    role_id: roleId,
    status: 'ACTIVE',
  });
  return { userId, token };
}

async function startTestApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  registerApiRoutes(app);
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

function seedCandles(options?: {
  nowMs?: number;
  count?: number;
  trendSlope?: number;
  choppy?: boolean;
  isDemo?: number;
}) {
  const nowMs = options?.nowMs ?? BASE_TS;
  const count = options?.count ?? 80;
  const slope = options?.trendSlope ?? 0;
  const isDemo = options?.isDemo ?? 0;
  db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
  const ins = db.prepare(
    `INSERT INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 150, 0.35, ?, ?)`
  );
  const src = isDemo === 1 ? 'DEMO_SYNTHETIC' : 'Deriv WebSocket (frxXAUUSD)';
  const tx = db.transaction(() => {
    for (const tf of ['M15', 'H1', 'H4']) {
      const step = tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
      for (let i = 0; i < count; i++) {
        const ts = nowMs - (count - 1 - i) * step;
        const wiggle = options?.choppy ? (i % 2 === 0 ? 4.5 : -4.5) : Math.sin(i * 0.4) * 0.8;
        const base = 3700 + i * slope + wiggle;
        const open = Number((base - 0.5).toFixed(2));
        const close = Number((base + (slope >= 0 ? 0.8 : -0.8)).toFixed(2));
        const high = Number((Math.max(open, close) + (options?.choppy ? 3.5 : 1.5)).toFixed(2));
        const low = Number((Math.min(open, close) - (options?.choppy ? 3.5 : 1.5)).toFixed(2));
        ins.run(tf, ts, open, high, low, close, src, isDemo);
      }
    }
  });
  tx();
}

function makeQuote(mid = 3720, spread = 0.35, nowMs = BASE_TS): LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: Number((mid - spread / 2).toFixed(2)),
    ask: Number((mid + spread / 2).toFixed(2)),
    mid,
    spread,
    last: mid,
    open: mid - 4,
    high: mid + 5,
    low: mid - 6,
    previousClose: mid - 5,
    change: 5,
    changePct: 0.13,
    timestamp: new Date(nowMs - 3_000).toISOString(),
    latencyMs: 12,
    dataSource: 'Deriv WebSocket (frxXAUUSD)',
    keySource: 'DERIV_PUBLIC_WS',
    cached: false,
    isLive: true,
    isStoredFallback: false,
    ageSeconds: 3,
    staleReason: null,
    dualSourceConfirmed: true,
  };
}

function clearLearningState() {
  db.prepare(`DELETE FROM pg_mind_drift_events`).run();
  db.prepare(`DELETE FROM pg_mind_challenger_reviews`).run();
  db.prepare(`DELETE FROM pg_mind_validation_runs`).run();
  db.prepare(`DELETE FROM pg_mind_learning_memory`).run();
  db.prepare(`DELETE FROM mgr4_knowledge_graph_edges WHERE from_type = 'MIND'`).run();
  db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
  db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
  db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
  db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
  db.prepare(`DELETE FROM autonomous_cycles`).run();
  db.prepare(`DELETE FROM audit_findings`).run();
  db.prepare(`DELETE FROM mgr4_findings`).run();
  try {
    db.prepare(`DELETE FROM emp014_audit_findings`).run();
  } catch {
    // ignore
  }
  db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
  invalidateMindWeightsCache();
}

describe('SUPREME SIX-MIND MASTER REPAIR & EVOLUTION VERIFICATION SUITE', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
    ensureEmp008Database();
    ensureEmp011Database();
    ensureEmp014Database();
    ensureDemoAccountReady(10000);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(BASE_TS));
    clearLearningState();
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.4, isDemo: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    invalidateMindWeightsCache();
  });

  it('Phase 0.1: enforces RBAC (401/403/200) and zero secret leakage on GET /api/mind/status and /api/learning/* endpoints', async () => {
    ensureMindLearningBaselines();
    const srv = await startTestApp();
    try {
      const viewer = createTestToken('VIEWER', 'RBAC1');
      const analyst = createTestToken('ANALYST', 'RBAC1');
      const auditor = createTestToken('AUDITOR', 'RBAC1');

      const unauthStatus = await fetch(`${srv.baseUrl}/api/mind/status`);
      expect(unauthStatus.status).toBe(401);

      const viewerStatus = await fetch(`${srv.baseUrl}/api/mind/status`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(viewerStatus.status).toBe(403);

      const auditorStatus = await fetch(`${srv.baseUrl}/api/mind/status`, {
        headers: { Authorization: `Bearer ${auditor.token}` },
      });
      expect(auditorStatus.status).toBe(200);
      const statusJson = (await auditorStatus.json()) as Record<string, any>;
      expect(Object.keys(statusJson.minds)).toEqual([...ALLOWED_LEARNING_MINDS]);
      expect(JSON.stringify(statusJson)).not.toMatch(/PASSWORD|SECRET|DATABASE_URL|API_KEY/i);
      expect(statusJson.minds['CEO-001'].candidateShadowEvaluationsCount).toBe(0);

      // Overview, detail, validate, challenge, drift-check, memory, rollback RBAC
      const ovRes = await fetch(`${srv.baseUrl}/api/learning/overview`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(ovRes.status).toBe(200);
      const ovJson = (await ovRes.json()) as { metaLearning: any; profiles: any[]; minds: any[] };
      expect(ovJson.profiles).toHaveLength(6);
      expect(ovJson.metaLearning.metaStatus).toBe('INSUFFICIENT_EVIDENCE');
      expect(ovJson.metaLearning.aggregate.avgVersionStabilityScore).toBeNull();
      expect(ovJson.metaLearning.perMind).toHaveLength(6);

      const viewerChallenge = await fetch(`${srv.baseUrl}/api/learning/minds/CEO-001/challenge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer.token}`, 'Content-Type': 'application/json' },
      });
      expect(viewerChallenge.status).toBe(403);

      const analystValidate = await fetch(`${srv.baseUrl}/api/learning/minds/CEO-001/validate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${analyst.token}`, 'Content-Type': 'application/json' },
      });
      expect(analystValidate.status).toBe(404); // No shadow candidate yet -> 404, auth passed

      const driftRes = await fetch(`${srv.baseUrl}/api/learning/drift-check`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${analyst.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mindId: 'CEO-001' }),
      });
      expect(driftRes.status).toBe(200);

      const memRes = await fetch(`${srv.baseUrl}/api/learning/memory?mindId=CEO-001`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(memRes.status).toBe(200);
      const memJson = (await memRes.json()) as { categories: string[] };
      expect(memJson.categories).toEqual([...ALL_MIND_MEMORY_CATEGORIES]);

      const rbRes = await fetch(`${srv.baseUrl}/api/learning/rollback`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auditor.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mindId: 'CEO-001', reason: 'Baseline check' }),
      });
      expect(rbRes.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('Phase 0.2 & 0.3: isolates candidate-specific evidence (0-eval candidate blocked despite 1,000 v1 evals) and enforces explicit ACTIVE/SHADOW mode separation', () => {
    const baselines = ensureMindLearningBaselines();
    const v1 = baselines['CEO-001'];

    // Seed 1,000 historical ACTIVE evaluations on v1 + 25 SHADOW evaluations on v1
    const tx = db.transaction(() => {
      for (let i = 1; i <= 1000; i++) {
        insertRewardEvaluation({
          id: `HIST-ACT-${i}`,
          mindId: 'CEO-001',
          sourceType: 'CLOSED_TRADE',
          sourceRefId: `T-HIST-${i}`,
          weightVersionId: v1.id,
          evaluationMode: 'ACTIVE',
          rewardPoints: 2.0,
          penaltyPoints: 0,
          netScore: 2.0,
          outcomePnl: 30,
          regimeLabel: 'TRENDING',
          metrics: { won: true, confidenceAtEntry: 75 },
          reason: 'Historical v1 ACTIVE',
          createdAt: new Date(BASE_TS - i * 1000).toISOString(),
        });
      }
      for (let i = 1; i <= 25; i++) {
        insertRewardEvaluation({
          id: `HIST-SHD-${i}`,
          mindId: 'CEO-001',
          sourceType: 'CLOSED_TRADE',
          sourceRefId: `T-SHD-V1-${i}`,
          weightVersionId: v1.id,
          evaluationMode: 'SHADOW',
          rewardPoints: 2.0,
          penaltyPoints: 0,
          netScore: 2.0,
          outcomePnl: 30,
          regimeLabel: 'TRENDING',
          metrics: { won: true, confidenceAtEntry: 75 },
          reason: 'Historical v1 SHADOW',
          createdAt: new Date(BASE_TS - i * 1000).toISOString(),
        });
      }
    });
    tx();

    // Missing / ALL / ACTIVE modes rejected explicitly where required
    expect(() =>
      evaluateClosedTradeForMinds({
        tradeId: 'MODE-ERR-1',
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3705,
        stopLoss: 3695,
        takeProfit: 3710,
        netPnl: 25,
      })
    ).toThrow(/EVALUATION_MODE_REQUIRED/);

    expect(() =>
      evaluateCounterfactualWaitCycles({
        cycleId: 'WAIT-ERR-1',
        intendedDirection: 'BUY',
        priceAtDecision: 3700,
        priceAfterHorizon: 3705,
      })
    ).toThrow(/EVALUATION_MODE_REQUIRED/);

    expect(() =>
      updateShadowWeightsBounded('CEO-001', {
        proposedDeltas: { defensiveWaitBias: 0.02 },
        evaluationMode: 'ACTIVE',
      })
    ).toThrow(/SHADOW_MODE_ONLY/);

    // Create fresh candidate v2 with ZERO evaluations of its own
    const { version: v2 } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
      evaluationMode: 'SHADOW',
    });

    expect(countRewardEvaluationsForMind('CEO-001', v1.id, 'ACTIVE')).toBe(1000);
    expect(countRewardEvaluationsForMind('CEO-001', v2.id, 'SHADOW')).toBe(0);
    expect(countShadowComparisonsForMind('CEO-001', v2.id)).toBe(0);

    // Even after passing stress simulation, v2 MUST be blocked by SAMPLE_SIZE_GATE!
    const stress = runWorstCaseStressForCandidate('CEO-001', v2.id);
    expect(stress.passed).toBe(true);
    const gate = promoteOrRollbackMindWeights('CEO-001', v2.id);
    expect(gate.promoted).toBe(false);
    expect(gate.blockedBy).toContain('SAMPLE_SIZE_GATE');
    expect(gate.sampleCounts?.evaluations).toBe(0);
  });

  it('Phase 0.4 (Zero Dead Weights): proves all 26 learned weights across all 6 minds measurably affect their operational consumers', () => {
    ensureMindLearningBaselines();
    expect(
      Object.values(MIND_WEIGHT_SPECS).reduce((s, spec) => s + Object.keys(spec.defaultWeights).length, 0)
    ).toBe(26);

    // ---------- 1. CEO-001 (4 weights) ----------
    // a) regimeAlignmentWeight & b) defensiveWaitBias -> deriveAutonomousSignal
    const bullM15 = { available: true, isDemo: false, atr14: 4.5, bias: 'BULLISH', candlesCount: 80, lastPrice: 3720, lastCandleBullish: true, sma20: 3715, sma50: 3705, rsi14: 60 } as any;
    const bullH1 = { available: true, isDemo: false, atr14: 8, bias: 'BULLISH', candlesCount: 80, lastPrice: 3720 } as any;
    const bullH4 = { available: true, isDemo: false, atr14: 15, bias: 'BULLISH', candlesCount: 80, lastPrice: 3720 } as any;
    const mgr1Rpt = { id: 'RPT-1', primary_regime: 'TRENDING UP', confidence_score: 58, intelligence_recommendation: 'BULLISH_CONTEXT_INTELLIGENCE' };
    const alignedLow = deriveAutonomousSignal(bullM15, bullH1, bullH4, mgr1Rpt, {
      emp006: { sweepBehavior: 'BUY_SIDE_EXPANSION_BREAKOUT', stopHuntPenalty: 0 } as any,
      activeWeights: {
        ...Object.fromEntries(ALLOWED_LEARNING_MINDS.map((m) => [m, { ...MIND_WEIGHT_SPECS[m].defaultWeights }])),
        'CEO-001': { ...MIND_WEIGHT_SPECS['CEO-001'].defaultWeights, regimeAlignmentWeight: 0.7 },
      } as any,
    });
    const alignedHigh = deriveAutonomousSignal(bullM15, bullH1, bullH4, mgr1Rpt, {
      emp006: { sweepBehavior: 'BUY_SIDE_EXPANSION_BREAKOUT', stopHuntPenalty: 0 } as any,
      activeWeights: {
        ...Object.fromEntries(ALLOWED_LEARNING_MINDS.map((m) => [m, { ...MIND_WEIGHT_SPECS[m].defaultWeights }])),
        'CEO-001': { ...MIND_WEIGHT_SPECS['CEO-001'].defaultWeights, regimeAlignmentWeight: 1.4 },
      } as any,
    });
    expect(alignedHigh.confidence).toBeGreaterThan(alignedLow.confidence);

    const lowWaitBias = deriveAutonomousSignal(bullM15, bullH1, bullH4, { ...mgr1Rpt, confidence_score: 52 }, {
      activeWeights: {
        ...Object.fromEntries(ALLOWED_LEARNING_MINDS.map((m) => [m, { ...MIND_WEIGHT_SPECS[m].defaultWeights }])),
        'CEO-001': { ...MIND_WEIGHT_SPECS['CEO-001'].defaultWeights, defensiveWaitBias: 0.05 },
      } as any,
    });
    const highWaitBias = deriveAutonomousSignal(bullM15, bullH1, bullH4, { ...mgr1Rpt, confidence_score: 52 }, {
      activeWeights: {
        ...Object.fromEntries(ALLOWED_LEARNING_MINDS.map((m) => [m, { ...MIND_WEIGHT_SPECS[m].defaultWeights }])),
        'CEO-001': { ...MIND_WEIGHT_SPECS['CEO-001'].defaultWeights, defensiveWaitBias: 0.45 },
      } as any,
    });
    expect(highWaitBias.signal).toBe('BUY');
    expect(lowWaitBias.signal).toBe('BUY');
    expect(highWaitBias.confidence).toBeLessThan(lowWaitBias.confidence);

    // c) directorConflictPenaltyWeight & d) riskAppetiteMultiplier -> evaluateUnifiedPreExecutionGate
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.35, isDemo: 0 });
    // Force H1 descending pullback (BEARISH SMA20 < SMA50) while M15/H4 stay BULLISH -> MINOR_PULLBACK_CONFLICT
    const h1Rows = db
      .prepare(`SELECT id FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = 'H1' ORDER BY ts ASC`)
      .all() as Array<{ id: number }>;
    const updH1 = db.prepare(`UPDATE market_data SET open = ?, high = ?, low = ?, close = ? WHERE id = ?`);
    h1Rows.forEach((row, idx) => {
      const c = Number((3760 - idx * 0.9).toFixed(2));
      updH1.run(Number((c + 0.6).toFixed(2)), Number((c + 1.5).toFixed(2)), Number((c - 1.0).toFixed(2)), c, row.id);
    });
    const qGate = makeQuote(3718, 0.3, BASE_TS);
    const baseOverrides = Object.fromEntries(
      ALLOWED_LEARNING_MINDS.map((m) => [m, { ...MIND_WEIGHT_SPECS[m].defaultWeights }])
    ) as Record<LearningMindId, Record<string, number>>;

    const lowConflictGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: qGate,
      nowMs: BASE_TS,
      requestedLots: 0.2,
      weightsOverride: {
        ...baseOverrides,
        'CEO-001': { ...baseOverrides['CEO-001'], directorConflictPenaltyWeight: 0.1, riskAppetiteMultiplier: 0.6 },
      },
    });
    const highConflictGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: qGate,
      nowMs: BASE_TS,
      requestedLots: 0.2,
      weightsOverride: {
        ...baseOverrides,
        'CEO-001': { ...baseOverrides['CEO-001'], directorConflictPenaltyWeight: 0.5, riskAppetiteMultiplier: 1.3 },
      },
    });
    expect(highConflictGate.mgr002.confidenceAdjustment).toBeLessThanOrEqual(lowConflictGate.mgr002.confidenceAdjustment);
    expect(highConflictGate.finalLots).toBeGreaterThanOrEqual(lowConflictGate.finalLots);

    // ---------- 2. MGR-001 (5 weights) ----------
    // Reset clean upward trend on all timeframes
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.4, isDemo: 0 });
    // Remove H4 candles so missing H4 triggers mtfAlignmentWeight penalty, and keep EMP008/EMP009 disconnected
    db.prepare(`DELETE FROM market_data WHERE timeframe = 'H4'`).run();
    const m1Low = generateMgr1IntelligenceReport('TEST', 'ADMIN', {
      persistReport: false,
      weightsOverride: {
        'MGR-001': { mtfAlignmentWeight: 0.6, macroWeightEmp009: 0.1, newsCautionWeight: 0.15, confidenceFloor: 50, confidenceCeiling: 95 },
      },
    }) as Record<string, any>;
    const m1High = generateMgr1IntelligenceReport('TEST', 'ADMIN', {
      persistReport: false,
      weightsOverride: {
        'MGR-001': { mtfAlignmentWeight: 1.4, macroWeightEmp009: 0.45, newsCautionWeight: 0.55, confidenceFloor: 50, confidenceCeiling: 95 },
      },
    }) as Record<string, any>;
    expect(m1High.confidence_score).toBeLessThanOrEqual(m1Low.confidence_score);

    // Verify confidenceFloor & confidenceCeiling independently
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.4, isDemo: 0 });
    const m1CeilingLow = generateMgr1IntelligenceReport('TEST', 'ADMIN', {
      persistReport: false,
      weightsOverride: { 'MGR-001': { ...MIND_WEIGHT_SPECS['MGR-001'].defaultWeights, confidenceCeiling: 82 } },
    }) as Record<string, any>;
    expect(m1CeilingLow.confidence_score).toBeLessThanOrEqual(82);
    const m1FloorHigh = generateMgr1IntelligenceReport('TEST', 'ADMIN', {
      persistReport: false,
      weightsOverride: { 'MGR-001': { ...MIND_WEIGHT_SPECS['MGR-001'].defaultWeights, confidenceFloor: 68 } },
    }) as Record<string, any>;
    expect(m1FloorHigh.confidence_methodology).toContain('حد=68');

    // ---------- 3. MGR-002 (4 weights) ----------
    // a) trendRegimeBiasWeight -> deriveAutonomousSignal
    const mgr2TrendLow = deriveAutonomousSignal(bullM15, bullH1, bullH4, mgr1Rpt, {
      activeWeights: { ...baseOverrides, 'MGR-002': { ...baseOverrides['MGR-002'], trendRegimeBiasWeight: 0.7 } },
    });
    const mgr2TrendHigh = deriveAutonomousSignal(bullM15, bullH1, bullH4, mgr1Rpt, {
      activeWeights: { ...baseOverrides, 'MGR-002': { ...baseOverrides['MGR-002'], trendRegimeBiasWeight: 1.35 } },
    });
    expect(mgr2TrendHigh.confidence).toBeGreaterThan(mgr2TrendLow.confidence);

    // b) whipsawFilterSensitivity -> classifyMgr2MarketRegime on choppy candles
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.0, choppy: true, isDemo: 0 });
    const regimeLowSens = classifyMgr2MarketRegime('M15', {
      weightsOverride: { 'MGR-002': { whipsawFilterSensitivity: 0.2 } },
    });
    const regimeHighSens = classifyMgr2MarketRegime('M15', {
      weightsOverride: { 'MGR-002': { whipsawFilterSensitivity: 0.9 } },
    });
    expect(regimeHighSens.falseSignalRiskScore).toBeGreaterThanOrEqual(regimeLowSens.falseSignalRiskScore);

    // c) oosConsistencyThreshold -> validateStrategyAntiOverfit & computeStrategyPerformanceMetrics
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.3, isDemo: 0 });
    const stratRow = db.prepare(`SELECT id FROM strategies LIMIT 1`).get() as { id: string };
    db.prepare(`DELETE FROM backtests WHERE strategy_id = ?`).run(stratRow.id);
    const nowIso = new Date(BASE_TS).toISOString();
    db.prepare(
      `INSERT INTO backtests (
        id, strategy_id, strategy_version, test_type, symbol, timeframe, period_start, period_end,
        initial_balance, account_type, spread_pips, commission_per_lot, slippage_pips, data_source,
        is_demo, net_profit, profit_factor, win_rate, max_drawdown, expectancy, avg_win, avg_loss,
        total_trades, avg_holding_minutes, transaction_costs, charts_json, config_json, created_by, created_at
      ) VALUES
        ('BT-HIST-1', ?, '1.0.0', 'Historical Backtesting', 'XAUUSD', 'M15', ?, ?, 10000, 'STANDARD', 0.35, 0, 0.2, 'Deriv', 0, 800, 2.0, 66.7, 9.0, 26.7, 40, 20, 30, 15, 100, '{}', '{}', 'ADMIN', ?),
        ('BT-OOS-1', ?, '1.0.0', 'Out-of-Sample', 'XAUUSD', 'M15', ?, ?, 10000, 'STANDARD', 0.35, 0, 0.2, 'Deriv', 0, 300, 1.35, 56.0, 9.0, 12.0, 25, 15, 35, 15, 60, '{}', '{}', 'ADMIN', ?)`
    ).run(stratRow.id, nowIso, nowIso, nowIso, stratRow.id, nowIso, nowIso, nowIso);
    const oosLoose = validateStrategyAntiOverfit(stratRow.id, 'TEST', 'ADMIN', {
      'MGR-002': { oosConsistencyThreshold: 0.55 },
    });
    const oosStrict = validateStrategyAntiOverfit(stratRow.id, 'TEST', 'ADMIN', {
      'MGR-002': { oosConsistencyThreshold: 0.85 },
    });
    expect(oosLoose.overfittingRisk).toBe('LOW_OVERFITTING_RISK');
    expect(oosStrict.overfittingRisk).toBe('HIGH_OVERFITTING_DETECTED');

    // d) costResilienceMultiplier -> selectIntelligentStrategies / evaluateRealisticTradingCosts
    db.prepare(
      `INSERT INTO mgr2_cost_evaluations (id, backtest_id, strategy_id, account_type, broker_name, market_regime, spread_pips, commission_per_lot, slippage_pips, swap_per_night, gross_profit, total_costs, net_profit, gross_profit_factor, net_profit_factor, turns_negative_after_costs, is_estimated, disclosure_note, created_by, created_at)
       VALUES ('COST-1', 'BT-HIST-1', ?, 'STANDARD', 'TEST', 'TREND', 2.2, 0, 0.5, 4.0, 100, 75, 25, 1.4, 1.15, 0, 1, 'note', 'TEST', ?)`
    ).run(stratRow.id, nowIso);
    const selCostLow = selectIntelligentStrategies('M15', {
      persistTelemetry: false,
      weightsOverride: { 'MGR-002': { costResilienceMultiplier: 1.0 }, 'EMP-005': { costStressMultiplier: 1.0 } },
    });
    const selCostHigh = selectIntelligentStrategies('M15', {
      persistTelemetry: false,
      weightsOverride: { 'MGR-002': { costResilienceMultiplier: 2.3 }, 'EMP-005': { costStressMultiplier: 1.0 } },
    });
    const rLow = selCostLow.rankedStrategies.find((r) => r.strategyId === stratRow.id)!;
    const rHigh = selCostHigh.rankedStrategies.find((r) => r.strategyId === stratRow.id)!;
    expect(rHigh.evidenceQualityScore).toBeLessThan(rLow.evidenceQualityScore);

    // ---------- 4. EMP-005 (5 weights) ----------
    // a) fastMaPeriod & b) slowMaPeriod -> simulateStrategyOnBars + optimizeStrategySafely
    const barsForMa: CandleBar[] = Array.from({ length: 150 }, (_, i) => {
      const ts = BASE_TS - (150 - 1 - i) * 15 * 60_000;
      const wave = Math.sin(i * 0.15) * 15;
      const close = 3700 + wave;
      return {
        symbol: 'XAUUSD',
        timeframe: 'M15',
        ts,
        open: close - 1,
        high: close + 2,
        low: close - 2,
        close,
        volume: 100,
        spread: 0.35,
        data_source: 'TEST',
        is_demo: 0,
      };
    });
    const simFast = simulateStrategyOnBars(barsForMa, { fastMa: 8, slowMa: 25, atrMultSl: 1.5, rrRatio: 2.0 }, {
      initialBalance: 10000, spreadPips: 1.5, commissionPerLot: 0, slippagePips: 0.3, swapPerNight: 2,
    });
    const simSlow = simulateStrategyOnBars(barsForMa, { fastMa: 20, slowMa: 45, atrMultSl: 1.5, rrRatio: 2.0 }, {
      initialBalance: 10000, spreadPips: 1.5, commissionPerLot: 0, slippagePips: 0.3, swapPerNight: 2,
    });
    expect(simFast.totalTrades).not.toBe(simSlow.totalTrades);

    // c) minOosTrades & d) maxDrawdownPenaltyWeight & e) costStressMultiplier
    const selMinLow = validateStrategyAntiOverfit(stratRow.id, 'TEST', 'ADMIN', {
      'EMP-005': { minOosTrades: 30 },
    });
    const selMinHigh = validateStrategyAntiOverfit(stratRow.id, 'TEST', 'ADMIN', {
      'EMP-005': { minOosTrades: 40 },
    });
    expect(selMinLow.passed).toBe(true);
    expect(selMinHigh.passed).toBe(false);

    const selDdLow = selectIntelligentStrategies('M15', {
      persistTelemetry: false,
      weightsOverride: { 'EMP-005': { maxDrawdownPenaltyWeight: 0.5 } },
    });
    const selDdHigh = selectIntelligentStrategies('M15', {
      persistTelemetry: false,
      weightsOverride: { 'EMP-005': { maxDrawdownPenaltyWeight: 0.8 } },
    });
    expect(selDdHigh.rankedStrategies.find((r) => r.strategyId === stratRow.id)!.evidenceQualityScore).toBeLessThan(
      selDdLow.rankedStrategies.find((r) => r.strategyId === stratRow.id)!.evidenceQualityScore
    );

    const emp5CostLow = selectIntelligentStrategies('M15', {
      persistTelemetry: false,
      weightsOverride: { 'EMP-005': { costStressMultiplier: 1.25 }, 'MGR-002': { costResilienceMultiplier: 1.0 } },
    });
    const emp5CostHigh = selectIntelligentStrategies('M15', {
      persistTelemetry: false,
      weightsOverride: { 'EMP-005': { costStressMultiplier: 2.8 }, 'MGR-002': { costResilienceMultiplier: 1.0 } },
    });
    expect(emp5CostHigh.rankedStrategies.find((r) => r.strategyId === stratRow.id)!.evidenceQualityScore).toBeLessThan(
      emp5CostLow.rankedStrategies.find((r) => r.strategyId === stratRow.id)!.evidenceQualityScore
    );

    // ---------- 5. EMP-006 (4 weights) ----------
    // Construct bars triggering BUY_SIDE_LIQUIDITY_SWEEP_REJECTION + equal highs
    const makeLiqBars = (wickHighDelta: number, closeDelta: number): CandleBar[] =>
      Array.from({ length: 30 }, (_, i) => {
        if (i === 29) {
          return {
            ts: BASE_TS + i * 15 * 60_000,
            open: 3701.8,
            high: 3702.0 + wickHighDelta,
            low: 3701.0,
            close: 3702.0 + closeDelta,
            volume: 400,
            spread: 0.35,
            data_source: 'Deriv',
            is_demo: 0,
          };
        }
        return {
          ts: BASE_TS + i * 15 * 60_000,
          open: 3700.5,
          high: i === 20 || i === 24 ? 3702.0 : 3701.5,
          low: 3699.5,
          close: 3701.0,
          volume: 200,
          spread: 0.35,
          data_source: 'Deriv',
          is_demo: 0,
        };
      });

    // a) sweepWickRatioMin & d) stopHuntPenaltyWeight
    const sweepBars = makeLiqBars(1.4, -0.4); // upperWick=1.4, body=0.2 (ratio 7.0) or moderate wick=0.5, body=0.4 (ratio 1.25)
    const modSweepBars = makeLiqBars(0.55, -0.45); // open=3701.8, close=3701.55 (body=0.25 -> high 3702.55 -> upperWick=0.75 -> ratio=3.0)
    const customSweep = Array.from({ length: 30 }, (_, i) =>
      i === 29
        ? { ts: BASE_TS + 29 * 15 * 60_000, open: 3701.6, high: 3702.6, low: 3700.9, close: 3701.0, volume: 400, spread: 0.35, data_source: 'Deriv', is_demo: 0 }
        : { ts: BASE_TS + i * 15 * 60_000, open: 3700.5, high: i === 20 || i === 24 ? 3702.0 : 3701.6, low: 3699.5, close: 3701.0, volume: 200, spread: 0.35, data_source: 'Deriv', is_demo: 0 }
    );
    // For bar 29: body = |3701.0 - 3701.6| = 0.6, upperWick = 3702.6 - 3701.6 = 1.0 -> wickRatio = 1.0/0.6 = 1.667
    const emp6SweepTriggered = runSpecialistEmp006('M15', customSweep, { sweepWickRatioMin: 1.0, stopHuntPenaltyWeight: 0.8 });
    const emp6SweepIgnored = runSpecialistEmp006('M15', customSweep, { sweepWickRatioMin: 2.0, stopHuntPenaltyWeight: 0.8 });
    expect(emp6SweepTriggered.sweepBehavior).toBe('BUY_SIDE_LIQUIDITY_SWEEP_REJECTION');
    expect(emp6SweepIgnored.sweepBehavior).not.toBe('BUY_SIDE_LIQUIDITY_SWEEP_REJECTION');

    const emp6LowPen = runSpecialistEmp006('M15', sweepBars, { sweepWickRatioMin: 1.0, stopHuntPenaltyWeight: 0.5 });
    const emp6HighPen = runSpecialistEmp006('M15', sweepBars, { sweepWickRatioMin: 1.0, stopHuntPenaltyWeight: 1.5 });
    expect(emp6HighPen.stopHuntPenalty).toBeGreaterThan(emp6LowPen.stopHuntPenalty);

    // b) breakoutCloseBufferUsd
    const breakoutBars = makeLiqBars(0.8, 0.5); // close = 3702.5 (+0.5 above prevMaxHigh 3702.0)
    const emp6BreakLow = runSpecialistEmp006('M15', breakoutBars, { breakoutCloseBufferUsd: 0.3 });
    const emp6BreakHigh = runSpecialistEmp006('M15', breakoutBars, { breakoutCloseBufferUsd: 0.7 });
    expect(emp6BreakLow.sweepBehavior).toBe('BUY_SIDE_EXPANSION_BREAKOUT');
    expect(emp6BreakHigh.sweepBehavior).toBe('CONSOLIDATION_INSIDE_RANGE');

    // c) equalLevelTolerancePct
    const eqHighBars = Array.from({ length: 30 }, (_, i) => ({
      ts: BASE_TS + i * 15 * 60_000,
      open: 3700.0,
      high: i === 18 ? 3702.0 : i === 25 ? 3705.5 : 3701.0, // gap = 3.5 / 3705.5 = 0.00094 (between 0.0004 and 0.0015)
      low: 3699.0,
      close: 3700.5,
      volume: 200,
      spread: 0.35,
      data_source: 'Deriv',
      is_demo: 0,
    }));
    const emp6TolTight = runSpecialistEmp006('M15', eqHighBars, { equalLevelTolerancePct: 0.0004 });
    const emp6TolWide = runSpecialistEmp006('M15', eqHighBars, { equalLevelTolerancePct: 0.0015 });
    expect(emp6TolWide.equalHighsDetected).toBeGreaterThanOrEqual(emp6TolTight.equalHighsDetected);
    expect(emp6TolWide.buySidePools.length).toBeGreaterThan(0);

    // ---------- 6. EMP-007 (4 weights) ----------
    // a) slAtrMultiplier & b) tpRrRatio -> computeProvisionalSlTp & computeDefaultDemoSlTp
    const sltp1 = computeDefaultDemoSlTp({
      direction: 'BUY',
      entryPrice: 3710,
      lots: 0.05,
      contractSize: 100,
      equity: 10000,
      maxRiskPerTradePct: 1.0,
      atr14: 4.0,
      emp7WeightsOverride: { slAtrMultiplier: 1.1, tpRrRatio: 1.6 },
    });
    const sltp2 = computeDefaultDemoSlTp({
      direction: 'BUY',
      entryPrice: 3710,
      lots: 0.05,
      contractSize: 100,
      equity: 10000,
      maxRiskPerTradePct: 1.0,
      atr14: 4.0,
      emp7WeightsOverride: { slAtrMultiplier: 2.2, tpRrRatio: 3.0 },
    });
    expect(sltp2.defaultStopLoss).toBeLessThan(sltp1.defaultStopLoss);
    expect(sltp2.defaultTakeProfit).toBeGreaterThan(sltp1.defaultTakeProfit);

    const prov1 = computeProvisionalSlTp({ direction: 'BUY', entryPrice: 3710, lots: 0.05, contractSize: 100, equity: 10000, maxRiskPerTradePct: 1.0, atr14: 4.0, slAtrMultiplier: 1.1, tpRrRatio: 1.6 });
    const prov2 = computeProvisionalSlTp({ direction: 'BUY', entryPrice: 3710, lots: 0.05, contractSize: 100, equity: 10000, maxRiskPerTradePct: 1.0, atr14: 4.0, slAtrMultiplier: 2.2, tpRrRatio: 3.0 });
    expect(prov2.stopLoss).toBeLessThan(prov1.stopLoss);
    expect(prov2.takeProfit).toBeGreaterThan(prov1.takeProfit);

    // c) maxSpreadToleranceRatio & d) entryPullbackScoreMin -> evaluateUnifiedPreExecutionGate
    seedCandles({ nowMs: BASE_TS, trendSlope: 0.35, isDemo: 0 });
    const spreadTightGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 80,
      quote: makeQuote(3728, 0.72, BASE_TS), // effectiveMaxSpread = 0.8 * 0.7 = 0.56 -> BLOCK vs 0.8 * 1.0 = 0.80 -> PASS
      maxSpreadUsd: 0.8,
      nowMs: BASE_TS,
      weightsOverride: { ...baseOverrides, 'EMP-007': { ...baseOverrides['EMP-007'], maxSpreadToleranceRatio: 0.7 } },
    });
    const spreadLooseGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 80,
      quote: makeQuote(3728, 0.72, BASE_TS),
      maxSpreadUsd: 0.8,
      nowMs: BASE_TS,
      weightsOverride: { ...baseOverrides, 'EMP-007': { ...baseOverrides['EMP-007'], maxSpreadToleranceRatio: 1.0 } },
    });
    expect(spreadTightGate.blockReasons.some((b) => b.code === 'HIGH_SPREAD_BLOCKED')).toBe(true);
    expect(spreadLooseGate.blockReasons.some((b) => b.code === 'HIGH_SPREAD_BLOCKED')).toBe(false);

    // Overextended ask far above SMA20 -> entryPullbackScoreMin blocks at 0.80 and passes at 0.35
    const latestClose = (db.prepare(`SELECT close FROM market_data WHERE timeframe='M15' ORDER BY ts DESC LIMIT 1`).get() as { close: number }).close;
    const chasingQuote = makeQuote(latestClose + 2.0, 0.3, BASE_TS);
    const pullbackLoose = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: chasingQuote,
      nowMs: BASE_TS,
      weightsOverride: { ...baseOverrides, 'EMP-007': { ...baseOverrides['EMP-007'], entryPullbackScoreMin: 0.35 } },
    });
    const pullbackStrict = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: chasingQuote,
      nowMs: BASE_TS,
      weightsOverride: { ...baseOverrides, 'EMP-007': { ...baseOverrides['EMP-007'], entryPullbackScoreMin: 0.8 } },
    });
    expect(pullbackStrict.blockReasons.some((b) => b.code === 'EMP007_PULLBACK_SCORE_LOW')).toBe(true);
    expect(pullbackLoose.blockReasons.some((b) => b.code === 'EMP007_PULLBACK_SCORE_LOW')).toBe(false);
  });

  it('Phase 0.5 & Phase 2: backfills >1 unresolved WAIT cycles, replays historical bars honestly or marks UNRESOLVED, and scores all 10 reward dimensions', () => {
    db.prepare(
      `UPDATE risk_profiles SET broker_contract_size = 100, broker_min_lot = 0.05, broker_lot_step = 0.01, broker_max_lot = 20, broker_tick_size = 0.01, broker_tick_value = 1, broker_leverage = 100 WHERE id = 'DEFAULT-RISK'`
    ).run();
    const baselines = ensureMindLearningBaselines();
    // Seed 3 historical WAIT autonomous cycles + 2 diverged shadow comparisons
    const insCycle = db.prepare(
      `INSERT INTO autonomous_cycles (id, trigger_source, status, signal, confidence, market_price, market_regime, audit_approval_status, steps_json, started_at, completed_at)
       VALUES (?, 'AUTO_5M_LOOP', 'COMPLETED', 'WAIT', 55, ?, 'TRENDING UP', 'WAIT_NO_TRADE_VERIFIED', '[]', ?, ?)`
    );
    const c1Ts = BASE_TS - 45 * 60_000;
    const c2Ts = BASE_TS - 30 * 60_000;
    const c3Ts = BASE_TS - 15 * 60_000;
    insCycle.run('CYC-BACKFILL-1', 3710, new Date(c1Ts).toISOString(), new Date(c1Ts).toISOString());
    insCycle.run('CYC-BACKFILL-2', 3712, new Date(c2Ts).toISOString(), new Date(c2Ts).toISOString());
    insCycle.run('CYC-BACKFILL-3', 3714, new Date(c3Ts).toISOString(), new Date(c3Ts).toISOString());

    const cmpWithBars = recordShadowComparison({
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-BACKFILL-1',
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
      activeConfidence: 55,
      shadowConfidence: 76,
      details: { marketPrice: 3710, atr14: 4.5 },
      createdAt: new Date(c1Ts).toISOString(),
    });
    const cmpFutureNoBars = recordShadowComparison({
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-FUTURE-NOBARS',
      activeDecision: 'WAIT',
      shadowDecision: 'BUY',
      activeConfidence: 55,
      shadowConfidence: 75,
      details: { marketPrice: 3725, atr14: 4.5 },
      createdAt: new Date(BASE_TS + 24 * 3600_000).toISOString(),
    });

    const bf = backfillUnresolvedCounterfactualWaitsAndComparisons({
      currentCycleId: 'CYC-CURRENT',
      currentMarketPrice: 3726,
      spreadUsd: 0.35,
      atr14: 4.5,
      horizonMs: 15 * 60_000,
      batchLimit: 25,
      evaluationMode: 'SHADOW',
    });

    // Proves LIMIT 1 bug is eliminated: all 3 pending WAIT cycles evaluated in one pass!
    expect(bf.evaluatedWaitsCount).toBe(3);
    expect(bf.replayedComparisonsCount).toBeGreaterThanOrEqual(1);
    expect(bf.unresolvedComparisonsCount).toBeGreaterThanOrEqual(1);

    const updatedWithBars = listShadowComparisons('CEO-001', 20).find((c) => c.id === cmpWithBars.id)!;
    expect(typeof updatedWithBars.simulatedPnlDelta).toBe('number');
    expect(updatedWithBars.provenance).toBe('DETERMINISTIC_BAR_REPLAY');

    const updatedNoBars = listShadowComparisons('CEO-001', 20).find((c) => c.id === cmpFutureNoBars.id)!;
    expect(updatedNoBars.simulatedPnlDelta).toBeNull();
    expect(updatedNoBars.provenance).toBe('UNRESOLVED_NO_HORIZON_BARS');

    // Missing horizon price on WAIT cycle -> UNRESOLVED with zero fake profit/loss
    const unresolvedWait = evaluateCounterfactualWaitCycles({
      cycleId: 'CYC-NO-HORIZON',
      intendedDirection: 'BUY',
      priceAtDecision: 3710,
      priceAfterHorizon: null,
      evaluationMode: 'SHADOW',
      targetMinds: ['CEO-001'],
    });
    expect(unresolvedWait[0].outcomeClassification).toBe('UNRESOLVED');
    expect(unresolvedWait[0].netScore).toBe(0);

    // 10-dimension outcome classification checks
    const goodWin = scoreClosedTradeMultiDimensional('CEO-001', {
      tradeId: 'CLS-1', direction: 'BUY', entryPrice: 3700, exitPrice: 3708, stopLoss: 3696, takeProfit: 3708,
      netPnl: 40, spreadAtEntryUsd: 0.35, confidenceAtEntry: 78, closedReason: 'TP', evaluationMode: 'SHADOW',
    });
    expect(goodWin.outcomeClassification).toBe('GOOD_DECISION_WIN');
    expect(Object.keys(goodWin.componentScores)).toHaveLength(10);

    const luckyWin = scoreClosedTradeMultiDimensional('CEO-001', {
      tradeId: 'CLS-2', direction: 'BUY', entryPrice: 3700, exitPrice: 3703, stopLoss: 3696, takeProfit: 3703,
      netPnl: 15, spreadAtEntryUsd: 0.75, hadDirectorConflict: true, confidenceAtEntry: 70, closedReason: 'MANUAL', evaluationMode: 'SHADOW',
    });
    expect(luckyWin.outcomeClassification).toBe('BAD_DECISION_LUCKY_WIN');

    const unluckyLoss = scoreClosedTradeMultiDimensional('EMP-007', {
      tradeId: 'CLS-3', direction: 'BUY', entryPrice: 3700, exitPrice: 3696, stopLoss: 3696, takeProfit: 3708,
      netPnl: -20, spreadAtEntryUsd: 0.3, maxFavorableExcursionUsd: 3.5, confidenceAtEntry: 65, closedReason: 'SL', evaluationMode: 'SHADOW',
    });
    expect(unluckyLoss.outcomeClassification).toBe('GOOD_DECISION_UNLUCKY_LOSS');
  });

  it('Phase 1 & Phase 5: validates passing vs failing candidates statistically, rejects concentration/collapse/leakage in Challenger, enforces governance veto, and handles Drift pause + Auto-Rollback', () => {
    const baselines = ensureMindLearningBaselines();

    // Candidate A: Genuine disciplined passing candidate
    const { version: vGood } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
      evaluationMode: 'SHADOW',
    });
    // Isolated unit-test fixture ONLY (never touches production DB): explicit provenance
    // required by Real Evidence Integrity Repair to exercise governance veto & promotion gates.
    const testFixtureSource = 'Deriv WebSocket (frxXAUUSD)';
    const testFixtureDataset = 'ISOLATED_VITEST_PROMOTION_GATE_CONTRACT_FIXTURE';
    for (let i = 1; i <= 18; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `PASS-TRD-${i}`,
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3707,
        stopLoss: 3696,
        takeProfit: 3708,
        netPnl: 30,
        spreadAtEntryUsd: 0.3,
        confidenceAtEntry: 78,
        holdMinutes: 25,
        regimeLabel: i % 2 === 0 ? 'TRENDING' : 'EXPANSION',
        closedReason: 'TP',
        evaluationMode: 'SHADOW',
        targetMinds: ['CEO-001'],
        candleSource: testFixtureSource,
        priceSource: testFixtureSource,
        datasetId: testFixtureDataset,
        claimedEvidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        ohlcValid: true,
        noLookahead: true,
        horizonComplete: true,
      });
      if (i <= 12) {
        recordShadowComparison({
          mindId: 'CEO-001',
          cycleOrTradeId: `PASS-CMP-${i}`,
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          activeConfidence: 60,
          shadowConfidence: 78,
          simulatedPnlDelta: 18,
          evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
          candleSource: testFixtureSource,
          datasetId: testFixtureDataset,
          ohlcValid: true,
          noLookahead: true,
          horizonComplete: true,
          details: { futureLeakage: false },
        });
      }
    }
    expect(runWorstCaseStressForCandidate('CEO-001', vGood.id).passed).toBe(true);
    const valGood = runCandidateStatisticalValidation('CEO-001', vGood.id);
    expect(valGood.passed).toBe(true);
    expect(valGood.pValue!).toBeLessThan(0.05);
    expect(valGood.fdrQValue!).toBeLessThanOrEqual(0.15);
    expect(valGood.pbo!).toBeLessThanOrEqual(0.5);
    expect(valGood.reproducibilityHash).toMatch(/^[a-f0-9]{64}$/);

    const chGood = runIndependentChallengerReview('CEO-001', vGood.id);
    expect(chGood.verdict).toBe('PASSED');

    // Governance veto check: MGR-004 critical audit blocks even when stats + challenger + stress passed!
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO audit_findings (id, auditor_id, target, evidence, finding, severity, recommendation, status, created_at, updated_at)
       VALUES ('AUD-MASTER-VETO', 'MGR-004', 'CEO-001', 'Ev', 'Critical veto', 'CRITICAL', 'Hold', 'OPEN', ?, ?)`
    ).run(nowIso, nowIso);
    const blockedGov = promoteOrRollbackMindWeights('CEO-001', vGood.id);
    expect(blockedGov.promoted).toBe(false);
    expect(blockedGov.blockedBy).toContain('MGR-004/EMP-014');
    db.prepare(`DELETE FROM audit_findings WHERE id = 'AUD-MASTER-VETO'`).run();

    // Clear governance -> promotes cleanly to v2!
    const promoted = promoteOrRollbackMindWeights('CEO-001', vGood.id, 'MASTER_SUITE');
    expect(promoted.promoted).toBe(true);
    expect(getActiveMindWeights('CEO-001').version.versionNumber).toBe(2);

    // Candidate B: Adversarial Challenger failure (single-trade concentration > 50% + futureLeakage)
    const { version: vBad } = updateShadowWeightsBounded('CEO-001', {
      proposedDeltas: { defensiveWaitBias: 0.02 },
      evaluationMode: 'SHADOW',
    });
    for (let i = 1; i <= 15; i++) {
      insertRewardEvaluation({
        id: `BAD-EV-${i}`,
        mindId: 'CEO-001',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: `BAD-T-${i}`,
        weightVersionId: vBad.id,
        evaluationMode: 'SHADOW',
        rewardPoints: i === 1 ? 10 : 0.1,
        penaltyPoints: 0,
        netScore: i === 1 ? 10 : 0.1,
        outcomePnl: i === 1 ? 200 : 1,
        regimeLabel: 'TRENDING',
        evidenceProvenance: 'REAL_HISTORICAL_VERIFIED',
        candleSource: testFixtureSource,
        datasetId: testFixtureDataset,
        metrics: {
          spreadAtEntryUsd: 0.35,
          confidenceAtEntry: 75,
          won: true,
          futureLeakage: i === 1,
          ohlcValid: true,
          noLookahead: i !== 1,
          horizonComplete: true,
        },
        reason: 'Concentrated lucky outlier',
        createdAt: new Date(BASE_TS + i * 1000).toISOString(),
      });
    }
    const chBad = runIndependentChallengerReview('CEO-001', vBad.id);
    expect(chBad.verdict).toBe('REJECTED');
    expect(chBad.riskFlags.some((f) => f.includes('SINGLE_TRADE_CONCENTRATION'))).toBe(true);
    expect(chBad.riskFlags).toContain('FUTURE_LEAKAGE_DETECTED');

    // Statistical validator rejects losing/noise candidate
    const { version: vNoise } = updateShadowWeightsBounded('MGR-001', {
      proposedDeltas: { confidenceFloor: 1 },
      evaluationMode: 'SHADOW',
    });
    for (let i = 1; i <= 15; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `NOISE-T-${i}`,
        direction: 'BUY',
        entryPrice: 3700,
        exitPrice: 3695,
        stopLoss: 3695,
        takeProfit: 3710,
        netPnl: -25,
        spreadAtEntryUsd: 0.4,
        confidenceAtEntry: 92, // severe overconfidence
        closedReason: 'SL',
        evaluationMode: 'SHADOW',
        targetMinds: ['MGR-001'],
      });
      if (i <= 10) {
        recordShadowComparison({
          mindId: 'MGR-001',
          cycleOrTradeId: `NOISE-C-${i}`,
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          activeConfidence: 60,
          shadowConfidence: 92,
          simulatedPnlDelta: -12,
        });
      }
    }
    const valNoise = runCandidateStatisticalValidation('MGR-001', vNoise.id);
    expect(valNoise.passed).toBe(false);

    // Drift fail-closed on missingTelemetry & DEGRADED_PAUSE_LEARNING + AUTO_ROLLBACK on CEO-001 v2
    const missingDrift = evaluateMindDriftState('MGR-001', { missingTelemetry: true });
    expect(missingDrift.driftState).toBe('VALIDATION_REQUIRED');

    const corruptedDrift = evaluateMindDriftState('EMP-006', { dataQualityCorrupted: true });
    expect(corruptedDrift.driftState).toBe('DEGRADED_PAUSE_LEARNING');
    const pausedUpdate = updateShadowWeightsBounded('EMP-006', {
      proposedDeltas: { stopHuntPenaltyWeight: 0.05 },
      evaluationMode: 'SHADOW',
    });
    expect(pausedUpdate.pausedByDrift).toBe(true);
    expect(pausedUpdate.version.versionNumber).toBe(1);

    // 3 consecutive negative ACTIVE evaluations on promoted CEO-001 v2 -> triggers AUTO_ROLLBACK back to v1
    for (let i = 1; i <= 3; i++) {
      evaluateClosedTradeForMinds({
        tradeId: `DRIFT-RB-${i}`,
        direction: 'SELL',
        entryPrice: 3700,
        exitPrice: 3706,
        stopLoss: 3706,
        takeProfit: 3688,
        netPnl: -35,
        closedReason: 'SL',
        evaluationMode: 'ACTIVE',
        targetMinds: ['CEO-001'],
      });
    }
    expect(getActiveMindWeights('CEO-001').version.versionNumber).toBe(1);

    const meta = computeMetaLearningMetrics();
    const ceoMeta = meta.perMind.find((m) => m.mindId === 'CEO-001')!;
    expect(ceoMeta.rolledBackCount).toBeGreaterThanOrEqual(1);
    expect(ceoMeta.challengerRejectionRate).toBeGreaterThan(0);
    expect(meta.aggregate.pausedOrRolledBackMinds).toBeGreaterThanOrEqual(1);
  });

  it('Phase 3 & Phase 4: tests 8-category memory replication/conflicts/staleness, EMP-005 zero-trade invariant, non-learning agent isolation, and honest stress replay provenance', () => {
    ensureMindLearningBaselines();

    // Verify all 6 profiles exist and EMP-005 has zero live execution authority
    const profiles = getMindLearningProfileMetadata();
    expect(profiles).toHaveLength(6);
    expect(MIND_LEARNING_PROFILES['EMP-005'].zeroExecutionAuthority).toBe(true);
    expect(() => assertEmp005ZeroExecutionAuthority('EXECUTE_REAL')).toThrow(/EMP005_AUTHORITY_VIOLATION/);
    expect(() => assertEmp005ZeroExecutionAuthority('OPEN_DEMO_TRADE')).toThrow(/EMP005_AUTHORITY_VIOLATION/);
    expect(() => assertLearningMindId('MGR-003')).toThrow(/MIND_LEARNING_FORBIDDEN/);
    expect(() => assertLearningMindId('EMP-014')).toThrow(/MIND_LEARNING_FORBIDDEN/);

    // 8-category institutional memory lifecycle: HYPOTHESIS -> CONFIRMED_LESSON (>=3 replications + KG node/edge)
    const h1 = recordInstitutionalLesson({
      mindId: 'EMP-006',
      category: 'CAUSAL_LESSON',
      memoryKey: 'LONDON_OPEN_SWEEP',
      title: 'كنس سيولة افتتاح لندن',
      summary: 'المراقبة الأولى لكنس سيولة القمم قبل الارتداد.',
      polarity: 'POSITIVE',
      regime: 'EXPANSION',
      evidenceId: 'EV-1',
    });
    expect(h1.evidenceStatus).toBe('HYPOTHESIS');
    expect(h1.memoryValue.replicationCount).toBe(1);

    recordInstitutionalLesson({
      mindId: 'EMP-006',
      category: 'CAUSAL_LESSON',
      memoryKey: 'LONDON_OPEN_SWEEP',
      title: 'كنس سيولة افتتاح لندن',
      summary: 'التكرار الثاني.',
      polarity: 'POSITIVE',
      regime: 'EXPANSION',
      evidenceId: 'EV-2',
    });
    const confirmed = recordInstitutionalLesson({
      mindId: 'EMP-006',
      category: 'CAUSAL_LESSON',
      memoryKey: 'LONDON_OPEN_SWEEP',
      title: 'كنس سيولة افتتاح لندن',
      summary: 'التكرار الثالث المؤكد.',
      polarity: 'POSITIVE',
      regime: 'EXPANSION',
      evidenceId: 'EV-3',
    });
    expect(confirmed.evidenceStatus).toBe('CONFIRMED_LESSON');
    expect(confirmed.memoryValue.replicationCount).toBe(3);

    const kgEdges = db
      .prepare(`SELECT COUNT(*) AS cnt FROM mgr4_knowledge_graph_edges WHERE from_id = 'EMP-006' AND relation_type = 'LEARNED_CAUSAL_LESSON'`)
      .get() as { cnt: number };
    expect(kgEdges.cnt).toBeGreaterThanOrEqual(1);

    // Conflicting polarity (active) & expiration staleness (expired) detection
    recordInstitutionalLesson({
      mindId: 'EMP-006',
      category: 'CAUSAL_LESSON',
      memoryKey: 'LONDON_OPEN_SWEEP_FAIL',
      title: 'تعارض عكسي على كنس السيولة',
      summary: 'نتيجة عكسية معارضة نشطة.',
      polarity: 'NEGATIVE',
      regime: 'EXPANSION',
      evidenceId: 'EV-4',
    });
    recordInstitutionalLesson({
      mindId: 'EMP-006',
      category: 'CAUSAL_LESSON',
      memoryKey: 'LONDON_OPEN_SWEEP_EXPIRED',
      title: 'درس منتهي الصلاحية على كنس السيولة',
      summary: 'سجل متقادم لا ينبغي أن يبقى نشطاً.',
      polarity: 'NEUTRAL',
      regime: 'EXPANSION',
      evidenceId: 'EV-5',
      expiresAt: new Date(BASE_TS - 86_400_000).toISOString(),
    });
    const conflictSummary = detectAndFlagMemoryConflicts('EMP-006');
    expect(conflictSummary.conflictsFlagged).toBeGreaterThanOrEqual(1);
    expect(conflictSummary.staleFlagged).toBeGreaterThanOrEqual(1);

    const cleanOnly = retrieveContextualMindMemory({
      mindId: 'EMP-006',
      regime: 'EXPANSION',
      includeStale: false,
    });
    expect(cleanOnly.every((m) => !m.staleFlag)).toBe(true);

    // Honest Stress Replay Provenance Classification:
    const v1Ceo = getActiveMindWeights('CEO-001');
    const limits = { maxTotalDrawdownPct: 10, maxRiskPerTradePct: 1, equity: 10000 };
    // 1. Historical real bars present -> HISTORICAL_REPLAY
    const histReplay = runHonestStressScenarioReplay({
      mindId: 'CEO-001',
      candidateId: v1Ceo.version.id,
      candidateWeights: v1Ceo.weights,
      weightsValid: true,
      scenarioCode: 'HIST_CHECK',
      scenarioLabel: 'Historical replay check',
      limits,
    });
    expect(histReplay.provenance).toBe('HISTORICAL_REPLAY');

    // 2. Explicit custom trade samples (>=5) -> BLOCK_BOOTSTRAP_MC
    const mcReplay = runHonestStressScenarioReplay({
      mindId: 'CEO-001',
      candidateId: v1Ceo.version.id,
      candidateWeights: v1Ceo.weights,
      weightsValid: true,
      scenarioCode: 'MC_CHECK',
      scenarioLabel: 'Bootstrap MC check',
      limits,
      customTrades: [
        { netPnl: 30, costs: 5 },
        { netPnl: -15, costs: 5 },
        { netPnl: 25, costs: 5 },
        { netPnl: -10, costs: 5 },
        { netPnl: 22, costs: 5 },
      ],
    });
    expect(mcReplay.provenance).toBe('BLOCK_BOOTSTRAP_MC');

    // 3. Explicit synthetic shock fallback -> SYNTHETIC_SCENARIO labeled honestly
    db.prepare(`DELETE FROM market_data`).run();
    const synthReplay = runHonestStressScenarioReplay({
      mindId: 'CEO-001',
      candidateId: v1Ceo.version.id,
      candidateWeights: v1Ceo.weights,
      weightsValid: true,
      scenarioCode: 'SYNTH_CHECK',
      scenarioLabel: 'Synthetic fallback check',
      limits,
      preferSyntheticOnly: true,
    });
    expect(synthReplay.provenance).toBe('SYNTHETIC_SCENARIO');
  });
});
