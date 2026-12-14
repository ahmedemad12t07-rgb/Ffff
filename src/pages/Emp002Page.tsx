import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CandlestickChart,
  CheckCircle2,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import {
  GovernanceTestsAndSettingsTab,
  MtfAndEvidenceTab,
  PatternsAndPriceActionTab,
  QuantCalibrationAndTruthTab,
  ReportsIntegrationAndRealityTab,
} from '../components/emp002/Emp002ExtendedSections';
import {
  emp002BadgeClass,
  type Emp002DashboardState,
  type Emp002FullReportItem,
} from '../components/emp002/emp002Types';

type Emp002Tab =
  | 'OVERVIEW_DATA_01_03'
  | 'GEOMETRY_CLOSE_SEQ_04_06'
  | 'PATTERNS_PA_BREAKOUT_07_10'
  | 'MTF_FALSE_EVIDENCE_11_13'
  | 'QUANT_CAL_TRUTH_14_16'
  | 'REPORTS_MONITOR_REALITY_17_21'
  | 'TESTS_GOV_SETTINGS_20_23';

const DEFAULT_CSV_SAMPLE = `timestamp,open,high,low,close,tick_volume
2025-11-10T08:00:00Z,2682.10,2686.40,2680.50,2685.80,420
2025-11-10T08:15:00Z,2685.80,2689.20,2684.90,2688.70,510
2025-11-10T08:30:00Z,2688.70,2692.10,2687.40,2691.50,495
2025-11-10T08:45:00Z,2691.50,2694.80,2688.20,2689.10,560
2025-11-10T09:00:00Z,2689.10,2690.00,2681.20,2688.90,610
2025-11-10T09:15:00Z,2688.90,2695.50,2688.10,2694.90,640`;

