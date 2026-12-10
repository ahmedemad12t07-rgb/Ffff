/**
 * ENGINE-005 – Inflation Intelligence
 * Evaluates CPI, Core PCE, Breakeven Inflation Expectations, persistence, and revision tracking.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine005(ctx: EngineContext): EngineExecutionResult {
  const cpiSeries = getPitSeries(ctx, 'CPI_YOY');
  const latestCpi = getLatestPit(ctx, 'CPI_YOY');
  const pce = getLatestPit(ctx, 'CORE_PCE_YOY');
  const bei = getLatestPit(ctx, 'BEI_10Y_INF_EXP');

  const cpiDelta =
    cpiSeries.length >= 2
      ? Number((cpiSeries[cpiSeries.length - 1].effectiveValueAtAsOf - cpiSeries[cpiSeries.length - 2].effectiveValueAtAsOf).toFixed(2))
      : null;

  const regime =
    latestCpi === null
      ? 'UNKNOWN'
      : latestCpi.effectiveValueAtAsOf > 3.0
      ? 'ELEVATED_PERSISTENT'
      : cpiDelta !== null && cpiDelta < 0
      ? 'GRADUAL_DISINFLATION_ABOVE_TARGET'
      : 'MODERATE_STICKY';

  return buildEngineResult({
    engineId: 'ENGINE-005',
    engineName: 'Inflation Intelligence',
    domain: 'INFLATION_DYNAMICS',
    asOfIso: ctx.asOfIso,
    usedRows: [latestCpi, pce, bei],
    findings: [
      {
        classification: latestCpi?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'CPI YoY / Core PCE YoY',
        value: `${latestCpi?.effectiveValueAtAsOf ?? 'N/A'}% / ${pce?.effectiveValueAtAsOf ?? 'N/A'}%`,
        detail: `Observation Period: ${latestCpi?.observationPeriod ?? 'N/A'}; Known Revisions: ${latestCpi?.revisionCountKnownAtAsOf ?? 0}.`,
      },
      {
        classification: 'HYPOTHESIS',
        label: 'Inflation Regime & Gold Nuance',
        value: regime,
        detail: 'Inflation affects gold ambiguously: sticky inflation can prompt hawkish Fed real-yield repricing unless stagflationary.',
      },
    ],
    metrics: {
      cpiYoY: latestCpi?.effectiveValueAtAsOf ?? null,
      corePceYoY: pce?.effectiveValueAtAsOf ?? null,
      breakeven10y: bei?.effectiveValueAtAsOf ?? null,
      cpiDeltaPctPts: cpiDelta,
      inflationRegime: regime,
    },
    limitations: ['BLS/BEA adapters are NOT_CONNECTED in OFFLINE_BUILD_MODE; revision history preserved on PIT records.'],
    summary: `CPI YoY=${latestCpi?.effectiveValueAtAsOf ?? 'N/A'}% (Δ=${cpiDelta ?? 'N/A'}), Core PCE=${pce?.effectiveValueAtAsOf ?? 'N/A'}% (${regime}).`,
  });
}
