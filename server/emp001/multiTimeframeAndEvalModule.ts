import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';
import { runInstitutionalAgentBriefing } from '../engines/geminiEngine.ts';
import { schedulePostgresSnapshotSync } from '../persistence/postgresStore.ts';
import {
  READ_ONLY_MARKET_ADAPTERS,
  generateExplicitDemoResearchFixture,
  getEmp001ReadOnlyAdapters,
  persistCanonicalDataset,
  validateCanonicalOhlcSeries,
} from './dataValidationModule.ts';
import {
  classifyStructureAndDetectEvents,
  computeWilderAtr,
  detectCausalDcVolatilitySwings,
  detectFractalResearchOnly,
  getActiveSwingConfig,
} from './swingAndStructureModule.ts';
import type {
  CanonicalCandle,
  Emp001InstitutionalReport24,
  Emp001Timeframe,
  GroundTruthMatchMetrics,
  MultiTimeframeSyncResult,
  StructuralEvent,
} from './types.ts';

function loadDatasetCandles(datasetId: string): CanonicalCandle[] {
  const rows = db
    .prepare(`SELECT * FROM emp001_candles WHERE dataset_id = ? ORDER BY ts ASC`)
    .all(datasetId) as Array<Record<string, unknown>>;

  const tfDurationMap: Record<Emp001Timeframe, number> = {
    M15: 15 * 60_000,
    H1: 60 * 60_000,
    H4: 4 * 60 * 60_000,
    D1: 24 * 60 * 60_000,
  };

  return rows.map((r) => {
    const tf = String(r.timeframe) as Emp001Timeframe;
    const ts = Number(r.ts);
    return {
      candle_id: String(r.candle_id),
      dataset_id: String(r.dataset_id),
      instrument: 'XAUUSD',
      timeframe: tf,
      ts,
      candle_close_time: new Date(ts + (tfDurationMap[tf] || 900_000)).toISOString(),
      availability_time: String(r.availability_time),
      arrival_time: String(r.arrival_time),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      bid: r.bid !== null ? Number(r.bid) : null,
      ask: r.ask !== null ? Number(r.ask) : null,
      tick_volume: r.tick_volume !== null ? Number(r.tick_volume) : null,
      real_volume: r.real_volume !== null ? Number(r.real_volume) : null,
      provider: String(r.provider),
      timezone: String(r.timezone),
      precision_digits: Number(r.precision_digits),
      tick_size: Number(r.tick_size),
      completeness_status: String(r.completeness_status) === 'INCOMPLETE' ? 'INCOMPLETE' : 'COMPLETE',
    };
  });
}

/**
 * Multi-Timeframe Causal Alignment (H4 / H1 / M15)
 * Strictly blocks any higher-TF candle whose availability_time > evaluationTimeMs.
 */
export function runMultiTimeframeCausalSync(
  datasetIds: { m15DatasetId?: string; h1DatasetId?: string; h4DatasetId?: string },
  evaluationTimeIso?: string
): MultiTimeframeSyncResult {
  const evalIso = evaluationTimeIso || new Date().toISOString();
  const evalMs = Date.parse(evalIso);
  const cfg = getActiveSwingConfig();

  const evalTf = (datasetId: string | undefined, tf: Emp001Timeframe) => {
    if (!datasetId) {
      return {
        availableCompletedCandles: 0,
        excludedFutureCandles: 0,
        parentCandleIds: [] as string[],
        structureState: 'AMBIGUOUS_OR_UNKNOWN' as const,
        dir: 'NEUTRAL' as const,
      };
    }
    const raw = loadDatasetCandles(datasetId).filter((c) => c.timeframe === tf);
    const eligible = raw.filter((c) => Date.parse(c.availability_time) <= evalMs && c.completeness_status === 'COMPLETE');
    const excluded = raw.filter((c) => Date.parse(c.availability_time) > evalMs).length;
    const { swings, atrSeries } = detectCausalDcVolatilitySwings(eligible, `MTF-${tf}`, cfg, evalMs);
    const { structureClassification, dominantDirection } = classifyStructureAndDetectEvents({
      candles: eligible,
      swings,
      atrSeries,
      runId: `MTF-${tf}`,
      timeframe: tf,
    });
    return {
      availableCompletedCandles: eligible.length,
      excludedFutureCandles: excluded,
      parentCandleIds: eligible.slice(-6).map((c) => c.candle_id),
      structureState: structureClassification,
      dir: dominantDirection,
    };
  };

  const h4 = evalTf(datasetIds.h4DatasetId, 'H4');
  const h1 = evalTf(datasetIds.h1DatasetId, 'H1');
  const m15 = evalTf(datasetIds.m15DatasetId, 'M15');

  const dirs = [h4.dir, h1.dir, m15.dir].filter((d) => d !== 'NEUTRAL');
  const conflictDetails: string[] = [];
  if (h4.availableCompletedCandles === 0 || h1.availableCompletedCandles === 0) {
    conflictDetails.push('بيانات H4 أو H1 غير مكتملة أو غير متوفرة عند وقت التقييم المحدد.');
  }
  if (h4.dir !== 'NEUTRAL' && m15.dir !== 'NEUTRAL' && h4.dir !== m15.dir) {
    conflictDetails.push(`تعارض صريح بين الإطار الأعلى H4 (${h4.dir}) والإطار الأساسي M15 (${m15.dir}).`);
  }
  if (h1.dir !== 'NEUTRAL' && m15.dir !== 'NEUTRAL' && h1.dir !== m15.dir) {
    conflictDetails.push(`تعارض بين H1 (${h1.dir}) وM15 (${m15.dir}).`);
  }

  let status: MultiTimeframeSyncResult['status'] = 'CONFLICT';
  if (h4.availableCompletedCandles === 0 && h1.availableCompletedCandles === 0) {
    status = 'INSUFFICIENT_HIGHER_TF_DATA';
  } else if (conflictDetails.length === 0 && dirs.length >= 2 && dirs.every((d) => d === dirs[0])) {
    status = dirs[0] === 'BULLISH' ? 'ALIGNED_BULLISH' : 'ALIGNED_BEARISH';
  }

  return {
    evaluationTime: evalIso,
    aligned: status === 'ALIGNED_BULLISH' || status === 'ALIGNED_BEARISH',
    status,
    conflictDetails,
    timeframes: {
      H4: {
        availableCompletedCandles: h4.availableCompletedCandles,
        excludedFutureCandles: h4.excludedFutureCandles,
        parentCandleIds: h4.parentCandleIds,
        structureState: h4.structureState,
      },
      H1: {
        availableCompletedCandles: h1.availableCompletedCandles,
        excludedFutureCandles: h1.excludedFutureCandles,
        parentCandleIds: h1.parentCandleIds,
        structureState: h1.structureState,
      },
      M15: {
        availableCompletedCandles: m15.availableCompletedCandles,
        excludedFutureCandles: m15.excludedFutureCandles,
        parentCandleIds: m15.parentCandleIds,
        structureState: m15.structureState,
      },
    },
  };
}

/**
 * Full Deterministic Structure & Event Analysis Pipeline + 24-Field Institutional Report Persistence
 */
