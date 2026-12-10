/**
 * EMP-012 Pages 15–26: Statistical Validation, Leakage/Multiple-Testing, Cost Erosion,
 * Independent Recalculation, 16 Approval Gates, Reports/Gemini Explainer & RBAC Audit.
 */
import React, { useState } from 'react';
import { Download, Printer, Sparkles } from 'lucide-react';
import { apiRequest } from '../../../../src/lib/api';
import { HistogramSvg } from '../components/QuantCharts';
import { EngineEnvelopeCard, KpiTile } from '../components/PageHeaderAndStates';

export const OutOfSamplePageView: React.FC<{ datasetId?: string; engines: Record<string, any> }> = ({
  datasetId,
  engines,
}) => {
  const [ratio, setRatio] = useState(0.7);
  const [custom, setCustom] = useState<any>(null);
  const env = custom ?? engines.ENGINE_016;
  const m = env?.metrics;

  const rerun = async () => {
    if (!datasetId) return;
    const res = await apiRequest<any>('/api/v1/validation/out-of-sample', {
      method: 'POST',
      body: JSON.stringify({ datasetId, inSampleRatio: Number(ratio) }),
    });
    setCustom(res);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-lg border border-[#292E38] bg-[#11141B] p-3 text-xs">
        <span className="text-[#9298A5]">Chronological In-Sample Split Ratio:</span>
        <input type="number" step="0.05" min="0.4" max="0.9" value={ratio} onChange={(e) => setRatio(Number(e.target.value))} className="w-20 rounded border border-[#292E38] bg-[#08090D] px-2 py-1 font-mono-num" />
        <button type="button" onClick={rerun} className="rounded bg-[#D4AF37] px-3 py-1 font-bold text-[#08090D]">
          Run Chronological Split
        </button>
      </div>
      <EngineEnvelopeCard envelope={env}>
        <div className="grid gap-4 md:grid-cols-2">
          {(['inSample', 'outOfSample'] as const).map((k) => {
            const s = m?.[k];
            return (
              <div key={k} className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs" dir="ltr">
                <div className="mb-2 font-bold text-[#F4D675]">{k === 'inSample' ? 'IN-SAMPLE (Training Window)' : 'OUT-OF-SAMPLE (Strict Future Holdout)'}</div>
                <div>Trades: {s?.tradeCount} | Window: {s?.startIso?.slice(0, 10)} → {s?.endIso?.slice(0, 10)}</div>
                <div className="mt-1">Net PnL: {s?.netTotalPnl} | Expectancy: {s?.netExpectancy}</div>
                <div className="mt-1">WinRate: {s?.winRatePct}% | PF: {s?.profitFactor ?? 'N/A'} | MaxDD: {s?.maxDrawdownPct}%</div>
              </div>
            );
          })}
        </div>
      </EngineEnvelopeCard>
    </div>
  );
};

export const WalkForwardPageView: React.FC<{ datasetId?: string; engines: Record<string, any> }> = ({
  datasetId,
  engines,
}) => {
  const [mode, setMode] = useState<'ROLLING' | 'ANCHORED'>('ROLLING');
  const [folds, setFolds] = useState(5);
  const [custom, setCustom] = useState<any>(null);
  const env = custom ?? engines.ENGINE_017;
  const m = env?.metrics;

  const rerun = async () => {
    if (!datasetId) return;
    const res = await apiRequest<any>('/api/v1/validation/walk-forward', {
      method: 'POST',
      body: JSON.stringify({ datasetId, mode, folds: Number(folds), oosFraction: 0.3 }),
    });
    setCustom(res);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#292E38] bg-[#11141B] p-3 text-xs">
        <select value={mode} onChange={(e) => setMode(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2 py-1">
          <option value="ROLLING">ROLLING</option>
          <option value="ANCHORED">ANCHORED</option>
        </select>
        <input type="number" min="3" max="15" value={folds} onChange={(e) => setFolds(Number(e.target.value))} className="w-20 rounded border border-[#292E38] bg-[#08090D] px-2 py-1 font-mono-num" />
        <button type="button" onClick={rerun} className="rounded bg-[#D4AF37] px-3 py-1 font-bold text-[#08090D]">
          Run Walk-Forward Matrix
        </button>
      </div>
      <EngineEnvelopeCard envelope={env}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Executed Folds" value={`${m.positiveOosFoldsCount} / ${m.executedFolds} Positive`} tone={(m.positiveOosFoldsPct ?? 0) >= 60 ? 'green' : 'red'} />
          <KpiTile label="Positive Fold %" value={`${m.positiveOosFoldsPct ?? 'N/A'}%`} />
          <KpiTile label="Mean OOS Expectancy" value={String(m.meanOosExpectancy ?? 'N/A')} tone="gold" />
          <KpiTile label="WFE Ratio" value={String(m.walkForwardEfficiencyRatio ?? 'N/A')} />
        </div>
        <HistogramSvg
          title="OOS Expectancy per Walk-Forward Fold"
          bars={(m.folds || []).map((f: any) => ({
            label: `Fold ${f.foldNumber}`,
            value: f.oosExpectancy ?? 0,
            highlightNegative: (f.oosExpectancy ?? 0) < 0,
          }))}
        />
      </EngineEnvelopeCard>
    </div>
  );
};

export const ParameterSensitivityPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e18 = engines.ENGINE_018;
  const m = e18?.metrics;
  return (
    <EngineEnvelopeCard envelope={e18}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Best Parameter" value={m.bestPoint?.paramLabel ?? 'N/A'} tone="gold" />
        <KpiTile label="Plateau Stability" value={`${((m.plateauStabilityFraction ?? 0) * 100).toFixed(1)}%`} tone={m.fragilePeakDetected ? 'red' : 'green'} />
        <KpiTile label="Max Cliff Drop %" value={`${m.cliffDropPctMax ?? 'N/A'}%`} />
        <KpiTile label="Fragile Peak Alert" value={m.fragilePeakDetected ? 'FRAGILE' : 'PLATEAU_OK'} tone={m.fragilePeakDetected ? 'red' : 'green'} />
      </div>
      <HistogramSvg
        title="Parameter Neighborhood Expectancy Surface"
        bars={(m.points || []).map((p: any) => ({
          label: p.paramLabel,
          value: p.expectancy,
          highlightNegative: p.expectancy < 0,
        }))}
      />
    </EngineEnvelopeCard>
  );
};

export const OverfittingLeakagePageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e19 = engines.ENGINE_019;
  const e20 = engines.ENGINE_020;
  const e21 = engines.ENGINE_021;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e19}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Overfitting Risk Score" value={`${e19.metrics.overfittingRiskScore}/100`} hint={e19.metrics.riskClassification} tone={e19.metrics.overfittingRiskScore >= 45 ? 'red' : 'green'} />
          <KpiTile label="Trades / Param Ratio" value={String(e19.metrics.tradesPerParameterRatio)} />
          <KpiTile label="Top-3 Profit Concentration" value={`${e19.metrics.top3TradesProfitConcentrationPct ?? 'N/A'}%`} />
          <KpiTile label="Look-Ahead Audit" value={e20.metrics.leakageFreeVerified ? '0 VIOLATIONS' : `${e20.metrics.violationsCount} VIOLATIONS`} tone={e20.metrics.leakageFreeVerified ? 'green' : 'red'} />
        </div>
      </EngineEnvelopeCard>
      <EngineEnvelopeCard envelope={e21}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Trials Tested (M)" value={String(e21.metrics.trialsTestedM)} />
          <KpiTile label="Naive p-value" value={String(e21.metrics.naiveSingleTestPValue ?? 'N/A')} />
          <KpiTile label="Reality Check Bootstrap p" value={String(e21.metrics.realityCheckBootstrapPValue ?? 'N/A')} tone="gold" />
          <KpiTile label="Expected Max False SR" value={String(e21.metrics.expectedMaxFalseSharpePerTrade ?? 'N/A')} />
        </div>
      </EngineEnvelopeCard>
    </div>
  );
};

