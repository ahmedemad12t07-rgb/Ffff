/**
 * EMP-013 – Core Deterministic Execution Monitoring Orchestrator
 * Coordinates idempotent order reservation, adapter execution, fill ledger updates,
 * SL/TP integrity checks, 5-way reconciliation, HALT triggering, and append-only evidence.
 */
import crypto from 'node:crypto';
import type { Emp013Role, HaltReason } from '../config/constants.ts';
import type {
  ContractSpecification,
  ExecutionIncident,
  ExecutionTask,
  HaltEvent,
  OrderEvent,
  OrderRecord,
} from '../types/index.ts';
import { MockBrokerAdapter } from '../adapters/mockBrokerAdapter.ts';
import { PaperBrokerAdapter } from '../adapters/paperBrokerAdapter.ts';
import { Mt5DemoAdapter } from '../adapters/mt5DemoAdapter.ts';
import { validateOrderTransition } from '../modules/order-lifecycle/index.ts';
import { validateContractSpecification, validateOrderVolume } from '../modules/volume-validation/index.ts';
import { evaluateStopLossIntegrity } from '../modules/stop-loss/index.ts';
import { evaluateTakeProfitIntegrity } from '../modules/take-profit/index.ts';
import { reconcileSingleOrder } from '../modules/reconciliation/index.ts';
import { computeOrderExecutionCost } from '../modules/execution-cost/index.ts';
import { validateHaltSeparationOfDuties } from '../modules/emergency-protection/index.ts';
import { verifyOrderPostExecution } from '../modules/post-execution-verification/index.ts';
import { calcRemainingVolume, calcWeightedAverageFillPrice, sha256Hex } from '../utils/decimal.ts';
import {
  appendEmp013AuditLog,
  appendEvidenceRecord,
  getContractSpec,
  getOperatingMode,
  getOrder,
  incrementBlockedDuplicatesCount,
  listAccountSnapshots,
  listBrokerAcks,
  listEvidenceRecords,
  listExecutionFills,
  listHaltEvents,
  listIncidents,
  listPositionSnapshots,
  listReconciliationRecords,
  reserveOrderAtomically,
  saveAccountSnapshot,
  saveBrokerAck,
  saveExecutionCost,
  saveExecutionFillIdempotent,
  saveHaltEvent,
  saveIncident,
  saveMarketSnapshot,
  saveOrderEvent,
  savePositionSnapshot,
  saveReconciliationRecord,
  saveSystemHealth,
  updateOrder,
} from '../repositories/sqliteEmp013Repo.ts';

export const mockAdapter = new MockBrokerAdapter();
export const paperAdapter = new PaperBrokerAdapter();
export const mt5DemoAdapter = new Mt5DemoAdapter();

export function getActiveBrokerAdapter() {
  const mode = getOperatingMode();
  if (mode === 'PAPER') return paperAdapter;
  if (mode === 'DEMO') return mt5DemoAdapter;
  return mockAdapter;
}

