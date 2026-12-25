export type Emp004Timeframe = 'M15' | 'H1' | 'H4';
export type Emp004VolumeType = 'TICK' | 'REAL' | 'UNKNOWN';
export type Emp004IndicatorStatus = 'DESIGNED' | 'IMPLEMENTED' | 'TESTED' | 'VALIDATED' | 'DEGRADED' | 'DISABLED';
export type Emp004OperationalState = 'NORMAL' | 'DEGRADED' | 'DATA INVALID' | 'BLOCKED' | 'NO CONCLUSION';
export type Emp004VolatilityRegime =
  | 'VERY LOW'
  | 'LOW'
  | 'NORMAL'
  | 'ELEVATED'
  | 'HIGH'
  | 'EXTREME'
  | 'TRANSITION'
  | 'UNKNOWN';
export type Emp004DependencyClass =
  | 'UNIQUE INFORMATION'
  | 'PARTIALLY REDUNDANT'
  | 'HIGHLY REDUNDANT'
  | 'NO DEMONSTRATED INCREMENTAL VALUE'
  | 'INSUFFICIENT EVIDENCE';
export type Emp004TestStatus = 'NOT_RUN' | 'PASS' | 'FAIL' | 'BLOCKED';
export type Emp004GateDecision = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT RUN';

export interface Emp004Candle {
  instrument: 'XAUUSD';
  timeframe: Emp004Timeframe;
  timestamp: string; // UTC ISO-8601
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
  volumeType: Emp004VolumeType;
  sourceId: string;
  datasetVersion: string;
  isClosed: boolean;
}

export interface Emp004ValidationIssue {
  code:
    | 'INVALID_INSTRUMENT'
    | 'INVALID_TIMEFRAME'
    | 'INVALID_TIMESTAMP'
    | 'OUT_OF_ORDER_TIMESTAMP'
    | 'DUPLICATE_TIMESTAMP'
    | 'NON_FINITE_OHLC'
    | 'INVALID_OHLC_RELATION'
    | 'INVALID_PRECISION'
    | 'MISSING_CANDLE_GAP'
    | 'INCOMPLETE_CANDLE_EXCLUDED'
    | 'MIXED_SOURCE_FORBIDDEN'
    | 'INSUFFICIENT_OBSERVATIONS';
  severity: 'ERROR' | 'WARNING';
  index?: number;
  timestamp?: string;
  message: string;
}

export interface Emp004ValidationReport {
  valid: boolean;
  blocked: boolean;
  operationalState: Emp004OperationalState;
  instrument: 'XAUUSD';
  timeframe: Emp004Timeframe;
  sourceId: string;
  datasetVersion: string;
  totalRows: number;
  closedCandleCount: number;
  incompleteCandleCount: number;
  missingGapCount: number;
  duplicateCount: number;
  precisionDigits: number;
  fingerprintSha256: string;
  storageMode: 'TEMP_UPLOAD_CLOUD_STORAGE_NOT_CONFIGURED' | 'SQLITE_LOCAL';
  issues: Emp004ValidationIssue[];
  missingTimestamps: string[];
}

export interface Emp004FormulaSpec {
  formulaId: string;
  formulaVersion: string;
  name: string;
  category: 'MOVING_AVERAGE' | 'MOMENTUM' | 'TREND_STRENGTH' | 'VOLATILITY' | 'STATISTICAL';
  parameters: Record<string, number | string>;
  warmupRequirement: number;
  initializationMethod: string;
  edgeCasePolicy: string;
  numericalPrecision: number;
  annualizationConvention?: string;
}

export interface Emp004IndicatorRecord {
  indicator_id: string;
  name: string;
  category: string;
  formula_id: string;
  formula_version: string;
  parameter_version: string;
  input_schema: string;
  output_schema: string;
  initialization_method: string;
  warmup_requirement: number;
  missing_data_policy: string;
  edge_case_policy: string;
  numerical_precision: number;
  timeframe: string;
  dependency_group: string;
  known_limitations: string;
  validation_status: Emp004IndicatorStatus;
  test_evidence: string;
  revision_history_json: string;
  updated_at: string;
}

