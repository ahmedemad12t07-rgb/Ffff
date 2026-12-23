import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as offlineMode from '../../../server/offlineMode.ts';
import {
  ingestPublicLiveObservations,
  listEmp009Adapters,
  probeEmp009Adapter,
  redactSensitiveUrl,
} from '../../src/adapters/macroAdapters.ts';
import { db, ensureEmp009Database } from '../../src/database/db.ts';

describe('EMP-009 Source Adapters: Per-Provider Auth, Redaction, Schema Validation & Live Ingestion', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    ensureEmp009Database();
    vi.spyOn(offlineMode, 'isOfflineBuildMode').mockReturnValue(false);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('redacts sensitive query parameters before logging URLs', () => {
    const clean = redactSensitiveUrl(
      'https://api.stlouisfed.org/fred/series/observations?series_id=DFII10&api_key=SECRET123&UserID=BEA999&apikey=TD777'
    );
    expect(clean).not.toContain('SECRET123');
    expect(clean).not.toContain('BEA999');
    expect(clean).not.toContain('TD777');
    expect(clean).toContain('***REDACTED***');
  });

  it('supports FRED api_key auth, persists VERIFIED non-demo observations cleanly, and prevents duplicate vintages', async () => {
    process.env.FRED_API_KEY = 'fred-test-secret-abc';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          observations: [{ date: '2026-12-19', value: '1.84' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const first = await probeEmp009Adapter('SRC-FRED', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(first.outcome).toBe('SUCCESS');
    expect(first.connectionStatus).toBe('CONNECTED');
    expect(first.recordsIngested).toBe(1);

    const calledUrl = String(fetchMock.mock.calls[0]?.[0] || '');
    expect(calledUrl).toContain('api_key=fred-test-secret-abc');

    const logRow = db
      .prepare(`SELECT request_url_redacted, records_ingested FROM emp009_source_retrieval_logs WHERE source_id = 'SRC-FRED' ORDER BY created_at DESC LIMIT 1`)
      .get() as { request_url_redacted: string; records_ingested: number };
    expect(logRow.request_url_redacted).not.toContain('fred-test-secret-abc');
    expect(logRow.records_ingested).toBe(1);

    const obs = db
      .prepare(`SELECT data_status, is_demo, original_release_value FROM emp009_macro_observations WHERE indicator_id = 'TIPS_10Y_REAL' AND data_vintage = '2026-12-19' AND is_demo = 0`)
      .get() as { data_status: string; is_demo: number; original_release_value: number } | undefined;
    expect(obs?.data_status).toBe('VERIFIED');
    expect(obs?.is_demo).toBe(0);
    expect(obs?.original_release_value).toBe(1.84);

    // Second run with same vintage deduplicates
    const second = await probeEmp009Adapter('SRC-FRED', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(second.recordsIngested).toBe(0);
  });

  it('uses BLS v2 HTTP POST JSON body with registrationkey and handles HTTP 429 cleanly', async () => {
    process.env.BLS_API_KEY = 'bls-test-secret-xyz';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'REQUEST_SUCCEEDED',
          Results: {
            series: [
              {
                seriesID: 'LNS14000000',
                data: [{ year: '2026', period: 'M11', value: '4.1' }],
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const okRes = await probeEmp009Adapter('SRC-BLS', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(okRes.outcome).toBe('SUCCESS');
    expect(okRes.connectionStatus).toBe('CONNECTED');
    expect(okRes.recordsIngested).toBe(1);

    const initArg = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(initArg.method).toBe('POST');
    const parsedBody = JSON.parse(String(initArg.body)) as { registrationkey?: string; seriesid?: string[] };
    expect(parsedBody.registrationkey).toBe('bls-test-secret-xyz');
    expect(parsedBody.seriesid).toContain('LNS14000000');

    const bls429Spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Too Many Requests', { status: 429 })
    );
    const rateRes = await probeEmp009Adapter('SRC-BLS', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    bls429Spy.mockRestore();
    expect(rateRes.outcome).toBe('HTTP_ERROR');
    expect(rateRes.httpStatus).toBe(429);
    expect(rateRes.connectionStatus).toBe('DEGRADED');
  });

  it('passes BEA UserID and rejects BEAAPI.Error envelopes', async () => {
    process.env.BEA_API_KEY = 'bea-test-secret-456';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          BEAAPI: {
            Results: {
              Data: [{ LineNumber: '1', TimePeriod: '2026Q3', DataValue: '2.4' }],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const okRes = await probeEmp009Adapter('SRC-BEA', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(okRes.outcome).toBe('SUCCESS');
    expect(okRes.recordsIngested).toBe(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('UserID=bea-test-secret-456');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ BEAAPI: { Error: { APIErrorDescription: 'Invalid UserID' } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const errRes = await probeEmp009Adapter('SRC-BEA', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(errRes.outcome).toBe('SCHEMA_INVALID');
    expect(errRes.connectionStatus).toBe('DEGRADED');
  });

  it('supports TWELVE_DATA_API_KEY fallback alongside INSTITUTIONAL_API_KEY for SRC-MARKET', async () => {
    delete process.env.INSTITUTIONAL_API_KEY;
    process.env.TWELVE_DATA_API_KEY = 'td-fallback-secret-999';

    const adapters = listEmp009Adapters();
    const market = adapters.find((a) => a.sourceId === 'SRC-MARKET')!;
    expect(market.credentialsConfigured).toBe(true);
    expect(market.envKeyName).toBe('TWELVE_DATA_API_KEY');

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'ok',
          values: [{ datetime: '2026-12-20', close: '3052.10' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await probeEmp009Adapter('SRC-MARKET', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(res.outcome).toBe('SUCCESS');
    expect(res.recordsIngested).toBe(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('apikey=td-fallback-secret-999');
  });

  it('validates ECB SDMX, SPDR PDF disclaimer vs CSV, and OFFLINE_BUILD_MODE guard in ingestPublicLiveObservations', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('%PDF-1.5 disclaimer', { status: 200, headers: { 'Content-Type': 'application/pdf' } })
    );
    const etfPdf = await probeEmp009Adapter('SRC-ETF', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(etfPdf.outcome).toBe('SCHEMA_INVALID');
    expect(etfPdf.connectionStatus).toBe('DEGRADED');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          dataSets: [{ series: { '0:0:0:0:0:0:0': { observations: { '0': [2.25] } } } }],
          structure: { dimensions: { observation: [{ values: [{ id: '2026-12' }] }] } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const ecbOk = await probeEmp009Adapter('SRC-GLOBAL-CB', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(ecbOk.outcome).toBe('SUCCESS');
    expect(ecbOk.recordsIngested).toBe(1);

    vi.spyOn(offlineMode, 'isOfflineBuildMode').mockReturnValue(true);
    const blockedSync = await ingestPublicLiveObservations('VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(blockedSync.syncedSources.length).toBe(0);
    expect(blockedSync.degradedOrOfflineSources.length).toBe(6);
  });
});
