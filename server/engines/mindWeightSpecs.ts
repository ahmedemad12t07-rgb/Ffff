import crypto from 'crypto';
import type { LearningMindId, WeightBoundSpec } from '../persistence/mindLearningPostgres.ts';

export interface MindWeightDefinition {
  key: string;
  bounds: WeightBoundSpec;
  defaultValue: number;
  consumer: string;
  rationale: string;
}

export interface MindLearningSpec {
  mindId: LearningMindId;
  titleAr: string;
  roleFocus: string;
  defaultWeights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
  definitions: Record<string, MindWeightDefinition>;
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
    definitions: {
      regimeAlignmentWeight: {
        key: 'regimeAlignmentWeight',
        bounds: { min: 0.7, max: 1.4, stepLimit: 0.05 },
        defaultValue: 1.0,
        consumer: 'autonomousLoopEngine.deriveAutonomousSignal & preExecutionGate.evaluateUnifiedPreExecutionGate',
        rationale: 'يوزن أثر توافق نظام السوق (H4/H1/M15 + MGR-002) في قرار CEO-001 التنفيذي وثقة الإشارة.',
      },
      defensiveWaitBias: {
        key: 'defensiveWaitBias',
        bounds: { min: 0.05, max: 0.45, stepLimit: 0.03 },
        defaultValue: 0.15,
        consumer: 'autonomousLoopEngine.deriveAutonomousSignal',
        rationale: 'يرجح كفة الانتظار التحوطي وتعديل الثقة عند غياب الوضوح الكامل.',
      },
      directorConflictPenaltyWeight: {
        key: 'directorConflictPenaltyWeight',
        bounds: { min: 0.1, max: 0.5, stepLimit: 0.04 },
        defaultValue: 0.25,
        consumer: 'preExecutionGate.evaluateUnifiedPreExecutionGate',
        rationale: 'يضبط خصم الثقة عند تعارض الأطر أو تباين تقارير المدراء.',
      },
      riskAppetiteMultiplier: {
        key: 'riskAppetiteMultiplier',
        bounds: { min: 0.4, max: 1.0, stepLimit: 0.05 },
        defaultValue: 0.85,
        consumer: 'preExecutionGate.evaluateUnifiedPreExecutionGate',
        rationale: 'يقلص حجم العقد دفاعياً دون سقف MGR-003/EMP-011 ولا يتجاوز 1.0 أبداً.',
      },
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
    definitions: {
      mtfAlignmentWeight: {
        key: 'mtfAlignmentWeight',
        bounds: { min: 0.65, max: 1.35, stepLimit: 0.05 },
        defaultValue: 1.0,
        consumer: 'marketIntelligenceEngine.generateMgr1IntelligenceReport & autonomousLoopEngine.deriveAutonomousSignal',
        rationale: 'يوزن أثر توافق أو تعارض الأطر الزمنية H4/H1/M15 في تقرير MGR-001 ودرجة الثقة.',
      },
      macroWeightEmp009: {
        key: 'macroWeightEmp009',
        bounds: { min: 0.1, max: 0.45, stepLimit: 0.03 },
        defaultValue: 0.25,
        consumer: 'marketIntelligenceEngine.generateMgr1IntelligenceReport & preExecutionGate & autonomousLoopEngine',
        rationale: 'يضبط حساسية تقرير الاستخبارات وبوابة التنفيذ لتحيز الدولار والعوائد من EMP-009.',
      },
      newsCautionWeight: {
        key: 'newsCautionWeight',
        bounds: { min: 0.15, max: 0.6, stepLimit: 0.04 },
        defaultValue: 0.35,
        consumer: 'marketIntelligenceEngine.generateMgr1IntelligenceReport & preExecutionGate',
        rationale: 'يحدد وزن خصم الحذر الإخباري EMP-008 عند اقتراب الأخبار أو غياب البث الحي.',
      },
      confidenceFloor: {
        key: 'confidenceFloor',
        bounds: { min: 50, max: 68, stepLimit: 2.0 },
        defaultValue: 52,
        consumer: 'marketIntelligenceEngine.generateMgr1IntelligenceReport & preExecutionGate',
        rationale: 'الحد الأدنى لقبول الثقة الاستخباراتية قبل تحويل الإشارة إلى انتظار.',
      },
      confidenceCeiling: {
        key: 'confidenceCeiling',
        bounds: { min: 82, max: 95, stepLimit: 1.5 },
        defaultValue: 92,
        consumer: 'marketIntelligenceEngine.generateMgr1IntelligenceReport & preExecutionGate & autonomousLoopEngine',
        rationale: 'السقف الأعلى المسموح لدرجة الثقة لمنع التضخم التقييمي المفرط.',
      },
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
    definitions: {
      trendRegimeBiasWeight: {
        key: 'trendRegimeBiasWeight',
        bounds: { min: 0.7, max: 1.35, stepLimit: 0.05 },
        defaultValue: 1.0,
        consumer: 'autonomousLoopEngine.deriveAutonomousSignal & strategyDirectorEngine.classifyMgr2MarketRegime',
        rationale: 'يوزن ثقة الإشارة المتوافقة مع نظام الاتجاه العام.',
      },
      whipsawFilterSensitivity: {
        key: 'whipsawFilterSensitivity',
        bounds: { min: 0.25, max: 0.85, stepLimit: 0.05 },
        defaultValue: 0.5,
        consumer: 'strategyDirectorEngine.classifyMgr2MarketRegime',
        rationale: 'يقيس تذبذب الشموع المتناوب والاختراقات الكاذبة لتخفيض التصنيف إلى حركة عرضية/غير مناسبة عند ارتفاع التذبذب.',
      },
      oosConsistencyThreshold: {
        key: 'oosConsistencyThreshold',
        bounds: { min: 0.45, max: 0.75, stepLimit: 0.03 },
        defaultValue: 0.55,
        consumer: 'strategyDirectorEngine.computeStrategyPerformanceMetrics & validateStrategyAntiOverfit & runAntiOverfittingRobustnessSuite & selectIntelligentStrategies',
        rationale: 'عتبة ثبات معامل الربح خارج العينة (OOS PF >= threshold * IS PF) لمنع الإفراط في الملاءمة.',
      },
      costResilienceMultiplier: {
        key: 'costResilienceMultiplier',
        bounds: { min: 1.2, max: 2.5, stepLimit: 0.1 },
        defaultValue: 1.5,
        consumer: 'strategyDirectorEngine.evaluateRealisticTradingCosts & selectIntelligentStrategies',
        rationale: 'مضاعف إجهاد التكاليف الحقيقي لرفض الاستراتيجيات الهشة أمام اتساع السبريد والانزلاق.',
      },
    },
    stressScenarios: [
      { code: 'REGIME_DECAY_CONFLICT', label: 'تغير مفاجئ من اتجاه إلى تذبذب عشوائي بتكلفة 3×' },
    ],
  },
  'EMP-005': {
    mindId: 'EMP-005',
    titleAr: 'أخصائي الاختبار الخلفي والمعايرة الكمية (EMP-005)',
    roleFocus: 'تطوير انضباط فترات المتوسطات ومعايير خارج العينة وتحمل التكاليف (صفر صلاحية تنفيذ)',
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
    definitions: {
      fastMaPeriod: {
        key: 'fastMaPeriod',
        bounds: { min: 10, max: 35, stepLimit: 2.0 },
        defaultValue: 20,
        consumer: 'backtestEngine.simulateStrategyOnBars',
        rationale: 'فترة المتوسط المتحرك السريع في محرك الاختبار الخلفي الكمي.',
      },
      slowMaPeriod: {
        key: 'slowMaPeriod',
        bounds: { min: 35, max: 100, stepLimit: 4.0 },
        defaultValue: 50,
        consumer: 'backtestEngine.simulateStrategyOnBars',
        rationale: 'فترة المتوسط المتحرك البطيء في محرك الاختبار الخلفي الكمي.',
      },
      minOosTrades: {
        key: 'minOosTrades',
        bounds: { min: 15, max: 45, stepLimit: 2.0 },
        defaultValue: 20,
        consumer: 'strategyDirectorEngine.validateStrategyAntiOverfit & selectIntelligentStrategies & runAntiOverfittingRobustnessSuite',
        rationale: 'الحد الأدنى لعدد صفقات خارج العينة لاعتماد دلالة الاستراتيجية.',
      },
      maxDrawdownPenaltyWeight: {
        key: 'maxDrawdownPenaltyWeight',
        bounds: { min: 0.2, max: 0.8, stepLimit: 0.05 },
        defaultValue: 0.4,
        consumer: 'strategyDirectorEngine.runAntiOverfittingRobustnessSuite & selectIntelligentStrategies',
        rationale: 'وزن خصم التراجع الأقصى في تقييم المتانة واختيار الاستراتيجيات.',
      },
      costStressMultiplier: {
        key: 'costStressMultiplier',
        bounds: { min: 1.25, max: 3.0, stepLimit: 0.15 },
        defaultValue: 1.5,
        consumer: 'strategyDirectorEngine.evaluateRealisticTradingCosts & runAntiOverfittingRobustnessSuite & selectIntelligentStrategies',
        rationale: 'معامل مضاعفة التكاليف في اختبارات الإجهاد الكمي لـ EMP-005.',
      },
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
    definitions: {
      sweepWickRatioMin: {
        key: 'sweepWickRatioMin',
        bounds: { min: 1.1, max: 2.2, stepLimit: 0.08 },
        defaultValue: 1.3,
        consumer: 'marketIntelligenceEngine.runSpecialistEmp006',
        rationale: 'نسبة الذيل الدنيا لتمييز كنس السيولة العكسي الحقيقي.',
      },
      breakoutCloseBufferUsd: {
        key: 'breakoutCloseBufferUsd',
        bounds: { min: 0.15, max: 1.2, stepLimit: 0.08 },
        defaultValue: 0.4,
        consumer: 'marketIntelligenceEngine.runSpecialistEmp006',
        rationale: 'هامش الإغلاق اللازم خارج القمة/القاع لتأكيد الاختراق الهيكلي.',
      },
      equalLevelTolerancePct: {
        key: 'equalLevelTolerancePct',
        bounds: { min: 0.0005, max: 0.0025, stepLimit: 0.0002 },
        defaultValue: 0.0012,
        consumer: 'marketIntelligenceEngine.runSpecialistEmp006',
        rationale: 'تسامح القمم/القيعان المتساوية لتحديد أحواض السيولة.',
      },
      stopHuntPenaltyWeight: {
        key: 'stopHuntPenaltyWeight',
        bounds: { min: 0.15, max: 0.75, stepLimit: 0.05 },
        defaultValue: 0.35,
        consumer: 'marketIntelligenceEngine.runSpecialistEmp006 & preExecutionGate & autonomousLoopEngine.deriveAutonomousSignal',
        rationale: 'يحسب stopHuntRiskScore وعقوبة الثقة عند رصد ذيول مصائد الوقف.',
      },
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
    definitions: {
      slAtrMultiplier: {
        key: 'slAtrMultiplier',
        bounds: { min: 1.1, max: 2.6, stepLimit: 0.1 },
        defaultValue: 1.5,
        consumer: 'demoTradingEngine.computeDefaultDemoSlTp & preExecutionGate.computeProvisionalSlTp',
        rationale: 'يحدد مسافة وقف الخسارة الافتراضية نسبة إلى ATR(14) تحت سقوف المخاطر.',
      },
      tpRrRatio: {
        key: 'tpRrRatio',
        bounds: { min: 1.4, max: 3.2, stepLimit: 0.12 },
        defaultValue: 2.0,
        consumer: 'demoTradingEngine.computeDefaultDemoSlTp & preExecutionGate.computeProvisionalSlTp',
        rationale: 'يحدد هدف جني الأرباح كنسبة عائد إلى المخاطرة مقارنة بمسافة الوقف.',
      },
      maxSpreadToleranceRatio: {
        key: 'maxSpreadToleranceRatio',
        bounds: { min: 0.45, max: 1.0, stepLimit: 0.05 },
        defaultValue: 0.85,
        consumer: 'preExecutionGate.evaluateUnifiedPreExecutionGate',
        rationale: 'يضبط الحد الأقصى للسبريد المسموح نسبةً إلى سقف التنفيذ الذاتي.',
      },
      entryPullbackScoreMin: {
        key: 'entryPullbackScoreMin',
        bounds: { min: 0.35, max: 0.8, stepLimit: 0.04 },
        defaultValue: 0.55,
        consumer: 'preExecutionGate.evaluateUnifiedPreExecutionGate',
        rationale: 'يرفض المطاردة السعرية الممتدة بعيداً عن المتوسط SMA20 نسبة إلى ATR14 لحين تحقق ارتداد منضبط.',
      },
    },
    stressScenarios: [
      { code: 'SLIPPAGE_GAP_5USD_SHOCK', label: 'فجوة انزلاق $5 وتوسع سبريد وتتابع خسائر 3× تكلفة' },
    ],
  },
};

export function roundWeight(val: number, stepLimit: number): number {
  const decimals = stepLimit < 0.001 ? 4 : stepLimit < 0.05 ? 3 : stepLimit < 1 ? 2 : 1;
  return Number(val.toFixed(decimals));
}

export function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function canonicalSortObject(value: unknown): unknown {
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

export function validateAndNormalizeWeights(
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
