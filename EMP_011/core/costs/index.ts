/**
 * ENG-014 – Trading Cost Intelligence
 * Separates actual vs estimated costs and prevents spread double counting.
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
  MarketPriceSnapshot,
} from '../../shared/types/index.ts';
import { D, f019TradingCost } from '../formulas/index.ts';

export interface TradingCostBreakdown {
  volumeLots: string;
  spreadPoints: string;
  spreadCostActualOrEstimated: string;
  spreadEmbeddedInEntryExit: boolean;
  commissionCostEstimated: string;
  commissionModel: string;
  swapCostEstimated: string;
  slippageCostEstimated: string;
  executionFeesActual: string;
  actualRecordedCosts: string;
  estimatedFutureCosts: string;
  totalCombinedCost: string;
  doubleCountingPrevented: boolean;
}

export function computeCommissionForVolume(
  spec: BrokerSpecificationSnapshot,
  volumeLots: Decimal
): Decimal {
  const val = D(spec.commissionValue || '0');
  switch (spec.commissionModel) {
    case 'NONE':
      return new Decimal(0);
    case 'PER_LOT_ROUND_TURN':
      return volumeLots.mul(val);
    case 'PER_LOT_PER_SIDE':
      return volumeLots.mul(val).mul(2);
    case 'FIXED_PER_TRADE':
      return volumeLots.gt(0) ? val : new Decimal(0);
    case 'TIERED': {
      const rules = spec.tieredCommissionRules || [];
      const matched = rules.find(
        (r) => volumeLots.gte(D(r.minLots)) && volumeLots.lte(D(r.maxLots))
      );
      const tierRate = matched ? D(matched.ratePerLot) : val;
      return volumeLots.mul(tierRate);
    }
  }
}

export function runEng014TradingCosts(params: {
  spec: BrokerSpecificationSnapshot;
  market: MarketPriceSnapshot | null;
  volumeLots: string;
  tickValueAccountCurrency: string;
  estimatedSlippagePoints?: string;
  expectedHoldingDays?: number;
  executionFees?: string;
  spreadAlreadyInEntryExit?: boolean;
  actualCommissionPaid?: string;
  actualSwapAccrued?: string;
}): EngineExecutionResult<TradingCostBreakdown> {
  const now = new Date().toISOString();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!params.market) {
    errors.push('MISSING_MARKET_SPREAD_DATA: Market price snapshot required for spread cost.');
  }

  const lots = D(params.volumeLots);
  const tv = D(params.tickValueAccountCurrency);
  const spreadPts = params.market ? D(params.market.spreadPoints) : D(0);
  const slippagePts = D(params.estimatedSlippagePoints ?? '0');
  const holdingDays = Math.max(0, params.expectedHoldingDays ?? 0);
  const execFees = D(params.executionFees ?? '0');
  const spreadEmbedded = params.spreadAlreadyInEntryExit ?? true;

  // Spread cost for `lots`
  const spreadCost = spreadPts.mul(tv).mul(lots);
  const slippageCost = slippagePts.mul(tv).mul(lots);
  const commissionEst = computeCommissionForVolume(params.spec, lots);

  // Estimate swap for expected holding days using worse of long/short when directional swap not pre-selected
  const swapPerLotDay = Decimal.max(
    D(params.spec.swapLongPerLot || '0').abs(),
    D(params.spec.swapShortPerLot || '0').abs()
  );
  const swapEst =
    holdingDays > 0
      ? params.spec.swapMode === 'POINTS'
        ? swapPerLotDay.mul(tv).mul(lots).mul(holdingDays)
        : swapPerLotDay.mul(lots).mul(holdingDays)
      : new Decimal(0);

  const actualCommission = D(params.actualCommissionPaid ?? '0');
  const actualSwap = D(params.actualSwapAccrued ?? '0');
  const actualRecorded = actualCommission.add(actualSwap).add(execFees);

  const totalCombined = f019TradingCost({
    spreadCost,
    commissionCost: commissionEst,
    swapCost: swapEst,
    slippageCost,
    executionFees: execFees,
    spreadAlreadyInEntryExit: spreadEmbedded,
  });

  if (spreadEmbedded) {
    warnings.push('SPREAD_DOUBLE_COUNT_GUARD: Spread excluded from additive cost because entry/exit uses bid/ask prices.');
  }

  return {
    engineId: 'ENG-014',
    engineName: 'Trading Cost Intelligence',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : 'OK',
    warnings,
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      volumeLots: lots.toFixed(4),
      spreadPoints: spreadPts.toFixed(2),
      spreadCostActualOrEstimated: spreadCost.toFixed(4),
      spreadEmbeddedInEntryExit: spreadEmbedded,
      commissionCostEstimated: commissionEst.toFixed(4),
      commissionModel: params.spec.commissionModel,
      swapCostEstimated: swapEst.toFixed(4),
      slippageCostEstimated: slippageCost.toFixed(4),
      executionFeesActual: execFees.toFixed(4),
      actualRecordedCosts: actualRecorded.toFixed(4),
      estimatedFutureCosts: totalCombined.toFixed(4),
      totalCombinedCost: totalCombined.add(actualRecorded).toFixed(4),
      doubleCountingPrevented: true,
    },
  };
}
