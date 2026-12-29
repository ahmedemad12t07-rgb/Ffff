import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDbPath = path.join(os.tmpdir(), `supreme_gold_raw_trade_test_${process.pid}_${Date.now()}.db`);
process.env.SUPREME_GOLD_DB_PATH = tempDbPath;

describe('Raw Trade Logging Forensic Repair & Persistence Verification', () => {
  let db: any;
  let initDatabase: () => void;
  let runQuantitativeBacktest: any;
  let persistBacktestRunAtomically: any;
  let verifyRawTradeLogReadback: any;

  beforeAll(async () => {
    const dbMod = await import('../../db.ts');
    db = dbMod.db;
    initDatabase = dbMod.initDatabase;
    initDatabase();

    const btMod = await import('../backtestEngine.ts');
    runQuantitativeBacktest = btMod.runQuantitativeBacktest;
    persistBacktestRunAtomically = btMod.persistBacktestRunAtomically;
    verifyRawTradeLogReadback = btMod.verifyRawTradeLogReadback;
  });

  afterAll(() => {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
    for (const suffix of ['', '-wal', '-shm']) {
      const f = `${tempDbPath}${suffix}`;
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
  });

  it('reuses existing backtest_trades table with enriched columns & unique indexes (no duplicate v3 table)', () => {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r: any) => r.name);
    expect(tables).toContain('backtest_trades');
    expect(tables).not.toContain('raw_trade_execution_logs_v3');

    const cols = db.prepare(`PRAGMA table_info(backtest_trades)`).all().map((c: any) => c.name);
    for (const requiredCol of [
      'strategy_id',
      'strategy_version',
      'trade_uid',
      'symbol',
      'timeframe',
      'stop_loss',
      'take_profit',
      'spread_cost',
      'commission_cost',
      'slippage_cost',
      'swap_cost',
      'exit_reason',
      'data_source',
      'data_provenance',
      'simulator_mode',
      'config_hash',
      'integrity_hash',
      'created_at',
    ]) {
      expect(cols).toContain(requiredCol);
    }

    const idxNames = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='backtest_trades'`)
      .all()
      .map((i: any) => i.name);
    expect(idxNames).toContain('idx_backtest_trades_run_no');
    expect(idxNames).toContain('idx_backtest_trades_uid');
  });

  it('persists full RULE_FAITHFUL raw trade logs atomically for STRAT-001 and STRAT-002 and verifies SHA-256 read-back', () => {
    const strat1Before = db.prepare(`SELECT params_json, hypothesis, entry_rules, exit_rules FROM strategies WHERE id='STRAT-001'`).get();
    const strat2Before = db.prepare(`SELECT params_json, hypothesis, entry_rules, exit_rules FROM strategies WHERE id='STRAT-002'`).get();

    const bt1 = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-001',
        testType: 'Historical Backtesting',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'ECN',
        spreadPips: 2.2,
        commissionPerLot: 3.5,
        slippagePips: 0.5,
        swapPerNight: 3.0,
        riskPerTradePct: 0.5,
        dataSourceScope: 'ARCHIVE_CSV_SPOT',
      },
      'MGR-002',
      'DIRECTOR'
    );

    const bt2 = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-002',
        testType: 'Historical Backtesting',
        timeframe: 'H1',
        initialBalance: 10000,
        accountType: 'ECN',
        spreadPips: 2.2,
        commissionPerLot: 3.5,
        slippagePips: 0.5,
        swapPerNight: 3.0,
        riskPerTradePct: 0.5,
        dataSourceScope: 'ARCHIVE_CSV_SPOT',
      },
      'MGR-002',
      'DIRECTOR'
    );

    expect(bt1.id).not.toBe(bt2.id);
    expect(bt1.total_trades).toBeGreaterThan(50);
    expect(bt2.total_trades).toBeGreaterThan(30);

    for (const bt of [bt1, bt2]) {
      const check = verifyRawTradeLogReadback(bt.id);
      expect(check.verified).toBe(true);
      expect(check.persistedCount).toBe(bt.total_trades);
      expect(check.hashVerifiedCount).toBe(bt.total_trades);
      expect(check.hashMismatchCount).toBe(0);
      expect(check.duplicateTradeNos).toBe(0);

      const sample = db.prepare(`SELECT * FROM backtest_trades WHERE backtest_id = ? ORDER BY trade_no ASC LIMIT 1`).get(bt.id);
      expect(sample.strategy_id).toBe(bt.strategy_id);
      expect(sample.data_provenance).toBe('NEW_RESEARCH_RUN');
      expect(sample.simulator_mode).toBe('RULE_FAITHFUL');
      expect(sample.config_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(sample.integrity_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(sample.stop_loss).not.toBeNull();
      expect(sample.take_profit).not.toBeNull();
      expect(sample.spread_cost).not.toBeNull();
      expect(sample.commission_cost).not.toBeNull();
      expect(sample.slippage_cost).not.toBeNull();
      expect(sample.exit_reason).toBeTruthy();

      const charts = JSON.parse(bt.charts_json);
      expect(charts.runProvenance).toBe('NEW_RESEARCH_RUN');
      expect(charts.configHash).toBe(sample.config_hash);
    }

    // Strategy definitions and risk limits must remain untouched
    const strat1After = db.prepare(`SELECT params_json, hypothesis, entry_rules, exit_rules FROM strategies WHERE id='STRAT-001'`).get();
    const strat2After = db.prepare(`SELECT params_json, hypothesis, entry_rules, exit_rules FROM strategies WHERE id='STRAT-002'`).get();
    expect(strat1After).toEqual(strat1Before);
    expect(strat2After).toEqual(strat2Before);

    const risk = db.prepare(`SELECT max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct FROM risk_profiles WHERE id='DEFAULT-RISK'`).get();
    expect(risk).toEqual({ max_daily_drawdown_pct: 2, max_total_drawdown_pct: 6, max_risk_per_trade_pct: 0.5 });
  });

  it('detects tampering via integrity_hash verification on read-back', () => {
    const bt = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-002',
        testType: 'Out-of-Sample',
        timeframe: 'H1',
        initialBalance: 10000,
        accountType: 'ECN',
        spreadPips: 2.2,
        commissionPerLot: 3.5,
        slippagePips: 0.5,
        dataSourceScope: 'ARCHIVE_CSV_SPOT',
      },
      'MGR-002',
      'DIRECTOR'
    );
    expect(verifyRawTradeLogReadback(bt.id).verified).toBe(true);

    // Tamper with one persisted row in isolated test DB
    db.prepare(`UPDATE backtest_trades SET net_pnl = net_pnl + 999 WHERE backtest_id = ? AND trade_no = 1`).run(bt.id);
    const afterTamper = verifyRawTradeLogReadback(bt.id);
    expect(afterTamper.verified).toBe(false);
    expect(afterTamper.hashMismatchCount).toBe(1);
  });

  it('preserves LEGACY_SMA_PROXY compatibility and tags proxy provenance honestly', () => {
    const proxyBt = runQuantitativeBacktest(
      {
        strategyId: 'STRAT-001',
        testType: 'Historical Backtesting',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'ECN',
        spreadPips: 2.2,
        commissionPerLot: 3.5,
        slippagePips: 0.5,
        dataSourceScope: 'ARCHIVE_CSV_SPOT',
        fidelityMode: 'LEGACY_SMA_PROXY',
      },
      'MGR-002',
      'DIRECTOR'
    );
    const sample = db.prepare(`SELECT simulator_mode, exit_reason FROM backtest_trades WHERE backtest_id = ? LIMIT 1`).get(proxyBt.id);
    expect(sample.simulator_mode).toBe('LEGACY_SMA_PROXY');
    expect(sample.exit_reason).toBeTruthy();
    const s = db.prepare(`SELECT backtest_status FROM strategies WHERE id='STRAT-001'`).get();
    expect(s.backtest_status).toBe('COMPLETED_PROXY_UNVERIFIED');
  });

  it('prevents duplicate trade_no rows and rolls back header+trades atomically on mid-batch persistence failure', () => {
    const failRunId = `BT-ROLLBACK-TEST-${Date.now()}`;
    const now = new Date().toISOString();
    const beforeHeaders = db.prepare(`SELECT COUNT(*) as c FROM backtests`).get().c;
    const beforeTrades = db.prepare(`SELECT COUNT(*) as c FROM backtest_trades`).get().c;

    expect(() =>
      persistBacktestRunAtomically({
        backtestRow: [
          failRunId, 'STRAT-001', '1.0.0', 'Historical Backtesting', 'M15',
          now, now, 10000, 'ECN', 2.0, 3.5, 0.5, 'TEST_SRC', 1,
          0, 0, 0, 0, 0, 0, 0, 2, 0, 0, '{}', '{}', 'TEST', now,
        ],
        trades: [
          { trade_no: 1, direction: 'BUY', entry_ts: 1, exit_ts: 2, entry_price: 2000, exit_price: 2005, lot_size: 0.1, gross_pnl: 50, costs: 5, swap_cost: 0, net_pnl: 45, balance_after: 10045 },
          // Duplicate trade_no=1 must trigger UNIQUE constraint violation and roll back ENTIRE transaction
          { trade_no: 1, direction: 'SELL', entry_ts: 3, exit_ts: 4, entry_price: 2005, exit_price: 2000, lot_size: 0.1, gross_pnl: 50, costs: 5, swap_cost: 0, net_pnl: 45, balance_after: 10090 },
        ],
        tradeMeta: {
          backtestId: failRunId,
          strategyId: 'STRAT-001',
          strategyVersion: '1.0.0',
          symbol: 'XAUUSD',
          timeframe: 'M15',
          dataSource: 'TEST_SRC',
          dataProvenance: 'DEMO_SYNTHETIC_OR_TEST',
          simulatorMode: 'RULE_FAITHFUL',
          configHash: '0'.repeat(64),
          createdAt: now,
        },
      })
    ).toThrow(/UNIQUE/i);

    const afterHeaders = db.prepare(`SELECT COUNT(*) as c FROM backtests`).get().c;
    const afterTrades = db.prepare(`SELECT COUNT(*) as c FROM backtest_trades`).get().c;
    expect(afterHeaders).toBe(beforeHeaders);
    expect(afterTrades).toBe(beforeTrades);
    expect(db.prepare(`SELECT id FROM backtests WHERE id = ?`).get(failRunId)).toBeUndefined();
  });

  it('distinguishes NULL (unavailable) from actual 0 when persisting raw trades', () => {
    const nullRunId = `BT-NULLTEST-${Date.now()}`;
    const now = new Date().toISOString();
    persistBacktestRunAtomically({
      backtestRow: [
        nullRunId, 'STRAT-001', '1.0.0', 'Historical Backtesting', 'M15',
        now, now, 10000, 'ECN', 0, 0, 0, 'TEST_SRC', 1,
        10, 1, 100, 0, 10, 10, 0, 1, 10, 0, '{}', '{}', 'TEST', now,
      ],
      trades: [
        {
          trade_no: 1,
          direction: 'BUY',
          entry_ts: 1000,
          exit_ts: 2000,
          entry_price: 2500,
          exit_price: 2501,
          stop_loss: null,
          take_profit: null,
          lot_size: 0.1,
          gross_pnl: 10,
          costs: 0,
          spread_cost: null,
          commission_cost: null,
          slippage_cost: null,
          swap_cost: 0,
          net_pnl: 10,
          balance_after: 10010,
          exit_reason: null,
        },
      ],
      tradeMeta: {
        backtestId: nullRunId,
        strategyId: 'STRAT-001',
        strategyVersion: '1.0.0',
        symbol: 'XAUUSD',
        timeframe: 'M15',
        dataSource: 'TEST_SRC',
        dataProvenance: 'DEMO_SYNTHETIC_OR_TEST',
        simulatorMode: 'RULE_FAITHFUL',
        configHash: 'a'.repeat(64),
        createdAt: now,
      },
    });

    const row = db.prepare(`SELECT stop_loss, take_profit, spread_cost, commission_cost, slippage_cost, swap_cost, exit_reason FROM backtest_trades WHERE backtest_id = ?`).get(nullRunId);
    expect(row.stop_loss).toBeNull();
    expect(row.take_profit).toBeNull();
    expect(row.spread_cost).toBeNull();
    expect(row.commission_cost).toBeNull();
    expect(row.slippage_cost).toBeNull();
    expect(row.exit_reason).toBeNull();
    expect(row.swap_cost).toBe(0);
    expect(verifyRawTradeLogReadback(nullRunId).verified).toBe(true);
  });

  it('generates collision-resistant run IDs for back-to-back runs in the same millisecond window', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const bt = runQuantitativeBacktest(
        {
          strategyId: 'STRAT-002',
          testType: 'Historical Backtesting',
          timeframe: 'H1',
          initialBalance: 10000,
          accountType: 'ECN',
          spreadPips: 2.2,
          commissionPerLot: 3.5,
          slippagePips: 0.5,
          dataSourceScope: 'ARCHIVE_CSV_SPOT',
        },
        'MGR-002',
        'DIRECTOR'
      );
      ids.add(bt.id);
    }
    expect(ids.size).toBe(3);
  });
});
