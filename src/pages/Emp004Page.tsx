import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Upload,
  Wifi,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import { Emp004ErrorBoundary } from '../components/emp004/Emp004ErrorBoundary';
import { Emp004IndicatorChart } from '../components/emp004/Emp004IndicatorChart';
import { Emp004ScreensExtended, type Emp004ScreenId } from '../components/emp004/Emp004ScreensExtended';
import {
  emp004StatusColor,
  type Emp004AnalysisPayload,
  type Emp004DashboardState,
} from '../components/emp004/emp004Types';

const SCREENS: Array<{ id: Emp004ScreenId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: '01_DASHBOARD', label: '1. لوحة القيادة', icon: Activity },
  { id: '02_SOURCES', label: '2. مصادر البيانات', icon: Wifi },
  { id: '03_DATASETS', label: '3. استيراد والتحقق', icon: Upload },
  { id: '04_INDICATOR_LAB', label: '4. مختبر المؤشرات والشارت', icon: TrendingUp },
  { id: '05_MOMENTUM', label: '5. تحليل الزخم', icon: Activity },
  { id: '06_VOLATILITY', label: '6. التذبذب والأشرطة', icon: BarChart3 },
  { id: '07_TREND_STRENGTH', label: '7. قوة الاتجاه ADX', icon: Cpu },
  { id: '08_MTF', label: '8. الأطر الزمنية المتعددة', icon: Layers },
  { id: '09_DEPENDENCY', label: '9. الاعتمادية والارتباط', icon: Search },
  { id: '10_REGIMES', label: '10. الأنظمة الكمية', icon: FlaskConical },
  { id: '11_RESEARCH', label: '11. تجارب البحث', icon: GitBranch },
  { id: '12_CALIBRATION', label: '12. معايرة الاحتمالات', icon: ShieldCheck },
  { id: '13_MONITORING', label: '13. مراقبة البيانات', icon: ShieldAlert },
  { id: '14_REPORTS', label: '14. التقارير والتوثيق', icon: FileText },
  { id: '15_AUDIT', label: '15. التدقيق والاختبارات 55', icon: CheckCircle2 },
  { id: '16_INTEGRATIONS', label: '16. التكامل المؤسسي', icon: Database },
  { id: '17_SETTINGS', label: '17. إعدادات النظام', icon: Settings },
];

