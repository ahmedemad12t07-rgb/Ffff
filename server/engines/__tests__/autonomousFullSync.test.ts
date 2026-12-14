import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import {
  AUTO_DEFAULT_LOTS,
  AUTO_MAX_OPEN_POSITIONS,
  AUTO_MAX_SPREAD_USD,
  getAutonomousHealthAndStatus,
  MASTER_LOOP_INTERVAL_MS,
  PRICE_MONITOR_INTERVAL_MS,
  runMasterAutonomousCycle,
} from '../autonomousLoopEngine.ts';

describe('Autonomous 5-Minute Full Institution Synchronization', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps 24/7 loop timing, 0.05 lot size, max 2 open positions, and 0.60 spread cap invariants', () => {
    expect(MASTER_LOOP_INTERVAL_MS).toBe(5 * 60 * 1000);
    expect(PRICE_MONITOR_INTERVAL_MS).toBe(15 * 1000);
    expect(AUTO_DEFAULT_LOTS).toBe(0.05);
    expect(AUTO_MAX_OPEN_POSITIONS).toBe(2);
    expect(AUTO_MAX_SPREAD_USD).toBe(0.6);
  });

  it('synchronizes all 20 institutional units, managers, connectivity, and status snapshot in a single cycle while preserving safety guards', async () => {
    const nowIso = new Date().toISOString();

    // Seed stored-fallback quote so trade execution stays safely blocked while full institutional sync runs
    const storedFallbackQuote: freeGoldFeed.LiveGoldQuote = {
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
      timestamp: nowIso,
      latencyMs: 12,
      dataSource: 'Stored DB Fallback',
      keySource: 'STORED_DB_FALLBACK',
      cached: true,
      isLive: false,
      isStoredFallback: true,
      ageSeconds: 1,
      staleReason: 'STORED_DB_FALLBACK',
    };

    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(storedFallbackQuote);
    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockResolvedValue({
      connected: true,
      timeframe: 'M15',
      candlesImported: 0,
      latestPrice: 2650.2,
      changePct: 0.12,
      dataSource: 'MockTestFeed',
      latencyMs: 5,
    });
    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
      db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all() as any
    );

    const cycleBefore = new Date(Date.now() - 1000).toISOString();
    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');

    expect(cycle.status).toBe('COMPLETED');
    expect(cycle.trade_executed).toBe(0); // Stored fallback must never auto-execute trades
    expect(cycle.steps.some((s) => s.stepKey === 'A_MARKET_FEED' && s.status === 'COMPLETED')).toBe(true);
    expect(cycle.steps.some((s) => s.stepKey === 'B_INTELLIGENCE_SIGNAL' && s.status === 'COMPLETED')).toBe(true);
    expect(cycle.steps.some((s) => s.stepKey === 'C_LEADERSHIP_AUDIT' && s.status === 'COMPLETED')).toBe(true);
    expect(cycle.steps.some((s) => s.stepKey === 'F_FULL_SYSTEM_SYNC' && s.status === 'COMPLETED')).toBe(true);

    // Verify ALL 20 institutional units (CEO-001, MGR-001..004, EMP-001..015) were refreshed
    const expectedIds = [
      'CEO-001',
      'MGR-001',
      'MGR-002',
      'MGR-003',
      'MGR-004',
      'EMP-001',
      'EMP-002',
      'EMP-003',
      'EMP-004',
      'EMP-005',
      'EMP-006',
      'EMP-007',
      'EMP-008',
      'EMP-009',
      'EMP-010',
      'EMP-011',
      'EMP-012',
      'EMP-013',
      'EMP-014',
      'EMP-015',
    ];
    const updatedAgents = db
      .prepare(`SELECT id, status, last_updated FROM agents ORDER BY id ASC`)
      .all() as Array<{ id: string; status: string; last_updated: string }>;

    const byId = new Map(updatedAgents.map((a) => [a.id, a]));
    for (const id of expectedIds) {
      const row = byId.get(id);
      expect(row, `Agent ${id} must exist`).toBeDefined();
      expect(row!.status).toBe('ACTIVE');
      expect(row!.last_updated >= cycleBefore).toBe(true);
    }

    const health = getAutonomousHealthAndStatus();
    expect(health.lastFullSync).toBeTruthy();
    expect((health.lastFullSync as { cycleId?: string }).cycleId).toBe(cycle.id);
    expect(health.engine.defaultLotSize).toBe(0.05);
    expect(health.engine.maxConcurrentPositions).toBe(2);
    expect(health.engine.masterLoopIntervalMs).toBe(5 * 60 * 1000);
  });
});
