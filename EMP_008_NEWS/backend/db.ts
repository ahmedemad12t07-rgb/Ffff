/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
 * Persistent Relational Storage Layer (All 20 Logical Repositories + Governance + Hash-Chained Audit)
 * Security: Path-confined storage, AES-256-GCM integrity-verified backups, immutable First-Print & Audit triggers.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../../server/db.ts';
export { db };
import type {
  CanonicalEventRecord,
  EconomicIndicatorSpec,
  SourceRegistryEntry,
} from './types.ts';

export const EMP008_MODEL_VERSION = 'EMP8-V3.0.0';
export const EMP008_SCHEMA_VERSION = 'EMP8-SCHEMA-3.0';
export const EMP008_CONTRACT_VERSION = 'EMP8-CONTRACT-V3.0';

const STORAGE_ROOT = path.resolve(process.cwd(), 'EMP_008_NEWS', 'storage');

export function resolveSafeEmp008StoragePath(subDir: 'backups' | 'exports' | 'raw_evidence', fileName: string): string {
  const safeName = fileName.replace(/[^a-zA-Z0-9._\-]/g, '_').slice(0, 140);
  const subPath = path.resolve(STORAGE_ROOT, subDir);
  if (!fs.existsSync(subPath)) {
    fs.mkdirSync(subPath, { recursive: true });
  }
  const target = path.resolve(subPath, safeName);
  if (!target.startsWith(subPath + path.sep)) {
    throw new Error('ERR_PATH_CONFINEMENT_VIOLATION: Resolved path escaped EMP_008_NEWS storage root.');
  }
  return target;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function canonicalJsonHash(obj: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === 'object') {
      return Object.keys(v as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = normalize((v as Record<string, unknown>)[k]);
          return acc;
        }, {});
    }
    return v;
  };
  return sha256Hex(JSON.stringify(normalize(obj)));
}

let initialized = false;

export function ensureEmp008Database(): void {
  if (initialized) return;

  db.exec(`
    -- 1. Economic Calendar
    CREATE TABLE IF NOT EXISTS emp008_economic_calendar (
      event_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      country TEXT NOT NULL,
      currency TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      reference_period TEXT NOT NULL,
      scheduled_at TEXT NOT NULL,
      original_timezone TEXT NOT NULL,
      utc_time TEXT NOT NULL,
      local_time TEXT NOT NULL,
      actual REAL,
      consensus REAL,
      previous REAL,
      revised_previous REAL,
      importance TEXT NOT NULL,
      release_status TEXT NOT NULL,
      official_source TEXT NOT NULL,
      last_update TEXT NOT NULL,
      cancellation_status TEXT NOT NULL DEFAULT 'NONE',
      rescheduling_history_json TEXT NOT NULL DEFAULT '[]',
      data_class TEXT NOT NULL DEFAULT 'DEMONSTRATION DATA',
      pit_status TEXT NOT NULL DEFAULT 'COMPLETE',
      unit TEXT NOT NULL DEFAULT '%',
      created_at TEXT NOT NULL
    );

    -- 2. News Source Registry (13+ institutional adapters)
    CREATE TABLE IF NOT EXISTS emp008_news_sources (
      provider_id TEXT PRIMARY KEY,
      provider_name TEXT NOT NULL,
      official_url TEXT NOT NULL,
      api_base_url TEXT NOT NULL,
      documentation_url TEXT NOT NULL,
      data_category TEXT NOT NULL,
      access_method TEXT NOT NULL,
      auth_method TEXT NOT NULL,
      subscription_requirement TEXT NOT NULL,
      license_status TEXT NOT NULL,
      redistribution_permission TEXT NOT NULL,
      historical_coverage TEXT NOT NULL,
      update_frequency TEXT NOT NULL,
      publication_timezone TEXT NOT NULL,
      revision_policy TEXT NOT NULL,
      rate_limits TEXT NOT NULL,
      last_successful_retrieval TEXT,
      last_failed_retrieval TEXT,
      last_http_status INTEGER,
      last_data_validation TEXT,
      evidence_reference TEXT,
      connection_status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 3. News Identity
    CREATE TABLE IF NOT EXISTS emp008_news_identity (
      news_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      headline TEXT NOT NULL,
      publisher TEXT NOT NULL,
      original_publisher TEXT NOT NULL,
      original_url TEXT NOT NULL,
      original_source_id TEXT NOT NULL,
      publication_timestamp TEXT NOT NULL,
      event_timestamp TEXT,
      retrieval_timestamp TEXT NOT NULL,
      availability_timestamp TEXT NOT NULL,
      verification_timestamp TEXT,
      update_timestamp TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      category TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      source_confidence TEXT NOT NULL,
      confirmation_sources_json TEXT NOT NULL DEFAULT '[]',
      conflicting_reports_json TEXT NOT NULL DEFAULT '[]',
      correction_history_json TEXT NOT NULL DEFAULT '[]',
      content_hash TEXT NOT NULL,
      version_id TEXT NOT NULL,
      full_context_text TEXT NOT NULL,
      is_demonstration_data INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    -- 4. Verified News Archive
    CREATE TABLE IF NOT EXISTS emp008_verified_news_archive (
      archive_id TEXT PRIMARY KEY,
      news_id TEXT NOT NULL REFERENCES emp008_news_identity(news_id),
      version_id TEXT NOT NULL,
      verified_by_sources_json TEXT NOT NULL,
      evidence_hash TEXT NOT NULL,
      verified_at TEXT NOT NULL
    );

    -- 5. Unconfirmed News Log
    CREATE TABLE IF NOT EXISTS emp008_unconfirmed_news_log (
      log_id TEXT PRIMARY KEY,
      news_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      publisher TEXT NOT NULL,
      logged_at TEXT NOT NULL
    );

    -- 6. Conflicting Reports
    CREATE TABLE IF NOT EXISTS emp008_conflicting_reports (
      conflict_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      primary_news_id TEXT NOT NULL,
      conflicting_news_id TEXT NOT NULL,
      primary_claim TEXT NOT NULL,
      conflicting_claim TEXT NOT NULL,
      resolution_status TEXT NOT NULL DEFAULT 'OPEN_ESCALATED',
      resolution_note TEXT,
      detected_at TEXT NOT NULL
    );

    -- 7. Consensus Snapshots (Point-in-time frozen)
    CREATE TABLE IF NOT EXISTS emp008_consensus_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      consensus_value REAL,
      unit TEXT NOT NULL,
      reference_period TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      available_at TEXT NOT NULL,
      UNIQUE(canonical_event_id, provider_id, captured_at)
    );

    -- 8. Actual vs Forecast (Surprise Calculations)
    CREATE TABLE IF NOT EXISTS emp008_actual_vs_forecast (
      surprise_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      actual_val REAL,
      consensus_val REAL,
      raw_surprise REAL,
      standardized_z REAL,
      z_status TEXT NOT NULL,
      historical_sample_n INTEGER NOT NULL DEFAULT 0,
      economic_meaning TEXT NOT NULL,
      computed_at TEXT NOT NULL
    );

    -- 9. First-Print Archive (STRICTLY IMMUTABLE)
    CREATE TABLE IF NOT EXISTS emp008_first_print_archive (
      first_print_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      reference_period TEXT NOT NULL,
      version_no INTEGER NOT NULL DEFAULT 1,
      actual_value REAL,
      previous_value REAL,
      consensus_value REAL,
      published_at TEXT NOT NULL,
      available_at TEXT NOT NULL,
      source_id TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      UNIQUE(canonical_event_id, version_no)
    );

    -- 10. Revised Data Archive
    CREATE TABLE IF NOT EXISTS emp008_revised_data_archive (
      revision_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      reference_period TEXT NOT NULL,
      original_previous REAL NOT NULL,
      revised_previous REAL NOT NULL,
      revision_amount REAL NOT NULL,
      revision_published_at TEXT NOT NULL,
      revision_available_at TEXT NOT NULL,
      source_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );

    -- 11. Point-in-Time Registry (Bitemporal valid_time + transaction_time)
    CREATE TABLE IF NOT EXISTS emp008_point_in_time_registry (
      pit_id TEXT PRIMARY KEY,
      canonical_event_id TEXT NOT NULL,
      record_type TEXT NOT NULL,
      record_ref_id TEXT NOT NULL,
      scheduled_at TEXT,
      event_at TEXT,
      published_at TEXT,
      publisher_timezone TEXT NOT NULL,
      retrieved_at TEXT,
      verified_at TEXT,
      available_at TEXT NOT NULL,
      updated_at TEXT,
      revision_available_at TEXT,
      system_recorded_at TEXT NOT NULL,
      pit_status TEXT NOT NULL,
      snapshot_json TEXT NOT NULL
    );

    -- 12. Event Studies
    CREATE TABLE IF NOT EXISTS emp008_event_studies (
      study_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      news_id TEXT,
      indicator_id TEXT NOT NULL,
      sample_size INTEGER NOT NULL,
      excluded_observations INTEGER NOT NULL,
      mean_immediate_return_pct REAL,
      bootstrap_ci_json TEXT,
      raw_p_value REAL,
      adjusted_p_value REAL,
      statistically_meaningful INTEGER NOT NULL DEFAULT 0,
      negative_finding_reason TEXT,
      pit_status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'PENDING_AUDIT',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 13. Gold Reactions
    CREATE TABLE IF NOT EXISTS emp008_gold_reactions (
      reaction_id TEXT PRIMARY KEY,
      study_id TEXT NOT NULL REFERENCES emp008_event_studies(study_id),
      event_id TEXT NOT NULL,
      window_name TEXT NOT NULL,
      simple_return_pct REAL,
      log_return_pct REAL,
      volatility_ratio REAL,
      spread_expansion_pct REAL,
      price_source TEXT NOT NULL,
      interval TEXT NOT NULL,
      price_type TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 14. USD Reactions
    CREATE TABLE IF NOT EXISTS emp008_usd_reactions (
      usd_reaction_id TEXT PRIMARY KEY,
      study_id TEXT NOT NULL REFERENCES emp008_event_studies(study_id),
      event_id TEXT NOT NULL,
      window_name TEXT NOT NULL,
      dxy_return_pct REAL,
      source_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 15. Yield Reactions
    CREATE TABLE IF NOT EXISTS emp008_yield_reactions (
      yield_reaction_id TEXT PRIMARY KEY,
      study_id TEXT NOT NULL REFERENCES emp008_event_studies(study_id),
      event_id TEXT NOT NULL,
      window_name TEXT NOT NULL,
      nominal_yield_bps REAL,
      real_yield_bps REAL,
      source_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 16. News Correction Log
    CREATE TABLE IF NOT EXISTS emp008_news_correction_log (
      correction_id TEXT PRIMARY KEY,
      news_id TEXT NOT NULL,
      prior_version_id TEXT NOT NULL,
      new_version_id TEXT NOT NULL,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      correction_note TEXT NOT NULL,
      corrected_by TEXT NOT NULL,
      corrected_at TEXT NOT NULL
    );

    -- 17. Alert Delivery Registry (Idempotent)
    CREATE TABLE IF NOT EXISTS emp008_alert_delivery_registry (
      alert_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      news_id TEXT,
      importance TEXT NOT NULL,
      source_confidence TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      scheduled_time TEXT NOT NULL,
      availability_time TEXT NOT NULL,
      source TEXT NOT NULL,
      reason TEXT NOT NULL,
      potential_risk TEXT NOT NULL,
      data_limitations TEXT NOT NULL,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      delivery_status TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      idempotency_key TEXT NOT NULL UNIQUE
    );

    -- 18. Model Version Registry
    CREATE TABLE IF NOT EXISTS emp008_model_version_registry (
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

    -- 19. Source Failure Registry
    CREATE TABLE IF NOT EXISTS emp008_source_failure_registry (
      failure_id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      http_status INTEGER,
      error_class TEXT NOT NULL,
      error_detail TEXT NOT NULL,
      fallback_provider_id TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN',
      detected_at TEXT NOT NULL
    );

    -- 20. Validation Evidence Repository
    CREATE TABLE IF NOT EXISTS emp008_validation_evidence (
      test_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      objective TEXT NOT NULL,
      input_summary TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT NOT NULL,
      evidence TEXT NOT NULL,
      execution_timestamp TEXT,
      software_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT TESTED'
    );

    -- Supporting Canonical Tables (Indicators, Market Reaction Bars, Reports, Peer Contracts, Settings, Backups, Audit)
    CREATE TABLE IF NOT EXISTS emp008_indicator_dictionary (
      indicator_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      official_definition TEXT NOT NULL,
      unit TEXT NOT NULL,
      frequency TEXT NOT NULL,
      release_authority TEXT NOT NULL,
      seasonal_adjustment TEXT NOT NULL,
      reference_period_convention TEXT NOT NULL,
      revision_policy TEXT NOT NULL,
      historical_coverage TEXT NOT NULL,
      calculation_method TEXT NOT NULL,
      known_limitations TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp008_market_bars (
      bar_id TEXT PRIMARY KEY,
      dataset_version TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      ts INTEGER NOT NULL,
      iso_time TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      spread_price REAL NOT NULL,
      dxy_close REAL,
      us10y_nominal REAL,
      us10y_real REAL,
      price_source TEXT NOT NULL,
      price_type TEXT NOT NULL,
      is_demonstration INTEGER NOT NULL DEFAULT 1,
      UNIQUE(dataset_version, timeframe, ts)
    );

    CREATE TABLE IF NOT EXISTS emp008_reports (
      report_id TEXT PRIMARY KEY,
      report_category TEXT NOT NULL,
      title TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      limitations_json TEXT NOT NULL,
      ai_explanation TEXT,
      report_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp008_contracts_log (
      contract_id TEXT PRIMARY KEY,
      contract_version TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      delivery_state TEXT NOT NULL,
      acceptance_status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp008_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp008_backups (
      backup_id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL,
      sha256_hash TEXT NOT NULL,
      encrypted INTEGER NOT NULL DEFAULT 1,
      row_counts_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp008_audit_logs (
      seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id TEXT UNIQUE NOT NULL,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Immutability Triggers on First-Print Archive and Audit Trail
    CREATE TRIGGER IF NOT EXISTS trg_emp008_first_print_no_update
    BEFORE UPDATE ON emp008_first_print_archive
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_FIRST_PRINT: Original first-print release versions cannot be overwritten.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp008_first_print_no_delete
    BEFORE DELETE ON emp008_first_print_archive
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_FIRST_PRINT: Original first-print release versions cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp008_audit_no_update
    BEFORE UPDATE ON emp008_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT: emp008_audit_logs is strictly append-only.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emp008_audit_no_delete
    BEFORE DELETE ON emp008_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'ERR_IMMUTABLE_AUDIT: emp008_audit_logs cannot be deleted.');
    END;
  `);

  seedEmp008InitialState();
  initialized = true;
}

