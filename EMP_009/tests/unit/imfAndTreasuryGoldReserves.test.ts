import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Strictly isolate test database in OS temp dir so zero synthetic test rows touch production DB
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp009-wgc-official-'));
process.env.SUPREME_GOLD_DB_PATH = path.join(tempDir, 'test.db');

import * as offlineMode from '../../../server/offlineMode.ts';
import type * as MacroAdaptersMod from '../../src/adapters/macroAdapters.ts';
import type * as DbMod from '../../src/database/db.ts';
import type * as Engine009Mod from '../../src/engines/engine-009/index.ts';
import type * as Engine012Mod from '../../src/engines/engine-012/index.ts';
import type * as PitMod from '../../src/point-in-time/pitEngine.ts';
import type * as VintageMod from '../../src/vintages/vintageStore.ts';

let macroAdapters: typeof MacroAdaptersMod;
let dbMod: typeof DbMod;
let engine009Mod: typeof Engine009Mod;
let engine012Mod: typeof Engine012Mod;
let pitMod: typeof PitMod;
let vintageMod: typeof VintageMod;

const SAMPLE_IMF_XML = `<?xml version="1.0" encoding="utf-8"?>
<message:StructureSpecificData xmlns:message="http://www.sdmx.org/resources/sdmxml/schemas/v2_1/message"
  xmlns:common="http://www.sdmx.org/resources/sdmxml/schemas/v2_1/common">
  <message:Header>
    <message:ID>TEST-IMF-IL</message:ID>
    <message:Prepared>2026-12-25T10:01:57Z</message:Prepared>
  </message:Header>
  <message:DataSet PUBLICATION_DATE="2026-12-25T10:01:57.000Z" UPDATE_DATE="2026-12-25T10:01:58.000Z">
    <Series COUNTRY="USA" INDICATOR="RGV_REVS" UNIT="FTO" FREQUENCY="M">
      <Obs TIME_PERIOD="2026-M10" OBS_VALUE="261498926.24"/>
      <Obs TIME_PERIOD="2026-M11" OBS_VALUE="261498926.24"/>
    </Series>
    <Series COUNTRY="POL" INDICATOR="RGV_REVS" UNIT="FTO" FREQUENCY="M">
      <Obs TIME_PERIOD="2026-M10" OBS_VALUE="22183693.63"/>
      <Obs TIME_PERIOD="2026-M11" OBS_VALUE="22513880.72"/>
    </Series>
    <Series COUNTRY="CHN" INDICATOR="RGV_REVS" UNIT="FTO" FREQUENCY="M">
      <Obs TIME_PERIOD="2026-M09" OBS_VALUE="77470127.00"/>
      <Obs TIME_PERIOD="2026-M10" OBS_VALUE="78300000.00"/>
    </Series>
    <Series COUNTRY="DEU" INDICATOR="RGV_REVS" UNIT="USD" FREQUENCY="M">
      <Obs TIME_PERIOD="2026-M11" OBS_VALUE="999999999"/>
    </Series>
  </message:DataSet>
</message:StructureSpecificData>`;

const SAMPLE_IMF_REVISED_XML = SAMPLE_IMF_XML
  .replace('PUBLICATION_DATE="2026-12-25T10:01:57.000Z"', 'PUBLICATION_DATE="2026-12-28T10:00:00.000Z"')
  .replace('OBS_VALUE="22513880.72"', 'OBS_VALUE="22674634.45"');

const SAMPLE_UST_JSON = JSON.stringify({
  data: [
    { record_date: '2026-11-30', facility_desc: 'Mint Held Gold - Deep Storage', location_desc: 'Fort Knox, KY', fine_troy_ounce_qty: '147341858.382' },
    { record_date: '2026-11-30', facility_desc: 'Mint Held Gold - Deep Storage', location_desc: 'West Point, NY', fine_troy_ounce_qty: '54067331.379' },
    { record_date: '2026-11-30', facility_desc: 'Mint Held Gold - Deep Storage', location_desc: 'Denver, CO', fine_troy_ounce_qty: '43853707.279' },
    { record_date: '2026-11-30', facility_desc: 'Federal Reserve Bank Held Gold', location_desc: 'FRBNY', fine_troy_ounce_qty: '16236029.201' },
    { record_date: '2026-10-31', facility_desc: 'Old Row Should Be Ignored', location_desc: 'N/A', fine_troy_ounce_qty: '123456.000' },
  ],
});

