/**
 * ENGINE 001 – Descriptive Statistical & Performance Metrics Engine
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import {
  decimalMean,
  isFiniteNumber,
  kahanSum,
  median,
  quantileLinear,
  roundTo,
  sampleStdDev,
  sampleVariance,
} from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface StatisticalMetricsResult {
  totalTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  grossTotalPnl: number | null;
  netTotalPnl: number | null;
  totalExplicitCosts: number | null;
  meanNetPnl: number | null;
  meanGrossPnl: number | null;
  medianNetPnl: number | null;
  sampleVarianceNetPnl: number | null;
  populationVarianceNetPnl: number | null;
  sampleStdDevNetPnl: number | null;
  populationStdDevNetPnl: number | null;
  standardErrorMean: number | null;
  minNetPnl: number | null;
  maxNetPnl: number | null;
  iqrNetPnl: number | null;
  grossProfit: number | null;
  grossLossAbs: number | null;
  netProfitSum: number | null;
  netLossAbsSum: number | null;
  profitFactorNet: number | null;
  profitFactorGross: number | null;
  avgWinNet: number | null;
  avgLossAbsNet: number | null;
  payoffRatioNet: number | null;
  avgHoldingMinutes: number | null;
}

export function runEngine001Statistical(
  trades: NormalizedTradeRecord[],
  rawSeries?: number[]
): EngineOutputEnvelope<StatisticalMetricsResult> {
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  const values = rawSeries && rawSeries.length > 0 ? rawSeries : trades.map((t) => t.netPnl);
  const grossValues = trades.length > 0 ? trades.map((t) => t.grossPnl) : values;

  if (values.length === 0) {
    blockingReasons.push('NO_TRADES_AVAILABLE');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_001',
      engineCode: 'ENG-001',
      engineName: 'Descriptive Statistical & Performance Metrics Engine',
      status: 'BLOCKED',
      unit: 'USC / Ratio',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription:
        'Mean = (1/n) Σ x_i; Sample Var = Σ(x_i - μ)² / (n-1); Pop Var = Σ(x_i - μ)² / n; PF = GrossWin / |GrossLoss|',
      assumptions: [
        {
          key: 'FINITE_REALIZED_OUTCOMES',
          description: 'All trade PnL records are finite realized numbers.',
          satisfied: false,
          impactIfViolated: 'Calculation blocked.',
        },
      ],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        totalTrades: 0,
        wins: 0,
        losses: 0,
        breakevens: 0,
        grossTotalPnl: null,
        netTotalPnl: null,
        totalExplicitCosts: null,
        meanNetPnl: null,
        meanGrossPnl: null,
        medianNetPnl: null,
        sampleVarianceNetPnl: null,
        populationVarianceNetPnl: null,
        sampleStdDevNetPnl: null,
        populationStdDevNetPnl: null,
        standardErrorMean: null,
        minNetPnl: null,
        maxNetPnl: null,
        iqrNetPnl: null,
        grossProfit: null,
        grossLossAbs: null,
        netProfitSum: null,
        netLossAbsSum: null,
        profitFactorNet: null,
        profitFactorGross: null,
        avgWinNet: null,
        avgLossAbsNet: null,
        payoffRatioNet: null,
        avgHoldingMinutes: null,
      },
    });
  }

  if (values.some((v) => !isFiniteNumber(v))) {
    blockingReasons.push('NON_FINITE_PNL_VALUES');
    edgeCases.push('NAN_OR_INF_INPUT');
  }

  if (values.length === 1) {
    edgeCases.push('SINGLE_TRADE_SAMPLE');
    warnings.push('Sample size n=1: sample variance (n-1) and standard deviation are undefined (null).');
  }

  const winsArr = values.filter((v) => v > 0);
  const lossesArr = values.filter((v) => v < 0);
  const beCount = values.filter((v) => v === 0).length;

  if (winsArr.length === values.length) {
    edgeCases.push('ALL_WINS_NO_LOSSES');
    warnings.push('Zero losing trades: Profit Factor and Payoff Ratio are undefined (null, never Infinity).');
  }
  if (lossesArr.length === values.length) {
    edgeCases.push('ALL_LOSSES_NO_WINS');
  }
  if (beCount === values.length) {
    edgeCases.push('ALL_BREAKEVEN_ZERO_PNL');
  }

  const meanNet = decimalMean(values);
  const meanGross = decimalMean(grossValues);
  const sVar = sampleVariance(values, 1);
  const pVar = sampleVariance(values, 0);
  const sSd = sampleStdDev(values, 1);
  const pSd = sampleStdDev(values, 0);
  if (pSd === 0) {
    edgeCases.push('ZERO_VARIANCE');
    warnings.push('Zero variance detected across outcomes.');
  }

  const netProfitSum = kahanSum(winsArr);
  const netLossAbsSum = Math.abs(kahanSum(lossesArr));
  const grossWins = grossValues.filter((v) => v > 0);
  const grossLosses = grossValues.filter((v) => v < 0);
  const grossProfit = kahanSum(grossWins);
  const grossLossAbs = Math.abs(kahanSum(grossLosses));

  const avgWinNet = winsArr.length > 0 ? netProfitSum / winsArr.length : null;
  const avgLossAbsNet = lossesArr.length > 0 ? netLossAbsSum / lossesArr.length : null;

  const profitFactorNet = netLossAbsSum > 0 ? netProfitSum / netLossAbsSum : null;
  const profitFactorGross = grossLossAbs > 0 ? grossProfit / grossLossAbs : null;
  const payoffRatioNet =
    avgWinNet !== null && avgLossAbsNet !== null && avgLossAbsNet > 0
      ? avgWinNet / avgLossAbsNet
      : null;

  const q25 = quantileLinear(values, 0.25);
  const q75 = quantileLinear(values, 0.75);
  const iqr = q25 !== null && q75 !== null ? q75 - q25 : null;
  const explicitCosts = trades.map((t) => t.totalExplicitCost ?? 0);
  const totalExplicitCosts = trades.length > 0 ? kahanSum(explicitCosts) : null;
  const holdingMinutesList = trades.map((t) => t.holdingMinutes).filter((m) => isFiniteNumber(m));

  const missingCostsCount = trades.filter((t) => t.costProvenance === 'MISSING').length;
  if (missingCostsCount > 0) {
    warnings.push(`${missingCostsCount} trade(s) have MISSING explicit cost breakdown.`);
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_001',
    engineCode: 'ENG-001',
    engineName: 'Descriptive Statistical & Performance Metrics Engine',
    status: blockingReasons.length > 0 ? 'BLOCKED' : 'CALCULATED',
    unit: 'USC / Ratio',
    dataBasis: trades.length > 0 ? 'BOTH' : 'NET',
    sampleSize: values.length,
    formulaDescription:
      'Mean=(1/n)Σx_i; SampleVar=Σ(x_i-μ)²/(n-1); PopVar=Σ(x_i-μ)²/n; PF=ΣWins/|ΣLosses|',
    assumptions: [
      {
        key: 'OBSERVATION_COSTS_DISCLOSED',
        description: 'Net PnL includes verified transaction costs or missing cost is flagged.',
        satisfied: missingCostsCount === 0,
        impactIfViolated: 'Net profitability may overstate real account performance.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      totalTrades: values.length,
      wins: winsArr.length,
      losses: lossesArr.length,
      breakevens: beCount,
      grossTotalPnl: roundTo(kahanSum(grossValues), 4),
      netTotalPnl: roundTo(kahanSum(values), 4),
      totalExplicitCosts: totalExplicitCosts !== null ? roundTo(totalExplicitCosts, 4) : null,
      meanNetPnl: meanNet !== null ? roundTo(meanNet, 6) : null,
      meanGrossPnl: meanGross !== null ? roundTo(meanGross, 6) : null,
      medianNetPnl: median(values) !== null ? roundTo(median(values)!, 6) : null,
      sampleVarianceNetPnl: sVar !== null ? roundTo(sVar, 6) : null,
      populationVarianceNetPnl: pVar !== null ? roundTo(pVar, 6) : null,
      sampleStdDevNetPnl: sSd !== null ? roundTo(sSd, 6) : null,
      populationStdDevNetPnl: pSd !== null ? roundTo(pSd, 6) : null,
      standardErrorMean: sSd !== null ? roundTo(sSd / Math.sqrt(values.length), 6) : null,
      minNetPnl: roundTo(Math.min(...values), 4),
      maxNetPnl: roundTo(Math.max(...values), 4),
      iqrNetPnl: iqr !== null ? roundTo(iqr, 6) : null,
      grossProfit: roundTo(grossProfit, 4),
      grossLossAbs: roundTo(grossLossAbs, 4),
      netProfitSum: roundTo(netProfitSum, 4),
      netLossAbsSum: roundTo(netLossAbsSum, 4),
      profitFactorNet: profitFactorNet !== null ? roundTo(profitFactorNet, 6) : null,
      profitFactorGross: profitFactorGross !== null ? roundTo(profitFactorGross, 6) : null,
      avgWinNet: avgWinNet !== null ? roundTo(avgWinNet, 6) : null,
      avgLossAbsNet: avgLossAbsNet !== null ? roundTo(avgLossAbsNet, 6) : null,
      payoffRatioNet: payoffRatioNet !== null ? roundTo(payoffRatioNet, 6) : null,
      avgHoldingMinutes:
        holdingMinutesList.length > 0 ? roundTo(decimalMean(holdingMinutesList)!, 2) : null,
    },
  });
}
