// ═══════════════════════════════════════════════════════════════════════════
// EMP-003 TITAN SUPREME — SUPPORT, RESISTANCE & SUPPLY-DEMAND INTELLIGENCE
// Complete Domain Type Contracts (Units 1..9 + Strict Causal & Calibration Rules)
// ═══════════════════════════════════════════════════════════════════════════

export type Emp003Timeframe = 'M15' | 'H1' | 'H4';
export type Emp003Symbol = 'XAUUSD';
export type Emp003DataStatus = 'FINAL' | 'PROVISIONAL';
export type Emp003OriginTag = 'REAL_DATA' | 'IMPORTED_HISTORICAL' | 'SIMULATED_RESEARCH' | 'UNAVAILABLE';
export type Emp003VolumeType = 'TICK_VOLUME_NOT_EXCHANGE_VOLUME' | 'REAL_EXCHANGE_VOLUME' | 'NONE';

export type Emp003ZoneType =
  | 'SUPPORT'
  | 'RESISTANCE'
  | 'SUPPLY_RBD'
  | 'SUPPLY_DBD'
  | 'DEMAND_DBR'
  | 'DEMAND_RBR'
  | 'PSYCHOLOGICAL_CANDIDATE';

export type Emp003DetectionMethod =
  | 'PIVOT_CLUSTER_SUPPORT'
  | 'PIVOT_CLUSTER_RESISTANCE'
  | 'RALLY_BASE_DROP'
  | 'DROP_BASE_RALLY'
  | 'RALLY_BASE_RALLY'
  | 'DROP_BASE_DROP'
  | 'PSYCHOLOGICAL_LEVEL';

export type Emp003ZoneLifecycle =
  | 'CANDIDATE'
  | 'ACTIVE'
  | 'TESTED'
  | 'MITIGATED'
  | 'BROKEN_INITIAL'
  | 'BROKEN_CONFIRMED'
  | 'ROLE_REVERSED'
  | 'INVALIDATED'
  | 'MERGED_INTO_CLUSTER'
  | 'REJECTED_CANDIDATE';

export type Emp003EvidenceClass =
  | 'HIGH EVIDENCE'
  | 'MODERATE EVIDENCE'
  | 'LOW EVIDENCE'
  | 'INSUFFICIENT DATA'
  | 'INVALIDATED';

export type Emp003CapabilityState =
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

export type Emp003ReactionState =
  | 'OUTSIDE_ZONE'
  | 'APPROACH_DETECTED'
  | 'ZONE_ENTRY'
  | 'ACTIVE_EPISODE'
  | 'ZONE_EXIT'
  | 'SEPARATION_QUALIFICATION'
  | 'NEW_APPROACH_ELIGIBLE';

export type Emp003BreakoutState =
  | 'NO_BREAKOUT'
  | 'INITIAL_BREAKOUT'
  | 'CONFIRMED_BREAKOUT'
  | 'ACCEPTED_BEYOND_ZONE'
  | 'FAILED_BREAKOUT'
  | 'RETEST'
  | 'ROLE_REVERSAL';

export type Emp003OutcomeClass =
  | 'REACTION_BEFORE_INVALIDATION'
  | 'INVALIDATION_BEFORE_REACTION'
  | 'NEITHER_WITHIN_HORIZON'
  | 'AMBIGUOUS_INTRABAR'
  | 'CENSORED_INCOMPLETE';

export interface Emp003RawCandleInput {
  symbol?: string | null;
  timeframe?: string | null;
  timestamp_utc?: string | number | null;
  open?: number | string | null;
  high?: number | string | null;
  low?: number | string | null;
  close?: number | string | null;
  volume?: number | string | null;
  volume_type?: string | null;
  source_id?: string | null;
  tick_size?: number | string | null;
  price_precision?: number | string | null;
  candle_close_time?: string | null;
  data_status?: string | null;
  timezone?: string | null;
}

export interface Emp003Candle {
  candle_id: string;
  dataset_id: string;
  dataset_version: string;
  symbol: Emp003Symbol;
  timeframe: Emp003Timeframe;
  ts_ms: number;
  timestamp_utc: string;
  candle_close_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  volume_type: Emp003VolumeType;
  source_id: string;
  tick_size: number;
  price_precision: number;
  data_status: Emp003DataStatus;
  quality_flags: string[];
  tr: number | null;
  atr_14: number | null;
}

