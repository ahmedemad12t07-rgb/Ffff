/**
 * ENG-009 – Drawdown Intelligence
 * ENG-011 – Emergency Capital Protection (5 Levels; NEVER executes broker position closure)
 * ENG-012 – Capital Preservation Intelligence
 * ENG-013 – Loss Sequence Protection (NEVER increases risk to recover losses)
 */
import Decimal from 'decimal.js';
import { EMP011_IDENTITY, PROTECTION_LEVELS } from '../../shared/constants/index.ts';
import type {
  AccountProfileSnapshot,
  EngineExecutionResult,
  ProtectionLevelCode,
  RiskPolicyRecord,
} from '../../shared/types/index.ts';
import {
  D,
  f012DailyDrawdownPct,
  f013MaximumDrawdownPct,
  f014RecoveryPercentage,
  f024ConsecutiveLossImpactPct,
} from '../formulas/index.ts';

export interface DrawdownIntelligenceResult {
  valid: boolean;
  dailyResetTimezone: string;
  dailyDrawdownPct: string;
  maxDrawdownPct: string;
  peakToValleyDrawdownAmount: string;
  balanceDrawdownPct: string;
  equityDrawdownPct: string;
  recoveryPct: string | null;
  recoveryDurationHours: number | null;
  dailyLossBreached: boolean;
  maxDrawdownBreached: boolean;
  emergencyStopBreached: boolean;
}

export function runEng009DrawdownIntelligence(params: {
  account: AccountProfileSnapshot;
  policy: RiskPolicyRecord | null;
  previousTroughEquity?: string | null;
}): EngineExecutionResult<DrawdownIntelligenceResult> {
  const now = new Date().toISOString();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!params.account.dailyResetTimezone?.trim()) {
    errors.push('MISSING_DAILY_RESET_TIMEZONE: Approved daily reset timezone is required.');
  }
  if (params.policy && params.policy.dailyResetTimezone !== params.account.dailyResetTimezone) {
    warnings.push(
      `TIMEZONE_MISMATCH: Account (${params.account.dailyResetTimezone}) vs Policy (${params.policy.dailyResetTimezone}).`
    );
  }

  const eq = D(params.account.equity);
  const bal = D(params.account.balance);
  const peak = Decimal.max(D(params.account.peakEquity), eq);
  const dailyStart = D(params.account.dailyStartingEquity);

  const dailyDd = f012DailyDrawdownPct(dailyStart, eq);
  const equityDd = f013MaximumDrawdownPct(peak, eq);
  const balDd = peak.gt(0) && peak.gt(bal) ? peak.sub(bal).div(peak).mul(100) : new Decimal(0);
  const peakToValleyAmt = Decimal.max(new Decimal(0), peak.sub(eq));

  let recoveryPct: string | null = null;
  if (params.previousTroughEquity && D(params.previousTroughEquity).lt(peak)) {
    const trough = D(params.previousTroughEquity);
    const prevDdAmt = peak.sub(trough);
    const recoveredAmt = Decimal.max(new Decimal(0), eq.sub(trough));
    if (prevDdAmt.gt(0)) {
      recoveryPct = f014RecoveryPercentage(recoveredAmt, prevDdAmt).toFixed(2);
    }
  }

  let dailyLossBreached = false;
  let maxDrawdownBreached = false;
  let emergencyStopBreached = false;

  if (params.policy) {
    if (dailyDd.gte(D(params.policy.maxDailyDrawdownPct))) {
      dailyLossBreached = true;
      errors.push(`DAILY_LOSS_BREACH: Daily drawdown (${dailyDd.toFixed(2)}%) >= limit (${params.policy.maxDailyDrawdownPct}%).`);
    }
    if (equityDd.gte(D(params.policy.maxTotalDrawdownPct))) {
      maxDrawdownBreached = true;
      errors.push(`MAX_DRAWDOWN_BREACH: Equity drawdown (${equityDd.toFixed(2)}%) >= limit (${params.policy.maxTotalDrawdownPct}%).`);
    }
    if (equityDd.gte(D(params.policy.emergencyStopThresholdPct))) {
      emergencyStopBreached = true;
      errors.push(`EMERGENCY_STOP_BREACH: Drawdown (${equityDd.toFixed(2)}%) >= emergency stop (${params.policy.emergencyStopThresholdPct}%).`);
    }
  }

  return {
    engineId: 'ENG-009',
    engineName: 'Drawdown Intelligence',
    executedAtUtc: now,
    status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARNING' : 'OK',
    warnings,
    errors,
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      valid: errors.length === 0,
      dailyResetTimezone: params.account.dailyResetTimezone,
      dailyDrawdownPct: dailyDd.toFixed(4),
      maxDrawdownPct: equityDd.toFixed(4),
      peakToValleyDrawdownAmount: peakToValleyAmt.toFixed(4),
      balanceDrawdownPct: balDd.toFixed(4),
      equityDrawdownPct: equityDd.toFixed(4),
      recoveryPct,
      recoveryDurationHours: recoveryPct ? 0 : null,
      dailyLossBreached,
      maxDrawdownBreached,
      emergencyStopBreached,
    },
  };
}

