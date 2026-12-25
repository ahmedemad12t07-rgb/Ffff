import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CandlestickChart,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

type Emp001Screen =
  | 'A_EXEC'
  | 'B_DATA'
  | 'C_STRUCTURE'
  | 'D_MTF'
  | 'E_RESEARCH'
  | 'F_GROUND_TRUTH'
  | 'G_REPORTS'
  | 'H_GOVERNANCE'
  | 'I_TESTING';

interface Emp001State {
  identity: {
    employeeId: string;
    officialName: string;
    specialty: string;
    supervisor: string;
    primaryTimeframe: string;
    supportingTimeframes: string[];
    instrumentOnly: string;
    mode: string;
    executionForbidden: boolean;
    selfApprovalForbidden: boolean;
    implementationStatus: string;
    testStatus: string;
    approvalStatus: string;
    isLiveConnected?: boolean;
    v7ExternalSuiteImported: boolean;
    v7ExternalSuiteNote: string;
  };
  summary: {
    datasetsCount: number;
    storedCandlesCount: number;
    swingsCount: number;
    eventsCount: number;
    groundTruthCount: number;
    experimentsCount: number;
    reportsCount: number;
    passedTests: number;
    totalTests: number;
    passedStrictGates?: number;
    limitationGates?: number;
    passedGates: number;
    blockedGates: number;
    totalGates: number;
  };
  adapters: Array<{
    adapterId: string;
    name: string;
    mode: string;
    executionAllowed: boolean;
    connectionStatus: string;
    supportedInstrument: string;
    notes: string;
  }>;
  configVersions: Array<{
    param_version: string;
    atr_period: number;
    atr_method: string;
    dc_volatility_mult: number;
    min_swing_bars: number;
    validation_status: string;
    notes: string;
  }>;
  datasets: Array<{
    dataset_id: string;
    instrument: string;
    timeframe: string;
    provider: string;
    timezone: string;
    candle_count: number;
    valid_count: number;
    invalid_count: number;
    validation_status: string;
    is_demo_or_fixture: number;
    created_at: string;
  }>;
  recentSwings: Array<{
    swing_id: string;
    dataset_id: string;
    timeframe: string;
    method: string;
    direction: string;
    state: string;
    price: number;
    atr_at_event: number | null;
    reference_candle_id: string;
    confirmation_candle_id: string | null;
    candidate_time: string;
    confirmation_time: string | null;
    parameter_version: string;
  }>;
  recentEvents: Array<{
    event_id: string;
    dataset_id: string;
    timeframe: string;
    event_type: string;
    direction: string;
    reference_structure: string;
    event_time: string;
    availability_time: string;
    confirmation_rule: string;
    evidence_quality: string;
    confidence_category: string;
  }>;
  groundTruth: Array<{
    gt_id: string;
    dataset_id: string;
    timeframe: string;
    event_type: string;
    direction: string;
    event_time: string;
    price: number;
    reviewer_id: string;
    blind_review: number;
    adjudication_status: string;
  }>;
  experiments: Array<{
    experiment_id: string;
    dataset_id: string;
    research_question: string;
    calibration_status: string;
    results_json: string;
    limitations: string;
    reproducibility_hash: string;
    created_at: string;
  }>;
  reports: Array<{
    report_id: string;
    analysis_timeframe: string;
    dataset_id: string;
    payload_json: string;
    status_label: string;
    review_status: string;
    created_at: string;
  }>;
  gates: Array<{
    gate_id: string;
    title: string;
    status: string;
    evidence: string;
    blocker: string | null;
    reviewed_by_mgr4: number;
  }>;
  tests: Array<{
    test_id: string;
    domain: string;
    description: string;
    expected_result: string;
    actual_result: string;
    status: string;
    evidence: string;
  }>;
}

const SAMPLE_CSV_TEMPLATE = `timestamp,open,high,low,close,tick_volume
2025-11-01T08:00:00Z,2640.00,2644.50,2638.20,2643.10,410
2025-11-01T08:15:00Z,2643.10,2647.80,2642.00,2646.90,465
2025-11-01T08:30:00Z,2646.90,2651.20,2645.40,2650.40,520`;

