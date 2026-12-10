/**
 * ENGINE-010 – Investment Flow Intelligence
 * Monitors Gold ETF tonnage holdings & flows preserving official provider and publication timestamps.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine010(ctx: EngineContext): EngineExecutionResult {
  const etf = getLatestPit(ctx, 'ETF_GOLD_HOLDINGS');
  const etfSeries = getPitSeries(ctx, 'ETF_GOLD_HOLDINGS');
  const netFlow =
    etfSeries.length >= 2
      ? Number((etfSeries[etfSeries.length - 1].effectiveValueAtAsOf - etfSeries[etfSeries.length - 2].effectiveValueAtAsOf).toFixed(2))
      : 0;

  return buildEngineResult({
    engineId: 'ENGINE-010',
    engineName: 'Investment Flow Intelligence',
    domain: 'GOLD_ETF_FLOWS',
    asOfIso: ctx.asOfIso,
    usedRows: [etf],
    findings: [
      {
        classification: etf?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Official ETF Tonnage & Provider Timestamp',
        value: etf ? `${etf.effectiveValueAtAsOf.toFixed(2)} tonnes` : 'UNAVAILABLE',
        detail: etf ? `Source=${etf.sourceId}, Pub=${etf.publicationTimestamp}, Net Δ=${netFlow}t` : 'No ETF holdings record',
      },
    ],
    metrics: {
      etfHoldingsTonnes: etf?.effectiveValueAtAsOf ?? null,
      recentNetFlowTonnes: netFlow,
      providerSourceId: etf?.sourceId ?? null,
      publicationTimestamp: etf?.publicationTimestamp ?? null,
    },
    limitations: ['Daily GLD/IAU CSV holdings sync is NOT_CONNECTED while OFFLINE_BUILD_MODE = true.'],
    summary: `ETF Holdings=${etf?.effectiveValueAtAsOf ?? 'N/A'} tonnes (Net Δ=${netFlow}t).`,
  });
}
