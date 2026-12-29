import crypto from 'crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Pool } from 'pg';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import {
  getActiveMindWeights,
  getFastActiveWeightsSnapshot,
  invalidateMindWeightsCache,
} from '../../engines/mindShadowLearningEngine.ts';
import {
  ensureMindLearningSqliteSchema,
  getLearningErrorDiagnostics,
  hydrateMindLearningFromPostgres,
  insertShadowComparison,
  insertStressSimulation,
  insertWeightVersion,
  pushMindLearningToPostgres,
  registerMindLearningPostgresPoolProvider,
  updateWeightVersionStatus,
} from '../mindLearningPostgres.ts';
import zlib from 'node:zlib';
import {
  EXTENDED_SNAPSHOT_KEY,
  getPersistenceStatus,
  hydrateExtendedSqliteSnapshotFromPostgres,
  hydrateFromPostgresOnDemand,
  isPostgresConfigured,
  pushExtendedSqliteSnapshotToPostgres,
  pushInstitutionSnapshotToPostgres,
} from '../postgresStore.ts';

interface MockPgState {
  pg_institution_users: Array<Record<string, unknown>>;
  pg_user_sessions: Array<Record<string, unknown>>;
  pg_user_workspace_state: Array<Record<string, unknown>>;
  pg_institution_transactions: Array<Record<string, unknown>>;
  pg_trading_sessions: Array<Record<string, unknown>>;
  pg_trading_session_operations: Array<Record<string, unknown>>;
  pg_trading_session_reports: Array<Record<string, unknown>>;
  pg_institution_snapshots: Array<Record<string, unknown>>;
  pg_accounts: Array<Record<string, unknown>>;
  pg_strategies: Array<Record<string, unknown>>;
  pg_strategy_versions: Array<Record<string, unknown>>;
  pg_opportunities: Array<Record<string, unknown>>;
  pg_positions: Array<Record<string, unknown>>;
  pg_orders: Array<Record<string, unknown>>;
  pg_autonomous_cycles: Array<Record<string, unknown>>;
  pg_decisions: Array<Record<string, unknown>>;
  pg_market_data: Array<Record<string, unknown>>;
  pg_risk_profiles: Array<Record<string, unknown>>;
  pg_risk_events: Array<Record<string, unknown>>;
  pg_audit_logs: Array<Record<string, unknown>>;
  pg_system_events: Array<Record<string, unknown>>;
  pg_mind_stress_simulations: Array<Record<string, unknown>>;
  pg_mind_weight_versions: Array<Record<string, unknown>>;
  pg_mind_reward_evaluations: Array<Record<string, unknown>>;
  pg_mind_shadow_comparisons: Array<Record<string, unknown>>;
  pg_mind_learning_memory: Array<Record<string, unknown>>;
  pg_mind_validation_runs: Array<Record<string, unknown>>;
  pg_mind_challenger_reviews: Array<Record<string, unknown>>;
  pg_mind_drift_events: Array<Record<string, unknown>>;
}

function createEmptyMockState(): MockPgState {
  return {
    pg_institution_users: [],
    pg_user_sessions: [],
    pg_user_workspace_state: [],
    pg_institution_transactions: [],
    pg_trading_sessions: [],
    pg_trading_session_operations: [],
    pg_trading_session_reports: [],
    pg_institution_snapshots: [],
    pg_accounts: [],
    pg_strategies: [],
    pg_strategy_versions: [],
    pg_opportunities: [],
    pg_positions: [],
    pg_orders: [],
    pg_autonomous_cycles: [],
    pg_decisions: [],
    pg_market_data: [],
    pg_risk_profiles: [],
    pg_risk_events: [],
    pg_audit_logs: [],
    pg_system_events: [],
    pg_mind_stress_simulations: [],
    pg_mind_weight_versions: [],
    pg_mind_reward_evaluations: [],
    pg_mind_shadow_comparisons: [],
    pg_mind_learning_memory: [],
    pg_mind_validation_runs: [],
    pg_mind_challenger_reviews: [],
    pg_mind_drift_events: [],
  };
}

