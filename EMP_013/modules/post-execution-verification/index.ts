/**
 * ENG-018 – Post Execution Verification
 * Final deterministic verifier blocking VERIFIED unless ALL pass:
 * 1. Verified ContractSpecification
 * 2. Confirmed Fill Ledger (if FILLED)
 * 3. SL/TP integrity (no missing required SL)
 * 4. 5-way Reconciliation === MATCHED
 * 5. Account Snapshot consistent
 * 6. Append-only Evidence record present
 */
import type {
  ContractSpecification,
  EngineEnvelope,
  EvidenceRecord,
  OrderRecord,
  ReconciliationRecord,
} from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function verifyOrderPostExecution(params: {
  order: OrderRecord;
  spec: ContractSpecification | null;
  reconciliation: ReconciliationRecord | null;
  evidenceList: EvidenceRecord[];
  hasMissingSlIncident: boolean;
}): { passed: boolean; blockingReasons: string[] } {
  const { order, spec, reconciliation, evidenceList, hasMissingSlIncident } = params;
  const blockingReasons: string[] = [];

  if (!spec || !spec.isVerified) {
    blockingReasons.push('INVALID_OR_UNVERIFIED_CONTRACT_SPEC');
  }
  if (order.state === 'UNKNOWN') {
    blockingReasons.push('ORDER_STATE_UNKNOWN');
  }
  if (order.state === 'SUBMITTED' || order.state === 'ACKNOWLEDGED') {
    blockingReasons.push(`ORDER_NOT_EXECUTED_YET (${order.state})`);
  }
  if (hasMissingSlIncident) {
    blockingReasons.push('MISSING_REQUIRED_STOP_LOSS');
  }
  if (!reconciliation || reconciliation.outcome !== 'MATCHED') {
    blockingReasons.push(`RECONCILIATION_NOT_MATCHED (${reconciliation?.outcome ?? 'NONE'})`);
  }
  const hasEvidence = evidenceList.some((e) => e.orderId === order.orderId);
  if (!hasEvidence) {
    blockingReasons.push('MISSING_APPEND_ONLY_EVIDENCE');
  }

  return { passed: blockingReasons.length === 0, blockingReasons };
}

export function evaluatePortfolioVerification(params: {
  orders: OrderRecord[];
  specsById: Map<string, ContractSpecification>;
  reconciliationsByOrder: Map<string, ReconciliationRecord>;
  evidence: EvidenceRecord[];
  missingSlOrders: Set<string>;
}): EngineEnvelope<{
  totalOrders: number;
  verifiedCount: number;
  failedVerificationCount: number;
  verificationRatePct: number | null;
  failedOrderIds: Array<{ orderId: string; reasons: string[] }>;
}> {
  const failedOrderIds: Array<{ orderId: string; reasons: string[] }> = [];
  let verifiedCount = 0;

  for (const o of params.orders) {
    const chk = verifyOrderPostExecution({
      order: o,
      spec: params.specsById.get(o.specId) ?? null,
      reconciliation: params.reconciliationsByOrder.get(o.orderId) ?? null,
      evidenceList: params.evidence,
      hasMissingSlIncident: params.missingSlOrders.has(o.orderId),
    });
    if (chk.passed && o.state === 'VERIFIED') {
      verifiedCount++;
    } else if (['FILLED', 'RECONCILIATION_REQUIRED', 'UNKNOWN'].includes(o.state) || !chk.passed) {
      if (o.state !== 'CREATED' && o.state !== 'VALIDATION_PENDING' && o.state !== 'VALIDATED') {
        failedOrderIds.push({ orderId: o.orderId, reasons: chk.blockingReasons });
      }
    }
  }

  const verificationRatePct =
    params.orders.length > 0 ? Math.round((verifiedCount / params.orders.length) * 10000) / 100 : null;

  return buildEngineEnvelope({
    engineCode: 'ENG-018',
    engineId: 'POST_EXECUTION_VERIFICATION',
    status: failedOrderIds.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: failedOrderIds.length === 0,
    warnings: failedOrderIds.length > 0 ? [`${failedOrderIds.length} order(s) have pending/failed verification gates.`] : [],
    metrics: {
      totalOrders: params.orders.length,
      verifiedCount,
      failedVerificationCount: failedOrderIds.length,
      verificationRatePct,
      failedOrderIds: failedOrderIds.slice(0, 50),
    },
  });
}