export interface Emp003DataQualityReport {
  dataset_id: string;
  dataset_version: string;
  symbol: string;
  timeframe: Emp003Timeframe;
  source_id: string;
  origin_tag: Emp003OriginTag;
  total_rows: number;
  final_valid_count: number;
  provisional_count: number;
  rejected_count: number;
  missing_timestamps: number;
  duplicate_candles: number;
  invalid_timestamps: number;
  invalid_ohlc: number;
  timezone_inconsistencies: number;
  out_of_order_records: number;
  gaps_detected: number;
  incomplete_candles: number;
  source_conflicts: number;
  atr_available_count: number;
  atr_error_blocked: boolean;
  status: 'VALID' | 'VALID_WITH_WARNINGS' | 'BLOCKED';
  issues: Array<{ code: string; severity: 'WARNING' | 'HARD_BLOCKER'; message: string; row_index?: number }>;
  dataset_fingerprint: string;
}

export interface Emp003Pivot {
  pivot_id: string;
  dataset_id: string;
  timeframe: Emp003Timeframe;
  kind: 'PIVOT_HIGH' | 'PIVOT_LOW';
  pivot_price: number;
  origin_time: string;
  known_at_time: string;
  detection_time: string;
  source_candle_ids: string[];
  tie_handled: boolean;
  detection_version: string;
}

export interface Emp003EvidenceVector {
  R: number; // Independent Reaction Quality [0..1]
  D: number; // Departure Strength (ATR-normalized ratio)
  F: number; // Freshness (independent visit count)
  A: number; // Age (bars since creation)
  P: number; // Penetration Evidence [0..1]
  V: number; // Boundary Stability [0..1]
  S: number; // Structural Relevance [0..1]
  Q: number; // Data Quality [0..1]
}

export interface Emp003ZoneRecord {
  zone_id: string;
  cluster_id: string | null;
  dataset_id: string;
  dataset_version: string;
  symbol: Emp003Symbol;
  timeframe: Emp003Timeframe;
  type: Emp003ZoneType;
  detection_method: Emp003DetectionMethod;
  boundary_method: string;
  lower_boundary: number;
  upper_boundary: number;
  midpoint: number;
  width: number;
  atr_at_creation: number;
  normalized_width: number;
  invalidation_alpha: number;
  invalidation_boundary: number;
  origin_time: string;
  known_at_time: string;
  creation_time: string;
  lifecycle_state: Emp003ZoneLifecycle;
  parent_zone_ids: string[];
  merge_reason: string | null;
  reaction_ids: string[];
  breakout_history: string[];
  retest_history: string[];
  age_bars: number;
  freshness_visits: number;
  max_mitigation_pct: number;
  evidence_vector: Emp003EvidenceVector;
  evidence_classification: Emp003EvidenceClass;
  evidence_references: string[];
  departure_atr: number | null;
  close_path_efficiency: number | null;
  range_path_efficiency: number | null;
  contextual_only: boolean;
  config_fingerprint: string;
  model_version: string;
  software_version: string;
  signed_distance_latest: number | null;
  normalized_distance_latest: number | null;
}

export interface Emp003ReactionRecord {
  reaction_id: string;
  zone_id: string;
  dataset_id: string;
  timeframe: Emp003Timeframe;
  entry_time: string;
  exit_time: string | null;
  entry_price: number;
  approach_direction: 'FROM_ABOVE' | 'FROM_BELOW';
  max_penetration: number;
  max_penetration_pct: number;
  mfe_points: number;
  mae_points: number;
  duration_bars: number;
  candles_inside: number;
  closes_inside: number;
  return_speed_atr_per_bar: number;
  rejection_distance_atr: number;
  follow_through_atr: number;
  outcome: 'REACTION_BEFORE_INVALIDATION' | 'INVALIDATION_BEFORE_REACTION' | 'ACTIVE_UNRESOLVED' | 'NEUTRAL_EXIT' | 'AMBIGUOUS_INTRABAR';
  state_machine_path: Emp003ReactionState[];
  candle_ids: string[];
  version: string;
}

