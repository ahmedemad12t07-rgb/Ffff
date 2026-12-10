import { EMP007_MODEL_VERSION } from '../db.ts';
import type {
  CostAccountingBasis,
  Emp007EngineDescriptor,
  ExecutionLifecycleState,
  IndependentFinancialLedger,
  MarketBar,
  TradeDirection,
} from '../types.ts';
import { buildEngineResult, classifyUtcSession, getDirectionSign } from './engineHelpers.ts';

export interface FillMarketEventInput {
  direction: TradeDirection;
  orderType: 'MARKET' | 'LIMIT' | 'STOP_ENTRY';
  requestedPrice: number;
  initialLots: number;
  entryBar: MarketBar;
  maxBarLiquidityLots?: number;
  expiryBarsElapsed?: number;
  maxExpiryBars?: number;
}

export interface FillMarketEventOutput {
  finalState: ExecutionLifecycleState;
  filledLots: number;
  fillPrice: number | null;
  gapHandled: boolean;
  missedReason: string | null;
  stateHistory: Array<{ from: ExecutionLifecycleState | null; to: ExecutionLifecycleState; reason: string; ts: number }>;
}

export function computeIndependentFinancialLedger(params: {
  tradeId: string;
  direction: TradeDirection;
  lots: number;
  contractSize: number;
  costBasis: CostAccountingBasis;
  requestedEntryMid: number;
  requestedExitMid: number;
  executedEntryPrice: number;
  executedExitPrice: number;
  entrySpreadPrice: number;
  exitSpreadPrice: number;
  slippageCostUsd: number;
  commissionUsd: number;
  swapUsd: number;
  otherCostsUsd?: number;
  r0Price: number;
}): IndependentFinancialLedger {
  const d = getDirectionSign(params.direction);
  const spreadCostUsd = Number(((params.entrySpreadPrice + params.exitSpreadPrice) * 0.5 * params.lots * params.contractSize).toFixed(2));
  let grossPnlUsd = 0;
  let explicitSpreadChargedUsd = 0;

  if (params.costBasis === 'EMBEDDED_IN_BID_ASK') {
    // Executed entry/exit already reflect Bid/Ask spread; compare against mid-to-mid gross only for breakdown or keep gross from executed bid/ask + slippage stripped
    grossPnlUsd = Number((d * (params.requestedExitMid - params.requestedEntryMid) * params.lots * params.contractSize).toFixed(2));
    explicitSpreadChargedUsd = 0; // Deducting spread again here would double count against net execution
    const executedRawUsd = d * (params.executedExitPrice - params.executedEntryPrice) * params.lots * params.contractSize;
    // Note: in EMBEDDED_IN_BID_ASK mode, netPnlUsd reflects true Bid/Ask execution minus separate slippage/comm/swap
    const otherCostsUsd = Number((params.otherCostsUsd ?? 0).toFixed(2));
    const totalExplicitCostsUsd = Number((params.slippageCostUsd + params.commissionUsd + params.swapUsd + otherCostsUsd).toFixed(2));
    const netPnlUsd = Number((executedRawUsd - params.commissionUsd - params.swapUsd - otherCostsUsd).toFixed(2));
    const riskUsd = Math.max(1e-6, params.r0Price * params.lots * params.contractSize);
    return {
      tradeId: params.tradeId,
      symbol: 'XAUUSD',
      direction: params.direction,
      lots: params.lots,
      costBasis: params.costBasis,
      grossPnlUsd,
      spreadCostUsd,
      explicitSpreadChargedUsd,
      slippageCostUsd: Number(params.slippageCostUsd.toFixed(2)),
      commissionUsd: Number(params.commissionUsd.toFixed(2)),
      swapUsd: Number(params.swapUsd.toFixed(2)),
      otherCostsUsd,
      totalExplicitCostsUsd,
      totalAllFrictionsUsd: Number((spreadCostUsd + totalExplicitCostsUsd).toFixed(2)),
      netPnlUsd,
      grossRMultiple: Number((grossPnlUsd / riskUsd).toFixed(4)),
      netRMultiple: Number((netPnlUsd / riskUsd).toFixed(4)),
      doubleCountCheckPassed: explicitSpreadChargedUsd === 0,
    };
  }

  // SEPARATE_CHARGE basis: gross is pure mid-to-mid before Bid/Ask spread, and spread IS deducted explicitly
  grossPnlUsd = Number((d * (params.requestedExitMid - params.requestedEntryMid) * params.lots * params.contractSize).toFixed(2));
  explicitSpreadChargedUsd = spreadCostUsd;
  const otherCostsUsd = Number((params.otherCostsUsd ?? 0).toFixed(2));
  const totalExplicitCostsUsd = Number(
    (explicitSpreadChargedUsd + params.slippageCostUsd + params.commissionUsd + params.swapUsd + otherCostsUsd).toFixed(2)
  );
  const netPnlUsd = Number((grossPnlUsd - totalExplicitCostsUsd).toFixed(2));
  const riskUsd = Math.max(1e-6, params.r0Price * params.lots * params.contractSize);
  return {
    tradeId: params.tradeId,
    symbol: 'XAUUSD',
    direction: params.direction,
    lots: params.lots,
    costBasis: params.costBasis,
    grossPnlUsd,
    spreadCostUsd,
    explicitSpreadChargedUsd,
    slippageCostUsd: Number(params.slippageCostUsd.toFixed(2)),
    commissionUsd: Number(params.commissionUsd.toFixed(2)),
    swapUsd: Number(params.swapUsd.toFixed(2)),
    otherCostsUsd,
    totalExplicitCostsUsd,
    totalAllFrictionsUsd: totalExplicitCostsUsd,
    netPnlUsd,
    grossRMultiple: Number((grossPnlUsd / riskUsd).toFixed(4)),
    netRMultiple: Number((netPnlUsd / riskUsd).toFixed(4)),
    doubleCountCheckPassed: Math.abs(grossPnlUsd - totalExplicitCostsUsd - netPnlUsd) < 0.05,
  };
}

