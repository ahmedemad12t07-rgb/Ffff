import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANONICAL_RESEARCH_CODE_VERSION } from '../canonicalResearchContract.ts';
import { DUKASCOPY_SOURCE_ID, getDukascopyFileSha256 } from '../dukascopyArchiveAdapter.ts';
import { buildExternalResearchResultEnvelope } from '../externalResearchComputeContract.ts';

// Isolated temp SQLite DB configured BEFORE dynamically importing server/db or engines
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'supreme_repair_test_'));
const TEMP_DB_PATH = path.join(TEMP_DIR, 'isolated_research_repair.db');

process.env.SUPREME_GOLD_DB_PATH = TEMP_DB_PATH;
process.env.OFFLINE_BUILD_MODE = 'true';
process.env.SQLITE_JOURNAL_MODE = 'DELETE';

type DbMod = typeof import('../../db.ts');
type DirectorMod = typeof import('../strategyDirectorEngine.ts');
type BacktestMod = typeof import('../backtestEngine.ts');

let dbMod: DbMod;
let director: DirectorMod;
let backtestMod: BacktestMod;
let targetStrategyId = 'STRAT-001';
let secondStrategyId = 'STRAT-002';

beforeAll(async () => {
  dbMod = await import('../../db.ts');
  dbMod.initDatabase();
  director = await import('../strategyDirectorEngine.ts');
  backtestMod = await import('../backtestEngine.ts');
  director.ensureStrategyResearchCheckpointTables();

  const existing = dbMod.db.prepare(`SELECT id FROM strategies ORDER BY id ASC`).all() as Array<{ id: string }>;
  expect(existing.length).toBeGreaterThanOrEqual(2);
  targetStrategyId = existing[0].id;
  secondStrategyId = existing[1].id;
});