export interface Emp003BreakoutRecord {
  breakout_id: string;
  zone_id: string;
  dataset_id: string;
  timeframe: Emp003Timeframe;
  direction: 'UPSIDE' | 'DOWNSIDE';
  state: Emp003BreakoutState;
  initial_breakout_time: string;
  confirmation_time: string | null;
  consecutive_closes_beyond: number;
  volatility_margin_atr: number;
  failed_within_horizon: boolean;
  role_reversed: boolean;
  candle_ids: string[];
  version: string;
}

export interface Emp003RetestRecord {
  retest_id: string;
  zone_id: string;
  breakout_id: string;
  dataset_id: string;
  timeframe: Emp003Timeframe;
  retest_time: string;
  retest_delay_bars: number;
  retest_depth_pct: number;
  close_location: number;
  reaction_observed: boolean;
  acceptance_beyond: boolean;
  follow_through_atr: number;
  candle_ids: string[];
  version: string;
}

export interface Emp003MtfSyncResult {
  analysis_time_utc: string;
  symbol: 'XAUUSD';
  classification:
    | 'SUPPORTING CONFLUENCE'
    | 'PARTIAL OVERLAP'
    | 'CONFLICTING ZONES'
    | 'NO CONFLUENCE'
    | 'INSUFFICIENT DATA';
  h4_summary: { available: boolean; dataset_id: string | null; active_zones: number; supply_count: number; demand_count: number; excluded_future: number; excluded_provisional: number };
  h1_summary: { available: boolean; dataset_id: string | null; active_zones: number; supply_count: number; demand_count: number; excluded_future: number; excluded_provisional: number };
  m15_summary: { available: boolean; dataset_id: string | null; active_zones: number; supply_count: number; demand_count: number; excluded_future: number; excluded_provisional: number };
  overlapping_pairs: Array<{ higher_tf: Emp003Timeframe; higher_zone_id: string; lower_zone_id: string; iou: number; relation: 'ALIGNED' | 'CONFLICT' }>;
  conflicts_preserved: string[];
  independent_tf_count: number;
}

export interface Emp003SystemConfig {
  config_id: string;
  version: string;
  kLeft: number;
  kRight: number;
  baseMinCandles: number;
  baseMaxCandles: number;
  maxNormalizedBaseRangeAtr: number;
  minDepartureDisplacementAtr: number;
  minClosePathEfficiency: number;
  invalidationAlphaAtr: number;
  iouMergeThreshold: number;
  reactionSeparationAtr: number;
  reactionSeparationBars: number;
  breakoutConsecutiveCloses: number;
  breakoutMarginAtr: number;
  pipelinePaused: boolean;
}

export interface Emp003IntelligenceReport {
  report_id: string;
  title: 'SUPREME GOLD AI — EMP-003 ZONE INTELLIGENCE REPORT';
  analysis_id: string;
  timestamp_utc: string;
  symbol: 'XAUUSD';
  timeframe: Emp003Timeframe;
  data_source: string;
  dataset_id: string;
  dataset_version: string;
  origin_tag: Emp003OriginTag;
  data_quality: string;
  market_regime_source: string;
  zone_id: string | null;
  zone_type: string;
  detection_method: string;
  origin_time: string | null;
  known_at_time: string | null;
  upper_boundary: number | null;
  lower_boundary: number | null;
  midpoint: number | null;
  width: number | null;
  atr_normalized_width: number | null;
  age: number | null;
  freshness: number | null;
  independent_reaction_count: number;
  strength_evidence: Emp003EvidenceVector | null;
  evidence_classification: Emp003EvidenceClass;
  lifecycle: string;
  breakout_status: string;
  retest_status: string;
  acceptance_rejection: string;
  multi_timeframe_context: string;
  supporting_evidence: string[];
  contradictory_evidence: string[];
  invalidation_conditions: string[];
  historical_research_evidence: string;
  calibration_status: string;
  confidence_classification: string;
  missing_information: string[];
  capability_status: string;
  manager_escalation: string;
  final_analytical_conclusion: string;
  reproducibility: {
    dataset_fingerprint: string;
    config_fingerprint: string;
    output_fingerprint: string;
    algorithm_version: string;
    software_version: string;
  };
  execution_authority: 'ZERO_EXECUTION_READ_ONLY';
}
