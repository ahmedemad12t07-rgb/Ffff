import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface PartialExitInput {
  entryPrice: number;
  currentPrice: number;
  r0: number;
  direction: TradeDirection;
  openLots: number;
  triggerAtR: number;
  closeFraction: number;
}

export interface PartialExitOutput {
  shouldTrigger: boolean;
  currentR: number;
  closedLots: number;
  remainingLots: number;
}

export const E16PartialExitEngine: Emp007EngineDescriptor<PartialExitInput, PartialExitOutput> = {
  engineId: 'E16_PARTIAL_EXIT',
  engineCode: '16',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '16 Partial Exit Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Executes controlled partial position scaling at specified R-multiple and tracks exact remaining lots.',
  inputSchema: { entryPrice: 'number', currentPrice: 'number', r0: 'number', direction: 'LONG|SHORT', openLots: 'number', triggerAtR: 'number', closeFraction: 'number' },
  validationRules: ['r0 > 0', 'openLots > 0', '0 < closeFraction < 1'],
  outputSchema: { shouldTrigger: 'boolean', currentR: 'number', closedLots: 'number', remainingLots: 'number' },
  errorStates: ['ERR_INVALID_PARTIAL_FRACTION'],
  testCoverage: ['T16'],
  dependencies: ['TradeDirection'],
  validateInput(input) {
    if (input.r0 <= 0 || input.openLots <= 0 || input.closeFraction <= 0 || input.closeFraction >= 1) {
      return [{ code: 'ERR_INVALID_PARTIAL_FRACTION', field: 'closeFraction', message: 'Require r0>0, openLots>0, 0<closeFraction<1.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const currentR = Number(((d * (input.currentPrice - input.entryPrice)) / input.r0).toFixed(4));
    if (currentR >= input.triggerAtR) {
      const closedLots = Number(Math.max(0.01, input.openLots * input.closeFraction).toFixed(2));
      const remainingLots = Number(Math.max(0, input.openLots - closedLots).toFixed(2));
      return buildEngineResult(this, 'EXECUTED', { shouldTrigger: true, currentR, closedLots, remainingLots });
    }
    return buildEngineResult(this, 'EXECUTED', { shouldTrigger: false, currentR, closedLots: 0, remainingLots: input.openLots });
  },
};
