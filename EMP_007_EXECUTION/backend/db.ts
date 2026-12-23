/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * SQLite Persistent Registry, Immutable Triggers, Path-Confined Local Storage,
 * Backblaze B2 (S3-Compatible) & Render PostgreSQL Adapter Interfaces, and SHA-256 Audit Chain.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../../server/db.ts';
import {
  createBackblazeB2ClientFromEnv,
  getBackblazeB2Status,
  type BackblazeB2StorageClient,
} from '../../server/persistence/backblazeB2Storage.ts';
import { getPostgresPoolHealth, isPostgresConfigured } from '../../server/persistence/postgresStore.ts';
import type { Emp007TestExecutionRecord, InstrumentSpecification } from './types.ts';

export const EMP007_MODEL_VERSION = 'EMP7-ALG-V3.0.0';
export const EMP007_SCHEMA_VERSION = 'EMP7-SCHEMA-3.0';

export const EMP007_STORAGE_ROOT = path.resolve(process.cwd(), 'EMP_007_EXECUTION', 'storage');
export const EMP007_STORAGE_DIRS = {
  datasets: path.join(EMP007_STORAGE_ROOT, 'datasets'),
  originals: path.join(EMP007_STORAGE_ROOT, 'originals'),
  exports: path.join(EMP007_STORAGE_ROOT, 'exports'),
  manifests: path.join(EMP007_STORAGE_ROOT, 'manifests'),
};

export interface CloudStorageAdapterStatus {
  provider: 'BACKBLAZE_B2';
  mode: 'TEMP_LOCAL_B2_NOT_BOUND' | 'BACKBLAZE_B2';
  configured: boolean;
  bucketName: string | null;
  endpointHost: string | null;
  region: string | null;
  missingEnvVars: string[];
  validationError: string | null;
  localRoot: string;
  limitation: string;
}

export interface BigQueryWarehouseAdapterStatus {
  provider: 'RENDER_POSTGRESQL';
  status: 'CONNECTED' | 'CONFIGURED' | 'NOT CONFIGURED';
  legacyBigQueryRemoved: true;
  projectId: string | null;
  datasetId: string | null;
  connected: boolean;
  schemaReady: boolean;
  inBackoff: boolean;
  lastError: string | null;
  limitation: string;
}

export function getCloudStorageAdapterStatus(): CloudStorageAdapterStatus {
  const b2 = getBackblazeB2Status();
  return {
    provider: 'BACKBLAZE_B2',
    mode: b2.mode,
    configured: b2.configured,
    bucketName: b2.bucketName,
    endpointHost: b2.endpointHost,
    region: b2.region,
    missingEnvVars: b2.missingEnvVars,
    validationError: b2.validationError,
    localRoot: 'EMP_007_EXECUTION/storage',
    limitation: b2.limitation,
  };
}

export function getEmp007CloudStorageClient(): BackblazeB2StorageClient | null {
  return createBackblazeB2ClientFromEnv();
}

export function getBigQueryAdapterStatus(): BigQueryWarehouseAdapterStatus {
  const pgHealth = getPostgresPoolHealth();
  const configured = pgHealth.configured || isPostgresConfigured();
  const status: BigQueryWarehouseAdapterStatus['status'] = pgHealth.connected
    ? 'CONNECTED'
    : configured
      ? 'CONFIGURED'
      : 'NOT CONFIGURED';
  const limitation = pgHealth.connected
    ? 'Render PostgreSQL connected via DATABASE_URL; legacy BigQuery dependency removed.'
    : configured
      ? `Render PostgreSQL configured via DATABASE_URL${pgHealth.lastError ? ` (status note: ${pgHealth.lastError})` : ''}; SQLite operates safely as primary/fallback ledger. Legacy BigQuery dependency removed.`
      : 'Legacy BigQuery dependency removed. Render PostgreSQL (DATABASE_URL) is not configured in this environment; all quantitative analytics execute locally in SQLite.';
  return {
    provider: 'RENDER_POSTGRESQL',
    status,
    legacyBigQueryRemoved: true,
    projectId: null,
    datasetId: null,
    connected: pgHealth.connected,
    schemaReady: pgHealth.schemaReady,
    inBackoff: pgHealth.inBackoff,
    lastError: pgHealth.lastError,
    limitation,
  };
}

