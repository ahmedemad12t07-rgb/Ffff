import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, findCausalSwings } from './engineHelpers.ts';

export interface LiquidityEntryInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
}

export interface LiquidityEntryOutput {
  sweepDetected: boolean;
  reclaimed: boolean;
  sweptLevelPrice: number;
  sweepDepthPrice: number;
}

export const E09LiquidityEntryEngine: Emp007EngineDescriptor<LiquidityEntryInput, LiquidityEntryOutput> = {
  engineId: 'E09_LIQUIDITY_ENTRY',
  engineCode: '09',
  unit: 'UNIT_A_ENTRY',
  engineName: '09 Liquidity Entry Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Consumes causal liquidity sweep-and-reclaim price behavior for entry confirmation without consuming future bars.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT' },
  validationRules: ['barIndex >= 12'],
  outputSchema: { sweepDetected: 'boolean', reclaimed: 'boolean', sweptLevelPrice: 'number', sweepDepthPrice: 'number' },
  errorStates: ['ERR_LIQ_INSUFFICIENT_BARS'],
  testCoverage: ['T09'],
  dependencies: ['MarketBar', 'EMP-006_CONTRACT'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 12 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_LIQ_INSUFFICIENT_BARS', field: 'barIndex', message: 'Require >= 12 bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const bar = input.bars[input.barIndex];
    const prior = findCausalSwings(input.bars, input.barIndex - 1, 20, 2);
    if (input.direction === 'LONG') {
      const swept = bar.low < prior.swingLow;
      const reclaimed = swept && bar.close > prior.swingLow;
      return buildEngineResult(this, 'EXECUTED', {
        sweepDetected: swept,
        reclaimed,
        sweptLevelPrice: prior.swingLow,
        sweepDepthPrice: Number(Math.max(0, prior.swingLow - bar.low).toFixed(2)),
      });
    }
    const swept = bar.high > prior.swingHigh;
    const reclaimed = swept && bar.close < prior.swingHigh;
    return buildEngineResult(this, 'EXECUTED', {
      sweepDetected: swept,
      reclaimed,
      sweptLevelPrice: prior.swingHigh,
      sweepDepthPrice: Number(Math.max(0, bar.high - prior.swingHigh).toFixed(2)),
    });
  },
};
