/**
 * EMP-013 – Canonical Institutional TypeScript Types (v2.0)
 * Covers all 21 Database Entities, 18 Engines, Broker Adapter Interfaces, and Telemetry.
 */
import type {
  Emp013ReportType,
  Emp013Role,
  HaltReason,
  HaltState,
  IntegrationStatus,
  OperatingMode,
  OrderState,
  ReconciliationOutcome,
} from '../config/constants.ts';

export interface EngineEnvelope<T> {
  engineCode: string;
  engineId: string;
  status: 'SUCCESS' | 'WARNING' | 'BLOCKED' | 'FAILED' | 'NOT_RUN';
  computedAtUtc: string;
  validationPassed: boolean;
  errors: string[];
  warnings: string[];
  metrics: T;
  evidenceHash: string;
}

export interface ContractSpecification {
  specId: string;
  symbol: 'XAUUSD';
  brokerName: string;
  accountType: 'CENT' | 'STANDARD';
  accountCurrency: string;
  contractSize: number;
  tickSize: number;
  tickValue: number;
  digits: number;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  stopLevelPoints: number;
  freezeLevelPoints: number;
  profitCalcRules: string;
  marginRequirementInitialPct: number;
  tradingSessions: string;
  source: string;
  isVerified: boolean;
  validationErrors: string[];
  specHash: string;
  createdAt: string;
}

export interface ExecutionTask {
  taskId: string;
  sourceUnit: string; // e.g. MGR-002 (never executed without credentials)
  strategyId: string;
  symbol: 'XAUUSD';
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  requestedVolume: number;
  referenceBid: number;
  referenceAsk: number;
  requestedPrice: number;
  requestedSl: number | null;
  requestedTp: number | null;
  requireSl: boolean;
  operatingMode: OperatingMode;
  specId: string;
  idempotencyKey: string;
  credentialsVerified: boolean;
  createdBy: string;
  createdAt: string;
}

