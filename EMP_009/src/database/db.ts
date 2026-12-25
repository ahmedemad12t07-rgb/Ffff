/**
 * EMP-009 – TITAN GOLD MACROECONOMIC INTELLIGENCE (Version 3.0)
 * SQLite Persistence Layer – All 18 Official Collections + Immutability Triggers + Hash Chain
 * Strictly isolates DEMO benchmark data (is_demo = 1) and preserves OFFLINE_BUILD_MODE.
 */
import crypto from 'node:crypto';
import { appendAuditLog, db } from '../../../server/db.ts';
import { EMP009_IDENTITY } from '../core/types.ts';

export { db };

let emp009Initialized = false;

export function sha256Hex(payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

export function appendEmp009Audit(
  actorId: string,
  actorRole: string,
  action: string,
  targetCollection: string,
  targetId: string,
  details: Record<string, unknown> = {}
): { auditId: string; recordHash: string } {
  const now = new Date().toISOString();
  const prevRow = db
    .prepare(`SELECT record_hash FROM emp009_audit_evidence ORDER BY seq_id DESC LIMIT 1`)
    .get() as { record_hash: string } | undefined;
  const prevHash = prevRow?.record_hash || 'GENESIS_EMP009_V3';
  const auditId = `AUD009-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const recordHash = sha256Hex({
    prevHash,
    auditId,
    actorId,
    actorRole,
    action,
    targetCollection,
    targetId,
    details,
    createdAt: now,
  });

  db.prepare(
    `INSERT INTO emp009_audit_evidence
      (audit_id, actor_id, actor_role, action, target_collection, target_id, details_json, prev_hash, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorId, actorRole, action, targetCollection, targetId, JSON.stringify(details), prevHash, recordHash, now);

  try {
    appendAuditLog(actorId, actorRole, `EMP009_${action}`, targetCollection, targetId, details);
  } catch {
    // Institutional main audit table optional fallback
  }

  return { auditId, recordHash };
}

export function verifyEmp009AuditChain(): {
  valid: boolean;
  totalEntries: number;
  brokenAtSeqId: number | null;
} {
  const rows = db
    .prepare(`SELECT * FROM emp009_audit_evidence ORDER BY seq_id ASC`)
    .all() as Array<{
    seq_id: number;
    audit_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    target_collection: string;
    target_id: string;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at: string;
  }>;

  let expectedPrev = 'GENESIS_EMP009_V3';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, totalEntries: rows.length, brokenAtSeqId: row.seq_id };
    }
    const recomputed = sha256Hex({
      prevHash: row.prev_hash,
      auditId: row.audit_id,
      actorId: row.actor_id,
      actorRole: row.actor_role,
      action: row.action,
      targetCollection: row.target_collection,
      targetId: row.target_id,
      details: JSON.parse(row.details_json || '{}'),
      createdAt: row.created_at,
    });
    if (recomputed !== row.record_hash) {
      return { valid: false, totalEntries: rows.length, brokenAtSeqId: row.seq_id };
    }
    expectedPrev = row.record_hash;
  }
  return { valid: true, totalEntries: rows.length, brokenAtSeqId: null };
}

