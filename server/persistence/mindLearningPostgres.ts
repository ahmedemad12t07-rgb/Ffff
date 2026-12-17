import crypto from 'crypto';
import type Database from 'better-sqlite3';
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
let mindCacheInvalidator: (() => void) | null = null;
let sqliteSchemaInitialized = false;

let learningMirrorFailures = 0;
let learningHookFailures = 0;
let lastLearningError: string | null = null;
let lastLearningErrorAt: string | null = null;

export function recordLearningMirrorFailure(err: unknown): void {
  learningMirrorFailures += 1;
  lastLearningError = `POSTGRES_MIRROR: ${err instanceof Error ? err.message : String(err)}`;
  lastLearningErrorAt = new Date().toISOString();
}

export function recordLearningHookFailure(context: string, err: unknown): void {
  learningHookFailures += 1;
  lastLearningError = `${context}: ${err instanceof Error ? err.message : String(err)}`;
  lastLearningErrorAt = new Date().toISOString();
}

export function getLearningErrorDiagnostics(): {
  learningMirrorFailures: number;
  learningHookFailures: number;
  lastLearningError: string | null;
  lastLearningErrorAt: string | null;
} {
  return {
    learningMirrorFailures,
    learningHookFailures,
    lastLearningError,
    lastLearningErrorAt,
  };
}

export function registerMindLearningPostgresPoolProvider(provider: PostgresPoolProvider): void {
  postgresPoolProvider = provider;
}

export function registerMindCacheInvalidator(invalidator: () => void): void {
  mindCacheInvalidator = invalidator;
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
      last_stress_sim_id TEXT REFERENCES pg_mind_stress_simulations(id) ON DELETE SET NULL,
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

    DO $$
    DECLARE
      v_fk_name text;
      v_deltype "char";
      v_orphan_cnt integer := 0;
    BEGIN
      -- Safety Rule: Prohibit silent automatic mutations on production rows.
      -- Check for orphan stress simulation references without modifying data.
      SELECT COUNT(*) INTO v_orphan_cnt
      FROM pg_mind_weight_versions w
      WHERE w.last_stress_sim_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM pg_mind_stress_simulations s WHERE s.id = w.last_stress_sim_id
        );

      -- Precise constraint discovery specifically for last_stress_sim_id referencing pg_mind_stress_simulations
      SELECT c.conname, c.confdeltype INTO v_fk_name, v_deltype
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.conrelid = 'pg_mind_weight_versions'::regclass
        AND c.contype = 'f'
        AND a.attname = 'last_stress_sim_id'
        AND c.confrelid = 'pg_mind_stress_simulations'::regclass
      LIMIT 1;

      -- Only reconcile foreign key if no orphan records exist
      IF v_orphan_cnt = 0 THEN
        IF v_deltype IS NULL OR v_deltype <> 'n' THEN
          IF v_fk_name IS NOT NULL THEN
            EXECUTE format('ALTER TABLE pg_mind_weight_versions DROP CONSTRAINT %I', v_fk_name);
          END IF;
          ALTER TABLE pg_mind_weight_versions
            ADD CONSTRAINT pg_mind_weight_versions_last_stress_sim_id_fkey
            FOREIGN KEY (last_stress_sim_id)
            REFERENCES pg_mind_stress_simulations(id)
            ON DELETE SET NULL;
        END IF;
      END IF;
    END $$;
  `);
}

const MIND_LEARNING_SQLITE_DDL = `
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
      last_stress_sim_id TEXT REFERENCES pg_mind_stress_simulations(id) ON DELETE SET NULL,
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
`;

function ensureMindLearningSqliteSchemaOn(targetDb: Database.Database): void {
  if (targetDb === db && sqliteSchemaInitialized) {
    const row = targetDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pg_mind_weight_versions'`)
      .get() as { name?: string } | undefined;
    if (row?.name) return;
  }
  targetDb.exec(MIND_LEARNING_SQLITE_DDL);
  if (targetDb === db) {
    sqliteSchemaInitialized = true;
  }
}

export function ensureMindLearningSqliteSchema(): void {
  ensureMindLearningSqliteSchemaOn(db);
}

let mirrorWriteQueue: Promise<void> = Promise.resolve();

function mirrorToPostgresNonBlocking(task: (pool: Pool) => Promise<void>): void {
  if (!postgresPoolProvider) return;
  const provider = postgresPoolProvider;
  mirrorWriteQueue = mirrorWriteQueue
    .then(async () => {
      const pool = await provider();
      if (!pool) return;
      await task(pool);
    })
    .catch((err) => {
      recordLearningMirrorFailure(err);
      console.warn('[MindLearningPostgres] Non-blocking mirror error:', err instanceof Error ? err.message : err);
    });
}

