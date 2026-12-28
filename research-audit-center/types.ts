export type ResearchClassification =
  | 'VERIFIED COMPLETE'
  | 'PARTIALLY COMPLETE'
  | 'NOT COMPLETE'
  | 'NOT TESTED'
  | 'BLOCKED'
  | 'INVALID EVIDENCE'
  | 'NOT APPLICABLE';

export type ResearchDimensionCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

export type ResearchMaturityLevel =
  | 'IMPLEMENTED'
  | 'TESTED'
  | 'INDEPENDENTLY_VALIDATED'
  | 'SCIENTIFICALLY_DEMONSTRATED'
  | 'NOT_IMPLEMENTED';

export type SpecializedAuditDomain =
  | 'QUANTITATIVE'
  | 'MACHINE_LEARNING'
  | 'AUTONOMOUS_LEARNING'
  | 'MACROECONOMIC';

export type FinalInstitutionalClassification =
  | 'RESEARCH COMPLETE'
  | 'RESEARCH PARTIALLY COMPLETE'
  | 'RESEARCH INCOMPLETE'
  | 'RESEARCH STATUS NOT VERIFIABLE';

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';

export interface ClassificationCounts {
  verifiedComplete: number;
  partiallyComplete: number;
  notComplete: number;
  notTested: number;
  blocked: number;
  invalidEvidence: number;
  notApplicable: number;
  applicableTotal: number;
  total: number;
}

export interface CompletenessSummary extends ClassificationCounts {
  percentage: number | null;
  displayValue: string; // e.g. "12.5%" or "NOT ASSESSABLE"
  formulaNote: string;
}

export interface EvidenceRecord {
  requirementId: string;
  entityId: string;
  entityType: 'MIND' | 'ENGINE' | 'INSTITUTION' | 'DATA_PIPELINE' | 'SPECIALIZED_AUDIT';
  dimension: ResearchDimensionCode;
  dimensionLabelAr: string;
  requirementTitleAr: string;
  requirementDetail: string;
  evidenceSource: string;
  implementationLocation: string;
  evidenceTimestamp: string;
  verificationProcedure: string;
  verificationResult: string;
  limitations: string;
  confidenceLevel: ConfidenceLevel;
  classification: ResearchClassification;
  maturityStage: ResearchMaturityLevel;
  metrics?: Record<string, string | number | boolean | null>;
}

export interface MindResearchAudit {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  roleTitle: string;
  tier: 'EXECUTIVE' | 'DIRECTOR' | 'SPECIALIST' | string;
  category: 'EXECUTIVE' | 'MANAGER' | 'EMPLOYEE';
  supervisorId: string | null;
  operationalStatus: string;
  implementationStatus: string;
  recordedTestStatus: string;
  recordedApprovalStatus: string;
  independenceLevel: string;
  codeLocations: string[];
  codeExists: boolean;
  codeFileCount: number;
  codeTotalBytes: number;
  applicableSpecializedDomains: SpecializedAuditDomain[];
  researchRoleSummaryAr: string;
  maturityBreakdown: {
    implemented: boolean;
    tested: boolean;
    independentlyValidated: boolean;
    scientificallyDemonstrated: boolean;
  };
  completeness: CompletenessSummary;
  dimensionCompleteness: Record<ResearchDimensionCode, CompletenessSummary>;
  evidence: EvidenceRecord[];
  gaps: EvidenceRecord[];
}

export interface ResearchEngineAudit {
  id: string;
  name: string;
  categoryAr: string;
  path: string;
  exists: boolean;
  fileCount: number;
  totalBytes: number;
  lastModifiedAt: string | null;
  associatedTables: Array<{ table: string; exists: boolean; rowCount: number | null }>;
  completeness: CompletenessSummary;
  evidence: EvidenceRecord[];
  limitations: string;
}

export interface DataSourceValidationItem {
  sourceId: string;
  sourceName: string;
  tableName: string;
  exists: boolean;
  rowCount: number;
  earliestTimestamp: string | null;
  latestTimestamp: string | null;
  duplicateCount: number | null;
  missingFieldCount: number | null;
  outOfOrderCount: number | null;
  demoRowCount: number | null;
  realRowCount: number | null;
  provenanceClassification: ResearchClassification;
  notesAr: string;
  limitations: string;
}

export interface SpecializedAuditReport {
  domain: SpecializedAuditDomain;
  titleAr: string;
  descriptionAr: string;
  applicableEntities: string[];
  completeness: CompletenessSummary;
  criteria: EvidenceRecord[];
  keyFindingsAr: string[];
}

export interface InstitutionalResearchAuditReport {
  generatedAt: string;
  auditCenterName: string;
  auditMode: 'STRICT_READ_ONLY';
  databasePathLabel: string;
  databaseAccessible: boolean;
  readOnlyEnforced: boolean;
  externalDatabaseStatus: 'CONNECTED' | 'NOT_CONFIGURED' | 'BLOCKED';
  totalTablesDiscovered: number;
  finalClassification: FinalInstitutionalClassification;
  finalClassificationReasonAr: string;
  executiveAssessmentAr: string;
  coverage: {
    totalMindsDiscovered: number;
    executiveCount: number;
    totalManagersDiscovered: number;
    totalEmployeesDiscovered: number;
    totalResearchEnginesDiscovered: number;
    totalRequirementsEvaluated: number;
    totalApplicableRequirements: number;
  };
  overallCompleteness: CompletenessSummary;
  managersCompleteness: CompletenessSummary;
  employeesCompleteness: CompletenessSummary;
  enginesCompleteness: CompletenessSummary;
  dimensionMatrix: Array<{
    code: ResearchDimensionCode;
    labelAr: string;
    completeness: CompletenessSummary;
  }>;
  minds: MindResearchAudit[];
  engines: ResearchEngineAudit[];
  dataValidation: {
    summary: DataSourceValidationItem[];
    overallClassification: ResearchClassification;
    limitationsAr: string[];
  };
  specializedAudits: SpecializedAuditReport[];
  evidenceRegister: EvidenceRecord[];
  gapsRegister: EvidenceRecord[];
  evidenceStatusBuckets: {
    verified: number;
    failedOrInvalid: number;
    missingOrIncomplete: number;
    untested: number;
    blocked: number;
    notApplicable: number;
  };
  readOnlyGuarantees: string[];
  knownLimitationsAr: string[];
}
