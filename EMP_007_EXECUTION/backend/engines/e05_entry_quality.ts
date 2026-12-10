import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface EntryQualityInput {
  conditionPass: boolean;
  locationScore: number;
  confirmationsCount: number;
  spreadPrice: number;
  mtfAligned: boolean;
  volatilityState: 'LOW' | 'NORMAL' | 'HIGH' | 'SHOCK';
}

export interface EntryQualityOutput {
  qualityScore: number;
  tier: 'HIGH' | 'MEDIUM' | 'LOW' | 'REJECTED';
  components: Record<string, number>;
}

export const E05EntryQualityEngine: Emp007EngineDescriptor<EntryQualityInput, EntryQualityOutput> = {
  engineId: 'E05_ENTRY_QUALITY',
  engineCode: '05',
  unit: 'UNIT_A_ENTRY',
  engineName: '05 Entry Quality Scoring Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Scores setups (0..100) into HIGH/MEDIUM/LOW/REJECTED cohorts from location, spread, MTF & volatility.',
  inputSchema: { conditionPass: 'boolean', locationScore: 'number', confirmationsCount: 'number', spreadPrice: 'number', mtfAligned: 'boolean', volatilityState: 'string' },
  validationRules: ['locationScore in [0,100]', 'spreadPrice >= 0'],
  outputSchema: { qualityScore: 'number', tier: 'HIGH|MEDIUM|LOW|REJECTED', components: 'Record<string,number>' },
  errorStates: ['ERR_INVALID_QUALITY_INPUT'],
  testCoverage: ['T05'],
  dependencies: ['E01_ENTRY_CONDITION', 'E02_ENTRY_LOCATION', 'E04_ENTRY_CONFIRMATION'],
  validateInput(input) {
    if (!Number.isFinite(input.locationScore) || input.spreadPrice < 0) {
      return [{ code: 'ERR_INVALID_QUALITY_INPUT', field: 'locationScore', message: 'Invalid score or spread.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    if (!input.conditionPass || input.volatilityState === 'SHOCK') {
      return buildEngineResult(this, 'EXECUTED', {
        qualityScore: 0,
        tier: 'REJECTED',
        components: { base: 0, location: 0, confirmation: 0, mtf: 0, spreadPenalty: 0 },
      });
    }
    const locComp = Math.min(35, (input.locationScore / 100) * 35);
    const confComp = Math.min(25, input.confirmationsCount * 8.33);
    const mtfComp = input.mtfAligned ? 25 : 10;
    const volComp = input.volatilityState === 'NORMAL' ? 15 : input.volatilityState === 'HIGH' ? 10 : 5;
    const spreadPenalty = Math.min(20, Math.max(0, (input.spreadPrice - 0.2) * 25));
    const qualityScore = Number(Math.max(0, Math.min(100, locComp + confComp + mtfComp + volComp - spreadPenalty)).toFixed(2));
    const tier: EntryQualityOutput['tier'] = qualityScore >= 72 ? 'HIGH' : qualityScore >= 52 ? 'MEDIUM' : 'LOW';
    return buildEngineResult(this, 'EXECUTED', {
      qualityScore,
      tier,
      components: {
        location: Number(locComp.toFixed(2)),
        confirmation: Number(confComp.toFixed(2)),
        mtf: mtfComp,
        volatility: volComp,
        spreadPenalty: Number(spreadPenalty.toFixed(2)),
      },
    });
  },
};
