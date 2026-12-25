import React, { useCallback, useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

const TEST_TYPES = [
  'Historical Backtesting',
  'Out-of-Sample',
  'Walk-Forward',
  'Paper Trading',
  'Demo Trading',
  'Monte Carlo',
  'Spread Stress',
  'Slippage Stress',
  'Parameter Sensitivity',
  'Market Regime Testing',
];

interface BacktestRecord {
  id: string;
  strategy_id: string;
  strategy_version: string;
  test_type: string;
  timeframe: string;
  initial_balance: number;
  data_source: string;
  is_demo: number;
  net_profit: number;
  profit_factor: number;
  win_rate: number;
  max_drawdown: number;
  expectancy: number;
  avg_win: number;
  avg_loss: number;
  total_trades: number;
  avg_holding_minutes: number;
  transaction_costs: number;
  charts_json: string;
  created_at: string;
}

export const QuantPage: React.FC = () => {
  const [backtests, setBacktests] = useState<BacktestRecord[]>([]);
  const [strategies, setStrategies] = useState<Array<{ id: string; name: string; current_version: string }>>([]);
  const [selected, setSelected] = useState<BacktestRecord | null>(null);
  const [trades, setTrades] = useState<Array<{ trade_no: number; direction: string; entry_price: number; exit_price: number; lot_size: number; net_pnl: number; balance_after: number }>>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    strategyId: 'STRAT-001',
    testType: 'Historical Backtesting',
    timeframe: 'M15',
    initialBalance: 100000,
    accountType: 'INSTITUTIONAL_ECN',
    spreadPips: 2.0,
    commissionPerLot: 7.0,
    slippagePips: 0.5,
    riskPerTradePct: 0.5,
    allowDemoData: false,
  });

  const loadLab = useCallback(async () => {
    const [bts, stratRes] = await Promise.all([
      apiRequest<BacktestRecord[]>('/api/backtests'),
      apiRequest<{ strategies: Array<{ id: string; name: string; current_version: string }> }>('/api/strategies'),
    ]);
    setBacktests(bts);
    setStrategies(stratRes.strategies);
    if (bts.length > 0 && !selected) {
      setSelected(bts[0]);
    }
  }, [selected]);

  useEffect(() => {
    loadLab().catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل المختبر الكمي'));
  }, [loadLab]);

  useAutonomousSync(loadLab);

  useEffect(() => {
    if (!selected) return;
    apiRequest<{ trades: typeof trades }>(`/api/backtests/${selected.id}`)
      .then((res) => setTrades(res.trades))
      .catch(() => {});
  }, [selected]);

  const handleRunBacktest = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const bt = await apiRequest<BacktestRecord>('/api/backtests/run', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setSelected(bt);
      await loadLab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تشغيل الاختبار الكمي');
    } finally {
      setRunning(false);
    }
  };

  let parsedCharts: {
    equityCurve: Array<{ ts: number; equity: number }>;
    drawdownCurve: Array<{ ts: number; drawdownPct: number }>;
    monthlyReturns: Array<{ month: string; pnl: number }>;
    winLossDistribution: { wins: number; losses: number };
    tradeDistribution: Array<{ no: number; pnl: number }>;
    simulationProvenance?: string;
    walkForwardFolds?: Array<{
      foldIndex: number;
      trainBars: number;
      testBars: number;
      embargoBars: number;
      netProfit: number;
      maxDrawdown: number;
      totalTrades: number;
      profitFactor: number;
    }> | null;
    experimentalAnalysis?: {
      kind: 'MONTE_CARLO' | 'PARAMETER_SENSITIVITY' | 'MARKET_REGIME';
      available: boolean;
      reason?: string;
      seed?: number;
      iterations?: number;
      tradeSampleSize?: number;
      netProfitP5?: number;
      netProfitP50?: number;
      netProfitP95?: number;
      maxDrawdownP50Pct?: number;
      maxDrawdownP95Pct?: number;
      probabilityOfLossPct?: number;
      profitableRatioPct?: number;
      netProfitMin?: number;
      netProfitMax?: number;
      rows?: Array<{
        label: string;
        fastMa: number;
        slowMa: number;
        atrMultSl: number;
        rrRatio: number;
        netProfit: number;
        profitFactor: number;
        maxDrawdown: number;
        totalTrades: number;
      }>;
      atrPeriod?: number;
      atrMedian?: number;
      buckets?: Array<{
        regime: string;
        trades: number;
        winRate: number;
        netProfit: number;
        avgPnl: number;
        profitFactor: number;
      }>;
    } | null;
  } | null = null;
  if (selected?.charts_json) {
    try {
      parsedCharts = JSON.parse(selected.charts_json);
    } catch {
      parsedCharts = null;
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#F5F5F5]">المختبر الكمي للاختبارات والأداء · Quantitative Lab</h1>
        <p className="mt-1 text-xs text-[#9298A5]">
          تشغيل محرك اختبار فعلي على بيانات الشموع المخزنة مع احتساب السبريد والعمولة والانزلاق السعري بدون أي نتائج افتراضية.
        </p>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}

      {/* Backtest Runner Form */}
      <form onSubmit={handleRunBacktest} className="luxury-surface grid grid-cols-1 gap-4 rounded-2xl p-6 md:grid-cols-3 lg:grid-cols-5">
        <div>
          <label className="mb-1 block text-xs text-[#9298A5]">Strategy</label>
          <select
            value={form.strategyId}
            onChange={(e) => setForm({ ...form, strategyId: e.target.value })}
            className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
          >
            {strategies.map((s) => (
              <option key={s.id} value={s.id}>{s.id} · {s.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-[#9298A5]">نوع الاختبار</label>
          <select
            value={form.testType}
            onChange={(e) => setForm({ ...form, testType: e.target.value })}
            className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
          >
            {TEST_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-[#9298A5]">Timeframe</label>
          <select
            value={form.timeframe}
            onChange={(e) => setForm({ ...form, timeframe: e.target.value })}
            className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
          >
            {['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map((tf) => (
              <option key={tf} value={tf}>{tf}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-[#9298A5]">Initial Balance ($)</label>
          <input
            type="number"
            dir="ltr"
            value={form.initialBalance}
            onChange={(e) => setForm({ ...form, initialBalance: Number(e.target.value) })}
            className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs text-[#9298A5]">Spread / Slippage / Comm</label>
          <div className="grid grid-cols-3 gap-1" dir="ltr">
            <input
              type="number"
              step="0.1"
              value={form.spreadPips}
              onChange={(e) => setForm({ ...form, spreadPips: Number(e.target.value) })}
              className="font-mono-num rounded border border-[#292E38] bg-[#08090D] px-2 py-2 text-xs text-[#F5F5F5]"
              title="Spread pips"
            />
            <input
              type="number"
              step="0.1"
              value={form.slippagePips}
              onChange={(e) => setForm({ ...form, slippagePips: Number(e.target.value) })}
              className="font-mono-num rounded border border-[#292E38] bg-[#08090D] px-2 py-2 text-xs text-[#F5F5F5]"
              title="Slippage pips"
            />
            <input
              type="number"
              step="0.5"
              value={form.commissionPerLot}
              onChange={(e) => setForm({ ...form, commissionPerLot: Number(e.target.value) })}
              className="font-mono-num rounded border border-[#292E38] bg-[#08090D] px-2 py-2 text-xs text-[#F5F5F5]"
              title="Commission $"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 md:col-span-3 lg:col-span-5">
          <label className="inline-flex items-center gap-2 text-xs text-[#9298A5]">
            <input
              type="checkbox"
              checked={form.allowDemoData}
              onChange={(e) => setForm({ ...form, allowDemoData: e.target.checked })}
              className="accent-[#D4AF37]"
            />
            <span>السماح بالاختبار على بيانات DEMO عند غياب بيانات حية</span>
          </label>

          <button
            type="submit"
            disabled={running}
            className="font-en inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-6 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
          >
            <Play className="h-4 w-4" />
            <span>{running ? 'RUNNING ENGINE...' : 'RUN BACKTEST'}</span>
          </button>
        </div>
      </form>

      {!selected ? (
        <div className="luxury-surface rounded-2xl p-10 text-center text-sm text-[#9298A5]">
          لم يتم تشغيل أي اختبار كمي بعد. اضغط <span className="font-en font-bold text-[#F4D675]">RUN BACKTEST</span> لتشغيل المحرك على البيانات المخزنة.
        </div>
      ) : (
        <>
          {/* 10 Quantitative KPI Cards */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              ['Net Profit', `$${selected.net_profit}`, selected.net_profit >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'],
              ['Profit Factor', String(selected.profit_factor), 'text-[#F4D675]'],
              ['Win Rate', `${selected.win_rate}%`, 'text-[#F5F5F5]'],
              ['Max Drawdown', `${selected.max_drawdown}%`, 'text-[#E34D59]'],
              ['Expectancy', `$${selected.expectancy}`, 'text-[#F5F5F5]'],
              ['Average Win', `$${selected.avg_win}`, 'text-[#20B486]'],
              ['Average Loss', `$${selected.avg_loss}`, 'text-[#E34D59]'],
              ['Total Trades', String(selected.total_trades), 'text-[#F4D675]'],
              ['Avg Holding (min)', String(selected.avg_holding_minutes), 'text-[#F5F5F5]'],
              ['Transaction Costs', `$${selected.transaction_costs}`, 'text-[#F2A93B]'],
            ].map(([k, v, cls]) => (
              <div key={k} className="luxury-surface rounded-xl p-4">
                <div className="font-en text-[11px] text-[#9298A5]">{k}</div>
                <div className={`font-mono-num mt-1 text-base font-bold ${cls}`} dir="ltr">{v}</div>
              </div>
            ))}
          </div>

          {selected.is_demo === 1 && (
            <div className="rounded-xl border border-[#F2A93B]/40 bg-[#F2A93B]/10 px-4 py-2 text-xs text-[#F2A93B]">
              تنبيه عزل بيانات: هذا الاختبار تم على مجموعة بيانات DEMO/EXPERIMENTAL معزولة وليس على تغذية سوق حية.
            </div>
          )}

          {parsedCharts?.simulationProvenance === 'HISTORICAL_SIMULATION_PROXY' && (
            <div className="rounded-xl border border-sky-500/40 bg-sky-500/10 px-4 py-2 text-xs text-sky-300">
              إفصاح منهجي: تم تشغيل {selected.test_type} كمحاكاة تاريخية على شموع مخزنة (HISTORICAL_SIMULATION_PROXY) وليس كجلسة تداول ورقي مستقبلية حية.
            </div>
          )}

          {parsedCharts?.experimentalAnalysis && (
            <div className="luxury-surface rounded-2xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-en text-xs font-bold text-[#F4D675]">
                  EXPERIMENTAL ANALYSIS · {parsedCharts.experimentalAnalysis.kind}
                </div>
                {!parsedCharts.experimentalAnalysis.available && (
                  <span className="font-en text-[11px] text-[#F2A93B]">
                    UNAVAILABLE ({parsedCharts.experimentalAnalysis.reason ?? 'INSUFFICIENT_DATA'})
                  </span>
                )}
              </div>

              {parsedCharts.experimentalAnalysis.kind === 'MONTE_CARLO' && parsedCharts.experimentalAnalysis.available && (
                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
                  <div className="rounded-lg bg-[#08090D] p-3">
                    <div className="font-en text-[10px] text-[#9298A5]">P5 Net PnL</div>
                    <div className="font-mono-num mt-1 font-bold text-[#E34D59]" dir="ltr">${parsedCharts.experimentalAnalysis.netProfitP5}</div>
                  </div>
                  <div className="rounded-lg bg-[#08090D] p-3">
                    <div className="font-en text-[10px] text-[#9298A5]">P50 Median PnL</div>
                    <div className="font-mono-num mt-1 font-bold text-[#F4D675]" dir="ltr">${parsedCharts.experimentalAnalysis.netProfitP50}</div>
                  </div>
                  <div className="rounded-lg bg-[#08090D] p-3">
                    <div className="font-en text-[10px] text-[#9298A5]">P95 Net PnL</div>
                    <div className="font-mono-num mt-1 font-bold text-[#20B486]" dir="ltr">${parsedCharts.experimentalAnalysis.netProfitP95}</div>
                  </div>
                  <div className="rounded-lg bg-[#08090D] p-3">
                    <div className="font-en text-[10px] text-[#9298A5]">P50 / P95 Max DD</div>
                    <div className="font-mono-num mt-1 font-bold text-[#E34D59]" dir="ltr">
                      {parsedCharts.experimentalAnalysis.maxDrawdownP50Pct}% / {parsedCharts.experimentalAnalysis.maxDrawdownP95Pct}%
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#08090D] p-3">
                    <div className="font-en text-[10px] text-[#9298A5]">Loss Prob.</div>
                    <div className="font-mono-num mt-1 font-bold text-[#F2A93B]">{parsedCharts.experimentalAnalysis.probabilityOfLossPct}%</div>
                  </div>
                  <div className="rounded-lg bg-[#08090D] p-3">
                    <div className="font-en text-[10px] text-[#9298A5]">Runs / Seed</div>
                    <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">
                      {parsedCharts.experimentalAnalysis.iterations}x / {parsedCharts.experimentalAnalysis.seed}
                    </div>
                  </div>
                </div>
              )}

              {parsedCharts.experimentalAnalysis.kind === 'PARAMETER_SENSITIVITY' && parsedCharts.experimentalAnalysis.rows && (
                <div className="space-y-2">
                  <div className="font-en text-[11px] text-[#9298A5]">
                    Profitable Variants: <span className="text-[#F4D675]">{parsedCharts.experimentalAnalysis.profitableRatioPct}%</span>
                    {' · '}Range: <span className="font-mono-num text-[#F5F5F5]" dir="ltr">${parsedCharts.experimentalAnalysis.netProfitMin} to ${parsedCharts.experimentalAnalysis.netProfitMax}</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[11px]">
                      <thead className="border-b border-[#292E38] text-[#9298A5]">
                        <tr>
                          <th className="py-1.5">Variant</th>
                          <th className="py-1.5">MA (Fast/Slow)</th>
                          <th className="py-1.5">ATR / RR</th>
                          <th className="py-1.5">Net PnL</th>
                          <th className="py-1.5">PF</th>
                          <th className="py-1.5">Max DD</th>
                          <th className="py-1.5">Trades</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292E38]">
                        {parsedCharts.experimentalAnalysis.rows.map((row) => (
                          <tr key={row.label}>
                            <td className="font-en py-1.5 text-[#F4D675]">{row.label}</td>
                            <td className="font-mono-num py-1.5">{row.fastMa}/{row.slowMa}</td>
                            <td className="font-mono-num py-1.5">{row.atrMultSl}/{row.rrRatio}</td>
                            <td className={`font-mono-num py-1.5 font-bold ${row.netProfit >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">${row.netProfit}</td>
                            <td className="font-mono-num py-1.5">{row.profitFactor}</td>
                            <td className="font-mono-num py-1.5">{row.maxDrawdown}%</td>
                            <td className="font-mono-num py-1.5">{row.totalTrades}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {parsedCharts.experimentalAnalysis.kind === 'MARKET_REGIME' && parsedCharts.experimentalAnalysis.buckets && (
                <div className="space-y-2">
                  <div className="font-en text-[11px] text-[#9298A5]">
                    ATR({parsedCharts.experimentalAnalysis.atrPeriod}) Median Threshold: <span className="font-mono-num text-[#F4D675]">{parsedCharts.experimentalAnalysis.atrMedian}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {parsedCharts.experimentalAnalysis.buckets.map((b) => (
                      <div key={b.regime} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                        <div className="font-en font-bold text-[#F4D675]">{b.regime}</div>
                        <div className="font-mono-num mt-1 text-[11px] text-[#9298A5]">
                          Trades: {b.trades} · Win Rate: {b.winRate}% · PF: {b.profitFactor}
                        </div>
                        <div className={`font-mono-num mt-1 font-bold ${b.netProfit >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">
                          Net: ${b.netProfit} (Avg: ${b.avgPnl})
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {parsedCharts?.walkForwardFolds && parsedCharts.walkForwardFolds.length > 0 && (
            <div className="luxury-surface rounded-2xl p-5 space-y-2">
              <div className="font-en text-xs font-bold text-[#F4D675]">
                WALK-FORWARD FOLDS ({parsedCharts.walkForwardFolds.length})
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                {parsedCharts.walkForwardFolds.map((f) => (
                  <div key={f.foldIndex} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                    <div className="font-en text-[11px] text-[#9298A5]">Fold #{f.foldIndex} (Embargo {f.embargoBars})</div>
                    <div className={`font-mono-num mt-1 font-bold ${f.netProfit >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">
                      ${f.netProfit}
                    </div>
                    <div className="font-mono-num text-[10px] text-[#9298A5]">
                      PF: {f.profitFactor} · DD: {f.maxDrawdown}% · Trades: {f.totalTrades}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Equity Curve & Drawdown Curve */}
          {parsedCharts && parsedCharts.equityCurve.length > 1 && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="luxury-surface rounded-2xl p-5">
                <div className="font-en mb-3 text-xs font-bold text-[#F4D675]">EQUITY CURVE (USD)</div>
                <SvgLineChart
                  values={parsedCharts.equityCurve.map((p) => p.equity)}
                  stroke="#D4AF37"
                  fill="rgba(212, 175, 55, 0.14)"
                />
              </div>
              <div className="luxury-surface rounded-2xl p-5">
                <div className="font-en mb-3 text-xs font-bold text-[#E34D59]">DRAWDOWN CURVE (%)</div>
                <SvgLineChart
                  values={parsedCharts.drawdownCurve.map((p) => p.drawdownPct)}
                  stroke="#E34D59"
                  fill="rgba(227, 77, 89, 0.14)"
                />
              </div>
            </div>
          )}

          {/* Trade Distribution & Win/Loss + Monthly Returns */}
          {parsedCharts && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <div className="luxury-surface rounded-2xl p-5">
                <div className="font-en mb-3 text-xs font-bold text-[#F5F5F5]">WIN / LOSS DISTRIBUTION</div>
                <div className="flex items-center gap-4 text-xs">
                  <div className="flex-1 rounded-lg bg-[#20B486]/15 p-3 text-center">
                    <div className="text-[#20B486]">صفقات رابحة</div>
                    <div className="font-mono-num mt-1 text-xl font-bold text-[#20B486]">{parsedCharts.winLossDistribution.wins}</div>
                  </div>
                  <div className="flex-1 rounded-lg bg-[#E34D59]/15 p-3 text-center">
                    <div className="text-[#E34D59]">صفقات خاسرة</div>
                    <div className="font-mono-num mt-1 text-xl font-bold text-[#E34D59]">{parsedCharts.winLossDistribution.losses}</div>
                  </div>
                </div>
              </div>

              <div className="luxury-surface rounded-2xl p-5">
                <div className="font-en mb-3 text-xs font-bold text-[#F5F5F5]">MONTHLY RETURNS</div>
                <div className="space-y-2 text-xs">
                  {parsedCharts.monthlyReturns.map((m) => (
                    <div key={m.month} className="flex justify-between border-b border-[#292E38] pb-1">
                      <span className="font-mono-num text-[#9298A5]">{m.month}</span>
                      <span className={`font-mono-num font-bold ${m.pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">
                        ${m.pnl}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="luxury-surface rounded-2xl p-5">
                <div className="font-en mb-3 text-xs font-bold text-[#F5F5F5]">TRADE DISTRIBUTION (PNL)</div>
                <div className="flex h-24 items-end gap-1 pt-2">
                  {parsedCharts.tradeDistribution.slice(-24).map((t) => {
                    const maxAbs = Math.max(...parsedCharts.tradeDistribution.map((x) => Math.abs(x.pnl)), 1);
                    const hPct = Math.max(8, Math.round((Math.abs(t.pnl) / maxAbs) * 100));
                    return (
                      <div
                        key={t.no}
                        title={`#${t.no}: $${t.pnl}`}
                        className={`flex-1 rounded-t ${t.pnl >= 0 ? 'bg-[#20B486]' : 'bg-[#E34D59]'}`}
                        style={{ height: `${hPct}%` }}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Version & Backtest Comparison Table */}
          <div className="luxury-surface rounded-2xl p-5">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">سجل ومقارنة الاختبارات والإصدارات</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2">ID</th>
                    <th className="py-2">Strategy / Ver</th>
                    <th className="py-2">Type</th>
                    <th className="py-2">Net Profit</th>
                    <th className="py-2">PF</th>
                    <th className="py-2">Max DD</th>
                    <th className="py-2">Trades</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {backtests.map((b) => (
                    <tr
                      key={b.id}
                      onClick={() => setSelected(b)}
                      className={`cursor-pointer hover:bg-[#151922] ${selected?.id === b.id ? 'bg-[#D4AF37]/10' : ''}`}
                    >
                      <td className="font-mono-num py-2.5 text-[#F4D675]">{b.id}</td>
                      <td className="font-en py-2.5">{b.strategy_id} (v{b.strategy_version})</td>
                      <td className="font-en py-2.5">{b.test_type} {b.is_demo ? '· DEMO' : ''}</td>
                      <td className={`font-mono-num py-2.5 font-bold ${b.net_profit >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">
                        ${b.net_profit}
                      </td>
                      <td className="font-mono-num py-2.5">{b.profit_factor}</td>
                      <td className="font-mono-num py-2.5">{b.max_drawdown}%</td>
                      <td className="font-mono-num py-2.5">{b.total_trades}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {trades.length > 0 && (
              <div className="mt-5 border-t border-[#292E38] pt-4">
                <h3 className="mb-2 text-xs font-bold text-[#9298A5]">تفاصيل الصفقات ({trades.length})</h3>
                <div className="max-h-48 overflow-y-auto">
                  <table className="w-full text-right text-[11px]">
                    <thead className="text-[#9298A5]">
                      <tr>
                        <th className="py-1">#</th>
                        <th className="py-1">Dir</th>
                        <th className="py-1">Entry</th>
                        <th className="py-1">Exit</th>
                        <th className="py-1">Lots</th>
                        <th className="py-1">Net PnL</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {trades.slice(0, 40).map((t) => (
                        <tr key={t.trade_no}>
                          <td className="font-mono-num py-1.5">{t.trade_no}</td>
                          <td className="font-en py-1.5">{t.direction}</td>
                          <td className="font-mono-num py-1.5">${t.entry_price}</td>
                          <td className="font-mono-num py-1.5">${t.exit_price}</td>
                          <td className="font-mono-num py-1.5">{t.lot_size}</td>
                          <td className={`font-mono-num py-1.5 font-bold ${t.net_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">
                            ${t.net_pnl}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

const SvgLineChart: React.FC<{ values: number[]; stroke: string; fill: string }> = ({ values, stroke, fill }) => {
  const w = 520;
  const h = 160;
  const pad = 16;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, 1);

  const pts = values.map((v, i) => {
    const x = pad + (i / Math.max(values.length - 1, 1)) * (w - pad * 2);
    const y = pad + ((max - v) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPts = `${pad},${h - pad} ${pts.join(' ')} ${w - pad},${h - pad}`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-44 w-full rounded-xl bg-[#08090D]">
      <polygon points={areaPts} fill={fill} />
      <polyline points={pts.join(' ')} fill="none" stroke={stroke} strokeWidth="2" />
    </svg>
  );
};
