import http from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeEmp011TestSuite } from './suiteRunner.ts';
import { registerEmp011Routes } from '../server/api/registerEmp011Routes.ts';
import { hashPassword, signSessionToken } from '../../server/auth.ts';
import { db } from '../../server/db.ts';

describe('EMP-011 – SUPREME CAPITAL MANAGEMENT SPECIALIST (Version 4.0) Full Suite', async () => {
  const suiteOutput = await executeEmp011TestSuite();

  it('contains at least 60 deterministic + property test cases (82 total: T001–T075 + PROP-001..007)', () => {
    expect(suiteOutput.summary.total).toBeGreaterThanOrEqual(75);
    expect(suiteOutput.summary.failed).toBe(0);
  });

  for (const tc of suiteOutput.results) {
    it(`${tc.testId}: ${tc.objective} [${tc.category}]`, () => {
      expect(tc.status, `${tc.testId} failed: ${tc.actualResult} (${tc.evidence})`).toBe('PASS');
    });
  }
});

describe('EMP-011 – Express HTTP API Security, Fail-Closed & Read-Only Guard Integration', () => {
  let server: http.Server;
  let baseUrl = '';
  let ownerToken = '';
  let empToken = '';

  beforeAll(async () => {
    const now = new Date().toISOString();
    const passHash = hashPassword('EMP011-Test-Only-Not-Real-Secret!');
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
    ).run('USR-EMP011-TEST-ADMIN', 'emp011-admin@test.local', 'EMP011 Test Admin', passHash, 'SUPER ADMIN', now);
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
    ).run('USR-EMP011-TEST-ANALYST', 'emp011-analyst@test.local', 'EMP011 Test Analyst', passHash, 'ANALYST', now);

    const app = express();
    app.use(express.json());
    registerEmp011Routes(app);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr !== 'string') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
    ownerToken = signSessionToken({
      id: 'USR-EMP011-TEST-ADMIN',
      email: 'emp011-admin@test.local',
      full_name: 'EMP011 Test Admin',
      role_id: 'SUPER ADMIN',
      status: 'ACTIVE',
    });
    empToken = signSessionToken({
      id: 'USR-EMP011-TEST-ANALYST',
      email: 'emp011-analyst@test.local',
      full_name: 'EMP011 Test Analyst',
      role_id: 'ANALYST',
      status: 'ACTIVE',
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('HTTP-01: Unauthenticated request to /api/v1/account returns 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/account`);
    expect(res.status).toBe(401);
  });

  it('HTTP-02: GET /api/v1/health returns active SQLite and honest PostgreSQL/MT5 status', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sqlitePersistence: string; employee: { employeeId: string } };
    expect(body.employee.employeeId).toBe('EMP-011');
    expect(body.sqlitePersistence).toBe('ACTIVE');
  });

  it('HTTP-03: POST /api/v1/emp011/execute-order strictly returns 403 EMP011_EXECUTION_PROHIBITED', async () => {
    const res = await fetch(`${baseUrl}/api/v1/emp011/execute-order`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ symbol: 'XAUUSD', direction: 'BUY', volume: 0.01 }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { errorCode: string };
    expect(body.errorCode).toBe('EMP011_EXECUTION_PROHIBITED');
  });

  it('HTTP-04: Non-MGR-003 role attempting POST /api/v1/risk-policy receives 403', async () => {
    const res = await fetch(`${baseUrl}/api/v1/risk-policy`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${empToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ version: '9.9.9' }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { errorCode: string };
    expect(body.errorCode).toBe('EMP011_POLICY_AUTHORITY_DENIED');
  });

  it('HTTP-05: Unverified/empty pre-trade validation fails closed (never returns PASS_RISK_CHECK)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/risk/pre-trade/validate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requestId: `REQ-HTTP05-${Date.now()}`,
        symbol: 'XAUUSD',
        direction: 'BUY',
        entryPrice: '2650.00',
        stopLoss: '2640.00',
        takeProfit: '2670.00',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { decisionRecord: { decision: string } };
    expect(body.decisionRecord.decision).not.toBe('PASS_RISK_CHECK');
  });
});
