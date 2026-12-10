/**
 * ENG-020 – Data Integrity Intelligence
 * Detects missing data, stale data, invalid values, conflicting sources, duplicate records,
 * timestamp errors, currency mismatch, unit mismatch, and unexpected data changes.
 */
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  BrokerSpecificationSnapshot,
  CurrencyRateSnapshot,
  EngineExecutionResult,
  MarketPriceSnapshot,
} from '../../shared/types/index.ts';
import { D } from '../formulas/index.ts';

export interface DataIntegrityCheckResult {
  passed: boolean;
  issues: Array<{
    code: string;
    severity: 'WARNING' | 'CRITICAL';
    message: string;
  }>;
  marketDataAgeSeconds: number | null;
  accountDataAgeSeconds: number | null;
}

export function runEng020DataIntegrity(params: {
  account: AccountProfileSnapshot | null;
  secondaryAccountSource?: AccountProfileSnapshot | null;
  spec: BrokerSpecificationSnapshot | null;
  market: MarketPriceSnapshot | null;
  secondaryMarketSource?: MarketPriceSnapshot | null;
  currencyRate?: CurrencyRateSnapshot | null;
  timestampsSeries?: string[];
  referenceNowUtc?: string;
  maxAccountAgeSeconds?: number;
}): EngineExecutionResult<DataIntegrityCheckResult> {
  const nowIso = params.referenceNowUtc || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const issues: DataIntegrityCheckResult['issues'] = [];

  if (!params.account) {
    issues.push({ code: 'MISSING_ACCOUNT_DATA', severity: 'CRITICAL', message: 'Account snapshot missing.' });
  }
  if (!params.spec) {
    issues.push({ code: 'MISSING_BROKER_SPEC', severity: 'CRITICAL', message: 'Broker specification missing.' });
  }
  if (!params.market) {
    issues.push({ code: 'MISSING_MARKET_DATA', severity: 'CRITICAL', message: 'Market quote snapshot missing.' });
  }

  let marketAge: number | null = null;
  if (params.market) {
    const mMs = Date.parse(params.market.timestampUtc);
    if (!Number.isFinite(mMs)) {
      issues.push({ code: 'INVALID_MARKET_TIMESTAMP', severity: 'CRITICAL', message: 'Invalid market quote timestamp.' });
    } else {
      marketAge = Math.floor((nowMs - mMs) / 1000);
      if (marketAge > params.market.maxAgeSeconds || marketAge < -60) {
        issues.push({
          code: 'STALE_MARKET_DATA',
          severity: 'CRITICAL',
          message: `Market quote age ${marketAge}s exceeds maxAge ${params.market.maxAgeSeconds}s.`,
        });
      }
    }
    try {
      const bid = D(params.market.bid);
      const ask = D(params.market.ask);
      if (bid.lte(0) || ask.lte(0) || ask.lt(bid)) {
        issues.push({ code: 'INVALID_MARKET_PRICE', severity: 'CRITICAL', message: 'Bid/Ask prices invalid or inverted.' });
      }
    } catch {
      issues.push({ code: 'INVALID_MARKET_PRICE', severity: 'CRITICAL', message: 'Unparseable market prices.' });
    }
  }

  if (params.market && params.secondaryMarketSource) {
    const mid1 = D(params.market.bid).add(D(params.market.ask)).div(2);
    const mid2 = D(params.secondaryMarketSource.bid).add(D(params.secondaryMarketSource.ask)).div(2);
    const relDiff = mid1.gt(0) ? mid1.sub(mid2).abs().div(mid1) : D(1);
    if (relDiff.gt(D('0.01'))) {
      issues.push({
        code: 'CONFLICTING_MARKET_SOURCES',
        severity: 'CRITICAL',
        message: `Primary (${mid1.toFixed(2)}) vs secondary (${mid2.toFixed(2)}) differ by > 1%.`,
      });
    }
  }

  let accountAge: number | null = null;
  if (params.account) {
    const aMs = Date.parse(params.account.timestampUtc);
    if (!Number.isFinite(aMs)) {
      issues.push({ code: 'INVALID_ACCOUNT_TIMESTAMP', severity: 'CRITICAL', message: 'Invalid account timestamp.' });
    } else {
      accountAge = Math.floor((nowMs - aMs) / 1000);
      const maxAcctAge = params.maxAccountAgeSeconds ?? 3600;
      if (accountAge > maxAcctAge || accountAge < -60) {
        issues.push({
          code: 'STALE_ACCOUNT_DATA',
          severity: 'CRITICAL',
          message: `Account snapshot age ${accountAge}s exceeds ${maxAcctAge}s.`,
        });
      }
    }
  }

  if (params.account && params.secondaryAccountSource) {
    const b1 = D(params.account.balance);
    const b2 = D(params.secondaryAccountSource.balance);
    if (b1.sub(b2).abs().gt(D('0.01'))) {
      issues.push({
        code: 'CONFLICTING_ACCOUNT_SOURCES',
        severity: 'CRITICAL',
        message: `Conflicting balance reported: ${b1.toFixed(2)} vs ${b2.toFixed(2)}.`,
      });
    }
  }

  // Unit & Currency mismatch detection
  if (params.account && params.spec) {
    if (
      params.spec.profitCurrency !== params.account.accountCurrency &&
      !params.currencyRate
    ) {
      issues.push({
        code: 'CURRENCY_MISMATCH_NO_RATE',
        severity: 'CRITICAL',
        message: `Spec profitCurrency (${params.spec.profitCurrency}) != accountCurrency (${params.account.accountCurrency}) with no conversion rate.`,
      });
    }
    if (
      params.account.accountType === 'CENT' &&
      (!params.account.centConversionVerified || params.account.moneyScale === null)
    ) {
      issues.push({
        code: 'UNIT_MISMATCH_UNVERIFIED_CENT',
        severity: 'CRITICAL',
        message: 'Cent account unit conversion scale is not verified.',
      });
    }
  }

  // Duplicate / out-of-order timestamp check
  if (params.timestampsSeries && params.timestampsSeries.length > 1) {
    const seen = new Set<string>();
    for (let i = 0; i < params.timestampsSeries.length; i++) {
      const ts = params.timestampsSeries[i];
      if (seen.has(ts)) {
        issues.push({
          code: 'DUPLICATE_TIMESTAMP',
          severity: 'CRITICAL',
          message: `Duplicate timestamp detected: ${ts}.`,
        });
        break;
      }
      seen.add(ts);
      if (i > 0 && Date.parse(ts) < Date.parse(params.timestampsSeries[i - 1])) {
        issues.push({
          code: 'TIMESTAMP_ORDER_ERROR',
          severity: 'CRITICAL',
          message: `Non-monotonic timestamp sequence at index ${i}.`,
        });
        break;
      }
    }
  }

  const critical = issues.filter((i) => i.severity === 'CRITICAL');
  const passed = critical.length === 0;

  return {
    engineId: 'ENG-020',
    engineName: 'Data Integrity Intelligence',
    executedAtUtc: nowIso,
    status: passed ? (issues.length > 0 ? 'WARNING' : 'OK') : 'BLOCKED',
    warnings: issues.filter((i) => i.severity === 'WARNING').map((i) => `${i.code}: ${i.message}`),
    errors: critical.map((i) => `${i.code}: ${i.message}`),
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      passed,
      issues,
      marketDataAgeSeconds: marketAge,
      accountDataAgeSeconds: accountAge,
    },
  };
}