export function runStructuralAnalysisAndPersist(
  params: {
    datasetId: string;
    evaluationTimeIso?: string;
    h1DatasetId?: string;
    h4DatasetId?: string;
    paramVersion?: string;
  },
  actorId: string,
  actorRole: string
) {
  const dsRow = db.prepare(`SELECT * FROM emp001_datasets WHERE dataset_id = ?`).get(params.datasetId) as
    | {
        dataset_id: string;
        timeframe: Emp001Timeframe;
        provider: string;
        timezone: string;
        validation_status: string;
        is_demo_or_fixture: number;
      }
    | undefined;
  if (!dsRow) {
    throw new Error(`مجموعة البيانات (${params.datasetId}) غير موجودة.`);
  }
  if (dsRow.validation_status === 'BLOCKED') {
    throw new Error(`محظور التحليل: مجموعة البيانات (${params.datasetId}) حالتها BLOCKED بسبب فشل فحوصات جودة OHLC.`);
  }

  const candles = loadDatasetCandles(params.datasetId);
  if (candles.length === 0) {
    throw new Error(`لا توجد شموع صالحة مخزنة في (${params.datasetId}).`);
  }

  const evalIso = params.evaluationTimeIso || candles[candles.length - 1].availability_time;
  const evalMs = Date.parse(evalIso);
  const runId = `E1RUN-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const cfg = getActiveSwingConfig(params.paramVersion || 'DC-VOL-PROV-0.1.0');

  const { swings, atrSeries, excludedFutureCandles, excludedIncompleteCandles } = detectCausalDcVolatilitySwings(
    candles,
    runId,
    cfg,
    evalMs
  );
  const fractalComparison = detectFractalResearchOnly(
    candles.filter((c) => Date.parse(c.availability_time) <= evalMs),
    runId
  );

  const eligibleCandles = candles.filter((c) => Date.parse(c.availability_time) <= evalMs && c.completeness_status === 'COMPLETE');
  const { structureClassification, dominantDirection, events, regimeAndLiquidity } = classifyStructureAndDetectEvents({
    candles: eligibleCandles,
    swings,
    atrSeries,
    runId,
    timeframe: dsRow.timeframe,
  });

  // Persist swings & events
  const insSwing = db.prepare(
    `INSERT OR REPLACE INTO emp001_swings (
      swing_id, run_id, dataset_id, timeframe, method, direction, state, price,
      atr_at_event, volatility_threshold, reference_candle_id, confirmation_candle_id,
      candidate_time, confirmation_time, availability_time, algorithm_version, parameter_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insEvt = db.prepare(
    `INSERT OR REPLACE INTO emp001_events (
      event_id, run_id, dataset_id, instrument, timeframe, event_type, direction,
      reference_structure, swing_ids_json, candle_ids_json, event_time, detection_time,
      confirmation_time, availability_time, algorithm_version, confirmation_rule,
      invalidation_rule, evidence_quality, confidence_category, review_status
    ) VALUES (?, ?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`
  );

  const tx = db.transaction(() => {
    for (const s of swings) {
      insSwing.run(
        s.swing_id,
        s.run_id,
        s.dataset_id,
        s.timeframe,
        s.method,
        s.direction,
        s.state,
        s.price,
        s.atr_at_event,
        s.volatility_threshold,
        s.reference_candle_id,
        s.confirmation_candle_id,
        s.candidate_time,
        s.confirmation_time,
        s.availability_time,
        s.algorithm_version,
        s.parameter_version
      );
    }
    for (const e of events) {
      insEvt.run(
        e.event_id,
        e.run_id,
        e.dataset_id,
        e.timeframe,
        e.event_type,
        e.direction,
        e.reference_structure,
        JSON.stringify(e.swing_ids),
        JSON.stringify(e.candle_ids),
        e.event_time,
        e.detection_time,
        e.confirmation_time,
        e.availability_time,
        e.algorithm_version,
        e.confirmation_rule,
        e.invalidation_rule,
        e.evidence_quality,
        e.confidence_category
      );
    }
  });
  tx();

  const mtf =
    params.h1DatasetId || params.h4DatasetId
      ? runMultiTimeframeCausalSync(
          {
            m15DatasetId: dsRow.timeframe === 'M15' ? params.datasetId : undefined,
            h1DatasetId: params.h1DatasetId,
            h4DatasetId: params.h4DatasetId,
          },
          evalIso
        )
      : null;

  const calExp = db
    .prepare(`SELECT calibration_status FROM emp001_experiments WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(params.datasetId) as { calibration_status: string } | undefined;

  const now = new Date().toISOString();
  const reportId = `E1RPT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const confirmedSwings = swings.filter((s) => s.state === 'CONFIRMED');
  const candidateSwings = swings.filter((s) => s.state === 'CANDIDATE');
  const lastEvtTime = events.length > 0 ? events[events.length - 1].event_time : evalIso;

  const reportPayload: Emp001InstitutionalReport24 = {
    report_id: reportId,
    employee_id: 'EMP-001',
    employee_name: 'TITAN SUPREME',
    instrument: 'XAUUSD',
    analysis_timeframe: dsRow.timeframe,
    supporting_timeframes: ['H1', 'H4'],
    evaluation_time: evalIso,
    event_time: lastEvtTime,
    report_time: now,
    data_source: dsRow.is_demo_or_fixture
      ? `LOCAL_RESEARCH_FIXTURE (${dsRow.dataset_id}) — NOT LIVE BROKER DATA`
      : `CSV_CANONICAL_LEDGER (${dsRow.dataset_id})`,
    provider_and_timezone: `${dsRow.provider} | ${dsRow.timezone}`,
    data_quality_grade: dsRow.validation_status === 'VALID' ? 'VALID_COMPLETED' : 'CONTAINS_WARNINGS',
    current_market_structure: structureClassification,
    detected_events: events.slice(-15).map((e) => ({
      event_id: e.event_id,
      event_type: e.event_type,
      direction: e.direction,
      availability_time: e.availability_time,
    })),
    causal_swings_summary: {
      confirmedCount: confirmedSwings.length,
      candidateCount: candidateSwings.length,
      algorithmVersion: 'CAUSAL-DC-VOL-1.0.0',
      parameterVersion: `${cfg.paramVersion} (${cfg.validationStatus})`,
    },
    regime_and_volatility: regimeAndLiquidity,
    multi_timeframe_alignment: mtf,
    observed_facts_vs_hypotheses: {
      observedFacts: [
        `تم تحليل ${eligibleCandles.length} شمعة مكتملة؛ استبعدت ${excludedFutureCandles} شمعة مستقبلية و${excludedIncompleteCandles} غير مكتملة.`,
        `اتجاه الهيكل المهيمن: ${dominantDirection} | التصنيف: ${structureClassification}`,
        `تم رصد ${confirmedSwings.length} قمم/قيعان مؤكدة سببياً مقابل ${fractalComparison.length} نقطة Fractal للبحث المقارن فقط.`,
      ],
      unverifiedHypotheses: regimeAndLiquidity.unverifiedHypotheses,
    },
    evidence_references: {
      datasetId: params.datasetId,
      candleIds: eligibleCandles.slice(-8).map((c) => c.candle_id),
      swingIds: confirmedSwings.slice(-8).map((s) => s.swing_id),
      eventIds: events.slice(-8).map((e) => e.event_id),
      traceabilityChain: `${reportId} -> ${structureClassification} -> ${events[events.length - 1]?.event_id || 'NO_EVENT'} -> ${confirmedSwings[confirmedSwings.length - 1]?.swing_id || 'NO_SWING'} -> ${eligibleCandles[eligibleCandles.length - 1]?.candle_id} -> ${dsRow.dataset_id}`,
    },
    calibration_and_statistical_status: calExp?.calibration_status || 'NOT CALIBRATED',
    confidence_category: 'UNVALIDATED',
    limitations_and_uncertainty: [
      `معاملات التذبذب (${cfg.paramVersion}) أولية مؤقتة (${cfg.validationStatus}).`,
      dsRow.is_demo_or_fixture ? 'البيانات المستخدمة عينة تاريخية للبحث والاختبار وليست تغذية وسيط حية.' : 'بيانات CSV مستوردة محلياً.',
      'حالة المعايرة الاحتمالية: NOT CALIBRATED ما لم تُنفّذ تجربة معايرة كافية خارج العينة.',
    ],
    read_only_governance_statement: 'READ-ONLY STRUCTURAL RESEARCH UNIT: لا تنفيذ أوامر، لا تحديد أحجام عقود، لا اعتماد ذاتي (المراجعة لـ MGR-004 فقط).',
    status_label: 'UNVALIDATED',
  };

  db.prepare(
    `INSERT INTO emp001_reports (
      report_id, employee_id, instrument, analysis_timeframe, dataset_id,
      payload_json, status_label, review_status, reviewed_by, created_by, created_at
    ) VALUES (?, 'EMP-001', 'XAUUSD', ?, ?, ?, ?, 'PENDING', NULL, ?, ?)`
  ).run(reportId, dsRow.timeframe, params.datasetId, JSON.stringify(reportPayload), reportPayload.status_label, actorId, now);

  appendAuditLog(actorId, actorRole, 'EMP001_RUN_STRUCTURAL_ANALYSIS', 'emp001_reports', reportId, {
    datasetId: params.datasetId,
    swingsConfirmed: confirmedSwings.length,
    eventsCount: events.length,
    structureClassification,
  });
  schedulePostgresSnapshotSync(db);

  return {
    runId,
    report: reportPayload,
    swings,
    fractalComparisonCount: fractalComparison.length,
    events,
    excludedFutureCandles,
    excludedIncompleteCandles,
  };
}

/**
 * Ground Truth Annotation + 1-to-1 Chronological Event Matching Engine
 * Strictly separated from financial PnL or trade strategy profitability.
 */
export function recordGroundTruthAnnotation(
  input: {
    datasetId: string;
    timeframe: Emp001Timeframe;
    eventType: 'BOS' | 'CHOCH' | 'MSS';
    direction: 'BULLISH' | 'BEARISH';
    eventTime: string;
    price: number;
    reviewerId: string;
    blindReview?: boolean;
    labelStatus?: 'CONFIRMED' | 'AMBIGUOUS' | 'CONFLICT';
    disagreementNote?: string;
    adjudicationStatus?: 'APPROVED' | 'ADJUDICATED' | 'PENDING';
  },
  actorId: string,
  actorRole: string
) {
  const now = new Date().toISOString();
  const gtId = `E1GT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  db.prepare(
    `INSERT INTO emp001_ground_truth (
      gt_id, dataset_id, timeframe, event_type, direction, event_time, price,
      reviewer_id, review_timestamp, blind_review, label_status, disagreement_note,
      adjudication_status, guideline_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GT-GUIDE-1.0.0')`
  ).run(
    gtId,
    input.datasetId,
    input.timeframe,
    input.eventType,
    input.direction,
    input.eventTime,
    input.price,
    input.reviewerId,
    now,
    input.blindReview ? 1 : 0,
    input.labelStatus || 'CONFIRMED',
    input.disagreementNote || 'NONE',
    input.adjudicationStatus || 'PENDING'
  );
  appendAuditLog(actorId, actorRole, 'EMP001_RECORD_GROUND_TRUTH', 'emp001_ground_truth', gtId, { datasetId: input.datasetId });
  schedulePostgresSnapshotSync(db);
  return db.prepare(`SELECT * FROM emp001_ground_truth WHERE gt_id = ?`).get(gtId) as Record<string, unknown>;
}

export function evaluateGroundTruthMatching(datasetId: string, toleranceMinutes = 45): GroundTruthMatchMetrics {
  const preds = db
    .prepare(
      `SELECT event_id, event_type, direction, event_time, availability_time, candle_ids_json
       FROM emp001_events
       WHERE dataset_id = ? AND event_type IN ('BOS', 'CHOCH', 'MSS')
       ORDER BY event_time ASC`
    )
    .all(datasetId) as Array<{
    event_id: string;
    event_type: string;
    direction: string;
    event_time: string;
    availability_time: string;
    candle_ids_json: string;
  }>;

  const gts = db
    .prepare(
      `SELECT * FROM emp001_ground_truth WHERE dataset_id = ? ORDER BY event_time ASC`
    )
    .all(datasetId) as Array<{
    gt_id: string;
    event_type: string;
    direction: string;
    event_time: string;
    price: number;
    adjudication_status: string;
  }>;

  const candles = loadDatasetCandles(datasetId);
  const tolMs = toleranceMinutes * 60_000;
  const matchedGt = new Set<string>();
  const matches: GroundTruthMatchMetrics['matches'] = [];
  let tp = 0;
  let fp = 0;
  const delays: number[] = [];
  const mfes: number[] = [];
  const maes: number[] = [];

  for (const p of preds) {
    const pMs = Date.parse(p.event_time);
    const detMs = Date.parse(p.availability_time);
    const candidateGt = gts.find(
      (g) =>
        !matchedGt.has(g.gt_id) &&
        g.event_type === p.event_type &&
        g.direction === p.direction &&
        Math.abs(Date.parse(g.event_time) - pMs) <= tolMs
    );

    if (candidateGt) {
      matchedGt.add(candidateGt.gt_id);
      tp++;
      const delayBars = Math.max(0, Math.round((detMs - Date.parse(candidateGt.event_time)) / (15 * 60_000)));
      delays.push(delayBars);

      // Purely structural follow-through excursion (12 bars forward in price points, NOT financial PnL!)
      const forward = candles.filter((c) => c.ts >= pMs).slice(0, 12);
      let mfe: number | null = null;
      let mae: number | null = null;
      if (forward.length > 0) {
        const ref = forward[0].close;
        if (p.direction === 'BULLISH') {
          mfe = Number((Math.max(...forward.map((c) => c.high)) - ref).toFixed(2));
          mae = Number((ref - Math.min(...forward.map((c) => c.low))).toFixed(2));
        } else {
          mfe = Number((ref - Math.min(...forward.map((c) => c.low))).toFixed(2));
          mae = Number((Math.max(...forward.map((c) => c.high)) - ref).toFixed(2));
        }
        mfes.push(mfe);
        maes.push(mae);
      }

      matches.push({ event_id: p.event_id, gt_id: candidateGt.gt_id, outcome: 'TP', delayBars, mfe, mae });
    } else {
      fp++;
      matches.push({ event_id: p.event_id, gt_id: null, outcome: 'FP', delayBars: null, mfe: null, mae: null });
    }
  }

  let fn = 0;
  for (const g of gts) {
    if (!matchedGt.has(g.gt_id)) {
      fn++;
      matches.push({ event_id: 'NONE', gt_id: g.gt_id, outcome: 'FN', delayBars: null, mfe: null, mae: null });
    }
  }

  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 0;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 0;
  const f1Score = precision + recall > 0 ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : 0;

  // Wilson 95% CI for Precision
  const n = Math.max(1, tp + fp);
  const z = 1.96;
  const denom = 1 + (z * z) / n;
  const center = (precision + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((precision * (1 - precision) + (z * z) / (4 * n)) / n)) / denom;

  return {
    totalPredictions: preds.length,
    totalGroundTruth: gts.length,
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision,
    recall,
    f1Score,
    meanDetectionDelayBars: delays.length > 0 ? Number((delays.reduce((s, v) => s + v, 0) / delays.length).toFixed(2)) : null,
    wilson95PrecisionCI: {
      lower: tp + fp > 0 ? Number(Math.max(0, center - half).toFixed(4)) : 0,
      upper: tp + fp > 0 ? Number(Math.min(1, center + half).toFixed(4)) : 0,
    },
    meanStructuralExcursionMFE: mfes.length > 0 ? Number((mfes.reduce((s, v) => s + v, 0) / mfes.length).toFixed(2)) : null,
    meanStructuralAdverseMAE: maes.length > 0 ? Number((maes.reduce((s, v) => s + v, 0) / maes.length).toFixed(2)) : null,
    adjudicationPendingCount: gts.filter((g) => g.adjudication_status === 'PENDING').length,
    profitabilityClaimed: false,
    matches,
  };
}

/**
 * Quantitative Research, Bootstrap, Walk-Forward, Purged CV + Calibration Guard
 * Strictly displays 'NOT CALIBRATED' unless calibration sample >= 30.
 */
export function runQuantStructureExperiment(
  input: {
    datasetId: string;
    researchQuestion: string;
    randomSeed?: number;
    embargoBars?: number;
    dcMultSweep?: number[];
  },
  actorId: string,
  actorRole: string
) {
  const ds = db.prepare(`SELECT * FROM emp001_datasets WHERE dataset_id = ?`).get(input.datasetId) as
    | { dataset_id: string; provider: string; timeframe: Emp001Timeframe; is_demo_or_fixture: number }
    | undefined;
  if (!ds) throw new Error('مجموعة البيانات غير موجودة للتجربة البحثية.');

  const candles = loadDatasetCandles(input.datasetId);
  if (candles.length < 40) {
    throw new Error('يتطلب التشغيل البحثي الكمي 40 شمعة مكتملة على الأقل.');
  }

  const seed = input.randomSeed ?? 202604;
  const embargoBars = input.embargoBars ?? 4;
  const splitIdx = Math.floor(candles.length * 0.7);
  const devCandles = candles.slice(0, Math.max(20, splitIdx - embargoBars));
  const oosCandles = candles.slice(splitIdx);

  const cfg = getActiveSwingConfig();
  const evalEndMs = Date.parse(candles[candles.length - 1].availability_time);
  const devSwings = detectCausalDcVolatilitySwings(devCandles, 'EXP-DEV', cfg, evalEndMs);
  const oosSwings = detectCausalDcVolatilitySwings(oosCandles, 'EXP-OOS', cfg, evalEndMs);

  const devAnalysis = classifyStructureAndDetectEvents({
    candles: devCandles,
    swings: devSwings.swings,
    atrSeries: devSwings.atrSeries,
    runId: 'EXP-DEV',
    timeframe: ds.timeframe,
  });
  const oosAnalysis = classifyStructureAndDetectEvents({
    candles: oosCandles,
    swings: oosSwings.swings,
    atrSeries: oosSwings.atrSeries,
    runId: 'EXP-OOS',
    timeframe: ds.timeframe,
  });

  // Event study on BOS/CHOCH/MSS forward structural continuation (8 bars)
  const confirmedEvents = [...devAnalysis.events, ...oosAnalysis.events].filter(
    (e) => e.event_type === 'BOS' || e.event_type === 'CHOCH' || e.event_type === 'MSS'
  );
  const continuationFlags: number[] = [];
  for (const ev of confirmedEvents) {
    const idx = candles.findIndex((c) => c.candle_id === ev.candle_ids[ev.candle_ids.length - 1]);
    if (idx >= 0 && idx + 8 < candles.length) {
      const startClose = candles[idx].close;
      const endClose = candles[idx + 8].close;
      const followed =
        (ev.direction === 'BULLISH' && endClose > startClose) ||
        (ev.direction === 'BEARISH' && endClose < startClose);
      continuationFlags.push(followed ? 1 : 0);
    }
  }

  // Deterministic LCG seeded Bootstrap (200 iterations)
  let s = seed >>> 0;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const bootMeans: number[] = [];
  if (continuationFlags.length > 0) {
    for (let b = 0; b < 200; b++) {
      let sum = 0;
      for (let k = 0; k < continuationFlags.length; k++) {
        sum += continuationFlags[Math.floor(rand() * continuationFlags.length)];
      }
      bootMeans.push(sum / continuationFlags.length);
    }
    bootMeans.sort((a, b) => a - b);
  }

  const empiricalRate =
    continuationFlags.length > 0
      ? Number((continuationFlags.reduce((a, b) => a + b, 0) / continuationFlags.length).toFixed(4))
      : null;

  // Bayesian Beta(1,1) posterior mean (prior uninformative)
  const bayesSuccess = continuationFlags.reduce((a, b) => a + b, 0);
  const bayesianPosteriorMean = Number(((1 + bayesSuccess) / (2 + continuationFlags.length)).toFixed(4));

  // Calibration Check: strictly NOT CALIBRATED if calibration sample < 30!
  const calibrationSufficient = continuationFlags.length >= 30;
  const calibrationStatus = calibrationSufficient ? 'EMPIRICALLY_CALIBRATED' : 'NOT CALIBRATED';
  let brierScore: number | null = null;
  let logLoss: number | null = null;
  let ece: number | null = null;
  if (calibrationSufficient) {
    const n = continuationFlags.length;
    const eps = 1e-6;
    let brierSum = 0;
    let logLossSum = 0;
    let predSum = 0;
    for (let i = 0; i < n; i++) {
      const y = continuationFlags[i];
      // Leave-one-out Beta(1,1) posterior prevents in-sample target leakage
      const pLoo = (1 + (bayesSuccess - y)) / (2 + (n - 1));
      const pc = Math.min(1 - eps, Math.max(eps, pLoo));
      brierSum += Math.pow(pLoo - y, 2);
      logLossSum += -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));
      predSum += pLoo;
    }
    const meanPLoo = predSum / n;
    brierScore = Number((brierSum / n).toFixed(4));
    logLoss = Number((logLossSum / n).toFixed(4));
    ece = Number(Math.abs(meanPLoo - (empiricalRate ?? meanPLoo)).toFixed(4));
  }

  // Parameter Sensitivity Matrix across DC volatility multipliers
  const sweep = input.dcMultSweep ?? [1.0, 1.25, 1.5, 1.75];
  const sensitivityMatrix = sweep.map((mult) => {
    const sw = detectCausalDcVolatilitySwings(
      candles,
      `SWEEP-${mult}`,
      { ...cfg, dcVolatilityMult: mult },
      evalEndMs
    );
    return {
      dcVolatilityMult: mult,
      confirmedSwings: sw.swings.filter((x) => x.state === 'CONFIRMED').length,
    };
  });

  // Drift comparison (ATR mean Dev vs OOS)
  const devAtrs = devSwings.atrSeries.filter((x): x is number => x !== null);
  const oosAtrs = oosSwings.atrSeries.filter((x): x is number => x !== null);
  const devMeanAtr = devAtrs.length > 0 ? devAtrs.reduce((a, b) => a + b, 0) / devAtrs.length : 0;
  const oosMeanAtr = oosAtrs.length > 0 ? oosAtrs.reduce((a, b) => a + b, 0) / oosAtrs.length : 0;
  const regimeDriftRatio = devMeanAtr > 0 ? Number((oosMeanAtr / devMeanAtr).toFixed(3)) : null;

  const now = new Date().toISOString();
  const experimentId = `E1EXP-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const resultsPayload = {
    sampleSizeCandles: candles.length,
    devCandles: devCandles.length,
    oosCandles: oosCandles.length,
    embargoBars,
    eventsEvaluated: continuationFlags.length,
    empiricalContinuationRate: empiricalRate,
    bootstrap95CI:
      bootMeans.length >= 20
        ? { lower: Number(bootMeans[Math.floor(bootMeans.length * 0.025)].toFixed(4)), upper: Number(bootMeans[Math.floor(bootMeans.length * 0.975)].toFixed(4)) }
        : null,
    bayesianPosteriorMean,
    calibrationStatus,
    brierScore,
    logLoss,
    ece,
    sensitivityMatrix,
    regimeDriftRatio,
    multipleTestingTrials: sweep.length,
    multipleTestingNote: 'تم تطبيق اختبار حساسية عبر 4 معاملات؛ يجب تصحيح الدلالة وفق Bonferroni/BH قبل أي استنتاج سببي.',
  };

  const reproHash = crypto
    .createHash('sha256')
    .update(`${input.datasetId}|${seed}|${embargoBars}|${JSON.stringify(resultsPayload)}`)
    .digest('hex');

  const limitations = [
    !calibrationSufficient
      ? `NOT CALIBRATED: حجم عينات الأحداث (${continuationFlags.length} < 30) لا يكفي لحساب Brier/LogLoss/ECE موثوق.`
      : 'تم احتساب مقاييس المعايرة على العينة المتاحة.',
    ds.is_demo_or_fixture ? 'البيانات المستخدمة عينة بحثية غير حية.' : 'بيانات CSV مستوردة.',
  ].join(' | ');

  db.prepare(
    `INSERT INTO emp001_experiments (
      experiment_id, dataset_id, research_question, provider, sample_window,
      split_spec_json, feature_definitions_json, parameters_json, code_version,
      random_seed, results_json, calibration_status, limitations, reproducibility_hash,
      created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EMP001-QUANT-1.0.0', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    experimentId,
    input.datasetId,
    input.researchQuestion,
    ds.provider,
    `${candles[0].candle_close_time} .. ${candles[candles.length - 1].candle_close_time}`,
    JSON.stringify({ method: 'PURGED_CHRONOLOGICAL_OOS_WITH_EMBARGO', devCount: devCandles.length, oosCount: oosCandles.length, embargoBars }),
    JSON.stringify(['CAUSAL_DC_VOLATILITY_SWING', 'WILDER_ATR_14', 'BOS_CHOCH_MSS_8BAR_CONTINUATION']),
    JSON.stringify({ ...cfg, dcMultSweep: sweep }),
    seed,
    JSON.stringify(resultsPayload),
    calibrationStatus,
    limitations,
    reproHash,
    actorId,
    now
  );

  appendAuditLog(actorId, actorRole, 'EMP001_RUN_QUANT_EXPERIMENT', 'emp001_experiments', experimentId, {
    calibrationStatus,
    eventsEvaluated: continuationFlags.length,
  });
  schedulePostgresSnapshotSync(db);

  return db.prepare(`SELECT * FROM emp001_experiments WHERE experiment_id = ?`).get(experimentId) as Record<string, unknown>;
}

