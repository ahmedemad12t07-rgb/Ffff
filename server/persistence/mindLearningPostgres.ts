import crypto from 'crypto';
import type { Pool } from 'pg';
import { db } from '../db.ts';

export const ALLOWED_LEARNING_MINDS = [
  'CEO-001',
  'MGR-001',
  'MGR-002',
  'EMP-005',
  'EMP-006',
  'EMP-007',
] as const;

export type LearningMindId = (typeof ALLOWED_LEARNING_MINDS)[number];

export type MindWeightVersionStatus =
  | 'SHADOW'
  | 'STRESS_PASSED'
  | 'ACTIVE'
  | 'ARCHIVED'
  | 'ROLLED_BACK'
  | 'REJECTED';

export type MindRewardSourceType =
  | 'CLOSED_TRADE'
  | 'COUNTERFACTUAL_WAIT'
  | 'BACKTEST_CHECK';

export type MindEvaluationMode = 'SHADOW' | 'ACTIVE';

export interface WeightBoundSpec {
  min: number;
  max: number;
  stepLimit: number;
}

export interface MindRewardEvaluationRecord {
  id: string;
  mindId: LearningMindId;
  sourceType: MindRewardSourceType;
  sourceRefId: string;
  weightVersionId: string | null;
  evaluationMode: MindEvaluationMode;
  rewardPoints: number;
  penaltyPoints: number;
  netScore: number;
  outcomePnl: number | null;
  regimeLabel: string | null;
  metrics: Record<string, unknown>;
  reason: string;
  createdAt: string;
}

