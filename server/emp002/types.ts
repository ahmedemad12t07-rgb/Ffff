// ═══════════════════════════════════════════════════════════════════════════
// EMP-002 TITAN SUPREME — FCV 2.0 INSTITUTIONAL TYPE SYSTEM & DATA MODELS
// 21 Core Structured Entities + Strict I/O & Analytical Contracts
// ═══════════════════════════════════════════════════════════════════════════

export type Emp002Timeframe = 'M15' | 'H1' | 'H4';

export type Emp002OriginTag = 'REAL_DATA' | 'IMPORTED_HISTORICAL' | 'SIMULATED_RESEARCH' | 'UNAVAILABLE';

export type Emp002ConnectionStatus = 'CONNECTED_LOCAL' | 'CONNECTED_LIVE' | 'PENDING' | 'BLOCKED' | 'DISCONNECTED';

export type Emp002DataQualityState =
  | 'VALID'
  | 'VALID_WITH_WARNINGS'
  | 'ZERO_RANGE'
  | 'INCOMPLETE_CANDLE'
  | 'INVALID_OHLC'
  | 'MISSING_VALUES'
  | 'DUPLICATE_TIMESTAMP'
  | 'INVALID_TIMESTAMP'
  | 'OUT_OF_ORDER'
  | 'BLOCKED';

export type Emp002Direction = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'AMBIGUOUS' | 'UNKNOWN';

export type Emp002SequenceStateName =
  | 'INITIALIZING'
  | 'BULLISH'
  | 'BEARISH'
  | 'ALTERNATING'
  | 'EXPANSION'
  | 'COMPRESSION'
  | 'ACCELERATION'
  | 'DECELERATION'
  | 'IMPULSE'
  | 'CORRECTION'
  | 'FAILED_CONTINUATION'
  | 'EXHAUSTION_CANDIDATE'
  | 'UNKNOWN'
  | 'AMBIGUOUS';

export type Emp002PatternFamily = 'SINGLE_CANDLE' | 'TWO_CANDLE' | 'THREE_CANDLE' | 'ADVANCED_PRICE_ACTION';

export type Emp002LifecycleState =
  | 'FORMING'
  | 'CANDIDATE'
  | 'CONFIRMED'
  | 'INVALIDATED'
  | 'EXPIRED'
  | 'AMBIGUOUS'
  | 'UNKNOWN';

export type Emp002DatasetSplit =
  | 'DEVELOPMENT'
  | 'VALIDATION'
  | 'LOCKED_FINAL_TEST'
  | 'INDEPENDENT_HOLDOUT';

export type Emp002ImplementationStatus =
  | 'DESIGNED'
  | 'IMPLEMENTED'
  | 'CONNECTED'
  | 'TESTED'
  | 'PASSED'
  | 'FAILED'
  | 'BLOCKED'
  | 'PENDING'
  | 'NOT_RUN';

// ── 1. MarketSource ──────────────────────────────────────────────────────────
export interface MarketSource {
  source_id: string;
  provider: string;
  adapter_type: 'CSV_IMPORT' | 'MT5_INTEGRATION' | 'BROKER_DATA' | 'MARKET_DATA_API' | 'DATABASE_SOURCE';
  symbol_mapping: string;
  timezone: string;
  ohlc_convention: string;
  coverage: string;
  precision_digits: number;
  tick_size: number;
  volume_type: 'TICK_VOLUME_NOT_REAL_VOLUME' | 'REAL_VOLUME' | 'NONE';
  connection_status: Emp002ConnectionStatus;
  origin_tag: Emp002OriginTag;
  arrival_time: string | null;
  connection_evidence: string;
  secret_env_var: string | null;
  version: string;
  created_at: string;
  updated_at: string;
}

// ── 2. MarketInstrument ──────────────────────────────────────────────────────
export interface MarketInstrument {
  instrument_id: string;
  symbol: 'XAUUSD';
  asset_class: 'PRECIOUS_METALS_SPOT';
  price_convention: string;
  default_precision_digits: number;
  default_tick_size: number;
  supported_timeframes: Emp002Timeframe[];
  primary_timeframe: 'M15';
  supporting_timeframes: Array<'H1' | 'H4'>;
  version: string;
  created_at: string;
}

