/**
 * EMP-012 – Governance, RBAC & Non-Execution / Non-Self-Approval Guards
 */
import type { Emp012Role } from '../../config/constants.ts';

export type Emp012Permission =
  | 'READ_QUANT_ANALYTICS'
  | 'IMPORT_DATASET'
  | 'REGISTER_SPEC'
  | 'RUN_ANALYSIS'
  | 'RUN_SIMULATION'
  | 'GENERATE_REPORT'
  | 'RAISE_ESCALATION'
  | 'APPROVE_GATE_MGR003'
  | 'APPROVE_GATE_MGR004'
  | 'APPROVE_GATE_CEO001'
  | 'MANAGE_PERMISSIONS';

const ROLE_PERMISSION_MATRIX: Record<Emp012Role, Emp012Permission[]> = {
  'CEO-001': [
    'READ_QUANT_ANALYTICS',
    'IMPORT_DATASET',
    'REGISTER_SPEC',
    'RUN_ANALYSIS',
    'RUN_SIMULATION',
    'GENERATE_REPORT',
    'RAISE_ESCALATION',
    'APPROVE_GATE_MGR003',
    'APPROVE_GATE_MGR004',
    'APPROVE_GATE_CEO001',
    'MANAGE_PERMISSIONS',
  ],
  'MGR-003': [
    'READ_QUANT_ANALYTICS',
    'IMPORT_DATASET',
    'REGISTER_SPEC',
    'RUN_ANALYSIS',
    'RUN_SIMULATION',
    'GENERATE_REPORT',
    'RAISE_ESCALATION',
    'APPROVE_GATE_MGR003',
    'MANAGE_PERMISSIONS',
  ],
  'MGR-004': [
    'READ_QUANT_ANALYTICS',
    'RUN_ANALYSIS',
    'GENERATE_REPORT',
    'RAISE_ESCALATION',
    'APPROVE_GATE_MGR004',
  ],
  'EMP-012': [
    'READ_QUANT_ANALYTICS',
    'IMPORT_DATASET',
    'REGISTER_SPEC',
    'RUN_ANALYSIS',
    'RUN_SIMULATION',
    'GENERATE_REPORT',
    'RAISE_ESCALATION',
  ],
  'EMP-005': ['READ_QUANT_ANALYTICS', 'RUN_ANALYSIS', 'GENERATE_REPORT'],
  'EMP-011': ['READ_QUANT_ANALYTICS', 'RUN_ANALYSIS', 'GENERATE_REPORT'],
  'EMP-015': ['READ_QUANT_ANALYTICS'],
  VIEWER: ['READ_QUANT_ANALYTICS'],
};

const EMP012_CEO_ROLES = new Set([
  'CEO', 'CEO-001', 'CEO_001', 'OWNER', 'ADMIN', 'SUPER ADMIN', 'SUPER_ADMIN', 'SYS_ADMIN', 'SYSTEM_ADMIN', 'INSTITUTION_ADMIN', 'FOUNDER',
]);
const EMP012_RISK_ROLES = new Set([
  'MGR-003', 'MGR_003', 'RISK OFFICER', 'RISK_OFFICER', 'RISK MANAGER', 'RISK_MANAGER', 'RISK_DIRECTOR', 'DIRECTOR_RISK',
]);
const EMP012_AUDIT_ROLES = new Set([
  'MGR-004', 'MGR_004', 'AUDIT DIRECTOR', 'AUDIT_DIRECTOR', 'AUDITOR', 'AUDITOR_READ_ONLY', 'INDEPENDENT_AUDITOR', 'AUDITOR_EMP014', 'QUALITY_AUDITOR', 'EMP-014', 'EMP_014',
]);

export function mapInstitutionalRoleToEmp012Role(rawRole: string | undefined): Emp012Role {
  const upper = String(rawRole || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (EMP012_CEO_ROLES.has(upper)) {
    return 'CEO-001';
  }
  if (EMP012_RISK_ROLES.has(upper)) return 'MGR-003';
  if (EMP012_AUDIT_ROLES.has(upper)) return 'MGR-004';
  if (upper === 'EMP-012' || upper === 'EMP_012' || upper === 'ANALYST') return 'EMP-012';
  if (upper === 'EMP-005' || upper === 'EMP_005') return 'EMP-005';
  if (upper === 'EMP-011' || upper === 'EMP_011') return 'EMP-011';
  if (upper === 'EMP-015' || upper === 'EMP_015') return 'EMP-015';
  return 'VIEWER';
}

export function hasEmp012Permission(rawRole: string | undefined, perm: Emp012Permission): boolean {
  const mapped = mapInstitutionalRoleToEmp012Role(rawRole);
  return ROLE_PERMISSION_MATRIX[mapped].includes(perm);
}

export function getPermissionsForEmp012Role(role: Emp012Role): Emp012Permission[] {
  return [...ROLE_PERMISSION_MATRIX[role]];
}

export function canApproveGate(
  actorRawRole: string | undefined,
  gateAuthority: 'MGR-003' | 'MGR-004' | 'CEO-001'
): { allowed: boolean; reason?: string; mappedRole: Emp012Role } {
  const mappedRole = mapInstitutionalRoleToEmp012Role(actorRawRole);

  if (mappedRole === 'EMP-012') {
    return {
      allowed: false,
      mappedRole,
      reason: 'ERR_SELF_APPROVAL_FORBIDDEN: EMP-012 cannot approve its own gates, audits, or release models.',
    };
  }
  if (gateAuthority === 'MGR-003' && (mappedRole === 'MGR-003' || mappedRole === 'CEO-001')) {
    return { allowed: true, mappedRole };
  }
  if (gateAuthority === 'MGR-004' && (mappedRole === 'MGR-004' || mappedRole === 'CEO-001')) {
    return { allowed: true, mappedRole };
  }
  if (gateAuthority === 'CEO-001' && mappedRole === 'CEO-001') {
    return { allowed: true, mappedRole };
  }
  return {
    allowed: false,
    mappedRole,
    reason: `ERR_ROLE_FORBIDDEN: Gate requires ${gateAuthority}, caller mapped to ${mappedRole}.`,
  };
}

export function forbidEmp012ProhibitedOperation(action: string): never {
  throw new Error(
    `ERR_GOVERNANCE_PROHIBITION: '${action}' is strictly prohibited for EMP-012 (Quantitative Risk & Probability Analyst). EMP-012 never executes trades, issues buy/sell signals, sets executable lot sizes, modifies risk limits, or self-approves.`
  );
}
