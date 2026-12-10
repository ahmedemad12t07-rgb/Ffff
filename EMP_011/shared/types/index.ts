/**
 * EMP-011 – SUPREME CAPITAL MANAGEMENT SPECIALIST (Version 4.0)
 * Strict TypeScript Domain & API Contracts
 */
import type { RiskDecisionOutcome } from '../constants/index.ts';

export type AccountVerificationStatus = 'VERIFIED' | 'ACCOUNT_SPECIFICATION_UNVERIFIED' | 'INVALID';
export type PolicyStatus = 'APPROVED' | 'DRAFT' | 'RISK_POLICY_NOT_CONFIGURED' | 'SUPERSEDED';
export type ProtectionLevelCode =
  | 'LEVEL_1_NORMAL'
  | 'LEVEL_2_CAUTION'
  | 'LEVEL_3_RESTRICTED'
  | 'LEVEL_4_HALTED'
  | 'LEVEL_5_CRITICAL_ESCALATION';

export type GateStatus = 'PASSED' | 'FAILED' | 'BLOCKED' | 'NOT_RUN';
export type TestStatus = 'PASS' | 'FAIL' | 'BLOCKED';

export interface AccountProfileSnapshot {
  accountId: string;
  accountType: 'CENT' | 'STANDARD' | 'DEMO' | 'UNKNOWN';
  brokerAccountType: string;
  accountCurrency: string;
  displayCurrency: string;
  displayUnit: string;
  moneyScale: string | null; // Decimal string; null until broker evidence confirms
  centConversionVerified: boolean;
  centVerificationSource: string | null;
  centVerificationStatus: AccountVerificationStatus;
  balance: string;
  equity: string;
  credit: string;
  freeMargin: string;
  usedMargin: string;
  realizedPnlToday: string;
  floatingPnl: string;
  peakEquity: string;
  dailyStartingEquity: string;
  dailyResetTimezone: string;
  consecutiveLosses: number;
  leverage: number;
  accountStatus: 'ACTIVE' | 'READ_ONLY' | 'HALTED' | 'UNVERIFIED' | 'NOT_ESTABLISHED';
  broker: string;
  platform: string;
  accountUnitConvention: string;
  timestampUtc: string;
  source: string;
  version: number;
}

export interface BrokerSpecificationSnapshot {
  specId: string;
  symbol: string;
  contractSize: string;
  tickSize: string;
  tickValue: string;
  profitCurrency: string;
  marginCurrency: string;
  contractCurrency: string;
  minVolume: string;
  maxVolume: string;
  volumeStep: string;
  marginRequirementMode: 'LEVERAGE_BASED' | 'FIXED_PER_LOT' | 'PERCENTAGE';
  marginRateOrLeverage: string;
  initialMarginPerLot: string | null;
  stopLevelPoints: string;
  commissionModel: 'NONE' | 'PER_LOT_ROUND_TURN' | 'PER_LOT_PER_SIDE' | 'FIXED_PER_TRADE' | 'TIERED';
  commissionValue: string;
  tieredCommissionRules?: Array<{ minLots: string; maxLots: string; ratePerLot: string }>;
  swapLongPerLot: string;
  swapShortPerLot: string;
  swapMode: 'POINTS' | 'CURRENCY' | 'PERCENTAGE';
  tradingSessions: Array<{ session: string; openUtc: string; closeUtc: string }>;
  contractCalculationMode: 'FOREX_CFD' | 'METALS_CFD' | 'FUTURES';
  executionSpecification: string;
  source: string;
  verified: boolean;
  verificationTimestampUtc: string;
  version: string;
}

export interface CurrencyRateSnapshot {
  pair: string;
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  direction: 'DIRECT_MULTIPLY' | 'INVERSE_DIVIDE' | 'IDENTITY_1_TO_1';
  source: string;
  timestampUtc: string;
  maxAgeSeconds: number;
}

export interface RiskPolicyRecord {
  policyId: string;
  version: string;
  status: PolicyStatus;
  riskBaseMode: 'BALANCE' | 'EQUITY' | 'MIN_BALANCE_EQUITY';
  riskPerTradePct: string;
  dailyRiskLimitPct: string;
  maxOpenRiskPct: string;
  maxDailyDrawdownPct: string;
  maxTotalDrawdownPct: string;
  maxMarginUtilizationPct: string;
  minFreeMarginAmount: string;
  minMarginLevelPct: string;
  maxConsecutiveLosses: number;
  maxPortfolioExposureLots: string;
  maxGrossExposureBase: string;
  emergencyStopThresholdPct: string;
  dailyResetTimezone: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAtUtc: string | null;
  createdAtUtc: string;
  rationale: string;
}

