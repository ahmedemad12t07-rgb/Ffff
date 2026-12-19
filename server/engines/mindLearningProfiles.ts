import {
  assertLearningMindId,
  type LearningMindId,
  type MindRewardEvaluationRecord,
} from '../persistence/mindLearningPostgres.ts';

export interface MindProfileMetadata {
  mindId: LearningMindId;
  algorithmName: string;
  algorithmFamily: string;
  objective: string;
  forbiddenActions: string[];
  zeroExecutionAuthority: boolean;
}

export const MIND_LEARNING_PROFILES: Record<LearningMindId, MindProfileMetadata> = {
  'CEO-001': {
    mindId: 'CEO-001',
    algorithmName: 'Bayesian Executive Alignment & Risk-Appetite Posterior',
    algorithmFamily: 'BAYESIAN_POSTERIOR_CALIBRATION',
    objective: 'موازنة توافق النظام والانتظار التحوطي وعقوبة تضارب المدراء دون تجاوز سقوف MGR-003.',
    forbiddenActions: ['ALTER_RISK_CAPS', 'BYPASS_MGR003_VETO', 'BYPASS_MGR004_AUDIT'],
    zeroExecutionAuthority: false,
  },
  'MGR-001': {
    mindId: 'MGR-001',
    algorithmName: 'Brier/ECE Probability Calibration & SHADOW-Only Contextual Bandit',
    algorithmFamily: 'CALIBRATION_CONTEXTUAL_BANDIT',
    objective: 'تحسين معايرة احتمالات الإشارات وضبط حدود الثقة والحذر الإخباري والماكرو.',
    forbiddenActions: ['DIRECT_TRADE_EXECUTION', 'OVERRIDE_NEWS_BLOCK'],
    zeroExecutionAuthority: false,
  },
  'MGR-002': {
    mindId: 'MGR-002',
    algorithmName: 'Regime-Stratified Whipsaw Attribution & OOS Consistency Tuner',
    algorithmFamily: 'REGIME_STRATIFIED_META_TUNER',
    objective: 'كشف التذبذب الوهمي ورفع صرامة عتبة خارج العينة ومضاعف تحمل التكاليف.',
    forbiddenActions: ['APPROVE_UNVALIDATED_STRATEGY', 'MUTATE_RISK_LIMITS'],
    zeroExecutionAuthority: false,
  },
  'EMP-005': {
    mindId: 'EMP-005',
    algorithmName: 'Purged+Embargo CV & Quantitative Expectancy Calibration (Research-Only)',
    algorithmFamily: 'QUANT_RESEARCH_CALIBRATOR',
    objective: 'تطوير دقة معاملات الاختبار الخلفي والحد الأدنى لصفقات OOS وإجهاد التكاليف دون أي صلاحية تنفيذ.',
    forbiddenActions: ['LIVE_TRADE_EXECUTION', 'BROKER_ORDER_SUBMISSION', 'BYPASS_EMP011'],
    zeroExecutionAuthority: true,
  },
  'EMP-006': {
    mindId: 'EMP-006',
    algorithmName: 'Bayesian Liquidity-Sweep & Stop-Hunt Failure Classifier',
    algorithmFamily: 'BAYESIAN_STRUCTURE_CLASSIFIER',
    objective: 'تقليل مصائد الوقف والكسر الكاذب عبر معايرة ذيول السيولة وهوامش الكسر.',
    forbiddenActions: ['ALTER_STOP_LOSS_MANDATE', 'DIRECT_EXECUTION'],
    zeroExecutionAuthority: false,
  },
  'EMP-007': {
    mindId: 'EMP-007',
    algorithmName: 'Cost-Quantile & Counterfactual SL/TP/Pullback Optimizer',
    algorithmFamily: 'QUANTILE_EXECUTION_OPTIMIZER',
    objective: 'ضبط معامل ATR للوقف ونسبة العائد للمخاطرة وفلتر السبريد والارتداد.',
    forbiddenActions: ['REMOVE_MANDATORY_SL', 'INCREASE_LEVERAGE_OR_LOTS'],
    zeroExecutionAuthority: false,
  },
};

export function assertEmp005ZeroExecutionAuthority(actionAttempt?: string): {
  mindId: 'EMP-005';
  zeroExecutionAuthority: true;
  brokerOrderAllowed: false;
  liveTradingAllowed: false;
} {
  if (
    actionAttempt &&
    /(LIVE_TRADE|BROKER_ORDER|EXECUTE_REAL|PLACE_ORDER|OPEN_.*TRADE|BYPASS_EXECUTION)/i.test(actionAttempt)
  ) {
    throw new Error(
      `EMP005_AUTHORITY_VIOLATION: يظل EMP-005 باحثاً كمياً بصفر صلاحية تداول حقيقي — الإجراء (${actionAttempt}) محظور قطعياً.`
    );
  }
  return {
    mindId: 'EMP-005',
    zeroExecutionAuthority: true,
    brokerOrderAllowed: false,
    liveTradingAllowed: false,
  };
}