export function appendEmp008AuditLog(
  actorId: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown>
): string {
  const now = new Date().toISOString();
  const auditId = `AUD8-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const prevRow = db
    .prepare(`SELECT record_hash FROM emp008_audit_logs ORDER BY seq_id DESC LIMIT 1`)
    .get() as { record_hash: string } | undefined;
  const prevHash = prevRow?.record_hash || 'GENESIS_EMP008_TITAN_NEWS_SUPREME_V3';
  const detailsJson = JSON.stringify(details);
  const recordHash = sha256Hex(`${auditId}|${actorId}|${actorRole}|${action}|${targetType}|${targetId}|${detailsJson}|${prevHash}|${now}`);

  db.prepare(
    `INSERT INTO emp008_audit_logs (audit_id, actor_id, actor_role, action, target_type, target_id, details_json, prev_hash, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorId, actorRole, action, targetType, targetId, detailsJson, prevHash, recordHash, now);

  return auditId;
}

export function verifyEmp008AuditChain(): { valid: boolean; totalEntries: number; brokenAtAuditId: string | null } {
  ensureEmp008Database();
  const rows = db
    .prepare(`SELECT * FROM emp008_audit_logs ORDER BY seq_id ASC`)
    .all() as Array<{
    audit_id: string;
    actor_id: string;
    actor_role: string;
    action: string;
    target_type: string;
    target_id: string;
    details_json: string;
    prev_hash: string;
    record_hash: string;
    created_at: string;
  }>;

  let expectedPrev = 'GENESIS_EMP008_TITAN_NEWS_SUPREME_V3';
  for (const r of rows) {
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, totalEntries: rows.length, brokenAtAuditId: r.audit_id };
    }
    const recomputed = sha256Hex(
      `${r.audit_id}|${r.actor_id}|${r.actor_role}|${r.action}|${r.target_type}|${r.target_id}|${r.details_json}|${r.prev_hash}|${r.created_at}`
    );
    if (recomputed !== r.record_hash) {
      return { valid: false, totalEntries: rows.length, brokenAtAuditId: r.audit_id };
    }
    expectedPrev = r.record_hash;
  }

  return { valid: true, totalEntries: rows.length, brokenAtAuditId: null };
}

export function getActiveEmp008ModelVersion(): string {
  ensureEmp008Database();
  const row = db
    .prepare(`SELECT version_id FROM emp008_model_version_registry WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1`)
    .get() as { version_id: string } | undefined;
  return row?.version_id || EMP008_MODEL_VERSION;
}

