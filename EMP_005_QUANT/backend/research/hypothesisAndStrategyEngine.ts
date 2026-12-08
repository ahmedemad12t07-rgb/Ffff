import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import type { Emp005CandleBar, Emp005StrategyRuleSpec } from '../../database/schemas/entities.ts';
import { sha256Hex } from '../storage/artifactStore.ts';

// ═════════════════════════════════════════════════════════════════════════════
// ENG-04: DETERMINISTIC MATHEMATICAL MODELING LIBRARY (CAUSAL ONLY)
// ═════════════════════════════════════════════════════════════════════════════

export function computeSmaSeries(values: number[], period: number): Array<number | null> {
  if (period < 1) throw new Error('ERR_INVALID_PERIOD: SMA period must be >= 1');
  const out: Array<number | null> = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = Number((sum / period).toFixed(6));
  }
  return out;
}

export function computeEmaSeries(values: number[], period: number): Array<number | null> {
  if (period < 1) throw new Error('ERR_INVALID_PERIOD: EMA period must be >= 1');
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const alpha = 2 / (period + 1);
  let seedSum = 0;
  for (let i = 0; i < period; i++) seedSum += values[i];
  let prev = seedSum / period;
  out[period - 1] = Number(prev.toFixed(6));
  for (let i = period; i < values.length; i++) {
    prev = values[i] * alpha + prev * (1 - alpha);
    out[i] = Number(prev.toFixed(6));
  }
  return out;
}

export function computeWilderAtrSeries(candles: Emp005CandleBar[], period = 14): Array<number | null> {
  if (period < 1) throw new Error('ERR_INVALID_PERIOD: ATR period must be >= 1');
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length < period) return out;
  const tr: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      tr.push(c.high - c.low);
    } else {
      const pc = candles[i - 1].close;
      tr.push(Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc)));
    }
  }
  let atr = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = Number(atr.toFixed(6));
  for (let i = period; i < candles.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = Number(atr.toFixed(6));
  }
  return out;
}

export function computeWilderRsiSeries(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(6));

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(6));
  }
  return out;
}

export function computeAdxSeries(candles: Emp005CandleBar[], period = 14): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < period * 2) return out;

  const tr: number[] = new Array(n).fill(0);
  const plusDm: number[] = new Array(n).fill(0);
  const minusDm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close)
    );
  }

  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;
  for (let i = 1; i <= period; i++) {
    smTr += tr[i];
    smPlus += plusDm[i];
    smMinus += minusDm[i];
  }

  const dx: Array<number | null> = new Array(n).fill(null);
  for (let i = period; i < n; i++) {
    if (i > period) {
      smTr = smTr - smTr / period + tr[i];
      smPlus = smPlus - smPlus / period + plusDm[i];
      smMinus = smMinus - smMinus / period + minusDm[i];
    }
    const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
    const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
    const denom = pdi + mdi;
    dx[i] = denom > 0 ? (100 * Math.abs(pdi - mdi)) / denom : 0;
  }

  const startIdx = period * 2 - 1;
  let adxSum = 0;
  for (let i = period; i <= startIdx; i++) adxSum += dx[i] ?? 0;
  let adx = adxSum / period;
  out[startIdx] = Number(adx.toFixed(6));

  for (let i = startIdx + 1; i < n; i++) {
    adx = (adx * (period - 1) + (dx[i] ?? 0)) / period;
    out[i] = Number(adx.toFixed(6));
  }
  return out;
}

export function computeRollingZScore(values: number[], window = 20): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (window < 2) return out;
  for (let i = window - 1; i < values.length; i++) {
    const slice = values.slice(i - window + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / window;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / window;
    const std = Math.sqrt(variance);
    out[i] = std > 1e-12 ? Number(((values[i] - mean) / std).toFixed(6)) : 0;
  }
  return out;
}

export function computePearsonCorrelation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const meanA = a.slice(0, n).reduce((s, x) => s + x, 0) / n;
  const meanB = b.slice(0, n).reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let dbv = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - meanA;
    const xb = b[i] - meanB;
    num += xa * xb;
    da += xa * xa;
    dbv += xb * xb;
  }
  const denom = Math.sqrt(da * dbv);
  return denom > 1e-12 ? Number((num / denom).toFixed(6)) : 0;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-03: RESEARCH HYPOTHESIS WORKFLOW
// ═════════════════════════════════════════════════════════════════════════════

