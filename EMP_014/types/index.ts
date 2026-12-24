/**
 * EMP-014 – TypeScript Interfaces for all 21 Entity Tables & Engine Envelopes
 */
import type { EvidenceReliabilityClass, FindingSeverity, FindingState, Emp014ReportType } from '../config/constants.ts';

export interface AuditTaskRecord {
  taskId: string;
  targetUnit: string;
  auditScope: string;
  objective: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'BLOCKED';
  ownerUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditClaimRecord {
  claimId: string;
  taskId: string;
  claimText: string;
  sourceType: string;
  assertedBy: string;
  reliabilityClass: EvidenceReliabilityClass;
  status: 'PENDING_REVIEW' | 'VERIFIED' | 'DISPUTED' | 'UNSUPPORTED' | 'FALSE';
  ownerUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceRecord {
  evidenceId: string;
  taskId: string;
  claimId?: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  reliabilityClass: EvidenceReliabilityClass;
  fileHashSha256: string;
  storageUri: string;
  ownerUid: string;
  createdAt: string;
}

export interface AuditResultRecord {
  resultId: string;
  taskId: string;
  engineCode: string;
  passed: boolean;
  score: number;
  summary: string;
  detailsJson: string;
  evidenceRef: string;
  createdAt: string;
}

export interface AuditFindingRecord {
  findingId: string;
  taskId: string;
  unitId: string;
  title: string;
  description: string;
  severity: FindingSeverity;
  status: FindingState;
  correctiveAction: string;
  deadline: string;
  ownerUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface CorrectiveActionRecord {
  actionId: string;
  findingId: string;
  proposedAction: string;
  assignedOwner: string;
  deadline: string;
  status: 'PENDING' | 'APPROVED' | 'COMPLETED' | 'REJECTED';
  createdAt: string;
  updatedAt: string;
}

export interface RetestRecord {
  retestId: string;
  findingId: string;
  testId: string;
  passed: boolean;
  notes: string;
  testedBy: string;
  testedAt: string;
}

export interface AuditReportRecord {
  reportId: string;
  reportType: Emp014ReportType;
  reportHash: string;
  recordCount: number;
  payloadJson: string;
  generatedBy: string;
  createdAt: string;
}

export interface StrategyRecord {
  strategyId: string;
  version: string;
  hypothesis: string;
  netProfit: number;
  profitFactor: number;
  maxDrawdownPct: number;
  expectancy: number;
  tradeCount: number;
  ownerUid: string;
  createdAt: string;
}

export interface DatasetRecord {
  datasetId: string;
  instrument: 'XAUUSD';
  timeframe: string;
  candleCount: number;
  qualityStatus: 'VALID' | 'DEGRADED' | 'INVALID';
  datasetHash: string;
  ownerUid: string;
  createdAt: string;
}

export interface CalculationRecord {
  calculationId: string;
  formulaName: string;
  inputsJson: string;
  resultValue: number;
  precisionVerified: boolean;
  createdAt: string;
}

export interface SoftwareChangeRecord {
  changeId: string;
  commitHash: string;
  author: string;
  description: string;
  reviewedBy: string;
  status: 'APPROVED' | 'PENDING' | 'REJECTED';
  createdAt: string;
}

export interface AgentIndependenceRecord {
  agentId: string;
  agentName: string;
  tier: string;
  isolationScore: number;
  collusionRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  lastAudited: string;
}

export interface PermissionEventRecord {
  eventId: string;
  actorId: string;
  action: string;
  outcome: 'SUCCESS' | 'BLOCKED';
  detailsJson: string;
  createdAt: string;
}

export interface AuditEventRecord {
  sequenceNo?: number;
  eventId: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  previousHash: string;
  eventHash: string;
  createdAt: string;
}

export interface TestCaseRecord {
  testId: string;
  title: string;
  category: string;
  expectedOutcome: string;
  fixturePayload: string;
}

export interface TestExecutionRecord {
  executionId: string;
  testId: string;
  passed: boolean;
  actualResult: string;
  evidenceRef: string;
  executedAt: string;
}

export interface SystemSettingRecord {
  key: string;
  valueJson: string;
  updatedAt: string;
}

export interface IntegrationStatusRecord {
  unitId: string;
  status: 'CONNECTED' | 'NOT_CONFIGURED' | 'FAILED';
  lastPayloadHash: string | null;
  lastSuccess: string | null;
  errorDetails: string | null;
}

export interface EngineEnvelope<T> {
  engineCode: string;
  engineName: string;
  status: 'VERIFIED' | 'FAILED' | 'WARNING' | 'NOT_RUN';
  validationPassed: boolean;
  metrics: T;
  evidenceRef: string;
}
