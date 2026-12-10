/**
 * ENG-005 – Advanced Position Sizing Engine
 * Supports linear analytical formula AND discrete-step numerical solver for nonlinear/fixed/tiered costs.
 * ALWAYS rounds downward; NEVER increases below minVolume to force a trade; rejects overshoot.
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
  MarketPriceSnapshot,
  PositionSizingResult,
  ProposedTradeInput,
} from '../../shared/types/index.ts';
import { computeCommissionForVolume } from '../costs/index.ts';
import {
  D,
  f002RiskPercentage,
  f003StopLossDistance,
  f004TickCount,
  f006EstimatedLossPerVolumeUnit,
  f007PositionSizing,
  f008VolumeRoundingDown,
} from '../formulas/index.ts';

export function runEng005PositionSizing(params: {
  trade: ProposedTradeInput;
  spec: BrokerSpecificationSnapshot;
  market: MarketPriceSnapshot | null;
  riskBudgetAmount: string;
  riskBase: string;
  tickValueAccountCurrency: string;
}): EngineExecutionResult<PositionSizingResult> {
  const now = new Date().toISOString();
  const errors: string[] = [];
  const warnings: string[] = [];

  const blankResult = (reason: string): EngineExecutionResult<PositionSizingResult> => ({
    engineId: 'ENG-005',
    engineName: 'Advanced Position Sizing Engine',
    executedAtUtc: now,
    status: 'BLOCKED',
    warnings,
    errors: [reason],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      valid: false,
      rejectedReason: reason,
      riskBudgetAmount: params.riskBudgetAmount,
      stopDistancePrice: '0',
      tickCount: '0',
      tickValueAccountCurrency: params.tickValueAccountCurrency,
      spreadCostPerLot: '0',
      commissionCostPerLot: '0',
      slippageCostPerLot: '0',
      swapCostPerLot: '0',
      estimatedLossPerLot: '0',
      rawVolumeLots: '0',
      flooredVolumeLots: '0',
      solverMethod: 'LINEAR_ANALYTICAL',
      recalculatedTotalLoss: '0',
      recalculatedRiskPct: '0',
      postRoundExceedsBudget: false,
      crossCheckTotalLoss: '0',
      crossCheckDelta: '0',
    },
  });

  if (!params.market) {
    return blankResult('MISSING_MARKET_PRICE: Cannot compute spread/sizing without current market quote.');
  }

  let stopDistance: Decimal;
  let tickCount: Decimal;
  try {
    stopDistance = f003StopLossDistance(params.trade.entryPrice, params.trade.stopLoss, params.trade.direction);
    tickCount = f004TickCount(stopDistance, params.spec.tickSize);
  } catch (err) {
    return blankResult(err instanceof Error ? err.message : 'INVALID_STOP_LOSS_GEOMETRY');
  }

  const budget = D(params.riskBudgetAmount);
  const riskBase = D(params.riskBase);
  const tv = D(params.tickValueAccountCurrency);
  const minVol = D(params.spec.minVolume);
  const maxVol = D(params.spec.maxVolume);
  const volStep = D(params.spec.volumeStep);

  const spreadIncluded = params.trade.spreadIncludedInEntryExit ?? true;
  const spreadPoints = D(params.market.spreadPoints);
  const spreadCostPerLot = spreadIncluded ? new Decimal(0) : spreadPoints.mul(tv);
  const slippagePoints = D(params.trade.estimatedSlippagePoints ?? '0');
  const slippageCostPerLot = slippagePoints.mul(tv);

  const holdingDays = Math.max(0, params.trade.expectedHoldingDays ?? 0);
  const swapRatePerDay =
    params.trade.direction === 'BUY'
      ? D(params.spec.swapLongPerLot || '0').abs()
      : D(params.spec.swapShortPerLot || '0').abs();
  const swapCostPerLot =
    holdingDays > 0
      ? params.spec.swapMode === 'POINTS'
        ? swapRatePerDay.mul(tv).mul(holdingDays)
        : swapRatePerDay.mul(holdingDays)
      : new Decimal(0);

  const totalLossForVolume = (vol: Decimal): Decimal => {
    const priceStopLoss = tickCount.mul(tv).mul(vol);
    const variableCosts = spreadCostPerLot.add(slippageCostPerLot).add(swapCostPerLot).mul(vol);
    const comm = computeCommissionForVolume(params.spec, vol);
    return priceStopLoss.add(variableCosts).add(comm);
  };

  const isNonlinear =
    params.spec.commissionModel === 'FIXED_PER_TRADE' || params.spec.commissionModel === 'TIERED';

  let rawVolume: Decimal;
  let flooredVolume: Decimal;
  let solverMethod: 'LINEAR_ANALYTICAL' | 'DISCRETE_STEP_SOLVER' = 'LINEAR_ANALYTICAL';
  let commissionPerLotRef = computeCommissionForVolume(params.spec, new Decimal(1));

  if (!isNonlinear) {
    const estLossPerLot = f006EstimatedLossPerVolumeUnit({
      tickCount,
      tickValueAccountCurrency: tv,
      spreadCostPerLot,
      commissionPerLot: commissionPerLotRef,
      slippageCostPerLot,
      swapCostPerLot,
    });
    rawVolume = f007PositionSizing(budget, estLossPerLot);
    flooredVolume = f008VolumeRoundingDown(rawVolume, volStep);
  } else {
    solverMethod = 'DISCRETE_STEP_SOLVER';
    // Fixed or tiered costs: discrete search over broker steps up to budget
    const variablePerLot = f006EstimatedLossPerVolumeUnit({
      tickCount,
      tickValueAccountCurrency: tv,
      spreadCostPerLot,
      commissionPerLot: 0,
      slippageCostPerLot,
      swapCostPerLot,
    });
    // Upper bound ignoring commission
    const maxStepsCandidate = budget.div(variablePerLot).div(volStep).floor();
    const cappedSteps = Decimal.min(maxStepsCandidate, maxVol.div(volStep).floor());
    let bestVol = new Decimal(0);
    // Binary search on integer steps [0, cappedSteps] for monotonic totalLossForVolume
    let low = 0;
    let high = Math.max(0, cappedSteps.toNumber());
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = volStep.mul(mid);
      if (candidate.eq(0)) {
        low = mid + 1;
        continue;
      }
      const loss = totalLossForVolume(candidate);
      if (loss.lte(budget)) {
        bestVol = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    rawVolume = bestVol;
    flooredVolume = bestVol;
    if (bestVol.gt(0)) {
      commissionPerLotRef = computeCommissionForVolume(params.spec, bestVol).div(bestVol);
    }
  }

  // If user requested explicit volume, cap or reject if exceeding calculated safe size
  if (params.trade.requestedVolumeLots) {
    const reqVol = f008VolumeRoundingDown(D(params.trade.requestedVolumeLots), volStep);
    if (reqVol.gt(flooredVolume)) {
      errors.push(
        `RISK_LIMIT_BREACH: Requested volume (${reqVol.toFixed(2)}) exceeds safe allowed volume (${flooredVolume.toFixed(2)}).`
      );
    } else if (reqVol.gt(0)) {
      flooredVolume = reqVol;
    }
  }

  // Enforce broker limits without ever rounding upward or forcing below-minimum trades
  if (flooredVolume.lt(minVol)) {
    errors.push(
      `MINIMUM_VOLUME_VIOLATION: Computed safe volume (${flooredVolume.toFixed(4)}) is below broker minimum (${minVol.toFixed(4)}). Never increased to force trade.`
    );
  }
  if (flooredVolume.gt(maxVol)) {
    flooredVolume = f008VolumeRoundingDown(maxVol, volStep);
    warnings.push(`VOLUME_CAPPED_AT_BROKER_MAX: Capped at ${flooredVolume.toFixed(2)} lots.`);
  }

  const recalculatedLoss = totalLossForVolume(flooredVolume);
  const postRoundExceedsBudget = recalculatedLoss.gt(budget);
  if (postRoundExceedsBudget) {
    errors.push(
      `POST_ROUND_RISK_OVERSHOOT: Recalculated loss (${recalculatedLoss.toFixed(4)}) exceeds approved budget (${budget.toFixed(4)}).`
    );
  }

  // Independent cross-check formula
  const crossCheckLoss = tickCount
    .mul(tv)
    .mul(flooredVolume)
    .add(spreadCostPerLot.mul(flooredVolume))
    .add(slippageCostPerLot.mul(flooredVolume))
    .add(swapCostPerLot.mul(flooredVolume))
    .add(computeCommissionForVolume(params.spec, flooredVolume));
  const crossCheckDelta = recalculatedLoss.sub(crossCheckLoss).abs();
  if (crossCheckDelta.gt(D('0.0001'))) {
    errors.push(`INDEPENDENT_RECALCULATION_MISMATCH: Delta ${crossCheckDelta.toFixed(6)}.`);
  }

  const recalculatedRiskPct = riskBase.gt(0)
    ? f002RiskPercentage(recalculatedLoss, riskBase).toFixed(4)
    : '0';

  const estLossPerLotOut = f006EstimatedLossPerVolumeUnit({
    tickCount,
    tickValueAccountCurrency: tv,
    spreadCostPerLot,
    commissionPerLot: commissionPerLotRef,
    slippageCostPerLot,
    swapCostPerLot,
  });

  const valid = errors.length === 0 && flooredVolume.gte(minVol) && !postRoundExceedsBudget;

  return {
    engineId: 'ENG-005',
    engineName: 'Advanced Position Sizing Engine',
    executedAtUtc: now,
    status: valid ? 'OK' : 'BLOCKED',
    warnings,
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      valid,
      rejectedReason: errors.length > 0 ? errors.join(' | ') : null,
      riskBudgetAmount: budget.toFixed(4),
      stopDistancePrice: stopDistance.toFixed(4),
      tickCount: tickCount.toFixed(2),
      tickValueAccountCurrency: tv.toFixed(6),
      spreadCostPerLot: spreadCostPerLot.toFixed(4),
      commissionCostPerLot: commissionPerLotRef.toFixed(4),
      slippageCostPerLot: slippageCostPerLot.toFixed(4),
      swapCostPerLot: swapCostPerLot.toFixed(4),
      estimatedLossPerLot: estLossPerLotOut.toFixed(4),
      rawVolumeLots: rawVolume.toFixed(6),
      flooredVolumeLots: flooredVolume.toFixed(4),
      solverMethod,
      recalculatedTotalLoss: recalculatedLoss.toFixed(4),
      recalculatedRiskPct,
      postRoundExceedsBudget,
      crossCheckTotalLoss: crossCheckLoss.toFixed(4),
      crossCheckDelta: crossCheckDelta.toFixed(6),
    },
  };
}
