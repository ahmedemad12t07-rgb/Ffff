import React from 'react';
import { Download, Play, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';

export interface Emp005ExtendedProps {
  activeView: string;
  state: any;
  busy: boolean;
  selectedStratId: string;
  selectedDatasetId: string;
  selectedSpecId: string;
  selectedBacktestId: string;
  setSelectedStratId: (v: string) => void;
  setSelectedDatasetId: (v: string) => void;
  setSelectedBacktestId: (v: string) => void;
  wfMode: 'ROLLING' | 'EXPANDING';
  setWfMode: (v: 'ROLLING' | 'EXPANDING') => void;
  optMethod: 'GRID' | 'RANDOM' | 'BAYESIAN_SURROGATE';
  setOptMethod: (v: 'GRID' | 'RANDOM' | 'BAYESIAN_SURROGATE') => void;
  mcMode: 'TRADE_RESAMPLE' | 'BLOCK_BOOTSTRAP' | 'RETURN_COST_PERTURB';
  setMcMode: (v: 'TRADE_RESAMPLE' | 'BLOCK_BOOTSTRAP' | 'RETURN_COST_PERTURB') => void;
  mcSeed: number;
  setMcSeed: (v: number) => void;
  stressResult: any;
  portfolioResult: any;
  replayResult: any;
  monitoringResult: any;
  reportType: string;
  setReportType: (v: string) => void;
  handoffTarget: string;
  setHandoffTarget: (v: string) => void;
  regimeAdx: number;
  setRegimeAdx: (v: number) => void;
  onRunWalkForward: () => void;
  onRunOptimization: () => void;
  onRunStress: () => void;
  onRunMonteCarlo: () => void;
  onRunPortfolio: () => void;
  onClassifyFailure: () => void;
  onRefreshMonitoring: () => void;
  onDispatchHandoff: () => void;
  onIndependentApprove: (decision: 'APPROVED' | 'REJECTED') => void;
  onGenerateReport: () => void;
  onExportCsv: (reportId: string) => void;
  onVerifyReplay: () => void;
  onRunAllTests: () => void;
  onUpdateRegimeCfg: () => void;
  onProbePython: () => void;
  onTestLiveOrderBlock: () => void;
}

export const Emp005ViewsExtended: React.FC<Emp005ExtendedProps> = (p) => {
  const { activeView, state, busy } = p;

  if (activeView === 'walk_forward') {
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#F5F5F5]">12. Walk-Forward Analysis (Rolling & Expanding)</h2>
            <p className="text-xs text-[#9298A5]">تحليل الاستقرار المتدحرج والمتوسع على نوافذ زمنية متعاقبة خارج العينة.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={p.wfMode} onChange={(e) => p.setWfMode(e.target.value as 'ROLLING' | 'EXPANDING')} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
              <option value="ROLLING">ROLLING</option>
              <option value="EXPANDING">EXPANDING</option>
            </select>
            <button type="button" disabled={busy || !p.selectedDatasetId} onClick={p.onRunWalkForward} className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] disabled:opacity-50">
              <Play className="h-3.5 w-3.5" />
              <span>تشغيل Walk-Forward</span>
            </button>
          </div>
        </div>
        <div className="space-y-3">
          {(state.walkForwardRuns || []).map((wf: any) => {
            const payload = JSON.parse(wf.payload_json || '{}');
            return (
              <div key={wf.wf_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-en font-bold text-[#F4D675]">{wf.wf_id} · {wf.mode}</span>
                  <span className={`font-en font-bold ${wf.passed ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                    {wf.passed ? 'PASS' : 'FAILED_RETENTION'} · Retention: {wf.oos_retention_ratio}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {(payload.windows || []).map((w: any) => (
                    <div key={w.windowIndex} className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                      <div className="font-en text-[11px] text-[#9298A5]">Window {w.windowIndex} ({w.oosRange})</div>
                      <div className="font-mono-num mt-1 text-[#F5F5F5]">IS: ${w.isNetPnl} · OOS: ${w.oosNetPnl}</div>
                      <div className="font-mono-num text-[11px] text-[#9298A5]">OOS Sharpe: {w.oosSharpe} · Trades: {w.oosTrades}</div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  if (activeView === 'optimization') {
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#F5F5F5]">13. Parameter Optimization (All Trials Persisted)</h2>
            <p className="text-xs text-[#9298A5]">تسجيل جميع المحاولات بما فيها الفاشلة لمنع الانتقاء التحيزي (Cherry-Picking).</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={p.optMethod} onChange={(e) => p.setOptMethod(e.target.value as any)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
              <option value="GRID">GRID SEARCH</option>
              <option value="RANDOM">SEEDED RANDOM SEARCH</option>
              <option value="BAYESIAN_SURROGATE">BAYESIAN SURROGATE</option>
            </select>
            <button type="button" disabled={busy || !p.selectedDatasetId} onClick={p.onRunOptimization} className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] disabled:opacity-50">
              <Play className="h-3.5 w-3.5" />
              <span>تشغيل التحسين</span>
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="border-b border-[#292E38] text-[#9298A5]">
              <tr>
                <th className="py-2 pl-3">Trial</th>
                <th className="py-2 pl-3">Parameters</th>
                <th className="py-2 pl-3">IS Sharpe</th>
                <th className="py-2 pl-3">OOS Sharpe</th>
                <th className="py-2 pl-3">OOS Net PnL</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {(state.trials || []).slice(0, 24).map((t: any) => {
                const m = JSON.parse(t.metrics_json || '{}');
                return (
                  <tr key={t.trial_id}>
                    <td className="font-en py-2 pl-3 text-[#F4D675]">{t.trial_id}</td>
                    <td className="font-mono-num py-2 pl-3 text-[11px] text-[#9298A5]">{t.params_json}</td>
                    <td className="font-mono-num py-2 pl-3">{m.isSharpe}</td>
                    <td className="font-mono-num py-2 pl-3">{m.oosSharpe}</td>
                    <td className="font-mono-num py-2 pl-3">${m.oosNetPnl}</td>
                    <td className={`font-en py-2 font-bold ${t.is_rejected ? 'text-[#E34D59]' : 'text-[#20B486]'}`}>
                      {t.is_rejected ? 'REJECTED_KEPT' : 'CANDIDATE'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  if (activeView === 'overfitting') {
    const optExps = (state.experiments || []).filter((e: any) => String(e.experiment_type).startsWith('OPTIMIZATION'));
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-bold text-[#F5F5F5]">14. Overfitting Detection (DSR · PBO · Neighbor Stability)</h2>
        {optExps.length === 0 ? (
          <p className="text-xs text-[#9298A5]">شغّل تجربة تحسين معاملات أولاً لعرض Deflated Sharpe Ratio و PBO.</p>
        ) : (
          <div className="space-y-3">
            {optExps.map((e: any) => {
              const s = JSON.parse(e.summary_json || '{}');
              const ov = s.overfittingDiagnostics || {};
              return (
                <div key={e.experiment_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-en font-bold text-[#F4D675]">{e.experiment_id} ({e.experiment_type})</span>
                    <span className={`font-en font-bold ${ov.overfittingWarning ? 'text-[#E34D59]' : 'text-[#20B486]'}`}>
                      {ov.overfittingWarning ? 'OVERFITTING_WARNING' : 'LOW_OVERFIT_RISK'}
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>Deflated Sharpe (DSR): <strong className="font-mono-num text-[#F4D675]">{ov.deflatedSharpeRatio}</strong></div>
                    <div>PBO Score: <strong className="font-mono-num text-[#F4D675]">{ov.pboScore}</strong></div>
                    <div>Neighbor Stability: <strong className="font-mono-num text-[#F4D675]">{ov.neighborStabilityScore}</strong></div>
                    <div>IS-OOS Decay: <strong className="font-mono-num text-[#F4D675]">{ov.isOosDecayRatio}</strong></div>
                  </div>
                  {(ov.reasons || []).length > 0 && (
                    <div className="mt-2 text-[11px] text-[#E34D59]">Flags: {(ov.reasons || []).join(' · ')}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  if (activeView === 'robustness_mc') {
    return (
      <div className="space-y-6">
        <section className="luxury-surface rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-[#F5F5F5]">15A. Robustness & Stress Matrix</h2>
            <button type="button" disabled={busy || !p.selectedDatasetId} onClick={p.onRunStress} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] disabled:opacity-50">
              تشغيل اختبارات الضغط (Stress)
            </button>
          </div>
          {p.stressResult && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-5 text-xs">
              {(p.stressResult.scenarios || []).map((sc: any) => (
                <div key={sc.scenario} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                  <div className="font-en text-[11px] text-[#9298A5]">{sc.scenario}</div>
                  <div className={`font-mono-num mt-1 text-sm font-bold ${sc.netPnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>${sc.netPnl}</div>
                  <div className="font-mono-num text-[11px] text-[#9298A5]">DD: {sc.maxDdPct}% · Trades: {sc.trades}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="luxury-surface rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-[#F5F5F5]">15B. Seeded Monte Carlo Resampling & Block Bootstrap</h2>
            <div className="flex flex-wrap items-center gap-2">
              <select value={p.mcMode} onChange={(e) => p.setMcMode(e.target.value as any)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                <option value="BLOCK_BOOTSTRAP">BLOCK_BOOTSTRAP</option>
                <option value="TRADE_RESAMPLE">TRADE_RESAMPLE</option>
                <option value="RETURN_COST_PERTURB">RETURN_COST_PERTURB</option>
              </select>
              <input type="number" value={p.mcSeed} onChange={(e) => p.setMcSeed(Number(e.target.value))} className="w-24 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" aria-label="Monte Carlo Seed" />
              <button type="button" disabled={busy || !p.selectedBacktestId} onClick={p.onRunMonteCarlo} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] disabled:opacity-50">
                تشغيل Monte Carlo (1000x)
              </button>
            </div>
          </div>
          <div className="space-y-2">
            {(state.monteCarloRuns || []).map((mc: any) => (
              <div key={mc.mc_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 text-xs flex flex-wrap items-center justify-between gap-3">
                <span className="font-en font-bold text-[#F4D675]">{mc.mc_id} (Seed {mc.random_seed} · {mc.simulations_count}x)</span>
                <span className="font-mono-num">P5: ${mc.p5_final_equity} · P50: ${mc.p50_final_equity} · P95: ${mc.p95_final_equity} · P95 MaxDD: {mc.p95_max_dd_pct}% · Ruin: {(mc.ruin_probability * 100).toFixed(2)}%</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  if (activeView === 'costs') {
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-bold text-[#F5F5F5]">16. Transaction Cost Models & Net vs Gross Decomposition</h2>
        <p className="text-xs text-[#9298A5]">تفكيك دقيق للسبريد والانزلاق والعمولة والمبيت (Swap) بدون أي احتساب مزدوج.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="border-b border-[#292E38] text-[#9298A5]">
              <tr>
                <th className="py-2 pl-3">Backtest</th>
                <th className="py-2 pl-3">Cost Model</th>
                <th className="py-2 pl-3">Gross PnL</th>
                <th className="py-2 pl-3">Total Costs</th>
                <th className="py-2 pl-3">Spread</th>
                <th className="py-2 pl-3">Slippage</th>
                <th className="py-2 pl-3">Commission</th>
                <th className="py-2">Net PnL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {(state.backtests || []).map((b: any) => {
                const m = JSON.parse(b.metrics_json || '{}');
                return (
                  <tr key={b.backtest_id}>
                    <td className="font-en py-2 pl-3 text-[#F4D675]">{b.backtest_id}</td>
                    <td className="font-en py-2 pl-3">{b.cost_model}</td>
                    <td className="font-mono-num py-2 pl-3">${b.gross_pnl}</td>
                    <td className="font-mono-num py-2 pl-3 text-[#F2A93B]">-${b.total_costs}</td>
                    <td className="font-mono-num py-2 pl-3">${m.totalSpreadCost ?? 0}</td>
                    <td className="font-mono-num py-2 pl-3">${m.totalSlippageCost ?? 0}</td>
                    <td className="font-mono-num py-2 pl-3">${m.totalCommissionCost ?? 0}</td>
                    <td className={`font-mono-num py-2 font-bold ${b.net_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>${b.net_pnl}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  if (activeView === 'portfolio') {
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#F5F5F5]">17. Portfolio Research (Correlation & Overlap Only)</h2>
            <p className="text-xs text-[#F2A93B]">RESEARCH SIMULATION ONLY — NOT APPROVED POSITION SIZING (اعتماد حجم الصفقات حصري لـ MGR-003).</p>
          </div>
          <button type="button" disabled={busy || (state.backtests || []).length < 2} onClick={p.onRunPortfolio} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] disabled:opacity-50">
            حساب ارتباط المحفظة البحثية
          </button>
        </div>
        {p.portfolioResult && (
          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-2">
            <div className="font-en font-bold text-[#F2A93B]">{p.portfolioResult.disclaimer}</div>
            <div>Equal-Weight Research Sharpe: <strong className="font-mono-num text-[#F4D675]">{p.portfolioResult.equalWeightResearchSharpe}</strong></div>
            {(p.portfolioResult.correlationMatrix || []).map((c: any, idx: number) => (
              <div key={idx} className="font-mono-num text-[#9298A5]">{c.a} ↔ {c.b}: Corr = {c.correlation} · Concurrent Overlapping Trades = {c.overlapTrades}</div>
            ))}
          </div>
        )}
      </section>
    );
  }

  if (activeView === 'failures') {
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-[#F5F5F5]">18. Strategy Failure Intelligence (9-Class Taxonomy)</h2>
          <button type="button" disabled={busy || !p.selectedBacktestId} onClick={p.onClassifyFailure} className="rounded-lg border border-[#E34D59]/50 bg-[#E34D59]/10 px-4 py-2 text-xs font-semibold text-[#E34D59] disabled:opacity-50">
            تشخيص وتسجيل الفشل على الاختبار المحدد
          </button>
        </div>
        <div className="space-y-2">
          {(state.failureRecords || []).length === 0 ? (
            <p className="text-xs text-[#9298A5]">لا توجد سجلات فشل مسجلة بعد — لا يتم حذف أي فشل بمجرد تسجيله.</p>
          ) : (
            (state.failureRecords || []).map((f: any) => (
              <div key={f.failure_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-en font-bold text-[#E34D59]">{f.failure_category} ({f.severity})</span>
                  <span className="font-en text-[#9298A5]">{f.strategy_id}</span>
                </div>
                <div className="mt-1 text-[#F5F5F5]">{f.evidence_summary}</div>
                <div className="mt-1 text-[11px] text-[#9298A5]">Remediation: {f.remediation_note}</div>
              </div>
            ))
          )}
        </div>
      </section>
    );
  }

  if (activeView === 'monitoring') {
    const mon = p.monitoringResult;
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-[#F5F5F5]">19. Research Drift & Operational Health Monitoring</h2>
          <button type="button" disabled={busy} onClick={p.onRefreshMonitoring} className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675]">
            <RefreshCw className="h-3.5 w-3.5" />
            <span>فحص الحالة الآن</span>
          </button>
        </div>
        {mon && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
              <div>Overall Health: <strong className="font-en text-[#F4D675]">{mon.overallHealth}</strong></div>
              <div className="mt-1 text-[#9298A5]">Python Bridge: {mon.pythonBridge?.detail}</div>
              <div className="mt-1 text-[#9298A5]">PostgreSQL: {mon.postgresStatus?.reason}</div>
            </div>
            {(mon.alerts || []).map((a: any, i: number) => (
              <div key={i} className="rounded-lg border border-[#F2A93B]/40 bg-[#F2A93B]/10 px-3 py-2 text-[#F2A93B]">
                [{a.severity}] {a.code}: {a.message}
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  if (activeView === 'review') {
    return (
      <div className="space-y-6">
        <section className="luxury-surface rounded-2xl p-6 space-y-4">
          <h2 className="text-base font-bold text-[#F5F5F5]">20. Independent Review, Approvals & Institutional Handoffs</h2>
          <p className="text-xs text-[#9298A5]">
            EMP-005 ممنوع من الاعتماد الذاتي. التسليم يتم إلى MGR-002 / MGR-003 / MGR-004 / EMP-007 / EMP-014 / EMP-015.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select value={p.handoffTarget} onChange={(e) => p.setHandoffTarget(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
              <option value="MGR-002">MGR-002 (Strategy Director)</option>
              <option value="MGR-003">MGR-003 (Risk Authority)</option>
              <option value="MGR-004">MGR-004 (Quality & Audit)</option>
              <option value="EMP-007">EMP-007 (Execution Optimization)</option>
              <option value="EMP-014">EMP-014 (Quality Reviewer)</option>
              <option value="EMP-015">EMP-015 (Drift & Cost Monitor)</option>
            </select>
            <button type="button" disabled={busy} onClick={p.onDispatchHandoff} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
              إرسال حزمة الأدلة (Handoff)
            </button>
            <button type="button" disabled={busy} onClick={() => p.onIndependentApprove('APPROVED')} className="inline-flex items-center gap-1 rounded-lg border border-[#20B486]/40 bg-[#20B486]/10 px-3 py-2 text-xs font-semibold text-[#20B486]">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>اعتماد مستقل (MGR/CEO/Auditor)</span>
            </button>
            <button type="button" disabled={busy} onClick={() => p.onIndependentApprove('REJECTED')} className="rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-3 py-2 text-xs font-semibold text-[#E34D59]">
              رفض مستقل
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 text-xs">
            <div className="space-y-2">
              <div className="font-bold text-[#F4D675]">Handoffs ({(state.handoffs || []).length})</div>
              {(state.handoffs || []).slice(0, 8).map((h: any) => (
                <div key={h.handoff_id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-2.5">
                  <span className="font-en font-bold text-[#F5F5F5]">{h.handoff_id}</span> → <span className="font-en text-[#20B486]">{h.target_unit}</span> ({h.strategy_id})
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <div className="font-bold text-[#F4D675]">Approval Records ({(state.approvalRecords || []).length})</div>
              {(state.approvalRecords || []).slice(0, 8).map((a: any) => (
                <div key={a.approval_id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-2.5">
                  <span className="font-en font-bold">{a.decision}</span> by <span className="font-en text-[#F4D675]">{a.authority_role}</span> — {a.notes}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (activeView === 'reports') {
    const reportTypes: string[] = state.infrastructure?.reportTypes || [];
    return (
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-[#F5F5F5]">21. Institutional Quantitative Reports (16 Official Types)</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select value={p.reportType} onChange={(e) => p.setReportType(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
              {reportTypes.map((rt) => (
                <option key={rt} value={rt}>{rt}</option>
              ))}
            </select>
            <button type="button" disabled={busy} onClick={p.onGenerateReport} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
              توليد التقرير
            </button>
          </div>
        </div>
        <div className="space-y-2">
          {(state.reports || []).map((r: any) => (
            <div key={r.report_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 text-xs flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-en font-bold text-[#F4D675]">{r.report_id} · {r.report_type}</div>
                <div className="font-mono-num text-[11px] text-[#9298A5]">Origin: {r.data_origin} · Hash: {String(r.output_hash).slice(0, 18)}...</div>
              </div>
              <button type="button" onClick={() => p.onExportCsv(r.report_id)} className="inline-flex items-center gap-1 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F4D675]">
                <Download className="h-3.5 w-3.5" />
                <span>CSV آمن</span>
              </button>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (activeView === 'audit') {
    return (
      <div className="space-y-6">
        <section className="luxury-surface rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#F5F5F5]">22. Automated Verification Suite (48 AT/EX/SEC Tests) & Reproducibility</h2>
              <p className="text-xs text-[#9298A5]">
                Passed: <strong className="text-[#20B486]">{state.counts?.testsPassed ?? 0}</strong> / {state.counts?.testsTotal ?? 48} · Failed: {state.counts?.testsFailed ?? 0}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || !p.selectedBacktestId} onClick={p.onVerifyReplay} className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#F4D675] disabled:opacity-50">
                فحص تطابق Replay Hash
              </button>
              <button type="button" disabled={busy} onClick={p.onRunAllTests} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                تشغيل جميع الاختبارات (48)
              </button>
            </div>
          </div>
          {p.replayResult && (
            <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 p-3 text-xs text-[#20B486]">
              Reproducible Replay: {String(p.replayResult.reproducible)} · Hash: {p.replayResult.replayedOutputHash}
            </div>
          )}
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-2 pl-3">ID</th>
                  <th className="py-2 pl-3">Suite</th>
                  <th className="py-2 pl-3">Title</th>
                  <th className="py-2 pl-3">Status</th>
                  <th className="py-2">Actual Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]">
                {(state.tests || []).map((t: any) => (
                  <tr key={t.test_id}>
                    <td className="font-en py-1.5 pl-3 font-bold text-[#F4D675]">{t.test_id}</td>
                    <td className="font-en py-1.5 pl-3 text-[11px] text-[#9298A5]">{t.suite}</td>
                    <td className="py-1.5 pl-3">{t.title}</td>
                    <td className={`font-en py-1.5 pl-3 font-bold ${t.status === 'PASS' ? 'text-[#20B486]' : t.status === 'FAIL' ? 'text-[#E34D59]' : 'text-[#9298A5]'}`}>{t.status}</td>
                    <td className="py-1.5 text-[11px] text-[#9298A5]">{t.actual_result || t.evidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="luxury-surface rounded-2xl p-6 space-y-3">
          <h3 className="text-sm font-bold text-[#F5F5F5]">Immutable SHA-256 Audit Chain</h3>
          <div className="max-h-60 overflow-y-auto space-y-1.5 text-[11px]">
            {(state.auditLogs || []).slice(0, 20).map((a: any) => (
              <div key={a.audit_id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-2 font-mono-num">
                <span className="text-[#F4D675]">{a.action}</span> · {a.entity_type} ({a.entity_id}) · Hash: {String(a.record_hash).slice(0, 18)}...
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  // View 23: System Config
  return (
    <div className="space-y-6">
      <section className="luxury-surface rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-bold text-[#F5F5F5]">23. System Config, XAUUSD Broker Specs, Python Worker & Live Order Lock</h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 text-xs">
          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 space-y-2">
            <div className="font-bold text-[#F4D675]">External Service Connections (Zero False Claims)</div>
            <div>Active DB: <span className="text-[#20B486]">{state.infrastructure?.activeDatabase}</span></div>
            <div>PostgreSQL: <span className="text-[#F2A93B]">{state.infrastructure?.postgresStatus?.status}</span></div>
            <div>Python Quant Engine: <span className="text-[#F2A93B]">{state.infrastructure?.pythonBridge?.status}</span></div>
            <div className="text-[11px] text-[#9298A5]">{state.infrastructure?.pythonBridge?.detail}</div>
            <div className="flex flex-wrap gap-2 pt-2">
              <button type="button" disabled={busy} onClick={p.onProbePython} className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F4D675]">
                فحص اتصال Python Worker
              </button>
              <button type="button" disabled={busy} onClick={p.onTestLiveOrderBlock} className="inline-flex items-center gap-1 rounded-lg border border-[#E34D59]/50 bg-[#E34D59]/10 px-3 py-1.5 text-xs text-[#E34D59]">
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>اختبار حظر التداول الحقيقي (403)</span>
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 space-y-3">
            <div className="font-bold text-[#F4D675]">Configurable Market Regime Thresholds</div>
            <div className="flex items-center gap-3">
              <label className="text-[#9298A5]">ADX Trend Threshold:</label>
              <input type="number" value={p.regimeAdx} onChange={(e) => p.setRegimeAdx(Number(e.target.value))} className="w-24 rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-1.5 text-xs text-[#F5F5F5]" />
              <button type="button" disabled={busy} onClick={p.onUpdateRegimeCfg} className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">حفظ الإعداد</button>
            </div>
            <div className="font-bold text-[#F4D675] pt-2">Versioned XAUUSD Specs ({(state.instrumentSpecs || []).length})</div>
            {(state.instrumentSpecs || []).map((sp: any) => (
              <div key={sp.spec_id} className="flex items-center justify-between border-t border-[#292E38] pt-1.5">
                <span className="font-en">{sp.spec_id} ({sp.version})</span>
                <span className={`font-en font-bold ${sp.is_complete ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>{sp.is_complete ? 'COMPLETE' : 'INCOMPLETE_BLOCKS_SIM'}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
