/**
 * ENG-011 – Rejected Order Analyzer
 * Categorizes broker rejections and tracks systemic failure root causes.
 */
import type { EngineEnvelope, OrderRecord } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export type RejectionCategory =
  | 'INSUFFICIENT_MARGIN'
  | 'INVALID_STOPS_OR_FREEZE'
  | 'OFF_QUOTES_OR_SLIPPAGE'
  | 'INVALID_VOLUME'
  | 'MARKET_CLOSED'
  | 'CONNECTION_OR_TIMEOUT'
  | 'GOVERNANCE_OR_SPEC_BLOCK'
  | 'OTHER';

export function classifyRejectionReason(code: string | null, reason: string | null): RejectionCategory {
  const txt = `${code ?? ''} ${reason ?? ''}`.toUpperCase();
  if (txt.includes('MARGIN') || txt.includes('MONEY')) return 'INSUFFICIENT_MARGIN';
  if (txt.includes('STOP') || txt.includes('FREEZE') || txt.includes('SL')) return 'INVALID_STOPS_OR_FREEZE';
  if (txt.includes('QUOTE') || txt.includes('PRICE') || txt.includes('SLIPPAGE')) return 'OFF_QUOTES_OR_SLIPPAGE';
  if (txt.includes('VOLUME') || txt.includes('LOT')) return 'INVALID_VOLUME';
  if (txt.includes('CLOSED') || txt.includes('SESSION')) return 'MARKET_CLOSED';
  if (txt.includes('TIMEOUT') || txt.includes('DISCONNECT') || txt.includes('CONNECT')) return 'CONNECTION_OR_TIMEOUT';
  if (txt.includes('SPEC') || txt.includes('HALT') || txt.includes('CREDENTIAL')) return 'GOVERNANCE_OR_SPEC_BLOCK';
  return 'OTHER';
}

export function analyzeRejectedOrders(orders: OrderRecord[]): EngineEnvelope<{
  totalRejected: number;
  rejectionRatePct: number | null;
  byCategory: Record<RejectionCategory, number>;
  recentRejections: Array<{ orderId: string; category: RejectionCategory; code: string | null; reason: string | null }>;
}> {
  const rejected = orders.filter((o) => o.state === 'REJECTED');
  const byCategory: Record<RejectionCategory, number> = {
    INSUFFICIENT_MARGIN: 0,
    INVALID_STOPS_OR_FREEZE: 0,
    OFF_QUOTES_OR_SLIPPAGE: 0,
    INVALID_VOLUME: 0,
    MARKET_CLOSED: 0,
    CONNECTION_OR_TIMEOUT: 0,
    GOVERNANCE_OR_SPEC_BLOCK: 0,
    OTHER: 0,
  };

  const recentRejections = rejected.slice(0, 30).map((o) => {
    const category = classifyRejectionReason(o.rejectionCode, o.rejectionReason ?? o.lastError);
    byCategory[category]++;
    return {
      orderId: o.orderId,
      category,
      code: o.rejectionCode,
      reason: o.rejectionReason ?? o.lastError,
    };
  });

  const warnings =
    rejected.length > 0 ? [`${rejected.length} rejected order(s) classified across broker/validation categories.`] : [];

  return buildEngineEnvelope({
    engineCode: 'ENG-011',
    engineId: 'REJECTED_ORDER_ANALYZER',
    status: rejected.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: true,
    warnings,
    metrics: {
      totalRejected: rejected.length,
      rejectionRatePct: orders.length > 0 ? Math.round((rejected.length / orders.length) * 10000) / 100 : null,
      byCategory,
      recentRejections,
    },
  });
}
