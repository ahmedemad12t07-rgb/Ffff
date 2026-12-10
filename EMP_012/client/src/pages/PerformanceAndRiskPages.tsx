/**
 * EMP-012 Pages 5–14: Performance & Tail Risk Analytics
 * Covers ENG-001..015 across 10 specialized quantitative views.
 */
import React, { useState } from 'react';
import { apiRequest } from '../../../../src/lib/api';
import {
  EquityUnderwaterChartSvg,
  HistogramSvg,
  MonteCarloFanChartSvg,
  QqScatterSvg,
} from '../components/QuantCharts';
import { EngineEnvelopeCard, KpiTile } from '../components/PageHeaderAndStates';

export const DescriptiveStatsPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e1 = engines.ENGINE_001;
  const e2 = engines.ENGINE_002;
  const m1 = e1?.metrics;
  const m2 = e2?.metrics;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e1}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Total Trades" value={String(m1.totalTrades)} hint={`W:${m1.wins} L:${m1.losses} BE:${m1.breakevens}`} />
          <KpiTile label="Mean Net PnL" value={String(m1.meanNetPnl ?? 'N/A')} hint={`Median: ${m1.medianNetPnl ?? 'N/A'}`} tone="gold" />
          <KpiTile label="Sample Var / SD (n-1)" value={`${m1.sampleVarianceNetPnl ?? 'N/A'} / ${m1.sampleStdDevNetPnl ?? 'N/A'}`} hint={`Pop Var: ${m1.populationVarianceNetPnl ?? 'N/A'}`} />
          <KpiTile label="Profit Factor (Net/Gross)" value={`${m1.profitFactorNet ?? 'N/A'} / ${m1.profitFactorGross ?? 'N/A'}`} tone="green" />
        </div>
      </EngineEnvelopeCard>

      <EngineEnvelopeCard envelope={e2}>
        <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <h4 className="mb-2 text-xs font-bold text-[#F4D675]">Conditional Outcome Probabilities (Wilson 95% CI)</h4>
          <table className="w-full text-left font-mono-num text-xs" dir="ltr">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Dimension</th>
                <th>Bucket</th>
                <th>Trades</th>
                <th>P(Win)</th>
                <th>Wilson 95% CI</th>
              </tr>
            </thead>
            <tbody>
              {[...(m2?.conditionalBySide || []), ...(m2?.conditionalByTimeframe || []), ...(m2?.conditionalBySession || [])].map(
                (row: any, i: number) => (
                  <tr key={i} className="border-b border-[#292E38]/40">
                    <td className="py-1.5 text-[#9298A5]">{row.groupKey}</td>
                    <td className="text-[#F5F5F5]">{row.bucket}</td>
                    <td>{row.trades}</td>
                    <td className="text-[#F4D675]">{row.winProbability}</td>
                    <td>[{row.wilsonCi95Lower}, {row.wilsonCi95Upper}]</td>
                  </tr>
                )
              )}
            </tbody>
          </table>
        </div>
      </EngineEnvelopeCard>
    </div>
  );
};

export const ExpectancyLabPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e3 = engines.ENGINE_003;
  const m = e3?.metrics;
  return (
    <EngineEnvelopeCard envelope={e3}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Net Expectancy" value={String(m.netExpectancyPerTrade ?? 'N/A')} hint={`Formula Check: ${m.formulaVerificationNetExpectancy ?? 'N/A'}`} tone="gold" />
        <KpiTile label="Gross Expectancy" value={String(m.grossExpectancyPerTrade ?? 'N/A')} hint={`Cost Erosion: ${m.costErosionPerTrade ?? 'N/A'}`} />
        <KpiTile label="Mean R-Multiple" value={String(m.meanRMultiple ?? 'UNKNOWN')} hint={`SQN: ${m.sqnScore ?? 'N/A'}`} tone="green" />
        <KpiTile label="Payoff Ratio / Info Kelly" value={`${m.payoffRatioNet ?? 'N/A'} / ${m.kellyFractionTheoretical ?? 'N/A'}`} hint="Kelly informational only (EMP-011 sets lots)" />
      </div>
      <HistogramSvg
        title="R-Multiple / Trade Return Frequency Histogram"
        bars={(m.rMultipleHistogram || []).map((b: any) => ({
          label: b.binLabel,
          value: b.count,
          highlightNegative: b.binLabel.startsWith('-'),
        }))}
      />
    </EngineEnvelopeCard>
  );
};

