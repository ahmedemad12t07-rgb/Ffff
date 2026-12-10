/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Master Registry of all 30 Modular Quantitative Execution Engines across 6 Units (01..30)
 */
import type { Emp007EngineDescriptor, Emp007EngineResult } from '../types.ts';
import { E01EntryConditionEngine } from './e01_entry_condition.ts';
import { E02EntryLocationEngine } from './e02_entry_location.ts';
import { E03EntryTimingEngine } from './e03_entry_timing.ts';
import { E04EntryConfirmationEngine } from './e04_entry_confirmation.ts';
import { E05EntryQualityEngine } from './e05_entry_quality.ts';
import { E06MultiTimeframeEntryEngine } from './e06_multi_timeframe_entry.ts';
import { E07StructureEntryEngine } from './e07_structure_entry.ts';
import { E08PriceActionEntryEngine } from './e08_price_action_entry.ts';
import { E09LiquidityEntryEngine } from './e09_liquidity_entry.ts';
import { E10ZoneBasedEntryEngine } from './e10_zone_based_entry.ts';
import { E11VolatilityAdaptiveEntryEngine } from './e11_volatility_adaptive_entry.ts';
import { E12FixedStopEngine } from './e12_fixed_stop.ts';
import { E13StructuralStopEngine } from './e13_structural_stop.ts';
import { E14VolatilityStopEngine } from './e14_volatility_stop.ts';
import { E15TargetOptimizationEngine } from './e15_target_optimization.ts';
import { E16PartialExitEngine } from './e16_partial_exit.ts';
import { E17TrailingStopEngine } from './e17_trailing_stop.ts';
import { E18BreakEvenEngine } from './e18_break_even.ts';
import { E19TradeManagementEngine } from './e19_trade_management.ts';
import { E20TimeBasedExitEngine } from './e20_time_based_exit.ts';
import { E21SessionExitEngine } from './e21_session_exit.ts';
import { E22NewsAwareExitEngine } from './e22_news_aware_exit.ts';
import { E23BidAskSpreadEngine } from './e23_bid_ask_spread.ts';
import { E24SlippageLatencyEngine } from './e24_slippage_latency.ts';
import { E25FillMarketEventEngine } from './e25_fill_market_event_sim.ts';
import { E26TradeMeasurementEngine } from './e26_trade_measurement.ts';
import { E27StatisticalPerformanceEngine } from './e27_statistical_performance.ts';
import { E28RobustnessEngine } from './e28_robustness.ts';
import { E29OverfittingFailureEngine } from './e29_overfitting_failure.ts';
import { E30ResearchRegistryEngine } from './e30_research_registry.ts';

export const EMP007_ALL_ENGINES: Array<Emp007EngineDescriptor<any, any>> = [
  E01EntryConditionEngine,
  E02EntryLocationEngine,
  E03EntryTimingEngine,
  E04EntryConfirmationEngine,
  E05EntryQualityEngine,
  E06MultiTimeframeEntryEngine,
  E07StructureEntryEngine,
  E08PriceActionEntryEngine,
  E09LiquidityEntryEngine,
  E10ZoneBasedEntryEngine,
  E11VolatilityAdaptiveEntryEngine,
  E12FixedStopEngine,
  E13StructuralStopEngine,
  E14VolatilityStopEngine,
  E15TargetOptimizationEngine,
  E16PartialExitEngine,
  E17TrailingStopEngine,
  E18BreakEvenEngine,
  E19TradeManagementEngine,
  E20TimeBasedExitEngine,
  E21SessionExitEngine,
  E22NewsAwareExitEngine,
  E23BidAskSpreadEngine,
  E24SlippageLatencyEngine,
  E25FillMarketEventEngine,
  E26TradeMeasurementEngine,
  E27StatisticalPerformanceEngine,
  E28RobustnessEngine,
  E29OverfittingFailureEngine,
  E30ResearchRegistryEngine,
];

export function listEngineCatalog() {
  return EMP007_ALL_ENGINES.map((e) => ({
    engineId: e.engineId,
    engineCode: e.engineCode,
    unit: e.unit,
    engineName: e.engineName,
    version: e.version,
    description: e.description,
    inputSchema: e.inputSchema,
    validationRules: e.validationRules,
    outputSchema: e.outputSchema,
    errorStates: e.errorStates,
    testCoverage: e.testCoverage,
    dependencies: e.dependencies,
  }));
}

export function getEngineById(engineId: string): Emp007EngineDescriptor<any, any> | undefined {
  return EMP007_ALL_ENGINES.find((e) => e.engineId === engineId || e.engineCode === engineId);
}

export function runEmp007EngineById(engineId: string, input: Record<string, unknown>): Emp007EngineResult<unknown> {
  const engine = getEngineById(engineId);
  if (!engine) {
    throw new Error(`ERR_ENGINE_NOT_FOUND: ${engineId}`);
  }
  return engine.process(input);
}

export {
  E01EntryConditionEngine,
  E02EntryLocationEngine,
  E03EntryTimingEngine,
  E04EntryConfirmationEngine,
  E05EntryQualityEngine,
  E06MultiTimeframeEntryEngine,
  E07StructureEntryEngine,
  E08PriceActionEntryEngine,
  E09LiquidityEntryEngine,
  E10ZoneBasedEntryEngine,
  E11VolatilityAdaptiveEntryEngine,
  E12FixedStopEngine,
  E13StructuralStopEngine,
  E14VolatilityStopEngine,
  E15TargetOptimizationEngine,
  E16PartialExitEngine,
  E17TrailingStopEngine,
  E18BreakEvenEngine,
  E19TradeManagementEngine,
  E20TimeBasedExitEngine,
  E21SessionExitEngine,
  E22NewsAwareExitEngine,
  E23BidAskSpreadEngine,
  E24SlippageLatencyEngine,
  E25FillMarketEventEngine,
  E26TradeMeasurementEngine,
  E27StatisticalPerformanceEngine,
  E28RobustnessEngine,
  E29OverfittingFailureEngine,
  E30ResearchRegistryEngine,
};
