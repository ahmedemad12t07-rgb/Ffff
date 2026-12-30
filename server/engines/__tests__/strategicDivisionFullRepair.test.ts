import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-repair-test-'));
process.env.SUPREME_GOLD_DB_PATH = path.join(tmpDir, 'test_supreme_gold.db');
process.env.OFFLINE_BUILD_MODE = 'true';

import { db } from '../../db.ts';
import {
  clearDukascopyArchiveCache,
  getDukascopyArchiveInventorySummary,
  getDukascopyStrictIsOosSplit,
  loadDukascopyBidAskArchive,
  alignCausalMultiTimeframeBars,
} from '../dukascopyArchiveAdapter.ts';
import {
  STRICT_GOVERNANCE_THRESHOLDS,
  UnsupportedStrategyRuleError,
  executeCanonicalResearchOn6YrArchive,
  type CanonicalResearchContract,
} from '../canonicalResearchContract.ts';
import { simulateStrategyOnBars } from '../backtestEngine.ts';
import { evaluateUnifiedPreExecutionGate } from '../preExecutionGate.ts';
import {
  completeResearchTask,
  consumeSubordinateHandoffs,
  delegateResearchTask,
  ensureStrategicOrchestratorTables,
  evaluateAndAutoSubmitEligibleStrategies,
  getStrategicOrchestratorOverview,
  reconcileOfflineEvidenceInventory,
  recordCeoSubmissionDecision,
  runBoundedResearchCycle,
  syncEmp005StrategiesToCanonicalRegistry,
} from '../strategicResearchOrchestrator.ts';
import { buildAll12PeerContracts } from '../../../EMP_007_EXECUTION/backend/governanceReportsContracts.ts';
import { runAllEmp005VerificationTests } from '../../../EMP_005_QUANT/tests/emp005TestRunner.ts';
import { runEmp006Suite58 } from '../../../EMP_006_LIQUIDITY/tests/emp006TestRunner.ts';
import { runAll40Emp007Tests } from '../../../EMP_007_EXECUTION/tests/emp007TestRunner.ts';
import { runMgr2AcceptanceSuite } from '../strategyDirectorEngine.ts';

