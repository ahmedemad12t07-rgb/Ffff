import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { getUserPermissions } from '../../auth.ts';
import {
  computeDerivDemoOrderLevels,
  derivEngine,
  normalizeDerivAuthorizeAccount,
  sanitizeDerivWsUrl,
} from '../../engines/derivEngine.ts';
import {
  hasCanonicalCapability,
  matchesAllowedCanonicalRoles,
  normalizeCanonicalRole,
} from '../rbacVocabulary.ts';
import { hasEmp014Permission, mapRawRoleToEmp014Role } from '../../../EMP_014/security/rbac.ts';
import { hasEmp012Permission, mapInstitutionalRoleToEmp012Role } from '../../../EMP_012/services/governance/rbac.ts';
import { hasEmp013Permission, mapRawRoleToEmp013Role } from '../../../EMP_013/security/rbac.ts';

function extractMatchBlock(rules: string, collectionName: string): string {
  const anchor = `match /${collectionName}/`;
  const idx = rules.indexOf(anchor);
  if (idx === -1) return '';
  const pathParamEnd = rules.indexOf('}', idx);
  const bodyStart = rules.indexOf('{', pathParamEnd + 1);
  if (bodyStart === -1) return '';
  let depth = 0;
  for (let i = bodyStart; i < rules.length; i++) {
    if (rules[i] === '{') depth++;
    else if (rules[i] === '}') {
      depth--;
      if (depth === 0) return rules.slice(idx, i + 1);
    }
  }
  return '';
}

