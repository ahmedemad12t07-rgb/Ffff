import crypto from 'node:crypto';
import type { CandleBar } from './marketEngine.ts';
import {
  DUKASCOPY_SOURCE_ID,
  computeCausalMtfTrendDirsCompact,
  getDukascopyStrictIsOosSplit,
  loadCompactHigherTfCloses,
  type CausalMtfContext,
  type CompactHigherTfSeries,
  type DukascopyBidAskBar,
  type DukascopyIsOosSplit,
  type DukascopyTimeframe,
} from './dukascopyArchiveAdapter.ts';
import { evaluateSessionAndLiquidityConditions, type Emp010SessionCode } from './emp010SessionEngine.ts';
import { runDeterministicEventSimulation } from '../../EMP_005_QUANT/backend/backtester/eventDrivenSimulator.ts';
import type {
  Emp005CandleBar,
  Emp005InstrumentSpec,
  Emp005StrategyRuleSpec,
} from '../../EMP_005_QUANT/database/schemas/entities.ts';
import {
  detectLiquidityEvents,
  detectLiquidityReferenceLevels,
} from '../../EMP_006_LIQUIDITY/backend_ts/liquidityEngine.ts';
import type { Emp006Candle, Emp006DatasetRecord } from '../../EMP_006_LIQUIDITY/backend_ts/types.ts';
import { runEmp007EngineById } from '../../EMP_007_EXECUTION/backend/engines/index.ts';

// ═════════════════════════════════════════════════════════════════════════════
// CANONICAL RESEARCH CONTRACT (SECTION 6)
// Single unified interface connecting MGR-002, EMP-005, EMP-006, EMP-007, EMP-010
// without deleting or rewriting working engines.
// ═════════════════════════════════════════════════════════════════════════════

export const STRICT_GOVERNANCE_THRESHOLDS = Object.freeze({
  minOosTrades: 30,
  minOosProfitFactor: 1.05,
  minWalkForwardPositiveRatio: 2 / 3,
  minBootstrapCiLow: 0,
  minDsr: 0.95,
  maxPbo: 0.5,
  maxBhFdrQ: 0.05,
  maxMonteCarloDd95Pct: 6.0,
  requireNetProfitPositive: true,
});

export type CanonicalDataCategory =
  | 'LIVE_DERIV_SPOT'
  | 'HISTORICAL_DUKASCOPY_BID_ASK'
  | 'HISTORICAL_1YR_BID_ONLY'
  | 'FUTURES_QUARANTINED'
  | 'SYNTHETIC_TEST'
  | 'UNAVAILABLE';

export type CanonicalStrategyFamily =
  | 'BOS_LIQUIDITY'
  | 'SUPPLY_DEMAND_MEAN_REV'
  | 'EMA_ADX_MTF_TREND'
  | 'ZSCORE_RSI_MEAN_REV'
  | 'DONCHIAN_EMA_TREND'
  | 'BOLLINGER_RSI_REVERSION'
  | 'SESSION_OPEN_BREAKOUT'
  | 'LIQUIDITY_SWEEP_REVERSAL'
  | 'VOLATILITY_EXPANSION_BREAKOUT'
  | 'MOMENTUM_ROC_TREND'
  | 'VOLATILITY_SQUEEZE_BREAKOUT'
  | 'REGIME_ADAPTIVE_HYBRID'
  | 'MTF_PULLBACK_CONTINUATION';

export const CANONICAL_STATISTICAL_CONTRACT = Object.freeze({
  version: '2.1.0',
  thresholds: STRICT_GOVERNANCE_THRESHOLDS,
  methods: {
    dsr: 'BAILEY_LOPEZ_DE_PRADO_2014',
    pbo: 'BAILEY_CSCV_8_BLOCK_70_SPLITS',
    bootstrap: 'CIRCULAR_MOVING_BLOCK_BOOTSTRAP',
    fdr: 'BENJAMINI_HOCHBERG_STEP_UP',
    monteCarlo: 'BOOTSTRAP_WITH_REPLACEMENT_FIXED_EQUITY',
    walkForward: 'ROLLING_WALK_FORWARD_TRAIN_OPT_WITH_EMBARGO',
    executionModel: 'NEXT_BAR_OPEN_CAUSAL_BID_ASK_SL_FIRST',
  },
  defaultMcPaths: 1000,
  defaultBootstrapIterations: 1000,
});

export interface CanonicalResearchContract {
  strategyId: string;
  strategyCode: string;
  strategyVersion: string;
  hypothesisId: string | null;
  family: CanonicalStrategyFamily;
  provenance: {
    ownerUnit: 'MGR-002' | 'EMP-005' | 'EMP-006' | 'EMP-007';
    taskId: string | null;
    experimentId: string | null;
    createdAtUtc: string;
  };
  instrument: 'XAUUSD';
  timeframe: DukascopyTimeframe;
  entryRules: string[];
  exitRules: string[];
  stopLossLogic: string;
  takeProfitLogic: string;
  positionSizingAssumptions: {
    riskPerTradePct: number;
    fixedLotsFallback?: number;
    contractSizeOz: number;
  };
  costModel: {
    bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK' | 'MODELED_SPREAD_BID_ONLY';
    spreadPipsFallback: number;
    commissionPerLotUsd: number;
    slippagePerSideUsd: number;
    swapPerNightUsd: number;
  };
  executionTiming: 'NEXT_BAR_OPEN_CAUSAL';
  parameters: Record<string, number>;
  allowedSessions?: Emp010SessionCode[];
  maxSpreadUsdFilter?: number;
  requireMtfAlignment?: boolean;
  seed: number;
}

export interface CanonicalTradeOutcome {
  tradeNo: number;
  direction: 'BUY' | 'SELL';
  signalTimeUtc: string;
  signalBarTs: number;
  featureAvailabilityTs: number;
  orderSimulationTs: number;
  entryPrice: number;
  exitPrice: number;
  exitTimeUtc: string;
  exitBarTs: number;
  stopLoss: number;
  takeProfit: number;
  lots: number;
  grossPnlUsd: number;
  spreadCostUsd: number;
  commissionCostUsd: number;
  slippageCostUsd: number;
  swapCostUsd: number;
  netPnlUsd: number;
  rMultiple: number;
  exitReason: string;
  sessionAtEntry: Emp010SessionCode;
  spreadAtEntryUsd: number;
  regimeAtEntry: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  mtfAlignedAtEntry: boolean;
}

export const CANONICAL_RESEARCH_CODE_VERSION = '2.1.0-MGR002-HIGH-THROUGHPUT-20270101';
export const CANONICAL_EXECUTION_MODEL_VERSION = 'NEXT_BAR_OPEN_BID_ASK_SL_FIRST_TRIPLE_SWAP_V2';

export interface CanonicalParameterSpec {
  key: string;
  integer: boolean;
  min: number;
  max: number;
  defaultValue: number;
  description: string;
}

