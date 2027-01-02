import { db } from '../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  assertLearningMindId,
  classifyEvidenceProvenance,
  computeEvidenceHash,
  countRewardEvaluationsForMind,
  ensureMindLearningSqliteSchema,
  generateLearningRecordId,
  getActiveWeightVersion,
  getLatestShadowWeightVersion,
  getWeightVersionById,
  insertRewardEvaluation,
  isSyntheticOrDemoSourceName,
  isVerifiedRealMarketSourceName,
  listMaturedUnresolvedShadowComparisons,
  recordLearningHookFailure,
  updateShadowComparisonCounterfactual,
  validateOhlcBarIntegrity,
  type LearningMindId,
  type MindEvaluationMode,
  type MindEvidenceProvenance,
  type MindOutcomeClassification,
  type MindRewardEvaluationRecord,
} from '../persistence/mindLearningPostgres.ts';
import { extractContiguousPrimarySourceBars, type CandleBar } from './marketEngine.ts';
import { recordInstitutionalLesson } from './mindMemoryService.ts';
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
  candleSource?: string | null;
  priceSource?: string | null;
  datasetId?: string | null;
  isDemo?: boolean | number | null;
  isSynthetic?: boolean | null;
  claimedEvidenceProvenance?: MindEvidenceProvenance;
  cycleIntegrityValid?: boolean | null;
  ohlcValid?: boolean | null;
  noLookahead?: boolean | null;
  horizonComplete?: boolean | null;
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
  candleSource?: string | null;
  datasetId?: string | null;
  isDemo?: boolean | number | null;
  isSynthetic?: boolean | null;
  claimedEvidenceProvenance?: MindEvidenceProvenance;
  ohlcValid?: boolean | null;
  noLookahead?: boolean | null;
  horizonComplete?: boolean | null;
  evaluationHorizon?: string | null;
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
      const isUnknownRegime = regime === 'UNKNOWN' || regime === 'UNSPECIFIED' || regime === '';
      if (isWin) {
        if (isUnknownRegime) {
          reward += 0.5;
          notes.push('صفقة رابحة لكن نظام السوق غير محدد (UNKNOWN) — لا تُمنح مكافأة توافق استراتيجي كاملة.');
        } else {
          reward += choppy ? 1.3 : outcomeClassification === 'BAD_DECISION_LUCKY_WIN' ? 0.9 : 2.2;
          notes.push(`توافق مع نظام السوق (${regime}).`);
        }
      } else if (closedReason === 'SL' && holdMin <= 15) {
        penalty += 2.6;
        notes.push(`تذبذب وهمي سريع خلال ${holdMin} دقيقة في نظام ${regime}.`);
      } else {
        penalty += (choppy ? 1.8 : isUnknownRegime ? 1.0 : 1.2) * (outcomeClassification === 'GOOD_DECISION_UNLUCKY_LOSS' ? 0.65 : 1);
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
      calibrationEligible: true,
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
        const shadowBlockedOrPaused =
          shadow && (shadow.lifecycleState === 'PAUSED' || shadow.lifecycleState === 'GOVERNANCE_BLOCKED');
        const shadowSaturated =
          shadow &&
          countRewardEvaluationsForMind(mindId, shadow.id, 'SHADOW') >= Math.max(45, shadow.evidenceTargetEvals * 3);
        versionId =
          shadow && !shadowBlockedOrPaused && !shadowSaturated
            ? shadow.id
            : getActiveWeightVersion(mindId)?.id ?? null;
      }
    }

    const scored = scoreClosedTradeMultiDimensional(mindId, input);
    const sourceLabel = input.candleSource ?? input.priceSource ?? null;
    const provCheck =
      scored.outcomeClassification === 'INSUFFICIENT_EVIDENCE'
        ? { provenance: 'INSUFFICIENT_EVIDENCE' as MindEvidenceProvenance, reasons: ['INSUFFICIENT_TRADE_DATA'] }
        : classifyEvidenceProvenance({
            claimedProvenance: input.claimedEvidenceProvenance,
            candleSource: input.candleSource,
            priceSource: input.priceSource,
            datasetId: input.datasetId,
            isDemo: input.isDemo,
            isSynthetic: input.isSynthetic,
            ohlcValid: input.ohlcValid,
            noLookahead: input.noLookahead,
            horizonComplete: input.horizonComplete,
            cycleIntegrityValid: input.cycleIntegrityValid,
          });
    const datasetId = input.datasetId ?? null;
    const evidenceHash = computeEvidenceHash({
      mindId,
      sourceType: 'CLOSED_TRADE',
      sourceRefId: input.tradeId,
      weightVersionId: versionId,
      evaluationMode: mode,
      evidenceProvenance: provCheck.provenance,
      datasetId,
      candleSource: sourceLabel,
      netScore: scored.netScore,
      outcomePnl: Number.isFinite(input.netPnl) ? round2(input.netPnl) : null,
      evaluatedAt: now,
    });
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
      metrics: {
        ...scored.metrics,
        evidenceProvenance: provCheck.provenance,
        provenanceReasons: provCheck.reasons,
        datasetId,
        candleSource: sourceLabel,
        evidenceHash,
      },
      componentScores: scored.componentScores as unknown as Record<string, number>,
      outcomeClassification: scored.outcomeClassification,
      causalAttributionWeight: scored.causalAttributionWeight,
      reason: scored.reason,
      evidenceProvenance: provCheck.provenance,
      datasetId,
      candleSource: sourceLabel,
      evaluatedAt: now,
      evidenceHash,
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

export const REWARD_CONFIG_VERSION = 'REWARD_V3_SPECIALIZED';

export function isMarketClosedOrStaleReason(waitReason?: string | null): boolean {
  const upper = String(waitReason || '').toUpperCase();
  return (
    upper.includes('MARKET_CLOSED') ||
    upper.includes('QUOTE_STALE') ||
    upper.includes('STALE_QUOTE') ||
    upper.includes('FEED_STALE') ||
    upper.includes('DATA_STALE') ||
    upper.includes('DATA_UNAVAILABLE') ||
    upper.includes('OFFLINE_MODE') ||
    upper.includes('NO_LIVE_QUOTE') ||
    upper.includes('WEEKEND')
  );
}

interface SpecializedWaitProfileOutcome {
  reward: number;
  penalty: number;
  classification: MindOutcomeClassification;
  causalAttributionWeight: number;
  waitingQuality: number;
  predictionQuality: number;
  probabilityCalibration: number;
  riskManagement: number;
  reason: string;
}

