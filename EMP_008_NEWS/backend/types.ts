/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME (V3.0)
 * Official Domain Types, Contracts & Schema Specifications
 * Market: XAUUSD ONLY | Primary TF: M15 | Supporting TF: H1, H4
 * Authority: Analytical & Evidentiary Intelligence ONLY — Zero Trading / Risk Authority
 */

export type Emp008OfficialStatus =
  | 'DESIGNED'
  | 'IMPLEMENTED'
  | 'DATA-CONNECTED'
  | 'TESTED'
  | 'INTEGRATED'
  | 'AUDITED'
  | 'APPROVED';

export type Emp008Role =
  | 'SYSTEM_ADMIN'
  | 'EMPLOYEE_OPERATOR'
  | 'MANAGER_READER'
  | 'AUDITOR_READ_ONLY'
  | 'RESEARCHER'
  | 'SERVICE_ACCOUNT';

export type SourceConnectionStatus =
  | 'UNVERIFIED'
  | 'PUBLIC_WEB_VERIFIED'
  | 'API_DOCUMENTED'
  | 'ACCESS_PENDING'
  | 'CONNECTED'
  | 'DEGRADED'
  | 'DISCONNECTED'
  | 'LICENSE_RESTRICTED';

export type EventReleaseStatus =
  | 'SCHEDULED'
  | 'RELEASED'
  | 'DELAYED'
  | 'RESCHEDULED'
  | 'CANCELLED'
  | 'UNKNOWN';

export type NewsVerificationStatus =
  | 'VERIFIED'
  | 'OFFICIAL SCHEDULED'
  | 'REPORTED'
  | 'UNCONFIRMED'
  | 'CORRECTED'
  | 'CANCELLED'
  | 'DELAYED'
  | 'UNKNOWN';

export type SourceConfidenceClass =
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'INSUFFICIENT EVIDENCE';

export type PointInTimeStatus =
  | 'COMPLETE'
  | 'PARTIAL'
  | 'POINT_IN_TIME_INCOMPLETE'
  | 'UNVERIFIABLE';

export type NewsImportanceLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type AlertDeliveryStatus =
  | 'CREATED'
  | 'QUEUED'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'RETRY_PENDING'
  | 'CANCELLED';

export type Emp008LayerId =
  | 'L01_SOURCE_INTELLIGENCE'
  | 'L02_ECONOMIC_CALENDAR'
  | 'L03_NEWS_VERIFICATION'
  | 'L04_SURPRISE_MACRO'
  | 'L05_POINT_IN_TIME'
  | 'L06_GOLD_REACTION'
  | 'L07_ALERTING'
  | 'L08_MEMORY_GOVERNANCE';

export type Emp008ReportCategory =
  | 'DAILY_ECONOMIC_INTELLIGENCE'
  | 'HIGH_IMPACT_ALERT'
  | 'POST_NEWS_IMPACT'
  | 'WEEKLY_INTELLIGENCE';

export interface Emp008ValidationIssue {
  code: string;
  field: string;
  message: string;
  severity: 'ERROR' | 'WARNING';
}

export interface Emp008EngineResult<O = Record<string, unknown>> {
  ok: boolean;
  engineId: string;
  engineName: string;
  layer: Emp008LayerId;
  version: string;
  status: 'EXECUTED' | 'REJECTED' | 'NOT_COMPUTABLE' | 'INSUFFICIENT_EVIDENCE' | 'BLOCKED';
  issues: Emp008ValidationIssue[];
  limitations: string[];
  output: O | null;
  deterministicHash: string;
  executedAt: string;
}

export interface Emp008EngineDescriptor<I = Record<string, unknown>, O = Record<string, unknown>> {
  engineId: string;
  engineNumber: number;
  layer: Emp008LayerId;
  engineName: string;
  version: string;
  description: string;
  inputSchema: Record<string, string>;
  validationRules: string[];
  outputSchema: Record<string, string>;
  errorStates: string[];
  requiredPermissions: Emp008Role[];
  testCoverage: string[];
  dependencies: string[];
  validateInput: (input: I) => Emp008ValidationIssue[];
  process: (input: I) => Emp008EngineResult<O>;
}

