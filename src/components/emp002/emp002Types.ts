export interface Emp002StatusBreakdown {
  designed: number;
  implemented: number;
  connected_local: number;
  connected_live: number;
  tested: number;
  passed: number;
  failed: number;
  blocked: number;
  pending: number;
  not_run: number;
}

export interface Emp002Source {
  source_id: string;
  provider: string;
  adapter_type: string;
  symbol_mapping: string;
  timezone: string;
  ohlc_convention: string;
  coverage: string;
  precision_digits: number;
  tick_size: number;
  volume_type: string;
  connection_status: string;
  origin_tag: string;
  arrival_time: string | null;
  connection_evidence: string;
  secret_env_var: string | null;
  version: string;
  updated_at: string;
}

export interface Emp002SeriesItem {
  series_id: string;
  source_id: string;
  instrument: string;
  timeframe: 'M15' | 'H1' | 'H4';
  provider: string;
  timezone: string;
  origin_tag: string;
  dataset_split: 'DEVELOPMENT' | 'VALIDATION' | 'LOCKED_FINAL_TEST' | 'INDEPENDENT_HOLDOUT';
  locked_for_final_test: number | boolean;
  candle_count: number;
  valid_count: number;
  blocked_count: number;
  quality_status: string;
  quality_issues_json: string;
  created_by: string;
  created_at: string;
}

export interface Emp002MeasurementItem {
  measurement_id: string;
  candle_id: string;
  series_id: string;
  timeframe: string;
  open_time: string;
  close_time: string;
  completeness_status: string;
  quality_state: string;
  signed_body: number | null;
  abs_body: number | null;
  range: number | null;
  upper_wick: number | null;
  lower_wick: number | null;
  clv: number | null;
  body_ratio: number | null;
  upper_wick_ratio: number | null;
  lower_wick_ratio: number | null;
  candle_direction: string;
  close_location: string;
  atr_14: number | null;
  atr_normalized_range: number | null;
  rolling_range_mean: number | null;
  relative_range: number | null;
  prev_candle_range_ratio: number | null;
  prev_candle_body_ratio: number | null;
  candle_body_expansion: number | null;
  wick_dominance: string;
}

export interface Emp002SequenceItem {
  sequence_id: string;
  series_id: string;
  timeframe: string;
  state: string;
  previous_state: string | null;
  transition_timestamp: string;
  start_candle_id: string;
  end_candle_id: string;
  measurement_window: number;
  min_evidence_required: number;
  supporting_evidence: string[];
  contradictory_evidence: string[];
  state_version: string;
}

export interface Emp002PatternDefItem {
  pattern_id: string;
  name_en: string;
  name_ar: string;
  family: string;
  required_candle_count: number;
  direction_bias: string;
  completion_rule: string;
  invalidation_rule: string;
  expiration_bars: number;
  version: string;
  active: number | boolean;
}

export interface Emp002PatternEventItem {
  event_id: string;
  run_id: string;
  series_id: string;
  timeframe: string;
  pattern_id: string;
  pattern_name: string;
  family: string;
  direction: string;
  lifecycle_state: string;
  intrabar_ambiguity_flag: boolean;
  intrabar_status: string;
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
  revision_number: number;
}

export interface Emp002FullReportItem {
  analysis_id: string;
  timestamp: string;
  instrument: 'XAUUSD';
  timeframes: string[];
  source: { source_id: string; provider: string; origin_tag: string; timezone: string };
  data_quality: { status: string; valid_count: number; total_count: number; issues: string[] };
  geometry_summary: { analyzed_candles: number; zero_range_count: number; latest_measurement: Emp002MeasurementItem | null };
  close_quality: {
    candle_id: string;
    close_time: string;
    close_location: string;
    clv: number | null;
    body_ratio: number | null;
    upper_wick_ratio: number | null;
    lower_wick_ratio: number | null;
    direction: string;
    range_relative_to_atr: number | null;
    prev_candle_relation: string;
    sequence_context: string;
    supporting_evidence: string[];
    contradictory_evidence: string[];
    composite_score_enabled: false;
    composite_score_note: string;
  } | null;
  sequence: Emp002SequenceItem | null;
  patterns: Emp002PatternEventItem[];
  completion_summary: { forming: number; candidate: number; confirmed: number; invalidated: number; expired: number; ambiguous: number };
  confirmation_summary: string[];
  invalidation_summary: string[];
  price_action: Array<{
    behavior_type: string;
    status: string;
    observed_behavior: string;
    supporting_evidence: string[];
    context: string;
    alternative_explanation: string;
    contradictory_evidence: string[];
    limitations: string[];
    invalidation_conditions: string[];
    candle_ids: string[];
  }>;
  breakout_and_retest: Array<{
    level_id: string;
    source_module: string;
    reference_level: number;
    level_type: string;
    breakout_attempt: boolean;
    close_beyond_level: boolean;
    confirmation_status: string;
    return_inside_range: boolean;
    retest_candidate: boolean;
    retest_confirmed: boolean;
    continuation_evidence: string;
    candle_ids: string[];
    limitations: string;
  }>;
  supporting_evidence: Array<{
    evidence_id: string;
    target_ref: string;
    evidence_group: string;
    independent_group_id: string;
    is_redundant_transform: boolean;
    property_source: string;
    description: string;
    weight_status: string;
  }>;
  independent_evidence_group_count: number;
  raw_evidence_record_count: number;
  contradictions: Array<{
    contradiction_id: string;
    target_ref: string;
    contradiction_type: string;
    severity: string;
    description: string;
    evidence_ref: string;
  }>;
  context_summary: string;
  mtf: {
    evaluation_time: string;
    h4_context: { available: boolean; series_id: string | null; sequence_state: string; bias: string; excluded_future: number; excluded_incomplete: number; last_close_time: string | null };
    h1_context: { available: boolean; series_id: string | null; sequence_state: string; bias: string; excluded_future: number; excluded_incomplete: number; last_close_time: string | null };
    m15_primary: { available: boolean; series_id: string | null; sequence_state: string; bias: string; excluded_future: number; excluded_incomplete: number; last_close_time: string | null };
    alignment_status: string;
    conflicts_preserved: string[];
    forced_agreement: false;
  };
  false_signal_risks: Array<{
    finding_id: string;
    category: string;
    severity: string;
    target_ref: string;
    description: string;
    evidence: string;
  }>;
  research_status: string;
  statistical_evidence: string;
  calibration: {
    calibration_id: string;
    sample_size: number;
    status: string;
    forward_outcome_probability: number | null;
    base_rate: number | null;
    brier_score: number | null;
    log_loss: number | null;
    reason: string;
  };
  limitations: string[];
  conclusion: string;
  reproducibility_hash: string;
  algorithm_versions: Record<string, string>;
  source_candle_ids: string[];
  origin_tag: string;
  execution_authority: 'NONE_ANALYTICAL_ONLY';
}

