/**
 * ENGINE-013 – Global Monetary Policy Intelligence
 * Compares major central banks (Fed vs ECB/global peers), policy differentials, and global liquidity divergence.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine013(ctx: EngineContext): EngineExecutionResult {
  const fed = getLatestPit(ctx, 'FED_FUNDS_UPPER');
  const ecb = getLatestPit(ctx, 'ECB_DFR_RATE');

  const diffBps = fed && ecb ? Math.round((fed.effectiveValueAtAsOf - ecb.effectiveValueAtAsOf) * 100) : null;
  const divergence =
    diffBps === null ? 'UNKNOWN' : diffBps > 150 ? 'US_RATE_PREMIUM_HIGH' : diffBps > 50 ? 'MODERATE_US_PREMIUM' : 'CONVERGING_GLOBAL_EASING';

  return buildEngineResult({
    engineId: 'ENGINE-013',
    engineName: 'Global Monetary Policy Intelligence',
    domain: 'GLOBAL_CENTRAL_BANKS',
    asOfIso: ctx.asOfIso,
    usedRows: [fed, ecb],
    findings: [
      {
        classification: fed?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Fed vs ECB Rate Differential',
        value: diffBps !== null ? `+${diffBps} bps (Fed - ECB)` : 'UNAVAILABLE',
        detail: `Global divergence state=${divergence}. Wide US rate differential strengthens USD carry unless offset by easing trajectory.`,
      },
    ],
    metrics: {
      fedFundsUpper: fed?.effectiveValueAtAsOf ?? null,
      ecbDepositRate: ecb?.effectiveValueAtAsOf ?? null,
      fedEcbDiffBps: diffBps,
      globalPolicyDivergence: divergence,
    },
    limitations: ['BoE, BoJ, and PBoC live policy endpoints remain NOT_CONNECTED under OFFLINE_BUILD_MODE.'],
    summary: `Global Policy Diff (Fed-ECB)=${diffBps ?? 'N/A'} bps (${divergence}).`,
  });
}
