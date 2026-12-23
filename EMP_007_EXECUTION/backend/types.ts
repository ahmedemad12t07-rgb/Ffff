/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Shared Quantitative Execution, Simulation, Ledger & Governance Type Contracts
 * Scope: XAUUSD ONLY | Primary Timeframe: M15 | Supporting: H1, H4 (Tick..H4 supported)
 * Mandate: NO REAL-MONEY TRADING, NO LIVE EXECUTION, NO RISK/CAPITAL OVERRIDE
 */

export type Emp007Timeframe = 'TICK' | 'M1' | 'M5' | 'M15' | 'H1' | 'H4';
export type TradeDirection = 'LONG' | 'SHORT';

export type OfficialBuildStatus =
  | 'DESIGNED'
  | 'IMPLEMENTED'
  | 'DATA-CONNECTED'
  | 'TESTED'
  | 'INTEGRATED'
  | 'AUDITED'
  | 'APPROVED'
  | 'PARTIALLY IMPLEMENTED'
  | 'NOT IMPLEMENTED'
  | 'BLOCKED'
  | 'NOT CONFIGURED';

export type ExecutionLifecycleState =
  | 'CREATED'
  | 'VALIDATED'
  | 'ACTIVE'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'PARTIALLY_CLOSED'
  | 'CLOSED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'UNKNOWN_EXECUTION';

export type CostAccountingBasis = 'EMBEDDED_IN_BID_ASK' | 'SEPARATE_CHARGE';

export interface InstrumentSpecification {
  specId: string;
  symbol: 'XAUUSD';
  contractSize: number;
  tickSize: number;
  tickValue: number;
  decimalPrecision: number;
  quoteCurrency: string;
  accountCurrency: string;
  commissionModel: {
    type: 'PER_LOT_ROUND_TURN' | 'PER_LOT_PER_SIDE' | 'PERCENT_NOTIONAL';
    rateUsd: number;
  };
  swapModel: {
    longPerLotNightUsd: number;
    shortPerLotNightUsd: number;
    tripleSwapDay: 'WEDNESDAY' | 'FRIDAY' | 'NONE';
  };
  spreadModel: {
    mode: 'FIXED' | 'DYNAMIC_BY_SESSION' | 'OBSERVED_BID_ASK';
    baselineSpreadPrice: number;
    londonNySpreadPrice: number;
    asianSpreadPrice: number;
    rolloverSpreadPrice: number;
  };
  tradingSessions: Array<{
    name: 'ASIAN' | 'LONDON' | 'NEW_YORK' | 'OVERLAP' | 'ROLLOVER';
    startUtcHour: number;
    endUtcHour: number;
    liquidityProfile: 'LOW' | 'NORMAL' | 'HIGH';
  }>;
  brokerTimezone: string;
  priceFeed: string;
  effectiveDate: string;
  status: 'CONFIGURED' | 'INCOMPLETE';
  missingFields: string[];
  createdAt: string;
}

export interface MarketBar {
  ts: number; // Unix ms UTC
  isoTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  bidOpen?: number;
  bidHigh?: number;
  bidLow?: number;
  bidClose?: number;
  askOpen?: number;
  askHigh?: number;
  askLow?: number;
  askClose?: number;
  spreadPrice: number;
  volume: number;
  isClosed: boolean;
  atr14?: number;
}

export interface DatasetQualityReport {
  reportId: string;
  datasetId: string;
  format: 'CSV' | 'JSON' | 'PARQUET_ADAPTER' | 'SYNTHETIC_DEMO';
  formatValid: boolean;
  missingColumns: string[];
  duplicateTimestamps: number[];
  invalidPricesCount: number;
  missingRecordsCount: number;
  chronologicalErrors: number;
  ohlcIntegrityErrors: number;
  timezoneConflicts: string[];
  detectedGaps: Array<{ fromTs: number; toTs: number; gapMinutes: number; expectedMinutes: number }>;
  qualityStatus: 'VALID' | 'DEGRADED' | 'BLOCKED';
  limitations: string[];
  datasetHash: string;
  originalStoragePath: string;
  normalizedVersion: string;
  createdAt: string;
}