describe('Final Three-Defect Certification (NEW-004, NEW-015, NEW-018)', () => {
  beforeEach(() => {
    initDatabase();
  });

  describe('NEW-004: Deriv Authorization & Account Integrity', () => {
    const origOffline = process.env.OFFLINE_BUILD_MODE;
    const origToken = process.env.DERIV_API_TOKEN;

    afterEach(() => {
      if (origOffline === undefined) delete process.env.OFFLINE_BUILD_MODE;
      else process.env.OFFLINE_BUILD_MODE = origOffline;
      if (origToken === undefined) delete process.env.DERIV_API_TOKEN;
      else process.env.DERIV_API_TOKEN = origToken;
      (derivEngine as any).accountInfo = null;
      (derivEngine as any).cachedToken = null;
    });

    it('preserves balance = 0 and is_virtual = 0 while rejecting empty, array, boolean, null, and invalid inputs', () => {
      const zeroDemo = normalizeDerivAuthorizeAccount({
        loginid: 'VRTC100001',
        balance: 0,
        currency: 'USD',
        is_virtual: 1,
      });
      expect(zeroDemo.balance).toBe(0);
      expect(zeroDemo.is_virtual).toBe(1);

      const realAccount = normalizeDerivAuthorizeAccount({
        loginid: 'CR900123',
        balance: '0',
        currency: 'USD',
        is_virtual: 0,
      });
      expect(realAccount.balance).toBe(0);
      expect(realAccount.is_virtual).toBe(0);

      const realBoolAccount = normalizeDerivAuthorizeAccount({
        loginid: 'CR900124',
        balance: 1250.5,
        is_virtual: false,
      });
      expect(realBoolAccount.is_virtual).toBe(0);
      expect(realBoolAccount.balance).toBe(1250.5);

      for (const badAuth of [null, undefined, [], 'invalid', {}]) {
        expect(() => normalizeDerivAuthorizeAccount(badAuth as any)).toThrow(/DERIV_INVALID_ACCOUNT/);
      }

      for (const badBalance of [undefined, null, '', '   ', true, false, [], [0], {}, -1, NaN, Infinity, 'abc']) {
        expect(() =>
          normalizeDerivAuthorizeAccount({ loginid: 'VRTC1', balance: badBalance, is_virtual: 1 })
        ).toThrow(/DERIV_INVALID_BALANCE/);
      }

      for (const badVirtual of [undefined, null, '', 'yes', 2, -1, {}]) {
        expect(() =>
          normalizeDerivAuthorizeAccount({ loginid: 'VRTC1', balance: 100, is_virtual: badVirtual })
        ).toThrow(/DERIV_INVALID_ACCOUNT_TYPE/);
      }
    });

    it('enforces BUY/SELL SL & TP directional validity and rejects invalid/inverted/non-positive levels', () => {
      const buy = computeDerivDemoOrderLevels('BUY', 2700, 50, 100);
      expect(buy.stopLoss).toBe(2695);
      expect(buy.takeProfit).toBe(2710);
      expect(buy.stopLoss!).toBeLessThan(2700);
      expect(buy.takeProfit!).toBeGreaterThan(2700);

      const sell = computeDerivDemoOrderLevels('SELL', 2700, 50, 100);
      expect(sell.stopLoss).toBe(2705);
      expect(sell.takeProfit).toBe(2690);
      expect(sell.stopLoss!).toBeGreaterThan(2700);
      expect(sell.takeProfit!).toBeLessThan(2700);

      expect(() => computeDerivDemoOrderLevels('BUY', 0, 50, 100)).toThrow(/DERIV_INVALID_SPOT_PRICE/);
      expect(() => computeDerivDemoOrderLevels('BUY', 2700, -10, 100)).toThrow(/DERIV_INVALID_SL/);
      expect(() => computeDerivDemoOrderLevels('BUY', 2700, 50, 0)).toThrow(/DERIV_INVALID_TP/);
      expect(() => computeDerivDemoOrderLevels('BUY', 1, 20, 20)).toThrow(/DERIV_INVALID_SL/);
    });

    it('strictly blocks demo trade execution on real accounts, non-VRT loginids, and zero-balance accounts', async () => {
      (derivEngine as any).accountInfo = normalizeDerivAuthorizeAccount({
        loginid: 'CR998877',
        balance: 5000,
        is_virtual: 0,
      });
      await expect(derivEngine.executeDemoTrade({ direction: 'BUY', amount: 10 })).rejects.toThrow(/ليس حساباً تجريبياً/);

      // Even if is_virtual === 1 is spoofed, loginid without VRT prefix must still be blocked
      (derivEngine as any).accountInfo = normalizeDerivAuthorizeAccount({
        loginid: 'CR998877',
        balance: 5000,
        is_virtual: 1,
      });
      await expect(derivEngine.executeDemoTrade({ direction: 'BUY', amount: 10 })).rejects.toThrow(/VRT/);

      // Balance = 0 must reject stake > 0 instead of synthesizing 10000 balance
      (derivEngine as any).accountInfo = normalizeDerivAuthorizeAccount({
        loginid: 'VRTC998877',
        balance: 0,
        is_virtual: 1,
      });
      await expect(derivEngine.executeDemoTrade({ direction: 'BUY', amount: 10 })).rejects.toThrow(
        /DERIV_INSUFFICIENT_BALANCE/
      );
    });

    it('clears stale accountInfo when authorization is invoked without token or fails in offline mode, and blocks insecure/non-Deriv WS URLs', async () => {
      (derivEngine as any).accountInfo = normalizeDerivAuthorizeAccount({
        loginid: 'VRTC555',
        balance: 250,
        is_virtual: 1,
      });
      delete process.env.DERIV_API_TOKEN;
      (derivEngine as any).cachedToken = '';
      db.prepare(`DELETE FROM institution_settings WHERE key IN ('deriv_api_token', 'OFFLINE_BUILD_MODE', 'offline_build_mode')`).run();
      process.env.OFFLINE_BUILD_MODE = 'false';

      const noTok = await derivEngine.authorize('');
      expect(noTok.success).toBe(false);
      expect(derivEngine.getStatus().connected).toBe(false);
      expect(derivEngine.getStatus().account).toBeNull();

      (derivEngine as any).accountInfo = normalizeDerivAuthorizeAccount({
        loginid: 'VRTC555',
        balance: 250,
        is_virtual: 1,
      });
      process.env.OFFLINE_BUILD_MODE = 'true';
      const offRes = await derivEngine.authorize('DUMMY_TOKEN');
      expect(offRes.success).toBe(false);
      expect(offRes.offlineMode).toBe(true);
      expect(derivEngine.getStatus().connected).toBe(false);

      expect(() => sanitizeDerivWsUrl('ws://api.derivws.com/websockets/v3')).toThrow(/DERIV_WS_INSECURE_PROTOCOL/);
      expect(() => sanitizeDerivWsUrl('wss://evil.example.com/ws')).toThrow(/DERIV_WS_HOST_BLOCKED/);
    });
  });

  describe('NEW-015: Firestore Security Rules Hardening & Verification Readiness', () => {
    const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8')) as {
      entities: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
      firestore: Record<string, unknown>;
    };

    it('enforces global default-deny, verified email gate, no blanket reads/writes, and no Auditor writes to system_settings', () => {
      expect(rulesSrc).toMatch(/match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
      expect(rulesSrc).toContain('request.auth.token.email_verified == true');
      expect(rulesSrc).not.toMatch(/allow\s+(read|write|get|list|create|update|delete)\s*:\s*if\s+true/);
      expect(rulesSrc).not.toMatch(/allow\s+list:\s*if\s+isSignedIn\(\)\s*;/);

      const settingsBlock = extractMatchBlock(rulesSrc, 'system_settings');
      expect(settingsBlock).toContain('allow create, update: if isAdmin() && isValidId(docId);');
      expect(settingsBlock).toContain('allow delete: if false;');
      expect(settingsBlock).not.toContain('allow write: if (isAdmin() || isAuditor())');
    });

    it('hardens /audit_logs with role gate, payload validator, actorUid & request.time lock, and immutability', () => {
      const auditBlock = extractMatchBlock(rulesSrc, 'audit_logs');
      expect(auditBlock).toContain('allow get: if isInstitutionalReader() && isValidId(docId);');
      expect(auditBlock).toContain('allow list: if isAuditor() || isAdmin();');
      expect(auditBlock).toContain('allow create: if (isAuditor() || isAdmin()) && isValidId(docId)');
      expect(auditBlock).toContain('isValidCoreAuditLog(incoming())');
      expect(auditBlock).toContain('incoming().auditId == docId');
      expect(auditBlock).toContain('incoming().createdAt == request.time;');
      expect(auditBlock).toContain('allow update, delete: if false;');
      expect(rulesSrc).toContain('data.actorUid == request.auth.uid');
    });

    it('hardens all /emp014_* rules against cross-user role reads, VIEWER/non-auditor writes, update field tampering, and finding deletion', () => {
      const rolesBlock = extractMatchBlock(rulesSrc, 'emp014_roles');
      expect(rolesBlock).toContain('allow get: if isVerifiedUser() && isValidId(userId) && (request.auth.uid == userId || isEmp014Founder() || isEmp014Auditor());');
      expect(rolesBlock).toContain('allow create: if isEmp014Founder() && isValidId(userId)');
      expect(rolesBlock).toContain('isValidEmp014RoleAssignment(incoming())');
      expect(rolesBlock).toContain("affectedKeys().hasOnly(['role', 'assignedBy', 'updatedAt'])");
      expect(rolesBlock).toContain('allow delete: if false;');

      const tasksBlock = extractMatchBlock(rulesSrc, 'emp014_tasks');
      expect(tasksBlock).toContain('isValidEmp014Task(incoming())');
      expect(tasksBlock).toContain('allow update, delete: if false;');

      const findingsBlock = extractMatchBlock(rulesSrc, 'emp014_findings');
      expect(findingsBlock).toContain('isValidEmp014Finding(incoming())');
      expect(findingsBlock).toContain('incoming().findingId == existing().findingId');
      expect(findingsBlock).toContain('incoming().ownerUid == existing().ownerUid');
      expect(findingsBlock).toContain('incoming().createdAt == existing().createdAt');
      expect(findingsBlock).toContain("affectedKeys().hasOnly(['title', 'severity', 'status', 'updatedAt'])");
      expect(findingsBlock).toContain('allow delete: if false;');

      const reportsBlock = extractMatchBlock(rulesSrc, 'emp014_reports');
      expect(reportsBlock).toContain('isValidEmp014Report(incoming())');
      expect(reportsBlock).toContain('allow update, delete: if false;');

      const logsBlock = extractMatchBlock(rulesSrc, 'emp014_audit_logs');
      expect(logsBlock).toContain('isValidEmp014AuditLog(incoming())');
      expect(logsBlock).toContain('incoming().actorUid == request.auth.uid');
      expect(logsBlock).toContain('allow update, delete: if false;');

      // Ensure emp014Role defaults to READ_ONLY_AUDITOR which is excluded from isEmp014Auditor()
      expect(rulesSrc).toContain("emp014Role() in ['CEO', 'MGR_004', 'AUDITOR_EMP014']");
      expect(rulesSrc).toContain("hasEmp014RoleDoc() ? get(/databases/$(database)/documents/emp014_roles/$(request.auth.uid)).data.role : 'READ_ONLY_AUDITOR'");

      // Confirm alignment with firebase-blueprint.json EMP-014 definitions
      for (const pathKey of ['/emp014_roles/{userId}', '/emp014_tasks/{taskId}', '/emp014_findings/{findingId}', '/emp014_reports/{reportId}', '/emp014_audit_logs/{auditId}']) {
        expect(blueprint.firestore[pathKey]).toBeTruthy();
      }
    });
  });

  describe('NEW-018: Firestore / SQLite RBAC Consistency & Fail-Closed Parity', () => {
    it('normalizes SQLite and Firestore role aliases case-insensitively and falls back strictly to VIEWER / READ_ONLY', () => {
      const cases: Array<[string, string]> = [
        ['SUPER ADMIN', 'SUPER_ADMIN'],
        ['super_admin', 'SUPER_ADMIN'],
        ['SYS_ADMIN', 'SUPER_ADMIN'],
        ['SYSTEM_ADMIN', 'SUPER_ADMIN'],
        ['FOUNDER', 'SUPER_ADMIN'],
        ['INSTITUTION_ADMIN', 'SUPER_ADMIN'],
        ['CEO-001', 'CEO'],
        ['CEO_001', 'CEO'],
        ['MGR-004', 'AUDIT_DIRECTOR'],
        ['mgr_004', 'AUDIT_DIRECTOR'],
        ['auditor', 'AUDITOR'],
        ['AUDITOR_READ_ONLY', 'AUDITOR'],
        ['INDEPENDENT_AUDITOR', 'AUDITOR'],
        ['AUDITOR_EMP014', 'EMP_014'],
        ['RISK OFFICER', 'RISK_OFFICER'],
        ['RISK_MANAGER', 'RISK_OFFICER'],
        ['MGR_003', 'RISK_DIRECTOR'],
        ['EMPLOYEE_006', 'EMP_006'],
        ['EMPLOYEE_007', 'EMP_007'],
        ['EMPLOYEE_009', 'EMP_009'],
        ['EXECUTION_MONITOR', 'EMP_013'],
        ['TEST_ENGINEER', 'EMP_015'],
        ['READ_ONLY_REVIEWER', 'VIEWER'],
        ['READ_ONLY_AUDITOR', 'VIEWER'],
        ['READ_ONLY_VIEWER', 'VIEWER'],
        ['MANAGER_READER', 'VIEWER'],
        ['CONSUMER', 'VIEWER'],
      ];

      for (const [input, expected] of cases) {
        expect(normalizeCanonicalRole(input)).toBe(expected);
      }

      for (const corrupt of ['', '   ', null, undefined, 'NON_CEO', 'FAKE_ADMIN', 'SUPERUSER_999', 12345]) {
        expect(normalizeCanonicalRole(corrupt)).toBe('VIEWER');
        expect(hasCanonicalCapability(corrupt, 'WRITE')).toBe(false);
        expect(hasCanonicalCapability(corrupt, 'EXECUTE')).toBe(false);
        expect(hasCanonicalCapability(corrupt, 'ADMIN')).toBe(false);
        expect(hasCanonicalCapability(corrupt, 'AUDIT')).toBe(false);
      }
    });

    it('enforces VIEWER zero-write and AUDITOR zero-unauthorized-write/execute parity across SQLite permissions and module guards', () => {
      const viewerPerms = new Set(getUserPermissions('VIEWER'));
      expect(viewerPerms.has('manage_settings')).toBe(false);
      expect(viewerPerms.has('manage_users')).toBe(false);
      expect(viewerPerms.has('issue_decisions')).toBe(false);
      expect(viewerPerms.has('audit_actions')).toBe(false);
      expect(viewerPerms.has('override_risk')).toBe(false);

      const auditorPerms = new Set(getUserPermissions('AUDITOR'));
      expect(auditorPerms.has('audit_actions')).toBe(true);
      expect(auditorPerms.has('manage_settings')).toBe(false);
      expect(auditorPerms.has('manage_users')).toBe(false);
      expect(auditorPerms.has('manage_strategies')).toBe(false);
      expect(auditorPerms.has('trigger_kill_switch')).toBe(false);
      expect(auditorPerms.has('override_risk')).toBe(false);

      for (const auditorAlias of ['AUDITOR', 'MGR-004', 'MGR_004', 'AUDIT_DIRECTOR', 'INDEPENDENT_AUDITOR']) {
        expect(hasCanonicalCapability(auditorAlias, 'AUDIT')).toBe(true);
        expect(hasCanonicalCapability(auditorAlias, 'WRITE')).toBe(false);
        expect(hasCanonicalCapability(auditorAlias, 'EXECUTE')).toBe(false);
        expect(hasCanonicalCapability(auditorAlias, 'ADMIN')).toBe(false);
      }

      // Verify EMP-014, EMP-012, EMP-013 module RBACs enforce Deny-by-Default for corrupt/VIEWER roles
      expect(mapRawRoleToEmp014Role('UNKNOWN_ROLE')).toBe('READ_ONLY_AUDITOR');
      expect(mapRawRoleToEmp014Role('VIEWER')).toBe('READ_ONLY_AUDITOR');
      expect(hasEmp014Permission('UNKNOWN_ROLE', 'UPLOAD_EVIDENCE')).toBe(false);
      expect(hasEmp014Permission('VIEWER', 'CREATE_FINDING')).toBe(false);
      expect(hasEmp014Permission('AUDITOR_EMP014', 'DELETE_FINDING')).toBe(false);
      expect(hasEmp014Permission('MGR-004', 'CREATE_FINDING')).toBe(true);

      expect(mapInstitutionalRoleToEmp012Role('UNKNOWN_ROLE')).toBe('VIEWER');
      expect(hasEmp012Permission('AUDITOR', 'IMPORT_DATASET')).toBe(false);
      expect(hasEmp012Permission('MGR_004', 'APPROVE_GATE_MGR004')).toBe(true);

      expect(mapRawRoleToEmp013Role('UNKNOWN_ROLE')).toBe('READ_ONLY_VIEWER');
      expect(hasEmp013Permission('AUDITOR', 'TRANSITION_ORDER')).toBe(false);
      expect(hasEmp013Permission('MGR_004', 'VERIFY_EVIDENCE')).toBe(true);

      expect(matchesAllowedCanonicalRoles('  mgr-004 ', ['AUDIT_DIRECTOR'])).toBe(true);
      expect(matchesAllowedCanonicalRoles('NON_ADMIN', ['SUPER_ADMIN'])).toBe(false);
    });
  });
});
