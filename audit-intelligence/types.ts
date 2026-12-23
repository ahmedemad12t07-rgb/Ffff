export type AuditEvidenceStatus =
  | 'PRESENT'
  | 'CONNECTED'
  | 'FUNCTIONAL'
  | 'VERIFIED'
  | 'PARTIAL'
  | 'DEGRADED'
  | 'FAILED'
  | 'MISSING'
  | 'BLOCKED'
  | 'UNKNOWN';

export type RequirementCategory =
  | 'A_USER_ACTION_REQUIRED'
  | 'B_PROGRAMMING_REQUIRED'
  | 'C_EXTERNAL_SERVICE_REQUIRED'
  | 'D_CONFIGURATION_REQUIRED'
  | 'E_COMPLETED_VERIFIED'
  | 'F_BLOCKED_UNKNOWN';

export type AuditPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT';

export type AuditEntityTier =
  | 'EXECUTIVE'
  | 'DIRECTOR'
  | 'EMPLOYEE'
  | 'PROTECTED_SYSTEM'
  | 'INFRASTRUCTURE'
  | 'SELF_AUDIT';

export type ScanMode = 'QUICK' | 'FULL';

export interface AuditEvidence {
  source: string;
  checkedAt: string;
  method: 'FILE_INSPECTION' | 'SQLITE_READONLY' | 'ENV_PRESENCE_CHECK' | 'STATIC_CODE_ANALYSIS' | 'HASH_INTEGRITY' | 'CONFIG_PARSE' | 'INTERNAL_SELF_CHECK';
  actualResult: string;
  confidence: ConfidenceLevel;
  unableToVerifyReason?: string | null;
}

export interface CapabilityCheck {
  checkId: string;
  labelAr: string;
  labelEn: string;
  status: AuditEvidenceStatus;
  weight: number;
  category: RequirementCategory;
  detail: string;
  evidence: AuditEvidence;
}

export interface ReadinessBreakdown {
  scorePct: number | null;
  statusLabel: 'READY' | 'PARTIAL' | 'CRITICAL_GAPS' | 'NOT_ENOUGH_EVIDENCE';
  formulaDescription: string;
  totalChecks: number;
  evaluatedChecks: number;
  functionalCount: number;
  partialCount: number;
  failedCount: number;
  missingCount: number;
  blockedCount: number;
  unknownCount: number;
  verifiedCount: number;
}

export interface FileInspectionSummary {
  path: string;
  exists: boolean;
  sizeBytes: number;
  linesCount: number;
  sha256: string | null;
  mtimeMs: number;
  exportedSymbols: string[];
  envVarsReferenced: string[];
  todoMarkersCount: number;
  stubOrBlockedMarkers: string[];
  fromCache: boolean;
  lastScannedAt: string;
}

export interface EnvVarAuditEntry {
  name: string;
  present: boolean;
  purposeAr: string;
  beneficiaries: string[];
  officialUrl: string | null;
  whereToAdd: string;
  requiredForLive: boolean;
  isSecret: boolean;
  validationState: 'PRESENT_UNVERIFIED_LIVE' | 'MISSING' | 'PRESENT_DEFAULT_CONFIG';
}

export interface DataSourceAuditEntry {
  sourceId: string;
  providerName: string;
  ownerUnit: string;
  connectionStatus: AuditEvidenceStatus;
  rawStatus: string;
  envVarName: string | null;
  envVarPresent: boolean | null;
  officialUrl: string | null;
  lastRetrievalAt: string | null;
  lastHttpStatus: number | null;
  notes: string;
  evidence: AuditEvidence;
}

export interface AuditEntityReport {
  entityId: string;
  tier: AuditEntityTier;
  nameAr: string;
  nameEn: string;
  roleTitle: string;
  supervisorId: string | null;
  subordinates: string[];
  operationalStatusRaw: string;
  implementationStatusRaw: string;
  testStatusRaw: string;
  approvalStatusRaw: string;
  overallStatus: AuditEvidenceStatus;
  readOnlyBoundary: boolean;
  readiness: ReadinessBreakdown;
  responsibilities: string[];
  permissions: string[];
  enginesCount: number;
  filesInspected: FileInspectionSummary[];
  databaseTables: Array<{ table: string; exists: boolean; rowCount: number | null }>;
  envVars: EnvVarAuditEntry[];
  dataSources: DataSourceAuditEntry[];
  peerConnections: Array<{ peerId: string; direction: string; messageCount: number; status: AuditEvidenceStatus; note: string }>;
  checks: CapabilityCheck[];
  gapsSummaryAr: string[];
  unverifiedItemsAr: string[];
  lastScannedAt: string;
  taskCountLive: number;
}