export interface DatasetRecord {
  datasetId: string;
  name: string;
  instrument: 'XAUUSD';
  timeframe: Emp007Timeframe;
  sourceType: 'HISTORICAL_CSV' | 'HISTORICAL_JSON' | 'PARQUET_ADAPTER' | 'SYNTHETIC_DEMO';
  dataClass: 'DEMONSTRATION DATA' | 'HISTORICAL_UPLOAD';
  isSyntheticDemo: boolean;
  specId: string | null;
  candleCount: number;
  startTs: number | null;
  endTs: number | null;
  qualityStatus: 'VALID' | 'DEGRADED' | 'BLOCKED';
  datasetHash: string;
  normalizedVersion: string;
  originalFilePath: string;
  storageMode: 'TEMP_LOCAL_B2_NOT_BOUND' | 'BACKBLAZE_B2' | 'TEMP_LOCAL_GCS_NOT_BOUND' | 'CLOUD_STORAGE';
  createdBy: string;
  createdAt: string;
}

export interface Emp007EngineValidationIssue {
  code: string;
  field: string;
  message: string;
  severity: 'ERROR' | 'WARNING';
}

export interface Emp007EngineResult<O = Record<string, unknown>> {
  ok: boolean;
  engineId: string;
  engineName: string;
  version: string;
  status: 'EXECUTED' | 'REJECTED' | 'AMBIGUOUS' | 'BLOCKED';
  issues: Emp007EngineValidationIssue[];
  limitations: string[];
  output: O | null;
  deterministicHash: string;
  executedAt: string;
}

export interface Emp007EngineDescriptor<I = Record<string, unknown>, O = Record<string, unknown>> {
  engineId: string;
  engineCode: string;
  unit: 'UNIT_A_ENTRY' | 'UNIT_B_STOP_TARGET' | 'UNIT_C_TRADE_MGMT' | 'UNIT_D_EXECUTION_SIM' | 'UNIT_E_MEASUREMENT_STATS' | 'UNIT_F_ROBUSTNESS_GOV';
  engineName: string;
  version: string;
  description: string;
  inputSchema: Record<string, string>;
  validationRules: string[];
  outputSchema: Record<string, string>;
  errorStates: string[];
  testCoverage: string[];
  dependencies: string[];
  validateInput: (input: I) => Emp007EngineValidationIssue[];
  process: (input: I) => Emp007EngineResult<O>;
}

export interface IndependentFinancialLedger {
  tradeId: string;
  symbol: 'XAUUSD';
  direction: TradeDirection;
  lots: number;
  costBasis: CostAccountingBasis;
  grossPnlUsd: number;
  spreadCostUsd: number;
  explicitSpreadChargedUsd: number; // 0 when EMBEDDED_IN_BID_ASK to avoid double counting
  slippageCostUsd: number;
  commissionUsd: number;
  swapUsd: number;
  otherCostsUsd: number;
  totalExplicitCostsUsd: number;
  totalAllFrictionsUsd: number;
  netPnlUsd: number;
  grossRMultiple: number;
  netRMultiple: number;
  doubleCountCheckPassed: boolean;
}

export interface MaeMfeMetrics {
  tradeId: string;
  measurementWindow: 'FULL_TRADE' | 'FIRST_N_BARS';
  priceMae: number;
  priceMfe: number;
  executableBidAskMae: number;
  executableBidAskMfe: number;
  moneyMaeUsd: number;
  moneyMfeUsd: number;
  maeRMultiple: number;
  mfeRMultiple: number;
  exitEfficiencyPct: number | null;
  edgeRatio: number | null;
  intrabarAmbiguityFlag: boolean;
  limitations: string[];
}

export interface SimulatedTradeRecord {
  tradeId: string;
  sequenceNo: number;
  direction: TradeDirection;
  entryRuleId: string;
  orderType: 'MARKET' | 'LIMIT' | 'STOP_ENTRY';
  lifecycleState: ExecutionLifecycleState;
  stateHistory: Array<{ from: ExecutionLifecycleState | null; to: ExecutionLifecycleState; reason: string; ts: number }>;
  signalTs: number;
  entryTs: number;
  exitTs: number;
  requestedEntryPrice: number;
  executedEntryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  executedExitPrice: number;
  initialLots: number;
  filledLots: number;
  partialExits: Array<{ ts: number; lots: number; price: number; reason: string; rLevel: number }>;
  riskDistancePrice: number; // R0
  targetDistancePrice: number; // G0
  plannedRR: number;
  holdBars: number;
  holdMinutes: number;
  exitReason: string;
  entryQualityScore: number;
  intrabarAmbiguous: boolean;
  gapSlippageDetected: boolean;
  ledger: IndependentFinancialLedger;
  maeMfe: MaeMfeMetrics;
  regimeTag: 'TREND' | 'RANGE' | 'HIGH_VOL' | 'LOW_VOL';
  sessionTag: 'ASIAN' | 'LONDON' | 'NEW_YORK' | 'OVERLAP' | 'ROLLOVER';
}

