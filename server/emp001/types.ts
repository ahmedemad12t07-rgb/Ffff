export type Emp001Timeframe = 'M15' | 'H1' | 'H4' | 'D1';

export type Emp001StatusLabel =
  | 'DESIGNED'
  | 'IMPLEMENTED'
  | 'CONNECTED'
  | 'TESTED'
  | 'APPROVED'
  | 'PENDING'
  | 'BLOCKED'
  | 'FAILED'
  | 'DEGRADED'
  | 'NOT RUN'
  | 'UNVALIDATED';

export interface CanonicalCandle {
  candle_id: string;
  dataset_id: string;
  instrument: 'XAUUSD';
  timeframe: Emp001Timeframe;
  ts: number; // unix ms (open time)
  candle_close_time: string;
  availability_time: string;
  arrival_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  bid?: number | null;
  ask?: number | null;
  tick_volume: number | null;
  real_volume: number | null; // Strictly distinct from tick_volume; null when broker doesn't supply true volume
  provider: string;
  timezone: string;
  precision_digits: number;
  tick_size: number;
  completeness_status: 'COMPLETE' | 'INCOMPLETE';
}

export interface DataValidationIssue {
  code:
    | 'MISSING_FIELD'
    | 'DUPLICATE_TIMESTAMP'
    | 'INVALID_OHLC'
    | 'NON_POSITIVE_PRICE'
    | 'OUT_OF_ORDER'
    | 'TIME_GAP'
    | 'INCOMPLETE_CANDLE'
    | 'DELAYED_ARRIVAL'
    | 'MIXED_PROVIDERS'
    | 'INVALID_TIMEZONE'
    | 'INVALID_PRECISION_OR_TICK'
    | 'INSTRUMENT_NOT_XAUUSD'
    | 'FUTURE_TIMESTAMP';
  severity: 'HARD_BLOCKER' | 'WARNING';
  candleTs?: number;
  detail: string;
}

export interface DataValidationSummary {
  valid: boolean;
  blocked: boolean;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  incompleteCount: number;
  gapCount: number;
  tickVolumeOnly: boolean;
  issues: DataValidationIssue[];
}

export interface SwingPoint {
  swing_id: string;
  run_id: string;
  dataset_id: string;
  timeframe: Emp001Timeframe;
  method: 'CAUSAL_DC_VOLATILITY' | 'FRACTAL_RESEARCH_ONLY' | 'ZIGZAG_RESEARCH_ONLY';
  direction: 'HIGH' | 'LOW';
  state: 'CANDIDATE' | 'CONFIRMED';
  price: number;
  atr_at_event: number | null;
  volatility_threshold: number | null;
  reference_candle_id: string;
  confirmation_candle_id: string | null;
  candidate_time: string;
  confirmation_time: string | null;
  availability_time: string;
  algorithm_version: string;
  parameter_version: string;
  label_tag?: 'HH' | 'HL' | 'LH' | 'LL' | 'EQH' | 'EQL' | 'INITIAL';
  hierarchy?: 'EXTERNAL' | 'INTERNAL';
}

export type StructureRegimeClassification =
  | 'CONTINUATION'
  | 'CORRECTION'
  | 'WEAKENING'
  | 'TRANSITION'
  | 'REVERSAL'
  | 'RANGE'
  | 'AMBIGUOUS_OR_UNKNOWN';

export type StructuralEventType = 'BOS' | 'CHOCH' | 'MSS' | 'NOT CONFIRMED' | 'AMBIGUOUS';

export interface StructuralEvent {
  event_id: string;
  run_id: string;
  dataset_id: string;
  instrument: 'XAUUSD';
  timeframe: Emp001Timeframe;
  event_type: StructuralEventType;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  reference_structure: string;
  swing_ids: string[];
  candle_ids: string[];
  event_time: string;
  detection_time: string;
  confirmation_time: string | null;
  availability_time: string;
  algorithm_version: string;
  confirmation_rule: string;
  invalidation_rule: string;
  evidence_quality: 'STRONG' | 'MODERATE' | 'WEAK_OR_AMBIGUOUS';
  confidence_category: 'UNVALIDATED' | 'EMPIRICAL_UNAUTHENTICATED' | 'CALIBRATED';
  break_price?: number;
}

