import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db.ts';
import { isOfflineBuildMode, setOfflineBuildMode } from '../../offlineMode.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';
import * as sourceAdapters from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import {
  approveEmergencyRecovery,
  ensureEmp011Database,
  triggerEmergencyHalt,
} from '../../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import { ensureDemoAccountReady, openDemoTrade } from '../demoTradingEngine.ts';
import { evaluateSessionAndLiquidityConditions } from '../emp010SessionEngine.ts';
import { evaluateUnifiedPreExecutionGate } from '../preExecutionGate.ts';
import {
  AUTO_DEFAULT_LOTS,
  inspectGateRecordIntegrity,
  runMasterAutonomousCycle,
} from '../autonomousLoopEngine.ts';

const LONDON_NY_OVERLAP_MS = Date.parse('2026-12-15T14:00:00.000Z');

function buildLiveQuote(
  nowMs: number,
  overrides: Partial<freeGoldFeed.LiveGoldQuote> = {}
): freeGoldFeed.LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: 3705.0,
    ask: 3705.35,
    mid: 3705.18,
    spread: 0.35,
    last: 3705.18,
    open: 3700.0,
    high: 3706.0,
    low: 3699.0,
    previousClose: 3698.0,
    change: 7.18,
    changePct: 0.19,
    timestamp: new Date(nowMs - 5_000).toISOString(),
    latencyMs: 25,
    dataSource: 'Deriv WebSocket (frxXAUUSD)',
    keySource: 'DERIV_PUBLIC_WS',
    cached: false,
    isLive: true,
    isStoredFallback: false,
    ageSeconds: 5,
    staleReason: null,
    dualSourceConfirmed: true,
    ...overrides,
  };
}

