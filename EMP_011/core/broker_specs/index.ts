/**
 * ENG-002 – Broker Specification Intelligence
 * Validates contract size, tick size, tick value, volume step/limits, margin & cost specs.
 */
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type { BrokerSpecificationSnapshot, EngineExecutionResult } from '../../shared/types/index.ts';
import { D } from '../formulas/index.ts';

export interface BrokerSpecValidationResult {
  valid: boolean;
  symbol: string;
  version: string;
  source: string;
  verificationTimestampUtc: string;
  missingFields: string[];
  hasNonlinearCommission: boolean;
  spec: BrokerSpecificationSnapshot | null;
}

export function runEng002BrokerSpecification(
  spec: BrokerSpecificationSnapshot | null,
  requiredSymbol?: string
): EngineExecutionResult<BrokerSpecValidationResult> {
  const now = new Date().toISOString();
  if (!spec) {
    return {
      engineId: 'ENG-002',
      engineName: 'Broker Specification Intelligence',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors: ['BROKER_SPEC_MISSING: No verified broker specification loaded.'],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        valid: false,
        symbol: requiredSymbol || '',
        version: '',
        source: '',
        verificationTimestampUtc: '',
        missingFields: ['brokerSpecification'],
        hasNonlinearCommission: false,
        spec: null,
      },
    };
  }

  const missingFields: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!spec.symbol?.trim()) missingFields.push('symbol');
  if (!spec.profitCurrency?.trim()) missingFields.push('profitCurrency');
  if (!spec.marginCurrency?.trim()) missingFields.push('marginCurrency');
  if (!spec.contractCurrency?.trim()) missingFields.push('contractCurrency');
  if (!spec.source?.trim()) missingFields.push('source');
  if (!spec.version?.trim()) missingFields.push('version');

  if (requiredSymbol && spec.symbol !== requiredSymbol) {
    errors.push(`SYMBOL_MISMATCH: Expected ${requiredSymbol}, specification is for ${spec.symbol}.`);
  }

  if (!spec.verified) {
    errors.push('BROKER_SPEC_UNVERIFIED: Broker specification is not marked verified.');
  }

  try {
    if (D(spec.contractSize).lte(0)) errors.push('INVALID_CONTRACT_SIZE');
    if (D(spec.tickSize).lte(0)) errors.push('INVALID_TICK_SIZE');
    if (D(spec.tickValue).lte(0)) errors.push('INVALID_TICK_VALUE');
    if (D(spec.minVolume).lte(0)) errors.push('INVALID_MIN_VOLUME');
    if (D(spec.maxVolume).lt(D(spec.minVolume))) errors.push('INVALID_MAX_VOLUME');
    if (D(spec.volumeStep).lte(0)) errors.push('INVALID_VOLUME_STEP');
    if (D(spec.marginRateOrLeverage).lte(0)) errors.push('INVALID_MARGIN_REQUIREMENT');
    if (spec.marginRequirementMode === 'FIXED_PER_LOT' && (!spec.initialMarginPerLot || D(spec.initialMarginPerLot).lte(0))) {
      errors.push('MISSING_FIXED_MARGIN_PER_LOT');
    }
  } catch {
    errors.push('INVALID_BROKER_NUMERIC_FIELDS');
  }

  if (!spec.tradingSessions || spec.tradingSessions.length === 0) {
    warnings.push('TRADING_SESSIONS_EMPTY');
  }

  const hasNonlinearCommission =
    spec.commissionModel === 'FIXED_PER_TRADE' || spec.commissionModel === 'TIERED';

  const valid = missingFields.length === 0 && errors.length === 0;

  return {
    engineId: 'ENG-002',
    engineName: 'Broker Specification Intelligence',
    executedAtUtc: now,
    status: valid ? (warnings.length > 0 ? 'WARNING' : 'OK') : 'BLOCKED',
    warnings,
    errors: [
      ...errors,
      ...(missingFields.length > 0 ? [`MISSING_BROKER_FIELDS: ${missingFields.join(', ')}`] : []),
    ],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      valid,
      symbol: spec.symbol,
      version: spec.version,
      source: spec.source,
      verificationTimestampUtc: spec.verificationTimestampUtc,
      missingFields,
      hasNonlinearCommission,
      spec,
    },
  };
}