export interface Emp004MomentumMeasurement {
  timestamp: string;
  warmupSatisfied: boolean;
  indicatorValues: {
    rsi14: number | null;
    rsiState: 'VALID' | 'UNDEFINED_FLAT' | 'WARMUP';
    macdLine: number | null;
    macdSignal: number | null;
    macdHistogram: number | null;
    stochK: number | null;
    stochD: number | null;
    stochState: 'VALID' | 'RANGE_ZERO' | 'WARMUP';
    stochRsi: number | null;
    roc10: number | null;
    momentum10: number | null;
  };
  momentumState: 'ACCELERATING_UP' | 'DECELERATING_UP' | 'ACCELERATING_DOWN' | 'DECELERATING_DOWN' | 'FLAT_NEUTRAL' | 'INSUFFICIENT_WARMUP';
  signalClassification: 'OVERBOUGHT_EXTREME_UNCONFIRMED' | 'OVERSOLD_EXTREME_UNCONFIRMED' | 'EXPANSION_IMPULSE' | 'MEAN_REVERTING_DRIFT' | 'NO_SIGNAL';
  outcomeProbability: string; // Kept strictly separate: 'INSUFFICIENT DATA – NO CALIBRATED PROBABILITY' unless calibrated OOS
  direction: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  magnitudeNormalized: number | null;
  acceleration: number | null;
  decelerationFlag: boolean;
  persistenceBars: number;
  reversalCharacteristic: 'NONE' | 'EXTREME_WITHOUT_REVERSAL_PROOF' | 'MOMENTUM_DIVERGENCE_CANDIDATE';
  lagBars: number;
  reliabilityNote: string;
}

export interface Emp004VolatilityMeasurement {
  timestamp: string;
  warmupSatisfied: boolean;
  trueRange: number | null;
  atr14: number | null;
  atrPct: number | null;
  historicalVolatilityAnnualized: number | null;
  annualizationConvention: string;
  realizedVolatility: number | null;
  bollinger: {
    middle: number | null;
    upper: number | null;
    lower: number | null;
    widthPct: number | null;
    stdConvention: 'POPULATION_DDOF_0';
  };
  keltner: {
    middle: number | null;
    upper: number | null;
    lower: number | null;
    widthPct: number | null;
  };
  donchianPrior: {
    upper: number | null;
    lower: number | null;
    widthPct: number | null;
    excludesCurrentBar: true;
  };
  rangeExpansionRatio: number | null;
  rangeCompressionFlag: boolean;
  volatilityPercentilePointInTime: number | null;
  volatilityShock: boolean;
  volatilityClusteringAutocorr: number | null;
  regime: Emp004VolatilityRegime;
  measurementVsForecastNotice: 'CURRENT_MEASUREMENT_ONLY_NOT_A_FORECAST';
}

export interface Emp004TrendStrengthMeasurement {
  timestamp: string;
  warmupSatisfied: boolean;
  adxFirstValidIndex: number;
  adx14: number | null;
  plusDi14: number | null;
  minusDi14: number | null;
  dx: number | null;
  maSlopeNormalized: number | null;
  normalizedDirectionalMovement: number | null;
  directionalPersistenceBars: number;
  trendStrengthState: 'STRONG_DIRECTIONAL' | 'MODERATE_DIRECTIONAL' | 'WEAK_NON_DIRECTIONAL' | 'TRANSITION' | 'WARMUP';
  prohibitedLabelsConfirmedAbsent: true; // Zero BOS, CHOCH, or S/R zones
}

export interface Emp004StatisticalFeatures {
  timestamp: string;
  window: number;
  convention: 'POPULATION_DDOF_0' | 'SAMPLE_DDOF_1';
  rollingMean: number | null;
  rollingStdDev: number | null;
  zScore: number | null;
  zScoreStatus: 'VALID' | 'UNDEFINED' | 'WARMUP';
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
}

export interface Emp004MtfMeasurementRow {
  timeframe: Emp004Timeframe;
  datasetId: string | null;
  datasetVersion: string | null;
  dataTimestamp: string | null;
  closedBarStatus: 'CLOSED_ONLY' | 'UNAVAILABLE';
  warmupStatus: 'SATISFIED' | 'INSUFFICIENT';
  lagStatus: 'POINT_IN_TIME_SYNCED' | 'LAGGING' | 'UNAVAILABLE';
  quality: Emp004OperationalState;
  uncertainty: string;
  atr14: number | null;
  rsi14: number | null;
  adx14: number | null;
  volatilityRegime: Emp004VolatilityRegime;
  momentumDirection: string;
}

export interface Emp004MtfSyncResult {
  analysisTimeUtc: string;
  primaryTimeframe: 'M15';
  lookAheadPrevented: true;
  excludedFutureBarsCount: number;
  timeframes: Record<Emp004Timeframe, Emp004MtfMeasurementRow>;
  disagreements: string[];
  hasConflict: boolean;
  operationalState: Emp004OperationalState;
}

export interface Emp004DependencyPair {
  featureA: string;
  featureB: string;
  pearson: number | null;
  spearman: number | null;
  rollingCorrLatest: number | null;
  rollingCorrMean: number | null;
  mutualInformationBits: number | null;
  conditionalInformationBits: number | null;
  ablationDeltaAccuracy: number | null;
  incrementalPredictiveValue: number | null;
  stabilityAcrossRegimes: 'STABLE' | 'REGIME_DEPENDENT' | 'INSUFFICIENT';
  classification: Emp004DependencyClass;
  negativeFindingNote: string;
}