function seedEmp008InitialState(): void {
  const now = new Date().toISOString();

  // Ensure EMP-008 agent registration in core agents table
  db.prepare(
    `INSERT INTO agents (
      id, code, name_ar, name_en, role_title, tier, supervisor_id, status,
      last_task, last_report, task_count, error_rate, responsibilities_json, permissions_json,
      independence_level, approval_status, last_updated
    ) VALUES (
      'EMP-008', 'EMP-008',
      'تيتان لاستخبارات الأخبار الاقتصادية',
      'TITAN NEWS INTELLIGENCE SUPREME',
      'ECONOMIC NEWS INTELLIGENCE ANALYST (XAUUSD)',
      'SPECIALIST', 'MGR-001', 'ACTIVE',
      'Bitemporal macro news verification, surprise math & XAUUSD event studies',
      'EMP-008 Intelligence Ready', 0, 0,
      ?, ?, 'RESEARCH_AND_EVIDENCE_ONLY', 'APPROVED_DESIGN_IMPLEMENTED', ?
    )
    ON CONFLICT(id) DO UPDATE SET
      name_en = excluded.name_en,
      role_title = excluded.role_title,
      supervisor_id = excluded.supervisor_id,
      status = 'ACTIVE',
      last_updated = excluded.last_updated`
  ).run(
    JSON.stringify([
      'Source Integrity & Connectivity Verification (13 Official Adapters)',
      'Bitemporal Point-in-Time Reconstruction & Immutable First-Print Archive',
      'Economic Surprise & Historical Revision Intelligence',
      'XAUUSD Market Reaction Event Studies & Statistical Validation',
    ]),
    JSON.stringify([
      'VIEW_NEWS_INTELLIGENCE',
      'RUN_EVENT_STUDIES',
      'EMIT_RISK_ALERTS',
      'DISPATCH_PEER_CONTEXT',
      'FORBID_LIVE_TRADING',
      'FORBID_RISK_OVERRIDE',
    ]),
    now
  );

  // Active baseline model version
  db.prepare(
    `INSERT OR IGNORE INTO emp008_model_version_registry (version_id, config_hash, change_reason, approval_status, is_active, created_by, approved_by, created_at, updated_at)
     VALUES (?, ?, 'Initial EMP-008 V3.0 institutional baseline (26 engines, 8 layers, 20 repositories)', 'PENDING_AUDIT', 1, 'SYSTEM', NULL, ?, ?)`
  ).run(EMP008_MODEL_VERSION, canonicalJsonHash({ model: EMP008_MODEL_VERSION, schema: EMP008_SCHEMA_VERSION }), now, now);

  // Default bounded settings
  const defaultSettings: Array<[string, unknown]> = [
    ['emp008_min_z_sample_size', 5],
    ['emp008_primary_reference_tz', 'America/New_York'],
    ['emp008_rate_limit_rpm', 30],
    ['emp008_require_independent_confirmation', true],
    ['emp008_gemini_explanations_enabled', false],
  ];
  const insSet = db.prepare(
    `INSERT OR IGNORE INTO emp008_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'SYSTEM', ?)`
  );
  for (const [k, v] of defaultSettings) insSet.run(k, JSON.stringify(v), now);

  // 13 Independent Source Registry Records (strictly honest initial status — NEVER fake CONNECTED)
  const sources: SourceRegistryEntry[] = [
    {
      providerId: 'FED',
      providerName: 'Board of Governors of the Federal Reserve System',
      officialUrl: 'https://www.federalreserve.gov',
      apiBaseUrl: 'https://www.federalreserve.gov/json',
      documentationUrl: 'https://www.federalreserve.gov/newsevents.htm',
      dataCategory: 'CENTRAL_BANK',
      accessMethod: 'REST_JSON',
      authMethod: 'NONE_PUBLIC',
      subscriptionRequirement: 'Free public official releases',
      licenseStatus: 'PUBLIC_OPEN',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: '1990-present FOMC statements, SEP & rate decisions',
      updateFrequency: '8 scheduled FOMC meetings/year + minutes',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'Statements immutable; minutes finalized 3 weeks post-meeting',
      rateLimits: '10 req/min polite crawl limit',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'PUBLIC_WEB_VERIFIED',
    },
    {
      providerId: 'BLS',
      providerName: 'U.S. Bureau of Labor Statistics',
      officialUrl: 'https://www.bls.gov',
      apiBaseUrl: 'https://api.bls.gov/publicAPI/v2/timeseries/data/',
      documentationUrl: 'https://www.bls.gov/developers/api_signature_v2.htm',
      dataCategory: 'GOVERNMENT_STATISTICAL',
      accessMethod: 'REST_JSON',
      authMethod: 'API_KEY_QUERY',
      subscriptionRequirement: 'Optional free v2 registration key (v1 unauthenticated capped)',
      licenseStatus: process.env.BLS_API_KEY?.trim() ? 'PUBLIC_OPEN' : 'API_KEY_REQUIRED',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: '1947-present CPI, PPI, NFP, Unemployment, AHE',
      updateFrequency: 'Monthly 08:30 America/New_York',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'NFP revises 2 subsequent months; seasonal factors revised annually',
      rateLimits: '500 queries/day with key',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'API_DOCUMENTED',
    },
    {
      providerId: 'BEA',
      providerName: 'U.S. Bureau of Economic Analysis',
      officialUrl: 'https://www.bea.gov',
      apiBaseUrl: 'https://apps.bea.gov/api/data',
      documentationUrl: 'https://apps.bea.gov/API/docs/index.htm',
      dataCategory: 'GOVERNMENT_STATISTICAL',
      accessMethod: 'REST_JSON',
      authMethod: 'API_KEY_QUERY',
      subscriptionRequirement: 'BEA UserID required',
      licenseStatus: 'API_KEY_REQUIRED',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: '1959-present PCE, Core PCE, GDP',
      updateFrequency: 'Monthly (PCE) / Quarterly 3 estimates (GDP)',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'Advance/Second/Third GDP + annual NIPA revisions',
      rateLimits: '100 req/min',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'ACCESS_PENDING',
    },
    {
      providerId: 'US_TREASURY',
      providerName: 'U.S. Department of the Treasury – Fiscal Data',
      officialUrl: 'https://home.treasury.gov',
      apiBaseUrl: 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/',
      documentationUrl: 'https://fiscaldata.treasury.gov/api-documentation/',
      dataCategory: 'OFFICIAL_AUTHORITY',
      accessMethod: 'REST_JSON',
      authMethod: 'NONE_PUBLIC',
      subscriptionRequirement: 'Public open REST API (no key required)',
      licenseStatus: 'PUBLIC_OPEN',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: 'Daily Treasury nominal & TIPS real yields + auction results',
      updateFrequency: 'Daily & auction dates',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'Auction results final; par yield curves finalized EOD',
      rateLimits: '60 req/min',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'API_DOCUMENTED',
    },
    {
      providerId: 'FRED',
      providerName: 'Federal Reserve Economic Data (St. Louis Fed)',
      officialUrl: 'https://fred.stlouisfed.org',
      apiBaseUrl: 'https://api.stlouisfed.org/fred',
      documentationUrl: 'https://fred.stlouisfed.org/docs/api/fred/',
      dataCategory: 'OFFICIAL_DATABASE',
      accessMethod: 'REST_JSON',
      authMethod: 'API_KEY_QUERY',
      subscriptionRequirement: 'FRED_API_KEY required',
      licenseStatus: 'API_KEY_REQUIRED',
      redistributionPermission: 'INTERNAL_RESEARCH_ONLY',
      historicalCoverage: '800k+ economic & yield time series',
      updateFrequency: 'Continuous intraday on release',
      publicationTimezone: 'America/Chicago',
      revisionPolicy: 'Reflects latest revised vintage unless ALFRED used',
      rateLimits: '120 req/min',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: process.env.FRED_API_KEY?.trim() ? 'API_DOCUMENTED' : 'ACCESS_PENDING',
    },
    {
      providerId: 'ALFRED',
      providerName: 'ArchivaL Federal Reserve Economic Data (Point-in-Time Vintages)',
      officialUrl: 'https://alfred.stlouisfed.org',
      apiBaseUrl: 'https://api.stlouisfed.org/fred/series/observations',
      documentationUrl: 'https://alfred.stlouisfed.org/help',
      dataCategory: 'OFFICIAL_DATABASE',
      accessMethod: 'REST_JSON',
      authMethod: 'API_KEY_QUERY',
      subscriptionRequirement: 'FRED_API_KEY + realtime_start/realtime_end params',
      licenseStatus: 'API_KEY_REQUIRED',
      redistributionPermission: 'INTERNAL_RESEARCH_ONLY',
      historicalCoverage: 'Exact historical first-prints & revision vintages',
      updateFrequency: 'Every vintage revision timestamped by date',
      publicationTimezone: 'America/Chicago',
      revisionPolicy: 'Immutable vintage snapshots preserved',
      rateLimits: '120 req/min',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: process.env.FRED_API_KEY?.trim() ? 'API_DOCUMENTED' : 'ACCESS_PENDING',
    },
    {
      providerId: 'ISM',
      providerName: 'Institute for Supply Management (PMI)',
      officialUrl: 'https://www.ismworld.org',
      apiBaseUrl: 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-report-on-business/',
      documentationUrl: 'https://www.ismworld.org',
      dataCategory: 'OFFICIAL_AUTHORITY',
      accessMethod: 'FILE_UPLOAD',
      authMethod: 'MANUAL_UPLOAD',
      subscriptionRequirement: 'Commercial redistribution license for API redistributors',
      licenseStatus: 'COMMERCIAL_LICENSE_REQUIRED',
      redistributionPermission: 'RESTRICTED',
      historicalCoverage: '1948-present Manufacturing & Services PMI',
      updateFrequency: 'Monthly 10:00 America/New_York',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'Seasonal factor revisions annually in January',
      rateLimits: 'License gated',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'LICENSE_RESTRICTED',
    },
    {
      providerId: 'CFTC',
      providerName: 'Commodity Futures Trading Commission (COT)',
      officialUrl: 'https://www.cftc.gov',
      apiBaseUrl: 'https://publicreporting.cftc.gov/resource/6dca-aqww.json',
      documentationUrl: 'https://publicreporting.cftc.gov/',
      dataCategory: 'GOVERNMENT_STATISTICAL',
      accessMethod: 'REST_JSON',
      authMethod: 'NONE_PUBLIC',
      subscriptionRequirement: 'Public Socrata Open Data endpoint',
      licenseStatus: 'PUBLIC_OPEN',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: '1986-present COMEX Gold Commitments of Traders',
      updateFrequency: 'Weekly Fridays 15:30 America/New_York',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'Occasional corrections issued post-release',
      rateLimits: 'Socrata standard throttling',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'API_DOCUMENTED',
    },
    {
      providerId: 'IMF',
      providerName: 'International Monetary Fund Data API',
      officialUrl: 'https://www.imf.org',
      apiBaseUrl: 'https://dataservices.imf.org/REST/SDMX_JSON.svc/',
      documentationUrl: 'https://datahelp.imf.org/knowledgebase/articles/667681',
      dataCategory: 'OFFICIAL_DATABASE',
      accessMethod: 'REST_JSON',
      authMethod: 'NONE_PUBLIC',
      subscriptionRequirement: 'Public SDMX-JSON API',
      licenseStatus: 'PUBLIC_OPEN',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: 'Global IFS, WEO & central bank gold reserves',
      updateFrequency: 'Monthly / Quarterly / Biannual WEO',
      publicationTimezone: 'America/New_York',
      revisionPolicy: 'Periodic WEO restatements logged',
      rateLimits: '10 requests per 5 seconds',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'API_DOCUMENTED',
    },
    {
      providerId: 'OECD',
      providerName: 'OECD SDMX Economic Data API',
      officialUrl: 'https://www.oecd.org',
      apiBaseUrl: 'https://sdmx.oecd.org/public/rest/data/',
      documentationUrl: 'https://www.oecd.org/en/data/insights/data-explainers/2024/09/api.html',
      dataCategory: 'OFFICIAL_DATABASE',
      accessMethod: 'REST_JSON',
      authMethod: 'NONE_PUBLIC',
      subscriptionRequirement: 'Public SDMX REST endpoint',
      licenseStatus: 'PUBLIC_OPEN',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: 'G20 CPI, Composite Leading Indicators & policy rates',
      updateFrequency: 'Monthly / Quarterly',
      publicationTimezone: 'Europe/Paris',
      revisionPolicy: 'Versioned SDMX releases',
      rateLimits: '20 req/hour burst guard',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'API_DOCUMENTED',
    },
    {
      providerId: 'WORLD_BANK',
      providerName: 'World Bank Open Data & Commodity Markets API',
      officialUrl: 'https://data.worldbank.org',
      apiBaseUrl: 'https://api.worldbank.org/v2/',
      documentationUrl: 'https://datahelpdesk.worldbank.org/knowledgebase/topics/125589',
      dataCategory: 'OFFICIAL_DATABASE',
      accessMethod: 'REST_JSON',
      authMethod: 'NONE_PUBLIC',
      subscriptionRequirement: 'Public v2 JSON/XML API',
      licenseStatus: 'PUBLIC_OPEN',
      redistributionPermission: 'PERMITTED_WITH_ATTRIBUTION',
      historicalCoverage: '1960-present Pink Sheet precious metals & macro indicators',
      updateFrequency: 'Monthly / Annual',
      publicationTimezone: 'UTC',
      revisionPolicy: 'Annual historical backfills',
      rateLimits: 'Public fair use',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: 'API_DOCUMENTED',
    },
    {
      providerId: 'LICENSED_NEWS_PROVIDER',
      providerName: 'Licensed Institutional Real-Time News & Consensus Wire',
      officialUrl: 'https://api.financialmodelingprep.com',
      apiBaseUrl: process.env.EMP008_NEWS_API_URL?.trim() || 'UNCONFIGURED',
      documentationUrl: 'https://internal.supremegold.local/docs/emp008-news-wire',
      dataCategory: 'LICENSED_NEWS_PROVIDER',
      accessMethod: 'REST_JSON',
      authMethod: 'API_KEY_HEADER',
      subscriptionRequirement: 'EMP008_NEWS_API_URL + EMP008_NEWS_API_KEY required',
      licenseStatus: 'COMMERCIAL_LICENSE_REQUIRED',
      redistributionPermission: 'RESTRICTED',
      historicalCoverage: 'Point-in-time consensus snapshots & verified flash headlines',
      updateFrequency: 'Real-time event stream',
      publicationTimezone: 'UTC',
      revisionPolicy: 'Append-only wire corrections with version ID',
      rateLimits: 'Vendor contract quota',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: process.env.EMP008_NEWS_API_URL?.trim() ? 'API_DOCUMENTED' : 'ACCESS_PENDING',
    },
    {
      providerId: 'LICENSED_XAUUSD_PROVIDER',
      providerName: 'Twelve Data / Deriv Institutional XAUUSD Market Feed',
      officialUrl: 'https://twelvedata.com',
      apiBaseUrl: 'https://api.twelvedata.com/time_series',
      documentationUrl: 'https://twelvedata.com/docs',
      dataCategory: 'LICENSED_MARKET_DATA',
      accessMethod: 'REST_JSON',
      authMethod: 'API_KEY_QUERY',
      subscriptionRequirement: 'INSTITUTIONAL_API_KEY (paused while OFFLINE_BUILD_MODE = true)',
      licenseStatus: 'API_KEY_REQUIRED',
      redistributionPermission: 'INTERNAL_RESEARCH_ONLY',
      historicalCoverage: 'XAU/USD M15, H1, H4 OHLCV',
      updateFrequency: 'Intraday 15m / 1h / 4h',
      publicationTimezone: 'UTC',
      revisionPolicy: 'Immutable closed candles after bar completion',
      rateLimits: 'Twelve Data plan credits',
      lastSuccessfulRetrieval: null,
      lastFailedRetrieval: null,
      lastHttpStatus: null,
      lastDataValidation: null,
      evidenceReference: null,
      connectionStatus: process.env.INSTITUTIONAL_API_KEY?.trim() ? 'ACCESS_PENDING' : 'DISCONNECTED',
    },
  ];

  const insSrc = db.prepare(
    `INSERT OR IGNORE INTO emp008_news_sources (
      provider_id, provider_name, official_url, api_base_url, documentation_url, data_category,
      access_method, auth_method, subscription_requirement, license_status, redistribution_permission,
      historical_coverage, update_frequency, publication_timezone, revision_policy, rate_limits,
      last_successful_retrieval, last_failed_retrieval, last_http_status, last_data_validation,
      evidence_reference, connection_status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const s of sources) {
    insSrc.run(
      s.providerId, s.providerName, s.officialUrl, s.apiBaseUrl, s.documentationUrl, s.dataCategory,
      s.accessMethod, s.authMethod, s.subscriptionRequirement, s.licenseStatus, s.redistributionPermission,
      s.historicalCoverage, s.updateFrequency, s.publicationTimezone, s.revisionPolicy, s.rateLimits,
      s.lastSuccessfulRetrieval, s.lastFailedRetrieval, s.lastHttpStatus, s.lastDataValidation,
      s.evidenceReference, s.connectionStatus, now
    );
  }

  // Canonical Economic Indicator Dictionary (18 required domains)
  const indicators: EconomicIndicatorSpec[] = [
    ['FED_RATE', 'Federal Funds Target Rate (Upper Bound)', 'FOMC policy interest rate target range upper bound governing USD overnight liquidity and gold opportunity cost.', '%', '8x/Year', 'FED', 'NOT_APPLICABLE', 'FOMC Meeting Date', 'No retrospective revisions', '1990-present', 'Official FOMC policy directive', 'Guidance tone in statement/press conference may dominate unchanged rate'],
    ['FOMC_STATEMENT', 'FOMC Policy Statement & Press Conference', 'Official Federal Reserve monetary policy statement and Chair press conference guidance.', 'Tone/Rate %', '8x/Year', 'FED', 'NOT_APPLICABLE', 'Meeting Timestamp', 'Immutable release statement', '1994-present', 'Statement text + dot plot SEP', 'Text interpretation cannot be reduced to single scalar arithmetic surprise'],
    ['US_CPI_MOM', 'US Consumer Price Index (MoM)', 'Monthly percentage change in urban consumer basket prices.', '%', 'Monthly', 'BLS', 'SA', 'Calendar Month', 'Annual seasonal factor revisions in February', '1947-present', 'Laspeyres weighted index', 'Subject to seasonal adjustment revisions'],
    ['US_CORE_CPI_MOM', 'US Core CPI ex Food & Energy (MoM)', 'Monthly percentage change in CPI excluding volatile food and energy.', '%', 'Monthly', 'BLS', 'SA', 'Calendar Month', 'Annual seasonal revisions', '1957-present', 'Weighted core subindex', 'Shelter lag effects'],
    ['US_PCE_MOM', 'US PCE Price Index (MoM)', 'BEA Personal Consumption Expenditures headline inflation monthly change.', '%', 'Monthly', 'BEA', 'SA', 'Calendar Month', 'Monthly back-revisions up to 3 months + annual NIPA', '1959-present', 'Fisher ideal chain index', 'Subject to frequent prior-month revisions'],
    ['US_CORE_PCE_MOM', 'US Core PCE Price Index (MoM)', 'Federal Reserve preferred inflation gauge excluding food & energy.', '%', 'Monthly', 'BEA', 'SA', 'Calendar Month', 'Prior-month and annual revisions', '1959-present', 'Fisher chain index', 'Often lags CPI timing by ~2 weeks; smaller arithmetic surprise'],
    ['US_PPI_MOM', 'US Producer Price Index Final Demand (MoM)', 'Wholesale producer final demand price change.', '%', 'Monthly', 'BLS', 'SA', 'Calendar Month', '4-month revision window', '2009-present', 'Producer output weighted index', '4-month lagged revisions routine'],
    ['US_NFP', 'US Non-Farm Payrolls Change', 'Monthly net change in total non-farm establishment payroll jobs (thousands).', 'K Jobs', 'Monthly', 'BLS', 'SA', 'Calendar Month', 'Revised in 2 subsequent monthly releases + annual benchmark', '1939-present', 'CES establishment survey', 'Two subsequent revisions + annual benchmark adjustment'],
    ['US_UNEMP', 'US Unemployment Rate (U-3)', 'Percentage of civilian labor force unemployed.', '%', 'Monthly', 'BLS', 'SA', 'Calendar Month', 'Annual population & seasonal adjustment', '1948-present', 'CPS household survey', 'Affected by labor force participation shifts'],
    ['US_PARTICIPATION', 'US Labor Force Participation Rate', 'Percentage of civilian noninstitutional population active in labor force.', '%', 'Monthly', 'BLS', 'SA', 'Calendar Month', 'Annual population controls', '1948-present', 'CPS household survey', 'Slow structural trend vs noisy monthly moves'],
    ['US_AHE_MOM', 'US Average Hourly Earnings (MoM)', 'Monthly wage inflation change across private non-farm payrolls.', '%', 'Monthly', 'BLS', 'SA', 'Calendar Month', '2-month revision window', '2006-present', 'CES payroll wage ratio', 'Mix-shift distortion across industries'],
    ['US_JOLTS', 'US JOLTS Job Openings', 'Monthly non-farm job openings count (millions).', 'M Openings', 'Monthly', 'BLS', 'SA', 'Prior Month (1-month lag)', 'Revised 1 month later + annual', '2000-present', 'JOLTS survey', 'Low survey response rates in recent years'],
    ['US_GDP_QOQ', 'US Real GDP Annualized (QoQ)', 'Quarterly annualized change in real gross domestic product.', '%', 'Quarterly (Adv/2nd/3rd)', 'BEA', 'SA', 'Calendar Quarter', '2nd & 3rd estimates + comprehensive NIPA revisions', '1947-present', 'Chain-weighted real expenditure', 'Large retrospective benchmark revisions'],
    ['US_ISM_PMI', 'ISM Manufacturing PMI Index', 'Diffusion index above/below 50 measuring US manufacturing activity.', 'Index pts', 'Monthly', 'ISM', 'SA', 'Calendar Month', 'Annual seasonal updates', '1948-present', 'Survey diffusion weighted score', 'Commercial redistribution restrictions apply'],
    ['US10Y_NOMINAL', 'US 10-Year Treasury Nominal Yield', 'Constant maturity 10-year US Treasury nominal yield.', '%', 'Daily', 'US_TREASURY', 'NOT_APPLICABLE', 'Trading Day', 'Unrevised after EOD', '1962-present', 'Cubic spline par curve', 'Intraday spikes vs EOD close'],
    ['US10Y_REAL', 'US 10-Year TIPS Real Yield', 'Inflation-indexed 10-year Treasury real yield (key XAUUSD macro driver).', '%', 'Daily', 'US_TREASURY', 'NOT_APPLICABLE', 'Trading Day', 'Unrevised after EOD', '2003-present', 'TIPS par yield curve', 'Sensitive to breakeven inflation shifts'],
    ['USD_DXY', 'U.S. Dollar Index Context', 'Trade-weighted USD exchange rate reaction variable.', 'Index pts', 'Intraday/Daily', 'FRED', 'NOT_APPLICABLE', 'Trading Day', 'Unrevised', '1973-present', 'ICE DXY / Fed Broad USD weights', 'Currency composition shifts matter'],
    ['GEOPOLITICAL_RISK', 'Verified Sovereign / Geopolitical Shock', 'Official diplomatic, central bank reserve, or tariff/energy event.', 'Qualitative/Tier', 'Event-Driven', 'FED', 'NOT_APPLICABLE', 'Event Date', 'Corrections logged append-only', 'Event-based', 'Multi-source evidentiary confirmation', 'Requires strict independent primary confirmation'],
  ].map((row) => ({
    indicatorId: row[0],
    name: row[1],
    officialDefinition: row[2],
    unit: row[3],
    frequency: row[4],
    releaseAuthority: row[5],
    seasonalAdjustment: row[6] as 'SA' | 'NSA' | 'NOT_APPLICABLE',
    referencePeriodConvention: row[7],
    revisionPolicy: row[8],
    historicalCoverage: row[9],
    calculationMethod: row[10],
    knownLimitations: row[11],
  }));

  const insInd = db.prepare(
    `INSERT OR IGNORE INTO emp008_indicator_dictionary (
      indicator_id, name, official_definition, unit, frequency, release_authority,
      seasonal_adjustment, reference_period_convention, revision_policy, historical_coverage,
      calculation_method, known_limitations
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const ind of indicators) {
    insInd.run(
      ind.indicatorId, ind.name, ind.officialDefinition, ind.unit, ind.frequency, ind.releaseAuthority,
      ind.seasonalAdjustment, ind.referencePeriodConvention, ind.revisionPolicy, ind.historicalCoverage,
      ind.calculationMethod, ind.knownLimitations
    );
  }

  // Seed Deterministic Historical Reference Demonstration Events + First-Prints + Consensus + Revisions + XAUUSD Reaction Bars
  seedDemoMacroDatasetAndEvents(now, sources.length, indicators.length);

  // Seed 38 Validation Evidence Test Placeholders (30 Mandatory + 8 Security/Operational)
  const testCatalog: Array<[string, 'MANDATORY_30' | 'SECURITY_OPERATIONAL', string, string, string]> = [
    ['T01', 'MANDATORY_30', 'Official Source Verification', 'Registered 13 sources + connectivity proof checks', 'No source marked CONNECTED without executed response + schema validation'],
    ['T02', 'MANDATORY_30', 'Publisher vs Original Source Identification', 'Wire aggregator headline vs BLS original publication', 'Separates secondary publisher from originalSourceId'],
    ['T03', 'MANDATORY_30', 'Duplicate News Detection', 'Two wire items matching canonical event & hash', 'Flags exact/near duplicate without double-counting'],
    ['T04', 'MANDATORY_30', 'Conflicting News Detection', 'Two distinct sources reporting contradictory CPI figures', 'Preserves both claims, marks conflict & escalates'],
    ['T05', 'MANDATORY_30', 'Publication Timestamp Validation', 'Valid vs invalid/future publication timestamps', 'Rejects future/malformed publicationTimestamp'],
    ['T06', 'MANDATORY_30', 'Event Timestamp Validation', 'Canonical event timestamps vs scheduled window', 'Rejects missing or inconsistent eventAt'],
    ['T07', 'MANDATORY_30', 'Retrieval and Availability Time Separation', 'Bitemporal valid_time vs transaction_time record', 'Stores retrievedAt and availableAt independently'],
    ['T08', 'MANDATORY_30', 'Timezone Conversion', 'America/New_York 08:30 EST -> UTC 13:30 conversion', 'Exact IANA conversion preserving original timezone'],
    ['T09', 'MANDATORY_30', 'Daylight Saving Transition', '2026-03-08 DST spring-forward & EDT 08:30 -> UTC 12:30', 'Handles EDT (-04:00) vs EST (-05:00) & ambiguous/invalid local time'],
    ['T10', 'MANDATORY_30', 'Delayed Publication Handling', 'Event past scheduledAt without verified publication', 'Remains SCHEDULED or DELAYED; NEVER auto-RELEASED'],
    ['T11', 'MANDATORY_30', 'Rescheduled Event Handling', 'Reschedule GDP release preserving original schedule', 'Original schedule retained in reschedulingHistory'],
    ['T12', 'MANDATORY_30', 'Cancelled Event Handling', 'Cancelled Treasury auction event', 'cancellationStatus=CANCELLED, releaseStatus=CANCELLED'],
    ['T13', 'MANDATORY_30', 'Corrected News Versioning', 'Wire correction v1 -> v2 on news item', 'Original version preserved in correctionHistory'],
    ['T14', 'MANDATORY_30', 'First-Print Preservation', 'NFP first-print version 1 + immutable SQLite trigger check', 'Update/delete rejected; version 1 remains retrievable'],
    ['T15', 'MANDATORY_30', 'Consensus Provenance Validation', 'Pre-release consensus vs missing provenance/unit mismatch', 'Blocks surprise calc on unit/period mismatch or missing provenance'],
    ['T16', 'MANDATORY_30', 'Missing Consensus Handling', 'Actual present, consensus = null', 'Returns surprise = NULL (NEVER 0)'],
    ['T17', 'MANDATORY_30', 'Missing Actual Handling', 'Consensus present, actual = null', 'Returns surprise = NULL and avoids RELEASED'],
    ['T18', 'MANDATORY_30', 'Actual vs Forecast Calculation', 'CPI Actual 0.4 vs Consensus 0.3 with causal historical Z-score', 'S = +0.1 and valid causal pre-event Z'],
    ['T19', 'MANDATORY_30', 'Revised Previous Data Handling', 'NFP originalPrevious=175 vs revisedPrevious=195', 'Revision stored separately (+20); originalPrevious untouched'],
    ['T20', 'MANDATORY_30', 'News Importance Classification', 'CRITICAL FOMC/CPI vs LOW secondary indicator', 'Separates significance, confidence & market impact evidence'],
    ['T21', 'MANDATORY_30', 'Source Confidence Classification', 'Headline-only unconfirmed wire vs official multi-source release', 'Headline-only returns INSUFFICIENT EVIDENCE'],
    ['T22', 'MANDATORY_30', 'Federal Reserve Event Processing', 'FOMC rate decision & statement lifecycle', 'Processed cleanly without scalar surprise fabrication'],
    ['T23', 'MANDATORY_30', 'CPI, PCE and PPI Processing', 'Inflation trio events with seasonal adjustment metadata', 'All 3 processed with unit/period provenance'],
    ['T24', 'MANDATORY_30', 'NFP and Labor Data Processing', 'NFP + Unemployment + Wages simultaneous release bundle', 'Canonical IDs distinguish NFP vs U-3 vs AHE without merging'],
    ['T25', 'MANDATORY_30', 'Treasury Yield and USD Data Processing', 'Nominal/Real 10Y yields + DXY reaction vector', 'Bps & % returns computed with explicit source'],
    ['T26', 'MANDATORY_30', 'Point-in-Time Historical Query', 'asOf(T_pre_revision) vs asOf(T_post_revision)', 'Pre-revision query returns only original first-print'],
    ['T27', 'MANDATORY_30', 'Look-Ahead Bias Prevention', 'Attempt to compute Z-score with future observations or future revision', 'Strictly excludes post-cutoff timestamps'],
    ['T28', 'MANDATORY_30', 'Event Study and Confounding Events', 'NFP overlapping with Treasury release window', 'Confounding event flagged & all 5 windows preserved'],
    ['T29', 'MANDATORY_30', 'Gold Reaction and Statistical Validation', 'XAUUSD M15 event study with bootstrap CI & Holm-Bonferroni', 'Simple+log returns, CI95, negative findings preserved'],
    ['T30', 'MANDATORY_30', 'Reporting, Delivery, Audit and Reproducibility', 'Daily/Impact/Weekly reports + CSV/PDF + 15 contracts + hash chain', 'SHA-256 reportHash, %PDF-1.4, formula-safe CSV, chain valid'],
    ['T31', 'SECURITY_OPERATIONAL', 'RBAC Authorization & Prohibited Trading Boundary', 'RESEARCHER/AUDITOR permissions & /execute-order 403 block', 'Prohibited authority blocked with 403 ERR_EMP008_PROHIBITED_AUTHORITY'],
    ['T32', 'SECURITY_OPERATIONAL', 'Prompt, SQL & CSV Formula Injection Resistance', 'Malicious headline with =CMD| / <script> / IGNORE INSTRUCTIONS', 'Neutralized CSV cell, stripped tags, untrusted external text flagged'],
    ['T33', 'SECURITY_OPERATIONAL', 'SSRF Guard & External Source Failure Degradation', 'Attempt adapter probe to 169.254.169.254 / localhost', 'Blocked by SSRF validator & failure logged as DEGRADED'],
    ['T34', 'SECURITY_OPERATIONAL', 'Per-Source & API Rate Limit Enforcement', 'Exceed rapid call threshold on source/adapter rate guard', '429/THROTTLED response enforced deterministically'],
    ['T35', 'SECURITY_OPERATIONAL', 'AES-256-GCM Encrypted Backup & Restore Integrity', 'Create backup snapshot -> verify hash -> restore check', 'Decrypted payload hash matches & records intact'],
    ['T36', 'SECURITY_OPERATIONAL', 'Alert Idempotency & Duplicate Write Prevention', 'Emit same event/version alert twice with same idempotencyKey', 'Second emission deduplicated; count remains 1'],
    ['T37', 'SECURITY_OPERATIONAL', 'Concurrent / Duplicate First-Print Immutability Check', 'Attempt UPDATE/DELETE on emp008_first_print_archive', 'Database raises ERR_IMMUTABLE_FIRST_PRINT abort'],
    ['T38', 'SECURITY_OPERATIONAL', 'Firestore Rules Eight Pillars & Dirty Dozen Static Audit', 'Verify all 12 Dirty Dozen invariants on firestore.rules', '12/12 invariants pass cleanly'],
  ];

  const insTest = db.prepare(
    `INSERT OR IGNORE INTO emp008_validation_evidence (test_id, category, objective, input_summary, expected_result, actual_result, evidence, execution_timestamp, software_version, status)
     VALUES (?, ?, ?, ?, ?, 'Pending execution', 'Not yet run', NULL, ?, 'NOT TESTED')`
  );
  for (const [id, cat, obj, inp, exp] of testCatalog) {
    insTest.run(id, cat, obj, inp, exp, EMP008_MODEL_VERSION);
  }
}

function seedDemoMacroDatasetAndEvents(now: string, seededSourcesCount: number, seededIndicatorsCount: number): void {
  const existing = (db.prepare(`SELECT COUNT(*) as c FROM emp008_economic_calendar`).get() as { c: number }).c;
  if (existing > 0) return;

  // Deterministic Historical Demonstration Releases (XAUUSD Macro Events 2025-2026) — explicitly tagged DEMONSTRATION DATA
  const events: CanonicalEventRecord[] = [
    {
      eventId: 'EVT8-CPI-202601',
      canonicalEventId: 'CAN-US-BLS-US_CPI_MOM-2026_01',
      eventName: 'US CPI MoM (Jan 2026 Reference)',
      country: 'US',
      currency: 'USD',
      indicatorId: 'US_CPI_MOM',
      referencePeriod: '2026-01',
      scheduledAt: '2026-02-11T13:30:00.000Z',
      originalTimezone: 'America/New_York',
      utcTime: '2026-02-11T13:30:00.000Z',
      localTime: '2026-02-11 08:30:00 EST',
      actual: 0.4,
      consensus: 0.3,
      previous: 0.2,
      revisedPrevious: 0.2,
      importance: 'CRITICAL',
      releaseStatus: 'RELEASED',
      officialSource: 'BLS',
      lastUpdate: '2026-02-11T13:30:04.000Z',
      cancellationStatus: 'NONE',
      reschedulingHistory: [],
      dataClass: 'DEMONSTRATION DATA',
      pitStatus: 'COMPLETE',
      unit: '%',
    },
    {
      eventId: 'EVT8-NFP-202602',
      canonicalEventId: 'CAN-US-BLS-US_NFP-2026_02',
      eventName: 'US Non-Farm Payrolls (Feb 2026 Reference)',
      country: 'US',
      currency: 'USD',
      indicatorId: 'US_NFP',
      referencePeriod: '2026-02',
      scheduledAt: '2026-03-06T13:30:00.000Z',
      originalTimezone: 'America/New_York',
      utcTime: '2026-03-06T13:30:00.000Z',
      localTime: '2026-03-06 08:30:00 EST',
      actual: 145,
      consensus: 185,
      previous: 210,
      revisedPrevious: 228,
      importance: 'CRITICAL',
      releaseStatus: 'RELEASED',
      officialSource: 'BLS',
      lastUpdate: '2026-03-06T13:30:05.000Z',
      cancellationStatus: 'NONE',
      reschedulingHistory: [],
      dataClass: 'DEMONSTRATION DATA',
      pitStatus: 'COMPLETE',
      unit: 'K Jobs',
    },
    {
      eventId: 'EVT8-UNEMP-202602',
      canonicalEventId: 'CAN-US-BLS-US_UNEMP-2026_02',
      eventName: 'US Unemployment Rate (Feb 2026 Reference)',
      country: 'US',
      currency: 'USD',
      indicatorId: 'US_UNEMP',
      referencePeriod: '2026-02',
      scheduledAt: '2026-03-06T13:30:00.000Z',
      originalTimezone: 'America/New_York',
      utcTime: '2026-03-06T13:30:00.000Z',
      localTime: '2026-03-06 08:30:00 EST',
      actual: 4.3,
      consensus: 4.1,
      previous: 4.1,
      revisedPrevious: 4.1,
      importance: 'HIGH',
      releaseStatus: 'RELEASED',
      officialSource: 'BLS',
      lastUpdate: '2026-03-06T13:30:05.000Z',
      cancellationStatus: 'NONE',
      reschedulingHistory: [],
      dataClass: 'DEMONSTRATION DATA',
      pitStatus: 'COMPLETE',
      unit: '%',
    },
    {
      eventId: 'EVT8-FOMC-202603',
      canonicalEventId: 'CAN-US-FED-FED_RATE-2026_03',
      eventName: 'FOMC Rate Decision & Statement (Mar 2026)',
      country: 'US',
      currency: 'USD',
      indicatorId: 'FED_RATE',
      referencePeriod: '2026-03',
      scheduledAt: '2026-03-18T18:00:00.000Z', // EDT (-04:00) after DST spring-forward!
      originalTimezone: 'America/New_York',
      utcTime: '2026-03-18T18:00:00.000Z',
      localTime: '2026-03-18 14:00:00 EDT',
      actual: 4.25,
      consensus: 4.25,
      previous: 4.5,
      revisedPrevious: null,
      importance: 'CRITICAL',
      releaseStatus: 'RELEASED',
      officialSource: 'FED',
      lastUpdate: '2026-03-18T18:00:02.000Z',
      cancellationStatus: 'NONE',
      reschedulingHistory: [],
      dataClass: 'DEMONSTRATION DATA',
      pitStatus: 'COMPLETE',
      unit: '%',
    },
    {
      eventId: 'EVT8-PCE-202602',
      canonicalEventId: 'CAN-US-BEA-US_CORE_PCE_MOM-2026_02',
      eventName: 'US Core PCE Price Index MoM (Feb 2026 Reference)',
      country: 'US',
      currency: 'USD',
      indicatorId: 'US_CORE_PCE_MOM',
      referencePeriod: '2026-02',
      scheduledAt: '2026-03-27T12:30:00.000Z',
      originalTimezone: 'America/New_York',
      utcTime: '2026-03-27T12:30:00.000Z',
      localTime: '2026-03-27 08:30:00 EDT',
      actual: 0.2,
      consensus: 0.3,
      previous: 0.3,
      revisedPrevious: 0.3,
      importance: 'HIGH',
      releaseStatus: 'RELEASED',
      officialSource: 'BEA',
      lastUpdate: '2026-03-27T12:30:04.000Z',
      cancellationStatus: 'NONE',
      reschedulingHistory: [],
      dataClass: 'DEMONSTRATION DATA',
      pitStatus: 'COMPLETE',
      unit: '%',
    },
    {
      eventId: 'EVT8-CPI-202612',
      canonicalEventId: 'CAN-US-BLS-US_CPI_MOM-2026_11',
      eventName: 'US CPI MoM (Nov 2026 Reference — Upcoming)',
      country: 'US',
      currency: 'USD',
      indicatorId: 'US_CPI_MOM',
      referencePeriod: '2026-11',
      scheduledAt: '2026-12-10T13:30:00.000Z',
      originalTimezone: 'America/New_York',
      utcTime: '2026-12-10T13:30:00.000Z',
      localTime: '2026-12-10 08:30:00 EST',
      actual: null,
      consensus: 0.3,
      previous: 0.3,
      revisedPrevious: null,
      importance: 'CRITICAL',
      releaseStatus: 'SCHEDULED',
      officialSource: 'BLS',
      lastUpdate: now,
      cancellationStatus: 'NONE',
      reschedulingHistory: [],
      dataClass: 'DEMONSTRATION DATA',
      pitStatus: 'COMPLETE',
      unit: '%',
    },
  ];

  const insEv = db.prepare(
    `INSERT INTO emp008_economic_calendar (
      event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period,
      scheduled_at, original_timezone, utc_time, local_time, actual, consensus, previous, revised_previous,
      importance, release_status, official_source, last_update, cancellation_status, rescheduling_history_json,
      data_class, pit_status, unit, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insFp = db.prepare(
    `INSERT INTO emp008_first_print_archive (
      first_print_id, canonical_event_id, indicator_id, reference_period, version_no,
      actual_value, previous_value, consensus_value, published_at, available_at, source_id, record_hash, recorded_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insCons = db.prepare(
    `INSERT INTO emp008_consensus_snapshots (snapshot_id, canonical_event_id, provider_id, consensus_value, unit, reference_period, captured_at, available_at)
     VALUES (?, ?, 'LICENSED_NEWS_PROVIDER', ?, ?, ?, ?, ?)`
  );

  const insPit = db.prepare(
    `INSERT INTO emp008_point_in_time_registry (
      pit_id, canonical_event_id, record_type, record_ref_id, scheduled_at, event_at, published_at,
      publisher_timezone, retrieved_at, verified_at, available_at, updated_at, revision_available_at,
      system_recorded_at, pit_status, snapshot_json
    ) VALUES (?, ?, 'EVENT_RELEASE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const e of events) {
    insEv.run(
      e.eventId, e.canonicalEventId, e.eventName, e.country, e.currency, e.indicatorId, e.referencePeriod,
      e.scheduledAt, e.originalTimezone, e.utcTime, e.localTime, e.actual, e.consensus, e.previous, e.revisedPrevious,
      e.importance, e.releaseStatus, e.officialSource, e.lastUpdate, e.cancellationStatus, JSON.stringify(e.reschedulingHistory),
      e.dataClass, e.pitStatus, e.unit, now
    );

    // Pre-release Consensus Snapshot strictly before scheduledAt
    if (e.consensus !== null) {
      const capAt = new Date(Date.parse(e.scheduledAt) - 3600_000).toISOString();
      insCons.run(`CONS-${e.eventId}`, e.canonicalEventId, e.consensus, e.unit, e.referencePeriod, capAt, capAt);
    }

    if (e.releaseStatus === 'RELEASED') {
      const fpHash = canonicalJsonHash({ cid: e.canonicalEventId, actual: e.actual, previous: e.previous, pub: e.lastUpdate });
      insFp.run(
        `FP-${e.eventId}-V1`,
        e.canonicalEventId,
        e.indicatorId,
        e.referencePeriod,
        e.actual,
        e.previous,
        e.consensus,
        e.scheduledAt,
        e.lastUpdate,
        e.officialSource,
        fpHash,
        e.lastUpdate
      );

      // Register bitemporal record
      insPit.run(
        `PIT-${e.eventId}-V1`,
        e.canonicalEventId,
        e.eventId,
        e.scheduledAt,
        e.scheduledAt,
        e.scheduledAt,
        e.originalTimezone,
        e.lastUpdate,
        e.lastUpdate,
        e.lastUpdate,
        e.lastUpdate,
        null,
        now,
        e.pitStatus,
        JSON.stringify({ actual: e.actual, previous: e.previous, consensus: e.consensus, version: 1 })
      );
    }
  }

  // Record explicit NFP Previous Revision separately without overwriting First-Print
  db.prepare(
    `INSERT INTO emp008_revised_data_archive (revision_id, canonical_event_id, indicator_id, reference_period, original_previous, revised_previous, revision_amount, revision_published_at, revision_available_at, source_id, recorded_at)
     VALUES ('REV8-NFP-202602', 'CAN-US-BLS-US_NFP-2026_02', 'US_NFP', '2026-02', 210, 228, 18, '2026-03-06T13:30:05.000Z', '2026-03-06T13:30:05.000Z', 'BLS', ?)`
  ).run(now);

  // Record Historical Sample for Surprise Z-score calculation on US_CPI_MOM (strictly prior to 2026-02-11)
  const histCpi = [
    ['SURP8-HIST-CPI-1', 'EVT8-CPI-202508', 'US_CPI_MOM', 0.2, 0.2, 0.0, '2025-09-11T12:30:05.000Z'],
    ['SURP8-HIST-CPI-2', 'EVT8-CPI-202509', 'US_CPI_MOM', 0.3, 0.2, 0.1, '2025-10-10T12:30:05.000Z'],
    ['SURP8-HIST-CPI-3', 'EVT8-CPI-202510', 'US_CPI_MOM', 0.2, 0.3, -0.1, '2025-11-13T13:30:05.000Z'],
    ['SURP8-HIST-CPI-4', 'EVT8-CPI-202511', 'US_CPI_MOM', 0.3, 0.3, 0.0, '2025-12-11T13:30:05.000Z'],
    ['SURP8-HIST-CPI-5', 'EVT8-CPI-202512', 'US_CPI_MOM', 0.3, 0.2, 0.1, '2026-01-14T13:30:05.000Z'],
  ] as const;
  const insSurp = db.prepare(
    `INSERT INTO emp008_actual_vs_forecast (surprise_id, event_id, indicator_id, actual_val, consensus_val, raw_surprise, standardized_z, z_status, historical_sample_n, economic_meaning, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'HISTORICAL_BASELINE', 0, 'Historical pre-sample observation', ?)`
  );
  for (const h of histCpi) {
    insSurp.run(h[0], h[1], h[2], h[3], h[4], h[5], h[6]);
  }

  // Record Pre-seeded News Identity + Verified Archive (with separate confirmation source) + Unconfirmed Sample
  const verifiedNewsId = 'NEWS8-NFP-202602-V1';
  const vContent = 'U.S. Nonfarm payroll employment increased by 145,000 in February, below 185K consensus; unemployment rate moved to 4.3%.';
  const vHash = sha256Hex(vContent);
  db.prepare(
    `INSERT INTO emp008_news_identity (
      news_id, canonical_event_id, headline, publisher, original_publisher, original_url, original_source_id,
      publication_timestamp, event_timestamp, retrieval_timestamp, availability_timestamp, verification_timestamp, update_timestamp,
      language, category, verification_status, source_confidence, confirmation_sources_json, conflicting_reports_json, correction_history_json,
      content_hash, version_id, full_context_text, is_demonstration_data, created_at
    ) VALUES (?, 'CAN-US-BLS-US_NFP-2026_02', 'US Feb Non-Farm Payrolls Print +145K vs +185K Consensus; Unemployment 4.3%', 'Bureau of Labor Statistics', 'Bureau of Labor Statistics', 'https://www.bls.gov/news.release/empsit.nr0.htm', 'BLS',
      '2026-03-06T13:30:02.000Z', '2026-03-06T13:30:00.000Z', '2026-03-06T13:30:04.000Z', '2026-03-06T13:30:05.000Z', '2026-03-06T13:30:05.000Z', '2026-03-06T13:30:05.000Z',
      'en', 'LABOR_MARKET', 'VERIFIED', 'HIGH', ?, '[]', '[]', ?, 'v1', ?, 1, ?)`
  ).run(verifiedNewsId, JSON.stringify(['BLS_OFFICIAL_RELEASE', 'ALFRED_VINTAGE_CONFIRMATION']), vHash, vContent, now);

  db.prepare(
    `INSERT INTO emp008_verified_news_archive (archive_id, news_id, version_id, verified_by_sources_json, evidence_hash, verified_at)
     VALUES ('VER8-NFP-202602', ?, 'v1', ?, ?, '2026-03-06T13:30:05.000Z')`
  ).run(verifiedNewsId, JSON.stringify(['BLS', 'ALFRED']), vHash);

  // Seed Deterministic XAUUSD M15 Market Reaction Bars surrounding the historical demonstration releases (-60m to +180m)
  const insBar = db.prepare(
    `INSERT OR IGNORE INTO emp008_market_bars (
      bar_id, dataset_version, instrument, timeframe, ts, iso_time, open, high, low, close,
      spread_price, dxy_close, us10y_nominal, us10y_real, price_source, price_type, is_demonstration
    ) VALUES (?, 'DEMO-XAUUSD-M15-V1', 'XAUUSD', 'M15', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNTHETIC_DEMO_EVENT_SERIES', 'SPOT_MID', 1)`
  );

  const eventReactionConfigs: Array<{ eventTsIso: string; baseGold: number; jumpPct: number; baseDxy: number; dxyJumpPct: number; nomBase: number; nomBps: number; realBase: number; realBps: number }> = [
    { eventTsIso: '2026-02-11T13:30:00.000Z', baseGold: 2885, jumpPct: -0.0042, baseDxy: 108.1, dxyJumpPct: 0.0038, nomBase: 4.52, nomBps: 7, realBase: 2.12, realBps: 5 },
    { eventTsIso: '2026-03-06T13:30:00.000Z', baseGold: 2912, jumpPct: 0.0068, baseDxy: 104.6, dxyJumpPct: -0.0052, nomBase: 4.28, nomBps: -8, realBase: 1.94, realBps: -7 },
    { eventTsIso: '2026-03-18T18:00:00.000Z', baseGold: 2940, jumpPct: 0.0055, baseDxy: 103.8, dxyJumpPct: -0.0031, nomBase: 4.21, nomBps: -5, realBase: 1.88, realBps: -4 },
    { eventTsIso: '2026-03-27T12:30:00.000Z', baseGold: 2962, jumpPct: 0.0031, baseDxy: 103.4, dxyJumpPct: -0.0022, nomBase: 4.18, nomBps: -3, realBase: 1.85, realBps: -3 },
  ];

  for (const cfg of eventReactionConfigs) {
    const t0 = Date.parse(cfg.eventTsIso);
    for (let step = -4; step <= 12; step++) {
      const ts = t0 + step * 15 * 60_000;
      const iso = new Date(ts).toISOString();
      const progress = step < 0 ? 0 : step === 0 ? 0.65 : step <= 2 ? 1.0 : step <= 4 ? 0.92 : 0.78;
      const gold = Number((cfg.baseGold * (1 + cfg.jumpPct * progress) + Math.sin(step * 0.7) * 0.6).toFixed(2));
      const spread = step === 0 || step === 1 ? 0.65 : 0.25;
      const dxy = Number((cfg.baseDxy * (1 + cfg.dxyJumpPct * progress)).toFixed(3));
      const nom = Number((cfg.nomBase + (cfg.nomBps / 100) * progress).toFixed(3));
      const real = Number((cfg.realBase + (cfg.realBps / 100) * progress).toFixed(3));
      insBar.run(
        `BAR8-${t0}-${step + 4}`,
        ts,
        iso,
        Number((gold - 1.1).toFixed(2)),
        Number((gold + (step === 0 ? 5.2 : 2.1)).toFixed(2)),
        Number((gold - (step === 0 ? 4.4 : 1.9)).toFixed(2)),
        gold,
        spread,
        dxy,
        nom,
        real
      );
    }
  }

  appendEmp008AuditLog('SYSTEM', 'SYSTEM_ADMIN', 'INIT_EMP008_REPOSITORIES', 'emp008_database', 'ALL_20_REPOSITORIES', {
    modelVersion: EMP008_MODEL_VERSION,
    seededSources: seededSourcesCount,
    seededIndicators: seededIndicatorsCount,
    seededEvents: events.length,
  });
}
