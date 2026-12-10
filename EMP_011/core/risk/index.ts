/**
 * ENG-004 – Risk Budget Engine
 * ENG-008 – Total Risk Aggregation Engine
 * ENG-018 – Portfolio Risk Intelligence
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  BrokerSpecificationSnapshot,
  EngineExecutionResult,
  OpenPositionRecord,
  PendingOrderRecord,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import { D, f001RiskAmount, f002RiskPercentage, f004TickCount, f011TotalOpenRisk } from '../formulas/index.ts';

export interface RiskBudgetResult {
  policyConfigured: boolean;
  policyVersion: string;
  riskBase: string;
  perTradeRiskBudget: string;
  dailyRiskBudget: string;
  maxOpenRiskBudget: string;
  portfolioRiskBudget: string;
  remainingDailyRiskBudget: string;
}

export function runEng004RiskBudget(params: {
  account: AccountProfileSnapshot | null;
  policy: RiskPolicyRecord | null;
  requestedRiskPct?: string;
}): EngineExecutionResult<RiskBudgetResult> {
  const now = new Date().toISOString();
  if (!params.policy || params.policy.status !== 'APPROVED') {
    return {
      engineId: 'ENG-004',
      engineName: 'Risk Budget Engine',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors: ['RISK_POLICY_NOT_CONFIGURED: No approved risk policy is active.'],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        policyConfigured: false,
        policyVersion: 'NONE',
        riskBase: '0',
        perTradeRiskBudget: '0',
        dailyRiskBudget: '0',
        maxOpenRiskBudget: '0',
        portfolioRiskBudget: '0',
        remainingDailyRiskBudget: '0',
      },
    };
  }
  if (!params.account) {
    return {
      engineId: 'ENG-004',
      engineName: 'Risk Budget Engine',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors: ['ACCOUNT_MISSING_FOR_RISK_BUDGET'],
      formulaVersion: EMP011_IDENTITY.formulaVersion,
      data: {
        policyConfigured: true,
        policyVersion: params.policy.version,
        riskBase: '0',
        perTradeRiskBudget: '0',
        dailyRiskBudget: '0',
        maxOpenRiskBudget: '0',
        portfolioRiskBudget: '0',
        remainingDailyRiskBudget: '0',
      },
    };
  }

  const errors: string[] = [];
  const bal = D(params.account.balance);
  const eq = D(params.account.equity);
  const riskBase =
    params.policy.riskBaseMode === 'BALANCE'
      ? bal
      : params.policy.riskBaseMode === 'EQUITY'
      ? eq
      : Decimal.min(bal, eq);

  const effectiveTradePct = params.requestedRiskPct
    ? D(params.requestedRiskPct)
    : D(params.policy.riskPerTradePct);

  if (effectiveTradePct.gt(D(params.policy.riskPerTradePct))) {
    errors.push(
      `RISK_POLICY_VIOLATION: Requested risk (${effectiveTradePct.toFixed(2)}%) exceeds policy max (${params.policy.riskPerTradePct}%).`
    );
  }

  const perTradeBudget = f001RiskAmount(riskBase, Decimal.min(effectiveTradePct, D(params.policy.riskPerTradePct)));
  const dailyBudget = f001RiskAmount(riskBase, params.policy.dailyRiskLimitPct);
  const maxOpenBudget = f001RiskAmount(riskBase, params.policy.maxOpenRiskPct);
  const realizedLossToday = D(params.account.realizedPnlToday).lt(0)
    ? D(params.account.realizedPnlToday).abs()
    : new Decimal(0);
  const remainingDaily = Decimal.max(new Decimal(0), dailyBudget.sub(realizedLossToday));

  return {
    engineId: 'ENG-004',
    engineName: 'Risk Budget Engine',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : 'OK',
    warnings: [],
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      policyConfigured: true,
      policyVersion: params.policy.version,
      riskBase: riskBase.toFixed(4),
      perTradeRiskBudget: perTradeBudget.toFixed(4),
      dailyRiskBudget: dailyBudget.toFixed(4),
      maxOpenRiskBudget: maxOpenBudget.toFixed(4),
      portfolioRiskBudget: maxOpenBudget.toFixed(4),
      remainingDailyRiskBudget: remainingDaily.toFixed(4),
    },
  };
}

export interface TotalRiskAggregationResult {
  openPositionsCount: number;
  pendingOrdersCount: number;
  duplicateIdsDetected: string[];
  openPositionsRisk: string;
  pendingOrdersRisk: string;
  proposedTradeRisk: string;
  dailyRealizedLoss: string;
  dailyFloatingLoss: string;
  totalOpenAndPendingRisk: string;
  portfolioRiskIncludingProposed: string;
  portfolioRiskPct: string;
  positionsWithoutStopLoss: string[];
  openRiskLimitBreached: boolean;
}

export function runEng008TotalRiskAggregation(params: {
  account: AccountProfileSnapshot;
  spec: BrokerSpecificationSnapshot;
  tickValueAccountCurrency: string;
  openPositions: OpenPositionRecord[];
  pendingOrders: PendingOrderRecord[];
  proposedTradeRisk: string;
  maxOpenRiskBudget: string;
}): EngineExecutionResult<TotalRiskAggregationResult> {
  const now = new Date().toISOString();
  const errors: string[] = [];
  const warnings: string[] = [];

  const seenPosIds = new Set<string>();
  const duplicateIds: string[] = [];
  const positionsWithoutSl: string[] = [];
  const tv = D(params.tickValueAccountCurrency);
  const tickSize = D(params.spec.tickSize);

  const openRisks: Decimal[] = [];
  for (const pos of params.openPositions) {
    if (seenPosIds.has(pos.positionId)) {
      duplicateIds.push(pos.positionId);
      continue;
    }
    seenPosIds.add(pos.positionId);
    if (!pos.stopLoss) {
      positionsWithoutSl.push(pos.positionId);
      errors.push(`UNPROTECTED_OPEN_POSITION: Position ${pos.positionId} has no stop-loss.`);
      continue;
    }
    const dist = D(pos.entryPrice).sub(D(pos.stopLoss)).abs();
    const ticks = f004TickCount(dist, tickSize);
    openRisks.push(ticks.mul(tv).mul(D(pos.volumeLots)));
  }

  const seenOrdIds = new Set<string>();
  const pendingRisks: Decimal[] = [];
  for (const ord of params.pendingOrders) {
    if (seenOrdIds.has(ord.orderId)) {
      duplicateIds.push(ord.orderId);
      continue;
    }
    seenOrdIds.add(ord.orderId);
    if (!ord.stopLoss) {
      positionsWithoutSl.push(ord.orderId);
      warnings.push(`PENDING_ORDER_NO_STOP: Order ${ord.orderId} lacks stop-loss.`);
      continue;
    }
    const dist = D(ord.entryPrice).sub(D(ord.stopLoss)).abs();
    const ticks = f004TickCount(dist, tickSize);
    pendingRisks.push(ticks.mul(tv).mul(D(ord.volumeLots)));
  }

  if (duplicateIds.length > 0) {
    errors.push(`DUPLICATE_POSITION_OR_ORDER_DETECTED: ${duplicateIds.join(', ')} excluded from double-counting.`);
  }

  const openRiskSum = f011TotalOpenRisk(openRisks);
  const pendingRiskSum = f011TotalOpenRisk(pendingRisks);
  const proposedD = D(params.proposedTradeRisk);
  const totalOpenAndPending = openRiskSum.add(pendingRiskSum);
  const totalWithProposed = totalOpenAndPending.add(proposedD);

  const dailyRealizedLoss = D(params.account.realizedPnlToday).lt(0)
    ? D(params.account.realizedPnlToday).abs()
    : new Decimal(0);
  const dailyFloatingLoss = D(params.account.floatingPnl).lt(0)
    ? D(params.account.floatingPnl).abs()
    : new Decimal(0);

  const equityD = D(params.account.equity);
  const portfolioRiskPct = equityD.gt(0)
    ? f002RiskPercentage(totalWithProposed, equityD).toFixed(4)
    : '0';

  const maxBudgetD = D(params.maxOpenRiskBudget);
  const openRiskLimitBreached = maxBudgetD.gt(0) && totalWithProposed.gt(maxBudgetD);
  if (openRiskLimitBreached) {
    errors.push(
      `OPEN_RISK_LIMIT_BREACH: Portfolio risk (${totalWithProposed.toFixed(2)}) exceeds max open risk (${maxBudgetD.toFixed(2)}).`
    );
  }

  return {
    engineId: 'ENG-008',
    engineName: 'Total Risk Aggregation Engine',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'OK',
    warnings,
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      openPositionsCount: seenPosIds.size,
      pendingOrdersCount: seenOrdIds.size,
      duplicateIdsDetected: duplicateIds,
      openPositionsRisk: openRiskSum.toFixed(4),
      pendingOrdersRisk: pendingRiskSum.toFixed(4),
      proposedTradeRisk: proposedD.toFixed(4),
      dailyRealizedLoss: dailyRealizedLoss.toFixed(4),
      dailyFloatingLoss: dailyFloatingLoss.toFixed(4),
      totalOpenAndPendingRisk: totalOpenAndPending.toFixed(4),
      portfolioRiskIncludingProposed: totalWithProposed.toFixed(4),
      portfolioRiskPct,
      positionsWithoutStopLoss: positionsWithoutSl,
      openRiskLimitBreached,
    },
  };
}

export interface PortfolioRiskResult {
  preTradePortfolioRiskPct: string;
  postTradePortfolioRiskPct: string;
  marginalRiskContributionPct: string;
  postTradeGrossLots: string;
  withinPolicyExposureCap: boolean;
  portfolioAssessment: string;
}

export function runEng018PortfolioRisk(params: {
  account: AccountProfileSnapshot;
  policy: RiskPolicyRecord | null;
  openPositions: OpenPositionRecord[];
  proposedVolumeLots: string;
  preTradeRiskAmount: string;
  postTradeRiskAmount: string;
}): EngineExecutionResult<PortfolioRiskResult> {
  const now = new Date().toISOString();
  const eq = D(params.account.equity);
  const prePct = eq.gt(0) ? D(params.preTradeRiskAmount).div(eq).mul(100) : D(0);
  const postPct = eq.gt(0) ? D(params.postTradeRiskAmount).div(eq).mul(100) : D(0);
  const marginal = postPct.sub(prePct);

  const openLots = params.openPositions.reduce((acc, p) => acc.add(D(p.volumeLots)), new Decimal(0));
  const postLots = openLots.add(D(params.proposedVolumeLots));

  const errors: string[] = [];
  let withinCap = true;
  if (params.policy) {
    if (postLots.gt(D(params.policy.maxPortfolioExposureLots))) {
      withinCap = false;
      errors.push(
        `PORTFOLIO_EXPOSURE_CAP_BREACH: Total lots (${postLots.toFixed(2)}) > max (${params.policy.maxPortfolioExposureLots}).`
      );
    }
  }

  return {
    engineId: 'ENG-018',
    engineName: 'Portfolio Risk Intelligence',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : 'OK',
    warnings: [],
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      preTradePortfolioRiskPct: prePct.toFixed(4),
      postTradePortfolioRiskPct: postPct.toFixed(4),
      marginalRiskContributionPct: marginal.toFixed(4),
      postTradeGrossLots: postLots.toFixed(4),
      withinPolicyExposureCap: withinCap,
      portfolioAssessment: withinCap
        ? `Portfolio exposure ${postLots.toFixed(2)} lots with ${postPct.toFixed(2)}% aggregate risk.`
        : 'REJECTED: Exceeds portfolio exposure cap.',
    },
  };
}
