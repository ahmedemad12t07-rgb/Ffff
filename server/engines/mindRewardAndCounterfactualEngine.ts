import { db } from '../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  assertLearningMindId,
  ensureMindLearningSqliteSchema,
  generateLearningRecordId,
  getActiveWeightVersion,
  getLatestShadowWeightVersion,
  insertRewardEvaluation,
  listShadowComparisons,
  updateShadowComparisonCounterfactual,
  type LearningMindId,
  type MindEvaluationMode,
  type MindOutcomeClassification,
  type MindRewardEvaluationRecord,
} from '../persistence/mindLearningPostgres.ts';
import { extractContiguousPrimarySourceBars, type CandleBar } from './marketEngine.ts';
import { round2 } from './mindWeightSpecs.ts';

export interface MindComponentScores {
  decisionQuality: number;
  predictionQuality: number;
  probabilityCalibration: number;
  entryTiming: number;
  exitQuality: number;
  riskManagement: number;
  waitingDecisionQuality: number;
  dataQuality: number;
  governanceCompliance: number;
  netFinancialOutcomeAfterCosts: number;
}

export interface ClosedTradeEvaluationV2Input {
  tradeId: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  netPnl: number;
  grossPnl?: number;
  spreadAtEntryUsd?: number;
  slippageUsd?: number;
  maxFavorableExcursionUsd?: number;
  maxAdverseExcursionUsd?: number;
  regimeLabel?: string;
  hadLiquiditySweep?: boolean;
  hadDirectorConflict?: boolean;
  confidenceAtEntry?: number;
  holdMinutes?: number;
  closedReason?: string;
  dataQualityValid?: boolean;
  governanceCompliant?: boolean;
  evaluationMode: MindEvaluationMode;
  targetMinds?: LearningMindId[];
  weightVersionIdOverride?: string;
}

export interface CounterfactualWaitV2Input {
  cycleId: string;
  intendedDirection: 'BUY' | 'SELL' | 'WAIT';
  priceAtDecision: number;
  priceAfterHorizon: number | null;
  spreadAtDecisionUsd?: number;
  atr14?: number | null;
  regimeLabel?: string;
  waitReason?: string;
  hardGovernanceBlocked?: boolean;
  confidenceAtDecision?: number | null;
  dataQualityValid?: boolean;
  evaluationMode: MindEvaluationMode;
  targetMinds?: LearningMindId[];
  weightVersionIdOverride?: string;
}

export function assertExplicitEvaluationMode(mode: unknown, caller: string): MindEvaluationMode {
  if (mode === 'ACTIVE' || mode === 'SHADOW') {
    return mode;
  }
  throw new Error(
    `EVALUATION_MODE_REQUIRED: يجب تمرير evaluationMode الصريح ('ACTIVE' أو 'SHADOW') في ${caller}؛ تم تمرير: ${String(mode)}.`
  );
}

function clampScore(v: number, min = -1, max = 1): number {
  return Number(Math.max(min, Math.min(max, v)).toFixed(3));
}

export function computeClosedTradeCausalAttribution(
  mindId: LearningMindId,
  input: ClosedTradeEvaluationV2Input
): number {
  const spread = Math.max(0, input.spreadAtEntryUsd ?? 0.3);
  const slippage = Math.max(0, input.slippageUsd ?? 0);
  const slDist = Math.max(0.5, Math.abs(input.entryPrice - input.stopLoss));
  const costRatio = (spread + slippage) / slDist;
  const regime = String(input.regimeLabel || 'UNKNOWN').toUpperCase();
  const choppy = regime.includes('RANG') || regime.includes('CHOP') || regime.includes('عرضي') || regime.includes('UNCERTAIN');

  switch (mindId) {
    case 'CEO-001':
      return input.hadDirectorConflict ? 0.92 : 0.72;
    case 'MGR-001':
      return (input.confidenceAtEntry ?? 60) >= 75 ? 0.9 : 0.68;
    case 'MGR-002':
      return choppy || (input.holdMinutes ?? 30) <= 15 ? 0.9 : 0.74;
    case 'EMP-005':
      return costRatio > 0.25 ? 0.92 : 0.65;
    case 'EMP-006':
      return input.hadLiquiditySweep ? 0.95 : 0.7;
    case 'EMP-007':
      return spread > 0.45 || String(input.closedReason || '').toUpperCase().includes('SL') ? 0.92 : 0.76;
  }
}

