import { db } from '../db.ts';
import { computeCandleMeasurements } from './candleGeometryModule.ts';
import { getSeriesCandlesFromDb } from './dataIngestionModule.ts';
import { evaluateSequenceStateHistory } from './sequenceStateModule.ts';
import type {
  BreakoutRetestRecord,
  Candle,
  CandleMeasurement,
  Emp002Direction,
  MtfSyncReport,
  PriceActionBehaviorItem,
  ReferenceLevelInput,
  SequenceState,
} from './types.ts';

/**
 * Module 9: Price Action Behavior Engine
 * Evaluates all 12 behaviors with cautious, evidence-grounded interpretations.
 * NEVER claims unseen institutional orders, absorption, smart-money intent, or order flow from OHLC alone.
 */
export function evaluatePriceActionBehaviors(
  candles: Candle[],
  measurements: CandleMeasurement[],
  sequenceStates: SequenceState[],
  breakoutRecords: BreakoutRetestRecord[]
): PriceActionBehaviorItem[] {
  if (candles.length < 3 || measurements.length < 3) {
    return [];
  }

  const latestIdx = candles.length - 1;
  const lastC = candles[latestIdx];
  const lastM = measurements[latestIdx];
  const latestSeq = sequenceStates[sequenceStates.length - 1];
  const atr = lastM.atr_14 ?? (lastM.rolling_range_mean ?? 4.0);
  const tailSlice = candles.slice(Math.max(0, candles.length - 6));
  const tailIds = tailSlice.map((c) => c.candle_id);

  const upperRejections = measurements.slice(-5).filter((m) => (m.upper_wick_ratio ?? 0) >= 0.45);
  const lowerRejections = measurements.slice(-5).filter((m) => (m.lower_wick_ratio ?? 0) >= 0.45);
  const hasRejection = upperRejections.length > 0 || lowerRejections.length > 0;

  const strongCloses = measurements.slice(-4).filter((m) => (m.body_ratio ?? 0) >= 0.65);
  const hasAcceptance = strongCloses.length >= 2 && Math.abs(lastC.close - candles[candles.length - 3].open) > atr * 0.5;

  const hasFailedBreakout = breakoutRecords.some((b) => b.confirmation_status === 'FAILED_BREAKOUT');
  const hasBreakout = breakoutRecords.some((b) => b.confirmation_status === 'CONFIRMED_BREAKOUT' || b.confirmation_status === 'RETEST_CONFIRMED');
  const hasRetest = breakoutRecords.some((b) => b.retest_confirmed || b.retest_candidate);

  const makeItem = (
    type: PriceActionBehaviorItem['behavior_type'],
    status: PriceActionBehaviorItem['status'],
    observed: string,
    supporting: string[],
    alt: string,
    contra: string[],
    invalidation: string[]
  ): PriceActionBehaviorItem => ({
    behavior_type: type,
    status,
    observed_behavior: observed,
    supporting_evidence: supporting,
    context: `Sequence=${latestSeq?.state ?? 'UNKNOWN'}, ATR14=${atr}`,
    alternative_explanation: alt,
    contradictory_evidence: contra,
    limitations: [
      'يستند التفسير لبيانات OHLC المغلقة فقط دون رؤية دفتر الأوامر أو السيولة الحقيقية.',
    ],
    invalidation_conditions: invalidation,
    candle_ids: tailIds,
  });

  const items: PriceActionBehaviorItem[] = [
    makeItem(
      'REJECTION',
      hasRejection ? 'OBSERVED' : 'NOT_OBSERVED',
      hasRejection
        ? `لوحظ ذيل رفض واضح (${upperRejections.length} علوي / ${lowerRejections.length} سفلي) خلال آخر 5 شموع.`
        : 'لم يُرصد ذيل رفض بارز >= 45% في النافذة الأخيرة.',
      hasRejection ? [`معدل ذيول الرفض في آخر 5 شموع: علوي=${upperRejections.length}, سفلي=${lowerRejections.length}`] : [],
      'قد يمثل الذيل تذبذباً عابراً حول الإغلاق وليس انعكاساً هيكلياً دائماً.',
      hasRejection ? [] : ['غياب ذيول الرفض'],
      ['إغلاق شمعة لاحقة يتجاوز كامل طرف ذيل الرفض.']
    ),
    makeItem(
      'ACCEPTANCE',
      hasAcceptance ? 'OBSERVED' : 'NOT_OBSERVED',
      hasAcceptance ? 'قبول سعري مدعوم بأجسام مغلقة متماسكة (>=65%).' : 'القبول السعري الاتجاهي غير مؤكد بعد.',
      hasAcceptance ? [`عدد الشموع عالية الجسم=${strongCloses.length}`] : [],
      'قد يعكس اتساع الأجسام مجرد تغطية مراكز قصيرة الأجل دون استمرار.',
      strongCloses.length === 0 ? ['غياب شموع جسم صلبة'] : [],
      ['عودة الإغلاق لمنتصف نطاق الحركة السابقة.']
    ),
    makeItem(
      'CONTINUATION',
      latestSeq?.state === 'BULLISH' || latestSeq?.state === 'BEARISH' || latestSeq?.state === 'IMPULSE' ? 'OBSERVED' : 'NOT_OBSERVED',
      `الحالة التسلسلية الحالية: ${latestSeq?.state ?? 'UNKNOWN'}`,
      latestSeq?.supporting_evidence ?? [],
      'الاستمرارية الحالية قد تتباطأ عند ملامسة حدود النطاق الأعلى.',
      latestSeq?.contradictory_evidence ?? [],
      latestSeq?.invalidation_rules ?? ['إغلاق معاكس يكسر تسلسل الشموع']
    ),
    makeItem(
      'FAILED_CONTINUATION',
      latestSeq?.state === 'FAILED_CONTINUATION' ? 'OBSERVED' : 'NOT_OBSERVED',
      latestSeq?.state === 'FAILED_CONTINUATION'
        ? 'تم رصد فشل استمرارية بإغلاق عكسي التهم الشمعة الاندفاعية السابقة.'
        : 'لا يوجد فشل استمرارية نشط في التسلسل الأخير.',
      latestSeq?.state === 'FAILED_CONTINUATION' ? latestSeq.supporting_evidence : [],
      'الارتداد الحاد قد يظل ضمن نطاق أوسع من التذبذب العرضي.',
      [],
      ['استعادة الإغلاق فوق/تحت طرف الشمعة الاندفاعية.']
    ),
    makeItem(
      'BREAKOUT',
      hasBreakout ? 'OBSERVED' : 'NOT_OBSERVED',
      hasBreakout ? 'رُصد إغلاق متجاوز لمستوى مرجعي موثق.' : 'لم يتحقق اختراق مغلق لمستوى مرجعي موثق.',
      breakoutRecords.filter((b) => b.confirmation_status !== 'NO_BREAKOUT').map((b) => `${b.level_id}: ${b.confirmation_status}`),
      'قد يتحول الاختراق إلى اختراق فاشل إذا لم يصمد في الشموع اللاحقة.',
      hasFailedBreakout ? ['تم رصد محاولات اختراق فاشلة في نفس السلسلة'] : [],
      ['عودة الإغلاق إلى داخل النطاق المرجعي.']
    ),
    makeItem(
      'FAILED_BREAKOUT',
      hasFailedBreakout ? 'OBSERVED' : 'NOT_OBSERVED',
      hasFailedBreakout ? 'رُصد اختراق فاشل بالعودة والإغلاق داخل المستوى المرجعي.' : 'لم يُسجل اختراق فاشل نشط.',
      breakoutRecords.filter((b) => b.confirmation_status === 'FAILED_BREAKOUT').map((b) => b.continuation_evidence),
      'العودة السريعة قد تنتج عن اتساع سبريد وقت الأخبار وليس مصيدة مقصودة.',
      [],
      ['إغلاق جديد مستقر خارج المستوى المرجعي.']
    ),
    makeItem(
      'RETEST',
      hasRetest ? 'OBSERVED' : 'NOT_OBSERVED',
      hasRetest ? 'رُصد اختبار لمستوى مخترق مع التفرقة بين الملامسة والتأكيد.' : 'لا توجد حالة إعادة اختبار نشطة.',
      breakoutRecords.filter((b) => b.retest_candidate || b.retest_confirmed).map((b) => b.continuation_evidence),
      'الملامسة البسيطة ليست إعادة اختبار مؤكدة ما لم يتبعها إغلاق استمراري.',
      breakoutRecords.some((b) => b.retest_candidate && !b.retest_confirmed) ? ['حالة إعادة اختبار مرشحة فقط دون إغلاق استمراري'] : [],
      ['كسر المستوى المعاد اختباره وإغلاق داخله.']
    ),
    makeItem(
      'IMPULSE',
      latestSeq?.state === 'IMPULSE' ? 'OBSERVED' : 'NOT_OBSERVED',
      latestSeq?.state === 'IMPULSE' ? 'موجة اندفاع نشطة مدعومة بـ 3+ شموع وإزاحة صافية.' : 'حالة الاندفاع غير نشطة حالياً.',
      latestSeq?.state === 'IMPULSE' ? latestSeq.supporting_evidence : [],
      'قد تسبق موجة الاندفاع تباطؤاً تصحيحياً مفاجئاً.',
      [],
      ['تصحيح يتجاوز 65% من إزاحة الاندفاع.']
    ),
    makeItem(
      'CORRECTION',
      latestSeq?.state === 'CORRECTION' ? 'OBSERVED' : 'NOT_OBSERVED',
      latestSeq?.state === 'CORRECTION' ? 'تراجع تصحيحي محدود النطاق بعد اندفاع.' : 'حالة التصحيح غير نشطة حالياً.',
      latestSeq?.state === 'CORRECTION' ? latestSeq.supporting_evidence : [],
      'قد يتحول التصحيح إلى انعكاس كامل إذا تسارع في الاتجاه المضاد.',
      [],
      ['تجاوز نقطة انطلاق الموجة السابقة.']
    ),
    makeItem(
      'COMPRESSION',
      latestSeq?.state === 'COMPRESSION' ? 'OBSERVED' : 'NOT_OBSERVED',
      latestSeq?.state === 'COMPRESSION' ? 'انضغاط نطاق التذبذب السعري مقارنة بالمتوسط.' : 'لا يوجد انضغاط سعري حالياً.',
      latestSeq?.state === 'COMPRESSION' ? latestSeq.supporting_evidence : [],
      'الانضغاط قد ينتج عن انخفاض السيولة الجلسية ولا يضمن اتجاه الكسر.',
      [],
      ['توسع النطاق لأكثر من 1.35x من المتوسط.']
    ),
    makeItem(
      'EXPANSION',
      latestSeq?.state === 'EXPANSION' || (lastM.atr_normalized_range ?? 0) >= 1.45 ? 'OBSERVED' : 'NOT_OBSERVED',
      (lastM.atr_normalized_range ?? 0) >= 1.45
        ? `توسع سعري قياسي في الشمعة الأخيرة (${lastM.atr_normalized_range}x ATR).`
        : 'لا يوجد توسع نطاق قياسي حالياً.',
      [`ATR_Norm=${lastM.atr_normalized_range ?? 'N/A'}`],
      'التوسع الحاد قد يمثل ذروة استنفاد أو ضجيجاً خبَرياً لا استمرارية.',
      [],
      ['انكماش لاحق مصحوب برفض سعري معاكس.']
    ),
    makeItem(
      'DECELERATION',
      latestSeq?.state === 'DECELERATION' ? 'OBSERVED' : 'NOT_OBSERVED',
      latestSeq?.state === 'DECELERATION' ? 'تباطؤ تدريجي في أطوال الأجسام المتتالية.' : 'لا يُرصد تباطؤ متدرج حالياً.',
      latestSeq?.state === 'DECELERATION' ? latestSeq.supporting_evidence : [],
      'التباطؤ المؤقت قد يسبق دفعة ثانية بدلاً من الانعكاس.',
      [],
      ['جسم جديد يتجاوز أكبر جسم في النافذة.']
    ),
  ];

  return items;
}

