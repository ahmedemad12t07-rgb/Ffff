export type Emp009PageKey =
  | 'P01_OVERVIEW'
  | 'P02_SOURCES'
  | 'P03_ENGINE_001'
  | 'P04_ENGINE_002'
  | 'P05_ENGINE_003'
  | 'P06_ENGINE_004'
  | 'P07_ENGINE_005'
  | 'P08_ENGINE_006'
  | 'P09_ENGINE_007'
  | 'P10_ENGINE_008'
  | 'P11_ENGINE_009'
  | 'P12_ENGINE_010'
  | 'P13_ENGINE_011'
  | 'P14_ENGINE_012'
  | 'P15_ENGINE_013'
  | 'P16_ENGINE_014'
  | 'P17_ENGINE_015'
  | 'P18_SURPRISE'
  | 'P19_REGIME'
  | 'P20_SCENARIOS'
  | 'P21_TRANSMISSION'
  | 'P22_RESEARCH'
  | 'P23_PIT_VINTAGES'
  | 'P24_REPORTS'
  | 'P25_TESTING_GATES'
  | 'P26_AUDIT'
  | 'P27_CONTRACTS'
  | 'P28_MONITORING_ADMIN';

export const EMP009_28_PAGES: ReadonlyArray<{
  key: Emp009PageKey;
  code: string;
  label: string;
  group: 'CORE' | 'ENGINES_01_15' | 'QUANT_CAUSAL' | 'GOVERNANCE';
  engineId?: string;
}> = [
  { key: 'P01_OVERVIEW', code: 'P01', label: 'Executive Macro Overview', group: 'CORE' },
  { key: 'P02_SOURCES', code: 'P02', label: '10 Source Adapters & Ingestion', group: 'CORE' },
  { key: 'P03_ENGINE_001', code: 'P03', label: 'Fed Intelligence (ENGINE-001)', group: 'ENGINES_01_15', engineId: 'ENGINE-001' },
  { key: 'P04_ENGINE_002', code: 'P04', label: 'Interest Rates (ENGINE-002)', group: 'ENGINES_01_15', engineId: 'ENGINE-002' },
  { key: 'P05_ENGINE_003', code: 'P05', label: 'Real Yields & TIPS (ENGINE-003)', group: 'ENGINES_01_15', engineId: 'ENGINE-003' },
  { key: 'P06_ENGINE_004', code: 'P06', label: 'US Dollar DXY (ENGINE-004)', group: 'ENGINES_01_15', engineId: 'ENGINE-004' },
  { key: 'P07_ENGINE_005', code: 'P07', label: 'Inflation Dynamics (ENGINE-005)', group: 'ENGINES_01_15', engineId: 'ENGINE-005' },
  { key: 'P08_ENGINE_006', code: 'P08', label: 'Employment & Labor (ENGINE-006)', group: 'ENGINES_01_15', engineId: 'ENGINE-006' },
  { key: 'P09_ENGINE_007', code: 'P09', label: 'Economic Growth (ENGINE-007)', group: 'ENGINES_01_15', engineId: 'ENGINE-007' },
  { key: 'P10_ENGINE_008', code: 'P10', label: 'Financial Conditions (ENGINE-008)', group: 'ENGINES_01_15', engineId: 'ENGINE-008' },
  { key: 'P11_ENGINE_009', code: 'P11', label: 'Central Bank Gold (ENGINE-009)', group: 'ENGINES_01_15', engineId: 'ENGINE-009' },
  { key: 'P12_ENGINE_010', code: 'P12', label: 'ETF & Investment Flows (ENGINE-010)', group: 'ENGINES_01_15', engineId: 'ENGINE-010' },
  { key: 'P13_ENGINE_011', code: 'P13', label: 'COT Positioning (ENGINE-011)', group: 'ENGINES_01_15', engineId: 'ENGINE-011' },
  { key: 'P14_ENGINE_012', code: 'P14', label: 'Supply & Demand (ENGINE-012)', group: 'ENGINES_01_15', engineId: 'ENGINE-012' },
  { key: 'P15_ENGINE_013', code: 'P15', label: 'Global Monetary Policy (ENGINE-013)', group: 'ENGINES_01_15', engineId: 'ENGINE-013' },
  { key: 'P16_ENGINE_014', code: 'P16', label: 'Geopolitical Risk (ENGINE-014)', group: 'ENGINES_01_15', engineId: 'ENGINE-014' },
  { key: 'P17_ENGINE_015', code: 'P17', label: 'Cross-Asset Matrix (ENGINE-015)', group: 'ENGINES_01_15', engineId: 'ENGINE-015' },
  { key: 'P18_SURPRISE', code: 'P18', label: 'Economic Surprise (ENGINE-016)', group: 'QUANT_CAUSAL', engineId: 'ENGINE-016' },
  { key: 'P19_REGIME', code: 'P19', label: 'Quant Macro Regime (ENGINE-017)', group: 'QUANT_CAUSAL', engineId: 'ENGINE-017' },
  { key: 'P20_SCENARIOS', code: 'P20', label: '11 Macro Scenarios (ENGINE-018)', group: 'QUANT_CAUSAL', engineId: 'ENGINE-018' },
  { key: 'P21_TRANSMISSION', code: 'P21', label: '11-Step Transmission (ENGINE-019)', group: 'QUANT_CAUSAL', engineId: 'ENGINE-019' },
  { key: 'P22_RESEARCH', code: 'P22', label: 'Quant Research & Holm Lab', group: 'QUANT_CAUSAL' },
  { key: 'P23_PIT_VINTAGES', code: 'P23', label: 'PIT Reconstruction & Vintages', group: 'QUANT_CAUSAL' },
  { key: 'P24_REPORTS', code: 'P24', label: 'Institutional Reports (PDF/JSON)', group: 'GOVERNANCE' },
  { key: 'P25_TESTING_GATES', code: 'P25', label: '45+ Tests & 17 Acceptance Gates', group: 'GOVERNANCE' },
  { key: 'P26_AUDIT', code: 'P26', label: 'Audit Chain & Authority Guard', group: 'GOVERNANCE', engineId: 'ENGINE-020' },
  { key: 'P27_CONTRACTS', code: 'P27', label: 'Institutional Peer Contracts', group: 'GOVERNANCE' },
  { key: 'P28_MONITORING_ADMIN', code: 'P28', label: 'Admin Config, DB & Monitoring', group: 'GOVERNANCE' },
];

