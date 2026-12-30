/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Governance, Prohibited Authority Guards, 12 Institutional Peer Contracts,
 * 5 Reports (PDF 1.4 Binary & Formula-Safe CSV), and Optional Gemini Report Explainer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { db } from '../../server/db.ts';
import { generateInstitutionalGeminiContent } from '../../server/engines/geminiEngine.ts';
import { sendInterMindMessage } from '../../server/engines/interMindBus.ts';
import { isOfflineBuildMode } from '../../server/offlineMode.ts';
import {
  appendEmp007AuditLog,
  canonicalJsonHash,
  EMP007_MODEL_VERSION,
  EMP007_SCHEMA_VERSION,
  ensureEmp007Database,
  getActiveEmp007ModelVersion,
  resolveSafeEmp007StoragePath,
  sha256Hex,
} from './db.ts';
import { listEngineCatalog } from './engines/index.ts';
import { listEmp007Datasets } from './instrumentAndDataEngine.ts';
import type { InstitutionalPeerContract } from './types.ts';

export type Emp007ReportCategory =
  | 'ENTRY_OPTIMIZATION'
  | 'EXIT_OPTIMIZATION'
  | 'EXECUTION_QUALITY'
  | 'OPTIMIZATION_PERFORMANCE'
  | 'RESEARCH_EVIDENCE_VALIDATION';

export const EMP007_REPORT_TITLES: Record<Emp007ReportCategory, string> = {
  ENTRY_OPTIMIZATION: 'ENTRY OPTIMIZATION REPORT',
  EXIT_OPTIMIZATION: 'EXIT OPTIMIZATION REPORT',
  EXECUTION_QUALITY: 'EXECUTION QUALITY REPORT',
  OPTIMIZATION_PERFORMANCE: 'OPTIMIZATION PERFORMANCE REPORT',
  RESEARCH_EVIDENCE_VALIDATION: 'RESEARCH EVIDENCE & VALIDATION REPORT',
};

export function forbidEmp007ProhibitedAction(
  actorId: string,
  actorRole: string,
  attemptedAction: string,
  payload: unknown
): never {
  ensureEmp007Database();
  const now = new Date().toISOString();
  const failureId = `FAIL7-BOUNDARY-${Date.now()}`;
  db.prepare(
    `INSERT INTO emp007_failed_executions (failure_id, experiment_id, category, severity, engine_id, trade_id, summary, root_cause, remediation, status, created_by, created_at)
     VALUES (?, NULL, 'PROHIBITED_AUTHORITY_ATTEMPT', 'CRITICAL', 'EMP007_BOUNDARY_GUARD', NULL, ?, 'Attempted unauthorized live execution, capital sizing, or risk limit override via EMP-007.', 'Blocked at HTTP 403 boundary per Mandate Sec. 1 & 20.', 'MITIGATED', ?, ?)`
  ).run(failureId, `Blocked prohibited action: ${attemptedAction}`, actorId, now);

  appendEmp007AuditLog(actorId, actorRole, 'PROHIBITED_AUTHORITY_BLOCKED', 'emp007_boundary', attemptedAction, {
    payload,
    failureId,
  });

  throw new Error(`ERR_EMP007_PROHIBITED_AUTHORITY: ${attemptedAction} is strictly prohibited on EMP-007 (NO real-money trading, NO capital authority, NO MGR-003 override).`);
}

