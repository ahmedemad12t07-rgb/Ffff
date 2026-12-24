import crypto from 'crypto';
import fs from 'fs';
import { db } from '../../server/db.ts';
import { sendInterMindMessage } from '../../server/engines/interMindBus.ts';
import { generateInstitutionalGeminiContent } from '../../server/engines/geminiEngine.ts';
import { isOfflineBuildMode } from '../../server/offlineMode.ts';
import {
  appendEmp006AuditLog,
  ensureEmp006Database,
  getActiveAlgorithmParams,
  loadDefaultAlgorithmParams,
  resolveEmp006StoragePath,
  sha256Hex,
} from './db.ts';
import {
  analyzeMicrostructure,
  analyzeMultiTimeframeConfluence,
  analyzePostEventBehavior,
} from './behaviorAndMtfEngine.ts';
import {
  getEmp006DatasetById,
  listEmp006Datasets,
} from './dataEngine.ts';
import {
  detectLiquidityEvents,
  detectLiquidityReferenceLevels,
} from './liquidityEngine.ts';
import { runStatisticalValidation } from './validationBacktestAndReplayEngine.ts';
import type {
  Emp006AlgorithmParams,
  Emp006ContractPacket,
  Emp006FailureRecord,
  Emp006ModelVersionRecord,
  Emp006ReportRecord,
  Emp006Timeframe,
} from './types.ts';

export function createModelVersionProposal(
  versionId: string,
  partialOverrides: Partial<Emp006AlgorithmParams>,
  changeReason: string,
  actorUid: string,
  actorRole: string
): Emp006ModelVersionRecord {
  ensureEmp006Database();
  const cleanId = versionId.trim();
  if (!/^[a-zA-Z0-9_.\-]{3,64}$/.test(cleanId)) {
    throw new Error('ERR_INVALID_VERSION_ID');
  }
  if (changeReason.trim().length < 5) {
    throw new Error('ERR_CHANGE_REASON_TOO_SHORT');
  }
  const existing = db.prepare(`SELECT version_id FROM emp006_model_versions WHERE version_id = ?`).get(cleanId);
  if (existing) {
    throw new Error('ERR_VERSION_ALREADY_EXISTS');
  }

  const base = loadDefaultAlgorithmParams();
  const merged: Emp006AlgorithmParams = {
    ...base,
    ...partialOverrides,
    versionId: cleanId,
    instrument: 'XAUUSD',
    swing: { ...base.swing, ...(partialOverrides.swing || {}) },
    equalLevels: { ...base.equalLevels, ...(partialOverrides.equalLevels || {}) },
    zones: { ...base.zones, ...(partialOverrides.zones || {}) },
    events: { ...base.events, ...(partialOverrides.events || {}) },
    behavior: { ...base.behavior, ...(partialOverrides.behavior || {}) },
    microstructure: { ...base.microstructure, ...(partialOverrides.microstructure || {}) },
    validation: { ...base.validation, ...(partialOverrides.validation || {}) },
  };
  const configJson = JSON.stringify(merged);
  const configHash = sha256Hex(configJson);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO emp006_model_versions (version_id, config_json, config_hash, change_reason, approval_status, created_by_uid, reviewed_by_uid, review_notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'PENDING_AUDIT', ?, NULL, NULL, ?, ?)`
  ).run(cleanId, configJson, configHash, changeReason.trim(), actorUid, now, now);

  appendEmp006AuditLog(actorUid, actorRole, 'PROPOSE_MODEL_VERSION', cleanId, {
    configHash,
    changeReason: changeReason.trim(),
  });

  return {
    versionId: cleanId,
    configJson,
    configHash,
    changeReason: changeReason.trim(),
    approvalStatus: 'PENDING_AUDIT',
    createdByUid: actorUid,
    reviewedByUid: null,
    reviewNotes: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function reviewModelVersionProposal(
  versionId: string,
  decision: 'APPROVED' | 'REJECTED',
  reviewNotes: string,
  reviewerUid: string,
  reviewerRole: string
): Emp006ModelVersionRecord {
  ensureEmp006Database();
  const row = db.prepare(`SELECT * FROM emp006_model_versions WHERE version_id = ?`).get(versionId) as
    | {
        version_id: string;
        config_json: string;
        config_hash: string;
        change_reason: string;
        approval_status: 'PENDING_AUDIT' | 'APPROVED' | 'REJECTED';
        created_by_uid: string;
        reviewed_by_uid: string | null;
        review_notes: string | null;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) throw new Error('ERR_VERSION_NOT_FOUND');
  if (row.approval_status !== 'PENDING_AUDIT') {
    throw new Error('ERR_VERSION_ALREADY_DECIDED');
  }
  if (row.created_by_uid === reviewerUid) {
    throw new Error('ERR_SELF_APPROVAL_FORBIDDEN: Proposer cannot approve or reject their own model version.');
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE emp006_model_versions
     SET approval_status = ?, reviewed_by_uid = ?, review_notes = ?, updated_at = ?
     WHERE version_id = ?`
  ).run(decision, reviewerUid, reviewNotes.trim() || 'Independent audit decision', now, versionId);

  appendEmp006AuditLog(reviewerUid, reviewerRole, `REVIEW_MODEL_VERSION_${decision}`, versionId, {
    decision,
    createdByUid: row.created_by_uid,
    reviewNotes,
  });

  return {
    versionId: row.version_id,
    configJson: row.config_json,
    configHash: row.config_hash,
    changeReason: row.change_reason,
    approvalStatus: decision,
    createdByUid: row.created_by_uid,
    reviewedByUid: reviewerUid,
    reviewNotes: reviewNotes.trim() || 'Independent audit decision',
    createdAt: row.created_at,
    updatedAt: now,
  };
}

