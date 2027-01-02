import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../server/db.ts';
import { setOfflineBuildMode } from '../../server/offlineMode.ts';
import { ensureEmp008Database } from '../backend/db.ts';
import {
  EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS,
  EMP008_CALENDAR_FETCH_INTERVAL_MS,
  EMP008_CALENDAR_RATE_LIMIT_COOLDOWN_MS,
  EMP008_CALENDAR_SYNC_STATE_KEY,
  EMP008_MAX_CALENDAR_AGE_MS,
  EMP008_SOURCE_ADAPTERS,
  FOREX_FACTORY_WEEKLY_CALENDAR_URL,
  evaluateCalendarCoverage,
  getEmp008CalendarSyncState,
  isKeylessForexFactoryUrl,
  parseCalendarNumericValue,
  parseCalendarTimestampUtc,
  resetProviderRateLimitForTest,
  resolveEmp008CalendarTarget,
  syncEmp008EconomicCalendar,
} from '../backend/adapters/sourceAdapters.ts';
import { validateExternalSourceUrl } from '../backend/engines/engineHelpers.ts';
import { evaluateEmp008ActiveNewsRisk } from '../../server/engines/preExecutionGate.ts';

const BASE_MS = Date.parse('2027-01-05T10:00:00.000Z'); // Tuesday

function makeSampleWeeklyEvents(baseIsoDate = '2027-01') {
  return [
    {
      title: 'Bank Holiday',
      country: 'NZD',
      date: `${baseIsoDate}-04T15:00:00-05:00`, // 20:00 UTC Mon
      impact: 'Holiday',
      forecast: '',
      previous: '',
    },
    {
      title: 'US ISM Manufacturing PMI <script>alert(1)</script>',
      country: 'USD',
      date: `${baseIsoDate}-05T10:00:00-05:00`, // 15:00 UTC Tue
      impact: 'High',
      forecast: '48.5',
      previous: '48.4',
    },
    {
      title: 'Non-Farm Employment Change',
      country: 'USD',
      date: `${baseIsoDate}-08T08:30:00-05:00`, // 13:30 UTC Fri
      impact: 'High',
      forecast: '180K',
      previous: '-12.5%',
    },
  ];
}

