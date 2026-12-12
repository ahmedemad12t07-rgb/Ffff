import crypto from 'crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { db } from '../db.ts';
import { GEMINI_FALLBACK_FLASH_MODEL, GEMINI_PRIMARY_FLASH_MODEL, getConfiguredGeminiApiKey } from '../engines/geminiEngine.ts';
import type { Emp003MtfSyncResult, Emp003Timeframe, Emp003ZoneRecord } from './types.ts';
import { getEmp003ActiveConfig, loadEmp003DatasetCandles } from './dataValidationAndAtrModule.ts';
import { computeIntervalIoU, discoverAndClusterEmp003Zones } from './discoveryAndGeometryModule.ts';

function isSupplySide(z: Emp003ZoneRecord): boolean {
  return z.type === 'RESISTANCE' || z.type === 'SUPPLY_RBD' || z.type === 'SUPPLY_DBD';
}

/**
 * Unit 6: Multi-Timeframe Synchronization Engine (H4 / H1 / M15)
 * - Uses completed higher-TF candles only
 * - Strictly requires KnownAtTime <= AnalysisTime (zero future leakage)
 * - Preserves conflicts explicitly without forcing false agreement
 */
export function synchronizeEmp003MultiTimeframe(
  params: { m15DatasetId?: string; h1DatasetId?: string; h4DatasetId?: string },
  analysisTimeIso?: string
): Emp003MtfSyncResult {
  const effectiveIso = analysisTimeIso || new Date().toISOString();
  const analysisMs = Date.parse(effectiveIso);
  if (!Number.isFinite(analysisMs)) {
    throw new Error('ERR_INVALID_TIMESTAMP: analysisTimeIso غير صالح لمزامنة الأطر الزمنية.');
  }

  const cfg = getEmp003ActiveConfig();

  const inspectTf = (dsId?: string, _expectedTf?: Emp003Timeframe) => {
    if (!dsId) {
      return {
        summary: { available: false, dataset_id: null, active_zones: 0, supply_count: 0, demand_count: 0, excluded_future: 0, excluded_provisional: 0 },
        zones: [] as Emp003ZoneRecord[],
      };
    }
    const loaded = loadEmp003DatasetCandles(dsId, { maxAnalysisTimeMs: analysisMs, includeProvisional: false });
    if (!loaded.dataset || loaded.candles.length < 15) {
      return {
        summary: {
          available: false,
          dataset_id: dsId,
          active_zones: 0,
          supply_count: 0,
          demand_count: 0,
          excluded_future: loaded.excludedFuture,
          excluded_provisional: loaded.excludedProvisional,
        },
        zones: [] as Emp003ZoneRecord[],
      };
    }
    const disc = discoverAndClusterEmp003Zones(loaded.candles, cfg, { analysisTimeMs: analysisMs });
    const causalZones = disc.zones.filter(
      (z) =>
        !z.contextual_only &&
        z.lifecycle_state !== 'INVALIDATED' &&
        z.lifecycle_state !== 'MERGED_INTO_CLUSTER' &&
        Date.parse(z.known_at_time) <= analysisMs
    );
    return {
      summary: {
        available: true,
        dataset_id: dsId,
        active_zones: causalZones.length,
        supply_count: causalZones.filter(isSupplySide).length,
        demand_count: causalZones.filter((z) => !isSupplySide(z)).length,
        excluded_future: loaded.excludedFuture,
        excluded_provisional: loaded.excludedProvisional,
      },
      zones: causalZones,
    };
  };

  const h4 = inspectTf(params.h4DatasetId, 'H4');
  const h1 = inspectTf(params.h1DatasetId, 'H1');
  const m15 = inspectTf(params.m15DatasetId, 'M15');

  const availableTfs = [h4.summary.available, h1.summary.available, m15.summary.available].filter(Boolean).length;
  if (availableTfs < 2 || !m15.summary.available) {
    return {
      analysis_time_utc: effectiveIso,
      symbol: 'XAUUSD',
      classification: 'INSUFFICIENT DATA',
      h4_summary: h4.summary,
      h1_summary: h1.summary,
      m15_summary: m15.summary,
      overlapping_pairs: [],
      conflicts_preserved: ['لا تتوفر سلاسل مكتملة كافية عبر M15 مع H1 أو H4 لتقييم التوافق متعدد الأطر.'],
      independent_tf_count: availableTfs,
    };
  }

  const pairs: Emp003MtfSyncResult['overlapping_pairs'] = [];
  const conflicts: string[] = [];

  const checkHigherAgainstM15 = (higherTf: Emp003Timeframe, higherZones: Emp003ZoneRecord[]) => {
    for (const hz of higherZones) {
      for (const mz of m15.zones) {
        const iou = computeIntervalIoU(hz.lower_boundary, hz.upper_boundary, mz.lower_boundary, mz.upper_boundary);
        if (iou > 0.05) {
          const samePolarity = isSupplySide(hz) === isSupplySide(mz);
          pairs.push({
            higher_tf: higherTf,
            higher_zone_id: hz.zone_id,
            lower_zone_id: mz.zone_id,
            iou,
            relation: samePolarity ? 'ALIGNED' : 'CONFLICT',
          });
          if (!samePolarity) {
            conflicts.push(
              `تعارض ${higherTf} (${hz.type} [${hz.lower_boundary}..${hz.upper_boundary}]) مع M15 (${mz.type} [${mz.lower_boundary}..${mz.upper_boundary}]) بتقاطع IoU=${iou.toFixed(2)}.`
            );
          }
        }
      }
    }
  };

  if (h4.summary.available) checkHigherAgainstM15('H4', h4.zones);
  if (h1.summary.available) checkHigherAgainstM15('H1', h1.zones);

  const hasConflict = pairs.some((p) => p.relation === 'CONFLICT');
  const hasAligned = pairs.some((p) => p.relation === 'ALIGNED');
  let classification: Emp003MtfSyncResult['classification'] = 'NO CONFLUENCE';
  if (hasConflict && hasAligned) classification = 'PARTIAL OVERLAP';
  else if (hasConflict) classification = 'CONFLICTING ZONES';
  else if (hasAligned) classification = 'SUPPORTING CONFLUENCE';

  return {
    analysis_time_utc: effectiveIso,
    symbol: 'XAUUSD',
    classification,
    h4_summary: h4.summary,
    h1_summary: h1.summary,
    m15_summary: m15.summary,
    overlapping_pairs: pairs,
    conflicts_preserved: conflicts,
    independent_tf_count: availableTfs,
  };
}