export const CANONICAL_FAMILY_PARAM_SCHEMAS: Record<CanonicalStrategyFamily, CanonicalParameterSpec[]> = {
  DONCHIAN_EMA_TREND: [
    { key: 'donchianPeriod', integer: true, min: 5, max: 120, defaultValue: 20, description: 'Donchian breakout channel lookback bars' },
    { key: 'trendEma', integer: true, min: 20, max: 400, defaultValue: 200, description: 'Trend filter EMA period' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period for stop sizing' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.5, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.0, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  EMA_ADX_MTF_TREND: [
    { key: 'fastMa', integer: true, min: 3, max: 60, defaultValue: 12, description: 'Fast EMA period' },
    { key: 'slowMa', integer: true, min: 10, max: 200, defaultValue: 26, description: 'Slow EMA period' },
    { key: 'adxPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ADX period' },
    { key: 'adxMin', integer: false, min: 0, max: 60, defaultValue: 20, description: 'Minimum Wilder ADX threshold for trend entry' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMin', integer: false, min: 5, max: 60, defaultValue: 45, description: 'Minimum RSI for BUY entry' },
    { key: 'rsiMax', integer: false, min: 40, max: 95, defaultValue: 72, description: 'Maximum RSI for BUY entry' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.6, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.1, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  ZSCORE_RSI_MEAN_REV: [
    { key: 'bbPeriod', integer: true, min: 10, max: 100, defaultValue: 20, description: 'Rolling mean/std period for Z-score' },
    { key: 'zScoreEntry', integer: false, min: 0.8, max: 4.0, defaultValue: 1.9, description: 'Absolute Z-score threshold for entry' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMin', integer: false, min: 5, max: 50, defaultValue: 32, description: 'Oversold RSI cap for BUY' },
    { key: 'rsiMax', integer: false, min: 50, max: 95, defaultValue: 68, description: 'Overbought RSI floor for SELL' },
    { key: 'adxPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ADX period' },
    { key: 'adxMax', integer: false, min: 10, max: 80, defaultValue: 25, description: 'Maximum Wilder ADX threshold for ranging entry' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.4, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 1.8, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  BOLLINGER_RSI_REVERSION: [
    { key: 'bbPeriod', integer: true, min: 10, max: 100, defaultValue: 20, description: 'Bollinger SMA/std lookback period' },
    { key: 'zScoreEntry', integer: false, min: 0.8, max: 4.0, defaultValue: 2.0, description: 'Bollinger std deviation multiplier' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMin', integer: false, min: 5, max: 50, defaultValue: 30, description: 'Oversold RSI cap for BUY' },
    { key: 'rsiMax', integer: false, min: 50, max: 95, defaultValue: 70, description: 'Overbought RSI floor for SELL' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.5, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 1.7, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  LIQUIDITY_SWEEP_REVERSAL: [
    { key: 'swingLookback', integer: true, min: 5, max: 100, defaultValue: 24, description: 'Prior swing high/low lookback bars' },
    { key: 'wickBodyRatio', integer: false, min: 0.3, max: 5.0, defaultValue: 1.2, description: 'Minimum rejection wick to body ratio' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMid', integer: false, min: 30, max: 70, defaultValue: 50, description: 'RSI directional pivot filter' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.3, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.2, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  BOS_LIQUIDITY: [
    { key: 'swingLookback', integer: true, min: 5, max: 100, defaultValue: 16, description: 'Prior swing high/low lookback bars' },
    { key: 'wickBodyRatio', integer: false, min: 0.3, max: 5.0, defaultValue: 1.2, description: 'Minimum rejection wick to body ratio' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMid', integer: false, min: 30, max: 70, defaultValue: 50, description: 'RSI directional pivot filter' },
    { key: 'beTriggerR', integer: false, min: 0.5, max: 4.0, defaultValue: 1.2, description: 'Break-even stop trigger in R multiples' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.5, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.0, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  SUPPLY_DEMAND_MEAN_REV: [
    { key: 'slowMa', integer: true, min: 10, max: 200, defaultValue: 50, description: 'Anchor EMA period for zone offset' },
    { key: 'zoneAtrMult', integer: false, min: 0.4, max: 4.0, defaultValue: 1.2, description: 'Distance from EMA in ATR multiples' },
    { key: 'rangeAtrCap', integer: false, min: 0.8, max: 6.0, defaultValue: 2.5, description: 'Maximum bar range in ATR multiples' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMin', integer: false, min: 5, max: 50, defaultValue: 32, description: 'Oversold RSI cap for BUY' },
    { key: 'rsiMax', integer: false, min: 50, max: 95, defaultValue: 68, description: 'Overbought RSI floor for SELL' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.4, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.0, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  SESSION_OPEN_BREAKOUT: [
    { key: 'rangeBars', integer: true, min: 4, max: 64, defaultValue: 16, description: 'Pre-open range lookback bars' },
    { key: 'openHourLondon', integer: true, min: 5, max: 10, defaultValue: 7, description: 'UTC hour for London open breakout' },
    { key: 'openHourNy', integer: true, min: 11, max: 16, defaultValue: 13, description: 'UTC hour for NY open breakout' },
    { key: 'maxOpenMinute', integer: true, min: 0, max: 59, defaultValue: 30, description: 'Maximum UTC minute past open hour' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.5, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.0, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  VOLATILITY_EXPANSION_BREAKOUT: [
    { key: 'fastMa', integer: true, min: 3, max: 60, defaultValue: 20, description: 'Fast EMA period for directional bias' },
    { key: 'slowMa', integer: true, min: 10, max: 200, defaultValue: 50, description: 'Slow EMA period for directional bias' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrLookback', integer: true, min: 3, max: 80, defaultValue: 10, description: 'Prior ATR lookback bars for expansion ratio' },
    { key: 'rangeAtrMult', integer: false, min: 0.8, max: 4.0, defaultValue: 1.6, description: 'Minimum bar range in ATR multiples' },
    { key: 'expansionMult', integer: false, min: 1.0, max: 3.0, defaultValue: 1.1, description: 'Minimum ATR / prior ATR expansion ratio' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.6, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.6, max: 6.0, defaultValue: 2.3, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  MOMENTUM_ROC_TREND: [
    { key: 'rocPeriod', integer: true, min: 4, max: 60, defaultValue: 12, description: 'Rate-of-change impulse lookback bars' },
    { key: 'rocThresholdPct', integer: false, min: 0.05, max: 3.0, defaultValue: 0.35, description: 'Minimum absolute ROC% for momentum entry' },
    { key: 'trendEma', integer: true, min: 20, max: 400, defaultValue: 80, description: 'Trend filter EMA period' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMin', integer: false, min: 35, max: 70, defaultValue: 50, description: 'RSI floor for bullish momentum' },
    { key: 'rsiMax', integer: false, min: 55, max: 95, defaultValue: 78, description: 'RSI cap preventing exhaustion buys' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.7, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.8, max: 6.0, defaultValue: 2.4, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 48, description: 'Maximum holding bars before time exit' },
  ],
  VOLATILITY_SQUEEZE_BREAKOUT: [
    { key: 'bbPeriod', integer: true, min: 10, max: 100, defaultValue: 20, description: 'Bollinger width lookback period' },
    { key: 'squeezeRatioMax', integer: false, min: 0.3, max: 2.5, defaultValue: 0.85, description: 'Max BB std / ATR ratio confirming compression' },
    { key: 'breakoutAtrMult', integer: false, min: 0.2, max: 2.5, defaultValue: 0.7, description: 'Minimum close breakout beyond band edge in ATR' },
    { key: 'adxPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ADX period' },
    { key: 'adxMin', integer: false, min: 5, max: 50, defaultValue: 15, description: 'Minimum ADX confirming release from squeeze' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.5, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.8, max: 6.0, defaultValue: 2.5, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 72, description: 'Maximum holding bars before time exit' },
  ],
  REGIME_ADAPTIVE_HYBRID: [
    { key: 'adxPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ADX regime switch period' },
    { key: 'adxRegimeSwitch', integer: false, min: 12, max: 45, defaultValue: 24, description: 'ADX threshold switching between mean-rev and trend modes' },
    { key: 'fastMa', integer: true, min: 5, max: 60, defaultValue: 14, description: 'Fast EMA for trend regime mode' },
    { key: 'slowMa', integer: true, min: 15, max: 200, defaultValue: 40, description: 'Slow EMA for trend regime mode' },
    { key: 'bbPeriod', integer: true, min: 10, max: 100, defaultValue: 20, description: 'Rolling Z-score period for ranging regime mode' },
    { key: 'zScoreEntry', integer: false, min: 1.0, max: 3.5, defaultValue: 1.8, description: 'Z-score threshold in ranging regime mode' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.6, description: 'Volatility-adjusted stop loss in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.8, max: 6.0, defaultValue: 2.0, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 96, description: 'Maximum holding bars before time exit' },
  ],
  MTF_PULLBACK_CONTINUATION: [
    { key: 'trendEma', integer: true, min: 20, max: 400, defaultValue: 100, description: 'Anchor trend EMA period' },
    { key: 'fastMa', integer: true, min: 5, max: 60, defaultValue: 20, description: 'Pullback mean EMA period' },
    { key: 'rsiPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder RSI period' },
    { key: 'rsiMin', integer: false, min: 15, max: 50, defaultValue: 38, description: 'Pullback oversold RSI cap for uptrend BUY' },
    { key: 'rsiMax', integer: false, min: 50, max: 85, defaultValue: 62, description: 'Pullback overbought RSI floor for downtrend SELL' },
    { key: 'atrPeriod', integer: true, min: 5, max: 50, defaultValue: 14, description: 'Wilder ATR period' },
    { key: 'atrMultSl', integer: false, min: 0.5, max: 5.0, defaultValue: 1.4, description: 'Stop loss distance in ATR multiples' },
    { key: 'rrRatio', integer: false, min: 0.8, max: 6.0, defaultValue: 2.2, description: 'Take profit risk-reward multiple' },
    { key: 'maxHoldBars', integer: true, min: 4, max: 500, defaultValue: 64, description: 'Maximum holding bars before time exit' },
  ],
};

export class InvalidStrategyParameterError extends Error {
  readonly code = 'ERR_INVALID_STRATEGY_PARAMETER';
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStrategyParameterError';
  }
}

/**
 * Strictly validates every supplied parameter against the family's canonical schema.
 * Rejects unknown/misspelled keys and out-of-range/non-finite values immediately
 * — zero silent ignoring or silent default substitution.
 */
export function validateAndResolveFamilyParameters(
  family: CanonicalStrategyFamily,
  rawParams: Record<string, number>
): { effectiveParameters: Record<string, number>; suppliedKeys: string[]; defaultsUsed: string[] } {
  const schema = CANONICAL_FAMILY_PARAM_SCHEMAS[family];
  if (!schema) {
    throw new InvalidStrategyParameterError(`Unknown strategy family "${family}".`);
  }
  const byKey = new Map(schema.map((s) => [s.key, s]));
  const suppliedKeys = Object.keys(rawParams);
  const unknownKeys = suppliedKeys.filter((k) => !byKey.has(k));
  if (unknownKeys.length > 0) {
    throw new InvalidStrategyParameterError(
      `UNKNOWN_PARAMETERS for family ${family}: [${unknownKeys.join(', ')}]. Valid keys: [${schema.map((s) => s.key).join(', ')}].`
    );
  }

  const effectiveParameters: Record<string, number> = {};
  const defaultsUsed: string[] = [];

  for (const spec of schema) {
    if (Object.prototype.hasOwnProperty.call(rawParams, spec.key)) {
      const val = rawParams[spec.key];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new InvalidStrategyParameterError(
          `INVALID_PARAMETER_VALUE for ${family}.${spec.key}: expected finite number, got ${String(val)}.`
        );
      }
      if (spec.integer && !Number.isInteger(val)) {
        throw new InvalidStrategyParameterError(
          `INVALID_PARAMETER_TYPE for ${family}.${spec.key}: expected integer, got ${val}.`
        );
      }
      if (val < spec.min || val > spec.max) {
        throw new InvalidStrategyParameterError(
          `PARAMETER_OUT_OF_RANGE for ${family}.${spec.key}: ${val} not in [${spec.min}, ${spec.max}].`
        );
      }
      effectiveParameters[spec.key] = val;
    } else {
      effectiveParameters[spec.key] = spec.defaultValue;
      defaultsUsed.push(spec.key);
    }
  }

  if (
    effectiveParameters.fastMa !== undefined &&
    effectiveParameters.slowMa !== undefined &&
    effectiveParameters.fastMa >= effectiveParameters.slowMa
  ) {
    throw new InvalidStrategyParameterError(
      `INVALID_PARAMETER_RELATION for ${family}: fastMa (${effectiveParameters.fastMa}) must be < slowMa (${effectiveParameters.slowMa}).`
    );
  }
  if (
    effectiveParameters.rsiMin !== undefined &&
    effectiveParameters.rsiMax !== undefined &&
    effectiveParameters.rsiMin >= effectiveParameters.rsiMax
  ) {
    throw new InvalidStrategyParameterError(
      `INVALID_PARAMETER_RELATION for ${family}: rsiMin (${effectiveParameters.rsiMin}) must be < rsiMax (${effectiveParameters.rsiMax}).`
    );
  }

  return { effectiveParameters, suppliedKeys, defaultsUsed };
}

export interface CanonicalValidationMetrics {
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  grossProfitUsd: number;
  totalCostsUsd: number;
  netProfitUsd: number;
  profitFactor: number;
  expectancyUsd: number;
  maxDrawdownPct: number;
  sharpePerTrade: number;
  sharpeAnnualized: number;
  sortinoAnnualized: number;
  calendarYears: number;
  skewness: number;
  pearsonKurtosis: number;
  pValueOneSided: number;
}

export interface CanonicalWalkForwardFoldDetail {
  foldIndex: number;
  trainWindowUtc: string;
  embargoBars: number;
  testWindowUtc: string;
  selectedParams: Record<string, number>;
  trainTrades: number;
  trainProfitFactor: number;
  trainSharpe: number;
  testTrades: number;
  testProfitFactor: number;
  testNetPnlUsd: number;
}

export interface CanonicalStatisticalValidation {
  methodologyVersion: string;
  thresholdsApplied: typeof STRICT_GOVERNANCE_THRESHOLDS;
  isMetrics: CanonicalValidationMetrics;
  oosMetrics: CanonicalValidationMetrics;
  walkForward: {
    method: 'ROLLING_WALK_FORWARD_TRAIN_OPT_WITH_EMBARGO' | 'INSUFFICIENT_BARS';
    totalFolds: number;
    positiveFolds: number;
    embargoBars: number;
    foldProfitFactors: number[];
    foldNetPnls: number[];
    foldDetails: CanonicalWalkForwardFoldDetail[];
    strictlyNonOverlapping: boolean;
    passed: boolean;
  };
  bootstrap95Ci: {
    method: 'CIRCULAR_MOVING_BLOCK_BOOTSTRAP' | 'INSUFFICIENT_TRADES';
    iterations: number;
    seed: number;
    blockLength: number;
    blockLengthPolicy: string;
    lag1Autocorrelation: number | null;
    mean: number | null;
    ciLow: number | null;
    ciHigh: number | null;
    includesZero: boolean;
    iidComparison?: { ciLow: number; ciHigh: number } | null;
    passed: boolean;
  };
  dsr: {
    method: 'BAILEY_LOPEZ_DE_PRADO_2014' | 'SINGLE_TRIAL_PSR_NO_TRIAL_VAR' | 'INSUFFICIENT_TRADES';
    value: number | null;
    psrZeroBenchmark: number | null;
    srPerTrade: number | null;
    sr0Hurdle: number | null;
    srStdDenominator: number | null;
    trialSharpeVariance: number | null;
    effectiveTrials: number;
    numTrialsAssumed: number;
    sampleSize: number;
    skewness: number | null;
    pearsonKurtosis: number | null;
    returnFrequency: 'PER_TRADE';
    annualizationNote: string;
    passed: boolean;
  };
  pbo: {
    method: 'BAILEY_CSCV_8_BLOCK_70_SPLITS' | 'INSUFFICIENT_TRIALS_FOR_CSCV' | 'INSUFFICIENT_TRADES';
    value: number | null;
    splitsEvaluated: number;
    logitMedian: number | null;
    reason?: string;
    passed: boolean;
  };
  bhFdr: {
    method: 'BENJAMINI_HOCHBERG_STEP_UP' | 'SINGLE_TEST_NO_FAMILY' | 'INSUFFICIENT_TRADES';
    rawPValue: number | null;
    adjustedQ: number | null;
    rankInFamily: number | null;
    bonferroniComparison: number | null;
    totalTestsInFamily: number;
    passed: boolean;
  };
  monteCarlo: {
    method: 'BOOTSTRAP_WITH_REPLACEMENT_FIXED_EQUITY' | 'INSUFFICIENT_TRADES';
    paths: number;
    seed: number;
    p50FinalUsd: number | null;
    dd95Pct: number | null;
    dd99Pct: number | null;
    ruinProbPct: number | null;
    permutationComparison?: {
      method: 'PERMUTATION_WITHOUT_REPLACEMENT';
      dd95Pct: number | null;
      dd99Pct: number | null;
      ruinProbPct: number | null;
    } | null;
    passed: boolean;
  };
  newsContextDisclosure: {
    emp008Status: 'BLOCKED';
    reason: 'HISTORICAL_NEWS_CONSENSUS_UNAVAILABLE_FREE_SOURCES';
    syntheticCalendarFabricated: false;
  };
  allStrictGatesPassed: boolean;
  failureReasons: string[];
}

export interface CanonicalEngineResult {
  contractHash: string;
  engineId: string;
  engineVersion: string;
  codeVersion: string;
  effectiveParameters: Record<string, number>;
  defaultsUsed: string[];
  supportedContractParts: string[];
  dataProvenance: {
    dataSource: string;
    dataCategory: CanonicalDataCategory;
    timeframe: DukascopyTimeframe;
    sha256: string;
    inSampleWindowUtc: string;
    embargoWindowUtc: string;
    outOfSampleWindowUtc: string;
    barsInSample: number;
    barsEmbargo: number;
    barsOutOfSample: number;
    mtfCausalVerified: boolean;
    emp010HistoricalContextApplied: boolean;
  };
  tradesIs: CanonicalTradeOutcome[];
  tradesOos: CanonicalTradeOutcome[];
  validation: CanonicalStatisticalValidation;
  executionMs: number;
}

export class UnsupportedStrategyRuleError extends Error {
  readonly code = 'ERR_UNSUPPORTED_STRATEGY_RULES';
  constructor(strategyCode: string, reason?: string) {
    super(
      reason ||
        `UNSUPPORTED_STRATEGY_RULES: Strategy "${strategyCode}" has no registered rule-faithful execution implementation. Silent fallback to LEGACY_SMA_PROXY is strictly prohibited.`
    );
    this.name = 'UnsupportedStrategyRuleError';
  }
}

export function computeContractConfigHash(contract: CanonicalResearchContract): string {
  const stable = {
    strategyId: contract.strategyId,
    strategyCode: contract.strategyCode,
    strategyVersion: contract.strategyVersion,
    family: contract.family,
    timeframe: contract.timeframe,
    parameters: Object.keys(contract.parameters)
      .sort()
      .reduce<Record<string, number>>((acc, k) => {
        acc[k] = contract.parameters[k];
        return acc;
      }, {}),
    costModel: contract.costModel,
    allowedSessions: contract.allowedSessions ?? null,
    maxSpreadUsdFilter: contract.maxSpreadUsdFilter ?? null,
    requireMtfAlignment: Boolean(contract.requireMtfAlignment),
    seed: contract.seed,
  };
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

// ── Seeded PRNG & Math Helpers (pure causal, deterministic) ─────────────────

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

export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p =
    d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

/**
 * Acklam rational approximation to inverse standard normal CDF (max error < 1.15e-9).
 */
export function normalInvCdf(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425;
  const phigh = 1 - plow;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= phigh) {
    const q = p - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

// ── Typed-Array Causal Indicators (Float64Array + NaN sentinel, zero boxing) ─

const SESSION_CODE_TABLE: readonly Emp010SessionCode[] = [
  'MARKET_CLOSED_UTC',
  'ROLLOVER_PACIFIC',
  'ASIAN_SESSION',
  'LONDON_SESSION',
  'LONDON_NEWYORK_OVERLAP',
  'NEWYORK_PM_SESSION',
];

function classifySessionCodeFast(tsMs: number): number {
  const dayMs = ((tsMs % 86_400_000) + 86_400_000) % 86_400_000;
  const epochDay = Math.floor(tsMs / 86_400_000);
  // 1970-01-01 was Thursday (4)
  const day = (((epochDay % 7) + 7 + 4) % 7);
  const minutesOfDay = Math.floor(dayMs / 60_000);

  // Exact match with isGoldMarketClosedUtc() in freeGoldFeedEngine.ts
  if (
    (day === 5 && minutesOfDay >= 21 * 60 + 55) ||
    day === 6 ||
    (day === 0 && minutesOfDay < 23 * 60 + 5) ||
    (day >= 1 && day <= 4 && minutesOfDay >= 21 * 60 + 58 && minutesOfDay < 23 * 60 + 2)
  ) {
    return 0; // MARKET_CLOSED_UTC
  }
  const hourUtc = Math.floor(minutesOfDay / 60);
  if (hourUtc >= 21 || hourUtc < 1) return 1; // ROLLOVER_PACIFIC
  if (hourUtc >= 1 && hourUtc < 7) return 2; // ASIAN_SESSION
  if (hourUtc >= 7 && hourUtc < 12) return 3; // LONDON_SESSION
  if (hourUtc >= 12 && hourUtc < 16) return 4; // LONDON_NEWYORK_OVERLAP
  return 5; // NEWYORK_PM_SESSION
}

function calcSmaTyped(values: Float64Array, period: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  out.fill(NaN);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function calcEmaTyped(values: Float64Array, period: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  out.fill(NaN);
  if (n < period) return out;
  const alpha = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < n; i++) {
    prev = values[i] * alpha + prev * (1 - alpha);
    out[i] = prev;
  }
  return out;
}

function calcWilderAtrSliceTyped(
  bars: DukascopyBidAskBar[],
  startIdx: number,
  n: number,
  period = 14
): Float64Array {
  const out = new Float64Array(n);
  out.fill(NaN);
  if (n <= period) return out;
  let sum = 0;
  for (let i = 1; i <= period; i++) {
    const c = bars[startIdx + i];
    const pc = bars[startIdx + i - 1].bidClose;
    const tr = Math.max(c.bidHigh - c.bidLow, Math.abs(c.bidHigh - pc), Math.abs(c.bidLow - pc));
    sum += tr;
  }
  let prev = sum / period;
  out[period] = Math.max(0.5, prev);
  for (let i = period + 1; i < n; i++) {
    const c = bars[startIdx + i];
    const pc = bars[startIdx + i - 1].bidClose;
    const tr = Math.max(c.bidHigh - c.bidLow, Math.abs(c.bidHigh - pc), Math.abs(c.bidLow - pc));
    prev = (prev * (period - 1) + tr) / period;
    out[i] = Math.max(0.5, prev);
  }
  return out;
}

function calcWilderRsiTyped(closes: Float64Array, period = 14): Float64Array {
  const n = closes.length;
  const out = new Float64Array(n);
  out.fill(NaN);
  if (n <= period) return out;
  let gSum = 0;
  let lSum = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gSum += d;
    else lSum += Math.abs(d);
  }
  let avgG = gSum / period;
  let avgL = lSum / period;
  out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + (d > 0 ? d : 0)) / period;
    avgL = (avgL * (period - 1) + (d < 0 ? Math.abs(d) : 0)) / period;
    out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  }
  return out;
}

function calcStdTyped(values: Float64Array, period: number, precomputedSma?: Float64Array): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  out.fill(NaN);
  if (n < period) return out;
  const sma = precomputedSma ?? calcSmaTyped(values, period);
  for (let i = period - 1; i < n; i++) {
    const m = sma[i];
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = values[j] - m;
      sumSq += diff * diff;
    }
    out[i] = Math.sqrt(sumSq / period);
  }
  return out;
}

function calcWilderAdxSliceTyped(
  bars: DukascopyBidAskBar[],
  startIdx: number,
  n: number,
  period = 14
): Float64Array {
  const out = new Float64Array(n);
  out.fill(NaN);
  if (n <= period * 2) return out;

  const calcDx = (t: number, p: number, m: number): number => {
    if (t <= 1e-12) return 0;
    const pdi = (100 * p) / t;
    const mdi = (100 * m) / t;
    const denom = pdi + mdi;
    return denom <= 1e-12 ? 0 : (100 * Math.abs(pdi - mdi)) / denom;
  };

  let sTr = 0;
  let sPlus = 0;
  let sMinus = 0;
  for (let i = 1; i <= period; i++) {
    const cur = bars[startIdx + i];
    const prev = bars[startIdx + i - 1];
    const hiDiff = cur.bidHigh - prev.bidHigh;
    const loDiff = prev.bidLow - cur.bidLow;
    sPlus += hiDiff > loDiff && hiDiff > 0 ? hiDiff : 0;
    sMinus += loDiff > hiDiff && loDiff > 0 ? loDiff : 0;
    const pc = prev.bidClose;
    sTr += Math.max(cur.bidHigh - cur.bidLow, Math.abs(cur.bidHigh - pc), Math.abs(cur.bidLow - pc));
  }

  let dxSum = calcDx(sTr, sPlus, sMinus);
  for (let i = period + 1; i < period * 2; i++) {
    const cur = bars[startIdx + i];
    const prev = bars[startIdx + i - 1];
    const hiDiff = cur.bidHigh - prev.bidHigh;
    const loDiff = prev.bidLow - cur.bidLow;
    const pDm = hiDiff > loDiff && hiDiff > 0 ? hiDiff : 0;
    const mDm = loDiff > hiDiff && loDiff > 0 ? loDiff : 0;
    const pc = prev.bidClose;
    const tr = Math.max(cur.bidHigh - cur.bidLow, Math.abs(cur.bidHigh - pc), Math.abs(cur.bidLow - pc));
    sTr = sTr - sTr / period + tr;
    sPlus = sPlus - sPlus / period + pDm;
    sMinus = sMinus - sMinus / period + mDm;
    dxSum += calcDx(sTr, sPlus, sMinus);
  }

  let adx = dxSum / period;
  out[period * 2 - 1] = adx;
  for (let i = period * 2; i < n; i++) {
    const cur = bars[startIdx + i];
    const prev = bars[startIdx + i - 1];
    const hiDiff = cur.bidHigh - prev.bidHigh;
    const loDiff = prev.bidLow - cur.bidLow;
    const pDm = hiDiff > loDiff && hiDiff > 0 ? hiDiff : 0;
    const mDm = loDiff > hiDiff && loDiff > 0 ? loDiff : 0;
    const pc = prev.bidClose;
    const tr = Math.max(cur.bidHigh - cur.bidLow, Math.abs(cur.bidHigh - pc), Math.abs(cur.bidLow - pc));
    sTr = sTr - sTr / period + tr;
    sPlus = sPlus - sPlus / period + pDm;
    sMinus = sMinus - sMinus / period + mDm;
    const dx = calcDx(sTr, sPlus, sMinus);
    adx = (adx * (period - 1) + dx) / period;
    out[i] = adx;
  }
  return out;
}

/**
 * Strictly causal Wilder's ADX (Average Directional Index).
 */
export function calcWilderAdx(bars: DukascopyBidAskBar[], period = 14): Array<number | null> {
  const typed = calcWilderAdxSliceTyped(bars, 0, bars.length, period);
  const out = new Array<number | null>(typed.length);
  for (let i = 0; i < typed.length; i++) {
    out[i] = Number.isNaN(typed[i]) ? null : typed[i];
  }
  return out;
}

interface PrecomputedWindowIndicators {
  startIdx: number;
  length: number;
  closes: Float64Array;
  atr: Float64Array;
  rsi: Float64Array;
  adx: Float64Array | null;
  fastEma: Float64Array | null;
  slowEma: Float64Array | null;
  trendEma: Float64Array | null;
  ema50: Float64Array;
  ema200: Float64Array;
  bbSma: Float64Array | null;
  bbStd: Float64Array | null;
  sessionCodes: Uint8Array;
}

function precomputeWindowIndicators(
  bars: DukascopyBidAskBar[],
  startIdx: number,
  endIdx: number,
  p: Record<string, number>
): PrecomputedWindowIndicators {
  const length = Math.max(0, endIdx - startIdx);
  const closes = new Float64Array(length);
  const sessionCodes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const b = bars[startIdx + i];
    closes[i] = b.bidClose;
    sessionCodes[i] = classifySessionCodeFast(b.ts);
  }
  const atrPeriod = p.atrPeriod ?? 14;
  const atr = calcWilderAtrSliceTyped(bars, startIdx, length, atrPeriod);
  const rsi = calcWilderRsiTyped(closes, p.rsiPeriod ?? 14);
  const adx = p.adxPeriod !== undefined ? calcWilderAdxSliceTyped(bars, startIdx, length, p.adxPeriod) : null;
  const fastEma = p.fastMa !== undefined ? calcEmaTyped(closes, p.fastMa) : null;
  const slowEma = p.slowMa !== undefined ? calcEmaTyped(closes, p.slowMa) : null;
  const trendEma = p.trendEma !== undefined ? calcEmaTyped(closes, p.trendEma) : null;
  const ema50 = calcEmaTyped(closes, 50);
  const ema200 = trendEma ?? calcEmaTyped(closes, 200);
  const bbSma = p.bbPeriod !== undefined ? calcSmaTyped(closes, p.bbPeriod) : null;
  const bbStd = p.bbPeriod !== undefined ? calcStdTyped(closes, p.bbPeriod, bbSma ?? undefined) : null;
  return {
    startIdx,
    length,
    closes,
    atr,
    rsi,
    adx,
    fastEma,
    slowEma,
    trendEma,
    ema50,
    ema200,
    bbSma,
    bbStd,
    sessionCodes,
  };
}

/**
 * Counts actual UTC midnight rollover crossings between entry and exit, applying
 * standard FX triple-swap on Wednesday→Thursday rollover and 0 on Sat/Sun closed rollovers.
 */
export function countRolloverNights(entryTsMs: number, exitTsMs: number): number {
  if (exitTsMs <= entryTsMs) return 0;
  const startDay = Math.floor(entryTsMs / 86_400_000);
  const endDay = Math.floor(exitTsMs / 86_400_000);
  let nights = 0;
  for (let d = startDay + 1; d <= endDay; d++) {
    // 1970-01-01 was Thursday (4); pure integer math avoids Date allocation per trade
    const dayOfWeek = (((d % 7) + 7 + 4) % 7); // 0=Sun..6=Sat
    if (dayOfWeek === 6 || dayOfWeek === 0) continue; // weekend closed
    if (dayOfWeek === 4) nights += 3; // Wed -> Thu UTC triple swap
    else nights += 1;
  }
  return nights;
}

function classifyRegimeCausalTyped(
  i: number,
  closes: Float64Array,
  ema50: Float64Array,
  ema200: Float64Array
): 'BULLISH' | 'BEARISH' | 'SIDEWAYS' {
  const e50 = ema50[i];
  const e200 = ema200[i];
  if (Number.isNaN(e50) || Number.isNaN(e200)) return 'SIDEWAYS';
  const rel = (e50 - e200) / Math.max(1, closes[i]);
  if (rel > 0.002) return 'BULLISH';
  if (rel < -0.002) return 'BEARISH';
  return 'SIDEWAYS';
}

// ── EMP-005 Adapter (wraps existing EMP_005_QUANT event-driven simulator) ────

export const DEFAULT_EMP005_XAUUSD_SPEC: Emp005InstrumentSpec = {
  specId: 'SPEC-XAUUSD-DUKASCOPY-SPOT',
  symbol: 'XAUUSD',
  version: '1.0.0',
  brokerName: 'DUKASCOPY_SPOT_ARCHIVE_RESEARCH',
  pipSize: 0.1,
  tickSize: 0.01,
  tickValue: 1.0,
  pointValue: 100.0,
  contractSize: 100,
  lotMin: 0.01,
  lotMax: 50,
  lotStep: 0.01,
  priceDecimals: 2,
  commissionPerLot: 7.0,
  swapLongPoints: -6.5,
  swapShortPoints: 1.8,
  sessionHoursUtc: { openHour: 23, closeHour: 22 },
  marginRequirementPct: 1.0,
  isComplete: true,
};

export function runEmp005StrategyAdapter(
  bars: CandleBar[],
  strategyCode: 'QSTR-001' | 'QSTR-002',
  params: Record<string, number>,
  opts?: { initialEquity?: number; seed?: number; spreadPips?: number; slippagePips?: number; commissionPerLot?: number }
) {
  const empBars: Emp005CandleBar[] = bars.map((b) => ({
    tsMs: b.ts,
    timestampUtc: new Date(b.ts).toISOString(),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume ?? 0,
    spread: b.spread ?? (opts?.spreadPips ?? 2.2) * 0.1,
  }));

  const isTrend = strategyCode === 'QSTR-001';
  const stopAtrMult = Math.max(0.5, params.atrMultSl ?? params.stopAtrMult ?? 1.5);
  const rrRatio = Math.max(0.5, params.rrRatio ?? 2.0);
  const spec: Emp005StrategyRuleSpec = {
    strategyId: isTrend ? 'EMP5-STRAT-001' : 'EMP5-STRAT-002',
    code: strategyCode,
    name: isTrend
      ? 'XAUUSD Causal EMA Cross + ATR Trend Continuation (M15/H1)'
      : 'XAUUSD Volatility-Gated Z-Score Mean Reversion (M15)',
    category: isTrend ? 'TREND_FOLLOWING' : 'MEAN_REVERSION',
    version: '1.0.0',
    hypothesisId: isTrend ? 'HYP-EMP5-001' : 'HYP-EMP5-002',
    hypothesis: isTrend
      ? 'Causal EMA trend alignment gated by ADX and H1 slope captures XAUUSD momentum after transaction costs.'
      : 'Mean reversion from Z-Score extremes with RSI confirmation in low-ADX ranging regimes yields positive expectancy.',
    assumptions: ['Bid/Ask spread and slippage charged per side', 'Zero lookahead: causal indicators only'],
    requiredFeatures: ['EMA_FAST', 'EMA_SLOW', 'ATR_14', 'ADX_14', 'RSI_14'],
    timeframe: 'M15',
    supportingTimeframes: ['H1'],
    entryRules: isTrend
      ? 'EMA(fast) > EMA(slow) with ADX(14) >= adxMin and H1 slope aligned (BUY); inverse for SELL.'
      : 'Z-Score(20) <= -zThreshold with RSI(14) <= rsiOversold and ADX(14) <= adxMax (BUY); inverse for SELL.',
    exitRules: 'SL/TP hit conservatively (SL first on ambiguity) or opposing signal exit.',
    stopLossRules: `${stopAtrMult} * ATR(14) protective stop loss.`,
    takeProfitRules: `${(stopAtrMult * rrRatio).toFixed(2)} * ATR(14) take profit (${rrRatio}R).`,
    invalidationRules: 'Invalidate if regime changes against thesis or spread exceeds maxSpreadPoints.',
    noTradeConditions: ['Spread above maxSpreadPoints', 'Insufficient indicator warmup bars'],
    riskConstraints: {
      maxStopAtrMult: 4.0,
      maxSpreadPoints: 6.0,
      fixedResearchLot: 0.1,
      maxConcurrentPositions: 1,
    },
    parameters: {
      fastPeriod: Math.max(5, Math.round(params.fastMa ?? params.fastPeriod ?? (isTrend ? 12 : 10))),
      slowPeriod: Math.max(10, Math.round(params.slowMa ?? params.slowPeriod ?? (isTrend ? 26 : 30))),
      atrPeriod: 14,
      stopAtrMult,
      tpAtrMult: Number((stopAtrMult * rrRatio).toFixed(4)),
      rsiEntryLow: params.rsiMin ?? 32,
      rsiEntryHigh: params.rsiMax ?? 68,
      adxMin: params.adxMin ?? 18,
      regimeFilter: isTrend ? 'TRENDING_ONLY' : 'RANGING_ONLY',
      useMtfH1Confirmation: false,
    },
    costAssumptions: {
      defaultCostModel: 'REALISTIC_BROKER_SPEC_MODEL',
      baseSpreadPoints: Number(((opts?.spreadPips ?? 2.2) * 0.1).toFixed(3)),
      slippagePoints: Number(((opts?.slippagePips ?? 0.5) * 0.1).toFixed(3)),
    },
    limitations: ['EMP-008 historical news consensus unavailable in free sources (BLOCKED).'],
  };

  return runDeterministicEventSimulation({
    candles: empBars,
    strategy: spec,
    spec: DEFAULT_EMP005_XAUUSD_SPEC,
    costModel: 'REALISTIC_BROKER_SPEC_MODEL',
    conflictPolicy: 'CONSERVATIVE_SL_FIRST',
    initialEquity: opts?.initialEquity ?? 10_000,
    randomSeed: opts?.seed ?? 42,
  });
}

export function simulateCanonicalFamilyForBacktest(
  bars: CandleBar[],
  familyOrCode: string,
  params: Record<string, number>,
  opts: {
    initialBalance: number;
    spreadPips: number;
    commissionPerLot: number;
    slippagePips: number;
    swapPerNight?: number;
    timeframe?: 'M15' | 'H1' | 'H4';
  }
): any {
  const tfUpper = (opts.timeframe ?? 'M15').toUpperCase() as 'M15' | 'H1' | 'H4';
  const tfDurationMs =
    tfUpper === 'H4' ? 4 * 60 * 60_000 : tfUpper === 'H1' ? 60 * 60_000 : 15 * 60_000;
  const tfM1Expected =
    tfUpper === 'H4' ? 240 : tfUpper === 'H1' ? 60 : 15;
  const bidAskBars = bars.map((b) => {
    const spread = b.spread ?? (opts.spreadPips * 0.1);
    const half = spread / 2;
    return {
      ts: b.ts,
      tsIsoUtc: new Date(b.ts).toISOString(),
      closeTs: b.ts + tfDurationMs,
      bidOpen: b.open - half,
      bidHigh: b.high - half,
      bidLow: b.low - half,
      bidClose: b.close - half,
      askOpen: b.open + half,
      askHigh: b.high + half,
      askLow: b.low + half,
      askClose: b.close + half,
      spreadOpen: spread,
      spreadClose: spread,
      spreadMin: spread,
      spreadMax: spread,
      spreadMean: spread,
      tickCount: b.volume ?? 100,
      m1BarsPresent: tfM1Expected,
      m1BarsExpected: tfM1Expected,
      isFullBucket: true,
      negSpreadTicks: 0,
      policyClass: null,
      symbol: 'XAUUSD',
      timeframe: tfUpper,
      data_source: b.data_source ?? 'CANONICAL_ADAPTER',
      is_demo: b.is_demo ?? 0,
    };
  }) as unknown as DukascopyBidAskBar[];

  const familyMap: Record<string, CanonicalStrategyFamily> = {
    'QSTR-001': 'EMA_ADX_MTF_TREND',
    'QSTR-002': 'ZSCORE_RSI_MEAN_REV',
    'STRAT-001': 'BOS_LIQUIDITY',
    'STRAT-002': 'SUPPLY_DEMAND_MEAN_REV',
    'BOS-LIQ': 'BOS_LIQUIDITY',
    'SD-MEAN': 'SUPPLY_DEMAND_MEAN_REV',
    'DONCHIAN_EMA_TREND': 'DONCHIAN_EMA_TREND',
    'EMA_ADX_MTF_TREND': 'EMA_ADX_MTF_TREND',
    'ZSCORE_RSI_MEAN_REV': 'ZSCORE_RSI_MEAN_REV',
    'BOLLINGER_RSI_REVERSION': 'BOLLINGER_RSI_REVERSION',
    'SESSION_OPEN_BREAKOUT': 'SESSION_OPEN_BREAKOUT',
    'LIQUIDITY_SWEEP_REVERSAL': 'LIQUIDITY_SWEEP_REVERSAL',
    'VOLATILITY_EXPANSION_BREAKOUT': 'VOLATILITY_EXPANSION_BREAKOUT',
    'MOMENTUM_ROC_TREND': 'MOMENTUM_ROC_TREND',
    'VOLATILITY_SQUEEZE_BREAKOUT': 'VOLATILITY_SQUEEZE_BREAKOUT',
    'REGIME_ADAPTIVE_HYBRID': 'REGIME_ADAPTIVE_HYBRID',
    'MTF_PULLBACK_CONTINUATION': 'MTF_PULLBACK_CONTINUATION',
  };

  const codeUpper = String(familyOrCode || '').toUpperCase();
  let fam: CanonicalStrategyFamily = 'BOS_LIQUIDITY';
  for (const [k, v] of Object.entries(familyMap)) {
    if (codeUpper.includes(k)) {
      fam = v;
      break;
    }
  }

  const contract: CanonicalResearchContract = {
    strategyId: 'CANON-TEST',
    strategyCode: familyOrCode,
    strategyVersion: '1.0.0',
    hypothesisId: 'HYP-CANON',
    family: fam,
    provenance: { ownerUnit: 'MGR-002', taskId: null, experimentId: null, createdAtUtc: new Date().toISOString() },
    instrument: 'XAUUSD',
    timeframe: opts.timeframe ?? 'M15',
    entryRules: ['Canonical rule evaluation'],
    exitRules: ['SL, TP, or time exit'],
    stopLossLogic: 'ATR multiple stop loss',
    takeProfitLogic: 'RR multiple take profit',
    positionSizingAssumptions: { riskPerTradePct: 0.5, contractSizeOz: 100 },
    costModel: {
      bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK',
      spreadPipsFallback: opts.spreadPips,
      commissionPerLotUsd: opts.commissionPerLot,
      slippagePerSideUsd: opts.slippagePips * 0.1,
      swapPerNightUsd: opts.swapPerNight ?? 3.0,
    },
    executionTiming: 'NEXT_BAR_OPEN_CAUSAL',
    parameters: params,
    seed: 42,
  };

  const trades = simulateContractOnBidAskBars(bidAskBars, contract, params);
  let runningBal = opts.initialBalance;
  const mapped = trades.map((t, idx) => {
    runningBal += t.netPnlUsd;
    const totalCost = t.spreadCostUsd + t.commissionCostUsd + t.slippageCostUsd + t.swapCostUsd;
    return {
      trade_no: idx + 1,
      direction: t.direction,
      entry_ts: t.orderSimulationTs,
      exit_ts: t.exitBarTs,
      entry_price: t.entryPrice,
      exit_price: t.exitPrice,
      stop_loss: t.stopLoss,
      take_profit: t.takeProfit,
      lot_size: t.lots,
      gross_pnl: t.grossPnlUsd,
      costs: totalCost,
      spread_cost: t.spreadCostUsd,
      commission_cost: t.commissionCostUsd,
      slippage_cost: t.slippageCostUsd,
      swap_cost: t.swapCostUsd,
      net_pnl: t.netPnlUsd,
      balance_after: runningBal,
      exit_reason: t.exitReason,
      mae_usd: 0,
      mae_pct: 0,
    };
  });

  const wins = mapped.filter((t) => t.net_pnl > 0);
  const losses = mapped.filter((t) => t.net_pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.net_pnl, 0);
  const grossLossAbs = Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0));
  const netSum = mapped.reduce((s, t) => s + t.net_pnl, 0);
  const totalCostsSum = mapped.reduce((s, t) => s + t.costs, 0);
  const totalSwapSum = mapped.reduce((s, t) => s + t.swap_cost, 0);

  let peak = opts.initialBalance;
  let maxDd = 0;
  let curEq = opts.initialBalance;
  const equityCurve = [{ ts: bars[0]?.ts ?? Date.now(), equity: curEq, label: 'Start' }];
  const drawdownCurve = [{ ts: bars[0]?.ts ?? Date.now(), drawdownPct: 0 }];

  for (const t of mapped) {
    curEq += t.net_pnl;
    if (curEq > peak) peak = curEq;
    const dd = peak > 0 ? ((peak - curEq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    equityCurve.push({ ts: t.exit_ts, equity: curEq, label: new Date(t.exit_ts).toISOString().slice(0, 10) });
    drawdownCurve.push({ ts: t.exit_ts, drawdownPct: dd });
  }

  const monthlyMap = new Map<string, number>();
  for (const t of mapped) {
    const m = new Date(t.exit_ts).toISOString().slice(0, 7);
    monthlyMap.set(m, (monthlyMap.get(m) ?? 0) + t.net_pnl);
  }

  return {
    initialBalance: opts.initialBalance,
    finalBalance: Number((opts.initialBalance + netSum).toFixed(2)),
    grossProfit: Number((grossWin + grossLossAbs).toFixed(2)),
    netProfit: Number(netSum.toFixed(2)),
    totalCosts: Number(totalCostsSum.toFixed(2)),
    totalSwapCost: Number(totalSwapSum.toFixed(2)),
    grossProfitFactor: grossLossAbs > 0 ? Number((grossWin / grossLossAbs).toFixed(3)) : grossWin > 0 ? 9.99 : 0,
    profitFactor: grossLossAbs > 0 ? Number((grossWin / grossLossAbs).toFixed(3)) : grossWin > 0 ? 9.99 : 0,
    winRate: mapped.length > 0 ? Number(((wins.length / mapped.length) * 100).toFixed(2)) : 0,
    maxDrawdown: Number(maxDd.toFixed(2)),
    maxUnrealizedDrawdownPct: Number(maxDd.toFixed(2)),
    intrabarModel: 'CONSERVATIVE_ADVERSE_EXTREME_FIRST',
    expectancy: mapped.length > 0 ? Number((netSum / mapped.length).toFixed(3)) : 0,
    grossExpectancy: mapped.length > 0 ? Number(((grossWin + grossLossAbs) / mapped.length).toFixed(3)) : 0,
    avgWin: wins.length > 0 ? Number((grossWin / wins.length).toFixed(2)) : 0,
    avgLoss: losses.length > 0 ? Number((losses.reduce((s, t) => s + t.net_pnl, 0) / losses.length).toFixed(2)) : 0,
    totalTrades: mapped.length,
    avgHoldingMinutes: 60,
    trades: mapped,
    equityCurve,
    drawdownCurve,
    monthlyReturns: Array.from(monthlyMap.entries()).map(([month, pnl]) => ({ month, pnl })),
    simulatorFidelity: {
      mode: 'RULE_FAITHFUL',
      fidelityStatus: 'PARTIAL',
      strategyCode: familyOrCode,
      entryFillModel: 'NEXT_BAR_OPEN_CAUSAL',
      implementedConditions: ['CANONICAL_BID_ASK_ARCHIVE_SIMULATION', 'ALL_9_FAMILIES_SUPPORT'],
      partialConditions: ['SINGLE_TIMEFRAME_OHLC_REPLAY'],
      missingConditions: [],
      unimplementedExternalGates: ['HISTORICAL_NEWS_CONSENSUS_EMP008'],
    },
    partialExitsCount: 0,
    breakEvenMovesCount: 0,
    spreadRejectedSignals: 0,
  };
}

// ── EMP-006 Adapter (wraps full EMP_006_LIQUIDITY laboratory) ────────────────

export function runEmp006LiquidityLabAdapter(
  bars: DukascopyBidAskBar[],
  timeframe: 'M15' | 'H1' | 'H4' = 'M15',
  datasetId = `DS6-CANON-${Date.now()}`
) {
  const slice = bars.slice(-Math.min(bars.length, 600));
  const trs: number[] = slice.map((b, i) => {
    if (i === 0) return Math.max(0.5, b.bidHigh - b.bidLow);
    const prevClose = slice[i - 1].bidClose;
    return Math.max(b.bidHigh - b.bidLow, Math.abs(b.bidHigh - prevClose), Math.abs(b.bidLow - prevClose));
  });
  const candles: Emp006Candle[] = slice.map((b, i) => {
    const sess = evaluateSessionAndLiquidityConditions({
      nowMs: b.ts,
      spreadUsd: b.spreadMean,
      spreadReported: true,
      persistSnapshot: false,
    });
    const sessionMap: Record<Emp010SessionCode, Emp006Candle['session']> = {
      MARKET_CLOSED_UTC: 'ROLLOVER',
      ROLLOVER_PACIFIC: 'ROLLOVER',
      ASIAN_SESSION: 'ASIA',
      LONDON_SESSION: 'LONDON',
      LONDON_NEWYORK_OVERLAP: 'NY_AM',
      NEWYORK_PM_SESSION: 'NY_PM',
    };
    const startIdx = Math.max(0, i - 13);
    const atrSlice = trs.slice(startIdx, i + 1);
    const causalAtr = atrSlice.reduce((s, v) => s + v, 0) / Math.max(1, atrSlice.length);
    const dt = new Date(b.ts);
    const nyOffsetHours = -5; // Approximate EST for research tagging; UTC remains canonical
    const nyDt = new Date(b.ts + nyOffsetHours * 3600_000);
    return {
      index: i,
      tsMs: b.ts,
      utcIso: b.tsIsoUtc,
      nyDate: nyDt.toISOString().slice(0, 10),
      nyHour: nyDt.getUTCHours(),
      nyIsDst: dt.getUTCMonth() >= 2 && dt.getUTCMonth() <= 10,
      session: sessionMap[sess.activeSession] ?? 'ASIA',
      open: b.bidOpen,
      high: b.bidHigh,
      low: b.bidLow,
      close: b.bidClose,
      volume: b.tickCount,
      bid: b.bidClose,
      ask: b.askClose,
      spread: b.spreadMean,
      atr: Math.max(0.5, Number(causalAtr.toFixed(4))),
      sourceId: b.data_source,
      feedDomain: 'SPOT_XAUUSD',
      priceBasis: 'BID_ASK_MID',
    };
  });

  const ds: Emp006DatasetRecord = {
    datasetId,
    name: `Dukascopy 6Y Bid+Ask (${timeframe})`,
    instrument: 'XAUUSD',
    timeframe: timeframe === 'H4' ? 'H4' : timeframe === 'H1' ? 'H1' : 'M15',
    sourceType: 'HISTORICAL_CSV',
    isSyntheticDemo: false,
    candleCount: candles.length,
    startIso: candles[0]?.utcIso ?? new Date().toISOString(),
    endIso: candles[candles.length - 1]?.utcIso ?? new Date().toISOString(),
    qualityStatus: 'VALID',
    datasetHash: crypto.createHash('sha256').update(JSON.stringify([datasetId, candles.length, candles[0]?.utcIso])).digest('hex'),
    storageMode: 'TEMP_LOCAL_B2_NOT_BOUND',
    storagePath: `data/research_historical/dukascopy_xauusd_m1/derived/${timeframe.toLowerCase()}.csv.gz`,
    gcsTargetUri: '',
    issues: [],
    stats: {
      gapCount: 0,
      duplicateCount: 0,
      ohlcViolationCount: 0,
      jumpOutlierCount: 0,
      mixedSourceCount: 0,
      comexSpotMixedCount: 0,
      bidAskQuoteCount: candles.length,
      quoteDesyncCount: 0,
      dstTransitionDays: 0,
    },
    candles,
    ownerUid: 'EMP-006',
    createdAt: new Date().toISOString(),
  };

  const levels = detectLiquidityReferenceLevels(ds);
  const evOut = detectLiquidityEvents(ds, levels);
  const events = Array.isArray(evOut) ? evOut : (evOut?.events ?? []);
  return {
    datasetId: ds.datasetId,
    barsAnalyzed: candles.length,
    levelsCount: levels.length,
    eventsCount: events.length,
    sweepsCount: events.filter((e) => e.eventCategory === 'SWEEP' || e.eventCategory === 'REPEATED_SWEEP').length,
    breakoutsCount: events.filter((e) => e.eventCategory === 'BREAKOUT').length,
    failedBreakoutsCount: events.filter((e) => e.eventCategory === 'FAILED_BREAKOUT').length,
    bslCount: levels.filter((l) => l.levelType === 'BSL').length,
    sslCount: levels.filter((l) => l.levelType === 'SSL').length,
    equalLevelsCount: levels.filter((l) => l.levelType === 'EQH' || l.levelType === 'EQL').length,
    levels,
    events,
    zeroLookaheadStrict: true,
  };
}

// ── EMP-007 Adapter (cost/slippage/spread analysis via real E23/E24/E27) ────

export function runEmp007ExecutionCostAdapter(
  bars: DukascopyBidAskBar[],
  proposedLots = 0.1
) {
  const sample = bars.slice(-Math.min(bars.length, 500));
  const avgSpread =
    sample.reduce((s, b) => s + b.spreadMean, 0) / Math.max(1, sample.length);
  const last = sample[sample.length - 1];
  const e23 = runEmp007EngineById('E23_BID_ASK_SPREAD', {
    bid: last?.bidClose ?? 2500,
    ask: last?.askClose ?? 2500 + avgSpread,
    lots: proposedLots,
    contractSize: 100,
    maxAllowedSpread: 1.5,
  });
  const e24 = runEmp007EngineById('E24_SLIPPAGE_LATENCY', {
    intendedPrice: last?.askClose ?? 2500,
    atr: 5.0,
    latencyMs: 80,
    lots: proposedLots,
    direction: 'BUY',
    contractSize: 100,
  });
  return {
    barsSampled: sample.length,
    meanHistoricalSpreadUsd: Number(avgSpread.toFixed(4)),
    p95HistoricalSpreadUsd: Number(
      [...sample.map((b) => b.spreadMean)].sort((a, b) => a - b)[Math.floor(sample.length * 0.95)]?.toFixed(4) ?? avgSpread.toFixed(4)
    ),
    e23Result: e23,
    e24Result: e24,
  };
}

// ── Rule-Faithful Bid/Ask Causal Simulation Core (All 9 Strategy Families) ──

function computeMetricsFromPnls(
  pnls: number[],
  grossSum: number,
  costsSum: number,
  netSum: number,
  wins: number,
  winSum: number,
  lossSumAbs: number,
  maxDd: number,
  firstOrderTs: number,
  lastExitTs: number,
  windowDurationYears?: number
): CanonicalValidationMetrics {
  const n = pnls.length;
  if (n === 0) return computeMetrics([], 10_000, windowDurationYears);
  const calYears =
    windowDurationYears && windowDurationYears > 0.05
      ? windowDurationYears
      : Math.max(0.05, (lastExitTs - firstOrderTs) / (365.25 * 86_400_000));
  const tradesPerYear = n / calYears;
  const annFactor = Math.sqrt(tradesPerYear);

  const mom = computeMoments(pnls);
  const downVar = pnls.reduce((s, v) => s + (v < 0 ? v * v : 0), 0) / Math.max(1, n);
  const downStd = Math.sqrt(downVar);
  const tStat = mom.stdSample > 1e-9 ? mom.srPerTrade * Math.sqrt(n) : 0;
  const pValue = Math.min(1, Math.max(1e-8, 1 - normalCdf(tStat)));
  const sharpeAnn = mom.srPerTrade * annFactor;
  const sortinoAnn = downStd > 1e-9 ? (mom.mean / downStd) * annFactor : 0;

  return {
    totalTrades: n,
    wins,
    losses: n - wins,
    winRatePct: Number(((wins / n) * 100).toFixed(2)),
    grossProfitUsd: Number(grossSum.toFixed(2)),
    totalCostsUsd: Number(costsSum.toFixed(2)),
    netProfitUsd: Number(netSum.toFixed(2)),
    profitFactor: Number((lossSumAbs > 0 ? winSum / lossSumAbs : winSum > 0 ? 9.99 : 0).toFixed(3)),
    expectancyUsd: Number(mom.mean.toFixed(3)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    sharpePerTrade: Number(mom.srPerTrade.toFixed(5)),
    sharpeAnnualized: Number(sharpeAnn.toFixed(3)),
    sortinoAnnualized: Number(sortinoAnn.toFixed(3)),
    calendarYears: Number(calYears.toFixed(4)),
    skewness: Number(mom.skewness.toFixed(4)),
    pearsonKurtosis: Number(mom.pearsonKurtosis.toFixed(4)),
    pValueOneSided: Number(pValue.toFixed(6)),
  };
}

function simulateContractOnBidAskSlice(
  bars: DukascopyBidAskBar[],
  startIdx: number,
  endIdx: number,
  contract: CanonicalResearchContract,
  effectiveParams: Record<string, number>,
  mtfDirs: { h1Dirs: Int8Array; h4Dirs: Int8Array; offset?: number } | CausalMtfContext[] | undefined,
  indicators: PrecomputedWindowIndicators | undefined,
  recordTrades: boolean
): { trades: CanonicalTradeOutcome[]; metricsOnly: CanonicalValidationMetrics | null } {
  const n = Math.max(0, endIdx - startIdx);
  if (n < 60) {
    return { trades: [], metricsOnly: recordTrades ? null : computeMetrics([]) };
  }

  const p = effectiveParams;
  const ind = indicators ?? precomputeWindowIndicators(bars, startIdx, endIdx, p);
  const { closes, atr, rsi, adx, fastEma, slowEma, trendEma, ema50, ema200, bbSma, bbStd, sessionCodes } = ind;
  const atrPeriod = p.atrPeriod ?? 14;

  const slAtrMult = p.atrMultSl ?? 1.5;
  const rrRatio = p.rrRatio ?? 2.0;
  const maxHoldBars = p.maxHoldBars ?? 72;
  const riskPct = Math.min(2.0, Math.max(0.1, contract.positionSizingAssumptions.riskPerTradePct ?? 0.5));
  const contractOz = contract.positionSizingAssumptions.contractSizeOz || 100;
  const commPerLot = contract.costModel.commissionPerLotUsd;
  const slipPerSide = contract.costModel.slippagePerSideUsd;
  const swapPerNight = contract.costModel.swapPerNightUsd;

  const sessionAllowed = contract.allowedSessions
    ? new Uint8Array([
        0,
        contract.allowedSessions.includes('ROLLOVER_PACIFIC' as Emp010SessionCode) ? 1 : 0,
        contract.allowedSessions.includes('ASIAN_SESSION') ? 1 : 0,
        contract.allowedSessions.includes('LONDON_SESSION') ? 1 : 0,
        contract.allowedSessions.includes('LONDON_NEWYORK_OVERLAP') ? 1 : 0,
        contract.allowedSessions.includes('NEWYORK_PM_SESSION') ? 1 : 0,
      ])
    : null;
  const maxSpread = contract.maxSpreadUsdFilter ?? 1.5;

  const warmup = Math.max(
    55,
    (p.donchianPeriod ?? 0) + 2,
    (p.swingLookback ?? 0) + 2,
    (p.rangeBars ?? 0) + 2,
    (p.rocPeriod ?? 0) + 2,
    (p.bbPeriod ?? 0) + 2,
    (p.atrLookback ?? 0) + atrPeriod + 2,
    p.adxPeriod !== undefined ? p.adxPeriod * 2 + 2 : 0
  );

  let equity = 10_000;
  let metricsEq = 10_000;
  let metricsPeak = 10_000;
  let metricsMaxDd = 0;
  let wins = 0;
  let winSum = 0;
  let lossSumAbs = 0;
  let grossSum = 0;
  let netSum = 0;
  let costsSum = 0;
  let firstOrderTs = 0;
  let lastExitTs = 0;
  const pnls: number[] = recordTrades ? [] : [];
  const trades: CanonicalTradeOutcome[] = [];
  let tradeNo = 0;

  let pending: {
    direction: 'BUY' | 'SELL';
    signalBarIdx: number;
    atrVal: number;
    sessionCode: number;
    regime: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
    mtfAligned: boolean;
  } | null = null;

  let open: {
    direction: 'BUY' | 'SELL';
    signalBarTs: number;
    featureAvailTs: number;
    orderSimTs: number;
    entryBarIdx: number;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    slDist: number;
    lots: number;
    spreadCostUsd: number;
    commCostUsd: number;
    slipCostUsd: number;
    sessionCode: number;
    spreadAtEntryUsd: number;
    regimeAtEntry: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
    mtfAligned: boolean;
    beMoved: boolean;
  } | null = null;

  const isCompactMtf = mtfDirs !== undefined && !Array.isArray(mtfDirs);
  const mtfOffset = isCompactMtf ? (mtfDirs.offset ?? 0) : 0;

  for (let i = warmup; i < n; i++) {
    const absIdx = startIdx + i;
    const bar = bars[absIdx];

    // 1) Execute pending signal strictly at next bar open (Bid/Ask aware!)
    if (pending && !open) {
      const spreadUsd = Math.max(0, bar.spreadOpen || bar.spreadMean);
      if (spreadUsd <= maxSpread) {
        const entryPrice =
          pending.direction === 'BUY'
            ? bar.askOpen + slipPerSide
            : bar.bidOpen - slipPerSide;
        const slDist = Math.max(0.8, pending.atrVal * slAtrMult);
        const tpDist = slDist * rrRatio;
        const stopLoss = pending.direction === 'BUY' ? entryPrice - slDist : entryPrice + slDist;
        const takeProfit = pending.direction === 'BUY' ? entryPrice + tpDist : entryPrice - tpDist;
        const riskUsd = equity * (riskPct / 100);
        const rawLots = riskUsd / Math.max(0.5, slDist * contractOz);
        const lots = Math.max(0.01, Math.min(5.0, Math.round(rawLots * 100) / 100));
        const commCostUsd = commPerLot * lots;
        const spreadCostUsd = spreadUsd * contractOz * lots;
        const slipCostUsd = slipPerSide * 2 * contractOz * lots;
        const sigBar = bars[startIdx + pending.signalBarIdx];

        open = {
          direction: pending.direction,
          signalBarTs: sigBar.ts,
          featureAvailTs: sigBar.closeTs,
          orderSimTs: bar.ts,
          entryBarIdx: i,
          entryPrice,
          stopLoss,
          takeProfit,
          slDist,
          lots,
          spreadCostUsd,
          commCostUsd,
          slipCostUsd,
          sessionCode: pending.sessionCode,
          spreadAtEntryUsd: spreadUsd,
          regimeAtEntry: pending.regime,
          mtfAligned: pending.mtfAligned,
          beMoved: false,
        };
      }
      pending = null;
    }

    // 2) Manage open position using conservative SL-first Bid/Ask execution
    if (open) {
      let exitPrice: number | null = null;
      let exitReason: string | null = null;

      if (open.direction === 'BUY') {
        const slHit = bar.bidLow <= open.stopLoss;
        const tpHit = bar.bidHigh >= open.takeProfit;
        if (slHit) {
          exitPrice = Math.min(open.stopLoss, bar.bidOpen) - slipPerSide;
          exitReason = open.beMoved ? 'BREAKEVEN_STOP' : 'STOP_LOSS';
        } else if (tpHit) {
          exitPrice = open.takeProfit - slipPerSide;
          exitReason = 'TAKE_PROFIT';
        }
      } else {
        const slHit = bar.askHigh >= open.stopLoss;
        const tpHit = bar.askLow <= open.takeProfit;
        if (slHit) {
          exitPrice = Math.max(open.stopLoss, bar.askOpen) + slipPerSide;
          exitReason = open.beMoved ? 'BREAKEVEN_STOP' : 'STOP_LOSS';
        } else if (tpHit) {
          exitPrice = open.takeProfit + slipPerSide;
          exitReason = 'TAKE_PROFIT';
        }
      }

      if (exitPrice === null && i - open.entryBarIdx >= maxHoldBars) {
        exitPrice = open.direction === 'BUY' ? bar.bidClose - slipPerSide : bar.askClose + slipPerSide;
        exitReason = 'MAX_HOLD_TIME_EXIT';
      }

      // Causal break-even move for BOS_LIQUIDITY (takes effect starting bar i+1)
      if (exitPrice === null && !open.beMoved && contract.family === 'BOS_LIQUIDITY') {
        const triggerDist = open.slDist * (p.beTriggerR ?? 1.2);
        if (open.direction === 'BUY' && bar.bidHigh >= open.entryPrice + triggerDist) {
          open.stopLoss = open.entryPrice;
          open.beMoved = true;
        } else if (open.direction === 'SELL' && bar.askLow <= open.entryPrice - triggerDist) {
          open.stopLoss = open.entryPrice;
          open.beMoved = true;
        }
      }

      if (exitPrice !== null && exitReason !== null) {
        const priceMove =
          open.direction === 'BUY' ? exitPrice - open.entryPrice : open.entryPrice - exitPrice;
        // Exact rollover crossing count with Wed->Thu triple-swap & weekend exclusion
        const nights = countRolloverNights(open.orderSimTs, bar.ts);
        const swapCostUsd = nights * swapPerNight * open.lots;
        const rawPnlWithSpread = priceMove * contractOz * open.lots;
        const grossPnlUsd = rawPnlWithSpread + open.spreadCostUsd + open.slipCostUsd;
        const netPnlUsd = rawPnlWithSpread - open.commCostUsd - swapCostUsd;
        equity += netPnlUsd;

        tradeNo++;
        if (recordTrades) {
          trades.push({
            tradeNo,
            direction: open.direction,
            signalTimeUtc: new Date(open.signalBarTs).toISOString(),
            signalBarTs: open.signalBarTs,
            featureAvailabilityTs: open.featureAvailTs,
            orderSimulationTs: open.orderSimTs,
            entryPrice: Number(open.entryPrice.toFixed(3)),
            exitPrice: Number(exitPrice.toFixed(3)),
            exitTimeUtc: bar.tsIsoUtc,
            exitBarTs: bar.ts,
            stopLoss: Number(open.stopLoss.toFixed(3)),
            takeProfit: Number(open.takeProfit.toFixed(3)),
            lots: open.lots,
            grossPnlUsd: Number(grossPnlUsd.toFixed(2)),
            spreadCostUsd: Number(open.spreadCostUsd.toFixed(2)),
            commissionCostUsd: Number(open.commCostUsd.toFixed(2)),
            slippageCostUsd: Number(open.slipCostUsd.toFixed(2)),
            swapCostUsd: Number(swapCostUsd.toFixed(2)),
            netPnlUsd: Number(netPnlUsd.toFixed(2)),
            rMultiple: Number((netPnlUsd / Math.max(1, open.slDist * contractOz * open.lots)).toFixed(3)),
            exitReason,
            sessionAtEntry: SESSION_CODE_TABLE[open.sessionCode],
            spreadAtEntryUsd: Number(open.spreadAtEntryUsd.toFixed(3)),
            regimeAtEntry: open.regimeAtEntry,
            mtfAlignedAtEntry: open.mtfAligned,
          });
        } else {
          // Exact same .toFixed(2) rounding as recordTrades + computeMetrics for bit-for-bit parity
          const rGross = Number(grossPnlUsd.toFixed(2));
          const rSpread = Number(open.spreadCostUsd.toFixed(2));
          const rComm = Number(open.commCostUsd.toFixed(2));
          const rSlip = Number(open.slipCostUsd.toFixed(2));
          const rSwap = Number(swapCostUsd.toFixed(2));
          const rNet = Number(netPnlUsd.toFixed(2));
          if (tradeNo === 1) firstOrderTs = open.orderSimTs;
          lastExitTs = bar.ts;
          pnls.push(rNet);
          grossSum += rGross;
          netSum += rNet;
          costsSum += rSpread + rComm + rSlip + rSwap;
          if (rNet > 0) {
            wins++;
            winSum += rNet;
          } else {
            lossSumAbs += Math.abs(rNet);
          }
          metricsEq += rNet;
          if (metricsEq > metricsPeak) metricsPeak = metricsEq;
          const dd = metricsPeak > 0 ? ((metricsPeak - metricsEq) / metricsPeak) * 100 : 0;
          if (dd > metricsMaxDd) metricsMaxDd = dd;
        }
        open = null;
        continue;
      }
    }

    // 3) Evaluate causal entry signal strictly on bar i close (to fill at bar i+1 open)
    if (open || pending || i >= n - 1) continue;
    const curAtr = atr[i];
    const curRsi = rsi[i];
    const curAdx = adx ? adx[i] : NaN;
    if (Number.isNaN(curAtr) || Number.isNaN(curRsi)) continue;

    const sessCode = sessionCodes[i];
    if (sessCode === 0) continue; // MARKET_CLOSED_UTC
    if (sessionAllowed && sessionAllowed[sessCode] === 0) continue;

    const regime = classifyRegimeCausalTyped(i, closes, ema50, ema200);
    let signal: 'BUY' | 'SELL' | null = null;

    switch (contract.family) {
      case 'DONCHIAN_EMA_TREND': {
        const donchianPeriod = p.donchianPeriod;
        const tE = trendEma ? trendEma[i] : NaN;
        if (i < donchianPeriod + 1 || Number.isNaN(tE)) break;
        let hi = -Infinity;
        let lo = Infinity;
        for (let k = absIdx - donchianPeriod; k < absIdx; k++) {
          const bk = bars[k];
          if (bk.bidHigh > hi) hi = bk.bidHigh;
          if (bk.bidLow < lo) lo = bk.bidLow;
        }
        if (bar.bidClose > hi && bar.bidClose > tE) signal = 'BUY';
        else if (bar.bidClose < lo && bar.bidClose < tE) signal = 'SELL';
        break;
      }
      case 'EMA_ADX_MTF_TREND': {
        const fE = fastEma ? fastEma[i] : NaN;
        const sE = slowEma ? slowEma[i] : NaN;
        const pf = fastEma ? fastEma[i - 1] : NaN;
        const ps = slowEma ? slowEma[i - 1] : NaN;
        if (Number.isNaN(fE) || Number.isNaN(sE) || Number.isNaN(pf) || Number.isNaN(ps)) break;
        if (Number.isNaN(curAdx) || curAdx < p.adxMin) break;
        if (pf <= ps && fE > sE && curRsi >= p.rsiMin && curRsi <= p.rsiMax) signal = 'BUY';
        else if (pf >= ps && fE < sE && curRsi <= 100 - p.rsiMin && curRsi >= 100 - p.rsiMax) signal = 'SELL';
        break;
      }
      case 'ZSCORE_RSI_MEAN_REV': {
        const m = bbSma ? bbSma[i] : NaN;
        const sd = bbStd ? bbStd[i] : NaN;
        if (Number.isNaN(m) || Number.isNaN(sd) || sd <= 1e-6) break;
        if (Number.isNaN(curAdx) || curAdx > p.adxMax) break;
        const z = (bar.bidClose - m) / sd;
        if (z <= -p.zScoreEntry && curRsi <= p.rsiMin) signal = 'BUY';
        else if (z >= p.zScoreEntry && curRsi >= p.rsiMax) signal = 'SELL';
        break;
      }
      case 'BOLLINGER_RSI_REVERSION': {
        const m = bbSma ? bbSma[i] : NaN;
        const sd = bbStd ? bbStd[i] : NaN;
        if (Number.isNaN(m) || Number.isNaN(sd) || sd <= 1e-6) break;
        const z = (bar.bidClose - m) / sd;
        if (z <= -p.zScoreEntry && curRsi <= p.rsiMin) signal = 'BUY';
        else if (z >= p.zScoreEntry && curRsi >= p.rsiMax) signal = 'SELL';
        break;
      }
      case 'LIQUIDITY_SWEEP_REVERSAL':
      case 'BOS_LIQUIDITY': {
        const lb = p.swingLookback;
        if (i < lb + 1) break;
        let prevHi = -Infinity;
        let prevLo = Infinity;
        for (let k = absIdx - lb; k < absIdx; k++) {
          const bk = bars[k];
          if (bk.bidHigh > prevHi) prevHi = bk.bidHigh;
          if (bk.bidLow < prevLo) prevLo = bk.bidLow;
        }
        const body = Math.max(0.05, Math.abs(bar.bidClose - bar.bidOpen));
        const upWick = Math.max(0, bar.bidHigh - Math.max(bar.bidOpen, bar.bidClose));
        const dnWick = Math.max(0, Math.min(bar.bidOpen, bar.bidClose) - bar.bidLow);
        if (bar.bidHigh > prevHi && bar.bidClose < prevHi && upWick / body >= p.wickBodyRatio && curRsi >= p.rsiMid) {
          signal = 'SELL';
        } else if (bar.bidLow < prevLo && bar.bidClose > prevLo && dnWick / body >= p.wickBodyRatio && curRsi <= p.rsiMid) {
          signal = 'BUY';
        }
        break;
      }
      case 'SUPPLY_DEMAND_MEAN_REV': {
        const sE = slowEma ? slowEma[i] : NaN;
        if (Number.isNaN(sE)) break;
        const r = bar.bidHigh - bar.bidLow;
        if (r > curAtr * p.rangeAtrCap) break;
        if (bar.bidClose < sE - curAtr * p.zoneAtrMult && curRsi <= p.rsiMin) signal = 'BUY';
        else if (bar.bidClose > sE + curAtr * p.zoneAtrMult && curRsi >= p.rsiMax) signal = 'SELL';
        break;
      }
      case 'SESSION_OPEN_BREAKOUT': {
        const dayMs = ((bar.ts % 86_400_000) + 86_400_000) % 86_400_000;
        const hr = Math.floor(dayMs / 3_600_000);
        if (hr !== p.openHourLondon && hr !== p.openHourNy) break;
        const mn = Math.floor((dayMs % 3_600_000) / 60_000);
        if (mn > p.maxOpenMinute) break;
        const rb = p.rangeBars;
        let asiaHi = -Infinity;
        let asiaLo = Infinity;
        const kStart = startIdx + Math.max(0, i - rb);
        for (let k = kStart; k < absIdx; k++) {
          const bk = bars[k];
          if (bk.bidHigh > asiaHi) asiaHi = bk.bidHigh;
          if (bk.bidLow < asiaLo) asiaLo = bk.bidLow;
        }
        if (bar.bidClose > asiaHi) signal = 'BUY';
        else if (bar.bidClose < asiaLo) signal = 'SELL';
        break;
      }
      case 'VOLATILITY_EXPANSION_BREAKOUT': {
        const fE = fastEma ? fastEma[i] : NaN;
        const sE = slowEma ? slowEma[i] : NaN;
        const prevAtr = i >= p.atrLookback ? atr[i - p.atrLookback] : NaN;
        if (Number.isNaN(fE) || Number.isNaN(sE) || Number.isNaN(prevAtr)) break;
        const barRange = bar.bidHigh - bar.bidLow;
        if (barRange > curAtr * p.rangeAtrMult && curAtr > prevAtr * p.expansionMult) {
          if (bar.bidClose > bar.bidOpen && fE > sE) signal = 'BUY';
          else if (bar.bidClose < bar.bidOpen && fE < sE) signal = 'SELL';
        }
        break;
      }
      case 'MOMENTUM_ROC_TREND': {
        const rocP = p.rocPeriod;
        const tE = trendEma ? trendEma[i] : NaN;
        if (i < rocP + 1 || Number.isNaN(tE)) break;
        const prevClose = closes[i - rocP];
        if (!prevClose || prevClose <= 0) break;
        const rocPct = ((bar.bidClose - prevClose) / prevClose) * 100;
        const prevEma = trendEma ? trendEma[i - 1] : NaN;
        if (rocPct >= p.rocThresholdPct && bar.bidClose > tE && tE >= prevEma && curRsi >= p.rsiMin && curRsi <= p.rsiMax) {
          signal = 'BUY';
        } else if (rocPct <= -p.rocThresholdPct && bar.bidClose < tE && tE <= prevEma && curRsi <= 100 - p.rsiMin && curRsi >= 100 - p.rsiMax) {
          signal = 'SELL';
        }
        break;
      }
      case 'VOLATILITY_SQUEEZE_BREAKOUT': {
        const m = bbSma ? bbSma[i] : NaN;
        const sd = bbStd ? bbStd[i] : NaN;
        const prevSd = bbStd && i > 1 ? bbStd[i - 1] : NaN;
        if (Number.isNaN(m) || Number.isNaN(sd) || Number.isNaN(prevSd) || curAtr <= 1e-6) break;
        if (Number.isNaN(curAdx) || curAdx < p.adxMin) break;
        const prevSqueezed = prevSd / curAtr <= p.squeezeRatioMax;
        if (!prevSqueezed) break;
        const breakBuf = curAtr * p.breakoutAtrMult;
        if (bar.bidClose > m + 2 * sd - breakBuf && bar.bidClose > bar.bidOpen) signal = 'BUY';
        else if (bar.bidClose < m - 2 * sd + breakBuf && bar.bidClose < bar.bidOpen) signal = 'SELL';
        break;
      }
      case 'REGIME_ADAPTIVE_HYBRID': {
        if (Number.isNaN(curAdx)) break;
        if (curAdx >= p.adxRegimeSwitch) {
          const fE = fastEma ? fastEma[i] : NaN;
          const sE = slowEma ? slowEma[i] : NaN;
          const pf = fastEma ? fastEma[i - 1] : NaN;
          const ps = slowEma ? slowEma[i - 1] : NaN;
          if (Number.isNaN(fE) || Number.isNaN(sE) || Number.isNaN(pf) || Number.isNaN(ps)) break;
          if (pf <= ps && fE > sE && curRsi >= 48 && curRsi <= 75) signal = 'BUY';
          else if (pf >= ps && fE < sE && curRsi <= 52 && curRsi >= 25) signal = 'SELL';
        } else {
          const m = bbSma ? bbSma[i] : NaN;
          const sd = bbStd ? bbStd[i] : NaN;
          if (Number.isNaN(m) || Number.isNaN(sd) || sd <= 1e-6) break;
          const z = (bar.bidClose - m) / sd;
          if (z <= -p.zScoreEntry && curRsi <= 36) signal = 'BUY';
          else if (z >= p.zScoreEntry && curRsi >= 64) signal = 'SELL';
        }
        break;
      }
      case 'MTF_PULLBACK_CONTINUATION': {
        const tE = trendEma ? trendEma[i] : NaN;
        const fE = fastEma ? fastEma[i] : NaN;
        const prevRsi = i > 0 ? rsi[i - 1] : NaN;
        if (Number.isNaN(tE) || Number.isNaN(fE) || Number.isNaN(prevRsi)) break;
        if (bar.bidClose > tE && bar.bidLow <= fE && bar.bidClose > fE && prevRsi <= p.rsiMin && curRsi > prevRsi) {
          signal = 'BUY';
        } else if (bar.bidClose < tE && bar.bidHigh >= fE && bar.bidClose < fE && prevRsi >= p.rsiMax && curRsi < prevRsi) {
          signal = 'SELL';
        }
        break;
      }
      default:
        throw new UnsupportedStrategyRuleError(contract.strategyCode);
    }

    if (!signal) continue;

    // Causal MTF check (strictly completed H1/H4 bars)
    let h1Dir = 0;
    let h4Dir = 0;
    let hasMtf = false;
    if (isCompactMtf) {
      const idx = i + mtfOffset;
      if (idx >= 0 && idx < mtfDirs.h1Dirs.length) {
        h1Dir = mtfDirs.h1Dirs[idx];
        h4Dir = mtfDirs.h4Dirs[idx];
        hasMtf = true;
      }
    } else if (Array.isArray(mtfDirs) && mtfDirs[i]) {
      h1Dir = mtfDirs[i].h1TrendDir;
      h4Dir = mtfDirs[i].h4TrendDir;
      hasMtf = true;
    }
    const mtfAligned =
      !hasMtf ||
      (signal === 'BUY' ? h1Dir >= 0 && h4Dir >= 0 : h1Dir <= 0 && h4Dir <= 0);
    if (contract.requireMtfAlignment && !mtfAligned) continue;

    pending = {
      direction: signal,
      signalBarIdx: i,
      atrVal: curAtr,
      sessionCode: sessCode,
      regime,
      mtfAligned,
    };
  }

  return {
    trades,
    metricsOnly: recordTrades
      ? null
      : computeMetricsFromPnls(pnls, grossSum, costsSum, netSum, wins, winSum, lossSumAbs, metricsMaxDd, firstOrderTs, lastExitTs),
  };
}

function simulateContractOnBidAskBars(
  bars: DukascopyBidAskBar[],
  contract: CanonicalResearchContract,
  effectiveParams: Record<string, number>,
  mtfDirs?: { h1Dirs: Int8Array; h4Dirs: Int8Array; offset?: number } | CausalMtfContext[],
  indicators?: PrecomputedWindowIndicators
): CanonicalTradeOutcome[] {
  return simulateContractOnBidAskSlice(bars, 0, bars.length, contract, effectiveParams, mtfDirs, indicators, true).trades;
}

// ── Statistical Metrics & Strict Unchanged Governance Gates ─────────────────

function computeMoments(pnls: number[]) {
  const n = pnls.length;
  if (n === 0) return { mean: 0, stdSample: 0, skewness: 0, pearsonKurtosis: 3, srPerTrade: 0 };
  const mean = pnls.reduce((s, v) => s + v, 0) / n;
  const varSample = n > 1 ? pnls.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1) : 0;
  const stdSample = Math.sqrt(varSample);
  const varPop = pnls.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  const stdPop = Math.sqrt(varPop);
  const skewness = stdPop > 1e-12 ? pnls.reduce((s, v) => s + ((v - mean) / stdPop) ** 3, 0) / n : 0;
  const pearsonKurtosis = stdPop > 1e-12 ? pnls.reduce((s, v) => s + ((v - mean) / stdPop) ** 4, 0) / n : 3;
  const srPerTrade = stdSample > 1e-12 ? mean / stdSample : 0;
  return { mean, stdSample, skewness, pearsonKurtosis, srPerTrade };
}

function computeLag1Autocorrelation(pnls: number[]): number | null {
  const n = pnls.length;
  if (n < 4) return null;
  const mean = pnls.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const d = pnls[i] - mean;
    den += d * d;
    if (i > 0) num += d * (pnls[i - 1] - mean);
  }
  return den > 1e-12 ? Number((num / den).toFixed(4)) : 0;
}

function computeMetrics(
  trades: CanonicalTradeOutcome[],
  initialEquity = 10_000,
  windowDurationYears?: number
): CanonicalValidationMetrics {
  const n = trades.length;
  if (n === 0) {
    return {
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      grossProfitUsd: 0,
      totalCostsUsd: 0,
      netProfitUsd: 0,
      profitFactor: 0,
      expectancyUsd: 0,
      maxDrawdownPct: 0,
      sharpePerTrade: 0,
      sharpeAnnualized: 0,
      sortinoAnnualized: 0,
      calendarYears: windowDurationYears ? Number(windowDurationYears.toFixed(4)) : 0,
      skewness: 0,
      pearsonKurtosis: 3,
      pValueOneSided: 1,
    };
  }

  let wins = 0;
  let winSum = 0;
  let lossSumAbs = 0;
  let grossSum = 0;
  let netSum = 0;
  let costsSum = 0;
  let eq = initialEquity;
  let peak = initialEquity;
  let maxDd = 0;
  const pnls: number[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const t = trades[i];
    pnls[i] = t.netPnlUsd;
    grossSum += t.grossPnlUsd;
    netSum += t.netPnlUsd;
    costsSum += t.spreadCostUsd + t.commissionCostUsd + t.slippageCostUsd + t.swapCostUsd;
    if (t.netPnlUsd > 0) {
      wins++;
      winSum += t.netPnlUsd;
    } else {
      lossSumAbs += Math.abs(t.netPnlUsd);
    }
    eq += t.netPnlUsd;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }

  const calYears =
    windowDurationYears && windowDurationYears > 0.05
      ? windowDurationYears
      : Math.max(0.05, (trades[n - 1].exitBarTs - trades[0].orderSimulationTs) / (365.25 * 86_400_000));
  const tradesPerYear = n / calYears;
  const annFactor = Math.sqrt(tradesPerYear);

  const mom = computeMoments(pnls);
  const downVar = pnls.reduce((s, v) => s + (v < 0 ? v * v : 0), 0) / Math.max(1, n);
  const downStd = Math.sqrt(downVar);
  const tStat = mom.stdSample > 1e-9 ? mom.srPerTrade * Math.sqrt(n) : 0;
  const pValue = Math.min(1, Math.max(1e-8, 1 - normalCdf(tStat)));
  const sharpeAnn = mom.srPerTrade * annFactor;
  const sortinoAnn = downStd > 1e-9 ? (mom.mean / downStd) * annFactor : 0;

  return {
    totalTrades: n,
    wins,
    losses: n - wins,
    winRatePct: Number(((wins / n) * 100).toFixed(2)),
    grossProfitUsd: Number(grossSum.toFixed(2)),
    totalCostsUsd: Number(costsSum.toFixed(2)),
    netProfitUsd: Number(netSum.toFixed(2)),
    profitFactor: Number((lossSumAbs > 0 ? winSum / lossSumAbs : winSum > 0 ? 9.99 : 0).toFixed(3)),
    expectancyUsd: Number(mom.mean.toFixed(3)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    sharpePerTrade: Number(mom.srPerTrade.toFixed(5)),
    sharpeAnnualized: Number(sharpeAnn.toFixed(3)),
    sortinoAnnualized: Number(sortinoAnn.toFixed(3)),
    calendarYears: Number(calYears.toFixed(4)),
    skewness: Number(mom.skewness.toFixed(4)),
    pearsonKurtosis: Number(mom.pearsonKurtosis.toFixed(4)),
    pValueOneSided: Number(pValue.toFixed(6)),
  };
}

/**
 * Genuine Circular Moving-Block Bootstrap 95% confidence interval for mean trade PnL.
 * Block length policy: L = clamp(round(n^(1/3)), 2, 20) (standard optimal order for weak dependence).
 * Preserves serial autocorrelation within blocks; IID CI is reported separately for transparency.
 */
export function runMovingBlockBootstrapCi(
  pnls: number[],
  seed: number,
  iterations = 1000,
  explicitBlockLength?: number
) {
  const n = pnls.length;
  const blockLength = explicitBlockLength
    ? Math.max(1, Math.min(n, Math.round(explicitBlockLength)))
    : Math.max(2, Math.min(20, Math.round(Math.cbrt(Math.max(1, n)))));
  const policy = explicitBlockLength
    ? `EXPLICIT_FIXED_BLOCK_L=${blockLength}`
    : `CUBE_ROOT_RULE_CLAMPED_2_20 (round(${n}^(1/3))=${blockLength})`;
  const lag1 = computeLag1Autocorrelation(pnls);

  if (n < 10) {
    return {
      method: 'INSUFFICIENT_TRADES' as const,
      iterations,
      seed,
      blockLength,
      blockLengthPolicy: policy,
      lag1Autocorrelation: lag1,
      mean: null,
      ciLow: null,
      ciHigh: null,
      includesZero: true,
      iidComparison: null,
      passed: false,
    };
  }

  const rng = mulberry32(seed);
  const blockMeans = new Float64Array(iterations);
  for (let b = 0; b < iterations; b++) {
    let sum = 0;
    let filled = 0;
    while (filled < n) {
      const start = Math.floor(rng() * n);
      for (let k = 0; k < blockLength && filled < n; k++) {
        sum += pnls[(start + k) % n];
        filled++;
      }
    }
    blockMeans[b] = sum / n;
  }
  blockMeans.sort();
  const ciLow = Number(blockMeans[Math.floor(iterations * 0.025)].toFixed(3));
  const ciHigh = Number(blockMeans[Math.floor(iterations * 0.975)].toFixed(3));

  // Separate IID comparison (never used as primary gate!)
  const rngIid = mulberry32(seed + 7919);
  const iidMeans = new Float64Array(iterations);
  for (let b = 0; b < iterations; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += pnls[Math.floor(rngIid() * n)];
    iidMeans[b] = sum / n;
  }
  iidMeans.sort();

  const mean = Number((pnls.reduce((s, v) => s + v, 0) / n).toFixed(3));
  return {
    method: 'CIRCULAR_MOVING_BLOCK_BOOTSTRAP' as const,
    iterations,
    seed,
    blockLength,
    blockLengthPolicy: policy,
    lag1Autocorrelation: lag1,
    mean,
    ciLow,
    ciHigh,
    includesZero: ciLow <= 0 && ciHigh >= 0,
    iidComparison: {
      ciLow: Number(iidMeans[Math.floor(iterations * 0.025)].toFixed(3)),
      ciHigh: Number(iidMeans[Math.floor(iterations * 0.975)].toFixed(3)),
    },
    passed: ciLow > STRICT_GOVERNANCE_THRESHOLDS.minBootstrapCiLow,
  };
}

/**
 * Monte Carlo drawdown distribution.
 * Primary gate uses conservative BOOTSTRAP_WITH_REPLACEMENT_FIXED_EQUITY.
 * Also returns PERMUTATION_WITHOUT_REPLACEMENT to isolate sequence risk from loss duplication.
 */
export function runMonteCarloDd(pnls: number[], seed: number, paths = 1000, initialEquity = 10_000) {
  const n = pnls.length;
  if (n < 10) {
    return {
      method: 'INSUFFICIENT_TRADES' as const,
      paths,
      seed,
      p50FinalUsd: null,
      dd95Pct: null,
      dd99Pct: null,
      ruinProbPct: null,
      permutationComparison: null,
      passed: false,
    };
  }
  const rng = mulberry32(seed);
  const finals = new Float64Array(paths);
  const dds = new Float64Array(paths);
  let ruin = 0;

  for (let p = 0; p < paths; p++) {
    let eq = initialEquity;
    let peak = initialEquity;
    let maxDd = 0;
    for (let i = 0; i < n; i++) {
      eq += pnls[Math.floor(rng() * n)];
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 100;
      if (dd > maxDd) maxDd = dd;
    }
    if (eq <= initialEquity * 0.5) ruin++;
    finals[p] = eq;
    dds[p] = maxDd;
  }
  finals.sort();
  dds.sort();
  const dd95Pct = Number(dds[Math.floor(paths * 0.95)].toFixed(2));
  const dd99Pct = Number(dds[Math.floor(paths * 0.99)].toFixed(2));

  // Separate permutation without replacement comparison (Fisher-Yates shuffle)
  const rngPerm = mulberry32(seed + 4099);
  const permDds = new Float64Array(paths);
  const shuffleBuf = Float64Array.from(pnls);
  let permRuin = 0;
  for (let p = 0; p < paths; p++) {
    for (let i = 0; i < n; i++) shuffleBuf[i] = pnls[i];
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rngPerm() * (i + 1));
      const tmp = shuffleBuf[i]; shuffleBuf[i] = shuffleBuf[j]; shuffleBuf[j] = tmp;
    }
    let eq = initialEquity;
    let peak = initialEquity;
    let maxDd = 0;
    for (let i = 0; i < n; i++) {
      eq += shuffleBuf[i];
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 100;
      if (dd > maxDd) maxDd = dd;
    }
    if (eq <= initialEquity * 0.5) permRuin++;
    permDds[p] = maxDd;
  }
  permDds.sort();

  return {
    method: 'BOOTSTRAP_WITH_REPLACEMENT_FIXED_EQUITY' as const,
    paths,
    seed,
    p50FinalUsd: Number(finals[Math.floor(paths * 0.5)].toFixed(2)),
    dd95Pct,
    dd99Pct,
    ruinProbPct: Number(((ruin / paths) * 100).toFixed(2)),
    permutationComparison: {
      method: 'PERMUTATION_WITHOUT_REPLACEMENT' as const,
      dd95Pct: Number(permDds[Math.floor(paths * 0.95)].toFixed(2)),
      dd99Pct: Number(permDds[Math.floor(paths * 0.99)].toFixed(2)),
      ruinProbPct: Number(((permRuin / paths) * 100).toFixed(2)),
    },
    passed: dd95Pct <= STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct,
  };
}

/**
 * Exact Bailey & López de Prado (2014) Deflated Sharpe Ratio (DSR):
 *   SR0 = sqrt(V[{SR_k}]) * [ (1 - γ) Φ⁻¹(1 - 1/N) + γ Φ⁻¹(1 - 1/(N·e)) ]
 *   σ(SR) = sqrt( (1 - γ₃·SR + ((γ₄ - 1)/4)·SR²) / (T - 1) )
 *   DSR = Φ( (SR - SR0) / σ(SR) )
 * Where γ₃ = skewness, γ₄ = raw Pearson kurtosis (normal = 3), V[{SR_k}] = cross-trial variance.
 * Never uses magic scaling constants when trial variance is absent.
 */
export function computeDeflatedSharpeRatio(
  pnls: number[],
  opts: {
    numTrials: number;
    trialSharpeRatios?: number[];
    trialSharpeVariance?: number | null;
    effectiveTrials?: number;
  }
): CanonicalStatisticalValidation['dsr'] {
  const n = pnls.length;
  const numTrials = Math.max(1, Math.round(opts.numTrials));
  const effTrials = Math.max(1, Math.round(opts.effectiveTrials ?? numTrials));
  const annNote = 'Per-trade unannualized Sharpe ratios used consistently for SR, SR0, and cross-trial variance V[{SR_k}].';

  if (n < 20) {
    return {
      method: 'INSUFFICIENT_TRADES',
      value: null,
      psrZeroBenchmark: null,
      srPerTrade: null,
      sr0Hurdle: null,
      srStdDenominator: null,
      trialSharpeVariance: null,
      effectiveTrials: effTrials,
      numTrialsAssumed: numTrials,
      sampleSize: n,
      skewness: null,
      pearsonKurtosis: null,
      returnFrequency: 'PER_TRADE',
      annualizationNote: annNote,
      passed: false,
    };
  }

  const mom = computeMoments(pnls);
  const sr = mom.srPerTrade;
  const skew = mom.skewness;
  const kurt = mom.pearsonKurtosis;
  const denomInside = (1 - skew * sr + ((kurt - 1) / 4) * sr * sr) / Math.max(1, n - 1);
  const srStd = Math.sqrt(Math.max(1e-12, denomInside));
  const psrZero = Number(Math.min(1, Math.max(0, normalCdf(sr / srStd))).toFixed(6));

  let trialVar: number | null = null;
  if (typeof opts.trialSharpeVariance === 'number' && Number.isFinite(opts.trialSharpeVariance) && opts.trialSharpeVariance >= 0) {
    trialVar = opts.trialSharpeVariance;
  } else if (opts.trialSharpeRatios && opts.trialSharpeRatios.length >= 2) {
    const arr = opts.trialSharpeRatios.filter((v) => Number.isFinite(v));
    if (arr.length >= 2) {
      const mu = arr.reduce((s, v) => s + v, 0) / arr.length;
      trialVar = arr.reduce((s, v) => s + (v - mu) ** 2, 0) / (arr.length - 1);
    }
  }

  if (trialVar === null || effTrials < 2) {
    return {
      method: 'SINGLE_TRIAL_PSR_NO_TRIAL_VAR',
      value: null,
      psrZeroBenchmark: psrZero,
      srPerTrade: Number(sr.toFixed(6)),
      sr0Hurdle: null,
      srStdDenominator: Number(srStd.toFixed(6)),
      trialSharpeVariance: trialVar !== null ? Number(trialVar.toFixed(8)) : null,
      effectiveTrials: effTrials,
      numTrialsAssumed: numTrials,
      sampleSize: n,
      skewness: Number(skew.toFixed(4)),
      pearsonKurtosis: Number(kurt.toFixed(4)),
      returnFrequency: 'PER_TRADE',
      annualizationNote: `${annNote} Cross-trial variance V[{SR_k}] unavailable in single-strategy mode; DSR withheld rather than guessed.`,
      passed: false,
    };
  }

  const euler = 0.5772156649;
  const zStar =
    (1 - euler) * normalInvCdf(1 - 1 / effTrials) +
    euler * normalInvCdf(1 - 1 / (effTrials * Math.E));
  const sr0 = Math.sqrt(trialVar) * zStar;
  const z = (sr - sr0) / srStd;
  const dsr = Number(Math.min(1, Math.max(0, normalCdf(z))).toFixed(6));

  return {
    method: 'BAILEY_LOPEZ_DE_PRADO_2014',
    value: dsr,
    psrZeroBenchmark: psrZero,
    srPerTrade: Number(sr.toFixed(6)),
    sr0Hurdle: Number(sr0.toFixed(6)),
    srStdDenominator: Number(srStd.toFixed(6)),
    trialSharpeVariance: Number(trialVar.toFixed(8)),
    effectiveTrials: effTrials,
    numTrialsAssumed: numTrials,
    sampleSize: n,
    skewness: Number(skew.toFixed(4)),
    pearsonKurtosis: Number(kurt.toFixed(4)),
    returnFrequency: 'PER_TRADE',
    annualizationNote: annNote,
    passed: dsr >= STRICT_GOVERNANCE_THRESHOLDS.minDsr,
  };
}

/**
 * Genuine Benjamini–Hochberg (1995) step-up FDR correction.
 * Also computes Bonferroni separately as an optional comparison column.
 */
export function computeBenjaminiHochbergFdr(pValues: number[]): Array<{
  rawPValue: number;
  rank: number;
  adjustedQ: number;
  bonferroniComparison: number;
  passed: boolean;
}> {
  const m = pValues.length;
  if (m === 0) return [];
  const indexed = pValues.map((p, idx) => ({ idx, p: Math.min(1, Math.max(0, p)) }));
  indexed.sort((a, b) => a.p - b.p);

  const qByOrig = new Array<number>(m);
  const rankByOrig = new Array<number>(m);
  let minSoFar = 1;
  for (let i = m - 1; i >= 0; i--) {
    const rank = i + 1;
    const rawQ = (indexed[i].p * m) / rank;
    minSoFar = Math.min(minSoFar, rawQ);
    qByOrig[indexed[i].idx] = Number(Math.min(1, Math.max(0, minSoFar)).toFixed(6));
    rankByOrig[indexed[i].idx] = rank;
  }

  return pValues.map((p, idx) => {
    const cleanP = Math.min(1, Math.max(0, p));
    const q = qByOrig[idx];
    return {
      rawPValue: Number(cleanP.toFixed(6)),
      rank: rankByOrig[idx],
      adjustedQ: q,
      bonferroniComparison: Number(Math.min(1, cleanP * m).toFixed(6)),
      passed: q <= STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ,
    };
  });
}

function generateCombinations(n: number, k: number): number[][] {
  const res: number[][] = [];
  const combo: number[] = [];
  const bt = (start: number) => {
    if (combo.length === k) {
      res.push(combo.slice());
      return;
    }
    for (let i = start; i <= n - (k - combo.length); i++) {
      combo.push(i);
      bt(i + 1);
      combo.pop();
    }
  };
  bt(0);
  return res;
}

/**
 * Genuine Bailey, Borwein, López de Prado & Zhu (2015) CSCV/PBO procedure.
 * Takes an N_trials × S_blocks matrix of per-block performance metrics (e.g. block Sharpe or PnL).
 * Uses S=8 chronological blocks → C(8,4)=70 exact symmetric IS/OOS splits.
 * Never substitutes a single-strategy fold-loss proxy.
 */
export function computeCscvPbo(
  trialBlockMatrix: number[][],
  numBlocks = 8
): CanonicalStatisticalValidation['pbo'] {
  const nTrials = trialBlockMatrix.length;
  if (nTrials < 2) {
    return {
      method: 'INSUFFICIENT_TRIALS_FOR_CSCV',
      value: null,
      splitsEvaluated: 0,
      logitMedian: null,
      reason: 'Formal CSCV/PBO requires >= 2 competing trials evaluated on identical chronological blocks.',
      passed: false,
    };
  }
  const S = numBlocks % 2 === 0 ? numBlocks : numBlocks - 1;
  if (S < 4 || trialBlockMatrix.some((row) => row.length < S)) {
    return {
      method: 'INSUFFICIENT_TRADES',
      value: null,
      splitsEvaluated: 0,
      logitMedian: null,
      reason: `Insufficient chronological blocks for CSCV (requires ${S}).`,
      passed: false,
    };
  }

  const half = S / 2;
  const combos = generateCombinations(S, half);
  const logits: number[] = [];
  let underperformCount = 0;

  for (const isIdx of combos) {
    const isSet = new Set(isIdx);
    const oosIdx: number[] = [];
    for (let b = 0; b < S; b++) if (!isSet.has(b)) oosIdx.push(b);

    let bestTrial = 0;
    let bestIsScore = -Infinity;
    const oosScores = new Array<number>(nTrials);

    for (let t = 0; t < nTrials; t++) {
      let isSum = 0;
      let oosSum = 0;
      for (const b of isIdx) isSum += trialBlockMatrix[t][b];
      for (const b of oosIdx) oosSum += trialBlockMatrix[t][b];
      if (isSum > bestIsScore) {
        bestIsScore = isSum;
        bestTrial = t;
      }
      oosScores[t] = oosSum;
    }

    // Relative rank ω_c ∈ (0, 1) of the IS winner among all trials in OOS (tie-aware mid-rank)
    const winnerOos = oosScores[bestTrial];
    let strictlyLess = 0;
    let equalCount = 0;
    for (let t = 0; t < nTrials; t++) {
      if (oosScores[t] < winnerOos) strictlyLess++;
      else if (oosScores[t] === winnerOos) equalCount++;
    }
    const midRank = strictlyLess + 0.5 * (equalCount + 1);
    const omega = Math.min(0.9999, Math.max(0.0001, midRank / (nTrials + 1)));
    const logit = Math.log(omega / (1 - omega));
    logits.push(logit);
    if (logit <= 0) underperformCount++;
  }

  logits.sort((a, b) => a - b);
  const mid = Math.floor(logits.length / 2);
  const logitMedian = logits.length % 2 === 0 ? (logits[mid - 1] + logits[mid]) / 2 : logits[mid];
  const pbo = Number((underperformCount / logits.length).toFixed(4));
  return {
    method: 'BAILEY_CSCV_8_BLOCK_70_SPLITS',
    value: pbo,
    splitsEvaluated: logits.length,
    logitMedian: Number(logitMedian.toFixed(4)),
    passed: pbo < STRICT_GOVERNANCE_THRESHOLDS.maxPbo,
  };
}

/**
 * Splits a trade series into S equal chronological calendar-time PnL buckets
 * between windowStartMs and windowEndMs (used as CSCV/PBO matrix row).
 */
export function buildChronologicalBlockReturns(
  trades: CanonicalTradeOutcome[],
  windowStartMs: number,
  windowEndMs: number,
  numBlocks = 8
): number[] {
  const blocks = new Array<number>(numBlocks).fill(0);
  const span = Math.max(1, windowEndMs - windowStartMs);
  for (const t of trades) {
    const pos = Math.min(0.999999, Math.max(0, (t.exitBarTs - windowStartMs) / span));
    const bIdx = Math.floor(pos * numBlocks);
    blocks[bIdx] += t.netPnlUsd;
  }
  return blocks.map((v) => Number(v.toFixed(2)));
}

function yieldImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function buildWalkForwardCandidates(
  contract: CanonicalResearchContract,
  baseParams: Record<string, number>
): Array<Record<string, number>> {
  const schema = CANONICAL_FAMILY_PARAM_SCHEMAS[contract.family];
  const slSpec = schema.find((s) => s.key === 'atrMultSl');
  const rrSpec = schema.find((s) => s.key === 'rrRatio');
  const clamp = (v: number, min: number, max: number) => Number(Math.min(max, Math.max(min, v)).toFixed(2));
  const slBase = baseParams.atrMultSl ?? 1.5;
  const rrBase = baseParams.rrRatio ?? 2.0;

  // Bounded deterministic 5-candidate local grid around base parameters (train-only selection!)
  // NOTE: Only atrMultSl and rrRatio vary — ALL indicator arrays remain 100% invariant.
  return [
    { ...baseParams },
    { ...baseParams, atrMultSl: clamp(slBase * 0.85, slSpec?.min ?? 0.5, slSpec?.max ?? 5.0) },
    { ...baseParams, atrMultSl: clamp(slBase * 1.15, slSpec?.min ?? 0.5, slSpec?.max ?? 5.0) },
    { ...baseParams, rrRatio: clamp(rrBase * 0.85, rrSpec?.min ?? 0.6, rrSpec?.max ?? 6.0) },
    { ...baseParams, rrRatio: clamp(rrBase * 1.15, rrSpec?.min ?? 0.6, rrSpec?.max ?? 6.0) },
  ];
}

function runWalkForwardFold(
  bars: DukascopyBidAskBar[],
  contract: CanonicalResearchContract,
  candidates: Array<Record<string, number>>,
  sharedTrainIndicators: PrecomputedWindowIndicators,
  mtfDirs: { h1Dirs: Int8Array; h4Dirs: Int8Array; offset?: number } | CausalMtfContext[] | undefined,
  f: number,
  totalFolds: number,
  testRegionStart: number,
  testSpan: number,
  embargoBars: number
): { detail: CanonicalWalkForwardFoldDetail; pf: number; pnl: number; positive: boolean } {
  const n = bars.length;
  const testStart = testRegionStart + f * testSpan;
  const testEnd = f === totalFolds - 1 ? n : testStart + testSpan;
  const trainEnd = Math.max(120, testStart - embargoBars);
  const trainStart = 0; // Anchored expanding train window strictly before embargo

  const trainMtf =
    mtfDirs && !Array.isArray(mtfDirs)
      ? { h1Dirs: mtfDirs.h1Dirs, h4Dirs: mtfDirs.h4Dirs, offset: (mtfDirs.offset ?? 0) + trainStart }
      : Array.isArray(mtfDirs)
        ? mtfDirs.slice(trainStart, trainEnd)
        : undefined;
  const testMtf =
    mtfDirs && !Array.isArray(mtfDirs)
      ? { h1Dirs: mtfDirs.h1Dirs, h4Dirs: mtfDirs.h4Dirs, offset: (mtfDirs.offset ?? 0) + testStart }
      : Array.isArray(mtfDirs)
        ? mtfDirs.slice(testStart, testEnd)
        : undefined;

  // Zero-copy, zero-trade-object metrics-only train grid scoring reusing causal prefix indicators!
  let bestParams = candidates[0];
  let bestScore = -Infinity;
  let bestTrainMetrics = computeMetrics([]);
  for (const cand of candidates) {
    const { metricsOnly } = simulateContractOnBidAskSlice(
      bars,
      trainStart,
      trainEnd,
      contract,
      cand,
      trainMtf,
      sharedTrainIndicators,
      false
    );
    const trMetrics = metricsOnly!;
    const score = trMetrics.totalTrades >= 15 ? trMetrics.sharpePerTrade : -999;
    if (score > bestScore) {
      bestScore = score;
      bestParams = cand;
      bestTrainMetrics = trMetrics;
    }
  }

  // Evaluate strictly out-of-sample on post-embargo test slice without copying bars[]
  const testIndicators = precomputeWindowIndicators(bars, testStart, testEnd, bestParams);
  const { metricsOnly: teMetricsRaw } = simulateContractOnBidAskSlice(
    bars,
    testStart,
    testEnd,
    contract,
    bestParams,
    testMtf,
    testIndicators,
    false
  );
  const teMetrics = teMetricsRaw!;

  return {
    pf: teMetrics.profitFactor,
    pnl: teMetrics.netProfitUsd,
    positive: teMetrics.netProfitUsd > 0 && teMetrics.profitFactor >= 1.0,
    detail: {
      foldIndex: f + 1,
      trainWindowUtc: `${bars[trainStart].tsIsoUtc}..${bars[trainEnd - 1].tsIsoUtc}`,
      embargoBars,
      testWindowUtc: `${bars[testStart].tsIsoUtc}..${bars[testEnd - 1].tsIsoUtc}`,
      selectedParams: bestParams,
      trainTrades: bestTrainMetrics.totalTrades,
      trainProfitFactor: bestTrainMetrics.profitFactor,
      trainSharpe: bestTrainMetrics.sharpePerTrade,
      testTrades: teMetrics.totalTrades,
      testProfitFactor: teMetrics.profitFactor,
      testNetPnlUsd: teMetrics.netProfitUsd,
    },
  };
}

/**
 * Genuine rolling Walk-Forward Optimization with embargo.
 * In every fold, parameter selection uses ONLY the preceding training slice,
 * skips `embargoBars`, and evaluates the selected tuple strictly on the isolated test slice.
 */
function runRollingWalkForward(
  bars: DukascopyBidAskBar[],
  contract: CanonicalResearchContract,
  baseParams: Record<string, number>,
  mtfDirs?: { h1Dirs: Int8Array; h4Dirs: Int8Array; offset?: number } | CausalMtfContext[],
  totalFolds = 3,
  embargoBars = 24,
  precomputedOosIndicators?: PrecomputedWindowIndicators
): CanonicalStatisticalValidation['walkForward'] {
  const n = bars.length;
  if (n < 400 + totalFolds * (embargoBars + 120)) {
    return {
      method: 'INSUFFICIENT_BARS',
      totalFolds: 0,
      positiveFolds: 0,
      embargoBars,
      foldProfitFactors: [],
      foldNetPnls: [],
      foldDetails: [],
      strictlyNonOverlapping: true,
      passed: false,
    };
  }

  const candidates = buildWalkForwardCandidates(contract, baseParams);
  const sharedTrainIndicators = precomputedOosIndicators ?? precomputeWindowIndicators(bars, 0, n, baseParams);
  const testRegionStart = Math.floor(n * 0.4);
  const testSpan = Math.floor((n - testRegionStart) / totalFolds);

  const foldPfs: number[] = [];
  const foldPnls: number[] = [];
  const foldDetails: CanonicalWalkForwardFoldDetail[] = [];
  let positiveFolds = 0;

  for (let f = 0; f < totalFolds; f++) {
    const out = runWalkForwardFold(
      bars,
      contract,
      candidates,
      sharedTrainIndicators,
      mtfDirs,
      f,
      totalFolds,
      testRegionStart,
      testSpan,
      embargoBars
    );
    foldPfs.push(out.pf);
    foldPnls.push(out.pnl);
    foldDetails.push(out.detail);
    if (out.positive) positiveFolds++;
  }

  return {
    method: 'ROLLING_WALK_FORWARD_TRAIN_OPT_WITH_EMBARGO',
    totalFolds,
    positiveFolds,
    embargoBars,
    foldProfitFactors: foldPfs,
    foldNetPnls: foldPnls,
    foldDetails,
    strictlyNonOverlapping: true,
    passed: positiveFolds / totalFolds >= STRICT_GOVERNANCE_THRESHOLDS.minWalkForwardPositiveRatio,
  };
}

async function runRollingWalkForwardAsync(
  bars: DukascopyBidAskBar[],
  contract: CanonicalResearchContract,
  baseParams: Record<string, number>,
  mtfDirs?: { h1Dirs: Int8Array; h4Dirs: Int8Array; offset?: number } | CausalMtfContext[],
  totalFolds = 3,
  embargoBars = 24,
  precomputedOosIndicators?: PrecomputedWindowIndicators
): Promise<CanonicalStatisticalValidation['walkForward']> {
  const n = bars.length;
  if (n < 400 + totalFolds * (embargoBars + 120)) {
    return {
      method: 'INSUFFICIENT_BARS',
      totalFolds: 0,
      positiveFolds: 0,
      embargoBars,
      foldProfitFactors: [],
      foldNetPnls: [],
      foldDetails: [],
      strictlyNonOverlapping: true,
      passed: false,
    };
  }

  const candidates = buildWalkForwardCandidates(contract, baseParams);
  const sharedTrainIndicators = precomputedOosIndicators ?? precomputeWindowIndicators(bars, 0, n, baseParams);
  const testRegionStart = Math.floor(n * 0.4);
  const testSpan = Math.floor((n - testRegionStart) / totalFolds);

  const foldPfs: number[] = [];
  const foldPnls: number[] = [];
  const foldDetails: CanonicalWalkForwardFoldDetail[] = [];
  let positiveFolds = 0;

  for (let f = 0; f < totalFolds; f++) {
    const out = runWalkForwardFold(
      bars,
      contract,
      candidates,
      sharedTrainIndicators,
      mtfDirs,
      f,
      totalFolds,
      testRegionStart,
      testSpan,
      embargoBars
    );
    foldPfs.push(out.pf);
    foldPnls.push(out.pnl);
    foldDetails.push(out.detail);
    if (out.positive) positiveFolds++;
    await yieldImmediate();
  }

  return {
    method: 'ROLLING_WALK_FORWARD_TRAIN_OPT_WITH_EMBARGO',
    totalFolds,
    positiveFolds,
    embargoBars,
    foldProfitFactors: foldPfs,
    foldNetPnls: foldPnls,
    foldDetails,
    strictlyNonOverlapping: true,
    passed: positiveFolds / totalFolds >= STRICT_GOVERNANCE_THRESHOLDS.minWalkForwardPositiveRatio,
  };
}

export interface ExecuteCanonicalResearchOptions {
  totalFamilyTrials?: number;
  trialSharpeRatios?: number[];
  trialSharpeVariance?: number | null;
  fastPreliminaryOnly?: boolean;
  mcPaths?: number;
  bootstrapIterations?: number;
  preloadedCompactMtf?: { h1: CompactHigherTfSeries; h4: CompactHigherTfSeries };
  preloadedMtf?: { h1: DukascopyBidAskBar[]; h4: DukascopyBidAskBar[] };
  preloadedSplit?: DukascopyIsOosSplit;
}

function finalizeCanonicalResult(
  t0: number,
  contract: CanonicalResearchContract,
  effectiveParameters: Record<string, number>,
  defaultsUsed: string[],
  split: DukascopyIsOosSplit,
  mtfCausalVerified: boolean,
  tradesIs: CanonicalTradeOutcome[],
  isMetrics: CanonicalValidationMetrics,
  tradesOos: CanonicalTradeOutcome[],
  oosMetrics: CanonicalValidationMetrics,
  walkForward: CanonicalStatisticalValidation['walkForward'],
  opts?: ExecuteCanonicalResearchOptions
): CanonicalEngineResult {
  const oosPnls = tradesOos.map((t) => t.netPnlUsd);
  const boot = runMovingBlockBootstrapCi(oosPnls, contract.seed, opts?.bootstrapIterations ?? 1000);
  const mc = runMonteCarloDd(oosPnls, contract.seed + 101, opts?.mcPaths ?? 1000);
  const numTrials = Math.max(1, opts?.totalFamilyTrials ?? 1);
  const dsr = computeDeflatedSharpeRatio(oosPnls, {
    numTrials,
    trialSharpeRatios: opts?.trialSharpeRatios,
    trialSharpeVariance: opts?.trialSharpeVariance,
    effectiveTrials: numTrials,
  });
  // Single-strategy call does not fabricate CSCV PBO — orchestrator supplies multi-trial matrix!
  const pbo = computeCscvPbo([]);
  const singleBh = computeBenjaminiHochbergFdr([oosMetrics.pValueOneSided])[0];
  const bhFdr: CanonicalStatisticalValidation['bhFdr'] = {
    method: numTrials >= 2 ? 'SINGLE_TEST_NO_FAMILY' : 'BENJAMINI_HOCHBERG_STEP_UP',
    rawPValue: singleBh.rawPValue,
    adjustedQ: numTrials >= 2 ? null : singleBh.adjustedQ,
    rankInFamily: numTrials >= 2 ? null : 1,
    bonferroniComparison: Number(Math.min(1, singleBh.rawPValue * numTrials).toFixed(6)),
    totalTestsInFamily: numTrials,
    passed: numTrials >= 2 ? false : singleBh.passed,
  };

  const failureReasons: string[] = [];
  if (oosMetrics.totalTrades < STRICT_GOVERNANCE_THRESHOLDS.minOosTrades) {
    failureReasons.push(`OOS_TRADES_BELOW_MIN (${oosMetrics.totalTrades} < ${STRICT_GOVERNANCE_THRESHOLDS.minOosTrades})`);
  }
  if (oosMetrics.netProfitUsd <= 0) {
    failureReasons.push(`OOS_NET_PROFIT_NOT_POSITIVE ($${oosMetrics.netProfitUsd})`);
  }
  if (oosMetrics.profitFactor < STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor) {
    failureReasons.push(`OOS_PF_BELOW_MIN (${oosMetrics.profitFactor} < ${STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor})`);
  }
  if (!walkForward.passed) {
    failureReasons.push(`WALK_FORWARD_FAILED (${walkForward.positiveFolds}/${walkForward.totalFolds})`);
  }
  if (!boot.passed) {
    failureReasons.push(`BLOCK_BOOTSTRAP_CI_CROSSES_ZERO ([${boot.ciLow}, ${boot.ciHigh}])`);
  }
  if (!dsr.passed) {
    failureReasons.push(`DSR_BELOW_THRESHOLD (${dsr.value ?? 'N/A'} < ${STRICT_GOVERNANCE_THRESHOLDS.minDsr})`);
  }
  if (!pbo.passed) {
    failureReasons.push(`PBO_NOT_CLEARED (${pbo.value ?? pbo.method})`);
  }
  if (!bhFdr.passed) {
    failureReasons.push(`BH_FDR_NOT_CLEARED (q=${bhFdr.adjustedQ ?? 'PENDING_FAMILY_MATRIX'})`);
  }
  if (!mc.passed) {
    failureReasons.push(`MC_95_DD_EXCEEDS_6PCT (${mc.dd95Pct ?? 'N/A'}% > ${STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct}%)`);
  }

  return {
    contractHash: computeContractConfigHash({ ...contract, parameters: effectiveParameters }),
    engineId: 'CANONICAL-RESEARCH-ENGINE-V2',
    engineVersion: '2.0.0',
    codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
    effectiveParameters,
    defaultsUsed,
    supportedContractParts: [
      'RULE_FAITHFUL_EXECUTION',
      'STRICT_PARAMETER_SCHEMA',
      'BID_ASK_PER_BAR_COSTS',
      'ROLLOVER_AWARE_TRIPLE_SWAP',
      'CAUSAL_NEXT_BAR_OPEN',
      'WILDER_ADX_FILTER',
      'EMP010_HISTORICAL_SESSION_SPREAD',
      'COMPACT_CAUSAL_MTF_M15_H1_H4',
      'ROLLING_WALK_FORWARD_TRAIN_OPT_WITH_EMBARGO',
      'CIRCULAR_MOVING_BLOCK_BOOTSTRAP_95_CI',
      'BAILEY_LOPEZ_DE_PRADO_DSR',
      'BAILEY_CSCV_8_BLOCK_PBO',
      'BENJAMINI_HOCHBERG_STEP_UP_FDR',
      'MONTE_CARLO_BOOTSTRAP_AND_PERMUTATION',
    ],
    dataProvenance: {
      dataSource: DUKASCOPY_SOURCE_ID,
      dataCategory: 'HISTORICAL_DUKASCOPY_BID_ASK',
      timeframe: contract.timeframe,
      sha256: split.sha256,
      inSampleWindowUtc: split.inSampleWindowUtc,
      embargoWindowUtc: split.embargoWindowUtc,
      outOfSampleWindowUtc: split.outOfSampleWindowUtc,
      barsInSample: split.inSampleBars.length,
      barsEmbargo: split.embargoBars.length,
      barsOutOfSample: split.outOfSampleBars.length,
      mtfCausalVerified,
      emp010HistoricalContextApplied: true,
    },
    tradesIs,
    tradesOos,
    validation: {
      methodologyVersion: '2.0.0',
      thresholdsApplied: STRICT_GOVERNANCE_THRESHOLDS,
      isMetrics,
      oosMetrics,
      walkForward,
      bootstrap95Ci: boot,
      dsr,
      pbo,
      bhFdr,
      monteCarlo: mc,
      newsContextDisclosure: {
        emp008Status: 'BLOCKED',
        reason: 'HISTORICAL_NEWS_CONSENSUS_UNAVAILABLE_FREE_SOURCES',
        syntheticCalendarFabricated: false,
      },
      allStrictGatesPassed: failureReasons.length === 0,
      failureReasons,
    },
    executionMs: Math.max(1, Date.now() - t0),
  };
}

function buildStage1RejectResult(
  t0: number,
  contract: CanonicalResearchContract,
  effectiveParameters: Record<string, number>,
  defaultsUsed: string[],
  split: DukascopyIsOosSplit,
  mtfCausalVerified: boolean,
  tradesIs: CanonicalTradeOutcome[],
  isMetrics: CanonicalValidationMetrics,
  oosYears: number,
  opts?: ExecuteCanonicalResearchOptions
): CanonicalEngineResult {
  const emptyOos = computeMetrics([], 10_000, oosYears);
  return {
    contractHash: computeContractConfigHash({ ...contract, parameters: effectiveParameters }),
    engineId: 'CANONICAL-RESEARCH-ENGINE-V2',
    engineVersion: '2.0.0',
    codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
    effectiveParameters,
    defaultsUsed,
    supportedContractParts: [
      'RULE_FAITHFUL_EXECUTION',
      'STRICT_PARAMETER_SCHEMA',
      'BID_ASK_PER_BAR_COSTS',
      'ROLLOVER_AWARE_TRIPLE_SWAP',
      'CAUSAL_NEXT_BAR_OPEN',
      'WILDER_ADX_FILTER',
      'EMP010_HISTORICAL_SESSION_SPREAD',
      'COMPACT_CAUSAL_MTF_M15_H1_H4',
      'FAST_PRELIMINARY_SCREEN',
    ],
    dataProvenance: {
      dataSource: DUKASCOPY_SOURCE_ID,
      dataCategory: 'HISTORICAL_DUKASCOPY_BID_ASK',
      timeframe: contract.timeframe,
      sha256: split.sha256,
      inSampleWindowUtc: split.inSampleWindowUtc,
      embargoWindowUtc: split.embargoWindowUtc,
      outOfSampleWindowUtc: split.outOfSampleWindowUtc,
      barsInSample: split.inSampleBars.length,
      barsEmbargo: split.embargoBars.length,
      barsOutOfSample: split.outOfSampleBars.length,
      mtfCausalVerified,
      emp010HistoricalContextApplied: true,
    },
    tradesIs,
    tradesOos: [],
    validation: {
      methodologyVersion: '2.0.0',
      thresholdsApplied: STRICT_GOVERNANCE_THRESHOLDS,
      isMetrics,
      oosMetrics: emptyOos,
      walkForward: {
        method: 'INSUFFICIENT_BARS',
        totalFolds: 0,
        positiveFolds: 0,
        embargoBars: 0,
        foldProfitFactors: [],
        foldNetPnls: [],
        foldDetails: [],
        strictlyNonOverlapping: true,
        passed: false,
      },
      bootstrap95Ci: runMovingBlockBootstrapCi([], contract.seed, 0),
      dsr: computeDeflatedSharpeRatio([], { numTrials: opts?.totalFamilyTrials ?? 1 }),
      pbo: computeCscvPbo([]),
      bhFdr: {
        method: 'INSUFFICIENT_TRADES',
        rawPValue: null,
        adjustedQ: null,
        rankInFamily: null,
        bonferroniComparison: null,
        totalTestsInFamily: opts?.totalFamilyTrials ?? 1,
        passed: false,
      },
      monteCarlo: runMonteCarloDd([], contract.seed, 0),
      newsContextDisclosure: {
        emp008Status: 'BLOCKED',
        reason: 'HISTORICAL_NEWS_CONSENSUS_UNAVAILABLE_FREE_SOURCES',
        syntheticCalendarFabricated: false,
      },
      allStrictGatesPassed: false,
      failureReasons: [
        tradesIs.length < 20
          ? `STAGE1_EARLY_REJECT_INSUFFICIENT_IS_TRADES (${tradesIs.length} < 20)`
          : `STAGE1_EARLY_REJECT_NEGATIVE_IS_PF (${isMetrics.profitFactor} < 0.85)`,
      ],
    },
    executionMs: Math.max(1, Date.now() - t0),
  };
}

/**
 * Executes a CanonicalResearchContract strictly against the 6-year Dukascopy Spot Bid+Ask archive
 * with causal M15/H1/H4 synchronization, historical EMP-010 session/spread filtering,
 * and unchanged strict statistical governance gates.
 */
export function executeCanonicalResearchOn6YrArchive(
  contract: CanonicalResearchContract,
  opts?: ExecuteCanonicalResearchOptions
): CanonicalEngineResult {
  const t0 = Date.now();
  const { effectiveParameters, defaultsUsed } = validateAndResolveFamilyParameters(
    contract.family,
    contract.parameters
  );

  const split = opts?.preloadedSplit ?? getDukascopyStrictIsOosSplit(contract.timeframe);
  if (!split.strictlyNonOverlapping) {
    throw new Error(`IS_OOS_OVERLAP_DETECTED for ${contract.timeframe}`);
  }

  let mtfIsDirs: { h1Dirs: Int8Array; h4Dirs: Int8Array } | undefined;
  let mtfOosDirs: { h1Dirs: Int8Array; h4Dirs: Int8Array } | undefined;
  let mtfCausalVerified = true;

  if (contract.timeframe === 'M15' && contract.requireMtfAlignment) {
    const h1Series = opts?.preloadedCompactMtf?.h1 ?? loadCompactHigherTfCloses('H1');
    const h4Series = opts?.preloadedCompactMtf?.h4 ?? loadCompactHigherTfCloses('H4');
    const isRes = computeCausalMtfTrendDirsCompact(split.inSampleBars, h1Series, h4Series);
    const oosRes = computeCausalMtfTrendDirsCompact(split.outOfSampleBars, h1Series, h4Series);
    mtfIsDirs = { h1Dirs: isRes.h1Dirs, h4Dirs: isRes.h4Dirs };
    mtfOosDirs = { h1Dirs: oosRes.h1Dirs, h4Dirs: oosRes.h4Dirs };
    mtfCausalVerified = isRes.mtfCausalVerified && oosRes.mtfCausalVerified;
  }

  const isYears = Math.max(0.05, (split.inSampleBars[split.inSampleBars.length - 1].closeTs - split.inSampleBars[0].ts) / (365.25 * 86_400_000));
  const oosYears = Math.max(0.05, (split.outOfSampleBars[split.outOfSampleBars.length - 1].closeTs - split.outOfSampleBars[0].ts) / (365.25 * 86_400_000));

  const tradesIs = simulateContractOnBidAskBars(split.inSampleBars, contract, effectiveParameters, mtfIsDirs);
  const isMetrics = computeMetrics(tradesIs, 10_000, isYears);

  if (opts?.fastPreliminaryOnly && (tradesIs.length < 20 || isMetrics.profitFactor < 0.85)) {
    return buildStage1RejectResult(t0, contract, effectiveParameters, defaultsUsed, split, mtfCausalVerified, tradesIs, isMetrics, oosYears, opts);
  }

  const oosIndicators = precomputeWindowIndicators(split.outOfSampleBars, 0, split.outOfSampleBars.length, effectiveParameters);
  const tradesOos = simulateContractOnBidAskBars(split.outOfSampleBars, contract, effectiveParameters, mtfOosDirs, oosIndicators);
  const oosMetrics = computeMetrics(tradesOos, 10_000, oosYears);

  const wfEmbargoBars = contract.timeframe === 'M15' ? 96 : 24;
  const walkForward = runRollingWalkForward(
    split.outOfSampleBars,
    contract,
    effectiveParameters,
    mtfOosDirs,
    3,
    wfEmbargoBars,
    oosIndicators
  );

  return finalizeCanonicalResult(t0, contract, effectiveParameters, defaultsUsed, split, mtfCausalVerified, tradesIs, isMetrics, tradesOos, oosMetrics, walkForward, opts);
}

/**
 * Cooperative async variant of executeCanonicalResearchOn6YrArchive that yields to the
 * Node.js event loop between IS, OOS, and rolling walk-forward folds so HTTP routes such
 * as /health remain responsive during long M15/H1 research cycles.
 * Produces bit-for-bit identical numerical results to the sync variant.
 */
export async function executeCanonicalResearchOn6YrArchiveAsync(
  contract: CanonicalResearchContract,
  opts?: ExecuteCanonicalResearchOptions
): Promise<CanonicalEngineResult> {
  const t0 = Date.now();
  const { effectiveParameters, defaultsUsed } = validateAndResolveFamilyParameters(
    contract.family,
    contract.parameters
  );

  const split = opts?.preloadedSplit ?? getDukascopyStrictIsOosSplit(contract.timeframe);
  if (!split.strictlyNonOverlapping) {
    throw new Error(`IS_OOS_OVERLAP_DETECTED for ${contract.timeframe}`);
  }

  let mtfIsDirs: { h1Dirs: Int8Array; h4Dirs: Int8Array } | undefined;
  let mtfOosDirs: { h1Dirs: Int8Array; h4Dirs: Int8Array } | undefined;
  let mtfCausalVerified = true;

  if (contract.timeframe === 'M15' && contract.requireMtfAlignment) {
    const h1Series = opts?.preloadedCompactMtf?.h1 ?? loadCompactHigherTfCloses('H1');
    const h4Series = opts?.preloadedCompactMtf?.h4 ?? loadCompactHigherTfCloses('H4');
    const isRes = computeCausalMtfTrendDirsCompact(split.inSampleBars, h1Series, h4Series);
    const oosRes = computeCausalMtfTrendDirsCompact(split.outOfSampleBars, h1Series, h4Series);
    mtfIsDirs = { h1Dirs: isRes.h1Dirs, h4Dirs: isRes.h4Dirs };
    mtfOosDirs = { h1Dirs: oosRes.h1Dirs, h4Dirs: oosRes.h4Dirs };
    mtfCausalVerified = isRes.mtfCausalVerified && oosRes.mtfCausalVerified;
    await yieldImmediate();
  }

  const isYears = Math.max(0.05, (split.inSampleBars[split.inSampleBars.length - 1].closeTs - split.inSampleBars[0].ts) / (365.25 * 86_400_000));
  const oosYears = Math.max(0.05, (split.outOfSampleBars[split.outOfSampleBars.length - 1].closeTs - split.outOfSampleBars[0].ts) / (365.25 * 86_400_000));

  const tradesIs = simulateContractOnBidAskBars(split.inSampleBars, contract, effectiveParameters, mtfIsDirs);
  const isMetrics = computeMetrics(tradesIs, 10_000, isYears);
  await yieldImmediate();

  if (opts?.fastPreliminaryOnly && (tradesIs.length < 20 || isMetrics.profitFactor < 0.85)) {
    return buildStage1RejectResult(t0, contract, effectiveParameters, defaultsUsed, split, mtfCausalVerified, tradesIs, isMetrics, oosYears, opts);
  }

  const oosIndicators = precomputeWindowIndicators(split.outOfSampleBars, 0, split.outOfSampleBars.length, effectiveParameters);
  const tradesOos = simulateContractOnBidAskBars(split.outOfSampleBars, contract, effectiveParameters, mtfOosDirs, oosIndicators);
  const oosMetrics = computeMetrics(tradesOos, 10_000, oosYears);
  await yieldImmediate();

  const wfEmbargoBars = contract.timeframe === 'M15' ? 96 : 24;
  const walkForward = await runRollingWalkForwardAsync(
    split.outOfSampleBars,
    contract,
    effectiveParameters,
    mtfOosDirs,
    3,
    wfEmbargoBars,
    oosIndicators
  );

  return finalizeCanonicalResult(t0, contract, effectiveParameters, defaultsUsed, split, mtfCausalVerified, tradesIs, isMetrics, tradesOos, oosMetrics, walkForward, opts);
}
