/**
 * ENG-021 – Scenario & Stress Testing
 * ENG-022 – Monte Carlo Risk Simulation (Seeded Deterministic PRNG, never guarantees)
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
} from '../../shared/types/index.ts';
import { D, f027StressLoss, f028MonteCarloDistribution } from '../formulas/index.ts';

export interface StressTestParams {
  spreadMultiplier: string;
  slippageShockPoints: string;
  gapShockPrice: string;
  consecutiveLossesCount: number;
  correlatedLossFactor: string;
  currencyShockPct: string;
  marginIncreaseMultiplier: string;
  equityShockPct: string;
  liquidityHaircutPct: string;
}

export interface StressTestResult {
  scenarios: Array<{
    scenarioName: string;
    estimatedLoss: string;
    postStressEquity: string;
    postStressDrawdownPct: string;
    postStressMarginLevelPct: string | null;
    survivesEmergencyThreshold: boolean;
  }>;
  combinedWorstCaseLoss: string;
  combinedPostStressEquity: string;
  disclaimer: string;
}

export function runEng021StressTesting(params: {
  account: AccountProfileSnapshot;
  spec: BrokerSpecificationSnapshot;
  volumeLots: string;
  stopLossTicks: string;
  tickValueAccountCurrency: string;
  baseSpreadPoints: string;
  usedMarginForPosition: string;
  emergencyStopThresholdPct: string;
  stress: StressTestParams;
}): EngineExecutionResult<StressTestResult> {
  const now = new Date().toISOString();
  const eq = D(params.account.equity);
  const lots = D(params.volumeLots);
  const tv = D(params.tickValueAccountCurrency);
  const stopLossPerTrade = D(params.stopLossTicks).mul(tv).mul(lots);
  const baseSpreadCost = D(params.baseSpreadPoints).mul(tv).mul(lots);

  // 1. Spread Expansion
  const spreadShockLoss = baseSpreadCost.mul(D(params.stress.spreadMultiplier).sub(1));
  // 2. Slippage Shock
  const slippageShockLoss = D(params.stress.slippageShockPoints).mul(tv).mul(lots);
  // 3. Price Gap
  const gapTicks = D(params.stress.gapShockPrice).div(D(params.spec.tickSize));
  const gapLoss = gapTicks.mul(tv).mul(lots);
  // 4. Consecutive Losses
  const streakLoss = stopLossPerTrade.mul(params.stress.consecutiveLossesCount);
  // 5. Correlated Losses
  const correlatedLoss = stopLossPerTrade.mul(D(params.stress.correlatedLossFactor));
  // 6. Currency Shock
  const currencyShockLoss = eq.mul(D(params.stress.currencyShockPct).abs()).div(100);
  // 7. Margin Requirement Increase
  const shockedMargin = D(params.account.usedMargin).add(
    D(params.usedMarginForPosition).mul(D(params.stress.marginIncreaseMultiplier))
  );
  // 8. Equity Decline
  const equityDeclineLoss = eq.mul(D(params.stress.equityShockPct)).div(100);
  // 9. Liquidity Deterioration
  const liquidityLoss = spreadShockLoss.add(slippageShockLoss).mul(
    new Decimal(1).add(D(params.stress.liquidityHaircutPct).div(100))
  );

  const rawScenarios = [
    { name: 'Spread Expansion', loss: spreadShockLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: 'Slippage Shock', loss: slippageShockLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: 'Price Gap Beyond Stop', loss: stopLossPerTrade.add(gapLoss), margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: `Consecutive Losses (${params.stress.consecutiveLossesCount}x)`, loss: streakLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: 'Correlated Portfolio Shock', loss: correlatedLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: 'Currency Conversion Shock', loss: currencyShockLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: 'Margin Requirement Spike', loss: stopLossPerTrade, margin: shockedMargin },
    { name: 'Direct Equity Decline', loss: equityDeclineLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
    { name: 'Liquidity Deterioration', loss: liquidityLoss, margin: D(params.account.usedMargin).add(D(params.usedMarginForPosition)) },
  ];

  const emergThreshold = D(params.emergencyStopThresholdPct);
  const scenarios = rawScenarios.map((s) => {
    const postEq = Decimal.max(new Decimal(0), eq.sub(s.loss));
    const ddPct = eq.gt(0) ? eq.sub(postEq).div(eq).mul(100) : D(100);
    const marginLvl = s.margin.gt(0) ? postEq.div(s.margin).mul(100).toFixed(2) : null;
    return {
      scenarioName: s.name,
      estimatedLoss: s.loss.toFixed(4),
      postStressEquity: postEq.toFixed(4),
      postStressDrawdownPct: ddPct.toFixed(4),
      postStressMarginLevelPct: marginLvl,
      survivesEmergencyThreshold: ddPct.lt(emergThreshold),
    };
  });

  const combinedWorst = f027StressLoss([
    spreadShockLoss,
    slippageShockLoss,
    gapLoss,
    stopLossPerTrade,
    correlatedLoss,
  ]);
  const combinedPostEq = Decimal.max(new Decimal(0), eq.sub(combinedWorst));

  return {
    engineId: 'ENG-021',
    engineName: 'Scenario & Stress Testing',
    executedAtUtc: now,
    status: combinedPostEq.lte(0) ? 'WARNING' : 'OK',
    warnings: [],
    errors: [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      scenarios,
      combinedWorstCaseLoss: combinedWorst.toFixed(4),
      combinedPostStressEquity: combinedPostEq.toFixed(4),
      disclaimer: 'Stress test results illustrate adversarial shocks and are not forecasts.',
    },
  };
}

// Seeded Mulberry32 PRNG for deterministic reproducibility
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MonteCarloInput {
  simulations: number;
  horizonTrades: number;
  samplingMethod: 'HISTORICAL_BOOTSTRAP' | 'TRADE_SEQUENCE' | 'PARAMETRIC' | 'CORRELATED_RETURN';
  seed: number;
  historicalDataPeriod: string;
  riskPerTradePct: string;
  ruinThresholdPct: string;
  limitBreachPct: string;
  tradeReturnsPct: number[];
}

export interface MonteCarloResult {
  simulations: number;
  horizonTrades: number;
  samplingMethod: MonteCarloInput['samplingMethod'];
  seed: number;
  historicalDataPeriod: string;
  drawdownDistributionPct: {
    mean: string;
    p50: string;
    p95: string;
    p99: string;
    max: string;
  };
  terminalEquityIndexDistribution: {
    mean: string;
    p50: string;
    p95: string;
    p99: string;
    max: string;
  };
  riskOfRuinPct: string;
  probabilityOfLimitBreachPct: string;
  medianRecoveryTrades: number;
  assumptions: string[];
  limitations: string[];
  sensitivityAtDoubleRiskRuinPct: string;
  disclaimer: string;
}

export function runEng022MonteCarlo(input: MonteCarloInput): EngineExecutionResult<MonteCarloResult> {
  const now = new Date().toISOString();
  const errors: string[] = [];

  if (input.simulations < 10 || input.simulations > 20000) {
    errors.push('INVALID_SIMULATION_COUNT');
  }
  if (!input.tradeReturnsPct || input.tradeReturnsPct.length < 5) {
    errors.push('INSUFFICIENT_HISTORICAL_RETURNS: At least 5 historical trade returns required.');
  }
  if (errors.length > 0) {
    return {
      engineId: 'ENG-022',
      engineName: 'Monte Carlo Risk Simulation',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors,
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        simulations: input.simulations,
        horizonTrades: input.horizonTrades,
        samplingMethod: input.samplingMethod,
        seed: input.seed,
        historicalDataPeriod: input.historicalDataPeriod,
        drawdownDistributionPct: { mean: '0', p50: '0', p95: '0', p99: '0', max: '0' },
        terminalEquityIndexDistribution: { mean: '100', p50: '100', p95: '100', p99: '100', max: '100' },
        riskOfRuinPct: '0',
        probabilityOfLimitBreachPct: '0',
        medianRecoveryTrades: 0,
        assumptions: [],
        limitations: [],
        sensitivityAtDoubleRiskRuinPct: '0',
        disclaimer: 'Simulation blocked due to invalid input.',
      },
    };
  }

  const runBatch = (riskMultiplier: number, seedOffset: number) => {
    const rng = mulberry32(input.seed + seedOffset);
    const maxDrawdowns: number[] = [];
    const terminalEquities: number[] = [];
    const recoveryDurations: number[] = [];
    let ruinCount = 0;
    let breachCount = 0;
    const ruinThresh = Number(input.ruinThresholdPct);
    const breachThresh = Number(input.limitBreachPct);
    const returns = input.tradeReturnsPct;

    // Parametric stats if needed
    const meanRet = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance =
      returns.reduce((a, b) => a + (b - meanRet) * (b - meanRet), 0) / Math.max(1, returns.length - 1);
    const stdRet = Math.sqrt(variance);

    for (let s = 0; s < input.simulations; s++) {
      let equity = 100;
      let peak = 100;
      let maxDd = 0;
      let ddTrades = 0;
      let maxRecovery = 0;
      let ruined = false;
      let breached = false;

      const startIdx = Math.floor(rng() * returns.length);
      for (let t = 0; t < input.horizonTrades; t++) {
        let rPct: number;
        if (input.samplingMethod === 'PARAMETRIC') {
          const u1 = Math.max(1e-9, rng());
          const u2 = rng();
          const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
          rPct = meanRet + stdRet * z;
        } else if (input.samplingMethod === 'TRADE_SEQUENCE') {
          rPct = returns[(startIdx + t) % returns.length];
        } else if (input.samplingMethod === 'CORRELATED_RETURN') {
          const base = returns[Math.floor(rng() * returns.length)];
          const corrShock = t > 0 && rng() < 0.35 ? -Math.abs(base) : base;
          rPct = corrShock;
        } else {
          // HISTORICAL_BOOTSTRAP
          rPct = returns[Math.floor(rng() * returns.length)];
        }

        const scaledReturn = (rPct * riskMultiplier) / 100;
        equity = Math.max(0, equity * (1 + scaledReturn));
        if (equity >= peak) {
          peak = equity;
          if (ddTrades > maxRecovery) maxRecovery = ddTrades;
          ddTrades = 0;
        } else {
          ddTrades += 1;
          const dd = ((peak - equity) / peak) * 100;
          if (dd > maxDd) maxDd = dd;
          if (dd >= breachThresh) breached = true;
          if (dd >= ruinThresh) ruined = true;
        }
      }
      if (ruined) ruinCount += 1;
      if (breached) breachCount += 1;
      maxDrawdowns.push(maxDd);
      terminalEquities.push(equity);
      recoveryDurations.push(maxRecovery);
    }

    return { maxDrawdowns, terminalEquities, recoveryDurations, ruinCount, breachCount };
  };

  const primary = runBatch(1, 0);
  const sensitivity = runBatch(2, 999);

  const ddDist = f028MonteCarloDistribution(primary.maxDrawdowns);
  const eqDist = f028MonteCarloDistribution(primary.terminalEquities);
  const recSorted = [...primary.recoveryDurations].sort((a, b) => a - b);
  const medianRec = recSorted[Math.floor(recSorted.length * 0.5)] || 0;

  return {
    engineId: 'ENG-022',
    engineName: 'Monte Carlo Risk Simulation',
    executedAtUtc: now,
    status: 'OK',
    warnings: [],
    errors: [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      simulations: input.simulations,
      horizonTrades: input.horizonTrades,
      samplingMethod: input.samplingMethod,
      seed: input.seed,
      historicalDataPeriod: input.historicalDataPeriod,
      drawdownDistributionPct: {
        mean: ddDist.mean.toFixed(2),
        p50: ddDist.p50.toFixed(2),
        p95: ddDist.p95.toFixed(2),
        p99: ddDist.p99.toFixed(2),
        max: ddDist.max.toFixed(2),
      },
      terminalEquityIndexDistribution: {
        mean: eqDist.mean.toFixed(2),
        p50: eqDist.p50.toFixed(2),
        p95: eqDist.p95.toFixed(2),
        p99: eqDist.p99.toFixed(2),
        max: eqDist.max.toFixed(2),
      },
      riskOfRuinPct: ((primary.ruinCount / input.simulations) * 100).toFixed(2),
      probabilityOfLimitBreachPct: ((primary.breachCount / input.simulations) * 100).toFixed(2),
      medianRecoveryTrades: medianRec,
      assumptions: [
        `Fixed fractional risk scale anchored to ${input.riskPerTradePct}% baseline.`,
        `Sampling method: ${input.samplingMethod}.`,
        'Execution slippage and extreme black-swan gaps beyond historical sample may understate tail risk.',
      ],
      limitations: [
        'Simulated probabilities are statistical estimates conditional on input return sample, NEVER guarantees of capital safety.',
        'Does not account for sudden broker margin changes or overnight market halts.',
      ],
      sensitivityAtDoubleRiskRuinPct: ((sensitivity.ruinCount / input.simulations) * 100).toFixed(2),
      disclaimer: 'Simulated probabilities are NOT guarantees. Historical regimes can shift abruptly.',
    },
  };
}