export interface OrderRecord {
  orderId: string;
  taskId: string;
  idempotencyKey: string;
  brokerOrderId: string | null;
  symbol: 'XAUUSD';
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  operatingMode: OperatingMode;
  specId: string;
  state: OrderState;
  positionState: 'FLAT' | 'OPEN_PARTIAL' | 'OPEN_FULL' | 'CLOSED' | 'UNKNOWN';
  verificationState: 'UNVERIFIED' | 'RECONCILIATION_REQUIRED' | 'VERIFIED' | 'FAILED';
  requestedVolume: number;
  filledVolume: number;
  remainingVolume: number;
  weightedAvgFillPrice: number | null;
  referenceBid: number;
  referenceAsk: number;
  requestedPrice: number;
  requestedSl: number | null;
  actualSl: number | null;
  requestedTp: number | null;
  actualTp: number | null;
  rejectionCode: string | null;
  rejectionReason: string | null;
  lastError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrderEvent {
  eventId: string;
  orderId: string;
  taskId: string;
  previousState: OrderState | 'NONE';
  newState: OrderState;
  source: string;
  actor: string;
  reason: string;
  evidenceRef: string;
  timestampUtc: string;
}

export interface BrokerAcknowledgment {
  ackId: string;
  orderId: string;
  brokerOrderId: string;
  accepted: boolean;
  latencyMs: number;
  brokerTimestampUtc: string;
  receivedTimestampUtc: string;
  rawStatus: string;
  validSignature: boolean;
}

export interface ExecutionFill {
  executionId: string;
  orderId: string;
  brokerOrderId: string | null;
  fillVolume: number;
  fillPrice: number;
  fillTimestampUtc: string;
  brokerReference: string;
  commission: number;
  swap: number;
  accountCurrency: string;
  evidenceReference: string;
}

export interface PositionSnapshot {
  snapshotId: string;
  orderId: string | null;
  brokerPositionId: string;
  symbol: 'XAUUSD';
  side: 'BUY' | 'SELL';
  volume: number;
  openPrice: number;
  actualSl: number | null;
  actualTp: number | null;
  floatingPnl: number;
  accountCurrency: string;
  operatingMode: OperatingMode;
  capturedAtUtc: string;
}

export interface AccountSnapshot {
  snapshotId: string;
  operatingMode: OperatingMode;
  accountCurrency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  floatingPnl: number;
  consistent: boolean;
  discrepancyNote: string | null;
  capturedAtUtc: string;
}

export interface MarketSnapshot {
  snapshotId: string;
  symbol: 'XAUUSD';
  bid: number;
  ask: number;
  spreadPoints: number;
  source: string;
  operatingMode: OperatingMode;
  quoteTimestampUtc: string;
  stale: boolean;
}

export interface ExecutionCostRecord {
  costId: string;
  orderId: string;
  accountCurrency: string;
  spreadCost: number;
  slippageCost: number;
  commissionCost: number;
  swapCost: number;
  totalCost: number;
  slippagePoints: number;
  slippageDirection: 'ADVERSE' | 'FAVORABLE' | 'ZERO';
  calculatedAtUtc: string;
}

export interface ReconciliationRecord {
  reconciliationId: string;
  orderId: string;
  outcome: ReconciliationOutcome;
  internalStatus: OrderState;
  brokerOrderStatus: string | null;
  internalFilledVol: number;
  brokerExecutionVol: number;
  actualPositionVol: number;
  accountConsistent: boolean;
  discrepancies: string[];
  evidenceRef: string;
  reconciledAtUtc: string;
}

export interface ExecutionIncident {
  incidentId: string;
  orderId: string | null;
  engineCode: string;
  category: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'ACKNOWLEDGED' | 'ESCALATED' | 'RESOLVED';
  escalatedTo: string | null;
  title: string;
  description: string;
  evidenceRef: string;
  createdAtUtc: string;
  resolvedAtUtc: string | null;
  resolvedBy: string | null;
}

export interface EvidenceRecord {
  sequenceNo?: number;
  eventId: string;
  taskId: string;
  orderId: string;
  utcTimestamp: string;
  source: string;
  actor: string;
  previousState: string;
  newState: string;
  softwareVersion: string;
  evidenceReference: string;
  previousHash: string;
  integrityHash: string;
}

export interface HaltEvent {
  haltId: string;
  state: HaltState;
  reason: HaltReason;
  requestedBy: string;
  requestedRole: Emp013Role;
  appliedBy: string | null;
  appliedRole: Emp013Role | null;
  externalGatewayConfirmed: boolean;
  reviewedBy: string | null;
  resumedBy: string | null;
  note: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface SystemHealthRecord {
  healthId: string;
  operatingMode: OperatingMode;
  brokerStatus: 'CONNECTED' | 'DISCONNECTED' | 'DEGRADED' | 'NOT_CONFIGURED';
  latencyMs: number | null;
  lastHeartbeatUtc: string | null;
  reconnectCount: number;
  reconciliationRequiredAfterRecovery: boolean;
  detail: string;
  recordedAtUtc: string;
}

export interface AuditLogRecord {
  sequenceNo?: number;
  auditId: string;
  actorId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  outcome: 'SUCCESS' | 'BLOCKED' | 'FAILED';
  detailsJson: string;
  previousHash: string;
  eventHash: string;
  createdAtUtc: string;
}

export interface TestResultRecord {
  testId: string;
  category: string;
  title: string;
  expectedResult: string;
  actualResult: string;
  passOrFail: 'PASS' | 'FAIL' | 'NOT_RUN';
  evidence: string;
  remainingIssues: string;
  durationMs: number;
}

export interface TestRunRecord {
  runId: string;
  executedBy: string;
  executedRole: string;
  totalTests: number;
  passedCount: number;
  failedCount: number;
  notRunCount: number;
  passRatePct: number;
  results: TestResultRecord[];
  runHash: string;
  executedAtUtc: string;
}

export interface Emp013ReportRecord {
  reportId: string;
  reportType: Emp013ReportType;
  periodStartUtc: string;
  periodEndUtc: string;
  dataSource: string;
  recordCount: number;
  findings: Record<string, unknown>;
  unresolvedCases: string[];
  evidenceRefs: string[];
  limitations: string[];
  reportHash: string;
  generatedBy: string;
  generatedAtUtc: string;
}

export interface IntegrationContractRecord {
  unitId: string;
  name: string;
  role: string;
  status: IntegrationStatus;
  lastPayloadHash: string | null;
  lastDispatchedAtUtc: string | null;
  note: string;
}

export interface ExecutionKPIs {
  orderVerificationRatePct: number | null;
  reconciliationRatePct: number | null;
  duplicatePreventionRatePct: number | null;
  unknownResolutionAvgSec: number | null;
  brokerAvailabilityPct: number | null;
  avgSlippagePoints: number | null;
  missingEvidenceRatePct: number | null;
  incidentResolutionAvgSec: number | null;
  testPassRatePct: number | null;
}
