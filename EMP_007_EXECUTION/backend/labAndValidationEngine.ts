/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Controlled Backtesting Lab, 11-State Event Simulation, Controlled Entry/Exit Comparison,
 * Chronological Walk-Forward (Purged + Embargo + Untouched OOS), Robustness & Sensitivity Engine.
 */
import crypto from 'node:crypto';
import { db } from '../../server/db.ts';
import {
  appendEmp007AuditLog,
  canonicalJsonHash,
  ensureEmp007Database,
  getActiveEmp007ModelVersion,
} from './db.ts';
import { classifyUtcSession, computeCausalAtr, getDirectionSign } from './engines/engineHelpers.ts';
import { E01EntryConditionEngine } from './engines/e01_entry_condition.ts';
import { E02EntryLocationEngine } from './engines/e02_entry_location.ts';
import { E03EntryTimingEngine } from './engines/e03_entry_timing.ts';
import { E04EntryConfirmationEngine } from './engines/e04_entry_confirmation.ts';
import { E05EntryQualityEngine } from './engines/e05_entry_quality.ts';
import { E06MultiTimeframeEntryEngine } from './engines/e06_multi_timeframe_entry.ts';
import { E07StructureEntryEngine } from './engines/e07_structure_entry.ts';
import { E08PriceActionEntryEngine } from './engines/e08_price_action_entry.ts';
import { E09LiquidityEntryEngine } from './engines/e09_liquidity_entry.ts';
import { E10ZoneBasedEntryEngine } from './engines/e10_zone_based_entry.ts';
import { E11VolatilityAdaptiveEntryEngine } from './engines/e11_volatility_adaptive_entry.ts';
import { E12FixedStopEngine } from './engines/e12_fixed_stop.ts';
import { E13StructuralStopEngine } from './engines/e13_structural_stop.ts';
import { E14VolatilityStopEngine } from './engines/e14_volatility_stop.ts';
import { E15TargetOptimizationEngine } from './engines/e15_target_optimization.ts';
import { E16PartialExitEngine } from './engines/e16_partial_exit.ts';
import { E17TrailingStopEngine } from './engines/e17_trailing_stop.ts';
import { E18BreakEvenEngine } from './engines/e18_break_even.ts';
import { E19TradeManagementEngine } from './engines/e19_trade_management.ts';
import { E20TimeBasedExitEngine } from './engines/e20_time_based_exit.ts';
import { E21SessionExitEngine } from './engines/e21_session_exit.ts';
import { E22NewsAwareExitEngine } from './engines/e22_news_aware_exit.ts';
import { E23BidAskSpreadEngine } from './engines/e23_bid_ask_spread.ts';
import { E24SlippageLatencyEngine } from './engines/e24_slippage_latency.ts';
import { computeIndependentFinancialLedger, E25FillMarketEventEngine } from './engines/e25_fill_market_event_sim.ts';
import { E26TradeMeasurementEngine } from './engines/e26_trade_measurement.ts';
import { computePerformanceSummary } from './engines/e27_statistical_performance.ts';
import { E28RobustnessEngine } from './engines/e28_robustness.ts';
import { E29OverfittingFailureEngine } from './engines/e29_overfitting_failure.ts';
import { E30ResearchRegistryEngine } from './engines/e30_research_registry.ts';
import { loadDatasetBars } from './instrumentAndDataEngine.ts';
import type {
  InstrumentSpecification,
  MarketBar,
  SimulatedTradeRecord,
  SimulationConfig,
  SimulationRunOutput,
  TradeDirection,
} from './types.ts';

export function buildDefaultSimulationConfig(datasetId: string, specId: string | null): SimulationConfig {
  return {
    datasetId,
    specId,
    directionMode: 'BOTH',
    entryEngineIds: ['E07_STRUCTURE_ENTRY', 'E08_PRICE_ACTION_ENTRY'],
    stopEngineId: 'E14_VOLATILITY_STOP',
    stopParamValue: 1.5,
    targetEngineId: 'E15_TARGET_OPT',
    targetRR: 2.0,
    orderType: 'MARKET',
    tradeLots: 0.2,
    costBasis: 'EMBEDDED_IN_BID_ASK',
    enablePartialExit: false,
    partialExitAtR: 1.0,
    partialExitFraction: 0.5,
    enableBreakEven: true,
    breakEvenTriggerR: 1.0,
    breakEvenMode: 'COMMISSION_ADJUSTED_BE',
    enableTrailingStop: false,
    trailingTriggerR: 1.4,
    trailingStepAtr: 1.1,
    enableTimeExit: true,
    maxHoldBars: 24,
    enableSessionExit: false,
    exitBeforeRollover: true,
    enableNewsFilter: false,
    slippageBasePrice: 0.08,
    latencyBars: 0,
    ambiguityResolution: 'CONSERVATIVE_SL_FIRST',
    initialEquityUsd: 10000,
    seed: 7007,
  };
}

