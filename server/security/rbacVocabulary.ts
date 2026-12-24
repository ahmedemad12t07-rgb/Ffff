/**
 * Canonical, least-privilege RBAC vocabulary for SUPREME GOLD AI INSTITUTION.
 * All module guards should normalize roles through exact-match lookup (never substring matching).
 */
export type CanonicalRole =
  | 'SUPER_ADMIN'
  | 'CEO'
  | 'RISK_DIRECTOR'
  | 'STRATEGY_DIRECTOR'
  | 'OPERATIONS_DIRECTOR'
  | 'AUDIT_DIRECTOR'
  | 'RISK_OFFICER'
  | 'AUDITOR'
  | 'EMP_004'
  | 'EMP_005'
  | 'EMP_006'
  | 'EMP_007'
  | 'EMP_008'
  | 'EMP_009'
  | 'EMP_010'
  | 'EMP_011'
  | 'EMP_012'
  | 'EMP_013'
  | 'EMP_014'
  | 'EMP_015'
  | 'ANALYST'
  | 'OPERATOR'
  | 'VIEWER';

const ROLE_ALIAS_MAP = new Map<string, CanonicalRole>([
  ['SUPER ADMIN', 'SUPER_ADMIN'],
  ['SUPER_ADMIN', 'SUPER_ADMIN'],
  ['SYS_ADMIN', 'SUPER_ADMIN'],
  ['SYSTEM_ADMIN', 'SUPER_ADMIN'],
  ['ADMIN', 'SUPER_ADMIN'],
  ['INSTITUTION_ADMIN', 'SUPER_ADMIN'],
  ['FOUNDER', 'SUPER_ADMIN'],
  ['CEO', 'CEO'],
  ['CEO-001', 'CEO'],
  ['CEO_001', 'CEO'],
  ['MGR-001', 'OPERATIONS_DIRECTOR'],
  ['MGR_001', 'OPERATIONS_DIRECTOR'],
  ['OPERATIONS_DIRECTOR', 'OPERATIONS_DIRECTOR'],
  ['DIRECTOR', 'OPERATIONS_DIRECTOR'],
  ['MGR-002', 'STRATEGY_DIRECTOR'],
  ['MGR_002', 'STRATEGY_DIRECTOR'],
  ['STRATEGY_DIRECTOR', 'STRATEGY_DIRECTOR'],
  ['MGR-003', 'RISK_DIRECTOR'],
  ['MGR_003', 'RISK_DIRECTOR'],
  ['RISK_DIRECTOR', 'RISK_DIRECTOR'],
  ['DIRECTOR_RISK', 'RISK_DIRECTOR'],
  ['RISK_OFFICER', 'RISK_OFFICER'],
  ['RISK OFFICER', 'RISK_OFFICER'],
  ['RISK_MANAGER', 'RISK_OFFICER'],
  ['RISK MANAGER', 'RISK_OFFICER'],
  ['MGR-004', 'AUDIT_DIRECTOR'],
  ['MGR_004', 'AUDIT_DIRECTOR'],
  ['AUDIT_DIRECTOR', 'AUDIT_DIRECTOR'],
  ['AUDIT DIRECTOR', 'AUDIT_DIRECTOR'],
  ['AUDITOR', 'AUDITOR'],
  ['AUDITOR_READ_ONLY', 'AUDITOR'],
  ['INDEPENDENT_AUDITOR', 'AUDITOR'],
  ['QUALITY_AUDITOR', 'AUDITOR'],
  ['AUDITOR_EMP014', 'EMP_014'],
  ['EMP-004', 'EMP_004'],
  ['EMP_004', 'EMP_004'],
  ['EMP-005', 'EMP_005'],
  ['EMP_005', 'EMP_005'],
  ['EMP-006', 'EMP_006'],
  ['EMP_006', 'EMP_006'],
  ['EMPLOYEE_006', 'EMP_006'],
  ['EMP-007', 'EMP_007'],
  ['EMP_007', 'EMP_007'],
  ['EMPLOYEE_007', 'EMP_007'],
  ['EMP-008', 'EMP_008'],
  ['EMP_008', 'EMP_008'],
  ['EMP-009', 'EMP_009'],
  ['EMP_009', 'EMP_009'],
  ['EMPLOYEE_009', 'EMP_009'],
  ['EMP-010', 'EMP_010'],
  ['EMP_010', 'EMP_010'],
  ['EMP-011', 'EMP_011'],
  ['EMP_011', 'EMP_011'],
  ['EMP-012', 'EMP_012'],
  ['EMP_012', 'EMP_012'],
  ['EMP-013', 'EMP_013'],
  ['EMP_013', 'EMP_013'],
  ['EXECUTION_MONITOR', 'EMP_013'],
  ['EMP-014', 'EMP_014'],
  ['EMP_014', 'EMP_014'],
  ['EMP-015', 'EMP_015'],
  ['EMP_015', 'EMP_015'],
  ['TEST_ENGINEER', 'EMP_015'],
  ['ANALYST', 'ANALYST'],
  ['RESEARCHER', 'ANALYST'],
  ['OPERATOR', 'OPERATOR'],
  ['EMPLOYEE_OPERATOR', 'OPERATOR'],
  ['EMPLOYEE', 'OPERATOR'],
  ['SERVICE_ACCOUNT', 'OPERATOR'],
  ['TRADER', 'OPERATOR'],
  ['VIEWER', 'VIEWER'],
  ['READ_ONLY', 'VIEWER'],
  ['READ ONLY', 'VIEWER'],
  ['READ_ONLY_REVIEWER', 'VIEWER'],
  ['READ_ONLY_AUDITOR', 'VIEWER'],
  ['READ_ONLY_VIEWER', 'VIEWER'],
  ['MANAGER_READER', 'VIEWER'],
  ['CONSUMER', 'VIEWER'],
]);

