/**
 * EMP-015 – Testing, Statistics & Performance Engineer
 * Core TypeScript Contracts & Interfaces
 */
import type {
  CentContractSpec,
  Emp015DataClassification,
  Emp015DecisionState,
  Emp015MarketRegime,
  Emp015Timeframe,
} from '../config/constants.ts';

export interface Emp015CandleBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  spread?: number | null;
  dataSource: string;
  dataClassification: Emp015DataClassification;
  isSynthetic: boolean;
}

export interface StrategyConfigParams {
  versionTag: string;
  fastMa: number;
  slowMa: number;
  atrPeriod?: number;
  atrMultSl: number;
  rrRatio: number;
  rsiPeriod?: number;
  rsiMin?: number;
  rsiMax?: number;
  riskPerTradePct: number;
}

export interface CostModelConfig {
  spreadPips: number;
  commissionPerLotUsc: number;
  slippagePips: number;
  swapPerNightUsc: number;
}

export interface SimulatedTradeRecord {
  tradeNo: number;
  direction: 'BUY' | 'SELL';
  signalTs: number;
  entryTs: number;
  exitTs: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  lotSize: number;
  grossPnlUsc: number;
  spreadCostUsc: number;
  commissionCostUsc: number;
  slippageCostUsc: number;
  swapCostUsc: number;
  totalCostUsc: number;
  netPnlUsc: number;
  balanceAfterUsc: number;
  rMultiple: number;
  holdingMinutes: number;
  regime: Emp015MarketRegime;
}

export interface UnifiedPerformanceMetrics {
  status: 'OK' | 'NO_TRADE' | 'REQUEST_MORE_DATA';
  statusReason: string | null;
  accountCurrency: 'USC';
  initialBalanceUsc: number;
  finalBalanceUsc: number;
  netProfitUsc: number;
  grossProfitUsc: number;
  grossLossUsc: number; // Always <= 0
  grossTotalUsc: number; // grossProfitUsc + grossLossUsc
  profitFactor: number | null;
  profitFactorNote: string | null;
  expectancyUsc: number;
  riskRewardRatio: number;
  winRatePct: number;
  lossRatePct: number;
  averageWinUsc: number;
  averageLossUsc: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  exposurePct: number;
  avgHoldingMinutes: number;
  transactionCosts: {
    totalUsc: number;
    spreadUsc: number;
    commissionUsc: number;
    slippageUsc: number;
    swapUsc: number;
    doubleDeductionCheckPassed: boolean;
  };
  maxDrawdownUsc: number;
  maxDrawdownPct: number;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  calmarRatio: number | null;
  confidence95: {
    meanTradePnlLowUsc: number;
    meanTradePnlHighUsc: number;
    winRateLowPct: number;
    winRateHighPct: number;
  };
}

export interface LookAheadAuditResult {
  passed: boolean;
  violations: string[];
  checkedBars: number;
  checkedTrades: number;
  duplicateTimestamps: number;
  nonMonotonicTimestamps: number;
  futureTimestampBars: number;
  signalAfterEntryCount: number;
}

export interface SplitBoundaryAudit {
  inSampleRange: { startTs: number; endTs: number; barsCount: number };
  purgedBeforeValidation: number;
  validationRange: { startTs: number; endTs: number; barsCount: number };
  embargoBeforeOos: number;
  outOfSampleRange: { startTs: number; endTs: number; barsCount: number };
  temporalSeparationVerified: boolean;
}

export interface WalkForwardFoldResult {
  foldNo: number;
  trainBars: number;
  purgeBars: number;
  embargoBars: number;
  testBars: number;
  trainStartIso: string;
  trainEndIso: string;
  testStartIso: string;
  testEndIso: string;
  inSampleMetrics: UnifiedPerformanceMetrics;
  outOfSampleMetrics: UnifiedPerformanceMetrics;
  degradationPct: number | null;
}

export interface RegimeBreakdownRow {
  regime: Emp015MarketRegime;
  barsCount: number;
  tradeCount: number;
  netProfitUsc: number;
  winRatePct: number;
  profitFactor: number | null;
  maxDrawdownUsc: number;
  maxDrawdownPct: number;
}

export interface ParameterSensitivityCell {
  fastMa: number;
  slowMa: number;
  atrMultSl: number;
  rrRatio: number;
  tradeCount: number;
  netProfitUsc: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  status: 'OK' | 'NO_TRADE' | 'REQUEST_MORE_DATA';
}

