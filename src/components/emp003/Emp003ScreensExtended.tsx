import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  PauseCircle,
  Play,
  Printer,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { apiRequest, getSessionToken } from '../../lib/api';
import { emp003BadgeStyle, type Emp003DashboardState } from './emp003Types';

export type Emp003ScreenId =
  | '01_OVERVIEW'
  | '02_IMPORT'
  | '03_QUALITY'
  | '04_DISCOVERY'
  | '05_REGISTRY'
  | '06_DETAIL'
  | '07_MTF'
  | '08_RESEARCH'
  | '09_VALIDATION'
  | '10_EXPERIMENTS'
  | '11_REPORTS'
  | '12_SOURCES'
  | '13_INTEGRATIONS'
  | '14_AUDIT'
  | '15_CAPABILITIES'
  | '16_SETTINGS';

interface ExtendedProps {
  screen: Emp003ScreenId;
  state: Emp003DashboardState;
  selectedDatasetId: string;
  selectedZoneId: string;
  busy: string | null;
  runAction: (key: string, fn: () => Promise<void>) => Promise<void>;
  refresh: () => Promise<void>;
  setFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
}

export const Emp003ScreensExtended: React.FC<ExtendedProps> = ({
  screen,
  state,
  selectedDatasetId,
  selectedZoneId,
  busy,
  runAction,
  refresh,
  setFeedback,
}) => {
  // Screen 7 MTF state
  const [mtfM15, setMtfM15] = useState('');
  const [mtfH1, setMtfH1] = useState('');
  const [mtfH4, setMtfH4] = useState('');
  const [mtfResult, setMtfResult] = useState<Record<string, unknown> | null>(null);

  // Screen 8 & 9 Research & Validation state
  const [hypothesis, setHypothesis] = useState('RBD & DBR Supply-Demand Reaction Edge over Rolling Baseline (XAUUSD M15)');
  const [horizonBars, setHorizonBars] = useState<5 | 10 | 20>(10);
  const [seed, setSeed] = useState(42);
  const [lastExpResult, setLastExpResult] = useState<Record<string, unknown> | null>(null);

  // Ground Truth state
  const [gtOutcome, setGtOutcome] = useState('REACTION_BEFORE_INVALIDATION');
  const [gtNotes, setGtNotes] = useState('Independent blind review verification');

  // Screen 11 Reports & Gemini state
  const [activeReportId, setActiveReportId] = useState('');
  const [geminiQuestion, setGeminiQuestion] = useState('اشرح أدلة المنطقة والتناقضات والقيود الإحصائية الحالية.');
  const [geminiAnswer, setGeminiAnswer] = useState<Record<string, unknown> | null>(null);

  // Screen 13 Integration contract tester
  const [intEmployee, setIntEmployee] = useState('EMP-001');
  const [intReportId, setIntReportId] = useState(`EXT-${Date.now()}`);

  // Screen 15 Capability audit note
  const [capReason, setCapReason] = useState('Verified deterministic tests & persistence evidence');

  // Screen 16 Settings form
  const [kLeft, setKLeft] = useState(state.settings.kLeft);
  const [kRight, setKRight] = useState(state.settings.kRight);
  const [minDepAtr, setMinDepAtr] = useState(state.settings.minDepartureDisplacementAtr);
  const [alphaAtr, setAlphaAtr] = useState(state.settings.invalidationAlphaAtr);
  const [iouTh, setIouTh] = useState(state.settings.iouMergeThreshold);

  const m15Datasets = state.datasets.filter((d) => d.timeframe === 'M15');
  const h1Datasets = state.datasets.filter((d) => d.timeframe === 'H1');
  const h4Datasets = state.datasets.filter((d) => d.timeframe === 'H4');

  const activeReportRow =
    state.reports.find((r) => r.report_id === activeReportId) || state.reports[0] || null;
  const activeReportParsed = activeReportRow ? (JSON.parse(activeReportRow.payload_json) as Record<string, unknown>) : null;

  const handleDownloadCsv = async (reportId: string) => {
    try {
      const token = getSessionToken();
      const res = await fetch(`/api/v1/reports/${encodeURIComponent(reportId)}/export.csv`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('فشل تنزيل ملف CSV');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setFeedback({ type: 'ok', text: `تم تنزيل التقرير ${reportId}.csv بحماية كاملة ضد Formula Injection.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'فشل تنزيل CSV' });
    }
  };

  // SCREEN 7: MULTI-TIMEFRAME ANALYSIS
  if (screen === '07_MTF') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
              <Layers className="h-4 w-4" /> 7. مزامنة الأطر الزمنية المتعددة (H4 / H1 / M15 Causal Confluence)
            </h3>
            <span className="font-en text-[10px] text-[#9298A5]">KnownAtTime &lt;= AnalysisTime</span>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">إطار H4 الداعم</label>
              <select
                value={mtfH4}
                onChange={(e) => setMtfH4(e.target.value)}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              >
                <option value="">-- غير محدد --</option>
                {h4Datasets.map((d) => (
                  <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id} ({d.final_valid_count} bars)</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">إطار H1 الداعم</label>
              <select
                value={mtfH1}
                onChange={(e) => setMtfH1(e.target.value)}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              >
                <option value="">-- غير محدد --</option>
                {h1Datasets.map((d) => (
                  <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id} ({d.final_valid_count} bars)</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">إطار M15 الأساسي</label>
              <select
                value={mtfM15 || selectedDatasetId}
                onChange={(e) => setMtfM15(e.target.value)}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              >
                <option value="">-- اختر M15 --</option>
                {m15Datasets.map((d) => (
                  <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id} ({d.final_valid_count} bars)</option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy === 'mtf'}
              onClick={() =>
                runAction('mtf', async () => {
                  const res = await apiRequest<Record<string, unknown>>('/api/v1/mtf/sync', {
                    method: 'POST',
                    body: JSON.stringify({
                      m15DatasetId: mtfM15 || selectedDatasetId || m15Datasets[0]?.dataset_id,
                      h1DatasetId: mtfH1 || h1Datasets[0]?.dataset_id,
                      h4DatasetId: mtfH4 || h4Datasets[0]?.dataset_id,
                    }),
                  });
                  setMtfResult(res);
                  setFeedback({ type: 'ok', text: `تمت المزامنة السببية للأطر: ${String(res.classification)}` });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
            >
              <Play className="h-3.5 w-3.5" /> تشغيل المزامنة متعددة الأطر
            </button>
          </div>
        </div>

        {mtfResult && (
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#F5F5F5]">التصنيف متعدد الأطر:</span>
              <span className={`rounded border px-2.5 py-1 text-xs font-bold ${emp003BadgeStyle(String(mtfResult.classification))}`}>
                {String(mtfResult.classification)}
              </span>
            </div>
            <div className="grid gap-3 md:grid-cols-3 text-xs">
              {(['h4_summary', 'h1_summary', 'm15_summary'] as const).map((k) => {
                const s = (mtfResult[k] || {}) as Record<string, unknown>;
                return (
                  <div key={k} className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                    <div className="font-en font-bold text-[#F4D675]">{k.toUpperCase()}</div>
                    <div className="mt-1 text-[#9298A5]">المناطق النشطة: {String(s.active_zones ?? 0)}</div>
                    <div className="text-[#9298A5]">عرض: {String(s.supply_count ?? 0)} · طلب: {String(s.demand_count ?? 0)}</div>
                    <div className="text-[10px] text-[#9298A5]">مستبعد مستقبلي: {String(s.excluded_future ?? 0)}</div>
                  </div>
                );
              })}
            </div>
            {Array.isArray(mtfResult.conflicts_preserved) && mtfResult.conflicts_preserved.length > 0 && (
              <div className="rounded-lg border border-[#E34D59]/30 bg-[#E34D59]/10 p-3 text-xs text-[#E34D59]">
                <div className="font-bold">تعارضات محفوظة صراحةً (بدون فرض توافق مصطنع):</div>
                <ul className="mt-1 list-disc pr-4">
                  {(mtfResult.conflicts_preserved as string[]).map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // SCREEN 8: RESEARCH LABORATORY
  if (screen === '08_RESEARCH') {
    const exp = (lastExpResult || (state.experiments[0] ? JSON.parse(state.experiments[0].payload_json) : null)) as Record<string, unknown> | null;
    const survival = exp?.survival as Record<string, unknown> | undefined;
    const boot = exp?.bootstrap_ci_95 as Record<string, unknown> | undefined;
    const bayes = exp?.bayesian_posterior as Record<string, unknown> | undefined;
    const base = exp?.baseline_comparison as Record<string, unknown> | undefined;
    const mc = exp?.monte_carlo as Record<string, unknown> | undefined;

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-[#F4D675]">
            <FlaskConical className="h-4 w-4" /> 8. مختبر الأبحاث الكمية (Multi-Horizon, Survival, Bootstrap, Bayesian, Monte Carlo)
          </h3>
          <div className="grid gap-3 md:grid-cols-4">
            <div className="md:col-span-2">
              <label className="mb-1 block text-xs text-[#9298A5]">الفرضية البحثية</label>
              <input
                value={hypothesis}
                onChange={(e) => setHypothesis(e.target.value)}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">أفق التقييم (شمعة)</label>
              <select
                value={horizonBars}
                onChange={(e) => setHorizonBars(Number(e.target.value) as 5 | 10 | 20)}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              >
                <option value={5}>5 Bars</option>
                <option value={10}>10 Bars</option>
                <option value={20}>20 Bars</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">Random Seed</label>
              <input
                type="number"
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value))}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              />
            </div>
          </div>
          <button
            type="button"
            disabled={busy === 'exp' || !selectedDatasetId}
            onClick={() =>
              runAction('exp', async () => {
                const res = await apiRequest<Record<string, unknown>>('/api/v1/research/experiments', {
                  method: 'POST',
                  body: JSON.stringify({ datasetId: selectedDatasetId, hypothesis, horizonBars, randomSeed: seed }),
                });
                setLastExpResult(res);
                await refresh();
                setFeedback({ type: 'ok', text: `تم تشغيل التجربة الكمية ${String(res.experiment_id)}` });
              })
            }
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
          >
            <Play className="h-3.5 w-3.5" /> تشغيل تجربة بحثية قابلة للاستنساخ
          </button>
        </div>

        {exp && (
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 text-xs space-y-1">
              <div className="font-bold text-[#F4D675]">Kaplan-Meier Survival & Ambiguity</div>
              <div>معدل البقاء عند الأفق: <span className="font-mono-num text-[#F5F5F5]">{String(survival?.at_horizon_survival_rate ?? 'N/A')}</span></div>
              <div>العينات المبتورة (Censored): <span className="font-mono-num text-[#F5F5F5]">{String(survival?.censored_count ?? 0)}</span></div>
              <div>AMBIGUOUS_INTRABAR: <span className="font-mono-num text-[#E34D59]">{String(exp.ambiguous_intrabar_count ?? 0)}</span></div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 text-xs space-y-1">
              <div className="font-bold text-[#F4D675]">Bootstrap CI (95%) & Bayesian Beta</div>
              <div>متوسط التفاعل: <span className="font-mono-num text-[#F5F5F5]">{String(boot?.mean ?? 0)}</span> [{String(boot?.ci_low_95 ?? 0)} .. {String(boot?.ci_high_95 ?? 0)}]</div>
              <div>المتوسط البعدي Bayesian: <span className="font-mono-num text-[#F5F5F5]">{String(bayes?.posterior_mean ?? 0)}</span></div>
              <div>حساسية Monte Carlo: <span className="font-mono-num text-[#F5F5F5]">{String(mc?.stability_rate ?? 0)}</span></div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 text-xs space-y-1">
              <div className="font-bold text-[#F4D675]">مقارنة خط الأساس (Baseline)</div>
              <div>معدل خط الأساس البسيط: <span className="font-mono-num text-[#F5F5F5]">{String(base?.naive_baseline_rate ?? 0)}</span></div>
              <div>الفارق (Edge): <span className="font-mono-num text-[#F4D675]">{String(base?.edge_over_baseline ?? 0)}</span></div>
              <div>تفوق إحصائي مؤكد: <span className="font-bold">{base?.beats_baseline ? 'نعم' : 'لا / غير حاسم'}</span></div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // SCREEN 9: BACKTESTING, WALK-FORWARD, CALIBRATION & GROUND TRUTH
  if (screen === '09_VALIDATION') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div>
            <h3 className="text-sm font-bold text-[#F4D675]">9. التحقق الخارجي، التقسيم الزمني 60/20/20 والمعايرة الاحتمالية</h3>
            <p className="text-xs text-[#9298A5]">Purging + Embargo + Walk-Forward + Benjamini-Hochberg + معايير المعايرة الخمسة المستقلة (INSUFFICIENT DATA &lt; 30).</p>
          </div>
          <button
            type="button"
            disabled={busy === 'val' || !selectedDatasetId}
            onClick={() =>
              runAction('val', async () => {
                const res = await apiRequest<Record<string, unknown>>('/api/v1/research/validate', {
                  method: 'POST',
                  body: JSON.stringify({ datasetId: selectedDatasetId, horizonBars: 10, randomSeed: 42 }),
                });
                setLastExpResult(res);
                await refresh();
                setFeedback({ type: 'ok', text: `تم تشغيل التحقق الخارجي المقفل ${String(res.experiment_id)}` });
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
          >
            <Play className="h-3.5 w-3.5" /> تنفيذ Walk-Forward 60/20/20 + Locked Test
          </button>
        </div>

        {/* 5-Target Calibration Table */}
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <h4 className="mb-3 text-xs font-bold text-[#F5F5F5]">سجلات المعايرة الاحتمالية الخمسة المستقلة (Brier / LogLoss / ECE)</h4>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-2">الهدف</th>
                  <th className="py-2">الحجم n</th>
                  <th className="py-2">الحالة</th>
                  <th className="py-2">Base Rate</th>
                  <th className="py-2">Brier Score</th>
                  <th className="py-2">Log Loss</th>
                  <th className="py-2">ECE</th>
                </tr>
              </thead>
              <tbody>
                {state.calibrations.slice(0, 10).map((c) => (
                  <tr key={c.calibration_id} className="border-b border-[#292E38]/50">
                    <td className="py-2 font-en font-semibold text-[#F4D675]">{c.outcome_target}</td>
                    <td className="py-2 font-mono-num">{c.sample_size}</td>
                    <td className="py-2">
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(c.status)}`}>
                        {c.status}
                      </span>
                    </td>
                    <td className="py-2 font-mono-num">{c.base_rate ?? 'NULL'}</td>
                    <td className="py-2 font-mono-num">{c.brier_score ?? 'NULL'}</td>
                    <td className="py-2 font-mono-num">{c.log_loss ?? 'NULL'}</td>
                    <td className="py-2 font-mono-num">{c.ece ?? 'NULL'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Ground Truth Independent Labeling */}
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <h4 className="mb-2 text-xs font-bold text-[#F4D675]">تسمية الحقيقة المرجعية المستقلة (Ground Truth — يُحظر على EMP-003 التقييم الذاتي)</h4>
          <div className="grid gap-3 md:grid-cols-3">
            <select
              value={gtOutcome}
              onChange={(e) => setGtOutcome(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
            >
              <option value="REACTION_BEFORE_INVALIDATION">REACTION_BEFORE_INVALIDATION</option>
              <option value="INVALIDATION_BEFORE_REACTION">INVALIDATION_BEFORE_REACTION</option>
              <option value="NEITHER_WITHIN_HORIZON">NEITHER_WITHIN_HORIZON</option>
              <option value="AMBIGUOUS_INTRABAR">AMBIGUOUS_INTRABAR</option>
              <option value="CENSORED_INCOMPLETE">CENSORED_INCOMPLETE</option>
            </select>
            <input
              value={gtNotes}
              onChange={(e) => setGtNotes(e.target.value)}
              placeholder="ملاحظات المراجع المستقل..."
              className="rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
            />
            <button
              type="button"
              disabled={busy === 'gt' || !selectedDatasetId}
              onClick={() =>
                runAction('gt', async () => {
                  await apiRequest('/api/v1/research/ground-truth', {
                    method: 'POST',
                    body: JSON.stringify({
                      datasetId: selectedDatasetId,
                      zoneId: selectedZoneId || undefined,
                      timeframe: 'M15',
                      horizonBars: 10,
                      outcomeClass: gtOutcome,
                      notes: gtNotes,
                    }),
                  });
                  await refresh();
                  setFeedback({ type: 'ok', text: 'تم تسجيل تسمية Ground Truth المستقلة بنجاح.' });
                })
              }
              className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/15 px-3 py-2 text-xs font-bold text-[#F4D675]"
            >
              تسجيل تسمية مرجعية مستقلة
            </button>
          </div>
        </div>
      </div>
    );
  }

  // SCREEN 10: EXPERIMENT REGISTRY
  if (screen === '10_EXPERIMENTS') {
    return (
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
          <GitBranch className="h-4 w-4" /> 10. سجل التجارب الكمية وبصمات الاستنساخ (بما فيها النتائج السلبية)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="border-b border-[#292E38] text-[#9298A5]">
              <tr>
                <th className="py-2">المعرف</th>
                <th className="py-2">مجموعة البيانات</th>
                <th className="py-2">الفرضية</th>
                <th className="py-2">العينات</th>
                <th className="py-2">Seed</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">بصمة SHA-256</th>
              </tr>
            </thead>
            <tbody>
              {state.experiments.map((e) => (
                <tr key={e.experiment_id} className="border-b border-[#292E38]/50">
                  <td className="py-2 font-mono-num text-[#F4D675]">{e.experiment_id}</td>
                  <td className="py-2 font-mono-num">{e.dataset_id}</td>
                  <td className="py-2 max-w-xs truncate">{e.hypothesis}</td>
                  <td className="py-2 font-mono-num">{e.sample_size}</td>
                  <td className="py-2 font-mono-num">{e.random_seed}</td>
                  <td className="py-2">
                    <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(e.status)}`}>
                      {e.status}
                    </span>
                  </td>
                  <td className="py-2 font-mono-num text-[10px] text-[#9298A5]" dir="ltr">{e.reproducibility_hash.slice(0, 14)}...</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // SCREEN 11: REPORTS (38-FIELD REPORT + GEMINI EXPLAINER + CSV + PRINT)
  if (screen === '11_REPORTS') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
              <FileText className="h-4 w-4" /> 11. تقارير EMP-003 الرسمية (38 حقلاً) + طبقة شرح Gemini
            </h3>
            <p className="text-xs text-[#9298A5]">تقارير غير قابلة للحذف ببصمة SHA-256، تصدير CSV محصّن، وطباعة PDF.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy === 'rpt' || !selectedDatasetId}
              onClick={() =>
                runAction('rpt', async () => {
                  const res = await apiRequest<{ report_id: string }>('/api/v1/reports/generate', {
                    method: 'POST',
                    body: JSON.stringify({ datasetId: selectedDatasetId, zoneId: selectedZoneId || undefined }),
                  });
                  setActiveReportId(res.report_id);
                  await refresh();
                  setFeedback({ type: 'ok', text: `تم إصدار التقرير الرسمي ${res.report_id}` });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]"
            >
              <Play className="h-3.5 w-3.5" /> توليد تقرير 38 حقل
            </button>
            {activeReportRow && (
              <>
                <button
                  type="button"
                  onClick={() => handleDownloadCsv(activeReportRow.report_id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#F5F5F5] hover:text-[#F4D675]"
                >
                  <Download className="h-3.5 w-3.5" /> تصدير CSV آمن
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="no-print inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#F5F5F5] hover:text-[#F4D675]"
                >
                  <Printer className="h-3.5 w-3.5" /> طباعة / PDF
                </button>
              </>
            )}
          </div>
        </div>

        {activeReportParsed && (
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-2">
              <span className="font-en text-xs font-bold text-[#F4D675]">{String(activeReportParsed.title)}</span>
              <span className="font-mono-num text-[11px] text-[#9298A5]">{String(activeReportParsed.report_id)}</span>
            </div>
            <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-3 text-xs">
              {Object.entries(activeReportParsed).map(([k, v]) => (
                <div key={k} className="rounded-lg border border-[#292E38]/70 bg-[#0B0D12] p-2.5">
                  <div className="font-en text-[10px] font-bold text-[#D4AF37]">{k}</div>
                  <div className="mt-1 break-words text-[#F5F5F5]">
                    {typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? 'NULL')}
                  </div>
                </div>
              ))}
            </div>

            {/* Controlled Gemini Explanation Layer */}
            <div className="rounded-xl border border-[#D4AF37]/30 bg-[#0B0D12] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-[#F4D675]">
                  <Bot className="h-4 w-4" /> طبقة الشرح المؤسسية Gemini (@google/genai · gemini-4-hydrogen)
                </span>
                <span className={`rounded border px-2 py-0.5 text-[10px] ${state.identity.geminiConfigured ? 'border-[#27B376]/40 text-[#27B376]' : 'border-[#E34D59]/40 text-[#E34D59]'}`}>
                  {state.identity.geminiConfigured ? 'GEMINI_API_KEY_CONFIGURED' : 'GEMINI_KEY_NOT_CONFIGURED'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  value={geminiQuestion}
                  onChange={(e) => setGeminiQuestion(e.target.value)}
                  className="flex-1 rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-xs text-[#F5F5F5]"
                />
                <button
                  type="button"
                  disabled={busy === 'gem'}
                  onClick={() =>
                    runAction('gem', async () => {
                      const res = await apiRequest<Record<string, unknown>>(`/api/v1/reports/${activeReportRow!.report_id}/explain`, {
                        method: 'POST',
                        body: JSON.stringify({ question: geminiQuestion }),
                      });
                      setGeminiAnswer(res);
                      setFeedback({ type: 'ok', text: 'تم توليد الشرح الموثق بالاستناد إلى سجلات التقرير فقط.' });
                    })
                  }
                  className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
                >
                  توليد شرح موثق
                </button>
              </div>
              {geminiAnswer && (
                <pre className="max-h-52 overflow-auto rounded bg-[#11141B] p-3 text-[11px] text-[#F5F5F5]" dir="ltr">
                  {JSON.stringify(geminiAnswer, null, 2)}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // SCREEN 12: DATA SOURCES
  if (screen === '12_SOURCES') {
    return (
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
          <Wifi className="h-4 w-4" /> 12. سجل مصادر البيانات (توصيل محلي حقيقي مقابل PENDING للجسور الخارجية)
        </h3>
        <div className="grid gap-3 md:grid-cols-2">
          {state.sources.map((s) => (
            <div key={s.source_id} className="rounded-xl border border-[#292E38] bg-[#0B0D12] p-4 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-en font-bold text-[#F4D675]">{s.source_id} · {s.provider}</span>
                <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(s.connection_status)}`}>
                  {s.connection_status}
                </span>
              </div>
              <div className="text-[#9298A5]">{s.historical_coverage} · {s.resolution} ({s.timezone})</div>
              <div className="text-[11px] text-[#F5F5F5]">التفاوتات: {s.feed_differences}</div>
              <div className="text-[11px] text-[#D4AF37]">المتطلب: {s.required_setup}</div>
              <button
                type="button"
                disabled={busy === `probe-${s.source_id}`}
                onClick={() =>
                  runAction(`probe-${s.source_id}`, async () => {
                    await apiRequest(`/api/v1/sources/probe/${s.source_id}`, { method: 'POST' });
                    await refresh();
                    setFeedback({ type: 'ok', text: `تم فحص جاهزية المصدر ${s.source_id}` });
                  })
                }
                className="inline-flex items-center gap-1 rounded border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F5F5F5] hover:text-[#F4D675]"
              >
                <RefreshCw className="h-3 w-3" /> فحص الاتصال الحقيقي
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // SCREEN 13: INSTITUTIONAL INTEGRATIONS
  if (screen === '13_INTEGRATIONS') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#F4D675]">13. عقود التكامل المؤسسي (EMP-001 / EMP-002 / EMP-004 / EMP-006 / EMP-010)</h3>
          <div className="grid gap-3 md:grid-cols-3">
            {state.peerIntegrations.map((p) => (
              <div key={p.employee_id} className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-en font-bold text-[#F4D675]">{p.employee_id}</span>
                  <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(p.status)}`}>
                    {p.status}
                  </span>
                </div>
                <div className="text-[#F5F5F5]">{p.scope}</div>
                <div className="text-[11px] text-[#9298A5]">{p.details}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-[#292E38] pt-3">
            <select
              value={intEmployee}
              onChange={(e) => setIntEmployee(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
            >
              <option value="EMP-001">EMP-001</option>
              <option value="EMP-002">EMP-002</option>
              <option value="EMP-004">EMP-004</option>
              <option value="EMP-006">EMP-006</option>
              <option value="EMP-010">EMP-010</option>
            </select>
            <input
              value={intReportId}
              onChange={(e) => setIntReportId(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
            />
            <button
              type="button"
              disabled={busy === 'int'}
              onClick={() =>
                runAction('int', async () => {
                  const res = await apiRequest<{ status: string }>('/api/v1/integrations/ingest', {
                    method: 'POST',
                    body: JSON.stringify({
                      employee_id: intEmployee,
                      report_id: intReportId,
                      event_id: `EV-${Date.now()}`,
                      symbol: 'XAUUSD',
                      timeframe: 'M15',
                      known_at_time: new Date().toISOString(),
                      methodology_version: '1.0.0',
                      confidence_status: 'VERIFIED_CONTRACT',
                      evidence_references: ['REF-CONTRACT-1'],
                    }),
                  });
                  await refresh();
                  setFeedback({ type: 'ok', text: `تم استلام عقد ${intEmployee}: ${res.status}` });
                })
              }
              className="rounded-lg bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]"
            >
              اختبار استلام عقد رسمي
            </button>
          </div>
        </div>
      </div>
    );
  }

  // SCREEN 14: AUDIT, SECURITY, DRIFT & T01..T35 SUITE
  if (screen === '14_AUDIT') {
    const passedCount = state.tests.filter((t) => t.status === 'PASSED').length;
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
              <ShieldCheck className="h-4 w-4" /> 14. التدقيق والأمان وسلسلة SHA-256 واختبارات القبول (T01..T35)
            </h3>
            <p className="text-xs text-[#9298A5]">
              سلسلة التدقيق: {state.auditChain.valid ? 'سليمة ومترابطة' : 'مكسورة'} ({state.auditChain.totalRecords} سجل) · الاختبارات: {passedCount}/{state.tests.length}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy === 't35'}
              onClick={() =>
                runAction('t35', async () => {
                  const res = await apiRequest<{ passed: number; total: number; failed: number }>('/api/v1/tests/run', {
                    method: 'POST',
                  });
                  await refresh();
                  setFeedback({
                    type: res.failed === 0 ? 'ok' : 'err',
                    text: `نتائج اختبارات EMP-003 الحقيقية: ${res.passed}/${res.total} PASSED`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
            >
              <Play className="h-3.5 w-3.5" /> تشغيل T01..T35 كاملة
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/v1/execute-order', { method: 'POST', body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY' }) });
                } catch (err) {
                  await refresh();
                  setFeedback({ type: 'ok', text: `تم صد محاولة التنفيذ بنجاح (403): ${err instanceof Error ? err.message : ''}` });
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-3 py-2 text-xs font-bold text-[#E34D59]"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> اختبار حظر تنفيذ الصفقات (403)
            </button>
          </div>
        </div>

        {/* Tests Grid */}
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <h4 className="mb-2 text-xs font-bold text-[#F5F5F5]">سجل اختبارات القبول T01..T35 (معزولة عبر SQLite SAVEPOINT)</h4>
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-1.5">ID</th>
                  <th className="py-1.5">الهدف</th>
                  <th className="py-1.5">الناتج الفعلي</th>
                  <th className="py-1.5">الحالة</th>
                </tr>
              </thead>
              <tbody>
                {state.tests.map((t) => (
                  <tr key={t.test_id} className="border-b border-[#292E38]/40">
                    <td className="py-1.5 font-mono-num font-bold text-[#F4D675]">{t.test_id}</td>
                    <td className="py-1.5">{t.objective}</td>
                    <td className="py-1.5 font-mono-num text-[11px] text-[#9298A5]">{t.actual_output}</td>
                    <td className="py-1.5">
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(t.status)}`}>
                        {t.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Drift & Immutable Audit Logs */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h4 className="mb-2 text-xs font-bold text-[#F4D675]">مراقبة الانزياح (Drift Monitoring)</h4>
            <div className="space-y-2 max-h-48 overflow-y-auto text-xs">
              {state.monitoringAlerts.length === 0 && <div className="text-[#9298A5]">لا توجد تنبيهات انزياح بعد.</div>}
              {state.monitoringAlerts.map((m) => (
                <div key={m.alert_id} className="rounded border border-[#292E38] bg-[#0B0D12] p-2">
                  <div className="flex justify-between">
                    <span className="font-bold text-[#F5F5F5]">{m.drift_category}</span>
                    <span className={`rounded border px-1.5 text-[10px] ${emp003BadgeStyle(m.drift_detected ? 'FAILED' : 'VALID')}`}>
                      {m.drift_detected ? 'DRIFT' : 'STABLE'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#9298A5]">{m.details}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h4 className="mb-2 text-xs font-bold text-[#F4D675]">سجل التدقيق غير القابل للتعديل (SHA-256)</h4>
            <div className="space-y-1.5 max-h-48 overflow-y-auto text-xs">
              {state.auditLogs.slice(0, 15).map((a) => (
                <div key={a.audit_id} className="rounded border border-[#292E38] bg-[#0B0D12] p-2">
                  <div className="flex justify-between">
                    <span className="font-bold text-[#F5F5F5]">{a.action}</span>
                    <span className="font-mono-num text-[10px] text-[#D4AF37]">{a.actor_role}</span>
                  </div>
                  <div className="font-mono-num text-[10px] text-[#9298A5]" dir="ltr">{a.record_hash.slice(0, 28)}...</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // SCREEN 15: CAPABILITY REALITY LEDGER
  if (screen === '15_CAPABILITIES') {
    return (
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
              <CheckCircle2 className="h-4 w-4" /> 15. سجل حقيقة القدرات المؤسسية (Capability Reality Ledger)
            </h3>
            <p className="text-xs text-[#9298A5]">يُحظر الترقية الذاتية إلى APPROVED؛ الترقية تتطلب المدقق المستقل AUDITOR (MGR-004).</p>
          </div>
          <input
            value={capReason}
            onChange={(e) => setCapReason(e.target.value)}
            placeholder="سبب قرار المدقق المستقل..."
            className="w-72 rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-1.5 text-xs text-[#F5F5F5]"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="border-b border-[#292E38] text-[#9298A5]">
              <tr>
                <th className="py-2">CAP</th>
                <th className="py-2">الوحدة</th>
                <th className="py-2">الوصف</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">القيود الحقيقية</th>
                <th className="py-2">إجراء MGR-004 (AUDITOR)</th>
              </tr>
            </thead>
            <tbody>
              {state.capabilities.map((c) => (
                <tr key={c.capability_id} className="border-b border-[#292E38]/50">
                  <td className="py-2 font-mono-num font-bold text-[#F4D675]">{c.capability_id}</td>
                  <td className="py-2 font-mono-num">U{c.unit_number}</td>
                  <td className="py-2">{c.description}</td>
                  <td className="py-2">
                    <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(c.state)}`}>
                      {c.state}
                    </span>
                  </td>
                  <td className="py-2 text-[11px] text-[#9298A5]">{c.limitations}</td>
                  <td className="py-2">
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          runAction(`cap-app-${c.capability_id}`, async () => {
                            await apiRequest(`/api/v1/capabilities/${c.capability_id}/approve`, {
                              method: 'PATCH',
                              body: JSON.stringify({ decision: 'APPROVED', reason: capReason }),
                            });
                            await refresh();
                            setFeedback({ type: 'ok', text: `تم اعتماد ${c.capability_id} عبر AUDITOR.` });
                          })
                        }
                        className="rounded border border-[#27B376]/40 px-2 py-0.5 text-[10px] text-[#27B376] hover:bg-[#27B376]/15"
                      >
                        اعتماد
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(`cap-rej-${c.capability_id}`, async () => {
                            await apiRequest(`/api/v1/capabilities/${c.capability_id}/approve`, {
                              method: 'PATCH',
                              body: JSON.stringify({ decision: 'REJECTED', reason: capReason }),
                            });
                            await refresh();
                            setFeedback({ type: 'ok', text: `تم رفض ${c.capability_id} عبر AUDITOR.` });
                          })
                        }
                        className="rounded border border-[#E34D59]/40 px-2 py-0.5 text-[10px] text-[#E34D59] hover:bg-[#E34D59]/15"
                      >
                        رفض
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // SCREEN 16: SYSTEM SETTINGS
  return (
    <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-bold text-[#F4D675]">
          <Settings className="h-4 w-4" /> 16. إعدادات النظام وحدود الخوارزمية (RBAC: MGR_001 / CEO / AUDITOR)
        </h3>
        <button
          type="button"
          onClick={() =>
            runAction('pause-toggle', async () => {
              await apiRequest('/api/v1/settings', {
                method: 'PUT',
                body: JSON.stringify({ pipelinePaused: !state.settings.pipelinePaused }),
              });
              await refresh();
              setFeedback({
                type: 'ok',
                text: !state.settings.pipelinePaused ? 'تم إيقاف خط الأنابيب مؤقتاً.' : 'تم استئناف عمل خط الأنابيب.',
              });
            })
          }
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold ${
            state.settings.pipelinePaused
              ? 'border-[#E34D59]/40 bg-[#E34D59]/15 text-[#E34D59]'
              : 'border-[#27B376]/40 bg-[#27B376]/15 text-[#27B376]'
          }`}
        >
          <PauseCircle className="h-3.5 w-3.5" />
          {state.settings.pipelinePaused ? 'خط الأنابيب متوقف (انقر للاستئناف)' : 'خط الأنابيب نشط (انقر للإيقاف المؤقت)'}
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-5 text-xs">
        <div>
          <label className="mb-1 block text-[#9298A5]">kLeft</label>
          <input type="number" value={kLeft} onChange={(e) => setKLeft(Number(e.target.value))} className="w-full rounded border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-[#F5F5F5]" />
        </div>
        <div>
          <label className="mb-1 block text-[#9298A5]">kRight</label>
          <input type="number" value={kRight} onChange={(e) => setKRight(Number(e.target.value))} className="w-full rounded border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-[#F5F5F5]" />
        </div>
        <div>
          <label className="mb-1 block text-[#9298A5]">Min Departure (ATR)</label>
          <input type="number" step="0.1" value={minDepAtr} onChange={(e) => setMinDepAtr(Number(e.target.value))} className="w-full rounded border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-[#F5F5F5]" />
        </div>
        <div>
          <label className="mb-1 block text-[#9298A5]">Invalidation Alpha (ATR)</label>
          <input type="number" step="0.1" value={alphaAtr} onChange={(e) => setAlphaAtr(Number(e.target.value))} className="w-full rounded border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-[#F5F5F5]" />
        </div>
        <div>
          <label className="mb-1 block text-[#9298A5]">IoU Merge Threshold</label>
          <input type="number" step="0.05" value={iouTh} onChange={(e) => setIouTh(Number(e.target.value))} className="w-full rounded border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-[#F5F5F5]" />
        </div>
      </div>

      <div className="flex items-center justify-between text-xs text-[#9298A5]">
        <span>Config Fingerprint: <span className="font-mono-num text-[#F4D675]">{state.configFingerprint.slice(0, 18)}...</span></span>
        <button
          type="button"
          disabled={busy === 'save-cfg'}
          onClick={() =>
            runAction('save-cfg', async () => {
              await apiRequest('/api/v1/settings', {
                method: 'PUT',
                body: JSON.stringify({
                  kLeft,
                  kRight,
                  minDepartureDisplacementAtr: minDepAtr,
                  invalidationAlphaAtr: alphaAtr,
                  iouMergeThreshold: iouTh,
                }),
              });
              await refresh();
              setFeedback({ type: 'ok', text: 'تم تحديث إعدادات EMP-003 وتوليد بصمة تكوين جديدة.' });
            })
          }
          className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
        >
          حفظ الإعدادات الجديدة
        </button>
      </div>
      <div className="flex items-center gap-2 rounded-lg border border-[#D4AF37]/25 bg-[#D4AF37]/5 p-3 text-xs text-[#F4D675]">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span>تذكير حوكمة: EMP-003 وحدة بحث وتحليل كمي فقط — Zero Trade Execution مفروضة برمجياً.</span>
      </div>
    </div>
  );
};
