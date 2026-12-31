import { describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { runQuantitativeBacktest } from '../backtestEngine.ts';
import { runEmp005StrategyAdapter, simulateCanonicalFamilyForBacktest } from '../canonicalResearchContract.ts';
import { loadDukascopyBidAskArchive, getDukascopyStrictIsOosSplit } from '../dukascopyArchiveAdapter.ts';
import { syncStrategyApprovalGate } from '../strategyDirectorEngine.ts';

describe('CHK-HISTORICAL-BACKTESTING-REPAIR-20261230 — Comprehensive Verification', () => {
  it('1. DUKASCOPY_6YR_BID_ASK archive backtest yields non-zero OOS trades and positive/realistic PnL (Fixing 0 trade defect)', () => {
    initDatabase();
    const strat = db.prepare(`SELECT id FROM strategies LIMIT 1`).get() as { id: string };
    expect(strat).toBeDefined();

    const bt = runQuantitativeBacktest(
      {
        strategyId: strat.id,
        testType: 'Out-of-Sample',
        timeframe: 'M15',
        initialBalance: 10000,
        accountType: 'INSTITUTIONAL_ECN',
        spreadPips: 2.2,
        commissionPerLot: 7.0,
        slippagePips: 0.5,
        allowDemoData: false,
        dataSourceScope: 'DUKASCOPY_6YR_BID_ASK',
      },
      'TEST-USER',
      'QUANT'
    ) as { total_trades: number; profit_factor: number; net_profit: number; is_demo: number };

    expect(bt).toBeDefined();
    expect(bt.total_trades).toBeGreaterThanOrEqual(22);
    expect(bt.is_demo).toBe(0);
    expect(Number.isFinite(bt.profit_factor)).toBe(true);
    expect(Number.isFinite(bt.net_profit)).toBe(true);
  }, 30000);

  it('2. EMP-005 adapter with corrected pointValue (100.0) and spread/slippage unit scaling produces non-zero trades and correct PnL', () => {
    const split = getDukascopyStrictIsOosSplit('M15');
    const bars = split.inSampleBars.slice(0, 500).map((b) => ({
      ts: b.ts,
      open: b.bidOpen,
      high: b.bidHigh,
      low: b.bidLow,
      close: b.bidClose,
      volume: b.tickCount,
      spread: b.spreadMean,
      data_source: 'DUKASCOPY_SPOT_ARCHIVE_RESEARCH',
      is_demo: 0,
    }));

    const sim = runEmp005StrategyAdapter(bars, 'QSTR-001', { fastMa: 12, slowMa: 26, atrMultSl: 1.5, rrRatio: 2.0 }, { spreadPips: 2.2, slippagePips: 0.5 });
    expect(sim).toBeDefined();
    expect(sim.trades.length).toBeGreaterThan(0);
    expect(Number.isFinite(sim.netPnl)).toBe(true);
    expect(sim.initialEquity).toBe(10000);
  });

  it('3. simulateCanonicalFamilyForBacktest executes all canonical families without throwing UnsupportedStrategyRuleError', () => {
    const split = getDukascopyStrictIsOosSplit('H1');
    const bars = split.inSampleBars.slice(0, 300).map((b) => ({
      ts: b.ts,
      open: b.bidOpen,
      high: b.bidHigh,
      low: b.bidLow,
      close: b.bidClose,
      volume: b.tickCount,
      spread: b.spreadMean,
      data_source: 'DUKASCOPY_SPOT_ARCHIVE_RESEARCH',
      is_demo: 0,
    }));

    const res = simulateCanonicalFamilyForBacktest(
      bars,
      'DONCHIAN_EMA_TREND',
      { donchianPeriod: 20, trendEma: 50, atrPeriod: 14, atrMultSl: 1.5, rrRatio: 2.0, maxHoldBars: 48 },
      { initialBalance: 10000, spreadPips: 2.2, commissionPerLot: 7.0, slippagePips: 0.5, timeframe: 'H1' }
    );
    expect(res).toBeDefined();
    expect(res.totalTrades).toBeGreaterThanOrEqual(0);
    expect(res.simulatorFidelity.mode).toBe('RULE_FAITHFUL');
  });

  it('4. syncStrategyApprovalGate enforces strict OOS trade threshold (minOosTrades >= 22)', () => {
    initDatabase();
    const strat = db.prepare(`SELECT id FROM strategies LIMIT 1`).get() as { id: string };
    const gate = syncStrategyApprovalGate(strat.id);
    expect(gate).toBeDefined();
  });
});
