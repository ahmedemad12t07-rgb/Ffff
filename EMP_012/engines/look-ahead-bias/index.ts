/**
 * ENGINE 020 – Look-Ahead & Temporal Leakage Audit Engine
 * Verifies point-in-time ordering: featureAvailableTs <= signalTs <= openTs <= closeTs.
 */
import type { EngineOutputEnvelope, NormalizedTradeRecord } from '../../types/index.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export interface TemporalViolation {
  tradeId: string;
  violationType:
    | 'FEATURE_AFTER_SIGNAL'
    | 'SIGNAL_AFTER_ENTRY'
    | 'EXIT_BEFORE_ENTRY'
    | 'NON_MONOTONIC_EXECUTION';
  details: string;
}

export interface LookAheadAuditMetricsResult {
  tradesAudited: number;
  violationsCount: number;
  leakageFreeVerified: boolean;
  featureAfterSignalCount: number;
  signalAfterEntryCount: number;
  exitBeforeEntryCount: number;
  violations: TemporalViolation[];
}

export function runEngine020LookAheadAudit(
  trades: NormalizedTradeRecord[]
): EngineOutputEnvelope<LookAheadAuditMetricsResult> {
  const n = trades.length;
  const edgeCases: string[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  if (n === 0) {
    blockingReasons.push('EMPTY_DATASET');
    edgeCases.push('EMPTY_DATASET');
    return buildEngineEnvelope({
      engineId: 'ENGINE_020',
      engineCode: 'ENG-020',
      engineName: 'Look-Ahead & Temporal Leakage Audit Engine',
      status: 'BLOCKED',
      unit: 'Violation Count',
      dataBasis: 'NA',
      sampleSize: 0,
      formulaDescription: 'Invariant: featureAvailableTs <= signalTs <= openTs <= closeTs for every trade',
      assumptions: [],
      edgeCasesTriggered: edgeCases,
      warnings,
      blockingReasons,
      metrics: {
        tradesAudited: 0,
        violationsCount: 0,
        leakageFreeVerified: false,
        featureAfterSignalCount: 0,
        signalAfterEntryCount: 0,
        exitBeforeEntryCount: 0,
        violations: [],
      },
    });
  }

  const violations: TemporalViolation[] = [];
  let fAfterS = 0;
  let sAfterE = 0;
  let exitBefore = 0;

  for (const t of trades) {
    if (t.featureAvailableTs > t.signalTs) {
      fAfterS++;
      violations.push({
        tradeId: t.tradeId,
        violationType: 'FEATURE_AFTER_SIGNAL',
        details: `featureAvailableTs (${t.featureAvailableTs}) > signalTs (${t.signalTs})`,
      });
    }
    if (t.signalTs > t.openTs) {
      sAfterE++;
      violations.push({
        tradeId: t.tradeId,
        violationType: 'SIGNAL_AFTER_ENTRY',
        details: `signalTs (${t.signalTs}) > openTs (${t.openTs})`,
      });
    }
    if (t.closeTs < t.openTs) {
      exitBefore++;
      violations.push({
        tradeId: t.tradeId,
        violationType: 'EXIT_BEFORE_ENTRY',
        details: `closeTs (${t.closeTs}) < openTs (${t.openTs})`,
      });
    }
  }

  if (violations.length > 0) {
    blockingReasons.push(`TEMPORAL_LEAKAGE_DETECTED (${violations.length} violation(s))`);
    warnings.push('Look-ahead or causal timestamp violation detected: results must NOT be promoted.');
  }

  return buildEngineEnvelope({
    engineId: 'ENGINE_020',
    engineCode: 'ENG-020',
    engineName: 'Look-Ahead & Temporal Leakage Audit Engine',
    status: violations.length > 0 ? 'BLOCKED' : 'CALCULATED',
    unit: 'Violation Count',
    dataBasis: 'NA',
    sampleSize: n,
    formulaDescription: 'Strict Point-in-Time invariant: featureAvailableTs <= signalTs <= openTs <= closeTs',
    assumptions: [],
    edgeCasesTriggered: edgeCases,
    warnings,
    blockingReasons,
    metrics: {
      tradesAudited: n,
      violationsCount: violations.length,
      leakageFreeVerified: violations.length === 0,
      featureAfterSignalCount: fAfterS,
      signalAfterEntryCount: sAfterE,
      exitBeforeEntryCount: exitBefore,
      violations: violations.slice(0, 50),
    },
  });
}