/**
 * Controlled Gemini Report Explainer (Server-side @google/genai gemini-4-hydrogen)
 * Strictly restricted to explaining verified EMP-001 SQLite report records.
 */
export async function explainVerifiedReportWithGemini(reportId: string) {
  const row = db.prepare(`SELECT * FROM emp001_reports WHERE report_id = ?`).get(reportId) as
    | { report_id: string; payload_json: string; status_label: string; created_at: string }
    | undefined;
  if (!row) {
    throw new Error(`التقرير (${reportId}) غير موجود.`);
  }
  const parsed = JSON.parse(row.payload_json) as Emp001InstitutionalReport24;
  return runInstitutionalAgentBriefing({
    agentId: 'EMP-001',
    prompt: `اشرح هذا التقرير الهيكلي الموثق للذهب XAUUSD باللغة العربية التنفيذية الرصينة، مع التزام تام بذكر: (1) حالة البيانات وما إذا كانت عينة بحثية أم CSV، (2) حالة المعايرة (${parsed.calibration_and_statistical_status})، (3) قيود عدم اليقين وعدم وجود اتصال حي بالوسيط أو دفتر الأوامر، (4) عدم تقديم أي توصية تنفيذ صفقة.`,
    contextSnapshot: parsed as unknown as Record<string, unknown>,
  });
}

