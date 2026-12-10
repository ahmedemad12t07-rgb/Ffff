import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, computeCausalAtr, getDirectionSign } from './engineHelpers.ts';

export interface VolatilityStopInput {
  bars: MarketBar[];
  barIndex: number;
  entryPrice: number;
  direction: TradeDirection;
  atrMultiplier?: number;
}

export interface VolatilityStopOutput {
  stopPrice: number;
  r0: number;
  atr14: number;
  atrMultiplier: number;
  directionSign: 1 | -1;
}

export const E14VolatilityStopEngine: Emp007EngineDescriptor<VolatilityStopInput, VolatilityStopOutput> = {
  engineId: 'E14_VOLATILITY_STOP',
  engineCode: '14',
  unit: 'UNIT_B_STOP_TARGET',
  engineName: '14 Volatility Stop Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Computes causal k*ATR(14) stop placement with strict R0 > 0 validation.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', entryPrice: 'number', direction: 'LONG|SHORT', atrMultiplier: 'number?' },
  validationRules: ['barIndex >= 14', 'atrMultiplier > 0', 'entryPrice > 0'],
  outputSchema: { stopPrice: 'number', r0: 'number', atr14: 'number', atrMultiplier: 'number', directionSign: '1|-1' },
  errorStates: ['ERR_ATR_STOP_WARMUP'],
  testCoverage: ['T14'],
  dependencies: ['MarketBar', 'computeCausalAtr'],
  validateInput(input) {
    const mult = input.atrMultiplier ?? 1.5;
    if (!Array.isArray(input.bars) || input.barIndex < 14 || input.barIndex >= input.bars.length || input.entryPrice <= 0 || mult <= 0) {
      return [{ code: 'ERR_ATR_STOP_WARMUP', field: 'barIndex', message: 'Require >= 14 bars, valid entryPrice & atrMultiplier > 0.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const atr14 = computeCausalAtr(input.bars, input.barIndex, 14);
    if (atr14 === null || atr14 <= 0) {
      return buildEngineResult(this, 'REJECTED', null, [{ code: 'ERR_ATR_ZERO', field: 'atr14', message: 'ATR must be > 0.', severity: 'ERROR' }]);
    }
    const mult = input.atrMultiplier ?? 1.5;
    const d = getDirectionSign(input.direction);
    const dist = Math.max(0.8, atr14 * mult);
    const stopPrice = Number((input.entryPrice - d * dist).toFixed(2));
    const r0 = Number((d * (input.entryPrice - stopPrice)).toFixed(4));
    return buildEngineResult(this, 'EXECUTED', { stopPrice, r0, atr14, atrMultiplier: mult, directionSign: d });
  },
};
