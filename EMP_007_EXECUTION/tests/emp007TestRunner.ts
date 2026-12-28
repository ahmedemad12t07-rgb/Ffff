/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Comprehensive 40-Test Executable Suite (T01..T30 Core + T31..T40 Required Additional Edge/Security Tests)
 * Executes real engines, DB invariants, ledger checks, and restores clean model state.
 */
import assert from 'node:assert/strict';
import { db } from '../../server/db.ts';
import {
  EMP007_MODEL_VERSION,
  ensureEmp007Database,
  recordEmp007TestOutcome,
  verifyEmp007AuditChain,
} from '../backend/db.ts';
import { E01EntryConditionEngine } from '../backend/engines/e01_entry_condition.ts';
import { E02EntryLocationEngine } from '../backend/engines/e02_entry_location.ts';
import { E03EntryTimingEngine } from '../backend/engines/e03_entry_timing.ts';
import { E04EntryConfirmationEngine } from '../backend/engines/e04_entry_confirmation.ts';
import { E05EntryQualityEngine } from '../backend/engines/e05_entry_quality.ts';
import { E06MultiTimeframeEntryEngine } from '../backend/engines/e06_multi_timeframe_entry.ts';
import { E07StructureEntryEngine } from '../backend/engines/e07_structure_entry.ts';
import { E08PriceActionEntryEngine } from '../backend/engines/e08_price_action_entry.ts';
import { E09LiquidityEntryEngine } from '../backend/engines/e09_liquidity_entry.ts';
import { E10ZoneBasedEntryEngine } from '../backend/engines/e10_zone_based_entry.ts';
import { E11VolatilityAdaptiveEntryEngine } from '../backend/engines/e11_volatility_adaptive_entry.ts';
import { E12FixedStopEngine } from '../backend/engines/e12_fixed_stop.ts';
import { E13StructuralStopEngine } from '../backend/engines/e13_structural_stop.ts';
import { E14VolatilityStopEngine } from '../backend/engines/e14_volatility_stop.ts';
import { E15TargetOptimizationEngine } from '../backend/engines/e15_target_optimization.ts';
import { E16PartialExitEngine } from '../backend/engines/e16_partial_exit.ts';
import { E17TrailingStopEngine } from '../backend/engines/e17_trailing_stop.ts';
import { E18BreakEvenEngine } from '../backend/engines/e18_break_even.ts';
import { E19TradeManagementEngine } from '../backend/engines/e19_trade_management.ts';
import { E20TimeBasedExitEngine } from '../backend/engines/e20_time_based_exit.ts';
import { E21SessionExitEngine } from '../backend/engines/e21_session_exit.ts';
import { E22NewsAwareExitEngine } from '../backend/engines/e22_news_aware_exit.ts';
import { E23BidAskSpreadEngine } from '../backend/engines/e23_bid_ask_spread.ts';
import { E24SlippageLatencyEngine } from '../backend/engines/e24_slippage_latency.ts';
import { computeIndependentFinancialLedger, E25FillMarketEventEngine } from '../backend/engines/e25_fill_market_event_sim.ts';
import { E26TradeMeasurementEngine } from '../backend/engines/e26_trade_measurement.ts';
import { E27StatisticalPerformanceEngine } from '../backend/engines/e27_statistical_performance.ts';
import { E30ResearchRegistryEngine } from '../backend/engines/e30_research_registry.ts';
import { EMP007_ALL_ENGINES } from '../backend/engines/index.ts';
import {
  buildAll12PeerContracts,
  exportEmp007ReportCsv,
  exportEmp007ReportPdf,
  forbidEmp007ProhibitedAction,
  generateEmp007Report,
} from '../backend/governanceReportsContracts.ts';
import {
  buildSyntheticDemoBars,
  ensureSeededDemoDatasets,
  loadDatasetBars,
  validateAndIngestHistoricalDataset,
} from '../backend/instrumentAndDataEngine.ts';
import {
  buildDefaultSimulationConfig,
  runExecutionSimulation,
  runWalkForwardAndRobustness,
  simulateOverBars,
} from '../backend/labAndValidationEngine.ts';
import type { Emp007TestExecutionRecord, MarketBar } from '../backend/types.ts';
import { verifyEmp007FirestoreRulesStatic } from './security/firestoreRulesStaticCheck.ts';

function makeBar(ts: number, o: number, h: number, l: number, c: number, spread = 0.25, vol = 200): MarketBar {
  return {
    ts,
    isoTime: new Date(ts).toISOString(),
    open: o,
    high: h,
    low: l,
    close: c,
    bidOpen: o,
    bidHigh: h,
    bidLow: l,
    bidClose: c,
    askOpen: Number((o + spread).toFixed(3)),
    askHigh: Number((h + spread).toFixed(3)),
    askLow: Number((l + spread).toFixed(3)),
    askClose: Number((c + spread).toFixed(3)),
    spreadPrice: spread,
    volume: vol,
    isClosed: true,
  };
}

