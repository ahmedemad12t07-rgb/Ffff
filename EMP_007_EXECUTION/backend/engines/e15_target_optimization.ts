import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface TargetOptimizationInput {
  entryPrice: number;
  stopPrice: number;
  direction: TradeDirection;
  targetPrice?: number;
  targetRR?: number;
}

export interface TargetOptimizationOutput {
  targetPrice: number;
  r0: number;
  g0: number;
  plannedRR: number;
  directionSign: 1 | -1;
}

export const E15TargetOptimizationEngine: Emp007EngineDescriptor<TargetOptimizationInput, TargetOptimizationOutput> = {
  engineId: 'E15_TARGET_OPT',
  engineCode: '15',
  unit: 'UNIT_B_STOP_TARGET',
  engineName: '15 Target Optimization Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Computes & validates directional Take-Profit enforcing R0=d*(Entry-Stop)>0, G0=d*(Target-Entry)>0, RR=G0/R0.',
  inputSchema: { entryPrice: 'number', stopPrice: 'number', direction: 'LONG|SHORT', targetPrice: 'number?', targetRR: 'number?' },
  validationRules: ['R0 = d*(Entry-Stop) > 0', 'G0 = d*(Target-Entry) > 0', 'RR > 0'],
  outputSchema: { targetPrice: 'number', r0: 'number', g0: 'number', plannedRR: 'number', directionSign: '1|-1' },
  errorStates: ['ERR_INVALID_STOP_DIRECTION', 'ERR_INVALID_TARGET_DIRECTION'],
  testCoverage: ['T15'],
  dependencies: ['E12_FIXED_STOP', 'E13_STRUCTURAL_STOP', 'E14_VOLATILITY_STOP'],
  validateInput(input) {
    const issues = [];
    const d = getDirectionSign(input.direction);
    const r0 = d * (input.entryPrice - input.stopPrice);
    if (!Number.isFinite(r0) || r0 <= 0) {
      issues.push({ code: 'ERR_INVALID_STOP_DIRECTION', field: 'stopPrice', message: `Invalid stop side for ${input.direction} (R0=${r0}).`, severity: 'ERROR' as const });
    }
    if (input.targetPrice !== undefined) {
      const g0 = d * (input.targetPrice - input.entryPrice);
      if (!Number.isFinite(g0) || g0 <= 0) {
        issues.push({ code: 'ERR_INVALID_TARGET_DIRECTION', field: 'targetPrice', message: `Invalid target side for ${input.direction} (G0=${g0}).`, severity: 'ERROR' as const });
      }
    } else if (!input.targetRR || input.targetRR <= 0) {
      issues.push({ code: 'ERR_INVALID_TARGET_DIRECTION', field: 'targetRR', message: 'targetRR must be > 0.', severity: 'ERROR' as const });
    }
    return issues;
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const r0 = Number((d * (input.entryPrice - input.stopPrice)).toFixed(4));
    const targetPrice =
      input.targetPrice !== undefined
        ? Number(input.targetPrice.toFixed(2))
        : Number((input.entryPrice + d * r0 * (input.targetRR ?? 2.0)).toFixed(2));
    const g0 = Number((d * (targetPrice - input.entryPrice)).toFixed(4));
    const plannedRR = Number((g0 / r0).toFixed(4));
    return buildEngineResult(this, 'EXECUTED', { targetPrice, r0, g0, plannedRR, directionSign: d });
  },
};
