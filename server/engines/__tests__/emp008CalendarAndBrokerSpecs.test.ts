import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db.ts';
import { setOfflineBuildMode } from '../../offlineMode.ts';
import { ensureEmp008Database } from '../../../EMP_008_NEWS/backend/db.ts';
import * as sourceAdapters from '../../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import {
  approveEmergencyRecovery,
  ensureEmp011Database,
} from '../../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database } from '../../../EMP_014/repositories/sqliteEmp014Repo.ts';
import * as connectivityProbe from '../connectivityProbeEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import { ensureDemoAccountReady, openDemoTrade } from '../demoTradingEngine.ts';
import { runExtremeScenarioStressSuite } from '../riskDirectorEngine.ts';
import {
  evaluateEmp008ActiveNewsRisk,
  evaluateUnifiedPreExecutionGate,
} from '../preExecutionGate.ts';
import { runMasterAutonomousCycle } from '../autonomousLoopEngine.ts';

const LONDON_NY_OVERLAP_MS = Date.parse('2026-12-15T14:00:00.000Z');

const VALID_BROKER_SPECS = {
  broker_contract_size: 100,
  broker_tick_size: 0.01,
  broker_tick_value: 1,
  broker_leverage: 100,
  broker_min_lot: 0.01,
  broker_lot_step: 0.01,
  broker_max_lot: 50,
};

function buildLiveQuote(
  nowMs: number,
  overrides: Partial<freeGoldFeed.LiveGoldQuote> = {}
): freeGoldFeed.LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: 3705.0,
    ask: 3705.35,
    mid: 3705.18,
    spread: 0.35,
    last: 3705.18,
    open: 3700.0,
    high: 3706.0,
    low: 3699.0,
    previousClose: 3698.0,
    change: 7.18,
    changePct: 0.19,
    timestamp: new Date(nowMs - 5_000).toISOString(),
    latencyMs: 25,
    dataSource: 'Deriv WebSocket (frxXAUUSD)',
    keySource: 'DERIV_PUBLIC_WS',
    cached: false,
    isLive: true,
    isStoredFallback: false,
    ageSeconds: 5,
    staleReason: null,
    dualSourceConfirmed: true,
    ...overrides,
  };
}

function seedTrendCandles(nowMs: number) {
  db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
  const insert = db.prepare(
    `INSERT INTO market_data (
       symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo
     ) VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, 0.35, 'Deriv WebSocket (frxXAUUSD)', 0)`
  );
  const timeframes = [
    { tf: 'M15', stepMs: 15 * 60_000, count: 65, stepPrice: 0.45 },
    { tf: 'H1', stepMs: 60 * 60_000, count: 65, stepPrice: 0.7 },
    { tf: 'H4', stepMs: 4 * 60 * 60_000, count: 65, stepPrice: 1.0 },
  ];
  const tx = db.transaction(() => {
    for (const cfg of timeframes) {
      for (let i = 0; i < cfg.count; i++) {
        const ts = nowMs - (cfg.count - 1 - i) * cfg.stepMs;
        const base = 3705 - (cfg.count - 1 - i) * cfg.stepPrice * 1.4;
        const wave = i % 3 === 0 ? -1.4 : 2.1;
        let open = Number((base - wave * 0.4).toFixed(2));
        let close = Number((base + (i % 3 === 0 ? -0.9 : 2.3)).toFixed(2));
        let high = Number((Math.max(open, close) + 3.2).toFixed(2));
        let low = Number((Math.min(open, close) - 3.1).toFixed(2));
        if (i === cfg.count - 1) {
          open = 3703.2;
          close = 3709.5;
          high = 3711.2;
          low = 3702.8;
        }
        insert.run(cfg.tf, ts, open, high, low, close, 100 + i);
      }
    }
    const quoteIso = new Date(nowMs - 5_000).toISOString();
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'SYSTEM', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(JSON.stringify({ mid: 3705.18, bid: 3705.0, ask: 3705.35, timestamp: quoteIso }), quoteIso);
  });
  tx();
}

