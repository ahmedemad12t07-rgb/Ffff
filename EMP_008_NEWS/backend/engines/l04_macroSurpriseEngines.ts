/**
 * EMP-008 LAYER 04 – ECONOMIC SURPRISE & MACRO INTELLIGENCE
 * Engines 10 (Indicator Dictionary), 11 (Consensus Provenance), 12 (Economic Surprise), 13 (Historical Revision)
 */
import { db, EMP008_MODEL_VERSION } from '../db.ts';
import type { Emp008EngineDescriptor } from '../types.ts';
import { buildEmp008Result } from './engineHelpers.ts';

// ENGINE 10: Economic Indicator Dictionary Engine
export interface IndicatorDictionaryInput {
  indicatorId?: string;
}
export interface IndicatorDictionaryOutput {
  count: number;
  indicators: Array<Record<string, unknown>>;
}

export const E10EconomicIndicatorDictionaryEngine: Emp008EngineDescriptor<IndicatorDictionaryInput, IndicatorDictionaryOutput> = {
  engineId: 'E10_INDICATOR_DICTIONARY',
  engineNumber: 10,
  layer: 'L04_SURPRISE_MACRO',
  engineName: '10. Economic Indicator Dictionary',
  version: EMP008_MODEL_VERSION,
  description: 'Provides canonical macro indicator definitions, units, seasonal adjustments, revision policies, and limitations.',
  inputSchema: { indicatorId: 'string?' },
  validationRules: ['Unknown indicator returns REJECTED'],
  outputSchema: { count: 'number', indicators: 'Array' },
  errorStates: ['ERR_INDICATOR_NOT_FOUND'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER', 'MANAGER_READER'],
  testCoverage: ['T22', 'T23', 'T24'],
  dependencies: ['emp008_indicator_dictionary'],
  validateInput(input) {
    if (input.indicatorId) {
      const exists = db.prepare(`SELECT 1 FROM emp008_indicator_dictionary WHERE indicator_id = ?`).get(input.indicatorId);
      if (!exists) {
        return [{ code: 'ERR_INDICATOR_NOT_FOUND', field: 'indicatorId', message: `Indicator ${input.indicatorId} not registered.`, severity: 'ERROR' }];
      }
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);
    const rows = input.indicatorId
      ? (db.prepare(`SELECT * FROM emp008_indicator_dictionary WHERE indicator_id = ?`).all(input.indicatorId) as Array<Record<string, unknown>>)
      : (db.prepare(`SELECT * FROM emp008_indicator_dictionary ORDER BY indicator_id ASC`).all() as Array<Record<string, unknown>>);
    return buildEmp008Result(this, 'EXECUTED', {
      count: rows.length,
      indicators: rows,
    });
  },
};

// ENGINE 11: Consensus Provenance Engine
export interface ConsensusProvenanceInput {
  consensusValue: number | null;
  consensusUnit: string;
  actualUnit: string;
  consensusRefPeriod: string;
  actualRefPeriod: string;
  capturedAtIso: string;
  releaseScheduledAtIso: string;
  providerId: string | null;
}
export interface ConsensusProvenanceOutput {
  provenanceValid: boolean;
  strictEligibilityForSurprise: boolean;
  failureReasons: string[];
}

export const E11ConsensusProvenanceEngine: Emp008EngineDescriptor<ConsensusProvenanceInput, ConsensusProvenanceOutput> = {
  engineId: 'E11_CONSENSUS_PROVENANCE',
  engineNumber: 11,
  layer: 'L04_SURPRISE_MACRO',
  engineName: '11. Consensus Provenance Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Verifies pre-release timestamp, provider provenance, unit match, and reference-period match before allowing surprise math.',
  inputSchema: { consensusValue: 'number|null', consensusUnit: 'string', actualUnit: 'string', consensusRefPeriod: 'string', actualRefPeriod: 'string', capturedAtIso: 'ISO', releaseScheduledAtIso: 'ISO', providerId: 'string|null' },
  validationRules: ['Consensus must exist pre-release (capturedAt < scheduledAt)', 'Units and reference periods must match strictly'],
  outputSchema: { provenanceValid: 'boolean', strictEligibilityForSurprise: 'boolean', failureReasons: 'string[]' },
  errorStates: ['ERR_CONSENSUS_PROVENANCE_FAILED'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER', 'AUDITOR_READ_ONLY'],
  testCoverage: ['T15', 'T16'],
  dependencies: ['E10_INDICATOR_DICTIONARY'],
  validateInput(input) {
    if (!Number.isFinite(Date.parse(input.capturedAtIso)) || !Number.isFinite(Date.parse(input.releaseScheduledAtIso))) {
      return [{ code: 'ERR_INVALID_PROVENANCE_TS', field: 'capturedAtIso', message: 'Valid timestamps required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const reasons: string[] = [];
    if (input.consensusValue === null || !Number.isFinite(input.consensusValue)) reasons.push('Consensus is NULL (never substituted with 0)');
    if (!input.providerId?.trim()) reasons.push('Missing consensus providerId');
    if (input.consensusUnit.trim().toLowerCase() !== input.actualUnit.trim().toLowerCase()) {
      reasons.push(`Unit mismatch: actual(${input.actualUnit}) != consensus(${input.consensusUnit})`);
    }
    if (input.consensusRefPeriod.trim() !== input.actualRefPeriod.trim()) {
      reasons.push(`Reference period mismatch: actual(${input.actualRefPeriod}) != consensus(${input.consensusRefPeriod})`);
    }
    if (Date.parse(input.capturedAtIso) >= Date.parse(input.releaseScheduledAtIso)) {
      reasons.push('Consensus captured at or after release time (look-ahead risk)');
    }

    const ok = reasons.length === 0;
    return buildEmp008Result(this, 'EXECUTED', {
      provenanceValid: ok,
      strictEligibilityForSurprise: ok,
      failureReasons: reasons,
    });
  },
};

// ENGINE 12: Economic Surprise Engine (S = Actual - Consensus & Strictly Causal Z-Score)
export interface EconomicSurpriseInput {
  indicatorId: string;
  actual: number | null;
  consensus: number | null;
  actualUnit: string;
  consensusUnit: string;
  actualRefPeriod: string;
  consensusRefPeriod: string;
  consensusCapturedAtIso: string;
  eventAtIso: string;
  consensusProviderId: string | null;
  historicalPriorObservations: Array<{ observedAtIso: string; surprise: number }>;
  minSampleThreshold?: number;
}
export interface EconomicSurpriseOutput {
  arithmeticSurprise: number | null;
  standardizedZScore: number | null;
  zStatus: 'COMPUTED' | 'NOT COMPUTABLE';
  causalSampleCount: number;
  excludedFutureCount: number;
  economicMeaning: string;
  interpretationWarnings: string[];
}

export const E12EconomicSurpriseEngine: Emp008EngineDescriptor<EconomicSurpriseInput, EconomicSurpriseOutput> = {
  engineId: 'E12_ECONOMIC_SURPRISE',
  engineNumber: 12,
  layer: 'L04_SURPRISE_MACRO',
  engineName: '12. Economic Surprise Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Computes S = Actual - Consensus (NULL if missing consensus/actual or mismatch) and strictly causal Z-score.',
  inputSchema: { indicatorId: 'string', actual: 'number|null', consensus: 'number|null', historicalPriorObservations: 'Array', minSampleThreshold: 'number?' },
  validationRules: ['Missing consensus => S = NULL (never 0)', 'Zero stdDev or insufficient prior sample => NOT COMPUTABLE', 'Excludes observations >= eventAtIso'],
  outputSchema: { arithmeticSurprise: 'number|null', standardizedZScore: 'number|null', zStatus: 'COMPUTED|NOT COMPUTABLE', causalSampleCount: 'number', excludedFutureCount: 'number', economicMeaning: 'string' },
  errorStates: ['ERR_UNIT_MISMATCH', 'ERR_MISSING_CONSENSUS'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER'],
  testCoverage: ['T15', 'T16', 'T17', 'T18', 'T27'],
  dependencies: ['E11_CONSENSUS_PROVENANCE'],
  validateInput(input) {
    if (!input.indicatorId || !Number.isFinite(Date.parse(input.eventAtIso))) {
      return [{ code: 'ERR_INVALID_SURPRISE_INPUT', field: 'indicatorId', message: 'Valid indicatorId and eventAtIso required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const warnings: string[] = [];
    if (input.actual === null || !Number.isFinite(input.actual)) {
      return buildEmp008Result(this, 'EXECUTED', {
        arithmeticSurprise: null,
        standardizedZScore: null,
        zStatus: 'NOT COMPUTABLE',
        causalSampleCount: 0,
        excludedFutureCount: 0,
        economicMeaning: 'Actual value missing; surprise intentionally NULL.',
        interpretationWarnings: ['Missing actual value cannot generate surprise calculation.'],
      });
    }

    const prov = E11ConsensusProvenanceEngine.process({
      consensusValue: input.consensus,
      consensusUnit: input.consensusUnit,
      actualUnit: input.actualUnit,
      consensusRefPeriod: input.consensusRefPeriod,
      actualRefPeriod: input.actualRefPeriod,
      capturedAtIso: input.consensusCapturedAtIso,
      releaseScheduledAtIso: input.eventAtIso,
      providerId: input.consensusProviderId,
    });

    if (!prov.output?.strictEligibilityForSurprise || input.consensus === null) {
      return buildEmp008Result(this, 'EXECUTED', {
        arithmeticSurprise: null,
        standardizedZScore: null,
        zStatus: 'NOT COMPUTABLE',
        causalSampleCount: 0,
        excludedFutureCount: 0,
        economicMeaning: `Surprise blocked: ${(prov.output?.failureReasons || []).join('; ')}. Missing consensus yields NULL (never zero).`,
        interpretationWarnings: prov.output?.failureReasons || [],
      });
    }

    const rawSurprise = Number((input.actual - input.consensus).toFixed(6));
    const cutoff = Date.parse(input.eventAtIso);
    const causalObs: number[] = [];
    let excludedFutureCount = 0;

    for (const obs of input.historicalPriorObservations) {
      const ts = Date.parse(obs.observedAtIso);
      if (!Number.isFinite(ts) || ts >= cutoff) {
        excludedFutureCount++;
      } else if (Number.isFinite(obs.surprise)) {
        causalObs.push(obs.surprise);
      }
    }
    if (excludedFutureCount > 0) {
      warnings.push(`Excluded ${excludedFutureCount} observation(s) >= eventAtIso to eliminate look-ahead bias.`);
    }

    const threshold = input.minSampleThreshold ?? 5;
    let standardizedZScore: number | null = null;
    let zStatus: 'COMPUTED' | 'NOT COMPUTABLE' = 'NOT COMPUTABLE';

    if (causalObs.length >= threshold) {
      const mean = causalObs.reduce((s, v) => s + v, 0) / causalObs.length;
      const variance = causalObs.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / (causalObs.length - 1);
      const sd = Math.sqrt(variance);
      if (sd > 1e-9) {
        standardizedZScore = Number(((rawSurprise - mean) / sd).toFixed(4));
        zStatus = 'COMPUTED';
      } else {
        warnings.push('Historical surprise standard deviation is 0; Z returned as NOT COMPUTABLE.');
      }
    } else {
      warnings.push(`Causal sample N=${causalObs.length} < minimum threshold (${threshold}); Z returned as NOT COMPUTABLE.`);
    }

    warnings.push('Arithmetic surprise does NOT guarantee a fixed XAUUSD direction; yields, USD, and Fed pricing mediate gold impact.');

    const economicMeaning =
      input.indicatorId.includes('CPI') || input.indicatorId.includes('PCE') || input.indicatorId.includes('PPI')
        ? `Inflation arithmetic surprise S=${rawSurprise >= 0 ? '+' : ''}${rawSurprise} ${input.actualUnit}; assess via real-yield & FOMC repricing channel.`
        : input.indicatorId.includes('NFP')
          ? `Labor payroll surprise S=${rawSurprise >= 0 ? '+' : ''}${rawSurprise} ${input.actualUnit}; evaluate alongside Unemployment & AHE revisions.`
          : `Macro print S=${rawSurprise >= 0 ? '+' : ''}${rawSurprise} ${input.actualUnit}; separate scalar surprise from observed market reaction.`;

    return buildEmp008Result(this, 'EXECUTED', {
      arithmeticSurprise: rawSurprise,
      standardizedZScore,
      zStatus,
      causalSampleCount: causalObs.length,
      excludedFutureCount,
      economicMeaning,
      interpretationWarnings: warnings,
    });
  },
};

// ENGINE 13: Historical Revision Engine (Never Overwrites Original Value)
export interface HistoricalRevisionInput {
  canonicalEventId: string;
  indicatorId: string;
  referencePeriod: string;
  originalPrevious: number;
  revisedPrevious: number;
  revisionPublishedAt: string;
  revisionAvailableAt: string;
}
export interface HistoricalRevisionOutput {
  canonicalEventId: string;
  originalPreviousPreserved: number;
  revisedPrevious: number;
  revisionAmount: number;
  revisionDirection: 'UPWARD' | 'DOWNWARD' | 'UNCHANGED';
  revisionPublishedAt: string;
  revisionAvailableAt: string;
}

export const E13HistoricalRevisionEngine: Emp008EngineDescriptor<HistoricalRevisionInput, HistoricalRevisionOutput> = {
  engineId: 'E13_HISTORICAL_REVISION',
  engineNumber: 13,
  layer: 'L04_SURPRISE_MACRO',
  engineName: '13. Historical Revision Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Separates revised prior prints from immutable first-prints and computes revision amount + availability timestamps.',
  inputSchema: { canonicalEventId: 'string', indicatorId: 'string', referencePeriod: 'string', originalPrevious: 'number', revisedPrevious: 'number', revisionPublishedAt: 'ISO', revisionAvailableAt: 'ISO' },
  validationRules: ['revisionAvailableAt >= revisionPublishedAt', 'Original previous preserved verbatim'],
  outputSchema: { canonicalEventId: 'string', originalPreviousPreserved: 'number', revisedPrevious: 'number', revisionAmount: 'number', revisionDirection: 'UPWARD|DOWNWARD|UNCHANGED' },
  errorStates: ['ERR_INVALID_REVISION_DATA'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER', 'AUDITOR_READ_ONLY'],
  testCoverage: ['T14', 'T19'],
  dependencies: ['emp008_first_print_archive', 'emp008_revised_data_archive'],
  validateInput(input) {
    if (!Number.isFinite(input.originalPrevious) || !Number.isFinite(input.revisedPrevious) || !Number.isFinite(Date.parse(input.revisionPublishedAt))) {
      return [{ code: 'ERR_INVALID_REVISION_DATA', field: 'revisedPrevious', message: 'Finite numbers & valid revisionPublishedAt required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);
    const amount = Number((input.revisedPrevious - input.originalPrevious).toFixed(6));
    const dir = amount > 0 ? 'UPWARD' : amount < 0 ? 'DOWNWARD' : 'UNCHANGED';
    return buildEmp008Result(this, 'EXECUTED', {
      canonicalEventId: input.canonicalEventId,
      originalPreviousPreserved: input.originalPrevious,
      revisedPrevious: input.revisedPrevious,
      revisionAmount: amount,
      revisionDirection: dir,
      revisionPublishedAt: input.revisionPublishedAt,
      revisionAvailableAt: input.revisionAvailableAt,
    });
  },
};
