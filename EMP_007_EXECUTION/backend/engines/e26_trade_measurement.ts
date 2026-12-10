import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MaeMfeMetrics, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface TradeMeasurementInput {
  tradeId: string;
  direction: TradeDirection;
  executedEntryPrice: number;
  executedExitPrice: number;
  r0: number;
  lots: number;
  contractSize: number;
  barsInTrade: MarketBar[];
  intrabarAmbiguous: boolean;
  partialExitRealizedPrice?: number | null;
  partialExitLots?: number;
  windowBarsLimit?: number;
}

export const E26TradeMeasurementEngine: Emp007EngineDescriptor<TradeMeasurementInput, MaeMfeMetrics> = {
  engineId: 'E26_TRADE_MEASUREMENT',
  engineCode: '26',
  unit: 'UNIT_E_MEASUREMENT_STATS',
  engineName: '26 Trade Measurement (MAE/MFE) Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Computes Price MAE/MFE, Executable Bid/Ask MAE/MFE, and Money MAE/MFE with partial-exit & OHLC-path honesty.',
  inputSchema: { tradeId: 'string', direction: 'LONG|SHORT', executedEntryPrice: 'number', executedExitPrice: 'number', r0: 'number', lots: 'number', contractSize: 'number', barsInTrade: 'MarketBar[]', intrabarAmbiguous: 'boolean' },
  validationRules: ['r0 > 0', 'barsInTrade.length >= 1', 'Never claims tick-level ordering inside OHLC bars'],
  outputSchema: { priceMae: 'number', priceMfe: 'number', executableBidAskMae: 'number', executableBidAskMfe: 'number', moneyMaeUsd: 'number', moneyMfeUsd: 'number', maeRMultiple: 'number', mfeRMultiple: 'number', exitEfficiencyPct: 'number|null' },
  errorStates: ['ERR_INVALID_MAE_MFE_INPUT'],
  testCoverage: ['T27'],
  dependencies: ['MarketBar', 'InstrumentSpecification'],
  validateInput(input) {
    if (!input.tradeId || input.r0 <= 0 || !Array.isArray(input.barsInTrade) || input.barsInTrade.length === 0) {
      return [{ code: 'ERR_INVALID_MAE_MFE_INPUT', field: 'barsInTrade', message: 'Require valid tradeId, r0>0, and >=1 bar in trade.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const windowBars =
      input.windowBarsLimit && input.windowBarsLimit > 0
        ? input.barsInTrade.slice(0, input.windowBarsLimit)
        : input.barsInTrade;

    let worstRaw = 0;
    let bestRaw = 0;
    let worstExec = 0;
    let bestExec = 0;

    for (const b of windowBars) {
      const bidL = b.bidLow ?? b.low;
      const bidH = b.bidHigh ?? b.high;
      const askL = b.askLow ?? b.low + b.spreadPrice;
      const askH = b.askHigh ?? b.high + b.spreadPrice;

      if (input.direction === 'LONG') {
        worstRaw = Math.max(worstRaw, input.executedEntryPrice - b.low);
        bestRaw = Math.max(bestRaw, b.high - input.executedEntryPrice);
        // LONG exits at BID
        worstExec = Math.max(worstExec, input.executedEntryPrice - bidL);
        bestExec = Math.max(bestExec, bidH - input.executedEntryPrice);
      } else {
        worstRaw = Math.max(worstRaw, b.high - input.executedEntryPrice);
        bestRaw = Math.max(bestRaw, input.executedEntryPrice - b.low);
        // SHORT exits at ASK
        worstExec = Math.max(worstExec, askH - input.executedEntryPrice);
        bestExec = Math.max(bestExec, input.executedEntryPrice - askL);
      }
    }

    const partialLots = input.partialExitLots ?? 0;
    const effectiveExit =
      partialLots > 0 && input.partialExitRealizedPrice
        ? ((input.partialExitRealizedPrice * partialLots + input.executedExitPrice * Math.max(0, input.lots - partialLots)) /
            Math.max(1e-6, input.lots))
        : input.executedExitPrice;

    const realizedMove = d * (effectiveExit - input.executedEntryPrice);
    const exitEfficiencyPct = bestExec > 0 ? Number(Math.max(-200, Math.min(100, (realizedMove / bestExec) * 100)).toFixed(2)) : null;
    const edgeRatio = worstExec > 0 ? Number((bestExec / worstExec).toFixed(4)) : null;

    const moneyScale = input.lots * input.contractSize;
    const out: MaeMfeMetrics = {
      tradeId: input.tradeId,
      measurementWindow: input.windowBarsLimit ? 'FIRST_N_BARS' : 'FULL_TRADE',
      priceMae: Number(worstRaw.toFixed(3)),
      priceMfe: Number(bestRaw.toFixed(3)),
      executableBidAskMae: Number(worstExec.toFixed(3)),
      executableBidAskMfe: Number(bestExec.toFixed(3)),
      moneyMaeUsd: Number((worstExec * moneyScale).toFixed(2)),
      moneyMfeUsd: Number((bestExec * moneyScale).toFixed(2)),
      maeRMultiple: Number((worstExec / input.r0).toFixed(4)),
      mfeRMultiple: Number((bestExec / input.r0).toFixed(4)),
      exitEfficiencyPct,
      edgeRatio,
      intrabarAmbiguityFlag: input.intrabarAmbiguous,
      limitations: [
        'Measured from OHLC bar extremes; sub-bar tick sequence inside a single candle cannot be proven without tick data.',
      ],
    };
    return buildEngineResult(this, 'EXECUTED', out);
  },
};
