import { db } from '../../../server/db.ts';
import { getPostgresConnectionStatus } from '../../database/repositories/postgresEmp005Repo.ts';
import { ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import { EMP005_REPORT_TYPES } from '../../database/schemas/entities.ts';
import { getActiveRegimeConfig } from '../features/featureAndRegimeEngine.ts';
import { probeEmp005PythonWorker } from '../integrations/pythonWorkerClient.ts';

export async function getEmp005FullState() {
  ensureEmp005Database();

  const agentRow = db
    .prepare(`SELECT id, code, name_ar, name_en, role_title, supervisor_id, status, implementation_status, test_status, approval_status, independence_level, last_updated FROM agents WHERE id = 'EMP-005'`)
    .get() as Record<string, unknown> | undefined;

  const engines = db.prepare(`SELECT * FROM emp005_engine_status ORDER BY engine_id ASC`).all() as Array<Record<string, unknown>>;
  const projects = db.prepare(`SELECT * FROM emp005_research_projects ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;
  const hypotheses = db.prepare(`SELECT * FROM emp005_hypotheses ORDER BY updated_at DESC`).all() as Array<Record<string, unknown>>;
  const strategies = db.prepare(`SELECT * FROM emp005_strategies ORDER BY updated_at DESC`).all() as Array<Record<string, unknown>>;
  const strategyVersions = db.prepare(`SELECT version_id, strategy_id, version, hypothesis_id, spec_json, config_hash, locked, status, created_by, created_at FROM emp005_strategy_versions ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;
  const instrumentSpecs = db.prepare(`SELECT * FROM emp005_instrument_specs ORDER BY spec_id ASC`).all() as Array<Record<string, unknown>>;
  const datasets = db
    .prepare(`SELECT dataset_id, dataset_version, instrument, timeframe, source_name, origin_tag, candle_count, quality_status, quality_report_json, data_hash, storage_uri, split_locked, created_by, created_at FROM emp005_datasets ORDER BY created_at DESC LIMIT 30`)
    .all() as Array<Record<string, unknown>>;
  const experiments = db.prepare(`SELECT * FROM emp005_experiments ORDER BY created_at DESC LIMIT 30`).all() as Array<Record<string, unknown>>;
  const trials = db.prepare(`SELECT * FROM emp005_experiment_trials ORDER BY created_at DESC LIMIT 120`).all() as Array<Record<string, unknown>>;
  const backtests = db.prepare(`SELECT * FROM emp005_backtests ORDER BY created_at DESC LIMIT 25`).all() as Array<Record<string, unknown>>;
  const orders = db.prepare(`SELECT * FROM emp005_orders ORDER BY rowid DESC LIMIT 80`).all() as Array<Record<string, unknown>>;
  const fills = db.prepare(`SELECT * FROM emp005_fills ORDER BY rowid DESC LIMIT 80`).all() as Array<Record<string, unknown>>;
  const positions = db.prepare(`SELECT * FROM emp005_positions ORDER BY rowid DESC LIMIT 80`).all() as Array<Record<string, unknown>>;
  const trades = db.prepare(`SELECT * FROM emp005_trades ORDER BY rowid DESC LIMIT 120`).all() as Array<Record<string, unknown>>;
  const validationRuns = db.prepare(`SELECT * FROM emp005_validation_runs ORDER BY created_at DESC LIMIT 30`).all() as Array<Record<string, unknown>>;
  const walkForwardRuns = db.prepare(`SELECT * FROM emp005_walk_forward_runs ORDER BY created_at DESC LIMIT 20`).all() as Array<Record<string, unknown>>;
  const monteCarloRuns = db.prepare(`SELECT * FROM emp005_monte_carlo_runs ORDER BY created_at DESC LIMIT 20`).all() as Array<Record<string, unknown>>;
  const failureRecords = db.prepare(`SELECT * FROM emp005_failure_records ORDER BY created_at DESC LIMIT 40`).all() as Array<Record<string, unknown>>;
  const approvalRecords = db.prepare(`SELECT * FROM emp005_approval_records ORDER BY decided_at DESC LIMIT 40`).all() as Array<Record<string, unknown>>;
  const handoffs = db.prepare(`SELECT * FROM emp005_handoffs ORDER BY created_at DESC LIMIT 40`).all() as Array<Record<string, unknown>>;
  const reports = db
    .prepare(`SELECT report_id, report_type, strategy_id, dataset_id, operational_status, data_origin, output_hash, artifact_uri, created_by, created_at FROM emp005_reports ORDER BY created_at DESC LIMIT 40`)
    .all() as Array<Record<string, unknown>>;
  const auditLogs = db.prepare(`SELECT * FROM emp005_audit_logs ORDER BY rowid DESC LIMIT 60`).all() as Array<Record<string, unknown>>;
  const tests = db.prepare(`SELECT * FROM emp005_test_executions ORDER BY test_id ASC`).all() as Array<Record<string, unknown>>;

  const pythonBridge = await probeEmp005PythonWorker();
  const postgresStatus = getPostgresConnectionStatus();
  const regimeConfig = getActiveRegimeConfig();

  const passedTests = tests.filter((t) => t.status === 'PASS').length;
  const failedTests = tests.filter((t) => t.status === 'FAIL').length;

  return {
    identity: {
      employeeId: 'EMP-005',
      officialName: 'TITAN QUANT SUPREME',
      role: 'QUANTITATIVE STRATEGY ENGINEER',
      manager: 'MGR-002 — DIRECTOR OF STRATEGY & OPPORTUNITIES',
      ceo: 'CEO-001 — SUPREME AI CEO',
      instrument: 'XAUUSD',
      primaryTimeframe: 'M15',
      supportingTimeframes: ['H1', 'H4'],
      liveTradingAuthority: false,
      agentRecord: agentRow ?? null,
    },
    counts: {
      enginesTotal: engines.length,
      enginesTested: engines.filter((e) => e.status === 'TESTED' || e.status === 'APPROVED').length,
      hypothesesCount: hypotheses.length,
      strategiesCount: strategies.length,
      datasetsCount: datasets.length,
      backtestsCount: backtests.length,
      experimentsCount: experiments.length,
      failuresCount: failureRecords.length,
      reportsCount: reports.length,
      testsTotal: tests.length,
      testsPassed: passedTests,
      testsFailed: failedTests,
    },
    infrastructure: {
      activeDatabase: 'SQLite (WAL) + Path-Confined File Storage (EMP_005_QUANT/storage)',
      postgresStatus,
      pythonBridge,
      regimeConfig,
      reportTypes: EMP005_REPORT_TYPES,
    },
    engines,
    projects,
    hypotheses,
    strategies,
    strategyVersions,
    instrumentSpecs,
    datasets,
    experiments,
    trials,
    backtests,
    orders,
    fills,
    positions,
    trades,
    validationRuns,
    walkForwardRuns,
    monteCarloRuns,
    failureRecords,
    approvalRecords,
    handoffs,
    reports,
    auditLogs,
    tests,
  };
}