export async function checkEmp007StorageAndDbHealth(): Promise<{
  objectStorage: CloudStorageAdapterStatus;
  objectStorageProbe: { ok: boolean; errorCode?: string; message: string; latencyMs?: number } | null;
  relationalDb: BigQueryWarehouseAdapterStatus;
  sqliteHealthy: boolean;
}> {
  const objectStorage = getCloudStorageAdapterStatus();
  let objectStorageProbe: { ok: boolean; errorCode?: string; message: string; latencyMs?: number } | null = null;
  const client = getEmp007CloudStorageClient();
  if (client) {
    const res = await client.checkConnection();
    objectStorageProbe = {
      ok: res.ok,
      errorCode: res.errorCode,
      message: res.message,
      latencyMs: res.latencyMs,
    };
  }
  let sqliteHealthy = false;
  try {
    ensureEmp007Database();
    db.prepare('SELECT 1 AS ok').get();
    sqliteHealthy = true;
  } catch {
    sqliteHealthy = false;
  }
  return {
    objectStorage,
    objectStorageProbe,
    relationalDb: getBigQueryAdapterStatus(),
    sqliteHealthy,
  };
}

export function resolveSafeEmp007StoragePath(subDir: keyof typeof EMP007_STORAGE_DIRS, fileName: string): string {
  const dir = EMP007_STORAGE_DIRS[subDir];
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const cleanName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error('ERR_INVALID_STORAGE_PATH: unsafe filename');
  }
  const resolved = path.resolve(dir, cleanName);
  const rel = path.relative(dir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('ERR_PATH_TRAVERSAL_BLOCKED');
  }
  return resolved;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function canonicalJsonHash(obj: unknown): string {
  const sortKeys = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(sortKeys);
    if (val && typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      return Object.keys(rec)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = sortKeys(rec[k]);
          return acc;
        }, {});
    }
    return val;
  };
  return sha256Hex(JSON.stringify(sortKeys(obj)));
}

let emp007Initialized = false;

