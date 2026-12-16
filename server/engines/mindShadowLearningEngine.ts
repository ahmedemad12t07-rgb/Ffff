import crypto from 'crypto';
import { addSystemEvent, appendAuditLog, db } from '../db.ts';
import {
  ALLOWED_LEARNING_MINDS,
  assertLearningMindId,
  countRewardEvaluationsForMind,
  countShadowComparisonsForMind,
  ensureMindLearningSqliteSchema,
  generateLearningRecordId,
  getActiveWeightVersion,
  getLatestShadowWeightVersion,
  getLearningErrorDiagnostics,
  getNextWeightVersionNumber,
  getStressSimulationById,
  getWeightVersionById,
  insertRewardEvaluation,
  insertShadowComparison,
  insertStressSimulation,
  insertWeightVersion,
  listActiveVersionEvaluationsForMind,
  listRewardEvaluations,
  listShadowComparisons,
  listStressSimulations,
  listWeightVersions,
  promoteWeightVersionTransactional,
  recordLearningHookFailure,
  recordLearningMirrorFailure,
  registerMindCacheInvalidator,
  rollbackWeightVersionTransactional,
  updateWeightVersionStatus,
  type LearningMindId,
  type MindEvaluationMode,
  type MindRewardEvaluationRecord,
  type MindShadowComparisonRecord,
  type MindStressSimulationRecord,
  type MindWeightVersionRecord,
  type WeightBoundSpec,
} from '../persistence/mindLearningPostgres.ts';
import { ensureEmp011Database, getActiveEmergencyHalt } from '../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database, listAuditFindings } from '../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { detectInstitutionalIntegrityAnomalies } from './qualityAuditDirectorEngine.ts';
import { getActiveRiskConfig } from './riskDirectorEngine.ts';
import { getRiskProfile } from './riskEngine.ts';

export {
  ALLOWED_LEARNING_MINDS,
  getLearningErrorDiagnostics,
  recordLearningHookFailure,
  recordLearningMirrorFailure,
  type LearningMindId,
};

export interface MindLearningSpec {
  mindId: LearningMindId;
  titleAr: string;
  roleFocus: string;
  defaultWeights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
  stressScenarios: Array<{
    code: string;
    label: string;
  }>;
}

export const MIND_WEIGHT_SPECS: Record<LearningMindId, MindLearningSpec> = {
  'CEO-001': {
    mindId: 'CEO-001',
    titleAr: 'القائد التنفيذي وتوزيع رأس المال (CEO-001)',
    roleFocus: 'موازنة حساسية الانتظار والاتساق التنفيذي دون تجاوز سقوف المخاطر',
    defaultWeights: {
      regimeAlignmentWeight: 1.0,
      defensiveWaitBias: 0.15,
      directorConflictPenaltyWeight: 0.25,
      riskAppetiteMultiplier: 0.85,
    },
    bounds: {
      regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 },
      defensiveWaitBias: { min: 0.05, max: 0.45, stepLimit: 0.03 },
      directorConflictPenaltyWeight: { min: 0.1, max: 0.5, stepLimit: 0.04 },
      riskAppetiteMultiplier: { min: 0.4, max: 1.0, stepLimit: 0.05 },
    },
    stressScenarios: [
      { code: 'FLASH_CRASH_25USD', label: 'انهيار سعري مفاجئ $25 + تتابع 4 خسائر' },
      { code: 'REGIME_DECAY_CONFLICT', label: 'تضارب المدراء مع تآكل التوازن 3× تكاليف' },
    ],
  },
  'MGR-001': {
    mindId: 'MGR-001',
    titleAr: 'مدير استخبارات السوق ودمج الإشارات (MGR-001)',
    roleFocus: 'معايرة أوزان التوافق متعدد الأطر، الاقتصاد الكلي، والحذر الإخباري',
    defaultWeights: {
      mtfAlignmentWeight: 1.0,
      macroWeightEmp009: 0.25,
      newsCautionWeight: 0.35,
      confidenceFloor: 52,
      confidenceCeiling: 92,
    },
    bounds: {
      mtfAlignmentWeight: { min: 0.65, max: 1.35, stepLimit: 0.05 },
      macroWeightEmp009: { min: 0.1, max: 0.45, stepLimit: 0.03 },
      newsCautionWeight: { min: 0.15, max: 0.6, stepLimit: 0.04 },
      confidenceFloor: { min: 50, max: 68, stepLimit: 2.0 },
      confidenceCeiling: { min: 82, max: 95, stepLimit: 1.5 },
    },
    stressScenarios: [
      { code: 'CONFIDENCE_WHIPSAW_SHOCK', label: 'انقلاب إشارات متتالٍ مع فجوة أخبار وتكلفة 3×' },
    ],
  },
  'MGR-002': {
    mindId: 'MGR-002',
    titleAr: 'مدير الاستراتيجيات وتصنيف نظام السوق (MGR-002)',
    roleFocus: 'تصفية التذبذب الوهمي والتمسك بجودة خارج العينة والمرونة أمام التكاليف',
    defaultWeights: {
      trendRegimeBiasWeight: 1.0,
      whipsawFilterSensitivity: 0.5,
      oosConsistencyThreshold: 0.55,
      costResilienceMultiplier: 1.5,
    },
    bounds: {
      trendRegimeBiasWeight: { min: 0.7, max: 1.35, stepLimit: 0.05 },
      whipsawFilterSensitivity: { min: 0.25, max: 0.85, stepLimit: 0.05 },
      oosConsistencyThreshold: { min: 0.45, max: 0.75, stepLimit: 0.03 },
      costResilienceMultiplier: { min: 1.2, max: 2.5, stepLimit: 0.1 },
    },
    stressScenarios: [
      { code: 'REGIME_DECAY_CONFLICT', label: 'تغير مفاجئ من اتجاه إلى تذبذب عشوائي بتكلفة 3×' },
    ],
  },
  'EMP-005': {
    mindId: 'EMP-005',
    titleAr: 'أخصائي الاختبار الخلفي والمعايرة الكمية (EMP-005)',
    roleFocus: 'تطوير انضباط فترات المتوسطات ومعايير خارج العينة وتحمل التكاليف',
    defaultWeights: {
      fastMaPeriod: 20,
      slowMaPeriod: 50,
      minOosTrades: 20,
      maxDrawdownPenaltyWeight: 0.4,
      costStressMultiplier: 1.5,
    },
    bounds: {
      fastMaPeriod: { min: 10, max: 35, stepLimit: 2.0 },
      slowMaPeriod: { min: 35, max: 100, stepLimit: 4.0 },
      minOosTrades: { min: 15, max: 45, stepLimit: 2.0 },
      maxDrawdownPenaltyWeight: { min: 0.2, max: 0.8, stepLimit: 0.05 },
      costStressMultiplier: { min: 1.25, max: 3.0, stepLimit: 0.15 },
    },
    stressScenarios: [
      { code: 'MONTE_CARLO_WORST_SEQ_3X_COSTS', label: 'أسوأ تسلسل مونت كارلو مع مضاعفة السبريد والانزلاق 3×' },
    ],
  },
  'EMP-006': {
    mindId: 'EMP-006',
    titleAr: 'أخصائي كنس السيولة وهيكل السعر (EMP-006)',
    roleFocus: 'ضبط حساسية ذيول الكنس الكاذب وهوامش الكسر الحقيقي',
    defaultWeights: {
      sweepWickRatioMin: 1.3,
      breakoutCloseBufferUsd: 0.4,
      equalLevelTolerancePct: 0.0012,
      stopHuntPenaltyWeight: 0.35,
    },
    bounds: {
      sweepWickRatioMin: { min: 1.1, max: 2.2, stepLimit: 0.08 },
      breakoutCloseBufferUsd: { min: 0.15, max: 1.2, stepLimit: 0.08 },
      equalLevelTolerancePct: { min: 0.0005, max: 0.0025, stepLimit: 0.0002 },
      stopHuntPenaltyWeight: { min: 0.15, max: 0.75, stepLimit: 0.05 },
    },
    stressScenarios: [
      { code: 'DOUBLE_STOP_HUNT_SWEEP', label: 'مطاردة وقف خسارة مزدوجة وذيول كاذبة متلاحقة 3× تكلفة' },
    ],
  },
  'EMP-007': {
    mindId: 'EMP-007',
    titleAr: 'أخصائي إعداد الصفقات والوقف والهدف (EMP-007)',
    roleFocus: 'تحسين نسبة العائد للمخاطرة ومعامل ATR والانضباط السعري للدخول',
    defaultWeights: {
      slAtrMultiplier: 1.5,
      tpRrRatio: 2.0,
      maxSpreadToleranceRatio: 0.85,
      entryPullbackScoreMin: 0.55,
    },
    bounds: {
      slAtrMultiplier: { min: 1.1, max: 2.6, stepLimit: 0.1 },
      tpRrRatio: { min: 1.4, max: 3.2, stepLimit: 0.12 },
      maxSpreadToleranceRatio: { min: 0.45, max: 1.0, stepLimit: 0.05 },
      entryPullbackScoreMin: { min: 0.35, max: 0.8, stepLimit: 0.04 },
    },
    stressScenarios: [
      { code: 'SLIPPAGE_GAP_5USD_SHOCK', label: 'فجوة انزلاق $5 وتوسع سبريد وتتابع خسائر 3× تكلفة' },
    ],
  },
};

