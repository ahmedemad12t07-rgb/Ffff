/**
 * ENG-003 – Duplicate Order Detection
 * Checks TASK_ID, ORDER_ID, IDEMPOTENCY_KEY, BROKER_ORDER_ID, and EXECUTION_ID uniqueness.
 */
import type { EngineEnvelope, ExecutionFill, OrderRecord } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  collisionType: 'NONE' | 'TASK_ID' | 'ORDER_ID' | 'IDEMPOTENCY_KEY' | 'BROKER_ORDER_ID' | 'EXECUTION_ID';
  existingOrderId: string | null;
  reason: string | null;
}

export function checkOrderIdempotency(
  candidate: {
    taskId: string;
    orderId?: string;
    idempotencyKey: string;
    brokerOrderId?: string | null;
  },
  existingOrders: OrderRecord[]
): DuplicateCheckResult {
  for (const o of existingOrders) {
    if (candidate.orderId && o.orderId === candidate.orderId) {
      return { isDuplicate: true, collisionType: 'ORDER_ID', existingOrderId: o.orderId, reason: `Duplicate ORDER_ID '${candidate.orderId}' blocked.` };
    }
    if (o.taskId === candidate.taskId) {
      return { isDuplicate: true, collisionType: 'TASK_ID', existingOrderId: o.orderId, reason: `Duplicate TASK_ID '${candidate.taskId}' blocked.` };
    }
    if (o.idempotencyKey === candidate.idempotencyKey) {
      return { isDuplicate: true, collisionType: 'IDEMPOTENCY_KEY', existingOrderId: o.orderId, reason: `Duplicate IDEMPOTENCY_KEY '${candidate.idempotencyKey}' blocked.` };
    }
    if (candidate.brokerOrderId && o.brokerOrderId === candidate.brokerOrderId) {
      return { isDuplicate: true, collisionType: 'BROKER_ORDER_ID', existingOrderId: o.orderId, reason: `Duplicate BROKER_ORDER_ID '${candidate.brokerOrderId}' blocked.` };
    }
  }
  return { isDuplicate: false, collisionType: 'NONE', existingOrderId: null, reason: null };
}

export function evaluateDuplicateIntegrity(
  orders: OrderRecord[],
  fills: ExecutionFill[],
  blockedDuplicateAttemptsCount: number
): EngineEnvelope<{
  totalOrders: number;
  duplicateTaskIds: string[];
  duplicateIdempotencyKeys: string[];
  duplicateExecutionIds: string[];
  blockedDuplicateAttemptsCount: number;
  duplicatePreventionRatePct: number | null;
}> {
  const errors: string[] = [];
  const taskSeen = new Set<string>();
  const idemSeen = new Set<string>();
  const execSeen = new Set<string>();
  const duplicateTaskIds: string[] = [];
  const duplicateIdempotencyKeys: string[] = [];
  const duplicateExecutionIds: string[] = [];

  for (const o of orders) {
    if (taskSeen.has(o.taskId)) duplicateTaskIds.push(o.taskId);
    taskSeen.add(o.taskId);
    if (idemSeen.has(o.idempotencyKey)) duplicateIdempotencyKeys.push(o.idempotencyKey);
    idemSeen.add(o.idempotencyKey);
  }

  for (const f of fills) {
    if (execSeen.has(f.executionId)) duplicateExecutionIds.push(f.executionId);
    execSeen.add(f.executionId);
  }

  if (duplicateTaskIds.length > 0 || duplicateIdempotencyKeys.length > 0 || duplicateExecutionIds.length > 0) {
    errors.push('ERR_DUPLICATE_PERSISTENCE_BREACH: Duplicate keys detected in ledger.');
  }

  const totalAttempts = orders.length + blockedDuplicateAttemptsCount;
  const duplicatePreventionRatePct =
    totalAttempts > 0
      ? Math.round(((blockedDuplicateAttemptsCount + orders.length - duplicateTaskIds.length) / totalAttempts) * 10000) / 100
      : null;

  return buildEngineEnvelope({
    engineCode: 'ENG-003',
    engineId: 'DUPLICATE_ORDER_DETECTION',
    status: errors.length > 0 ? 'FAILED' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    metrics: {
      totalOrders: orders.length,
      duplicateTaskIds,
      duplicateIdempotencyKeys,
      duplicateExecutionIds,
      blockedDuplicateAttemptsCount,
      duplicatePreventionRatePct,
    },
  });
}
