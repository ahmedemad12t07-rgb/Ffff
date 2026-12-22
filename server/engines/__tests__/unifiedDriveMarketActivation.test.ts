import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { setOfflineBuildMode } from '../../offlineMode.ts';
import { derivEngine } from '../derivEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import { probeTwelveDataConnection, syncTwelveDataHistoricalToMarketDb } from '../twelveDataEngine.ts';
import {
  getUnifiedMarketHealth,
  getUnifiedXauusdCandles,
  getUnifiedXauusdQuote,
  syncUnifiedXauusdTimeframes,
} from '../unifiedMarketDataHub.ts';
import { loadContiguousNonDemoM15Bars } from '../group1LiveTelemetry.ts';
import { getEmp001ReadOnlyAdapters } from '../../emp001/dataValidationModule.ts';
import { inspectAndSyncMarketSources, probeExternalAdapterHandshake } from '../../emp002/dataIngestionModule.ts';
import { probeEmp003SourceConnection } from '../../emp003/reportingGovernanceAndAuditModule.ts';
import { probeEmp004Source } from '../../../emp004/src/audit/auditAndGovernanceEngine.ts';
import { ensureEmp005Database } from '../../../EMP_005_QUANT/database/repositories/sqliteEmp005Repo.ts';
import { importMarketDbToEmp005Dataset } from '../../../EMP_005_QUANT/backend/data/dataValidationAndSpecs.ts';
import { getLiveMarketAdapterStatus } from '../../../EMP_006_LIQUIDITY/backend_ts/dataEngine.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';
import { probeEmp008SourceAdapter } from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import { ensureEmp009Database } from '../../../EMP_009/src/database/db.ts';
import { probeEmp009Adapter } from '../../../EMP_009/src/adapters/macroAdapters.ts';
import { evaluateSessionAndLiquidityConditions } from '../emp010SessionEngine.ts';
import { ensureEmp011Database, getLatestMarketSnapshot } from '../../../EMP_011/database/sqliteStore.ts';
import { PaperBrokerAdapter } from '../../../EMP_013/adapters/paperBrokerAdapter.ts';
import { ensureEmp014Database } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { collectEmp014LiveAuditInputs } from '../../../EMP_014/modules/liveContextLoader.ts';
import { ensureEmp015Database, getVerifiedMarketBars } from '../../../EMP_015/repositories/sqliteEmp015Repo.ts';
import { ENV_VAR_CATALOG } from '../../../audit-intelligence/registry/institutionCatalog.ts';
import { runInstitutionalAuditScan } from '../../../audit-intelligence/scanner/institutionalScanner.ts';

const TEST_END_MS = Math.floor(Date.now() / (15 * 60_000)) * (15 * 60_000) - 15 * 60_000;

function seedIsolatedOhlcSeries(
  tf: 'M15' | 'H1' | 'H4',
  opts: { count: number; dataSource: string; isDemo: 0 | 1; basePrice?: number }
) {
  const stepMs = tf === 'M15' ? 15 * 60_000 : tf === 'H1' ? 60 * 60_000 : 4 * 60 * 60_000;
  const ins = db.prepare(
    `INSERT OR REPLACE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
     VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, 0.35, ?, ?)`
  );
  const startMs = TEST_END_MS - (opts.count - 1) * stepMs;
  let px = opts.basePrice ?? 3020;
  for (let i = 0; i < opts.count; i++) {
    const ts = startMs + i * stepMs;
    const o = Number(px.toFixed(2));
    const c = Number((o + (i % 2 === 0 ? 1.1 : -0.7)).toFixed(2));
    const h = Number((Math.max(o, c) + 0.9).toFixed(2));
    const l = Number((Math.min(o, c) - 0.8).toFixed(2));
    ins.run(tf, ts, o, h, l, c, 250 + i, opts.dataSource, opts.isDemo);
    px = c;
  }
}

