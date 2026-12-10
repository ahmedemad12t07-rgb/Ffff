import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, MarketBar, TradeDirection } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface MtfEntryInput {
  m15Bar: MarketBar;
  h1Bars: MarketBar[];
  h4Bars: MarketBar[];
  direction: TradeDirection;
}

export interface MtfEntryOutput {
  aligned: boolean;
  h1Bias: 'BULLISH' | 'BEARISH' | 'UNAVAILABLE';
  h4Bias: 'BULLISH' | 'BEARISH' | 'UNAVAILABLE';
  latestClosedH1Ts: number | null;
  latestClosedH4Ts: number | null;
  futureBarsExcludedCount: number;
}

export const E06MultiTimeframeEntryEngine: Emp007EngineDescriptor<MtfEntryInput, MtfEntryOutput> = {
  engineId: 'E06_MTF_ENTRY',
  engineCode: '06',
  unit: 'UNIT_A_ENTRY',
  engineName: '06 Multi-Timeframe Entry Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Causal H4/H1 alignment engine excluding any unclosed or future higher-timeframe candles.',
  inputSchema: { m15Bar: 'MarketBar', h1Bars: 'MarketBar[]', h4Bars: 'MarketBar[]', direction: 'LONG|SHORT' },
  validationRules: ['Filter strictly to htfBar.ts <= m15Bar.ts && htfBar.isClosed === true'],
  outputSchema: { aligned: 'boolean', h1Bias: 'string', h4Bias: 'string', latestClosedH1Ts: 'number|null', latestClosedH4Ts: 'number|null', futureBarsExcludedCount: 'number' },
  errorStates: ['ERR_MTF_MISSING_INPUT'],
  testCoverage: ['T06'],
  dependencies: ['MarketBar'],
  validateInput(input) {
    if (!input.m15Bar || !Array.isArray(input.h1Bars) || !Array.isArray(input.h4Bars)) {
      return [{ code: 'ERR_MTF_MISSING_INPUT', field: 'm15Bar', message: 'M15 bar and H1/H4 arrays required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const tEval = input.m15Bar.ts;
    const validH1 = input.h1Bars.filter((b) => b.ts <= tEval && b.isClosed);
    const validH4 = input.h4Bars.filter((b) => b.ts <= tEval && b.isClosed);
    const excluded = input.h1Bars.length - validH1.length + (input.h4Bars.length - validH4.length);

    const calcBias = (arr: MarketBar[]): 'BULLISH' | 'BEARISH' | 'UNAVAILABLE' => {
      if (arr.length < 3) return 'UNAVAILABLE';
      const last = arr[arr.length - 1];
      const prev = arr[arr.length - 3];
      return last.close >= prev.close ? 'BULLISH' : 'BEARISH';
    };

    const h1Bias = calcBias(validH1);
    const h4Bias = calcBias(validH4);
    const target = input.direction === 'LONG' ? 'BULLISH' : 'BEARISH';
    const aligned = h1Bias === target && (h4Bias === target || h4Bias === 'UNAVAILABLE');
    return buildEngineResult(this, 'EXECUTED', {
      aligned,
      h1Bias,
      h4Bias,
      latestClosedH1Ts: validH1[validH1.length - 1]?.ts ?? null,
      latestClosedH4Ts: validH4[validH4.length - 1]?.ts ?? null,
      futureBarsExcludedCount: excluded,
    });
  },
};
