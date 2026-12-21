import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import * as geminiEngine from '../geminiEngine.ts';
import * as mt5Bridge from '../mt5BridgeEngine.ts';
import * as emp008Adapters from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import { derivEngine } from '../derivEngine.ts';
import {
  getAutonomousHealthAndStatus,
  runMasterAutonomousCycle,
} from '../autonomousLoopEngine.ts';
import {
  approveAllCeoWorkforceAndEngines,
  evaluateLeadershipPerformance,
} from '../ceoExecutiveEngine.ts';
import {
  loadContiguousNonDemoM15Bars,
  runGroup1SpecialistTelemetry,
} from '../group1LiveTelemetry.ts';
import { registerEmp005Routes } from '../../../EMP_005_QUANT/backend/routes/registerEmp005Routes.ts';
import { signSessionToken } from '../../auth.ts';

const GROUP1_IDS = [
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
] as const;

const GROUP2_IDS = [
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
] as const;

function makeSyntheticM15Bars(count: number) {
  const stepMs = 15 * 60 * 1000;
  const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars = [];
  let price = 2650.0;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.45) * 2.4 + (i % 7 === 0 ? 1.8 : -0.4);
    const open = Number(price.toFixed(2));
    const close = Number((open + wave).toFixed(2));
    const high = Number((Math.max(open, close) + 1.3).toFixed(2));
    const low = Number((Math.min(open, close) - 1.2).toFixed(2));
    price = close;
    bars.push({
      ts: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: 150 + (i % 20) * 10,
      spread: 0.35,
      data_source: 'UNIT_TEST_FIXTURE',
    });
  }
  return bars;
}

