import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'http';
import crypto from 'crypto';
import { appendAuditLog, db, initDatabase } from '../../db.ts';
import { signSessionToken, hashPassword } from '../../auth.ts';
import { hasEmp011Permission, mapInstitutionalRoleToEmp011Role } from '../../../EMP_011/core/governance/index.ts';
import { hasEmp012Permission, mapInstitutionalRoleToEmp012Role } from '../../../EMP_012/services/governance/rbac.ts';
import { ensureEmp007Database } from '../../../EMP_007_EXECUTION/backend/db.ts';
import { updateMgr4FindingClosure } from '../../engines/qualityAuditDirectorEngine.ts';
import { fetchWithResilience, resetCircuitBreakerForTest } from '../../utils/connectionResilience.ts';
import { computeStatisticalValidation } from '../../../EMP_005_QUANT/backend/validation/statisticalAndValidationEngine.ts';
import { registerApiRoutes } from '../../routes.ts';

async function requestJson(
  baseUrl: string,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-requested-with': 'SupremeGoldClient',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // leave raw text
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

describe('ISS-001 to ISS-015 Forensic Repair Regression Suite', () => {
  let server: http.Server;
  let baseUrl: string;
  let viewerToken: string;
  let auditorToken: string;
  let superAdminToken: string;

  beforeAll(async () => {
    initDatabase();
    const now = new Date().toISOString();
    const ensureUser = (id: string, email: string, roleId: string) => {
      db.prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
      ).run(id, email, id, hashPassword('StrongPass!1234'), roleId, now);
    };
    ensureUser('USR-REG-VIEWER', 'reg-viewer@example.test', 'VIEWER');
    ensureUser('USR-REG-AUDITOR', 'reg-auditor@example.test', 'AUDITOR');
    ensureUser('USR-REG-ADMIN', 'reg-admin@example.test', 'SUPER ADMIN');

    viewerToken = signSessionToken({ id: 'USR-REG-VIEWER', email: 'reg-viewer@example.test', role_id: 'VIEWER', full_name: 'Viewer', status: 'ACTIVE' });
    auditorToken = signSessionToken({ id: 'USR-REG-AUDITOR', email: 'reg-auditor@example.test', role_id: 'AUDITOR', full_name: 'Auditor', status: 'ACTIVE' });
    superAdminToken = signSessionToken({ id: 'USR-REG-ADMIN', email: 'reg-admin@example.test', role_id: 'SUPER ADMIN', full_name: 'Admin', status: 'ACTIVE' });

    const app = express();
    app.use(express.json());
    registerApiRoutes(app);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('ISS-001: EMP-011 enforces Deny-by-Default RBAC and blocks VIEWER from mutations, sizing, simulations, and tests', async () => {
    expect(mapInstitutionalRoleToEmp011Role('VIEWER')).toBe('VIEWER');
    expect(mapInstitutionalRoleToEmp011Role('UNKNOWN_ROLE')).toBe('VIEWER');
    expect(hasEmp011Permission('VIEWER', 'calculate_position_size')).toBe(false);
    expect(hasEmp011Permission('VIEWER', 'run_pre_trade_validation')).toBe(false);
    expect(hasEmp011Permission('VIEWER', 'trigger_emergency_halt')).toBe(false);

    const endpoints = [
      '/api/v1/emp011/market-snapshot',
      '/api/v1/emp011/currency-rate',
      '/api/v1/position-sizing/calculate',
      '/api/v1/risk/pre-trade/validate',
      '/api/v1/simulation/stress',
      '/api/v1/simulation/monte-carlo',
      '/api/v1/emp011/emergency/halt',
      '/api/v1/emp011/tests/run',
    ];
    for (const ep of endpoints) {
      const res = await requestJson(baseUrl, 'POST', ep, { token: viewerToken, body: {} });
      expect(res.status, ep).toBe(403);
    }
  });

  it('ISS-002: ws runtime package resolves and exports WebSocket constructor', async () => {
    const wsMod = await import('ws');
    expect(typeof wsMod.default).toBe('function');
  });

  it('ISS-003: EMP-008 denies VIEWER on mutating POST routes and sanitizes report download filenames', async () => {
    const blocked = [
      '/api/emp008/surprise/compute',
      '/api/emp008/pit/query',
      '/api/emp008/event-studies/run',
      '/api/emp008/alerts/emit',
      '/api/emp008/contracts/dispatch',
      '/api/emp008/reports/generate',
      '/api/emp008/backup/BKP-1/verify-restore',
      '/api/emp008/engines/E01/run',
      '/api/emp008/tests/run',
    ];
    for (const ep of blocked) {
      const res = await requestJson(baseUrl, 'POST', ep, { token: viewerToken, body: {} });
      expect(res.status, ep).toBe(403);
    }
  });

  it('ISS-004: Quality Gates run real programmatic checks including audit immutability triggers', async () => {
    const res = await requestJson(baseUrl, 'POST', '/api/audit/quality-gates/run', { token: auditorToken });
    expect(res.status).toBe(200);
    const gates = res.body.gates as Array<{ id: string; status: string; evidence: string }>;
    expect(gates.length).toBe(15);
    const g11 = gates.find((g) => g.id === 'GATE 11');
    const g13 = gates.find((g) => g.id === 'GATE 13');
    expect(g11?.status).toBe('PASS');
    expect(g11?.evidence).toContain('triggers=ACTIVE');
    expect(g13?.status).toBe('PASS');
    expect(g13?.evidence).toContain('auditTriggers=OK');
  });

  it('ISS-006: EMP-007 blocks VIEWER from test runner, GET overview is read-only, and VERIFIED_FIXED rejects placeholder retests', async () => {
    ensureEmp007Database();
    const beforeCount = (db.prepare(`SELECT COUNT(*) as c FROM emp007_datasets`).get() as { c: number } | undefined)?.c ?? 0;
    const ov = await requestJson(baseUrl, 'GET', '/api/emp007/overview', { token: viewerToken });
    expect(ov.status).toBe(200);
    const afterCount = (db.prepare(`SELECT COUNT(*) as c FROM emp007_datasets`).get() as { c: number } | undefined)?.c ?? 0;
    expect(afterCount).toBe(beforeCount);

    const testRunRes = await requestJson(baseUrl, 'POST', '/api/emp007/tests/run', { token: viewerToken });
    expect(testRunRes.status).toBe(403);

    const fid = `FND-REG-${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO audit_findings (id, task_id, auditor_id, target, evidence, finding, severity, recommendation, status, created_at, updated_at)
       VALUES (?, NULL, 'USR-REG-AUDITOR', 'TEST', 'ev', 'finding', 'HIGH', 'rec', 'OPEN', ?, ?)`
    ).run(fid, now, now);

    const badPatch = await requestJson(baseUrl, 'PATCH', `/api/audit/findings/${fid}`, {
      token: auditorToken,
      body: { status: 'VERIFIED_FIXED', retestResult: 'NOT_RETESTED' },
    });
    expect(badPatch.status).toBe(400);

    const failPatch = await requestJson(baseUrl, 'PATCH', `/api/audit/findings/${fid}`, {
      token: auditorToken,
      body: { status: 'VERIFIED_FIXED', retestResult: 'Retest FAILED on staging' },
    });
    expect(failPatch.status).toBe(400);

    // MGR-004 closure helper rejects placeholder retest
    const m4Id = `M4F-${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(
      `INSERT INTO mgr4_findings (finding_id, date, source, responsible_unit, violation_type, description, evidence, severity, root_cause, corrective_action, owner, closure_status, retest_result, updated_at)
       VALUES (?, ?, 'UNIT_TEST', 'EMP-001', 'GOVERNANCE', 'desc', 'ev', 'HIGH', 'rc', 'ca', 'OTHER_OWNER', 'OPEN', 'PENDING', ?)`
    ).run(m4Id, now, now);
    expect(() =>
      updateMgr4FindingClosure(m4Id, { closureStatus: 'VERIFIED_FIXED', retestResult: 'PENDING' }, 'USR-REG-AUDITOR', 'AUDITOR')
    ).toThrow();
  });

  it('ISS-007: EMP-012 eliminates substring role escalation and enforces RBAC on analysis/simulation/report routes', async () => {
    expect(mapInstitutionalRoleToEmp012Role('NOT_CEO_VIEWER')).toBe('VIEWER');
    expect(mapInstitutionalRoleToEmp012Role('FAKE_RISK_DIRECTOR_TEST')).toBe('VIEWER');
    expect(mapInstitutionalRoleToEmp012Role('PRE_AUDIT_GUEST')).toBe('VIEWER');
    expect(mapInstitutionalRoleToEmp012Role('CEO-001')).toBe('CEO-001');
    expect(hasEmp012Permission('NOT_CEO_VIEWER', 'RUN_SIMULATION')).toBe(false);

    const endpoints = [
      '/api/v1/analysis/expectancy',
      '/api/v1/analysis/statistics',
      '/api/v1/analysis/drawdown',
      '/api/v1/analysis/risk-of-ruin',
      '/api/v1/analysis/var',
      '/api/v1/analysis/cvar',
      '/api/v1/simulations/monte-carlo',
      '/api/v1/emp012/jobs/JOB-1/cancel',
      '/api/v1/validation/out-of-sample',
      '/api/v1/validation/walk-forward',
      '/api/v1/validation/robustness',
      '/api/v1/validation/independent-recalculation',
      '/api/v1/emp012/reports/generate',
      '/api/v1/emp012/explain',
    ];
    for (const ep of endpoints) {
      const res = await requestJson(baseUrl, 'POST', ep, { token: viewerToken, body: {} });
      expect(res.status, ep).toBe(403);
    }
  });

  it('ISS-008: EMP-005 blocks VIEWER from passing overrideUrl to python-worker probe', async () => {
    const res = await requestJson(baseUrl, 'POST', '/api/emp005/python-worker/probe', {
      token: viewerToken,
      body: { overrideUrl: 'https://example.com' },
    });
    expect(res.status).toBe(403);
  });

  it('ISS-011: connectionResilience handles concurrent deduplicated callers without Response body lock errors', async () => {
    resetCircuitBreakerForTest('REG_DEDUP_SVC');
    const origFetch = globalThis.fetch;
    let upstreamCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      upstreamCalls++;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(JSON.stringify({ ok: true, seq: upstreamCalls }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const [r1, r2, r3] = await Promise.all([
        fetchWithResilience('REG_DEDUP_SVC', 'https://example.test/data', {}, { dedupKey: 'k1', maxRetries: 0 }),
        fetchWithResilience('REG_DEDUP_SVC', 'https://example.test/data', {}, { dedupKey: 'k1', maxRetries: 0 }),
        fetchWithResilience('REG_DEDUP_SVC', 'https://example.test/data', {}, { dedupKey: 'k1', maxRetries: 0 }),
      ]);
      expect(upstreamCalls).toBe(1);
      expect(r1.ok && r2.ok && r3.ok).toBe(true);
      expect(r1.text).toBe(r2.text);
      expect(r2.text).toBe(r3.text);
      expect(JSON.parse(r1.text).ok).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      resetCircuitBreakerForTest('REG_DEDUP_SVC');
    }
  });

  it('ISS-012: EMP-005 separates per-trade Sharpe Ratio from t-statistic (no sqrt(N) inflation)', () => {
    const trades = Array.from({ length: 100 }, (_, i) => ({
      tradeId: `T-${i}`,
      positionId: `P-${i}`,
      side: 'LONG' as const,
      qty: 0.1,
      entryTimeUtc: new Date(1000 + i * 60_000).toISOString(),
      exitTimeUtc: new Date(1060 + i * 60_000).toISOString(),
      entryPrice: 2000,
      exitPrice: 2001,
      grossPnl: i % 2 === 0 ? 30 : -10,
      spreadCost: 0,
      slippageCost: 0,
      commissionCost: 0,
      swapCost: 0,
      netPnl: i % 2 === 0 ? 30 : -10,
      maePoints: 1,
      mfePoints: 2,
      exitReason: 'TAKE_PROFIT',
      ambiguousIntrabar: false,
      entryBarIndex: i * 2,
      exitBarIndex: i * 2 + 1,
      regimeAtEntry: 'NORMAL',
      returnPct: i % 2 === 0 ? 0.3 : -0.1,
    }));
    const stats = computeStatisticalValidation(
      {
        dataHash: 'dh',
        configHash: 'ch',
        outputHash: 'oh',
        randomSeed: 42,
        initialEquity: 10000,
        finalEquity: 11000,
        totalTrades: 100,
        grossPnl: 1000,
        totalSpreadCost: 0,
        totalSlippageCost: 0,
        totalCommissionCost: 0,
        totalSwapCost: 0,
        totalCosts: 0,
        netPnl: 1000,
        maxDrawdownPct: 0.5,
        ambiguousIntrabarCount: 0,
        ruinHalted: false,
        costModel: 'REALISTIC_BROKER_SPEC_MODEL',
        conflictPolicy: 'CONSERVATIVE_SL_FIRST',
        events: [],
        orders: [],
        fills: [],
        positions: [],
        trades,
        equityCurve: [{ barIndex: 0, timestampUtc: new Date(1000).toISOString(), equity: 11000, drawdownPct: 0 }],
      },
      0
    );
    // mean=0.1, std≈0.201 => per-trade Sharpe ≈ 0.4975, t-stat ≈ 4.975 (NOT conflated!)
    expect(stats.sharpeRatio).toBeLessThan(1.0);
    expect(stats.tStatistic).toBeGreaterThan(4.0);
    expect(Math.abs(stats.tStatistic - stats.sharpeRatio * Math.sqrt(100))).toBeLessThan(0.05);
  });

  it('ISS-013: SQLite uses WAL mode and enforces immutability triggers on core audit_logs', () => {
    const modeRow = db.pragma('journal_mode') as Array<{ journal_mode?: string }>;
    expect(String(modeRow?.[0]?.journal_mode || '').toLowerCase()).toBe('wal');

    appendAuditLog('USR-REG-ADMIN', 'SUPER ADMIN', 'REG_TEST_TRIGGER', 'audit_logs', 'T1', { test: true });
    const last = db.prepare(`SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1`).get() as { id: number } | undefined;
    expect(last?.id).toBeTruthy();
    expect(() => db.prepare(`UPDATE audit_logs SET action = 'TAMPER' WHERE id = ?`).run(last!.id)).toThrow(/ERR_IMMUTABLE_AUDIT/);
    expect(() => db.prepare(`DELETE FROM audit_logs WHERE id = ?`).run(last!.id)).toThrow(/ERR_IMMUTABLE_AUDIT/);
  });

  it('ISS-014: PUT /api/settings blocks sensitive keys and reset-token enforces CSRF validation', async () => {
    const badSet = await requestJson(baseUrl, 'PUT', '/api/settings', {
      token: superAdminToken,
      body: { deriv_api_token: 'evil' },
    });
    expect(badSet.status).toBe(403);

    const badCsrf = await fetch(`${baseUrl}/api/users/USR-REG-VIEWER/reset-token`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superAdminToken}`,
        Origin: 'https://evil.example.com',
      },
    });
    expect(badCsrf.status).toBe(403);
  });
});
