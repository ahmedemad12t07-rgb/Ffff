-- EMP-005 TITAN QUANT SUPREME (EMP_005_QUANT)
-- PostgreSQL Production Schema Migration 001
-- Enforces strict foreign keys, unique constraints, version immutability, and append-only audit triggers.

BEGIN;

CREATE TABLE IF NOT EXISTS emp005_roles (
  role_id VARCHAR(32) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  rank INTEGER NOT NULL,
  can_run_research BOOLEAN NOT NULL DEFAULT FALSE,
  can_approve_strategy BOOLEAN NOT NULL DEFAULT FALSE,
  can_audit BOOLEAN NOT NULL DEFAULT FALSE,
  can_live_trade BOOLEAN NOT NULL DEFAULT FALSE CHECK (can_live_trade = FALSE)
);

CREATE TABLE IF NOT EXISTS emp005_users (
  user_id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  full_name VARCHAR(255) NOT NULL,
  role_id VARCHAR(32) NOT NULL REFERENCES emp005_roles(role_id) ON DELETE RESTRICT,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_research_projects (
  project_id VARCHAR(64) PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  instrument VARCHAR(16) NOT NULL DEFAULT 'XAUUSD' CHECK (instrument = 'XAUUSD'),
  primary_timeframe VARCHAR(8) NOT NULL DEFAULT 'M15' CHECK (primary_timeframe IN ('M15', 'H1', 'H4')),
  objective TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_hypotheses (
  hypothesis_id VARCHAR(64) PRIMARY KEY,
  project_id VARCHAR(64) REFERENCES emp005_research_projects(project_id) ON DELETE RESTRICT,
  title VARCHAR(255) NOT NULL,
  problem_statement TEXT NOT NULL,
  mathematical_rationale TEXT NOT NULL,
  regime_assumption VARCHAR(64) NOT NULL,
  expected_failure_modes JSONB NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'TESTED_SUPPORTED', 'TESTED_REJECTED', 'INCONCLUSIVE')),
  evidence_summary TEXT,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_strategies (
  strategy_id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  category VARCHAR(64) NOT NULL,
  current_version VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
  review_status VARCHAR(32) NOT NULL DEFAULT 'UNREVIEWED',
  approval_status VARCHAR(32) NOT NULL DEFAULT 'NOT_APPROVED',
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_strategy_versions (
  version_id VARCHAR(96) PRIMARY KEY,
  strategy_id VARCHAR(64) NOT NULL REFERENCES emp005_strategies(strategy_id) ON DELETE RESTRICT,
  version VARCHAR(32) NOT NULL,
  hypothesis_id VARCHAR(64) REFERENCES emp005_hypotheses(hypothesis_id) ON DELETE RESTRICT,
  spec_json JSONB NOT NULL,
  config_hash VARCHAR(64) NOT NULL,
  locked BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (strategy_id, version)
);

CREATE TABLE IF NOT EXISTS emp005_instrument_specs (
  spec_id VARCHAR(64) PRIMARY KEY,
  symbol VARCHAR(16) NOT NULL CHECK (symbol = 'XAUUSD'),
  version VARCHAR(32) NOT NULL,
  broker_name VARCHAR(128) NOT NULL,
  pip_size NUMERIC(12, 6) NOT NULL,
  tick_size NUMERIC(12, 6) NOT NULL,
  tick_value NUMERIC(12, 6) NOT NULL,
  point_value NUMERIC(12, 6) NOT NULL,
  contract_size NUMERIC(14, 4) NOT NULL,
  lot_min NUMERIC(10, 4) NOT NULL,
  lot_max NUMERIC(10, 4) NOT NULL,
  lot_step NUMERIC(10, 4) NOT NULL,
  price_decimals INTEGER NOT NULL,
  commission_per_lot NUMERIC(12, 4) NOT NULL,
  swap_long_points NUMERIC(12, 4) NOT NULL,
  swap_short_points NUMERIC(12, 4) NOT NULL,
  session_hours_utc JSONB NOT NULL,
  margin_requirement_pct NUMERIC(8, 4) NOT NULL,
  is_complete BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (symbol, version)
);

CREATE TABLE IF NOT EXISTS emp005_datasets (
  dataset_id VARCHAR(96) PRIMARY KEY,
  dataset_version VARCHAR(64) NOT NULL,
  instrument VARCHAR(16) NOT NULL DEFAULT 'XAUUSD' CHECK (instrument = 'XAUUSD'),
  timeframe VARCHAR(8) NOT NULL CHECK (timeframe IN ('M15', 'H1', 'H4')),
  source_name VARCHAR(128) NOT NULL,
  origin_tag VARCHAR(48) NOT NULL CHECK (origin_tag IN ('REAL_MARKET_DATA', 'IMPORTED_HISTORICAL', 'SYNTHETIC_TEST_DATA')),
  candle_count INTEGER NOT NULL CHECK (candle_count >= 0),
  quality_status VARCHAR(32) NOT NULL CHECK (quality_status IN ('EXCELLENT', 'ACCEPTABLE', 'DEGRADED', 'INVALID', 'UNKNOWN')),
  quality_report_json JSONB NOT NULL,
  data_hash VARCHAR(64) NOT NULL,
  storage_uri TEXT NOT NULL,
  split_locked BOOLEAN NOT NULL DEFAULT FALSE,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_dataset_manifests (
  manifest_id VARCHAR(96) PRIMARY KEY,
  dataset_id VARCHAR(96) NOT NULL REFERENCES emp005_datasets(dataset_id) ON DELETE RESTRICT,
  manifest_json JSONB NOT NULL,
  manifest_hash VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_features (
  feature_id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  version VARCHAR(32) NOT NULL,
  formula_spec TEXT NOT NULL,
  warmup_bars INTEGER NOT NULL,
  causal_guarantee BOOLEAN NOT NULL DEFAULT TRUE CHECK (causal_guarantee = TRUE),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_experiments (
  experiment_id VARCHAR(96) PRIMARY KEY,
  project_id VARCHAR(64) REFERENCES emp005_research_projects(project_id) ON DELETE RESTRICT,
  hypothesis_id VARCHAR(64) REFERENCES emp005_hypotheses(hypothesis_id) ON DELETE RESTRICT,
  strategy_id VARCHAR(64) REFERENCES emp005_strategies(strategy_id) ON DELETE RESTRICT,
  strategy_version VARCHAR(32) NOT NULL,
  dataset_id VARCHAR(96) REFERENCES emp005_datasets(dataset_id) ON DELETE RESTRICT,
  experiment_type VARCHAR(48) NOT NULL,
  data_hash VARCHAR(64) NOT NULL,
  config_hash VARCHAR(64) NOT NULL,
  output_hash VARCHAR(64) NOT NULL,
  random_seed INTEGER NOT NULL,
  code_version VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL,
  summary_json JSONB NOT NULL,
  artifact_uri TEXT,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_experiment_trials (
  trial_id VARCHAR(96) PRIMARY KEY,
  experiment_id VARCHAR(96) NOT NULL REFERENCES emp005_experiments(experiment_id) ON DELETE RESTRICT,
  trial_index INTEGER NOT NULL,
  params_json JSONB NOT NULL,
  metrics_json JSONB NOT NULL,
  objective_score DOUBLE PRECISION NOT NULL,
  is_rejected BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_backtests (
  backtest_id VARCHAR(96) PRIMARY KEY,
  strategy_id VARCHAR(64) NOT NULL REFERENCES emp005_strategies(strategy_id) ON DELETE RESTRICT,
  strategy_version VARCHAR(32) NOT NULL,
  dataset_id VARCHAR(96) NOT NULL REFERENCES emp005_datasets(dataset_id) ON DELETE RESTRICT,
  spec_id VARCHAR(64) NOT NULL REFERENCES emp005_instrument_specs(spec_id) ON DELETE RESTRICT,
  split_type VARCHAR(32) NOT NULL CHECK (split_type IN ('DEVELOPMENT', 'VALIDATION', 'LOCKED_FINAL_TEST', 'FULL_RESEARCH')),
  cost_model VARCHAR(48) NOT NULL,
  conflict_policy VARCHAR(48) NOT NULL,
  data_hash VARCHAR(64) NOT NULL,
  config_hash VARCHAR(64) NOT NULL,
  output_hash VARCHAR(64) NOT NULL,
  random_seed INTEGER NOT NULL,
  total_trades INTEGER NOT NULL,
  net_pnl DOUBLE PRECISION NOT NULL,
  gross_pnl DOUBLE PRECISION NOT NULL,
  total_costs DOUBLE PRECISION NOT NULL,
  profit_factor DOUBLE PRECISION,
  expectancy DOUBLE PRECISION,
  sharpe_ratio DOUBLE PRECISION,
  max_drawdown_pct DOUBLE PRECISION NOT NULL,
  equity_curve_json JSONB NOT NULL,
  metrics_json JSONB NOT NULL,
  events_count INTEGER NOT NULL,
  status VARCHAR(32) NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_orders (
  order_id VARCHAR(96) PRIMARY KEY,
  backtest_id VARCHAR(96) NOT NULL REFERENCES emp005_backtests(backtest_id) ON DELETE RESTRICT,
  sequence_number INTEGER NOT NULL,
  order_type VARCHAR(16) NOT NULL,
  side VARCHAR(8) NOT NULL,
  requested_qty NUMERIC(12, 4) NOT NULL,
  filled_qty NUMERIC(12, 4) NOT NULL,
  requested_price DOUBLE PRECISION NOT NULL,
  status VARCHAR(32) NOT NULL,
  rejection_reason TEXT,
  created_time_utc TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS emp005_fills (
  fill_id VARCHAR(96) PRIMARY KEY,
  backtest_id VARCHAR(96) NOT NULL REFERENCES emp005_backtests(backtest_id) ON DELETE RESTRICT,
  order_id VARCHAR(96) NOT NULL REFERENCES emp005_orders(order_id) ON DELETE RESTRICT,
  sequence_number INTEGER NOT NULL,
  fill_qty NUMERIC(12, 4) NOT NULL,
  fill_price DOUBLE PRECISION NOT NULL,
  spread_cost DOUBLE PRECISION NOT NULL,
  slippage_cost DOUBLE PRECISION NOT NULL,
  commission_cost DOUBLE PRECISION NOT NULL,
  fill_time_utc TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS emp005_positions (
  position_id VARCHAR(96) PRIMARY KEY,
  backtest_id VARCHAR(96) NOT NULL REFERENCES emp005_backtests(backtest_id) ON DELETE RESTRICT,
  side VARCHAR(8) NOT NULL,
  qty NUMERIC(12, 4) NOT NULL,
  entry_price DOUBLE PRECISION NOT NULL,
  stop_loss DOUBLE PRECISION NOT NULL,
  take_profit DOUBLE PRECISION NOT NULL,
  status VARCHAR(24) NOT NULL,
  opened_at_utc TIMESTAMPTZ NOT NULL,
  closed_at_utc TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS emp005_trades (
  trade_id VARCHAR(96) PRIMARY KEY,
  backtest_id VARCHAR(96) NOT NULL REFERENCES emp005_backtests(backtest_id) ON DELETE RESTRICT,
  position_id VARCHAR(96) NOT NULL REFERENCES emp005_positions(position_id) ON DELETE RESTRICT,
  side VARCHAR(8) NOT NULL,
  qty NUMERIC(12, 4) NOT NULL,
  entry_time_utc TIMESTAMPTZ NOT NULL,
  exit_time_utc TIMESTAMPTZ NOT NULL,
  entry_price DOUBLE PRECISION NOT NULL,
  exit_price DOUBLE PRECISION NOT NULL,
  gross_pnl DOUBLE PRECISION NOT NULL,
  spread_cost DOUBLE PRECISION NOT NULL,
  slippage_cost DOUBLE PRECISION NOT NULL,
  commission_cost DOUBLE PRECISION NOT NULL,
  swap_cost DOUBLE PRECISION NOT NULL,
  net_pnl DOUBLE PRECISION NOT NULL,
  mae_points DOUBLE PRECISION NOT NULL,
  mfe_points DOUBLE PRECISION NOT NULL,
  exit_reason VARCHAR(48) NOT NULL,
  ambiguous_intrabar BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS emp005_validation_runs (
  validation_id VARCHAR(96) PRIMARY KEY,
  backtest_id VARCHAR(96) NOT NULL REFERENCES emp005_backtests(backtest_id) ON DELETE RESTRICT,
  validation_type VARCHAR(48) NOT NULL,
  passed BOOLEAN NOT NULL,
  deflated_sharpe DOUBLE PRECISION,
  pbo_score DOUBLE PRECISION,
  overfitting_warning BOOLEAN NOT NULL DEFAULT FALSE,
  payload_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_walk_forward_runs (
  wf_id VARCHAR(96) PRIMARY KEY,
  strategy_id VARCHAR(64) NOT NULL REFERENCES emp005_strategies(strategy_id) ON DELETE RESTRICT,
  dataset_id VARCHAR(96) NOT NULL REFERENCES emp005_datasets(dataset_id) ON DELETE RESTRICT,
  mode VARCHAR(24) NOT NULL CHECK (mode IN ('ROLLING', 'EXPANDING')),
  windows_count INTEGER NOT NULL,
  oos_retention_ratio DOUBLE PRECISION,
  passed BOOLEAN NOT NULL,
  payload_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_monte_carlo_runs (
  mc_id VARCHAR(96) PRIMARY KEY,
  backtest_id VARCHAR(96) NOT NULL REFERENCES emp005_backtests(backtest_id) ON DELETE RESTRICT,
  simulations_count INTEGER NOT NULL,
  random_seed INTEGER NOT NULL,
  p5_final_equity DOUBLE PRECISION NOT NULL,
  p50_final_equity DOUBLE PRECISION NOT NULL,
  p95_final_equity DOUBLE PRECISION NOT NULL,
  p95_max_dd_pct DOUBLE PRECISION NOT NULL,
  ruin_probability DOUBLE PRECISION NOT NULL,
  payload_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_failure_records (
  failure_id VARCHAR(96) PRIMARY KEY,
  strategy_id VARCHAR(64) NOT NULL REFERENCES emp005_strategies(strategy_id) ON DELETE RESTRICT,
  backtest_id VARCHAR(96),
  failure_category VARCHAR(48) NOT NULL,
  severity VARCHAR(24) NOT NULL,
  evidence_summary TEXT NOT NULL,
  remediation_note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_approval_records (
  approval_id VARCHAR(96) PRIMARY KEY,
  target_type VARCHAR(32) NOT NULL,
  target_id VARCHAR(96) NOT NULL,
  authority_role VARCHAR(32) NOT NULL CHECK (authority_role <> 'EMP_005'),
  decision VARCHAR(32) NOT NULL,
  notes TEXT NOT NULL,
  decided_by VARCHAR(64) NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_handoffs (
  handoff_id VARCHAR(96) PRIMARY KEY,
  target_unit VARCHAR(32) NOT NULL,
  contract_version VARCHAR(24) NOT NULL,
  strategy_id VARCHAR(64),
  payload_json JSONB NOT NULL,
  status VARCHAR(32) NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_reports (
  report_id VARCHAR(96) PRIMARY KEY,
  report_type VARCHAR(64) NOT NULL,
  strategy_id VARCHAR(64),
  dataset_id VARCHAR(96),
  operational_status VARCHAR(32) NOT NULL,
  data_origin VARCHAR(48) NOT NULL,
  payload_json JSONB NOT NULL,
  output_hash VARCHAR(64) NOT NULL,
  artifact_uri TEXT,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emp005_audit_logs (
  audit_id VARCHAR(96) PRIMARY KEY,
  actor_id VARCHAR(64) NOT NULL,
  actor_role VARCHAR(32) NOT NULL,
  action VARCHAR(96) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(96) NOT NULL,
  payload_json JSONB NOT NULL,
  prev_hash VARCHAR(64) NOT NULL,
  record_hash VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutability triggers on audit logs and reports
CREATE OR REPLACE FUNCTION emp005_prevent_mutation() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'EMP-005 IMMUTABLE RECORD: UPDATE/DELETE FORBIDDEN';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_emp005_audit_immutable ON emp005_audit_logs;
CREATE TRIGGER trg_emp005_audit_immutable
  BEFORE UPDATE OR DELETE ON emp005_audit_logs
  FOR EACH ROW EXECUTE FUNCTION emp005_prevent_mutation();

DROP TRIGGER IF EXISTS trg_emp005_reports_immutable ON emp005_reports;
CREATE TRIGGER trg_emp005_reports_immutable
  BEFORE UPDATE OR DELETE ON emp005_reports
  FOR EACH ROW EXECUTE FUNCTION emp005_prevent_mutation();

CREATE INDEX IF NOT EXISTS idx_emp005_backtests_strat ON emp005_backtests(strategy_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_emp005_trades_bt ON emp005_trades(backtest_id);
CREATE INDEX IF NOT EXISTS idx_emp005_audit_created ON emp005_audit_logs(created_at DESC);

COMMIT;
