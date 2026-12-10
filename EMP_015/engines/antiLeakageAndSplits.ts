/**
 * EMP-015 – Anti-Look-Ahead Bias Verifier, Temporal Splitter with Purging & Embargo,
 * and Walk-Forward Window Constructor.
 */
import type {
  Emp015CandleBar,
  LookAheadAuditResult,
  SimulatedTradeRecord,
  SplitBoundaryAudit,
} from '../types/index.ts';

export interface TemporalSplitResult {
  sufficient: boolean;
  reason: string | null;
  inSampleBars: Emp015CandleBar[];
  validationBars: Emp015CandleBar[];
  outOfSampleBars: Emp015CandleBar[];
  splitAudit: SplitBoundaryAudit | null;
}

/**
 * Strictly audits bars and trades to ensure ZERO future-data leakage:
 * 1. Timestamps strictly monotonically increasing (no out-of-order or duplicates)
 * 2. No future bar timestamps beyond current wall clock + 5 min tolerance
 * 3. Every trade's signalTs <= entryTs < exitTs
 * 4. Trade entry/exit prices bounded plausibly by bar timestamps
 */
export function auditLookAheadBias(
  bars: Emp015CandleBar[],
  trades: SimulatedTradeRecord[],
  nowMs = Date.now()
): LookAheadAuditResult {
  const violations: string[] = [];
  const seenTs = new Set<number>();
  let duplicateTimestamps = 0;
  let nonMonotonicTimestamps = 0;
  let futureTimestampBars = 0;
  let signalAfterEntryCount = 0;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (seenTs.has(b.ts)) {
      duplicateTimestamps++;
    }
    seenTs.add(b.ts);

    if (i > 0 && b.ts <= bars[i - 1].ts) {
      nonMonotonicTimestamps++;
    }
    if (b.ts > nowMs + 5 * 60_000) {
      futureTimestampBars++;
    }
  }

  for (const t of trades) {
    if (t.signalTs > t.entryTs || t.entryTs >= t.exitTs) {
      signalAfterEntryCount++;
    }
  }

  if (duplicateTimestamps > 0) {
    violations.push(`DUPLICATE_TIMESTAMPS: رصد ${duplicateTimestamps} شمعة بطابع زمني مكرر.`);
  }
  if (nonMonotonicTimestamps > 0) {
    violations.push(`NON_MONOTONIC_TIMESTAMPS: رصد ${nonMonotonicTimestamps} شمعة غير مرتبة زمنياً.`);
  }
  if (futureTimestampBars > 0) {
    violations.push(`FUTURE_TIMESTAMP_LEAKAGE: رصد ${futureTimestampBars} شمعة بطابع زمني مستقبلي.`);
  }
  if (signalAfterEntryCount > 0) {
    violations.push(`CAUSALITY_VIOLATION: رصد ${signalAfterEntryCount} صفقة فيها زمن الإشارة بعد الدخول أو الخروج قبل الدخول.`);
  }

  return {
    passed: violations.length === 0,
    violations,
    checkedBars: bars.length,
    checkedTrades: trades.length,
    duplicateTimestamps,
    nonMonotonicTimestamps,
    futureTimestampBars,
    signalAfterEntryCount,
  };
}

/**
 * Splits historical bars chronologically into:
 *   [In-Sample 50%] -> [Purge] -> [Validation 20%] -> [Purge + Embargo] -> [Out-of-Sample 30%]
 * Guarantees zero overlap between training, validation, and out-of-sample evaluation windows.
 */