describe('EMP-009: SRC-WGC Optional & Free Official IMF / U.S. Treasury Gold Reserve Sources', () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    dbMod = await import('../../src/database/db.ts');
    macroAdapters = await import('../../src/adapters/macroAdapters.ts');
    engine009Mod = await import('../../src/engines/engine-009/index.ts');
    engine012Mod = await import('../../src/engines/engine-012/index.ts');
    pitMod = await import('../../src/point-in-time/pitEngine.ts');
    vintageMod = await import('../../src/vintages/vintageStore.ts');
    dbMod.ensureEmp009Database();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));
    dbMod.ensureEmp009Database();
    delete process.env.WGC_DATA_TOKEN;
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
      // ignore if shared handle already closed
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('marks SRC-WGC as OPTIONAL without mandatory credentials and registers free official IMF & UST adapters', () => {
    const adapters = macroAdapters.listEmp009Adapters();
    expect(adapters.length).toBe(12);

    const wgc = adapters.find((a) => a.sourceId === 'SRC-WGC');
    expect(wgc).toBeDefined();
    expect(wgc?.isOptional).toBe(true);
    expect(wgc?.requiresCredentials).toBe(false);

    const imf = adapters.find((a) => a.sourceId === 'SRC-IMF-IFS');
    expect(imf).toBeDefined();
    expect(imf?.isOptional).toBe(false);
    expect(imf?.requiresCredentials).toBe(false);
    expect(imf?.authMode).toBe('PUBLIC_REST');

    const ust = adapters.find((a) => a.sourceId === 'SRC-UST-GOLD');
    expect(ust).toBeDefined();
    expect(ust?.isOptional).toBe(false);
    expect(ust?.requiresCredentials).toBe(false);
    expect(ust?.authMode).toBe('PUBLIC_REST');

    expect(() => macroAdapters.assertSafeAdapterUrl('https://api.imf.org/external/sdmx/2.1/data/IMF.STA,IL/USA.RGV_REVS.FTO.M')).not.toThrow();
    expect(() => macroAdapters.assertSafeAdapterUrl('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/gold_reserve')).not.toThrow();
  });

  it('probes SRC-WGC without WGC_DATA_TOKEN honestly as OPTIONAL_UNCONFIGURED with zero outbound HTTP calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await macroAdapters.probeEmp009Adapter('SRC-WGC', 'VITEST-RUNNER', 'SYSTEM_ADMIN');

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.outcome).toBe('OPTIONAL_UNCONFIGURED');
    expect(res.connectionStatus).toBe('NOT_CONNECTED');
    expect(res.recordsIngested).toBe(0);
    expect(res.message).toContain('OPTIONAL');
    expect(res.message).toContain('MISSING');

    const logRow = dbMod.db
      .prepare(`SELECT outcome, records_ingested FROM emp009_source_retrieval_logs WHERE source_id = 'SRC-WGC' ORDER BY created_at DESC LIMIT 1`)
      .get() as { outcome: string; records_ingested: number };
    expect(logRow.outcome).toBe('OPTIONAL_UNCONFIGURED');
    expect(logRow.records_ingested).toBe(0);
  });

  it('parses IMF IL SDMX XML accurately, skips non-FTO series, and computes MoM delta only for consecutive reporters', () => {
    const parsed = macroAdapters.parseImfGoldReservesXml(SAMPLE_IMF_XML, '2026-12-25T12:00:00.000Z');

    expect(parsed.publicationDate).toBe('2026-12-25T10:01:57.000Z');
    expect(parsed.updateDate).toBe('2026-12-25T10:01:58.000Z');
    expect(parsed.skippedNonFtoSeries).toBe(1);
    expect(parsed.countriesParsed).toEqual(['CHN', 'POL', 'USA']);
    expect(parsed.deltaPeriod).toBe('2026-11');
    // CHN did not report 2026-11 so it MUST be excluded from 2026-11 consecutive-month delta
    expect(parsed.deltaPanelCountries).toEqual(['POL', 'USA']);

    const usa = parsed.candidates.find((c) => c.indicatorId === 'IMF_GOLD_HOLDINGS_USA')!;
    expect(usa.value).toBeCloseTo(261498926.24 / macroAdapters.FTO_PER_METRIC_TONNE, 3);
    expect(usa.sourceVersion.length).toBeLessThanOrEqual(32);
    expect(usa.auditDetails?.equivalentToWgcEstimatedDemand).toBe(false);

    const delta = parsed.candidates.find((c) => c.indicatorId === 'IMF_GOLD_NET_CHANGE_PANEL_TONNES')!;
    const expectedPolDelta = 22513880.72 / macroAdapters.FTO_PER_METRIC_TONNE - 22183693.63 / macroAdapters.FTO_PER_METRIC_TONNE;
    expect(delta.value).toBeCloseTo(expectedPolDelta, 2);
    expect(delta.sourceVersion.length).toBeLessThanOrEqual(32);
    expect(delta.auditDetails?.classification).toBe('REPORTED_HOLDINGS_DELTA');
    expect(delta.auditDetails?.equivalentToWgcEstimatedDemand).toBe(false);

    expect(() => macroAdapters.parseImfGoldReservesXml('<empty/>')).toThrow(/Series/);
  });

  it('parses U.S. Treasury gold_reserve JSON by summing all facilities on latest record_date', () => {
    const parsed = macroAdapters.parseUsTreasuryGoldReserveJson(SAMPLE_UST_JSON, '2026-12-25T12:00:00.000Z');

    expect(parsed.recordDate).toBe('2026-11-30');
    expect(parsed.facilityCount).toBe(4);
    expect(parsed.totalFineTroyOunces).toBeCloseTo(261498926.241, 3);

    const ust = parsed.candidates[0];
    expect(ust.indicatorId).toBe('UST_GOLD_HOLDINGS_TONNES');
    expect(ust.value).toBeCloseTo(8133.5258, 3);
    expect(ust.sourceVersion.length).toBeLessThanOrEqual(32);
    expect(ust.auditDetails?.equivalentToWgcEstimatedDemand).toBe(false);

    expect(() => macroAdapters.parseUsTreasuryGoldReserveJson('{"data":[]}')).toThrow(/data\[\]/);
  });

  it('persists live IMF & UST observations, deduplicates identical re-ingests, and appends revisions immutably', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    // 1. Initial IMF ingestion
    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_IMF_XML, { status: 200, headers: { 'Content-Type': 'application/xml' } }));
    const imfFirst = await macroAdapters.probeEmp009Adapter('SRC-IMF-IFS', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(imfFirst.outcome).toBe('SUCCESS');
    expect(imfFirst.recordsIngested).toBe(4); // USA, POL, CHN + panel delta
    expect(imfFirst.recordsRevised).toBe(0);

    // 2. Re-ingest identical payload -> strictly deduplicated
    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_IMF_XML, { status: 200, headers: { 'Content-Type': 'application/xml' } }));
    const imfDup = await macroAdapters.probeEmp009Adapter('SRC-IMF-IFS', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(imfDup.outcome).toBe('SUCCESS');
    expect(imfDup.recordsIngested).toBe(0);
    expect(imfDup.recordsRevised).toBe(0);

    // 3. Official revised value with newer PUBLICATION_DATE -> append-only revision (original untouched!)
    const originalPol = dbMod.db
      .prepare(`SELECT data_id, original_release_value FROM emp009_macro_observations WHERE indicator_id = 'IMF_GOLD_HOLDINGS_POL' AND is_demo = 0`)
      .get() as { data_id: string; original_release_value: number };

    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_IMF_REVISED_XML, { status: 200, headers: { 'Content-Type': 'application/xml' } }));
    const imfRev = await macroAdapters.probeEmp009Adapter('SRC-IMF-IFS', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(imfRev.outcome).toBe('SUCCESS');
    expect(imfRev.recordsIngested).toBe(0);
    expect(imfRev.recordsRevised).toBe(2); // POL + MoM delta

    const afterPol = dbMod.db
      .prepare(`SELECT original_release_value, revision_history_json FROM emp009_macro_observations WHERE data_id = ?`)
      .get(originalPol.data_id) as { original_release_value: number; revision_history_json: string };
    expect(afterPol.original_release_value).toBe(originalPol.original_release_value); // Immutable first-print preserved!
    expect(JSON.parse(afterPol.revision_history_json)).toHaveLength(1);

    const vintages = dbMod.db
      .prepare(`SELECT revision_number, value FROM emp009_data_vintages WHERE data_id = ? ORDER BY revision_number ASC`)
      .all(originalPol.data_id) as Array<{ revision_number: number; value: number }>;
    expect(vintages.length).toBe(2);
    expect(vintages[0].revision_number).toBe(0);
    expect(vintages[1].revision_number).toBe(1);
    expect(vintages[1].value).toBeCloseTo(22674634.45 / macroAdapters.FTO_PER_METRIC_TONNE, 3);

    // 4. U.S. Treasury ingestion + deduplication
    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_UST_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const ustFirst = await macroAdapters.probeEmp009Adapter('SRC-UST-GOLD', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(ustFirst.outcome).toBe('SUCCESS');
    expect(ustFirst.recordsIngested).toBe(1);

    fetchMock.mockResolvedValueOnce(new Response(SAMPLE_UST_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const ustDup = await macroAdapters.probeEmp009Adapter('SRC-UST-GOLD', 'VITEST-RUNNER', 'SYSTEM_ADMIN');
    expect(ustDup.recordsIngested).toBe(0);

    // 5. ENGINE-009 strict category separation (LIVE mode: includeDemo = false)
    const livePit = pitMod.reconstructPointInTimeWorld('2026-12-30T00:00:00.000Z', { includeDemo: false });
    const eng9Live = engine009Mod.runEngine009({ asOfIso: '2026-12-30T00:00:00.000Z', pit: livePit });

    expect(eng9Live.metrics.imfPanelHoldingsCount).toBe(3);
    expect(eng9Live.metrics.ustGoldHoldingsTonnes).toBeCloseTo(8133.5258, 3);
    expect(Math.abs(Number(eng9Live.metrics.usaReconciliationDiffTonnes))).toBeLessThan(0.01);
    expect(eng9Live.metrics.imfReportedNetChangePeriod).toBe('2026-11');
    // WGC & estimated central-bank demand MUST remain explicitly MISSING (never filled from IMF!)
    expect(eng9Live.metrics.wgcQuarterlyEstimateTonnes).toBeNull();
    expect(eng9Live.metrics.wgcSourceStatus).toBe('OPTIONAL_MISSING');
    expect(eng9Live.metrics.estimatedDemandStatus).toBe('MISSING');
    expect(eng9Live.metrics.demandEquivalenceNote).toBe('IMF_HOLDINGS_AND_DELTA_NOT_EQUIVALENT_TO_WGC_ESTIMATED_DEMAND');
    expect(eng9Live.isDemoDataUsed).toBe(false);

    // 6. ENGINE-012 preserves OPTIONAL/MISSING for WGC supply without inventing daily/monthly data
    const eng12Live = engine012Mod.runEngine012({ asOfIso: '2026-12-30T00:00:00.000Z', pit: livePit });
    expect(eng12Live.metrics.wgcTotalSupplyTonnes).toBeNull();
    expect(eng12Live.dataStatus).toBe('BLOCKED');

    // 7. DEMO isolation: adding a DEMO WGC row does NOT leak into includeDemo: false
    vintageMod.ingestMacroObservation(
      {
        indicatorId: 'CB_GOLD_NET_TONS',
        value: 222,
        releaseTimestamp: '2026-12-01T00:00:00.000Z',
        publicationTimestamp: '2026-12-01T00:00:00.000Z',
        availabilityTimestamp: '2026-12-01T00:00:00.000Z',
        observationPeriod: '2026-Q3',
        dataVintage: '2026-12-01',
        sourceId: 'SRC-WGC',
        sourceVersion: 'demo-benchmark',
        timezone: 'UTC',
        dataFrequency: 'QUARTERLY',
        unit: 'TONNES',
        dataStatus: 'DEMO',
        isDemo: true,
        isEstimate: true,
      },
      'VITEST-RUNNER',
      'SYSTEM_ADMIN'
    );

    const livePitAfter = pitMod.reconstructPointInTimeWorld('2026-12-30T00:00:00.000Z', { includeDemo: false });
    const eng9LiveAfter = engine009Mod.runEngine009({ asOfIso: '2026-12-30T00:00:00.000Z', pit: livePitAfter });
    expect(eng9LiveAfter.metrics.wgcSourceStatus).toBe('OPTIONAL_MISSING');
    expect(eng9LiveAfter.metrics.estimatedDemandStatus).toBe('MISSING');

    const withDemoPit = pitMod.reconstructPointInTimeWorld('2026-12-30T00:00:00.000Z', { includeDemo: true });
    const eng9WithDemo = engine009Mod.runEngine009({ asOfIso: '2026-12-30T00:00:00.000Z', pit: withDemoPit });
    expect(eng9WithDemo.metrics.wgcSourceStatus).toBe('DEMO_ONLY');
    expect(eng9WithDemo.isDemoDataUsed).toBe(true);
  });
});