export function reviewEmp007Experiment(
  experimentId: string,
  decision: 'APPROVED' | 'REJECTED',
  notes: string,
  reviewerId: string,
  reviewerRole: string
) {
  ensureEmp007Database();
  const exp = db
    .prepare(`SELECT experiment_id, created_by, reproducibility_hash FROM emp007_experiments WHERE experiment_id = ?`)
    .get(experimentId) as { experiment_id: string; created_by: string; reproducibility_hash: string } | undefined;
  if (!exp) {
    throw new Error(`ERR_EXPERIMENT_NOT_FOUND: ${experimentId}`);
  }
  const normalizedRole = reviewerRole.toUpperCase();
  if (exp.created_by === reviewerId && !['AUDITOR', 'MGR-004', 'SUPER ADMIN'].includes(normalizedRole)) {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: Analyst cannot self-approve own optimization experiment.');
  }
  if (exp.created_by === reviewerId && normalizedRole === 'EMPLOYEE_007') {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: Separation of duties prevents creator approval.');
  }
  if (!['AUDITOR', 'MGR-004', 'MGR-002', 'SUPER ADMIN', 'RISK OFFICER'].includes(normalizedRole)) {
    throw new Error('ERR_RBAC_FORBIDDEN: Independent Auditor or Manager role required for experiment review.');
  }

  const now = new Date().toISOString();
  const reviewId = `REV7-${Date.now()}`;
  db.prepare(
    `INSERT INTO emp007_experiment_reviews (review_id, experiment_id, approval_status, reviewer_id, reviewer_role, notes, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(reviewId, experimentId, decision, reviewerId, reviewerRole, notes, now);

  appendEmp007AuditLog(reviewerId, reviewerRole, 'REVIEW_EXPERIMENT', 'emp007_experiments', experimentId, {
    decision,
    reviewId,
    reproducibilityHash: exp.reproducibility_hash,
  });

  return { reviewId, experimentId, approvalStatus: decision, reviewerId, reviewerRole, notes, reviewedAt: now };
}

export function registerEmp007ModelVersion(
  versionId: string,
  changeReason: string,
  actorId: string,
  actorRole: string
) {
  ensureEmp007Database();
  if (!/^[a-zA-Z0-9_.\-]{3,64}$/.test(versionId)) {
    throw new Error('ERR_INVALID_VERSION_ID: Must match ^[a-zA-Z0-9_.-]{3,64}$');
  }
  const now = new Date().toISOString();
  const configHash = canonicalJsonHash({ versionId, engines: listEngineCatalog().length, schema: EMP007_SCHEMA_VERSION });
  db.prepare(
    `INSERT INTO emp007_model_versions (version_id, config_hash, change_reason, approval_status, is_active, created_by, approved_by, created_at, updated_at)
     VALUES (?, ?, ?, 'PENDING_AUDIT', 0, ?, NULL, ?, ?)`
  ).run(versionId, configHash, changeReason, actorId, now, now);

  appendEmp007AuditLog(actorId, actorRole, 'REGISTER_MODEL_VERSION', 'emp007_model_versions', versionId, { configHash, changeReason });
  return db.prepare(`SELECT * FROM emp007_model_versions WHERE version_id = ?`).get(versionId);
}

/**
 * Optional server-side report explanation via @google/genai (strictly gated & validated).
 * Never runs when OFFLINE_BUILD_MODE = true or GEMINI_API_KEY is absent; never modifies numbers.
 */
async function explainEmp007ReportWithGemini(
  category: Emp007ReportCategory,
  factsPayload: Record<string, unknown>
): Promise<{ explanation: string | null; status: string; model?: string | null; fallbackUsed?: boolean }> {
  if (isOfflineBuildMode()) {
    return { explanation: null, status: 'SKIPPED_OFFLINE_BUILD_MODE' };
  }
  const prompt = [
    `Summarize strictly from these verified XAUUSD execution metrics for EMP-007 (${EMP007_REPORT_TITLES[category]}).`,
    'Return JSON with field "summary" (2-4 factual sentences). Do NOT invent any numbers or claims outside JSON.',
    JSON.stringify(factsPayload).slice(0, 5000),
  ].join('\n');

  const res = await generateInstitutionalGeminiContent({
    contents: prompt,
    responseMimeType: 'application/json',
    useThinkingConfig: false,
  });

  if (res.offlineBlocked) {
    return { explanation: null, status: 'SKIPPED_OFFLINE_BUILD_MODE' };
  }
  if (!res.configured) {
    return { explanation: null, status: 'SKIPPED_GEMINI_API_KEY_NOT_CONFIGURED' };
  }
  if (!res.ok) {
    return {
      explanation: null,
      status: `FALLBACK_UNAVAILABLE: ${(res.error || 'error').slice(0, 120)}`,
    };
  }
  try {
    const parsed = JSON.parse(res.text || '') as { summary?: string };
    if (typeof parsed.summary === 'string' && parsed.summary.trim().length > 10) {
      const modelTag = String(res.model || 'gemini').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      return {
        explanation: parsed.summary.trim(),
        status: `GENERATED_${modelTag}`,
        model: res.model,
        fallbackUsed: res.fallbackUsed,
      };
    }
    return { explanation: null, status: 'REJECTED_SCHEMA_INVALID' };
  } catch (err) {
    return {
      explanation: null,
      status: `FALLBACK_UNAVAILABLE: ${err instanceof Error ? err.message.slice(0, 120) : 'error'}`,
    };
  }
}

export async function generateEmp007Report(
  category: Emp007ReportCategory,
  datasetId: string,
  actorId = 'OWNER',
  actorRole = 'SUPER ADMIN'
) {
  ensureEmp007Database();
  const title = EMP007_REPORT_TITLES[category];
  if (!title) {
    throw new Error(`ERR_INVALID_REPORT_CATEGORY: ${category}`);
  }
  const datasets = listEmp007Datasets();
  const ds = datasets.find((d) => d.datasetId === datasetId) || datasets[0];
  if (!ds) {
    throw new Error('ERR_NO_DATASET_AVAILABLE');
  }

  const experiments = db
    .prepare(`SELECT * FROM emp007_experiments WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 10`)
    .all(ds.datasetId) as Array<Record<string, unknown>>;
  const entryRules = db.prepare(`SELECT * FROM emp007_entry_rules ORDER BY created_at DESC LIMIT 10`).all();
  const exitRules = db.prepare(`SELECT * FROM emp007_exit_rules ORDER BY created_at DESC LIMIT 10`).all();
  const costRecords = db.prepare(`SELECT * FROM emp007_trade_cost_records ORDER BY created_at DESC LIMIT 10`).all();
  const wfResults = db.prepare(`SELECT wf_id, folds_count, embargo_bars, oos_isolated, avg_is_expectancy_r, avg_oos_expectancy_r, untouched_final_expectancy_r, degradation_pct, passed, created_at FROM emp007_walk_forward_results ORDER BY created_at DESC LIMIT 5`).all();
  const testEvidence = db.prepare(`SELECT test_id, status, category FROM emp007_validation_evidence ORDER BY test_id ASC`).all() as Array<{ test_id: string; status: string; category: string }>;
  const failures = db.prepare(`SELECT * FROM emp007_failed_executions ORDER BY created_at DESC LIMIT 10`).all();

  const limitations: string[] = [
    ds.isSyntheticDemo ? 'DEMONSTRATION DATA: Report references synthetic XAUUSD demonstration bars.' : 'HISTORICAL UPLOAD: Evaluated on user-supplied normalized XAUUSD bars.',
    'OHLC bars cannot prove tick-level intrabar ordering; simultaneous SL/TP hits are marked ambiguous and resolved conservatively.',
    process.env.EMP008_NEWS_API_URL ? 'EMP-008 news feed configured.' : 'EMP-008 live news feed is NOT CONFIGURED.',
  ];

  const payload: Record<string, unknown> = {
    reportCategory: category,
    title,
    instrument: 'XAUUSD',
    dataset: {
      datasetId: ds.datasetId,
      timeframe: ds.timeframe,
      dataClass: ds.dataClass,
      candleCount: ds.candleCount,
      qualityStatus: ds.qualityStatus,
      datasetHash: ds.datasetHash,
    },
    experimentsSummary: experiments.map((e) => ({
      experimentId: e.experiment_id,
      type: e.experiment_type,
      trades: e.total_trades,
      netExpectancyR: e.net_expectancy_r,
      profitFactor: e.profit_factor,
      netPnlUsd: e.net_pnl_usd,
      maxDrawdownPct: e.max_drawdown_pct,
      reproducibilityHash: e.reproducibility_hash,
    })),
    entryRules,
    exitRules,
    costLedgerRecords: costRecords,
    walkForwardResults: wfResults,
    validationSuiteSummary: {
      totalTests: testEvidence.length,
      passed: testEvidence.filter((t) => t.status === 'PASS').length,
      failed: testEvidence.filter((t) => t.status === 'FAIL').length,
      notRun: testEvidence.filter((t) => t.status === 'NOT RUN').length,
    },
    failuresAndDiagnostics: failures,
  };

  const aiExplain = await explainEmp007ReportWithGemini(category, payload);
  const now = new Date().toISOString();
  const modelVersion = getActiveEmp007ModelVersion();
  const reportId = `RPT7-${category.slice(0, 6)}-${Date.now()}`;
  const methodology = `Deterministic XAUUSD execution optimization using 30 modular engines across ${ds.timeframe} data (${ds.normalizedVersion}).`;
  const reportHash = canonicalJsonHash({ reportId, category, datasetId: ds.datasetId, modelVersion, payload });

  db.prepare(
    `INSERT INTO emp007_reports (
      report_id, report_category, title, dataset_id, model_version,
      data_sources_json, methodology, limitations_json, payload_json,
      ai_explanation, report_hash, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    reportId,
    category,
    title,
    ds.datasetId,
    modelVersion,
    JSON.stringify([`${ds.dataClass}:${ds.datasetId}`, 'SQLite:emp007_experiments']),
    methodology,
    JSON.stringify(limitations),
    JSON.stringify({ ...payload, aiExplanationStatus: aiExplain.status }),
    aiExplain.explanation,
    reportHash,
    actorId,
    now
  );

  appendEmp007AuditLog(actorId, actorRole, 'GENERATE_REPORT', 'emp007_reports', reportId, {
    category,
    datasetId: ds.datasetId,
    reportHash,
  });

  return {
    reportId,
    reportCategory: category,
    title,
    datasetId: ds.datasetId,
    modelVersion,
    methodology,
    limitations,
    payload,
    aiExplanation: aiExplain.explanation,
    aiExplanationStatus: aiExplain.status,
    reportHash,
    createdAt: now,
  };
}

export function sanitizeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function exportEmp007ReportCsv(reportId: string): { filename: string; csv: string } {
  ensureEmp007Database();
  const row = db.prepare(`SELECT * FROM emp007_reports WHERE report_id = ?`).get(reportId) as Record<string, unknown> | undefined;
  if (!row) throw new Error(`ERR_REPORT_NOT_FOUND: ${reportId}`);

  const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
  const exps = (payload.experimentsSummary as Array<Record<string, unknown>>) || [];
  const lines = [
    ['report_id', 'category', 'title', 'dataset_id', 'model_version', 'report_hash', 'created_at'].map(sanitizeCsvCell).join(','),
    [row.report_id, row.report_category, row.title, row.dataset_id, row.model_version, row.report_hash, row.created_at].map(sanitizeCsvCell).join(','),
    '',
    ['experiment_id', 'type', 'trades', 'net_expectancy_r', 'profit_factor', 'net_pnl_usd', 'max_drawdown_pct', 'reproducibility_hash']
      .map(sanitizeCsvCell)
      .join(','),
    ...exps.map((e) =>
      [e.experimentId, e.type, e.trades, e.netExpectancyR, e.profitFactor, e.netPnlUsd, e.maxDrawdownPct, e.reproducibilityHash]
        .map(sanitizeCsvCell)
        .join(',')
    ),
  ];

  const csv = lines.join('\r\n');
  const exportPath = resolveSafeEmp007StoragePath('exports', `${reportId}.csv`);
  fs.writeFileSync(exportPath, csv, 'utf8');
  return { filename: `${reportId}.csv`, csv };
}

/**
 * Generates a valid binary PDF 1.4 document with proper xref table and %%EOF trailer.
 */
export function exportEmp007ReportPdf(reportId: string): { filename: string; pdfBuffer: Buffer } {
  ensureEmp007Database();
  const row = db.prepare(`SELECT * FROM emp007_reports WHERE report_id = ?`).get(reportId) as Record<string, unknown> | undefined;
  if (!row) throw new Error(`ERR_REPORT_NOT_FOUND: ${reportId}`);

  const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
  const limitations = JSON.parse(String(row.limitations_json)) as string[];
  const exps = (payload.experimentsSummary as Array<Record<string, unknown>>) || [];

  const escPdf = (s: string) => s.replace(/[^\x20-\x7E]/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const lines: string[] = [
    'SUPREME GOLD AI INSTITUTION - EMP-007 TITAN EXECUTION SUPREME',
    `${String(row.title)} (${String(row.report_id)})`,
    `Instrument: XAUUSD | Model: ${String(row.model_version)} | Dataset: ${String(row.dataset_id)}`,
    `Report Hash (SHA-256): ${String(row.report_hash)}`,
    `Generated At: ${String(row.created_at)}`,
    '--------------------------------------------------------------------------',
    `Methodology: ${String(row.methodology)}`,
    'Limitations:',
    ...limitations.slice(0, 4).map((l, idx) => `  ${idx + 1}. ${l.slice(0, 92)}`),
    '--------------------------------------------------------------------------',
    'Experiments Summary:',
    ...(exps.length > 0
      ? exps.slice(0, 8).map(
          (e) =>
            `  ${String(e.experimentId)} | ${String(e.type)} | N=${String(e.trades)} | E[R]=${String(e.netExpectancyR)} | PF=${String(e.profitFactor)} | Net=$${String(e.netPnlUsd)}`
        )
      : ['  No executed optimization experiments bound to this dataset yet.']),
  ];

  const streamOps = [
    'BT',
    '/F1 10 Tf',
    '42 750 Td',
    '14 TL',
    ...lines.map((l) => `(${escPdf(l)}) Tj T*`),
    'ET',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamOps, 'ascii')} >>\nstream\n${streamOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdfStr = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdfStr, 'ascii'));
    pdfStr += obj;
  }
  const xrefPos = Buffer.byteLength(pdfStr, 'ascii');
  pdfStr += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdfStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdfStr += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  const pdfBuffer = Buffer.from(pdfStr, 'ascii');
  const exportPath = resolveSafeEmp007StoragePath('exports', `${reportId}.pdf`);
  fs.writeFileSync(exportPath, pdfBuffer);
  return { filename: `${reportId}.pdf`, pdfBuffer };
}

