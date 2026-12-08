export type Emp004ScreenId =
  | '01_DASHBOARD'
  | '02_SOURCES'
  | '03_DATASETS'
  | '04_INDICATOR_LAB'
  | '05_MOMENTUM'
  | '06_VOLATILITY'
  | '07_TREND_STRENGTH'
  | '08_MTF'
  | '09_DEPENDENCY'
  | '10_REGIMES'
  | '11_RESEARCH'
  | '12_CALIBRATION'
  | '13_MONITORING'
  | '14_REPORTS'
  | '15_AUDIT'
  | '16_INTEGRATIONS'
  | '17_SETTINGS';

export interface Emp004DatasetRow {
  dataset_id: string;
  dataset_version: string;
  instrument: string;
  timeframe: 'M15' | 'H1' | 'H4';
  source_id: string;
  total_rows: number;
  closed_candles: number;
  incomplete_candles: number;
  missing_gaps: number;
  duplicate_count: number;
  precision_digits: number;
  validation_status: string;
  operational_state: string;
  storage_mode: string;
  fingerprint_sha256: string;
  report_json: string;
  created_by: string;
  created_at: string;
}

export interface Emp004FormulaRow {
  formula_id: string;
  formula_version: string;
  name: string;
  category: string;
  parameters_json: string;
  warmup_requirement: number;
  initialization_method: string;
  edge_case_policy: string;
  numerical_precision: number;
  annualization_convention: string | null;
  validation_status: string;
  test_evidence: string;
}

export interface Emp004IndicatorRow {
  indicator_id: string;
  name: string;
  category: string;
  formula_id: string;
  formula_version: string;
  parameter_version: string;
  input_schema: string;
  output_schema: string;
  warmup_requirement: number;
  timeframe: string;
  dependency_group: string;
  known_limitations: string;
  validation_status: string;
  test_evidence: string;
  updated_at: string;
}

export interface Emp004SeriesPoint {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  sma20: number | null;
  ema20: number | null;
  wma20: number | null;
  hma16: number | null;
  momentum: {
    warmupSatisfied: boolean;
    direction: string;
    magnitudeNormalized: number | null;
    acceleration: number | null;
    decelerationFlag: boolean;
    persistenceBars: number;
    momentumState: string;
    signalClassification: string;
    reversalCharacteristic: string;
    indicatorValues: {
      rsi14: number | null;
      rsiState: string;
      macdLine: number | null;
      macdSignal: number | null;
      macdHistogram: number | null;
      stochK: number | null;
      stochD: number | null;
      stochState: string;
      stochRsi: number | null;
      roc10: number | null;
      mom10: number | null;
    };
  };
  volatility: {
    warmupSatisfied: boolean;
    tr: number;
    atr14: number | null;
    atrPct: number | null;
    historicalVolatilityAnnualized: number | null;
    hvConvention: string;
    realizedVolatility: number | null;
    bollinger: { middle: number | null; upper: number | null; lower: number | null; widthPct: number | null; convention: string };
    keltner: { middle: number | null; upper: number | null; lower: number | null; widthPct: number | null };
    donchianPrior: { upper: number | null; lower: number | null; widthPct: number | null };
    volatilityPercentilePointInTime: number | null;
    volatilityClusteringAutocorr: number | null;
    rangeExpansionRatio: number | null;
    rangeCompressionFlag: boolean;
    volatilityShock: boolean;
    regime: string;
  };
  trendStrength: {
    warmupSatisfied: boolean;
    adxFirstValidIndex: number;
    adx14: number | null;
    plusDi14: number | null;
    minusDi14: number | null;
    dx: number | null;
    maSlopeNormalized: number | null;
    normalizedDirectionalMovement: number | null;
    directionalPersistenceBars: number;
    trendStrengthState: string;
  };
  statistical: {
    window: number;
    convention: string;
    rollingMean: number | null;
    rollingStdDev: number | null;
    zScore: number | null;
    zScoreStatus: string;
    percentileRank: number | null;
    quantile25: number | null;
    quantile50: number | null;
    quantile75: number | null;
    skewness: number | null;
    kurtosisExcess: number | null;
    autocorrelationLag1: number | null;
    rollingCorrelationRetRange: number | null;
    median: number | null;
    mad: number | null;
  };
  regime: {
    volatility: string;
    momentum: string;
    directionalStrength: string;
    noiseLevel: string;
    transitionState: string;
    newsContext: string;
  };
}

export interface Emp004AnalysisPayload {
  dataset: Emp004DatasetRow;
  blocked: boolean;
  operationalState: string;
  candles: Array<{ timestamp: string; open: number; high: number; low: number; close: number; volume: number | null }>;
  series: Emp004SeriesPoint[];
  latest: Emp004SeriesPoint | null;
  dependency: {
    sampleCount: number;
    baselineOosAccuracy: number;
    pairs: Array<{
      featureA: string;
      featureB: string;
      pearson: number | null;
      spearman: number | null;
      rollingCorrelationMean: number | null;
      mutualInformationBits: number | null;
      conditionalMiBits: number | null;
      incrementalOosAblationDelta: number | null;
      stabilityAcrossRegimes: string;
      classification: string;
    }>;
  } | null;
  reliability: {
    horizonBars: number;
    observationsEvaluated: number;
    byIndicator: Array<{
      indicatorName: string;
      conditionLabel: string;
      sampleCount: number;
      hitRateUpPct: number;
      meanForwardReturnBps: number;
      medianForwardReturnBps: number;
      meanFavorableExcursionBps: number;
      meanAdverseExcursionBps: number;
      failureRatePct: number;
      hasNegativeFindings: boolean;
      negativeFindingNote: string | null;
    }>;
  } | null;
}

export interface Emp004DashboardState {
  agent: Record<string, unknown> | null;
  datasets: Emp004DatasetRow[];
  formulas: Emp004FormulaRow[];
  indicators: Emp004IndicatorRow[];
  experiments: Array<Record<string, unknown>>;
  calibrations: Array<Record<string, unknown>>;
  groundTruth: Array<Record<string, unknown>>;
  monitoring: Array<Record<string, unknown>>;
  reports: Array<Record<string, unknown>>;
  sources: Array<Record<string, unknown>>;
  integrations: Array<Record<string, unknown>>;
  changeRequests: Array<Record<string, unknown>>;
  parameterHistory: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  auditChain: { valid: boolean; totalRecords: number; brokenAtAuditId: string | null };
  gates: Array<Record<string, unknown>>;
  tests: Array<Record<string, unknown>>;
  settings: Record<string, unknown>;
}

export function emp004StatusColor(status: string): string {
  const s = status.toUpperCase();
  if (['PASS', 'VALID', 'NORMAL', 'VALIDATED', 'APPROVED', 'CONNECTED_LOCAL', 'CONTRACT_VALIDATED_LOCAL'].includes(s)) {
    return 'text-[#22C55E]';
  }
  if (['TESTED', 'DEGRADED', 'PENDING_REVIEW', 'PENDING', 'CONFIGURED_AWAITING_AUTH_FETCH', 'LOW', 'MODERATE_DIRECTIONAL'].includes(s)) {
    return 'text-[#F4D675]';
  }
  if (['FAIL', 'BLOCKED', 'DATA INVALID', 'REJECTED', 'EXTREME', 'HIGH', 'HIGHLY_REDUNDANT'].includes(s)) {
    return 'text-[#E34D59]';
  }
  return 'text-[#9298A5]';
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toFixed(digits);
}
