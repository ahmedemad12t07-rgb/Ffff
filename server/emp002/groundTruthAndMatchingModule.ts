import crypto from 'crypto';
import { appendAuditLog, db } from '../db.ts';
import type { Emp002Direction, Emp002Timeframe, GroundTruthLabel, PatternEvent } from './types.ts';

/**
 * Module 15: Independent Ground Truth & Human Adjudication System
 * Strictly prohibits EMP-002 from generating or labeling its own ground truth!
 */
export function recordGroundTruthLabel(
  input: {
    seriesId: string;
    timeframe: Emp002Timeframe;
    patternId: string;
    direction: Emp002Direction;
    eventTime: string;
    candleId?: string | null;
    reviewerId: string;
    reviewerRole: string;
    adjudicationStatus: 'PENDING_REVIEW' | 'ADJUDICATED' | 'REJECTED';
    blindReview: boolean;
    notes: string;
  },
  actorId: string,
  actorRole: string
): GroundTruthLabel {
  // Absolute rule: Employee's own output / ID cannot serve as independent ground truth!
  if (input.reviewerId.trim().toUpperCase() === 'EMP-002' || actorId.trim().toUpperCase() === 'EMP-002') {
    throw new Error('GROUND_TRUTH_INDEPENDENCE_VIOLATION: يُحظر استخدام EMP-002 كمصدر للحقيقة المرجعية.');
  }

  const now = new Date().toISOString();
  const label: GroundTruthLabel = {
    label_id: `E2GT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    series_id: input.seriesId,
    timeframe: input.timeframe,
    pattern_id: input.patternId,
    direction: input.direction,
    event_time: input.eventTime,
    candle_id: input.candleId ?? null,
    reviewer_id: input.reviewerId,
    reviewer_role: input.reviewerRole,
    adjudication_status: input.adjudicationStatus,
    blind_review: input.blindReview,
    notes: input.notes,
    version: 'GT-2.0.0',
    created_at: now,
  };

  db.prepare(
    `INSERT INTO emp002_ground_truth (
      label_id, series_id, timeframe, pattern_id, direction, event_time, candle_id,
      reviewer_id, reviewer_role, adjudication_status, blind_review, notes, version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    label.label_id,
    label.series_id,
    label.timeframe,
    label.pattern_id,
    label.direction,
    label.event_time,
    label.candle_id,
    label.reviewer_id,
    label.reviewer_role,
    label.adjudication_status,
    label.blind_review ? 1 : 0,
    label.notes,
    label.version,
    label.created_at
  );

  appendAuditLog(actorId, actorRole, 'EMP002_ADD_GROUND_TRUTH', 'emp002_ground_truth', label.label_id, {
    seriesId: input.seriesId,
    patternId: input.patternId,
    adjudicationStatus: input.adjudicationStatus,
  });

  return label;
}

export interface DeterministicMatchMetrics {
  seriesId: string;
  toleranceMinutes: number;
  overlapRule: string;
  detectedCount: number;
  groundTruthCount: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  falseDetectionRate: number | null;
  patternFailureRate: number | null;
  meanDetectionDelayMinutes: number | null;
  matchedPairs: Array<{ eventId: string; labelId: string; patternId: string; delayMinutes: number }>;
  note: string;
}

/**
 * Module 16: Deterministic 1-to-1 Chronological Event Matcher
 * Strictly separates pattern detection accuracy from forward financial returns.
 */
export function evaluateDeterministicOneToOneMatching(params: {
  seriesId: string;
  detectedEvents?: PatternEvent[];
  groundTruthLabels?: GroundTruthLabel[];
  toleranceMinutes?: number;
}): DeterministicMatchMetrics {
  const tolMin = params.toleranceMinutes ?? 30;
  const tolMs = tolMin * 60 * 1000;

  let detected = params.detectedEvents;
  if (!detected) {
    const rows = db
      .prepare(`SELECT payload_json FROM emp002_pattern_events WHERE series_id = ? ORDER BY detection_time ASC`)
      .all(params.seriesId) as Array<{ payload_json: string }>;
    detected = rows.map((r) => JSON.parse(r.payload_json) as PatternEvent);
  }

  let labels = params.groundTruthLabels;
  if (!labels) {
    const rows = db
      .prepare(`SELECT * FROM emp002_ground_truth WHERE series_id = ? AND adjudication_status = 'ADJUDICATED' ORDER BY event_time ASC`)
      .all(params.seriesId) as Array<Record<string, unknown>>;
    labels = rows.map((r) => ({
      label_id: String(r.label_id),
      series_id: String(r.series_id),
      timeframe: String(r.timeframe) as Emp002Timeframe,
      pattern_id: String(r.pattern_id),
      direction: String(r.direction) as Emp002Direction,
      event_time: String(r.event_time),
      candle_id: r.candle_id ? String(r.candle_id) : null,
      reviewer_id: String(r.reviewer_id),
      reviewer_role: String(r.reviewer_role),
      adjudication_status: String(r.adjudication_status) as GroundTruthLabel['adjudication_status'],
      blind_review: Number(r.blind_review) === 1,
      notes: String(r.notes),
      version: String(r.version),
      created_at: String(r.created_at),
    }));
  }

  const activeDetections = detected
    .filter((e) => e.lifecycle_state !== 'FORMING')
    .sort((a, b) => Date.parse(a.detection_time) - Date.parse(b.detection_time));
  const sortedLabels = [...labels].sort((a, b) => Date.parse(a.event_time) - Date.parse(b.event_time));

  const usedLabels = new Set<string>();
  const matchedPairs: Array<{ eventId: string; labelId: string; patternId: string; delayMinutes: number }> = [];

  for (const evt of activeDetections) {
    const evtTimeMs = Date.parse(evt.occurrence_time);
    const detTimeMs = Date.parse(evt.detection_time);

    let bestLabel: GroundTruthLabel | null = null;
    let bestDelta = Infinity;
    for (const lbl of sortedLabels) {
      if (usedLabels.has(lbl.label_id)) continue;
      if (lbl.pattern_id !== evt.pattern_id || lbl.direction !== evt.direction) continue;
      const lblMs = Date.parse(lbl.event_time);
      const delta = Math.abs(evtTimeMs - lblMs);
      if (delta <= tolMs && delta < bestDelta) {
        bestDelta = delta;
        bestLabel = lbl;
      }
    }

    if (bestLabel) {
      usedLabels.add(bestLabel.label_id);
      const delayMinutes = Number(((detTimeMs - Date.parse(bestLabel.event_time)) / 60000).toFixed(2));
      matchedPairs.push({
        eventId: evt.event_id,
        labelId: bestLabel.label_id,
        patternId: evt.pattern_id,
        delayMinutes,
      });
    }
  }

  const tp = matchedPairs.length;
  const fp = activeDetections.length - tp;
  const fn = sortedLabels.length - tp;

  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : null;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : null;
  const f1 =
    precision !== null && recall !== null && precision + recall > 0
      ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4))
      : null;
  const fdr = tp + fp > 0 ? Number((fp / (tp + fp)).toFixed(4)) : null;

  const invalidatedOrExpired = activeDetections.filter(
    (e) => e.lifecycle_state === 'INVALIDATED' || e.lifecycle_state === 'EXPIRED'
  ).length;
  const patternFailureRate =
    activeDetections.length > 0 ? Number((invalidatedOrExpired / activeDetections.length).toFixed(4)) : null;

  const meanDelay =
    matchedPairs.length > 0
      ? Number((matchedPairs.reduce((a, b) => a + b.delayMinutes, 0) / matchedPairs.length).toFixed(2))
      : null;

  return {
    seriesId: params.seriesId,
    toleranceMinutes: tolMin,
    overlapRule: 'ONE_TO_ONE_CHRONOLOGICAL_GREEDY_BY_PATTERN_AND_DIRECTION',
    detectedCount: activeDetections.length,
    groundTruthCount: sortedLabels.length,
    tp,
    fp,
    fn,
    precision,
    recall,
    f1,
    falseDetectionRate: fdr,
    patternFailureRate,
    meanDetectionDelayMinutes: meanDelay,
    matchedPairs,
    note: 'مؤشرات مطابقة الاكتشاف مفصولة كلياً عن نتائج العائد السعري المستقبلي.',
  };
}
