export interface Emp003CandleUi {
  candle_id: string;
  timestamp_utc: string;
  candle_close_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  data_status: 'FINAL' | 'PROVISIONAL';
  atr_14: number | null;
}

export interface Emp003ZoneParsed {
  zone_id: string;
  cluster_id: string | null;
  dataset_id: string;
  dataset_version: string;
  timeframe: 'M15' | 'H1' | 'H4';
  type: string;
  detection_method: string;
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
  lifecycle_state: string;
  parent_zone_ids: string[];
  merge_reason: string | null;
  reaction_ids: string[];
  breakout_history: string[];
  retest_history: string[];
  age_bars: number;
  freshness_visits: number;
  max_mitigation_pct: number;
  evidence_vector: { R: number; D: number; F: number; A: number; P: number; V: number; S: number; Q: number };
  evidence_classification: string;
  departure_atr: number | null;
  close_path_efficiency: number | null;
  range_path_efficiency: number | null;
  contextual_only: boolean;
  signed_distance_latest: number | null;
  normalized_distance_latest: number | null;
}

export interface Emp003DashboardState {
  identity: {
    employeeId: string;
    officialName: string;
    officialTitle: string;
    directManager: string;
    executiveSupervisor: string;
    independentAudit: string;
    instrument: string;
    primaryTimeframe: string;
    supportingTimeframes: string[];
    executionAuthority: string;
    geminiConfigured: boolean;
    pythonWorkerUrl: string | null;
  };
  settings: {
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
  };
  configFingerprint: string;
  sources: Array<{
    source_id: string;
    provider: string;
    symbol_mapping: string;
    historical_coverage: string;
    resolution: string;
    timezone: string;
    price_precision: number;
    missing_data_notes: string;
    feed_differences: string;
    connection_status: string;
    last_verification: string | null;
    required_setup: string;
    origin_tag: string;
  }>;
  datasets: Array<{
    dataset_id: string;
    source_id: string;
    symbol: string;
    timeframe: 'M15' | 'H1' | 'H4';
    origin_tag: string;
    dataset_fingerprint: string;
    current_version: string;
    quality_status: string;
    total_rows: number;
    final_valid_count: number;
    provisional_count: number;
    rejected_count: number;
    quality_report_json: string;
    created_by: string;
    created_at: string;
  }>;
  datasetVersions: Array<{
    version_id: string;
    dataset_id: string;
    version_number: string;
    dataset_fingerprint: string;
    changelog: string;
    created_by: string;
    created_at: string;
  }>;
  zones: Array<{
    zone_id: string;
    cluster_id: string | null;
    dataset_id: string;
    timeframe: string;
    type: string;
    lifecycle_state: string;
    evidence_classification: string;
    lower_boundary: number;
    upper_boundary: number;
    midpoint: number;
    width: number;
    normalized_width: number;
    invalidation_boundary: number;
    origin_time: string;
    known_at_time: string;
    payload_json: string;
    created_at: string;
  }>;
  zoneVersions: Array<{
    version_id: string;
    zone_id: string;
    version_number: number;
    lifecycle_state: string;
    change_reason: string;
    actor_id: string;
    created_at: string;
  }>;
  reactions: Array<{
    reaction_id: string;
    zone_id: string;
    dataset_id: string;
    timeframe: string;
    entry_time: string;
    exit_time: string | null;
    outcome: string;
    mfe_points: number;
    mae_points: number;
    max_penetration_pct: number;
    payload_json: string;
  }>;
  breakouts: Array<{
    breakout_id: string;
    zone_id: string;
    dataset_id: string;
    timeframe: string;
    direction: string;
    state: string;
    initial_breakout_time: string;
    confirmation_time: string | null;
  }>;
  retests: Array<{
    retest_id: string;
    zone_id: string;
    breakout_id: string;
    dataset_id: string;
    timeframe: string;
    retest_time: string;
    retest_delay_bars: number;
    retest_depth_pct: number;
  }>;
  experiments: Array<{
    experiment_id: string;
    dataset_id: string;
    hypothesis: string;
    random_seed: number;
    sample_size: number;
    status: string;
    reproducibility_hash: string;
    payload_json: string;
    created_by: string;
    created_at: string;
  }>;
  experimentRuns: Array<{
    run_id: string;
    experiment_id: string;
    split_name: string;
    locked_after_eval: number;
    output_fingerprint: string;
    metrics_json: string;
    failed_or_negative: number;
    created_at: string;
  }>;
  calibrations: Array<{
    calibration_id: string;
    experiment_id: string;
    outcome_target: string;
    sample_size: number;
    status: string;
    brier_score: number | null;
    log_loss: number | null;
    ece: number | null;
    base_rate: number | null;
    payload_json: string;
  }>;
  reports: Array<{
    report_id: string;
    analysis_id: string;
    dataset_id: string;
    timeframe: string;
    output_fingerprint: string;
    payload_json: string;
    created_by: string;
    created_at: string;
  }>;
  capabilities: Array<{
    capability_id: string;
    unit_number: number;
    description: string;
    state: string;
    requirements: string;
    data_source: string;
    implementation_evidence: string;
    test_evidence: string;
    limitations: string;
    last_verified: string | null;
    approval_authority: string;
  }>;
  tests: Array<{
    test_id: string;
    objective: string;
    input_fixture: string;
    expected_output: string;
    actual_output: string;
    status: string;
    evidence: string;
    executed_at: string | null;
  }>;
  auditLogs: Array<{
    audit_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    resource_type: string;
    resource_id: string;
    prev_hash: string;
    record_hash: string;
    created_at: string;
  }>;
  auditChain: { valid: boolean; totalRecords: number; brokenAtAuditId: string | null };
  monitoringAlerts: Array<{
    alert_id: string;
    drift_category: string;
    severity: string;
    metric_name: string;
    baseline_value: number | null;
    observed_value: number | null;
    drift_detected: number;
    details: string;
    created_at: string;
  }>;
  groundTruth: Array<{
    gt_id: string;
    dataset_id: string;
    zone_id: string | null;
    timeframe: string;
    horizon_bars: number;
    outcome_class: string;
    reviewer_id: string;
    reviewer_role: string;
    notes: string;
    created_at: string;
  }>;
  peerIntegrations: Array<{
    employee_id: string;
    scope: string;
    status: 'VALIDATED' | 'NOT_AVAILABLE';
    local_records_count: number;
    details: string;
  }>;
  integrationReports: Array<{
    id: string;
    employee_id: string;
    report_id: string;
    event_id: string;
    timeframe: string;
    status: string;
    created_at: string;
  }>;
}

export function emp003BadgeStyle(status: string): string {
  const s = status.toUpperCase();
  if (['PASSED', 'VALID', 'TESTED', 'VALIDATED', 'CONNECTED_LOCAL', 'APPROVED', 'CALIBRATED', 'HIGH EVIDENCE', 'SUPPORTING CONFLUENCE'].includes(s)) {
    return 'border-[#27B376]/40 bg-[#27B376]/15 text-[#27B376]';
  }
  if (['FAILED', 'BLOCKED', 'INVALIDATED', 'CONFLICTING ZONES', 'REJECTED', 'ERR_ZERO_EXECUTION_VIOLATION'].includes(s)) {
    return 'border-[#E34D59]/40 bg-[#E34D59]/15 text-[#E34D59]';
  }
  if (['MODERATE EVIDENCE', 'VALID_WITH_WARNINGS', 'PARTIAL OVERLAP', 'TESTED_PENDING', 'IMPLEMENTED'].includes(s)) {
    return 'border-[#D4AF37]/40 bg-[#D4AF37]/15 text-[#F4D675]';
  }
  return 'border-[#292E38] bg-[#151922] text-[#9298A5]';
}
