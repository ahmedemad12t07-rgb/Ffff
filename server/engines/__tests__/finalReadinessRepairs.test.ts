import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { setOfflineBuildMode } from '../../offlineMode.ts';
import { runMasterAutonomousCycle } from '../autonomousLoopEngine.ts';
import { computeDefaultDemoSlTp } from '../demoTradingEngine.ts';
import { derivEngine } from '../derivEngine.ts';
import * as freeGoldFeed from '../freeGoldFeedEngine.ts';
import { evaluateLiveQuoteForAutonomousTrade } from '../freeGoldFeedEngine.ts';
import { computePurgedDsrAndPbo } from '../learningStatisticalValidator.ts';
import { mt5BridgeEngine } from '../mt5BridgeEngine.ts';
import { evaluateUltimateQualityGates } from '../supremeEngine.ts';

describe('Final Readiness Repairs — No Fabricated Defaults & Honest Status', () => {
  beforeEach(() => {
    initDatabase();
    vi.restoreAllMocks();
    setOfflineBuildMode(false);
  });

  it('rejects autonomous execution honestly when provider omits bid/ask spread (spreadReported=false)', () => {
    const nowMs = Date.parse('2026-12-15T14:00:00.000Z');
    const evaluation = evaluateLiveQuoteForAutonomousTrade(
      {
        symbol: 'XAUUSD',
        bid: 3700,
        ask: 3700,
        mid: 3700,
        spread: 0,
        spreadReported: false,
        last: 3700,
        open: 3700,
        high: 3701,
        low: 3699,
        previousClose: 3699,
        change: 1,
        changePct: 0.03,
        timestamp: new Date(nowMs - 5_000).toISOString(),
        latencyMs: 25,
        dataSource: 'Yahoo Finance (GC=F)',
        keySource: 'YAHOO_GC_F_FREE',
        cached: false,
        isLive: true,
        isStoredFallback: false,
      },
      { nowMs }
    );
    expect(evaluation.allowed).toBe(false);
    expect(evaluation.reasonCode).toBe('SPREAD_UNAVAILABLE');
    expect(evaluation.spreadUsd).toBeNull();
  });

  it('does not synthesize 0.35 spread in derivEngine DB fallback when spread column is NULL', async () => {
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    db.prepare(
      `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', 'M15', ?, 3700, 3702, 3698, 3701, 0, NULL, 'Deriv WebSocket (frxXAUUSD)', 0)`
    ).run(Date.now() - 60_000);

    vi.spyOn(derivEngine, 'fetchLivePublicQuote').mockRejectedValue(new Error('WS unavailable'));
    vi.spyOn(freeGoldFeed, 'fetchFreeLiveGoldQuote').mockRejectedValue(new Error('Feed unavailable'));
    setOfflineBuildMode(true);

    const tick = await derivEngine.getGoldQuote();
    expect(tick.quote).toBe(3701);
    expect(tick.spread).toBe(0);
    expect(tick.spreadReported).toBe(false);
    expect(tick.bid).toBe(3701);
    expect(tick.ask).toBe(3701);
    expect(tick.isStoredFallback).toBe(true);
  });

  it('fails honestly in OFFLINE_BUILD_MODE when no stored quote or local non-demo bar exists', async () => {
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    db.prepare(`DELETE FROM institution_settings WHERE key = 'latest_xauusd_quote'`).run();
    vi.spyOn(freeGoldFeed, 'getStoredLatestGoldQuote').mockReturnValue(null);
    setOfflineBuildMode(true);

    const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
    expect(cycle.status).toBe('FAILED');
    expect(String(cycle.error_message || '')).toContain('OFFLINE_MARKET_DATA_UNAVAILABLE');
    expect(cycle.market_price).not.toBe(2650);
  });

  it('fails closed with ATR_UNAVAILABLE instead of substituting 3.3333 when M15 ATR is missing', () => {
    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    expect(() =>
      computeDefaultDemoSlTp({
        direction: 'BUY',
        entryPrice: 3700,
        lots: 0.05,
        contractSize: 100,
        equity: 10000,
        maxRiskPerTradePct: 1,
        atr14: null,
      })
    ).toThrow(/ATR_UNAVAILABLE/);
  });

  it('derives GATE 11 (SECURITY) and GATE 13 (PERFORMANCE) dynamically instead of hardcoding PASS', () => {
    db.prepare(`DELETE FROM supreme_test_runs`).run();
    db.prepare(`DELETE FROM backtests`).run();
    db.prepare(`DELETE FROM institution_settings WHERE key = 'internal_session_signing_key'`).run();

    const gates = evaluateUltimateQualityGates([]) as Array<{ gate_id: string; status: string }>;
    const gate11 = gates.find((g) => g.gate_id === 'GATE 11');
    const gate13 = gates.find((g) => g.gate_id === 'GATE 13');
    expect(gate11?.status).toBe('FAIL');
    expect(gate13?.status).toBe('PENDING');
  });

  it('computes DSR as a [0,1] probability and honestly exposes cross-trial SR std source', () => {
    const series = [0.4, 0.2, 0.6, -0.1, 0.5, 0.3, 0.45, 0.1, 0.55, 0.35, 0.25, 0.5];
    const heuristic = computePurgedDsrAndPbo(series, 6);
    expect(heuristic.dsr).not.toBeNull();
    expect(heuristic.dsr!).toBeGreaterThanOrEqual(0);
    expect(heuristic.dsr!).toBeLessThanOrEqual(1);
    expect(heuristic.dsrSrStdSource).toBe('HEURISTIC_SINGLE_SERIES_FALLBACK');
    expect(heuristic.pboMethod).toBe('PURGED_EMBARGO_FOLD_LOSS_PROXY');

    const observed = computePurgedDsrAndPbo(series, 6, 0.2);
    expect(observed.dsr).not.toBeNull();
    expect(observed.dsr!).toBeGreaterThanOrEqual(0);
    expect(observed.dsr!).toBeLessThanOrEqual(1);
    expect(observed.dsrSrStdSource).toBe('OBSERVED_CROSS_TRIAL_STD');
  });

  it('reports MT5 bridge configured=false and connected=false when MT5_BRIDGE_URL is unset', () => {
    const orig = process.env.MT5_BRIDGE_URL;
    delete process.env.MT5_BRIDGE_URL;
    db.prepare(`DELETE FROM institution_settings WHERE key IN ('MT5_BRIDGE_URL', 'mt5_bridge_url')`).run();
    try {
      const status = mt5BridgeEngine.getStatus();
      expect(status.configured).toBe(false);
      expect(status.connected).toBe(false);
      expect(status.source).toBe('FREE_FEED');
      expect(status.bridgeUrlMasked).toBeNull();
    } finally {
      if (orig !== undefined) process.env.MT5_BRIDGE_URL = orig;
    }
  });
});
