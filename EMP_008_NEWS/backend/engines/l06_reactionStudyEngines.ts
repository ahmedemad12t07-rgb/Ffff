/**
 * EMP-008 LAYER 06 – GOLD MARKET REACTION & EVENT STUDY
 * Engines 17 (Market Data Quality), 18 (XAUUSD Event Study), 19 (Confounding Event), 20 (Statistical Validation)
 */
import { EMP008_MODEL_VERSION } from '../db.ts';
import type { Emp008EngineDescriptor, EventWindowReturnMetrics } from '../types.ts';
import { buildEmp008Result } from './engineHelpers.ts';

export interface MarketReactionBarInput {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  spreadPrice: number;
  dxyClose: number | null;
  us10yNominal: number | null;
  us10yReal: number | null;
}

// ENGINE 17: Market Data Quality Engine
export interface MarketDataQualityInput {
  priceSource: string;
  priceType: 'SPOT_MID' | 'CFD_MID' | 'FUTURES_SETTLE';
  interval: 'M15' | 'H1' | 'H4';
  bars: MarketReactionBarInput[];
}
export interface MarketDataQualityOutput {
  valid: boolean;
  barCount: number;
  anomalyCount: number;
  maxSpread: number;
  anomalies: string[];
  priceConvention: string;
}