/**
 * Module 10: Breakout & Retest Evidence Engine
 * Uses ONLY verified reference levels supplied externally or from verified series prior range.
 * Never invents competing structural levels. Touch alone = RETEST_CANDIDATE (never CONFIRMED).
 */
export function evaluateBreakoutAndRetest(
  candles: Candle[],
  measurements: CandleMeasurement[],
  verifiedLevels: ReferenceLevelInput[],
  options?: { timeframe?: string; evaluationTimeMs?: number }
): BreakoutRetestRecord[] {
  if (candles.length < 10) return [];

  const latestAtr = measurements[measurements.length - 1]?.atr_14 ?? 4.0;
  const dedupTol = Math.max(0.01, latestAtr * 0.1);
  const startScan = Math.max(5, Math.floor(candles.length * 0.5));
  const evalIso =
    options?.evaluationTimeMs !== undefined && Number.isFinite(options.evaluationTimeMs)
      ? new Date(options.evaluationTimeMs).toISOString()
      : candles[candles.length - 1].availability_time;
  const tfFilter = options?.timeframe || candles[0].timeframe;

  // Pull verified EMP-001 swings if no explicit levels passed (strictly filtered by timeframe & causality!)
  let levelsToUse = verifiedLevels.filter((l) => l.verified && Number.isFinite(l.price));
  if (levelsToUse.length === 0) {
    const emp1Swings = db
      .prepare(
        `SELECT swing_id, direction, price FROM emp001_swings
         WHERE state = 'CONFIRMED' AND timeframe = ? AND availability_time <= ?
         ORDER BY availability_time DESC LIMIT 8`
      )
      .all(tfFilter, evalIso) as Array<{ swing_id: string; direction: string; price: number }>;
    if (emp1Swings.length > 0) {
      const deduped: typeof emp1Swings = [];
      for (const s of emp1Swings) {
        const p = Number(s.price);
        if (!Number.isFinite(p)) continue;
        if (!deduped.some((existing) => Math.abs(Number(existing.price) - p) <= dedupTol)) {
          deduped.push(s);
        }
        if (deduped.length >= 4) break;
      }
      levelsToUse = deduped.map((s) => ({
        level_id: s.swing_id,
        source_module: 'EMP-001',
        level_type: s.direction.toUpperCase().includes('HIGH') ? 'RESISTANCE' : 'SUPPORT',
        price: Number(s.price),
        verified: true,
      }));
    } else {
      // Strictly non-overlapping prior window [0 .. startScan) so breakout scan NEVER inspects its own range bars!
      const priorWindow = candles.slice(0, startScan);
      const rHigh = Math.max(...priorWindow.map((c) => c.high));
      const rLow = Math.min(...priorWindow.map((c) => c.low));
      levelsToUse = [
        { level_id: 'REF-RANGE-HIGH', source_module: 'VERIFIED_SERIES_RANGE', level_type: 'RANGE_HIGH', price: rHigh, verified: true },
        { level_id: 'REF-RANGE-LOW', source_module: 'VERIFIED_SERIES_RANGE', level_type: 'RANGE_LOW', price: rLow, verified: true },
      ];
    }
  }

  const tol = latestAtr * 0.25;
  const records: BreakoutRetestRecord[] = [];

  for (const lvl of levelsToUse) {
    const isUpper = lvl.level_type === 'RESISTANCE' || lvl.level_type === 'RANGE_HIGH';
    let attempt = false;
    let closeBeyond = false;
    let failedBreakout = false;
    let returnInside = false;
    let retestCandidate = false;
    let retestConfirmed = false;
    let breakoutBarIdx = -1;
    let breakoutClose = 0;
    const touchedIds: string[] = [];

    for (let i = startScan; i < candles.length; i++) {
      const c = candles[i];
      if (c.completeness_status !== 'COMPLETE') continue;

      if (breakoutBarIdx < 0) {
        if ((isUpper && c.high > lvl.price) || (!isUpper && c.low < lvl.price)) {
          attempt = true;
          touchedIds.push(c.candle_id);
        }
        if ((isUpper && c.close > lvl.price) || (!isUpper && c.close < lvl.price)) {
          closeBeyond = true;
          breakoutBarIdx = i;
          breakoutClose = c.close;
        }
      } else {
        // Post-breakout tracking strictly causal
        if ((isUpper && c.close < lvl.price) || (!isUpper && c.close > lvl.price)) {
          returnInside = true;
          failedBreakout = true;
          touchedIds.push(c.candle_id);
          break;
        }
        // Confirmed continuation close BEYOND breakout close AFTER a prior retest touch
        if (
          retestCandidate &&
          ((isUpper && c.close > breakoutClose) || (!isUpper && c.close < breakoutClose))
        ) {
          retestConfirmed = true;
          touchedIds.push(c.candle_id);
          break;
        }
        // Simple touch of level zone -> RETEST_CANDIDATE
        const touchedZone = isUpper
          ? c.low <= lvl.price + tol && c.low >= lvl.price - tol && c.close >= lvl.price
          : c.high >= lvl.price - tol && c.high <= lvl.price + tol && c.close <= lvl.price;
        if (touchedZone) {
          retestCandidate = true;
          touchedIds.push(c.candle_id);
        }
      }
    }

    let status: BreakoutRetestRecord['confirmation_status'] = 'NO_BREAKOUT';
    if (failedBreakout) status = 'FAILED_BREAKOUT';
    else if (retestConfirmed) status = 'RETEST_CONFIRMED';
    else if (retestCandidate) status = 'RETEST_CANDIDATE';
    else if (closeBeyond) status = 'CONFIRMED_BREAKOUT';

    records.push({
      level_id: lvl.level_id,
      source_module: lvl.source_module,
      reference_level: lvl.price,
      level_type: lvl.level_type,
      breakout_attempt: attempt,
      close_beyond_level: closeBeyond,
      confirmation_status: status,
      return_inside_range: returnInside,
      retest_candidate: retestCandidate,
      retest_confirmed: retestConfirmed,
      continuation_evidence:
        status === 'RETEST_CONFIRMED'
          ? `اختراق مستوى ${lvl.price}، ثم إعادة اختبار عنده، ثم إغلاق استمراري متجاوز لإغلاق الاختراق (${breakoutClose}).`
          : status === 'RETEST_CANDIDATE'
            ? `ملامسة منطقة المستوى ${lvl.price} فقط دون إغلاق استمراري لاحق — تُعد مرشحة وليست مؤكدة.`
            : status === 'FAILED_BREAKOUT'
              ? `إغلاق فوق/تحت ${lvl.price} أعقبه عودة وإغلاق داخل النطاق المرجعي.`
              : status === 'CONFIRMED_BREAKOUT'
                ? `إغلاق متجاوز للمستوى ${lvl.price} دون إعادة اختبار بعد.`
                : `لم يُسجل كسر مغلق للمستوى ${lvl.price}.`,
      candle_ids: Array.from(new Set(touchedIds)),
      limitations: 'محدود بمستويات مرجعية معتمدة من النظام أو نطاق السلسلة الموثق.',
    });
  }

  return records;
}

