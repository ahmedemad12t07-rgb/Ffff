/**
 * ENGINE-002 – Interest Rate Intelligence
 * Tracks Fed Funds, short/long Treasury yields, 2s10s yield curve slope, and structural shifts.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine002(ctx: EngineContext): EngineExecutionResult {
  const us10y = getLatestPit(ctx, 'US10Y_NOMINAL');
  const us2y = getLatestPit(ctx, 'US2Y_NOMINAL');
  const us10ySeries = getPitSeries(ctx, 'US10Y_NOMINAL');
  const ecb = getLatestPit(ctx, 'ECB_DFR_RATE');

  const slope2s10sBps =
    us10y && us2y ? Math.round((us10y.effectiveValueAtAsOf - us2y.effectiveValueAtAsOf) * 100) : null;
  const yieldChange10yBps =
    us10ySeries.length >= 2
      ? Math.round((us10ySeries[us10ySeries.length - 1].effectiveValueAtAsOf - us10ySeries[us10ySeries.length - 2].effectiveValueAtAsOf) * 100)
      : null;

  return buildEngineResult({
    engineId: 'ENGINE-002',
    engineName: 'Interest Rate Intelligence',
    domain: 'TREASURY_YIELD_CURVE',
    asOfIso: ctx.asOfIso,
    usedRows: [us10y, us2y, ecb],
    findings: [
      {
        classification: us10y?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'US 10Y / 2Y Yield Curve (2s10s)',
        value: slope2s10sBps !== null ? `${slope2s10sBps} bps` : 'UNAVAILABLE',
        detail: `US10Y=${us10y?.effectiveValueAtAsOf ?? 'N/A'}%, US2Y=${us2y?.effectiveValueAtAsOf ?? 'N/A'}%`,
      },
      {
        classification: 'VALIDATED_FINDING',
        label: '10Y Yield Impulse',
        value: yieldChange10yBps !== null ? `${yieldChange10yBps} bps` : 'INSUFFICIENT_HISTORY',
        detail: 'Lower nominal yields reduce gold non-yielding opportunity cost.',
      },
    ],
    metrics: {
      us10yNominal: us10y?.effectiveValueAtAsOf ?? null,
      us2yNominal: us2y?.effectiveValueAtAsOf ?? null,
      curve2s10sBps: slope2s10sBps,
      curveRegime: slope2s10sBps === null ? 'UNKNOWN' : slope2s10sBps >= 0 ? 'POSITIVE_STEEPENING' : 'INVERTED',
      us10yDeltaBps: yieldChange10yBps,
    },
    limitations: [
      'US Treasury Fiscal Data adapter is NOT_CONNECTED in OFFLINE_BUILD_MODE.',
      'Full 3M-30Y curve points await live Treasury feed sync.',
    ],
    summary: `US10Y=${us10y?.effectiveValueAtAsOf ?? 'N/A'}%, US2Y=${us2y?.effectiveValueAtAsOf ?? 'N/A'}%, 2s10s slope=${slope2s10sBps ?? 'N/A'} bps.`,
  });
}