describe('Institution-Wide Drive (Deriv) & Unified XAUUSD Market Data Activation', () => {
  const origEnv = { ...process.env };
  let savepointCounter = 0;
  let activeSp = '';

  beforeEach(() => {
    initDatabase();
    ensureEmp005Database();
    ensureEmp008Database();
    ensureEmp009Database();
    ensureEmp011Database();
    ensureEmp014Database();
    ensureEmp015Database();

    savepointCounter += 1;
    activeSp = `sp_unified_${savepointCounter}`;
    db.exec(`SAVEPOINT ${activeSp}`);
    setOfflineBuildMode(false, 'VITEST');
    delete process.env.TWELVE_DATA_API_KEY;
    delete process.env.INSTITUTIONAL_API_KEY;
  });

  afterEach(() => {
    process.env = { ...origEnv };
    vi.restoreAllMocks();
    if (activeSp) {
      db.exec(`ROLLBACK TO SAVEPOINT ${activeSp}; RELEASE SAVEPOINT ${activeSp};`);
      activeSp = '';
    }
  });

  it('prefers Deriv WS primary when live, falls back with truthful provenance, and marks offline mode explicitly', async () => {
    const derivTick = {
      symbol: 'XAUUSD',
      deriv_symbol: 'frxXAUUSD',
      quote: 3044.35,
      bid: 3044.1,
      ask: 3044.6,
      spread: 0.5,
      epoch: Math.floor(Date.now() / 1000),
      timestamp: new Date().toISOString(),
      dataSource: 'Deriv WebSocket (frxXAUUSD)',
      isLive: true,
      isStoredFallback: false,
      fallbackActive: false,
      latencyMs: 42,
    };

    const derivSpy = vi.spyOn(derivEngine, 'fetchLivePublicQuote').mockResolvedValueOnce(derivTick);

    const q1 = await getUnifiedXauusdQuote({ forceRefresh: true });
    expect(derivSpy).toHaveBeenCalledTimes(1);
    expect(q1.primaryProvider).toBe('DERIV_WS');
    expect(q1.primaryStatus).toBe('CONNECTED');
    expect(q1.activeProvider).toContain('Deriv WebSocket');
    expect(q1.isLive).toBe(true);
    expect(q1.fallbackActive).toBe(false);
    expect(q1.isStoredFallback).toBe(false);
    expect(q1.bid).toBe(3044.1);
    expect(q1.ask).toBe(3044.6);

    // When Deriv WS fails, transparently falls back to live Yahoo+biquote WITHOUT impersonating Deriv WS
    vi.spyOn(derivEngine, 'fetchLivePublicQuote').mockRejectedValue(new Error('Deriv Cloudflare HTTP 530'));
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue({
      symbol: 'XAUUSD',
      bid: 3042.2,
      ask: 3042.6,
      mid: 3042.4,
      spread: 0.4,
      last: 3042.4,
      open: null,
      high: null,
      low: null,
      previousClose: null,
      change: null,
      changePct: null,
      cached: false,
      keySource: 'FREE_DUAL_YAHOO_BIQUOTE',
      timestamp: new Date().toISOString(),
      dataSource: 'Yahoo Finance (GC=F) + biquote.io (Live Dual-Source)',
      isLive: true,
      isStoredFallback: false,
      dualSourceConfirmed: true,
      latencyMs: 110,
    });

    const q2 = await getUnifiedXauusdQuote({ forceRefresh: true });
    expect(q2.primaryProvider).toBe('DERIV_WS');
    expect(q2.primaryStatus).toBe('UNAVAILABLE_FALLBACK_ACTIVE');
    expect(q2.activeProvider).not.toContain('Deriv WebSocket');
    expect(q2.dataSource).not.toContain('Deriv WebSocket');
    expect(q2.isLive).toBe(true);
    expect(q2.fallbackActive).toBe(true);
    expect(q2.isStoredFallback).toBe(false);
    expect(q2.derivError).toContain('530');

    // In OFFLINE_BUILD_MODE, never claims isLive=true
    setOfflineBuildMode(true, 'VITEST');
    const qOffline = await getUnifiedXauusdQuote({ forceRefresh: true });
    expect(qOffline.primaryStatus).toBe('OFFLINE_MODE');
    expect(qOffline.isLive).toBe(false);
    expect(qOffline.isStoredFallback).toBe(true);
  });

  it('never leaks stored fallback or DEMO bars into live OHLC queries and strips 1-tick biquote.io artifacts', () => {
    db.prepare(`DELETE FROM market_data`).run();
    seedIsolatedOhlcSeries('M15', { count: 90, dataSource: 'Yahoo Finance (GC=F XAUUSD)', isDemo: 0, basePrice: 3010 });
    seedIsolatedOhlcSeries('H1', { count: 70, dataSource: 'Yahoo Finance (GC=F XAUUSD)', isDemo: 0, basePrice: 3005 });
    seedIsolatedOhlcSeries('H4', { count: 65, dataSource: 'Yahoo Finance (GC=F XAUUSD)', isDemo: 0, basePrice: 2995 });
    // Inject DEMO series and 1-tick biquote artifact that previously polluted market_data
    seedIsolatedOhlcSeries('M15', { count: 40, dataSource: 'DEMO_SIMULATED_FEED', isDemo: 1, basePrice: 2650 });
    const latestLiveTs = TEST_END_MS;
    db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', 'M15', ?, 3099, 3099, 3099, 3099, 1, 0.35, 'biquote.io (XAUUSD)', 0)`
    ).run(latestLiveTs + 60_000);

    const m15 = getUnifiedXauusdCandles('M15', { limit: 120, mode: 'LIVE' });
    expect(m15.bars.length).toBe(90);
    expect(m15.mode).toBe('LIVE');
    expect(m15.dataSource).toBe('Yahoo Finance (GC=F XAUUSD)');
    expect(m15.bars.every((b) => b.data_source === 'Yahoo Finance (GC=F XAUUSD)')).toBe(true);
    expect(m15.bars.some((b) => b.data_source?.includes('biquote'))).toBe(false);
    expect(m15.isMonotonic).toBe(true);
    expect(m15.hasDuplicateTimestamps).toBe(false);

    // Group1 telemetry, EMP-005, EMP-014, EMP-015 all stay strictly single-source & non-demo
    const g1Bars = loadContiguousNonDemoM15Bars(100);
    expect(g1Bars.length).toBe(90);
    expect(g1Bars.every((b) => b.data_source === 'Yahoo Finance (GC=F XAUUSD)')).toBe(true);

    const emp005Ds = importMarketDbToEmp005Dataset('M15', 'VITEST', 'SUPER ADMIN');
    expect(emp005Ds.datasetId).toMatch(/^E5DS-M15-/);
    const emp5Row = db
      .prepare(`SELECT candle_count, origin_tag FROM emp005_datasets WHERE dataset_id = ?`)
      .get(emp005Ds.datasetId) as { candle_count: number; origin_tag: string };
    expect(emp5Row.candle_count).toBe(90);
    expect(emp5Row.origin_tag).toBe('REAL_MARKET_DATA');

    const emp014Inputs = collectEmp014LiveAuditInputs({ evidenceList: [], claims: [], findings: [] });
    expect(emp014Inputs.marketAnalysis.m15?.barCount).toBe(60);
    expect(emp014Inputs.marketAnalysis.h1?.barCount).toBe(60);
    expect(emp014Inputs.marketAnalysis.h4?.barCount).toBe(60);
    expect(emp014Inputs.datasets.length).toBe(3);

    const emp015Bars = getVerifiedMarketBars('M15');
    expect(emp015Bars.length).toBe(90);
    expect(emp015Bars.every((b) => b.dataClassification === 'VERIFIED_MARKET_DATA')).toBe(true);

    // EMP-011 latest snapshot prioritizes real non-demo latest_xauusd_quote
    const freshTs = new Date().toISOString();
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'VITEST', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      JSON.stringify({
        symbol: 'XAUUSD',
        bid: 3045.1,
        ask: 3045.45,
        mid: 3045.28,
        spread: 0.35,
        timestamp: freshTs,
        dataSource: 'Deriv WebSocket (frxXAUUSD)',
      }),
      freshTs
    );
    const emp011Snap = getLatestMarketSnapshot();
    expect(emp011Snap).not.toBeNull();
    expect(emp011Snap!.isDemo).toBe(false);
    expect(Number(emp011Snap!.bid)).toBe(3045.1);
    expect(Number(emp011Snap!.ask)).toBe(3045.45);
    expect(Number(emp011Snap!.spreadPoints)).toBe(35);
  });

  it('operates EMP-001..EMP-015, MGR-001..MGR-004, CEO-001 cleanly on unified feed WITHOUT TWELVE_DATA_API_KEY', async () => {
    db.prepare(`DELETE FROM market_data`).run();
    seedIsolatedOhlcSeries('M15', { count: 90, dataSource: 'Yahoo Finance (GC=F XAUUSD)', isDemo: 0, basePrice: 3010 });
    seedIsolatedOhlcSeries('H1', { count: 60, dataSource: 'Yahoo Finance (GC=F XAUUSD)', isDemo: 0, basePrice: 3005 });
    seedIsolatedOhlcSeries('H4', { count: 50, dataSource: 'Yahoo Finance (GC=F XAUUSD)', isDemo: 0, basePrice: 2995 });

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE connectivity_checks SET connection_status = 'CONNECTED', health_status = 'HEALTHY', data_freshness = 'YAHOO_GC_F_LIVE', updated_at = ?
       WHERE service_key IN ('market_data_api', 'historical_data_api')`
    ).run(nowIso);
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'VITEST', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(
      JSON.stringify({
        symbol: 'XAUUSD',
        bid: 3048.1,
        ask: 3048.4,
        mid: 3048.25,
        spread: 0.3,
        timestamp: nowIso,
        dataSource: 'Yahoo Finance (GC=F) + biquote.io',
      }),
      nowIso
    );

    vi.spyOn(derivEngine, 'fetchLivePublicQuote').mockRejectedValue(new Error('Deriv HTTP 530'));
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue({
      symbol: 'XAUUSD',
      bid: 3048.1,
      ask: 3048.4,
      mid: 3048.25,
      spread: 0.3,
      last: 3048.25,
      open: null,
      high: null,
      low: null,
      previousClose: null,
      change: null,
      changePct: null,
      cached: false,
      keySource: 'FREE_DUAL_YAHOO_BIQUOTE',
      timestamp: nowIso,
      dataSource: 'Yahoo Finance (GC=F) + biquote.io (Live Dual-Source)',
      isLive: true,
      dualSourceConfirmed: true,
      latencyMs: 95,
    });
    vi.spyOn(freeGoldFeed, 'probeFreeMarketConnectivity').mockResolvedValue({
      connected: true,
      provider: 'Yahoo Finance (GC=F)',
      latencyMs: 90,
    });
    vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockImplementation(async (tf = 'M15') => ({
      connected: true,
      timeframe: tf,
      candlesImported: tf === 'M15' ? 90 : tf === 'H1' ? 60 : 50,
      latestPrice: 3048.25,
      changePct: 0.12,
      latencyMs: 85,
      dataSource: 'Yahoo Finance (GC=F XAUUSD)',
    }));

    // Twelve Data engine treats missing key as optional standby when unified hub is active
    const tdSync = await syncTwelveDataHistoricalToMarketDb('M15', 100);
    expect(tdSync.connected).toBe(false);
    expect(tdSync.dataSource).toBe('TWELVE_DATA_UNCONFIGURED');
    expect(tdSync.error).toContain('اختياري');
    const tdProbe = await probeTwelveDataConnection();
    expect(tdProbe.configured).toBe(false);
    const emp3TdRow = db.prepare(`SELECT connection_status FROM emp003_market_sources WHERE source_id = 'EMP3-SRC-TWELVEDATA'`).get() as { connection_status: string };
    expect(emp3TdRow.connection_status).toBe('OPTIONAL_STANDBY');

    // EMP-001 read-only adapter exposes ADAPTER-DRIVE-UNIFIED as READ_ONLY with executionAllowed: false
    const emp1Adapters = getEmp001ReadOnlyAdapters();
    const driveAdapter = emp1Adapters.find((a) => a.adapterId === 'ADAPTER-DRIVE-UNIFIED');
    expect(driveAdapter).toBeDefined();
    expect(driveAdapter?.mode).toBe('READ_ONLY');
    expect(driveAdapter?.executionAllowed).toBe(false);
    expect(driveAdapter?.connectionStatus).toBe('CONNECTED_UNIFIED_LIVE');

    // EMP-002 connects SRC-MARKET-API-RO via unified hub while leaving SRC-MT5-RO contract honest
    const emp2Sources = inspectAndSyncMarketSources();
    const emp2MarketApi = emp2Sources.find((s) => s.source_id === 'SRC-MARKET-API-RO');
    expect(emp2MarketApi?.connection_status).toBe('CONNECTED_LIVE');
    const emp2Probe = probeExternalAdapterHandshake('SRC-MARKET-API-RO');
    expect(emp2Probe.connection_status).toBe('CONNECTED_LIVE');

    // EMP-003 probes EMP3-SRC-TWELVEDATA cleanly via unified hub
    const emp3Probe = await probeEmp003SourceConnection('EMP3-SRC-TWELVEDATA');
    expect(emp3Probe.connection_status).toBe('CONNECTED_LIVE');

    // EMP-004 probes EMP4-SRC-INSTITUTIONAL & EMP4-SRC-DERIV truthfully
    const emp4Inst = (await probeEmp004Source('EMP4-SRC-INSTITUTIONAL')) as { connection_status: string };
    expect(emp4Inst.connection_status).toBe('CONNECTED_LIVE');
    const emp4Deriv = (await probeEmp004Source('EMP4-SRC-DERIV')) as { connection_status: string };
    expect(emp4Deriv.connection_status).toBe('STANDBY_FALLBACK_ACTIVE');

    // EMP-006 live adapter reflects unified hub without Twelve Data key
    const emp6Status = getLiveMarketAdapterStatus();
    expect(emp6Status.connected).toBe(true);
    expect(emp6Status.status).toBe('CONNECTED_UNIFIED_HUB');

    // EMP-008 LICENSED_XAUUSD_PROVIDER resolves via unified hub
    const emp8Probe = await probeEmp008SourceAdapter('LICENSED_XAUUSD_PROVIDER', 'VITEST', 'SUPER ADMIN');
    expect(emp8Probe.evaluatedStatus).toBe('CONNECTED');
    expect(emp8Probe.httpStatus).toBe(200);

    // EMP-009 SRC-MARKET ingests XAUUSD_SPOT via unified hub without TWELVE_DATA_API_KEY
    const emp9Probe = await probeEmp009Adapter('SRC-MARKET', 'VITEST', 'SUPER ADMIN');
    expect(emp9Probe.outcome).toBe('SUCCESS');
    expect(emp9Probe.connectionStatus).toBe('CONNECTED');

    // EMP-010 session engine builds snapshot from unified stored quote
    const emp10Eval = evaluateSessionAndLiquidityConditions({
      nowMs: Date.parse('2026-12-22T14:00:00Z'),
      persistSnapshot: false,
    });
    expect(emp10Eval.spreadUsd).toBe(0.3);
    expect(emp10Eval.tradeEligibility).toBe('ALLOW');

    // EMP-013 PaperBrokerAdapter calculates true staleness
    const paper = new PaperBrokerAdapter();
    const freshSnap = await paper.getMarketSnapshot();
    expect(freshSnap.stale).toBe(false);
    expect(freshSnap.spreadPoints).toBe(30);

    const oldIso = new Date(Date.now() - 10 * 60_000).toISOString();
    db.prepare(`UPDATE institution_settings SET value_json = ?, updated_at = ? WHERE key = 'latest_xauusd_quote'`).run(
      JSON.stringify({
        symbol: 'XAUUSD',
        bid: 3048.1,
        ask: 3048.4,
        mid: 3048.25,
        spread: 0.3,
        timestamp: oldIso,
        dataSource: 'Yahoo Finance (GC=F)',
      }),
      oldIso
    );
    const staleSnap = await paper.getMarketSnapshot();
    expect(staleSnap.stale).toBe(true);

    // Sync unified 3 timeframes works cleanly
    const syncRes = await syncUnifiedXauusdTimeframes({ timeframes: ['M15', 'H1', 'H4'], count: 120 });
    expect(syncRes.allConnected).toBe(true);
    expect(syncRes.offlineMode).toBe(false);
    expect(syncRes.sourceConsistentAcrossCore).toBe(true);

    const health = getUnifiedMarketHealth();
    expect(health.timeframes.M15.candleCount).toBeGreaterThanOrEqual(90);
    expect(health.timeframes.H1.candleCount).toBeGreaterThanOrEqual(60);
    expect(health.timeframes.H4.candleCount).toBeGreaterThanOrEqual(50);

    // Audit intelligence marks TWELVE_DATA_API_KEY optional & keeps protected baseline intact
    expect(ENV_VAR_CATALOG.TWELVE_DATA_API_KEY.requiredForLive).toBe(false);
    const scan = runInstitutionalAuditScan('QUICK');
    const rcConn = scan.rootCauses.find((r) => r.findingId === 'RC-CONNECTIVITY-STANDBY');
    if (rcConn) {
      expect(rcConn.blockingRequirements).not.toContain('TWELVE_DATA_API_KEY');
    }
    expect(['VERIFIED_INTACT', 'BASELINE_INITIALIZED']).toContain(scan.protectionIntegrity.status);
    expect(scan.protectionIntegrity.changedFiles).toEqual([]);
  });
});
