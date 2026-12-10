/**
 * ENGINE 003 – Expectancy, Payoff & R-Multiple Engine
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { decimalMean, kahanSum, roundTo, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface ExpectancyMetricsResult {
  sampleSize: number;
  grossExpectancyPerTrade: number | null;
  netExpectancyPerTrade: number | null;
  formulaVerificationNetExpectancy: number | null;
  expectancyDiscrepancy: number | null;
  costErosionPerTrade: number | null;
  winRate: number | null;
  lossRate: number | null;
  avgWinNet: number | null;
  avgLossAbsNet: number | null;
  payoffRatioNet: number | null;
  profitFactorNet: number | null;
  rMultipleAvailableCount: number;
  meanRMultiple: number | null;
  sqnScore: number | null;
  expectancyPerDollarRisked: number | null;
  kellyFractionTheoretical: number | null;
  rMultipleHistogram: Array<{ binLabel: string; count: number }>;
}

export function runEngine003Expectancy(
  trades: NormalizedTradeRecord[],
  rawNetPnlSeries?: number[]
): EngineOutputEnvelope<ExpectancyMetricsResult> {
  const netList = rawNetPnlSeries && rawNetPnlSeries.length > 0 ? rawNetPnlSeries : trades.map((t) => t.netPnl);
  const grossList = trades.length > 0 ? trades.map((t) => t.grossPnl) : netList;

  const n = netList.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_DATASET');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_003',
      engineCode: 'ENG-003',
      engineName: 'Expectancy, Payoff & R-Multiple Engine',
      status: 'BLOCKED',
      unit: 'USC & R-Multiple',
      dataBasis: 'BOTH',
      sampleSize: 0,
      formulaDescription: 'E = (P_w * AvgWin) - (P_l * |AvgLoss|); E[R] = mean(NetPnL / InitialRisk)',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        grossExpectancyPerTrade: null,
        netExpectancyPerTrade: null,
        formulaVerificationNetExpectancy: null,
        expectancyDiscrepancy: null,
        costErosionPerTrade: null,
        winRate: null,
        lossRate: null,
        avgWinNet: null,
        avgLossAbsNet: null,
        payoffRatioNet: null,
        profitFactorNet: null,
        rMultipleAvailableCount: 0,
        meanRMultiple: null,
        sqnScore: null,
        expectancyPerDollarRisked: null,
        kellyFractionTheoretical: null,
        rMultipleHistogram: [],
      },
    });
  }

  const wins = netList.filter((v) => v > 0);
  const losses = netList.filter((v) => v < 0);
  const pW = wins.length / n;
  const pL = losses.length / n;

  const avgWin = wins.length > 0 ? kahanSum(wins) / wins.length : 0;
  const avgLossAbs = losses.length > 0 ? Math.abs(kahanSum(losses)) / losses.length : 0;

  const netExpectancy = decimalMean(netList)!;
  const grossExpectancy = decimalMean(grossList)!;
  const formulaNetExpectancy = pW * avgWin - pL * avgLossAbs;
  const discrepancy = Math.abs(netExpectancy - formulaNetExpectancy);

  const payoffRatio = losses.length > 0 && wins.length > 0 && avgLossAbs > 0 ? avgWin / avgLossAbs : null;
  const totalWinSum = kahanSum(wins);
  const totalLossAbsSum = Math.abs(kahanSum(losses));
  const pf = totalLossAbsSum > 0 ? totalWinSum / totalLossAbsSum : null;

  if (losses.length === 0) {
    edgeCases.push('ZERO_LOSSES_UNDEFINED_PAYOFF_PF');
    warnings.push('No losing trades present: payoff ratio and profit factor are undefined (null).');
  }

  const rValues = trades.map((t) => t.rMultiple).filter((r): r is number => r !== null && Number.isFinite(r));
  let meanR: number | null = null;
  let sqn: number | null = null;
  if (rValues.length > 0) {
    meanR = decimalMean(rValues);
    const sdR = sampleStdDev(rValues, 1);
    if (meanR !== null && sdR !== null && sdR > 0) {
      sqn = Math.sqrt(Math.min(100, rValues.length)) * (meanR / sdR);
    }
  } else {
    warnings.push('Initial risk per trade missing or zero; R-multiple & SQN marked UNKNOWN (null).');
  }

  let kelly: number | null = null;
  if (payoffRatio !== null && payoffRatio > 0) {
    kelly = pW - pL / payoffRatio;
  }

  // Build R-multiple or PnL histogram bins (6 buckets)
  const histSource = rValues.length > 0 ? rValues : netList;
  const minVal = Math.min(...histSource);
  const maxVal = Math.max(...histSource);
  const histogram: Array<{ binLabel: string; count: number }> = [];
  if (maxVal === minVal) {
    histogram.push({ binLabel: `${roundTo(minVal, 2)}`, count: histSource.length });
  } else {
    const bins = 6;
    const width = (maxVal - minVal) / bins;
    for (let b = 0; b < bins; b++) {
      const lo = minVal + b * width;
      const hi = b === bins - 1 ? maxVal + 1e-9 : minVal + (b + 1) * width;
      const count = histSource.filter((v) => v >= lo && v < hi).length;
      histogram.push({
        binLabel: `${roundTo(lo, 2)}..${roundTo(minVal + (b + 1) * width, 2)}`,
        count,
      });
    }
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_003',
    engineCode: 'ENG-003',
    engineName: 'Expectancy, Payoff & R-Multiple Engine',
    status: 'CALCULATED',
    unit: 'USC & R-Multiple',
    dataBasis: trades.length > 0 ? 'BOTH' : 'NET',
    sampleSize: n,
    formulaDescription:
      'E = (P_w * AvgWin) - (P_l * |AvgLoss|); Payoff = AvgWin / |AvgLoss|; E[R] = mean(NetPnL/InitialRisk); Kelly = P_w - P_l / Payoff (informational only)',
    assumptions: [
      {
        key: 'NON_EXECUTION_BOUNDARY',
        description: 'Theoretical Kelly fraction is strictly informational and NEVER determines executable lot sizes (EMP-011 domain).',
        satisfied: true,
        impactIfViolated: 'Governance boundary violation.',
      },
    ],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      grossExpectancyPerTrade: roundTo(grossExpectancy, 6),
      netExpectancyPerTrade: roundTo(netExpectancy, 6),
      formulaVerificationNetExpectancy: roundTo(formulaNetExpectancy, 6),
      expectancyDiscrepancy: roundTo(discrepancy, 8),
      costErosionPerTrade: roundTo(grossExpectancy - netExpectancy, 6),
      winRate: roundTo(pW, 6),
      lossRate: roundTo(pL, 6),
      avgWinNet: wins.length > 0 ? roundTo(avgWin, 6) : null,
      avgLossAbsNet: losses.length > 0 ? roundTo(avgLossAbs, 6) : null,
      payoffRatioNet: payoffRatio !== null ? roundTo(payoffRatio, 6) : null,
      profitFactorNet: pf !== null ? roundTo(pf, 6) : null,
      rMultipleAvailableCount: rValues.length,
      meanRMultiple: meanR !== null ? roundTo(meanR, 6) : null,
      sqnScore: sqn !== null ? roundTo(sqn, 6) : null,
      expectancyPerDollarRisked: meanR !== null ? roundTo(meanR, 6) : null,
      kellyFractionTheoretical: kelly !== null ? roundTo(kelly, 6) : null,
      rMultipleHistogram: histogram,
    },
  });
}