export interface EmergencyProtectionResult {
  protectionLevel: ProtectionLevelCode;
  levelNumber: number;
  halted: boolean;
  triggersFired: string[];
  actions: Array<'BLOCK_NEW_TRADES' | 'HALT' | 'REQUEST_REVALIDATION' | 'ALERT_MGR_003' | 'ESCALATE_TO_CEO_001'>;
  brokerPositionClosingPermitted: false;
  recoveryCondition: string;
  requiredApprovalAuthority: string;
}

export function runEng011EmergencyProtection(params: {
  dailyLossBreached: boolean;
  maxDrawdownBreached: boolean;
  emergencyStopBreached: boolean;
  marginDanger: boolean;
  excessiveExposure: boolean;
  invalidAccountData: boolean;
  brokerSpecConflict: boolean;
  dataFeedFailure: boolean;
  riskPolicyViolation: boolean;
  dailyDrawdownPct: string;
  maxTotalDrawdownPctPolicy: string;
  maxDailyDrawdownPctPolicy: string;
  equityDrawdownPct: string;
  consecutiveLosses: number;
  maxConsecutiveLossesPolicy: number;
  marginUtilizationPct: string;
  maxMarginUtilizationPctPolicy: string;
  existingHaltActive?: boolean;
}): EngineExecutionResult<EmergencyProtectionResult> {
  const now = new Date().toISOString();
  const triggersFired: string[] = [];
  const actions = new Set<EmergencyProtectionResult['actions'][number]>();

  if (params.dailyLossBreached) triggersFired.push('DAILY_LOSS_BREACH');
  if (params.maxDrawdownBreached) triggersFired.push('MAX_DRAWDOWN_BREACH');
  if (params.emergencyStopBreached) triggersFired.push('EMERGENCY_STOP_THRESHOLD_BREACH');
  if (params.marginDanger) triggersFired.push('MARGIN_DANGER');
  if (params.excessiveExposure) triggersFired.push('EXCESSIVE_EXPOSURE');
  if (params.invalidAccountData) triggersFired.push('INVALID_ACCOUNT_DATA');
  if (params.brokerSpecConflict) triggersFired.push('BROKER_SPEC_CONFLICT');
  if (params.dataFeedFailure) triggersFired.push('DATA_FEED_FAILURE');
  if (params.riskPolicyViolation) triggersFired.push('RISK_POLICY_VIOLATION');
  if (params.consecutiveLosses >= params.maxConsecutiveLossesPolicy) {
    triggersFired.push('CONSECUTIVE_LOSS_LIMIT_REACHED');
  }
  if (params.existingHaltActive) {
    triggersFired.push('PERSISTENT_HALT_ACTIVE');
  }

  let levelNumber = 1;
  if (
    params.emergencyStopBreached ||
    (params.marginDanger && params.maxDrawdownBreached)
  ) {
    levelNumber = 5;
    actions.add('BLOCK_NEW_TRADES');
    actions.add('HALT');
    actions.add('ALERT_MGR_003');
    actions.add('ESCALATE_TO_CEO_001');
  } else if (triggersFired.length > 0) {
    levelNumber = 4;
    actions.add('BLOCK_NEW_TRADES');
    actions.add('HALT');
    actions.add('ALERT_MGR_003');
    if (params.invalidAccountData || params.brokerSpecConflict || params.dataFeedFailure) {
      actions.add('REQUEST_REVALIDATION');
    }
  } else {
    const dailyRatio = D(params.maxDailyDrawdownPctPolicy).gt(0)
      ? D(params.dailyDrawdownPct).div(D(params.maxDailyDrawdownPctPolicy))
      : D(0);
    const totalRatio = D(params.maxTotalDrawdownPctPolicy).gt(0)
      ? D(params.equityDrawdownPct).div(D(params.maxTotalDrawdownPctPolicy))
      : D(0);
    const streakRatio =
      params.maxConsecutiveLossesPolicy > 0
        ? D(params.consecutiveLosses).div(params.maxConsecutiveLossesPolicy)
        : D(0);
    const marginRatio = D(params.maxMarginUtilizationPctPolicy).gt(0)
      ? D(params.marginUtilizationPct).div(D(params.maxMarginUtilizationPctPolicy))
      : D(0);

    if (dailyRatio.gte(D('0.75')) || totalRatio.gte(D('0.75'))) {
      levelNumber = 3;
      actions.add('REQUEST_REVALIDATION');
      actions.add('ALERT_MGR_003');
    } else if (dailyRatio.gte(D('0.5')) || streakRatio.gte(D('0.5')) || marginRatio.gte(D('0.6'))) {
      levelNumber = 2;
    }
  }

  const levelMeta = PROTECTION_LEVELS.find((l) => l.level === levelNumber) || PROTECTION_LEVELS[0];
  const halted = levelNumber >= 4;

  return {
    engineId: 'ENG-011',
    engineName: 'Emergency Capital Protection',
    executedAtUtc: now,
    status: halted ? 'BLOCKED' : levelNumber >= 2 ? 'WARNING' : 'OK',
    warnings: levelNumber >= 2 && !halted ? [levelMeta.requiredAction] : [],
    errors: halted ? triggersFired : [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      protectionLevel: levelMeta.code,
      levelNumber,
      halted,
      triggersFired,
      actions: Array.from(actions),
      brokerPositionClosingPermitted: false,
      recoveryCondition: levelMeta.recoveryCondition,
      requiredApprovalAuthority: levelMeta.approvalAuthority,
    },
  };
}

