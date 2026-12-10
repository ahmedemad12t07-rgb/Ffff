/**
 * ENG-005 – Slippage Intelligence Engine
 * Exact Decimal Equations:
 * BUY:  FillPrice - ReferenceAsk (positive = adverse slippage)
 * SELL: ReferenceBid - FillPrice (positive = adverse slippage)
 */
import Decimal from 'decimal.js';
import type { ContractSpecification, EngineEnvelope, ExecutionFill, OrderRecord } from '../../types/index.ts';
import { calcSlippage } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface SlippageItem {
  executionId: string;
  orderId: string;
  side: 'BUY' | 'SELL';
  fillPrice: number;
  referencePrice: number;
  slippagePriceUnits: number;
  slippagePoints: number;
  direction: 'ADVERSE' | 'FAVORABLE' | 'ZERO';
}

export interface SlippageMetrics {
  evaluatedFills: number;
  avgSlippagePoints: number | null;
  maxAdverseSlippagePoints: number | null;
  adverseFillCount: number;
  favorableFillCount: number;
  spikeAlerts: string[];
  items: SlippageItem[];
}

export function evaluateSlippageIntelligence(
  orders: OrderRecord[],
  fills: ExecutionFill[],
  specsById: Map<string, ContractSpecification>,
  adverseSpikePointsThreshold = 80
): EngineEnvelope<SlippageMetrics> {
  const warnings: string[] = [];
  const orderMap = new Map(orders.map((o) => [o.orderId, o]));
  const items: SlippageItem[] = [];
  const spikeAlerts: string[] = [];

  for (const f of fills) {
    const order = orderMap.get(f.orderId);
    if (!order) continue;
    const spec = specsById.get(order.specId);
    const tickSize = spec?.tickSize && spec.tickSize > 0 ? spec.tickSize : 0.01;
    const res = calcSlippage(order.side, f.fillPrice, order.referenceBid, order.referenceAsk);
    const pts = new Decimal(res.slippagePriceUnits).div(tickSize).toDecimalPlaces(2).toNumber();

    if (pts > adverseSpikePointsThreshold) {
      spikeAlerts.push(`${order.orderId}/${f.executionId}: +${pts} pts adverse slippage`);
      warnings.push(`Adverse slippage spike (+${pts} pts) on order ${order.orderId}.`);
    }

    items.push({
      executionId: f.executionId,
      orderId: order.orderId,
      side: order.side,
      fillPrice: f.fillPrice,
      referencePrice: order.side === 'BUY' ? order.referenceAsk : order.referenceBid,
      slippagePriceUnits: res.slippagePriceUnits,
      slippagePoints: pts,
      direction: res.direction,
    });
  }

  const avgSlippagePoints =
    items.length > 0
      ? new Decimal(items.reduce((s, i) => s + i.slippagePoints, 0)).div(items.length).toDecimalPlaces(2).toNumber()
      : null;
  const maxAdverseSlippagePoints =
    items.length > 0 ? Math.max(...items.map((i) => i.slippagePoints)) : null;

  return buildEngineEnvelope({
    engineCode: 'ENG-005',
    engineId: 'SLIPPAGE_INTELLIGENCE_ENGINE',
    status: spikeAlerts.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: true,
    warnings,
    metrics: {
      evaluatedFills: items.length,
      avgSlippagePoints,
      maxAdverseSlippagePoints,
      adverseFillCount: items.filter((i) => i.direction === 'ADVERSE').length,
      favorableFillCount: items.filter((i) => i.direction === 'FAVORABLE').length,
      spikeAlerts,
      items: items.slice(0, 100),
    },
  });
}