export interface MarketPriceSnapshot {
  symbol: string;
  bid: string;
  ask: string;
  spreadPoints: string;
  timestampUtc: string;
  source: string;
  maxAgeSeconds: number;
  isDemo: boolean;
}

export interface OpenPositionRecord {
  positionId: string;
  symbol: string;
  direction: 'BUY' | 'SELL';
  volumeLots: string;
  entryPrice: string;
  currentPrice: string;
  stopLoss: string | null;
  takeProfit: string | null;
  floatingPnl: string;
  usedMargin: string;
  swapAccrued: string;
  commissionPaid: string;
  openedAtUtc: string;
}

export interface PendingOrderRecord {
  orderId: string;
  symbol: string;
  direction: 'BUY' | 'SELL';
  orderType: 'BUY_LIMIT' | 'SELL_LIMIT' | 'BUY_STOP' | 'SELL_STOP';
  volumeLots: string;
  entryPrice: string;
  stopLoss: string | null;
  takeProfit: string | null;
  createdAtUtc: string;
}

export interface ProposedTradeInput {
  requestId: string;
  idempotencyKey?: string;
  strategyId?: string;
  submittedBy?: string;
  symbol: string;
  direction: 'BUY' | 'SELL';
  entryPrice: string;
  stopLoss: string;
  takeProfit?: string | null;
  requestedRiskPct?: string;
  requestedVolumeLots?: string;
  estimatedSlippagePoints?: string;
  expectedHoldingDays?: number;
  spreadIncludedInEntryExit?: boolean;
  historicalObservations?: Array<{ pnl: string; timestampUtc: string; sourceVerified: boolean }>;
  decisionTtlSeconds?: number;
}

export interface EngineExecutionResult<T = object> {
  engineId: string;
  engineName: string;
  executedAtUtc: string;
  status: 'OK' | 'WARNING' | 'BLOCKED' | 'FAILED';
  warnings: string[];
  errors: string[];
  data: T;
  formulaVersion: string;
}

export interface PositionSizingResult {
  valid: boolean;
  rejectedReason: string | null;
  riskBudgetAmount: string;
  stopDistancePrice: string;
  tickCount: string;
  tickValueAccountCurrency: string;
  spreadCostPerLot: string;
  commissionCostPerLot: string;
  slippageCostPerLot: string;
  swapCostPerLot: string;
  estimatedLossPerLot: string;
  rawVolumeLots: string;
  flooredVolumeLots: string;
  solverMethod: 'LINEAR_ANALYTICAL' | 'DISCRETE_STEP_SOLVER';
  recalculatedTotalLoss: string;
  recalculatedRiskPct: string;
  postRoundExceedsBudget: boolean;
  crossCheckTotalLoss: string;
  crossCheckDelta: string;
}

export interface RiskDecisionRecord {
  decisionId: string;
  idempotencyKey: string | null;
  requestId: string;
  decision: RiskDecisionOutcome;
  protectionLevel: ProtectionLevelCode;
  reasonCodes: string[];
  reasonSummary: string;
  validatedInputsHash: string;
  accountSnapshotRef: string;
  brokerSpecVersion: string;
  policyVersion: string;
  softwareVersion: string;
  formulaVersion: string;
  calculationResults: Record<string, unknown>;
  independentCrossCheckPassed: boolean;
  issuedAtUtc: string;
  expiresAtUtc: string;
  auditRef: string;
}

export interface AuditEventRecord {
  seqId?: number;
  eventId: string;
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
  prevHash: string;
  recordHash: string;
  createdAtUtc: string;
}

export interface InstitutionalReportRecord {
  reportId: string;
  reportCode: string;
  reportTitleEn: string;
  reportTitleAr: string;
  timestampUtc: string;
  source: string;
  accountSnapshotRef: string;
  brokerSpecVersion: string;
  riskPolicyVersion: string;
  calculationVersion: string;
  findings: Array<{ key: string; label: string; value: string; severity: 'INFO' | 'WARN' | 'CRITICAL' }>;
  warnings: string[];
  limitations: string[];
  evidenceReferences: string[];
  reportHash: string;
}

export interface AcceptanceGateResult {
  gateNumber: number;
  code: string;
  nameEn: string;
  nameAr: string;
  status: GateStatus;
  evidence: string;
  blockerDependency: string | null;
  evaluatedAtUtc: string;
}

export interface TestCaseExecutionRecord {
  testId: string;
  objective: string;
  category: 'UNIT' | 'INTEGRATION' | 'REGRESSION' | 'SECURITY' | 'PROPERTY';
  inputSummary: string;
  expectedResult: string;
  actualResult: string;
  status: TestStatus;
  evidence: string;
  executedAtUtc: string;
  softwareVersion: string;
}
