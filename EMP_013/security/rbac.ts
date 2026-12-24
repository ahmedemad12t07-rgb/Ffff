/**
 * EMP-013 – Institutional RBAC & Governance Enforcement
 * Maps institutional roles to EMP-013's 7 roles:
 * CEO | RISK_MANAGER | EXECUTION_MONITOR | INDEPENDENT_AUDITOR | TEST_ENGINEER | SYSTEM_ADMIN | READ_ONLY_VIEWER
 */
import type { Emp013Role } from '../config/constants.ts';

export type Emp013Permission =
  | 'READ_MONITOR'
  | 'SUBMIT_MONITOR_TASK'
  | 'TRANSITION_ORDER'
  | 'INGEST_FILL'
  | 'RUN_RECONCILIATION'
  | 'REGISTER_CONTRACT_SPEC'
  | 'SWITCH_MODE'
  | 'REQUEST_HALT'
  | 'APPLY_HALT'
  | 'REVIEW_HALT'
  | 'RESUME_EXECUTION'
  | 'RESOLVE_INCIDENT'
  | 'RUN_ACCEPTANCE_TESTS'
  | 'GENERATE_REPORT'
  | 'MANAGE_SETTINGS_BACKUP'
  | 'MANAGE_PERMISSIONS'
  | 'VERIFY_EVIDENCE';

const ROLE_MATRIX: Record<Emp013Role, Emp013Permission[]> = {
  CEO: [
    'READ_MONITOR',
    'SUBMIT_MONITOR_TASK',
    'TRANSITION_ORDER',
    'INGEST_FILL',
    'RUN_RECONCILIATION',
    'REGISTER_CONTRACT_SPEC',
    'SWITCH_MODE',
    'REQUEST_HALT',
    'APPLY_HALT',
    'REVIEW_HALT',
    'RESUME_EXECUTION',
    'RESOLVE_INCIDENT',
    'RUN_ACCEPTANCE_TESTS',
    'GENERATE_REPORT',
    'MANAGE_SETTINGS_BACKUP',
    'MANAGE_PERMISSIONS',
    'VERIFY_EVIDENCE',
  ],
  SYSTEM_ADMIN: [
    'READ_MONITOR',
    'REGISTER_CONTRACT_SPEC',
    'SWITCH_MODE',
    'REQUEST_HALT',
    'APPLY_HALT',
    'MANAGE_SETTINGS_BACKUP',
    'MANAGE_PERMISSIONS',
    'GENERATE_REPORT',
    'VERIFY_EVIDENCE',
  ],
  RISK_MANAGER: [
    'READ_MONITOR',
    'REGISTER_CONTRACT_SPEC',
    'SWITCH_MODE',
    'RUN_RECONCILIATION',
    'REQUEST_HALT',
    'APPLY_HALT',
    'REVIEW_HALT',
    'RESUME_EXECUTION',
    'RESOLVE_INCIDENT',
    'GENERATE_REPORT',
    'VERIFY_EVIDENCE',
  ],
  EXECUTION_MONITOR: [
    'READ_MONITOR',
    'SUBMIT_MONITOR_TASK',
    'TRANSITION_ORDER',
    'INGEST_FILL',
    'RUN_RECONCILIATION',
    'REGISTER_CONTRACT_SPEC',
    'SWITCH_MODE',
    'REQUEST_HALT',
    'GENERATE_REPORT',
    'VERIFY_EVIDENCE',
  ],
  INDEPENDENT_AUDITOR: [
    'READ_MONITOR',
    'RUN_RECONCILIATION',
    'REQUEST_HALT',
    'REVIEW_HALT',
    'RESUME_EXECUTION',
    'GENERATE_REPORT',
    'VERIFY_EVIDENCE',
  ],
  TEST_ENGINEER: [
    'READ_MONITOR',
    'SUBMIT_MONITOR_TASK',
    'RUN_ACCEPTANCE_TESTS',
    'GENERATE_REPORT',
    'VERIFY_EVIDENCE',
  ],
  READ_ONLY_VIEWER: ['READ_MONITOR'],
};

export function mapRawRoleToEmp013Role(rawRole: string | undefined): Emp013Role {
  const upper = String(rawRole || '').toUpperCase().trim().replace(/\s+/g, ' ');
  if (
    upper === 'CEO' ||
    upper === 'CEO-001' ||
    upper === 'CEO_001' ||
    upper === 'OWNER' ||
    upper === 'SUPER ADMIN' ||
    upper === 'SUPER_ADMIN' ||
    upper === 'INSTITUTION_ADMIN' ||
    upper === 'FOUNDER'
  ) {
    return 'CEO';
  }
  if (upper === 'SYSTEM_ADMIN' || upper === 'SYS_ADMIN' || upper === 'ADMIN') return 'SYSTEM_ADMIN';
  if (
    upper === 'RISK_MANAGER' ||
    upper === 'RISK MANAGER' ||
    upper === 'RISK OFFICER' ||
    upper === 'RISK_OFFICER' ||
    upper === 'RISK_DIRECTOR' ||
    upper === 'MGR-003' ||
    upper === 'MGR_003'
  ) {
    return 'RISK_MANAGER';
  }
  if (
    upper === 'INDEPENDENT_AUDITOR' ||
    upper === 'AUDITOR' ||
    upper === 'AUDITOR_READ_ONLY' ||
    upper === 'AUDITOR_EMP014' ||
    upper === 'QUALITY_AUDITOR' ||
    upper === 'MGR-004' ||
    upper === 'MGR_004' ||
    upper === 'AUDIT DIRECTOR' ||
    upper === 'AUDIT_DIRECTOR' ||
    upper === 'EMP-014' ||
    upper === 'EMP_014'
  ) {
    return 'INDEPENDENT_AUDITOR';
  }
  if (upper === 'TEST_ENGINEER' || upper === 'EMP-015' || upper === 'EMP_015') return 'TEST_ENGINEER';
  if (upper === 'EXECUTION_MONITOR' || upper === 'EMP-013' || upper === 'EMP_013' || upper === 'ANALYST') {
    return 'EXECUTION_MONITOR';
  }
  return 'READ_ONLY_VIEWER';
}

export function hasEmp013Permission(rawRole: string | undefined, perm: Emp013Permission): boolean {
  const mapped = mapRawRoleToEmp013Role(rawRole);
  return ROLE_MATRIX[mapped].includes(perm);
}

export function getEmp013PermissionsForRole(role: Emp013Role): Emp013Permission[] {
  return [...ROLE_MATRIX[role]];
}

export function canExecuteRealTrading(): never {
  throw new Error('ERR_REAL_TRADING_FORBIDDEN: EMP-013 is an execution integrity monitor; real trading is strictly prohibited.');
}
