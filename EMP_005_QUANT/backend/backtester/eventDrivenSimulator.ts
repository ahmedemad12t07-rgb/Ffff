import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import type {
  Emp005CandleBar,
  Emp005ConflictPolicy,
  Emp005CostModelType,
  Emp005DataOrigin,
  Emp005InstrumentSpec,
  Emp005StrategyRuleSpec,
} from '../../database/schemas/entities.ts';
import {
  loadEmp005Dataset,
  validateEmp005Candles,
  validateInstrumentSpecCompleteness,
} from '../data/dataValidationAndSpecs.ts';
import {
  buildCausalFeatureMatrix,
  getActiveRegimeConfig,
  type CausalFeatureRow,
  type Emp005RegimeConfig,
} from '../features/featureAndRegimeEngine.ts';
import { getEmp005StrategySpec, validateStrategySpecFields } from '../research/hypothesisAndStrategyEngine.ts';
import { sha256Hex, writeEmp005Artifact } from '../storage/artifactStore.ts';

export type BacktestEventType =
  | 'MARKET_DATA_EVENT'
  | 'FEATURE_UPDATE_EVENT'
  | 'SIGNAL_EVENT'
  | 'ORDER_SUBMISSION_EVENT'
  | 'ORDER_FILL_EVENT'
  | 'POSITION_UPDATE_EVENT'
  | 'STOP_LOSS_EVENT'
  | 'TAKE_PROFIT_EVENT'
  | 'EXIT_EVENT'
  | 'GAP_EVENT'
  | 'SESSION_EVENT'
  | 'COST_APPLICATION_EVENT';

export interface BacktestLedgerEvent {
  eventId: string;
  eventType: BacktestEventType;
  timestampMs: number;
  timestampUtc: string;
  sequenceNumber: number;
  payloadHash: string;
  summary: string;
}

export interface SimOrderRecord {
  orderId: string;
  sequenceNumber: number;
  orderType: 'MARKET' | 'STOP' | 'LIMIT';
  side: 'LONG' | 'SHORT';
  requestedQty: number;
  filledQty: number;
  requestedPrice: number;
  status: 'CREATED' | 'SUBMITTED' | 'PARTIAL_FILL' | 'FILLED' | 'REJECTED' | 'CANCELLED';
  rejectionReason: string | null;
  createdTimeUtc: string;
}

export interface SimFillRecord {
  fillId: string;
  orderId: string;
  sequenceNumber: number;
  fillQty: number;
  fillPrice: number;
  spreadCost: number;
  slippageCost: number;
  commissionCost: number;
  fillTimeUtc: string;
}

export interface SimPositionRecord {
  positionId: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  status: 'OPEN' | 'CLOSED';
  openedAtUtc: string;
  closedAtUtc: string | null;
}

export interface SimTradeRecord {
  tradeId: string;
  positionId: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  entryTimeUtc: string;
  exitTimeUtc: string;
  entryPrice: number;
  exitPrice: number;
  grossPnl: number;
  spreadCost: number;
  slippageCost: number;
  commissionCost: number;
  swapCost: number;
  netPnl: number;
  maePoints: number;
  mfePoints: number;
  exitReason: string;
  ambiguousIntrabar: boolean;
  entryBarIndex: number;
  exitBarIndex: number;
  regimeAtEntry: string;
  returnPct: number;
}

export interface EquityPoint {
  barIndex: number;
  timestampUtc: string;
  equity: number;
  drawdownPct: number;
}

export interface BacktestSimulationOutput {
  dataHash: string;
  configHash: string;
  outputHash: string;
  randomSeed: number;
  initialEquity: number;
  finalEquity: number;
  totalTrades: number;
  grossPnl: number;
  totalSpreadCost: number;
  totalSlippageCost: number;
  totalCommissionCost: number;
  totalSwapCost: number;
  totalCosts: number;
  netPnl: number;
  maxDrawdownPct: number;
  ambiguousIntrabarCount: number;
  ruinHalted: boolean;
  costModel: Emp005CostModelType;
  conflictPolicy: Emp005ConflictPolicy;
  events: BacktestLedgerEvent[];
  orders: SimOrderRecord[];
  fills: SimFillRecord[];
  positions: SimPositionRecord[];
  trades: SimTradeRecord[];
  equityCurve: EquityPoint[];
}

export interface CostModelBreakdown {
  halfSpreadPoints: number;
  slippagePoints: number;
  spreadDollar: number;
  slippageDollar: number;
  commissionDollar: number;
}

/**
 * ENG-12: 4 Transaction Cost Models — ZERO double counting.
 * Spread is modeled via Bid/Ask half-spread impact per leg,
 * Slippage adds execution price deterioration per leg,
 * Commission is split cleanly half on entry + half on exit (total = lot * commissionPerLot).
 */