function seedTrendCandles(
  nowMs: number,
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL',
  options?: { m15SweepRejection?: boolean }
) {
  db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();

  const insert = db.prepare(
    `INSERT INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
  );

  const timeframes: Array<{ tf: string; stepMs: number; count: number; stepPrice: number }> = [
    { tf: 'M15', stepMs: 15 * 60_000, count: 65, stepPrice: 0.45 },
    { tf: 'H1', stepMs: 60 * 60_000, count: 65, stepPrice: 0.7 },
    { tf: 'H4', stepMs: 4 * 60 * 60_000, count: 65, stepPrice: 1.0 },
  ];

  const tx = db.transaction(() => {
    for (const cfg of timeframes) {
      for (let i = 0; i < cfg.count; i++) {
        const ts = nowMs - (cfg.count - 1 - i) * cfg.stepMs;
        const iso = new Date(ts).toISOString();
        let open: number;
        let close: number;
        let high: number;
        let low: number;

        if (direction === 'BULLISH') {
          // Ascending zig-zag with realistic XAUUSD ATR (~$7.50 -> NORMAL VOLATILITY) & RSI ~64
          const base = 3705 - (cfg.count - 1 - i) * cfg.stepPrice * 1.4;
          const wave = i % 3 === 0 ? -1.4 : 2.1;
          open = Number((base - wave * 0.4).toFixed(2));
          close = Number((base + (i % 3 === 0 ? -0.9 : 2.3)).toFixed(2));
          high = Number((Math.max(open, close) + 3.2).toFixed(2));
          low = Number((Math.min(open, close) - 3.1).toFixed(2));

          // Make final candle clean bullish breakout (or liquidity sweep rejection if requested)
          if (i === cfg.count - 1) {
            if (cfg.tf === 'M15' && options?.m15SweepRejection) {
              open = 3704.0;
              high = 3722.0;
              low = 3701.0;
              close = 3702.5; // swept high and rejected back below prev highs
            } else {
              open = 3703.2;
              close = 3709.5;
              high = 3711.2;
              low = 3702.8;
            }
          }
        } else if (direction === 'BEARISH') {
          const base = 3705 + (cfg.count - 1 - i) * cfg.stepPrice * 1.4;
          open = Number((base + 1.0).toFixed(2));
          close = Number((base - (i % 3 === 0 ? -0.9 : 2.3)).toFixed(2));
          high = Number((Math.max(open, close) + 3.1).toFixed(2));
          low = Number((Math.min(open, close) - 3.2).toFixed(2));
        } else {
          // Alternating tight range -> neutral WAIT
          const delta = i % 2 === 0 ? 1.5 : -1.5;
          open = 3705.0;
          close = Number((3705.0 + delta).toFixed(2));
          high = Number((Math.max(open, close) + 2.5).toFixed(2));
          low = Number((Math.min(open, close) - 2.5).toFixed(2));
        }

        insert.run(
          cfg.tf,
          ts,
          open,
          high,
          low,
          close,
          100 + i
        );
      }
    }

    const quoteIso = new Date(nowMs - 5_000).toISOString();
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'SYSTEM', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      JSON.stringify({ mid: 3705.18, bid: 3705.0, ask: 3705.35, timestamp: quoteIso }),
      quoteIso
    );
  });

  tx();
}

function resetTestGovernanceState(nowMs = LONDON_NY_OVERLAP_MS) {
  ensureEmp008Database();
  ensureEmp011Database();
  ensureEmp014Database();
  ensureDemoAccountReady(10000);

  const nowIso = new Date(nowMs).toISOString();
  db.prepare(`DELETE FROM positions WHERE account_id = 'ACC-PRIMARY'`).run();
  db.prepare(
    `DELETE FROM execution_reports WHERE order_id IN (SELECT id FROM orders WHERE account_id = 'ACC-PRIMARY')`
  ).run();
  db.prepare(`DELETE FROM orders WHERE account_id = 'ACC-PRIMARY'`).run();
  db.prepare(
    `UPDATE accounts
     SET balance = 10000, equity = 10000, used_margin = 0, available_margin = 10000,
         margin_level = NULL, daily_pnl = 0, current_drawdown = 0, max_drawdown = 0,
         connection_status = 'DEMO_ACTIVE', updated_at = ?
     WHERE id = 'ACC-PRIMARY'`
  ).run(nowIso);

  db.prepare(
    `UPDATE risk_profiles
     SET halted = 0, halt_reason = NULL,
         broker_contract_size = 100, broker_tick_size = 0.01, broker_tick_value = 1,
         broker_leverage = 100, broker_min_lot = 0.01, broker_lot_step = 0.01, broker_max_lot = 50,
         updated_at = ?
     WHERE id = 'DEFAULT-RISK'`
  ).run(nowIso);
  db.prepare(
    `UPDATE mgr3_kill_switch_state
     SET consecutive_losses = 0, current_level = 0, updated_at = ?
     WHERE id = 'ACTIVE'`
  ).run(nowIso);

  db.prepare(`UPDATE audit_findings SET status = 'CLOSED', updated_at = ? WHERE status = 'OPEN'`).run(nowIso);
  db.prepare(`UPDATE mgr4_findings SET closure_status = 'VERIFIED_FIXED' WHERE closure_status != 'VERIFIED_FIXED'`).run();
  db.prepare(`UPDATE emp014_audit_findings SET status = 'CLOSED', updated_at = ? WHERE status != 'CLOSED'`).run(nowIso);
  db.prepare(`DELETE FROM emp008_economic_calendar`).run();
  db.prepare(`DELETE FROM emp008_alert_delivery_registry`).run();
  db.prepare(`DELETE FROM emp008_conflicting_reports`).run();
  db.prepare(`DELETE FROM mgr1_economic_events`).run();
  const freshSyncIso = new Date(nowMs - 5 * 60_000).toISOString();
  db.prepare(
    `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, 'EMP-008', ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  ).run(
    sourceAdapters.EMP008_CALENDAR_SYNC_STATE_KEY,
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
    actorId: 'TEST-RESET',
    actorRole: 'ADMIN',
    reason: 'Reset test fixture',
    verifiedConditions: ['CLEAN_FIXTURE'],
  });
  // Seed an explicitly APPROVED + eligible strategy fixture in the isolated test DB
  // so gate-specific tests can isolate MGR-003 / MGR-004 / EMP-008 / quote guards
  // under the Section 12 mandatory approved-strategy provenance rule.
  db.prepare(`UPDATE strategies SET status = 'APPROVED', updated_at = ? WHERE id = 'STRAT-001'`).run(nowIso);
  db.prepare(
    `INSERT OR REPLACE INTO mgr2_approval_gates (
      strategy_id, development_done, historical_testing_done, oos_validation_done,
      realistic_cost_done, robustness_testing_done, mgr003_risk_review_status,
      mgr004_quality_review_status, ceo_approval_status, demo_trading_eligible,
      current_gate, blocking_reasons_json, updated_at
    ) VALUES ('STRAT-001', 1, 1, 1, 1, 1, 'APPROVED', 'APPROVED', 'APPROVED', 1, 'DEMO_TRADING_ELIGIBLE', '[]', ?)`
  ).run(nowIso);
  setOfflineBuildMode(false, 'SYSTEM');
}

