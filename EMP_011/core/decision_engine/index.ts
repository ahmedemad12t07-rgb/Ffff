/**
 * ENG-019 – Pre-Trade Risk Validation (Final Risk Gate)
 * ENG-023 – Risk Decision Intelligence
 * Executes the complete 19-step deterministic lifecycle with independent recalculation & expiration.
 */
import crypto from 'node:crypto';
import { EMP011_IDENTITY } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  BrokerSpecificationSnapshot,
  CurrencyRateSnapshot,
  MarketPriceSnapshot,
  OpenPositionRecord,
  PendingOrderRecord,
  ProposedTradeInput,
  RiskDecisionRecord,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import { runEng001AccountConfiguration } from '../account/index.ts';
import { runEng002BrokerSpecification } from '../broker_specs/index.ts';
import { runEng003CapitalIntelligence } from '../capital/index.ts';
import { runEng014TradingCosts } from '../costs/index.ts';
import { runEng015CurrencyConversion } from '../currency/index.ts';
import { runEng016ExposureIntelligence, runEng017CorrelationRisk } from '../exposure/index.ts';
import { D } from '../formulas/index.ts';
import { runEng010MarginIntelligence } from '../margin/index.ts';
import { runEng005PositionSizing } from '../position_sizing/index.ts';
import {
  runEng009DrawdownIntelligence,
  runEng011EmergencyProtection,
  runEng012CapitalPreservation,
  runEng013LossSequenceProtection,
} from '../protection/index.ts';
import { runEng004RiskBudget, runEng008TotalRiskAggregation, runEng018PortfolioRisk } from '../risk/index.ts';
import { runEng006StopLossRisk, runEng007RewardAndExpectancy } from '../stop_loss/index.ts';
import { runEng020DataIntegrity } from '../validation/index.ts';

export interface PreTradeEvaluationContext {
  trade: ProposedTradeInput;
  account: AccountProfileSnapshot | null;
  secondaryAccountSource?: AccountProfileSnapshot | null;
  spec: BrokerSpecificationSnapshot | null;
  policy: RiskPolicyRecord | null;
  market: MarketPriceSnapshot | null;
  secondaryMarketSource?: MarketPriceSnapshot | null;
  currencyRate?: CurrencyRateSnapshot | null;
  openPositions?: OpenPositionRecord[];
  pendingOrders?: PendingOrderRecord[];
  existingHaltActive?: boolean;
  referenceNowUtc?: string;
}

export interface PreTradeEvaluationOutput {
  decisionRecord: RiskDecisionRecord;
  lifecycleSteps: Array<{ step: number; name: string; status: 'PASS' | 'FAIL' | 'SKIPPED'; detail: string }>;
  engineOutputs: Record<string, unknown>;
}

