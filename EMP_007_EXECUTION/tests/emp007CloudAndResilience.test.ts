/**
 * EMP-007 Independent Cloud Replacement, Storage Integrity & Resilience Test Suite (AUD-TSK-0001)
 *
 * Covers:
 *  1. Core functions (30 engines, XAUUSD exclusivity, deterministic reproducibility)
 *  2. Data processing & validation (OHLC errors, duplicates, gaps, DEMO isolation, Parquet check)
 *  3. Storage & retrieval (path confinement + full Backblaze B2 S3 SigV4 lifecycle over real local HTTP server)
 *  4. Error & exception handling (missing dataset, incomplete spec, prohibited live authority)
 *  5. DB & storage outage handling (403 unauthorized, 500 outage, timeout, SHA-256 mismatch, Render internal host)
 *  6. Render PostgreSQL & Backblaze B2 compatibility (zero Google Cloud dependency, zero secret leaks)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  BackblazeB2StorageClient,
  getBackblazeB2Status,
  sha256HexBuffer,
  validateB2EndpointUrl,
  validateB2ObjectKey,
} from '../../server/persistence/backblazeB2Storage.ts';
import { isPostgresConfigured, getPostgresPoolHealth } from '../../server/persistence/postgresStore.ts';
import {
  checkEmp007StorageAndDbHealth,
  ensureEmp007Database,
  getBigQueryAdapterStatus,
  getCloudStorageAdapterStatus,
  resolveSafeEmp007StoragePath,
} from '../backend/db.ts';
import { EMP007_ALL_ENGINES } from '../backend/engines/index.ts';
import { forbidEmp007ProhibitedAction } from '../backend/governanceReportsContracts.ts';
import {
  buildSyntheticDemoBars,
  createInstrumentSpecification,
  loadDatasetBars,
  validateAndIngestHistoricalDataset,
} from '../backend/instrumentAndDataEngine.ts';
import { buildDefaultSimulationConfig, simulateOverBars } from '../backend/labAndValidationEngine.ts';

const SAVED_ENV = { ...process.env };

function restoreCloudEnv() {
  for (const key of [
    'B2_BUCKET_NAME',
    'B2_S3_ENDPOINT',
    'B2_APPLICATION_KEY_ID',
    'B2_APPLICATION_KEY',
    'B2_REGION',
    'DATABASE_URL',
    'RENDER',
    'EMP007_GCS_BUCKET',
    'EMP007_BQ_DATASET',
    'GOOGLE_CLOUD_PROJECT',
  ]) {
    if (SAVED_ENV[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = SAVED_ENV[key];
    }
  }
}

describe('EMP-007 Cloud Replacement, Storage & Resilience Suite (AUD-TSK-0001)', () => {
  // Real local HTTP S3-compatible mock server for isolated Backblaze B2 protocol testing
  let server: http.Server;
  let serverUrl = '';
  const storedObjects = new Map<string, { body: Buffer; contentType: string; sha256Meta: string; etag: string }>();
  let forceMode: 'NORMAL' | 'UNAUTHORIZED' | 'OUTAGE_500' | 'TIMEOUT' | 'CORRUPT_BODY' = 'NORMAL';
  const tempFilesToClean: string[] = [];

  beforeAll(async () => {
    ensureEmp007Database();
    server = http.createServer((req, res) => {
      if (forceMode === 'TIMEOUT') {
        // Hold connection open past client timeout
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(504);
            res.end();
          }
        }, 2500);
        return;
      }
      if (forceMode === 'UNAUTHORIZED') {
        res.writeHead(403, { 'content-type': 'application/xml' });
        res.end('<Error><Code>AccessDenied</Code></Error>');
        return;
      }
      if (forceMode === 'OUTAGE_500') {
        res.writeHead(500, { 'content-type': 'application/xml' });
        res.end('<Error><Code>InternalError</Code></Error>');
        return;
      }

      const authHeader = String(req.headers.authorization || '');
      if (!authHeader.startsWith('AWS4-HMAC-SHA256 Credential=')) {
        res.writeHead(403, { 'content-type': 'application/xml' });
        res.end('<Error><Code>MissingAuth</Code></Error>');
        return;
      }

      const reqPath = (req.url || '/').split('?')[0];
      const bucketPrefix = '/emp007-test-bucket';

      if (req.method === 'HEAD' && (reqPath === bucketPrefix || reqPath === `${bucketPrefix}/`)) {
        res.writeHead(200);
        res.end();
        return;
      }

      if (!reqPath.startsWith(`${bucketPrefix}/`)) {
        res.writeHead(404);
        res.end();
        return;
      }

      const key = decodeURIComponent(reqPath.slice(bucketPrefix.length + 1));

      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          const etag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;
          const sha256Meta = String(req.headers['x-amz-meta-sha256'] || '');
          const contentType = String(req.headers['content-type'] || 'application/octet-stream');
          storedObjects.set(key, { body, contentType, sha256Meta, etag });
          res.writeHead(200, { etag });
          res.end();
        });
        return;
      }

      if (req.method === 'GET') {
        const obj = storedObjects.get(key);
        if (!obj) {
          res.writeHead(404);
          res.end();
          return;
        }
        const payload =
          forceMode === 'CORRUPT_BODY'
            ? Buffer.from('CORRUPTED_BYTES_DO_NOT_MATCH_HASH', 'utf8')
            : obj.body;
        res.writeHead(200, {
          'content-type': obj.contentType,
          etag: obj.etag,
          'x-amz-meta-sha256': obj.sha256Meta,
        });
        res.end(payload);
        return;
      }

      if (req.method === 'DELETE') {
        const existed = storedObjects.delete(key);
        res.writeHead(existed ? 204 : 404);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          serverUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterEach(() => {
    forceMode = 'NORMAL';
    restoreCloudEnv();
  });

  afterAll(async () => {
    for (const f of tempFilesToClean) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    restoreCloudEnv();
  });

  // 1. Core functions
  it('exposes all 30 modular engines and produces deterministic XAUUSD simulation hashes', () => {
    expect(EMP007_ALL_ENGINES.length).toBe(30);
    const bars = buildSyntheticDemoBars('M15', 120, 7711);
    const cfg = buildDefaultSimulationConfig('SYNTH-UNIT-CHECK', null);
    const r1 = simulateOverBars(bars, null, cfg, 'hash-unit-7711', 'EMP7-ALG-V3.0.0', 'EXP-UNIT-CHECK-1');
    const r2 = simulateOverBars(bars, null, cfg, 'hash-unit-7711', 'EMP7-ALG-V3.0.0', 'EXP-UNIT-CHECK-1');
    expect(r1.reproducibilityHash).toBe(r2.reproducibilityHash);
    expect(r1.trades.length).toBe(r2.trades.length);
  });

  // 2. Data processing & validation
  it('detects duplicate timestamps, OHLC violations, gaps, and preserves DEMO classification', () => {
    const baseTs = Date.UTC(2026, 4, 4, 0, 0, 0);
    const mk = (offsetMin: number, o: number, h: number, l: number, c: number) => ({
      timestamp: new Date(baseTs + offsetMin * 60_000).toISOString(),
      open: o,
      high: h,
      low: l,
      close: c,
      volume: 100,
    });

    // Duplicate + OHLC violation => BLOCKED
    const badRes = validateAndIngestHistoricalDataset({
      name: 'EMP007_TEST_BAD_VALIDATION',
      timeframe: 'M15',
      format: 'JSON',
      rawContent: JSON.stringify([
        mk(0, 2900, 2902, 2898, 2901),
        mk(0, 2901, 2903, 2899, 2902), // duplicate ts
        mk(15, 2905, 2900, 2902, 2903), // high < open/low
        mk(30, 2903, 2905, 2901, 2904),
        mk(45, 2904, 2906, 2902, 2905),
      ]),
      isSyntheticDemo: true,
      actorId: 'VITEST_EMP007',
      actorRole: 'AUDITOR',
    });
    expect(badRes.qualityReport.qualityStatus).toBe('BLOCKED');
    expect(badRes.qualityReport.duplicateTimestamps.length).toBeGreaterThan(0);
    expect(badRes.qualityReport.ohlcIntegrityErrors).toBeGreaterThan(0);
    expect(badRes.dataset.isSyntheticDemo).toBe(true);
    expect(badRes.dataset.dataClass).toBe('DEMONSTRATION DATA');

    // Gap => DEGRADED
    const gapRows = [
      mk(0, 2900, 2902, 2899, 2901),
      mk(15, 2901, 2903, 2900, 2902),
      mk(30, 2902, 2904, 2901, 2903),
      mk(180, 2903, 2905, 2902, 2904), // 150m gap
      mk(195, 2904, 2906, 2903, 2905),
      mk(210, 2905, 2907, 2904, 2906),
    ];
    const gapRes = validateAndIngestHistoricalDataset({
      name: 'EMP007_TEST_GAP_VALIDATION',
      timeframe: 'M15',
      format: 'JSON',
      rawContent: JSON.stringify(gapRows),
      isSyntheticDemo: true,
      actorId: 'VITEST_EMP007',
      actorRole: 'AUDITOR',
    });
    expect(gapRes.qualityReport.qualityStatus).toBe('DEGRADED');
    expect(gapRes.qualityReport.detectedGaps.length).toBeGreaterThan(0);

    // Parquet check fails honestly without claiming unsupported binary decoding
    expect(() =>
      validateAndIngestHistoricalDataset({
        name: 'EMP007_TEST_PARQUET',
        timeframe: 'M15',
        format: 'PARQUET_ADAPTER',
        rawContent: Buffer.from('PAR1DUMMY_BYTES'),
        isSyntheticDemo: true,
      })
    ).toThrow(/ERR_PARQUET_BINARY_ADAPTER_NOT_BOUND/);
  });

  // 3. Storage & retrieval (local path confinement + Backblaze B2 full S3 SigV4 lifecycle)
  it('enforces safe local storage paths and passes full Backblaze B2 upload/download/restore/delete lifecycle', async () => {
    const safePath = resolveSafeEmp007StoragePath('exports', 'emp007_unit_check.json');
    expect(safePath.startsWith(path.resolve(process.cwd(), 'EMP_007_EXECUTION', 'storage', 'exports'))).toBe(true);
    expect(() => resolveSafeEmp007StoragePath('exports', '..')).toThrow(/ERR_INVALID_STORAGE_PATH/);

    expect(() => validateB2ObjectKey('../secret.txt')).toThrow(/ERR_B2_PATH_TRAVERSAL_BLOCKED/);
    expect(() => validateB2ObjectKey('/leading/slash.json')).toThrow(/ERR_B2_INVALID_KEY/);
    expect(() => validateB2EndpointUrl('http://s3.us-west-004.backblazeb2.com')).toThrow(/ERR_B2_INSECURE_SCHEME/);
    expect(() => validateB2EndpointUrl('https://169.254.169.254/latest/meta-data')).toThrow(/ERR_B2_SSRF_BLOCKED/);

    const client = new BackblazeB2StorageClient({
      bucketName: 'emp007-test-bucket',
      endpoint: serverUrl,
      region: 'us-west-004',
      keyId: 'test-key-id-001',
      applicationKey: 'test-secret-key-placeholder-never-prod',
      timeoutMs: 3000,
      allowLoopbackForLocalTest: true,
    });

    // Connection & bucket check
    const conn = await client.checkConnection();
    expect(conn.ok).toBe(true);
    expect(conn.httpStatus).toBe(200);

    // Upload isolated test file
    const testKey = `emp007/tests/isolated_check_${Date.now()}.json`;
    const payload = JSON.stringify({ test: true, symbol: 'XAUUSD', unit: 'EMP-007', ts: new Date().toISOString() });
    const expectedHash = sha256HexBuffer(payload);
    const up = await client.putObject(testKey, payload, 'application/json');
    expect(up.ok).toBe(true);
    expect(up.sha256).toBe(expectedHash);

    // Download & SHA-256 integrity verify
    const down = await client.getObject(testKey, expectedHash);
    expect(down.ok).toBe(true);
    expect(down.integrityVerified).toBe(true);
    expect(down.body.toString('utf8')).toBe(payload);

    // Restore to temporary path & verify SHA-256
    const restored = await client.restoreObjectToTemp(testKey, expectedHash, os.tmpdir());
    tempFilesToClean.push(restored.restoredPath);
    expect(restored.ok).toBe(true);
    expect(restored.integrityVerified).toBe(true);
    expect(fs.readFileSync(restored.restoredPath, 'utf8')).toBe(payload);

    // Delete isolated test file & confirm gone
    const del = await client.deleteObject(testKey);
    expect(del.ok).toBe(true);
    await expect(client.getObject(testKey)).rejects.toThrow(/ERR_B2_NOT_FOUND/);
  });

  // 4. Error & exception handling
  it('throws strict domain errors for missing datasets, invalid specs, non-XAUUSD symbols, and prohibited authority', () => {
    expect(() => loadDatasetBars('DS7-DOES-NOT-EXIST-9999')).toThrow(/ERR_DATASET_NOT_FOUND/);
    expect(() =>
      createInstrumentSpecification({ symbol: 'EURUSD' as 'XAUUSD' }, 'VITEST_EMP007', 'AUDITOR')
    ).toThrow(/ERR_EXCLUSIVE_INSTRUMENT/);
    expect(() =>
      createInstrumentSpecification({ symbol: 'XAUUSD' }, 'VITEST_EMP007', 'AUDITOR')
    ).toThrow(/ERR_INCOMPLETE_INSTRUMENT_SPEC/);
    expect(() =>
      forbidEmp007ProhibitedAction('VITEST_EMP007', 'AUDITOR', '/api/emp007/execute-order', { lot: 1 })
    ).toThrow(/ERR_EMP007_PROHIBITED_AUTHORITY/);
  });

  // 5. DB & storage outage handling
  it('handles B2 unauthorized (403), outage (500), timeout, SHA-256 tampering, and Render internal-host DB fallback', async () => {
    const client = new BackblazeB2StorageClient({
      bucketName: 'emp007-test-bucket',
      endpoint: serverUrl,
      region: 'us-west-004',
      keyId: 'test-key-id-001',
      applicationKey: 'super-secret-value-must-not-leak',
      timeoutMs: 600,
      allowLoopbackForLocalTest: true,
    });

    // 403 unauthorized rejected cleanly without secret leak
    forceMode = 'UNAUTHORIZED';
    const unauthConn = await client.checkConnection();
    expect(unauthConn.ok).toBe(false);
    expect(unauthConn.errorCode).toBe('ERR_B2_UNAUTHORIZED');
    expect(JSON.stringify(unauthConn)).not.toContain('super-secret-value-must-not-leak');
    await expect(client.putObject('emp007/tests/unauth.txt', 'data')).rejects.toThrow(/ERR_B2_UNAUTHORIZED/);

    // 500 server outage
    forceMode = 'OUTAGE_500';
    const outageConn = await client.checkConnection();
    expect(outageConn.ok).toBe(false);
    expect(outageConn.httpStatus).toBe(500);
    await expect(client.putObject('emp007/tests/outage.txt', 'data')).rejects.toThrow(/ERR_B2_UPLOAD_FAILED/);

    // Timeout
    forceMode = 'TIMEOUT';
    const timeoutConn = await client.checkConnection();
    expect(timeoutConn.ok).toBe(false);
    expect(timeoutConn.errorCode).toBe('ERR_B2_TIMEOUT');

    // Corrupted download payload detected by SHA-256
    forceMode = 'NORMAL';
    const key = `emp007/tests/corrupt_check_${Date.now()}.txt`;
    const up = await client.putObject(key, 'ORIGINAL_IMMUTABLE_CONTENT');
    forceMode = 'CORRUPT_BODY';
    await expect(client.getObject(key, up.sha256)).rejects.toThrow(/ERR_B2_INTEGRITY_MISMATCH/);
    forceMode = 'NORMAL';
    await client.deleteObject(key);

    // Render internal-only PostgreSQL hostname detected safely outside Render (no crash)
    delete process.env.RENDER;
    process.env.DATABASE_URL = 'postgresql://user:secretpass@dpg-abc123456-a/supremegold';
    expect(isPostgresConfigured()).toBe(false);
    const pgHealth = getPostgresPoolHealth();
    expect(pgHealth.connected).toBe(false);
    expect(JSON.stringify(pgHealth)).not.toContain('secretpass');
  });

  // 6. Compatibility with Render PostgreSQL & Backblaze B2 (zero Google Cloud dependency)
  it('reports Backblaze B2 & Render PostgreSQL compatibility cleanly with zero secret leaks and zero GCS/BigQuery requirement', async () => {
    delete process.env.B2_BUCKET_NAME;
    delete process.env.B2_S3_ENDPOINT;
    delete process.env.B2_APPLICATION_KEY_ID;
    delete process.env.B2_APPLICATION_KEY;
    delete process.env.DATABASE_URL;
    delete process.env.EMP007_GCS_BUCKET;
    delete process.env.EMP007_BQ_DATASET;
    delete process.env.GOOGLE_CLOUD_PROJECT;

    const b2Status = getBackblazeB2Status();
    expect(b2Status.provider).toBe('BACKBLAZE_B2');
    expect(b2Status.mode).toBe('TEMP_LOCAL_B2_NOT_BOUND');
    expect(b2Status.configured).toBe(false);
    expect(b2Status.missingEnvVars).toEqual([
      'B2_BUCKET_NAME',
      'B2_S3_ENDPOINT',
      'B2_APPLICATION_KEY_ID',
      'B2_APPLICATION_KEY',
    ]);

    const storageAdapter = getCloudStorageAdapterStatus();
    expect(storageAdapter.provider).toBe('BACKBLAZE_B2');
    expect(storageAdapter.mode).toBe('TEMP_LOCAL_B2_NOT_BOUND');

    const dbAdapter = getBigQueryAdapterStatus();
    expect(dbAdapter.provider).toBe('RENDER_POSTGRESQL');
    expect(dbAdapter.legacyBigQueryRemoved).toBe(true);
    expect(dbAdapter.status).toBe('NOT CONFIGURED');

    const health = await checkEmp007StorageAndDbHealth();
    expect(health.sqliteHealthy).toBe(true);
    expect(health.objectStorage.provider).toBe('BACKBLAZE_B2');
    expect(health.relationalDb.provider).toBe('RENDER_POSTGRESQL');

    // Setting valid B2 env vars switches status mode cleanly without exposing key secret
    process.env.B2_BUCKET_NAME = 'supreme-gold-archive';
    process.env.B2_S3_ENDPOINT = 'https://s3.us-west-004.backblazeb2.com';
    process.env.B2_APPLICATION_KEY_ID = 'key-id-present-check';
    process.env.B2_APPLICATION_KEY = 'application-key-must-never-appear';
    const configuredStatus = getCloudStorageAdapterStatus();
    expect(configuredStatus.configured).toBe(true);
    expect(configuredStatus.mode).toBe('BACKBLAZE_B2');
    expect(configuredStatus.region).toBe('us-west-004');
    expect(JSON.stringify(configuredStatus)).not.toContain('application-key-must-never-appear');
    expect(JSON.stringify(configuredStatus)).not.toContain('key-id-present-check');

    // Clear B2_* and verify EMP007_B2_* alias names work identically
    delete process.env.B2_BUCKET_NAME;
    delete process.env.B2_S3_ENDPOINT;
    delete process.env.B2_APPLICATION_KEY_ID;
    delete process.env.B2_APPLICATION_KEY;
    process.env.EMP007_B2_BUCKET = 'emp007-alias-bucket';
    process.env.EMP007_B2_ENDPOINT = 'https://s3.eu-central-003.backblazeb2.com';
    process.env.EMP007_B2_KEY_ID = 'alias-key-id-never-leak';
    process.env.EMP007_B2_APPLICATION_KEY = 'alias-app-key-never-leak';
    try {
      const aliasStatus = getBackblazeB2Status();
      expect(aliasStatus.configured).toBe(true);
      expect(aliasStatus.mode).toBe('BACKBLAZE_B2');
      expect(aliasStatus.bucketName).toBe('emp007-alias-bucket');
      expect(aliasStatus.region).toBe('eu-central-003');
      expect(aliasStatus.aliasSources?.bucket).toBe('EMP007_B2_BUCKET');
      expect(JSON.stringify(aliasStatus)).not.toContain('alias-app-key-never-leak');
      expect(JSON.stringify(aliasStatus)).not.toContain('alias-key-id-never-leak');
    } finally {
      delete process.env.EMP007_B2_BUCKET;
      delete process.env.EMP007_B2_ENDPOINT;
      delete process.env.EMP007_B2_KEY_ID;
      delete process.env.EMP007_B2_APPLICATION_KEY;
    }
  });
});
