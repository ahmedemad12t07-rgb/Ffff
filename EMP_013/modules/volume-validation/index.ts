/**
 * ENG-007 – Volume & Lot Validator
 * Validates ContractSpecification completeness (no assumed numbers) and exact Decimal lot step compliance.
 * Never determines strategy lot sizes (EMP-011 domain).
 */
import type { ContractSpecification, EngineEnvelope, ExecutionFill, OrderRecord } from '../../types/index.ts';
import { isVolumeStepAligned } from '../../utils/decimal.ts';
import { buildEngineEnvelope } from '../envelope.ts';

export function validateContractSpecification(spec: Partial<ContractSpecification>): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (spec.symbol !== 'XAUUSD') errors.push('SYMBOL_MUST_BE_XAUUSD');
  if (!spec.contractSize || spec.contractSize <= 0) errors.push('MISSING_CONTRACT_SIZE');
  if (!spec.tickSize || spec.tickSize <= 0) errors.push('MISSING_TICK_SIZE');
  if (!spec.tickValue || spec.tickValue <= 0) errors.push('MISSING_TICK_VALUE');
  if (spec.digits === undefined || spec.digits < 0) errors.push('MISSING_DIGITS');
  if (!spec.minVolume || spec.minVolume <= 0) errors.push('MISSING_MIN_VOLUME');
  if (!spec.maxVolume || spec.maxVolume < (spec.minVolume ?? 0)) errors.push('INVALID_MAX_VOLUME');
  if (!spec.volumeStep || spec.volumeStep <= 0) errors.push('MISSING_VOLUME_STEP');
  if (!spec.accountCurrency || spec.accountCurrency.trim().length < 3) errors.push('MISSING_ACCOUNT_CURRENCY');
  if (!spec.profitCalcRules || spec.profitCalcRules.trim().length < 3) errors.push('MISSING_PROFIT_CALC_RULES');
  if (!spec.marginRequirementInitialPct || spec.marginRequirementInitialPct <= 0) errors.push('MISSING_MARGIN_RULES');
  if (!spec.tradingSessions || spec.tradingSessions.trim().length < 3) errors.push('MISSING_TRADING_SESSIONS');
  if (!spec.isVerified) errors.push('SPEC_NOT_VERIFIED_FROM_BROKER_OR_APPROVED_CONFIG');
  return { isValid: errors.length === 0, errors };
}

export function validateOrderVolume(
  requestedVolume: number,
  spec: ContractSpecification | null
): { valid: boolean; reason: string | null } {
  if (!spec) return { valid: false, reason: 'ERR_MISSING_CONTRACT_SPEC: Spec not registered.' };
  const specCheck = validateContractSpecification(spec);
  if (!specCheck.isValid) {
    return {
      valid: false,
      reason: `ERR_INVALID_CONTRACT_SPEC: ${specCheck.errors.join(', ')}`,
    };
  }
  const stepCheck = isVolumeStepAligned(requestedVolume, spec.minVolume, spec.maxVolume, spec.volumeStep);
  return { valid: stepCheck.valid, reason: stepCheck.reason ?? null };
}

export function evaluatePortfolioVolumeIntegrity(
  orders: OrderRecord[],
  fills: ExecutionFill[],
  specsById: Map<string, ContractSpecification>
): EngineEnvelope<{
  checkedOrders: number;
  invalidOrders: string[];
  overfilledOrders: string[];
  unverifiedSpecOrders: string[];
}> {
  const errors: string[] = [];
  const invalidOrders: string[] = [];
  const overfilledOrders: string[] = [];
  const unverifiedSpecOrders: string[] = [];

  for (const o of orders) {
    const spec = specsById.get(o.specId) ?? null;
    if (!spec || !spec.isVerified) {
      unverifiedSpecOrders.push(o.orderId);
      errors.push(`Order ${o.orderId} references missing or unverified contract spec ${o.specId}.`);
    } else {
      const chk = validateOrderVolume(o.requestedVolume, spec);
      if (!chk.valid) {
        invalidOrders.push(o.orderId);
        errors.push(`Order ${o.orderId} volume invalid: ${chk.reason}`);
      }
    }

    const orderFills = fills.filter((f) => f.orderId === o.orderId);
    const totalFilled = orderFills.reduce((s, f) => s + f.fillVolume, 0);
    if (totalFilled - o.requestedVolume > 1e-6) {
      overfilledOrders.push(o.orderId);
      errors.push(`Overfill detected on order ${o.orderId}: filled ${totalFilled} > requested ${o.requestedVolume}.`);
    }
  }

  return buildEngineEnvelope({
    engineCode: 'ENG-007',
    engineId: 'VOLUME_LOT_VALIDATOR',
    status: errors.length > 0 ? 'BLOCKED' : 'SUCCESS',
    validationPassed: errors.length === 0,
    errors,
    metrics: {
      checkedOrders: orders.length,
      invalidOrders,
      overfilledOrders,
      unverifiedSpecOrders,
    },
  });
}
