import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, ExecutionPerformanceSummary, SimulatedTradeRecord } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface StatisticalPerformanceInput {
  trades: SimulatedTradeRecord[];
  initialEquityUsd: number;
  parameterStabilityIndex?: number | null;
}

export function computePerformanceSummary(
  trades: SimulatedTradeRecord[],
  initialEquityUsd: number,
  parameterStabilityIndex: number | null = null
): ExecutionPerformanceSummary {
  const filled = trades.filter((t) => t.lifecycleState === 'CLOSED' || t.lifecycleState === 'FILLED' || t.lifecycleState === 'PARTIALLY_CLOSED' || t.lifecycleState === 'PARTIALLY_FILLED');
  const missedTrades = trades.filter((t) => t.lifecycleState === 'CANCELLED').length;
  const rejectedOrExpiredTrades = trades.filter((t) => t.lifecycleState === 'REJECTED' || t.lifecycleState === 'EXPIRED').length;
  const ambiguousTrades = filled.filter((t) => t.intrabarAmbiguous).length;

  const n = filled.length;
  const winCount = filled.filter((t) => t.ledger.netPnlUsd > 0.01).length;
  const lossCount = filled.filter((t) => t.ledger.netPnlUsd < -0.01).length;
  const breakevenCount = n - winCount - lossCount;

  const grossProfitUsd = Number(filled.filter((t) => t.ledger.netPnlUsd > 0).reduce((s, t) => s + t.ledger.netPnlUsd, 0).toFixed(2));
  const grossLossUsd = Number(Math.abs(filled.filter((t) => t.ledger.netPnlUsd < 0).reduce((s, t) => s + t.ledger.netPnlUsd, 0)).toFixed(2));

  let profitFactor: number | null = null;
  let profitFactorStatus: ExecutionPerformanceSummary['profitFactorStatus'] = 'UNDEFINED_NO_TRADES';
  if (n > 0) {
    if (grossLossUsd > 0) {
      profitFactor = Number((grossProfitUsd / grossLossUsd).toFixed(4));
      profitFactorStatus = 'FINITE';
    } else if (grossProfitUsd > 0) {
      profitFactor = null;
      profitFactorStatus = 'INFINITE_NO_LOSSES';
    } else {
      profitFactor = 0;
      profitFactorStatus = 'FINITE';
    }
  }

  let equity = initialEquityUsd;
  let peak = initialEquityUsd;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  for (const t of filled) {
    equity += t.ledger.netPnlUsd;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDdUsd) maxDdUsd = dd;
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  const totalNetPnlUsd = Number(filled.reduce((s, t) => s + t.ledger.netPnlUsd, 0).toFixed(2));
  const grossTotalPnlUsd = Number(filled.reduce((s, t) => s + t.ledger.grossPnlUsd, 0).toFixed(2));
  const totalSpreadUsd = Number(filled.reduce((s, t) => s + t.ledger.spreadCostUsd, 0).toFixed(2));
  const totalSlippageUsd = Number(filled.reduce((s, t) => s + t.ledger.slippageCostUsd, 0).toFixed(2));
  const totalCommissionUsd = Number(filled.reduce((s, t) => s + t.ledger.commissionUsd, 0).toFixed(2));
  const totalSwapUsd = Number(filled.reduce((s, t) => s + t.ledger.swapUsd, 0).toFixed(2));

  const netExpectancyUsd = n > 0 ? Number((totalNetPnlUsd / n).toFixed(2)) : null;
  const rArr = filled.map((t) => t.ledger.netRMultiple);
  const netExpectancyR = n > 0 ? Number((rArr.reduce((s, r) => s + r, 0) / n).toFixed(4)) : null;

  let ciLower: number | null = null;
  let ciUpper: number | null = null;
  if (n >= 2 && netExpectancyR !== null) {
    const variance = rArr.reduce((s, r) => s + (r - netExpectancyR) ** 2, 0) / (n - 1);
    const se = Math.sqrt(variance / n);
    ciLower = Number((netExpectancyR - 1.96 * se).toFixed(4));
    ciUpper = Number((netExpectancyR + 1.96 * se).toFixed(4));
  }

  const effArr = filled.map((t) => t.maeMfe.exitEfficiencyPct).filter((v): v is number => v !== null);
  const totalExplicitPlusSpread = filled.reduce((s, t) => s + t.ledger.totalAllFrictionsUsd, 0);

  return {
    totalTrades: trades.length,
    filledTrades: n,
    missedTrades,
    rejectedOrExpiredTrades,
    ambiguousTrades,
    winCount,
    lossCount,
    breakevenCount,
    winRatePct: n > 0 ? Number(((winCount / n) * 100).toFixed(2)) : null,
    netExpectancyUsd,
    netExpectancyR,
    grossProfitUsd,
    grossLossUsd,
    profitFactor,
    profitFactorStatus,
    maxDrawdownUsd: Number(maxDdUsd.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    averageMaeR: n > 0 ? Number((filled.reduce((s, t) => s + t.maeMfe.maeRMultiple, 0) / n).toFixed(4)) : null,
    averageMfeR: n > 0 ? Number((filled.reduce((s, t) => s + t.maeMfe.mfeRMultiple, 0) / n).toFixed(4)) : null,
    averageExitEfficiencyPct: effArr.length > 0 ? Number((effArr.reduce((s, v) => s + v, 0) / effArr.length).toFixed(2)) : null,
    averageTimeInTradeMinutes: n > 0 ? Number((filled.reduce((s, t) => s + t.holdMinutes, 0) / n).toFixed(1)) : null,
    grossTotalPnlUsd,
    totalSpreadUsd,
    totalSlippageUsd,
    totalCommissionUsd,
    totalSwapUsd,
    totalNetPnlUsd,
    costDragPctOfGross: Math.abs(grossTotalPnlUsd) > 1 ? Number(((totalExplicitPlusSpread / Math.abs(grossTotalPnlUsd)) * 100).toFixed(2)) : null,
    sampleSufficiency: n >= 30 ? 'ADEQUATE_N>=30' : 'SMALL_SAMPLE_WARNING',
    confidenceInterval95ExpectancyR: { lower: ciLower, upper: ciUpper, method: 'NORMAL_SE_95' },
    parameterStabilityIndex,
  };
}

export const E27StatisticalPerformanceEngine: Emp007EngineDescriptor<StatisticalPerformanceInput, ExecutionPerformanceSummary> = {
  engineId: 'E27_STATISTICAL_PERFORMANCE',
  engineCode: '27',
  unit: 'UNIT_E_MEASUREMENT_STATS',
  engineName: '27 Statistical Performance Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Aggregates Win Rate, Net Expectancy, finite/safe Profit Factor, Max DD, MAE/MFE, Exit Efficiency, Cost Sensitivity, and 95% CIs.',
  inputSchema: { trades: 'SimulatedTradeRecord[]', initialEquityUsd: 'number', parameterStabilityIndex: 'number|null?' },
  validationRules: ['initialEquityUsd > 0', 'Handles zero-loss / zero-trade denominators without NaN or Infinity'],
  outputSchema: { totalTrades: 'number', winRatePct: 'number|null', netExpectancyR: 'number|null', profitFactor: 'number|null', profitFactorStatus: 'string', maxDrawdownPct: 'number', sampleSufficiency: 'string' },
  errorStates: ['ERR_INVALID_EQUITY'],
  testCoverage: ['T28', 'T39'],
  dependencies: ['E25_FILL_EVENT_SIM', 'E26_TRADE_MEASUREMENT'],
  validateInput(input) {
    if (!Array.isArray(input.trades) || input.initialEquityUsd <= 0) {
      return [{ code: 'ERR_INVALID_EQUITY', field: 'initialEquityUsd', message: 'Valid trades array and initialEquityUsd > 0 required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    return buildEngineResult(this, 'EXECUTED', computePerformanceSummary(input.trades, input.initialEquityUsd, input.parameterStabilityIndex ?? null));
  },
};