function emitIncident(params: {
  orderId: string | null;
  engineCode: string;
  category: string;
  severity: ExecutionIncident['severity'];
  title: string;
  description: string;
  escalatedTo?: string | null;
  evidenceRef: string;
}): ExecutionIncident {
  const inc: ExecutionIncident = {
    incidentId: `INC13_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    orderId: params.orderId,
    engineCode: params.engineCode,
    category: params.category,
    severity: params.severity,
    status: params.escalatedTo ? 'ESCALATED' : 'OPEN',
    escalatedTo: params.escalatedTo ?? (params.severity === 'CRITICAL' ? 'MGR-003' : null),
    title: params.title,
    description: params.description,
    evidenceRef: params.evidenceRef,
    createdAtUtc: new Date().toISOString(),
    resolvedAtUtc: null,
    resolvedBy: null,
  };
  saveIncident(inc);
  return inc;
}

export async function triggerSystemHalt(params: {
  reason: HaltReason;
  requestedBy: string;
  requestedRole: Emp013Role;
  note: string;
  autoApply?: boolean;
}): Promise<HaltEvent> {
  const now = new Date().toISOString();
  const adapter = getActiveBrokerAdapter();
  const haltId = `HLT13_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  let state: HaltEvent['state'] = 'HALT_REQUESTED';
  let externalConfirmed = false;
  let appliedBy: string | null = null;
  let appliedRole: Emp013Role | null = null;

  if (params.autoApply) {
    const ext = await adapter.requestExternalHalt(params.reason);
    externalConfirmed = ext.confirmed;
    state = ext.confirmed ? 'HALT_ACTIVE' : 'HALT_FAILED';
    appliedBy = params.requestedBy;
    appliedRole = params.requestedRole;
  }

  const ev: HaltEvent = {
    haltId,
    state,
    reason: params.reason,
    requestedBy: params.requestedBy,
    requestedRole: params.requestedRole,
    appliedBy,
    appliedRole,
    externalGatewayConfirmed: externalConfirmed,
    reviewedBy: null,
    resumedBy: null,
    note: params.note,
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  saveHaltEvent(ev);
  appendEvidenceRecord({
    taskId: 'SYSTEM_HALT',
    orderId: haltId,
    source: 'ENG-017',
    actor: params.requestedBy,
    previousState: 'NORMAL',
    newState: ev.state,
    evidenceReference: `HALT_${ev.reason}_${externalConfirmed ? 'CONFIRMED' : 'UNCONFIRMED'}`,
  });
  appendEmp013AuditLog({
    actorId: params.requestedBy,
    actorRole: params.requestedRole,
    action: 'HALT_TRIGGERED',
    targetType: 'HALT',
    targetId: haltId,
    outcome: state === 'HALT_FAILED' ? 'FAILED' : 'SUCCESS',
    details: { reason: params.reason, state, externalConfirmed },
  });
  return ev;
}

export async function submitMonitoredOrderTask(params: {
  taskId: string;
  sourceUnit: string;
  strategyId: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  requestedVolume: number;
  referenceBid: number;
  referenceAsk: number;
  requestedPrice?: number;
  requestedSl: number | null;
  requestedTp: number | null;
  requireSl: boolean;
  specId: string;
  idempotencyKey: string;
  credentialsVerified: boolean;
  actorId: string;
  actorRole: Emp013Role;
  scenario?:
    | 'NORMAL_FILL'
    | 'PARTIAL_FILL'
    | 'OUT_OF_ORDER_FILLS'
    | 'CANCEL_AFTER_PARTIAL'
    | 'DISCONNECT_UNKNOWN'
    | 'MISSING_SL'
    | 'REJECTED_MARGIN'
    | 'SLIPPAGE_SPIKE';
}): Promise<{
  duplicateBlocked: boolean;
  order: OrderRecord;
  incidents: ExecutionIncident[];
  haltTriggered: HaltEvent | null;
}> {
  const mode = getOperatingMode();
  const incidents: ExecutionIncident[] = [];
  let haltTriggered: HaltEvent | null = null;

  // 1. Governance HALT check: block new order submissions while halted
  const currentHalts = listHaltEvents();
  const latestHalt = currentHalts[0];
  if (latestHalt && ['HALT_REQUESTED', 'HALT_ACTIVE', 'HALT_FAILED', 'RESUME_PENDING'].includes(latestHalt.state)) {
    throw new Error(`ERR_EXECUTION_HALTED (${latestHalt.state}): Cannot submit orders while HALT is active (${latestHalt.reason}).`);
  }

  // 2. Upstream MGR-002 credential verification check
  if (params.sourceUnit === 'MGR-002' && !params.credentialsVerified) {
    throw new Error('ERR_UNVERIFIED_MGR002_CREDENTIALS: Order from MGR-002 rejected without verified credentials.');
  }

  // 3. DEMO adapter hard guard
  if (mode === 'DEMO' && !mt5DemoAdapter.isVerifiedHealthy()) {
    throw new Error('ERR_DEMO_MODE_DISABLED: MT5 Demo Bridge is not connected/verified.');
  }

  // 4. Contract Spec & Volume validation (never assume contract parameters)
  const spec = getContractSpec(params.specId);
  const specCheck = spec ? validateContractSpecification(spec) : { isValid: false, errors: ['SPEC_NOT_FOUND'] };
  if (!spec || !specCheck.isValid) {
    throw new Error(`ERR_INVALID_CONTRACT_SPEC: ${specCheck.errors.join(', ')}`);
  }

  const volCheck = validateOrderVolume(params.requestedVolume, spec);
  if (!volCheck.valid) {
    throw new Error(`ERR_INVALID_VOLUME: ${volCheck.reason}`);
  }

  if (params.requireSl && params.requestedSl === null) {
    haltTriggered = await triggerSystemHalt({
      reason: 'MISSING_SL',
      requestedBy: params.actorId,
      requestedRole: params.actorRole,
      note: `Task ${params.taskId} attempted submission without required Stop Loss.`,
      autoApply: true,
    });
    throw new Error('ERR_MISSING_REQUIRED_SL: Required Stop Loss missing; HALT requested & submission blocked.');
  }

  const now = new Date().toISOString();
  const orderId = `ORD13_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const reqPrice = params.requestedPrice ?? (params.side === 'BUY' ? params.referenceAsk : params.referenceBid);

  const task: ExecutionTask = {
    taskId: params.taskId,
    sourceUnit: params.sourceUnit,
    strategyId: params.strategyId,
    symbol: 'XAUUSD',
    side: params.side,
    orderType: params.orderType,
    requestedVolume: params.requestedVolume,
    referenceBid: params.referenceBid,
    referenceAsk: params.referenceAsk,
    requestedPrice: reqPrice,
    requestedSl: params.requestedSl,
    requestedTp: params.requestedTp,
    requireSl: params.requireSl,
    operatingMode: mode,
    specId: spec.specId,
    idempotencyKey: params.idempotencyKey,
    credentialsVerified: params.credentialsVerified,
    createdBy: params.actorId,
    createdAt: now,
  };

  const initialOrder: OrderRecord = {
    orderId,
    taskId: params.taskId,
    idempotencyKey: params.idempotencyKey,
    brokerOrderId: null,
    symbol: 'XAUUSD',
    side: params.side,
    orderType: params.orderType,
    operatingMode: mode,
    specId: spec.specId,
    state: 'CREATED',
    positionState: 'FLAT',
    verificationState: 'UNVERIFIED',
    requestedVolume: params.requestedVolume,
    filledVolume: 0,
    remainingVolume: params.requestedVolume,
    weightedAvgFillPrice: null,
    referenceBid: params.referenceBid,
    referenceAsk: params.referenceAsk,
    requestedPrice: reqPrice,
    requestedSl: params.requestedSl,
    actualSl: null,
    requestedTp: params.requestedTp,
    actualTp: null,
    rejectionCode: null,
    rejectionReason: null,
    lastError: null,
    createdBy: params.actorId,
    createdAt: now,
    updatedAt: now,
  };

  // 5. Atomic DB reservation (Concurrency Duplicate Protection)
  const reservation = reserveOrderAtomically(task, initialOrder);
  if (!reservation.created) {
    incrementBlockedDuplicatesCount();
    appendEmp013AuditLog({
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'DUPLICATE_ORDER_BLOCKED',
      targetType: 'ORDER',
      targetId: reservation.order.orderId,
      outcome: 'BLOCKED',
      details: { collisionReason: reservation.collisionReason, taskId: params.taskId, idempotencyKey: params.idempotencyKey },
    });
    emitIncident({
      orderId: reservation.order.orderId,
      engineCode: 'ENG-003',
      category: 'DUPLICATE_ORDER',
      severity: 'HIGH',
      title: 'Duplicate Order Submission Blocked',
      description: `Blocked concurrent/repeated request (${reservation.collisionReason})`,
      evidenceRef: `DUP_${sha256Hex(params.idempotencyKey).slice(0, 12)}`,
    });
    return {
      duplicateBlocked: true,
      order: reservation.order,
      incidents: listIncidents().slice(0, 5),
      haltTriggered: null,
    };
  }

  let order = reservation.order;
  const recordStep = (next: OrderRecord['state'], reason: string, source = 'EMP013_ORCHESTRATOR') => {
    const prev = order.state;
    order = { ...order, state: next, updatedAt: new Date().toISOString() };
    updateOrder(order);
    const evRef = `EV_${sha256Hex({ orderId: order.orderId, prev, next, reason }).slice(0, 14)}`;
    saveOrderEvent({
      eventId: `OE_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      orderId: order.orderId,
      taskId: order.taskId,
      previousState: prev,
      newState: next,
      source,
      actor: params.actorId,
      reason,
      evidenceRef: evRef,
      timestampUtc: new Date().toISOString(),
    });
    appendEvidenceRecord({
      taskId: order.taskId,
      orderId: order.orderId,
      source,
      actor: params.actorId,
      previousState: prev,
      newState: next,
      evidenceReference: evRef,
    });
  };

  recordStep('VALIDATION_PENDING', 'Contract spec & pre-submission rules queued');
  recordStep('VALIDATED', `Validated against ${spec.specId} (${spec.accountCurrency})`);
  recordStep('SUBMITTED', `Submitted to ${getActiveBrokerAdapter().adapterId}`);

  // 6. Execute via selected non-real adapter (SIMULATION or PAPER)
  const adapter = getActiveBrokerAdapter();
  const brokerRes = await adapter.submitOrder({ order, spec, scenario: params.scenario });

  if (brokerRes.market) saveMarketSnapshot(brokerRes.market);
  if (brokerRes.account) saveAccountSnapshot(brokerRes.account);

  if (brokerRes.ack) {
    order.brokerOrderId = brokerRes.ack.brokerOrderId;
    saveBrokerAck(brokerRes.ack);
    if (brokerRes.ack.accepted && brokerRes.resultingState !== 'REJECTED') {
      recordStep('ACKNOWLEDGED', `Broker ACK ${brokerRes.ack.brokerOrderId} (${brokerRes.ack.latencyMs}ms)`, adapter.adapterId);
    }
  }

  if (brokerRes.connectionLost || brokerRes.resultingState === 'UNKNOWN') {
    recordStep('UNKNOWN', brokerRes.rejectionReason ?? 'Connection failure; state UNKNOWN', adapter.adapterId);
    order.verificationState = 'RECONCILIATION_REQUIRED';
    order.positionState = 'UNKNOWN';
    updateOrder(order);
    saveSystemHealth(await adapter.getConnectionHealth());
    incidents.push(
      emitIncident({
        orderId: order.orderId,
        engineCode: 'ENG-014',
        category: 'UNKNOWN_ORDER',
        severity: 'CRITICAL',
        title: 'Order Entered UNKNOWN State After Disconnect',
        description: 'Auto-resubmission locked until 5-way reconciliation finishes.',
        escalatedTo: 'MGR-003',
        evidenceRef: `UNK_${order.orderId}`,
      })
    );
    haltTriggered = await triggerSystemHalt({
      reason: 'UNKNOWN_ORDER',
      requestedBy: params.actorId,
      requestedRole: params.actorRole,
      note: `Order ${order.orderId} entered UNKNOWN state after disconnect.`,
      autoApply: true,
    });
    return { duplicateBlocked: false, order, incidents, haltTriggered };
  }

  if (brokerRes.resultingState === 'REJECTED') {
    order.rejectionCode = brokerRes.rejectionCode ?? 'BROKER_REJECTED';
    order.rejectionReason = brokerRes.rejectionReason ?? 'Rejected by broker';
    order.verificationState = 'VERIFIED';
    recordStep('REJECTED', `${order.rejectionCode}: ${order.rejectionReason}`, adapter.adapterId);
    return { duplicateBlocked: false, order, incidents, haltTriggered };
  }

  // 7. Persist Execution Fills idempotently (even if arriving out of order)
  for (const fill of brokerRes.fills) {
    saveExecutionFillIdempotent(fill);
  }
  const persistedFills = listExecutionFills(order.orderId);
  const { filledVolume, remainingVolume } = calcRemainingVolume(order.requestedVolume, persistedFills);
  order.filledVolume = filledVolume;
  order.remainingVolume = remainingVolume;
  order.weightedAvgFillPrice = calcWeightedAverageFillPrice(persistedFills);
  order.actualSl = brokerRes.actualSl;
  order.actualTp = brokerRes.actualTp;
  order.positionState = remainingVolume > 1e-6 ? 'OPEN_PARTIAL' : 'OPEN_FULL';
  updateOrder(order);

  for (const pos of brokerRes.positions) {
    savePositionSnapshot(pos);
  }

  const cost = computeOrderExecutionCost(order, persistedFills, spec);
  if (cost) saveExecutionCost(cost);

  if (brokerRes.resultingState === 'PARTIALLY_FILLED') {
    recordStep('PARTIALLY_FILLED', `Partial fill ${filledVolume}/${order.requestedVolume}`, adapter.adapterId);
  } else if (brokerRes.resultingState === 'CANCELLED') {
    recordStep('PARTIALLY_FILLED', `Partial fill ${filledVolume} prior to cancel`, adapter.adapterId);
    recordStep('CANCELLED', 'Cancelled after partial fill; reconciliation required for remainder', adapter.adapterId);
  } else {
    recordStep('FILLED', `Confirmed fill sum ${filledVolume} @ avg ${order.weightedAvgFillPrice}`, adapter.adapterId);
  }

  // 8. Validate SL/TP & 5-Way Reconciliation
  const allPositions = listPositionSnapshots();
  const specsMap = new Map<string, ContractSpecification>([[spec.specId, spec]]);
  const slCheck = evaluateStopLossIntegrity([order], allPositions, specsMap);
  const tpCheck = evaluateTakeProfitIntegrity([order], allPositions, specsMap);

  if (!slCheck.validationPassed) {
    incidents.push(
      emitIncident({
        orderId: order.orderId,
        engineCode: 'ENG-008',
        category: 'MISSING_SL',
        severity: 'CRITICAL',
        title: 'Missing Required Stop Loss Detected',
        description: slCheck.errors.join(' | '),
        escalatedTo: 'MGR-003',
        evidenceRef: slCheck.evidenceHash,
      })
    );
    haltTriggered = await triggerSystemHalt({
      reason: 'MISSING_SL',
      requestedBy: params.actorId,
      requestedRole: params.actorRole,
      note: `Missing SL on order ${order.orderId}; EMP-013 never auto-inserts SL.`,
      autoApply: true,
    });
  }
  if (!tpCheck.validationPassed) {
    incidents.push(
      emitIncident({
        orderId: order.orderId,
        engineCode: 'ENG-009',
        category: 'INVALID_TP',
        severity: 'HIGH',
        title: 'Take Profit Integrity Issue',
        description: tpCheck.errors.join(' | '),
        evidenceRef: tpCheck.evidenceHash,
      })
    );
  }

  const recon = reconcileSingleOrder({
    order,
    acks: listBrokerAcks(),
    fills: persistedFills,
    positions: allPositions,
    latestAccount: brokerRes.account ?? listAccountSnapshots()[0] ?? null,
    brokerReportedStatus: brokerRes.ack?.rawStatus ?? null,
  });
  saveReconciliationRecord(recon);

  // 9. Post-Execution Verification gate (ENG-018)
  const evList = listEvidenceRecords(200);
  const postCheck = verifyOrderPostExecution({
    order,
    spec,
    reconciliation: recon,
    evidenceList: evList,
    hasMissingSlIncident: slCheck.metrics.missingRequiredSlOrderIds.includes(order.orderId),
  });

  if (postCheck.passed && order.state === 'FILLED') {
    order.verificationState = 'VERIFIED';
    recordStep('RECONCILIATION_REQUIRED', 'Queued for final 5-way reconciliation', 'ENG-012');
    recordStep('VERIFIED', `Post-execution verification passed (${recon.evidenceRef})`, 'ENG-018');
  } else {
    order.verificationState = recon.outcome === 'MISMATCHED' ? 'FAILED' : 'RECONCILIATION_REQUIRED';
    updateOrder(order);
  }

  saveSystemHealth(await adapter.getConnectionHealth());
  return { duplicateBlocked: false, order, incidents, haltTriggered };
}