export async function runAll40Emp007Tests(actorId = 'QA_RUNNER', actorRole = 'AUDITOR') {
  ensureEmp007Database();
  const seeded = ensureSeededDemoDatasets();
  const { dataset: m15Ds, bars: m15Bars, spec } = loadDatasetBars(seeded.m15Id);
  const { bars: h1Bars } = loadDatasetBars(seeded.h1Id);
  const { bars: h4Bars } = loadDatasetBars(seeded.h4Id);

  const results: Emp007TestExecutionRecord[] = [];
  const metaRows = db
    .prepare(`SELECT test_id, category, objective, input_dataset, expected_result FROM emp007_validation_evidence ORDER BY test_id ASC`)
    .all() as Array<{ test_id: string; category: string; objective: string; input_dataset: string; expected_result: string }>;
  const metaMap = new Map(metaRows.map((r) => [r.test_id, r]));

  const runCase = async (testId: string, fn: () => Promise<{ actual: string; evidence: string }> | { actual: string; evidence: string }) => {
    const meta = metaMap.get(testId) || {
      test_id: testId,
      category: 'General',
      objective: testId,
      input_dataset: 'XAUUSD',
      expected_result: 'PASS',
    };
    const tsNow = new Date().toISOString();
    try {
      const out = await fn();
      const rec: Emp007TestExecutionRecord = {
        testId,
        category: meta.category,
        objective: meta.objective,
        inputDataset: meta.input_dataset,
        expectedResult: meta.expected_result,
        actualResult: out.actual,
        evidence: out.evidence,
        executionTimestamp: tsNow,
        softwareVersion: EMP007_MODEL_VERSION,
        status: 'PASS',
      };
      recordEmp007TestOutcome(rec);
      results.push(rec);
    } catch (err) {
      const rec: Emp007TestExecutionRecord = {
        testId,
        category: meta.category,
        objective: meta.objective,
        inputDataset: meta.input_dataset,
        expectedResult: meta.expected_result,
        actualResult: err instanceof Error ? err.message : String(err),
        evidence: 'Assertion failed during live execution',
        executionTimestamp: tsNow,
        softwareVersion: EMP007_MODEL_VERSION,
        status: 'FAIL',
      };
      recordEmp007TestOutcome(rec);
      results.push(rec);
    }
  };

  assert.equal(EMP007_ALL_ENGINES.length, 30, 'Must expose exactly 30 modular engine descriptors');

  await runCase('T01', () => {
    const r = E01EntryConditionEngine.process({ bars: m15Bars, barIndex: 25, direction: 'LONG' });
    assert.equal(r.ok, true);
    const bad = E01EntryConditionEngine.process({ bars: m15Bars, barIndex: 2, direction: 'LONG' });
    assert.equal(bad.ok, false);
    return { actual: `pass=${r.output?.conditionPass}; invalidBarRejected=${!bad.ok}`, evidence: r.deterministicHash.slice(0, 16) };
  });

  await runCase('T02', () => {
    const r = E02EntryLocationEngine.process({ bars: m15Bars, barIndex: 35, direction: 'LONG' });
    assert.equal(r.ok, true);
    assert.ok(r.output && r.output.rangePositionPct >= 0 && r.output.rangePositionPct <= 100);
    return { actual: `band=${r.output?.locationBand}, pos=${r.output?.rangePositionPct}%`, evidence: r.deterministicHash.slice(0, 16) };
  });

  await runCase('T03', () => {
    const imm = E03EntryTimingEngine.process({ bars: m15Bars, barIndex: 30, direction: 'LONG', timingMode: 'IMMEDIATE' });
    const pb = E03EntryTimingEngine.process({ bars: m15Bars, barIndex: 30, direction: 'LONG', timingMode: 'PULLBACK' });
    assert.ok(imm.ok && pb.ok && pb.output!.triggerPrice < imm.output!.triggerPrice);
    return { actual: `imm=${imm.output?.triggerPrice}, pb=${pb.output?.triggerPrice}`, evidence: `delayBars=${pb.output?.delayBars}` };
  });

  await runCase('T04', () => {
    const r = E04EntryConfirmationEngine.process({ bars: m15Bars, barIndex: 30, direction: 'LONG', minConfirmations: 2 });
    assert.equal(r.ok, true);
    assert.equal(r.output?.factors.length, 3);
    return { actual: `confirmations=${r.output?.confirmationsCount}/3`, evidence: r.deterministicHash.slice(0, 16) };
  });

  await runCase('T05', () => {
    const hi = E05EntryQualityEngine.process({ conditionPass: true, locationScore: 90, confirmationsCount: 3, spreadPrice: 0.18, mtfAligned: true, volatilityState: 'NORMAL' });
    const lo = E05EntryQualityEngine.process({ conditionPass: true, locationScore: 20, confirmationsCount: 1, spreadPrice: 0.75, mtfAligned: false, volatilityState: 'LOW' });
    assert.ok(hi.output!.qualityScore > lo.output!.qualityScore);
    return { actual: `high=${hi.output?.qualityScore} (${hi.output?.tier}) > low=${lo.output?.qualityScore}`, evidence: 'Cohort separation verified' };
  });

  await runCase('T06', () => {
    const tEval = m15Bars[40];
    const futureInjected = [...h1Bars, makeBar(tEval.ts + 3600_000, 2900, 2910, 2899, 2908)];
    const r = E06MultiTimeframeEntryEngine.process({ m15Bar: tEval, h1Bars: futureInjected, h4Bars, direction: 'LONG' });
    assert.equal(r.ok, true);
    assert.ok((r.output?.futureBarsExcludedCount ?? 0) >= 1);
    return { actual: `excludedFutureBars=${r.output?.futureBarsExcludedCount}`, evidence: `h1=${r.output?.h1Bias}, h4=${r.output?.h4Bias}` };
  });

  await runCase('T07', () => {
    const r = E07StructureEntryEngine.process({ bars: m15Bars, barIndex: 42, direction: 'LONG' });
    assert.equal(r.ok, true);
    assert.ok(['BOS_CONFIRMED', 'CHOCH_RECLAIM', 'NONE'].includes(r.output!.structureSignal));
    return { actual: `signal=${r.output?.structureSignal}, pivot=${r.output?.referencePivotPrice}`, evidence: r.deterministicHash.slice(0, 16) };
  });

  await runCase('T08', () => {
    const b0 = makeBar(1000, 2850, 2851, 2848, 2849);
    const b1 = makeBar(2000, 2848.5, 2854, 2848, 2853.5);
    const r = E08PriceActionEntryEngine.process({ bars: [b0, b1], barIndex: 1, direction: 'LONG' });
    assert.equal(r.output?.pattern, 'ENGULFING');
    return { actual: `pattern=${r.output?.pattern}, body=${r.output?.bodyRatioPct}%`, evidence: 'Bullish engulfing verified' };
  });

  await runCase('T09', () => {
    const seq = buildSyntheticDemoBars('M15', 18, 7009);
    const r = E09LiquidityEntryEngine.process({ bars: seq, barIndex: 16, direction: 'LONG' });
    assert.equal(r.ok, true);
    return { actual: `swept=${r.output?.sweepDetected}, reclaimed=${r.output?.reclaimed}`, evidence: `level=${r.output?.sweptLevelPrice}` };
  });

  await runCase('T10', () => {
    const r = E10ZoneBasedEntryEngine.process({ bars: m15Bars, barIndex: 35, direction: 'LONG', zoneBufferPrice: 2.0 });
    assert.equal(r.ok, true);
    return { actual: `zone=[${r.output?.zoneLower}, ${r.output?.zoneUpper}], touched=${r.output?.zoneTouched}`, evidence: r.deterministicHash.slice(0, 16) };
  });

  await runCase('T11', () => {
    const r = E11VolatilityAdaptiveEntryEngine.process({ bars: m15Bars, barIndex: 30 });
    assert.equal(r.ok, true);
    assert.ok(r.output!.atr14 > 0);
    return { actual: `atr14=${r.output?.atr14}, state=${r.output?.volatilityState}`, evidence: `allowed=${r.output?.entryAllowed}` };
  });

  await runCase('T12', () => {
    const okLong = E12FixedStopEngine.process({ entryPrice: 2850, direction: 'LONG', stopDistancePrice: 4 });
    const badZero = E12FixedStopEngine.process({ entryPrice: 2850, direction: 'SHORT', stopDistancePrice: -2 });
    assert.equal(okLong.output?.stopPrice, 2846);
    assert.equal(okLong.output?.r0, 4);
    assert.equal(badZero.ok, false);
    return { actual: `LONG stop=${okLong.output?.stopPrice}, invalidRejected=${!badZero.ok}`, evidence: `R0=${okLong.output?.r0}` };
  });

  await runCase('T13', () => {
    const r = E13StructuralStopEngine.process({ bars: m15Bars, barIndex: 30, entryPrice: m15Bars[30].close, direction: 'LONG', bufferPrice: 0.7 });
    assert.equal(r.ok, true);
    assert.ok(r.output!.r0 > 0 && r.output!.stopPrice < m15Bars[30].close);
    return { actual: `stop=${r.output?.stopPrice}, anchor=${r.output?.anchorSwingPrice}`, evidence: `R0=${r.output?.r0}` };
  });

  await runCase('T14', () => {
    const r = E14VolatilityStopEngine.process({ bars: m15Bars, barIndex: 30, entryPrice: m15Bars[30].close, direction: 'SHORT', atrMultiplier: 1.5 });
    assert.equal(r.ok, true);
    assert.ok(r.output!.stopPrice > m15Bars[30].close && r.output!.r0 > 0);
    return { actual: `SHORT stop=${r.output?.stopPrice}, atr=${r.output?.atr14}`, evidence: `R0=${r.output?.r0}` };
  });

  await runCase('T15', () => {
    const good = E15TargetOptimizationEngine.process({ entryPrice: 2850, stopPrice: 2845, direction: 'LONG', targetRR: 2.4 });
    const bad = E15TargetOptimizationEngine.process({ entryPrice: 2850, stopPrice: 2845, direction: 'LONG', targetPrice: 2848 });
    assert.equal(good.output?.targetPrice, 2862);
    assert.equal(good.output?.plannedRR, 2.4);
    assert.equal(bad.ok, false);
    return { actual: `TP=${good.output?.targetPrice} (RR=${good.output?.plannedRR}); invertedRejected=${!bad.ok}`, evidence: `G0=${good.output?.g0}` };
  });

  await runCase('T16', () => {
    const r = E16PartialExitEngine.process({ entryPrice: 2850, currentPrice: 2855.5, r0: 5, direction: 'LONG', openLots: 0.4, triggerAtR: 1.0, closeFraction: 0.5 });
    assert.equal(r.output?.shouldTrigger, true);
    assert.equal(r.output?.closedLots, 0.2);
    assert.equal(r.output?.remainingLots, 0.2);
    return { actual: `triggered=${r.output?.shouldTrigger}, closed=${r.output?.closedLots}, rem=${r.output?.remainingLots}`, evidence: `currentR=${r.output?.currentR}` };
  });

  await runCase('T17', () => {
    const r = E17TrailingStopEngine.process({ direction: 'LONG', entryPrice: 2850, currentStopPrice: 2852, favorablePrice: 2860, r0: 4, triggerAtR: 1.5, trailDistancePrice: 3 });
    assert.equal(r.output?.updatedStopPrice, 2857);
    const noWiden = E17TrailingStopEngine.process({ direction: 'LONG', entryPrice: 2850, currentStopPrice: 2858, favorablePrice: 2859, r0: 4, triggerAtR: 1.5, trailDistancePrice: 3 });
    assert.equal(noWiden.output?.updatedStopPrice, 2858);
    return { actual: `raised=${r.output?.updatedStopPrice}; adverseWidenBlocked=${noWiden.output?.updatedStopPrice}`, evidence: 'Monotonic invariant passed' };
  });

  await runCase('T18', () => {
    const r = E18BreakEvenEngine.process({
      direction: 'LONG',
      entryPrice: 2850,
      currentStopPrice: 2845,
      favorablePrice: 2856,
      r0: 5,
      triggerAtR: 1.0,
      mode: 'NET_BE',
      commissionPerLotUsd: 7,
      estimatedSlippagePrice: 0.1,
      contractSize: 100,
      lots: 0.2,
    });
    assert.ok(r.output!.netBreakEven > r.output!.commissionAdjustedBreakEven && r.output!.commissionAdjustedBreakEven > r.output!.priceBreakEven);
    return { actual: `PriceBE=${r.output?.priceBreakEven}, CommBE=${r.output?.commissionAdjustedBreakEven}, NetBE=${r.output?.netBreakEven}`, evidence: 'Strict inequality passed' };
  });

  await runCase('T19', () => {
    const r = E19TradeManagementEngine.process({
      stopTriggered: true,
      targetTriggered: true,
      newsExitTriggered: false,
      sessionExitTriggered: false,
      timeExitTriggered: true,
      breakEvenCandidateStop: 2850,
      trailingCandidateStop: null,
      currentStop: 2845,
      direction: 'LONG',
    });
    assert.equal(r.output?.action, 'CLOSE_STOP');
    return { actual: `action=${r.output?.action}, priority=${r.output?.priorityApplied}`, evidence: 'SL priority over TP/Time verified' };
  });

  await runCase('T20', () => {
    const r = E20TimeBasedExitEngine.process({ holdBars: 24, maxHoldBars: 24, currentR: 0.1 });
    assert.equal(r.output?.shouldExit, true);
    assert.equal(r.output?.reason, 'MAX_HOLD_EXPIRED');
    return { actual: `shouldExit=${r.output?.shouldExit}, reason=${r.output?.reason}`, evidence: 'Max hold horizon enforced' };
  });

  await runCase('T21', () => {
    const rolloverTs = Date.UTC(2026, 2, 10, 21, 15);
    const r = E21SessionExitEngine.process({ barTs: rolloverTs, exitBeforeRollover: true });
    assert.equal(r.output?.shouldExit, true);
    assert.equal(r.output?.session, 'ROLLOVER');
    return { actual: `session=${r.output?.session}, shouldExit=${r.output?.shouldExit}`, evidence: r.output?.reason || '' };
  });

  await runCase('T22', () => {
    const r = E22NewsAwareExitEngine.process({ barTs: Date.UTC(2026, 2, 10, 13, 30), emp008FeedConfigured: false });
    assert.equal(r.ok, true);
    assert.equal(r.output?.newsContextStatus, 'UNAVAILABLE_NO_EMP008_FEED');
    return { actual: `status=${r.output?.newsContextStatus}`, evidence: r.limitations[0] || '' };
  });

  await runCase('T23', () => {
    const longIn = E23BidAskSpreadEngine.process({ bidPrice: 2850, spreadPrice: 0.3, direction: 'LONG', action: 'ENTRY', lots: 1, contractSize: 100, costBasis: 'EMBEDDED_IN_BID_ASK' });
    const longOut = E23BidAskSpreadEngine.process({ bidPrice: 2855, spreadPrice: 0.3, direction: 'LONG', action: 'EXIT', lots: 1, contractSize: 100, costBasis: 'EMBEDDED_IN_BID_ASK' });
    const shortIn = E23BidAskSpreadEngine.process({ bidPrice: 2850, spreadPrice: 0.3, direction: 'SHORT', action: 'ENTRY', lots: 1, contractSize: 100, costBasis: 'EMBEDDED_IN_BID_ASK' });
    const shortOut = E23BidAskSpreadEngine.process({ bidPrice: 2845, spreadPrice: 0.3, direction: 'SHORT', action: 'EXIT', lots: 1, contractSize: 100, costBasis: 'EMBEDDED_IN_BID_ASK' });
    assert.equal(longIn.output?.executionPrice, 2850.3);
    assert.equal(longOut.output?.executionPrice, 2855);
    assert.equal(shortIn.output?.executionPrice, 2850);
    assert.equal(shortOut.output?.executionPrice, 2845.3);
    return { actual: `LONG=${longIn.output?.executionPrice}->${longOut.output?.executionPrice}; SHORT=${shortIn.output?.executionPrice}->${shortOut.output?.executionPrice}`, evidence: 'Bid/Ask asymmetry verified' };
  });

  await runCase('T24', () => {
    const r = E24SlippageLatencyEngine.process({ quotedPrice: 2850, direction: 'LONG', action: 'ENTRY', baseSlippagePrice: 0.15, volatilityMultiplier: 1.5, latencyBars: 1, lots: 0.5, contractSize: 100 });
    assert.ok(r.output!.adjustedPrice > 2850 && r.output!.slippageCostUsd > 0);
    return { actual: `adjusted=${r.output?.adjustedPrice}, costUsd=$${r.output?.slippageCostUsd}`, evidence: 'Adverse slippage + latency verified' };
  });

  await runCase('T25', () => {
    const missLimit = E25FillMarketEventEngine.process({
      direction: 'LONG',
      orderType: 'LIMIT',
      requestedPrice: 2840,
      initialLots: 0.5,
      entryBar: makeBar(Date.UTC(2026, 2, 10, 10, 0), 2850, 2854, 2848, 2852, 0.2),
    });
    assert.equal(missLimit.output?.finalState, 'CANCELLED');
    assert.ok(missLimit.output!.stateHistory.length >= 4);
    return { actual: `finalState=${missLimit.output?.finalState}, transitions=${missLimit.output?.stateHistory.length}`, evidence: 'CREATED->VALIDATED->ACTIVE->CANCELLED' };
  });

  await runCase('T26', () => {
    const emb = computeIndependentFinancialLedger({
      tradeId: 'T26-E',
      direction: 'LONG',
      lots: 1,
      contractSize: 100,
      costBasis: 'EMBEDDED_IN_BID_ASK',
      requestedEntryMid: 2850.1,
      requestedExitMid: 2860.1,
      executedEntryPrice: 2850.2,
      executedExitPrice: 2860.0,
      entrySpreadPrice: 0.2,
      exitSpreadPrice: 0.2,
      slippageCostUsd: 10,
      commissionUsd: 7,
      swapUsd: 2,
      r0Price: 5,
    });
    assert.equal(emb.explicitSpreadChargedUsd, 0);
    assert.equal(emb.doubleCountCheckPassed, true);
    const sep = computeIndependentFinancialLedger({
      tradeId: 'T26-S',
      direction: 'LONG',
      lots: 1,
      contractSize: 100,
      costBasis: 'SEPARATE_CHARGE',
      requestedEntryMid: 2850.1,
      requestedExitMid: 2860.1,
      executedEntryPrice: 2850.2,
      executedExitPrice: 2860.0,
      entrySpreadPrice: 0.2,
      exitSpreadPrice: 0.2,
      slippageCostUsd: 10,
      commissionUsd: 7,
      swapUsd: 2,
      r0Price: 5,
    });
    assert.equal(sep.explicitSpreadChargedUsd, 20);
    assert.equal(sep.doubleCountCheckPassed, true);
    return { actual: `embeddedNet=$${emb.netPnlUsd}, separateNet=$${sep.netPnlUsd}`, evidence: 'Zero double counting confirmed' };
  });

  await runCase('T27', () => {
    const barsTrade = [
      makeBar(1000, 2850, 2854, 2847, 2853, 0.2),
      makeBar(2000, 2853, 2859, 2851, 2857, 0.2),
    ];
    const r = E26TradeMeasurementEngine.process({
      tradeId: 'T27-1',
      direction: 'LONG',
      executedEntryPrice: 2850.2,
      executedExitPrice: 2857,
      r0: 5,
      lots: 0.5,
      contractSize: 100,
      barsInTrade: barsTrade,
      intrabarAmbiguous: false,
    });
    assert.ok(r.output!.priceMae > 0 && r.output!.executableBidAskMfe > 0 && r.output!.moneyMfeUsd > 0);
    return { actual: `priceMAE=${r.output?.priceMae}, execMFE=${r.output?.executableBidAskMfe}, moneyMFE=$${r.output?.moneyMfeUsd}`, evidence: '3 MAE/MFE variants verified' };
  });

  await runCase('T28', () => {
    const emptyRes = E27StatisticalPerformanceEngine.process({ trades: [], initialEquityUsd: 10000 });
    assert.equal(emptyRes.output?.profitFactorStatus, 'UNDEFINED_NO_TRADES');
    assert.equal(emptyRes.output?.winRatePct, null);
    return { actual: `emptyStatus=${emptyRes.output?.profitFactorStatus}, winRate=${emptyRes.output?.winRatePct}`, evidence: 'Zero NaN/Infinity under zero-trade denominator' };
  });

  await runCase('T29', () => {
    const wf = runWalkForwardAndRobustness(m15Ds.datasetId, {}, actorId, actorRole);
    assert.equal(wf.folds.length, 3);
    assert.ok(wf.robustness && wf.overfitting);
    return { actual: `folds=${wf.folds.length}, stability=${wf.robustness?.stabilityIndex}, overfitRisk=${wf.overfitting?.overfittingRisk}`, evidence: wf.wfId };
  });

  await runCase('T30', () => {
    const cfg = buildDefaultSimulationConfig(m15Ds.datasetId, spec?.specId ?? null);
    const run1 = simulateOverBars(m15Bars, spec, cfg, m15Ds.datasetHash, EMP007_MODEL_VERSION, 'REPRO_1');
    const run2 = simulateOverBars(m15Bars, spec, cfg, m15Ds.datasetHash, EMP007_MODEL_VERSION, 'REPRO_1');
    assert.equal(run1.reproducibilityHash, run2.reproducibilityHash);
    assert.equal(run1.trades.length, run2.trades.length);
    return { actual: `hashMatch=${run1.reproducibilityHash.slice(0, 16)}, trades=${run1.trades.length}`, evidence: '100% deterministic double-run' };
  });

  // T31..T40 REQUIRED ADDITIONAL EDGE & SECURITY TESTS
  await runCase('T31', () => {
    // Gap Handling: Bar opens below LONG Stop-Loss -> must exit at Bar Open, not original Stop-Loss
    const gapBars: MarketBar[] = [
      ...Array.from({ length: 17 }, (_, idx) => makeBar(100000 + idx * 900_000, 2850, 2853, 2848, 2851 + (idx % 2), 0.2)),
      makeBar(100000 + 17 * 900_000, 2851, 2855, 2850, 2854.8, 0.2),
      makeBar(100000 + 18 * 900_000, 2855, 2856, 2854, 2855.5, 0.2),
      makeBar(100000 + 19 * 900_000, 2838, 2839, 2836, 2837.5, 0.2), // Bearish gap far below SL ~2850
    ];
    const gapRes = simulateOverBars(
      gapBars,
      spec,
      { ...buildDefaultSimulationConfig(m15Ds.datasetId, spec?.specId ?? null), directionMode: 'LONG', stopEngineId: 'E12_FIXED_STOP', stopParamValue: 3.0, entryEngineIds: ['E01_ENTRY_CONDITION'], slippageBasePrice: 0 },
      'GAP_HASH',
      EMP007_MODEL_VERSION,
      'GAP_TEST'
    );
    const closed = gapRes.trades.find((t) => t.exitReason === 'STOP_LOSS_GAP_FILL');
    assert.ok(closed, 'Expected STOP_LOSS_GAP_FILL');
    assert.ok(closed!.executedExitPrice <= 2840, `Expected gap open fill <= 2840, got ${closed!.executedExitPrice}`);
    return { actual: `exitReason=${closed!.exitReason}, executedExit=${closed!.executedExitPrice}`, evidence: 'Gap past stop handled without fantasy SL fill' };
  });

  await runCase('T32', () => {
    const rolloverBar = makeBar(Date.UTC(2026, 2, 10, 21, 30), 2850, 2852, 2849, 2851, 0.65);
    const r = E25FillMarketEventEngine.process({ direction: 'LONG', orderType: 'MARKET', requestedPrice: 2850, initialLots: 1.0, entryBar: rolloverBar });
    assert.equal(r.output?.finalState, 'PARTIALLY_FILLED');
    assert.equal(r.output?.filledLots, 0.5);
    return { actual: `state=${r.output?.finalState}, filledLots=${r.output?.filledLots}/1.0`, evidence: 'Rollover thin-liquidity partial fill verified' };
  });

  await runCase('T33', () => {
    const ambigBars: MarketBar[] = [
      ...Array.from({ length: 17 }, (_, idx) => makeBar(200000 + idx * 900_000, 2850, 2853, 2848, 2851 + (idx % 2), 0.2)),
      makeBar(200000 + 17 * 900_000, 2851, 2855, 2850, 2854.8, 0.2),
      makeBar(200000 + 18 * 900_000, 2855, 2875, 2835, 2856, 0.2), // Wide bar hits both SL and TP
      makeBar(200000 + 19 * 900_000, 2856, 2858, 2854, 2857, 0.2),
    ];
    const sim = simulateOverBars(
      ambigBars,
      spec,
      { ...buildDefaultSimulationConfig(m15Ds.datasetId, spec?.specId ?? null), directionMode: 'LONG', stopEngineId: 'E12_FIXED_STOP', stopParamValue: 3.0, targetRR: 2.0, entryEngineIds: ['E01_ENTRY_CONDITION'] },
      'AMBIG_HASH',
      EMP007_MODEL_VERSION,
      'AMBIG_TEST'
    );
    const t = sim.trades.find((x) => x.intrabarAmbiguous);
    assert.ok(t, 'Expected intrabarAmbiguous flag on outside bar');
    assert.equal(t!.exitReason, 'STOP_LOSS_AMBIGUOUS_CONSERVATIVE');
    return { actual: `intrabarAmbiguous=${t!.intrabarAmbiguous}, resolution=${t!.exitReason}`, evidence: 'Conservative SL-first resolution confirmed' };
  });

  await runCase('T34', () => {
    const slExit = E23BidAskSpreadEngine.process({ bidPrice: 2855, spreadPrice: 0.4, direction: 'SHORT', action: 'EXIT', lots: 1, contractSize: 100, costBasis: 'EMBEDDED_IN_BID_ASK' });
    assert.equal(slExit.output?.sideUsed, 'ASK');
    assert.equal(slExit.output?.executionPrice, 2855.4);
    return { actual: `SHORT stop exit side=${slExit.output?.sideUsed} @ ${slExit.output?.executionPrice}`, evidence: 'Short exit at Ask confirmed' };
  });

  await runCase('T35', () => {
    const tpExit = E23BidAskSpreadEngine.process({ bidPrice: 2860, spreadPrice: 0.4, direction: 'LONG', action: 'EXIT', lots: 1, contractSize: 100, costBasis: 'EMBEDDED_IN_BID_ASK' });
    assert.equal(tpExit.output?.sideUsed, 'BID');
    assert.equal(tpExit.output?.executionPrice, 2860);
    return { actual: `LONG target exit side=${tpExit.output?.sideUsed} @ ${tpExit.output?.executionPrice}`, evidence: 'Long exit at Bid confirmed' };
  });

  await runCase('T36', () => {
    const gapCsv = [
      'timestamp,open,high,low,close',
      '2026-02-02T00:00:00Z,2850,2852,2849,2851',
      '2026-02-02T00:15:00Z,2851,2853,2850,2852',
      '2026-02-02T01:00:00Z,2852,2854,2851,2853', // missing 00:30 & 00:45
      '2026-02-02T01:15:00Z,2853,2855,2852,2854',
      '2026-02-02T01:30:00Z,2854,2856,2853,2855',
    ].join('\n');
    const ing = validateAndIngestHistoricalDataset({
      name: 'TEST_T36_GAP_FIXTURE',
      timeframe: 'M15',
      format: 'CSV',
      rawContent: gapCsv,
      specId: spec?.specId ?? null,
      actorId,
      actorRole,
    });
    assert.ok(ing.qualityReport.detectedGaps.length > 0);
    assert.equal(ing.dataset.qualityStatus, 'DEGRADED');
    return { actual: `gaps=${ing.qualityReport.detectedGaps.length}, status=${ing.dataset.qualityStatus}`, evidence: ing.dataset.datasetId };
  });

  await runCase('T37', () => {
    const dupCsv = [
      'timestamp,open,high,low,close',
      '2026-02-02T00:00:00Z,2850,2852,2849,2851',
      '2026-02-02T00:15:00Z,2851,2853,2850,2852',
      '2026-02-02T00:15:00Z,2851,2853,2850,2852',
      '2026-02-02T00:30:00Z,2852,2854,2851,2853',
      '2026-02-02T00:45:00Z,2853,2855,2852,2854',
      '2026-02-02T01:00:00Z,2854,2856,2853,2855',
    ].join('\n');
    const ing = validateAndIngestHistoricalDataset({
      name: 'TEST_T37_DUP_FIXTURE',
      timeframe: 'M15',
      format: 'CSV',
      rawContent: dupCsv,
      specId: spec?.specId ?? null,
      actorId,
      actorRole,
    });
    assert.ok(ing.qualityReport.duplicateTimestamps.length > 0);
    assert.equal(ing.dataset.qualityStatus, 'BLOCKED');
    return { actual: `duplicates=${ing.qualityReport.duplicateTimestamps.length}, status=${ing.dataset.qualityStatus}`, evidence: ing.dataset.datasetId };
  });

  await runCase('T38', () => {
    let blocked = false;
    try {
      forbidEmp007ProhibitedAction(actorId, actorRole, 'LIVE_BROKER_ORDER_SUBMISSION', { lots: 1 });
    } catch (err) {
      blocked = err instanceof Error && err.message.includes('ERR_EMP007_PROHIBITED_AUTHORITY');
    }
    const rulesAudit = verifyEmp007FirestoreRulesStatic();
    assert.equal(blocked, true);
    assert.equal(rulesAudit.allCollectionsProtected, true);
    return { actual: `prohibitedBlocked=${blocked}, rulesProtected=${rulesAudit.allCollectionsProtected}`, evidence: 'Live trading & rules protection verified' };
  });

  await runCase('T39', () => {
    const flatBars = Array.from({ length: 25 }, (_, i) => makeBar(300000 + i * 900_000, 2850, 2850.2, 2849.8, 2850, 0.2));
    const sim = simulateOverBars(
      flatBars,
      spec,
      buildDefaultSimulationConfig(m15Ds.datasetId, spec?.specId ?? null),
      'FLAT_HASH',
      EMP007_MODEL_VERSION,
      'NO_EXEC_TEST'
    );
    assert.equal(sim.trades.length, 0);
    return { actual: `tradesGenerated=${sim.trades.length}`, evidence: 'Flat non-edge market produced zero forced orders' };
  });

  await runCase('T40', async () => {
    const wf = runWalkForwardAndRobustness(m15Ds.datasetId, {}, actorId, actorRole);
    assert.equal(wf.oosIsolated, true);
    assert.ok(wf.splits.untouchedOosStartTs > wf.splits.valEndTs);
    // Also verify Report CSV & Binary PDF + Peer Contracts + Audit Chain inside final governance check
    const simRun = runExecutionSimulation({ datasetId: m15Ds.datasetId }, actorId, actorRole);
    const contracts = buildAll12PeerContracts(m15Ds.datasetId);
    assert.equal(contracts.length, 12);
    const rpt = await generateEmp007Report('RESEARCH_EVIDENCE_VALIDATION', m15Ds.datasetId, actorId, actorRole);
    const csvOut = exportEmp007ReportCsv(rpt.reportId);
    const pdfOut = exportEmp007ReportPdf(rpt.reportId);
    assert.ok(csvOut.csv.includes(rpt.reportId));
    assert.ok(pdfOut.pdfBuffer.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'));
    assert.equal(verifyEmp007AuditChain().valid, true);
    return {
      actual: `oosIsolated=${wf.oosIsolated}, simTrades=${simRun.performance.filledTrades}, contracts=12, pdfBytes=${pdfOut.pdfBuffer.length}`,
      evidence: `valEnd=${wf.splits.valEndTs} < oosStart=${wf.splits.untouchedOosStartTs}`,
    };
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;

  return {
    total: results.length,
    passed,
    failed,
    allPassed: passed === 40 && failed === 0,
    executedAt: new Date().toISOString(),
    results,
  };
}