// ── 3. Candle ────────────────────────────────────────────────────────────────
export interface RawCandleInput {
  timestamp?: string | number | null;
  open?: number | string | null;
  high?: number | string | null;
  low?: number | string | null;
  close?: number | string | null;
  tick_volume?: number | string | null;
  real_volume?: number | string | null;
  completeness_status?: 'COMPLETE' | 'INCOMPLETE' | string | null;
  arrival_time?: string | null;
  availability_time?: string | null;
  provider?: string | null;
  timezone?: string | null;
}

export interface Candle {
  candle_id: string;
  series_id: string;
  instrument: 'XAUUSD';
  timeframe: Emp002Timeframe;
  ts_ms: number;
  open_time: string;
  close_time: string;
  arrival_time: string;
  availability_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  tick_volume: number | null;
  real_volume: number | null;
  completeness_status: 'COMPLETE' | 'INCOMPLETE';
  quality_state: Emp002DataQualityState;
  quality_flags: string[];
  provider: string;
  timezone: string;
  precision_digits: number;
  tick_size: number;
  version: string;
}

// ── 4. CandleSeries ──────────────────────────────────────────────────────────
export interface CandleSeries {
  series_id: string;
  source_id: string;
  instrument: 'XAUUSD';
  timeframe: Emp002Timeframe;
  provider: string;
  timezone: string;
  origin_tag: Emp002OriginTag;
  dataset_split: Emp002DatasetSplit;
  locked_for_final_test: boolean;
  candle_count: number;
  valid_count: number;
  blocked_count: number;
  quality_status: Emp002DataQualityState;
  quality_issues_json: string;
  created_by: string;
  version: string;
  created_at: string;
}

// ── 5. CandleMeasurement ─────────────────────────────────────────────────────
export interface CandleMeasurement {
  measurement_id: string;
  candle_id: string;
  series_id: string;
  timeframe: Emp002Timeframe;
  ts_ms: number;
  open_time: string;
  close_time: string;
  completeness_status: 'COMPLETE' | 'INCOMPLETE';
  quality_state: Emp002DataQualityState;
  signed_body: number | null;
  abs_body: number | null;
  range: number | null;
  upper_wick: number | null;
  lower_wick: number | null;
  clv: number | null;
  body_ratio: number | null;
  upper_wick_ratio: number | null;
  lower_wick_ratio: number | null;
  candle_direction: Emp002Direction;
  close_location: 'TOP_THIRD' | 'MIDDLE_THIRD' | 'BOTTOM_THIRD' | 'EXACT_HIGH' | 'EXACT_LOW' | 'ZERO_RANGE' | 'UNKNOWN';
  atr_14: number | null;
  atr_normalized_range: number | null;
  rolling_range_mean: number | null;
  relative_range: number | null;
  prev_candle_range_ratio: number | null;
  prev_candle_body_ratio: number | null;
  candle_body_expansion: number | null;
  wick_dominance: 'UPPER_WICK_DOMINANT' | 'LOWER_WICK_DOMINANT' | 'BALANCED' | 'BODY_DOMINANT' | 'ZERO_RANGE' | 'UNKNOWN';
  version: string;
  computed_at: string;
}

export interface CloseQualityAssessment {
  candle_id: string;
  close_time: string;
  close_location: CandleMeasurement['close_location'];
  clv: number | null;
  body_ratio: number | null;
  upper_wick_ratio: number | null;
  lower_wick_ratio: number | null;
  direction: Emp002Direction;
  range_relative_to_atr: number | null;
  prev_candle_relation: string;
  sequence_context: Emp002SequenceStateName;
  measurements: Record<string, number | string | null>;
  supporting_evidence: string[];
  contradictory_evidence: string[];
  composite_score_enabled: false;
  composite_score_note: 'COMPOSITE_SCORE_DISABLED_PENDING_INDEPENDENT_RESEARCH';
}

// ── 6. SequenceState ─────────────────────────────────────────────────────────
export interface SequenceState {
  sequence_id: string;
  series_id: string;
  timeframe: Emp002Timeframe;
  state: Emp002SequenceStateName;
  previous_state: Emp002SequenceStateName | null;
  transition_timestamp: string;
  start_candle_id: string;
  end_candle_id: string;
  measurement_window: number;
  entry_rules: string[];
  exit_rules: string[];
  persistence_rules: string[];
  min_evidence_required: number;
  invalidation_rules: string[];
  supporting_evidence: string[];
  contradictory_evidence: string[];
  state_version: string;
  created_at: string;
}