export interface ClosedTradeEvaluationInput {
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
  evaluationMode?: MindEvaluationMode;
  targetMinds?: LearningMindId[];
}

export interface CounterfactualWaitInput {
  cycleId: string;
  intendedDirection: 'BUY' | 'SELL' | 'WAIT';
  priceAtDecision: number;
  priceAfterHorizon: number;
  spreadAtDecisionUsd?: number;
  atr14?: number | null;
  regimeLabel?: string;
  waitReason?: string;
  hardGovernanceBlocked?: boolean;
  evaluationMode?: MindEvaluationMode;
  targetMinds?: LearningMindId[];
}

export interface ShadowComparisonInput {
  mindId: LearningMindId;
  cycleOrTradeId: string;
  activeDecision: string;
  shadowDecision: string;
  activeConfidence?: number | null;
  shadowConfidence?: number | null;
  simulatedPnlDelta?: number | null;
  details?: Record<string, unknown>;
}

export interface CustomStressTradeSample {
  netPnl: number;
  costs: number;
  slDistanceUsd?: number;
}

export interface GovernanceClearanceResult {
  cleared: boolean;
  reasons: string[];
  details: Record<string, unknown>;
}

export const MIN_EVALUATIONS_FOR_PROMOTION = 15;
export const MIN_SHADOW_COMPARISONS_FOR_PROMOTION = 10;

export interface PromotionOrRollbackResult {
  action: 'PROMOTED' | 'BLOCKED' | 'ROLLED_BACK' | 'NO_OP';
  promoted: boolean;
  rolledBack: boolean;
  mindId: LearningMindId;
  version: MindWeightVersionRecord | null;
  blockedBy: Array<'STRESS_GATE' | 'SAMPLE_SIZE_GATE' | 'MGR-003/EMP-011' | 'MGR-004/EMP-014' | 'STATUS_GATE'>;
  reasons: string[];
  sampleCounts?: {
    evaluations: number;
    minEvaluations: number;
    shadowComparisons: number;
    minShadowComparisons: number;
  };
  mgr003Clearance?: GovernanceClearanceResult;
  mgr004Clearance?: GovernanceClearanceResult;
}

export interface MindPromotionEvaluationItem {
  mindId: LearningMindId;
  activeVersionNumber: number | null;
  candidateVersionId: string;
  candidateVersionNumber: number;
  evaluationCount: number;
  shadowComparisonCount: number;
  stressPassed: boolean;
  outcome: 'PROMOTED' | 'BLOCKED' | 'STRESS_FAILED';
  promotionResult: PromotionOrRollbackResult | null;
  reason: string;
}

export interface BatchShadowPromotionEvaluationResult {
  evaluatedAt: string;
  actorId: string;
  evaluated: number;
  promotedCount: number;
  results: MindPromotionEvaluationItem[];
}

