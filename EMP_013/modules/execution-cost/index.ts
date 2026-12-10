/**
 * ENG-016 – Execution Cost Analyzer
 * Computes Spread Cost, Adverse Slippage Cost, Commission & Swap strictly using Decimal.js
 * and verified ContractSpecification tickValue/tickSize (never assumed fixed values).
 */
import Decimal from 'decimal.js';
import type {
  ContractSpecification,
  EngineEnvelope,
  ExecutionCostRecord,
  ExecutionFill,
  OrderRecord,
} from '../../types/index.ts';
import { calcSlippage, calcSpread } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function computeOrderExecutionCost(
  order: OrderRecord,
  orderFills: ExecutionFill[],
  spec: ContractSpecification
): ExecutionCostRecord | null {
  if (orderFills.length === 0 || !spec.isVerified || spec.tickSize <= 0 || spec.tickValue <= 0) {
    return null;
  }

  const spreadPrice = calcSpread(order.referenceBid, order.referenceAsk);
  const spreadTicks = new Decimal(spreadPrice).div(spec.tickSize);
  const valuePerLotPerTick = new Decimal(spec.tickValue);

  let spreadCostDec = new Decimal(0);
  let slippageCostDec = new Decimal(0);
  let commissionDec = new Decimal(0);
  let swapDec = new Decimal(0);
  let totalSlipPts = new Decimal(0);

  for (const f of orderFills) {
    const vol = new Decimal(f.fillVolume);
    spreadCostDec = spreadCostDec.plus(spreadTicks.times(valuePerLotPerTick).times(vol));

    const slip = calcSlippage(order.side, f.fillPrice, order.referenceBid, order.referenceAsk);
    const slipTicks = new Decimal(slip.slippagePriceUnits).div(spec.tickSize);
    totalSlipPts = totalSlipPts.plus(slipTicks);
    // Positive slippage = adverse cost; negative = price improvement
    slippageCostDec = slippageCostDec.plus(slipTicks.times(valuePerLotPerTick).times(vol));
    commissionDec = commissionDec.plus(Math.abs(f.commission));
    swapDec = swapDec.plus(Math.abs(f.swap));
  }

  const totalCost = spreadCostDec.plus(slippageCostDec).plus(commissionDec).plus(swapDec);
  const avgSlipPts = totalSlipPts.div(orderFills.length).toDecimalPlaces(2).toNumber();

  return {
    costId: `COST_${order.orderId}`,
    orderId: order.orderId,
    accountCurrency: spec.accountCurrency,
    spreadCost: spreadCostDec.toDecimalPlaces(4).toNumber(),
    slippageCost: slippageCostDec.toDecimalPlaces(4).toNumber(),
    commissionCost: commissionDec.toDecimalPlaces(4).toNumber(),
    swapCost: swapDec.toDecimalPlaces(4).toNumber(),
    totalCost: totalCost.toDecimalPlaces(4).toNumber(),
    slippagePoints: avgSlipPts,
    slippageDirection: avgSlipPts > 0 ? 'ADVERSE' : avgSlipPts < 0 ? 'FAVORABLE' : 'ZERO',
    calculatedAtUtc: new Date().toISOString(),
  };
}

export function evaluatePortfolioExecutionCosts(
  costs: ExecutionCostRecord[]
): EngineEnvelope<{
  evaluatedOrders: number;
  totalSpreadCost: number;
  totalSlippageCost: number;
  totalCommissionCost: number;
  totalSwapCost: number;
  aggregateTotalCost: number;
  currency: string;
}> {
  const sumField = (fn: (c: ExecutionCostRecord) => number) =>
    costs.reduce((acc, c) => new Decimal(acc).plus(fn(c)).toDecimalPlaces(4).toNumber(), 0);

  return buildEngineEnvelope({
    engineCode: 'ENG-016',
    engineId: 'EXECUTION_COST_ANALYZER',
    status: 'SUCCESS',
    validationPassed: true,
    metrics: {
      evaluatedOrders: costs.length,
      totalSpreadCost: sumField((c) => c.spreadCost),
      totalSlippageCost: sumField((c) => c.slippageCost),
      totalCommissionCost: sumField((c) => c.commissionCost),
      totalSwapCost: sumField((c) => c.swapCost),
      aggregateTotalCost: sumField((c) => c.totalCost),
      currency: costs[0]?.accountCurrency ?? 'USC',
    },
  });
}
