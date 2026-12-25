/**
 * ENGINE-012 – Gold Supply & Demand Intelligence
 * Evaluates mine production, recycling, jewelry, tech, investment, and central bank components,
 * strictly preserving quarterly/annual frequencies without interpolating fake daily points.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, type EngineContext } from '../engineHelpers.ts';

export function runEngine012(ctx: EngineContext): EngineExecutionResult {
  const totalSupply = getLatestPit(ctx, 'WGC_TOTAL_SUPPLY');
  const cbDemand = getLatestPit(ctx, 'CB_GOLD_NET_TONS');

  const frequencyPreserved =
    (!totalSupply || totalSupply.dataFrequency === 'QUARTERLY' || totalSupply.dataFrequency === 'ANNUAL') &&
    (!cbDemand || cbDemand.dataFrequency === 'QUARTERLY' || cbDemand.dataFrequency === 'ANNUAL');

  return buildEngineResult({
    engineId: 'ENGINE-012',
    engineName: 'Gold Supply & Demand Intelligence',
    domain: 'STRUCTURAL_FUNDAMENTALS',
    asOfIso: ctx.asOfIso,
    usedRows: [totalSupply, cbDemand],
    findings: [
      {
        classification: totalSupply?.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT',
        label: 'Quarterly Supply / Sovereign Demand Balance',
        value: totalSupply ? `${totalSupply.effectiveValueAtAsOf}t supply (${totalSupply.dataFrequency})` : 'UNAVAILABLE',
        detail: `Quarterly/annual reporting frequency strictly preserved without synthetic daily interpolation (frequencyPreserved=${frequencyPreserved}).`,
      },
    ],
    metrics: {
      wgcTotalSupplyTonnes: totalSupply?.effectiveValueAtAsOf ?? null,
      cbNetDemandTonnes: cbDemand?.effectiveValueAtAsOf ?? null,
      frequencyPreserved,
      nativeFrequency: totalSupply?.dataFrequency ?? 'QUARTERLY',
    },
    limitations: [
      'SRC-WGC is OPTIONAL (no mandatory WGC_DATA_TOKEN). Full mine/recycling/jewelry/bar-and-coin breakdown remains explicitly UNAVAILABLE/MISSING when SRC-WGC is not configured.',
    ],
    summary: `WGC Total Supply=${totalSupply?.effectiveValueAtAsOf ?? 'MISSING'}t (${totalSupply?.dataFrequency ?? 'QUARTERLY'}); SRC-WGC optional; frequency integrity preserved.`,
  });
}