export interface RequirementItem {
  taskId: string;
  canonicalKey: string;
  titleAr: string;
  requirementName: string;
  category: RequirementCategory;
  requirementType: 'API_KEY' | 'API_URL' | 'ENV_VAR' | 'EXTERNAL_ACCOUNT' | 'SUBSCRIPTION' | 'DATABASE' | 'CODE_CHANGE' | 'EXTERNAL_SERVICE' | 'CONFIGURATION' | 'TESTING' | 'PERMISSIONS' | 'DATA_FEED' | 'VERIFIED_CAPABILITY' | 'VERIFICATION_GAP';
  beneficiaries: string[];
  primaryEntityId: string;
  envVarName: string | null;
  nonSecretSuggestedValue: string | null;
  officialUrl: string | null;
  acquisitionStepsAr: string[];
  whereToAddAr: string;
  reasonAr: string;
  unlockedCapabilityAr: string;
  priority: AuditPriority;
  owner: 'USER' | 'ENGINEERING' | 'EXTERNAL_PROVIDER' | 'OPS_CONFIG' | 'NONE';
  status: AuditEvidenceStatus;
  registryState: 'OPEN' | 'STILL_OPEN' | 'RESOLVED_VERIFIED' | 'BLOCKED' | 'NOT_REQUIRED';
  firstDiscoveredAt: string;
  lastVerifiedAt: string;
  lastVerificationResult: string;
  evidence: AuditEvidence;
}

export interface EngineeringReport {
  reportId: string;
  entityId: string;
  affectedFunction: string;
  fileName: string;
  fullPath: string;
  symbolOrEngine: string;
  problemAr: string;
  technicalCauseAr: string;
  currentBehaviorAr: string;
  desiredBehaviorAr: string;
  requiredModificationAr: string;
  relevantCurrentCode: string | null;
  proposedCode: string | null;
  proposedCodeConfidence: 'CONFIDENT' | 'REQUIRES_DEEPER_INSPECTION';
  dependencies: string[];
  affectedFiles: string[];
  manualStepsAr: string[];
  requiredTestsAr: string[];
  expectedResultAr: string;
  priority: AuditPriority;
  discoveredAt: string;
  evidence: AuditEvidence;
}

export interface RootCauseFinding {
  findingId: string;
  titleAr: string;
  severity: AuditPriority;
  directCauseAr: string;
  rootCauseAr: string;
  evidenceList: string[];
  affectedFiles: string[];
  affectedEmployees: string[];
  affectedDirectors: string[];
  ceoImpactAr: string;
  institutionImpactAr: string;
  proposedSolutionAr: string;
  blockingRequirements: string[];
  discoveredAt: string;
}

export interface DependencyEdge {
  id: string;
  fromId: string;
  fromType: 'ENTITY' | 'ENGINE' | 'DATA_SOURCE' | 'ENV_VAR' | 'DATABASE' | 'PROTECTED_SYSTEM';
  toId: string;
  toType: 'ENTITY' | 'ENGINE' | 'DATA_SOURCE' | 'ENV_VAR' | 'DATABASE' | 'PROTECTED_SYSTEM';
  relation: 'SUPERVISES' | 'DEPENDS_ON_KEY' | 'DEPENDS_ON_SOURCE' | 'READS_TABLE' | 'COMMUNICATES_WITH' | 'MONITORS_READONLY';
  status: AuditEvidenceStatus;
  label: string;
}

export interface SelfAuditReport {
  auditedAt: string;
  modulePath: string;
  isolatedDbPath: string;
  readOnlyOnOperationalDb: boolean;
  externalAiCallsUsed: number;
  capabilitiesPresent: string[];
  missingFunctions: string[];
  inaccessibleSources: string[];
  technicalConstraints: string[];
  requiredTests: string[];
  diagnosticWeaknesses: string[];
  programmingNeeds: string[];
  integrationNeeds: string[];
  protectionIntegrityStatus: 'VERIFIED_INTACT' | 'BASELINE_INITIALIZED' | 'CHANGES_DETECTED';
  changedProtectedFiles: string[];
}

export interface AuditRunSummary {
  runId: string;
  mode: ScanMode;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  employeesScanned: number;
  directorsScanned: number;
  ceoStatus: AuditEvidenceStatus;
  protectedSystemsScanned: number;
  enginesOrFilesScanned: number;
  enginesFunctional: number;
  enginesMissingOrPartial: number;
  errorsDiscovered: number;
  userActionCount: number;
  programmingCount: number;
  externalServiceCount: number;
  configurationCount: number;
  completedVerifiedCount: number;
  blockedUnknownCount: number;
  institutionalReadinessPct: number | null;
  institutionalReadinessLabel: string;
  filesReusedFromCache: number;
  filesFreshlyScanned: number;
  dbTablesCount: number;
  sqliteReadOnlyVerified: boolean;
}

export interface InstitutionalAuditSnapshot {
  run: AuditRunSummary;
  entities: AuditEntityReport[];
  requirements: RequirementItem[];
  engineeringReports: EngineeringReport[];
  rootCauses: RootCauseFinding[];
  dependencyEdges: DependencyEdge[];
  selfAudit: SelfAuditReport;
  unaccessibleSystems: Array<{ target: string; reasonAr: string }>;
  protectionIntegrity: {
    status: 'VERIFIED_INTACT' | 'BASELINE_INITIALIZED' | 'CHANGES_DETECTED';
    protectedFilesChecked: number;
    changedFiles: string[];
    checkedAt: string;
  };
}
