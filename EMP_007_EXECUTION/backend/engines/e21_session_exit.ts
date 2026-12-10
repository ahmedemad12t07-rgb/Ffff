import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult, classifyUtcSession } from './engineHelpers.ts';

export interface SessionExitInput {
  barTs: number;
  exitBeforeRollover: boolean;
  rolloverHourUtc?: number;
}

export interface SessionExitOutput {
  session: string;
  shouldExit: boolean;
  reason: string;
}

export const E21SessionExitEngine: Emp007EngineDescriptor<SessionExitInput, SessionExitOutput> = {
  engineId: 'E21_SESSION_EXIT',
  engineCode: '21',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '21 Session Exit Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Protects open simulated trades from low-liquidity Asian/Rollover spread widening windows.',
  inputSchema: { barTs: 'number', exitBeforeRollover: 'boolean', rolloverHourUtc: 'number?' },
  validationRules: ['Valid UTC timestamp ms'],
  outputSchema: { session: 'string', shouldExit: 'boolean', reason: 'string' },
  errorStates: ['ERR_INVALID_TIMESTAMP'],
  testCoverage: ['T21'],
  dependencies: ['InstrumentSpecification'],
  validateInput(input) {
    if (!Number.isFinite(input.barTs) || input.barTs <= 0) {
      return [{ code: 'ERR_INVALID_TIMESTAMP', field: 'barTs', message: 'Valid UTC timestamp ms required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const session = classifyUtcSession(input.barTs);
    const hour = new Date(input.barTs).getUTCHours();
    const rolloverStart = input.rolloverHourUtc ?? 21;
    const shouldExit = input.exitBeforeRollover && hour >= rolloverStart;
    return buildEngineResult(this, 'EXECUTED', {
      session,
      shouldExit,
      reason: shouldExit ? `UTC hour ${hour} entered rollover protection window (>=${rolloverStart}:00 UTC)` : 'Active session',
    });
  },
};
