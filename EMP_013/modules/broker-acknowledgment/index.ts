/**
 * ENG-002 – Broker Acknowledgment Validator
 * Validates broker ACK signature, linkage to orderId/brokerOrderId, latency SLA, and missing ACK escalation.
 */
import type { BrokerAcknowledgment, EngineEnvelope, OrderRecord } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface AckValidationMetrics {
  totalSubmittedOrPast: number;
  acknowledgedCount: number;
  missingAckOrderIds: string[];
  avgLatencyMs: number | null;
  maxLatencyMs: number | null;
  slaBreachCount: number;
  invalidSignatureCount: number;
}

export function validateBrokerAcknowledgments(
  orders: OrderRecord[],
  acks: BrokerAcknowledgment[],
  maxAckSlaMs = 3000
): EngineEnvelope<AckValidationMetrics> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ackByOrder = new Map<string, BrokerAcknowledgment[]>();
  for (const a of acks) {
    const arr = ackByOrder.get(a.orderId) ?? [];
    arr.push(a);
    ackByOrder.set(a.orderId, arr);
  }

  const submittedOrPast = orders.filter((o) =>
    ['SUBMITTED', 'ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'UNKNOWN', 'RECONCILIATION_REQUIRED', 'VERIFIED'].includes(
      o.state
    )
  );
  const missingAckOrderIds: string[] = [];
  let slaBreachCount = 0;
  let invalidSignatureCount = 0;

  for (const o of submittedOrPast) {
    const list = ackByOrder.get(o.orderId) ?? [];
    if (list.length === 0) {
      missingAckOrderIds.push(o.orderId);
      warnings.push(`Missing broker acknowledgment for order ${o.orderId} (${o.state}).`);
    }
    if (list.length > 1) {
      warnings.push(`Multiple (${list.length}) broker ACKs received for order ${o.orderId}.`);
    }
    for (const a of list) {
      if (!a.validSignature) {
        invalidSignatureCount++;
        errors.push(`UNTRUSTED_BROKER_ACK: Invalid signature/provenance on ACK ${a.ackId}.`);
      }
      if (a.latencyMs > maxAckSlaMs) {
        slaBreachCount++;
        warnings.push(`ACK latency ${a.latencyMs}ms exceeded SLA (${maxAckSlaMs}ms) on order ${o.orderId}.`);
      }
    }
  }

  const latencies = acks.map((a) => a.latencyMs).filter((n) => Number.isFinite(n) && n >= 0);
  const avgLatencyMs =
    latencies.length > 0 ? Math.round((latencies.reduce((s, x) => s + x, 0) / latencies.length) * 100) / 100 : null;
  const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : null;

  const passed = errors.length === 0;
  return buildEngineEnvelope({
    engineCode: 'ENG-002',
    engineId: 'BROKER_ACKNOWLEDGMENT_VALIDATOR',
    status: !passed ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: passed,
    errors,
    warnings,
    metrics: {
      totalSubmittedOrPast: submittedOrPast.length,
      acknowledgedCount: acks.length,
      missingAckOrderIds,
      avgLatencyMs,
      maxLatencyMs,
      slaBreachCount,
      invalidSignatureCount,
    },
  });
}