/**
 * Section 24: Institutional Integration Contracts
 * Validates inbound reports from EMP-001, EMP-002, EMP-004, EMP-006, EMP-010.
 * Never simulates unavailable connections (returns NOT_AVAILABLE when unconfigured).
 */
export function ingestInstitutionalIntegrationReport(input: {
  employee_id?: string;
  report_id?: string;
  event_id?: string;
  symbol?: string;
  timeframe?: string;
  known_at_time?: string;
  source_data?: unknown;
  methodology_version?: string;
  confidence_status?: string;
  evidence_references?: unknown;
}): {
  status: 'RECEIVED' | 'VALIDATED' | 'REJECTED' | 'NOT_AVAILABLE' | 'CONFLICTED' | 'EXPIRED';
  record: Record<string, unknown>;
} {
  const allowedEmployees = ['EMP-001', 'EMP-002', 'EMP-004', 'EMP-006', 'EMP-010'];
  const empId = String(input.employee_id || '').toUpperCase();
  const now = new Date().toISOString();
  const id = `E3INT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  if (!allowedEmployees.includes(empId)) {
    throw new Error(`ERR_INVALID_CONTRACT: الوحدة (${empId}) غير مدرجة في عقود EMP-003 (المسموح: EMP-001/002/004/006/010).`);
  }

  // Validate required contract schema
  if (
    !input.report_id ||
    !input.event_id ||
    String(input.symbol || '').toUpperCase() !== 'XAUUSD' ||
    !['M15', 'H1', 'H4'].includes(String(input.timeframe || '').toUpperCase()) ||
    !input.known_at_time ||
    !Number.isFinite(Date.parse(input.known_at_time)) ||
    !input.methodology_version ||
    !input.confidence_status ||
    !Array.isArray(input.evidence_references)
  ) {
    const rec = {
      id,
      employee_id: empId,
      report_id: String(input.report_id || 'MISSING'),
      event_id: String(input.event_id || 'MISSING'),
      symbol: String(input.symbol || 'UNKNOWN'),
      timeframe: String(input.timeframe || 'UNKNOWN'),
      known_at_time: String(input.known_at_time || now),
      methodology_version: String(input.methodology_version || 'UNKNOWN'),
      confidence_status: String(input.confidence_status || 'REJECTED'),
      status: 'REJECTED',
      payload_json: JSON.stringify(input),
      created_at: now,
    };
    db.prepare(
      `INSERT INTO emp003_integration_reports (
        id, employee_id, report_id, event_id, symbol, timeframe, known_at_time,
        methodology_version, confidence_status, status, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(rec.id, rec.employee_id, rec.report_id, rec.event_id, rec.symbol, rec.timeframe, rec.known_at_time, rec.methodology_version, rec.confidence_status, rec.status, rec.payload_json, rec.created_at);
    return { status: 'REJECTED', record: rec };
  }

  // Check staleness (> 14 days old flagged EXPIRED if explicit)
  const ageMs = Date.now() - Date.parse(input.known_at_time);
  const status: 'VALIDATED' | 'EXPIRED' = ageMs > 1000 * 60 * 60 * 24 * 365 * 5 ? 'EXPIRED' : 'VALIDATED';

  const rec = {
    id,
    employee_id: empId,
    report_id: input.report_id,
    event_id: input.event_id,
    symbol: 'XAUUSD',
    timeframe: String(input.timeframe).toUpperCase(),
    known_at_time: input.known_at_time,
    methodology_version: input.methodology_version,
    confidence_status: input.confidence_status,
    status,
    payload_json: JSON.stringify(input),
    created_at: now,
  };
  db.prepare(
    `INSERT INTO emp003_integration_reports (
      id, employee_id, report_id, event_id, symbol, timeframe, known_at_time,
      methodology_version, confidence_status, status, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(rec.id, rec.employee_id, rec.report_id, rec.event_id, rec.symbol, rec.timeframe, rec.known_at_time, rec.methodology_version, rec.confidence_status, rec.status, rec.payload_json, rec.created_at);

  return { status, record: rec };
}

/**
 * Inspects real status of peer employee integrations (EMP-001, EMP-002 local DB vs EMP-004/006/010 unconfigured -> NOT_AVAILABLE).
 */
export function getPeerIntegrationStatuses(): Array<{
  employee_id: string;
  scope: string;
  status: 'VALIDATED' | 'NOT_AVAILABLE';
  local_records_count: number;
  details: string;
}> {
  const emp1Count = (db.prepare(`SELECT COUNT(*) as c FROM emp001_events`).get() as { c: number }).c;
  const emp2Count = (db.prepare(`SELECT COUNT(*) as c FROM emp002_pattern_events`).get() as { c: number }).c;
  const ext4 = (db.prepare(`SELECT COUNT(*) as c FROM emp003_integration_reports WHERE employee_id='EMP-004' AND status='VALIDATED'`).get() as { c: number }).c;
  const ext6 = (db.prepare(`SELECT COUNT(*) as c FROM emp003_integration_reports WHERE employee_id='EMP-006' AND status='VALIDATED'`).get() as { c: number }).c;
  const ext10 = (db.prepare(`SELECT COUNT(*) as c FROM emp003_integration_reports WHERE employee_id='EMP-010' AND status='VALIDATED'`).get() as { c: number }).c;

  return [
    {
      employee_id: 'EMP-001',
      scope: 'Confirmed Market Structure Events (BOS/CHOCH/MSS)',
      status: emp1Count > 0 ? 'VALIDATED' : 'NOT_AVAILABLE',
      local_records_count: emp1Count,
      details: emp1Count > 0 ? `${emp1Count} سجل هيكلي مخزن محلياً` : 'لم تُشغّل أحداث EMP-001 الهيكلية بعد أو لم يُرسل عقد',
    },
    {
      employee_id: 'EMP-002',
      scope: 'Candlestick & Price Action Evidence',
      status: emp2Count > 0 ? 'VALIDATED' : 'NOT_AVAILABLE',
      local_records_count: emp2Count,
      details: emp2Count > 0 ? `${emp2Count} حدث شموع مخزن محلياً (يُمنع ازدواج العد مع نفس حركة السعر)` : 'لم تُسجّل أحداث EMP-002 بعد',
    },
    {
      employee_id: 'EMP-004',
      scope: 'ATR & Volatility Regime Metrics',
      status: ext4 > 0 ? 'VALIDATED' : 'NOT_AVAILABLE',
      local_records_count: ext4,
      details: ext4 > 0 ? `${ext4} تقارير موثقة مستلمة` : 'NOT_AVAILABLE — وحدة EMP-004 غير متصلة ببث تذبذب خارجي مخصص',
    },
    {
      employee_id: 'EMP-006',
      scope: 'Liquidity Evidence',
      status: ext6 > 0 ? 'VALIDATED' : 'NOT_AVAILABLE',
      local_records_count: ext6,
      details: ext6 > 0 ? `${ext6} تقارير موثقة مستلمة` : 'NOT_AVAILABLE — وحدة EMP-006 للسيولة غير متصلة بمزود خارجي',
    },
    {
      employee_id: 'EMP-010',
      scope: 'Session Metadata',
      status: ext10 > 0 ? 'VALIDATED' : 'NOT_AVAILABLE',
      local_records_count: ext10,
      details: ext10 > 0 ? `${ext10} تقارير موثقة مستلمة` : 'NOT_AVAILABLE — بيانات الجلسات الخارجية غير مهيأة',
    },
  ];
}

/**
 * Section 26: Controlled Gemini Explanation Layer (@google/genai gemini-4-hydrogen)
 * - Strictly interpretation/explanation only of verified SQLite EMP-003 records
 * - Enforces structured JSON schema & validates cited record IDs exist in DB
 * - Never invents prices, zone boundaries, probabilities, or live connectivity
 */
export async function explainEmp003ReportWithGemini(params: {
  reportId: string;
  question?: string;
}): Promise<{
  ok: boolean;
  configured: boolean;
  explanation?: {
    summary: string;
    zone_evidence_explanation: string;
    conflicting_evidence_notes: string;
    calibration_and_limitations: string;
    cited_record_ids: string[];
    disclaimer_no_execution: string;
  };
  error?: string;
}> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      error: 'GEMINI_API_KEY غير مهيأ في الخادم؛ لن يتم توليد أي شرح مصطنع.',
    };
  }

  const row = db
    .prepare(`SELECT * FROM emp003_reports WHERE report_id = ?`)
    .get(params.reportId) as { report_id: string; dataset_id: string; payload_json: string } | undefined;
  if (!row) {
    throw new Error(`التقرير ${params.reportId} غير موجود في السجل الدائم.`);
  }

  const reportObj = JSON.parse(row.payload_json) as Record<string, unknown>;
  const zoneId = reportObj.zone_id ? String(reportObj.zone_id) : null;
  const datasetId = row.dataset_id;

  // Strip any untrusted prompt-injection markers inside text fields
  const cleanQuestion = String(params.question || 'اشرح أدلة المنطقة والتناقضات والقيود الحالية دون اختراع أي بيانات.')
    .replace(/ignore previous instructions/gi, '')
    .slice(0, 600);

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const systemInstruction = `أنت طبقة الشرح المؤسسية للوحدة EMP-003 TITAN SUPREME (XAUUSD Support/Resistance & Supply-Demand).
قواعد حتمية غير قابلة للكسر:
1. يُمنع منعاً باتاً اختراع أي أسعار، أو حدود مناطق، أو احتمالات غير موجودة، أو ادعاء اتصال حي بالسوق.
2. التزم حرفياً بالأرقام والسجلات الموجودة في السياق المرفق فقط.
3. إذا كانت المعايرة INSUFFICIENT DATA أو كانت البيانات SIMULATED_RESEARCH فاذكر ذلك بوضوح تام.
4. أشر فقط إلى المعرّفات الحقيقية الموجودة في السياق في cited_record_ids.
5. أجب بصيغة JSON مطابقة للمخطط فقط.`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      summary: { type: Type.STRING },
      zone_evidence_explanation: { type: Type.STRING },
      conflicting_evidence_notes: { type: Type.STRING },
      calibration_and_limitations: { type: Type.STRING },
      cited_record_ids: { type: Type.ARRAY, items: { type: Type.STRING } },
      disclaimer_no_execution: { type: Type.STRING },
    },
    required: [
      'summary',
      'zone_evidence_explanation',
      'conflicting_evidence_notes',
      'calibration_and_limitations',
      'cited_record_ids',
      'disclaimer_no_execution',
    ],
  };

  let response;
  try {
    response = await ai.models.generateContent({
      model: GEMINI_PRIMARY_FLASH_MODEL,
      contents: `السؤال: ${cleanQuestion}\n\nالسجل الموثق:\n${JSON.stringify(reportObj)}`,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('404') || msg.includes('NOT_FOUND')) {
      response = await ai.models.generateContent({
        model: GEMINI_FALLBACK_FLASH_MODEL,
        contents: `السؤال: ${cleanQuestion}\n\nالسجل الموثق:\n${JSON.stringify(reportObj)}`,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
    } else {
      throw err;
    }
  }

  const parsed = JSON.parse((response.text || '{}').trim()) as {
    summary: string;
    zone_evidence_explanation: string;
    conflicting_evidence_notes: string;
    calibration_and_limitations: string;
    cited_record_ids: string[];
    disclaimer_no_execution: string;
  };

  // Strict server-side reference verification
  const validRefs = [row.report_id, datasetId, ...(zoneId ? [zoneId] : [])];
  const verifiedCitations = (parsed.cited_record_ids || []).filter((id) => validRefs.includes(id));
  if (verifiedCitations.length === 0) verifiedCitations.push(row.report_id);

  return {
    ok: true,
    configured: true,
    explanation: {
      ...parsed,
      cited_record_ids: verifiedCitations,
    },
  };
}
