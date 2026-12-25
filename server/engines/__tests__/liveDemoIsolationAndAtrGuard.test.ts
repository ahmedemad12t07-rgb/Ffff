import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';
import {
  approveEmergencyRecovery,
  ensureEmp011Database,
} from '../../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { setOfflineBuildMode } from '../../offlineMode.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import { ensureDemoAccountReady } from '../demoTradingEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import { derivEngine } from '../derivEngine.ts';
import {
  analyzeTimeframeStructure,
  computeGuardedAtr14,
  fetchIsolatedMarketBars,
  generateExplicitDemoCandles,
  importCsvCandles,
  type CandleBar,
} from '../marketEngine.ts';
import {
  analyzeMultiTimeframeWithConflict,
  runSpecialistEmp004,
  validateMarketDataQuality,
} from '../marketIntelligenceEngine.ts';
import { runQuantitativeBacktest } from '../backtestEngine.ts';
import { evaluateOpportunityProtocol, auditStrategyDataIntegrity } from '../strategyDirectorEngine.ts';
import { evaluateUnifiedPreExecutionGate } from '../preExecutionGate.ts';
import { AUTO_DEFAULT_LOTS, runMasterAutonomousCycle } from '../autonomousLoopEngine.ts';
import { getRiskProfile } from '../riskEngine.ts';

const TUESDAY_SESSION_MS = Date.parse('2026-12-15T14:00:00.000Z');

function seedSeries(
  tf: 'M5' | 'M15' | 'H1' | 'H4',
  opts: {
    count: number;
    endMs: number;
    basePrice: number;
    dataSource: string;
    isDemo: 0 | 1;
    trendStep?: number;
  }
) {
  const stepMs =
    tf === 'M5' ? 5 * 60_000 : tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
  const ins = db.prepare(
    `INSERT OR REPLACE INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, 150, 0.35, ?, ?)`
  );
  const tx = db.transaction(() => {
    let px = opts.basePrice;
    for (let i = 0; i < opts.count; i++) {
      const ts = opts.endMs - (opts.count - 1 - i) * stepMs;
      const move = (opts.trendStep ?? 0.6) + (i % 3 === 0 ? -0.35 : 0.45);
      const open = Number(px.toFixed(2));
      const close = Number((open + move).toFixed(2));
      const high = Number((Math.max(open, close) + 2.4).toFixed(2));
      const low = Number((Math.min(open, close) - 2.1).toFixed(2));
      ins.run(tf, ts, open, high, low, close, opts.dataSource, opts.isDemo);
      px = close;
    }
  });
  tx();
}

function makeLiveQuote(nowMs: number): freeGoldFeed.LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: 4510.0,
    ask: 4510.35,
    mid: 4510.18,
    spread: 0.35,
    last: 4510.18,
    open: 4505.0,
    high: 4512.0,
    low: 4503.0,
    previousClose: 4502.0,
    change: 8.18,
    changePct: 0.18,
    timestamp: new Date(nowMs - 4_000).toISOString(),
    latencyMs: 20,
    dataSource: 'Deriv WebSocket (frxXAUUSD)',
    keySource: 'DERIV_PUBLIC_WS',
    cached: false,
    isLive: true,
    isStoredFallback: false,
    ageSeconds: 4,
    staleReason: null,
    dualSourceConfirmed: true,
  };
}

