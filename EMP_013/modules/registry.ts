/**
 * EMP-013 – Unified 18-Engine Execution Integrity Orchestrator & Real KPI Calculator
 */
import type { OperatingMode } from '../config/constants.ts';
import type {
  AccountSnapshot,
  BrokerAcknowledgment,
  ContractSpecification,
  EngineEnvelope,
  EvidenceRecord,
  ExecutionCostRecord,
  ExecutionFill,
  ExecutionIncident,
  ExecutionKPIs,
  HaltEvent,
  MarketSnapshot,
  OrderEvent,
  OrderRecord,
  PositionSnapshot,
  ReconciliationRecord,
  SystemHealthRecord,
  TestRunRecord,
} from '../types/index.ts';
import { monitorPortfolioLifecycle } from './order-lifecycle/index.ts';
import { validateBrokerAcknowledgments } from './broker-acknowledgment/index.ts';
import { evaluateDuplicateIntegrity } from './duplicate-detection/index.ts';
import { validateExecutionPrices } from './execution-price/index.ts';
import { evaluateSlippageIntelligence } from './slippage/index.ts';
import { evaluateSpreadIntegrity } from './spread/index.ts';
import { evaluatePortfolioVolumeIntegrity } from './volume-validation/index.ts';
import { evaluateStopLossIntegrity } from './stop-loss/index.ts';
import { evaluateTakeProfitIntegrity } from './take-profit/index.ts';
import { evaluatePartialFills } from './partial-fill/index.ts';
import { analyzeRejectedOrders } from './rejection-analysis/index.ts';
import { evaluatePortfolioReconciliation } from './reconciliation/index.ts';
import { evaluateAccountConsistency } from './account-consistency/index.ts';
import { evaluateConnectionMonitor } from './connection-monitor/index.ts';
import { evaluateIncidentRegistry } from './incident-registry/index.ts';
import { evaluatePortfolioExecutionCosts } from './execution-cost/index.ts';
import { evaluateHaltProtectionState } from './emergency-protection/index.ts';
import { evaluatePortfolioVerification } from './post-execution-verification/index.ts';

export interface Emp013FullSweepResult {
  computedAtUtc: string;
  engines: Record<string, EngineEnvelope<unknown>>;
  kpis: ExecutionKPIs;
}

export function runAll18Emp013Engines(input: {
  activeMode: OperatingMode;
  specs: ContractSpecification[];
  orders: OrderRecord[];
  orderEvents: OrderEvent[];
  acks: BrokerAcknowledgment[];
  fills: ExecutionFill[];
  positions: PositionSnapshot[];
  accounts: AccountSnapshot[];
  markets: MarketSnapshot[];
  costs: ExecutionCostRecord[];
  reconciliations: ReconciliationRecord[];
  incidents: ExecutionIncident[];
  evidence: EvidenceRecord[];
  haltEvents: HaltEvent[];
  healthRecords: SystemHealthRecord[];
  blockedDuplicatesCount: number;
  latestTestRun: TestRunRecord | null;
}): Emp013FullSweepResult {
  const specsById = new Map(input.specs.map((s) => [s.specId, s]));
  const latestReconByOrder = new Map<string, ReconciliationRecord>();
  for (const r of input.reconciliations) {
    if (!latestReconByOrder.has(r.orderId)) latestReconByOrder.set(r.orderId, r);
  }
  const latestRecs = Array.from(latestReconByOrder.values());

  const eng001 = monitorPortfolioLifecycle(input.orders, input.orderEvents);
  const eng002 = validateBrokerAcknowledgments(input.orders, input.acks);
  const eng003 = evaluateDuplicateIntegrity(input.orders, input.fills, input.blockedDuplicatesCount);
  const eng004 = validateExecutionPrices(input.orders, input.fills, input.markets, specsById);
  const eng005 = evaluateSlippageIntelligence(input.orders, input.fills, specsById);
  const eng006 = evaluateSpreadIntegrity(input.markets, input.specs[0]?.tickSize ?? 0.01);
  const eng007 = evaluatePortfolioVolumeIntegrity(input.orders, input.fills, specsById);
  const eng008 = evaluateStopLossIntegrity(input.orders, input.positions, specsById);
  const eng009 = evaluateTakeProfitIntegrity(input.orders, input.positions, specsById);
  const eng010 = evaluatePartialFills(input.orders, input.fills);
  const eng011 = analyzeRejectedOrders(input.orders);
  const eng012 = evaluatePortfolioReconciliation(latestRecs);
  const eng013 = evaluateAccountConsistency(input.accounts, input.positions, specsById);
  const eng014 = evaluateConnectionMonitor(input.healthRecords, input.activeMode);
  const eng015 = evaluateIncidentRegistry(input.incidents);
  const eng016 = evaluatePortfolioExecutionCosts(input.costs);
  const eng017 = evaluateHaltProtectionState(input.haltEvents);

  const missingSlSet = new Set(eng008.metrics.missingRequiredSlOrderIds);
  const eng018 = evaluatePortfolioVerification({
    orders: input.orders,
    specsById,
    reconciliationsByOrder: latestReconByOrder,
    evidence: input.evidence,
    missingSlOrders: missingSlSet,
  });

  const evidenceOrderIds = new Set(input.evidence.map((e) => e.orderId));
  const ordersWithoutEvidence = input.orders.filter((o) => !evidenceOrderIds.has(o.orderId)).length;
  const missingEvidenceRatePct =
    input.orders.length > 0 ? Math.round((ordersWithoutEvidence / input.orders.length) * 10000) / 100 : null;

  const kpis: ExecutionKPIs = {
    orderVerificationRatePct: eng018.metrics.verificationRatePct,
    reconciliationRatePct: eng012.metrics.reconciliationRatePct,
    duplicatePreventionRatePct: eng003.metrics.duplicatePreventionRatePct,
    unknownResolutionAvgSec: null,
    brokerAvailabilityPct: eng014.metrics.availabilityPct,
    avgSlippagePoints: eng005.metrics.avgSlippagePoints,
    missingEvidenceRatePct,
    incidentResolutionAvgSec: eng015.metrics.avgResolutionSec,
    testPassRatePct: input.latestTestRun ? input.latestTestRun.passRatePct : null,
  };

  return {
    computedAtUtc: new Date().toISOString(),
    engines: {
      ENG_001: eng001,
      ENG_002: eng002,
      ENG_003: eng003,
      ENG_004: eng004,
      ENG_005: eng005,
      ENG_006: eng006,
      ENG_007: eng007,
      ENG_008: eng008,
      ENG_009: eng009,
      ENG_010: eng010,
      ENG_011: eng011,
      ENG_012: eng012,
      ENG_013: eng013,
      ENG_014: eng014,
      ENG_015: eng015,
      ENG_016: eng016,
      ENG_017: eng017,
      ENG_018: eng018,
    },
    kpis,
  };
}