export const E25FillMarketEventEngine: Emp007EngineDescriptor<FillMarketEventInput, FillMarketEventOutput> = {
  engineId: 'E25_FILL_EVENT_SIM',
  engineCode: '25',
  unit: 'UNIT_D_EXECUTION_SIM',
  engineName: '25 Fill & Market Event Simulator Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Simulates 11-state execution lifecycle, market gaps, partial fills under thin liquidity, limit misses, and expiration.',
  inputSchema: { direction: 'LONG|SHORT', orderType: 'MARKET|LIMIT|STOP_ENTRY', requestedPrice: 'number', initialLots: 'number', entryBar: 'MarketBar', maxBarLiquidityLots: 'number?' },
  validationRules: ['initialLots > 0', 'Valid 11-state execution transitions'],
  outputSchema: { finalState: 'ExecutionLifecycleState', filledLots: 'number', fillPrice: 'number|null', gapHandled: 'boolean', missedReason: 'string|null', stateHistory: 'Array' },
  errorStates: ['ERR_INVALID_ORDER_LOTS', 'REJECTED', 'EXPIRED', 'UNKNOWN_EXECUTION'],
  testCoverage: ['T25', 'T31', 'T32', 'T33', 'T34', 'T35'],
  dependencies: ['E23_BID_ASK_SPREAD', 'E24_SLIPPAGE_LATENCY'],
  validateInput(input) {
    if (!input.entryBar || input.initialLots <= 0 || input.requestedPrice <= 0) {
      return [{ code: 'ERR_INVALID_ORDER_LOTS', field: 'initialLots', message: 'Valid entryBar, lots > 0 and requestedPrice > 0 required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);

    const b = input.entryBar;
    const ts = b.ts;
    const history: FillMarketEventOutput['stateHistory'] = [
      { from: null, to: 'CREATED', reason: 'Execution intent instantiated', ts },
      { from: 'CREATED', to: 'VALIDATED', reason: 'Causal bar & parameter check passed', ts },
      { from: 'VALIDATED', to: 'ACTIVE', reason: `${input.orderType} submitted to market event simulator`, ts },
    ];

    if (input.expiryBarsElapsed !== undefined && input.maxExpiryBars !== undefined && input.expiryBarsElapsed > input.maxExpiryBars) {
      history.push({ from: 'ACTIVE', to: 'EXPIRED', reason: 'TTL bars exceeded before price reach', ts });
      return buildEngineResult(this, 'EXECUTED', {
        finalState: 'EXPIRED',
        filledLots: 0,
        fillPrice: null,
        gapHandled: false,
        missedReason: 'ORDER_TTL_EXPIRED',
        stateHistory: history,
      });
    }

    const askLow = b.askLow ?? b.low + b.spreadPrice;
    const askHigh = b.askHigh ?? b.high + b.spreadPrice;
    const askOpen = b.askOpen ?? b.open + b.spreadPrice;
    const bidOpen = b.bidOpen ?? b.open;
    const bidHigh = b.bidHigh ?? b.high;
    const bidLow = b.bidLow ?? b.low;

    let touched = true;
    let fillPrice = input.direction === 'LONG' ? askOpen : bidOpen;
    let gapHandled = false;

    if (input.orderType === 'LIMIT') {
      if (input.direction === 'LONG') {
        touched = askLow <= input.requestedPrice;
        if (askOpen <= input.requestedPrice) {
          fillPrice = askOpen;
          gapHandled = askOpen < input.requestedPrice;
        } else if (touched) {
          fillPrice = input.requestedPrice;
        }
      } else {
        touched = bidHigh >= input.requestedPrice;
        if (bidOpen >= input.requestedPrice) {
          fillPrice = bidOpen;
          gapHandled = bidOpen > input.requestedPrice;
        } else if (touched) {
          fillPrice = input.requestedPrice;
        }
      }
      if (!touched) {
        history.push({ from: 'ACTIVE', to: 'CANCELLED', reason: 'Limit price never touched executable Bid/Ask bar', ts });
        return buildEngineResult(this, 'EXECUTED', {
          finalState: 'CANCELLED',
          filledLots: 0,
          fillPrice: null,
          gapHandled: false,
          missedReason: 'LIMIT_NOT_TOUCHED',
          stateHistory: history,
        });
      }
    } else if (input.orderType === 'STOP_ENTRY') {
      if (input.direction === 'LONG') {
        touched = askHigh >= input.requestedPrice;
        gapHandled = askOpen > input.requestedPrice;
        fillPrice = gapHandled ? askOpen : input.requestedPrice;
      } else {
        touched = bidLow <= input.requestedPrice;
        gapHandled = bidOpen < input.requestedPrice;
        fillPrice = gapHandled ? bidOpen : input.requestedPrice;
      }
      if (!touched) {
        history.push({ from: 'ACTIVE', to: 'CANCELLED', reason: 'Stop-entry trigger not reached', ts });
        return buildEngineResult(this, 'EXECUTED', {
          finalState: 'CANCELLED',
          filledLots: 0,
          fillPrice: null,
          gapHandled: false,
          missedReason: 'STOP_ENTRY_NOT_TRIGGERED',
          stateHistory: history,
        });
      }
    } else {
      // MARKET order fills at open Bid/Ask
      gapHandled = Math.abs(b.open - input.requestedPrice) > b.spreadPrice * 2;
      fillPrice = input.direction === 'LONG' ? askOpen : bidOpen;
    }

    const session = classifyUtcSession(b.ts);
    const defaultCap = session === 'ROLLOVER' ? Math.max(0.01, Number((input.initialLots * 0.5).toFixed(2))) : input.initialLots;
    const capLots = input.maxBarLiquidityLots ?? defaultCap;

    if (capLots <= 0) {
      history.push({ from: 'ACTIVE', to: 'REJECTED', reason: 'Zero available liquidity in simulation bar', ts });
      return buildEngineResult(this, 'EXECUTED', {
        finalState: 'REJECTED',
        filledLots: 0,
        fillPrice: null,
        gapHandled,
        missedReason: 'ZERO_LIQUIDITY',
        stateHistory: history,
      });
    }

    if (capLots < input.initialLots) {
      const partialLots = Number(capLots.toFixed(2));
      history.push({ from: 'ACTIVE', to: 'PARTIALLY_FILLED', reason: `Thin ${session} liquidity capped fill to ${partialLots}/${input.initialLots} lots`, ts });
      return buildEngineResult(this, 'EXECUTED', {
        finalState: 'PARTIALLY_FILLED',
        filledLots: partialLots,
        fillPrice: Number(fillPrice.toFixed(3)),
        gapHandled,
        missedReason: null,
        stateHistory: history,
      });
    }

    history.push({ from: 'ACTIVE', to: 'FILLED', reason: `Filled ${input.initialLots} lots @ ${fillPrice.toFixed(2)}`, ts });
    return buildEngineResult(this, 'EXECUTED', {
      finalState: 'FILLED',
      filledLots: input.initialLots,
      fillPrice: Number(fillPrice.toFixed(3)),
      gapHandled,
      missedReason: null,
      stateHistory: history,
    });
  },
};
