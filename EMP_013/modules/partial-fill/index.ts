/**
 * ENG-010 – Partial Fill Monitor
 * Fill Ledger calculator: handles multiple partial fills, out-of-order fill timestamps,
 * CANCELLED-after-partial orders, and strictly never assumes remainder cancelled without confirmation.
 */
import type { EngineEnvelope, ExecutionFill, OrderRecord } from '../../types/index.ts';
import { calcRemainingVolume, calcWeightedAverageFillPrice } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface PartialFillSummaryItem {
  orderId: string;
  requestedVolume: number;
  confirmedFilledVolume: number;
  remainingVolume: number;
  weightedAvgFillPrice: number | null;
  fillCount: number;
  outOfOrderDetected: boolean;
  cancelledWithPartialFill: boolean;
}

export function evaluatePartialFills(
  orders: OrderRecord[],
  fills: ExecutionFill[]
): EngineEnvelope<{
  partialOrdersCount: number;
  outOfOrderEventsCount: number;
  cancelledAfterPartialCount: number;
  summaries: PartialFillSummaryItem[];
}> {
  const warnings: string[] = [];
  const errors: string[] = [];
  const fillsByOrder = new Map<string, ExecutionFill[]>();
  for (const f of fills) {
    const arr = fillsByOrder.get(f.orderId) ?? [];
    arr.push(f);
    fillsByOrder.set(f.orderId, arr);
  }

  const summaries: PartialFillSummaryItem[] = [];
  let partialOrdersCount = 0;
  let outOfOrderEventsCount = 0;
  let cancelledAfterPartialCount = 0;

  for (const o of orders) {
    const rawList = fillsByOrder.get(o.orderId) ?? [];
    if (rawList.length === 0) continue;

    // Detect out-of-order fill arrival relative to timestamp
    let outOfOrder = false;
    for (let i = 1; i < rawList.length; i++) {
      if (Date.parse(rawList[i].fillTimestampUtc) < Date.parse(rawList[i - 1].fillTimestampUtc)) {
        outOfOrder = true;
        break;
      }
    }
    if (outOfOrder) {
      outOfOrderEventsCount++;
      warnings.push(`Out-of-order fill arrival detected on order ${o.orderId}; sorted canonically by fillTimestampUtc.`);
    }

    const sorted = [...rawList].sort(
      (a, b) => Date.parse(a.fillTimestampUtc) - Date.parse(b.fillTimestampUtc)
    );
    const { filledVolume, remainingVolume } = calcRemainingVolume(o.requestedVolume, sorted);
    const weightedAvg = calcWeightedAverageFillPrice(sorted);
    const isPartial = filledVolume > 0 && remainingVolume > 1e-6;
    const cancelledWithPartial = o.state === 'CANCELLED' && filledVolume > 0;

    if (isPartial) partialOrdersCount++;
    if (cancelledWithPartial) {
      cancelledAfterPartialCount++;
      warnings.push(
        `Order ${o.orderId} CANCELLED after partial fill (${filledVolume}/${o.requestedVolume}); remainder requires broker cancel proof.`
      );
    }
    if (filledVolume - o.requestedVolume > 1e-6) {
      errors.push(`Order ${o.orderId} total filled ${filledVolume} exceeds requested ${o.requestedVolume}.`);
    }

    summaries.push({
      orderId: o.orderId,
      requestedVolume: o.requestedVolume,
      confirmedFilledVolume: filledVolume,
      remainingVolume,
      weightedAvgFillPrice: weightedAvg,
      fillCount: sorted.length,
      outOfOrderDetected: outOfOrder,
      cancelledWithPartialFill: cancelledWithPartial,
    });
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-010',
    engineId: 'PARTIAL_FILL_MONITOR',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      partialOrdersCount,
      outOfOrderEventsCount,
      cancelledAfterPartialCount,
      summaries: summaries.slice(0, 100),
    },
  });
}
