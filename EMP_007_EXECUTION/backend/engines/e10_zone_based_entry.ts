import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, findCausalSwings } from './engineHelpers.ts';

export interface ZoneBasedEntryInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
  zoneBufferPrice?: number;
}

export interface ZoneBasedEntryOutput {
  zoneTouched: boolean;
  zoneLower: number;
  zoneUpper: number;
  rejectionConfirmed: boolean;
}

export const E10ZoneBasedEntryEngine: Emp007EngineDescriptor<ZoneBasedEntryInput, ZoneBasedEntryOutput> = {
  engineId: 'E10_ZONE_ENTRY',
  engineCode: '10',
  unit: 'UNIT_A_ENTRY',
  engineName: '10 Zone-Based Entry Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Identifies causal Supply/Demand zone boundaries and validates touch + directional rejection.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT', zoneBufferPrice: 'number?' },
  validationRules: ['barIndex >= 12'],
  outputSchema: { zoneTouched: 'boolean', zoneLower: 'number', zoneUpper: 'number', rejectionConfirmed: 'boolean' },
  errorStates: ['ERR_ZONE_INSUFFICIENT_BARS'],
  testCoverage: ['T10'],
  dependencies: ['MarketBar', 'EMP-003_ZONE_CONTRACT'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 12 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_ZONE_INSUFFICIENT_BARS', field: 'barIndex', message: 'Require >= 12 bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const bar = input.bars[input.barIndex];
    const prior = findCausalSwings(input.bars, input.barIndex - 1, 20, 2);
    const buf = input.zoneBufferPrice ?? 1.8;
    if (input.direction === 'LONG') {
      const zoneLower = Number(prior.swingLow.toFixed(2));
      const zoneUpper = Number((prior.swingLow + buf).toFixed(2));
      const touched = bar.low <= zoneUpper && bar.high >= zoneLower;
      return buildEngineResult(this, 'EXECUTED', {
        zoneTouched: touched,
        zoneLower,
        zoneUpper,
        rejectionConfirmed: touched && bar.close > zoneLower && bar.close >= bar.open,
      });
    }
    const zoneUpper = Number(prior.swingHigh.toFixed(2));
    const zoneLower = Number((prior.swingHigh - buf).toFixed(2));
    const touched = bar.high >= zoneLower && bar.low <= zoneUpper;
    return buildEngineResult(this, 'EXECUTED', {
      zoneTouched: touched,
      zoneLower,
      zoneUpper,
      rejectionConfirmed: touched && bar.close < zoneUpper && bar.close <= bar.open,
    });
  },
};