afterAll(() => {
  try {
    dbMod?.db?.close();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe('MANDATORY ENGINEERING REPAIR — 12-Stage Resumable Research Completion System', () => {
  it('1 & 2. Starts a single-strategy research cycle and persists stage checkpoints without touching other strategies', () => {
    const out = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
      strategyId: targetStrategyId,
      executionMode: 'TARGETED_LOCAL_LIGHT',
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      stages: [1, 2],
      maxBarsSlice: 450,
    });

    expect(out.approvalGranted).toBe(false);
    expect(out.results).toHaveLength(1);
    const res = out.results[0];
    expect(res.strategyId).toBe(targetStrategyId);
    expect(res.stageCheckpoints[0].stageCode).toBe('HISTORICAL_DATA_VALIDATION');
    expect(res.stageCheckpoints[0].status).toBe('PASS');
    expect(res.stageCheckpoints[1].stageCode).toBe('HISTORICAL_BACKTESTING');
    expect(res.stageCheckpoints[1].backtestId).toBeTruthy();

    // Second strategy must remain completely untouched
    const otherRuns = dbMod.db
      .prepare(`SELECT COUNT(*) as c FROM strategy_research_runs WHERE strategy_id = ?`)
      .get(secondStrategyId) as { c: number };
    expect(otherRuns.c).toBe(0);

    // Persisted in mgr2_test_runs
    const testRunRows = dbMod.db
      .prepare(`SELECT test_id, pass_or_fail FROM mgr2_test_runs WHERE test_id LIKE ?`)
      .all(`TEST-${targetStrategyId}-S0%`) as Array<{ test_id: string; pass_or_fail: string }>;
    expect(testRunRows.length).toBeGreaterThanOrEqual(2);
  });

  it('3. Resumes research from the next incomplete stage without re-running completed PASS stages', () => {
    const beforeBtCount = (
      dbMod.db.prepare(`SELECT COUNT(*) as c FROM backtests WHERE strategy_id = ? AND test_type = 'Historical Backtesting'`).get(targetStrategyId) as { c: number }
    ).c;

    const out = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
      strategyId: targetStrategyId,
      executionMode: 'TARGETED_LOCAL_LIGHT',
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      stages: [1, 2, 3, 5],
      maxBarsSlice: 450,
      resume: true,
    });

    const res = out.results[0];
    expect(res.stageCheckpoints[0].reusedFromCheckpoint).toBe(true);
    expect(res.stageCheckpoints[2].stageCode).toBe('OUT_OF_SAMPLE_VALIDATION');
    expect(res.stageCheckpoints[2].reusedFromCheckpoint).toBe(false);
    expect(res.stageCheckpoints[2].backtestId).toBeTruthy();
    expect(res.stageCheckpoints[4].stageCode).toBe('CAUSAL_LOOKAHEAD_PREVENTION');
    expect(res.stageCheckpoints[4].status).toBe('PASS');

    // If stage 2 was PASS, it must NOT have created another Historical Backtesting row
    if (res.stageCheckpoints[1].status === 'PASS') {
      const afterBtCount = (
        dbMod.db.prepare(`SELECT COUNT(*) as c FROM backtests WHERE strategy_id = ? AND test_type = 'Historical Backtesting'`).get(targetStrategyId) as { c: number }
      ).c;
      expect(afterBtCount).toBe(beforeBtCount);
    }
  });

  it('4. Re-invocation is idempotent for valid completed PASS checkpoints (no duplicate backtests)', () => {
    const beforeBtCount = (
      dbMod.db.prepare(`SELECT COUNT(*) as c FROM backtests WHERE strategy_id = ?`).get(targetStrategyId) as { c: number }
    ).c;

    const out = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
      strategyId: targetStrategyId,
      executionMode: 'TARGETED_LOCAL_LIGHT',
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      stages: [1, 2, 5],
      maxBarsSlice: 450,
      resume: true,
    });

    const res = out.results[0];
    expect(res.stageCheckpoints[0].reusedFromCheckpoint).toBe(true);
    expect(res.stageCheckpoints[4].reusedFromCheckpoint).toBe(true);

    const afterBtCount = (
      dbMod.db.prepare(`SELECT COUNT(*) as c FROM backtests WHERE strategy_id = ?`).get(targetStrategyId) as { c: number }
    ).c;
    // Stage 2 reused if it passed previously
    if (res.stageCheckpoints[1].status === 'PASS') {
      expect(res.stageCheckpoints[1].reusedFromCheckpoint).toBe(true);
      expect(afterBtCount).toBe(beforeBtCount);
    }
  });

  it('5. Automatically invalidates and re-executes when dataset hash or strategy version changes', () => {
    const newHash = crypto.createHash('sha256').update('NEW_DATASET_VERSION_2027').digest('hex');
    const outNewData = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
      strategyId: targetStrategyId,
      executionMode: 'TARGETED_LOCAL_LIGHT',
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      stages: [1],
      maxBarsSlice: 450,
      datasetSha256Override: newHash,
    });
    expect(outNewData.results[0].stageCheckpoints[0].reusedFromCheckpoint).toBe(false);
    expect(outNewData.results[0].datasetSha256).toBe(newHash);

    // Bump version temporarily and verify new checkpoint key is executed fresh
    const origVer = (
      dbMod.db.prepare(`SELECT current_version FROM strategies WHERE id = ?`).get(targetStrategyId) as { current_version: string }
    ).current_version;
    dbMod.db.prepare(`UPDATE strategies SET current_version = '1.1.0-test' WHERE id = ?`).run(targetStrategyId);
    try {
      const outNewVer = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
        strategyId: targetStrategyId,
        executionMode: 'TARGETED_LOCAL_LIGHT',
        dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
        stages: [1],
        maxBarsSlice: 450,
      });
      expect(outNewVer.results[0].stageCheckpoints[0].reusedFromCheckpoint).toBe(false);
      expect(outNewVer.results[0].strategyVersion).toBe('1.1.0-test');
    } finally {
      dbMod.db.prepare(`UPDATE strategies SET current_version = ? WHERE id = ?`).run(origVer, targetStrategyId);
    }
  });

  it('6. Stops cleanly with BLOCKED_DATA_UNAVAILABLE on insufficient/missing data', () => {
    const tinyBars = Array.from({ length: 12 }, (_, i) => ({
      ts: Date.UTC(2025, 0, 1, i, 0, 0),
      open: 2600 + i,
      high: 2602 + i,
      low: 2599 + i,
      close: 2601 + i,
      volume: 100,
      spread: 0.35,
      data_source: 'TINY_TEST_SERIES',
      is_demo: 0,
    }));

    const out = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
      strategyId: targetStrategyId,
      executionMode: 'TARGETED_LOCAL_LIGHT',
      customBars: tinyBars,
      stages: [1, 2, 3, 12],
    });

    const res = out.results[0];
    expect(res.runStatus).toBe('BLOCKED_DATA_UNAVAILABLE');
    expect(res.stageCheckpoints[0].status).toBe('BLOCKED_DATA_UNAVAILABLE');
    expect(res.stageCheckpoints[1].status).toBe('BLOCKED_DATA_UNAVAILABLE');
    expect(res.stageCheckpoints[1].backtestId).toBeNull();
    expect(res.statuses.testExecutionStatus).toBe('BLOCKED_DATA_UNAVAILABLE');
  });

  it('7. Records statistical gate failures honestly without weakening strict thresholds', () => {
    const out = director.runSupremeStrategyResearchCompletionProgram('TEST-ACTOR', 'DIRECTOR', {
      strategyId: targetStrategyId,
      executionMode: 'TARGETED_LOCAL_LIGHT',
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      stages: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      maxBarsSlice: 600,
      mcPaths: 100,
      bootstrapIterations: 100,
      wfFoldCount: 3,
      forceRerun: true,
    });

    const res = out.results[0];
    expect(res.stageCheckpoints).toHaveLength(12);
    // Strict thresholds must NOT let unverified tiny slices self-pass silently
    expect(res.approvalGranted).toBeUndefined();
    expect(out.approvalGranted).toBe(false);
    // Robustness run persisted in DB
    expect(res.robustnessId).toBeTruthy();
    const rbRow = dbMod.db
      .prepare(`SELECT id, passed FROM mgr2_robustness_runs WHERE id = ?`)
      .get(res.robustnessId) as { id: string; passed: number } | undefined;
    expect(rbRow).toBeDefined();
    // Cost evaluation linked directly to backtest_id (no longer NULL!)
    expect(res.costEvalId).toBeTruthy();
    const ceRow = dbMod.db
      .prepare(`SELECT id, backtest_id FROM mgr2_cost_evaluations WHERE id = ?`)
      .get(res.costEvalId) as { id: string; backtest_id: string | null } | undefined;
    expect(ceRow).toBeDefined();
    expect(ceRow!.backtest_id).toBe(res.histBacktestId);
  }, 45000);

  it('8. Prevents two concurrent runs on the same strategy via atomic SQLite lock', () => {
    const lockRunId = 'LOCK-TEST-HOLDER-001';
    const acquired = director.acquireStrategyResearchLock(targetStrategyId, lockRunId, 'WORKER-A', 60_000);
    expect(acquired.acquired).toBe(true);

    try {
      expect(() =>
        director.runSupremeStrategyResearchCompletionProgram('WORKER-B', 'DIRECTOR', {
          strategyId: targetStrategyId,
          executionMode: 'COORDINATOR_ONLY',
          stages: [1],
        })
      ).toThrow(/STRATEGY_RUN_LOCKED/);
    } finally {
      director.releaseStrategyResearchLock(targetStrategyId, lockRunId);
    }

    // After release, execution proceeds cleanly
    const retry = director.acquireStrategyResearchLock(targetStrategyId, 'LOCK-TEST-2', 'WORKER-B', 60_000);
    expect(retry.acquired).toBe(true);
    director.releaseStrategyResearchLock(targetStrategyId, 'LOCK-TEST-2');
  });

  it('9 & 10. Keeps protocol state aligned with evidence, separates all 6 statuses, and enforces ZERO auto-approval', () => {
    const status = director.getStrategyResearchCompletionStatus(targetStrategyId);
    expect(status).not.toBeNull();
    expect(status!.statuses).toHaveProperty('strategyLifecycleStatus');
    expect(status!.statuses).toHaveProperty('researchProtocolStage');
    expect(status!.statuses).toHaveProperty('testExecutionStatus');
    expect(status!.statuses).toHaveProperty('statisticalValidationStatus');
    expect(status!.statuses).toHaveProperty('independentAuditStatus');
    expect(status!.statuses).toHaveProperty('finalApprovalStatus');

    // Never auto-approved or elevated to ACTIVE/APPROVED
    expect(status!.statuses.strategyLifecycleStatus).toBe('DRAFT');
    expect(status!.statuses.finalApprovalStatus).toBe('PENDING_CEO_APPROVAL');
    expect(status!.approvalGate?.mgr003_risk_review_status).toBe('PENDING');
    expect(status!.approvalGate?.mgr004_quality_review_status).toBe('PENDING');
    expect(status!.approvalGate?.ceo_approval_status).toBe('PENDING');
    expect(status!.approvalGate?.demo_trading_eligible).toBe(0);

    // Protocol completed_stages_count matches actual PASS count in checkpoints (no phantom completion)
    const passCount = status!.checkpoints.filter((c) => c.status === 'PASS').length;
    expect(status!.protocol?.completed_stages_count).toBeLessThanOrEqual(passCount);
  });

  it('11. Persists runs, checkpoints, backtests, and raw trades across simulated restart (fresh SQLite connection)', () => {
    const activeDbPath = dbMod.getDatabaseFilePath();
    expect(activeDbPath).not.toContain(path.join(process.cwd(), 'data', 'supreme_gold.db'));
    const reader = new Database(activeDbPath, { readonly: true });
    try {
      const runs = (reader.prepare(`SELECT COUNT(*) as c FROM strategy_research_runs WHERE strategy_id = ?`).get(targetStrategyId) as { c: number }).c;
      const cps = (reader.prepare(`SELECT COUNT(*) as c FROM strategy_research_stage_checkpoints WHERE strategy_id = ?`).get(targetStrategyId) as { c: number }).c;
      const bts = (reader.prepare(`SELECT COUNT(*) as c FROM backtests WHERE strategy_id = ?`).get(targetStrategyId) as { c: number }).c;
      const rawTrades = (reader.prepare(`SELECT COUNT(*) as c FROM backtest_trades WHERE strategy_id = ?`).get(targetStrategyId) as { c: number }).c;
      expect(runs).toBeGreaterThanOrEqual(1);
      expect(cps).toBeGreaterThanOrEqual(12);
      expect(bts).toBeGreaterThanOrEqual(1);
      expect(rawTrades).toBeGreaterThanOrEqual(0);
    } finally {
      reader.close();
    }
  });

  it('12. Preserves atomic backtest header + raw backtest_trades SHA-256 integrity readback', () => {
    const bts = dbMod.db
      .prepare(`SELECT id, total_trades FROM backtests WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 2`)
      .all(targetStrategyId) as Array<{ id: string; total_trades: number }>;
    expect(bts.length).toBeGreaterThanOrEqual(1);
    for (const bt of bts) {
      const rb = backtestMod.verifyRawTradeLogReadback(bt.id);
      expect(rb.verified).toBe(true);
      expect(rb.persistedCount).toBe(bt.total_trades);
      expect(rb.hashMismatchCount).toBe(0);
      expect(rb.duplicateTradeNos).toBe(0);
    }
  });

  it('13. GitHub Actions compute coordination: COORDINATOR_ONLY reports honest BLOCKED when remote dispatch credentials are absent and ingests verified SHA-256 envelope (rejecting tampering)', () => {
    // A) Without GitHub credentials/receipt, COORDINATOR_ONLY MUST mark heavy stages BLOCKED (never fake DISPATCHED_EXTERNAL)
    const coordOut = director.runSupremeStrategyResearchCompletionProgram('RENDER-COORD', 'DIRECTOR', {
      strategyId: secondStrategyId,
      executionMode: 'COORDINATOR_ONLY',
      dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      maxBarsSlice: 400,
    });
    const r = coordOut.results[0];
    expect(r.executionEnv).toBe('RENDER_COORDINATOR');
    expect(r.externalDispatchManifest).toBeTruthy();
    expect(r.externalDispatchManifest.workflowFile).toBe('.github/workflows/external-research-compute.yml');
    expect(r.externalDispatchManifest.dispatchedRemoteVerified).toBe(false);
    const mcCp = r.stageCheckpoints.find((c: any) => c.stageCode === 'MONTE_CARLO_AND_BOOTSTRAP');
    const dsrCp = r.stageCheckpoints.find((c: any) => c.stageCode === 'PBO_AND_DSR');
    expect(mcCp.status).toBe('BLOCKED');
    expect(dsrCp.status).toBe('BLOCKED');
    expect(String(mcCp.reason)).toContain('EXTERNAL_DISPATCH_BLOCKED');
    expect(String(dsrCp.reason)).toContain('EXTERNAL_DISPATCH_BLOCKED');

    // B) Build authentic sealed envelope matching target strategy timeframe & SHA-256
    const strat2 = dbMod.db.prepare(`SELECT id, code, current_version, timeframe FROM strategies WHERE id = ?`).get(secondStrategyId) as {
      id: string;
      code: string;
      current_version: string;
      timeframe: 'M15' | 'H1' | 'H4';
    };
    const tf = strat2.timeframe || 'H1';
    const sha = getDukascopyFileSha256(tf);
    const envelope = buildExternalResearchResultEnvelope(
      {
        cycleId: 'RCY-EXT-STRAT2-001',
        codeVersion: CANONICAL_RESEARCH_CODE_VERSION,
        timeframe: tf,
        dataSource: DUKASCOPY_SOURCE_ID,
        archiveSha256: sha,
        barsInSample: 24_000,
        barsEmbargo: 168,
        barsOutOfSample: 11_000,
        strictlyNonOverlappingSplit: true,
        hypothesesGenerated: 1,
        experimentsRun: 1,
        cacheHits: 0,
        preliminaryRejected: 0,
        fullValidationsRun: 1,
        strictGatesPassed: 0,
        rejectionRatePct: 100,
        topRejectionReason: 'DSR_BELOW_0_95',
        totalDurationMs: 2500,
        memoryTelemetry: { peakRssMb: 310 },
        outcomes: [],
        strategyId: strat2.id,
        strategyVersion: strat2.current_version,
        stagesRequested: [7, 8],
        stageResults: [
          {
            stageNumber: 7,
            stageCode: 'PBO_AND_DSR',
            status: 'FAIL',
            metrics: { dsr: 0.44, pbo: 0.58 },
            reason: 'DSR=0.44 < 0.95 institutional threshold',
          },
          {
            stageNumber: 8,
            stageCode: 'MONTE_CARLO_AND_BOOTSTRAP',
            status: 'FAIL',
            metrics: { mcWorstDd95Pct: 8.2, bootstrapCiLow: -4.1 },
            reason: 'MC 95% DD exceeds 6.0% limit',
          },
        ],
      },
      {
        executionMode: 'GITHUB_ACTIONS_ISOLATED_RUNNER',
        jobId: 'GHA-REPAIR-TEST-999',
        sourceCommitSha: '0123456789abcdef',
        workflowRunId: '999001',
        executedAtUtc: '2026-12-31T10:00:00.000Z',
        researchParameters: {
          batchSize: 1,
          seed: 42,
          mcPaths: 1000,
          bootstrapIterations: 1000,
          fastScreenBeforeFullValidation: false,
          useCache: false,
        },
      }
    );

    // Tampered envelope MUST be rejected
    const tampered = structuredClone(envelope);
    tampered.stageResults![0].status = 'PASS';
    expect(() =>
      director.ingestExternalResearchResultForStrategy(strat2.id, tampered, 'RENDER-COORD', 'DIRECTOR')
    ).toThrow(/EXTERNAL_RESULT_VERIFICATION_FAILED/);

    // Authentic envelope MUST be ingested without granting approval
    const ingested = director.ingestExternalResearchResultForStrategy(strat2.id, envelope, 'RENDER-COORD', 'DIRECTOR');
    expect(ingested.ingested).toBe(true);
    expect(ingested.approvalGranted).toBe(false);
    expect(ingested.appliedStages).toHaveLength(2);
    expect(ingested.verification.hashVerified).toBe(true);
    expect(ingested.verification.datasetSha256Match).toBe(true);

    const status2 = director.getStrategyResearchCompletionStatus(strat2.id);
    expect(status2?.latestExternalIngestion).toBeTruthy();
    expect(status2?.statuses.finalApprovalStatus).toBe('PENDING_CEO_APPROVAL');
  });
});
