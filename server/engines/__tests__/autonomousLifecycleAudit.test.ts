import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import * as marketEngine from '../marketEngine.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import {
  getAutonomousHealthAndStatus,
  initAutonomousSystem,
  runMasterAutonomousCycle,
  setFullAutoEnabled,
  stopAutonomousSystem,
} from '../autonomousLoopEngine.ts';
import {
  getDemoPriceMonitorStats,
  startDemoPriceMonitor,
  stopDemoPriceMonitor,
} from '../demoTradingEngine.ts';

function seedFallbackQuote(): freeGoldFeed.LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: 2650.0,
    ask: 2650.4,
    mid: 2650.2,
    spread: 0.4,
    last: 2650.2,
    open: 2648.0,
    high: 2653.0,
    low: 2646.0,
    previousClose: 2647.0,
    change: 3.2,
    changePct: 0.12,
    timestamp: new Date().toISOString(),
    latencyMs: 10,
    dataSource: 'Stored DB Fallback',
    keySource: 'STORED_DB_FALLBACK',
    cached: true,
    isLive: false,
    isStoredFallback: true,
    ageSeconds: 1,
    staleReason: 'STORED_DB_FALLBACK',
  };
}

describe('Autonomous Operation Lifecycle, State Machine & Recovery Audit', () => {
  const prevTwelveKey = process.env.TWELVE_DATA_API_KEY;
  const prevInstKey = process.env.INSTITUTIONAL_API_KEY;

  beforeEach(() => {
    vi.restoreAllMocks();
    stopAutonomousSystem();
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
    setFullAutoEnabled(true, 'SYSTEM', 'SYSTEM');
    stopAutonomousSystem();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    stopAutonomousSystem();
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL WHERE id = 'DEFAULT-RISK'`).run();
    if (prevTwelveKey === undefined) delete process.env.TWELVE_DATA_API_KEY;
    else process.env.TWELVE_DATA_API_KEY = prevTwelveKey;
    if (prevInstKey === undefined) delete process.env.INSTITUTIONAL_API_KEY;
    else process.env.INSTITUTIONAL_API_KEY = prevInstKey;
  });

  it('reports STOPPED when enabled in DB but scheduler timers are stopped, then RUNNING/PAUSED/HALTED truthfully', () => {
    // 1. Enabled in DB, timers stopped -> STOPPED (previously lied as RUNNING!)
    const stoppedHealth = getAutonomousHealthAndStatus();
    expect(stoppedHealth.fullAutoEnabled).toBe(true);
    expect(stoppedHealth.engine.masterLoopActive).toBe(false);
    expect(stoppedHealth.engine.status).toBe('STOPPED');

    // 2. initAutonomousSystem starts timers -> RUNNING
    initAutonomousSystem();
    const runningHealth = getAutonomousHealthAndStatus();
    expect(runningHealth.engine.masterLoopActive).toBe(true);
    expect(runningHealth.engine.priceMonitorActive).toBe(true);
    expect(runningHealth.engine.nextCycleAt).toBeTruthy();
    expect(runningHealth.engine.status).toBe('RUNNING');

    // 3. setFullAutoEnabled(false) -> PAUSED (while 15s monitor stays active)
    setFullAutoEnabled(false, 'ADMIN', 'SUPER ADMIN');
    const pausedHealth = getAutonomousHealthAndStatus();
    expect(pausedHealth.fullAutoEnabled).toBe(false);
    expect(pausedHealth.engine.masterLoopActive).toBe(false);
    expect(pausedHealth.engine.nextCycleAt).toBeNull();
    expect(pausedHealth.engine.priceMonitorActive).toBe(true);
    expect(pausedHealth.engine.status).toBe('PAUSED');

    // 4. Kill-switch halt -> HALTED overrides RUNNING even if FULL_AUTO_ENABLED=true
    setFullAutoEnabled(true, 'ADMIN', 'SUPER ADMIN');
    db.prepare(`UPDATE risk_profiles SET halted = 1, halt_reason = 'TEST_EMERGENCY_HALT' WHERE id = 'DEFAULT-RISK'`).run();
    const haltedHealth = getAutonomousHealthAndStatus();
    expect(haltedHealth.engine.status).toBe('HALTED');
    expect(haltedHealth.engine.haltReason).toBe('TEST_EMERGENCY_HALT');

    // 5. stopAutonomousSystem clears all timers cleanly
    stopAutonomousSystem();
    expect(getDemoPriceMonitorStats().active).toBe(false);
  });

  it('attributes failed step accurately, schedules bounded retry on AUTO_5M_LOOP, transitions to FAILED after 3 errors, and recovers to RUNNING on success', async () => {
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(seedFallbackQuote());
    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockResolvedValue({
      connected: true,
      timeframe: 'M15',
      candlesImported: 0,
      latestPrice: 2650.2,
      changePct: 0.12,
      dataSource: 'MockFeed',
      latencyMs: 2,
    });
    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue([] as any);

    const failSpy = vi.spyOn(marketEngine, 'analyzeTimeframeStructure').mockImplementation(() => {
      throw new Error('SIMULATED_STEP_B_FAILURE');
    });

    initAutonomousSystem();

    const f1 = await runMasterAutonomousCycle('AUTO_5M_LOOP');
    expect(f1.status).toBe('FAILED');
    expect(f1.steps.some((s) => s.stepKey === 'B_INTELLIGENCE_SIGNAL' && s.status === 'FAILED')).toBe(true);
    const h1 = getAutonomousHealthAndStatus();
    expect(h1.engine.consecutiveFailures).toBe(1);
    expect(h1.engine.retryScheduledAt).toBeTruthy();

    await runMasterAutonomousCycle('MANUAL_TRIGGER');
    await runMasterAutonomousCycle('MANUAL_TRIGGER');
    const h3 = getAutonomousHealthAndStatus();
    expect(h3.engine.consecutiveFailures).toBe(3);
    expect(h3.engine.status).toBe('FAILED');
    expect(h3.engine.lastErrorMessage).toContain('SIMULATED_STEP_B_FAILURE');

    // Verify engine state persisted in SQLite
    const persisted = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'AUTONOMOUS_ENGINE_STATE_JSON'`)
      .get() as { value_json: string } | undefined;
    expect(persisted?.value_json).toBeTruthy();
    expect(JSON.parse(persisted!.value_json).consecutiveFailures).toBe(3);

    // Recover on next successful cycle
    failSpy.mockRestore();
    const ok = await runMasterAutonomousCycle('RETRY_RECOVERY');
    expect(ok.status).toBe('COMPLETED');
    const hOk = getAutonomousHealthAndStatus();
    expect(hOk.engine.consecutiveFailures).toBe(0);
    expect(hOk.engine.retryScheduledAt).toBeNull();
    expect(hOk.engine.lastErrorMessage).toBeNull();
    expect(hOk.engine.status).toBe('RUNNING');
  });

  it('reports twelveDataConfigured honestly from env vars instead of hardcoded false', () => {
    delete process.env.TWELVE_DATA_API_KEY;
    delete process.env.INSTITUTIONAL_API_KEY;
    expect(getAutonomousHealthAndStatus().engine.twelveDataConfigured).toBe(false);

    process.env.TWELVE_DATA_API_KEY = 'test-placeholder-not-real';
    expect(getAutonomousHealthAndStatus().engine.twelveDataConfigured).toBe(true);
  });

  it('reconfigures demo price monitor interval cleanly without leaving duplicate intervals', () => {
    startDemoPriceMonitor(15_000);
    expect(getDemoPriceMonitorStats().active).toBe(true);
    expect(getDemoPriceMonitorStats().intervalMs).toBe(15_000);

    startDemoPriceMonitor(25_000);
    expect(getDemoPriceMonitorStats().active).toBe(true);
    expect(getDemoPriceMonitorStats().intervalMs).toBe(25_000);

    stopDemoPriceMonitor();
    expect(getDemoPriceMonitorStats().active).toBe(false);
  });
});
