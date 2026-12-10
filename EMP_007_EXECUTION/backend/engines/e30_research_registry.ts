import { canonicalJsonHash, EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface ResearchGovernanceInput {
  experimentId: string;
  datasetHash: string;
  configSnapshot: Record<string, unknown>;
  modelVersion: string;
  priorRunHash?: string;
}

export interface ResearchGovernanceOutput {
  reproducibilityHash: string;
  matchesPriorRun: boolean | null;
  selfApprovalPermitted: false;
  liveTradingPermitted: false;
  governanceStatus: 'READY_FOR_INDEPENDENT_AUDIT';
}

export const E30ResearchRegistryEngine: Emp007EngineDescriptor<ResearchGovernanceInput, ResearchGovernanceOutput> = {
  engineId: 'E30_RESEARCH_GOVERNANCE',
  engineCode: '30',
  unit: 'UNIT_F_ROBUSTNESS_GOV',
  engineName: '30 Research Registry & Governance Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Computes canonical SHA-256 reproducibility fingerprints and enforces zero self-approval and zero live-trading authority.',
  inputSchema: { experimentId: 'string', datasetHash: 'string', configSnapshot: 'object', modelVersion: 'string', priorRunHash: 'string?' },
  validationRules: ['datasetHash non-empty', 'selfApprovalPermitted === false', 'liveTradingPermitted === false'],
  outputSchema: { reproducibilityHash: 'string', matchesPriorRun: 'boolean|null', selfApprovalPermitted: 'false', liveTradingPermitted: 'false', governanceStatus: 'string' },
  errorStates: ['ERR_REPRODUCIBILITY_MISMATCH'],
  testCoverage: ['T30', 'T38'],
  dependencies: ['canonicalJsonHash', 'emp007_audit_logs'],
  validateInput(input) {
    if (!input.experimentId || !input.datasetHash || !input.modelVersion) {
      return [{ code: 'ERR_MISSING_GOVERNANCE_ID', field: 'datasetHash', message: 'experimentId, datasetHash & modelVersion required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const reproducibilityHash = canonicalJsonHash({
      datasetHash: input.datasetHash,
      config: input.configSnapshot,
      modelVersion: input.modelVersion,
    });
    const matchesPriorRun = input.priorRunHash ? reproducibilityHash === input.priorRunHash : null;
    return buildEngineResult(this, 'EXECUTED', {
      reproducibilityHash,
      matchesPriorRun,
      selfApprovalPermitted: false,
      liveTradingPermitted: false,
      governanceStatus: 'READY_FOR_INDEPENDENT_AUDIT',
    });
  },
};
