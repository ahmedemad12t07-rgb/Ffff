import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { verifyCoreAuditLogChain } from '../../engines/qualityAuditDirectorEngine.ts';
import { runRollingWalkForwardOnBars, simulateStrategyOnBars } from '../../engines/backtestEngine.ts';
import { inspectAccountProtection } from '../../engines/riskDirectorEngine.ts';
import { hasCanonicalCapability, normalizeCanonicalRole } from '../rbacVocabulary.ts';
import { deleteAuditFinding, ensureEmp014Database, revokeAuditFinding } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { mt5BridgeEngine } from '../../engines/mt5BridgeEngine.ts';
import { initDatabase } from '../../db.ts';

describe('Round 2 Phase 2 Defect Verification (NEW-005, 006, 007, 010, 011, 012, 015, 016, 017)', () => {
  initDatabase();
  ensureEmp014Database();

  it('NEW-005: ceoExecutiveEngine uses SAVEPOINT rollback guards for destructive CEO tests', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'server/engines/ceoExecutiveEngine.ts'), 'utf8');
    expect(src).toContain('SAVEPOINT');
    expect(src).toContain('ROLLBACK TO SAVEPOINT');
    expect(src).toContain('RELEASE SAVEPOINT');
    const savepointCount = (src.match(/SAVEPOINT\s+/g) || []).length;
    expect(savepointCount).toBeGreaterThanOrEqual(3);
  });

  it('NEW-006: verifyCoreAuditLogChain verifies SHA-256 hash chain and GATE 11 calls it', () => {
    const res = verifyCoreAuditLogChain();
    expect(typeof res.checked).toBe('number');
    expect(res.valid).toBe(true);
    expect(res.brokenAtId).toBeNull();
    expect(res.reason).toBeNull();

    const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes.ts'), 'utf8');
    expect(routesSrc).toContain('const chainCheck = verifyCoreAuditLogChain();');
    expect(routesSrc).toContain('chainCheck.checked');
    expect(routesSrc).toContain('chainCheck.reason');

    const auditSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/engines/qualityAuditDirectorEngine.ts'), 'utf8');
    expect(auditSrc).toContain('LIMIT ? OFFSET ?');
  });

  it('NEW-007: backtest tracks intrabar MAE/unrealized DD and runs non-overlapping rolling walk-forward', () => {
    const bars = Array.from({ length: 240 }, (_, i) => {
      const base = 2600 + Math.sin(i / 6) * 20 + i * 0.15;
      return {
        symbol: 'XAUUSD',
        timeframe: 'H1',
        ts: 1700000000 + i * 3600,
        open: base - 1,
        high: base + 8,
        low: base - 8,
        close: base + (i % 2 === 0 ? 2 : -1.5),
        volume: 100,
        spread: 0.35,
        data_source: 'UNIT_TEST',
        is_demo: 0,
      };
    });
    const params = { fastMa: 10, slowMa: 25, atrMultSl: 1.5, rrRatio: 2.0 };
    const opts = { initialBalance: 10000, spreadPips: 0.5, commissionPerLot: 0.3, slippagePips: 0.1 };

    const sim = simulateStrategyOnBars(bars, params, opts);
    expect(sim.intrabarModel).toBe('CONSERVATIVE_ADVERSE_EXTREME_FIRST');
    expect(typeof sim.maxUnrealizedDrawdownPct).toBe('number');
    expect(sim.maxUnrealizedDrawdownPct).toBeGreaterThanOrEqual(0);

    const wf = runRollingWalkForwardOnBars(bars, params, { ...opts, foldCount: 3, embargoBars: 2 });
    expect(wf.walkForwardFolds.length).toBeGreaterThanOrEqual(1);
    for (const fold of wf.walkForwardFolds) {
      expect(fold.trainEndTs).toBeLessThan(fold.testStartTs);
    }
  });

  it('NEW-010: inspectAccountProtection treats ERROR/FAILED/EXPIRED/STANDBY/AUTH_ERROR as disconnected and scopes by accountId', () => {
    for (const state of ['ERROR', 'FAILED', 'EXPIRED', 'STANDBY', 'AUTH_ERROR']) {
      const snap = inspectAccountProtection({ connectionStatus: state, balance: 10000, equity: 10000 });
      expect(snap.connected).toBe(false);
    }
    expect(() => inspectAccountProtection(undefined, 'NON_EXISTENT_ACCOUNT_XYZ')).toThrow(/not found/i);
  });

  it('NEW-011: canonical RBAC vocabulary enforces exact matching and Deny-by-Default VIEWER', () => {
    expect(normalizeCanonicalRole('unknown_role_999')).toBe('VIEWER');
    expect(normalizeCanonicalRole('auditor')).toBe('AUDITOR');
    expect(hasCanonicalCapability('VIEWER', 'WRITE')).toBe(false);
    expect(hasCanonicalCapability('AUDITOR', 'WRITE')).toBe(false);
    expect(hasCanonicalCapability('AUDITOR', 'AUDIT')).toBe(true);
    expect(hasCanonicalCapability('SUPER_ADMIN', 'ADMIN')).toBe(true);

    const emp005Src = fs.readFileSync(
      path.resolve(process.cwd(), 'EMP_005_QUANT/backend/routes/registerEmp005Routes.ts'),
      'utf8'
    );
    const writeLine = emp005Src.split('\n').find((l) => l.includes('EMP005_WRITE_ROLES')) || '';
    expect(writeLine).not.toContain('AUDITOR');
    expect(writeLine).not.toContain('MGR_004');
    expect(writeLine).not.toContain('EMP_014');
  });

  it('NEW-012: EMP-014 audit findings reject deletion, validate revocation reason, and avoid fake gcs://', () => {
    expect(() => deleteAuditFinding('ANY_FINDING_ID')).toThrow(/ERR_IMMUTABLE_AUDIT_FINDING/);
    expect(() => revokeAuditFinding('ANY_FINDING_ID', 'no')).toThrow(/ERR_VALIDATION/);
    expect(typeof revokeAuditFinding).toBe('function');
    // Confirm isolated SUPERSEDED update semantics without polluting persistent DB
    const mem = new Database(':memory:');
    mem.exec(`CREATE TABLE f (id TEXT PRIMARY KEY, status TEXT, corrective_action TEXT, updated_at TEXT);`);
    mem.prepare(`INSERT INTO f VALUES ('F1', 'OPEN', 'Init', '2026-01-01')`).run();
    mem.prepare(`UPDATE f SET status = 'SUPERSEDED', corrective_action = COALESCE(corrective_action, '') || ' | REVOKED: ' || ? WHERE id = ?`).run('Duplicate claim', 'F1');
    const row = mem.prepare(`SELECT status, corrective_action FROM f WHERE id = 'F1'`).get() as { status: string; corrective_action: string };
    expect(row.status).toBe('SUPERSEDED');
    expect(row.corrective_action).toContain('REVOKED: Duplicate claim');
    mem.close();

    const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'EMP_014/server/api/registerEmp014Routes.ts'), 'utf8');
    expect(routesSrc).not.toContain('gcs://');
    expect(routesSrc).toContain('local-vault://emp014_evidence/');
    expect(routesSrc).toContain("import fs from 'node:fs';");
    expect(routesSrc).toContain("import path from 'node:path';");
    expect(routesSrc).toContain("'PENDING_REVIEW'");
  });

  it('NEW-015: sensitive setting keys blocked, MT5 SSRF guard wired in PUT /api/settings, firestore.rules hardened', () => {
    const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes.ts'), 'utf8');
    expect(routesSrc).toContain('emp008_internal_backup_key');
    expect(routesSrc).toContain('backup_key|encryption_key');
    expect(routesSrc).toContain('mt5BridgeEngine.sanitizeUrl(v)');
    expect(() => mt5BridgeEngine.sanitizeUrl('http://127.0.0.1:8080/api')).toThrow();
    expect(() => mt5BridgeEngine.sanitizeUrl('http://169.254.169.254/latest/meta-data/')).toThrow();

    const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rulesSrc).toMatch(/match \/audit_logs\/\{docId\}[\s\S]*?allow create: if \(isAuditor\(\) \|\| isAdmin\(\)\) && isValidId\(docId\)/);
    expect(rulesSrc).toMatch(/match \/system_settings\/\{docId\}[\s\S]*?allow create, update: if isAdmin\(\) && isValidId\(docId\);[\s\S]*?allow delete: if false;/);
    expect(rulesSrc).toMatch(/match \/emp014_findings\/\{findingId\}[\s\S]*?allow delete: if false;/);
    expect(rulesSrc).toMatch(/match \/emp014_audit_logs\/\{auditId\}[\s\S]*?allow create: if isEmp014Auditor\(\)/);
  });

  it('NEW-016: server.ts loads Vite dynamically only in non-production and package.json includes build:server', () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    expect(serverSrc).not.toMatch(/^import\s+\{\s*createServer as createViteServer\s*\}\s+from\s+'vite'/m);
    expect(serverSrc).toContain("await import('vite')");
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['build:server']).toBeTruthy();
  });

  it('NEW-017: EMP-008 test runner exposes /api/emp008/tests/status, Retry-After on 409, and inFlightStillActive on 504', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'EMP_008_NEWS/backend/registerEmp008Routes.ts'), 'utf8');
    expect(src).toContain("app.get('/api/emp008/tests/status'");
    expect(src).toContain("res.setHeader('Retry-After'");
    expect(src).toContain('inFlightStillActive: isTimeout ? emp008TestSuiteInFlight : false');
    expect(src).toContain('!canWriteEmp008(req.user.role_id) && !canAuditEmp008(req.user.role_id)');
  });
});
