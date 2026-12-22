import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import type { Server } from 'http';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireRole, signSessionToken } from '../../server/auth.ts';
import type { AuthUser } from '../../server/auth.ts';
import { db as vitestDb, getDatabaseFilePath } from '../../server/db.ts';
import { registerAuditIntelligenceRoutes } from '../api/registerAuditIntelligenceRoutes.ts';
import { computeReadinessFromChecks, runInstitutionalAuditScan } from '../scanner/institutionalScanner.ts';
import { checkEnvPresenceOnly, deepRedactObject, redactSecrets } from '../scanner/secretGuard.ts';
import type { CapabilityCheck, InstitutionalAuditSnapshot } from '../types.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function getReadOnlyOpDbStats() {
  const dbPath = path.resolve(process.cwd(), 'data', 'supreme_gold.db');
  if (!fs.existsSync(dbPath)) return null;
  const stat = fs.statSync(dbPath);
  const ro = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tableCount = (ro.prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'`).get() as { c: number }).c;
    const agentCount = (ro.prepare(`SELECT COUNT(*) AS c FROM agents`).get() as { c: number }).c;
    const superAdmin = ro
      .prepare(
        `SELECT id, email, full_name, role_id, status FROM users WHERE role_id IN ('SUPER ADMIN', 'CEO', 'AUDITOR') AND status = 'ACTIVE' LIMIT 1`
      )
      .get() as AuthUser | undefined;
    const viewerOrAnalyst = ro
      .prepare(
        `SELECT id, email, full_name, role_id, status FROM users WHERE role_id NOT IN ('SUPER ADMIN', 'CEO', 'AUDITOR') AND status = 'ACTIVE' LIMIT 1`
      )
      .get() as AuthUser | undefined;
    return {
      dbPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      tableCount,
      agentCount,
      superAdmin,
      viewerOrAnalyst,
      fileHash: sha256File(dbPath),
    };
  } finally {
    ro.close();
  }
}