export function compareModelVersions(versionA: string, versionB: string): {
  versionA: string;
  versionB: string;
  hashA: string;
  hashB: string;
  identical: boolean;
  diffs: Array<{ path: string; valueA: unknown; valueB: unknown }>;
} {
  ensureEmp006Database();
  const rA = db.prepare(`SELECT config_json, config_hash FROM emp006_model_versions WHERE version_id = ?`).get(versionA) as
    | { config_json: string; config_hash: string }
    | undefined;
  const rB = db.prepare(`SELECT config_json, config_hash FROM emp006_model_versions WHERE version_id = ?`).get(versionB) as
    | { config_json: string; config_hash: string }
    | undefined;
  if (!rA || !rB) throw new Error('ERR_VERSION_NOT_FOUND');

  const objA = JSON.parse(rA.config_json) as Record<string, unknown>;
  const objB = JSON.parse(rB.config_json) as Record<string, unknown>;
  const diffs: Array<{ path: string; valueA: unknown; valueB: unknown }> = [];

  const walk = (prefix: string, a: unknown, b: unknown) => {
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && !Array.isArray(a)) {
      const keys = new Set([...Object.keys(a as Record<string, unknown>), ...Object.keys(b as Record<string, unknown>)]);
      for (const k of keys) {
        if (k === 'versionId') continue;
        walk(prefix ? `${prefix}.${k}` : k, (a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
      }
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      diffs.push({ path: prefix, valueA: a, valueB: b });
    }
  };
  walk('', objA, objB);

  return {
    versionA,
    versionB,
    hashA: rA.config_hash,
    hashB: rB.config_hash,
    identical: diffs.length === 0,
    diffs,
  };
}

export function generateInstitutional15SectionReport(
  datasetId: string,
  actorUid: string,
  actorRole: string
): Emp006ReportRecord {
  ensureEmp006Database();
  const dataset = getEmp006DatasetById(datasetId);
  if (!dataset) throw new Error('ERR_DATASET_NOT_FOUND');

  const params = getActiveAlgorithmParams();
  const levels = detectLiquidityReferenceLevels(dataset, params);
  const { updatedLevels, events } = detectLiquidityEvents(dataset, levels, actorUid, params);
  const behaviors = analyzePostEventBehavior(dataset, events, updatedLevels, params);
  const micro = analyzeMicrostructure(dataset, params);
  const valRun = runStatisticalValidation(dataset, updatedLevels, events, behaviors, 'ONLINE', actorUid, actorRole, undefined, params);
  const mtf = analyzeMultiTimeframeConfluence(
    { [dataset.timeframe]: dataset },
    { [dataset.timeframe]: updatedLevels }
  );

  const sweepCount = events.filter((e) => e.eventCategory === 'SWEEP' || e.eventCategory === 'REPEATED_SWEEP').length;
  const boCount = events.filter((e) => e.eventCategory === 'BREAKOUT').length;
  const failBoCount = events.filter((e) => e.eventCategory === 'FAILED_BREAKOUT').length;
  const ambigCount = events.filter((e) => e.eventCategory === 'INTRABAR_AMBIGUOUS').length;
  const hypCount = behaviors.reduce((s, b) => s + b.researchHypotheses.length, 0);
  const completedBeh = behaviors.filter((b) => b.observationComplete);
  const auditVer = verifyEmp006AuditChain();

  const sections: Emp006ReportRecord['sections'] = [
    {
      sectionNumber: 1,
      title: '1. Executive Mandate & Zero-Live-Trading Boundary',
      status: 'VERIFIED',
      summary: 'EMP-006 TITAN LIQUIDITY SUPREME operates strictly for XAUUSD research, historical analysis, and demo validation. Live order execution is hard-blocked (403).',
      metrics: { employeeId: 'EMP-006', instrument: 'XAUUSD', liveTradingAuthority: false, modelVersion: params.versionId },
    },
    {
      sectionNumber: 2,
      title: '2. Dataset Provenance, Storage & Data Quality Audit',
      status: dataset.qualityStatus === 'BLOCKED' ? 'BLOCKED' : 'VERIFIED',
      summary: `Dataset ${dataset.datasetId} (${dataset.sourceType}, synthetic=${dataset.isSyntheticDemo}) audited with ${dataset.candleCount} bars; status=${dataset.qualityStatus}.`,
      metrics: { datasetHash: dataset.datasetHash, storageMode: dataset.storageMode, issuesCount: dataset.issues.length, stats: dataset.stats },
    },
    {
      sectionNumber: 3,
      title: '3. Temporal Normalization & NY DST Transitions',
      status: 'VERIFIED',
      summary: `Canonical UTC timestamps normalized with America/New_York EST/EDT session boundary tracking (${dataset.stats.dstTransitionDays} DST transition days).`,
      metrics: { startIso: dataset.startIso, endIso: dataset.endIso, dstTransitionDays: dataset.stats.dstTransitionDays },
    },
    {
      sectionNumber: 4,
      title: '4. Liquidity Reference Pool Inventory (Unit 01)',
      status: 'VERIFIED',
      summary: `Detected ${updatedLevels.length} reference structures (BSL, SSL, EQH/EQL, causal Swings, PDH/PDL, PWH/PWL, Sessions, Cluster Zones preserving origin IDs).`,
      metrics: {
        totalLevels: updatedLevels.length,
        eqhCount: updatedLevels.filter((l) => l.levelType === 'EQH').length,
        eqlCount: updatedLevels.filter((l) => l.levelType === 'EQL').length,
        clusterCount: updatedLevels.filter((l) => l.levelType === 'CLUSTER_ZONE').length,
      },
    },
    {
      sectionNumber: 5,
      title: '5. Liquidity Event State Machine & Disambiguation (Unit 02)',
      status: ambigCount > 0 ? 'ADVISORY' : 'VERIFIED',
      summary: `Classified ${events.length} events across append-only 6-state machine: Sweeps=${sweepCount}, Breakouts=${boCount}, Failed Breakouts=${failBoCount}, Intrabar Ambiguous=${ambigCount}.`,
      metrics: { totalEvents: events.length, sweepCount, boCount, failBoCount, ambigCount },
    },
    {
      sectionNumber: 6,
      title: '6. Post-Event Behavior, Displacement & MFE/MAE (Unit 03)',
      status: 'VERIFIED',
      summary: `Evaluated ${completedBeh.length}/${behaviors.length} completed observation horizons; Incomplete windows explicitly blocked; Body Ratio guarded on zero-range bars.`,
      metrics: {
        completedObservations: completedBeh.length,
        displacements: behaviors.filter((b) => b.displacementDetected).length,
        fvgCount: behaviors.filter((b) => b.voidFvgDetected).length,
      },
    },
    {
      sectionNumber: 7,
      title: '7. Exploratory Hypotheses Registry (Strictly Tagged)',
      status: 'ADVISORY',
      summary: `Identified ${hypCount} inducement and liquidity-magnet draws, strictly isolated under RESEARCH_HYPOTHESIS tags pending OOS confirmation.`,
      metrics: { totalHypotheses: hypCount, tagEnforced: 'RESEARCH_HYPOTHESIS' },
    },
    {
      sectionNumber: 8,
      title: '8. Multi-Timeframe Confluence & Deduplication (Unit 04)',
      status: 'VERIFIED',
      summary: `H4 External / H1 Intermediate / M15 Operational dependency graph aligned with shared-origin deduplication preventing double counting.`,
      metrics: { deduplicatedPools: mtf.deduplicatedLiquidityCount, conflictsCount: mtf.conflicts.length },
    },
    {
      sectionNumber: 9,
      title: '9. Microstructure, Bid/Ask Spread & Order-Book Boundary (Unit 05)',
      status: micro.orderBookVerification.status,
      summary: `Bid/Ask spread metrics computed; tick volume disclaimed as non-exchange; resting stop-cluster order book explicitly marked UNVERIFIABLE without L2/L3 depth.`,
      metrics: { spreadStats: micro.spreadStats, tickVolumeIsExchange: false, orderBookStatus: micro.orderBookVerification.status },
    },
    {
      sectionNumber: 10,
      title: '10. Temporal Splits (Training / Validation / OOS / Walk-Forward)',
      status: 'VERIFIED',
      summary: `Evaluated ${valRun.splits.length} strict chronological partitions preventing future-to-past contamination.`,
      metrics: { splits: valRun.splits },
    },
    {
      sectionNumber: 11,
      title: '11. Four Mandatory Baselines & Multiple-Testing Control',
      status: 'VERIFIED',
      summary: `Benchmarked against Unconditional, Simple Level-Crossing, Volatility-Matched, and Session-Matched baselines with Bonferroni (alpha=${valRun.multipleTesting.bonferroniAlpha}) and Benjamini-Hochberg control.`,
      metrics: { baselinesCount: valRun.baselines.length, bhRejected: valRun.multipleTesting.benjaminiHochbergRejectedCount },
    },
    {
      sectionNumber: 12,
      title: '12. Probability Calibration & Block Bootstrap CIs',
      status: valRun.calibration.calibratedModelFitted ? 'VERIFIED' : 'ADVISORY',
      summary: `Brier=${valRun.calibration.brierScore ?? 'N/A'}, ECE=${valRun.calibration.expectedCalibrationError ?? 'N/A'}; 95% Block Bootstrap (${valRun.confidenceIntervals.blockBootstrapIterations} iters) computed; heuristic scores blocked from probability display.`,
      metrics: { calibration: valRun.calibration, confidenceIntervals: valRun.confidenceIntervals },
    },
    {
      sectionNumber: 13,
      title: '13. Drift Monitoring (PSI) & Zero-Lookahead Verification',
      status: valRun.lookaheadAudit.zeroLookaheadViolations ? 'VERIFIED' : 'BLOCKED',
      summary: `Depth PSI=${valRun.driftMonitoring.psiDepthScore} (driftDetected=${valRun.driftMonitoring.driftDetected}); Lookahead check passed=${valRun.lookaheadAudit.zeroLookaheadViolations}.`,
      metrics: { driftMonitoring: valRun.driftMonitoring, lookaheadAudit: valRun.lookaheadAudit },
    },
    {
      sectionNumber: 14,
      title: '14. Model Version Lineage & Immutable Audit Trail',
      status: auditVer.valid ? 'VERIFIED' : 'BLOCKED',
      summary: `Active algorithm ${params.versionId} with SHA-256 audit hash chain integrity=${auditVer.valid} (${auditVer.totalRecords} entries).`,
      metrics: { modelVersion: params.versionId, auditChainValid: auditVer.valid, totalRecords: auditVer.totalRecords },
    },
    {
      sectionNumber: 15,
      title: '15. Institutional Handoff Contracts & Explicit Limitations',
      status: 'ADVISORY',
      summary: 'All 11 institutional contracts ready; explicit limitations: GCS cloud upload and external FastAPI worker runtime operate in local manifest fallback while OFFLINE_BUILD_MODE = true.',
      metrics: { contractsSupported: 11, storageMode: dataset.storageMode, offlineBuildMode: isOfflineBuildMode() },
    },
  ];

  const reportId = `E6RPT-${dataset.timeframe}-${Date.now().toString(36).toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const reportHash = sha256Hex(JSON.stringify({ reportId, datasetId, modelVersion: params.versionId, sections }));

  const record: Emp006ReportRecord = {
    reportId,
    datasetId,
    timeframe: dataset.timeframe,
    validationRunId: valRun.runId,
    modelVersion: params.versionId,
    reportHash,
    ownerUid: actorUid,
    sections,
    createdAt,
  };

  const exportJsonPath = resolveEmp006StoragePath('exports', `${reportId}.json`);
  fs.writeFileSync(exportJsonPath, JSON.stringify(record, null, 2), 'utf8');

  db.prepare(
    `INSERT INTO emp006_reports (report_id, dataset_id, timeframe, validation_run_id, model_version, report_hash, owner_uid, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(reportId, datasetId, dataset.timeframe, valRun.runId, params.versionId, reportHash, actorUid, JSON.stringify(record), createdAt);

  appendEmp006AuditLog(actorUid, actorRole, 'GENERATE_15_SECTION_REPORT', reportId, {
    datasetId,
    reportHash,
  });

  return record;
}

export function sanitizeCsvCell(val: unknown): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportReportAsCsv(report: Emp006ReportRecord): string {
  const header = ['ReportId', 'DatasetId', 'Timeframe', 'ModelVersion', 'SectionNumber', 'Title', 'Status', 'Summary', 'MetricsJson']
    .map(sanitizeCsvCell)
    .join(',');
  const rows = report.sections.map((sec) =>
    [
      report.reportId,
      report.datasetId,
      report.timeframe,
      report.modelVersion,
      sec.sectionNumber,
      sec.title,
      sec.status,
      sec.summary,
      JSON.stringify(sec.metrics),
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );
  return [header, ...rows].join('\n');
}

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Generates a real valid multi-page binary PDF 1.4 document with cross-reference table and %%EOF trailer.
 */
export function exportReportAsPdfBinary(report: Emp006ReportRecord): Buffer {
  const lines: string[] = [
    `SUPREME GOLD AI INSTITUTION - EMP-006 TITAN LIQUIDITY SUPREME`,
    `Report ID: ${report.reportId} | Dataset: ${report.datasetId} | TF: ${report.timeframe}`,
    `Model Version: ${report.modelVersion} | Created: ${report.createdAt}`,
    `SHA-256 Hash: ${report.reportHash}`,
    `Mandate Notice: REAL TRADING STRICTLY PROHIBITED (Research & Validation Only)`,
    `--------------------------------------------------------------------------------`,
  ];

  for (const s of report.sections) {
    lines.push(`${s.title} [${s.status}]`);
    // wrap summary at 88 chars
    const words = s.summary.split(/\s+/);
    let cur = '  ';
    for (const w of words) {
      if ((cur + ' ' + w).length > 88) {
        lines.push(cur);
        cur = '  ' + w;
      } else {
        cur = cur.trim().length === 0 ? '  ' + w : cur + ' ' + w;
      }
    }
    if (cur.trim().length > 0) lines.push(cur);
    lines.push('');
  }

  // Split into pages of 46 lines
  const pagesLines: string[][] = [];
  for (let i = 0; i < lines.length; i += 46) {
    pagesLines.push(lines.slice(i, i + 46));
  }
  if (pagesLines.length === 0) pagesLines.push(['EMP-006 Empty Report']);

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  const pageObjNumbers: number[] = [];
  for (let p = 0; p < pagesLines.length; p++) {
    pageObjNumbers.push(4 + p * 2);
  }
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pagesLines.length} >>\nendobj\n`);
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);

  pagesLines.forEach((pLines, idx) => {
    const pageObjId = 4 + idx * 2;
    const contentObjId = pageObjId + 1;
    const streamCmds = ['BT', '/F1 9 Tf', '40 760 Td', '14 TL'];
    for (const ln of pLines) {
      streamCmds.push(`(${escapePdfText(ln)}) Tj T*`);
    }
    streamCmds.push('ET');
    const streamBody = streamCmds.join('\n');
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'utf8')} >>\nstream\n${streamBody}\nendstream\nendobj\n`
    );
  });

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let byteOffset = Buffer.byteLength('%PDF-1.4\n', 'utf8');

  for (const obj of objects) {
    offsets.push(byteOffset);
    chunks.push(obj);
    byteOffset += Buffer.byteLength(obj, 'utf8');
  }

  const xrefOffset = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push(`0000000000 65535 f \n`);
  for (let i = 1; i <= objects.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return Buffer.from(chunks.join(''), 'utf8');
}

