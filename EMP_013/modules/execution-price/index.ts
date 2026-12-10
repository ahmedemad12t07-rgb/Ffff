/**
 * ENG-004 – Execution Price Validator
 * Validates fill price bounds, stale quotes, tick-size alignment, and digits precision via Decimal.js.
 */
import Decimal from 'decimal.js';
import type { ContractSpecification, EngineEnvelope, ExecutionFill, MarketSnapshot, OrderRecord } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface PriceValidationMetrics {
  checkedFills: number;
  invalidPriceCount: number;
  staleQuoteWarnings: number;
  outOfBandFills: string[];
  invalidTickAlignmentFills: string[];
}

export function validateExecutionPrices(
  orders: OrderRecord[],
  fills: ExecutionFill[],
  markets: MarketSnapshot[],
  specsById: Map<string, ContractSpecification>,
  maxPriceDeviationPoints = 500 // 5.00 USD on XAUUSD 0.01 tick
): EngineEnvelope<PriceValidationMetrics> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const orderMap = new Map(orders.map((o) => [o.orderId, o]));
  const outOfBandFills: string[] = [];
  const invalidTickAlignmentFills: string[] = [];
  let staleQuoteWarnings = 0;

  for (const m of markets) {
    if (m.stale) staleQuoteWarnings++;
  }
  if (staleQuoteWarnings > 0) {
    warnings.push(`${staleQuoteWarnings} stale market quote snapshot(s) detected.`);
  }

  for (const f of fills) {
    const order = orderMap.get(f.orderId);
    if (!order) continue;
    const spec = specsById.get(order.specId);

    if (!Number.isFinite(f.fillPrice) || f.fillPrice <= 0) {
      outOfBandFills.push(f.executionId);
      errors.push(`Non-finite/non-positive fillPrice ${f.fillPrice} on execution ${f.executionId}.`);
      continue;
    }

    const refPrice = order.side === 'BUY' ? order.referenceAsk : order.referenceBid;
    const tickSize = spec?.tickSize && spec.tickSize > 0 ? spec.tickSize : 0.01;
    const devPoints = new Decimal(f.fillPrice).minus(refPrice).abs().div(tickSize).toNumber();
    if (devPoints > maxPriceDeviationPoints) {
      outOfBandFills.push(f.executionId);
      errors.push(
        `Execution ${f.executionId} fillPrice ${f.fillPrice} deviates ${devPoints.toFixed(1)} ticks from ref ${refPrice}.`
      );
    }

    if (spec && spec.tickSize > 0) {
      const rem = new Decimal(f.fillPrice).div(spec.tickSize);
      if (!rem.isInteger()) {
        invalidTickAlignmentFills.push(f.executionId);
        warnings.push(`Fill ${f.executionId} price ${f.fillPrice} not aligned to tickSize ${spec.tickSize}.`);
      }
    }
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-004',
    engineId: 'EXECUTION_PRICE_VALIDATOR',
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      checkedFills: fills.length,
      invalidPriceCount: outOfBandFills.length,
      staleQuoteWarnings,
      outOfBandFills,
      invalidTickAlignmentFills,
    },
  });
}