/**
 * Generates or refreshes all 12 Institutional Integration Peer Contracts with strict metadata envelope.
 */
export function buildAll12PeerContracts(datasetId: string): InstitutionalPeerContract[] {
  ensureEmp007Database();
  const datasets = listEmp007Datasets();
  const ds = datasets.find((d) => d.datasetId === datasetId) || datasets[0];
  const latestExp = db.prepare(`SELECT * FROM emp007_experiments ORDER BY created_at DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
  const now = new Date().toISOString();
  const modelVersion = getActiveEmp007ModelVersion();
  const emp008Configured = Boolean(process.env.EMP008_NEWS_API_URL?.trim());
  const emp015Active = Boolean((db.prepare(`SELECT status FROM agents WHERE id = 'EMP-015'`).get() as { status?: string } | undefined)?.status === 'ACTIVE');

  const peers: Array<{
    peerId: string;
    direction: 'INBOUND_TO_EMP007' | 'OUTBOUND_FROM_EMP007';
    availability: 'CONNECTED_INTERNAL' | 'NOT CONFIGURED';
    qualityStatus: 'VALID' | 'DEGRADED' | 'LIMITED';
    payload: Record<string, unknown>;
    limitations: string[];
  }> = [
    {
      peerId: 'EMP-001',
      direction: 'INBOUND_TO_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { marketStructure: 'XAUUSD_SWING_PIVOTS_AND_REGIME', consumerEngine: 'E07_STRUCTURE_ENTRY' },
      limitations: ds?.isSyntheticDemo ? ['Consuming DEMONSTRATION DATA pivots unless historical dataset supplied.'] : [],
    },
    {
      peerId: 'EMP-002',
      direction: 'INBOUND_TO_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { priceActionSignals: 'WICK_REJECTION_AND_ENGULFING', consumerEngine: 'E08_PRICE_ACTION_ENTRY' },
      limitations: [],
    },
    {
      peerId: 'EMP-003',
      direction: 'INBOUND_TO_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { supplyDemandZones: 'CAUSAL_ZONE_BOUNDARIES', consumerEngine: 'E10_ZONE_ENTRY' },
      limitations: [],
    },
    {
      peerId: 'EMP-004',
      direction: 'INBOUND_TO_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { volatilityMetrics: 'CAUSAL_ATR14_AND_SHOCK_GUARD', consumerEngine: 'E11_VOL_ADAPTIVE_ENTRY' },
      limitations: [],
    },
    {
      peerId: 'EMP-005',
      direction: 'OUTBOUND_FROM_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { executionResearchArtifact: latestExp ? latestExp.experiment_id : 'AWAITING_RUN', netExpectancyR: latestExp?.net_expectancy_r ?? null },
      limitations: ['EMP-007 supplies execution optimization specs; does not replace EMP-005 strategy research.'],
    },
    {
      peerId: 'EMP-006',
      direction: 'INBOUND_TO_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { liquidityLevelsAndSweeps: 'BSL_SSL_SWEEP_RECLAIM', consumerEngine: 'E09_LIQUIDITY_ENTRY' },
      limitations: [],
    },
    {
      peerId: 'EMP-008',
      direction: 'INBOUND_TO_EMP007',
      availability: emp008Configured ? 'CONNECTED_INTERNAL' : 'NOT CONFIGURED',
      qualityStatus: emp008Configured ? 'VALID' : 'LIMITED',
      payload: { newsCalendarEvents: emp008Configured ? 'CONNECTED' : 'UNAVAILABLE_NO_FEED', consumerEngine: 'E22_NEWS_EXIT' },
      limitations: emp008Configured ? [] : ['EMP-008 economic news feed endpoint is NOT CONFIGURED; E22 runs in passive disclosure mode.'],
    },
    {
      peerId: 'MGR-002',
      direction: 'OUTBOUND_FROM_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { strategyExecutionSpecs: latestExp ? latestExp.experiment_id : 'BASELINE_READY', requiresIndependentReview: true },
      limitations: [],
    },
    {
      peerId: 'MGR-003',
      direction: 'OUTBOUND_FROM_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { stopDistanceAndMaeMetrics: 'SL_AND_MAE_MFE_HANDOFF', overridesRiskLimits: false },
      limitations: ['Read-only handoff; EMP-007 cannot alter MGR-003 capital or drawdown ceilings.'],
    },
    {
      peerId: 'MGR-004',
      direction: 'OUTBOUND_FROM_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { auditChainAndValidationEvidence: 'SHA256_IMMUTABLE_EVIDENCE', selfApprovalPermitted: false },
      limitations: [],
    },
    {
      peerId: 'EMP-014',
      direction: 'OUTBOUND_FROM_EMP007',
      availability: 'CONNECTED_INTERNAL',
      qualityStatus: 'VALID',
      payload: { qaTestRegistryCount: 40, reproducibilityHash: latestExp?.reproducibility_hash ?? null },
      limitations: [],
    },
    {
      peerId: 'EMP-015',
      direction: 'OUTBOUND_FROM_EMP007',
      availability: emp015Active ? 'CONNECTED_INTERNAL' : 'NOT CONFIGURED',
      qualityStatus: emp015Active ? 'VALID' : 'LIMITED',
      payload: { executionResearchHandoffOnly: true, liveOrderAuthority: false },
      limitations: emp015Active ? ['Advisory handoff only; no live broker execution.'] : ['EMP-015 external execution gateway is NOT CONFIGURED; EMP-007 remains pure research.'],
    },
  ];

  const stmt = db.prepare(
    `INSERT OR REPLACE INTO emp007_peer_contracts (
      contract_id, source_id, destination_id, message_id, timestamp,
      data_version, schema_version, rule_version, peer_availability, quality_status, contract_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const contracts: InstitutionalPeerContract[] = peers.map((p) => {
    const sourceId = p.direction === 'INBOUND_TO_EMP007' ? p.peerId : 'EMP-007';
    const destinationId = p.direction === 'INBOUND_TO_EMP007' ? 'EMP-007' : p.peerId;
    const contractId = `CTR7-${p.peerId}`;
    const c: InstitutionalPeerContract = {
      contractId,
      sourceId,
      destinationId,
      messageId: `MSG7-${p.peerId}-${sha256Hex(`${now}|${p.peerId}`).slice(0, 10)}`,
      timestamp: now,
      dataVersion: ds ? ds.normalizedVersion : 'NO_DATASET',
      schemaVersion: EMP007_SCHEMA_VERSION,
      ruleVersion: modelVersion,
      peerAvailability: p.availability,
      payload: p.payload,
      qualityStatus: p.qualityStatus,
      limitations: p.limitations,
    };
    stmt.run(
      c.contractId,
      c.sourceId,
      c.destinationId,
      c.messageId,
      c.timestamp,
      c.dataVersion,
      c.schemaVersion,
      c.ruleVersion,
      c.peerAvailability,
      c.qualityStatus,
      JSON.stringify(c)
    );
    // Real institutional delivery over interMindBus for outbound registered units
    if (p.direction === 'OUTBOUND_FROM_EMP007' && ['MGR-002', 'MGR-003', 'MGR-004', 'EMP-005', 'EMP-014', 'EMP-015'].includes(p.peerId)) {
      try {
        sendInterMindMessage({
          senderId: 'EMP-007',
          receiverId: p.peerId,
          subject: `EMP-007 Peer Contract · ${c.contractId} (${c.qualityStatus})`,
          body: `Execution research contract dispatched to ${p.peerId}. Availability=${c.peerAvailability}, dataVersion=${c.dataVersion}, schemaVersion=${c.schemaVersion}.`,
          messageType: 'EXECUTION_CONTRACT_HANDOFF',
          priority: 'MEDIUM',
          payload: { contractId: c.contractId, qualityStatus: c.qualityStatus, peerAvailability: c.peerAvailability, dataVersion: c.dataVersion, ...p.payload },
          idempotencyKey: `emp007-ctr-${c.contractId}-${c.dataVersion}-${c.ruleVersion}`,
          idPrefix: 'MSG7',
        });
      } catch {
        // Non-fatal: contract row remains durably persisted in emp007_peer_contracts
      }
    }
    return c;
  });

  return contracts;
}
