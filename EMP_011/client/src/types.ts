import type {
  AcceptanceGateResult,
  AccountProfileSnapshot,
  AuditEventRecord,
  BrokerSpecificationSnapshot,
  CurrencyRateSnapshot,
  EngineExecutionResult,
  InstitutionalReportRecord,
  MarketPriceSnapshot,
  OpenPositionRecord,
  PendingOrderRecord,
  ProtectionLevelCode,
  RiskDecisionRecord,
  RiskPolicyRecord,
  TestCaseExecutionRecord,
} from '../../shared/types/index.ts';
import type { Emp011Identity } from './identityTypes.ts';
import type { Emp011Lang } from './localization/i18n.ts';

export interface Emp011OverviewResponse {
  identity: Emp011Identity;
  operationalStatus: string;
  actorRole: string;
  rawRole: string;
  account: AccountProfileSnapshot | null;
  brokerSpecs: BrokerSpecificationSnapshot[];
  activeSpec: BrokerSpecificationSnapshot | null;
  activePolicy: RiskPolicyRecord | null;
  policies: RiskPolicyRecord[];
  market: MarketPriceSnapshot | null;
  currencyRate: CurrencyRateSnapshot | null;
  openPositions: OpenPositionRecord[];
  pendingOrders: PendingOrderRecord[];
  haltState: {
    halted: boolean;
    protectionLevel: ProtectionLevelCode;
    reasonCodes: string[];
    triggeredAtUtc?: string;
  };
  protectionLevels: Array<{
    level: number;
    code: ProtectionLevelCode;
    nameEn: string;
    nameAr: string;
    trigger: string;
    requiredAction: string;
    notification: string;
    recoveryCondition: string;
    approvalAuthority: string;
  }>;
  engines: {
    executedAtUtc: string;
    results: EngineExecutionResult[];
    summary: { total: number; ok: number; warning: number; blocked: number; failed: number };
  };
  formulas: Array<{
    id: string;
    nameEn: string;
    nameAr: string;
    equation: string;
    inputs: string[];
    outputUnit: string;
  }>;
  decisions: RiskDecisionRecord[];
  auditEvents: AuditEventRecord[];
  auditChain: { valid: boolean; totalEntries: number; brokenAtSeq?: number; latestHash: string };
  reportsCatalog: Array<{ id: string; code: string; nameEn: string; nameAr: string }>;
  reports: InstitutionalReportRecord[];
  historicalDatasets: Array<{
    datasetId: string;
    datasetName: string;
    source: string;
    barCount: number;
    validationStatus: string;
    warnings: string[];
    missingDataGaps: Array<{ fromUtc: string; toUtc: string; missingMinutes: number }>;
    simulatedSummary: Record<string, unknown>;
    createdAtUtc: string;
  }>;
  testResults: TestCaseExecutionRecord[];
  gates: AcceptanceGateResult[];
  contracts: Array<{
    contractId: string;
    version: string;
    partner: string;
    direction: string;
    status: string;
    endpoints: string[];
    schemaSummary: string;
  }>;
  incidents: Array<{
    incidentId: string;
    errorClass: string;
    severity: string;
    message: string;
    fallbackTaken: string;
    createdAtUtc: string;
  }>;
  postgresql: {
    configured: boolean;
    connected: boolean;
    status: string;
    blockerReason: string | null;
    latencyMs: number | null;
    checkedAtUtc: string;
  };
  mt5Bridge: {
    configured: boolean;
    connected: boolean;
    urlRedacted?: string;
    reason?: string;
    lastSync?: string;
  };
  persistenceCounts: Record<string, number>;
}

export interface Emp011PageProps {
  lang: Emp011Lang;
  data: Emp011OverviewResponse;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'ok' | 'err', msg: string) => void;
}