export async function flushMindLearningMirrorQueue(timeoutMs = 3000): Promise<void> {
  const safeTimeout = Math.max(100, timeoutMs);
  await Promise.race([
    mirrorWriteQueue.catch(() => undefined),
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, safeTimeout);
      if (typeof t.unref === 'function') t.unref();
    }),
  ]);
}

async function resolvePgSafeStressSimId(
  pool: Pool,
  stressSimId: string | null | undefined,
  targetDb: Database.Database = db
): Promise<string | null> {
  if (!stressSimId) return null;
  const checkExisting = await pool.query(
    `SELECT 1 FROM pg_mind_stress_simulations WHERE id = $1 LIMIT 1`,
    [stressSimId]
  );
  if (checkExisting.rows.length > 0) {
    return stressSimId;
  }

  const localRow = targetDb
    .prepare(`SELECT * FROM pg_mind_stress_simulations WHERE id = ?`)
    .get(stressSimId) as Record<string, unknown> | undefined;

  if (localRow) {
    await pool.query(
      `INSERT INTO pg_mind_stress_simulations (
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, details_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        String(localRow.id),
        String(localRow.mind_id),
        String(localRow.candidate_version_id),
        String(localRow.scenario_code),
        String(localRow.scenario_label),
        Number(localRow.passed) === 1 || localRow.passed === true,
        Number(localRow.worst_drawdown_pct),
        Number(localRow.worst_loss_usd),
        Number(localRow.risk_cap_breached) === 1 || localRow.risk_cap_breached === true,
        Number(localRow.cost_multiplier ?? 3.0),
        toJsonText(localRow.details_json, '{}'),
        toIsoTimestamp(localRow.created_at),
      ]
    );
    const verifyInserted = await pool.query(
      `SELECT 1 FROM pg_mind_stress_simulations WHERE id = $1 LIMIT 1`,
      [stressSimId]
    );
    if (verifyInserted.rows.length > 0) {
      return stressSimId;
    }
  }

  return null;
}

export async function ensureWeightVersionInPg(
  pool: Pool,
  versionId: string,
  targetDb: Database.Database = db
): Promise<string | null> {
  if (!versionId) return null;

  const byIdRes = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE id = $1 LIMIT 1`,
    [versionId]
  );
  if (byIdRes.rows.length > 0) {
    return String(byIdRes.rows[0].id);
  }

  const localRow = targetDb
    .prepare(`SELECT * FROM pg_mind_weight_versions WHERE id = ?`)
    .get(versionId) as Record<string, unknown> | undefined;
  if (!localRow) {
    return null;
  }

  const mindId = String(localRow.mind_id);
  const versionNumber = Number(localRow.version_number);

  const byMindVerRes = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
    [mindId, versionNumber]
  );
  if (byMindVerRes.rows.length > 0) {
    return String(byMindVerRes.rows[0].id);
  }

  const rawStressId = localRow.last_stress_sim_id ? String(localRow.last_stress_sim_id) : null;
  const safeStressId = await resolvePgSafeStressSimId(pool, rawStressId, targetDb);

  let insertStatus = String(localRow.status);
  if (insertStatus === 'ACTIVE') {
    const activePg = await pool.query(
      `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' LIMIT 1`,
      [mindId]
    );
    if (activePg.rows.length > 0) {
      insertStatus = 'ARCHIVED';
    }
  }

  await pool.query(
    `INSERT INTO pg_mind_weight_versions (
      id, mind_id, version_number, parent_version_id, status,
      weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
      mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
      promoted_by, created_at, promoted_at
    ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16::timestamptz)
    ON CONFLICT DO NOTHING`,
    [
      String(localRow.id),
      mindId,
      versionNumber,
      localRow.parent_version_id ? String(localRow.parent_version_id) : null,
      insertStatus,
      toJsonText(localRow.weights_json, '{}'),
      toJsonText(localRow.bounds_json, '{}'),
      Number(localRow.reward_score_at_save ?? 0),
      safeStressId,
      Number(localRow.mgr003_cleared) === 1 || localRow.mgr003_cleared === true,
      Number(localRow.mgr004_cleared) === 1 || localRow.mgr004_cleared === true,
      String(localRow.sha256_hash),
      String(localRow.change_reason),
      localRow.promoted_by ? String(localRow.promoted_by) : null,
      toIsoTimestamp(localRow.created_at),
      toOptionalIsoTimestamp(localRow.promoted_at),
    ]
  );

  const confirmById = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE id = $1 LIMIT 1`,
    [versionId]
  );
  if (confirmById.rows.length > 0) {
    return String(confirmById.rows[0].id);
  }

  const confirmByMindVer = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
    [mindId, versionNumber]
  );
  return confirmByMindVer.rows.length > 0 ? String(confirmByMindVer.rows[0].id) : null;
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

export function listRewardEvaluations(
  mindId?: LearningMindId,
  limit = 50,
  evaluationMode?: MindEvaluationMode
): MindRewardEvaluationRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (mindId && evaluationMode) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE mind_id = ? AND evaluation_mode = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, evaluationMode, safeLimit);
    return rows.map(mapRewardRow);
  }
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
  if (evaluationMode) {
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE evaluation_mode = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(evaluationMode, safeLimit);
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
    const safeStressSimId = await resolvePgSafeStressSimId(pool, record.lastStressSimId);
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
        safeStressSimId,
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
    const safeStressSimId = await resolvePgSafeStressSimId(pool, nextStressId);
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
        safeStressSimId,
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

  const candidateSnapshot = getWeightVersionById(params.candidateVersionId);

  mirrorToPostgresNonBlocking(async (pool) => {
    const pgCandidateId =
      (await ensureWeightVersionInPg(pool, params.candidateVersionId)) || params.candidateVersionId;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ARCHIVED'
         WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
        [params.mindId, pgCandidateId]
      );
      let promoRes = await client.query(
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
          pgCandidateId,
          params.mindId,
        ]
      );
      if ((promoRes.rowCount ?? 0) === 0 && candidateSnapshot) {
        promoRes = await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ACTIVE',
               mgr003_cleared = $1,
               mgr004_cleared = $2,
               promoted_by = $3,
               promoted_at = $4::timestamptz
           WHERE mind_id = $5 AND version_number = $6`,
          [
            params.mgr003Cleared,
            params.mgr004Cleared,
            params.promotedBy,
            params.promotedAt,
            params.mindId,
            candidateSnapshot.versionNumber,
          ]
        );
      }
      if ((promoRes.rowCount ?? 0) === 0) {
        throw new Error(
          `PG_PROMOTION_ZERO_ROWS: لم يتم تحديث أي سجل في PostgreSQL للترقية (${params.mindId} ${pgCandidateId}).`
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      recordLearningMirrorFailure(err);
      console.warn('[MindLearningPostgres] Promotion mirror failed:', err instanceof Error ? err.message : err);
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

  const currentLocal = getWeightVersionById(params.currentActiveVersionId);
  const targetLocal = getWeightVersionById(params.targetVersionId);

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
    const pgCurrentId =
      (await ensureWeightVersionInPg(pool, params.currentActiveVersionId)) || params.currentActiveVersionId;
    const pgTargetId =
      (await ensureWeightVersionInPg(pool, params.targetVersionId)) || params.targetVersionId;
    const rollbackNote = `${params.reason} [Rolled back by ${params.actorId} at ${params.nowIso}]`;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let rbRes = await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ROLLED_BACK',
             change_reason = $1
         WHERE id = $2 AND mind_id = $3`,
        [rollbackNote, pgCurrentId, params.mindId]
      );
      if ((rbRes.rowCount ?? 0) === 0 && currentLocal) {
        await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ROLLED_BACK',
               change_reason = $1
           WHERE mind_id = $2 AND version_number = $3`,
          [rollbackNote, params.mindId, currentLocal.versionNumber]
        );
      }

      await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ARCHIVED'
         WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
        [params.mindId, pgTargetId]
      );

      let restoreRes = await client.query(
        `UPDATE pg_mind_weight_versions
         SET status = 'ACTIVE',
             promoted_by = $1,
             promoted_at = $2::timestamptz
         WHERE id = $3 AND mind_id = $4`,
        [params.actorId, params.nowIso, pgTargetId, params.mindId]
      );
      if ((restoreRes.rowCount ?? 0) === 0 && targetLocal) {
        restoreRes = await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ACTIVE',
               promoted_by = $1,
               promoted_at = $2::timestamptz
           WHERE mind_id = $3 AND version_number = $4`,
          [params.actorId, params.nowIso, params.mindId, targetLocal.versionNumber]
        );
      }
      if ((restoreRes.rowCount ?? 0) === 0) {
        throw new Error(
          `PG_ROLLBACK_ZERO_ROWS: لم يتم العثور على الإصدار المستهدف للاستعادة في PostgreSQL (${params.mindId} ${pgTargetId}).`
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      recordLearningMirrorFailure(err);
      console.warn('[MindLearningPostgres] Rollback mirror failed:', err instanceof Error ? err.message : err);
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
    const pgActiveVersionId = await ensureWeightVersionInPg(pool, record.activeVersionId);
    const pgShadowVersionId = await ensureWeightVersionInPg(pool, record.shadowVersionId);
    if (!pgActiveVersionId || !pgShadowVersionId) {
      recordLearningMirrorFailure(
        new Error(
          `PG_SHADOW_CMP_VERSION_MISSING: تعذر مطابقة active(${record.activeVersionId}) أو shadow(${record.shadowVersionId}) في PostgreSQL.`
        )
      );
      return;
    }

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
        pgActiveVersionId,
        pgShadowVersionId,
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

export function countRewardEvaluationsForMind(mindId: LearningMindId): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations WHERE mind_id = ?`)
    .get(safeMind) as { cnt: number };
  return Number(row?.cnt || 0);
}

