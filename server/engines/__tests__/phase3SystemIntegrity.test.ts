import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, signSessionToken } from '../../auth.ts';
import { db, initDatabase } from '../../db.ts';
import { registerApiRoutes } from '../../routes.ts';
import { mt5BridgeEngine } from '../mt5BridgeEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import { runMasterAutonomousCycle } from '../autonomousLoopEngine.ts';
import { Mt5DemoAdapter } from '../../../EMP_013/adapters/mt5DemoAdapter.ts';

function ensureTestUsers() {
  const now = new Date().toISOString();
  const pwHash = hashPassword('Phase3-Test-Only-Password-2026!');
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES (?, ?, ?, ?, 'VIEWER', 'ACTIVE', ?)`
  ).run('USR-PH3-VIEWER', 'ph3-viewer@test.local', 'Phase 3 Viewer', pwHash, now);
  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES (?, ?, ?, ?, 'SUPER ADMIN', 'ACTIVE', ?)`
  ).run('USR-PH3-ADMIN', 'ph3-admin@test.local', 'Phase 3 Admin', pwHash, now);
}

describe('Phase 3 Full-Institution Integrity, 20-Mind Orchestration, Security & Truthfulness', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initDatabase() never coerces IDLE agents to ACTIVE and preserves existing last_updated timestamps', () => {
    const targetIds = ['EMP-005', 'EMP-007', 'EMP-010', 'EMP-012'] as const;
    const prevRows = db
      .prepare(`SELECT id, status, last_task, last_updated FROM agents WHERE id IN ('EMP-005','EMP-007','EMP-010','EMP-012')`)
      .all() as Array<{ id: string; status: string; last_task: string; last_updated: string }>;

    const frozenTs = '2026-01-02T03:04:05.000Z';
    try {
      for (const id of targetIds) {
        db.prepare(`UPDATE agents SET status = 'IDLE', last_task = 'PRE_INIT_TRUTHFUL_IDLE', last_updated = ? WHERE id = ?`).run(
          frozenTs,
          id
        );
      }

      initDatabase();

      const afterRows = db
        .prepare(`SELECT id, status, last_task, last_updated FROM agents WHERE id IN ('EMP-005','EMP-007','EMP-010','EMP-012')`)
        .all() as Array<{ id: string; status: string; last_task: string; last_updated: string }>;

      for (const row of afterRows) {
        expect(row.status).toBe('IDLE');
        expect(row.last_task).toBe('PRE_INIT_TRUTHFUL_IDLE');
        expect(row.last_updated).toBe(frozenTs);
      }
    } finally {
      const restore = db.prepare(`UPDATE agents SET status = ?, last_task = ?, last_updated = ? WHERE id = ?`);
      for (const prev of prevRows) {
        restore.run(prev.status, prev.last_task, prev.last_updated, prev.id);
      }
    }
  });

  it('blocks private/loopback/IPv6 link-local SSRF URLs in Mt5BridgeEngine and EMP-013 Mt5DemoAdapter unless explicitly allowlisted', () => {
    const prevAllow = process.env.MT5_BRIDGE_ALLOWED_HOSTS;
    const prevEmp13Url = process.env.MT5_BRIDGE_URL;
    try {
      delete process.env.MT5_BRIDGE_ALLOWED_HOSTS;

      for (const badUrl of [
        'http://127.0.0.1:8080/bridge',
        'http://localhost:9000',
        'http://10.0.0.5:3000',
        'http://192.168.1.50:5000',
        'http://172.16.5.4:8000',
        'http://[::1]:8080',
        'http://169.254.169.254/latest/meta-data',
      ]) {
        expect(() => mt5BridgeEngine.sanitizeUrl(badUrl)).toThrow(/SSRF_BLOCKED/);
      }

      // Public HTTPS bridge remains valid
      expect(mt5BridgeEngine.sanitizeUrl('https://mt5-bridge.institution.example/api')).toBe(
        'https://mt5-bridge.institution.example/api'
      );

      // EMP-013 Mt5DemoAdapter rejects loopback/private hosts too
      process.env.MT5_BRIDGE_URL = 'http://127.0.0.1:9999';
      const adapter = new Mt5DemoAdapter();
      return adapter.probeBridgeHealth().then((health) => {
        expect(health.brokerStatus).toBe('DISCONNECTED');
        expect(health.detail).toContain('SSRF_BLOCKED');
      });
    } finally {
      if (prevAllow === undefined) delete process.env.MT5_BRIDGE_ALLOWED_HOSTS;
      else process.env.MT5_BRIDGE_ALLOWED_HOSTS = prevAllow;
      if (prevEmp13Url === undefined) delete process.env.MT5_BRIDGE_URL;
      else process.env.MT5_BRIDGE_URL = prevEmp13Url;
    }
  });

  it('enforces RBAC (blocks VIEWER on mutating endpoints), auth rate-limiting (429), and standardized /api/v1/emp011/health', async () => {
    ensureTestUsers();

    const app = express();
    app.use(express.json());
    registerApiRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const viewerToken = signSessionToken({
        id: 'USR-PH3-VIEWER',
        email: 'ph3-viewer@test.local',
        full_name: 'Phase 3 Viewer',
        role_id: 'VIEWER',
        status: 'ACTIVE',
      });
      const adminToken = signSessionToken({
        id: 'USR-PH3-ADMIN',
        email: 'ph3-admin@test.local',
        full_name: 'Phase 3 Admin',
        role_id: 'SUPER ADMIN',
        status: 'ACTIVE',
      });

      // 1. Standardized EMP-011 health alias requires auth (401 unauth, 200 auth)
      const unauthHealth = await fetch(`${baseUrl}/api/v1/emp011/health`);
      expect(unauthHealth.status).toBe(401);

      const authHealth = await fetch(`${baseUrl}/api/v1/emp011/health`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(authHealth.status).toBe(200);
      const healthBody = (await authHealth.json()) as { employee: { employeeId: string }; sqlitePersistence: string };
      expect(healthBody.employee.employeeId).toBe('EMP-011');
      expect(healthBody.sqlitePersistence).toBe('ACTIVE');

      // 2. VIEWER blocked (403) from mutating / running quality gates / capabilities / EMP-003 settings
      const oppRes = await fetch(`${baseUrl}/api/opportunities/OPP-NONE/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'REJECTED' }),
      });
      expect(oppRes.status).toBe(403);

      const gatesRes = await fetch(`${baseUrl}/api/audit/quality-gates/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewerToken}` },
      });
      expect(gatesRes.status).toBe(403);

      const capRes = await fetch(`${baseUrl}/api/v1/capabilities/CAP-01/approve`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'APPROVED' }),
      });
      expect(capRes.status).toBe(403);

      const setRes = await fetch(`${baseUrl}/api/v1/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pipelinePaused: true }),
      });
      expect(setRes.status).toBe(403);

      // 3. Auth login rate limiting triggers 429 after 15 failed attempts for the same target
      let got429 = false;
      for (let i = 0; i < 17; i++) {
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'ph3-ratelimit-probe@test.local', password: 'WrongPassword123' }),
        });
        if (loginRes.status === 429) {
          got429 = true;
          const body = (await loginRes.json()) as { error_code: string };
          expect(body.error_code).toBe('AUTH_RATE_LIMITED');
          break;
        }
      }
      expect(got429).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('executes a full integrated 20-mind cycle preserving zeroLiveExecution=true for EMP-005 and recording all 20 agents cleanly', async () => {
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue({
      symbol: 'XAUUSD',
      bid: 2742.1,
      ask: 2742.5,
      mid: 2742.3,
      spread: 0.4,
      last: 2742.3,
      open: 2739.0,
      high: 2744.0,
      low: 2738.5,
      previousClose: 2739.0,
      change: 3.3,
      changePct: 0.12,
      timestamp: new Date().toISOString(),
      latencyMs: 22,
      dataSource: 'Deriv WS (frxXAUUSD)',
      keySource: 'PUBLIC_WS',
      cached: false,
      isLive: true,
    });

    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockImplementation(async (tf = 'M15') => ({
      connected: true,
      timeframe: tf,
      candlesImported: 60,
      latestPrice: 2742.3,
      changePct: 0.12,
      latencyMs: 25,
      dataSource: 'Deriv WS (frxXAUUSD)',
      keySource: 'PUBLIC_WS',
    }));

    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
      db.prepare(`SELECT * FROM connectivity_checks`).all() as any
    );

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.status).not.toBe('FAILED');

    const agentRows = db.prepare(`SELECT id, status, last_task FROM agents ORDER BY id ASC`).all() as Array<{
      id: string;
      status: string;
      last_task: string;
    }>;
    expect(agentRows).toHaveLength(20);

    const syncRow = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'LAST_FULL_APP_SYNC_JSON'`)
      .get() as { value_json?: string } | undefined;
    expect(syncRow?.value_json).toBeTruthy();

    const parsedSync = JSON.parse(syncRow!.value_json!) as {
      group1Summary?: { statuses?: Record<string, string>; zeroLiveExecutionEmp005?: boolean };
      group2Summary?: { statuses?: Record<string, string>; zeroLiveExecution?: boolean };
    };
    expect(parsedSync.group1Summary?.zeroLiveExecutionEmp005).toBe(true);
    expect(parsedSync.group2Summary?.zeroLiveExecution).toBe(true);
    expect(Object.keys(parsedSync.group1Summary?.statuses || {})).toHaveLength(10);
    expect(Object.keys(parsedSync.group2Summary?.statuses || {})).toHaveLength(10);
  });
});
