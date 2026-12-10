/**
 * EMP-014 – Institutional RBAC & Separation of Duties Security
 * Roles: FOUNDER | CEO | MGR_004 | AUDITOR_EMP014 | MGR_001 | MGR_002 | MGR_003 | EMPLOYEE | READ_ONLY_AUDITOR
 */
import type { Emp014Role } from '../config/constants.ts';

export type Emp014Permission =
  | 'READ_AUDIT'
  | 'CREATE_AUDIT_TASK'
  | 'REGISTER_CLAIM'
  | 'UPLOAD_EVIDENCE'
  | 'RUN_ENGINES'
  | 'CREATE_FINDING'
  | 'UPDATE_FINDING_STATUS'
  | 'DELETE_FINDING'
  | 'EXECUTE_RETEST'
  | 'GENERATE_REPORT'
  | 'MANAGE_SETTINGS';

const ROLE_MATRIX: Record<Emp014Role, Emp014Permission[]> = {
  FOUNDER: [
    'READ_AUDIT',
    'CREATE_AUDIT_TASK',
    'REGISTER_CLAIM',
    'UPLOAD_EVIDENCE',
    'RUN_ENGINES',
    'CREATE_FINDING',
    'UPDATE_FINDING_STATUS',
    'DELETE_FINDING',
    'EXECUTE_RETEST',
    'GENERATE_REPORT',
    'MANAGE_SETTINGS',
  ],
  CEO: [
    'READ_AUDIT',
    'CREATE_AUDIT_TASK',
    'REGISTER_CLAIM',
    'UPLOAD_EVIDENCE',
    'RUN_ENGINES',
    'CREATE_FINDING',
    'UPDATE_FINDING_STATUS',
    'EXECUTE_RETEST',
    'GENERATE_REPORT',
    'MANAGE_SETTINGS',
  ], // CEO cannot delete findings
  MGR_004: [
    'READ_AUDIT',
    'CREATE_AUDIT_TASK',
    'REGISTER_CLAIM',
    'UPLOAD_EVIDENCE',
    'RUN_ENGINES',
    'CREATE_FINDING',
    'UPDATE_FINDING_STATUS',
    'EXECUTE_RETEST',
    'GENERATE_REPORT',
    'MANAGE_SETTINGS',
  ], // MGR_004 cannot delete findings
  AUDITOR_EMP014: [
    'READ_AUDIT',
    'CREATE_AUDIT_TASK',
    'REGISTER_CLAIM',
    'UPLOAD_EVIDENCE',
    'RUN_ENGINES',
    'CREATE_FINDING',
    'UPDATE_FINDING_STATUS',
    'EXECUTE_RETEST',
    'GENERATE_REPORT',
  ],
  MGR_001: ['READ_AUDIT', 'REGISTER_CLAIM', 'UPLOAD_EVIDENCE', 'GENERATE_REPORT'],
  MGR_002: ['READ_AUDIT', 'REGISTER_CLAIM', 'UPLOAD_EVIDENCE', 'GENERATE_REPORT'],
  MGR_003: ['READ_AUDIT', 'REGISTER_CLAIM', 'UPLOAD_EVIDENCE', 'GENERATE_REPORT'],
  EMPLOYEE: ['READ_AUDIT', 'UPLOAD_EVIDENCE'],
  READ_ONLY_AUDITOR: ['READ_AUDIT', 'GENERATE_REPORT'],
};

export function mapRawRoleToEmp014Role(rawRole: string | undefined): Emp014Role {
  const upper = String(rawRole || '').toUpperCase().trim();
  if (upper === 'FOUNDER' || upper === 'SUPER ADMIN') return 'FOUNDER';
  if (upper === 'CEO' || upper === 'CEO-001' || upper === 'OWNER') return 'CEO';
  if (upper === 'MGR_004' || upper === 'AUDIT DIRECTOR') return 'MGR_004';
  if (upper === 'AUDITOR_EMP014' || upper === 'EMP-014' || upper === 'AUDITOR') return 'AUDITOR_EMP014';
  if (upper === 'MGR_001') return 'MGR_001';
  if (upper === 'MGR_002') return 'MGR_002';
  if (upper === 'MGR_003' || upper === 'RISK MANAGER') return 'MGR_003';
  if (upper === 'READ_ONLY_AUDITOR') return 'READ_ONLY_AUDITOR';
  return 'EMPLOYEE';
}

export function hasEmp014Permission(rawRole: string | undefined, perm: Emp014Permission): boolean {
  const mapped = mapRawRoleToEmp014Role(rawRole);
  if (perm === 'DELETE_FINDING' && mapped !== 'FOUNDER') {
    return false; // Absolute protection: findings can never be deleted except by FOUNDER
  }
  return ROLE_MATRIX[mapped].includes(perm);
}
