/**
 * ENGINE 030 – Quantitative Reporting, Escalation & Evidence Pack Engine
 * Builds verifiable institutional evidence dossiers with dataset/spec/code/seed hashes.
 */
import type {
  EngineOutputEnvelope,
  GateEvaluationRecord,
  QuantitativeDatasetRecord,
  XauusdCentAccountSpec,
} from '../../types/index.ts';
import { sha256Hex } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface ReportingEvidenceMetricsResult {
  datasetId: string;
  strategyId: string;
  dataScope: string;
  datasetHash: string;
  specHash: string;
  evidencePackHash: string;
  gatesEvaluated: number;
  gatesPassed: number;
  gatesFailedOrBlocked: number;
  escalationRequired: boolean;
  escalationReasons: string[];
  executiveVerdict: 'READY_FOR_MGR003_REVIEW' | 'ESCALATE_HIGH_RISK' | 'BLOCKED_INSUFFICIENT_OR_UNVERIFIED';
}

export function runEngine030Reporting(input: {
  dataset: QuantitativeDatasetRecord;
  spec: XauusdCentAccountSpec | null;
  gates: GateEvaluationRecord[];
  engineWarningsCount: number;
  seed: number;
}): EngineOutputEnvelope<ReportingEvidenceMetricsResult> {
  const { dataset, spec, gates, engineWarningsCount, seed } = input;
  const passed = gates.filter((g) => g.automatedStatus === 'PASS').length;
  const failedOrBlocked = gates.filter(
    (g) => g.automatedStatus === 'FAIL' || g.automatedStatus === 'BLOCKED'
  );

  const escalationReasons = failedOrBlocked.map(
    (g) => `${g.gateId} (${g.name}): ${g.automatedStatus} — ${g.measuredValue}`
  );
  if (!spec || !spec.isVerified) {
    escalationReasons.push('XAUUSD Cent Account specification is unverified.');
  }

  const verdict: ReportingEvidenceMetricsResult['executiveVerdict'] =
    !spec || !spec.isVerified || failedOrBlocked.some((g) => g.automatedStatus === 'BLOCKED')
      ? 'BLOCKED_INSUFFICIENT_OR_UNVERIFIED'
      : failedOrBlocked.length > 0
        ? 'ESCALATE_HIGH_RISK'
        : 'READY_FOR_MGR003_REVIEW';

  const specHash = spec?.specHash ?? 'UNVERIFIED_NONE';
  const evidencePackHash = sha256Hex({
    datasetId: dataset.datasetId,
    datasetHash: dataset.datasetHash,
    specHash,
    seed,
    verdict,
    gates: gates.map((g) => ({ gateId: g.gateId, automatedStatus: g.automatedStatus })),
  });

  return buildEngineEnvelope({
    engineId: 'ENGINE_030',
    engineCode: 'ENG-030',
    engineName: 'Quantitative Reporting, Escalation & Evidence Pack Engine',
    status: 'CALCULATED',
    unit: 'Evidence Dossier',
    dataBasis: 'NET',
    sampleSize: dataset.tradeCount,
    formulaDescription: 'SHA-256 verifiable dossier combining datasetHash, specHash, seed, and 16-gate evaluations',
    assumptions: [],
    edgeCasesTriggered: [],
    warnings: engineWarningsCount > 0 ? [`${engineWarningsCount} upstream engine warning(s) recorded in dossier.`] : [],
    blockingReasons: [],
    seed,
    metrics: {
      datasetId: dataset.datasetId,
      strategyId: dataset.strategyId,
      dataScope: dataset.dataScope,
      datasetHash: dataset.datasetHash,
      specHash,
      evidencePackHash,
      gatesEvaluated: gates.length,
      gatesPassed: passed,
      gatesFailedOrBlocked: failedOrBlocked.length,
      escalationRequired: escalationReasons.length > 0,
      escalationReasons,
      executiveVerdict: verdict,
    },
  });
}
