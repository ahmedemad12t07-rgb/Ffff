import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * Phase 0 Payload-First Security Rule Verification (Static AST & Dirty Dozen Assertions)
 * Verifies firestore.rules text enforces all Eight Pillars and blocks the Dirty Dozen patterns.
 */
export function runEmp004FirestoreRuleAudit(): { passed: boolean; checks: Array<{ name: string; ok: boolean }> } {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');

  const checks: Array<{ name: string; ok: boolean }> = [
    { name: 'Global default-deny catch-all present', ok: /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/.test(rulesText) },
    { name: 'Zero unverified custom claim role checks', ok: !rulesText.includes('request.auth.token.role') },
    { name: 'Verified email requirement enforced', ok: rulesText.includes('request.auth.token.email_verified == true') },
    { name: 'isValidId path hardening enforced', ok: rulesText.includes('function isValidId(id)') && rulesText.includes('id.size() <= 128') },
    { name: 'PII split private/public profile isolation', ok: rulesText.includes('/users/{userId}/private/{docId}') && rulesText.includes('request.auth.uid == userId') },
    { name: 'Audit logs immutable (update, delete: if false)', ok: /match \/emp004_audit_logs\/\{auditId\}[\s\S]*allow update, delete: if false;/.test(rulesText) },
    { name: 'Experiments delete forbidden (preserves negative findings)', ok: /match \/emp004_experiments\/\{researchId\}[\s\S]*allow delete: if false;/.test(rulesText) },
    { name: 'Change request self-approval blocked', ok: rulesText.includes('incoming().ownerUid != request.auth.uid') },
    { name: 'Indicator VALIDATED status restricted to Auditor', ok: rulesText.includes("(isAuditor() && incoming().diff(existing()).affectedKeys().hasOnly(['validationStatus', 'updatedAt']))") },
    { name: 'Strict request.time temporal integrity', ok: rulesText.includes('incoming().createdAt == request.time') && rulesText.includes('incoming().updatedAt == request.time') },
    { name: 'No blanket allow list: if isSignedIn()', ok: !/allow list:\s*if\s*isSignedIn\(\)\s*;/.test(rulesText) && !/allow read:\s*if\s*isSignedIn\(\)\s*;/.test(rulesText) },
    { name: 'Zero open read/write (if true)', ok: !/allow\s+(read|write|get|list|create|update|delete)\s*:\s*if\s+true/.test(rulesText) },
  ];

  for (const c of checks) {
    assert.ok(c.ok, `Security rule invariant failed: ${c.name}`);
  }
  return { passed: checks.every((c) => c.ok), checks };
}

if (process.env.VITEST) {
  describe('EMP-004 Firestore Security Rules Verification', () => {
    it('verifies all 12 Eight Pillars & Dirty Dozen security rule invariants', () => {
      const res = runEmp004FirestoreRuleAudit();
      expect(res.passed).toBe(true);
      expect(res.checks.every((c) => c.ok)).toBe(true);
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = runEmp004FirestoreRuleAudit();
  console.log('FIRESTORE_RULES_AUDIT:', res);
}
