/**
 * ENGINE-004 – US Dollar Intelligence
 * Analyzes DXY level, momentum, rate differential anchor, and USD pressure on XAUUSD.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine004(ctx: EngineContext): EngineExecutionResult {
  const dxySeries = getPitSeries(ctx, 'DXY_INDEX');
  const latestDxy = getLatestPit(ctx, 'DXY_INDEX');
  const us2y = getLatestPit(ctx, 'US2Y_NOMINAL');
  const ecb = getLatestPit(ctx, 'ECB_DFR_RATE');

  const dxyPctChange =
    dxySeries.length >= 2
      ? Number(
          (((dxySeries[dxySeries.length - 1].effectiveValueAtAsOf - dxySeries[dxySeries.length - 2].effectiveValueAtAsOf) /
            dxySeries[dxySeries.length - 2].effectiveValueAtAsOf) *
            100).toFixed(2)
        )
      : null;

  const rateDiffBps = us2y && ecb ? Math.round((us2y.effectiveValueAtAsOf - ecb.effectiveValueAtAsOf) * 100) : null;
  const condition =
    dxyPctChange === null ? 'UNKNOWN' : dxyPctChange <= -0.5 ? 'USD_SOFTENING_GOLD_TAILWIND' : dxyPctChange >= 0.5 ? 'USD_STRENGTHENING_GOLD_HEADWIND' : 'RANGE_BOUND';

  return buildEngineResult({
    engineId: 'ENGINE-004',
    engineName: 'US Dollar Intelligence',
    domain: 'US_DOLLAR_FX',
    asOfIso: ctx.asOfIso,
    usedRows: [latestDxy, us2y, ecb],
    findings: [
      {
        classification: latestDxy?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'DXY Spot & Momentum',
        value: latestDxy ? `${latestDxy.effectiveValueAtAsOf.toFixed(2)} (${dxyPctChange ?? 0}%)` : 'UNAVAILABLE',
        detail: `USD condition classified as ${condition}.`,
      },
      {
        classification: 'VALIDATED_FINDING',
        label: 'US2Y vs ECB Policy Rate Differential',
        value: rateDiffBps !== null ? `${rateDiffBps} bps` : 'UNAVAILABLE',
        detail: 'Cross-currency yield spread anchoring DXY carry demand.',
      },
    ],
    metrics: {
      dxyLevel: latestDxy?.effectiveValueAtAsOf ?? null,
      dxyMomentumPct: dxyPctChange,
      usEcbRateDiffBps: rateDiffBps,
      usdCondition: condition,
    },
    limitations: ['Real-time intraday DXY tick feed requires licensed provider when OFFLINE_BUILD_MODE = false.'],
    summary: `DXY=${latestDxy?.effectiveValueAtAsOf ?? 'N/A'} (${dxyPctChange ?? 'N/A'}%), USD Condition=${condition}.`,
  });
}
