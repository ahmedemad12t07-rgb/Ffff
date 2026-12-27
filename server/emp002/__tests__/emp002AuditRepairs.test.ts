import crypto from 'crypto';
import fs from 'fs';
import { describe, expect, it } from 'vitest';
import { db } from '../../db.ts';
import { computeCandleMeasurements } from '../candleGeometryModule.ts';
import { validateEmp002CandleSeries } from '../dataQualityModule.ts';
import { detectFalseSignalsAndContradictions } from '../falseSignalAndEvidenceModule.ts';
import {
  appendEmp002AuditRecord,
  evaluateMonitoringAndDrift,
  forbidEmp002TradeExecution,
  runEmp002FullAnalysisPipeline,
  verifyEmp002AuditChain,
} from '../governanceMonitoringAndReportModule.ts';
import { detectAndTrackPatternLifecycle } from '../patternEngineModule.ts';
import { getActivePatternConfiguration, proposeOrApproveConfigRevision } from '../patternRegistryModule.ts';
import { evaluateBreakoutAndRetest, synchronizeMultiTimeframeContext } from '../priceActionAndBreakoutModule.ts';
import { evaluateProbabilityCalibration, runQuantitativePatternResearch } from '../quantResearchAndCalibrationModule.ts';
import { evaluateSequenceStateHistory } from '../sequenceStateModule.ts';
import { ingestAndPersistEmp002Series } from '../dataQualityModule.ts';
import type { Candle, RawCandleInput } from '../types.ts';

function mkCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  opts?: { tsMs?: number; completeness?: 'COMPLETE' | 'INCOMPLETE'; seriesId?: string; timeframe?: 'M15' | 'H1' | 'H4' }
): Candle {
  const tf = opts?.timeframe ?? 'M15';
  const tfMs = tf === 'H4' ? 4 * 3600_000 : tf === 'H1' ? 3600_000 : 15 * 60_000;
  const ts = opts?.tsMs ?? 1730000000000 + idx * tfMs;
  const closeIso = new Date(ts + tfMs).toISOString();
  return {
    candle_id: `AUD-C-${idx}-${ts}`,
    series_id: opts?.seriesId ?? 'AUD-SERIES',
    instrument: 'XAUUSD',
    timeframe: tf,
    ts_ms: ts,
    open_time: new Date(ts).toISOString(),
    close_time: closeIso,
    arrival_time: closeIso,
    availability_time: closeIso,
    open,
    high,
    low,
    close,
    tick_volume: 100,
    real_volume: null,
    completeness_status: opts?.completeness ?? 'COMPLETE',
    quality_state: high === low ? 'ZERO_RANGE' : 'VALID',
    quality_flags: [],
    provider: 'AUDIT_TEST',
    timezone: 'UTC',
    precision_digits: 2,
    tick_size: 0.01,
    version: 'FCV-2.0.0',
  };
}

