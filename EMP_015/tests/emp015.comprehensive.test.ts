import http from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../server/db.ts';
import { signSessionToken } from '../../server/auth.ts';
import { EMP015_IDENTITY, type CentContractSpec } from '../config/constants.ts';
import { auditLookAheadBias, splitWithPurgingAndEmbargo } from '../engines/antiLeakageAndSplits.ts';
import { runSeededMonteCarlo } from '../engines/monteCarloEngine.ts';
import {
  computeRegimeBreakdown,
  runParameterSensitivityGrid,
  runSpreadAndSlippageStressTests,
  runWalkForwardAnalysis,
  simulateCausalStrategy,
} from '../engines/strategyAndRegimeEngine.ts';
import { generateSyntheticXauusdBars } from '../engines/syntheticDataGenerator.ts';
import { ensureEmp015Database } from '../repositories/sqliteEmp015Repo.ts';
import { registerEmp015Routes } from '../server/api/registerEmp015Routes.ts';
import { executeEmp015SelfTestSuite } from '../services/emp015Service.ts';
import { computeTradeAccountingUsc, computeUnifiedMetrics } from '../utils/mathAndStats.ts';

const VERIFIED_CENT_SPEC: CentContractSpec = {
  specId: 'TEST-XAUUSD-CENT-V1',
  symbol: 'XAUUSD',
  accountType: 'CENT_ACCOUNT',
  accountCurrency: 'USC',
  contractSizeOz: 100,
  centsPerUsd: 100,
  tickSize: 0.01,
  tickValueUsc: 100,
  pipSize: 0.1,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 50,
  verified: true,
  source: 'UNIT_TEST_VERIFIED',
};