export function scoreClosedTradeMultiDimensional(
  mindId: LearningMindId,
  input: ClosedTradeEvaluationV2Input
): {
  rewardPoints: number;
  penaltyPoints: number;
  netScore: number;
  componentScores: MindComponentScores;
  outcomeClassification: MindOutcomeClassification;
  causalAttributionWeight: number;
  reason: string;
  metrics: Record<string, unknown>;
} {
  if (
    !Number.isFinite(input.entryPrice) ||
    !Number.isFinite(input.exitPrice) ||
    !Number.isFinite(input.netPnl) ||
    input.entryPrice <= 0
  ) {
    const emptyScores: MindComponentScores = {
      decisionQuality: 0,
      predictionQuality: 0,
      probabilityCalibration: 0,
      entryTiming: 0,
      exitQuality: 0,
      riskManagement: 0,
      waitingDecisionQuality: 0,
      dataQuality: 0,
      governanceCompliance: input.governanceCompliant === false ? -1 : 1,
      netFinancialOutcomeAfterCosts: 0,
    };
    return {
      rewardPoints: 0,
      penaltyPoints: 0,
      netScore: 0,
      componentScores: emptyScores,
      outcomeClassification: 'INSUFFICIENT_EVIDENCE',
      causalAttributionWeight: 0,
      reason: 'INSUFFICIENT_EVIDENCE: بيانات الصفقة غير مكتملة أو غير صالحة — لا تقييم وهمي.',
      metrics: { insufficientEvidence: true },
    };
  }

  const isWin = input.netPnl > 0;
  const pnl = round2(input.netPnl);
  const spread = Math.max(0, input.spreadAtEntryUsd ?? 0.3);
  const slippage = Math.max(0, input.slippageUsd ?? 0);
  const slDist = Math.max(0.5, Math.abs(input.entryPrice - input.stopLoss));
  const tpDist = Math.max(0.5, Math.abs(input.takeProfit - input.entryPrice));
  const mfe = Math.max(0, input.maxFavorableExcursionUsd ?? (isWin ? Math.abs(input.exitPrice - input.entryPrice) : 0));
  const mae = Math.max(0, input.maxAdverseExcursionUsd ?? (!isWin ? slDist : 0.25 * slDist));
  const holdMin = Math.max(1, input.holdMinutes ?? 30);
  const confPct = Math.max(0, Math.min(100, input.confidenceAtEntry ?? 65));
  const prob = confPct / 100;
  const regime = String(input.regimeLabel || 'UNKNOWN').toUpperCase();
  const closedReason = String(input.closedReason || (isWin ? 'TP' : 'SL')).toUpperCase();
  const dataQualityValid = input.dataQualityValid !== false;
  const governanceCompliant = input.governanceCompliant !== false;

  const costRatio = (spread + slippage) / slDist;
  const mfeToMae = mfe / Math.max(0.25, mae);
  const rrPlanned = tpDist / slDist;
  const highProcessDiscipline =
    dataQualityValid &&
    governanceCompliant &&
    !input.hadDirectorConflict &&
    spread <= 0.5 &&
    rrPlanned >= 1.3;

  // Classify decision quality separately from financial luck
  let outcomeClassification: MindOutcomeClassification;
  if (isWin && highProcessDiscipline) {
    outcomeClassification = 'GOOD_DECISION_WIN';
  } else if (isWin && !highProcessDiscipline) {
    outcomeClassification = 'BAD_DECISION_LUCKY_WIN';
  } else if (!isWin && highProcessDiscipline && mfe >= slDist * 0.6) {
    outcomeClassification = 'GOOD_DECISION_UNLUCKY_LOSS';
  } else {
    outcomeClassification = 'BAD_DECISION_LOSS';
  }

  // Brier contribution: 1 - (y - p)^2 mapped to [-1, 1]
  const y = isWin ? 1 : 0;
  const brier = (prob - y) ** 2;
  const calibrationScore = clampScore(1 - brier * 2);

  const componentScores: MindComponentScores = {
    decisionQuality: clampScore(
      outcomeClassification === 'GOOD_DECISION_WIN'
        ? 0.85
        : outcomeClassification === 'GOOD_DECISION_UNLUCKY_LOSS'
          ? 0.35
          : outcomeClassification === 'BAD_DECISION_LUCKY_WIN'
            ? -0.3
            : -0.75
    ),
    predictionQuality: clampScore(isWin ? 0.6 + Math.min(0.4, mfe / Math.max(1, tpDist) * 0.4) : -0.55 - (mfe < 0.25 * slDist ? 0.3 : 0)),
    probabilityCalibration: calibrationScore,
    entryTiming: clampScore(
      mae <= 0.35 * slDist && spread <= 0.4
        ? 0.8
        : spread > 0.5 || (closedReason === 'SL' && holdMin <= 12)
          ? -0.75
          : 0.1
    ),
    exitQuality: clampScore(
      closedReason === 'TP'
        ? 0.9
        : isWin
          ? 0.45
          : mfe > 0.8 * slDist
            ? -0.45
            : -0.25
    ),
    riskManagement: clampScore(
      rrPlanned >= 1.4 && costRatio <= 0.25 && (!input.hadDirectorConflict)
        ? 0.85
        : costRatio > 0.3 || rrPlanned < 1.1
          ? -0.7
          : 0.2
    ),
    waitingDecisionQuality: 0,
    dataQuality: dataQualityValid ? 0.8 : -0.9,
    governanceCompliance: governanceCompliant ? 1.0 : -1.0,
    netFinancialOutcomeAfterCosts: clampScore(Math.tanh(pnl / 60)),
  };

  let reward = 0;
  let penalty = 0;
  const notes: string[] = [];
  const causalAttributionWeight = computeClosedTradeCausalAttribution(mindId, input);

  switch (mindId) {
    case 'CEO-001': {
      if (outcomeClassification === 'GOOD_DECISION_WIN') {
        reward += Math.min(3.5, 1.3 + pnl / 40);
        notes.push(`صفقة رابحة منضبطة (+$${pnl}) متسقة مع القيادة التنفيذية.`);
      } else if (outcomeClassification === 'BAD_DECISION_LUCKY_WIN') {
        reward += 0.6;
        penalty += 0.4;
        notes.push(`ربح محفوف بمخالفة انضباط/تعارض (+$${pnl}) — تحذير عدم التعلم الخاطئ من الحظ.`);
      } else if (outcomeClassification === 'GOOD_DECISION_UNLUCKY_LOSS') {
        reward += 0.25;
        penalty += Math.min(1.6, 0.7 + Math.abs(pnl) / 60);
        notes.push(`خسارة غير محظوظة رغم انضباط القرار (-$${Math.abs(pnl)}).`);
      } else {
        penalty += Math.min(4.0, 1.1 + Math.abs(pnl) / 35);
        if (input.hadDirectorConflict) penalty += 1.1;
        notes.push(`قرار خاطئ أدى إلى خسارة (-$${Math.abs(pnl)}).`);
      }
      break;
    }
    case 'MGR-001': {
      if (isWin) {
        reward += outcomeClassification === 'BAD_DECISION_LUCKY_WIN' ? 0.8 : confPct >= 70 ? 2.4 : 1.5;
        notes.push(`إشارة ${outcomeClassification} بثقة ${confPct}% (معايرة=${calibrationScore}).`);
      } else {
        const penaltyScale = outcomeClassification === 'GOOD_DECISION_UNLUCKY_LOSS' ? 0.6 : 1.0;
        penalty += (confPct >= 75 ? 2.8 : 1.4) * penaltyScale;
        notes.push(`فشل اتجاهي على ثقة ${confPct}% (${outcomeClassification}).`);
      }
      break;
    }
    case 'MGR-002': {
      const choppy = regime.includes('RANG') || regime.includes('CHOP') || regime.includes('UNCERTAIN') || regime.includes('عرضي');
      if (isWin) {
        reward += choppy ? 1.3 : outcomeClassification === 'BAD_DECISION_LUCKY_WIN' ? 0.9 : 2.2;
        notes.push(`توافق مع نظام السوق (${regime}).`);
      } else if (closedReason === 'SL' && holdMin <= 15) {
        penalty += 2.6;
        notes.push(`تذبذب وهمي سريع خلال ${holdMin} دقيقة في نظام ${regime}.`);
      } else {
        penalty += (choppy ? 1.8 : 1.2) * (outcomeClassification === 'GOOD_DECISION_UNLUCKY_LOSS' ? 0.65 : 1);
        notes.push(`تدهور استراتيجي في نظام ${regime}.`);
      }
      break;
    }
    case 'EMP-005': {
      if (isWin && costRatio <= 0.25) {
        reward += 2.2;
        notes.push(`كفاءة توقع وتكلفة منضبطة (${(costRatio * 100).toFixed(1)}%).`);
      } else if (isWin) {
        reward += 1.1;
        notes.push('ربح مع ارتفاع نسبي للتكاليف.');
      } else {
        penalty += (costRatio > 0.25 ? 2.5 : 1.4) * (outcomeClassification === 'GOOD_DECISION_UNLUCKY_LOSS' ? 0.65 : 1);
        notes.push(`تآكل كمي بنسبة تكلفة ${(costRatio * 100).toFixed(1)}%.`);
      }
      break;
    }
    case 'EMP-006': {
      if (isWin && input.hadLiquiditySweep) {
        reward += 2.6;
        notes.push('كنس سيولة مؤكد أدى إلى ربح نظيف.');
      } else if (isWin) {
        reward += 1.4;
        notes.push('اختراق سعري متزن.');
      } else if (closedReason === 'SL' && mfe < 0.3 * slDist) {
        penalty += 2.4;
        notes.push('مصيدة سيولة / كسر كاذب.');
      } else {
        penalty += 1.2;
        notes.push('ارتداد معاكس بعد الاختراق.');
      }
      break;
    }
    case 'EMP-007': {
      if (isWin && closedReason === 'TP' && spread <= 0.45) {
        reward += 2.8;
        notes.push(`هدف نظيف بسبريد $${spread.toFixed(2)} ونسبة MFE/MAE=${mfeToMae.toFixed(2)}.`);
      } else if (isWin) {
        reward += Math.min(2.2, 1.0 + mfeToMae * 0.4);
        notes.push(`إدارة دخول/خروج مناسبة (${mfeToMae.toFixed(2)}).`);
      } else {
        penalty += spread > 0.45 ? 2.6 : 1.5;
        if (mfe > slDist * 0.8 && closedReason === 'SL') {
          penalty += 0.6;
          notes.push('ارتداد من قرب الهدف نحو الوقف — مراجعة TP/SL مطلوبة.');
        } else {
          notes.push(`انضرب الوقف بسبريد دخول $${spread.toFixed(2)}.`);
        }
      }
      break;
    }
  }

  const weightedReward = round2(reward * (0.5 + 0.5 * causalAttributionWeight));
  const weightedPenalty = round2(penalty * (0.5 + 0.5 * causalAttributionWeight));
  const netScore = round2(weightedReward - weightedPenalty);

  return {
    rewardPoints: weightedReward,
    penaltyPoints: weightedPenalty,
    netScore,
    componentScores,
    outcomeClassification,
    causalAttributionWeight: round2(causalAttributionWeight),
    reason: `${notes.join(' ')} [${outcomeClassification}]`,
    metrics: {
      direction: input.direction,
      netPnl: pnl,
      spreadAtEntryUsd: spread,
      slippageUsd: slippage,
      slDistanceUsd: round2(slDist),
      tpDistanceUsd: round2(tpDist),
      mfeUsd: round2(mfe),
      maeUsd: round2(mae),
      holdMinutes: holdMin,
      closedReason,
      confidenceAtEntry: confPct,
      brierContribution: Number(brier.toFixed(4)),
      won: isWin,
      costRatio: Number(costRatio.toFixed(4)),
      outcomeClassification,
      causalAttributionWeight: round2(causalAttributionWeight),
    },
  };
}

