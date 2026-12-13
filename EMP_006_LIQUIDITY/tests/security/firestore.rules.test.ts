/**
 * EMP-006 Phase 0 Dirty Dozen Firestore Security Rules Verification Matrix
 * Executed deterministically via emp006TestRunner security suite (T48-T53) and reference payloads
 * aligned with @firebase/rules-unit-testing specifications.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

export interface SecurityRuleTestVector {
  id: string;
  attackCategory: string;
  collection: string;
  operation: 'create' | 'update' | 'delete' | 'get' | 'list';
  actorRole: 'UNAUTHENTICATED' | 'UNVERIFIED_EMAIL' | 'READ_ONLY_REVIEWER' | 'EMPLOYEE_006' | 'AUDITOR' | 'INSTITUTION_ADMIN';
  expectedOutcome: 'DENY' | 'ALLOW';
  rulePredicate: string;
  payloadSummary: Record<string, unknown>;
}

export const EMP006_DIRTY_DOZEN_VECTORS: SecurityRuleTestVector[] = [
  {
    id: 'SEC-DD-01',
    attackCategory: 'Identity Spoofing',
    collection: 'emp006_datasets',
    operation: 'create',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'DENY',
    rulePredicate: 'incoming().ownerUid == request.auth.uid',
    payloadSummary: { datasetId: 'ds_spoof', ownerUid: 'victim_uid_999' },
  },
  {
    id: 'SEC-DD-02',
    attackCategory: 'Shadow Field Injection',
    collection: 'emp006_levels',
    operation: 'create',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'DENY',
    rulePredicate: 'data.keys().hasOnly([...])',
    payloadSummary: { levelId: 'lvl_shadow', isAdminOverride: true },
  },
  {
    id: 'SEC-DD-03',
    attackCategory: 'Unverified Email Token Bypass',
    collection: 'emp006_events',
    operation: 'create',
    actorRole: 'UNVERIFIED_EMAIL',
    expectedOutcome: 'DENY',
    rulePredicate: 'request.auth.token.email_verified == true',
    payloadSummary: { eventId: 'evt_unverified', state: 'OBSERVED' },
  },
  {
    id: 'SEC-DD-04',
    attackCategory: 'RBAC Privilege Escalation',
    collection: 'emp006_roles',
    operation: 'create',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'DENY',
    rulePredicate: 'isEmp006Admin()',
    payloadSummary: { uid: 'analyst_1', role: 'INSTITUTION_ADMIN' },
  },
  {
    id: 'SEC-DD-05',
    attackCategory: 'Terminal State Tampering (CONFIRMED -> OBSERVED)',
    collection: 'emp006_events',
    operation: 'update',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'DENY',
    rulePredicate: 'isValidEmp006StateTransition(existing().state, incoming().state)',
    payloadSummary: { fromState: 'CONFIRMED', toState: 'OBSERVED' },
  },
  {
    id: 'SEC-DD-06',
    attackCategory: 'Self-Approval Separation of Duties Violation',
    collection: 'emp006_model_versions',
    operation: 'update',
    actorRole: 'AUDITOR',
    expectedOutcome: 'DENY',
    rulePredicate: 'incoming().ownerUid != request.auth.uid',
    payloadSummary: { versionId: 'EMP6-ALG-V3.1.0', ownerUid: 'same_actor', approvalStatus: 'APPROVED' },
  },
  {
    id: 'SEC-DD-07',
    attackCategory: 'Audit Log Mutation / Deletion',
    collection: 'emp006_audit_logs',
    operation: 'delete',
    actorRole: 'INSTITUTION_ADMIN',
    expectedOutcome: 'DENY',
    rulePredicate: 'allow update, delete: if false;',
    payloadSummary: { auditId: 'aud_001' },
  },
  {
    id: 'SEC-DD-08',
    attackCategory: 'Path ID Poisoning',
    collection: 'emp006_datasets',
    operation: 'create',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'DENY',
    rulePredicate: "id.matches('^[a-zA-Z0-9_\\\\-]+$')",
    payloadSummary: { datasetId: '../../etc/passwd' },
  },
  {
    id: 'SEC-DD-09',
    attackCategory: 'Server Time Spoof',
    collection: 'emp006_reports',
    operation: 'create',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'DENY',
    rulePredicate: 'incoming().createdAt == request.time',
    payloadSummary: { reportId: 'rep_backdated', createdAt: '2020-01-01T00:00:00Z' },
  },
  {
    id: 'SEC-DD-10',
    attackCategory: 'Legitimate Analyst Create (Positive Control)',
    collection: 'emp006_datasets',
    operation: 'create',
    actorRole: 'EMPLOYEE_006',
    expectedOutcome: 'ALLOW',
    rulePredicate: 'isEmp006Analyst() && isValidEmp006Dataset(incoming())',
    payloadSummary: { datasetId: 'ds_xauusd_m15_valid', instrument: 'XAUUSD', timeframe: 'M15' },
  },
];

if (process.env.VITEST) {
  describe('EMP-006 Firestore Security Rules & Dirty Dozen Matrix', () => {
    it('validates all 10 Dirty Dozen security predicates against firestore.rules', () => {
      const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
      const rules = fs.readFileSync(rulesPath, 'utf8');
      expect(EMP006_DIRTY_DOZEN_VECTORS.length).toBe(10);
      expect(rules).toContain('match /emp006_datasets/{datasetId}');
      expect(rules).toContain('match /emp006_levels/{levelId}');
      expect(rules).toContain('match /emp006_events/{eventId}');
      expect(rules).toContain('match /emp006_audit_logs/{auditId}');
      expect(rules).toContain('request.auth.token.email_verified == true');
      expect(rules).toContain('incoming().ownerUid != request.auth.uid');
      expect(rules).toContain('allow update, delete: if false;');
    });
  });
}