export interface Emp002DashboardState {
  identity: {
    employeeId: string;
    officialTitle: string;
    organization: string;
    directManager: string;
    executiveSupervision: string;
    independentAuditor: string;
    instrument: string;
    primaryTimeframe: string;
    supportingTimeframes: string[];
    analyticalOnly: boolean;
    executionForbidden: boolean;
    approvalStatus: string;
    testStatus: string;
  };
  statusBreakdown: Emp002StatusBreakdown;
  sources: Emp002Source[];
  patternDefinitions: Emp002PatternDefItem[];
  configs: Array<{
    config_id: string;
    version: string;
    status: string;
    locked_for_final_test: number | boolean;
    approved_by: string | null;
    created_by: string;
    updated_at: string;
    parameters: Record<string, number>;
  }>;
  configRevisions: Array<Record<string, unknown>>;
  series: Emp002SeriesItem[];
  measurements: Emp002MeasurementItem[];
  sequences: Emp002SequenceItem[];
  events: Emp002PatternEventItem[];
  eventRevisions: Array<Record<string, unknown>>;
  evidence: Array<Record<string, unknown>>;
  contradictions: Array<Record<string, unknown>>;
  groundTruth: Array<Record<string, unknown>>;
  experiments: Array<Record<string, unknown>>;
  validations: Array<Record<string, unknown>>;
  calibrations: Array<Record<string, unknown>>;
  monitoring: Array<Record<string, unknown>>;
  integrations: Array<Record<string, unknown>>;
  reports: Emp002FullReportItem[];
  auditRecords: Array<Record<string, unknown>>;
  auditChainValid: { valid: boolean; checkedCount: number; brokenAtId: string | null };
  capabilities: Array<{
    requirement_id: string;
    module_number: number;
    module_name: string;
    implementation_status: string;
    files_created: string;
    implementation_evidence: string;
    test_status: string;
    test_evidence: string;
    external_dependency: string;
    remaining_blocker: string;
    operational_status: string;
    updated_at: string;
  }>;
  tests: Array<{
    test_id: string;
    title: string;
    category: string;
    objective: string;
    fixture: string;
    input_summary: string;
    expected_result: string;
    actual_result: string;
    acceptance_criteria: string;
    status: string;
    evidence: string;
    software_version: string;
    executed_at: string | null;
  }>;
  backups: Array<{
    backup_id: string;
    checksum_sha256: string;
    verified: number;
    created_by: string;
    created_at: string;
  }>;
}

export function emp002BadgeClass(status: string): string {
  const s = (status || '').toUpperCase();
  if (
    [
      'PASSED',
      'VALID',
      'CONFIRMED',
      'CONNECTED_LOCAL',
      'CONNECTED_LIVE',
      'IMPLEMENTED',
      'APPROVED',
      'ADJUDICATED',
      'PRIMARY_INDEPENDENT',
      'ALIGNED',
      'CONFIRMED_BREAKOUT',
      'RETEST_CONFIRMED',
      'BASELINE_OK',
      'OBSERVED',
    ].includes(s)
  ) {
    return 'text-[#20B486] border-[#20B486]/40 bg-[#20B486]/10';
  }
  if (
    [
      'PENDING',
      'NOT_RUN',
      'CANDIDATE',
      'FORMING',
      'RETEST_CANDIDATE',
      'VALID_WITH_WARNINGS',
      'INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY',
      'PARTIAL_CONFLICT',
      'SIMULATED_RESEARCH',
      'IMPORTED_HISTORICAL',
      'PROVISIONAL_EVIDENCE',
      'AMBIGUOUS',
      'AMBIGUOUS_INTRABAR_SEQUENCE',
    ].includes(s)
  ) {
    return 'text-[#F4D675] border-[#D4AF37]/40 bg-[#D4AF37]/10';
  }
  if (
    [
      'FAILED',
      'BLOCKED',
      'INVALIDATED',
      'FAILED_BREAKOUT',
      'CONFLICT',
      'CRITICAL',
      'HIGH',
      'NO_PROVEN_EDGE',
      'REDUNDANT_DERIVED_NOT_COUNTED',
      'LOCKED_FINAL_TEST',
    ].includes(s)
  ) {
    return 'text-[#E34D59] border-[#E34D59]/40 bg-[#E34D59]/10';
  }
  return 'text-[#9298A5] border-[#292E38] bg-[#151922]';
}