export interface MindStressSimulationRecord {
  id: string;
  mindId: LearningMindId;
  candidateVersionId: string;
  scenarioCode: string;
  scenarioLabel: string;
  passed: boolean;
  worstDrawdownPct: number;
  worstLossUsd: number;
  riskCapBreached: boolean;
  costMultiplier: number;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MindWeightVersionRecord {
  id: string;
  mindId: LearningMindId;
  versionNumber: number;
  parentVersionId: string | null;
  status: MindWeightVersionStatus;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
  rewardScoreAtSave: number;
  lastStressSimId: string | null;
  mgr003Cleared: boolean;
  mgr004Cleared: boolean;
  sha256Hash: string;
  changeReason: string;
  promotedBy: string | null;
  createdAt: string;
  promotedAt: string | null;
}

export interface MindShadowComparisonRecord {
  id: string;
  mindId: LearningMindId;
  cycleOrTradeId: string;
  activeVersionId: string;
  shadowVersionId: string;
  activeDecision: string;
  shadowDecision: string;
  diverged: boolean;
  activeConfidence: number | null;
  shadowConfidence: number | null;
  simulatedPnlDelta: number | null;
  details: Record<string, unknown>;
  createdAt: string;
}

type PostgresPoolProvider = () => Promise<Pool | null>;
let postgresPoolProvider: PostgresPoolProvider | null = null;
let sqliteSchemaInitialized = false;

export function registerMindLearningPostgresPoolProvider(provider: PostgresPoolProvider): void {
  postgresPoolProvider = provider;
}

export function isAllowedLearningMind(mindId: string): mindId is LearningMindId {
  return (ALLOWED_LEARNING_MINDS as readonly string[]).includes(mindId);
}

export function assertLearningMindId(mindId: string): LearningMindId {
  if (!isAllowedLearningMind(mindId)) {
    throw new Error(
      `MIND_LEARNING_FORBIDDEN: الوحدة (${mindId}) غير مخولة بالتعلم الذاتي. المسموح فقط: ${ALLOWED_LEARNING_MINDS.join(', ')}.`
    );
  }
  return mindId;
}

export function generateLearningRecordId(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export async function ensureMindLearningPostgresSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pg_mind_reward_evaluations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      source_type TEXT NOT NULL CHECK (source_type IN ('CLOSED_TRADE','COUNTERFACTUAL_WAIT','BACKTEST_CHECK')),
      source_ref_id TEXT NOT NULL,
      weight_version_id TEXT,
      evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW' CHECK (evaluation_mode IN ('SHADOW','ACTIVE')),
      reward_points DOUBLE PRECISION NOT NULL,
      penalty_points DOUBLE PRECISION NOT NULL,
      net_score DOUBLE PRECISION NOT NULL,
      outcome_pnl DOUBLE PRECISION,
      regime_label TEXT,
      metrics_json JSONB NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_eval_mind_ts
      ON pg_mind_reward_evaluations(mind_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_stress_simulations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      scenario_code TEXT NOT NULL,
      scenario_label TEXT NOT NULL,
      passed BOOLEAN NOT NULL,
      worst_drawdown_pct DOUBLE PRECISION NOT NULL,
      worst_loss_usd DOUBLE PRECISION NOT NULL,
      risk_cap_breached BOOLEAN NOT NULL,
      cost_multiplier DOUBLE PRECISION NOT NULL DEFAULT 3.0,
      details_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_stress_cand
      ON pg_mind_stress_simulations(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_weight_versions (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      version_number INTEGER NOT NULL,
      parent_version_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED')),
      weights_json JSONB NOT NULL,
      bounds_json JSONB NOT NULL,
      reward_score_at_save DOUBLE PRECISION NOT NULL DEFAULT 0,
      last_stress_sim_id TEXT REFERENCES pg_mind_stress_simulations(id),
      mgr003_cleared BOOLEAN NOT NULL DEFAULT FALSE,
      mgr004_cleared BOOLEAN NOT NULL DEFAULT FALSE,
      sha256_hash TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      promoted_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      promoted_at TIMESTAMPTZ,
      UNIQUE(mind_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_mind_active_unique
      ON pg_mind_weight_versions(mind_id)
      WHERE status = 'ACTIVE';
    CREATE INDEX IF NOT EXISTS idx_pg_mind_weights_mind_ver
      ON pg_mind_weight_versions(mind_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_shadow_comparisons (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      cycle_or_trade_id TEXT NOT NULL,
      active_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      shadow_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      active_decision TEXT NOT NULL,
      shadow_decision TEXT NOT NULL,
      diverged BOOLEAN NOT NULL,
      active_confidence DOUBLE PRECISION,
      shadow_confidence DOUBLE PRECISION,
      simulated_pnl_delta DOUBLE PRECISION,
      details_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_shadow_cmp_mind_ts
      ON pg_mind_shadow_comparisons(mind_id, created_at DESC);
  `);
}

export function ensureMindLearningSqliteSchema(): void {
  if (sqliteSchemaInitialized) {
    // Verify table exists in case DB was reset in tests
    const row = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pg_mind_weight_versions'`)
      .get() as { name?: string } | undefined;
    if (row?.name) return;
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS pg_mind_reward_evaluations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      source_type TEXT NOT NULL CHECK (source_type IN ('CLOSED_TRADE','COUNTERFACTUAL_WAIT','BACKTEST_CHECK')),
      source_ref_id TEXT NOT NULL,
      weight_version_id TEXT,
      evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW' CHECK (evaluation_mode IN ('SHADOW','ACTIVE')),
      reward_points REAL NOT NULL,
      penalty_points REAL NOT NULL,
      net_score REAL NOT NULL,
      outcome_pnl REAL,
      regime_label TEXT,
      metrics_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_eval_mind_ts
      ON pg_mind_reward_evaluations(mind_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_stress_simulations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      scenario_code TEXT NOT NULL,
      scenario_label TEXT NOT NULL,
      passed INTEGER NOT NULL,
      worst_drawdown_pct REAL NOT NULL,
      worst_loss_usd REAL NOT NULL,
      risk_cap_breached INTEGER NOT NULL,
      cost_multiplier REAL NOT NULL DEFAULT 3.0,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_stress_cand
      ON pg_mind_stress_simulations(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_weight_versions (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      version_number INTEGER NOT NULL,
      parent_version_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED')),
      weights_json TEXT NOT NULL,
      bounds_json TEXT NOT NULL,
      reward_score_at_save REAL NOT NULL DEFAULT 0,
      last_stress_sim_id TEXT REFERENCES pg_mind_stress_simulations(id),
      mgr003_cleared INTEGER NOT NULL DEFAULT 0,
      mgr004_cleared INTEGER NOT NULL DEFAULT 0,
      sha256_hash TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      promoted_by TEXT,
      created_at TEXT NOT NULL,
      promoted_at TEXT,
      UNIQUE(mind_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_mind_active_unique
      ON pg_mind_weight_versions(mind_id)
      WHERE status = 'ACTIVE';
    CREATE INDEX IF NOT EXISTS idx_pg_mind_weights_mind_ver
      ON pg_mind_weight_versions(mind_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_shadow_comparisons (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      cycle_or_trade_id TEXT NOT NULL,
      active_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      shadow_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      active_decision TEXT NOT NULL,
      shadow_decision TEXT NOT NULL,
      diverged INTEGER NOT NULL,
      active_confidence REAL,
      shadow_confidence REAL,
      simulated_pnl_delta REAL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_shadow_cmp_mind_ts
      ON pg_mind_shadow_comparisons(mind_id, created_at DESC);
  `);

  sqliteSchemaInitialized = true;
}

function mirrorToPostgresNonBlocking(task: (pool: Pool) => Promise<void>): void {
  if (!postgresPoolProvider) return;
  void postgresPoolProvider()
    .then((pool) => {
      if (!pool) return;
      return task(pool);
    })
    .catch(() => {
      // Non-blocking mirror: SQLite remains the synchronous operational journal
    });
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'object') return raw as T;
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapRewardRow(row: any): MindRewardEvaluationRecord {
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    sourceType: String(row.source_type) as MindRewardSourceType,
    sourceRefId: String(row.source_ref_id),
    weightVersionId: row.weight_version_id ? String(row.weight_version_id) : null,
    evaluationMode: String(row.evaluation_mode || 'SHADOW') as MindEvaluationMode,
    rewardPoints: Number(row.reward_points),
    penaltyPoints: Number(row.penalty_points),
    netScore: Number(row.net_score),
    outcomePnl: row.outcome_pnl !== null && row.outcome_pnl !== undefined ? Number(row.outcome_pnl) : null,
    regimeLabel: row.regime_label ? String(row.regime_label) : null,
    metrics: parseJsonSafe<Record<string, unknown>>(row.metrics_json, {}),
    reason: String(row.reason),
    createdAt: String(row.created_at),
  };
}

function mapStressRow(row: any): MindStressSimulationRecord {
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    candidateVersionId: String(row.candidate_version_id),
    scenarioCode: String(row.scenario_code),
    scenarioLabel: String(row.scenario_label),
    passed: Boolean(Number(row.passed) === 1 || row.passed === true),
    worstDrawdownPct: Number(row.worst_drawdown_pct),
    worstLossUsd: Number(row.worst_loss_usd),
    riskCapBreached: Boolean(Number(row.risk_cap_breached) === 1 || row.risk_cap_breached === true),
    costMultiplier: Number(row.cost_multiplier),
    details: parseJsonSafe<Record<string, unknown>>(row.details_json, {}),
    createdAt: String(row.created_at),
  };
}

function mapWeightVersionRow(row: any): MindWeightVersionRecord {
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    versionNumber: Number(row.version_number),
    parentVersionId: row.parent_version_id ? String(row.parent_version_id) : null,
    status: String(row.status) as MindWeightVersionStatus,
    weights: parseJsonSafe<Record<string, number>>(row.weights_json, {}),
    bounds: parseJsonSafe<Record<string, WeightBoundSpec>>(row.bounds_json, {}),
    rewardScoreAtSave: Number(row.reward_score_at_save ?? 0),
    lastStressSimId: row.last_stress_sim_id ? String(row.last_stress_sim_id) : null,
    mgr003Cleared: Boolean(Number(row.mgr003_cleared) === 1 || row.mgr003_cleared === true),
    mgr004Cleared: Boolean(Number(row.mgr004_cleared) === 1 || row.mgr004_cleared === true),
    sha256Hash: String(row.sha256_hash),
    changeReason: String(row.change_reason),
    promotedBy: row.promoted_by ? String(row.promoted_by) : null,
    createdAt: String(row.created_at),
    promotedAt: row.promoted_at ? String(row.promoted_at) : null,
  };
}

function mapShadowComparisonRow(row: any): MindShadowComparisonRecord {
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    cycleOrTradeId: String(row.cycle_or_trade_id),
    activeVersionId: String(row.active_version_id),
    shadowVersionId: String(row.shadow_version_id),
    activeDecision: String(row.active_decision),
    shadowDecision: String(row.shadow_decision),
    diverged: Boolean(Number(row.diverged) === 1 || row.diverged === true),
    activeConfidence:
      row.active_confidence !== null && row.active_confidence !== undefined ? Number(row.active_confidence) : null,
    shadowConfidence:
      row.shadow_confidence !== null && row.shadow_confidence !== undefined ? Number(row.shadow_confidence) : null,
    simulatedPnlDelta:
      row.simulated_pnl_delta !== null && row.simulated_pnl_delta !== undefined
        ? Number(row.simulated_pnl_delta)
        : null,
    details: parseJsonSafe<Record<string, unknown>>(row.details_json, {}),
    createdAt: String(row.created_at),
  };
}

export function insertRewardEvaluation(record: MindRewardEvaluationRecord): MindRewardEvaluationRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const metricsJson = JSON.stringify(record.metrics ?? {});

  db.prepare(
    `INSERT INTO pg_mind_reward_evaluations (
      id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
      reward_points, penalty_points, net_score, outcome_pnl, regime_label,
      metrics_json, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.mindId,
    record.sourceType,
    record.sourceRefId,
    record.weightVersionId ?? null,
    record.evaluationMode,
    record.rewardPoints,
    record.penaltyPoints,
    record.netScore,
    record.outcomePnl ?? null,
    record.regimeLabel ?? null,
    metricsJson,
    record.reason,
    record.createdAt
  );

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_reward_evaluations (
        id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
        reward_points, penalty_points, net_score, outcome_pnl, regime_label,
        metrics_json, reason, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.mindId,
        record.sourceType,
        record.sourceRefId,
        record.weightVersionId ?? null,
        record.evaluationMode,
        record.rewardPoints,
        record.penaltyPoints,
        record.netScore,
        record.outcomePnl ?? null,
        record.regimeLabel ?? null,
        metricsJson,
        record.reason,
        record.createdAt,
      ]
    );
  });

  return record;
}

export function listRewardEvaluations(mindId?: LearningMindId, limit = 50): MindRewardEvaluationRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapRewardRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_reward_evaluations
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapRewardRow);
}

export function listActiveVersionEvaluationsForMind(
  mindId: LearningMindId,
  weightVersionId: string,
  limit = 10
): MindRewardEvaluationRecord[] {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_reward_evaluations
       WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = 'ACTIVE'
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(mindId, weightVersionId, Math.max(1, Math.min(100, limit)));
  return rows.map(mapRewardRow);
}

export function insertStressSimulation(record: MindStressSimulationRecord): MindStressSimulationRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const detailsJson = JSON.stringify(record.details ?? {});

  db.prepare(
    `INSERT INTO pg_mind_stress_simulations (
      id, mind_id, candidate_version_id, scenario_code, scenario_label,
      passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
      cost_multiplier, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.mindId,
    record.candidateVersionId,
    record.scenarioCode,
    record.scenarioLabel,
    record.passed ? 1 : 0,
    record.worstDrawdownPct,
    record.worstLossUsd,
    record.riskCapBreached ? 1 : 0,
    record.costMultiplier,
    detailsJson,
    record.createdAt
  );

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_stress_simulations (
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, details_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.mindId,
        record.candidateVersionId,
        record.scenarioCode,
        record.scenarioLabel,
        record.passed,
        record.worstDrawdownPct,
        record.worstLossUsd,
        record.riskCapBreached,
        record.costMultiplier,
        detailsJson,
        record.createdAt,
      ]
    );
  });

  return record;
}

export function getStressSimulationById(id: string): MindStressSimulationRecord | null {
  ensureMindLearningSqliteSchema();
  const row = db.prepare(`SELECT * FROM pg_mind_stress_simulations WHERE id = ?`).get(id);
  return row ? mapStressRow(row) : null;
}

export function listStressSimulations(
  mindId?: LearningMindId,
  candidateVersionId?: string,
  limit = 50
): MindStressSimulationRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (candidateVersionId) {
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_stress_simulations
         WHERE candidate_version_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(candidateVersionId, safeLimit);
    return rows.map(mapStressRow);
  }
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_stress_simulations
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapStressRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_stress_simulations
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapStressRow);
}

export function insertWeightVersion(record: MindWeightVersionRecord): MindWeightVersionRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const weightsJson = JSON.stringify(record.weights);
  const boundsJson = JSON.stringify(record.bounds);

  db.prepare(
    `INSERT INTO pg_mind_weight_versions (
      id, mind_id, version_number, parent_version_id, status,
      weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
      mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
      promoted_by, created_at, promoted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.mindId,
    record.versionNumber,
    record.parentVersionId ?? null,
    record.status,
    weightsJson,
    boundsJson,
    record.rewardScoreAtSave,
    record.lastStressSimId ?? null,
    record.mgr003Cleared ? 1 : 0,
    record.mgr004Cleared ? 1 : 0,
    record.sha256Hash,
    record.changeReason,
    record.promotedBy ?? null,
    record.createdAt,
    record.promotedAt ?? null
  );

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_weight_versions (
        id, mind_id, version_number, parent_version_id, status,
        weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
        mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
        promoted_by, created_at, promoted_at
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.mindId,
        record.versionNumber,
        record.parentVersionId ?? null,
        record.status,
        weightsJson,
        boundsJson,
        record.rewardScoreAtSave,
        record.lastStressSimId ?? null,
        record.mgr003Cleared,
        record.mgr004Cleared,
        record.sha256Hash,
        record.changeReason,
        record.promotedBy ?? null,
        record.createdAt,
        record.promotedAt ?? null,
      ]
    );
  });

  return record;
}

export function updateWeightVersionStatus(params: {
  id: string;
  status: MindWeightVersionStatus;
  lastStressSimId?: string | null;
  mgr003Cleared?: boolean;
  mgr004Cleared?: boolean;
  promotedBy?: string | null;
  promotedAt?: string | null;
  changeReason?: string;
}): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  const existing = getWeightVersionById(params.id);
  if (!existing) return null;

  const nextStressId = params.lastStressSimId !== undefined ? params.lastStressSimId : existing.lastStressSimId;
  const nextMgr003 = params.mgr003Cleared !== undefined ? params.mgr003Cleared : existing.mgr003Cleared;
  const nextMgr004 = params.mgr004Cleared !== undefined ? params.mgr004Cleared : existing.mgr004Cleared;
  const nextPromotedBy = params.promotedBy !== undefined ? params.promotedBy : existing.promotedBy;
  const nextPromotedAt = params.promotedAt !== undefined ? params.promotedAt : existing.promotedAt;
  const nextReason = params.changeReason !== undefined ? params.changeReason : existing.changeReason;

  db.prepare(
    `UPDATE pg_mind_weight_versions
     SET status = ?,
         last_stress_sim_id = ?,
         mgr003_cleared = ?,
         mgr004_cleared = ?,
         promoted_by = ?,
         promoted_at = ?,
         change_reason = ?
     WHERE id = ?`
  ).run(
    params.status,
    nextStressId ?? null,
    nextMgr003 ? 1 : 0,
    nextMgr004 ? 1 : 0,
    nextPromotedBy ?? null,
    nextPromotedAt ?? null,
    nextReason,
    params.id
  );

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `UPDATE pg_mind_weight_versions
       SET status = $1,
           last_stress_sim_id = $2,
           mgr003_cleared = $3,
           mgr004_cleared = $4,
           promoted_by = $5,
           promoted_at = $6::timestamptz,
           change_reason = $7
       WHERE id = $8`,
      [
        params.status,
        nextStressId ?? null,
        nextMgr003,
        nextMgr004,
        nextPromotedBy ?? null,
        nextPromotedAt ?? null,
        nextReason,
        params.id,
      ]
    );
  });