export interface ExecutionPerformanceSummary {
  totalTrades: number;
  filledTrades: number;
  missedTrades: number;
  rejectedOrExpiredTrades: number;
  ambiguousTrades: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  winRatePct: number | null;
  netExpectancyUsd: number | null;
  netExpectancyR: number | null;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number | null;
  profitFactorStatus: 'FINITE' | 'INFINITE_NO_LOSSES' | 'UNDEFINED_NO_TRADES';
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  averageMaeR: number | null;
  averageMfeR: number | null;
  averageExitEfficiencyPct: number | null;
  averageTimeInTradeMinutes: number | null;
  grossTotalPnlUsd: number;
  totalSpreadUsd: number;
  totalSlippageUsd: number;
  totalCommissionUsd: number;
  totalSwapUsd: number;
  totalNetPnlUsd: number;
  costDragPctOfGross: number | null;
  sampleSufficiency: 'ADEQUATE_N>=30' | 'SMALL_SAMPLE_WARNING';
  confidenceInterval95ExpectancyR: { lower: number | null; upper: number | null; method: string };
  parameterStabilityIndex: number | null;
}

export interface SimulationConfig {
  datasetId: string;
  specId: string | null;
  directionMode: 'BOTH' | 'LONG' | 'SHORT';
  entryEngineIds: string[];
  stopEngineId: 'E12_FIXED_STOP' | 'E13_STRUCTURAL_STOP' | 'E14_VOLATILITY_STOP';
  stopParamValue: number;
  targetEngineId: 'E15_TARGET_OPT';
  targetRR: number;
  orderType: 'MARKET' | 'LIMIT' | 'STOP_ENTRY';
  tradeLots: number;
  costBasis: CostAccountingBasis;
  enablePartialExit: boolean;
  partialExitAtR: number;
  partialExitFraction: number;
  enableBreakEven: boolean;
  breakEvenTriggerR: number;
  breakEvenMode: 'PRICE_BE' | 'COMMISSION_ADJUSTED_BE' | 'NET_BE';
  enableTrailingStop: boolean;
  trailingTriggerR: number;
  trailingStepAtr: number;
  enableTimeExit: boolean;
  maxHoldBars: number;
  enableSessionExit: boolean;
  exitBeforeRollover: boolean;
  enableNewsFilter: boolean;
  slippageBasePrice: number;
  latencyBars: number;
  ambiguityResolution: 'CONSERVATIVE_SL_FIRST' | 'MARK_AMBIGUOUS_AND_CONSERVATIVE';
  initialEquityUsd: number;
  seed?: number;
}

export interface SimulationRunOutput {
  experimentId: string;
  datasetId: string;
  specStatus: 'CONFIGURED' | 'MISSING_SPEC_LIMITED';
  dataClass: 'DEMONSTRATION DATA' | 'HISTORICAL_UPLOAD';
  limitations: string[];
  config: SimulationConfig;
  trades: SimulatedTradeRecord[];
  performance: ExecutionPerformanceSummary;
  equityCurve: Array<{ tradeNo: number; ts: number; grossEquity: number; netEquity: number; cumulativeR: number }>;
  reproducibilityHash: string;
  modelVersion: string;
  executedAt: string;
}

export interface Emp007TestExecutionRecord {
  testId: string;
  category: string;
  objective: string;
  inputDataset: string;
  expectedResult: string;
  actualResult: string;
  evidence: string;
  executionTimestamp: string;
  softwareVersion: string;
  status: 'PASS' | 'FAIL' | 'NOT RUN' | 'BLOCKED';
}

export interface InstitutionalPeerContract {
  contractId: string;
  sourceId: string;
  destinationId: string;
  messageId: string;
  timestamp: string;
  dataVersion: string;
  schemaVersion: string;
  ruleVersion: string;
  peerAvailability: 'CONNECTED_INTERNAL' | 'NOT CONFIGURED';
  payload: Record<string, unknown>;
  qualityStatus: 'VALID' | 'DEGRADED' | 'LIMITED';
  limitations: string[];
}