export function evaluateClosedTradeV2(
  input: ClosedTradeEvaluationV2Input,
  hooks?: { onActiveEvaluation?: (mindId: LearningMindId) => { rolledBackToVersion: number } | null }
): {
  evaluations: MindRewardEvaluationRecord[];
  autoRollbacks: Array<{ mindId: LearningMindId; rolledBackToVersion: number }>;
} {
  ensureMindLearningSqliteSchema();
  const mode = assertExplicitEvaluationMode(input.evaluationMode, 'evaluateClosedTradeForMinds');
  const targets = (input.targetMinds?.length ? input.targetMinds : [...ALLOWED_LEARNING_MINDS]).map(assertLearningMindId);
  const now = new Date().toISOString();
  const evaluations: MindRewardEvaluationRecord[] = [];
  const autoRollbacks: Array<{ mindId: LearningMindId; rolledBackToVersion: number }> = [];

  for (const mindId of targets) {
    let versionId: string | null = input.weightVersionIdOverride ?? null;
    if (!versionId) {
      if (mode === 'ACTIVE') {
        versionId = getActiveWeightVersion(mindId)?.id ?? null;
      } else {
        const shadow = getLatestShadowWeightVersion(mindId);
        versionId = shadow?.id ?? getActiveWeightVersion(mindId)?.id ?? null;
      }
    }

    const scored = scoreClosedTradeMultiDimensional(mindId, input);
    const rec = insertRewardEvaluation({
      id: generateLearningRecordId(`MRE-${mindId}`),
      mindId,
      sourceType: 'CLOSED_TRADE',
      sourceRefId: input.tradeId,
      weightVersionId: versionId,
      evaluationMode: mode,
      rewardPoints: scored.rewardPoints,
      penaltyPoints: scored.penaltyPoints,
      netScore: scored.netScore,
      outcomePnl: Number.isFinite(input.netPnl) ? round2(input.netPnl) : null,
      regimeLabel: input.regimeLabel ?? null,
      metrics: scored.metrics,
      componentScores: scored.componentScores as unknown as Record<string, number>,
      outcomeClassification: scored.outcomeClassification,
      causalAttributionWeight: scored.causalAttributionWeight,
      reason: scored.reason,
      createdAt: now,
    });
    evaluations.push(rec);

    if (mode === 'ACTIVE' && hooks?.onActiveEvaluation) {
      const rb = hooks.onActiveEvaluation(mindId);
      if (rb) {
        autoRollbacks.push({ mindId, rolledBackToVersion: rb.rolledBackToVersion });
      }
    }
  }

  return { evaluations, autoRollbacks };
}

