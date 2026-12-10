/**
 * ENGINE-007 – Economic Growth Intelligence
 * Separates LEADING (ISM Mfg PMI) vs LAGGING (GDP QoQ SAAR) indicators and tracks recession/slowdown signals.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine007(ctx: EngineContext): EngineExecutionResult {
  const ism = getLatestPit(ctx, 'ISM_MFG_PMI');
  const gdp = getLatestPit(ctx, 'GDP_QOQ_SAAR');
  const claims = getLatestPit(ctx, 'INITIAL_CLAIMS');

  const leadingContraction = ism ? ism.effectiveValueAtAsOf < 50 : false;
  const laggingSlowdown = gdp ? gdp.effectiveValueAtAsOf < 2.0 : false;

  const growthState =
    !ism && !gdp
      ? 'UNKNOWN'
      : leadingContraction && laggingSlowdown
      ? 'SYNCHRONIZED_SLOWDOWN'
      : leadingContraction
      ? 'LEADING_CONTRACTION_WATCH'
      : 'EXPANSION';

  return buildEngineResult({
    engineId: 'ENGINE-007',
    engineName: 'Economic Growth Intelligence',
    domain: 'MACRO_GROWTH_CYCLE',
    asOfIso: ctx.asOfIso,
    usedRows: [ism, gdp, claims],
    findings: [
      {
        classification: ism?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Leading Indicator (ISM Manufacturing PMI)',
        value: ism ? `${ism.effectiveValueAtAsOf.toFixed(1)}` : 'UNAVAILABLE',
        detail: leadingContraction ? 'Below 50 threshold (manufacturing contraction signal).' : 'Above 50 expansion threshold.',
      },
      {
        classification: gdp?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Lagging Indicator (Real GDP QoQ SAAR)',
        value: gdp ? `${gdp.effectiveValueAtAsOf.toFixed(2)}%` : 'UNAVAILABLE',
        detail: 'Explicitly separated from leading indicators to prevent timing confusion.',
      },
    ],
    metrics: {
      leadingIsmMfgPmi: ism?.effectiveValueAtAsOf ?? null,
      laggingGdpQoqSaar: gdp?.effectiveValueAtAsOf ?? null,
      leadingContractionFlag: leadingContraction,
      growthRegime: growthState,
    },
    limitations: ['ISM Services, Industrial Production, and Retail Sales await live FRED/BEA ingestion.'],
    summary: `Growth=${growthState} | Leading ISM=${ism?.effectiveValueAtAsOf ?? 'N/A'} | Lagging GDP=${gdp?.effectiveValueAtAsOf ?? 'N/A'}%.`,
  });
}
