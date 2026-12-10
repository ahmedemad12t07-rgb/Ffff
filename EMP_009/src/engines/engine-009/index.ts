/**
 * ENGINE-009 – Central Bank Gold Demand Intelligence
 * Separates confirmed central-bank purchase data from estimates while preserving quarterly reporting provenance.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine009(ctx: EngineContext): EngineExecutionResult {
  const cbDemand = getLatestPit(ctx, 'CB_GOLD_NET_TONS');
  const confirmedTons = cbDemand && !cbDemand.isEstimate ? cbDemand.effectiveValueAtAsOf : null;
  const estimatedTons = cbDemand && cbDemand.isEstimate ? cbDemand.effectiveValueAtAsOf : null;

  return buildEngineResult({
    engineId: 'ENGINE-009',
    engineName: 'Central Bank Gold Demand Intelligence',
    domain: 'SOVEREIGN_RESERVES_GOLD',
    asOfIso: ctx.asOfIso,
    usedRows: [cbDemand],
    findings: [
      {
        classification: cbDemand?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Confirmed Sovereign Net Purchases (Latest Quarter)',
        value: confirmedTons !== null ? `${confirmedTons.toFixed(1)} tonnes` : 'NO_CONFIRMED_PRINT',
        detail: cbDemand
          ? `Period=${cbDemand.observationPeriod}, Frequency=${cbDemand.dataFrequency}, IsEstimate=${cbDemand.isEstimate}`
          : 'No central bank reserve report available',
      },
    ],
    metrics: {
      confirmedNetPurchasesTonnes: confirmedTons,
      estimatedNetPurchasesTonnes: estimatedTons,
      reportingFrequency: cbDemand?.dataFrequency ?? 'QUARTERLY',
      structuralSupportSignal: confirmedTons !== null && confirmedTons > 150 ? 'STRONG_STRUCTURAL_BID' : 'NEUTRAL',
    },
    limitations: ['Monthly IMF IFS / WGC reserve breakdowns require live WGC/Central Bank adapter connection.'],
    summary: `CB Net Gold Purchases=${confirmedTons ?? estimatedTons ?? 'N/A'} tonnes (Confirmed vs Estimate strictly separated).`,
  });
}