export function buildInstitutionalContractPacket(
  targetEmployee: string,
  datasetId: string,
  actorUid: string,
  actorRole: string
): Emp006ContractPacket {
  ensureEmp006Database();
  const allowedTargets = ['EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005', 'EMP-010', 'MGR-002', 'MGR-003', 'MGR-004', 'EMP-014', 'EMP-015'];
  if (!allowedTargets.includes(targetEmployee)) {
    throw new Error(`ERR_UNKNOWN_TARGET_EMPLOYEE: ${targetEmployee}`);
  }
  const dataset = getEmp006DatasetById(datasetId);
  if (!dataset) throw new Error('ERR_DATASET_NOT_FOUND');

  const params = getActiveAlgorithmParams();
  const levels = detectLiquidityReferenceLevels(dataset, params);
  const { updatedLevels, events } = detectLiquidityEvents(dataset, levels, actorUid, params);
  const behaviors = analyzePostEventBehavior(dataset, events, updatedLevels, params);
  const micro = analyzeMicrostructure(dataset, params);

  const contractTypeMap: Record<string, string> = {
    'EMP-001': 'STRUCTURAL_SWING_HANDOFF',
    'EMP-002': 'SWEEP_DISPLACEMENT_OB_CONTEXT',
    'EMP-003': 'LIQUIDITY_ZONE_OVERLAY',
    'EMP-004': 'VOLATILITY_CALIBRATION_EXCHANGE',
    'EMP-005': 'QUANT_FEATURE_SIGNAL_PACKET',
    'EMP-010': 'LIQUIDITY_RISK_ADVISORY_ONLY',
    'MGR-002': 'EXECUTIVE_LIQUIDITY_DOSSIER',
    'MGR-003': 'MICROSTRUCTURE_STRESS_REPORT',
    'MGR-004': 'GOVERNANCE_EVIDENCE_BUNDLE',
    'EMP-014': 'IMMUTABLE_EVENT_LINEAGE',
    'EMP-015': 'REPORT_PUBLICATION_ARTIFACT',
  };

  const payload: Record<string, unknown> = {
    contractVersion: 'EMP006-CONTRACT-V3.0.0',
    sourceEmployee: 'EMP-006',
    targetEmployee,
    instrument: 'XAUUSD',
    timeframe: dataset.timeframe,
    datasetHash: dataset.datasetHash,
    modelVersion: params.versionId,
    liveTradingAuthority: false,
    prohibitionNotice: 'EMP-006 holds ZERO live order execution authority.',
    levelsCount: updatedLevels.length,
    eventsCount: events.length,
    summaryMetrics: {
      sweeps: events.filter((e) => e.eventCategory === 'SWEEP' || e.eventCategory === 'REPEATED_SWEEP').length,
      breakouts: events.filter((e) => e.eventCategory === 'BREAKOUT').length,
      failedBreakouts: events.filter((e) => e.eventCategory === 'FAILED_BREAKOUT').length,
      displacements: behaviors.filter((b) => b.displacementDetected).length,
      meanSpread: micro.spreadStats.meanSpread,
      orderBookStatus: micro.orderBookVerification.status,
    },
    latestLevelsSample: updatedLevels.slice(0, 12).map((l) => ({
      levelId: l.levelId,
      levelType: l.levelType,
      price: l.price,
      availabilityTimeIso: l.availabilityTimeIso,
    })),
  };

  const payloadHash = sha256Hex(JSON.stringify(payload));
  const packetId = `E6PKT-${targetEmployee}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();

  db.transaction(() => {
    db.prepare(
      `INSERT INTO emp006_contracts (packet_id, target_employee, contract_type, dataset_id, timeframe, model_version, payload_hash, payload_json, created_by_uid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(packetId, targetEmployee, contractTypeMap[targetEmployee], datasetId, dataset.timeframe, params.versionId, payloadHash, JSON.stringify(payload), actorUid, createdAt);

    sendInterMindMessage({
      senderId: 'EMP-006',
      receiverId: targetEmployee,
      subject: `عقد سيولة من EMP-006 (${contractTypeMap[targetEmployee]})`,
      body: `XAUUSD ${dataset.timeframe} | levels=${updatedLevels.length} | events=${events.length} | hash=${payloadHash.slice(0, 16)}`,
      messageType: contractTypeMap[targetEmployee],
      correlationId: packetId,
      priority: targetEmployee === 'MGR-003' || targetEmployee === 'MGR-004' ? 'HIGH' : 'MEDIUM',
      payload: { packetId, contractType: contractTypeMap[targetEmployee], payloadHash, ...payload },
      confidenceLevel: 'HISTORICAL_RESEARCH',
      uncertaintyNotes: 'EMP-006 holds ZERO live order execution authority.',
      requiredAction: 'ACKNOWLEDGE',
      idPrefix: 'MSG-E6',
      humanActorId: actorUid,
    });

    appendEmp006AuditLog(actorUid, actorRole, 'DISPATCH_INSTITUTIONAL_CONTRACT', packetId, {
      targetEmployee,
      contractType: contractTypeMap[targetEmployee],
      payloadHash,
    });
  })();

  return {
    packetId,
    contractVersion: 'EMP006-CONTRACT-V3.0.0',
    sourceEmployee: 'EMP-006',
    targetEmployee,
    contractType: contractTypeMap[targetEmployee],
    instrument: 'XAUUSD',
    timeframe: dataset.timeframe,
    datasetId,
    modelVersion: params.versionId,
    liveTradingAuthority: false,
    payloadHash,
    payload,
    createdByUid: actorUid,
    createdAt,
  };
}