export interface SourceRegistryEntry {
  providerId: string;
  providerName: string;
  officialUrl: string;
  apiBaseUrl: string;
  documentationUrl: string;
  dataCategory:
    | 'OFFICIAL_AUTHORITY'
    | 'CENTRAL_BANK'
    | 'GOVERNMENT_STATISTICAL'
    | 'OFFICIAL_DATABASE'
    | 'LICENSED_NEWS_PROVIDER'
    | 'LICENSED_MARKET_DATA'
    | 'RESEARCH_DATASET'
    | 'USER_SUPPLIED_FILE';
  accessMethod: 'REST_JSON' | 'XML_FEED' | 'CSV_BULK' | 'WEBSOCKET' | 'FILE_UPLOAD';
  authMethod: 'NONE_PUBLIC' | 'API_KEY_HEADER' | 'API_KEY_QUERY' | 'OAUTH2_BEARER' | 'MANUAL_UPLOAD';
  subscriptionRequirement: string;
  licenseStatus: 'PUBLIC_OPEN' | 'API_KEY_REQUIRED' | 'COMMERCIAL_LICENSE_REQUIRED' | 'INTERNAL_DEMO_ONLY';
  redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION' | 'INTERNAL_RESEARCH_ONLY' | 'RESTRICTED';
  historicalCoverage: string;
  updateFrequency: string;
  publicationTimezone: string;
  revisionPolicy: string;
  rateLimits: string;
  lastSuccessfulRetrieval: string | null;
  lastFailedRetrieval: string | null;
  lastHttpStatus: number | null;
  lastDataValidation: string | null;
  evidenceReference: string | null;
  connectionStatus: SourceConnectionStatus;
}

export interface CanonicalEventRecord {
  eventId: string;
  canonicalEventId: string;
  eventName: string;
  country: string;
  currency: string;
  indicatorId: string;
  referencePeriod: string;
  scheduledAt: string; // UTC ISO
  originalTimezone: string;
  utcTime: string;
  localTime: string;
  actual: number | null;
  consensus: number | null;
  previous: number | null;
  revisedPrevious: number | null;
  importance: NewsImportanceLevel;
  releaseStatus: EventReleaseStatus;
  officialSource: string;
  lastUpdate: string;
  cancellationStatus: 'NONE' | 'CANCELLED' | 'POSTPONED_INDEFINITELY';
  reschedulingHistory: Array<{ fromTs: string; toTs: string; reason: string; recordedAt: string }>;
  dataClass: 'DEMONSTRATION DATA' | 'OFFICIAL_IMPORT' | 'LIVE_ADAPTER';
  pitStatus: PointInTimeStatus;
  unit: string;
}

export interface TemporalEnvelope {
  scheduledAt: string | null;
  eventAt: string | null;
  publishedAt: string | null;
  publisherTimezone: string;
  retrievedAt: string | null;
  verifiedAt: string | null;
  availableAt: string | null;
  updatedAt: string | null;
  revisionAvailableAt: string | null;
  systemRecordedAt: string;
}

export interface NewsVerificationRecord {
  newsId: string;
  canonicalEventId: string;
  headline: string;
  publisher: string;
  originalPublisher: string;
  originalUrl: string;
  originalSourceId: string;
  publicationTimestamp: string;
  eventTimestamp: string | null;
  retrievalTimestamp: string;
  availabilityTimestamp: string;
  verificationTimestamp: string | null;
  updateTimestamp: string;
  language: string;
  category: string;
  verificationStatus: NewsVerificationStatus;
  sourceConfidence: SourceConfidenceClass;
  confirmationSources: string[];
  conflictingReports: Array<{ conflictingNewsId: string; claim: string; source: string; detectedAt: string }>;
  correctionHistory: Array<{ versionId: string; previousStatus: NewsVerificationStatus; note: string; correctedAt: string }>;
  contentHash: string;
  versionId: string;
  fullContextText: string;
  isDemonstrationData: boolean;
}

export interface EconomicIndicatorSpec {
  indicatorId: string;
  name: string;
  officialDefinition: string;
  unit: string;
  frequency: string;
  releaseAuthority: string;
  seasonalAdjustment: 'SA' | 'NSA' | 'NOT_APPLICABLE';
  referencePeriodConvention: string;
  revisionPolicy: string;
  historicalCoverage: string;
  calculationMethod: string;
  knownLimitations: string;
}