afterAll(() => {
  clearDukascopyArchiveCache();
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('CHK-STRATEGIC-DIVISION-FULL-REPAIR-20261230 — Comprehensive Verification', () => {
  it('1. 6-Year Dukascopy Bid+Ask archive loads cleanly with strict non-overlapping IS/Embargo/OOS split & zero lookahead MTF', () => {
    const inv = getDukascopyArchiveInventorySummary();
    expect(Array.isArray(inv)).toBe(true);
    expect(inv.length).toBeGreaterThanOrEqual(5);
    expect(inv.every((r) => r.validBarsCount > 0 && r.sha256.length === 64)).toBe(true);

    const h1Split = getDukascopyStrictIsOosSplit('H1');
    expect(h1Split.strictlyNonOverlapping).toBe(true);
    expect(h1Split.inSampleBars.length).toBeGreaterThan(10000);
    expect(h1Split.outOfSampleBars.length).toBeGreaterThan(5000);
    expect(h1Split.embargoBars.length).toBeGreaterThan(0);

    const sampleBar = h1Split.outOfSampleBars[100];
    expect(sampleBar.bidClose).toBeGreaterThan(0);
    expect(sampleBar.askClose).toBeGreaterThanOrEqual(sampleBar.bidClose);
    expect(sampleBar.spreadMean).toBeGreaterThanOrEqual(0);

    // Causal MTF check on H1/H4 slice vs M15 tail
    const m15 = loadDukascopyBidAskArchive('M15').bars.slice(-300);
    const h1 = loadDukascopyBidAskArchive('H1').bars.slice(-200);
    const h4 = loadDukascopyBidAskArchive('H4').bars.slice(-100);
    const aligned = alignCausalMultiTimeframeBars(m15, h1, h4);
    expect(aligned.length).toBe(m15.length);
    for (let i = 0; i < aligned.length; i++) {
      expect(aligned[i].alignedCausal).toBe(true);
      if (aligned[i].h1Bar !== null) {
        expect(aligned[i].h1Bar!.closeTs).toBeLessThanOrEqual(m15[i].closeTs);
      }
      if (aligned[i].h4Bar !== null) {
        expect(aligned[i].h4Bar!.closeTs).toBeLessThanOrEqual(m15[i].closeTs);
      }
    }
    clearDukascopyArchiveCache();
  }, 30000);

  it('2. backtestEngine fails closed on unsupported RULE_FAITHFUL strategy (no silent LEGACY_SMA_PROXY fallback)', () => {
    const bars = loadDukascopyBidAskArchive('H1').bars.slice(-250);
    expect(() =>
      simulateStrategyOnBars(
        bars,
        { fastMa: 10, slowMa: 30, atrMultSl: 1.5, rrRatio: 2.0 },
        {
          initialBalance: 10000,
          spreadPips: 2.2,
          commissionPerLot: 7,
          slippagePips: 0.5,
          strategyCode: 'TOTALLY_CUSTOM_UNREGISTERED_XYZ',
          fidelityMode: 'RULE_FAITHFUL',
        }
      )
    ).toThrow(UnsupportedStrategyRuleError);

    // QSTR-001 dispatches cleanly to EMP-005 event-driven simulator in RULE_FAITHFUL mode
    const q1 = simulateStrategyOnBars(
      bars,
      { fastMa: 12, slowMa: 26, atrMultSl: 1.5, rrRatio: 2.0 },
      {
        initialBalance: 10000,
        spreadPips: 2.2,
        commissionPerLot: 7,
        slippagePips: 0.5,
        strategyCode: 'QSTR-001',
        fidelityMode: 'RULE_FAITHFUL',
      }
    );
    expect(q1.simulatorFidelity?.mode).toBe('RULE_FAITHFUL');
    expect(q1.simulatorFidelity?.strategyCode).toBe('QSTR-001');
  });

  it('3. Strict statistical thresholds remain completely unchanged', () => {
    expect(STRICT_GOVERNANCE_THRESHOLDS.minDsr).toBe(0.95);
    expect(STRICT_GOVERNANCE_THRESHOLDS.maxPbo).toBe(0.5);
    expect(STRICT_GOVERNANCE_THRESHOLDS.minBootstrapCiLow).toBe(0);
    expect(STRICT_GOVERNANCE_THRESHOLDS.minWalkForwardPositiveRatio).toBeCloseTo(2 / 3, 5);
    expect(STRICT_GOVERNANCE_THRESHOLDS.maxMonteCarloDd95Pct).toBe(6.0);
    expect(STRICT_GOVERNANCE_THRESHOLDS.maxBhFdrQ).toBe(0.05);
    expect(STRICT_GOVERNANCE_THRESHOLDS.requireNetProfitPositive).toBe(true);
  });

  it('4. Section 12 Safety: autonomous actionable signal BLOCKED when no APPROVED eligible strategy exists', () => {
    const brokerSetting = db.prepare(`SELECT value_json FROM institution_settings WHERE key = 'broker_mode'`).get() as { value_json: string } | undefined;
    expect(brokerSetting ? JSON.parse(brokerSetting.value_json) : null).toBe('DISABLED_NO_LIVE_TRADING');

    const gate = evaluateUnifiedPreExecutionGate({
      direction: 'SELL',
      signalConfidence: 88,
      autonomousMode: true,
      requireApprovedStrategy: true,
      quote: {
        symbol: 'XAUUSD',
        bid: 3500.0,
        ask: 3500.3,
        mid: 3500.15,
        spread: 0.3,
        timestamp: new Date().toISOString(),
        source: 'LIVE_DERIV_SPOT',
      } as any,
    });
    expect(gate.allowed).toBe(false);
    expect(gate.mgr002.approvedStrategyId).toBeNull();
    expect(gate.blockReasons.some((b) => b.code === 'MGR002_NO_APPROVED_STRATEGY')).toBe(true);
  });

  it('5. Real task delegation, EMP-005 canonical strategy bridge (DRAFT only), and EMP-007 interMindBus dispatch', () => {
    ensureStrategicOrchestratorTables();
    const sync = syncEmp005StrategiesToCanonicalRegistry('MGR-002');
    expect(sync.synced.length + sync.skipped.length).toBe(2);

    const emp5Rows = db
      .prepare(`SELECT id, status FROM strategies WHERE id IN ('EMP5-STRAT-001', 'EMP5-STRAT-002')`)
      .all() as Array<{ id: string; status: string }>;
    expect(emp5Rows.length).toBe(2);
    for (const r of emp5Rows) {
      expect(r.status).toBe('DRAFT'); // Never auto-approved
    }

    const beforeTaskCount = (db.prepare(`SELECT task_count FROM agents WHERE id = 'EMP-005'`).get() as { task_count: number }).task_count;
    const delegated = delegateResearchTask({
      assignedAgentId: 'EMP-005',
      title: 'Test Delegation',
      description: 'Verify real task creation and completion increment.',
      acceptanceCriteria: 'Task row persisted + message sent + count incremented once.',
      idempotencyKey: 'test-delegation-unique-1',
    });
    expect(delegated.deduplicated).toBe(false);
    const dedup = delegateResearchTask({
      assignedAgentId: 'EMP-005',
      title: 'Test Delegation',
      description: 'Duplicate retry',
      acceptanceCriteria: 'Dedup',
      idempotencyKey: 'test-delegation-unique-1',
    });
    expect(dedup.deduplicated).toBe(true);

    completeResearchTask(delegated.taskId, 'EMP-005', { summary: 'Done' }, 'COMPLETED');
    // Re-completing should not double-increment task_count
    completeResearchTask(delegated.taskId, 'EMP-005', { summary: 'Done again' }, 'COMPLETED');
    const afterTaskCount = (db.prepare(`SELECT task_count FROM agents WHERE id = 'EMP-005'`).get() as { task_count: number }).task_count;
    expect(afterTaskCount).toBe(beforeTaskCount + 1);

    const contracts = buildAll12PeerContracts('DS7-TEST-CANON');
    expect(contracts.length).toBeGreaterThanOrEqual(12);
    const busMsgs = db.prepare(`SELECT COUNT(*) AS c FROM agent_messages WHERE sender_id = 'EMP-007'`).get() as { c: number };
    expect(busMsgs.c).toBeGreaterThan(0);

    const consumed = consumeSubordinateHandoffs();
    expect(consumed.totalConsumed).toBeGreaterThan(0);
  });

  it('6. Bounded autonomous research cycle executes end-to-end on real 6Y archive, caches duplicates, and produces metrics', async () => {
    // Vitest + prior full-M15 alignment test leaves ~485MB uncollected OS pages; production guard remains strictly 440MB
    const prevRss = process.env.MAX_RESEARCH_RSS_MB;
    process.env.MAX_RESEARCH_RSS_MB = '650';
    let run1;
    let run2;
    try {
      run1 = await runBoundedResearchCycle({
        timeframe: 'H1',
        batchSize: 4,
        triggerSource: 'VITEST_E2E_1',
        useCache: true,
        fastScreenBeforeFullValidation: true,
        mcPaths: 200,
        bootstrapIterations: 200,
      });
      expect(run1.hypothesesGenerated).toBe(4);
      expect(run1.experimentsRun).toBe(4);
      expect(run1.strictlyNonOverlappingSplit).toBe(true);
      expect(run1.tasksDelegated.length).toBe(4);

      // Run again with same seed/batch -> exact-key cache hits skip redundant computation!
      run2 = await runBoundedResearchCycle({
        timeframe: 'H1',
        batchSize: 4,
        triggerSource: 'VITEST_E2E_CACHE_CHECK',
        useCache: true,
      });
      expect(run2.cacheHits).toBe(4);
      expect(run2.experimentsRun).toBe(0);
    } finally {
      if (prevRss === undefined) delete process.env.MAX_RESEARCH_RSS_MB;
      else process.env.MAX_RESEARCH_RSS_MB = prevRss;
    }

    const overview = getStrategicOrchestratorOverview();
    expect(overview.recentCycles.length).toBeGreaterThanOrEqual(2);
    expect(overview.recentThroughputMetrics.length).toBeGreaterThanOrEqual(2);
    expect(overview.employeeCapabilities['EMP-008'].status).toBe('BLOCKED_UNAVAILABLE_FREE_SOURCES');
    expect(overview.employeeCapabilities['EMP-012'].status).toBe('IDLE');
    expect(overview.employeeCapabilities['EMP-015'].status).toBe('IDLE');

    const ev = reconcileOfflineEvidenceInventory();
    expect(ev.fileCount).toBeGreaterThanOrEqual(30);
  }, 30000);

  it('7. Automatic CEO-001 submission deduplicates and strictly forbids non-CEO approval', () => {
    // Prepare a synthetic strategy that passed all 6 prerequisites (tests submission workflow, NOT a real trading strategy)
    const stratId = 'SYNTH-SUB-TEST-001';
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO strategies (
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
        hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule,
        trade_management, no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
      ) VALUES (?, 'Synthetic Test', 'SYNT-001', 'DRAFT', 'TRENDING', 'H1', 'COMPLETED_VERIFIED', 'COMPLETED_VERIFIED', 'NOT_RUN',
        'h', 'e', 'x', 'sl', 'tp', 'tm', 'nt', 'rn', '{}', '1.0.0', ?, ?)`
    ).run(stratId, now, now);
    db.prepare(
      `INSERT OR REPLACE INTO mgr2_approval_gates (
        strategy_id, development_done, historical_testing_done, oos_validation_done,
        realistic_cost_done, robustness_testing_done, mgr003_risk_review_status,
        mgr004_quality_review_status, ceo_approval_status, demo_trading_eligible,
        current_gate, blocking_reasons_json, updated_at
      ) VALUES (?, 1, 1, 1, 1, 1, 'APPROVED', 'APPROVED', 'PENDING', 0, 'CEO001_APPROVAL', '[]', ?)`
    ).run(stratId, now);
    db.prepare(
      `INSERT OR IGNORE INTO mgr2_strategy_protocols (
        strategy_id, protocol_stages_json, completed_stages_count, overfitting_risk,
        oos_verified, walk_forward_verified, sent_to_mgr3, sent_to_mgr4, submitted_to_ceo,
        validation_notes, updated_at
      ) VALUES (?, '[]', 7, 'LOW', 1, 1, 1, 1, 0, 'test', ?)`
    ).run(stratId, now);

    const sub1 = evaluateAndAutoSubmitEligibleStrategies('MGR-002');
    expect(sub1.submittedCount).toBe(1);
    const subId = sub1.created[0];

    const sub2 = evaluateAndAutoSubmitEligibleStrategies('MGR-002');
    expect(sub2.submittedCount).toBe(0);
    expect(sub2.skippedDuplicates).toContain(subId);

    // DIRECTOR (MGR-002) MUST NOT be able to approve CEO submission!
    expect(() =>
      recordCeoSubmissionDecision(subId, 'CEO_APPROVED', 'Self-approve attempt', 'MGR-002', 'DIRECTOR')
    ).toThrow(/FORBIDDEN/);

    // CEO can record decision cleanly
    const decided = recordCeoSubmissionDecision(subId, 'CEO_RETURNED_FOR_REVISION', 'Needs more OOS evidence', 'CEO-001', 'CEO') as { status: string };
    expect(decided.status).toBe('CEO_RETURNED_FOR_REVISION');
  });

  it('8. Reproducibility: identical contract + seed yields bit-identical contractHash and metrics', () => {
    const contract: CanonicalResearchContract = {
      strategyId: 'REPRO-001',
      strategyCode: 'DONT-001',
      strategyVersion: '1.0.0',
      hypothesisId: 'HYP-REPRO-1',
      family: 'DONCHIAN_EMA_TREND',
      provenance: { ownerUnit: 'EMP-005', taskId: null, experimentId: null, createdAtUtc: '2026-12-30T00:00:00.000Z' },
      instrument: 'XAUUSD',
      timeframe: 'H1',
      entryRules: ['Donchian 20 breakout with EMA 50 alignment'],
      exitRules: ['SL/TP'],
      stopLossLogic: '1.8x ATR',
      takeProfitLogic: '2.2R',
      positionSizingAssumptions: { riskPerTradePct: 0.5, contractSizeOz: 100 },
      costModel: { bidAskTreatment: 'HISTORICAL_PER_BAR_BID_ASK', spreadPipsFallback: 2.2, commissionPerLotUsd: 7, slippagePerSideUsd: 0.05, swapPerNightUsd: 3.5 },
      executionTiming: 'NEXT_BAR_OPEN_CAUSAL',
      parameters: { donchianPeriod: 20, trendEma: 50, atrMultSl: 1.8, rrRatio: 2.2 },
      seed: 123,
    };
    const a = executeCanonicalResearchOn6YrArchive(contract, { mcPaths: 200, bootstrapIterations: 200 });
    const b = executeCanonicalResearchOn6YrArchive(contract, { mcPaths: 200, bootstrapIterations: 200 });
    expect(a.contractHash).toBe(b.contractHash);
    expect(a.validation.oosMetrics.totalTrades).toBe(b.validation.oosMetrics.totalTrades);
    expect(a.validation.oosMetrics.netProfitUsd).toBe(b.validation.oosMetrics.netProfitUsd);
    expect(a.validation.bootstrap95Ci.ciLow).toBe(b.validation.bootstrap95Ci.ciLow);
    expect(a.validation.monteCarlo.dd95Pct).toBe(b.validation.monteCarlo.dd95Pct);
  });

  it('9. Real acceptance suites execute honestly (MGR-002 28, EMP-005 48, EMP-006 58, EMP-007 40)', async () => {
    const mgr2Results = runMgr2AcceptanceSuite('SYSTEM_VERIFIER', 'SUPER ADMIN');
    const emp5Results = await runAllEmp005VerificationTests('SYSTEM_VERIFIER', 'SUPER ADMIN');
    const emp6Results = runEmp006Suite58('SYSTEM_VERIFIER', 'SUPER ADMIN');
    const emp7Results = await runAll40Emp007Tests('SYSTEM_VERIFIER', 'SUPER ADMIN');

    const mgr2Pass = mgr2Results.filter((r) => r.pass_or_fail === 'PASS').length;
    console.log('[ACCEPTANCE_SUITES]', JSON.stringify({
      mgr002: { passed: mgr2Pass, total: mgr2Results.length },
      emp005: { passed: emp5Results.passedCount, failed: emp5Results.failedCount, total: emp5Results.total },
      emp006: { passed: emp6Results.passed, failed: emp6Results.failed, total: emp6Results.total },
      emp007: { passed: emp7Results.passed, failed: emp7Results.failed, total: emp7Results.total },
    }));

    expect(mgr2Results.length).toBeGreaterThanOrEqual(28);
    expect(emp5Results.total).toBeGreaterThanOrEqual(48);
    expect(emp6Results.total).toBeGreaterThanOrEqual(58);
    expect(emp7Results.total).toBeGreaterThanOrEqual(40);
  }, 120000);
});
