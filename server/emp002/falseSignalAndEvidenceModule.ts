import type {
  BreakoutRetestRecord,
  Candle,
  CandleMeasurement,
  ContradictionRecord,
  EvidenceRecord,
  FalseSignalFinding,
  MtfSyncReport,
  PatternEvent,
  SequenceState,
} from './types.ts';

/**
 * Property Dependency Clusters:
 * Multiple mathematical transforms of the SAME raw property belong to the same independent_group_id
 * and MUST NOT be counted as separate independent confirming evidence!
 */
export const PROPERTY_DEPENDENCY_GROUPS: Record<string, { groupId: string; propertySource: string }> = {
  signed_body: { groupId: 'GRP-BODY-CLOSE', propertySource: 'CLOSE_MINUS_OPEN' },
  abs_body: { groupId: 'GRP-BODY-CLOSE', propertySource: 'CLOSE_MINUS_OPEN' },
  body_ratio: { groupId: 'GRP-BODY-CLOSE', propertySource: 'CLOSE_MINUS_OPEN' },
  clv: { groupId: 'GRP-BODY-CLOSE', propertySource: 'CLOSE_LOCATION_IN_RANGE' },
  close_location: { groupId: 'GRP-BODY-CLOSE', propertySource: 'CLOSE_LOCATION_IN_RANGE' },
  upper_wick: { groupId: 'GRP-UPPER-WICK', propertySource: 'HIGH_MINUS_MAX_OC' },
  upper_wick_ratio: { groupId: 'GRP-UPPER-WICK', propertySource: 'HIGH_MINUS_MAX_OC' },
  lower_wick: { groupId: 'GRP-LOWER-WICK', propertySource: 'MIN_OC_MINUS_LOW' },
  lower_wick_ratio: { groupId: 'GRP-LOWER-WICK', propertySource: 'MIN_OC_MINUS_LOW' },
  range: { groupId: 'GRP-VOLATILITY-RANGE', propertySource: 'HIGH_MINUS_LOW' },
  atr_normalized_range: { groupId: 'GRP-VOLATILITY-RANGE', propertySource: 'HIGH_MINUS_LOW' },
  relative_range: { groupId: 'GRP-VOLATILITY-RANGE', propertySource: 'HIGH_MINUS_LOW' },
  sequence_state: { groupId: 'GRP-SEQUENCE-MULTI', propertySource: 'MULTI_BAR_SEQUENCE' },
  mtf_alignment: { groupId: 'GRP-HIGHER-TF', propertySource: 'HIGHER_TIMEFRAME_OHLC' },
  breakout_level: { groupId: 'GRP-REFERENCE-LEVEL', propertySource: 'VERIFIED_STRUCTURAL_LEVEL' },
};

/**
 * Module 14: Evidence Dependency Analysis Engine
 * Clusters correlated candle properties into unique independent groups so redundant metrics
 * are marked REDUNDANT_DERIVED_NOT_COUNTED.
 */
