/**
 * ENG-012 – Position Reconciliation Engine
 * 5-Way Comparison:
 * 1. Internal Order Ledger
 * 2. Broker Order History
 * 3. Broker Execution History (Fills)
 * 4. Actual Open Positions
 * 5. Account State
 * Never yields VERIFIED unless outcome === MATCHED.
 */
import Decimal from 'decimal.js';
import type { ReconciliationOutcome } from '../../config/constants.ts';
import type {
  AccountSnapshot,
  BrokerAcknowledgment,
  EngineEnvelope,
  ExecutionFill,
  OrderRecord,
  PositionSnapshot,
  ReconciliationRecord,
} from '../../types/index.ts';
import { sha256Hex } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function reconcileSingleOrder(params: {
  order: OrderRecord;
  acks: BrokerAcknowledgment[];
  fills: ExecutionFill[];
  positions: PositionSnapshot[];
  latestAccount: AccountSnapshot | null;
  brokerReportedStatus?: string | null;
}): ReconciliationRecord {
  const { order, acks, fills, positions, latestAccount, brokerReportedStatus } = params;
  const discrepancies: string[] = [];

  const orderFills = fills.filter((f) => f.orderId === order.orderId);
  const brokerExecutionVol = orderFills.reduce((acc, f) => new Decimal(acc).plus(f.fillVolume).toNumber(), 0);
  const pos = positions.find((p) => p.orderId === order.orderId) ?? null;
  const actualPositionVol = pos ? pos.volume : 0;
  const brokerOrderStatus = brokerReportedStatus ?? acks.find((a) => a.orderId === order.orderId)?.rawStatus ?? null;
  const accountConsistent = latestAccount ? latestAccount.consistent : false;

  if (!latestAccount) {
    discrepancies.push('ACCOUNT_SNAPSHOT_MISSING');
  } else if (!latestAccount.consistent) {
    discrepancies.push(`ACCOUNT_INCONSISTENT: ${latestAccount.discrepancyNote ?? 'Equity/Margin mismatch'}`);
  }

  let outcome: ReconciliationOutcome = 'MATCHED';

  if (order.state === 'UNKNOWN') {
    outcome = 'UNKNOWN';
    discrepancies.push('ORDER_IN_UNKNOWN_STATE');
  } else if (order.state === 'REJECTED') {
    if (brokerExecutionVol > 0 || actualPositionVol > 0) {
      outcome = 'MISMATCHED';
      discrepancies.push(`REJECTED_ORDER_HAS_EXECUTION_OR_POSITION (fills=${brokerExecutionVol}, pos=${actualPositionVol})`);
    } else {
      outcome = 'MATCHED';
    }
  } else if (order.state === 'CANCELLED') {
    if (Math.abs(order.filledVolume - brokerExecutionVol) > 1e-6) {
      outcome = 'MISMATCHED';
      discrepancies.push(`CANCELLED_FILL_MISMATCH: internal=${order.filledVolume}, exec=${brokerExecutionVol}`);
    } else if (brokerExecutionVol > 0 && Math.abs(actualPositionVol - brokerExecutionVol) > 1e-6) {
      outcome = 'PARTIALLY_MATCHED';
      discrepancies.push(`CANCELLED_AFTER_PARTIAL_POSITION_DELTA: fills=${brokerExecutionVol}, pos=${actualPositionVol}`);
    } else {
      outcome = 'MATCHED';
    }
  } else if (['FILLED', 'PARTIALLY_FILLED', 'RECONCILIATION_REQUIRED', 'VERIFIED'].includes(order.state)) {
    if (orderFills.length === 0 && !brokerOrderStatus) {
      outcome = 'DATA_MISSING';
      discrepancies.push('MISSING_BROKER_EXECUTION_HISTORY_AND_STATUS');
    } else if (Math.abs(order.filledVolume - brokerExecutionVol) > 1e-6) {
      outcome = 'MISMATCHED';
      discrepancies.push(`FILL_VOLUME_MISMATCH: internal=${order.filledVolume}, brokerFills=${brokerExecutionVol}`);
    } else if (brokerOrderStatus === 'REJECTED' && brokerExecutionVol > 0) {
      outcome = 'MISMATCHED';
      discrepancies.push('CONFLICT_BROKER_STATUS_REJECTED_VS_EXECUTIONS');
    } else if (brokerExecutionVol > 0 && !pos) {
      outcome = 'MISMATCHED';
      discrepancies.push(`OPEN_POSITION_MISSING_FOR_FILLED_ORDER (execVol=${brokerExecutionVol})`);
    } else if (pos && Math.abs(pos.volume - brokerExecutionVol) > 1e-6) {
      outcome = 'MISMATCHED';
      discrepancies.push(`POSITION_VOLUME_MISMATCH: execVol=${brokerExecutionVol}, actualPos=${pos.volume}`);
    } else if (!accountConsistent) {
      outcome = 'PARTIALLY_MATCHED';
    } else {
      outcome = 'MATCHED';
    }
  } else {
    if (brokerExecutionVol > 0 || actualPositionVol > 0) {
      outcome = 'MISMATCHED';
      discrepancies.push(`UNEXPECTED_EXECUTION_FOR_STATE_${order.state}`);
    } else {
      outcome = 'DATA_MISSING';
      discrepancies.push(`ORDER_NOT_YET_FINALIZED (${order.state})`);
    }
  }

  const evidenceRef = `RECON_${sha256Hex({
    orderId: order.orderId,
    outcome,
    brokerExecutionVol,
    actualPositionVol,
    discrepancies,
  }).slice(0, 16)}`;

  return {
    reconciliationId: `REC_${order.orderId}_${Date.now()}`,
    orderId: order.orderId,
    outcome,
    internalStatus: order.state,
    brokerOrderStatus,
    internalFilledVol: order.filledVolume,
    brokerExecutionVol,
    actualPositionVol,
    accountConsistent,
    discrepancies,
    evidenceRef,
    reconciledAtUtc: new Date().toISOString(),
  };
}

export function evaluatePortfolioReconciliation(
  records: ReconciliationRecord[]
): EngineEnvelope<{
  totalEvaluated: number;
  matchedCount: number;
  mismatchedCount: number;
  unknownCount: number;
  dataMissingCount: number;
  reconciliationRatePct: number | null;
}> {
  const errors: string[] = [];
  const warnings: string[] = [];
  let matched = 0;
  let mismatched = 0;
  let unknown = 0;
  let dataMissing = 0;

  for (const r of records) {
    if (r.outcome === 'MATCHED') matched++;
    else if (r.outcome === 'MISMATCHED' || r.outcome === 'RECONCILIATION_FAILED') {
      mismatched++;
      errors.push(`Order ${r.orderId}: ${r.outcome} (${r.discrepancies.join('; ')})`);
    } else if (r.outcome === 'UNKNOWN') {
      unknown++;
      warnings.push(`Order ${r.orderId} UNKNOWN in reconciliation.`);
    } else {
      dataMissing++;
    }
  }

  const rate =
    records.length > 0 ? Math.round((matched / records.length) * 10000) / 100 : null;

  return buildEngineEnvelope({
    engineCode: 'ENG-012',
    engineId: 'POSITION_RECONCILIATION_ENGINE',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0 && unknown === 0,
    errors,
    warnings,
    metrics: {
      totalEvaluated: records.length,
      matchedCount: matched,
      mismatchedCount: mismatched,
      unknownCount: unknown,
      dataMissingCount: dataMissing,
      reconciliationRatePct: rate,
    },
  });
}