export const ReturnDistributionPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e4 = engines.ENGINE_004;
  const e25 = engines.ENGINE_025;
  const m4 = e4?.metrics;
  const m25 = e25?.metrics;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e4}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <KpiTile label="Skewness" value={String(m4.skewness ?? 'N/A')} />
          <KpiTile label="Excess Kurtosis" value={String(m4.excessKurtosis ?? 'N/A')} tone={(m4.excessKurtosis ?? 0) > 1 ? 'amber' : 'neutral'} />
          <KpiTile label="Jarque-Bera (p)" value={`${m4.jarqueBeraStat ?? 'N/A'} (${m4.jarqueBeraPValue ?? 'N/A'})`} />
          <KpiTile label="Tail Ratio P95/|P05|" value={String(m25?.tailRatioP95OverAbsP05 ?? 'N/A')} tone="gold" />
          <KpiTile label="Gaussian Failure" value={m25?.gaussianModelFailureAlert ? 'ALERT: NON-NORMAL' : 'OK / N<8'} tone={m25?.gaussianModelFailureAlert ? 'red' : 'green'} />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <HistogramSvg
            title="Empirical Return Distribution Density"
            bars={(m4.histogramBins || []).map((b: any) => ({
              label: b.range,
              value: b.count,
              highlightNegative: b.end < 0,
            }))}
          />
          <QqScatterSvg points={m25?.qqPoints || []} />
        </div>
      </EngineEnvelopeCard>
    </div>
  );
};

export const VolatilityRatiosPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e5 = engines.ENGINE_005;
  const m = e5?.metrics;
  return (
    <EngineEnvelopeCard envelope={e5}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Sample Volatility" value={String(m.volatilitySample ?? 'N/A')} />
        <KpiTile label="Downside Deviation" value={String(m.downsideDeviation ?? 'N/A')} tone="amber" />
        <KpiTile label="Sharpe (Per-Trade / Ann)" value={`${m.sharpePerTrade ?? 'N/A'} / ${m.annualizedSharpeProxy ?? 'N/A'}`} tone="gold" />
        <KpiTile label="Sortino / Gain-to-Pain" value={`${m.sortinoPerTrade ?? 'N/A'} / ${m.gainToPainRatio ?? 'N/A'}`} tone="green" />
      </div>
      <HistogramSvg
        title="Rolling Window Volatility Trajectory"
        bars={(m.rollingVolatility20 || []).map((r: any) => ({
          label: `#${r.index}`,
          value: r.volatility,
        }))}
      />
    </EngineEnvelopeCard>
  );
};

