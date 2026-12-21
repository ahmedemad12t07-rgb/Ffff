/**
 * EMP-014 – Official 9 Audit Reports Generator
 */
import crypto from 'node:crypto';
import type { Emp014ReportType } from '../config/constants.ts';
import type { AuditReportRecord } from '../types/index.ts';
import { sha256Hex } from '../utils/math.ts';
import { runAll18Emp014Engines } from '../modules/registry.ts';
import { collectEmp014LiveAuditInputs } from '../modules/liveContextLoader.ts';
import {
  listAuditClaims,
  listAuditFindings,
  listAuditTasks,
  listEvidenceRecords,
  listIntegrationStatuses,
  saveAuditReport,
} from '../repositories/sqliteEmp014Repo.ts';

export function generateOfficialEmp014Report(params: {
  reportType: Emp014ReportType;
  generatedBy: string;
}): AuditReportRecord {
  const now = new Date().toISOString();
  const tasks = listAuditTasks();
  const claims = listAuditClaims();
  const evidence = listEvidenceRecords();
  const findings = listAuditFindings();
  const integrations = listIntegrationStatuses();

  const sweep = runAll18Emp014Engines(
    collectEmp014LiveAuditInputs({
      evidenceList: evidence,
      claims,
      findings,
    })
  );

  let recordCount = tasks.length;
  let findingsFindings = findings;
  let findingsPayload: Record<string, unknown> = {};

  switch (params.reportType) {
    case 'DAILY_INDEPENDENT_AUDIT_REPORT':
    case 'MONTHLY_INSTITUTIONAL_QUALITY_REPORT':
      findingsPayload = { kpis: sweep.kpis, engines: sweep.engines };
      break;
    case 'STRATEGY_AUDIT_REPORT':
      recordCount = tasks.length;
      findingsPayload = { strategyEngine: sweep.engines.ENGINE_005 };
      break;
    case 'DATA_INTEGRITY_REPORT':
      recordCount = evidence.length;
      findingsPayload = { dataEngine: sweep.engines.ENGINE_002 };
      break;
    case 'RISK_COMPLIANCE_AUDIT':
      findingsPayload = { riskEngine: sweep.engines.ENGINE_011 };
      break;
    case 'AGENT_INDEPENDENCE_REPORT':
      findingsPayload = { agentEngine: sweep.engines.ENGINE_012 };
      break;
    case 'CEO_DECISION_AUDIT_REPORT':
      findingsPayload = { decisionEngine: sweep.engines.ENGINE_013 };
      break;
    case 'SOFTWARE_CHANGE_AUDIT':
      findingsPayload = { swEngine: sweep.engines.ENGINE_014 };
      break;
    case 'AUDIT_FINDINGS_REGISTER':
      recordCount = findings.length;
      findingsPayload = { findings: findingsFindings };
      break;
  }

  const base = {
    reportId: `REP14_${params.reportType.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    reportType: params.reportType,
    recordCount,
    payloadJson: JSON.stringify(findingsPayload),
    generatedBy: params.generatedBy,
    createdAt: now,
  };
  const reportHash = sha256Hex(base);
  const record: AuditReportRecord = { ...base, reportHash };
  saveAuditReport(record);
  return record;
}
