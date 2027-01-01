import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tempDbPath = path.join(os.tmpdir(), `supreme_mgr002_ht_${process.pid}_${Date.now()}.db`);

describe('MGR-002 High-Throughput Autonomous Strategy Research & Production Repair', () => {
  let dbMod: typeof import('../../db.ts');
  let contractMod: typeof import('../canonicalResearchContract.ts');
  let orchMod: typeof import('../strategicResearchOrchestrator.ts');
  let directorMod: typeof import('../strategyDirectorEngine.ts');

  beforeAll(async () => {
    process.env.SUPREME_GOLD_DB_PATH = tempDbPath;
    process.env.SQLITE_JOURNAL_MODE = 'DELETE';
    process.env.OFFLINE_BUILD_MODE = 'true';

    dbMod = await import('../../db.ts');
    contractMod = await import('../canonicalResearchContract.ts');
    orchMod = await import('../strategicResearchOrchestrator.ts');
    directorMod = await import('../strategyDirectorEngine.ts');

    dbMod.initDatabase();
    orchMod.ensureStrategicOrchestratorTables();
    directorMod.ensureStrategyResearchCheckpointTables();
  });

  afterAll(() => {
    try {
      dbMod.db.close();
    } catch {
      // ignore
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(tempDbPath + suffix)) fs.unlinkSync(tempDbPath + suffix);
      } catch {
        // ignore
      }
    }
  });

  it('1. Registers 13 genuinely distinct canonical strategy families with valid schemas', () => {
    const families = Object.keys(contractMod.CANONICAL_FAMILY_PARAM_SCHEMAS);
    expect(families.length).toBe(13);
    expect(families).toContain('MOMENTUM_ROC_TREND');
    expect(families).toContain('VOLATILITY_SQUEEZE_BREAKOUT');
    expect(families).toContain('REGIME_ADAPTIVE_HYBRID');
    expect(families).toContain('MTF_PULLBACK_CONTINUATION');

    const batch = orchMod.generateDiverseHypotheses('H4', 13, 42);
    const uniqueFamilies = new Set(batch.map((h) => h.family));
    expect(uniqueFamilies.size).toBe(13);
    for (const h of batch) {
      const resolved = contractMod.validateAndResolveFamilyParameters(h.family, h.parameters);
      expect(Object.keys(resolved.effectiveParameters).length).toBeGreaterThanOrEqual(5);
    }
  });

  it('2. Exposes unified canonical statistical contract (version 2.1.0, strict thresholds unchanged)', () => {
    expect(contractMod.CANONICAL_STATISTICAL_CONTRACT.version).toBe('2.1.0');
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.minOosTrades).toBe(30);
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.minOosProfitFactor).toBe(1.05);
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.minWalkForwardPositiveRatio).toBeCloseTo(2 / 3, 4);
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.minDsr).toBe(0.95);
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.maxPbo).toBe(0.5);
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ).toBe(0.05);
    expect(contractMod.STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct).toBe(6.0);
    expect(contractMod.CANONICAL_RESEARCH_CODE_VERSION).toContain('2.1.0');
  });

  it('3. Near-duplicate similarity filter detects identical/close parameter vectors accurately', () => {
    const base = { donchianPeriod: 20, trendEma: 50, atrPeriod: 14, atrMultSl: 1.8, rrRatio: 2.2, maxHoldBars: 72 };
    const close = { donchianPeriod: 21, trendEma: 51, atrPeriod: 14, atrMultSl: 1.82, rrRatio: 2.22, maxHoldBars: 72 };
    const far = { donchianPeriod: 60, trendEma: 180, atrPeriod: 28, atrMultSl: 3.4, rrRatio: 4.5, maxHoldBars: 240 };

    const dClose = orchMod.computeNormalizedParamDistance('DONCHIAN_EMA_TREND', base, close);
    const dFar = orchMod.computeNormalizedParamDistance('DONCHIAN_EMA_TREND', base, far);
    expect(dClose).toBeLessThan(orchMod.NEAR_DUPLICATE_PARAM_DISTANCE_THRESHOLD);
    expect(dFar).toBeGreaterThan(orchMod.NEAR_DUPLICATE_PARAM_DISTANCE_THRESHOLD);
  });

  it('4. Honest protocol seeding sets completed_stages_count=0 on unexecuted strategies', () => {
    const testId = 'STRAT-HONEST-SEED-TEST';
    dbMod.db
      .prepare(
        `INSERT OR IGNORE INTO strategies (
          id, name, code, status, market_regime, timeframe,
          backtest_status, oos_status, demo_status,
          hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
          trade_management, no_trade_conditions, risk_notes,
          params_json, current_version, created_at, updated_at
        ) VALUES (?, 'Test Honest Seed', 'THST-1', 'DRAFT', 'TRENDING', 'H1',
          'NOT_RUN', 'NOT_RUN', 'NOT_RUN', 'H', 'E', 'X', 'SL', 'TP', 'TM', 'NT', 'RN', '{}', '1.0.0', datetime('now'), datetime('now'))`
      )
      .run(testId);
    dbMod.initDatabase();
    const proto = dbMod.db
      .prepare(`SELECT completed_stages_count, protocol_stages_json FROM mgr2_strategy_protocols WHERE strategy_id = ?`)
      .get(testId) as { completed_stages_count: number; protocol_stages_json: string };
    expect(proto.completed_stages_count).toBe(0);
    const stages = JSON.parse(proto.protocol_stages_json) as Array<{ done: boolean }>;
    expect(stages.every((s) => s.done === false)).toBe(true);
  });

  it('5. Persistent research_job_queue enforces idempotency, atomic claim, lease recovery, retry backoff, and DEAD_LETTER', () => {
    const enq1 = orchMod.enqueueResearchJob({
      timeframe: 'H4',
      batchSize: 13,
      priority: 10,
      maxAttempts: 2,
      idempotencyKey: 'UNIT-TEST-JOB-001',
      triggerSource: 'UNIT_TEST',
    });
    expect(enq1.deduplicated).toBe(false);
    const enqDup = orchMod.enqueueResearchJob({
      timeframe: 'H4',
      batchSize: 13,
      priority: 10,
      idempotencyKey: 'UNIT-TEST-JOB-001',
      triggerSource: 'UNIT_TEST',
    });
    expect(enqDup.deduplicated).toBe(true);
    expect(enqDup.job.job_id).toBe(enq1.job.job_id);

    // Claim #1
    const pastIso = '2026-01-01T00:00:00.000Z';
    const claimed1 = orchMod.claimNextResearchJob('WORKER-A', 1000, new Date().toISOString());
    expect(claimed1?.job_id).toBe(enq1.job.job_id);
    expect(claimed1?.attempts).toBe(1);
    expect(claimed1?.status).toBe('RUNNING');

    // Heartbeat extends lease
    expect(orchMod.heartbeatResearchJob(claimed1!.job_id, 60_000)).toBe(true);

    // Simulate expired lease recovery -> RETRY_WAIT (attempts 1 < max_attempts 2)
    dbMod.db
      .prepare(`UPDATE research_job_queue SET lease_expires_at = ? WHERE job_id = ?`)
      .run(pastIso, claimed1!.job_id);
    const rec1 = orchMod.recoverExpiredResearchJobLeases(new Date().toISOString());
    expect(rec1.requeued).toBe(1);
    const afterRec1 = dbMod.db
      .prepare(`SELECT status, attempts FROM research_job_queue WHERE job_id = ?`)
      .get(claimed1!.job_id) as { status: string; attempts: number };
    expect(afterRec1.status).toBe('RETRY_WAIT');

    // Force due and claim #2 -> fail -> DEAD_LETTER (attempts 2 >= max_attempts 2)
    dbMod.db
      .prepare(`UPDATE research_job_queue SET next_run_at = ? WHERE job_id = ?`)
      .run(pastIso, claimed1!.job_id);
    const claimed2 = orchMod.claimNextResearchJob('WORKER-B', 1000, new Date().toISOString());
    expect(claimed2?.attempts).toBe(2);
    const dead = orchMod.failResearchJobWithBackoff(claimed2!.job_id, 'SIMULATED_FATAL_ERROR');
    expect(dead?.status).toBe('DEAD_LETTER');
  });

  it('6. optimizeStrategySafely (STR-07) never mutates live strategy params_json and evaluates strictly IS-only selection', () => {
    // Seed 260 deterministic H1 bars strictly inside temp test DB
    const insertBar = dbMod.db.prepare(
      `INSERT OR IGNORE INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
       VALUES ('XAUUSD', 'H1', ?, ?, ?, ?, ?, 100, 0.25, 'TEST_SYNTHETIC', 1)`
    );
    const startMs = Date.parse('2025-01-01T00:00:00.000Z');
    let price = 2600;
    for (let i = 0; i < 260; i++) {
      const wave = Math.sin(i / 6) * 4 + Math.cos(i / 13) * 2;
      const open = Number(price.toFixed(2));
      const close = Number((price + wave * 0.45).toFixed(2));
      const high = Number((Math.max(open, close) + 2.5).toFixed(2));
      const low = Number((Math.min(open, close) - 2.5).toFixed(2));
      insertBar.run(startMs + i * 3_600_000, open, high, low, close);
      price = close;
    }

    const strat = dbMod.db
      .prepare(`SELECT id, params_json FROM strategies LIMIT 1`)
      .get() as { id: string; params_json: string };
    const beforeParams = strat.params_json;

    const optRes = directorMod.optimizeStrategySafely(strat.id, 'H1', true, 'TEST-ACTOR', 'DIRECTOR');
    const afterParams = (
      dbMod.db.prepare(`SELECT params_json FROM strategies WHERE id = ?`).get(strat.id) as { params_json: string }
    ).params_json;

    expect(afterParams).toBe(beforeParams);
    expect(optRes.liveStrategyMutated).toBe(false);
    expect(optRes.selectionBasis).toBe('IS_ONLY_ZERO_OOS_LEAKAGE');
    expect(optRes.winnerOosResult.minOosRequired).toBe(30);
    expect(optRes.candidatesEvaluated.length).toBeGreaterThanOrEqual(2);
  });

  it('7. Exposes all 19 real throughput metrics and separated liveTelemetryStatus vs researchStatus', () => {
    const metrics = orchMod.getResearchThroughputDashboardMetrics();
    expect(metrics.totalFamiliesAvailable).toBe(13);
    for (const key of [
      'hypothesesGenerated',
      'uniqueHypotheses',
      'duplicateHypothesesRejected',
      'fastScreeningPerSec',
      'candidatesPerHour',
      'completedBacktests',
      'failedOrRejectedBacktests',
      'statisticalPassRatePct',
      'avgRuntimeMs',
      'p50RuntimeMs',
      'p95RuntimeMs',
      'peakRamMb',
      'workerUtilization',
      'cacheHitRatioPct',
      'queueDepth',
      'stuckJobs',
      'retryCount',
      'externalDispatchSuccessRatePct',
      'conversionRateToPassedPct',
      'approvedStrategiesCount',
    ]) {
      expect(key in metrics).toBe(true);
    }

    const overview = orchMod.getStrategicOrchestratorOverview();
    expect(overview.totalCanonicalFamilies).toBe(13);
    expect(overview.employeeCapabilities['MGR-002'].liveTelemetryStatus).toBe('LIVE_TELEMETRY_ACTIVE');
    expect(overview.employeeCapabilities['EMP-005'].liveTelemetryStatus).toBe('LIVE_TELEMETRY_ACTIVE');
    expect(overview.employeeCapabilities['EMP-008'].researchStatus).toBe('RESEARCH_BLOCKED');
    expect(overview.employeeCapabilities['EMP-012'].researchStatus).toBe('RESEARCH_IDLE');
    expect(overview.employeeCapabilities['EMP-015'].researchStatus).toBe('RESEARCH_IDLE');
    expect(overview.employeeCapabilities['MGR-002'].autoApproveAuthority).toBe(false);
  });
});
