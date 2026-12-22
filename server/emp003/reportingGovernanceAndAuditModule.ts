import crypto from 'crypto';
import { db } from '../db.ts';
import { getConfiguredGeminiApiKey } from '../engines/geminiEngine.ts';
import type {
  Emp003CapabilityState,
  Emp003IntelligenceReport,
  Emp003SystemConfig,
  Emp003Timeframe,
  Emp003ZoneRecord,
} from './types.ts';
import {
  getEmp003ActiveConfig,
  getEmp003ConfigFingerprint,
  loadEmp003DatasetCandles,
} from './dataValidationAndAtrModule.ts';
import { discoverAndClusterEmp003Zones } from './discoveryAndGeometryModule.ts';
import { buildZoneSnapshotHash, evaluateZonesLifecycleReactionsAndBreakouts } from './evidenceAndLifecycleModule.ts';
import { getPeerIntegrationStatuses, synchronizeEmp003MultiTimeframe } from './mtfAndIntegrationModule.ts';

// ═══════════════════════════════════════════════════════════════════════════
// Immutable SHA-256 Chained Audit Trail (EMP-003)
// ═══════════════════════════════════════════════════════════════════════════
export function appendEmp003AuditLog(
  actorId: string,
  actorRole: string,
  action: string,
  resourceType: string,
  resourceId: string,
  details: Record<string, unknown>
): string {
  const now = new Date().toISOString();
  const prev = db
    .prepare(`SELECT record_hash FROM emp003_audit_logs ORDER BY rowid DESC LIMIT 1`)
    .get() as { record_hash: string } | undefined;
  const prevHash = prev?.record_hash ?? 'EMP003_GENESIS_V1';
  const detailsJson = JSON.stringify(details);
  const auditId = `E3AUD-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const recordHash = crypto
    .createHash('sha256')
    .update(`${prevHash}|${auditId}|${actorId}|${actorRole}|${action}|${resourceType}|${resourceId}|${detailsJson}|${now}`)
    .digest('hex');

  db.prepare(
    `INSERT INTO emp003_audit_logs (
      audit_id, actor_id, actor_role, action, resource_type, resource_id, details_json, prev_hash, record_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorId, actorRole, action, resourceType, resourceId, detailsJson, prevHash, recordHash, now);

  return auditId;
}

export function verifyEmp003AuditChain(): { valid: boolean; totalRecords: number; brokenAtAuditId: string | null } {
  const rows = db
    .prepare(`SELECT * FROM emp003_audit_logs ORDER BY rowid ASC`)
    .all() as Array<Record<string, string>>;
  for (let i = 0; i < rows.length; i++) {
    const expectedPrev = i === 0 ? 'EMP003_GENESIS_V1' : rows[i - 1].record_hash;
    if (rows[i].prev_hash !== expectedPrev) {
      return { valid: false, totalRecords: rows.length, brokenAtAuditId: rows[i].audit_id };
    }
    const recomputed = crypto
      .createHash('sha256')
      .update(
        `${rows[i].prev_hash}|${rows[i].audit_id}|${rows[i].actor_id}|${rows[i].actor_role}|${rows[i].action}|${rows[i].resource_type}|${rows[i].resource_id}|${rows[i].details_json}|${rows[i].created_at}`
      )
      .digest('hex');
    if (recomputed !== rows[i].record_hash) {
      return { valid: false, totalRecords: rows.length, brokenAtAuditId: rows[i].audit_id };
    }
  }
  return { valid: true, totalRecords: rows.length, brokenAtAuditId: null };
}

