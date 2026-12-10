import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface OverfittingFailureInput {
  sampleSize: number;
  inSampleExpectancyR: number;
  oosExpectancyR: number;
  trialsTestedCount: number;
  stabilityIndex: number;
  lookAheadChecksPassed: boolean;
}

export interface OverfittingFailureOutput {
  overfittingRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  degradationPct: number;
  detectedFailureModes: string[];
  safeForPromotion: boolean;
}

export const E29OverfittingFailureEngine: Emp007EngineDescriptor<OverfittingFailureInput, OverfittingFailureOutput> = {
  engineId: 'E29_OVERFITTING_FAILURE',
  engineCode: '29',
  unit: 'UNIT_F_ROBUSTNESS_GOV',
  engineName: '29 Overfitting & Failure Detection Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Detects IS-to-OOS collapse, multiple-testing inflation, low sample size fragility, and look-ahead violations.',
  inputSchema: { sampleSize: 'number', inSampleExpectancyR: 'number', oosExpectancyR: 'number', trialsTestedCount: 'number', stabilityIndex: 'number', lookAheadChecksPassed: 'boolean' },
  validationRules: ['sampleSize >= 0', 'trialsTestedCount >= 1'],
  outputSchema: { overfittingRisk: 'LOW|MEDIUM|HIGH|CRITICAL', degradationPct: 'number', detectedFailureModes: 'string[]', safeForPromotion: 'boolean' },
  errorStates: ['ERR_LOOKAHEAD_CONTAMINATION'],
  testCoverage: ['T29', 'T40'],
  dependencies: ['E28_ROBUSTNESS'],
  validateInput(input) {
    if (input.sampleSize < 0 || input.trialsTestedCount < 1) {
      return [{ code: 'ERR_INVALID_OVERFIT_INPUT', field: 'sampleSize', message: 'Invalid sample or trial count.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const detectedFailureModes: string[] = [];
    if (!input.lookAheadChecksPassed) detectedFailureModes.push('LOOK_AHEAD_VIOLATION');
    if (input.sampleSize < 30) detectedFailureModes.push('SMALL_SAMPLE_SIZE_N<30');
    const denom = Math.max(0.05, Math.abs(input.inSampleExpectancyR));
    const degradationPct = Number((((input.inSampleExpectancyR - input.oosExpectancyR) / denom) * 100).toFixed(2));
    if (input.inSampleExpectancyR > 0 && input.oosExpectancyR <= 0) detectedFailureModes.push('OOS_EDGE_COLLAPSE');
    else if (degradationPct > 45) detectedFailureModes.push('HIGH_IS_OOS_DEGRADATION');
    if (input.trialsTestedCount > 25 && input.stabilityIndex < 0.6) detectedFailureModes.push('MULTIPLE_TESTING_PEAK');

    let overfittingRisk: OverfittingFailureOutput['overfittingRisk'] = 'LOW';
    if (!input.lookAheadChecksPassed || detectedFailureModes.includes('OOS_EDGE_COLLAPSE')) overfittingRisk = 'CRITICAL';
    else if (detectedFailureModes.length >= 2) overfittingRisk = 'HIGH';
    else if (detectedFailureModes.length === 1) overfittingRisk = 'MEDIUM';

    return buildEngineResult(this, 'EXECUTED', {
      overfittingRisk,
      degradationPct,
      detectedFailureModes,
      safeForPromotion: overfittingRisk === 'LOW',
    });
  },
};
