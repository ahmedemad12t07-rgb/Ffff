import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  Cpu,
  Database,
  FileSpreadsheet,
  FlaskConical,
  GitBranch,
  Layers,
  Lock,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { apiRequest, getSessionToken } from '../../src/lib/api';
import { useAutonomousSync } from '../../src/lib/useAutonomousSync';
import { Emp005ViewsExtended } from './Emp005ViewsExtended';

const EMP005_VIEWS = [
  { id: 'dashboard', label: '1. Dashboard (25 Engines)', icon: Cpu },
  { id: 'workspace', label: '2. Research Workspace', icon: FlaskConical },
  { id: 'hypotheses', label: '3. Hypotheses', icon: BookOpen },
  { id: 'builder', label: '4. Strategy Builder', icon: Sliders },
  { id: 'registry', label: '5. Registry & Versions', icon: GitBranch },
  { id: 'datasets', label: '6. Datasets', icon: Database },
  { id: 'quality', label: '7. Data Quality', icon: ShieldCheck },
  { id: 'backtesting', label: '8. Backtesting', icon: Play },
  { id: 'execution', label: '9. Execution Viewer', icon: Activity },
  { id: 'statistics', label: '10. Statistics', icon: BarChart3 },
  { id: 'oos', label: '11. OOS & Split Lock', icon: Lock },
  { id: 'walk_forward', label: '12. Walk-Forward', icon: Activity },
  { id: 'optimization', label: '13. Optimization', icon: Sliders },
  { id: 'overfitting', label: '14. Overfitting (DSR/PBO)', icon: ShieldAlert },
  { id: 'robustness_mc', label: '15. Robustness & MC', icon: BarChart3 },
  { id: 'costs', label: '16. Transaction Costs', icon: FileSpreadsheet },
  { id: 'portfolio', label: '17. Portfolio Research', icon: Layers },
  { id: 'failures', label: '18. Failure Intelligence', icon: ShieldAlert },
  { id: 'monitoring', label: '19. Monitoring & Drift', icon: Activity },
  { id: 'review', label: '20. Independent Review', icon: ShieldCheck },
  { id: 'reports', label: '21. Reports (16)', icon: FileSpreadsheet },
  { id: 'audit', label: '22. Audit & Tests (48)', icon: ClipboardCheck },
  { id: 'config', label: '23. System Config', icon: Sliders },
] as const;

