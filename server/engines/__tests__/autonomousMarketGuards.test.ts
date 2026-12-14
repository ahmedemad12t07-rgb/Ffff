import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { db, getDatabaseFilePath } from '../../db.ts';
import {
  annotateQuoteLiveStatus,
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  evaluateLiveQuoteForAutonomousTrade,
  getStoredLatestGoldQuote,
  isGoldMarketClosedUtc,
  isQuoteEligibleForMarkToMarket,
  MAX_LIVE_QUOTE_AGE_SECONDS,
  validateGoldQuoteSanity,
  type LiveGoldQuote,
} from '../freeGoldFeedEngine.ts';
import {
  AUTO_DEFAULT_LOTS,
  AUTO_MAX_OPEN_POSITIONS,
  AUTO_MAX_SPREAD_USD,
  getMaxAllowedAutonomousSpreadUsd,
} from '../autonomousLoopEngine.ts';
import {
  ensureDemoAccountReady,
  markToMarketOpenPositions,
  resolveSlTpAutoClosePrice,
} from '../demoTradingEngine.ts';

function buildQuote(overrides: Partial<LiveGoldQuote> = {}, nowMs = Date.parse('2026-12-15T14:00:00Z')): LiveGoldQuote {
  return {
    symbol: 'XAUUSD',
    bid: 3705.0,
    ask: 3705.35,
    mid: 3705.18,
    spread: 0.35,
    last: 3705.18,
    open: 3700.0,
    high: 3710.0,
    low: 3698.0,
    previousClose: 3699.0,
    change: 6.18,
    changePct: 0.17,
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
  it('isolates Vitest SQLite DB inside os.tmpdir() away from live data/supreme_gold.db', () => {
    const activeDbPath = getDatabaseFilePath();
    expect(activeDbPath).not.toBe(path.resolve(process.cwd(), 'data', 'supreme_gold.db'));
    expect(activeDbPath.startsWith(os.tmpdir())).toBe(true);
  });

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
    expect(evaluateLiveQuoteForAutonomousTrade(freshQuote, { nowMs: openMarketMs, referenceQuote: null }).allowed).toBe(true);

    const staleQuote = annotateQuoteLiveStatus(
      buildQuote({ timestamp: new Date(openMarketMs - 181_000).toISOString() }, openMarketMs),
      { isStoredFallback: false, nowMs: openMarketMs }
    );
    expect(staleQuote.isLive).toBe(false);
    expect(staleQuote.staleReason).toBe('STALE_QUOTE');
    const staleEval = evaluateLiveQuoteForAutonomousTrade(staleQuote, { nowMs: openMarketMs, referenceQuote: null });
    expect(staleEval.allowed).toBe(false);
    expect(staleEval.reasonCode).toBe('STALE_QUOTE');
  });

  it('rejects high spread quotes above maxSpreadUsd with HIGH_SPREAD_BLOCKED', () => {
    const openMarketMs = Date.parse('2026-12-15T14:00:00Z');
    const boundaryOk = buildQuote({ bid: 3705.0, ask: 3705.6, spread: 0.6 }, openMarketMs);
    expect(evaluateLiveQuoteForAutonomousTrade(boundaryOk, { nowMs: openMarketMs, maxSpreadUsd: 0.6 }).allowed).toBe(true);

    const highSpread = buildQuote({ bid: 3705.0, ask: 3705.75, spread: 0.75 }, openMarketMs);
    const res = evaluateLiveQuoteForAutonomousTrade(highSpread, { nowMs: openMarketMs, maxSpreadUsd: 0.6 });
    expect(res.allowed).toBe(false);
    expect(res.reasonCode).toBe('HIGH_SPREAD_BLOCKED');
    expect(res.spreadUsd).toBe(0.75);
  });

  it('rejects outlier quotes like $2650.40 vs $3705, invalid bid/ask, abnormal spreads, and unconfirmed gap jumps', () => {
    const nowMs = Date.parse('2026-12-15T14:00:00Z');
    const recentRef = { mid: 3705.0, timestamp: new Date(nowMs - 60_000).toISOString() };

    expect(
      validateGoldQuoteSanity(buildQuote({ bid: 0, ask: 3705 }, nowMs), { referenceQuote: recentRef, nowMs }).reasonCode
    ).toBe('INVALID_BID_ASK');
    expect(
      validateGoldQuoteSanity(buildQuote({ bid: 3706, ask: 3705 }, nowMs), { referenceQuote: recentRef, nowMs }).reasonCode
    ).toBe('INVALID_BID_ASK');
    expect(
      validateGoldQuoteSanity(buildQuote({ bid: 3700, ask: 3716, mid: 3708, spread: 16 }, nowMs), { referenceQuote: recentRef, nowMs }).reasonCode
    ).toBe('ABNORMAL_SPREAD');
    expect(
      validateGoldQuoteSanity(buildQuote({ bid: 1200, ask: 1200.4, mid: 1200.2 }, nowMs), { referenceQuote: recentRef, nowMs }).reasonCode
    ).toBe('OUT_OF_RANGE_PRICE');

    // Sudden anomalous drop from $3705 to $2650.40 within 15m -> blocked
    const outlierDrop = validateGoldQuoteSanity(
      buildQuote({ bid: 2650.0, ask: 2650.4, mid: 2650.2 }, nowMs),
      { referenceQuote: recentRef, nowMs }
    );
    expect(outlierDrop.valid).toBe(false);
    expect(outlierDrop.reasonCode).toBe('ABNORMAL_PRICE_JUMP');

    // Longer gap (>15m): 3.5% move requires dual-source confirmation
    const olderRef = { mid: 3700.0, timestamp: new Date(nowMs - 3600_000).toISOString() };
    const gapQuote = buildQuote({ bid: 3829.3, ask: 3829.7, mid: 3829.5 }, nowMs); // ~3.5%
    expect(
      validateGoldQuoteSanity(gapQuote, { referenceQuote: olderRef, dualSourceConfirmed: false, nowMs }).reasonCode
    ).toBe('UNCONFIRMED_GAP_JUMP');
    expect(
      validateGoldQuoteSanity(gapQuote, { referenceQuote: olderRef, dualSourceConfirmed: true, nowMs }).valid
    ).toBe(true);
  });

  it('blocks markToMarketOpenPositions from closing trades on stored fallback, stale, or outlier quotes', () => {
    ensureDemoAccountReady(10000);
    const nowIso = new Date().toISOString();
    const posId = `POS-GUARD-TEST-${Date.now()}`;
    db.prepare(
      `INSERT INTO positions (
         id, account_id, user_id, symbol, direction, lots, open_price, close_price,
         stop_loss, take_profit, unrealized_pnl, realized_pnl, commission, spread, margin_used,
         price_source, trading_session_id, notes, status, opened_at, closed_at
       ) VALUES (?, 'ACC-PRIMARY', 'CEO-001', 'XAUUSD', 'SELL', 0.05, 3732.14, NULL, 3737.14, 3722.14, 0, NULL, 0, 0.2, 186.61, 'Test', NULL, NULL, 'OPEN', ?, NULL)`
    ).run(posId, nowIso);

    // Seed valid reference quote at ~3732
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('latest_xauusd_quote', ?, 'SYSTEM', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify({ mid: 3732.0, bid: 3731.9, ask: 3732.1, timestamp: nowIso }), nowIso);

    const fallbackCloseAttempt = markToMarketOpenPositions(
      buildQuote({ bid: 2650.0, ask: 2650.4, mid: 2650.2, isLive: false, isStoredFallback: true, timestamp: nowIso })
    );
    expect(fallbackCloseAttempt.autoClosedIds.length).toBe(0);

    const staleCloseAttempt = markToMarketOpenPositions(
      buildQuote({
        bid: 3720.0,
        ask: 3720.3,
        mid: 3720.15,
        timestamp: new Date(Date.now() - 300_000).toISOString(),
      })
    );
    expect(staleCloseAttempt.autoClosedIds.length).toBe(0);

    const outlierLiveAttempt = markToMarketOpenPositions(
      buildQuote({ bid: 2650.0, ask: 2650.4, mid: 2650.2, isLive: true, isStoredFallback: false, timestamp: nowIso })
    );
    expect(outlierLiveAttempt.autoClosedIds.length).toBe(0);
    expect(
      isQuoteEligibleForMarkToMarket(
        buildQuote({ bid: 2650.0, ask: 2650.4, mid: 2650.2, isLive: true, isStoredFallback: false, timestamp: nowIso })
      ).eligible
    ).toBe(false);

    const posRow = db.prepare(`SELECT status FROM positions WHERE id = ?`).get(posId) as { status: string };
    expect(posRow.status).toBe('OPEN');
    db.prepare(`DELETE FROM positions WHERE id = ?`).run(posId);
  });

  it('constrains TP close price to take_profit or <= $1.50 better, and caps unconfirmed SL slippage at $5.00', () => {
    // TP within $1.50 -> uses market price; beyond $1.50 -> locks at take_profit
    expect(
      resolveSlTpAutoClosePrice({ direction: 'BUY', triggerType: 'TP', targetPrice: 3710, marketPrice: 3710.8 })
    ).toBe(3710.8);
    expect(
      resolveSlTpAutoClosePrice({ direction: 'BUY', triggerType: 'TP', targetPrice: 3710, marketPrice: 3720 })
    ).toBe(3710);
    expect(
      resolveSlTpAutoClosePrice({ direction: 'SELL', triggerType: 'TP', targetPrice: 3722.14, marketPrice: 3721.5 })
    ).toBe(3721.5);
    expect(
      resolveSlTpAutoClosePrice({ direction: 'SELL', triggerType: 'TP', targetPrice: 3722.14, marketPrice: 3700 })
    ).toBe(3722.14);

    // SL within $5.00 -> market price; > $5.00 single source -> capped at $5.00; dual-source -> market gap
    expect(
      resolveSlTpAutoClosePrice({ direction: 'BUY', triggerType: 'SL', targetPrice: 3700, marketPrice: 3697.2 })
    ).toBe(3697.2);
    expect(
      resolveSlTpAutoClosePrice({ direction: 'BUY', triggerType: 'SL', targetPrice: 3700, marketPrice: 3688, dualSourceConfirmed: false })
    ).toBe(3695);
    expect(
      resolveSlTpAutoClosePrice({ direction: 'BUY', triggerType: 'SL', targetPrice: 3700, marketPrice: 3688, dualSourceConfirmed: true })
    ).toBe(3688);
    expect(
      resolveSlTpAutoClosePrice({ direction: 'SELL', triggerType: 'SL', targetPrice: 3737.14, marketPrice: 3750, dualSourceConfirmed: false })
    ).toBe(3742.14);
  });
});
