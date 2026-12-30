import { describe, expect, it, afterEach } from 'vitest';
import {
  calcWilderAdx,
  countRolloverNights,
  executeCanonicalResearchOn6YrArchive,
  executeCanonicalResearchOn6YrArchiveAsync,
  validateAndResolveFamilyParameters,
  type CanonicalResearchContract,
} from '../canonicalResearchContract.ts';
import {
  clearDukascopyArchiveCache,
  getDukascopyStrictIsOosSplit,
  isDukascopyArchiveAvailable,
  type DukascopyBidAskBar,
} from '../dukascopyArchiveAdapter.ts';
import {
  clearCsvArchiveCache,
  getCsvArchiveCacheTelemetry,
  loadM1SpotSampleArchive,
} from '../historicalCsvArchiveEngine.ts';
import {
  clearAllHistoricalCaches,
  getActiveResearchCycleStatus,
  getUnifiedHistoricalCacheTelemetry,
  runBoundedResearchCycle,
} from '../strategicResearchOrchestrator.ts';
import {
  clearGeminiClientCache,
  getGeminiClientTelemetry,
} from '../geminiEngine.ts';

afterEach(() => {
  clearAllHistoricalCaches();
  clearGeminiClientCache();
});

function makeSyntheticBars(count: number, startTs = Date.UTC(2025, 0, 6, 0, 0, 0)): DukascopyBidAskBar[] {
  const bars: DukascopyBidAskBar[] = [];
  let price = 2650;
  for (let i = 0; i < count; i++) {
    const ts = startTs + i * 3_600_000;
    const wave = Math.sin(i / 7) * 3.2 + Math.cos(i / 13) * 1.8;
    const open = price;
    const close = price + wave * 0.4;
    const high = Math.max(open, close) + 1.5;
    const low = Math.min(open, close) - 1.5;
    const spread = 0.28;
    bars.push({
      ts,
      closeTs: ts + 3_600_000,
      tsIsoUtc: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: 100,
      spread,
      data_source: 'SYNTHETIC_TEST',
      is_demo: 1,
      bidOpen: open,
      bidHigh: high,
      bidLow: low,
      bidClose: close,
      askOpen: open + spread,
      askHigh: high + spread,
      askLow: low + spread,
      askClose: close + spread,
      spreadOpen: spread,
      spreadClose: spread,
      spreadMin: spread,
      spreadMax: spread,
      spreadMean: spread,
      tickCount: 100,
      m1BarsPresent: 60,
      m1BarsExpected: 60,
      isFullBucket: true,
      negSpreadTicks: 0,
      policyClass: 'VALID',
    });
    price = close;
  }
  return bars;
}