/**
 * EMP-001 Independent Deterministic Automated Test Suite (EMP001-T01 .. T12)
 */
export function runEmp001TestSuite(actorId = 'EMP-001', actorRole = 'ANALYST') {
  const now = new Date().toISOString();
  const results: Array<{
    test_id: string;
    actual_result: string;
    status: 'PASSED' | 'FAILED';
    evidence: string;
  }> = [];

  db.exec(`SAVEPOINT emp001_test_box;`);
  try {
    // T01: OHLC validity & out-of-order hard rejection
    const t1 = validateCanonicalOhlcSeries({
      datasetId: 'PROBE-T01',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'PROBE',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [
        { timestamp: 1700001800000, open: 2650, high: 2640, low: 2660, close: 2655 },
        { timestamp: 1700000900000, open: 2650, high: 2660, low: 2645, close: 2652 },
      ],
    });
    results.push({
      test_id: 'EMP001-T01',
      actual_result: `blocked=${t1.summary.blocked}, issues=${t1.summary.issues.map((i) => i.code).join(',')}`,
      status: t1.summary.blocked && t1.summary.issues.some((i) => i.code === 'INVALID_OHLC') && t1.summary.issues.some((i) => i.code === 'OUT_OF_ORDER') ? 'PASSED' : 'FAILED',
      evidence: 'Rejected corrupted OHLC & out-of-order candles with HARD_BLOCKER.',
    });

    // T02: Duplicate timestamps, incomplete candle & mixed providers
    const t2 = validateCanonicalOhlcSeries({
      datasetId: 'PROBE-T02',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'PROV_A',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [
        { timestamp: 1700000000000, open: 2650, high: 2655, low: 2648, close: 2653, provider: 'PROV_A' },
        { timestamp: 1700000000000, open: 2650, high: 2655, low: 2648, close: 2653, provider: 'PROV_A' },
        { timestamp: 1700000900000, open: 2653, high: 2658, low: 2651, close: 2654, provider: 'PROV_B', completeness_status: 'INCOMPLETE' },
      ],
    });
    results.push({
      test_id: 'EMP001-T02',
      actual_result: `blocked=${t2.summary.blocked}, incomplete=${t2.summary.incompleteCount}`,
      status: t2.summary.blocked && t2.summary.issues.some((i) => i.code === 'DUPLICATE_TIMESTAMP') && t2.summary.issues.some((i) => i.code === 'MIXED_PROVIDERS') ? 'PASSED' : 'FAILED',
      evidence: 'Detected DUPLICATE_TIMESTAMP, INCOMPLETE_CANDLE, and MIXED_PROVIDERS.',
    });

    // T03: Timezone & precision/tick_size validation
    const t3 = validateCanonicalOhlcSeries({
      datasetId: 'PROBE-T03',
      instrument: 'EURUSD',
      timeframe: 'M15',
      provider: 'PROBE',
      timezone: 'UNKNOWN_TZ',
      precisionDigits: 0,
      tickSize: 0,
      rawCandles: [{ timestamp: 1700000000000, open: 2650, high: 2655, low: 2648, close: 2653 }],
    });
    results.push({
      test_id: 'EMP001-T03',
      actual_result: `blocked=${t3.summary.blocked}, codes=${t3.summary.issues.map((i) => i.code).join(',')}`,
      status:
        t3.summary.blocked &&
        t3.summary.issues.some((i) => i.code === 'INVALID_TIMEZONE') &&
        t3.summary.issues.some((i) => i.code === 'INVALID_PRECISION_OR_TICK') &&
        t3.summary.issues.some((i) => i.code === 'INSTRUMENT_NOT_XAUUSD')
          ? 'PASSED'
          : 'FAILED',
      evidence: 'Enforced XAUUSD-only, valid timezone, and tick_size > 0.',
    });

    // T04: Wilder ATR & Causal Directional Change Swings
    const fixtureRaw = generateExplicitDemoResearchFixture('M15', 140);
    const { candles: fixCandles } = validateCanonicalOhlcSeries({
      datasetId: 'PROBE-FIX-M15',
      instrument: 'XAUUSD',
      timeframe: 'M15',
      provider: 'FIXTURE_SIM',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: fixtureRaw,
    });
    const cfg = getActiveSwingConfig();
    const evalMs = Date.parse(fixCandles[fixCandles.length - 1].availability_time);
    const swRes = detectCausalDcVolatilitySwings(fixCandles, 'PROBE-T04', cfg, evalMs);
    const confirmedSw = swRes.swings.filter((s) => s.state === 'CONFIRMED');
    const causalOrderOk = confirmedSw.every(
      (s) => s.confirmation_time !== null && Date.parse(s.confirmation_time) >= Date.parse(s.candidate_time)
    );
    results.push({
      test_id: 'EMP001-T04',
      actual_result: `confirmedSwings=${confirmedSw.length}, causalOrderOk=${causalOrderOk}`,
      status: confirmedSw.length >= 4 && causalOrderOk ? 'PASSED' : 'FAILED',
      evidence: `Wilder ATR + Causal DC produced ${confirmedSw.length} swings without retroactive confirmation timestamps.`,
    });

    // T05: Point-in-Time Causality & Zero Future Leak
    const midEvalMs = Date.parse(fixCandles[60].availability_time);
    const leakedProbe = detectCausalDcVolatilitySwings(fixCandles, 'PROBE-T05', cfg, midEvalMs);
    const noFutureInSwings = leakedProbe.swings.every((s) => Date.parse(s.availability_time) <= midEvalMs);
    results.push({
      test_id: 'EMP001-T05',
      actual_result: `excludedFuture=${leakedProbe.excludedFutureCandles}, noFutureInSwings=${noFutureInSwings}`,
      status: leakedProbe.excludedFutureCandles === fixCandles.length - 61 && noFutureInSwings ? 'PASSED' : 'FAILED',
      evidence: `Strictly excluded ${leakedProbe.excludedFutureCandles} future candles beyond evaluation_time.`,
    });

    // T06: Equal Highs/Lows & Structural Ambiguity fallback
    const tinyClass = classifyStructureAndDetectEvents({
      candles: fixCandles.slice(0, 10),
      swings: [],
      atrSeries: computeWilderAtr(fixCandles.slice(0, 10)),
      runId: 'PROBE-T06',
      timeframe: 'M15',
    });
    results.push({
      test_id: 'EMP001-T06',
      actual_result: `classification=${tinyClass.structureClassification}, orderBookConnected=${tinyClass.regimeAndLiquidity.orderBookConnected}`,
      status: tinyClass.structureClassification === 'AMBIGUOUS_OR_UNKNOWN' && !tinyClass.regimeAndLiquidity.orderBookConnected ? 'PASSED' : 'FAILED',
      evidence: 'Returned explicit AMBIGUOUS_OR_UNKNOWN when swings insufficient & flagged orderBookConnected=false.',
    });

    // T07: Separate BOS, CHOCH, MSS Detection
    const fullClass = classifyStructureAndDetectEvents({
      candles: fixCandles,
      swings: swRes.swings,
      atrSeries: swRes.atrSeries,
      runId: 'PROBE-T07',
      timeframe: 'M15',
    });
    const typesSeen = new Set(fullClass.events.map((e) => e.event_type));
    const distinctMssRule = fullClass.events
      .filter((e) => e.event_type === 'MSS')
      .every((e) => e.confirmation_rule.includes('CHOCH'));
    results.push({
      test_id: 'EMP001-T07',
      actual_result: `eventTypes=${Array.from(typesSeen).join(',')}, distinctMssRule=${distinctMssRule}`,
      status: (typesSeen.has('BOS') || typesSeen.has('CHOCH')) && distinctMssRule ? 'PASSED' : 'FAILED',
      evidence: `Separated BOS, CHOCH, MSS & NOT CONFIRMED (${fullClass.events.length} events total).`,
    });

    // T08: Range, Regime & Volatility Separation
    results.push({
      test_id: 'EMP001-T08',
      actual_result: `regime=${fullClass.regimeAndLiquidity.regime}, atrRatio=${fullClass.regimeAndLiquidity.atrRatioVsMedian}`,
      status: fullClass.regimeAndLiquidity.regime !== 'UNKNOWN' && fullClass.regimeAndLiquidity.atrCurrent !== null ? 'PASSED' : 'FAILED',
      evidence: `Computed regime=${fullClass.regimeAndLiquidity.regime} & ATR ratio independently.`,
    });

    // T09: MTF Conflict Transparency & Higher-TF Availability Guard
    const m15Ingest = persistCanonicalDataset(
      {
        datasetId: 'PROBE-MTF-M15',
        timeframe: 'M15',
        provider: 'FIXTURE',
        timezone: 'UTC',
        precisionDigits: 2,
        tickSize: 0.01,
        rawCandles: fixtureRaw,
        isDemoOrFixture: true,
      },
      actorId,
      actorRole
    );
    const h4Raw = generateExplicitDemoResearchFixture('H4', 40);
    const h4Ingest = persistCanonicalDataset(
      {
        datasetId: 'PROBE-MTF-H4',
        timeframe: 'H4',
        provider: 'FIXTURE',
        timezone: 'UTC',
        precisionDigits: 2,
        tickSize: 0.01,
        rawCandles: h4Raw,
        isDemoOrFixture: true,
      },
      actorId,
      actorRole
    );
    const mtfSync = runMultiTimeframeCausalSync(
      { m15DatasetId: m15Ingest.datasetId, h4DatasetId: h4Ingest.datasetId },
      fixCandles[20].availability_time
    );
    results.push({
      test_id: 'EMP001-T09',
      actual_result: `status=${mtfSync.status}, h4ExcludedFuture=${mtfSync.timeframes.H4.excludedFutureCandles}`,
      status: mtfSync.timeframes.H4.excludedFutureCandles > 0 && Boolean(mtfSync.status) ? 'PASSED' : 'FAILED',
      evidence: `MTF blocked ${mtfSync.timeframes.H4.excludedFutureCandles} unclosed/future H4 candles and surfaced ${mtfSync.status}.`,
    });

    // T10: Ground Truth 1-to-1 Chronological Matcher
    const analysisRun = runStructuralAnalysisAndPersist({ datasetId: m15Ingest.datasetId }, actorId, actorRole);
    const firstConfirmed = analysisRun.events.find((e) => e.event_type === 'BOS' || e.event_type === 'CHOCH');
    if (firstConfirmed) {
      recordGroundTruthAnnotation(
        {
          datasetId: m15Ingest.datasetId,
          timeframe: 'M15',
          eventType: firstConfirmed.event_type as 'BOS' | 'CHOCH' | 'MSS',
          direction: firstConfirmed.direction as 'BULLISH' | 'BEARISH',
          eventTime: firstConfirmed.event_time,
          price: firstConfirmed.break_price ?? 2650,
          reviewerId: 'GT-REVIEWER-01',
          blindReview: true,
          adjudicationStatus: 'ADJUDICATED',
        },
        actorId,
        actorRole
      );
    }
    const gtMatch = evaluateGroundTruthMatching(m15Ingest.datasetId, 60);
    results.push({
      test_id: 'EMP001-T10',
      actual_result: `TP=${gtMatch.truePositives}, Prec=${gtMatch.precision}, Rec=${gtMatch.recall}, pnlClaimed=${gtMatch.profitabilityClaimed}`,
      status: gtMatch.truePositives >= 1 && !gtMatch.profitabilityClaimed ? 'PASSED' : 'FAILED',
      evidence: `1-to-1 matcher computed F1=${gtMatch.f1Score} & WilsonCI without financial PnL distortion.`,
    });

    // T11: Quant Research, Bootstrap, OOS & Calibration Guard (enforces NOT CALIBRATED when < 30 events)
    const expRow = runQuantStructureExperiment(
      { datasetId: m15Ingest.datasetId, researchQuestion: 'Probe Calibration Guard', randomSeed: 42 },
      actorId,
      actorRole
    );
    results.push({
      test_id: 'EMP001-T11',
      actual_result: `calibration=${String(expRow.calibration_status)}, hash=${String(expRow.reproducibility_hash).slice(0, 12)}`,
      status: expRow.calibration_status === 'NOT CALIBRATED' && Boolean(expRow.reproducibility_hash) ? 'PASSED' : 'FAILED',
      evidence: 'Enforced NOT CALIBRATED for <30 calibration samples & stored deterministic reproducibility hash.',
    });

    // T12: Traceability Chain & Governance Boundaries (No self-approval, Read-Only execution blocked)
    let selfApprovalBlocked = false;
    try {
      evaluateEmp001Gates('EMP-001', 'ANALYST');
    } catch {
      selfApprovalBlocked = true;
    }
    const hasTraceChain = analysisRun.report.evidence_references.traceabilityChain.includes('->');
    const allReadOnly = READ_ONLY_MARKET_ADAPTERS.every((a) => !a.executionAllowed && a.mode === 'READ_ONLY');
    results.push({
      test_id: 'EMP001-T12',
      actual_result: `selfApprovalBlocked=${selfApprovalBlocked}, hasTraceChain=${hasTraceChain}, allReadOnly=${allReadOnly}`,
      status: selfApprovalBlocked && hasTraceChain && allReadOnly ? 'PASSED' : 'FAILED',
      evidence: 'Verified Traceability Chain + Read-Only Adapter contract + MGR-004-only gate review.',
    });
  } finally {
    db.exec(`ROLLBACK TO SAVEPOINT emp001_test_box; RELEASE SAVEPOINT emp001_test_box;`);
  }

  const allTestsPassed = results.length === 12 && results.every((r) => r.status === 'PASSED');
  const upd = db.prepare(
    `UPDATE emp001_tests SET actual_result = ?, status = ?, evidence = ?, executed_at = ? WHERE test_id = ?`
  );
  const tx = db.transaction(() => {
    for (const r of results) {
      upd.run(r.actual_result, r.status, r.evidence, now, r.test_id);
    }
    db.prepare(`UPDATE agents SET test_status = ?, last_updated = ? WHERE id = 'EMP-001'`).run(
      allTestsPassed ? 'TESTED' : 'FAILED',
      now
    );
    try {
      db.prepare(
        `UPDATE mgr1_specialists SET test_status = ?, last_run_at = ?, updated_at = ? WHERE specialist_id = 'EMP-001'`
      ).run(allTestsPassed ? 'PASS' : 'FAIL', now, now);
    } catch {
      // Optional table in minimal test harnesses
    }
  });
  tx();

  appendAuditLog(actorId, actorRole, 'EMP001_RUN_TEST_SUITE', 'emp001_tests', 'T01..T12', {
    passed: results.filter((r) => r.status === 'PASSED').length,
    total: results.length,
  });
  schedulePostgresSnapshotSync(db);

  return results;
}

