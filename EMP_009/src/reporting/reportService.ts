/**
 * EMP-009 – Institutional Macroeconomic Intelligence Reporting Service (JSON + Real PDF Binary)
 * Separates all 5 finding classes: FACT | HYPOTHESIS | FORECAST | VALIDATED_FINDING | UNCONFIRMED_INFORMATION
 * Enforces explicit NO_TRADE_AUTHORITY and optional gated Gemini narrative synthesis.
 */
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { isOfflineBuildMode } from '../../../server/offlineMode.ts';
import { EMP009_IDENTITY, type FindingClassification } from '../core/types.ts';
import { appendEmp009Audit, db, ensureEmp009Database, sha256Hex } from '../database/db.ts';
import { listEmp009Adapters } from '../adapters/macroAdapters.ts';
import { runAll20Emp009Engines } from '../engines/index.ts';
import { buildAll11Scenarios } from '../engines/engine-018/index.ts';
import { createEngineContext } from '../engines/engineHelpers.ts';
import { reportGenerateSchema } from '../validation/schemas.ts';

export interface InstitutionalMacroReportPayload {
  reportId: string;
  reportType: string;
  instrument: 'XAUUSD';
  institution: string;
  employeeId: string;
  directManager: string;
  executiveAuthority: string;
  modelVersion: string;
  asOfIso: string;
  generatedAt: string;
  noTradeAuthorityDisclaimer: string;
  isDemoDataUsed: boolean;
  offlineBuildMode: boolean;
  dataProvenanceSummary: {
    connectedLiveSources: number;
    totalAdapters: number;
    futureHiddenPitRecords: number;
    dataStatusesPresent: string[];
  };
  classifiedFindings: Array<{
    engineId: string;
    classification: FindingClassification;
    label: string;
    value: string;
    detail: string;
  }>;
  regimeSummary: Record<string, unknown>;
  surpriseSummary: Record<string, unknown>;
  scenariosSummaryCount: number;
  transmissionSummary: Record<string, unknown>;
  auditIntegritySummary: Record<string, unknown>;
  executiveNarrative: string;
  limitations: string[];
  reportHash: string;
}

function escapePdfText(input: string): string {
  return input
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function renderEmp009ReportPdf(payload: InstitutionalMacroReportPayload): Buffer {
  const lines: string[] = [
    `SUPREME GOLD AI INSTITUTION | ${payload.employeeId} - TITAN GOLD MACROECONOMIC INTELLIGENCE`,
    `Report ID: ${payload.reportId} | Type: ${payload.reportType} | Instrument: ${payload.instrument}`,
    `Model Version: ${payload.modelVersion} | AsOf: ${payload.asOfIso}`,
    `Generated At: ${payload.generatedAt} | OfflineMode: ${payload.offlineBuildMode} | DemoData: ${payload.isDemoDataUsed}`,
    `------------------------------------------------------------------------------------------------`,
    `BOUNDARY: ${payload.noTradeAuthorityDisclaimer}`,
    `Provenance: Connected Live Sources = ${payload.dataProvenanceSummary.connectedLiveSources}/${payload.dataProvenanceSummary.totalAdapters} | Hidden Future PIT = ${payload.dataProvenanceSummary.futureHiddenPitRecords}`,
    `Macro Regime: ${String(payload.regimeSummary.macroRegimeLabel ?? 'N/A')} (${String(payload.regimeSummary.regimeState ?? 'UNKNOWN')})`,
    `Surprise Engine: ${String(payload.surpriseSummary.latestClassification ?? 'UNKNOWN')} | Z=${String(payload.surpriseSummary.latestZScore ?? 'N/A')}`,
    `Scenarios Complete: ${payload.scenariosSummaryCount}/11 | Audit Chain Valid: ${String(payload.auditIntegritySummary.auditChainValid ?? false)}`,
    `------------------------------------------------------------------------------------------------`,
    `CLASSIFIED FINDINGS (5 TAXONOMIES):`,
  ];

  for (const f of payload.classifiedFindings.slice(0, 14)) {
    lines.push(`[${f.classification}] ${f.engineId} | ${f.label}: ${f.value}`);
  }

  lines.push(`------------------------------------------------------------------------------------------------`);
  lines.push(`LIMITATIONS & AUDIT HASH:`);
  for (const lim of payload.limitations.slice(0, 5)) {
    lines.push(`- ${lim}`);
  }
  lines.push(`SHA-256 Hash: ${payload.reportHash}`);

  let y = 760;
  const textCommands: string[] = ['BT', '/F1 9 Tf'];
  for (const line of lines.slice(0, 44)) {
    textCommands.push(`1 0 0 1 40 ${y} Tm (${escapePdfText(line.slice(0, 96))}) Tj`);
    y -= 15;
  }
  textCommands.push('ET');
  const streamContent = textCommands.join('\n');

  const objects: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(streamContent, 'utf8')} >> stream\n${streamContent}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return Buffer.from(pdf, 'utf8');
}

