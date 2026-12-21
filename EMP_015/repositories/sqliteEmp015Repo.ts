/**
 * EMP-015 – Durable SQLite Persistence Repository (`data/supreme_gold.db`)
 * Integrates directly with existing project tables (`market_data`, `strategies`, `strategy_versions`,
 * `emp011_broker_specifications`, `risk_profiles`, `idempotency_keys`, `system_events`,
 * `error_registry`, `audit_logs`, `connectivity_checks`, `agents`).
 */
import { appendAuditLog, db } from '../../server/db.ts';
import type { CentContractSpec, Emp015Timeframe } from '../config/constants.ts';
import type {
  Emp015CandleBar,
  Emp015EvaluationResult,
  Emp015IntegrationStatus,
  Emp015TestExecutionRecord,
  MonteCarloResult,
  VersionComparisonResult,
} from '../types/index.ts';

let emp015Initialized = false;

export function ensureEmp015Database(): void {
  if (emp015Initialized) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp015_synthetic_bars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      ts INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      spread REAL,
      seed INTEGER NOT NULL,
      data_source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(symbol, timeframe, ts)
    );
    CREATE INDEX IF NOT EXISTS idx_emp015_synth_lookup ON emp015_synthetic_bars(symbol, timeframe, ts);

    CREATE TABLE IF NOT EXISTS emp015_experiments (
      experiment_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      strategy_id TEXT NOT NULL,
      strategy_version TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      data_classification TEXT NOT NULL,
      overall_status TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'PENDING_INDEPENDENT_APPROVAL',
      oos_net_profit_usc REAL,
      oos_profit_factor REAL,
      oos_max_drawdown_pct REAL,
      trade_count INTEGER NOT NULL DEFAULT 0,
      look_ahead_passed INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      reproducibility_hash TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp015_exp_created ON emp015_experiments(created_at DESC);

    CREATE TRIGGER IF NOT EXISTS trg_emp015_experiments_no_delete
    BEFORE DELETE ON emp015_experiments
    BEGIN
      SELECT RAISE(ABORT, 'EMP-015 EXPERIMENT LEDGER: DELETE FORBIDDEN (FAILED RUNS MUST NOT BE HIDDEN)');
    END;

    CREATE TABLE IF NOT EXISTS emp015_monte_carlo_runs (
      mc_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      experiment_id TEXT,
      seed INTEGER NOT NULL,
      requested_paths INTEGER NOT NULL,
      completed_paths INTEGER NOT NULL,
      status TEXT NOT NULL,
      p50_terminal_usc REAL NOT NULL,
      p95_max_dd_pct REAL NOT NULL,
      p99_max_dd_pct REAL NOT NULL,
      elapsed_ms INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp015_version_comparisons (
      comparison_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      strategy_id TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      old_version TEXT NOT NULL,
      new_version TEXT NOT NULL,
      verdict TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_emp015_comparisons_no_delete
    BEFORE DELETE ON emp015_version_comparisons
    BEGIN
      SELECT RAISE(ABORT, 'EMP-015 VERSION LEDGER: DELETE FORBIDDEN');
    END;

    CREATE TABLE IF NOT EXISTS emp015_errors (
      error_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      context_json TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp015_test_executions (
      test_id TEXT PRIMARY KEY,
      title_ar TEXT NOT NULL,
      title_en TEXT NOT NULL,
      category TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT_RUN',
      evidence TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      executed_at TEXT
    );
  `);

  // Seed default test catalog strictly as NOT_RUN (never fake PASS before execution)
  const catalog: Array<[string, string, string, string]> = [
    ['EMP015-TEST-01', 'دقة حساب الأرباح والتكاليف (Cent Account USC) ومنع خصم السبريد مرتين', 'Cent Account Financial Math & Zero Double Deduction', 'MATH'],
    ['EMP015-TEST-02', 'رفض البيانات الناقصة أو مواصفات العقد غير المؤكدة (REQUEST_MORE_DATA)', 'Missing Data & Unverified Spec Guard', 'DATA'],
    ['EMP015-TEST-03', 'التعامل الصادق عند انعدام الصفقات (NO_TRADE)', 'Zero-Trade Guard (NO_TRADE)', 'DATA'],
    ['EMP015-TEST-04', 'منع تسرب البيانات المستقبلية وتطبيق Purging و Embargo', 'No Look-Ahead Bias + Purging & Embargo', 'BIAS'],
    ['EMP015-TEST-05', 'التقسيم الثلاثي IS / Validation / OOS ونوافذ Walk-Forward', 'IS/Val/OOS & Walk-Forward Verification', 'VALIDATION'],
    ['EMP015-TEST-06', 'حساسية الإعدادات واختبار الضغط للسبريد والانزلاق (1x..5x)', 'Parameter Sensitivity & Spread/Slippage Stress', 'ROBUSTNESS'],
    ['EMP015-TEST-07', 'تصنيف وتحليل الأداء عبر حالات السوق السبع', '7 Market Regimes Breakdown', 'REGIME'],
    ['EMP015-TEST-08', 'قابلية إعادة إنتاج Monte Carlo (Seed ثابت + 10,000 مسار + Timeout Guard)', 'Seeded 10k Monte Carlo & Resource Guard', 'MONTE_CARLO'],
    ['EMP015-TEST-09', 'مقارنة الإصدارات OLD_VERSION مقابل NEW_VERSION دون إخفاء الفشل', 'Version Comparison & Unhidden Failures', 'GOVERNANCE'],
    ['EMP015-TEST-10', 'مفتاح منع التكرار Idempotency Key وحظر الاعتماد الذاتي 403', 'Idempotency & Non-Self-Approval 403 Guard', 'SECURITY'],
  ];

  const insertTest = db.prepare(
    `INSERT OR IGNORE INTO emp015_test_executions (test_id, title_ar, title_en, category, status, evidence, duration_ms, executed_at)
     VALUES (?, ?, ?, ?, 'NOT_RUN', 'لم يتم تشغيل الاختبار فعلياً بعد', 0, NULL)`
  );
  for (const row of catalog) {
    insertTest.run(row[0], row[1], row[2], row[3]);
  }

  emp015Initialized = true;
}

export function getVerifiedMarketBars(timeframe: Emp015Timeframe): Emp015CandleBar[] {
  ensureEmp015Database();
  const rows = db
    .prepare(
      `SELECT ts, open, high, low, close, volume, spread, data_source
       FROM market_data
       WHERE symbol = 'XAUUSD' AND timeframe = ? AND is_demo = 0
       ORDER BY ts ASC`
    )
    .all(timeframe) as Array<{
    ts: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    spread: number | null;
    data_source: string;
  }>;

  return rows.map((r) => ({
    ts: r.ts,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
    spread: r.spread,
    dataSource: r.data_source,
    dataClassification: 'VERIFIED_MARKET_DATA',
    isSynthetic: false,
  }));
}

export function saveSyntheticBars(timeframe: Emp015Timeframe, seed: number, bars: Emp015CandleBar[]): void {
  ensureEmp015Database();
  const now = new Date().toISOString();
  const del = db.prepare(`DELETE FROM emp015_synthetic_bars WHERE symbol = 'XAUUSD' AND timeframe = ?`);
  const ins = db.prepare(
    `INSERT INTO emp015_synthetic_bars (symbol, timeframe, ts, open, high, low, close, volume, spread, seed, data_source, created_at)
     VALUES ('XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const tx = db.transaction(() => {
    del.run(timeframe);
    for (const b of bars) {
      ins.run(timeframe, b.ts, b.open, b.high, b.low, b.close, b.volume, b.spread ?? 2.5, seed, b.dataSource, now);
    }
  });
  tx();
}

export function getSyntheticBars(timeframe: Emp015Timeframe): Emp015CandleBar[] {
  ensureEmp015Database();
  const rows = db
    .prepare(
      `SELECT ts, open, high, low, close, volume, spread, data_source
       FROM emp015_synthetic_bars
       WHERE symbol = 'XAUUSD' AND timeframe = ?
       ORDER BY ts ASC`
    )
    .all(timeframe) as Array<{
    ts: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    spread: number | null;
    data_source: string;
  }>;

  return rows.map((r) => ({
    ts: r.ts,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
    spread: r.spread,
    dataSource: r.data_source,
    dataClassification: 'SYNTHETIC_TEST_DATA',
    isSynthetic: true,
  }));
}

export function resolveBrokerCentSpecFromDb(): CentContractSpec | null {
  ensureEmp015Database();
  try {
    const emp11Spec = db
      .prepare(
        `SELECT id, symbol, version, verified, payload_json
         FROM emp011_broker_specifications
         WHERE symbol = 'XAUUSD' AND verified = 1
         ORDER BY created_at_utc DESC LIMIT 1`
      )
      .get() as { id: string; symbol: string; version: string; verified: number; payload_json: string } | undefined;

    if (emp11Spec) {
      const p = JSON.parse(emp11Spec.payload_json) as Partial<{
        contractSize: number;
        tickSize: number;
        tickValue: number;
        minVolume: number;
        volumeStep: number;
        maxVolume: number;
        profitCurrency: string;
        source: string;
      }>;
      if (p.profitCurrency === 'USC' && p.contractSize && p.tickSize && p.tickValue) {
        return {
          specId: emp11Spec.id,
          symbol: 'XAUUSD',
          accountType: 'CENT_ACCOUNT',
          accountCurrency: 'USC',
          contractSizeOz: p.contractSize,
          centsPerUsd: 100,
          tickSize: p.tickSize,
          tickValueUsc: p.tickValue,
          pipSize: 0.1,
          minLot: p.minVolume ?? 0.01,
          lotStep: p.volumeStep ?? 0.01,
          maxLot: p.maxVolume ?? 50,
          verified: true,
          source: `emp011_broker_specifications:${emp11Spec.version}`,
        };
      }
    }
  } catch {
    // Table may not be populated yet if EMP-011 not triggered
  }

  return null;
}

export function listExistingStrategies() {
  return db
    .prepare(`SELECT id, name, code, status, market_regime, timeframe, params_json, current_version FROM strategies ORDER BY id ASC`)
    .all() as Array<{
    id: string;
    name: string;
    code: string;
    status: string;
    market_regime: string;
    timeframe: string;
    params_json: string;
    current_version: string;
  }>;
}

export function getExperimentByIdempotencyKey(key: string): Emp015EvaluationResult | null {
  ensureEmp015Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp015_experiments WHERE idempotency_key = ?`)
    .get(key) as { payload_json: string } | undefined;
  if (!row) return null;
  const parsed = JSON.parse(row.payload_json) as Emp015EvaluationResult;
  return { ...parsed, idempotentReplay: true };
}

export function saveExperiment(result: Emp015EvaluationResult, actorId: string, actorRole: string): void {
  ensureEmp015Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys (idem_key, resource_type, resource_id, created_at)
       VALUES (?, 'EMP015_EXPERIMENT', ?, ?)`
    ).run(result.idempotencyKey, result.experimentId, result.createdAt);

    db.prepare(
      `INSERT INTO emp015_experiments (
        experiment_id, idempotency_key, strategy_id, strategy_version, timeframe,
        data_classification, overall_status, approval_status,
        oos_net_profit_usc, oos_profit_factor, oos_max_drawdown_pct,
        trade_count, look_ahead_passed, payload_json, reproducibility_hash,
        created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      result.experimentId,
      result.idempotencyKey,
      result.strategyId,
      result.strategyVersion,
      result.timeframe,
      result.dataClassification,
      result.overallStatus,
      result.approvalStatus,
      result.outOfSampleMetrics?.netProfitUsc ?? null,
      result.outOfSampleMetrics?.profitFactor ?? null,
      result.outOfSampleMetrics?.maxDrawdownPct ?? null,
      result.outOfSampleMetrics?.tradeCount ?? 0,
      result.lookAheadAudit.passed ? 1 : 0,
      JSON.stringify(result),
      result.reproducibilityHash,
      actorId,
      result.createdAt
    );

    db.prepare(
      `INSERT INTO system_events (id, category, severity, title, details, actor_id, created_at)
       VALUES (?, 'EMP015_QUANT_TEST', ?, ?, ?, ?, ?)`
    ).run(
      `EVT-${result.experimentId}`,
      result.overallStatus === 'COMPLETED' ? 'INFO' : 'WARNING',
      `EMP-015 ${result.overallStatus}: ${result.strategyId} v${result.strategyVersion} (${result.timeframe})`,
      `Classification=${result.dataClassification}; OOS_Trades=${result.outOfSampleMetrics?.tradeCount ?? 0}; LookAheadPassed=${result.lookAheadAudit.passed}`,
      actorId,
      result.createdAt
    );

    const nextEmp15Status =
      result.overallStatus === 'COMPLETED'
        ? 'ACTIVE'
        : result.overallStatus === 'FAILED'
          ? 'DEGRADED'
          : 'IDLE';
    db.prepare(
      `UPDATE agents SET status = ?, task_count = task_count + 1, last_task = ?, last_updated = ? WHERE id = 'EMP-015'`
    ).run(nextEmp15Status, `Eval ${result.strategyId} (${result.timeframe}) -> ${result.overallStatus}`, result.createdAt);
  });
  tx();

  appendAuditLog(actorId, actorRole, 'EMP015_RUN_EVALUATION', 'emp015_experiments', result.experimentId, {
    strategyId: result.strategyId,
    strategyVersion: result.strategyVersion,
    overallStatus: result.overallStatus,
    dataClassification: result.dataClassification,
    idempotencyKey: result.idempotencyKey,
  });
}

export function listExperiments(limit = 30): Emp015EvaluationResult[] {
  ensureEmp015Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp015_experiments ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Emp015EvaluationResult);
}

export function getMonteCarloByIdempotencyKey(key: string): { mcId: string; result: MonteCarloResult; createdAt: string } | null {
  ensureEmp015Database();
  const row = db
    .prepare(`SELECT mc_id, payload_json, created_at FROM emp015_monte_carlo_runs WHERE idempotency_key = ?`)
    .get(key) as { mc_id: string; payload_json: string; created_at: string } | undefined;
  if (!row) return null;
  return { mcId: row.mc_id, result: JSON.parse(row.payload_json) as MonteCarloResult, createdAt: row.created_at };
}

export function saveMonteCarloRun(params: {
  mcId: string;
  idempotencyKey: string;
  experimentId?: string;
  result: MonteCarloResult;
  actorId: string;
  actorRole: string;
  createdAt: string;
}): void {
  ensureEmp015Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys (idem_key, resource_type, resource_id, created_at)
       VALUES (?, 'EMP015_MONTE_CARLO', ?, ?)`
    ).run(params.idempotencyKey, params.mcId, params.createdAt);

    db.prepare(
      `INSERT INTO emp015_monte_carlo_runs (
        mc_id, idempotency_key, experiment_id, seed, requested_paths, completed_paths,
        status, p50_terminal_usc, p95_max_dd_pct, p99_max_dd_pct, elapsed_ms,
        payload_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.mcId,
      params.idempotencyKey,
      params.experimentId ?? null,
      params.result.seed,
      params.result.requestedPaths,
      params.result.completedPaths,
      params.result.status,
      params.result.terminalBalanceQuantilesUsc.p50,
      params.result.maxDrawdownPctQuantiles.p95,
      params.result.maxDrawdownPctQuantiles.p99,
      params.result.elapsedMs,
      JSON.stringify(params.result),
      params.actorId,
      params.createdAt
    );

    db.prepare(
      `INSERT INTO system_events (id, category, severity, title, details, actor_id, created_at)
       VALUES (?, 'EMP015_MONTE_CARLO', 'INFO', ?, ?, ?, ?)`
    ).run(
      `EVT-${params.mcId}`,
      `EMP-015 Monte Carlo (${params.result.completedPaths}/${params.result.requestedPaths} paths)`,
      `Seed=${params.result.seed}; P50=${params.result.terminalBalanceQuantilesUsc.p50} USC; Guard=${params.result.resourceGuardTriggered}`,
      params.actorId,
      params.createdAt
    );
  });
  tx();

  appendAuditLog(params.actorId, params.actorRole, 'EMP015_MONTE_CARLO', 'emp015_monte_carlo_runs', params.mcId, {
    seed: params.result.seed,
    completedPaths: params.result.completedPaths,
    status: params.result.status,
  });
}

export function listMonteCarloRuns(limit = 20) {
  ensureEmp015Database();
  const rows = db
    .prepare(`SELECT mc_id, idempotency_key, experiment_id, payload_json, created_at FROM emp015_monte_carlo_runs ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Array<{ mc_id: string; idempotency_key: string; experiment_id: string | null; payload_json: string; created_at: string }>;
  return rows.map((r) => ({
    mcId: r.mc_id,
    idempotencyKey: r.idempotency_key,
    experimentId: r.experiment_id,
    createdAt: r.created_at,
    result: JSON.parse(r.payload_json) as MonteCarloResult,
  }));
}

export function getVersionComparisonByIdempotencyKey(key: string): VersionComparisonResult | null {
  ensureEmp015Database();
  const row = db
    .prepare(`SELECT payload_json FROM emp015_version_comparisons WHERE idempotency_key = ?`)
    .get(key) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as VersionComparisonResult) : null;
}

export function saveVersionComparison(comp: VersionComparisonResult, actorId: string, actorRole: string): void {
  ensureEmp015Database();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys (idem_key, resource_type, resource_id, created_at)
       VALUES (?, 'EMP015_VERSION_COMPARE', ?, ?)`
    ).run(comp.idempotencyKey, comp.comparisonId, comp.createdAt);

    db.prepare(
      `INSERT INTO emp015_version_comparisons (
        comparison_id, idempotency_key, strategy_id, timeframe,
        old_version, new_version, verdict, payload_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      comp.comparisonId,
      comp.idempotencyKey,
      comp.strategyId,
      comp.timeframe,
      comp.oldVersion.versionTag,
      comp.newVersion.versionTag,
      comp.verdict,
      JSON.stringify(comp),
      actorId,
      comp.createdAt
    );
  });
  tx();

  appendAuditLog(actorId, actorRole, 'EMP015_COMPARE_VERSIONS', 'emp015_version_comparisons', comp.comparisonId, {
    strategyId: comp.strategyId,
    oldVersion: comp.oldVersion.versionTag,
    newVersion: comp.newVersion.versionTag,
    verdict: comp.verdict,
  });
}

