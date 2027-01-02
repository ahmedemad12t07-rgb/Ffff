import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import { appendAuditLog, db } from '../db.ts';
import { getRuntimeComputeProfile } from '../utils/runtimeProfile.ts';
import { sendInterMindMessage } from './interMindBus.ts';
import type { WorkerInputPayload, WorkerResearchOutputItem, WorkerResearchTask, WorkerResultMessage } from './canonicalResearchWorker.ts';
import {
  DUKASCOPY_SOURCE_ID,
  clearDukascopyArchiveCache,
  getDukascopyArchiveInventorySummary,
  getDukascopyCacheTelemetry,
  getDukascopyFileSha256,
  getDukascopyStrictIsOosSplit,
  isDukascopyArchiveAvailable,
  loadCompactHigherTfCloses,
  loadDukascopyBidAskArchive,
  type CompactHigherTfSeries,
  type DukascopyTimeframe,
} from './dukascopyArchiveAdapter.ts';
import {
  CANONICAL_FAMILY_PARAM_SCHEMAS,
  CANONICAL_RESEARCH_CODE_VERSION,
  STRICT_GOVERNANCE_THRESHOLDS,
  buildChronologicalBlockReturns,
  computeBenjaminiHochbergFdr,
  computeContractConfigHash,
  computeCscvPbo,
  computeDeflatedSharpeRatio,
  executeCanonicalResearchOn6YrArchiveAsync,
  runEmp006LiquidityLabAdapter,
  runEmp007ExecutionCostAdapter,
  validateAndResolveFamilyParameters,
  type CanonicalResearchContract,
  type CanonicalStatisticalValidation,
  type CanonicalStrategyFamily,
  type CanonicalValidationMetrics,
} from './canonicalResearchContract.ts';
import {
  clearCsvArchiveCache,
  getCsvArchiveCacheTelemetry,
} from './historicalCsvArchiveEngine.ts';
import { evaluateSessionAndLiquidityConditions } from './emp010SessionEngine.ts';
import { buildAll12PeerContracts } from '../../EMP_007_EXECUTION/backend/governanceReportsContracts.ts';
import { dispatchInstitutionalHandoff } from '../../EMP_005_QUANT/backend/governance/portfolioFailureAndHandoffEngine.ts';
import { ingestAndValidateDataset } from '../../EMP_006_LIQUIDITY/backend_ts/dataEngine.ts';
import { buildInstitutionalContractPacket } from '../../EMP_006_LIQUIDITY/backend_ts/governanceReportAndHandoffEngine.ts';
import { ensureEmp005Database } from '../../EMP_005_QUANT/database/repositories/sqliteEmp005Repo.ts';
import { ensureEmp006Database } from '../../EMP_006_LIQUIDITY/backend_ts/db.ts';
import { ensureEmp007Database } from '../../EMP_007_EXECUTION/backend/db.ts';

// ═════════════════════════════════════════════════════════════════════════════
// STRATEGIC RESEARCH ORCHESTRATOR (Sections 5, 7, 8, 9, 10, 11 & 18)
// Connects MGR-002 ↔ EMP-005 ↔ EMP-006 ↔ EMP-007 ↔ EMP-010 ↔ MGR-003 ↔ MGR-004 ↔ CEO-001
// Bounded autonomous quantitative research loop, real task delegation, handoff
// consumption, offline evidence reconciliation, throughput metrics, and automatic
// CEO-001 strategy submission (ZERO auto-approval, ZERO live/broker trading).
// ═════════════════════════════════════════════════════════════════════════════

const EVIDENCE_DIR = path.resolve(process.cwd(), 'data/research_evidence');
const EMP006_SNAPSHOT_DIR = path.join(EVIDENCE_DIR, 'emp006_snapshots');

function persistAndCompactEmp006Context<T extends {
  datasetId: string;
  levels?: unknown[];
  events?: unknown[];
  [key: string]: unknown;
}>(rawContext: T): Omit<T, 'levels' | 'events'> & { snapshotRef: string | null; snapshotSha256: string | null } {
  const { levels, events, ...compact } = rawContext;
  const hasArrays = Array.isArray(levels) || Array.isArray(events);
  if (!hasArrays) {
    return { ...compact, snapshotRef: null, snapshotSha256: null };
  }
  const safeId = String(rawContext.datasetId || `DS6-${Date.now()}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
  const rawPayload = JSON.stringify({
    datasetId: rawContext.datasetId,
    levels: levels ?? [],
    events: events ?? [],
  });
  const snapshotSha256 = crypto.createHash('sha256').update(rawPayload, 'utf8').digest('hex');
  const relRef = `data/research_evidence/emp006_snapshots/${safeId}.json.gz`;
  if (process.env.VITEST !== 'true') {
    fs.mkdirSync(EMP006_SNAPSHOT_DIR, { recursive: true });
    const absPath = path.join(EMP006_SNAPSHOT_DIR, `${safeId}.json.gz`);
    if (!fs.existsSync(absPath)) {
      fs.writeFileSync(absPath, zlib.gzipSync(Buffer.from(rawPayload, 'utf8')));
    }
  }
  return {
    ...compact,
    snapshotRef: relRef,
    snapshotSha256,
  };
}
const DEFAULT_BATCH_SIZE = 6;
const MAX_BATCH_SIZE = 120;
const getMaxResearchRssMb = () => getRuntimeComputeProfile().maxResearchRssMb;

// Single-flight protection: prevents concurrent research cycles from stacking RSS on 512MB hosts.
let activeResearchCycleId: string | null = null;
let activeResearchCycleTimeframe: DukascopyTimeframe | null = null;
let activeResearchCycleStartedAt: string | null = null;

export function getActiveResearchCycleStatus() {
  return {
    inFlight: activeResearchCycleId !== null,
    cycleId: activeResearchCycleId,
    timeframe: activeResearchCycleTimeframe,
    startedAt: activeResearchCycleStartedAt,
  };
}

export function getUnifiedHistoricalCacheTelemetry() {
  const dukascopy = getDukascopyCacheTelemetry();
  const csvArchive = getCsvArchiveCacheTelemetry();
  return {
    dukascopy,
    csvArchive,
    totalEstimatedBytes: dukascopy.estimatedCacheBytes + csvArchive.estimatedTotalBytes,
    combinedMaxBudgetBytes: dukascopy.maxCacheBytes + csvArchive.maxCacheBytes,
  };
}

export function clearAllHistoricalCaches(): void {
  clearDukascopyArchiveCache();
  clearCsvArchiveCache();
}

let masterCycleInFlightProbe: (() => boolean) | null = null;

export function registerMasterCycleInFlightProbe(probe: (() => boolean) | null): void {
  masterCycleInFlightProbe = probe;
}

const ESTIMATED_EXTRA_RSS_MB_BY_TF: Record<DukascopyTimeframe, number> = {
  D1: 20,
  H4: 45,
  H1: 95,
  M30: 155,
  M15: 250,
  M5: 420,
};

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function getProcessMemoryMb() {
  const m = process.memoryUsage();
  return {
    rssMb: Number((m.rss / (1024 * 1024)).toFixed(2)),
    heapUsedMb: Number((m.heapUsed / (1024 * 1024)).toFixed(2)),
    heapTotalMb: Number((m.heapTotal / (1024 * 1024)).toFixed(2)),
    externalMb: Number((m.external / (1024 * 1024)).toFixed(2)),
  };
}

function addColumnIfMissing(tableName: string, columnDef: string, columnName: string): void {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnDef}`);
  }
}

export function ensureStrategicOrchestratorTables(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_cycles (
      cycle_id TEXT PRIMARY KEY,
      trigger_source TEXT NOT NULL,
      status TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      data_source TEXT NOT NULL,
      archive_sha256 TEXT,
      batch_size INTEGER NOT NULL,
      hypotheses_generated INTEGER NOT NULL DEFAULT 0,
      experiments_run INTEGER NOT NULL DEFAULT 0,
      cache_hits INTEGER NOT NULL DEFAULT 0,
      preliminary_rejected INTEGER NOT NULL DEFAULT 0,
      full_validations_run INTEGER NOT NULL DEFAULT 0,
      strict_gates_passed INTEGER NOT NULL DEFAULT 0,
      ceo_submissions_created INTEGER NOT NULL DEFAULT 0,
      slowest_stage TEXT,
      stage_timings_json TEXT NOT NULL DEFAULT '{}',
      summary_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS research_hypotheses_queue (
      hypothesis_id TEXT PRIMARY KEY,
      cycle_id TEXT,
      family TEXT NOT NULL,
      strategy_code TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      config_hash TEXT NOT NULL UNIQUE,
      archive_sha256 TEXT,
      status TEXT NOT NULL DEFAULT 'QUEUED',
      assigned_unit TEXT NOT NULL DEFAULT 'EMP-005',
      task_id TEXT,
      experiment_id TEXT,
      is_profit_factor REAL,
      is_trades INTEGER,
      oos_profit_factor REAL,
      oos_trades INTEGER,
      oos_net_profit REAL,
      dsr_value REAL,
      pbo_value REAL,
      bootstrap_ci_low REAL,
      mc_dd95_pct REAL,
      walk_forward_positive INTEGER,
      walk_forward_total INTEGER,
      rejection_reason TEXT,
      screen_ms INTEGER,
      full_val_ms INTEGER,
      contract_json TEXT NOT NULL,
      result_summary_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rhq_status ON research_hypotheses_queue(status);
    CREATE INDEX IF NOT EXISTS idx_rhq_cycle ON research_hypotheses_queue(cycle_id);

    CREATE TABLE IF NOT EXISTS research_handoff_consumptions (
      consumption_id TEXT PRIMARY KEY,
      source_table TEXT NOT NULL,
      source_record_id TEXT NOT NULL,
      source_unit TEXT NOT NULL,
      consumer_unit TEXT NOT NULL DEFAULT 'MGR-002',
      strategy_id TEXT,
      review_status TEXT NOT NULL,
      review_notes TEXT NOT NULL,
      payload_hash TEXT,
      consumed_at TEXT NOT NULL,
      UNIQUE(source_table, source_record_id, consumer_unit)
    );

    CREATE TABLE IF NOT EXISTS research_throughput_metrics (
      metric_id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      window_date TEXT NOT NULL,
      hypotheses_count INTEGER NOT NULL,
      experiments_count INTEGER NOT NULL,
      backtests_count INTEGER NOT NULL,
      cache_hits INTEGER NOT NULL,
      median_time_to_screen_ms REAL,
      median_time_to_full_val_ms REAL,
      rejection_rate REAL NOT NULL,
      top_rejection_reason TEXT,
      slowest_stage TEXT,
      duration_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ceo_strategy_submissions (
      submission_id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      strategy_version TEXT NOT NULL,
      validation_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'READY_FOR_CEO',
      dossier_json TEXT NOT NULL,
      mgr003_status TEXT NOT NULL,
      mgr004_status TEXT NOT NULL,
      ceo_decision_by TEXT,
      ceo_decision_notes TEXT,
      inter_mind_message_id TEXT,
      submitted_at TEXT NOT NULL,
      decided_at TEXT,
      UNIQUE(strategy_id, strategy_version, validation_hash)
    );

    -- Append-only non-destructive archive for superseded V1 derived queue rows
    CREATE TABLE IF NOT EXISTS research_hypotheses_archive (
      archive_id TEXT PRIMARY KEY,
      original_hypothesis_id TEXT NOT NULL,
      original_cycle_id TEXT,
      family TEXT NOT NULL,
      strategy_code TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      archive_sha256 TEXT,
      original_status TEXT NOT NULL,
      original_experiment_id TEXT,
      original_code_version TEXT,
      is_profit_factor REAL,
      is_trades INTEGER,
      oos_profit_factor REAL,
      oos_trades INTEGER,
      oos_net_profit REAL,
      dsr_value REAL,
      pbo_value REAL,
      bootstrap_ci_low REAL,
      mc_dd95_pct REAL,
      walk_forward_positive INTEGER,
      walk_forward_total INTEGER,
      rejection_reason TEXT,
      contract_json TEXT NOT NULL,
      result_summary_json TEXT,
      archived_reason TEXT NOT NULL,
      superseded_by_cycle_id TEXT,
      original_updated_at TEXT,
      archived_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rha_code_tf ON research_hypotheses_archive(strategy_code, timeframe);
  `);

  // Backward-compatible additive columns on research_hypotheses_queue
  addColumnIfMissing('research_hypotheses_queue', 'methodology_version TEXT', 'methodology_version');
  addColumnIfMissing('research_hypotheses_queue', 'code_version TEXT', 'code_version');
  addColumnIfMissing('research_hypotheses_queue', 'effective_params_json TEXT', 'effective_params_json');
  addColumnIfMissing('research_hypotheses_queue', 'dsr_method TEXT', 'dsr_method');
  addColumnIfMissing('research_hypotheses_queue', 'pbo_method TEXT', 'pbo_method');
  addColumnIfMissing('research_hypotheses_queue', 'bh_fdr_q REAL', 'bh_fdr_q');
  addColumnIfMissing('research_hypotheses_queue', 'bonferroni_p REAL', 'bonferroni_p');
  addColumnIfMissing('research_hypotheses_queue', 'block_bootstrap_ci_low REAL', 'block_bootstrap_ci_low');
  addColumnIfMissing('research_hypotheses_queue', 'perm_mc_dd95_pct REAL', 'perm_mc_dd95_pct');

  // Additive throughput/memory columns on research_cycles
  addColumnIfMissing('research_cycles', 'duplicate_hypotheses_rejected INTEGER NOT NULL DEFAULT 0', 'duplicate_hypotheses_rejected');
  addColumnIfMissing('research_cycles', 'unique_hypotheses_tested INTEGER NOT NULL DEFAULT 0', 'unique_hypotheses_tested');
  addColumnIfMissing('research_cycles', 'peak_rss_mb REAL', 'peak_rss_mb');

  // Persistent bounded autonomous research job queue (single scheduler, lease + heartbeat + retry/backoff + dead-letter)
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_job_queue (
      job_id TEXT PRIMARY KEY,
      timeframe TEXT NOT NULL,
      batch_size INTEGER NOT NULL DEFAULT 6,
      priority INTEGER NOT NULL DEFAULT 50,
      status TEXT NOT NULL DEFAULT 'QUEUED',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      lease_owner TEXT,
      lease_expires_at TEXT,
      heartbeat_at TEXT,
      next_run_at TEXT NOT NULL,
      last_error TEXT,
      cycle_id TEXT,
      idempotency_key TEXT UNIQUE,
      trigger_source TEXT NOT NULL DEFAULT 'SCHEDULER',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_rjq_claim ON research_job_queue(status, next_run_at, priority);
    CREATE INDEX IF NOT EXISTS idx_rjq_lease ON research_job_queue(lease_expires_at);
  `);
}

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2)) : sorted[mid];
}

// ── 1. Real Task Delegation Lifecycle (Section 5) ───────────────────────────

export interface DelegateTaskInput {
  assignedAgentId: 'EMP-005' | 'EMP-006' | 'EMP-007' | 'EMP-010' | 'MGR-003' | 'MGR-004';
  supervisorId?: string;
  title: string;
  description: string;
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  acceptanceCriteria: string;
  attachedData?: Record<string, unknown>;
  idempotencyKey?: string;
}

export function delegateResearchTask(input: DelegateTaskInput, actorId = 'MGR-002') {
  ensureStrategicOrchestratorTables();
  const now = new Date().toISOString();
  const deadline = new Date(Date.now() + 24 * 3600_000).toISOString();
  const taskId = input.idempotencyKey
    ? `TSK-RES-${sha256(input.idempotencyKey).slice(0, 12).toUpperCase()}`
    : `TSK-RES-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const existing = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(taskId) as Record<string, unknown> | undefined;
  if (existing) {
    return { taskId, deduplicated: true, task: existing };
  }

  const assignmentId = `ASN-${sha256(`${taskId}|${input.assignedAgentId}`).slice(0, 12).toUpperCase()}`;
  const supervisorId = input.supervisorId ?? 'MGR-002';

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO tasks (
        id, title, description, assigned_agent_id, supervisor_id, priority,
        deadline, acceptance_criteria, attached_data, status, verification_status,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'IN_PROGRESS', 'UNVERIFIED', ?, ?, ?)`
    ).run(
      taskId,
      input.title,
      input.description,
      input.assignedAgentId,
      supervisorId,
      input.priority ?? 'HIGH',
      deadline,
      input.acceptanceCriteria,
      input.attachedData ? JSON.stringify(input.attachedData) : null,
      actorId,
      now,
      now
    );

    db.prepare(
      `INSERT OR IGNORE INTO task_assignments (id, task_id, agent_id, assigned_by, assigned_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(assignmentId, taskId, input.assignedAgentId, supervisorId, now);
  });
  tx();

  let messageId: string | null = null;
  try {
    const res = sendInterMindMessage({
      senderId: supervisorId,
      receiverId: input.assignedAgentId,
      taskId,
      subject: `Research Task Assignment · ${taskId}`,
      body: `${input.title}: ${input.description}`,
      messageType: 'TASK_ASSIGNMENT',
      priority: input.priority ?? 'HIGH',
      payload: input.attachedData ?? {},
      requiredAction: 'EXECUTE_AND_RETURN_VERIFIED_EVIDENCE',
      idempotencyKey: `tsk-assign-${taskId}`,
      idPrefix: 'TSKA',
    });
    messageId = res.message.id;
  } catch {
    // Non-fatal if unit row absent during isolated test
  }

  appendAuditLog(actorId, 'DIRECTOR', 'RESEARCH_TASK_DELEGATED', 'tasks', taskId, {
    assignedAgentId: input.assignedAgentId,
    supervisorId,
    messageId,
  });

  return {
    taskId,
    assignmentId,
    messageId,
    deduplicated: false,
    task: db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(taskId),
  };
}

export function completeResearchTask(
  taskId: string,
  assignedAgentId: string,
  resultSummary: Record<string, unknown>,
  status: 'COMPLETED' | 'FAILED' = 'COMPLETED',
  supervisorId = 'MGR-002'
) {
  const now = new Date().toISOString();
  const verStatus = status === 'COMPLETED' ? 'EVIDENCE_RETURNED' : 'FAILED_EXECUTION';
  const tx = db.transaction(() => {
    const current = db.prepare(`SELECT status FROM tasks WHERE id = ?`).get(taskId) as { status: string } | undefined;
    if (!current) return false;
    db.prepare(
      `UPDATE tasks SET status = ?, verification_status = ?, attached_data = ?, updated_at = ? WHERE id = ?`
    ).run(status, verStatus, JSON.stringify(resultSummary), now, taskId);

    // Increment real task_count strictly once on genuine transition to COMPLETED
    if (status === 'COMPLETED' && current.status !== 'COMPLETED') {
      db.prepare(
        `UPDATE agents SET status = 'ACTIVE', task_count = task_count + 1, last_task = ?, last_updated = ? WHERE id = ?`
      ).run(`${taskId} · ${String(resultSummary.summary ?? 'completed').slice(0, 80)}`, now, assignedAgentId);
    }
    return true;
  });
  const updated = tx();
  if (!updated) return { updated: false, taskId };

  try {
    sendInterMindMessage({
      senderId: assignedAgentId,
      receiverId: supervisorId,
      taskId,
      subject: `Task Result [${status}] · ${taskId}`,
      body: JSON.stringify(resultSummary).slice(0, 800),
      messageType: 'TASK_RESULT',
      priority: status === 'FAILED' ? 'HIGH' : 'MEDIUM',
      payload: resultSummary,
      idempotencyKey: `tsk-result-${taskId}-${status}`,
      idPrefix: 'TSKR',
    });
  } catch {
    // Non-fatal in minimal test fixtures
  }

  return { updated: true, taskId, status, verificationStatus: verStatus };
}

// ── 2. Canonical Strategy Bridge: EMP-005 → MGR-002 (Section 6) ─────────────

export function syncEmp005StrategiesToCanonicalRegistry(actorId = 'MGR-002') {
  ensureStrategicOrchestratorTables();
  const now = new Date().toISOString();
  const definitions = [
    {
      id: 'EMP5-STRAT-001',
      code: 'QSTR-001',
      name: 'EMP-005 Causal EMA Cross + ATR Trend Continuation (M15/H1)',
      marketRegime: 'TRENDING',
      timeframe: 'M15',
      hypothesis: 'Causal EMA(12)/EMA(26) trend alignment gated by ADX(14)>=18 and H1 slope continuation captures institutional XAUUSD momentum after spread/slippage.',
      entryRules: 'EMA(fast) > EMA(slow) with ADX(14) >= adxMin and H1 causal slope aligned; fill next bar open Ask (BUY) / Bid (SELL).',
      exitRules: 'Conservative SL-first intrabar check or opposing EMA cross exit.',
      stopLossRule: '1.5 * ATR(14) protective stop.',
      takeProfitRule: '2.0R take profit target.',
      params: { fastMa: 12, slowMa: 26, atrMultSl: 1.5, rrRatio: 2.0, adxMin: 18 },
    },
    {
      id: 'EMP5-STRAT-002',
      code: 'QSTR-002',
      name: 'EMP-005 Volatility-Gated Z-Score Mean Reversion (M15)',
      marketRegime: 'RANGING',
      timeframe: 'M15',
      hypothesis: 'Mean reversion from Z-Score(20) extremes with RSI(14) confirmation during low-ADX ranging regimes yields positive expectancy after Bid/Ask costs.',
      entryRules: 'Z-Score(20) <= -1.8 & RSI(14) <= 32 (BUY) or >= +1.8 & RSI >= 68 (SELL) while ADX(14) <= 26.',
      exitRules: 'Conservative SL-first intrabar check or opposing Z-Score mean reversion exit.',
      stopLossRule: '1.5 * ATR(14) protective stop.',
      takeProfitRule: '2.0R take profit target.',
      params: { fastMa: 10, slowMa: 30, atrMultSl: 1.5, rrRatio: 2.0, adxMax: 26, zScoreEntry: 1.8 },
    },
  ];

  const synced: string[] = [];
  const skipped: string[] = [];

  for (const def of definitions) {
    const existing = db.prepare(`SELECT id, status FROM strategies WHERE id = ? OR code = ?`).get(def.id, def.code) as
      | { id: string; status: string }
      | undefined;
    if (existing) {
      skipped.push(existing.id);
      continue;
    }

    const tx = db.transaction(() => {
      // Strictly DRAFT / NOT_RUN / NOT_APPROVED — NEVER auto-approved!
      db.prepare(
        `INSERT INTO strategies (
          id, name, code, status, market_regime, timeframe,
          backtest_status, oos_status, demo_status,
          hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
          trade_management, no_trade_conditions, risk_notes,
          params_json, current_version, created_at, updated_at
        ) VALUES (?, ?, ?, 'DRAFT', ?, ?, 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', ?, ?, ?, ?, ?, ?, ?, ?, ?, '1.0.0', ?, ?)`
      ).run(
        def.id,
        def.name,
        def.code,
        def.marketRegime,
        def.timeframe,
        def.hypothesis,
        def.entryRules,
        def.exitRules,
        def.stopLossRule,
        def.takeProfitRule,
        'Single open position, strict Bid/Ask next-bar-open execution.',
        'Avoid rollover hours, abnormal spreads, and unvalidated regimes.',
        'NO_LIVE_TRADING_RESEARCH_ONLY. Registered from EMP-005 as DRAFT pending full 6Y validation and independent MGR-003/MGR-004/CEO-001 approval.',
        JSON.stringify(def.params),
        now,
        now
      );

      db.prepare(
        `INSERT OR IGNORE INTO strategy_versions (
          id, strategy_id, version, changelog, params_json, created_by, created_at
        ) VALUES (?, ?, '1.0.0', ?, ?, ?, ?)`
      ).run(
        `SVER-${def.code}-100`,
        def.id,
        'Initial canonical registration bridged from EMP-005 research registry (DRAFT).',
        JSON.stringify(def.params),
        actorId,
        now
      );

      db.prepare(
        `INSERT OR IGNORE INTO mgr2_strategy_protocols (
          strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk,
          oos_verified, walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo,
          validation_notes, updated_at
        ) VALUES (?, '[]', 1, 'NOT_EVALUATED', 0, 0, 0, 0, 0, ?, ?)`
      ).run(def.id, 'Bridged from EMP-005 into MGR-002 canonical registry; pending validation.', now);

      db.prepare(
        `INSERT OR IGNORE INTO mgr2_approval_gates (
          strategy_id, development_done, historical_testing_done, oos_validation_done,
          realistic_cost_done, robustness_testing_done, mgr003_risk_review_status,
          mgr004_quality_review_status, ceo_approval_status, demo_trading_eligible,
          current_gate, blocking_reasons_json, updated_at
        ) VALUES (?, 1, 0, 0, 0, 0, 'PENDING', 'PENDING', 'PENDING', 0, 'HISTORICAL_TESTING', ?, ?)`
      ).run(def.id, JSON.stringify(['Pending 6-year Dukascopy Bid+Ask validation and independent reviews']), now);
    });
    tx();
    synced.push(def.id);
  }

  return { synced, skipped, totalCanonicalStrategies: (db.prepare(`SELECT COUNT(*) AS c FROM strategies`).get() as { c: number }).c };
}

