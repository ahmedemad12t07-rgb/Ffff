import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface TimeBasedExitInput {
  holdBars: number;
  maxHoldBars: number;
  currentR: number;
  stagnantMinProgressR?: number;
}

export interface TimeBasedExitOutput {
  shouldExit: boolean;
  reason: 'MAX_HOLD_EXPIRED' | 'STAGNANT_TIMEOUT' | 'WITHIN_HORIZON';
}

export const E20TimeBasedExitEngine: Emp007EngineDescriptor<TimeBasedExitInput, TimeBasedExitOutput> = {
  engineId: 'E20_TIME_EXIT',
  engineCode: '20',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '20 Time-Based Exit Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Terminates trades that exceed maxHoldBars or show time-decay stagnation.',
  inputSchema: { holdBars: 'number', maxHoldBars: 'number', currentR: 'number', stagnantMinProgressR: 'number?' },
  validationRules: ['holdBars >= 0', 'maxHoldBars >= 1'],
  outputSchema: { shouldExit: 'boolean', reason: 'string' },
  errorStates: ['ERR_INVALID_HOLD_LIMIT'],
  testCoverage: ['T20'],
  dependencies: ['MarketBar'],
  validateInput(input) {
    if (input.holdBars < 0 || input.maxHoldBars < 1) {
      return [{ code: 'ERR_INVALID_HOLD_LIMIT', field: 'maxHoldBars', message: 'maxHoldBars must be >= 1.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    if (input.holdBars >= input.maxHoldBars) {
      return buildEngineResult(this, 'EXECUTED', { shouldExit: true, reason: 'MAX_HOLD_EXPIRED' });
    }
    const minProg = input.stagnantMinProgressR ?? 0.2;
    if (input.holdBars >= Math.floor(input.maxHoldBars * 0.75) && input.currentR < minProg && input.currentR > -0.3) {
      return buildEngineResult(this, 'EXECUTED', { shouldExit: true, reason: 'STAGNANT_TIMEOUT' });
    }
    return buildEngineResult(this, 'EXECUTED', { shouldExit: false, reason: 'WITHIN_HORIZON' });
  },
};