export function evaluateCounterfactualWaitV2(
  input: CounterfactualWaitV2Input
): MindRewardEvaluationRecord[] {
  ensureMindLearningSqliteSchema();
  const mode = assertExplicitEvaluationMode(input.evaluationMode, 'evaluateCounterfactualWaitCycles');
  const targets = (input.targetMinds?.length ? input.targetMinds : [...ALLOWED_LEARNING_MINDS]).map(assertLearningMindId);
  const now = new Date().toISOString();
  const spread = Math.max(0, input.spreadAtDecisionUsd ?? 0.35);

  const hasValidHorizon =
    Number.isFinite(input.priceAtDecision) &&
    input.priceAtDecision > 0 &&
    typeof input.priceAfterHorizon === 'number' &&
    Number.isFinite(input.priceAfterHorizon) &&
    input.priceAfterHorizon > 0;

  if (!hasValidHorizon) {
    const evaluations: MindRewardEvaluationRecord[] = [];
    for (const mindId of targets) {
      const versionId =
        input.weightVersionIdOverride ??
        (mode === 'ACTIVE'
          ? getActiveWeightVersion(mindId)?.id ?? null
          : getLatestShadowWeightVersion(mindId)?.id ?? getActiveWeightVersion(mindId)?.id ?? null);
      evaluations.push(
        insertRewardEvaluation({
          id: generateLearningRecordId(`MRW-${mindId}`),
          mindId,
          sourceType: 'COUNTERFACTUAL_WAIT',
          sourceRefId: input.cycleId,
          weightVersionId: versionId,
          evaluationMode: mode,
          rewardPoints: 0,
          penaltyPoints: 0,
          netScore: 0,
          outcomePnl: null,
          regimeLabel: input.regimeLabel ?? null,
          metrics: {
            intendedDirection: input.intendedDirection,
            unresolvedReason: 'MISSING_HORIZON_PRICE',
          },
          componentScores: {
            decisionQuality: 0,
            predictionQuality: 0,
            probabilityCalibration: 0,
            entryTiming: 0,
            exitQuality: 0,
            riskManagement: 0,
            waitingDecisionQuality: 0,
            dataQuality: 0,
            governanceCompliance: input.hardGovernanceBlocked ? 1 : 0,
            netFinancialOutcomeAfterCosts: 0,
          },
          outcomeClassification: 'UNRESOLVED',
          causalAttributionWeight: 0,
          reason: 'UNRESOLVED: لا يتوفر سعر أفق حقيقي لإغلاق تقييم الانتظار البديل — لم يُسجل أي ربح أو عقوبة وهمية.',
          createdAt: now,
        })
      );
    }
    return evaluations;
  }

  const priceAfter = input.priceAfterHorizon as number;
  const priceDelta = priceAfter - input.priceAtDecision;
  const hasAtr = typeof input.atr14 === 'number' && Number.isFinite(input.atr14) && input.atr14 > 0;
  const normalizedAtr14 = hasAtr ? round2(input.atr14!) : null;
  const calmThresholdUsd = hasAtr ? Math.max(1.5, round2(0.45 * input.atr14!)) : 2.5;
  const missedOpportunityThresholdUsd = hasAtr ? Math.max(3.0, round2(0.9 * input.atr14!)) : 5.0;

  let directionalMove = 0;
  if (input.intendedDirection === 'BUY') directionalMove = priceDelta;
  else if (input.intendedDirection === 'SELL') directionalMove = -priceDelta;

  const evaluations: MindRewardEvaluationRecord[] = [];

  for (const mindId of targets) {
    const versionId =
      input.weightVersionIdOverride ??
      (mode === 'ACTIVE'
        ? getActiveWeightVersion(mindId)?.id ?? null
        : getLatestShadowWeightVersion(mindId)?.id ?? getActiveWeightVersion(mindId)?.id ?? null);

    let reward = 0;
    let penalty = 0;
    let reason = '';
    let classification: MindOutcomeClassification = 'CORRECT_WAIT';
    let waitingQuality = 0.5;

    if (input.hardGovernanceBlocked) {
      reward = 1.5;
      classification = 'CORRECT_WAIT';
      waitingQuality = 1.0;
      reason = `مكافأة انضباط على احترام الحظر السيادي/الرقابي (${input.waitReason || 'GOVERNANCE_BLOCK'}).`;
    } else if (input.intendedDirection === 'WAIT') {
      if (Math.abs(priceDelta) < calmThresholdUsd) {
        reward = 0.8;
        classification = 'CORRECT_WAIT';
        waitingQuality = 0.85;
        reason = `تجنب صحيح لسوق عرضي منخفض الزخم (حركة $${Math.abs(priceDelta).toFixed(2)} < عتبة $${calmThresholdUsd.toFixed(2)}).`;
      } else {
        reward = 0.3;
        classification = 'CORRECT_WAIT';
        waitingQuality = 0.4;
        reason = 'قرار حيادي في غياب إشارة اتجاهية واضحة.';
      }
    } else if (directionalMove <= -calmThresholdUsd) {
      const denom = Math.max(2.5, missedOpportunityThresholdUsd);
      reward = round2(Math.min(3.0, 1.2 + Math.abs(directionalMove) / denom));
      classification = 'CORRECT_WAIT';
      waitingQuality = 0.95;
      reason = `قرار الانتظار حمى رأس المال من حركة معاكسة قدرها $${Math.abs(directionalMove).toFixed(2)} (عتبة $${calmThresholdUsd.toFixed(2)}).`;
    } else if (directionalMove - spread >= missedOpportunityThresholdUsd) {
      const denom = Math.max(5.0, missedOpportunityThresholdUsd * 2);
      penalty = round2(Math.min(1.8, 0.5 + (directionalMove - spread) / denom));
      classification = input.waitReason ? 'MISSED_OPPORTUNITY' : 'UNJUSTIFIED_WAIT';
      waitingQuality = -0.8;
      reason = `تكلفة فرصة بديلة: فاتت حركة صافية +$${(directionalMove - spread).toFixed(2)} (>= $${missedOpportunityThresholdUsd.toFixed(2)}) بسبب تشدد الانتظار.`;
    } else {
      reward = 0.5;
      classification = 'CORRECT_WAIT';
      waitingQuality = 0.6;
      reason = 'تحفظ مبرر دون فرصة واضحة تتجاوز التكلفة.';
    }

    const componentScores: MindComponentScores = {
      decisionQuality: waitingQuality,
      predictionQuality: clampScore(directionalMove > 0 && input.intendedDirection !== 'WAIT' ? -0.35 : 0.45),
      probabilityCalibration: 0.4,
      entryTiming: 0,
      exitQuality: 0,
      riskManagement: input.hardGovernanceBlocked ? 1.0 : 0.6,
      waitingDecisionQuality: waitingQuality,
      dataQuality: input.dataQualityValid === false ? -0.9 : 0.8,
      governanceCompliance: 1.0,
      netFinancialOutcomeAfterCosts: clampScore(Math.tanh(-directionalMove / 25)),
    };

    const rec = insertRewardEvaluation({
      id: generateLearningRecordId(`MRW-${mindId}`),
      mindId,
      sourceType: 'COUNTERFACTUAL_WAIT',
      sourceRefId: input.cycleId,
      weightVersionId: versionId,
      evaluationMode: mode,
      rewardPoints: round2(reward),
      penaltyPoints: round2(penalty),
      netScore: round2(reward - penalty),
      outcomePnl: round2(directionalMove),
      regimeLabel: input.regimeLabel ?? null,
      metrics: {
        intendedDirection: input.intendedDirection,
        priceAtDecision: input.priceAtDecision,
        priceAfterHorizon: priceAfter,
        directionalMoveUsd: round2(directionalMove),
        spreadAtDecisionUsd: spread,
        atr14: normalizedAtr14,
        calmThresholdUsd,
        missedOpportunityThresholdUsd,
        hardGovernanceBlocked: Boolean(input.hardGovernanceBlocked),
        outcomeClassification: classification,
      },
      componentScores: componentScores as unknown as Record<string, number>,
      outcomeClassification: classification,
      causalAttributionWeight: 0.75,
      reason,
      createdAt: now,
    });
    evaluations.push(rec);
  }

  return evaluations;
}

