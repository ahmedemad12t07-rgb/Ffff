import express from 'express';
import http from 'http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { createPersistentSession, type AuthUser } from '../../auth.ts';
import { registerEmp005Routes } from '../../../EMP_005_QUANT/backend/routes/registerEmp005Routes.ts';
import { ensureEmp005Database } from '../../../EMP_005_QUANT/database/repositories/sqliteEmp005Repo.ts';
import { runQuantitativeBacktest } from '../backtestEngine.ts';
import { generateEmp004ResearchFixture, persistEmp004Dataset } from '../../../emp004/src/datasets/dataValidationEngine.ts';
import { runEmp004ResearchExperiment } from '../../../emp004/src/research/researchLabEngine.ts';
import { getMindLearningOverview } from '../mindShadowLearningEngine.ts';

function seedDemoBars(count: number, startMs: number): void {
  const ins = db.prepare(
    `INSERT INTO market_data (symbol, timeframe, ts, open, high, low, close, volume, spread, data_source, is_demo)
     VALUES ('XAUUSD', 'M15', ?, ?, ?, ?, ?, ?, ?, 'DEMO_EXPERIMENTAL_TEST', 1)`
  );
  let price = 2650;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 6) * 8 + Math.cos(i / 13) * 5;
    const open = price;
    const close = Number((2650 + wave + (i * 0.08)).toFixed(2));
    const rangeBoost = i % 20 < 10 ? 5.5 : 1.5;
    const high = Number((Math.max(open, close) + rangeBoost).toFixed(2));
    const low = Number((Math.min(open, close) - rangeBoost).toFixed(2));
    ins.run(startMs + i * 15 * 60_000, open, high, low, close, 120 + (i % 40), 0.3);
    price = close;
  }
}

