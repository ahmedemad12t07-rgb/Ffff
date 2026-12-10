import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface RobustnessInput {
  baselineExpectancyR: number;
  perturbedExpectanciesR: number[];
  highSpreadExpectancyR: number;
  highSlippageExpectancyR: number;
}

export interface RobustnessOutput {
  stabilityIndex: number;
  spreadStressSurvives: boolean;
  slippageStressSurvives: boolean;
  fragilityWarnings: string[];
  robustnessScore: number;
}

export const E28RobustnessEngine: Emp007EngineDescriptor<RobustnessInput, RobustnessOutput> = {
  engineId: 'E28_ROBUSTNESS',
  engineCode: '28',
  unit: 'UNIT_F_ROBUSTNESS_GOV',
  engineName: '28 Robustness & Stress Evaluation Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Quantifies neighborhood parameter stability and cost-stress resilience across spread & slippage shocks.',
  inputSchema: { baselineExpectancyR: 'number', perturbedExpectanciesR: 'number[]', highSpreadExpectancyR: 'number', highSlippageExpectancyR: 'number' },
  validationRules: ['perturbedExpectanciesR.length >= 1'],
  outputSchema: { stabilityIndex: 'number', spreadStressSurvives: 'boolean', slippageStressSurvives: 'boolean', fragilityWarnings: 'string[]', robustnessScore: 'number' },
  errorStates: ['ERR_EMPTY_PERTURBATION_GRID'],
  testCoverage: ['T29'],
  dependencies: ['E27_STATISTICAL_PERFORMANCE'],
  validateInput(input) {
    if (!Array.isArray(input.perturbedExpectanciesR) || input.perturbedExpectanciesR.length === 0) {
      return [{ code: 'ERR_EMPTY_PERTURBATION_GRID', field: 'perturbedExpectanciesR', message: 'Require >= 1 perturbed sample.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const mean = input.perturbedExpectanciesR.reduce((s, v) => s + v, 0) / input.perturbedExpectanciesR.length;
    const variance = input.perturbedExpectanciesR.reduce((s, v) => s + (v - mean) ** 2, 0) / input.perturbedExpectanciesR.length;
    const std = Math.sqrt(variance);
    const stabilityIndex = Number(Math.max(0, Math.min(1, 1 - std / Math.max(0.25, Math.abs(mean) + 0.2))).toFixed(4));
    const spreadStressSurvives = input.highSpreadExpectancyR > 0;
    const slippageStressSurvives = input.highSlippageExpectancyR > 0;
    const fragilityWarnings: string[] = [];
    if (stabilityIndex < 0.55) fragilityWarnings.push('Sharp parameter peak sensitivity detected.');
    if (!spreadStressSurvives) fragilityWarnings.push('Edge turns negative under 2x spread stress.');
    if (!slippageStressSurvives) fragilityWarnings.push('Edge turns negative under 2x slippage shock.');
    const robustnessScore = Number(
      (stabilityIndex * 60 + (spreadStressSurvives ? 20 : 0) + (slippageStressSurvives ? 20 : 0)).toFixed(2)
    );
    return buildEngineResult(this, 'EXECUTED', {
      stabilityIndex,
      spreadStressSurvives,
      slippageStressSurvives,
      fragilityWarnings,
      robustnessScore,
    });
  },
};