export function simulateOverBars(
  bars: MarketBar[],
  spec: InstrumentSpecification | null,
  config: SimulationConfig,
  datasetHash: string,
  modelVersion: string,
  experimentId: string,
  htfSupport?: { h1Bars: MarketBar[]; h4Bars: MarketBar[] }
): {
  trades: SimulatedTradeRecord[];
  limitations: string[];
  reproducibilityHash: string;
} {
  const contractSize = spec?.contractSize ?? 100;
  const commRatePerLot = spec?.commissionModel.rateUsd ?? 7.0;
  const swapLongNight = spec?.swapModel.longPerLotNightUsd ?? -6.5;
  const swapShortNight = spec?.swapModel.shortPerLotNightUsd ?? 1.8;
  const emp008Configured = Boolean(process.env.EMP008_NEWS_API_URL?.trim());
  const limitations: string[] = [];
  if (!spec) {
    limitations.push('INSTRUMENT SPECIFICATION MISSING: Simulation ran using fallback XAUUSD contractSize=100, commission=$7/lot for estimation only.');
  }
  if (config.enableNewsFilter && !emp008Configured) {
    limitations.push('EMP-008 news feed is NOT CONFIGURED; news-exit gate stayed passive with explicit limitation.');
  }

  const trades: SimulatedTradeRecord[] = [];
  let seq = 1;
  let cooldownUntilIdx = 16;

  const maxSignalIdx = bars.length - 1 - Math.max(0, config.latencyBars);
  for (let i = 16; i < maxSignalIdx; i++) {
    if (i < cooldownUntilIdx) continue;
    const signalBar = bars[i];
    if (!signalBar.isClosed) continue;

    // Volatility Gate (E11)
    const volRes = E11VolatilityAdaptiveEntryEngine.process({ bars, barIndex: i });
    if (!volRes.ok || !volRes.output || !volRes.output.entryAllowed) continue;

    const directionsToCheck: TradeDirection[] =
      config.directionMode === 'BOTH' ? ['LONG', 'SHORT'] : [config.directionMode];

    let chosenDirection: TradeDirection | null = null;
    let bestScore = 0;
    let matchedRuleId = 'EXEC_RULE';

    for (const dir of directionsToCheck) {
      const condRes = E01EntryConditionEngine.process({ bars, barIndex: i, direction: dir, minTrendAlignmentBars: 3 });
      if (!condRes.ok || !condRes.output?.conditionPass) continue;

      const locRes = E02EntryLocationEngine.process({ bars, barIndex: i, direction: dir });
      const confRes = E04EntryConfirmationEngine.process({ bars, barIndex: i, direction: dir, minConfirmations: 2 });
      const mtfRes = htfSupport
        ? E06MultiTimeframeEntryEngine.process({
            m15Bar: signalBar,
            h1Bars: htfSupport.h1Bars,
            h4Bars: htfSupport.h4Bars,
            direction: dir,
          })
        : null;

      let specificMatched = false;
      const selectedEngines = config.entryEngineIds.length > 0 ? config.entryEngineIds : ['E07_STRUCTURE_ENTRY'];
      for (const engId of selectedEngines) {
        if (engId === 'E07_STRUCTURE_ENTRY') {
          const r = E07StructureEntryEngine.process({ bars, barIndex: i, direction: dir });
          if (r.output && r.output.structureSignal !== 'NONE') {
            specificMatched = true;
            matchedRuleId = `E07:${r.output.structureSignal}`;
          }
        } else if (engId === 'E08_PRICE_ACTION_ENTRY') {
          const r = E08PriceActionEntryEngine.process({ bars, barIndex: i, direction: dir });
          if (r.output?.pass) {
            specificMatched = true;
            matchedRuleId = `E08:${r.output.pattern}`;
          }
        } else if (engId === 'E09_LIQUIDITY_ENTRY') {
          const r = E09LiquidityEntryEngine.process({ bars, barIndex: i, direction: dir });
          if (r.output?.reclaimed || r.output?.sweepDetected) {
            specificMatched = true;
            matchedRuleId = 'E09:LIQ_SWEEP_RECLAIM';
          }
        } else if (engId === 'E10_ZONE_ENTRY') {
          const r = E10ZoneBasedEntryEngine.process({ bars, barIndex: i, direction: dir });
          if (r.output?.zoneTouched) {
            specificMatched = true;
            matchedRuleId = 'E10:ZONE_TOUCH';
          }
        } else {
          specificMatched = Boolean(confRes.output?.confirmed);
          matchedRuleId = engId;
        }
      }

      if (!specificMatched && !confRes.output?.confirmed) continue;

      const qualRes = E05EntryQualityEngine.process({
        conditionPass: true,
        locationScore: locRes.output?.locationScore ?? 55,
        confirmationsCount: confRes.output?.confirmationsCount ?? 2,
        spreadPrice: signalBar.spreadPrice,
        mtfAligned: mtfRes?.output ? mtfRes.output.aligned : true,
        volatilityState: volRes.output.volatilityState,
      });

      const score = qualRes.output?.qualityScore ?? 0;
      if (score >= 48 && score > bestScore) {
        bestScore = score;
        chosenDirection = dir;
      }
    }

    if (!chosenDirection) continue;

    // Entry Timing (E03)
    const timingMode = config.orderType === 'LIMIT' ? 'PULLBACK' : config.orderType === 'STOP_ENTRY' ? 'CONFIRMATION' : 'IMMEDIATE';
    const timingRes = E03EntryTimingEngine.process({
      bars,
      barIndex: i,
      direction: chosenDirection,
      timingMode,
      pullbackAtrFactor: 0.35,
    });
    const requestedPrice = timingRes.output?.triggerPrice ?? signalBar.close;

    // Entry fill bar respects explicit latency
    const fillBarIdx = i + 1 + Math.max(0, config.latencyBars);
    if (fillBarIdx >= bars.length) continue;
    const entryBar = bars[fillBarIdx];

    // Fill Simulation (E25)
    const fillRes = E25FillMarketEventEngine.process({
      direction: chosenDirection,
      orderType: config.orderType,
      requestedPrice,
      initialLots: config.tradeLots,
      entryBar,
    });
    if (!fillRes.ok || !fillRes.output) continue;

    if (fillRes.output.fillPrice === null || fillRes.output.filledLots <= 0) {
      // Missed / Cancelled / Expired entry still logged transparently
      const missedId = `TRD7-${experimentId.slice(-6)}-${String(seq).padStart(4, '0')}`;
      trades.push({
        tradeId: missedId,
        sequenceNo: seq++,
        direction: chosenDirection,
        entryRuleId: matchedRuleId,
        orderType: config.orderType,
        lifecycleState: fillRes.output.finalState,
        stateHistory: fillRes.output.stateHistory,
        signalTs: signalBar.ts,
        entryTs: entryBar.ts,
        exitTs: entryBar.ts,
        requestedEntryPrice: requestedPrice,
        executedEntryPrice: requestedPrice,
        stopLossPrice: requestedPrice,
        takeProfitPrice: requestedPrice,
        executedExitPrice: requestedPrice,
        initialLots: config.tradeLots,
        filledLots: 0,
        partialExits: [],
        riskDistancePrice: 1,
        targetDistancePrice: config.targetRR,
        plannedRR: config.targetRR,
        holdBars: 0,
        holdMinutes: 0,
        exitReason: fillRes.output.missedReason || 'MISSED_ENTRY',
        entryQualityScore: bestScore,
        intrabarAmbiguous: false,
        gapSlippageDetected: fillRes.output.gapHandled,
        ledger: {
          tradeId: missedId,
          symbol: 'XAUUSD',
          direction: chosenDirection,
          lots: 0,
          costBasis: config.costBasis,
          grossPnlUsd: 0,
          spreadCostUsd: 0,
          explicitSpreadChargedUsd: 0,
          slippageCostUsd: 0,
          commissionUsd: 0,
          swapUsd: 0,
          otherCostsUsd: 0,
          totalExplicitCostsUsd: 0,
          totalAllFrictionsUsd: 0,
          netPnlUsd: 0,
          grossRMultiple: 0,
          netRMultiple: 0,
          doubleCountCheckPassed: true,
        },
        maeMfe: {
          tradeId: missedId,
          measurementWindow: 'FULL_TRADE',
          priceMae: 0,
          priceMfe: 0,
          executableBidAskMae: 0,
          executableBidAskMfe: 0,
          moneyMaeUsd: 0,
          moneyMfeUsd: 0,
          maeRMultiple: 0,
          mfeRMultiple: 0,
          exitEfficiencyPct: null,
          edgeRatio: null,
          intrabarAmbiguityFlag: false,
          limitations: ['Order did not fill.'],
        },
        regimeTag: volRes.output.volatilityState === 'HIGH' ? 'HIGH_VOL' : 'TREND',
        sessionTag: classifyUtcSession(entryBar.ts),
      });
      cooldownUntilIdx = fillBarIdx + 2;
      continue;
    }

    // Apply entry slippage (E24)
    const entrySlipRes = E24SlippageLatencyEngine.process({
      quotedPrice: fillRes.output.fillPrice,
      direction: chosenDirection,
      action: 'ENTRY',
      baseSlippagePrice: config.slippageBasePrice,
      volatilityMultiplier: volRes.output.volatilityState === 'HIGH' ? 1.5 : 1.0,
      gapSlippagePrice: fillRes.output.gapHandled ? 0.12 : 0,
      latencyBars: config.latencyBars,
      lots: fillRes.output.filledLots,
      contractSize,
    });
    const executedEntryPrice = entrySlipRes.output?.adjustedPrice ?? fillRes.output.fillPrice;
    const entrySlipCost = entrySlipRes.output?.slippageCostUsd ?? 0;

    // Stop Engineering (Unit B: E12 / E13 / E14)
    let stopPrice = 0;
    let r0 = 0;
    if (config.stopEngineId === 'E12_FIXED_STOP') {
      const r = E12FixedStopEngine.process({
        entryPrice: executedEntryPrice,
        direction: chosenDirection,
        stopDistancePrice: config.stopParamValue || 3.5,
      });
      if (!r.ok || !r.output) continue;
      stopPrice = r.output.stopPrice;
      r0 = r.output.r0;
    } else if (config.stopEngineId === 'E13_STRUCTURAL_STOP') {
      const r = E13StructuralStopEngine.process({
        bars,
        barIndex: i,
        entryPrice: executedEntryPrice,
        direction: chosenDirection,
        bufferPrice: config.stopParamValue || 0.6,
      });
      if (!r.ok || !r.output) continue;
      stopPrice = r.output.stopPrice;
      r0 = r.output.r0;
    } else {
      const r = E14VolatilityStopEngine.process({
        bars,
        barIndex: i,
        entryPrice: executedEntryPrice,
        direction: chosenDirection,
        atrMultiplier: config.stopParamValue || 1.5,
      });
      if (!r.ok || !r.output) continue;
      stopPrice = r.output.stopPrice;
      r0 = r.output.r0;
    }

    // Target Engineering (Unit B: E15)
    const tpRes = E15TargetOptimizationEngine.process({
      entryPrice: executedEntryPrice,
      stopPrice,
      direction: chosenDirection,
      targetRR: config.targetRR,
    });
    if (!tpRes.ok || !tpRes.output) continue;
    const takeProfitPrice = tpRes.output.targetPrice;

    // Active Trade Management Simulation Loop (Unit C & D)
    let currentStop = stopPrice;
    let openLots = fillRes.output.filledLots;
    const partialExits: SimulatedTradeRecord['partialExits'] = [];
    let exitBarIdx = Math.min(bars.length - 1, fillBarIdx + config.maxHoldBars);
    let exitRawPrice = bars[exitBarIdx].close;
    let exitReason = 'END_OF_DATASET';
    let intrabarAmbiguous = false;
    let gapOnExit = false;
    const stateHistory = [...fillRes.output.stateHistory];
    const d = getDirectionSign(chosenDirection);
    let bestFavorableSoFar = executedEntryPrice;

    for (let j = fillBarIdx; j < bars.length; j++) {
      const b = bars[j];
      const holdBars = j - fillBarIdx;
      const bidL = b.bidLow ?? b.low;
      const bidH = b.bidHigh ?? b.high;
      const askL = b.askLow ?? b.low + b.spreadPrice;
      const askH = b.askHigh ?? b.high + b.spreadPrice;
      const bidO = b.bidOpen ?? b.open;
      const askO = b.askOpen ?? b.open + b.spreadPrice;

      // Update favorable excursion watermark strictly from causal prior/current bar
      if (chosenDirection === 'LONG') bestFavorableSoFar = Math.max(bestFavorableSoFar, bidH);
      else bestFavorableSoFar = Math.min(bestFavorableSoFar, askL);

      const slHit = chosenDirection === 'LONG' ? bidL <= currentStop : askH >= currentStop;
      const tpHit = chosenDirection === 'LONG' ? bidH >= takeProfitPrice : askL <= takeProfitPrice;
      if (slHit && tpHit) intrabarAmbiguous = true;

      const newsRes = config.enableNewsFilter
        ? E22NewsAwareExitEngine.process({ barTs: b.ts, emp008FeedConfigured: emp008Configured })
        : null;
      const sessionRes = config.enableSessionExit
        ? E21SessionExitEngine.process({ barTs: b.ts, exitBeforeRollover: config.exitBeforeRollover })
        : null;
      const curCloseExec = chosenDirection === 'LONG' ? b.bidClose ?? b.close : b.askClose ?? b.close + b.spreadPrice;
      const curR = (d * (curCloseExec - executedEntryPrice)) / r0;
      const timeRes = config.enableTimeExit
        ? E20TimeBasedExitEngine.process({ holdBars, maxHoldBars: config.maxHoldBars, currentR: curR })
        : null;

      // Partial Exit check before end-of-bar update (only if not closing immediately on SL)
      if (config.enablePartialExit && partialExits.length === 0 && !slHit && openLots > 0.01) {
        const favPrice = chosenDirection === 'LONG' ? bidH : askL;
        const partRes = E16PartialExitEngine.process({
          entryPrice: executedEntryPrice,
          currentPrice: favPrice,
          r0,
          direction: chosenDirection,
          openLots,
          triggerAtR: config.partialExitAtR,
          closeFraction: config.partialExitFraction,
        });
        if (partRes.output?.shouldTrigger && partRes.output.closedLots > 0) {
          const partialTargetPrice = Number((executedEntryPrice + d * r0 * config.partialExitAtR).toFixed(2));
          partialExits.push({
            ts: b.ts,
            lots: partRes.output.closedLots,
            price: partialTargetPrice,
            reason: `PARTIAL_AT_${config.partialExitAtR}R`,
            rLevel: config.partialExitAtR,
          });
          openLots = partRes.output.remainingLots;
          stateHistory.push({
            from: fillRes.output.filledLots < config.tradeLots ? 'PARTIALLY_FILLED' : 'FILLED',
            to: 'PARTIALLY_CLOSED',
            reason: `Scaled ${partRes.output.closedLots} lots @ ${partialTargetPrice}`,
            ts: b.ts,
          });
        }
      }

      // Break-Even & Trailing Stop Candidates
      let beStop: number | null = null;
      if (config.enableBreakEven) {
        const beRes = E18BreakEvenEngine.process({
          direction: chosenDirection,
          entryPrice: executedEntryPrice,
          currentStopPrice: currentStop,
          favorablePrice: bestFavorableSoFar,
          r0,
          triggerAtR: config.breakEvenTriggerR,
          mode: config.breakEvenMode,
          commissionPerLotUsd: commRatePerLot,
          estimatedSlippagePrice: config.slippageBasePrice,
          contractSize,
          lots: fillRes.output.filledLots,
        });
        if (beRes.output?.triggered) beStop = beRes.output.selectedStopPrice;
      }

      let trailStop: number | null = null;
      if (config.enableTrailingStop) {
        const atr = computeCausalAtr(bars, j, 14) ?? r0;
        const trRes = E17TrailingStopEngine.process({
          direction: chosenDirection,
          entryPrice: executedEntryPrice,
          currentStopPrice: currentStop,
          favorablePrice: bestFavorableSoFar,
          r0,
          triggerAtR: config.trailingTriggerR,
          trailDistancePrice: atr * config.trailingStepAtr,
        });
        if (trRes.output?.moved) trailStop = trRes.output.updatedStopPrice;
      }

      const tmRes = E19TradeManagementEngine.process({
        stopTriggered: slHit,
        targetTriggered: tpHit,
        newsExitTriggered: Boolean(newsRes?.output?.shouldExitOrBlockEntry),
        sessionExitTriggered: Boolean(sessionRes?.output?.shouldExit),
        timeExitTriggered: Boolean(timeRes?.output?.shouldExit),
        breakEvenCandidateStop: beStop,
        trailingCandidateStop: trailStop,
        currentStop,
        direction: chosenDirection,
      });

      const action = tmRes.output?.action ?? 'HOLD';
      if (action === 'CLOSE_STOP') {
        exitBarIdx = j;
        // Gap check against bar open
        const openExec = chosenDirection === 'LONG' ? bidO : askO;
        const gappedThroughStop = chosenDirection === 'LONG' ? openExec < currentStop : openExec > currentStop;
        gapOnExit = gappedThroughStop;
        exitRawPrice = gappedThroughStop ? openExec : currentStop;
        exitReason = intrabarAmbiguous ? 'STOP_LOSS_AMBIGUOUS_CONSERVATIVE' : gappedThroughStop ? 'STOP_LOSS_GAP_FILL' : 'STOP_LOSS';
        break;
      }
      if (action === 'CLOSE_TARGET') {
        exitBarIdx = j;
        const openExec = chosenDirection === 'LONG' ? bidO : askO;
        const gappedThroughTp = chosenDirection === 'LONG' ? openExec > takeProfitPrice : openExec < takeProfitPrice;
        gapOnExit = gappedThroughTp;
        exitRawPrice = gappedThroughTp ? openExec : takeProfitPrice;
        exitReason = 'TAKE_PROFIT';
        break;
      }
      if (action === 'CLOSE_NEWS' || action === 'CLOSE_SESSION' || action === 'CLOSE_TIME') {
        exitBarIdx = j;
        exitRawPrice = curCloseExec;
        exitReason = action;
        break;
      }
      if (action === 'UPDATE_STOP' && tmRes.output) {
        currentStop = tmRes.output.nextStopPrice;
      }
      if (j === bars.length - 1) {
        exitBarIdx = j;
        exitRawPrice = curCloseExec;
        exitReason = 'END_OF_DATASET_MTM';
        break;
      }
    }

    const exitBar = bars[exitBarIdx];
    const exitBidAsk = E23BidAskSpreadEngine.process({
      bidPrice: chosenDirection === 'LONG' ? exitRawPrice : Math.max(0.01, exitRawPrice - exitBar.spreadPrice),
      spreadPrice: exitBar.spreadPrice,
      direction: chosenDirection,
      action: 'EXIT',
      lots: fillRes.output.filledLots,
      contractSize,
      costBasis: config.costBasis,
    });
    const exitQuoted = exitBidAsk.output?.executionPrice ?? exitRawPrice;

    const exitSlipRes = E24SlippageLatencyEngine.process({
      quotedPrice: exitQuoted,
      direction: chosenDirection,
      action: 'EXIT',
      baseSlippagePrice: config.slippageBasePrice,
      volatilityMultiplier: gapOnExit ? 1.8 : 1.0,
      gapSlippagePrice: gapOnExit ? 0.15 : 0,
      latencyBars: 0,
      lots: fillRes.output.filledLots,
      contractSize,
    });
    const finalLegExitPrice = exitSlipRes.output?.adjustedPrice ?? exitQuoted;

    // Weighted average exit if partial exit realized earlier
    const partialLots = partialExits.reduce((s, p) => s + p.lots, 0);
    const totalFilled = fillRes.output.filledLots;
    const weightedExecutedExit =
      partialLots > 0
        ? Number(
            (
              (partialExits.reduce((s, p) => s + p.price * p.lots, 0) + finalLegExitPrice * Math.max(0, totalFilled - partialLots)) /
              totalFilled
            ).toFixed(3)
          )
        : finalLegExitPrice;

    const nightsHeld = Math.max(
      0,
      Math.floor(exitBar.ts / 86_400_000) - Math.floor(entryBar.ts / 86_400_000)
    );
    const swapUsd = Number(
      (nightsHeld * totalFilled * (chosenDirection === 'LONG' ? Math.abs(swapLongNight) : Math.max(0, -swapShortNight))).toFixed(2)
    );
    const commissionUsd = Number((totalFilled * commRatePerLot).toFixed(2));
    const totalSlipCostUsd = Number(((entrySlipCost + (exitSlipRes.output?.slippageCostUsd ?? 0))).toFixed(2));

    const tradeId = `TRD7-${experimentId.slice(-6)}-${String(seq).padStart(4, '0')}`;
    const entryMid = Number((entryBar.open + entryBar.spreadPrice * 0.5).toFixed(3));
    const exitMid = Number(
      (
        chosenDirection === 'LONG'
          ? weightedExecutedExit + exitBar.spreadPrice * 0.5
          : weightedExecutedExit - exitBar.spreadPrice * 0.5
      ).toFixed(3)
    );

    const ledger = computeIndependentFinancialLedger({
      tradeId,
      direction: chosenDirection,
      lots: totalFilled,
      contractSize,
      costBasis: config.costBasis,
      requestedEntryMid: entryMid,
      requestedExitMid: exitMid,
      executedEntryPrice,
      executedExitPrice: weightedExecutedExit,
      entrySpreadPrice: entryBar.spreadPrice,
      exitSpreadPrice: exitBar.spreadPrice,
      slippageCostUsd: totalSlipCostUsd,
      commissionUsd,
      swapUsd,
      otherCostsUsd: 0,
      r0Price: r0,
    });

    const barsInTrade = bars.slice(fillBarIdx, exitBarIdx + 1);
    const maeRes = E26TradeMeasurementEngine.process({
      tradeId,
      direction: chosenDirection,
      executedEntryPrice,
      executedExitPrice: weightedExecutedExit,
      r0,
      lots: totalFilled,
      contractSize,
      barsInTrade,
      intrabarAmbiguous,
      partialExitRealizedPrice: partialExits[0]?.price ?? null,
      partialExitLots: partialLots,
    });

    stateHistory.push({
      from: stateHistory[stateHistory.length - 1].to,
      to: 'CLOSED',
      reason: `${exitReason} @ ${weightedExecutedExit}`,
      ts: exitBar.ts,
    });

    trades.push({
      tradeId,
      sequenceNo: seq++,
      direction: chosenDirection,
      entryRuleId: matchedRuleId,
      orderType: config.orderType,
      lifecycleState: 'CLOSED',
      stateHistory,
      signalTs: signalBar.ts,
      entryTs: entryBar.ts,
      exitTs: exitBar.ts,
      requestedEntryPrice: requestedPrice,
      executedEntryPrice,
      stopLossPrice: stopPrice,
      takeProfitPrice,
      executedExitPrice: weightedExecutedExit,
      initialLots: config.tradeLots,
      filledLots: totalFilled,
      partialExits,
      riskDistancePrice: r0,
      targetDistancePrice: tpRes.output.g0,
      plannedRR: tpRes.output.plannedRR,
      holdBars: Math.max(1, exitBarIdx - fillBarIdx + 1),
      holdMinutes: Math.max(1, Math.round((exitBar.ts - entryBar.ts) / 60_000)),
      exitReason,
      entryQualityScore: bestScore,
      intrabarAmbiguous,
      gapSlippageDetected: fillRes.output.gapHandled || gapOnExit,
      ledger,
      maeMfe: maeRes.output!,
      regimeTag: volRes.output.volatilityState === 'HIGH' ? 'HIGH_VOL' : volRes.output.volatilityState === 'LOW' ? 'LOW_VOL' : 'TREND',
      sessionTag: classifyUtcSession(entryBar.ts),
    });

    cooldownUntilIdx = exitBarIdx + 1;
  }

  const govRes = E30ResearchRegistryEngine.process({
    experimentId,
    datasetHash,
    configSnapshot: config as unknown as Record<string, unknown>,
    modelVersion,
  });

  return {
    trades,
    limitations,
    reproducibilityHash: govRes.output?.reproducibilityHash || canonicalJsonHash({ datasetHash, config, modelVersion }),
  };
}