export function transitionOrderStateWithGuard(params: {
  orderId: string;
  newState: OrderRecord['state'];
  reason: string;
  source: string;
  actorId: string;
  actorRole: Emp013Role;
}): OrderRecord {
  const order = getOrder(params.orderId);
  if (!order) {
    throw new Error(`ERR_ORDER_NOT_FOUND: Order ${params.orderId} does not exist.`);
  }
  const fills = listExecutionFills(order.orderId);
  const latestRecon = listReconciliationRecords().find((r) => r.orderId === order.orderId) ?? null;
  const evidencePresent = listEvidenceRecords(300).some((e) => e.orderId === order.orderId);

  const check = validateOrderTransition({
    order,
    targetState: params.newState,
    fills,
    reconciliationMatched: latestRecon?.outcome === 'MATCHED',
    evidencePresent,
  });

  if (!check.validationPassed) {
    appendEmp013AuditLog({
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'ILLEGAL_ORDER_TRANSITION_BLOCKED',
      targetType: 'ORDER',
      targetId: order.orderId,
      outcome: 'BLOCKED',
      details: { from: order.state, to: params.newState, errors: check.errors },
    });
    throw new Error(check.errors.join(' | '));
  }

  const prev = order.state;
  const updated: OrderRecord = {
    ...order,
    state: params.newState,
    verificationState: params.newState === 'VERIFIED' ? 'VERIFIED' : order.verificationState,
    updatedAt: new Date().toISOString(),
  };
  updateOrder(updated);
  const evRef = `EV_${sha256Hex({ orderId: order.orderId, prev, to: params.newState, reason: params.reason }).slice(0, 14)}`;
  saveOrderEvent({
    eventId: `OE_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    orderId: order.orderId,
    taskId: order.taskId,
    previousState: prev,
    newState: params.newState,
    source: params.source,
    actor: params.actorId,
    reason: params.reason,
    evidenceRef: evRef,
    timestampUtc: new Date().toISOString(),
  });
  appendEvidenceRecord({
    taskId: order.taskId,
    orderId: order.orderId,
    source: params.source,
    actor: params.actorId,
    previousState: prev,
    newState: params.newState,
    evidenceReference: evRef,
  });
  return updated;
}

export async function processHaltStep(params: {
  action: 'REQUEST' | 'APPLY' | 'REVIEW' | 'RESUME';
  actorId: string;
  actorRole: Emp013Role;
  reason: HaltReason;
  note: string;
  externalGatewayConfirmed?: boolean;
}): Promise<HaltEvent> {
  const existing = listHaltEvents()[0] ?? null;
  const guard = validateHaltSeparationOfDuties({
    action: params.action,
    actorId: params.actorId,
    actorRole: params.actorRole,
    existingHalt: existing,
  });
  if (!guard.allowed) {
    appendEmp013AuditLog({
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: `HALT_${params.action}_FORBIDDEN`,
      targetType: 'HALT',
      targetId: existing?.haltId ?? 'NONE',
      outcome: 'BLOCKED',
      details: { reason: guard.reason },
    });
    throw new Error(guard.reason);
  }

  const now = new Date().toISOString();
  if (params.action === 'REQUEST') {
    const ev: HaltEvent = {
      haltId: `HLT13_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      state: 'HALT_REQUESTED',
      reason: params.reason,
      requestedBy: params.actorId,
      requestedRole: params.actorRole,
      appliedBy: null,
      appliedRole: null,
      externalGatewayConfirmed: false,
      reviewedBy: null,
      resumedBy: null,
      note: params.note,
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    saveHaltEvent(ev);
    return ev;
  }

  if (params.action === 'APPLY' && existing) {
    const adapter = getActiveBrokerAdapter();
    const ext =
      params.externalGatewayConfirmed !== undefined
        ? { confirmed: params.externalGatewayConfirmed, detail: 'Explicit gateway flag' }
        : await adapter.requestExternalHalt(existing.reason);
    const updated: HaltEvent = {
      ...existing,
      state: ext.confirmed ? 'HALT_ACTIVE' : 'HALT_FAILED',
      appliedBy: params.actorId,
      appliedRole: params.actorRole,
      externalGatewayConfirmed: ext.confirmed,
      note: `${existing.note} | APPLY: ${ext.detail}`,
      updatedAtUtc: now,
    };
    saveHaltEvent(updated);
    return updated;
  }

  if (params.action === 'REVIEW' && existing) {
    const updated: HaltEvent = {
      ...existing,
      state: 'HALT_CLEARED',
      reviewedBy: params.actorId,
      note: `${existing.note} | REVIEW(${params.actorRole}): ${params.note}`,
      updatedAtUtc: now,
    };
    saveHaltEvent(updated);
    return updated;
  }

  // RESUME
  const updated: HaltEvent = {
    ...existing!,
    state: 'RESUMED',
    resumedBy: params.actorId,
    note: `${existing!.note} | RESUMED(${params.actorRole}): ${params.note}`,
    updatedAtUtc: now,
  };
  saveHaltEvent(updated);
  appendEvidenceRecord({
    taskId: 'SYSTEM_HALT',
    orderId: updated.haltId,
    source: 'ENG-017',
    actor: params.actorId,
    previousState: existing!.state,
    newState: 'RESUMED',
    evidenceReference: `RESUMED_BY_${params.actorRole}`,
  });
  return updated;
}