export interface RegimeAndLiquidityAssessment {
  regime: 'TREND' | 'RANGE' | 'TRANSITION' | 'HIGH_VOLATILITY_DISTURBED' | 'UNKNOWN';
  atrCurrent: number | null;
  atrRatioVsMedian: number | null;
  rangeBound: { high: number; low: number; midpoint: number } | null;
  observedLiquidityClusters: Array<{
    type: 'EQUAL_HIGHS_OBSERVED' | 'EQUAL_LOWS_OBSERVED' | 'SWING_CLUSTER';
    levelPrice: number;
    touchCount: number;
    swingIds: string[];
    observedFactNote: string;
  }>;
  unverifiedHypotheses: string[];
  orderBookConnected: false;
}

export interface MultiTimeframeSyncResult {
  evaluationTime: string;
  aligned: boolean;
  status: 'ALIGNED_BULLISH' | 'ALIGNED_BEARISH' | 'CONFLICT' | 'INSUFFICIENT_HIGHER_TF_DATA';
  conflictDetails: string[];
  timeframes: {
    H4: {
      availableCompletedCandles: number;
      excludedFutureCandles: number;
      parentCandleIds: string[];
      structureState: StructureRegimeClassification;
    };
    H1: {
      availableCompletedCandles: number;
      excludedFutureCandles: number;
      parentCandleIds: string[];
      structureState: StructureRegimeClassification;
    };
    M15: {
      availableCompletedCandles: number;
      excludedFutureCandles: number;
      parentCandleIds: string[];
      structureState: StructureRegimeClassification;
    };
  };
}

export interface GroundTruthMatchMetrics {
  totalPredictions: number;
  totalGroundTruth: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1Score: number;
  meanDetectionDelayBars: number | null;
  wilson95PrecisionCI: { lower: number; upper: number };
  meanStructuralExcursionMFE: number | null;
  meanStructuralAdverseMAE: number | null;
  adjudicationPendingCount: number;
  profitabilityClaimed: false;
  matches: Array<{
    event_id: string;
    gt_id: string | null;
    outcome: 'TP' | 'FP' | 'FN';
    delayBars: number | null;
    mfe: number | null;
    mae: number | null;
  }>;
}

export interface MarketDataAdapterDescriptor {
  adapterId: string;
  name: string;
  mode: 'READ_ONLY';
  executionAllowed: false;
  connectionStatus: 'CONNECTED_LOCAL_CSV' | 'CONNECTED_UNIFIED_LIVE' | 'STANDBY_OFFLINE' | 'PENDING' | 'NOT_CONFIGURED';
  supportedInstrument: 'XAUUSD';
  notes: string;
}

export interface Emp001InstitutionalReport24 {
  report_id: string;
  employee_id: 'EMP-001';
  employee_name: 'TITAN SUPREME';
  instrument: 'XAUUSD';
  analysis_timeframe: Emp001Timeframe;
  supporting_timeframes: Emp001Timeframe[];
  evaluation_time: string;
  event_time: string;
  report_time: string;
  data_source: string;
  provider_and_timezone: string;
  data_quality_grade: 'VALID_COMPLETED' | 'CONTAINS_WARNINGS' | 'BLOCKED_INVALID';
  current_market_structure: StructureRegimeClassification;
  detected_events: Array<{ event_id: string; event_type: StructuralEventType; direction: string; availability_time: string }>;
  causal_swings_summary: { confirmedCount: number; candidateCount: number; algorithmVersion: string; parameterVersion: string };
  regime_and_volatility: RegimeAndLiquidityAssessment;
  multi_timeframe_alignment: MultiTimeframeSyncResult | null;
  observed_facts_vs_hypotheses: {
    observedFacts: string[];
    unverifiedHypotheses: string[];
  };
  evidence_references: {
    datasetId: string;
    candleIds: string[];
    swingIds: string[];
    eventIds: string[];
    traceabilityChain: string;
  };
  calibration_and_statistical_status: string;
  confidence_category: 'UNVALIDATED' | 'EMPIRICAL_UNAUTHENTICATED' | 'CALIBRATED';
  limitations_and_uncertainty: string[];
  read_only_governance_statement: string;
  status_label: Emp001StatusLabel;
}