describe('First 10 Minds (Group 1 Only) — Root-to-Core Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs EMP-001..EMP-005 pure causal deterministic engines with real computed outputs and zero live execution for EMP-005', () => {
    const dbBars = loadContiguousNonDemoM15Bars(200);
    const barsToUse = dbBars.length >= 20 ? dbBars : makeSyntheticM15Bars(80);
    const result = runGroup1SpecialistTelemetry({
      nowMs: Date.now(),
      marketPrice: barsToUse[barsToUse.length - 1].close,
      spreadUsd: 0.35,
      barsOverride: barsToUse,
    });

    expect(result.zeroLiveExecution).toBe(true);
    expect(result.barsAnalyzed).toBe(barsToUse.length);
    expect(result.errorCount).toBe(0);
    expect(result.activeCount).toBe(5);

    expect(result.outcomes['EMP-001'].status).toBe('ACTIVE');
    expect(result.outcomes['EMP-001'].summaryText).not.toBe('');
    expect(result.outcomes['EMP-001'].metrics.barsAnalyzed).toBe(barsToUse.length);

    expect(result.outcomes['EMP-002'].status).toBe('ACTIVE');
    expect(result.outcomes['EMP-002'].metrics.sequenceState).toBeTruthy();

    expect(result.outcomes['EMP-003'].status).toBe('ACTIVE');
    expect(result.outcomes['EMP-003'].summaryText).not.toContain('مستويات السيولة والدعوم والمقاومات على H1/H4/M15');
    expect(result.outcomes['EMP-003'].metrics.atrBlocked).toBe(false);

    expect(result.outcomes['EMP-004'].status).toBe('ACTIVE');
    expect(result.outcomes['EMP-004'].metrics.volatility).toBeTruthy();

    expect(result.outcomes['EMP-005'].status).toBe('ACTIVE');
    expect(result.outcomes['EMP-005'].metrics.zeroLiveExecution).toBe(true);
    expect(result.outcomes['EMP-005'].summaryText).toContain('بلا تداول حي');
  });

  it('reports honest IDLE (never fake ACTIVE) for EMP-001..EMP-005 when market_data bars are insufficient', () => {
    const shortBars = makeSyntheticM15Bars(8);
    const result = runGroup1SpecialistTelemetry({
      nowMs: Date.now(),
      marketPrice: 2650,
      spreadUsd: 0.35,
      barsOverride: shortBars,
    });

    expect(result.activeCount).toBe(0);
    expect(result.idleCount).toBe(5);
    for (const id of ['EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005'] as const) {
      expect(result.outcomes[id].status).toBe('IDLE');
      expect(result.outcomes[id].summaryText).toContain('IDLE');
    }
  });

  it('does NOT overwrite real Gemini status in agent_services, does NOT blindly activate EMP-004, and probes message_queue & monitoring_service', async () => {
    const prevEmp4 = db.prepare(`SELECT status, last_task, last_updated FROM agents WHERE id = 'EMP-004'`).get() as {
      status: string;
      last_task: string;
      last_updated: string;
    };
    const prevSvc = db
      .prepare(`SELECT connection_status, health_status, latency_ms, data_freshness FROM connectivity_checks WHERE service_key = 'agent_services'`)
      .get() as { connection_status: string; health_status: string; latency_ms: number | null; data_freshness: string | null };

    // Set EMP-004 to IDLE and agent_services to NOT_CONFIGURED before probe
    db.prepare(`UPDATE agents SET status = 'IDLE', last_task = 'PRE_PROBE_IDLE' WHERE id = 'EMP-004'`).run();
    db.prepare(
      `UPDATE connectivity_checks
       SET connection_status = 'NOT_CONFIGURED', health_status = 'UNCONFIGURED', latency_ms = 0, data_freshness = 'GEMINI_NOT_CONFIGURED'
       WHERE service_key = 'agent_services'`
    ).run();

    // Stub all external network probes cleanly
    vi.spyOn(geminiEngine, 'probeGeminiConnectivity').mockImplementation(async () => {
      db.prepare(
        `UPDATE connectivity_checks
         SET connection_status = 'NOT_CONFIGURED', health_status = 'UNCONFIGURED', latency_ms = 0, data_freshness = 'GEMINI_NOT_CONFIGURED'
         WHERE service_key = 'agent_services'`
      ).run();
      return { configured: false, connected: false, status: 'NOT_CONFIGURED', message: 'no key' } as any;
    });
    vi.spyOn(freeGoldFeed, 'probeFreeMarketConnectivity').mockResolvedValue({ connected: true } as any);
    vi.spyOn(derivEngine, 'getEffectiveToken').mockReturnValue('');
    vi.spyOn(derivEngine, 'fetchLivePublicQuote').mockRejectedValue(new Error('standby'));
    vi.spyOn(mt5Bridge.mt5BridgeEngine, 'testConnection').mockResolvedValue({ connected: false } as any);
    vi.spyOn(emp008Adapters, 'probeEmp008SourceAdapter').mockResolvedValue({
      providerId: 'FED',
      evaluatedStatus: 'DISCONNECTED',
    } as any);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline test'));

    try {
      const checks = (await connectivityProbe.runFullConnectivityProbe('CEO-001', 'CEO', {
        reason: 'MANUAL_PROBE',
        skipAuditLog: true,
      })) as Array<{ service_key: string; connection_status: string; health_status: string; latency_ms: number | null; data_freshness: string | null }>;

      const byKey = new Map(checks.map((c) => [c.service_key, c]));

      // Gemini failure/NOT_CONFIGURED MUST NOT be overwritten with fake CONNECTED/HEALTHY/latency_ms=1
      expect(byKey.get('agent_services')?.connection_status).toBe('NOT_CONFIGURED');
      expect(byKey.get('agent_services')?.health_status).toBe('UNCONFIGURED');
      expect(byKey.get('agent_services')?.data_freshness).toContain('UNITS=');

      // EMP-004 MUST NOT be stamped ACTIVE by connectivity probe
      const emp4After = db.prepare(`SELECT status, last_task FROM agents WHERE id = 'EMP-004'`).get() as {
        status: string;
        last_task: string;
      };
      expect(emp4After.status).toBe('IDLE');
      expect(emp4After.last_task).toBe('PRE_PROBE_IDLE');

      // message_queue & monitoring_service MUST have real measured latency & freshness
      const mq = byKey.get('message_queue');
      expect(mq?.connection_status).toBe('CONNECTED');
      expect(typeof mq?.latency_ms).toBe('number');
      expect(String(mq?.data_freshness ?? '')).toMatch(/OUTBOX_(PENDING=\d+|UNINITIALIZED)/);
      expect(mq?.data_freshness).toContain('DLQ=');

      const mon = byKey.get('monitoring_service');
      expect(mon?.connection_status).toBe('CONNECTED');
      expect(typeof mon?.latency_ms).toBe('number');
      expect(mon?.data_freshness).toContain('AGENTS_ACTIVE=');
    } finally {
      // Restore pre-test state so real DB snapshot stays accurate
      db.prepare(`UPDATE agents SET status = ?, last_task = ?, last_updated = ? WHERE id = 'EMP-004'`).run(
        prevEmp4.status,
        prevEmp4.last_task,
        prevEmp4.last_updated
      );
      db.prepare(
        `UPDATE connectivity_checks SET connection_status = ?, health_status = ?, latency_ms = ?, data_freshness = ? WHERE service_key = 'agent_services'`
      ).run(prevSvc.connection_status, prevSvc.health_status, prevSvc.latency_ms, prevSvc.data_freshness);
    }
  });

  it('prevents CEO approve-all from fabricating test_status=TESTED or approving untested units/engines', () => {
    const prevCeo = db.prepare(`SELECT test_status, approval_status FROM agents WHERE id = 'MGR-001'`).get() as {
      test_status: string;
      approval_status: string;
    };
    const prevEng = db
      .prepare(`SELECT engine_id, tested, approved, status FROM ceo_engines LIMIT 1`)
      .get() as { engine_id: string; tested: number; approved: number; status: string } | undefined;

    try {
      db.prepare(`UPDATE agents SET test_status = 'NOT_TESTED', approval_status = 'NOT_APPROVED' WHERE id = 'MGR-001'`).run();
      if (prevEng) {
        db.prepare(`UPDATE ceo_engines SET tested = 0, approved = 0, status = 'IMPLEMENTED' WHERE engine_id = ?`).run(
          prevEng.engine_id
        );
      }

      const res = approveAllCeoWorkforceAndEngines('CEO-001', 'CEO') as {
        skippedUntestedAgents?: number;
        skippedUntestedEngines?: number;
      };
      expect(res.skippedUntestedAgents ?? 0).toBeGreaterThanOrEqual(1);

      const mgr1After = db.prepare(`SELECT test_status, approval_status FROM agents WHERE id = 'MGR-001'`).get() as {
        test_status: string;
        approval_status: string;
      };
      expect(mgr1After.test_status).toBe('NOT_TESTED');
      expect(mgr1After.approval_status).toBe('NOT_APPROVED');

      if (prevEng) {
        const engAfter = db
          .prepare(`SELECT tested, approved, status FROM ceo_engines WHERE engine_id = ?`)
          .get(prevEng.engine_id) as {
          tested: number;
          approved: number;
          status: string;
        };
        expect(engAfter.tested).toBe(0);
        expect(engAfter.approved).toBe(0);
      }
    } finally {
      db.prepare(`UPDATE agents SET test_status = ?, approval_status = ? WHERE id = 'MGR-001'`).run(
        prevCeo.test_status,
        prevCeo.approval_status
      );
      if (prevEng) {
        db.prepare(`UPDATE ceo_engines SET tested = ?, approved = ?, status = ? WHERE engine_id = ?`).run(
          prevEng.tested,
          prevEng.approved,
          prevEng.status,
          prevEng.engine_id
        );
      }
    }

    // Verify CEO leadership evaluation runs cleanly
    const evalOut = evaluateLeadershipPerformance('CEO-001', 'CEO');
    expect(evalOut).toBeTruthy();
  });

  it('runs a full autonomous cycle producing real per-mind Group 1 statuses, group1Summary, and leaves Group 2 intact', async () => {
    const nowIso = new Date().toISOString();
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
      latencyMs: 10,
      dataSource: 'Stored DB Fallback',
      keySource: 'STORED_DB_FALLBACK',
      cached: true,
      isLive: false,
      isStoredFallback: true,
      ageSeconds: 1,
      staleReason: 'STORED_DB_FALLBACK',
    };

    const group2Before = db
      .prepare(`SELECT id, tier, supervisor_id FROM agents WHERE id LIKE 'EMP-%' ORDER BY id ASC`)
      .all() as Array<{ id: string; tier: string; supervisor_id: string }>;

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

    // Ensure isolated test DB has 60 valid non-demo M15 bars so EMP-001..EMP-005 run genuinely
    const stepMs = 15 * 60 * 1000;
    const baseTs = Date.now() - 62 * stepMs;
    const insBar = db.prepare(
      `INSERT OR IGNORE INTO market_data (
         symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
       ) VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, ?, 0.35, 'Yahoo Finance (GC=F)', 0)`
    );
    let px = 2648.0;
    for (let i = 0; i < 60; i++) {
      const open = Number(px.toFixed(2));
      const close = Number((open + Math.sin(i * 0.45) * 2.3 + 0.15).toFixed(2));
      const high = Number((Math.max(open, close) + 1.3).toFixed(2));
      const low = Number((Math.min(open, close) - 1.1).toFixed(2));
      px = close;
      insBar.run(baseTs + i * stepMs, open, high, low, close, 220 + i * 2);
    }

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.status).toBe('COMPLETED');
    expect(cycle.trade_executed).toBe(0);

    const health = getAutonomousHealthAndStatus() as unknown as {
      group1Summary?: {
        activeCount: number;
        totalCount: number;
        zeroLiveExecutionEmp005: boolean;
        statuses: Record<string, string>;
      };
    };
    expect(health.group1Summary).toBeTruthy();
    expect(health.group1Summary?.totalCount).toBe(10);
    expect(health.group1Summary?.zeroLiveExecutionEmp005).toBe(true);
    for (const id of GROUP1_IDS) {
      expect(health.group1Summary?.statuses[id]).toBe('ACTIVE');
    }

    // Verify EMP-003 has real computed zone telemetry, NOT static placeholder text
    const emp3Row = db.prepare(`SELECT last_task FROM agents WHERE id = 'EMP-003'`).get() as { last_task: string };
    expect(emp3Row.last_task).toContain('مناطق M15 المكتشفة');
    expect(emp3Row.last_task).not.toBe('مستويات السيولة والدعوم والمقاومات على H1/H4/M15');

    // Verify Group 2 identities & hierarchy remain completely untouched
    const group2After = db
      .prepare(`SELECT id, tier, supervisor_id FROM agents WHERE id LIKE 'EMP-%' ORDER BY id ASC`)
      .all() as Array<{ id: string; tier: string; supervisor_id: string }>;
    expect(group2After).toEqual(group2Before);
    for (const id of GROUP2_IDS) {
      const exists = group2After.some((r) => r.id === id);
      expect(exists).toBe(true);
    }
  });

  it('strictly blocks EMP-005 live trade execution with 403 EMP005_NO_LIVE_TRADING_AUTHORITY', async () => {
    const app = express();
    app.use(express.json());
    registerEmp005Routes(app);

    const existingUser = db
      .prepare(`SELECT id, email, full_name, role_id, status FROM users ORDER BY created_at ASC LIMIT 1`)
      .get() as { id: string; email: string; full_name: string; role_id: string; status: string } | undefined;

    const testUser =
      existingUser ??
      (() => {
        const nowIso = new Date().toISOString();
        const roleRow = db.prepare(`SELECT id FROM roles LIMIT 1`).get() as { id: string } | undefined;
        const roleId = roleRow?.id ?? 'CEO';
        const u = {
          id: 'USR-G1-TEST',
          email: 'g1test@example.local',
          full_name: 'Group1 Test User',
          role_id: roleId,
          status: 'ACTIVE',
        };
        db.prepare(
          `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
           VALUES (?, ?, ?, 'hash_placeholder', ?, 'ACTIVE', ?)`
        ).run(u.id, u.email, u.full_name, u.role_id, nowIso);
        return u;
      })();

    const token = signSessionToken(testUser);

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/api/emp005/execute-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lots: 0.01 }),
      });
      expect(resp.status).toBe(403);
      const body = (await resp.json()) as { error_code?: string };
      expect(body.error_code).toBe('EMP005_NO_LIVE_TRADING_AUTHORITY');
    } finally {
      server.close();
      if (!existingUser) {
        db.prepare(`DELETE FROM users WHERE id = 'USR-G1-TEST'`).run();
      }
    }
  });
});
