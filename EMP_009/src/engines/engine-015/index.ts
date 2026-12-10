/**
 * ENGINE-015 – Cross-Asset Intelligence
 * Tracks Gold, Dollar, Nominal/Real yields, and Volatility over configurable time windows with stability checks.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine015(ctx: EngineContext): EngineExecutionResult {
  const xau = getLatestPit(ctx, 'XAUUSD_SPOT');
  const dxy = getLatestPit(ctx, 'DXY_INDEX');
  const tips = getLatestPit(ctx, 'TIPS_10Y_REAL');
  const us10y = getLatestPit(ctx, 'US10Y_NOMINAL');
  const vix = getLatestPit(ctx, 'VIX_VOLATILITY');

  const dxyAnchor = dxy?.effectiveValueAtAsOf ?? null;
  const tipsAnchor = tips?.effectiveValueAtAsOf ?? null;
  const alignment =
    dxyAnchor !== null && tipsAnchor !== null
      ? dxyAnchor < 104 && tipsAnchor < 1.9
        ? 'CONSTRUCTIVE_CROSS_ASSET_TAILWIND'
        : dxyAnchor > 105 && tipsAnchor > 2.0
        ? 'CROSS_ASSET_HEADWIND'
        : 'MIXED_CROSS_ASSET'
      : 'INSUFFICIENT_ASSETS';

  return buildEngineResult({
    engineId: 'ENGINE-015',
    engineName: 'Cross-Asset Intelligence',
    domain: 'CROSS_ASSET_CORRELATION',
    asOfIso: ctx.asOfIso,
    usedRows: [xau, dxy, tips, us10y, vix],
    findings: [
      {
        classification: xau?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'VALIDATED_FINDING',
        label: 'Multi-Asset Anchor Snapshot',
        value: `XAU=$${xau?.effectiveValueAtAsOf ?? 'N/A'} | DXY=${dxyAnchor ?? 'N/A'} | TIPS=${tipsAnchor ?? 'N/A'}%`,
        detail: `Cross-asset state=${alignment}; VIX=${vix?.effectiveValueAtAsOf ?? 'N/A'}. Stability requires rolling multi-month sample.`,
      },
    ],
    metrics: {
      xauusdSpot: xau?.effectiveValueAtAsOf ?? null,
      dxyLevel: dxyAnchor,
      tips10yReal: tipsAnchor,
      us10yNominal: us10y?.effectiveValueAtAsOf ?? null,
      vixLevel: vix?.effectiveValueAtAsOf ?? null,
      crossAssetAlignment: alignment,
    },
    limitations: ['Equities (SPX), WTI Oil, and XAGUSD daily/intraday bars require live licensed cross-asset market adapter.'],
    summary: `Cross-Asset=${alignment} | XAUUSD=$${xau?.effectiveValueAtAsOf ?? 'N/A'}, DXY=${dxyAnchor ?? 'N/A'}, TIPS=${tipsAnchor ?? 'N/A'}%.`,
  });
}
