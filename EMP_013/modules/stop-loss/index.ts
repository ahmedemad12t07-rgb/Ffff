/**
 * ENG-008 – Stop Loss Integrity Monitor
 * Compares Requested SL vs Actual SL, monitors vanishing/modified SL, NEVER auto-inserts SL.
 * Missing required SL triggers CRITICAL incident and HALT_REQUESTED.
 */
import Decimal from 'decimal.js';
import type { ContractSpecification, EngineEnvelope, OrderRecord, PositionSnapshot } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface StopLossIntegrityMetrics {
  evaluatedOrders: number;
  missingRequiredSlOrderIds: string[];
  modifiedSlOrderIds: string[];
  stopLevelViolations: string[];
  haltRequired: boolean;
}

export function evaluateStopLossIntegrity(
  orders: OrderRecord[],
  positions: PositionSnapshot[],
  specsById: Map<string, ContractSpecification>
): EngineEnvelope<StopLossIntegrityMetrics> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const missingRequiredSlOrderIds: string[] = [];
  const modifiedSlOrderIds: string[] = [];
  const stopLevelViolations: string[] = [];

  const posByOrder = new Map<string, PositionSnapshot>();
  for (const p of positions) {
    if (p.orderId) posByOrder.set(p.orderId, p);
  }

  for (const o of orders) {
    const spec = specsById.get(o.specId);
    const pos = posByOrder.get(o.orderId);
    const observedSl = pos?.actualSl ?? o.actualSl;
    const isActiveOrFilled = ['ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'RECONCILIATION_REQUIRED', 'VERIFIED'].includes(
      o.state
    );

    if (o.requestedSl !== null && isActiveOrFilled && observedSl === null) {
      missingRequiredSlOrderIds.push(o.orderId);
      errors.push(
        `CRITICAL_MISSING_SL: Order ${o.orderId} requested SL=${o.requestedSl}, but Actual SL at broker is NULL. HALT_REQUESTED.`
      );
      continue;
    }

    if (o.requestedSl === null && isActiveOrFilled) {
      missingRequiredSlOrderIds.push(o.orderId);
      errors.push(`CRITICAL_NO_SL_SUBMITTED: Active order ${o.orderId} has no Stop Loss. HALT_REQUESTED.`);
      continue;
    }

    if (o.requestedSl !== null && observedSl !== null) {
      const diff = new Decimal(o.requestedSl).minus(observedSl).abs().toNumber();
      if (diff > 1e-4) {
        modifiedSlOrderIds.push(o.orderId);
        warnings.push(`SL_MODIFIED: Order ${o.orderId} Requested SL=${o.requestedSl}, Actual SL=${observedSl}.`);
      }
    }

    if (observedSl !== null && spec && spec.stopLevelPoints > 0) {
      const ref = o.weightedAvgFillPrice ?? o.requestedPrice;
      const distPoints = new Decimal(ref).minus(observedSl).abs().div(spec.tickSize).toNumber();
      if (distPoints < spec.stopLevelPoints) {
        stopLevelViolations.push(o.orderId);
        errors.push(`SL_STOP_LEVEL_VIOLATION: Order ${o.orderId} distance ${distPoints} < min ${spec.stopLevelPoints}.`);
      }
    }
  }

  const haltRequired = missingRequiredSlOrderIds.length > 0;
  return buildEngineEnvelope({
    engineCode: 'ENG-008',
    engineId: 'STOP_LOSS_INTEGRITY_MONITOR',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      evaluatedOrders: orders.length,
      missingRequiredSlOrderIds,
      modifiedSlOrderIds,
      stopLevelViolations,
      haltRequired,
    },
  });
}
