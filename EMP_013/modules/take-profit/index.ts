/**
 * ENG-009 – Take Profit Validator
 * Compares Requested TP vs Actual TP, detects removals/modifications, and checks stopLevel compliance.
 */
import Decimal from 'decimal.js';
import type { ContractSpecification, EngineEnvelope, OrderRecord, PositionSnapshot } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface TakeProfitMetrics {
  evaluatedOrders: number;
  missingActualTpOrderIds: string[];
  modifiedTpOrderIds: string[];
  invalidDirectionTpOrderIds: string[];
}

export function evaluateTakeProfitIntegrity(
  orders: OrderRecord[],
  positions: PositionSnapshot[],
  specsById: Map<string, ContractSpecification>
): EngineEnvelope<TakeProfitMetrics> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const missingActualTpOrderIds: string[] = [];
  const modifiedTpOrderIds: string[] = [];
  const invalidDirectionTpOrderIds: string[] = [];

  const posByOrder = new Map<string, PositionSnapshot>();
  for (const p of positions) {
    if (p.orderId) posByOrder.set(p.orderId, p);
  }

  for (const o of orders) {
    const pos = posByOrder.get(o.orderId);
    const observedTp = pos?.actualTp ?? o.actualTp;
    const spec = specsById.get(o.specId);
    const isActiveOrFilled = ['ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'RECONCILIATION_REQUIRED', 'VERIFIED'].includes(
      o.state
    );

    if (o.requestedTp !== null && isActiveOrFilled && observedTp === null) {
      missingActualTpOrderIds.push(o.orderId);
      warnings.push(`TP_MISSING: Order ${o.orderId} requested TP=${o.requestedTp}, actual TP is NULL.`);
    } else if (o.requestedTp !== null && observedTp !== null) {
      const diff = new Decimal(o.requestedTp).minus(observedTp).abs().toNumber();
      if (diff > 1e-4) {
        modifiedTpOrderIds.push(o.orderId);
        warnings.push(`TP_MODIFIED: Order ${o.orderId} Requested TP=${o.requestedTp}, Actual TP=${observedTp}.`);
      }
    }

    const tpToCheck = observedTp ?? o.requestedTp;
    if (tpToCheck !== null) {
      const entry = o.weightedAvgFillPrice ?? (o.side === 'BUY' ? o.referenceAsk : o.referenceBid);
      if ((o.side === 'BUY' && tpToCheck <= entry) || (o.side === 'SELL' && tpToCheck >= entry)) {
        invalidDirectionTpOrderIds.push(o.orderId);
        errors.push(`INVALID_TP_DIRECTION: ${o.side} order ${o.orderId} TP (${tpToCheck}) wrong side of ${entry}.`);
      } else if (spec && spec.stopLevelPoints > 0) {
        const dist = new Decimal(tpToCheck).minus(entry).abs().div(spec.tickSize).toNumber();
        if (dist < spec.stopLevelPoints) {
          errors.push(`TP_STOP_LEVEL_VIOLATION: Order ${o.orderId} TP dist ${dist} < ${spec.stopLevelPoints}.`);
        }
      }
    }
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-009',
    engineId: 'TAKE_PROFIT_VALIDATOR',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      evaluatedOrders: orders.length,
      missingActualTpOrderIds,
      modifiedTpOrderIds,
      invalidDirectionTpOrderIds,
    },
  });
}
