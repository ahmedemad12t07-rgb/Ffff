import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, findCausalSwings } from './engineHelpers.ts';

export interface StructureEntryInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
}

export interface StructureEntryOutput {
  structureSignal: 'BOS_CONFIRMED' | 'CHOCH_RECLAIM' | 'NONE';
  referencePivotPrice: number;
  breakMagnitudePrice: number;
}

export const E07StructureEntryEngine: Emp007EngineDescriptor<StructureEntryInput, StructureEntryOutput> = {
  engineId: 'E07_STRUCTURE_ENTRY',
  engineCode: '07',
  unit: 'UNIT_A_ENTRY',
  engineName: '07 Structure Entry Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Detects causal Break of Structure (BOS) or Change of Character (CHoCH) reclaims for entry timing.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT' },
  validationRules: ['barIndex >= 12'],
  outputSchema: { structureSignal: 'string', referencePivotPrice: 'number', breakMagnitudePrice: 'number' },
  errorStates: ['ERR_STRUCTURE_INSUFFICIENT_BARS'],
  testCoverage: ['T07'],
  dependencies: ['MarketBar', 'findCausalSwings'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 12 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_STRUCTURE_INSUFFICIENT_BARS', field: 'barIndex', message: 'Require >= 12 bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const bar = input.bars[input.barIndex];
    const priorSwings = findCausalSwings(input.bars, input.barIndex - 1, 20, 2);
    if (input.direction === 'LONG') {
      const mag = Number((bar.close - priorSwings.swingHigh).toFixed(2));
      const choch = bar.low <= priorSwings.swingLow && bar.close > bar.open;
      return buildEngineResult(this, 'EXECUTED', {
        structureSignal: mag > 0 ? 'BOS_CONFIRMED' : choch ? 'CHOCH_RECLAIM' : 'NONE',
        referencePivotPrice: priorSwings.swingHigh,
        breakMagnitudePrice: mag,
      });
    }
    const mag = Number((priorSwings.swingLow - bar.close).toFixed(2));
    const choch = bar.high >= priorSwings.swingHigh && bar.close < bar.open;
    return buildEngineResult(this, 'EXECUTED', {
      structureSignal: mag > 0 ? 'BOS_CONFIRMED' : choch ? 'CHOCH_RECLAIM' : 'NONE',
      referencePivotPrice: priorSwings.swingLow,
      breakMagnitudePrice: mag,
    });
  },
};
