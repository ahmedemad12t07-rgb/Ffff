import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { Pool } from 'pg';
import { db } from '../../db.ts';
import {
  ensureMindLearningSqliteSchema,
  getMindLearningMemory,
  getMindSyncOutboxStats,
  getStressSimulationById,
  getWeightVersionById,
  hydrateMindLearningFromPostgres,
  insertRewardEvaluation,
  insertShadowComparison,
  insertStressSimulation,
  insertWeightVersion,
  listMindLearningMemory,
  listRewardEvaluations,
  listShadowComparisons,
  listStressSimulations,
  processMindSyncOutbox,
  promoteWeightVersionTransactional,
  pushMindLearningToPostgres,
  queueMindSyncOutbox,
  rollbackWeightVersionTransactional,
  saveMindLearningMemory,
  updateWeightVersionStatus,
  type MindRewardEvaluationRecord,
  type MindShadowComparisonRecord,
  type MindStressSimulationRecord,
  type MindWeightVersionRecord,
} from '../mindLearningPostgres.ts';

type PgTableName =
  | 'pg_mind_weight_versions'
  | 'pg_mind_reward_evaluations'
  | 'pg_mind_stress_simulations'
  | 'pg_mind_shadow_comparisons'
  | 'pg_mind_learning_memory'
  | 'pg_mind_validation_runs'
  | 'pg_mind_challenger_reviews'
  | 'pg_mind_drift_events'
  | 'pg_mind_sync_outbox'
  | 'pg_mind_sync_state';

const ALLOWED_MINDS = new Set(['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007']);
const ALLOWED_STATUSES = new Set(['SHADOW', 'STRESS_PASSED', 'ACTIVE', 'ARCHIVED', 'ROLLED_BACK', 'REJECTED']);
const ALLOWED_SOURCE_TYPES = new Set(['CLOSED_TRADE', 'COUNTERFACTUAL_WAIT', 'BACKTEST_CHECK']);
const ALLOWED_EVAL_MODES = new Set(['SHADOW', 'ACTIVE']);
const ALLOWED_OUTBOX_STATUSES = new Set(['PENDING', 'PROCESSED', 'FAILED', 'DEAD_LETTER']);

const FULL_TABLE_COLUMNS: Record<PgTableName, string[]> = {
  pg_mind_weight_versions: [
    'id', 'mind_id', 'version_number', 'parent_version_id', 'status',
    'lifecycle_state', 'validation_run_id', 'challenger_verdict', 'challenger_run_id', 'drift_state', 'provenance',
    'weights_json', 'bounds_json', 'reward_score_at_save', 'last_stress_sim_id',
    'mgr003_cleared', 'mgr004_cleared', 'sha256_hash', 'change_reason',
    'promoted_by', 'created_at', 'promoted_at',
  ],
  pg_mind_reward_evaluations: [
    'id', 'mind_id', 'source_type', 'source_ref_id', 'weight_version_id',
    'evaluation_mode', 'reward_points', 'penalty_points', 'net_score',
    'outcome_pnl', 'regime_label', 'metrics_json', 'component_scores_json',
    'outcome_classification', 'causal_attribution_weight', 'reason', 'created_at',
  ],
  pg_mind_stress_simulations: [
    'id', 'mind_id', 'candidate_version_id', 'scenario_code', 'scenario_label',
    'passed', 'worst_drawdown_pct', 'worst_loss_usd', 'risk_cap_breached',
    'cost_multiplier', 'provenance', 'details_json', 'created_at',
  ],
  pg_mind_shadow_comparisons: [
    'id', 'mind_id', 'cycle_or_trade_id', 'active_version_id', 'shadow_version_id',
    'active_decision', 'shadow_decision', 'diverged', 'active_confidence',
    'shadow_confidence', 'simulated_pnl_delta', 'provenance', 'counterfactual_details_json',
    'details_json', 'created_at',
  ],
  pg_mind_learning_memory: [
    'id', 'mind_id', 'memory_type', 'memory_key', 'memory_value',
    'memory_category', 'evidence_status', 'confidence', 'regime', 'session_name', 'error_class',
    'source_decision_id', 'related_version_ids_json', 'evidence_ids_json', 'expires_at',
    'conflict_flag', 'stale_flag', 'created_at', 'updated_at',
  ],
  pg_mind_validation_runs: [
    'id', 'mind_id', 'candidate_version_id', 'baseline_version_id', 'passed', 'sample_size', 'paired_count',
    'p_value', 'fdr_q_value', 'ci_low', 'ci_high', 'wilcoxon_stat', 'dsr', 'pbo', 'brier_score', 'ece',
    'cost_stress_passed', 'reproducibility_hash', 'details_json', 'created_at',
  ],
  pg_mind_challenger_reviews: [
    'id', 'mind_id', 'candidate_version_id', 'verdict', 'risk_flags_json',
    'concentration_score', 'single_weight_sensitivity', 'cost_collapse_flag',
    'temporal_instability_score', 'leakage_flags_json', 'details_json', 'created_at',
  ],
  pg_mind_drift_events: [
    'id', 'mind_id', 'drift_state', 'psi_score', 'ks_stat', 'reward_drift_z',
    'calibration_decay', 'data_quality_score', 'action_taken', 'details_json', 'created_at',
  ],
  pg_mind_sync_outbox: [
    'id', 'event_type', 'aggregate_id', 'payload_json', 'status', 'attempts',
    'error_message', 'created_at', 'processed_at',
  ],
  pg_mind_sync_state: [
    'id', 'state_key', 'last_synced_at', 'sync_metadata', 'updated_at',
  ],
};

interface StrictPgState {
  schemas: Partial<Record<PgTableName, Set<string>>>;
  rows: Record<PgTableName, Array<Record<string, any>>>;
  executedSql: string[];
}

function createStrictPgState(mode: 'legacy' | 'full'): StrictPgState {
  if (mode === 'legacy') {
    return {
      schemas: {
        pg_mind_weight_versions: new Set(['id', 'mind_id', 'version_number', 'status', 'weights_json', 'bounds_json']),
        pg_mind_reward_evaluations: new Set(['id', 'mind_id', 'reward_points', 'penalty_points', 'net_score']),
        pg_mind_stress_simulations: new Set(['id', 'mind_id']),
        pg_mind_shadow_comparisons: new Set(['id', 'mind_id']),
      },
      rows: {
        pg_mind_weight_versions: [],
        pg_mind_reward_evaluations: [],
        pg_mind_stress_simulations: [],
        pg_mind_shadow_comparisons: [],
        pg_mind_learning_memory: [],
        pg_mind_validation_runs: [],
        pg_mind_challenger_reviews: [],
        pg_mind_drift_events: [],
        pg_mind_sync_outbox: [],
        pg_mind_sync_state: [],
      },
      executedSql: [],
    };
  }

  return {
    schemas: {
      pg_mind_weight_versions: new Set(FULL_TABLE_COLUMNS.pg_mind_weight_versions),
      pg_mind_reward_evaluations: new Set(FULL_TABLE_COLUMNS.pg_mind_reward_evaluations),
      pg_mind_stress_simulations: new Set(FULL_TABLE_COLUMNS.pg_mind_stress_simulations),
      pg_mind_shadow_comparisons: new Set(FULL_TABLE_COLUMNS.pg_mind_shadow_comparisons),
      pg_mind_learning_memory: new Set(FULL_TABLE_COLUMNS.pg_mind_learning_memory),
      pg_mind_validation_runs: new Set(FULL_TABLE_COLUMNS.pg_mind_validation_runs),
      pg_mind_challenger_reviews: new Set(FULL_TABLE_COLUMNS.pg_mind_challenger_reviews),
      pg_mind_drift_events: new Set(FULL_TABLE_COLUMNS.pg_mind_drift_events),
      pg_mind_sync_outbox: new Set(FULL_TABLE_COLUMNS.pg_mind_sync_outbox),
      pg_mind_sync_state: new Set(FULL_TABLE_COLUMNS.pg_mind_sync_state),
    },
    rows: {
      pg_mind_weight_versions: [],
      pg_mind_reward_evaluations: [],
      pg_mind_stress_simulations: [],
      pg_mind_shadow_comparisons: [],
      pg_mind_learning_memory: [],
      pg_mind_validation_runs: [],
      pg_mind_challenger_reviews: [],
      pg_mind_drift_events: [],
      pg_mind_sync_outbox: [],
      pg_mind_sync_state: [],
    },
    executedSql: [],
  };
}