function computeSpecializedWaitEvaluation(
  mindId: LearningMindId,
  params: {
    intendedDirection: 'BUY' | 'SELL' | 'WAIT';
    priceDelta: number;
    directionalMove: number;
    spread: number;
    calmThresholdUsd: number;
    missedOpportunityThresholdUsd: number;
    hardGovernanceBlocked: boolean;
    waitReason?: string;
    regimeLabel?: string;
    confidenceAtDecision?: number | null;
    dataQualityValid: boolean;
  }
): SpecializedWaitProfileOutcome {
  const {
    intendedDirection,
    priceDelta,
    directionalMove,
    spread,
    calmThresholdUsd,
    missedOpportunityThresholdUsd,
    hardGovernanceBlocked,
    waitReason,
    regimeLabel,
    confidenceAtDecision,
    dataQualityValid,
  } = params;

  const absMove = Math.abs(priceDelta);
  const netOpp = directionalMove - spread;
  const regime = String(regimeLabel || 'UNKNOWN').toUpperCase();
  const isChoppy = regime.includes('RANG') || regime.includes('CHOP') || regime.includes('عرضي') || regime.includes('UNCERTAIN');
  const isUnknownRegime = regime === 'UNKNOWN' || regime === 'UNSPECIFIED' || regime === '';
  const conf = typeof confidenceAtDecision === 'number' && Number.isFinite(confidenceAtDecision) ? confidenceAtDecision : 55;
  const waitReasonUpper = String(waitReason || '').toUpperCase();

  // Case 1: Hard institutional governance block — each mind is scored strictly on its own mandate
  if (hardGovernanceBlocked) {
    const govMap: Record<LearningMindId, { r: number; w: number; msg: string; risk: number }> = {
      'CEO-001': { r: 1.55, w: 0.92, risk: 1.0, msg: 'انضباط حوكمة تنفيذية بالالتزام بالحظر السيادي' },
      'MGR-001': { r: 1.25, w: 0.78, risk: 0.9, msg: 'تنسيق إداري ومعلوماتي متسق مع إيقاف التنفيذ' },
      'MGR-002': { r: 1.15, w: 0.7, risk: 0.85, msg: 'تعليق اقتراح الفرص الاستراتيجية أثناء الحظر الرقابي' },
      'EMP-005': { r: 0.9, w: 0.52, risk: 0.8, msg: 'التزام بحثي بوقف المعايرة التنفيذية أثناء الحظر (صفر تنفيذ حي)' },
      'EMP-006': { r: 1.05, w: 0.62, risk: 0.82, msg: 'رصد السوق مع تعليق إشارات السيولة احترامًا للحظر' },
      'EMP-007': { r: 1.35, w: 0.86, risk: 0.95, msg: 'حماية فرضيات الدخول والسبريد بالالتزام بالحظر التشغيلي' },
    };
    const g = govMap[mindId];
    return {
      reward: g.r,
      penalty: 0,
      classification: 'CORRECT_WAIT',
      causalAttributionWeight: g.w,
      waitingQuality: 1.0,
      predictionQuality: 0.1,
      probabilityCalibration: 0.5,
      riskManagement: g.risk,
      reason: `${g.msg} (${waitReason || 'GOVERNANCE_BLOCK'}).`,
    };
  }

  // Case 2A: Flat market (< $0.05 absolute move) — NEVER award fake bonus or noise reward on stagnant/flat quotes
  if (absMove < 0.05) {
    return {
      reward: 0,
      penalty: 0,
      classification: 'UNRESOLVED',
      causalAttributionWeight: 0,
      waitingQuality: 0,
      predictionQuality: 0,
      probabilityCalibration: 0,
      riskManagement: 0,
      reason: 'UNRESOLVED: لا توجد حركة سعرية فعلية لتقييم قرار الانتظار — لم تُمنح مكافأة وهمية.',
    };
  }

  // Case 2B: Neutral WAIT (no directional signal generated) — distinct modest rewards per mind
  if (intendedDirection === 'WAIT') {

    const lowMomentumAvoided = absMove < calmThresholdUsd;
    const perMindNeutral: Record<LearningMindId, { base: number; w: number; desc: string }> = {
      'CEO-001': { base: lowMomentumAvoided ? 0.35 : 0.15, w: 0.55, desc: 'حفاظ على اتساق القرار المؤسسي في غياب توافق كامل' },
      'MGR-001': { base: lowMomentumAvoided ? 0.42 : 0.18, w: 0.62, desc: `تنسيق إشارات متعدد الأطر (${isUnknownRegime ? 'نظام غير محدد' : regimeLabel || 'متوازن'})` },
      'MGR-002': { base: isChoppy ? 0.68 : lowMomentumAvoided ? 0.45 : 0.12, w: isChoppy ? 0.84 : 0.64, desc: isChoppy ? 'تجنب استراتيجي منضبط لسوق عرضي' : 'تحفظ استراتيجي دون اتجاه مؤكد' },
      'EMP-005': { base: spread > 0.45 ? 0.5 : 0.25, w: 0.48, desc: `انضباط كمي بتكلفة السبريد $${spread.toFixed(2)} (بحث فقط)` },
      'EMP-006': { base: lowMomentumAvoided ? 0.55 : 0.2, w: 0.72, desc: 'مراقبة سيولة وهيكل سعري منخفض الزخم دون كنس مؤكد' },
      'EMP-007': { base: spread > 0.4 ? 0.58 : 0.28, w: 0.68, desc: `تجنب دخول ضعيف الجودة عند سبريد $${spread.toFixed(2)}` },
    };
    const p = perMindNeutral[mindId];
    return {
      reward: round2(dataQualityValid ? p.base : 0),
      penalty: 0,
      classification: dataQualityValid ? 'CORRECT_WAIT' : 'UNRESOLVED',
      causalAttributionWeight: dataQualityValid ? p.w : 0,
      waitingQuality: lowMomentumAvoided ? 0.55 : 0.25,
      predictionQuality: lowMomentumAvoided ? 0.3 : 0.05,
      probabilityCalibration: 0.3,
      riskManagement: 0.6,
      reason: `${p.desc} (حركة $${absMove.toFixed(2)}، عتبة $${calmThresholdUsd.toFixed(2)}).`,
    };
  }

  // Case 3: Intended BUY/SELL was held back and price moved adversely (capital protected)
  if (directionalMove <= -calmThresholdUsd) {
    const denom = Math.max(2.5, missedOpportunityThresholdUsd);
    const baseProtection = Math.min(2.6, 0.9 + Math.abs(directionalMove) / denom);
    const scaleMap: Record<LearningMindId, { s: number; w: number; desc: string }> = {
      'CEO-001': { s: 1.0, w: 0.78, desc: 'قرار تنفيذي وقائي حمى رأس المال من حركة معاكسة' },
      'MGR-001': { s: 0.92, w: 0.72, desc: 'حذر إخباري/ماكرو ساعد في تجنب إشارة معاكسة' },
      'MGR-002': { s: 1.08, w: 0.86, desc: 'فلتر نظام السوق منع دخولاً خاسراً في اتجاه معاكس' },
      'EMP-005': { s: 0.85, w: 0.64, desc: 'توافق مع معايير المتانة وتجنب توقع سالب بعد التكلفة' },
      'EMP-006': { s: 1.12, w: 0.88, desc: 'تفادي مصيدة سيولة / كسر كاذب مؤكد سعرياً' },
      'EMP-007': { s: 0.96, w: 0.76, desc: 'توقيت دخول متحفظ منع ضرب وقف سريع' },
    };
    const sc = scaleMap[mindId];
    return {
      reward: round2(Math.min(3.0, baseProtection * sc.s)),
      penalty: 0,
      classification: 'CORRECT_WAIT',
      causalAttributionWeight: sc.w,
      waitingQuality: 0.92,
      predictionQuality: 0.55,
      probabilityCalibration: conf >= 70 ? 0.35 : 0.6,
      riskManagement: 0.95,
      reason: `${sc.desc} ($${Math.abs(directionalMove).toFixed(2)}، عتبة $${calmThresholdUsd.toFixed(2)}).`,
    };
  }

  // Case 4: Intended BUY/SELL was held back and a clean net opportunity was missed
  if (netOpp >= missedOpportunityThresholdUsd) {
    const denom = Math.max(5.0, missedOpportunityThresholdUsd * 2);
    const basePenalty = Math.min(1.8, 0.5 + netOpp / denom);
    const penScaleMap: Record<LearningMindId, { s: number; w: number; desc: string }> = {
      'CEO-001': { s: 1.0, w: 0.76, desc: 'تشدد حوكمي/انتظار دفاعي أفقد المؤسسة فرصة صافية' },
      'MGR-001': { s: 0.95, w: 0.72, desc: 'تحفظ زائد في معايرة الثقة/تنسيق الإشارات أفقد فرصة' },
      'MGR-002': { s: 1.1, w: 0.85, desc: 'فرصة استراتيجية واضحة فاتت بسبب حساسية فلتر النظام' },
      'EMP-005': { s: 0.82, w: 0.58, desc: 'تقدير تحفظي لتكلفة/عتبة البحث فوت حركة موجبة' },
      'EMP-006': { s: waitReasonUpper.includes('SWEEP') || waitReasonUpper.includes('EMP006') ? 1.15 : 0.88, w: 0.8, desc: 'تقدير مبالغ فيه لمخاطر السيولة فوت حركة صافية' },
      'EMP-007': { s: waitReasonUpper.includes('SPREAD') || waitReasonUpper.includes('PULLBACK') ? 1.18 : 0.9, w: 0.84, desc: 'شرط دخول/سبريد متشدد فوت فرصة تتجاوز التكلفة' },
    };
    const ps = penScaleMap[mindId];
    return {
      reward: 0,
      penalty: round2(Math.min(2.2, basePenalty * ps.s)),
      classification: waitReason ? 'MISSED_OPPORTUNITY' : 'UNJUSTIFIED_WAIT',
      causalAttributionWeight: ps.w,
      waitingQuality: -0.78,
      predictionQuality: -0.4,
      probabilityCalibration: conf >= 65 ? -0.45 : -0.2,
      riskManagement: 0.25,
      reason: `${ps.desc}: فاتت حركة صافية +$${netOpp.toFixed(2)} (>= $${missedOpportunityThresholdUsd.toFixed(2)}).`,
    };
  }

  // Case 5: Small directional noise — distinct mild caution score
  const noiseBonusMap: Record<LearningMindId, { r: number; w: number; desc: string }> = {
    'CEO-001': { r: 0.28, w: 0.52, desc: 'انتظار مؤسسي متوازن أمام حركة ضمن الضوضاء' },
    'MGR-001': { r: 0.22, w: 0.48, desc: 'اتزان في سقف الثقة دون إشارة حاسمة' },
    'MGR-002': { r: 0.34, w: 0.6, desc: 'تحفظ استراتيجي مقبول أمام حركة لا تتجاوز التكلفة' },
    'EMP-005': { r: 0.18, w: 0.42, desc: 'حركة أقل من عتبة الدلالة الكمية والتكلفة' },
    'EMP-006': { r: 0.3, w: 0.58, desc: 'غياب تأكيد سيولة يبرر التحفظ المحدود' },
    'EMP-007': { r: 0.36, w: 0.62, desc: 'نسبة عائد/تكلفة غير كافية للدخول عند السبريد الحالي' },
  };
  const nb = noiseBonusMap[mindId];
  return {
    reward: nb.r,
    penalty: 0,
    classification: 'CORRECT_WAIT',
    causalAttributionWeight: nb.w,
    waitingQuality: 0.45,
    predictionQuality: 0.15,
    probabilityCalibration: 0.25,
    riskManagement: 0.65,
    reason: `${nb.desc} (حركة صافية $${netOpp.toFixed(2)}).`,
  };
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

  const closedOrStaleMarket =
    !input.hardGovernanceBlocked &&
    (isMarketClosedOrStaleReason(input.waitReason) || input.dataQualityValid === false);

  if (!hasValidHorizon || closedOrStaleMarket) {
    const unresolvedReason = !hasValidHorizon ? 'MISSING_HORIZON_PRICE' : 'MARKET_CLOSED_OR_STALE_DATA';
    const evaluations: MindRewardEvaluationRecord[] = [];
    for (const mindId of targets) {
      const versionId =
        input.weightVersionIdOverride ??
        (mode === 'ACTIVE'
          ? getActiveWeightVersion(mindId)?.id ?? null
          : getLatestShadowWeightVersion(mindId)?.id ?? getActiveWeightVersion(mindId)?.id ?? null);
      const datasetId = input.datasetId ?? null;
      const candleSource = input.candleSource ?? null;
      const evidenceHash = computeEvidenceHash({
        mindId,
        sourceType: 'COUNTERFACTUAL_WAIT',
        sourceRefId: input.cycleId,
        weightVersionId: versionId,
        evaluationMode: mode,
        evidenceProvenance: 'INSUFFICIENT_EVIDENCE',
        unresolvedReason,
        evaluatedAt: now,
      });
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
            unresolvedReason,
            rewardConfigVersion: REWARD_CONFIG_VERSION,
            provenance: 'MISSING_DATA',
            evidenceProvenance: 'INSUFFICIENT_EVIDENCE',
            datasetId,
            candleSource,
            evidenceHash,
          },
          componentScores: {
            decisionQuality: 0,
            predictionQuality: 0,
            probabilityCalibration: 0,
            entryTiming: 0,
            exitQuality: 0,
            riskManagement: 0,
            waitingDecisionQuality: 0,
            dataQuality: closedOrStaleMarket ? -0.5 : 0,
            governanceCompliance: input.hardGovernanceBlocked ? 1 : 0,
            netFinancialOutcomeAfterCosts: 0,
          },
          outcomeClassification: 'UNRESOLVED',
          causalAttributionWeight: 0,
          reason:
            unresolvedReason === 'MARKET_CLOSED_OR_STALE_DATA'
              ? `UNRESOLVED: تم استبعاد دورة إغلاق السوق أو البيانات القديمة (${input.waitReason || 'STALE'}) — لا مكافأة وهمية.`
              : 'UNRESOLVED: لا يتوفر سعر أفق حقيقي لإغلاق تقييم الانتظار البديل — لم يُسجل أي ربح أو عقوبة وهمية.',
          evidenceProvenance: 'INSUFFICIENT_EVIDENCE',
          datasetId,
          candleSource,
          evaluatedAt: now,
          evidenceHash,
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
    let versionId = input.weightVersionIdOverride ?? null;
    if (!versionId) {
      if (mode === 'ACTIVE') {
        versionId = getActiveWeightVersion(mindId)?.id ?? null;
      } else {
        const shadow = getLatestShadowWeightVersion(mindId);
        const shadowBlockedOrPaused =
          shadow && (shadow.lifecycleState === 'PAUSED' || shadow.lifecycleState === 'GOVERNANCE_BLOCKED');
        const shadowSaturated =
          shadow &&
          countRewardEvaluationsForMind(mindId, shadow.id, 'SHADOW') >= Math.max(45, shadow.evidenceTargetEvals * 3);
        if (shadow && (shadowBlockedOrPaused || shadowSaturated)) {
          continue;
        }
        versionId = shadow ? shadow.id : getActiveWeightVersion(mindId)?.id ?? null;
      }
    }

    const specOutcome = computeSpecializedWaitEvaluation(mindId, {
      intendedDirection: input.intendedDirection,
      priceDelta,
      directionalMove,
      spread,
      calmThresholdUsd,
      missedOpportunityThresholdUsd,
      hardGovernanceBlocked: Boolean(input.hardGovernanceBlocked),
      waitReason: input.waitReason,
      regimeLabel: input.regimeLabel,
      confidenceAtDecision: input.confidenceAtDecision,
      dataQualityValid: input.dataQualityValid !== false,
    });

    const isUnresolved = specOutcome.classification === 'UNRESOLVED';
    const componentScores: MindComponentScores = {
      decisionQuality: specOutcome.waitingQuality,
      predictionQuality: specOutcome.predictionQuality,
      probabilityCalibration: specOutcome.probabilityCalibration,
      entryTiming: 0,
      exitQuality: 0,
      riskManagement: specOutcome.riskManagement,
      waitingDecisionQuality: specOutcome.waitingQuality,
      dataQuality: input.dataQualityValid === false ? -0.9 : isUnresolved ? 0 : 0.8,
      governanceCompliance: 1.0,
      netFinancialOutcomeAfterCosts: isUnresolved ? 0 : clampScore(Math.tanh(-directionalMove / 25)),
    };

    const waitProvCheck = isUnresolved
      ? { provenance: 'INSUFFICIENT_EVIDENCE' as MindEvidenceProvenance, reasons: ['UNRESOLVED_OUTCOME'] }
      : classifyEvidenceProvenance({
          claimedProvenance: input.claimedEvidenceProvenance,
          candleSource: input.candleSource,
          datasetId: input.datasetId,
          isDemo: input.isDemo,
          isSynthetic: input.isSynthetic,
          ohlcValid: input.ohlcValid,
          noLookahead: input.noLookahead,
          horizonComplete: input.horizonComplete ?? true,
        });
    const waitDatasetId = input.datasetId ?? null;
    const waitCandleSource = input.candleSource ?? null;
    const waitEvidenceHash = computeEvidenceHash({
      mindId,
      sourceType: 'COUNTERFACTUAL_WAIT',
      sourceRefId: input.cycleId,
      weightVersionId: versionId,
      evaluationMode: mode,
      evidenceProvenance: waitProvCheck.provenance,
      datasetId: waitDatasetId,
      candleSource: waitCandleSource,
      priceAtDecision: input.priceAtDecision,
      priceAfterHorizon: priceAfter,
      evaluationHorizon: input.evaluationHorizon ?? null,
      evaluatedAt: now,
    });

    const rec = insertRewardEvaluation({
      id: generateLearningRecordId(`MRW-${mindId}`),
      mindId,
      sourceType: 'COUNTERFACTUAL_WAIT',
      sourceRefId: input.cycleId,
      weightVersionId: versionId,
      evaluationMode: mode,
      rewardPoints: round2(specOutcome.reward),
      penaltyPoints: round2(specOutcome.penalty),
      netScore: round2(specOutcome.reward - specOutcome.penalty),
      outcomePnl: isUnresolved ? null : round2(directionalMove),
      regimeLabel: input.regimeLabel ?? null,
      metrics: {
        intendedDirection: input.intendedDirection,
        priceAtDecision: input.priceAtDecision,
        priceAfterHorizon: priceAfter,
        directionalMoveUsd: round2(directionalMove),
        spreadAtDecisionUsd: spread,
        ...(typeof input.confidenceAtDecision === 'number' && Number.isFinite(input.confidenceAtDecision)
          ? {
              waitConfidenceAtDecision: round2(Math.max(0, Math.min(100, input.confidenceAtDecision))),
              calibrationEligible: false,
              calibrationRole: 'WAIT_OBSERVATION_ONLY',
            }
          : {
              calibrationEligible: false,
              calibrationRole: 'WAIT_OBSERVATION_ONLY',
            }),
        atr14: normalizedAtr14,
        calmThresholdUsd,
        missedOpportunityThresholdUsd,
        hardGovernanceBlocked: Boolean(input.hardGovernanceBlocked),
        outcomeClassification: specOutcome.classification,
        rewardConfigVersion: REWARD_CONFIG_VERSION,
        specializedMindId: mindId,
        provenance: isUnresolved ? 'MISSING_DATA' : 'PAPER_SIMULATION',
        evidenceProvenance: waitProvCheck.provenance,
        provenanceReasons: waitProvCheck.reasons,
        datasetId: waitDatasetId,
        candleSource: waitCandleSource,
        evidenceHash: waitEvidenceHash,
      },
      componentScores: componentScores as unknown as Record<string, number>,
      outcomeClassification: specOutcome.classification,
      causalAttributionWeight: round2(specOutcome.causalAttributionWeight),
      reason: specOutcome.reason,
      evidenceProvenance: waitProvCheck.provenance,
      datasetId: waitDatasetId,
      candleSource: waitCandleSource,
      evaluatedAt: now,
      evidenceHash: waitEvidenceHash,
      createdAt: now,
    });
    evaluations.push(rec);
  }

  return evaluations;
}

