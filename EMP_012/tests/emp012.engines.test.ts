import { describe, expect, it } from 'vitest';
import { OFFICIAL_30_ENGINES } from '../config/constants.ts';
import { runEngine001Statistical } from '../engines/statistical/index.ts';
import { runEngine002Probability } from '../engines/probability/index.ts';
import { runEngine003Expectancy } from '../engines/expectancy/index.ts';
import { runEngine004Distribution } from '../engines/distribution/index.ts';
import { runEngine005Volatility } from '../engines/volatility/index.ts';
import { runEngine006Drawdown } from '../engines/drawdown/index.ts';
import { exactIidMaxStreakAtLeastK, runEngine007LosingStreak } from '../engines/losing-streak/index.ts';
import { runEngine008WinningStreak } from '../engines/winning-streak/index.ts';
import { runEngine009MonteCarlo } from '../engines/monte-carlo/index.ts';
import { runEngine010RiskOfRuin } from '../engines/risk-of-ruin/index.ts';
import { runEngine011Var } from '../engines/var/index.ts';
import { runEngine012Cvar } from '../engines/cvar/index.ts';
import { runEngine013TailRisk } from '../engines/tail-risk/index.ts';
import { runEngine014Correlation } from '../engines/correlation/index.ts';
import { runEngine015Dependence } from '../engines/dependence/index.ts';
import { runEngine016OutOfSample } from '../engines/out-of-sample/index.ts';
import { runEngine017WalkForward } from '../engines/walk-forward/index.ts';
import { runEngine018ParameterSensitivity } from '../engines/parameter-sensitivity/index.ts';
import { runEngine019Overfitting } from '../engines/overfitting/index.ts';
import { runEngine020LookAheadAudit } from '../engines/look-ahead-bias/index.ts';
import { runEngine021DataSnooping } from '../engines/data-snooping/index.ts';
import { runEngine022MultipleTesting } from '../engines/multiple-testing/index.ts';
import { runEngine023Confidence } from '../engines/confidence/index.ts';
import { runEngine024RegimeRisk } from '../engines/regime-risk/index.ts';
import { runEngine025NonNormal } from '../engines/non-normal/index.ts';
import { runEngine026Robustness } from '../engines/robustness/index.ts';
import { runEngine027TransactionCost } from '../engines/transaction-cost/index.ts';
import { runEngine028ModelValidation } from '../engines/model-validation/index.ts';
import { runEngine029IndependentRecalculation } from '../engines/independent-recalculation/index.ts';
import { runAll30Emp012Engines } from '../engines/registry.ts';
import { buildXauusdCentSpec, previewAndValidateDataset } from '../services/ingestion/index.ts';
import type { NormalizedTradeRecord, QuantitativeDatasetRecord } from '../types/index.ts';

function makeTrades(pnls: number[], opts?: { withLeakage?: boolean }): NormalizedTradeRecord[] {
  const base = Date.UTC(2025, 0, 1, 8, 0, 0);
  return pnls.map((pnl, i) => {
    const openTs = base + i * 3600_000;
    const closeTs = openTs + 1800_000;
    return {
      tradeId: `TR_${i + 1}`,
      strategyId: 'STRAT_TEST',
      symbol: 'XAUUSD',
      timeframe: 'M15',
      side: i % 2 === 0 ? 'BUY' : 'SELL',
      openTs,
      closeTs,
      openTimeIso: new Date(openTs).toISOString(),
      closeTimeIso: new Date(closeTs).toISOString(),
      featureAvailableTs: opts?.withLeakage && i === 0 ? closeTs + 60_000 : openTs - 120_000,
      signalTs: openTs - 60_000,
      openPrice: 2650 + i * 0.5,
      closePrice: 2652 + i * 0.5,
      stopLoss: 2645,
      takeProfit: 2660,
      volumeLots: 0.1,
      grossPnl: pnl + 10,
      netPnl: pnl,
      commission: 4,
      swap: 0,
      spreadCost: 4,
      slippageCost: 2,
      totalExplicitCost: 10,
      costProvenance: 'ACTUAL',
      initialRiskAmount: 100,
      rMultiple: pnl / 100,
      returnPct: (pnl / 10_000) * 100,
      equityBefore: null,
      equityAfter: null,
      regimeTag: i % 2 === 0 ? 'TREND' : 'RANGE',
      sessionTag: 'LONDON',
      volatilityBucket: 'NORMAL_ATR',
      dataScope: 'BACKTEST',
      accountCurrency: 'USC',
      holdingMinutes: 30,
      isPartialExit: false,
    };
  });
}