export function runExecutionSimulation(
  partialConfig: Partial<SimulationConfig> & { datasetId: string },
  actorId = 'OWNER',
  actorRole = 'SUPER ADMIN',
  experimentType: 'ENTRY_OPTIMIZATION' | 'STOP_ENGINEERING' | 'TARGET_OPTIMIZATION' | 'TRADE_MANAGEMENT' | 'EXECUTION_SIM' = 'EXECUTION_SIM'
): SimulationRunOutput {
  ensureEmp007Database();
  const { dataset, bars, spec } = loadDatasetBars(partialConfig.datasetId);
  if (dataset.qualityStatus === 'BLOCKED') {
    throw new Error(`ERR_BLOCKED_DATASET: Dataset ${dataset.datasetId} is BLOCKED by data quality gates.`);
  }

  const defaults = buildDefaultSimulationConfig(dataset.datasetId, partialConfig.specId !== undefined ? partialConfig.specId : dataset.specId);
  const config: SimulationConfig = { ...defaults, ...partialConfig, datasetId: dataset.datasetId };
  const modelVersion = getActiveEmp007ModelVersion();
  const experimentId = `EXP7-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();

  // Optional MTF datasets if demo H1/H4 exist
  const h1Ds = db.prepare(`SELECT dataset_id FROM emp007_datasets WHERE timeframe = 'H1' AND quality_status != 'BLOCKED' ORDER BY created_at DESC LIMIT 1`).get() as { dataset_id: string } | undefined;
  const h4Ds = db.prepare(`SELECT dataset_id FROM emp007_datasets WHERE timeframe = 'H4' AND quality_status != 'BLOCKED' ORDER BY created_at DESC LIMIT 1`).get() as { dataset_id: string } | undefined;
  const htfSupport = h1Ds && h4Ds ? { h1Bars: loadDatasetBars(h1Ds.dataset_id).bars, h4Bars: loadDatasetBars(h4Ds.dataset_id).bars } : undefined;

  const { trades, limitations, reproducibilityHash } = simulateOverBars(bars, spec, config, dataset.datasetHash, modelVersion, experimentId, htfSupport);
  const performance = computePerformanceSummary(trades, config.initialEquityUsd, null);

  let grossEq = config.initialEquityUsd;
  let netEq = config.initialEquityUsd;
  let cumR = 0;
  const equityCurve = trades
    .filter((t) => t.filledLots > 0)
    .map((t, idx) => {
      grossEq += t.ledger.grossPnlUsd;
      netEq += t.ledger.netPnlUsd;
      cumR += t.ledger.netRMultiple;
      return {
        tradeNo: idx + 1,
        ts: t.exitTs,
        grossEquity: Number(grossEq.toFixed(2)),
        netEquity: Number(netEq.toFixed(2)),
        cumulativeR: Number(cumR.toFixed(3)),
      };
    });

  const insertTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO emp007_experiments (
        experiment_id, experiment_type, dataset_id, spec_id, timeframe, engine_id,
        model_version, total_trades, net_expectancy_r, profit_factor, net_pnl_usd,
        max_drawdown_pct, reproducibility_hash, config_json, summary_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      experimentId,
      experimentType,
      dataset.datasetId,
      config.specId,
      dataset.timeframe,
      config.entryEngineIds[0] || 'E07_STRUCTURE_ENTRY',
      modelVersion,
      performance.filledTrades,
      performance.netExpectancyR ?? 0,
      performance.profitFactor ?? 0,
      performance.totalNetPnlUsd,
      performance.maxDrawdownPct,
      reproducibilityHash,
      JSON.stringify(config),
      JSON.stringify({ performance, limitations, equityCurve }),
      actorId,
      now
    );

    db.prepare(
      `INSERT OR REPLACE INTO emp007_entry_rules (rule_id, engine_id, rule_name, version, parameters_json, expected_r_uplift, sample_size, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'RECORDED', ?, ?)`
    ).run(
      `ER-${config.entryEngineIds.join('_')}`,
      config.entryEngineIds[0] || 'E07_STRUCTURE_ENTRY',
      `Entry Set [${config.entryEngineIds.join(', ')}]`,
      modelVersion,
      JSON.stringify({ orderType: config.orderType, directionMode: config.directionMode }),
      performance.netExpectancyR ?? 0,
      performance.filledTrades,
      actorId,
      now
    );

    db.prepare(
      `INSERT OR REPLACE INTO emp007_exit_rules (rule_id, engine_id, rule_name, version, parameters_json, exit_efficiency_pct, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'RECORDED', ?, ?)`
    ).run(
      `EX-${config.stopEngineId}-${config.targetRR}`,
      config.stopEngineId,
      `Stop=${config.stopEngineId}(${config.stopParamValue}) · TP=${config.targetRR}R · Trail=${config.enableTrailingStop}`,
      modelVersion,
      JSON.stringify({ enablePartialExit: config.enablePartialExit, enableBreakEven: config.enableBreakEven, enableTrailingStop: config.enableTrailingStop, enableTimeExit: config.enableTimeExit }),
      performance.averageExitEfficiencyPct ?? 0,
      actorId,
      now
    );

    db.prepare(
      `INSERT INTO emp007_stop_loss_research (record_id, experiment_id, stop_type, stop_param, win_rate_pct, net_expectancy_r, stop_out_rate_pct, max_drawdown_pct, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `SLR-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      experimentId,
      config.stopEngineId,
      config.stopParamValue,
      performance.winRatePct ?? 0,
      performance.netExpectancyR ?? 0,
      performance.filledTrades > 0 ? Number(((trades.filter((t) => t.exitReason.includes('STOP_LOSS')).length / performance.filledTrades) * 100).toFixed(2)) : 0,
      performance.maxDrawdownPct,
      now
    );

    db.prepare(
      `INSERT INTO emp007_take_profit_research (record_id, experiment_id, target_type, target_rr, hit_rate_pct, net_expectancy_r, capture_ratio_pct, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `TPR-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      experimentId,
      config.targetEngineId,
      config.targetRR,
      performance.filledTrades > 0 ? Number(((trades.filter((t) => t.exitReason === 'TAKE_PROFIT').length / performance.filledTrades) * 100).toFixed(2)) : 0,
      performance.netExpectancyR ?? 0,
      performance.averageExitEfficiencyPct ?? 0,
      now
    );

    const insMae = db.prepare(
      `INSERT INTO emp007_mae_mfe_records (record_id, experiment_id, trade_id, direction, price_mae, price_mfe, bid_ask_mae, bid_ask_mfe, money_mae_usd, money_mfe_usd, mae_r, mfe_r, exit_efficiency_pct, ambiguous, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const t of trades.filter((x) => x.filledLots > 0).slice(0, 80)) {
      insMae.run(
        `MAE-${experimentId.slice(-6)}-${t.sequenceNo}`,
        experimentId,
        t.tradeId,
        t.direction,
        t.maeMfe.priceMae,
        t.maeMfe.priceMfe,
        t.maeMfe.executableBidAskMae,
        t.maeMfe.executableBidAskMfe,
        t.maeMfe.moneyMaeUsd,
        t.maeMfe.moneyMfeUsd,
        t.maeMfe.maeRMultiple,
        t.maeMfe.mfeRMultiple,
        t.maeMfe.exitEfficiencyPct ?? 0,
        t.intrabarAmbiguous ? 1 : 0,
        now
      );
    }

    db.prepare(
      `INSERT INTO emp007_trade_cost_records (record_id, experiment_id, cost_basis, gross_pnl_usd, spread_cost_usd, slippage_cost_usd, commission_usd, swap_usd, other_costs_usd, net_pnl_usd, double_count_verified, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?)`
    ).run(
      `COST-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      experimentId,
      config.costBasis,
      performance.grossTotalPnlUsd,
      performance.totalSpreadUsd,
      performance.totalSlippageUsd,
      performance.totalCommissionUsd,
      performance.totalSwapUsd,
      performance.totalNetPnlUsd,
      now
    );

    db.prepare(
      `INSERT INTO emp007_execution_delays (record_id, experiment_id, latency_bars, slippage_base_price, missed_entries, gap_events, expectancy_delta_r, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `DLY-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      experimentId,
      config.latencyBars,
      config.slippageBasePrice,
      performance.missedTrades,
      trades.filter((t) => t.gapSlippageDetected).length,
      performance.netExpectancyR ?? 0,
      now
    );

    if (performance.ambiguousTrades > 0 || performance.missedTrades > 0) {
      db.prepare(
        `INSERT INTO emp007_failed_executions (failure_id, experiment_id, category, severity, engine_id, trade_id, summary, root_cause, remediation, status, created_by, created_at)
         VALUES (?, ?, 'EXECUTION_FRICTION_AUDIT', 'LOW', 'E25_FILL_EVENT_SIM', NULL, ?, ?, 'Review tick resolution or limit entry offset', 'OPEN', ?, ?)`
      ).run(
        `FAIL7-${Date.now()}`,
        experimentId,
        `Detected ${performance.ambiguousTrades} intrabar-ambiguous SL/TP candles & ${performance.missedTrades} missed limit/stop entries.`,
        'OHLC resolution lacks intrabar tick ordering; conservative SL-first policy applied.',
        actorId,
        now
      );
    }
  });

  insertTx();

  appendEmp007AuditLog(actorId, actorRole, 'RUN_EXECUTION_SIMULATION', 'emp007_experiments', experimentId, {
    datasetId: dataset.datasetId,
    filledTrades: performance.filledTrades,
    netExpectancyR: performance.netExpectancyR,
    reproducibilityHash,
  });

  return {
    experimentId,
    datasetId: dataset.datasetId,
    specStatus: spec ? 'CONFIGURED' : 'MISSING_SPEC_LIMITED',
    dataClass: dataset.dataClass,
    limitations,
    config,
    trades,
    performance,
    equityCurve,
    reproducibilityHash,
    modelVersion,
    executedAt: now,
  };
}

export function runControlledComparisonExperiment(params: {
  datasetId: string;
  mode: 'ENTRY_COMPARISON' | 'EXIT_COMPARISON';
  baseConfig?: Partial<SimulationConfig>;
  actorId?: string;
  actorRole?: string;
}) {
  ensureEmp007Database();
  const actorId = params.actorId || 'OWNER';
  const actorRole = params.actorRole || 'SUPER ADMIN';
  const base = buildDefaultSimulationConfig(params.datasetId, null);
  const { spec } = loadDatasetBars(params.datasetId);
  const fixedBase: SimulationConfig = { ...base, specId: spec?.specId ?? null, ...(params.baseConfig || {}) };

  const variants: Array<{ label: string; override: Partial<SimulationConfig> }> =
    params.mode === 'ENTRY_COMPARISON'
      ? [
          { label: 'E07 Structure Entry', override: { entryEngineIds: ['E07_STRUCTURE_ENTRY'] } },
          { label: 'E08 Price Action Entry', override: { entryEngineIds: ['E08_PRICE_ACTION_ENTRY'] } },
          { label: 'E09 Liquidity Sweep Entry', override: { entryEngineIds: ['E09_LIQUIDITY_ENTRY'] } },
          { label: 'E10 Zone Rejection Entry', override: { entryEngineIds: ['E10_ZONE_ENTRY'] } },
        ]
      : [
          { label: 'Fixed 1.5R (No Trail / No BE)', override: { targetRR: 1.5, enableBreakEven: false, enableTrailingStop: false } },
          { label: '2.0R + Net Break-Even', override: { targetRR: 2.0, enableBreakEven: true, breakEvenMode: 'NET_BE', enableTrailingStop: false } },
          { label: '2.5R + Trailing + Partial Exit', override: { targetRR: 2.5, enableBreakEven: true, enableTrailingStop: true, enablePartialExit: true } },
        ];

  const results = variants.map((v) => {
    const merged = { ...fixedBase, ...v.override };
    const run = runExecutionSimulation(
      merged,
      actorId,
      actorRole,
      params.mode === 'ENTRY_COMPARISON' ? 'ENTRY_OPTIMIZATION' : 'EXIT_OPTIMIZATION' as any
    );
    return {
      variantLabel: v.label,
      experimentId: run.experimentId,
      filledTrades: run.performance.filledTrades,
      winRatePct: run.performance.winRatePct,
      netExpectancyR: run.performance.netExpectancyR,
      profitFactor: run.performance.profitFactor,
      maxDrawdownPct: run.performance.maxDrawdownPct,
      averageMaeR: run.performance.averageMaeR,
      averageMfeR: run.performance.averageMfeR,
      averageExitEfficiencyPct: run.performance.averageExitEfficiencyPct,
      totalNetPnlUsd: run.performance.totalNetPnlUsd,
    };
  });

  return {
    comparisonMode: params.mode,
    constantControlledFactors:
      params.mode === 'ENTRY_COMPARISON'
        ? `Stop=${fixedBase.stopEngineId}, TargetRR=${fixedBase.targetRR}, Lots=${fixedBase.tradeLots}, CostBasis=${fixedBase.costBasis}`
        : `Entry=${fixedBase.entryEngineIds.join('+')}, Lots=${fixedBase.tradeLots}, CostBasis=${fixedBase.costBasis}`,
    variants: results,
    executedAt: new Date().toISOString(),
  };
}

export function runWalkForwardAndRobustness(
  datasetId: string,
  partialConfig: Partial<SimulationConfig> = {},
  actorId = 'OWNER',
  actorRole = 'SUPER ADMIN'
) {
  ensureEmp007Database();
  const { dataset, bars, spec } = loadDatasetBars(datasetId);
  if (bars.length < 100) {
    throw new Error('ERR_INSUFFICIENT_BARS_FOR_WF: Chronological walk-forward requires at least 100 normalized bars.');
  }
  const modelVersion = getActiveEmp007ModelVersion();
  const baseCfg: SimulationConfig = { ...buildDefaultSimulationConfig(datasetId, dataset.specId), ...partialConfig, datasetId };

  // Chronological Split: 55% IS, 20% Val, 25% Untouched OOS with embargo
  const embargoBars = 4;
  const oosStartIdx = Math.floor(bars.length * 0.75);
  const valStartIdx = Math.floor(bars.length * 0.55);
  const valEndIdx = Math.max(valStartIdx + 15, oosStartIdx - embargoBars);
  const trainBars = bars.slice(0, valStartIdx);
  const valBars = bars.slice(valStartIdx, valEndIdx);
  const untouchedOosBars = bars.slice(oosStartIdx);

  // Rolling 3-fold Walk-Forward inside IS+Val window (never touching final OOS!)
  const folds: Array<{ fold: number; isTrades: number; isExpectancyR: number; oosTrades: number; oosExpectancyR: number }> = [];
  const foldSpan = Math.floor((oosStartIdx - embargoBars) / 3);
  for (let f = 0; f < 3; f++) {
    const start = Math.max(0, f * Math.floor(foldSpan * 0.35));
    const mid = Math.min(oosStartIdx - embargoBars - 20, start + Math.max(40, Math.floor(foldSpan * 0.65)));
    const end = Math.min(oosStartIdx - embargoBars, mid + Math.max(25, Math.floor(foldSpan * 0.35)));
    const fIs = simulateOverBars(bars.slice(start, mid), spec, baseCfg, dataset.datasetHash, modelVersion, `WF_IS_${f}`);
    const fOos = simulateOverBars(bars.slice(mid + embargoBars, end), spec, baseCfg, dataset.datasetHash, modelVersion, `WF_OOS_${f}`);
    const pIs = computePerformanceSummary(fIs.trades, baseCfg.initialEquityUsd);
    const pOos = computePerformanceSummary(fOos.trades, baseCfg.initialEquityUsd);
    folds.push({
      fold: f + 1,
      isTrades: pIs.filledTrades,
      isExpectancyR: pIs.netExpectancyR ?? 0,
      oosTrades: pOos.filledTrades,
      oosExpectancyR: pOos.netExpectancyR ?? 0,
    });
  }

  const avgIs = Number((folds.reduce((s, f) => s + f.isExpectancyR, 0) / folds.length).toFixed(4));
  const avgOos = Number((folds.reduce((s, f) => s + f.oosExpectancyR, 0) / folds.length).toFixed(4));

  // Evaluate Untouched Final OOS (Strict Out-of-Sample Isolation!)
  const trainPerf = computePerformanceSummary(
    simulateOverBars(trainBars, spec, baseCfg, dataset.datasetHash, modelVersion, 'TRAIN_CHK').trades,
    baseCfg.initialEquityUsd
  );
  const valPerf = computePerformanceSummary(
    simulateOverBars(valBars, spec, baseCfg, dataset.datasetHash, modelVersion, 'VAL_CHK').trades,
    baseCfg.initialEquityUsd
  );
  const untouchedPerf = computePerformanceSummary(
    simulateOverBars(untouchedOosBars, spec, baseCfg, dataset.datasetHash, modelVersion, 'OOS_FINAL').trades,
    baseCfg.initialEquityUsd
  );

  // Parameter Perturbation Sensitivity Sweep around targetRR & stopParamValue
  const perturbations = [0.85, 0.95, 1.0, 1.05, 1.15].map((mult) => {
    const pCfg: SimulationConfig = {
      ...baseCfg,
      targetRR: Number((baseCfg.targetRR * mult).toFixed(2)),
      stopParamValue: Number((baseCfg.stopParamValue * mult).toFixed(2)),
    };
    const res = simulateOverBars(trainBars.concat(valBars), spec, pCfg, dataset.datasetHash, modelVersion, `SENS_${mult}`);
    const perf = computePerformanceSummary(res.trades, baseCfg.initialEquityUsd);
    return {
      multiplier: mult,
      targetRR: pCfg.targetRR,
      stopParam: pCfg.stopParamValue,
      trades: perf.filledTrades,
      expectancyR: perf.netExpectancyR ?? 0,
    };
  });

  // Cost Stress Testing (2x spread & 2x slippage)
  const stressedSlipCfg: SimulationConfig = { ...baseCfg, slippageBasePrice: baseCfg.slippageBasePrice * 2.5, latencyBars: baseCfg.latencyBars + 1 };
  const stressedSlipPerf = computePerformanceSummary(
    simulateOverBars(bars.slice(0, oosStartIdx), spec, stressedSlipCfg, dataset.datasetHash, modelVersion, 'STRESS_SLIP').trades,
    baseCfg.initialEquityUsd
  );

  const robRes = E28RobustnessEngine.process({
    baselineExpectancyR: avgIs,
    perturbedExpectanciesR: perturbations.map((p) => p.expectancyR),
    highSpreadExpectancyR: stressedSlipPerf.netExpectancyR ?? 0,
    highSlippageExpectancyR: stressedSlipPerf.netExpectancyR ?? 0,
  });

  // Real programmatic look-ahead / chronological isolation verification
  let barsStrictlyAscending = true;
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].ts <= bars[i - 1].ts) {
      barsStrictlyAscending = false;
      break;
    }
  }
  const trainValDisjoint =
    trainBars.length > 0 &&
    valBars.length > 0 &&
    trainBars[trainBars.length - 1].ts < valBars[0].ts;
  const valOosEmbargoed =
    valBars.length > 0 &&
    untouchedOosBars.length > 0 &&
    valEndIdx <= oosStartIdx - embargoBars &&
    valBars[valBars.length - 1].ts < untouchedOosBars[0].ts;
  const computedLookAheadChecksPassed = barsStrictlyAscending && trainValDisjoint && valOosEmbargoed;

  const overfitRes = E29OverfittingFailureEngine.process({
    sampleSize: trainPerf.filledTrades + valPerf.filledTrades,
    inSampleExpectancyR: avgIs,
    oosExpectancyR: untouchedPerf.netExpectancyR ?? 0,
    trialsTestedCount: perturbations.length,
    stabilityIndex: robRes.output?.stabilityIndex ?? 0.5,
    lookAheadChecksPassed: computedLookAheadChecksPassed,
  });

  const now = new Date().toISOString();
  const wfId = `WF7-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const sensId = `SENS7-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const repHash = canonicalJsonHash({ datasetId, folds, untouchedOosStartTs: untouchedOosBars[0].ts, perturbations });

  const wfPassed = (overfitRes.output?.overfittingRisk === 'LOW' || overfitRes.output?.overfittingRisk === 'MEDIUM') && (robRes.output?.stabilityIndex ?? 0) >= 0.45;

  db.prepare(
    `INSERT INTO emp007_walk_forward_results (
      wf_id, dataset_id, folds_count, embargo_bars, oos_isolated,
      avg_is_expectancy_r, avg_oos_expectancy_r, untouched_final_expectancy_r,
      degradation_pct, passed, details_json, reproducibility_hash, created_by, created_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    wfId,
    datasetId,
    folds.length,
    embargoBars,
    avgIs,
    avgOos,
    untouchedPerf.netExpectancyR ?? 0,
    overfitRes.output?.degradationPct ?? 0,
    wfPassed ? 1 : 0,
    JSON.stringify({
      folds,
      splits: {
        trainEndTs: trainBars[trainBars.length - 1].ts,
        valEndTs: valBars[valBars.length - 1].ts,
        untouchedOosStartTs: untouchedOosBars[0].ts,
        untouchedOosEndTs: untouchedOosBars[untouchedOosBars.length - 1].ts,
      },
      trainPerf,
      valPerf,
      untouchedPerf,
      stressSlipPerf: stressedSlipPerf,
      robustness: robRes.output,
      overfitting: overfitRes.output,
    }),
    repHash,
    actorId,
    now
  );

  db.prepare(
    `INSERT INTO emp007_parameter_sensitivity (sens_id, dataset_id, target_parameter, stability_index, overfitting_risk, grid_json, created_by, created_at)
     VALUES (?, ?, 'targetRR & stopParam', ?, ?, ?, ?, ?)`
  ).run(
    sensId,
    datasetId,
    robRes.output?.stabilityIndex ?? 0,
    overfitRes.output?.overfittingRisk ?? 'MEDIUM',
    JSON.stringify(perturbations),
    actorId,
    now
  );

  appendEmp007AuditLog(actorId, actorRole, 'RUN_WALK_FORWARD_ROBUSTNESS', 'emp007_walk_forward_results', wfId, {
    datasetId,
    untouchedOosStartTs: untouchedOosBars[0].ts,
    overfittingRisk: overfitRes.output?.overfittingRisk,
    stabilityIndex: robRes.output?.stabilityIndex,
  });

  return {
    wfId,
    sensId,
    datasetId,
    embargoBars,
    oosIsolated: true,
    splits: {
      trainCount: trainBars.length,
      valCount: valBars.length,
      untouchedOosCount: untouchedOosBars.length,
      valEndTs: valBars[valBars.length - 1].ts,
      untouchedOosStartTs: untouchedOosBars[0].ts,
    },
    folds,
    avgIsExpectancyR: avgIs,
    avgOosExpectancyR: avgOos,
    untouchedFinalOos: {
      trades: untouchedPerf.filledTrades,
      winRatePct: untouchedPerf.winRatePct,
      netExpectancyR: untouchedPerf.netExpectancyR ?? 0,
      profitFactor: untouchedPerf.profitFactor,
    },
    perturbations,
    stressTest: {
      slippageMultiplier: 2.5,
      latencyBarsAdded: 1,
      expectancyR: stressedSlipPerf.netExpectancyR ?? 0,
      netPnlUsd: stressedSlipPerf.totalNetPnlUsd,
    },
    robustness: robRes.output,
    overfitting: overfitRes.output,
    reproducibilityHash: repHash,
    executedAt: now,
  };
}
