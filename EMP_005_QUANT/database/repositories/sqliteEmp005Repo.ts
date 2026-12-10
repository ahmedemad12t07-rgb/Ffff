import crypto from 'crypto';
import { db } from '../../../server/db.ts';
import { sha256Hex } from '../../backend/storage/artifactStore.ts';
import {
  BASELINE_STRATEGIES,
  DEFAULT_EMP005_REGIME_CONFIG,
  DEFAULT_XAUUSD_INSTRUMENT_SPECS,
} from '../../configuration/xauusdDefaultSpecs.ts';
import { EMP005_OFFICIAL_25_ENGINES } from '../schemas/entities.ts';

let initialized = false;

export function ensureEmp005Database(): void {
  if (initialized) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS emp005_research_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      primary_timeframe TEXT NOT NULL DEFAULT 'M15',
      objective TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_hypotheses (
      hypothesis_id TEXT PRIMARY KEY,
      project_id TEXT,
      title TEXT NOT NULL,
      problem_statement TEXT NOT NULL,
      mathematical_rationale TEXT NOT NULL,
      regime_assumption TEXT NOT NULL,
      expected_failure_modes_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      evidence_summary TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_strategies (
      strategy_id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      current_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      review_status TEXT NOT NULL DEFAULT 'UNREVIEWED',
      approval_status TEXT NOT NULL DEFAULT 'NOT_APPROVED',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_strategy_versions (
      version_id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL REFERENCES emp005_strategies(strategy_id),
      version TEXT NOT NULL,
      hypothesis_id TEXT,
      spec_json TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      locked INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(strategy_id, version)
    );

    CREATE TABLE IF NOT EXISTS emp005_instrument_specs (
      spec_id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL DEFAULT 'XAUUSD',
      version TEXT NOT NULL,
      broker_name TEXT NOT NULL,
      pip_size REAL,
      tick_size REAL,
      tick_value REAL,
      point_value REAL,
      contract_size REAL,
      lot_min REAL,
      lot_max REAL,
      lot_step REAL,
      price_decimals INTEGER,
      commission_per_lot REAL,
      swap_long_points REAL,
      swap_short_points REAL,
      session_hours_json TEXT NOT NULL,
      margin_requirement_pct REAL,
      is_complete INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_datasets (
      dataset_id TEXT PRIMARY KEY,
      dataset_version TEXT NOT NULL,
      instrument TEXT NOT NULL DEFAULT 'XAUUSD',
      timeframe TEXT NOT NULL,
      source_name TEXT NOT NULL,
      origin_tag TEXT NOT NULL,
      candle_count INTEGER NOT NULL,
      quality_status TEXT NOT NULL,
      quality_report_json TEXT NOT NULL,
      data_hash TEXT NOT NULL,
      storage_uri TEXT NOT NULL,
      candles_json TEXT NOT NULL,
      split_locked INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_dataset_manifests (
      manifest_id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL REFERENCES emp005_datasets(dataset_id),
      manifest_json TEXT NOT NULL,
      manifest_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_regime_configs (
      config_version TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_experiments (
      experiment_id TEXT PRIMARY KEY,
      project_id TEXT,
      hypothesis_id TEXT,
      strategy_id TEXT,
      strategy_version TEXT NOT NULL,
      dataset_id TEXT,
      experiment_type TEXT NOT NULL,
      data_hash TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      output_hash TEXT NOT NULL,
      random_seed INTEGER NOT NULL,
      code_version TEXT NOT NULL,
      status TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      artifact_uri TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_experiment_trials (
      trial_id TEXT PRIMARY KEY,
      experiment_id TEXT NOT NULL REFERENCES emp005_experiments(experiment_id),
      trial_index INTEGER NOT NULL,
      params_json TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      objective_score REAL NOT NULL,
      is_rejected INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_backtests (
      backtest_id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      strategy_version TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      spec_id TEXT NOT NULL,
      split_type TEXT NOT NULL,
      cost_model TEXT NOT NULL,
      conflict_policy TEXT NOT NULL,
      data_hash TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      output_hash TEXT NOT NULL,
      random_seed INTEGER NOT NULL,
      total_trades INTEGER NOT NULL,
      net_pnl REAL NOT NULL,
      gross_pnl REAL NOT NULL,
      total_costs REAL NOT NULL,
      profit_factor REAL,
      expectancy REAL,
      sharpe_ratio REAL,
      max_drawdown_pct REAL NOT NULL,
      equity_curve_json TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      events_json TEXT NOT NULL,
      events_count INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_orders (
      order_id TEXT PRIMARY KEY,
      backtest_id TEXT NOT NULL,
      sequence_number INTEGER NOT NULL,
      order_type TEXT NOT NULL,
      side TEXT NOT NULL,
      requested_qty REAL NOT NULL,
      filled_qty REAL NOT NULL,
      requested_price REAL NOT NULL,
      status TEXT NOT NULL,
      rejection_reason TEXT,
      created_time_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_fills (
      fill_id TEXT PRIMARY KEY,
      backtest_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      sequence_number INTEGER NOT NULL,
      fill_qty REAL NOT NULL,
      fill_price REAL NOT NULL,
      spread_cost REAL NOT NULL,
      slippage_cost REAL NOT NULL,
      commission_cost REAL NOT NULL,
      fill_time_utc TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_positions (
      position_id TEXT PRIMARY KEY,
      backtest_id TEXT NOT NULL,
      side TEXT NOT NULL,
      qty REAL NOT NULL,
      entry_price REAL NOT NULL,
      stop_loss REAL NOT NULL,
      take_profit REAL NOT NULL,
      status TEXT NOT NULL,
      opened_at_utc TEXT NOT NULL,
      closed_at_utc TEXT
    );

    CREATE TABLE IF NOT EXISTS emp005_trades (
      trade_id TEXT PRIMARY KEY,
      backtest_id TEXT NOT NULL,
      position_id TEXT NOT NULL,
      side TEXT NOT NULL,
      qty REAL NOT NULL,
      entry_time_utc TEXT NOT NULL,
      exit_time_utc TEXT NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL NOT NULL,
      gross_pnl REAL NOT NULL,
      spread_cost REAL NOT NULL,
      slippage_cost REAL NOT NULL,
      commission_cost REAL NOT NULL,
      swap_cost REAL NOT NULL,
      net_pnl REAL NOT NULL,
      mae_points REAL NOT NULL,
      mfe_points REAL NOT NULL,
      exit_reason TEXT NOT NULL,
      ambiguous_intrabar INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS emp005_validation_runs (
      validation_id TEXT PRIMARY KEY,
      backtest_id TEXT NOT NULL,
      validation_type TEXT NOT NULL,
      passed INTEGER NOT NULL,
      deflated_sharpe REAL,
      pbo_score REAL,
      overfitting_warning INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_walk_forward_runs (
      wf_id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      windows_count INTEGER NOT NULL,
      oos_retention_ratio REAL,
      passed INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_monte_carlo_runs (
      mc_id TEXT PRIMARY KEY,
      backtest_id TEXT NOT NULL,
      simulations_count INTEGER NOT NULL,
      random_seed INTEGER NOT NULL,
      p5_final_equity REAL NOT NULL,
      p50_final_equity REAL NOT NULL,
      p95_final_equity REAL NOT NULL,
      p95_max_dd_pct REAL NOT NULL,
      ruin_probability REAL NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_failure_records (
      failure_id TEXT PRIMARY KEY,
      strategy_id TEXT NOT NULL,
      backtest_id TEXT,
      failure_category TEXT NOT NULL,
      severity TEXT NOT NULL,
      evidence_summary TEXT NOT NULL,
      remediation_note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_approval_records (
      approval_id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      authority_role TEXT NOT NULL,
      decision TEXT NOT NULL,
      notes TEXT NOT NULL,
      decided_by TEXT NOT NULL,
      decided_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_handoffs (
      handoff_id TEXT PRIMARY KEY,
      target_unit TEXT NOT NULL,
      contract_version TEXT NOT NULL,
      strategy_id TEXT,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_reports (
      report_id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      strategy_id TEXT,
      dataset_id TEXT,
      operational_status TEXT NOT NULL,
      data_origin TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      output_hash TEXT NOT NULL,
      artifact_uri TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_audit_logs (
      audit_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      record_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_engine_status (
      engine_id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      name_en TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      input_schema TEXT NOT NULL,
      output_schema TEXT NOT NULL,
      dependencies_json TEXT NOT NULL,
      error_handling_policy TEXT NOT NULL,
      status TEXT NOT NULL,
      last_evidence TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS emp005_test_executions (
      test_id TEXT PRIMARY KEY,
      suite TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      expected_result TEXT NOT NULL,
      actual_result TEXT,
      status TEXT NOT NULL DEFAULT 'NOT_RUN',
      evidence TEXT NOT NULL DEFAULT 'Awaiting automated test execution',
      executed_at TEXT
    );

    -- Immutability triggers (prevent silent tampering with audit logs, reports, or negative experiment trials)
    CREATE TRIGGER IF NOT EXISTS trg_emp005_audit_no_update
    BEFORE UPDATE ON emp005_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-005 IMMUTABLE AUDIT LOG: UPDATE FORBIDDEN');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emp005_audit_no_delete
    BEFORE DELETE ON emp005_audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'EMP-005 IMMUTABLE AUDIT LOG: DELETE FORBIDDEN');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emp005_reports_no_update
    BEFORE UPDATE ON emp005_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-005 IMMUTABLE REPORT: UPDATE FORBIDDEN');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emp005_reports_no_delete
    BEFORE DELETE ON emp005_reports
    BEGIN
      SELECT RAISE(ABORT, 'EMP-005 IMMUTABLE REPORT: DELETE FORBIDDEN');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emp005_trials_no_delete
    BEFORE DELETE ON emp005_experiment_trials
    BEGIN
      SELECT RAISE(ABORT, 'EMP-005 RESEARCH INTEGRITY: DELETE EXPERIMENT TRIAL FORBIDDEN');
    END;
  `);

  seedEmp005Defaults();
  initialized = true;
}

export function appendEmp005AuditLog(
  actorId: string,
  actorRole: string,
  action: string,
  entityType: string,
  entityId: string,
  payload: Record<string, unknown>
): string {
  ensureEmp005Database();
  const prevRow = db
    .prepare(`SELECT record_hash FROM emp005_audit_logs ORDER BY rowid DESC LIMIT 1`)
    .get() as { record_hash: string } | undefined;
  const prevHash = prevRow?.record_hash ?? 'GENESIS_EMP005_00000000000000000000000000000000';
  const createdAt = new Date().toISOString();
  const auditId = `AUD5-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const payloadJson = JSON.stringify(payload);
  const recordHash = sha256Hex(`${prevHash}|${auditId}|${actorId}|${actorRole}|${action}|${entityType}|${entityId}|${payloadJson}|${createdAt}`);
  db.prepare(
    `INSERT INTO emp005_audit_logs (
      audit_id, actor_id, actor_role, action, entity_type, entity_id, payload_json, prev_hash, record_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(auditId, actorId, actorRole, action, entityType, entityId, payloadJson, prevHash, recordHash, createdAt);
  return auditId;
}

function seedEmp005Defaults(): void {
  const now = new Date().toISOString();

  // Seed institutional RBAC roles for EMP-005 separation of duties
  const roles: Array<[string, string, string, number, string[]]> = [
    ['EMP_005', 'مهندس الاستراتيجيات الكمي EMP-005', 'صياغة الفرضيات وبناء الاستراتيجيات والمحاكاة البحثية بدون صلاحية اعتماد ذاتي أو تداول حقيقي', 55, ['view_dashboard', 'view_market', 'run_analysis', 'run_backtests', 'manage_strategies', 'manage_reports']],
    ['MGR_002', 'مدير الاستراتيجيات MGR-002', 'إدارة ومراجعة الاستراتيجيات الكمية وتسليمها للمخاطر والتدقيق', 75, ['view_dashboard', 'view_market', 'manage_strategies', 'run_backtests', 'manage_tasks', 'manage_reports']],
    ['MGR_003', 'مدير المخاطر MGR-003', 'اعتماد أو رفض مخاطر الاستراتيجيات وحدود رأس المال بشكل مستقل', 80, ['view_dashboard', 'view_market', 'manage_risk', 'manage_reports']],
    ['MGR_004', 'مدير التدقيق والجودة MGR-004', 'اعتماد ومراجعة الجودة والاستقلالية بشكل مستقل', 85, ['view_dashboard', 'view_market', 'audit_logs', 'manage_reports']],
    ['EMP_014', 'مدقق الجودة الكمي EMP-014', 'مراجعة النزاهة البحثية وبوابات القبول', 65, ['view_dashboard', 'audit_logs', 'manage_reports']],
    ['EMP_015', 'مراقب الانحراف والأداء EMP-015', 'متابعة الأداء والانحراف وتكاليف الاختبارات', 65, ['view_dashboard', 'manage_reports']],
  ];
  const insRole = db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`);
  const insPerm = db.prepare(`INSERT OR IGNORE INTO permissions (role_id, permission_key, allowed) VALUES (?, ?, 1)`);
  for (const [id, arName, desc, rank, perms] of roles) {
    insRole.run(id, id, arName, desc, rank);
    for (const pk of perms) {
      insPerm.run(id, pk);
    }
  }

  // Update EMP-005 agent identity without resetting persisted status/test/approval state
  db.prepare(
    `UPDATE agents
     SET name_ar = ?, name_en = ?, role_title = ?, supervisor_id = 'MGR-002',
         status = COALESCE(NULLIF(status, ''), 'IDLE'),
         implementation_status = 'IMPLEMENTED',
         test_status = COALESCE(NULLIF(test_status, ''), 'NOT_TESTED'),
         approval_status = COALESCE(NULLIF(approval_status, ''), 'NOT_APPROVED'),
         independence_level = 'NO_LIVE_TRADING_RESEARCH_ONLY',
         responsibilities_json = ?, permissions_json = ?
     WHERE id = 'EMP-005'`
  ).run(
    'مهندس الاستراتيجيات الكمي TITAN QUANT SUPREME',
    'TITAN QUANT SUPREME — Quantitative Strategy Engineer',
    'Quantitative Strategy Engineering, Event-Driven Simulation & Statistical Validation Unit',
    JSON.stringify([
      'صياغة الفرضيات وبناء مواصفات الاستراتيجيات الكمية لـ XAUUSD (M15/H1/H4)',
      'تشغيل محاكي الاختبار التاريخي المدفوع بالأحداث وتكاليف التداول الأربعة',
      'إجراء التحقق الإحصائي وOOS وWalk-Forward وكشف الإفراط في الملاءمة ومونت كارلو بدون صلاحية تداول حقيقي',
    ]),
    JSON.stringify(['quantitative_research', 'event_driven_backtest', 'statistical_validation', 'zero_live_trading'])
  );

  // Seed default Research Project
  db.prepare(
    `INSERT OR IGNORE INTO emp005_research_projects (
      project_id, title, instrument, primary_timeframe, objective, status, created_by, created_at
    ) VALUES ('PRJ-EMP5-001', 'XAUUSD M15 Systematic Strategy Engineering', 'XAUUSD', 'M15',
      'Research, validate, stress-test and independently audit systematic XAUUSD strategies under realistic broker assumptions without live execution.',
      'ACTIVE', 'EMP-005', ?)`
  ).run(now);

  // Seed 2 Hypotheses
  const insHyp = db.prepare(
    `INSERT OR IGNORE INTO emp005_hypotheses (
      hypothesis_id, project_id, title, problem_statement, mathematical_rationale, regime_assumption,
      expected_failure_modes_json, status, evidence_summary, created_by, created_at, updated_at
    ) VALUES (?, 'PRJ-EMP5-001', ?, ?, ?, ?, ?, 'DRAFT', 'Awaiting backtest & OOS validation', 'EMP-005', ?, ?)`
  );
  insHyp.run(
    'HYP-EMP5-001',
    'Causal M15 EMA Trend Continuation with H1 Alignment',
    'Unfiltered M15 crossovers suffer whipsaws during low-ADX consolidation.',
    'Conditioning causal EMA(12/26) crosses on ADX(14)>=18 and completed H1 EMA slope should improve payoff ratio over random entry.',
    'TRENDING_UP / TRENDING_DOWN',
    JSON.stringify(['COST_ERODED', 'REGIME_DEPENDENT', 'OVERFIT']),
    now,
    now
  );
  insHyp.run(
    'HYP-EMP5-002',
    'Volatility-Gated Z-Score Mean Reversion',
    'Mean reversion fails sharply when XAUUSD enters breakout macro expansion.',
    'Restricting Close Z-Score(20) extremes and Wilder RSI(14) entries to ADX(14)<=26 limits tail exposure during trends.',
    'RANGING',
    JSON.stringify(['TAIL_RISK', 'REGIME_DEPENDENT']),
    now,
    now
  );

  // Seed XAUUSD Instrument Specs
  const insSpec = db.prepare(
    `INSERT OR IGNORE INTO emp005_instrument_specs (
      spec_id, symbol, version, broker_name, pip_size, tick_size, tick_value, point_value, contract_size,
      lot_min, lot_max, lot_step, price_decimals, commission_per_lot, swap_long_points, swap_short_points,
      session_hours_json, margin_requirement_pct, is_complete, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const s of DEFAULT_XAUUSD_INSTRUMENT_SPECS) {
    insSpec.run(
      s.specId, s.symbol, s.version, s.brokerName,
      s.pipSize, s.tickSize, s.tickValue, s.pointValue, s.contractSize,
      s.lotMin, s.lotMax, s.lotStep, s.priceDecimals,
      s.commissionPerLot, s.swapLongPoints, s.swapShortPoints,
      JSON.stringify(s.sessionHoursUtc), s.marginRequirementPct, s.isComplete ? 1 : 0, now
    );
  }

  // Seed Regime Config
  db.prepare(
    `INSERT OR IGNORE INTO emp005_regime_configs (config_version, config_json, updated_by, updated_at)
     VALUES (?, ?, 'SYSTEM', ?)`
  ).run(DEFAULT_EMP005_REGIME_CONFIG.version, JSON.stringify(DEFAULT_EMP005_REGIME_CONFIG), now);

  // Seed 2 Baseline Strategies + Immutable Versions
  const insStrat = db.prepare(
    `INSERT OR IGNORE INTO emp005_strategies (
      strategy_id, code, name, category, current_version, status, review_status, approval_status, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'UNREVIEWED', 'NOT_APPROVED', 'EMP-005', ?, ?)`
  );
  const insVer = db.prepare(
    `INSERT OR IGNORE INTO emp005_strategy_versions (
      version_id, strategy_id, version, hypothesis_id, spec_json, config_hash, locked, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 'SPECIFIED', 'EMP-005', ?)`
  );
  for (const st of BASELINE_STRATEGIES) {
    const sid = st.strategyId!;
    const ver = st.version || '1.0.0';
    insStrat.run(sid, st.code, st.name, st.category, ver, st.status || 'SPECIFIED', now, now);
    insVer.run(`${sid}@${ver}`, sid, ver, st.hypothesisId || null, JSON.stringify(st), sha256Hex(st), now);
  }

  // Seed All 25 Official Engines
  const insEng = db.prepare(
    `INSERT OR IGNORE INTO emp005_engine_status (
      engine_id, code, name_en, name_ar, category, description, input_schema, output_schema,
      dependencies_json, error_handling_policy, status, last_evidence, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const eng of EMP005_OFFICIAL_25_ENGINES) {
    const ev = eng.engine_id === 'ENG-25'
      ? 'EMP005_PYTHON_WORKER_URL not configured in environment (DEGRADED remote service; local TypeScript core active)'
      : 'Implemented and registered; awaiting full AT/EX test verification';
    insEng.run(
      eng.engine_id,
      eng.code,
      eng.name_en,
      eng.name_ar,
      eng.category,
      eng.description,
      eng.input_schema,
      eng.output_schema,
      JSON.stringify(eng.dependencies),
      eng.error_handling_policy,
      eng.default_status,
      ev,
      now
    );
  }

  // Seed 48 Automated Tests: AT-001..AT-030 (30), EX-001..EX-012 (12), SEC-001..SEC-006 (6)
  const tests: Array<[string, string, string, string, string]> = [
    ['AT-001', 'CORE_ACCEPTANCE', 'Data Integrity', 'Missing OHLC gaps & duplicate UTC timestamps detected and flagged without silent fill', 'Gap count > 0, duplicate blocked'],
    ['AT-002', 'CORE_ACCEPTANCE', 'Data Integrity', 'Corrupted OHLC (High<Low, close<=0, NaN) rejected cleanly', 'qualityStatus=INVALID & blocked'],
    ['AT-003', 'CORE_ACCEPTANCE', 'Lookahead', 'Causal features enforce KnownAtTime <= DecisionTime', 'Zero future value contamination on prefix perturbation'],
    ['AT-004', 'CORE_ACCEPTANCE', 'Multi-Timeframe', 'H1/H4 higher-timeframe alignment uses only completed bars', 'Unclosed higher-TF bar strictly excluded'],
    ['AT-005', 'CORE_ACCEPTANCE', 'Event Backtest', 'Deterministic event-driven queue generates identical replay OUTPUT_HASH', 'Exact hash & trade match across two runs'],
    ['AT-006', 'CORE_ACCEPTANCE', 'Execution Realism', 'Same-bar SL & TP conflict resolves conservatively (SL first, never favorable)', 'CONSERVATIVE_SL_FIRST + ambiguousIntrabar=true'],
    ['AT-007', 'CORE_ACCEPTANCE', 'Costs', 'All 4 transaction cost models deduct spread, slippage, commission, swap without double counting', 'Net = Gross - (Spread + Slippage + Commission + Swap)'],
    ['AT-008', 'CORE_ACCEPTANCE', 'Instrument Spec', 'Missing/incomplete XAUUSD broker specification blocks simulation', 'Throws BLOCKED_MISSING_INSTRUMENT_SPEC'],
    ['AT-009', 'CORE_ACCEPTANCE', 'Research Integrity', 'Chronological Dev/Val/Locked Final Test split + Locked Test blocks tuning', 'Locked split blocks mutation'],
    ['AT-010', 'CORE_ACCEPTANCE', 'Statistical Validation', 'Expectancy, PF, Sharpe, Sortino, Calmar, VaR, CVaR(95%), MAE/MFE & CI calculated', 'Exact quantitative metrics & low-sample warning (<30)'],
    ['AT-011', 'CORE_ACCEPTANCE', 'Walk-Forward', 'Rolling & Expanding Walk-Forward windows compute OOS retention ratio', 'Windows metrics & retention score'],
    ['AT-012', 'CORE_ACCEPTANCE', 'Optimization', 'Grid/Random/Bayesian optimization logs ALL trials including failed trials', 'Total trials saved without cherry-picking'],
    ['AT-013', 'CORE_ACCEPTANCE', 'Overfitting', 'DSR, PBO & Stability score emit OVERFITTING_WARNING on unstable overfit sweep', 'overfittingWarning=true detected'],
    ['AT-014', 'CORE_ACCEPTANCE', 'Monte Carlo', 'Seeded Trade-Order & Block Bootstrap produces P5/P50/P95 & Ruin Prob deterministically', 'Identical MC distributions for identical seed'],
    ['AT-015', 'CORE_ACCEPTANCE', 'Stress Testing', '2x cost shock, +/-10%/20% perturbation & regime breakdown executed', 'Stress matrix populated honestly'],
    ['AT-016', 'CORE_ACCEPTANCE', 'Portfolio Research', 'Correlation & overlap computed and labeled NOT APPROVED POSITION SIZING', 'MGR-003 boundary label enforced'],
    ['AT-017', 'CORE_ACCEPTANCE', 'Failure Intelligence', 'Failed strategy classified into 9-class failure taxonomy & persisted', 'Negative experiment & failure preserved'],
    ['AT-018', 'CORE_ACCEPTANCE', 'Hypothesis Workflow', 'Negative hypothesis experiments retained permanently (DELETE blocked)', 'Trigger/policy blocks trial deletion'],
    ['AT-019', 'CORE_ACCEPTANCE', 'Regime Engine', 'Configurable regime thresholds alter classification predictably', 'Regime shifts with custom config'],
    ['AT-020', 'CORE_ACCEPTANCE', 'Order Lifecycle', 'Partial fill & insufficient margin / ruin halt order transitions enforced', 'PARTIAL_FILL & REJECTED states verified'],
    ['AT-021', 'CORE_ACCEPTANCE', 'Bid/Ask', 'Long buys Ask & exits Bid; Short sells Bid & exits Ask', 'Exact Bid/Ask spread execution verified'],
    ['AT-022', 'CORE_ACCEPTANCE', 'Price Gaps', 'Gap open past Stop Loss fills at Gap Open price (not impossible original SL)', 'Fill price equals gap Open'],
    ['AT-023', 'CORE_ACCEPTANCE', 'Reproducibility', 'DATA_HASH, CONFIG_HASH, CODE_VERSION, SEED, OUTPUT_HASH match deterministically', 'Replay parity verified'],
    ['AT-024', 'CORE_ACCEPTANCE', 'Reporting', 'All 16 report types generate valid JSON & formula-sanitized CSV', '16 report types & CSV =cmd neutralised'],
    ['AT-025', 'CORE_ACCEPTANCE', 'Governance', 'EMP-005 role blocked from self-approving strategy/audit gates', '403 SEPARATION_OF_DUTIES_VIOLATION'],
    ['AT-026', 'CORE_ACCEPTANCE', 'Mandate Guard', 'Live trade execution route returns 403 EMP005_NO_LIVE_TRADING_AUTHORITY', 'Hard block enforced'],
    ['AT-027', 'CORE_ACCEPTANCE', 'Handoffs', 'Institutional handoffs to MGR-002/MGR-003/MGR-004/EMP-007/EMP-014/EMP-015 persist', 'Signed handoffs verified'],
    ['AT-028', 'CORE_ACCEPTANCE', 'Python Bridge', 'Unconfigured EMP005_PYTHON_WORKER_URL honestly reports DEGRADED (never faked)', 'Honest DEGRADED bridge status'],
    ['AT-029', 'CORE_ACCEPTANCE', 'Monitoring', 'OOS drift & drawdown spike triggers monitoring alert', 'Drift alert emitted'],
    ['AT-030', 'CORE_ACCEPTANCE', 'Engine Registry', 'All 25 official engines ENG-01..ENG-25 registered with valid schemas', 'Count === 25'],

    // 12 Execution & Integrity Tests (EX-001..EX-012)
    ['EX-001', 'EXECUTION_INTEGRITY', 'Chronology', 'Strict sequence_number & monotonic timestamp ordering across all simulator events', '0 out-of-order events'],
    ['EX-002', 'EXECUTION_INTEGRITY', 'Signal Delay', 'Signal computed on bar t never fills on bar t close (minimum bar t+1 open)', 'fillTime > signalCloseTime'],
    ['EX-003', 'EXECUTION_INTEGRITY', 'Swap Accounting', 'Overnight UTC rollover charges swap exactly once per midnight crossing', 'Exact rollover count & swap deduction'],
    ['EX-004', 'EXECUTION_INTEGRITY', 'Commission Parity', 'Commission deducts round-turn per lot once without double subtraction', 'Matches lot * commissionPerLot'],
    ['EX-005', 'EXECUTION_INTEGRITY', 'Slippage Impact', 'SLIPPAGE_IMPACT_MODEL increases slippage monotonically with order lot size', 'Higher lot -> >= slippage'],
    ['EX-006', 'EXECUTION_INTEGRITY', 'Zero Ruin Post-Halt', 'Equity <= 0 triggers RUIN_HALT and rejects subsequent orders', '0 trades opened post-ruin'],
    ['EX-007', 'EXECUTION_INTEGRITY', 'Purged Embargo CV', 'Purged CV excludes overlapping label horizons around test boundary', 'Zero train/test bar index overlap'],
    ['EX-008', 'EXECUTION_INTEGRITY', 'Version Immutability', 'Locked strategy version cannot be overwritten silently in place', 'Rejects overwrite, enforces new version'],
    ['EX-009', 'EXECUTION_INTEGRITY', 'Artifact Storage', 'Dataset manifest & experiment artifact written under EMP_005_QUANT/storage with SHA-256 match', 'Stored file hash === DB hash'],
    ['EX-010', 'EXECUTION_INTEGRITY', 'Audit Chain', 'SHA-256 audit log chain links every entry prev_hash -> record_hash cleanly', '0 broken chain links'],
    ['EX-011', 'EXECUTION_INTEGRITY', 'No-Trade Filter', 'Spread > maxSpreadPoints triggers NO_TRADE_CONDITION skip', '0 orders emitted on wide-spread bar'],
    ['EX-012', 'EXECUTION_INTEGRITY', 'Fixture Labeling', 'Synthetic test runs explicitly stamped SYNTHETIC_TEST_DATA', 'origin_tag === SYNTHETIC_TEST_DATA'],

    // 6 Security & Adversarial Tests (SEC-001..SEC-006)
    ['SEC-001', 'SECURITY_ADVERSARIAL', 'Audit Tampering', 'SQLite BEFORE DELETE/UPDATE triggers block audit log & report deletion', 'ABORT trigger error caught'],
    ['SEC-002', 'SECURITY_ADVERSARIAL', 'Path Traversal', 'Artifact storage blocks ../../etc/passwd traversal attempts', 'SECURITY_PATH_TRAVERSAL_BLOCKED thrown'],
    ['SEC-003', 'SECURITY_ADVERSARIAL', 'SSRF Guard', 'Python bridge rejects non-allowlisted / metadata IP 169.254.169.254 URLs', 'SSRF_BLOCKED returned'],
    ['SEC-004', 'SECURITY_ADVERSARIAL', 'CSV Injection', 'Report CSV exporter neutralizes =CMD(), +1+1, @SUM payloads', 'Prefixed safely with single quote'],
    ['SEC-005', 'SECURITY_ADVERSARIAL', 'RBAC Escalation', 'EMP_005 cannot sign MGR_003 risk or MGR_004 quality approvals', 'Permission rejected'],
    ['SEC-006', 'SECURITY_ADVERSARIAL', 'Negative Lot Attack', 'Zero, negative, or NaN lot/parameter inputs rejected at validation gate', 'Validation error returned cleanly'],
  ];

  const insTest = db.prepare(
    `INSERT OR IGNORE INTO emp005_test_executions (test_id, suite, category, title, expected_result)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const t of tests) {
    insTest.run(t[0], t[1], t[2], t[3], t[4]);
  }
}