/**
 * Modules 11 & 12: Context and Point-in-Time Multi-Timeframe Synchronization (H4 -> H1 -> M15)
 * Analyzes each timeframe independently, blocks future/incomplete bars, and NEVER forces agreement.
 */
export function synchronizeMultiTimeframeContext(
  seriesIds: { m15SeriesId?: string; h1SeriesId?: string; h4SeriesId?: string },
  evaluationTimeIso?: string
): MtfSyncReport {
  const evalIso = evaluationTimeIso || new Date().toISOString();
  const evalMs = Date.parse(evalIso);

  const evalSingleTf = (seriesId: string | undefined, tf: 'M15' | 'H1' | 'H4') => {
    if (!seriesId) {
      return {
        available: false,
        series_id: null,
        sequence_state: 'UNAVAILABLE',
        bias: 'UNKNOWN' as Emp002Direction,
        excluded_future: 0,
        excluded_incomplete: 0,
        last_close_time: null,
      };
    }
    const loaded = getSeriesCandlesFromDb(seriesId, { maxEvaluationTimeMs: evalMs, includeIncomplete: false });
    if (!loaded.series || loaded.candles.length < 3) {
      return {
        available: false,
        series_id: seriesId,
        sequence_state: 'INSUFFICIENT_CANDLES',
        bias: 'UNKNOWN' as Emp002Direction,
        excluded_future: loaded.excludedFutureCount,
        excluded_incomplete: loaded.excludedIncompleteCount,
        last_close_time: loaded.candles[loaded.candles.length - 1]?.close_time ?? null,
      };
    }
    const meas = computeCandleMeasurements(loaded.candles);
    const seqs = evaluateSequenceStateHistory(seriesId, tf, loaded.candles, meas);
    const latestSeq = seqs[seqs.length - 1];
    const recentNet = loaded.candles[loaded.candles.length - 1].close - loaded.candles[Math.max(0, loaded.candles.length - 5)].open;
    let bias: Emp002Direction = 'NEUTRAL';
    const directionalStates = new Set(['IMPULSE', 'EXPANSION', 'ACCELERATION', 'DECELERATION', 'CORRECTION']);
    if (latestSeq.state === 'BULLISH') bias = 'BULLISH';
    else if (latestSeq.state === 'BEARISH') bias = 'BEARISH';
    else if (directionalStates.has(latestSeq.state)) {
      if (recentNet > 0) bias = 'BULLISH';
      else if (recentNet < 0) bias = 'BEARISH';
    } else if (latestSeq.state === 'UNKNOWN' || latestSeq.state === 'INITIALIZING') {
      bias = 'UNKNOWN';
    }

    return {
      available: true,
      series_id: seriesId,
      sequence_state: latestSeq.state,
      bias,
      excluded_future: loaded.excludedFutureCount,
      excluded_incomplete: loaded.excludedIncompleteCount,
      last_close_time: loaded.candles[loaded.candles.length - 1].close_time,
    };
  };

  const h4 = evalSingleTf(seriesIds.h4SeriesId, 'H4');
  const h1 = evalSingleTf(seriesIds.h1SeriesId, 'H1');
  const m15 = evalSingleTf(seriesIds.m15SeriesId, 'M15');

  const isDir = (b: Emp002Direction) => b === 'BULLISH' || b === 'BEARISH';
  const conflicts: string[] = [];
  if (h4.available && m15.available && isDir(h4.bias) && isDir(m15.bias) && h4.bias !== m15.bias) {
    conflicts.push(`تعارض مباشر بين السياق الأعلى H4 (${h4.bias}) والإطار الأساسي M15 (${m15.bias}).`);
  }
  if (h1.available && m15.available && isDir(h1.bias) && isDir(m15.bias) && h1.bias !== m15.bias) {
    conflicts.push(`تعارض بين الإطار الوسيط H1 (${h1.bias}) والإطار الأساسي M15 (${m15.bias}).`);
  }
  if (h4.available && h1.available && isDir(h4.bias) && isDir(h1.bias) && h4.bias !== h1.bias) {
    conflicts.push(`تعارض بين H4 (${h4.bias}) وH1 (${h1.bias}).`);
  }

  let alignmentStatus: MtfSyncReport['alignment_status'] = 'INSUFFICIENT_HIGHER_TF';
  const hasDirHigher = (h4.available && isDir(h4.bias)) || (h1.available && isDir(h1.bias));
  if (!h4.available && !h1.available) {
    alignmentStatus = 'INSUFFICIENT_HIGHER_TF';
  } else if (conflicts.length > 0 && h4.available && m15.available && isDir(h4.bias) && isDir(m15.bias) && h4.bias !== m15.bias) {
    alignmentStatus = 'CONFLICT';
  } else if (conflicts.length > 0) {
    alignmentStatus = 'PARTIAL_CONFLICT';
  } else if (hasDirHigher && m15.available && isDir(m15.bias)) {
    alignmentStatus = 'ALIGNED';
  } else {
    alignmentStatus = 'INSUFFICIENT_HIGHER_TF';
  }

  return {
    evaluation_time: evalIso,
    h4_context: h4,
    h1_context: h1,
    m15_primary: m15,
    alignment_status: alignmentStatus,
    conflicts_preserved: conflicts,
    forced_agreement: false,
  };
}