export const Emp005Workbench: React.FC = () => {
  const [state, setState] = useState<any>(null);
  const [activeView, setActiveView] = useState<string>('dashboard');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedStratId, setSelectedStratId] = useState('EMP5-STRAT-001');
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [selectedSpecId, setSelectedSpecId] = useState('SPEC-XAUUSD-V1');
  const [selectedBacktestId, setSelectedBacktestId] = useState('');

  // Forms
  const [hypTitle, setHypTitle] = useState('');
  const [hypProblem, setHypProblem] = useState('');
  const [hypMath, setHypMath] = useState('');
  const [csvText, setCsvText] = useState('');
  const [btCostModel, setBtCostModel] = useState('REALISTIC_BROKER_SPEC_MODEL');
  const [btSplitType, setBtSplitType] = useState('FULL_RESEARCH');
  const [btSeed, setBtSeed] = useState(42);
  const [btDetails, setBtDetails] = useState<any>(null);

  const [newStratCode, setNewStratCode] = useState('QSTR-003');
  const [newStratName, setNewStratName] = useState('');
  const [newStratFast, setNewStratFast] = useState(10);
  const [newStratSlow, setNewStratSlow] = useState(25);
  const [newStratSlMult, setNewStratSlMult] = useState(1.5);
  const [newStratTpMult, setNewStratTpMult] = useState(2.2);

  // Extended view state
  const [wfMode, setWfMode] = useState<'ROLLING' | 'EXPANDING'>('ROLLING');
  const [optMethod, setOptMethod] = useState<'GRID' | 'RANDOM' | 'BAYESIAN_SURROGATE'>('GRID');
  const [mcMode, setMcMode] = useState<'TRADE_RESAMPLE' | 'BLOCK_BOOTSTRAP' | 'RETURN_COST_PERTURB'>('BLOCK_BOOTSTRAP');
  const [mcSeed, setMcSeed] = useState(42);
  const [stressResult, setStressResult] = useState<any>(null);
  const [portfolioResult, setPortfolioResult] = useState<any>(null);
  const [replayResult, setReplayResult] = useState<any>(null);
  const [monitoringResult, setMonitoringResult] = useState<any>(null);
  const [reportType, setReportType] = useState('QUANTITATIVE RESEARCH REPORT');
  const [handoffTarget, setHandoffTarget] = useState('MGR-002');
  const [regimeAdx, setRegimeAdx] = useState(22);

  const loadState = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    try {
      const res = await apiRequest<any>('/api/emp005/state');
      setState(res);
      if (!selectedDatasetId && res.datasets?.length > 0) {
        setSelectedDatasetId(res.datasets[0].dataset_id);
      }
      if (!selectedBacktestId && res.backtests?.length > 0) {
        setSelectedBacktestId(res.backtests[0].backtest_id);
      }
      if (res.infrastructure?.regimeConfig?.adxTrendThreshold) {
        setRegimeAdx(res.infrastructure.regimeConfig.adxTrendThreshold);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load EMP-005 state.');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [selectedDatasetId, selectedBacktestId]);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useAutonomousSync(() => loadState(true));

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await fn();
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadBacktestDetails = async (btId: string) => {
    setSelectedBacktestId(btId);
    try {
      const res = await apiRequest<any>(`/api/emp005/backtests/${btId}/details`);
      setBtDetails(res);
      setActiveView('execution');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load execution trace');
    }
  };

  const handleExportCsv = async (reportId: string) => {
    try {
      const token = getSessionToken();
      const res = await fetch(`/api/emp005/reports/${reportId}/export.csv`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Export failed');
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  };

  return (
    <div className="space-y-6">
      {/* Identity & Mandate Header */}
      <header className="luxury-surface rounded-2xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#9298A5]">
              <Cpu className="h-4 w-4 text-[#D4AF37]" />
              <span className="font-en font-bold text-[#F4D675]">EMP-005 — TITAN QUANT SUPREME</span>
              <span>·</span>
              <span className="font-en">XAUUSD ONLY (M15 / H1 / H4)</span>
              <span>·</span>
              <span>Supervisor: MGR-002 / CEO-001</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">مهندس الاستراتيجيات الكمي — EMP-005 TITAN QUANT SUPREME</h1>
            <p className="mt-1 max-w-4xl text-xs text-[#9298A5]">
              منظومة البحث الكمي، المحاكاة المدفوعة بالأحداث، التحقق الإحصائي، كشف الإفراط في الملاءمة (DSR/PBO)، اختبارات Walk-Forward و Monte Carlo.{' '}
              <strong className="text-[#E34D59]">صلاحية التداول الحقيقي: صفر (محظور بالكامل).</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  const res = await apiRequest<{ datasetId: string }>('/api/emp005/datasets/generate-synthetic', {
                    method: 'POST',
                    body: JSON.stringify({ timeframe: 'M15', count: 260, seed: 42 }),
                  });
                  setSelectedDatasetId(res.datasetId);
                  setMsg(`تم توليد عينة SYNTHETIC_TEST_DATA (${res.datasetId}) لبدء المحاكاة البحثية.`);
                })
              }
              className="rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-semibold text-[#F4D675]"
            >
              توليد بيانات بحثية (Synthetic)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  const res = await apiRequest<{ passedCount: number; total: number }>('/api/emp005/tests/run', { method: 'POST' });
                  setMsg(`اكتمل تشغيل حزمة اختبارات EMP-005: ${res.passedCount} / ${res.total} PASS.`);
                  setActiveView('audit');
                })
              }
              className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
            >
              تشغيل الاختبارات الـ 48
            </button>
          </div>
        </div>

        {/* Context Bar */}
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[#292E38] pt-4 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-[#9298A5]">Strategy:</span>
            <select value={selectedStratId} onChange={(e) => setSelectedStratId(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
              {(state?.strategies || []).map((s: any) => (
                <option key={s.strategy_id} value={s.strategy_id}>{s.code} · {s.name}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[#9298A5]">Dataset:</span>
            <select value={selectedDatasetId} onChange={(e) => setSelectedDatasetId(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
              <option value="">-- اختر Dataset --</option>
              {(state?.datasets || []).map((d: any) => (
                <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id} ({d.origin_tag} · {d.candle_count})</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[#9298A5]">XAUUSD Spec:</span>
            <select value={selectedSpecId} onChange={(e) => setSelectedSpecId(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
              {(state?.instrumentSpecs || []).map((sp: any) => (
                <option key={sp.spec_id} value={sp.spec_id}>{sp.spec_id} {sp.is_complete ? '' : '(INCOMPLETE)'}</option>
              ))}
            </select>
          </div>
        </div>
      </header>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-3 text-xs text-[#F4D675]">{msg}</div>}

      {/* 23 Screen Navigation Grid */}
      <nav className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#292E38] bg-[#11141B] p-2 sm:grid-cols-4 lg:grid-cols-6">
        {EMP005_VIEWS.map((v) => {
          const Icon = v.icon;
          const active = activeView === v.id;
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => setActiveView(v.id)}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[11px] font-semibold transition-colors ${
                active ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-en">{v.label}</span>
            </button>
          );
        })}
      </nav>

      {loading && !state ? (
        <div className="h-64 animate-pulse rounded-2xl bg-[#11141B]" />
      ) : (
        state && (
          <>
            {/* 1. DASHBOARD */}
            {activeView === 'dashboard' && (
              <div className="space-y-6">
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
                  {[
                    ['Official Engines', `${state.counts.enginesTotal} (ENG-01..25)`],
                    ['Hypotheses', state.counts.hypothesesCount],
                    ['Strategies', state.counts.strategiesCount],
                    ['Datasets', state.counts.datasetsCount],
                    ['Backtests', state.counts.backtestsCount],
                    ['Tests Passed', `${state.counts.testsPassed}/${state.counts.testsTotal}`],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="luxury-surface rounded-xl p-4">
                      <div className="text-[11px] text-[#9298A5]">{k}</div>
                      <div className="font-mono-num mt-1 text-lg font-bold text-[#F4D675]">{v}</div>
                    </div>
                  ))}
                </div>

                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">25 Official Quantitative Engines Registry (ENG-01 .. ENG-25)</h2>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                    {(state.engines || []).map((eng: any) => (
                      <div key={eng.engine_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-en font-bold text-[#F4D675]">{eng.engine_id} · {eng.code}</span>
                          <span className={`font-en font-bold ${eng.status === 'TESTED' ? 'text-[#20B486]' : eng.status === 'DEGRADED' || eng.status === 'FAILED' ? 'text-[#E34D59]' : 'text-[#F2A93B]'}`}>
                            {eng.status}
                          </span>
                        </div>
                        <div className="mt-1 font-semibold text-[#F5F5F5]">{eng.name_ar}</div>
                        <div className="mt-1 text-[11px] text-[#9298A5]">{eng.last_evidence}</div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {/* 2. RESEARCH WORKSPACE */}
            {activeView === 'workspace' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4">
                <h2 className="text-base font-bold text-[#F5F5F5]">2. Quantitative Research Workspace</h2>
                {(state.projects || []).map((pr: any) => (
                  <div key={pr.project_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                    <div className="font-en font-bold text-[#F4D675]">{pr.project_id} · {pr.title}</div>
                    <div className="mt-1 text-[#9298A5]">{pr.objective}</div>
                    <div className="mt-2 font-en text-[11px] text-[#20B486]">Instrument: {pr.instrument} · TF: {pr.primary_timeframe} · Status: {pr.status}</div>
                  </div>
                ))}
              </section>
            )}

            {/* 3. HYPOTHESES */}
            {activeView === 'hypotheses' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4">
                <h2 className="text-base font-bold text-[#F5F5F5]">3. Quantitative Hypotheses (Negative Results Permanently Kept)</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                  <input value={hypTitle} onChange={(e) => setHypTitle(e.target.value)} placeholder="عنوان الفرضية" className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
                  <input value={hypProblem} onChange={(e) => setHypProblem(e.target.value)} placeholder="المشكلة السوقية المستهدفة" className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
                  <div className="flex gap-2">
                    <input value={hypMath} onChange={(e) => setHypMath(e.target.value)} placeholder="التبرير الرياضي" className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(async () => {
                          await apiRequest('/api/emp005/hypotheses', {
                            method: 'POST',
                            body: JSON.stringify({
                              title: hypTitle,
                              problemStatement: hypProblem,
                              mathematicalRationale: hypMath,
                              regimeAssumption: 'TRENDING_UP',
                              expectedFailureModes: ['COST_ERODED', 'OVERFIT'],
                            }),
                          });
                          setHypTitle('');
                          setHypProblem('');
                          setHypMath('');
                          setMsg('تم توثيق الفرضية الكمية بنجاح.');
                        })
                      }
                      className="rounded-lg bg-[#D4AF37] px-3 py-2 font-bold text-[#08090D]"
                    >
                      حفظ
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  {(state.hypotheses || []).map((h: any) => (
                    <div key={h.hypothesis_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-en font-bold text-[#F4D675]">{h.hypothesis_id} · {h.title}</span>
                        <span className={`font-en font-bold ${h.status === 'TESTED_REJECTED' ? 'text-[#E34D59]' : 'text-[#20B486]'}`}>{h.status}</span>
                      </div>
                      <div className="mt-1 text-[#9298A5]">{h.mathematical_rationale}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 4. STRATEGY BUILDER */}
            {activeView === 'builder' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
                <h2 className="text-base font-bold text-[#F5F5F5]">4. Explicit Mathematical Strategy Specification Builder</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <input value={newStratCode} onChange={(e) => setNewStratCode(e.target.value)} placeholder="Code (e.g. QSTR-003)" className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
                  <input value={newStratName} onChange={(e) => setNewStratName(e.target.value)} placeholder="Strategy Name" className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
                  <div className="flex items-center gap-2">
                    <label>Fast:</label>
                    <input type="number" value={newStratFast} onChange={(e) => setNewStratFast(Number(e.target.value))} className="w-16 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2" />
                    <label>Slow:</label>
                    <input type="number" value={newStratSlow} onChange={(e) => setNewStratSlow(Number(e.target.value))} className="w-16 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2" />
                  </div>
                  <div className="flex items-center gap-2">
                    <label>SL ATR Mult:</label>
                    <input type="number" step="0.1" value={newStratSlMult} onChange={(e) => setNewStratSlMult(Number(e.target.value))} className="w-20 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2" />
                    <label>TP ATR Mult:</label>
                    <input type="number" step="0.1" value={newStratTpMult} onChange={(e) => setNewStratTpMult(Number(e.target.value))} className="w-20 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2" />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        const out = await apiRequest<{ strategyId: string }>('/api/emp005/strategies', {
                          method: 'POST',
                          body: JSON.stringify({
                            code: newStratCode,
                            name: newStratName || `Custom Trend Spec ${newStratCode}`,
                            category: 'TREND_FOLLOWING',
                            hypothesis: 'Explicit causal crossover validated under broker specs.',
                            assumptions: ['Next bar open fill'],
                            requiredFeatures: ['ema_fast', 'ema_slow', 'atr_14'],
                            timeframe: 'M15',
                            supportingTimeframes: ['H1', 'H4'],
                            entryRules: `EMA(${newStratFast}) crosses EMA(${newStratSlow})`,
                            exitRules: 'Reverse crossover or SL/TP',
                            stopLossRules: `${newStratSlMult} * ATR(14)`,
                            takeProfitRules: `${newStratTpMult} * ATR(14)`,
                            invalidationRules: 'Spread > 0.8 or EVENT_DISTORTED regime',
                            noTradeConditions: ['Spread > 0.8'],
                            riskConstraints: { maxStopAtrMult: 3, maxSpreadPoints: 0.8, fixedResearchLot: 0.1, maxConcurrentPositions: 1 },
                            parameters: { fastPeriod: newStratFast, slowPeriod: newStratSlow, atrPeriod: 14, stopAtrMult: newStratSlMult, tpAtrMult: newStratTpMult, adxMin: 15, regimeFilter: 'ANY', useMtfH1Confirmation: true },
                            costAssumptions: { defaultCostModel: 'REALISTIC_BROKER_SPEC_MODEL', baseSpreadPoints: 0.25, slippagePoints: 0.05 },
                            limitations: ['Requires OOS & MC verification'],
                          }),
                        });
                        setSelectedStratId(out.strategyId);
                        setMsg(`تم تسجيل الاستراتيجية ${out.strategyId} بمواصفات رياضية كاملة.`);
                      })
                    }
                    className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
                  >
                    تسجيل الاستراتيجية في السجل
                  </button>
                </div>
              </section>
            )}

            {/* 5. REGISTRY */}
            {activeView === 'registry' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4">
                <h2 className="text-base font-bold text-[#F5F5F5]">5. Strategy Registry & Immutable Version Ledger</h2>
                <div className="space-y-3">
                  {(state.strategyVersions || []).map((v: any) => (
                    <div key={v.version_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-en font-bold text-[#F4D675]">{v.version_id} ({v.status})</div>
                        <div className="font-mono-num text-[11px] text-[#9298A5]">Config Hash: {String(v.config_hash).slice(0, 24)}...</div>
                      </div>
                      <button
                        type="button"
                        disabled={busy || v.locked === 1}
                        onClick={() =>
                          runAction(async () => {
                            await apiRequest(`/api/emp005/strategies/${v.strategy_id}/lock`, {
                              method: 'POST',
                              body: JSON.stringify({ version: v.version }),
                            });
                            setMsg(`تم تجميد الإصدار ${v.version_id} ومنع أي تعديل صامت.`);
                          })
                        }
                        className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F4D675] disabled:opacity-50"
                      >
                        {v.locked === 1 ? 'LOCKED' : 'تجميد الإصدار'}
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 6. DATASETS */}
            {activeView === 'datasets' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-base font-bold text-[#F5F5F5]">6. XAUUSD Datasets (Real Market DB, CSV & Synthetic Fixtures)</h2>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(async () => {
                          const out = await apiRequest<{ datasetId: string }>('/api/emp005/datasets/import-market', {
                            method: 'POST',
                            body: JSON.stringify({ timeframe: 'M15' }),
                          });
                          setSelectedDatasetId(out.datasetId);
                          setMsg(`تم استيراد بيانات XAUUSD M15 الحقيقية من قاعدة السوق (${out.datasetId}).`);
                        })
                      }
                      className="rounded-lg bg-[#D4AF37] px-3 py-2 font-bold text-[#08090D]"
                    >
                      استيراد من قاعدة السوق (Twelve Data / Deriv)
                    </button>
                  </div>
                </div>
                <textarea
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  rows={3}
                  placeholder="timestamp,open,high,low,close,volume (اختياري لاستيراد CSV محلي)"
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-xs text-[#F5F5F5]"
                />
                <button
                  type="button"
                  disabled={busy || !csvText.trim()}
                  onClick={() =>
                    runAction(async () => {
                      const out = await apiRequest<{ datasetId: string }>('/api/emp005/datasets/import-csv', {
                        method: 'POST',
                        body: JSON.stringify({ csvText, timeframe: 'M15' }),
                      });
                      setSelectedDatasetId(out.datasetId);
                      setCsvText('');
                      setMsg(`تم استيراد وفحص ملف CSV (${out.datasetId}).`);
                    })
                  }
                  className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 font-semibold text-[#F4D675] disabled:opacity-50"
                >
                  استيراد CSV
                </button>
                <div className="space-y-2">
                  {(state.datasets || []).map((d: any) => (
                    <div key={d.dataset_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-en font-bold text-[#F4D675]">{d.dataset_id}</span> · {d.origin_tag} · {d.candle_count} bars
                      </div>
                      <span className={`font-en font-bold ${d.quality_status === 'EXCELLENT' || d.quality_status === 'ACCEPTABLE' ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                        {d.quality_status}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 7. DATA QUALITY */}
            {activeView === 'quality' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-3">
                <h2 className="text-base font-bold text-[#F5F5F5]">7. Data Quality & Integrity Reports</h2>
                {(state.datasets || []).map((d: any) => {
                  const qr = JSON.parse(d.quality_report_json || '{}');
                  return (
                    <div key={d.dataset_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-en font-bold text-[#F4D675]">{d.dataset_id}</span>
                        <span className="font-en font-bold text-[#20B486]">{d.quality_status} ({qr.completenessPct}%)</span>
                      </div>
                      <div className="mt-1 font-mono-num text-[11px] text-[#9298A5]">
                        Invalid OHLC: {qr.invalidOhlcCount} · Duplicates: {qr.duplicateCount} · Gaps: {qr.gapCount} · Spikes: {qr.spikeCount} · Hash: {String(d.data_hash).slice(0, 16)}...
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* 8. BACKTESTING */}
            {activeView === 'backtesting' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-base font-bold text-[#F5F5F5]">8. Deterministic Event-Driven Backtest Simulator</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <select value={btCostModel} onChange={(e) => setBtCostModel(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2">
                      <option value="REALISTIC_BROKER_SPEC_MODEL">REALISTIC_BROKER_SPEC_MODEL</option>
                      <option value="FIXED_SPREAD_MODEL">FIXED_SPREAD_MODEL</option>
                      <option value="VOLATILITY_ADJUSTED_SPREAD_MODEL">VOLATILITY_ADJUSTED_SPREAD_MODEL</option>
                      <option value="SLIPPAGE_IMPACT_MODEL">SLIPPAGE_IMPACT_MODEL</option>
                    </select>
                    <select value={btSplitType} onChange={(e) => setBtSplitType(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2">
                      <option value="FULL_RESEARCH">FULL_RESEARCH</option>
                      <option value="DEVELOPMENT">DEVELOPMENT (60%)</option>
                      <option value="VALIDATION">VALIDATION (20%)</option>
                      <option value="LOCKED_FINAL_TEST">LOCKED_FINAL_TEST (20%)</option>
                    </select>
                    <input type="number" value={btSeed} onChange={(e) => setBtSeed(Number(e.target.value))} className="w-20 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2" aria-label="Seed" />
                    <button
                      type="button"
                      disabled={busy || !selectedDatasetId}
                      onClick={() =>
                        runAction(async () => {
                          const out = await apiRequest<{ backtestId: string; netPnl: number; totalTrades: number }>('/api/emp005/backtests/run', {
                            method: 'POST',
                            body: JSON.stringify({
                              strategyId: selectedStratId,
                              datasetId: selectedDatasetId,
                              specId: selectedSpecId,
                              costModel: btCostModel,
                              splitType: btSplitType,
                              randomSeed: btSeed,
                            }),
                          });
                          setSelectedBacktestId(out.backtestId);
                          setMsg(`اكتمل الاختبار ${out.backtestId}: الصفقات=${out.totalTrades} · صافي الربح=$${out.netPnl}`);
                        })
                      }
                      className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D] disabled:opacity-50"
                    >
                      تشغيل محاكاة Event-Driven
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  {(state.backtests || []).map((b: any) => (
                    <div key={b.backtest_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-en font-bold text-[#F4D675]">{b.backtest_id} · {b.strategy_id} ({b.split_type})</div>
                        <div className="font-mono-num text-[11px] text-[#9298A5]">
                          Trades: {b.total_trades} · Net: ${b.net_pnl} · PF: {b.profit_factor} · Sharpe: {b.sharpe_ratio} · MaxDD: {b.max_drawdown_pct}% · Hash: {String(b.output_hash).slice(0, 12)}...
                        </div>
                      </div>
                      <button type="button" onClick={() => handleLoadBacktestDetails(b.backtest_id)} className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F4D675]">
                        عرض سجل الأوامر والصفقات
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 9. EXECUTION VIEWER */}
            {activeView === 'execution' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
                <h2 className="text-base font-bold text-[#F5F5F5]">9. Chronological Execution Trace (Orders, Fills, Trades & Conflict Flags)</h2>
                {!btDetails ? (
                  <p className="text-[#9298A5]">اختر أي Backtest من شاشة Backtesting واضغط "عرض سجل الأوامر والصفقات".</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right">
                      <thead className="border-b border-[#292E38] text-[#9298A5]">
                        <tr>
                          <th className="py-2 pl-2">Trade</th>
                          <th className="py-2 pl-2">Side</th>
                          <th className="py-2 pl-2">Entry</th>
                          <th className="py-2 pl-2">Exit</th>
                          <th className="py-2 pl-2">Gross</th>
                          <th className="py-2 pl-2">Net</th>
                          <th className="py-2 pl-2">MAE/MFE</th>
                          <th className="py-2">Exit Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292E38]">
                        {(btDetails.trades || []).map((t: any) => (
                          <tr key={t.trade_id}>
                            <td className="font-en py-1.5 pl-2 text-[#F4D675]">{t.trade_id}</td>
                            <td className="font-en py-1.5 pl-2">{t.side}</td>
                            <td className="font-mono-num py-1.5 pl-2">{t.entry_price}</td>
                            <td className="font-mono-num py-1.5 pl-2">{t.exit_price}</td>
                            <td className="font-mono-num py-1.5 pl-2">${t.gross_pnl}</td>
                            <td className={`font-mono-num py-1.5 pl-2 font-bold ${t.net_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>${t.net_pnl}</td>
                            <td className="font-mono-num py-1.5 pl-2">{t.mae_points} / {t.mfe_points}</td>
                            <td className="font-en py-1.5 text-[11px]">{t.exit_reason}{t.ambiguous_intrabar ? ' [AMBIGUOUS]' : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {/* 10. STATISTICS */}
            {activeView === 'statistics' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-[#F5F5F5]">10. Statistical Validation (Sharpe, Sortino, CVaR 95%, CI, Skew/Kurt)</h2>
                  <button
                    type="button"
                    disabled={busy || !selectedBacktestId}
                    onClick={() =>
                      runAction(async () => {
                        const res = await apiRequest<{ validationId: string; passed: boolean }>('/api/emp005/validation/statistics', {
                          method: 'POST',
                          body: JSON.stringify({ backtestId: selectedBacktestId }),
                        });
                        setMsg(`تحقق إحصائي ${res.validationId}: ${res.passed ? 'PASS' : 'FAILED / LOW_SAMPLE'}`);
                      })
                    }
                    className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D] disabled:opacity-50"
                  >
                    تشغيل التحقق الإحصائي
                  </button>
                </div>
                {(state.validationRuns || []).map((v: any) => {
                  const st = JSON.parse(v.payload_json || '{}');
                  return (
                    <div key={v.validation_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>Trades: <strong>{st.tradeCount}</strong> {st.insufficientSampleWarning && <span className="text-[#F2A93B]">(LOW &lt;30)</span>}</div>
                      <div>Expectancy: <strong>${st.expectancyDollar}</strong></div>
                      <div>Sortino: <strong>{st.sortinoRatio}</strong> · Calmar: <strong>{st.calmarRatio}</strong></div>
                      <div>CVaR(95%): <strong>{st.cvar95Pct}%</strong> · Skew: <strong>{st.skewness}</strong></div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* 11. OOS & SPLIT LOCK */}
            {activeView === 'oos' && (
              <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
                <h2 className="text-base font-bold text-[#F5F5F5]">11. Out-of-Sample & Locked Final Test Integrity</h2>
                <p className="text-[#9298A5]">تجميد مجموعة الاختبار النهائي (Locked Final Test Split) يمنع أي تعديل معاملات بعد الاطلاع عليها.</p>
                <div className="space-y-2">
                  {(state.datasets || []).map((d: any) => (
                    <div key={d.dataset_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 flex items-center justify-between">
                      <span className="font-en font-bold text-[#F4D675]">{d.dataset_id}</span>
                      <button
                        type="button"
                        disabled={busy || d.split_locked === 1}
                        onClick={() =>
                          runAction(async () => {
                            await apiRequest(`/api/emp005/datasets/${d.dataset_id}/lock-split`, { method: 'POST' });
                            setMsg(`تم قفل مجموعة Final Test للبيانات ${d.dataset_id}.`);
                          })
                        }
                        className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F4D675] disabled:opacity-50"
                      >
                        {d.split_locked === 1 ? 'FINAL_TEST_LOCKED' : 'قفل Final Test Split'}
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 12..23 EXTENDED VIEWS */}
            {['walk_forward', 'optimization', 'overfitting', 'robustness_mc', 'costs', 'portfolio', 'failures', 'monitoring', 'review', 'reports', 'audit', 'config'].includes(activeView) && (
              <Emp005ViewsExtended
                activeView={activeView}
                state={state}
                busy={busy}
                selectedStratId={selectedStratId}
                selectedDatasetId={selectedDatasetId}
                selectedSpecId={selectedSpecId}
                selectedBacktestId={selectedBacktestId}
                setSelectedStratId={setSelectedStratId}
                setSelectedDatasetId={setSelectedDatasetId}
                setSelectedBacktestId={setSelectedBacktestId}
                wfMode={wfMode}
                setWfMode={setWfMode}
                optMethod={optMethod}
                setOptMethod={setOptMethod}
                mcMode={mcMode}
                setMcMode={setMcMode}
                mcSeed={mcSeed}
                setMcSeed={setMcSeed}
                stressResult={stressResult}
                portfolioResult={portfolioResult}
                replayResult={replayResult}
                monitoringResult={monitoringResult}
                reportType={reportType}
                setReportType={setReportType}
                handoffTarget={handoffTarget}
                setHandoffTarget={setHandoffTarget}
                regimeAdx={regimeAdx}
                setRegimeAdx={setRegimeAdx}
                onRunWalkForward={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ wfId: string; oosRetentionRatio: number }>('/api/emp005/validation/walk-forward', {
                      method: 'POST',
                      body: JSON.stringify({ strategyId: selectedStratId, datasetId: selectedDatasetId, specId: selectedSpecId, mode: wfMode, windowsCount: 4 }),
                    });
                    setMsg(`Walk-Forward ${out.wfId} (${wfMode}): Retention=${out.oosRetentionRatio}`);
                  })
                }
                onRunOptimization={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ experimentId: string; totalTrialsLogged: number }>('/api/emp005/optimization/run', {
                      method: 'POST',
                      body: JSON.stringify({ strategyId: selectedStratId, datasetId: selectedDatasetId, specId: selectedSpecId, method: optMethod }),
                    });
                    setMsg(`Optimization ${out.experimentId}: تم تسجيل ${out.totalTrialsLogged} محاولة بالكامل.`);
                  })
                }
                onRunStress={() =>
                  runAction(async () => {
                    const out = await apiRequest<any>('/api/emp005/validation/stress', {
                      method: 'POST',
                      body: JSON.stringify({ strategyId: selectedStratId, datasetId: selectedDatasetId, specId: selectedSpecId }),
                    });
                    setStressResult(out);
                    setMsg('اكتملت مصفوفة اختبارات الضغط (1.5x/2.0x تكاليف + +/-15% معاملات).');
                  })
                }
                onRunMonteCarlo={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ mcId: string; p50FinalEquity: number }>('/api/emp005/validation/monte-carlo', {
                      method: 'POST',
                      body: JSON.stringify({ backtestId: selectedBacktestId, mode: mcMode, randomSeed: mcSeed, simulationsCount: 1000 }),
                    });
                    setMsg(`Monte Carlo ${out.mcId}: P50 Equity=$${out.p50FinalEquity}`);
                  })
                }
                onRunPortfolio={() =>
                  runAction(async () => {
                    const ids = (state.backtests || []).slice(0, 3).map((b: any) => b.backtest_id);
                    const out = await apiRequest<any>('/api/emp005/portfolio/correlate', {
                      method: 'POST',
                      body: JSON.stringify({ backtestIds: ids }),
                    });
                    setPortfolioResult(out);
                    setMsg('اكتمل فحص ارتباط المحفظة البحثية (غير معتمد كحجم تداول).');
                  })
                }
                onClassifyFailure={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ failed: boolean; category?: string; message?: string }>('/api/emp005/failures/classify', {
                      method: 'POST',
                      body: JSON.stringify({ backtestId: selectedBacktestId }),
                    });
                    setMsg(out.failed ? `تم تصنيف الفشل (${out.category}) وحفظه دائماً.` : out.message || 'لا يوجد فشل تلقائي.');
                  })
                }
                onRefreshMonitoring={() =>
                  runAction(async () => {
                    const out = await apiRequest<any>('/api/emp005/monitoring');
                    setMonitoringResult(out);
                    setMsg(`حالة المراقبة: ${out.overallHealth}`);
                  })
                }
                onDispatchHandoff={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ handoffId: string }>('/api/emp005/handoffs', {
                      method: 'POST',
                      body: JSON.stringify({ targetUnit: handoffTarget, strategyId: selectedStratId, summary: `Research evidence package for ${selectedStratId}`, metricsPayload: { backtestId: selectedBacktestId } }),
                    });
                    setMsg(`تم تسليم حزمة الأدلة ${out.handoffId} إلى ${handoffTarget}.`);
                  })
                }
                onIndependentApprove={(decision) =>
                  runAction(async () => {
                    const out = await apiRequest<{ approvalId: string }>('/api/emp005/approvals', {
                      method: 'POST',
                      body: JSON.stringify({ targetType: 'STRATEGY', targetId: selectedStratId, decision, notes: `Governance review ${decision}` }),
                    });
                    setMsg(`قرار الاعتماد المستقل (${out.approvalId}): ${decision}`);
                  })
                }
                onGenerateReport={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ reportId: string }>('/api/emp005/reports/generate', {
                      method: 'POST',
                      body: JSON.stringify({ reportType, strategyId: selectedStratId, datasetId: selectedDatasetId, backtestId: selectedBacktestId }),
                    });
                    setMsg(`تم توليد التقرير ${out.reportId} وحفظه في التخزين.`);
                  })
                }
                onExportCsv={handleExportCsv}
                onVerifyReplay={() =>
                  runAction(async () => {
                    const out = await apiRequest<any>('/api/emp005/reproducibility/verify', {
                      method: 'POST',
                      body: JSON.stringify({ backtestId: selectedBacktestId }),
                    });
                    setReplayResult(out);
                    setMsg(`نتيجة التطابق الحتمي (Replay): ${out.reproducible ? 'IDENTICAL HASH' : 'MISMATCH'}`);
                  })
                }
                onRunAllTests={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ passedCount: number; total: number }>('/api/emp005/tests/run', { method: 'POST' });
                    setMsg(`تم تنفيذ الـ 48 اختباراً: ${out.passedCount}/${out.total} PASS.`);
                  })
                }
                onUpdateRegimeCfg={() =>
                  runAction(async () => {
                    await apiRequest('/api/emp005/regime-config', {
                      method: 'PUT',
                      body: JSON.stringify({ adxTrendThreshold: regimeAdx }),
                    });
                    setMsg(`تم تحديث عتبة ADX للأنظمة السوقية إلى ${regimeAdx}.`);
                  })
                }
                onProbePython={() =>
                  runAction(async () => {
                    const out = await apiRequest<{ status: string; detail: string }>('/api/emp005/python-worker/probe', { method: 'POST' });
                    setMsg(`حالة خدمة Python: ${out.status} — ${out.detail}`);
                  })
                }
                onTestLiveOrderBlock={() =>
                  runAction(async () => {
                    await apiRequest('/api/emp005/execute-order', { method: 'POST', body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lot: 0.1 }) });
                  })
                }
              />
            )}
          </>
        )
      )}
    </div>
  );
};
