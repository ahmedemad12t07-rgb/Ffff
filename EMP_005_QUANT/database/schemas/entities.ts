export type Emp005EngineLifecycleStatus =
  | 'DESIGNED'
  | 'IMPLEMENTED'
  | 'CONNECTED'
  | 'TESTED'
  | 'APPROVED'
  | 'PENDING'
  | 'BLOCKED'
  | 'FAILED'
  | 'DEGRADED'
  | 'NOT_RUN';

export type Emp005DataQualityStatus =
  | 'EXCELLENT'
  | 'ACCEPTABLE'
  | 'DEGRADED'
  | 'INVALID'
  | 'UNKNOWN';

export type Emp005DataOrigin =
  | 'REAL_MARKET_DATA'
  | 'IMPORTED_HISTORICAL'
  | 'SYNTHETIC_TEST_DATA';

export type Emp005Timeframe = 'M15' | 'H1' | 'H4';

export type Emp005CostModelType =
  | 'FIXED_SPREAD_MODEL'
  | 'VOLATILITY_ADJUSTED_SPREAD_MODEL'
  | 'SLIPPAGE_IMPACT_MODEL'
  | 'REALISTIC_BROKER_SPEC_MODEL';

export type Emp005ConflictPolicy = 'CONSERVATIVE_SL_FIRST' | 'AMBIGUOUS_EXIT_BLOCKED';

export type Emp005FailureCategory =
  | 'NO_EDGE'
  | 'COST_ERODED'
  | 'OVERFIT'
  | 'REGIME_DEPENDENT'
  | 'LOW_SAMPLE'
  | 'UNSTABLE_PARAMETERS'
  | 'TAIL_RISK'
  | 'DATA_SENSITIVE'
  | 'EXECUTION_SENSITIVE';

export const EMP005_REPORT_TYPES = [
  'QUANTITATIVE RESEARCH REPORT',
  'HYPOTHESIS EVALUATION REPORT',
  'STRATEGY SPECIFICATION REPORT',
  'DATA QUALITY AND VALIDATION REPORT',
  'EVENT-DRIVEN BACKTEST REPORT',
  'EXECUTION AND COST ANALYSIS REPORT',
  'STATISTICAL VALIDATION REPORT',
  'OUT-OF-SAMPLE REPORT',
  'WALK-FORWARD REPORT',
  'OPTIMIZATION AND OVERFITTING REPORT',
  'ROBUSTNESS AND STRESS TEST REPORT',
  'MONTE CARLO SIMULATION REPORT',
  'PORTFOLIO RESEARCH REPORT',
  'STRATEGY FAILURE INTELLIGENCE REPORT',
  'REPRODUCIBILITY AND AUDIT REPORT',
  'FINAL STRATEGY ASSESSMENT REPORT',
] as const;

export type Emp005ReportType = (typeof EMP005_REPORT_TYPES)[number];

export interface Emp005EngineDefinition {
  engine_id: string;
  code: string;
  name_en: string;
  name_ar: string;
  category: string;
  description: string;
  input_schema: string;
  output_schema: string;
  dependencies: string[];
  error_handling_policy: string;
  default_status: Emp005EngineLifecycleStatus;
}