describe('EMP-008 Forex Factory Free Weekly Calendar Feed', () => {
  const origUrl = process.env.EMP008_NEWS_API_URL;
  const origKey = process.env.EMP008_NEWS_API_KEY;

  beforeAll(() => {
    ensureEmp008Database();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(BASE_MS));
    delete process.env.EMP008_NEWS_API_URL;
    delete process.env.EMP008_NEWS_API_KEY;
    setOfflineBuildMode(false, 'SYSTEM');
    resetProviderRateLimitForTest('LICENSED_NEWS_PROVIDER');
    db.prepare(`DELETE FROM emp008_economic_calendar`).run();
    db.prepare(`DELETE FROM emp008_conflicting_reports`).run();
    db.prepare(`DELETE FROM emp008_alert_delivery_registry`).run();
    db.prepare(`DELETE FROM mgr1_economic_events`).run();
    db.prepare(`DELETE FROM emp008_settings WHERE key = ?`).run(EMP008_CALENDAR_SYNC_STATE_KEY);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setOfflineBuildMode(false, 'SYSTEM');
    if (origUrl === undefined) delete process.env.EMP008_NEWS_API_URL;
    else process.env.EMP008_NEWS_API_URL = origUrl;
    if (origKey === undefined) delete process.env.EMP008_NEWS_API_KEY;
    else process.env.EMP008_NEWS_API_KEY = origKey;
  });

  it('defaults to the keyless Forex Factory weekly URL, allowlists host, and aligns max age with hourly fetch interval', () => {
    const target = resolveEmp008CalendarTarget();
    expect(target.url).toBe(FOREX_FACTORY_WEEKLY_CALENDAR_URL);
    expect(target.providerId).toBe('FOREX_FACTORY_FREE');
    expect(target.requiresApiKey).toBe(false);

    expect(EMP008_SOURCE_ADAPTERS.LICENSED_NEWS_PROVIDER.hasRequiredCredentials()).toBe(true);
    expect(validateExternalSourceUrl(FOREX_FACTORY_WEEKLY_CALENDAR_URL).allowed).toBe(true);
    expect(isKeylessForexFactoryUrl('http://nfs.faireconomy.media/ff_calendar_thisweek.json')).toBe(false);
    expect(isKeylessForexFactoryUrl('https://evil.example.com/ff_calendar_thisweek.json')).toBe(false);

    // Fetch at most once per hour; staleness deadline (75 min) covers 60 min schedule + 15 min retry/jitter grace
    expect(EMP008_CALENDAR_FETCH_INTERVAL_MS).toBe(60 * 60 * 1000);
    expect(EMP008_MAX_CALENDAR_AGE_MS).toBeGreaterThanOrEqual(EMP008_CALENDAR_FETCH_INTERVAL_MS);
    expect(EMP008_MAX_CALENDAR_AGE_MS).toBe(75 * 60 * 1000);
  });

  it('converts EST (-05:00), EDT (-04:00), UTC (Z), and naive America/New_York DST timestamps accurately', () => {
    const est = parseCalendarTimestampUtc({ date: '2027-01-05T08:30:00-05:00' }, 'America/New_York');
    expect(est?.utcIso).toBe('2027-01-05T13:30:00.000Z');
    expect(est?.originalTimezone).toBe('-05:00');

    const edt = parseCalendarTimestampUtc({ date: '2027-07-05T08:30:00-04:00' }, 'America/New_York');
    expect(edt?.utcIso).toBe('2027-07-05T12:30:00.000Z');
    expect(edt?.originalTimezone).toBe('-04:00');

    const z = parseCalendarTimestampUtc({ date: '2027-01-05T13:30:00Z' }, 'America/New_York');
    expect(z?.utcIso).toBe('2027-01-05T13:30:00.000Z');
    expect(z?.originalTimezone).toBe('UTC');

    // Naive winter time -> EST (-05:00)
    const naiveWinter = parseCalendarTimestampUtc({ date: '2027-01-05T08:30:00' }, 'America/New_York');
    expect(naiveWinter?.utcIso).toBe('2027-01-05T13:30:00.000Z');
    expect(naiveWinter?.originalTimezone).toBe('America/New_York');

    // Naive summer time -> EDT (-04:00)
    const naiveSummer = parseCalendarTimestampUtc({ date: '2027-07-05T08:30:00' }, 'America/New_York');
    expect(naiveSummer?.utcIso).toBe('2027-07-05T12:30:00.000Z');
    expect(naiveSummer?.originalTimezone).toBe('America/New_York');
  });

  it('parses Forex Factory numeric strings with units cleanly', () => {
    expect(parseCalendarNumericValue('180K')).toEqual({ value: 180, unit: 'K' });
    expect(parseCalendarNumericValue('-12.5%')).toEqual({ value: -12.5, unit: '%' });
    expect(parseCalendarNumericValue('1,250.5M')).toEqual({ value: 1250.5, unit: 'M' });
    expect(parseCalendarNumericValue('')).toEqual({ value: null, unit: '' });
    expect(parseCalendarNumericValue('--')).toEqual({ value: null, unit: '' });
  });

  it('fetches without API key, stores sanitized events with accurate UTC, and caches for up to 1 hour', async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify(makeSampleWeeklyEvents()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    // 1) Initial fetch succeeds without EMP008_NEWS_API_KEY
    const first = await syncEmp008EconomicCalendar({ nowMs: BASE_MS, triggerSource: 'UNIT_TEST' });
    expect(first.ok).toBe(true);
    expect(first.providerId).toBe('FOREX_FACTORY_FREE');
    expect(first.cached).toBe(false);
    expect(first.eventsSynced).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Verify no Authorization header was sent for keyless FF feed
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    const calledInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(calledUrl).toBe(FOREX_FACTORY_WEEKLY_CALENDAR_URL);
    expect((calledInit.headers as Record<string, string>)?.Authorization).toBeUndefined();

    // Verify UTC conversion, country mapping, unit parsing, and title sanitization
    const rows = db
      .prepare(`SELECT event_name, country, currency, utc_time, original_timezone, importance, consensus, previous, unit, data_class, official_source FROM emp008_economic_calendar ORDER BY utc_time ASC`)
      .all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ country: 'NZ', currency: 'NZD', utc_time: '2027-01-04T20:00:00.000Z', importance: 'LOW', data_class: 'FREE_WEEKLY_CALENDAR_SYNC', official_source: 'FOREX_FACTORY_FREE' });
    expect(rows[1].event_name).not.toContain('<script>');
    expect(rows[1]).toMatchObject({ country: 'US', currency: 'USD', utc_time: '2027-01-05T15:00:00.000Z', original_timezone: '-05:00', importance: 'HIGH', consensus: 48.5 });
    expect(rows[2]).toMatchObject({ country: 'US', currency: 'USD', utc_time: '2027-01-08T13:30:00.000Z', consensus: 180, previous: -12.5, unit: 'K' });

    // Gate is CLEAR at +5 min and at +59 min (still within 60m cache & 75m max age)
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS + 5 * 60_000).status).toBe('CLEAR');
    const cached5m = await syncEmp008EconomicCalendar({ nowMs: BASE_MS + 5 * 60_000 });
    expect(cached5m.ok).toBe(true);
    expect(cached5m.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cached59m = await syncEmp008EconomicCalendar({ nowMs: BASE_MS + 59 * 60_000 });
    expect(cached59m.ok).toBe(true);
    expect(cached59m.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Still CLEAR at +70 min (within 75 min staleness deadline matching hourly fetch + grace)
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS + 70 * 60_000).status).toBe('CLEAR');

    // Past 75 min without successful refresh -> STALE_NEWS_BLOCK
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS + 76 * 60_000).status).toBe('STALE_NEWS_BLOCK');

    // At +61 min -> triggers fresh HTTP fetch
    vi.setSystemTime(new Date(BASE_MS + 61 * 60_000));
    const refreshed = await syncEmp008EconomicCalendar({ nowMs: BASE_MS + 61 * 60_000 });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps STALE_NEWS_BLOCK on empty feed, stale-week feed, future-week feed, and HTTP 429 with cooldown', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // 1) Empty array -> FAILED / STALE_NEWS_BLOCK
    fetchMock.mockResolvedValueOnce(new Response('[]', { status: 200 }));
    const emptyRes = await syncEmp008EconomicCalendar({ nowMs: BASE_MS, force: true });
    expect(emptyRes.ok).toBe(false);
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS).status).toBe('STALE_NEWS_BLOCK');

    // 2) Last week's stale events -> does not cover current period -> STALE_NEWS_BLOCK
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            title: 'Old Event',
            country: 'USD',
            date: '2026-12-28T08:30:00-05:00',
            impact: 'High',
            forecast: '',
            previous: '',
          },
        ]),
        { status: 200 }
      )
    );
    const staleWeekRes = await syncEmp008EconomicCalendar({ nowMs: BASE_MS, force: true });
    expect(staleWeekRes.ok).toBe(false);
    expect(staleWeekRes.error).toContain('لا يغطي الفترة الحالية');
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS).status).toBe('STALE_NEWS_BLOCK');

    // 3) Next week's future events -> does not cover current period -> STALE_NEWS_BLOCK
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            title: 'Future Week Event',
            country: 'USD',
            date: '2027-01-11T08:30:00-05:00',
            impact: 'High',
            forecast: '',
            previous: '',
          },
        ]),
        { status: 200 }
      )
    );
    const futureWeekRes = await syncEmp008EconomicCalendar({ nowMs: BASE_MS, force: true });
    expect(futureWeekRes.ok).toBe(false);
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS).status).toBe('STALE_NEWS_BLOCK');

    // 4) Coverage evaluation helper catches expired stored coverage directly even if lastSuccessAt is fresh
    const covCheck = evaluateCalendarCoverage(
      '2026-12-20T20:00:00.000Z',
      '2026-12-26T15:00:00.000Z',
      BASE_MS
    );
    expect(covCheck.covered).toBe(false);

    // Manually seed fresh SUCCESS state whose coverage bounds are from last week -> gate MUST return STALE_NEWS_BLOCK
    const freshIso = new Date(BASE_MS - 5 * 60_000).toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO emp008_settings (key, value_json, updated_by, updated_at)
       VALUES (?, ?, 'EMP-008', ?)`
    ).run(
      EMP008_CALENDAR_SYNC_STATE_KEY,
      JSON.stringify({
        status: 'SUCCESS',
        providerId: 'FOREX_FACTORY_FREE',
        sourceUrl: FOREX_FACTORY_WEEKLY_CALENDAR_URL,
        lastAttemptAt: freshIso,
        lastSuccessAt: freshIso,
        lastError: null,
        eventsSynced: 5,
        triggerSource: 'TEST',
        coverageStartUtc: '2026-12-20T20:00:00.000Z',
        coverageEndUtc: '2026-12-26T15:00:00.000Z',
      }),
      freshIso
    );
    const outOfCoverageGate = evaluateEmp008ActiveNewsRisk(BASE_MS);
    expect(outOfCoverageGate.status).toBe('STALE_NEWS_BLOCK');
    expect(outOfCoverageGate.blockReason).toContain('لا يغطي الفترة الحالية');

    // 5) HTTP 429 enforces 60-minute cooldown so loop doesn't hammer Forex Factory
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }));
    const rlRes = await syncEmp008EconomicCalendar({ nowMs: BASE_MS, force: true });
    expect(rlRes.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const stateAfter429 = getEmp008CalendarSyncState();
    expect(Date.parse(stateAfter429.retryAfterUntil || '')).toBe(BASE_MS + EMP008_CALENDAR_RATE_LIMIT_COOLDOWN_MS);
    expect(EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS).toBe(15 * 60 * 1000);

    // Retry 10 min later MUST stay cached in failure cooldown (zero outbound calls)
    const retryRes = await syncEmp008EconomicCalendar({ nowMs: BASE_MS + 10 * 60_000 });
    expect(retryRes.ok).toBe(false);
    expect(retryRes.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(evaluateEmp008ActiveNewsRisk(BASE_MS + 10 * 60_000).status).toBe('STALE_NEWS_BLOCK');
  });

  it('blocks trading during active Forex Factory high-impact news window (-30/+45m)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(makeSampleWeeklyEvents()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
    );
    const sync = await syncEmp008EconomicCalendar({ nowMs: BASE_MS });
    expect(sync.ok).toBe(true);

    // ISM PMI is at 2027-01-05T15:00:00Z (10:00 EST). At 14:45Z (15 min before) -> BLOCKED!
    const newsCheck = evaluateEmp008ActiveNewsRisk(Date.parse('2027-01-05T14:45:00.000Z'));
    expect(newsCheck.status).toBe('BLOCKED');
    expect(newsCheck.sizeMultiplier).toBe(0);
    expect(newsCheck.activeEvents[0]?.title).toContain('US ISM Manufacturing PMI');
  });
});
