/**
 * ENG-024 – Governance & Compliance Intelligence
 * Enforces RBAC authority separation, policy approval control, recovery authority, and conflict checks.
 */
import { EMP011_IDENTITY, ROLE_PERMISSION_MATRIX, type Emp011Role } from '../../shared/constants/index.ts';
import type { EngineExecutionResult, RiskPolicyRecord } from '../../shared/types/index.ts';

export function mapInstitutionalRoleToEmp011Role(roleId: string): Emp011Role {
  const norm = String(roleId || '').trim().toUpperCase();
  if (norm === 'CEO' || norm === 'CEO-001' || norm === 'SUPER ADMIN' || norm === 'SYSTEM_ADMIN') return 'CEO';
  if (norm === 'MGR-003' || norm === 'DIRECTOR_RISK') return 'MGR-003';
  if (norm === 'EMP-011' || norm === 'EMPLOYEE_011') return 'EMP-011';
  if (norm === 'VIEWER' || norm === 'READ_ONLY' || !norm) return 'VIEWER';
  return 'VIEWER';
}

export function hasEmp011Permission(roleId: string, permission: string): boolean {
  if (!roleId || !permission) return false;
  const mapped = mapInstitutionalRoleToEmp011Role(roleId);
  const perms = ROLE_PERMISSION_MATRIX[mapped];
  return Array.isArray(perms) ? perms.includes(permission) : false;
}

export interface GovernanceComplianceResult {
  actorRole: Emp011Role;
  policyVersion: string;
  policyApprovedByManagement: boolean;
  selfApprovalConflictDetected: boolean;
  executionAuthorityProhibited: true;
  complianceViolations: string[];
  permissionsGranted: readonly string[];
}

export function runEng024Governance(params: {
  actorRoleId: string;
  policy: RiskPolicyRecord | null;
  attemptedSelfApproval?: boolean;
  attemptedPolicyMutationByEmployee?: boolean;
  attemptedRoleEscalation?: boolean;
}): EngineExecutionResult<GovernanceComplianceResult> {
  const now = new Date().toISOString();
  const mappedRole = mapInstitutionalRoleToEmp011Role(params.actorRoleId);
  const violations: string[] = [];

  if (!params.policy || params.policy.status !== 'APPROVED') {
    violations.push('POLICY_NOT_APPROVED: No active management-approved risk policy.');
  } else if (!params.policy.approvedBy) {
    violations.push('MISSING_MANAGEMENT_APPROVAL_SIGNATURE');
  }

  const selfApprovalConflict = Boolean(
    params.attemptedSelfApproval ||
      (params.policy && params.policy.createdBy === params.policy.approvedBy && mappedRole === 'EMP-011')
  );
  if (selfApprovalConflict) {
    violations.push('CONFLICT_OF_RESPONSIBILITY: EMP-011 cannot self-approve policy or recovery.');
  }
  if (params.attemptedPolicyMutationByEmployee) {
    violations.push('UNAUTHORIZED_POLICY_MODIFICATION: Ordinary employees/EMP-011 cannot modify approved policy limits.');
  }
  if (params.attemptedRoleEscalation) {
    violations.push('ROLE_ESCALATION_BLOCKED: No role may grant itself higher permissions.');
  }

  return {
    engineId: 'ENG-024',
    engineName: 'Governance & Compliance Intelligence',
    executedAtUtc: now,
    status: violations.length > 0 ? 'BLOCKED' : 'OK',
    warnings: [],
    errors: violations,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      actorRole: mappedRole,
      policyVersion: params.policy?.version || 'NONE',
      policyApprovedByManagement: Boolean(params.policy?.status === 'APPROVED' && params.policy?.approvedBy),
      selfApprovalConflictDetected: selfApprovalConflict,
      executionAuthorityProhibited: true,
      complianceViolations: violations,
      permissionsGranted: ROLE_PERMISSION_MATRIX[mappedRole],
    },
  };
}