export function computeTransactionCostLeg(params: {
  costModel: Emp005CostModelType;
  spec: Emp005InstrumentSpec;
  baseSpreadPoints: number;
  baseSlippagePoints: number;
  atr: number | null;
  lotQty: number;
  leg: 'ENTRY' | 'EXIT';
  costMultiplier?: number;
}): CostModelBreakdown {
  const mult = params.costMultiplier ?? 1.0;
  const pointValue = params.spec.pointValue ?? 100;
  const commissionPerLot = (params.spec.commissionPerLot ?? 0) * mult;

  let spreadPoints = params.baseSpreadPoints * mult;
  let slippagePoints = params.baseSlippagePoints * mult;

  switch (params.costModel) {
    case 'FIXED_SPREAD_MODEL':
      slippagePoints = 0;
      break;
    case 'VOLATILITY_ADJUSTED_SPREAD_MODEL': {
      const atrRatio = params.atr && params.atr > 0 ? Math.min(3.5, Math.max(0.8, params.atr / 3.5)) : 1.0;
      spreadPoints = params.baseSpreadPoints * atrRatio * mult;
      slippagePoints = params.baseSlippagePoints * atrRatio * mult;
      break;
    }
    case 'SLIPPAGE_IMPACT_MODEL': {
      const sizeImpact = 1 + Math.max(0, params.lotQty - 0.1) * 0.8;
      slippagePoints = params.baseSlippagePoints * sizeImpact * mult;
      break;
    }
    case 'REALISTIC_BROKER_SPEC_MODEL': {
      const atrRatio = params.atr && params.atr > 0 ? Math.min(2.5, Math.max(0.9, params.atr / 4.0)) : 1.0;
      const sizeImpact = 1 + Math.max(0, params.lotQty - 0.1) * 0.5;
      spreadPoints = params.baseSpreadPoints * atrRatio * mult;
      slippagePoints = params.baseSlippagePoints * atrRatio * sizeImpact * mult;
      break;
    }
  }

  const halfSpreadPoints = Number((spreadPoints / 2).toFixed(5));
  const slipPts = Number(slippagePoints.toFixed(5));
  const spreadDollar = Number((halfSpreadPoints * pointValue * params.lotQty).toFixed(4));
  const slippageDollar = Number((slipPts * pointValue * params.lotQty).toFixed(4));
  const commissionDollar = Number(((commissionPerLot / 2) * params.lotQty).toFixed(4));

  return {
    halfSpreadPoints,
    slippagePoints: slipPts,
    spreadDollar,
    slippageDollar,
    commissionDollar,
  };
}

/**
 * Computes overnight swap when a UTC calendar date boundary is crossed while holding a position.
 */
export function countUtcRollovers(entryMs: number, exitMs: number): number {
  const startDay = Math.floor(entryMs / 86_400_000);
  const endDay = Math.floor(exitMs / 86_400_000);
  return Math.max(0, endDay - startDay);
}

/**
 * ENG-09 + ENG-10 + ENG-11 + ENG-12:
 * Pure deterministic event-driven simulation core.
 * - No lookahead: signal evaluated at close of bar t, order submitted & filled on bar t+1 open.
 * - Conservative SL/TP conflict resolution: NEVER chooses favorable sequence.
 */
