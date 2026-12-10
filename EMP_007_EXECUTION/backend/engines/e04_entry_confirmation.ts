import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, computeCausalAtr } from './engineHelpers.ts';

export interface EntryConfirmationInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
  minConfirmations?: number;
}

export interface EntryConfirmationOutput {
  confirmed: boolean;
  confirmationsCount: number;
  requiredCount: number;
  factors: Array<{ name: string; passed: boolean; value: number }>;
}

export const E04EntryConfirmationEngine: Emp007EngineDescriptor<EntryConfirmationInput, EntryConfirmationOutput> = {
  engineId: 'E04_ENTRY_CONFIRMATION',
  engineCode: '04',
  unit: 'UNIT_A_ENTRY',
  engineName: '04 Entry Confirmation Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Validates multi-factor causal candle close, volume impulse, and volatility follow-through before entry.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT', minConfirmations: 'number?' },
  validationRules: ['barIndex >= 14 and < bars.length'],
  outputSchema: { confirmed: 'boolean', confirmationsCount: 'number', requiredCount: 'number', factors: 'Array' },
  errorStates: ['ERR_INVALID_CONFIRMATION_THRESHOLD'],
  testCoverage: ['T04'],
  dependencies: ['MarketBar', 'computeCausalAtr'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 14 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_INVALID_CONFIRMATION_THRESHOLD', field: 'barIndex', message: 'Require >= 14 causal bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const b = input.bars[input.barIndex];
    const prev = input.bars[input.barIndex - 1];
    const atr = computeCausalAtr(input.bars, input.barIndex, 14) ?? 1.5;
    const isBull = input.direction === 'LONG';
    const closeDirOk = isBull ? b.close > b.open && b.close > prev.close : b.close < b.open && b.close < prev.close;
    const rangeAtrRatio = (b.high - b.low) / Math.max(0.1, atr);
    const expansionOk = rangeAtrRatio >= 0.7 && rangeAtrRatio <= 2.6;
    const avgVol = input.bars.slice(input.barIndex - 10, input.barIndex).reduce((s, x) => s + x.volume, 0) / 10;
    const volOk = avgVol === 0 ? true : b.volume >= avgVol * 0.85;
    const factors = [
      { name: 'CLOSE_DIRECTION', passed: closeDirOk, value: Number((b.close - b.open).toFixed(2)) },
      { name: 'ATR_EXPANSION_RANGE', passed: expansionOk, value: Number(rangeAtrRatio.toFixed(2)) },
      { name: 'VOLUME_PARTICIPATION', passed: volOk, value: Number((avgVol > 0 ? b.volume / avgVol : 1).toFixed(2)) },
    ];
    const count = factors.filter((f) => f.passed).length;
    const req = input.minConfirmations ?? 2;
    return buildEngineResult(this, 'EXECUTED', {
      confirmed: count >= req,
      confirmationsCount: count,
      requiredCount: req,
      factors,
    });
  },
};