export const DrawdownUnderwaterPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e6 = engines.ENGINE_006;
  const m = e6?.metrics;
  return (
    <EngineEnvelopeCard envelope={e6}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <KpiTile label="Max Drawdown %" value={`${m.maxDrawdownPct ?? 'N/A'}%`} tone="red" />
        <KpiTile label="Max Drawdown Abs" value={String(m.maxDrawdownAbs ?? 'N/A')} />
        <KpiTile label="Ulcer / Pain Index" value={`${m.ulcerIndexPct ?? 'N/A'} / ${m.painIndexPct ?? 'N/A'}`} />
        <KpiTile label="Calmar / Recovery Factor" value={`${m.calmarRatio ?? 'N/A'} / ${m.recoveryFactor ?? 'N/A'}`} tone="gold" />
        <KpiTile label="Longest Underwater" value={`${m.longestUnderwaterPoints} trades`} />
      </div>
      <EquityUnderwaterChartSvg points={m.underwaterCurve || []} />
      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h4 className="mb-2 text-xs font-bold text-[#F4D675]">Drawdown Episodes</h4>
        <table className="w-full text-left font-mono-num text-xs" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-1.5">#</th>
              <th>Peak → Trough</th>
              <th>DD Abs</th>
              <th>DD %</th>
              <th>Duration</th>
              <th>Recovered</th>
            </tr>
          </thead>
          <tbody>
            {(m.episodes || []).slice(0, 15).map((ep: any) => (
              <tr key={ep.episodeIndex} className="border-b border-[#292E38]/40">
                <td className="py-1.5">{ep.episodeIndex}</td>
                <td>{ep.peakEquity} → {ep.troughEquity}</td>
                <td className="text-[#E34D59]">{ep.drawdownAbs}</td>
                <td className="text-[#E34D59]">{ep.drawdownPct.toFixed(2)}%</td>
                <td>{ep.durationPoints} trades</td>
                <td className={ep.recovered ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>{ep.recovered ? `Yes (${ep.timeToRecoverPoints})` : 'In Drawdown'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </EngineEnvelopeCard>
  );
};

export const StreakProbabilityPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e7 = engines.ENGINE_007;
  const e8 = engines.ENGINE_008;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e7}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Observed Max Loss Streak" value={String(e7.metrics.observedMaxLosingStreak)} tone="red" />
          <KpiTile label="Observed Max Win Streak" value={String(e8.metrics.observedMaxWinningStreak)} tone="green" />
          <KpiTile label="P(Loss | Loss)" value={String(e7.metrics.conditionalLossAfterLossProb ?? 'N/A')} />
          <KpiTile label="Dependence Delta" value={String(e7.metrics.dependenceDelta ?? 'N/A')} tone="amber" />
        </div>
        <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <table className="w-full text-left font-mono-num text-xs" dir="ltr">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Streak Length k</th>
                <th>Exact IID P(LossRun ≥ k)</th>
                <th>Markov Dependence P(LossRun ≥ k)</th>
                <th>Expected Count</th>
                <th>Exact IID P(WinRun ≥ k)</th>
              </tr>
            </thead>
            <tbody>
              {(e7.metrics.streakProbabilities || []).map((row: any, idx: number) => (
                <tr key={row.streakLength} className="border-b border-[#292E38]/40">
                  <td className="py-1.5 font-bold text-[#F4D675]">{row.streakLength}</td>
                  <td>{(row.exactIidProbabilityHorizon * 100).toFixed(2)}%</td>
                  <td className="text-[#F59E0B]">
                    {row.markovDependenceProbabilityHorizon !== null ? `${(row.markovDependenceProbabilityHorizon * 100).toFixed(2)}%` : 'N/A'}
                  </td>
                  <td>{row.expectedOccurrencesInHorizon}</td>
                  <td className="text-[#22C55E]">
                    {((e8.metrics.streakProbabilities?.[idx]?.exactIidProbabilityHorizon ?? 0) * 100).toFixed(2)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EngineEnvelopeCard>
    </div>
  );
};

export const MonteCarloLabPageView: React.FC<{
  datasetId?: string;
  defaultEngine: any;
  jobs: any[];
  onRefresh: () => void;
}> = ({ datasetId, defaultEngine, jobs, onRefresh }) => {
  const [mode, setMode] = useState('CIRCULAR_BLOCK_BOOTSTRAP');
  const [iterations, setIterations] = useState(2000);
  const [horizonTrades, setHorizonTrades] = useState(250);
  const [seed, setSeed] = useState(42012);
  const [runAsync, setRunAsync] = useState(false);
  const [liveEnvelope, setLiveEnvelope] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const active = liveEnvelope ?? defaultEngine;
  const m = active?.metrics;

  const runSimulation = async () => {
    if (!datasetId) return;
    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/simulations/monte-carlo', {
        method: 'POST',
        body: JSON.stringify({
          datasetId,
          mode,
          iterations: Number(iterations),
          horizonTrades: Number(horizonTrades),
          seed: Number(seed),
          runAsync,
        }),
      });
      if (!res.async) {
        setLiveEnvelope(res);
      }
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[10px] text-[#9298A5]">Resampling / Parametric Mode</label>
            <select value={mode} onChange={(e) => setMode(e.target.value)} className="mt-1 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs">
              <option value="IID_BOOTSTRAP">IID Bootstrap</option>
              <option value="CIRCULAR_BLOCK_BOOTSTRAP">Circular Block Bootstrap</option>
              <option value="STATIONARY_BLOCK_BOOTSTRAP">Stationary Block Bootstrap</option>
              <option value="PARAMETRIC_NORMAL">Parametric Normal</option>
              <option value="PARAMETRIC_STUDENT_T">Parametric Student-t</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] text-[#9298A5]">Iterations</label>
            <input type="number" value={iterations} onChange={(e) => setIterations(Number(e.target.value))} className="mt-1 w-24 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs" />
          </div>
          <div>
            <label className="block text-[10px] text-[#9298A5]">Horizon Trades</label>
            <input type="number" value={horizonTrades} onChange={(e) => setHorizonTrades(Number(e.target.value))} className="mt-1 w-24 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs" />
          </div>
          <div>
            <label className="block text-[10px] text-[#9298A5]">Deterministic Seed</label>
            <input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value))} className="mt-1 w-28 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs" />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-[#9298A5]">
            <input type="checkbox" checked={runAsync} onChange={(e) => setRunAsync(e.target.checked)} /> Async Job Queue
          </label>
          <button
            type="button"
            disabled={busy || !datasetId}
            onClick={runSimulation}
            className="rounded-lg bg-[#D4AF37] px-4 py-1.5 text-xs font-bold text-[#08090D] disabled:opacity-40"
          >
            {busy ? 'Simulating...' : 'Run Monte Carlo'}
          </button>
        </div>
      </div>

      <EngineEnvelopeCard envelope={active}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <KpiTile label="Median Terminal Eq" value={String(m.terminalEquityDistribution?.median ?? 'N/A')} tone="gold" />
          <KpiTile label="P05 / P95 Terminal Eq" value={`${m.terminalEquityDistribution?.p05} / ${m.terminalEquityDistribution?.p95}`} />
          <KpiTile label="P(Profit > InitCap)" value={`${m.terminalEquityDistribution?.probProfitPct}%`} tone="green" />
          <KpiTile label="MC P95 Max Drawdown" value={`${m.maxDrawdownDistributionPct?.p95}%`} tone="red" />
          <KpiTile label="Convergence MCSE" value={String(m.terminalEquityDistribution?.mcseTerminalMean ?? 'N/A')} />
        </div>
        <MonteCarloFanChartSvg fan={m.equityFanChart || []} />
      </EngineEnvelopeCard>

      {jobs.length > 0 && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3 font-mono-num text-xs" dir="ltr">
          <div className="mb-1 font-bold text-[#F4D675]">Recent Async Simulation Jobs</div>
          {jobs.slice(0, 5).map((j: any) => (
            <div key={j.jobId} className="flex items-center justify-between border-t border-[#292E38]/50 py-1">
              <span>{j.jobId} · {j.jobType} · Seed={j.seed}</span>
              <span className={j.status === 'COMPLETED' ? 'text-[#22C55E]' : j.status === 'FAILED' ? 'text-[#E34D59]' : 'text-[#F4D675]'}>{j.status} ({j.progressPct}%)</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const RiskOfRuinStudioPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e10 = engines.ENGINE_010;
  const m = e10?.metrics;
  return (
    <EngineEnvelopeCard envelope={e10}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Ruin at 30% Loss" value={`${(m.ruinAt30Pct * 100).toFixed(2)}%`} tone={m.ruinAt30Pct <= 0.1 ? 'gold' : 'red'} />
        <KpiTile label="Ruin at 50% Loss" value={`${(m.ruinAt50Pct * 100).toFixed(2)}%`} tone={m.ruinAt50Pct <= 0.05 ? 'green' : 'red'} />
        <KpiTile label="Ruin at 100% (Bust)" value={`${(m.ruinAt100Pct * 100).toFixed(2)}%`} />
        <KpiTile label="Analytical Ruin Bound" value={String(m.analyticalGamblerRuinBound100Pct ?? 'N/A')} />
      </div>
      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <table className="w-full text-left font-mono-num text-xs" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-1.5">Ruin Loss Threshold</th>
              <th>Baseline Probability</th>
              <th>Baseline MCSE</th>
              <th>Cost-Stressed Probability</th>
            </tr>
          </thead>
          <tbody>
            {(m.baselineRuinCurve || []).map((row: any, idx: number) => (
              <tr key={row.thresholdLossPct} className="border-b border-[#292E38]/40">
                <td className="py-1.5 font-bold text-[#F4D675]">-{row.thresholdLossPct}% Capital</td>
                <td>{(row.probability * 100).toFixed(2)}%</td>
                <td>±{(row.mcse * 100).toFixed(2)}%</td>
                <td className="text-[#E34D59]">{((m.stressedCostRuinCurve?.[idx]?.probability ?? 0) * 100).toFixed(2)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </EngineEnvelopeCard>
  );
};

export const VarCvarTailPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e11 = engines.ENGINE_011;
  const e12 = engines.ENGINE_012;
  const e13 = engines.ENGINE_013;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e12}>
        <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <h4 className="mb-2 text-xs font-bold text-[#F4D675]">VaR vs Expected Shortfall (CVaR) Multi-Method Table</h4>
          <table className="w-full text-left font-mono-num text-xs" dir="ltr">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Confidence</th>
                <th>Hist VaR</th>
                <th>Cornish-Fisher VaR</th>
                <th>Discrete CVaR (ES)</th>
                <th>Parametric Normal CVaR</th>
                <th>CVaR/VaR Ratio</th>
              </tr>
            </thead>
            <tbody>
              {(e12.metrics.levels || []).map((cRow: any, idx: number) => {
                const vRow = e11.metrics.levels?.[idx];
                return (
                  <tr key={cRow.confidenceLevel} className="border-b border-[#292E38]/40">
                    <td className="py-1.5 font-bold text-[#F4D675]">{(cRow.confidenceLevel * 100).toFixed(1)}%</td>
                    <td>{cRow.historicalVarLoss}</td>
                    <td>{vRow?.cornishFisherVarLoss ?? 'N/A'}</td>
                    <td className="font-bold text-[#E34D59]">{cRow.historicalCvarLoss}</td>
                    <td>{cRow.parametricNormalCvarLoss ?? 'N/A'}</td>
                    <td>{cRow.cvarToVarRatio ?? 'N/A'}x</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </EngineEnvelopeCard>

      <EngineEnvelopeCard envelope={e13}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Worst Single Loss" value={String(e13.metrics.worstSingleLoss ?? 'N/A')} tone="red" />
          <KpiTile label="Worst Loss (Sigmas)" value={`${e13.metrics.worstSingleLossInSigmas ?? 'N/A'} σ`} />
          <KpiTile label="Hill Tail Index α" value={String(e13.metrics.hillTailIndexAlpha ?? 'UNKNOWN')} />
          <KpiTile label="Tail Class" value={e13.metrics.tailHeavinessClassification} tone="amber" />
        </div>
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs" dir="ltr">
          <div className="mb-2 font-bold text-[#F4D675]">Extreme Stress Shock Scenarios</div>
          {(e13.metrics.stressScenarios || []).map((sc: any) => (
            <div key={sc.scenarioId} className="flex flex-wrap justify-between border-t border-[#292E38]/50 py-2">
              <div>
                <div className="text-[#F5F5F5]">{sc.label}</div>
                <div className="text-[10px] text-[#9298A5]">{sc.shockDescription}</div>
              </div>
              <div className="text-right">
                <div className={sc.projectedTotalPnl >= 0 ? 'text-[#22C55E]' : 'text-[#E34D59]'}>Proj PnL: {sc.projectedTotalPnl}</div>
                <div className="text-[10px] text-[#9298A5]">Capital Loss: {sc.projectedCapitalLossPct}%</div>
              </div>
            </div>
          ))}
        </div>
      </EngineEnvelopeCard>
    </div>
  );
};

export const CorrelationDependencePageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e14 = engines.ENGINE_014;
  const e15 = engines.ENGINE_015;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e14}>
        <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <table className="w-full text-left font-mono-num text-xs" dir="ltr">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Pair</th>
                <th>Pearson r</th>
                <th>Spearman ρ</th>
                <th>Kendall τ</th>
              </tr>
            </thead>
            <tbody>
              {(e14.metrics.pairs || []).map((p: any) => (
                <tr key={p.pairLabel} className="border-b border-[#292E38]/40">
                  <td className="py-1.5 text-[#F5F5F5]">{p.pairLabel}</td>
                  <td className="text-[#F4D675]">{p.pearsonR ?? 'N/A'}</td>
                  <td>{p.spearmanRho ?? 'N/A'}</td>
                  <td>{p.kendallTau ?? 'N/A'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EngineEnvelopeCard>
      <EngineEnvelopeCard envelope={e15}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Ljung-Box Q (p)" value={`${e15.metrics.ljungBoxQ ?? 'N/A'} (${e15.metrics.ljungBoxPValue ?? 'N/A'})`} />
          <KpiTile label="Runs Test Z (p)" value={`${e15.metrics.runsTestZScore ?? 'N/A'} (${e15.metrics.runsTestPValue ?? 'N/A'})`} />
          <KpiTile label="Loss Cluster Ratio" value={String(e15.metrics.lossClusterRatio ?? 'N/A')} tone="amber" />
          <KpiTile label="Lower Tail Persistence" value={String(e15.metrics.empiricalLowerTailDependence20Pct ?? 'N/A')} />
        </div>
        <HistogramSvg
          title="Autocorrelation Function (Lag 1–5)"
          bars={(e15.metrics.acfLags || []).map((a: any) => ({
            label: `Lag ${a.lag}`,
            value: a.acf ?? 0,
            highlightNegative: (a.acf ?? 0) < 0,
          }))}
        />
      </EngineEnvelopeCard>
    </div>
  );
};