export const Emp004Page: React.FC = () => {
  const [state, setState] = useState<Emp004DashboardState | null>(null);
  const [screen, setScreen] = useState<Emp004ScreenId>('01_DASHBOARD');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [analysis, setAnalysis] = useState<Emp004AnalysisPayload | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await apiRequest<Emp004DashboardState>('/api/emp004/state');
      setState(res);
      if (res.datasets.length > 0 && !selectedDatasetId) {
        setSelectedDatasetId(res.datasets[0].dataset_id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل حالة EMP-004' });
    } finally {
      setLoading(false);
    }
  }, [selectedDatasetId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useAutonomousSync(refresh);

  useEffect(() => {
    if (!selectedDatasetId) {
      setAnalysis(null);
      return;
    }
    setAnalysisLoading(true);
    apiRequest<Emp004AnalysisPayload>(`/api/emp004/datasets/${encodeURIComponent(selectedDatasetId)}/analysis`)
      .then((res) => setAnalysis(res))
      .catch(() => setAnalysis(null))
      .finally(() => setAnalysisLoading(false));
  }, [selectedDatasetId]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'فشل تنفيذ الإجراء' });
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-center">
          <RefreshCw className="mx-auto h-8 w-8 animate-spin text-[#D4AF37]" />
          <p className="mt-3 text-xs text-[#9298A5]">جارٍ تحميل وحدة EMP-004 TITAN SUPREME...</p>
        </div>
      </div>
    );
  }

  const agent = state?.agent;

  return (
    <Emp004ErrorBoundary>
      <div className="space-y-6 pb-12">
        {/* Header Banner */}
        <div className="rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-r from-[#11141B] via-[#151922] to-[#11141B] p-6 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#D4AF37]">
                <Cpu className="h-4 w-4" />
                <span className="font-en">EMP-004 · TITAN SUPREME TECHNICAL INDICATORS & VOLATILITY INTELLIGENCE</span>
              </div>
              <h1 className="mt-1 text-xl font-bold text-[#F5F5F5]">
                {String(agent?.name_ar || 'مهندس المؤشرات الفنية والتذبذب الكمي')}
              </h1>
              <p className="mt-1 text-xs text-[#9298A5]">
                المشرف المباشر: <span className="font-en text-[#F4D675]">MGR-001</span> · المرجع التنفيذي:{' '}
                <span className="font-en text-[#F5F5F5]">CEO-001</span> · الأداة: <span className="font-en text-[#D4AF37]">XAUUSD ONLY</span> (M15 / H1 / H4)
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  runAction('seed_fixture', async () => {
                    const res = await apiRequest<{ datasetId: string }>(`/api/emp004/datasets/fixture`, {
                      method: 'POST',
                      body: JSON.stringify({ timeframe: 'M15', count: 180 }),
                    });
                    setSelectedDatasetId(res.datasetId);
                    setFeedback({ type: 'ok', text: 'تم توليد واختبار مجموعة بيانات تجريبية (SQLITE_RESEARCH_FIXTURES) بنجاح.' });
                  })
                }
                disabled={busy !== null}
                className="inline-flex items-center gap-2 rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-2.5 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/20 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                <span>توليد بيانات تجريبية M15</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  runAction('run_tests', async () => {
                    const res = await apiRequest<{ summary: { passed: number; total: number } }>(`/api/emp004/tests/run`, {
                      method: 'POST',
                    });
                    setFeedback({ type: 'ok', text: `تم تشغيل اختبارات EMP-004 بنجاح: ${res.summary.passed}/${res.summary.total} ناجحة.` });
                  })
                }
                disabled={busy !== null}
                className="inline-flex items-center gap-2 rounded-xl border border-[#292E38] bg-[#151922] px-4 py-2.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-[#22C55E]" />
                <span>تشغيل اختبارات TEST-001..055</span>
              </button>
            </div>
          </div>

          {feedback && (
            <div
              className={`mt-4 rounded-xl border px-4 py-3 text-xs ${
                feedback.type === 'ok'
                  ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#22C55E]'
                  : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#E34D59]'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>

        {/* Dataset Quick Bar & Screen Selector Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
          <div className="flex items-center gap-3">
            <Database className="h-4 w-4 text-[#D4AF37]" />
            <span className="text-xs font-medium text-[#9298A5]">مجموعة البيانات النشطة:</span>
            <select
              value={selectedDatasetId}
              onChange={(e) => setSelectedDatasetId(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs font-en text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
            >
              {state?.datasets.map((d) => (
                <option key={d.dataset_id} value={d.dataset_id}>
                  {d.dataset_id} ({d.timeframe} · {d.closed_candles} شمعة · {d.validation_status})
                </option>
              ))}
            </select>
          </div>

          {analysis?.dataset && (
            <div className="flex flex-wrap items-center gap-4 font-mono-num text-xs text-[#9298A5]">
              <span>
                الحالة: <strong className={emp004StatusColor(String(analysis.dataset.validation_status))}>{String(analysis.dataset.validation_status)}</strong>
              </span>
              <span>
                البصمة SHA-256: <span className="font-en text-[#F4D675]">{String(analysis.dataset.fingerprint_sha256).slice(0, 16)}...</span>
              </span>
            </div>
          )}
        </div>

        {/* Screen Navigation Tabs (Scrollable) */}
        <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin">
          {SCREENS.map((s) => {
            const Icon = s.icon;
            const active = screen === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setScreen(s.id)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold transition-all ${
                  active
                    ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D] shadow-lg shadow-[#D4AF37]/10'
                    : 'border-[#292E38] bg-[#11141B] text-[#9298A5] hover:border-[#D4AF37]/50 hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>

        {/* Screen Render */}
        <div className="space-y-6">
          {screen === '04_INDICATOR_LAB' && analysis?.series && analysis.series.length > 0 && (
            <div className="space-y-4">
              <Emp004IndicatorChart series={analysis.series} />
            </div>
          )}

          <Emp004ScreensExtended
            screen={screen}
            state={state}
            analysis={analysis}
            selectedDatasetId={selectedDatasetId}
            onSelectDataset={setSelectedDatasetId}
            onRefresh={refresh}
            runAction={runAction}
            busy={busy}
            onFeedback={setFeedback}
          />
        </div>
      </div>
    </Emp004ErrorBoundary>
  );
};
