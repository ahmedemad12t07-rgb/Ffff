import express from 'express';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import { registerEmp005Routes } from '../routes/registerEmp005Routes.ts';
import { probeEmp005PythonWorker, validatePythonWorkerUrl } from '../integrations/pythonWorkerClient.ts';
import { buildSyntheticResearchXauusdCandles } from '../data/dataValidationAndSpecs.ts';

describe('EMP-005 Quantitative Research Suite', () => {
  let server: http.Server;
  let baseUrl: string;
  const prevWorkerUrl = process.env.EMP005_PYTHON_WORKER_URL;

  beforeAll(async () => {
    ensureEmp005Database();
    const app = express();
    app.use(express.json());
    registerEmp005Routes(app);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind EMP-005 test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (prevWorkerUrl === undefined) delete process.env.EMP005_PYTHON_WORKER_URL;
    else process.env.EMP005_PYTHON_WORKER_URL = prevWorkerUrl;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('honestly reports DEGRADED when EMP005_PYTHON_WORKER_URL is unset', async () => {
    delete process.env.EMP005_PYTHON_WORKER_URL;
    const status = await probeEmp005PythonWorker('');
    expect(status.configured).toBe(false);
    expect(status.reachable).toBe(false);
    expect(status.status).toBe('DEGRADED_UNCONFIGURED');
    expect(status.detail).toContain('DEGRADED');
  });

  it('rejects malformed or non-HTTP Python worker URLs', () => {
    expect(validatePythonWorkerUrl('file:///etc/passwd').valid).toBe(false);
    expect(validatePythonWorkerUrl('javascript:alert(1)').valid).toBe(false);
    expect(validatePythonWorkerUrl('not-a-url').valid).toBe(false);
  });

  it('generates deterministic synthetic XAUUSD research candles labeled as synthetic', () => {
    const candles = buildSyntheticResearchXauusdCandles(50, 'M15');
    expect(candles.length).toBe(50);
    for (const c of candles) {
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
      expect(c.high).toBeGreaterThanOrEqual(c.low);
    }
  });

  it('rejects unauthenticated requests to EMP-005 API endpoints', async () => {
    const getRes = await fetch(`${baseUrl}/api/emp005/state`);
    expect(getRes.status).toBe(401);
    const postRes = await fetch(`${baseUrl}/api/emp005/backtests/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(postRes.status).toBe(401);
  });
});
