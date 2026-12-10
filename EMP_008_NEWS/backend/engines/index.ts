/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
 * Master Registry of All 26 Internal Engines Across 8 Institutional Layers
 */
import type { Emp008EngineDescriptor, Emp008EngineResult } from '../types.ts';
import { E01SourceRegistryEngine, E02SourceConnectivityEngine, E03DataAcquisitionEngine } from './l01_sourceEngines.ts';
import {
  E04EconomicCalendarEngine,
  E05EventIdentityResolutionEngine,
  E06NewsIdentityEngine,
  E07NewsVerificationEngine,
  E08DuplicateDetectionEngine,
  E09ConflictingReportEngine,
} from './l02_l03_calendarAndNewsEngines.ts';
import {
  E10EconomicIndicatorDictionaryEngine,
  E11ConsensusProvenanceEngine,
  E12EconomicSurpriseEngine,
  E13HistoricalRevisionEngine,
} from './l04_macroSurpriseEngines.ts';
import {
  E14TemporalIntegrityEngine,
  E15PointInTimeReconstructionEngine,
  E16TimezoneEngine,
} from './l05_temporalPitEngines.ts';
import {
  E17MarketDataQualityEngine,
  E18XauusdEventStudyEngine,
  E19ConfoundingEventEngine,
  E20StatisticalValidationEngine,
} from './l06_reactionStudyEngines.ts';
import {
  E21ImportanceClassificationEngine,
  E22AlertOrchestrationEngine,
  E23ReportingEngine,
  E24InstitutionalContractEngine,
  E25AuditEvidenceEngine,
  E26BackupRecoveryEngine,
} from './l07_l08_alertGovernanceEngines.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const EMP008_ALL_ENGINES: Emp008EngineDescriptor<any, any>[] = [
  E01SourceRegistryEngine,
  E02SourceConnectivityEngine,
  E03DataAcquisitionEngine,
  E04EconomicCalendarEngine,
  E05EventIdentityResolutionEngine,
  E06NewsIdentityEngine,
  E07NewsVerificationEngine,
  E08DuplicateDetectionEngine,
  E09ConflictingReportEngine,
  E10EconomicIndicatorDictionaryEngine,
  E11ConsensusProvenanceEngine,
  E12EconomicSurpriseEngine,
  E13HistoricalRevisionEngine,
  E14TemporalIntegrityEngine,
  E15PointInTimeReconstructionEngine,
  E16TimezoneEngine,
  E17MarketDataQualityEngine,
  E18XauusdEventStudyEngine,
  E19ConfoundingEventEngine,
  E20StatisticalValidationEngine,
  E21ImportanceClassificationEngine,
  E22AlertOrchestrationEngine,
  E23ReportingEngine,
  E24InstitutionalContractEngine,
  E25AuditEvidenceEngine,
  E26BackupRecoveryEngine,
];

export function listEmp008EngineCatalog() {
  return EMP008_ALL_ENGINES.map((e) => ({
    engineId: e.engineId,
    engineNumber: e.engineNumber,
    layer: e.layer,
    engineName: e.engineName,
    version: e.version,
    description: e.description,
    inputSchema: e.inputSchema,
    validationRules: e.validationRules,
    outputSchema: e.outputSchema,
    errorStates: e.errorStates,
    requiredPermissions: e.requiredPermissions,
    testCoverage: e.testCoverage,
    dependencies: e.dependencies,
  }));
}

export function runEmp008EngineById(engineId: string, input: Record<string, unknown>): Emp008EngineResult<unknown> {
  const engine = EMP008_ALL_ENGINES.find((e) => e.engineId === engineId);
  if (!engine) {
    throw new Error(`ERR_ENGINE_NOT_FOUND: ${engineId} is not in EMP-008 26-engine registry.`);
  }
  return engine.process(input);
}

export {
  E01SourceRegistryEngine,
  E02SourceConnectivityEngine,
  E03DataAcquisitionEngine,
  E04EconomicCalendarEngine,
  E05EventIdentityResolutionEngine,
  E06NewsIdentityEngine,
  E07NewsVerificationEngine,
  E08DuplicateDetectionEngine,
  E09ConflictingReportEngine,
  E10EconomicIndicatorDictionaryEngine,
  E11ConsensusProvenanceEngine,
  E12EconomicSurpriseEngine,
  E13HistoricalRevisionEngine,
  E14TemporalIntegrityEngine,
  E15PointInTimeReconstructionEngine,
  E16TimezoneEngine,
  E17MarketDataQualityEngine,
  E18XauusdEventStudyEngine,
  E19ConfoundingEventEngine,
  E20StatisticalValidationEngine,
  E21ImportanceClassificationEngine,
  E22AlertOrchestrationEngine,
  E23ReportingEngine,
  E24InstitutionalContractEngine,
  E25AuditEvidenceEngine,
  E26BackupRecoveryEngine,
};