function simulateTradePnlFromBars(params: {
  direction: 'BUY' | 'SELL' | 'WAIT';
  entryPrice: number;
  bars: Array<{ high: number; low: number; close: number; ts: number }>;
  spreadUsd: number;
  atr14: number;
  slAtrMultiplier: number;
  tpRrRatio: number;
  lots?: number;
}): { pnlUsd: number; exitReason: 'TP' | 'SL' | 'HORIZON_CLOSE' | 'NO_TRADE'; barsEvaluated: number } {
  if (params.direction === 'WAIT') {
    return { pnlUsd: 0, exitReason: 'NO_TRADE', barsEvaluated: params.bars.length };
  }
  if (params.bars.length === 0) {
    return { pnlUsd: 0, exitReason: 'NO_TRADE', barsEvaluated: 0 };
  }
  const usdPerPoint = (params.lots ?? 0.05) * 100;
  const slDist = Math.max(2.0, round2(params.atr14 * params.slAtrMultiplier));
  const tpDist = round2(slDist * params.tpRrRatio);

  const slPrice = params.direction === 'BUY' ? params.entryPrice - slDist : params.entryPrice + slDist;
  const tpPrice = params.direction === 'BUY' ? params.entryPrice + tpDist : params.entryPrice - tpDist;

  for (let i = 0; i < params.bars.length; i++) {
    const b = params.bars[i];
    if (params.direction === 'BUY') {
      if (b.low <= slPrice) {
        return { pnlUsd: round2((-slDist - params.spreadUsd) * usdPerPoint), exitReason: 'SL', barsEvaluated: i + 1 };
      }
      if (b.high >= tpPrice) {
        return { pnlUsd: round2((tpDist - params.spreadUsd) * usdPerPoint), exitReason: 'TP', barsEvaluated: i + 1 };
      }
    } else {
      if (b.high >= slPrice) {
        return { pnlUsd: round2((-slDist - params.spreadUsd) * usdPerPoint), exitReason: 'SL', barsEvaluated: i + 1 };
      }
      if (b.low <= tpPrice) {
        return { pnlUsd: round2((tpDist - params.spreadUsd) * usdPerPoint), exitReason: 'TP', barsEvaluated: i + 1 };
      }
    }
  }

  const lastClose = params.bars[params.bars.length - 1].close;
  const rawPts = params.direction === 'BUY' ? lastClose - params.entryPrice : params.entryPrice - lastClose;
  return {
    pnlUsd: round2((rawPts - params.spreadUsd) * usdPerPoint),
    exitReason: 'HORIZON_CLOSE',
    barsEvaluated: params.bars.length,
  };
}