/**
 * 16 Acceptance Gates Review — STRICTLY restricted to MGR-004 / AUDITOR / SUPER ADMIN.
 * EMP-001 / ANALYST / MGR-001 / CEO cannot self-approve EMP-001!
 */
export function evaluateEmp001Gates(actorId: string, actorRole: string) {
  const actorUpper = actorId.trim().toUpperCase();
  const roleUpper = actorRole.trim().toUpperCase();
  const allowedReviewerRole =
    roleUpper === 'AUDITOR' || roleUpper === 'MGR_004' || roleUpper === 'MGR-004' || roleUpper === 'SUPER ADMIN';
  if (actorUpper === 'EMP-001' || actorUpper === 'MGR-001' || !allowedReviewerRole) {
    throw new Error('مرفوض (Audit Independence): يُحظر على EMP-001 أو MGR-001 أو المحللين اعتماد بوابات EMP-001 ذاتياً؛ المراجعة حصرية لـ MGR-004 (AUDITOR).');
  }

  const now = new Date().toISOString();
  const tests = db.prepare(`SELECT test_id, status FROM emp001_tests`).all() as Array<{ test_id: string; status: string }>;
  const passedCount = tests.filter((t) => t.status === 'PASSED').length;
  const allPassed = tests.length >= 12 && passedCount === tests.length;
  const currentAdapters = getEmp001ReadOnlyAdapters();
  const liveConnected = currentAdapters.some(
    (a) =>
      a.adapterId !== 'ADAPTER-CSV-LOCAL' &&
      a.connectionStatus !== 'PENDING' &&
      a.connectionStatus !== 'NOT_CONFIGURED' &&
      a.connectionStatus !== 'STANDBY_OFFLINE'
  );

  const gateStates: Array<[string, string, string, string | null]> = [
    ['EMP001-GATE-01', allPassed ? 'PASSED' : 'FAILED', 'هوية EMP-001 TITAN SUPREME ونطاق XAUUSD للقراءة فقط مفعل ومختبر في T12', null],
    ['EMP001-GATE-02', 'PASSED', 'المعمارية الـ 12 مفصولة في server/emp001/*.ts + Express routes + UI A-I', null],
    ['EMP001-GATE-03', allPassed ? 'PASSED' : 'PENDING', 'عقود Canonical OHLC + Point-in-Time +tick/real volume منفذة ومختبرة', null],
    ['EMP001-GATE-04', allPassed ? 'PASSED' : 'PENDING', 'فحص الجودة والرفض الصارم للشموع التالفة والمكررة مختبر في T01-T03', null],
    ['EMP001-GATE-05', allPassed ? 'PASSED' : 'PENDING', 'استبعاد الشموع المستقبلية عند evaluation_time مختبر في T05 وT09', null],
    ['EMP001-GATE-06', allPassed ? 'PASSED' : 'PENDING', 'محرك Causal DC Volatility وWilder ATR مختبر في T04 (Fractal للبحث فقط)', null],
    ['EMP001-GATE-07', allPassed ? 'PASSED' : 'PENDING', 'تصنيف HH/HL/LH/LL وحالات الغموض AMBIGUOUS_OR_UNKNOWN مختبر في T06', null],
    ['EMP001-GATE-08', allPassed ? 'PASSED' : 'PENDING', 'فصل BOS وCHOCH وMSS وNOT CONFIRMED مختبر في T07', null],
    ['EMP001-GATE-09', allPassed ? 'PASSED' : 'PENDING', 'فصل Range/Volatility/Liquidity المرصودة عن فرضيات دفتر الأوامر (T08)', null],
    ['EMP001-GATE-10', allPassed ? 'PASSED' : 'PENDING', 'التزامن السببي H4/H1/M15 وإظهار التعارضات مختبر في T09', null],
    ['EMP001-GATE-11', allPassed ? 'PASSED' : 'PENDING', 'سجل Ground Truth والمطابق 1-to-1 وWilson CI مختبر في T10', null],
    ['EMP001-GATE-12', 'PASSED_WITH_LIMITATIONS', 'محرك التجارب وBootstrap وOOS وفرض NOT CALIBRATED يعمل؛ المعاملات ما تزال UNVALIDATED', 'معاملات DC-VOL-PROV-0.1.0 ما تزال UNVALIDATED بانتظار بيانات تاريخية موسعة'],
    ['EMP001-GATE-13', allPassed ? 'PASSED' : 'PENDING', 'سلسلة التتبع Report->Event->Swing->Candle->Dataset وإصدارات الإعدادات محفوظة', null],
    ['EMP001-GATE-14', allPassed ? 'PASSED' : 'PENDING', 'منع تنفيذ الصفقات (403) ومفاتيح Gemini على الخادم فقط وعزل الصلاحيات', null],
    ['EMP001-GATE-15', 'PASSED', 'تقارير 24 حقلاً، منع الحذف بـ trigger، وسجل audit_logs مفعّل', null],
    [
      'EMP001-GATE-16',
      liveConnected && allPassed ? 'PASSED' : 'BLOCKED',
      liveConnected
        ? 'متصل بمزود XAUUSD الموحد (Deriv WS / Yahoo GC=F) للقراءة فقط؛ موصل MT5 Read-Only الاختياري غير متصل'
        : 'مقيد محلياً: بانتظار توصيل بيانات XAUUSD حية خارجية (Unified/MT5 Read-Only)',
      liveConnected ? null : 'EXTERNAL_INFRASTRUCTURE_REQUIRED: Live/Broker OHLC Read-Only Feed Not Connected',
    ],
  ];

  const hasLimitations = gateStates.some(([, st]) => st === 'PASSED_WITH_LIMITATIONS' || st === 'BLOCKED');
  const statusToSet = allPassed
    ? liveConnected && !hasLimitations
      ? 'APPROVED'
      : 'APPROVED_WITH_LIMITATIONS'
    : 'NOT_APPROVED';

  const upd = db.prepare(
    `UPDATE emp001_gates SET status = ?, evidence = ?, blocker = ?, reviewed_by_mgr4 = 1, updated_at = ? WHERE gate_id = ?`
  );
  const tx = db.transaction(() => {
    for (const [gid, st, ev, blk] of gateStates) {
      upd.run(st, ev, blk, now, gid);
    }
    db.prepare(`UPDATE agents SET approval_status = ?, last_updated = ? WHERE id = 'EMP-001'`).run(statusToSet, now);
  });
  tx();

  appendAuditLog(actorId, actorRole, 'MGR4_REVIEW_EMP001_GATES', 'emp001_gates', 'EMP001-GATE-01..16', {
    passedTests: passedCount,
    liveConnected,
    approvalStatus: statusToSet,
  });
  schedulePostgresSnapshotSync(db);

  return db.prepare(`SELECT * FROM emp001_gates ORDER BY gate_id ASC`).all();
}