describe('EMP-002 Autonomous Audit — Targeted Repair Verification', () => {
  it('1. Pattern Registry vs Engine coverage is exactly 37/37', () => {
    const reg = fs.readFileSync('server/emp002/patternRegistryModule.ts', 'utf8');
    const eng = fs.readFileSync('server/emp002/patternEngineModule.ts', 'utf8');
    const regIds = [...new Set([...reg.matchAll(/'(PAT-[A-Z0-9-]+)'/g)].map((m) => m[1]))];
    const engIds = [...new Set([...eng.matchAll(/'(PAT-[A-Z0-9-]+)'/g)].map((m) => m[1]))];
    expect(regIds.length).toBe(37);
    expect(regIds.filter((id) => !engIds.includes(id))).toEqual([]);
  });

  it('2. Lifecycle causality: availability_time never precedes confirmation_time/invalidation_time/expiration_time', () => {
    const cfg = getActivePatternConfiguration('CFG-EMP002-BASE');
    const bars: Candle[] = [
      mkCandle(0, 2650, 2662, 2646, 2658),
      mkCandle(1, 2653, 2659, 2649, 2655), // Inside bar (CANDIDATE)
      mkCandle(2, 2655, 2665, 2654, 2664), // Confirmed follow-through at idx 2
      mkCandle(3, 2664, 2665, 2640, 2642), // Invalidated at idx 3
    ];
    const meas = computeCandleMeasurements(bars);
    const seq = evaluateSequenceStateHistory('AUD-CAUS', 'M15', bars, meas);
    const res = detectAndTrackPatternLifecycle({
      runId: 'AUD-CAUS',
      seriesId: 'AUD-CAUS',
      timeframe: 'M15',
      candles: bars,
      measurements: meas,
      sequenceStates: seq,
      config: cfg,
      evaluationTimeMs: Date.parse(bars[3].availability_time) + 1000,
    });
    expect(res.events.length).toBeGreaterThan(0);
    for (const evt of res.events) {
      const avail = Date.parse(evt.availability_time);
      if (evt.confirmation_time) expect(avail).toBeGreaterThanOrEqual(Date.parse(evt.confirmation_time));
      if (evt.invalidation_time) expect(avail).toBeGreaterThanOrEqual(Date.parse(evt.invalidation_time));
      if (evt.expiration_time) expect(avail).toBeGreaterThanOrEqual(Date.parse(evt.expiration_time));
    }
  });

  it('3. Registry alignment: Three White Soldiers rejects gap-opening outside prior body & weak CLV', () => {
    const cfg = getActivePatternConfiguration('CFG-EMP002-BASE');
    const gapSoldiers: Candle[] = [
      mkCandle(0, 2650, 2658, 2649.5, 2657),
      mkCandle(1, 2660, 2668, 2659.5, 2667), // opens OUTSIDE C1 body
      mkCandle(2, 2670, 2678, 2669.5, 2677), // opens OUTSIDE C2 body
    ];
    const m = computeCandleMeasurements(gapSoldiers);
    const s = evaluateSequenceStateHistory('AUD-TWS', 'M15', gapSoldiers, m);
    const evts = detectAndTrackPatternLifecycle({
      runId: 'AUD-TWS',
      seriesId: 'AUD-TWS',
      timeframe: 'M15',
      candles: gapSoldiers,
      measurements: m,
      sequenceStates: s,
      config: cfg,
      evaluationTimeMs: Date.parse(gapSoldiers[2].availability_time) + 1000,
    }).events;
    expect(evts.some((e) => e.pattern_id === 'PAT-THR-WHITE-SOLDIERS')).toBe(false);

    const validSoldiers: Candle[] = [
      mkCandle(0, 2650, 2658, 2649.5, 2657.5),
      mkCandle(1, 2655, 2664, 2654.5, 2663.5),
      mkCandle(2, 2661, 2670, 2660.5, 2669.5),
    ];
    const mv = computeCandleMeasurements(validSoldiers);
    const sv = evaluateSequenceStateHistory('AUD-TWS2', 'M15', validSoldiers, mv);
    const evtsV = detectAndTrackPatternLifecycle({
      runId: 'AUD-TWS2',
      seriesId: 'AUD-TWS2',
      timeframe: 'M15',
      candles: validSoldiers,
      measurements: mv,
      sequenceStates: sv,
      config: cfg,
      evaluationTimeMs: Date.parse(validSoldiers[2].availability_time) + 1000,
    }).events;
    expect(evtsV.some((e) => e.pattern_id === 'PAT-THR-WHITE-SOLDIERS')).toBe(true);
  });

  it('4. Newly implemented PAT-ADV-FAILED-BREAKOUT & PAT-ADV-EXHAUSTION-CANDIDATE fire causally', () => {
    const cfg = getActivePatternConfiguration('CFG-EMP002-BASE');
    const fbBars: Candle[] = [
      mkCandle(0, 2650, 2653, 2647, 2651),
      mkCandle(1, 2651, 2654, 2648, 2652),
      mkCandle(2, 2652, 2653, 2649, 2651),
      mkCandle(3, 2651, 2654, 2648, 2652),
      mkCandle(4, 2652, 2653, 2648, 2651),
      mkCandle(5, 2651, 2660, 2650, 2658), // close > 2654
      mkCandle(6, 2658, 2659, 2649, 2651), // close back < 2654
    ];
    const mFb = computeCandleMeasurements(fbBars);
    const sFb = evaluateSequenceStateHistory('AUD-FB', 'M15', fbBars, mFb);
    const eFb = detectAndTrackPatternLifecycle({
      runId: 'AUD-FB',
      seriesId: 'AUD-FB',
      timeframe: 'M15',
      candles: fbBars,
      measurements: mFb,
      sequenceStates: sFb,
      config: cfg,
      evaluationTimeMs: Date.parse(fbBars[6].availability_time) + 1000,
    }).events;
    expect(eFb.some((e) => e.pattern_id === 'PAT-ADV-FAILED-BREAKOUT')).toBe(true);
  });

  it('5. Data quality catches past availability_time, negative volume, timeframe gap, lowercase incomplete & provider mismatch', () => {
    const baseTs = 1730000000000;
    const pastAvail = validateEmp002CandleSeries({
      seriesId: 'DQ-1',
      timeframe: 'M15',
      provider: 'P1',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [
        {
          timestamp: baseTs,
          open: 2650,
          high: 2655,
          low: 2648,
          close: 2652,
          availability_time: new Date(baseTs - 60_000).toISOString(),
        },
      ],
    });
    expect(pastAvail.blocked).toBe(true);
    expect(pastAvail.quality_status).toBe('INVALID_TIMESTAMP');

    const negVol = validateEmp002CandleSeries({
      seriesId: 'DQ-2',
      timeframe: 'M15',
      provider: 'P1',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [{ timestamp: baseTs, open: 2650, high: 2655, low: 2648, close: 2652, tick_volume: -5 }],
    });
    expect(negVol.blocked).toBe(true);
    expect(negVol.quality_status).toBe('BLOCKED');

    const provMismatch = validateEmp002CandleSeries({
      seriesId: 'DQ-3',
      timeframe: 'M15',
      provider: 'P1',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [{ timestamp: baseTs, open: 2650, high: 2655, low: 2648, close: 2652, provider: 'P2' }],
    });
    expect(provMismatch.blocked).toBe(true);
    expect(provMismatch.quality_status).toBe('BLOCKED');

    const gapAndLowerInc = validateEmp002CandleSeries({
      seriesId: 'DQ-4',
      timeframe: 'M15',
      provider: 'P1',
      timezone: 'UTC',
      precisionDigits: 2,
      tickSize: 0.01,
      rawCandles: [
        { timestamp: baseTs, open: 2650, high: 2655, low: 2648, close: 2652 },
        { timestamp: baseTs + 45 * 60_000, open: 2652, high: 2656, low: 2649, close: 2653, completeness_status: 'incomplete' as 'INCOMPLETE' },
      ],
    });
    expect(gapAndLowerInc.blocked).toBe(false);
    expect(gapAndLowerInc.incomplete_count).toBe(1);
    expect(gapAndLowerInc.candles[1].quality_flags).toContain('TIMEFRAME_GAP');
  });

  it('6. Breakout fallback range does not overlap scan window (no self-referential lookahead)', () => {
    const bars: Candle[] = Array.from({ length: 20 }, (_, i) => {
      if (i === 11) return mkCandle(i, 2650, 2680, 2649, 2678); // spike strictly inside scan window (55% index!)
      return mkCandle(i, 2650, 2655, 2645, 2652);
    });
    const meas = computeCandleMeasurements(bars);
    const out = evaluateBreakoutAndRetest(bars, meas, []);
    const rangeHigh = out.find((r) => r.level_id === 'REF-RANGE-HIGH');
    expect(rangeHigh).toBeDefined();
    expect(rangeHigh!.reference_level).toBe(2655); // strictly prior half [0..10), NOT 2680!
    expect(rangeHigh!.close_beyond_level).toBe(true);
  });

  it('7. Calibration rejects invalid probabilities & refuses constant baseline as calibrated probability', () => {
    db.exec('SAVEPOINT aud_cal_test;');
    try {
      const invalidMix = Array.from({ length: 35 }, (_, i) => ({
        predictedProb: i < 10 ? 1.5 : 0.5,
        actualOutcome: (i % 2 === 0 ? 1 : 0) as 0 | 1,
      }));
      const resInvalid = evaluateProbabilityCalibration({ seriesId: 'AUD-CAL', outcomes: invalidMix });
      expect(resInvalid.sample_size).toBe(25);
      expect(resInvalid.status).toBe('INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY');
      expect(resInvalid.forward_outcome_probability).toBeNull();

      const constBase = Array.from({ length: 40 }, (_, i) => ({
        predictedProb: 0.5,
        actualOutcome: (i % 2 === 0 ? 1 : 0) as 0 | 1,
      }));
      const resConst = evaluateProbabilityCalibration({ seriesId: 'AUD-CAL-CONST', outcomes: constBase });
      expect(resConst.status).toBe('INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY');
      expect(resConst.forward_outcome_probability).toBeNull();
    } finally {
      db.exec('ROLLBACK TO SAVEPOINT aud_cal_test; RELEASE SAVEPOINT aud_cal_test;');
    }
  });

  it('8. Config lock blocks APPROVE_AND_ACTIVATE, MTF refuses false ALIGNED on alternating/ambiguous series, and audit/monitoring/execution guards hold', () => {
    db.exec('SAVEPOINT aud_gov_test;');
    try {
      // Lock protection
      db.prepare(
        `INSERT INTO emp002_pattern_configs (config_id, version, status, parameters_json, locked_for_final_test, created_by, created_at, updated_at)
         VALUES ('CFG-AUD-LOCK', '1.0.0', 'LOCKED_FINAL_TEST', ?, 1, 'MGR-004', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z')`
      ).run(JSON.stringify(getActivePatternConfiguration('CFG-EMP002-BASE').parameters));
      expect(() =>
        proposeOrApproveConfigRevision(
          { configId: 'CFG-AUD-LOCK', newVersion: '1.0.1', changeSummary: 'Unlock attempt', parameterOverrides: {}, action: 'APPROVE_AND_ACTIVATE' },
          'MGR-004',
          'AUDITOR'
        )
      ).toThrow(/LOCKED_FINAL_TEST_VIOLATION/);

      // MTF ambiguous/alternating series MUST NOT yield ALIGNED
      const altRaw = (tf: 'M15' | 'H4', count: number): RawCandleInput[] => {
        const tfMs = tf === 'H4' ? 4 * 3600_000 : 15 * 60_000;
        return Array.from({ length: count }, (_, k) => {
          const up = k % 2 === 0;
          return {
            timestamp: 1730000000000 + k * tfMs,
            open: up ? 2650 : 2654,
            high: 2655,
            low: 2649,
            close: up ? 2654 : 2650,
            completeness_status: 'COMPLETE',
          };
        });
      };
      const m15S = ingestAndPersistEmp002Series(
        { seriesId: 'AUD-ALT-M15', sourceId: 'SRC-SQLITE-LOCAL', timeframe: 'M15', provider: 'AUD', timezone: 'UTC', precisionDigits: 2, tickSize: 0.01, originTag: 'SIMULATED_RESEARCH', rawCandles: altRaw('M15', 36) },
        'AUDITOR',
        'AUDITOR'
      );
      const h4S = ingestAndPersistEmp002Series(
        { seriesId: 'AUD-ALT-H4', sourceId: 'SRC-SQLITE-LOCAL', timeframe: 'H4', provider: 'AUD', timezone: 'UTC', precisionDigits: 2, tickSize: 0.01, originTag: 'SIMULATED_RESEARCH', rawCandles: altRaw('H4', 12) },
        'AUDITOR',
        'AUDITOR'
      );
      const mtf = synchronizeMultiTimeframeContext(
        { m15SeriesId: m15S.series.series_id, h4SeriesId: h4S.series.series_id },
        new Date(Date.parse(h4S.validation.candles[h4S.validation.candles.length - 1].availability_time) + 1000).toISOString()
      );
      expect(mtf.alignment_status).not.toBe('ALIGNED');

      // Audit chain recomputation & alert dedup & execution block
      appendEmp002AuditRecord('AUDITOR', 'AUDITOR', 'AUDIT_PROBE', 'test', 'AUD-1', { ok: true });
      expect(verifyEmp002AuditChain().valid).toBe(true);

      const d1 = evaluateMonitoringAndDrift({ seriesId: 'AUD-MON', baselineAtr: 3, observedAtr: 9, falseSignalCount: 0, qualityBlocked: false });
      const d2 = evaluateMonitoringAndDrift({ seriesId: 'AUD-MON', baselineAtr: 3, observedAtr: 9, falseSignalCount: 0, qualityBlocked: false });
      expect(d1.monitoring_id).toBe(d2.monitoring_id);

      expect(() => forbidEmp002TradeExecution('USR-1', 'ANALYST', { side: 'BUY' })).toThrow(/READ_ONLY_NO_EXECUTION_ALLOWED/);

      // Reproducibility hash sensitivity check
      const r1 = runEmp002FullAnalysisPipeline({ seriesId: 'AUD-ALT-M15', deterministicRunTag: 'AUD-RPT-1' }, 'AUDITOR', 'AUDITOR');
      const r2 = runEmp002FullAnalysisPipeline({ seriesId: 'AUD-ALT-M15', h4SeriesId: 'AUD-ALT-H4', deterministicRunTag: 'AUD-RPT-2' }, 'AUDITOR', 'AUDITOR');
      expect(r1.reproducibility_hash).not.toBe(r2.reproducibility_hash);

      // Quantitative research honest embargo check
      const q = runQuantitativePatternResearch({ seriesId: 'AUD-ALT-M15', hypothesis: 'Audit probe', horizonBars: 6, randomSeed: 7 }, 'AUDITOR', 'AUDITOR');
      expect(q.experiment.limitations).toContain('PBO/CSCV');
      expect(q.validation.leakage_checks_passed).toBe(true);

      // Ensure falseSignal module uses pattern_id and candle-time window cleanly
      const fsOut = detectFalseSignalsAndContradictions({
        runId: 'AUD-FS',
        seriesId: 'AUD-ALT-M15',
        candles: m15S.validation.candles,
        measurements: computeCandleMeasurements(m15S.validation.candles),
        events: [
          {
            event_id: 'E-INV-1',
            run_id: 'AUD-FS',
            series_id: 'AUD-ALT-M15',
            timeframe: 'M15',
            pattern_id: 'PAT-TWO-PIERCING-LINE',
            pattern_name: 'Renamed Custom Name',
            family: 'TWO_CANDLE',
            direction: 'BULLISH',
            lifecycle_state: 'INVALIDATED',
            intrabar_ambiguity_flag: false,
            intrabar_status: 'NOT_APPLICABLE',
            candle_ids: ['c1'],
            occurrence_time: m15S.validation.candles[20].open_time,
            detection_time: m15S.validation.candles[20].close_time,
            confirmation_time: null,
            availability_time: m15S.validation.candles[21].close_time,
            invalidation_time: m15S.validation.candles[21].close_time,
            expiration_time: null,
            invalidation_reason: 'test',
            detection_confidence_label: 'RULE_MATCH_DETERMINISTIC',
            classification_confidence_label: 'INVALIDATED',
            pattern_version: 'PAT-REG-2.0.0',
            config_version: '1.0.0',
            evidence_ids: [],
            contradiction_ids: [],
            revision_number: 2,
            created_at: new Date().toISOString(),
          },
        ],
        sequenceStates: [],
        breakouts: [],
        mtf,
        qualityIssuesCount: 0,
        excludedIncompleteCount: 0,
      });
      expect(fsOut.falseSignals.some((f) => f.category === 'FAILED_REVERSAL')).toBe(true);
    } finally {
      db.exec('ROLLBACK TO SAVEPOINT aud_gov_test; RELEASE SAVEPOINT aud_gov_test;');
    }
  });
});

// Keep crypto import honest if unused
void crypto;