function createMockPool(state: MockPgState): Pool {
  const query = async (sql: string, params: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>> }> => {
    const clean = sql.replace(/\s+/g, ' ').trim();

    if (/^SELECT \* FROM ([a-z_]+)/i.test(clean)) {
      const m = clean.match(/^SELECT \* FROM ([a-z_]+)/i);
      const table = m![1] as keyof MockPgState;
      let rows = [...(state[table] || [])];
      if (table === 'pg_audit_logs') {
        rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || Number(a.source_seq) - Number(b.source_seq));
      } else if (table === 'pg_mind_weight_versions') {
        rows.sort((a, b) => String(a.mind_id).localeCompare(String(b.mind_id)) || Number(a.version_number) - Number(b.version_number));
      } else if (table === 'pg_market_data') {
        rows.sort((a, b) => Number(b.ts) - Number(a.ts));
      }
      return { rows };
    }

    const snapSelectMatch = clean.match(/^SELECT (?:left\(\s*payload_json\s*,\s*(\d+)\s*\)\s+AS\s+)?payload_json FROM pg_institution_snapshots/i);
    if (snapSelectMatch) {
      const prefixLen = snapSelectMatch[1] ? Number(snapSelectMatch[1]) : null;
      const keyMatch = clean.match(/snapshot_key\s*=\s*'([^']+)'/i);
      const targetKey = keyMatch ? keyMatch[1] : String(params[0] ?? 'CORE_STATE');
      const row = state.pg_institution_snapshots.find((r) => r.snapshot_key === targetKey);
      if (!row) return { rows: [] };
      if (prefixLen !== null && typeof row.payload_json === 'string') {
        return { rows: [{ ...row, payload_json: row.payload_json.slice(0, prefixLen) }] };
      }
      return { rows: [row] };
    }

    if (/SELECT id, status, promoted_by, promoted_at, created_at FROM pg_mind_weight_versions/i.test(clean)) {
      const [mindId, verNum] = params;
      const found = state.pg_mind_weight_versions.find(
        (r) => r.mind_id === mindId && Number(r.version_number) === Number(verNum)
      );
      return { rows: found ? [found] : [] };
    }

    if (/SELECT id, version_number, promoted_at, created_at FROM pg_mind_weight_versions/i.test(clean)) {
      const [mindId, excludeId] = params;
      const found = state.pg_mind_weight_versions.find(
        (r) => r.mind_id === mindId && r.status === 'ACTIVE' && r.id !== excludeId
      );
      return { rows: found ? [found] : [] };
    }

    if (/^UPDATE pg_mind_weight_versions SET status = 'ARCHIVED'/i.test(clean)) {
      const [id] = params;
      for (const r of state.pg_mind_weight_versions) {
        if (r.id === id && r.status === 'ACTIVE') {
          r.status = 'ARCHIVED';
          r.lifecycle_state = 'ARCHIVED';
        }
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_institution_snapshots/i.test(clean)) {
      const hasExplicitKey = params.length >= 3;
      const snapshotKey = hasExplicitKey ? String(params[0]) : 'CORE_STATE';
      const payloadJson = hasExplicitKey ? params[1] : params[0];
      const updatedAt = hasExplicitKey ? params[2] : params[1];
      const idx = state.pg_institution_snapshots.findIndex((r) => r.snapshot_key === snapshotKey);
      const rec = { snapshot_key: snapshotKey, payload_json: payloadJson, updated_at: updatedAt };
      if (idx >= 0) state.pg_institution_snapshots[idx] = rec;
      else state.pg_institution_snapshots.push(rec);
      return { rows: [] };
    }

    if (/^INSERT INTO pg_accounts/i.test(clean)) {
      const [
        id, label, account_type, broker_name, currency, balance, equity,
        used_margin, available_margin, margin_level, daily_pnl, current_drawdown,
        max_drawdown, connection_status, is_demo, updated_at,
      ] = params;
      const rec = {
        id, label, account_type, broker_name, currency, balance, equity,
        used_margin, available_margin, margin_level, daily_pnl, current_drawdown,
        max_drawdown, connection_status, is_demo, updated_at,
      };
      const existing = state.pg_accounts.find((r) => r.id === id);
      if (!existing) {
        state.pg_accounts.push(rec);
      } else {
        const pgIsSeed = existing.account_type === 'UNLINKED' && existing.connection_status === 'NOT_CONNECTED' && existing.balance === null;
        const incomingIsSeed = account_type === 'UNLINKED' && connection_status === 'NOT_CONNECTED' && balance === null;
        if (pgIsSeed || (!incomingIsSeed && String(updated_at) >= String(existing.updated_at))) {
          Object.assign(existing, rec);
        }
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_risk_profiles/i.test(clean)) {
      const [
        id, name, max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct,
        max_open_lots, min_margin_level_pct, broker_contract_size, broker_tick_size,
        broker_tick_value, broker_leverage, broker_min_lot, broker_lot_step, broker_max_lot,
        halted, halt_reason, updated_by, updated_at,
      ] = params;
      const rec = {
        id, name, max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct,
        max_open_lots, min_margin_level_pct, broker_contract_size, broker_tick_size,
        broker_tick_value, broker_leverage, broker_min_lot, broker_lot_step, broker_max_lot,
        halted, halt_reason, updated_by, updated_at,
      };
      const existing = state.pg_risk_profiles.find((r) => r.id === id);
      if (!existing) {
        state.pg_risk_profiles.push(rec);
      } else {
        const pgIsSeed = existing.broker_contract_size === null && existing.updated_by === null;
        const incomingIsSeed = broker_contract_size === null && updated_by === null;
        if (pgIsSeed || (!incomingIsSeed && String(updated_at) >= String(existing.updated_at))) {
          Object.assign(existing, rec);
        }
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_strategies/i.test(clean)) {
      const [
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status,
        demo_status, hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
        trade_management, no_trade_conditions, risk_notes, params_json, current_version,
        created_at, updated_at,
      ] = params;
      const rec = {
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status,
        demo_status, hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
        trade_management, no_trade_conditions, risk_notes, params_json, current_version,
        created_at, updated_at,
      };
      const existing = state.pg_strategies.find((r) => r.id === id);
      if (!existing) {
        state.pg_strategies.push(rec);
      } else {
        const pgIsSeed = existing.status === 'DRAFT' && existing.backtest_status === 'NOT_RUN' && existing.oos_status === 'NOT_RUN' && existing.demo_status === 'NOT_RUN';
        const incomingIsSeed = status === 'DRAFT' && backtest_status === 'NOT_RUN' && oos_status === 'NOT_RUN' && demo_status === 'NOT_RUN';
        if (pgIsSeed || (!incomingIsSeed && String(updated_at) >= String(existing.updated_at))) {
          Object.assign(existing, rec);
        }
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_market_data/i.test(clean)) {
      const [syms, tfs, tss, opens, highs, lows, closes, vols, spreads, srcs, demos] = params as Array<unknown[]>;
      const batchKeys = new Set<string>();
      for (let i = 0; i < syms.length; i++) {
        const batchKey = `${syms[i]}|${tfs[i]}|${Number(tss[i])}|${srcs[i]}`;
        if (batchKeys.has(batchKey)) {
          throw new Error('ON CONFLICT DO UPDATE command cannot affect row a second time');
        }
        batchKeys.add(batchKey);
        const keyMatch = (r: Record<string, unknown>) =>
          r.symbol === syms[i] && r.timeframe === tfs[i] && Number(r.ts) === Number(tss[i]) && r.data_source === srcs[i];
        const existing = state.pg_market_data.find(keyMatch);
        if (!existing) {
          state.pg_market_data.push({
            symbol: syms[i], timeframe: tfs[i], ts: tss[i], open: opens[i], high: highs[i],
            low: lows[i], close: closes[i], volume: vols[i], spread: spreads[i],
            data_source: srcs[i], is_demo: demos[i],
          });
        } else {
          existing.high = Math.max(Number(existing.high), Number(highs[i]));
          existing.low = Math.min(Number(existing.low), Number(lows[i]));
          existing.close = closes[i];
          existing.volume = Math.max(Number(existing.volume ?? 0), Number(vols[i] ?? 0));
          existing.spread = spreads[i] ?? existing.spread;
        }
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_audit_logs/i.test(clean)) {
      const [hashes, seqs, actors, roles, actions, tTypes, tIds, details, prevs, createds] = params as Array<unknown[]>;
      for (let i = 0; i < hashes.length; i++) {
        if (!state.pg_audit_logs.some((r) => r.record_hash === hashes[i])) {
          state.pg_audit_logs.push({
            record_hash: hashes[i], source_seq: seqs[i], actor_id: actors[i], actor_role: roles[i],
            action: actions[i], target_type: tTypes[i], target_id: tIds[i], details_json: details[i],
            prev_hash: prevs[i], created_at: createds[i],
          });
        }
      }
      return { rows: [] };
    }

    if (/^SELECT id FROM pg_mind_weight_versions WHERE id = \$1 LIMIT 1/i.test(clean)) {
      const [id] = params;
      const found = state.pg_mind_weight_versions.find((r) => r.id === id);
      return { rows: found ? [{ id: found.id }] : [] };
    }

    if (/^SELECT id FROM pg_mind_weight_versions WHERE mind_id = \$1 AND version_number = \$2 LIMIT 1/i.test(clean)) {
      const [mindId, ver] = params;
      const found = state.pg_mind_weight_versions.find(
        (r) => r.mind_id === mindId && Number(r.version_number) === Number(ver)
      );
      return { rows: found ? [{ id: found.id }] : [] };
    }

    if (/^SELECT id FROM pg_mind_weight_versions WHERE mind_id = \$1 AND status = 'ACTIVE' LIMIT 1/i.test(clean)) {
      const [mindId] = params;
      const found = state.pg_mind_weight_versions.find(
        (r) => r.mind_id === mindId && r.status === 'ACTIVE'
      );
      return { rows: found ? [{ id: found.id }] : [] };
    }

    if (/^SELECT id, status, promoted_by, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = \$1 AND version_number = \$2 LIMIT 1/i.test(clean)) {
      const [mindId, ver] = params;
      const found = state.pg_mind_weight_versions.find(
        (r) => r.mind_id === mindId && Number(r.version_number) === Number(ver)
      );
      return { rows: found ? [found] : [] };
    }

    if (/^SELECT id, version_number, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = \$1 AND status = 'ACTIVE' AND id != \$2 LIMIT 1/i.test(clean)) {
      const [mindId, exclId] = params;
      const found = state.pg_mind_weight_versions.find(
        (r) => r.mind_id === mindId && r.status === 'ACTIVE' && r.id !== exclId
      );
      return { rows: found ? [found] : [] };
    }

    if (/^SELECT id FROM pg_mind_stress_simulations/i.test(clean)) {
      return { rows: state.pg_mind_stress_simulations.map((r) => ({ id: r.id })) };
    }

    if (/^SELECT 1 FROM pg_mind_stress_simulations WHERE id = \$1 LIMIT 1/i.test(clean)) {
      const [id] = params;
      const found = state.pg_mind_stress_simulations.some((r) => r.id === id);
      return { rows: found ? [{ '?column?': 1 }] : [] };
    }

    if (/^INSERT INTO pg_mind_stress_simulations/i.test(clean)) {
      const [
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, provenance, details_json, created_at,
      ] = params;
      if (!state.pg_mind_stress_simulations.some((r) => r.id === id)) {
        state.pg_mind_stress_simulations.push({
          id,
          mind_id,
          candidate_version_id,
          scenario_code,
          scenario_label,
          passed,
          worst_drawdown_pct,
          worst_loss_usd,
          risk_cap_breached,
          cost_multiplier,
          provenance,
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at: new Date(String(created_at)),
        });
      }
      return { rows: [] };
    }

    if (/^UPDATE pg_mind_weight_versions SET status = \$1, lifecycle_state = \$2/i.test(clean)) {
      let status: unknown;
      let lifecycle_state: unknown;
      let validation_run_id: unknown;
      let challenger_verdict: unknown;
      let challenger_run_id: unknown;
      let drift_state: unknown;
      let last_stress_sim_id: unknown;
      let mgr003_cleared: unknown;
      let mgr004_cleared: unknown;
      let promoted_by: unknown;
      let promoted_at: unknown;
      let change_reason: unknown;
      let id: unknown;

      if (params.length >= 15) {
        [
          status, lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id,
          drift_state, last_stress_sim_id, mgr003_cleared, mgr004_cleared,
          /* is_frozen */ , /* frozen_at */ , promoted_by, promoted_at, change_reason, id,
        ] = params;
      } else {
        [
          status, lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id,
          drift_state, last_stress_sim_id, mgr003_cleared, mgr004_cleared,
          promoted_by, promoted_at, change_reason, id,
        ] = params;
      }
      if (
        last_stress_sim_id !== null &&
        last_stress_sim_id !== undefined &&
        !state.pg_mind_stress_simulations.some((r) => r.id === last_stress_sim_id)
      ) {
        throw new Error(
          'insert or update on table "pg_mind_weight_versions" violates foreign key constraint "pg_mind_weight_versions_last_stress_sim_id_fkey"'
        );
      }
      const existing = state.pg_mind_weight_versions.find((r) => r.id === id);
      if (existing) {
        Object.assign(existing, {
          status,
          lifecycle_state,
          validation_run_id,
          challenger_verdict,
          challenger_run_id,
          drift_state,
          last_stress_sim_id,
          mgr003_cleared,
          mgr004_cleared,
          promoted_by,
          promoted_at: promoted_at ? new Date(String(promoted_at)) : null,
          change_reason,
        });
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_mind_weight_versions/i.test(clean)) {
      let id: unknown;
      let mind_id: unknown;
      let version_number: unknown;
      let parent_version_id: unknown;
      let status: unknown;
      let lifecycle_state: unknown;
      let validation_run_id: unknown;
      let challenger_verdict: unknown;
      let challenger_run_id: unknown;
      let drift_state: unknown;
      let provenance: unknown;
      let weights_json: unknown;
      let bounds_json: unknown;
      let reward_score_at_save: unknown;
      let last_stress_sim_id: unknown;
      let mgr003_cleared: unknown;
      let mgr004_cleared: unknown;
      let sha256_hash: unknown;
      let change_reason: unknown;
      let promoted_by: unknown;
      let created_at: unknown;
      let promoted_at: unknown;

      if (clean.includes("'ARCHIVED'") && params.length >= 23) {
        [
          id, mind_id, version_number, parent_version_id,
          validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, /* is_frozen/frozen_at/targets */ , , ,
          sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
        status = 'ARCHIVED';
        lifecycle_state = 'ARCHIVED';
      } else if (clean.includes("'ARCHIVED'") && params.length === 20) {
        [
          id, mind_id, version_number, parent_version_id,
          validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
        status = 'ARCHIVED';
        lifecycle_state = 'ARCHIVED';
      } else if (params.length >= 26) {
        [
          id, mind_id, version_number, parent_version_id, status,
          lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, /* is_frozen */ , /* frozen_at */ , /* targets */ , ,
          sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
      } else {
        [
          id, mind_id, version_number, parent_version_id, status,
          lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        ] = params;
      }

      if (
        last_stress_sim_id !== null &&
        last_stress_sim_id !== undefined &&
        !state.pg_mind_stress_simulations.some((r) => r.id === last_stress_sim_id)
      ) {
        throw new Error(
          'insert or update on table "pg_mind_weight_versions" violates foreign key constraint "pg_mind_weight_versions_last_stress_sim_id_fkey"'
        );
      }

      if (!state.pg_mind_weight_versions.some((r) => r.id === id)) {
        state.pg_mind_weight_versions.push({
          id, mind_id, version_number, parent_version_id,
          status,
          lifecycle_state,
          validation_run_id,
          challenger_verdict,
          challenger_run_id,
          drift_state,
          provenance,
          weights_json: typeof weights_json === 'string' ? JSON.parse(weights_json) : weights_json,
          bounds_json: typeof bounds_json === 'string' ? JSON.parse(bounds_json) : bounds_json,
          reward_score_at_save, last_stress_sim_id, mgr003_cleared, mgr004_cleared,
          sha256_hash, change_reason, promoted_by,
          created_at: new Date(String(created_at)),
          promoted_at: promoted_at ? new Date(String(promoted_at)) : null,
        });
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_mind_sync_outbox/i.test(clean) || /^UPDATE pg_mind_sync_outbox/i.test(clean) || /^SELECT .* FROM pg_mind_sync_outbox/i.test(clean) || /^INSERT INTO pg_mind_sync_state/i.test(clean)) {
      return { rows: [] };
    }

    if (/^INSERT INTO pg_positions/i.test(clean)) {
      const [
        id, account_id, symbol, direction, lots, open_price, stop_loss, take_profit,
        unrealized_pnl, status, opened_at, user_id, close_price, realized_pnl,
        commission, spread, margin_used, price_source, trading_session_id, notes, closed_at,
      ] = params;
      const existing = state.pg_positions.find((r) => r.id === id);
      if (!existing) {
        state.pg_positions.push({
          id, account_id, symbol, direction, lots, open_price, stop_loss, take_profit,
          unrealized_pnl, status, opened_at, user_id, close_price, realized_pnl,
          commission, spread, margin_used, price_source, trading_session_id, notes, closed_at,
        });
      } else if (existing.status !== 'CLOSED' || status === 'CLOSED') {
        Object.assign(existing, { status, close_price, realized_pnl, unrealized_pnl, closed_at });
      }
      return { rows: [] };
    }

    if (/^INSERT INTO pg_mind_shadow_comparisons/i.test(clean)) {
      const [
        id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
        active_decision, shadow_decision, diverged, active_confidence,
        shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json,
        details_json, created_at,
      ] = params;
      const hasActive = state.pg_mind_weight_versions.some((r) => r.id === active_version_id);
      const hasShadow = state.pg_mind_weight_versions.some((r) => r.id === shadow_version_id);
      if (!hasActive || !hasShadow) {
        throw new Error(
          'insert or update on table "pg_mind_shadow_comparisons" violates foreign key constraint "pg_mind_shadow_comparisons_active_version_id_fkey"'
        );
      }
      if (!state.pg_mind_shadow_comparisons.some((r) => r.id === id)) {
        state.pg_mind_shadow_comparisons.push({
          id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
          active_decision, shadow_decision, diverged, active_confidence,
          shadow_confidence, simulated_pnl_delta, provenance,
          counterfactual_details_json: typeof counterfactual_details_json === 'string' ? JSON.parse(counterfactual_details_json) : counterfactual_details_json,
          details_json: typeof details_json === 'string' ? JSON.parse(details_json) : details_json,
          created_at: new Date(String(created_at)),
        });
      }
      return { rows: [] };
    }

    return { rows: [] };
  };

  return {
    query,
    connect: async () => ({
      query,
      release: () => {},
    }),
  } as unknown as Pool;
}

describe('PostgreSQL Hydration & Sync Layer', () => {
  beforeAll(() => {
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  beforeEach(() => {
    invalidateMindWeightsCache();
    db.prepare(`DELETE FROM orders`).run();
    db.prepare(`DELETE FROM positions`).run();
    db.prepare(`DELETE FROM opportunities`).run();
    db.prepare(`DELETE FROM strategy_versions`).run();
    db.prepare(`DELETE FROM strategies`).run();
    db.prepare(`DELETE FROM accounts`).run();
    db.prepare(`DELETE FROM risk_profiles`).run();
    db.prepare(`DELETE FROM risk_events`).run();
    db.prepare(`DELETE FROM autonomous_cycles`).run();
    db.prepare(`DELETE FROM decisions`).run();
    db.prepare(`DELETE FROM market_data`).run();
    db.prepare(`DELETE FROM system_events`).run();
    db.prepare(`DELETE FROM institution_settings`).run();
    db.prepare(`DELETE FROM pg_mind_shadow_comparisons`).run();
    db.prepare(`DELETE FROM pg_mind_reward_evaluations`).run();
    db.prepare(`DELETE FROM pg_mind_weight_versions`).run();
    db.prepare(`DELETE FROM pg_mind_stress_simulations`).run();
    initDatabase();
    ensureMindLearningSqliteSchema();
  });

  it('safely returns hydrated:false when PostgreSQL pool is unavailable (no DATABASE_URL)', async () => {
    const res = await hydrateFromPostgresOnDemand(db, null);
    expect(res.hydrated).toBe(false);
    expect(res.restoredCounts.positions).toBe(0);

    const status = await getPersistenceStatus(db, ':test:');
    expect(status.sqlite.active).toBe(true);
    expect(status.counts.accounts).toBeGreaterThanOrEqual(1);
    expect(status.counts.strategies).toBeGreaterThanOrEqual(2);
  });

  it('replaces fresh boot placeholder seeds (ACC-PRIMARY, DEFAULT-RISK, STRAT-001) with configured PG rows and restores core operational tables', async () => {
    const pgState = createEmptyMockState();
    const olderIso = '2026-01-10T10:00:00.000Z';

    pgState.pg_accounts.push({
      id: 'ACC-PRIMARY',
      label: 'Deriv Demo 50k',
      account_type: 'DERIV_DEMO',
      broker_name: 'Deriv',
      currency: 'USD',
      balance: 50250,
      equity: 50300,
      used_margin: 120,
      available_margin: 50180,
      margin_level: 41916,
      daily_pnl: 250,
      current_drawdown: 0,
      max_drawdown: 0.4,
      connection_status: 'CONNECTED',
      is_demo: 1,
      updated_at: olderIso,
    });

    pgState.pg_risk_profiles.push({
      id: 'DEFAULT-RISK',
      name: 'Configured Risk Policy',
      max_daily_drawdown_pct: 2.0,
      max_total_drawdown_pct: 6.0,
      max_risk_per_trade_pct: 0.5,
      max_open_lots: 2.0,
      min_margin_level_pct: 300.0,
      broker_contract_size: 100,
      broker_tick_size: 0.01,
      broker_tick_value: 1,
      broker_leverage: 100,
      broker_min_lot: 0.01,
      broker_lot_step: 0.01,
      broker_max_lot: 5,
      halted: 0,
      halt_reason: null,
      updated_by: 'ADMIN-01',
      updated_at: olderIso,
    });

    pgState.pg_strategies.push({
      id: 'STRAT-001',
      name: 'اختراق البنية السعرية XAUUSD',
      code: 'XAU-BOS-LIQ-V1',
      status: 'APPROVED',
      market_regime: 'TRENDING',
      timeframe: 'M15',
      backtest_status: 'PASSED',
      oos_status: 'PASSED',
      demo_status: 'PASSED',
      hypothesis: 'H',
      entry_rules: 'E',
      exit_rules: 'X',
      stop_loss_rule: 'SL',
      take_profit_rule: 'TP',
      trade_management: 'TM',
      no_trade_conditions: 'NT',
      risk_notes: 'RN',
      params_json: '{"fastMa":20}',
      current_version: '1.2.0',
      created_at: olderIso,
      updated_at: olderIso,
    });

    pgState.pg_strategy_versions.push({
      id: 'SV-STRAT-001-1.2.0',
      strategy_id: 'STRAT-001',
      version: '1.2.0',
      changelog: 'Restored v1.2',
      params_json: '{"fastMa":20}',
      created_by: 'EMP-005',
      created_at: olderIso,
    });

    pgState.pg_opportunities.push({
      id: 'OPP-PG-1',
      strategy_id: 'STRAT-001',
      symbol: 'XAUUSD',
      timeframe: 'M15',
      direction: 'BUY',
      strategy_conditions: 'OK',
      data_quality: 'GOOD',
      timeframe_alignment: 'ALIGNED',
      execution_cost_estimate: 0.25,
      risk_assessment: 'APPROVED',
      status: 'APPROVED',
      is_demo: 1,
      reviewed_by: 'MGR-003',
      created_at: olderIso,
      updated_at: olderIso,
    });

    pgState.pg_positions.push({
      id: 'POS-PG-1',
      account_id: 'ACC-PRIMARY',
      symbol: 'XAUUSD',
      direction: 'BUY',
      lots: 0.05,
      open_price: 2740.5,
      stop_loss: 2732,
      take_profit: 2758,
      unrealized_pnl: 0,
      status: 'CLOSED',
      opened_at: olderIso,
      user_id: 'USR-1',
      close_price: 2749.5,
      realized_pnl: 45,
      commission: 0.5,
      spread: 0.25,
      margin_used: 137,
      price_source: 'DERIV_WS',
      trading_session_id: null,
      notes: 'Restored trade',
      closed_at: '2026-01-10T11:00:00.000Z',
    });

    pgState.pg_orders.push({
      id: 'ORD-PG-1',
      account_id: 'ACC-PRIMARY',
      opportunity_id: 'OPP-PG-1',
      symbol: 'XAUUSD',
      order_type: 'MARKET',
      direction: 'BUY',
      lots: 0.05,
      requested_price: 2740.5,
      stop_loss: 2732,
      take_profit: 2758,
      status: 'FILLED',
      created_by: 'CEO-001',
      created_at: olderIso,
      filled_price: 2740.5,
      price_source: 'DERIV_WS',
    });

    pgState.pg_autonomous_cycles.push({
      id: 'CYC-PG-1',
      trigger_source: 'SCHEDULER',
      status: 'COMPLETED',
      signal: 'BUY',
      confidence: 82,
      market_price: 2740.5,
      market_regime: 'TRENDING',
      decision_id: 'DEC-PG-1',
      opportunity_id: 'OPP-PG-1',
      leadership_cycle_id: 'LC-1',
      audit_approval_status: 'APPROVED',
      trade_executed: 1,
      trade_position_id: 'POS-PG-1',
      trade_skip_reason: null,
      steps_json: '[]',
      error_message: null,
      duration_ms: 410,
      started_at: olderIso,
      completed_at: olderIso,
    });

    pgState.pg_decisions.push({
      id: 'DEC-PG-1',
      decision_type: 'TRADE_EXECUTION',
      title: 'BUY XAUUSD',
      rationale: 'Aligned trend',
      target_type: 'opportunity',
      target_id: 'OPP-PG-1',
      risk_clearance: 'APPROVED',
      audit_clearance: 'APPROVED',
      issued_by: 'CEO-001',
      created_at: olderIso,
    });

    pgState.pg_market_data.push({
      symbol: 'XAUUSD',
      timeframe: 'M15',
      ts: '1768039200', // node-pg returns BIGINT as string
      open: 2739.1,
      high: 2742.4,
      low: 2738.5,
      close: 2741.8,
      volume: 320,
      spread: 0.25,
      data_source: 'DERIV_WS',
      is_demo: 0,
    });

    pgState.pg_risk_events.push({
      id: 'RE-PG-1',
      event_type: 'RISK_CHECK',
      severity: 'INFO',
      message: 'Margin healthy',
      target_ref: 'POS-PG-1',
      action_taken: 'ALLOW',
      actor_id: 'MGR-003',
      created_at: olderIso,
    });

    pgState.pg_system_events.push({
      id: 'SE-PG-1',
      category: 'SYNC',
      severity: 'INFO',
      title: 'Cloud sync check',
      details: 'Verified',
      actor_id: 'SYSTEM',
      created_at: olderIso,
    });

    const localAuditTail = db
      .prepare(`SELECT record_hash FROM audit_logs ORDER BY id DESC LIMIT 1`)
      .get() as { record_hash: string } | undefined;
    const anchorPrevHash = localAuditTail?.record_hash ?? 'GENESIS_SUPREME_GOLD_AI_V1';

    const hash1 = crypto
      .createHash('sha256')
      .update(`${anchorPrevHash}|SYSTEM|SUPER ADMIN|BOOT_INIT|system|1|${JSON.stringify({ step: 1 })}|2026-01-10T10:00:00.000Z`)
      .digest('hex');
    const hash2 = crypto
      .createHash('sha256')
      .update(`${hash1}|MGR-004|AUDITOR|VERIFY_CHAIN|system|2|${JSON.stringify({ step: 2 })}|2026-01-10T10:05:00.000Z`)
      .digest('hex');
    pgState.pg_audit_logs.push(
      {
        record_hash: hash1,
        source_seq: 1,
        actor_id: 'SYSTEM',
        actor_role: 'SUPER ADMIN',
        action: 'BOOT_INIT',
        target_type: 'system',
        target_id: '1',
        details_json: { step: 1 },
        prev_hash: anchorPrevHash,
        created_at: '2026-01-10T10:00:00.000Z',
      },
      {
        record_hash: hash2,
        source_seq: 2,
        actor_id: 'MGR-004',
        actor_role: 'AUDITOR',
        action: 'VERIFY_CHAIN',
        target_type: 'system',
        target_id: '2',
        details_json: { step: 2 },
        prev_hash: hash1,
        created_at: '2026-01-10T10:05:00.000Z',
      }
    );

    const mockPool = createMockPool(pgState);
    const res = await hydrateFromPostgresOnDemand(db, mockPool);
    expect(res.hydrated).toBe(true);
    expect(res.restoredCounts.accounts).toBe(1);
    expect(res.restoredCounts.riskProfiles).toBe(1);
    expect(res.restoredCounts.strategies).toBe(1);
    expect(res.restoredCounts.strategyVersions).toBe(1);
    expect(res.restoredCounts.opportunities).toBe(1);
    expect(res.restoredCounts.positions).toBe(1);
    expect(res.restoredCounts.orders).toBe(1);
    expect(res.restoredCounts.autonomousCycles).toBe(1);
    expect(res.restoredCounts.decisions).toBe(1);
    expect(res.restoredCounts.marketData).toBe(1);
    expect(res.restoredCounts.riskEvents).toBe(1);
    expect(res.restoredCounts.systemEvents).toBe(1);
    expect(res.restoredCounts.auditLogs).toBe(2);

    const acc = db.prepare(`SELECT account_type, balance, connection_status FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as {
      account_type: string;
      balance: number;
      connection_status: string;
    };
    expect(acc.account_type).toBe('DERIV_DEMO');
    expect(acc.balance).toBe(50250);
    expect(acc.connection_status).toBe('CONNECTED');

    const rp = db.prepare(`SELECT broker_contract_size, updated_by FROM risk_profiles WHERE id = 'DEFAULT-RISK'`).get() as {
      broker_contract_size: number;
      updated_by: string;
    };
    expect(rp.broker_contract_size).toBe(100);
    expect(rp.updated_by).toBe('ADMIN-01');

    const strat = db.prepare(`SELECT status, backtest_status FROM strategies WHERE id = 'STRAT-001'`).get() as {
      status: string;
      backtest_status: string;
    };
    expect(strat.status).toBe('APPROVED');
    expect(strat.backtest_status).toBe('PASSED');

    const audits = db
      .prepare(`SELECT prev_hash, record_hash FROM audit_logs WHERE record_hash IN (?, ?) ORDER BY id ASC`)
      .all(hash1, hash2) as Array<{
      prev_hash: string;
      record_hash: string;
    }>;
    expect(audits).toHaveLength(2);
    expect(audits[0].prev_hash).toBe(anchorPrevHash);
    expect(audits[1].prev_hash).toBe(audits[0].record_hash);
  });

  it('restores pg_mind_* versions (converting PG Date/JSONB types), replaces unused baseline seed, and invalidates active cache', async () => {
    // Prime local baseline seed v1 + cache first
    const baseline = getActiveMindWeights('CEO-001');
    expect(baseline.version.versionNumber).toBe(1);
    expect(getFastActiveWeightsSnapshot().versionsByMind['CEO-001']).toBe(1);

    const pgState = createEmptyMockState();
    pgState.pg_mind_stress_simulations.push({
      id: 'STRESS-PG-1',
      mind_id: 'CEO-001',
      candidate_version_id: 'MWV-CEO-PG-2',
      scenario_code: 'FLASH_CRASH_25USD',
      scenario_label: 'Flash crash',
      passed: true,
      worst_drawdown_pct: 1.4,
      worst_loss_usd: 140,
      risk_cap_breached: false,
      cost_multiplier: 3,
      details_json: { checks: 5 },
      created_at: new Date('2026-02-01T09:00:00.000Z'),
    });

    pgState.pg_mind_weight_versions.push(
      {
        id: 'MWV-CEO-PG-1',
        mind_id: 'CEO-001',
        version_number: 1,
        parent_version_id: null,
        status: 'ARCHIVED',
        weights_json: { regimeAlignmentWeight: 1.0, defensiveWaitBias: 0.15 },
        bounds_json: { regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 } },
        reward_score_at_save: 0,
        last_stress_sim_id: null,
        mgr003_cleared: true,
        mgr004_cleared: true,
        sha256_hash: 'h1',
        change_reason: 'Initial',
        promoted_by: 'SYSTEM_BASELINE_SEED',
        created_at: new Date('2026-02-01T08:00:00.000Z'),
        promoted_at: new Date('2026-02-01T08:00:00.000Z'),
      },
      {
        id: 'MWV-CEO-PG-2',
        mind_id: 'CEO-001',
        version_number: 2,
        parent_version_id: 'MWV-CEO-PG-1',
        status: 'ACTIVE',
        weights_json: {
          regimeAlignmentWeight: 1.05,
          defensiveWaitBias: 0.18,
          directorConflictPenaltyWeight: 0.25,
          riskAppetiteMultiplier: 0.85,
        },
        bounds_json: { regimeAlignmentWeight: { min: 0.7, max: 1.4, stepLimit: 0.05 } },
        reward_score_at_save: 14.2,
        last_stress_sim_id: 'STRESS-PG-1',
        mgr003_cleared: true,
        mgr004_cleared: true,
        sha256_hash: 'h2',
        change_reason: 'Promoted after stress pass',
        promoted_by: 'MGR-004',
        created_at: new Date('2026-02-01T09:05:00.000Z'),
        promoted_at: new Date('2026-02-01T09:06:00.000Z'),
      }
    );

    pgState.pg_mind_reward_evaluations.push({
      id: 'MRE-PG-1',
      mind_id: 'CEO-001',
      source_type: 'CLOSED_TRADE',
      source_ref_id: 'POS-PG-1',
      weight_version_id: 'MWV-CEO-PG-2',
      evaluation_mode: 'ACTIVE',
      reward_points: 6,
      penalty_points: 0,
      net_score: 6,
      outcome_pnl: 45,
      regime_label: 'TRENDING',
      metrics_json: { rr: 2.1 },
      reason: 'Profitable aligned trade',
      created_at: new Date('2026-02-01T09:10:00.000Z'),
    });

    pgState.pg_mind_shadow_comparisons.push({
      id: 'MSC-PG-1',
      mind_id: 'CEO-001',
      cycle_or_trade_id: 'CYC-PG-1',
      active_version_id: 'MWV-CEO-PG-2',
      shadow_version_id: 'MWV-CEO-PG-2',
      active_decision: 'BUY',
      shadow_decision: 'BUY',
      diverged: false,
      active_confidence: 82,
      shadow_confidence: 84,
      simulated_pnl_delta: 4.5,
      details_json: { cycle: 'CYC-PG-1' },
      created_at: new Date('2026-02-01T09:12:00.000Z'),
    });

    const mockPool = createMockPool(pgState);
    const hydrated = await hydrateMindLearningFromPostgres(mockPool, db);
    expect(hydrated.hydrated).toBe(true);
    expect(hydrated.counts.stressSimulations).toBe(1);
    expect(hydrated.counts.weightVersions).toBe(2);
    expect(hydrated.counts.rewardEvaluations).toBe(1);
    expect(hydrated.counts.shadowComparisons).toBe(1);

    // Cache should have been invalidated so fast snapshot immediately reads restored v2!
    const fast = getFastActiveWeightsSnapshot();
    expect(fast.versionsByMind['CEO-001']).toBe(2);
    expect(fast.weightsByMind['CEO-001'].regimeAlignmentWeight).toBe(1.05);
  });

  it('prevents untouched local boot seeds from overwriting configured PostgreSQL data on push', async () => {
    const pgState = createEmptyMockState();
    pgState.pg_accounts.push({
      id: 'ACC-PRIMARY',
      label: 'Existing Live Account',
      account_type: 'DERIV_DEMO',
      broker_name: 'Deriv',
      currency: 'USD',
      balance: 25000,
      equity: 25000,
      used_margin: 0,
      available_margin: 25000,
      margin_level: 0,
      daily_pnl: 0,
      current_drawdown: 0,
      max_drawdown: 0,
      connection_status: 'CONNECTED',
      is_demo: 1,
      updated_at: '2026-01-01T00:00:00.000Z',
    });

    // Local SQLite still has untouched UNLINKED ACC-PRIMARY with newer updated_at from initDatabase()
    const mockPool = createMockPool(pgState);
    const pushed = await pushInstitutionSnapshotToPostgres(db, mockPool);
    expect(pushed).toBe(true);

    expect(pgState.pg_accounts[0].account_type).toBe('DERIV_DEMO');
    expect(pgState.pg_accounts[0].balance).toBe(25000);

    // Also ensure pushMindLearningToPostgres works cleanly
    const mindPush = await pushMindLearningToPostgres(mockPool, db);
    expect(mindPush.pushed).toBe(true);
  });

  it('prevents pg_mind_weight_versions_last_stress_sim_id_fkey violation by syncing valid simulations first and nullifying orphan stress IDs', async () => {
    const pgState = createEmptyMockState();
    const mockPool = createMockPool(pgState);

    db.prepare(
      `INSERT INTO pg_mind_stress_simulations (
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'STRESS-VALID-1',
      'EMP-005',
      'MWV-EMP5-VALID',
      'FLASH_CRASH_3X_COST',
      'Flash Crash 3x',
      1,
      4.2,
      210,
      0,
      3.0,
      '{}',
      '2026-02-02T10:00:00.000Z'
    );

    db.prepare(
      `INSERT INTO pg_mind_weight_versions (
        id, mind_id, version_number, parent_version_id, status,
        weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
        mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
        promoted_by, created_at, promoted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'MWV-EMP5-VALID',
      'EMP-005',
      90,
      null,
      'STRESS_PASSED',
      JSON.stringify({ minOosTrades: 30 }),
      JSON.stringify({ minOosTrades: { min: 15, max: 60, stepLimit: 5 } }),
      8.5,
      'STRESS-VALID-1',
      1,
      0,
      'hash-valid',
      'Passed stress test',
      null,
      '2026-02-02T10:01:00.000Z',
      null
    );

    db.pragma('foreign_keys = OFF');
    try {
      db.prepare(
        `INSERT INTO pg_mind_weight_versions (
          id, mind_id, version_number, parent_version_id, status,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
          promoted_by, created_at, promoted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'MWV-EMP6-ORPHAN',
        'EMP-006',
        91,
        null,
        'SHADOW',
        JSON.stringify({ equalLevelTolerancePct: 0.0008 }),
        JSON.stringify({ equalLevelTolerancePct: { min: 0.0004, max: 0.0015, stepLimit: 0.0001 } }),
        1.2,
        'STRESS-ORPHAN-MISSING',
        0,
        0,
        'hash-orphan',
        'Orphan stress ref',
        null,
        '2026-02-02T10:02:00.000Z',
        null
      );
    } finally {
      db.pragma('foreign_keys = ON');
    }

    const pushed = await pushMindLearningToPostgres(mockPool, db);
    expect(pushed.pushed).toBe(true);
    expect(pushed.counts.stressSimulations).toBeGreaterThanOrEqual(1);
    expect(pushed.counts.weightVersions).toBeGreaterThanOrEqual(2);

    const validPgRow = pgState.pg_mind_weight_versions.find((r) => r.id === 'MWV-EMP5-VALID');
    const orphanPgRow = pgState.pg_mind_weight_versions.find((r) => r.id === 'MWV-EMP6-ORPHAN');
    expect(validPgRow?.last_stress_sim_id).toBe('STRESS-VALID-1');
    expect(orphanPgRow?.last_stress_sim_id).toBeNull();
  });

  it('backfills stress simulation before updateWeightVersionStatus during non-blocking PostgreSQL mirroring', async () => {
    const pgState = createEmptyMockState();
    const mockPool = createMockPool(pgState);
    const failuresBefore = getLearningErrorDiagnostics().learningMirrorFailures;

    registerMindLearningPostgresPoolProvider(async () => mockPool);
    try {
      insertWeightVersion({
        id: 'MWV-EMP7-MIRROR',
        mindId: 'EMP-007',
        versionNumber: 95,
        parentVersionId: null,
        status: 'SHADOW',
        weights: { slBufferAtrMultiplier: 1.5 },
        bounds: { slBufferAtrMultiplier: { min: 1.0, max: 2.5, stepLimit: 0.1 } },
        rewardScoreAtSave: 2.0,
        lastStressSimId: null,
        mgr003Cleared: false,
        mgr004Cleared: false,
        sha256Hash: 'hash-mirror-1',
        changeReason: 'Shadow mirror test',
        promotedBy: null,
        createdAt: '2026-02-02T11:00:00.000Z',
        promotedAt: null,
      });

      insertStressSimulation({
        id: 'STRESS-MIRROR-1',
        mindId: 'EMP-007',
        candidateVersionId: 'MWV-EMP7-MIRROR',
        scenarioCode: 'FLASH_CRASH_3X_COST',
        scenarioLabel: 'Flash Crash 3x',
        passed: true,
        worstDrawdownPct: 3.1,
        worstLossUsd: 155,
        riskCapBreached: false,
        costMultiplier: 3.0,
        details: {},
        createdAt: '2026-02-02T11:01:00.000Z',
      });

      // Wait for queued non-blocking inserts to settle, then clear PG stress table
      // to prove updateWeightVersionStatus still resolves/backfills without FK violation.
      await new Promise((resolve) => setTimeout(resolve, 25));
      pgState.pg_mind_stress_simulations.length = 0;

      updateWeightVersionStatus({
        id: 'MWV-EMP7-MIRROR',
        status: 'STRESS_PASSED',
        lastStressSimId: 'STRESS-MIRROR-1',
        mgr003Cleared: true,
      });

      await new Promise((resolve) => setTimeout(resolve, 35));

      const failuresAfter = getLearningErrorDiagnostics().learningMirrorFailures;
      expect(failuresAfter).toBe(failuresBefore);
      expect(pgState.pg_mind_stress_simulations.some((r) => r.id === 'STRESS-MIRROR-1')).toBe(true);
      const pgVer = pgState.pg_mind_weight_versions.find((r) => r.id === 'MWV-EMP7-MIRROR');
      expect(pgVer?.status).toBe('STRESS_PASSED');
      expect(pgVer?.last_stress_sim_id).toBe('STRESS-MIRROR-1');
    } finally {
      registerMindLearningPostgresPoolProvider(async () => null);
    }
  });

  it('resolves active/shadow version IDs safely before inserting shadow comparisons to prevent FK errors', async () => {
    const pgState = createEmptyMockState();
    const mockPool = createMockPool(pgState);

    // Pre-populate PG with an existing v1 row under a different remote ID
    pgState.pg_mind_weight_versions.push({
      id: 'MWV-CEO-001-V1-REMOTE',
      mind_id: 'CEO-001',
      version_number: 1,
      parent_version_id: null,
      status: 'ACTIVE',
      weights_json: { defensiveWaitBias: 0.15 },
      bounds_json: { defensiveWaitBias: { min: 0.05, max: 0.45, stepLimit: 0.03 } },
      reward_score_at_save: 0,
      last_stress_sim_id: null,
      mgr003_cleared: true,
      mgr004_cleared: true,
      sha256_hash: 'remote-v1',
      change_reason: 'Remote v1 seed',
      promoted_by: 'SYSTEM_BASELINE_SEED',
      created_at: new Date('2026-02-01T00:00:00.000Z'),
      promoted_at: new Date('2026-02-01T00:00:00.000Z'),
    });

    // Local SQLite has v1 with local ID + shadow comparison referencing local ID
    insertWeightVersion({
      id: 'MWV-CEO-001-V1-LOCAL',
      mindId: 'CEO-001',
      versionNumber: 1,
      parentVersionId: null,
      status: 'ACTIVE',
      weights: { defensiveWaitBias: 0.15 },
      bounds: { defensiveWaitBias: { min: 0.05, max: 0.45, stepLimit: 0.03 } },
      rewardScoreAtSave: 0,
      lastStressSimId: null,
      mgr003Cleared: true,
      mgr004Cleared: true,
      sha256Hash: 'local-v1',
      changeReason: 'Local v1 seed',
      promotedBy: 'SYSTEM_BASELINE_SEED',
      createdAt: '2026-02-02T00:00:00.000Z',
      promotedAt: '2026-02-02T00:00:00.000Z',
    });

    insertShadowComparison({
      id: 'MSC-CEO-RECONCILE-1',
      mindId: 'CEO-001',
      cycleOrTradeId: 'CYC-REC-1',
      activeVersionId: 'MWV-CEO-001-V1-LOCAL',
      shadowVersionId: 'MWV-CEO-001-V1-LOCAL',
      activeDecision: 'WAIT',
      shadowDecision: 'WAIT',
      diverged: false,
      activeConfidence: 60,
      shadowConfidence: 60,
      simulatedPnlDelta: null,
      details: {},
      createdAt: '2026-02-02T00:05:00.000Z',
    });

    const failuresBefore = getLearningErrorDiagnostics().learningMirrorFailures;
    const pushed = await pushMindLearningToPostgres(mockPool, db);
    expect(pushed.pushed).toBe(true);
    expect(getLearningErrorDiagnostics().learningMirrorFailures).toBe(failuresBefore);

    const pgCmp = pgState.pg_mind_shadow_comparisons.find((c) => c.id === 'MSC-CEO-RECONCILE-1');
    expect(pgCmp).toBeDefined();
    expect(pgCmp?.active_version_id).toBe('MWV-CEO-001-V1-REMOTE');
    expect(pgCmp?.shadow_version_id).toBe('MWV-CEO-001-V1-REMOTE');
  });

  it('deduplicates and merges duplicate market_data conflict keys before UNNEST batch upsert to prevent ON CONFLICT second-affect errors', async () => {
    const tmpLegacyPath = path.join(os.tmpdir(), `supreme-legacy-${crypto.randomUUID()}.db`);
    fs.writeFileSync(tmpLegacyPath, db.serialize());
    const legacyDb = new Database(tmpLegacyPath);
    try {
      // Simulate a legacy SQLite market_data table without the 4-column UNIQUE constraint
      legacyDb.exec(`
        DROP TABLE IF EXISTS market_data;
        CREATE TABLE market_data (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          symbol TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          ts INTEGER NOT NULL,
          open REAL NOT NULL,
          high REAL NOT NULL,
          low REAL NOT NULL,
          close REAL NOT NULL,
          volume REAL NOT NULL DEFAULT 0,
          spread REAL,
          data_source TEXT NOT NULL,
          is_demo INTEGER NOT NULL DEFAULT 0
        );
      `);

      const insertCandle = legacyDb.prepare(
        `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      // Duplicate rows with exact same (symbol, timeframe, ts, data_source) + mixed float ts colliding after truncation
      insertCandle.run('XAUUSD', 'M5', 1770000300, 2900.0, 2908.5, 2898.0, 2902.0, 12, 0.35, 'FREE_LIVE_FEED', 0);
      insertCandle.run('XAUUSD', 'M5', 1770000300, 2900.5, 2905.0, 2896.2, 2904.4, 18, null, 'FREE_LIVE_FEED', 0);
      insertCandle.run('XAUUSD', 'M5', 1770000300.4, 2901.0, 2906.0, 2899.0, 2907.1, 9, 0.25, 'FREE_LIVE_FEED', 0);
      // Distinct data_source must remain separate
      insertCandle.run('XAUUSD', 'M5', 1770000300, 2900.0, 2903.0, 2899.5, 2901.5, 5, 0.4, 'DERIV_WS', 0);

      const pgState = createEmptyMockState();
      const mockPool = createMockPool(pgState);

      const pushed = await pushInstitutionSnapshotToPostgres(legacyDb, mockPool);
      expect(pushed).toBe(true);
      expect(pgState.pg_market_data).toHaveLength(2);

      const mergedFree = pgState.pg_market_data.find(
        (r) => r.symbol === 'XAUUSD' && r.timeframe === 'M5' && Number(r.ts) === 1770000300 && r.data_source === 'FREE_LIVE_FEED'
      );
      expect(mergedFree).toBeDefined();
      expect(mergedFree?.high).toBe(2908.5);
      expect(mergedFree?.low).toBe(2896.2);
      expect(mergedFree?.volume).toBe(18);
      expect(mergedFree?.close).toBe(2907.1);
      expect(mergedFree?.spread).toBe(0.25);

      const derivRow = pgState.pg_market_data.find((r) => r.data_source === 'DERIV_WS');
      expect(derivRow).toBeDefined();
    } finally {
      legacyDb.close();
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${tmpLegacyPath}${suffix}`, { force: true });
      }
    }
  });

  it('round-trips extended SQLite institutional tables via gzipped PostgreSQL snapshot with secret exclusion, anti-clobber guard, and immutable trigger safety', async () => {
    const srcDb = new Database(':memory:');
    const sparseDb = new Database(':memory:');
    const dstDb = new Database(':memory:');
    const schemaSql = `
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, password_hash TEXT);
      CREATE TABLE institution_settings (key TEXT PRIMARY KEY, value_json TEXT);
      CREATE TABLE emp006_events (id TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE mgr4_immutable_log (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TRIGGER trg_mgr4_no_update BEFORE UPDATE ON mgr4_immutable_log
        BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
      CREATE TRIGGER trg_mgr4_no_delete BEFORE DELETE ON mgr4_immutable_log
        BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
    `;
    try {
      srcDb.exec(schemaSql);
      sparseDb.exec(schemaSql);
      dstDb.exec(schemaSql);

      // Populate secrets + institutional records
      srcDb.prepare(`INSERT INTO users VALUES ('U1', 'admin@example.com', 'secret-hash')`).run();
      srcDb.prepare(`INSERT INTO institution_settings VALUES ('internal_session_signing_key', '"super-secret-value"')`).run();
      srcDb.prepare(`INSERT INTO institution_settings VALUES ('deriv_api_token', '"token-value"')`).run();
      for (let i = 1; i <= 10; i++) {
        srcDb.prepare(`INSERT INTO emp006_events VALUES (?, ?)`).run(`EVT-${i}`, `Liquidity event ${i}`);
      }
      srcDb.prepare(`INSERT INTO mgr4_immutable_log VALUES ('LOG-1', 'immutable audit entry')`).run();

      const pgState = createEmptyMockState();
      const mockPool = createMockPool(pgState);

      // 1. Push full snapshot
      const pushRes = await pushExtendedSqliteSnapshotToPostgres(srcDb, mockPool);
      expect(pushRes.pushed).toBe(true);
      expect(pushRes.tableCount).toBe(2);
      expect(pushRes.totalRows).toBe(11);
      expect(pushRes.gzipBytes).toBeGreaterThan(0);

      // Verify sensitive/mirrored tables are excluded from compressed payload
      const snapRow = pgState.pg_institution_snapshots.find((r) => r.snapshot_key === EXTENDED_SNAPSHOT_KEY);
      expect(snapRow).toBeDefined();
      const envelope = JSON.parse(String(snapRow!.payload_json));
      const rawJson = zlib.gunzipSync(Buffer.from(envelope.data, 'base64')).toString('utf8');
      const decoded = JSON.parse(rawJson) as Record<string, unknown>;
      expect(decoded.users).toBeUndefined();
      expect(decoded.institution_settings).toBeUndefined();
      expect(rawJson).not.toContain('super-secret-value');
      expect(rawJson).not.toContain('token-value');
      expect(decoded.emp006_events).toHaveLength(10);
      expect(decoded.mgr4_immutable_log).toHaveLength(1);

      // 2. Anti-clobber guard refuses sparse fresh DB overwrite
      sparseDb.prepare(`INSERT INTO emp006_events VALUES ('EVT-SEED', 'seed only')`).run();
      const guardedRes = await pushExtendedSqliteSnapshotToPostgres(sparseDb, mockPool);
      expect(guardedRes.pushed).toBe(false);
      expect(guardedRes.skippedReason).toBe('COLD_BOOT_WIPE_GUARD');

      // 3. Restore into fresh empty DB (including table with immutable triggers)
      const hydrateRes = await hydrateExtendedSqliteSnapshotFromPostgres(dstDb, mockPool);
      expect(hydrateRes.hydrated).toBe(true);
      expect(hydrateRes.tablesRestored).toBe(2);
      expect(hydrateRes.rowsRestored).toBe(11);
      expect((dstDb.prepare(`SELECT COUNT(*) AS c FROM emp006_events`).get() as { c: number }).c).toBe(10);
      expect((dstDb.prepare(`SELECT COUNT(*) AS c FROM mgr4_immutable_log`).get() as { c: number }).c).toBe(1);
      expect((dstDb.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c).toBe(0);
      expect((dstDb.prepare(`SELECT COUNT(*) AS c FROM institution_settings`).get() as { c: number }).c).toBe(0);

      // 4. Re-running hydrate is idempotent and respects immutable triggers
      const hydrateAgain = await hydrateExtendedSqliteSnapshotFromPostgres(dstDb, mockPool);
      expect(hydrateAgain.hydrated).toBe(true);
      expect(hydrateAgain.rowsRestored).toBe(0);
    } finally {
      srcDb.close();
      sparseDb.close();
      dstDb.close();
    }
  });

  it('guards against bare Render internal DB hostnames outside Render while accepting external URLs and in-Render connections', () => {
    const prevUrl = process.env.DATABASE_URL;
    const prevRender = process.env.RENDER;
    try {
      delete process.env.RENDER;
      process.env.DATABASE_URL = 'postgres://user:pass@dpg-test12345678-a/db';
      expect(isPostgresConfigured()).toBe(false);

      process.env.RENDER = 'true';
      expect(isPostgresConfigured()).toBe(true);

      delete process.env.RENDER;
      process.env.DATABASE_URL = 'postgres://user:pass@dpg-test12345678-a.oregon-postgres.render.com/db';
      expect(isPostgresConfigured()).toBe(true);
    } finally {
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
      if (prevRender === undefined) delete process.env.RENDER;
      else process.env.RENDER = prevRender;
    }
  });

  it('overwrites untouched boot-seeded EMP-001 agent/test/gate rows from PostgreSQL snapshot without deleting immutable reports', async () => {
    const srcDb = new Database(':memory:');
    const dstDb = new Database(':memory:');
    const schemaSql = `
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        test_status TEXT NOT NULL DEFAULT 'NOT_TESTED',
        approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED',
        last_updated TEXT NOT NULL
      );
      CREATE TABLE emp001_tests (
        test_id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'NOT RUN',
        actual_result TEXT NOT NULL DEFAULT 'not run',
        executed_at TEXT
      );
      CREATE TABLE emp001_gates (
        gate_id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'NOT_RUN',
        reviewed_by_mgr4 INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE emp001_reports (
        report_id TEXT PRIMARY KEY,
        status_label TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TRIGGER trg_emp001_reports_no_delete
      BEFORE DELETE ON emp001_reports
      BEGIN
        SELECT RAISE(ABORT, 'EMP-001 IMMUTABLE REPORT: DELETE FORBIDDEN');
      END;
    `;
    try {
      srcDb.exec(schemaSql);
      dstDb.exec(schemaSql);

      // Remote/source DB already executed tests & MGR-004 gate review
      srcDb
        .prepare(`INSERT INTO agents VALUES ('EMP-001', 'TESTED', 'APPROVED_WITH_LIMITATIONS', '2026-12-23T12:00:00.000Z')`)
        .run();
      srcDb
        .prepare(`INSERT INTO emp001_tests VALUES ('EMP001-T01', 'PASSED', 'blocked=true', '2026-12-23T12:00:00.000Z')`)
        .run();
      srcDb
        .prepare(`INSERT INTO emp001_gates VALUES ('EMP001-GATE-01', 'PASSED', 1, '2026-12-23T12:00:05.000Z')`)
        .run();
      srcDb.prepare(`INSERT INTO emp001_reports VALUES ('E1RPT-1', 'UNVALIDATED', '2026-12-23T12:00:00.000Z')`).run();

      // Fresh container boot DB ran initDatabase() first and has untouched NOT_TESTED/NOT RUN seeds
      dstDb
        .prepare(`INSERT INTO agents VALUES ('EMP-001', 'NOT_TESTED', 'NOT_APPROVED', '2026-12-23T12:05:00.000Z')`)
        .run();
      dstDb.prepare(`INSERT INTO emp001_tests VALUES ('EMP001-T01', 'NOT RUN', 'not run', NULL)`).run();
      dstDb
        .prepare(`INSERT INTO emp001_gates VALUES ('EMP001-GATE-01', 'NOT_RUN', 0, '2026-12-23T12:05:00.000Z')`)
        .run();
      dstDb.prepare(`INSERT INTO emp001_reports VALUES ('E1RPT-1', 'UNVALIDATED', '2026-12-23T12:00:00.000Z')`).run();

      const pgState = createEmptyMockState();
      const mockPool = createMockPool(pgState);
      const pushRes = await pushExtendedSqliteSnapshotToPostgres(srcDb, mockPool, { force: true });
      expect(pushRes.pushed).toBe(true);

      const hydRes = await hydrateExtendedSqliteSnapshotFromPostgres(dstDb, mockPool);
      expect(hydRes.hydrated).toBe(true);
      expect(hydRes.rowsRestored).toBe(3);

      const agent = dstDb.prepare(`SELECT * FROM agents WHERE id = 'EMP-001'`).get() as {
        test_status: string;
        approval_status: string;
      };
      const testRow = dstDb.prepare(`SELECT * FROM emp001_tests WHERE test_id = 'EMP001-T01'`).get() as {
        status: string;
      };
      const gateRow = dstDb.prepare(`SELECT * FROM emp001_gates WHERE gate_id = 'EMP001-GATE-01'`).get() as {
        status: string;
        reviewed_by_mgr4: number;
      };

      expect(agent.test_status).toBe('TESTED');
      expect(agent.approval_status).toBe('APPROVED_WITH_LIMITATIONS');
      expect(testRow.status).toBe('PASSED');
      expect(gateRow.status).toBe('PASSED');
      expect(gateRow.reviewed_by_mgr4).toBe(1);
    } finally {
      srcDb.close();
      dstDb.close();
    }
  });
});