export function listVersionComparisons(limit = 20): VersionComparisonResult[] {
  ensureEmp015Database();
  const rows = db
    .prepare(`SELECT payload_json FROM emp015_version_comparisons ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as VersionComparisonResult);
}

export function recordEmp015Error(params: {
  category: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  message: string;
  context: Record<string, unknown>;
  actorId: string;
}): void {
  ensureEmp015Database();
  const id = `ERR15-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp015_errors (error_id, category, severity, message, context_json, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.category, params.severity, params.message, JSON.stringify(params.context), params.actorId, now);

  db.prepare(
    `INSERT INTO error_registry (id, category, severity, title, root_cause, corrective_action, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'DETECTED', ?, ?, ?)`
  ).run(
    id,
    params.category,
    params.severity,
    `EMP-015: ${params.category}`,
    params.message,
    'مراجعة المدخلات أو بيانات العقد أو تحيّز البيانات',
    params.actorId,
    now,
    now
  );
}

export function listEmp015Errors(limit = 30) {
  ensureEmp015Database();
  return db
    .prepare(`SELECT * FROM emp015_errors ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Array<{
    error_id: string;
    category: string;
    severity: string;
    message: string;
    context_json: string;
    actor_id: string;
    created_at: string;
  }>;
}

export function saveTestExecutionResult(record: Emp015TestExecutionRecord): void {
  ensureEmp015Database();
  db.prepare(
    `UPDATE emp015_test_executions
     SET status = ?, evidence = ?, duration_ms = ?, executed_at = ?
     WHERE test_id = ?`
  ).run(record.status, record.evidence, record.durationMs, record.executedAt, record.testId);
}

export function listTestExecutions(): Emp015TestExecutionRecord[] {
  ensureEmp015Database();
  const rows = db
    .prepare(`SELECT * FROM emp015_test_executions ORDER BY test_id ASC`)
    .all() as Array<{
    test_id: string;
    title_ar: string;
    title_en: string;
    category: string;
    status: 'PASS' | 'FAIL' | 'NOT_RUN';
    evidence: string;
    duration_ms: number;
    executed_at: string | null;
  }>;
  return rows.map((r) => ({
    testId: r.test_id,
    titleAr: r.title_ar,
    titleEn: r.title_en,
    category: r.category,
    status: r.status,
    evidence: r.evidence,
    durationMs: r.duration_ms,
    executedAt: r.executed_at,
  }));
}

export function getEmp015IntegrationStatuses(): Emp015IntegrationStatus[] {
  ensureEmp015Database();
  const now = new Date().toISOString();
  const statuses: Emp015IntegrationStatus[] = [];

  // 1. Local SQLite Database
  try {
    const expCount = (db.prepare(`SELECT COUNT(*) as c FROM emp015_experiments`).get() as { c: number }).c;
    statuses.push({
      unitId: 'SQLITE_DB',
      label: 'التخزين الدائم (data/supreme_gold.db)',
      status: 'CONNECTED',
      reason: `متصل ومفعل (${expCount} تجربة مسجلة دون إخفاء).`,
      checkedAt: now,
    });
  } catch (err) {
    statuses.push({
      unitId: 'SQLITE_DB',
      label: 'التخزين الدائم (data/supreme_gold.db)',
      status: 'BLOCKED',
      reason: err instanceof Error ? err.message : 'SQLite unavailable',
      checkedAt: now,
    });
  }

  // 2. Verified Market Data (`market_data` where is_demo = 0)
  const verifiedCounts = db
    .prepare(
      `SELECT timeframe, COUNT(*) as cnt FROM market_data WHERE symbol = 'XAUUSD' AND is_demo = 0 GROUP BY timeframe`
    )
    .all() as Array<{ timeframe: string; cnt: number }>;
  const totalVerified = verifiedCounts.reduce((a, b) => a + b.cnt, 0);
  statuses.push({
    unitId: 'VERIFIED_MARKET_DATA',
    label: 'بيانات السوق الموثقة (XAUUSD Real Feed)',
    status: totalVerified >= 180 ? 'CONNECTED' : 'PENDING',
    reason:
      totalVerified >= 180
        ? `متاح (${verifiedCounts.map((v) => `${v.timeframe}:${v.cnt}`).join(', ')}).`
        : `PENDING: لا توجد شموع حقيقية كافية في market_data (المتاح: ${totalVerified} شمعة حقيقية غير تجريبية؛ المطلوب >= 180 للتقسيم مع Purging/Embargo).`,
    checkedAt: now,
  });

  // 3. Broker Cent Account Specification (`emp011_broker_specifications`)
  const centSpec = resolveBrokerCentSpecFromDb();
  statuses.push({
    unitId: 'BROKER_CENT_SPEC',
    label: 'مواصفات عقد XAUUSD لحساب السنت (EMP-011)',
    status: centSpec ? 'CONNECTED' : 'PENDING',
    reason: centSpec
      ? `متصلة ومؤكدة (${centSpec.specId} · ${centSpec.source}).`
      : 'PENDING: لم تُؤكد مواصفات عقد Cent Account في emp011_broker_specifications بعد (يتطلب تأكيداً صريحاً أو تزويد Spec موثق).',
    checkedAt: now,
  });

  // 4. Institutional Event & Audit Ledger (`system_events` + `audit_logs` + `idempotency_keys`)
  statuses.push({
    unitId: 'EVENT_AUDIT_BUS',
    label: 'سجل الأحداث والتدقيق ومنع التكرار (SQLite Ledger)',
    status: 'CONNECTED',
    reason: 'متصل فعلياً بجداول system_events و idempotency_keys و audit_logs.',
    checkedAt: now,
  });

  // 5. External Market / MT5 / TwelveData Feeds (check connectivity_checks)
  const connRows = db
    .prepare(`SELECT service_key, connection_status FROM connectivity_checks WHERE service_key IN ('mt5_bridge', 'historical_data_api', 'market_data_api')`)
    .all() as Array<{ service_key: string; connection_status: string }>;
  const anyExternalConnected = connRows.some((r) => r.connection_status === 'CONNECTED');
  statuses.push({
    unitId: 'EXTERNAL_FEEDS',
    label: 'موصلات السوق الخارجية (MT5 Bridge / TwelveData)',
    status: anyExternalConnected ? 'CONNECTED' : 'PENDING',
    reason: anyExternalConnected
      ? 'مزود خارجي واحد على الأقل متصل.'
      : `PENDING: الموصلات الخارجية غير مهيأة أو في وضع STANDBY (${connRows.map((c) => `${c.service_key}=${c.connection_status}`).join(', ')}).`,
    checkedAt: now,
  });

  return statuses;
}
