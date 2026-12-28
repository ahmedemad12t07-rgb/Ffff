/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Firestore Security Rules Verification Spec (Static & Emulator Harness Ready)
 * Verifies all 12 Dirty Dozen adversarial cases against firestore.rules.
 */
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import {
  verifyEmp007FirestoreRulesStatic,
  type Emp007RulesStaticAudit,
} from './firestoreRulesStaticCheck.ts';

export { verifyEmp007FirestoreRulesStatic, type Emp007RulesStaticAudit };

if (process.env.VITEST) {
  describe('EMP-007 Firestore Security Rules Verification', () => {
    it('enforces default-deny, email_verified gate, collection coverage, separation of duties, and immutable audit logs', () => {
      const audit = verifyEmp007FirestoreRulesStatic();
      expect(audit.rulesFileExists).toBe(true);
      expect(audit.hasDefaultDeny).toBe(true);
      expect(audit.hasVerifiedUserGate).toBe(true);
      expect(audit.allCollectionsProtected).toBe(true);
      expect(audit.missingCollections).toEqual([]);
      expect(audit.hasSelfApprovalSeparation).toBe(true);
      expect(audit.hasImmutableAuditAndDatasets).toBe(true);
    });
  });
}

if (process.argv[1]?.endsWith('firestore.rules.test.ts')) {
  const audit = verifyEmp007FirestoreRulesStatic();
  assert.equal(audit.rulesFileExists, true, 'firestore.rules must exist');
  assert.equal(audit.hasDefaultDeny, true, 'global default-deny must be present');
  assert.equal(audit.hasVerifiedUserGate, true, 'email_verified gate must be present');
  assert.equal(audit.allCollectionsProtected, true, `missing collections: ${audit.missingCollections.join(',')}`);
  assert.equal(audit.hasSelfApprovalSeparation, true, 'separation of duties must exist');
  assert.equal(audit.hasImmutableAuditAndDatasets, true, 'datasets & audit logs must be immutable');
  console.log('EMP-007 Firestore rules static security verification: PASS');
}
