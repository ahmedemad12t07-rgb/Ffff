import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CandlestickChart,
  CheckCircle2,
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
  Upload,
  Wifi,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import { Emp003ScreensExtended, type Emp003ScreenId } from '../components/emp003/Emp003ScreensExtended';
import { Emp003ZoneChart } from '../components/emp003/Emp003ZoneChart';
import {
  emp003BadgeStyle,
  type Emp003CandleUi,
  type Emp003DashboardState,
  type Emp003ZoneParsed,
} from '../components/emp003/emp003Types';

const SCREENS: Array<{ id: Emp003ScreenId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: '01_OVERVIEW', label: '1. النظرة العامة', icon: Activity },
  { id: '02_IMPORT', label: '2. استيراد البيانات', icon: Upload },
  { id: '03_QUALITY', label: '3. جودة البيانات', icon: ShieldAlert },
  { id: '04_DISCOVERY', label: '4. اكتشاف المناطق والشارت', icon: CandlestickChart },
  { id: '05_REGISTRY', label: '5. سجل المناطق', icon: Database },
  { id: '06_DETAIL', label: '6. تفاصيل ودورة حياة المنطقة', icon: Search },
  { id: '07_MTF', label: '7. تعدد الأطر الزمنية', icon: Layers },
  { id: '08_RESEARCH', label: '8. مختبر الأبحاث', icon: FlaskConical },
  { id: '09_VALIDATION', label: '9. التحقق والمعايرة', icon: ShieldCheck },
  { id: '10_EXPERIMENTS', label: '10. سجل التجارب', icon: GitBranch },
  { id: '11_REPORTS', label: '11. التقارير وGemini', icon: FileText },
  { id: '12_SOURCES', label: '12. مصادر البيانات', icon: Wifi },
  { id: '13_INTEGRATIONS', label: '13. التكامل المؤسسي', icon: Layers },
  { id: '14_AUDIT', label: '14. التدقيق وT01..T35', icon: ShieldCheck },
  { id: '15_CAPABILITIES', label: '15. سجل القدرات', icon: CheckCircle2 },
  { id: '16_SETTINGS', label: '16. إعدادات النظام', icon: Settings },
];

const SAMPLE_CSV = `timestamp_utc,open,high,low,close,volume
2025-11-01T00:00:00Z,2648.10,2651.20,2646.90,2650.50,410
2025-11-01T00:15:00Z,2650.50,2652.80,2649.10,2649.60,385
2025-11-01T00:30:00Z,2649.60,2653.40,2648.80,2652.90,440
2025-11-01T00:45:00Z,2652.90,2655.10,2651.20,2651.80,460
2025-11-01T01:00:00Z,2651.80,2656.00,2650.90,2655.40,515
2025-11-01T01:15:00Z,2655.40,2658.20,2654.00,2657.60,490`;

