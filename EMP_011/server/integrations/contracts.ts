/**
 * EMP-011 – Versioned Institutional Integration Contracts
 * Defines explicit contracts for MGR-003, CEO-001, Market Analysis, Strategy,
 * Authorized Execution Gateway, Performance Monitoring, and Data Management Services.
 * Zero circular approval dependencies.
 */
import crypto from 'node:crypto';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';

export interface InstitutionalIntegrationContract {
  peerId: string;
  peerName: string;
  contractVersion: string;
  direction: 'INBOUND_REQUEST' | 'OUTBOUND_VERDICT' | 'BIDIRECTIONAL_READONLY';
  requiredAuth: string;
  requiredAuthorization: string;
  inputSchemaSummary: string;
  outputSchemaSummary: string;
  timeoutMs: number;
  maxRetries: number;
  errorHandling: string;
  circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY';
  liveEndpointStatus: 'ACTIVE_INTERNAL' | 'EXTERNAL_NOT_CONFIGURED' | 'READ_ONLY_BRIDGE';
  lastAuditRef: string;
}

export function getEmp011IntegrationContracts(mt5BridgeConfigured: boolean): InstitutionalIntegrationContract[] {
  const auditRef = `CTR-EMP011-${crypto.createHash('sha256').update(EMP011_IDENTITY.softwareVersion).digest('hex').slice(0, 8).toUpperCase()}`;
  return [
    {
      peerId: 'MGR-003',
      peerName: 'Director of Strategy Risk & Capital',
      contractVersion: 'v4.0',
      direction: 'BIDIRECTIONAL_READONLY',
      requiredAuth: 'Bearer Session JWT',
      requiredAuthorization: 'MGR-003 role required for policy approval & halt recovery',
      inputSchemaSummary: 'RiskPolicyInputSchema | RecoveryApprovalSchema',
      outputSchemaSummary: 'RiskPolicyRecord | EmergencyRecoveryReceipt',
      timeoutMs: 5000,
      maxRetries: 1,
      errorHandling: 'Fail-closed HTTP 403/422 + immutable audit event',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: 'ACTIVE_INTERNAL',
      lastAuditRef: auditRef,
    },
    {
      peerId: 'CEO-001',
      peerName: 'Supreme AI CEO',
      contractVersion: 'v4.0',
      direction: 'OUTBOUND_VERDICT',
      requiredAuth: 'Bearer Session JWT',
      requiredAuthorization: 'CEO role required for Level 5 Critical Escalation sign-off',
      inputSchemaSummary: 'EscalationPacket + FinalInstitutionalAuditReport',
      outputSchemaSummary: 'ExecutiveRecoveryClearance',
      timeoutMs: 5000,
      maxRetries: 1,
      errorHandling: 'Locks system in LEVEL_5_CRITICAL_ESCALATION until executive clearance',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: 'ACTIVE_INTERNAL',
      lastAuditRef: auditRef,
    },
    {
      peerId: 'MARKET_ANALYSIS_UNITS',
      peerName: 'Market Analysis Employees (EMP-001..EMP-004, EMP-008..EMP-010)',
      contractVersion: 'v4.0',
      direction: 'INBOUND_REQUEST',
      requiredAuth: 'Bearer Session JWT',
      requiredAuthorization: 'Read-only market context consumption',
      inputSchemaSummary: 'MarketPriceSnapshotInputSchema (XAUUSD Bid/Ask/Spread/UTC)',
      outputSchemaSummary: 'DataIntegrityCheckResult (ENG-020)',
      timeoutMs: 3000,
      maxRetries: 2,
      errorHandling: 'Stale or conflicting market snapshots trigger REQUEST_MORE_DATA / HALT',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: 'ACTIVE_INTERNAL',
      lastAuditRef: auditRef,
    },
    {
      peerId: 'STRATEGY_UNITS',
      peerName: 'Strategy Employees (EMP-005, EMP-006, EMP-007, MGR-002)',
      contractVersion: 'v4.0',
      direction: 'INBOUND_REQUEST',
      requiredAuth: 'Bearer Session JWT',
      requiredAuthorization: 'OTHER_EMPLOYEE / STRATEGY submit_trade_validation',
      inputSchemaSummary: 'ProposedTradeInputSchema (symbol, direction, entryPrice, stopLoss, tp)',
      outputSchemaSummary: 'RiskDecisionRecord (PASS_RISK_CHECK | REJECT_RISK | REQUEST_MORE_DATA | HALT)',
      timeoutMs: 4000,
      maxRetries: 0,
      errorHandling: 'Idempotent submission via idempotencyKey; invalid stop/risk rejected',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: 'ACTIVE_INTERNAL',
      lastAuditRef: auditRef,
    },
    {
      peerId: 'AUTHORIZED_EXECUTION_GATEWAY',
      peerName: 'External Execution Gateway (Read-Only Gate Consumer)',
      contractVersion: 'v4.0',
      direction: 'OUTBOUND_VERDICT',
      requiredAuth: 'Bearer Session JWT',
      requiredAuthorization: 'Consumes unexpired RiskDecisionRecord; EMP-011 never calls broker execute',
      inputSchemaSummary: 'RiskDecisionRecord + RevalidationCheck',
      outputSchemaSummary: 'ExecutionGateVerdict (PASS_RISK_CHECK + valid expiresAtUtc + hash match)',
      timeoutMs: 3000,
      maxRetries: 0,
      errorHandling: 'Expired decision or input drift forces immediate revalidation',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: mt5BridgeConfigured ? 'READ_ONLY_BRIDGE' : 'EXTERNAL_NOT_CONFIGURED',
      lastAuditRef: auditRef,
    },
    {
      peerId: 'PERFORMANCE_MONITORING',
      peerName: 'Performance & Audit Units (MGR-004, EMP-014, EMP-015)',
      contractVersion: 'v4.0',
      direction: 'OUTBOUND_VERDICT',
      requiredAuth: 'Bearer Session JWT',
      requiredAuthorization: 'Audit & reporting read-only access',
      inputSchemaSummary: 'AuditQuery + ReportType',
      outputSchemaSummary: 'InstitutionalReportRecord + AuditEventRecord[]',
      timeoutMs: 5000,
      maxRetries: 1,
      errorHandling: 'Audit hash chain break escalates to Level 5',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: 'ACTIVE_INTERNAL',
      lastAuditRef: auditRef,
    },
    {
      peerId: 'DATA_MANAGEMENT_SERVICES',
      peerName: 'Data Management & Read-Only Broker Bridge (MT5_BRIDGE_URL)',
      contractVersion: 'v4.0',
      direction: 'BIDIRECTIONAL_READONLY',
      requiredAuth: 'Bearer Session JWT + Server Env Secret',
      requiredAuthorization: 'EMP-011 / MGR-003 import_readonly_account',
      inputSchemaSummary: 'ReadOnlyBridgeImportSchema (READ_ONLY enforced)',
      outputSchemaSummary: 'AccountProfileSnapshot + BrokerSpecificationSnapshot',
      timeoutMs: 8000,
      maxRetries: 1,
      errorHandling: 'Read-only violation returns HTTP 403 EMP011_EXECUTION_PROHIBITED',
      circularApprovalCheck: 'NO_CIRCULAR_DEPENDENCY',
      liveEndpointStatus: mt5BridgeConfigured ? 'READ_ONLY_BRIDGE' : 'EXTERNAL_NOT_CONFIGURED',
      lastAuditRef: auditRef,
    },
  ];
}