export function runDeterministicEventSimulation(params: {
  candles: Emp005CandleBar[];
  strategy: Emp005StrategyRuleSpec;
  spec: Emp005InstrumentSpec;
  costModel: Emp005CostModelType;
  conflictPolicy?: Emp005ConflictPolicy;
  initialEquity?: number;
  randomSeed?: number;
  costMultiplier?: number;
  regimeConfig?: Emp005RegimeConfig;
  enforceLiquidityPartialFill?: boolean;
}): BacktestSimulationOutput {
  validateStrategySpecFields(params.strategy);
  if (!params.spec.isComplete) {
    throw new Error(`BLOCKED_MISSING_INSTRUMENT_SPEC: Incomplete spec ${params.spec.specId}`);
  }
  const candles = params.candles;
  if (candles.length < 30) {
    throw new Error(`ERR_INSUFFICIENT_CANDLES: Need >= 30 candles for event simulation (received ${candles.length}).`);
  }

  const initialEquity = params.initialEquity ?? 10_000;
  const seed = params.randomSeed ?? 42;
  const conflictPolicy: Emp005ConflictPolicy = params.conflictPolicy ?? 'CONSERVATIVE_SL_FIRST';
  const pointValue = params.spec.pointValue ?? 100;
  const lotMin = params.spec.lotMin ?? 0.01;
  const lotMax = params.spec.lotMax ?? 50;
  const marginPct = params.spec.marginRequirementPct ?? 1.0;

  const features: CausalFeatureRow[] = buildCausalFeatureMatrix(candles, {
    fastPeriod: params.strategy.parameters.fastPeriod,
    slowPeriod: params.strategy.parameters.slowPeriod,
    atrPeriod: params.strategy.parameters.atrPeriod,
    regimeConfig: params.regimeConfig,
  });

  const events: BacktestLedgerEvent[] = [];
  const orders: SimOrderRecord[] = [];
  const fills: SimFillRecord[] = [];
  const positions: SimPositionRecord[] = [];
  const trades: SimTradeRecord[] = [];
  const equityCurve: EquityPoint[] = [];

  let seq = 0;
  const emitEvent = (eventType: BacktestEventType, tsMs: number, summary: string, payload: unknown) => {
    seq++;
    events.push({
      eventId: `EVT-${String(seq).padStart(6, '0')}`,
      eventType,
      timestampMs: tsMs,
      timestampUtc: new Date(tsMs).toISOString(),
      sequenceNumber: seq,
      payloadHash: sha256Hex({ seq, eventType, tsMs, payload }),
      summary,
    });
  };

  let equity = initialEquity;
  let peakEquity = initialEquity;
  let maxDrawdownPct = 0;
  let ruinHalted = false;
  let ambiguousIntrabarCount = 0;

  let activePos: {
    positionId: string;
    side: 'LONG' | 'SHORT';
    qty: number;
    rawEntryMidOrFill: number;
    entryPriceWithSpreadSlip: number;
    entryTimeMs: number;
    entryBarIndex: number;
    stopLoss: number;
    takeProfit: number;
    entrySpreadDollar: number;
    entrySlippageDollar: number;
    entryCommissionDollar: number;
    maxFavorablePts: number;
    maxAdversePts: number;
    regimeAtEntry: string;
  } | null = null;

  let pendingSignal: {
    side: 'LONG' | 'SHORT' | 'EXIT';
    signalBarIndex: number;
    atr: number;
    regime: string;
  } | null = null;

  const closeActivePosition = (
    bar: Emp005CandleBar,
    barIdx: number,
    rawExitRefPrice: number,
    exitReason: string,
    ambiguous: boolean,
    atr: number | null
  ) => {
    if (!activePos) return;
    const costLeg = computeTransactionCostLeg({
      costModel: params.costModel,
      spec: params.spec,
      baseSpreadPoints: bar.spread ?? params.strategy.costAssumptions.baseSpreadPoints,
      baseSlippagePoints: params.strategy.costAssumptions.slippagePoints,
      atr,
      lotQty: activePos.qty,
      leg: 'EXIT',
      costMultiplier: params.costMultiplier,
    });

    // Apply exit slippage/half-spread conservatively against trader
    const exitExecutionPrice =
      activePos.side === 'LONG'
        ? Number((rawExitRefPrice - costLeg.halfSpreadPoints - costLeg.slippagePoints).toFixed(3))
        : Number((rawExitRefPrice + costLeg.halfSpreadPoints + costLeg.slippagePoints).toFixed(3));

    const midPriceMove =
      activePos.side === 'LONG'
        ? rawExitRefPrice - activePos.rawEntryMidOrFill
        : activePos.rawEntryMidOrFill - rawExitRefPrice;
    const grossPnl = Number((midPriceMove * pointValue * activePos.qty).toFixed(4));

    const totalSpread = Number((activePos.entrySpreadDollar + costLeg.spreadDollar).toFixed(4));
    const totalSlippage = Number((activePos.entrySlippageDollar + costLeg.slippageDollar).toFixed(4));
    const totalCommission = Number((activePos.entryCommissionDollar + costLeg.commissionDollar).toFixed(4));

    const rollovers = countUtcRollovers(activePos.entryTimeMs, bar.tsMs);
    const swapPtsPerNight =
      activePos.side === 'LONG'
        ? params.spec.swapLongPoints ?? 0
        : params.spec.swapShortPoints ?? 0;
    // Negative swapPts increases cost (positive swapCost deduction); positive swap credit reduces cost
    const swapCost = Number((-swapPtsPerNight * rollovers * activePos.qty * (params.costMultiplier ?? 1)).toFixed(4));

    const netPnl = Number((grossPnl - totalSpread - totalSlippage - totalCommission - swapCost).toFixed(4));
    const prevEq = Math.max(1, equity);
    equity = Number((equity + netPnl).toFixed(4));

    emitEvent('COST_APPLICATION_EVENT', bar.tsMs, `Costs deducted: spread=${totalSpread}, slip=${totalSlippage}, comm=${totalCommission}, swap=${swapCost}`, {
      totalSpread,
      totalSlippage,
      totalCommission,
      swapCost,
    });
    emitEvent('EXIT_EVENT', bar.tsMs, `${activePos.side} closed (${exitReason}) netPnl=${netPnl}`, {
      positionId: activePos.positionId,
      exitExecutionPrice,
      netPnl,
      ambiguous,
    });

    const posIdx = positions.findIndex((p) => p.positionId === activePos!.positionId);
    if (posIdx >= 0) {
      positions[posIdx].status = 'CLOSED';
      positions[posIdx].closedAtUtc = bar.timestampUtc;
    }

    trades.push({
      tradeId: `TRD-${String(trades.length + 1).padStart(4, '0')}`,
      positionId: activePos.positionId,
      side: activePos.side,
      qty: activePos.qty,
      entryTimeUtc: new Date(activePos.entryTimeMs).toISOString(),
      exitTimeUtc: bar.timestampUtc,
      entryPrice: activePos.entryPriceWithSpreadSlip,
      exitPrice: exitExecutionPrice,
      grossPnl,
      spreadCost: totalSpread,
      slippageCost: totalSlippage,
      commissionCost: totalCommission,
      swapCost,
      netPnl,
      maePoints: Number(activePos.maxAdversePts.toFixed(3)),
      mfePoints: Number(activePos.maxFavorablePts.toFixed(3)),
      exitReason,
      ambiguousIntrabar: ambiguous,
      entryBarIndex: activePos.entryBarIndex,
      exitBarIndex: barIdx,
      regimeAtEntry: activePos.regimeAtEntry,
      returnPct: Number(((netPnl / prevEq) * 100).toFixed(4)),
    });

    if (equity <= 0) {
      ruinHalted = true;
    }
    activePos = null;
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const feat = features[i];
    const barHour = new Date(bar.tsMs).getUTCHours();

    emitEvent('MARKET_DATA_EVENT', bar.tsMs, `Bar ${i} O=${bar.open} H=${bar.high} L=${bar.low} C=${bar.close}`, {
      i,
      close: bar.close,
    });

    if (barHour === 0 && i > 0) {
      emitEvent('SESSION_EVENT', bar.tsMs, 'UTC daily session rollover', { barHour });
    }

    // 1) Execute pending signal from bar i-1 on bar i Open (causal next-bar fill)
    if (pendingSignal && !ruinHalted) {
      if (pendingSignal.side === 'EXIT' && activePos) {
        closeActivePosition(bar, i, bar.open, 'SIGNAL_CROSSOVER_EXIT', false, feat.atr14);
      } else if ((pendingSignal.side === 'LONG' || pendingSignal.side === 'SHORT') && !activePos) {
        const requestedLot = params.strategy.riskConstraints.fixedResearchLot;
        const barSpread = bar.spread ?? params.strategy.costAssumptions.baseSpreadPoints;
        const requiredMargin = (bar.open * (params.spec.contractSize ?? 100) * requestedLot * marginPct) / 100;

        let orderStatus: SimOrderRecord['status'] = 'FILLED';
        let rejectionReason: string | null = null;
        let fillQty = requestedLot;

        if (barSpread > params.strategy.riskConstraints.maxSpreadPoints) {
          orderStatus = 'REJECTED';
          rejectionReason = `NO_TRADE_SPREAD_TOO_WIDE (${barSpread} > ${params.strategy.riskConstraints.maxSpreadPoints})`;
          fillQty = 0;
        } else if (requestedLot < lotMin || requestedLot > lotMax) {
          orderStatus = 'REJECTED';
          rejectionReason = `LOT_OUT_OF_BROKER_BOUNDS (${requestedLot})`;
          fillQty = 0;
        } else if (equity < requiredMargin) {
          orderStatus = 'REJECTED';
          rejectionReason = `INSUFFICIENT_MARGIN (equity=${equity} < margin=${requiredMargin.toFixed(2)})`;
          fillQty = 0;
        } else if (params.enforceLiquidityPartialFill && bar.volume < 80) {
          orderStatus = 'PARTIAL_FILL';
          fillQty = Number(Math.max(lotMin, requestedLot * 0.5).toFixed(2));
        }

        const orderId = `ORD-${String(orders.length + 1).padStart(5, '0')}`;
        emitEvent('ORDER_SUBMISSION_EVENT', bar.tsMs, `${pendingSignal.side} order ${orderId} status=${orderStatus}`, {
          orderId,
          orderStatus,
          rejectionReason,
        });

        orders.push({
          orderId,
          sequenceNumber: seq,
          orderType: 'MARKET',
          side: pendingSignal.side,
          requestedQty: requestedLot,
          filledQty: fillQty,
          requestedPrice: bar.open,
          status: orderStatus,
          rejectionReason,
          createdTimeUtc: bar.timestampUtc,
        });

        if ((orderStatus === 'FILLED' || orderStatus === 'PARTIAL_FILL') && fillQty > 0) {
          const entryCost = computeTransactionCostLeg({
            costModel: params.costModel,
            spec: params.spec,
            baseSpreadPoints: barSpread,
            baseSlippagePoints: params.strategy.costAssumptions.slippagePoints,
            atr: pendingSignal.atr,
            lotQty: fillQty,
            leg: 'ENTRY',
            costMultiplier: params.costMultiplier,
          });

          // Bid/Ask separation: LONG enters Ask (mid + halfSpread + slip); SHORT enters Bid (mid - halfSpread - slip)
          const entryFillPrice =
            pendingSignal.side === 'LONG'
              ? Number((bar.open + entryCost.halfSpreadPoints + entryCost.slippagePoints).toFixed(3))
              : Number((bar.open - entryCost.halfSpreadPoints - entryCost.slippagePoints).toFixed(3));

          const slDist = pendingSignal.atr * params.strategy.parameters.stopAtrMult;
          const tpDist = pendingSignal.atr * params.strategy.parameters.tpAtrMult;
          const stopLoss =
            pendingSignal.side === 'LONG'
              ? Number((entryFillPrice - slDist).toFixed(2))
              : Number((entryFillPrice + slDist).toFixed(2));
          const takeProfit =
            pendingSignal.side === 'LONG'
              ? Number((entryFillPrice + tpDist).toFixed(2))
              : Number((entryFillPrice - tpDist).toFixed(2));

          const fillId = `FIL-${String(fills.length + 1).padStart(5, '0')}`;
          const positionId = `POS-${String(positions.length + 1).padStart(5, '0')}`;
          emitEvent('ORDER_FILL_EVENT', bar.tsMs, `Filled ${fillQty} @ ${entryFillPrice}`, { fillId, entryFillPrice });

          fills.push({
            fillId,
            orderId,
            sequenceNumber: seq,
            fillQty,
            fillPrice: entryFillPrice,
            spreadCost: entryCost.spreadDollar,
            slippageCost: entryCost.slippageDollar,
            commissionCost: entryCost.commissionDollar,
            fillTimeUtc: bar.timestampUtc,
          });

          positions.push({
            positionId,
            side: pendingSignal.side,
            qty: fillQty,
            entryPrice: entryFillPrice,
            stopLoss,
            takeProfit,
            status: 'OPEN',
            openedAtUtc: bar.timestampUtc,
            closedAtUtc: null,
          });

          activePos = {
            positionId,
            side: pendingSignal.side,
            qty: fillQty,
            rawEntryMidOrFill: bar.open,
            entryPriceWithSpreadSlip: entryFillPrice,
            entryTimeMs: bar.tsMs,
            entryBarIndex: i,
            stopLoss,
            takeProfit,
            entrySpreadDollar: entryCost.spreadDollar,
            entrySlippageDollar: entryCost.slippageDollar,
            entryCommissionDollar: entryCost.commissionDollar,
            maxFavorablePts: 0,
            maxAdversePts: 0,
            regimeAtEntry: pendingSignal.regime,
          };
        }
      }
      pendingSignal = null;
    }

    // 2) Check Gap Open & Intrabar SL / TP for active position
    if (activePos) {
      if (activePos.side === 'LONG') {
        activePos.maxFavorablePts = Math.max(activePos.maxFavorablePts, bar.high - activePos.entryPriceWithSpreadSlip);
        activePos.maxAdversePts = Math.max(activePos.maxAdversePts, activePos.entryPriceWithSpreadSlip - bar.low);

        // Check gap past SL or TP at open
        if (bar.open <= activePos.stopLoss) {
          emitEvent('GAP_EVENT', bar.tsMs, `Gap down past SL (${bar.open} <= ${activePos.stopLoss})`, { open: bar.open });
          closeActivePosition(bar, i, bar.open, 'GAP_STOP_LOSS', false, feat.atr14);
        } else if (bar.open >= activePos.takeProfit) {
          emitEvent('GAP_EVENT', bar.tsMs, `Gap up past TP (${bar.open} >= ${activePos.takeProfit})`, { open: bar.open });
          closeActivePosition(bar, i, bar.open, 'GAP_TAKE_PROFIT', false, feat.atr14);
        } else {
          const hitSl = bar.low <= activePos.stopLoss;
          const hitTp = bar.high >= activePos.takeProfit;
          if (hitSl && hitTp) {
            // CONSERVATIVE INTRABAR CONFLICT RULE: NEVER pick favorable TP!
            ambiguousIntrabarCount++;
            emitEvent('STOP_LOSS_EVENT', bar.tsMs, 'Intrabar SL+TP conflict resolved conservatively (SL_FIRST)', {
              conflictPolicy,
              sl: activePos.stopLoss,
              tp: activePos.takeProfit,
            });
            closeActivePosition(bar, i, activePos.stopLoss, 'STOP_LOSS_CONSERVATIVE_CONFLICT', true, feat.atr14);
          } else if (hitSl) {
            emitEvent('STOP_LOSS_EVENT', bar.tsMs, `SL hit @ ${activePos.stopLoss}`, { sl: activePos.stopLoss });
            closeActivePosition(bar, i, activePos.stopLoss, 'STOP_LOSS', false, feat.atr14);
          } else if (hitTp) {
            emitEvent('TAKE_PROFIT_EVENT', bar.tsMs, `TP hit @ ${activePos.takeProfit}`, { tp: activePos.takeProfit });
            closeActivePosition(bar, i, activePos.takeProfit, 'TAKE_PROFIT', false, feat.atr14);
          }
        }
      } else {
        // SHORT
        activePos.maxFavorablePts = Math.max(activePos.maxFavorablePts, activePos.entryPriceWithSpreadSlip - bar.low);
        activePos.maxAdversePts = Math.max(activePos.maxAdversePts, bar.high - activePos.entryPriceWithSpreadSlip);

        if (bar.open >= activePos.stopLoss) {
          emitEvent('GAP_EVENT', bar.tsMs, `Gap up past SHORT SL (${bar.open} >= ${activePos.stopLoss})`, { open: bar.open });
          closeActivePosition(bar, i, bar.open, 'GAP_STOP_LOSS', false, feat.atr14);
        } else if (bar.open <= activePos.takeProfit) {
          emitEvent('GAP_EVENT', bar.tsMs, `Gap down past SHORT TP (${bar.open} <= ${activePos.takeProfit})`, { open: bar.open });
          closeActivePosition(bar, i, bar.open, 'GAP_TAKE_PROFIT', false, feat.atr14);
        } else {
          const hitSl = bar.high >= activePos.stopLoss;
          const hitTp = bar.low <= activePos.takeProfit;
          if (hitSl && hitTp) {
            ambiguousIntrabarCount++;
            emitEvent('STOP_LOSS_EVENT', bar.tsMs, 'Intrabar SHORT SL+TP conflict resolved conservatively (SL_FIRST)', {
              conflictPolicy,
              sl: activePos.stopLoss,
              tp: activePos.takeProfit,
            });
            closeActivePosition(bar, i, activePos.stopLoss, 'STOP_LOSS_CONSERVATIVE_CONFLICT', true, feat.atr14);
          } else if (hitSl) {
            emitEvent('STOP_LOSS_EVENT', bar.tsMs, `SHORT SL hit @ ${activePos.stopLoss}`, { sl: activePos.stopLoss });
            closeActivePosition(bar, i, activePos.stopLoss, 'STOP_LOSS', false, feat.atr14);
          } else if (hitTp) {
            emitEvent('TAKE_PROFIT_EVENT', bar.tsMs, `SHORT TP hit @ ${activePos.takeProfit}`, { tp: activePos.takeProfit });
            closeActivePosition(bar, i, activePos.takeProfit, 'TAKE_PROFIT', false, feat.atr14);
          }
        }
      }
    }

    // 3) Evaluate causal features & generate signal at CLOSE of bar i (executes at i+1 open)
    emitEvent('FEATURE_UPDATE_EVENT', bar.tsMs, `Regime=${feat.regime}, ATR=${feat.atr14 ?? 'NULL'}`, {
      regime: feat.regime,
      atr14: feat.atr14,
    });

    if (i > 0 && i < candles.length - 1 && !ruinHalted && feat.atr14 !== null && feat.atr14 > 0) {
      const prevFeat = features[i - 1];
      const p = params.strategy.parameters;
      const blockedByRegime =
        feat.regime === 'EVENT_DISTORTED' ||
        (p.regimeFilter === 'TRENDING_ONLY' && !['TRENDING_UP', 'TRENDING_DOWN'].includes(feat.regime)) ||
        (p.regimeFilter === 'RANGING_ONLY' && feat.regime !== 'RANGING');

      if (params.strategy.category === 'TREND_FOLLOWING' || params.strategy.category === 'BREAKOUT_MOMENTUM' || params.strategy.category === 'REGIME_ADAPTIVE') {
        if (feat.emaFast !== null && feat.emaSlow !== null && prevFeat.emaFast !== null && prevFeat.emaSlow !== null) {
          const crossUp = feat.emaFast > feat.emaSlow && prevFeat.emaFast <= prevFeat.emaSlow;
          const crossDn = feat.emaFast < feat.emaSlow && prevFeat.emaFast >= prevFeat.emaSlow;

          if (activePos) {
            if ((activePos.side === 'LONG' && crossDn) || (activePos.side === 'SHORT' && crossUp)) {
              pendingSignal = { side: 'EXIT', signalBarIndex: i, atr: feat.atr14, regime: feat.regime };
              emitEvent('SIGNAL_EVENT', bar.tsMs, 'Causal trend reversal exit signal queued for next open', { i });
            }
          } else if (!blockedByRegime) {
            const adxOk = feat.adx14 === null || feat.adx14 >= (p.adxMin ?? 0);
            const h1UpOk = !p.useMtfH1Confirmation || feat.h1TrendBias === null || feat.h1TrendBias >= 0;
            const h1DnOk = !p.useMtfH1Confirmation || feat.h1TrendBias === null || feat.h1TrendBias <= 0;

            if (crossUp && adxOk && h1UpOk) {
              pendingSignal = { side: 'LONG', signalBarIndex: i, atr: feat.atr14, regime: feat.regime };
              emitEvent('SIGNAL_EVENT', bar.tsMs, 'LONG trend crossover queued for next open', { i });
            } else if (crossDn && adxOk && h1DnOk) {
              pendingSignal = { side: 'SHORT', signalBarIndex: i, atr: feat.atr14, regime: feat.regime };
              emitEvent('SIGNAL_EVENT', bar.tsMs, 'SHORT trend crossover queued for next open', { i });
            }
          }
        }
      } else if (params.strategy.category === 'MEAN_REVERSION') {
        if (feat.zScore20 !== null && feat.rsi14 !== null && feat.smaSlow !== null) {
          if (activePos) {
            if (
              (activePos.side === 'LONG' && bar.close >= feat.smaSlow) ||
              (activePos.side === 'SHORT' && bar.close <= feat.smaSlow)
            ) {
              pendingSignal = { side: 'EXIT', signalBarIndex: i, atr: feat.atr14, regime: feat.regime };
              emitEvent('SIGNAL_EVENT', bar.tsMs, 'Mean-reversion target SMA exit queued', { i });
            }
          } else if (!blockedByRegime && (feat.adx14 === null || feat.adx14 <= 28)) {
            if (feat.zScore20 <= -1.5 && feat.rsi14 <= (p.rsiEntryLow ?? 36)) {
              pendingSignal = { side: 'LONG', signalBarIndex: i, atr: feat.atr14, regime: feat.regime };
              emitEvent('SIGNAL_EVENT', bar.tsMs, 'Mean-reversion LONG signal queued', { i });
            } else if (feat.zScore20 >= 1.5 && feat.rsi14 >= (p.rsiEntryHigh ?? 64)) {
              pendingSignal = { side: 'SHORT', signalBarIndex: i, atr: feat.atr14, regime: feat.regime };
              emitEvent('SIGNAL_EVENT', bar.tsMs, 'Mean-reversion SHORT signal queued', { i });
            }
          }
        }
      }
    }

    // Track mark-to-market equity curve & drawdown
    let mtmEquity = equity;
    if (activePos) {
      const unrealPts =
        activePos.side === 'LONG'
          ? bar.close - activePos.rawEntryMidOrFill
          : activePos.rawEntryMidOrFill - bar.close;
      mtmEquity = Number((equity + unrealPts * pointValue * activePos.qty).toFixed(4));
    }
    peakEquity = Math.max(peakEquity, mtmEquity);
    const ddPct = peakEquity > 0 ? Number((((peakEquity - mtmEquity) / peakEquity) * 100).toFixed(4)) : 0;
    maxDrawdownPct = Math.max(maxDrawdownPct, ddPct);

    equityCurve.push({
      barIndex: i,
      timestampUtc: bar.timestampUtc,
      equity: mtmEquity,
      drawdownPct: ddPct,
    });
  }

  // Close open position cleanly at final bar close if still open at end of research window
  if (activePos) {
    const lastBar = candles[candles.length - 1];
    const lastFeat = features[features.length - 1];
    closeActivePosition(lastBar, candles.length - 1, lastBar.close, 'END_OF_DATASET_CLOSE', false, lastFeat.atr14);
  }

  const grossPnl = Number(trades.reduce((s, t) => s + t.grossPnl, 0).toFixed(4));
  const totalSpreadCost = Number(trades.reduce((s, t) => s + t.spreadCost, 0).toFixed(4));
  const totalSlippageCost = Number(trades.reduce((s, t) => s + t.slippageCost, 0).toFixed(4));
  const totalCommissionCost = Number(trades.reduce((s, t) => s + t.commissionCost, 0).toFixed(4));
  const totalSwapCost = Number(trades.reduce((s, t) => s + t.swapCost, 0).toFixed(4));
  const totalCosts = Number((totalSpreadCost + totalSlippageCost + totalCommissionCost + totalSwapCost).toFixed(4));
  const netPnl = Number((grossPnl - totalCosts).toFixed(4));

  const dataHash = sha256Hex(candles);
  const configHash = sha256Hex({
    strategy: params.strategy,
    specId: params.spec.specId,
    costModel: params.costModel,
    conflictPolicy,
    costMultiplier: params.costMultiplier ?? 1,
    seed,
  });
  const outputHash = sha256Hex({
    dataHash,
    configHash,
    tradesCount: trades.length,
    netPnl,
    grossPnl,
    totalCosts,
    maxDrawdownPct,
    trades: trades.map((t) => ({ id: t.tradeId, netPnl: t.netPnl, exitReason: t.exitReason })),
  });

  return {
    dataHash,
    configHash,
    outputHash,
    randomSeed: seed,
    initialEquity,
    finalEquity: Number(equity.toFixed(4)),
    totalTrades: trades.length,
    grossPnl,
    totalSpreadCost,
    totalSlippageCost,
    totalCommissionCost,
    totalSwapCost,
    totalCosts,
    netPnl,
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(4)),
    ambiguousIntrabarCount,
    ruinHalted,
    costModel: params.costModel,
    conflictPolicy,
    events,
    orders,
    fills,
    positions,
    trades,
    equityCurve,
  };
}