export const Emp003Page: React.FC = () => {
  const [state, setState] = useState<Emp003DashboardState | null>(null);
  const [screen, setScreen] = useState<Emp003ScreenId>('01_OVERVIEW');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [selectedZoneId, setSelectedZoneId] = useState('');
  const [candles, setCandles] = useState<Emp003CandleUi[]>([]);

  // Import form
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [importTf, setImportTf] = useState<'M15' | 'H1' | 'H4'>('M15');
  const [validationDryRun, setValidationDryRun] = useState<Record<string, unknown> | null>(null);
  const [includePsych, setIncludePsych] = useState(false);

  // Registry filters
  const [zoneFilterType, setZoneFilterType] = useState('ALL');
  const [zoneFilterState, setZoneFilterState] = useState('ALL');

  const refresh = useCallback(async () => {
    try {
      const data = await apiRequest<Emp003DashboardState>('/api/v1/state');
      setState(data);
      if (data.datasets.length > 0 && !selectedDatasetId) {
        setSelectedDatasetId(data.datasets[0].dataset_id);
      }
      if (data.zones.length > 0 && !selectedZoneId) {
        setSelectedZoneId(data.zones[0].zone_id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل حالة EMP-003' });
    } finally {
      setLoading(false);
    }
  }, [selectedDatasetId, selectedZoneId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useAutonomousSync(refresh);

  useEffect(() => {
    if (!selectedDatasetId) {
      setCandles([]);
      return;
    }
    apiRequest<{ candles: Emp003CandleUi[] }>(`/api/v1/datasets/${encodeURIComponent(selectedDatasetId)}/candles`)
      .then((res) => setCandles(res.candles))
      .catch(() => setCandles([]));
  }, [selectedDatasetId, state?.datasets.length]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'فشل تنفيذ الإجراء' });
    } finally {
      setBusy(null);
    }
  };

  const parsedZones = useMemo<Emp003ZoneParsed[]>(() => {
    if (!state) return [];
    return state.zones
      .filter((z) => !selectedDatasetId || z.dataset_id === selectedDatasetId)
      .map((z) => JSON.parse(z.payload_json) as Emp003ZoneParsed);
  }, [state, selectedDatasetId]);

  const activeZone = useMemo(
    () => parsedZones.find((z) => z.zone_id === selectedZoneId) || parsedZones[0] || null,
    [parsedZones, selectedZoneId]
  );

  if (loading || !state) {
    return <div className="p-8 text-center text-xs text-[#9298A5]">جاري تحميل محطة EMP-003 TITAN SUPREME...</div>;
  }

  const activeDataset = state.datasets.find((d) => d.dataset_id === selectedDatasetId) || state.datasets[0] || null;
  const activeQualityReport = activeDataset ? (JSON.parse(activeDataset.quality_report_json) as Record<string, unknown>) : null;
  const passedTests = state.tests.filter((t) => t.status === 'PASSED').length;
  const approvedCaps = state.capabilities.filter((c) => c.state === 'APPROVED').length;

  return (
    <div className="space-y-4">
      {/* Institutional Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-en text-xs font-black tracking-wider text-[#F4D675]">EMP-003 · TITAN SUPREME</span>
            <span className="rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-0.5 font-en text-[10px] font-bold text-[#F4D675]">
              XAUUSD · M15 / H1 / H4
            </span>
            <span className="rounded border border-[#E34D59]/40 bg-[#E34D59]/10 px-2 py-0.5 font-en text-[10px] font-bold text-[#E34D59]">
              ZERO TRADE EXECUTION
            </span>
          </div>
          <h1 className="mt-1 text-base font-bold text-[#F5F5F5]">
            محرك استخبارات الدعوم والمقاومات ومناطق العرض والطلب
          </h1>
          <p className="text-[11px] text-[#9298A5]">
            المدير المباشر: {state.identity.directManager} · الرقابة التنفيذية: {state.identity.executiveSupervisor} · التدقيق المستقل: {state.identity.independentAudit}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedDatasetId}
            onChange={(e) => setSelectedDatasetId(e.target.value)}
            className="rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
          >
            <option value="">-- اختر Dataset --</option>
            {state.datasets.map((d) => (
              <option key={d.dataset_id} value={d.dataset_id}>
                {d.dataset_id} · {d.timeframe} · {d.origin_tag}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy === 'fixture-m15'}
            onClick={() =>
              runAction('fixture-m15', async () => {
                const res = await apiRequest<{ dataset: { dataset_id: string } }>('/api/v1/datasets/fixture', {
                  method: 'POST',
                  body: JSON.stringify({ timeframe: 'M15', count: 150 }),
                });
                setSelectedDatasetId(res.dataset.dataset_id);
                await refresh();
                setFeedback({ type: 'ok', text: `تم إنشاء عينة SIMULATED_RESEARCH: ${res.dataset.dataset_id}` });
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/15 px-3 py-2 text-xs font-bold text-[#F4D675]"
          >
            <Play className="h-3.5 w-3.5" /> توليد عينة بحثية M15
          </button>
          <button
            type="button"
            disabled={busy === 'sync-td-m15'}
            onClick={() =>
              runAction('sync-td-m15', async () => {
                const res = await apiRequest<{ dataset: { dataset_id: string } }>('/api/v1/datasets/sync-twelvedata', {
                  method: 'POST',
                  body: JSON.stringify({ timeframe: 'M15', count: 180 }),
                });
                setSelectedDatasetId(res.dataset.dataset_id);
                await refresh();
                setFeedback({ type: 'ok', text: `تم جلب بيانات XAU/USD عبر Deriv / Yahoo: ${res.dataset.dataset_id}` });
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#27B376]/40 bg-[#27B376]/15 px-3 py-2 text-xs font-bold text-[#27B376]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> جلب XAUUSD (Deriv / Yahoo M15)
          </button>
          <button
            type="button"
            onClick={() => refresh()}
            className="rounded-lg border border-[#292E38] bg-[#151922] p-2 text-[#9298A5] hover:text-[#F4D675]"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs ${
            feedback.type === 'ok'
              ? 'border-[#27B376]/40 bg-[#27B376]/10 text-[#27B376]'
              : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#E34D59]'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-[11px] underline">إغلاق</button>
        </div>
      )}

      {/* 16-Screen Navigation Tabs */}
      <div className="no-print flex flex-wrap gap-1.5 rounded-xl border border-[#292E38] bg-[#11141B] p-2">
        {SCREENS.map((s) => {
          const Icon = s.icon;
          const active = screen === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setScreen(s.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                active
                  ? 'bg-[#D4AF37] text-[#08090D]'
                  : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{s.label}</span>
            </button>
          );
        })}
      </div>

      {/* SCREEN 1: OVERVIEW DASHBOARD */}
      {screen === '01_OVERVIEW' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">مجموعات البيانات</div>
              <div className="mt-1 font-mono-num text-xl font-bold text-[#F4D675]">{state.datasets.length}</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">المناطق المكتشفة</div>
              <div className="mt-1 font-mono-num text-xl font-bold text-[#F5F5F5]">{parsedZones.length}</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">ردود الفعل / الاختراقات</div>
              <div className="mt-1 font-mono-num text-xl font-bold text-[#27B376]">
                {state.reactions.length} / {state.breakouts.length}
              </div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">اختبارات T01..T35</div>
              <div className="mt-1 font-mono-num text-xl font-bold text-[#F4D675]">{passedTests} / {state.tests.length}</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">القدرات المعتمدة (AUDITOR)</div>
              <div className="mt-1 font-mono-num text-xl font-bold text-[#E34D59]">{approvedCaps} / {state.capabilities.length}</div>
            </div>
          </div>

          <Emp003ZoneChart
            candles={candles}
            zones={parsedZones}
            selectedZoneId={selectedZoneId}
            onSelectZone={(zId) => {
              setSelectedZoneId(zId);
              setScreen('06_DETAIL');
            }}
          />
        </div>
      )}

      {/* SCREEN 2: MARKET DATA & IMPORT */}
      {screen === '02_IMPORT' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#F4D675]">2. استيراد والتحقق من بيانات XAUUSD التاريخية (CSV / Research Fixture)</h3>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">الإطار الزمني</label>
              <select
                value={importTf}
                onChange={(e) => setImportTf(e.target.value as 'M15' | 'H1' | 'H4')}
                className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] px-3 py-2 text-xs text-[#F5F5F5]"
              >
                <option value="M15">M15 (الأساسي)</option>
                <option value="H1">H1 (المساند)</option>
                <option value="H4">H4 (المساند)</option>
              </select>
            </div>
            <div className="md:col-span-2 flex items-end gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#F5F5F5]">
                <Upload className="h-3.5 w-3.5 text-[#D4AF37]" /> اختيار ملف CSV من الجهاز
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => setCsvText(String(reader.result || ''));
                    reader.readAsText(f);
                  }}
                />
              </label>
              <button
                type="button"
                disabled={busy === 'val-dry'}
                onClick={() =>
                  runAction('val-dry', async () => {
                    const rep = await apiRequest<Record<string, unknown>>('/api/v1/datasets/validate', {
                      method: 'POST',
                      body: JSON.stringify({ csvText, timeframe: importTf }),
                    });
                    setValidationDryRun(rep);
                    setFeedback({ type: 'ok', text: `نتيجة الفحص الأولي: ${String(rep.status)}` });
                  })
                }
                className="rounded-lg border border-[#D4AF37]/40 px-3 py-2 text-xs font-bold text-[#F4D675]"
              >
                فحص جودة قبل الحفظ
              </button>
              <button
                type="button"
                disabled={busy === 'csv-imp'}
                onClick={() =>
                  runAction('csv-imp', async () => {
                    const res = await apiRequest<{ dataset: { dataset_id: string }; qualityReport: { status: string } }>('/api/v1/datasets/import', {
                      method: 'POST',
                      body: JSON.stringify({ csvText, timeframe: importTf, originTag: 'IMPORTED_HISTORICAL' }),
                    });
                    setSelectedDatasetId(res.dataset.dataset_id);
                    await refresh();
                    setFeedback({ type: 'ok', text: `تم استيراد ${res.dataset.dataset_id} (${res.qualityReport.status})` });
                  })
                }
                className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
              >
                استيراد وحفظ في SQLite
              </button>
            </div>
          </div>
          <textarea
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            rows={7}
            dir="ltr"
            className="w-full rounded-lg border border-[#292E38] bg-[#0B0D12] p-3 font-mono-num text-xs text-[#F5F5F5]"
          />
          {validationDryRun && (
            <pre className="max-h-48 overflow-auto rounded-lg border border-[#292E38] bg-[#0B0D12] p-3 text-[11px] text-[#F5F5F5]" dir="ltr">
              {JSON.stringify(validationDryRun, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* SCREEN 3: DATA QUALITY */}
      {screen === '03_QUALITY' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <h3 className="text-sm font-bold text-[#F4D675]">3. فحص جودة البيانات وWilder ATR(14) وعزل PROVISIONAL</h3>
          {activeQualityReport ? (
            <div className="space-y-3 text-xs">
              <div className="grid gap-3 md:grid-cols-4">
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">الحالة العامة</div>
                  <div className="mt-1 font-bold text-[#F4D675]">{String(activeQualityReport.status)}</div>
                </div>
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">FINAL / PROVISIONAL / REJECTED</div>
                  <div className="mt-1 font-mono-num font-bold">
                    {String(activeQualityReport.final_valid_count)} / {String(activeQualityReport.provisional_count)} / {String(activeQualityReport.rejected_count)}
                  </div>
                </div>
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">فجوات / تكرار / OHLC غير صالح</div>
                  <div className="mt-1 font-mono-num font-bold">
                    {String(activeQualityReport.gaps_detected)} / {String(activeQualityReport.duplicate_candles)} / {String(activeQualityReport.invalid_ohlc)}
                  </div>
                </div>
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">ATR(14) المتاح</div>
                  <div className="mt-1 font-mono-num font-bold">
                    {String(activeQualityReport.atr_available_count)} {activeQualityReport.atr_error_blocked ? '(BLOCKED)' : '(READY)'}
                  </div>
                </div>
              </div>
              <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="font-bold text-[#F5F5F5]">Dataset SHA-256 Fingerprint:</div>
                <div className="mt-1 font-mono-num text-[11px] text-[#D4AF37]" dir="ltr">{String(activeQualityReport.dataset_fingerprint)}</div>
              </div>
            </div>
          ) : (
            <div className="text-xs text-[#9298A5]">اختر مجموعة بيانات لعرض تقرير الجودة التفصيلي.</div>
          )}
        </div>
      )}

      {/* SCREEN 4: ZONE DISCOVERY */}
      {screen === '04_DISCOVERY' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <div>
              <h3 className="text-sm font-bold text-[#F4D675]">4. اكتشاف مناطق الدعم والمقاومة والعرض والطلب (S/R & RBD/DBR/RBR/DBD)</h3>
              <p className="text-xs text-[#9298A5]">تنفيذ سببي بحت (kLeft=3, kRight=3, KnownAtTime = i+3 close) + تجميع IoU الآمن.</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-[#9298A5]">
                <input type="checkbox" checked={includePsych} onChange={(e) => setIncludePsych(e.target.checked)} className="accent-[#D4AF37]" />
                تضمين مستويات نفسية (contextual_only)
              </label>
              <button
                type="button"
                disabled={busy === 'disc' || !selectedDatasetId}
                onClick={() =>
                  runAction('disc', async () => {
                    const res = await apiRequest<{ zones: unknown[]; reactionsCount: number; breakoutsCount: number }>('/api/v1/zones/discover', {
                      method: 'POST',
                      body: JSON.stringify({ datasetId: selectedDatasetId, includePsychologicalCandidates: includePsych }),
                    });
                    await refresh();
                    setFeedback({
                      type: 'ok',
                      text: `تم اكتشاف وحفظ ${res.zones.length} منطقة · ${res.reactionsCount} تفاعل · ${res.breakoutsCount} اختراق.`,
                    });
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
              >
                <Play className="h-3.5 w-3.5" /> تشغيل اكتشاف المناطق ودورة الحياة
              </button>
            </div>
          </div>
          <Emp003ZoneChart candles={candles} zones={parsedZones} selectedZoneId={selectedZoneId} onSelectZone={setSelectedZoneId} />
        </div>
      )}

      {/* SCREEN 5: ZONE REGISTRY */}
      {screen === '05_REGISTRY' && (
        <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#F4D675]">5. سجل المناطق الدائم</h3>
            <div className="flex gap-2 text-xs">
              <select value={zoneFilterType} onChange={(e) => setZoneFilterType(e.target.value)} className="rounded border border-[#292E38] bg-[#0B0D12] px-2 py-1">
                <option value="ALL">كل الأنواع</option>
                <option value="SUPPORT">SUPPORT</option>
                <option value="RESISTANCE">RESISTANCE</option>
                <option value="SUPPLY_RBD">SUPPLY_RBD</option>
                <option value="DEMAND_DBR">DEMAND_DBR</option>
                <option value="DEMAND_RBR">DEMAND_RBR</option>
                <option value="SUPPLY_DBD">SUPPLY_DBD</option>
              </select>
              <select value={zoneFilterState} onChange={(e) => setZoneFilterState(e.target.value)} className="rounded border border-[#292E38] bg-[#0B0D12] px-2 py-1">
                <option value="ALL">كل الحالات</option>
                <option value="ACTIVE">ACTIVE</option>
                <option value="TESTED">TESTED</option>
                <option value="INVALIDATED">INVALIDATED</option>
                <option value="REJECTED_CANDIDATE">REJECTED_CANDIDATE</option>
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-2">Zone ID</th>
                  <th className="py-2">النوع</th>
                  <th className="py-2">النطاق [L..U]</th>
                  <th className="py-2">NW</th>
                  <th className="py-2">العمر / الزيارات</th>
                  <th className="py-2">الحالة</th>
                  <th className="py-2">الأدلة</th>
                </tr>
              </thead>
              <tbody>
                {parsedZones
                  .filter((z) => zoneFilterType === 'ALL' || z.type === zoneFilterType)
                  .filter((z) => zoneFilterState === 'ALL' || z.lifecycle_state === zoneFilterState)
                  .map((z) => (
                    <tr
                      key={z.zone_id}
                      onClick={() => {
                        setSelectedZoneId(z.zone_id);
                        setScreen('06_DETAIL');
                      }}
                      className="cursor-pointer border-b border-[#292E38]/40 hover:bg-[#151922]"
                    >
                      <td className="py-2 font-mono-num text-[#F4D675]">{z.zone_id}</td>
                      <td className="py-2 font-en font-semibold">{z.type}</td>
                      <td className="py-2 font-mono-num" dir="ltr">[{z.lower_boundary.toFixed(2)} .. {z.upper_boundary.toFixed(2)}]</td>
                      <td className="py-2 font-mono-num">{z.normalized_width}</td>
                      <td className="py-2 font-mono-num">{z.age_bars} / {z.freshness_visits}</td>
                      <td className="py-2">
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(z.lifecycle_state)}`}>
                          {z.lifecycle_state}
                        </span>
                      </td>
                      <td className="py-2">
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${emp003BadgeStyle(z.evidence_classification)}`}>
                          {z.evidence_classification}
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN 6: ZONE DETAIL & LIFECYCLE */}
      {screen === '06_DETAIL' && (
        <div className="space-y-4">
          {activeZone ? (
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
                <div>
                  <span className="font-en text-sm font-bold text-[#F4D675]">{activeZone.zone_id} · {activeZone.type}</span>
                  <div className="text-[#9298A5]">{activeZone.detection_method} · {activeZone.boundary_method}</div>
                </div>
                <span className={`rounded border px-2.5 py-1 font-bold ${emp003BadgeStyle(activeZone.lifecycle_state)}`}>
                  {activeZone.lifecycle_state}
                </span>
              </div>

              <div className="grid gap-3 md:grid-cols-4">
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">الحدود [L / M / U]</div>
                  <div className="mt-1 font-mono-num font-bold">{activeZone.lower_boundary} / {activeZone.midpoint} / {activeZone.upper_boundary}</div>
                </div>
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">حد الإبطال (Alpha={activeZone.invalidation_alpha})</div>
                  <div className="mt-1 font-mono-num font-bold text-[#E34D59]">{activeZone.invalidation_boundary}</div>
                </div>
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">العمر / الزيارات المستقلة / الاختراق</div>
                  <div className="mt-1 font-mono-num font-bold">{activeZone.age_bars} bars / {activeZone.freshness_visits} / {activeZone.max_mitigation_pct}%</div>
                </div>
                <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                  <div className="text-[#9298A5]">الأصل السببي (KnownAtTime)</div>
                  <div className="mt-1 font-mono-num text-[11px]" dir="ltr">{activeZone.known_at_time}</div>
                </div>
              </div>

              {/* 8-Component Evidence Vector E(Z) */}
              <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="mb-2 font-bold text-[#F4D675]">متجه الأدلة الكمي غير الموزون E(Z) = [R, D, F, A, P, V, S, Q]</div>
                <div className="grid grid-cols-4 gap-2 md:grid-cols-8">
                  {Object.entries(activeZone.evidence_vector).map(([k, v]) => (
                    <div key={k} className="rounded border border-[#292E38] bg-[#11141B] p-2 text-center">
                      <div className="font-en font-bold text-[#D4AF37]">{k}</div>
                      <div className="font-mono-num text-[#F5F5F5]">{String(v)}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Immutable Zone Versions */}
              <div className="rounded-lg border border-[#292E38] bg-[#0B0D12] p-3">
                <div className="mb-2 font-bold text-[#F5F5F5]">سجل إصدارات المنطقة غير القابل للحذف</div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {state.zoneVersions
                    .filter((zv) => zv.zone_id === activeZone.zone_id)
                    .map((zv) => (
                      <div key={zv.version_id} className="flex justify-between border-b border-[#292E38]/40 py-1 text-[11px]">
                        <span>V{zv.version_number} · {zv.lifecycle_state}</span>
                        <span className="text-[#9298A5]">{zv.change_reason}</span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6 text-center text-xs text-[#9298A5]">
              اختر منطقة من الشارت أو من سجل المناطق لعرض تفاصيلها الكاملة.
            </div>
          )}
        </div>
      )}

      {/* SCREENS 7..16 */}
      {!['01_OVERVIEW', '02_IMPORT', '03_QUALITY', '04_DISCOVERY', '05_REGISTRY', '06_DETAIL'].includes(screen) && (
        <Emp003ScreensExtended
          screen={screen}
          state={state}
          selectedDatasetId={selectedDatasetId}
          selectedZoneId={activeZone?.zone_id || ''}
          busy={busy}
          runAction={runAction}
          refresh={refresh}
          setFeedback={setFeedback}
        />
      )}
    </div>
  );
};