function mockLiveEnvironment(nowMs: number, quoteOverrides: Partial<freeGoldFeed.LiveGoldQuote> = {}) {
  const quote = buildLiveQuote(nowMs, quoteOverrides);
  const fetchSpy = vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(quote);
  const candleSpy = vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockImplementation(async (tf) => ({
    connected: true,
    timeframe: tf as freeGoldFeed.SupportedGoldTimeframe,
    candlesImported: 0,
    latestPrice: quote.mid,
    changePct: 0.19,
    dataSource: 'TestMockFeed',
    latencyMs: 5,
  }));
  vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
    db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all() as any
  );
  vi.spyOn(sourceAdapters, 'syncEmp008EconomicCalendar').mockImplementation(async (opts) => {
    const syncIso = new Date(opts?.nowMs ?? nowMs).toISOString();
    db.prepare(
      `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
       VALUES (?, ?, 'EMP-008', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      sourceAdapters.EMP008_CALENDAR_SYNC_STATE_KEY,
      JSON.stringify({
        status: 'SUCCESS',
        providerId: 'LICENSED_NEWS_PROVIDER',
        lastAttemptAt: syncIso,
        lastSuccessAt: syncIso,
        lastError: null,
        eventsSynced: 0,
        triggerSource: opts?.triggerSource || 'TEST_MOCK',
      }),
      syncIso
    );
    return {
      ok: true,
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      eventsSynced: 0,
      lastAttemptAt: syncIso,
      lastSuccessAt: syncIso,
      error: null,
    };
  });
  return { quote, fetchSpy, candleSpy };
}

describe('Unified Pre-Execution Gate & Architectural Synchronization', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(LONDON_NY_OVERLAP_MS));
    resetTestGovernanceState(LONDON_NY_OVERLAP_MS);
  });

  afterEach(() => {
    resetTestGovernanceState(LONDON_NY_OVERLAP_MS);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('executes BUY at 0.05 lots with single quote snapshot consistency when all gates clear', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    const { quote, fetchSpy } = mockLiveEnvironment(LONDON_NY_OVERLAP_MS);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    if (cycle.error_message) {
      throw new Error(`Unexpected cycle error: ${cycle.error_message}`);
    }

    expect(cycle.status).toBe('COMPLETED');
    expect(cycle.signal).toBe('BUY');
    expect(cycle.trade_executed).toBe(1);
    expect(cycle.trade_position_id).toBeTruthy();
    expect(cycle.audit_approval_status).toBe('APPROVED_BY_MGR004_VERIFIED');

    // Single live quote snapshot reused from Step A into openDemoTrade (never fetched twice)
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const pos = db
      .prepare(`SELECT id, direction, lots, open_price, status FROM positions WHERE id = ?`)
      .get(cycle.trade_position_id!) as {
      id: string;
      direction: string;
      lots: number;
      open_price: number;
      status: string;
    };
    expect(pos.direction).toBe('BUY');
    expect(pos.lots).toBeGreaterThan(0);
    expect(pos.open_price).toBe(quote.ask);
    expect(pos.status).toBe('OPEN');

    const opp = db
      .prepare(`SELECT status FROM opportunities WHERE id = ?`)
      .get(cycle.opportunity_id!) as { status: string };
    expect(opp.status).toBe('APPROVED');

    const dec = db
      .prepare(`SELECT decision_type, audit_clearance, risk_clearance FROM decisions WHERE id = ?`)
      .get(cycle.decision_id!) as { decision_type: string; audit_clearance: string; risk_clearance: string };
    expect(dec.decision_type).toBe('ACCEPT');
    expect(dec.audit_clearance).toBe('APPROVED_BY_MGR004_VERIFIED');
    expect(dec.risk_clearance).toBe('CLEARED_BY_MGR003_EMP011');
  });

  it('blocks counter-trend SELL and opposing EMP-006 liquidity sweep BUY in MGR-002 gate', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    const liveQuote = buildLiveQuote(LONDON_NY_OVERLAP_MS);

    // 1) Counter-trend SELL against confirmed bullish regime
    const counterTrendGate = evaluateUnifiedPreExecutionGate({
      direction: 'SELL',
      signalConfidence: 80,
      quote: liveQuote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(counterTrendGate.allowed).toBe(false);
    expect(counterTrendGate.finalSignal).toBe('WAIT');
    expect(counterTrendGate.blockReasons.some((b) => b.code === 'MGR002_COUNTERTREND_SELL_REJECTED')).toBe(true);

    await expect(
      openDemoTrade({
        userId: 'CEO-001',
        userEmail: 'ceo@supremegold.local',
        userRole: 'CEO',
        direction: 'SELL',
        lots: 0.05,
        autonomousMode: true,
        nowMs: LONDON_NY_OVERLAP_MS,
        prefetchedQuote: liveQuote,
      })
    ).rejects.toMatchObject({ code: 'MGR002_COUNTERTREND_SELL_REJECTED' });

    // 2) Opposing EMP-006 buy-side liquidity sweep rejection
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH', { m15SweepRejection: true });
    const sweepGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 80,
      quote: liveQuote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(sweepGate.allowed).toBe(false);
    expect(sweepGate.blockReasons.some((b) => b.code === 'EMP006_BUY_LIQUIDITY_REJECTION')).toBe(true);
  });

  it('enforces MGR-003 consecutive loss size reduction and blocks on EMP-011 emergency halt', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    const liveQuote = buildLiveQuote(LONDON_NY_OVERLAP_MS);

    // Consecutive losses >= 2 reduces capital multiplier to 0.5 -> 0.05 * 0.5 = 0.02 lots
    db.prepare(`UPDATE mgr3_kill_switch_state SET consecutive_losses = 2 WHERE id = 'ACTIVE'`).run();
    const reducedGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: liveQuote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(reducedGate.allowed).toBe(true);
    expect(reducedGate.mgr003.multiplier).toBe(0.5);
    expect(reducedGate.finalLots).toBe(0.02);

    // EMP-011 emergency halt blocks execution both in gate and in cycle
    triggerEmergencyHalt({
      protectionLevel: 'EMERGENCY_STOP',
      triggers: ['MAX_DRAWDOWN_TEST_BREACH'],
      actions: ['BLOCK_ALL_NEW_ENTRIES'],
      actorId: 'EMP-011',
      actorRole: 'RISK',
    });

    mockLiveEnvironment(LONDON_NY_OVERLAP_MS);
    const blockedCycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(blockedCycle.error_message).toBeNull();
    expect(blockedCycle.trade_executed).toBe(0);
    expect(blockedCycle.signal).toBe('WAIT');
    expect(blockedCycle.audit_approval_status).toBe('BLOCKED_BY_EMP011_HALT');
    expect(blockedCycle.trade_skip_reason).toContain('EMP011_EMERGENCY_HALT');

    const emp11Log = db
      .prepare(
        `SELECT actor_id, actor_role, action, details_json FROM audit_logs
         WHERE action = 'UNIFIED_PRE_EXECUTION_GATE_DECISION' AND target_id = ?`
      )
      .get(blockedCycle.decision_id!) as {
      actor_id: string;
      actor_role: string;
      action: string;
      details_json: string;
    };
    expect(emp11Log.actor_id).toBe('EMP-011');
    expect(emp11Log.actor_role).toBe('RISK');
    const emp11Details = JSON.parse(emp11Log.details_json);
    expect(emp11Details.decisionClass).toBe('BLOCK');
    expect(emp11Details.blockerSource).toBe('EMP-011');
    expect(emp11Details.auditorId).toBe('MGR-004');
    expect(emp11Details.auditorBlocked).toBe(false);
  });

  it('blocks execution in MGR-004 + EMP-014 gate when an open CRITICAL audit finding exists', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    mockLiveEnvironment(LONDON_NY_OVERLAP_MS);
    const nowIso = new Date(LONDON_NY_OVERLAP_MS).toISOString();

    db.prepare(
      `INSERT INTO emp014_audit_tasks (task_id, target_unit, audit_scope, objective, status, owner_uid, created_at, updated_at)
       VALUES ('TASK-TEST-CRIT', 'MGR-003', 'GOVERNANCE', 'Verify blocking', 'OPEN', 'EMP-014', ?, ?)`
    ).run(nowIso, nowIso);
    db.prepare(
      `INSERT INTO emp014_audit_findings (
         finding_id, task_id, unit_id, title, description, severity, status, corrective_action, deadline, owner_uid, created_at, updated_at
       ) VALUES (
         'FND-CRIT-TEST', 'TASK-TEST-CRIT', 'MGR-003', 'Critical Gate Breach', 'Blocking open finding',
         'CRITICAL', 'OPEN', 'Resolve before trading', ?, 'EMP-014', ?, ?
       )`
    ).run(nowIso, nowIso, nowIso);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.trade_executed).toBe(0);
    expect(cycle.signal).toBe('WAIT');
    expect(cycle.audit_approval_status).toBe('BLOCKED_BY_MGR004_GATE');
    expect(cycle.trade_skip_reason).toContain('EMP014_CRITICAL_AUDIT_FINDING');

    const opp = db
      .prepare(`SELECT status FROM opportunities WHERE id = ?`)
      .get(cycle.opportunity_id!) as { status: string };
    expect(opp.status).toBe('BLOCKED');

    const dec = db
      .prepare(`SELECT decision_type, audit_clearance FROM decisions WHERE id = ?`)
      .get(cycle.decision_id!) as { decision_type: string; audit_clearance: string };
    expect(dec.decision_type).toBe('NO_TRADE');
    expect(dec.audit_clearance).toBe('BLOCKED_BY_MGR004_GATE');
  });

  it('blocks execution during EMP-008 active high-impact news window (-30/+45m) while ignoring old past events', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    mockLiveEnvironment(LONDON_NY_OVERLAP_MS);

    // 1) Past event (> 90m ago) must NOT block
    const oldIso = new Date(LONDON_NY_OVERLAP_MS - 120 * 60_000).toISOString();
    db.prepare(
      `INSERT INTO emp008_economic_calendar (
         event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period,
         scheduled_at, original_timezone, utc_time, local_time, actual, consensus, previous,
         importance, release_status, official_source, last_update, cancellation_status, data_class, created_at
       ) VALUES (
         'EVT-OLD', 'CAN-OLD', 'Old US CPI', 'US', 'USD', 'CPI_YOY', '2026-11',
         ?, 'UTC', ?, ?, 3.0, 3.0, 3.0,
         'HIGH', 'RELEASED', 'BLS', ?, 'NONE', 'OFFICIAL_IMPORT', ?
       )`
    ).run(oldIso, oldIso, oldIso, oldIso, oldIso);

    const clearGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 80,
      quote: buildLiveQuote(LONDON_NY_OVERLAP_MS),
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(clearGate.emp008.status).toBe('CLEAR');
    expect(clearGate.allowed).toBe(true);

    // 2) Active event (+15m ahead) MUST block trade execution
    const upcomingIso = new Date(LONDON_NY_OVERLAP_MS + 15 * 60_000).toISOString();
    db.prepare(
      `INSERT INTO emp008_economic_calendar (
         event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period,
         scheduled_at, original_timezone, utc_time, local_time, actual, consensus, previous,
         importance, release_status, official_source, last_update, cancellation_status, data_class, created_at
       ) VALUES (
         'EVT-FOMC', 'CAN-FOMC', 'FOMC Rate Decision', 'US', 'USD', 'FED_FUNDS', '2026-12',
         ?, 'UTC', ?, ?, NULL, 4.5, 4.5,
         'CRITICAL', 'SCHEDULED', 'FED', ?, 'NONE', 'OFFICIAL_IMPORT', ?
       )`
    ).run(upcomingIso, upcomingIso, upcomingIso, upcomingIso, upcomingIso);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.signal).toBe('WAIT');
    expect(cycle.trade_executed).toBe(0);

    const openCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`).get() as {
        cnt: number;
      }
    ).cnt;
    expect(openCount).toBe(0);
  });

  it('enforces EMP-010 rollover/session blocks and persists EMP-010 snapshots during cycles', async () => {
    const coreRolloverMs = Date.parse('2026-12-15T21:50:00.000Z');
    const rolloverEval = evaluateSessionAndLiquidityConditions({
      nowMs: coreRolloverMs,
      spreadUsd: 0.35,
      maxSpreadUsd: 0.6,
      persistSnapshot: false,
    });
    expect(rolloverEval.activeSession).toBe('ROLLOVER_PACIFIC');
    expect(rolloverEval.tradeEligibility).toBe('BLOCKED');

    const overlapEval = evaluateSessionAndLiquidityConditions({
      nowMs: LONDON_NY_OVERLAP_MS,
      spreadUsd: 0.28,
      maxSpreadUsd: 0.6,
      persistSnapshot: false,
    });
    expect(overlapEval.activeSession).toBe('LONDON_NEWYORK_OVERLAP');
    expect(overlapEval.tradeEligibility).toBe('ALLOW');

    // Run cycle in overlap and verify EMP-010 snapshot + specialist row are updated
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'NEUTRAL');
    mockLiveEnvironment(LONDON_NY_OVERLAP_MS);
    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.signal).toBe('WAIT');
    expect(cycle.trade_executed).toBe(0);

    const snap = db
      .prepare(`SELECT active_session, trade_eligibility FROM emp010_session_snapshots WHERE cycle_id = ?`)
      .get(cycle.id) as { active_session: string; trade_eligibility: string } | undefined;
    expect(snap).toBeDefined();
    expect(snap!.active_session).toBe('LONDON_NEWYORK_OVERLAP');

    // WAIT signal must NEVER be recorded as APPROVED opportunity
    const opp = db
      .prepare(`SELECT status FROM opportunities WHERE id = ?`)
      .get(cycle.opportunity_id!) as { status: string };
    expect(opp.status).toBe('WAIT_NO_TRADE');
  });

  it('checks OFFLINE_BUILD_MODE before network fetches and preserves operator offline setting', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    const { fetchSpy, candleSpy } = mockLiveEnvironment(LONDON_NY_OVERLAP_MS);

    setOfflineBuildMode(true, 'ADMIN-OPERATOR');
    expect(isOfflineBuildMode()).toBe(true);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    if (cycle.error_message) {
      throw new Error(`Unexpected offline cycle error: ${cycle.error_message}`);
    }
    expect(cycle.status).toBe('COMPLETED');
    expect(cycle.signal).toBe('WAIT');
    expect(cycle.trade_executed).toBe(0);
    expect(cycle.audit_approval_status).toBe('BLOCKED_BY_MGR004_GATE');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(candleSpy).not.toHaveBeenCalled();
    expect(isOfflineBuildMode()).toBe(true);

    const opp = db
      .prepare(`SELECT status FROM opportunities WHERE id = ?`)
      .get(cycle.opportunity_id!) as { status: string };
    expect(opp.status).toBe('BLOCKED');
  });

  it('classifies WAIT separately from REJECT even when spread exceeds $0.60 and attributes blocker truthfully', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'NEUTRAL');
    const highSpreadQuote = buildLiveQuote(LONDON_NY_OVERLAP_MS, {
      bid: 3705.0,
      ask: 3705.77,
      mid: 3705.39,
      spread: 0.77,
    });
    mockLiveEnvironment(LONDON_NY_OVERLAP_MS, {
      bid: 3705.0,
      ask: 3705.77,
      mid: 3705.39,
      spread: 0.77,
    });

    // Direct gate call with WAIT direction must NOT be classified as REJECT
    const waitGate = evaluateUnifiedPreExecutionGate({
      direction: 'WAIT',
      signalConfidence: 32,
      quote: highSpreadQuote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(waitGate.allowed).toBe(false);
    expect(waitGate.decisionClass).toBe('WAIT');
    expect(waitGate.auditApprovalStatus).toBe('WAIT_NO_TRADE_VERIFIED');
    expect(waitGate.primaryBlockCode).toBe('HIGH_SPREAD_BLOCKED');
    expect(waitGate.primaryBlockSource).toBe('FREE_GOLD_FEED');
    expect(waitGate.auditorId).toBe('MGR-004');
    expect(waitGate.blockReasons[0].actualValue).toBe(0.77);
    expect(waitGate.blockReasons[0].thresholdValue).toBe(0.6);

    // Full cycle with neutral market + high spread logs linked cycle/decision/opportunity/memory/audit/event
    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.signal).toBe('WAIT');
    expect(cycle.trade_executed).toBe(0);
    expect(cycle.audit_approval_status).toBe('WAIT_NO_TRADE_VERIFIED');

    const opp = db
      .prepare(`SELECT status, direction FROM opportunities WHERE id = ?`)
      .get(cycle.opportunity_id!) as { status: string; direction: string };
    expect(opp.status).toBe('WAIT_NO_TRADE');
    expect(opp.direction).toBe('WAIT');

    const dec = db
      .prepare(`SELECT decision_type, audit_clearance, risk_clearance FROM decisions WHERE id = ?`)
      .get(cycle.decision_id!) as { decision_type: string; audit_clearance: string; risk_clearance: string };
    expect(dec.decision_type).toBe('WAIT');
    expect(dec.audit_clearance).toBe('WAIT_NO_TRADE_VERIFIED');
    expect(dec.risk_clearance).toBe('BLOCKED_MARKET_NEWS_SESSION');

    const gateAudit = db
      .prepare(
        `SELECT actor_id, actor_role, action, details_json FROM audit_logs
         WHERE action = 'UNIFIED_PRE_EXECUTION_GATE_DECISION' AND target_id = ?`
      )
      .get(cycle.decision_id!) as { actor_id: string; actor_role: string; action: string; details_json: string };
    expect(gateAudit).toBeDefined();
    expect(gateAudit.actor_id).toBe('UNIFIED_GATE');
    expect(gateAudit.actor_id).not.toBe('MGR-004');
    const parsedAudit = JSON.parse(gateAudit.details_json);
    expect(parsedAudit.decisionClass).toBe('WAIT');
    expect(parsedAudit.blockerSource).toBe('FREE_GOLD_FEED');
    expect(parsedAudit.auditorId).toBe('MGR-004');
    expect(parsedAudit.auditorBlocked).toBe(false);
    expect(parsedAudit.spreadUsd).toBe(0.77);
    expect(parsedAudit.maxSpreadUsd).toBe(0.6);

    const waitEvent = db
      .prepare(`SELECT severity, title, details FROM system_events WHERE details LIKE ? ORDER BY created_at DESC LIMIT 1`)
      .get(`%${cycle.id}%`) as { severity: string; title: string; details: string } | undefined;
    expect(waitEvent).toBeDefined();
    expect(waitEvent!.severity).toBe('INFO');
    expect(waitEvent!.title).toContain('WAIT');
    expect(waitEvent!.title).not.toContain('رفض');

    // Separate MGR-004 card text from gate status
    const mgr4Agent = db.prepare(`SELECT last_task FROM agents WHERE id = 'MGR-004'`).get() as { last_task: string };
    expect(mgr4Agent.last_task).toContain('حظر MGR-004=لا');
    expect(mgr4Agent.last_task).not.toContain('REJECTED_BY_UNIFIED_GATE');
  });

  it('attributes actionable BUY spread rejection to FREE_GOLD_FEED and persists direct openDemoTrade HTTP 400 rejections', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    const highSpreadQuote = buildLiveQuote(LONDON_NY_OVERLAP_MS, {
      bid: 3705.0,
      ask: 3705.77,
      mid: 3705.39,
      spread: 0.77,
    });

    const rejectGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: highSpreadQuote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(rejectGate.allowed).toBe(false);
    expect(rejectGate.decisionClass).toBe('REJECT');
    expect(rejectGate.auditApprovalStatus).toBe('REJECTED_BY_UNIFIED_GATE');
    expect(rejectGate.primaryBlockCode).toBe('HIGH_SPREAD_BLOCKED');
    expect(rejectGate.primaryBlockSource).toBe('FREE_GOLD_FEED');
    expect(rejectGate.auditorId).toBe('MGR-004');
    expect(rejectGate.mgr004.allowed).toBe(true);

    // Direct openDemoTrade attempt cannot bypass the gate AND persists its rejection in audit_logs + system_events
    const beforeAuditCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'UNIFIED_PRE_EXECUTION_GATE_DIRECT_REJECT'`).get() as {
        cnt: number;
      }
    ).cnt;

    await expect(
      openDemoTrade({
        userId: 'CEO-001',
        userEmail: 'ceo@supremegold.local',
        userRole: 'CEO',
        direction: 'BUY',
        lots: 0.05,
        autonomousMode: true,
        nowMs: LONDON_NY_OVERLAP_MS,
        prefetchedQuote: highSpreadQuote,
      })
    ).rejects.toMatchObject({ status: 400, code: 'HIGH_SPREAD_BLOCKED' });

    const afterRow = db
      .prepare(
        `SELECT actor_id, actor_role, action, details_json FROM audit_logs
         WHERE action = 'UNIFIED_PRE_EXECUTION_GATE_DIRECT_REJECT' ORDER BY id DESC LIMIT 1`
      )
      .get() as { actor_id: string; actor_role: string; action: string; details_json: string } | undefined;
    expect(afterRow).toBeDefined();
    expect(afterRow!.actor_id).toBe('FREE_GOLD_FEED');
    expect(afterRow!.actor_role).toBe('MARKET_GUARD');
    const afterDetails = JSON.parse(afterRow!.details_json);
    expect(afterDetails.decisionClass).toBe('REJECT');
    expect(afterDetails.blockerSource).toBe('FREE_GOLD_FEED');
    expect(afterDetails.auditorId).toBe('MGR-004');
    expect(afterDetails.httpStatus).toBe(400);
    expect(afterDetails.spreadUsd).toBe(0.77);
    expect(afterDetails.maxSpreadUsd).toBe(0.6);

    const afterAuditCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'UNIFIED_PRE_EXECUTION_GATE_DIRECT_REJECT'`).get() as {
        cnt: number;
      }
    ).cnt;
    expect(afterAuditCount).toBe(beforeAuditCount + 1);

    // Spread limit invariant: $0.60 unchanged
    expect(freeGoldFeed.DEFAULT_MAX_AUTONOMOUS_SPREAD_USD).toBe(0.6);
  });

  it('maintains atomic cycle/decision/opportunity/audit linkage and reports orphan records without deleting history', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS, 'BULLISH');
    mockLiveEnvironment(LONDON_NY_OVERLAP_MS);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.decision_id).toBeTruthy();
    expect(cycle.opportunity_id).toBeTruthy();

    const integrityClean = inspectGateRecordIntegrity();
    expect(integrityClean.healthy).toBe(true);
    expect(integrityClean.counts.orphanDecisionsWithoutCycle).toBe(0);
    expect(integrityClean.counts.orphanAuditLogsWithoutCycle).toBe(0);

    // MGR-003 Kill Switch produces BLOCKED_BY_MGR003_KILL_SWITCH (not MGR-004)
    db.prepare(`UPDATE risk_profiles SET halted = 1, halt_reason = 'TEST_KILL_SWITCH' WHERE id = 'DEFAULT-RISK'`).run();
    const ksGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: buildLiveQuote(LONDON_NY_OVERLAP_MS),
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(ksGate.decisionClass).toBe('BLOCK');
    expect(ksGate.auditApprovalStatus).toBe('BLOCKED_BY_MGR003_KILL_SWITCH');
    expect(ksGate.primaryBlockSource).toBe('MGR-003');
    expect(ksGate.mgr004.allowed).toBe(true);

    // Verify no live broker / MT5 execution route is granted in demoTradingEngine orders
    const liveOrders = (
      db.prepare(`SELECT COUNT(*) as cnt FROM orders WHERE order_type != 'MARKET_DEMO'`).get() as { cnt: number }
    ).cnt;
    expect(liveOrders).toBe(0);

    // Read-only integrity checker must report an injected historical orphan without deleting it
    const orphanId = 'DEC-AUTO-ORPHAN-CHECK-1';
    db.prepare(
      `INSERT INTO decisions (
         id, decision_type, title, rationale, target_type, target_id,
         risk_clearance, audit_clearance, issued_by, created_at
       ) VALUES (?, 'WAIT', 'Orphan probe', 'Integrity detection test', 'opportunities', NULL,
                 'BLOCKED_MARKET_NEWS_SESSION', 'REJECTED_BY_UNIFIED_GATE', 'CEO-001', ?)`
    ).run(orphanId, new Date(LONDON_NY_OVERLAP_MS).toISOString());

    const integrityWithOrphan = inspectGateRecordIntegrity();
    expect(integrityWithOrphan.healthy).toBe(false);
    expect(integrityWithOrphan.orphanDecisionIds).toContain(orphanId);
    // Confirm read-only: orphan row still exists untouched
    const stillThere = db.prepare(`SELECT id FROM decisions WHERE id = ?`).get(orphanId) as { id: string } | undefined;
    expect(stillThere?.id).toBe(orphanId);
  });
});
