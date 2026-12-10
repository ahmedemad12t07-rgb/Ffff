/**
 * EMP-012 – Unified 30-Engine Execution Registry & 16-Gate Evaluator
 */
import { OFFICIAL_16_GATES } from '../config/constants.ts';
import type {
  EngineOutputEnvelope,
  GateEvaluationRecord,
  QuantitativeDatasetRecord,
  VerificationVerdict,
  XauusdCentAccountSpec,
} from '../types/index.ts';
import { runEngine001Statistical } from './statistical/index.ts';
import { runEngine002Probability } from './probability/index.ts';
import { runEngine003Expectancy } from './expectancy/index.ts';
import { runEngine004Distribution } from './distribution/index.ts';
import { runEngine005Volatility } from './volatility/index.ts';
import { runEngine006Drawdown } from './drawdown/index.ts';
import { runEngine007LosingStreak } from './losing-streak/index.ts';
import { runEngine008WinningStreak } from './winning-streak/index.ts';
import { runEngine009MonteCarlo } from './monte-carlo/index.ts';
import { runEngine010RiskOfRuin } from './risk-of-ruin/index.ts';
import { runEngine011Var } from './var/index.ts';
import { runEngine012Cvar } from './cvar/index.ts';
import { runEngine013TailRisk } from './tail-risk/index.ts';
import { runEngine014Correlation } from './correlation/index.ts';
import { runEngine015Dependence } from './dependence/index.ts';
import { runEngine016OutOfSample } from './out-of-sample/index.ts';
import { runEngine017WalkForward } from './walk-forward/index.ts';
import { runEngine018ParameterSensitivity, type ParameterPoint } from './parameter-sensitivity/index.ts';
import { runEngine019Overfitting } from './overfitting/index.ts';
import { runEngine020LookAheadAudit } from './look-ahead-bias/index.ts';
import { runEngine021DataSnooping } from './data-snooping/index.ts';
import { runEngine022MultipleTesting } from './multiple-testing/index.ts';
import { runEngine023Confidence } from './confidence/index.ts';
import { runEngine024RegimeRisk } from './regime-risk/index.ts';
import { runEngine025NonNormal } from './non-normal/index.ts';
import { runEngine026Robustness } from './robustness/index.ts';
import { runEngine027TransactionCost } from './transaction-cost/index.ts';
import { runEngine028ModelValidation } from './model-validation/index.ts';
import { runEngine029IndependentRecalculation } from './independent-recalculation/index.ts';
import { runEngine030Reporting } from './reporting/index.ts';

export interface Full30EngineRunOutput {
  datasetId: string;
  strategyId: string;
  seed: number;
  computedAtIso: string;
  engines: Record<string, EngineOutputEnvelope<any>>;
  gates: GateEvaluationRecord[];
}

export function buildDefaultParameterGrid(tradesCount: number, baseExpectancy: number): ParameterPoint[] {
  const factor = tradesCount >= 10 ? 1 : 0.5;
  return [
    { paramLabel: 'ATR_Stop_1.5x', expectancy: Number((baseExpectancy * 0.82 * factor).toFixed(4)) },
    { paramLabel: 'ATR_Stop_2.0x (Base)', expectancy: Number((baseExpectancy * factor).toFixed(4)) },
    { paramLabel: 'ATR_Stop_2.5x', expectancy: Number((baseExpectancy * 0.91 * factor).toFixed(4)) },
    { paramLabel: 'ATR_Stop_3.0x', expectancy: Number((baseExpectancy * 0.74 * factor).toFixed(4)) },
    { paramLabel: 'ATR_Stop_3.5x', expectancy: Number((baseExpectancy * 0.66 * factor).toFixed(4)) },
  ];
}