export function ensureEmp009Database(): void {
  if (emp009Initialized) return;

  db.exec(`
    -- 1. sources
    CREATE TABLE IF NOT EXISTS emp009_sources (
      source_id TEXT PRIMARY KEY,
      provider_name TEXT NOT NULL,
      adapter_category TEXT NOT NULL,
      endpoint_template TEXT NOT NULL,
      auth_mode TEXT NOT NULL,
      env_key_name TEXT,
      connection_status TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
      requires_credentials INTEGER NOT NULL DEFAULT 1,
      is_optional INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL DEFAULT '{}',
      notes TEXT NOT NULL DEFAULT '',
      last_retrieval_at TEXT,
      last_http_status INTEGER,
      last_outcome TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 2. source_retrieval_logs
    CREATE TABLE IF NOT EXISTS emp009_source_retrieval_logs (
      log_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      request_url_redacted TEXT NOT NULL,
      http_status INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      records_ingested INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 3. indicators
    CREATE TABLE IF NOT EXISTS emp009_indicators (
      indicator_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      engine_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      category TEXT NOT NULL,
      frequency TEXT NOT NULL,
      unit TEXT NOT NULL,
      gold_polarity_hypothesis TEXT NOT NULL,
      lead_lag_role TEXT NOT NULL DEFAULT 'COINCIDENT',
      created_at TEXT NOT NULL
    );

    -- 4. macro_observations (immutable historical first-print record)
    CREATE TABLE IF NOT EXISTS emp009_macro_observations (
      data_id TEXT PRIMARY KEY,
      indicator_id TEXT NOT NULL,
      original_release_value REAL NOT NULL,
      revised_values_json TEXT NOT NULL DEFAULT '[]',
      release_timestamp TEXT NOT NULL,
      publication_timestamp TEXT NOT NULL,
      availability_timestamp TEXT NOT NULL,
      observation_period TEXT NOT NULL,
      data_vintage TEXT NOT NULL,
      retrieval_timestamp TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_version TEXT NOT NULL,
      revision_history_json TEXT NOT NULL DEFAULT '[]',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      data_frequency TEXT NOT NULL,
      unit TEXT NOT NULL,
      data_status TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      is_estimate INTEGER NOT NULL DEFAULT 0,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 5. data_vintages (immutable vintage snapshots)
    CREATE TABLE IF NOT EXISTS emp009_data_vintages (
      vintage_id TEXT PRIMARY KEY,
      data_id TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      vintage_date TEXT NOT NULL,
      revision_number INTEGER NOT NULL,
      value REAL NOT NULL,
      reason TEXT NOT NULL,
      source_version TEXT NOT NULL,
      snapshot_hash TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    -- 6. consensus_snapshots (pre-release consensus only)
    CREATE TABLE IF NOT EXISTS emp009_consensus_snapshots (
      consensus_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      consensus_provider TEXT NOT NULL,
      consensus_value REAL NOT NULL,
      consensus_high REAL,
      consensus_low REAL,
      consensus_std_dev REAL,
      contributor_count INTEGER,
      captured_at_iso TEXT NOT NULL,
      release_at_iso TEXT NOT NULL,
      revision_history_json TEXT NOT NULL DEFAULT '[]',
      consensus_confidence TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 7. economic_events
    CREATE TABLE IF NOT EXISTS emp009_economic_events (
      event_id TEXT PRIMARY KEY,
      indicator_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT 'US',
      importance TEXT NOT NULL,
      scheduled_release_at TEXT NOT NULL,
      actual_release_at TEXT,
      release_status TEXT NOT NULL,
      rescheduling_count INTEGER NOT NULL DEFAULT 0,
      actual_value REAL,
      source_id TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 8. surprise_results
    CREATE TABLE IF NOT EXISTS emp009_surprise_results (
      surprise_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      actual_value REAL NOT NULL,
      consensus_value REAL,
      surprise_raw REAL,
      z_score REAL,
      robust_z_score REAL,
      historical_percentile REAL,
      sample_size INTEGER NOT NULL,
      sample_sufficient INTEGER NOT NULL,
      consensus_quality TEXT NOT NULL,
      classification TEXT NOT NULL,
      contradictory_evidence_json TEXT NOT NULL DEFAULT '[]',
      data_vintage TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      reproducibility_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 9. regime_records
    CREATE TABLE IF NOT EXISTS emp009_regime_records (
      regime_id TEXT PRIMARY KEY,
      as_of_iso TEXT NOT NULL,
      model_version TEXT NOT NULL,
      regime_state TEXT NOT NULL,
      macro_regime_label TEXT NOT NULL,
      confidence REAL NOT NULL,
      standardized_features_json TEXT NOT NULL,
      weights_json TEXT NOT NULL,
      sensitivity_json TEXT NOT NULL,
      contradictions_json TEXT NOT NULL,
      transition_detected INTEGER NOT NULL DEFAULT 0,
      approval_status TEXT NOT NULL DEFAULT 'UNREVIEWED',
      reviewed_by TEXT,
      review_rationale TEXT,
      owner_id TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      reproducibility_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 10. scenario_records
    CREATE TABLE IF NOT EXISTS emp009_scenario_records (
      scenario_id TEXT PRIMARY KEY,
      scenario_type TEXT NOT NULL,
      title TEXT NOT NULL,
      trigger_text TEXT NOT NULL,
      supporting_evidence_json TEXT NOT NULL,
      contradictory_evidence_json TEXT NOT NULL,
      confirmations_json TEXT NOT NULL,
      invalidating_conditions_json TEXT NOT NULL,
      horizon TEXT NOT NULL,
      confidence REAL NOT NULL,
      uncertainty TEXT NOT NULL,
      transmission_explanation TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      model_version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 11. transmission_studies
    CREATE TABLE IF NOT EXISTS emp009_transmission_studies (
      study_id TEXT PRIMARY KEY,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      driver_indicator_id TEXT NOT NULL,
      method TEXT NOT NULL,
      window_minutes INTEGER NOT NULL,
      sample_size INTEGER NOT NULL,
      correlation_pearson REAL,
      beta_coefficient REAL,
      r_squared REAL,
      p_value REAL,
      structural_break_detected INTEGER NOT NULL DEFAULT 0,
      causal_chain_json TEXT NOT NULL,
      concurrent_events_json TEXT NOT NULL,
      alternative_explanations_json TEXT NOT NULL,
      caveats_json TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      reproducibility_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 12. research_experiments (preserving negative/rejected findings)
    CREATE TABLE IF NOT EXISTS emp009_research_experiments (
      experiment_id TEXT PRIMARY KEY,
      hypothesis TEXT NOT NULL,
      indicator_ids_json TEXT NOT NULL,
      oos_split_ratio REAL NOT NULL,
      n_trials_tested INTEGER NOT NULL,
      raw_p_value REAL NOT NULL,
      holm_bonferroni_threshold REAL NOT NULL,
      in_sample_r2 REAL NOT NULL,
      out_of_sample_r2 REAL NOT NULL,
      overfitting_risk TEXT NOT NULL,
      lookahead_violation INTEGER NOT NULL DEFAULT 0,
      outcome TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'UNREVIEWED',
      reviewed_by TEXT,
      owner_id TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      reproducibility_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 13. test_registry (45+ unified items)
    CREATE TABLE IF NOT EXISTS emp009_test_registry (
      test_id TEXT PRIMARY KEY,
      suite_group TEXT NOT NULL,
      name TEXT NOT NULL,
      objective TEXT NOT NULL,
      original_definition_status TEXT NOT NULL,
      status TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      last_run_at TEXT,
      last_evidence_hash TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 14. test_executions
    CREATE TABLE IF NOT EXISTS emp009_test_executions (
      execution_id TEXT PRIMARY KEY,
      test_id TEXT NOT NULL,
      result TEXT NOT NULL,
      assertions_passed INTEGER NOT NULL,
      assertions_total INTEGER NOT NULL,
      detail_json TEXT NOT NULL,
      evidence_hash TEXT NOT NULL,
      executed_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 15. audit_evidence (append-only hash chain)
    CREATE TABLE IF NOT EXISTS emp009_audit_evidence (
      seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT UNIQUE NOT NULL,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_collection TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 16. reports
    CREATE TABLE IF NOT EXISTS emp009_reports (
      report_id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      model_version TEXT NOT NULL,
      as_of_iso TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      report_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 17. integration_messages
    CREATE TABLE IF NOT EXISTS emp009_integration_messages (
      message_id TEXT PRIMARY KEY,
      peer_id TEXT NOT NULL,
      contract_version TEXT NOT NULL,
      direction TEXT NOT NULL,
      delivery_status TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 18. system_versions
    CREATE TABLE IF NOT EXISTS emp009_system_versions (
      version_id TEXT PRIMARY KEY,
      spec_version TEXT NOT NULL,
      engine_count INTEGER NOT NULL,
      parameters_json TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'PENDING_AUDIT',
      approved_by TEXT,
      owner_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Operational Monitoring & Acceptance Gates (internal governance tables)
    CREATE TABLE IF NOT EXISTS emp009_acceptance_gates (
      gate_id TEXT PRIMARY KEY,
      gate_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      evidence_summary TEXT NOT NULL,
      requires_independent_auditor INTEGER NOT NULL DEFAULT 0,
      approved_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp009_operational_logs (
      op_id TEXT PRIMARY KEY,
      level TEXT NOT NULL,
      component TEXT NOT NULL,
      message TEXT NOT NULL,
      tainted INTEGER NOT NULL DEFAULT 0,
      escalated_to_mgr001 INTEGER NOT NULL DEFAULT 0,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    -- Immutability Triggers (SQLite Enforcement on Historical Archives & Audit Chain)
    CREATE TRIGGER IF NOT EXISTS trg_emp009_obs_no_delete
      BEFORE DELETE ON emp009_macro_observations
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_OBSERVATION_DELETE_FORBIDDEN'); END;
    CREATE TRIGGER IF NOT EXISTS trg_emp009_obs_no_orig_overwrite
      BEFORE UPDATE OF original_release_value, release_timestamp, indicator_id, data_vintage ON emp009_macro_observations
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_FIRST_PRINT_OVERWRITE_FORBIDDEN'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp009_vintage_no_update
      BEFORE UPDATE ON emp009_data_vintages
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_VINTAGE_UPDATE_FORBIDDEN'); END;
    CREATE TRIGGER IF NOT EXISTS trg_emp009_vintage_no_delete
      BEFORE DELETE ON emp009_data_vintages
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_VINTAGE_DELETE_FORBIDDEN'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp009_consensus_no_update
      BEFORE UPDATE ON emp009_consensus_snapshots
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_CONSENSUS_UPDATE_FORBIDDEN'); END;
    CREATE TRIGGER IF NOT EXISTS trg_emp009_consensus_no_delete
      BEFORE DELETE ON emp009_consensus_snapshots
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_CONSENSUS_DELETE_FORBIDDEN'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp009_audit_no_update
      BEFORE UPDATE ON emp009_audit_evidence
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT_UPDATE_FORBIDDEN'); END;
    CREATE TRIGGER IF NOT EXISTS trg_emp009_audit_no_delete
      BEFORE DELETE ON emp009_audit_evidence
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT_DELETE_FORBIDDEN'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp009_report_no_update
      BEFORE UPDATE ON emp009_reports
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_REPORT_UPDATE_FORBIDDEN'); END;
    CREATE TRIGGER IF NOT EXISTS trg_emp009_report_no_delete
      BEFORE DELETE ON emp009_reports
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_REPORT_DELETE_FORBIDDEN'); END;

    CREATE TRIGGER IF NOT EXISTS trg_emp009_testexec_no_update
      BEFORE UPDATE ON emp009_test_executions
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_TEST_EXECUTION_UPDATE_FORBIDDEN'); END;
    CREATE TRIGGER IF NOT EXISTS trg_emp009_testexec_no_delete
      BEFORE DELETE ON emp009_test_executions
      BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_TEST_EXECUTION_DELETE_FORBIDDEN'); END;
  `);

  // Non-destructive additive migration for existing DBs
  const sourceCols = db.prepare(`PRAGMA table_info(emp009_sources)`).all() as Array<{ name: string }>;
  if (!sourceCols.some((c) => c.name === 'is_optional')) {
    db.exec(`ALTER TABLE emp009_sources ADD COLUMN is_optional INTEGER NOT NULL DEFAULT 0;`);
  }

  seedEmp009BaselineData();
  emp009Initialized = true;
}

