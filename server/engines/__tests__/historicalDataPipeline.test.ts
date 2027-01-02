import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import {
  assertNonOverlappingIsOos,
  getArchiveSummaryAllTimeframes,
  getCsvArchiveIsOosSplit,
  loadCsvHistoricalArchive,
  ARCHIVE_CSV_DATA_SOURCE,
} from '../historicalCsvArchiveEngine.ts';
import {
  assertHomogeneousBars,
  fetchIsolatedMarketBars,
  selectSingleSourceSeries,
  type CandleBar,
} from '../marketEngine.ts';
import { derivEngine } from '../derivEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import { runQuantitativeBacktest } from '../backtestEngine.ts';
import {
  evaluateRealisticTradingCosts,
  runAndCompareExperiment,
  runAntiOverfittingRobustnessSuite,
  createStrategyExperiment,
} from '../strategyDirectorEngine.ts';
import { runHonestStressScenarioReplay } from '../mindStressReplayEngine.ts';
import { evaluateEmp008ActiveNewsRisk } from '../preExecutionGate.ts';
import { EMP008_CALENDAR_SYNC_STATE_KEY } from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import { getActiveMindWeights, MIND_LEARNING_PROFILES } from '../mindShadowLearningEngine.ts';
import { assertEmp005ZeroExecutionAuthority } from '../mindLearningProfiles.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';

const EXPECTED_SHA256 = {
  M15: '213ea4985c9d5792f4eecbeeb97266ae79906c8cb1e629b7f662bb37f88d0ebd',
  H1: '9e732eb985bb6baafcb3eed6964f3dcbad3f34a82d01da5605d5d76666477134',
  H4: 'b5d13f80ff56f3431d04d9104ef35e40fe9bce76ba4ff135a79ecab3f66e7654',
} as const;