export function computeInputsSnapshotHash(ctx: PreTradeEvaluationContext): string {
  const payload = {
    trade: ctx.trade,
    accountVersion: ctx.account?.version ?? null,
    accountBalance: ctx.account?.balance ?? null,
    accountEquity: ctx.account?.equity ?? null,
    accountTimestamp: ctx.account?.timestampUtc ?? null,
    specVersion: ctx.spec?.version ?? null,
    specSymbol: ctx.spec?.symbol ?? null,
    policyVersion: ctx.policy?.version ?? null,
    marketBid: ctx.market?.bid ?? null,
    marketAsk: ctx.market?.ask ?? null,
    marketTs: ctx.market?.timestampUtc ?? null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function isDecisionExpired(decision: Pick<RiskDecisionRecord, 'expiresAtUtc'>, nowIso?: string): boolean {
  const nowMs = Date.parse(nowIso || new Date().toISOString());
  const expMs = Date.parse(decision.expiresAtUtc);
  return !Number.isFinite(expMs) || nowMs >= expMs;
}

export function needsRevalidation(
  decision: Pick<RiskDecisionRecord, 'validatedInputsHash' | 'policyVersion' | 'brokerSpecVersion' | 'expiresAtUtc'>,
  currentCtx: PreTradeEvaluationContext
): { required: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (isDecisionExpired(decision, currentCtx.referenceNowUtc)) {
    reasons.push('DECISION_EXPIRED');
  }
  if (currentCtx.policy && decision.policyVersion !== currentCtx.policy.version) {
    reasons.push('POLICY_VERSION_CHANGED');
  }
  if (currentCtx.spec && decision.brokerSpecVersion !== currentCtx.spec.version) {
    reasons.push('BROKER_SPEC_VERSION_CHANGED');
  }
  const newHash = computeInputsSnapshotHash(currentCtx);
  if (newHash !== decision.validatedInputsHash) {
    reasons.push('CRITICAL_INPUTS_OR_MARKET_CHANGED');
  }
  return { required: reasons.length > 0, reasons };
}

export function runEng019And023PreTradeGate(ctx: PreTradeEvaluationContext): PreTradeEvaluationOutput {
  const nowIso = ctx.referenceNowUtc || new Date().toISOString();
  const ttlSec = Math.max(5, Math.min(3600, ctx.trade.decisionTtlSeconds ?? 120));
  const expiresAtUtc = new Date(Date.parse(nowIso) + ttlSec * 1000).toISOString();
  const lifecycleSteps: PreTradeEvaluationOutput['lifecycleSteps'] = [];
  const reasonCodes: string[] = [];
  const engineOutputs: Record<string, unknown> = {};

  // Step 1-3: Receive, Authenticate Source, Validate Input
  const sourceAuthenticated = Boolean(ctx.account?.source && ctx.spec?.source && ctx.market?.source);
  lifecycleSteps.push({
    step: 1,
    name: 'Receive Proposed Trade',
    status: 'PASS',
    detail: `Request ${ctx.trade.requestId} (${ctx.trade.direction} ${ctx.trade.symbol})`,
  });
  lifecycleSteps.push({
    step: 2,
    name: 'Authenticate Data Sources',
    status: sourceAuthenticated ? 'PASS' : 'FAIL',
    detail: sourceAuthenticated ? 'Sources identified.' : 'Missing account/broker/market source.',
  });
  lifecycleSteps.push({
    step: 3,
    name: 'Validate Input Geometry',
    status: D(ctx.trade.entryPrice).gt(0) && D(ctx.trade.stopLoss).gt(0) ? 'PASS' : 'FAIL',
    detail: `Entry=${ctx.trade.entryPrice}, SL=${ctx.trade.stopLoss}`,
  });

  // Step 4: Load & Validate Account Snapshot (ENG-001)
  const eng001 = runEng001AccountConfiguration(ctx.account);
  engineOutputs['ENG-001'] = eng001;
  lifecycleSteps.push({
    step: 4,
    name: 'Load & Verify Account Snapshot',
    status: eng001.data.validated ? 'PASS' : 'FAIL',
    detail: eng001.errors[0] || `Verified ${eng001.data.accountCurrency} (${eng001.data.verificationStatus})`,
  });

  // Step 5: Load & Validate Broker Spec (ENG-002)
  const eng002 = runEng002BrokerSpecification(ctx.spec, ctx.trade.symbol);
  engineOutputs['ENG-002'] = eng002;
  lifecycleSteps.push({
    step: 5,
    name: 'Load & Verify Broker Specification',
    status: eng002.data.valid ? 'PASS' : 'FAIL',
    detail: eng002.errors[0] || `Spec ${eng002.data.symbol} v${eng002.data.version}`,
  });

  // Step 6: Load Approved Risk Policy (ENG-003 + ENG-004)
  const eng003 = runEng003CapitalIntelligence(ctx.account, ctx.policy);
  const eng004 = runEng004RiskBudget({
    account: ctx.account,
    policy: ctx.policy,
    requestedRiskPct: ctx.trade.requestedRiskPct,
  });
  engineOutputs['ENG-003'] = eng003;
  engineOutputs['ENG-004'] = eng004;
  lifecycleSteps.push({
    step: 6,
    name: 'Load Approved Risk Policy & Budget',
    status: eng004.data.policyConfigured && eng004.status === 'OK' ? 'PASS' : 'FAIL',
    detail: eng004.errors[0] || `Policy v${eng004.data.policyVersion}, budget=${eng004.data.perTradeRiskBudget}`,
  });

  // Step 7: Validate Market Prices & Data Integrity (ENG-020 + ENG-015)
  const eng020 = runEng020DataIntegrity({
    account: ctx.account,
    secondaryAccountSource: ctx.secondaryAccountSource,
    spec: ctx.spec,
    market: ctx.market,
    secondaryMarketSource: ctx.secondaryMarketSource,
    currencyRate: ctx.currencyRate,
    referenceNowUtc: nowIso,
  });
  engineOutputs['ENG-020'] = eng020;

  const profitCur = ctx.spec?.profitCurrency || 'USD';
  const acctCur = ctx.account?.accountCurrency || 'USD';
  const eng015 = runEng015CurrencyConversion({
    fromCurrency: profitCur,
    toCurrency: acctCur,
    rateSnapshot: ctx.currencyRate || null,
    referenceNowUtc: nowIso,
    amountToConvert: ctx.spec?.tickValue || '1',
  });
  engineOutputs['ENG-015'] = eng015;
  lifecycleSteps.push({
    step: 7,
    name: 'Validate Market Prices, Currency & Integrity',
    status: eng020.data.passed && eng015.data.valid ? 'PASS' : 'FAIL',
    detail: [...eng020.errors, ...eng015.errors][0] || `Market verified; tickValueAcct=${eng015.data.convertedSampleUnit}`,
  });

  // Early missing-data / unverified fail-closed check before sizing
  const missingCriticalData =
    !ctx.account ||
    !ctx.spec ||
    !ctx.market ||
    !eng015.data.valid ||
    eng001.data.verificationStatus === 'ACCOUNT_SPECIFICATION_UNVERIFIED' ||
    !eng002.data.valid;

  const missingPolicy = !ctx.policy || ctx.policy.status !== 'APPROVED';
  if (missingPolicy) reasonCodes.push('RISK_POLICY_NOT_CONFIGURED');
  reasonCodes.push(...eng001.errors, ...eng002.errors, ...eng004.errors, ...eng015.errors, ...eng020.errors);

  let stopLossEng: ReturnType<typeof runEng006StopLossRisk> | null = null;
  let sizingEng: ReturnType<typeof runEng005PositionSizing> | null = null;
  let costEng: ReturnType<typeof runEng014TradingCosts> | null = null;
  let marginEng: ReturnType<typeof runEng010MarginIntelligence> | null = null;
  let totalRiskEng: ReturnType<typeof runEng008TotalRiskAggregation> | null = null;
  let exposureEng: ReturnType<typeof runEng016ExposureIntelligence> | null = null;
  let portfolioEng: ReturnType<typeof runEng018PortfolioRisk> | null = null;
  let expectancyEng: ReturnType<typeof runEng007RewardAndExpectancy> | null = null;
  let corrEng: ReturnType<typeof runEng017CorrelationRisk> | null = null;

  const tickValAcct = eng015.data.convertedSampleUnit || ctx.spec?.tickValue || '1';
  const openPos = ctx.openPositions || [];
  const pendOrd = ctx.pendingOrders || [];

  if (ctx.account && ctx.spec && ctx.market && eng015.data.valid && eng004.data.policyConfigured) {
    // Step 8: Stop Loss Risk
    stopLossEng = runEng006StopLossRisk({
      trade: ctx.trade,
      spec: ctx.spec,
      volumeLots: ctx.trade.requestedVolumeLots || ctx.spec.minVolume,
      tickValueAccountCurrency: tickValAcct,
      riskBase: eng004.data.riskBase,
    });
    engineOutputs['ENG-006'] = stopLossEng;
    lifecycleSteps.push({
      step: 8,
      name: 'Calculate Stop Loss Risk',
      status: stopLossEng.data.stopValid ? 'PASS' : 'FAIL',
      detail: stopLossEng.errors[0] || `Distance=${stopLossEng.data.stopDistancePrice} (${stopLossEng.data.tickCount} ticks)`,
    });

    // Step 9: Position Sizing (ENG-005)
    sizingEng = runEng005PositionSizing({
      trade: ctx.trade,
      spec: ctx.spec,
      market: ctx.market,
      riskBudgetAmount: eng004.data.perTradeRiskBudget,
      riskBase: eng004.data.riskBase,
      tickValueAccountCurrency: tickValAcct,
    });
    engineOutputs['ENG-005'] = sizingEng;
    lifecycleSteps.push({
      step: 9,
      name: 'Calculate Deterministic Position Size',
      status: sizingEng.data.valid ? 'PASS' : 'FAIL',
      detail: sizingEng.errors[0] || `FlooredVolume=${sizingEng.data.flooredVolumeLots} lots (${sizingEng.data.solverMethod})`,
    });

    // Step 10: Trading Costs (ENG-014) + Expectancy (ENG-007)
    const activeLots = D(sizingEng.data.flooredVolumeLots).gt(0)
      ? sizingEng.data.flooredVolumeLots
      : ctx.spec.minVolume;
    costEng = runEng014TradingCosts({
      spec: ctx.spec,
      market: ctx.market,
      volumeLots: activeLots,
      tickValueAccountCurrency: tickValAcct,
      estimatedSlippagePoints: ctx.trade.estimatedSlippagePoints,
      expectedHoldingDays: ctx.trade.expectedHoldingDays,
      spreadAlreadyInEntryExit: ctx.trade.spreadIncludedInEntryExit,
    });
    expectancyEng = runEng007RewardAndExpectancy({
      trade: ctx.trade,
      spec: ctx.spec,
      volumeLots: activeLots,
      tickValueAccountCurrency: tickValAcct,
      potentialLossAmount: sizingEng.data.recalculatedTotalLoss,
    });
    engineOutputs['ENG-014'] = costEng;
    engineOutputs['ENG-007'] = expectancyEng;
    lifecycleSteps.push({
      step: 10,
      name: 'Calculate Trading Costs & Expectancy',
      status: costEng.status === 'OK' ? 'PASS' : 'FAIL',
      detail: `EstFutureCost=${costEng.data.estimatedFutureCosts}; R:R=${expectancyEng.data.riskRewardRatio || 'N/A'}`,
    });

    // Step 11: Margin Intelligence (ENG-010)
    marginEng = runEng010MarginIntelligence({
      account: ctx.account,
      spec: ctx.spec,
      policy: ctx.policy,
      proposedVolumeLots: sizingEng.data.flooredVolumeLots,
      entryPrice: ctx.trade.entryPrice,
    });
    engineOutputs['ENG-010'] = marginEng;
    lifecycleSteps.push({
      step: 11,
      name: 'Calculate Post-Trade Margin',
      status: marginEng.data.valid ? 'PASS' : 'FAIL',
      detail: marginEng.errors[0] || `PostFreeMargin=${marginEng.data.estimatedPostTradeFreeMargin}`,
    });

    // Step 12: Aggregate Open Risk (ENG-008)
    totalRiskEng = runEng008TotalRiskAggregation({
      account: ctx.account,
      spec: ctx.spec,
      tickValueAccountCurrency: tickValAcct,
      openPositions: openPos,
      pendingOrders: pendOrd,
      proposedTradeRisk: sizingEng.data.recalculatedTotalLoss,
      maxOpenRiskBudget: eng004.data.maxOpenRiskBudget,
    });
    engineOutputs['ENG-008'] = totalRiskEng;
    lifecycleSteps.push({
      step: 12,
      name: 'Aggregate Open & Pending Risk',
      status: totalRiskEng.status === 'OK' || totalRiskEng.status === 'WARNING' ? 'PASS' : 'FAIL',
      detail: totalRiskEng.errors[0] || `PortfolioRisk=${totalRiskEng.data.portfolioRiskIncludingProposed}`,
    });

    // Step 13: Portfolio Exposure & Correlation (ENG-016, ENG-017, ENG-018)
    exposureEng = runEng016ExposureIntelligence({
      spec: ctx.spec,
      policy: ctx.policy,
      openPositions: openPos,
      proposedTrade: {
        symbol: ctx.trade.symbol,
        direction: ctx.trade.direction,
        volumeLots: sizingEng.data.flooredVolumeLots,
        price: ctx.trade.entryPrice,
      },
    });
    portfolioEng = runEng018PortfolioRisk({
      account: ctx.account,
      policy: ctx.policy,
      openPositions: openPos,
      proposedVolumeLots: sizingEng.data.flooredVolumeLots,
      preTradeRiskAmount: totalRiskEng.data.totalOpenAndPendingRisk,
      postTradeRiskAmount: totalRiskEng.data.portfolioRiskIncludingProposed,
    });
    corrEng = runEng017CorrelationRisk({
      primaryRisk: sizingEng.data.recalculatedTotalLoss,
      secondaryRisk: totalRiskEng.data.totalOpenAndPendingRisk,
    });
    engineOutputs['ENG-016'] = exposureEng;
    engineOutputs['ENG-017'] = corrEng;
    engineOutputs['ENG-018'] = portfolioEng;
    lifecycleSteps.push({
      step: 13,
      name: 'Analyze Portfolio Exposure & Correlation',
      status: exposureEng.status === 'OK' && portfolioEng.status === 'OK' ? 'PASS' : 'FAIL',
      detail:
        exposureEng.errors[0] ||
        portfolioEng.errors[0] ||
        `Gross=${exposureEng.data.grossExposureBase}; Lots=${portfolioEng.data.postTradeGrossLots}`,
    });

    reasonCodes.push(
      ...stopLossEng.errors,
      ...sizingEng.errors,
      ...marginEng.errors,
      ...totalRiskEng.errors,
      ...exposureEng.errors,
      ...portfolioEng.errors
    );
  } else {
    for (let s = 8; s <= 13; s++) {
      lifecycleSteps.push({
        step: s,
        name: `Step ${s}`,
        status: 'SKIPPED',
        detail: 'Skipped due to missing/unverified prerequisite data or risk policy.',
      });
    }
  }

  // Step 14: Drawdown, Loss Sequence & Emergency Protection (ENG-009, ENG-011, ENG-012, ENG-013)
  let drawdownEng: ReturnType<typeof runEng009DrawdownIntelligence> | null = null;
  let lossSeqEng: ReturnType<typeof runEng013LossSequenceProtection> | null = null;
  let preservationEng: ReturnType<typeof runEng012CapitalPreservation> | null = null;
  let emergencyEng: ReturnType<typeof runEng011EmergencyProtection> | null = null;

  if (ctx.account) {
    drawdownEng = runEng009DrawdownIntelligence({ account: ctx.account, policy: ctx.policy });
    lossSeqEng = runEng013LossSequenceProtection({
      consecutiveLosses: ctx.account.consecutiveLosses,
      policy: ctx.policy,
    });
    preservationEng = runEng012CapitalPreservation({ account: ctx.account, policy: ctx.policy });
    emergencyEng = runEng011EmergencyProtection({
      dailyLossBreached: drawdownEng.data.dailyLossBreached,
      maxDrawdownBreached: drawdownEng.data.maxDrawdownBreached,
      emergencyStopBreached: drawdownEng.data.emergencyStopBreached,
      marginDanger: Boolean(marginEng && !marginEng.data.marginSafe && marginEng.errors.some((e) => e.includes('MARGIN'))),
      excessiveExposure: Boolean(exposureEng?.data.exceedsGrossExposureLimit || portfolioEng?.data.withinPolicyExposureCap === false),
      invalidAccountData: !eng001.data.validated,
      brokerSpecConflict: !eng002.data.valid,
      dataFeedFailure: !eng020.data.passed,
      riskPolicyViolation: eng004.errors.length > 0 || missingPolicy,
      dailyDrawdownPct: drawdownEng.data.dailyDrawdownPct,
      maxDailyDrawdownPctPolicy: ctx.policy?.maxDailyDrawdownPct || '2',
      maxTotalDrawdownPctPolicy: ctx.policy?.maxTotalDrawdownPct || '6',
      equityDrawdownPct: drawdownEng.data.equityDrawdownPct,
      consecutiveLosses: ctx.account.consecutiveLosses,
      maxConsecutiveLossesPolicy: ctx.policy?.maxConsecutiveLosses || 5,
      marginUtilizationPct: marginEng?.data.estimatedPostTradeUtilizationPct || '0',
      maxMarginUtilizationPctPolicy: ctx.policy?.maxMarginUtilizationPct || '50',
      existingHaltActive: ctx.existingHaltActive || ctx.account.accountStatus === 'HALTED',
    });

    engineOutputs['ENG-009'] = drawdownEng;
    engineOutputs['ENG-011'] = emergencyEng;
    engineOutputs['ENG-012'] = preservationEng;
    engineOutputs['ENG-013'] = lossSeqEng;
    reasonCodes.push(...drawdownEng.errors, ...lossSeqEng.errors);
  }

  const halted = Boolean(emergencyEng?.data.halted || ctx.existingHaltActive);
  lifecycleSteps.push({
    step: 14,
    name: 'Test Policy Limits & Protection Levels',
    status: !halted && reasonCodes.length === 0 ? 'PASS' : 'FAIL',
    detail: emergencyEng
      ? `${emergencyEng.data.protectionLevel} (triggers=${emergencyEng.data.triggersFired.join(',') || 'NONE'})`
      : 'No account snapshot for protection check.',
  });

  // Step 15: Independent Recalculation Verification
  const crossCheckPassed = Boolean(
    sizingEng &&
      sizingEng.data.valid &&
      D(sizingEng.data.crossCheckDelta).lte(D('0.0001')) &&
      !sizingEng.data.postRoundExceedsBudget
  );
  lifecycleSteps.push({
    step: 15,
    name: 'Independent Recalculation Cross-Check',
    status: crossCheckPassed ? 'PASS' : missingCriticalData || missingPolicy ? 'SKIPPED' : 'FAIL',
    detail: sizingEng
      ? `CrossCheckLoss=${sizingEng.data.crossCheckTotalLoss}, Delta=${sizingEng.data.crossCheckDelta}`
      : 'Sizing skipped.',
  });

  // Step 16: Issue Deterministic Risk Decision
  let decision: RiskDecisionRecord['decision'];
  if (
    drawdownEng?.data.dailyLossBreached ||
    drawdownEng?.data.maxDrawdownBreached ||
    drawdownEng?.data.emergencyStopBreached ||
    ctx.existingHaltActive ||
    ctx.account?.accountStatus === 'HALTED' ||
    lossSeqEng?.data.haltTriggered
  ) {
    decision = 'HALT';
  } else if (missingCriticalData) {
    decision = 'REQUEST_MORE_DATA';
  } else if (missingPolicy || reasonCodes.length > 0 || !crossCheckPassed) {
    decision = 'REJECT_RISK';
  } else {
    decision = 'PASS_RISK_CHECK';
  }

  const uniqueReasons = Array.from(new Set(reasonCodes));
  if (decision === 'PASS_RISK_CHECK') {
    uniqueReasons.push('ALL_CAPITAL_AND_RISK_CHECKS_PASSED');
  }

  const decisionId = `DEC-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const auditRef = `AUD-${decisionId}`;
  const inputsHash = computeInputsSnapshotHash(ctx);

  lifecycleSteps.push({
    step: 16,
    name: 'Issue Risk Decision',
    status: decision === 'PASS_RISK_CHECK' ? 'PASS' : 'FAIL',
    detail: `${decision}: ${uniqueReasons[0] || 'OK'}`,
  });
  lifecycleSteps.push({
    step: 17,
    name: 'Record Immutable Audit Event',
    status: 'PASS',
    detail: `AuditRef ${auditRef} queued for persistence.`,
  });
  lifecycleSteps.push({
    step: 18,
    name: 'Send Authorized Result',
    status: 'PASS',
    detail: `DecisionId ${decisionId} valid until ${expiresAtUtc}.`,
  });
  lifecycleSteps.push({
    step: 19,
    name: 'Enforce Revalidation on Input Drift',
    status: 'PASS',
    detail: `Bound to snapshotHash=${inputsHash.slice(0, 12)}...`,
  });

  const decisionRecord: RiskDecisionRecord = {
    decisionId,
    idempotencyKey: ctx.trade.idempotencyKey || null,
    requestId: ctx.trade.requestId,
    decision,
    protectionLevel: emergencyEng?.data.protectionLevel || 'LEVEL_4_HALTED',
    reasonCodes: uniqueReasons,
    reasonSummary: uniqueReasons.join(' | '),
    validatedInputsHash: inputsHash,
    accountSnapshotRef: ctx.account ? `${ctx.account.accountId}@v${ctx.account.version}` : 'NONE',
    brokerSpecVersion: ctx.spec?.version || 'NONE',
    policyVersion: ctx.policy?.status === 'APPROVED' ? ctx.policy.version : 'RISK_POLICY_NOT_CONFIGURED',
    softwareVersion: EMP011_IDENTITY.softwareVersion,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    calculationResults: {
      sizing: sizingEng?.data || null,
      stopLoss: stopLossEng?.data || null,
      costs: costEng?.data || null,
      margin: marginEng?.data || null,
      totalRisk: totalRiskEng?.data || null,
      exposure: exposureEng?.data || null,
      portfolio: portfolioEng?.data || null,
      drawdown: drawdownEng?.data || null,
      expectancy: expectancyEng?.data || null,
      correlation: corrEng?.data || null,
      capitalPreservation: preservationEng?.data || null,
      lossSequence: lossSeqEng?.data || null,
    },
    independentCrossCheckPassed: crossCheckPassed,
    issuedAtUtc: nowIso,
    expiresAtUtc,
    auditRef,
  };

  return {
    decisionRecord,
    lifecycleSteps,
    engineOutputs,
  };
}
