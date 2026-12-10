/**
 * EMP-012 – Canonical Domain Types
 * Every metric carries status, provenance, formulas, assumptions, units, and warnings.
 */

export type CalculationStatus = 'CALCULATED' | 'BLOCKED' | 'FAILED' | 'UNKNOWN';
export type CostProvenanceTag = 'ACTUAL' | 'ESTIMATED' | 'ASSUMED' | 'MISSING';
export type DataScopeMode = 'BACKTEST' | 'DEMO' | 'MIXED_BLOCKED';
export type VerificationVerdict = 'PASS' | 'FAIL' | 'WARN' | 'BLOCKED' | 'NOT_RUN';
export type AsyncJobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface XauusdCentAccountSpec {
  specId: string;
  brokerName: string;
  accountType: 'CENT' | 'STANDARD' | 'UNKNOWN';
  accountCurrency: 'USC' | 'USD' | 'EUR' | 'UNKNOWN';
  instrument: 'XAUUSD';
  contractSizeOz: number | null;
  tickSize: number | null;
  tickValueAccount: number | null;
  pipSize: number | null;
  pipValuePerLotAccount: number | null;
  centConversionFactor: number | null;
  verifiedSource: string;
  verifiedAtIso: string | null;
  isVerified: boolean;
  validationStatus: 'VERIFIED' | 'BLOCKED_UNVERIFIED';
  blockingReasons: string[];
  specHash: string;
}

export interface RawTradeInput {
  tradeId?: string | number;
  strategyId?: string;
  symbol?: string;
  timeframe?: string;
  side?: string;
  openTime?: string | number;
  closeTime?: string | number;
  featureAvailableTime?: string | number;
  signalTime?: string | number;
  openPrice?: number | string;
  closePrice?: number | string;
  stopLoss?: number | string | null;
  takeProfit?: number | string | null;
  volumeLots?: number | string;
  grossPnl?: number | string;
  netPnl?: number | string;
  commission?: number | string | null;
  swap?: number | string | null;
  spreadCost?: number | string | null;
  slippageCost?: number | string | null;
  costTag?: string;
  initialRiskAmount?: number | string | null;
  equityBefore?: number | string | null;
  equityAfter?: number | string | null;
  regimeTag?: string | null;
  sessionTag?: string | null;
  volatilityBucket?: string | null;
  dataScope?: string;
  datasetCurrency?: string;
}

export interface NormalizedTradeRecord {
  tradeId: string;
  strategyId: string;
  symbol: 'XAUUSD';
  timeframe: 'M15' | 'H1' | 'H4' | string;
  side: 'BUY' | 'SELL';
  openTs: number;
  closeTs: number;
  openTimeIso: string;
  closeTimeIso: string;
  featureAvailableTs: number;
  signalTs: number;
  openPrice: number;
  closePrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  volumeLots: number;
  grossPnl: number;
  netPnl: number;
  commission: number | null;
  swap: number | null;
  spreadCost: number | null;
  slippageCost: number | null;
  totalExplicitCost: number | null;
  costProvenance: CostProvenanceTag;
  initialRiskAmount: number | null;
  rMultiple: number | null;
  returnPct: number | null;
  equityBefore: number | null;
  equityAfter: number | null;
  regimeTag: string | null;
  sessionTag: string | null;
  volatilityBucket: string | null;
  dataScope: 'BACKTEST' | 'DEMO';
  accountCurrency: string;
  holdingMinutes: number;
  isPartialExit: boolean;
}

export interface NormalizedCandleRecord {
  ts: number;
  timeIso: string;
  timeframe: string;
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  spreadPoints: number | null;
}

export interface DatasetCleaningIssue {
  rowIndex: number;
  tradeId?: string;
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
}

export interface DatasetValidationReport {
  validForImport: boolean;
  totalInputRows: number;
  acceptedRows: number;
  rejectedRows: number;
  duplicateTradeIds: string[];
  invalidTimestampsCount: number;
  invalidOhlcCount: number;
  currencyMismatchesCount: number;
  missingCostRowsCount: number;
  partialFillGroupsCount: number;
  mixedScopesDetected: boolean;
  detectedDataScopes: string[];
  issues: DatasetCleaningIssue[];
  fileSha256: string;
  normalizedSha256: string;
}

