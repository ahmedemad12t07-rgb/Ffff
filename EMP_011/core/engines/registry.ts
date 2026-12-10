/**
 * EMP-011 – Unified 25-Engine Registry & Runner (ENG-001 through ENG-025)
 */
import { OFFICIAL_25_ENGINES } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  BrokerSpecificationSnapshot,
  CurrencyRateSnapshot,
  EngineExecutionResult,
  MarketPriceSnapshot,
  OpenPositionRecord,
  PendingOrderRecord,
  ProposedTradeInput,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import { runEng001AccountConfiguration } from '../account/index.ts';
import { runEng025CapitalAudit } from '../audit/index.ts';
import { runEng002BrokerSpecification } from '../broker_specs/index.ts';
import { runEng003CapitalIntelligence } from '../capital/index.ts';
import { runEng014TradingCosts } from '../costs/index.ts';
import { runEng015CurrencyConversion } from '../currency/index.ts';
import { runEng019And023PreTradeGate } from '../decision_engine/index.ts';
import { runEng016ExposureIntelligence, runEng017CorrelationRisk } from '../exposure/index.ts';
import { runEng024Governance } from '../governance/index.ts';
import { runEng010MarginIntelligence } from '../margin/index.ts';
import { runEng005PositionSizing } from '../position_sizing/index.ts';
import {
  runEng009DrawdownIntelligence,
  runEng011EmergencyProtection,
  runEng012CapitalPreservation,
  runEng013LossSequenceProtection,
} from '../protection/index.ts';
import { runEng004RiskBudget, runEng008TotalRiskAggregation, runEng018PortfolioRisk } from '../risk/index.ts';
import { runEng021StressTesting, runEng022MonteCarlo } from '../simulation/index.ts';
import { runEng006StopLossRisk, runEng007RewardAndExpectancy } from '../stop_loss/index.ts';
import { runEng020DataIntegrity } from '../validation/index.ts';

export interface Emp011SnapshotInputs {
  account: AccountProfileSnapshot | null;
  spec: BrokerSpecificationSnapshot | null;
  policy: RiskPolicyRecord | null;
  market: MarketPriceSnapshot | null;
  currencyRate: CurrencyRateSnapshot | null;
  openPositions: OpenPositionRecord[];
  pendingOrders: PendingOrderRecord[];
  existingHaltActive: boolean;
  actorRoleId: string;
  auditChainValid: boolean;
  totalAuditEvents: number;
  referenceTrade?: ProposedTradeInput | null;
}