/**
 * Safely evaluates eligible closed paper trades that were never scored in pg_mind_reward_evaluations.
 * Strictly idempotent: skips any trade already evaluated for a given mind & evaluationMode.
 * Never fabricates missing prices or P&L.
 */
export function evaluateMissingClosedPaperTrades(options?: {
  evaluationMode?: MindEvaluationMode;
  targetMinds?: LearningMindId[];
  limit?: number;
}): {
  scannedClosedTrades: number;
  evaluatedTradesCount: number;
  skippedAlreadyEvaluated: number;
  skippedIncompleteData: number;
  skippedUnverifiedSource: number;
  recordsCreated: number;
} {
  ensureMindLearningSqliteSchema();
  const mode = options?.evaluationMode ?? 'ACTIVE';
  const limit = Math.max(1, Math.min(200, options?.limit ?? 100));
  const targets = (options?.targetMinds?.length ? options.targetMinds : [...ALLOWED_LEARNING_MINDS]).map(
    assertLearningMindId
  );

  const closedRows = db
    .prepare(
      `SELECT id, direction, open_price, close_price, stop_loss, take_profit, realized_pnl, spread, opened_at, closed_at, status, price_source
       FROM positions
       WHERE status IN ('CLOSED_SL', 'CLOSED_TP', 'CLOSED_MANUAL', 'CLOSED')
       ORDER BY COALESCE(closed_at, opened_at) ASC
       LIMIT ?`
    )
    .all(limit) as Array<{
    id: string;
    direction: string;
    open_price: number | null;
    close_price: number | null;
    stop_loss: number | null;
    take_profit: number | null;
    realized_pnl: number | null;
    spread: number | null;
    opened_at: string | null;
    closed_at: string | null;
    status: string;
    price_source: string | null;
  }>;

  let evaluatedTradesCount = 0;
  let skippedAlreadyEvaluated = 0;
  let skippedIncompleteData = 0;
  let skippedUnverifiedSource = 0;
  let recordsCreated = 0;

  const existsStmt = db.prepare(
    `SELECT 1 FROM pg_mind_reward_evaluations
     WHERE mind_id = ? AND source_type = 'CLOSED_TRADE' AND source_ref_id = ? AND evaluation_mode = ?
     LIMIT 1`
  );

  for (const row of closedRows) {
    const dir = row.direction === 'BUY' || row.direction === 'SELL' ? row.direction : null;
    if (
      !dir ||
      !Number.isFinite(row.open_price) ||
      !Number.isFinite(row.close_price) ||
      !Number.isFinite(row.realized_pnl) ||
      (row.open_price ?? 0) <= 0
    ) {
      skippedIncompleteData += 1;
      continue;
    }

    // Never auto-evaluate demo, synthetic, missing, or unverified price_source positions
    if (
      !row.price_source ||
      isSyntheticOrDemoSourceName(row.price_source) ||
      !isVerifiedRealMarketSourceName(row.price_source)
    ) {
      skippedUnverifiedSource += 1;
      continue;
    }

    const missingMinds = targets.filter((m) => !existsStmt.get(m, row.id, mode));
    if (missingMinds.length === 0) {
      skippedAlreadyEvaluated += 1;
      continue;
    }

    const openedMs = row.opened_at ? Date.parse(row.opened_at) : NaN;
    const closedMs = row.closed_at ? Date.parse(row.closed_at) : NaN;
    const holdMinutes =
      Number.isFinite(openedMs) && Number.isFinite(closedMs) && closedMs > openedMs
        ? Math.max(1, Math.round((closedMs - openedMs) / 60_000))
        : 30;
    const slFallback = dir === 'BUY' ? (row.open_price as number) - 5 : (row.open_price as number) + 5;
    const tpFallback = dir === 'BUY' ? (row.open_price as number) + 10 : (row.open_price as number) - 10;
    const closedReason = row.status.includes('TP') ? 'TP' : row.status.includes('SL') ? 'SL' : 'MANUAL';

    const out = evaluateClosedTradeV2({
      tradeId: row.id,
      direction: dir,
      entryPrice: row.open_price as number,
      exitPrice: row.close_price as number,
      stopLoss: Number.isFinite(row.stop_loss) ? (row.stop_loss as number) : slFallback,
      takeProfit: Number.isFinite(row.take_profit) ? (row.take_profit as number) : tpFallback,
      netPnl: row.realized_pnl as number,
      spreadAtEntryUsd: Number.isFinite(row.spread) ? (row.spread as number) : 0.35,
      holdMinutes,
      closedReason,
      regimeLabel: 'LEGACY_BACKFILL',
      evaluationMode: mode,
      targetMinds: missingMinds,
      priceSource: row.price_source,
      candleSource: row.price_source,
      datasetId: `POSITIONS:${row.id}`,
      claimedEvidenceProvenance: 'LIVE_MARKET_VERIFIED',
      cycleIntegrityValid: true,
    });
    evaluatedTradesCount += 1;
    recordsCreated += out.evaluations.length;
  }

  return {
    scannedClosedTrades: closedRows.length,
    evaluatedTradesCount,
    skippedAlreadyEvaluated,
    skippedIncompleteData,
    skippedUnverifiedSource,
    recordsCreated,
  };
}

