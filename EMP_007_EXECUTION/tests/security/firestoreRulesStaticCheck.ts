/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Pure runtime-safe static audit of firestore.rules (no Vitest dependency).
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Emp007RulesStaticAudit {
  rulesFileExists: boolean;
  hasDefaultDeny: boolean;
  hasVerifiedUserGate: boolean;
  allCollectionsProtected: boolean;
  missingCollections: string[];
  hasSelfApprovalSeparation: boolean;
  hasImmutableAuditAndDatasets: boolean;
}

const REQUIRED_EMP007_COLLECTIONS = [
  'emp007_roles',
  'emp007_instrument_specs',
  'emp007_datasets',
  'emp007_experiments',
  'emp007_reports',
  'emp007_audit_logs',
  'emp007_failure_records',
];

export function verifyEmp007FirestoreRulesStatic(repoRoot = process.cwd()): Emp007RulesStaticAudit {
  const rulesPath = path.join(repoRoot, 'firestore.rules');
  const exists = fs.existsSync(rulesPath);
  if (!exists) {
    return {
      rulesFileExists: false,
      hasDefaultDeny: false,
      hasVerifiedUserGate: false,
      allCollectionsProtected: false,
      missingCollections: REQUIRED_EMP007_COLLECTIONS,
      hasSelfApprovalSeparation: false,
      hasImmutableAuditAndDatasets: false,
    };
  }
  const src = fs.readFileSync(rulesPath, 'utf8');
  const missingCollections = REQUIRED_EMP007_COLLECTIONS.filter(
    (c) => !src.includes(`match /${c}/{`)
  );
  return {
    rulesFileExists: true,
    hasDefaultDeny: src.includes('match /{document=**}') && src.includes('allow read, write: if false;'),
    hasVerifiedUserGate: src.includes('request.auth.token.email_verified == true'),
    allCollectionsProtected: missingCollections.length === 0,
    missingCollections,
    hasSelfApprovalSeparation: src.includes('incoming().ownerUid != request.auth.uid'),
    hasImmutableAuditAndDatasets:
      src.includes('match /emp007_datasets/{datasetId}') &&
      src.includes('match /emp007_audit_logs/{auditId}') &&
      src.includes('allow update, delete: if false;'),
  };
}
