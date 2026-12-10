/**
 * ENG-017 – Emergency Execution Protection (HALT System)
 * Strict separated workflow:
 * HALT_REQUESTED -> HALT_ACTIVE | HALT_FAILED -> HALT_CLEARED -> RESUME_PENDING -> RESUMED
 * Never claims external broker HALT succeeded unless Execution Gateway explicitly confirms it.
 * Never auto-closes open positions.
 */
import type { Emp013Role, HaltReason, HaltState } from '../../config/constants.ts';
import type { EngineEnvelope, HaltEvent } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function evaluateHaltProtectionState(haltEvents: HaltEvent[]): EngineEnvelope<{
  currentHaltState: HaltState;
  latestHaltEvent: HaltEvent | null;
  isExecutionHalted: boolean;
  externalHaltFailuresCount: number;
  supportedReasons: readonly HaltReason[];
}> {
  const latest = haltEvents[0] ?? null;
  const currentHaltState: HaltState = latest ? latest.state : 'NORMAL';
  const isExecutionHalted = ['HALT_REQUESTED', 'HALT_ACTIVE', 'HALT_FAILED', 'RESUME_PENDING'].includes(
    currentHaltState
  );
  const externalHaltFailuresCount = haltEvents.filter((h) => h.state === 'HALT_FAILED').length;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (currentHaltState === 'HALT_FAILED') {
    errors.push(
      'HALT_FAILED: Execution Gateway did NOT confirm external broker halt. Manual risk intervention required.'
    );
  } else if (isExecutionHalted) {
    warnings.push(`Execution currently halted (${currentHaltState}): ${latest?.reason ?? 'POLICY'}.`);
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-017',
    engineId: 'EMERGENCY_EXECUTION_PROTECTION',
    status: errors.length > 0 ? 'FAILED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      currentHaltState,
      latestHaltEvent: latest,
      isExecutionHalted,
      externalHaltFailuresCount,
      supportedReasons: [
        'DUPLICATE_ORDER',
        'UNKNOWN_ORDER',
        'MISSING_SL',
        'INVALID_VOLUME',
        'BROKER_STATE_MISMATCH',
        'CONNECTION_FAILURE',
        'UNVERIFIED_EXECUTION',
        'MISSING_EVIDENCE',
        'INVALID_CONTRACT_SPEC',
      ],
    },
  });
}

export function validateHaltSeparationOfDuties(params: {
  action: 'REQUEST' | 'APPLY' | 'REVIEW' | 'RESUME';
  actorId: string;
  actorRole: Emp013Role;
  existingHalt: HaltEvent | null;
}): { allowed: boolean; reason?: string } {
  const { action, actorId, actorRole, existingHalt } = params;

  if (actorRole === 'READ_ONLY_VIEWER') {
    return { allowed: false, reason: 'ERR_RBAC_VIEWER_FORBIDDEN: Read-only viewers cannot mutate HALT state.' };
  }

  if (action === 'REQUEST') {
    if (!['EXECUTION_MONITOR', 'RISK_MANAGER', 'CEO', 'SYSTEM_ADMIN', 'INDEPENDENT_AUDITOR'].includes(actorRole)) {
      return { allowed: false, reason: `Role ${actorRole} cannot issue HALT request.` };
    }
    return { allowed: true };
  }

  if (action === 'APPLY') {
    if (!existingHalt || existingHalt.state !== 'HALT_REQUESTED') {
      return { allowed: false, reason: 'APPLY requires active HALT_REQUESTED state.' };
    }
    if (!['RISK_MANAGER', 'SYSTEM_ADMIN', 'CEO'].includes(actorRole)) {
      return { allowed: false, reason: `Role ${actorRole} cannot apply HALT.` };
    }
    return { allowed: true };
  }

  if (action === 'REVIEW') {
    if (!existingHalt || !['HALT_ACTIVE', 'HALT_FAILED'].includes(existingHalt.state)) {
      return { allowed: false, reason: 'REVIEW requires HALT_ACTIVE or HALT_FAILED.' };
    }
    if (!['INDEPENDENT_AUDITOR', 'RISK_MANAGER', 'CEO'].includes(actorRole)) {
      return { allowed: false, reason: `Role ${actorRole} cannot review HALT incident.` };
    }
    return { allowed: true };
  }

  // RESUME strictly requires separation of duties
  if (!existingHalt || !['HALT_CLEARED', 'RESUME_PENDING', 'HALT_ACTIVE'].includes(existingHalt.state)) {
    return { allowed: false, reason: 'RESUME requires HALT_ACTIVE/HALT_CLEARED/RESUME_PENDING state.' };
  }
  if (!['RISK_MANAGER', 'CEO', 'INDEPENDENT_AUDITOR'].includes(actorRole)) {
    return { allowed: false, reason: `ERR_UNAUTHORIZED_RESUME: Role ${actorRole} is not authorized to resume execution.` };
  }
  if (existingHalt.requestedBy === actorId && actorRole !== 'CEO') {
    return {
      allowed: false,
      reason: 'ERR_SELF_RESUME_FORBIDDEN: HALT requester cannot independently resume without CEO/Auditor.',
    };
  }
  return { allowed: true };
}