function writeCalendarSyncState(state: sourceAdapters.Emp008CalendarSyncState) {
  db.prepare(
    `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, 'EMP-008', ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(
    sourceAdapters.EMP008_CALENDAR_SYNC_STATE_KEY,
    JSON.stringify(state),
    state.lastAttemptAt || new Date(LONDON_NY_OVERLAP_MS).toISOString()
  );
}

function setBrokerSpecs(overrides: Partial<Record<keyof typeof VALID_BROKER_SPECS, number | null>>) {
  const merged = { ...VALID_BROKER_SPECS, ...overrides };
  db.prepare(
    `UPDATE risk_profiles
     SET broker_contract_size = ?,
         broker_tick_size = ?,
         broker_tick_value = ?,
         broker_leverage = ?,
         broker_min_lot = ?,
         broker_lot_step = ?,
         broker_max_lot = ?
     WHERE id = 'DEFAULT-RISK'`
  ).run(
    merged.broker_contract_size,
    merged.broker_tick_size,
    merged.broker_tick_value,
    merged.broker_leverage,
    merged.broker_min_lot,
    merged.broker_lot_step,
    merged.broker_max_lot
  );
}

function mockMarketFeeds(nowMs: number) {
  const quote = buildLiveQuote(nowMs);
  vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockResolvedValue(quote);
  vi.spyOn(freeGoldFeed, 'syncFreeGoldCandlesToDb').mockImplementation(async (tf) => ({
    connected: true,
    timeframe: tf as freeGoldFeed.SupportedGoldTimeframe,
    candlesImported: 0,
    latestPrice: quote.mid,
    changePct: 0.19,
    dataSource: 'TestMockFeed',
    latencyMs: 5,
  }));
  vi.spyOn(connectivityProbe, 'runFullConnectivityProbe').mockResolvedValue(
    db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all() as any
  );
  return quote;
}

describe('EMP-008 Calendar Auto-Sync & Broker Specs Fail-Closed Fixes', () => {
  const origApiUrl = process.env.EMP008_NEWS_API_URL;
  const origApiKey = process.env.EMP008_NEWS_API_KEY;
  let origRiskRow: Record<string, unknown> | undefined;
  let origAccountCurrency: string | undefined;

  beforeAll(() => {
    ensureEmp008Database();
    ensureEmp011Database();
    ensureEmp014Database();
    ensureDemoAccountReady(10000);
    origRiskRow = db
      .prepare(
        `SELECT broker_contract_size, broker_tick_size, broker_tick_value, broker_leverage,
                broker_min_lot, broker_lot_step, broker_max_lot
         FROM risk_profiles WHERE id = 'DEFAULT-RISK'`
      )
      .get() as Record<string, unknown> | undefined;
    const acct = db.prepare(`SELECT currency FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as
      | { currency?: string }
      | undefined;
    origAccountCurrency = acct?.currency;
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(LONDON_NY_OVERLAP_MS));
    delete process.env.EMP008_NEWS_API_URL;
    delete process.env.EMP008_NEWS_API_KEY;

    const nowIso = new Date(LONDON_NY_OVERLAP_MS).toISOString();
    setOfflineBuildMode(false, 'SYSTEM');
    db.prepare(`DELETE FROM positions WHERE account_id = 'ACC-PRIMARY'`).run();
    db.prepare(
      `DELETE FROM execution_reports WHERE order_id IN (SELECT id FROM orders WHERE account_id = 'ACC-PRIMARY')`
    ).run();
    db.prepare(`DELETE FROM orders WHERE account_id = 'ACC-PRIMARY'`).run();
    db.prepare(
      `UPDATE accounts
       SET currency = 'USD', balance = 10000, equity = 10000, used_margin = 0, available_margin = 10000,
           margin_level = NULL, daily_pnl = 0, current_drawdown = 0, max_drawdown = 0,
           connection_status = 'DEMO_ACTIVE', updated_at = ?
       WHERE id = 'ACC-PRIMARY'`
    ).run(nowIso);
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL, updated_at = ? WHERE id = 'DEFAULT-RISK'`).run(
      nowIso
    );
    setBrokerSpecs({});
    db.prepare(`UPDATE mgr3_kill_switch_state SET consecutive_losses = 0, current_level = 0, updated_at = ? WHERE id = 'ACTIVE'`).run(
      nowIso
    );
    db.prepare(`UPDATE audit_findings SET status = 'CLOSED', updated_at = ? WHERE status = 'OPEN'`).run(nowIso);
    db.prepare(`UPDATE mgr4_findings SET closure_status = 'VERIFIED_FIXED' WHERE closure_status != 'VERIFIED_FIXED'`).run();
    db.prepare(`UPDATE emp014_audit_findings SET status = 'CLOSED', updated_at = ? WHERE status != 'CLOSED'`).run(nowIso);
    db.prepare(`DELETE FROM emp008_economic_calendar`).run();
    db.prepare(`DELETE FROM emp008_alert_delivery_registry`).run();
    db.prepare(`DELETE FROM emp008_conflicting_reports`).run();
    db.prepare(`DELETE FROM mgr1_economic_events`).run();
    db.prepare(`DELETE FROM emp008_settings WHERE key = ?`).run(sourceAdapters.EMP008_CALENDAR_SYNC_STATE_KEY);
    approveEmergencyRecovery({
      actorId: 'TEST-RESET',
      actorRole: 'ADMIN',
      reason: 'Reset test fixture',
      verifiedConditions: ['CLEAN_FIXTURE'],
    });
    db.prepare(`UPDATE strategies SET status = 'APPROVED', updated_at = ? WHERE id = 'STRAT-001'`).run(nowIso);
    db.prepare(
      `INSERT OR REPLACE INTO mgr2_approval_gates (
        strategy_id, development_done, historical_testing_done, oos_validation_done,
        realistic_cost_done, robustness_testing_done, mgr003_risk_review_status,
        mgr004_quality_review_status, ceo_approval_status, demo_trading_eligible,
        current_gate, blocking_reasons_json, updated_at
      ) VALUES ('STRAT-001', 1, 1, 1, 1, 1, 'APPROVED', 'APPROVED', 'APPROVED', 1, 'DEMO_TRADING_ELIGIBLE', '[]', ?)`
    ).run(nowIso);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setOfflineBuildMode(false, 'SYSTEM');
    if (origApiUrl === undefined) delete process.env.EMP008_NEWS_API_URL;
    else process.env.EMP008_NEWS_API_URL = origApiUrl;
    if (origApiKey === undefined) delete process.env.EMP008_NEWS_API_KEY;
    else process.env.EMP008_NEWS_API_KEY = origApiKey;
  });

  afterAll(() => {
    if (origRiskRow) {
      db.prepare(
        `UPDATE risk_profiles
         SET broker_contract_size = ?,
             broker_tick_size = ?,
             broker_tick_value = ?,
             broker_leverage = ?,
             broker_min_lot = ?,
             broker_lot_step = ?,
             broker_max_lot = ?
         WHERE id = 'DEFAULT-RISK'`
      ).run(
        origRiskRow.broker_contract_size,
        origRiskRow.broker_tick_size,
        origRiskRow.broker_tick_value,
        origRiskRow.broker_leverage,
        origRiskRow.broker_min_lot,
        origRiskRow.broker_lot_step,
        origRiskRow.broker_max_lot
      );
    }
    if (origAccountCurrency !== undefined) {
      db.prepare(`UPDATE accounts SET currency = ? WHERE id = 'ACC-PRIMARY'`).run(origAccountCurrency);
    }
  });

  it('returns STALE_NEWS_BLOCK (never CLEAR) when calendar was never synced, failed, invalid, or expired', () => {
    // 1) Never synced
    const neverSynced = evaluateEmp008ActiveNewsRisk(LONDON_NY_OVERLAP_MS);
    expect(neverSynced.status).toBe('STALE_NEWS_BLOCK');
    expect(neverSynced.sizeMultiplier).toBe(0);
    expect(neverSynced.syncStatus).toBe('NEVER_SYNCED');

    // 2) Failed attempt even if lastSuccessAt is recent
    const freshIso = new Date(LONDON_NY_OVERLAP_MS - 5 * 60_000).toISOString();
    for (const status of ['FAILED', 'MISSING_CREDENTIALS', 'OFFLINE_BLOCKED'] as const) {
      writeCalendarSyncState({
        status,
        providerId: 'LICENSED_NEWS_PROVIDER',
        lastAttemptAt: freshIso,
        lastSuccessAt: freshIso,
        lastError: `Simulated ${status}`,
        eventsSynced: 0,
        triggerSource: 'TEST',
      });
      const res = evaluateEmp008ActiveNewsRisk(LONDON_NY_OVERLAP_MS);
      expect(res.status).toBe('STALE_NEWS_BLOCK');
      expect(res.sizeMultiplier).toBe(0);
      expect(res.syncStatus).toBe(status);
    }

    // 3) SUCCESS with stale lastSuccessAt (> 60 minutes)
    const staleIso = new Date(LONDON_NY_OVERLAP_MS - (sourceAdapters.EMP008_MAX_CALENDAR_AGE_MS + 60_000)).toISOString();
    writeCalendarSyncState({
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      lastAttemptAt: staleIso,
      lastSuccessAt: staleIso,
      lastError: null,
      eventsSynced: 2,
      triggerSource: 'TEST',
    });
    const staleRes = evaluateEmp008ActiveNewsRisk(LONDON_NY_OVERLAP_MS);
    expect(staleRes.status).toBe('STALE_NEWS_BLOCK');
    expect(staleRes.sizeMultiplier).toBe(0);

    // 4) SUCCESS with invalid timestamp
    writeCalendarSyncState({
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      lastAttemptAt: freshIso,
      lastSuccessAt: 'NOT_A_DATE',
      lastError: null,
      eventsSynced: 1,
      triggerSource: 'TEST',
    });
    const invalidTsRes = evaluateEmp008ActiveNewsRisk(LONDON_NY_OVERLAP_MS);
    expect(invalidTsRes.status).toBe('STALE_NEWS_BLOCK');

    // 5) SUCCESS and fresh with no active events -> CLEAR
    writeCalendarSyncState({
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      lastAttemptAt: freshIso,
      lastSuccessAt: freshIso,
      lastError: null,
      eventsSynced: 3,
      triggerSource: 'TEST',
    });
    const clearRes = evaluateEmp008ActiveNewsRisk(LONDON_NY_OVERLAP_MS);
    expect(clearRes.status).toBe('CLEAR');
    expect(clearRes.sizeMultiplier).toBe(1.0);
  });

  it('keeps active high-impact news BLOCKED priority even when calendar sync is stale', () => {
    const upcomingIso = new Date(LONDON_NY_OVERLAP_MS + 15 * 60_000).toISOString();
    db.prepare(
      `INSERT INTO emp008_economic_calendar (
         event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period,
         scheduled_at, original_timezone, utc_time, local_time, actual, consensus, previous,
         importance, release_status, official_source, last_update, cancellation_status, data_class, created_at
       ) VALUES (
         'EVT-PRIO-1', 'CAN-PRIO-1', 'US NFP', 'US', 'USD', 'NFP', '2026-12',
         ?, 'UTC', ?, ?, NULL, 180, 175,
         'CRITICAL', 'SCHEDULED', 'BLS', ?, 'NONE', 'OFFICIAL_API_SYNC', ?
       )`
    ).run(upcomingIso, upcomingIso, upcomingIso, upcomingIso, upcomingIso);

    const res = evaluateEmp008ActiveNewsRisk(LONDON_NY_OVERLAP_MS);
    expect(res.status).toBe('BLOCKED');
    expect(res.sizeMultiplier).toBe(0);
  });

  it('handles syncEmp008EconomicCalendar offline, missing creds, HTTP errors, bad schemas, and valid sync', async () => {
    const priorSuccessIso = new Date(LONDON_NY_OVERLAP_MS - 30 * 60_000).toISOString();
    writeCalendarSyncState({
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      lastAttemptAt: priorSuccessIso,
      lastSuccessAt: priorSuccessIso,
      lastError: null,
      eventsSynced: 1,
      triggerSource: 'PRIOR_OK',
    });

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // 1) OFFLINE_BUILD_MODE blocks outbound fetch and preserves lastSuccessAt
    setOfflineBuildMode(true, 'ADMIN-OPERATOR');
    const offlineRes = await sourceAdapters.syncEmp008EconomicCalendar({ nowMs: LONDON_NY_OVERLAP_MS });
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.status).toBe('OFFLINE_BLOCKED');
    expect(offlineRes.lastSuccessAt).toBe(priorSuccessIso);
    expect(fetchMock).not.toHaveBeenCalled();
    setOfflineBuildMode(false, 'SYSTEM');

    // 2) Keyed paid provider missing API key preserves lastSuccessAt and returns MISSING_CREDENTIALS
    process.env.EMP008_NEWS_API_URL = 'https://calendar.example.test/v1/economic';
    delete process.env.EMP008_NEWS_API_KEY;
    const missingCredsRes = await sourceAdapters.syncEmp008EconomicCalendar({ nowMs: LONDON_NY_OVERLAP_MS });
    expect(missingCredsRes.ok).toBe(false);
    expect(missingCredsRes.status).toBe('MISSING_CREDENTIALS');
    expect(missingCredsRes.lastSuccessAt).toBe(priorSuccessIso);
    expect(fetchMock).not.toHaveBeenCalled();

    // Configure external licensed provider URL/key
    process.env.EMP008_NEWS_API_URL = 'https://calendar.example.test/v1/economic';
    process.env.EMP008_NEWS_API_KEY = 'test-key-not-real';

    // 3) HTTP 500 failure does NOT overwrite lastSuccessAt
    fetchMock.mockResolvedValue(
      new Response('Internal error', { status: 500, headers: { 'content-type': 'text/plain' } })
    );
    const httpErrRes = await sourceAdapters.syncEmp008EconomicCalendar({ nowMs: LONDON_NY_OVERLAP_MS + 60_000 });
    expect(httpErrRes.ok).toBe(false);
    expect(httpErrRes.status).toBe('FAILED');
    expect(httpErrRes.lastSuccessAt).toBe(priorSuccessIso);

    // Advance past circuit-breaker cooldown (30s) just in case retries tripped it
    vi.setSystemTime(new Date(LONDON_NY_OVERLAP_MS + 120_000));

    // 4) Invalid JSON fails cleanly
    fetchMock.mockResolvedValue(
      new Response('not-json{{{', { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const badJsonRes = await sourceAdapters.syncEmp008EconomicCalendar({ nowMs: LONDON_NY_OVERLAP_MS + 120_000 });
    expect(badJsonRes.ok).toBe(false);
    expect(badJsonRes.status).toBe('FAILED');
    expect(badJsonRes.lastSuccessAt).toBe(priorSuccessIso);

    // 5) Non-empty array with 0 parseable events fails cleanly
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify([{ foo: 'bar' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const noValidRes = await sourceAdapters.syncEmp008EconomicCalendar({ nowMs: LONDON_NY_OVERLAP_MS + 120_000 });
    expect(noValidRes.ok).toBe(false);
    expect(noValidRes.status).toBe('FAILED');
    expect(noValidRes.lastSuccessAt).toBe(priorSuccessIso);

    // 6) Valid payload persists events with OFFICIAL_API_SYNC and allows CLEAR when outside news window
    const farFutureIso = new Date(LONDON_NY_OVERLAP_MS + 4 * 60 * 60_000).toISOString();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          events: [
            {
              id: 'EVT-SYNC-OK-1',
              title: 'US ISM Services PMI',
              country: 'US',
              currency: 'USD',
              date: farFutureIso,
              importance: 'HIGH',
              forecast: 52.1,
              previous: 51.8,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const syncNowMs = LONDON_NY_OVERLAP_MS + 120_000;
    const okRes = await sourceAdapters.syncEmp008EconomicCalendar({ nowMs: syncNowMs, triggerSource: 'UNIT_TEST' });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe('SUCCESS');
    expect(okRes.eventsSynced).toBe(1);

    const savedRow = db
      .prepare(`SELECT event_id, data_class, importance FROM emp008_economic_calendar WHERE event_id = 'EVT-SYNC-OK-1'`)
      .get() as { event_id: string; data_class: string; importance: string } | undefined;
    expect(savedRow).toEqual({
      event_id: 'EVT-SYNC-OK-1',
      data_class: 'OFFICIAL_API_SYNC',
      importance: 'HIGH',
    });

    const evalAfterSync = evaluateEmp008ActiveNewsRisk(syncNowMs);
    expect(evalAfterSync.status).toBe('CLEAR');
    expect(evalAfterSync.syncStatus).toBe('SUCCESS');
  });

  it('auto-syncs EMP-008 inside runMasterAutonomousCycle and blocks trade on STALE_NEWS_BLOCK', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS);
    mockMarketFeeds(LONDON_NY_OVERLAP_MS);
    const syncSpy = vi.spyOn(sourceAdapters, 'syncEmp008EconomicCalendar');

    // Paid provider override without API key -> auto-sync runs, records MISSING_CREDENTIALS, cycle blocks with STALE_NEWS_BLOCK
    process.env.EMP008_NEWS_API_URL = 'https://calendar.example.test/v1/economic';
    delete process.env.EMP008_NEWS_API_KEY;
    const blockedCycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(blockedCycle.status).toBe('COMPLETED');
    expect(blockedCycle.signal).toBe('WAIT');
    expect(blockedCycle.trade_executed).toBe(0);
    expect(blockedCycle.trade_skip_reason).toContain('STALE_NEWS_BLOCK');
    expect(sourceAdapters.getEmp008CalendarSyncState().status).toBe('MISSING_CREDENTIALS');

    const gateEval = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote: buildLiveQuote(LONDON_NY_OVERLAP_MS),
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(gateEval.allowed).toBe(false);
    expect(gateEval.emp008.status).toBe('STALE_NEWS_BLOCK');
    expect(gateEval.blockReasons.some((b) => b.code === 'STALE_NEWS_BLOCK' && b.source === 'EMP-008')).toBe(true);
  });

  it('allows runMasterAutonomousCycle to execute BUY when EMP-008 auto-sync succeeds with fresh clear calendar', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS);
    mockMarketFeeds(LONDON_NY_OVERLAP_MS);
    const syncSpy = vi.spyOn(sourceAdapters, 'syncEmp008EconomicCalendar');

    process.env.EMP008_NEWS_API_URL = 'https://calendar.example.test/v1/economic';
    process.env.EMP008_NEWS_API_KEY = 'test-key-not-real';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } })
      )
    );

    const okCycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(okCycle.status).toBe('COMPLETED');
    expect(okCycle.signal).toBe('BUY');
    expect(okCycle.trade_executed).toBe(1);
    expect(sourceAdapters.getEmp008CalendarSyncState().status).toBe('SUCCESS');
  });

  it('rejects with REQUEST_MORE_DATA when ANY single broker specification or account currency is missing', () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS);
    const freshIso = new Date(LONDON_NY_OVERLAP_MS - 5 * 60_000).toISOString();
    writeCalendarSyncState({
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      lastAttemptAt: freshIso,
      lastSuccessAt: freshIso,
      lastError: null,
      eventsSynced: 0,
      triggerSource: 'TEST',
    });

    const quote = buildLiveQuote(LONDON_NY_OVERLAP_MS);

    // Baseline: all 8 fields present -> passes broker spec guard
    const okGate = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(okGate.blockReasons.some((b) => b.code === 'REQUEST_MORE_DATA')).toBe(false);
    expect(okGate.allowed).toBe(true);

    // Remove each numeric broker spec one by one
    const numericFields = Object.keys(VALID_BROKER_SPECS) as Array<keyof typeof VALID_BROKER_SPECS>;
    for (const field of numericFields) {
      setBrokerSpecs({ [field]: null });
      const res = evaluateUnifiedPreExecutionGate({
        direction: 'BUY',
        signalConfidence: 82,
        quote,
        nowMs: LONDON_NY_OVERLAP_MS,
        requestedLots: 0.05,
        autonomousMode: true,
      });
      expect(res.allowed).toBe(false);
      expect(res.finalLots).toBe(0);
      expect(res.mgr003.allowed).toBe(false);
      expect(res.mgr003.suggestedPositionSize).toBeNull();
      const missingReason = res.blockReasons.find((b) => b.code === 'REQUEST_MORE_DATA');
      expect(missingReason).toBeDefined();
      expect(missingReason?.source).toBe('MGR-003');
      expect(String(missingReason?.actualValue)).toContain(field);
    }

    // Zero or negative value must also trigger REQUEST_MORE_DATA
    setBrokerSpecs({ broker_contract_size: 0 });
    const zeroRes = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(zeroRes.allowed).toBe(false);
    expect(zeroRes.finalLots).toBe(0);
    expect(zeroRes.blockReasons.some((b) => b.code === 'REQUEST_MORE_DATA' && String(b.actualValue).includes('broker_contract_size'))).toBe(
      true
    );

    // Missing/empty account currency must also trigger REQUEST_MORE_DATA
    setBrokerSpecs({});
    db.prepare(`UPDATE accounts SET currency = '' WHERE id = 'ACC-PRIMARY'`).run();
    const currencyRes = evaluateUnifiedPreExecutionGate({
      direction: 'BUY',
      signalConfidence: 82,
      quote,
      nowMs: LONDON_NY_OVERLAP_MS,
      requestedLots: 0.05,
      autonomousMode: true,
    });
    expect(currencyRes.allowed).toBe(false);
    expect(currencyRes.finalLots).toBe(0);
    expect(currencyRes.mgr003.suggestedPositionSize).toBeNull();
    expect(
      currencyRes.blockReasons.some((b) => b.code === 'REQUEST_MORE_DATA' && String(b.actualValue).includes('account_currency'))
    ).toBe(true);
  });

  it('rejects openDemoTrade, runExtremeScenarioStressSuite, and marks MGR-003 REQUEST_MORE_DATA when broker specs are missing', async () => {
    seedTrendCandles(LONDON_NY_OVERLAP_MS);
    const quote = mockMarketFeeds(LONDON_NY_OVERLAP_MS);
    const freshIso = new Date(LONDON_NY_OVERLAP_MS - 5 * 60_000).toISOString();
    writeCalendarSyncState({
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      lastAttemptAt: freshIso,
      lastSuccessAt: freshIso,
      lastError: null,
      eventsSynced: 0,
      triggerSource: 'TEST',
    });

    setBrokerSpecs({ broker_contract_size: null });

    await expect(
      openDemoTrade({
        userId: 'CEO-001',
        userEmail: 'ceo@supremegold.local',
        userRole: 'CEO',
        direction: 'BUY',
        lots: 0.05,
        prefetchedQuote: quote,
        nowMs: LONDON_NY_OVERLAP_MS,
      })
    ).rejects.toMatchObject({ status: 400, code: 'REQUEST_MORE_DATA' });

    expect(() =>
      runExtremeScenarioStressSuite(
        {
          accountEquity: 10000,
          proposedLots: 0.05,
          stopLossDistancePrice: 10,
        },
        'TEST-ACTOR'
      )
    ).toThrow(/REQUEST_MORE_DATA/);

    vi.spyOn(sourceAdapters, 'syncEmp008EconomicCalendar').mockResolvedValue({
      ok: true,
      status: 'SUCCESS',
      providerId: 'LICENSED_NEWS_PROVIDER',
      eventsSynced: 0,
      lastAttemptAt: freshIso,
      lastSuccessAt: freshIso,
      error: null,
    });
    await runMasterAutonomousCycle('MANUAL_TRIGGER');
    const mgr3Row = db.prepare(`SELECT last_task FROM agents WHERE id = 'MGR-003'`).get() as { last_task: string };
    expect(mgr3Row.last_task).toContain('REQUEST_MORE_DATA');
    expect(mgr3Row.last_task).toContain('broker_contract_size');
  });

  it('keeps broker_mode strictly disabled (DISABLED_NO_LIVE_TRADING)', () => {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'broker_mode'`)
      .get() as { value_json?: string } | undefined;
    expect(row?.value_json).toBeDefined();
    const parsed = JSON.parse(row!.value_json!);
    const modeValue = typeof parsed === 'string' ? parsed : parsed?.mode ?? parsed?.value;
    expect(modeValue).toBe('DISABLED_NO_LIVE_TRADING');
  });
});
