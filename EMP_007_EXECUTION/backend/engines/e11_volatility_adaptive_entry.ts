import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar } from '../types.ts';
import { buildEngineResult, computeCausalAtr } from './engineHelpers.ts';

export interface VolatilityAdaptiveEntryInput {
  bars: MarketBar[];
  barIndex: number;
  minAtrPrice?: number;
  maxAtrPrice?: number;
}

export interface VolatilityAdaptiveEntryOutput {
  atr14: number;
  volatilityState: 'LOW' | 'NORMAL' | 'HIGH' | 'SHOCK';
  entryAllowed: boolean;
  recommendedPullbackFactor: number;
}

export const E11VolatilityAdaptiveEntryEngine: Emp007EngineDescriptor<VolatilityAdaptiveEntryInput, VolatilityAdaptiveEntryOutput> = {
  engineId: 'E11_VOL_ADAPTIVE_ENTRY',
  engineCode: '11',
  unit: 'UNIT_A_ENTRY',
  engineName: '11 Volatility-Adaptive Entry Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Adapts entry permission and pullback spacing to causal ATR volatility without reacting to spikes.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', minAtrPrice: 'number?', maxAtrPrice: 'number?' },
  validationRules: ['barIndex >= 14'],
  outputSchema: { atr14: 'number', volatilityState: 'LOW|NORMAL|HIGH|SHOCK', entryAllowed: 'boolean', recommendedPullbackFactor: 'number' },
  errorStates: ['ERR_ATR_UNAVAILABLE'],
  testCoverage: ['T11'],
  dependencies: ['MarketBar', 'EMP-004_VOLATILITY_CONTRACT'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 14 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_ATR_UNAVAILABLE', field: 'barIndex', message: 'Require >= 14 bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const atr = computeCausalAtr(input.bars, input.barIndex, 14);
    if (atr === null) {
      return buildEngineResult(this, 'REJECTED', null, [{ code: 'ERR_ATR_UNAVAILABLE', field: 'bars', message: 'ATR null.', severity: 'ERROR' }]);
    }
    const minAtr = input.minAtrPrice ?? 0.5;
    const maxAtr = input.maxAtrPrice ?? 12.0;
    const curRange = input.bars[input.barIndex].high - input.bars[input.barIndex].low;
    let volatilityState: VolatilityAdaptiveEntryOutput['volatilityState'] = 'NORMAL';
    if (curRange > atr * 3.2 || atr > maxAtr) volatilityState = 'SHOCK';
    else if (atr > 5.0) volatilityState = 'HIGH';
    else if (atr < minAtr) volatilityState = 'LOW';
    const entryAllowed = volatilityState === 'NORMAL' || volatilityState === 'HIGH';
    const recommendedPullbackFactor = volatilityState === 'HIGH' ? 0.5 : volatilityState === 'NORMAL' ? 0.35 : 0.25;
    return buildEngineResult(this, 'EXECUTED', {
      atr14: atr,
      volatilityState,
      entryAllowed,
      recommendedPullbackFactor,
    });
  },
};
