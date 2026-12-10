/**
 * ENG-010 – Margin Intelligence
 * Uses strictly verified broker margin specifications; never treats approximate guesses as verified requirements.
 */
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import { D, f015FreeMargin, f016UsedMargin, f017MarginLevelPct, f018MarginUtilizationPct } from '../formulas/index.ts';

export interface MarginIntelligenceResult {
  valid: boolean;
  usedMarginCurrent: string;
  freeMarginCurrent: string;
  marginLevelCurrentPct: string | null;
  marginUtilizationCurrentPct: string;
  proposedTradeRequiredMargin: string;
  estimatedPostTradeUsedMargin: string;
  estimatedPostTradeFreeMargin: string;
  estimatedPostTradeMarginLevelPct: string | null;
  estimatedPostTradeUtilizationPct: string;
  marginBufferAmount: string;
  marginStressAt2xRequired: string;
  marginSafe: boolean;
  zeroUsedMarginExplicit: boolean;
}

export function runEng010MarginIntelligence(params: {
  account: AccountProfileSnapshot;
  spec: BrokerSpecificationSnapshot | null;
  policy: RiskPolicyRecord | null;
  proposedVolumeLots: string;
  entryPrice: string;
  marginConversionRate?: string;
}): EngineExecutionResult<MarginIntelligenceResult> {
  const now = new Date().toISOString();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!params.spec || !params.spec.verified) {
    errors.push('MARGIN_SPECIFICATION_MISSING: Verified broker margin specification is required.');
  }

  const equity = D(params.account.equity);
  const currentUsed = D(params.account.usedMargin);
  const currentFree = f015FreeMargin(equity, currentUsed);
  const zeroUsedMarginExplicit = currentUsed.eq(0);
  const currentLevel = f017MarginLevelPct(equity, currentUsed);
  const currentUtil = equity.gt(0) ? f018MarginUtilizationPct(currentUsed, equity) : D(0);

  let proposedMargin = D(0);
  if (params.spec) {
    try {
      proposedMargin = f016UsedMargin({
        mode: params.spec.marginRequirementMode,
        lots: params.proposedVolumeLots,
        contractSize: params.spec.contractSize,
        price: params.entryPrice,
        rateOrLeverage: params.spec.marginRateOrLeverage,
        conversionRate: params.marginConversionRate ?? '1',
        fixedPerLot: params.spec.initialMarginPerLot,
      });
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'MARGIN_CALCULATION_ERROR');
    }
  }

  const postUsed = currentUsed.add(proposedMargin);
  const postFree = f015FreeMargin(equity, postUsed);
  const postLevel = f017MarginLevelPct(equity, postUsed);
  const postUtil = equity.gt(0) ? f018MarginUtilizationPct(postUsed, equity) : D(100);

  let marginBuffer = postFree;
  if (params.policy) {
    const minFree = D(params.policy.minFreeMarginAmount);
    const maxUtil = D(params.policy.maxMarginUtilizationPct);
    const minLevel = D(params.policy.minMarginLevelPct);

    marginBuffer = postFree.sub(minFree);
    if (postFree.lt(minFree)) {
      errors.push(
        `INSUFFICIENT_FREE_MARGIN: Post-trade free margin (${postFree.toFixed(2)}) < minimum policy requirement (${minFree.toFixed(2)}).`
      );
    }
    if (postUtil.gt(maxUtil)) {
      errors.push(
        `MARGIN_UTILIZATION_BREACH: Post-trade utilization (${postUtil.toFixed(2)}%) > max (${maxUtil.toFixed(2)}%).`
      );
    }
    if (postLevel !== null && postLevel.lt(minLevel)) {
      errors.push(
        `MARGIN_LEVEL_DANGER: Post-trade margin level (${postLevel.toFixed(2)}%) < minimum policy threshold (${minLevel.toFixed(2)}%).`
      );
    }
  } else {
    warnings.push('RISK_POLICY_NOT_CONFIGURED: Policy margin thresholds unavailable.');
  }

  if (zeroUsedMarginExplicit) {
    warnings.push('ZERO_USED_MARGIN: Current margin level explicitly null (no active margin locked).');
  }

  const marginStressAt2x = currentUsed.add(proposedMargin.mul(2));
  const marginSafe = errors.length === 0 && postFree.gt(0);

  return {
    engineId: 'ENG-010',
    engineName: 'Margin Intelligence',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'OK',
    warnings,
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      valid: errors.length === 0,
      usedMarginCurrent: currentUsed.toFixed(4),
      freeMarginCurrent: currentFree.toFixed(4),
      marginLevelCurrentPct: currentLevel ? currentLevel.toFixed(2) : null,
      marginUtilizationCurrentPct: currentUtil.toFixed(4),
      proposedTradeRequiredMargin: proposedMargin.toFixed(4),
      estimatedPostTradeUsedMargin: postUsed.toFixed(4),
      estimatedPostTradeFreeMargin: postFree.toFixed(4),
      estimatedPostTradeMarginLevelPct: postLevel ? postLevel.toFixed(2) : null,
      estimatedPostTradeUtilizationPct: postUtil.toFixed(4),
      marginBufferAmount: marginBuffer.toFixed(4),
      marginStressAt2xRequired: marginStressAt2x.toFixed(4),
      marginSafe,
      zeroUsedMarginExplicit,
    },
  };
}
