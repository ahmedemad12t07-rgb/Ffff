import express from 'express';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerEmp014Routes } from '../server/api/registerEmp014Routes.ts';
import { ensureEmp014Database, verifyEmp014AuditChain } from '../repositories/sqliteEmp014Repo.ts';
import { hasEmp014Permission } from '../security/rbac.ts';
import { executeEmp014AcceptanceSuite } from '../services/acceptanceSuite.ts';

describe('EMP-014 Independent Decision Auditor Comprehensive Suite', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    ensureEmp014Database();
    const app = express();
    app.use(express.json());
    registerEmp014Routes(app);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind EMP-014 test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('enforces strict RBAC prohibiting DELETE_FINDING for non-FOUNDER roles', () => {
    expect(hasEmp014Permission('FOUNDER', 'DELETE_FINDING')).toBe(true);
    expect(hasEmp014Permission('CEO', 'DELETE_FINDING')).toBe(false);
    expect(hasEmp014Permission('MGR_004', 'DELETE_FINDING')).toBe(false);
    expect(hasEmp014Permission('AUDITOR_EMP014', 'DELETE_FINDING')).toBe(false);
    expect(hasEmp014Permission('EMPLOYEE', 'DELETE_FINDING')).toBe(false);
    expect(hasEmp014Permission('READ_ONLY_AUDITOR', 'DELETE_FINDING')).toBe(false);
  });

  it('executes all 18 real audit fixture checks with valid hash-chained audit trail', async () => {
    const chain = verifyEmp014AuditChain();
    expect(chain.valid).toBe(true);
    const suite = await executeEmp014AcceptanceSuite();
    expect(suite.totalTests).toBe(18);
    expect(suite.passedCount).toBe(18);
    expect(suite.passRatePct).toBe(100);
    expect(suite.results.every((r) => r.actualResult.length > 0)).toBe(true);
  });

  it('rejects unauthenticated requests across EMP-014 API endpoints', async () => {
    const endpoints = [
      ['GET', '/api/v1/emp014/health'],
      ['GET', '/api/v1/emp014/overview'],
      ['POST', '/api/v1/emp014/tasks'],
      ['POST', '/api/v1/emp014/findings'],
      ['POST', '/api/v1/emp014/tests/run'],
    ] as const;
    for (const [method, path] of endpoints) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      expect(res.status).toBe(401);
    }
  });
});
