/**
 * EMP-009 – TITAN GOLD MACROECONOMIC INTELLIGENCE (Version 3.0)
 * Official Identity & Core Type Definitions
 * Instrument: XAUUSD – GOLD ONLY | Exact Engine Count: 20
 */

export const EMP009_IDENTITY = {
  employeeId: 'EMP-009',
  officialName: 'TITAN GOLD MACROECONOMIC INTELLIGENCE',
  role: 'GOLD MACROECONOMIC INTELLIGENCE & ECONOMIC TRANSMISSION ANALYST',
  institution: 'SUPREME GOLD AI INSTITUTION',
  directManager: 'MGR-001',
  executiveAuthority: 'CEO-001',
  instrument: 'XAUUSD',
  exactEngineCount: 20,
  specVersion: '3.0',
  modelVersion: 'EMP009-MACRO-v3.0.0',
} as const;

export type Emp009EngineId =
  | 'ENGINE-001'
  | 'ENGINE-002'
  | 'ENGINE-003'
  | 'ENGINE-004'
  | 'ENGINE-005'
  | 'ENGINE-006'
  | 'ENGINE-007'
  | 'ENGINE-008'
  | 'ENGINE-009'
  | 'ENGINE-010'
  | 'ENGINE-011'
  | 'ENGINE-012'
  | 'ENGINE-013'
  | 'ENGINE-014'
  | 'ENGINE-015'
  | 'ENGINE-016'
  | 'ENGINE-017'
  | 'ENGINE-018'
  | 'ENGINE-019'
  | 'ENGINE-020';

export type LifecycleBadge =
  | 'DESIGNED'
  | 'IMPLEMENTED'
  | 'DATA_CONNECTED'
  | 'TESTED'
  | 'INTEGRATED'
  | 'AUDITED'
  | 'APPROVED';

export type DataStatus = 'VERIFIED' | 'ESTIMATED' | 'DEMO' | 'STALE' | 'BLOCKED';
export type DataFrequency = 'INTRADAY' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
export type ConnectionStatus = 'NOT_CONNECTED' | 'CONFIGURED_OFFLINE' | 'CONNECTED' | 'DEGRADED' | 'DISABLED';

export type SurpriseGoldClassification =
  | 'GOLD_SUPPORTIVE'
  | 'GOLD_NEGATIVE'
  | 'MIXED'
  | 'NEUTRAL'
  | 'UNKNOWN';

export type MacroRegimeState =
  | 'REGIME_CLASSIFIED'
  | 'MIXED_REGIME'
  | 'UNKNOWN_REGIME'
  | 'REGIME_TRANSITION'
  | 'LOW_CONFIDENCE';

export type MacroScenarioType =
  | 'BASE_CASE'
  | 'BULLISH_GOLD'
  | 'BEARISH_GOLD'
  | 'INFLATION_SCENARIO'
  | 'GROWTH_SLOWDOWN'
  | 'RECESSION'
  | 'MONETARY_POLICY_SHIFT'
  | 'REAL_YIELD_SHOCK'
  | 'US_DOLLAR_SHOCK'
  | 'FINANCIAL_STRESS'
  | 'GEOPOLITICAL_SHOCK';

export type FindingClassification =
  | 'FACT'
  | 'HYPOTHESIS'
  | 'FORECAST'
  | 'VALIDATED_FINDING'
  | 'UNCONFIRMED_INFORMATION';

export interface RevisionHistoryEntry {
  revisionNumber: number;
  revisedValue: number;
  revisionTimestamp: string;
  vintageDate: string;
  reason: string;
  sourceVersion: string;
}

export interface PointInTimeMacroRecord {
  dataId: string;
  indicatorId: string;
  originalReleaseValue: number;
  revisedValues: RevisionHistoryEntry[];
  releaseTimestamp: string;
  publicationTimestamp: string;
  availabilityTimestamp: string;
  observationPeriod: string;
  dataVintage: string;
  retrievalTimestamp: string;
  sourceId: string;
  sourceVersion: string;
  revisionHistory: RevisionHistoryEntry[];
  timezone: string;
  dataFrequency: DataFrequency;
  unit: string;
  dataStatus: DataStatus;
  isDemo: boolean;
  isEstimate: boolean;
  recordHash: string;
}

export interface ConsensusGovernanceRecord {
  consensusId: string;
  eventId: string;
  indicatorId: string;
  consensusProvider: string;
  consensusValue: number;
  consensusHigh: number | null;
  consensusLow: number | null;
  consensusStdDev: number | null;
  contributorCount: number | null;
  capturedAtIso: string;
  releaseAtIso: string;
  revisionHistory: Array<{ value: number; capturedAtIso: string; note: string }>;
  consensusConfidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNAVAILABLE';
  isDemo: boolean;
  recordHash: string;
}

export interface MacroScenarioSpec {
  scenarioId: string;
  scenarioType: MacroScenarioType;
  title: string;
  trigger: string;
  supportingEvidence: string[];
  contradictoryEvidence: string[];
  confirmations: string[];
  invalidatingConditions: string[];
  horizon: string;
  confidence: number;
  uncertainty: string;
  transmissionExplanation: string;
  notATradeOrderDisclaimer: string;
  isDemo: boolean;
}

export interface EngineExecutionResult {
  engineId: Emp009EngineId;
  engineName: string;
  domain: string;
  executedAt: string;
  modelVersion: string;
  asOfIso: string | null;
  isDemoDataUsed: boolean;
  dataStatus: DataStatus;
  lifecycleState: LifecycleBadge;
  findings: Array<{
    classification: FindingClassification;
    label: string;
    value: string;
    detail: string;
  }>;
  metrics: Record<string, number | string | boolean | null>;
  limitations: string[];
  summary: string;
  reproducibilityHash: string;
}

export interface AdapterConfigSummary {
  sourceId: string;
  providerName: string;
  adapterCategory: string;
  endpointTemplate: string;
  authMode: 'ENV_API_KEY' | 'PUBLIC_REST' | 'OFFICIAL_FEED' | 'ADMIN_CONFIGURED';
  envKeyName: string | null;
  credentialsConfigured: boolean;
  requiresCredentials?: boolean;
  isOptional?: boolean;
  offlineBuildMode: boolean;
  connectionStatus: ConnectionStatus;
  lastRetrievalAt: string | null;
  lastHttpStatus: number | null;
  lastOutcome: string | null;
  notes: string;
}