function seedEmp009BaselineData(): void {
  const now = new Date().toISOString();

  // Register EMP-009 honestly in institutional agents table if present
  try {
    db.prepare(
      `UPDATE agents
       SET name_ar = ?,
           name_en = ?,
           role_title = ?,
           creation_status = 'CREATED',
           implementation_status = 'IMPLEMENTED',
           last_updated = ?
       WHERE id = 'EMP-009'`
    ).run(
      'تايتان الاستخبارات الاقتصادية الكلية للذهب',
      EMP009_IDENTITY.officialName,
      EMP009_IDENTITY.role,
      now
    );
  } catch {
    // Ignore if institutional agents table isn't seeded in standalone unit test DB
  }

  // 1. Seed 12 Modular Source Adapters (10 baseline + 2 free official gold-reserve sources; SRC-WGC is OPTIONAL)
  const sources: Array<[string, string, string, string, string, string | null, number, number, string]> = [
    ['SRC-FRED', 'FRED / ALFRED (Federal Reserve Bank of St. Louis)', 'MACRO_VINTAGE_SERIES', 'https://api.stlouisfed.org/fred/series/observations', 'ENV_API_KEY', 'FRED_API_KEY', 1, 0, 'ALFRED vintage real-time dates supported via realtime_start/realtime_end'],
    ['SRC-FED', 'Federal Reserve Official Releases (FOMC / H.15)', 'CENTRAL_BANK_POLICY', 'https://www.federalreserve.gov/feeds/h15.xml', 'OFFICIAL_FEED', null, 0, 0, 'FOMC statements, dot plots, minutes, H.15 selected interest rates'],
    ['SRC-BEA', 'U.S. Bureau of Economic Analysis (BEA)', 'NATIONAL_ACCOUNTS_PCE', 'https://apps.bea.gov/api/data', 'ENV_API_KEY', 'BEA_API_KEY', 1, 0, 'GDP, PCE, Core PCE, Personal Income & Outlays official tables'],
    ['SRC-BLS', 'U.S. Bureau of Labor Statistics (BLS)', 'INFLATION_LABOR', 'https://api.bls.gov/publicAPI/v2/timeseries/data/', 'ENV_API_KEY', 'BLS_API_KEY', 1, 0, 'CPI, Core CPI, PPI, NFP, Unemployment Rate, Average Hourly Earnings'],
    ['SRC-TREASURY', 'U.S. Treasury Fiscal Data', 'RATES_FISCAL', 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates', 'PUBLIC_REST', null, 0, 0, 'Public REST Treasury yields, real yield curve rates, fiscal issuance'],
    ['SRC-CFTC', 'CFTC Commitments of Traders (COT)', 'POSITIONING', 'https://publicreporting.cftc.gov/resource/6dca-aqww.json', 'PUBLIC_REST', null, 0, 0, 'Legacy & Disaggregated Gold Futures Managed Money / Commercials (published Friday 15:30 ET)'],
    ['SRC-WGC', 'World Gold Council Published Data (OPTIONAL)', 'GOLD_STRUCTURAL_DEMAND', 'https://www.gold.org/goldhub/data', 'ADMIN_CONFIGURED', 'WGC_DATA_TOKEN', 0, 1, 'OPTIONAL source: quarterly WGC/Metals Focus estimates & supply/demand breakdowns. WGC_DATA_TOKEN is NOT mandatory; missing values remain explicitly MISSING.'],
    ['SRC-IMF-IFS', 'IMF International Financial Statistics / International Liquidity (Gold Reserves)', 'OFFICIAL_GOLD_HOLDINGS', 'https://api.imf.org/external/sdmx/2.1/data/IMF.STA,IL/USA+DEU+ITA+FRA+CHN+IND+POL+TUR+JPN+CHE+SGP.RGV_REVS.FTO.M?lastNObservations=3', 'PUBLIC_REST', null, 0, 0, 'Free official IMF IFS/IL SDMX 2.1 monthly gold holdings (RGV_REVS, unit FTO converted to metric tonnes). Not equivalent to WGC quarterly estimated demand.'],
    ['SRC-UST-GOLD', 'U.S. Treasury Status Report of Government Gold Reserve', 'OFFICIAL_GOLD_HOLDINGS', 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/gold_reserve?sort=-record_date&page%5Bsize%5D=50', 'PUBLIC_REST', null, 0, 0, 'Free official U.S. Treasury monthly gold reserve holdings by Mint/Fed facility (fine troy ounces converted to metric tonnes).'],
    ['SRC-ETF', 'Official Gold ETF Providers (SPDR Gold Shares — GLD)', 'INVESTMENT_FLOWS', 'https://api.spdrgoldshares.com/api/v1/data?product=gld&exchange=NYSE&lang=en', 'OFFICIAL_FEED', null, 0, 0, 'Official World Gold Trust Services LLC JSON API for SPDR Gold Shares (GLD) daily total tonnes, ounces, NAV & shares outstanding.'],
    ['SRC-GLOBAL-CB', 'Official Global Central Banks (ECB / BoE / BoJ / PBoC)', 'GLOBAL_MONETARY_POLICY', 'https://data-api.ecb.europa.eu/service/data/FM', 'PUBLIC_REST', null, 0, 0, 'Policy rate differentials, balance sheet liquidity, sovereign gold reserves'],
    ['SRC-MARKET', 'Licensed Cross-Asset Market Data Providers', 'CROSS_ASSET_QUOTES', 'https://api.twelvedata.com/time_series', 'ENV_API_KEY', 'INSTITUTIONAL_API_KEY', 1, 0, 'XAUUSD, DXY, US10Y, S&P 500, WTI Oil, XAGUSD, VIX (licensed feed gated by OFFLINE_BUILD_MODE)'],
  ];

  const insSource = db.prepare(
    `INSERT OR IGNORE INTO emp009_sources
     (source_id, provider_name, adapter_category, endpoint_template, auth_mode, env_key_name, connection_status, requires_credentials, is_optional, enabled, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'NOT_CONNECTED', ?, ?, 1, ?, ?, ?)`
  );
  for (const s of sources) {
    insSource.run(s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], now, now);
  }

  // Non-destructively ensure existing SRC-WGC row is marked OPTIONAL (no mandatory WGC_DATA_TOKEN)
  db.prepare(
    `UPDATE emp009_sources
     SET provider_name = 'World Gold Council Published Data (OPTIONAL)',
         requires_credentials = 0,
         is_optional = 1,
         notes = 'OPTIONAL source: quarterly WGC/Metals Focus estimates & supply/demand breakdowns. WGC_DATA_TOKEN is NOT mandatory; missing values remain explicitly MISSING.',
         updated_at = ?
     WHERE source_id = 'SRC-WGC' AND (requires_credentials != 0 OR is_optional != 1)`
  ).run(now);

  // Non-destructively migrate retired SRC-ETF legacy CSV URL (which now 301-redirects to barlist PDF) to official SPDR JSON API
  db.prepare(
    `UPDATE emp009_sources
     SET provider_name = 'Official Gold ETF Providers (SPDR Gold Shares — GLD)',
         endpoint_template = 'https://api.spdrgoldshares.com/api/v1/data?product=gld&exchange=NYSE&lang=en',
         notes = 'Official World Gold Trust Services LLC JSON API for SPDR Gold Shares (GLD) daily total tonnes, ounces, NAV & shares outstanding.',
         updated_at = ?
     WHERE source_id = 'SRC-ETF'
       AND endpoint_template = 'https://www.spdrgoldshares.com/assets/dynamic/GLD/GLD_US_archive_EN.csv'`
  ).run(now);

  // 2. Seed Core Macroeconomic Indicators (Mapped across Engines 001..015)
  const indicators: Array<[string, string, string, string, string, string, string, string, string]> = [
    ['FED_FUNDS_UPPER', 'Federal Funds Target Rate (Upper)', 'ENGINE-001', 'SRC-FED', 'MONETARY_POLICY', 'MONTHLY', '%', 'INVERSE_RATE_PRESSURE', 'COINCIDENT'],
    ['US10Y_NOMINAL', 'US 10-Year Treasury Nominal Yield', 'ENGINE-002', 'SRC-TREASURY', 'INTEREST_RATES', 'DAILY', '%', 'INVERSE_OPPORTUNITY_COST', 'COINCIDENT'],
    ['US2Y_NOMINAL', 'US 2-Year Treasury Nominal Yield', 'ENGINE-002', 'SRC-TREASURY', 'INTEREST_RATES', 'DAILY', '%', 'INVERSE_POLICY_SENSITIVE', 'LEADING'],
    ['TIPS_10Y_REAL', 'US 10-Year TIPS Real Yield (Observed)', 'ENGINE-003', 'SRC-FRED', 'REAL_YIELDS', 'DAILY', '%', 'STRONG_INVERSE_GOLD', 'COINCIDENT'],
    ['BEI_10Y_INF_EXP', 'US 10-Year Breakeven Inflation', 'ENGINE-003', 'SRC-FRED', 'INFLATION_EXPECTATIONS', 'DAILY', '%', 'POSITIVE_HEDGE', 'LEADING'],
    ['DXY_INDEX', 'US Dollar Index (DXY)', 'ENGINE-004', 'SRC-MARKET', 'US_DOLLAR', 'DAILY', 'INDEX', 'STRONG_INVERSE_GOLD', 'COINCIDENT'],
    ['CPI_YOY', 'US Consumer Price Index YoY', 'ENGINE-005', 'SRC-BLS', 'INFLATION', 'MONTHLY', '%', 'MIXED_POLICY_VS_HEDGE', 'LAGGING'],
    ['CORE_PCE_YOY', 'US Core PCE Price Index YoY', 'ENGINE-005', 'SRC-BEA', 'INFLATION', 'MONTHLY', '%', 'MIXED_FED_REACTION', 'LAGGING'],
    ['NFP_CHANGE', 'US Nonfarm Payrolls Monthly Change', 'ENGINE-006', 'SRC-BLS', 'EMPLOYMENT', 'MONTHLY', 'K_JOBS', 'INVERSE_VIA_FED_USD', 'COINCIDENT'],
    ['UNEMP_RATE', 'US Unemployment Rate (U-3)', 'ENGINE-006', 'SRC-BLS', 'EMPLOYMENT', 'MONTHLY', '%', 'SUPPORTIVE_ON_RISING_SLACK', 'LAGGING'],
    ['INITIAL_CLAIMS', 'US Initial Jobless Claims', 'ENGINE-006', 'SRC-FRED', 'EMPLOYMENT', 'WEEKLY', 'K_CLAIMS', 'SUPPORTIVE_ON_DETERIORATION', 'LEADING'],
    ['GDP_QOQ_SAAR', 'US Real GDP QoQ SAAR', 'ENGINE-007', 'SRC-BEA', 'GROWTH', 'QUARTERLY', '%', 'INVERSE_RISK_ON', 'LAGGING'],
    ['ISM_MFG_PMI', 'ISM Manufacturing PMI', 'ENGINE-007', 'SRC-FRED', 'GROWTH', 'MONTHLY', 'INDEX', 'SUPPORTIVE_BELOW_50', 'LEADING'],
    ['NFCI_STRESS', 'Chicago Fed Financial Conditions Index', 'ENGINE-008', 'SRC-FRED', 'FINANCIAL_CONDITIONS', 'WEEKLY', 'Z_INDEX', 'SUPPORTIVE_ON_STRESS', 'COINCIDENT'],
    ['CB_GOLD_NET_TONS', 'WGC/Metals Focus Quarterly Central Bank Net Purchases (Optional)', 'ENGINE-009', 'SRC-WGC', 'WGC_QUARTERLY_ESTIMATE', 'QUARTERLY', 'TONNES', 'STRUCTURAL_SUPPORTIVE', 'LAGGING'],
    ['IMF_GOLD_NET_CHANGE_PANEL_TONNES', 'IMF IFS Reported Gold Holdings MoM Delta (11-CB Panel)', 'ENGINE-009', 'SRC-IMF-IFS', 'REPORTED_HOLDINGS_DELTA', 'MONTHLY', 'TONNES', 'OFFICIAL_REPORTED_FLOW', 'LAGGING'],
    ['UST_GOLD_HOLDINGS_TONNES', 'U.S. Treasury Official Reported Gold Holdings', 'ENGINE-009', 'SRC-UST-GOLD', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_USA', 'IMF IFS Official Gold Holdings — USA', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_DEU', 'IMF IFS Official Gold Holdings — Germany', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_ITA', 'IMF IFS Official Gold Holdings — Italy', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_FRA', 'IMF IFS Official Gold Holdings — France', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_CHN', 'IMF IFS Official Gold Holdings — China', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_IND', 'IMF IFS Official Gold Holdings — India', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_POL', 'IMF IFS Official Gold Holdings — Poland', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_TUR', 'IMF IFS Official Gold Holdings — Turkey', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_JPN', 'IMF IFS Official Gold Holdings — Japan', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_CHE', 'IMF IFS Official Gold Holdings — Switzerland', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['IMF_GOLD_HOLDINGS_SGP', 'IMF IFS Official Gold Holdings — Singapore', 'ENGINE-009', 'SRC-IMF-IFS', 'OFFICIAL_GOLD_HOLDINGS', 'MONTHLY', 'TONNES', 'OFFICIAL_RESERVE_STOCK', 'LAGGING'],
    ['ETF_GOLD_HOLDINGS', 'Global Gold ETF Holdings (GLD/IAU Proxy)', 'ENGINE-010', 'SRC-ETF', 'INVESTMENT_FLOWS', 'DAILY', 'TONNES', 'FLOW_SUPPORTIVE', 'COINCIDENT'],
    ['COT_MM_NET_POS', 'CFTC Managed Money Gold Net Contracts', 'ENGINE-011', 'SRC-CFTC', 'POSITIONING', 'WEEKLY', 'CONTRACTS', 'CROWDING_REGIME_CONTEXT', 'LAGGING'],
    ['WGC_TOTAL_SUPPLY', 'WGC Total Gold Supply (Optional)', 'ENGINE-012', 'SRC-WGC', 'SUPPLY_DEMAND', 'QUARTERLY', 'TONNES', 'STRUCTURAL_BALANCE', 'QUARTERLY'],
    ['ECB_DFR_RATE', 'ECB Deposit Facility Rate', 'ENGINE-013', 'SRC-GLOBAL-CB', 'GLOBAL_CB', 'MONTHLY', '%', 'RATE_DIFFERENTIAL_USD', 'COINCIDENT'],
    ['GPR_GEOPOLITICAL', 'Geopolitical Risk Transmission Index', 'ENGINE-014', 'SRC-FED', 'GEOPOLITICS', 'DAILY', 'INDEX', 'CONDITIONAL_NOT_AUTO_BULLISH', 'LEADING'],
    ['VIX_VOLATILITY', 'CBOE VIX Equity Volatility Index', 'ENGINE-015', 'SRC-MARKET', 'CROSS_ASSET', 'DAILY', 'INDEX', 'REGIME_SAFE_HAVEN_VS_LIQUIDITY', 'COINCIDENT'],
    ['XAUUSD_SPOT', 'Spot Gold Price (XAUUSD)', 'ENGINE-015', 'SRC-MARKET', 'CROSS_ASSET', 'DAILY', 'USD/OZ', 'TARGET_INSTRUMENT', 'COINCIDENT'],
  ];

  const insInd = db.prepare(
    `INSERT OR IGNORE INTO emp009_indicators
     (indicator_id, name, engine_id, source_id, category, frequency, unit, gold_polarity_hypothesis, lead_lag_role, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const ind of indicators) {
    insInd.run(ind[0], ind[1], ind[2], ind[3], ind[4], ind[5], ind[6], ind[7], ind[8], now);
  }

  // 3. Seed Isolated DEMO Benchmark Dataset (explicitly is_demo = 1, data_status = 'DEMO')
  const existingObsCount = (db.prepare(`SELECT COUNT(*) as c FROM emp009_macro_observations`).get() as { c: number }).c;
  if (existingObsCount === 0) {
    const demoSeries: Array<{
      id: string;
      ind: string;
      src: string;
      val: number;
      rel: string;
      pub: string;
      avail: string;
      period: string;
      vintage: string;
      freq: string;
      unit: string;
      isEst?: boolean;
      rev?: Array<{ revisionNumber: number; revisedValue: number; revisionTimestamp: string; vintageDate: string; reason: string; sourceVersion: string }>;
    }> = [
      { id: 'OBS-DEMO-FED-01', ind: 'FED_FUNDS_UPPER', src: 'SRC-FED', val: 4.5, rel: '2026-01-28T19:00:00Z', pub: '2026-01-28T19:00:00Z', avail: '2026-01-28T19:01:00Z', period: '2026-01', vintage: '2026-01-28', freq: 'MONTHLY', unit: '%' },
      { id: 'OBS-DEMO-FED-02', ind: 'FED_FUNDS_UPPER', src: 'SRC-FED', val: 4.25, rel: '2026-03-18T18:00:00Z', pub: '2026-03-18T18:00:00Z', avail: '2026-03-18T18:01:00Z', period: '2026-03', vintage: '2026-03-18', freq: 'MONTHLY', unit: '%' },
      { id: 'OBS-DEMO-US10Y-01', ind: 'US10Y_NOMINAL', src: 'SRC-TREASURY', val: 4.38, rel: '2026-02-14T20:30:00Z', pub: '2026-02-14T20:30:00Z', avail: '2026-02-14T20:35:00Z', period: '2026-02-14', vintage: '2026-02-14', freq: 'DAILY', unit: '%' },
      { id: 'OBS-DEMO-US10Y-02', ind: 'US10Y_NOMINAL', src: 'SRC-TREASURY', val: 4.12, rel: '2026-03-25T20:30:00Z', pub: '2026-03-25T20:30:00Z', avail: '2026-03-25T20:35:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: '%' },
      { id: 'OBS-DEMO-US2Y-01', ind: 'US2Y_NOMINAL', src: 'SRC-TREASURY', val: 3.94, rel: '2026-03-25T20:30:00Z', pub: '2026-03-25T20:30:00Z', avail: '2026-03-25T20:35:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: '%' },
      { id: 'OBS-DEMO-TIPS-01', ind: 'TIPS_10Y_REAL', src: 'SRC-FRED', val: 1.98, rel: '2026-02-14T21:00:00Z', pub: '2026-02-14T21:00:00Z', avail: '2026-02-14T21:05:00Z', period: '2026-02-14', vintage: '2026-02-14', freq: 'DAILY', unit: '%' },
      { id: 'OBS-DEMO-TIPS-02', ind: 'TIPS_10Y_REAL', src: 'SRC-FRED', val: 1.72, rel: '2026-03-25T21:00:00Z', pub: '2026-03-25T21:00:00Z', avail: '2026-03-25T21:05:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: '%' },
      { id: 'OBS-DEMO-BEI-01', ind: 'BEI_10Y_INF_EXP', src: 'SRC-FRED', val: 2.40, rel: '2026-03-25T21:00:00Z', pub: '2026-03-25T21:00:00Z', avail: '2026-03-25T21:05:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: '%' },
      { id: 'OBS-DEMO-DXY-01', ind: 'DXY_INDEX', src: 'SRC-MARKET', val: 105.4, rel: '2026-02-14T21:00:00Z', pub: '2026-02-14T21:00:00Z', avail: '2026-02-14T21:02:00Z', period: '2026-02-14', vintage: '2026-02-14', freq: 'DAILY', unit: 'INDEX' },
      { id: 'OBS-DEMO-DXY-02', ind: 'DXY_INDEX', src: 'SRC-MARKET', val: 103.1, rel: '2026-03-25T21:00:00Z', pub: '2026-03-25T21:00:00Z', avail: '2026-03-25T21:02:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: 'INDEX' },
      { id: 'OBS-DEMO-CPI-01', ind: 'CPI_YOY', src: 'SRC-BLS', val: 2.9, rel: '2026-02-12T13:30:00Z', pub: '2026-02-12T13:30:00Z', avail: '2026-02-12T13:31:00Z', period: '2026-01', vintage: '2026-02-12', freq: 'MONTHLY', unit: '%', rev: [{ revisionNumber: 1, revisedValue: 3.0, revisionTimestamp: '2026-03-11T12:30:00Z', vintageDate: '2026-03-11', reason: 'Seasonal factor adjustment (DEMO benchmark)', sourceVersion: 'BLS-v2' }] },
      { id: 'OBS-DEMO-CPI-02', ind: 'CPI_YOY', src: 'SRC-BLS', val: 2.8, rel: '2026-03-11T12:30:00Z', pub: '2026-03-11T12:30:00Z', avail: '2026-03-11T12:31:00Z', period: '2026-02', vintage: '2026-03-11', freq: 'MONTHLY', unit: '%' },
      { id: 'OBS-DEMO-PCE-01', ind: 'CORE_PCE_YOY', src: 'SRC-BEA', val: 2.65, rel: '2026-03-27T12:30:00Z', pub: '2026-03-27T12:30:00Z', avail: '2026-03-27T12:31:00Z', period: '2026-02', vintage: '2026-03-27', freq: 'MONTHLY', unit: '%' },
      { id: 'OBS-DEMO-NFP-01', ind: 'NFP_CHANGE', src: 'SRC-BLS', val: 185, rel: '2026-02-06T13:30:00Z', pub: '2026-02-06T13:30:00Z', avail: '2026-02-06T13:31:00Z', period: '2026-01', vintage: '2026-02-06', freq: 'MONTHLY', unit: 'K_JOBS', rev: [{ revisionNumber: 1, revisedValue: 162, revisionTimestamp: '2026-03-06T13:30:00Z', vintageDate: '2026-03-06', reason: 'First monthly payroll benchmark revision (DEMO)', sourceVersion: 'BLS-v2' }] },
      { id: 'OBS-DEMO-NFP-02', ind: 'NFP_CHANGE', src: 'SRC-BLS', val: 128, rel: '2026-03-06T13:30:00Z', pub: '2026-03-06T13:30:00Z', avail: '2026-03-06T13:31:00Z', period: '2026-02', vintage: '2026-03-06', freq: 'MONTHLY', unit: 'K_JOBS' },
      { id: 'OBS-DEMO-UNEMP-01', ind: 'UNEMP_RATE', src: 'SRC-BLS', val: 4.3, rel: '2026-03-06T13:30:00Z', pub: '2026-03-06T13:30:00Z', avail: '2026-03-06T13:31:00Z', period: '2026-02', vintage: '2026-03-06', freq: 'MONTHLY', unit: '%' },
      { id: 'OBS-DEMO-CLAIMS-01', ind: 'INITIAL_CLAIMS', src: 'SRC-FRED', val: 238, rel: '2026-03-26T12:30:00Z', pub: '2026-03-26T12:30:00Z', avail: '2026-03-26T12:31:00Z', period: '2026-W12', vintage: '2026-03-26', freq: 'WEEKLY', unit: 'K_CLAIMS' },
      { id: 'OBS-DEMO-GDP-01', ind: 'GDP_QOQ_SAAR', src: 'SRC-BEA', val: 1.6, rel: '2026-03-26T12:30:00Z', pub: '2026-03-26T12:30:00Z', avail: '2026-03-26T12:31:00Z', period: '2025-Q4', vintage: '2026-03-26', freq: 'QUARTERLY', unit: '%' },
      { id: 'OBS-DEMO-ISM-01', ind: 'ISM_MFG_PMI', src: 'SRC-FRED', val: 48.7, rel: '2026-03-02T15:00:00Z', pub: '2026-03-02T15:00:00Z', avail: '2026-03-02T15:01:00Z', period: '2026-02', vintage: '2026-03-02', freq: 'MONTHLY', unit: 'INDEX' },
      { id: 'OBS-DEMO-NFCI-01', ind: 'NFCI_STRESS', src: 'SRC-FRED', val: -0.18, rel: '2026-03-25T13:30:00Z', pub: '2026-03-25T13:30:00Z', avail: '2026-03-25T13:35:00Z', period: '2026-W12', vintage: '2026-03-25', freq: 'WEEKLY', unit: 'Z_INDEX' },
      { id: 'OBS-DEMO-CBG-01', ind: 'CB_GOLD_NET_TONS', src: 'SRC-WGC', val: 284, rel: '2026-02-05T08:00:00Z', pub: '2026-02-05T08:00:00Z', avail: '2026-02-05T08:05:00Z', period: '2025-Q4', vintage: '2026-02-05', freq: 'QUARTERLY', unit: 'TONNES', isEst: false },
      { id: 'OBS-DEMO-ETF-01', ind: 'ETF_GOLD_HOLDINGS', src: 'SRC-ETF', val: 904.5, rel: '2026-03-25T21:30:00Z', pub: '2026-03-25T21:30:00Z', avail: '2026-03-25T21:35:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: 'TONNES' },
      { id: 'OBS-DEMO-COT-01', ind: 'COT_MM_NET_POS', src: 'SRC-CFTC', val: 194500, rel: '2026-03-17T00:00:00Z', pub: '2026-03-20T19:30:00Z', avail: '2026-03-20T19:31:00Z', period: '2026-03-17', vintage: '2026-03-20', freq: 'WEEKLY', unit: 'CONTRACTS' },
      { id: 'OBS-DEMO-WGC-SUP-01', ind: 'WGC_TOTAL_SUPPLY', src: 'SRC-WGC', val: 1245, rel: '2026-02-05T08:00:00Z', pub: '2026-02-05T08:00:00Z', avail: '2026-02-05T08:05:00Z', period: '2025-Q4', vintage: '2026-02-05', freq: 'QUARTERLY', unit: 'TONNES' },
      { id: 'OBS-DEMO-ECB-01', ind: 'ECB_DFR_RATE', src: 'SRC-GLOBAL-CB', val: 2.5, rel: '2026-03-05T13:15:00Z', pub: '2026-03-05T13:15:00Z', avail: '2026-03-05T13:16:00Z', period: '2026-03', vintage: '2026-03-05', freq: 'MONTHLY', unit: '%' },
      { id: 'OBS-DEMO-GPR-01', ind: 'GPR_GEOPOLITICAL', src: 'SRC-FED', val: 138.2, rel: '2026-03-25T16:00:00Z', pub: '2026-03-25T16:00:00Z', avail: '2026-03-25T16:05:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: 'INDEX' },
      { id: 'OBS-DEMO-VIX-01', ind: 'VIX_VOLATILITY', src: 'SRC-MARKET', val: 21.4, rel: '2026-03-25T21:00:00Z', pub: '2026-03-25T21:00:00Z', avail: '2026-03-25T21:02:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: 'INDEX' },
      { id: 'OBS-DEMO-XAU-01', ind: 'XAUUSD_SPOT', src: 'SRC-MARKET', val: 2890.5, rel: '2026-02-14T21:00:00Z', pub: '2026-02-14T21:00:00Z', avail: '2026-02-14T21:01:00Z', period: '2026-02-14', vintage: '2026-02-14', freq: 'DAILY', unit: 'USD/OZ' },
      { id: 'OBS-DEMO-XAU-02', ind: 'XAUUSD_SPOT', src: 'SRC-MARKET', val: 3018.4, rel: '2026-03-25T21:00:00Z', pub: '2026-03-25T21:00:00Z', avail: '2026-03-25T21:01:00Z', period: '2026-03-25', vintage: '2026-03-25', freq: 'DAILY', unit: 'USD/OZ' },
    ];

    const insObs = db.prepare(
      `INSERT INTO emp009_macro_observations
       (data_id, indicator_id, original_release_value, revised_values_json, release_timestamp, publication_timestamp, availability_timestamp,
        observation_period, data_vintage, retrieval_timestamp, source_id, source_version, revision_history_json, timezone,
        data_frequency, unit, data_status, is_demo, is_estimate, record_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DEMO-v1', ?, 'UTC', ?, ?, 'DEMO', 1, ?, ?, ?)`
    );
    const insVin = db.prepare(
      `INSERT INTO emp009_data_vintages
       (vintage_id, data_id, indicator_id, vintage_date, revision_number, value, reason, source_version, snapshot_hash, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    );

    for (const d of demoSeries) {
      const revs = d.rev || [];
      const recHash = sha256Hex({ id: d.id, ind: d.ind, val: d.val, vintage: d.vintage, isDemo: true });
      insObs.run(
        d.id,
        d.ind,
        d.val,
        JSON.stringify(revs),
        d.rel,
        d.pub,
        d.avail,
        d.period,
        d.vintage,
        now,
        d.src,
        JSON.stringify(revs),
        d.freq,
        d.unit,
        d.isEst ? 1 : 0,
        recHash,
        now
      );
      insVin.run(
        `VIN-${d.id}-0`,
        d.id,
        d.ind,
        d.vintage,
        0,
        d.val,
        'Initial release snapshot (DEMO benchmark)',
        'DEMO-v1',
        sha256Hex({ dataId: d.id, rev: 0, val: d.val }),
        now
      );
      for (const r of revs) {
        insVin.run(
          `VIN-${d.id}-${r.revisionNumber}`,
          d.id,
          d.ind,
          r.vintageDate,
          r.revisionNumber,
          r.revisedValue,
          r.reason,
          r.sourceVersion,
          sha256Hex({ dataId: d.id, rev: r.revisionNumber, val: r.revisedValue }),
          now
        );
      }
    }

    // Seed Economic Events + Pre-Release Consensus Snapshots (DEMO)
    const demoEvents: Array<[string, string, string, string, string, number, number, number, string]> = [
      ['EVT009-DEMO-NFP-202603', 'NFP_CHANGE', 'US Nonfarm Payrolls (Feb 2026)', 'CRITICAL', '2026-03-06T13:30:00Z', 128, 165, 18.5, 'SRC-BLS'],
      ['EVT009-DEMO-CPI-202603', 'CPI_YOY', 'US CPI YoY (Feb 2026)', 'CRITICAL', '2026-03-11T12:30:00Z', 2.8, 2.9, 0.12, 'SRC-BLS'],
      ['EVT009-DEMO-FOMC-202603', 'FED_FUNDS_UPPER', 'FOMC Rate Decision (Mar 2026)', 'CRITICAL', '2026-03-18T18:00:00Z', 4.25, 4.5, 0.15, 'SRC-FED'],
      ['EVT009-DEMO-GDP-2026Q1', 'GDP_QOQ_SAAR', 'US Real GDP Final (Q4 2025)', 'HIGH', '2026-03-26T12:30:00Z', 1.6, 1.9, 0.25, 'SRC-BEA'],
    ];
    const insEvt = db.prepare(
      `INSERT OR IGNORE INTO emp009_economic_events
       (event_id, indicator_id, event_name, country, importance, scheduled_release_at, actual_release_at, release_status, rescheduling_count, actual_value, source_id, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, 'US', ?, ?, ?, 'RELEASED', 0, ?, ?, 1, ?, ?)`
    );
    const insCon = db.prepare(
      `INSERT OR IGNORE INTO emp009_consensus_snapshots
       (consensus_id, event_id, indicator_id, consensus_provider, consensus_value, consensus_high, consensus_low, consensus_std_dev, contributor_count, captured_at_iso, release_at_iso, revision_history_json, consensus_confidence, is_demo, record_hash, created_at)
       VALUES (?, ?, ?, 'INSTITUTIONAL_BENCHMARK_CONSENSUS_DEMO', ?, ?, ?, ?, 24, ?, ?, '[]', 'HIGH', 1, ?, ?)`
    );

    for (const ev of demoEvents) {
      const capturedBefore = new Date(Date.parse(ev[4]) - 3600_000 * 6).toISOString();
      insEvt.run(ev[0], ev[1], ev[2], ev[3], ev[4], ev[4], ev[5], ev[8], now, now);
      insCon.run(
        `CON-${ev[0]}`,
        ev[0],
        ev[1],
        ev[6],
        ev[6] + ev[7],
        ev[6] - ev[7],
        ev[7],
        capturedBefore,
        ev[4],
        sha256Hex({ eventId: ev[0], consensus: ev[6], capturedBefore }),
        now
      );
    }
  }

  // 4. Seed System Version
  db.prepare(
    `INSERT OR IGNORE INTO emp009_system_versions
     (version_id, spec_version, engine_count, parameters_json, config_hash, approval_status, owner_id, created_at, updated_at)
     VALUES (?, ?, 20, ?, ?, 'PENDING_AUDIT', 'EMP-009', ?, ?)`
  ).run(
    EMP009_IDENTITY.modelVersion,
    EMP009_IDENTITY.specVersion,
    JSON.stringify({
      instrument: 'XAUUSD',
      exactEngineCount: 20,
      defaultWeights: {
        inflation: 0.16,
        growth: 0.15,
        employment: 0.15,
        realYield: 0.2,
        policyExpectations: 0.14,
        usd: 0.12,
        financialConditions: 0.08,
      },
    }),
    sha256Hex({ version: EMP009_IDENTITY.modelVersion, engineCount: 20 }),
    now,
    now
  );

  // 5. Seed Unified 45+ Test Registry (TEST-001..025 + EMP009-TEST-001..015 + REPAIR-001..005)
  const insTest = db.prepare(
    `INSERT OR IGNORE INTO emp009_test_registry
     (test_id, suite_group, name, objective, original_definition_status, status, expected_result, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (let i = 1; i <= 25; i++) {
    const id = `TEST-${String(i).padStart(3, '0')}`;
    insTest.run(
      id,
      'ORIGINAL_AUDIT',
      `Original Audit Specification Case ${id}`,
      'Retained audit test ID from prior institution matrix; original detailed definition not attached in imported workspace.',
      'UNAVAILABLE',
      'BLOCKED',
      'BLOCKED until original case definition is provided; zero fabricated PASS claims.',
      now,
      now
    );
  }

  for (let i = 1; i <= 15; i++) {
    const id = `EMP009-TEST-${String(i).padStart(3, '0')}`;
    insTest.run(
      id,
      'FOUNDATION_SPEC',
      `Foundation Verification Case ${id}`,
      'Retained foundation test ID from baseline checklist; original detailed definition unavailable in workspace.',
      'UNAVAILABLE',
      'BLOCKED',
      'BLOCKED until baseline specification case definition is attached; zero fabricated PASS claims.',
      now,
      now
    );
  }

  const repairTests: Array<[string, string, string, string]> = [
    ['REPAIR-001', 'Point-in-Time Reconstruction', 'Verify as-of world reconstruction hides future releases/revisions and COT publication lag is enforced.', 'Returns only records with availability_timestamp <= asOfIso without leakage'],
    ['REPAIR-002', 'Economic Surprise Normalization', 'Verify SURPRISE = ACTUAL - CONSENSUS, Z-score normalization, post-release rejection, and 5-class gold taxonomy.', 'Rejects post-event consensus and classifies surprise with sample check'],
    ['REPAIR-003', 'Quantitative Macro Regime', 'Verify 7-pillar standardized regime classification, model versioning, sensitivity output, and 5 official states.', 'Deterministic regime classification with sensitivity delta'],
    ['REPAIR-004', 'Event Attribution and Causal Controls', 'Verify full 11-step causal chain, structural break/correlation diagnostics, concurrent controls, and causation disclaimer.', 'Outputs causal chain + concurrent events + never claims correlation=causation'],
    ['REPAIR-005', 'Executable Evidence and Integration', 'Verify 20 engines exact count, HTTP 403 prohibited authority guards, PDF/JSON reports, and peer contracts.', '20 engines run, 403 blocks enforced, contracts & reports hash-verified'],
  ];

  for (const rt of repairTests) {
    insTest.run(rt[0], 'REPAIR_CORE', rt[1], rt[2], 'DEFINED', 'NOT_RUN', rt[3], now, now);
  }

  // 6. Seed 17 Acceptance Gates (Honest initial states; GATE 16 & 17 strictly non-self-certifying)
  const gates: Array<[string, number, string, string, string, number]> = [
    ['GATE-01', 1, 'Core Architecture & Identity Isolation', 'NOT_RUN', 'Requires build & module verification', 0],
    ['GATE-02', 2, 'Exact 20-Engine Registry Compliance', 'NOT_RUN', 'Requires runtime engine catalog count === 20', 0],
    ['GATE-03', 3, 'No Trade / Risk / Sizing Authority Enforcement', 'NOT_RUN', 'Requires HTTP 403 verification on prohibited routes', 0],
    ['GATE-04', 4, 'Point-in-Time Reconstruction & Anti-Lookahead', 'NOT_RUN', 'Requires REPAIR-001 execution evidence', 0],
    ['GATE-05', 5, 'Data Vintage & First-Print Immutability', 'NOT_RUN', 'Requires SQLite trigger & vintage audit verification', 0],
    ['GATE-06', 6, 'Pre-Release Consensus Governance', 'NOT_RUN', 'Requires REPAIR-002 consensus leakage block verification', 0],
    ['GATE-07', 7, '10 Modular Source Adapters & Offline Guard', 'NOT_RUN', 'All 10 adapters documented; external APIs NOT_CONNECTED in OFFLINE_BUILD_MODE', 0],
    ['GATE-08', 8, '18 Persistent Database Collections & Triggers', 'NOT_RUN', 'Requires schema & immutability verification', 0],
    ['GATE-09', 9, 'Quantitative Research & Multiple-Testing Discipline', 'NOT_RUN', 'Requires OOS + Holm-Bonferroni + negative finding storage check', 0],
    ['GATE-10', 10, 'Quantitative Macro Regime Governance (ENGINE-017)', 'NOT_RUN', 'Requires REPAIR-003 execution evidence', 0],
    ['GATE-11', 11, '11-Scenario Macro Completeness (ENGINE-018)', 'NOT_RUN', 'Requires verification of all 11 scenarios and 9 fields', 0],
    ['GATE-12', 12, 'Macro-to-Gold Attribution & Causal Controls (ENGINE-019)', 'NOT_RUN', 'Requires REPAIR-004 execution evidence', 0],
    ['GATE-13', 13, 'Institutional Reporting (PDF + JSON) & 5 Classifications', 'NOT_RUN', 'Requires verifiable PDF binary + JSON report hash check', 0],
    ['GATE-14', 14, 'Institutional Integration Contracts (EMP-008/005/007/MGR)', 'NOT_RUN', 'Requires REPAIR-005 contract delivery verification', 0],
    ['GATE-15', 15, 'Security Hardening & Firestore ABAC Rules', 'NOT_RUN', 'Requires ESLint + Dirty Dozen Vitest verification', 0],
    ['GATE-16', 16, 'Independent Audit Approval (MGR-004)', 'NOT_RUN', 'BLOCKED: Must be reviewed & signed by independent MGR-004 auditor (no self-approval).', 1],
    ['GATE-17', 17, 'Final Operational Approval (CEO-001)', 'NOT_RUN', 'BLOCKED: External live sources NOT_CONNECTED in OFFLINE_BUILD_MODE and independent audit pending.', 1],
  ];

  const insGate = db.prepare(
    `INSERT OR IGNORE INTO emp009_acceptance_gates
     (gate_id, gate_number, title, status, evidence_summary, requires_independent_auditor, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const g of gates) {
    insGate.run(g[0], g[1], g[2], g[3], g[4], g[5], now);
  }
}