/**
 * Exact, case-insensitive normalization with strict Deny-by-Default fallback to 'VIEWER'.
 * Never performs substring matching (prevents escalation like 'NON_CEO' or 'FAKE_ADMIN').
 */
export function normalizeCanonicalRole(rawRole: unknown): CanonicalRole {
  const key = String(rawRole ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!key) return 'VIEWER';
  return ROLE_ALIAS_MAP.get(key) ?? 'VIEWER';
}

export type AccessCapability = 'READ' | 'WRITE' | 'EXECUTE' | 'AUDIT' | 'APPROVE' | 'ADMIN';

const CAPABILITY_ROLES: Record<AccessCapability, ReadonlySet<CanonicalRole>> = {
  READ: new Set<CanonicalRole>([
    'SUPER_ADMIN', 'CEO', 'RISK_DIRECTOR', 'STRATEGY_DIRECTOR', 'OPERATIONS_DIRECTOR', 'AUDIT_DIRECTOR',
    'RISK_OFFICER', 'AUDITOR', 'EMP_004', 'EMP_005', 'EMP_006', 'EMP_007', 'EMP_008', 'EMP_009', 'EMP_010',
    'EMP_011', 'EMP_012', 'EMP_013', 'EMP_014', 'EMP_015', 'ANALYST', 'OPERATOR', 'VIEWER',
  ]),
  WRITE: new Set<CanonicalRole>([
    'SUPER_ADMIN', 'CEO', 'RISK_DIRECTOR', 'STRATEGY_DIRECTOR', 'OPERATIONS_DIRECTOR',
    'RISK_OFFICER', 'OPERATOR',
  ]),
  EXECUTE: new Set<CanonicalRole>([
    'SUPER_ADMIN', 'CEO', 'RISK_DIRECTOR', 'STRATEGY_DIRECTOR', 'OPERATIONS_DIRECTOR', 'OPERATOR',
  ]),
  AUDIT: new Set<CanonicalRole>(['SUPER_ADMIN', 'AUDIT_DIRECTOR', 'AUDITOR', 'EMP_014']),
  APPROVE: new Set<CanonicalRole>(['SUPER_ADMIN', 'CEO', 'AUDIT_DIRECTOR', 'RISK_DIRECTOR', 'STRATEGY_DIRECTOR']),
  ADMIN: new Set<CanonicalRole>(['SUPER_ADMIN']),
};

export function hasCanonicalCapability(rawRole: unknown, capability: AccessCapability): boolean {
  const canonical = normalizeCanonicalRole(rawRole);
  return CAPABILITY_ROLES[capability].has(canonical);
}

/**
 * Exact role allowlist check using canonical normalization (case-insensitive, no substring matching).
 */
export function matchesAllowedCanonicalRoles(rawRole: unknown, allowedRoles: readonly string[]): boolean {
  const canonical = normalizeCanonicalRole(rawRole);
  for (const allowed of allowedRoles) {
    if (normalizeCanonicalRole(allowed) === canonical) return true;
  }
  return false;
}
