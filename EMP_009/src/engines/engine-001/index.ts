/**
 * ENGINE-001 – Federal Reserve Intelligence
 * Analyzes Fed rate decisions, statements/minutes posture, rate expectations, policy divergence,
 * and separates official FOMC decisions from market expectations/interpretations.
 */
import type { EngineExecutionResult } from '../../core/types.ts';
import { buildEngineResult, getLatestPit, getPitSeries, type EngineContext } from '../engineHelpers.ts';

export function runEngine001(ctx: EngineContext): EngineExecutionResult {
  const fedSeries = getPitSeries(ctx, 'FED_FUNDS_UPPER');
  const latestFed = getLatestPit(ctx, 'FED_FUNDS_UPPER');
  const us2y = getLatestPit(ctx, 'US2Y_NOMINAL');

  const currentFed = latestFed ? latestFed.effectiveValueAtAsOf : null;
  const prevFed = fedSeries.length >= 2 ? fedSeries[fedSeries.length - 2].effectiveValueAtAsOf : null;
  const policyStepBps = currentFed !== null && prevFed !== null ? Math.round((currentFed - prevFed) * 100) : null;
  const marketExpectationSpreadBps =
    currentFed !== null && us2y ? Math.round((us2y.effectiveValueAtAsOf - currentFed) * 100) : null;

  let stance = 'UNAVAILABLE';
  if (policyStepBps !== null) {
    stance = policyStepBps < 0 ? 'EASING_CYCLE' : policyStepBps > 0 ? 'TIGHTENING_CYCLE' : 'HOLD';
  }

  return buildEngineResult({
    engineId: 'ENGINE-001',
    engineName: 'Federal Reserve Intelligence',
    domain: 'MONETARY_POLICY_US',
    asOfIso: ctx.asOfIso,
    usedRows: [latestFed, us2y],
    findings: [
      {
        classification: latestFed ? (latestFed.isDemo ? 'UNCONFIRMED_INFORMATION' : 'FACT') : 'UNCONFIRMED_INFORMATION',
        label: 'Official Fed Funds Target Upper',
        value: currentFed !== null ? `${currentFed.toFixed(2)}%` : 'UNAVAILABLE',
        detail: latestFed ? `Official policy level as of ${latestFed.activeVintageAtAsOf} (${latestFed.dataStatus})` : 'No PIT release available',
      },
      {
        classification: 'HYPOTHESIS',
        label: 'Market Repricing Expectation (2Y minus Fed Funds)',
        value: marketExpectationSpreadBps !== null ? `${marketExpectationSpreadBps} bps` : 'UNAVAILABLE',
        detail: 'Separated strictly from official FOMC decision; negative spread signals market easing expectation.',
      },
    ],
    metrics: {
      officialFedFundsUpper: currentFed,
      policyStepBps,
      us2yImpliedRepricingBps: marketExpectationSpreadBps,
      policyStance: stance,
      fomcLiveMinutesConnected: false,
    },
    limitations: [
      'Live FOMC statement/minutes NLP ingestion is NOT_CONNECTED while OFFLINE_BUILD_MODE = true.',
      latestFed?.isDemo ? 'Currently evaluating explicitly tagged DEMO benchmark observations.' : 'Evaluating available PIT records.',
    ],
    summary: `Fed Funds Upper = ${currentFed ?? 'N/A'}% (${stance}); 2Y expectation repricing spread = ${marketExpectationSpreadBps ?? 'N/A'} bps.`,
  });
}
