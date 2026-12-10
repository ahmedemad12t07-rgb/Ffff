import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface PriceActionEntryInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
}

export interface PriceActionEntryOutput {
  pattern: 'REJECTION_PIN' | 'ENGULFING' | 'MOMENTUM_CLOSE' | 'NONE';
  wickRatioPct: number;
  bodyRatioPct: number;
  pass: boolean;
}

export const E08PriceActionEntryEngine: Emp007EngineDescriptor<PriceActionEntryInput, PriceActionEntryOutput> = {
  engineId: 'E08_PRICE_ACTION_ENTRY',
  engineCode: '08',
  unit: 'UNIT_A_ENTRY',
  engineName: '08 Price Action Entry Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Identifies directional rejection wicks, engulfing candles, and clean momentum closes on XAUUSD.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT' },
  validationRules: ['barIndex >= 1'],
  outputSchema: { pattern: 'string', wickRatioPct: 'number', bodyRatioPct: 'number', pass: 'boolean' },
  errorStates: ['ERR_PA_INSUFFICIENT_BARS'],
  testCoverage: ['T08'],
  dependencies: ['MarketBar'],
  validateInput(input) {
    if (!Array.isArray(input.bars) || input.barIndex < 1 || input.barIndex >= input.bars.length) {
      return [{ code: 'ERR_PA_INSUFFICIENT_BARS', field: 'barIndex', message: 'Require >= 2 bars.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const cur = input.bars[input.barIndex];
    const prev = input.bars[input.barIndex - 1];
    const range = Math.max(0.01, cur.high - cur.low);
    const body = Math.abs(cur.close - cur.open);
    const lowerWick = Math.min(cur.open, cur.close) - cur.low;
    const upperWick = cur.high - Math.max(cur.open, cur.close);
    const relevantWick = input.direction === 'LONG' ? lowerWick : upperWick;
    const wickRatioPct = Number(((relevantWick / range) * 100).toFixed(2));
    const bodyRatioPct = Number(((body / range) * 100).toFixed(2));
    const dirOk = input.direction === 'LONG' ? cur.close > cur.open : cur.close < cur.open;
    const engulfing =
      dirOk &&
      body > Math.abs(prev.close - prev.open) &&
      (input.direction === 'LONG' ? cur.close > prev.high : cur.close < prev.low);

    let pattern: PriceActionEntryOutput['pattern'] = 'NONE';
    if (engulfing) pattern = 'ENGULFING';
    else if (wickRatioPct >= 42 && dirOk) pattern = 'REJECTION_PIN';
    else if (bodyRatioPct >= 55 && dirOk) pattern = 'MOMENTUM_CLOSE';

    return buildEngineResult(this, 'EXECUTED', {
      pattern,
      wickRatioPct,
      bodyRatioPct,
      pass: pattern !== 'NONE',
    });
  },
};