function roundWeight(val: number, stepLimit: number): number {
  const decimals = stepLimit < 0.001 ? 4 : stepLimit < 0.05 ? 3 : stepLimit < 1 ? 2 : 1;
  return Number(val.toFixed(decimals));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function canonicalSortObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSortObject);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = canonicalSortObject((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

export function computeWeightVersionHash(params: {
  mindId: LearningMindId;
  versionNumber: number;
  parentVersionId: string | null;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
}): string {
  const payload = canonicalSortObject({
    mindId: params.mindId,
    versionNumber: params.versionNumber,
    parentVersionId: params.parentVersionId,
    weights: params.weights,
    bounds: params.bounds,
  });
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function validateAndNormalizeWeights(
  mindId: LearningMindId,
  candidateWeights: Record<string, number>
): { valid: boolean; weights: Record<string, number>; violations: string[] } {
  const spec = MIND_WEIGHT_SPECS[mindId];
  const violations: string[] = [];
  const normalized: Record<string, number> = {};

  for (const [key, bound] of Object.entries(spec.bounds)) {
    const raw = candidateWeights[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      violations.push(`المعامل ${key} مفقود أو غير رقمي.`);
      normalized[key] = spec.defaultWeights[key];
      continue;
    }
    const clamped = Math.min(bound.max, Math.max(bound.min, raw));
    normalized[key] = roundWeight(clamped, bound.stepLimit);
  }

  // Domain safety invariants that cannot be relaxed
  if (mindId === 'CEO-001' && normalized.riskAppetiteMultiplier > 1.0) {
    violations.push('riskAppetiteMultiplier لا يمكن أن يتجاوز 1.0 احتراماً لسقف MGR-003.');
    normalized.riskAppetiteMultiplier = 1.0;
  }
  if (mindId === 'MGR-001' && normalized.confidenceCeiling - normalized.confidenceFloor < 12) {
    const targetCeil = Math.min(
      spec.bounds.confidenceCeiling.max,
      roundWeight(normalized.confidenceFloor + 12, spec.bounds.confidenceCeiling.stepLimit)
    );
    normalized.confidenceCeiling = targetCeil;
    if (normalized.confidenceCeiling - normalized.confidenceFloor < 12) {
      normalized.confidenceFloor = roundWeight(
        Math.max(spec.bounds.confidenceFloor.min, normalized.confidenceCeiling - 12),
        spec.bounds.confidenceFloor.stepLimit
      );
    }
  }
  if (mindId === 'EMP-005' && normalized.slowMaPeriod - normalized.fastMaPeriod < 10) {
    const targetSlow = Math.min(
      spec.bounds.slowMaPeriod.max,
      roundWeight(normalized.fastMaPeriod + 10, spec.bounds.slowMaPeriod.stepLimit)
    );
    normalized.slowMaPeriod = targetSlow;
    if (normalized.slowMaPeriod - normalized.fastMaPeriod < 10) {
      normalized.fastMaPeriod = roundWeight(
        Math.max(spec.bounds.fastMaPeriod.min, normalized.slowMaPeriod - 10),
        spec.bounds.fastMaPeriod.stepLimit
      );
    }
  }
  if (mindId === 'EMP-007') {
    if (normalized.slAtrMultiplier < 1.1) {
      violations.push('slAtrMultiplier يجب ألا يقل عن 1.1 لحماية وقف الخسارة الإلزامي.');
      normalized.slAtrMultiplier = 1.1;
    }
    if (normalized.tpRrRatio < 1.4) {
      violations.push('tpRrRatio يجب ألا يقل عن 1.4.');
      normalized.tpRrRatio = 1.4;
    }
    if (normalized.maxSpreadToleranceRatio > 1.0) {
      violations.push('maxSpreadToleranceRatio لا يمكن أن يتجاوز 1.0 (سقف 0.60$).');
      normalized.maxSpreadToleranceRatio = 1.0;
    }
  }

  return {
    valid: violations.length === 0,
    weights: normalized,
    violations,
  };
}

export function ensureMindLearningBaselines(): Record<LearningMindId, MindWeightVersionRecord> {
  ensureMindLearningSqliteSchema();
  const out = {} as Record<LearningMindId, MindWeightVersionRecord>;

  for (const mindId of ALLOWED_LEARNING_MINDS) {
    let active = getActiveWeightVersion(mindId);
    if (!active) {
      const existingAny = listWeightVersions(mindId, 5);
      const v1 = existingAny.find((v) => v.versionNumber === 1);
      if (v1) {
        active =
          updateWeightVersionStatus({
            id: v1.id,
            status: 'ACTIVE',
            promotedBy: 'SYSTEM_BASELINE_SEED',
            promotedAt: v1.promotedAt || new Date().toISOString(),
          }) || v1;
      } else {
        const spec = MIND_WEIGHT_SPECS[mindId];
        const now = new Date().toISOString();
        const weights = { ...spec.defaultWeights };
        const bounds = { ...spec.bounds };
        const sha256Hash = computeWeightVersionHash({
          mindId,
          versionNumber: 1,
          parentVersionId: null,
          weights,
          bounds,
        });
        active = insertWeightVersion({
          id: generateLearningRecordId(`MWV-${mindId}-V1`),
          mindId,
          versionNumber: 1,
          parentVersionId: null,
          status: 'ACTIVE',
          weights,
          bounds,
          rewardScoreAtSave: 0,
          lastStressSimId: null,
          mgr003Cleared: true,
          mgr004Cleared: true,
          sha256Hash,
          changeReason: `خط الأساس المؤسسي الأولي (Baseline v1) لوحدة ${mindId}`,
          promotedBy: 'SYSTEM_BASELINE_SEED',
          createdAt: now,
          promotedAt: now,
        });
      }
    }
    out[mindId] = active;
  }

  return out;
}

export function getActiveMindWeights(mindId: LearningMindId): {
  version: MindWeightVersionRecord;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();
  const active = getActiveWeightVersion(safeMind);
  if (!active) {
    throw new Error(`ACTIVE_WEIGHTS_MISSING: لا يوجد إصدار نشط لوحدة ${safeMind}.`);
  }
  return {
    version: active,
    weights: { ...active.weights },
    bounds: { ...active.bounds },
  };
}

export interface MindWeightsSnapshot {
  weightsByMind: Record<LearningMindId, Record<string, number>>;
  versionsByMind: Record<LearningMindId, number>;
  loadedAtMs: number;
  source: 'CACHE' | 'DB' | 'DEFAULT_FALLBACK';
}

let cachedActiveSnapshot: MindWeightsSnapshot | null = null;
let cachedShadowSnapshot: MindWeightsSnapshot | null = null;

export function invalidateMindWeightsCache(): void {
  cachedActiveSnapshot = null;
  cachedShadowSnapshot = null;
}

registerMindCacheInvalidator(invalidateMindWeightsCache);

export function getDefaultMindWeightsSnapshot(): MindWeightsSnapshot {
  const weightsByMind = {} as Record<LearningMindId, Record<string, number>>;
  const versionsByMind = {} as Record<LearningMindId, number>;
  for (const id of ALLOWED_LEARNING_MINDS) {
    weightsByMind[id] = { ...MIND_WEIGHT_SPECS[id].defaultWeights };
    versionsByMind[id] = 1;
  }
  return {
    weightsByMind,
    versionsByMind,
    loadedAtMs: Date.now(),
    source: 'DEFAULT_FALLBACK',
  };
}

export function getFastActiveWeightsSnapshot(ttlMs = 30_000): MindWeightsSnapshot {
  const now = Date.now();
  if (cachedActiveSnapshot && now - cachedActiveSnapshot.loadedAtMs < ttlMs) {
    return {
      ...cachedActiveSnapshot,
      source: 'CACHE',
    };
  }
  try {
    if (!db.open) return getDefaultMindWeightsSnapshot();
    const baselines = ensureMindLearningBaselines();
    const weightsByMind = {} as Record<LearningMindId, Record<string, number>>;
    const versionsByMind = {} as Record<LearningMindId, number>;
    for (const id of ALLOWED_LEARNING_MINDS) {
      const rec = baselines[id];
      weightsByMind[id] = { ...MIND_WEIGHT_SPECS[id].defaultWeights, ...rec.weights };
      versionsByMind[id] = rec.versionNumber;
    }
    cachedActiveSnapshot = {
      weightsByMind,
      versionsByMind,
      loadedAtMs: now,
      source: 'DB',
    };
    return cachedActiveSnapshot;
  } catch {
    return getDefaultMindWeightsSnapshot();
  }
}

export function getFastShadowWeightsSnapshot(ttlMs = 30_000): MindWeightsSnapshot {
  const now = Date.now();
  if (cachedShadowSnapshot && now - cachedShadowSnapshot.loadedAtMs < ttlMs) {
    return {
      ...cachedShadowSnapshot,
      source: 'CACHE',
    };
  }
  try {
    if (!db.open) return getDefaultMindWeightsSnapshot();
    ensureMindLearningBaselines();
    const weightsByMind = {} as Record<LearningMindId, Record<string, number>>;
    const versionsByMind = {} as Record<LearningMindId, number>;
    for (const id of ALLOWED_LEARNING_MINDS) {
      const s = getShadowMindWeights(id);
      weightsByMind[id] = { ...MIND_WEIGHT_SPECS[id].defaultWeights, ...s.weights };
      versionsByMind[id] = s.version.versionNumber;
    }
    cachedShadowSnapshot = {
      weightsByMind,
      versionsByMind,
      loadedAtMs: now,
      source: 'DB',
    };
    return cachedShadowSnapshot;
  } catch {
    return getDefaultMindWeightsSnapshot();
  }
}

export function getShadowMindWeights(mindId: LearningMindId): {
  version: MindWeightVersionRecord;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
  isShadowCandidate: boolean;
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();
  const shadow = getLatestShadowWeightVersion(safeMind);
  if (shadow) {
    return {
      version: shadow,
      weights: { ...shadow.weights },
      bounds: { ...shadow.bounds },
      isShadowCandidate: true,
    };
  }
  const active = getActiveMindWeights(safeMind);
  return {
    version: active.version,
    weights: active.weights,
    bounds: active.bounds,
    isShadowCandidate: false,
  };
}

function scoreClosedTradeForMind(
  mindId: LearningMindId,
  input: ClosedTradeEvaluationInput
): { rewardPoints: number; penaltyPoints: number; netScore: number; reason: string; metrics: Record<string, unknown> } {
  const isWin = input.netPnl > 0;
  const pnl = round2(input.netPnl);
  const spread = Math.max(0, input.spreadAtEntryUsd ?? 0.3);
  const slippage = Math.max(0, input.slippageUsd ?? 0);
  const slDist = Math.max(0.5, Math.abs(input.entryPrice - input.stopLoss));
  const mfe = Math.max(0, input.maxFavorableExcursionUsd ?? (isWin ? Math.abs(input.exitPrice - input.entryPrice) : 0));
  const mae = Math.max(0, input.maxAdverseExcursionUsd ?? (!isWin ? slDist : 0.25 * slDist));
  const holdMin = Math.max(1, input.holdMinutes ?? 30);
  const regime = String(input.regimeLabel || 'UNKNOWN').toUpperCase();
  const closedReason = String(input.closedReason || (isWin ? 'TP' : 'SL')).toUpperCase();

  let reward = 0;
  let penalty = 0;
  const notes: string[] = [];

  switch (mindId) {
    case 'CEO-001': {
      if (isWin) {
        reward += Math.min(3.5, 1.2 + pnl / 40);
        if (!input.hadDirectorConflict) reward += 0.6;
        notes.push(`صفقة رابحة (+$${pnl}) متسقة مع القيادة التنفيذية.`);
      } else {
        penalty += Math.min(4.0, 1.0 + Math.abs(pnl) / 35);
        if (input.hadDirectorConflict) {
          penalty += 1.2;
          notes.push('دخول رغم تعارض المدراء وتسبب في خسارة.');
        } else {
          notes.push(`خسارة صفقة (-$${Math.abs(pnl)}) تتطلب رفع التحوط النسبي.`);
        }
      }
      break;
    }
    case 'MGR-001': {
      const conf = input.confidenceAtEntry ?? 65;
      if (isWin) {
        reward += conf >= 70 ? 2.4 : 1.5;
        notes.push(`دقة إشارة إيجابية بثقة دخول ${conf}%.`);
      } else {
        penalty += conf >= 75 ? 2.8 : 1.4;
        notes.push(`فشل اتجاهي على ثقة ${conf}% (إفراط في التقييم).`);
      }
      break;
    }
    case 'MGR-002': {
      const choppy = regime.includes('RANG') || regime.includes('CHOP') || regime.includes('UNCERTAIN');
      if (isWin) {
        reward += choppy ? 1.4 : 2.2;
        notes.push(`توافق سليم مع نظام السوق (${regime}).`);
      } else if (closedReason === 'SL' && holdMin <= 15) {
        penalty += 2.6;
        notes.push(`ضرب وقف سريع خلال ${holdMin} دقيقة في نظام ${regime} (تذبذب وهمي).`);
      } else {
        penalty += choppy ? 1.8 : 1.2;
        notes.push(`تدهور أداء الاستراتيجية تحت نظام ${regime}.`);
      }
      break;
    }
    case 'EMP-005': {
      const costRatio = (spread + slippage) / Math.max(0.5, slDist);
      if (isWin && costRatio <= 0.25) {
        reward += 2.2;
        notes.push(`توقع إحصائي إيجابي وكفاءة تكلفة (${(costRatio * 100).toFixed(1)}%).`);
      } else if (isWin) {
        reward += 1.3;
        notes.push('نتيجة رابحة رغم ارتفاع نسبة التكلفة إلى الوقف.');
      } else {
        penalty += costRatio > 0.25 ? 2.5 : 1.4;
        notes.push(`عجز توقع كمي بنسبة تكلفة ${(costRatio * 100).toFixed(1)}%.`);
      }
      break;
    }
    case 'EMP-006': {
      if (isWin && input.hadLiquiditySweep) {
        reward += 2.6;
        notes.push('كنس سيولة مؤكد أدى إلى ربح نظيف.');
      } else if (isWin) {
        reward += 1.4;
        notes.push('كسر سعري ناجح دون اختلال هيكلي.');
      } else if (closedReason === 'SL' && mfe < 0.3 * slDist) {
        penalty += 2.4;
        notes.push('كسر كاذب / مصيدة سيولة أفضت إلى ضرب الوقف مباشرة.');
      } else {
        penalty += 1.3;
        notes.push('ارتداد معاكس بعد الاختراق السعري.');
      }
      break;
    }
    case 'EMP-007': {
      const mfeToMae = mfe / Math.max(0.25, mae);
      if (isWin && closedReason === 'TP' && spread <= 0.45) {
        reward += 2.8;
        notes.push(`تحقيق هدف نظيف (TP) بسبريد منضبط ($${spread.toFixed(2)}).`);
      } else if (isWin) {
        reward += Math.min(2.2, 1.0 + mfeToMae * 0.4);
        notes.push(`إدارة جيدة لنسبة MFE/MAE (${mfeToMae.toFixed(2)}).`);
      } else {
        penalty += spread > 0.45 ? 2.6 : 1.6;
        if (mfe > slDist * 0.8 && closedReason === 'SL') {
          penalty += 0.6;
          notes.push('وصل السعر لقرب الهدف ثم ارتد لضرب الوقف (تعديل RR أو SL مطلوب).');
        } else {
          notes.push(`انضرب وقف الخسارة بسبريد دخول $${spread.toFixed(2)}.`);
        }
      }
      break;
    }
  }

  const rewardPoints = round2(reward);
  const penaltyPoints = round2(penalty);
  const netScore = round2(rewardPoints - penaltyPoints);

  return {
    rewardPoints,
    penaltyPoints,
    netScore,
    reason: notes.join(' '),
    metrics: {
      direction: input.direction,
      netPnl: pnl,
      spreadAtEntryUsd: spread,
      slippageUsd: slippage,
      slDistanceUsd: round2(slDist),
      mfeUsd: round2(mfe),
      maeUsd: round2(mae),
      holdMinutes: holdMin,
      closedReason,
    },
  };
}

export function evaluateClosedTradeForMinds(
  input: ClosedTradeEvaluationInput
): {
  evaluations: MindRewardEvaluationRecord[];
  autoRollbacks: Array<{ mindId: LearningMindId; rolledBackToVersion: number }>;
} {
  ensureMindLearningBaselines();
  const mode: MindEvaluationMode = input.evaluationMode ?? 'SHADOW';
  const targets = (input.targetMinds?.length ? input.targetMinds : [...ALLOWED_LEARNING_MINDS]).map(assertLearningMindId);
  const now = new Date().toISOString();
  const evaluations: MindRewardEvaluationRecord[] = [];
  const autoRollbacks: Array<{ mindId: LearningMindId; rolledBackToVersion: number }> = [];

  for (const mindId of targets) {
    const version =
      mode === 'ACTIVE' ? getActiveMindWeights(mindId).version : getShadowMindWeights(mindId).version;
    const scored = scoreClosedTradeForMind(mindId, input);
    const rec = insertRewardEvaluation({
      id: generateLearningRecordId(`MRE-${mindId}`),
      mindId,
      sourceType: 'CLOSED_TRADE',
      sourceRefId: input.tradeId,
      weightVersionId: version.id,
      evaluationMode: mode,
      rewardPoints: scored.rewardPoints,
      penaltyPoints: scored.penaltyPoints,
      netScore: scored.netScore,
      outcomePnl: round2(input.netPnl),
      regimeLabel: input.regimeLabel ?? null,
      metrics: scored.metrics,
      reason: scored.reason,
      createdAt: now,
    });
    evaluations.push(rec);

    if (mode === 'ACTIVE') {
      const rb = checkAndTriggerAutoRollback(mindId);
      if (rb.rolledBack && rb.version) {
        autoRollbacks.push({ mindId, rolledBackToVersion: rb.version.versionNumber });
      }
    }
  }

  return { evaluations, autoRollbacks };
}

export function evaluateCounterfactualWaitCycles(
  input: CounterfactualWaitInput
): MindRewardEvaluationRecord[] {
  ensureMindLearningBaselines();
  const mode: MindEvaluationMode = input.evaluationMode ?? 'SHADOW';
  const targets = (input.targetMinds?.length ? input.targetMinds : [...ALLOWED_LEARNING_MINDS]).map(assertLearningMindId);
  const now = new Date().toISOString();
  const spread = Math.max(0, input.spreadAtDecisionUsd ?? 0.35);
  const priceDelta = input.priceAfterHorizon - input.priceAtDecision;
  const hasAtr = typeof input.atr14 === 'number' && Number.isFinite(input.atr14) && input.atr14 > 0;
  const normalizedAtr14 = hasAtr ? round2(input.atr14!) : null;
  const calmThresholdUsd = hasAtr ? Math.max(1.5, round2(0.45 * input.atr14!)) : 2.5;
  const missedOpportunityThresholdUsd = hasAtr ? Math.max(3.0, round2(0.9 * input.atr14!)) : 5.0;

  let directionalMove = 0;
  if (input.intendedDirection === 'BUY') directionalMove = priceDelta;
  else if (input.intendedDirection === 'SELL') directionalMove = -priceDelta;

  const evaluations: MindRewardEvaluationRecord[] = [];

  for (const mindId of targets) {
    const version =
      mode === 'ACTIVE' ? getActiveMindWeights(mindId).version : getShadowMindWeights(mindId).version;

    let reward = 0;
    let penalty = 0;
    let reason = '';

    if (input.hardGovernanceBlocked) {
      reward = 1.5;
      reason = `مكافأة انضباط على احترام الحظر السيادي/الرقابي (${input.waitReason || 'GOVERNANCE_BLOCK'}).`;
    } else if (input.intendedDirection === 'WAIT') {
      if (Math.abs(priceDelta) < calmThresholdUsd) {
        reward = 0.8;
        reason = `تجنب صحيح لسوق عرضي منخفض الزخم (حركة $${Math.abs(priceDelta).toFixed(2)} < عتبة $${calmThresholdUsd.toFixed(2)}).`;
      } else {
        reward = 0.3;
        reason = 'قرار حيادي في غياب إشارة اتجاهية واضحة.';
      }
    } else if (directionalMove <= -calmThresholdUsd) {
      const denom = Math.max(2.5, missedOpportunityThresholdUsd);
      reward = round2(Math.min(3.0, 1.2 + Math.abs(directionalMove) / denom));
      reason = `قرار الانتظار حمى رأس المال من حركة معاكسة قدرها $${Math.abs(directionalMove).toFixed(2)} (عتبة $${calmThresholdUsd.toFixed(2)}).`;
    } else if (directionalMove - spread >= missedOpportunityThresholdUsd) {
      const denom = Math.max(5.0, missedOpportunityThresholdUsd * 2);
      penalty = round2(Math.min(1.8, 0.5 + (directionalMove - spread) / denom));
      reason = `تكلفة فرصة بديلة: فاتت حركة صافية +$${(directionalMove - spread).toFixed(2)} (>= $${missedOpportunityThresholdUsd.toFixed(2)}) بسبب تشدد الانتظار.`;
    } else {
      reward = 0.5;
      reason = 'تحفظ مبرر دون فرصة واضحة تتجاوز التكلفة.';
    }

    const rec = insertRewardEvaluation({
      id: generateLearningRecordId(`MRW-${mindId}`),
      mindId,
      sourceType: 'COUNTERFACTUAL_WAIT',
      sourceRefId: input.cycleId,
      weightVersionId: version.id,
      evaluationMode: mode,
      rewardPoints: round2(reward),
      penaltyPoints: round2(penalty),
      netScore: round2(reward - penalty),
      outcomePnl: round2(directionalMove),
      regimeLabel: input.regimeLabel ?? null,
      metrics: {
        intendedDirection: input.intendedDirection,
        priceAtDecision: input.priceAtDecision,
        priceAfterHorizon: input.priceAfterHorizon,
        directionalMoveUsd: round2(directionalMove),
        spreadAtDecisionUsd: spread,
        atr14: normalizedAtr14,
        calmThresholdUsd,
        missedOpportunityThresholdUsd,
        hardGovernanceBlocked: Boolean(input.hardGovernanceBlocked),
      },
      reason,
      createdAt: now,
    });
    evaluations.push(rec);
  }

  return evaluations;
}

function inferAdaptiveWeightDeltas(
  mindId: LearningMindId,
  recentNetScoreAvg: number
): Record<string, number> {
  const signal = recentNetScoreAvg >= 0.4 ? 1 : recentNetScoreAvg <= -0.4 ? -1 : 0;
  if (signal === 0) return {};

  switch (mindId) {
    case 'CEO-001':
      return signal < 0
        ? { defensiveWaitBias: 0.02, directorConflictPenaltyWeight: 0.03, riskAppetiteMultiplier: -0.04 }
        : { regimeAlignmentWeight: 0.02, defensiveWaitBias: -0.01 };
    case 'MGR-001':
      return signal < 0
        ? { newsCautionWeight: 0.03, confidenceFloor: 1.5, mtfAlignmentWeight: 0.02 }
        : { macroWeightEmp009: 0.02, confidenceFloor: -1.0 };
    case 'MGR-002':
      return signal < 0
        ? { whipsawFilterSensitivity: 0.04, oosConsistencyThreshold: 0.02, costResilienceMultiplier: 0.08 }
        : { trendRegimeBiasWeight: 0.03, whipsawFilterSensitivity: -0.02 };
    case 'EMP-005':
      return signal < 0
        ? { minOosTrades: 2, maxDrawdownPenaltyWeight: 0.04, costStressMultiplier: 0.1 }
        : { maxDrawdownPenaltyWeight: 0.01 };
    case 'EMP-006':
      return signal < 0
        ? { sweepWickRatioMin: 0.06, breakoutCloseBufferUsd: 0.05, stopHuntPenaltyWeight: 0.04 }
        : { breakoutCloseBufferUsd: 0.02 };
    case 'EMP-007':
      return signal < 0
        ? { slAtrMultiplier: 0.08, maxSpreadToleranceRatio: -0.04, entryPullbackScoreMin: 0.03 }
        : { tpRrRatio: 0.06 };
  }
}

export function updateShadowWeightsBounded(
  mindId: LearningMindId,
  options?: {
    proposedDeltas?: Record<string, number>;
    changeReason?: string;
    lookbackEvaluations?: number;
    evaluationMode?: MindEvaluationMode | 'ALL';
    minEvaluationsRequired?: number;
  }
): {
  version: MindWeightVersionRecord;
  clampedDetails: Array<{ key: string; requestedDelta: number; appliedDelta: number; oldValue: number; newValue: number }>;
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const currentShadow = getShadowMindWeights(safeMind);
  const active = getActiveMindWeights(safeMind);
  const spec = MIND_WEIGHT_SPECS[safeMind];

  const evalModeFilter =
    options?.evaluationMode && options.evaluationMode !== 'ALL' ? options.evaluationMode : undefined;
  const recentEvals = listRewardEvaluations(
    safeMind,
    Math.max(3, options?.lookbackEvaluations ?? 8),
    evalModeFilter
  );
  const minReq = options?.minEvaluationsRequired ?? 0;
  if (!options?.proposedDeltas && minReq > 0 && recentEvals.length < minReq) {
    return {
      version: currentShadow.version,
      clampedDetails: [],
    };
  }

  const avgNetScore =
    recentEvals.length > 0
      ? recentEvals.reduce((acc, r) => acc + r.netScore, 0) / recentEvals.length
      : 0;

  const rawDeltas = options?.proposedDeltas ?? inferAdaptiveWeightDeltas(safeMind, avgNetScore);
  const nextWeights: Record<string, number> = { ...currentShadow.weights };
  const clampedDetails: Array<{
    key: string;
    requestedDelta: number;
    appliedDelta: number;
    oldValue: number;
    newValue: number;
  }> = [];

  for (const [key, bound] of Object.entries(spec.bounds)) {
    const reqDelta = Number(rawDeltas[key] ?? 0);
    if (!Number.isFinite(reqDelta) || reqDelta === 0) continue;

    const oldValue = Number(currentShadow.weights[key] ?? spec.defaultWeights[key]);
    const stepClampedDelta = Math.max(-bound.stepLimit, Math.min(bound.stepLimit, reqDelta));
    const boundedTarget = Math.min(bound.max, Math.max(bound.min, oldValue + stepClampedDelta));
    const newValue = roundWeight(boundedTarget, bound.stepLimit);
    nextWeights[key] = newValue;
    clampedDetails.push({
      key,
      requestedDelta: reqDelta,
      appliedDelta: roundWeight(newValue - oldValue, bound.stepLimit),
      oldValue,
      newValue,
    });
  }

  const hasNumericChange = clampedDetails.some((d) => d.appliedDelta !== 0);
  if (!options?.proposedDeltas && (clampedDetails.length === 0 || !hasNumericChange)) {
    return {
      version: currentShadow.version,
      clampedDetails,
    };
  }

  const normalized = validateAndNormalizeWeights(safeMind, nextWeights);
  const versionNumber = getNextWeightVersionNumber(safeMind);
  const parentVersionId = currentShadow.version.id || active.version.id;
  const sha256Hash = computeWeightVersionHash({
    mindId: safeMind,
    versionNumber,
    parentVersionId,
    weights: normalized.weights,
    bounds: spec.bounds,
  });

  const saved = insertWeightVersion({
    id: generateLearningRecordId(`MWV-${safeMind}-V${versionNumber}`),
    mindId: safeMind,
    versionNumber,
    parentVersionId,
    status: 'SHADOW',
    weights: normalized.weights,
    bounds: { ...spec.bounds },
    rewardScoreAtSave: round2(avgNetScore),
    lastStressSimId: null,
    mgr003Cleared: false,
    mgr004Cleared: false,
    sha256Hash,
    changeReason:
      options?.changeReason?.trim() ||
      `تحديث ظل مقيد من v${currentShadow.version.versionNumber} (متوسط التقييم ${round2(avgNetScore)})`,
    promotedBy: null,
    createdAt: new Date().toISOString(),
    promotedAt: null,
  });

  cachedShadowSnapshot = null;

  console.log(
    `[MindLearning] SHADOW created: ${safeMind} v${saved.versionNumber} (${saved.id}) | avgScore=${round2(avgNetScore)} | mode=${evalModeFilter ?? 'ALL'} | delta=${clampedDetails.map((d) => `${d.key}:${d.oldValue}->${d.newValue}`).join(', ') || 'custom'}`
  );

  return {
    version: saved,
    clampedDetails,
  };
}

export function recordShadowComparison(input: ShadowComparisonInput): MindShadowComparisonRecord {
  const safeMind = assertLearningMindId(input.mindId);
  ensureMindLearningBaselines();
  const active = getActiveMindWeights(safeMind).version;
  const shadow = getShadowMindWeights(safeMind).version;
  const diverged =
    input.activeDecision !== input.shadowDecision ||
    Math.abs((input.activeConfidence ?? 0) - (input.shadowConfidence ?? 0)) >= 5;

  return insertShadowComparison({
    id: generateLearningRecordId(`MSC-${safeMind}`),
    mindId: safeMind,
    cycleOrTradeId: input.cycleOrTradeId,
    activeVersionId: active.id,
    shadowVersionId: shadow.id,
    activeDecision: input.activeDecision,
    shadowDecision: input.shadowDecision,
    diverged,
    activeConfidence: input.activeConfidence ?? null,
    shadowConfidence: input.shadowConfidence ?? null,
    simulatedPnlDelta: input.simulatedPnlDelta ?? null,
    details: input.details ?? {},
    createdAt: new Date().toISOString(),
  });
}

function getEffectiveRiskLimitsForStress(): {
  maxTotalDrawdownPct: number;
  maxRiskPerTradePct: number;
  equity: number;
} {
  const profile = getRiskProfile();
  const activeCfg = getActiveRiskConfig();
  const acct = db.prepare(`SELECT equity, balance FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as
    | { equity?: number | null; balance?: number | null }
    | undefined;
  const equity = Number(acct?.equity ?? acct?.balance ?? 10000) || 10000;

  return {
    maxTotalDrawdownPct: Math.min(
      Number(profile?.max_total_drawdown_pct || 10),
      Number(activeCfg?.max_drawdown_pct || 10)
    ),
    maxRiskPerTradePct: Math.min(
      Number(profile?.max_risk_per_trade_pct || 1),
      Number(activeCfg?.max_risk_per_trade_pct || 1)
    ),
    equity: Math.max(1000, equity),
  };
}

export function runWorstCaseStressForCandidate(
  mindId: LearningMindId,
  candidateVersionId: string,
  customTrades?: CustomStressTradeSample[]
): {
  passed: boolean;
  simulations: MindStressSimulationRecord[];
  candidate: MindWeightVersionRecord;
  reasons: string[];
} {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const candidate = getWeightVersionById(candidateVersionId);
  if (!candidate || candidate.mindId !== safeMind) {
    throw new Error(`STRESS_CANDIDATE_NOT_FOUND: لم يتم العثور على الإصدار (${candidateVersionId}) لوحدة ${safeMind}.`);
  }

  const limits = getEffectiveRiskLimitsForStress();
  const validation = validateAndNormalizeWeights(safeMind, candidate.weights);
  const spec = MIND_WEIGHT_SPECS[safeMind];
  const costMultiplier = 3.0;
  const now = new Date().toISOString();
  const simulations: MindStressSimulationRecord[] = [];
  const failureReasons: string[] = [...validation.violations];

  // Deterministic stress lot factor anchored to strict 0.05 institutional lot ceiling
  const baseLots = 0.05;
  const riskAppetite =
    safeMind === 'CEO-001' ? Number(candidate.weights.riskAppetiteMultiplier ?? 0.85) : 0.85;
  const effectiveLots = baseLots * Math.min(1.0, Math.max(0.4, riskAppetite));
  const usdPerPricePoint = effectiveLots * 100; // XAUUSD 1 lot = 100 oz -> 0.05 lot = $5/point

  for (const scenario of spec.stressScenarios) {
    let worstLossUsd = 0;
    let worstDrawdownPct = 0;
    let stressDetails: Record<string, unknown> = {};

    if (customTrades && customTrades.length > 0) {
      // Replay worst sequence with 3x cost multiplier and inverted worst clustering
      let equity = limits.equity;
      let peak = equity;
      let maxDdPct = 0;
      let minTradePnl = 0;
      const stressedPnls = customTrades
        .map((t) => t.netPnl - Math.abs(t.costs) * (costMultiplier - 1))
        .sort((a, b) => a - b); // worst-case loss clustering order

      for (const pnl of stressedPnls) {
        equity += pnl;
        if (equity > peak) peak = equity;
        const ddPct = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
        if (ddPct > maxDdPct) maxDdPct = ddPct;
        if (pnl < minTradePnl) minTradePnl = pnl;
      }
      worstLossUsd = round2(Math.abs(Math.min(0, minTradePnl)));
      worstDrawdownPct = round2(maxDdPct);
      stressDetails = {
        mode: 'CUSTOM_TRADE_WORST_SEQUENCE_3X_COSTS',
        sampleCount: customTrades.length,
        finalEquity: round2(equity),
      };
    } else {
      // Built-in worst-case shock tailored per mind
      const baseSpreadCostUsd = 0.45 * costMultiplier * usdPerPricePoint;
      const slMult =
        safeMind === 'EMP-007' ? Number(candidate.weights.slAtrMultiplier ?? 1.5) : 1.5;
      const rrRatio = safeMind === 'EMP-007' ? Number(candidate.weights.tpRrRatio ?? 2.0) : 2.0;
      const sweepProtection =
        safeMind === 'EMP-006'
          ? Math.max(0.7, 1.3 - (Number(candidate.weights.sweepWickRatioMin ?? 1.3) - 1.1) * 0.25)
          : 1.0;
      const whipsawDampener =
        safeMind === 'MGR-002'
          ? Math.max(0.65, 1.15 - Number(candidate.weights.whipsawFilterSensitivity ?? 0.5) * 0.45)
          : 1.0;
      const emp005Penalty =
        safeMind === 'EMP-005'
          ? Math.max(0.7, 1.15 - (Number(candidate.weights.costStressMultiplier ?? 1.5) - 1.25) * 0.2)
          : 1.0;
      const mgr001Dampener =
        safeMind === 'MGR-001'
          ? Math.max(0.7, 1.1 - Number(candidate.weights.newsCautionWeight ?? 0.35) * 0.4)
          : 1.0;

      const singleShockPoints =
        scenario.code === 'FLASH_CRASH_25USD'
          ? 6.5 * Math.min(1.8, Math.max(0.8, slMult / 1.5))
          : scenario.code === 'SLIPPAGE_GAP_5USD_SHOCK'
            ? 5.0 + 3.5 * slMult
            : 5.5 * sweepProtection * whipsawDampener * emp005Penalty * mgr001Dampener;

      const singleTradeLossUsd = singleShockPoints * usdPerPricePoint + baseSpreadCostUsd;
      // 4 consecutive worst-case losses under stress
      const sequenceLossUsd = singleTradeLossUsd * 4 * (safeMind === 'EMP-007' ? Math.max(0.85, 1.6 / rrRatio) : 1.0);
      worstLossUsd = round2(singleTradeLossUsd);
      worstDrawdownPct = round2((sequenceLossUsd / limits.equity) * 100);
      stressDetails = {
        mode: 'INSTITUTIONAL_SHOCK_REPLAY',
        effectiveLots,
        singleShockPoints: round2(singleShockPoints),
        baseSpreadCostUsd: round2(baseSpreadCostUsd),
        consecutiveShockCount: 4,
        sequenceLossUsd: round2(sequenceLossUsd),
        equityBase: limits.equity,
      };
    }

    const singleTradeLossPct = (worstLossUsd / limits.equity) * 100;
    const riskCapBreached =
      !validation.valid ||
      worstDrawdownPct > limits.maxTotalDrawdownPct ||
      singleTradeLossPct > Math.max(2.0, limits.maxRiskPerTradePct * 2.5);

    const passed = !riskCapBreached && validation.valid;
    if (!passed) {
      failureReasons.push(
        `فشل سيناريو ${scenario.code}: أقصى تراجع ${worstDrawdownPct}% (الحد ${limits.maxTotalDrawdownPct}%)، أو خسارة صفقة $${worstLossUsd}.`
      );
    }

    const sim = insertStressSimulation({
      id: generateLearningRecordId(`MSS-${safeMind}`),
      mindId: safeMind,
      candidateVersionId: candidate.id,
      scenarioCode: scenario.code,
      scenarioLabel: scenario.label,
      passed,
      worstDrawdownPct,
      worstLossUsd,
      riskCapBreached,
      costMultiplier,
      details: {
        ...stressDetails,
        limits,
        weightsSnapshot: candidate.weights,
      },
      createdAt: now,
    });
    simulations.push(sim);
  }

  const allPassed = simulations.length > 0 && simulations.every((s) => s.passed) && validation.valid;
  const lastSim = simulations[simulations.length - 1];
  const updatedCandidate =
    updateWeightVersionStatus({
      id: candidate.id,
      status: allPassed ? 'STRESS_PASSED' : 'REJECTED',
      lastStressSimId: lastSim?.id ?? null,
      changeReason: allPassed
        ? `${candidate.changeReason} | اجتاز اختبار أسوأ السيناريوهات (${lastSim?.scenarioCode})`
        : `${candidate.changeReason} | مرفوض في اختبار الضغط: ${failureReasons.join(' ; ')}`,
    }) || candidate;

  console.log(
    `[MindLearning] STRESS ${allPassed ? 'PASSED' : 'FAILED'}: ${safeMind} v${candidate.versionNumber} (${candidate.id}) | sims=${simulations.length}${allPassed ? '' : ` | reason=${failureReasons[0] ?? 'BREACH'}`}`
  );

  return {
    passed: allPassed,
    simulations,
    candidate: updatedCandidate,
    reasons: failureReasons,
  };
}

export function checkMgr003AndEmp011PromotionClearance(
  mindId: LearningMindId,
  candidateWeights: Record<string, number>,
  stressSim: MindStressSimulationRecord | null
): GovernanceClearanceResult {
  const safeMind = assertLearningMindId(mindId);
  const reasons: string[] = [];

  const profile = getRiskProfile();
  if (profile.halted === 1) {
    reasons.push(`إيقاف الطوارئ MGR-003 (Kill Switch) مفعل: ${profile.halt_reason || 'Emergency Halt'}.`);
  }

  try {
    ensureEmp011Database();
  } catch {
    // non-fatal
  }
  const emp011Halt = getActiveEmergencyHalt();
  if (emp011Halt.halted) {
    reasons.push(`توقف طوارئ EMP-011 مفعل (${emp011Halt.protectionLevel}).`);
  }

  const validation = validateAndNormalizeWeights(safeMind, candidateWeights);
  if (!validation.valid) {
    reasons.push(...validation.violations);
  }

  // Verify candidate values remain inside strict registered bounds
  const bounds = MIND_WEIGHT_SPECS[safeMind].bounds;
  for (const [k, b] of Object.entries(bounds)) {
    const val = candidateWeights[k];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < b.min || val > b.max) {
      reasons.push(`المعامل ${k}=${val} خارج النطاق المعتمد [${b.min}, ${b.max}].`);
    }
  }

  if (!stressSim || !stressSim.passed || stressSim.riskCapBreached) {
    reasons.push('لم يجتز المرشح اختبار محاكاة أسوأ السيناريوهات المطلوب من MGR-003.');
  }

  return {
    cleared: reasons.length === 0,
    reasons,
    details: {
      mgr003Halted: profile.halted === 1,
      emp011Halted: emp011Halt.halted,
      stressSimId: stressSim?.id ?? null,
      stressPassed: stressSim?.passed ?? false,
    },
  };
}

export function checkMgr004AndEmp014PromotionClearance(): GovernanceClearanceResult {
  const reasons: string[] = [];

  try {
    ensureEmp014Database();
  } catch {
    // non-fatal
  }

  const integrity = detectInstitutionalIntegrityAnomalies();
  const criticalAnomalies = integrity.anomalies.filter((a) => a.severity === 'CRITICAL');
  if (!integrity.auditChainValid) {
    reasons.push('انقطاع سلامة سلسلة التجزئة SHA-256 في audit_logs.');
  }
  if (criticalAnomalies.length > 0) {
    reasons.push(`شذوذات نزاهة حرجة MGR-004: ${criticalAnomalies.map((a) => a.detail).join(' | ')}`);
  }

  const openCriticalLegacy = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL', 'HIGH')`)
      .get() as { cnt: number }
  ).cnt;
  if (openCriticalLegacy > 0) {
    reasons.push(`توجد ${openCriticalLegacy} مخالفة حرجة/عالية مفتوحة في audit_findings.`);
  }

  const openCriticalMgr4 = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM mgr4_findings WHERE severity IN ('CRITICAL', 'HIGH') AND closure_status != 'VERIFIED_FIXED'`
      )
      .get() as { cnt: number }
  ).cnt;
  if (openCriticalMgr4 > 0) {
    reasons.push(`توجد ${openCriticalMgr4} مخالفة حرجة/عالية غير مغلقة في mgr4_findings.`);
  }

  const emp014Blockers = listAuditFindings().filter(
    (f) =>
      (f.severity === 'CRITICAL' || f.severity === 'HIGH') &&
      !['CLOSED', 'VERIFIED_FIXED', 'RESOLVED'].includes(String(f.status).toUpperCase())
  );
  if (emp014Blockers.length > 0) {
    reasons.push(`EMP-014 رصد ${emp014Blockers.length} مخالفة حرجة/عالية مفتوحة (${emp014Blockers[0].findingId}).`);
  }

  return {
    cleared: reasons.length === 0,
    reasons,
    details: {
      auditChainValid: integrity.auditChainValid,
      criticalAnomalies: criticalAnomalies.length,
      openCriticalLegacy,
      openCriticalMgr4,
      emp014Blockers: emp014Blockers.length,
    },
  };
}

export function promoteOrRollbackMindWeights(
  mindId: LearningMindId,
  candidateVersionId: string,
  actorId = 'AUTONOMOUS_PROMOTION_GATE'
): PromotionOrRollbackResult {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const candidate = getWeightVersionById(candidateVersionId);
  if (!candidate || candidate.mindId !== safeMind) {
    return {
      action: 'BLOCKED',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: null,
      blockedBy: ['STATUS_GATE'],
      reasons: [`الإصدار (${candidateVersionId}) غير موجود لوحدة ${safeMind}.`],
    };
  }

  const blockedBy: PromotionOrRollbackResult['blockedBy'] = [];
  const reasons: string[] = [];

  const evaluationCount = countRewardEvaluationsForMind(safeMind);
  const shadowComparisonCount = countShadowComparisonsForMind(safeMind);
  const sampleCounts = {
    evaluations: evaluationCount,
    minEvaluations: MIN_EVALUATIONS_FOR_PROMOTION,
    shadowComparisons: shadowComparisonCount,
    minShadowComparisons: MIN_SHADOW_COMPARISONS_FOR_PROMOTION,
  };

  if (
    evaluationCount < MIN_EVALUATIONS_FOR_PROMOTION ||
    shadowComparisonCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION
  ) {
    blockedBy.push('SAMPLE_SIZE_GATE');
    reasons.push(
      `حجم العينة الإحصائية غير كافٍ للترقية (${evaluationCount}/${MIN_EVALUATIONS_FOR_PROMOTION} تقييم، و${shadowComparisonCount}/${MIN_SHADOW_COMPARISONS_FOR_PROMOTION} مقارنة ظل).`
    );
  }

  if (candidate.status !== 'STRESS_PASSED') {
    blockedBy.push('STRESS_GATE');
    reasons.push(`يجب أن تكون حالة المرشح STRESS_PASSED قبل الترقية (الحالة الحالية: ${candidate.status}).`);
  }

  const stressSim = candidate.lastStressSimId ? getStressSimulationById(candidate.lastStressSimId) : null;
  if (!stressSim || !stressSim.passed) {
    if (!blockedBy.includes('STRESS_GATE')) blockedBy.push('STRESS_GATE');
    reasons.push('لا يوجد سجل اختبار ضغط ناجح مرتبط بهذا الإصدار.');
  }

  const mgr003Clearance = checkMgr003AndEmp011PromotionClearance(safeMind, candidate.weights, stressSim);
  if (!mgr003Clearance.cleared) {
    blockedBy.push('MGR-003/EMP-011');
    reasons.push(...mgr003Clearance.reasons);
  }

  const mgr004Clearance = checkMgr004AndEmp014PromotionClearance();
  if (!mgr004Clearance.cleared) {
    blockedBy.push('MGR-004/EMP-014');
    reasons.push(...mgr004Clearance.reasons);
  }

  // Verify SHA-256 hash integrity before activation
  const expectedHash = computeWeightVersionHash({
    mindId: safeMind,
    versionNumber: candidate.versionNumber,
    parentVersionId: candidate.parentVersionId,
    weights: candidate.weights,
    bounds: candidate.bounds,
  });
  if (candidate.sha256Hash !== expectedHash) {
    blockedBy.push('MGR-004/EMP-014');
    reasons.push('فشل التحقق من بصمة SHA-256 لإصدار الأوزان المرشح.');
  }

  if (blockedBy.length > 0) {
    appendAuditLog(actorId, 'GOVERNANCE_GATE', 'MIND_WEIGHT_PROMOTION_BLOCKED', 'MIND_LEARNING', candidate.id, {
      mindId: safeMind,
      candidateVersionNumber: candidate.versionNumber,
      blockedBy,
      reasons,
      sampleCounts,
    });
    return {
      action: 'BLOCKED',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: candidate,
      blockedBy,
      reasons,
      sampleCounts,
      mgr003Clearance,
      mgr004Clearance,
    };
  }

  const promotedAt = new Date().toISOString();
  const promotedVersion = promoteWeightVersionTransactional({
    mindId: safeMind,
    candidateVersionId: candidate.id,
    mgr003Cleared: true,
    mgr004Cleared: true,
    promotedBy: actorId,
    promotedAt,
  });

  invalidateMindWeightsCache();

  appendAuditLog(actorId, 'GOVERNANCE_GATE', 'MIND_WEIGHT_PROMOTED', 'MIND_LEARNING', promotedVersion.id, {
    mindId: safeMind,
    versionNumber: promotedVersion.versionNumber,
    parentVersionId: promotedVersion.parentVersionId,
    sha256Hash: promotedVersion.sha256Hash,
    stressSimId: stressSim?.id,
    sampleCounts,
  });
  addSystemEvent(
    'MIND_LEARNING',
    'INFO',
    `ترقية أوزان ${safeMind} إلى v${promotedVersion.versionNumber}`,
    `تم اعتماد الأوزان بعد استيفاء العينة واجتياز Stress Test وموافقة MGR-003/EMP-011 و MGR-004/EMP-014.`,
    actorId
  );
  console.log(
    `[MindLearning] PROMOTED: ${safeMind} -> v${promotedVersion.versionNumber} (${promotedVersion.id}) by ${actorId}`
  );

  return {
    action: 'PROMOTED',
    promoted: true,
    rolledBack: false,
    mindId: safeMind,
    version: promotedVersion,
    blockedBy: [],
    reasons: [],
    sampleCounts,
    mgr003Clearance,
    mgr004Clearance,
  };
}

export function evaluateAndPromoteEligibleShadowMinds(
  actorId = 'AUTONOMOUS_PROMOTION_GATE'
): BatchShadowPromotionEvaluationResult {
  ensureMindLearningBaselines();
  const evaluatedAt = new Date().toISOString();
  const results: MindPromotionEvaluationItem[] = [];
  let promotedCount = 0;

  for (const mindId of ALLOWED_LEARNING_MINDS) {
    const active = getActiveWeightVersion(mindId);
    const candidate = getLatestShadowWeightVersion(mindId);
    if (!candidate || (active && candidate.versionNumber <= active.versionNumber)) {
      continue;
    }

    const evaluationCount = countRewardEvaluationsForMind(mindId);
    const shadowComparisonCount = countShadowComparisonsForMind(mindId);
    if (
      evaluationCount < MIN_EVALUATIONS_FOR_PROMOTION ||
      shadowComparisonCount < MIN_SHADOW_COMPARISONS_FOR_PROMOTION
    ) {
      continue;
    }

    let stressPassed = candidate.status === 'STRESS_PASSED';
    let stressReason = '';
    if (candidate.status === 'SHADOW') {
      const stressRes = runWorstCaseStressForCandidate(mindId, candidate.id);
      stressPassed = stressRes.passed;
      stressReason = stressRes.reasons.join(' | ');
    }

    if (!stressPassed) {
      results.push({
        mindId,
        activeVersionNumber: active?.versionNumber ?? null,
        candidateVersionId: candidate.id,
        candidateVersionNumber: candidate.versionNumber,
        evaluationCount,
        shadowComparisonCount,
        stressPassed: false,
        outcome: 'STRESS_FAILED',
        promotionResult: null,
        reason: stressReason || 'فشل اختبار الضغط لنسخة الظل المرشحة.',
      });
      continue;
    }

    const promotionResult = promoteOrRollbackMindWeights(mindId, candidate.id, actorId);
    if (promotionResult.promoted) {
      promotedCount++;
    }
    results.push({
      mindId,
      activeVersionNumber: active?.versionNumber ?? null,
      candidateVersionId: candidate.id,
      candidateVersionNumber: candidate.versionNumber,
      evaluationCount,
      shadowComparisonCount,
      stressPassed: true,
      outcome: promotionResult.promoted ? 'PROMOTED' : 'BLOCKED',
      promotionResult,
      reason: promotionResult.promoted
        ? `تمت الترقية إلى v${promotionResult.version?.versionNumber ?? candidate.versionNumber}`
        : promotionResult.reasons.join(' | '),
    });
  }

  return {
    evaluatedAt,
    actorId,
    evaluated: results.length,
    promotedCount,
    results,
  };
}

export function rollbackMindWeights(
  mindId: LearningMindId,
  reason: string,
  actorId = 'AUTO_ROLLBACK_GUARD'
): PromotionOrRollbackResult {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const currentActive = getActiveWeightVersion(safeMind);
  if (!currentActive) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: null,
      blockedBy: [],
      reasons: [`لا يوجد إصدار نشط لوحدة ${safeMind}.`],
    };
  }

  if (currentActive.versionNumber <= 1) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: ['ALREADY_AT_BASELINE_V1: الإصدار الحالي هو خط الأساس الأولي v1 ولا يمكن التراجع أدنى منه.'],
    };
  }

  const allVersions = listWeightVersions(safeMind, 50);
  let target = currentActive.parentVersionId ? getWeightVersionById(currentActive.parentVersionId) : null;
  if (!target || target.id === currentActive.id || target.status === 'REJECTED') {
    target =
      allVersions.find(
        (v) =>
          v.id !== currentActive.id &&
          v.versionNumber < currentActive.versionNumber &&
          (v.status === 'ARCHIVED' || v.versionNumber === 1)
      ) ||
      allVersions.find((v) => v.versionNumber === 1) ||
      null;
  }

  if (!target) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: ['لم يتم العثور على إصدار أب آمن للاستعادة.'],
    };
  }

  const nowIso = new Date().toISOString();
  const restored = rollbackWeightVersionTransactional({
    mindId: safeMind,
    currentActiveVersionId: currentActive.id,
    targetVersionId: target.id,
    reason,
    actorId,
    nowIso,
  });

  invalidateMindWeightsCache();

  appendAuditLog(actorId, 'AUTO_ROLLBACK', 'MIND_WEIGHT_ROLLED_BACK', 'MIND_LEARNING', restored.id, {
    mindId: safeMind,
    rolledBackFromVersion: currentActive.versionNumber,
    rolledBackFromId: currentActive.id,
    restoredToVersion: restored.versionNumber,
    restoredToId: restored.id,
    reason,
  });
  addSystemEvent(
    'MIND_LEARNING',
    'WARNING',
    `تراجع فوري لأوزان ${safeMind} من v${currentActive.versionNumber} إلى v${restored.versionNumber}`,
    reason,
    actorId
  );
  console.warn(
    `[MindLearning] ROLLBACK: ${safeMind} v${currentActive.versionNumber} -> v${restored.versionNumber} by ${actorId} | ${reason}`
  );

  return {
    action: 'ROLLED_BACK',
    promoted: false,
    rolledBack: true,
    mindId: safeMind,
    version: restored,
    blockedBy: [],
    reasons: [reason],
  };
}

export function checkAndTriggerAutoRollback(
  mindId: LearningMindId,
  consecutivePenaltyThreshold = 3
): PromotionOrRollbackResult {
  const safeMind = assertLearningMindId(mindId);
  ensureMindLearningBaselines();

  const currentActive = getActiveWeightVersion(safeMind);
  if (!currentActive || currentActive.versionNumber <= 1) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: [],
    };
  }

  const threshold = Math.max(2, Math.floor(consecutivePenaltyThreshold));
  const recent = listActiveVersionEvaluationsForMind(safeMind, currentActive.id, threshold);
  if (recent.length < threshold) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: [],
    };
  }

  const allNegative = recent.every((r) => r.netScore < 0);
  if (!allNegative) {
    return {
      action: 'NO_OP',
      promoted: false,
      rolledBack: false,
      mindId: safeMind,
      version: currentActive,
      blockedBy: [],
      reasons: [],
    };
  }

  return rollbackMindWeights(
    safeMind,
    `تراجع تلقائي: تسجيل ${threshold} تقييمات متتالية سالبة الصافي على الإصدار النشط v${currentActive.versionNumber}.`,
    'AUTO_ROLLBACK_GUARD'
  );
}

export function getMindLearningOverview(mindId?: LearningMindId) {
  ensureMindLearningBaselines();
  const targets = mindId ? [assertLearningMindId(mindId)] : [...ALLOWED_LEARNING_MINDS];

  return targets.map((id) => {
    const active = getActiveMindWeights(id);
    const shadow = getShadowMindWeights(id);
    const versions = listWeightVersions(id, 10);
    const evaluations = listRewardEvaluations(id, 15);
    const stressSimulations = listStressSimulations(id, undefined, 10);
    const comparisons = listShadowComparisons(id, 10);

    return {
      mindId: id,
      titleAr: MIND_WEIGHT_SPECS[id].titleAr,
      roleFocus: MIND_WEIGHT_SPECS[id].roleFocus,
      activeVersion: active.version,
      shadowVersion: shadow.isShadowCandidate ? shadow.version : null,
      versionsCount: versions.length,
      recentEvaluations: evaluations,
      recentStressSimulations: stressSimulations,
      recentShadowComparisons: comparisons,
    };
  });
}
