import http from 'node:http';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../server/db.ts';
import { signSessionToken } from '../../server/auth.ts';
import { registerEmp012Routes } from '../services/api/registerEmp012Routes.ts';
import {
  appendEmp012AuditEvent,
  verifyEmp012AuditChain,
} from '../database/repositories/sqliteEmp012Repo.ts';
import { buildXauusdCentSpec, previewAndValidateDataset } from '../services/ingestion/index.ts';

function startTestServer() {
  initDatabase();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  registerEmp012Routes(app);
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

describe('EMP-012 Ingestion Integrity, Security RBAC, Audit Chain & HTTP API', () => {
  it('blocks unverified XAUUSD Cent specs (never infers cent conversion from label)', () => {
    const unverifiedCent = buildXauusdCentSpec({
      brokerName: 'Unknown Broker',
      accountType: 'CENT',
      accountCurrency: 'USC',
      contractSizeOz: 1,
      tickSize: 0.01,
      tickValueAccount: 1,
      pipSize: 0.1,
      pipValuePerLotAccount: 10,
      centConversionFactor: null,
      verifiedSource: 'LABEL_ONLY',
      isVerified: true,
    });
    expect(unverifiedCent.isVerified).toBe(false);
    expect(unverifiedCent.validationStatus).toBe('BLOCKED_UNVERIFIED');
    expect(unverifiedCent.blockingReasons).toContain(
      'CENT_CONVERSION_FACTOR_UNVERIFIED_CANNOT_INFER_FROM_LABEL'
    );
  });

  it('rejects duplicate trade IDs, mixed BACKTEST/DEMO scopes, currency mismatch, and invalid OHLC candles', () => {
    const res = previewAndValidateDataset({
      rawRows: [
        {
          tradeId: 'DUP_1',
          symbol: 'XAUUSD',
          openTime: '2025-01-01T00:00:00Z',
          closeTime: '2025-01-01T00:15:00Z',
          openPrice: 2650,
          closePrice: 2652,
          volumeLots: 0.1,
          netPnl: 100,
          dataScope: 'BACKTEST',
          datasetCurrency: 'USC',
        },
        {
          tradeId: 'DUP_1',
          symbol: 'XAUUSD',
          openTime: '2025-01-01T01:00:00Z',
          closeTime: '2025-01-01T01:15:00Z',
          openPrice: 2650,
          closePrice: 2651,
          volumeLots: 0.1,
          netPnl: 50,
          dataScope: 'DEMO',
          datasetCurrency: 'USD',
        },
        {
          tradeId: 'MIX_2',
          symbol: 'XAUUSD',
          openTime: '2025-01-01T02:00:00Z',
          closeTime: '2025-01-01T02:15:00Z',
          openPrice: 2650,
          closePrice: 2651,
          volumeLots: 0.1,
          netPnl: 40,
          dataScope: 'DEMO',
          datasetCurrency: 'USD',
        },
      ],
      rawCandles: [
        { ts: '2025-01-01T00:00:00Z', open: 2650, high: 2640, low: 2645, close: 2648 },
      ],
      rawFileTextForHash: 'bad_csv',
      strategyId: 'STRAT_ERR',
      timeframe: 'M15',
      dataScope: 'BACKTEST',
      expectedCurrency: 'USC',
      initialEquity: 10_000,
    });

    expect(res.validationReport.validForImport).toBe(false);
    expect(res.validationReport.duplicateTradeIds).toContain('DUP_1');
    expect(res.validationReport.currencyMismatchesCount).toBe(1);
    expect(res.validationReport.mixedScopesDetected).toBe(true);
    expect(res.validationReport.invalidOhlcCount).toBe(1);
  });

  it('enforces 401, 403 separation-of-duties/execution prohibitions, async Monte Carlo & immutable audit triggers', async () => {
    const srv = await startTestServer();
    try {
      const now = new Date().toISOString();
      db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
        'EMP-012',
        'EMP-012',
        'محلل المخاطر الكمية',
        'Quantitative Risk & Probability Analyst (no execution, no self-approval)',
        60
      );
      db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
        'CEO-001',
        'CEO-001',
        'الرئيس التنفيذي',
        'Executive Authority',
        95
      );
      db.prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
      ).run('EMP_012_USER', 'emp012.test@supremegold.ai', 'EMP-012 Quant', 'test_hash', 'EMP-012', now);
      db.prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
      ).run('CEO_001_USER', 'ceo001.test@supremegold.ai', 'CEO-001', 'test_hash', 'CEO-001', now);

      // 1. Unauthenticated 401 check
      const unauth = await fetch(`${srv.baseUrl}/api/v1/emp012/health`);
      expect(unauth.status).toBe(401);

      const emp012Token = signSessionToken({
        id: 'EMP_012_USER',
        email: 'emp012.test@supremegold.ai',
        full_name: 'EMP-012 Quant',
        role_id: 'EMP-012',
        status: 'ACTIVE',
      });
      const ceoToken = signSessionToken({
        id: 'CEO_001_USER',
        email: 'ceo001.test@supremegold.ai',
        full_name: 'CEO-001',
        role_id: 'CEO-001',
        status: 'ACTIVE',
      });

      // 2. Load Benchmark Backtest Dataset
      const bench = await fetch(`${srv.baseUrl}/api/v1/emp012/datasets/benchmark`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${emp012Token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(bench.status).toBe(201);
      const benchJson = (await bench.json()) as any;
      const datasetId = benchJson.dataset.datasetId;

      // 3. EMP-012 Self-Approval must return 403
      const selfApprove = await fetch(`${srv.baseUrl}/api/v1/emp012/gates/decide`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${emp012Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gateId: 'GATE-16',
          datasetId,
          decision: 'APPROVED',
          decisionNote: 'Attempting invalid self-approval',
        }),
      });
      expect(selfApprove.status).toBe(403);

      // 4. CEO-001 Approval succeeds (200)
      const ceoApprove = await fetch(`${srv.baseUrl}/api/v1/emp012/gates/decide`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gateId: 'GATE-16',
          datasetId,
          decision: 'APPROVED',
          decisionNote: 'Independent CEO-001 sign-off',
        }),
      });
      expect(ceoApprove.status).toBe(200);

      // 5. Execution & Lot-Sizing Boundaries strictly 403
      const execOrder = await fetch(`${srv.baseUrl}/api/v1/emp012/execute-order`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lots: 0.1 }),
      });
      expect(execOrder.status).toBe(403);

      const lotSize = await fetch(`${srv.baseUrl}/api/v1/emp012/lot-sizing/override`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ceoToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ lots: 0.2 }),
      });
      expect(lotSize.status).toBe(403);

      // 6. Async Monte Carlo Job lifecycle (202 QUEUED -> COMPLETED)
      const asyncMc = await fetch(`${srv.baseUrl}/api/v1/simulations/monte-carlo`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${emp012Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          datasetId,
          mode: 'IID_BOOTSTRAP',
          iterations: 300,
          horizonTrades: 60,
          seed: 42012,
          runAsync: true,
        }),
      });
      expect(asyncMc.status).toBe(202);
      const jobCreated = (await asyncMc.json()) as any;
      await new Promise((r) => setTimeout(r, 80));
      const jobPoll = await fetch(`${srv.baseUrl}/api/v1/emp012/jobs/${jobCreated.job.jobId}`, {
        headers: { Authorization: `Bearer ${emp012Token}` },
      });
      const jobJson = (await jobPoll.json()) as any;
      expect(jobJson.job.status).toBe('COMPLETED');

      // 7. Immutable audit log DB trigger check & chain verification
      appendEmp012AuditEvent({
        actorId: 'TEST_SYS',
        actorRole: 'CEO-001',
        action: 'VERIFY_CHAIN',
        targetType: 'AUDIT',
        targetId: 'SELF',
        outcome: 'SUCCESS',
        details: {},
      });
      expect(verifyEmp012AuditChain().valid).toBe(true);
      expect(() =>
        db.prepare('DELETE FROM emp012_audit_logs WHERE sequence_no = 1').run()
      ).toThrow(/ERR_IMMUTABLE_AUDIT_LOG_DELETE_FORBIDDEN/);
    } finally {
      await srv.close();
    }
  });
});
