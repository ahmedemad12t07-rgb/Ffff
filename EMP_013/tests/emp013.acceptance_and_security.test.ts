import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../server/db.ts';
import { signSessionToken } from '../../server/auth.ts';
import { OFFICIAL_12_REPORTS } from '../config/constants.ts';
import { hmacSha256Hex } from '../utils/decimal.ts';
import { registerEmp013Routes } from '../server/api/registerEmp013Routes.ts';
import { executeEmp013AcceptanceSuite } from '../services/acceptanceSuite.ts';
import { verifyEmp013AuditChain, verifyEvidenceChain } from '../repositories/sqliteEmp013Repo.ts';

function startTestServer() {
  initDatabase();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  registerEmp013Routes(app);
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

describe('EMP-013 TITAN EXECUTION INTEGRITY MONITOR – 35 Acceptance Tests, Security & Concurrency', () => {
  let srv: { baseUrl: string; close: () => Promise<void> };
  let monitorToken: string;
  let auditorToken: string;
  let ceoToken: string;
  let viewerToken: string;
  let prevHmacSecret: string | undefined;

  beforeAll(async () => {
    prevHmacSecret = process.env.EMP013_MT5_BRIDGE_HMAC_SECRET;
    process.env.EMP013_MT5_BRIDGE_HMAC_SECRET = 'test_emp013_bridge_hmac_secret_key_2026';

    srv = await startTestServer();
    const now = new Date().toISOString();

    const seedRole = (id: string, name: string, rank: number) => {
      db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
        id,
        name,
        name,
        `EMP-013 Test Role ${name}`,
        rank
      );
    };
    seedRole('EMP-013', 'EMP-013', 65);
    seedRole('MGR-004', 'MGR-004', 85);
    seedRole('CEO-001', 'CEO-001', 98);
    seedRole('VIEWER', 'VIEWER', 10);

    const seedUser = (id: string, email: string, name: string, roleId: string) => {
      db.prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
      ).run(id, email, name, 'hashed_test_pw', roleId, now);
    };
    seedUser('EMP013_MON_USR', 'emp013.mon@supremegold.ai', 'EMP-013 Monitor', 'EMP-013');
    seedUser('MGR004_AUD_USR', 'mgr004.aud@supremegold.ai', 'MGR-004 Auditor', 'MGR-004');
    seedUser('CEO001_EXE_USR', 'ceo001.exe@supremegold.ai', 'CEO-001 Executive', 'CEO-001');
    seedUser('VIEWER_USR', 'viewer.emp013@supremegold.ai', 'Read Viewer', 'VIEWER');

    monitorToken = signSessionToken({
      id: 'EMP013_MON_USR',
      email: 'emp013.mon@supremegold.ai',
      full_name: 'EMP-013 Monitor',
      role_id: 'EMP-013',
      status: 'ACTIVE',
    });
    auditorToken = signSessionToken({
      id: 'MGR004_AUD_USR',
      email: 'mgr004.aud@supremegold.ai',
      full_name: 'MGR-004 Auditor',
      role_id: 'MGR-004',
      status: 'ACTIVE',
    });
    ceoToken = signSessionToken({
      id: 'CEO001_EXE_USR',
      email: 'ceo001.exe@supremegold.ai',
      full_name: 'CEO-001 Executive',
      role_id: 'CEO-001',
      status: 'ACTIVE',
    });
    viewerToken = signSessionToken({
      id: 'VIEWER_USR',
      email: 'viewer.emp013@supremegold.ai',
      full_name: 'Read Viewer',
      role_id: 'VIEWER',
      status: 'ACTIVE',
    });

    // Ensure SIMULATION mode is active for deterministic scenario testing (clean isolated DB defaults to PAPER)
    const { listHaltEvents, saveHaltEvent, setOperatingMode } = await import('../repositories/sqliteEmp013Repo.ts');
    setOperatingMode('SIMULATION');
    for (const h of listHaltEvents()) {
      if (['HALT_REQUESTED', 'HALT_ACTIVE', 'HALT_FAILED', 'RESUME_PENDING'].includes(h.state)) {
        saveHaltEvent({ ...h, state: 'RESUMED', updatedAtUtc: now });
      }
    }
  });

  afterAll(async () => {
    if (prevHmacSecret === undefined) delete process.env.EMP013_MT5_BRIDGE_HMAC_SECRET;
    else process.env.EMP013_MT5_BRIDGE_HMAC_SECRET = prevHmacSecret;
    if (srv) await srv.close();
  });

  it('executes all 35 official acceptance tests (TEST-001..TEST-035) with 100% pass rate', async () => {
    const run = await executeEmp013AcceptanceSuite('TEST_RUNNER', 'TEST_ENGINEER');
    expect(run.totalTests).toBe(35);
    expect(run.failedCount).toBe(0);
    expect(run.passedCount).toBe(35);
    expect(run.passRatePct).toBe(100);
  });

  it('enforces 401 unauthenticated, 403 RBAC viewer denial, 403 REAL_TRADING hard block, and 409 unconfigured DEMO guard', async () => {
    const unauth = await fetch(`${srv.baseUrl}/api/v1/emp013/health`);
    expect(unauth.status).toBe(401);

    const viewerSubmit = await fetch(`${srv.baseUrl}/api/v1/emp013/orders/monitor`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'TSK_VIEWER_DENY',
        strategyId: 'STR_1',
        side: 'BUY',
        requestedVolume: 0.1,
        referenceBid: 2650,
        referenceAsk: 2650.3,
        requestedSl: 2640,
        specId: 'SPEC_XAUUSD_CENT_APPROVED',
        idempotencyKey: 'IDEM_VIEWER_DENY',
      }),
    });
    expect(viewerSubmit.status).toBe(403);

    const realTrade = await fetch(`${srv.baseUrl}/api/v1/emp013/execute-real-trade`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(realTrade.status).toBe(403);

    const realMode = await fetch(`${srv.baseUrl}/api/v1/emp013/mode`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'REAL_TRADING' }),
    });
    expect(realMode.status).toBe(403);

    const demoMode = await fetch(`${srv.baseUrl}/api/v1/emp013/mode`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'DEMO' }),
    });
    expect(demoMode.status).toBe(409);
  });

  it('guarantees atomic concurrency idempotency under simultaneous parallel HTTP requests (Promise.all)', async () => {
    const uniq = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const payload = {
      taskId: `TSK_CONC_${uniq}`,
      sourceUnit: 'MGR-002',
      strategyId: 'STRAT_CONC',
      symbol: 'XAUUSD',
      side: 'BUY',
      orderType: 'MARKET',
      requestedVolume: 0.1,
      referenceBid: 2650.0,
      referenceAsk: 2650.3,
      requestedSl: 2640.0,
      requestedTp: 2665.0,
      requireSl: true,
      specId: 'SPEC_XAUUSD_CENT_APPROVED',
      idempotencyKey: `IDEM_CONC_${uniq}`,
      credentialsVerified: true,
      scenario: 'NORMAL_FILL',
    };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${srv.baseUrl}/api/v1/emp013/orders/monitor`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).then((r) => r.json() as Promise<any>)
      )
    );

    const created = responses.filter((r) => r.duplicateBlocked === false);
    const blocked = responses.filter((r) => r.duplicateBlocked === true);
    expect(created.length).toBe(1);
    expect(blocked.length).toBe(4);

    const dbCount = (
      db.prepare(`SELECT COUNT(*) as c FROM emp013_orders WHERE idempotency_key = ?`).get(payload.idempotencyKey) as {
        c: number;
      }
    ).c;
    expect(dbCount).toBe(1);
  });

  it('processes partial fills idempotently, rejects illegal transitions, reconciles 5-way, and enforces HALT separation of duties', async () => {
    const uniq = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const partialRes = await fetch(`${srv.baseUrl}/api/v1/emp013/orders/monitor`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: `TSK_PART_${uniq}`,
        sourceUnit: 'MGR-002',
        strategyId: 'STRAT_PART',
        symbol: 'XAUUSD',
        side: 'BUY',
        orderType: 'MARKET',
        requestedVolume: 0.2,
        referenceBid: 2650.0,
        referenceAsk: 2650.3,
        requestedSl: 2640.0,
        requestedTp: 2665.0,
        requireSl: true,
        specId: 'SPEC_XAUUSD_CENT_APPROVED',
        idempotencyKey: `IDEM_PART_${uniq}`,
        credentialsVerified: true,
        scenario: 'PARTIAL_FILL',
      }),
    }).then((r) => r.json() as Promise<any>);

    const orderId = partialRes.order.orderId;
    expect(partialRes.order.state).toBe('PARTIALLY_FILLED');

    // Attempt illegal transition PARTIALLY_FILLED -> VERIFIED directly (should 400)
    const illegal = await fetch(`${srv.baseUrl}/api/v1/emp013/orders/${orderId}/transition`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ newState: 'VERIFIED', reason: 'Illegal direct skip test' }),
    });
    expect(illegal.status).toBe(400);

    // Complete remainder fill & verify duplicate fill ignored
    const remFillId = `EX_REM_${uniq}`;
    const fill1 = await fetch(`${srv.baseUrl}/api/v1/emp013/orders/${orderId}/fills`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executionId: remFillId,
        fillVolume: 0.1,
        fillPrice: 2650.5,
        fillTimestampUtc: new Date().toISOString(),
        brokerReference: `REF_${remFillId}`,
        commission: 0.3,
        swap: 0,
        evidenceReference: 'COMPLETION_FILL',
      }),
    }).then((r) => r.json() as Promise<any>);
    expect(fill1.inserted).toBe(true);
    expect(fill1.order.state).toBe('FILLED');

    const dupFill = await fetch(`${srv.baseUrl}/api/v1/emp013/orders/${orderId}/fills`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        executionId: remFillId,
        fillVolume: 0.1,
        fillPrice: 2650.5,
        fillTimestampUtc: new Date().toISOString(),
        brokerReference: `REF_${remFillId}`,
        commission: 0.3,
        swap: 0,
        evidenceReference: 'DUPLICATE_FILL',
      }),
    }).then((r) => r.json() as Promise<any>);
    expect(dupFill.duplicateFillIgnored).toBe(true);

    // Trigger HALT by monitor -> try self-resume (403) -> auditor review -> CEO resume (200)
    const reqHalt = await fetch(`${srv.baseUrl}/api/v1/emp013/halt/request`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'BROKER_STATE_MISMATCH', note: 'Monitor requests halt' }),
    });
    expect(reqHalt.status).toBe(200);

    const applyHalt = await fetch(`${srv.baseUrl}/api/v1/emp013/halt/apply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'BROKER_STATE_MISMATCH', note: 'Apply halt', externalGatewayConfirmed: true }),
    });
    expect(applyHalt.status).toBe(200);

    // While halted, order submission must fail 409
    const blockedWhileHalted = await fetch(`${srv.baseUrl}/api/v1/emp013/orders/monitor`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: `TSK_HALTD_${uniq}`,
        strategyId: 'STRAT',
        side: 'BUY',
        requestedVolume: 0.1,
        referenceBid: 2650,
        referenceAsk: 2650.3,
        requestedSl: 2640,
        specId: 'SPEC_XAUUSD_CENT_APPROVED',
        idempotencyKey: `IDEM_HALTD_${uniq}`,
      }),
    });
    expect(blockedWhileHalted.status).toBe(409);

    const selfResume = await fetch(`${srv.baseUrl}/api/v1/emp013/halt/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'BROKER_STATE_MISMATCH', note: 'Illegal self resume' }),
    });
    expect(selfResume.status).toBe(403);

    const audReview = await fetch(`${srv.baseUrl}/api/v1/emp013/halt/review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auditorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'BROKER_STATE_MISMATCH', note: 'MGR-004 cleared halt' }),
    });
    expect(audReview.status).toBe(200);

    const ceoResume = await fetch(`${srv.baseUrl}/api/v1/emp013/halt/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'BROKER_STATE_MISMATCH', note: 'CEO-001 resumed after review' }),
    });
    expect(ceoResume.status).toBe(200);
  });

  it('verifies HMAC bridge webhooks, blocks replay nonces, generates all 12 reports, and protects append-only triggers', async () => {
    const nonce = `NONCE_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const timestampMs = Date.now();
    const payload = { note: 'MT5 heartbeat ok', status: 'CONNECTED' };
    const canonical = `${timestampMs}:${nonce}:HEARTBEAT:${JSON.stringify(payload)}`;
    const signatureHex = hmacSha256Hex(process.env.EMP013_MT5_BRIDGE_HMAC_SECRET!, canonical);

    const okWebhook = await fetch(`${srv.baseUrl}/api/v1/emp013/bridge/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce, timestampMs, signatureHex, eventType: 'HEARTBEAT', payload }),
    });
    expect(okWebhook.status).toBe(200);

    const replayWebhook = await fetch(`${srv.baseUrl}/api/v1/emp013/bridge/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce, timestampMs, signatureHex, eventType: 'HEARTBEAT', payload }),
    });
    expect(replayWebhook.status).toBe(401);

    // Generate all 12 official reports
    for (const reportType of OFFICIAL_12_REPORTS) {
      const repRes = await fetch(`${srv.baseUrl}/api/v1/emp013/reports/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${monitorToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportType }),
      });
      expect(repRes.status).toBe(201);
      const repJson = (await repRes.json()) as any;
      expect(repJson.report.reportHash).toHaveLength(64);
    }

    // Verify hash chains & SQLite BEFORE UPDATE / BEFORE DELETE triggers
    expect(verifyEvidenceChain().valid).toBe(true);
    expect(verifyEmp013AuditChain().valid).toBe(true);
    expect(() => db.prepare(`DELETE FROM emp013_evidence_records WHERE sequence_no = 1`).run()).toThrow(
      /ERR_IMMUTABLE_EVIDENCE_DELETE_FORBIDDEN/
    );
    expect(() => db.prepare(`UPDATE emp013_audit_logs SET action = 'TAMPERED' WHERE sequence_no = 1`).run()).toThrow(
      /ERR_IMMUTABLE_AUDIT_UPDATE_FORBIDDEN/
    );
  });
});