export function buildEvidenceWithDependencyControl(params: {
  runId: string;
  seriesId: string;
  latestMeasurement: CandleMeasurement | null;
  latestSequence: SequenceState | null;
  mtf: MtfSyncReport;
  breakouts: BreakoutRetestRecord[];
}): {
  evidenceRecords: EvidenceRecord[];
  independentGroupCount: number;
  rawEvidenceCount: number;
  dependencyMap: Array<{
    feature: string;
    independentGroupId: string;
    propertySource: string;
    weightStatus: 'PRIMARY_INDEPENDENT' | 'REDUNDANT_DERIVED_NOT_COUNTED';
  }>;
} {
  const now = new Date().toISOString();
  const rawFeatures: Array<{ feature: string; targetRef: string; desc: string; value: unknown }> = [];

  if (params.latestMeasurement) {
    const m = params.latestMeasurement;
    rawFeatures.push(
      { feature: 'signed_body', targetRef: m.candle_id, desc: `SignedBody=${m.signed_body}`, value: m.signed_body },
      { feature: 'abs_body', targetRef: m.candle_id, desc: `AbsBody=${m.abs_body}`, value: m.abs_body },
      { feature: 'body_ratio', targetRef: m.candle_id, desc: `BodyRatio=${m.body_ratio}`, value: m.body_ratio },
      { feature: 'clv', targetRef: m.candle_id, desc: `CLV=${m.clv}`, value: m.clv },
      { feature: 'upper_wick', targetRef: m.candle_id, desc: `UpperWick=${m.upper_wick}`, value: m.upper_wick },
      { feature: 'upper_wick_ratio', targetRef: m.candle_id, desc: `UpperWickRatio=${m.upper_wick_ratio}`, value: m.upper_wick_ratio },
      { feature: 'lower_wick', targetRef: m.candle_id, desc: `LowerWick=${m.lower_wick}`, value: m.lower_wick },
      { feature: 'lower_wick_ratio', targetRef: m.candle_id, desc: `LowerWickRatio=${m.lower_wick_ratio}`, value: m.lower_wick_ratio },
      { feature: 'range', targetRef: m.candle_id, desc: `Range=${m.range}`, value: m.range },
      { feature: 'atr_normalized_range', targetRef: m.candle_id, desc: `ATRNormRange=${m.atr_normalized_range}`, value: m.atr_normalized_range },
      { feature: 'relative_range', targetRef: m.candle_id, desc: `RelRange=${m.relative_range}`, value: m.relative_range }
    );
  }
  if (params.latestSequence) {
    rawFeatures.push({
      feature: 'sequence_state',
      targetRef: params.latestSequence.sequence_id,
      desc: `SequenceState=${params.latestSequence.state}`,
      value: params.latestSequence.state,
    });
  }
  if (params.mtf.h4_context.available || params.mtf.h1_context.available) {
    rawFeatures.push({
      feature: 'mtf_alignment',
      targetRef: 'MTF_SYNC',
      desc: `MTF=${params.mtf.alignment_status} (H4=${params.mtf.h4_context.bias}, H1=${params.mtf.h1_context.bias})`,
      value: params.mtf.alignment_status,
    });
  }
  const activeBreak = params.breakouts.find((b) => b.confirmation_status !== 'NO_BREAKOUT');
  if (activeBreak) {
    rawFeatures.push({
      feature: 'breakout_level',
      targetRef: activeBreak.level_id,
      desc: `${activeBreak.level_id}: ${activeBreak.confirmation_status}`,
      value: activeBreak.confirmation_status,
    });
  }

  const seenGroups = new Set<string>();
  const evidenceRecords: EvidenceRecord[] = [];
  const dependencyMap: Array<{
    feature: string;
    independentGroupId: string;
    propertySource: string;
    weightStatus: 'PRIMARY_INDEPENDENT' | 'REDUNDANT_DERIVED_NOT_COUNTED';
  }> = [];

  rawFeatures.forEach((f, idx) => {
    const dep = PROPERTY_DEPENDENCY_GROUPS[f.feature] || { groupId: `GRP-${f.feature.toUpperCase()}`, propertySource: f.feature };
    const isRedundant = seenGroups.has(dep.groupId);
    seenGroups.add(dep.groupId);
    const weightStatus = isRedundant ? 'REDUNDANT_DERIVED_NOT_COUNTED' : 'PRIMARY_INDEPENDENT';

    dependencyMap.push({
      feature: f.feature,
      independentGroupId: dep.groupId,
      propertySource: dep.propertySource,
      weightStatus,
    });

    evidenceRecords.push({
      evidence_id: `E2EVD-${params.runId}-${idx}`,
      run_id: params.runId,
      series_id: params.seriesId,
      target_ref: f.targetRef,
      evidence_group: f.feature,
      independent_group_id: dep.groupId,
      is_redundant_transform: isRedundant,
      property_source: dep.propertySource,
      description: isRedundant
        ? `${f.desc} [مشتق مرتبط بنفس الخاصية ${dep.propertySource} — لا يُحسب كدليل مستقل]`
        : `${f.desc} [دليل أساسي مستقل ضمن مجموعة ${dep.groupId}]`,
      metrics_json: JSON.stringify({ feature: f.feature, value: f.value }),
      weight_status: weightStatus,
      version: 'EVID-DEP-2.0.0',
      created_at: now,
    });
  });

  return {
    evidenceRecords,
    independentGroupCount: seenGroups.size,
    rawEvidenceCount: rawFeatures.length,
    dependencyMap,
  };
}

