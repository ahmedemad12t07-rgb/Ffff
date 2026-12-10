import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult, classifyUtcSession } from './engineHelpers.ts';

export interface EntryConditionInput {
  bars: MarketBar[];
  barIndex: number;
  direction: TradeDirection;
  minTrendAlignmentBars?: number;
  maxSpreadPrice?: number;
}

export interface EntryConditionOutput {
  conditionPass: boolean;
  reasons: string[];
  failedChecks: string[];
  session: string;
  causalClose: number;
}

export const E01EntryConditionEngine: Emp007EngineDescriptor<EntryConditionInput, EntryConditionOutput> = {
  engineId: 'E01_ENTRY_CONDITION',
  engineCode: '01',
  unit: 'UNIT_A_ENTRY',
  engineName: '01 Entry Condition Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Decomposes directional setup prerequisites into explicit causal boolean checks and spread gates.',
  inputSchema: { bars: 'MarketBar[]', barIndex: 'number', direction: 'LONG|SHORT', minTrendAlignmentBars: 'number?', maxSpreadPrice: 'number?' },
  validationRules: ['barIndex >= 5 and < bars.length', 'bars[barIndex].isClosed === true', 'spreadPrice >= 0'],
  outputSchema: { conditionPass: 'boolean', reasons: 'string[]', failedChecks: 'string[]', session: 'string', causalClose: 'number' },
  errorStates: ['ERR_INDEX_OUT_OF_RANGE', 'ERR_UNCLOSED_BAR_LOOKAHEAD', 'ERR_SPREAD_LIMIT_EXCEEDED'],
  testCoverage: ['T01', 'T39'],
  dependencies: ['MarketBar', 'InstrumentSpecification'],
  validateInput(input) {
    const issues = [];
    if (!Array.isArray(input.bars) || input.barIndex < 5 || input.barIndex >= input.bars.length) {
      issues.push({ code: 'ERR_INDEX_OUT_OF_RANGE', field: 'barIndex', message: 'Require causal barIndex >= 5.', severity: 'ERROR' as const });
    } else if (!input.bars[input.barIndex].isClosed) {
      issues.push({ code: 'ERR_UNCLOSED_BAR_LOOKAHEAD', field: 'bars[barIndex]', message: 'Unclosed candle prohibited.', severity: 'ERROR' as const });
    }
    return issues;
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const bar = input.bars[input.barIndex];
    const lookback = input.minTrendAlignmentBars ?? 3;
    const maxSpread = input.maxSpreadPrice ?? 0.85;
    const prev = input.bars[input.barIndex - lookback];
    const reasons: string[] = [];
    const failedChecks: string[] = [];
    const slopeOk = input.direction === 'LONG' ? bar.close > prev.close : bar.close < prev.close;
    if (slopeOk) reasons.push(`Causal ${lookback}-bar directional displacement verified`);
    else failedChecks.push(`Insufficient ${lookback}-bar directional alignment`);
    const spreadOk = bar.spreadPrice <= maxSpread;
    if (spreadOk) reasons.push(`Spread ${bar.spreadPrice} <= ${maxSpread}`);
    else failedChecks.push(`Spread ${bar.spreadPrice} > ${maxSpread}`);
    const bodyOk = Math.abs(bar.close - bar.open) >= (bar.high - bar.low) * 0.22;
    if (bodyOk) reasons.push('Impulse body ratio >= 22%');
    else failedChecks.push('Weak/indecisive candle body');
    return buildEngineResult(this, 'EXECUTED', {
      conditionPass: slopeOk && spreadOk && bodyOk,
      reasons,
      failedChecks,
      session: classifyUtcSession(bar.ts),
      causalClose: bar.close,
    });
  },
};
