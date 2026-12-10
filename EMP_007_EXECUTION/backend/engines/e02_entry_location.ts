import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, findCausalSwings } from './engineHelpers.ts';

export interface EntryLocationInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
  lookback?: number;
}

export interface EntryLocationOutput {
  locationBand: 'DISCOUNT' | 'EQUILIBRIUM' | 'PREMIUM';
  rangePositionPct: number;
  distanceToSwingLow: number;
  distanceToSwingHigh: number;
  locationScore: number;
  isOptimalLocation: boolean;
}

export const E02EntryLocationEngine: Emp007EngineDescriptor<EntryLocationInput, EntryLocationOutput> = {
  engineId: 'E02_ENTRY_LOCATION',
  engineCode: '02',
  unit: 'UNIT_A_ENTRY',
  engineName: '02 Entry Location Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Evaluates price entry position inside the causal swing dealing range (Discount/Equilibrium/Premium).',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT', lookback: 'number?' },
  validationRules: ['barIndex >= 10 and < bars.length'],
  outputSchema: { locationBand: 'DISCOUNT|EQUILIBRIUM|PREMIUM', rangePositionPct: 'number', distanceToSwingLow: 'number', distanceToSwingHigh: 'number', locationScore: 'number', isOptimalLocation: 'boolean' },
  errorStates: ['ERR_INSUFFICIENT_LOOKBACK', 'ERR_ZERO_DEALING_RANGE'],
  testCoverage: ['T02'],
  dependencies: ['MarketBar', 'findCausalSwings'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 10 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_INSUFFICIENT_LOOKBACK', field: 'barIndex', message: 'Require >= 10 closed bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const bar = input.bars[input.barIndex];
    const swings = findCausalSwings(input.bars, input.barIndex, input.lookback ?? 24, 2);
    const span = swings.swingHigh - swings.swingLow;
    if (span <= 0) {
      return buildEngineResult(this, 'REJECTED', null, [{ code: 'ERR_ZERO_DEALING_RANGE', field: 'bars', message: 'Flat range.', severity: 'ERROR' }]);
    }
    const pos = Math.max(0, Math.min(100, ((bar.close - swings.swingLow) / span) * 100));
    const locationBand: EntryLocationOutput['locationBand'] = pos <= 40 ? 'DISCOUNT' : pos >= 60 ? 'PREMIUM' : 'EQUILIBRIUM';
    const isOptimalLocation = input.direction === 'LONG' ? pos <= 58 : pos >= 42;
    const rawScore = input.direction === 'LONG' ? 100 - pos : pos;
    return buildEngineResult(this, 'EXECUTED', {
      locationBand,
      rangePositionPct: Number(pos.toFixed(2)),
      distanceToSwingLow: Number((bar.close - swings.swingLow).toFixed(2)),
      distanceToSwingHigh: Number((swings.swingHigh - bar.close).toFixed(2)),
      locationScore: Number(Math.max(0, Math.min(100, rawScore)).toFixed(2)),
      isOptimalLocation,
    });
  },
};