describe('Historical Data Pipeline Isolation, CSV Archive & Six-Mind Safety', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    initDatabase();
    ensureEmp008Database();
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    db.prepare(`DELETE FROM backtest_trades`).run();
    db.prepare(`DELETE FROM backtests WHERE id NOT IN ('BT-HIST-1', 'BT-OOS-1')`).run();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads all 3 CSV files strictly read-only, preserves exact SHA-256 hashes, retains valid flat bars, and never writes into live market_data', () => {
    const beforeCount = (db.prepare(`SELECT COUNT(*) as c FROM market_data`).get() as { c: number }).c;

    const m15 = loadCsvHistoricalArchive('M15', { excludeClosedMarketFlatBars: true, bypassCache: true });
    const h1 = loadCsvHistoricalArchive('H1', { excludeClosedMarketFlatBars: true, bypassCache: true });
    const h4 = loadCsvHistoricalArchive('H4', { excludeClosedMarketFlatBars: true, bypassCache: true });

    expect(m15.sha256).toBe(EXPECTED_SHA256.M15);
    expect(h1.sha256).toBe(EXPECTED_SHA256.H1);
    expect(h4.sha256).toBe(EXPECTED_SHA256.H4);

    expect(m15.rawCount).toBe(29330);
    expect(m15.closedMarketFlatExcludedCount).toBe(4932);
    expect(m15.validFlatBarsRetainedCount).toBe(766);
    expect(m15.validBarsCount).toBe(24398);

    expect(h1.rawCount).toBe(8676);
    expect(h1.closedMarketFlatExcludedCount).toBe(2509);
    expect(h1.validFlatBarsRetainedCount).toBe(256);
    expect(h1.validBarsCount).toBe(6167);

    expect(h4.rawCount).toBe(2172);
    expect(h4.closedMarketFlatExcludedCount).toBe(554);
    expect(h4.validFlatBarsRetainedCount).toBe(20);
    expect(h4.validBarsCount).toBe(1618);

    expect(m15.invalidSyntaxCount + h1.invalidSyntaxCount + h4.invalidSyntaxCount).toBe(0);
    expect(m15.ohlcInvalidCount + h1.ohlcInvalidCount + h4.ohlcInvalidCount).toBe(0);
    expect(m15.duplicateTsCount + h1.duplicateTsCount + h4.duplicateTsCount).toBe(0);
    expect(m15.outOfOrderCount + h1.outOfOrderCount + h4.outOfOrderCount).toBe(0);

    // Zero writes to live market_data
    const afterCount = (db.prepare(`SELECT COUNT(*) as c FROM market_data`).get() as { c: number }).c;
    expect(afterCount).toBe(beforeCount);
    const liveArchiveBars = fetchIsolatedMarketBars('M15', 500, { mode: 'LIVE' });
    expect(liveArchiveBars.some((b) => b.data_source === ARCHIVE_CSV_DATA_SOURCE)).toBe(false);

    // Original files on disk remain byte-identical
    const diskM15Sha = crypto.createHash('sha256').update(fs.readFileSync(path.resolve(process.cwd(), 'public/assets/aistudio/xauusd-m15-bid-2025-12-10-2026-12-10_213ea498.csv'))).digest('hex');
    expect(diskM15Sha).toBe(EXPECTED_SHA256.M15);
  });

  it('enforces chronological In-Sample / Embargo / Out-of-Sample splits with zero overlap and connects safely to Backtest & Robustness', () => {
    const summary = getArchiveSummaryAllTimeframes();
    expect(summary).toHaveLength(3);

    for (const tf of ['M15', 'H1', 'H4'] as const) {
      const split = getCsvArchiveIsOosSplit(tf);
      expect(split.strictlyNonOverlapping).toBe(true);
      expect(split.oosLockedFromTraining).toBe(true);
      expect(split.embargoCount).toBeGreaterThanOrEqual(8);
      const maxIs = split.inSampleBars[split.inSampleBars.length - 1].ts;
      const minOos = split.outOfSampleBars[0].ts;
      expect(minOos).toBeGreaterThan(maxIs);
      expect(() => assertNonOverlappingIsOos(split.inSampleBars, split.inSampleBars)).toThrow();
    }

    const isBt = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-001',
        testType: 'In-Sample',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'RAW_SPREAD',
        spreadPips: 1.5,
        commissionPerLot: 5,
        slippagePips: 0.3,
        allowDemoData: false,
        dataSourceScope: 'ARCHIVE_CSV_SPOT',
      },
      'EMP-005',
      'QUANT'
    ) as { is_demo: number; data_source: string; total_trades: number; charts_json: string };

    const oosBt = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-001',
        testType: 'Out-of-Sample',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'RAW_SPREAD',
        spreadPips: 1.5,
        commissionPerLot: 5,
        slippagePips: 0.3,
        allowDemoData: false,
        dataSourceScope: 'ARCHIVE_CSV_SPOT',
      },
      'EMP-005',
      'QUANT'
    ) as { is_demo: number; data_source: string; total_trades: number; period_start: string; period_end: string; charts_json: string };

    expect(isBt.is_demo).toBe(0);
    expect(isBt.data_source).toBe(ARCHIVE_CSV_DATA_SOURCE);
    expect(isBt.total_trades).toBeGreaterThan(20);
    expect(oosBt.is_demo).toBe(0);
    expect(oosBt.data_source).toBe(ARCHIVE_CSV_DATA_SOURCE);
    expect(oosBt.total_trades).toBeGreaterThan(20);

    const isCharts = JSON.parse(isBt.charts_json);
    const oosCharts = JSON.parse(oosBt.charts_json);
    expect(isCharts.splitMetadata.oosLockedFromTraining).toBe(true);
    expect(Date.parse(oosBt.period_start)).toBeGreaterThan(Date.parse(isCharts.splitMetadata.inSampleRange.toIso));
    expect(oosCharts.splitMetadata.embargoCount).toBe(32);

    const robust = runAntiOverfittingRobustnessSuite(
      'STRAT-002',
      'H1',
      false,
      'MGR-002',
      'DIRECTOR',
      undefined,
      { dataSourceScope: 'ARCHIVE_CSV_SPOT' }
    );
    expect(robust.dataSource).toBe(ARCHIVE_CSV_DATA_SOURCE);
    expect(robust.oosResult.oosTrades).toBeGreaterThan(10);

    const costRes = evaluateRealisticTradingCosts(
      { strategyId: 'STRAT-001', timeframe: 'M15', accountType: 'ECN', dataSourceScope: 'ARCHIVE_CSV_SPOT', allowDemoData: false },
      'MGR-002',
      'DIRECTOR'
    );
    expect(costRes.totalTrades).toBeGreaterThan(20);
  });

  it('strictly prevents mixing Spot (biquote), Futures (Yahoo GC=F), Deriv, and DEMO across backtests, costs, experiments, and feeds', async () => {
    const baseTs = Date.parse('2026-12-14T00:00:00.000Z');
    const insertBar = db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, 100, 0.35, ?, ?)`
    );

    const tx = db.transaction(() => {
      // 30 older Deriv bars + 60 newer Yahoo GC=F bars -> heterogeneous families in market_data
      for (let i = 0; i < 30; i++) {
        const ts = baseTs + i * 15 * 60_000;
        insertBar.run(ts, 3710 + i * 0.2, 3712 + i * 0.2, 3708 + i * 0.2, 3711 + i * 0.2, 'Deriv WebSocket (frxXAUUSD)', 0);
      }
      for (let i = 0; i < 60; i++) {
        const ts = baseTs + (30 + i) * 15 * 60_000;
        insertBar.run(ts, 3760 + i * 0.2, 3763 + i * 0.2, 3758 + i * 0.2, 3761 + i * 0.2, 'Yahoo Finance (GC=F)', 0);
      }
      // 20 DEMO bars
      for (let i = 0; i < 20; i++) {
        const ts = baseTs + i * 15 * 60_000;
        insertBar.run(ts, 2650, 2655, 2645, 2652, 'DEMO SYNTHETIC DATASET', 1);
      }
    });
    tx();

    const rawRows = db
      .prepare(`SELECT ts, open, high, low, close, volume, spread, data_source, is_demo FROM market_data WHERE timeframe = 'M15' ORDER BY ts ASC`)
      .all() as CandleBar[];

    expect(() => assertHomogeneousBars(rawRows, { allowDemoData: true, context: 'test' })).toThrow();

    const isolated = selectSingleSourceSeries(rawRows, { allowDemoData: false });
    expect(isolated.bars.length).toBe(60);
    expect(isolated.primarySource).toBe('Yahoo Finance (GC=F)');
    expect(isolated.sourceFamily).toBe('YAHOO_GCF');
    expect(isolated.bars.every((b) => b.data_source === 'Yahoo Finance (GC=F)' && b.is_demo === 0)).toBe(true);

    // Mixing custom bars directly into robustness or experiment must be rejected
    const mixedCustom: CandleBar[] = [
      ...rawRows.filter((b) => b.data_source === 'Deriv WebSocket (frxXAUUSD)'),
      ...rawRows.filter((b) => b.data_source === 'Yahoo Finance (GC=F)').slice(0, 40),
    ];
    expect(() =>
      runAntiOverfittingRobustnessSuite('STRAT-001', 'M15', false, 'MGR-002', 'DIRECTOR', mixedCustom)
    ).toThrow();

    const exp = createStrategyExperiment(
      {
        baseStrategyId: 'STRAT-001',
        title: 'Mixed source rejection check',
        hypothesisChange: 'Should reject heterogeneous sources',
        proposedParams: { fastMa: 18, slowMa: 45, atrMultSl: 1.5, rrRatio: 2.0 },
      },
      'MGR-002',
      'DIRECTOR'
    ) as { id: string };
    expect(() =>
      runAndCompareExperiment(exp.id, 'M15', false, 'MGR-002', 'DIRECTOR', mixedCustom)
    ).toThrow();

    // Yahoo candles fallback must label 'Yahoo Finance (GC=F)', never '+ biquote.io', and classify as GOLD_FUTURES_PROXY
    vi.spyOn(derivEngine, 'fetchLiveCandles').mockRejectedValueOnce(new Error('Simulated Deriv WS outage'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 3760, chartPreviousClose: 3745 },
                timestamp: Array.from({ length: 25 }, (_, k) => Math.floor(baseTs / 1000) + k * 900),
                indicators: {
                  quote: [
                    {
                      open: Array(25).fill(3755),
                      high: Array(25).fill(3762),
                      low: Array(25).fill(3752),
                      close: Array(25).fill(3759),
                      volume: Array(25).fill(100),
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const yfOnly = await freeGoldFeed.fetchFreeGoldCandlesOnly('M15', 25);
    expect(yfOnly.dataSource).toBe('Yahoo Finance (GC=F)');
    expect(freeGoldFeed.classifyGoldInstrument(yfOnly.dataSource).instrumentType).toBe('GOLD_FUTURES_PROXY');
    expect(freeGoldFeed.classifyGoldInstrument(yfOnly.dataSource).isFuturesProxy).toBe(true);
    expect(freeGoldFeed.classifyGoldInstrument('Deriv WebSocket (frxXAUUSD)').instrumentType).toBe('SPOT_XAUUSD');
  });

  it('runs real HISTORICAL_REPLAY via CSV Spot archive when market_data is empty and never mislabels SYNTHETIC_SCENARIO', () => {
    const v1Ceo = getActiveMindWeights('CEO-001');
    const limits = { maxTotalDrawdownPct: 10, maxRiskPerTradePct: 1, equity: 10000 };

    // Real CSV archive replay when market_data is cleared
    const replay = runHonestStressScenarioReplay({
      mindId: 'CEO-001',
      candidateId: v1Ceo.version.id,
      candidateWeights: v1Ceo.weights,
      weightsValid: true,
      scenarioCode: 'ARCHIVE_STRESS_1Y',
      scenarioLabel: '1-Year Spot CSV Stress Replay',
      limits,
    });
    expect(replay.provenance).toBe('HISTORICAL_REPLAY');
    expect((replay.details as any).mode).toBe('HISTORICAL_REPLAY_CSV_ARCHIVE_SPOT');
    expect((replay.details as any).usesDemoBars).toBe(false);
    expect((replay.details as any).dataSources).toEqual([ARCHIVE_CSV_DATA_SOURCE]);

    // Explicit synthetic mode must strictly stay SYNTHETIC_SCENARIO
    const synth = runHonestStressScenarioReplay({
      mindId: 'CEO-001',
      candidateId: v1Ceo.version.id,
      candidateWeights: v1Ceo.weights,
      weightsValid: true,
      scenarioCode: 'SYNTH_ONLY',
      scenarioLabel: 'Synthetic fallback',
      limits,
      preferSyntheticOnly: true,
    });
    expect(synth.provenance).toBe('SYNTHETIC_SCENARIO');
  });

  it('blocks DEMONSTRATION DATA and T-Suite placeholders in pre-execution news gate while enforcing real events and EMP-005 zero trading authority', () => {
    const nowMs = Date.parse('2026-12-15T15:05:00.000Z');
    const isoNow = new Date(nowMs).toISOString();

    db.prepare(`DELETE FROM emp008_economic_calendar`).run();
    db.prepare(
      `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
       VALUES (?, ?, 'EMP-008', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      EMP008_CALENDAR_SYNC_STATE_KEY,
      JSON.stringify({
        status: 'SUCCESS',
        providerId: 'LICENSED_NEWS_PROVIDER',
        lastAttemptAt: isoNow,
        lastSuccessAt: isoNow,
        lastError: null,
        eventsSynced: 0,
        triggerSource: 'TEST_FIXTURE',
      }),
      isoNow
    );
    const insCal = db.prepare(
      `INSERT INTO emp008_economic_calendar (event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period, scheduled_at, original_timezone, utc_time, local_time, importance, release_status, official_source, last_update, data_class, pit_status, created_at)
       VALUES (?, ?, ?, 'US', 'USD', 'ISM', '2026-12', ?, 'UTC', ?, ?, 'HIGH', 'SCHEDULED', ?, ?, ?, 'FIRST_PRINT', ?)`
    );
    insCal.run('EVT-DEMO-1', 'CAN-1', 'Demo NFP Event', isoNow, isoNow, isoNow, 'BLS', isoNow, 'DEMONSTRATION DATA', isoNow);
    insCal.run('EVT-TEST-2', 'CAN-2', 'T-Suite Audited Sample Placeholder', isoNow, isoNow, isoNow, 'ISM', isoNow, 'OFFICIAL_IMPORT', isoNow);

    const cleanGate = evaluateEmp008ActiveNewsRisk(nowMs);
    expect(cleanGate.status).toBe('CLEAR');
    expect(cleanGate.activeEvents.filter((e) => e.sourceTable === 'emp008_economic_calendar')).toHaveLength(0);

    // Real official release DOES trigger news block
    insCal.run('EVT-REAL-3', 'CAN-3', 'US FOMC Rate Decision', isoNow, isoNow, isoNow, 'FED', isoNow, 'OFFICIAL_IMPORT', isoNow);
    const blockedGate = evaluateEmp008ActiveNewsRisk(nowMs);
    expect(blockedGate.status).toBe('BLOCKED');
    expect(blockedGate.activeEvents.some((e) => e.id === 'EVT-REAL-3')).toBe(true);

    // EMP-005 strictly ZERO live or demo trading authority
    expect(MIND_LEARNING_PROFILES['EMP-005'].zeroExecutionAuthority).toBe(true);
    expect(MIND_LEARNING_PROFILES['EMP-005'].forbiddenActions).toContain('LIVE_TRADE_EXECUTION');
    expect(MIND_LEARNING_PROFILES['EMP-005'].forbiddenActions).toContain('BROKER_ORDER_SUBMISSION');
    expect(() => assertEmp005ZeroExecutionAuthority('LIVE_TRADE')).toThrow('EMP005_AUTHORITY_VIOLATION');
    const emp5Auth = assertEmp005ZeroExecutionAuthority();
    expect(emp5Auth.zeroExecutionAuthority).toBe(true);
    expect(emp5Auth.brokerOrderAllowed).toBe(false);
    expect(emp5Auth.liveTradingAllowed).toBe(false);
    const emp5Perms = db
      .prepare(`SELECT permission_key, allowed FROM permissions WHERE role_id = 'ROLE-EMP-005' OR role_id = 'QUANT'`)
      .all() as Array<{ permission_key: string; allowed: number }>;
    for (const p of emp5Perms) {
      if (p.permission_key.includes('execute') || p.permission_key.includes('trade')) {
        expect(p.allowed).toBe(0);
      }
    }
  });
});
