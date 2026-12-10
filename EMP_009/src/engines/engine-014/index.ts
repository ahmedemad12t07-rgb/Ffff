/**
 * ENGINE-014 – Geopolitical Transmission Intelligence
 * Evaluates trade conflicts, sanctions, regional tensions, energy disruption, and reserve diversification.
 * RULE: NEVER automatically classify every geopolitical event as bullish for gold (account for USD/liquidity squeezes!).
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine014(ctx: EngineContext): EngineExecutionResult {
  const gpr = getLatestPit(ctx, 'GPR_GEOPOLITICAL');
  const dxy = getLatestPit(ctx, 'DXY_INDEX');
  const nfci = getLatestPit(ctx, 'NFCI_STRESS');

  const gprLevel = gpr?.effectiveValueAtAsOf ?? null;
  const usdOffsetRisk = Boolean(dxy && dxy.effectiveValueAtAsOf > 105) || Boolean(nfci && nfci.effectiveValueAtAsOf > 0.25);

  // Explicit conditional classification — never blanket auto-bullish!
  let transmissionClass = 'NEUTRAL_LOW_TENSION';
  if (gprLevel === null) {
    transmissionClass = 'UNKNOWN';
  } else if (gprLevel >= 120 && usdOffsetRisk) {
    transmissionClass = 'MIXED_SAFE_HAVEN_VS_USD_LIQUIDITY_SQUEEZE';
  } else if (gprLevel >= 120) {
    transmissionClass = 'CONDITIONAL_SAFE_HAVEN_RISK_PREMIUM';
  }

  return buildEngineResult({
    engineId: 'ENGINE-014',
    engineName: 'Geopolitical Transmission Intelligence',
    domain: 'GEOPOLITICAL_RISK',
    asOfIso: ctx.asOfIso,
    usedRows: [gpr, dxy, nfci],
    findings: [
      {
        classification: 'HYPOTHESIS',
        label: 'Conditional Geopolitical Gold Transmission',
        value: `${transmissionClass} (GPR=${gprLevel ?? 'N/A'})`,
        detail: 'Never auto-classifies geopolitics as bullish: accounts for USD flight-to-cash and margin liquidity liquidation offsets.',
      },
    ],
    metrics: {
      geopoliticalRiskIndex: gprLevel,
      usdOrLiquidityOffsetActive: usdOffsetRisk,
      neverAutoBullishEnforced: true,
      transmissionClassification: transmissionClass,
    },
    limitations: ['Verified geopolitical headline integration with EMP-008 depends on live verified news streams.'],
    summary: `Geopolitical Transmission=${transmissionClass} (GPR=${gprLevel ?? 'N/A'}, USD Offset=${usdOffsetRisk}).`,
  });
}
