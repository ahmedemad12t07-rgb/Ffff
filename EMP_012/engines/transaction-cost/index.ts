/**
 * ENGINE 027 – Transaction Cost Sensitivity & Net Edge Erosion Engine
 * Separates ACTUAL / ESTIMATED / ASSUMED / MISSING cost records and computes breakeven cost ceiling.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { decimalMean, kahanSum, roundTo } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface CostStressPoint {
  multiplier: number;
  projectedNetTotalPnl: number;
  projectedNetExpectancy: number;
  projectedProfitFactor: number | null;
  remainsPositive: boolean;
}

export interface TransactionCostMetricsResult {
  sampleSize: number;
  grossTotalPnl: number;
  netTotalPnl: number;
  totalCommission: number;
  totalSwap: number;
  totalSpreadCost: number;
  totalSlippageCost: number;
  totalCombinedCost: number;
  costErosionPctOfGrossProfit: number | null;
  breakevenCostMultiplier: number | null;
  provenanceBreakdown: {
    actualCount: number;
    estimatedCount: number;
    assumedCount: number;
    missingCount: number;
  };
  stressCurve: CostStressPoint[];
}

export function runEngine027TransactionCost(
  trades: NormalizedTradeRecord[],
  options: { multipliers?: number[] } = {}
): EngineOutputEnvelope<TransactionCostMetricsResult> {
  const n = trades.length;
  const multipliers = options.multipliers ?? [1, 1.5, 2, 2.5, 3];
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_DATASET');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_027',
      engineCode: 'ENG-027',
      engineName: 'Transaction Cost Sensitivity & Net Edge Erosion Engine',
      status: 'BLOCKED',
      unit: 'USC / % / Breakeven Mult',
      dataBasis: 'BOTH',
      sampleSize: 0,
      formulaDescription: 'Net = Gross - (Commission + Swap + Spread + Slippage); BreakevenMult = GrossTotal / TotalCost',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        grossTotalPnl: 0,
        netTotalPnl: 0,
        totalCommission: 0,
        totalSwap: 0,
        totalSpreadCost: 0,
        totalSlippageCost: 0,
        totalCombinedCost: 0,
        costErosionPctOfGrossProfit: null,
        breakevenCostMultiplier: null,
        provenanceBreakdown: { actualCount: 0, estimatedCount: 0, assumedCount: 0, missingCount: 0 },
        stressCurve: [],
      },
    });
  }

  const grossTotal = kahanSum(trades.map((t) => t.grossPnl));
  const netTotal = kahanSum(trades.map((t) => t.netPnl));
  const totalCommission = kahanSum(trades.map((t) => Math.abs(t.commission ?? 0)));
  const totalSwap = kahanSum(trades.map((t) => Math.abs(t.swap ?? 0)));
  const totalSpread = kahanSum(trades.map((t) => Math.abs(t.spreadCost ?? 0)));
  const totalSlippage = kahanSum(trades.map((t) => Math.abs(t.slippageCost ?? 0)));
  const explicitCostSum = kahanSum(trades.map((t) => Math.abs(t.totalExplicitCost ?? (t.grossPnl - t.netPnl))));

  const actualCount = trades.filter((t) => t.costProvenance === 'ACTUAL').length;
  const estimatedCount = trades.filter((t) => t.costProvenance === 'ESTIMATED').length;
  const assumedCount = trades.filter((t) => t.costProvenance === 'ASSUMED').length;
  const missingCount = trades.filter((t) => t.costProvenance === 'MISSING').length;

  if (missingCount > 0) {
    warnings.push(`${missingCount} trade(s) marked MISSING cost provenance; net edge may be overstated.`);
  }
  if (assumedCount > 0 || estimatedCount > 0) {
    warnings.push(
      `Contains ${estimatedCount} ESTIMATED and ${assumedCount} ASSUMED cost records (explicitly tagged, never disguised as ACTUAL).`
    );
  }

  const erosionPct = grossTotal > 0 ? (explicitCostSum / grossTotal) * 100 : null;
  const breakevenMult =
    explicitCostSum > 0 && grossTotal > 0 ? grossTotal / explicitCostSum : null;

  const stressCurve: CostStressPoint[] = multipliers.map((mult) => {
    const projPnls = trades.map((t) => {
      const c = Math.abs(t.totalExplicitCost ?? Math.max(0, t.grossPnl - t.netPnl));
      return t.grossPnl - mult * c;
    });
    const sum = kahanSum(projPnls);
    const wins = projPnls.filter((v) => v > 0);
    const losses = projPnls.filter((v) => v < 0);
    const lossAbs = Math.abs(kahanSum(losses));
    return {
      multiplier: mult,
      projectedNetTotalPnl: roundTo(sum, 2),
      projectedNetExpectancy: roundTo(decimalMean(projPnls)!, 4),
      projectedProfitFactor: lossAbs > 0 ? roundTo(kahanSum(wins) / lossAbs, 4) : null,
      remainsPositive: sum > 0,
    };
  });

  return buildEngineEnvelope({
    engineId: 'ENGINE_027',
    engineCode: 'ENG-027',
    engineName: 'Transaction Cost Sensitivity & Net Edge Erosion Engine',
    status: 'CALCULATED',
    unit: 'USC / % / Breakeven Mult',
    dataBasis: 'BOTH',
    sampleSize: n,
    formulaDescription:
      'Erosion% = TotalCost / GrossProfit * 100; BreakevenMult = GrossProfit / TotalCost; Stress = Gross - k * Cost',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      grossTotalPnl: roundTo(grossTotal, 2),
      netTotalPnl: roundTo(netTotal, 2),
      totalCommission: roundTo(totalCommission, 2),
      totalSwap: roundTo(totalSwap, 2),
      totalSpreadCost: roundTo(totalSpread, 2),
      totalSlippageCost: roundTo(totalSlippage, 2),
      totalCombinedCost: roundTo(explicitCostSum, 2),
      costErosionPctOfGrossProfit: erosionPct !== null ? roundTo(erosionPct, 2) : null,
      breakevenCostMultiplier: breakevenMult !== null ? roundTo(breakevenMult, 3) : null,
      provenanceBreakdown: {
        actualCount,
        estimatedCount,
        assumedCount,
        missingCount,
      },
      stressCurve,
    },
  });
}