export interface EventWindowReturnMetrics {
  windowName: 'IMMEDIATE' | 'SHORT_TERM' | 'EXTENDED' | 'DELAYED' | 'REVERSAL';
  offsetStartMin: number;
  offsetEndMin: number;
  simpleReturnPct: number | null;
  logReturnPct: number | null;
  usdReturnPct: number | null;
  nominalYieldBps: number | null;
  realYieldBps: number | null;
  volatilityRatio: number | null;
  spreadExpansionPct: number | null;
  missingBars: number;
}

export interface XauusdEventStudyResult {
  studyId: string;
  eventId: string;
  newsId: string | null;
  indicatorId: string;
  publicationTimestamp: string;
  availabilityTimestamp: string;
  consensusSnapshot: number | null;
  actualValue: number | null;
  surprise: number | null;
  standardizedSurprise: number | null;
  preEventBaselinePrice: number | null;
  priceSource: string;
  priceType: 'SPOT_MID' | 'CFD_MID' | 'FUTURES_SETTLE';
  interval: 'M15' | 'H1' | 'H4';
  windows: EventWindowReturnMetrics[];
  confoundingEvents: Array<{ eventId: string; eventName: string; deltaMinutes: number }>;
  sampleSize: number;
  excludedObservations: number;
  meanImmediateReturnPct: number | null;
  medianImmediateReturnPct: number | null;
  robustStdErrorPct: number | null;
  bootstrapCi95: [number, number] | null;
  tStat: number | null;
  rawPValue: number | null;
  holmBonferroniAdjustedP: number | null;
  statisticallyMeaningful: boolean;
  negativeFindingReason: string | null;
  oosConsistencySignMatch: boolean | null;
  sensitivityDeltaPct: number | null;
  pitStatus: PointInTimeStatus;
  datasetVersion: string;
  codeVersion: string;
  reproducibilityHash: string;
  approvalStatus: 'UNREVIEWED' | 'PENDING_AUDIT' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}

export interface NewsAlertRecord {
  alertId: string;
  eventId: string;
  newsId: string | null;
  importance: NewsImportanceLevel;
  sourceConfidence: SourceConfidenceClass;
  verificationStatus: NewsVerificationStatus;
  scheduledTime: string;
  availabilityTime: string;
  source: string;
  reason: string;
  potentialRisk: string;
  dataLimitations: string;
  createdAt: string;
  deliveredAt: string | null;
  deliveryStatus: AlertDeliveryStatus;
  retryCount: number;
  idempotencyKey: string;
}

export interface InstitutionalNewsContractPayload {
  contractId: string;
  contractVersion: string;
  senderId: 'EMP-008';
  receiverId:
    | 'MGR-001'
    | 'MGR-002'
    | 'MGR-003'
    | 'MGR-004'
    | 'EMP-001'
    | 'EMP-002'
    | 'EMP-003'
    | 'EMP-004'
    | 'EMP-005'
    | 'EMP-006'
    | 'EMP-007'
    | 'EMP-009'
    | 'EMP-010'
    | 'EMP-014'
    | 'EMP-015';
  purpose: string;
  eventId: string;
  newsId: string | null;
  sourceId: string;
  verificationStatus: NewsVerificationStatus;
  publicationTime: string;
  availabilityTime: string;
  importance: NewsImportanceLevel;
  sourceConfidence: SourceConfidenceClass;
  economicSurprise: number | null;
  observedMarketReaction: Record<string, unknown>;
  historicalEvidence: Record<string, unknown>;
  datasetVersion: string;
  uncertainty: string;
  dataLimitations: string[];
  authorityNotice: string;
  payloadHash: string;
  deliveryState: 'DISPATCHED' | 'DELIVERED' | 'PENDING_CONSUMER';
  acceptanceStatus: 'ACCEPTED_CONTEXT_ONLY' | 'AWAITING_ACK' | 'REJECTED';
  createdAt: string;
}

export interface Emp008TestExecutionRecord {
  testId: string;
  category: 'MANDATORY_30' | 'SECURITY_OPERATIONAL';
  objective: string;
  inputSummary: string;
  expectedResult: string;
  actualResult: string;
  evidence: string;
  executionTimestamp: string;
  softwareVersion: string;
  status: 'PASS' | 'FAIL' | 'NOT TESTED';
}