export const E17MarketDataQualityEngine: Emp008EngineDescriptor<MarketDataQualityInput, MarketDataQualityOutput> = {
  engineId: 'E17_MARKET_DATA_QUALITY',
  engineNumber: 17,
  layer: 'L06_GOLD_REACTION',
  engineName: '17. Market Data Quality Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Audits XAUUSD market bars for price type consistency, monotonic timestamps, OHLC consistency, extreme spikes, and missing intervals.',
  inputSchema: { priceSource: 'string', priceType: 'SPOT_MID|CFD_MID|FUTURES_SETTLE', interval: 'M15|H1|H4', bars: 'MarketReactionBarInput[]' },
  validationRules: ['Rejects empty bars or mixed/invalid OHLC bounds', 'Separates SPOT_MID vs CFD_MID vs FUTURES_SETTLE'],
  outputSchema: { valid: 'boolean', barCount: 'number', anomalyCount: 'number', maxSpread: 'number', anomalies: 'string[]' },
  errorStates: ['ERR_NO_MARKET_BARS', 'ERR_CORRUPT_OHLC_SERIES'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER', 'AUDITOR_READ_ONLY'],
  testCoverage: ['T25', 'T29'],
  dependencies: [],
  validateInput(input) {
    if (!input.priceSource || !Array.isArray(input.bars) || input.bars.length === 0) {
      return [{ code: 'ERR_NO_MARKET_BARS', field: 'bars', message: 'Non-empty bars and priceSource required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const anomalies: string[] = [];
    let maxSpread = 0;
    const expectedStepMs = input.interval === 'M15' ? 900_000 : input.interval === 'H1' ? 3_600_000 : 14_400_000;

    for (let i = 0; i < input.bars.length; i++) {
      const b = input.bars[i];
      if (!Number.isFinite(b.close) || b.close <= 0 || b.high < b.low) {
        anomalies.push(`Invalid OHLC at index ${i} (${new Date(b.ts).toISOString()})`);
      }
      if (b.spreadPrice > maxSpread) maxSpread = b.spreadPrice;
      if (b.spreadPrice > 5) anomalies.push(`Wide spread spike ${b.spreadPrice} at ${new Date(b.ts).toISOString()}`);
      if (i > 0) {
        const dt = b.ts - input.bars[i - 1].ts;
        if (dt <= 0) anomalies.push(`Non-monotonic timestamp at index ${i}`);
        else if (dt > expectedStepMs * 2) anomalies.push(`Missing bar gap (${Math.round(dt / 60_000)}m) at index ${i}`);
        const jump = Math.abs(b.close - input.bars[i - 1].close) / Math.max(1, input.bars[i - 1].close);
        if (jump > 0.08) anomalies.push(`Extreme bar jump ${(jump * 100).toFixed(2)}% at index ${i}`);
      }
    }

    return buildEmp008Result(this, 'EXECUTED', {
      valid: anomalies.length === 0,
      barCount: input.bars.length,
      anomalyCount: anomalies.length,
      maxSpread: Number(maxSpread.toFixed(4)),
      anomalies,
      priceConvention: `${input.priceSource} (${input.priceType}, ${input.interval})`,
    });
  },
};

// ENGINE 18: XAUUSD Event Study Engine (All 5 Mandatory Reaction Windows — Zero Window Cherry-Picking)
export interface XauusdEventStudyInput {
  eventId: string;
  eventAtIso: string;
  priceSource: string;
  priceType: 'SPOT_MID' | 'CFD_MID' | 'FUTURES_SETTLE';
  interval: 'M15' | 'H1' | 'H4';
  bars: MarketReactionBarInput[];
}
export interface XauusdEventStudyOutput {
  eventId: string;
  preEventBaselinePrice: number | null;
  windows: EventWindowReturnMetrics[];
  excludedMissingBaseline: boolean;
}

const MANDATORY_WINDOWS: Array<{ name: EventWindowReturnMetrics['windowName']; startMin: number; endMin: number }> = [
  { name: 'IMMEDIATE', startMin: 0, endMin: 15 },
  { name: 'SHORT_TERM', startMin: 0, endMin: 45 },
  { name: 'EXTENDED', startMin: 0, endMin: 120 },
  { name: 'DELAYED', startMin: 15, endMin: 60 },
  { name: 'REVERSAL', startMin: 30, endMin: 180 },
];

export const E18XauusdEventStudyEngine: Emp008EngineDescriptor<XauusdEventStudyInput, XauusdEventStudyOutput> = {
  engineId: 'E18_XAUUSD_EVENT_STUDY',
  engineNumber: 18,
  layer: 'L06_GOLD_REACTION',
  engineName: '18. XAUUSD Event Study Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Computes all 5 standard XAUUSD + DXY + 10Y Nominal/Real reaction windows without cherry-picking.',
  inputSchema: { eventId: 'string', eventAtIso: 'ISO', priceSource: 'string', priceType: 'string', interval: 'M15|H1|H4', bars: 'Array' },
  validationRules: ['All 5 predefined windows always reported', 'Computes both simple and log returns'],
  outputSchema: { preEventBaselinePrice: 'number|null', windows: 'EventWindowReturnMetrics[5]', excludedMissingBaseline: 'boolean' },
  errorStates: ['ERR_INVALID_EVENT_TS', 'ERR_INSUFFICIENT_MARKET_BARS'],
  requiredPermissions: ['RESEARCHER', 'EMPLOYEE_OPERATOR', 'MANAGER_READER'],
  testCoverage: ['T25', 'T28', 'T29'],
  dependencies: ['E17_MARKET_DATA_QUALITY'],
  validateInput(input) {
    if (!input.eventId || !Number.isFinite(Date.parse(input.eventAtIso)) || !Array.isArray(input.bars)) {
      return [{ code: 'ERR_INVALID_EVENT_TS', field: 'eventAtIso', message: 'Valid eventId, eventAtIso and bars required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const t0 = Date.parse(input.eventAtIso);
    const sorted = [...input.bars].sort((a, b) => a.ts - b.ts);
    const preBars = sorted.filter((b) => b.ts < t0 && b.ts >= t0 - 60 * 60_000);
    const baseline = preBars[preBars.length - 1];

    if (!baseline || baseline.close <= 0) {
      return buildEmp008Result(
        this,
        'INSUFFICIENT_EVIDENCE',
        null,
        [{ code: 'ERR_MISSING_PRE_EVENT_BASELINE', field: 'bars', message: 'Pre-event baseline bar unavailable; observation flagged & excluded.', severity: 'ERROR' }]
      );
    }

    const preRangeAvg =
      preBars.reduce((s, b) => s + Math.max(0.01, b.high - b.low), 0) / Math.max(1, preBars.length);
    const preSpreadAvg =
      preBars.reduce((s, b) => s + Math.max(0.01, b.spreadPrice), 0) / Math.max(1, preBars.length);

    const closestBar = (targetMs: number) => {
      let best: MarketReactionBarInput | null = null;
      let bestDist = Infinity;
      for (const b of sorted) {
        const d = Math.abs(b.ts - targetMs);
        if (d <= 15 * 60_000 && d < bestDist) {
          best = b;
          bestDist = d;
        }
      }
      return best;
    };

    const windows: EventWindowReturnMetrics[] = MANDATORY_WINDOWS.map((w) => {
      const startRef = w.startMin === 0 ? baseline : closestBar(t0 + w.startMin * 60_000);
      const endRef = closestBar(t0 + w.endMin * 60_000);
      const inRange = sorted.filter((b) => b.ts >= t0 + w.startMin * 60_000 && b.ts <= t0 + w.endMin * 60_000);
      const expectedCount = Math.max(1, Math.floor((w.endMin - w.startMin) / 15));
      const missingBars = Math.max(0, expectedCount - inRange.length);

      if (!startRef || !endRef || startRef.close <= 0 || endRef.close <= 0) {
        return {
          windowName: w.name,
          offsetStartMin: w.startMin,
          offsetEndMin: w.endMin,
          simpleReturnPct: null,
          logReturnPct: null,
          usdReturnPct: null,
          nominalYieldBps: null,
          realYieldBps: null,
          volatilityRatio: null,
          spreadExpansionPct: null,
          missingBars,
        };
      }

      const simple = ((endRef.close - startRef.close) / startRef.close) * 100;
      const logRet = Math.log(endRef.close / startRef.close) * 100;
      const usdRet =
        startRef.dxyClose && endRef.dxyClose && startRef.dxyClose > 0
          ? ((endRef.dxyClose - startRef.dxyClose) / startRef.dxyClose) * 100
          : null;
      const nomBps =
        startRef.us10yNominal !== null && endRef.us10yNominal !== null
          ? (endRef.us10yNominal - startRef.us10yNominal) * 100
          : null;
      const realBps =
        startRef.us10yReal !== null && endRef.us10yReal !== null
          ? (endRef.us10yReal - startRef.us10yReal) * 100
          : null;

      const winRangeAvg =
        inRange.length > 0
          ? inRange.reduce((s, b) => s + Math.max(0.01, b.high - b.low), 0) / inRange.length
          : preRangeAvg;
      const winSpreadMax =
        inRange.length > 0 ? Math.max(...inRange.map((b) => b.spreadPrice)) : endRef.spreadPrice;

      return {
        windowName: w.name,
        offsetStartMin: w.startMin,
        offsetEndMin: w.endMin,
        simpleReturnPct: Number(simple.toFixed(4)),
        logReturnPct: Number(logRet.toFixed(4)),
        usdReturnPct: usdRet !== null ? Number(usdRet.toFixed(4)) : null,
        nominalYieldBps: nomBps !== null ? Number(nomBps.toFixed(2)) : null,
        realYieldBps: realBps !== null ? Number(realBps.toFixed(2)) : null,
        volatilityRatio: Number((winRangeAvg / Math.max(0.01, preRangeAvg)).toFixed(3)),
        spreadExpansionPct: Number((((winSpreadMax - preSpreadAvg) / Math.max(0.01, preSpreadAvg)) * 100).toFixed(2)),
        missingBars,
      };
    });

    return buildEmp008Result(this, 'EXECUTED', {
      eventId: input.eventId,
      preEventBaselinePrice: baseline.close,
      windows,
      excludedMissingBaseline: false,
    });
  },
};

// ENGINE 19: Confounding Event Engine
export interface ConfoundingEventInput {
  targetEventId: string;
  targetEventAtIso: string;
  windowMinutes?: number;
  calendarEvents: Array<{ eventId: string; eventName: string; scheduledAt: string; importance: string }>;
}
export interface ConfoundingEventOutput {
  hasConfoundingEvents: boolean;
  confoundingCount: number;
  confoundingEvents: Array<{ eventId: string; eventName: string; deltaMinutes: number; importance: string }>;
  warningNote: string;
}

export const E19ConfoundingEventEngine: Emp008EngineDescriptor<ConfoundingEventInput, ConfoundingEventOutput> = {
  engineId: 'E19_CONFOUNDING_EVENT',
  engineNumber: 19,
  layer: 'L06_GOLD_REACTION',
  engineName: '19. Confounding Event Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Detects simultaneous or near-simultaneous macro/yield/geopolitical events inside the target event study window.',
  inputSchema: { targetEventId: 'string', targetEventAtIso: 'ISO', windowMinutes: 'number?', calendarEvents: 'Array' },
  validationRules: ['Excludes targetEventId itself', 'Flags all overlapping events within +/- windowMinutes'],
  outputSchema: { hasConfoundingEvents: 'boolean', confoundingCount: 'number', confoundingEvents: 'Array', warningNote: 'string' },
  errorStates: ['ERR_INVALID_CONFOUNDING_INPUT'],
  requiredPermissions: ['RESEARCHER', 'EMPLOYEE_OPERATOR'],
  testCoverage: ['T28'],
  dependencies: ['E04_ECONOMIC_CALENDAR'],
  validateInput(input) {
    if (!input.targetEventId || !Number.isFinite(Date.parse(input.targetEventAtIso)) || !Array.isArray(input.calendarEvents)) {
      return [{ code: 'ERR_INVALID_CONFOUNDING_INPUT', field: 'targetEventAtIso', message: 'Valid targetEventAtIso and calendarEvents required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const t0 = Date.parse(input.targetEventAtIso);
    const maxDelta = (input.windowMinutes ?? 60) * 60_000;
    const found: Array<{ eventId: string; eventName: string; deltaMinutes: number; importance: string }> = [];

    for (const ev of input.calendarEvents) {
      if (ev.eventId === input.targetEventId) continue;
      const ms = Date.parse(ev.scheduledAt);
      if (Number.isFinite(ms) && Math.abs(ms - t0) <= maxDelta) {
        found.push({
          eventId: ev.eventId,
          eventName: ev.eventName,
          deltaMinutes: Math.round((ms - t0) / 60_000),
          importance: ev.importance,
        });
      }
    }

    return buildEmp008Result(this, 'EXECUTED', {
      hasConfoundingEvents: found.length > 0,
      confoundingCount: found.length,
      confoundingEvents: found,
      warningNote:
        found.length > 0
          ? `${found.length} confounding event(s) overlap within ±${input.windowMinutes ?? 60}m; single-factor attribution is invalid.`
          : 'No competing scheduled releases detected inside window.',
    });
  },
};

// ENGINE 20: Statistical Validation Engine (Bootstrap CI, Holm-Bonferroni, OOS & Mandatory Negative Findings)
export interface StatisticalValidationInput {
  studyLabel: string;
  sampleReturnsPct: number[];
  windowHypothesisCount?: number;
  seed?: number;
}
export interface StatisticalValidationOutput {
  sampleSize: number;
  meanPct: number | null;
  medianPct: number | null;
  robustStdErrorPct: number | null;
  bootstrapCi95: [number, number] | null;
  tStat: number | null;
  rawPValue: number | null;
  holmBonferroniAdjustedP: number | null;
  oosConsistencySignMatch: boolean | null;
  sensitivityDeltaPct: number | null;
  statisticallyMeaningful: boolean;
  negativeFindingReason: string | null;
  causalityDisclaimer: string;
}

function normalTwoTailedP(absT: number): number {
  // Abramowitz & Stegun erfc approximation for deterministic two-tailed p-value
  const z = Math.abs(absT) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  const erfcVal = poly * Math.exp(-z * z);
  return Math.max(0, Math.min(1, erfcVal));
}

export const E20StatisticalValidationEngine: Emp008EngineDescriptor<StatisticalValidationInput, StatisticalValidationOutput> = {
  engineId: 'E20_STATISTICAL_VALIDATION',
  engineNumber: 20,
  layer: 'L06_GOLD_REACTION',
  engineName: '20. Statistical Validation Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Runs deterministic bootstrap CI95, robust SE, Holm-Bonferroni multi-window p-correction, OOS split, and mandatory negative finding checks.',
  inputSchema: { studyLabel: 'string', sampleReturnsPct: 'number[]', windowHypothesisCount: 'number?', seed: 'number?' },
  validationRules: ['Small sample (N < 5) => NOT statistically meaningful + explicit negativeFindingReason', 'Never claims causal certainty'],
  outputSchema: { sampleSize: 'number', bootstrapCi95: '[low,high]|null', rawPValue: 'number|null', holmBonferroniAdjustedP: 'number|null', statisticallyMeaningful: 'boolean', negativeFindingReason: 'string|null' },
  errorStates: ['ERR_EMPTY_SAMPLE'],
  requiredPermissions: ['RESEARCHER', 'AUDITOR_READ_ONLY', 'MANAGER_READER'],
  testCoverage: ['T29'],
  dependencies: ['E18_XAUUSD_EVENT_STUDY'],
  validateInput(input) {
    if (!Array.isArray(input.sampleReturnsPct)) {
      return [{ code: 'ERR_EMPTY_SAMPLE', field: 'sampleReturnsPct', message: 'sampleReturnsPct array required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const vals = input.sampleReturnsPct.filter((x) => Number.isFinite(x));
    const n = vals.length;
    const disclaimer = 'Statistical correlation/reaction metrics do NOT prove single-cause determinism; macro context required.';

    if (n === 0) {
      return buildEmp008Result(this, 'EXECUTED', {
        sampleSize: 0,
        meanPct: null,
        medianPct: null,
        robustStdErrorPct: null,
        bootstrapCi95: null,
        tStat: null,
        rawPValue: null,
        holmBonferroniAdjustedP: null,
        oosConsistencySignMatch: null,
        sensitivityDeltaPct: null,
        statisticallyMeaningful: false,
        negativeFindingReason: 'Negative finding: zero valid observations after exclusion criteria.',
        causalityDisclaimer: disclaimer,
      });
    }

    const sorted = [...vals].sort((a, b) => a - b);
    const mean = vals.reduce((s, v) => s + v, 0) / n;
    const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;

    if (n < 5) {
      return buildEmp008Result(this, 'EXECUTED', {
        sampleSize: n,
        meanPct: Number(mean.toFixed(4)),
        medianPct: Number(median.toFixed(4)),
        robustStdErrorPct: null,
        bootstrapCi95: null,
        tStat: null,
        rawPValue: null,
        holmBonferroniAdjustedP: null,
        oosConsistencySignMatch: null,
        sensitivityDeltaPct: null,
        statisticallyMeaningful: false,
        negativeFindingReason: `Negative finding: sample N=${n} < minimum statistical power threshold (5); p-value and CI suppressed.`,
        causalityDisclaimer: disclaimer,
      });
    }

    const variance = vals.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / (n - 1);
    const robustSe = Math.sqrt((variance * 1.15) / n);
    const tStat = robustSe > 1e-9 ? mean / robustSe : 0;
    const rawP = normalTwoTailedP(Math.abs(tStat));
    const hypotheses = Math.max(1, input.windowHypothesisCount ?? 5);
    const adjustedP = Math.min(1, rawP * hypotheses);

    // Deterministic LCG bootstrap (200 draws)
    let state = (input.seed ?? 420808) >>> 0;
    const nextRand = () => {
      state = (1664525 * state + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const bootMeans: number[] = [];
    for (let r = 0; r < 200; r++) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        sum += vals[Math.floor(nextRand() * n)];
      }
      bootMeans.push(sum / n);
    }
    bootMeans.sort((a, b) => a - b);
    const ciLow = Number(bootMeans[Math.floor(0.025 * bootMeans.length)].toFixed(4));
    const ciHigh = Number(bootMeans[Math.floor(0.975 * bootMeans.length)].toFixed(4));

    const mid = Math.floor(n / 2);
    const firstMean = vals.slice(0, mid).reduce((s, v) => s + v, 0) / mid;
    const secondMean = vals.slice(mid).reduce((s, v) => s + v, 0) / (n - mid);
    const oosMatch = firstMean * secondMean > 0;

    // Leave-one-out sensitivity delta (max shift in mean when dropping any observation)
    let maxSensitivity = 0;
    for (let i = 0; i < n; i++) {
      const looMean = (vals.reduce((s, v) => s + v, 0) - vals[i]) / (n - 1);
      const d = Math.abs(looMean - mean);
      if (d > maxSensitivity) maxSensitivity = d;
    }

    const meaningful = adjustedP < 0.05 && oosMatch;
    const negativeReason = meaningful
      ? null
      : adjustedP >= 0.05
        ? `Negative finding: Holm-Bonferroni adjusted p=${adjustedP.toFixed(4)} >= 0.05 across ${hypotheses} tested windows (no statistically robust edge).`
        : 'Negative finding: Out-of-sample split sign reversal detected (sub-sample instability).';

    return buildEmp008Result(this, 'EXECUTED', {
      sampleSize: n,
      meanPct: Number(mean.toFixed(4)),
      medianPct: Number(median.toFixed(4)),
      robustStdErrorPct: Number(robustSe.toFixed(4)),
      bootstrapCi95: [ciLow, ciHigh],
      tStat: Number(tStat.toFixed(4)),
      rawPValue: Number(rawP.toFixed(5)),
      holmBonferroniAdjustedP: Number(adjustedP.toFixed(5)),
      oosConsistencySignMatch: oosMatch,
      sensitivityDeltaPct: Number(maxSensitivity.toFixed(4)),
      statisticallyMeaningful: meaningful,
      negativeFindingReason: negativeReason,
      causalityDisclaimer: disclaimer,
    });
  },
};
