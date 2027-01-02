import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp009-bea-etf-repair-'));
process.env.SUPREME_GOLD_DB_PATH = path.join(tempDir, 'test.db');

import * as offlineMode from '../../../server/offlineMode.ts';
import type * as MacroAdaptersMod from '../../src/adapters/macroAdapters.ts';
import type * as DbMod from '../../src/database/db.ts';
import type * as PitMod from '../../src/point-in-time/pitEngine.ts';

let macroAdapters: typeof MacroAdaptersMod;
let dbMod: typeof DbMod;
let pitMod: typeof PitMod;

const SAMPLE_SPDR_JSON = JSON.stringify({
  data: {
    total_tonnes: { value: '1,036.926', date: 'December 24, 2026' },
    total_ounces: { value: '33,338,202.71', date: 'December 24, 2026' },
    total_nav_usd: { value: 'US$ 121,435,550,506.18', date: 'December 24, 2026' },
    shares_outstanding: { value: '363,900,000', date: 'December 24, 2026' },
  },
  metadata: {
    dataOwner: 'World Gold Trust Services LLC',
    generatedDate: '2026-12-25 12:29:04',
    attribution: 'Data owned and published by World Gold Trust Services LLC.',
    dataFormat: 'JSON',
  },
});

const SAMPLE_BEA_SUCCESS_JSON = JSON.stringify({
  BEAAPI: {
    Results: {
      Data: [
        { TableName: 'T10101', SeriesCode: 'A191RL', LineNumber: '1', LineDescription: 'Gross domestic product', TimePeriod: '2022Q1', DataValue: '-1.6', CL_UNIT: 'Percent change', UNIT_MULT: '0' },
        { TableName: 'T10101', SeriesCode: 'A191RL', LineNumber: '1', LineDescription: 'Gross domestic product', TimePeriod: '2026Q2', DataValue: '2.8', CL_UNIT: 'Percent change', UNIT_MULT: '0' },
        { TableName: 'T10101', SeriesCode: 'A191RL', LineNumber: '1', LineDescription: 'Gross domestic product', TimePeriod: '2026Q3', DataValue: '3.1', CL_UNIT: 'Percent change', UNIT_MULT: '0' },
        { TableName: 'T10101', SeriesCode: 'A191RL', LineNumber: '1', LineDescription: 'Gross domestic product', TimePeriod: '2026Q4', DataValue: '...', CL_UNIT: 'Percent change', UNIT_MULT: '0' },
        { TableName: 'T10101', SeriesCode: 'DPCERL', LineNumber: '2', LineDescription: 'Personal consumption expenditures', TimePeriod: '2026Q3', DataValue: '3.5', CL_UNIT: 'Percent change', UNIT_MULT: '0' },
      ],
    },
  },
});

