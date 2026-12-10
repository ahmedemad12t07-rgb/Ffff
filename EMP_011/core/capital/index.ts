/**
 * ENG-003 – Capital Intelligence
 * Computes balance, equity, floating P/L, realized P/L, available capital, peak equity, and approved risk base.
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  EngineExecutionResult,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import { D } from '../formulas/index.ts';

export interface CapitalIntelligenceResult {
  balance: string;
  equity: string;
  floatingPnl: string;
  realizedPnlToday: string;
  availableCapital: string;
  capitalChangeAmount: string;
  capitalChangePct: string;
  peakEquity: string;
  currentEquity: string;
  capitalAllocationUsedPct: string;
  approvedRiskBase: string | null;
  riskBaseMode: string;
}

export function runEng003CapitalIntelligence(
  account: AccountProfileSnapshot | null,
  policy: RiskPolicyRecord | null
): EngineExecutionResult<CapitalIntelligenceResult> {
  const now = new Date().toISOString();
  if (!account) {
    return {
      engineId: 'ENG-003',
      engineName: 'Capital Intelligence',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors: ['ACCOUNT_MISSING_FOR_CAPITAL_ANALYSIS'],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        balance: '0',
        equity: '0',
        floatingPnl: '0',
        realizedPnlToday: '0',
        availableCapital: '0',
        capitalChangeAmount: '0',
        capitalChangePct: '0',
        peakEquity: '0',
        currentEquity: '0',
        capitalAllocationUsedPct: '0',
        approvedRiskBase: null,
        riskBaseMode: 'UNCONFIGURED',
      },
    };
  }

  const balance = D(account.balance);
  const equity = D(account.equity);
  const floating = D(account.floatingPnl || '0');
  const realized = D(account.realizedPnlToday || '0');
  const freeMargin = D(account.freeMargin);
  const usedMargin = D(account.usedMargin);
  const peakEquity = Decimal.max(D(account.peakEquity), equity);
  const dailyStart = D(account.dailyStartingEquity);

  const capitalChangeAmount = equity.sub(dailyStart);
  const capitalChangePct = dailyStart.gt(0)
    ? capitalChangeAmount.div(dailyStart).mul(100)
    : new Decimal(0);
  const capitalAllocationUsedPct = equity.gt(0)
    ? usedMargin.div(equity).mul(100)
    : new Decimal(0);

  let approvedRiskBase: string | null = null;
  let riskBaseMode = 'RISK_POLICY_NOT_CONFIGURED';
  const errors: string[] = [];

  if (!policy || policy.status !== 'APPROVED') {
    errors.push('RISK_POLICY_NOT_CONFIGURED: Cannot establish approved risk base without an approved policy.');
  } else {
    riskBaseMode = policy.riskBaseMode;
    if (policy.riskBaseMode === 'BALANCE') {
      approvedRiskBase = balance.toFixed(4);
    } else if (policy.riskBaseMode === 'EQUITY') {
      approvedRiskBase = equity.toFixed(4);
    } else {
      approvedRiskBase = Decimal.min(balance, equity).toFixed(4);
    }
  }

  return {
    engineId: 'ENG-003',
    engineName: 'Capital Intelligence',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : 'OK',
    warnings: [],
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      balance: balance.toFixed(4),
      equity: equity.toFixed(4),
      floatingPnl: floating.toFixed(4),
      realizedPnlToday: realized.toFixed(4),
      availableCapital: freeMargin.toFixed(4),
      capitalChangeAmount: capitalChangeAmount.toFixed(4),
      capitalChangePct: capitalChangePct.toFixed(4),
      peakEquity: peakEquity.toFixed(4),
      currentEquity: equity.toFixed(4),
      capitalAllocationUsedPct: capitalAllocationUsedPct.toFixed(4),
      approvedRiskBase,
      riskBaseMode,
    },
  };
}