export const EMP005_OFFICIAL_25_ENGINES: Emp005EngineDefinition[] = [
  {
    engine_id: 'ENG-01',
    code: 'DATA_VALIDATION_ENGINE',
    name_en: 'Data Validation & Quality Engine',
    name_ar: 'محرك فحص وجودة البيانات التاريخية',
    category: 'Data & Specs',
    description: 'Validates XAUUSD OHLC schemas, UTC monotonic timestamps, gaps, duplicates, NaN/Inf, Bid/Ask sanity, and SHA-256 dataset hashing.',
    input_schema: 'RawCandleBar[] + timeframe + originTag',
    output_schema: 'QualityReport(EXCELLENT|ACCEPTABLE|DEGRADED|INVALID) + DataHash',
    dependencies: [],
    error_handling_policy: 'FAIL_CLOSED_ON_INVALID_OHLC_OR_DUPLICATES',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-02',
    code: 'INSTRUMENT_SPEC_ENGINE',
    name_en: 'Versioned XAUUSD Instrument Spec Engine',
    name_ar: 'محرك مواصفات الذهب الإصدارية (XAUUSD)',
    category: 'Data & Specs',
    description: 'Maintains versioned pipSize, tickSize, tickValue, contractSize, lot bounds, commission, swap, session hours, and margin rules.',
    input_schema: 'SpecId + BrokerParameters',
    output_schema: 'ValidatedInstrumentSpec | BLOCKED_MISSING_SPEC',
    dependencies: [],
    error_handling_policy: 'BLOCK_SIMULATION_IF_ANY_SPEC_FIELD_MISSING',
    default_status: 'CONNECTED',
  },
  {
    engine_id: 'ENG-03',
    code: 'HYPOTHESIS_WORKFLOW_ENGINE',
    name_en: 'Quantitative Hypothesis Engineering Engine',
    name_ar: 'محرك صياغة وإثبات الفرضيات الكمية',
    category: 'Research & Specs',
    description: 'Tracks hypotheses, mathematical rationale, expected failure modes, and permanent preservation of negative outcomes.',
    input_schema: 'HypothesisInput + LinkedExperimentMetrics',
    output_schema: 'HypothesisRecord(DRAFT|TESTED_SUPPORTED|TESTED_REJECTED|INCONCLUSIVE)',
    dependencies: ['ENG-01'],
    error_handling_policy: 'FORBID_DELETION_OF_NEGATIVE_HYPOTHESES',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-04',
    code: 'MATHEMATICAL_MODELING_LIB',
    name_en: 'Deterministic Mathematical Modeling Library',
    name_ar: 'مكتبة النمذجة الرياضية والإحصائية',
    category: 'Research & Specs',
    description: 'Pure deterministic log/simple returns, Wilder ATR, EMA, SMA, RSI, ADX, Bollinger, realized moments, and correlation matrices.',
    input_schema: 'OrderedPriceSeries + WindowParams',
    output_schema: 'CausalNumericVectors | NullWarmupGuard',
    dependencies: ['ENG-01'],
    error_handling_policy: 'ZERO_LOOKAHEAD_AND_NULL_DURING_WARMUP',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-05',
    code: 'STRATEGY_SPEC_REGISTRY',
    name_en: 'Strategy Specification & Version Registry',
    name_ar: 'سجل مواصفات وإصدارات الاستراتيجيات',
    category: 'Research & Specs',
    description: 'Stores explicit mathematical ENTRY/EXIT/SL/TP/INVALIDATION/NO_TRADE rules, immutable version snapshots, diff, and rollback.',
    input_schema: 'StrategySpecificationJSON',
    output_schema: 'ImmutableStrategyVersion + ConfigHash',
    dependencies: ['ENG-03', 'ENG-04'],
    error_handling_policy: 'BLOCK_AMBIGUOUS_OR_INCOMPLETE_SPECIFICATION',
    default_status: 'CONNECTED',
  },
  {
    engine_id: 'ENG-06',
    code: 'CAUSAL_FEATURE_ENGINE',
    name_en: 'Causal Feature Engineering Engine',
    name_ar: 'محرك هندسة الخصائص السببية',
    category: 'Features & Regime',
    description: 'Generates bar-by-bar quantitative features enforcing KnownAtTime <= DecisionTime with zero future bar leakage.',
    input_schema: 'ValidatedCandles + FeatureConfig',
    output_schema: 'CausalFeatureMatrix',
    dependencies: ['ENG-01', 'ENG-04'],
    error_handling_policy: 'ENFORCE_KNOWN_AT_TIME_INVARIANT',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-07',
    code: 'MULTI_TIMEFRAME_ENGINE',
    name_en: 'Multi-Timeframe Alignment Engine (M15/H1/H4)',
    name_ar: 'محرك محاذاة الأطر الزمنية (M15/H1/H4)',
    category: 'Features & Regime',
    description: 'Aligns H1 and H4 higher-timeframe context strictly using completed bars whose CloseTime <= M15 DecisionTime.',
    input_schema: 'M15Candles + H1Candles + H4Candles',
    output_schema: 'AlignedCausalMultiTimeframeState',
    dependencies: ['ENG-01', 'ENG-06'],
    error_handling_policy: 'EXCLUDE_UNCLOSED_HIGHER_TIMEFRAME_BARS',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-08',
    code: 'MARKET_REGIME_ENGINE',
    name_en: 'Configurable Market Regime Measurement Engine',
    name_ar: 'محرك قياس الأنظمة السوقية القابل للتخصيص',
    category: 'Features & Regime',
    description: 'Classifies market regimes (TRENDING_UP, TRENDING_DOWN, RANGING, HIGH_VOLATILITY, LOW_VOLATILITY, EVENT_DISTORTED) using versioned thresholds.',
    input_schema: 'CausalFeatures + VersionedRegimeThresholds',
    output_schema: 'RegimeStatePerBar',
    dependencies: ['ENG-04', 'ENG-06'],
    error_handling_policy: 'NO_HARDCODED_HIDDEN_REGIME_THRESHOLDS',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-09',
    code: 'EVENT_DRIVEN_BACKTESTER',
    name_en: 'Deterministic Event-Driven Backtest Simulator',
    name_ar: 'محاكي الاختبار التاريخي المدفوع بالأحداث',
    category: 'Simulation & Costs',
    description: 'Strict chronological event scheduler with EVENT_ID, SEQUENCE_NUMBER, PAYLOAD_HASH executing signals on subsequent bars.',
    input_schema: 'StrategyVersion + ValidatedDataset + InstrumentSpec + Seed',
    output_schema: 'EventLedger + EquityCurve + Trades + OutputHash',
    dependencies: ['ENG-01', 'ENG-02', 'ENG-05', 'ENG-06'],
    error_handling_policy: 'DETERMINISTIC_REPLAY_AND_ZERO_FUTURE_EXECUTION',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-10',
    code: 'ORDER_POSITION_LIFECYCLE',
    name_en: 'Order & Position Lifecycle State Machine',
    name_ar: 'محرك دورة حياة الأوامر والمراكز',
    category: 'Simulation & Costs',
    description: 'Models Market/Limit/Stop order transitions (CREATED->SUBMITTED->PARTIAL_FILL/FILLED/REJECTED/CANCELLED) and equity ruin halt.',
    input_schema: 'SignalEvent + BarLiquidity',
    output_schema: 'OrderRecord + FillRecord + PositionState',
    dependencies: ['ENG-02', 'ENG-09'],
    error_handling_policy: 'REJECT_INVALID_LOT_OR_INSUFFICIENT_MARGIN',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-11',
    code: 'EXECUTION_REALISM_ENGINE',
    name_en: 'Execution Realism & Intrabar Conflict Engine',
    name_ar: 'محرك واقعية التنفيذ وحل التعارض داخل الشمعة',
    category: 'Simulation & Costs',
    description: 'Applies Bid/Ask separation, gap fills at Open, and conservative Stop/Target conflict resolution without ever choosing favorable sequences.',
    input_schema: 'ActivePosition + OHLCBar + ConflictPolicy',
    output_schema: 'RealisticFillPrice + AmbiguityFlag',
    dependencies: ['ENG-02', 'ENG-10'],
    error_handling_policy: 'CONSERVATIVE_SL_FIRST_NEVER_FAVORABLE',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-12',
    code: 'TRANSACTION_COST_ENGINE',
    name_en: '4-Model Transaction Cost Analysis Engine',
    name_ar: 'محرك نمذجة تكاليف التداول (4 نماذج)',
    category: 'Simulation & Costs',
    description: 'Computes Spread, Slippage, Commission, and Overnight Swap across 4 explicit cost models with zero double counting.',
    input_schema: 'FillEvent + CostModelType + InstrumentSpec',
    output_schema: 'ItemizedCostBreakdown',
    dependencies: ['ENG-02', 'ENG-11'],
    error_handling_policy: 'ZERO_DOUBLE_COUNTING_OF_COSTS',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-13',
    code: 'RESEARCH_INTEGRITY_SPLIT_ENGINE',
    name_en: 'Research Integrity, Split & Purged CV Guard',
    name_ar: 'محرك نزاهة البحث وفصل العينات ومنع التسرب',
    category: 'Validation & Stats',
    description: 'Enforces chronological Development/Validation/Locked Final Test splits and Purged + Embargo cross-validation folds.',
    input_schema: 'DatasetCandles + SplitRatios + EmbargoBars',
    output_schema: 'LockedSplitPartitions + FoldIndices',
    dependencies: ['ENG-01'],
    error_handling_policy: 'LOCK_FINAL_TEST_AGAINST_TUNING',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-14',
    code: 'STATISTICAL_VALIDATION_ENGINE',
    name_en: 'Statistical Performance & Distribution Validator',
    name_ar: 'محرك التحقق الإحصائي ومقاييس الأداء',
    category: 'Validation & Stats',
    description: 'Computes Expectancy, PF, Sharpe, Sortino, Calmar, VaR/CVaR(95%), MAE/MFE, Drawdown duration, Streaks, and 95% Confidence Intervals.',
    input_schema: 'TradeList + EquityCurve + RiskFreeRate',
    output_schema: 'StatisticalReport + LowSampleWarning',
    dependencies: ['ENG-09'],
    error_handling_policy: 'FLAG_LOW_SAMPLE_UNDER_30_TRADES',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-15',
    code: 'OOS_WALK_FORWARD_ENGINE',
    name_en: 'Out-of-Sample & Walk-Forward Engine',
    name_ar: 'محرك الاختبار خارج العينة والتحليل المتدحرج',
    category: 'Validation & Stats',
    description: 'Runs chronological Out-of-Sample validation plus Rolling and Expanding Walk-Forward windows with decay measurement.',
    input_schema: 'StrategySpec + Dataset + WindowSpec(ROLLING|EXPANDING)',
    output_schema: 'WalkForwardWindowMetrics + RetentionRatio',
    dependencies: ['ENG-09', 'ENG-13', 'ENG-14'],
    error_handling_policy: 'REJECT_IF_OOS_RETENTION_COLLAPSES',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-16',
    code: 'PARAMETER_OPTIMIZATION_ENGINE',
    name_en: 'Grid / Random / Bayesian Optimization Engine',
    name_ar: 'محرك تحسين المعاملات وتسجيل جميع المحاولات',
    category: 'Optimization & Risk',
    description: 'Executes Grid, Seeded Random, and Bayesian surrogate optimization while logging every tested trial including failures.',
    input_schema: 'StrategySpec + SearchSpace + OptimizationMethod + Seed',
    output_schema: 'FullTrialHistory + CandidateConfigs',
    dependencies: ['ENG-09', 'ENG-13', 'ENG-14'],
    error_handling_policy: 'PERSIST_ALL_TRIALS_ZERO_CHERRY_PICKING',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-17',
    code: 'OVERFITTING_DETECTION_ENGINE',
    name_en: 'Overfitting Detection (DSR / PBO / Stability)',
    name_ar: 'محرك كشف الإفراط في الملاءمة (DSR / PBO)',
    category: 'Optimization & Risk',
    description: 'Computes Deflated Sharpe Ratio, Probability of Backtest Overfitting (PBO), Parameter Neighbor Stability, and OOS decay alerts.',
    input_schema: 'OptimizationTrials + IS/OOSSplits',
    output_schema: 'DSR + PBO + StabilityScore + OVERFITTING_WARNING',
    dependencies: ['ENG-14', 'ENG-15', 'ENG-16'],
    error_handling_policy: 'EMIT_OVERFITTING_WARNING_ON_HIGH_PBO_OR_UNSTABLE_PEAKS',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-18',
    code: 'ROBUSTNESS_STRESS_ENGINE',
    name_en: 'Robustness & Adversarial Stress Test Engine',
    name_ar: 'محرك اختبارات المتانة والضغط القسري',
    category: 'Optimization & Risk',
    description: 'Tests cost shocks (1.5x/2.0x), slippage spikes, +/-10%/20% parameter perturbations, regime isolation, and missing bar stress.',
    input_schema: 'StrategySpec + Dataset + StressMatrix',
    output_schema: 'StressPassMatrix + FragilityScore',
    dependencies: ['ENG-08', 'ENG-09', 'ENG-12'],
    error_handling_policy: 'FLAG_FRAGILE_UNDER_STRESS',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-19',
    code: 'MONTE_CARLO_ENGINE',
    name_en: 'Monte Carlo Resampling & Bootstrap Engine',
    name_ar: 'محرك محاكاة مونت كارلو وإعادة السحب العشوائي',
    category: 'Optimization & Risk',
    description: 'Runs seeded Trade-Order Resampling, Block Bootstrap, Return Perturbation, and Cost Perturbation to produce P5/P50/P95 & Ruin Prob.',
    input_schema: 'Trades + Iterations + BlockSize + Seed',
    output_schema: 'MonteCarloPercentiles + RuinProbability',
    dependencies: ['ENG-14'],
    error_handling_policy: 'DETERMINISTIC_PRNG_WITH_EXPLICIT_SEED',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-20',
    code: 'PORTFOLIO_RESEARCH_ENGINE',
    name_en: 'Multi-Strategy Portfolio Research Engine',
    name_ar: 'محرك أبحاث المحفظة والارتباط (بدون اعتماد حجم)',
    category: 'Portfolio & Failure',
    description: 'Measures pairwise return correlation, overlapping exposure, combined equity/DD, and marginal Sharpe (research simulation only).',
    input_schema: 'BacktestId[]',
    output_schema: 'CorrelationMatrix + OverlapStats (NOT_APPROVED_SIZING)',
    dependencies: ['ENG-09', 'ENG-14'],
    error_handling_policy: 'LABEL_RESEARCH_ONLY_DEFER_SIZING_TO_MGR003',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-21',
    code: 'FAILURE_INTELLIGENCE_ENGINE',
    name_en: 'Strategy Failure Classification & Memory Engine',
    name_ar: 'محرك تشخيص وتوثيق أسباب فشل الاستراتيجيات',
    category: 'Portfolio & Failure',
    description: 'Categorizes failed runs into 9 taxonomy classes (NO_EDGE, COST_ERODED, OVERFIT, etc.) and preserves institutional lessons.',
    input_schema: 'Backtest + Validation + Overfitting + Stress',
    output_schema: 'FailureTaxonomyRecord',
    dependencies: ['ENG-14', 'ENG-17', 'ENG-18'],
    error_handling_policy: 'NEVER_HIDE_FAILED_EXPERIMENTS',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-22',
    code: 'MONITORING_DRIFT_ENGINE',
    name_en: 'Research Drift & Health Monitoring Engine',
    name_ar: 'محرك مراقبة الانحراف وصحة الأبحاث',
    category: 'Governance & Integrity',
    description: 'Detects rolling Sharpe decay, drawdown exceedance, data quality regression, and external service availability.',
    input_schema: 'RecentBacktests + DataQualityReports + WorkerProbe',
    output_schema: 'DriftAlerts + OperationalHealthSnapshot',
    dependencies: ['ENG-01', 'ENG-14'],
    error_handling_policy: 'SURFACE_DEGRADED_OR_DRIFT_HONESTLY',
    default_status: 'CONNECTED',
  },
  {
    engine_id: 'ENG-23',
    code: 'REPRODUCIBILITY_HASH_ENGINE',
    name_en: 'Reproducibility & Cryptographic Replay Engine',
    name_ar: 'محرك القابلية لإعادة الإنتاج والتحقق التشفيري',
    category: 'Governance & Integrity',
    description: 'Verifies identical OUTPUT_HASH across repeated runs with matching DATA_HASH, CONFIG_HASH, CODE_VERSION, and RANDOM_SEED.',
    input_schema: 'ExperimentId | RecomputeParams',
    output_schema: 'ReplayParityVerification',
    dependencies: ['ENG-01', 'ENG-05', 'ENG-09'],
    error_handling_policy: 'FLAG_ANY_NON_DETERMINISTIC_DIVERGENCE',
    default_status: 'IMPLEMENTED',
  },
  {
    engine_id: 'ENG-24',
    code: 'INSTITUTIONAL_REPORTING_ENGINE',
    name_en: '16-Type Quantitative Reporting & Export Engine',
    name_ar: 'محرك التقارير الكمية الـ 16 والتصدير الآمن',
    category: 'Governance & Integrity',
    description: 'Generates all 16 institutional quantitative report schemas with SHA-256 output hashes and CSV formula-injection protection.',
    input_schema: 'ReportType + StrategyId + ArtifactRefs',
    output_schema: 'ImmutableReportRecord + SanitizedCSV',
    dependencies: ['ENG-14', 'ENG-23'],
    error_handling_policy: 'TAG_REAL_VS_SYNTHETIC_AND_LIMITATIONS',
    default_status: 'CONNECTED',
  },
  {
    engine_id: 'ENG-25',
    code: 'PYTHON_QUANT_BRIDGE_AND_HANDOFF',
    name_en: 'Python Quant Worker Bridge, RBAC & Handoff Engine',
    name_ar: 'جسر بايثون الكمي والصلاحيات والتسليم المؤسسي',
    category: 'Governance & Integrity',
    description: 'Connects to standalone Python FastAPI worker (EMP005_PYTHON_WORKER_URL), enforces zero-trade RBAC, audit chain, and MGR-002/003/004 handoffs.',
    input_schema: 'HandoffTarget + AuthenticatedPayload',
    output_schema: 'SignedHandoff | DEGRADED_WORKER_UNAVAILABLE',
    dependencies: ['ENG-23', 'ENG-24'],
    error_handling_policy: 'STRICT_NO_LIVE_TRADING_AND_HONEST_DEGRADED_ON_OFFLINE_WORKER',
    default_status: 'DEGRADED',
  },
];