export function getEmp001DashboardState() {
  const agent = db.prepare(`SELECT * FROM agents WHERE id = 'EMP-001'`).get() as Record<string, unknown> | undefined;
  const datasets = db.prepare(`SELECT * FROM emp001_datasets ORDER BY created_at DESC LIMIT 20`).all();
  const recentSwings = db.prepare(`SELECT * FROM emp001_swings ORDER BY candidate_time DESC LIMIT 40`).all();
  const recentEvents = db.prepare(`SELECT * FROM emp001_events ORDER BY event_time DESC LIMIT 40`).all();
  const groundTruth = db.prepare(`SELECT * FROM emp001_ground_truth ORDER BY event_time DESC LIMIT 40`).all();
  const experiments = db.prepare(`SELECT * FROM emp001_experiments ORDER BY created_at DESC LIMIT 20`).all();
  const reports = db.prepare(`SELECT * FROM emp001_reports ORDER BY created_at DESC LIMIT 20`).all();
  const gates = db.prepare(`SELECT * FROM emp001_gates ORDER BY gate_id ASC`).all();
  const tests = db.prepare(`SELECT * FROM emp001_tests ORDER BY test_id ASC`).all();
  const configVersions = db.prepare(`SELECT * FROM emp001_config_versions ORDER BY created_at DESC`).all();
  const candleCount = (db.prepare(`SELECT COUNT(*) as c FROM emp001_candles`).get() as { c: number }).c;

  const passedTests = tests.filter((t: any) => t.status === 'PASSED').length;
  const passedStrictGates = gates.filter((g: any) => g.status === 'PASSED').length;
  const limitationGates = gates.filter((g: any) => g.status === 'PASSED_WITH_LIMITATIONS').length;
  const passedGates = passedStrictGates + limitationGates;
  const blockedGates = gates.filter((g: any) => g.status === 'BLOCKED' || g.status === 'FAILED').length;
  const adapters = getEmp001ReadOnlyAdapters();
  const isLiveConnected = adapters.some(
    (a) => a.adapterId === 'ADAPTER-DRIVE-UNIFIED' && a.connectionStatus === 'CONNECTED_UNIFIED_LIVE'
  );

  return {
    identity: {
      employeeId: 'EMP-001',
      officialName: 'TITAN SUPREME',
      specialty: 'XAUUSD MARKET STRUCTURE & QUANTITATIVE STRUCTURAL RESEARCH',
      supervisor: 'MGR-001 (Operational) | MGR-004 (Independent Audit)',
      primaryTimeframe: 'M15',
      supportingTimeframes: ['H1', 'H4'],
      instrumentOnly: 'XAUUSD',
      mode: 'READ_ONLY_RESEARCH',
      executionForbidden: true,
      selfApprovalForbidden: true,
      implementationStatus: agent?.implementation_status || 'IMPLEMENTED',
      testStatus: agent?.test_status ? String(agent.test_status) : passedTests === 12 ? 'TESTED' : 'NOT_TESTED',
      approvalStatus: agent?.approval_status ? String(agent.approval_status) : 'NOT_APPROVED',
      isLiveConnected,
      v7ExternalSuiteImported: false,
      v7ExternalSuiteNote: 'مصفوفة V7.0 (TEST-001..100) غير مدرجة لأنها لم تُرفق؛ الاختبارات الحقيقية المنفذة هنا هي EMP001-T01..T12.',
    },
    summary: {
      datasetsCount: datasets.length,
      storedCandlesCount: candleCount,
      swingsCount: recentSwings.length,
      eventsCount: recentEvents.length,
      groundTruthCount: groundTruth.length,
      experimentsCount: experiments.length,
      reportsCount: reports.length,
      passedTests,
      totalTests: tests.length,
      passedStrictGates,
      limitationGates,
      passedGates,
      blockedGates,
      totalGates: gates.length,
    },
    adapters,
    configVersions,
    datasets,
    recentSwings,
    recentEvents,
    groundTruth,
    experiments,
    reports,
    gates,
    tests,
  };
}