export function createEmp005Hypothesis(params: {
  projectId?: string;
  title: string;
  problemStatement: string;
  mathematicalRationale: string;
  regimeAssumption: string;
  expectedFailureModes: string[];
  actorId: string;
  actorRole: string;
}) {
  ensureEmp005Database();
  if (!params.title.trim() || !params.problemStatement.trim() || !params.mathematicalRationale.trim()) {
    throw new Error('ERR_INVALID_HYPOTHESIS: Title, problemStatement, and mathematicalRationale are mandatory.');
  }
  const hypothesisId = `HYP-EMP5-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp005_hypotheses (
      hypothesis_id, project_id, title, problem_statement, mathematical_rationale, regime_assumption,
      expected_failure_modes_json, status, evidence_summary, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', 'Created; awaiting empirical simulation', ?, ?, ?)`
  ).run(
    hypothesisId,
    params.projectId || 'PRJ-EMP5-001',
    params.title.trim(),
    params.problemStatement.trim(),
    params.mathematicalRationale.trim(),
    params.regimeAssumption || 'ALL_REGIMES',
    JSON.stringify(params.expectedFailureModes || []),
    params.actorId,
    now,
    now
  );
  appendEmp005AuditLog(params.actorId, params.actorRole, 'CREATE_HYPOTHESIS', 'emp005_hypotheses', hypothesisId, {
    title: params.title,
  });
  return { hypothesisId };
}