// ── 3. Real Handoff Consumption Loop (Section 7) ────────────────────────────

export function consumeSubordinateHandoffs() {
  ensureStrategicOrchestratorTables();
  ensureEmp005Database();
  ensureEmp006Database();
  ensureEmp007Database();

  const now = new Date().toISOString();
  const consumed: Array<{ sourceTable: string; recordId: string; sourceUnit: string; reviewStatus: string }> = [];

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO research_handoff_consumptions (
      consumption_id, source_table, source_record_id, source_unit, consumer_unit,
      strategy_id, review_status, review_notes, payload_hash, consumed_at
    ) VALUES (?, ?, ?, ?, 'MGR-002', ?, ?, ?, ?, ?)`
  );

  // EMP-005 handoffs
  const emp5Rows = db.prepare(`SELECT handoff_id, target_unit, strategy_id, payload_json, status FROM emp005_handoffs`).all() as Array<{
    handoff_id: string;
    target_unit: string;
    strategy_id: string | null;
    payload_json: string;
    status: string;
  }>;
  for (const r of emp5Rows) {
    const hash = sha256(r.payload_json);
    const id = `CONS-E5-${sha256(r.handoff_id).slice(0, 12).toUpperCase()}`;
    const reviewStatus = r.status === 'BLOCKED' ? 'ACKNOWLEDGED_BLOCKED' : 'CONSUMED_QUEUED_FOR_REVIEW';
    const info = insertStmt.run(id, 'emp005_handoffs', r.handoff_id, 'EMP-005', r.strategy_id, reviewStatus, `Reviewed EMP-005 handoff targeting ${r.target_unit} (status=${r.status}).`, hash, now);
    if (info.changes > 0) consumed.push({ sourceTable: 'emp005_handoffs', recordId: r.handoff_id, sourceUnit: 'EMP-005', reviewStatus });
  }

  // EMP-006 contracts
  const emp6Rows = db.prepare(`SELECT packet_id, target_employee, contract_type, payload_hash FROM emp006_contracts`).all() as Array<{
    packet_id: string;
    target_employee: string;
    contract_type: string;
    payload_hash: string;
  }>;
  for (const r of emp6Rows) {
    const id = `CONS-E6-${sha256(r.packet_id).slice(0, 12).toUpperCase()}`;
    const info = insertStmt.run(id, 'emp006_contracts', r.packet_id, 'EMP-006', null, 'CONSUMED_LIQUIDITY_CONTEXT', `Reviewed EMP-006 ${r.contract_type} contract targeting ${r.target_employee}.`, r.payload_hash, now);
    if (info.changes > 0) consumed.push({ sourceTable: 'emp006_contracts', recordId: r.packet_id, sourceUnit: 'EMP-006', reviewStatus: 'CONSUMED_LIQUIDITY_CONTEXT' });
  }

  // EMP-007 peer contracts
  const emp7Rows = db.prepare(`SELECT contract_id, source_id, destination_id, quality_status, contract_json FROM emp007_peer_contracts`).all() as Array<{
    contract_id: string;
    source_id: string;
    destination_id: string;
    quality_status: string;
    contract_json: string;
  }>;
  for (const r of emp7Rows) {
    if (r.source_id !== 'EMP-007' && r.destination_id !== 'MGR-002') continue;
    const id = `CONS-E7-${sha256(r.contract_id).slice(0, 12).toUpperCase()}`;
    const info = insertStmt.run(id, 'emp007_peer_contracts', r.contract_id, 'EMP-007', null, r.quality_status === 'VALID' ? 'CONSUMED_COST_MODEL' : 'ACKNOWLEDGED_LIMITED', `Reviewed EMP-007 contract ${r.contract_id} (${r.source_id} -> ${r.destination_id}, quality=${r.quality_status}).`, sha256(r.contract_json), now);
    if (info.changes > 0) consumed.push({ sourceTable: 'emp007_peer_contracts', recordId: r.contract_id, sourceUnit: 'EMP-007', reviewStatus: r.quality_status });
  }

  const totalConsumed = (db.prepare(`SELECT COUNT(*) AS c FROM research_handoff_consumptions`).get() as { c: number }).c;
  return { newlyConsumed: consumed.length, totalConsumed, items: consumed };
}

// ── 3B. MGR-002 Department Supervision & Inactive Subordinate Detection ────

export interface SubordinateHealthRecord {
  id: string;
  nameAr: string;
  nameEn: string;
  status: string;
  taskCount: number;
  lastUpdated: string | null;
  inboundMessagesFromMgr2: number;
  outboundMessagesToMgr2: number;
  lastResearchTaskId: string | null;
  lastResearchTaskStatus: string | null;
  stuckTasksCount: number;
  failedTasksCount: number;
  inactiveOrDegraded: boolean;
  flagReason: string | null;
}

export function auditMgr002DepartmentHealth(options?: {
  staleTaskThresholdMs?: number;
  recoverStaleTasks?: boolean;
}) {
  ensureStrategicOrchestratorTables();
  const staleMs = options?.staleTaskThresholdMs ?? 30 * 60_000;
  const recoverStale = options?.recoverStaleTasks ?? false;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleCutoffIso = new Date(nowMs - staleMs).toISOString();

  let recoveredStaleTaskIds: string[] = [];
  if (recoverStale && activeResearchCycleId === null) {
    const staleRows = db
      .prepare(
        `SELECT id, assigned_agent_id FROM tasks
         WHERE supervisor_id = 'MGR-002' AND status = 'IN_PROGRESS' AND id LIKE 'TSK-RES-%' AND updated_at <= ?`
      )
      .all(staleCutoffIso) as Array<{ id: string; assigned_agent_id: string }>;
    for (const st of staleRows) {
      completeResearchTask(
        st.id,
        st.assigned_agent_id,
        { summary: 'STALE_TASK_TIMEOUT detected by MGR-002 supervision audit', cutoffIso: staleCutoffIso },
        'FAILED',
        'MGR-002'
      );
      recoveredStaleTaskIds.push(st.id);
    }
  }

  let subordinates: Array<{
    id: string;
    name_ar: string;
    name_en: string;
    status: string;
    task_count: number;
    last_updated: string | null;
  }> = [];
  try {
    subordinates = db
      .prepare(
        `SELECT id, name_ar, name_en, status, task_count, last_updated
         FROM agents WHERE supervisor_id = 'MGR-002' ORDER BY id`
      )
      .all() as typeof subordinates;
  } catch {
    subordinates = [];
  }

  const records: SubordinateHealthRecord[] = subordinates.map((s) => {
    const msgIn = (
      db.prepare(`SELECT COUNT(*) AS c FROM agent_messages WHERE sender_id = 'MGR-002' AND receiver_id = ?`).get(s.id) as { c: number }
    ).c;
    const msgOut = (
      db.prepare(`SELECT COUNT(*) AS c FROM agent_messages WHERE sender_id = ? AND receiver_id = 'MGR-002'`).get(s.id) as { c: number }
    ).c;
    const lastTask = db
      .prepare(`SELECT id, status FROM tasks WHERE assigned_agent_id = ? AND id LIKE 'TSK-RES-%' ORDER BY updated_at DESC LIMIT 1`)
      .get(s.id) as { id: string; status: string } | undefined;
    const stuckCount = (
      db.prepare(
        `SELECT COUNT(*) AS c FROM tasks
         WHERE assigned_agent_id = ? AND supervisor_id = 'MGR-002' AND status = 'IN_PROGRESS' AND updated_at <= ?`
      ).get(s.id, staleCutoffIso) as { c: number }
    ).c;
    const failedCount = (
      db.prepare(
        `SELECT COUNT(*) AS c FROM tasks
         WHERE assigned_agent_id = ? AND supervisor_id = 'MGR-002' AND status = 'FAILED'`
      ).get(s.id) as { c: number }
    ).c;

    const reasons: string[] = [];
    if (s.status !== 'ACTIVE') reasons.push(`STATUS_${s.status}`);
    if (stuckCount > 0) reasons.push(`STUCK_TASKS_${stuckCount}`);
    if (lastTask?.status === 'FAILED') reasons.push('LAST_RESEARCH_TASK_FAILED');
    if (msgIn === 0 || msgOut === 0) reasons.push('MISSING_TWO_WAY_MESSAGES');

    return {
      id: s.id,
      nameAr: s.name_ar,
      nameEn: s.name_en,
      status: s.status,
      taskCount: Number(s.task_count ?? 0),
      lastUpdated: s.last_updated,
      inboundMessagesFromMgr2: msgIn,
      outboundMessagesToMgr2: msgOut,
      lastResearchTaskId: lastTask?.id ?? null,
      lastResearchTaskStatus: lastTask?.status ?? null,
      stuckTasksCount: stuckCount,
      failedTasksCount: failedCount,
      inactiveOrDegraded: reasons.length > 0,
      flagReason: reasons.length > 0 ? reasons.join(', ') : null,
    };
  });

  const inactiveCount = records.filter((r) => r.inactiveOrDegraded).length;
  const activeCount = records.filter((r) => r.status === 'ACTIVE').length;
  const totalTwoWayConnected = records.filter((r) => r.inboundMessagesFromMgr2 > 0 && r.outboundMessagesToMgr2 > 0).length;

  let mgr2Row: { status?: string; task_count?: number; last_updated?: string } | undefined;
  try {
    mgr2Row = db.prepare(`SELECT status, task_count, last_updated FROM agents WHERE id = 'MGR-002'`).get() as typeof mgr2Row;
  } catch {
    mgr2Row = undefined;
  }

  let functionalUnitsCount = 0;
  try {
    functionalUnitsCount = (
      db.prepare(`SELECT COUNT(*) AS c FROM mgr2_functional_units WHERE is_physical_employee = 0`).get() as { c: number }
    ).c;
  } catch {
    functionalUnitsCount = 0;
  }

  return {
    checkedAt: nowIso,
    managerId: 'MGR-002',
    managerStatus: mgr2Row?.status ?? 'UNKNOWN',
    managerOrchestratedCycles: Number(mgr2Row?.task_count ?? 0),
    directSubordinatesCount: records.length,
    activeSubordinatesCount: activeCount,
    inactiveOrFlaggedCount: inactiveCount,
    twoWayConnectedCount: totalTwoWayConnected,
    recoveredStaleTaskIds,
    designedFunctionalUnitsNonPhysical: functionalUnitsCount,
    subordinates: records,
  };
}

// ── 4. Offline Evidence Reconciliation (Section 11 — read-only index) ───────

export function reconcileOfflineEvidenceInventory() {
  if (!fs.existsSync(EVIDENCE_DIR)) {
    return { available: false, fileCount: 0, files: [], databaseUrlConfigured: Boolean(process.env.DATABASE_URL) };
  }
  const files = fs
    .readdirSync(EVIDENCE_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((fileName) => {
      const fullPath = path.join(EVIDENCE_DIR, fileName);
      const stat = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      return {
        fileName,
        bytes: stat.size,
        modifiedAtUtc: stat.mtime.toISOString(),
        sha256: sha256(raw),
      };
    });
  return {
    available: true,
    directory: 'data/research_evidence',
    fileCount: files.length,
    databaseUrlConfigured: Boolean(process.env.DATABASE_URL),
    persistenceDisclosure: process.env.DATABASE_URL
      ? 'POSTGRES_MIRROR_CONFIGURED'
      : 'LOCAL_SQLITE_ONLY_DATABASE_URL_UNSET',
    files,
  };
}

// ── 5. Bounded High-Throughput Hypothesis Generator (13 Families + Dedup) ──

export const NEAR_DUPLICATE_PARAM_DISTANCE_THRESHOLD = 0.08;

export function computeNormalizedParamDistance(
  family: CanonicalStrategyFamily,
  a: Record<string, number>,
  b: Record<string, number>
): number {
  const schema = CANONICAL_FAMILY_PARAM_SCHEMAS[family];
  if (!schema || schema.length === 0) return 1;
  let sqSum = 0;
  let dims = 0;
  for (const spec of schema) {
    const span = spec.max - spec.min;
    if (span <= 0) continue;
    const va = typeof a[spec.key] === 'number' ? a[spec.key] : spec.defaultValue;
    const vb = typeof b[spec.key] === 'number' ? b[spec.key] : spec.defaultValue;
    const normDiff = (va - vb) / span;
    sqSum += normDiff * normDiff;
    dims += 1;
  }
  return dims > 0 ? Number(Math.sqrt(sqSum / dims).toFixed(4)) : 1;
}

export function getFamilyResearchFeedbackStats(): Record<string, { total: number; passed: number; rejected: number; priorityScore: number }> {
  ensureStrategicOrchestratorTables();
  const rows = db
    .prepare(
      `SELECT family,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'STRICT_PASSED' THEN 1 ELSE 0 END) AS passed,
              SUM(CASE WHEN status IN ('SCREEN_REJECTED', 'VALIDATION_FAILED') THEN 1 ELSE 0 END) AS rejected
       FROM research_hypotheses_queue
       GROUP BY family`
    )
    .all() as Array<{ family: string; total: number; passed: number; rejected: number }>;
  const byFamily = new Map(rows.map((r) => [r.family, r]));
  const result: Record<string, { total: number; passed: number; rejected: number; priorityScore: number }> = {};
  for (const family of Object.keys(CANONICAL_FAMILY_PARAM_SCHEMAS)) {
    const r = byFamily.get(family);
    const total = Number(r?.total ?? 0);
    const passed = Number(r?.passed ?? 0);
    const rejected = Number(r?.rejected ?? 0);
    // UCB-inspired exploration bonus (strictly no Final Holdout leakage; uses aggregate pass/fail status only)
    const passRate = total > 0 ? passed / total : 0.5;
    const exploreBonus = 1 / Math.sqrt(1 + total);
    result[family] = {
      total,
      passed,
      rejected,
      priorityScore: Number((passRate * 0.4 + exploreBonus * 0.6).toFixed(4)),
    };
  }
  return result;
}

export function recordMgr2EngineRun(engineId: string, outputSummary: string): void {
  try {
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE mgr2_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = ?`
    ).run(now, outputSummary.slice(0, 400), now, engineId);
  } catch {
    // Non-fatal in minimal test fixtures
  }
}

function deterministicUnitRand(seed: number): number {
  let x = (seed >>> 0) || 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return ((x >>> 0) % 10000) / 10000;
}