export interface Emp005CandleBar {
  tsMs: number;
  timestampUtc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  bid?: number;
  ask?: number;
  spread?: number;
}

export interface Emp005InstrumentSpec {
  specId: string;
  symbol: 'XAUUSD';
  version: string;
  brokerName: string;
  pipSize: number | null;
  tickSize: number | null;
  tickValue: number | null;
  pointValue: number | null;
  contractSize: number | null;
  lotMin: number | null;
  lotMax: number | null;
  lotStep: number | null;
  priceDecimals: number | null;
  commissionPerLot: number | null;
  swapLongPoints: number | null;
  swapShortPoints: number | null;
  sessionHoursUtc: { openHour: number; closeHour: number };
  marginRequirementPct: number | null;
  isComplete: boolean;
}

export interface Emp005StrategyRuleSpec {
  strategyId?: string;
  code: string;
  name: string;
  category: 'TREND_FOLLOWING' | 'MEAN_REVERSION' | 'BREAKOUT_MOMENTUM' | 'REGIME_ADAPTIVE';
  version?: string;
  hypothesisId?: string | null;
  hypothesis: string;
  assumptions: string[];
  requiredFeatures: string[];
  timeframe: Emp005Timeframe;
  supportingTimeframes: Emp005Timeframe[];
  entryRules: string;
  exitRules: string;
  stopLossRules: string;
  takeProfitRules: string;
  invalidationRules: string;
  noTradeConditions: string[];
  riskConstraints: {
    maxStopAtrMult: number;
    maxSpreadPoints: number;
    fixedResearchLot: number;
    maxConcurrentPositions: number;
  };
  parameters: {
    fastPeriod: number;
    slowPeriod: number;
    atrPeriod: number;
    stopAtrMult: number;
    tpAtrMult: number;
    rsiEntryLow?: number;
    rsiEntryHigh?: number;
    adxMin?: number;
    regimeFilter?: 'ANY' | 'TRENDING_ONLY' | 'RANGING_ONLY';
    useMtfH1Confirmation?: boolean;
  };
  costAssumptions: {
    defaultCostModel: Emp005CostModelType;
    baseSpreadPoints: number;
    slippagePoints: number;
  };
  limitations: string[];
  status?: string;
}
