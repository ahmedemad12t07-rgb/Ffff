/**
 * ENG-006 – Stop Loss Risk Engine
 * ENG-007 – Reward & Expectancy Engine
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
  ProposedTradeInput,
} from '../../shared/types/index.ts';
import {
  D,
  f002RiskPercentage,
  f003StopLossDistance,
  f004TickCount,
  f021RiskReward,
  f022Expectancy,
  f023ProfitFactor,
} from '../formulas/index.ts';

export interface StopLossRiskResult {
  stopValid: boolean;
  directionValid: boolean;
  stopDistancePrice: string;
  tickCount: string;
  meetsBrokerStopLevel: boolean;
  monetaryRisk: string;
  percentageRisk: string;
  gapRiskEstimate: string;
  slippageRiskEstimate: string;
  rejectionReason: string | null;
}

export function runEng006StopLossRisk(params: {
  trade: Pick<ProposedTradeInput, 'direction' | 'entryPrice' | 'stopLoss' | 'estimatedSlippagePoints'>;
  spec: BrokerSpecificationSnapshot;
  volumeLots: string;
  tickValueAccountCurrency: string;
  riskBase: string;
  gapMultiplier?: string;
}): EngineExecutionResult<StopLossRiskResult> {
  const now = new Date().toISOString();
  const errors: string[] = [];
  let stopDistance = new Decimal(0);
  let tickCount = new Decimal(0);
  let directionValid = false;

  try {
    stopDistance = f003StopLossDistance(params.trade.entryPrice, params.trade.stopLoss, params.trade.direction);
    directionValid = true;
    tickCount = f004TickCount(stopDistance, params.spec.tickSize);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'INVALID_STOP_LOSS');
  }

  const stopLevel = D(params.spec.stopLevelPoints || '0');
  const meetsBrokerStopLevel = directionValid && tickCount.gte(stopLevel);
  if (directionValid && !meetsBrokerStopLevel) {
    errors.push(`STOP_LEVEL_VIOLATION: Tick distance ${tickCount.toFixed(2)} < broker stopLevel ${stopLevel.toFixed(2)}.`);
  }

  const lots = D(params.volumeLots);
  const tv = D(params.tickValueAccountCurrency);
  const slippagePts = D(params.trade.estimatedSlippagePoints ?? '0');
  const baseMonetaryRisk = tickCount.mul(tv).mul(lots);
  const slippageRisk = slippagePts.mul(tv).mul(lots);
  const gapMult = D(params.gapMultiplier ?? '0.25');
  const gapRisk = baseMonetaryRisk.mul(gapMult);
  const totalStopRisk = baseMonetaryRisk.add(slippageRisk);

  let percentageRisk = '0.0000';
  try {
    percentageRisk = f002RiskPercentage(totalStopRisk, params.riskBase).toFixed(4);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'INVALID_RISK_BASE');
  }

  const stopValid = errors.length === 0 && directionValid && meetsBrokerStopLevel;

  return {
    engineId: 'ENG-006',
    engineName: 'Stop Loss Risk Engine',
    executedAtUtc: now,
    status: stopValid ? 'OK' : 'BLOCKED',
    warnings: [],
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      stopValid,
      directionValid,
      stopDistancePrice: stopDistance.toFixed(4),
      tickCount: tickCount.toFixed(2),
      meetsBrokerStopLevel,
      monetaryRisk: totalStopRisk.toFixed(4),
      percentageRisk,
      gapRiskEstimate: gapRisk.toFixed(4),
      slippageRiskEstimate: slippageRisk.toFixed(4),
      rejectionReason: errors.length > 0 ? errors.join(' | ') : null,
    },
  };
}

export interface RewardExpectancyResult {
  potentialReward: string | null;
  potentialLoss: string;
  riskRewardRatio: string | null;
  sampleSize: number;
  verifiedObservationCount: number;
  winRate: string | null;
  averageWin: string | null;
  averageLoss: string | null;
  profitFactor: string | null;
  expectancyPerTrade: string | null;
  expectedValueFromTarget: string | null;
  confidenceAndUncertainty: string;
}

export function runEng007RewardAndExpectancy(params: {
  trade: Pick<ProposedTradeInput, 'direction' | 'entryPrice' | 'stopLoss' | 'takeProfit' | 'historicalObservations'>;
  spec: BrokerSpecificationSnapshot;
  volumeLots: string;
  tickValueAccountCurrency: string;
  potentialLossAmount: string;
}): EngineExecutionResult<RewardExpectancyResult> {
  const now = new Date().toISOString();
  const warnings: string[] = [];
  const lots = D(params.volumeLots);
  const tv = D(params.tickValueAccountCurrency);
  const lossD = D(params.potentialLossAmount);

  let potentialReward: string | null = null;
  let riskRewardRatio: string | null = null;

  if (params.trade.takeProfit) {
    const entry = D(params.trade.entryPrice);
    const tp = D(params.trade.takeProfit);
    const validTp = params.trade.direction === 'BUY' ? tp.gt(entry) : tp.lt(entry);
    if (!validTp) {
      warnings.push('INVALID_TAKE_PROFIT_DIRECTION: Take-profit must be on winning side of entry.');
    } else {
      const rewardTicks = tp.sub(entry).abs().div(D(params.spec.tickSize));
      const rewardAmt = rewardTicks.mul(tv).mul(lots);
      potentialReward = rewardAmt.toFixed(4);
      if (lossD.gt(0)) {
        riskRewardRatio = f021RiskReward(rewardAmt, lossD).toFixed(4);
      }
    }
  } else {
    warnings.push('NO_TAKE_PROFIT_PROVIDED: Reward/Risk ratio unavailable.');
  }

  // Filter strictly to observations with verified provenance
  const rawObs = params.trade.historicalObservations || [];
  const verifiedObs = rawObs.filter((o) => o.sourceVerified);
  if (rawObs.length > verifiedObs.length) {
    warnings.push(
      `UNVERIFIED_OBSERVATIONS_EXCLUDED: Excluded ${rawObs.length - verifiedObs.length} observations lacking source verification.`
    );
  }

  let winRate: string | null = null;
  let averageWin: string | null = null;
  let averageLoss: string | null = null;
  let profitFactor: string | null = null;
  let expectancyPerTrade: string | null = null;
  let expectedValueFromTarget: string | null = null;

  if (verifiedObs.length > 0) {
    const wins = verifiedObs.map((o) => D(o.pnl)).filter((p) => p.gt(0));
    const losses = verifiedObs.map((o) => D(o.pnl)).filter((p) => p.lt(0));
    const wp = D(wins.length).div(verifiedObs.length);
    const grossProfit = wins.reduce((acc, v) => acc.add(v), new Decimal(0));
    const grossLossAbs = losses.reduce((acc, v) => acc.add(v.abs()), new Decimal(0));
    const avgW = wins.length > 0 ? grossProfit.div(wins.length) : new Decimal(0);
    const avgL = losses.length > 0 ? grossLossAbs.div(losses.length) : new Decimal(0);

    winRate = wp.mul(100).toFixed(2);
    averageWin = avgW.toFixed(4);
    averageLoss = avgL.toFixed(4);
    profitFactor = grossLossAbs.gt(0) ? f023ProfitFactor(grossProfit, grossLossAbs).toFixed(4) : null;
    expectancyPerTrade = f022Expectancy(wp, avgW, avgL).toFixed(4);

    if (potentialReward) {
      expectedValueFromTarget = f022Expectancy(wp, D(potentialReward), lossD).toFixed(4);
    }
  }

  const confidenceAndUncertainty =
    verifiedObs.length === 0
      ? 'NO_VERIFIED_HISTORY: Expectancy omitted because provenance-verified historical observations = 0.'
      : verifiedObs.length < 30
      ? `LOW_SAMPLE_UNCERTAINTY (n=${verifiedObs.length} < 30): High statistical variance; treat expectancy as preliminary only.`
      : `ESTABLISHED_SAMPLE (n=${verifiedObs.length}): Historical metrics are descriptive, not guaranteed future outcomes.`;

  return {
    engineId: 'ENG-007',
    engineName: 'Reward & Expectancy Engine',
    executedAtUtc: now,
    status: 'OK',
    warnings,
    errors: [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      potentialReward,
      potentialLoss: lossD.toFixed(4),
      riskRewardRatio,
      sampleSize: rawObs.length,
      verifiedObservationCount: verifiedObs.length,
      winRate,
      averageWin,
      averageLoss,
      profitFactor,
      expectancyPerTrade,
      expectedValueFromTarget,
      confidenceAndUncertainty,
    },
  };
}