function simulateTradePnlFromBars(params: {
  direction: 'BUY' | 'SELL' | 'WAIT';
  entryPrice: number;
  bars: Array<{ high: number; low: number; close: number; ts: number }>;
  spreadUsd: number;
  atr14: number;
  slAtrMultiplier: number;
  tpRrRatio: number;
  lots: number | null;
  contractSize: number | null;
}): { pnlUsd: number | null; exitReason: 'TP' | 'SL' | 'HORIZON_CLOSE' | 'NO_TRADE' | 'MISSING_BROKER_SPECS'; barsEvaluated: number } {
  if (params.direction === 'WAIT') {
    return { pnlUsd: 0, exitReason: 'NO_TRADE', barsEvaluated: params.bars.length };
  }
  if (params.bars.length === 0) {
    return { pnlUsd: 0, exitReason: 'NO_TRADE', barsEvaluated: 0 };
  }
  if (
    typeof params.lots !== 'number' || !Number.isFinite(params.lots) || params.lots <= 0 ||
    typeof params.contractSize !== 'number' || !Number.isFinite(params.contractSize) || params.contractSize <= 0
  ) {
    return { pnlUsd: null, exitReason: 'MISSING_BROKER_SPECS', barsEvaluated: 0 };
  }
  const usdPerPoint = params.lots * params.contractSize;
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

  const nowMs = Date.now();
  const maturedCutoffIso = new Date(nowMs - horizonMs).toISOString();

  const pendingWaits = db
    .prepare(
      `SELECT id, confidence, market_price, market_regime, trade_skip_reason, steps_json, completed_at, started_at
       FROM autonomous_cycles
       WHERE id != ? AND signal = 'WAIT' AND market_price IS NOT NULL
         AND COALESCE(completed_at, started_at) <= ?
         AND NOT EXISTS (
           SELECT 1 FROM pg_mind_reward_evaluations
           WHERE source_type = 'COUNTERFACTUAL_WAIT'
             AND source_ref_id = autonomous_cycles.id
             AND evaluation_mode = ?
             AND outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE')
         )
       ORDER BY started_at ASC
       LIMIT ?`
    )
    .all(params.currentCycleId, maturedCutoffIso, mode, batchLimit) as Array<{
    id: string;
    confidence: number | null;
    market_price: number;
    market_regime: string | null;
    trade_skip_reason: string | null;
    steps_json: string | null;
    completed_at: string;
    started_at: string;
  }>;

  const hasExistingUnresolvedWaitStmt = db.prepare(
    `SELECT 1 FROM pg_mind_reward_evaluations
     WHERE source_type = 'COUNTERFACTUAL_WAIT'
       AND source_ref_id = ?
       AND evaluation_mode = ?
       AND outcome_classification IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE')
     LIMIT 1`
  );

  const waitEvaluationRecords: MindRewardEvaluationRecord[] = [];
  let evaluatedWaitsCount = 0;

  for (const prevWait of pendingWaits) {
    const decisionTs = Date.parse(prevWait.completed_at || prevWait.started_at);
    const horizonTs = Number.isFinite(decisionTs) ? decisionTs + horizonMs : nowMs;
    const isStaleBeyondHorizonWindow = Number.isFinite(decisionTs) && nowMs - decisionTs > horizonMs * 3;

    const prevReasonUpper = String(prevWait.trade_skip_reason || '').toUpperCase();
    const isMarketClosed = isMarketClosedOrStaleReason(prevReasonUpper);
    const horizonBar = !isMarketClosed && Number.isFinite(decisionTs)
      ? (db
          .prepare(
            `SELECT open, high, low, close, ts, data_source, is_demo FROM market_data
             WHERE symbol = 'XAUUSD' AND timeframe = 'M15' AND is_demo = 0
               AND data_source NOT IN ('DEMO SYNTHETIC DATASET', 'M2_UNIT_TEST_FIXTURE', 'UNIT_TEST_FIXTURE')
               AND ts > ? AND ts <= ?
             ORDER BY ts DESC LIMIT 1`
          )
          .get(decisionTs, horizonTs) as
          | { open: number; high: number; low: number; close: number; ts: number; data_source: string; is_demo: number }
          | undefined)
      : undefined;

    const horizonBarOhlcValid = horizonBar ? validateOhlcBarIntegrity([horizonBar]).valid : false;
    const horizonBarVerifiedSource = horizonBar
      ? Number(horizonBar.is_demo) === 0 &&
        !isSyntheticOrDemoSourceName(horizonBar.data_source) &&
        isVerifiedRealMarketSourceName(horizonBar.data_source)
      : false;

    // Strict temporal integrity: NEVER substitute currentMarketPrice for a missing historical horizon bar.
    const priceAfterHorizon =
      isMarketClosed || !horizonBar || !horizonBarOhlcValid ? null : horizonBar.close;
    const alreadyRecordedUnresolved = Boolean(hasExistingUnresolvedWaitStmt.get(prevWait.id, mode));
    // Avoid duplicating UNRESOLVED rows / outbox events if the real horizon bar still has not arrived
    if (alreadyRecordedUnresolved && priceAfterHorizon === null) {
      continue;
    }

    let stepsFallbackSignal: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
    if (prevWait.steps_json) {
      if (prevWait.steps_json.includes('الإشارة BUY حُوِّلت إلى WAIT')) stepsFallbackSignal = 'BUY';
      else if (prevWait.steps_json.includes('الإشارة SELL حُوِّلت إلى WAIT')) stepsFallbackSignal = 'SELL';
    }

    const reasonUpper = prevReasonUpper;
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

    const perMindCmpStmt = db.prepare(
      `SELECT details_json FROM pg_mind_shadow_comparisons
       WHERE mind_id = ? AND cycle_or_trade_id = ? AND details_json IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 1`
    );
    const evalHorizonLabel = `${Math.round(horizonMs / 60_000)}m`;
    const horizonDatasetId = horizonBar ? `MARKET_DATA_XAUUSD_M15_TS_${horizonBar.ts}` : null;

    // STRICT MIND ISOLATION: never use CEO-001's comparison details for any other mind
    const recs: MindRewardEvaluationRecord[] = [];
    for (const targetMind of ALLOWED_LEARNING_MINDS) {
      let mindRawSignal: 'BUY' | 'SELL' | 'WAIT' = stepsFallbackSignal;
      let mindAtr14: number | null = params.atr14;
      const prevCmpRow = perMindCmpStmt.get(targetMind, prevWait.id) as { details_json?: string | null } | undefined;
      if (prevCmpRow?.details_json) {
        try {
          const parsed = JSON.parse(prevCmpRow.details_json) as { rawSignal?: string; atr14?: number | null };
          if (parsed.rawSignal === 'BUY' || parsed.rawSignal === 'SELL' || parsed.rawSignal === 'WAIT') {
            mindRawSignal = parsed.rawSignal;
          }
          if (typeof parsed.atr14 === 'number' && Number.isFinite(parsed.atr14) && parsed.atr14 > 0) {
            mindAtr14 = parsed.atr14;
          }
        } catch {
          // ignore malformed details_json and fall back to cycle steps
        }
      }

      recs.push(
        ...evaluateCounterfactualWaitV2({
          cycleId: prevWait.id,
          intendedDirection: mindRawSignal,
          priceAtDecision: prevWait.market_price,
          priceAfterHorizon,
          spreadAtDecisionUsd: params.spreadUsd,
          atr14: mindAtr14,
          regimeLabel: prevWait.market_regime ?? params.regimeLabel ?? undefined,
          waitReason: prevWait.trade_skip_reason ?? undefined,
          hardGovernanceBlocked: prevGovBlocked,
          confidenceAtDecision: prevWait.confidence ?? null,
          dataQualityValid: !isMarketClosed,
          evaluationMode: mode,
          targetMinds: [targetMind],
          candleSource: horizonBar?.data_source ?? null,
          datasetId: horizonDatasetId,
          ohlcValid: horizonBarOhlcValid,
          noLookahead: true,
          horizonComplete: priceAfterHorizon !== null,
          evaluationHorizon: evalHorizonLabel,
          claimedEvidenceProvenance:
            horizonBar && horizonBarOhlcValid && horizonBarVerifiedSource
              ? 'REAL_HISTORICAL_VERIFIED'
              : priceAfterHorizon === null
                ? 'INSUFFICIENT_EVIDENCE'
                : 'UNKNOWN',
        })
      );
    }
    for (const ev of recs) {
      if (ev.outcomeClassification === 'UNRESOLVED' || ev.outcomeClassification === 'INSUFFICIENT_EVIDENCE') {
        continue;
      }
      try {
        recordInstitutionalLesson({
          mindId: ev.mindId,
          category: 'COUNTERFACTUAL',
          memoryKey: `WAIT_${ev.outcomeClassification || 'CORRECT_WAIT'}_${ev.regimeLabel || 'UNKNOWN'}`,
          title: `انتظار بديل ${ev.mindId}: ${ev.outcomeClassification}`,
          summary: ev.reason,
          polarity: ev.netScore > 0 ? 'POSITIVE' : ev.netScore < 0 ? 'NEGATIVE' : 'NEUTRAL',
          regime: ev.regimeLabel,
          sourceDecisionId: prevWait.id,
          versionId: ev.weightVersionId,
          evidenceId: ev.id,
          payload: {
            netScore: ev.netScore,
            outcomePnl: ev.outcomePnl,
            evaluationMode: ev.evaluationMode,
            source: 'BACKFILL',
          },
        });
      } catch (err) {
        recordLearningHookFailure(`mindRewardAndCounterfactualEngine.recordBackfillWaitLesson.${ev.mindId}`, err);
      }
    }
    waitEvaluationRecords.push(...recs);
    evaluatedWaitsCount += 1;
  }

  // Backfill oldest MATURED unresolved shadow comparisons first; append remaining unresolved rows if batch has room
  const maturedComparisons = listMaturedUnresolvedShadowComparisons(maturedCutoffIso, batchLimit);
  const maturedIds = new Set(maturedComparisons.map((c) => c.id));
  const extraUnresolvedRows =
    maturedComparisons.length < batchLimit
      ? (db
          .prepare(
            `SELECT * FROM pg_mind_shadow_comparisons
             WHERE simulated_pnl_delta IS NULL AND provenance != 'UNRESOLVED_NO_ENTRY_PRICE'
             ORDER BY created_at ASC
             LIMIT ?`
          )
          .all(batchLimit) as Array<Record<string, unknown>>)
          .filter((r) => !maturedIds.has(String(r.id)))
          .slice(0, batchLimit - maturedComparisons.length)
          .map((r) => ({
            id: String(r.id),
            mindId: String(r.mind_id) as LearningMindId,
            cycleOrTradeId: String(r.cycle_or_trade_id),
            activeVersionId: String(r.active_version_id),
            shadowVersionId: String(r.shadow_version_id),
            activeDecision: String(r.active_decision),
            shadowDecision: String(r.shadow_decision),
            diverged: Boolean(r.diverged),
            activeConfidence: r.active_confidence !== null && r.active_confidence !== undefined ? Number(r.active_confidence) : null,
            shadowConfidence: r.shadow_confidence !== null && r.shadow_confidence !== undefined ? Number(r.shadow_confidence) : null,
            simulatedPnlDelta: null,
            provenance: r.provenance ? String(r.provenance) : 'INITIAL_PENDING_REPLAY',
            details: typeof r.details_json === 'string' ? JSON.parse(r.details_json) : {},
            createdAt: String(r.created_at),
          }))
      : [];
  const unresolvedComparisons = [...maturedComparisons, ...extraUnresolvedRows];
  let replayedComparisonsCount = 0;
  let unresolvedComparisonsCount = 0;

  const emp7Active = getActiveWeightVersion('EMP-007');
  const activeSlMult = Number(emp7Active?.weights?.slAtrMultiplier ?? 1.5);
  const activeTpRr = Number(emp7Active?.weights?.tpRrRatio ?? 2.0);
  const emp7ShadowFallback = getLatestShadowWeightVersion('EMP-007');

  for (const cmp of unresolvedComparisons.slice(0, batchLimit)) {
    const decisionTs = Date.parse(cmp.createdAt);
    const details = cmp.details || {};
    const entryPrice = Number(details.marketPrice ?? 0);
    const atr = Number(details.atr14 ?? params.atr14 ?? 3.5) || 3.5;

    const evalHorizonLabel = `${Math.round(horizonMs / 60_000)}m`;
    const nowIso = new Date().toISOString();
    if (!Number.isFinite(decisionTs) || !Number.isFinite(entryPrice) || entryPrice <= 0) {
      unresolvedComparisonsCount += 1;
      updateShadowComparisonCounterfactual({
        id: cmp.id,
        simulatedPnlDelta: null,
        provenance: 'UNRESOLVED_NO_ENTRY_PRICE',
        evidenceProvenance: 'INSUFFICIENT_EVIDENCE',
        evaluationHorizon: evalHorizonLabel,
        evaluatedAt: nowIso,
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
      if (cmp.provenance !== 'UNRESOLVED_NO_HORIZON_BARS') {
        updateShadowComparisonCounterfactual({
          id: cmp.id,
          simulatedPnlDelta: null,
          provenance: 'UNRESOLVED_NO_HORIZON_BARS',
          evidenceProvenance: 'INSUFFICIENT_EVIDENCE',
          evaluationHorizon: evalHorizonLabel,
          evaluatedAt: nowIso,
          counterfactualDetails: {
            status: 'UNRESOLVED',
            unresolvedReason: 'NO_HISTORICAL_BARS_IN_HORIZON',
            decisionTs,
            horizonTs,
          },
        });
      }
      continue;
    }

    const ohlcCheck = validateOhlcBarIntegrity(bars);
    const barSources = Array.from(new Set(bars.map((b) => String(b.data_source || '').trim()).filter(Boolean)));
    const singleSource = barSources.length === 1 ? barSources[0] : null;
    const anyDemo = bars.some((b) => Number(b.is_demo) === 1);
    const sourceVerified =
      Boolean(singleSource) &&
      !anyDemo &&
      !isSyntheticOrDemoSourceName(singleSource) &&
      isVerifiedRealMarketSourceName(singleSource);

    if (!ohlcCheck.valid) {
      unresolvedComparisonsCount += 1;
      updateShadowComparisonCounterfactual({
        id: cmp.id,
        simulatedPnlDelta: null,
        provenance: 'UNRESOLVED_INVALID_BAR_INTEGRITY',
        evidenceProvenance: 'UNKNOWN',
        candleSource: singleSource,
        evaluationHorizon: evalHorizonLabel,
        evaluatedAt: nowIso,
        counterfactualDetails: {
          status: 'UNRESOLVED',
          unresolvedReason: 'OHLC_INTEGRITY_FAILED',
          ohlcReasons: ohlcCheck.reasons,
          invalidBarsCount: ohlcCheck.invalidCount,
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

    // Use distinct active vs shadow EMP-007 weights so shadow comparisons accurately reflect SL/TP differences
    const emp7CmpShadowVer =
      cmp.mindId === 'EMP-007' ? getWeightVersionById(cmp.shadowVersionId) ?? emp7ShadowFallback : emp7ShadowFallback;
    const shadowSlMult = Number(emp7CmpShadowVer?.weights?.slAtrMultiplier ?? activeSlMult);
    const shadowTpRr = Number(emp7CmpShadowVer?.weights?.tpRrRatio ?? activeTpRr);

    const rpSpecs = db
      .prepare(`SELECT broker_contract_size, broker_min_lot FROM risk_profiles WHERE id = 'DEFAULT-RISK'`)
      .get() as { broker_contract_size?: number | null; broker_min_lot?: number | null } | undefined;
    const simContractSize =
      typeof rpSpecs?.broker_contract_size === 'number' && Number.isFinite(rpSpecs.broker_contract_size) && rpSpecs.broker_contract_size > 0
        ? rpSpecs.broker_contract_size
        : null;
    const simLots =
      typeof rpSpecs?.broker_min_lot === 'number' && Number.isFinite(rpSpecs.broker_min_lot) && rpSpecs.broker_min_lot > 0
        ? rpSpecs.broker_min_lot
        : null;

    const activeSim = simulateTradePnlFromBars({
      direction: activeDir,
      entryPrice,
      bars,
      spreadUsd: params.spreadUsd,
      atr14: atr,
      slAtrMultiplier: activeSlMult,
      tpRrRatio: activeTpRr,
      lots: simLots,
      contractSize: simContractSize,
    });
    const shadowSim = simulateTradePnlFromBars({
      direction: shadowDir,
      entryPrice,
      bars,
      spreadUsd: params.spreadUsd,
      atr14: atr,
      slAtrMultiplier: shadowSlMult,
      tpRrRatio: shadowTpRr,
      lots: simLots,
      contractSize: simContractSize,
    });

    if (activeSim.pnlUsd === null || shadowSim.pnlUsd === null) {
      unresolvedComparisonsCount += 1;
      updateShadowComparisonCounterfactual({
        id: cmp.id,
        simulatedPnlDelta: null,
        provenance: 'UNRESOLVED_MISSING_BROKER_SPECS',
        evidenceProvenance: 'UNKNOWN',
        candleSource: singleSource,
        evaluationHorizon: evalHorizonLabel,
        evaluatedAt: nowIso,
        counterfactualDetails: {
          status: 'UNRESOLVED',
          unresolvedReason: 'REQUEST_MORE_DATA_MISSING_BROKER_SPECS',
          missingSpecs: [
            ...(simContractSize === null ? ['broker_contract_size'] : []),
            ...(simLots === null ? ['broker_min_lot'] : []),
          ],
        },
      });
      continue;
    }

    const pnlDelta = round2(shadowSim.pnlUsd - activeSim.pnlUsd);
    const replayDatasetId = `MARKET_DATA_XAUUSD_M15_${bars[0].ts}_${bars[bars.length - 1].ts}`;
    const replayEvidenceProvenance: MindEvidenceProvenance =
      ohlcCheck.valid && sourceVerified
        ? 'REAL_HISTORICAL_VERIFIED'
        : anyDemo || isSyntheticOrDemoSourceName(singleSource)
          ? 'SYNTHETIC'
          : 'UNKNOWN';
    const replayEvidenceHash = computeEvidenceHash({
      id: cmp.id,
      mindId: cmp.mindId,
      activeVersionId: cmp.activeVersionId,
      shadowVersionId: cmp.shadowVersionId,
      datasetId: replayDatasetId,
      candleSource: singleSource,
      evaluationHorizon: evalHorizonLabel,
      evidenceProvenance: replayEvidenceProvenance,
      pnlDelta,
      barsCount: bars.length,
      evaluatedAt: nowIso,
    });

    updateShadowComparisonCounterfactual({
      id: cmp.id,
      simulatedPnlDelta: pnlDelta,
      provenance: 'DETERMINISTIC_BAR_REPLAY',
      evidenceProvenance: replayEvidenceProvenance,
      datasetId: replayDatasetId,
      candleSource: singleSource,
      evaluationHorizon: evalHorizonLabel,
      evaluatedAt: nowIso,
      evidenceHash: replayEvidenceHash,
      counterfactualDetails: {
        status: 'REPLAYED',
        barsCount: bars.length,
        entryPrice,
        spreadUsd: params.spreadUsd,
        atr14: atr,
        activeSim,
        shadowSim,
        simulatedPnlDelta: pnlDelta,
        evidenceProvenance: replayEvidenceProvenance,
        datasetId: replayDatasetId,
        candleSource: singleSource,
        evidenceHash: replayEvidenceHash,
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