describe('LIVE vs DEMO/CSV Isolation, H4 Sync Homogeneity & Guarded ATR14', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(TUESDAY_SESSION_MS));
    ensureEmp008Database();
    ensureEmp011Database();
    ensureEmp014Database();
    ensureDemoAccountReady(10000);
    setOfflineBuildMode(false, 'SYSTEM');
    approveEmergencyRecovery({
      actorId: 'TEST-ISOLATION',
      actorRole: 'ADMIN',
      reason: 'Reset isolated state',
      verifiedConditions: ['CLEAN'],
    });
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    db.prepare(`UPDATE audit_findings SET status = 'CLOSED' WHERE status = 'OPEN'`).run();
    db.prepare(`UPDATE mgr4_findings SET closure_status = 'VERIFIED_FIXED' WHERE closure_status != 'VERIFIED_FIXED'`).run();
    db.prepare(`UPDATE emp014_audit_findings SET status = 'CLOSED' WHERE status != 'CLOSED'`).run();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('strictly isolates LIVE from DEMO and CSV_HISTORICAL_UPLOAD without falling back to DEMO when LIVE is missing', async () => {
    // Seed 180 DEMO bars + 60 CSV bars on H4/H1/M15, ZERO LIVE bars
    for (const tf of ['M15', 'H1', 'H4'] as const) {
      generateExplicitDemoCandles(tf);
    }
    const csvLines = ['timestamp,open,high,low,close,volume'];
    for (let i = 0; i < 60; i++) {
      const ts = TUESDAY_SESSION_MS - (1000 - i) * 15 * 60_000;
      const o = 2800 + i * 0.5;
      csvLines.push(`${ts},${o},${o + 2},${o - 2},${o + 0.4},500`);
    }
    importCsvCandles('M15', csvLines.join('\n'));

    // Operational LIVE readers must NEVER pull DEMO or CSV rows
    expect(fetchIsolatedMarketBars('M15', 240, { mode: 'LIVE' })).toHaveLength(0);
    expect(fetchIsolatedMarketBars('H4', 240, { mode: 'LIVE' })).toHaveLength(0);

    const h4Live = analyzeTimeframeStructure('H4');
    expect(h4Live.available).toBe(false);
    expect(h4Live.isDemo).toBe(false);
    expect(h4Live.atr14).toBeNull();
    expect(h4Live.dataSource).toBe('MARKET DATA UNAVAILABLE');

    const qH4 = validateMarketDataQuality('H4');
    expect(qH4.available).toBe(false);
    expect(qH4.status).toBe('DATA UNAVAILABLE');

    const emp004Live = runSpecialistEmp004('M15');
    expect(emp004Live.status).toBe('DATA UNAVAILABLE');
    expect(emp004Live.atr14).toBeNull();

    // Explicit DEMO and ARCHIVE reads still access preserved rows cleanly
    expect(fetchIsolatedMarketBars('H4', 240, { mode: 'DEMO' }).length).toBeGreaterThanOrEqual(180);
    expect(fetchIsolatedMarketBars('M15', 240, { mode: 'ARCHIVE' }).length).toBeGreaterThanOrEqual(60);

    // Pre-execution gate and autonomous cycle must refuse signals when LIVE bars are missing
    const gate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 90,
      quote: makeLiveQuote(TUESDAY_SESSION_MS),
      nowMs: TUESDAY_SESSION_MS,
      requestedLots: AUTO_DEFAULT_LOTS,
      autonomousMode: true,
    });
    expect(gate.allowed).toBe(false);
    expect(gate.finalSignal).toBe('WAIT');
    expect(gate.blockReasons.some((b) => b.code === 'MGR002_DATA_UNAVAILABLE')).toBe(true);

    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(makeLiveQuote(TUESDAY_SESSION_MS));
    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockImplementation(async (tf) => ({
      connected: false,
      timeframe: tf as freeGoldFeed.SupportedGoldTimeframe,
      candlesImported: 0,
      latestPrice: null,
      changePct: null,
      dataSource: 'UNAVAILABLE',
      latencyMs: 5,
      error: 'Feed offline',
    }));
    vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue([] as any);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.signal).toBe('WAIT');
    expect(cycle.trade_executed).toBe(0);
  });

  it('prevents 80 LIVE + 160 DEMO H4 mixing incident and rejects stale LIVE bars without DEMO fallback', () => {
    // Replicate exact Render incident: 180 DEMO bars at $2642.5 + only 80 LIVE H4 bars at $4500
    generateExplicitDemoCandles('H4');
    seedSeries('H4', {
      count: 80,
      endMs: TUESDAY_SESSION_MS,
      basePrice: 4450,
      dataSource: 'Yahoo Finance (GC=F) + biquote.io',
      isDemo: 0,
    });

    const h4Live = analyzeTimeframeStructure('H4');
    expect(h4Live.available).toBe(true);
    expect(h4Live.isDemo).toBe(false);
    expect(h4Live.dataSource).toBe('Yahoo Finance (GC=F) + biquote.io');
    expect(h4Live.atr14).not.toBeNull();
    expect(h4Live.atr14!).toBeLessThan(30); // Clean ATR, NOT poisoned 305.66

    // Stale LIVE bars (>48h old on weekday) must return DATA UNAVAILABLE, never DEMO fallback
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = 'M15'`).run();
    generateExplicitDemoCandles('M15');
    seedSeries('M15', {
      count: 60,
      endMs: TUESDAY_SESSION_MS - 10 * 60 * 60_000, // 10h old on Tuesday (>180m M15 threshold)
      basePrice: 4480,
      dataSource: 'Deriv WebSocket (frxXAUUSD)',
      isDemo: 0,
    });
    const staleM15 = analyzeTimeframeStructure('M15');
    expect(staleM15.available).toBe(false);
    expect(staleM15.isDemo).toBe(false);
    expect(staleM15.atr14).toBeNull();
    expect(staleM15.atrStatus).toBe('STALE_DATA');
  });

  it('rejects mixed sources, mixed DEMO/LIVE, OHLC corruption, duplicate ts, and abnormal jumps in ATR14 guard', () => {
    const cleanBars: CandleBar[] = Array.from({ length: 20 }, (_, i) => ({
      ts: TUESDAY_SESSION_MS - (19 - i) * 15 * 60_000,
      open: 4500 + i * 0.5,
      high: 4502.5 + i * 0.5,
      low: 4498.5 + i * 0.5,
      close: 4500.4 + i * 0.5,
      volume: 100,
      spread: 0.35,
      data_source: 'Deriv WebSocket (frxXAUUSD)',
      is_demo: 0,
    }));

    const validAtr = computeGuardedAtr14(cleanBars, 'M15');
    expect(validAtr.valid).toBe(true);
    expect(validAtr.status).toBe('VALID');
    expect(validAtr.atr14).toBeCloseTo(4.0, 1);

    // 1. Cross-source mixing inside 14-bar window (Yahoo -> Deriv)
    const mixedSourceBars = cleanBars.map((b, i) =>
      i < 10 ? { ...b, data_source: 'Yahoo Finance (GC=F)' } : b
    );
    const mixedRes = computeGuardedAtr14(mixedSourceBars, 'M15');
    expect(mixedRes.valid).toBe(false);
    expect(mixedRes.atr14).toBeNull();
    expect(mixedRes.status).toBe('MIXED_DATA_SOURCES');

    // 2. DEMO + LIVE jump ($2642.5 -> $4500 producing 305+ unguarded ATR)
    const demoJumpBars: CandleBar[] = cleanBars.map((b, i) =>
      i < 12
        ? { ...b, open: 2642.5, high: 2645, low: 2640, close: 2642.5, data_source: 'DEMO SYNTHETIC DATASET', is_demo: 1 }
        : b
    );
    const emp004Jump = runSpecialistEmp004('M15', demoJumpBars);
    expect(emp004Jump.atr14).toBeNull();
    expect(emp004Jump.volatilityClassification).toBe('UNKNOWN');
    expect(emp004Jump.status).toBe('DEGRADED_QUALITY');

    // 3. Same source but extreme unphysical price chasm ($4500 -> $4800 between consecutive M15 candles)
    const gapBars = cleanBars.map((b, i) =>
      i === 18 ? { ...b, open: 4820, high: 4825, low: 4815, close: 4822 } : b
    );
    const gapRes = computeGuardedAtr14(gapBars, 'M15');
    expect(gapRes.valid).toBe(false);
    expect(gapRes.atr14).toBeNull();
    expect(gapRes.status).toBe('ABNORMAL_PRICE_GAP');

    // 4. Duplicate timestamp & corrupt OHLC
    const dupBars = cleanBars.map((b, i) => (i === 17 ? { ...b, ts: cleanBars[16].ts } : b));
    expect(computeGuardedAtr14(dupBars, 'M15').status).toBe('DUPLICATE_TIMESTAMP');
    const corruptBars = cleanBars.map((b, i) => (i === 17 ? { ...b, high: 4490, low: 4510 } : b));
    expect(computeGuardedAtr14(corruptBars, 'M15').status).toBe('CORRUPT_OHLC');
  });

  it('detects cross-timeframe source mismatch across M15/H1/H4 and syncs H4 with >= 240 candles safely', async () => {
    // M15 & H1 on Deriv Spot, H4 on Yahoo GC=F futures -> SOURCE_MISMATCH_CONFLICT
    seedSeries('M15', { count: 60, endMs: TUESDAY_SESSION_MS, basePrice: 4500, dataSource: 'Deriv WebSocket (frxXAUUSD)', isDemo: 0 });
    seedSeries('H1', { count: 60, endMs: TUESDAY_SESSION_MS, basePrice: 4490, dataSource: 'Deriv WebSocket (frxXAUUSD)', isDemo: 0 });
    seedSeries('H4', { count: 60, endMs: TUESDAY_SESSION_MS, basePrice: 4470, dataSource: 'Yahoo Finance (GC=F) + biquote.io', isDemo: 0 });

    const mtfMismatch = analyzeMultiTimeframeWithConflict();
    expect(mtfMismatch.allAvailable).toBe(true);
    expect(mtfMismatch.sourceConsistent).toBe(false);
    expect(mtfMismatch.conflictStatus).toBe('SOURCE_MISMATCH_CONFLICT');

    // Ensure opportunity protocol rejects non-homogeneous timeframes
    const opp = evaluateOpportunityProtocol('STRAT-001', 'M15', 'CEO-001', 'CEO') as { verdict: string };
    expect(opp.verdict).toContain('NO TRADE');

    // Verify syncFreeGoldCandlesToDb deduplicates repeated ts and preserves existing CSV/DEMO rows
    importCsvCandles(
      'H4',
      `${TUESDAY_SESSION_MS - 4 * 60 * 60_000},2700,2705,2695,2702,200\n${TUESDAY_SESSION_MS},2702,2708,2699,2706,250`
    );
    generateExplicitDemoCandles('H4');
    const h4DemoBefore = (
      db.prepare(`SELECT COUNT(*) as cnt FROM market_data WHERE timeframe = 'H4' AND is_demo = 1`).get() as { cnt: number }
    ).cnt;
    const h4CsvBefore = (
      db.prepare(`SELECT COUNT(*) as cnt FROM market_data WHERE timeframe = 'H4' AND data_source = 'CSV_HISTORICAL_UPLOAD'`).get() as { cnt: number }
    ).cnt;

    const dupTs1 = TUESDAY_SESSION_MS - 4 * 60 * 60_000;
    const mockDerivCandles = Array.from({ length: 241 }, (_, i) => {
      const ts = i === 238 ? dupTs1 : TUESDAY_SESSION_MS - (240 - i) * 4 * 60 * 60_000;
      return {
        ts,
        timestamp_utc: new Date(ts).toISOString(),
        open: 4400 + i * 0.4,
        high: 4404 + i * 0.4,
        low: 4398 + i * 0.4,
        close: 4401 + i * 0.4,
        volume: 100,
      };
    });
    vi.spyOn(derivEngine, 'fetchLiveCandles').mockResolvedValue({
      candles: mockDerivCandles,
      latencyMs: 12,
      source: 'Deriv WebSocket (frxXAUUSD)',
      excludedIncompleteCount: 0,
      excludedInvalidCount: 0,
    });

    const syncRes = await freeGoldFeed.syncFreeGoldCandlesToDb('H4', 241);
    expect(syncRes.connected).toBe(true);
    expect(syncRes.candlesImported).toBe(240); // deduplicated 241 incoming (dupTs1) cleanly to 240 unique H4 candles

    // Preserve DEMO & CSV records completely, and verify auditStrategyDataIntegrity never deletes them
    initDatabase();
    auditStrategyDataIntegrity('H4', { allowDemoData: false });

    const h4DemoAfter = (
      db.prepare(`SELECT COUNT(*) as cnt FROM market_data WHERE timeframe = 'H4' AND is_demo = 1`).get() as { cnt: number }
    ).cnt;
    const h4CsvAfter = (
      db.prepare(`SELECT COUNT(*) as cnt FROM market_data WHERE timeframe = 'H4' AND data_source = 'CSV_HISTORICAL_UPLOAD'`).get() as { cnt: number }
    ).cnt;
    expect(h4DemoAfter).toBe(h4DemoBefore);
    expect(h4CsvAfter).toBe(h4CsvBefore);

    // Homogenous M15/H1/H4 resolves conflictStatus to NO_CONFLICT
    const mtfClean = analyzeMultiTimeframeWithConflict();
    expect(mtfClean.sourceConsistent).toBe(true);
    expect(mtfClean.conflictStatus).not.toBe('SOURCE_MISMATCH_CONFLICT');
    expect(mtfClean.conflictStatus).not.toBe('INCOMPLETE_TIMEFRAMES');
  });

  it('preserves DEMO and CSV support in runQuantitativeBacktest while keeping MGR-003 limits intact', () => {
    // 1. Backtest with DEMO data (allowDemoData: true)
    generateExplicitDemoCandles('M15');
    const demoBt = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-001',
        timeframe: 'M15',
        testType: 'In-Sample',
        initialBalance: 10000,
        accountType: 'DEMO',
        spreadPips: 2.2,
        commissionPerLot: 0,
        slippagePips: 0.5,
        allowDemoData: true,
      },
      'TEST-USER',
      'ANALYST'
    ) as { is_demo: number };
    expect(demoBt).toBeDefined();
    expect(demoBt.is_demo).toBe(1);

    // 2. Backtest with CSV historical data (allowDemoData: false)
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = 'M15'`).run();
    const csvRows = ['timestamp,open,high,low,close,volume'];
    let px = 2900;
    for (let i = 0; i < 80; i++) {
      const ts = TUESDAY_SESSION_MS - (200 - i) * 15 * 60_000;
      const move = Math.sin(i / 4) * 3.2 + 0.35;
      const o = px;
      const c = Number((o + move).toFixed(2));
      const h = Number((Math.max(o, c) + 1.5).toFixed(2));
      const l = Number((Math.min(o, c) - 1.5).toFixed(2));
      csvRows.push(`${ts},${o},${h},${l},${c},900`);
      px = c;
    }
    importCsvCandles('M15', csvRows.join('\n'));
    vi.setSystemTime(TUESDAY_SESSION_MS + 1000);

    const csvBt = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-001',
        timeframe: 'M15',
        testType: 'In-Sample',
        initialBalance: 10000,
        accountType: 'DEMO',
        spreadPips: 2.2,
        commissionPerLot: 0,
        slippagePips: 0.5,
        allowDemoData: false,
      },
      'TEST-USER',
      'ANALYST'
    ) as { is_demo: number };
    expect(csvBt).toBeDefined();
    expect(csvBt.is_demo).toBe(0);

    // 3. MGR-003 core risk profile limits remain unchanged
    const rp = getRiskProfile();
    expect(rp.max_risk_per_trade_pct).toBeGreaterThan(0);
    expect(rp.max_daily_drawdown_pct).toBeGreaterThan(0);
    expect(rp.max_total_drawdown_pct).toBeGreaterThan(0);
  });
});
