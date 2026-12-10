import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface TradeManagementRuleInput {
  stopTriggered: boolean;
  targetTriggered: boolean;
  newsExitTriggered: boolean;
  sessionExitTriggered: boolean;
  timeExitTriggered: boolean;
  breakEvenCandidateStop: number | null;
  trailingCandidateStop: number | null;
  currentStop: number;
  direction: 'LONG' | 'SHORT';
}

export interface TradeManagementRuleOutput {
  action: 'CLOSE_STOP' | 'CLOSE_TARGET' | 'CLOSE_NEWS' | 'CLOSE_SESSION' | 'CLOSE_TIME' | 'UPDATE_STOP' | 'HOLD';
  nextStopPrice: number;
  priorityApplied: string;
}

export const E19TradeManagementEngine: Emp007EngineDescriptor<TradeManagementRuleInput, TradeManagementRuleOutput> = {
  engineId: 'E19_TRADE_MANAGEMENT',
  engineCode: '19',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '19 Trade Management Orchestrator',
  version: EMP007_MODEL_VERSION,
  description: 'Enforces deterministic bar-level priority precedence: SL > TP > News/Session/Time Exit > Monotonic BE/Trail.',
  inputSchema: { stopTriggered: 'boolean', targetTriggered: 'boolean', newsExitTriggered: 'boolean', sessionExitTriggered: 'boolean', timeExitTriggered: 'boolean', currentStop: 'number', direction: 'LONG|SHORT' },
  validationRules: ['Deterministic conservative precedence on simultaneous exit signals'],
  outputSchema: { action: 'string', nextStopPrice: 'number', priorityApplied: 'string' },
  errorStates: ['ERR_INVALID_TM_STATE'],
  testCoverage: ['T19'],
  dependencies: ['E16_PARTIAL_EXIT', 'E17_TRAILING_STOP', 'E18_BREAK_EVEN', 'E20_TIME_EXIT', 'E21_SESSION_EXIT', 'E22_NEWS_EXIT'],
  validateInput(input) {
    if (!Number.isFinite(input.currentStop)) {
      return [{ code: 'ERR_INVALID_TM_STATE', field: 'currentStop', message: 'currentStop must be finite.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    if (input.stopTriggered) {
      return buildEngineResult(this, 'EXECUTED', { action: 'CLOSE_STOP', nextStopPrice: input.currentStop, priorityApplied: '1_STOP_CONSERVATIVE' });
    }
    if (input.targetTriggered) {
      return buildEngineResult(this, 'EXECUTED', { action: 'CLOSE_TARGET', nextStopPrice: input.currentStop, priorityApplied: '2_TARGET' });
    }
    if (input.newsExitTriggered) {
      return buildEngineResult(this, 'EXECUTED', { action: 'CLOSE_NEWS', nextStopPrice: input.currentStop, priorityApplied: '3_NEWS_GUARD' });
    }
    if (input.sessionExitTriggered) {
      return buildEngineResult(this, 'EXECUTED', { action: 'CLOSE_SESSION', nextStopPrice: input.currentStop, priorityApplied: '4_SESSION_ROLLOVER' });
    }
    if (input.timeExitTriggered) {
      return buildEngineResult(this, 'EXECUTED', { action: 'CLOSE_TIME', nextStopPrice: input.currentStop, priorityApplied: '5_TIME_DECAY' });
    }
    const candidates = [input.currentStop, input.breakEvenCandidateStop ?? input.currentStop, input.trailingCandidateStop ?? input.currentStop];
    const nextStopPrice = input.direction === 'LONG' ? Math.max(...candidates) : Math.min(...candidates);
    return buildEngineResult(this, 'EXECUTED', {
      action: nextStopPrice !== input.currentStop ? 'UPDATE_STOP' : 'HOLD',
      nextStopPrice,
      priorityApplied: nextStopPrice !== input.currentStop ? '6_MONOTONIC_STOP_TIGHTEN' : '7_HOLD',
    });
  },
};
