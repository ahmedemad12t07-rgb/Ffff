import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface TrailingStopInput {
  direction: TradeDirection;
  entryPrice: number;
  currentStopPrice: number;
  favorablePrice: number;
  r0: number;
  triggerAtR: number;
  trailDistancePrice: number;
}

export interface TrailingStopOutput {
  updatedStopPrice: number;
  moved: boolean;
  monotonicProtected: boolean;
}

export const E17TrailingStopEngine: Emp007EngineDescriptor<TrailingStopInput, TrailingStopOutput> = {
  engineId: 'E17_TRAILING_STOP',
  engineCode: '17',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '17 Trailing Stop Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Updates trailing Stop-Loss monotonically once profit threshold is reached; strictly refuses widening initial risk.',
  inputSchema: { direction: 'LONG|SHORT', entryPrice: 'number', currentStopPrice: 'number', favorablePrice: 'number', r0: 'number', triggerAtR: 'number', trailDistancePrice: 'number' },
  validationRules: ['r0 > 0', 'trailDistancePrice > 0', 'Monotonic protection: LONG SL never decreases, SHORT SL never increases'],
  outputSchema: { updatedStopPrice: 'number', moved: 'boolean', monotonicProtected: 'boolean' },
  errorStates: ['ERR_INVALID_TRAIL_PARAM'],
  testCoverage: ['T17'],
  dependencies: ['TradeDirection'],
  validateInput(input) {
    if (input.r0 <= 0 || input.trailDistancePrice <= 0) {
      return [{ code: 'ERR_INVALID_TRAIL_PARAM', field: 'trailDistancePrice', message: 'r0 and trailDistancePrice must be > 0.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const favR = (d * (input.favorablePrice - input.entryPrice)) / input.r0;
    if (favR < input.triggerAtR) {
      return buildEngineResult(this, 'EXECUTED', {
        updatedStopPrice: input.currentStopPrice,
        moved: false,
        monotonicProtected: true,
      });
    }
    const candidate = Number((input.favorablePrice - d * input.trailDistancePrice).toFixed(2));
    // Monotonic lock: never widen risk beyond currentStopPrice
    const improved = input.direction === 'LONG' ? candidate > input.currentStopPrice : candidate < input.currentStopPrice;
    const updatedStopPrice = improved ? candidate : input.currentStopPrice;
    return buildEngineResult(this, 'EXECUTED', {
      updatedStopPrice,
      moved: improved,
      monotonicProtected: true,
    });
  },
};
