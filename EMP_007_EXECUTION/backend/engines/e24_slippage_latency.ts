import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface SlippageLatencyInput {
  quotedPrice: number;
  direction: TradeDirection;
  action: 'ENTRY' | 'EXIT';
  baseSlippagePrice: number;
  volatilityMultiplier: number;
  gapSlippagePrice?: number;
  latencyBars: number;
  lots: number;
  contractSize: number;
}

export interface SlippageLatencyOutput {
  adjustedPrice: number;
  appliedSlippagePrice: number;
  slippageCostUsd: number;
  latencyBars: number;
  adverseSign: number;
}

export const E24SlippageLatencyEngine: Emp007EngineDescriptor<SlippageLatencyInput, SlippageLatencyOutput> = {
  engineId: 'E24_SLIPPAGE_LATENCY',
  engineCode: '24',
  unit: 'UNIT_D_EXECUTION_SIM',
  engineName: '24 Slippage & Latency Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Models deterministic adverse slippage across latency bars, volatility expansion, and gap execution.',
  inputSchema: { quotedPrice: 'number', direction: 'LONG|SHORT', action: 'ENTRY|EXIT', baseSlippagePrice: 'number', volatilityMultiplier: 'number', latencyBars: 'number', lots: 'number', contractSize: 'number' },
  validationRules: ['quotedPrice > 0', 'baseSlippagePrice >= 0', 'latencyBars >= 0'],
  outputSchema: { adjustedPrice: 'number', appliedSlippagePrice: 'number', slippageCostUsd: 'number', latencyBars: 'number', adverseSign: 'number' },
  errorStates: ['ERR_INVALID_SLIPPAGE_PARAM'],
  testCoverage: ['T24', 'T31'],
  dependencies: ['E23_BID_ASK_SPREAD'],
  validateInput(input) {
    if (input.quotedPrice <= 0 || input.baseSlippagePrice < 0 || input.latencyBars < 0 || input.lots <= 0 || input.contractSize <= 0) {
      return [{ code: 'ERR_INVALID_SLIPPAGE_PARAM', field: 'baseSlippagePrice', message: 'Invalid slippage or latency parameter.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    // Entry adverse: LONG pushes UP (+1), SHORT pushes DOWN (-1)
    // Exit adverse: LONG pushes DOWN (-1), SHORT pushes UP (+1)
    const adverseSign = input.action === 'ENTRY' ? d : -d;
    const latencyFactor = 1 + input.latencyBars * 0.25;
    const volFactor = Math.max(0.5, input.volatilityMultiplier);
    const appliedSlippagePrice = Number(
      (input.baseSlippagePrice * volFactor * latencyFactor + (input.gapSlippagePrice ?? 0)).toFixed(4)
    );
    const adjustedPrice = Number((input.quotedPrice + adverseSign * appliedSlippagePrice).toFixed(3));
    const slippageCostUsd = Number((appliedSlippagePrice * input.lots * input.contractSize).toFixed(2));
    return buildEngineResult(this, 'EXECUTED', {
      adjustedPrice,
      appliedSlippagePrice,
      slippageCostUsd,
      latencyBars: input.latencyBars,
      adverseSign,
    });
  },
};