  return getWeightVersionById(params.id);
}

export function promoteWeightVersionTransactional(params: {
  mindId: LearningMindId;
  candidateVersionId: string;
  mgr003Cleared: boolean;
  mgr004Cleared: boolean;
  promotedBy: string;
  promotedAt: string;
}): MindWeightVersionRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(params.mindId);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ARCHIVED'
       WHERE mind_id = ? AND status = 'ACTIVE' AND id != ?`
    ).run(params.mindId, params.candidateVersionId);

    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ACTIVE',
           mgr003_cleared = ?,
           mgr004_cleared = ?,
           promoted_by = ?,
           promoted_at = ?
       WHERE id = ? AND mind_id = ?`
    ).run(
      params.mgr003Cleared ? 1 : 0,
      params.mgr004Cleared ? 1 : 0,
      params.promotedBy,
      params.promotedAt,
      params.candidateVersionId,
      params.mindId
    );
  });

  tx();

  mirrorToPostgresNonBlocking(async (pool) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ARCHIVED'
         WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
        [params.mindId, params.candidateVersionId]
      );
      await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ACTIVE',
             mgr003_cleared = $1,
             mgr004_cleared = $2,
             promoted_by = $3,
             promoted_at = $4::timestamptz
         WHERE id = $5 AND mind_id = $6`,
        [
          params.mgr003Cleared,
          params.mgr004Cleared,
          params.promotedBy,
          params.promotedAt,
          params.candidateVersionId,
          params.mindId,
        ]
      );
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
    }
  });

  const promoted = getWeightVersionById(params.candidateVersionId);
  if (!promoted) {
    throw new Error(`WEIGHT_VERSION_NOT_FOUND: تعذر العثور على الإصدار (${params.candidateVersionId}) بعد الترقية.`);
  }
  return promoted;
}

export function rollbackWeightVersionTransactional(params: {
  mindId: LearningMindId;
  currentActiveVersionId: string;
  targetVersionId: string;
  reason: string;
  actorId: string;
  nowIso: string;
}): MindWeightVersionRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(params.mindId);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ROLLED_BACK',
           change_reason = ?
       WHERE id = ? AND mind_id = ?`
    ).run(`${params.reason} [Rolled back by ${params.actorId} at ${params.nowIso}]`, params.currentActiveVersionId, params.mindId);

    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ACTIVE',
           promoted_by = ?,
           promoted_at = ?
       WHERE id = ? AND mind_id = ?`
    ).run(params.actorId, params.nowIso, params.targetVersionId, params.mindId);
  });

  tx();

  mirrorToPostgresNonBlocking(async (pool) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ROLLED_BACK',
             change_reason = $1
         WHERE id = $2 AND mind_id = $3`,
        [
          `${params.reason} [Rolled back by ${params.actorId} at ${params.nowIso}]`,
          params.currentActiveVersionId,
          params.mindId,
        ]
      );
      await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ACTIVE',
             promoted_by = $1,
             promoted_at = $2::timestamptz
         WHERE id = $3 AND mind_id = $4`,
        [params.actorId, params.nowIso, params.targetVersionId, params.mindId]
      );
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
    }
  });

  const restored = getWeightVersionById(params.targetVersionId);
  if (!restored) {
    throw new Error(`ROLLBACK_TARGET_NOT_FOUND: تعذر استعادة الإصدار (${params.targetVersionId}).`);
  }
  return restored;
}

export function getWeightVersionById(id: string): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  const row = db.prepare(`SELECT * FROM pg_mind_weight_versions WHERE id = ?`).get(id);
  return row ? mapWeightVersionRow(row) : null;
}

export function getActiveWeightVersion(mindId: LearningMindId): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const row = db
    .prepare(
      `SELECT * FROM pg_mind_weight_versions
       WHERE mind_id = ? AND status = 'ACTIVE'
       ORDER BY version_number DESC
       LIMIT 1`
    )
    .get(mindId);
  return row ? mapWeightVersionRow(row) : null;
}

export function getLatestShadowWeightVersion(mindId: LearningMindId): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const row = db
    .prepare(
      `SELECT * FROM pg_mind_weight_versions
       WHERE mind_id = ? AND status IN ('SHADOW', 'STRESS_PASSED')
       ORDER BY version_number DESC
       LIMIT 1`
    )
    .get(mindId);
  return row ? mapWeightVersionRow(row) : null;
}

export function getNextWeightVersionNumber(mindId: LearningMindId): number {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const row = db
    .prepare(`SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM pg_mind_weight_versions WHERE mind_id = ?`)
    .get(mindId) as { max_ver: number };
  return Number(row.max_ver || 0) + 1;
}

export function listWeightVersions(mindId?: LearningMindId, limit = 50): MindWeightVersionRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_weight_versions
         WHERE mind_id = ?
         ORDER BY version_number DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapWeightVersionRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_weight_versions
       ORDER BY created_at DESC, version_number DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapWeightVersionRow);
}

export function insertShadowComparison(record: MindShadowComparisonRecord): MindShadowComparisonRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const detailsJson = JSON.stringify(record.details ?? {});

  db.prepare(
    `INSERT INTO pg_mind_shadow_comparisons (
      id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
      active_decision, shadow_decision, diverged, active_confidence,
      shadow_confidence, simulated_pnl_delta, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.mindId,
    record.cycleOrTradeId,
    record.activeVersionId,
    record.shadowVersionId,
    record.activeDecision,
    record.shadowDecision,
    record.diverged ? 1 : 0,
    record.activeConfidence ?? null,
    record.shadowConfidence ?? null,
    record.simulatedPnlDelta ?? null,
    detailsJson,
    record.createdAt
  );

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_shadow_comparisons (
        id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
        active_decision, shadow_decision, diverged, active_confidence,
        shadow_confidence, simulated_pnl_delta, details_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.mindId,
        record.cycleOrTradeId,
        record.activeVersionId,
        record.shadowVersionId,
        record.activeDecision,
        record.shadowDecision,
        record.diverged,
        record.activeConfidence ?? null,
        record.shadowConfidence ?? null,
        record.simulatedPnlDelta ?? null,
        detailsJson,
        record.createdAt,
      ]
    );
  });

  return record;
}

export function listShadowComparisons(mindId?: LearningMindId, limit = 50): MindShadowComparisonRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_shadow_comparisons
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapShadowComparisonRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_shadow_comparisons
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapShadowComparisonRow);
}