// ── 7. PatternDefinition ─────────────────────────────────────────────────────
export interface PatternDefinition {
  pattern_id: string;
  name_en: string;
  name_ar: string;
  family: Emp002PatternFamily;
  required_candle_count: number;
  direction_bias: Emp002Direction;
  body_rules: Record<string, unknown>;
  wick_rules: Record<string, unknown>;
  range_rules: Record<string, unknown>;
  ratios: Record<string, unknown>;
  context_requirements: string[];
  completion_rule: string;
  invalidation_rule: string;
  expiration_bars: number;
  edge_cases: string[];
  ambiguous_cases: string[];
  test_fixtures_ref: string;
  version: string;
  active: boolean;
  created_at: string;
}

// ── 8. PatternConfiguration & ConfigurationRevision ──────────────────────────
export interface PatternConfiguration {
  config_id: string;
  version: string;
  status: 'DRAFT' | 'APPROVED' | 'LOCKED_FINAL_TEST' | 'DEPRECATED';
  parameters: {
    dojiMaxBodyRatio: number;
    longLeggedMinRangeAtr: number;
    longWickMinRatio: number;
    pinBarMinWickToBody: number;
    pinBarMaxOppWickRatio: number;
    marubozuMinBodyRatio: number;
    marubozuMaxWickRatio: number;
    spinningTopMaxBodyRatio: number;
    spinningTopMinWickRatio: number;
    engulfingMinBodyCoverage: number;
    tweezerMaxPriceDiffAtr: number;
    starMaxMiddleBodyRatio: number;
    compressionMaxRelativeRange: number;
    expansionMinAtrRange: number;
    minConfirmedSequenceLookback: number;
    defaultExpirationBars: number;
  };
  locked_for_final_test: boolean;
  approved_by: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ConfigurationRevision {
  revision_id: string;
  config_id: string;
  version: string;
  change_summary: string;
  diff_json: string;
  approval_status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
  actor_id: string;
  reviewer_id: string | null;
  created_at: string;
}

// ── 9. PatternEvent ──────────────────────────────────────────────────────────
export interface PatternEvent {
  event_id: string;
  run_id: string;
  series_id: string;
  timeframe: Emp002Timeframe;
  pattern_id: string;
  pattern_name: string;
  family: Emp002PatternFamily;
  direction: Emp002Direction;
  lifecycle_state: Emp002LifecycleState;
  intrabar_ambiguity_flag: boolean;
  intrabar_status: 'NOT_APPLICABLE' | 'AMBIGUOUS_INTRABAR_SEQUENCE' | 'TICK_VERIFIED';
  candle_ids: string[];
  occurrence_time: string;
  detection_time: string;
  confirmation_time: string | null;
  availability_time: string;
  invalidation_time: string | null;
  expiration_time: string | null;
  invalidation_reason: string | null;
  detection_confidence_label: string;
  classification_confidence_label: string;
  pattern_version: string;
  config_version: string;
  evidence_ids: string[];
  contradiction_ids: string[];
  revision_number: number;
  created_at: string;
}

// ── 10 & 11. EvidenceRecord & ContradictionRecord ────────────────────────────
export interface EvidenceRecord {
  evidence_id: string;
  run_id: string;
  series_id: string;
  target_ref: string;
  evidence_group: string;
  independent_group_id: string;
  is_redundant_transform: boolean;
  property_source: string;
  description: string;
  metrics_json: string;
  weight_status: 'PRIMARY_INDEPENDENT' | 'REDUNDANT_DERIVED_NOT_COUNTED';
  version: string;
  created_at: string;
}

export interface ContradictionRecord {
  contradiction_id: string;
  run_id: string;
  series_id: string;
  target_ref: string;
  contradiction_type: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  description: string;
  evidence_ref: string;
  version: string;
  created_at: string;
}

// ── 12. GroundTruthLabel ─────────────────────────────────────────────────────
export interface GroundTruthLabel {
  label_id: string;
  series_id: string;
  timeframe: Emp002Timeframe;
  pattern_id: string;
  direction: Emp002Direction;
  event_time: string;
  candle_id: string | null;
  reviewer_id: string;
  reviewer_role: string;
  adjudication_status: 'PENDING_REVIEW' | 'ADJUDICATED' | 'REJECTED';
  blind_review: boolean;
  notes: string;
  version: string;
  created_at: string;
}

// ── 13, 14, 15. Research, Validation & Calibration ───────────────────────────
export interface ResearchExperiment {
  research_id: string;
  hypothesis: string;
  pattern_definition_version: string;
  configuration_version: string;
  series_id: string;
  source_id: string;
  dataset_split: Emp002DatasetSplit;
  sample_period: string;
  sample_size: number;
  context_spec: string;
  horizon_bars: number;
  baseline_spec: string;
  methods_used: string[];
  metrics_json: string;
  confidence_intervals_json: string;
  negative_results: string;
  limitations: string;
  reproduction_instructions: string;
  reproducibility_hash: string;
  created_by: string;
  version: string;
  created_at: string;
}

export interface ValidationResult {
  validation_id: string;
  research_id: string;
  dataset_split: Emp002DatasetSplit;
  config_version: string;
  locked_after_eval: boolean;
  baseline_comparison: string;
  out_of_sample_metrics_json: string;
  confidence_intervals_json: string;
  leakage_checks_passed: boolean;
  multiple_testing_correction: string;
  overlap_handling_rule: string;
  negative_findings: string;
  edge_claim_status: 'NO_PROVEN_EDGE' | 'PROVISIONAL_EVIDENCE' | 'INSUFFICIENT_EVIDENCE';
  created_at: string;
}

export interface CalibrationResult {
  calibration_id: string;
  series_id: string;
  research_id: string | null;
  sample_size: number;
  status: 'INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY' | 'PROVISIONALLY_CALIBRATED';
  detection_confidence_note: string;
  classification_confidence_note: string;
  context_assessment_note: string;
  forward_outcome_probability: number | null;
  base_rate: number | null;
  brier_score: number | null;
  log_loss: number | null;
  reliability_bins_json: string;
  confidence_interval_json: string;
  reason: string;
  version: string;
  created_at: string;
}

// ── 16..21. Monitoring, Integration, Audit, Capability, TestExecution ────────
export interface MonitoringEvent {
  monitoring_id: string;
  event_type: 'DRIFT_ALERT' | 'DATA_QUALITY_DEGRADATION' | 'FAILURE_SPIKE' | 'INTEGRATION_PENDING' | 'BASELINE_OK';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  metric_name: string;
  baseline_value: number | null;
  observed_value: number | null;
  drift_detected: boolean;
  details: string;
  version: string;
  created_at: string;
}

export interface IntegrationMessage {
  message_id: string;
  target_unit: 'MGR-001' | 'MGR-002' | 'MGR-003' | 'MGR-004' | 'CEO-001';
  direction: 'OUTBOUND_ANALYSIS' | 'INBOUND_LEVELS_CONTEXT' | 'AUDIT_SUBMISSION';
  contract_version: string;
  payload_json: string;
  delivery_status: 'SENT_LOCAL_BUS' | 'ACKNOWLEDGED' | 'PENDING_EXTERNAL';
  idempotency_key: string;
  created_by: string;
  created_at: string;
}

export interface AuditRecord {
  audit_id: string;
  actor_id: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  record_hash: string;
  prev_hash: string;
  version: string;
  created_at: string;
}

export interface CapabilityRecord {
  requirement_id: string;
  module_number: number;
  module_name: string;
  implementation_status: Emp002ImplementationStatus;
  files_created: string;
  implementation_evidence: string;
  test_status: 'NOT_RUN' | 'PASSED' | 'FAILED' | 'PARTIAL';
  test_evidence: string;
  external_dependency: string;
  remaining_blocker: string;
  operational_status: string;
  updated_at: string;
}

export interface TestExecution {
  test_id: string;
  title: string;
  category: string;
  objective: string;
  fixture: string;
  input_summary: string;
  expected_result: string;
  actual_result: string;
  acceptance_criteria: string;
  status: 'NOT_RUN' | 'PASSED' | 'FAILED' | 'BLOCKED';
  evidence: string;
  software_version: string;
  executed_at: string | null;
}

// ── Price Action, Breakout & Retest, MTF, False Signal Contracts ──────────────
export interface PriceActionBehaviorItem {
  behavior_type:
    | 'REJECTION'
    | 'ACCEPTANCE'
    | 'CONTINUATION'
    | 'FAILED_CONTINUATION'
    | 'BREAKOUT'
    | 'FAILED_BREAKOUT'
    | 'RETEST'
    | 'IMPULSE'
    | 'CORRECTION'
    | 'COMPRESSION'
    | 'EXPANSION'
    | 'DECELERATION';
  status: 'OBSERVED' | 'CANDIDATE' | 'NOT_OBSERVED' | 'AMBIGUOUS';
  observed_behavior: string;
  supporting_evidence: string[];
  context: string;
  alternative_explanation: string;
  contradictory_evidence: string[];
  limitations: string[];
  invalidation_conditions: string[];
  candle_ids: string[];
}

export interface ReferenceLevelInput {
  level_id: string;
  source_module: 'MGR-001' | 'EMP-001' | 'VERIFIED_SERIES_RANGE' | 'USER_VERIFIED_LEVEL';
  level_type: 'SUPPORT' | 'RESISTANCE' | 'RANGE_HIGH' | 'RANGE_LOW';
  price: number;
  verified: boolean;
}

export interface BreakoutRetestRecord {
  level_id: string;
  source_module: string;
  reference_level: number;
  level_type: string;
  breakout_attempt: boolean;
  close_beyond_level: boolean;
  confirmation_status: 'CONFIRMED_BREAKOUT' | 'FAILED_BREAKOUT' | 'RETEST_CANDIDATE' | 'RETEST_CONFIRMED' | 'NO_BREAKOUT';
  return_inside_range: boolean;
  retest_candidate: boolean;
  retest_confirmed: boolean;
  continuation_evidence: string;
  candle_ids: string[];
  limitations: string;
}

export interface MtfSyncReport {
  evaluation_time: string;
  h4_context: { available: boolean; series_id: string | null; sequence_state: string; bias: Emp002Direction; excluded_future: number; excluded_incomplete: number; last_close_time: string | null };
  h1_context: { available: boolean; series_id: string | null; sequence_state: string; bias: Emp002Direction; excluded_future: number; excluded_incomplete: number; last_close_time: string | null };
  m15_primary: { available: boolean; series_id: string | null; sequence_state: string; bias: Emp002Direction; excluded_future: number; excluded_incomplete: number; last_close_time: string | null };
  alignment_status: 'ALIGNED' | 'PARTIAL_CONFLICT' | 'CONFLICT' | 'INSUFFICIENT_HIGHER_TF';
  conflicts_preserved: string[];
  forced_agreement: false;
}

export interface FalseSignalFinding {
  finding_id: string;
  category:
    | 'WEAK_PATTERN'
    | 'FALSE_COMPLETION'
    | 'FAILED_BREAKOUT'
    | 'FAILED_REVERSAL'
    | 'LATE_CONFIRMATION'
    | 'INCOMPLETE_CANDLE'
    | 'CONTEXT_CONFLICT'
    | 'WEAK_FOLLOW_THROUGH'
    | 'HIGH_VOLATILITY_NOISE'
    | 'REPEATED_FAILURES'
    | 'CONTRADICTORY_SEQUENCE'
    | 'INVALID_DATA';
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  target_ref: string;
  description: string;
  evidence: string;
}

export interface Emp002FullReport {
  analysis_id: string;
  timestamp: string;
  instrument: 'XAUUSD';
  timeframes: Emp002Timeframe[];
  source: { source_id: string; provider: string; origin_tag: Emp002OriginTag; timezone: string };
  data_quality: { status: Emp002DataQualityState; valid_count: number; total_count: number; issues: string[] };
  geometry_summary: { analyzed_candles: number; zero_range_count: number; latest_measurement: CandleMeasurement | null };
  close_quality: CloseQualityAssessment | null;
  sequence: SequenceState | null;
  patterns: PatternEvent[];
  completion_summary: { forming: number; candidate: number; confirmed: number; invalidated: number; expired: number; ambiguous: number };
  confirmation_summary: string[];
  invalidation_summary: string[];
  price_action: PriceActionBehaviorItem[];
  breakout_and_retest: BreakoutRetestRecord[];
  supporting_evidence: EvidenceRecord[];
  independent_evidence_group_count: number;
  raw_evidence_record_count: number;
  contradictions: ContradictionRecord[];
  context_summary: string;
  mtf: MtfSyncReport;
  false_signal_risks: FalseSignalFinding[];
  research_status: string;
  statistical_evidence: string;
  calibration: CalibrationResult;
  limitations: string[];
  conclusion: string;
  reproducibility_hash: string;
  algorithm_versions: Record<string, string>;
  source_candle_ids: string[];
  origin_tag: Emp002OriginTag;
  execution_authority: 'NONE_ANALYTICAL_ONLY';
}
