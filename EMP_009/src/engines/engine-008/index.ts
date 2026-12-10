/**
 * ENGINE-008 – Financial Conditions Intelligence
 * Tracks NFCI stress, liquidity backdrop, credit/funding conditions, and risk appetite.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine008(ctx: EngineContext): EngineExecutionResult {
  const nfci = getLatestPit(ctx, 'NFCI_STRESS');
  const vix = getLatestPit(ctx, 'VIX_VOLATILITY');

  const fciVal = nfci?.effectiveValueAtAsOf ?? null;
  const vixVal = vix?.effectiveValueAtAsOf ?? null;
  const condition =
    fciVal === null
      ? 'UNKNOWN'
      : fciVal > 0.2 || (vixVal !== null && vixVal > 28)
      ? 'TIGHTENING_FINANCIAL_STRESS'
      : fciVal < -0.1
      ? 'LOOSE_ACCOMMODATIVE_LIQUIDITY'
      : 'NEUTRAL_CONDITIONS';

  return buildEngineResult({
    engineId: 'ENGINE-008',
    engineName: 'Financial Conditions Intelligence',
    domain: 'FINANCIAL_CONDITIONS',
    asOfIso: ctx.asOfIso,
    usedRows: [nfci, vix],
    findings: [
      {
        classification: nfci?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'NFCI & Market Stress Gauge',
        value: `NFCI=${fciVal ?? 'N/A'} | VIX=${vixVal ?? 'N/A'}`,
        detail: `State=${condition}. Severe funding stress can trigger temporary gold cash-raising before safe-haven rebound.`,
      },
    ],
    metrics: {
      nfciZScore: fciVal,
      vixLevel: vixVal,
      financialConditionState: condition,
    },
    limitations: ['High-yield OAS credit spreads and SOFR/OIS funding spreads require live FRED adapter.'],
    summary: `Financial Conditions=${condition} (NFCI=${fciVal ?? 'N/A'}, VIX=${vixVal ?? 'N/A'}).`,
  });
}