export function runAll25Emp011Engines(inputs: Emp011SnapshotInputs): {
  catalog: typeof OFFICIAL_25_ENGINES;
  results: Record<string, EngineExecutionResult>;
  summary: { ok: number; warning: number; blocked: number; failed: number };
} {
  const results: Record<string, EngineExecutionResult> = {};
  const now = new Date().toISOString();

  const eng001 = runEng001AccountConfiguration(inputs.account);
  const eng002 = runEng002BrokerSpecification(inputs.spec, inputs.spec?.symbol || 'XAUUSD');
  const eng003 = runEng003CapitalIntelligence(inputs.account, inputs.policy);
  const eng004 = runEng004RiskBudget({ account: inputs.account, policy: inputs.policy });
  const eng015 = runEng015CurrencyConversion({
    fromCurrency: inputs.spec?.profitCurrency || 'USD',
    toCurrency: inputs.account?.accountCurrency || 'USD',
    rateSnapshot: inputs.currencyRate,
    referenceNowUtc: now,
    amountToConvert: inputs.spec?.tickValue || '1',
  });
  const eng020 = runEng020DataIntegrity({
    account: inputs.account,
    spec: inputs.spec,
    market: inputs.market,
    currencyRate: inputs.currencyRate,
    referenceNowUtc: now,
  });

  results['ENG-001'] = eng001;
  results['ENG-002'] = eng002;
  results['ENG-003'] = eng003;
  results['ENG-004'] = eng004;
  results['ENG-015'] = eng015;
  results['ENG-020'] = eng020;

  const refTrade: ProposedTradeInput | null =
    inputs.referenceTrade ||
    (inputs.market
      ? {
          requestId: 'DIAGNOSTIC-REF-001',
          symbol: inputs.spec?.symbol || 'XAUUSD',
          direction: 'BUY',
          entryPrice: inputs.market.ask,
          stopLoss: String(Math.max(1, Number(inputs.market.ask) - 10)),
          takeProfit: String(Number(inputs.market.ask) + 20),
          estimatedSlippagePoints: '0',
          expectedHoldingDays: 0,
          spreadIncludedInEntryExit: true,
        }
      : null);

  if (inputs.account && inputs.spec && inputs.market && refTrade && eng004.data.policyConfigured && eng015.data.valid) {
    const tv = eng015.data.convertedSampleUnit || inputs.spec.tickValue;
    const eng005 = runEng005PositionSizing({
      trade: refTrade,
      spec: inputs.spec,
      market: inputs.market,
      riskBudgetAmount: eng004.data.perTradeRiskBudget,
      riskBase: eng004.data.riskBase,
      tickValueAccountCurrency: tv,
    });
    const activeLots = Number(eng005.data.flooredVolumeLots) > 0 ? eng005.data.flooredVolumeLots : inputs.spec.minVolume;
    const eng006 = runEng006StopLossRisk({
      trade: refTrade,
      spec: inputs.spec,
      volumeLots: activeLots,
      tickValueAccountCurrency: tv,
      riskBase: eng004.data.riskBase,
    });
    const eng007 = runEng007RewardAndExpectancy({
      trade: refTrade,
      spec: inputs.spec,
      volumeLots: activeLots,
      tickValueAccountCurrency: tv,
      potentialLossAmount: eng005.data.recalculatedTotalLoss,
    });
    const eng008 = runEng008TotalRiskAggregation({
      account: inputs.account,
      spec: inputs.spec,
      tickValueAccountCurrency: tv,
      openPositions: inputs.openPositions,
      pendingOrders: inputs.pendingOrders,
      proposedTradeRisk: eng005.data.recalculatedTotalLoss,
      maxOpenRiskBudget: eng004.data.maxOpenRiskBudget,
    });
    const eng010 = runEng010MarginIntelligence({
      account: inputs.account,
      spec: inputs.spec,
      policy: inputs.policy,
      proposedVolumeLots: eng005.data.flooredVolumeLots,
      entryPrice: refTrade.entryPrice,
    });
    const eng014 = runEng014TradingCosts({
      spec: inputs.spec,
      market: inputs.market,
      volumeLots: activeLots,
      tickValueAccountCurrency: tv,
      spreadAlreadyInEntryExit: true,
    });
    const eng016 = runEng016ExposureIntelligence({
      spec: inputs.spec,
      policy: inputs.policy,
      openPositions: inputs.openPositions,
      proposedTrade: {
        symbol: refTrade.symbol,
        direction: refTrade.direction,
        volumeLots: eng005.data.flooredVolumeLots,
        price: refTrade.entryPrice,
      },
    });
    const eng017 = runEng017CorrelationRisk({
      primaryRisk: eng005.data.recalculatedTotalLoss,
      secondaryRisk: eng008.data.totalOpenAndPendingRisk,
    });
    const eng018 = runEng018PortfolioRisk({
      account: inputs.account,
      policy: inputs.policy,
      openPositions: inputs.openPositions,
      proposedVolumeLots: eng005.data.flooredVolumeLots,
      preTradeRiskAmount: eng008.data.totalOpenAndPendingRisk,
      postTradeRiskAmount: eng008.data.portfolioRiskIncludingProposed,
    });

    results['ENG-005'] = eng005;
    results['ENG-006'] = eng006;
    results['ENG-007'] = eng007;
    results['ENG-008'] = eng008;
    results['ENG-010'] = eng010;
    results['ENG-014'] = eng014;
    results['ENG-016'] = eng016;
    results['ENG-017'] = eng017;
    results['ENG-018'] = eng018;
  } else {
    for (const id of ['ENG-005', 'ENG-006', 'ENG-007', 'ENG-008', 'ENG-010', 'ENG-014', 'ENG-016', 'ENG-017', 'ENG-018']) {
      const meta = OFFICIAL_25_ENGINES.find((e) => e.id === id)!;
      results[id] = {
        engineId: id,
        engineName: meta.nameEn,
        executedAtUtc: now,
        status: 'BLOCKED',
        warnings: [],
        errors: ['PREREQUISITE_DATA_OR_POLICY_MISSING: Requires verified account, broker spec, market quote, and approved risk policy.'],
        formulaVersion: 'F-v4.0.0',
        data: {},
      };
    }
  }

  if (inputs.account) {
    const eng009 = runEng009DrawdownIntelligence({ account: inputs.account, policy: inputs.policy });
    const eng012 = runEng012CapitalPreservation({ account: inputs.account, policy: inputs.policy });
    const eng013 = runEng013LossSequenceProtection({
      consecutiveLosses: inputs.account.consecutiveLosses,
      policy: inputs.policy,
    });
    const eng011 = runEng011EmergencyProtection({
      dailyLossBreached: eng009.data.dailyLossBreached,
      maxDrawdownBreached: eng009.data.maxDrawdownBreached,
      emergencyStopBreached: eng009.data.emergencyStopBreached,
      marginDanger: false,
      excessiveExposure: false,
      invalidAccountData: !eng001.data.validated,
      brokerSpecConflict: !eng002.data.valid,
      dataFeedFailure: !eng020.data.passed,
      riskPolicyViolation: !inputs.policy || inputs.policy.status !== 'APPROVED',
      dailyDrawdownPct: eng009.data.dailyDrawdownPct,
      maxDailyDrawdownPctPolicy: inputs.policy?.maxDailyDrawdownPct || '2',
      maxTotalDrawdownPctPolicy: inputs.policy?.maxTotalDrawdownPct || '6',
      equityDrawdownPct: eng009.data.equityDrawdownPct,
      consecutiveLosses: inputs.account.consecutiveLosses,
      maxConsecutiveLossesPolicy: inputs.policy?.maxConsecutiveLosses || 5,
      marginUtilizationPct: '0',
      maxMarginUtilizationPctPolicy: inputs.policy?.maxMarginUtilizationPct || '50',
      existingHaltActive: inputs.existingHaltActive || inputs.account.accountStatus === 'HALTED',
    });
    results['ENG-009'] = eng009;
    results['ENG-011'] = eng011;
    results['ENG-012'] = eng012;
    results['ENG-013'] = eng013;
  } else {
    for (const id of ['ENG-009', 'ENG-011', 'ENG-012', 'ENG-013']) {
      const meta = OFFICIAL_25_ENGINES.find((e) => e.id === id)!;
      results[id] = {
        engineId: id,
        engineName: meta.nameEn,
        executedAtUtc: now,
        status: 'BLOCKED',
        warnings: [],
        errors: ['ACCOUNT_SNAPSHOT_MISSING'],
        formulaVersion: 'F-v4.0.0',
        data: {},
      };
    }
  }

  // ENG-021 Stress Testing
  if (inputs.account && inputs.spec) {
    const eng005Data = results['ENG-005']?.data as { flooredVolumeLots?: string; tickCount?: string } | undefined;
    const eng010Data = results['ENG-010']?.data as { proposedTradeRequiredMargin?: string } | undefined;
    results['ENG-021'] = runEng021StressTesting({
      account: inputs.account,
      spec: inputs.spec,
      volumeLots: eng005Data?.flooredVolumeLots || inputs.spec.minVolume,
      stopLossTicks: eng005Data?.tickCount || '1000',
      tickValueAccountCurrency: eng015.data.convertedSampleUnit || inputs.spec.tickValue,
      baseSpreadPoints: inputs.market?.spreadPoints || '25',
      usedMarginForPosition: eng010Data?.proposedTradeRequiredMargin || '0',
      emergencyStopThresholdPct: inputs.policy?.emergencyStopThresholdPct || '10',
      stress: {
        spreadMultiplier: '3',
        slippageShockPoints: '50',
        gapShockPrice: '15',
        consecutiveLossesCount: 5,
        correlatedLossFactor: '1.5',
        currencyShockPct: '5',
        marginIncreaseMultiplier: '2',
        equityShockPct: '10',
        liquidityHaircutPct: '20',
      },
    });
  } else {
    results['ENG-021'] = {
      engineId: 'ENG-021',
      engineName: 'Scenario & Stress Testing',
      executedAtUtc: now,
      status: 'BLOCKED',
      warnings: [],
      errors: ['ACCOUNT_OR_BROKER_SPEC_MISSING'],
      formulaVersion: 'F-v4.0.0',
      data: {},
    };
  }

  // ENG-022 Monte Carlo
  results['ENG-022'] = {
    engineId: 'ENG-022',
    engineName: 'Monte Carlo Risk Simulation',
    executedAtUtc: now,
    status: 'OK',
    warnings: ['On-demand simulation engine ready; submit trade returns sample via /api/v1/simulation/monte-carlo.'],
    errors: [],
    formulaVersion: 'F-v4.0.0',
    data: {
      ready: true,
      supportedMethods: ['HISTORICAL_BOOTSTRAP', 'TRADE_SEQUENCE', 'PARAMETRIC', 'CORRELATED_RETURN'],
    },
  };

  // ENG-019 & ENG-023 Pre-Trade Gate & Decision Intelligence
  if (refTrade) {
    const gateOut = runEng019And023PreTradeGate({
      trade: refTrade,
      account: inputs.account,
      spec: inputs.spec,
      policy: inputs.policy,
      market: inputs.market,
      currencyRate: inputs.currencyRate,
      openPositions: inputs.openPositions,
      pendingOrders: inputs.pendingOrders,
      existingHaltActive: inputs.existingHaltActive,
      referenceNowUtc: now,
    });
    const passed = gateOut.decisionRecord.decision === 'PASS_RISK_CHECK';
    results['ENG-019'] = {
      engineId: 'ENG-019',
      engineName: 'Pre-Trade Risk Validation',
      executedAtUtc: now,
      status: passed ? 'OK' : 'BLOCKED',
      warnings: [],
      errors: passed ? [] : gateOut.decisionRecord.reasonCodes,
      formulaVersion: 'F-v4.0.0',
      data: { decision: gateOut.decisionRecord.decision, steps: gateOut.lifecycleSteps.length },
    };
    results['ENG-023'] = {
      engineId: 'ENG-023',
      engineName: 'Risk Decision Intelligence',
      executedAtUtc: now,
      status: passed ? 'OK' : 'BLOCKED',
      warnings: [],
      errors: passed ? [] : gateOut.decisionRecord.reasonCodes,
      formulaVersion: 'F-v4.0.0',
      data: gateOut.decisionRecord as unknown as Record<string, unknown>,
    };
  } else {
    for (const id of ['ENG-019', 'ENG-023']) {
      const meta = OFFICIAL_25_ENGINES.find((e) => e.id === id)!;
      results[id] = {
        engineId: id,
        engineName: meta.nameEn,
        executedAtUtc: now,
        status: 'BLOCKED',
        warnings: [],
        errors: ['MARKET_QUOTE_MISSING_FOR_GATE_CHECK'],
        formulaVersion: 'F-v4.0.0',
        data: {},
      };
    }
  }

  results['ENG-024'] = runEng024Governance({
    actorRoleId: inputs.actorRoleId,
    policy: inputs.policy,
  });

  results['ENG-025'] = runEng025CapitalAudit({
    account: inputs.account,
    spec: inputs.spec,
    policy: inputs.policy,
    auditChainValid: inputs.auditChainValid,
    totalAuditEvents: inputs.totalAuditEvents,
  });

  // Ensure ENG-022 can run directly if someone invokes runEng022MonteCarlo
  void runEng022MonteCarlo;

  const summary = { ok: 0, warning: 0, blocked: 0, failed: 0 };
  for (const r of Object.values(results)) {
    if (r.status === 'OK') summary.ok += 1;
    else if (r.status === 'WARNING') summary.warning += 1;
    else if (r.status === 'BLOCKED') summary.blocked += 1;
    else summary.failed += 1;
  }

  return { catalog: OFFICIAL_25_ENGINES, results, summary };
}