function upgradeStrictPgState(state: StrictPgState): void {
  for (const [tbl, cols] of Object.entries(FULL_TABLE_COLUMNS) as Array<[PgTableName, string[]]>) {
    if (!state.schemas[tbl]) {
      state.schemas[tbl] = new Set(cols);
    } else {
      for (const col of cols) {
        state.schemas[tbl]!.add(col);
      }
    }
  }
}

function createStrictSchemaPostgresPool(state: StrictPgState): Pool {
  const assertColumnsExist = (table: PgTableName, cols: string[]) => {
    const schemaCols = state.schemas[table];
    if (!schemaCols) {
      throw new Error(`ERROR: relation "${table}" does not exist`);
    }
    for (const c of cols) {
      if (!schemaCols.has(c)) {
        throw new Error(`ERROR: column "${c}" of relation "${table}" does not exist`);
      }
    }
  };

  let txSnapshot: Record<PgTableName, Array<Record<string, any>>> | null = null;

  const runQuery = async (sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount?: number }> => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    state.executedSql.push(clean);

    if (/^BEGIN$/i.test(clean)) {
      txSnapshot = JSON.parse(JSON.stringify(state.rows));
      return { rows: [] };
    }
    if (/^COMMIT$/i.test(clean)) {
      txSnapshot = null;
      return { rows: [] };
    }
    if (/^ROLLBACK$/i.test(clean)) {
      if (txSnapshot) {
        state.rows = txSnapshot;
        txSnapshot = null;
      }
      return { rows: [] };
    }

    // SELECT 1 FROM pg_mind_stress_simulations WHERE id = $1
    if (/^SELECT 1 FROM pg_mind_stress_simulations WHERE id = \$1/i.test(clean)) {
      assertColumnsExist('pg_mind_stress_simulations', ['id']);
      return {
        rows: state.rows.pg_mind_stress_simulations.filter((r) => r.id === params[0]).slice(0, 1).map(() => ({ '?column?': 1 })),
      };
    }

    if (/^SELECT id FROM pg_mind_stress_simulations$/i.test(clean)) {
      assertColumnsExist('pg_mind_stress_simulations', ['id']);
      return { rows: state.rows.pg_mind_stress_simulations.map((r) => ({ id: r.id })) };
    }

    if (/^SELECT \* FROM pg_mind_stress_simulations/i.test(clean)) {
      assertColumnsExist('pg_mind_stress_simulations', FULL_TABLE_COLUMNS.pg_mind_stress_simulations);
      return { rows: [...state.rows.pg_mind_stress_simulations] };
    }

    // SELECT on pg_mind_weight_versions
    if (/^SELECT id FROM pg_mind_weight_versions WHERE id = \$1/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', ['id']);
      return { rows: state.rows.pg_mind_weight_versions.filter((r) => r.id === params[0]).slice(0, 1).map((r) => ({ id: r.id })) };
    }

    if (/^SELECT id FROM pg_mind_weight_versions WHERE mind_id = \$1 AND version_number = \$2/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', ['id', 'mind_id', 'version_number']);
      return {
        rows: state.rows.pg_mind_weight_versions
          .filter((r) => r.mind_id === params[0] && Number(r.version_number) === Number(params[1]))
          .slice(0, 1)
          .map((r) => ({ id: r.id })),
      };
    }

    if (/^SELECT id, status, promoted_by, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = \$1 AND version_number = \$2/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', ['id', 'status', 'promoted_by', 'promoted_at', 'created_at', 'mind_id', 'version_number']);
      return {
        rows: state.rows.pg_mind_weight_versions
          .filter((r) => r.mind_id === params[0] && Number(r.version_number) === Number(params[1]))
          .slice(0, 1),
      };
    }

    if (/^SELECT id FROM pg_mind_weight_versions WHERE mind_id = \$1 AND status = 'ACTIVE' AND id != \$2/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', ['id', 'mind_id', 'status']);
      return {
        rows: state.rows.pg_mind_weight_versions
          .filter((r) => r.mind_id === params[0] && r.status === 'ACTIVE' && r.id !== params[1])
          .slice(0, 1)
          .map((r) => ({ id: r.id })),
      };
    }

    if (/^SELECT id(?:, version_number, promoted_at, created_at)? FROM pg_mind_weight_versions WHERE mind_id = \$1 AND status = 'ACTIVE'(?: AND id != \$2)?/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', ['id', 'mind_id', 'status', 'version_number', 'promoted_at', 'created_at']);
      return {
        rows: state.rows.pg_mind_weight_versions
          .filter((r) => r.mind_id === params[0] && r.status === 'ACTIVE' && (params.length < 2 || r.id !== params[1]))
          .slice(0, 1),
      };
    }

    if (/^SELECT \* FROM pg_mind_weight_versions/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', FULL_TABLE_COLUMNS.pg_mind_weight_versions);
      return { rows: [...state.rows.pg_mind_weight_versions] };
    }

    if (/^SELECT \* FROM pg_mind_reward_evaluations/i.test(clean)) {
      assertColumnsExist('pg_mind_reward_evaluations', FULL_TABLE_COLUMNS.pg_mind_reward_evaluations);
      return { rows: [...state.rows.pg_mind_reward_evaluations] };
    }

    if (/^SELECT \* FROM pg_mind_shadow_comparisons/i.test(clean)) {
      assertColumnsExist('pg_mind_shadow_comparisons', FULL_TABLE_COLUMNS.pg_mind_shadow_comparisons);
      return { rows: [...state.rows.pg_mind_shadow_comparisons] };
    }

    if (/^SELECT \* FROM pg_mind_learning_memory/i.test(clean)) {
      assertColumnsExist('pg_mind_learning_memory', FULL_TABLE_COLUMNS.pg_mind_learning_memory);
      return { rows: [...state.rows.pg_mind_learning_memory] };
    }

    if (/^SELECT \* FROM pg_mind_validation_runs/i.test(clean)) {
      assertColumnsExist('pg_mind_validation_runs', FULL_TABLE_COLUMNS.pg_mind_validation_runs);
      return { rows: [...state.rows.pg_mind_validation_runs] };
    }

    if (/^SELECT \* FROM pg_mind_challenger_reviews/i.test(clean)) {
      assertColumnsExist('pg_mind_challenger_reviews', FULL_TABLE_COLUMNS.pg_mind_challenger_reviews);
      return { rows: [...state.rows.pg_mind_challenger_reviews] };
    }

    if (/^SELECT \* FROM pg_mind_drift_events/i.test(clean)) {
      assertColumnsExist('pg_mind_drift_events', FULL_TABLE_COLUMNS.pg_mind_drift_events);
      return { rows: [...state.rows.pg_mind_drift_events] };
    }

    // INSERT INTO pg_mind_stress_simulations
    if (/^INSERT INTO pg_mind_stress_simulations/i.test(clean)) {
      assertColumnsExist('pg_mind_stress_simulations', FULL_TABLE_COLUMNS.pg_mind_stress_simulations);
      const [
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, provenance, details_json, created_at,
      ] = params;
      if (!ALLOWED_MINDS.has(mind_id)) {
        throw new Error(`CHECK constraint failed on pg_mind_stress_simulations.mind_id (${mind_id})`);
      }
      if (!state.rows.pg_mind_stress_simulations.some((r) => r.id === id)) {
        state.rows.pg_mind_stress_simulations.push({
          id, mind_id, candidate_version_id, scenario_code, scenario_label,
          passed: Boolean(passed), worst_drawdown_pct: Number(worst_drawdown_pct),
          worst_loss_usd: Number(worst_loss_usd), risk_cap_breached: Boolean(risk_cap_breached),
          cost_multiplier: Number(cost_multiplier),
          provenance: provenance ?? 'SYNTHETIC_SCENARIO',
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_weight_versions
    if (/^INSERT INTO pg_mind_weight_versions/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', FULL_TABLE_COLUMNS.pg_mind_weight_versions);
      let id: string;
      let mind_id: string;
      let version_number: number;
      let parent_version_id: string | null;
      let status: string;
      let lifecycle_state: string;
      let validation_run_id: string | null;
      let challenger_verdict: string | null;
      let challenger_run_id: string | null;
      let drift_state: string;
      let provenance: string;
      let weights_json: any;
      let bounds_json: any;
      let reward_score_at_save: number;
      let last_stress_sim_id: string | null;
      let mgr003_cleared: boolean;
      let mgr004_cleared: boolean;
      let sha256_hash: string;
      let change_reason: string;
      let promoted_by: string | null;
      let created_at: string;
      let promoted_at: string | null;

      if (clean.includes("'ARCHIVED'") && params.length === 20) {
        [
          id, mind_id, version_number, parent_version_id,
          validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
        status = 'ARCHIVED';
        lifecycle_state = 'ARCHIVED';
      } else if (params.length === 16) {
        [
          id, mind_id, version_number, parent_version_id, status, weights_json, bounds_json,
          reward_score_at_save, last_stress_sim_id, mgr003_cleared, mgr004_cleared,
          sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
        lifecycle_state = status;
        validation_run_id = null;
        challenger_verdict = null;
        challenger_run_id = null;
        drift_state = 'NORMAL';
        provenance = 'SYSTEM_LEARNED';
      } else {
        [
          id, mind_id, version_number, parent_version_id, status,
          lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
      }

      if (!ALLOWED_MINDS.has(mind_id)) {
        throw new Error(`CHECK constraint failed on pg_mind_weight_versions.mind_id (${mind_id})`);
      }
      if (!ALLOWED_STATUSES.has(status)) {
        throw new Error(`CHECK constraint failed on pg_mind_weight_versions.status (${status})`);
      }
      if (
        last_stress_sim_id !== null &&
        last_stress_sim_id !== undefined &&
        !state.rows.pg_mind_stress_simulations.some((r) => r.id === last_stress_sim_id)
      ) {
        throw new Error('FOREIGN KEY constraint "pg_mind_weight_versions_last_stress_sim_id_fkey" violated');
      }

      const conflictById = state.rows.pg_mind_weight_versions.find((r) => r.id === id);
      const conflictByMindVer = state.rows.pg_mind_weight_versions.find(
        (r) => r.mind_id === mind_id && Number(r.version_number) === Number(version_number)
      );

      if (clean.includes('ON CONFLICT DO NOTHING')) {
        if (conflictById || conflictByMindVer) {
          return { rows: [], rowCount: 0 };
        }
      } else if (clean.includes('ON CONFLICT (id) DO NOTHING')) {
        if (conflictById) return { rows: [], rowCount: 0 };
        if (conflictByMindVer) throw new Error('UNIQUE constraint (mind_id, version_number) violated');
      } else if (clean.includes('ON CONFLICT (id) DO UPDATE SET') && conflictById) {
        const shouldUpdate =
          conflictById.status !== status ||
          (promoted_at && (!conflictById.promoted_at || promoted_at > conflictById.promoted_at));
        if (shouldUpdate) {
          if (status === 'ACTIVE' && state.rows.pg_mind_weight_versions.some((r) => r.mind_id === mind_id && r.status === 'ACTIVE' && r.id !== id)) {
            throw new Error('duplicate key value violates unique constraint "idx_pg_mind_active_unique"');
          }
          conflictById.status = status;
          conflictById.lifecycle_state = lifecycle_state ?? conflictById.lifecycle_state;
          conflictById.validation_run_id = validation_run_id ?? conflictById.validation_run_id;
          conflictById.challenger_verdict = challenger_verdict ?? conflictById.challenger_verdict;
          conflictById.challenger_run_id = challenger_run_id ?? conflictById.challenger_run_id;
          conflictById.drift_state = drift_state ?? conflictById.drift_state;
          conflictById.last_stress_sim_id = last_stress_sim_id ?? conflictById.last_stress_sim_id;
          conflictById.mgr003_cleared = Boolean(mgr003_cleared);
          conflictById.mgr004_cleared = Boolean(mgr004_cleared);
          conflictById.change_reason = change_reason;
          conflictById.promoted_by = promoted_by ?? conflictById.promoted_by;
          conflictById.promoted_at = promoted_at ?? conflictById.promoted_at;
        }
        return { rows: [], rowCount: 1 };
      }

      if (status === 'ACTIVE' && state.rows.pg_mind_weight_versions.some((r) => r.mind_id === mind_id && r.status === 'ACTIVE')) {
        throw new Error('duplicate key value violates unique constraint "idx_pg_mind_active_unique"');
      }

      state.rows.pg_mind_weight_versions.push({
        id, mind_id, version_number: Number(version_number), parent_version_id, status,
        lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
        weights_json: typeof weights_json === 'string' ? JSON.parse(weights_json) : weights_json,
        bounds_json: typeof bounds_json === 'string' ? JSON.parse(bounds_json) : bounds_json,
        reward_score_at_save: Number(reward_score_at_save),
        last_stress_sim_id, mgr003_cleared: Boolean(mgr003_cleared), mgr004_cleared: Boolean(mgr004_cleared),
        sha256_hash, change_reason, promoted_by, created_at, promoted_at,
      });
      return { rows: [], rowCount: 1 };
    }

    // UPDATE pg_mind_weight_versions
    if (/^UPDATE pg_mind_weight_versions/i.test(clean)) {
      assertColumnsExist('pg_mind_weight_versions', [
        'id', 'mind_id', 'version_number', 'status', 'last_stress_sim_id',
        'mgr003_cleared', 'mgr004_cleared', 'promoted_by', 'promoted_at', 'change_reason',
      ]);

      // Promotion / rollback archive step
      if (clean.includes("SET status = 'ARCHIVED'") && clean.includes("AND status = 'ACTIVE' AND id != $2")) {
        let changed = 0;
        for (const r of state.rows.pg_mind_weight_versions) {
          if (r.mind_id === params[0] && r.status === 'ACTIVE' && r.id !== params[1]) {
            r.status = 'ARCHIVED';
            r.lifecycle_state = 'ARCHIVED';
            changed += 1;
          }
        }
        return { rows: [], rowCount: changed };
      }

      if (clean.includes("SET status = 'ARCHIVED'") && clean.includes("WHERE id = $1 AND status = 'ACTIVE'")) {
        let changed = 0;
        for (const r of state.rows.pg_mind_weight_versions) {
          if (r.id === params[0] && r.status === 'ACTIVE') {
            r.status = 'ARCHIVED';
            r.lifecycle_state = 'ARCHIVED';
            changed += 1;
          }
        }
        return { rows: [], rowCount: changed };
      }

      // Promotion activate step
      if (clean.includes("SET status = 'ACTIVE'") && clean.includes('mgr003_cleared')) {
        const [valRunId, chRunId, chVerdict, m3, m4, promotedBy, promotedAt, idOrMind, mindOrVer] = params;
        const byVer = clean.includes('WHERE mind_id = $8 AND version_number = $9');
        const target = state.rows.pg_mind_weight_versions.find((r) =>
          byVer ? r.mind_id === idOrMind && Number(r.version_number) === Number(mindOrVer) : r.id === idOrMind && r.mind_id === mindOrVer
        );
        if (!target) return { rows: [], rowCount: 0 };
        if (state.rows.pg_mind_weight_versions.some((r) => r.mind_id === target.mind_id && r.status === 'ACTIVE' && r.id !== target.id)) {
          throw new Error('duplicate key value violates unique constraint "idx_pg_mind_active_unique"');
        }
        target.status = 'ACTIVE';
        target.lifecycle_state = 'PROMOTED';
        target.validation_run_id = valRunId ?? target.validation_run_id;
        target.challenger_run_id = chRunId ?? target.challenger_run_id;
        target.challenger_verdict = chVerdict ?? target.challenger_verdict;
        target.mgr003_cleared = Boolean(m3);
        target.mgr004_cleared = Boolean(m4);
        target.promoted_by = promotedBy;
        target.promoted_at = promotedAt;
        return { rows: [], rowCount: 1 };
      }

      // Rollback mark ROLLED_BACK
      if (clean.includes("SET status = 'ROLLED_BACK'")) {
        const [changeReason, a, b] = params;
        const byVer = clean.includes('version_number = $3');
        const target = state.rows.pg_mind_weight_versions.find((r) =>
          byVer ? r.mind_id === a && Number(r.version_number) === Number(b) : r.id === a && r.mind_id === b
        );
        if (!target) return { rows: [], rowCount: 0 };
        target.status = 'ROLLED_BACK';
        target.lifecycle_state = 'ROLLED_BACK';
        target.change_reason = changeReason;
        return { rows: [], rowCount: 1 };
      }

      // Rollback restore ACTIVE
      if (clean.includes("SET status = 'ACTIVE'") && clean.includes('promoted_by = $1')) {
        const [actor, nowIso, a, b] = params;
        const byVer = clean.includes('version_number = $4');
        const target = state.rows.pg_mind_weight_versions.find((r) =>
          byVer ? r.mind_id === a && Number(r.version_number) === Number(b) : r.id === a && r.mind_id === b
        );
        if (!target) return { rows: [], rowCount: 0 };
        if (state.rows.pg_mind_weight_versions.some((r) => r.mind_id === target.mind_id && r.status === 'ACTIVE' && r.id !== target.id)) {
          throw new Error('duplicate key value violates unique constraint "idx_pg_mind_active_unique"');
        }
        target.status = 'ACTIVE';
        target.lifecycle_state = 'ACTIVE';
        target.promoted_by = actor;
        target.promoted_at = nowIso;
        return { rows: [], rowCount: 1 };
      }

      // updateWeightVersionStatus / MIND_WEIGHT_STATUS_UPDATED
      const [status, lifecycleState, valRunId, chVerdict, chRunId, driftState, lastStress, m3, m4, promotedBy, promotedAt, changeReason, id] = params;
      if (!ALLOWED_STATUSES.has(status)) {
        throw new Error(`CHECK constraint failed on pg_mind_weight_versions.status (${status})`);
      }
      if (lastStress !== null && lastStress !== undefined && !state.rows.pg_mind_stress_simulations.some((r) => r.id === lastStress)) {
        throw new Error('FOREIGN KEY constraint "pg_mind_weight_versions_last_stress_sim_id_fkey" violated');
      }
      const guardActive = clean.includes("AND status NOT IN ('ACTIVE', 'ARCHIVED', 'ROLLED_BACK')");
      const target = state.rows.pg_mind_weight_versions.find((r) => r.id === id);
      if (!target) return { rows: [], rowCount: 0 };
      if (guardActive && ['ACTIVE', 'ARCHIVED', 'ROLLED_BACK'].includes(target.status)) {
        return { rows: [], rowCount: 0 };
      }
      if (status === 'ACTIVE' && state.rows.pg_mind_weight_versions.some((r) => r.mind_id === target.mind_id && r.status === 'ACTIVE' && r.id !== target.id)) {
        throw new Error('duplicate key value violates unique constraint "idx_pg_mind_active_unique"');
      }
      target.status = status;
      target.lifecycle_state = lifecycleState ?? target.lifecycle_state;
      target.validation_run_id = valRunId ?? target.validation_run_id;
      target.challenger_verdict = chVerdict ?? target.challenger_verdict;
      target.challenger_run_id = chRunId ?? target.challenger_run_id;
      target.drift_state = driftState ?? target.drift_state;
      target.last_stress_sim_id = lastStress ?? target.last_stress_sim_id;
      if (m3 !== null && m3 !== undefined) target.mgr003_cleared = Boolean(m3);
      if (m4 !== null && m4 !== undefined) target.mgr004_cleared = Boolean(m4);
      target.promoted_by = promotedBy ?? target.promoted_by;
      target.promoted_at = promotedAt ?? target.promoted_at;
      target.change_reason = changeReason ?? target.change_reason;
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_reward_evaluations
    if (/^INSERT INTO pg_mind_reward_evaluations/i.test(clean)) {
      assertColumnsExist('pg_mind_reward_evaluations', FULL_TABLE_COLUMNS.pg_mind_reward_evaluations);
      const [
        id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
        reward_points, penalty_points, net_score, outcome_pnl, regime_label,
        metrics_json, component_scores_json, outcome_classification, causal_attribution_weight,
        reason, created_at,
      ] = params;
      if (!ALLOWED_MINDS.has(mind_id)) throw new Error(`CHECK constraint mind_id (${mind_id})`);
      if (!ALLOWED_SOURCE_TYPES.has(source_type)) throw new Error(`CHECK constraint source_type (${source_type})`);
      if (!ALLOWED_EVAL_MODES.has(evaluation_mode)) throw new Error(`CHECK constraint evaluation_mode (${evaluation_mode})`);
      if (!state.rows.pg_mind_reward_evaluations.some((r) => r.id === id)) {
        state.rows.pg_mind_reward_evaluations.push({
          id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
          reward_points: Number(reward_points), penalty_points: Number(penalty_points), net_score: Number(net_score),
          outcome_pnl, regime_label,
          metrics_json: typeof metrics_json === 'string' ? JSON.parse(metrics_json) : metrics_json,
          component_scores_json: typeof component_scores_json === 'string' ? JSON.parse(component_scores_json) : (component_scores_json ?? {}),
          outcome_classification: outcome_classification ?? null,
          causal_attribution_weight: causal_attribution_weight ?? null,
          reason, created_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_shadow_comparisons
    if (/^INSERT INTO pg_mind_shadow_comparisons/i.test(clean)) {
      assertColumnsExist('pg_mind_shadow_comparisons', FULL_TABLE_COLUMNS.pg_mind_shadow_comparisons);
      const [
        id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
        active_decision, shadow_decision, diverged, active_confidence,
        shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json,
        details_json, created_at,
      ] = params;
      if (!ALLOWED_MINDS.has(mind_id)) throw new Error(`CHECK constraint mind_id (${mind_id})`);
      if (
        !state.rows.pg_mind_weight_versions.some((r) => r.id === active_version_id) ||
        !state.rows.pg_mind_weight_versions.some((r) => r.id === shadow_version_id)
      ) {
        throw new Error('FOREIGN KEY constraint on pg_mind_shadow_comparisons violated');
      }
      if (!state.rows.pg_mind_shadow_comparisons.some((r) => r.id === id)) {
        state.rows.pg_mind_shadow_comparisons.push({
          id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
          active_decision, shadow_decision, diverged: Boolean(diverged), active_confidence,
          shadow_confidence, simulated_pnl_delta,
          provenance: provenance ?? 'LIVE_CYCLE_SHADOW_COMPARE',
          counterfactual_details_json: typeof counterfactual_details_json === 'string' ? JSON.parse(counterfactual_details_json) : (counterfactual_details_json ?? {}),
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_learning_memory
    if (/^INSERT INTO pg_mind_learning_memory/i.test(clean)) {
      assertColumnsExist('pg_mind_learning_memory', FULL_TABLE_COLUMNS.pg_mind_learning_memory);
      const [
        id, mind_id, memory_type, memory_key, memory_value,
        memory_category, evidence_status, confidence, regime, session_name, error_class,
        source_decision_id, related_version_ids_json, evidence_ids_json, expires_at,
        conflict_flag, stale_flag, created_at, updated_at,
      ] = params;
      if (!ALLOWED_MINDS.has(mind_id)) throw new Error(`CHECK constraint mind_id (${mind_id})`);
      const existing = state.rows.pg_mind_learning_memory.find(
        (r) => r.mind_id === mind_id && r.memory_type === memory_type && r.memory_key === memory_key
      );
      if (existing) {
        if (!clean.includes('pg_mind_learning_memory.updated_at < EXCLUDED.updated_at') || existing.updated_at < updated_at) {
          existing.memory_value = typeof memory_value === 'string' ? JSON.parse(memory_value) : memory_value;
          existing.memory_category = memory_category ?? existing.memory_category;
          existing.evidence_status = evidence_status ?? existing.evidence_status;
          existing.confidence = confidence ?? existing.confidence;
          existing.conflict_flag = Boolean(conflict_flag);
          existing.stale_flag = Boolean(stale_flag);
          existing.updated_at = updated_at;
        }
      } else {
        state.rows.pg_mind_learning_memory.push({
          id, mind_id, memory_type, memory_key,
          memory_value: typeof memory_value === 'string' ? JSON.parse(memory_value) : memory_value,
          memory_category: memory_category ?? 'EPISODIC_DECISION',
          evidence_status: evidence_status ?? 'HYPOTHESIS',
          confidence: Number(confidence ?? 0.5),
          regime: regime ?? null,
          session_name: session_name ?? null,
          error_class: error_class ?? null,
          source_decision_id: source_decision_id ?? null,
          related_version_ids_json: typeof related_version_ids_json === 'string' ? JSON.parse(related_version_ids_json) : (related_version_ids_json ?? []),
          evidence_ids_json: typeof evidence_ids_json === 'string' ? JSON.parse(evidence_ids_json) : (evidence_ids_json ?? []),
          expires_at: expires_at ?? null,
          conflict_flag: Boolean(conflict_flag),
          stale_flag: Boolean(stale_flag),
          created_at, updated_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_validation_runs
    if (/^INSERT INTO pg_mind_validation_runs/i.test(clean)) {
      assertColumnsExist('pg_mind_validation_runs', FULL_TABLE_COLUMNS.pg_mind_validation_runs);
      const [
        id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
        p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
        cost_stress_passed, reproducibility_hash, details_json, created_at,
      ] = params;
      if (!state.rows.pg_mind_validation_runs.some((r) => r.id === id)) {
        state.rows.pg_mind_validation_runs.push({
          id, mind_id, candidate_version_id, baseline_version_id, passed: Boolean(passed),
          sample_size: Number(sample_size), paired_count: Number(paired_count),
          p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
          cost_stress_passed: Boolean(cost_stress_passed), reproducibility_hash,
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_challenger_reviews
    if (/^INSERT INTO pg_mind_challenger_reviews/i.test(clean)) {
      assertColumnsExist('pg_mind_challenger_reviews', FULL_TABLE_COLUMNS.pg_mind_challenger_reviews);
      const [
        id, mind_id, candidate_version_id, verdict, risk_flags_json,
        concentration_score, single_weight_sensitivity, cost_collapse_flag,
        temporal_instability_score, leakage_flags_json, details_json, created_at,
      ] = params;
      if (!state.rows.pg_mind_challenger_reviews.some((r) => r.id === id)) {
        state.rows.pg_mind_challenger_reviews.push({
          id, mind_id, candidate_version_id, verdict,
          risk_flags_json: typeof risk_flags_json === 'string' ? JSON.parse(risk_flags_json) : risk_flags_json,
          concentration_score: Number(concentration_score),
          single_weight_sensitivity: Number(single_weight_sensitivity),
          cost_collapse_flag: Boolean(cost_collapse_flag),
          temporal_instability_score: Number(temporal_instability_score),
          leakage_flags_json: typeof leakage_flags_json === 'string' ? JSON.parse(leakage_flags_json) : leakage_flags_json,
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_drift_events
    if (/^INSERT INTO pg_mind_drift_events/i.test(clean)) {
      assertColumnsExist('pg_mind_drift_events', FULL_TABLE_COLUMNS.pg_mind_drift_events);
      const [
        id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
        calibration_decay, data_quality_score, action_taken, details_json, created_at,
      ] = params;
      if (!state.rows.pg_mind_drift_events.some((r) => r.id === id)) {
        state.rows.pg_mind_drift_events.push({
          id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
          calibration_decay, data_quality_score, action_taken,
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_sync_outbox
    if (/^INSERT INTO pg_mind_sync_outbox/i.test(clean)) {
      assertColumnsExist('pg_mind_sync_outbox', FULL_TABLE_COLUMNS.pg_mind_sync_outbox);
      const [id, event_type, aggregate_id, payload_json, attempts, created_at, processed_at] = params;
      const status = 'PROCESSED';
      if (!ALLOWED_OUTBOX_STATUSES.has(status)) throw new Error('CHECK constraint status');
      const existing = state.rows.pg_mind_sync_outbox.find((r) => r.id === id);
      if (existing) {
        existing.status = 'PROCESSED';
        existing.processed_at = processed_at;
      } else {
        state.rows.pg_mind_sync_outbox.push({
          id, event_type, aggregate_id,
          payload_json: typeof payload_json === 'string' ? JSON.parse(payload_json) : payload_json,
          status, attempts: Number(attempts), error_message: null, created_at, processed_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO pg_mind_sync_state
    if (/^INSERT INTO pg_mind_sync_state/i.test(clean)) {
      assertColumnsExist('pg_mind_sync_state', FULL_TABLE_COLUMNS.pg_mind_sync_state);
      const [id, last_synced_at, sync_metadata, updated_at] = params;
      const existing = state.rows.pg_mind_sync_state.find((r) => r.state_key === 'MIND_LEARNING_WATERMARK');
      if (existing) {
        existing.last_synced_at = last_synced_at;
        existing.sync_metadata = typeof sync_metadata === 'string' ? JSON.parse(sync_metadata) : sync_metadata;
        existing.updated_at = updated_at;
      } else {
        state.rows.pg_mind_sync_state.push({
          id, state_key: 'MIND_LEARNING_WATERMARK', last_synced_at,
          sync_metadata: typeof sync_metadata === 'string' ? JSON.parse(sync_metadata) : sync_metadata,
          updated_at,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  };

  return {
    query: runQuery,
    connect: async () => ({
      query: runQuery,
      release: () => {},
    }),
  } as unknown as Pool;
}

describe('Isolated PostgreSQL & Outbox Execution Compatibility Suite', () => {
  let testDb: Database.Database;

  beforeEach(() => {
    testDb = new Database(':memory:');
  });

  describe('1. Legacy Schema vs Upgraded Schema Column Failure & Harmonization Verification', () => {
    it('proves strict PostgreSQL rejects app queries on un-migrated legacy schema and succeeds cleanly after Stage 2 + Stage 4 harmonization', async () => {
      const pgState = createStrictPgState('legacy');
      const strictPool = createStrictSchemaPostgresPool(pgState);

      ensureMindLearningSqliteSchema();
      testDb.exec(`
        CREATE TABLE pg_mind_weight_versions (
          id TEXT PRIMARY KEY,
          mind_id TEXT NOT NULL,
          version_number INTEGER NOT NULL,
          status TEXT NOT NULL,
          weights_json TEXT NOT NULL,
          bounds_json TEXT NOT NULL
        );
      `);
      // Local outbox in isolated testDb queueing a version insert targeting legacy PG
      queueMindSyncOutbox(
        'MIND_WEIGHT_VERSION_SAVED',
        'MWV-LEGACY-TEST-1',
        {
          id: 'MWV-LEGACY-TEST-1',
          mindId: 'EMP-005',
          versionNumber: 101,
          status: 'SHADOW',
          weights: { riskTolerance: 0.25 },
          bounds: { riskTolerance: { min: 0.05, max: 0.5, stepLimit: 0.02 } },
          rewardScoreAtSave: 1.5,
          mgr003Cleared: false,
          mgr004Cleared: false,
          sha256Hash: 'hash_legacy_101',
          changeReason: 'Pre-migration failure verification',
          createdAt: '2026-12-17T00:00:00.000Z',
        },
        testDb
      );

      // On un-migrated legacy PG, outbox processing MUST fail with column missing error & preserve PENDING
      const preMigrationResult = await processMindSyncOutbox(strictPool, testDb, 10);
      expect(preMigrationResult.processed).toBe(0);
      expect(preMigrationResult.failed).toBe(1);

      const pendingRow = testDb
        .prepare(`SELECT status, attempts, error_message FROM pg_mind_sync_outbox WHERE aggregate_id = 'MWV-LEGACY-TEST-1'`)
        .get() as { status: string; attempts: number; error_message: string };
      expect(pendingRow.status).toBe('PENDING');
      expect(pendingRow.attempts).toBe(1);
      expect(pendingRow.error_message).toContain('does not exist');

      // Apply Stage 2 + Stage 4 harmonization onto legacy PG state
      upgradeStrictPgState(pgState);

      // Retry processing the exact same outbox item against the upgraded PG schema
      const postMigrationResult = await processMindSyncOutbox(strictPool, testDb, 10);
      expect(postMigrationResult.processed).toBe(1);
      expect(postMigrationResult.failed).toBe(0);

      expect(pgState.rows.pg_mind_weight_versions).toHaveLength(1);
      expect(pgState.rows.pg_mind_weight_versions[0].id).toBe('MWV-LEGACY-TEST-1');
      expect(pgState.rows.pg_mind_sync_outbox).toHaveLength(1);
      expect(pgState.rows.pg_mind_sync_state).toHaveLength(1);
    });

    it('executes legacy SQLite table alteration and real inserts safely', () => {
      testDb.exec(`
        CREATE TABLE pg_mind_weight_versions (
          id TEXT PRIMARY KEY,
          mind_id TEXT NOT NULL,
          version_number INTEGER NOT NULL,
          status TEXT NOT NULL,
          weights_json TEXT NOT NULL,
          bounds_json TEXT NOT NULL
        );
      `);

      testDb.exec(`
        ALTER TABLE pg_mind_weight_versions ADD COLUMN parent_version_id TEXT;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN reward_score_at_save REAL NOT NULL DEFAULT 0;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN last_stress_sim_id TEXT;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN mgr003_cleared INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN mgr004_cleared INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN sha256_hash TEXT NOT NULL DEFAULT '';
        ALTER TABLE pg_mind_weight_versions ADD COLUMN change_reason TEXT NOT NULL DEFAULT '';
        ALTER TABLE pg_mind_weight_versions ADD COLUMN promoted_by TEXT;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN promoted_at TEXT;
        ALTER TABLE pg_mind_weight_versions ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'));
      `);

      const upgradedCols = testDb.prepare(`PRAGMA table_info(pg_mind_weight_versions)`).all() as Array<{ name: string }>;
      expect(upgradedCols.map((c) => c.name)).toEqual(
        expect.arrayContaining(['last_stress_sim_id', 'mgr003_cleared', 'mgr004_cleared', 'sha256_hash', 'reward_score_at_save'])
      );
    });
  });

  describe('2. Full End-to-End 6-Mind Lifecycle Against Strict Schema-Enforcing PG Pool', () => {
    it('executes real SQLite + Outbox + strict PG queries across all 7 tables including promote, rollback, and hydration', async () => {
      const isolatedSqlite = new Database(':memory:');
      const pgState = createStrictPgState('full');
      const strictPool = createStrictSchemaPostgresPool(pgState);

      ensureMindLearningSqliteSchema();

      // Use real module functions (on default db) for full weight lifecycle, plus isolatedSqlite for push/hydrate parity
      const v1: MindWeightVersionRecord = {
        id: 'MWV-EMP-005-V888',
        mindId: 'EMP-005',
        versionNumber: 888,
        parentVersionId: null,
        status: 'ACTIVE',
        lifecycleState: 'ACTIVE',
        validationRunId: null,
        challengerVerdict: null,
        challengerRunId: null,
        driftState: 'NORMAL',
        provenance: 'SYSTEM_SEED',
        weights: { riskTolerance: 0.18 },
        bounds: { riskTolerance: { min: 0.05, max: 0.5, stepLimit: 0.02 } },
        rewardScoreAtSave: 1.8,
        lastStressSimId: null,
        mgr003Cleared: true,
        mgr004Cleared: true,
        sha256Hash: 'sha_v888',
        changeReason: 'Baseline active for strict PG lifecycle',
        promotedBy: 'SYSTEM_SEED',
        isFrozen: false,
        frozenAt: null,
        evidenceTargetEvals: 15,
        evidenceTargetComparisons: 10,
        createdAt: '2026-12-17T08:00:00.000Z',
        promotedAt: '2026-12-17T08:00:00.000Z',
      };

      // Archive any pre-existing ACTIVE EMP-005 row in shared test db so unique index stays clean
      db.prepare(`UPDATE pg_mind_weight_versions SET status = 'ARCHIVED' WHERE mind_id = 'EMP-005' AND status = 'ACTIVE'`).run();
      insertWeightVersion(v1);

      const v2: MindWeightVersionRecord = {
        id: 'MWV-EMP-005-V889',
        mindId: 'EMP-005',
        versionNumber: 889,
        parentVersionId: 'MWV-EMP-005-V888',
        status: 'SHADOW',
        lifecycleState: 'SHADOW',
        validationRunId: null,
        challengerVerdict: null,
        challengerRunId: null,
        driftState: 'NORMAL',
        provenance: 'SHADOW_UPDATE',
        weights: { riskTolerance: 0.2 },
        bounds: { riskTolerance: { min: 0.05, max: 0.5, stepLimit: 0.02 } },
        rewardScoreAtSave: 2.6,
        lastStressSimId: null,
        mgr003Cleared: false,
        mgr004Cleared: false,
        sha256Hash: 'sha_v889',
        changeReason: 'Candidate upgrade',
        promotedBy: null,
        isFrozen: true,
        frozenAt: '2026-12-17T09:00:00.000Z',
        evidenceTargetEvals: 15,
        evidenceTargetComparisons: 10,
        createdAt: '2026-12-17T09:00:00.000Z',
        promotedAt: null,
      };
      insertWeightVersion(v2);

      const stressRec: MindStressSimulationRecord = {
        id: 'STRESS-STRICT-889',
        mindId: 'EMP-005',
        candidateVersionId: 'MWV-EMP-005-V889',
        scenarioCode: 'FLASH_CRASH_3X_COST',
        scenarioLabel: 'Flash Crash 3x',
        passed: true,
        worstDrawdownPct: 1.9,
        worstLossUsd: 210,
        riskCapBreached: false,
        costMultiplier: 3.0,
        details: { slippagePips: 10 },
        createdAt: '2026-12-17T09:05:00.000Z',
      };
      insertStressSimulation(stressRec);

      updateWeightVersionStatus({
        id: 'MWV-EMP-005-V889',
        status: 'STRESS_PASSED',
        lastStressSimId: 'STRESS-STRICT-889',
        mgr003Cleared: true,
        changeReason: 'Stress simulation passed',
      });

      const evalRec: MindRewardEvaluationRecord = {
        id: 'MRE-STRICT-889',
        mindId: 'EMP-005',
        sourceType: 'CLOSED_TRADE',
        sourceRefId: 'TRD-STRICT-1',
        weightVersionId: 'MWV-EMP-005-V889',
        evaluationMode: 'SHADOW',
        rewardPoints: 4.0,
        penaltyPoints: 0.5,
        netScore: 3.5,
        outcomePnl: 185.0,
        regimeLabel: 'TREND_EXPANSION_BULL',
        metrics: { profitFactor: 2.6 },
        reason: 'Strong win',
        createdAt: '2026-12-17T09:10:00.000Z',
      };
      insertRewardEvaluation(evalRec);

      const cmpRec: MindShadowComparisonRecord = {
        id: 'MSC-STRICT-889',
        mindId: 'EMP-005',
        cycleOrTradeId: 'CYC-STRICT-889',
        activeVersionId: 'MWV-EMP-005-V888',
        shadowVersionId: 'MWV-EMP-005-V889',
        activeDecision: 'BUY',
        shadowDecision: 'BUY',
        diverged: false,
        activeConfidence: 78,
        shadowConfidence: 82,
        simulatedPnlDelta: 12.5,
        details: { spread: 0.2 },
        createdAt: '2026-12-17T09:12:00.000Z',
      };
      insertShadowComparison(cmpRec);

      // Promote candidate -> archives V888, activates V889, queues MIND_WEIGHT_PROMOTED
      const promoted = promoteWeightVersionTransactional({
        mindId: 'EMP-005',
        candidateVersionId: 'MWV-EMP-005-V889',
        mgr003Cleared: true,
        mgr004Cleared: true,
        promotedBy: 'MGR-001',
        promotedAt: '2026-12-17T09:20:00.000Z',
      });
      expect(promoted.status).toBe('ACTIVE');

      // Rollback to V888 -> marks V889 ROLLED_BACK, restores V888 ACTIVE, queues MIND_WEIGHT_ROLLED_BACK
      const rolledBack = rollbackWeightVersionTransactional({
        mindId: 'EMP-005',
        currentActiveVersionId: 'MWV-EMP-005-V889',
        targetVersionId: 'MWV-EMP-005-V888',
        reason: 'Post-promotion verification rollback',
        actorId: 'CEO-001',
        nowIso: '2026-12-17T09:25:00.000Z',
      });
      expect(rolledBack.status).toBe('ACTIVE');

      saveMindLearningMemory('EMP-005', 'REGIME_BIAS', 'LONDON_OPEN', { weight: 1.12, samples: 40 });

      // Drain all outbox events into strict schema PG simulator
      const outboxRes = await processMindSyncOutbox(strictPool, db, 100);
      expect(outboxRes.failed).toBe(0);
      expect(outboxRes.processed).toBeGreaterThanOrEqual(8);

      // Verify strict PG state mirrors exact final invariant: V888 ACTIVE, V889 ROLLED_BACK, zero duplicate ACTIVE
      const pgV888 = pgState.rows.pg_mind_weight_versions.find((r) => r.id === 'MWV-EMP-005-V888');
      const pgV889 = pgState.rows.pg_mind_weight_versions.find((r) => r.id === 'MWV-EMP-005-V889');
      expect(pgV888?.status).toBe('ACTIVE');
      expect(pgV889?.status).toBe('ROLLED_BACK');
      expect(pgState.rows.pg_mind_stress_simulations.some((r) => r.id === 'STRESS-STRICT-889')).toBe(true);
      expect(pgState.rows.pg_mind_reward_evaluations.some((r) => r.id === 'MRE-STRICT-889')).toBe(true);
      expect(pgState.rows.pg_mind_shadow_comparisons.some((r) => r.id === 'MSC-STRICT-889')).toBe(true);
      expect(pgState.rows.pg_mind_learning_memory.some((r) => r.mind_id === 'EMP-005' && r.memory_key === 'LONDON_OPEN')).toBe(true);
      expect(pgState.rows.pg_mind_sync_state.some((r) => r.state_key === 'MIND_LEARNING_WATERMARK')).toBe(true);

      // Hydrate into a fresh empty SQLite instance and verify full round-trip fidelity across all tables including learning memory
      const hydrated = await hydrateMindLearningFromPostgres(strictPool, isolatedSqlite);
      expect(hydrated.hydrated).toBe(true);
      expect(hydrated.counts.stressSimulations).toBeGreaterThanOrEqual(1);
      expect(hydrated.counts.weightVersions).toBeGreaterThanOrEqual(2);
      expect(hydrated.counts.rewardEvaluations).toBeGreaterThanOrEqual(1);
      expect(hydrated.counts.shadowComparisons).toBeGreaterThanOrEqual(1);
      expect(hydrated.counts.learningMemory).toBeGreaterThanOrEqual(1);

      const memInFreshSqlite = getMindLearningMemory('EMP-005', 'REGIME_BIAS', 'LONDON_OPEN', isolatedSqlite);
      expect(memInFreshSqlite?.memoryValue.weight).toBe(1.12);

      isolatedSqlite.close();
    });

    it('verifies direct SQLite helpers for weight, stress, reward, and comparison queries', () => {
      ensureMindLearningSqliteSchema();
      expect(getWeightVersionById('MWV-EMP-005-V888')).not.toBeNull();
      expect(getStressSimulationById('STRESS-STRICT-889')?.passed).toBe(true);
      expect(listStressSimulations('EMP-005', 'MWV-EMP-005-V889').length).toBeGreaterThanOrEqual(1);
      expect(listRewardEvaluations('EMP-005', 10, 'SHADOW').length).toBeGreaterThanOrEqual(1);
      expect(listShadowComparisons('EMP-005', 10).length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('3. Outbox Ordering, Non-Regression, Missing-FK Retry & Concurrency Guarantees', () => {
    it('prevents delayed SHADOW/STRESS_PASSED outbox events from regressing an already-ACTIVE PG version', async () => {
      const pgState = createStrictPgState('full');
      const strictPool = createStrictSchemaPostgresPool(pgState);

      // PG already holds V50 as ACTIVE
      pgState.rows.pg_mind_weight_versions.push({
        id: 'MWV-MGR-001-V50',
        mind_id: 'MGR-001',
        version_number: 50,
        parent_version_id: null,
        status: 'ACTIVE',
        weights_json: { strictness: 0.7 },
        bounds_json: {},
        reward_score_at_save: 3.1,
        last_stress_sim_id: null,
        mgr003_cleared: true,
        mgr004_cleared: true,
        sha256_hash: 'hash_v50',
        change_reason: 'Already promoted directly',
        promoted_by: 'CEO-001',
        created_at: '2026-12-17T10:00:00.000Z',
        promoted_at: '2026-12-17T10:05:00.000Z',
      });

      testDb.exec(`
        CREATE TABLE IF NOT EXISTS pg_mind_sync_outbox (
          id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          aggregate_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          attempts INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          created_at TEXT NOT NULL,
          processed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS pg_mind_sync_state (
          id TEXT PRIMARY KEY,
          state_key TEXT NOT NULL UNIQUE,
          last_synced_at TEXT NOT NULL,
          sync_metadata TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      // Delayed outbox events arrive from initial SHADOW save + intermediate STRESS_PASSED update
      queueMindSyncOutbox(
        'MIND_WEIGHT_VERSION_SAVED',
        'MWV-MGR-001-V50',
        {
          id: 'MWV-MGR-001-V50',
          mindId: 'MGR-001',
          versionNumber: 50,
          status: 'SHADOW',
          weights: { strictness: 0.7 },
          bounds: {},
          createdAt: '2026-12-17T10:00:00.000Z',
        },
        testDb
      );
      queueMindSyncOutbox(
        'MIND_WEIGHT_STATUS_UPDATED',
        'MWV-MGR-001-V50',
        {
          id: 'MWV-MGR-001-V50',
          status: 'STRESS_PASSED',
          mgr003Cleared: true,
        },
        testDb
      );

      const res = await processMindSyncOutbox(strictPool, testDb, 10);
      expect(res.processed).toBe(2);
      expect(res.failed).toBe(0);

      // Status in PostgreSQL MUST remain ACTIVE (never regressed to SHADOW or STRESS_PASSED!)
      const pgRow = pgState.rows.pg_mind_weight_versions.find((r) => r.id === 'MWV-MGR-001-V50');
      expect(pgRow?.status).toBe('ACTIVE');
    });

    it('keeps MIND_SHADOW_CMP_SAVED PENDING for retry when parent weight versions are missing in PG (never silently dropped)', async () => {
      const pgState = createStrictPgState('full');
      const strictPool = createStrictSchemaPostgresPool(pgState);

      const orphanTestDb = new Database(':memory:');
      // Intentionally do NOT insert weight versions into orphanTestDb or PG so ensureWeightVersionInPg returns null

      queueMindSyncOutbox(
        'MIND_SHADOW_CMP_SAVED',
        'MSC-ORPHAN-1',
        {
          id: 'MSC-ORPHAN-1',
          mindId: 'EMP-005',
          cycleOrTradeId: 'CYC-1',
          activeVersionId: 'MISSING-ACTIVE-V1',
          shadowVersionId: 'MISSING-SHADOW-V2',
          activeDecision: 'WAIT',
          shadowDecision: 'BUY',
          diverged: true,
          details: {},
          createdAt: '2026-12-17T10:00:00.000Z',
        },
        orphanTestDb
      );

      const res = await processMindSyncOutbox(strictPool, orphanTestDb, 10);
      expect(res.processed).toBe(0);
      expect(res.failed).toBe(1);

      const stats = getMindSyncOutboxStats(orphanTestDb);
      expect(stats.pending).toBe(1);
      expect(stats.processed).toBe(0);

      const row = orphanTestDb.prepare(`SELECT status, attempts, error_message FROM pg_mind_sync_outbox`).get() as {
        status: string;
        attempts: number;
        error_message: string;
      };
      expect(row.status).toBe('PENDING');
      expect(row.attempts).toBe(1);
      expect(row.error_message).toContain('PG_OUTBOX_SHADOW_CMP_VERSION_MISSING');
      orphanTestDb.close();
    });

    it('serializes concurrent processMindSyncOutbox calls so pending events execute exactly once without duplicates', async () => {
      const pgState = createStrictPgState('full');
      const strictPool = createStrictSchemaPostgresPool(pgState);

      saveMindLearningMemory('EMP-006', 'SWEEP_THRESHOLD', 'ASIA', { tolerance: 0.0007 }, testDb);
      saveMindLearningMemory('EMP-007', 'STOP_BUFFER', 'VOL_HIGH', { atrMult: 1.6 }, testDb);

      const [r1, r2] = await Promise.all([
        processMindSyncOutbox(strictPool, testDb, 10),
        processMindSyncOutbox(strictPool, testDb, 10),
      ]);

      expect(r1.processed + r2.processed).toBe(2);
      expect(r1.failed + r2.failed).toBe(0);
      expect(pgState.rows.pg_mind_learning_memory).toHaveLength(2);
      expect(pgState.rows.pg_mind_sync_outbox).toHaveLength(2);

      const stats = getMindSyncOutboxStats(testDb);
      expect(stats.pending).toBe(0);
      expect(stats.processed).toBe(2);
    });

    it('marks outbox status FAILED only after 5 failed retry attempts and supports pushMindLearningToPostgres drain', async () => {
      testDb.exec(`
        CREATE TABLE IF NOT EXISTS pg_mind_sync_outbox (
          id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          aggregate_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          attempts INTEGER NOT NULL DEFAULT 4,
          error_message TEXT,
          created_at TEXT NOT NULL,
          processed_at TEXT
        );
      `);

      testDb.prepare(`
        INSERT INTO pg_mind_sync_outbox (id, event_type, aggregate_id, payload_json, status, attempts, created_at)
        VALUES ('OUTBOX-FAIL-5', 'MIND_WEIGHT_VERSION_SAVED', 'VER-FAIL', '{}', 'PENDING', 4, datetime('now'))
      `).run();

      const failingPool = {
        query: async () => {
          throw new Error('ECONNREFUSED: PostgreSQL unavailable');
        },
      } as unknown as Pool;

      const result = await processMindSyncOutbox(failingPool, testDb, 10);
      expect(result.failed).toBe(1);

      const row = testDb.prepare(`SELECT attempts, status FROM pg_mind_sync_outbox WHERE id = 'OUTBOX-FAIL-5'`).get() as {
        attempts: number;
        status: string;
      };
      expect(row.attempts).toBe(5);
      expect(row.status).toBe('FAILED');
    });
  });

  describe('4. Fail-Fast Data Integrity & Memory Lookup Verification', () => {
    it('upserts and lists mind learning memory cleanly', () => {
      const m1 = saveMindLearningMemory('EMP-005', 'ROLLING_SHARPE', 'WINDOW_30D', { sharpe: 2.1 }, testDb);
      const m2 = saveMindLearningMemory('EMP-005', 'ROLLING_SHARPE', 'WINDOW_30D', { sharpe: 2.4 }, testDb);
      expect(m2.id).toBe(m1.id);
      expect(getMindLearningMemory('EMP-005', 'ROLLING_SHARPE', 'WINDOW_30D', testDb)?.memoryValue.sharpe).toBe(2.4);
      expect(listMindLearningMemory('EMP-005', undefined, testDb)).toHaveLength(1);
    });

    it('detects duplicate ACTIVE, orphan last_stress_sim_id, and illegal/NULL statuses without mutating rows', () => {
      testDb.exec(`
        CREATE TABLE pg_mind_stress_simulations (id TEXT PRIMARY KEY);
        CREATE TABLE pg_mind_weight_versions (
          id TEXT PRIMARY KEY,
          mind_id TEXT NOT NULL,
          version_number INTEGER NOT NULL,
          status TEXT,
          last_stress_sim_id TEXT,
          created_at TEXT NOT NULL
        );
      `);

      testDb.prepare(`INSERT INTO pg_mind_stress_simulations VALUES ('STRESS-OK')`).run();
      testDb.prepare(`
        INSERT INTO pg_mind_weight_versions VALUES
        ('V1', 'EMP-005', 1, 'ACTIVE', 'STRESS-OK', '2026-12-16T10:00:00Z'),
        ('V2', 'EMP-005', 2, 'ACTIVE', 'STRESS-ORPHAN', '2026-12-16T11:00:00Z'),
        ('V3', 'EMP-006', 1, NULL, NULL, '2026-12-16T11:05:00Z'),
        ('V4', 'EMP-006', 2, '  ', NULL, '2026-12-16T11:06:00Z'),
        ('V5', 'EMP-007', 1, 'UNKNOWN_BAD', NULL, '2026-12-16T11:07:00Z');
      `).run();

      const dups = testDb.prepare(`
        SELECT mind_id, COUNT(*) AS cnt
        FROM pg_mind_weight_versions
        WHERE status = 'ACTIVE'
        GROUP BY mind_id
        HAVING COUNT(*) > 1
      `).all() as Array<{ mind_id: string; cnt: number }>;
      expect(dups).toEqual([{ mind_id: 'EMP-005', cnt: 2 }]);

      const orphans = testDb.prepare(`
        SELECT id FROM pg_mind_weight_versions w
        WHERE w.last_stress_sim_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM pg_mind_stress_simulations s WHERE s.id = w.last_stress_sim_id)
      `).all() as Array<{ id: string }>;
      expect(orphans).toEqual([{ id: 'V2' }]);

      const badStatuses = testDb.prepare(`
        SELECT id FROM pg_mind_weight_versions
        WHERE status IS NULL
           OR trim(status) = ''
           OR status NOT IN ('SHADOW', 'STRESS_PASSED', 'ACTIVE', 'ARCHIVED', 'ROLLED_BACK', 'REJECTED')
      `).all() as Array<{ id: string }>;
      expect(badStatuses.map((r) => r.id)).toEqual(['V3', 'V4', 'V5']);
    });

    it('pushes all local records including learning memory via pushMindLearningToPostgres against strict PG Pool', async () => {
      const isolatedSqlite = new Database(':memory:');
      const pgState = createStrictPgState('full');
      const strictPool = createStrictSchemaPostgresPool(pgState);

      saveMindLearningMemory('CEO-001', 'REGIME_MAP', 'LONDON', { bias: 'DEFENSIVE' }, isolatedSqlite);
      const res = await pushMindLearningToPostgres(strictPool, isolatedSqlite);
      expect(res.pushed).toBe(true);
      expect(res.counts.learningMemory).toBe(1);
      expect(pgState.rows.pg_mind_learning_memory).toHaveLength(1);
      isolatedSqlite.close();
    });
  });
});