describe('EMP-012 Exact Mathematical Fixtures & 30 Quantitative Engines', () => {
  it('registers exactly 30 official engines', () => {
    expect(OFFICIAL_30_ENGINES).toHaveLength(30);
  });

  it('matches §18 exact reference fixtures for mean, sample/pop variance, expectancy, PF, drawdown & zero variance', () => {
    // 1. Mean([1,2,3,4,5]) = 3; Sample Var = 2.5; Pop Var = 2.0
    const s1 = runEngine001Statistical([], [1, 2, 3, 4, 5]);
    expect(s1.metrics.meanNetPnl).toBe(3);
    expect(s1.metrics.sampleVarianceNetPnl).toBe(2.5);
    expect(s1.metrics.populationVarianceNetPnl).toBe(2);

    // 2. Expectancy([100, 100, -50, -50]) = +25; PF = 200 / 100 = 2.0
    const s3 = runEngine003Expectancy([], [100, 100, -50, -50]);
    expect(s3.metrics.netExpectancyPerTrade).toBe(25);
    expect(s3.metrics.formulaVerificationNetExpectancy).toBe(25);
    expect(s3.metrics.profitFactorNet).toBe(2);

    // 3. Drawdown([1000, 1200, 900, 1100]) = 25% (300 abs)
    const dd = runEngine006Drawdown([1000, 1200, 900, 1100]);
    expect(dd.metrics.maxDrawdownAbs).toBe(300);
    expect(dd.metrics.maxDrawdownPct).toBe(25);

    // 4. Zero Variance([5,5,5,5]) => SD=0, Sharpe/Sortino null (never Infinity or NaN)
    const zv = runEngine005Volatility([5, 5, 5, 5]);
    expect(zv.metrics.volatilitySample).toBe(0);
    expect(zv.metrics.sharpePerTrade).toBeNull();
    expect(zv.metrics.sortinoPerTrade).toBeNull();
    expect(zv.edgeCasesTriggered).toContain('ZERO_VARIANCE');
  });

  it('handles §17 edge cases cleanly (empty, 1 trade, all wins, all losses, all breakeven, negative equity, NaN/Inf)', () => {
    // Empty
    expect(runEngine001Statistical([]).status).toBe('BLOCKED');
    expect(runEngine006Drawdown([]).status).toBe('BLOCKED');

    // 1 trade
    const single = runEngine001Statistical([], [42]);
    expect(single.metrics.meanNetPnl).toBe(42);
    expect(single.metrics.sampleVarianceNetPnl).toBeNull();

    // All wins -> PF null (never Infinity)
    const allWins = runEngine001Statistical([], [10, 20, 30]);
    expect(allWins.metrics.profitFactorNet).toBeNull();
    expect(allWins.edgeCasesTriggered).toContain('ALL_WINS_NO_LOSSES');

    // All losses -> PF 0
    const allLosses = runEngine001Statistical([], [-10, -20]);
    expect(allLosses.metrics.profitFactorNet).toBe(0);

    // All breakeven
    const beTrades = makeTrades([0, 0, 0]);
    const beProb = runEngine002Probability(beTrades);
    expect(beProb.metrics.winProbability).toBe(0);
    expect(beProb.metrics.breakevenProbability).toBe(1);

    // Negative equity
    const negEq = runEngine006Drawdown([1000, 200, -150, 300]);
    expect(negEq.metrics.negativeEquityDetected).toBe(true);
    expect(negEq.metrics.maxDrawdownPct).toBe(100);

    // NaN/Inf input blocked
    const nanBlock = runEngine001Statistical([], [10, Number.NaN, 20]);
    expect(nanBlock.status).toBe('BLOCKED');
  });

  it('maintains coherent VaR <= CVaR and reproducible seeded Monte Carlo trajectories', () => {
    const sample = [-250, 120, 180, -90, -160, 210, 95, -310, 155, 140, -80, 220, -120, 175, -190, 240];
    const v = runEngine011Var(sample, { confidenceLevel: 0.95, capitalBase: 10_000, seed: 777 });
    const c = runEngine012Cvar(sample, { confidenceLevel: 0.95, capitalBase: 10_000, seed: 777 });

    for (let i = 0; i < c.metrics.levels.length; i++) {
      expect(c.metrics.levels[i].historicalCvarLoss).toBeGreaterThanOrEqual(
        v.metrics.levels[i].historicalVarLoss
      );
    }

    const mcA = runEngine009MonteCarlo(sample, {
      mode: 'CIRCULAR_BLOCK_BOOTSTRAP',
      iterations: 500,
      horizonTrades: 100,
      seed: 9999,
      initialCapital: 10_000,
    });
    const mcB = runEngine009MonteCarlo(sample, {
      mode: 'CIRCULAR_BLOCK_BOOTSTRAP',
      iterations: 500,
      horizonTrades: 100,
      seed: 9999,
      initialCapital: 10_000,
    });
    expect(mcA.reproducibilityHash).toBe(mcB.reproducibilityHash);
    expect(mcA.metrics.terminalEquityDistribution.median).toBe(mcB.metrics.terminalEquityDistribution.median);
  });

  it('computes exact IID streak DP and verifies Risk of Ruin ordering under stress', () => {
    // P(at least 2 consecutive losses in 3 trials with q=0.5) = 3/8 = 0.375
    expect(exactIidMaxStreakAtLeastK(3, 0.5, 2)).toBeCloseTo(0.375, 6);

    const series = [120, -90, -85, 150, -100, 190, -80, 140, -110, 160, -95, 130];
    const streak = runEngine007LosingStreak(series, { horizonTrades: 100, seed: 123 });
    expect(streak.metrics.observedMaxLosingStreak).toBe(2);

    const ruin = runEngine010RiskOfRuin(series, { initialCapital: 1500, horizonTrades: 120, iterations: 600, seed: 55 });
    expect(ruin.metrics.stressedCostRuinCurve[1].probability).toBeGreaterThanOrEqual(
      ruin.metrics.baselineRuinCurve[1].probability
    );
  });

  it('executes all 30 engines cleanly and verifies zero discrepancy in ENG-029 + blocks look-ahead leakage in ENG-020', () => {
    const pnls = [
      160, -90, 210, 130, -100, -80, 250, 110, -95, 175,
      -85, 220, 140, -120, -90, 240, 155, -75, 195, -105,
      280, 115, -90, 165, -115, 205, 145, -85, -95, 260,
    ];
    const trades = makeTrades(pnls);
    const spec = buildXauusdCentSpec({
      specId: 'SPEC_TEST_CENT',
      brokerName: 'Test Cent Broker',
      accountType: 'CENT',
      accountCurrency: 'USC',
      contractSizeOz: 1,
      tickSize: 0.01,
      tickValueAccount: 1,
      pipSize: 0.1,
      pipValuePerLotAccount: 10,
      centConversionFactor: 100,
      verifiedSource: 'UNIT_TEST',
      isVerified: true,
    });

    const preview = previewAndValidateDataset({
      rawRows: trades.map((t) => ({
        tradeId: t.tradeId,
        symbol: 'XAUUSD',
        openTime: t.openTimeIso,
        closeTime: t.closeTimeIso,
        openPrice: t.openPrice,
        closePrice: t.closePrice,
        volumeLots: t.volumeLots,
        grossPnl: t.grossPnl,
        netPnl: t.netPnl,
        commission: t.commission,
        spreadCost: t.spreadCost,
        slippageCost: t.slippageCost,
        costTag: 'ACTUAL',
        initialRiskAmount: t.initialRiskAmount,
        dataScope: 'BACKTEST',
        datasetCurrency: 'USC',
      })),
      rawFileTextForHash: 'test',
      strategyId: 'STRAT_TEST',
      timeframe: 'M15',
      dataScope: 'BACKTEST',
      expectedCurrency: 'USC',
      initialEquity: 10_000,
    });

    const ds: QuantitativeDatasetRecord = {
      datasetId: 'DS_UNIT_30',
      version: 1,
      name: 'Unit Test 30 Engines',
      strategyId: 'STRAT_TEST',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      dataScope: 'BACKTEST',
      accountCurrency: 'USC',
      initialEquity: 10_000,
      specId: spec.specId,
      rawFileHash: preview.validationReport.fileSha256,
      datasetHash: preview.validationReport.normalizedSha256,
      tradeCount: trades.length,
      startTimeIso: trades[0].openTimeIso,
      endTimeIso: trades[trades.length - 1].closeTimeIso,
      costQualitySummary: { actualCount: trades.length, estimatedCount: 0, assumedCount: 0, missingCount: 0 },
      validationReport: preview.validationReport,
      trades,
      createdBy: 'TEST',
      createdAtIso: new Date().toISOString(),
    };

    const full = runAll30Emp012Engines({ dataset: ds, spec, seed: 42012, mcIterations: 400 });
    expect(Object.keys(full.engines)).toHaveLength(30);
    expect(full.gates).toHaveLength(16);
    expect(full.engines.ENGINE_029.metrics.reconciliationVerdict).toBe('PASS');
    expect(full.engines.ENGINE_029.metrics.discrepanciesFoundCount).toBe(0);

    // Individual smoke checks on remaining specialized engines
    expect(runEngine004Distribution(pnls).metrics.jarqueBeraStat).not.toBeNull();
    expect(runEngine008WinningStreak(pnls).metrics.observedMaxWinningStreak).toBeGreaterThanOrEqual(2);
    expect(runEngine013TailRisk(pnls).status).toBe('CALCULATED');
    expect(runEngine014Correlation(trades).metrics.pairs.length).toBeGreaterThanOrEqual(4);
    expect(runEngine015Dependence(pnls).metrics.acfLags).toHaveLength(5);
    expect(runEngine016OutOfSample(trades).status).toBe('CALCULATED');
    expect(runEngine017WalkForward(trades, { folds: 4 }).metrics.executedFolds).toBe(4);
    expect(runEngine018ParameterSensitivity([{ paramLabel: 'A', expectancy: 10 }, { paramLabel: 'B', expectancy: 12 }, { paramLabel: 'C', expectancy: 11 }]).metrics.fragilePeakDetected).toBe(false);
    expect(runEngine019Overfitting(trades).status).toBe('CALCULATED');
    expect(runEngine021DataSnooping(pnls, { trialsTestedM: 10, seed: 42 }).status).toBe('CALCULATED');
    expect(runEngine022MultipleTesting(pnls, { trialsM: 10 }).metrics.deflatedSharpeProbability).not.toBeNull();
    expect(runEngine023Confidence(pnls).metrics.bootstrap95Ci.lower).toBeLessThan(runEngine023Confidence(pnls).metrics.bootstrap95Ci.upper!);
    expect(runEngine024RegimeRisk(trades).metrics.byRegime.length).toBeGreaterThanOrEqual(2);
    expect(runEngine025NonNormal(pnls).metrics.qqPoints.length).toBeGreaterThan(5);
    expect(runEngine026Robustness(trades).metrics.robustnessScore).toBeGreaterThan(0);
    expect(runEngine027TransactionCost(trades).metrics.provenanceBreakdown.actualCount).toBe(30);
    expect(runEngine028ModelValidation(trades, spec).metrics.specVerified).toBe(true);
    expect(runEngine029IndependentRecalculation(trades, 10_000).metrics.reconciliationVerdict).toBe('PASS');

    // Look-ahead leakage check
    const leaky = makeTrades(pnls, { withLeakage: true });
    const leakAudit = runEngine020LookAheadAudit(leaky);
    expect(leakAudit.status).toBe('BLOCKED');
    expect(leakAudit.metrics.violationsCount).toBe(1);
    expect(leakAudit.metrics.leakageFreeVerified).toBe(false);
  });
});