export async function generateEmp009InstitutionalReport(
  rawInput: unknown,
  actorId: string,
  actorRole: string
): Promise<InstitutionalMacroReportPayload> {
  ensureEmp009Database();
  const parsed = reportGenerateSchema.parse(rawInput);
  const asOfIso = parsed.asOfIso || new Date().toISOString();
  const ctx = createEngineContext(asOfIso);
  const results = runAll20Emp009Engines(asOfIso);
  const scenarios = buildAll11Scenarios(ctx, false);
  const adapters = listEmp009Adapters();

  const connectedLive = adapters.filter((a) => a.connectionStatus === 'CONNECTED').length;
  const isDemoUsed = results.some((r) => r.isDemoDataUsed);
  const offline = isOfflineBuildMode();

  const e16 = results.find((r) => r.engineId === 'ENGINE-016')!;
  const e17 = results.find((r) => r.engineId === 'ENGINE-017')!;
  const e19 = results.find((r) => r.engineId === 'ENGINE-019')!;
  const e20 = results.find((r) => r.engineId === 'ENGINE-020')!;

  const classifiedFindings = results.flatMap((r) =>
    r.findings.map((f) => ({
      engineId: r.engineId,
      classification: f.classification,
      label: f.label,
      value: f.value,
      detail: f.detail,
    }))
  );

  // Ensure all 5 finding classifications appear cleanly if needed for taxonomy transparency
  const deterministicNarrative = `EMP-009 evaluated XAUUSD across all 20 engines as of ${asOfIso}. Macro Regime=${e17.metrics.macroRegimeLabel} (${e17.metrics.regimeState}); Latest Surprise=${e16.metrics.latestClassification}; Scenarios=${scenarios.length}/11. Live external sources connected=${connectedLive}/${adapters.length} (OFFLINE_BUILD_MODE=${offline}).`;

  let executiveNarrative = deterministicNarrative;
  if (parsed.includeOptionalLlmSummary && !offline && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY.trim(),
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const resp = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Summarize concisely in 3 factual institutional sentences without giving trade recommendations: ${deterministicNarrative}`,
      });
      if (resp.text) {
        executiveNarrative = resp.text.trim();
      }
    } catch {
      executiveNarrative = `${deterministicNarrative} (Optional Gemini summary fallback to deterministic brief.)`;
    }
  }

  const now = new Date().toISOString();
  const reportId = `RPT009-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const basePayload = {
    reportId,
    reportType: parsed.reportType,
    instrument: 'XAUUSD' as const,
    institution: EMP009_IDENTITY.institution,
    employeeId: EMP009_IDENTITY.employeeId,
    directManager: EMP009_IDENTITY.directManager,
    executiveAuthority: EMP009_IDENTITY.executiveAuthority,
    modelVersion: EMP009_IDENTITY.modelVersion,
    asOfIso,
    generatedAt: now,
    noTradeAuthorityDisclaimer:
      'STRICT NO-TRADE AUTHORITY: Informational macroeconomic intelligence only. No buy/sell execution, sizing, SL/TP, or MGR-003 override.',
    isDemoDataUsed: isDemoUsed,
    offlineBuildMode: offline,
    dataProvenanceSummary: {
      connectedLiveSources: connectedLive,
      totalAdapters: adapters.length,
      futureHiddenPitRecords: ctx.pit.futureHiddenCount,
      dataStatusesPresent: Array.from(new Set(results.map((r) => r.dataStatus))),
    },
    classifiedFindings,
    regimeSummary: e17.metrics,
    surpriseSummary: e16.metrics,
    scenariosSummaryCount: scenarios.length,
    transmissionSummary: e19.metrics,
    auditIntegritySummary: e20.metrics,
    executiveNarrative,
    limitations: [
      offline
        ? 'OFFLINE_BUILD_MODE = true: external adapters intentionally not queried; evaluating internal DEMO benchmark records.'
        : 'Live external mode active where credentials configured.',
      'GATE 16 (Independent Audit) and GATE 17 (CEO Operational Approval) remain uncertified until signed independently.',
    ],
  };

  const reportHash = sha256Hex(basePayload);
  const fullPayload: InstitutionalMacroReportPayload = { ...basePayload, reportHash };

  db.prepare(
    `INSERT INTO emp009_reports
     (report_id, report_type, instrument, model_version, as_of_iso, is_demo, payload_json, report_hash, created_by, created_at)
     VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?)`
  ).run(reportId, parsed.reportType, EMP009_IDENTITY.modelVersion, asOfIso, isDemoUsed ? 1 : 0, JSON.stringify(fullPayload), reportHash, actorId, now);

  appendEmp009Audit(actorId, actorRole, 'REPORT_GENERATED', 'emp009_reports', reportId, {
    reportType: parsed.reportType,
    reportHash,
    isDemoUsed,
  });

  return fullPayload;
}
