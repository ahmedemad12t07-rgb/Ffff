import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  verifyEmp008FirestoreRulesStatic,
  type Emp008RulesAuditResult,
} from '../../backend/security/verifyFirestoreRules.ts';

export { verifyEmp008FirestoreRulesStatic, type Emp008RulesAuditResult };

if (process.env.VITEST) {
  describe('EMP-008 Firestore Security Rules & Dirty Dozen Matrix', () => {
    it('passes all 12 EMP-008 Dirty Dozen Firestore rule invariants', () => {
      const res = verifyEmp008FirestoreRulesStatic();
      expect(res.checkedPayloads).toBe(12);
      expect(res.passed).toBe(true);
    });
  });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const res = verifyEmp008FirestoreRulesStatic();
  for (const c of res.checks) {
    if (!c.passed) {
      console.error(`FAIL ${c.id} (${c.name}): ${c.detail}`);
    }
  }
  if (!res.passed) {
    console.error('EMP-008 Firestore rules static security verification: FAIL');
    process.exit(1);
  }
  console.log(`EMP-008 Firestore rules static security verification: PASS (${res.checkedPayloads}/12 Dirty Dozen invariants verified)`);
}