function startEmp015TestServer() {
  initDatabase();
  ensureEmp015Database();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  registerEmp015Routes(app);
  const server = http.createServer(app);
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

describe('EMP-015 Testing, Statistics & Performance Engineer – Full Verification Suite', () => {
  let srv: { baseUrl: string; close: () => Promise<void> };
  let emp015Token: string;
  let viewerToken: string;

  beforeAll(async () => {
    srv = await startEmp015TestServer();
    const now = new Date().toISOString();

    db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
      'EMP-015',
      'EMP-015',
      'مهندس الاختبارات والإحصاءات والأداء',
      'EMP-015 Test Role',
      70
    );
    db.prepare(`INSERT OR IGNORE INTO roles (id, name, arabic_name, description, rank) VALUES (?, ?, ?, ?, ?)`).run(
      'VIEWER_TEST',
      'VIEWER_TEST',
      'مشاهد',
      'Read-only role without backtest permission',
      5
    );
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
    ).run('EMP015_TEST_USR', 'emp015.test@supremegold.ai', 'EMP-015 Engineer', 'hashed', 'EMP-015', now);
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
    ).run('VIEWER_TEST_USR', 'viewer015@supremegold.ai', 'Restricted Viewer', 'hashed', 'VIEWER_TEST', now);

    emp015Token = signSessionToken({
      id: 'EMP015_TEST_USR',
      email: 'emp015.test@supremegold.ai',
      full_name: 'EMP-015 Engineer',
      role_id: 'EMP-015',
      status: 'ACTIVE',
    });
    viewerToken = signSessionToken({
      id: 'VIEWER_TEST_USR',
      email: 'viewer015@supremegold.ai',
      full_name: 'Restricted Viewer',
      role_id: 'VIEWER_TEST',
      status: 'ACTIVE',
    });
  });

  afterAll(async () => {
    if (srv) await srv.close();
  });

  it('1. Enforces accurate Cent-Account (USC) financial math & prevents double deduction of spread', () => {
    const acct = computeTradeAccountingUsc({
      direction: 'BUY',
      entryPrice: 2650.0,
      exitPrice: 2655.0, // +5.00 USD move = 500 ticks * 100 USC/tick * 0.01 lot = 500 USC gross
      lotSize: 0.01,
      holdingNights: 1,
      spreadPips: 2.5, // 2.5 pips = 25 ticks * 100 * 0.01 = 25 USC
      slippagePips: 0.5, // 0.5 pips = 5 ticks * 100 * 0.01 = 5 USC
      commissionPerLotUsc: 700, // 700 * 0.01 = 7 USC
      swapPerNightUsc: 100, // 1 * 100 * 0.01 = 1 USC
      spec: VERIFIED_CENT_SPEC,
    });

    expect(acct.grossPnlUsc).toBe(500);
    expect(acct.spreadCostUsc).toBe(25);
    expect(acct.slippageCostUsc).toBe(5);
    expect(acct.commissionCostUsc).toBe(7);
    expect(acct.swapCostUsc).toBe(1);
    expect(acct.totalCostUsc).toBe(38);
    expect(acct.netPnlUsc).toBe(462); // Exact: 500 - 38 = 462 (no double spread deduction!)
  });

  it('2. Computes unified metrics (PF, Expectancy, R:R, MaxDD monetary & %) and guards Profit Factor division by zero', () => {
    const baseTs = Date.now() - 10 * 3600_000;
    const allWins = computeUnifiedMetrics({
      initialBalanceUsc: 100_000,
      totalBarsDurationMs: 10 * 3600_000,
      trades: [
        {
          tradeNo: 1,
          direction: 'BUY',
          signalTs: baseTs,
          entryTs: baseTs + 60_000,
          exitTs: baseTs + 120_000,
          entryPrice: 2650,
          exitPrice: 2653,
          stopLoss: 2648,
          takeProfit: 2654,
          lotSize: 0.01,
          grossPnlUsc: 300,
          spreadCostUsc: 25,
          commissionCostUsc: 7,
          slippageCostUsc: 5,
          swapCostUsc: 0,
          totalCostUsc: 37,
          netPnlUsc: 263,
          balanceAfterUsc: 100_263,
          rMultiple: 1.3,
          holdingMinutes: 1,
          regime: 'TRENDING',
        },
      ],
    });
    expect(allWins.status).toBe('OK');
    expect(allWins.profitFactor).toBeNull();
    expect(allWins.profitFactorNote).toBe('NO_LOSING_TRADES_DIVISION_BY_ZERO_GUARDED');
    expect(allWins.transactionCosts.doubleDeductionCheckPassed).toBe(true);

    const zeroTrades = computeUnifiedMetrics({
      initialBalanceUsc: 100_000,
      totalBarsDurationMs: 3600_000,
      trades: [],
    });
    expect(zeroTrades.status).toBe('NO_TRADE');
    expect(zeroTrades.tradeCount).toBe(0);
    expect(zeroTrades.netProfitUsc).toBe(0);
  });

  it('3. Refuses unverified contract spec or insufficient bars with REQUEST_MORE_DATA (never guesses)', () => {
    const bars = generateSyntheticXauusdBars({ timeframe: 'M15', barCount: 300, seed: 101 });
    expect(bars.every((b) => b.dataClassification === 'SYNTHETIC_TEST_DATA' && b.isSynthetic)).toBe(true);

    const unverifiedRes = simulateCausalStrategy({
      bars,
      strategy: {
        versionTag: '1.0.0',
        fastMa: 20,
        slowMa: 50,
        atrMultSl: 1.5,
        rrRatio: 2.2,
        riskPerTradePct: 0.5,
      },
      costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
      spec: { ...VERIFIED_CENT_SPEC, verified: false },
      initialBalanceUsc: 100_000,
    });
    expect(unverifiedRes.status).toBe('REQUEST_MORE_DATA');

    const shortBars = bars.slice(0, 20);
    const shortRes = simulateCausalStrategy({
      bars: shortBars,
      strategy: {
        versionTag: '1.0.0',
        fastMa: 20,
        slowMa: 50,
        atrMultSl: 1.5,
        rrRatio: 2.2,
        riskPerTradePct: 0.5,
      },
      costs: { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 },
      spec: VERIFIED_CENT_SPEC,
      initialBalanceUsc: 100_000,
    });
    expect(shortRes.status).toBe('REQUEST_MORE_DATA');
  });

  it('4. Detects look-ahead bias (future timestamps, duplicate/unordered bars, signalAfterEntry) and enforces Purging & Embargo', () => {
    const bars = generateSyntheticXauusdBars({ timeframe: 'M15', barCount: 400, seed: 202 });
    const split = splitWithPurgingAndEmbargo(bars, { purgeBars: 12, embargoBars: 12 });
    expect(split.sufficient).toBe(true);
    expect(split.splitAudit?.temporalSeparationVerified).toBe(true);
    expect(split.splitAudit?.purgedBeforeValidation).toBe(12);
    expect(split.splitAudit?.embargoBeforeOos).toBe(24);

    // Inject future timestamp leakage probe
    const futureBars = [...bars];
    futureBars[5] = { ...futureBars[5], ts: Date.now() + 3_600_000 };
    const audit = auditLookAheadBias(futureBars, [
      {
        tradeNo: 1,
        direction: 'BUY',
        signalTs: 2000,
        entryTs: 1000, // signalTs > entryTs violation!
        exitTs: 3000,
        entryPrice: 2650,
        exitPrice: 2652,
        stopLoss: 2645,
        takeProfit: 2655,
        lotSize: 0.01,
        grossPnlUsc: 200,
        spreadCostUsc: 25,
        commissionCostUsc: 7,
        slippageCostUsc: 5,
        swapCostUsc: 0,
        totalCostUsc: 37,
        netPnlUsc: 163,
        balanceAfterUsc: 100_163,
        rMultiple: 1,
        holdingMinutes: 15,
        regime: 'TRENDING',
      },
    ]);
    expect(audit.passed).toBe(false);
    expect(audit.futureTimestampBars).toBe(1);
    expect(audit.signalAfterEntryCount).toBe(1);
    expect(audit.nonMonotonicTimestamps).toBeGreaterThan(0);
  });

  it('5. Executes Walk-Forward, Parameter Sensitivity, Spread/Slippage Stress (1x..5x), and 7 Market Regimes', () => {
    const bars = generateSyntheticXauusdBars({ timeframe: 'H1', barCount: 480, seed: 303 });
    const strategy = {
      versionTag: '1.0.0',
      fastMa: 18,
      slowMa: 45,
      atrMultSl: 1.5,
      rrRatio: 2.0,
      riskPerTradePct: 0.5,
    };
    const costs = { spreadPips: 2.5, commissionPerLotUsc: 700, slippagePips: 0.5, swapPerNightUsc: 0 };

    const sim = simulateCausalStrategy({ bars, strategy, costs, spec: VERIFIED_CENT_SPEC, initialBalanceUsc: 100_000 });
    expect(sim.metrics.transactionCosts.doubleDeductionCheckPassed).toBe(true);

    const regimes = computeRegimeBreakdown({
      bars,
      barRegimes: sim.barRegimes,
      trades: sim.trades,
      initialBalanceUsc: 100_000,
    });
    expect(regimes).toHaveLength(7);

    const wf = runWalkForwardAnalysis({
      bars,
      strategy,
      costs,
      spec: VERIFIED_CENT_SPEC,
      initialBalanceUsc: 100_000,
      folds: 3,
      purgeBars: 8,
      embargoBars: 8,
    });
    expect(wf.length).toBeGreaterThanOrEqual(2);

    const sens = runParameterSensitivityGrid({
      bars,
      baseStrategy: strategy,
      costs,
      spec: VERIFIED_CENT_SPEC,
      initialBalanceUsc: 100_000,
    });
    expect(sens.cells).toHaveLength(9);

    const stress = runSpreadAndSlippageStressTests({
      bars,
      strategy,
      baseCosts: costs,
      spec: VERIFIED_CENT_SPEC,
      initialBalanceUsc: 100_000,
    });
    expect(stress).toHaveLength(5);
    expect(stress[4].spreadMultiplier).toBe(5);
    expect(stress[4].metrics.transactionCosts.spreadUsc).toBeGreaterThanOrEqual(
      stress[0].metrics.transactionCosts.spreadUsc
    );
  });

  it('6. Produces 100% deterministic seeded Monte Carlo (10,000 paths) and enforces Timeout Guard', () => {
    const samplePnls = [220, -110, 195, -95, 160, -105, 280, -115, 140, -90];
    const mcA = runSeededMonteCarlo({
      tradeNetPnlsUsc: samplePnls,
      initialCapitalUsc: 100_000,
      paths: 10_000,
      seed: 15042026,
      timeoutMs: 4000,
    });
    const mcB = runSeededMonteCarlo({
      tradeNetPnlsUsc: samplePnls,
      initialCapitalUsc: 100_000,
      paths: 10_000,
      seed: 15042026,
      timeoutMs: 4000,
    });

    expect(mcA.completedPaths).toBe(10_000);
    expect(mcA.status).toBe('COMPLETED');
    expect(mcA.terminalBalanceQuantilesUsc).toEqual(mcB.terminalBalanceQuantilesUsc);
    expect(mcA.maxDrawdownPctQuantiles).toEqual(mcB.maxDrawdownPctQuantiles);
    expect(mcA.disclaimer.length).toBeGreaterThan(20);

    // Timeout / resource guard test (minimum timeout 100ms on heavy 50,000 x 2,000 workload)
    const mcTimed = runSeededMonteCarlo({
      tradeNetPnlsUsc: samplePnls,
      initialCapitalUsc: 100_000,
      paths: 50_000,
      horizonTrades: 2_000,
      seed: 15042026,
      timeoutMs: 100,
    });
    expect(mcTimed.elapsedMs).toBeLessThanOrEqual(350);
  });

  it('7. Protects SQLite experiment & comparison ledgers from DELETE (preserving failed runs)', () => {
    const now = new Date().toISOString();
    const failId = `EXP15_FAIL_GUARD_${Date.now()}`;
    db.prepare(
      `INSERT OR IGNORE INTO emp015_experiments (
        experiment_id, idempotency_key, strategy_id, strategy_version, timeframe,
        data_classification, overall_status, approval_status, trade_count, look_ahead_passed,
        payload_json, reproducibility_hash, created_by, created_at
      ) VALUES (?, ?, 'STRAT-001', '1.0.0', 'M15', 'SYNTHETIC_TEST_DATA', 'FAILED', 'PENDING_INDEPENDENT_APPROVAL', 0, 0, '{}', 'hash', 'TEST', ?)`
    ).run(failId, `KEY_${failId}`, now);

    const cmpId = `CMP15_FAIL_GUARD_${Date.now()}`;
    db.prepare(
      `INSERT OR IGNORE INTO emp015_version_comparisons (
        comparison_id, idempotency_key, strategy_id, timeframe, old_version, new_version,
        verdict, payload_json, created_by, created_at
      ) VALUES (?, ?, 'STRAT-001', 'M15', '1.0.0', '1.1.0', 'NEW_DEGRADED_OR_REJECTED', '{}', 'TEST', ?)`
    ).run(cmpId, `KEY_${cmpId}`, now);

    expect(() => db.prepare(`DELETE FROM emp015_experiments WHERE experiment_id = ?`).run(failId)).toThrow(
      /DELETE FORBIDDEN/i
    );
    expect(() => db.prepare(`DELETE FROM emp015_version_comparisons WHERE comparison_id = ?`).run(cmpId)).toThrow(
      /DELETE FORBIDDEN/i
    );

    const preserved = db
      .prepare(`SELECT overall_status FROM emp015_experiments WHERE experiment_id = ?`)
      .get(failId) as { overall_status: string } | undefined;
    expect(preserved?.overall_status).toBe('FAILED');
  });

  it('8. Executes all HTTP API endpoints with RBAC, Idempotency Replay, and 403 Non-Self-Approval Guard', async () => {
    // Unauthenticated -> 401
    const unauthRes = await fetch(`${srv.baseUrl}/api/v1/emp015/health`);
    expect(unauthRes.status).toBe(401);

    // Restricted Viewer without run_backtests -> 403 ERR_RBAC_FORBIDDEN
    const forbiddenSynth = await fetch(`${srv.baseUrl}/api/v1/emp015/synthetic-data/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ timeframe: 'M15', barCount: 360, seed: 555 }),
    });
    expect(forbiddenSynth.status).toBe(403);

    // Generate synthetic data as EMP-015
    const genRes = await fetch(`${srv.baseUrl}/api/v1/emp015/synthetic-data/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emp015Token}`,
      },
      body: JSON.stringify({ timeframe: 'M15', barCount: 420, seed: 20260415 }),
    });
    expect(genRes.status).toBe(201);
    const genJson = (await genRes.json()) as { barCount: number; dataClassification: string };
    expect(genJson.barCount).toBe(420);
    expect(genJson.dataClassification).toBe('SYNTHETIC_TEST_DATA');

    // Run evaluation with idempotency key & verify replay
    const idemKey = `TEST_API_EVAL_${Date.now()}`;
    const evalBody = {
      idempotencyKey: idemKey,
      strategyId: 'STRAT-001',
      timeframe: 'M15',
      initialBalanceUsc: 100_000,
      dataClassification: 'SYNTHETIC_TEST_DATA',
      contractSpec: VERIFIED_CENT_SPEC,
      purgeBars: 10,
      embargoBars: 10,
      walkForwardFolds: 3,
      monteCarloPaths: 1000,
      monteCarloSeed: 15042026,
    };

    const eval1 = await fetch(`${srv.baseUrl}/api/v1/emp015/evaluate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emp015Token}`,
      },
      body: JSON.stringify(evalBody),
    });
    expect(eval1.status).toBe(201);
    const eval1Json = (await eval1.json()) as {
      experimentId: string;
      idempotentReplay: boolean;
      approvalStatus: string;
      lookAheadAudit: { passed: boolean };
    };
    expect(eval1Json.idempotentReplay).toBe(false);
    expect(eval1Json.approvalStatus).toBe('PENDING_INDEPENDENT_APPROVAL');
    expect(eval1Json.lookAheadAudit.passed).toBe(true);

    const eval2 = await fetch(`${srv.baseUrl}/api/v1/emp015/evaluate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emp015Token}`,
      },
      body: JSON.stringify(evalBody),
    });
    expect(eval2.status).toBe(200);
    const eval2Json = (await eval2.json()) as { experimentId: string; idempotentReplay: boolean };
    expect(eval2Json.experimentId).toBe(eval1Json.experimentId);
    expect(eval2Json.idempotentReplay).toBe(true);

    // Version comparison via HTTP
    const cmpRes = await fetch(`${srv.baseUrl}/api/v1/emp015/compare-versions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emp015Token}`,
      },
      body: JSON.stringify({
        idempotencyKey: `TEST_CMP_${Date.now()}`,
        strategyId: 'STRAT-001',
        timeframe: 'M15',
        dataClassification: 'SYNTHETIC_TEST_DATA',
        contractSpec: VERIFIED_CENT_SPEC,
        oldVersion: { versionTag: '1.0.0', fastMa: 20, slowMa: 50, atrMultSl: 1.5, rrRatio: 2.2, riskPerTradePct: 0.5 },
        newVersion: { versionTag: '1.1.0', fastMa: 15, slowMa: 45, atrMultSl: 1.8, rrRatio: 2.5, riskPerTradePct: 0.5 },
      }),
    });
    expect(cmpRes.status).toBe(201);

    // Constitutional Non-Self-Approval Guard -> 403
    const approveAttempt = await fetch(`${srv.baseUrl}/api/v1/emp015/approve-attempt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emp015Token}`,
      },
      body: JSON.stringify({ strategyId: 'STRAT-001' }),
    });
    expect(approveAttempt.status).toBe(403);
    const approveJson = (await approveAttempt.json()) as { error_code: string };
    expect(approveJson.error_code).toBe('ERR_SELF_APPROVAL_FORBIDDEN');
    expect(EMP015_IDENTITY.approvalAuthority).toBe(false);
  });

  it('9. Runs the 10-item EMP-015 live self-verification suite with 10/10 PASS', () => {
    const tests = executeEmp015SelfTestSuite('EMP015_TEST_USR', 'EMP-015');
    expect(tests).toHaveLength(10);
    const failed = tests.filter((t) => t.status !== 'PASS');
    expect(failed).toEqual([]);
  });
});