export const MultipleTestingPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e22 = engines.ENGINE_022;
  const m = e22?.metrics;
  return (
    <EngineEnvelopeCard envelope={e22}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Deflated Sharpe Prob (DSR)" value={String(m.deflatedSharpeProbability ?? 'N/A')} tone={(m.deflatedSharpeProbability ?? 0) >= 0.9 ? 'green' : 'amber'} />
        <KpiTile label="Expected Max SR0" value={String(m.expectedMaxSharpeBenchmark ?? 'N/A')} />
        <KpiTile label="PBO Estimate" value={m.pboEstimate !== null ? `${(m.pboEstimate * 100).toFixed(1)}%` : 'N/A'} />
        <KpiTile label="FDR Gate" value={m.passesFalseDiscoveryControl ? 'PASS' : 'FAIL / WARN'} tone={m.passesFalseDiscoveryControl ? 'green' : 'red'} />
      </div>
      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <table className="w-full text-left font-mono-num text-xs" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-1.5">Hypothesis</th>
              <th>Raw p</th>
              <th>Bonferroni p</th>
              <th>Holm p</th>
              <th>BH FDR q</th>
            </tr>
          </thead>
          <tbody>
            {(m.correctedHypotheses || []).map((h: any) => (
              <tr key={h.hypothesisId} className="border-b border-[#292E38]/40">
                <td className="py-1.5">{h.hypothesisId}</td>
                <td>{h.rawPValue}</td>
                <td>{h.bonferroniP}</td>
                <td>{h.holmP}</td>
                <td className="text-[#F4D675]">{h.bhFdrQ}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </EngineEnvelopeCard>
  );
};

export const ConfidencePowerPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e23 = engines.ENGINE_023;
  const m = e23?.metrics;
  return (
    <EngineEnvelopeCard envelope={e23}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="t-Approx 95% CI" value={`[${m.normalTApproxCi?.lower}, ${m.normalTApproxCi?.upper}]`} />
        <KpiTile label="Bootstrap 95% CI" value={`[${m.bootstrap95Ci?.lower}, ${m.bootstrap95Ci?.upper}]`} tone="gold" />
        <KpiTile label="Statistical Power" value={String(m.statisticalPowerObserved ?? 'N/A')} tone={(m.statisticalPowerObserved ?? 0) >= 0.7 ? 'green' : 'amber'} />
        <KpiTile label="Req Sample N (80% Power)" value={String(m.requiredSampleSizeFor80Power ?? 'N/A')} hint={`MDE: ${m.minimumDetectableEffectAt80Power ?? 'N/A'}`} />
      </div>
    </EngineEnvelopeCard>
  );
};

export const RegimeRiskPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e24 = engines.ENGINE_024;
  const m = e24?.metrics;
  return (
    <EngineEnvelopeCard envelope={e24}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <KpiTile label="Verified Regime Coverage" value={`${m.verifiedRegimeCoveragePct}%`} tone={m.verifiedRegimeCoveragePct === 100 ? 'green' : 'amber'} />
        <KpiTile label="Worst Performing Regime" value={m.worstRegimeLabel ?? 'UNKNOWN'} tone="red" />
        <KpiTile label="Regime Buckets" value={String(m.byRegime?.length ?? 0)} />
      </div>
      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <table className="w-full text-left font-mono-num text-xs" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-1.5">Dimension</th>
              <th>Label</th>
              <th>Trades</th>
              <th>Expectancy</th>
              <th>PF</th>
              <th>MaxDD %</th>
              <th>VaR 95%</th>
            </tr>
          </thead>
          <tbody>
            {[...(m.byRegime || []), ...(m.bySession || []), ...(m.byVolatilityBucket || [])].map((row: any, idx: number) => (
              <tr key={idx} className="border-b border-[#292E38]/40">
                <td className="py-1.5 text-[#9298A5]">{row.dimension}</td>
                <td className="text-[#F4D675]">{row.label}</td>
                <td>{row.tradesCount}</td>
                <td className={row.expectancy >= 0 ? 'text-[#22C55E]' : 'text-[#E34D59]'}>{row.expectancy}</td>
                <td>{row.profitFactor ?? 'N/A'}</td>
                <td>{row.maxDrawdownPct ?? 'N/A'}%</td>
                <td>{row.var95Loss ?? 'N/A'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </EngineEnvelopeCard>
  );
};

export const RobustnessCostPageView: React.FC<{ engines: Record<string, any> }> = ({ engines }) => {
  const e26 = engines.ENGINE_026;
  const e27 = engines.ENGINE_027;
  return (
    <div className="space-y-4">
      <EngineEnvelopeCard envelope={e26}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Robustness Score" value={`${e26.metrics.robustnessScore}/100 (${e26.metrics.robustnessGrade})`} tone={e26.metrics.robustnessScore >= 50 ? 'green' : 'red'} />
          <KpiTile label="Expectancy w/o Top-3" value={String(e26.metrics.expectancyWithoutTopN ?? 'N/A')} />
          <KpiTile label="Outlier Flip Risk" value={e26.metrics.profitLossFlipWhenRemovingTopN ? 'FLIPS NEGATIVE' : 'SURVIVES'} tone={e26.metrics.profitLossFlipWhenRemovingTopN ? 'red' : 'green'} />
          <KpiTile label="Noise Perturbation Survival" value={`${e26.metrics.noisePerturbationPositivePct}%`} />
        </div>
      </EngineEnvelopeCard>
      <EngineEnvelopeCard envelope={e27}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <KpiTile label="Total Explicit Cost" value={String(e27.metrics.totalCombinedCost)} tone="amber" />
          <KpiTile label="Cost Erosion % of Gross" value={`${e27.metrics.costErosionPctOfGrossProfit ?? 'N/A'}%`} />
          <KpiTile label="Breakeven Cost Multiplier" value={`${e27.metrics.breakevenCostMultiplier ?? 'N/A'}x`} tone="gold" />
          <KpiTile
            label="Cost Provenance"
            value={`ACT:${e27.metrics.provenanceBreakdown.actualCount} EST:${e27.metrics.provenanceBreakdown.estimatedCount} MIS:${e27.metrics.provenanceBreakdown.missingCount}`}
          />
        </div>
        <HistogramSvg
          title="Net PnL Across Transaction Cost Multipliers (1x to 3x)"
          bars={(e27.metrics.stressCurve || []).map((s: any) => ({
            label: `${s.multiplier}x`,
            value: s.projectedNetTotalPnl,
            highlightNegative: !s.remainsPositive,
          }))}
        />
      </EngineEnvelopeCard>
    </div>
  );
};

export const IndependentRecalculationPageView: React.FC<{
  datasetId?: string;
  engines: Record<string, any>;
}> = ({ datasetId, engines }) => {
  const [live, setLive] = useState<any>(null);
  const env = live ?? engines.ENGINE_029;
  const m = env?.metrics;

  const verifyNow = async () => {
    if (!datasetId) return;
    const res = await apiRequest<any>('/api/v1/validation/independent-recalculation', {
      method: 'POST',
      body: JSON.stringify({ datasetId }),
    });
    setLive(res);
  };

  return (
    <EngineEnvelopeCard envelope={env}>
      <div className="flex items-center justify-between rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="font-mono-num text-xs">
          Reconciliation Verdict:{' '}
          <strong className={m.reconciliationVerdict === 'PASS' ? 'text-[#22C55E]' : 'text-[#E34D59]'}>
            {m.reconciliationVerdict}
          </strong>{' '}
          (Discrepancies: {m.discrepanciesFoundCount})
        </div>
        <button type="button" onClick={verifyNow} className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
          Re-Run Independent Decimal.js Verification
        </button>
      </div>
      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <table className="w-full text-left font-mono-num text-xs" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-1.5">Metric</th>
              <th>Primary Engine</th>
              <th>Independent Path</th>
              <th>Abs Delta</th>
              <th>Tolerance</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {(m.rows || []).map((r: any) => (
              <tr key={r.metricName} className="border-b border-[#292E38]/40">
                <td className="py-1.5">{r.metricName}</td>
                <td>{r.primaryValue ?? 'NULL'}</td>
                <td>{r.independentValue ?? 'NULL'}</td>
                <td>{r.absoluteDiscrepancy ?? 'N/A'}</td>
                <td>{r.tolerance}</td>
                <td className={r.status === 'PASS' ? 'text-[#22C55E]' : r.status === 'NA' ? 'text-[#9298A5]' : 'text-[#E34D59]'}>{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </EngineEnvelopeCard>
  );
};

export const InstitutionalGatesIntegrationsPageView: React.FC<{
  datasetId?: string;
  gates: any[];
  integrations: any[];
  onRefresh: () => void;
}> = ({ datasetId, gates, integrations, onRefresh }) => {
  const [note, setNote] = useState('Verified MGR-003/CEO-001 quantitative sign-off');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const decideGate = async (gateId: string, decision: 'APPROVED' | 'REJECTED') => {
    if (!datasetId) return;
    setMsg(null);
    setErr(null);
    try {
      await apiRequest('/api/v1/emp012/gates/decide', {
        method: 'POST',
        body: JSON.stringify({ gateId, datasetId, decision, decisionNote: note }),
      });
      setMsg(`${gateId} marked ${decision}.`);
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-[#F4D675]">16 Institutional Approval Gates (Separation of Duties Enforced)</h3>
          <input value={note} onChange={(e) => setNote(e.target.value)} className="w-72 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1 text-xs" />
        </div>
        {msg && <div className="mb-2 rounded bg-[#22C55E]/15 p-2 text-xs text-[#22C55E]">{msg}</div>}
        {err && <div className="mb-2 rounded bg-[#E34D59]/15 p-2 text-xs text-[#E34D59]">{err}</div>}
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono-num text-xs" dir="ltr">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Gate</th>
                <th>Name</th>
                <th>Measured</th>
                <th>Auto</th>
                <th>Authority</th>
                <th>Sign-Off</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {gates.map((g) => (
                <tr key={g.gateId} className="border-b border-[#292E38]/40">
                  <td className="py-1.5 font-bold text-[#F4D675]">{g.gateId}</td>
                  <td>{g.name}</td>
                  <td className="max-w-[220px] truncate">{g.measuredValue}</td>
                  <td className={g.automatedStatus === 'PASS' ? 'text-[#22C55E]' : g.automatedStatus === 'WARN' ? 'text-[#F59E0B]' : 'text-[#E34D59]'}>{g.automatedStatus}</td>
                  <td>{g.approvingAuthority}</td>
                  <td>{g.approvalStatus}</td>
                  <td className="space-x-1 py-1">
                    <button type="button" onClick={() => decideGate(g.gateId, 'APPROVED')} className="rounded bg-[#22C55E]/20 px-2 py-0.5 text-[10px] text-[#22C55E]">
                      Approve
                    </button>
                    <button type="button" onClick={() => decideGate(g.gateId, 'REJECTED')} className="rounded bg-[#E34D59]/20 px-2 py-0.5 text-[10px] text-[#E34D59]">
                      Reject
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
        {integrations.map((u) => (
          <div key={u.unitId} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
            <div className="flex items-center justify-between font-mono-num">
              <span className="font-bold text-[#F4D675]">{u.unitId}</span>
              <span className={u.connectionStatus === 'CONNECTED' ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>{u.connectionStatus}</span>
            </div>
            <div className="mt-1 font-semibold text-[#F5F5F5]">{u.unitName}</div>
            <div className="mt-1 text-[11px] text-[#9298A5]">{u.summary}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const ReportsGeminiPageView: React.FC<{
  dataset: any;
  reports: any[];
  engines: Record<string, any>;
  onRefresh: () => void;
}> = ({ dataset, reports, engines, onRefresh }) => {
  const [reportType, setReportType] = useState('FULL_STATISTICAL_DOSSIER');
  const [topic, setTopic] = useState('Executive Quantitative Risk & Drawdown Brief');
  const [language, setLanguage] = useState<'en' | 'ar'>('en');
  const [explanation, setExplanation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const generateReport = async () => {
    if (!dataset?.datasetId) return;
    setBusy(true);
    try {
      await apiRequest('/api/v1/emp012/reports/generate', {
        method: 'POST',
        body: JSON.stringify({ datasetId: dataset.datasetId, reportType }),
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const runExplain = async () => {
    if (!dataset?.datasetId) return;
    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/emp012/explain', {
        method: 'POST',
        body: JSON.stringify({ datasetId: dataset.datasetId, focusTopic: topic, language }),
      });
      setExplanation(res.explanation);
    } finally {
      setBusy(false);
    }
  };

  const downloadBlob = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    const rows = ['EngineId,Code,Name,Status,SampleSize,ReproducibilityHash'];
    Object.values(engines || {}).forEach((e: any) => {
      rows.push(`${e.engineId},${e.engineCode},"${e.engineName}",${e.status},${e.sampleSize},${e.reproducibilityHash}`);
    });
    downloadBlob(rows.join('\n'), `emp012_dossier_${dataset?.datasetId || 'export'}.csv`, 'text/csv');
  };

  const exportJson = () => {
    downloadBlob(JSON.stringify({ dataset, engines }, null, 2), `emp012_dossier_${dataset?.datasetId || 'export'}.json`, 'application/json');
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs">
              <option value="EXECUTIVE_SUMMARY">EXECUTIVE_SUMMARY</option>
              <option value="FULL_STATISTICAL_DOSSIER">FULL_STATISTICAL_DOSSIER</option>
              <option value="MONTE_CARLO_RUIN">MONTE_CARLO_RUIN</option>
              <option value="INDEPENDENT_RECALCULATION">INDEPENDENT_RECALCULATION</option>
              <option value="GATE_SUBMISSION">GATE_SUBMISSION</option>
            </select>
            <button type="button" disabled={busy || !dataset} onClick={generateReport} className="rounded bg-[#D4AF37] px-3.5 py-1.5 text-xs font-bold text-[#08090D]">
              Generate SHA-256 Dossier
            </button>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1 rounded border border-[#292E38] px-3 py-1.5 text-xs hover:border-[#D4AF37]">
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button type="button" onClick={exportJson} className="inline-flex items-center gap-1 rounded border border-[#292E38] px-3 py-1.5 text-xs hover:border-[#D4AF37]">
              <Download className="h-3.5 w-3.5" /> JSON
            </button>
            <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1 rounded border border-[#292E38] px-3 py-1.5 text-xs hover:border-[#D4AF37]">
              <Printer className="h-3.5 w-3.5" /> Print PDF
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#F4D675]" />
          <h4 className="text-xs font-bold text-[#F4D675]">Verified-Record-Only Gemini Explainer (Zero Math Fabrication)</h4>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <input value={topic} onChange={(e) => setTopic(e.target.value)} className="flex-1 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs" />
          <select value={language} onChange={(e) => setLanguage(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs">
            <option value="en">English</option>
            <option value="ar">العربية</option>
          </select>
          <button type="button" disabled={busy || !dataset} onClick={runExplain} className="rounded bg-[#D4AF37] px-3.5 py-1.5 text-xs font-bold text-[#08090D]">
            Explain Verified Metrics
          </button>
        </div>
        {explanation && <div className="mt-3 whitespace-pre-wrap rounded border border-[#292E38] bg-[#08090D] p-3 text-xs leading-relaxed">{explanation}</div>}
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs" dir="ltr">
        <div className="mb-2 font-bold text-[#F4D675]">Saved Reports ({reports.length})</div>
        {reports.map((r) => (
          <div key={r.reportId} className="flex justify-between border-t border-[#292E38]/40 py-1.5">
            <span>{r.reportId} · {r.reportType}</span>
            <span className="text-[#9298A5]">{r.reportHash.slice(0, 20)}...</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const SettingsPermissionsAuditPageView: React.FC<{
  actorRole: string;
  auditLogs: any[];
  auditChain: any;
  onRefresh: () => void;
}> = ({ actorRole, auditLogs, auditChain, onRefresh }) => {
  const [prohibitionTestResult, setProhibitionTestResult] = useState<string | null>(null);

  const testProhibited = async (endpoint: string) => {
    try {
      await apiRequest(endpoint, { method: 'POST', body: JSON.stringify({ symbol: 'XAUUSD', lots: 0.1 }) });
      setProhibitionTestResult('UNEXPECTED_ALLOW');
    } catch (e) {
      setProhibitionTestResult(`403 BLOCKED AS EXPECTED: ${e instanceof Error ? e.message : String(e)}`);
      onRefresh();
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Mapped RBAC Role" value={actorRole} tone="gold" />
        <KpiTile label="Audit Chain Integrity" value={auditChain?.valid ? 'VALID' : 'BROKEN'} tone={auditChain?.valid ? 'green' : 'red'} />
        <KpiTile label="Immutable Events" value={String(auditChain?.totalEvents ?? 0)} />
        <KpiTile label="Self-Approval Policy" value="STRICTLY_FORBIDDEN" tone="green" />
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h4 className="text-xs font-bold text-[#F4D675]">Governance Boundary Self-Tests (Fail-Closed 403)</h4>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={() => testProhibited('/api/v1/emp012/execute-order')} className="rounded border border-[#E34D59]/50 px-3 py-1.5 text-xs text-[#E34D59]">
            Test Execute-Order Block (403)
          </button>
          <button type="button" onClick={() => testProhibited('/api/v1/emp012/lot-sizing/override')} className="rounded border border-[#E34D59]/50 px-3 py-1.5 text-xs text-[#E34D59]">
            Test Executable Lot-Size Block (403)
          </button>
        </div>
        {prohibitionTestResult && (
          <div className="mt-2 rounded bg-[#08090D] p-2 font-mono-num text-xs text-[#22C55E]">{prohibitionTestResult}</div>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs" dir="ltr">
        <div className="mb-2 font-bold text-[#F4D675]">Append-Only Hash-Chained Audit Log</div>
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-1">#</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Outcome</th>
              <th>Record Hash</th>
            </tr>
          </thead>
          <tbody>
            {auditLogs.slice(0, 30).map((ev) => (
              <tr key={ev.auditId} className="border-b border-[#292E38]/40">
                <td className="py-1">{ev.sequenceNo}</td>
                <td>{ev.actorRole}</td>
                <td>{ev.action}</td>
                <td className={ev.outcome === 'SUCCESS' ? 'text-[#22C55E]' : 'text-[#E34D59]'}>{ev.outcome}</td>
                <td className="text-[#9298A5]">{ev.recordHash.slice(0, 18)}...</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