export interface StressTestScenarioResult {
  scenarioName: string;
  spreadMultiplier: number;
  slippageMultiplier: number;
  effectiveSpreadPips: number;
  effectiveSlippagePips: number;
  metrics: UnifiedPerformanceMetrics;
  survivalPassed: boolean;
}

export interface MonteCarloResult {
  status: 'COMPLETED' | 'BLOCKED' | 'TIMEOUT_GUARD_PARTIAL' | 'NO_TRADE';
  seed: number;
  requestedPaths: number;
  completedPaths: number;
  horizonTrades: number;
  initialCapitalUsc: number;
  elapsedMs: number;
  timeoutLimitMs: number;
  resourceGuardTriggered: boolean;
  disclaimer: string;
  terminalBalanceQuantilesUsc: {
    min: number;
    p05: number;
    p25: number;
    p50: number;
    p75: number;
    p95: number;
    p99: number;
    max: number;
    mean: number;
  };
  netProfitQuantilesUsc: {
    p05: number;
    p50: number;
    p95: number;
    p99: number;
  };
  maxDrawdownPctQuantiles: {
    p50: number;
    p95: number;
    p99: number;
    worst: number;
  };
  maxDrawdownUscQuantiles: {
    p50: number;
    p95: number;
    p99: number;
    worst: number;
  };
  probabilityOfProfitPct: number;
  probabilityOf20PctDrawdownPct: number;
  histogramBuckets: Array<{
    rangeLabel: string;
    minUsc: number;
    maxUsc: number;
    count: number;
    pct: number;
  }>;
}

export interface Emp015EvaluationResult {
  experimentId: string;
  idempotencyKey: string;
  idempotentReplay: boolean;
  strategyId: string;
  strategyVersion: string;
  timeframe: Emp015Timeframe;
  dataClassification: Emp015DataClassification;
  dataSourceSummary: string;
  contractSpec: CentContractSpec;
  costModel: CostModelConfig;
  overallStatus: 'COMPLETED' | 'REQUEST_MORE_DATA' | 'NO_TRADE' | 'FAILED';
  approvalStatus: 'PENDING_INDEPENDENT_APPROVAL'; // EMP-015 never self-approves
  lookAheadAudit: LookAheadAuditResult;
  splitAudit: SplitBoundaryAudit | null;
  inSampleMetrics: UnifiedPerformanceMetrics | null;
  validationMetrics: UnifiedPerformanceMetrics | null;
  outOfSampleMetrics: UnifiedPerformanceMetrics | null;
  walkForwardFolds: WalkForwardFoldResult[];
  parameterSensitivity: {
    cells: ParameterSensitivityCell[];
    profitableCellsPct: number;
    stabilityScore: number;
  } | null;
  stressTests: StressTestScenarioResult[];
  regimeBreakdown: RegimeBreakdownRow[];
  monteCarlo: MonteCarloResult | null;
  warnings: string[];
  blockingReasons: string[];
  reproducibilityHash: string;
  createdAt: string;
}

export interface VersionComparisonResult {
  comparisonId: string;
  idempotencyKey: string;
  strategyId: string;
  timeframe: Emp015Timeframe;
  dataClassification: Emp015DataClassification;
  oldVersion: {
    versionTag: string;
    params: StrategyConfigParams;
    oosMetrics: UnifiedPerformanceMetrics;
    stressBase: StressTestScenarioResult | null;
    stressDouble: StressTestScenarioResult | null;
  };
  newVersion: {
    versionTag: string;
    params: StrategyConfigParams;
    oosMetrics: UnifiedPerformanceMetrics;
    stressBase: StressTestScenarioResult | null;
    stressDouble: StressTestScenarioResult | null;
  };
  deltas: {
    netProfitDeltaUsc: number;
    profitFactorDelta: number | null;
    maxDrawdownPctDelta: number;
    expectancyDeltaUsc: number;
    winRatePctDelta: number;
    tradeCountDelta: number;
  };
  verdict: 'NEW_IMPROVED_OOS' | 'NEW_DEGRADED_OR_REJECTED' | 'INCONCLUSIVE_INSUFFICIENT_DATA';
  notes: string[];
  createdAt: string;
}

export interface Emp015IntegrationStatus {
  unitId: string;
  label: string;
  status: 'CONNECTED' | 'PENDING' | 'BLOCKED';
  reason: string;
  checkedAt: string;
}

export interface Emp015TestExecutionRecord {
  testId: string;
  titleAr: string;
  titleEn: string;
  category: string;
  status: 'PASS' | 'FAIL' | 'NOT_RUN';
  evidence: string;
  durationMs: number;
  executedAt: string | null;
}