export function generateDiverseHypotheses(
  timeframe: DukascopyTimeframe,
  batchSize: number,
  seedBase: number,
  explorationRound = 0
): CanonicalResearchContract[] {
  const now = new Date().toISOString();
  const templates: Array<{
    family: CanonicalStrategyFamily;
    code: string;
    params: Record<string, number>;
    sessions?: Array<'ASIAN_SESSION' | 'LONDON_SESSION' | 'LONDON_NEWYORK_OVERLAP' | 'NEWYORK_PM_SESSION'>;
    requireMtf?: boolean;
    maxSpread?: number;
    riskPerTradePct?: number;
  }> = [
    {
      family: 'DONCHIAN_EMA_TREND',
      code: 'DONT-001',
      params: { donchianPeriod: 20, trendEma: 50, atrPeriod: 14, atrMultSl: 1.8, rrRatio: 2.2, maxHoldBars: 72 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'EMA_ADX_MTF_TREND',
      code: 'QSTR-001',
      params: { fastMa: 12, slowMa: 26, adxPeriod: 14, adxMin: 20, rsiPeriod: 14, rsiMin: 45, rsiMax: 72, atrPeriod: 14, atrMultSl: 1.6, rrRatio: 2.1, maxHoldBars: 72 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'ZSCORE_RSI_MEAN_REV',
      code: 'QSTR-002',
      params: { bbPeriod: 20, zScoreEntry: 1.9, rsiPeriod: 14, rsiMin: 32, rsiMax: 68, adxPeriod: 14, adxMax: 25, atrPeriod: 14, atrMultSl: 1.4, rrRatio: 1.8, maxHoldBars: 48 },
      sessions: ['ASIAN_SESSION', 'LONDON_SESSION'],
      maxSpread: 0.85,
      riskPerTradePct: 0.4,
    },
    {
      family: 'BOLLINGER_RSI_REVERSION',
      code: 'BBRS-001',
      params: { bbPeriod: 20, zScoreEntry: 2.0, rsiPeriod: 14, rsiMin: 30, rsiMax: 70, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 1.7, maxHoldBars: 48 },
      maxSpread: 0.85,
      riskPerTradePct: 0.4,
    },
    {
      family: 'LIQUIDITY_SWEEP_REVERSAL',
      code: 'LQSW-001',
      params: { swingLookback: 24, wickBodyRatio: 1.2, rsiPeriod: 14, rsiMid: 50, atrPeriod: 14, atrMultSl: 1.3, rrRatio: 2.2, maxHoldBars: 64 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'SESSION_OPEN_BREAKOUT',
      code: 'SESB-001',
      params: { rangeBars: 8, openHourLondon: 7, openHourNy: 13, maxOpenMinute: 30, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 2.0, maxHoldBars: 24 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP'],
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'VOLATILITY_EXPANSION_BREAKOUT',
      code: 'VOLX-001',
      params: { fastMa: 20, slowMa: 50, atrPeriod: 14, atrLookback: 20, rangeAtrMult: 1.6, expansionMult: 1.35, atrMultSl: 1.6, rrRatio: 2.3, maxHoldBars: 72 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 1.0,
      riskPerTradePct: 0.5,
    },
    {
      family: 'BOS_LIQUIDITY',
      code: 'BOS-LIQ-6Y',
      params: { swingLookback: 16, wickBodyRatio: 1.2, rsiPeriod: 14, rsiMid: 50, beTriggerR: 1.2, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 2.0, maxHoldBars: 72 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'SUPPLY_DEMAND_MEAN_REV',
      code: 'SD-MEAN-6Y',
      params: { slowMa: 50, zoneAtrMult: 1.2, rangeAtrCap: 2.5, rsiPeriod: 14, rsiMin: 32, rsiMax: 68, atrPeriod: 14, atrMultSl: 1.4, rrRatio: 2.0, maxHoldBars: 64 },
      maxSpread: 0.85,
      riskPerTradePct: 0.45,
    },
    {
      family: 'MOMENTUM_ROC_TREND',
      code: 'MROC-001',
      params: { rocPeriod: 12, rocThresholdPct: 0.35, trendEma: 80, rsiPeriod: 14, rsiMin: 50, rsiMax: 78, atrPeriod: 14, atrMultSl: 1.7, rrRatio: 2.4, maxHoldBars: 48 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 0.95,
      riskPerTradePct: 0.5,
    },
    {
      family: 'VOLATILITY_SQUEEZE_BREAKOUT',
      code: 'VSQZ-001',
      params: { bbPeriod: 20, squeezeRatioMax: 0.85, breakoutAtrMult: 0.7, adxPeriod: 14, adxMin: 15, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 2.5, maxHoldBars: 72 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      maxSpread: 0.95,
      riskPerTradePct: 0.45,
    },
    {
      family: 'REGIME_ADAPTIVE_HYBRID',
      code: 'REGH-001',
      params: { adxPeriod: 14, adxRegimeSwitch: 24, fastMa: 14, slowMa: 40, bbPeriod: 20, zScoreEntry: 1.8, rsiPeriod: 14, atrPeriod: 14, atrMultSl: 1.6, rrRatio: 2.0, maxHoldBars: 96 },
      sessions: ['ASIAN_SESSION', 'LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'MTF_PULLBACK_CONTINUATION',
      code: 'MTFP-001',
      params: { trendEma: 100, fastMa: 20, rsiPeriod: 14, rsiMin: 38, rsiMax: 62, atrPeriod: 14, atrMultSl: 1.4, rrRatio: 2.2, maxHoldBars: 64 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 0.9,
      riskPerTradePct: 0.5,
    },
    {
      family: 'DONCHIAN_EMA_TREND',
      code: 'DONT-002',
      params: { donchianPeriod: 36, trendEma: 90, atrPeriod: 14, atrMultSl: 2.1, rrRatio: 2.8, maxHoldBars: 144 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      requireMtf: true,
      maxSpread: 0.9,
      riskPerTradePct: 0.35,
    },
    {
      family: 'EMA_ADX_MTF_TREND',
      code: 'EMAX-002',
      params: { fastMa: 8, slowMa: 21, adxPeriod: 14, adxMin: 24, rsiPeriod: 14, rsiMin: 48, rsiMax: 74, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 2.4, maxHoldBars: 96 },
      sessions: ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP'],
      requireMtf: true,
      maxSpread: 0.85,
      riskPerTradePct: 0.65,
    },
    {
      family: 'LIQUIDITY_SWEEP_REVERSAL',
      code: 'LQSW-002',
      params: { swingLookback: 40, wickBodyRatio: 1.6, rsiPeriod: 14, rsiMid: 50, atrPeriod: 14, atrMultSl: 1.4, rrRatio: 2.6, maxHoldBars: 96 },
      sessions: ['LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
      maxSpread: 0.9,
      riskPerTradePct: 0.4,
    },
  ];

  // Prioritize distinct families first in any batch >= 13; preserve deterministic order for small batches
  const boundedCount = Math.min(MAX_BATCH_SIZE, Math.max(1, batchSize));
  const holdHorizons = [24, 48, 64, 72, 96, 144];
  const sessionProfiles: Array<Array<'ASIAN_SESSION' | 'LONDON_SESSION' | 'LONDON_NEWYORK_OVERLAP' | 'NEWYORK_PM_SESSION'> | undefined> = [
    ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP', 'NEWYORK_PM_SESSION'],
    ['LONDON_SESSION', 'LONDON_NEWYORK_OVERLAP'],
    ['ASIAN_SESSION', 'LONDON_SESSION'],
    undefined,
  ];
  const riskProfiles = [0.35, 0.5, 0.65];

  const chosen: typeof templates = [];
  for (let i = 0; i < boundedCount; i++) {
    const base = templates[i % templates.length];
    const variantRound = Math.floor(i / templates.length);
    if (explorationRound === 0 && variantRound === 0) {
      chosen.push(base);
    } else {
      const schema = CANONICAL_FAMILY_PARAM_SCHEMAS[base.family];
      const variedParams: Record<string, number> = { ...base.params };
      const comboSeed = seedBase * 7919 + explorationRound * 104729 + i * 97 + variantRound * 31;
      for (let d = 0; d < schema.length; d++) {
        const spec = schema[d];
        if (!(spec.key in variedParams)) continue;
        if (spec.key === 'rsiMin' || spec.key === 'rsiMax') {
          const rShift = Math.round((deterministicUnitRand(comboSeed + d * 17) - 0.5) * 14);
          variedParams[spec.key] = Math.min(spec.max, Math.max(spec.min, variedParams[spec.key] + rShift));
          continue;
        }
        // True exploration across valid schema domain using deterministic pseudo-random spread
        const u = deterministicUnitRand(comboSeed + d * 131 + 11);
        const factor = explorationRound > 0
          ? 0.55 + u * 1.35
          : variantRound % 2 === 1 ? 1 + variantRound * 0.16 : Math.max(0.6, 1 - variantRound * 0.11);
        const scaled = variedParams[spec.key] * factor;
        const clamped = Math.min(spec.max, Math.max(spec.min, scaled));
        variedParams[spec.key] = spec.integer ? Math.round(clamped) : Number(clamped.toFixed(2));
      }
      if ('fastMa' in variedParams && 'slowMa' in variedParams && variedParams.fastMa >= variedParams.slowMa) {
        variedParams.slowMa = Math.min(200, variedParams.fastMa + Math.max(10, Math.round(variedParams.fastMa * 0.7)));
      }
      if ('rsiMin' in variedParams && 'rsiMax' in variedParams && variedParams.rsiMin >= variedParams.rsiMax - 6) {
        variedParams.rsiMax = Math.min(95, variedParams.rsiMin + 14);
      }
      variedParams.maxHoldBars = holdHorizons[(i + variantRound + seedBase + explorationRound) % holdHorizons.length];
      const tag = explorationRound > 0 ? `E${explorationRound}-V${variantRound + 1}` : `V${variantRound + 1}`;
      chosen.push({
        ...base,
        code: `${base.code}-${tag}`,
        params: variedParams,
        sessions: sessionProfiles[(variantRound + i + explorationRound) % sessionProfiles.length],
        riskPerTradePct: riskProfiles[(variantRound + i + explorationRound) % riskProfiles.length],
        requireMtf: explorationRound > 0 ? (deterministicUnitRand(comboSeed + 999) >= 0.45) : base.requireMtf,
      });
    }
  }
  return chosen.map((tpl, idx) => {
    const { effectiveParameters } = validateAndResolveFamilyParameters(tpl.family, tpl.params);
    return {
      strategyId: `HYP-${tpl.code}-${timeframe}`,
      strategyCode: tpl.code,
      strategyVersion: '2.1.0',
      hypothesisId: `HYP-${tpl.code}-${timeframe}-${seedBase}`,
      family: tpl.family,
      provenance: {
        ownerUnit: 'EMP-005',
        taskId: null,
        experimentId: null,
        createdAtUtc: now,
      },
      instrument: 'XAUUSD',
      timeframe,
      entryRules: [`${tpl.family} causal signal on completed ${timeframe} bar; EMP-010 session/spread filter; fill next bar open Bid/Ask.`],
      exitRules: ['Conservative SL-first intrabar resolution, TP hit, or max holding horizon.'],
      stopLossLogic: `${effectiveParameters.atrMultSl ?? 1.5}x ATR(${effectiveParameters.atrPeriod ?? 14}) stop loss`,
      takeProfitLogic: `${effectiveParameters.rrRatio ?? 2.0}R take profit`,
      positionSizingAssumptions: {
        riskPerTradePct: tpl.riskPerTradePct ?? 0.5,
        contractSizeOz: 100,
      },
      costModel: {
        bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK',
        spreadPipsFallback: 2.2,
        commissionPerLotUsd: 7.0,
        slippagePerSideUsd: 0.05,
        swapPerNightUsd: 3.5,
      },
      executionTiming: 'NEXT_BAR_OPEN_CAUSAL',
      parameters: effectiveParameters,
      allowedSessions: tpl.sessions,
      maxSpreadUsdFilter: tpl.maxSpread,
      requireMtfAlignment: Boolean(tpl.requireMtf),
      seed: seedBase + idx,
    };
  });
}

// ── 6. Bounded Autonomous Strategic Research Cycle (Section 18) ─────────────

export interface BoundedResearchCycleOptions {
  timeframe?: DukascopyTimeframe;
  batchSize?: number;
  triggerSource?: string;
  useCache?: boolean;
  skipNearDuplicates?: boolean;
  fastScreenBeforeFullValidation?: boolean;
  mcPaths?: number;
  bootstrapIterations?: number;
  seed?: number;
  explorationRound?: number;
  workerThreads?: number;
}

export async function runBoundedResearchCycle(opts: BoundedResearchCycleOptions = {}) {
  ensureStrategicOrchestratorTables();
  if (activeResearchCycleId !== null) {
    const err = new Error(
      `RESEARCH_CYCLE_IN_FLIGHT: cycleId=${activeResearchCycleId} timeframe=${activeResearchCycleTimeframe} startedAt=${activeResearchCycleStartedAt}`
    ) as Error & { code?: string };
    err.code = 'RESEARCH_CYCLE_IN_FLIGHT';
    throw err;
  }

  const cycleStart = Date.now();
  const nowIso = new Date().toISOString();
  const timeframe: DukascopyTimeframe = opts.timeframe ?? 'H1';
  const batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE));
  const useCache = opts.useCache ?? true;
  const seedBase = opts.seed ?? 42;
  const cycleId = `RCY-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  if (!isDukascopyArchiveAvailable(timeframe)) {
    throw new Error(`DUKASCOPY_ARCHIVE_UNAVAILABLE for timeframe=${timeframe}`);
  }

  activeResearchCycleId = cycleId;
  activeResearchCycleTimeframe = timeframe;
  activeResearchCycleStartedAt = nowIso;

  try {
  const archiveSha256 = getDukascopyFileSha256(timeframe);
  const stageTimings: Record<string, number> = {};

  db.prepare(
    `INSERT INTO research_cycles (
      cycle_id, trigger_source, status, timeframe, data_source, archive_sha256,
      batch_size, started_at
    ) VALUES (?, ?, 'IN_PROGRESS', ?, ?, ?, ?, ?)`
  ).run(cycleId, opts.triggerSource ?? 'MANUAL_BOUNDED_API', timeframe, DUKASCOPY_SOURCE_ID, archiveSha256, batchSize, nowIso);

  // Stage 1: Sync EMP-005 canonical strategies & delegate real tasks to EMP-005, EMP-006, EMP-007, EMP-010
  const tStage1 = Date.now();
  syncEmp005StrategiesToCanonicalRegistry('MGR-002');
  const taskEmp5 = delegateResearchTask({
    assignedAgentId: 'EMP-005',
    title: `Quantitative 6Y Bid/Ask Research Batch (${timeframe}, n=${batchSize})`,
    description: `Execute bounded multi-family causal research batch on ${DUKASCOPY_SOURCE_ID} ${timeframe} with strict IS/Embargo/OOS split.`,
    acceptanceCriteria: 'Every candidate has configHash, archive SHA-256, IS/OOS trade counts, and strict governance evaluation.',
    attachedData: { cycleId, timeframe, batchSize, archiveSha256 },
    idempotencyKey: `${cycleId}-EMP-005`,
  });
  const taskEmp6 = delegateResearchTask({
    assignedAgentId: 'EMP-006',
    title: `Liquidity Reference Levels & Sweep Analysis (${timeframe})`,
    description: `Run EMP-006 liquidity engine over latest Dukascopy ${timeframe} Bid+Ask slice for strategy context.`,
    acceptanceCriteria: 'Return detected levels count, liquidity events count, and dataset provenance.',
    attachedData: { cycleId, timeframe, archiveSha256 },
    idempotencyKey: `${cycleId}-EMP-006`,
  });
  const taskEmp7 = delegateResearchTask({
    assignedAgentId: 'EMP-007',
    title: `Execution Cost & Peer Contract Refresh (${timeframe})`,
    description: 'Evaluate E23 Bid/Ask spread and E24 slippage/latency on Dukascopy archive and refresh 12 peer contracts over interMindBus.',
    acceptanceCriteria: 'Persist E23/E24 results and dispatch outbound peer contracts via agent_messages.',
    attachedData: { cycleId, timeframe, archiveSha256 },
    idempotencyKey: `${cycleId}-EMP-007`,
  });
  const taskEmp10 = delegateResearchTask({
    assignedAgentId: 'EMP-010',
    title: `Historical Session & Spread Context Tagging (${timeframe})`,
    description: 'Tag historical session distribution and spread suitability without live snapshot leakage.',
    acceptanceCriteria: 'Verify session classification across archive tail using historical bar timestamps and spreads.',
    attachedData: { cycleId, timeframe },
    idempotencyKey: `${cycleId}-EMP-010`,
  });
  stageTimings.delegationMs = Date.now() - tStage1;

  // Stage 2: Memory-adaptive archive load (retains full multi-TF cache on >=2GB hosts; stays compact on 512MB)
  const runtimeProfile = getRuntimeComputeProfile();
  const tStage2 = Date.now();
  const memBeforeLoad = getProcessMemoryMb();
  if (runtimeProfile.isMemoryConstrained512) {
    clearAllHistoricalCaches();
    const estExtraMb = ESTIMATED_EXTRA_RSS_MB_BY_TF[timeframe] ?? 150;
    const containerCeilingMb = runtimeProfile.heapLimitMb ?? runtimeProfile.effectiveMemoryMb;
    const projectedRssMb = memBeforeLoad.rssMb + estExtraMb;
    const allowOverride = process.env.ALLOW_UNSAFE_512MB_RESEARCH === 'true';
    if (!allowOverride && (timeframe === 'M5' || timeframe === 'M15' || projectedRssMb > containerCeilingMb + 64)) {
      db.prepare(
        `UPDATE research_cycles SET status = 'MEMORY_GUARD_BLOCKED', summary_json = ?, completed_at = ? WHERE cycle_id = ?`
      ).run(
        JSON.stringify({
          error: 'MEMORY_GUARD_BLOCKED',
          reason: 'OFFLOADED_TO_GITHUB_ACTIONS',
          rssMb: memBeforeLoad.rssMb,
          estimatedAdditionalRssMb: estExtraMb,
          projectedRssMb,
          containerCeilingMb,
          timeframe,
          workflowFile: '.github/workflows/external-research-compute.yml',
        }),
        new Date().toISOString(),
        cycleId
      );
      throw new Error(
        `MEMORY_GUARD_BLOCKED: timeframe=${timeframe} requires ~${estExtraMb}MB extra RAM (current rssMb=${memBeforeLoad.rssMb}, ceiling=${containerCeilingMb}MB). Execute heavy research via GitHub Actions (.github/workflows/external-research-compute.yml).`
      );
    }
  }
  const preloadedCompactMtf: { h1: CompactHigherTfSeries; h4: CompactHigherTfSeries } | undefined =
    timeframe === 'M15'
      ? { h1: loadCompactHigherTfCloses('H1'), h4: loadCompactHigherTfCloses('H4') }
      : undefined;
  const archive = loadDukascopyBidAskArchive(timeframe, { useCache: !runtimeProfile.isMemoryConstrained512 && useCache });
  const split = getDukascopyStrictIsOosSplit(timeframe, archive);
  const memAfterLoad = getProcessMemoryMb();
  let peakRssMb = Math.max(memBeforeLoad.rssMb, memAfterLoad.rssMb);

  if (memAfterLoad.rssMb > getMaxResearchRssMb()) {
    clearAllHistoricalCaches();
    db.prepare(
      `UPDATE research_cycles SET status = 'MEMORY_GUARD_BLOCKED', summary_json = ?, completed_at = ? WHERE cycle_id = ?`
    ).run(
      JSON.stringify({
        error: 'MEMORY_GUARD_BLOCKED',
        rssMb: memAfterLoad.rssMb,
        maxResearchRssMb: getMaxResearchRssMb(),
        timeframe,
      }),
      new Date().toISOString(),
      cycleId
    );
    throw new Error(`MEMORY_GUARD_BLOCKED: rssMb=${memAfterLoad.rssMb} exceeds MAX_RESEARCH_RSS_MB=${getMaxResearchRssMb()} for timeframe=${timeframe}`);
  }

  const [emp6Settled, emp7Settled, emp10Settled] = await Promise.allSettled([
    Promise.resolve().then(() => {
      const emp6Tf: 'M15' | 'H1' | 'H4' = timeframe === 'M15' || timeframe === 'H1' || timeframe === 'H4' ? timeframe : 'H1';
      const adapterOut = runEmp006LiquidityLabAdapter(archive.bars, emp6Tf, `DS6-${cycleId}`);
      let contractPacketId: string | null = null;
      let contractDatasetId: string | null = null;
      try {
        ensureEmp006Database();
        const tail200 = archive.bars.slice(-Math.min(archive.bars.length, 200));
        if (tail200.length >= 20) {
          const ingested = ingestAndValidateDataset({
            name: `Dukascopy 6Y Bid+Ask (${timeframe}) Liquidity Slice`,
            timeframe: emp6Tf,
            sourceType: 'HISTORICAL_CSV',
            isSyntheticDemo: false,
            candlesInput: tail200.map((b) => ({
              timestamp: b.tsIsoUtc,
              open: b.bidOpen,
              high: b.bidHigh,
              low: b.bidLow,
              close: b.bidClose,
              volume: b.tickCount,
              bid: b.bidClose,
              ask: b.askClose,
              source: DUKASCOPY_SOURCE_ID,
              feedDomain: 'SPOT_XAUUSD' as const,
            })),
            ownerUid: 'EMP-006',
            actorRole: 'SPECIALIST',
          });
          contractDatasetId = ingested.dataset.datasetId;
          const existingPkt = db
            .prepare(`SELECT packet_id FROM emp006_contracts WHERE dataset_id = ? AND target_employee = 'MGR-002' LIMIT 1`)
            .get(contractDatasetId) as { packet_id: string } | undefined;
          if (existingPkt) {
            contractPacketId = existingPkt.packet_id;
          } else {
            const pkt = buildInstitutionalContractPacket('MGR-002', contractDatasetId, 'EMP-006', 'SPECIALIST');
            contractPacketId = pkt.packetId;
          }
        }
      } catch {
        // Non-fatal in isolated minimal test fixtures
      }
      return { ...adapterOut, contractDatasetId, contractPacketId };
    }),
    Promise.resolve().then(() => {
      const costReport = runEmp007ExecutionCostAdapter(archive.bars, 0.1);
      const contracts = buildAll12PeerContracts(`DS7-${cycleId}`);
      return { costReport, peerContractsCount: contracts.length };
    }),
    Promise.resolve().then(() => {
      const tail = archive.bars.slice(-200);
      const sessionCounts: Record<string, number> = {};
      let blockedCount = 0;
      for (const b of tail) {
        const s = evaluateSessionAndLiquidityConditions({ nowMs: b.ts, spreadUsd: b.spreadMean, spreadReported: true, persistSnapshot: false });
        sessionCounts[s.activeSession] = (sessionCounts[s.activeSession] ?? 0) + 1;
        if (s.tradeEligibility === 'BLOCKED') blockedCount++;
      }
      return { barsTagged: tail.length, sessionCounts, blockedSpreadOrRolloverBars: blockedCount };
    }),
  ]);
  stageTimings.subordinateContextMs = Date.now() - tStage2;

  const compactEmp006Context =
    emp6Settled.status === 'fulfilled' ? persistAndCompactEmp006Context(emp6Settled.value) : null;

  if (emp6Settled.status === 'fulfilled' && compactEmp006Context) {
    completeResearchTask(
      taskEmp6.taskId,
      'EMP-006',
      { summary: `Detected ${emp6Settled.value.levelsCount} levels / ${emp6Settled.value.eventsCount} events`, ...compactEmp006Context },
      'COMPLETED'
    );
    recordMgr2EngineRun('STR-05', `EMP-006 ${timeframe}: ${emp6Settled.value.levelsCount} levels, ${emp6Settled.value.eventsCount} events, pkt=${emp6Settled.value.contractPacketId ?? 'NONE'}`);
  } else {
    completeResearchTask(
      taskEmp6.taskId,
      'EMP-006',
      { error: emp6Settled.status === 'rejected' ? String(emp6Settled.reason) : 'EMP-006 context unavailable' },
      'FAILED'
    );
  }

  if (emp7Settled.status === 'fulfilled') {
    completeResearchTask(taskEmp7.taskId, 'EMP-007', {
      summary: `Mean spread=$${emp7Settled.value.costReport.meanHistoricalSpreadUsd}, peerContracts=${emp7Settled.value.peerContractsCount}`,
      meanHistoricalSpreadUsd: emp7Settled.value.costReport.meanHistoricalSpreadUsd,
      p95HistoricalSpreadUsd: emp7Settled.value.costReport.p95HistoricalSpreadUsd,
      peerContractsCount: emp7Settled.value.peerContractsCount,
    }, 'COMPLETED');
    recordMgr2EngineRun('STR-21', `EMP-007 ${timeframe}: mean spread=$${emp7Settled.value.costReport.meanHistoricalSpreadUsd}, p95=$${emp7Settled.value.costReport.p95HistoricalSpreadUsd}, contracts=${emp7Settled.value.peerContractsCount}`);
  } else {
    completeResearchTask(taskEmp7.taskId, 'EMP-007', { error: String(emp7Settled.reason) }, 'FAILED');
  }

  if (emp10Settled.status === 'fulfilled') {
    completeResearchTask(taskEmp10.taskId, 'EMP-010', { summary: `Tagged ${emp10Settled.value.barsTagged} historical bars`, ...emp10Settled.value }, 'COMPLETED');
  } else {
    completeResearchTask(taskEmp10.taskId, 'EMP-010', { error: String(emp10Settled.reason) }, 'FAILED');
  }

  // Stage 3: EMP-005 Two-Pass Batch Research (Pass 1 causal sims + WF, Pass 2 exact cross-trial DSR / BH-FDR / CSCV-PBO)
  const tStage3 = Date.now();
  const hypotheses = generateDiverseHypotheses(timeframe, batchSize, seedBase, opts.explorationRound ?? 0);
  const oosWindowStartMs = split.outOfSampleBars[0]?.ts ?? 0;
  const oosWindowEndMs = split.outOfSampleBars[split.outOfSampleBars.length - 1]?.closeTs ?? 1;

  let cacheHits = 0;
  let duplicateHypothesesRejected = 0;
  let experimentsRun = 0;
  let preliminaryRejected = 0;
  let fullValidationsRun = 0;
  let strictGatesPassed = 0;
  const screenTimes: number[] = [];
  const fullValTimes: number[] = [];
  const rejectionReasonCounts = new Map<string, number>();
  const outcomes: Array<Record<string, unknown>> = [];

  interface BatchRunEntry {
    hypId: string;
    expId: string;
    contract: CanonicalResearchContract;
    configHash: string;
    effectiveParameters: Record<string, number>;
    defaultsUsed: string[];
    codeVersion: string;
    dataProvenance: {
      dataSource: string;
      sha256: string;
      inSampleWindowUtc: string;
      embargoWindowUtc: string;
      outOfSampleWindowUtc: string;
      mtfCausalVerified: boolean;
    };
    isMetrics: CanonicalValidationMetrics;
    oosMetrics: CanonicalValidationMetrics;
    walkForward: CanonicalStatisticalValidation['walkForward'];
    bootstrap95Ci: CanonicalStatisticalValidation['bootstrap95Ci'];
    dsr: CanonicalStatisticalValidation['dsr'];
    pbo: CanonicalStatisticalValidation['pbo'];
    bhFdr: CanonicalStatisticalValidation['bhFdr'];
    monteCarlo: CanonicalStatisticalValidation['monteCarlo'];
    newsContextDisclosure: CanonicalStatisticalValidation['newsContextDisclosure'];
    failureReasons: string[];
    isStage1Rejected: boolean;
    screenMs: number;
    fullValMs: number;
    oosPnls: number[];
    blockReturns8: number[];
  }

  const effectiveMcPaths = opts.mcPaths ?? (runtimeProfile.isMemoryConstrained512 ? 500 : 1000);
  const effectiveBootstrap = opts.bootstrapIterations ?? (runtimeProfile.isMemoryConstrained512 ? 500 : 1000);
  const fastScreen = opts.fastScreenBeforeFullValidation ?? true;
  const skipNearDuplicates = opts.skipNearDuplicates ?? true;

  // Load recent parameter fingerprints for same timeframe to eliminate near-duplicates across cycles
  const existingFamilyParams = skipNearDuplicates
    ? (db
        .prepare(
          `SELECT config_hash, family, effective_params_json, contract_json
           FROM research_hypotheses_queue
           WHERE timeframe = ? AND code_version = ?
           ORDER BY updated_at DESC LIMIT 300`
        )
        .all(timeframe, CANONICAL_RESEARCH_CODE_VERSION) as Array<{
          config_hash: string;
          family: CanonicalStrategyFamily;
          effective_params_json: string | null;
          contract_json: string;
        }>)
    : [];
  const acceptedFingerprints: Array<{
    configHash: string;
    family: CanonicalStrategyFamily;
    params: Record<string, number>;
    sessionsKey: string;
  }> = existingFamilyParams.map((r) => {
    let params: Record<string, number> = {};
    let sessionsKey = 'ALL';
    try {
      params = r.effective_params_json ? JSON.parse(r.effective_params_json) : JSON.parse(r.contract_json).parameters ?? {};
      const parsedContract = JSON.parse(r.contract_json) as { allowedSessions?: string[] };
      sessionsKey = Array.isArray(parsedContract.allowedSessions) ? [...parsedContract.allowedSessions].sort().join(',') : 'ALL';
    } catch {
      // ignore malformed historical row
    }
    return { configHash: r.config_hash, family: r.family, params, sessionsKey };
  });

  const batchEntries: BatchRunEntry[] = [];
  const pendingTasks: Array<{ task: WorkerResearchTask; contract: CanonicalResearchContract }> = [];

  for (let i = 0; i < hypotheses.length; i++) {
    const contract = hypotheses[i];
    const configHash = computeContractConfigHash(contract);
    const cacheKeyRow = useCache
      ? (db
          .prepare(
            `SELECT hypothesis_id, status, result_summary_json, oos_profit_factor, oos_trades, oos_net_profit, rejection_reason
             FROM research_hypotheses_queue
             WHERE config_hash = ? AND archive_sha256 = ? AND code_version = ?
               AND status IN ('SCREEN_REJECTED', 'VALIDATION_FAILED', 'STRICT_PASSED')`
          )
          .get(configHash, archiveSha256, CANONICAL_RESEARCH_CODE_VERSION) as
          | {
              hypothesis_id: string;
              status: string;
              result_summary_json: string | null;
              oos_profit_factor: number | null;
              oos_trades: number | null;
              oos_net_profit: number | null;
              rejection_reason: string | null;
            }
          | undefined)
      : undefined;

    if (cacheKeyRow) {
      cacheHits++;
      if (cacheKeyRow.status === 'SCREEN_REJECTED') preliminaryRejected++;
      if (cacheKeyRow.status === 'STRICT_PASSED') strictGatesPassed++;
      outcomes.push({
        hypothesisId: cacheKeyRow.hypothesis_id,
        strategyCode: contract.strategyCode,
        family: contract.family,
        configHash,
        cached: true,
        status: cacheKeyRow.status,
        oosProfitFactor: cacheKeyRow.oos_profit_factor,
        oosTrades: cacheKeyRow.oos_trades,
        oosNetProfit: cacheKeyRow.oos_net_profit,
        rejectionReason: cacheKeyRow.rejection_reason,
      });
      continue;
    }

    // Near-duplicate suppression (exact config_hash cache hits already handled above)
    if (skipNearDuplicates) {
      const sessionsKey = Array.isArray(contract.allowedSessions) ? [...contract.allowedSessions].sort().join(',') : 'ALL';
      const isNearDup = acceptedFingerprints.some(
        (fp) =>
          fp.family === contract.family &&
          fp.sessionsKey === sessionsKey &&
          fp.configHash !== configHash &&
          computeNormalizedParamDistance(contract.family, fp.params, contract.parameters) < NEAR_DUPLICATE_PARAM_DISTANCE_THRESHOLD
      );
      if (isNearDup) {
        duplicateHypothesesRejected++;
        outcomes.push({
          strategyCode: contract.strategyCode,
          family: contract.family,
          configHash,
          cached: false,
          status: 'DUPLICATE_REJECTED',
          rejectionReason: 'NEAR_DUPLICATE_PARAMETER_VECTOR',
        });
        continue;
      }
      acceptedFingerprints.push({ configHash, family: contract.family, params: contract.parameters, sessionsKey });
    }

    const hypId = `HQ-${sha256(`${configHash}|${archiveSha256}`).slice(0, 14).toUpperCase()}`;
    const expId = `EXP-6Y-${Date.now()}-${i}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    contract.provenance.taskId = taskEmp5.taskId;
    contract.provenance.experimentId = expId;

    pendingTasks.push({
      task: {
        index: i,
        hypId,
        expId,
        contract,
        fastScreenBeforeFullValidation: fastScreen,
        totalFamilyTrials: batchSize,
        mcPaths: effectiveMcPaths,
        bootstrapIterations: effectiveBootstrap,
      },
      contract,
    });
  }

  // DEF-06: On <=2 vCPU or 512MB hosts, single in-process cooperative async avoids duplicating CSV decompression + temp SQLite RAM
  const isExplicitWorkerCount = typeof opts.workerThreads === 'number' && Number.isFinite(opts.workerThreads) && opts.workerThreads >= 1;
  const heavyWorkloadThresholdMet =
    runtimeProfile.cpuCount >= 4 &&
    !runtimeProfile.isMemoryConstrained512 &&
    ((timeframe === 'M5' && pendingTasks.length >= 24) ||
      pendingTasks.length >= 48 ||
      effectiveMcPaths * pendingTasks.length >= 80_000);
  const requestedWorkers = isExplicitWorkerCount
    ? Math.floor(opts.workerThreads!)
    : heavyWorkloadThresholdMet
      ? runtimeProfile.recommendedResearchWorkerThreads
      : 1;
  const workerCount = Math.min(pendingTasks.length, Math.max(1, requestedWorkers));

  const runParallelWithWorkers = async (): Promise<{ items: WorkerResearchOutputItem[]; workerPeakRssMb: number }> => {
    const thisFile = fileURLToPath(import.meta.url);
    const isRunningTs = thisFile.endsWith('.ts');
    const tsWorkerPath = path.resolve(path.dirname(thisFile), 'canonicalResearchWorker.ts');
    const compiledWorkerPath = path.resolve(process.cwd(), 'dist', 'canonicalResearchWorker.mjs');
    const workerPath = !isRunningTs && fs.existsSync(compiledWorkerPath) ? compiledWorkerPath : tsWorkerPath;
    if (!fs.existsSync(workerPath)) {
      throw new Error(`WORKER_FILE_MISSING: ${workerPath}`);
    }

    const safeExecArgv = isRunningTs
      ? process.execArgv.filter((arg, idx, arr) => arg !== '-e' && arg !== '--eval' && arr[idx - 1] !== '-e' && arr[idx - 1] !== '--eval')
      : [];

    if (isRunningTs && !safeExecArgv.some((a) => a.includes('tsx'))) {
      const tsxLoader = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'loader.mjs');
      if (fs.existsSync(tsxLoader)) {
        safeExecArgv.push('--import', `file://${tsxLoader}`);
      }
    }

    const buckets: WorkerResearchTask[][] = Array.from({ length: workerCount }, () => []);
    for (let i = 0; i < pendingTasks.length; i++) {
      buckets[i % workerCount].push(pendingTasks[i].task);
    }

    const results = await Promise.all(
      buckets.map(
        (tasks, bucketIdx) =>
          new Promise<WorkerResultMessage>((resolve, reject) => {
            const isolatedWorkerDbPath = path.join(
              os.tmpdir(),
              `supreme_worker_${process.pid}_${Date.now()}_${bucketIdx}_${crypto.randomBytes(2).toString('hex')}.db`
            );
            const payload: WorkerInputPayload = { timeframe, tasks, isolatedWorkerDbPath };
            const worker = new Worker(workerPath, {
              workerData: payload,
              execArgv: safeExecArgv,
              env: {
                ...process.env,
                SUPREME_GOLD_DB_PATH: isolatedWorkerDbPath,
                SQLITE_JOURNAL_MODE: 'DELETE',
                OFFLINE_BUILD_MODE: 'true',
              },
            });
            let settled = false;
            worker.once('message', (msg: WorkerResultMessage) => {
              settled = true;
              resolve(msg);
            });
            worker.once('error', (err) => {
              if (!settled) {
                settled = true;
                reject(err);
              }
            });
            worker.once('exit', (code) => {
              if (!settled && code !== 0) {
                settled = true;
                reject(new Error(`RESEARCH_WORKER_EXITED_WITH_CODE_${code}`));
              }
            });
          })
      )
    );

    const allItems = results.flatMap((r) => r.items).sort((a, b) => a.index - b.index);
    const workerPeakRssMb = results.reduce((mx, r) => Math.max(mx, r.peakRssMb), 0);
    return { items: allItems, workerPeakRssMb };
  };

  let workersUsed = 1;
  let workerOutputs: WorkerResearchOutputItem[] | null = null;

  if (workerCount >= 2) {
    try {
      const res = await runParallelWithWorkers();
      workerOutputs = res.items;
      workersUsed = workerCount;
      peakRssMb = Math.max(peakRssMb, res.workerPeakRssMb);
    } catch (workerErr) {
      console.warn('[StrategicOrchestrator] Multi-core worker fallback to in-process async:', workerErr instanceof Error ? workerErr.message : workerErr);
      workerOutputs = null;
      workersUsed = 1;
    }
  }

  if (workerOutputs) {
    const contractByIndex = new Map(pendingTasks.map((p) => [p.task.index, p.contract]));
    for (const item of workerOutputs) {
      const contract = contractByIndex.get(item.index)!;
      if (item.screenMs > 0) screenTimes.push(item.screenMs);
      if (item.fullValMs > 0) fullValTimes.push(item.fullValMs);
      if (item.isStage1Rejected) preliminaryRejected++;
      else fullValidationsRun++;
      experimentsRun++;
      batchEntries.push({
        hypId: item.hypId,
        expId: item.expId,
        contract,
        configHash: item.configHash,
        effectiveParameters: item.effectiveParameters,
        defaultsUsed: item.defaultsUsed,
        codeVersion: item.codeVersion,
        dataProvenance: item.dataProvenance,
        isMetrics: item.isMetrics,
        oosMetrics: item.oosMetrics,
        walkForward: item.walkForward,
        bootstrap95Ci: item.bootstrap95Ci,
        dsr: item.dsr,
        pbo: item.pbo,
        bhFdr: item.bhFdr,
        monteCarlo: item.monteCarlo,
        newsContextDisclosure: item.newsContextDisclosure,
        failureReasons: item.failureReasons,
        isStage1Rejected: item.isStage1Rejected,
        screenMs: item.screenMs,
        fullValMs: item.fullValMs,
        oosPnls: item.oosPnls,
        blockReturns8: item.blockReturns8,
      });
    }
  } else {
    for (const { task, contract } of pendingTasks) {
      const tRunStart = Date.now();
      let screenMs = 0;
      let fullValMs = 0;
      let result;
      if (fastScreen) {
        const prelim = await executeCanonicalResearchOn6YrArchiveAsync(contract, {
          totalFamilyTrials: batchSize,
          fastPreliminaryOnly: true,
          preloadedCompactMtf,
          preloadedSplit: split,
        });
        screenMs = Date.now() - tRunStart;
        screenTimes.push(screenMs);
        if (prelim.validation.failureReasons.some((r) => r.startsWith('STAGE1_EARLY_REJECT'))) {
          result = prelim;
          preliminaryRejected++;
        } else {
          const tFull = Date.now();
          result = await executeCanonicalResearchOn6YrArchiveAsync(contract, {
            totalFamilyTrials: batchSize,
            fastPreliminaryOnly: false,
            mcPaths: effectiveMcPaths,
            bootstrapIterations: effectiveBootstrap,
            preloadedCompactMtf,
            preloadedSplit: split,
          });
          fullValMs = Date.now() - tFull;
          fullValTimes.push(fullValMs);
          fullValidationsRun++;
        }
      } else {
        result = await executeCanonicalResearchOn6YrArchiveAsync(contract, {
          totalFamilyTrials: batchSize,
          fastPreliminaryOnly: false,
          mcPaths: effectiveMcPaths,
          bootstrapIterations: effectiveBootstrap,
          preloadedCompactMtf,
          preloadedSplit: split,
        });
        fullValMs = Date.now() - tRunStart;
        fullValTimes.push(fullValMs);
        fullValidationsRun++;
      }
      await yieldEventLoop();

      experimentsRun++;
      const isStage1Rejected = result.validation.failureReasons.some((r) => r.startsWith('STAGE1_EARLY_REJECT'));
      const oosPnls = result.tradesOos.map((t) => t.netPnlUsd);
      const blockReturns8 = isStage1Rejected
        ? new Array<number>(8).fill(0)
        : buildChronologicalBlockReturns(result.tradesOos, oosWindowStartMs, oosWindowEndMs, 8);

      batchEntries.push({
        hypId: task.hypId,
        expId: task.expId,
        contract,
        configHash: result.contractHash,
        effectiveParameters: result.effectiveParameters,
        defaultsUsed: result.defaultsUsed,
        codeVersion: result.codeVersion,
        dataProvenance: {
          dataSource: result.dataProvenance.dataSource,
          sha256: result.dataProvenance.sha256,
          inSampleWindowUtc: result.dataProvenance.inSampleWindowUtc,
          embargoWindowUtc: result.dataProvenance.embargoWindowUtc,
          outOfSampleWindowUtc: result.dataProvenance.outOfSampleWindowUtc,
          mtfCausalVerified: result.dataProvenance.mtfCausalVerified,
        },
        isMetrics: result.validation.isMetrics,
        oosMetrics: result.validation.oosMetrics,
        walkForward: result.validation.walkForward,
        bootstrap95Ci: result.validation.bootstrap95Ci,
        dsr: result.validation.dsr,
        pbo: result.validation.pbo,
        bhFdr: result.validation.bhFdr,
        monteCarlo: result.validation.monteCarlo,
        newsContextDisclosure: result.validation.newsContextDisclosure,
        failureReasons: [...result.validation.failureReasons],
        isStage1Rejected,
        screenMs,
        fullValMs,
        oosPnls,
        blockReturns8,
      });

      peakRssMb = Math.max(peakRssMb, getProcessMemoryMb().rssMb);
    }
  }

  // Pass 2: Genuine cross-trial DSR, BH-FDR step-up, and 8-block / 70-split CSCV PBO
  const fullEntries = batchEntries.filter((e) => !e.isStage1Rejected);
  const totalTrialsCount = batchEntries.length;
  if (fullEntries.length >= 2) {
    const trialSharpes = fullEntries
      .filter((e) => e.oosMetrics.totalTrades >= 2)
      .map((e) => e.oosMetrics.sharpePerTrade);
    const blockMatrix = fullEntries.map((e) => e.blockReturns8);
    const batchCscvPbo = computeCscvPbo(blockMatrix, 8);

    // Build family p-value vector across ALL batch hypotheses (stage-1 rejects count as p=1.0 to avoid selection bias!)
    const allRawPValues = batchEntries.map((e) => (e.isStage1Rejected ? 1.0 : e.oosMetrics.pValueOneSided));
    const bhResults = computeBenjaminiHochbergFdr(allRawPValues);

    for (let i = 0; i < batchEntries.length; i++) {
      const entry = batchEntries[i];
      if (entry.isStage1Rejected) continue;

      entry.dsr = computeDeflatedSharpeRatio(entry.oosPnls, {
        numTrials: totalTrialsCount,
        trialSharpeRatios: trialSharpes,
        effectiveTrials: totalTrialsCount,
      });
      entry.pbo = batchCscvPbo;
      const bh = bhResults[i];
      entry.bhFdr = {
        method: 'BENJAMINI_HOCHBERG_STEP_UP',
        rawPValue: bh.rawPValue,
        adjustedQ: bh.adjustedQ,
        rankInFamily: bh.rank,
        bonferroniComparison: bh.bonferroniComparison,
        totalTestsInFamily: totalTrialsCount,
        passed: bh.passed,
      };

      // Recompute failure reasons honestly against unchanged strict governance thresholds
      const reasons: string[] = [];
      if (entry.oosMetrics.totalTrades < STRICT_GOVERNANCE_THRESHOLDS.minOosTrades) {
        reasons.push(`OOS_TRADES_BELOW_MIN (${entry.oosMetrics.totalTrades} < ${STRICT_GOVERNANCE_THRESHOLDS.minOosTrades})`);
      }
      if (entry.oosMetrics.netProfitUsd <= 0) {
        reasons.push(`OOS_NET_PROFIT_NOT_POSITIVE ($${entry.oosMetrics.netProfitUsd})`);
      }
      if (entry.oosMetrics.profitFactor < STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor) {
        reasons.push(`OOS_PF_BELOW_MIN (${entry.oosMetrics.profitFactor} < ${STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor})`);
      }
      if (!entry.walkForward.passed) {
        reasons.push(`WALK_FORWARD_FAILED (${entry.walkForward.positiveFolds}/${entry.walkForward.totalFolds})`);
      }
      if (!entry.bootstrap95Ci.passed) {
        reasons.push(`BLOCK_BOOTSTRAP_CI_CROSSES_ZERO ([${entry.bootstrap95Ci.ciLow}, ${entry.bootstrap95Ci.ciHigh}])`);
      }
      if (!entry.dsr.passed) {
        reasons.push(`DSR_BELOW_THRESHOLD (${entry.dsr.value ?? 'N/A'} < ${STRICT_GOVERNANCE_THRESHOLDS.minDsr})`);
      }
      if (!entry.pbo.passed) {
        reasons.push(`PBO_NOT_CLEARED (${entry.pbo.value ?? entry.pbo.method})`);
      }
      if (!entry.bhFdr.passed) {
        reasons.push(`BH_FDR_NOT_CLEARED (q=${entry.bhFdr.adjustedQ ?? 'N/A'} > ${STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ})`);
      }
      if (!entry.monteCarlo.passed) {
        reasons.push(`MC_95_DD_EXCEEDS_6PCT (${entry.monteCarlo.dd95Pct ?? 'N/A'}% > ${STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct}%)`);
      }
      entry.failureReasons = reasons;
    }
  }

  // Persist batch entries non-destructively (archive any superseded V1/prior row first!)
  const archiveStmt = db.prepare(
    `INSERT OR IGNORE INTO research_hypotheses_archive (
      archive_id, original_hypothesis_id, original_cycle_id, family, strategy_code, timeframe,
      config_hash, archive_sha256, original_status, original_experiment_id, original_code_version,
      is_profit_factor, is_trades, oos_profit_factor, oos_trades, oos_net_profit,
      dsr_value, pbo_value, bootstrap_ci_low, mc_dd95_pct,
      walk_forward_positive, walk_forward_total, rejection_reason,
      contract_json, result_summary_json, archived_reason, superseded_by_cycle_id,
      original_updated_at, archived_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const entry of batchEntries) {
    const status = entry.isStage1Rejected
      ? 'SCREEN_REJECTED'
      : entry.failureReasons.length === 0
        ? 'STRICT_PASSED'
        : 'VALIDATION_FAILED';
    if (status === 'STRICT_PASSED') strictGatesPassed++;

    const primaryFail = entry.failureReasons[0] ?? null;
    if (primaryFail) {
      const key = primaryFail.split(':')[0] || primaryFail;
      rejectionReasonCounts.set(key, (rejectionReasonCounts.get(key) ?? 0) + 1);
    }

    const summaryObj = {
      experimentId: entry.expId,
      contractHash: entry.configHash,
      codeVersion: entry.codeVersion,
      methodologyVersion: '2.0.0',
      effectiveParameters: entry.effectiveParameters,
      defaultsUsed: entry.defaultsUsed,
      dataSource: entry.dataProvenance.dataSource,
      archiveSha256: entry.dataProvenance.sha256,
      inSampleWindowUtc: entry.dataProvenance.inSampleWindowUtc,
      embargoWindowUtc: entry.dataProvenance.embargoWindowUtc,
      outOfSampleWindowUtc: entry.dataProvenance.outOfSampleWindowUtc,
      mtfCausalVerified: entry.dataProvenance.mtfCausalVerified,
      isMetrics: entry.isMetrics,
      oosMetrics: entry.oosMetrics,
      walkForward: entry.walkForward,
      bootstrap95Ci: entry.bootstrap95Ci,
      dsr: entry.dsr,
      pbo: entry.pbo,
      bhFdr: entry.bhFdr,
      monteCarlo: entry.monteCarlo,
      newsContextDisclosure: entry.newsContextDisclosure,
      failureReasons: entry.failureReasons,
    };

    const nowRow = new Date().toISOString();
    const existingRow = db
      .prepare(`SELECT * FROM research_hypotheses_queue WHERE config_hash = ? OR (strategy_code = ? AND timeframe = ? AND COALESCE(code_version, '1.0.0') != ?)`)
      .get(entry.configHash, entry.contract.strategyCode, timeframe, CANONICAL_RESEARCH_CODE_VERSION) as Record<string, unknown> | undefined;

    if (existingRow) {
      const archId = `ARCH-${sha256(`${String(existingRow.hypothesis_id)}|${String(existingRow.updated_at)}|${cycleId}`).slice(0, 14).toUpperCase()}`;
      archiveStmt.run(
        archId,
        existingRow.hypothesis_id,
        existingRow.cycle_id ?? null,
        existingRow.family,
        existingRow.strategy_code,
        existingRow.timeframe,
        existingRow.config_hash,
        existingRow.archive_sha256 ?? null,
        existingRow.status,
        existingRow.experiment_id ?? null,
        existingRow.code_version ?? '1.0.0',
        existingRow.is_profit_factor ?? null,
        existingRow.is_trades ?? null,
        existingRow.oos_profit_factor ?? null,
        existingRow.oos_trades ?? null,
        existingRow.oos_net_profit ?? null,
        existingRow.dsr_value ?? null,
        existingRow.pbo_value ?? null,
        existingRow.bootstrap_ci_low ?? null,
        existingRow.mc_dd95_pct ?? null,
        existingRow.walk_forward_positive ?? null,
        existingRow.walk_forward_total ?? null,
        existingRow.rejection_reason ?? null,
        existingRow.contract_json,
        existingRow.result_summary_json ?? null,
        existingRow.code_version === CANONICAL_RESEARCH_CODE_VERSION
          ? 'SUPERSEDED_BY_NEWER_CYCLE'
          : 'SUPERSEDED_BY_V2_STATISTICAL_AND_PARAMETER_REPAIR',
        cycleId,
        existingRow.updated_at ?? null,
        nowRow
      );
      if (existingRow.config_hash !== entry.configHash && existingRow.code_version !== CANONICAL_RESEARCH_CODE_VERSION) {
        db.prepare(`UPDATE research_hypotheses_queue SET status = 'SUPERSEDED_BY_V2', updated_at = ? WHERE hypothesis_id = ?`).run(
          nowRow,
          existingRow.hypothesis_id
        );
      }
    }

    db.prepare(
      `INSERT INTO research_hypotheses_queue (
        hypothesis_id, cycle_id, family, strategy_code, timeframe, config_hash, archive_sha256,
        status, assigned_unit, task_id, experiment_id,
        is_profit_factor, is_trades, oos_profit_factor, oos_trades, oos_net_profit,
        dsr_value, pbo_value, bootstrap_ci_low, mc_dd95_pct,
        walk_forward_positive, walk_forward_total, rejection_reason,
        screen_ms, full_val_ms, contract_json, result_summary_json,
        methodology_version, code_version, effective_params_json,
        dsr_method, pbo_method, bh_fdr_q, bonferroni_p, block_bootstrap_ci_low, perm_mc_dd95_pct,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EMP-005', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(config_hash) DO UPDATE SET
        cycle_id = excluded.cycle_id,
        status = excluded.status,
        experiment_id = excluded.experiment_id,
        is_profit_factor = excluded.is_profit_factor,
        is_trades = excluded.is_trades,
        oos_profit_factor = excluded.oos_profit_factor,
        oos_trades = excluded.oos_trades,
        oos_net_profit = excluded.oos_net_profit,
        dsr_value = excluded.dsr_value,
        pbo_value = excluded.pbo_value,
        bootstrap_ci_low = excluded.bootstrap_ci_low,
        mc_dd95_pct = excluded.mc_dd95_pct,
        walk_forward_positive = excluded.walk_forward_positive,
        walk_forward_total = excluded.walk_forward_total,
        rejection_reason = excluded.rejection_reason,
        screen_ms = excluded.screen_ms,
        full_val_ms = excluded.full_val_ms,
        result_summary_json = excluded.result_summary_json,
        methodology_version = excluded.methodology_version,
        code_version = excluded.code_version,
        effective_params_json = excluded.effective_params_json,
        dsr_method = excluded.dsr_method,
        pbo_method = excluded.pbo_method,
        bh_fdr_q = excluded.bh_fdr_q,
        bonferroni_p = excluded.bonferroni_p,
        block_bootstrap_ci_low = excluded.block_bootstrap_ci_low,
        perm_mc_dd95_pct = excluded.perm_mc_dd95_pct,
        updated_at = excluded.updated_at`
    ).run(
      entry.hypId,
      cycleId,
      entry.contract.family,
      entry.contract.strategyCode,
      timeframe,
      entry.configHash,
      archiveSha256,
      status,
      taskEmp5.taskId,
      entry.expId,
      entry.isMetrics.profitFactor,
      entry.isMetrics.totalTrades,
      entry.oosMetrics.profitFactor,
      entry.oosMetrics.totalTrades,
      entry.oosMetrics.netProfitUsd,
      entry.dsr.value,
      entry.pbo.value,
      entry.bootstrap95Ci.ciLow,
      entry.monteCarlo.dd95Pct,
      entry.walkForward.positiveFolds,
      entry.walkForward.totalFolds,
      primaryFail,
      entry.screenMs,
      entry.fullValMs,
      JSON.stringify(entry.contract),
      JSON.stringify(summaryObj),
      '2.0.0',
      entry.codeVersion,
      JSON.stringify(entry.effectiveParameters),
      entry.dsr.method,
      entry.pbo.method,
      entry.bhFdr.adjustedQ,
      entry.bhFdr.bonferroniComparison,
      entry.bootstrap95Ci.ciLow,
      entry.monteCarlo.permutationComparison?.dd95Pct ?? null,
      nowRow,
      nowRow
    );

    outcomes.push({
      hypothesisId: entry.hypId,
      experimentId: entry.expId,
      strategyCode: entry.contract.strategyCode,
      family: entry.contract.family,
      configHash: entry.configHash,
      codeVersion: entry.codeVersion,
      effectiveParameters: entry.effectiveParameters,
      cached: false,
      status,
      isTrades: entry.isMetrics.totalTrades,
      isProfitFactor: entry.isMetrics.profitFactor,
      oosTrades: entry.oosMetrics.totalTrades,
      oosProfitFactor: entry.oosMetrics.profitFactor,
      oosNetProfit: entry.oosMetrics.netProfitUsd,
      dsr: entry.dsr.value,
      dsrMethod: entry.dsr.method,
      pbo: entry.pbo.value,
      pboMethod: entry.pbo.method,
      bhFdrQ: entry.bhFdr.adjustedQ,
      bonferroniP: entry.bhFdr.bonferroniComparison,
      bootstrapCiLow: entry.bootstrap95Ci.ciLow,
      bootstrapMethod: entry.bootstrap95Ci.method,
      iidBootstrapCiLow: entry.bootstrap95Ci.iidComparison?.ciLow ?? null,
      mcDd95Pct: entry.monteCarlo.dd95Pct,
      mcPermutationDd95Pct: entry.monteCarlo.permutationComparison?.dd95Pct ?? null,
      walkForward: `${entry.walkForward.positiveFolds}/${entry.walkForward.totalFolds}`,
      walkForwardMethod: entry.walkForward.method,
      failureReasons: entry.failureReasons,
    });
  }
  if (timeframe === 'M15' && runtimeProfile.isMemoryConstrained512) {
    clearAllHistoricalCaches();
  }
  stageTimings.emp005ResearchBatchMs = Date.now() - tStage3;

  // Emit real EMP-005 institutional handoff package to MGR-002 (idempotent per cycle)
  let emp005HandoffId: string | null = null;
  try {
    const bestEntry = [...batchEntries]
      .filter((e) => !e.isStage1Rejected)
      .sort((a, b) => b.oosMetrics.profitFactor - a.oosMetrics.profitFactor)[0];
    const ho = dispatchInstitutionalHandoff({
      targetUnit: 'MGR-002',
      strategyId: bestEntry ? `${bestEntry.contract.strategyCode}-${timeframe}` : `BATCH-${cycleId}`,
      summary: `Cycle ${cycleId} (${timeframe}): ran=${experimentsRun}, cache=${cacheHits}, earlyRejected=${preliminaryRejected}, fullValidated=${fullValidationsRun}, strictPassed=${strictGatesPassed}`,
      metricsPayload: {
        cycleId,
        timeframe,
        archiveSha256,
        experimentsRun,
        cacheHits,
        preliminaryRejected,
        fullValidationsRun,
        strictGatesPassed,
        bestCandidate: bestEntry
          ? {
              code: bestEntry.contract.strategyCode,
              family: bestEntry.contract.family,
              oosTrades: bestEntry.oosMetrics.totalTrades,
              oosProfitFactor: bestEntry.oosMetrics.profitFactor,
              oosNetProfitUsd: bestEntry.oosMetrics.netProfitUsd,
              failureReasons: bestEntry.failureReasons,
            }
          : null,
      },
      actorId: 'EMP-005',
      actorRole: 'EMP_005',
      idempotencyKey: `ho5-cycle-${cycleId}`,
    });
    emp005HandoffId = ho.handoffId;
  } catch {
    // Non-fatal in minimal test fixtures
  }

  // Record genuine MGR-002 engine execution timestamps strictly for engines executed in this cycle
  recordMgr2EngineRun('STR-06', `Cycle ${cycleId} (${timeframe}): generated=${hypotheses.length}, unique=${hypotheses.length - duplicateHypothesesRejected}, dupSkipped=${duplicateHypothesesRejected}`);
  recordMgr2EngineRun('STR-10', `Cycle ${cycleId} (${timeframe}): causal MTF context active`);
  recordMgr2EngineRun('STR-13', `Cycle ${cycleId} (${timeframe}): experiments=${experimentsRun}, cacheHits=${cacheHits}, earlyRejected=${preliminaryRejected}`);
  recordMgr2EngineRun('STR-14', `Cycle ${cycleId} (${timeframe}): evaluated=${batchEntries.length}, fullValidated=${fullValidationsRun}`);
  recordMgr2EngineRun('STR-15', `Cycle ${cycleId} (${timeframe}): strict 9-gate passed=${strictGatesPassed}/${fullValidationsRun}`);
  recordMgr2EngineRun('STR-18', `Cycle ${cycleId} (${timeframe}): persisted to research_hypotheses_queue (handoff=${emp005HandoffId ?? 'NONE'})`);
  if (fullValidationsRun > 0) {
    recordMgr2EngineRun('STR-23', `Cycle ${cycleId} (${timeframe}): Block-Bootstrap(${effectiveBootstrap}), MC(${effectiveMcPaths}), DSR, CSCV-PBO, BH-FDR executed`);
  }

  completeResearchTask(
    taskEmp5.taskId,
    'EMP-005',
    {
      summary: `Executed ${experimentsRun} experiments (${cacheHits} cache hits, ${preliminaryRejected} screen-rejected, ${fullValidationsRun} full-validated, ${strictGatesPassed} strict-passed)`,
      experimentsRun,
      cacheHits,
      preliminaryRejected,
      fullValidationsRun,
      strictGatesPassed,
      handoffId: emp005HandoffId,
    },
    'COMPLETED'
  );

  // Stage 4: Consume handoffs + integrated MGR-002 engine context (STR-04/07/08/09/16/17/20) + supervision + CEO eligibility
  const tStage4 = Date.now();
  const handoffStats = consumeSubordinateHandoffs();
  const departmentHealth = auditMgr002DepartmentHealth({ recoverStaleTasks: false });
  const ceoSubStats = evaluateAndAutoSubmitEligibleStrategies('MGR-002');

  let integratedEngineContext: Record<string, unknown> = { status: 'NOT_EVALUATED' };
  try {
    const stratRows = db.prepare(`SELECT id, code FROM strategies ORDER BY id LIMIT 2`).all() as Array<{ id: string; code: string }>;
    const sd = await import('./strategyDirectorEngine.ts');
    const liveRegime = sd.classifyMgr2MarketRegime('M15');
    const multiStrategyComparison =
      stratRows.length >= 2 ? sd.compareStrategies(stratRows[0].id, stratRows[1].id) : null;

    let opportunityEvaluation: Record<string, unknown> | null = null;
    if (stratRows.length >= 1) {
      const recentOppCutoff = new Date(Date.now() - 30 * 60_000).toISOString();
      const recentOpp = db
        .prepare(`SELECT id, verdict, entry_zone, invalidation_level, risk_reward_ratio, created_at FROM mgr2_opportunity_reports WHERE strategy_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1`)
        .get(stratRows[0].id, recentOppCutoff) as Record<string, unknown> | undefined;
      opportunityEvaluation = recentOpp
        ? { reusedRecent: true, ...recentOpp }
        : (sd.evaluateOpportunityProtocol(stratRows[0].id, 'M15', 'MGR-002', 'DIRECTOR') as Record<string, unknown>);
    }

    const expSummary = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'TESTED_INFERIOR' THEN 1 ELSE 0 END) AS testedInferior,
                SUM(CASE WHEN status = 'REJECTED_HOLD_ORIGINAL' THEN 1 ELSE 0 END) AS rejectedHoldOriginal,
                SUM(CASE WHEN status = 'CANDIDATE_FOR_VALIDATION' THEN 1 ELSE 0 END) AS candidatesForValidation,
                SUM(CASE WHEN status = 'NOT_SELECTED_IS_RANK' THEN 1 ELSE 0 END) AS isRankedTrials,
                MAX(updated_at) AS latestUpdatedAt
         FROM mgr2_experiments`
      )
      .get() as Record<string, unknown>;

    integratedEngineContext = {
      status: 'INTEGRATED',
      regime: liveRegime.regime,
      supportResistance: {
        status: liveRegime.supportResistance.status,
        supportLevels: liveRegime.supportResistance.supportLevels.length,
        resistanceLevels: liveRegime.supportResistance.resistanceLevels.length,
        demandZones: liveRegime.supportResistance.demandZones.length,
        supplyZones: liveRegime.supportResistance.supplyZones.length,
      },
      falseSignals: {
        whipsawRiskScore: liveRegime.whipsawRiskScore,
        flagsCount: liveRegime.falseSignalFlags.length,
      },
      multiStrategyWinner: multiStrategyComparison?.winner ?? null,
      opportunityVerdict: (opportunityEvaluation as { verdict?: string } | null)?.verdict ?? null,
      opportunityReportId: (opportunityEvaluation as { id?: string } | null)?.id ?? null,
      experimentsSummary: expSummary,
    };
  } catch (err) {
    integratedEngineContext = { status: 'DEGRADED', error: err instanceof Error ? err.message : String(err) };
  }
  stageTimings.handoffsAndGovernanceMs = Date.now() - tStage4;

  // Increment MGR-002 real orchestration cycle counter once per completed cycle
  try {
    db.prepare(`UPDATE agents SET task_count = task_count + 1, last_updated = ? WHERE id = 'MGR-002'`).run(
      new Date().toISOString()
    );
  } catch {
    // Non-fatal in minimal test fixtures
  }

  const totalDurationMs = Date.now() - cycleStart;
  const slowestStage = Object.entries(stageTimings).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'NONE';
  const topRejectionReason =
    Array.from(rejectionReasonCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const rejectionRate =
    hypotheses.length > 0 ? Number((((hypotheses.length - strictGatesPassed) / hypotheses.length) * 100).toFixed(2)) : 0;

  const completedAt = new Date().toISOString();
  const peakRssFinal = Number(Math.max(peakRssMb, getProcessMemoryMb().rssMb).toFixed(2));
  const uniqueHypothesesTested = hypotheses.length - duplicateHypothesesRejected;
  const finalSummary = {
    cycleId,
    codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
    methodologyVersion: '2.1.0',
    timeframe,
    dataSource: DUKASCOPY_SOURCE_ID,
    archiveSha256,
    barsInSample: split.inSampleBars.length,
    barsEmbargo: split.embargoBars.length,
    barsOutOfSample: split.outOfSampleBars.length,
    strictlyNonOverlappingSplit: split.strictlyNonOverlapping,
    tasksDelegated: [taskEmp5.taskId, taskEmp6.taskId, taskEmp7.taskId, taskEmp10.taskId],
    emp005HandoffId,
    hypothesesGenerated: hypotheses.length,
    uniqueHypothesesTested,
    duplicateHypothesesRejected,
    experimentsRun,
    cacheHits,
    preliminaryRejected,
    fullValidationsRun,
    strictGatesPassed,
    ceoSubmissionsCreated: ceoSubStats.submittedCount,
    handoffsConsumed: handoffStats.newlyConsumed,
    handoffsConsumedTotal: handoffStats.totalConsumed,
    departmentHealth,
    integratedEngineContext,
    rejectionRatePct: rejectionRate,
    topRejectionReason,
    slowestStage,
    stageTimings,
    totalDurationMs,
    memoryTelemetry: {
      cpuCount: runtimeProfile.cpuCount,
      workersUsed,
      effectiveMemoryMb: runtimeProfile.effectiveMemoryMb,
      maxResearchRssMb: getMaxResearchRssMb(),
      beforeLoad: memBeforeLoad,
      afterLoad: memAfterLoad,
      endCycle: getProcessMemoryMb(),
      peakRssMb: peakRssFinal,
      cache: getDukascopyCacheTelemetry(),
      unifiedCache: getUnifiedHistoricalCacheTelemetry(),
    },
    governanceThresholdsUnchanged: STRICT_GOVERNANCE_THRESHOLDS,
    emp006Context: compactEmp006Context ?? { error: emp6Settled.status === 'rejected' ? String(emp6Settled.reason) : 'EMP-006 context unavailable' },
    emp007Context: emp7Settled.status === 'fulfilled' ? { meanSpreadUsd: emp7Settled.value.costReport.meanHistoricalSpreadUsd, p95SpreadUsd: emp7Settled.value.costReport.p95HistoricalSpreadUsd, peerContractsCount: emp7Settled.value.peerContractsCount } : { error: String(emp7Settled.reason) },
    emp010Context: emp10Settled.status === 'fulfilled' ? emp10Settled.value : { error: String(emp10Settled.reason) },
    outcomes,
  };

  db.prepare(
    `UPDATE research_cycles SET
      status = 'COMPLETED',
      hypotheses_generated = ?,
      unique_hypotheses_tested = ?,
      duplicate_hypotheses_rejected = ?,
      experiments_run = ?,
      cache_hits = ?,
      preliminary_rejected = ?,
      full_validations_run = ?,
      strict_gates_passed = ?,
      ceo_submissions_created = ?,
      slowest_stage = ?,
      stage_timings_json = ?,
      summary_json = ?,
      peak_rss_mb = ?,
      completed_at = ?
     WHERE cycle_id = ?`
  ).run(
    hypotheses.length,
    uniqueHypothesesTested,
    duplicateHypothesesRejected,
    experimentsRun,
    cacheHits,
    preliminaryRejected,
    fullValidationsRun,
    strictGatesPassed,
    ceoSubStats.submittedCount,
    slowestStage,
    JSON.stringify(stageTimings),
    JSON.stringify(finalSummary),
    peakRssFinal,
    completedAt,
    cycleId
  );

  db.prepare(
    `INSERT INTO research_throughput_metrics (
      metric_id, cycle_id, window_date, hypotheses_count, experiments_count, backtests_count,
      cache_hits, median_time_to_screen_ms, median_time_to_full_val_ms,
      rejection_rate, top_rejection_reason, slowest_stage, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `MET-${cycleId}`,
    cycleId,
    completedAt.slice(0, 10),
    hypotheses.length,
    experimentsRun,
    experimentsRun,
    cacheHits,
    median(screenTimes),
    median(fullValTimes),
    rejectionRate,
    topRejectionReason,
    slowestStage,
    totalDurationMs,
    completedAt
  );

  appendAuditLog('MGR-002', 'DIRECTOR', 'BOUNDED_RESEARCH_CYCLE_COMPLETED', 'research_cycles', cycleId, {
    timeframe,
    experimentsRun,
    cacheHits,
    strictGatesPassed,
    totalDurationMs,
  });

  return finalSummary;
  } finally {
    if (getRuntimeComputeProfile().isMemoryConstrained512) {
      clearAllHistoricalCaches();
    }
    if (activeResearchCycleId === cycleId) {
      activeResearchCycleId = null;
      activeResearchCycleTimeframe = null;
      activeResearchCycleStartedAt = null;
    }
  }
}

// ── 7. Automatic CEO-001 Strategy Submission (Section 18 — zero auto-approval)

export function evaluateAndAutoSubmitEligibleStrategies(actorId = 'MGR-002') {
  ensureStrategicOrchestratorTables();
  const rows = db
    .prepare(
      `SELECT s.id, s.name, s.code, s.current_version, s.status, s.params_json,
              g.historical_testing_done, g.oos_validation_done, g.realistic_cost_done,
              g.robustness_testing_done, g.mgr003_risk_review_status, g.mgr004_quality_review_status,
              g.ceo_approval_status
       FROM strategies s
       JOIN mgr2_approval_gates g ON g.strategy_id = s.id
       WHERE g.historical_testing_done = 1
         AND g.oos_validation_done = 1
         AND g.realistic_cost_done = 1
         AND g.robustness_testing_done = 1
         AND g.mgr003_risk_review_status = 'APPROVED'
         AND g.mgr004_quality_review_status = 'APPROVED'
         AND g.ceo_approval_status != 'APPROVED'`
    )
    .all() as Array<Record<string, unknown>>;

  const created: string[] = [];
  const skippedDuplicates: string[] = [];
  const now = new Date().toISOString();

  for (const row of rows) {
    const strategyId = String(row.id);
    const version = String(row.current_version);
    const dossier = {
      strategyId,
      code: row.code,
      name: row.name,
      version,
      governanceThresholds: STRICT_GOVERNANCE_THRESHOLDS,
      gates: {
        historicalTesting: true,
        oosValidation: true,
        realisticCost: true,
        robustnessTesting: true,
        mgr003RiskReview: row.mgr003_risk_review_status,
        mgr004QualityReview: row.mgr004_quality_review_status,
        ceoApproval: row.ceo_approval_status,
      },
      params: JSON.parse(String(row.params_json || '{}')),
      limitations: [
        'EMP-008 historical news consensus unavailable in free sources (BLOCKED).',
        'NO_LIVE_TRADING: approval activates eligibility only under broker_mode=DISABLED_NO_LIVE_TRADING.',
      ],
      submittedBy: actorId,
      submittedAtUtc: now,
    };
    const validationHash = sha256(JSON.stringify({ strategyId, version, gates: dossier.gates, params: dossier.params }));
    const submissionId = `CSUB-${sha256(`${strategyId}|${version}|${validationHash}`).slice(0, 14).toUpperCase()}`;

    const existing = db.prepare(`SELECT submission_id FROM ceo_strategy_submissions WHERE submission_id = ?`).get(submissionId);
    if (existing) {
      skippedDuplicates.push(submissionId);
      continue;
    }

    let messageId: string | null = null;
    try {
      const msgRes = sendInterMindMessage({
        senderId: 'MGR-002',
        receiverId: 'CEO-001',
        subject: `CEO Approval Submission · ${String(row.code)} v${version}`,
        body: `Strategy ${strategyId} passed Historical, OOS, Realistic Cost, Robustness, MGR-003, and MGR-004 gates. Submitted for independent CEO-001 review. Zero auto-approval applied.`,
        messageType: 'CEO_STRATEGY_SUBMISSION',
        priority: 'HIGH',
        payload: { submissionId, strategyId, version, validationHash },
        requiredAction: 'CEO_APPROVE_OR_REJECT_OR_RETURN',
        idempotencyKey: `ceo-sub-${submissionId}`,
        idPrefix: 'CSUB',
      });
      messageId = msgRes.message.id;
    } catch {
      // Non-fatal in minimal test fixtures
    }

    db.prepare(
      `INSERT INTO ceo_strategy_submissions (
        submission_id, strategy_id, strategy_version, validation_hash, status,
        dossier_json, mgr003_status, mgr004_status, inter_mind_message_id, submitted_at
      ) VALUES (?, ?, ?, ?, 'CEO_REVIEW_PENDING', ?, ?, ?, ?, ?)`
    ).run(
      submissionId,
      strategyId,
      version,
      validationHash,
      JSON.stringify(dossier),
      String(row.mgr003_risk_review_status),
      String(row.mgr004_quality_review_status),
      messageId,
      now
    );

    db.prepare(`UPDATE mgr2_strategy_protocols SET submitted_to_ceo = 1, updated_at = ? WHERE strategy_id = ?`).run(now, strategyId);
    appendAuditLog(actorId, 'DIRECTOR', 'CEO_STRATEGY_SUBMITTED', 'ceo_strategy_submissions', submissionId, {
      strategyId,
      version,
      validationHash,
      messageId,
    });
    created.push(submissionId);
  }

  return { eligibleCount: rows.length, submittedCount: created.length, created, skippedDuplicates };
}

export function recordCeoSubmissionDecision(
  submissionId: string,
  decision: 'CEO_APPROVED' | 'CEO_REJECTED' | 'CEO_RETURNED_FOR_REVISION',
  notes: string,
  actorId: string,
  actorRole: string
) {
  ensureStrategicOrchestratorTables();
  if (!['CEO', 'SUPER ADMIN'].includes(actorRole)) {
    throw new Error('FORBIDDEN: Only CEO-001 or SUPER ADMIN may decide strategy submissions.');
  }

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    const sub = db.prepare(`SELECT * FROM ceo_strategy_submissions WHERE submission_id = ?`).get(submissionId) as
      | {
          submission_id: string;
          strategy_id: string;
          strategy_version: string;
          status: string;
          mgr003_status: string;
          mgr004_status: string;
        }
      | undefined;
    if (!sub) throw new Error(`SUBMISSION_NOT_FOUND: ${submissionId}`);

    if (sub.status === 'CEO_APPROVED' || sub.status === 'CEO_REJECTED') {
      throw new Error(`INVALID_STATE_TRANSITION: Submission ${submissionId} already finalized as ${sub.status}.`);
    }

    const gateRow = db
      .prepare(`SELECT * FROM mgr2_approval_gates WHERE strategy_id = ?`)
      .get(sub.strategy_id) as
      | {
          historical_testing_done: number;
          oos_validation_done: number;
          realistic_cost_done: number;
          robustness_testing_done: number;
          mgr003_risk_review_status: string;
          mgr004_quality_review_status: string;
        }
      | undefined;

    if (decision === 'CEO_APPROVED') {
      if (sub.mgr003_status !== 'APPROVED' || sub.mgr004_status !== 'APPROVED') {
        throw new Error('GOVERNANCE_VIOLATION: Cannot approve submission without MGR-003 and MGR-004 APPROVED in submission dossier.');
      }
      if (
        !gateRow ||
        gateRow.historical_testing_done !== 1 ||
        gateRow.oos_validation_done !== 1 ||
        gateRow.realistic_cost_done !== 1 ||
        gateRow.robustness_testing_done !== 1 ||
        gateRow.mgr003_risk_review_status !== 'APPROVED' ||
        gateRow.mgr004_quality_review_status !== 'APPROVED'
      ) {
        throw new Error('GOVERNANCE_VIOLATION: Live mgr2_approval_gates record does not satisfy all independent prerequisites for CEO approval.');
      }
    }

    // 1. Update ceo_strategy_submissions
    db.prepare(
      `UPDATE ceo_strategy_submissions
       SET status = ?, ceo_decision_by = ?, ceo_decision_notes = ?, decided_at = ?
       WHERE submission_id = ?`
    ).run(decision, actorId, notes, now, submissionId);

    // 2. Synchronize mgr2_approval_gates atomically
    if (decision === 'CEO_APPROVED') {
      db.prepare(
        `UPDATE mgr2_approval_gates
         SET ceo_approval_status = 'APPROVED',
             current_gate = 'DEMO_TRADING_ELIGIBLE',
             demo_trading_eligible = 1,
             blocking_reasons_json = '[]',
             updated_at = ?
         WHERE strategy_id = ?`
      ).run(now, sub.strategy_id);
    } else if (decision === 'CEO_REJECTED') {
      db.prepare(
        `UPDATE mgr2_approval_gates
         SET ceo_approval_status = 'REJECTED',
             current_gate = 'CEO_REJECTED',
             demo_trading_eligible = 0,
             blocking_reasons_json = ?,
             updated_at = ?
         WHERE strategy_id = ?`
      ).run(JSON.stringify([`CEO_REJECTED: ${notes}`]), now, sub.strategy_id);
    } else {
      db.prepare(
        `UPDATE mgr2_approval_gates
         SET ceo_approval_status = 'PENDING',
             current_gate = 'REVISION_REQUIRED',
             demo_trading_eligible = 0,
             blocking_reasons_json = ?,
             updated_at = ?
         WHERE strategy_id = ?`
      ).run(JSON.stringify([`CEO_RETURNED_FOR_REVISION: ${notes}`]), now, sub.strategy_id);
    }

    // 3. Synchronize strategies.status atomically (NEVER authorizes live trading under broker_mode=DISABLED_NO_LIVE_TRADING)
    const nextStrategyStatus =
      decision === 'CEO_APPROVED' ? 'APPROVED' : decision === 'CEO_REJECTED' ? 'REJECTED' : 'DRAFT';
    db.prepare(`UPDATE strategies SET status = ?, updated_at = ? WHERE id = ?`).run(
      nextStrategyStatus,
      now,
      sub.strategy_id
    );

    return { strategyId: sub.strategy_id, nextStrategyStatus };
  });

  const synced = tx();

  appendAuditLog(actorId, actorRole, 'CEO_SUBMISSION_DECISION', 'ceo_strategy_submissions', submissionId, {
    strategyId: synced.strategyId,
    decision,
    notes,
    syncedTables: ['ceo_strategy_submissions', 'mgr2_approval_gates', 'strategies'],
    nextStrategyStatus: synced.nextStrategyStatus,
  });

  return db.prepare(`SELECT * FROM ceo_strategy_submissions WHERE submission_id = ?`).get(submissionId);
}

// ── 8. Persistent Autonomous Research Job Queue & Bounded Scheduler (DEF-01) ─

const RESEARCH_AUTONOMOUS_ENABLED_KEY = 'RESEARCH_AUTONOMOUS_ENABLED';
const RESEARCH_ROUND_ROBIN_TFS: DukascopyTimeframe[] = ['H4', 'H1', 'D1', 'M30', 'M15'];
const DEFAULT_SCHEDULER_TICK_MS = 60_000;
const DEFAULT_AUTO_ENQUEUE_INTERVAL_MS = 10 * 60_000;
const DEFAULT_JOB_LEASE_MS = 15 * 60_000;

let researchSchedulerTimer: NodeJS.Timeout | null = null;
let researchSchedulerInFlight = false;
let roundRobinTfIndex = 0;
let lastAutoEnqueueAtMs = 0;
let lastSchedulerTickAt: string | null = null;
let lastSchedulerError: string | null = null;

export interface ResearchJobRow {
  job_id: string;
  timeframe: DukascopyTimeframe;
  batch_size: number;
  priority: number;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'RETRY_WAIT' | 'DEAD_LETTER' | 'CANCELLED';
  attempts: number;
  max_attempts: number;
  lease_owner: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  next_run_at: string;
  last_error: string | null;
  cycle_id: string | null;
  idempotency_key: string | null;
  trigger_source: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export function isAutonomousResearchSchedulerEnabled(): boolean {
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = ?`)
      .get(RESEARCH_AUTONOMOUS_ENABLED_KEY) as { value_json?: string } | undefined;
    if (!row?.value_json) return true;
    return Boolean(JSON.parse(row.value_json));
  } catch {
    return true;
  }
}

export function setAutonomousResearchSchedulerEnabled(
  enabled: boolean,
  actorId: string,
  actorRole: string
) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(RESEARCH_AUTONOMOUS_ENABLED_KEY, JSON.stringify(Boolean(enabled)), actorId, now);
  appendAuditLog(actorId, actorRole, 'RESEARCH_SCHEDULER_TOGGLED', 'institution_settings', RESEARCH_AUTONOMOUS_ENABLED_KEY, {
    enabled: Boolean(enabled),
  });
  if (enabled) {
    startAutonomousResearchScheduler();
  } else {
    stopAutonomousResearchScheduler();
  }
  return getResearchSchedulerStatus();
}

export function enqueueResearchJob(input: {
  timeframe: DukascopyTimeframe;
  batchSize?: number;
  priority?: number;
  maxAttempts?: number;
  idempotencyKey?: string;
  triggerSource?: string;
  nextRunAt?: string;
}) {
  ensureStrategicOrchestratorTables();
  const now = new Date().toISOString();
  const idempotencyKey =
    input.idempotencyKey ?? `RJOB-${input.timeframe}-${Math.floor(Date.now() / 60_000)}-${input.triggerSource ?? 'SCHEDULER'}`;
  const existing = db
    .prepare(`SELECT * FROM research_job_queue WHERE idempotency_key = ?`)
    .get(idempotencyKey) as ResearchJobRow | undefined;
  if (existing) {
    return { deduplicated: true, job: existing };
  }
  const jobId = `RJOB-${sha256(`${idempotencyKey}|${now}`).slice(0, 12).toUpperCase()}`;
  const batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, input.batchSize ?? 13));
  const priority = Math.min(100, Math.max(1, input.priority ?? 50));
  const maxAttempts = Math.min(5, Math.max(1, input.maxAttempts ?? 3));

  db.prepare(
    `INSERT INTO research_job_queue (
      job_id, timeframe, batch_size, priority, status, attempts, max_attempts,
      next_run_at, idempotency_key, trigger_source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'QUEUED', 0, ?, ?, ?, ?, ?, ?)`
  ).run(
    jobId,
    input.timeframe,
    batchSize,
    priority,
    maxAttempts,
    input.nextRunAt ?? now,
    idempotencyKey,
    input.triggerSource ?? 'SCHEDULER',
    now,
    now
  );
  return {
    deduplicated: false,
    job: db.prepare(`SELECT * FROM research_job_queue WHERE job_id = ?`).get(jobId) as ResearchJobRow,
  };
}

export function recoverExpiredResearchJobLeases(nowIso = new Date().toISOString()): {
  requeued: number;
  deadLettered: number;
} {
  ensureStrategicOrchestratorTables();
  const expired = db
    .prepare(
      `SELECT * FROM research_job_queue
       WHERE status = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`
    )
    .all(nowIso) as ResearchJobRow[];
  let requeued = 0;
  let deadLettered = 0;
  for (const job of expired) {
    if (job.attempts >= job.max_attempts) {
      db.prepare(
        `UPDATE research_job_queue
         SET status = 'DEAD_LETTER', lease_owner = NULL, lease_expires_at = NULL,
             last_error = ?, updated_at = ?
         WHERE job_id = ?`
      ).run(`LEASE_EXPIRED_MAX_ATTEMPTS (${job.attempts}/${job.max_attempts})`, nowIso, job.job_id);
      deadLettered++;
    } else {
      const backoffMs = Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, job.attempts - 1));
      const nextRunAt = new Date(Date.parse(nowIso) + backoffMs).toISOString();
      db.prepare(
        `UPDATE research_job_queue
         SET status = 'RETRY_WAIT', lease_owner = NULL, lease_expires_at = NULL,
             next_run_at = ?, last_error = 'LEASE_EXPIRED_RECOVERED', updated_at = ?
         WHERE job_id = ?`
      ).run(nextRunAt, nowIso, job.job_id);
      requeued++;
    }
  }
  return { requeued, deadLettered };
}

export function claimNextResearchJob(
  ownerId = `SCHED-${process.pid}`,
  leaseMs = DEFAULT_JOB_LEASE_MS,
  nowIso = new Date().toISOString()
): ResearchJobRow | null {
  ensureStrategicOrchestratorTables();
  const leaseExpiresAt = new Date(Date.parse(nowIso) + leaseMs).toISOString();
  const tx = db.transaction(() => {
    const candidate = db
      .prepare(
        `SELECT * FROM research_job_queue
         WHERE status IN ('QUEUED', 'RETRY_WAIT') AND next_run_at <= ?
         ORDER BY priority ASC, created_at ASC
         LIMIT 1`
      )
      .get(nowIso) as ResearchJobRow | undefined;
    if (!candidate) return null;
    const upd = db
      .prepare(
        `UPDATE research_job_queue
         SET status = 'RUNNING', attempts = attempts + 1, lease_owner = ?,
             lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
         WHERE job_id = ? AND status IN ('QUEUED', 'RETRY_WAIT')`
      )
      .run(ownerId, leaseExpiresAt, nowIso, nowIso, candidate.job_id);
    if (upd.changes === 0) return null;
    return db.prepare(`SELECT * FROM research_job_queue WHERE job_id = ?`).get(candidate.job_id) as ResearchJobRow;
  });
  return tx();
}

export function heartbeatResearchJob(jobId: string, leaseMs = DEFAULT_JOB_LEASE_MS): boolean {
  const now = new Date();
  const res = db
    .prepare(
      `UPDATE research_job_queue SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
       WHERE job_id = ? AND status = 'RUNNING'`
    )
    .run(now.toISOString(), new Date(now.getTime() + leaseMs).toISOString(), now.toISOString(), jobId);
  return res.changes > 0;
}

export function completeResearchJob(jobId: string, cycleId: string): boolean {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE research_job_queue
       SET status = 'COMPLETED', cycle_id = ?, lease_owner = NULL, lease_expires_at = NULL,
           last_error = NULL, completed_at = ?, updated_at = ?
       WHERE job_id = ?`
    )
    .run(cycleId, now, now, jobId);
  return res.changes > 0;
}

export function failResearchJobWithBackoff(jobId: string, errorMessage: string, nowIso = new Date().toISOString()): ResearchJobRow | null {
  const row = db.prepare(`SELECT * FROM research_job_queue WHERE job_id = ?`).get(jobId) as ResearchJobRow | undefined;
  if (!row) return null;
  if (row.attempts >= row.max_attempts) {
    db.prepare(
      `UPDATE research_job_queue
       SET status = 'DEAD_LETTER', lease_owner = NULL, lease_expires_at = NULL,
           last_error = ?, updated_at = ?
       WHERE job_id = ?`
    ).run(errorMessage.slice(0, 500), nowIso, jobId);
  } else {
    const backoffMs = Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, row.attempts - 1));
    const nextRunAt = new Date(Date.parse(nowIso) + backoffMs).toISOString();
    db.prepare(
      `UPDATE research_job_queue
       SET status = 'RETRY_WAIT', lease_owner = NULL, lease_expires_at = NULL,
           next_run_at = ?, last_error = ?, updated_at = ?
       WHERE job_id = ?`
    ).run(nextRunAt, errorMessage.slice(0, 500), nowIso, jobId);
  }
  return db.prepare(`SELECT * FROM research_job_queue WHERE job_id = ?`).get(jobId) as ResearchJobRow;
}

export async function runResearchSchedulerTick(opts: { forceEnqueue?: boolean } = {}) {
  ensureStrategicOrchestratorTables();
  if (researchSchedulerInFlight || activeResearchCycleId !== null) {
    return { status: 'SKIPPED_IN_FLIGHT' as const };
  }
  lastSchedulerTickAt = new Date().toISOString();
  try {
    // Respect emergency halt if risk_profiles table exists
    const haltRow = db.prepare(`SELECT halted FROM risk_profiles LIMIT 1`).get() as { halted?: number } | undefined;
    if (haltRow?.halted === 1) {
      return { status: 'SKIPPED_RISK_HALTED' as const };
    }
  } catch {
    // safe if minimal test DB lacks risk_profiles
  }

  if (masterCycleInFlightProbe?.()) {
    return { status: 'SKIPPED_MASTER_CYCLE_IN_FLIGHT' as const };
  }

  const runtimeProfile = getRuntimeComputeProfile();
  if (runtimeProfile.isMemoryConstrained512 && process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER !== 'true') {
    lastSchedulerError = 'OFFLOADED_TO_GITHUB_ACTIONS_512MB_GUARD';
    return { status: 'SKIPPED_OFFLOADED_TO_GITHUB_ACTIONS' as const };
  }

  const mem = getProcessMemoryMb();
  const heapGuardLimitMb = runtimeProfile.heapLimitMb ? runtimeProfile.heapLimitMb * 0.8 : null;
  if (
    mem.rssMb > getMaxResearchRssMb() * 0.92 ||
    (heapGuardLimitMb !== null && mem.heapUsedMb > heapGuardLimitMb)
  ) {
    lastSchedulerError = `MEMORY_PRESSURE_GUARD: rssMb=${mem.rssMb} > 92% of ${getMaxResearchRssMb()}MB (heapUsed=${mem.heapUsedMb}MB)`;
    return { status: 'SKIPPED_MEMORY_PRESSURE' as const, rssMb: mem.rssMb };
  }

  recoverExpiredResearchJobLeases();
  auditMgr002DepartmentHealth({ recoverStaleTasks: true });

  const pendingCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM research_job_queue WHERE status IN ('QUEUED', 'RETRY_WAIT')`).get() as { c: number }
  ).c;

  if (
    pendingCount === 0 &&
    (opts.forceEnqueue || Date.now() - lastAutoEnqueueAtMs >= DEFAULT_AUTO_ENQUEUE_INTERVAL_MS)
  ) {
    const tf = RESEARCH_ROUND_ROBIN_TFS[roundRobinTfIndex % RESEARCH_ROUND_ROBIN_TFS.length];
    roundRobinTfIndex = (roundRobinTfIndex + 1) % RESEARCH_ROUND_ROBIN_TFS.length;
    if (isDukascopyArchiveAvailable(tf)) {
      enqueueResearchJob({
        timeframe: tf,
        batchSize: 13,
        priority: 50,
        idempotencyKey: `AUTO-RR-${tf}-${Math.floor(Date.now() / DEFAULT_AUTO_ENQUEUE_INTERVAL_MS)}`,
        triggerSource: 'AUTONOMOUS_ROUND_ROBIN',
      });
      lastAutoEnqueueAtMs = Date.now();
    }
  }

  const job = claimNextResearchJob();
  if (!job) {
    return { status: 'IDLE_NO_DUE_JOBS' as const };
  }

  researchSchedulerInFlight = true;
  const hbTimer = setInterval(() => {
    heartbeatResearchJob(job.job_id);
  }, 60_000);
  if (typeof hbTimer.unref === 'function') hbTimer.unref();

  try {
    const roundKey = 'RESEARCH_EXPLORATION_ROUND';
    let currentRound = 0;
    try {
      const rRow = db.prepare(`SELECT value_json FROM institution_settings WHERE key = ?`).get(roundKey) as { value_json?: string } | undefined;
      if (rRow?.value_json) currentRound = Math.max(0, Number(JSON.parse(rRow.value_json)) || 0);
      const nextRound = currentRound + 1;
      db.prepare(
        `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
         VALUES (?, ?, 'RESEARCH_SCHEDULER', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
      ).run(roundKey, JSON.stringify(nextRound), new Date().toISOString());
    } catch {
      // safe in minimal test fixture
    }

    const result = await runBoundedResearchCycle({
      timeframe: job.timeframe,
      batchSize: job.batch_size,
      triggerSource: `QUEUE:${job.job_id}:${job.trigger_source}`,
      useCache: true,
      fastScreenBeforeFullValidation: true,
      seed: 42 + currentRound * 37 + (job.attempts - 1) * 17,
      explorationRound: currentRound,
    });
    completeResearchJob(job.job_id, result.cycleId);
    lastSchedulerError = null;
    return { status: 'EXECUTED' as const, jobId: job.job_id, cycleId: result.cycleId, timeframe: job.timeframe, explorationRound: currentRound };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastSchedulerError = msg;
    failResearchJobWithBackoff(job.job_id, msg);
    return { status: 'FAILED' as const, jobId: job.job_id, error: msg };
  } finally {
    clearInterval(hbTimer);
    researchSchedulerInFlight = false;
  }
}

// ── 8B. Explicit 3-Stage Fast Strategy Discovery Funnel ─────────────────────
// Stage 1: FAST SCREENING (wide diverse IS-only screening across all 13 families)
// Stage 2: SHORTLIST (top IS-ranked diverse candidates -> full cost & regime metrics)
// Stage 3: FULL VALIDATION (ALL unchanged strict gates; zero auto-approval)

export interface ThreeStageDiscoveryOptions {
  timeframes?: DukascopyTimeframe[];
  roundsPerTimeframe?: number;
  batchSizePerRound?: number;
  shortlistPerTimeframe?: number;
  minScreenIsTrades?: number;
  minScreenIsProfitFactor?: number;
  mcPaths?: number;
  bootstrapIterations?: number;
  startingExplorationRound?: number;
  seedBase?: number;
  persistToQueue?: boolean;
}

export async function runFastThreeStageDiscoveryFunnel(opts: ThreeStageDiscoveryOptions = {}) {
  ensureStrategicOrchestratorTables();
  if (activeResearchCycleId !== null) {
    const err = new Error(`RESEARCH_CYCLE_IN_FLIGHT: cycleId=${activeResearchCycleId}`) as Error & { code?: string };
    err.code = 'RESEARCH_CYCLE_IN_FLIGHT';
    throw err;
  }

  const funnelStartMs = Date.now();
  const funnelId = `FUN-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const timeframes: DukascopyTimeframe[] = opts.timeframes ?? ['H4', 'H1', 'D1', 'M30', 'M15'];
  const roundsPerTf = Math.min(8, Math.max(1, opts.roundsPerTimeframe ?? 2));
  const batchSize = Math.min(26, Math.max(13, opts.batchSizePerRound ?? 13));
  const shortlistCap = Math.min(12, Math.max(2, opts.shortlistPerTimeframe ?? 5));
  const minIsTrades = opts.minScreenIsTrades ?? 15;
  const minIsPf = opts.minScreenIsProfitFactor ?? 1.0;
  const mcPaths = Math.max(1000, opts.mcPaths ?? 1000);
  const bootstrapIterations = Math.max(1000, opts.bootstrapIterations ?? 1000);
  const baseRound = opts.startingExplorationRound ?? 1;
  const seedBase = opts.seedBase ?? 500;
  const persistToQueue = opts.persistToQueue ?? true;

  activeResearchCycleId = funnelId;
  activeResearchCycleTimeframe = timeframes[0];
  activeResearchCycleStartedAt = new Date().toISOString();

  try {
    let totalGenerated = 0;
    let totalDuplicatesSkipped = 0;
    let totalCacheHits = 0;
    let totalFreshScreened = 0;
    let totalScreenRejected = 0;
    let totalShortlisted = 0;
    let totalFullValidated = 0;
    let totalStrictPassed = 0;
    let stage1FreshMs = 0;
    let stage2ShortlistMs = 0;
    let stage3FullValMs = 0;
    let cacheLookupMs = 0;

    const perTimeframeReports: Array<Record<string, unknown>> = [];
    const strictWinners: Array<Record<string, unknown>> = [];
    const topCandidatesOverall: Array<Record<string, unknown>> = [];

    for (const tf of timeframes) {
      if (!isDukascopyArchiveAvailable(tf)) continue;
      const runtimeProfile = getRuntimeComputeProfile();
      if (tf === 'M15' && runtimeProfile.isMemoryConstrained512) {
        clearAllHistoricalCaches();
      }
      const archiveSha256 = getDukascopyFileSha256(tf);
      const split = getDukascopyStrictIsOosSplit(tf);
      const preloadedCompactMtf =
        tf === 'M15'
          ? { h1: loadCompactHigherTfCloses('H1'), h4: loadCompactHigherTfCloses('H4') }
          : undefined;
      const oosWindowStartMs = split.outOfSampleBars[0]?.ts ?? 0;
      const oosWindowEndMs = split.outOfSampleBars[split.outOfSampleBars.length - 1]?.closeTs ?? 1;

      const seenHashes = new Set<string>();
      const seenFingerprints: Array<{ family: CanonicalStrategyFamily; params: Record<string, number>; sessionsKey: string }> = [];
      const screenPassed: Array<{
        contract: CanonicalResearchContract;
        configHash: string;
        isMetrics: CanonicalValidationMetrics;
        isRankScore: number;
        screenMs: number;
      }> = [];
      const tfRejectionReasons: Record<string, number> = {};
      let tfGenerated = 0;
      let tfDupSkipped = 0;
      let tfFreshScreened = 0;
      let tfCacheHits = 0;
      let tfScreenRejected = 0;

      // ── STAGE 1: FAST SCREENING (IS-only, zero OOS peeking) ──
      for (let r = 0; r < roundsPerTf; r++) {
        const explorationRound = baseRound + r;
        const batch = generateDiverseHypotheses(tf, batchSize, seedBase + r * 53, explorationRound);
        for (const contract of batch) {
          tfGenerated++;
          totalGenerated++;
          const configHash = computeContractConfigHash(contract);
          const tCache = Date.now();
          if (seenHashes.has(configHash)) {
            tfDupSkipped++;
            totalDuplicatesSkipped++;
            cacheLookupMs += Date.now() - tCache;
            continue;
          }
          seenHashes.add(configHash);

          const sessionsKey = Array.isArray(contract.allowedSessions) ? [...contract.allowedSessions].sort().join(',') : 'ALL';
          const isNearDup = seenFingerprints.some(
            (fp) =>
              fp.family === contract.family &&
              fp.sessionsKey === sessionsKey &&
              computeNormalizedParamDistance(contract.family, fp.params, contract.parameters) < NEAR_DUPLICATE_PARAM_DISTANCE_THRESHOLD
          );
          if (isNearDup) {
            tfDupSkipped++;
            totalDuplicatesSkipped++;
            cacheLookupMs += Date.now() - tCache;
            continue;
          }
          seenFingerprints.push({ family: contract.family, params: contract.parameters, sessionsKey });

          const existingRow = db
            .prepare(`SELECT status, is_profit_factor, is_trades FROM research_hypotheses_queue WHERE config_hash = ? AND archive_sha256 = ? AND code_version = ?`)
            .get(configHash, archiveSha256, CANONICAL_RESEARCH_CODE_VERSION) as
            | { status: string; is_profit_factor: number | null; is_trades: number | null }
            | undefined;
          cacheLookupMs += Date.now() - tCache;
          if (existingRow) {
            tfCacheHits++;
            totalCacheHits++;
            continue;
          }

          const tScr = Date.now();
          const prelim = await executeCanonicalResearchOn6YrArchiveAsync(contract, {
            totalFamilyTrials: batchSize * roundsPerTf,
            fastPreliminaryOnly: true,
            preloadedCompactMtf,
            preloadedSplit: split,
          });
          const scrMs = Date.now() - tScr;
          stage1FreshMs += scrMs;
          tfFreshScreened++;
          totalFreshScreened++;

          const isM = prelim.validation.isMetrics;
          const failKey =
            isM.totalTrades < minIsTrades
              ? `IS_TRADES_BELOW_${minIsTrades}`
              : isM.profitFactor < minIsPf
                ? `IS_PF_BELOW_${minIsPf}`
                : isM.netProfitUsd <= 0
                  ? 'IS_NET_NOT_POSITIVE'
                  : null;

          if (failKey) {
            tfScreenRejected++;
            totalScreenRejected++;
            tfRejectionReasons[failKey] = (tfRejectionReasons[failKey] ?? 0) + 1;
            if (persistToQueue) {
              const nowIso = new Date().toISOString();
              const hypId = `HQ-${sha256(`${configHash}|${archiveSha256}`).slice(0, 14).toUpperCase()}`;
              db.prepare(
                `INSERT OR IGNORE INTO research_hypotheses_queue (
                  hypothesis_id, cycle_id, family, strategy_code, timeframe, config_hash, archive_sha256,
                  status, assigned_unit, is_profit_factor, is_trades, oos_profit_factor, oos_trades, oos_net_profit,
                  rejection_reason, screen_ms, full_val_ms, contract_json, result_summary_json,
                  methodology_version, code_version, effective_params_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'SCREEN_REJECTED', 'EMP-005', ?, ?, 0, 0, 0, ?, ?, 0, ?, ?, '2.1.0', ?, ?, ?, ?)`
              ).run(
                hypId, funnelId, contract.family, contract.strategyCode, tf, configHash, archiveSha256,
                isM.profitFactor, isM.totalTrades, `FAST_SCREEN_REJECT: ${failKey} (IS_PF=${isM.profitFactor}, IS_T=${isM.totalTrades})`,
                scrMs, JSON.stringify(contract), JSON.stringify({ isMetrics: isM, stage: 'FAST_SCREENING' }),
                CANONICAL_RESEARCH_CODE_VERSION, JSON.stringify(prelim.effectiveParameters), nowIso, nowIso
              );
            }
          } else {
            const rankScore = Number((isM.profitFactor * Math.log1p(isM.totalTrades) * (1 - Math.min(0.6, isM.maxDrawdownPct / 100))).toFixed(4));
            screenPassed.push({ contract, configHash, isMetrics: isM, isRankScore: rankScore, screenMs: scrMs });
          }
          await yieldEventLoop();
        }
      }

      // ── STAGE 2: SHORTLIST (IS-only ranking, diverse across families) ──
      const tShort = Date.now();
      screenPassed.sort((a, b) => b.isRankScore - a.isRankScore);
      const shortlist: typeof screenPassed = [];
      const famCounts = new Map<string, number>();
      for (const item of screenPassed) {
        if (shortlist.length >= shortlistCap) break;
        const cnt = famCounts.get(item.contract.family) ?? 0;
        if (cnt >= 2 && screenPassed.length > shortlistCap) continue;
        shortlist.push(item);
        famCounts.set(item.contract.family, cnt + 1);
      }
      stage2ShortlistMs += Date.now() - tShort;
      totalShortlisted += shortlist.length;

      // ── STAGE 3: FULL VALIDATION (ALL unchanged strict gates!) ──
      const fullResults: Array<{
        item: (typeof shortlist)[number];
        result: Awaited<ReturnType<typeof executeCanonicalResearchOn6YrArchiveAsync>>;
        blockReturns8: number[];
        oosPnls: number[];
        fullValMs: number;
      }> = [];
      for (const item of shortlist) {
        const tFv = Date.now();
        const res = await executeCanonicalResearchOn6YrArchiveAsync(item.contract, {
          totalFamilyTrials: Math.max(1, tfFreshScreened),
          fastPreliminaryOnly: false,
          mcPaths,
          bootstrapIterations,
          preloadedCompactMtf,
          preloadedSplit: split,
        });
        const fvMs = Date.now() - tFv;
        stage3FullValMs += fvMs;
        totalFullValidated++;
        fullResults.push({
          item,
          result: res,
          oosPnls: res.tradesOos.map((t) => t.netPnlUsd),
          blockReturns8: buildChronologicalBlockReturns(res.tradesOos, oosWindowStartMs, oosWindowEndMs, 8),
          fullValMs: fvMs,
        });
        await yieldEventLoop();
      }

      // Pass 2 cross-trial DSR, BH-FDR (including ALL Stage-1 rejects as p=1.0!), and CSCV PBO
      const trialCount = Math.max(1, tfFreshScreened);
      const trialSharpes = fullResults.filter((fr) => fr.result.validation.oosMetrics.totalTrades >= 2).map((fr) => fr.result.validation.oosMetrics.sharpePerTrade);
      const batchCscvPbo = fullResults.length >= 2 ? computeCscvPbo(fullResults.map((fr) => fr.blockReturns8), 8) : null;
      const allPValues = [
        ...fullResults.map((fr) => fr.result.validation.oosMetrics.pValueOneSided),
        ...new Array<number>(Math.max(0, trialCount - fullResults.length)).fill(1.0),
      ];
      const bhResults = computeBenjaminiHochbergFdr(allPValues);

      const tfFullCandidates: Array<Record<string, unknown>> = [];
      for (let idx = 0; idx < fullResults.length; idx++) {
        const fr = fullResults[idx];
        const oosM = fr.result.validation.oosMetrics;
        const dsr = computeDeflatedSharpeRatio(fr.oosPnls, {
          numTrials: trialCount,
          trialSharpeRatios: trialSharpes,
          effectiveTrials: trialCount,
        });
        const pbo = batchCscvPbo ?? fr.result.validation.pbo;
        const bh = bhResults[idx];
        const wf = fr.result.validation.walkForward;
        const boot = fr.result.validation.bootstrap95Ci;
        const mc = fr.result.validation.monteCarlo;

        const failReasons: string[] = [];
        if (oosM.totalTrades < STRICT_GOVERNANCE_THRESHOLDS.minOosTrades) failReasons.push(`OOS_TRADES_BELOW_MIN (${oosM.totalTrades} < 30)`);
        if (oosM.netProfitUsd <= 0) failReasons.push(`OOS_NET_PROFIT_NOT_POSITIVE ($${oosM.netProfitUsd})`);
        if (oosM.profitFactor < STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor) failReasons.push(`OOS_PF_BELOW_MIN (${oosM.profitFactor} < 1.05)`);
        if (!wf.passed) failReasons.push(`WALK_FORWARD_FAILED (${wf.positiveFolds}/${wf.totalFolds})`);
        if (!boot.passed) failReasons.push(`BLOCK_BOOTSTRAP_CI_CROSSES_ZERO ([${boot.ciLow}, ${boot.ciHigh}])`);
        if (!dsr.passed) failReasons.push(`DSR_BELOW_THRESHOLD (${dsr.value ?? 'N/A'} < 0.95, trials=${trialCount})`);
        if (!pbo.passed) failReasons.push(`PBO_NOT_CLEARED (${pbo.value ?? pbo.method})`);
        if (!bh.passed) failReasons.push(`BH_FDR_NOT_CLEARED (q=${bh.adjustedQ} > 0.05)`);
        if (!mc.passed) failReasons.push(`MC_95_DD_EXCEEDS_6PCT (${mc.dd95Pct ?? 'N/A'}% > 6%)`);

        const passedAll = failReasons.length === 0;
        const status = passedAll ? 'STRICT_PASSED' : 'VALIDATION_FAILED';
        if (passedAll) totalStrictPassed++;

        const candidateSummary = {
          timeframe: tf,
          family: fr.item.contract.family,
          strategyCode: fr.item.contract.strategyCode,
          configHash: fr.item.configHash,
          status,
          isRankScore: fr.item.isRankScore,
          isTrades: fr.item.isMetrics.totalTrades,
          isProfitFactor: fr.item.isMetrics.profitFactor,
          oosTrades: oosM.totalTrades,
          oosProfitFactor: oosM.profitFactor,
          oosNetProfitUsd: oosM.netProfitUsd,
          oosMaxDrawdownPct: oosM.maxDrawdownPct,
          walkForward: `${wf.positiveFolds}/${wf.totalFolds}`,
          bootstrapCiLow: boot.ciLow,
          dsr: dsr.value,
          pbo: pbo.value,
          bhFdrQ: bh.adjustedQ,
          mcDd95Pct: mc.dd95Pct,
          effectiveTrials: trialCount,
          screenMs: fr.item.screenMs,
          fullValMs: fr.fullValMs,
          passedGates: 9 - failReasons.length,
          totalGates: 9,
          failureReasons: failReasons,
        };
        tfFullCandidates.push(candidateSummary);
        topCandidatesOverall.push(candidateSummary);
        if (passedAll) strictWinners.push(candidateSummary);

        if (persistToQueue) {
          const nowIso = new Date().toISOString();
          const hypId = `HQ-${sha256(`${fr.item.configHash}|${archiveSha256}`).slice(0, 14).toUpperCase()}`;
          db.prepare(
            `INSERT INTO research_hypotheses_queue (
              hypothesis_id, cycle_id, family, strategy_code, timeframe, config_hash, archive_sha256,
              status, assigned_unit, is_profit_factor, is_trades, oos_profit_factor, oos_trades, oos_net_profit,
              dsr_value, pbo_value, bootstrap_ci_low, mc_dd95_pct, walk_forward_positive, walk_forward_total,
              rejection_reason, screen_ms, full_val_ms, contract_json, result_summary_json,
              methodology_version, code_version, effective_params_json, dsr_method, pbo_method, bh_fdr_q,
              block_bootstrap_ci_low, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EMP-005', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2.1.0', ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(config_hash) DO UPDATE SET
              status = excluded.status, oos_profit_factor = excluded.oos_profit_factor,
              oos_trades = excluded.oos_trades, oos_net_profit = excluded.oos_net_profit,
              dsr_value = excluded.dsr_value, pbo_value = excluded.pbo_value,
              bootstrap_ci_low = excluded.bootstrap_ci_low, mc_dd95_pct = excluded.mc_dd95_pct,
              bh_fdr_q = excluded.bh_fdr_q, rejection_reason = excluded.rejection_reason,
              result_summary_json = excluded.result_summary_json, updated_at = excluded.updated_at`
          ).run(
            hypId, funnelId, fr.item.contract.family, fr.item.contract.strategyCode, tf, fr.item.configHash, archiveSha256,
            status, fr.item.isMetrics.profitFactor, fr.item.isMetrics.totalTrades, oosM.profitFactor, oosM.totalTrades, oosM.netProfitUsd,
            dsr.value, pbo.value, boot.ciLow, mc.dd95Pct, wf.positiveFolds, wf.totalFolds,
            failReasons[0] ?? null, fr.item.screenMs, fr.fullValMs,
            JSON.stringify(fr.item.contract), JSON.stringify(candidateSummary),
            CANONICAL_RESEARCH_CODE_VERSION, JSON.stringify(fr.result.effectiveParameters),
            dsr.method, pbo.method, bh.adjustedQ, boot.ciLow, nowIso, nowIso
          );
        }
      }

      perTimeframeReports.push({
        timeframe: tf,
        generated: tfGenerated,
        duplicatesSkipped: tfDupSkipped,
        cacheHits: tfCacheHits,
        freshScreened: tfFreshScreened,
        screenRejected: tfScreenRejected,
        passedScreen: screenPassed.length,
        shortlisted: shortlist.length,
        fullValidated: fullResults.length,
        strictPassed: tfFullCandidates.filter((c) => c.status === 'STRICT_PASSED').length,
        rejectionBreakdown: tfRejectionReasons,
        candidates: tfFullCandidates,
      });
    }

    // Record honest engine telemetry for engines actually executed in this funnel
    const summaryText = `Funnel ${funnelId}: gen=${totalGenerated}, fresh=${totalFreshScreened}, shortlist=${totalShortlisted}, fullVal=${totalFullValidated}, strictPass=${totalStrictPassed}`;
    recordMgr2EngineRun('STR-06', summaryText);
    recordMgr2EngineRun('STR-10', `Multi-TF funnel (${timeframes.join(',')}) executed causally`);
    recordMgr2EngineRun('STR-13', `Executed ${totalFreshScreened} IS screens + ${totalFullValidated} full Bid/Ask backtests`);
    recordMgr2EngineRun('STR-14', `Ranked ${totalShortlisted} shortlisted candidates (PF/DD/Trades/Net)`);
    recordMgr2EngineRun('STR-15', `Strict 9-gate validation: ${totalStrictPassed}/${totalFullValidated} passed`);
    recordMgr2EngineRun('STR-18', `Persisted fresh hypotheses to research_hypotheses_queue`);
    recordMgr2EngineRun('STR-21', `Full Bid/Ask + commission + slippage + swap enforced`);
    recordMgr2EngineRun('STR-23', `Block-Bootstrap(${bootstrapIterations}), MC(${mcPaths}), DSR, CSCV-PBO, BH-FDR executed`);

    topCandidatesOverall.sort((a, b) => Number(b.passedGates) - Number(a.passedGates) || Number(b.oosProfitFactor) - Number(a.oosProfitFactor));

    const totalWallMs = Date.now() - funnelStartMs;
    const output = {
      funnelId,
      codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
      timeframes,
      totals: {
        generated: totalGenerated,
        duplicatesSkipped: totalDuplicatesSkipped,
        cacheHits: totalCacheHits,
        freshScreened: totalFreshScreened,
        screenRejected: totalScreenRejected,
        shortlisted: totalShortlisted,
        fullValidated: totalFullValidated,
        strictPassed: totalStrictPassed,
      },
      timingsSeparatedMs: {
        stage1FastScreenFreshMs: stage1FreshMs,
        stage2ShortlistRankMs: stage2ShortlistMs,
        stage3FullValidationMs: stage3FullValMs,
        cacheLookupMs,
        totalWallMs,
      },
      peakRssMb: getProcessMemoryMb().rssMb,
      anyStrategyPassedAllGates: strictWinners.length > 0,
      strictWinners,
      top10Candidates: topCandidatesOverall.slice(0, 10),
      perTimeframeReports,
      governanceThresholdsUnchanged: STRICT_GOVERNANCE_THRESHOLDS,
    };

    if (persistToQueue) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO research_cycles (
          cycle_id, trigger_source, status, timeframe, data_source, archive_sha256,
          batch_size, hypotheses_generated, unique_hypotheses_tested, duplicate_hypotheses_rejected,
          experiments_run, cache_hits, preliminary_rejected, full_validations_run, strict_gates_passed,
          slowest_stage, stage_timings_json, summary_json, peak_rss_mb, started_at, completed_at
        ) VALUES (?, 'THREE_STAGE_DISCOVERY_FUNNEL', 'COMPLETED', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        funnelId,
        timeframes.join(','),
        DUKASCOPY_SOURCE_ID,
        batchSize,
        totalGenerated,
        totalFreshScreened,
        totalDuplicatesSkipped,
        totalFreshScreened + totalFullValidated,
        totalCacheHits,
        totalScreenRejected,
        totalFullValidated,
        totalStrictPassed,
        stage1FreshMs >= stage3FullValMs ? 'STAGE1_FAST_SCREENING' : 'STAGE3_FULL_VALIDATION',
        JSON.stringify(output.timingsSeparatedMs),
        JSON.stringify(output),
        output.peakRssMb,
        new Date(funnelStartMs).toISOString(),
        nowIso
      );
      appendAuditLog('MGR-002', 'DIRECTOR', 'THREE_STAGE_DISCOVERY_FUNNEL_COMPLETED', 'research_cycles', funnelId, output.totals);
    }

    return output;
  } finally {
    if (activeResearchCycleId === funnelId) {
      activeResearchCycleId = null;
      activeResearchCycleTimeframe = null;
      activeResearchCycleStartedAt = null;
    }
  }
}

export function startAutonomousResearchScheduler(tickIntervalMs = DEFAULT_SCHEDULER_TICK_MS): void {
  ensureStrategicOrchestratorTables();
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
  if (!isAutonomousResearchSchedulerEnabled()) return;
  const runtimeProfile = getRuntimeComputeProfile();
  if (runtimeProfile.isMemoryConstrained512 && process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER !== 'true') {
    lastSchedulerError = 'OFFLOADED_TO_GITHUB_ACTIONS_512MB_GUARD';
    console.log(
      '[StrategicOrchestrator] Memory-constrained runtime (<=512MB): in-process heavy research scheduler paused and offloaded to GitHub Actions (.github/workflows/external-research-compute.yml).'
    );
    return;
  }
  if (researchSchedulerTimer) return;
  researchSchedulerTimer = setInterval(() => {
    void runResearchSchedulerTick();
  }, tickIntervalMs);
  if (typeof researchSchedulerTimer.unref === 'function') {
    researchSchedulerTimer.unref();
  }
}

export function stopAutonomousResearchScheduler(): void {
  if (researchSchedulerTimer) {
    clearInterval(researchSchedulerTimer);
    researchSchedulerTimer = null;
  }
}

export function getResearchSchedulerStatus() {
  ensureStrategicOrchestratorTables();
  const queueByStatus = db
    .prepare(`SELECT status, COUNT(*) AS cnt FROM research_job_queue GROUP BY status`)
    .all() as Array<{ status: string; cnt: number }>;
  const recentJobs = db
    .prepare(`SELECT * FROM research_job_queue ORDER BY created_at DESC LIMIT 20`)
    .all() as ResearchJobRow[];
  const runtimeProfile = getRuntimeComputeProfile();
  const offloadedToExternalRunner =
    runtimeProfile.isMemoryConstrained512 && process.env.ALLOW_LOCAL_512MB_RESEARCH_SCHEDULER !== 'true';
  return {
    enabled: isAutonomousResearchSchedulerEnabled(),
    timerActive: researchSchedulerTimer !== null,
    inFlight: researchSchedulerInFlight,
    offloadedToGitHubActions: offloadedToExternalRunner,
    externalWorkflowFile: '.github/workflows/external-research-compute.yml',
    tickIntervalMs: DEFAULT_SCHEDULER_TICK_MS,
    autoEnqueueIntervalMs: DEFAULT_AUTO_ENQUEUE_INTERVAL_MS,
    nextRoundRobinTimeframe: RESEARCH_ROUND_ROBIN_TFS[roundRobinTfIndex % RESEARCH_ROUND_ROBIN_TFS.length],
    lastTickAt: lastSchedulerTickAt,
    lastError: lastSchedulerError,
    activeResearchCycle: getActiveResearchCycleStatus(),
    queueCounts: Object.fromEntries(queueByStatus.map((r) => [r.status, r.cnt])),
    recentJobs,
  };
}

// ── 9. All 19 Real Throughput Metrics & Separated Employee Statuses ──────────

export type SeparatedResearchStatus =
  | 'LIVE_TELEMETRY_ACTIVE'
  | 'RESEARCH_IDLE'
  | 'RESEARCH_RUNNING'
  | 'RESEARCH_BLOCKED'
  | 'EXTERNAL_PENDING'
  | 'RESEARCH_COMPLETED'
  | 'VALIDATION_FAILED';

function percentile(values: number[], pct: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export function getResearchThroughputDashboardMetrics() {
  ensureStrategicOrchestratorTables();
  const cycleAgg = db
    .prepare(
      `SELECT COUNT(*) AS total_cycles,
              SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_cycles,
              SUM(CASE WHEN status != 'COMPLETED' AND status != 'IN_PROGRESS' THEN 1 ELSE 0 END) AS failed_cycles,
              COALESCE(SUM(hypotheses_generated), 0) AS total_generated,
              COALESCE(SUM(duplicate_hypotheses_rejected), 0) AS total_dup_rejected,
              COALESCE(SUM(experiments_run), 0) AS total_experiments,
              COALESCE(SUM(cache_hits), 0) AS total_cache_hits,
              COALESCE(SUM(preliminary_rejected), 0) AS total_screen_rejected,
              COALESCE(SUM(full_validations_run), 0) AS total_full_validated,
              COALESCE(SUM(strict_gates_passed), 0) AS total_strict_passed,
              MAX(peak_rss_mb) AS max_peak_rss_mb
       FROM research_cycles`
    )
    .get() as Record<string, number | null>;

  const metricRows = db
    .prepare(`SELECT duration_ms, experiments_count, median_time_to_screen_ms FROM research_throughput_metrics ORDER BY created_at DESC LIMIT 200`)
    .all() as Array<{ duration_ms: number; experiments_count: number; median_time_to_screen_ms: number | null }>;

  const durationsMs = metricRows.map((r) => Number(r.duration_ms)).filter((n) => Number.isFinite(n) && n >= 0);
  const totalDurationHours = durationsMs.reduce((a, b) => a + b, 0) / 3_600_000;
  const totalGenerated = Number(cycleAgg.total_generated ?? 0);
  const totalDupRejected = Number(cycleAgg.total_dup_rejected ?? 0);
  const totalExperiments = Number(cycleAgg.total_experiments ?? 0);
  const totalCacheHits = Number(cycleAgg.total_cache_hits ?? 0);
  const totalScreenRejected = Number(cycleAgg.total_screen_rejected ?? 0);
  const totalFullValidated = Number(cycleAgg.total_full_validated ?? 0);
  const totalStrictPassed = Number(cycleAgg.total_strict_passed ?? 0);

  const uniqueHypotheses = (
    db.prepare(`SELECT COUNT(DISTINCT config_hash) AS c FROM research_hypotheses_queue`).get() as { c: number }
  ).c;
  const failedBacktests = (
    db.prepare(`SELECT COUNT(*) AS c FROM research_hypotheses_queue WHERE status = 'VALIDATION_FAILED'`).get() as { c: number }
  ).c;
  const totalCompletedBacktests = (
    db.prepare(`SELECT COUNT(*) AS c FROM backtests`).get() as { c: number }
  ).c;
  const approvedStrategies = (
    db.prepare(`SELECT COUNT(*) AS c FROM strategies WHERE status = 'APPROVED'`).get() as { c: number }
  ).c;

  const jobAgg = db
    .prepare(
      `SELECT SUM(CASE WHEN status IN ('QUEUED', 'RETRY_WAIT', 'RUNNING') THEN 1 ELSE 0 END) AS queue_depth,
              SUM(CASE WHEN status = 'RUNNING' AND lease_expires_at <= ? THEN 1 ELSE 0 END) AS stuck_jobs,
              COALESCE(SUM(CASE WHEN attempts > 1 THEN attempts - 1 ELSE 0 END), 0) AS retry_count,
              SUM(CASE WHEN status = 'DEAD_LETTER' THEN 1 ELSE 0 END) AS dead_letter_count
       FROM research_job_queue`
    )
    .get(new Date().toISOString()) as Record<string, number | null>;

  let externalDispatched = 0;
  let externalBlocked = 0;
  try {
    const cpAgg = db
      .prepare(
        `SELECT SUM(CASE WHEN status = 'DISPATCHED_EXTERNAL' THEN 1 ELSE 0 END) AS dispatched,
                SUM(CASE WHEN status = 'BLOCKED' THEN 1 ELSE 0 END) AS blocked
         FROM strategy_research_stage_checkpoints`
      )
      .get() as { dispatched: number | null; blocked: number | null };
    externalDispatched = Number(cpAgg.dispatched ?? 0);
    externalBlocked = Number(cpAgg.blocked ?? 0);
  } catch {
    // checkpoint table optional in minimal test fixture
  }

  const totalScreenMs = metricRows
    .map((r) => r.median_time_to_screen_ms)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const screenPerSec =
    totalScreenMs.length > 0
      ? Number((1000 / (totalScreenMs.reduce((a, b) => a + b, 0) / totalScreenMs.length)).toFixed(2))
      : null;

  const totalCacheChecks = totalExperiments + totalCacheHits;
  const avgRuntimeMs =
    durationsMs.length > 0 ? Number((durationsMs.reduce((a, b) => a + b, 0) / durationsMs.length).toFixed(2)) : null;

  return {
    hypothesesGenerated: totalGenerated,
    uniqueHypotheses,
    duplicateHypothesesRejected: totalDupRejected,
    fastScreeningPerSec: screenPerSec,
    candidatesPerHour: totalDurationHours > 0 ? Number((totalGenerated / totalDurationHours).toFixed(2)) : null,
    completedBacktests: totalCompletedBacktests,
    failedOrRejectedBacktests: failedBacktests,
    statisticalPassRatePct:
      totalFullValidated > 0 ? Number(((totalStrictPassed / totalFullValidated) * 100).toFixed(2)) : 0,
    avgRuntimeMs,
    p50RuntimeMs: percentile(durationsMs, 50),
    p95RuntimeMs: percentile(durationsMs, 95),
    peakRamMb: cycleAgg.max_peak_rss_mb !== null ? Number(cycleAgg.max_peak_rss_mb) : getProcessMemoryMb().rssMb,
    workerUtilization: {
      activeCycleInFlight: activeResearchCycleId !== null,
      schedulerInFlight: researchSchedulerInFlight,
      cpuCount: getRuntimeComputeProfile().cpuCount,
      recommendedWorkers: getRuntimeComputeProfile().isMemoryConstrained512 || getRuntimeComputeProfile().cpuCount <= 2 ? 1 : getRuntimeComputeProfile().recommendedResearchWorkerThreads,
    },
    cacheHitRatioPct: totalCacheChecks > 0 ? Number(((totalCacheHits / totalCacheChecks) * 100).toFixed(2)) : 0,
    queueDepth: Number(jobAgg.queue_depth ?? 0),
    stuckJobs: Number(jobAgg.stuck_jobs ?? 0),
    retryCount: Number(jobAgg.retry_count ?? 0),
    deadLetterCount: Number(jobAgg.dead_letter_count ?? 0),
    externalDispatchSuccessRatePct:
      externalDispatched + externalBlocked > 0
        ? Number(((externalDispatched / (externalDispatched + externalBlocked)) * 100).toFixed(2))
        : 0,
    conversionRateToPassedPct:
      totalGenerated > 0 ? Number(((totalStrictPassed / totalGenerated) * 100).toFixed(2)) : 0,
    approvedStrategiesCount: approvedStrategies,
    totalFamiliesAvailable: Object.keys(CANONICAL_FAMILY_PARAM_SCHEMAS).length,
    totalScreenRejected,
    totalFullValidated,
    totalStrictPassed,
    totalCycles: Number(cycleAgg.total_cycles ?? 0),
    completedCycles: Number(cycleAgg.completed_cycles ?? 0),
    failedCycles: Number(cycleAgg.failed_cycles ?? 0),
    familyFeedback: getFamilyResearchFeedbackStats(),
  };
}

function resolveEmployeeResearchStatus(agentId: string): SeparatedResearchStatus {
  if (activeResearchCycleId !== null && ['MGR-002', 'EMP-005', 'EMP-006', 'EMP-007', 'EMP-010'].includes(agentId)) {
    return 'RESEARCH_RUNNING';
  }
  const lastTask = db
    .prepare(`SELECT status FROM tasks WHERE assigned_agent_id = ? AND id LIKE 'TSK-RES-%' ORDER BY updated_at DESC LIMIT 1`)
    .get(agentId) as { status?: string } | undefined;
  if (!lastTask) return 'RESEARCH_IDLE';
  if (lastTask.status === 'IN_PROGRESS') return 'RESEARCH_RUNNING';
  if (lastTask.status === 'FAILED') return 'VALIDATION_FAILED';
  if (lastTask.status === 'COMPLETED') return 'RESEARCH_COMPLETED';
  return 'RESEARCH_IDLE';
}

// ── 10. Read-Only Orchestrator Overview ──────────────────────────────────────

export function getStrategicOrchestratorOverview() {
  ensureStrategicOrchestratorTables();
  const cycles = db.prepare(`SELECT * FROM research_cycles ORDER BY started_at DESC LIMIT 20`).all();
  const metrics = db.prepare(`SELECT * FROM research_throughput_metrics ORDER BY created_at DESC LIMIT 20`).all();
  const submissions = db.prepare(`SELECT * FROM ceo_strategy_submissions ORDER BY submitted_at DESC LIMIT 30`).all();
  const tasks = db.prepare(`SELECT * FROM tasks WHERE id LIKE 'TSK-RES-%' ORDER BY created_at DESC LIMIT 30`).all();
  const queueStats = db
    .prepare(`SELECT status, COUNT(*) AS cnt FROM research_hypotheses_queue GROUP BY status`)
    .all() as Array<{ status: string; cnt: number }>;
  const archivedCount = (db.prepare(`SELECT COUNT(*) AS c FROM research_hypotheses_archive`).get() as { c: number }).c;
  const consumptionsCount = (db.prepare(`SELECT COUNT(*) AS c FROM research_handoff_consumptions`).get() as { c: number }).c;

  let hasExternalBlocked = false;
  try {
    const row = db
      .prepare(`SELECT COUNT(*) AS c FROM strategy_research_stage_checkpoints WHERE status = 'BLOCKED' AND reason LIKE '%EXTERNAL_DISPATCH_BLOCKED%'`)
      .get() as { c: number };
    hasExternalBlocked = row.c > 0;
  } catch {
    // optional
  }

  const latestMetric = metrics[0] as Record<string, unknown> | undefined;
  const throughputDashboard = getResearchThroughputDashboardMetrics();
  return {
    codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
    methodologyVersion: '2.1.0',
    totalCanonicalFamilies: Object.keys(CANONICAL_FAMILY_PARAM_SCHEMAS).length,
    strictGovernanceThresholds: STRICT_GOVERNANCE_THRESHOLDS,
    archiveInventory: getDukascopyArchiveInventorySummary(),
    cacheTelemetry: getDukascopyCacheTelemetry(),
    unifiedCacheTelemetry: getUnifiedHistoricalCacheTelemetry(),
    activeResearchCycle: getActiveResearchCycleStatus(),
    scheduler: getResearchSchedulerStatus(),
    throughputDashboard,
    departmentHealth: auditMgr002DepartmentHealth({ recoverStaleTasks: false }),
    offlineEvidence: reconcileOfflineEvidenceInventory(),
    employeeCapabilities: {
      'MGR-002': {
        role: 'STRATEGIC_RESEARCH_ORCHESTRATOR',
        status: 'ACTIVE',
        liveTelemetryStatus: 'LIVE_TELEMETRY_ACTIVE' as SeparatedResearchStatus,
        researchStatus: hasExternalBlocked && activeResearchCycleId === null ? 'RESEARCH_BLOCKED' : resolveEmployeeResearchStatus('MGR-002'),
        autoApproveAuthority: false,
      },
      'EMP-005': {
        role: 'QUANT_RESEARCH_TS_CORE',
        status: 'ACTIVE',
        liveTelemetryStatus: 'LIVE_TELEMETRY_ACTIVE' as SeparatedResearchStatus,
        researchStatus: resolveEmployeeResearchStatus('EMP-005'),
        pythonWorker: process.env.EMP005_PY_WORKER_URL ? 'CONFIGURED' : 'BLOCKED_ENV_UNSET',
        authority: 'NO_LIVE_TRADING_RESEARCH_ONLY',
      },
      'EMP-006': {
        role: 'LIQUIDITY_LAB_TS_CORE',
        status: 'ACTIVE',
        liveTelemetryStatus: 'LIVE_TELEMETRY_ACTIVE' as SeparatedResearchStatus,
        researchStatus: resolveEmployeeResearchStatus('EMP-006'),
        pythonWorker: process.env.EMP006_PY_WORKER_URL ? 'CONFIGURED' : 'BLOCKED_ENV_UNSET',
      },
      'EMP-007': {
        role: 'EXECUTION_COST_RESEARCH_TS_CORE',
        status: 'ACTIVE',
        liveTelemetryStatus: 'LIVE_TELEMETRY_ACTIVE' as SeparatedResearchStatus,
        researchStatus: resolveEmployeeResearchStatus('EMP-007'),
        interMindBusDispatch: true,
      },
      'EMP-008': {
        role: 'HISTORICAL_NEWS_CONSENSUS',
        status: 'BLOCKED_UNAVAILABLE_FREE_SOURCES',
        liveTelemetryStatus: 'RESEARCH_BLOCKED' as SeparatedResearchStatus,
        researchStatus: 'RESEARCH_BLOCKED' as SeparatedResearchStatus,
      },
      'EMP-010': {
        role: 'SESSION_SPREAD_CONTEXT',
        status: 'ACTIVE',
        liveTelemetryStatus: 'LIVE_TELEMETRY_ACTIVE' as SeparatedResearchStatus,
        researchStatus: resolveEmployeeResearchStatus('EMP-010'),
        historicalModeNoLiveLeakage: true,
      },
      'EMP-012': {
        role: 'RESERVED_UNIT',
        status: 'IDLE',
        liveTelemetryStatus: 'RESEARCH_IDLE' as SeparatedResearchStatus,
        researchStatus: 'RESEARCH_IDLE' as SeparatedResearchStatus,
      },
      'EMP-015': {
        role: 'RESERVED_EXTERNAL_GATEWAY',
        status: 'IDLE',
        liveTelemetryStatus: 'RESEARCH_IDLE' as SeparatedResearchStatus,
        researchStatus: 'RESEARCH_IDLE' as SeparatedResearchStatus,
      },
    },
    queueStats: Object.fromEntries(queueStats.map((r) => [r.status, r.cnt])),
    archivedHypothesesCount: archivedCount,
    handoffsConsumedTotal: consumptionsCount,
    recentCycles: cycles,
    recentThroughputMetrics: metrics,
    latestBottleneck: latestMetric?.slowest_stage ?? null,
    recentTasks: tasks,
    ceoSubmissions: submissions,
  };
}