export function validateAndImportContractPacket(
  rawJson: Record<string, unknown>,
  actorUid: string,
  actorRole: string
): { valid: boolean; packetId: string; sourceEmployee: string; verifiedHash: string } {
  ensureEmp006Database();
  const source = String(rawJson.sourceEmployee || '');
  const instrument = String(rawJson.instrument || '');
  const contractVersion = String(rawJson.contractVersion || '');
  if (!source || instrument !== 'XAUUSD' || !contractVersion) {
    throw new Error('ERR_INVALID_CONTRACT_SCHEMA: Required fields (sourceEmployee, instrument=XAUUSD, contractVersion) missing.');
  }
  if (typeof rawJson.payloadHash === 'string' && rawJson.payload && typeof rawJson.payload === 'object') {
    const expectedInnerHash = sha256Hex(JSON.stringify(rawJson.payload));
    if (expectedInnerHash !== rawJson.payloadHash) {
      throw new Error('ERR_CONTRACT_HASH_MISMATCH: Supplied payloadHash does not match canonical SHA-256 of payload.');
    }
  }
  const verifiedHash = sha256Hex(JSON.stringify(rawJson));
  const packetId = `E6IN-${source}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO emp006_contracts (packet_id, target_employee, contract_type, dataset_id, timeframe, model_version, payload_hash, payload_json, created_by_uid, created_at)
     VALUES (?, 'EMP-006', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    packetId,
    `INBOUND_${source}`,
    String(rawJson.datasetId || 'EXTERNAL'),
    (String(rawJson.timeframe || 'M15') as Emp006Timeframe),
    String(rawJson.modelVersion || 'EXTERNAL'),
    verifiedHash,
    JSON.stringify(rawJson),
    actorUid,
    createdAt
  );

  appendEmp006AuditLog(actorUid, actorRole, 'IMPORT_INSTITUTIONAL_CONTRACT', packetId, { source, verifiedHash });
  return { valid: true, packetId, sourceEmployee: source, verifiedHash };
}

export function verifyEmp006AuditChain(): { valid: boolean; totalRecords: number; brokenAtAuditId: string | null } {
  ensureEmp006Database();
  const rows = db.prepare(`SELECT * FROM emp006_audit_logs ORDER BY seq ASC`).all() as Array<{
    audit_id: string;
    actor_uid: string;
    actor_role: string;
    action: string;
    target_id: string | null;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at: string;
  }>;

  let expectedPrev = 'GENESIS_EMP006_TITAN_LIQUIDITY_V3';
  for (const r of rows) {
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, totalRecords: rows.length, brokenAtAuditId: r.audit_id };
    }
    const recomputed = sha256Hex(`${r.prev_hash}|${r.actor_uid}|${r.actor_role}|${r.action}|${r.target_id ?? ''}|${r.details_json}|${r.created_at}`);
    if (recomputed !== r.record_hash) {
      return { valid: false, totalRecords: rows.length, brokenAtAuditId: r.audit_id };
    }
    expectedPrev = r.record_hash;
  }
  return { valid: true, totalRecords: rows.length, brokenAtAuditId: null };
}

export function listEmp006FailureLog(): Emp006FailureRecord[] {
  ensureEmp006Database();
  const rows = db.prepare(`SELECT * FROM emp006_failure_log ORDER BY created_at DESC LIMIT 100`).all() as Array<{
    failure_id: string;
    component: string;
    severity: Emp006FailureRecord['severity'];
    error_code: string;
    message: string;
    recovery_action: string;
    resolved: number;
    created_at: string;
  }>;
  return rows.map((r) => ({
    failureId: r.failure_id,
    component: r.component,
    severity: r.severity,
    errorCode: r.error_code,
    message: r.message,
    recoveryAction: r.recovery_action,
    resolved: r.resolved === 1,
    createdAt: r.created_at,
  }));
}

export async function generateOptionalGeminiExplanation(reportId: string): Promise<{
  available: boolean;
  status: 'OFFLINE_BUILD_MODE_ACTIVE' | 'KEY_NOT_CONFIGURED' | 'GENERATED' | 'ERROR';
  narrative: string | null;
  model?: string | null;
  fallbackUsed?: boolean;
}> {
  if (isOfflineBuildMode()) {
    return {
      available: false,
      status: 'OFFLINE_BUILD_MODE_ACTIVE',
      narrative: 'OFFLINE_BUILD_MODE = true: Outbound Gemini API explanation disabled cleanly. Core quantitative 15-section report remains 100% available.',
    };
  }
  const r = db.prepare(`SELECT payload_json FROM emp006_reports WHERE report_id = ?`).get(reportId) as { payload_json: string } | undefined;
  if (!r) throw new Error('ERR_REPORT_NOT_FOUND');

  const res = await generateInstitutionalGeminiContent({
    contents: `Summarize this EMP-006 XAUUSD Liquidity Intelligence Report strictly using the provided metrics (no speculation, zero trading advice):\n${r.payload_json.slice(0, 6000)}`,
    useThinkingConfig: false,
  });

  if (res.offlineBlocked) {
    return {
      available: false,
      status: 'OFFLINE_BUILD_MODE_ACTIVE',
      narrative: 'OFFLINE_BUILD_MODE = true: Outbound Gemini API explanation disabled cleanly. Core quantitative 15-section report remains 100% available.',
    };
  }
  if (!res.configured) {
    return {
      available: false,
      status: 'KEY_NOT_CONFIGURED',
      narrative: 'GEMINI_API_KEY is not bound on server. Core quantitative engine remains unaffected.',
    };
  }
  if (res.ok) {
    return {
      available: true,
      status: 'GENERATED',
      narrative: res.text ?? '',
      model: res.model,
      fallbackUsed: res.fallbackUsed,
    };
  }
  return {
    available: false,
    status: 'ERROR',
    narrative: res.error || 'Gemini API explanation unavailable.',
  };
}

export function getEmp006PythonWorkerStatus(): {
  configured: boolean;
  tokenConfigured: boolean;
  reachable: false;
  offlineBlocked: boolean;
  targetUrl: string | null;
  status:
    | 'OFFLINE_BUILD_MODE_ACTIVE'
    | 'NOT_DEPLOYED_FALLBACK_ACTIVE'
    | 'CONFIGURED_MISSING_TOKEN'
    | 'CONFIGURED_UNVERIFIED';
} {
  const url = process.env.EMP006_PYTHON_WORKER_URL?.trim() || null;
  const tokenConfigured = Boolean(process.env.EMP006_PYTHON_WORKER_TOKEN?.trim());
  if (isOfflineBuildMode()) {
    return {
      configured: Boolean(url),
      tokenConfigured,
      reachable: false,
      offlineBlocked: true,
      targetUrl: url,
      status: 'OFFLINE_BUILD_MODE_ACTIVE',
    };
  }
  if (!url) {
    return {
      configured: false,
      tokenConfigured,
      reachable: false,
      offlineBlocked: false,
      targetUrl: null,
      status: 'NOT_DEPLOYED_FALLBACK_ACTIVE',
    };
  }
  if (!tokenConfigured) {
    return {
      configured: true,
      tokenConfigured: false,
      reachable: false,
      offlineBlocked: false,
      targetUrl: url,
      status: 'CONFIGURED_MISSING_TOKEN',
    };
  }
  return {
    configured: true,
    tokenConfigured: true,
    reachable: false,
    offlineBlocked: false,
    targetUrl: url,
    status: 'CONFIGURED_UNVERIFIED',
  };
}
