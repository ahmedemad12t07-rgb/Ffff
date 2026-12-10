import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, findCausalSwings, getDirectionSign } from './engineHelpers.ts';

export interface StructuralStopInput {
  bars: MarketBar[];
  barIndex: number;
  entryPrice: number;
  direction: TradeDirection;
  bufferPrice?: number;
  minStopDistancePrice?: number;
}

export interface StructuralStopOutput {
  stopPrice: number;
  r0: number;
  directionSign: 1 | -1;
  anchorSwingPrice: number;
  bufferApplied: number;
}

export const E13StructuralStopEngine: Emp007EngineDescriptor<StructuralStopInput, StructuralStopOutput> = {
  engineId: 'E13_STRUCTURAL_STOP',
  engineCode: '13',
  unit: 'UNIT_B_STOP_TARGET',
  engineName: '13 Structural Stop Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Places Stop-Loss behind causal swing high/low invalidation point plus explicit buffer, enforcing R0 > 0.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', entryPrice: 'number', direction: 'LONG|SHORT', bufferPrice: 'number?' },
  validationRules: ['barIndex >= 10', 'entryPrice > 0', 'R0 > 0'],
  outputSchema: { stopPrice: 'number', r0: 'number', directionSign: '1|-1', anchorSwingPrice: 'number', bufferApplied: 'number' },
  errorStates: ['ERR_INVALID_STRUCTURAL_STOP'],
  testCoverage: ['T13'],
  dependencies: ['MarketBar', 'findCausalSwings'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 10 || input.barIndex >= input.bars.length || input.entryPrice <= 0) {
      return [{ code: 'ERR_INVALID_STRUCTURAL_STOP', field: 'barIndex', message: 'Require >= 10 bars and positive entryPrice.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const swings = findCausalSwings(input.bars, input.barIndex, 20, 2);
    const buf = input.bufferPrice ?? 0.6;
    const minDist = input.minStopDistancePrice ?? 1.5;
    const anchor = input.direction === 'LONG' ? swings.swingLow : swings.swingHigh;
    let stopPrice = Number((anchor - d * buf).toFixed(2));
    let r0 = Number((d * (input.entryPrice - stopPrice)).toFixed(4));
    if (r0 < minDist) {
      stopPrice = Number((input.entryPrice - d * minDist).toFixed(2));
      r0 = Number((d * (input.entryPrice - stopPrice)).toFixed(4));
    }
    return buildEngineResult(this, 'EXECUTED', {
      stopPrice,
      r0,
      directionSign: d,
      anchorSwingPrice: anchor,
      bufferApplied: buf,
    });
  },
};