export function ensureEmp007Database(): void {
  if (emp007Initialized) return;

  for (const dir of Object.values(EMP007_STORAGE_DIRS)) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp007_instrument_specs (
      spec_id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL CHECK (symbol = 'XAUUSD'),
      contract_size REAL NOT NULL,
      tick_size REAL NOT NULL,
      tick_value REAL NOT NULL,
      decimal_precision INTEGER NOT NULL,
      quote_currency TEXT NOT NULL,
      account_currency TEXT NOT NULL,
      broker_timezone TEXT NOT NULL,
      price_feed TEXT NOT NULL,
      effective_date TEXT NOT NULL,
      status TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp007_specs_no_update
    BEFORE UPDATE ON emp007_instrument_specs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE SPEC: UPDATE FORBIDDEN (CREATE NEW VERSION)');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp007_specs_no_delete
    BEFORE DELETE ON emp007_instrument_specs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE SPEC: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp007_datasets (
      dataset_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      instrument TEXT NOT NULL CHECK (instrument = 'XAUUSD'),
      timeframe TEXT NOT NULL,
      source_type TEXT NOT NULL,
      data_class TEXT NOT NULL,
      is_synthetic_demo INTEGER NOT NULL DEFAULT 0,
      spec_id TEXT,
      candle_count INTEGER NOT NULL,
      start_ts INTEGER,
      end_ts INTEGER,
      quality_status TEXT NOT NULL,
      dataset_hash TEXT NOT NULL,
      normalized_version TEXT NOT NULL,
      original_file_path TEXT NOT NULL,
      storage_mode TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp007_datasets_no_update
    BEFORE UPDATE ON emp007_datasets
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE DATASET: UPDATE FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp007_datasets_no_delete
    BEFORE DELETE ON emp007_datasets
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE DATASET: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp007_dataset_bars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id TEXT NOT NULL REFERENCES emp007_datasets(dataset_id),
      ts INTEGER NOT NULL,
      iso_time TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      spread_price REAL NOT NULL,
      volume REAL NOT NULL,
      is_closed INTEGER NOT NULL DEFAULT 1,
      UNIQUE(dataset_id, ts)
    );
    CREATE INDEX IF NOT EXISTS idx_emp007_bars_ds_ts ON emp007_dataset_bars(dataset_id, ts);

    -- Registry 1: Entry Rules Registry
    CREATE TABLE IF NOT EXISTS emp007_entry_rules (
      rule_id TEXT PRIMARY KEY,
      engine_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      version TEXT NOT NULL,
      parameters_json TEXT NOT NULL,
      expected_r_uplift REAL,
      sample_size INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Registry 2: Exit Rules Registry
    CREATE TABLE IF NOT EXISTS emp007_exit_rules (
      rule_id TEXT PRIMARY KEY,
      engine_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      version TEXT NOT NULL,
      parameters_json TEXT NOT NULL,
      exit_efficiency_pct REAL,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Registry 3: Stop Loss Research Registry
    CREATE TABLE IF NOT EXISTS emp007_stop_loss_research (
      record_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      stop_type TEXT NOT NULL,
      stop_param REAL NOT NULL,
      win_rate_pct REAL,
      net_expectancy_r REAL,
      stop_out_rate_pct REAL,
      max_drawdown_pct REAL,
      created_at TEXT NOT NULL
    );

    -- Registry 4: Take Profit Research Registry
    CREATE TABLE IF NOT EXISTS emp007_take_profit_research (
      record_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_rr REAL NOT NULL,
      hit_rate_pct REAL,
      net_expectancy_r REAL,
      capture_ratio_pct REAL,
      created_at TEXT NOT NULL
    );

    -- Registry 5: MAE/MFE Registry
    CREATE TABLE IF NOT EXISTS emp007_mae_mfe_records (
      record_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      trade_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      price_mae REAL NOT NULL,
      price_mfe REAL NOT NULL,
      bid_ask_mae REAL NOT NULL,
      bid_ask_mfe REAL NOT NULL,
      money_mae_usd REAL NOT NULL,
      money_mfe_usd REAL NOT NULL,
      mae_r REAL NOT NULL,
      mfe_r REAL NOT NULL,
      exit_efficiency_pct REAL,
      ambiguous INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    -- Registry 6: Trade Cost Registry
    CREATE TABLE IF NOT EXISTS emp007_trade_cost_records (
      record_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      cost_basis TEXT NOT NULL,
      gross_pnl_usd REAL NOT NULL,
      spread_cost_usd REAL NOT NULL,
      slippage_cost_usd REAL NOT NULL,
      commission_usd REAL NOT NULL,
      swap_usd REAL NOT NULL,
      other_costs_usd REAL NOT NULL,
      net_pnl_usd REAL NOT NULL,
      double_count_verified INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    -- Registry 7: Execution Delay Registry
    CREATE TABLE IF NOT EXISTS emp007_execution_delays (
      record_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL,
      latency_bars INTEGER NOT NULL,
      slippage_base_price REAL NOT NULL,
      missed_entries INTEGER NOT NULL,
      gap_events INTEGER NOT NULL,
      expectancy_delta_r REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Registry 8: Optimization Experiments Registry (Immutable core metrics)
    CREATE TABLE IF NOT EXISTS emp007_experiments (
      experiment_id TEXT PRIMARY KEY,
      experiment_type TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      spec_id TEXT,
      timeframe TEXT NOT NULL,
      engine_id TEXT NOT NULL,
      model_version TEXT NOT NULL,
      total_trades INTEGER NOT NULL,
      net_expectancy_r REAL NOT NULL,
      profit_factor REAL NOT NULL,
      net_pnl_usd REAL NOT NULL,
      max_drawdown_pct REAL NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      config_json TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp007_experiments_no_update
    BEFORE UPDATE ON emp007_experiments
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE EXPERIMENT: UPDATE FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp007_experiments_no_delete
    BEFORE DELETE ON emp007_experiments
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE EXPERIMENT: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp007_experiment_reviews (
      review_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL REFERENCES emp007_experiments(experiment_id),
      approval_status TEXT NOT NULL,
      reviewer_id TEXT NOT NULL,
      reviewer_role TEXT NOT NULL,
      notes TEXT NOT NULL,
      reviewed_at TEXT NOT NULL
    );

    -- Registry 9: Failed Entries and Exits Registry
    CREATE TABLE IF NOT EXISTS emp007_failed_executions (
      failure_id TEXT PRIMARY KEY,
      experiment_id TEXT,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      engine_id TEXT NOT NULL,
      trade_id TEXT,
      summary TEXT NOT NULL,
      root_cause TEXT NOT NULL,
      remediation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Registry 10: Model Version Registry
    CREATE TABLE IF NOT EXISTS emp007_model_versions (
      version_id TEXT PRIMARY KEY,
      config_hash TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'PENDING_AUDIT',
      is_active INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      approved_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Registry 11: Validation Evidence Registry (40 Executable Tests)
    CREATE TABLE IF NOT EXISTS emp007_validation_evidence (
      test_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      objective TEXT NOT NULL,
      input_dataset TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL,
      evidence TEXT NOT NULL,
      execution_timestamp TEXT NOT NULL,
      software_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT RUN'
    );

    -- Registry 12: Data Quality Reports Registry
    CREATE TABLE IF NOT EXISTS emp007_data_quality_reports (
      report_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      quality_status TEXT NOT NULL,
      report_json TEXT NOT NULL,
      dataset_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Registry 13: Walk-Forward Results Registry
    CREATE TABLE IF NOT EXISTS emp007_walk_forward_results (
      wf_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      folds_count INTEGER NOT NULL,
      embargo_bars INTEGER NOT NULL,
      oos_isolated INTEGER NOT NULL DEFAULT 1,
      avg_is_expectancy_r REAL NOT NULL,
      avg_oos_expectancy_r REAL NOT NULL,
      untouched_final_expectancy_r REAL NOT NULL,
      degradation_pct REAL NOT NULL,
      passed INTEGER NOT NULL,
      details_json TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Registry 14: Parameter Sensitivity Registry
    CREATE TABLE IF NOT EXISTS emp007_parameter_sensitivity (
      sens_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      target_parameter TEXT NOT NULL,
      stability_index REAL NOT NULL,
      overfitting_risk TEXT NOT NULL,
      grid_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Immutable Reports Table (5 Institutional Report Categories)
    CREATE TABLE IF NOT EXISTS emp007_reports (
      report_id TEXT PRIMARY KEY,
      report_category TEXT NOT NULL,
      title TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      model_version TEXT NOT NULL,
      data_sources_json TEXT NOT NULL,
      methodology TEXT NOT NULL,
      limitations_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      ai_explanation TEXT,
      report_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp007_reports_no_update
    BEFORE UPDATE ON emp007_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE REPORT: UPDATE FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp007_reports_no_delete
    BEFORE DELETE ON emp007_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE REPORT: DELETE FORBIDDEN');
    END;

    -- Append-only SHA-256 Hash-Chained Audit Logs
    CREATE TABLE IF NOT EXISTS emp007_audit_logs (
      seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp007_audit_no_update
    BEFORE UPDATE ON emp007_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE AUDIT LOG: UPDATE FORBIDDEN');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp007_audit_no_delete
    BEFORE DELETE ON emp007_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-007 IMMUTABLE AUDIT LOG: DELETE FORBIDDEN');
    END;

    -- Institutional Peer Integration Contracts (12 Peers)
    CREATE TABLE IF NOT EXISTS emp007_peer_contracts (
      contract_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      destination_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      data_version TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      peer_availability TEXT NOT NULL,
      quality_status TEXT NOT NULL,
      contract_json TEXT NOT NULL
    );

    -- Settings & Governance State
    CREATE TABLE IF NOT EXISTS emp007_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const now = new Date().toISOString();

  // Seed default active Model Version
  db.prepare(
    `INSERT OR IGNORE INTO emp007_model_versions
     (version_id, config_hash, change_reason, approval_status, is_active, created_by, approved_by, created_at, updated_at)
     VALUES (?, ?, ?, 'APPROVED', 1, 'SYSTEM_BOOTSTRAP', 'INDEPENDENT_BASELINE', ?, ?)`
  ).run(
    EMP007_MODEL_VERSION,
    canonicalJsonHash({ model: EMP007_MODEL_VERSION, schema: EMP007_SCHEMA_VERSION, symbol: 'XAUUSD' }),
    'Initial deterministic V3.0 execution engineering suite across 30 engines (6 units)',
    now,
    now
  );

  // Seed initial Demonstration Instrument Specification (explicitly labeled)
  const demoSpec: InstrumentSpecification = {
    specId: 'SPEC-XAUUSD-DEMO-V1',
    symbol: 'XAUUSD',
    contractSize: 100,
    tickSize: 0.01,
    tickValue: 1.0,
    decimalPrecision: 2,
    quoteCurrency: 'USD',
    accountCurrency: 'USD',
    commissionModel: { type: 'PER_LOT_ROUND_TURN', rateUsd: 7.0 },
    swapModel: { longPerLotNightUsd: -6.5, shortPerLotNightUsd: 1.8, tripleSwapDay: 'WEDNESDAY' },
    spreadModel: {
      mode: 'DYNAMIC_BY_SESSION',
      baselineSpreadPrice: 0.22,
      londonNySpreadPrice: 0.18,
      asianSpreadPrice: 0.34,
      rolloverSpreadPrice: 0.65,
    },
    tradingSessions: [
      { name: 'ASIAN', startUtcHour: 0, endUtcHour: 7, liquidityProfile: 'LOW' },
      { name: 'LONDON', startUtcHour: 7, endUtcHour: 13, liquidityProfile: 'HIGH' },
      { name: 'OVERLAP', startUtcHour: 13, endUtcHour: 16, liquidityProfile: 'HIGH' },
      { name: 'NEW_YORK', startUtcHour: 16, endUtcHour: 21, liquidityProfile: 'NORMAL' },
      { name: 'ROLLOVER', startUtcHour: 21, endUtcHour: 24, liquidityProfile: 'LOW' },
    ],
    brokerTimezone: 'UTC',
    priceFeed: 'DEMONSTRATION DATA – CONFIGURED REFERENCE SPEC',
    effectiveDate: '2026-01-01T00:00:00.000Z',
    status: 'CONFIGURED',
    missingFields: [],
    createdAt: now,
  };

  db.prepare(
    `INSERT OR IGNORE INTO emp007_instrument_specs (
      spec_id, symbol, contract_size, tick_size, tick_value, decimal_precision,
      quote_currency, account_currency, broker_timezone, price_feed, effective_date,
      status, spec_json, created_by, created_at
    ) VALUES (?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIGURED', ?, 'SYSTEM_BOOTSTRAP', ?)`
  ).run(
    demoSpec.specId,
    demoSpec.contractSize,
    demoSpec.tickSize,
    demoSpec.tickValue,
    demoSpec.decimalPrecision,
    demoSpec.quoteCurrency,
    demoSpec.accountCurrency,
    demoSpec.brokerTimezone,
    demoSpec.priceFeed,
    demoSpec.effectiveDate,
    JSON.stringify(demoSpec),
    now
  );

  // Seed default EMP-007 governance settings
  const defaultSettings: Record<string, unknown> = {
    emp007_default_cost_basis: 'EMBEDDED_IN_BID_ASK',
    emp007_max_hold_bars: 32,
    emp007_ambiguity_policy: 'CONSERVATIVE_SL_FIRST',
    emp007_oos_ratio: 0.25,
    emp007_embargo_bars: 4,
    emp007_news_source_mode: process.env.EMP008_NEWS_API_URL ? 'CONFIGURED' : 'NOT CONFIGURED',
    emp007_gemini_explanations_enabled: true,
  };
  const insSet = db.prepare(
    `INSERT OR IGNORE INTO emp007_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'SYSTEM_BOOTSTRAP', ?)`
  );
  for (const [k, v] of Object.entries(defaultSettings)) {
    insSet.run(k, JSON.stringify(v), now);
  }

  // Seed 40 Executable Test Cases (T01..T40) in Registry 11
  const initialTests: Array<[string, string, string, string, string]> = [
    ['T01', 'Entry Intelligence', 'Verify E01 Entry Condition rule filtering & causal alignment', 'DS-EMP007-DEMO-M15', 'Valid candidates with zero look-ahead'],
    ['T02', 'Entry Intelligence', 'Verify E02 Entry Location premium/discount & distance-to-level metrics', 'DS-EMP007-DEMO-M15', 'Exact location scores & band check'],
    ['T03', 'Entry Intelligence', 'Verify E03 Entry Timing immediacy vs pullback vs confirmation', 'DS-EMP007-DEMO-M15', 'Causal timing delay applied'],
    ['T04', 'Entry Intelligence', 'Verify E04 Entry Confirmation multi-factor score & threshold rejection', 'DS-EMP007-DEMO-M15', 'Rejects sub-threshold setups'],
    ['T05', 'Entry Intelligence', 'Verify E05 Entry Quality ranks high vs low quality cohorts cleanly', 'DS-EMP007-DEMO-M15', 'Deterministic 0..100 score'],
    ['T06', 'Entry Intelligence', 'Verify E06 Multi-Timeframe Entry enforces closed H4/H1 bars only', 'DS-EMP007-DEMO-M15 + H1/H4', 'No unclosed HTF look-ahead'],
    ['T07', 'Entry Intelligence', 'Verify E07 Structure Entry detects swing BOS/CHoCH shift entries', 'DS-EMP007-DEMO-M15', 'Exact structural pivot tags'],
    ['T08', 'Entry Intelligence', 'Verify E08 Price Action Entry detects rejection wick & engulfing', 'DS-EMP007-DEMO-M15', 'Wick & body ratios verified'],
    ['T09', 'Entry Intelligence', 'Verify E09 Liquidity Entry detects sweep + reclaim patterns', 'DS-EMP007-DEMO-M15', 'Liquidity sweep reclaimed'],
    ['T10', 'Entry Intelligence', 'Verify E10 Zone-Based Entry verifies supply/demand touch fill', 'DS-EMP007-DEMO-M15', 'Zone touch and rejection validated'],
    ['T11', 'Entry Intelligence', 'Verify E11 Volatility-Adaptive Entry gates dead & shock volatility', 'DS-EMP007-DEMO-M15', 'ATR compression/shock respected'],
    ['T12', 'Stop Engineering', 'Verify E12 Fixed Stop enforces R0 = d*(Entry-Stop) > 0 for LONG/SHORT', 'Manual + synthetic setups', 'Invalid stop side rejected'],
    ['T13', 'Stop Engineering', 'Verify E13 Structural Stop places stops beyond swing + buffer', 'DS-EMP007-DEMO-M15', 'Structural invalidation enforced'],
    ['T14', 'Stop Engineering', 'Verify E14 Volatility Stop uses k*ATR(14) without NaN warmup leak', 'DS-EMP007-DEMO-M15', 'ATR stops finite & directional'],
    ['T15', 'Target Engineering', 'Verify E15 Target Optimization computes G0 = d*(Target-Entry) & RR=G0/R0', 'Manual + synthetic setups', 'Negative/zero G0 rejected'],
    ['T16', 'Trade Management', 'Verify E16 Partial Exit scales fraction at target R & tracks remaining lots', '32-bar runner fixture', 'Exact remaining lots & realized partials'],
    ['T17', 'Trade Management', 'Verify E17 Trailing Stop monotonically protects profit without widening risk', 'Trending candle sequence', 'SL never moves adversely'],
    ['T18', 'Trade Management', 'Verify E18 Break-Even computes Price BE, Commission BE, and Net BE', 'ECN $7/lot round-turn', 'Net BE > Commission BE > Price BE'],
    ['T19', 'Trade Management', 'Verify E19 Trade Management prioritizes rules cleanly in single bar', 'Multi-rule trigger bar', 'Deterministic state priority'],
    ['T20', 'Trade Management', 'Verify E20 Time-Based Exit closes stagnant trades at maxHoldBars', 'Flat sideways sequence', 'Closed cleanly at bar N'],
    ['T21', 'Trade Management', 'Verify E21 Session Exit enforces pre-rollover exit protection', 'Session rollover bars', 'Closed prior to rollover spike'],
    ['T22', 'Trade Management', 'Verify E22 News-Aware Exit uses authorized EMP-008 interface / honest limitation', 'News event probe', 'Returns UNAVAILABLE when unconfigured'],
    ['T23', 'Execution Simulation', 'Verify E23 Bid/Ask & Spread: LONG Entry=Ask/Exit=Bid, SHORT Entry=Bid/Exit=Ask', 'Quote fixture', 'Exact Ask/Bid execution prices'],
    ['T24', 'Execution Simulation', 'Verify E24 Slippage & Latency penalizes execution price adversely', 'Latency=1, Slippage=0.15', 'Fills reflect delayed adverse slippage'],
    ['T25', 'Execution Simulation', 'Verify E25 Fill & State Machine emits valid 11-state transitions', 'Limit + Market scenarios', 'State lifecycle consistent'],
    ['T26', 'Ledger & Accounting', 'Verify Financial Ledger separates costs & blocks double counting', 'Both costBasis modes', 'EMBEDDED omits double spread charge'],
    ['T27', 'Measurement & Stats', 'Verify E26 Price, Executable Bid/Ask, and Money MAE/MFE computation', 'MFE/MAE excursion fixture', 'All 3 MAE/MFE variants match'],
    ['T28', 'Measurement & Stats', 'Verify E27 Statistical Performance handles finite PF & zero denominators', 'Win-only, Loss-only, Normal', 'Zero NaN / clean PF status'],
    ['T29', 'Robustness & Research', 'Verify E28/E29 Walk-Forward, Perturbation & Overfitting detection', 'DS-EMP007-DEMO-M15', 'Walk-forward folds & stability computed'],
    ['T30', 'Reproducibility', 'Verify E30 Reproducibility yields identical SHA-256 across double run', 'Identical config + seed', 'Exact hash match'],
    ['T31', 'Edge Case Execution', 'Gap Handling: Gap past stop fills at next executable open, not original SL', 'Bearish gap past SL', 'Fill price = bar open + slippage'],
    ['T32', 'Edge Case Execution', 'Partial Fill: Thin liquidity caps filledLots < initialLots cleanly', 'Thin rollover liquidity', 'state=PARTIALLY_FILLED / scaled pnl'],
    ['T33', 'Edge Case Execution', 'Intrabar Conflict: Both SL & TP inside OHLC marked AMBIGUOUS + conservative SL', 'Wide outside bar', 'intrabarAmbiguous=true, SL selected'],
    ['T34', 'Edge Case Execution', 'Stop Execution: Exact Stop-Loss price hit closes SHORT at Ask / LONG at Bid', 'Stop trigger bar', 'Exact Bid/Ask stop fill'],
    ['T35', 'Edge Case Execution', 'Target Execution: Take-Profit requires Ask/Bid clearing target spread', 'Spread-sensitive TP touch', 'Respects spread barrier'],
    ['T36', 'Data Validation', 'Missing Data: Non-contiguous missing bar intervals flagged in Quality Report', 'Missing M15 bar fixture', 'detectedGaps.length > 0'],
    ['T37', 'Data Validation', 'Duplicate Timestamp: Duplicate timestamps detected and dataset BLOCKED', 'Duplicate ts CSV', 'qualityStatus=BLOCKED'],
    ['T38', 'Security & Boundary', 'Risk Boundary: Live trading / capital / risk override attempts return 403', 'Prohibited authority probes', 'HTTP 403 ERR_EMP007_*'],
    ['T39', 'No Execution Guarantee', 'No Execution: Invalid setup triggers NO TRADE without forced order', 'Zero-signal flat dataset', '0 filled trades cleanly'],
    ['T40', 'Validation Isolation', 'Out-of-Sample Isolation: Optimization tuning never touches final OOS split', 'Chronological IS/Val/OOS', 'Untouched OOS timestamp > Val end'],
  ];

  const insTest = db.prepare(
    `INSERT OR IGNORE INTO emp007_validation_evidence
     (test_id, category, objective, input_dataset, expected_result, actual_result, evidence, execution_timestamp, software_version, status)
     VALUES (?, ?, ?, ?, ?, 'Pending execution', 'Awaiting test run', ?, ?, 'NOT RUN')`
  );
  for (const t of initialTests) {
    insTest.run(t[0], t[1], t[2], t[3], t[4], now, EMP007_MODEL_VERSION);
  }

  // Register EMP-007 inside core agents table cleanly if missing, without damaging EMP-001..006
  db.prepare(
    `INSERT OR IGNORE INTO agents (
      id, code, name_ar, name_en, role_title, tier, supervisor_id, status,
      last_task, last_report, task_count, error_rate, responsibilities_json, permissions_json, last_updated
    ) VALUES (
      'EMP-007', 'EMP-007', 'محلل تحسين الدخول والخروج وتنفيذ الصفقات', 'TITAN EXECUTION SUPREME',
      'ENTRY & EXIT OPTIMIZATION ANALYST', 'SPECIALIST', 'MGR-002', 'ACTIVE',
      'XAUUSD Execution, Entry/Exit & MAE/MFE Research', 'EMP-007 V3.0 Initialized', 0, 0,
      ?, ?, ?
    )`
  ).run(
    JSON.stringify([
      'Entry Intelligence (11 Engines)',
      'Stop & Target Engineering (4 Engines)',
      'Trade Management & Exit Optimization (7 Engines)',
      'Bid/Ask, Slippage & 11-State Fill Simulation (3 Engines)',
      'MAE/MFE, Financial Ledger & Statistical Validation (5 Engines)',
    ]),
    JSON.stringify(['READ_MARKET_DATA', 'RESEARCH_ENTRY_EXIT', 'SIMULATE_EXECUTION', 'NO_LIVE_TRADING']),
    now
  );

  emp007Initialized = true;
}

export function appendEmp007AuditLog(
  actorId: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string | null,
  details: Record<string, unknown>
): string {
  ensureEmp007Database();
  const prevRow = db.prepare(`SELECT record_hash FROM emp007_audit_logs ORDER BY seq_id DESC LIMIT 1`).get() as
    | { record_hash: string }
    | undefined;
  const prevHash = prevRow?.record_hash || 'GENESIS_EMP007_TITAN_EXECUTION_SUPREME_V3';
  const createdAt = new Date().toISOString();
  const auditId = `AUD7-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const detailsJson = JSON.stringify(details);
  const recordHash = sha256Hex(`${prevHash}|${auditId}|${actorId}|${actorRole}|${action}|${targetType}|${targetId ?? ''}|${detailsJson}|${createdAt}`);
  db.prepare(
    `INSERT INTO emp007_audit_logs (audit_id, actor_id, actor_role, action, target_type, target_id, details_json, prev_hash, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorId, actorRole, action, targetType, targetId, detailsJson, prevHash, recordHash, createdAt);
  return auditId;
}

export function verifyEmp007AuditChain(): { valid: boolean; totalEntries: number; brokenAtAuditId: string | null } {
  ensureEmp007Database();
  const rows = db.prepare(`SELECT * FROM emp007_audit_logs ORDER BY seq_id ASC`).all() as Array<{
    audit_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    target_type: string;
    target_id: string | null;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at: string;
  }>;
  let expectedPrev = 'GENESIS_EMP007_TITAN_EXECUTION_SUPREME_V3';
  for (const r of rows) {
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, totalEntries: rows.length, brokenAtAuditId: r.audit_id };
    }
    const recomputed = sha256Hex(
      `${r.prev_hash}|${r.audit_id}|${r.actor_id}|${r.actor_role}|${r.action}|${r.target_type}|${r.target_id ?? ''}|${r.details_json}|${r.created_at}`
    );
    if (recomputed !== r.record_hash) {
      return { valid: false, totalEntries: rows.length, brokenAtAuditId: r.audit_id };
    }
    expectedPrev = r.record_hash;
  }
  return { valid: true, totalEntries: rows.length, brokenAtAuditId: null };
}

export function recordEmp007TestOutcome(record: Emp007TestExecutionRecord): void {
  ensureEmp007Database();
  db.prepare(
    `UPDATE emp007_validation_evidence
     SET actual_result = ?, evidence = ?, execution_timestamp = ?, software_version = ?, status = ?
     WHERE test_id = ?`
  ).run(
    record.actualResult,
    record.evidence,
    record.executionTimestamp,
    record.softwareVersion,
    record.status,
    record.testId
  );
}

export function getActiveEmp007ModelVersion(): string {
  ensureEmp007Database();
  const row = db
    .prepare(`SELECT version_id FROM emp007_model_versions WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1`)
    .get() as { version_id: string } | undefined;
  return row?.version_id || EMP007_MODEL_VERSION;
}