export const Emp002Page: React.FC = () => {
  const [state, setState] = useState<Emp002DashboardState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<Emp002Tab>('OVERVIEW_DATA_01_03');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedSeriesId, setSelectedSeriesId] = useState('');
  const [h1SeriesId, setH1SeriesId] = useState('');
  const [h4SeriesId, setH4SeriesId] = useState('');
  const [activeReport, setActiveReport] = useState<Emp002FullReportItem | null>(null);

  const [csvText, setCsvText] = useState(DEFAULT_CSV_SAMPLE);
  const [csvTf, setCsvTf] = useState<'M15' | 'H1' | 'H4'>('M15');
  const [csvProvider, setCsvProvider] = useState('MANUAL_CSV_EXPORT');

  const loadState = useCallback(async () => {
    try {
      const data = await apiRequest<Emp002DashboardState>('/api/emp002/state');
      setState(data);
      setFeedback((prev) => (prev?.type === 'err' ? null : prev));
      if (data.series.length > 0 && !selectedSeriesId) {
        const m15 = data.series.find((s) => s.timeframe === 'M15' && s.quality_status !== 'BLOCKED');
        const h1 = data.series.find((s) => s.timeframe === 'H1' && s.quality_status !== 'BLOCKED');
        const h4 = data.series.find((s) => s.timeframe === 'H4' && s.quality_status !== 'BLOCKED');
        setSelectedSeriesId((m15 || data.series[0]).series_id);
        if (h1) setH1SeriesId(h1.series_id);
        if (h4) setH4SeriesId(h4.series_id);
      }
      if (data.reports.length > 0 && !activeReport) {
        setActiveReport(data.reports[0]);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل بيانات EMP-002.' });
    } finally {
      setLoading(false);
    }
  }, [selectedSeriesId, activeReport]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useAutonomousSync(loadState);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
      await loadState();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'فشلت العملية.' });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !state) {
    return (
      <div className="flex min-h-[360px] items-center justify-center rounded-xl border border-[#292E38] bg-[#11141B] text-sm text-[#9298A5]">
        جارٍ تحميل منصة EMP-002 TITAN SUPREME (الشموع اليابانية وسلوك السعر XAUUSD)...
      </div>
    );
  }

  if (!state) {
    return (
      <div className="space-y-3 rounded-xl border border-[#E34D59]/40 bg-[#11141B] p-6 text-sm text-[#E34D59]">
        <div>{feedback?.text || 'تعذر الاتصال بخدمة EMP-002.'}</div>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setFeedback(null);
            void loadState();
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/20"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>إعادة المحاولة</span>
        </button>
      </div>
    );
  }

  const sb = state.statusBreakdown;
  const latestReport = activeReport ?? state.reports[0] ?? null;
  const latestMeas = latestReport?.geometry_summary?.latest_measurement ?? state.measurements[0] ?? null;
  const closeQual = latestReport?.close_quality ?? null;
  const seqLatest = latestReport?.sequence ?? state.sequences[0] ?? null;
  const selectedSeriesObj = state.series.find((s) => s.series_id === selectedSeriesId) ?? state.series[0] ?? null;

  return (
    <div className="space-y-6">
      {/* Executive Header */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <CandlestickChart className="h-5 w-5 text-[#D4AF37]" />
              <h1 className="text-lg font-bold text-[#F5F5F5]">
                EMP-002 · TITAN SUPREME (الشموع اليابانية وسلوك السعر XAUUSD)
              </h1>
              <span className="font-en text-xs font-semibold text-[#D4AF37]">FCV 2.0 · ANALYTICAL READ-ONLY</span>
            </div>
            <p className="text-xs text-[#9298A5]">
              الإشراف المباشر: {state.identity.directManager} · القيادة: {state.identity.executiveSupervision} · التدقيق المستقل: {state.identity.independentAuditor} ·
              الإطار الأساسي: {state.identity.primaryTimeframe} · المساندة: {state.identity.supportingTimeframes.join(', ')} · تنفيذ الأوامر: محظور نهائياً (403)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('load-m15-fixture', async () => {
                  const res = await apiRequest<{ series: { series_id: string; valid_count: number; origin_tag: string } }>('/api/emp002/load-fixture', {
                    method: 'POST',
                    body: JSON.stringify({ timeframe: 'M15', count: 140, datasetSplit: 'DEVELOPMENT' }),
                  });
                  setSelectedSeriesId(res.series.series_id);
                  setFeedback({
                    type: 'ok',
                    text: `تم إنشاء عينة بحثية M15 (${res.series.series_id} · ${res.series.valid_count} شمعة · ${res.series.origin_tag} — ليست بيانات سوق حية).`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-2 text-xs font-bold text-[#F4D675]"
            >
              <Database className="h-3.5 w-3.5" />
              <span>تحميل عينة M15 بحثية</span>
            </button>

            <button
              type="button"
              disabled={busy !== null || !selectedSeriesId}
              onClick={() =>
                void runAction('run-full-analysis', async () => {
                  const rpt = await apiRequest<Emp002FullReportItem>('/api/emp002/analyze', {
                    method: 'POST',
                    body: JSON.stringify({
                      seriesId: selectedSeriesId,
                      h1SeriesId: h1SeriesId || undefined,
                      h4SeriesId: h4SeriesId || undefined,
                    }),
                  });
                  setActiveReport(rpt);
                  setFeedback({
                    type: 'ok',
                    text: `اكتمل التقرير المؤسسي ذو 24 قسماً (${rpt.analysis_id}) · المجموعات المستقلة للأدلة: ${rpt.independent_evidence_group_count}/${rpt.raw_evidence_record_count}.`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>{busy === 'run-full-analysis' ? 'جارٍ التحليل...' : 'تشغيل التحليل الكامل (24 قسماً)'}</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('run-tests-top', async () => {
                  const res = await apiRequest<{ passed: number; failed: number; total: number }>('/api/emp002/tests/run', {
                    method: 'POST',
                    body: '{}',
                  });
                  setFeedback({
                    type: res.failed === 0 ? 'ok' : 'err',
                    text: `نتيجة الاختبارات الـ 55: ${res.passed} PASSED · ${res.failed} FAILED (من ${res.total}).`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-bold text-[#F5F5F5] hover:border-[#D4AF37]/50"
            >
              <Play className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span>تشغيل 55 اختباراً</span>
            </button>
          </div>
        </div>

        {/* 9 Strictly Separated Status Counters */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5 lg:grid-cols-10">
          {[
            { label: 'Designed', val: sb.designed, cls: 'text-[#9298A5]' },
            { label: 'Implemented', val: `${sb.implemented}/25`, cls: 'text-[#F4D675]' },
            { label: 'Connected Local', val: sb.connected_local, cls: 'text-[#20B486]' },
            { label: 'Connected Live', val: sb.connected_live, cls: 'text-[#9298A5]' },
            { label: 'Tested', val: sb.tested, cls: 'text-[#F5F5F5]' },
            { label: 'Passed', val: sb.passed, cls: 'text-[#20B486]' },
            { label: 'Failed', val: sb.failed, cls: sb.failed > 0 ? 'text-[#E34D59]' : 'text-[#9298A5]' },
            { label: 'Blocked', val: sb.blocked, cls: 'text-[#E34D59]' },
            { label: 'Pending', val: sb.pending, cls: 'text-[#F4D675]' },
            { label: 'Not Run', val: sb.not_run, cls: 'text-[#9298A5]' },
          ].map((k) => (
            <div key={k.label} className="rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-center">
              <div className="font-en text-[10px] text-[#9298A5]">{k.label}</div>
              <div className={`font-mono-num mt-0.5 text-sm font-bold ${k.cls}`}>{k.val}</div>
            </div>
          ))}
        </div>

        {/* Feedback Bar */}
        {feedback && (
          <div
            className={`mt-4 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.type === 'ok'
                ? 'border-[#20B486]/40 bg-[#20B486]/10 text-[#20B486]'
                : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#E34D59]'
            }`}
          >
            {feedback.type === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Series Selector Bar (M15 / H1 / H4) */}
      <section className="flex flex-wrap items-center gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-[#9298A5]">السلسلة الأساسية (M15):</span>
          <select
            value={selectedSeriesId}
            onChange={(e) => setSelectedSeriesId(e.target.value)}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
          >
            {state.series.length === 0 && <option value="">لا توجد سلاسل محملة</option>}
            {state.series.map((s) => (
              <option key={s.series_id} value={s.series_id}>
                {s.series_id} · {s.timeframe} · {s.origin_tag} ({s.valid_count} شمعة)
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[#9298A5]">H1 المساند:</span>
          <select
            value={h1SeriesId}
            onChange={(e) => setH1SeriesId(e.target.value)}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
          >
            <option value="">غير محدد</option>
            {state.series.filter((s) => s.timeframe === 'H1').map((s) => (
              <option key={s.series_id} value={s.series_id}>{s.series_id} ({s.origin_tag})</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[#9298A5]">H4 الأعلى:</span>
          <select
            value={h4SeriesId}
            onChange={(e) => setH4SeriesId(e.target.value)}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
          >
            <option value="">غير محدد</option>
            {state.series.filter((s) => s.timeframe === 'H4').map((s) => (
              <option key={s.series_id} value={s.series_id}>{s.series_id} ({s.origin_tag})</option>
            ))}
          </select>
        </div>

        {selectedSeriesObj && (
          <div className="mr-auto flex items-center gap-2">
            <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-semibold ${emp002BadgeClass(selectedSeriesObj.origin_tag)}`}>
              {selectedSeriesObj.origin_tag}
            </span>
            <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(selectedSeriesObj.quality_status)}`}>
              {selectedSeriesObj.quality_status}
            </span>
          </div>
        )}
      </section>

      {/* Navigation Tabs covering all 23 Dashboard Sections */}
      <div className="flex flex-wrap gap-2 border-b border-[#292E38] pb-3">
        {[
          { id: 'OVERVIEW_DATA_01_03', label: '01-03 · الهوية والمصادر وجودة البيانات', icon: Database },
          { id: 'GEOMETRY_CLOSE_SEQ_04_06', label: '04-06 · الهندسة والإغلاق والتسلسل', icon: BarChart3 },
          { id: 'PATTERNS_PA_BREAKOUT_07_10', label: '07-10 · الأنماط وسلوك السعر والاختراق', icon: CandlestickChart },
          { id: 'MTF_FALSE_EVIDENCE_11_13', label: '11-13 · الأطر والإشارات الكاذبة والأدلة', icon: Layers },
          { id: 'QUANT_CAL_TRUTH_14_16', label: '14-16 · المختبر الكمي والمعايرة والمرجع', icon: FlaskConical },
          { id: 'REPORTS_MONITOR_REALITY_17_21', label: '17-21 · التقارير والمراقبة والتكامل والحقيقة', icon: FileText },
          { id: 'TESTS_GOV_SETTINGS_20_23', label: '20,22,23 · الاختبارات (55) والحوكمة والإعدادات', icon: ShieldCheck },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as Emp002Tab)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]'
                  : 'border-[#292E38] bg-[#11141B] text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Sections 01, 02, 03 */}
      {tab === 'OVERVIEW_DATA_01_03' && (
        <div className="space-y-6">
          {/* Section 01: Identity & System Status */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <h2 className="mb-3 text-sm font-bold text-[#F5F5F5]">01 · لوحة الهوية وحالة النظام الصادقة</h2>
            <div className="grid gap-3 md:grid-cols-4 text-xs">
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">المعرّف والصفة</div>
                <div className="mt-1 font-bold text-[#F4D675]">{state.identity.employeeId} · TITAN SUPREME</div>
                <div className="text-[11px] text-[#9298A5]">{state.identity.organization}</div>
              </div>
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">التخصص والنطاق</div>
                <div className="mt-1 font-bold text-[#F5F5F5]">{state.identity.instrument} · {state.identity.primaryTimeframe} ({state.identity.supportingTimeframes.join('/')})</div>
                <div className="text-[11px] text-[#20B486]">ANALYTICAL READ-ONLY · ZERO EXECUTION</div>
              </div>
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">حالة الاختبار والاعتماد</div>
                <div className="mt-1 font-en font-bold text-[#F5F5F5]">Test: {state.identity.testStatus}</div>
                <div className="font-en text-[11px] text-[#F4D675]">Approval: {state.identity.approvalStatus}</div>
              </div>
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">ملخص البيانات الحالية</div>
                <div className="mt-1 font-mono-num font-bold text-[#F5F5F5]">{state.series.length} سلاسل · {state.reports.length} تقارير</div>
                <div className="font-mono-num text-[11px] text-[#9298A5]">{state.patternDefinitions.length} نمط معتمد · 55 اختباراً</div>
              </div>
            </div>
          </section>

          {/* Section 02: Market Data Sources & Origin Monitor */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#F5F5F5]">02 · مراقبة مصادر بيانات السوق والأصل الزمني (Sources & Origin Monitor)</h2>
                <p className="text-xs text-[#9298A5]">يفصل بوضوح بين المصادر المحلية المتصلة (CSV/SQLite) ووسيط Deriv WebSocket والمصادر الخارجية.</p>
              </div>
              <div className="flex gap-2">
                {(['H1', 'H4'] as const).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction(`load-${tf}`, async () => {
                        const res = await apiRequest<{ series: { series_id: string } }>('/api/emp002/load-fixture', {
                          method: 'POST',
                          body: JSON.stringify({ timeframe: tf, count: 90, datasetSplit: 'DEVELOPMENT' }),
                        });
                        if (tf === 'H1') setH1SeriesId(res.series.series_id);
                        if (tf === 'H4') setH4SeriesId(res.series.series_id);
                        setFeedback({ type: 'ok', text: `تم تحميل عينة بحثية ${tf} (${res.series.series_id} · SIMULATED_RESEARCH).` });
                      })
                    }
                    className="rounded-lg border border-[#292E38] bg-[#151922] px-2.5 py-1.5 text-xs text-[#F4D675] hover:border-[#D4AF37]/40"
                  >
                    + عينة {tf} بحثية
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-auto rounded-lg border border-[#292E38]">
              <table className="w-full text-right text-xs">
                <thead className="bg-[#151922] text-[#9298A5]">
                  <tr>
                    <th className="p-2.5">المصدر</th>
                    <th className="p-2.5">النوع</th>
                    <th className="p-2.5">الحالة</th>
                    <th className="p-2.5">الأصل (Origin)</th>
                    <th className="p-2.5">الدقة / الحجم</th>
                    <th className="p-2.5">دليل الاتصال / فحص</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {state.sources.map((src) => (
                    <tr key={src.source_id} className="hover:bg-[#151922]/60">
                      <td className="p-2.5">
                        <div className="font-mono-num font-bold text-[#F5F5F5]">{src.source_id}</div>
                        <div className="font-en text-[10px] text-[#9298A5]">{src.provider}</div>
                      </td>
                      <td className="p-2.5 font-en text-[11px]">{src.adapter_type}</td>
                      <td className="p-2.5">
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-semibold ${emp002BadgeClass(src.connection_status)}`}>
                          {src.connection_status}
                        </span>
                      </td>
                      <td className="p-2.5 font-en text-[11px]">{src.origin_tag}</td>
                      <td className="p-2.5 font-mono-num text-[11px]" dir="ltr">{src.precision_digits}d / {src.tick_size} · {src.volume_type}</td>
                      <td className="p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#9298A5]">{src.connection_evidence}</span>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction(`probe-${src.source_id}`, async () => {
                                const res = await apiRequest<{ status: string; evidence: string }>(`/api/emp002/sources/probe/${src.source_id}`, {
                                  method: 'POST',
                                  body: '{}',
                                });
                                setFeedback({ type: 'ok', text: `${src.source_id}: ${res.status} — ${res.evidence}` });
                              })
                            }
                            className="shrink-0 rounded border border-[#292E38] bg-[#08090D] p-1 text-[#9298A5] hover:text-[#F4D675]"
                            title="فحص الاتصال"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 03: Data Quality & Validation Center + CSV Import */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">03 · مركز جودة البيانات واستيراد CSV (حجب الفاسد ومنع تحويل النقص إلى صفر)</h2>
            <p className="mb-3 text-xs text-[#9298A5]">يرفض أي قيم NaN/Null أو OHLC مستحيلة أو تكرار زمني أو عدم ترتيب؛ يمكن استيراد تاريخي بوسم IMPORTED_HISTORICAL.</p>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-2">
                <div className="flex gap-2">
                  <select
                    value={csvTf}
                    onChange={(e) => setCsvTf(e.target.value as 'M15' | 'H1' | 'H4')}
                    className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
                  >
                    <option value="M15">M15</option>
                    <option value="H1">H1</option>
                    <option value="H4">H4</option>
                  </select>
                  <input
                    type="text"
                    value={csvProvider}
                    onChange={(e) => setCsvProvider(e.target.value)}
                    className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
                  />
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction('import-csv', async () => {
                        const res = await apiRequest<{ series: { series_id: string; valid_count: number; quality_status: string } }>('/api/emp002/import-csv', {
                          method: 'POST',
                          body: JSON.stringify({ csvText, timeframe: csvTf, provider: csvProvider }),
                        });
                        setSelectedSeriesId(res.series.series_id);
                        setFeedback({
                          type: 'ok',
                          text: `تم استيراد السلسلة التاريخية ${res.series.series_id} (${res.series.valid_count} صالحة · الحالة: ${res.series.quality_status}).`,
                        });
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>استيراد CSV</span>
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 font-mono-num text-[11px] text-[#F5F5F5]"
                  dir="ltr"
                />
              </div>

              <div className="max-h-[210px] space-y-2 overflow-auto">
                {state.series.map((s) => (
                  <div key={s.series_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-num font-bold text-[#F4D675]">{s.series_id} ({s.timeframe})</span>
                      <div className="flex gap-1.5">
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(s.origin_tag)}`}>{s.origin_tag}</span>
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(s.quality_status)}`}>{s.quality_status}</span>
                      </div>
                    </div>
                    <div className="mt-1 font-mono-num text-[11px] text-[#9298A5]">
                      صالحة: {s.valid_count}/{s.candle_count} · محجوبة: {s.blocked_count} · Split: {s.dataset_split} · مزود: {s.provider}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: Sections 04, 05, 06 */}
      {tab === 'GEOMETRY_CLOSE_SEQ_04_06' && (
        <div className="space-y-6">
          {/* Section 04: Candle Geometry & Measurements Workbench */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">04 · طاولة هندسة الشموع والقياسات الدقيقة (Candle Geometry Workbench)</h2>
            <p className="mb-3 text-xs text-[#9298A5]">تحسب Body, Range, Upper/Lower Wicks, CLV, Ratios, ATR(14) مع حماية القسمة على صفر (Range=0 تُعيد NULL دون NaN).</p>

            {latestMeas && (
              <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6 text-xs">
                {[
                  { k: 'SignedBody', v: latestMeas.signed_body },
                  { k: 'Range', v: latestMeas.range },
                  { k: 'CLV [-1..+1]', v: latestMeas.clv },
                  { k: 'BodyRatio', v: latestMeas.body_ratio },
                  { k: 'UpperWickRatio', v: latestMeas.upper_wick_ratio },
                  { k: 'LowerWickRatio', v: latestMeas.lower_wick_ratio },
                  { k: 'ATR(14)', v: latestMeas.atr_14 },
                  { k: 'ATR Norm Range', v: latestMeas.atr_normalized_range },
                  { k: 'RelativeRange', v: latestMeas.relative_range },
                  { k: 'BodyExpansion', v: latestMeas.candle_body_expansion },
                  { k: 'Direction', v: latestMeas.candle_direction },
                  { k: 'WickDominance', v: latestMeas.wick_dominance },
                ].map((m) => (
                  <div key={m.k} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5">
                    <div className="font-en text-[10px] text-[#9298A5]">{m.k}</div>
                    <div className="font-mono-num mt-0.5 font-bold text-[#F4D675]">{m.v === null ? 'NULL' : String(m.v)}</div>
                  </div>
                ))}
              </div>
            )}

            <div className="max-h-[300px] overflow-auto rounded-lg border border-[#292E38]">
              <table className="w-full text-right text-xs">
                <thead className="sticky top-0 bg-[#151922] text-[#9298A5]">
                  <tr>
                    <th className="p-2">وقت الإغلاق</th>
                    <th className="p-2">Direction</th>
                    <th className="p-2">Body / Range</th>
                    <th className="p-2">CLV</th>
                    <th className="p-2">BodyRatio</th>
                    <th className="p-2">ATR14</th>
                    <th className="p-2">WickDominance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {state.measurements.slice(0, 20).map((m) => (
                    <tr key={m.measurement_id} className="hover:bg-[#151922]/60">
                      <td className="p-2 font-mono-num text-[11px]" dir="ltr">{m.close_time.slice(0, 19)}</td>
                      <td className="p-2 font-en text-[11px]">{m.candle_direction}</td>
                      <td className="p-2 font-mono-num" dir="ltr">{m.signed_body ?? 'NULL'} / {m.range ?? 'NULL'}</td>
                      <td className="p-2 font-mono-num" dir="ltr">{m.clv ?? 'NULL'}</td>
                      <td className="p-2 font-mono-num" dir="ltr">{m.body_ratio ?? 'NULL'}</td>
                      <td className="p-2 font-mono-num" dir="ltr">{m.atr_14 ?? 'NULL'}</td>
                      <td className="p-2 font-en text-[11px] text-[#9298A5]">{m.wick_dominance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 05 & 06 */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">05 · تقييم جودة الإغلاق (Close Quality — بدون درجة مركبة عشوائية)</h2>
              <p className="mb-3 text-xs text-[#9298A5]">يفصل القياسات الفعلية عن الأدلة الداعمة والمعارضة؛ خاصية composite_score_enabled = false.</p>
              {!closeQual ? (
                <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">شغّل التحليل الكامل لعرض تقييم جودة الإغلاق.</div>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5">
                      <div className="text-[#9298A5]">موقع الإغلاق</div>
                      <div className="font-en font-bold text-[#F4D675]">{closeQual.close_location}</div>
                    </div>
                    <div className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5">
                      <div className="text-[#9298A5]">سياق التسلسل</div>
                      <div className="font-en font-bold text-[#F5F5F5]">{closeQual.sequence_context}</div>
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#D4AF37]/30 bg-[#D4AF37]/10 p-2.5 text-[11px] text-[#F4D675]">
                    {closeQual.composite_score_note} (composite_score_enabled: {String(closeQual.composite_score_enabled)})
                  </div>
                  <div className="space-y-1">
                    <div className="font-semibold text-[#20B486]">أدلة الإغلاق الداعمة:</div>
                    {closeQual.supporting_evidence.map((e, i) => <div key={i} className="text-[11px] text-[#9298A5]">• {e}</div>)}
                  </div>
                  {closeQual.contradictory_evidence.length > 0 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-[#E34D59]">أدلة الإغلاق المعارضة:</div>
                      {closeQual.contradictory_evidence.map((e, i) => <div key={i} className="text-[11px] text-[#9298A5]">• {e}</div>)}
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">06 · آلة حالة تسلسل الشموع (14-State Sequence Timeline)</h2>
              <p className="mb-3 text-xs text-[#9298A5]">تحولات حتمية موثقة من INITIALIZING وIMPULSE وCORRECTION وEXPANSION وCOMPRESSION وEXHAUSTION_CANDIDATE.</p>
              {seqLatest && (
                <div className="mb-3 rounded-lg border border-[#D4AF37]/30 bg-[#D4AF37]/10 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-en font-bold text-[#F4D675]">Current State: {seqLatest.state}</span>
                    <span className="font-mono-num text-[11px] text-[#9298A5]">Prev: {seqLatest.previous_state ?? 'NONE'}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#F5F5F5]">الأدلة الداعمة: {seqLatest.supporting_evidence.join(' · ')}</div>
                </div>
              )}
              <div className="max-h-[200px] space-y-1.5 overflow-auto">
                {state.sequences.slice(0, 14).map((s) => (
                  <div key={s.sequence_id} className="flex items-center justify-between rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-[11px]">
                    <span className="font-en font-semibold text-[#F5F5F5]">{s.previous_state ?? 'START'} → <span className="text-[#F4D675]">{s.state}</span></span>
                    <span className="font-mono-num text-[#9298A5]" dir="ltr">{s.transition_timestamp.slice(0, 19)}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {tab === 'PATTERNS_PA_BREAKOUT_07_10' && (
        <PatternsAndPriceActionTab
          state={state}
          latestReport={latestReport}
          selectedSeriesId={selectedSeriesId}
          h1SeriesId={h1SeriesId}
          h4SeriesId={h4SeriesId}
          busy={busy}
          runAction={runAction}
          setFeedback={setFeedback}
          setActiveReport={setActiveReport}
        />
      )}

      {tab === 'MTF_FALSE_EVIDENCE_11_13' && (
        <MtfAndEvidenceTab
          state={state}
          latestReport={latestReport}
          selectedSeriesId={selectedSeriesId}
          h1SeriesId={h1SeriesId}
          h4SeriesId={h4SeriesId}
          busy={busy}
          runAction={runAction}
          setFeedback={setFeedback}
          setActiveReport={setActiveReport}
        />
      )}

      {tab === 'QUANT_CAL_TRUTH_14_16' && (
        <QuantCalibrationAndTruthTab
          state={state}
          latestReport={latestReport}
          selectedSeriesId={selectedSeriesId}
          h1SeriesId={h1SeriesId}
          h4SeriesId={h4SeriesId}
          busy={busy}
          runAction={runAction}
          setFeedback={setFeedback}
          setActiveReport={setActiveReport}
        />
      )}

      {tab === 'REPORTS_MONITOR_REALITY_17_21' && (
        <ReportsIntegrationAndRealityTab
          state={state}
          latestReport={latestReport}
          selectedSeriesId={selectedSeriesId}
          h1SeriesId={h1SeriesId}
          h4SeriesId={h4SeriesId}
          busy={busy}
          runAction={runAction}
          setFeedback={setFeedback}
          setActiveReport={setActiveReport}
        />
      )}

      {tab === 'TESTS_GOV_SETTINGS_20_23' && (
        <GovernanceTestsAndSettingsTab
          state={state}
          latestReport={latestReport}
          selectedSeriesId={selectedSeriesId}
          h1SeriesId={h1SeriesId}
          h4SeriesId={h4SeriesId}
          busy={busy}
          runAction={runAction}
          setFeedback={setFeedback}
          setActiveReport={setActiveReport}
        />
      )}

      {/* Quick Live 24-Section Summary Strip when a report exists */}
      {latestReport && (
        <section className="rounded-xl border border-[#D4AF37]/30 bg-[#11141B] p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-[#F4D675]">
              آخر تقرير مؤسسي ذو 24 قسماً: {latestReport.analysis_id} · {latestReport.conclusion}
            </div>
            <span className="font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
              Hash: {latestReport.reproducibility_hash.slice(0, 20)}... · Authority: {latestReport.execution_authority}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-[#9298A5]">
            <span>القيود: {latestReport.limitations[0]}</span>
          </div>
        </section>
      )}
    </div>
  );
};
