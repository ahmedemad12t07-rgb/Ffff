import { describe, expect, it } from 'vitest';
import {
  annotateQuoteLiveStatus,
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  evaluateLiveQuoteForAutonomousTrade,
  getStoredLatestGoldQuote,
  isGoldMarketClosedUtc,
  MAX_LIVE_QUOTE_AGE_SECONDS,
  type LiveGoldQuote,
} from '../freeGoldFeedEngine.ts';
import {
  AUTO_DEFAULT_LOTS,
  AUTO_MAX_OPEN_POSITIONS,
  AUTO_MAX_SPREAD_USD,
  getMaxAllowedAutonomousSpreadUsd,
} from '../autonomousLoopEngine.ts';

function buildQuote(overrides: Partial<LiveGoldQuote> = {}, nowMs = Date.parse('2026-12-15T14:00:00Z')): LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: 2650.0,
    ask: 2650.35,
    mid: 2650.18,
    spread: 0.35,
    last: 2650.18,
    open: 2648.0,
    high: 2652.0,
    low: 2647.0,
    previousClose: 2646.0,
    change: 4.18,
    changePct: 0.16,
    timestamp: new Date(nowMs - 10_000).toISOString(),
    latencyMs: 42,
    dataSource: 'Deriv WebSocket (frxXAUUSD)',
    keySource: 'DERIV_PUBLIC_WS',
    cached: false,
    isLive: true,
    isStoredFallback: false,
    ageSeconds: 10,
    staleReason: null,
    ...overrides,
  };
}

describe('Autonomous Stale Quote, UTC Market Hours & Max Spread Guards', () => {
  it('preserves fixed 0.05 lots, max 2 open positions, 180s max age, and 0.60 USD default spread cap', () => {
    expect(AUTO_DEFAULT_LOTS).toBe(0.05);
    expect(AUTO_MAX_OPEN_POSITIONS).toBe(2);
    expect(MAX_LIVE_QUOTE_AGE_SECONDS).toBe(180);
    expect(DEFAULT_MAX_AUTONOMOUS_SPREAD_USD).toBe(0.6);
    expect(AUTO_MAX_SPREAD_USD).toBe(0.6);
    expect(getMaxAllowedAutonomousSpreadUsd()).toBeGreaterThan(0);
  });

  it('enforces weekend market closure from Friday 21:55 UTC until Sunday 23:05 UTC', () => {
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-11T21:54:59Z')).closed).toBe(false);
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-11T21:55:00Z')).reasonCode).toBe('MARKET_CLOSED_UTC');
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-12T12:00:00Z')).reasonCode).toBe('MARKET_CLOSED_UTC');
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-13T23:04:59Z')).reasonCode).toBe('MARKET_CLOSED_UTC');
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-13T23:05:00Z')).closed).toBe(false);
  });

  it('enforces daily Monday-Thursday rollover break from 21:58 UTC to 23:02 UTC', () => {
    // 2026-12-15 is Tuesday
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-15T21:57:59Z')).closed).toBe(false);
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-15T21:58:00Z')).reasonCode).toBe('MARKET_CLOSED_UTC');
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-15T22:30:00Z')).reasonCode).toBe('MARKET_CLOSED_UTC');
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-15T23:01:59Z')).reasonCode).toBe('MARKET_CLOSED_UTC');
    expect(isGoldMarketClosedUtc(Date.parse('2026-12-15T23:02:00Z')).closed).toBe(false);
  });

  it('rejects stored DB fallback and non-live quotes', () => {
    const openMarketMs = Date.parse('2026-12-15T14:00:00Z');
    const storedFallbackQuote = buildQuote({
      isLive: false,
      isStoredFallback: true,
      keySource: 'STORED_DB_FALLBACK',
      staleReason: 'STORED_DB_FALLBACK',
    }, openMarketMs);

    const res = evaluateLiveQuoteForAutonomousTrade(storedFallbackQuote, { nowMs: openMarketMs });
    expect(res.allowed).toBe(false);
    expect(res.reasonCode).toBe('STORED_FALLBACK_BLOCKED');

    const stored = getStoredLatestGoldQuote();
    if (stored) {
      expect(stored.isLive).toBe(false);
      expect(stored.isStoredFallback).toBe(true);
    }
  });

  it('rejects quotes older than 180 seconds as STALE_QUOTE and accepts fresh <= 180s quotes', () => {
    const openMarketMs = Date.parse('2026-12-15T14:00:00Z');
    const freshQuote = annotateQuoteLiveStatus(
      buildQuote({ timestamp: new Date(openMarketMs - 180_000).toISOString() }, openMarketMs),
      { isStoredFallback: false, nowMs: openMarketMs }
    );
    expect(freshQuote.isLive).toBe(true);
    expect(evaluateLiveQuoteForAutonomousTrade(freshQuote, { nowMs: openMarketMs }).allowed).toBe(true);

    const staleQuote = annotateQuoteLiveStatus(
      buildQuote({ timestamp: new Date(openMarketMs - 181_000).toISOString() }, openMarketMs),
      { isStoredFallback: false, nowMs: openMarketMs }
    );
    expect(staleQuote.isLive).toBe(false);
    expect(staleQuote.staleReason).toBe('STALE_QUOTE');
    const staleEval = evaluateLiveQuoteForAutonomousTrade(staleQuote, { nowMs: openMarketMs });
    expect(staleEval.allowed).toBe(false);
    expect(staleEval.reasonCode).toBe('STALE_QUOTE');
  });

  it('rejects high spread quotes above maxSpreadUsd with HIGH_SPREAD_BLOCKED', () => {
    const openMarketMs = Date.parse('2026-12-15T14:00:00Z');
    const boundaryOk = buildQuote({ bid: 2650.0, ask: 2650.6, spread: 0.6 }, openMarketMs);
    expect(evaluateLiveQuoteForAutonomousTrade(boundaryOk, { nowMs: openMarketMs, maxSpreadUsd: 0.6 }).allowed).toBe(true);

    const highSpread = buildQuote({ bid: 2650.0, ask: 2650.75, spread: 0.75 }, openMarketMs);
    const res = evaluateLiveQuoteForAutonomousTrade(highSpread, { nowMs: openMarketMs, maxSpreadUsd: 0.6 });
    expect(res.allowed).toBe(false);
    expect(res.reasonCode).toBe('HIGH_SPREAD_BLOCKED');
    expect(res.spreadUsd).toBe(0.75);
  });
});