/**
 * Module 13: False Signal Detection (12 Failure Modes) & Contradictions Builder
 */
export function detectFalseSignalsAndContradictions(params: {
  runId: string;
  seriesId: string;
  candles: Candle[];
  measurements: CandleMeasurement[];
  events: PatternEvent[];
  sequenceStates: SequenceState[];
  breakouts: BreakoutRetestRecord[];
  mtf: MtfSyncReport;
  qualityIssuesCount: number;
  excludedIncompleteCount: number;
}): {
  falseSignals: FalseSignalFinding[];
  contradictions: ContradictionRecord[];
} {
  const falseSignals: FalseSignalFinding[] = [];
  const contradictions: ContradictionRecord[] = [];
  const now = new Date().toISOString();

  const pushFinding = (
    category: FalseSignalFinding['category'],
    severity: FalseSignalFinding['severity'],
    targetRef: string,
    description: string,
    evidence: string
  ) => {
    falseSignals.push({
      finding_id: `E2FS-${params.runId}-${falseSignals.length + 1}`,
      category,
      severity,
      target_ref: targetRef,
      description,
      evidence,
    });
  };

  // 1. WEAK_PATTERN
  const weakPatterns = params.events.filter((e) => e.lifecycle_state === 'CANDIDATE' || e.lifecycle_state === 'AMBIGUOUS');
  if (weakPatterns.length > 0) {
    pushFinding(
      'WEAK_PATTERN',
      'MEDIUM',
      weakPatterns[weakPatterns.length - 1].event_id,
      `رصد ${weakPatterns.length} نمطاً غير مؤكد بالكامل أو غامضاً (CANDIDATE/AMBIGUOUS).`,
      weakPatterns.slice(-3).map((x) => `${x.pattern_name}:${x.lifecycle_state}`).join(', ')
    );
  }

  // 2. FALSE_COMPLETION / 4. FAILED_REVERSAL
  const invalidated = params.events.filter((e) => e.lifecycle_state === 'INVALIDATED');
  if (invalidated.length > 0) {
    pushFinding(
      'FALSE_COMPLETION',
      'HIGH',
      invalidated[invalidated.length - 1].event_id,
      `رصد ${invalidated.length} نمطاً تم إبطاله بعد الاكتمال الأولي.`,
      invalidated.slice(-3).map((x) => `${x.pattern_name}: ${x.invalidation_reason}`).join(' | ')
    );
    const REVERSAL_PATTERN_IDS = new Set([
      'PAT-SGL-HAMMER',
      'PAT-SGL-HANGING-MAN',
      'PAT-SGL-INVERTED-HAMMER',
      'PAT-SGL-SHOOTING-STAR',
      'PAT-TWO-BULL-ENGULFING',
      'PAT-TWO-BEAR-ENGULFING',
      'PAT-TWO-PIERCING-LINE',
      'PAT-TWO-DARK-CLOUD',
      'PAT-THR-MORNING-STAR',
      'PAT-THR-EVENING-STAR',
      'PAT-THR-ABANDONED-BABY',
    ]);
    const revInvalid = invalidated.filter((e) => REVERSAL_PATTERN_IDS.has(e.pattern_id));
    if (revInvalid.length > 0) {
      pushFinding(
        'FAILED_REVERSAL',
        'HIGH',
        revInvalid[revInvalid.length - 1].event_id,
        `فشل ${revInvalid.length} نمط انعكاسي بكسر مستوى الإبطال.`,
        revInvalid.map((x) => x.event_id).join(', ')
      );
    }
  }

  // 3. FAILED_BREAKOUT
  const failedBreaks = params.breakouts.filter((b) => b.confirmation_status === 'FAILED_BREAKOUT');
  if (failedBreaks.length > 0) {
    pushFinding(
      'FAILED_BREAKOUT',
      'HIGH',
      failedBreaks[0].level_id,
      `رصد اختراق فاشل بالعودة والإغلاق داخل النطاق المرجعي.`,
      failedBreaks.map((b) => b.continuation_evidence).join(' | ')
    );
  }

  // 5. LATE_CONFIRMATION (Expired candidates or follow-through delayed)
  const expired = params.events.filter((e) => e.lifecycle_state === 'EXPIRED');
  if (expired.length > 0) {
    pushFinding(
      'LATE_CONFIRMATION',
      'MEDIUM',
      expired[expired.length - 1].event_id,
      `انتهاء صلاحية ${expired.length} نمطاً بسبب تأخر الإغلاق المؤكد عن النافذة المحددة.`,
      expired.map((x) => x.pattern_id).join(', ')
    );
  }

  // 6. INCOMPLETE_CANDLE
  if (params.excludedIncompleteCount > 0) {
    pushFinding(
      'INCOMPLETE_CANDLE',
      'HIGH',
      params.seriesId,
      `تم استبعاد ${params.excludedIncompleteCount} شمعة غير مكتملة من تأكيد أي نمط.`,
      `excludedIncompleteCount=${params.excludedIncompleteCount}`
    );
  }

  // 7. CONTEXT_CONFLICT
  if (params.mtf.alignment_status === 'CONFLICT' || params.mtf.alignment_status === 'PARTIAL_CONFLICT') {
    pushFinding(
      'CONTEXT_CONFLICT',
      'HIGH',
      'MTF_SYNC',
      `تعارض سياقي بين الأطر الزمنية: ${params.mtf.conflicts_preserved.join(' ؛ ')}`,
      `H4=${params.mtf.h4_context.bias}, H1=${params.mtf.h1_context.bias}, M15=${params.mtf.m15_primary.bias}`
    );
    contradictions.push({
      contradiction_id: `E2CTR-${params.runId}-MTF`,
      run_id: params.runId,
      series_id: params.seriesId,
      target_ref: 'MTF_SYNC',
      contradiction_type: 'MTF_CONTEXT_CONFLICT',
      severity: 'HIGH',
      description: params.mtf.conflicts_preserved.join(' | '),
      evidence_ref: `M15:${params.mtf.m15_primary.series_id ?? 'NONE'}(${params.mtf.m15_primary.bias}) | H1:${params.mtf.h1_context.series_id ?? 'NONE'}(${params.mtf.h1_context.bias}) | H4:${params.mtf.h4_context.series_id ?? 'NONE'}(${params.mtf.h4_context.bias})`,
      version: 'FS-2.0.0',
      created_at: now,
    });
  }

  // 8. WEAK_FOLLOW_THROUGH
  const recentMeas = params.measurements.slice(-3);
  if (recentMeas.length === 3 && recentMeas.every((m) => (m.body_ratio ?? 0) < 0.3)) {
    pushFinding(
      'WEAK_FOLLOW_THROUGH',
      'MEDIUM',
      recentMeas[2].candle_id,
      'ضعف المتابعة السعرية: آخر 3 شموع بأجسام صغيرة (<30% من النطاق).',
      recentMeas.map((m) => `${m.candle_id}:${m.body_ratio}`).join(', ')
    );
  }

  // 9. HIGH_VOLATILITY_NOISE
  const latestM = params.measurements[params.measurements.length - 1];
  if (latestM && (latestM.atr_normalized_range ?? 0) >= 2.2) {
    pushFinding(
      'HIGH_VOLATILITY_NOISE',
      'HIGH',
      latestM.candle_id,
      `ضجيج تقلب مرتفع: نطاق الشمعة الأخيرة ${latestM.atr_normalized_range}x ATR.`,
      `ATR_Norm=${latestM.atr_normalized_range}`
    );
  }

  // 10. REPEATED_FAILURES
  if (invalidated.length + failedBreaks.length >= 2) {
    pushFinding(
      'REPEATED_FAILURES',
      'HIGH',
      params.seriesId,
      `تكرار إخفاقات الإشارات في السلسلة (${invalidated.length} إبطال + ${failedBreaks.length} كسر فاشل).`,
      `totalFailures=${invalidated.length + failedBreaks.length}`
    );
  }

  // 11. CONTRADICTORY_SEQUENCE
  const latestSeq = params.sequenceStates[params.sequenceStates.length - 1];
  if (
    latestSeq &&
    (latestSeq.state === 'FAILED_CONTINUATION' ||
      latestSeq.state === 'EXHAUSTION_CANDIDATE' ||
      latestSeq.state === 'ALTERNATING' ||
      latestSeq.state === 'AMBIGUOUS')
  ) {
    pushFinding(
      'CONTRADICTORY_SEQUENCE',
      'MEDIUM',
      latestSeq.sequence_id,
      `تسلسل سعري متناقض أو محايد (${latestSeq.state}) يضعف ثقة الاستمرار.`,
      latestSeq.contradictory_evidence.join(' | ') || latestSeq.entry_rules.join(' | ')
    );
    contradictions.push({
      contradiction_id: `E2CTR-${params.runId}-SEQ`,
      run_id: params.runId,
      series_id: params.seriesId,
      target_ref: latestSeq.sequence_id,
      contradiction_type: 'SEQUENCE_CONTRADICTION',
      severity: 'MEDIUM',
      description: `الحالة التسلسلية ${latestSeq.state} تعارض الإشارات الاتجاهية البسيطة.`,
      evidence_ref: latestSeq.sequence_id,
      version: 'FS-2.0.0',
      created_at: now,
    });
  }

  // 12. INVALID_DATA
  if (params.qualityIssuesCount > 0) {
    pushFinding(
      'INVALID_DATA',
      'CRITICAL',
      params.seriesId,
      `تقرير جودة البيانات رصد ${params.qualityIssuesCount} ملاحظة/خللاً يؤثر على موثوقية القراءة.`,
      `qualityIssuesCount=${params.qualityIssuesCount}`
    );
  }

  // Contradiction between opposing active confirmed events in last 5 candle bars
  const lastCandleMs = params.candles.length > 0 ? params.candles[params.candles.length - 1].ts_ms : 0;
  const barMs =
    params.candles.length >= 2
      ? Math.max(60_000, params.candles[params.candles.length - 1].ts_ms - params.candles[params.candles.length - 2].ts_ms)
      : 15 * 60_000;
  const windowCutoffMs = lastCandleMs > 0 ? lastCandleMs - 5 * barMs : 0;
  const recentConfirmed = params.events.filter((e) => {
    if (e.lifecycle_state !== 'CONFIRMED') return false;
    if (windowCutoffMs === 0) return true;
    const detMs = Date.parse(e.detection_time);
    return Number.isFinite(detMs) && detMs >= windowCutoffMs;
  });
  const hasBullEvt = recentConfirmed.some((e) => e.direction === 'BULLISH');
  const hasBearEvt = recentConfirmed.some((e) => e.direction === 'BEARISH');
  if (hasBullEvt && hasBearEvt) {
    contradictions.push({
      contradiction_id: `E2CTR-${params.runId}-PATDIR`,
      run_id: params.runId,
      series_id: params.seriesId,
      target_ref: 'RECENT_PATTERN_CONFLICT',
      contradiction_type: 'OPPOSING_PATTERN_DIRECTIONS',
      severity: 'MEDIUM',
      description: 'رُصدت أنماط مؤكدة متعارضة الاتجاه (صاعد وهابط) خلال آخر 5 شموع.',
      evidence_ref: recentConfirmed.map((e) => `${e.pattern_id}(${e.direction})`).join(', '),
      version: 'FS-2.0.0',
      created_at: now,
    });
  }

  return { falseSignals, contradictions };
}