// ═══════════════════════════════════════════════════════════════════════════
// Zone Discovery + Lifecycle Persistence (with Immutable Zone Version History)
// ═══════════════════════════════════════════════════════════════════════════
export function runEmp003ZoneDiscoveryAndPersistence(
  params: {
    datasetId: string;
    analysisTimeIso?: string;
    includePsychologicalCandidates?: boolean;
  },
  actorId: string,
  actorRole: string
): {
  datasetId: string;
  timeframe: Emp003Timeframe;
  atrBlocked: boolean;
  pivotsCount: number;
  zones: Emp003ZoneRecord[];
  rejectedCandidatesCount: number;
  reactionsCount: number;
  breakoutsCount: number;
  retestsCount: number;
} {
  const cfg = getEmp003ActiveConfig();
  if (cfg.pipelinePaused) {
    throw new Error('ERR_PIPELINE_PAUSED: تم إيقاف خط أنابيب EMP-003 مؤقتاً بسبب المراقبة أو أمر إداري.');
  }

  const analysisMs = params.analysisTimeIso ? Date.parse(params.analysisTimeIso) : Infinity;
  if (params.analysisTimeIso && !Number.isFinite(analysisMs)) {
    throw new Error('ERR_INVALID_TIMESTAMP: analysisTimeIso غير صالح.');
  }

  const loaded = loadEmp003DatasetCandles(params.datasetId, {
    maxAnalysisTimeMs: analysisMs,
    includeProvisional: false,
  });
  if (!loaded.dataset) {
    throw new Error(`ERR_INVALID_DATASET: مجموعة البيانات ${params.datasetId} غير موجودة.`);
  }

  const tf = String(loaded.dataset.timeframe) as Emp003Timeframe;
  const discovered = discoverAndClusterEmp003Zones(loaded.candles, cfg, {
    analysisTimeMs: analysisMs,
    includePsychologicalCandidates: Boolean(params.includePsychologicalCandidates),
  });

  if (discovered.atrBlocked) {
    throw new Error('ERR_UNAVAILABLE_ATR: Wilder ATR(14) غير متاح (مطلوب 15 شمعة FINAL صالحة على الأقل).');
  }

  const evaluated = evaluateZonesLifecycleReactionsAndBreakouts(discovered.zones, loaded.candles, cfg, {
    analysisTimeMs: analysisMs,
  });

  const allToPersist = [...evaluated.updatedZones, ...discovered.rejectedCandidates];
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    const insZone = db.prepare(
      `INSERT OR REPLACE INTO emp003_zones (
        zone_id, cluster_id, dataset_id, dataset_version, symbol, timeframe, type, detection_method,
        boundary_method, lower_boundary, upper_boundary, midpoint, width, normalized_width,
        invalidation_boundary, origin_time, known_at_time, creation_time, lifecycle_state,
        evidence_classification, config_fingerprint, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const getMaxVer = db.prepare(`SELECT COALESCE(MAX(version_number), 0) as mv FROM emp003_zone_versions WHERE zone_id = ?`);
    const insVer = db.prepare(
      `INSERT INTO emp003_zone_versions (
        version_id, zone_id, version_number, lifecycle_state, change_reason, snapshot_json, actor_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const z of allToPersist) {
      insZone.run(
        z.zone_id,
        z.cluster_id,
        z.dataset_id,
        z.dataset_version,
        z.symbol,
        z.timeframe,
        z.type,
        z.detection_method,
        z.boundary_method,
        z.lower_boundary,
        z.upper_boundary,
        z.midpoint,
        z.width,
        z.normalized_width,
        z.invalidation_boundary,
        z.origin_time,
        z.known_at_time,
        z.creation_time,
        z.lifecycle_state,
        z.evidence_classification,
        z.config_fingerprint,
        JSON.stringify(z),
        now
      );

      const nextVer = ((getMaxVer.get(z.zone_id) as { mv: number }).mv || 0) + 1;
      const verHash = buildZoneSnapshotHash(z).slice(0, 8).toUpperCase();
      insVer.run(
        `E3ZV-${z.zone_id.slice(-8)}-V${nextVer}-${verHash}`,
        z.zone_id,
        nextVer,
        z.lifecycle_state,
        z.merge_reason || `Discovery/Lifecycle pass (${z.lifecycle_state})`,
        JSON.stringify(z),
        actorId,
        now
      );
    }

    const insRx = db.prepare(
      `INSERT OR REPLACE INTO emp003_reactions (
        reaction_id, zone_id, dataset_id, timeframe, entry_time, exit_time,
        outcome, mfe_points, mae_points, max_penetration_pct, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of evaluated.reactions) {
      insRx.run(
        r.reaction_id,
        r.zone_id,
        r.dataset_id,
        r.timeframe,
        r.entry_time,
        r.exit_time,
        r.outcome,
        r.mfe_points,
        r.mae_points,
        r.max_penetration_pct,
        JSON.stringify(r),
        now
      );
    }

    const insBrk = db.prepare(
      `INSERT OR REPLACE INTO emp003_breakouts (
        breakout_id, zone_id, dataset_id, timeframe, direction, state,
        initial_breakout_time, confirmation_time, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const b of evaluated.breakouts) {
      insBrk.run(
        b.breakout_id,
        b.zone_id,
        b.dataset_id,
        b.timeframe,
        b.direction,
        b.state,
        b.initial_breakout_time,
        b.confirmation_time,
        JSON.stringify(b),
        now
      );
    }

    const insRet = db.prepare(
      `INSERT OR REPLACE INTO emp003_retests (
        retest_id, zone_id, breakout_id, dataset_id, timeframe, retest_time,
        retest_delay_bars, retest_depth_pct, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const rt of evaluated.retests) {
      insRet.run(
        rt.retest_id,
        rt.zone_id,
        rt.breakout_id,
        rt.dataset_id,
        rt.timeframe,
        rt.retest_time,
        rt.retest_delay_bars,
        rt.retest_depth_pct,
        JSON.stringify(rt),
        now
      );
    }
  });
  tx();

  appendEmp003AuditLog(actorId, actorRole, 'DISCOVER_AND_PERSIST_ZONES', 'emp003_datasets', params.datasetId, {
    timeframe: tf,
    zonesPersisted: evaluated.updatedZones.length,
    rejectedCandidates: discovered.rejectedCandidates.length,
    reactions: evaluated.reactions.length,
    breakouts: evaluated.breakouts.length,
    retests: evaluated.retests.length,
  });

  return {
    datasetId: params.datasetId,
    timeframe: tf,
    atrBlocked: false,
    pivotsCount: discovered.pivots.length,
    zones: evaluated.updatedZones,
    rejectedCandidatesCount: discovered.rejectedCandidates.length,
    reactionsCount: evaluated.reactions.length,
    breakoutsCount: evaluated.breakouts.length,
    retestsCount: evaluated.retests.length,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Official 38-Field EMP-003 ZONE INTELLIGENCE REPORT + CSV Formula Sanitizer
// ═══════════════════════════════════════════════════════════════════════════
export function sanitizeCsvCellForExcel(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  const trimmedLeading = s.replace(/^[\s]+/, '');
  const formulaPrefix = /^[=+\-@\t\r]/.test(trimmedLeading) || /^[=+\-@\t\r]/.test(s);
  const safe = formulaPrefix ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportEmp003ReportToCsv(report: Emp003IntelligenceReport): string {
  const flatPairs: Array<[string, unknown]> = [
    ['report_id', report.report_id],
    ['title', report.title],
    ['analysis_id', report.analysis_id],
    ['timestamp_utc', report.timestamp_utc],
    ['symbol', report.symbol],
    ['timeframe', report.timeframe],
    ['data_source', report.data_source],
    ['dataset_id', report.dataset_id],
    ['dataset_version', report.dataset_version],
    ['origin_tag', report.origin_tag],
    ['data_quality', report.data_quality],
    ['market_regime_source', report.market_regime_source],
    ['zone_id', report.zone_id],
    ['zone_type', report.zone_type],
    ['detection_method', report.detection_method],
    ['origin_time', report.origin_time],
    ['known_at_time', report.known_at_time],
    ['upper_boundary', report.upper_boundary],
    ['lower_boundary', report.lower_boundary],
    ['midpoint', report.midpoint],
    ['width', report.width],
    ['atr_normalized_width', report.atr_normalized_width],
    ['age', report.age],
    ['freshness', report.freshness],
    ['independent_reaction_count', report.independent_reaction_count],
    ['strength_evidence', JSON.stringify(report.strength_evidence)],
    ['evidence_classification', report.evidence_classification],
    ['lifecycle', report.lifecycle],
    ['breakout_status', report.breakout_status],
    ['retest_status', report.retest_status],
    ['acceptance_rejection', report.acceptance_rejection],
    ['multi_timeframe_context', report.multi_timeframe_context],
    ['supporting_evidence', report.supporting_evidence.join(' | ')],
    ['contradictory_evidence', report.contradictory_evidence.join(' | ')],
    ['invalidation_conditions', report.invalidation_conditions.join(' | ')],
    ['historical_research_evidence', report.historical_research_evidence],
    ['calibration_status', report.calibration_status],
    ['confidence_classification', report.confidence_classification],
    ['missing_information', report.missing_information.join(' | ')],
    ['capability_status', report.capability_status],
    ['manager_escalation', report.manager_escalation],
    ['final_analytical_conclusion', report.final_analytical_conclusion],
    ['dataset_fingerprint', report.reproducibility.dataset_fingerprint],
    ['config_fingerprint', report.reproducibility.config_fingerprint],
    ['output_fingerprint', report.reproducibility.output_fingerprint],
    ['algorithm_version', report.reproducibility.algorithm_version],
    ['software_version', report.reproducibility.software_version],
    ['execution_authority', report.execution_authority],
  ];

  const lines = ['field,value', ...flatPairs.map(([k, v]) => `${sanitizeCsvCellForExcel(k)},${sanitizeCsvCellForExcel(v)}`)];
  return lines.join('\r\n');
}

export function generateEmp003IntelligenceReport(
  params: {
    datasetId: string;
    zoneId?: string;
    h1DatasetId?: string;
    h4DatasetId?: string;
  },
  actorId: string,
  actorRole: string
): Emp003IntelligenceReport {
  const ds = db
    .prepare(`SELECT * FROM emp003_datasets WHERE dataset_id = ?`)
    .get(params.datasetId) as Record<string, unknown> | undefined;
  if (!ds) {
    throw new Error(`ERR_INVALID_DATASET: مجموعة البيانات ${params.datasetId} غير موجودة.`);
  }

  const cfg = getEmp003ActiveConfig();
  const cfgFp = getEmp003ConfigFingerprint(cfg);

  let zoneRow: { payload_json: string } | undefined;
  if (params.zoneId) {
    zoneRow = db.prepare(`SELECT payload_json FROM emp003_zones WHERE zone_id = ?`).get(params.zoneId) as
      | { payload_json: string }
      | undefined;
  } else {
    zoneRow = db
      .prepare(
        `SELECT payload_json FROM emp003_zones
         WHERE dataset_id = ? AND lifecycle_state NOT IN ('REJECTED_CANDIDATE', 'MERGED_INTO_CLUSTER')
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(params.datasetId) as { payload_json: string } | undefined;
  }
  const zone: Emp003ZoneRecord | null = zoneRow ? (JSON.parse(zoneRow.payload_json) as Emp003ZoneRecord) : null;

  const latestExp = db
    .prepare(`SELECT * FROM emp003_experiments WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(params.datasetId) as Record<string, unknown> | undefined;

  const calRows = latestExp
    ? (db
        .prepare(`SELECT outcome_target, status, sample_size, brier_score FROM emp003_calibration_records WHERE experiment_id = ?`)
        .all(String(latestExp.experiment_id)) as Array<{
        outcome_target: string;
        status: string;
        sample_size: number;
        brier_score: number | null;
      }>)
    : [];

  const peers = getPeerIntegrationStatuses();
  const emp4 = peers.find((p) => p.employee_id === 'EMP-004');
  const mtf = synchronizeEmp003MultiTimeframe({
    m15DatasetId: String(ds.timeframe) === 'M15' ? params.datasetId : undefined,
    h1DatasetId: params.h1DatasetId || (String(ds.timeframe) === 'H1' ? params.datasetId : undefined),
    h4DatasetId: params.h4DatasetId || (String(ds.timeframe) === 'H4' ? params.datasetId : undefined),
  });

  const zoneBreakouts = zone
    ? (db.prepare(`SELECT state, direction, confirmation_time FROM emp003_breakouts WHERE zone_id = ?`).all(zone.zone_id) as Array<{
        state: string;
        direction: string;
        confirmation_time: string | null;
      }>)
    : [];
  const zoneRetests = zone
    ? (db.prepare(`SELECT retest_id, breakout_id, retest_delay_bars, retest_depth_pct FROM emp003_retests WHERE zone_id = ?`).all(zone.zone_id) as Array<{
        retest_id: string;
        breakout_id: string;
        retest_delay_bars: number;
        retest_depth_pct: number;
      }>)
    : [];
  const zoneReactions = zone
    ? (
        db.prepare(`SELECT outcome, max_penetration_pct, payload_json FROM emp003_reactions WHERE zone_id = ?`).all(zone.zone_id) as Array<{
          outcome: string;
          max_penetration_pct: number;
          payload_json: string;
        }>
      ).map((r) => {
        const p = JSON.parse(r.payload_json) as { rejection_distance_atr?: number; follow_through_atr?: number };
        return {
          outcome: r.outcome,
          max_penetration_pct: r.max_penetration_pct,
          rejection_distance_atr: p.rejection_distance_atr ?? 0,
          follow_through_atr: p.follow_through_atr ?? 0,
        };
      })
    : [];

  const capApprovedCount = (
    db.prepare(`SELECT COUNT(*) as c FROM emp003_capability_ledger WHERE state = 'APPROVED'`).get() as { c: number }
  ).c;

  const missingInfo: string[] = [];
  if (!emp4 || emp4.status === 'NOT_AVAILABLE') {
    missingInfo.push('EMP-004 Market Regime external feed NOT_AVAILABLE');
  }
  if (!mtf.h4_summary.available || !mtf.h1_summary.available) {
    missingInfo.push('بعض الأطر المساندة (H4/H1) غير متوفرة في نفس نطاق التحليل');
  }
  if (calRows.length === 0 || calRows.some((c) => c.status !== 'CALIBRATED')) {
    missingInfo.push('المعايرة الاحتمالية الكاملة تتطلب >= 30 عينة مستقلة غير ملتبسة لكل هدف');
  }
  if (String(ds.origin_tag) === 'SIMULATED_RESEARCH') {
    missingInfo.push('مصدر البيانات SIMULATED_RESEARCH — غير معتمد للتشغيل الحي');
  }

  const now = new Date().toISOString();
  const reportId = `E3RPT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const analysisId = `E3ANL-${Date.now()}`;

  const supportingEvidence: string[] = [];
  if (zone) {
    supportingEvidence.push(`حدود المنطقة [${zone.lower_boundary} .. ${zone.upper_boundary}] (${zone.boundary_method})`);
    if (zone.departure_atr) supportingEvidence.push(`قوة الاندفاع الموثقة: ${zone.departure_atr} ATR (كفاءة الإغلاق ${zone.close_path_efficiency})`);
    if (zoneReactions.some((r) => r.outcome === 'REACTION_BEFORE_INVALIDATION')) {
      supportingEvidence.push(`ارتدادات مستقلة قبل الإبطال: ${zoneReactions.filter((r) => r.outcome === 'REACTION_BEFORE_INVALIDATION').length}`);
    }
  }
  if (mtf.classification === 'SUPPORTING CONFLUENCE') {
    supportingEvidence.push('توافق مع الأطر الزمنية الأعلى بدون تعارض اتجاهي');
  }

  const contradictoryEvidence: string[] = [...mtf.conflicts_preserved];
  if (zoneBreakouts.length > 0) {
    contradictoryEvidence.push(`رُصدت حالات كسر للمنطقة (${zoneBreakouts.map((b) => b.state).join(', ')})`);
  }
  if (zone && zone.lifecycle_state === 'INVALIDATED') {
    contradictoryEvidence.push(`تم إبطال المنطقة عند تجاوز حد الإبطال ${zone.invalidation_boundary}`);
  }

  const baseReportWithoutFp = {
    report_id: reportId,
    title: 'SUPREME GOLD AI — EMP-003 ZONE INTELLIGENCE REPORT' as const,
    analysis_id: analysisId,
    timestamp_utc: now,
    symbol: 'XAUUSD' as const,
    timeframe: String(ds.timeframe) as Emp003Timeframe,
    data_source: String(ds.source_id),
    dataset_id: params.datasetId,
    dataset_version: String(ds.current_version),
    origin_tag: String(ds.origin_tag) as Emp003IntelligenceReport['origin_tag'],
    data_quality: `${ds.quality_status} (FINAL=${ds.final_valid_count}, PROVISIONAL=${ds.provisional_count}, REJECTED=${ds.rejected_count})`,
    market_regime_source: emp4?.status === 'VALIDATED' ? 'EMP-004 VALIDATED CONTRACT' : 'NOT_AVAILABLE (EMP-004 unconfigured)',
    zone_id: zone?.zone_id ?? null,
    zone_type: zone?.type ?? 'NONE',
    detection_method: zone?.detection_method ?? 'NONE',
    origin_time: zone?.origin_time ?? null,
    known_at_time: zone?.known_at_time ?? null,
    upper_boundary: zone?.upper_boundary ?? null,
    lower_boundary: zone?.lower_boundary ?? null,
    midpoint: zone?.midpoint ?? null,
    width: zone?.width ?? null,
    atr_normalized_width: zone?.normalized_width ?? null,
    age: zone?.age_bars ?? null,
    freshness: zone?.freshness_visits ?? null,
    independent_reaction_count: zone?.reaction_ids.length ?? 0,
    strength_evidence: zone?.evidence_vector ?? null,
    evidence_classification: zone?.evidence_classification ?? 'INSUFFICIENT DATA',
    lifecycle: zone?.lifecycle_state ?? 'NONE',
    breakout_status: zoneBreakouts.length > 0 ? zoneBreakouts.map((b) => `${b.state}(${b.direction})`).join(', ') : 'NO_BREAKOUT',
    retest_status: zoneRetests.length > 0 ? `${zoneRetests.length} retest(s) linked to breakout_id` : 'NO_RETEST',
    acceptance_rejection:
      zoneReactions.length > 0
        ? `Reactions=${zoneReactions.length}, MaxPenetration=${Math.max(...zoneReactions.map((r) => r.max_penetration_pct)).toFixed(1)}%`
        : 'INSUFFICIENT_OBSERVATIONS',
    multi_timeframe_context: `${mtf.classification} (H4:${mtf.h4_summary.active_zones}, H1:${mtf.h1_summary.active_zones}, M15:${mtf.m15_summary.active_zones})`,
    supporting_evidence: supportingEvidence,
    contradictory_evidence: contradictoryEvidence,
    invalidation_conditions: zone
      ? [
          `إغلاق مكتمل خارج حد الإبطال ${zone.invalidation_boundary} (Alpha=${zone.invalidation_alpha} ATR)`,
          'إبطال المنطقة لا يحذفها من السجل الدائم بل يحوّلها إلى INVALIDATED',
        ]
      : ['لا توجد منطقة محددة'],
    historical_research_evidence: latestExp
      ? `Exp ${latestExp.experiment_id}: status=${latestExp.status}, n=${latestExp.sample_size}, hash=${String(latestExp.reproducibility_hash).slice(0, 12)}`
      : 'لم تُنفذ تجربة كمية على هذه المجموعة بعد',
    calibration_status:
      calRows.length > 0 && calRows.every((c) => c.status === 'CALIBRATED')
        ? `CALIBRATED (targets=${calRows.length})`
        : `INSUFFICIENT DATA (${calRows[0]?.sample_size ?? 0}/30)`,
    confidence_classification:
      calRows.length > 0 && calRows.every((c) => c.status === 'CALIBRATED')
        ? zone?.evidence_classification || 'LOW EVIDENCE'
        : 'INSUFFICIENT DATA — NO PROBABILITY FABRICATION',
    missing_information: missingInfo,
    capability_status: `APPROVED_CAPABILITIES=${capApprovedCount}/18 · EXECUTION=FORBIDDEN`,
    manager_escalation:
      missingInfo.length > 0 || capApprovedCount === 0
        ? 'ESCALATE_TO_MGR_001_AND_MGR_004: البيانات البحثية/التكاملات أو المعايرة لم تستوفِ شرط الاعتماد التشغيلي.'
        : 'READY_FOR_MGR_001_REVIEW',
    final_analytical_conclusion: zone
      ? `المنطقة ${zone.zone_id} (${zone.type}) في حالة ${zone.lifecycle_state} بتصنيف أدلة ${zone.evidence_classification} (${ds.origin_tag}) — قراءة بحثية غير تنفيذية.`
      : `لم يتم العثور على مناطق فعالة في ${params.datasetId}.`,
  };

  const outputFingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(baseReportWithoutFp))
    .digest('hex');

  const fullReport: Emp003IntelligenceReport = {
    ...baseReportWithoutFp,
    reproducibility: {
      dataset_fingerprint: String(ds.dataset_fingerprint),
      config_fingerprint: cfgFp,
      output_fingerprint: outputFingerprint,
      algorithm_version: cfg.version,
      software_version: 'EMP003-TITAN-1.0.0',
    },
    execution_authority: 'ZERO_EXECUTION_READ_ONLY',
  };

  db.prepare(
    `INSERT INTO emp003_reports (
      report_id, analysis_id, dataset_id, symbol, timeframe, output_fingerprint, payload_json, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    reportId,
    analysisId,
    params.datasetId,
    'XAUUSD',
    String(ds.timeframe),
    outputFingerprint,
    JSON.stringify(fullReport),
    actorId,
    now
  );

  appendEmp003AuditLog(actorId, actorRole, 'GENERATE_INTELLIGENCE_REPORT', 'emp003_reports', reportId, {
    datasetId: params.datasetId,
    zoneId: zone?.zone_id ?? null,
    outputFingerprint,
  });

  return fullReport;
}

// ═══════════════════════════════════════════════════════════════════════════
// Drift Monitoring, Settings, Capability Governance & External Source Probe
// ═══════════════════════════════════════════════════════════════════════════
export function evaluateEmp003DriftAndMonitoring(datasetId: string): Array<Record<string, unknown>> {
  const loaded = loadEmp003DatasetCandles(datasetId, { includeProvisional: false });
  if (!loaded.dataset || loaded.candles.length < 25) return [];

  const atrs = loaded.candles.map((c) => c.atr_14).filter((v): v is number => v !== null && v > 0);
  if (atrs.length < 15) return [];

  const mid = Math.floor(atrs.length / 2);
  const earlyMean = atrs.slice(0, mid).reduce((a, b) => a + b, 0) / mid;
  const lateMean = atrs.slice(mid).reduce((a, b) => a + b, 0) / (atrs.length - mid);
  const ratio = earlyMean > 0 ? lateMean / earlyMean : 1;
  const driftDetected = ratio >= 1.6 || ratio <= 0.6;

  const alertId = `E3MON-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const row = {
    alert_id: alertId,
    drift_category: 'VOLATILITY_ATR_REGIME_SHIFT',
    severity: driftDetected ? 'HIGH' : 'INFO',
    metric_name: 'ATR14_LATE_TO_EARLY_RATIO',
    baseline_value: Number(earlyMean.toFixed(4)),
    observed_value: Number(lateMean.toFixed(4)),
    drift_detected: driftDetected ? 1 : 0,
    details: driftDetected
      ? `رُصد انزياح تذبذب بنسبة ${(ratio * 100 - 100).toFixed(1)}% في ${datasetId}`
      : `استقرار التذبذب ضمن الحدود الطبيعية في ${datasetId} (ratio=${ratio.toFixed(2)})`,
    created_at: now,
  };

  db.prepare(
    `INSERT INTO emp003_monitoring_alerts (
      alert_id, drift_category, severity, metric_name, baseline_value, observed_value, drift_detected, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.alert_id,
    row.drift_category,
    row.severity,
    row.metric_name,
    row.baseline_value,
    row.observed_value,
    row.drift_detected,
    row.details,
    row.created_at
  );

  return db.prepare(`SELECT * FROM emp003_monitoring_alerts ORDER BY created_at DESC LIMIT 25`).all() as Array<Record<string, unknown>>;
}

export function updateEmp003SystemSettings(
  updates: Partial<Emp003SystemConfig>,
  actorId: string,
  actorRole: string
): Emp003SystemConfig {
  if (!['MGR_001', 'DIRECTOR', 'CEO', 'SUPER ADMIN', 'AUDITOR'].includes(actorRole)) {
    throw new Error('RBAC_DENIED: تعديل إعدادات EMP-003 مقصور على الإدارة أو التدقيق.');
  }
  const current = getEmp003ActiveConfig();
  const next: Emp003SystemConfig = {
    ...current,
    ...updates,
    config_id: current.config_id,
    version: updates.version || current.version,
  };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO emp003_system_settings (config_id, version, settings_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(next.config_id, next.version, JSON.stringify(next), actorId, now);

  appendEmp003AuditLog(actorId, actorRole, 'UPDATE_SYSTEM_SETTINGS', 'emp003_system_settings', next.config_id, {
    pipelinePaused: next.pipelinePaused,
    kLeft: next.kLeft,
    kRight: next.kRight,
    invalidationAlphaAtr: next.invalidationAlphaAtr,
  });

  return next;
}

/**
 * Capability Approval Governance (Section 33):
 * - EMP-003 NEVER self-approves capabilities.
 * - Only independent AUDITOR (MGR-004) can mark APPROVED / REJECTED / BLOCKED.
 */
export function approveEmp003Capability(
  capabilityId: string,
  decision: 'APPROVED' | 'REJECTED' | 'BLOCKED',
  reason: string,
  actorId: string,
  actorRole: string
): Record<string, unknown> {
  if (actorRole !== 'AUDITOR' && actorId !== 'MGR-004') {
    throw new Error(
      'ERR_SELF_APPROVAL_FORBIDDEN: اعتماد القدرات أو رفضها مقصور حصراً على المدقق المستقل MGR-004 (AUDITOR).'
    );
  }
  const cap = db.prepare(`SELECT * FROM emp003_capability_ledger WHERE capability_id = ?`).get(capabilityId) as
    | { capability_id: string; state: string; test_evidence: string }
    | undefined;
  if (!cap) {
    throw new Error(`القدرة ${capabilityId} غير موجودة.`);
  }
  if (decision === 'APPROVED' && cap.state !== 'TESTED' && cap.state !== 'CONNECTED') {
    throw new Error(`ERR_APPROVAL_PRECONDITION: لا يمكن اعتماد ${capabilityId} قبل اجتياز الاختبار الحقيقي (الحالة الحالية: ${cap.state}).`);
  }

  const now = new Date().toISOString();
  const nextState: Emp003CapabilityState = decision === 'REJECTED' ? 'FAILED' : decision;
  db.prepare(
    `UPDATE emp003_capability_ledger
     SET state = ?, approval_authority = ?, last_verified = ?, updated_at = ?
     WHERE capability_id = ?`
  ).run(nextState, `${actorId} (${actorRole}): ${reason}`, now, now, capabilityId);

  appendEmp003AuditLog(actorId, actorRole, 'CAPABILITY_AUDIT_DECISION', 'emp003_capability_ledger', capabilityId, {
    decision: nextState,
    reason,
  });

  return db.prepare(`SELECT * FROM emp003_capability_ledger WHERE capability_id = ?`).get(capabilityId) as Record<string, unknown>;
}

export async function probeEmp003SourceConnection(sourceId: string): Promise<Record<string, unknown>> {
  const src = db.prepare(`SELECT * FROM emp003_market_sources WHERE source_id = ?`).get(sourceId) as
    | Record<string, unknown>
    | undefined;
  if (!src) {
    throw new Error(`المصدر ${sourceId} غير مسجل.`);
  }
  const now = new Date().toISOString();
  let status = String(src.connection_status);
  let notes = String(src.required_setup);

  if (sourceId === 'EMP3-SRC-CSV' || sourceId === 'EMP3-SRC-SQLITE') {
    status = 'CONNECTED_LOCAL';
  } else if (sourceId === 'EMP3-SRC-TWELVEDATA') {
    const { probeFreeMarketConnectivity } = await import('../engines/freeGoldFeedEngine.ts');
    const { getUnifiedMarketHealth } = await import('../engines/unifiedMarketDataHub.ts');
    await probeFreeMarketConnectivity();
    const unified = getUnifiedMarketHealth();
    const connected = !unified.offlineBuildMode && (unified.unifiedFeed.operational || unified.unifiedFeed.latestQuote !== null);
    status = unified.offlineBuildMode ? 'OFFLINE_MODE' : connected ? 'CONNECTED_LIVE' : 'STANDBY';
    notes = connected
      ? `متصل عبر المركز الموحد (${unified.unifiedFeed.activeQuoteSource || 'Deriv WS / Yahoo GC=F'}); مفتاح Twelve Data اختياري.`
      : unified.offlineBuildMode
        ? 'وضع OFFLINE_BUILD_MODE نشط؛ لا يتم إرسال طلبات خارجية.'
        : 'المصدر الموحد في وضع STANDBY بانتظار استجابة المزود الحي.';
  } else if (sourceId === 'EMP3-SRC-MT5') {
    status = 'PENDING';
    notes = 'جسر MetaTrader 5 غير متصل مباشرة في بيئة الويب الحالية (PENDING).';
  }

  db.prepare(
    `UPDATE emp003_market_sources SET connection_status = ?, last_verification = ?, required_setup = ?, updated_at = ? WHERE source_id = ?`
  ).run(status, now, notes, now, sourceId);

  return db.prepare(`SELECT * FROM emp003_market_sources WHERE source_id = ?`).get(sourceId) as Record<string, unknown>;
}

/**
 * Zero Trade Execution Guard: EMP-003 has ZERO execution authority.
 */
export function forbidEmp003TradeExecution(actorId: string, actorRole: string, payload: unknown): never {
  appendEmp003AuditLog(actorId, actorRole, 'BLOCKED_TRADE_EXECUTION_ATTEMPT', 'execution_guard', 'EMP-003', {
    payload,
    reason: 'EMP-003 strict ZERO_EXECUTION boundary',
  });
  throw new Error('ERR_ZERO_EXECUTION_VIOLATION: الوحدة EMP-003 بحثية وتحليلية فقط ولا تملك أي صلاحية لتنفيذ الصفقات.');
}

export function getEmp003DashboardState(): Record<string, unknown> {
  const settings = getEmp003ActiveConfig();
  const sources = db.prepare(`SELECT * FROM emp003_market_sources ORDER BY source_id ASC`).all();
  const datasets = db.prepare(`SELECT * FROM emp003_datasets ORDER BY created_at DESC LIMIT 30`).all();
  const datasetVersions = db.prepare(`SELECT * FROM emp003_dataset_versions ORDER BY created_at DESC LIMIT 40`).all();
  const zones = db.prepare(`SELECT * FROM emp003_zones ORDER BY created_at DESC LIMIT 120`).all();
  const zoneVersions = db.prepare(`SELECT version_id, zone_id, version_number, lifecycle_state, change_reason, actor_id, created_at FROM emp003_zone_versions ORDER BY created_at DESC LIMIT 100`).all();
  const reactions = db.prepare(`SELECT * FROM emp003_reactions ORDER BY created_at DESC LIMIT 100`).all();
  const breakouts = db.prepare(`SELECT * FROM emp003_breakouts ORDER BY created_at DESC LIMIT 80`).all();
  const retests = db.prepare(`SELECT * FROM emp003_retests ORDER BY created_at DESC LIMIT 80`).all();
  const experiments = db.prepare(`SELECT * FROM emp003_experiments ORDER BY created_at DESC LIMIT 30`).all();
  const experimentRuns = db.prepare(`SELECT * FROM emp003_experiment_runs ORDER BY created_at DESC LIMIT 60`).all();
  const calibrations = db.prepare(`SELECT * FROM emp003_calibration_records ORDER BY created_at DESC LIMIT 60`).all();
  const reports = db.prepare(`SELECT * FROM emp003_reports ORDER BY created_at DESC LIMIT 30`).all();
  const capabilities = db.prepare(`SELECT * FROM emp003_capability_ledger ORDER BY capability_id ASC`).all();
  const tests = db.prepare(`SELECT * FROM emp003_test_executions ORDER BY test_id ASC`).all();
  const auditLogs = db.prepare(`SELECT * FROM emp003_audit_logs ORDER BY rowid DESC LIMIT 80`).all();
  const auditChain = verifyEmp003AuditChain();
  const monitoringAlerts = db.prepare(`SELECT * FROM emp003_monitoring_alerts ORDER BY created_at DESC LIMIT 40`).all();
  const groundTruth = db.prepare(`SELECT * FROM emp003_ground_truth ORDER BY created_at DESC LIMIT 50`).all();
  const peerIntegrations = getPeerIntegrationStatuses();
  const integrationReports = db.prepare(`SELECT * FROM emp003_integration_reports ORDER BY created_at DESC LIMIT 40`).all();

  return {
    identity: {
      employeeId: 'EMP-003',
      officialName: 'TITAN SUPREME',
      officialTitle: 'SUPPORT, RESISTANCE & SUPPLY-DEMAND INTELLIGENCE',
      directManager: 'MGR-001 – DIRECTOR OF MARKET INTELLIGENCE',
      executiveSupervisor: 'CEO-001',
      independentAudit: 'MGR-004',
      instrument: 'XAUUSD',
      primaryTimeframe: 'M15',
      supportingTimeframes: ['H1', 'H4'],
      executionAuthority: 'ZERO_EXECUTION_READ_ONLY',
      geminiConfigured: Boolean(getConfiguredGeminiApiKey()),
      pythonWorkerUrl: process.env.EMP003_PYTHON_WORKER_URL?.trim() || null,
    },
    settings,
    configFingerprint: getEmp003ConfigFingerprint(settings),
    sources,
    datasets,
    datasetVersions,
    zones,
    zoneVersions,
    reactions,
    breakouts,
    retests,
    experiments,
    experimentRuns,
    calibrations,
    reports,
    capabilities,
    tests,
    auditLogs,
    auditChain,
    monitoringAlerts,
    groundTruth,
    peerIntegrations,
    integrationReports,
  };
}
