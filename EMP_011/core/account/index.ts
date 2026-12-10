/**
 * ENG-001 – Account Configuration Intelligence & Cent Account Normalization
 * Never assumes a universal Cent account conversion.
 * Until actual broker evidence confirms the convention: ACCOUNT_SPECIFICATION_UNVERIFIED.
 */
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  AccountVerificationStatus,
  EngineExecutionResult,
} from '../../shared/types/index.ts';
import { D } from '../formulas/index.ts';

export interface AccountNormalizedResult {
  validated: boolean;
  verificationStatus: AccountVerificationStatus;
  accountCurrency: string;
  displayCurrency: string;
  displayUnit: string;
  moneyScale: string | null;
  brokerAccountType: string;
  baseBalance: string | null;
  baseEquity: string | null;
  baseFreeMargin: string | null;
  baseUsedMargin: string | null;
  equityConsistent: boolean;
  equityDelta: string;
  missingFields: string[];
  snapshotTimestampUtc: string;
}

export function runEng001AccountConfiguration(
  account: AccountProfileSnapshot | null
): EngineExecutionResult<AccountNormalizedResult> {
  const now = new Date().toISOString();
  if (!account) {
    return {
      engineId: 'ENG-001',
      engineName: 'Account Configuration Intelligence',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors: ['ACCOUNT_DATA_MISSING: No account snapshot available.'],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        validated: false,
        verificationStatus: 'INVALID',
        accountCurrency: '',
        displayCurrency: '',
        displayUnit: '',
        moneyScale: null,
        brokerAccountType: 'UNKNOWN',
        baseBalance: null,
        baseEquity: null,
        baseFreeMargin: null,
        baseUsedMargin: null,
        equityConsistent: false,
        equityDelta: '0',
        missingFields: ['accountSnapshot'],
        snapshotTimestampUtc: now,
      },
    };
  }

  const missingFields: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!account.accountCurrency?.trim()) missingFields.push('accountCurrency');
  if (!account.displayCurrency?.trim()) missingFields.push('displayCurrency');
  if (!account.broker?.trim()) missingFields.push('broker');
  if (!account.platform?.trim()) missingFields.push('platform');
  if (!account.timestampUtc?.trim()) missingFields.push('timestampUtc');
  if (account.leverage <= 0) errors.push('INVALID_LEVERAGE: Leverage must be > 0.');

  let balanceD = D(0);
  let equityD = D(0);
  let creditD = D(0);
  let floatingD = D(0);
  let usedMarginD = D(0);
  let freeMarginD = D(0);

  try {
    balanceD = D(account.balance);
    equityD = D(account.equity);
    creditD = D(account.credit || '0');
    floatingD = D(account.floatingPnl || '0');
    usedMarginD = D(account.usedMargin);
    freeMarginD = D(account.freeMargin);
  } catch {
    errors.push('INVALID_NUMERIC_ACCOUNT_VALUES');
  }

  if (balanceD.lte(0)) {
    errors.push('INVALID_BALANCE: Account balance must be strictly > 0.');
  }
  if (equityD.lte(0)) {
    errors.push('INVALID_EQUITY: Account equity must be strictly > 0.');
  }

  // Check Equity consistency: Equity ≈ Balance + Credit + Floating P/L (tolerance 0.05)
  const expectedEquity = balanceD.add(creditD).add(floatingD);
  const equityDelta = equityD.sub(expectedEquity).abs();
  const equityConsistent = equityDelta.lte(D('0.05'));
  if (!equityConsistent) {
    errors.push(
      `EQUITY_INCONSISTENCY: Reported equity (${equityD.toFixed(2)}) differs from Balance+Credit+FloatingPnl (${expectedEquity.toFixed(2)}) by ${equityDelta.toFixed(2)}.`
    );
  }

  // Check Margin identity: Equity - UsedMargin ≈ FreeMargin (tolerance 0.05)
  const expectedFree = equityD.sub(usedMarginD);
  if (freeMarginD.sub(expectedFree).abs().gt(D('0.05'))) {
    warnings.push(
      `MARGIN_MISMATCH: FreeMargin (${freeMarginD.toFixed(2)}) differs from Equity-UsedMargin (${expectedFree.toFixed(2)}).`
    );
  }

  // Cent conversion verification: NEVER assume universal Cent scale
  let verificationStatus: AccountVerificationStatus = 'VERIFIED';
  let moneyScale: string | null = account.moneyScale;
  if (account.accountType === 'CENT') {
    if (!account.centConversionVerified || !account.moneyScale || D(account.moneyScale).lte(0)) {
      verificationStatus = 'ACCOUNT_SPECIFICATION_UNVERIFIED';
      moneyScale = null;
      errors.push(
        'ACCOUNT_SPECIFICATION_UNVERIFIED: Cent account moneyScale is not confirmed by verified broker metadata.'
      );
    }
  } else if (account.accountType === 'UNKNOWN') {
    verificationStatus = 'ACCOUNT_SPECIFICATION_UNVERIFIED';
    errors.push('ACCOUNT_SPECIFICATION_UNVERIFIED: Account type is UNKNOWN.');
  } else if (!moneyScale || D(moneyScale).lte(0)) {
    // Non-cent account requires explicit moneyScale='1' if explicitly provided, otherwise unverified
    verificationStatus = 'ACCOUNT_SPECIFICATION_UNVERIFIED';
    errors.push('ACCOUNT_SPECIFICATION_UNVERIFIED: Explicit moneyScale missing.');
  }

  if (missingFields.length > 0 || errors.length > 0) {
    if (verificationStatus === 'VERIFIED' && missingFields.length > 0) {
      verificationStatus = 'INVALID';
    }
  }

  const canScale = verificationStatus === 'VERIFIED' && moneyScale !== null && D(moneyScale).gt(0);
  const scaleD = canScale ? D(moneyScale!) : null;

  const validated = missingFields.length === 0 && errors.length === 0 && verificationStatus === 'VERIFIED';

  return {
    engineId: 'ENG-001',
    engineName: 'Account Configuration Intelligence',
    executedAtUtc: now,
    status: validated ? 'OK' : 'BLOCKED',
    warnings,
    errors: [
      ...errors,
      ...(missingFields.length > 0 ? [`MISSING_ACCOUNT_FIELDS: ${missingFields.join(', ')}`] : []),
    ],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      validated,
      verificationStatus,
      accountCurrency: account.accountCurrency,
      displayCurrency: account.displayCurrency,
      displayUnit: account.displayUnit,
      moneyScale,
      brokerAccountType: account.brokerAccountType,
      baseBalance: scaleD ? balanceD.div(scaleD).toFixed(4) : null,
      baseEquity: scaleD ? equityD.div(scaleD).toFixed(4) : null,
      baseFreeMargin: scaleD ? freeMarginD.div(scaleD).toFixed(4) : null,
      baseUsedMargin: scaleD ? usedMarginD.div(scaleD).toFixed(4) : null,
      equityConsistent,
      equityDelta: equityDelta.toFixed(4),
      missingFields,
      snapshotTimestampUtc: account.timestampUtc,
    },
  };
}