export interface QuantitativeDatasetRecord {
  datasetId: string;
  version: number;
  name: string;
  strategyId: string;
  instrument: 'XAUUSD';
  timeframe: 'M15' | 'H1' | 'H4' | string;
  dataScope: 'BACKTEST' | 'DEMO';
  accountCurrency: string;
  initialEquity: number;
  specId: string;
  rawFileHash: string;
  datasetHash: string;
  tradeCount: number;
  startTimeIso: string;
  endTimeIso: string;
  costQualitySummary: {
    actualCount: number;
    estimatedCount: number;
    assumedCount: number;
    missingCount: number;
  };
  validationReport: DatasetValidationReport;
  trades: NormalizedTradeRecord[];
  candles?: NormalizedCandleRecord[];
  createdBy: string;
  createdAtIso: string;
}

export interface EngineAssumption {
  key: string;
  description: string;
  satisfied: boolean | 'UNKNOWN';
  impactIfViolated: string;
}

export interface EngineOutputEnvelope<T = Record<string, unknown>> {
  engineId: string;
  engineCode: string;
  engineName: string;
  status: CalculationStatus;
  unit: string;
  precisionDecimals: number;
  dataBasis: 'NET' | 'GROSS' | 'BOTH' | 'NA';
  sampleSize: number;
  formulaDescription: string;
  assumptions: EngineAssumption[];
  edgeCasesTriggered: string[];
  warnings: string[];
  blockingReasons: string[];
  reproducibilityHash: string;
  computedAtIso: string;
  metrics: T;
}

export interface MonteCarloConfig {
  mode: 'IID_BOOTSTRAP' | 'CIRCULAR_BLOCK_BOOTSTRAP' | 'STATIONARY_BLOCK_BOOTSTRAP' | 'PARAMETRIC_NORMAL' | 'PARAMETRIC_STUDENT_T';
  iterations: number;
  horizonTrades: number;
  seed: number;
  initialCapital: number;
  blockLength?: number;
  ruinThresholdsPct?: number[];
  costMultiplier?: number;
  studentTDf?: number;
  slippageShockExtraPerTrade?: number;
}

export interface SimulationJobRecord {
  jobId: string;
  datasetId: string;
  strategyId: string;
  jobType: 'MONTE_CARLO' | 'WALK_FORWARD' | 'STRESS_SUITE' | 'FULL_30_ENGINE_RUN';
  status: AsyncJobStatus;
  progressPct: number;
  seed: number;
  configJson: string;
  resultJson: string | null;
  errorMessage: string | null;
  requestedBy: string;
  createdAtIso: string;
  updatedAtIso: string;
  completedAtIso: string | null;
}

export interface GateEvaluationRecord {
  gateId: string;
  name: string;
  automatedStatus: VerificationVerdict;
  measuredValue: string;
  thresholdRule: string;
  approvingAuthority: 'MGR-003' | 'MGR-004' | 'CEO-001';
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  approvedBy: string | null;
  approvedRole: string | null;
  decisionNote: string | null;
  decidedAtIso: string | null;
}

export interface InstitutionalIntegrationStatus {
  unitId: string;
  unitName: string;
  direction: 'INBOUND' | 'OUTBOUND' | 'BIDIRECTIONAL';
  connectionStatus: 'CONNECTED' | 'READY' | 'NOT_CONNECTED' | 'BLOCKED';
  schemaVersion: string;
  lastExchangeIso: string | null;
  summary: string;
}

export interface QuantitativeAlertRecord {
  alertId: string;
  datasetId: string;
  strategyId: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | 'BLOCKER';
  sourceEngine: string;
  title: string;
  message: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  createdAtIso: string;
  acknowledgedBy: string | null;
}

export interface QuantitativeReportRecord {
  reportId: string;
  datasetId: string;
  strategyId: string;
  reportType: 'EXECUTIVE_SUMMARY' | 'FULL_STATISTICAL_DOSSIER' | 'MONTE_CARLO_RUIN' | 'INDEPENDENT_RECALCULATION' | 'GATE_SUBMISSION';
  title: string;
  datasetHash: string;
  specHash: string;
  codeVersion: string;
  reportHash: string;
  payload: Record<string, unknown>;
  createdBy: string;
  createdAtIso: string;
}

export interface Emp012AuditEvent {
  auditId: string;
  sequenceNo: number;
  actorId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  outcome: 'SUCCESS' | 'DENIED' | 'BLOCKED' | 'FAILED';
  detailsJson: string;
  prevHash: string;
  recordHash: string;
  createdAtIso: string;
}
