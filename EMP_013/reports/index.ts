/**
 * EMP-013 – Official 12 Execution Reports Generator
 * All numbers derived strictly from real persisted SQLite records (zero mock metrics).
 */
import crypto from 'node:crypto';
import type { Emp013ReportType } from '../config/constants.ts';
import type { Emp013ReportRecord } from '../types/index.ts';
import { sha256Hex } from '../utils/decimal.ts';
import { runAll18Emp013Engines } from '../modules/registry.ts';
import {
  getBlockedDuplicatesCount,
  getLatestTestRun,
  getOperatingMode,
  listAccountSnapshots,
  listBrokerAcks,
  listContractSpecs,
  listEvidenceRecords,
  listExecutionCosts,
  listExecutionFills,
  listHaltEvents,
  listIncidents,
  listMarketSnapshots,
  listOrderEvents,
  listOrders,
  listPositionSnapshots,
  listReconciliationRecords,
  listSystemHealth,
  saveReport,
} from '../repositories/sqliteEmp013Repo.ts';

export function generateOfficialEmp013Report(params: {
  reportType: Emp013ReportType;
  generatedBy: string;
  periodStartUtc?: string;
  periodEndUtc?: string;
}): Emp013ReportRecord {
  const now = new Date().toISOString();
  const activeMode = getOperatingMode();
  const specs = listContractSpecs();
  const orders = listOrders(500);
  const orderEvents = listOrderEvents(500);
  const acks = listBrokerAcks();
  const fills = listExecutionFills();
  const positions = listPositionSnapshots();
  const accounts = listAccountSnapshots();
  const markets = listMarketSnapshots();
  const costs = listExecutionCosts();
  const reconciliations = listReconciliationRecords();
  const incidents = listIncidents();
  const evidence = listEvidenceRecords(500);
  const haltEvents = listHaltEvents();
  const healthRecords = listSystemHealth();
  const latestTestRun = getLatestTestRun();

  const sweep = runAll18Emp013Engines({
    activeMode,
    specs,
    orders,
    orderEvents,
    acks,
    fills,
    positions,
    accounts,
    markets,
    costs,
    reconciliations,
    incidents,
    evidence,
    haltEvents,
    healthRecords,
    blockedDuplicatesCount: getBlockedDuplicatesCount(),
    latestTestRun,
  });

  const periodStartUtc = params.periodStartUtc ?? new Date(Date.now() - 86400_000).toISOString();
  const periodEndUtc = params.periodEndUtc ?? now;
  const unresolvedCases: string[] = [];
  const limitations: string[] = [
    `Active operating mode: ${activeMode}. REAL_TRADING is strictly blocked.`,
    activeMode !== 'DEMO'
      ? 'Metrics reflect SIMULATION/PAPER ledger records rather than live MetaTrader 5 Demo execution.'
      : 'DEMO mode requires verified external MT5 Bridge heartbeat.',
  ];

  orders
    .filter((o) => o.state === 'UNKNOWN' || o.state === 'RECONCILIATION_REQUIRED')
    .forEach((o) => unresolvedCases.push(`Order ${o.orderId} (${o.state})`));
  incidents
    .filter((i) => i.status !== 'RESOLVED')
    .forEach((i) => unresolvedCases.push(`Incident ${i.incidentId}: ${i.title}`));

  let recordCount = orders.length;
  let findings: Record<string, unknown> = {};

  switch (params.reportType) {
    case 'DAILY_EXECUTION_INTEGRITY_REPORT':
    case 'MONTHLY_EXECUTION_RELIABILITY_REPORT':
      findings = { kpis: sweep.kpis, lifecycle: sweep.engines.ENG_001.metrics, verification: sweep.engines.ENG_018.metrics };
      break;
    case 'BROKER_CONNECTION_REPORT':
      recordCount = healthRecords.length;
      findings = sweep.engines.ENG_014.metrics as Record<string, unknown>;
      break;
    case 'SLIPPAGE_AND_SPREAD_REPORT':
      recordCount = fills.length + markets.length;
      findings = { slippage: sweep.engines.ENG_005.metrics, spread: sweep.engines.ENG_006.metrics };
      break;
    case 'ORDER_RECONCILIATION_REPORT':
      recordCount = reconciliations.length;
      findings = sweep.engines.ENG_012.metrics as Record<string, unknown>;
      break;
    case 'EXECUTION_INCIDENT_REPORT':
      recordCount = incidents.length;
      findings = sweep.engines.ENG_015.metrics as Record<string, unknown>;
      break;
    case 'DUPLICATE_ORDER_REPORT':
      recordCount = orders.length;
      findings = sweep.engines.ENG_003.metrics as Record<string, unknown>;
      break;
    case 'EXECUTION_COST_REPORT':
      recordCount = costs.length;
      findings = sweep.engines.ENG_016.metrics as Record<string, unknown>;
      break;
    case 'UNKNOWN_ORDERS_REPORT': {
      const unk = orders.filter((o) => o.state === 'UNKNOWN');
      recordCount = unk.length;
      findings = { unknownOrders: unk.map((o) => ({ orderId: o.orderId, taskId: o.taskId, updatedAt: o.updatedAt })) };
      break;
    }
    case 'SL_TP_INTEGRITY_REPORT':
      findings = { stopLoss: sweep.engines.ENG_008.metrics, takeProfit: sweep.engines.ENG_009.metrics };
      break;
    case 'ACCOUNT_CONSISTENCY_REPORT':
      recordCount = accounts.length;
      findings = sweep.engines.ENG_013.metrics as Record<string, unknown>;
      break;
    case 'RECOVERY_REPORT':
      recordCount = healthRecords.length + haltEvents.length;
      findings = { connection: sweep.engines.ENG_014.metrics, halt: sweep.engines.ENG_017.metrics };
      break;
  }

  const evidenceRefs = evidence.slice(0, 20).map((e) => e.integrityHash);
  const base = {
    reportId: `REP13_${params.reportType.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    reportType: params.reportType,
    periodStartUtc,
    periodEndUtc,
    dataSource: `sqlite:data/supreme_gold.db (mode=${activeMode})`,
    recordCount,
    findings,
    unresolvedCases,
    evidenceRefs,
    limitations,
    generatedBy: params.generatedBy,
    generatedAtUtc: now,
  };
  const report: Emp013ReportRecord = { ...base, reportHash: sha256Hex(base) };
  saveReport(report);
  return report;
}
