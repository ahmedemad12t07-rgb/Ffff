import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface FixedStopInput {
  entryPrice: number;
  direction: TradeDirection;
  stopDistancePrice: number;
}

export interface StopEngineOutput {
  stopPrice: number;
  r0: number; // d * (Entry - Stop)
  directionSign: 1 | -1;
}

export const E12FixedStopEngine: Emp007EngineDescriptor<FixedStopInput, StopEngineOutput> = {
  engineId: 'E12_FIXED_STOP',
  engineCode: '12',
  unit: 'UNIT_B_STOP_TARGET',
  engineName: '12 Fixed Stop Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Computes deterministic fixed-distance stop loss enforcing d=+1 (LONG) / -1 (SHORT) and R0 > 0.',
  inputSchema: { entryPrice: 'number', direction: 'LONG|SHORT', stopDistancePrice: 'number' },
  validationRules: ['entryPrice > 0', 'stopDistancePrice > 0', 'R0 = d*(Entry-Stop) > 0'],
  outputSchema: { stopPrice: 'number', r0: 'number', directionSign: '1|-1' },
  errorStates: ['ERR_INVALID_STOP_DISTANCE'],
  testCoverage: ['T12'],
  dependencies: ['TradeDirection'],
  validateInput(input) {
    if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0 || !Number.isFinite(input.stopDistancePrice) || input.stopDistancePrice <= 0) {
      return [{ code: 'ERR_INVALID_STOP_DISTANCE', field: 'stopDistancePrice', message: 'Entry and stop distance must be strictly positive.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const stopPrice = Number((input.entryPrice - d * input.stopDistancePrice).toFixed(2));
    const r0 = Number((d * (input.entryPrice - stopPrice)).toFixed(4));
    if (r0 <= 0) {
      return buildEngineResult(this, 'REJECTED', null, [{ code: 'ERR_INVALID_STOP_SIDE', field: 'stopPrice', message: 'R0 must be > 0.', severity: 'ERROR' }]);
    }
    return buildEngineResult(this, 'EXECUTED', { stopPrice, r0, directionSign: d });
  },
};