export function updateEmp005HypothesisOutcome(
  hypothesisId: string,
  status: 'TESTED_SUPPORTED' | 'TESTED_REJECTED' | 'INCONCLUSIVE',
  evidenceSummary: string,
  actorId: string,
  actorRole: string
) {
  ensureEmp005Database();
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE emp005_hypotheses SET status = ?, evidence_summary = ?, updated_at = ? WHERE hypothesis_id = ?`
  ).run(status, evidenceSummary, now, hypothesisId);
  appendEmp005AuditLog(actorId, actorRole, 'RECORD_HYPOTHESIS_OUTCOME', 'emp005_hypotheses', hypothesisId, {
    status,
    evidenceSummary,
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// ENG-05: STRATEGY SPECIFICATION & VERSION REGISTRY
// ═════════════════════════════════════════════════════════════════════════════

export function validateStrategySpecFields(spec: Emp005StrategyRuleSpec): void {
  if (!spec.code?.trim() || !spec.name?.trim()) {
    throw new Error('ERR_INVALID_STRATEGY: Strategy code and name are required.');
  }
  if (!spec.hypothesis?.trim() || !spec.entryRules?.trim() || !spec.exitRules?.trim() || !spec.stopLossRules?.trim() || !spec.takeProfitRules?.trim() || !spec.invalidationRules?.trim()) {
    throw new Error('ERR_AMBIGUOUS_STRATEGY_SPEC: Hypothesis, entryRules, exitRules, stopLossRules, takeProfitRules, and invalidationRules must all be explicitly specified.');
  }
  if (!spec.parameters || spec.parameters.fastPeriod <= 0 || spec.parameters.slowPeriod <= 0 || spec.parameters.stopAtrMult <= 0 || spec.parameters.tpAtrMult <= 0) {
    throw new Error('ERR_INVALID_PARAMETERS: Strategy periods and ATR multipliers must be strictly positive.');
  }
  if (!spec.riskConstraints || spec.riskConstraints.fixedResearchLot <= 0 || !Number.isFinite(spec.riskConstraints.fixedResearchLot)) {
    throw new Error('ERR_INVALID_LOT_CONSTRAINT: fixedResearchLot must be a finite positive number.');
  }
}

export function registerEmp005Strategy(
  spec: Emp005StrategyRuleSpec,
  actorId: string,
  actorRole: string
) {
  ensureEmp005Database();
  validateStrategySpecFields(spec);
  const now = new Date().toISOString();
  const strategyId = spec.strategyId || `EMP5-STRAT-${Date.now()}`;
  const version = spec.version || '1.0.0';
  const fullSpec: Emp005StrategyRuleSpec = { ...spec, strategyId, version, status: 'SPECIFIED' };
  const configHash = sha256Hex(fullSpec);

  db.prepare(
    `INSERT INTO emp005_strategies (
      strategy_id, code, name, category, current_version, status, review_status, approval_status, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'SPECIFIED', 'UNREVIEWED', 'NOT_APPROVED', ?, ?, ?)`
  ).run(strategyId, spec.code.trim(), spec.name.trim(), spec.category, version, actorId, now, now);

  db.prepare(
    `INSERT INTO emp005_strategy_versions (
      version_id, strategy_id, version, hypothesis_id, spec_json, config_hash, locked, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 'SPECIFIED', ?, ?)`
  ).run(`${strategyId}@${version}`, strategyId, version, spec.hypothesisId || null, JSON.stringify(fullSpec), configHash, actorId, now);

  appendEmp005AuditLog(actorId, actorRole, 'REGISTER_STRATEGY', 'emp005_strategies', strategyId, {
    code: spec.code,
    version,
    configHash,
  });

  return { strategyId, version, configHash };
}

export function createNewEmp005StrategyVersion(
  strategyId: string,
  newVersion: string,
  updatedSpec: Emp005StrategyRuleSpec,
  actorId: string,
  actorRole: string
) {
  ensureEmp005Database();
  validateStrategySpecFields(updatedSpec);
  const strat = db.prepare(`SELECT * FROM emp005_strategies WHERE strategy_id = ?`).get(strategyId) as Record<string, unknown> | undefined;
  if (!strat) throw new Error(`ERR_STRATEGY_NOT_FOUND: ${strategyId}`);

  const exists = db
    .prepare(`SELECT version_id FROM emp005_strategy_versions WHERE strategy_id = ? AND version = ?`)
    .get(strategyId, newVersion);
  if (exists) {
    throw new Error(`ERR_IMMUTABLE_VERSION_EXISTS: Version ${newVersion} already exists and cannot be overwritten silently.`);
  }

  const now = new Date().toISOString();
  const fullSpec: Emp005StrategyRuleSpec = { ...updatedSpec, strategyId, version: newVersion };
  const configHash = sha256Hex(fullSpec);

  db.prepare(
    `INSERT INTO emp005_strategy_versions (
      version_id, strategy_id, version, hypothesis_id, spec_json, config_hash, locked, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 'SPECIFIED', ?, ?)`
  ).run(`${strategyId}@${newVersion}`, strategyId, newVersion, updatedSpec.hypothesisId || null, JSON.stringify(fullSpec), configHash, actorId, now);

  db.prepare(`UPDATE emp005_strategies SET current_version = ?, updated_at = ? WHERE strategy_id = ?`).run(newVersion, now, strategyId);

  appendEmp005AuditLog(actorId, actorRole, 'NEW_STRATEGY_VERSION', 'emp005_strategy_versions', `${strategyId}@${newVersion}`, {
    newVersion,
    configHash,
  });

  return { strategyId, version: newVersion, configHash };
}

export function lockEmp005StrategyVersion(strategyId: string, version: string, actorId: string, actorRole: string) {
  ensureEmp005Database();
  db.prepare(`UPDATE emp005_strategy_versions SET locked = 1 WHERE strategy_id = ? AND version = ?`).run(strategyId, version);
  appendEmp005AuditLog(actorId, actorRole, 'LOCK_STRATEGY_VERSION', 'emp005_strategy_versions', `${strategyId}@${version}`, { locked: true });
}

export function getEmp005StrategySpec(strategyId: string, version?: string): {
  strategyId: string;
  version: string;
  configHash: string;
  locked: boolean;
  spec: Emp005StrategyRuleSpec;
} {
  ensureEmp005Database();
  const strat = db.prepare(`SELECT current_version FROM emp005_strategies WHERE strategy_id = ?`).get(strategyId) as
    | { current_version: string }
    | undefined;
  if (!strat) throw new Error(`ERR_STRATEGY_NOT_FOUND: ${strategyId}`);
  const targetVer = version || strat.current_version;
  const row = db
    .prepare(`SELECT version, spec_json, config_hash, locked FROM emp005_strategy_versions WHERE strategy_id = ? AND version = ?`)
    .get(strategyId, targetVer) as { version: string; spec_json: string; config_hash: string; locked: number } | undefined;
  if (!row) throw new Error(`ERR_STRATEGY_VERSION_NOT_FOUND: ${strategyId}@${targetVer}`);
  return {
    strategyId,
    version: row.version,
    configHash: row.config_hash,
    locked: row.locked === 1,
    spec: JSON.parse(row.spec_json) as Emp005StrategyRuleSpec,
  };
}