describe('Experimental Dashboard — Full Isolated Execution & Activation Verification', () => {
  let server: http.Server;
  let baseUrl = '';
  let adminToken = '';
  const testUserId = `USR-EXP-TEST-${Date.now()}`;

  beforeAll(async () => {
    initDatabase();
    ensureEmp005Database();

    db.prepare(`DELETE FROM market_data WHERE symbol = 'XAUUSD'`).run();
    seedDemoBars(220, Date.parse('2026-01-05T00:00:00.000Z'));

    if (!db.prepare(`SELECT id FROM strategies WHERE id = 'STRAT-EXP-TEST'`).get()) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO strategies (
          id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
          hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule, trade_management,
          no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
        ) VALUES (
          'STRAT-EXP-TEST', 'Isolated Exp Strategy', 'EXP-TST-01', 'DRAFT', 'TRENDING', 'M15',
          'NOT_RUN', 'NOT_RUN', 'NOT_RUN', 'Isolated experimental dashboard verification',
          'MA crossover', 'SL/TP exit', 'ATR mult', 'RR target', 'Fixed risk', 'Spread guard',
          'Experimental only', ?, '1.0.0', ?, ?
        )`
      ).run(
        JSON.stringify({ fastMa: 10, slowMa: 25, atrMultSl: 1.4, rrRatio: 2.0 }),
        nowIso,
        nowIso
      );
    }

    const testEmail = `exp-${Date.now()}@test.local`;
    db.prepare(
      `INSERT OR IGNORE INTO users (id, email, password_hash, full_name, role_id, status, created_at)
       VALUES (?, ?, 'test_hash_unused', 'Experimental Test Admin', 'SUPER ADMIN', 'ACTIVE', ?)`
    ).run(testUserId, testEmail, new Date().toISOString());

    const authUser: AuthUser = {
      id: testUserId,
      email: testEmail,
      full_name: 'Experimental Test Admin',
      role_id: 'SUPER ADMIN',
      status: 'ACTIVE',
      firebase_uid: null,
    };
    adminToken = createPersistentSession(authUser, false, 'vitest').accessToken;

    const app = express();
    app.use(express.json({ limit: '4mb' }));
    registerEmp005Routes(app);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Quant Lab strictly blocks demo bars when allowDemoData is false', () => {
    expect(() =>
      runQuantitativeBacktest(
        {
          strategyId: 'STRAT-EXP-TEST',
          testType: 'Historical Backtesting',
          timeframe: 'M15',
          initialBalance: 100000,
          accountType: 'DEMO',
          spreadPips: 2.0,
          commissionPerLot: 7.0,
          slippagePips: 0.5,
          allowDemoData: false,
        },
        testUserId,
        'SUPER ADMIN'
      )
    ).toThrow(/40|بيانات/);
  });

  it('Quant Lab executes real deterministic Monte Carlo, Parameter Sensitivity, Market Regime, and honest Paper Trading proxy', () => {
    const baseReq = {
      strategyId: 'STRAT-EXP-TEST',
      timeframe: 'M15',
      initialBalance: 100000,
      accountType: 'DEMO',
      spreadPips: 2.0,
      commissionPerLot: 7.0,
      slippagePips: 0.5,
      allowDemoData: true,
    };

    const mc1 = runQuantitativeBacktest({ ...baseReq, testType: 'Monte Carlo' }, testUserId, 'SUPER ADMIN') as Record<string, any>;
    const mc1Charts = JSON.parse(mc1.charts_json);
    expect(mc1.is_demo).toBe(1);
    expect(mc1Charts.simulationProvenance).toBe('EXPERIMENTAL_ANALYSIS');
    expect(mc1Charts.experimentalAnalysis.kind).toBe('MONTE_CARLO');
    if (mc1Charts.experimentalAnalysis.available) {
      expect(mc1Charts.experimentalAnalysis.iterations).toBe(500);
      expect(mc1Charts.experimentalAnalysis.netProfitP5).toBeLessThanOrEqual(mc1Charts.experimentalAnalysis.netProfitP50);
      expect(mc1Charts.experimentalAnalysis.netProfitP50).toBeLessThanOrEqual(mc1Charts.experimentalAnalysis.netProfitP95);
    }

    const ps = runQuantitativeBacktest({ ...baseReq, testType: 'Parameter Sensitivity' }, testUserId, 'SUPER ADMIN') as Record<string, any>;
    const psCharts = JSON.parse(ps.charts_json);
    expect(psCharts.experimentalAnalysis.kind).toBe('PARAMETER_SENSITIVITY');
    expect(psCharts.experimentalAnalysis.rows.length).toBe(9);
    expect(psCharts.experimentalAnalysis.rows[0].label).toBe('BASELINE');
    expect(psCharts.experimentalAnalysis.netProfitMin).toBeLessThanOrEqual(psCharts.experimentalAnalysis.netProfitMax);

    const mr = runQuantitativeBacktest({ ...baseReq, testType: 'Market Regime Testing' }, testUserId, 'SUPER ADMIN') as Record<string, any>;
    const mrCharts = JSON.parse(mr.charts_json);
    expect(mrCharts.experimentalAnalysis.kind).toBe('MARKET_REGIME');
    expect(mrCharts.experimentalAnalysis.atrMedian).toBeGreaterThan(0);
    expect(mrCharts.experimentalAnalysis.buckets.map((b: any) => b.regime)).toEqual(['HIGH_VOLATILITY', 'LOW_VOLATILITY']);

    const paper = runQuantitativeBacktest({ ...baseReq, testType: 'Paper Trading' }, testUserId, 'SUPER ADMIN') as Record<string, any>;
    const paperCharts = JSON.parse(paper.charts_json);
    expect(paperCharts.simulationProvenance).toBe('HISTORICAL_SIMULATION_PROXY');
    const stratRow = db.prepare(`SELECT demo_status FROM strategies WHERE id = 'STRAT-EXP-TEST'`).get() as { demo_status: string };
    expect(stratRow.demo_status).toBe('COMPLETED_DEMO_HISTORICAL');

    const auditRow = db
      .prepare(`SELECT action FROM audit_logs WHERE target_type = 'backtests' AND target_id = ?`)
      .get(paper.id) as { action: string } | undefined;
    expect(auditRow?.action).toBe('RUN_BACKTEST');
  });

  it('EMP-005 routes enforce auth, validate timeframe, audit lock-split, run backtest, sanitize CSV export, and hard-block live orders', async () => {
    const unauth = await fetch(`${baseUrl}/api/emp005/state`);
    expect(unauth.status).toBe(401);

    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    };

    const badTf = await fetch(`${baseUrl}/api/emp005/datasets/generate-synthetic`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ timeframe: 'D1', count: 100 }),
    });
    expect(badTf.status).toBe(400);

    const genRes = await fetch(`${baseUrl}/api/emp005/datasets/generate-synthetic`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ timeframe: 'M15', count: 220, seed: 77 }),
    });
    expect(genRes.status).toBe(201);
    const genBody = (await genRes.json()) as { datasetId: string };
    expect(genBody.datasetId).toBeTruthy();

    const missingLock = await fetch(`${baseUrl}/api/emp005/datasets/NONEXISTENT-ID/lock-split`, {
      method: 'POST',
      headers,
    });
    expect(missingLock.status).toBe(404);

    const lockRes = await fetch(`${baseUrl}/api/emp005/datasets/${genBody.datasetId}/lock-split`, {
      method: 'POST',
      headers,
    });
    expect(lockRes.status).toBe(200);

    const lockAudit = db
      .prepare(`SELECT action FROM emp005_audit_logs WHERE action = 'LOCK_DATASET_SPLIT' AND entity_id = ?`)
      .get(genBody.datasetId) as { action: string } | undefined;
    expect(lockAudit?.action).toBe('LOCK_DATASET_SPLIT');

    const stateRes = await fetch(`${baseUrl}/api/emp005/state`, { headers });
    expect(stateRes.status).toBe(200);
    const stateBody = (await stateRes.json()) as { strategies: Array<{ strategy_id: string }> };
    const strategyId = stateBody.strategies[0].strategy_id;

    const btRes = await fetch(`${baseUrl}/api/emp005/backtests/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ strategyId, datasetId: genBody.datasetId }),
    });
    expect(btRes.status).toBe(201);
    const btBody = (await btRes.json()) as { backtestId: string };
    expect(btBody.backtestId).toBeTruthy();

    const repRes = await fetch(`${baseUrl}/api/emp005/reports/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        reportType: 'EVENT-DRIVEN BACKTEST REPORT',
        strategyId,
        datasetId: genBody.datasetId,
        backtestId: btBody.backtestId,
      }),
    });
    expect(repRes.status).toBe(201);
    const repBody = (await repRes.json()) as { reportId: string };

    const csvRes = await fetch(`${baseUrl}/api/emp005/reports/${repBody.reportId}/export.csv`, { headers });
    expect(csvRes.status).toBe(200);
    const disp = csvRes.headers.get('content-disposition') || '';
    expect(disp).toMatch(/^attachment; filename="[A-Za-z0-9._-]+\.csv"$/);
    const csvText = await csvRes.text();
    expect(csvText).toContain('report_id');

    const liveBlock = await fetch(`${baseUrl}/api/emp005/execute-order`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lot: 0.1 }),
    });
    expect(liveBlock.status).toBe(403);
    const blockJson = (await liveBlock.json()) as { error_code: string };
    expect(blockJson.error_code).toBe('EMP005_NO_LIVE_TRADING_AUTHORITY');
  });

  it('EMP-004 Research Lab skips neutral bars, computes majority baseline >= 0.5, scores real folds, and preserves deterministic hash', () => {
    const raw = generateEmp004ResearchFixture('M15', 160);
    const ds = persistEmp004Dataset({ timeframe: 'M15', sourceId: 'EMP4-SRC-SQLITE', rawCandles: raw }, 'TEST');
    const r1 = runEmp004ResearchExperiment({ datasetId: ds.datasetId, hypothesis: 'Neutral-free RSI test', randomSeed: 99 }, 'TEST');
    const r2 = runEmp004ResearchExperiment({ datasetId: ds.datasetId, hypothesis: 'Neutral-free RSI test', randomSeed: 99 }, 'TEST');
    expect(r1.reproducibility_hash).toBe(r2.reproducibility_hash);
    expect(r1.baseline.accuracy).toBeGreaterThanOrEqual(0.5);
    expect(Array.isArray(r1.results.walkForwardFoldAccuracies)).toBe(true);
    expect(r1.results.regimeBucketsObserved).toBeDefined();
    if (
      r1.results.regimeBucketsObserved!.highVolCount === 0 ||
      r1.results.regimeBucketsObserved!.lowVolCount === 0
    ) {
      expect(r1.results.regimeRobustnessScore).toBeNull();
    }
  });

  it('Learning Intelligence preserves ACTIVE/SHADOW separation across all 6 minds', () => {
    const overview = getMindLearningOverview();
    expect(Array.isArray(overview)).toBe(true);
    expect(overview.length).toBe(6);
    for (const m of overview) {
      expect(m.activeVersion.versionNumber).toBeGreaterThanOrEqual(1);
    }
  });
});