export function countShadowComparisonsForMind(mindId: LearningMindId): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_shadow_comparisons WHERE mind_id = ?`)
    .get(safeMind) as { cnt: number };
  return Number(row?.cnt || 0);
}

function toIsoTimestamp(value: unknown, fallback = new Date().toISOString()): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return fallback;
}

function toOptionalIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return null;
}

function toJsonText(value: unknown, fallback = '{}'): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.stringify(value);
  } catch {
    return fallback;
  }
}

export async function pushMindLearningToPostgres(
  poolOverride?: Pool | null,
  sqliteDbOverride?: Database.Database
): Promise<{
  pushed: boolean;
  counts: {
    stressSimulations: number;
    weightVersions: number;
    rewardEvaluations: number;
    shadowComparisons: number;
  };
}> {
  const counts = {
    stressSimulations: 0,
    weightVersions: 0,
    rewardEvaluations: 0,
    shadowComparisons: 0,
  };
  const targetDb = sqliteDbOverride ?? db;
  ensureMindLearningSqliteSchemaOn(targetDb);

  const pool = poolOverride !== undefined ? poolOverride : postgresPoolProvider ? await postgresPoolProvider() : null;
  if (!pool) return { pushed: false, counts };

  try {
    const stressRows = targetDb
      .prepare(`SELECT * FROM pg_mind_stress_simulations ORDER BY created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    for (const r of stressRows) {
      await pool.query(
        `INSERT INTO pg_mind_stress_simulations (
          id, mind_id, candidate_version_id, scenario_code, scenario_label,
          passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
          cost_multiplier, details_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::timestamptz)
        ON CONFLICT (id) DO NOTHING`,
        [
          r.id,
          r.mind_id,
          r.candidate_version_id,
          r.scenario_code,
          r.scenario_label,
          Number(r.passed) === 1 || r.passed === true,
          Number(r.worst_drawdown_pct),
          Number(r.worst_loss_usd),
          Number(r.risk_cap_breached) === 1 || r.risk_cap_breached === true,
          Number(r.cost_multiplier ?? 3.0),
          toJsonText(r.details_json, '{}'),
          toIsoTimestamp(r.created_at),
        ]
      );
      counts.stressSimulations += 1;
    }

    const confirmedStressIds = new Set<string>();
    const pgStressRes = await pool.query(`SELECT id FROM pg_mind_stress_simulations`);
    for (const row of pgStressRes.rows) {
      if (row.id) confirmedStressIds.add(String(row.id));
    }

    const versionRows = targetDb
      .prepare(`SELECT * FROM pg_mind_weight_versions ORDER BY mind_id ASC, version_number ASC`)
      .all() as Array<Record<string, unknown>>;
    const localToPgVersionId = new Map<string, string>();
    for (const v of versionRows) {
      const rawStressId = v.last_stress_sim_id ? String(v.last_stress_sim_id) : null;
      const safeStressId =
        rawStressId && confirmedStressIds.has(rawStressId)
          ? rawStressId
          : await resolvePgSafeStressSimId(pool, rawStressId, targetDb);
      if (safeStressId) confirmedStressIds.add(safeStressId);

      const existingPgAtVersion = await pool.query(
        `SELECT id, status, promoted_by, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
        [v.mind_id, Number(v.version_number)]
      );
      if (existingPgAtVersion.rows.length > 0 && String(existingPgAtVersion.rows[0].id) !== String(v.id)) {
        // Different local/remote ID at same version_number: map local ID -> remote ID for shadow comparisons
        localToPgVersionId.set(String(v.id), String(existingPgAtVersion.rows[0].id));
        continue;
      }

      if (String(v.status) === 'ACTIVE') {
        const activePg = await pool.query(
          `SELECT id, version_number, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2 LIMIT 1`,
          [v.mind_id, v.id]
        );
        if (activePg.rows.length > 0) {
          const remoteTs = toOptionalIsoTimestamp(activePg.rows[0].promoted_at) || toIsoTimestamp(activePg.rows[0].created_at);
          const localTs = toOptionalIsoTimestamp(v.promoted_at) || toIsoTimestamp(v.created_at);
          const localWins =
            Number(v.version_number) > Number(activePg.rows[0].version_number) ||
            (Number(v.version_number) === Number(activePg.rows[0].version_number) && localTs > remoteTs);
          if (localWins) {
            await pool.query(
              `UPDATE pg_mind_weight_versions SET status = 'ARCHIVED' WHERE id = $1 AND status = 'ACTIVE'`,
              [activePg.rows[0].id]
            );
          } else {
            // Keep newer remote ACTIVE; push local version as ARCHIVED if missing
            await pool.query(
              `INSERT INTO pg_mind_weight_versions (
                id, mind_id, version_number, parent_version_id, status,
                weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
                mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
                promoted_by, created_at, promoted_at
              ) VALUES ($1,$2,$3,$4,'ARCHIVED',$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15::timestamptz)
              ON CONFLICT (id) DO NOTHING`,
              [
                v.id,
                v.mind_id,
                Number(v.version_number),
                v.parent_version_id ?? null,
                toJsonText(v.weights_json, '{}'),
                toJsonText(v.bounds_json, '{}'),
                Number(v.reward_score_at_save ?? 0),
                safeStressId,
                Number(v.mgr003_cleared) === 1 || v.mgr003_cleared === true,
                Number(v.mgr004_cleared) === 1 || v.mgr004_cleared === true,
                String(v.sha256_hash),
                String(v.change_reason),
                v.promoted_by ?? null,
                toIsoTimestamp(v.created_at),
                toOptionalIsoTimestamp(v.promoted_at),
              ]
            );
            localToPgVersionId.set(String(v.id), String(v.id));
            counts.weightVersions += 1;
            continue;
          }
        }
      }

      await pool.query(
        `INSERT INTO pg_mind_weight_versions (
          id, mind_id, version_number, parent_version_id, status,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
          promoted_by, created_at, promoted_at
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16::timestamptz)
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          last_stress_sim_id = COALESCE(EXCLUDED.last_stress_sim_id, pg_mind_weight_versions.last_stress_sim_id),
          mgr003_cleared = EXCLUDED.mgr003_cleared,
          mgr004_cleared = EXCLUDED.mgr004_cleared,
          change_reason = EXCLUDED.change_reason,
          promoted_by = COALESCE(EXCLUDED.promoted_by, pg_mind_weight_versions.promoted_by),
          promoted_at = COALESCE(EXCLUDED.promoted_at, pg_mind_weight_versions.promoted_at)
          WHERE pg_mind_weight_versions.status != EXCLUDED.status
             OR (EXCLUDED.promoted_at IS NOT NULL AND (pg_mind_weight_versions.promoted_at IS NULL OR EXCLUDED.promoted_at > pg_mind_weight_versions.promoted_at))`,
        [
          v.id,
          v.mind_id,
          Number(v.version_number),
          v.parent_version_id ?? null,
          String(v.status),
          toJsonText(v.weights_json, '{}'),
          toJsonText(v.bounds_json, '{}'),
          Number(v.reward_score_at_save ?? 0),
          safeStressId,
          Number(v.mgr003_cleared) === 1 || v.mgr003_cleared === true,
          Number(v.mgr004_cleared) === 1 || v.mgr004_cleared === true,
          String(v.sha256_hash),
          String(v.change_reason),
          v.promoted_by ?? null,
          toIsoTimestamp(v.created_at),
          toOptionalIsoTimestamp(v.promoted_at),
        ]
      );
      localToPgVersionId.set(String(v.id), String(v.id));
      counts.weightVersions += 1;
    }

    const evalRows = targetDb
      .prepare(`SELECT * FROM pg_mind_reward_evaluations ORDER BY created_at DESC LIMIT 1000`)
      .all() as Array<Record<string, unknown>>;
    for (const e of evalRows) {
      await pool.query(
        `INSERT INTO pg_mind_reward_evaluations (
          id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
          reward_points, penalty_points, net_score, outcome_pnl, regime_label,
          metrics_json, reason, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14::timestamptz)
        ON CONFLICT (id) DO NOTHING`,
        [
          e.id,
          e.mind_id,
          e.source_type,
          e.source_ref_id,
          e.weight_version_id ?? null,
          e.evaluation_mode ?? 'SHADOW',
          Number(e.reward_points),
          Number(e.penalty_points),
          Number(e.net_score),
          e.outcome_pnl !== null && e.outcome_pnl !== undefined ? Number(e.outcome_pnl) : null,
          e.regime_label ?? null,
          toJsonText(e.metrics_json, '{}'),
          String(e.reason),
          toIsoTimestamp(e.created_at),
        ]
      );
      counts.rewardEvaluations += 1;
    }

    const cmpRows = targetDb
      .prepare(`SELECT * FROM pg_mind_shadow_comparisons ORDER BY created_at DESC LIMIT 1000`)
      .all() as Array<Record<string, unknown>>;
    for (const c of cmpRows) {
      const rawActiveId = String(c.active_version_id);
      const rawShadowId = String(c.shadow_version_id);
      let pgActiveId = localToPgVersionId.get(rawActiveId) ?? null;
      if (!pgActiveId) {
        pgActiveId = await ensureWeightVersionInPg(pool, rawActiveId, targetDb);
        if (pgActiveId) localToPgVersionId.set(rawActiveId, pgActiveId);
      }
      let pgShadowId = localToPgVersionId.get(rawShadowId) ?? null;
      if (!pgShadowId) {
        pgShadowId = await ensureWeightVersionInPg(pool, rawShadowId, targetDb);
        if (pgShadowId) localToPgVersionId.set(rawShadowId, pgShadowId);
      }
      if (!pgActiveId || !pgShadowId) {
        recordLearningMirrorFailure(
          new Error(`PG_PUSH_CMP_VERSION_MISSING: ${rawActiveId} / ${rawShadowId}`)
        );
        continue;
      }

      await pool.query(
        `INSERT INTO pg_mind_shadow_comparisons (
          id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
          active_decision, shadow_decision, diverged, active_confidence,
          shadow_confidence, simulated_pnl_delta, details_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz)
        ON CONFLICT (id) DO NOTHING`,
        [
          c.id,
          c.mind_id,
          c.cycle_or_trade_id,
          pgActiveId,
          pgShadowId,
          c.active_decision,
          c.shadow_decision,
          Number(c.diverged) === 1 || c.diverged === true,
          c.active_confidence !== null && c.active_confidence !== undefined ? Number(c.active_confidence) : null,
          c.shadow_confidence !== null && c.shadow_confidence !== undefined ? Number(c.shadow_confidence) : null,
          c.simulated_pnl_delta !== null && c.simulated_pnl_delta !== undefined ? Number(c.simulated_pnl_delta) : null,
          toJsonText(c.details_json, '{}'),
          toIsoTimestamp(c.created_at),
        ]
      );
      counts.shadowComparisons += 1;
    }

    console.log(
      `[MindLearningPostgres] Synced to PG: versions=${counts.weightVersions}, stress=${counts.stressSimulations}, evals=${counts.rewardEvaluations}, comparisons=${counts.shadowComparisons}`
    );

    return { pushed: true, counts };
  } catch (err) {
    recordLearningMirrorFailure(err);
    console.warn('[MindLearningPostgres] Push sync error:', err instanceof Error ? err.message : err);
    return { pushed: false, counts };
  }
}

export async function hydrateMindLearningFromPostgres(
  poolOverride?: Pool | null,
  sqliteDbOverride?: Database.Database
): Promise<{
  hydrated: boolean;
  counts: {
    stressSimulations: number;
    weightVersions: number;
    rewardEvaluations: number;
    shadowComparisons: number;
  };
}> {
  const counts = {
    stressSimulations: 0,
    weightVersions: 0,
    rewardEvaluations: 0,
    shadowComparisons: 0,
  };
  const targetDb = sqliteDbOverride ?? db;
  ensureMindLearningSqliteSchemaOn(targetDb);

  const pool = poolOverride !== undefined ? poolOverride : postgresPoolProvider ? await postgresPoolProvider() : null;
  if (!pool) return { hydrated: false, counts };

  try {
    const [stressRes, versionsRes, evalRes, cmpRes] = await Promise.all([
      pool.query(`SELECT * FROM pg_mind_stress_simulations ORDER BY created_at ASC`),
      pool.query(`SELECT * FROM pg_mind_weight_versions ORDER BY mind_id ASC, version_number ASC`),
      pool.query(`SELECT * FROM pg_mind_reward_evaluations ORDER BY created_at ASC`),
      pool.query(`SELECT * FROM pg_mind_shadow_comparisons ORDER BY created_at ASC`),
    ]);

    const applyTx = targetDb.transaction(() => {
      const insStress = targetDb.prepare(
        `INSERT OR IGNORE INTO pg_mind_stress_simulations (
          id, mind_id, candidate_version_id, scenario_code, scenario_label,
          passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
          cost_multiplier, details_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of stressRes.rows) {
        const info = insStress.run(
          String(r.id),
          String(r.mind_id),
          String(r.candidate_version_id),
          String(r.scenario_code),
          String(r.scenario_label),
          Number(r.passed) === 1 || r.passed === true ? 1 : 0,
          Number(r.worst_drawdown_pct),
          Number(r.worst_loss_usd),
          Number(r.risk_cap_breached) === 1 || r.risk_cap_breached === true ? 1 : 0,
          Number(r.cost_multiplier ?? 3.0),
          toJsonText(r.details_json, '{}'),
          toIsoTimestamp(r.created_at)
        );
        counts.stressSimulations += info.changes;
      }

      const getVersionById = targetDb.prepare(`SELECT * FROM pg_mind_weight_versions WHERE id = ?`);
      const getVersionByMindNum = targetDb.prepare(
        `SELECT * FROM pg_mind_weight_versions WHERE mind_id = ? AND version_number = ? LIMIT 1`
      );
      const getActiveForMind = targetDb.prepare(
        `SELECT * FROM pg_mind_weight_versions WHERE mind_id = ? AND status = 'ACTIVE' LIMIT 1`
      );
      const countEvalRef = targetDb.prepare(
        `SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations WHERE weight_version_id = ?`
      );
      const countCmpRef = targetDb.prepare(
        `SELECT COUNT(*) AS cnt FROM pg_mind_shadow_comparisons WHERE active_version_id = ? OR shadow_version_id = ?`
      );
      const countChildRef = targetDb.prepare(
        `SELECT COUNT(*) AS cnt FROM pg_mind_weight_versions WHERE parent_version_id = ?`
      );
      const hasStressId = targetDb.prepare(`SELECT 1 FROM pg_mind_stress_simulations WHERE id = ?`);

      const insVersion = targetDb.prepare(
        `INSERT INTO pg_mind_weight_versions (
          id, mind_id, version_number, parent_version_id, status,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
          promoted_by, created_at, promoted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const r of versionsRes.rows) {
        const id = String(r.id);
        const mindId = String(r.mind_id);
        const versionNumber = Number(r.version_number);
        const status = String(r.status) as MindWeightVersionStatus;
        const createdAt = toIsoTimestamp(r.created_at);
        const promotedAt = toOptionalIsoTimestamp(r.promoted_at);
        const promotedBy = r.promoted_by ? String(r.promoted_by) : null;
        const rawStressId = r.last_stress_sim_id ? String(r.last_stress_sim_id) : null;
        const safeStressId = rawStressId && hasStressId.get(rawStressId) ? rawStressId : null;
        const mgr003Cleared = Number(r.mgr003_cleared) === 1 || r.mgr003_cleared === true ? 1 : 0;
        const mgr004Cleared = Number(r.mgr004_cleared) === 1 || r.mgr004_cleared === true ? 1 : 0;

        const existingById = getVersionById.get(id) as Record<string, unknown> | undefined;
        if (existingById) {
          const localStamp = String(existingById.promoted_at || existingById.created_at || '');
          const remoteStamp = promotedAt || createdAt;
          const statusChanged = String(existingById.status) !== status;
          if (remoteStamp > localStamp || (statusChanged && existingById.status === 'SHADOW')) {
            if (status === 'ACTIVE') {
              targetDb
                .prepare(`UPDATE pg_mind_weight_versions SET status = 'ARCHIVED' WHERE mind_id = ? AND status = 'ACTIVE' AND id != ?`)
                .run(mindId, id);
            }
            const info = targetDb
              .prepare(
                `UPDATE pg_mind_weight_versions
                 SET status = ?,
                     last_stress_sim_id = COALESCE(?, last_stress_sim_id),
                     mgr003_cleared = ?,
                     mgr004_cleared = ?,
                     change_reason = ?,
                     promoted_by = COALESCE(?, promoted_by),
                     promoted_at = COALESCE(?, promoted_at)
                 WHERE id = ?`
              )
              .run(
                status,
                safeStressId,
                mgr003Cleared,
                mgr004Cleared,
                String(r.change_reason),
                promotedBy,
                promotedAt,
                id
              );
            counts.weightVersions += info.changes;
          }
          continue;
        }

        const existingAtNum = getVersionByMindNum.get(mindId, versionNumber) as Record<string, unknown> | undefined;
        if (existingAtNum) {
          const localId = String(existingAtNum.id);
          const isSeed =
            Number(existingAtNum.version_number) === 1 &&
            String(existingAtNum.promoted_by || '') === 'SYSTEM_BASELINE_SEED';
          const refTotal =
            (countEvalRef.get(localId) as { cnt: number }).cnt +
            (countCmpRef.get(localId, localId) as { cnt: number }).cnt +
            (countChildRef.get(localId) as { cnt: number }).cnt;
          if (isSeed && refTotal === 0) {
            targetDb.prepare(`DELETE FROM pg_mind_weight_versions WHERE id = ?`).run(localId);
          } else {
            // Preserve local version if already occupied by real data
            continue;
          }
        }

        let insertStatus = status;
        if (status === 'ACTIVE') {
          const currentActive = getActiveForMind.get(mindId) as Record<string, unknown> | undefined;
          if (currentActive) {
            const localIsSeed = String(currentActive.promoted_by || '') === 'SYSTEM_BASELINE_SEED';
            const localActiveVer = Number(currentActive.version_number || 0);
            const localStamp = String(currentActive.promoted_at || currentActive.created_at || '');
            const remoteStamp = promotedAt || createdAt;
            if (localIsSeed || versionNumber > localActiveVer || (versionNumber === localActiveVer && remoteStamp > localStamp)) {
              targetDb
                .prepare(`UPDATE pg_mind_weight_versions SET status = 'ARCHIVED' WHERE id = ?`)
                .run(String(currentActive.id));
            } else {
              insertStatus = 'ARCHIVED';
            }
          }
        }

        const info = insVersion.run(
          id,
          mindId,
          versionNumber,
          r.parent_version_id ? String(r.parent_version_id) : null,
          insertStatus,
          toJsonText(r.weights_json, '{}'),
          toJsonText(r.bounds_json, '{}'),
          Number(r.reward_score_at_save ?? 0),
          safeStressId,
          mgr003Cleared,
          mgr004Cleared,
          String(r.sha256_hash),
          String(r.change_reason),
          promotedBy,
          createdAt,
          promotedAt
        );
        counts.weightVersions += info.changes;
      }

      const insEval = targetDb.prepare(
        `INSERT OR IGNORE INTO pg_mind_reward_evaluations (
          id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
          reward_points, penalty_points, net_score, outcome_pnl, regime_label,
          metrics_json, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const e of evalRes.rows) {
        const info = insEval.run(
          String(e.id),
          String(e.mind_id),
          String(e.source_type),
          String(e.source_ref_id),
          e.weight_version_id ? String(e.weight_version_id) : null,
          String(e.evaluation_mode || 'SHADOW'),
          Number(e.reward_points),
          Number(e.penalty_points),
          Number(e.net_score),
          e.outcome_pnl !== null && e.outcome_pnl !== undefined ? Number(e.outcome_pnl) : null,
          e.regime_label ? String(e.regime_label) : null,
          toJsonText(e.metrics_json, '{}'),
          String(e.reason),
          toIsoTimestamp(e.created_at)
        );
        counts.rewardEvaluations += info.changes;
      }

      const hasVersionId = targetDb.prepare(`SELECT 1 FROM pg_mind_weight_versions WHERE id = ?`);
      const insCmp = targetDb.prepare(
        `INSERT OR IGNORE INTO pg_mind_shadow_comparisons (
          id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
          active_decision, shadow_decision, diverged, active_confidence,
          shadow_confidence, simulated_pnl_delta, details_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const c of cmpRes.rows) {
        const activeVerId = String(c.active_version_id);
        const shadowVerId = String(c.shadow_version_id);
        if (!hasVersionId.get(activeVerId) || !hasVersionId.get(shadowVerId)) {
          continue;
        }
        const info = insCmp.run(
          String(c.id),
          String(c.mind_id),
          String(c.cycle_or_trade_id),
          activeVerId,
          shadowVerId,
          String(c.active_decision),
          String(c.shadow_decision),
          Number(c.diverged) === 1 || c.diverged === true ? 1 : 0,
          c.active_confidence !== null && c.active_confidence !== undefined ? Number(c.active_confidence) : null,
          c.shadow_confidence !== null && c.shadow_confidence !== undefined ? Number(c.shadow_confidence) : null,
          c.simulated_pnl_delta !== null && c.simulated_pnl_delta !== undefined ? Number(c.simulated_pnl_delta) : null,
          toJsonText(c.details_json, '{}'),
          toIsoTimestamp(c.created_at)
        );
        counts.shadowComparisons += info.changes;
      }
    });

    applyTx();

    if (counts.weightVersions > 0 && mindCacheInvalidator) {
      mindCacheInvalidator();
    }

    return { hydrated: true, counts };
  } catch (err) {
    recordLearningMirrorFailure(err);
    return { hydrated: false, counts };
  }
}