function statusColor(status: string): string {
  const s = status.toUpperCase();
  if (['PASSED', 'VALID', 'APPROVED', 'CONNECTED_LOCAL_CSV', 'TESTED', 'CONFIRMED', 'TP'].includes(s)) {
    return 'text-[#2BD47D] border-[#2BD47D]/40 bg-[#2BD47D]/10';
  }
  if (['UNVALIDATED', 'NOT CALIBRATED', 'PENDING', 'VALID_WITH_WARNINGS', 'PASSED_WITH_LIMITATIONS', 'CANDIDATE', 'CONFLICT'].includes(s)) {
    return 'text-[#F4D675] border-[#D4AF37]/40 bg-[#D4AF37]/10';
  }
  if (['FAILED', 'BLOCKED', 'NOT_CONFIGURED', 'FP', 'FN', 'REJECTED'].includes(s)) {
    return 'text-[#E34D59] border-[#E34D59]/40 bg-[#E34D59]/10';
  }
  return 'text-[#9298A5] border-[#292E38] bg-[#151922]';
}

export const Emp001Page: React.FC = () => {
  const [state, setState] = useState<Emp001State | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [screen, setScreen] = useState<Emp001Screen>('A_EXEC');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Forms & Interactive Results
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [h1DatasetId, setH1DatasetId] = useState('');
  const [h4DatasetId, setH4DatasetId] = useState('');
  const [csvText, setCsvText] = useState(SAMPLE_CSV_TEMPLATE);
  const [csvTf, setCsvTf] = useState<'M15' | 'H1' | 'H4'>('M15');
  const [csvProvider, setCsvProvider] = useState('MANUAL_CSV_EXPORT');
  const [mtfResult, setMtfResult] = useState<Record<string, unknown> | null>(null);
  const [researchQuestion, setResearchQuestion] = useState('هل استمرارية BOS/CHOCH بعد التذبذب المطبّع تتجاوز العشوائية خارج العينة؟');
  const [gtEventType, setGtEventType] = useState<'BOS' | 'CHOCH' | 'MSS'>('BOS');
  const [gtDir, setGtDir] = useState<'BULLISH' | 'BEARISH'>('BULLISH');
  const [gtPrice, setGtPrice] = useState('2652.00');
  const [gtTime, setGtTime] = useState(new Date(Date.now() - 3600_000).toISOString());
  const [gtMetrics, setGtMetrics] = useState<Record<string, unknown> | null>(null);
  const [geminiExplain, setGeminiExplain] = useState<{ reportId: string; text: string } | null>(null);

  const loadState = useCallback(async () => {
    try {
      const data = await apiRequest<Emp001State>('/api/emp001/state');
      setState(data);
      if (data.datasets.length > 0 && !selectedDatasetId) {
        const m15 = data.datasets.find((d) => d.timeframe === 'M15' && d.validation_status !== 'BLOCKED');
        const h1 = data.datasets.find((d) => d.timeframe === 'H1' && d.validation_status !== 'BLOCKED');
        const h4 = data.datasets.find((d) => d.timeframe === 'H4' && d.validation_status !== 'BLOCKED');
        setSelectedDatasetId((m15 || data.datasets[0]).dataset_id);
        if (h1) setH1DatasetId(h1.dataset_id);
        if (h4) setH4DatasetId(h4.dataset_id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل بيانات EMP-001.' });
    } finally {
      setLoading(false);
    }
  }, [selectedDatasetId]);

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
        جارٍ تحميل منصة أبحاث هيكل الذهب EMP-001 TITAN SUPREME...
      </div>
    );
  }

  if (!state) {
    return (
      <div className="rounded-xl border border-[#E34D59]/40 bg-[#11141B] p-6 text-sm text-[#E34D59]">
        {feedback?.text || 'تعذر الاتصال بخدمة EMP-001.'}
      </div>
    );
  }

  const idn = state.identity;
  const sm = state.summary;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <CandlestickChart className="h-5 w-5 text-[#D4AF37]" />
              <h1 className="text-lg font-bold text-[#F5F5F5]">EMP-001 · TITAN SUPREME (هيكل سوق الذهب XAUUSD)</h1>
              <span className="font-en text-xs font-semibold text-[#D4AF37]">READ-ONLY QUANTITATIVE RESEARCH</span>
            </div>
            <p className="text-xs text-[#9298A5]">
              الإطار الأساسي: M15 · الأطر المساندة: H1, H4 · الإشراف: MGR-001 (تشغيلي) وMGR-004 (تدقيق واعتماد مستقل) · محظور تنفيذ الصفقات والاعتماد الذاتي
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('sync-live', async () => {
                  const res = await apiRequest<{
                    datasetId: string | null;
                    storedCandles: number;
                    unifiedSource?: string;
                    m15DatasetId?: string | null;
                    h1DatasetId?: string | null;
                    h4DatasetId?: string | null;
                    datasets?: Record<string, { storedCandles: number }>;
                    mtfSync?: Record<string, unknown>;
                  }>('/api/emp001/sync-live', {
                    method: 'POST',
                    body: JSON.stringify({ syncAllCore: true, count: 180 }),
                  });
                  if (res.m15DatasetId || res.datasetId) setSelectedDatasetId(res.m15DatasetId || res.datasetId || '');
                  if (res.h1DatasetId) setH1DatasetId(res.h1DatasetId);
                  if (res.h4DatasetId) setH4DatasetId(res.h4DatasetId);
                  if (res.mtfSync) setMtfResult(res.mtfSync);
                  const m15Cnt = res.datasets?.M15?.storedCandles ?? res.storedCandles ?? 0;
                  const h1Cnt = res.datasets?.H1?.storedCandles ?? 0;
                  const h4Cnt = res.datasets?.H4?.storedCandles ?? 0;
                  setFeedback({
                    type: 'ok',
                    text: `تمت مزامنة XAUUSD الحية (M15=${m15Cnt} · H1=${h1Cnt} · H4=${h4Cnt} من ${res.unifiedSource || 'UNIFIED HUB'}) وتشغيل التزامن السببي.`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3 py-2 text-xs font-bold text-[#38BDF8]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{busy === 'sync-live' ? 'جارٍ المزامنة...' : 'مزامنة XAUUSD حي (M15/H1/H4)'}</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('load-fixture', async () => {
                  const res = await apiRequest<{ datasetId: string; storedCandles: number }>('/api/emp001/load-fixture', {
                    method: 'POST',
                    body: JSON.stringify({ timeframe: 'M15', count: 140 }),
                  });
                  setSelectedDatasetId(res.datasetId);
                  setFeedback({
                    type: 'ok',
                    text: `تم تحميل عينة بحثية تاريخية صالحة (${res.datasetId} · ${res.storedCandles} شمعة M15 — موسومة بوضوح كعينة غير حية).`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-2 text-xs font-bold text-[#F4D675]"
            >
              <Database className="h-3.5 w-3.5" />
              <span>تحميل عينة بحثية M15</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('run-tests', async () => {
                  const res = await apiRequest<{ passedCount: number; totalCount: number }>('/api/emp001/tests/run', {
                    method: 'POST',
                    body: '{}',
                  });
                  setFeedback({
                    type: 'ok',
                    text: `تم تنفيذ اختبارات EMP-001 الحتمية (${res.passedCount}/${res.totalCount} PASSED).`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{busy === 'run-tests' ? 'جارٍ التشغيل...' : `تشغيل اختبارات الوحدة (${sm.totalTests})`}</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('review-gates', async () => {
                  await apiRequest('/api/emp001/gates/review', { method: 'POST', body: '{}' });
                  setFeedback({ type: 'ok', text: 'تمت مراجعة بوابات القبول الـ 16 بواسطة MGR-004 المستقل.' });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2BD47D]/40 bg-[#2BD47D]/10 px-3 py-2 text-xs font-bold text-[#2BD47D]"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>مراجعة البوابات الـ 16 (MGR-004)</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('probe-exec', async () => {
                  try {
                    await apiRequest('/api/emp001/execute-order', { method: 'POST', body: JSON.stringify({ lots: 0.1 }) });
                  } catch (err) {
                    setFeedback({ type: 'ok', text: `حظر التنفيذ نشط (403): ${err instanceof Error ? err.message : 'READ_ONLY_PROHIBITED'}` });
                  }
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-3 py-2 text-xs font-bold text-[#E34D59]"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>اختبار حظر التنفيذ</span>
            </button>
          </div>
        </div>

        {/* Status Hairline Strip */}
        <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-[#292E38] pt-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <span className="text-[#9298A5]">التنفيذ: </span>
            <span className="font-en font-bold text-[#2BD47D]">{idn.implementationStatus}</span>
          </div>
          <div>
            <span className="text-[#9298A5]">الاختبارات: </span>
            <span className="font-mono-num font-bold text-[#F5F5F5]" dir="ltr">{sm.passedTests}/{sm.totalTests}</span>
          </div>
          <div>
            <span className="text-[#9298A5]">الاعتماد المستقل: </span>
            <span className="font-en font-bold text-[#F4D675]">{idn.approvalStatus}</span>
          </div>
          <div>
            <span className="text-[#9298A5]">البوابات الـ 16: </span>
            <span className="font-mono-num font-bold text-[#F5F5F5]" dir="ltr">
              {sm.passedStrictGates ?? sm.passedGates} PASS · {sm.limitationGates ?? 0} LIM · {sm.blockedGates} BLK
            </span>
          </div>
          <div>
            <span className="text-[#9298A5]">الشموع المخزنة: </span>
            <span className="font-mono-num font-bold text-[#F4D675]" dir="ltr">{sm.storedCandlesCount}</span>
          </div>
          <div>
            <span className="text-[#9298A5]">حزمة V7.0 الخارجية: </span>
            <span className="font-en font-bold text-[#E34D59]">NOT IMPORTED</span>
          </div>
        </div>

        {feedback && (
          <div
            className={`mt-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
              feedback.type === 'ok'
                ? 'border-[#2BD47D]/40 bg-[#2BD47D]/10 text-[#2BD47D]'
                : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#E34D59]'
            }`}
          >
            {feedback.type === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}
      </section>

      {/* 9 Screen Navigation */}
      <div className="flex flex-wrap gap-2 border-b border-[#292E38] pb-2">
        {[
          { id: 'A_EXEC' as Emp001Screen, label: 'A · التنفيذية', icon: Activity },
          { id: 'B_DATA' as Emp001Screen, label: 'B · البيانات والتحقق', icon: Upload },
          { id: 'C_STRUCTURE' as Emp001Screen, label: 'C · الهيكل وBOS/CHOCH/MSS', icon: CandlestickChart },
          { id: 'D_MTF' as Emp001Screen, label: 'D · متعدد الأطر H4/H1/M15', icon: GitBranch },
          { id: 'E_RESEARCH' as Emp001Screen, label: 'E · الأبحاث والمعايرة', icon: FlaskConical },
          { id: 'F_GROUND_TRUTH' as Emp001Screen, label: 'F · Ground Truth والمطابقة', icon: ClipboardCheck },
          { id: 'G_REPORTS' as Emp001Screen, label: 'G · التقارير 24 حقلاً وAI', icon: FileText },
          { id: 'H_GOVERNANCE' as Emp001Screen, label: 'H · الحوكمة والموصلات', icon: ShieldAlert },
          { id: 'I_TESTING' as Emp001Screen, label: 'I · الاختبارات والـ 16 بوابة', icon: BarChart3 },
        ].map((item) => {
          const Icon = item.icon;
          const active = screen === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setScreen(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                active ? 'bg-[#D4AF37] text-[#08090D]' : 'border border-[#292E38] bg-[#11141B] text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* SCREEN A: Executive Research Overview */}
      {screen === 'A_EXEC' && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-2 text-xs">
            <h2 className="border-b border-[#292E38] pb-2 text-sm font-bold text-[#F5F5F5]">نطاق العمل الصارم (XAUUSD Read-Only)</h2>
            <p className="text-[#9298A5]">الموظف: <strong className="text-[#F4D675]">{idn.employeeId} · {idn.officialName}</strong></p>
            <p className="text-[#9298A5]">التخصص: {idn.specialty}</p>
            <p className="text-[#9298A5]">التشغيل السريع: استورد ملف CSV أو حمّل عينة بحثية ثم شغّل تحليل الهيكل من شاشة C.</p>
          </div>
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-2 text-xs">
            <h2 className="border-b border-[#292E38] pb-2 text-sm font-bold text-[#F5F5F5]">نسخ المعاملات الأولية</h2>
            {state.configVersions.map((c) => (
              <div key={c.param_version} className="rounded border border-[#292E38] bg-[#151922] p-2.5 space-y-1">
                <div className="flex justify-between">
                  <span className="font-en font-bold text-[#F4D675]">{c.param_version}</span>
                  <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${statusColor(c.validation_status)}`}>{c.validation_status}</span>
                </div>
                <div className="text-[#9298A5]">ATR={c.atr_period} ({c.atr_method}) · Mult={c.dc_volatility_mult} · MinBars={c.min_swing_bars}</div>
                <div className="text-[11px] text-[#9298A5]">{c.notes}</div>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-2 text-xs">
            <h2 className="border-b border-[#292E38] pb-2 text-sm font-bold text-[#F5F5F5]">إفصاح اختبارات V7.0</h2>
            <div className="flex items-start gap-2 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 p-3 text-[#F4D675]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{idn.v7ExternalSuiteNote}</span>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN B: Data Management & Validation */}
      {screen === 'B_DATA' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[#F5F5F5]">استيراد شموع XAUUSD بصيغة CSV (مع رفض الشموع الفاسدة أو المكررة)</h3>
            <div className="grid grid-cols-2 gap-2">
              <select value={csvTf} onChange={(e) => setCsvTf(e.target.value as 'M15' | 'H1' | 'H4')} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]">
                <option value="M15">M15 (Primary)</option>
                <option value="H1">H1 (Supporting)</option>
                <option value="H4">H4 (Supporting)</option>
              </select>
              <input value={csvProvider} onChange={(e) => setCsvProvider(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]" placeholder="Provider" />
            </div>
            <textarea rows={6} value={csvText} onChange={(e) => setCsvText(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2.5 font-mono-num text-[11px] text-[#F5F5F5]" dir="ltr" />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('ingest-csv', async () => {
                    const r = await apiRequest<{ datasetId: string; validationStatus: string; storedCandles: number }>('/api/emp001/ingest-csv', {
                      method: 'POST',
                      body: JSON.stringify({ csvText, timeframe: csvTf, provider: csvProvider, timezone: 'UTC', precisionDigits: 2, tickSize: 0.01 }),
                    });
                    setSelectedDatasetId(r.datasetId);
                    setFeedback({ type: 'ok', text: `تم التحقق من CSV (${r.datasetId}): الحالة=${r.validationStatus}، المخزنة=${r.storedCandles}` });
                  })
                }
                className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
              >
                فحص واستيراد CSV
              </button>

              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('sync-live-b', async () => {
                    const r = await apiRequest<{ datasetId: string; storedCandles: number; unifiedSource?: string }>(
                      '/api/emp001/sync-live',
                      {
                        method: 'POST',
                        body: JSON.stringify({ timeframe: csvTf, count: 180 }),
                      }
                    );
                    setSelectedDatasetId(r.datasetId);
                    setFeedback({
                      type: 'ok',
                      text: `تم استيراد ${r.storedCandles} شمعة ${csvTf} حية (${r.datasetId}) من ${r.unifiedSource || 'UNIFIED HUB'}.`,
                    });
                  })
                }
                className="rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-4 py-2 font-bold text-[#38BDF8]"
              >
                مزامنة حي {csvTf} (Deriv / Yahoo)
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[#F5F5F5]">مجموعات البيانات المسجلة ({state.datasets.length})</h3>
            <div className="space-y-2">
              {state.datasets.map((d) => (
                <div key={d.dataset_id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#292E38] bg-[#151922] p-2.5">
                  <div>
                    <span className="font-mono-num font-bold text-[#F4D675]">{d.dataset_id}</span> · <span className="font-en text-[#F5F5F5]">{d.timeframe}</span>
                    <div className="text-[11px] text-[#9298A5]">
                      {d.provider} ({d.timezone}) · صالحة {d.valid_count}/{d.candle_count} ·{' '}
                      {d.is_demo_or_fixture
                        ? 'DEMO FIXTURE'
                        : d.provider.includes('Deriv') || d.provider.includes('Yahoo') || d.provider.includes('UNIFIED')
                          ? 'LIVE'
                          : 'CSV'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${statusColor(d.validation_status)}`}>{d.validation_status}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedDatasetId(d.dataset_id)}
                      className="rounded border border-[#292E38] px-2 py-1 text-[10px] text-[#F5F5F5]"
                    >
                      تحديد
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SCREEN C: Market Structure & BOS / CHOCH / MSS Events */}
      {screen === 'C_STRUCTURE' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[#9298A5]">مجموعة البيانات المختارة:</span>
              <select
                value={selectedDatasetId}
                onChange={(e) => setSelectedDatasetId(e.target.value)}
                className="rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 font-en text-[#F5F5F5]"
              >
                {state.datasets.map((d) => (
                  <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id} ({d.timeframe} · {d.valid_count}c)</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!selectedDatasetId || busy !== null}
              onClick={() =>
                void runAction('analyze', async () => {
                  const res = await apiRequest<{ report: { report_id: string; current_market_structure: string }; events: unknown[]; swings: unknown[] }>(
                    `/api/emp001/analyze/${selectedDatasetId}`,
                    { method: 'POST', body: JSON.stringify({ h1DatasetId: h1DatasetId || undefined, h4DatasetId: h4DatasetId || undefined }) }
                  );
                  setFeedback({
                    type: 'ok',
                    text: `اكتمل التحليل السببي (${res.report.report_id}): الهيكل=${res.report.current_market_structure} · Swings=${res.swings.length} · Events=${res.events.length}`,
                  });
                })
              }
              className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D] disabled:opacity-40"
            >
              تشغيل تحليل الهيكل السببي (DC + BOS/CHOCH/MSS)
            </button>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">نقاط الانعطاف السببية (Causal DC-Volatility Swings)</h3>
              <div className="max-h-80 overflow-y-auto space-y-2 text-xs">
                {state.recentSwings.slice(0, 20).map((s) => (
                  <div key={s.swing_id} className="flex items-center justify-between rounded border border-[#292E38] bg-[#151922] px-3 py-2">
                    <div>
                      <span className="font-en font-bold text-[#F4D675]">{s.direction} @ {s.price}</span>
                      <div className="text-[11px] text-[#9298A5]">Cand: {s.candidate_time.slice(0, 16)} · Conf: {s.confirmation_time ? s.confirmation_time.slice(0, 16) : 'UNCONFIRMED'}</div>
                    </div>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${statusColor(s.state)}`}>{s.state}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">أحداث الهيكل المفصولة (BOS ≠ CHOCH ≠ MSS ≠ NOT CONFIRMED)</h3>
              <div className="max-h-80 overflow-y-auto space-y-2 text-xs">
                {state.recentEvents.slice(0, 20).map((ev) => (
                  <div key={ev.event_id} className="rounded border border-[#292E38] bg-[#151922] p-2.5 space-y-1">
                    <div className="flex justify-between">
                      <span className="font-en font-bold text-[#F4D675]">{ev.event_type} · {ev.direction}</span>
                      <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${statusColor(ev.confidence_category)}`}>{ev.confidence_category}</span>
                    </div>
                    <p className="text-[#F5F5F5]">{ev.reference_structure}</p>
                    <p className="text-[11px] text-[#9298A5]">{ev.confirmation_rule}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN D: Multi-Timeframe Causal Alignment */}
      {screen === 'D_MTF' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-[#F5F5F5]">مزامنة الأطر الزمنية السببية (H4 / H1 / M15 — استبعاد أي شمعة غير مغلقة)</h3>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[#9298A5]">M15 Dataset</label>
              <select value={selectedDatasetId} onChange={(e) => setSelectedDatasetId(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-[#F5F5F5]">
                <option value="">-- غير محدد --</option>
                {state.datasets.filter((d) => d.timeframe === 'M15').map((d) => <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[#9298A5]">H1 Dataset</label>
              <select value={h1DatasetId} onChange={(e) => setH1DatasetId(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-[#F5F5F5]">
                <option value="">-- غير محدد --</option>
                {state.datasets.filter((d) => d.timeframe === 'H1').map((d) => <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[#9298A5]">H4 Dataset</label>
              <select value={h4DatasetId} onChange={(e) => setH4DatasetId(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-[#F5F5F5]">
                <option value="">-- غير محدد --</option>
                {state.datasets.filter((d) => d.timeframe === 'H4').map((d) => <option key={d.dataset_id} value={d.dataset_id}>{d.dataset_id}</option>)}
              </select>
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              void runAction('mtf', async () => {
                const res = await apiRequest<Record<string, unknown>>('/api/emp001/mtf-analyze', {
                  method: 'POST',
                  body: JSON.stringify({ m15DatasetId: selectedDatasetId || undefined, h1DatasetId: h1DatasetId || undefined, h4DatasetId: h4DatasetId || undefined }),
                });
                setMtfResult(res);
              })
            }
            className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
          >
            فحص التوافق والتعارض السببي
          </button>
          {mtfResult && (
            <pre className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[11px] text-[#F5F5F5]" dir="ltr">
              {JSON.stringify(mtfResult, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* SCREEN E: Quantitative Research & Calibration */}
      {screen === 'E_RESEARCH' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-[#F5F5F5]">البحث الكمي، Bootstrap، تقسيم OOS مع Embargo، وحماية المعايرة (NOT CALIBRATED Guard)</h3>
          <div className="flex flex-wrap gap-2">
            <input value={researchQuestion} onChange={(e) => setResearchQuestion(e.target.value)} className="flex-1 rounded border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
            <button
              type="button"
              disabled={!selectedDatasetId || busy !== null}
              onClick={() =>
                void runAction('exp', async () => {
                  await apiRequest('/api/emp001/experiments', {
                    method: 'POST',
                    body: JSON.stringify({ datasetId: selectedDatasetId, researchQuestion, randomSeed: 202604, embargoBars: 4 }),
                  });
                  setFeedback({ type: 'ok', text: 'تم تشغيل التجربة البحثية وحساب Bootstrap وOOS وتوليد بصمة التكرار.' });
                })
              }
              className="rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D] disabled:opacity-40"
            >
              تشغيل تجربة كمية
            </button>
          </div>
          <div className="space-y-2">
            {state.experiments.map((e) => (
              <div key={e.experiment_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 space-y-1">
                <div className="flex justify-between">
                  <span className="font-mono-num font-bold text-[#F4D675]">{e.experiment_id}</span>
                  <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${statusColor(e.calibration_status)}`}>{e.calibration_status}</span>
                </div>
                <p className="font-semibold text-[#F5F5F5]">{e.research_question}</p>
                <p className="text-[11px] text-[#9298A5]">{e.limitations}</p>
                <pre className="overflow-x-auto rounded bg-[#08090D] p-2 font-mono-num text-[10px] text-[#9298A5]" dir="ltr">{e.results_json}</pre>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SCREEN F: Ground Truth & 1-to-1 Matching */}
      {screen === 'F_GROUND_TRUTH' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-[#F5F5F5]">سجل الحقيقة الأرضية (Ground Truth) والمطابق الزمني 1-to-1 (مفصول عن الربح المالي)</h3>
          <div className="grid gap-2 md:grid-cols-5">
            <select value={gtEventType} onChange={(e) => setGtEventType(e.target.value as 'BOS' | 'CHOCH' | 'MSS')} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-[#F5F5F5]">
              <option value="BOS">BOS</option>
              <option value="CHOCH">CHOCH</option>
              <option value="MSS">MSS</option>
            </select>
            <select value={gtDir} onChange={(e) => setGtDir(e.target.value as 'BULLISH' | 'BEARISH')} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-[#F5F5F5]">
              <option value="BULLISH">BULLISH</option>
              <option value="BEARISH">BEARISH</option>
            </select>
            <input value={gtPrice} onChange={(e) => setGtPrice(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-mono-num text-[#F5F5F5]" placeholder="Price" />
            <input value={gtTime} onChange={(e) => setGtTime(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-mono-num text-[#F5F5F5]" placeholder="ISO Event Time" />
            <button
              type="button"
              disabled={!selectedDatasetId || busy !== null}
              onClick={() =>
                void runAction('add-gt', async () => {
                  await apiRequest('/api/emp001/ground-truth', {
                    method: 'POST',
                    body: JSON.stringify({ datasetId: selectedDatasetId, timeframe: 'M15', eventType: gtEventType, direction: gtDir, eventTime: gtTime, price: Number(gtPrice), blindReview: true }),
                  });
                  const evalRes = await apiRequest<Record<string, unknown>>(`/api/emp001/ground-truth/evaluate/${selectedDatasetId}`);
                  setGtMetrics(evalRes);
                })
              }
              className="rounded-lg bg-[#D4AF37] px-3 py-2 font-bold text-[#08090D]"
            >
              توثيق ومطابقة
            </button>
          </div>
          {selectedDatasetId && (
            <button
              type="button"
              onClick={() =>
                void runAction('eval-gt', async () => {
                  const evalRes = await apiRequest<Record<string, unknown>>(`/api/emp001/ground-truth/evaluate/${selectedDatasetId}`);
                  setGtMetrics(evalRes);
                })
              }
              className="rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 font-semibold text-[#F4D675]"
            >
              تحديث حساب TP/FP/FN وWilson CI للبيانات المحددة
            </button>
          )}
          {gtMetrics && (
            <pre className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[11px] text-[#F5F5F5]" dir="ltr">
              {JSON.stringify(gtMetrics, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* SCREEN G: 24-Field Institutional Reports & Gemini Explainer */}
      {screen === 'G_REPORTS' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-[#F5F5F5]">التقارير المؤسسية (24 حقلاً + سلسلة التتبع Traceability + الشرح عبر Gemini)</h3>
          {geminiExplain && (
            <div className="rounded-lg border border-[#D4AF37]/40 bg-[#151922] p-3 space-y-1">
              <div className="flex items-center gap-2 font-bold text-[#F4D675]">
                <Bot className="h-4 w-4" />
                <span>الشرح التنفيذي المقيد بالأدلة للتقرير {geminiExplain.reportId}</span>
              </div>
              <p className="whitespace-pre-wrap text-[#F5F5F5]">{geminiExplain.text}</p>
            </div>
          )}
          <div className="space-y-3">
            {state.reports.map((rep) => (
              <div key={rep.report_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono-num font-bold text-[#F4D675]">{rep.report_id} · {rep.analysis_timeframe} · {rep.dataset_id}</span>
                  <div className="flex items-center gap-2">
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${statusColor(rep.status_label)}`}>{rep.status_label}</span>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void runAction(`explain-${rep.report_id}`, async () => {
                          const r = await apiRequest<{ ok: boolean; text?: string; error?: string }>(`/api/emp001/reports/${rep.report_id}/explain`, { method: 'POST', body: '{}' });
                          if (!r.ok) throw new Error(r.error || 'تعذر شرح التقرير عبر Gemini');
                          setGeminiExplain({ reportId: rep.report_id, text: r.text || '' });
                        })
                      }
                      className="rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2.5 py-1 font-bold text-[#F4D675]"
                    >
                      شرح عبر Gemini AI
                    </button>
                  </div>
                </div>
                <pre className="max-h-56 overflow-auto rounded bg-[#08090D] p-2.5 font-mono-num text-[10px] text-[#9298A5]" dir="ltr">
                  {rep.payload_json}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SCREEN H: Governance & Read-Only Connectors */}
      {screen === 'H_GOVERNANCE' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3 text-xs">
          <h3 className="text-sm font-bold text-[#F5F5F5]">موصلات القراءة فقط وحدود الصلاحية (Execution Strictly Forbidden)</h3>
          <div className="grid gap-3 md:grid-cols-3">
            {state.adapters.map((a) => (
              <div key={a.adapterId} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-en font-bold text-[#F4D675]">{a.adapterId}</span>
                  <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${statusColor(a.connectionStatus)}`}>{a.connectionStatus}</span>
                </div>
                <div className="font-semibold text-[#F5F5F5]">{a.name}</div>
                <div className="text-[11px] text-[#9298A5]">Mode: {a.mode} · ExecutionAllowed: {String(a.executionAllowed)}</div>
                <div className="text-[11px] text-[#9298A5]">{a.notes}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SCREEN I: 12 Automated Tests & 16 Acceptance Gates */}
      {screen === 'I_TESTING' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">مصفوفة الاختبارات الحتمية EMP-001 (EMP001-T01 .. T12)</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2 pl-3">المعرّف</th>
                    <th className="py-2 pl-3">النطاق والوصف</th>
                    <th className="py-2 pl-3">الحالة</th>
                    <th className="py-2">النتيجة والدليل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {state.tests.map((t) => (
                    <tr key={t.test_id}>
                      <td className="py-2 pl-3 font-mono-num text-[#F4D675]">{t.test_id}</td>
                      <td className="py-2 pl-3">
                        <div className="font-semibold text-[#F5F5F5]">{t.domain}</div>
                        <div className="text-[11px] text-[#9298A5]">{t.description}</div>
                      </td>
                      <td className="py-2 pl-3">
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${statusColor(t.status)}`}>{t.status}</span>
                      </td>
                      <td className="py-2 text-[#9298A5]">{t.actual_result} — {t.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#F5F5F5]">بوابات القبول الـ 16 (مراجعة حصرية لـ MGR-004 المستقل)</h3>
            <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-4">
              {state.gates.map((g) => (
                <div key={g.gate_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="font-mono-num font-bold text-[#F4D675]">{g.gate_id}</span>
                    <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${statusColor(g.status)}`}>{g.status}</span>
                  </div>
                  <div className="font-semibold text-[#F5F5F5]">{g.title}</div>
                  <div className="text-[11px] text-[#9298A5]">{g.evidence}</div>
                  {g.blocker && <div className="text-[10px] text-[#E34D59]">Blocker: {g.blocker}</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
