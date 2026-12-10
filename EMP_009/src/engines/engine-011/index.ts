/**
 * ENGINE-011 – COT Positioning Intelligence
 * Tracks CFTC Managed Money Net positioning.
 * RULE: NEVER use COT positioning before official Friday publication_timestamp / availability_timestamp!
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine011(ctx: EngineContext): EngineExecutionResult {
  const cot = getLatestPit(ctx, 'COT_MM_NET_POS');
  const cotSeries = getPitSeries(ctx, 'COT_MM_NET_POS');

  // Verify zero pre-publication leakage
  const pubLagRespected = cot ? Date.parse(cot.publicationTimestamp) <= Date.parse(ctx.asOfIso) : true;
  const netPos = cot && pubLagRespected ? cot.effectiveValueAtAsOf : null;
  const crowdedStatus =
    netPos === null ? 'UNAVAILABLE_BEFORE_PUBLICATION' : netPos > 220000 ? 'CROWDED_LONG_RISK' : netPos < 50000 ? 'LIGHT_POSITIONING' : 'BALANCED';

  return buildEngineResult({
    engineId: 'ENGINE-011',
    engineName: 'COT Positioning Intelligence',
    domain: 'CFTC_FUTURES_POSITIONING',
    asOfIso: ctx.asOfIso,
    usedRows: [cot],
    findings: [
      {
        classification: cot?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Managed Money Net Positioning (Publication-Lag Guarded)',
        value: netPos !== null ? `${netPos.toLocaleString('en-US')} contracts` : 'UNAVAILABLE_PRE_PUBLICATION',
        detail: cot
          ? `Report Date=${cot.observationPeriod} | Official Publication=${cot.publicationTimestamp} | LagGuarded=${pubLagRespected}`
          : 'Hidden or unavailable prior to official CFTC Friday release timestamp.',
      },
    ],
    metrics: {
      managedMoneyNetContracts: netPos,
      cotObservationCount: cotSeries.length,
      publicationLagRespected: pubLagRespected,
      positioningState: crowdedStatus,
    },
    limitations: ['CFTC Socrata API adapter is NOT_CONNECTED in OFFLINE_BUILD_MODE; Tuesday-to-Friday lag strictly enforced.'],
    summary: `COT Managed Money Net=${netPos ?? 'HIDDEN_UNTIL_PUBLICATION'} (${crowdedStatus}).`,
  });
}