export interface Emp004RegimeSnapshot {
  timestamp: string;
  volatility: Emp004VolatilityRegime;
  momentum: string;
  directionalStrength: string;
  noiseLevel: 'LOW_NOISE' | 'MODERATE_NOISE' | 'HIGH_NOISE' | 'UNKNOWN';
  transitionState: 'STABLE_REGIME' | 'TRANSITION_DETECTED' | 'UNKNOWN';
  newsContext: 'NEWS CONTEXT UNAVAILABLE';
}

export interface Emp004CalibrationOutput {
  method: 'PLATT_SCALING' | 'ISOTONIC_REGRESSION';
  eligible: boolean;
  statusText: string; // 'INSUFFICIENT DATA – NO CALIBRATED PROBABILITY' if unmet
  sampleSize: number;
  brierScore: number | null;
  logLoss: number | null;
  expectedCalibrationError: number | null;
  maxCalibrationError: number | null;
  wilsonCi95: [number, number] | null;
  driftDetected: boolean;
  reliabilityDiagramBins: Array<{
    binLabel: string;
    predictedMean: number;
    observedFreq: number;
    count: number;
  }>;
}

export interface Emp004ResearchExperimentResult {
  research_id: string;
  hypothesis: string;
  formula_version: string;
  parameter_version: string;
  dataset_version: string;
  instrument: 'XAUUSD';
  timeframe: Emp004Timeframe;
  training_period: string;
  validation_period: string;
  test_period: string;
  evaluation_horizon: number;
  sample_size: number;
  baseline: {
    name: string;
    accuracy: number;
    meanReturnBps: number;
  };
  transaction_cost_model: {
    spreadBps: number;
    slippageBps: number;
    costAdjustedAlphaBps: number;
  };
  methodology: string;
  results: {
    inSampleAccuracy: number;
    validationAccuracy: number;
    outOfSampleAccuracy: number;
    walkForwardFolds: number;
    walkForwardFoldAccuracies?: number[];
    nestedWalkForwardPass: boolean;
    purgedBars: number;
    embargoBars: number;
    fdrAdjustedPValue: number;
    fdrRejectedNull: boolean;
    leakageCheckPassed: boolean;
    parameterSensitivitySpread: number;
    regimeRobustnessScore: number | null;
    highVolAccuracy?: number | null;
    lowVolAccuracy?: number | null;
    regimeBucketsObserved?: { highVolCount: number; lowVolCount: number };
    temporalAutocorrelationLag1: number;
  };
  confidence_intervals: {
    oosAccuracyCi95: [number, number];
  };
  negative_results: string[];
  limitations: string[];
  reproducibility_hash: string;
  reproducibility_status: 'DETERMINISTIC_VERIFIED' | 'BLOCKED';
  audit_status: 'UNREVIEWED' | 'AUDITED_PASS' | 'AUDITED_REJECTED';
  idempotency_key: string | null;
  created_at: string;
}

export interface Emp004InstitutionalContractPayload {
  EMPLOYEE_ID: 'EMP-004';
  MEASUREMENT_ID: string;
  TARGET_CONSUMER: string;
  INSTRUMENT: 'XAUUSD';
  TIMEFRAME: Emp004Timeframe;
  VALUE: Record<string, number | string | boolean | null>;
  STATE: string;
  DATA_TIMESTAMP: string;
  SOURCE_ID: string;
  DATASET_VERSION: string;
  FORMULA_VERSION: string;
  QUALITY: Emp004OperationalState;
  UNCERTAINTY: string;
  EVIDENCE_ID: string;
  OPERATIONAL_STATUS: 'CONTRACT_VALIDATED_LOCAL' | 'NOT_CONNECTED_EXTERNAL' | 'BLOCKED';
}

export interface Emp004ReportPayload {
  report_id: string;
  report_type:
    | 'DAILY_QUANTITATIVE'
    | 'WEEKLY_INDICATOR'
    | 'VOLATILITY'
    | 'MONTHLY_RESEARCH'
    | 'DATA_QUALITY'
    | 'DEPENDENCY'
    | 'CALIBRATION'
    | 'MONITORING'
    | 'ERROR'
    | 'AUDIT';
  employee_id: 'EMP-004';
  task_id: string;
  utc_timestamp: string;
  instrument: 'XAUUSD';
  source: string;
  dataset_version: string;
  timeframe: Emp004Timeframe;
  closed_bar_status: string;
  formula_versions: Record<string, string>;
  parameters: Record<string, number | string>;
  measurements: Record<string, unknown>;
  quality: Emp004OperationalState;
  uncertainty: string;
  evidence: Record<string, unknown>;
  limitations: string[];
  operational_status: Emp004OperationalState;
  report_hash: string;
}