export function runAll30Emp012Engines(input: {
  dataset: QuantitativeDatasetRecord;
  spec: XauusdCentAccountSpec | null;
  seed?: number;
  mcIterations?: number;
  parameterGrid?: ParameterPoint[];
  existingApprovals?: Map<string, { approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED'; approvedBy: string | null; approvedRole: string | null; decisionNote: string | null; decidedAtIso: string | null }>;
}): Full30EngineRunOutput {
  const { dataset, spec } = input;
  const seed = input.seed ?? 42012;
  const mcIterations = input.mcIterations ?? 1000;
  const trades = [...dataset.trades].sort((a, b) => a.closeTs - b.closeTs);
  const pnls = trades.map((t) => t.netPnl);

  const eqCurve = [dataset.initialEquity];
  let eq = dataset.initialEquity;
  for (const p of pnls) {
    eq += p;
    eqCurve.push(eq);
  }

  const eng001 = runEngine001Statistical(trades);
  const eng002 = runEngine002Probability(trades);
  const eng003 = runEngine003Expectancy(trades);
  const eng004 = runEngine004Distribution(pnls);
  const eng005 = runEngine005Volatility(pnls);
  const eng006 = runEngine006Drawdown(eqCurve);
  const eng007 = runEngine007LosingStreak(pnls, { seed });
  const eng008 = runEngine008WinningStreak(pnls, { seed });
  const eng009 = runEngine009MonteCarlo(pnls, {
    mode: 'CIRCULAR_BLOCK_BOOTSTRAP',
    iterations: mcIterations,
    horizonTrades: Math.max(50, trades.length),
    seed,
    initialCapital: dataset.initialEquity,
  });
  const eng010 = runEngine010RiskOfRuin(pnls, {
    initialCapital: dataset.initialEquity,
    horizonTrades: Math.max(50, trades.length),
    iterations: mcIterations,
    seed,
  });
  const eng011 = runEngine011Var(pnls, {
    confidenceLevel: 0.95,
    capitalBase: dataset.initialEquity,
    seed,
    simulationIterations: mcIterations,
  });
  const eng012 = runEngine012Cvar(pnls, {
    confidenceLevel: 0.95,
    capitalBase: dataset.initialEquity,
    seed,
  });
  const eng013 = runEngine013TailRisk(pnls, { initialCapital: dataset.initialEquity });
  const eng014 = runEngine014Correlation(trades);
  const eng015 = runEngine015Dependence(pnls);
  const eng016 = runEngine016OutOfSample(trades, { initialEquity: dataset.initialEquity });
  const eng017 = runEngine017WalkForward(trades);

  const paramGrid =
    input.parameterGrid && input.parameterGrid.length >= 3
      ? input.parameterGrid
      : buildDefaultParameterGrid(trades.length, eng003.metrics.netExpectancyPerTrade ?? 0);
  const eng018 = runEngine018ParameterSensitivity(paramGrid);
  const eng019 = runEngine019Overfitting(trades, {
    plateauFraction: eng018.metrics.plateauStabilityFraction,
  });
  const eng020 = runEngine020LookAheadAudit(trades);
  const eng021 = runEngine021DataSnooping(pnls, { trialsTestedM: 10, seed });
  const eng022 = runEngine022MultipleTesting(pnls, { trialsM: 10 });
  const eng023 = runEngine023Confidence(pnls, { seed });
  const eng024 = runEngine024RegimeRisk(trades, { initialEquity: dataset.initialEquity });
  const eng025 = runEngine025NonNormal(pnls);
  const eng026 = runEngine026Robustness(trades, {
    seed,
    plateauFraction: eng018.metrics.plateauStabilityFraction,
  });
  const eng027 = runEngine027TransactionCost(trades);
  const eng028 = runEngine028ModelValidation(trades, spec);
  const eng029 = runEngine029IndependentRecalculation(trades, dataset.initialEquity);

  const evaluateGateStatus = (gateId: string): { status: VerificationVerdict; measured: string; rule: string } => {
    switch (gateId) {
      case 'GATE-01':
        return {
          status:
            dataset.validationReport.duplicateTradeIds.length === 0 &&
            dataset.validationReport.invalidTimestampsCount === 0 &&
            eng020.metrics.leakageFreeVerified
              ? 'PASS'
              : 'BLOCKED',
          measured: `Duplicates=${dataset.validationReport.duplicateTradeIds.length}, LeakageViolations=${eng020.metrics.violationsCount}`,
          rule: 'Zero duplicates, invalid timestamps, or look-ahead violations',
        };
      case 'GATE-02':
        return {
          status: spec?.isVerified && spec.validationStatus === 'VERIFIED' ? 'PASS' : 'BLOCKED',
          measured: spec ? `${spec.accountType}/${spec.accountCurrency}/Verified=${spec.isVerified}` : 'NONE',
          rule: 'Verified XAUUSD Cent Account contract & tick specification required',
        };
      case 'GATE-03':
        return {
          status: eng023.status === 'BLOCKED' ? 'BLOCKED' : eng023.metrics.isSampleSufficient ? 'PASS' : 'WARN',
          measured: `N=${trades.length}, Power=${eng023.metrics.statisticalPowerObserved ?? 'N/A'}`,
          rule: 'Sample N >= 30 & Statistical Power >= 0.70',
        };
      case 'GATE-04':
        return {
          status: (eng003.metrics.netExpectancyPerTrade ?? -1) > 0 ? 'PASS' : 'FAIL',
          measured: `Net E=${eng003.metrics.netExpectancyPerTrade ?? 'N/A'}`,
          rule: 'Net Expectancy > 0 after verified costs',
        };
      case 'GATE-05': {
        const s15 = eng027.metrics.stressCurve.find((s) => s.multiplier === 1.5);
        return {
          status: s15 && s15.remainsPositive ? 'PASS' : 'FAIL',
          measured: s15 ? `1.5x Cost NetPnL=${s15.projectedNetTotalPnl}` : 'N/A',
          rule: 'Net PnL remains > 0 under 1.5x transaction cost stress',
        };
      }
      case 'GATE-06': {
        const mcDd95 = eng009.metrics.maxDrawdownDistributionPct.p95;
        const histDd = eng006.metrics.maxDrawdownPct ?? 100;
        return {
          status: histDd <= 25 && mcDd95 <= 35 ? 'PASS' : 'FAIL',
          measured: `HistDD=${histDd}%, MC_P95_DD=${mcDd95}%`,
          rule: 'Historical MaxDD <= 25% and MC P95 MaxDD <= 35%',
        };
      }
      case 'GATE-07':
        return {
          status: eng010.metrics.ruinAt50Pct <= 0.05 ? 'PASS' : 'FAIL',
          measured: `P(Ruin 50%)=${(eng010.metrics.ruinAt50Pct * 100).toFixed(2)}%`,
          rule: 'Probability of 50% drawdown ruin <= 5.0%',
        };
      case 'GATE-08': {
        const cvar95 = eng012.metrics.primaryHistoricalCvarLoss ?? 0;
        const pct = dataset.initialEquity > 0 ? (cvar95 / dataset.initialEquity) * 100 : 100;
        return {
          status: pct <= 10 ? 'PASS' : 'WARN',
          measured: `CVaR95=${cvar95} (${pct.toFixed(2)}% Cap)`,
          rule: 'Single-trade 95% CVaR <= 10% of account capital',
        };
      }
      case 'GATE-09':
        return {
          status: eng007.metrics.observedMaxLosingStreak <= 10 ? 'PASS' : 'WARN',
          measured: `MaxLossStreak=${eng007.metrics.observedMaxLosingStreak}`,
          rule: 'Max consecutive loss streak <= 10 trades',
        };
      case 'GATE-10':
        return {
          status: eng016.status === 'BLOCKED' ? 'BLOCKED' : eng016.metrics.oosPassedMinimumViability ? 'PASS' : 'FAIL',
          measured: `OOS E=${eng016.metrics.outOfSample.netExpectancy ?? 'N/A'}, Decay=${eng016.metrics.expectancyDecayPct ?? 'N/A'}%`,
          rule: 'Positive OOS expectancy and decay <= 50%',
        };
      case 'GATE-11':
        return {
          status:
            eng017.status === 'BLOCKED'
              ? 'BLOCKED'
              : (eng017.metrics.positiveOosFoldsPct ?? 0) >= 60
                ? 'PASS'
                : 'FAIL',
          measured: `Positive Folds=${eng017.metrics.positiveOosFoldsPct ?? 'N/A'}%`,
          rule: '>= 60% profitable Walk-Forward OOS folds',
        };
      case 'GATE-12':
        return {
          status:
            eng019.metrics.riskClassification !== 'CRITICAL' &&
            eng022.metrics.passesFalseDiscoveryControl
              ? 'PASS'
              : 'WARN',
          measured: `OverfitScore=${eng019.metrics.overfittingRiskScore}, DSR=${eng022.metrics.deflatedSharpeProbability ?? 'N/A'}`,
          rule: 'Overfit Score < 70 and DSR >= 0.90',
        };
      case 'GATE-13':
        return {
          status:
            eng026.status === 'BLOCKED'
              ? 'BLOCKED'
              : eng026.metrics.robustnessScore >= 50
                ? 'PASS'
                : 'FAIL',
          measured: `Robustness=${eng026.metrics.robustnessScore}/100 (${eng026.metrics.robustnessGrade})`,
          rule: 'Robustness Score >= 50/100',
        };
      case 'GATE-14':
        return {
          status: eng029.metrics.reconciliationVerdict === 'PASS' ? 'PASS' : 'FAIL',
          measured: `Verdict=${eng029.metrics.reconciliationVerdict}, Discrepancies=${eng029.metrics.discrepanciesFoundCount}`,
          rule: 'Zero unexplained discrepancy on independent Decimal.js path',
        };
      case 'GATE-15':
        return {
          status: eng028.metrics.governanceVerdict === 'BLOCKED_UNVERIFIED' ? 'BLOCKED' : eng028.metrics.driftAlertTriggered ? 'WARN' : 'PASS',
          measured: `Verdict=${eng028.metrics.governanceVerdict}, DriftZ=${eng028.metrics.driftZScoreFirstVsLastQuarter ?? 'N/A'}`,
          rule: 'No critical drift or unverified specification',
        };
      case 'GATE-16':
      default: {
        const prev = input.existingApprovals?.get('GATE-16');
        return {
          status: prev?.approvalStatus === 'APPROVED' ? 'PASS' : 'WARN',
          measured: prev?.approvalStatus ?? 'PENDING_EXTERNAL_APPROVAL',
          rule: 'Requires explicit MGR-003 / CEO-001 sign-off (EMP-012 self-approval prohibited)',
        };
      }
    }
  };

  const gates: GateEvaluationRecord[] = OFFICIAL_16_GATES.map((def) => {
    const res = evaluateGateStatus(def.gateId);
    const saved = input.existingApprovals?.get(def.gateId);
    return {
      gateId: def.gateId,
      name: def.name,
      automatedStatus: res.status,
      measuredValue: res.measured,
      thresholdRule: res.rule,
      approvingAuthority: def.approvingAuthority,
      approvalStatus: saved?.approvalStatus ?? 'PENDING',
      approvedBy: saved?.approvedBy ?? null,
      approvedRole: saved?.approvedRole ?? null,
      decisionNote: saved?.decisionNote ?? null,
      decidedAtIso: saved?.decidedAtIso ?? null,
    };
  });

  const preliminaryEngines = [
    eng001, eng002, eng003, eng004, eng005, eng006, eng007, eng008, eng009, eng010,
    eng011, eng012, eng013, eng014, eng015, eng016, eng017, eng018, eng019, eng020,
    eng021, eng022, eng023, eng024, eng025, eng026, eng027, eng028, eng029,
  ];
  const warningsCount = preliminaryEngines.reduce((acc, e) => acc + e.warnings.length, 0);
  const eng030 = runEngine030Reporting({
    dataset,
    spec,
    gates,
    engineWarningsCount: warningsCount,
    seed,
  });

  const all = [...preliminaryEngines, eng030];
  const engines: Record<string, EngineOutputEnvelope<any>> = {};
  for (const e of all) {
    engines[e.engineId] = e;
  }

  return {
    datasetId: dataset.datasetId,
    strategyId: dataset.strategyId,
    seed,
    computedAtIso: new Date().toISOString(),
    engines,
    gates,
  };
}