describe('Master Resource Efficiency & Execution Architecture Regression Suite', () => {
  it('calcWilderAdx wrapper preserves warmup nulls and finite [0,100] values', () => {
    const bars = makeSyntheticBars(80);
    const adx = calcWilderAdx(bars, 14);
    expect(adx.length).toBe(bars.length);
    for (let i = 0; i < 27; i++) {
      expect(adx[i]).toBeNull();
    }
    for (let i = 27; i < bars.length; i++) {
      expect(adx[i]).not.toBeNull();
      expect(adx[i]!).toBeGreaterThanOrEqual(0);
      expect(adx[i]!).toBeLessThanOrEqual(100);
    }
  });

  it('countRolloverNights pure integer day-of-week math matches Date.getUTCDay() across full week', () => {
    // 2025-01-05 is Sunday 00:00 UTC
    const sun = Date.UTC(2025, 0, 5, 12, 0, 0);
    const mon = sun + 86_400_000;
    const tue = mon + 86_400_000;
    const wed = tue + 86_400_000;
    const thu = wed + 86_400_000;
    const fri = thu + 86_400_000;
    const sat = fri + 86_400_000;
    const nextSun = sat + 86_400_000;

    expect(countRolloverNights(sun, mon)).toBe(1); // Sun->Mon
    expect(countRolloverNights(mon, tue)).toBe(1); // Mon->Tue
    expect(countRolloverNights(tue, wed)).toBe(1); // Tue->Wed
    expect(countRolloverNights(wed, thu)).toBe(3); // Wed->Thu triple swap
    expect(countRolloverNights(thu, fri)).toBe(1); // Thu->Fri
    expect(countRolloverNights(fri, sat)).toBe(0); // Sat closed
    expect(countRolloverNights(sat, nextSun)).toBe(0); // Sun closed
    expect(countRolloverNights(wed, nextSun)).toBe(4); // Thu(3) + Fri(1) + Sat(0) + Sun(0)
  });

  it('enforces bounded byte-budgeted CSV archive and sample caches and exposes unified telemetry', () => {
    clearAllHistoricalCaches();
    loadM1SpotSampleArchive();
    const csvTel = getCsvArchiveCacheTelemetry();
    expect(csvTel.maxCachedSamples).toBe(1);
    expect(csvTel.cachedSamples.length).toBeLessThanOrEqual(1);
    expect(csvTel.maxCacheBytes).toBeGreaterThanOrEqual(8 * 1024 * 1024);
    expect(csvTel.estimatedTotalBytes).toBeLessThanOrEqual(csvTel.maxCacheBytes);

    const unified = getUnifiedHistoricalCacheTelemetry();
    expect(unified.combinedMaxBudgetBytes).toBe(
      unified.dukascopy.maxCacheBytes + unified.csvArchive.maxCacheBytes
    );
    expect(unified.totalEstimatedBytes).toBe(
      unified.dukascopy.estimatedCacheBytes + unified.csvArchive.estimatedTotalBytes
    );

    clearCsvArchiveCache();
    clearDukascopyArchiveCache();
    expect(getUnifiedHistoricalCacheTelemetry().totalEstimatedBytes).toBe(0);
  });

  it('geminiEngine disables response caching by default for governance and fresh-evidence safety', () => {
    clearGeminiClientCache();
    const tel = getGeminiClientTelemetry();
    expect(tel.defaultResponseCacheEnabled).toBe(false);
    expect(tel.maxCachedClients).toBe(2);
    expect(tel.maxResponseCacheEntries).toBeLessThanOrEqual(64);
  });

  it('sync and cooperative async canonical engines produce bit-for-bit identical results on H1', async () => {
    if (!isDukascopyArchiveAvailable('H1')) return;
    const split = getDukascopyStrictIsOosSplit('H1');
    const { effectiveParameters } = validateAndResolveFamilyParameters('DONCHIAN_EMA_TREND', {
      donchianPeriod: 20,
      trendEma: 50,
      atrPeriod: 14,
      atrMultSl: 1.8,
      rrRatio: 2.2,
      maxHoldBars: 72,
    });
    const contract: CanonicalResearchContract = {
      strategyId: 'TEST-PARITY-DONT-H1',
      strategyCode: 'DONT-001',
      strategyVersion: '2.0.0',
      hypothesisId: 'HYP-PARITY-H1',
      family: 'DONCHIAN_EMA_TREND',
      provenance: {
        ownerUnit: 'EMP-005',
        taskId: null,
        experimentId: null,
        createdAtUtc: new Date().toISOString(),
      },
      instrument: 'XAUUSD',
      timeframe: 'H1',
      entryRules: ['Causal Donchian breakout'],
      exitRules: ['SL/TP/MaxHold'],
      stopLossLogic: '1.8x ATR',
      takeProfitLogic: '2.2R',
      positionSizingAssumptions: { riskPerTradePct: 0.5, contractSizeOz: 100 },
      costModel: {
        bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK',
        spreadPipsFallback: 2.2,
        commissionPerLotUsd: 7.0,
        slippagePerSideUsd: 0.05,
        swapPerNightUsd: 3.5,
      },
      executionTiming: 'NEXT_BAR_OPEN_CAUSAL',
      parameters: effectiveParameters,
      allowedSessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      maxSpreadUsdFilter: 0.9,
      requireMtfAlignment: true,
      seed: 42,
    };

    const syncRes = executeCanonicalResearchOn6YrArchive(contract, {
      preloadedSplit: split,
      mcPaths: 500,
      bootstrapIterations: 500,
      totalFamilyTrials: 9,
    });
    const asyncRes = await executeCanonicalResearchOn6YrArchiveAsync(contract, {
      preloadedSplit: split,
      mcPaths: 500,
      bootstrapIterations: 500,
      totalFamilyTrials: 9,
    });

    expect(asyncRes.contractHash).toBe(syncRes.contractHash);
    expect(asyncRes.validation.isMetrics).toEqual(syncRes.validation.isMetrics);
    expect(asyncRes.validation.oosMetrics).toEqual(syncRes.validation.oosMetrics);
    expect(asyncRes.validation.walkForward).toEqual(syncRes.validation.walkForward);
    expect(asyncRes.validation.bootstrap95Ci).toEqual(syncRes.validation.bootstrap95Ci);
    expect(asyncRes.validation.monteCarlo).toEqual(syncRes.validation.monteCarlo);
    expect(asyncRes.validation.dsr).toEqual(syncRes.validation.dsr);
  });

  it('single-flight guard blocks concurrent runBoundedResearchCycle calls and releases lock cleanly', async () => {
    if (!isDukascopyArchiveAvailable('H1')) return;
    expect(getActiveResearchCycleStatus().inFlight).toBe(false);

    const firstPromise = runBoundedResearchCycle({
      timeframe: 'H1',
      batchSize: 1,
      useCache: true,
      fastScreenBeforeFullValidation: true,
      mcPaths: 200,
      bootstrapIterations: 200,
      triggerSource: 'TEST_SINGLE_FLIGHT_1',
      seed: 77,
    });

    // While firstPromise is actively running synchronously/cooperatively, a second overlapping call must reject.
    let conflictCaught = false;
    try {
      await runBoundedResearchCycle({
        timeframe: 'H1',
        batchSize: 1,
        useCache: true,
        fastScreenBeforeFullValidation: true,
        mcPaths: 200,
        bootstrapIterations: 200,
        triggerSource: 'TEST_SINGLE_FLIGHT_2',
        seed: 78,
      });
    } catch (err) {
      conflictCaught = err instanceof Error && err.message.startsWith('RESEARCH_CYCLE_IN_FLIGHT');
    }

    await firstPromise;
    expect(conflictCaught).toBe(true);
    expect(getActiveResearchCycleStatus().inFlight).toBe(false);
  });
});
