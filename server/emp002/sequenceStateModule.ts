import type {
  Candle,
  CandleMeasurement,
  Emp002SequenceStateName,
  Emp002Timeframe,
  SequenceState,
} from './types.ts';

const STATE_VERSION = 'SEQ-FSM-2.0.0';

/**
 * Module 5: Deterministic 14-State Candle Sequence Intelligence Machine
 * Evaluates consecutive closed candle measurements cleanly over a causal rolling window.
 */
export function evaluateSequenceStateHistory(
  seriesId: string,
  timeframe: Emp002Timeframe,
  candles: Candle[],
  measurements: CandleMeasurement[]
): SequenceState[] {
  const closedIndices: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].completeness_status === 'COMPLETE' && measurements[i].quality_state !== 'INVALID_OHLC') {
      closedIndices.push(i);
    }
  }

  if (closedIndices.length === 0) {
    return [
      {
        sequence_id: `E2SEQ-${seriesId}-EMPTY`,
        series_id: seriesId,
        timeframe,
        state: 'UNKNOWN',
        previous_state: null,
        transition_timestamp: new Date().toISOString(),
        start_candle_id: 'NONE',
        end_candle_id: 'NONE',
        measurement_window: 0,
        entry_rules: ['No completed valid candles available'],
        exit_rules: ['Requires >= 4 valid closed candles'],
        persistence_rules: ['Hold UNKNOWN until valid closed bars arrive'],
        min_evidence_required: 4,
        invalidation_rules: ['Valid series ingestion clears UNKNOWN'],
        supporting_evidence: [],
        contradictory_evidence: ['Missing valid closed candles'],
        state_version: STATE_VERSION,
        created_at: new Date().toISOString(),
      },
    ];
  }

  const transitions: SequenceState[] = [];
  let prevState: Emp002SequenceStateName | null = null;
  const window = 4;
  const nowIso = new Date().toISOString();

  for (let pos = 0; pos < closedIndices.length; pos++) {
    const idx = closedIndices[pos];
    const m = measurements[idx];
    const winStart = Math.max(0, pos - window + 1);
    const slice = closedIndices.slice(winStart, pos + 1).map((k) => measurements[k]);
    const sliceCandles = closedIndices.slice(winStart, pos + 1).map((k) => candles[k]);

    let nextState: Emp002SequenceStateName = 'INITIALIZING';
    const entryRules: string[] = [];
    const exitRules: string[] = [];
    const persistenceRules: string[] = [];
    const invalidationRules: string[] = [];
    const supporting: string[] = [];
    const contradictory: string[] = [];

    if (slice.length < 3) {
      nextState = 'INITIALIZING';
      entryRules.push('عدد الشموع المغلقة المتاحة أقل من نافذة التقييم الدنيا (3 شموع).');
      exitRules.push('يتم الانتقال تلقائياً عند توفر 3–4 شموع متتالية صالحة.');
      persistenceRules.push('يبقى INITIALIZING طوال مرحلة الإحماء الأولى.');
      invalidationRules.push('لا يوجد إبطال قبل اكتمال نافذة الإحماء.');
      supporting.push(`تم رصد ${slice.length} شمعة صالحة فقط حتى الآن.`);
    } else {
      const bullCount = slice.filter((x) => x.candle_direction === 'BULLISH').length;
      const bearCount = slice.filter((x) => x.candle_direction === 'BEARISH').length;
      const zeroCount = slice.filter((x) => x.quality_state === 'ZERO_RANGE').length;
      const netMove = sliceCandles[sliceCandles.length - 1].close - sliceCandles[0].open;

      const avgRelRange =
        slice.reduce((acc, x) => acc + (x.relative_range ?? 1), 0) / slice.length;
      const latestAtrRange = m.atr_normalized_range ?? m.relative_range ?? 1;
      const bodies = slice.map((x) => x.abs_body ?? 0);
      const isAccelerating =
        bodies.length >= 3 &&
        bodies[bodies.length - 1] > bodies[bodies.length - 2] * 1.15 &&
        bodies[bodies.length - 2] > bodies[bodies.length - 3] * 1.05;
      const isDecelerating =
        bodies.length >= 3 &&
        bodies[bodies.length - 1] < bodies[bodies.length - 2] * 0.8 &&
        bodies[bodies.length - 2] < bodies[bodies.length - 3];

      // Alternating direction count
      let flips = 0;
      for (let j = 1; j < slice.length; j++) {
        if (slice[j].candle_direction !== slice[j - 1].candle_direction) flips++;
      }

      // Check failed continuation: prior impulse/directional run snapped back sharply against net direction
      const prevM = slice[slice.length - 2];
      const prevC = sliceCandles[sliceCandles.length - 2];
      const lastC = sliceCandles[sliceCandles.length - 1];
      const failedContBull =
        prevM.candle_direction === 'BULLISH' &&
        (prevM.body_ratio ?? 0) >= 0.55 &&
        m.candle_direction === 'BEARISH' &&
        lastC.close < prevC.open;
      const failedContBear =
        prevM.candle_direction === 'BEARISH' &&
        (prevM.body_ratio ?? 0) >= 0.55 &&
        m.candle_direction === 'BULLISH' &&
        lastC.close > prevC.open;

      // Exhaustion candidate: large expansion bar with long adverse rejection wick after trend
      const exhaustion =
        (prevState === 'IMPULSE' || prevState === 'ACCELERATION' || prevState === 'EXPANSION' || prevState === 'BULLISH' || prevState === 'BEARISH') &&
        ((m.upper_wick_ratio !== null && m.upper_wick_ratio >= 0.48 && netMove > 0) ||
          (m.lower_wick_ratio !== null && m.lower_wick_ratio >= 0.48 && netMove < 0)) &&
        (m.relative_range ?? 1) >= 1.1;

      if (zeroCount >= 2) {
        nextState = 'AMBIGUOUS';
        entryRules.push(`رصد ${zeroCount} شموع بنطاق صفري داخل النافذة.`);
        exitRules.push('استعادة نطاق فعلي أعلى من صفر.');
        persistenceRules.push('لا تُصدر إشارة اتجاهية أثناء غموض التسعير.');
        invalidationRules.push('تغير التسعير بمدى موجب لشمعتين متتاليتين.');
        contradictory.push('النطاق الصفري المتكرر يمنع قراءة الزخم.');
      } else if (failedContBull || failedContBear) {
        nextState = 'FAILED_CONTINUATION';
        entryRules.push('ابتلاع عكسي كامل لجسم الشمعة الاندفاعية السابقة مع إغلاق خارج افتتاحها.');
        exitRules.push('استقرار الإغلاقات لشمعتين في الاتجاه الجديد أو العودة لـ ALTERNATING.');
        persistenceRules.push('إشارة تحذيرية تستمر لشمعة إلى 3 شموع.');
        invalidationRules.push('استعادة الإغلاق فوق/تحت قمة أو قاع الشمعة الفاشلة.');
        supporting.push(`انعكاس إغلاق الشمعة الأخيرة (${lastC.close}) ضد اندفاع الشمعة السابقة.`);
        contradictory.push('يتطلب تأكيداً هيكلياً لاحقاً قبل اعتباره انعكاساً دائماً.');
      } else if (exhaustion) {
        nextState = 'EXHAUSTION_CANDIDATE';
        entryRules.push('ذيل رفض كبير (>=48% من النطاق) بعد حركة ممتدة وتوسع مدى >= 1.1x.');
        exitRules.push('تحول إلى CORRECTION أو فشل القراءة عند اختراق طرف الذيل.');
        persistenceRules.push('تبقى الحالة CANDIDATE حتى إغلاق الشمعة التالية.');
        invalidationRules.push('إغلاق الشمعة التالية متجاوزاً طرف ذيل الرفض.');
        supporting.push(`نسبة ذيل رفض عالية في نهاية تسلسل ممتد (CLV=${m.clv}).`);
        contradictory.push('الرفض من شمعة واحدة قد يكون تصفية مؤقتة وليس انعكاساً.');
      } else if (latestAtrRange >= 1.45 && (m.body_ratio ?? 0) >= 0.55) {
        nextState = 'EXPANSION';
        entryRules.push(`نطاق الشمعة >= 1.45x ATR (القيمة=${latestAtrRange}) مع جسم >= 55%.`);
        exitRules.push('عودة النطاق للمتوسط أو تحول إلى IMPULSE / DECELERATION.');
        persistenceRules.push('تستمر طالما النطاق التراكمي أعلى من المتوسط.');
        invalidationRules.push('تقلص النطاق المباشر < 0.7x من المتوسط.');
        supporting.push(`توسع سعري قياسي (ATR_Norm=${latestAtrRange}, BodyRatio=${m.body_ratio}).`);
      } else if (avgRelRange <= 0.72 && Math.abs(netMove) < (m.atr_14 ?? 5) * 0.9) {
        nextState = 'COMPRESSION';
        entryRules.push(`متوسط المدى النسبي <= 0.72 (${avgRelRange.toFixed(2)}) مع تذبذب محصور.`);
        exitRules.push('شمعة توسع يتجاوز مداها 1.35x من المتوسط.');
        persistenceRules.push('يستمر التضييق حتى حدوث كسر موثق.');
        invalidationRules.push('اختراق النطاق مع إغلاق خارج حدود التضييق.');
        supporting.push(`انضغاط سعري ملحوظ عبر ${slice.length} شموع.`);
      } else if (isAccelerating && (bullCount >= 3 || bearCount >= 3)) {
        nextState = 'ACCELERATION';
        entryRules.push('تزايد متتابع في أحجام الأجسام مع توافق اتجاهي >= 3 شموع.');
        exitRules.push('تباطؤ الجسم بأكثر من 20% أو ظهور ذيل معارض قوي.');
        persistenceRules.push('تستمر مع تصاعد الأجسام.');
        invalidationRules.push('انكماش الجسم أو إغلاق عكسي.');
        supporting.push(`تسارع الأجسام: [${bodies.map((b) => b.toFixed(2)).join(' -> ')}].`);
      } else if (isDecelerating && Math.abs(netMove) > 0) {
        nextState = 'DECELERATION';
        entryRules.push('تناقص متتالٍ في أطوال الأجسام مع بقاء الاتجاه الصافي.');
        exitRules.push('تسارع جديد أو دخول مرحلة CORRECTION.');
        persistenceRules.push('تتوقف عند ظهور شمعة توسيع واضحة.');
        invalidationRules.push('جسم جديد يتجاوز أكبر جسم في النافذة.');
        supporting.push(`تباطؤ الزخم: [${bodies.map((b) => b.toFixed(2)).join(' -> ')}].`);
        contradictory.push('الاتجاه الصافي ما زال قائماً رغم التباطؤ.');
      } else if ((bullCount >= 3 && (m.body_ratio ?? 0) >= 0.5 && netMove > 0) || (bearCount >= 3 && (m.body_ratio ?? 0) >= 0.5 && netMove < 0)) {
        nextState = 'IMPULSE';
        entryRules.push('3+ شموع متوافقة الاتجاه مع جسم صلب >= 50% وإزاحة سعرية صافية.');
        exitRules.push('ظهور CORRECTION أو DECELERATION.');
        persistenceRules.push('يحفظ الاتجاه الاندفاعي حتى تراجع السعر.');
        invalidationRules.push('إغلاق يعكس أكثر من 65% من موجة الاندفاع.');
        supporting.push(`موجة اندفاع (${bullCount} صاعد / ${bearCount} هابط، صافي=${netMove.toFixed(2)}).`);
      } else if ((prevState === 'IMPULSE' || prevState === 'EXPANSION' || prevState === 'ACCELERATION') && flips >= 1 && Math.abs(netMove) < (m.atr_14 ?? 4) * 0.6) {
        nextState = 'CORRECTION';
        entryRules.push('تراجع محدود في الزخم والنطاق بعد موجة IMPULSE/EXPANSION/ACCELERATION سابقة.');
        exitRules.push('استئناف اندفاع جديد أو تحول إلى ALTERNATING.');
        persistenceRules.push('تصحيح طبيعي ما دام داخل نطاق الموجة السابقة.');
        invalidationRules.push('توسع عكسي يتجاوز بداية الموجة الاندفاعية.');
        supporting.push('تراجع منضبط بعد موجة اندفاع.');
      } else if (flips >= 2 && bullCount === bearCount) {
        nextState = 'ALTERNATING';
        entryRules.push(`تناوب إغلاقات متكرر (flips=${flips}) وتوازن صاعد/هابط.`);
        exitRules.push('هيمنة اتجاهية >= 3 من 4 شموع.');
        persistenceRules.push('تشير إلى غياب السيطرة الاتجاهية الواضحة.');
        invalidationRules.push('انكسار التناوب بثلاث شموع متتالية في اتجاه واحد.');
        contradictory.push('الصراع المتساوي يرفع احتمالية الإشارات الكاذبة.');
      } else if (bullCount >= 3 && netMove > 0) {
        nextState = 'BULLISH';
        entryRules.push(`أغلبية إغلاقات صاعدة (${bullCount}/${slice.length}) وإزاحة موجبة.`);
        exitRules.push('فقدان الأغلبية الصاعدة أو ظهور FAILED_CONTINUATION.');
        persistenceRules.push('يتطلب بقاء عدد الإغلاقات الصاعدة متفوقاً.');
        invalidationRules.push('إغلاق هابط أدنى قاع النافذة.');
        supporting.push(`إزاحة صاعدة صافية = +${netMove.toFixed(2)}.`);
      } else if (bearCount >= 3 && netMove < 0) {
        nextState = 'BEARISH';
        entryRules.push(`أغلبية إغلاقات هابطة (${bearCount}/${slice.length}) وإزاحة سالبة.`);
        exitRules.push('فقدان الأغلبية الهابطة أو ظهور FAILED_CONTINUATION.');
        persistenceRules.push('يتطلب بقاء عدد الإغلاقات الهابطة متفوقاً.');
        invalidationRules.push('إغلاق صاعد أعلى قمة النافذة.');
        supporting.push(`إزاحة هابطة صافية = ${netMove.toFixed(2)}.`);
      } else {
        nextState = 'AMBIGUOUS';
        entryRules.push('تضارب إشارات الأجسام والاتجاه دون استيفاء قاعدة حالة متفوقة.');
        exitRules.push('تشكّل هيمنة أو تضييق/توسع محدد.');
        persistenceRules.push('حالة حيادية تحمي من التصنيف القسري.');
        invalidationRules.push('تحقق شرط إحدى الحالات الصريحة.');
        contradictory.push(`توزع متقارب (${bullCount} صاعد مقابل ${bearCount} هابط).`);
      }
    }

    if (nextState !== prevState || pos === closedIndices.length - 1) {
      transitions.push({
        sequence_id: `E2SEQ-${seriesId}-${idx}`,
        series_id: seriesId,
        timeframe,
        state: nextState,
        previous_state: prevState,
        transition_timestamp: candles[idx].close_time,
        start_candle_id: sliceCandles[0].candle_id,
        end_candle_id: candles[idx].candle_id,
        measurement_window: slice.length,
        entry_rules: entryRules,
        exit_rules: exitRules,
        persistence_rules: persistenceRules,
        min_evidence_required: 3,
        invalidation_rules: invalidationRules,
        supporting_evidence: supporting,
        contradictory_evidence: contradictory,
        state_version: STATE_VERSION,
        created_at: nowIso,
      });
    }
    prevState = nextState;
  }

  return transitions;
}
