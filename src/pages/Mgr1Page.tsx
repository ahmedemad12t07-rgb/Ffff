import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  Cpu,
  FileText,
  Globe,
  Layers,
  Play,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

type LifecycleStatus = 'NOT STARTED' | 'IN PROGRESS' | 'COMPLETED' | 'FAILED' | 'BLOCKED';

interface LifecycleStage {
  stage_key: string;
  title_ar: string;
  title_en: string;
  status: LifecycleStatus;
  details: string;
  updated_at: string;
}

interface SpecialistRow {
  specialist_id: string;
  name_en: string;
  name_ar: string;
  mission_ar: string;
  created_status: string;
  implementation_status: string;
  connection_status: string;
  data_requirement: string;
  data_status: string;
  test_status: string;
  last_run_at: string | null;
  last_output_json: string | null;
  notes: string;
}

interface EngineRow {
  engine_id: string;
  name_en: string;
  name_ar: string;
  purpose: string;
  implementation_status: string;
  data_dependency: string;
  last_run_at: string | null;
  last_result_summary: string | null;
}

interface IntelligenceReport {
  id: string;
  analysis_timestamp: string;
  data_source: string;
  data_quality_status: string;
  data_quality_details_json: string;
  h4_trend: string;
  h1_trend: string;
  m15_status: string;
  timeframe_conflict: string;
  market_structure: string;
  support_resistance_json: string;
  liquidity_zones_json: string;
  volatility_level: string;
  impactful_news: string;
  trading_session_status: string;
  primary_regime: string;
  secondary_factors_json: string;
  scenarios_json: string;
  supporting_evidence_json: string;
  uncertainty_factors_json: string;
  confidence_score: number;
  confidence_methodology: string;
  missing_information_json: string;
  intelligence_recommendation: string;
  sent_to_ceo: number;
  ceo_message_id: string | null;
  created_at: string;
}

interface DataQualityFrame {
  timeframe: string;
  available: boolean;
  status: string;
  source: string;
  isDemo: boolean;
  candlesCount: number;
  latestTimestampUtc: string | null;
  ageMinutes: number | null;
  isFresh: boolean;
  duplicateCount: number;
  missingGapCount: number;
  abnormalValuesCount: number;
  timezoneValid: boolean;
  issues: string[];
}

interface Mgr1State {
  lifecycleStages: LifecycleStage[];
  specialists: SpecialistRow[];
  engines: EngineRow[];
  reports: IntelligenceReport[];
  economicEvents: Array<{
    id: string;
    event_time_utc: string;
    currency: string;
    impact_level: string;
    title: string;
    source_name: string;
    is_live_feed: number;
    gold_impact_note: string;
  }>;
  macroSnapshot: {
    id: string;
    dxy_value: number | null;
    us10y_yield: number | null;
    inflation_note: string | null;
    monetary_policy_note: string | null;
    source_name: string;
    updated_at: string;
  } | null;
  collaborationLog: Array<{
    id: string;
    peer_id: string;
    direction: string;
    channel_status: string;
    channel_verified: number;
    subject: string;
    created_at: string;
  }>;
  tests: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;
  ceoDirectives: Array<{
    id: string;
    title: string;
    priority: string;
    status: string;
    verification_status: string;
    created_at: string;
  }>;
  dataQuality: {
    m15: DataQualityFrame;
    h1: DataQualityFrame;
    h4: DataQualityFrame;
  };
  managementReport: {
    requiredSpecialists: number;
    createdSpecialists: number;
    implementedSpecialists: number;
    connectedSpecialists: number;
    executedTests: number;
    passedTests: number;
    failedTests: number;
    currentIssues: string[];
    remainingTasks: string[];
  };
}

type Mgr1Tab = 'intelligence' | 'workforce' | 'feeds' | 'governance';

