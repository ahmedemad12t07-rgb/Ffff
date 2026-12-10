/**
 * ENGINE-003 – Real Yield Intelligence
 * Tracks nominal yields, inflation expectations, observed TIPS real yields, and derived real-yield estimates.
 * RULE: NEVER label an estimated real yield as an official market observation.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine003(ctx: EngineContext): EngineExecutionResult {
  const tips = getLatestPit(ctx, 'TIPS_10Y_REAL');
  const tipsSeries = getPitSeries(ctx, 'TIPS_10Y_REAL');
  const us10y = getLatestPit(ctx, 'US10Y_NOMINAL');
  const bei = getLatestPit(ctx, 'BEI_10Y_INF_EXP');

  const observedTips = tips && !tips.isEstimate ? tips.effectiveValueAtAsOf : null;
  const derivedEstimate =
    us10y && bei ? Number((us10y.effectiveValueAtAsOf - bei.effectiveValueAtAsOf).toFixed(3)) : null;

  const deltaTipsBps =
    tipsSeries.length >= 2
      ? Math.round((tipsSeries[tipsSeries.length - 1].effectiveValueAtAsOf - tipsSeries[tipsSeries.length - 2].effectiveValueAtAsOf) * 100)
      : null;

  const regime =
    observedTips === null
      ? 'UNKNOWN'
      : deltaTipsBps !== null && deltaTipsBps < -10
      ? 'FALLING_REAL_YIELDS_GOLD_SUPPORTIVE'
      : observedTips > 2.0
      ? 'ELEVATED_RESTRICTIVE_REAL_YIELDS'
      : 'MODERATE_POSITIVE_REAL_YIELDS';

  return buildEngineResult({
    engineId: 'ENGINE-003',
    engineName: 'Real Yield Intelligence',
    domain: 'REAL_YIELDS_TIPS',
    asOfIso: ctx.asOfIso,
    usedRows: [tips, us10y, bei],
    findings: [
      {
        classification: tips?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Observed 10Y TIPS Real Yield',
        value: observedTips !== null ? `${observedTips.toFixed(2)}%` : 'UNAVAILABLE',
        detail: tips ? `Recorded TIPS observation (${tips.dataStatus}); separated from derived estimates.` : 'Missing official TIPS series',
      },
      {
        classification: 'HYPOTHESIS',
        label: 'Derived Nominal-minus-Breakeven Estimate (EXPLICITLY LABELED ESTIMATE)',
        value: derivedEstimate !== null ? `${derivedEstimate.toFixed(2)}%` : 'UNAVAILABLE',
        detail: 'Derived estimate only (US10Y - 10Y Breakeven); NEVER labeled as an official TIPS observation.',
      },
    ],
    metrics: {
      observedTips10y: observedTips,
      derivedRealYieldEstimate: derivedEstimate,
      isDerivedLabeledAsEstimate: true,
      tipsDeltaBps: deltaTipsBps,
      breakevenInflation10y: bei?.effectiveValueAtAsOf ?? null,
      realYieldRegime: regime,
    },
    limitations: [
      'Derived nominal minus breakeven values are explicitly flagged as estimates and never promoted to official observations.',
    ],
    summary: `Observed 10Y TIPS=${observedTips ?? 'N/A'}% (Δ=${deltaTipsBps ?? 'N/A'} bps); Derived Estimate=${derivedEstimate ?? 'N/A'}% (${regime}).`,
  });
}