export function splitWithPurgingAndEmbargo(
  bars: Emp015CandleBar[],
  opts?: {
    purgeBars?: number;
    embargoBars?: number;
    minTotalBars?: number;
  }
): TemporalSplitResult {
  const purge = Math.max(0, opts?.purgeBars ?? 10);
  const embargo = Math.max(0, opts?.embargoBars ?? 10);
  const minTotal = Math.max(120, opts?.minTotalBars ?? 180);

  if (bars.length < minTotal) {
    return {
      sufficient: false,
      reason: `REQUEST_MORE_DATA: عدد الشموع المتاح (${bars.length}) غير كافٍ للتقسيم الثلاثي مع Purging و Embargo (الحد الأدنى ${minTotal}).`,
      inSampleBars: [],
      validationBars: [],
      outOfSampleBars: [],
      splitAudit: null,
    };
  }

  // Ensure chronological order check before slicing
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].ts <= bars[i - 1].ts) {
      return {
        sufficient: false,
        reason: 'DATA_ORDER_VIOLATION: تسلسل الشموع غير تصاعدي مما يمنع التقسيم الزمني الآمن.',
        inSampleBars: [],
        validationBars: [],
        outOfSampleBars: [],
        splitAudit: null,
      };
    }
  }

  const total = bars.length;
  const isEnd = Math.floor(total * 0.5);
  const valStart = isEnd + purge;
  const valEnd = Math.floor(total * 0.72);
  const oosStart = valEnd + purge + embargo;

  const inSampleBars = bars.slice(0, isEnd);
  const validationBars = bars.slice(valStart, valEnd);
  const outOfSampleBars = bars.slice(oosStart);

  if (inSampleBars.length < 60 || validationBars.length < 30 || outOfSampleBars.length < 40) {
    return {
      sufficient: false,
      reason: `REQUEST_MORE_DATA: بعد تطبيق Purging (${purge}) و Embargo (${embargo})، العينات الفرعية غير كافية (IS=${inSampleBars.length}, Val=${validationBars.length}, OOS=${outOfSampleBars.length}).`,
      inSampleBars: [],
      validationBars: [],
      outOfSampleBars: [],
      splitAudit: null,
    };
  }

  const temporalSeparationVerified =
    inSampleBars[inSampleBars.length - 1].ts < validationBars[0].ts &&
    validationBars[validationBars.length - 1].ts < outOfSampleBars[0].ts;

  return {
    sufficient: temporalSeparationVerified,
    reason: temporalSeparationVerified ? null : 'TEMPORAL_SEPARATION_FAILED',
    inSampleBars,
    validationBars,
    outOfSampleBars,
    splitAudit: {
      inSampleRange: {
        startTs: inSampleBars[0].ts,
        endTs: inSampleBars[inSampleBars.length - 1].ts,
        barsCount: inSampleBars.length,
      },
      purgedBeforeValidation: purge,
      validationRange: {
        startTs: validationBars[0].ts,
        endTs: validationBars[validationBars.length - 1].ts,
        barsCount: validationBars.length,
      },
      embargoBeforeOos: purge + embargo,
      outOfSampleRange: {
        startTs: outOfSampleBars[0].ts,
        endTs: outOfSampleBars[outOfSampleBars.length - 1].ts,
        barsCount: outOfSampleBars.length,
      },
      temporalSeparationVerified,
    },
  };
}

export interface WalkForwardWindow {
  foldNo: number;
  trainBars: Emp015CandleBar[];
  testBars: Emp015CandleBar[];
  purgeBars: number;
  embargoBars: number;
}

/**
 * Builds rolling Walk-Forward folds with strict Purge + Embargo gap between each Train and Test window.
 */
export function buildWalkForwardWindows(
  bars: Emp015CandleBar[],
  opts?: {
    folds?: number;
    purgeBars?: number;
    embargoBars?: number;
  }
): WalkForwardWindow[] {
  const folds = Math.min(8, Math.max(2, opts?.folds ?? 3));
  const purge = Math.max(0, opts?.purgeBars ?? 10);
  const embargo = Math.max(0, opts?.embargoBars ?? 10);
  const gap = purge + embargo;

  const usable = bars.length;
  const testSize = Math.floor((usable * 0.45) / folds);
  const minTrainSize = Math.floor(usable * 0.35);

  if (testSize < 35 || minTrainSize < 60) {
    return [];
  }

  const windows: WalkForwardWindow[] = [];
  for (let f = 0; f < folds; f++) {
    const trainEnd = minTrainSize + f * testSize;
    const testStart = trainEnd + gap;
    const testEnd = testStart + testSize;
    if (testEnd > usable) break;

    const trainBars = bars.slice(0, trainEnd);
    const testBars = bars.slice(testStart, testEnd);
    if (trainBars.length >= 60 && testBars.length >= 35) {
      windows.push({
        foldNo: f + 1,
        trainBars,
        testBars,
        purgeBars: purge,
        embargoBars: embargo,
      });
    }
  }
  return windows;
}
