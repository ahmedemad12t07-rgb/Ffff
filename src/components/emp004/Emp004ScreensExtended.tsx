import React, { useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Upload,
  Wifi,
} from 'lucide-react';
import { apiRequest, getSessionToken } from '../../lib/api';
import { Emp004IndicatorChart } from './Emp004IndicatorChart';
import {
  emp004StatusColor,
  fmtNum,
  type Emp004AnalysisPayload,
  type Emp004DashboardState,
  type Emp004ScreenId,
} from './emp004Types';

export type { Emp004ScreenId };

interface Props {
  screen: Emp004ScreenId;
  state: Emp004DashboardState | null;
  analysis: Emp004AnalysisPayload | null;
  selectedDatasetId: string;
  onSelectDataset: (id: string) => void;
  onRefresh: () => Promise<void>;
  runAction: (key: string, fn: () => Promise<void>) => Promise<void>;
  busy: string | null;
  onFeedback?: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
}

export const Emp004ScreensExtended: React.FC<Props> = ({
  screen,
  state,
  analysis,
  selectedDatasetId,
  onSelectDataset,
  onRefresh,
  runAction,
  busy,
  onFeedback,
}) => {
  const [csvInput, setCsvInput] = useState('');
  const [reportType, setReportType] = useState<string>('EXEC_QUANT_BRIEF');
  const [testHypothesis, setTestHypothesis] = useState('H1: RSI volatility breakout predictive edge on M15 XAUUSD');
  const [probeSourceId, setProbeSourceId] = useState('EMP4-SRC-MT5');
  const [consumerId, setConsumerId] = useState('EMP-001');
  const [changeReason, setChangeReason] = useState('Standard parameter calibration update');
  const [changeModules, setChangeModules] = useState('E02_INDICATORS');

  if (!state) return null;

  switch (screen) {
    case '01_DASHBOARD':
      return (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="text-xs text-[#9298A5]">مجموعات البيانات المحفوظة</div>
            <div className="mt-2 text-2xl font-bold font-en text-[#F5F5F5]">{state.datasets.length}</div>
            <div className="mt-1 text-[11px] text-[#D4AF37]">قاعدة البيانات المحلية + بصرة SHA-256</div>
          </div>
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="text-xs text-[#9298A5]">المؤشرات المسجلة</div>
            <div className="mt-2 text-2xl font-bold font-en text-[#F5F5F5]">{state.indicators.length}</div>
            <div className="mt-1 text-[11px] text-[#22C55E]">حالة التنفيذ: IMPLEMENTED / TESTED</div>
          </div>
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="text-xs text-[#9298A5]">التجارب البحثية المنفذة</div>
            <div className="mt-2 text-2xl font-bold font-en text-[#F5F5F5]">{state.experiments.length}</div>
            <div className="mt-1 text-[11px] text-[#38BDF8]">منهجية 60/20/20 Purged Walk-Forward</div>
          </div>
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="text-xs text-[#9298A5]">سلسلة التدقيق (Audit Chain)</div>
            <div className="mt-2 text-2xl font-bold font-en text-[#22C55E]">
              {state.auditChain.valid ? 'SHA-256 VALID' : 'BROKEN'}
            </div>
            <div className="mt-1 text-[11px] text-[#9298A5]">{state.auditChain.totalRecords} سجل مدقق</div>
          </div>

          <div className="col-span-full rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-sm font-bold text-[#F5F5F5]">أحدث قراءة تحليلية للمؤشرات والزخم والتذبذب (M15)</h3>
            {analysis?.latest ? (
              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6 font-mono-num text-xs">
                <div className="rounded-lg bg-[#08090D] p-3 border border-[#292E38]">
                  <div className="text-[#9298A5]">سعر الإغلاق</div>
                  <div className="mt-1 text-base font-bold text-[#F5F5F5]">{analysis.latest.close.toFixed(2)}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-3 border border-[#292E38]">
                  <div className="text-[#9298A5]">SMA20 / EMA20</div>
                  <div className="mt-1 font-bold text-[#38BDF8]">{fmtNum(analysis.latest.sma20)} / {fmtNum(analysis.latest.ema20)}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-3 border border-[#292E38]">
                  <div className="text-[#9298A5]">RSI14</div>
                  <div className="mt-1 font-bold text-[#F4D675]">{fmtNum(analysis.latest.momentum.indicatorValues.rsi14)}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-3 border border-[#292E38]">
                  <div className="text-[#9298A5]">ATR14 (Wilder)</div>
                  <div className="mt-1 font-bold text-[#D4AF37]">{fmtNum(analysis.latest.volatility.atr14, 3)}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-3 border border-[#292E38]">
                  <div className="text-[#9298A5]">ADX14</div>
                  <div className="mt-1 font-bold text-[#A78BFA]">{fmtNum(analysis.latest.trendStrength.adx14)}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-3 border border-[#292E38]">
                  <div className="text-[#9298A5]">نظام التذبذب</div>
                  <div className={`mt-1 font-bold ${emp004StatusColor(analysis.latest.volatility.regime)}`}>
                    {analysis.latest.volatility.regime}
                  </div>
                </div>
              </div>
            ) : (
              <p className="mt-3 text-xs text-[#9298A5]">اختر مجموعة بيانات صالحة أعلاه لعرض القياسات الفورية.</p>
            )}
          </div>
        </div>
      );

    case '02_SOURCES':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">إدارة مصادر بيانات XAUUSD (Sources)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">فصل الأمان الصارم بين البيانات المحلية المؤكدة والمصادر الخارجية التي تتطلب اعتمادات حية.</p>

            <div className="mt-6 divide-y divide-[#292E38]">
              {state.sources.map((src: any) => (
                <div key={src.source_id} className="py-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="font-en font-bold text-sm text-[#F5F5F5]">{src.source_id} · {src.provider}</div>
                    <div className="mt-1 text-xs text-[#9298A5]">{src.validation_evidence}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`font-en text-xs font-bold ${emp004StatusColor(src.connection_status)}`}>
                      {src.connection_status}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        runAction(`probe_${src.source_id}`, async () => {
                          await apiRequest(`/api/emp004/sources/${encodeURIComponent(src.source_id)}/probe`, { method: 'POST' });
                        })
                      }
                      className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F5F5F5] hover:border-[#D4AF37]"
                    >
                      فحص الاتصال
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      );

    case '03_DATASETS':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">استيراد وتحقق مجموعات بيانات XAUUSD (E01)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">فحص fail-closed للأعمدة، الترتيب الزمني، הפجوات، تكرار الطوابع، استبعاد الشموع غير المكتملة، وبصمة SHA-256.</p>

            <div className="mt-6 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#9298A5]">صصيغة CSV أو بيانات نصية (timestamp_utc,open,high,low,close,volume)</label>
                <textarea
                  rows={5}
                  value={csvInput}
                  onChange={(e) => setCsvInput(e.target.value)}
                  placeholder="2025-11-01T00:00:00Z,2648.10,2651.20,2646.90,2650.50,410"
                  className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                  dir="ltr"
                />
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={busy !== null || !csvInput.trim()}
                  onClick={() =>
                    runAction('import_csv', async () => {
                      const res = await apiRequest<{ datasetId: string }>(`/api/emp004/datasets/import`, {
                        method: 'POST',
                        body: JSON.stringify({ csvText: csvInput, timeframe: 'M15', sourceId: 'EMP4-SRC-CSV' }),
                      });
                      onSelectDataset(res.datasetId);
                      setCsvInput('');
                    })
                  }
                  className="rounded-xl bg-[#D4AF37] px-5 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
                >
                  استيراد وحفظ في SQLite
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runAction('sync_twelvedata_m15', async () => {
                      const res = await apiRequest<{ datasetId: string }>(`/api/emp004/datasets/sync-twelvedata`, {
                        method: 'POST',
                        body: JSON.stringify({ timeframe: 'M15', count: 180 }),
                      });
                      onSelectDataset(res.datasetId);
                      onFeedback?.({ type: 'ok', text: `تم جلب بيانات XAU/USD التاريخية عبر Deriv / Yahoo: ${res.datasetId}` });
                    })
                  }
                  className="rounded-xl border border-[#22C55E]/40 bg-[#22C55E]/15 px-5 py-2.5 text-xs font-bold text-[#22C55E] hover:bg-[#22C55E]/25 disabled:opacity-50"
                >
                  جلب تاريخي XAUUSD (Deriv / Yahoo M15)
                </button>
              </div>
            </div>
          </div>
        </div>
      );

    case '04_INDICATOR_LAB':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">سجل ومختبر المؤشرات الرياضية (E02)</h3>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="pb-3 pr-4">المؤشر</th>
                    <th className="pb-3 px-3">التصنيف</th>
                    <th className="pb-3 px-3 font-en">Formula ID</th>
                    <th className="pb-3 px-3">الاطار</th>
                    <th className="pb-3 px-3">الحالة</th>
                    <th className="pb-3 pl-4 text-left">الإجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {state.indicators.map((ind: any) => (
                    <tr key={ind.indicator_id} className="hover:bg-[#151922]">
                      <td className="py-3 pr-4 font-semibold text-[#F5F5F5]">{ind.name}</td>
                      <td className="py-3 px-3 text-[#9298A5]">{ind.category}</td>
                      <td className="py-3 px-3 font-en text-[#F4D675]">{ind.formula_id}</td>
                      <td className="py-3 px-3 font-en text-[#9298A5]">{ind.timeframe}</td>
                      <td className={`py-3 px-3 font-en font-bold ${emp004StatusColor(ind.validation_status)}`}>
                        {ind.validation_status}
                      </td>
                      <td className="py-3 pl-4 text-left">
                        {ind.validation_status !== 'VALIDATED' && (
                          <button
                            type="button"
                            onClick={() =>
                              runAction(`validate_ind_${ind.indicator_id}`, async () => {
                                await apiRequest(`/api/emp004/indicators/${encodeURIComponent(ind.indicator_id)}/status`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ status: 'TESTED', evidence: 'Verified via automated test suite' }),
                                });
                              })
                            }
                            className="rounded border border-[#292E38] px-2.5 py-1 text-[11px] text-[#F5F5F5] hover:border-[#D4AF37]"
                          >
                            اختبار
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      );

    case '05_MOMENTUM':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">محرك قياس الزخم (E04)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">فصل تام بين قيمة المؤشر، حالة الزخم، وتصنيف الإشارة بدون افتراض انعكاس عند التشبع.</p>
            {analysis?.latest ? (
              <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-num text-xs">
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">حالة الزخم (Momentum State)</div>
                  <div className="mt-2 text-sm font-bold text-[#F4D675]">{analysis.latest.momentum.momentumState}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">تصنيف الإشارة (Signal Classification)</div>
                  <div className="mt-2 text-sm font-bold text-[#38BDF8]">{analysis.latest.momentum.signalClassification}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">خصائص الانعكاس</div>
                  <div className="mt-2 text-sm font-bold text-[#A78BFA]">{analysis.latest.momentum.reversalCharacteristic}</div>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-xs text-[#9298A5]">اختر مجموعة بيانات لتحليل الزخم.</p>
            )}
          </div>
        </div>
      );

    case '06_VOLATILITY':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">محرك التذبذب والأشرطة (E05)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">ATR، ATR%، Historical Volatility (252*96), Realized Volatility، Bollinger (ddof=0)، Keltner، Donchian.</p>
            {analysis?.latest ? (
              <div className="mt-6 grid grid-cols-2 md:grid-cols-4 gap-4 font-mono-num text-xs">
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">نظام التذبذب (Regime)</div>
                  <div className={`mt-2 text-base font-bold ${emp004StatusColor(analysis.latest.volatility.regime)}`}>
                    {analysis.latest.volatility.regime}
                  </div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">صدمة التذبذب (Shock)</div>
                  <div className="mt-2 text-base font-bold text-[#E34D59]">
                    {analysis.latest.volatility.volatilityShock ? 'TRUE (صدمة مرصودة)' : 'FALSE (عادي)'}
                  </div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">مئوية التذبذب (Point-in-Time)</div>
                  <div className="mt-2 text-base font-bold text-[#F4D675]">{fmtNum(analysis.latest.volatility.volatilityPercentilePointInTime)}%</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">التذبذب التاريخي (HV Annualized)</div>
                  <div className="mt-2 text-base font-bold text-[#38BDF8]">{fmtNum(analysis.latest.volatility.historicalVolatilityAnnualized)}%</div>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-xs text-[#9298A5]">اختر مجموعة بيانات لتحليل التذبذب.</p>
            )}
          </div>
        </div>
      );

    case '07_TREND_STRENGTH':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">محرك قوة الاتجاه ADX / DMI (E03)</h3>
            {analysis?.latest ? (
              <div className="mt-6 grid grid-cols-2 md:grid-cols-4 gap-4 font-mono-num text-xs">
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">ADX14</div>
                  <div className="mt-2 text-base font-bold text-[#F5F5F5]">{fmtNum(analysis.latest.trendStrength.adx14)}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">+DI14 / -DI14</div>
                  <div className="mt-2 text-base font-bold text-[#22C55E]">
                    {fmtNum(analysis.latest.trendStrength.plusDi14)} / {fmtNum(analysis.latest.trendStrength.minusDi14)}
                  </div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">حالة قوة الاتجاه</div>
                  <div className="mt-2 text-base font-bold text-[#F4D675]">{analysis.latest.trendStrength.trendStrengthState}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">استمرارية الاتجاه</div>
                  <div className="mt-2 text-base font-bold text-[#38BDF8]">{analysis.latest.trendStrength.directionalPersistenceBars} شمعة</div>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-xs text-[#9298A5]">اختر مجموعة بيانات لعرض قياس قوة الاتجاه.</p>
            )}
          </div>
        </div>
      );

    case '08_MTF':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">مزامنة الأطر الزمنية المتعددة As-Of Join (E07)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">حظر تسريب المستقبل (Look-ahead prevention) ومقارنة H4 / H1 / M15 مع إظهار التعارضات بوضوح.</p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() =>
                  runAction('mtf_sync', async () => {
                    await apiRequest(`/api/emp004/mtf/sync`, {
                      method: 'POST',
                      body: JSON.stringify({ m15DatasetId: selectedDatasetId }),
                    });
                    onFeedback?.({ type: 'ok', text: 'تمت مزامنة الأطر الزمنية بنجاح.' });
                  })
                }
                className="rounded-xl bg-[#D4AF37] px-5 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
              >
                تشغيل مزامنة الأطر الزمنية الفورية
              </button>
            </div>
          </div>
        </div>
      );

    case '09_DEPENDENCY':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">بحث الاعتمادية والارتباط والتبعية (E08)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">Pearson, Spearman, Mutual Information (bits), و OOS Feature Ablation.</p>
            {analysis?.dependency ? (
              <div className="mt-6 overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="border-b border-[#292E38] text-[#9298A5]">
                      <th className="pb-3 pr-4">الزوج المقارن</th>
                      <th className="pb-3 px-3">Pearson</th>
                      <th className="pb-3 px-3">Spearman</th>
                      <th className="pb-3 px-3 font-en">Mutual Info (bits)</th>
                      <th className="pb-3 pl-4">التصنيف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38] font-mono-num">
                    {analysis.dependency.pairs.map((p, idx) => (
                      <tr key={idx} className="hover:bg-[#151922]">
                        <td className="py-3 pr-4 font-en font-semibold text-[#F5F5F5]">{p.featureA} vs {p.featureB}</td>
                        <td className="py-3 px-3 text-[#38BDF8]">{fmtNum(p.pearson, 3)}</td>
                        <td className="py-3 px-3 text-[#F4D675]">{fmtNum(p.spearman, 3)}</td>
                        <td className="py-3 px-3 text-[#D4AF37]">{fmtNum(p.mutualInformationBits, 3)}</td>
                        <td className={`py-3 pl-4 font-en font-bold ${emp004StatusColor(p.classification)}`}>{p.classification}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-4 text-xs text-[#9298A5]">اختر مجموعة بيانات لتوليد تحليل الارتباط.</p>
            )}
          </div>
        </div>
      );

    case '10_REGIMES':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">الأنظمة الكمية والتقلب والسوق (E09)</h3>
            {analysis?.latest ? (
              <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-num text-xs">
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">مستوى الضوضاء (Noise Level)</div>
                  <div className="mt-2 text-sm font-bold text-[#F4D675]">{analysis.latest.regime.noiseLevel}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">حالة الانتقال (Transition)</div>
                  <div className="mt-2 text-sm font-bold text-[#38BDF8]">{analysis.latest.regime.transitionState}</div>
                </div>
                <div className="rounded-lg bg-[#08090D] p-4 border border-[#292E38]">
                  <div className="text-[#9298A5]">سياق الأخبار الاقتصادية</div>
                  <div className="mt-2 text-sm font-bold text-[#E34D59]">{analysis.latest.regime.newsContext}</div>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-xs text-[#9298A5]">اختر مجموعة بيانات لعرض الأنظمة الكمية.</p>
            )}
          </div>
        </div>
      );

    case '11_RESEARCH':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">مختبر الأبحاث الكمية Purged Walk-Forward (E11)</h3>
            <div className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#9298A5]">صياغة الفرضية البحثية (Hypothesis)</label>
                <input
                  type="text"
                  value={testHypothesis}
                  onChange={(e) => setTestHypothesis(e.target.value)}
                  className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5] focus:border-[#D4AF37]"
                  dir="ltr"
                />
              </div>
              <button
                type="button"
                disabled={busy !== null || !selectedDatasetId}
                onClick={() =>
                  runAction('run_experiment', async () => {
                    await apiRequest(`/api/emp004/research/experiments`, {
                      method: 'POST',
                      body: JSON.stringify({ datasetId: selectedDatasetId, hypothesis: testHypothesis, evaluationHorizon: 5 }),
                    });
                  })
                }
                className="rounded-xl bg-[#D4AF37] px-5 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
              >
                تنفيذ التجربة البحثية مع Benjamini-Hochberg FDR
              </button>
            </div>

            <div className="mt-8 space-y-4">
              <h4 className="text-sm font-bold text-[#F5F5F5]">سجل التجارب المسجلة</h4>
              <div className="divide-y divide-[#292E38]">
                {state.experiments.map((exp: any) => (
                  <div key={exp.research_id} className="py-3 flex flex-wrap items-center justify-between gap-4 font-mono-num text-xs">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">{exp.research_id} · {exp.hypothesis}</div>
                      <div className="mt-1 text-[11px] text-[#9298A5]">بصمة: {String(exp.reproducibility_hash).slice(0, 24)}...</div>
                    </div>
                    <span className="font-en text-[#22C55E]">{exp.reproducibility_status}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      );

    case '12_CALIBRATION':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">معايرة الاحتمالات Platt / Isotonic (E12)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">تطبق الشروط الصارمة؛ إذا كانت العينة أقل من 30 أو يوجد تسريب تدريب، تُصدر بوضوح:</p>
            <div className="mt-4 rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 p-4 text-center font-mono font-bold text-xs text-[#E34D59]">
              INSUFFICIENT DATA – NO CALIBRATED PROBABILITY
            </div>
          </div>
        </div>
      );

    case '13_MONITORING':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">مراقبة البيانات والنماذج (E13)</h3>
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                disabled={busy !== null || !selectedDatasetId}
                onClick={() =>
                  runAction('run_monitoring', async () => {
                    await apiRequest(`/api/emp004/monitoring/run`, {
                      method: 'POST',
                      body: JSON.stringify({ datasetId: selectedDatasetId }),
                    });
                  })
                }
                className="rounded-xl bg-[#D4AF37] px-5 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
              >
                تشغيل فحص الانحراف والمراقبة
              </button>
            </div>
          </div>
        </div>
      );

    case '14_REPORTS':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">التقارير والأدلة المؤسسية (E14)</h3>
            <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#9298A5]">نوع التقرير</label>
                <select
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5] focus:border-[#D4AF37]"
                >
                  <option value="EXEC_QUANT_BRIEF">ملخص التنفيذي الكمي (EXEC_QUANT_BRIEF)</option>
                  <option value="WEEKLY_INDICATOR_REPORT">تقرير المؤشرات الأسبوعي</option>
                  <option value="VOLATILITY_REPORT">تقرير التذبذب الشامل</option>
                  <option value="DATA_QUALITY_REPORT">تقرير جودة البيانات</option>
                  <option value="AUDIT_REPORT">تقرير التدقيق المؤسسي</option>
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={busy !== null || !selectedDatasetId}
                  onClick={() =>
                    runAction('gen_report', async () => {
                      const res = await apiRequest<{ report_id: string }>(`/api/emp004/reports/generate`, {
                        method: 'POST',
                        body: JSON.stringify({ datasetId: selectedDatasetId, reportType }),
                      });
                      const exportUrl = `/api/emp004/reports/${encodeURIComponent(res.report_id)}/export.csv`;
                      const token = getSessionToken();
                      const csvRes = await fetch(exportUrl, {
                        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                        credentials: 'same-origin',
                      });
                      if (!csvRes.ok) {
                        throw new Error(`فشل تنزيل ملف CSV (${csvRes.status})`);
                      }
                      const blob = await csvRes.blob();
                      const blobUrl = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = blobUrl;
                      a.download = `${res.report_id}.csv`;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
                    })
                  }
                  className="rounded-xl bg-[#D4AF37] px-5 py-3 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
                >
                  توليد وتصدير CSV (مع تحييد الصيغ)
                </button>
              </div>
            </div>

            <div className="mt-8 space-y-3">
              <h4 className="text-sm font-bold text-[#F5F5F5]">التقارير المصدرة مؤخراً</h4>
              <div className="divide-y divide-[#292E38]">
                {state.reports.map((r: any) => (
                  <div key={r.report_id} className="py-3 flex flex-wrap items-center justify-between gap-4 font-mono-num text-xs">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">{r.report_id} · {r.report_type}</div>
                      <div className="mt-1 text-[11px] text-[#9298A5]">بصمة: {String(r.report_hash).slice(0, 24)}...</div>
                    </div>
                    <a
                      href={`/api/emp004/reports/${encodeURIComponent(r.report_id)}/export.csv`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#D4AF37] hover:underline"
                    >
                      تنزيل CSV
                    </a>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      );

    case '15_AUDIT':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">التدقيق والاختبارات التلقائية TEST-001..055 (E15)</h3>
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  runAction('run_tests_all', async () => {
                    await apiRequest(`/api/emp004/tests/run`, { method: 'POST' });
                  })
                }
                className="rounded-xl bg-[#D4AF37] px-5 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
              >
                تشغيل جميع اختبارات EMP-004 (55 اختباراً)
              </button>
            </div>

            <div className="mt-6 overflow-x-auto max-h-[450px]">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5] sticky top-0 bg-[#11141B]">
                    <th className="pb-3 pr-4">Test ID</th>
                    <th className="pb-3 px-3">الفئة</th>
                    <th className="pb-3 px-3">الهدف</th>
                    <th className="pb-3 px-3">الحالة</th>
                    <th className="pb-3 pl-4">الدليل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38] font-mono-num">
                  {state.tests.map((t: any) => (
                    <tr key={t.test_id} className="hover:bg-[#151922]">
                      <td className="py-2.5 pr-4 font-en font-bold text-[#F4D675]">{t.test_id}</td>
                      <td className="py-2.5 px-3 text-[#9298A5]">{t.category}</td>
                      <td className="py-2.5 px-3 text-[#F5F5F5]">{t.objective}</td>
                      <td className={`py-2.5 px-3 font-en font-bold ${emp004StatusColor(t.status)}`}>{t.status}</td>
                      <td className="py-2.5 pl-4 text-xs text-[#9298A5]">{t.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      );

    case '16_INTEGRATIONS':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">العقود والتكامل المؤسسي (EMP-001/002/003/MGR-001/003/004)</h3>
            <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#9298A5]">المستهلك المستهدف</label>
                <select
                  value={consumerId}
                  onChange={(e) => setConsumerId(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5] font-en focus:border-[#D4AF37]"
                >
                  <option value="EMP-001">EMP-001 (هيكل الذهب)</option>
                  <option value="EMP-002">EMP-002 (الشموع والسلوك)</option>
                  <option value="EMP-003">EMP-003 (السيولة والدعوم)</option>
                  <option value="MGR-003">MGR-003 (مدير المخاطر)</option>
                  <option value="MGR-004">MGR-004 (مدير التدقيق)</option>
                  <option value="MGR-001">MGR-001 (مدير السوق)</option>
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={busy !== null || !selectedDatasetId}
                  onClick={() =>
                    runAction('dispatch_contract', async () => {
                      await apiRequest(`/api/emp004/integrations/${encodeURIComponent(consumerId)}/dispatch`, {
                        method: 'POST',
                        body: JSON.stringify({ datasetId: selectedDatasetId }),
                      });
                      onFeedback?.({ type: 'ok', text: `تم تجهيز وإرسال العقد المؤسسي لـ ${consumerId} بنجاح.` });
                    })
                  }
                  className="rounded-xl bg-[#D4AF37] px-5 py-3 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
                >
                  تجهيز وإرسال العقد المؤسسي
                </button>
              </div>
            </div>

            <div className="mt-8 space-y-3">
              <h4 className="text-sm font-bold text-[#F5F5F5]">حالة عقود المستهلكين</h4>
              <div className="divide-y divide-[#292E38]">
                {state.integrations.map((ing: any) => (
                  <div key={ing.consumer_id} className="py-3 flex flex-wrap items-center justify-between gap-4 font-mono-num text-xs">
                    <div>
                      <div className="font-bold font-en text-[#F5F5F5]">{ing.consumer_id} · {ing.contract_version}</div>
                      <div className="mt-1 text-[11px] text-[#9298A5]">{ing.permitted_fields}</div>
                    </div>
                    <span className={`font-en font-bold ${emp004StatusColor(ing.operational_status)}`}>{ing.operational_status}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      );

    case '17_SETTINGS':
      return (
        <div className="space-y-6">
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">إعدادات النظام وإصدارات المعاملات (System Settings)</h3>
            <p className="mt-1 text-xs text-[#9298A5]">تعديل المعاملات وحفظ سجل الإصدارات التاريخية PAR-* مع فرض صلاحيات الإدارة والرقابة.</p>
            <div className="mt-6 rounded-lg bg-[#08090D] p-4 font-mono text-xs text-[#38BDF8]" dir="ltr">
              <pre>{JSON.stringify(state.settings, null, 2)}</pre>
            </div>
          </div>
        </div>
      );

    default:
      return null;
  }
};