export interface CapitalPreservationResult {
  capitalDepletionPct: string;
  lossAbsorptionCapacityAmount: string;
  tradesRemainingBeforeEmergencyStop: number;
  equityDegradationFlag: boolean;
  survivalAt10LossesPct: string;
  sensitivityDeltaPer025PctRisk: string;
}

export function runEng012CapitalPreservation(params: {
  account: AccountProfileSnapshot;
  policy: RiskPolicyRecord | null;
}): EngineExecutionResult<CapitalPreservationResult> {
  const now = new Date().toISOString();
  const eq = D(params.account.equity);
  const peak = Decimal.max(D(params.account.peakEquity), eq);
  const depletion = peak.gt(0) ? peak.sub(eq).div(peak).mul(100) : D(0);
  const emergPct = params.policy ? D(params.policy.emergencyStopThresholdPct) : D(10);
  const stopFloorEquity = peak.mul(new Decimal(1).sub(emergPct.div(100)));
  const absorption = Decimal.max(new Decimal(0), eq.sub(stopFloorEquity));
  const riskPct = params.policy ? D(params.policy.riskPerTradePct) : D('0.5');
  const perTradeAmt = eq.mul(riskPct).div(100);
  const tradesLeft = perTradeAmt.gt(0) ? Math.floor(absorption.div(perTradeAmt).toNumber()) : 0;

  const impact10 = f024ConsecutiveLossImpactPct(riskPct, 10);
  const remaining10 = new Decimal(100).sub(impact10);
  const impactPlus = f024ConsecutiveLossImpactPct(riskPct.add(D('0.25')), 10);

  return {
    engineId: 'ENG-012',
    engineName: 'Capital Preservation Intelligence',
    executedAtUtc: now,
    status: depletion.gte(emergPct) ? 'BLOCKED' : 'OK',
    warnings: [],
    errors: [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      capitalDepletionPct: depletion.toFixed(4),
      lossAbsorptionCapacityAmount: absorption.toFixed(4),
      tradesRemainingBeforeEmergencyStop: Math.max(0, tradesLeft),
      equityDegradationFlag: depletion.gt(D('3')),
      survivalAt10LossesPct: remaining10.toFixed(4),
      sensitivityDeltaPer025PctRisk: impactPlus.sub(impact10).toFixed(4),
    },
  };
}

export interface LossSequenceProtectionResult {
  consecutiveLosses: number;
  maxConsecutiveLossesAllowed: number | null;
  streakSeverity: 'NONE' | 'ELEVATED' | 'BREACHED';
  compoundedImpactPct: string;
  martingaleRiskIncreaseProhibited: true;
  recommendedRiskMultiplier: string;
  haltTriggered: boolean;
}

export function runEng013LossSequenceProtection(params: {
  consecutiveLosses: number;
  policy: RiskPolicyRecord | null;
}): EngineExecutionResult<LossSequenceProtectionResult> {
  const now = new Date().toISOString();
  const maxAllowed = params.policy ? params.policy.maxConsecutiveLosses : null;
  const riskPct = params.policy ? params.policy.riskPerTradePct : '0.5';
  const impact = f024ConsecutiveLossImpactPct(riskPct, params.consecutiveLosses);

  const breached = maxAllowed !== null && params.consecutiveLosses >= maxAllowed;
  const elevated = !breached && maxAllowed !== null && params.consecutiveLosses >= Math.ceil(maxAllowed / 2);

  // Strict anti-martingale rule: NEVER increase multiplier > 1.0 after losses
  const multiplier = breached ? '0.00' : elevated ? '0.50' : '1.00';

  return {
    engineId: 'ENG-013',
    engineName: 'Loss Sequence Protection',
    executedAtUtc: now,
    status: breached ? 'BLOCKED' : elevated ? 'WARNING' : 'OK',
    warnings: elevated ? [`LOSS_STREAK_ELEVATED: ${params.consecutiveLosses} consecutive losses; sizing throttled to 0.5x.`] : [],
    errors: breached
      ? [`CONSECUTIVE_LOSS_BREACH: Streak (${params.consecutiveLosses}) reached policy limit (${maxAllowed}).`]
      : [],
    formulaVersion: EMP011_IDENTITY.formulaVersion,
    data: {
      consecutiveLosses: params.consecutiveLosses,
      maxConsecutiveLossesAllowed: maxAllowed,
      streakSeverity: breached ? 'BREACHED' : elevated ? 'ELEVATED' : 'NONE',
      compoundedImpactPct: impact.toFixed(4),
      martingaleRiskIncreaseProhibited: true,
      recommendedRiskMultiplier: multiplier,
      haltTriggered: breached,
    },
  };
}