export function executeAndPersistBacktest(params: {
  strategyId: string;
  strategyVersion?: string;
  datasetId: string;
  specId: string;
  costModel: Emp005CostModelType;
  conflictPolicy?: Emp005ConflictPolicy;
  splitType?: 'DEVELOPMENT' | 'VALIDATION' | 'LOCKED_FINAL_TEST' | 'FULL_RESEARCH';
  randomSeed?: number;
  actorId: string;
  actorRole: string;
  overrideParams?: Partial<Emp005StrategyRuleSpec['parameters']>;
}) {
  ensureEmp005Database();
  const ds = loadEmp005Dataset(params.datasetId);
  const quality = validateEmp005Candles(ds.candles, ds.timeframe);
  if (quality.qualityStatus === 'INVALID') {
    throw new Error(`BLOCKED_INVALID_DATA: ${quality.blockingReasons.join(' | ')}`);
  }

  const spec = validateInstrumentSpecCompleteness(params.specId);
  const strat = getEmp005StrategySpec(params.strategyId, params.strategyVersion);
  const splitType = params.splitType || 'FULL_RESEARCH';

  if (ds.splitLocked && splitType === 'LOCKED_FINAL_TEST' && params.overrideParams) {
    throw new Error('BLOCKED_LOCKED_FINAL_TEST: Parameter overrides are strictly forbidden on a locked final test dataset.');
  }

  let targetCandles = ds.candles;
  if (splitType === 'DEVELOPMENT') {
    targetCandles = ds.candles.slice(0, Math.floor(ds.candles.length * 0.6));
  } else if (splitType === 'VALIDATION') {
    targetCandles = ds.candles.slice(Math.floor(ds.candles.length * 0.6), Math.floor(ds.candles.length * 0.8));
  } else if (splitType === 'LOCKED_FINAL_TEST') {
    targetCandles = ds.candles.slice(Math.floor(ds.candles.length * 0.8));
  }

  const effectiveSpec: Emp005StrategyRuleSpec = params.overrideParams
    ? { ...strat.spec, parameters: { ...strat.spec.parameters, ...params.overrideParams } }
    : strat.spec;

  const regimeCfg = getActiveRegimeConfig();
  const sim = runDeterministicEventSimulation({
    candles: targetCandles,
    strategy: effectiveSpec,
    spec,
    costModel: params.costModel,
    conflictPolicy: params.conflictPolicy || 'CONSERVATIVE_SL_FIRST',
    randomSeed: params.randomSeed ?? 42,
    regimeConfig: regimeCfg,
  });

  const wins = sim.trades.filter((t) => t.netPnl > 0);
  const losses = sim.trades.filter((t) => t.netPnl <= 0);
  const sumWin = wins.reduce((s, t) => s + t.netPnl, 0);
  const sumLoss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  const profitFactor = sumLoss > 0 ? Number((sumWin / sumLoss).toFixed(4)) : sumWin > 0 ? 99 : 0;
  const expectancy = sim.totalTrades > 0 ? Number((sim.netPnl / sim.totalTrades).toFixed(4)) : 0;
  const meanRet = sim.totalTrades > 0 ? sim.trades.reduce((s, t) => s + t.returnPct, 0) / sim.totalTrades : 0;
  const stdRet =
    sim.totalTrades > 1
      ? Math.sqrt(sim.trades.reduce((s, t) => s + (t.returnPct - meanRet) ** 2, 0) / (sim.totalTrades - 1))
      : 0;
  const sharpe = stdRet > 1e-9 ? Number(((meanRet / stdRet) * Math.sqrt(Math.max(1, sim.totalTrades))).toFixed(4)) : 0;

  const backtestId = `BT5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();

  const metricsSummary = {
    winRatePct: sim.totalTrades > 0 ? Number(((wins.length / sim.totalTrades) * 100).toFixed(2)) : 0,
    profitFactor,
    expectancy,
    sharpeRatio: sharpe,
    ambiguousIntrabarCount: sim.ambiguousIntrabarCount,
    ruinHalted: sim.ruinHalted,
    originTag: ds.originTag as Emp005DataOrigin,
    totalSpreadCost: sim.totalSpreadCost,
    totalSlippageCost: sim.totalSlippageCost,
    totalCommissionCost: sim.totalCommissionCost,
    totalSwapCost: sim.totalSwapCost,
  };

  db.prepare(
    `INSERT INTO emp005_backtests (
      backtest_id, strategy_id, strategy_version, dataset_id, spec_id, split_type,
      cost_model, conflict_policy, data_hash, config_hash, output_hash, random_seed,
      total_trades, net_pnl, gross_pnl, total_costs, profit_factor, expectancy, sharpe_ratio,
      max_drawdown_pct, equity_curve_json, metrics_json, events_json, events_count,
      status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?)`
  ).run(
    backtestId,
    strat.strategyId,
    strat.version,
    ds.datasetId,
    spec.specId,
    splitType,
    sim.costModel,
    sim.conflictPolicy,
    sim.dataHash,
    sim.configHash,
    sim.outputHash,
    sim.randomSeed,
    sim.totalTrades,
    sim.netPnl,
    sim.grossPnl,
    sim.totalCosts,
    profitFactor,
    expectancy,
    sharpe,
    sim.maxDrawdownPct,
    JSON.stringify(sim.equityCurve),
    JSON.stringify(metricsSummary),
    JSON.stringify(sim.events.slice(0, 400)),
    sim.events.length,
    params.actorId,
    now
  );

  const insOrd = db.prepare(
    `INSERT INTO emp005_orders (
      order_id, backtest_id, sequence_number, order_type, side, requested_qty, filled_qty,
      requested_price, status, rejection_reason, created_time_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const o of sim.orders) {
    insOrd.run(
      `${backtestId}:${o.orderId}`,
      backtestId,
      o.sequenceNumber,
      o.orderType,
      o.side,
      o.requestedQty,
      o.filledQty,
      o.requestedPrice,
      o.status,
      o.rejectionReason,
      o.createdTimeUtc
    );
  }

  const insFill = db.prepare(
    `INSERT INTO emp005_fills (
      fill_id, backtest_id, order_id, sequence_number, fill_qty, fill_price,
      spread_cost, slippage_cost, commission_cost, fill_time_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const f of sim.fills) {
    insFill.run(
      `${backtestId}:${f.fillId}`,
      backtestId,
      `${backtestId}:${f.orderId}`,
      f.sequenceNumber,
      f.fillQty,
      f.fillPrice,
      f.spreadCost,
      f.slippageCost,
      f.commissionCost,
      f.fillTimeUtc
    );
  }

  const insPos = db.prepare(
    `INSERT INTO emp005_positions (
      position_id, backtest_id, side, qty, entry_price, stop_loss, take_profit,
      status, opened_at_utc, closed_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const p of sim.positions) {
    insPos.run(
      `${backtestId}:${p.positionId}`,
      backtestId,
      p.side,
      p.qty,
      p.entryPrice,
      p.stopLoss,
      p.takeProfit,
      p.status,
      p.openedAtUtc,
      p.closedAtUtc
    );
  }

  const insTrd = db.prepare(
    `INSERT INTO emp005_trades (
      trade_id, backtest_id, position_id, side, qty, entry_time_utc, exit_time_utc,
      entry_price, exit_price, gross_pnl, spread_cost, slippage_cost, commission_cost,
      swap_cost, net_pnl, mae_points, mfe_points, exit_reason, ambiguous_intrabar
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const t of sim.trades) {
    insTrd.run(
      `${backtestId}:${t.tradeId}`,
      backtestId,
      `${backtestId}:${t.positionId}`,
      t.side,
      t.qty,
      t.entryTimeUtc,
      t.exitTimeUtc,
      t.entryPrice,
      t.exitPrice,
      t.grossPnl,
      t.spreadCost,
      t.slippageCost,
      t.commissionCost,
      t.swapCost,
      t.netPnl,
      t.maePoints,
      t.mfePoints,
      t.exitReason,
      t.ambiguousIntrabar ? 1 : 0
    );
  }

  writeEmp005Artifact('experiments', `${backtestId}.json`, {
    backtestId,
    strategyId: strat.strategyId,
    strategyVersion: strat.version,
    datasetId: ds.datasetId,
    originTag: ds.originTag,
    splitType,
    metrics: metricsSummary,
    outputHash: sim.outputHash,
    trades: sim.trades,
  });

  appendEmp005AuditLog(params.actorId, params.actorRole, 'RUN_EVENT_BACKTEST', 'emp005_backtests', backtestId, {
    strategyId: strat.strategyId,
    datasetId: ds.datasetId,
    totalTrades: sim.totalTrades,
    netPnl: sim.netPnl,
    outputHash: sim.outputHash,
  });

  return {
    backtestId,
    strategyId: strat.strategyId,
    strategyVersion: strat.version,
    datasetId: ds.datasetId,
    originTag: ds.originTag,
    splitType,
    ...sim,
    metricsSummary,
  };
}