export function getMindLearningProfileMetadata(mindId?: LearningMindId) {
  if (mindId) {
    return MIND_LEARNING_PROFILES[assertLearningMindId(mindId)];
  }
  return Object.values(MIND_LEARNING_PROFILES);
}

export function computeSpecializedAdaptiveDeltas(
  mindId: LearningMindId,
  recentEvals: MindRewardEvaluationRecord[]
): {
  deltas: Record<string, number>;
  algorithmUsed: string;
  diagnostics: Record<string, unknown>;
} {
  const safeMind = assertLearningMindId(mindId);
  const profile = MIND_LEARNING_PROFILES[safeMind];
  if (recentEvals.length === 0) {
    return { deltas: {}, algorithmUsed: profile.algorithmName, diagnostics: { reason: 'NO_EVALUATIONS' } };
  }

  const avgNetScore = recentEvals.reduce((s, r) => s + r.netScore, 0) / recentEvals.length;
  const signal = avgNetScore >= 0.35 ? 1 : avgNetScore <= -0.35 ? -1 : 0;

  switch (safeMind) {
    case 'CEO-001': {
      // Bayesian posterior win rate + director conflict attribution
      let wins = 0;
      let conflictLosses = 0;
      let highRegimeWins = 0;
      for (const r of recentEvals) {
        const won = r.metrics?.won === true || (r.outcomePnl ?? 0) > 0;
        if (won) wins += 1;
        if (!won && r.outcomeClassification === 'BAD_DECISION_LOSS') conflictLosses += 1;
        if (won && String(r.regimeLabel || '').includes('اتجاه')) highRegimeWins += 1;
      }
      const posteriorWin = (wins + 3) / (recentEvals.length + 6);
      const conflictLossRate = conflictLosses / recentEvals.length;
      const deltas: Record<string, number> = {};

      if (posteriorWin < 0.48 || signal < 0) {
        deltas.defensiveWaitBias = 0.02;
        deltas.riskAppetiteMultiplier = -0.04;
        if (conflictLossRate >= 0.25) deltas.directorConflictPenaltyWeight = 0.03;
      } else if (posteriorWin > 0.58 && signal > 0) {
        deltas.regimeAlignmentWeight = highRegimeWins > 0 ? 0.03 : 0.02;
        deltas.defensiveWaitBias = -0.01;
      }

      return {
        deltas,
        algorithmUsed: profile.algorithmName,
        diagnostics: { posteriorWin: Number(posteriorWin.toFixed(3)), conflictLossRate: Number(conflictLossRate.toFixed(3)), avgNetScore: Number(avgNetScore.toFixed(3)) },
      };
    }

    case 'MGR-001': {
      // Brier/ECE calibration error + SHADOW-only contextual bandit
      let overconfidenceSum = 0;
      let calSamples = 0;
      let banditScore = 0;
      for (const r of recentEvals) {
        const conf = Number(r.metrics?.confidenceAtEntry ?? 65) / 100;
        const won = r.metrics?.won === true || r.netScore > 0 ? 1 : 0;
        overconfidenceSum += conf - won;
        calSamples += 1;
        const calComp = Number(r.componentScores?.probabilityCalibration ?? 0);
        const predComp = Number(r.componentScores?.predictionQuality ?? 0);
        banditScore += 0.6 * calComp + 0.4 * predComp;
      }
      const meanOverconf = calSamples > 0 ? overconfidenceSum / calSamples : 0;
      const meanBandit = calSamples > 0 ? banditScore / calSamples : 0;
      const deltas: Record<string, number> = {};

      if (meanOverconf > 0.12 || signal < 0) {
        deltas.confidenceFloor = 1.5;
        deltas.newsCautionWeight = 0.03;
        deltas.mtfAlignmentWeight = 0.02;
        deltas.confidenceCeiling = -1.0;
      } else if (meanBandit > 0.25 && signal > 0) {
        deltas.macroWeightEmp009 = 0.02;
        deltas.confidenceFloor = -1.0;
        deltas.mtfAlignmentWeight = 0.02;
      }

      return {
        deltas,
        algorithmUsed: profile.algorithmName,
        diagnostics: { meanOverconf: Number(meanOverconf.toFixed(3)), meanBandit: Number(meanBandit.toFixed(3)), shadowBanditOnly: true },
      };
    }

    case 'MGR-002': {
      // Regime-stratified whipsaw attribution & OOS retention pressure
      let quickSlCount = 0;
      let choppyLosses = 0;
      for (const r of recentEvals) {
        const reg = String(r.regimeLabel || '').toUpperCase();
        const hold = Number(r.metrics?.holdMinutes ?? 30);
        const closedReason = String(r.metrics?.closedReason || '');
        if (closedReason === 'SL' && hold <= 15) quickSlCount += 1;
        if (r.netScore < 0 && (reg.includes('RANG') || reg.includes('CHOP') || reg.includes('عرضي'))) {
          choppyLosses += 1;
        }
      }
      const whipsawRate = (quickSlCount + choppyLosses) / recentEvals.length;
      const deltas: Record<string, number> = {};

      if (whipsawRate >= 0.3 || signal < 0) {
        deltas.whipsawFilterSensitivity = 0.04;
        deltas.oosConsistencyThreshold = 0.02;
        deltas.costResilienceMultiplier = 0.08;
      } else if (signal > 0 && whipsawRate < 0.15) {
        deltas.trendRegimeBiasWeight = 0.03;
        deltas.whipsawFilterSensitivity = -0.02;
      }

      return {
        deltas,
        algorithmUsed: profile.algorithmName,
        diagnostics: { whipsawRate: Number(whipsawRate.toFixed(3)), quickSlCount, choppyLosses },
      };
    }

    case 'EMP-005': {
      assertEmp005ZeroExecutionAuthority('LEARN_QUANT_PARAMS');
      const avgCostRatio =
        recentEvals.reduce((s, r) => s + Number(r.metrics?.costRatio ?? 0.15), 0) / recentEvals.length;
      const riskCompAvg =
        recentEvals.reduce((s, r) => s + Number(r.componentScores?.riskManagement ?? 0), 0) / recentEvals.length;
      const deltas: Record<string, number> = {};

      if (signal < 0 || avgCostRatio > 0.24 || riskCompAvg < 0) {
        deltas.minOosTrades = 2;
        deltas.maxDrawdownPenaltyWeight = 0.04;
        deltas.costStressMultiplier = 0.1;
        deltas.slowMaPeriod = 2;
      } else if (signal > 0) {
        deltas.maxDrawdownPenaltyWeight = 0.01;
        deltas.fastMaPeriod = avgCostRatio <= 0.15 ? -1 : 0;
      }

      return {
        deltas,
        algorithmUsed: profile.algorithmName,
        diagnostics: { avgCostRatio: Number(avgCostRatio.toFixed(3)), riskCompAvg: Number(riskCompAvg.toFixed(3)), zeroExecutionAuthority: true },
      };
    }

    case 'EMP-006': {
      // Liquidity trap / stop-hunt failure taxonomy
      let trapLosses = 0;
      let cleanSweeps = 0;
      for (const r of recentEvals) {
        const closed = String(r.metrics?.closedReason || '');
        const mfe = Number(r.metrics?.mfeUsd ?? 0);
        const slDist = Math.max(0.5, Number(r.metrics?.slDistanceUsd ?? 5));
        if (r.netScore < 0 && closed === 'SL' && mfe < 0.3 * slDist) trapLosses += 1;
        if (
          r.netScore > 0 &&
          (r.outcomeClassification === 'GOOD_DECISION_WIN' || r.outcomeClassification === 'CORRECT_WAIT')
        ) {
          cleanSweeps += 1;
        }
      }
      const trapRate = trapLosses / recentEvals.length;
      const deltas: Record<string, number> = {};

      if (trapRate >= 0.25 || signal < 0) {
        deltas.sweepWickRatioMin = 0.06;
        deltas.breakoutCloseBufferUsd = 0.05;
        deltas.stopHuntPenaltyWeight = 0.04;
      } else if (signal > 0 && cleanSweeps >= Math.ceil(recentEvals.length * 0.5)) {
        deltas.breakoutCloseBufferUsd = 0.02;
        deltas.equalLevelTolerancePct = 0.0001;
      }

      return {
        deltas,
        algorithmUsed: profile.algorithmName,
        diagnostics: { trapRate: Number(trapRate.toFixed(3)), cleanSweeps },
      };
    }

    case 'EMP-007': {
      // Spread quantile & counterfactual SL/TP near-miss optimizer
      let prematureSlNearTp = 0;
      let wideSpreadLosses = 0;
      for (const r of recentEvals) {
        const spread = Number(r.metrics?.spreadAtEntryUsd ?? 0.35);
        const mfe = Number(r.metrics?.mfeUsd ?? 0);
        const slDist = Math.max(0.5, Number(r.metrics?.slDistanceUsd ?? 5));
        const closed = String(r.metrics?.closedReason || '');
        if (closed === 'SL' && mfe > slDist * 0.8) prematureSlNearTp += 1;
        if (r.netScore < 0 && spread > 0.45) wideSpreadLosses += 1;
      }
      const deltas: Record<string, number> = {};

      if (signal < 0 || wideSpreadLosses > 0 || prematureSlNearTp > 0) {
        if (prematureSlNearTp > 0) deltas.slAtrMultiplier = 0.08;
        else deltas.slAtrMultiplier = 0.06;
        if (wideSpreadLosses > 0) deltas.maxSpreadToleranceRatio = -0.04;
        deltas.entryPullbackScoreMin = 0.03;
      } else if (signal > 0) {
        deltas.tpRrRatio = 0.08;
      }

      return {
        deltas,
        algorithmUsed: profile.algorithmName,
        diagnostics: { prematureSlNearTp, wideSpreadLosses },
      };
    }
  }
}
