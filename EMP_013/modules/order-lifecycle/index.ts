/**
 * ENG-001 – Order Lifecycle Monitor
 * Enforces the 12-state Order State Machine, prevents illegal jumps (e.g. SUBMITTED -> VERIFIED),
 * blocks UNKNOWN auto-resend, enforces Fill Ledger proof for FILLED, and checks prior fills on CANCELLED.
 */
import { ALLOWED_ORDER_TRANSITIONS, type OrderState } from '../../config/constants.ts';
import type { EngineEnvelope, ExecutionFill, OrderEvent, OrderRecord } from '../../types/index.ts';
import { calcRemainingVolume } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface LifecycleTransitionCheckInput {
  order: OrderRecord;
  targetState: OrderState;
  fills: ExecutionFill[];
  reconciliationMatched: boolean;
  evidencePresent: boolean;
}

export interface LifecycleMetrics {
  orderId: string;
  currentState: OrderState;
  targetState: OrderState;
  transitionLegal: boolean;
  unknownResendBlocked: boolean;
  priorFillsOnCancelled: boolean;
  filledVolume: number;
  remainingVolume: number;
}

export function validateOrderTransition(
  input: LifecycleTransitionCheckInput
): EngineEnvelope<LifecycleMetrics> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { order, targetState, fills, reconciliationMatched, evidencePresent } = input;
  const current = order.state;

  const { filledVolume, remainingVolume } = calcRemainingVolume(order.requestedVolume, fills);

  // Rule 1: UNKNOWN strictly blocks auto-resend / SUBMITTED transition
  const unknownResendBlocked = current === 'UNKNOWN' && targetState === 'SUBMITTED';
  if (unknownResendBlocked) {
    errors.push('ERR_UNKNOWN_ORDER_RESEND_FORBIDDEN: Cannot re-submit an UNKNOWN order without reconciliation.');
  }

  // Rule 2: Legal transition graph check
  const allowedTargets = ALLOWED_ORDER_TRANSITIONS[current] ?? [];
  if (!allowedTargets.includes(targetState)) {
    errors.push(`ERR_ILLEGAL_STATE_TRANSITION: Transition ${current} -> ${targetState} is prohibited.`);
  }

  // Rule 3: SUBMITTED != execution; FILLED requires Fill Ledger sum
  if (targetState === 'FILLED' && filledVolume + 1e-9 < order.requestedVolume) {
    errors.push(
      `ERR_FILLED_REQUIRES_FILL_LEDGER_SUM: Confirmed fills (${filledVolume}) < requested (${order.requestedVolume}).`
    );
  }

  // Rule 4: VERIFIED requires reconciliation match AND evidence
  if (targetState === 'VERIFIED') {
    if (!reconciliationMatched) {
      errors.push('ERR_VERIFIED_REQUIRES_RECONCILIATION_MATCH: Cannot set VERIFIED without MATCHED reconciliation.');
    }
    if (!evidencePresent) {
      errors.push('ERR_VERIFIED_REQUIRES_EVIDENCE: Missing evidence reference.');
    }
  }

  // Rule 5: CANCELLED with prior fills must alert & require reconciliation
  const priorFillsOnCancelled = targetState === 'CANCELLED' && filledVolume > 0;
  if (priorFillsOnCancelled) {
    warnings.push(
      `CANCELLED_WITH_PRIOR_FILLS: Order has confirmed filled volume ${filledVolume}; remainder requires reconciliation.`
    );
  }

  const transitionLegal = errors.length === 0;

  return buildEngineEnvelope({
    engineCode: 'ENG-001',
    engineId: 'ORDER_LIFECYCLE_MONITOR',
    status: transitionLegal ? (warnings.length > 0 ? 'WARNING' : 'SUCCESS') : 'BLOCKED',
    validationPassed: transitionLegal,
    errors,
    warnings,
    metrics: {
      orderId: order.orderId,
      currentState: current,
      targetState,
      transitionLegal,
      unknownResendBlocked,
      priorFillsOnCancelled,
      filledVolume,
      remainingVolume,
    },
  });
}

export function monitorPortfolioLifecycle(
  orders: OrderRecord[],
  events: OrderEvent[]
): EngineEnvelope<{
  totalOrders: number;
  byState: Record<OrderState, number>;
  unknownCount: number;
  reconciliationRequiredCount: number;
  verifiedCount: number;
  totalEvents: number;
}> {
  const byState = {
    CREATED: 0,
    VALIDATION_PENDING: 0,
    VALIDATED: 0,
    SUBMITTED: 0,
    ACKNOWLEDGED: 0,
    PARTIALLY_FILLED: 0,
    FILLED: 0,
    REJECTED: 0,
    CANCELLED: 0,
    UNKNOWN: 0,
    RECONCILIATION_REQUIRED: 0,
    VERIFIED: 0,
  } as Record<OrderState, number>;

  for (const o of orders) {
    byState[o.state] = (byState[o.state] ?? 0) + 1;
  }

  const warnings: string[] = [];
  if (byState.UNKNOWN > 0) warnings.push(`${byState.UNKNOWN} UNKNOWN order(s) locked against re-submission.`);
  if (byState.RECONCILIATION_REQUIRED > 0) {
    warnings.push(`${byState.RECONCILIATION_REQUIRED} order(s) require reconciliation.`);
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-001',
    engineId: 'ORDER_LIFECYCLE_MONITOR',
    status: byState.UNKNOWN > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: true,
    warnings,
    metrics: {
      totalOrders: orders.length,
      byState,
      unknownCount: byState.UNKNOWN,
      reconciliationRequiredCount: byState.RECONCILIATION_REQUIRED,
      verifiedCount: byState.VERIFIED,
      totalEvents: events.length,
    },
  });
}
