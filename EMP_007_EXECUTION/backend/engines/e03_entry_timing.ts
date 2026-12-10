import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, computeCausalAtr } from './engineHelpers.ts';

export interface EntryTimingInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
  timingMode: 'IMMEDIATE' | 'PULLBACK' | 'CONFIRMATION';
  pullbackAtrFactor?: number;
}

export interface EntryTimingOutput {
  timingMode: 'IMMEDIATE' | 'PULLBACK' | 'CONFIRMATION';
  triggerPrice: number;
  delayBars: number;
  limitOffsetPrice: number;
  estimatedFillProbabilityPct: number;
}

export const E03EntryTimingEngine: Emp007EngineDescriptor<EntryTimingInput, EntryTimingOutput> = {
  engineId: 'E03_ENTRY_TIMING',
  engineCode: '03',
  unit: 'UNIT_A_ENTRY',
  engineName: '03 Entry Timing Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Compares immediate market entry vs ATR pullback limit entry vs causal close confirmation.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT', timingMode: 'IMMEDIATE|PULLBACK|CONFIRMATION' },
  validationRules: ['barIndex >= 14 and < bars.length'],
  outputSchema: { timingMode: 'string', triggerPrice: 'number', delayBars: 'number', limitOffsetPrice: 'number', estimatedFillProbabilityPct: 'number' },
  errorStates: ['ERR_ATR_WARMUP_INSUFFICIENT'],
  testCoverage: ['T03'],
  dependencies: ['MarketBar', 'computeCausalAtr'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 14 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_ATR_WARMUP_INSUFFICIENT', field: 'barIndex', message: 'Require >= 14 bars for ATR warmup.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const bar = input.bars[input.barIndex];
    const atr = computeCausalAtr(input.bars, input.barIndex, 14) ?? 1.5;
    const sign = input.direction === 'LONG' ? 1 : -1;
    const pbFactor = input.pullbackAtrFactor ?? 0.35;
    if (input.timingMode === 'IMMEDIATE') {
      return buildEngineResult(this, 'EXECUTED', {
        timingMode: 'IMMEDIATE',
        triggerPrice: bar.close,
        delayBars: 0,
        limitOffsetPrice: 0,
        estimatedFillProbabilityPct: 99,
      });
    }
    if (input.timingMode === 'PULLBACK') {
      const offset = Number((atr * pbFactor).toFixed(2));
      return buildEngineResult(this, 'EXECUTED', {
        timingMode: 'PULLBACK',
        triggerPrice: Number((bar.close - sign * offset).toFixed(2)),
        delayBars: 1,
        limitOffsetPrice: offset,
        estimatedFillProbabilityPct: 68,
      });
    }
    return buildEngineResult(this, 'EXECUTED', {
      timingMode: 'CONFIRMATION',
      triggerPrice: Number((bar.close + sign * 0.15).toFixed(2)),
      delayBars: 1,
      limitOffsetPrice: 0.15,
      estimatedFillProbabilityPct: 84,
    });
  },
};
