-- EMP-011 – SUPREME CAPITAL MANAGEMENT SPECIALIST (Version 4.0)
-- PostgreSQL Initial Migration (001_emp011_initial.sql)
-- Covers all 28 tables, Primary Keys, Foreign Keys, Unique Constraints, Indexes, UTC Timestamps,
-- Version Fields, Idempotency Keys, and Immutability Triggers.

BEGIN;

CREATE TABLE IF NOT EXISTS roles (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL UNIQUE,
  description TEXT NOT NULL,
  rank INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  id SERIAL PRIMARY KEY,
  role_id VARCHAR(64) NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key VARCHAR(120) NOT NULL,
  allowed BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE(role_id, permission_key)
);
CREATE INDEX IF NOT EXISTS idx_permissions_role ON permissions(role_id);

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(256) NOT NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL,
  password_hash TEXT NOT NULL,
  role_id VARCHAR(64) NOT NULL REFERENCES roles(id),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role_id);

CREATE TABLE IF NOT EXISTS account_profiles (
  id VARCHAR(64) PRIMARY KEY,
  account_type VARCHAR(32) NOT NULL,
  broker_account_type VARCHAR(64) NOT NULL,
  account_currency VARCHAR(16) NOT NULL,
  display_currency VARCHAR(16) NOT NULL,
  display_unit VARCHAR(32) NOT NULL,
  money_scale NUMERIC(24,8),
  cent_conversion_verified BOOLEAN NOT NULL DEFAULT FALSE,
  cent_verification_source VARCHAR(160),
  broker VARCHAR(120) NOT NULL,
  platform VARCHAR(64) NOT NULL,
  account_unit_convention VARCHAR(120) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'NOT_ESTABLISHED',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS account_snapshots (
  id VARCHAR(80) PRIMARY KEY,
  account_id VARCHAR(64) NOT NULL REFERENCES account_profiles(id),
  balance NUMERIC(24,8) NOT NULL,
  equity NUMERIC(24,8) NOT NULL,
  credit NUMERIC(24,8) NOT NULL DEFAULT 0,
  free_margin NUMERIC(24,8) NOT NULL,
  used_margin NUMERIC(24,8) NOT NULL,
  realized_pnl_today NUMERIC(24,8) NOT NULL DEFAULT 0,
  floating_pnl NUMERIC(24,8) NOT NULL DEFAULT 0,
  peak_equity NUMERIC(24,8) NOT NULL,
  daily_starting_equity NUMERIC(24,8) NOT NULL,
  daily_reset_timezone VARCHAR(64) NOT NULL,
  consecutive_losses INTEGER NOT NULL DEFAULT 0,
  leverage INTEGER NOT NULL,
  account_status VARCHAR(32) NOT NULL,
  source VARCHAR(120) NOT NULL,
  snapshot_timestamp_utc TIMESTAMPTZ NOT NULL,
  version INTEGER NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_account_snapshots_acct_ts ON account_snapshots(account_id, snapshot_timestamp_utc DESC);

CREATE TABLE IF NOT EXISTS broker_profiles (
  id VARCHAR(64) PRIMARY KEY,
  broker_name VARCHAR(120) NOT NULL UNIQUE,
  platform VARCHAR(64) NOT NULL,
  read_only_bridge BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS broker_specifications (
  id VARCHAR(80) PRIMARY KEY,
  broker_profile_id VARCHAR(64) NOT NULL REFERENCES broker_profiles(id),
  symbol VARCHAR(20) NOT NULL,
  contract_size NUMERIC(24,8) NOT NULL,
  tick_size NUMERIC(24,8) NOT NULL,
  tick_value NUMERIC(24,8) NOT NULL,
  profit_currency VARCHAR(16) NOT NULL,
  margin_currency VARCHAR(16) NOT NULL,
  contract_currency VARCHAR(16) NOT NULL,
  min_volume NUMERIC(24,8) NOT NULL,
  max_volume NUMERIC(24,8) NOT NULL,
  volume_step NUMERIC(24,8) NOT NULL,
  margin_requirement_mode VARCHAR(32) NOT NULL,
  margin_rate_or_leverage NUMERIC(24,8) NOT NULL,
  initial_margin_per_lot NUMERIC(24,8),
  stop_level_points NUMERIC(24,8) NOT NULL DEFAULT 0,
  commission_model VARCHAR(32) NOT NULL,
  commission_value NUMERIC(24,8) NOT NULL DEFAULT 0,
  swap_long_per_lot NUMERIC(24,8) NOT NULL DEFAULT 0,
  swap_short_per_lot NUMERIC(24,8) NOT NULL DEFAULT 0,
  swap_mode VARCHAR(32) NOT NULL DEFAULT 'CURRENCY',
  trading_sessions_json JSONB NOT NULL,
  contract_calculation_mode VARCHAR(32) NOT NULL,
  execution_specification TEXT NOT NULL,
  source VARCHAR(120) NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  verification_timestamp_utc TIMESTAMPTZ NOT NULL,
  version VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(symbol, version)
);
CREATE INDEX IF NOT EXISTS idx_broker_specs_sym_ver ON broker_specifications(symbol, verified);

CREATE TABLE IF NOT EXISTS risk_policies (
  id VARCHAR(80) PRIMARY KEY,
  version VARCHAR(32) NOT NULL UNIQUE,
  status VARCHAR(32) NOT NULL,
  risk_base_mode VARCHAR(32) NOT NULL,
  risk_per_trade_pct NUMERIC(12,4) NOT NULL,
  daily_risk_limit_pct NUMERIC(12,4) NOT NULL,
  max_open_risk_pct NUMERIC(12,4) NOT NULL,
  max_daily_drawdown_pct NUMERIC(12,4) NOT NULL,
  max_total_drawdown_pct NUMERIC(12,4) NOT NULL,
  max_margin_utilization_pct NUMERIC(12,4) NOT NULL,
  min_free_margin_amount NUMERIC(24,8) NOT NULL,
  min_margin_level_pct NUMERIC(12,4) NOT NULL,
  max_consecutive_losses INTEGER NOT NULL,
  max_portfolio_exposure_lots NUMERIC(24,8) NOT NULL,
  max_gross_exposure_base NUMERIC(24,8) NOT NULL,
  emergency_stop_threshold_pct NUMERIC(12,4) NOT NULL,
  daily_reset_timezone VARCHAR(64) NOT NULL,
  rationale TEXT NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  approved_by VARCHAR(64),
  approved_at_utc TIMESTAMPTZ,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_risk_policies_status ON risk_policies(status);

CREATE TABLE IF NOT EXISTS policy_approvals (
  id VARCHAR(80) PRIMARY KEY,
  policy_id VARCHAR(80) NOT NULL REFERENCES risk_policies(id),
  approved_by VARCHAR(64) NOT NULL,
  approver_role VARCHAR(64) NOT NULL,
  decision VARCHAR(32) NOT NULL,
  notes TEXT NOT NULL,
  approved_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_policy_approvals_policy ON policy_approvals(policy_id);

CREATE TABLE IF NOT EXISTS market_data_snapshots (
  id VARCHAR(80) PRIMARY KEY,
  symbol VARCHAR(20) NOT NULL,
  bid NUMERIC(24,8) NOT NULL,
  ask NUMERIC(24,8) NOT NULL,
  spread_points NUMERIC(24,8) NOT NULL,
  source VARCHAR(120) NOT NULL,
  is_demo BOOLEAN NOT NULL DEFAULT TRUE,
  max_age_sec INTEGER NOT NULL,
  timestamp_utc TIMESTAMPTZ NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_market_snapshots_sym_ts ON market_data_snapshots(symbol, timestamp_utc DESC);

CREATE TABLE IF NOT EXISTS currency_rates (
  id VARCHAR(80) PRIMARY KEY,
  pair VARCHAR(16) NOT NULL,
  from_currency VARCHAR(16) NOT NULL,
  to_currency VARCHAR(16) NOT NULL,
  rate NUMERIC(24,8) NOT NULL,
  direction VARCHAR(32) NOT NULL,
  source VARCHAR(120) NOT NULL,
  max_age_sec INTEGER NOT NULL,
  timestamp_utc TIMESTAMPTZ NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_currency_rates_pair_ts ON currency_rates(pair, timestamp_utc DESC);

CREATE TABLE IF NOT EXISTS proposed_trades (
  id VARCHAR(80) PRIMARY KEY,
  request_id VARCHAR(80) NOT NULL UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  symbol VARCHAR(20) NOT NULL,
  direction VARCHAR(16) NOT NULL,
  entry_price NUMERIC(24,8) NOT NULL,
  stop_loss NUMERIC(24,8) NOT NULL,
  take_profit NUMERIC(24,8),
  submitted_by VARCHAR(64) NOT NULL,
  payload_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_proposed_trades_sym_ts ON proposed_trades(symbol, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS open_positions (
  id VARCHAR(80) PRIMARY KEY,
  account_id VARCHAR(64) NOT NULL REFERENCES account_profiles(id),
  symbol VARCHAR(20) NOT NULL,
  direction VARCHAR(16) NOT NULL,
  volume_lots NUMERIC(24,8) NOT NULL,
  entry_price NUMERIC(24,8) NOT NULL,
  current_price NUMERIC(24,8) NOT NULL,
  stop_loss NUMERIC(24,8),
  take_profit NUMERIC(24,8),
  floating_pnl NUMERIC(24,8) NOT NULL,
  used_margin NUMERIC(24,8) NOT NULL,
  opened_at_utc TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_open_positions_acct_sym ON open_positions(account_id, symbol);

CREATE TABLE IF NOT EXISTS pending_orders (
  id VARCHAR(80) PRIMARY KEY,
  account_id VARCHAR(64) NOT NULL REFERENCES account_profiles(id),
  symbol VARCHAR(20) NOT NULL,
  direction VARCHAR(16) NOT NULL,
  order_type VARCHAR(32) NOT NULL,
  volume_lots NUMERIC(24,8) NOT NULL,
  entry_price NUMERIC(24,8) NOT NULL,
  stop_loss NUMERIC(24,8),
  take_profit NUMERIC(24,8),
  created_at_utc TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_orders_acct_sym ON pending_orders(account_id, symbol);

CREATE TABLE IF NOT EXISTS calculation_records (
  id VARCHAR(80) PRIMARY KEY,
  formula_version VARCHAR(32) NOT NULL,
  inputs_hash VARCHAR(64) NOT NULL,
  inputs_json JSONB NOT NULL,
  outputs_json JSONB NOT NULL,
  cross_check_passed BOOLEAN NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_calc_records_hash ON calculation_records(inputs_hash);

CREATE TABLE IF NOT EXISTS position_sizing_results (
  id VARCHAR(80) PRIMARY KEY,
  request_id VARCHAR(80) NOT NULL,
  floored_volume_lots NUMERIC(24,8) NOT NULL,
  raw_volume_lots NUMERIC(24,8) NOT NULL,
  recalculated_loss NUMERIC(24,8) NOT NULL,
  solver_method VARCHAR(32) NOT NULL,
  valid BOOLEAN NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pos_sizing_req ON position_sizing_results(request_id);

CREATE TABLE IF NOT EXISTS margin_results (
  id VARCHAR(80) PRIMARY KEY,
  request_id VARCHAR(80) NOT NULL,
  used_margin NUMERIC(24,8) NOT NULL,
  free_margin NUMERIC(24,8) NOT NULL,
  post_trade_free_margin NUMERIC(24,8) NOT NULL,
  post_trade_margin_level_pct NUMERIC(16,4),
  margin_safe BOOLEAN NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_margin_results_req ON margin_results(request_id);

CREATE TABLE IF NOT EXISTS exposure_snapshots (
  id VARCHAR(80) PRIMARY KEY,
  gross_exposure_base NUMERIC(24,8) NOT NULL,
  net_exposure_base NUMERIC(24,8) NOT NULL,
  portfolio_risk_pct NUMERIC(12,4) NOT NULL,
  details_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS risk_decisions (
  id VARCHAR(80) PRIMARY KEY,
  idempotency_key VARCHAR(128) UNIQUE,
  request_id VARCHAR(80) NOT NULL REFERENCES proposed_trades(request_id),
  decision VARCHAR(32) NOT NULL,
  protection_level VARCHAR(48) NOT NULL,
  reason_codes_json JSONB NOT NULL,
  validated_inputs_hash VARCHAR(64) NOT NULL,
  account_snapshot_ref VARCHAR(96) NOT NULL,
  broker_spec_version VARCHAR(32) NOT NULL,
  policy_version VARCHAR(32) NOT NULL,
  software_version VARCHAR(32) NOT NULL,
  formula_version VARCHAR(32) NOT NULL,
  calculation_results_json JSONB NOT NULL,
  independent_cross_check_passed BOOLEAN NOT NULL,
  issued_at_utc TIMESTAMPTZ NOT NULL,
  expires_at_utc TIMESTAMPTZ NOT NULL,
  audit_ref VARCHAR(96) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_risk_decisions_dec_ts ON risk_decisions(decision, issued_at_utc DESC);

CREATE TABLE IF NOT EXISTS audit_events (
  seq_id SERIAL PRIMARY KEY,
  event_id VARCHAR(96) NOT NULL UNIQUE,
  actor_id VARCHAR(64) NOT NULL,
  actor_role VARCHAR(64) NOT NULL,
  action VARCHAR(120) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(96) NOT NULL,
  details_json JSONB NOT NULL,
  prev_hash VARCHAR(64) NOT NULL,
  record_hash VARCHAR(64) NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_events_entity ON audit_events(entity_type, entity_id);

CREATE TABLE IF NOT EXISTS emergency_events (
  id VARCHAR(80) PRIMARY KEY,
  protection_level VARCHAR(48) NOT NULL,
  triggers_json JSONB NOT NULL,
  actions_json JSONB NOT NULL,
  halted BOOLEAN NOT NULL,
  recovered BOOLEAN NOT NULL DEFAULT FALSE,
  recovered_by VARCHAR(64),
  recovered_at_utc TIMESTAMPTZ,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_emergency_events_halted ON emergency_events(halted, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS simulation_runs (
  id VARCHAR(80) PRIMARY KEY,
  simulation_type VARCHAR(32) NOT NULL,
  seed INTEGER,
  inputs_json JSONB NOT NULL,
  results_json JSONB NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_simulation_runs_type ON simulation_runs(simulation_type, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS historical_datasets (
  id VARCHAR(80) PRIMARY KEY,
  dataset_name VARCHAR(160) NOT NULL,
  source VARCHAR(120) NOT NULL,
  broker_spec_version VARCHAR(32) NOT NULL,
  fingerprint_sha256 VARCHAR(64) NOT NULL UNIQUE,
  validation_status VARCHAR(32) NOT NULL,
  bar_count INTEGER NOT NULL,
  summary_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS test_executions (
  id VARCHAR(80) PRIMARY KEY,
  run_batch_id VARCHAR(80) NOT NULL,
  test_id VARCHAR(32) NOT NULL,
  objective TEXT NOT NULL,
  status VARCHAR(16) NOT NULL,
  evidence TEXT NOT NULL,
  software_version VARCHAR(32) NOT NULL,
  executed_at_utc TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_test_exec_batch ON test_executions(run_batch_id, test_id);

CREATE TABLE IF NOT EXISTS integration_records (
  id VARCHAR(80) PRIMARY KEY,
  peer_id VARCHAR(64) NOT NULL,
  contract_ver VARCHAR(32) NOT NULL,
  direction VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL,
  payload_json JSONB NOT NULL,
  audit_ref VARCHAR(96) NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_integration_peer ON integration_records(peer_id, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id VARCHAR(80) PRIMARY KEY,
  error_class VARCHAR(64) NOT NULL,
  severity VARCHAR(32) NOT NULL,
  message TEXT NOT NULL,
  fallback_taken TEXT NOT NULL,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_by VARCHAR(64),
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS report_records (
  id VARCHAR(80) PRIMARY KEY,
  report_code VARCHAR(64) NOT NULL,
  account_snapshot_ref VARCHAR(96) NOT NULL,
  broker_spec_version VARCHAR(32) NOT NULL,
  risk_policy_version VARCHAR(32) NOT NULL,
  calculation_version VARCHAR(32) NOT NULL,
  report_hash VARCHAR(64) NOT NULL,
  payload_json JSONB NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_report_records_code ON report_records(report_code, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS system_versions (
  id VARCHAR(64) PRIMARY KEY,
  software_version VARCHAR(32) NOT NULL,
  formula_version VARCHAR(32) NOT NULL,
  schema_version VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL,
  created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutability Guard Triggers: Prevent tampering with audit_events and historical approved risk_decisions
CREATE OR REPLACE FUNCTION emp011_block_mutation() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_AUDIT_VIOLATION: EMP-011 historical audit/decision records cannot be updated or deleted.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_events_immutable_upd ON audit_events;
CREATE TRIGGER trg_audit_events_immutable_upd
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION emp011_block_mutation();

DROP TRIGGER IF EXISTS trg_risk_decisions_immutable_upd ON risk_decisions;
CREATE TRIGGER trg_risk_decisions_immutable_upd
  BEFORE UPDATE OR DELETE ON risk_decisions
  FOR EACH ROW EXECUTE FUNCTION emp011_block_mutation();

COMMIT;