function statusTone(status: string): string {
  if (status === 'COMPLETED' || status === 'PASS' || status === 'VERIFIED_LIVE' || status === 'VERIFIED_CHANNEL') {
    return 'text-[#20B486]';
  }
  if (status === 'FAILED' || status === 'FAIL' || status === 'BLOCKED' || status === 'DATA UNAVAILABLE') {
    return 'text-[#E34D59]';
  }
  if (status === 'IN PROGRESS' || status === 'DEMO_ONLY' || status === 'CSV_HISTORICAL') {
    return 'text-[#F2A93B]';
  }
  return 'text-[#9298A5]';
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const Mgr1Page: React.FC = () => {
  const [state, setState] = useState<Mgr1State | null>(null);
  const [activeTab, setActiveTab] = useState<Mgr1Tab>('intelligence');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Economic News Form
  const [newsTitle, setNewsTitle] = useState('');
  const [newsImpact, setNewsImpact] = useState('HIGH');
  const [newsCurrency, setNewsCurrency] = useState('USD');
  const [newsNote, setNewsNote] = useState('');

  // Macro Snapshot Form
  const [dxyVal, setDxyVal] = useState('');
  const [us10yVal, setUs10yVal] = useState('');
  const [inflationNote, setInflationNote] = useState('');
  const [fedNote, setFedNote] = useState('');

  const loadState = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    try {
      const res = await apiRequest<Mgr1State>('/api/mgr1/state');
      setState(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل مركز MGR-001');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useAutonomousSync(() => loadState(true));

  const handleGenerateReport = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const rpt = await apiRequest<IntelligenceReport>('/api/mgr1/reports/generate', { method: 'POST' });
      setMsg(`تم توليد التقرير الاستخباراتي ذي الـ 18 بنداً (${rpt.id}) · التصنيف: ${rpt.primary_regime} · الثقة: ${rpt.confidence_score}/100`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل توليد التقرير الاستخباراتي');
    } finally {
      setBusy(false);
    }
  };

  const handleSendToCeo = async (reportId: string) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ messageId: string }>(`/api/mgr1/reports/${reportId}/send-to-ceo`, { method: 'POST' });
      setMsg(`تم إرسال التقرير ${reportId} بنجاح عبر القناة الفعلية إلى CEO-001 (معرف الرسالة: ${res.messageId}).`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال التقرير إلى الرئيس التنفيذي');
    } finally {
      setBusy(false);
    }
  };

  const handlePeerHandoff = async (peerId: 'MGR-002' | 'MGR-003' | 'MGR-004') => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const latestId = state?.reports[0]?.id ?? null;
      await apiRequest('/api/mgr1/collaborate', {
        method: 'POST',
        body: JSON.stringify({ peerId, reportId: latestId }),
      });
      setMsg(`تم توثيق حزمة التعاون المؤسسي للوحدة ${peerId} في سجل القناة.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل إرسال حزمة التعاون');
    } finally {
      setBusy(false);
    }
  };

  const handleRunTests = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ passedCount: number; totalCount: number }>('/api/mgr1/tests/run', { method: 'POST' });
      setMsg(`تم تشغيل الاختبارات الإلزامية الـ 15: نجح ${res.passedCount} / ${res.totalCount}.`);
      setActiveTab('governance');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تشغيل اختبارات MGR-001');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveMgr1 = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/mgr1/approve', { method: 'POST' });
      setMsg('تم تسجيل الاعتماد المؤسسي المستقل لـ MGR-001 بنجاح.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد MGR-001');
    } finally {
      setBusy(false);
    }
  };

  const handleLogNews = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/mgr1/news', {
        method: 'POST',
        body: JSON.stringify({ title: newsTitle, impactLevel: newsImpact, currency: newsCurrency, goldImpactNote: newsNote }),
      });
      setNewsTitle('');
      setNewsNote('');
      setMsg('تم توثيق الخبر الاقتصادي في قاعدة EMP-008.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تسجيل الخبر الاقتصادي');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMacro = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/mgr1/macro', {
        method: 'POST',
        body: JSON.stringify({
          dxyValue: dxyVal,
          us10yYield: us10yVal,
          inflationNote,
          monetaryPolicyNote: fedNote,
        }),
      });
      setMsg('تم تحديث اللقطة الكلية (DXY / US10Y) لـ EMP-009.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل حفظ البيانات الكلية');
    } finally {
      setBusy(false);
    }
  };

  const latestReport = state?.reports[0] ?? null;
  const srData = safeParseJson<{
    supports: number[];
    resistances: number[];
    supply: Array<{ top: number; bottom: number }>;
    demand: Array<{ top: number; bottom: number }>;
  }>(latestReport?.support_resistance_json, { supports: [], resistances: [], supply: [], demand: [] });
  const liqData = safeParseJson<{ buySide: number[]; sellSide: number[]; sweep: string }>(
    latestReport?.liquidity_zones_json,
    { buySide: [], sellSide: [], sweep: 'UNVERIFIED' }
  );
  const scenarios = safeParseJson<Array<{ name: string; condition: string; evidence?: string }>>(
    latestReport?.scenarios_json,
    []
  );
  const evidenceList = safeParseJson<string[]>(latestReport?.supporting_evidence_json, []);
  const uncertaintyList = safeParseJson<string[]>(latestReport?.uncertainty_factors_json, []);
  const missingList = safeParseJson<string[]>(latestReport?.missing_information_json, []);
  const secondaryFactors = safeParseJson<string[]>(latestReport?.secondary_factors_json, []);

  return (
    <div className="space-y-6">
      {/* Command Header */}
      <header className="luxury-surface rounded-2xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 text-xs text-[#9298A5]">
              <Compass className="h-4 w-4 text-[#D4AF37]" />
              <span className="font-en font-bold text-[#F4D675]">MGR-001 · DIRECTOR OF MARKET INTELLIGENCE</span>
              <span aria-hidden="true">·</span>
              <span className="font-en">XAUUSD (M15 / H1 / H4)</span>
              <span aria-hidden="true">·</span>
              <span>التبعية المباشرة: CEO-001</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">مدير استخبارات السوق والذهب — MGR-001</h1>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#9298A5]">
              وحدة استخباراتية مستقلة لتحليل الذهب عبر 8 عقول متخصصة و14 محركاً تحليلياً مع فحص جودة البيانات ومنع الاختلاق.
              ممنوع إصدار أوامر شراء أو بيع من هذا المدير؛ مخرجاته استخباراتية بحتة تُرفع إلى الرئيس التنفيذي CEO-001.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleGenerateReport}
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-60"
            >
              <FileText className="h-4 w-4" />
              <span>توليد تقرير 18 بنداً</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleRunTests}
              className="inline-flex items-center gap-2 rounded-lg border border-[#D4AF37]/50 bg-[#151922] px-4 py-2.5 text-xs font-semibold text-[#F4D675] hover:border-[#F4D675] disabled:opacity-60"
            >
              <Play className="h-4 w-4" />
              <span>تشغيل الـ 15 اختباراً</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleApproveMgr1}
              className="inline-flex items-center gap-2 rounded-lg border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-2.5 text-xs font-semibold text-[#20B486] hover:bg-[#20B486]/20 disabled:opacity-60"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>اعتماد مستقل</span>
            </button>
          </div>
        </div>

        {/* Section 11: 6 Separate Manager Lifecycle Stages */}
        <div className="mt-6 grid grid-cols-1 gap-3 border-t border-[#292E38] pt-5 sm:grid-cols-2 lg:grid-cols-6">
          {(state?.lifecycleStages ?? []).map((st) => (
            <div key={st.stage_key} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-en font-bold text-[#9298A5]">{st.stage_key}</span>
                <span className={`font-en font-bold ${statusTone(st.status)}`}>{st.status}</span>
              </div>
              <div className="mt-1.5 text-xs font-semibold text-[#F5F5F5]">{st.title_ar}</div>
              <p className="mt-1 text-[11px] leading-snug text-[#9298A5]">{st.details}</p>
            </div>
          ))}
        </div>
      </header>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-3 text-xs text-[#F4D675]">{msg}</div>}

      {/* Section Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[#292E38] bg-[#11141B] p-1.5">
        {[
          { id: 'intelligence', label: 'التقرير الاستخباراتي (18 بنداً) وجودة البيانات', icon: FileText },
          { id: 'workforce', label: 'العقول الـ 8 والمحركات الـ 14', icon: Cpu },
          { id: 'feeds', label: 'الأخبار والماكرو والتعاون المؤسسي', icon: Globe },
          { id: 'governance', label: 'التقرير الإداري والاختبارات الـ 15', icon: ClipboardCheck },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as Mgr1Tab)}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                active ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {loading && !state ? (
        <div className="h-64 animate-pulse rounded-2xl bg-[#11141B]" />
      ) : (
        <>
          {/* TAB 1: 18-Point Intelligence Report & 7-Item Data Quality System */}
          {activeTab === 'intelligence' && state && (
            <div className="space-y-6">
              {/* Data Quality Validation Matrix (M15 / H1 / H4) */}
              <section className="luxury-surface rounded-2xl p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-[#F5F5F5]">نظام التحقق من جودة البيانات (M15 / H1 / H4)</h2>
                  <span className="text-xs text-[#9298A5]">فحص المصدر · الحداثة · التكرار والنقص · القيم الشاذة · توقيت UTC · الحقيقي مقابل DEMO</span>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {[state.dataQuality.m15, state.dataQuality.h1, state.dataQuality.h4].map((q) => (
                    <div key={q.timeframe} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-en font-bold text-[#F4D675]">{q.timeframe} QUALITY GATE</span>
                        <span className={`font-en font-bold ${statusTone(q.status)}`}>{q.status}</span>
                      </div>
                      <div className="mt-3 space-y-1.5 text-xs text-[#9298A5]">
                        <div>المصدر: <span className="font-en text-[#F5F5F5]">{q.source}</span></div>
                        <div>عدد الشموع: <span className="font-mono-num text-[#F5F5F5]">{q.candlesCount}</span></div>
                        <div>الحداثة: <span className="font-mono-num text-[#F5F5F5]">{q.ageMinutes !== null ? `${q.ageMinutes} min` : 'UNAVAILABLE'}</span></div>
                        <div>مكرر / فجوات / شاذ: <span className="font-mono-num text-[#F5F5F5]">{q.duplicateCount} / {q.missingGapCount} / {q.abnormalValuesCount}</span></div>
                        <div>التصنيف: <span className="font-en text-[#F5F5F5]">{q.isDemo ? 'DEMO (غير حي)' : q.available ? 'REAL / HISTORICAL' : 'DATA UNAVAILABLE'}</span></div>
                      </div>
                      {q.issues.length > 0 && (
                        <ul className="mt-3 space-y-1 border-t border-[#292E38] pt-2 text-[11px] text-[#F2A93B]">
                          {q.issues.map((iss, idx) => (
                            <li key={idx}>• {iss}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {/* Latest 18-Point Intelligence Report */}
              <section className="luxury-surface rounded-2xl p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#292E38] pb-4">
                  <div>
                    <h2 className="text-base font-bold text-[#F5F5F5]">التقرير الاستخباراتي المنظم للرئيس التنفيذي (18 بنداً)</h2>
                    <p className="mt-0.5 text-xs text-[#9298A5]">
                      {latestReport ? `التقرير الأحدث: ${latestReport.id} · التصنيف: ${latestReport.primary_regime}` : 'لم يُولَّد أي تقرير استخباراتي بعد — اضغط "توليد تقرير 18 بنداً".'}
                    </p>
                  </div>
                  {latestReport && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSendToCeo(latestReport.id)}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-60"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{latestReport.sent_to_ceo ? 'إعادة إرسال إلى CEO-001' : 'إرسال التقرير إلى CEO-001'}</span>
                    </button>
                  )}
                </div>

                {!latestReport ? (
                  <p className="py-8 text-center text-xs text-[#9298A5]">لا توجد تقارير محفوظة حالياً.</p>
                ) : (
                  <div className="space-y-5">
                    {/* Headline Classification & Confidence */}
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                      <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                        <div className="text-[11px] text-[#9298A5]">تصنيف السوق (7 أنظمة رسمية)</div>
                        <div className="font-en mt-1 text-lg font-bold text-[#F4D675]">{latestReport.primary_regime}</div>
                        <div className="mt-1 text-[11px] text-[#9298A5]">
                          العوامل الثانوية: {secondaryFactors.length > 0 ? secondaryFactors.join(' · ') : 'لا يوجد'}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                        <div className="text-[11px] text-[#9298A5]">درجة الثقة وطريقة الحساب</div>
                        <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]">{latestReport.confidence_score} / 100</div>
                        <div className="mt-1 text-[11px] leading-relaxed text-[#9298A5]">{latestReport.confidence_methodology}</div>
                      </div>
                      <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                        <div className="text-[11px] text-[#9298A5]">التوصية الاستخباراتية للرئيس (بدون أمر تداول)</div>
                        <div className="mt-1 text-xs font-bold leading-relaxed text-[#20B486]">
                          {latestReport.intelligence_recommendation}
                        </div>
                        <div className="mt-1.5 text-[11px] text-[#9298A5]">
                          حالة الإرسال للرئيس: {latestReport.sent_to_ceo ? `مرسل (${latestReport.ceo_message_id})` : 'جاهز للإرسال'}
                        </div>
                      </div>
                    </div>

                    {/* All 18 Fields Grid */}
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {[
                        ['1. توقيت التحليل (UTC)', latestReport.analysis_timestamp],
                        ['2. مصدر البيانات', latestReport.data_source],
                        ['3. حالة جودة البيانات', latestReport.data_quality_status],
                        ['4. اتجاه H4', latestReport.h4_trend],
                        ['5. اتجاه H1', latestReport.h1_trend],
                        ['6. حالة M15', latestReport.m15_status],
                        ['7. بنية السوق وتعارض الأطر', `${latestReport.market_structure} | ${latestReport.timeframe_conflict}`],
                        ['8. مناطق الدعم والمقاومة', `S: ${srData.supports.join(', ') || 'غير متوفر'} · R: ${srData.resistances.join(', ') || 'غير متوفر'}`],
                        ['9. مناطق السيولة المحتملة', `BSL: ${liqData.buySide.join(', ') || 'N/A'} · SSL: ${liqData.sellSide.join(', ') || 'N/A'} (${liqData.sweep})`],
                        ['10. مستوى التقلب', latestReport.volatility_level],
                        ['11. الأخبار المؤثرة', latestReport.impactful_news],
                        ['12. حالة جلسة التداول', latestReport.trading_session_status],
                      ].map(([label, value]) => (
                        <div key={label} className="flex flex-col justify-between border-b border-[#292E38] pb-2.5 text-xs">
                          <span className="text-[#9298A5]">{label}</span>
                          <span className="mt-1 font-medium text-[#F5F5F5]">{value}</span>
                        </div>
                      ))}
                    </div>

                    {/* Items 13-17 */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                        <h3 className="text-xs font-bold text-[#F4D675]">13 & 14. السيناريوهات المحتملة والأدلة الداعمة</h3>
                        <div className="mt-2 space-y-2 text-xs">
                          {scenarios.map((sc, i) => (
                            <div key={i} className="border-b border-[#292E38] pb-2 last:border-none">
                              <div className="font-semibold text-[#F5F5F5]">{sc.name}</div>
                              <div className="text-[#9298A5]">الشرط: {sc.condition}</div>
                              {sc.evidence && <div className="text-[11px] text-[#D4AF37]">الدليل: {sc.evidence}</div>}
                            </div>
                          ))}
                        </div>
                        <ul className="mt-3 space-y-1 border-t border-[#292E38] pt-2 text-[11px] text-[#9298A5]">
                          {evidenceList.map((ev, idx) => (
                            <li key={idx}>• {ev}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                        <h3 className="text-xs font-bold text-[#F2A93B]">15 & 17. عوامل عدم اليقين والمعلومات الناقصة</h3>
                        <div className="mt-2 space-y-2 text-xs">
                          <div>
                            <div className="font-semibold text-[#F5F5F5]">عوامل عدم اليقين:</div>
                            {uncertaintyList.length === 0 ? (
                              <p className="text-[#9298A5]">لا توجد عوامل عدم يقين إضافية مسجلة.</p>
                            ) : (
                              <ul className="mt-1 space-y-1 text-[#F2A93B]">
                                {uncertaintyList.map((u, i) => (
                                  <li key={i}>• {u}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                          <div className="border-t border-[#292E38] pt-2">
                            <div className="font-semibold text-[#F5F5F5]">المعلومات الناقصة:</div>
                            {missingList.length === 0 ? (
                              <p className="text-[#20B486]">جميع حقول البيانات الأساسية متوفرة.</p>
                            ) : (
                              <ul className="mt-1 space-y-1 text-[#E34D59]">
                                {missingList.map((m, i) => (
                                  <li key={i}>• {m}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: 8 Independent Specialists & 14 Analysis Engines */}
          {activeTab === 'workforce' && state && (
            <div className="space-y-6">
              <section className="luxury-surface rounded-2xl p-6">
                <h2 className="mb-1 text-base font-bold text-[#F5F5F5]">العقول المتخصصة التابعة لـ MGR-001 (8 عقول مستقلة)</h2>
                <p className="mb-4 text-xs text-[#9298A5]">
                  لكل موظف سجل إنشاء، تنفيذ، اتصال، توفر بيانات، نتيجة اختبار، ومخرج حقيقي مستقل عن البقية.
                </p>

                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-[#292E38] text-[#9298A5]">
                      <tr>
                        <th className="py-2.5 pl-3">المعرف</th>
                        <th className="py-2.5 pl-3">التخصص والمهمة</th>
                        <th className="py-2.5 pl-3">الإنشاء</th>
                        <th className="py-2.5 pl-3">التنفيذ</th>
                        <th className="py-2.5 pl-3">الاتصال</th>
                        <th className="py-2.5 pl-3">البيانات</th>
                        <th className="py-2.5 pl-3">الاختبار</th>
                        <th className="py-2.5">الملاحظات والمصدر المطلوب</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {state.specialists.map((sp) => (
                        <tr key={sp.specialist_id} className="align-top">
                          <td className="font-mono-num py-3 pl-3 font-bold text-[#F4D675]">{sp.specialist_id}</td>
                          <td className="py-3 pl-3">
                            <div className="font-semibold text-[#F5F5F5]">{sp.name_ar}</div>
                            <div className="font-en text-[11px] text-[#9298A5]">{sp.name_en}</div>
                            <div className="mt-0.5 text-[11px] text-[#9298A5]">{sp.mission_ar}</div>
                          </td>
                          <td className={`font-en py-3 pl-3 font-semibold ${statusTone(sp.created_status)}`}>{sp.created_status}</td>
                          <td className={`font-en py-3 pl-3 font-semibold ${statusTone(sp.implementation_status)}`}>{sp.implementation_status}</td>
                          <td className={`font-en py-3 pl-3 font-semibold ${statusTone(sp.connection_status)}`}>{sp.connection_status}</td>
                          <td className={`font-en py-3 pl-3 font-semibold ${statusTone(sp.data_status)}`}>{sp.data_status}</td>
                          <td className={`font-en py-3 pl-3 font-semibold ${statusTone(sp.test_status)}`}>{sp.test_status}</td>
                          <td className="py-3 text-[11px] text-[#9298A5]">
                            <div>{sp.notes}</div>
                            <div className="mt-0.5 text-[#D4AF37]">المتطلب: {sp.data_requirement}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="luxury-surface rounded-2xl p-6">
                <h2 className="mb-1 text-base font-bold text-[#F5F5F5]">محركات التحليل الداخلية (14 محركاً)</h2>
                <p className="mb-4 text-xs text-[#9298A5]">المحركات التنفيذية الداخلية العاملة داخل مدير استخبارات السوق.</p>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {state.engines.map((eng) => (
                    <div key={eng.engine_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono-num font-bold text-[#F4D675]">{eng.engine_id}</span>
                        <span className={`font-en font-bold ${statusTone(eng.implementation_status)}`}>{eng.implementation_status}</span>
                      </div>
                      <div className="mt-1.5 text-xs font-bold text-[#F5F5F5]">{eng.name_ar}</div>
                      <div className="font-en text-[11px] text-[#9298A5]">{eng.name_en}</div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-[#9298A5]">{eng.purpose}</p>
                      <div className="mt-2 border-t border-[#292E38] pt-2 text-[10px] text-[#9298A5]">
                        الاعتماد: <span className="text-[#D4AF37]">{eng.data_dependency}</span>
                        {eng.last_result_summary && <div className="mt-1 text-[#20B486]">{eng.last_result_summary}</div>}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}

          {/* TAB 3: Economic News, Gold Macro & Institutional Collaboration */}
          {activeTab === 'feeds' && state && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Economic News Form & Log (EMP-008) */}
                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="text-base font-bold text-[#F5F5F5]">استخبارات الأخبار الاقتصادية · EMP-008</h2>
                  <p className="mt-1 text-xs text-[#9298A5]">
                    لا يوجد مزود أخبار حي تلقائي متصل حالياً؛ يمكنك تسجيل الأحداث الاقتصادية الموثقة يدوياً لتحليل أثرها على الذهب.
                  </p>

                  <form onSubmit={handleLogNews} className="mt-4 space-y-3">
                    <input
                      type="text"
                      required
                      value={newsTitle}
                      onChange={(e) => setNewsTitle(e.target.value)}
                      placeholder="مثال: US CPI MoM أو قرار الفائدة الفيدرالي"
                      className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={newsImpact}
                        onChange={(e) => setNewsImpact(e.target.value)}
                        className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                      >
                        <option value="HIGH">HIGH IMPACT</option>
                        <option value="CRITICAL">CRITICAL IMPACT</option>
                        <option value="MEDIUM">MEDIUM IMPACT</option>
                        <option value="LOW">LOW IMPACT</option>
                      </select>
                      <input
                        type="text"
                        value={newsCurrency}
                        onChange={(e) => setNewsCurrency(e.target.value)}
                        placeholder="USD"
                        className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                      />
                    </div>
                    <input
                      type="text"
                      required
                      value={newsNote}
                      onChange={(e) => setNewsNote(e.target.value)}
                      placeholder="الأثر المحتمل على XAUUSD (تذبذب / ضغط صاعد أو هابط)"
                      className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
                    >
                      توثيق حدث اقتصادي
                    </button>
                  </form>

                  <div className="mt-5 space-y-2 border-t border-[#292E38] pt-4 text-xs">
                    {state.economicEvents.length === 0 ? (
                      <p className="text-[#9298A5]">DATA UNAVAILABLE — لا توجد أحداث مسجلة.</p>
                    ) : (
                      state.economicEvents.map((ev) => (
                        <div key={ev.id} className="flex items-center justify-between border-b border-[#292E38] pb-2">
                          <div>
                            <div className="font-semibold text-[#F5F5F5]">{ev.title}</div>
                            <div className="text-[11px] text-[#9298A5]">{ev.gold_impact_note}</div>
                          </div>
                          <span className="font-en text-[11px] font-bold text-[#F2A93B]">{ev.impact_level}</span>
                        </div>
                      ))
                    )}
                  </div>
                </section>

                {/* Gold Macro Snapshot Form (EMP-009) */}
                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="text-base font-bold text-[#F5F5F5]">محلل الاقتصاد الكلي للذهب · EMP-009</h2>
                  <p className="mt-1 text-xs text-[#9298A5]">
                    تحديث بيانات مؤشر الدولار DXY وعوائد US10Y والتضخم لتقييم البيئة الكلية للذهب دون تخمين.
                  </p>

                  <form onSubmit={handleSaveMacro} className="mt-4 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <input
                        type="number"
                        step="0.01"
                        value={dxyVal}
                        onChange={(e) => setDxyVal(e.target.value)}
                        placeholder="DXY (مثال: 104.25)"
                        className="font-mono-num rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                      />
                      <input
                        type="number"
                        step="0.01"
                        value={us10yVal}
                        onChange={(e) => setUs10yVal(e.target.value)}
                        placeholder="US10Y % (مثال: 4.18)"
                        className="font-mono-num rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                      />
                    </div>
                    <input
                      type="text"
                      value={inflationNote}
                      onChange={(e) => setInflationNote(e.target.value)}
                      placeholder="ملاحظة التضخم (CPI / PCE)"
                      className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                    />
                    <input
                      type="text"
                      value={fedNote}
                      onChange={(e) => setFedNote(e.target.value)}
                      placeholder="موقف السياسة النقدية والفائدة"
                      className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
                    >
                      حفظ اللقطة الكلية
                    </button>
                  </form>

                  <div className="mt-5 rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                    {!state.macroSnapshot ? (
                      <div className="text-[#E34D59]">DATA UNAVAILABLE — لم يتم تزويد لقطة DXY أو US10Y بعد.</div>
                    ) : (
                      <div className="space-y-1 text-[#9298A5]">
                        <div>DXY: <span className="font-mono-num text-[#F4D675]">{state.macroSnapshot.dxy_value ?? 'N/A'}</span> · US10Y: <span className="font-mono-num text-[#F4D675]">{state.macroSnapshot.us10y_yield ?? 'N/A'}%</span></div>
                        <div>التضخم: <span className="text-[#F5F5F5]">{state.macroSnapshot.inflation_note || 'غير مدخل'}</span></div>
                        <div>السياسة النقدية: <span className="text-[#F5F5F5]">{state.macroSnapshot.monetary_policy_note || 'غير مدخل'}</span></div>
                      </div>
                    )}
                  </div>
                </section>
              </div>

              {/* Institutional Collaboration Channels */}
              <section className="luxury-surface rounded-2xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-[#F5F5F5]">نظام التعاون المؤسسي (CEO-001 / MGR-002 / MGR-003 / MGR-004)</h2>
                    <p className="mt-1 text-xs text-[#9298A5]">
                      تُوثّق القناة مع CEO-001 بعد الإرسال الفعلي، بينما تُسجل حزم المديرين الآخرين بصدق كحزم جاهزة بانتظار استكمال تأسيسهم المستقل.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(['MGR-002', 'MGR-003', 'MGR-004'] as const).map((peer) => (
                      <button
                        key={peer}
                        type="button"
                        disabled={busy}
                        onClick={() => handlePeerHandoff(peer)}
                        className="font-en rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37]"
                      >
                        مشاركة حزمة مع {peer}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-[#292E38] text-[#9298A5]">
                      <tr>
                        <th className="py-2">المعرف</th>
                        <th className="py-2">الطرف</th>
                        <th className="py-2">الموضوع</th>
                        <th className="py-2">حالة القناة</th>
                        <th className="py-2">التوقيت</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {state.collaborationLog.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-4 text-center text-[#9298A5]">لا توجد مراسلات تعاون مسجلة بعد.</td>
                        </tr>
                      ) : (
                        state.collaborationLog.map((c) => (
                          <tr key={c.id}>
                            <td className="font-mono-num py-2.5 text-[#F4D675]">{c.id}</td>
                            <td className="font-en py-2.5 font-semibold">{c.peer_id}</td>
                            <td className="py-2.5">{c.subject}</td>
                            <td className={`font-en py-2.5 font-semibold ${statusTone(c.channel_status)}`}>{c.channel_status}</td>
                            <td className="font-mono-num py-2.5 text-[#9298A5]">{c.created_at.slice(0, 19).replace('T', ' ')}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: Management Report (Section 12) & 15 Mandatory Tests (Section 10) */}
          {activeTab === 'governance' && state && (
            <div className="space-y-6">
              {/* Section 12 Management Report */}
              <section className="luxury-surface rounded-2xl p-6">
                <h2 className="mb-4 text-base font-bold text-[#F5F5F5]">التقرير الإداري لمدير استخبارات السوق (MGR-001)</h2>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                  {[
                    ['الموظفون المطلوبون', state.managementReport.requiredSpecialists],
                    ['المُنشأون فعلياً', state.managementReport.createdSpecialists],
                    ['المكتمل تنفيذهم', state.managementReport.implementedSpecialists],
                    ['المرتبطون فعلياً', state.managementReport.connectedSpecialists],
                    ['الاختبارات المنفذة', `${state.managementReport.executedTests} / 15`],
                    ['ناجح / فاشل', `${state.managementReport.passedTests} / ${state.managementReport.failedTests}`],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                      <div className="text-[11px] text-[#9298A5]">{k}</div>
                      <div className="font-mono-num mt-1 text-xl font-bold text-[#F4D675]">{v}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#F2A93B]">
                      <AlertTriangle className="h-4 w-4" />
                      <span>المشكلات الحالية</span>
                    </div>
                    <ul className="mt-2 space-y-1 text-xs text-[#9298A5]">
                      {state.managementReport.currentIssues.length === 0 ? (
                        <li className="text-[#20B486]">لا توجد مشكلات حرجة مسجلة.</li>
                      ) : (
                        state.managementReport.currentIssues.map((i, idx) => <li key={idx}>• {i}</li>)
                      )}
                    </ul>
                  </div>
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#D4AF37]">
                      <Layers className="h-4 w-4" />
                      <span>المهام المتبقية</span>
                    </div>
                    <ul className="mt-2 space-y-1 text-xs text-[#9298A5]">
                      {state.managementReport.remainingTasks.map((t, idx) => (
                        <li key={idx}>• {t}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </section>

              {/* Section 10 Mandatory 15 Tests */}
              <section className="luxury-surface rounded-2xl p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-[#F5F5F5]">سجل الاختبارات الإلزامية الـ 15 (MGR1-TEST-001 .. 015)</h2>
                    <p className="text-xs text-[#9298A5]">تبدأ جميعها بـ NOT_RUN ولا تُعد PASS إلا بعد تشغيل فعلي وتوثيق الدليل.</p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRunTests}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>تشغيل الاختبارات الآن</span>
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-[#292E38] text-[#9298A5]">
                      <tr>
                        <th className="py-2 pl-3">الاختبار</th>
                        <th className="py-2 pl-3">النتيجة المتوقعة</th>
                        <th className="py-2 pl-3">النتيجة الفعلية والدليل</th>
                        <th className="py-2">الحالة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {state.tests.map((t) => (
                        <tr key={t.test_id} className="align-top">
                          <td className="py-3 pl-3">
                            <div className="font-mono-num font-bold text-[#F4D675]">{t.test_id}</div>
                            <div className="font-semibold text-[#F5F5F5]">{t.title}</div>
                          </td>
                          <td className="py-3 pl-3 text-[#9298A5]">{t.expected_result}</td>
                          <td className="py-3 pl-3">
                            <div className="text-[#F5F5F5]">{t.actual_result}</div>
                            <div className="mt-0.5 text-[11px] text-[#9298A5]">{t.evidence}</div>
                          </td>
                          <td className={`font-en py-3 font-bold ${statusTone(t.pass_or_fail)}`}>{t.pass_or_fail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
};