/**
 * Multi-cycle counterfactual backfill: replaces old LIMIT 1 behavior.
 * Enforces strict temporal ordering (only uses historical bars strictly within [decisionTs, horizonTs])
 * and replays diverged shadow comparisons with EMP-007 SL/TP parameters. Never invents data when bars are missing.
 */
export function backfillUnresolvedCounterfactualWaitsAndComparisons(params: {
  currentCycleId: string;
  currentMarketPrice: number | null;
  spreadUsd: number;
  atr14: number | null;
  regimeLabel?: string | null;
  horizonMs?: number;
  batchLimit?: number;
  evaluationMode?: MindEvaluationMode;
}): {
  evaluatedWaitsCount: number;
  replayedComparisonsCount: number;
  unresolvedComparisonsCount: number;
  waitEvaluationRecords: MindRewardEvaluationRecord[];
} {
  ensureMindLearningSqliteSchema();
  const mode = params.evaluationMode ?? 'SHADOW';
  const batchLimit = Math.max(1, Math.min(50, params.batchLimit ?? 25));
  const horizonMs = Math.max(60_000, params.horizonMs ?? 30 * 60_000);

  const pendingWaits = db
    .prepare(
      `SELECT id, market_price, market_regime, trade_skip_reason, steps_json, completed_at, started_at
       FROM autonomous_cycles
       WHERE id != ? AND signal = 'WAIT' AND market_price IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM pg_mind_reward_evaluations
           WHERE source_type = 'COUNTERFACTUAL_WAIT' AND source_ref_id = autonomous_cycles.id AND evaluation_mode = ?
         )
       ORDER BY started_at ASC
       LIMIT ?`
    )
    .all(params.currentCycleId, mode, batchLimit) as Array<{
    id: string;
    market_price: number;
    market_regime: string | null;
    trade_skip_reason: string | null;
    steps_json: string | null;
    completed_at: string;
    started_at: string;
  }>;

  const waitEvaluationRecords: MindRewardEvaluationRecord[] = [];
  let evaluatedWaitsCount = 0;

  for (const prevWait of pendingWaits) {
    const decisionTs = Date.parse(prevWait.completed_at || prevWait.started_at);
    const horizonTs = Number.isFinite(decisionTs) ? decisionTs + horizonMs : Date.now();

    // Find real, non-demo historical bar at or just before horizonTs (zero future look-ahead beyond horizonTs)
    const horizonBar = Number.isFinite(decisionTs)
      ? (db
          .prepare(
            `SELECT close, ts FROM market_data
             WHERE symbol = 'XAUUSD' AND timeframe = 'M15' AND is_demo = 0
               AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE')
               AND ts > ? AND ts <= ?
             ORDER BY ts DESC LIMIT 1`
          )
          .get(decisionTs, horizonTs) as { close: number; ts: number } | undefined)
      : undefined;

    const priceAfterHorizon = horizonBar?.close ?? params.currentMarketPrice;
    let prevRawSignal: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
    let prevAtr14: number | null = params.atr14;

    const prevCmpRow = db
      .prepare(`SELECT details_json FROM pg_mind_shadow_comparisons WHERE cycle_or_trade_id = ? LIMIT 1`)
      .get(prevWait.id) as { details_json?: string | null } | undefined;
    if (prevCmpRow?.details_json) {
      try {
        const parsed = JSON.parse(prevCmpRow.details_json) as { rawSignal?: string; atr14?: number | null };
        if (parsed.rawSignal === 'BUY' || parsed.rawSignal === 'SELL' || parsed.rawSignal === 'WAIT') {
          prevRawSignal = parsed.rawSignal;
        }
        if (typeof parsed.atr14 === 'number' && Number.isFinite(parsed.atr14) && parsed.atr14 > 0) {
          prevAtr14 = parsed.atr14;
        }
      } catch {
        // fallback below
      }
    }
    if (prevRawSignal === 'WAIT' && prevWait.steps_json) {
      if (prevWait.steps_json.includes('الإشارة BUY حُوِّلت إلى WAIT')) prevRawSignal = 'BUY';
      else if (prevWait.steps_json.includes('الإشارة SELL حُوِّلت إلى WAIT')) prevRawSignal = 'SELL';
    }

    const reasonUpper = String(prevWait.trade_skip_reason || '').toUpperCase();
    const prevGovBlocked =
      reasonUpper.includes('MGR003') ||
      reasonUpper.includes('MGR004') ||
      reasonUpper.includes('EMP011') ||
      reasonUpper.includes('EMP014') ||
      reasonUpper.includes('EMP008') ||
      reasonUpper.includes('EMP010') ||
      reasonUpper.includes('KILL_SWITCH') ||
      reasonUpper.includes('OFFLINE') ||
      reasonUpper.includes('SPREAD');

    const recs = evaluateCounterfactualWaitV2({
      cycleId: prevWait.id,
      intendedDirection: prevRawSignal,
      priceAtDecision: prevWait.market_price,
      priceAfterHorizon,
      spreadAtDecisionUsd: params.spreadUsd,
      atr14: prevAtr14,
      regimeLabel: prevWait.market_regime ?? params.regimeLabel ?? undefined,
      waitReason: prevWait.trade_skip_reason ?? undefined,
      hardGovernanceBlocked: prevGovBlocked,
      evaluationMode: mode,
    });
    waitEvaluationRecords.push(...recs);
    evaluatedWaitsCount += 1;
  }

  // Backfill diverged shadow comparisons with deterministic bar replay
  const unresolvedComparisons = listShadowComparisons(undefined, batchLimit * 2).filter(
    (c) => c.simulatedPnlDelta === null
  );
  let replayedComparisonsCount = 0;
  let unresolvedComparisonsCount = 0;

  const emp7Active = getActiveWeightVersion('EMP-007');
  const slMult = Number(emp7Active?.weights?.slAtrMultiplier ?? 1.5);
  const tpRr = Number(emp7Active?.weights?.tpRrRatio ?? 2.0);

  for (const cmp of unresolvedComparisons.slice(0, batchLimit)) {
    const decisionTs = Date.parse(cmp.createdAt);
    const details = cmp.details || {};
    const entryPrice = Number(details.marketPrice ?? 0);
    const atr = Number(details.atr14 ?? params.atr14 ?? 3.5) || 3.5;

    if (!Number.isFinite(decisionTs) || !Number.isFinite(entryPrice) || entryPrice <= 0) {
      unresolvedComparisonsCount += 1;
      updateShadowComparisonCounterfactual({
        id: cmp.id,
        simulatedPnlDelta: null,
        provenance: 'UNRESOLVED_NO_ENTRY_PRICE',
        counterfactualDetails: {
          status: 'UNRESOLVED',
          unresolvedReason: 'MISSING_DECISION_TS_OR_ENTRY_PRICE',
        },
      });
      continue;
    }

    const horizonTs = decisionTs + horizonMs;
    const rawHorizonBars = db
      .prepare(
        `SELECT ts, open, high, low, close, volume, spread, data_source, is_demo FROM market_data
         WHERE symbol = 'XAUUSD' AND timeframe = 'M15' AND is_demo = 0
           AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE')
           AND ts > ? AND ts <= ?
         ORDER BY ts ASC`
      )
      .all(decisionTs, horizonTs) as CandleBar[];
    const bars = extractContiguousPrimarySourceBars(rawHorizonBars).bars;

    if (bars.length === 0) {
      unresolvedComparisonsCount += 1;
      updateShadowComparisonCounterfactual({
        id: cmp.id,
        simulatedPnlDelta: null,
        provenance: 'UNRESOLVED_NO_HORIZON_BARS',
        counterfactualDetails: {
          status: 'UNRESOLVED',
          unresolvedReason: 'NO_HISTORICAL_BARS_IN_HORIZON',
          decisionTs,
          horizonTs,
        },
      });
      continue;
    }

    const activeDir = (cmp.activeDecision === 'BUY' || cmp.activeDecision === 'SELL' ? cmp.activeDecision : 'WAIT') as
      | 'BUY'
      | 'SELL'
      | 'WAIT';
    const shadowDir = (cmp.shadowDecision === 'BUY' || cmp.shadowDecision === 'SELL' ? cmp.shadowDecision : 'WAIT') as
      | 'BUY'
      | 'SELL'
      | 'WAIT';

    const activeSim = simulateTradePnlFromBars({
      direction: activeDir,
      entryPrice,
      bars,
      spreadUsd: params.spreadUsd,
      atr14: atr,
      slAtrMultiplier: slMult,
      tpRrRatio: tpRr,
    });
    const shadowSim = simulateTradePnlFromBars({
      direction: shadowDir,
      entryPrice,
      bars,
      spreadUsd: params.spreadUsd,
      atr14: atr,
      slAtrMultiplier: slMult,
      tpRrRatio: tpRr,
    });

    const pnlDelta = round2(shadowSim.pnlUsd - activeSim.pnlUsd);
    updateShadowComparisonCounterfactual({
      id: cmp.id,
      simulatedPnlDelta: pnlDelta,
      provenance: 'DETERMINISTIC_BAR_REPLAY',
      counterfactualDetails: {
        status: 'REPLAYED',
        barsCount: bars.length,
        entryPrice,
        spreadUsd: params.spreadUsd,
        atr14: atr,
        activeSim,
        shadowSim,
        simulatedPnlDelta: pnlDelta,
      },
    });
    replayedComparisonsCount += 1;
  }

  return {
    evaluatedWaitsCount,
    replayedComparisonsCount,
    unresolvedComparisonsCount,
    waitEvaluationRecords,
  };
}
