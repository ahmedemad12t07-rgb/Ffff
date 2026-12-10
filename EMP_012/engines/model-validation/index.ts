/**
 * ENGINE 028 – Model Assumptions, Limitation & Drift Governance Engine
 * Audits mathematical model assumptions, sample limitations, and live/demo vs backtest drift.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord, XauusdCentAccountSpec } from '../../types/index.ts';
import { decimalMean, roundTo, sampleStdDev } from '../../utils/math.ts';
import { buildEngineEnvelope } from '../envelope.ts';
import { runEngine015Dependence } from '../dependence/index.ts';
import { runEngine025NonNormal } from '../non-normal/index.ts';

export interface AssumptionAuditItem {
  assumptionCode: string;
  title: string;
  status: 'SATISFIED' | 'VIOLATED' | 'UNKNOWN';
  evidence: string;
  mitigation: string;
}

export interface ModelValidationMetricsResult {
  sampleSize: number;
  specVerified: boolean;
  driftZScoreFirstVsLastQuarter: number | null;
  driftAlertTriggered: boolean;
  assumptionAudit: AssumptionAuditItem[];
  criticalViolationsCount: number;
  governanceVerdict: 'COMPLIANT' | 'CAUTION_LIMITATIONS' | 'BLOCKED_UNVERIFIED';
}

export function runEngine028ModelValidation(
  trades: NormalizedTradeRecord[],
  spec: XauusdCentAccountSpec | null
): EngineOutputEnvelope<ModelValidationMetricsResult> {
  const n = trades.length;
  const pnls = trades.map((t) => t.netPnl);
  const warnings: string[] = [];
  const edgeCases: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_028',
      engineCode: 'ENG-028',
      engineName: 'Model Assumptions, Limitation & Drift Governance Engine',
      status: 'BLOCKED',
      unit: 'Violation Matrix',
      dataBasis: 'NET',
      sampleSize: 0,
      formulaDescription: 'Audits Stationarity, Independence, Normality, Cost Completeness & Spec Verification',
      assumptions: [],
      edgeCasesTriggered: ['EMPTY_DATASET'],
      warnings,
      blockingReasons,
      metrics: {
        sampleSize: 0,
        specVerified: Boolean(spec?.isVerified),
        driftZScoreFirstVsLastQuarter: null,
        driftAlertTriggered: false,
        assumptionAudit: [],
        criticalViolationsCount: 1,
        governanceVerdict: 'BLOCKED_UNVERIFIED',
      },
    });
  }

  const dep = runEngine015Dependence(pnls);
  const nonNorm = runEngine025NonNormal(pnls);
  const missingCost = trades.filter((t) => t.costProvenance === 'MISSING').length;
  const specOk = Boolean(spec && spec.isVerified && spec.validationStatus === 'VERIFIED');

  // Drift check comparing first half vs final quarter mean PnL
  let driftZ: number | null = null;
  if (n >= 12) {
    const qSize = Math.max(3, Math.floor(n / 4));
    const early = pnls.slice(0, n - qSize);
    const recent = pnls.slice(n - qSize);
    const m1 = decimalMean(early)!;
    const m2 = decimalMean(recent)!;
    const s1 = sampleStdDev(early, 1) ?? 0;
    const s2 = sampleStdDev(recent, 1) ?? 0;
    const se = Math.sqrt((s1 * s1) / early.length + (s2 * s2) / recent.length);
    if (se > 0) driftZ = (m2 - m1) / se;
  }
  const driftAlert = driftZ !== null && driftZ < -1.96;

  const assumptionAudit: AssumptionAuditItem[] = [
    {
      assumptionCode: 'ASM_01_CENT_SPEC',
      title: 'XAUUSD & Cent Account Spec Verified',
      status: specOk ? 'SATISFIED' : 'VIOLATED',
      evidence: specOk
        ? `Verified spec ${spec?.specId} (${spec?.accountCurrency}, centFactor=${spec?.centConversionFactor})`
        : 'Specification unverified or missing.',
      mitigation: 'Require verified XAUUSD Cent spec in Registry before capital conclusions.',
    },
    {
      assumptionCode: 'ASM_02_INDEPENDENCE',
      title: 'Trade Return Independence (IID)',
      status: dep.metrics.serialDependenceDetected ? 'VIOLATED' : 'SATISFIED',
      evidence: `Ljung-Box p=${dep.metrics.ljungBoxPValue ?? 'N/A'}, ClusterRatio=${dep.metrics.lossClusterRatio ?? 'N/A'}`,
      mitigation: 'Use Circular/Stationary Block Bootstrap and Markov streaks instead of IID.',
    },
    {
      assumptionCode: 'ASM_03_GAUSSIANITY',
      title: 'Normality of Returns',
      status: nonNorm.metrics.gaussianModelFailureAlert ? 'VIOLATED' : n < 8 ? 'UNKNOWN' : 'SATISFIED',
      evidence: `Skew=${nonNorm.metrics.skewness ?? 'N/A'}, ExcessKurt=${nonNorm.metrics.excessKurtosis ?? 'N/A'}`,
      mitigation: 'Rely on Empirical / Cornish-Fisher VaR and Discrete CVaR instead of Normal VaR.',
    },
    {
      assumptionCode: 'ASM_04_COSTS',
      title: 'Explicit Transaction Cost Provenance',
      status: missingCost === 0 ? 'SATISFIED' : 'VIOLATED',
      evidence: `${missingCost} of ${n} trades missing explicit cost fields.`,
      mitigation: 'Supply verified spread, commission, swap, and slippage before approval.',
    },
    {
      assumptionCode: 'ASM_05_STATIONARITY',
      title: 'Performance Stationarity (No Severe Decay Drift)',
      status: driftZ === null ? 'UNKNOWN' : driftAlert ? 'VIOLATED' : 'SATISFIED',
      evidence: `Recent vs Early Drift Z = ${driftZ !== null ? roundTo(driftZ, 3) : 'N/A'}`,
      mitigation: 'Investigate regime shift and freeze promotion if negative drift Z < -1.96.',
    },
  ];

  const violations = assumptionAudit.filter((a) => a.status === 'VIOLATED').length;
  if (!specOk) {
    warnings.push('Unverified Cent specification blocks institutional release approval.');
  }
  if (driftAlert) {
    warnings.push(`Significant negative drift detected in recent trades (Z=${roundTo(driftZ!, 3)}).`);
  }

  const verdict: ModelValidationMetricsResult['governanceVerdict'] = !specOk
    ? 'BLOCKED_UNVERIFIED'
    : violations > 0
      ? 'CAUTION_LIMITATIONS'
      : 'COMPLIANT';

  return buildEngineEnvelope({
    engineId: 'ENGINE_028',
    engineCode: 'ENG-028',
    engineName: 'Model Assumptions, Limitation & Drift Governance Engine',
    status: 'CALCULATED',
    unit: 'Violation Matrix',
    dataBasis: 'NET',
    sampleSize: n,
    formulaDescription: 'Audits IID, Normality, Stationarity Drift Z, Cost Completeness & Spec Verification',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      sampleSize: n,
      specVerified: specOk,
      driftZScoreFirstVsLastQuarter: driftZ !== null ? roundTo(driftZ, 4) : null,
      driftAlertTriggered: driftAlert,
      assumptionAudit,
      criticalViolationsCount: violations,
      governanceVerdict: verdict,
    },
  });
}
