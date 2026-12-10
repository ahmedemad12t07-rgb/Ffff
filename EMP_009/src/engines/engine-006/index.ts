/**
 * ENGINE-006 – Employment Intelligence
 * Multi-indicator assessment: NFP, Unemployment Rate, and Initial Jobless Claims.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine006(ctx: EngineContext): EngineExecutionResult {
  const nfpSeries = getPitSeries(ctx, 'NFP_CHANGE');
  const nfp = getLatestPit(ctx, 'NFP_CHANGE');
  const unemp = getLatestPit(ctx, 'UNEMP_RATE');
  const claims = getLatestPit(ctx, 'INITIAL_CLAIMS');

  const nfpTrend =
    nfpSeries.length >= 2
      ? nfpSeries[nfpSeries.length - 1].effectiveValueAtAsOf - nfpSeries[nfpSeries.length - 2].effectiveValueAtAsOf
      : null;

  const laborCondition =
    nfp === null
      ? 'UNKNOWN'
      : nfp.effectiveValueAtAsOf < 140 || (unemp && unemp.effectiveValueAtAsOf >= 4.3)
      ? 'COOLING_LABOR_MARKET'
      : 'TIGHT_RESILIENT_LABOR';

  return buildEngineResult({
    engineId: 'ENGINE-006',
    engineName: 'Employment Intelligence',
    domain: 'US_LABOR_MARKET',
    asOfIso: ctx.asOfIso,
    usedRows: [nfp, unemp, claims],
    findings: [
      {
        classification: nfp?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Multi-Indicator Labor Snapshot',
        value: `NFP=${nfp?.effectiveValueAtAsOf ?? 'N/A'}K | U3=${unemp?.effectiveValueAtAsOf ?? 'N/A'}% | Claims=${claims?.effectiveValueAtAsOf ?? 'N/A'}K`,
        detail: `Condition: ${laborCondition}; NFP momentum=${nfpTrend ?? 'N/A'}K.`,
      },
    ],
    metrics: {
      nfpChangeK: nfp?.effectiveValueAtAsOf ?? null,
      nfpMomentumK: nfpTrend,
      unemploymentRatePct: unemp?.effectiveValueAtAsOf ?? null,
      initialClaimsK: claims?.effectiveValueAtAsOf ?? null,
      laborCondition,
    },
    limitations: ['AHE, Participation Rate, ECI, and JOLTS openings require live BLS/FRED series connection.'],
    summary: `Labor=${laborCondition} (NFP=${nfp?.effectiveValueAtAsOf ?? 'N/A'}K, Unemp=${unemp?.effectiveValueAtAsOf ?? 'N/A'}%, Claims=${claims?.effectiveValueAtAsOf ?? 'N/A'}K).`,
  });
}