describe('SUPREME AUTONOMOUS INSTITUTIONAL AUDIT INTELLIGENCE', () => {
  const initialOpDb = getReadOnlyOpDbStats();
  let fullSnapshot: InstitutionalAuditSnapshot;
  let quickSnapshot: InstitutionalAuditSnapshot;
  let server: Server;
  let baseUrl = '';
  let prevTestEnvKey: string | undefined;

  beforeAll(async () => {
    prevTestEnvKey = process.env.VITEST_DUMMY_PLACEHOLDER_KEY;
    process.env.VITEST_DUMMY_PLACEHOLDER_KEY = 'MY_TEST_PLACEHOLDER_KEY';

    const app = express();
    app.use(express.json());
    registerAuditIntelligenceRoutes(app);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (prevTestEnvKey === undefined) {
      delete process.env.VITEST_DUMMY_PLACEHOLDER_KEY;
    } else {
      process.env.VITEST_DUMMY_PLACEHOLDER_KEY = prevTestEnvKey;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('masks secrets across strings, nested objects, and arrays', () => {
    const fakeGemini = 'AIzaSyD' + '1234567890abcdefghijklmnopqrstuvwx';
    const fakeBearer = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcDEF1234567890.sigXYZ1234567890';
    const fakePg = 'postgres://admin:SuperSecretPass99@db.example.com:5432/prod';
    const fakeQuery = 'https://api.example.com/data?api_key=abc1234567890SECRET&limit=5';

    const redacted = redactSecrets(`${fakeGemini} | ${fakeBearer} | ${fakePg} | ${fakeQuery}`);
    expect(redacted).not.toContain(fakeGemini);
    expect(redacted).not.toContain('SuperSecretPass99');
    expect(redacted).not.toContain('abc1234567890SECRET');
    expect(redacted).toContain('[REDACTED');

    const nested = deepRedactObject({
      note: fakePg,
      arr: [{ token: fakeBearer }],
      clean: 'EMP-009',
    });
    const serialized = JSON.stringify(nested);
    expect(serialized).not.toContain('SuperSecretPass99');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(nested.clean).toBe('EMP-009');
  });

  it('checkEnvPresenceOnly returns boolean presence only and flags placeholders without exposing values', () => {
    const realSecretVal = 'sk-test-never-expose-this-value-99887766';
    const tempKey = 'VITEST_AUDIT_REAL_LOOKING_KEY';
    process.env[tempKey] = realSecretVal;
    try {
      const checkReal = checkEnvPresenceOnly(tempKey);
      expect(checkReal.present).toBe(true);
      expect(checkReal.isDefaultPlaceholder).toBe(false);
      expect(JSON.stringify(checkReal)).not.toContain(realSecretVal);

      const checkPlaceholder = checkEnvPresenceOnly('VITEST_DUMMY_PLACEHOLDER_KEY');
      expect(checkPlaceholder.present).toBe(false);
      expect(checkPlaceholder.isDefaultPlaceholder).toBe(true);
      expect(JSON.stringify(checkPlaceholder)).not.toContain('MY_TEST_PLACEHOLDER_KEY');

      const checkMissing = checkEnvPresenceOnly('DEFINITELY_MISSING_AUDIT_TEST_VAR_XYZ');
      expect(checkMissing.present).toBe(false);
    } finally {
      delete process.env[tempKey];
    }
  });

  it('computes honest readiness scores and returns NOT_ENOUGH_EVIDENCE when fewer than 3 checks are known', () => {
    const mkEvidence = () => ({
      source: 'unit-test',
      checkedAt: new Date().toISOString(),
      method: 'INTERNAL_SELF_CHECK' as const,
      actualResult: 'test',
      confidence: 'HIGH' as const,
    });
    const sparseChecks: CapabilityCheck[] = [
      { checkId: 'c1', labelAr: 'أ', labelEn: 'A', status: 'VERIFIED', weight: 1, category: 'E_COMPLETED_VERIFIED', detail: '', evidence: mkEvidence() },
      { checkId: 'c2', labelAr: 'ب', labelEn: 'B', status: 'CONNECTED', weight: 1, category: 'E_COMPLETED_VERIFIED', detail: '', evidence: mkEvidence() },
      { checkId: 'c3', labelAr: 'ج', labelEn: 'C', status: 'UNKNOWN', weight: 1, category: 'F_BLOCKED_UNKNOWN', detail: '', evidence: mkEvidence() },
    ];
    const sparseScore = computeReadinessFromChecks(sparseChecks);
    expect(sparseScore.statusLabel).toBe('NOT_ENOUGH_EVIDENCE');
    expect(sparseScore.scorePct).toBeNull();

    const mixedChecks: CapabilityCheck[] = [
      { checkId: 'c1', labelAr: 'أ', labelEn: 'A', status: 'VERIFIED', weight: 1, category: 'E_COMPLETED_VERIFIED', detail: '', evidence: mkEvidence() },
      { checkId: 'c2', labelAr: 'ب', labelEn: 'B', status: 'BLOCKED', weight: 1, category: 'F_BLOCKED_UNKNOWN', detail: '', evidence: mkEvidence() },
      { checkId: 'c3', labelAr: 'ج', labelEn: 'C', status: 'MISSING', weight: 1, category: 'A_USER_ACTION_REQUIRED', detail: '', evidence: mkEvidence() },
      { checkId: 'c4', labelAr: 'د', labelEn: 'D', status: 'UNKNOWN', weight: 1, category: 'F_BLOCKED_UNKNOWN', detail: '', evidence: mkEvidence() },
    ];
    const mixedScore = computeReadinessFromChecks(mixedChecks);
    expect(mixedScore.scorePct).not.toBeNull();
    expect(mixedScore.scorePct!).toBeLessThan(50);
  });

  it('executes a FULL read-only scan covering all 25 institutional entities without mutating operational DB', () => {
    expect(initialOpDb).not.toBeNull();
    fullSnapshot = runInstitutionalAuditScan('FULL');

    expect(fullSnapshot.selfAudit.readOnlyOnOperationalDb).toBe(true);
    expect(fullSnapshot.selfAudit.externalAiCallsUsed).toBe(0);
    expect(fullSnapshot.run.sqliteReadOnlyVerified).toBe(true);
    expect(fullSnapshot.unaccessibleSystems.some((u) => u.target === 'SQLite Operational DB')).toBe(false);

    const byTier = (tier: string) => fullSnapshot.entities.filter((e) => e.tier === tier);
    expect(byTier('EMPLOYEE').length).toBe(15);
    expect(byTier('DIRECTOR').length).toBe(4);
    expect(byTier('EXECUTIVE').length).toBe(1);
    expect(byTier('PROTECTED_SYSTEM').length).toBe(3);
    expect(byTier('INFRASTRUCTURE').length).toBe(1);
    expect(byTier('SELF_AUDIT').length).toBe(1);
    expect(fullSnapshot.entities.length).toBe(25);

    // Every requirement has a persistent AUD-TSK-* ID and valid category
    const validCategories = new Set([
      'A_USER_ACTION_REQUIRED',
      'B_PROGRAMMING_REQUIRED',
      'C_EXTERNAL_SERVICE_REQUIRED',
      'D_CONFIGURATION_REQUIRED',
      'E_COMPLETED_AND_VERIFIED',
      'F_BLOCKED_OR_UNKNOWN',
    ]);
    const taskIds = new Set<string>();
    const envVarCounts = new Map<string, number>();
    for (const r of fullSnapshot.requirements) {
      expect(r.taskId).toMatch(/^AUD-TSK-/);
      expect(taskIds.has(r.taskId)).toBe(false);
      taskIds.add(r.taskId);
      expect(validCategories.has(r.category)).toBe(true);
      if (r.envVarName) {
        envVarCounts.set(r.envVarName, (envVarCounts.get(r.envVarName) || 0) + 1);
      }
    }
    // Shared env vars must be deduplicated (each envVarName appears at most once across requirements)
    for (const [envName, count] of envVarCounts.entries()) {
      expect(count, `Duplicate requirement for env var ${envName}`).toBe(1);
    }

    // Confirm zero mutation to operational SQLite DB
    const afterOpDb = getReadOnlyOpDbStats();
    expect(afterOpDb!.fileHash).toBe(initialOpDb!.fileHash);
    expect(afterOpDb!.mtimeMs).toBe(initialOpDb!.mtimeMs);
  });

  it('re-scan in QUICK mode preserves persistent AUD-TSK-* IDs, uses file cache, and verifies protected baseline intact', () => {
    quickSnapshot = runInstitutionalAuditScan('QUICK');
    expect(quickSnapshot.run.mode).toBe('QUICK');
    expect(quickSnapshot.run.filesReusedFromCache).toBeGreaterThan(0);
    expect(quickSnapshot.protectionIntegrity.status).toBe('VERIFIED_INTACT');
    expect(quickSnapshot.protectionIntegrity.changedFiles).toEqual([]);

    const prevKeysToIds = new Map(fullSnapshot.requirements.map((r) => [r.canonicalKey, r.taskId]));
    for (const r of quickSnapshot.requirements) {
      if (prevKeysToIds.has(r.canonicalKey)) {
        expect(r.taskId).toBe(prevKeysToIds.get(r.canonicalKey));
      }
    }
  });

  it('enforces strict secret isolation: no live environment values appear in the snapshot JSON', () => {
    const raw = JSON.stringify(fullSnapshot);
    const sensitiveEnvKeys = Object.keys(process.env).filter(
      (k) => /(KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL|POSTGRES)/i.test(k) && (process.env[k] || '').trim().length >= 12
    );
    for (const k of sensitiveEnvKeys) {
      const val = process.env[k]!.trim();
      expect(raw.includes(val), `Leak detected for env var ${k}`).toBe(false);
    }
  });

  it('enforces authentication and RBAC on /api/audit-intelligence/* routes and exposes no mutation endpoints', async () => {
    // 1. Unauthenticated requests -> 401
    for (const [method, endpoint] of [
      ['GET', '/api/audit-intelligence/overview'],
      ['POST', '/api/audit-intelligence/scan'],
      ['GET', '/api/audit-intelligence/my-actions'],
      ['GET', '/api/audit-intelligence/export'],
    ] as const) {
      const res = await fetch(`${baseUrl}${endpoint}`, { method });
      expect(res.status, `${method} ${endpoint} should require auth`).toBe(401);
    }

    // 2. Role middleware rejects VIEWER / non-audit roles with 403
    let viewerStatus = 200;
    let viewerCalledNext = false;
    const viewerGuard = requireRole(['SUPER ADMIN', 'CEO', 'AUDITOR']);
    viewerGuard(
      { user: { id: 'u-v', email: 'v@test', full_name: 'Viewer', role_id: 'VIEWER', status: 'ACTIVE' } } as any,
      {
        status(code: number) {
          viewerStatus = code;
          return this;
        },
        json() {
          return this;
        },
      } as any,
      () => {
        viewerCalledNext = true;
      }
    );
    expect(viewerStatus).toBe(403);
    expect(viewerCalledNext).toBe(false);

    // 3. Seed test users STRICTLY inside the isolated Vitest temp DB (never operational DB)
    const testDbPath = getDatabaseFilePath();
    expect(testDbPath.startsWith(os.tmpdir())).toBe(true);
    expect(testDbPath).not.toContain('supreme_gold.db');
    vitestDb
      .prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
      )
      .run('TEST-CEO-001', 'test-ceo@local.invalid', 'Test CEO', 'unused:hash', 'CEO', new Date().toISOString());
    vitestDb
      .prepare(
        `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
      )
      .run('TEST-VIEWER-001', 'test-viewer@local.invalid', 'Test Viewer', 'unused:hash', 'VIEWER', new Date().toISOString());

    const adminUser: AuthUser = {
      id: 'TEST-CEO-001',
      email: 'test-ceo@local.invalid',
      full_name: 'Test CEO',
      role_id: 'CEO',
      status: 'ACTIVE',
    };
    const viewerUser: AuthUser = {
      id: 'TEST-VIEWER-001',
      email: 'test-viewer@local.invalid',
      full_name: 'Test Viewer',
      role_id: 'VIEWER',
      status: 'ACTIVE',
    };
    const adminToken = signSessionToken(adminUser);
    const viewerToken = signSessionToken(viewerUser);
    const headers = { Authorization: `Bearer ${adminToken}` };

    for (const ep of [
      '/api/audit-intelligence/overview',
      '/api/audit-intelligence/entities',
      '/api/audit-intelligence/entities/EMP-009',
      '/api/audit-intelligence/my-actions',
      '/api/audit-intelligence/engineering-reports',
      '/api/audit-intelligence/root-causes',
      '/api/audit-intelligence/tasks',
      '/api/audit-intelligence/self-audit',
      '/api/audit-intelligence/history',
    ]) {
      const res = await fetch(`${baseUrl}${ep}`, { headers });
      expect(res.status, `GET ${ep}`).toBe(200);
      const body = await res.text();
      expect(body.length).toBeGreaterThan(2);
    }

    // 4. VIEWER is denied POST /scan, GET /export, AND GET /overview (403)
    const viewerHeaders = { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' };
    expect((await fetch(`${baseUrl}/api/audit-intelligence/overview`, { headers: viewerHeaders })).status).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/audit-intelligence/scan`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ mode: 'QUICK' }),
        })
      ).status
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/audit-intelligence/export`, { headers: viewerHeaders })).status).toBe(403);

    // 5. CSV export works and includes expected headers
    const csvRes = await fetch(`${baseUrl}/api/audit-intelligence/export?format=csv`, { headers });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type') || '').toContain('text/csv');
    const csvBody = await csvRes.text();
    expect(csvBody).toContain('"TaskId","Category","Priority"');
    expect(csvBody).toContain('AUD-TSK-');

    // 6. Confirm no mutating operational endpoints exist
    for (const [method, ep] of [
      ['POST', '/api/audit-intelligence/fix'],
      ['POST', '/api/audit-intelligence/trade'],
      ['DELETE', '/api/audit-intelligence/tasks/AUD-TSK-0001'],
      ['PUT', '/api/audit-intelligence/entities/EMP-009'],
    ] as const) {
      const res = await fetch(`${baseUrl}${ep}`, { method, headers });
      expect(res.status, `${method} ${ep} must not exist`).toBe(404);
    }
  });

  it('uses isolated SQLite storage outside data/supreme_gold.db', () => {
    const tmpDir = os.tmpdir();
    expect(fs.existsSync(tmpDir)).toBe(true);
    expect(fullSnapshot.selfAudit.isolatedDbPath).not.toContain('supreme_gold.db');
    expect(fullSnapshot.selfAudit.readOnlyOnOperationalDb).toBe(true);
  });
});