describe('EMP-009 Targeted Repair: SRC-BEA & SRC-ETF', () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    dbMod = await import('../../src/database/db.ts');
    macroAdapters = await import('../../src/adapters/macroAdapters.ts');
    pitMod = await import('../../src/point-in-time/pitEngine.ts');
    dbMod.ensureEmp009Database();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));
    dbMod.ensureEmp009Database();
    vi.spyOn(offlineMode, 'isOfflineBuildMode').mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  afterAll(() => {
    try {
      dbMod.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates retired SRC-ETF CSV URL to official api.spdrgoldshares.com JSON API and allows the host', () => {
    const etf = macroAdapters.listEmp009Adapters().find((a) => a.sourceId === 'SRC-ETF');
    expect(etf).toBeDefined();
    expect(etf?.endpointTemplate).toBe('https://api.spdrgoldshares.com/api/v1/data?product=gld&exchange=NYSE&lang=en');
    expect(() => macroAdapters.assertSafeAdapterUrl('https://api.spdrgoldshares.com/api/v1/data?product=gld&exchange=NYSE&lang=en')).not.toThrow();
  });

  it('parses official SPDR Gold Shares JSON, cross-checks ounces vs tonnes, persists with provenance, deduplicates, and isolates DEMO', async () => {
    const parsed = macroAdapters.parseSpdrGoldSharesJson(SAMPLE_SPDR_JSON, '2026-12-25T12:30:00.000Z');
    expect(parsed.asOfDate).toBe('2026-12-24');
    expect(parsed.totalTonnes).toBe(1036.926);
    expect(parsed.totalOunces).toBe(33338202.71);
    expect(parsed.dataOwner).toBe('World Gold Trust Services LLC');
    expect(parsed.candidates[0].sourceVersion).toBe('spdr-gld-api-v1');
    expect(parsed.candidates[0].sourceVersion.length).toBeLessThanOrEqual(32);
    expect(Math.abs(Number(parsed.candidates[0].auditDetails?.crossCheckDiffTonnes))).toBeLessThan(0.05);

    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_SPDR_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const first = await macroAdapters.probeEmp009Adapter('SRC-ETF', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(first.outcome).toBe('SUCCESS');
    expect(first.connectionStatus).toBe('CONNECTED');
    expect(first.recordsIngested).toBe(1);

    // Repeat identical fetch -> strictly deduplicated
    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_SPDR_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const second = await macroAdapters.probeEmp009Adapter('SRC-ETF', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(second.outcome).toBe('SUCCESS');
    expect(second.recordsIngested).toBe(0);

    // Verify LIVE observation persisted with exact provenance & DEMO remains isolated
    const liveRow = dbMod.db
      .prepare(`SELECT indicator_id, observation_period, original_release_value, source_version, unit, data_status, is_demo FROM emp009_macro_observations WHERE source_id = 'SRC-ETF' AND is_demo = 0`)
      .get() as Record<string, unknown>;
    expect(liveRow.indicator_id).toBe('ETF_GOLD_HOLDINGS');
    expect(liveRow.observation_period).toBe('2026-12-24');
    expect(liveRow.original_release_value).toBe(1036.926);
    expect(liveRow.source_version).toBe('spdr-gld-api-v1');
    expect(liveRow.unit).toBe('TONNES');
    expect(liveRow.data_status).toBe('VERIFIED');
    expect(liveRow.is_demo).toBe(0);

    const pitLive = pitMod.reconstructPointInTimeWorld('2026-12-30T00:00:00.000Z', { includeDemo: false });
    expect(pitLive.latestByIndicator.ETF_GOLD_HOLDINGS?.isDemo).toBe(false);
    expect(pitLive.latestByIndicator.ETF_GOLD_HOLDINGS?.effectiveValueAtAsOf).toBe(1036.926);

    // PDF binary continues to be honestly rejected
    fetchMock.mockResolvedValueOnce(new Response('%PDF-1.5 barlist', { status: 200, headers: { 'Content-Type': 'application/pdf' } }));
    const pdfRes = await macroAdapters.probeEmp009Adapter('SRC-ETF', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(pdfRes.outcome).toBe('SCHEMA_INVALID');
    expect(pdfRes.connectionStatus).toBe('DEGRADED');
  });

  it('handles BEA Results.Error envelope, redacts API key, retries once on NIPA retrieval error, selects latest quarter, and deduplicates', async () => {
    const fakeKey = 'bea-unit-test-secret-0001';
    process.env.BEA_API_KEY = fakeKey;

    // 1. Parse BEAAPI.Results.Error (live API envelope) with secret redaction
    const errPayload = JSON.stringify({
      BEAAPI: {
        Results: {
          Error: {
            APIErrorCode: '4',
            APIErrorDescription: `This UserId (${fakeKey}) is not active. Please activate it and try again.`,
          },
        },
      },
    });
    const parsedErr = macroAdapters.parseBeaNipaJson(errPayload, fakeKey);
    expect(parsedErr.ok).toBe(false);
    if (!parsedErr.ok) {
      expect(parsedErr.errorCode).toBe('4');
      expect(parsedErr.errorMessage).toContain('[Code 4]');
      expect(parsedErr.errorMessage).not.toContain(fakeKey);
      expect(parsedErr.isRetryableNipaRetrievalError).toBe(false);
    }

    // 2. Retry once with explicit completed years when "Error retrieving NIPA data" occurs
    const nipaErrPayload = JSON.stringify({
      BEAAPI: {
        Results: {
          Error: {
            APIErrorCode: '200',
            APIErrorDescription: 'Error retrieving NIPA data.',
          },
        },
      },
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock
      .mockResolvedValueOnce(new Response(nipaErrPayload, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(SAMPLE_BEA_SUCCESS_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const beaOk = await macroAdapters.probeEmp009Adapter('SRC-BEA', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(beaOk.outcome).toBe('SUCCESS');
    expect(beaOk.connectionStatus).toBe('CONNECTED');
    expect(beaOk.recordsIngested).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(firstUrl.pathname).toBe('/api/data/');
    expect(firstUrl.searchParams.get('datasetname')).toBe('NIPA');
    expect(firstUrl.searchParams.get('TableName')).toBe('T10101');
    expect(firstUrl.searchParams.get('Year')).toBe('LAST5');

    const retryUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    const curYear = new Date().getUTCFullYear();
    expect(retryUrl.searchParams.get('Year')).toBe(
      Array.from({ length: 5 }, (_, idx) => curYear - 5 + idx).join(',')
    );

    // Must select LATEST valid quarter (2026Q3 = 3.1%), NOT oldest row (2022Q1 = -1.6%) and NOT '...' (2026Q4)
    const gdpRow = dbMod.db
      .prepare(`SELECT observation_period, original_release_value, source_version, unit, data_status, is_demo FROM emp009_macro_observations WHERE indicator_id = 'GDP_QOQ_SAAR' AND source_id = 'SRC-BEA' AND is_demo = 0`)
      .get() as Record<string, unknown>;
    expect(gdpRow.observation_period).toBe('2026-Q3');
    expect(gdpRow.original_release_value).toBe(3.1);
    expect(gdpRow.source_version).toBe('bea-nipa-t10101-q');
    expect(gdpRow.unit).toBe('%');
    expect(gdpRow.data_status).toBe('VERIFIED');
    expect(gdpRow.is_demo).toBe(0);

    // Verify API key never logged
    const logRow = dbMod.db
      .prepare(`SELECT request_url_redacted FROM emp009_source_retrieval_logs WHERE source_id = 'SRC-BEA' ORDER BY created_at DESC LIMIT 1`)
      .get() as { request_url_redacted: string };
    expect(logRow.request_url_redacted).not.toContain(fakeKey);

    // Repeat fetch deduplicates cleanly
    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_BEA_SUCCESS_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const beaDup = await macroAdapters.probeEmp009Adapter('SRC-BEA', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(beaDup.outcome).toBe('SUCCESS');
    expect(beaDup.recordsIngested).toBe(0);
  });
});