export interface Emp009OverviewData {
  identity: {
    employeeId: string;
    officialName: string;
    role: string;
    institution: string;
    directManager: string;
    executiveAuthority: string;
    instrument: string;
    exactEngineCount: number;
    specVersion: string;
    modelVersion: string;
  };
  offlineBuildMode: boolean;
  asOfIso: string;
  exactEngineCount: number;
  engines: Array<{
    engineId: string;
    engineName: string;
    domain: string;
    executedAt: string;
    modelVersion: string;
    asOfIso: string | null;
    isDemoDataUsed: boolean;
    dataStatus: string;
    lifecycleState: string;
    findings: Array<{ classification: string; label: string; value: string; detail: string }>;
    metrics: Record<string, number | string | boolean | null>;
    limitations: string[];
    summary: string;
    reproducibilityHash: string;
  }>;
  scenarios: Array<{
    scenarioId: string;
    scenarioType: string;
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
  }>;
  adapters: Array<{
    sourceId: string;
    providerName: string;
    adapterCategory: string;
    endpointTemplate: string;
    authMode: string;
    envKeyName: string | null;
    credentialsConfigured: boolean;
    requiresCredentials?: boolean;
    isOptional?: boolean;
    offlineBuildMode: boolean;
    connectionStatus: string;
    lastRetrievalAt: string | null;
    lastHttpStatus: number | null;
    lastOutcome: string | null;
    notes: string;
  }>;
  pitSummary: {
    visibleRecords: number;
    futureHiddenCount: number;
    demoDataIncluded: boolean;
  };
  indicators: Array<Record<string, unknown>>;
  observations: Array<Record<string, unknown>>;
  vintages: Array<Record<string, unknown>>;
  consensusSnapshots: Array<Record<string, unknown>>;
  economicEvents: Array<Record<string, unknown>>;
  surprises: Array<Record<string, unknown>>;
  regimes: Array<Record<string, unknown>>;
  transmissionStudies: Array<Record<string, unknown>>;
  researchExperiments: Array<Record<string, unknown>>;
  testRegistry: Array<Record<string, unknown>>;
  testExecutions: Array<Record<string, unknown>>;
  acceptanceGates: Array<Record<string, unknown>>;
  auditEvidence: Array<Record<string, unknown>>;
  auditChain: { valid: boolean; totalEntries: number; brokenAtSeqId: number | null };
  reports: Array<Record<string, unknown>>;
  integrationMessages: Array<Record<string, unknown>>;
  systemVersions: Array<Record<string, unknown>>;
  monitoring: {
    taintedOutputBlockedCount: number;
    recentLogs: Array<Record<string, unknown>>;
    recentSourceRetrievals: Array<Record<string, unknown>>;
  };
  collectionCounts: Record<string, number>;
}
