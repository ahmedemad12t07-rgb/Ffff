import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  Lock,
  Play,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import {
  emp002BadgeClass,
  type Emp002DashboardState,
  type Emp002FullReportItem,
} from './emp002Types';

interface ExtendedProps {
  state: Emp002DashboardState;
  latestReport: Emp002FullReportItem | null;
  selectedSeriesId: string;
  h1SeriesId: string;
  h4SeriesId: string;
  busy: string | null;
  runAction: (key: string, fn: () => Promise<void>) => Promise<void>;
  setFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
  setActiveReport: (r: Emp002FullReportItem) => void;
}

/* ── Sections 07, 08, 09, 10: Patterns, Lifecycle, Price Action, Breakout & Retest ── */
export const PatternsAndPriceActionTab: React.FC<ExtendedProps> = ({ state, latestReport }) => {
  const [familyFilter, setFamilyFilter] = useState<string>('ALL');
  const defs = state.patternDefinitions.filter((p) => familyFilter === 'ALL' || p.family === familyFilter);
  const events = latestReport?.patterns ?? state.events;
  const priceAction = latestReport?.price_action ?? [];
  const breakouts = latestReport?.breakout_and_retest ?? [];

  return (
    <div className="space-y-6">
      {/* Section 07: Pattern Library (37 Patterns) */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">07 · مكتبة الأنماط الرياضية المعتمدة ({state.patternDefinitions.length} نمطاً عبر 4 عائلات)</h2>
            <p className="text-xs text-[#9298A5]">كل نمط معرف بقواعد الجسم والفتيل والنطاق ونسبة القبول والإبطال والانتهاء وإصدار التعريف.</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {['ALL', 'SINGLE_CANDLE', 'TWO_CANDLE', 'THREE_CANDLE', 'ADVANCED_PRICE_ACTION'].map((fam) => (
              <button
                key={fam}
                type="button"
                onClick={() => setFamilyFilter(fam)}
                className={`rounded-lg border px-2.5 py-1 font-en text-[11px] font-semibold ${
                  familyFilter === fam
                    ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]'
                    : 'border-[#292E38] bg-[#151922] text-[#9298A5] hover:text-[#F5F5F5]'
                }`}
              >
                {fam}
              </button>
            ))}
          </div>
        </div>
        <div className="max-h-[340px] overflow-auto rounded-lg border border-[#292E38]">
          <table className="w-full text-right text-xs">
            <thead className="sticky top-0 bg-[#151922] text-[#9298A5]">
              <tr>
                <th className="p-2.5">المعرف</th>
                <th className="p-2.5">الاسم</th>
                <th className="p-2.5">العائلة</th>
                <th className="p-2.5">الشموع</th>
                <th className="p-2.5">الانحياز</th>
                <th className="p-2.5">قاعدة الإبطال</th>
                <th className="p-2.5">الانتهاء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {defs.map((p) => (
                <tr key={p.pattern_id} className="hover:bg-[#151922]/60">
                  <td className="p-2.5 font-mono-num text-[#F4D675]" dir="ltr">{p.pattern_id}</td>
                  <td className="p-2.5">
                    <div className="font-semibold text-[#F5F5F5]">{p.name_ar}</div>
                    <div className="font-en text-[10px] text-[#9298A5]">{p.name_en}</div>
                  </td>
                  <td className="p-2.5 font-en text-[11px] text-[#9298A5]">{p.family}</td>
                  <td className="p-2.5 font-mono-num">{p.required_candle_count}</td>
                  <td className="p-2.5 font-en text-[11px]">{p.direction_bias}</td>
                  <td className="p-2.5 text-[11px] text-[#9298A5]">{p.invalidation_rule}</td>
                  <td className="p-2.5 font-mono-num">{p.expiration_bars} bars</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 08: Pattern Event Log & Lifecycle */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">08 · سجل أحداث الأنماط ودورة الحياة (6 طوابع زمنية منفصلة + غموض داخل الشمعة)</h2>
            <p className="text-xs text-[#9298A5]">تتبع FORMING / CANDIDATE / CONFIRMED / INVALIDATED / EXPIRED / AMBIGUOUS مع علامة AMBIGUOUS_INTRABAR_SEQUENCE عند غياب Tick Data.</p>
          </div>
          <span className="font-mono-num text-xs text-[#9298A5]">الأحداث المعروضة: {events.length} · المراجعات غير القابلة للحذف: {state.eventRevisions.length}</span>
        </div>
        {events.length === 0 ? (
          <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">
            لم يتم رصد أحداث أنماط بعد. قم بتحميل عينة أو استيراد CSV ثم شغّل التحليل الكامل.
          </div>
        ) : (
          <div className="max-h-[340px] overflow-auto rounded-lg border border-[#292E38]">
            <table className="w-full text-right text-xs">
              <thead className="sticky top-0 bg-[#151922] text-[#9298A5]">
                <tr>
                  <th className="p-2.5">النمط</th>
                  <th className="p-2.5">الحالة</th>
                  <th className="p-2.5">الاتجاه</th>
                  <th className="p-2.5">حالة داخل الشمعة</th>
                  <th className="p-2.5">وقت الحدوث / التأكيد / التوفر</th>
                  <th className="p-2.5">سبب الإبطال / الإصدار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]">
                {events.slice(0, 35).map((ev) => (
                  <tr key={ev.event_id} className="hover:bg-[#151922]/60">
                    <td className="p-2.5">
                      <div className="font-semibold text-[#F5F5F5]">{ev.pattern_name}</div>
                      <div className="font-mono-num text-[10px] text-[#9298A5]" dir="ltr">{ev.pattern_id} · {ev.event_id}</div>
                    </td>
                    <td className="p-2.5">
                      <span className={`inline-block rounded border px-2 py-0.5 font-en text-[10px] font-semibold ${emp002BadgeClass(ev.lifecycle_state)}`}>
                        {ev.lifecycle_state}
                      </span>
                    </td>
                    <td className="p-2.5 font-en text-[11px]">{ev.direction}</td>
                    <td className="p-2.5">
                      <span className={`inline-block rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(ev.intrabar_status)}`}>
                        {ev.intrabar_status}
                      </span>
                    </td>
                    <td className="p-2.5 font-mono-num text-[10px] text-[#9298A5]" dir="ltr">
                      <div>Occ: {ev.occurrence_time.slice(0, 19)}</div>
                      <div>Conf: {ev.confirmation_time ? ev.confirmation_time.slice(0, 19) : 'NULL'}</div>
                      <div>Avail: {ev.availability_time.slice(0, 19)}</div>
                    </td>
                    <td className="p-2.5 text-[11px] text-[#9298A5]">
                      {ev.invalidation_reason || `rev#${ev.revision_number} · ${ev.config_version}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 09 & Section 10 Side-by-Side */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Section 09: Price Action Behavior Panel (12 behaviors) */}
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">09 · لوحة سلوك السعر (12 سلوكاً مبنياً على أدلة OHLC فقط)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">لا يدّعي تدفق أوامر غير مرئي (Orderflow/Liquidity Sweep) ويعرض التفسير البديل وشروط الإبطال.</p>
          {priceAction.length === 0 ? (
            <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">شغّل التحليل الكامل لعرض السلوكيات الـ 12.</div>
          ) : (
            <div className="max-h-[340px] space-y-2.5 overflow-auto">
              {priceAction.map((pa) => (
                <div key={pa.behavior_type} className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-en text-xs font-bold text-[#F4D675]">{pa.behavior_type}</span>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(pa.status)}`}>{pa.status}</span>
                  </div>
                  <p className="mt-1 text-xs text-[#F5F5F5]">{pa.observed_behavior}</p>
                  <div className="mt-1.5 text-[11px] text-[#9298A5]">التفسير البديل: {pa.alternative_explanation}</div>
                  <div className="mt-1 text-[10px] text-[#E34D59]">شرط الإبطال: {pa.invalidation_conditions[0]}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Section 10: Breakout & Retest Panel */}
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">10 · محرك الاختراق وإعادة الاختبار (مستويات مرجعية موثقة فقط)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">مجرد ملامسة المستوى يُصنّف RETEST_CANDIDATE فقط ولا يُعتمد كـ RETEST_CONFIRMED دون ارتداد واستمرارية موثقة.</p>
          {breakouts.length === 0 ? (
            <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">شغّل التحليل الكامل لتقييم الاختراق وإعادة الاختبار مقابل مستويات MGR-001/EMP-001/Range.</div>
          ) : (
            <div className="space-y-2.5">
              {breakouts.map((br) => (
                <div key={br.level_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-num text-xs font-bold text-[#F5F5F5]" dir="ltr">
                      {br.level_type} @ {br.reference_level}
                    </span>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(br.confirmation_status)}`}>
                      {br.confirmation_status}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#9298A5]">
                    المصدر: {br.source_module} · إغلاق خارج المستوى: {br.close_beyond_level ? 'نعم' : 'لا'} · مرشح إعادة اختبار: {br.retest_candidate ? 'نعم' : 'لا'} · عودة داخل النطاق: {br.return_inside_range ? 'نعم' : 'لا'}
                  </div>
                  <p className="mt-1 text-xs text-[#F4D675]">{br.continuation_evidence}</p>
                  <p className="mt-1 text-[10px] text-[#9298A5]">{br.limitations}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

/* ── Sections 11, 12, 13: MTF Sync, False Signal Detection, Evidence Dependency Map ── */
export const MtfAndEvidenceTab: React.FC<ExtendedProps> = ({
  state,
  latestReport,
  selectedSeriesId,
  h1SeriesId,
  h4SeriesId,
  busy,
  runAction,
  setFeedback,
}) => {
  const [mtfOutput, setMtfOutput] = useState<Record<string, unknown> | null>(null);
  const mtf = (mtfOutput as Emp002FullReportItem['mtf'] | null) ?? latestReport?.mtf ?? null;
  const falseRisks = latestReport?.false_signal_risks ?? [];
  const rawEvidence = latestReport?.supporting_evidence ?? [];
  const contradictions = latestReport?.contradictions ?? [];

  return (
    <div className="space-y-6">
      {/* Section 11: Multi-Timeframe Synchronization */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">11 · مزامنة الأطر الزمنية المتعددة (H4 · H1 · M15 — بدون استباق زمني)</h2>
            <p className="text-xs text-[#9298A5]">يستبعد أي شمعة لم تُغلق بعد قبل evaluationTime ويحفظ التعارضات بين الأطر دون إجبارها على التوافق (forced_agreement: false).</p>
          </div>
          <button
            type="button"
            disabled={busy !== null || !selectedSeriesId}
            onClick={() =>
              void runAction('mtf-sync', async () => {
                const res = await apiRequest<Record<string, unknown>>('/api/emp002/mtf-sync', {
                  method: 'POST',
                  body: JSON.stringify({
                    m15SeriesId: selectedSeriesId,
                    h1SeriesId: h1SeriesId || undefined,
                    h4SeriesId: h4SeriesId || undefined,
                  }),
                });
                setMtfOutput(res);
                setFeedback({ type: 'ok', text: `تم تنفيذ مزامنة MTF في نقطة زمنية منضبطة: ${String(res.alignment_status)}` });
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>تشغيل مزامنة H4 / H1 / M15</span>
          </button>
        </div>

        {!mtf ? (
          <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">لا توجد نتيجة مزامنة MTF بعد.</div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              {[
                { label: 'H4 (السياق الأعلى)', data: mtf.h4_context },
                { label: 'H1 (السياق المساند)', data: mtf.h1_context },
                { label: 'M15 (الإطار الأساسي)', data: mtf.m15_primary },
              ].map((tf) => (
                <div key={tf.label} className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F4D675]">{tf.label}</span>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(tf.data.available ? tf.data.bias : 'PENDING')}`}>
                      {tf.data.available ? tf.data.bias : 'UNAVAILABLE'}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-[11px] text-[#9298A5]">
                    <div>حالة التسلسل: <span className="text-[#F5F5F5]">{tf.data.sequence_state}</span></div>
                    <div className="font-mono-num" dir="ltr">Excluded Future: {tf.data.excluded_future} · Incomplete: {tf.data.excluded_incomplete}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
              <span className="font-bold text-[#F5F5F5]">حالة التوافق: </span>
              <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(mtf.alignment_status)}`}>{mtf.alignment_status}</span>
              <span className="mr-3 text-[#9298A5]">forced_agreement: {String(mtf.forced_agreement)}</span>
              {mtf.conflicts_preserved.length > 0 && (
                <ul className="mt-2 list-disc pr-5 text-[11px] text-[#F4D675]">
                  {mtf.conflicts_preserved.map((c, idx) => <li key={idx}>{c}</li>)}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Section 12 & 13 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">12 · كاشف الإشارات الكاذبة (12 نمط فشل ومخاطر)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">يرصد الإغلاقات الضعيفة، الاختراقات الفاشلة، الشموع غير المكتملة، تعارض السياق، وتكرار الفشل.</p>
          {falseRisks.length === 0 ? (
            <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">
              {latestReport ? 'لم تُرصد مخاطر إشارات كاذبة إضافية في العينة المختارة.' : 'شغّل التحليل الكامل لعرض مخاطر الإشارات الكاذبة.'}
            </div>
          ) : (
            <div className="max-h-[320px] space-y-2 overflow-auto">
              {falseRisks.map((r) => (
                <div key={r.finding_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-en text-xs font-bold text-[#F5F5F5]">{r.category}</span>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(r.severity)}`}>{r.severity}</span>
                  </div>
                  <p className="mt-1 text-xs text-[#9298A5]">{r.description}</p>
                  <div className="mt-1 font-mono-num text-[10px] text-[#F4D675]">{r.evidence}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">13 · خريطة اعتمادية الأدلة وتحليل التناقضات (منع تضخيم الثقة)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">المقاييس المشتقة من نفس الخاصية (مثل CLV وBodyRatio) تُوسم REDUNDANT_DERIVED_NOT_COUNTED ولا تُحسب كدليل مستقل.</p>
          {latestReport ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5">
                  <div className="text-[#9298A5]">سجلات الأدلة الخام</div>
                  <div className="font-mono-num text-base font-bold text-[#F5F5F5]">{latestReport.raw_evidence_record_count}</div>
                </div>
                <div className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 p-2.5">
                  <div className="text-[#F4D675]">مجموعات الأدلة المستقلة</div>
                  <div className="font-mono-num text-base font-bold text-[#F4D675]">{latestReport.independent_evidence_group_count}</div>
                </div>
                <div className="rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 p-2.5">
                  <div className="text-[#E34D59]">التناقضات المرصودة</div>
                  <div className="font-mono-num text-base font-bold text-[#E34D59]">{contradictions.length}</div>
                </div>
              </div>
              <div className="max-h-[220px] space-y-1.5 overflow-auto">
                {rawEvidence.map((ev) => (
                  <div key={ev.evidence_id} className="flex items-center justify-between gap-2 rounded border border-[#292E38] bg-[#151922] px-3 py-2 text-[11px]">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">{ev.description}</div>
                      <div className="font-mono-num text-[10px] text-[#9298A5]">Group: {ev.independent_group_id} · {ev.property_source}</div>
                    </div>
                    <span className={`shrink-0 rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(ev.weight_status)}`}>
                      {ev.weight_status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">شغّل التحليل الكامل لمعاينة تصفية الأدلة المكررة.</div>
          )}
          <div className="mt-2 text-[11px] text-[#9298A5]">إجمالي سجلات الأدلة والتناقضات المخزنة: {state.evidence.length} دليل · {state.contradictions.length} تناقض.</div>
        </section>
      </div>
    </div>
  );
};

/* ── Sections 14, 15, 16: Quant Lab, Calibration, Ground Truth ── */
export const QuantCalibrationAndTruthTab: React.FC<ExtendedProps> = ({
  state,
  selectedSeriesId,
  busy,
  runAction,
  setFeedback,
}) => {
  const [hypothesis, setHypothesis] = useState('هل أنماط الانعكاس على M15 XAUUSD تحقق عائداً إضافياً يفوق خط الأساس العشوائي خارج العينة؟');
  const [horizonBars, setHorizonBars] = useState(4);
  const [gtPatternId, setGtPatternId] = useState(state.patternDefinitions[0]?.pattern_id || 'PAT-01-PIN-BAR-BULL');
  const [gtDirection, setGtDirection] = useState<'BULLISH' | 'BEARISH' | 'NEUTRAL'>('BULLISH');
  const [gtReviewerId, setGtReviewerId] = useState('AUDITOR-INDEPENDENT');
  const [gtEventTime, setGtEventTime] = useState(new Date(Date.now() - 3600_000).toISOString());
  const [gtNotes, setGtNotes] = useState('مراجعة مستقلة عمياء على شموع XAUUSD M15');
  const [matchResult, setMatchResult] = useState<Record<string, unknown> | null>(null);

  return (
    <div className="space-y-6">
      {/* Section 14: Quantitative Pattern Research Lab */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">14 · مختبر الأبحاث الكمية والتحقق الإحصائي (Event Study · Bootstrap · Out-of-Sample · Baseline)</h2>
            <p className="text-xs text-[#9298A5]">يفصل DEVELOPMENT / VALIDATION / LOCKED_FINAL_TEST / INDEPENDENT_HOLDOUT، ويحفظ النتائج السلبية، ولا يدّعي ميزة غير مثبتة.</p>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <input
            type="text"
            value={hypothesis}
            onChange={(e) => setHypothesis(e.target.value)}
            placeholder="الفرضية البحثية..."
            className="md:col-span-2 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
          />
          <input
            type="number"
            min={1}
            max={24}
            value={horizonBars}
            onChange={(e) => setHorizonBars(Number(e.target.value || 4))}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 font-mono-num text-xs text-[#F5F5F5]"
          />
          <button
            type="button"
            disabled={busy !== null || !selectedSeriesId}
            onClick={() =>
              void runAction('run-research', async () => {
                const res = await apiRequest<{
                  experiment: { research_id: string; sample_size: number; negative_results: string };
                  validation: { edge_claim_status: string };
                  calibration: { status: string };
                }>('/api/emp002/research', {
                  method: 'POST',
                  body: JSON.stringify({ seriesId: selectedSeriesId, hypothesis, horizonBars }),
                });
                setFeedback({
                  type: 'ok',
                  text: `تم تسجيل التجربة ${res.experiment.research_id} (n=${res.experiment.sample_size} · الحکم الإحصائي: ${res.validation.edge_claim_status} · المعايرة: ${res.calibration.status}).`,
                });
              })
            }
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]"
          >
            <FlaskConical className="h-3.5 w-3.5" />
            <span>تشغيل تجربة كمية</span>
          </button>
        </div>

        <div className="mt-4 max-h-[260px] space-y-2 overflow-auto">
          {state.experiments.map((ex, idx) => {
            const val = state.validations.find((v) => v.research_id === ex.research_id);
            return (
              <div key={String(ex.research_id) + idx} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono-num font-bold text-[#F4D675]">{String(ex.research_id)} · {String(ex.dataset_split)}</span>
                  <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(String(val?.edge_claim_status || 'NO_PROVEN_EDGE'))}`}>
                    {String(val?.edge_claim_status || 'NO_PROVEN_EDGE')}
                  </span>
                </div>
                <p className="mt-1 text-[#F5F5F5]">{String(ex.hypothesis)}</p>
                <div className="mt-1 text-[11px] text-[#9298A5]">العينة: {String(ex.sample_size)} · النتائج السلبية والقيود: {String(ex.negative_results)}</div>
                <div className="mt-1 font-mono-num text-[10px] text-[#9298A5]" dir="ltr">Reproducibility SHA-256: {String(ex.reproducibility_hash).slice(0, 24)}...</div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 15 & Section 16 */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Section 15: Probability & Calibration Dashboard */}
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">15 · لوحة الاحتمالات والمعايرة الصارمة</h2>
          <p className="mb-3 text-xs text-[#9298A5]">لا يصدر أي احتمال معاير إذا كان حجم العينة أقل من 30 حدثاً مستقلاً (INSUFFICIENT_DATA_NO_CALIBRATED_PROBABILITY).</p>
          {state.calibrations.length === 0 ? (
            <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">لا توجد سجلات معايرة بعد.</div>
          ) : (
            <div className="max-h-[280px] space-y-2 overflow-auto">
              {state.calibrations.map((c) => (
                <div key={String(c.calibration_id)} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-num font-bold text-[#F5F5F5]">{String(c.calibration_id)} (n={String(c.sample_size)})</span>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(String(c.status))}`}>{String(c.status)}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#F4D675]">{String(c.reason)}</p>
                  <div className="mt-1 font-mono-num text-[10px] text-[#9298A5]" dir="ltr">
                    Calibrated Prob: {c.forward_outcome_probability === null ? 'NULL (Refused)' : String(c.forward_outcome_probability)} · Brier: {c.brier_score === null ? 'NULL' : String(c.brier_score)} · BaseRate: {c.base_rate === null ? 'NULL' : String(c.base_rate)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Section 16: Ground Truth & Matching Evaluation */}
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#F5F5F5]">16 · الحقيقة المرجعية المستقلة ومطابقة 1-to-1</h2>
              <p className="text-xs text-[#9298A5]">يمنع EMP-002 من كتابة تسميات Ground Truth لنفسه، ويقيس TP/FP/FN/Precision/Recall/F1/Delay.</p>
            </div>
            <button
              type="button"
              disabled={busy !== null || !selectedSeriesId}
              onClick={() =>
                void runAction('eval-gt', async () => {
                  const res = await apiRequest<Record<string, unknown>>(`/api/emp002/ground-truth/evaluate/${encodeURIComponent(selectedSeriesId)}?toleranceMinutes=45`);
                  setMatchResult(res);
                  setFeedback({ type: 'ok', text: 'تم حساب مطابقة Ground Truth الحتمية (1-to-1).' });
                })
              }
              className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-bold text-[#F4D675]"
            >
              تقييم المطابقة 1-to-1
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <select
              value={gtPatternId}
              onChange={(e) => setGtPatternId(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            >
              {state.patternDefinitions.map((p) => (
                <option key={p.pattern_id} value={p.pattern_id}>{p.pattern_id} · {p.name_ar}</option>
              ))}
            </select>
            <select
              value={gtDirection}
              onChange={(e) => setGtDirection(e.target.value as 'BULLISH' | 'BEARISH' | 'NEUTRAL')}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            >
              <option value="BULLISH">BULLISH</option>
              <option value="BEARISH">BEARISH</option>
              <option value="NEUTRAL">NEUTRAL</option>
            </select>
            <input
              type="text"
              value={gtReviewerId}
              onChange={(e) => setGtReviewerId(e.target.value)}
              placeholder="معرف المراجع المستقل (حاول EMP-002 لاختبار المنع)"
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            />
            <input
              type="text"
              value={gtEventTime}
              onChange={(e) => setGtEventTime(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs text-[#F5F5F5]"
              dir="ltr"
            />
          </div>
          <div className="mt-2 flex gap-2">
            <input
              type="text"
              value={gtNotes}
              onChange={(e) => setGtNotes(e.target.value)}
              className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            />
            <button
              type="button"
              disabled={busy !== null || !selectedSeriesId}
              onClick={() =>
                void runAction('add-gt', async () => {
                  await apiRequest('/api/emp002/ground-truth', {
                    method: 'POST',
                    body: JSON.stringify({
                      seriesId: selectedSeriesId,
                      timeframe: 'M15',
                      patternId: gtPatternId,
                      direction: gtDirection,
                      eventTime: gtEventTime,
                      reviewerId: gtReviewerId,
                      notes: gtNotes,
                    }),
                  });
                  setFeedback({ type: 'ok', text: 'تم تسجيل تسمية Ground Truth مستقلة بنجاح.' });
                })
              }
              className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
            >
              تسجيل Ground Truth
            </button>
          </div>

          {matchResult && (
            <div className="mt-3 rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 font-mono-num text-[11px] text-[#F4D675]" dir="ltr">
              TP: {String(matchResult.tp)} | FP: {String(matchResult.fp)} | FN: {String(matchResult.fn)} | Precision: {String(matchResult.precision ?? 'N/A')} | Recall: {String(matchResult.recall ?? 'N/A')} | F1: {String(matchResult.f1 ?? 'N/A')}
            </div>
          )}
          <div className="mt-2 text-[11px] text-[#9298A5]">التسميات المسجلة: {state.groundTruth.length}</div>
        </section>
      </div>
    </div>
  );
};

/* ── Sections 17, 18, 19, 21: Reports, Monitoring/Drift, Integration, Capabilities & Reality Matrix ── */
export const ReportsIntegrationAndRealityTab: React.FC<ExtendedProps> = ({
  state,
  busy,
  runAction,
  setFeedback,
  setActiveReport,
}) => {
  const [targetUnit, setTargetUnit] = useState<'MGR-001' | 'MGR-002' | 'MGR-003' | 'MGR-004' | 'CEO-001'>('MGR-001');
  const [idemKey, setIdemKey] = useState(`IDEM-EMP002-${new Date().toISOString().slice(0, 10)}`);

  return (
    <div className="space-y-6">
      {/* Section 17: Reproducible Reports Center */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">17 · مركز التقارير القابلة لإعادة الإنتاج (24 قسماً + SHA-256 Reproducibility Hash)</h2>
            <p className="text-xs text-[#9298A5]">كل تقرير يربط معرفات الشموع وإصدار الخوارزميات وإصدار التكوين وقيمة التجزئة الحتمية.</p>
          </div>
          <span className="font-mono-num text-xs text-[#9298A5]">التقارير المحفوظة: {state.reports.length}</span>
        </div>
        {state.reports.length === 0 ? (
          <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">لا توجد تقارير بعد.</div>
        ) : (
          <div className="max-h-[260px] space-y-2 overflow-auto">
            {state.reports.map((r) => (
              <div key={r.analysis_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                <div>
                  <div className="font-mono-num font-bold text-[#F4D675]">{r.analysis_id} · {r.instrument} ({r.timeframes.join('/')})</div>
                  <div className="text-[11px] text-[#F5F5F5]">{r.conclusion}</div>
                  <div className="font-mono-num text-[10px] text-[#9298A5]" dir="ltr">SHA-256: {r.reproducibility_hash} · Origin: {r.origin_tag}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveReport(r)}
                  className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
                >
                  عرض التقرير
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 18 & 19 */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">18 · المراقبة والانحراف (Monitoring & Drift Alerts)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">يراقب انحراف التذبذب ATR، ارتفاع معدل الإشارات الكاذبة، وتدهور جودة البيانات.</p>
          <div className="max-h-[240px] space-y-2 overflow-auto">
            {state.monitoring.length === 0 ? (
              <div className="rounded-lg border border-[#292E38] bg-[#151922] p-4 text-xs text-[#9298A5]">لا توجد تنبيهات مراقبة مسجلة بعد.</div>
            ) : (
              state.monitoring.map((m) => (
                <div key={String(m.monitoring_id)} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-en font-semibold text-[#F5F5F5]">{String(m.event_type)}</span>
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(String(m.severity))}`}>{String(m.severity)}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#9298A5]">{String(m.details)}</p>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">19 · مركز التكامل المؤسسي (Idempotent Contract Bus)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">إرسال تحليلات موثقة إلى MGR-001/002/003/004 أو CEO-001 بمفتاح منع التكرار.</p>
          <div className="flex flex-wrap gap-2">
            <select
              value={targetUnit}
              onChange={(e) => setTargetUnit(e.target.value as typeof targetUnit)}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
            >
              <option value="MGR-001">MGR-001 · استخبارات السوق</option>
              <option value="MGR-002">MGR-002 · الاستراتيجيات</option>
              <option value="MGR-003">MGR-003 · المخاطر</option>
              <option value="MGR-004">MGR-004 · التدقيق والجودة</option>
              <option value="CEO-001">CEO-001 · الرئيس التنفيذي</option>
            </select>
            <input
              type="text"
              value={idemKey}
              onChange={(e) => setIdemKey(e.target.value)}
              className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 font-mono-num text-xs text-[#F5F5F5]"
              dir="ltr"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('send-integration', async () => {
                  const res = await apiRequest<{ deduplicated: boolean; message: { message_id: string } }>('/api/emp002/integration/send', {
                    method: 'POST',
                    body: JSON.stringify({
                      targetUnit,
                      direction: 'OUTBOUND_ANALYSIS',
                      idempotencyKey: idemKey,
                      payload: { note: 'EMP-002 analytical telemetry snapshot', readOnly: true },
                    }),
                  });
                  setFeedback({
                    type: 'ok',
                    text: res.deduplicated
                      ? `تم منع التكرار وإرجاع الرسالة الموجودة (${res.message.message_id}).`
                      : `تم إرسال الرسالة المؤسسية (${res.message.message_id}) إلى ${targetUnit}.`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
            >
              <Send className="h-3.5 w-3.5" />
              <span>إرسال</span>
            </button>
          </div>
          <div className="mt-3 max-h-[160px] space-y-1.5 overflow-auto">
            {state.integrations.map((im) => (
              <div key={String(im.message_id)} className="flex items-center justify-between rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-[11px]">
                <span className="font-mono-num text-[#F5F5F5]">{String(im.message_id)} → {String(im.target_unit)}</span>
                <span className="font-en text-[#9298A5]">{String(im.delivery_status)}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Section 21: Capabilities & Reality Status Matrix (REQ-01..REQ-25) */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">21 · مصفوفة القدرات والحقيقة التشغيلية (25 متطلباً — REQ-01..REQ-25)</h2>
        <p className="mb-3 text-xs text-[#9298A5]">بيان صريح غير مبالغ فيه لحالة التنفيذ والاختبار والاعتمادات الخارجية والعوائق المتبقية لكل وحدة.</p>
        <div className="max-h-[340px] overflow-auto rounded-lg border border-[#292E38]">
          <table className="w-full text-right text-xs">
            <thead className="sticky top-0 bg-[#151922] text-[#9298A5]">
              <tr>
                <th className="p-2.5">المعرف</th>
                <th className="p-2.5">الوحدة المعمارية</th>
                <th className="p-2.5">التنفيذ</th>
                <th className="p-2.5">الاختبار</th>
                <th className="p-2.5">الحالة التشغيلية</th>
                <th className="p-2.5">العائق / الاعتمادية الخارجية</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {state.capabilities.map((c) => (
                <tr key={c.requirement_id} className="hover:bg-[#151922]/60">
                  <td className="p-2.5 font-mono-num text-[#F4D675]">{c.requirement_id}</td>
                  <td className="p-2.5 font-semibold text-[#F5F5F5]">{c.module_name}</td>
                  <td className="p-2.5">
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(c.implementation_status)}`}>{c.implementation_status}</span>
                  </td>
                  <td className="p-2.5">
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(c.test_status)}`}>{c.test_status}</span>
                  </td>
                  <td className="p-2.5 font-en text-[11px] text-[#F4D675]">{c.operational_status}</td>
                  <td className="p-2.5 text-[11px] text-[#9298A5]">{c.remaining_blocker || c.external_dependency}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

/* ── Sections 20, 22, 23: Governance/Security/Backups, 55-Test Suite, Settings & Config Revisions ── */
export const GovernanceTestsAndSettingsTab: React.FC<ExtendedProps> = ({
  state,
  busy,
  runAction,
  setFeedback,
}) => {
  const [newVersion, setNewVersion] = useState('PAT-CFG-2.0.1');
  const [changeSummary, setChangeSummary] = useState('تعديل طفيف في حساسية Doji للاختبار المحكوم');
  const [dojiMax, setDojiMax] = useState(0.11);
  const [testCatFilter, setTestCatFilter] = useState('ALL');

  const categories = Array.from(new Set(state.tests.map((t) => t.category)));
  const visibleTests = state.tests.filter((t) => testCatFilter === 'ALL' || t.category === testCatFilter);
  const activeCfg = state.configs[0];

  return (
    <div className="space-y-6">
      {/* Section 22: Automated Test Suite Center (55 Tests) */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">22 · مركز الاختبارات الآلية الإلزامية (TEST-001 .. TEST-055)</h2>
            <p className="text-xs text-[#9298A5]">ينفذ الاختبارات داخل SQLite SAVEPOINT معزول ويسجل الأدلة الفعلية دون أي تزييف للنتائج.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={testCatFilter}
              onChange={(e) => setTestCatFilter(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
            >
              <option value="ALL">كل التصنيفات ({state.tests.length})</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('run-all-55', async () => {
                  const res = await apiRequest<{ passed: number; failed: number; total: number }>('/api/emp002/tests/run', {
                    method: 'POST',
                    body: '{}',
                  });
                  setFeedback({
                    type: res.failed === 0 ? 'ok' : 'err',
                    text: `اكتملت الاختبارات الآلية: ${res.passed} PASSED / ${res.failed} FAILED من أصل ${res.total}.`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-1.5 text-xs font-bold text-[#08090D]"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{busy === 'run-all-55' ? 'جارٍ تنفيذ 55 اختباراً...' : 'تشغيل 55 اختباراً الآن'}</span>
            </button>
          </div>
        </div>

        <div className="max-h-[340px] overflow-auto rounded-lg border border-[#292E38]">
          <table className="w-full text-right text-xs">
            <thead className="sticky top-0 bg-[#151922] text-[#9298A5]">
              <tr>
                <th className="p-2.5">الاختبار</th>
                <th className="p-2.5">التصنيف</th>
                <th className="p-2.5">الحالة</th>
                <th className="p-2.5">النتيجة الفعلية والدليل</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]">
              {visibleTests.map((t) => (
                <tr key={t.test_id} className="hover:bg-[#151922]/60">
                  <td className="p-2.5">
                    <div className="font-mono-num font-bold text-[#F4D675]">{t.test_id}</div>
                    <div className="text-[#F5F5F5]">{t.title}</div>
                  </td>
                  <td className="p-2.5 font-en text-[11px] text-[#9298A5]">{t.category}</td>
                  <td className="p-2.5">
                    <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-semibold ${emp002BadgeClass(t.status)}`}>{t.status}</span>
                  </td>
                  <td className="p-2.5 text-[11px] text-[#9298A5]">
                    <div>{t.actual_result}</div>
                    {t.evidence && <div className="font-mono-num text-[10px] text-[#F4D675]">{t.evidence}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 20 & Section 23 */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Section 20: Governance, Security & Audit Chain + SHA-256 Backups */}
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#F5F5F5]">20 · الحوكمة والأمن والتدقيق والنسخ الاحتياطي (SHA-256)</h2>
              <p className="text-xs text-[#9298A5]">
                سلسلة تجزئة التدقيق: {state.auditChainValid.valid ? 'سليمة ✓' : 'تالف ✗'} ({state.auditChainValid.checkedCount} سجل) · ممنوع الحذف/التعديل عبر SQLite Triggers.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('create-backup', async () => {
                    const res = await apiRequest<{ backup_id: string; checksum_sha256: string; verified: boolean }>('/api/emp002/backup', {
                      method: 'POST',
                      body: '{}',
                    });
                    setFeedback({
                      type: 'ok',
                      text: `تم إنشاء نسخة احتياطية موثقة (${res.backup_id} · SHA-256=${res.checksum_sha256.slice(0, 16)}... · Verified=${res.verified}).`,
                    });
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2.5 py-1.5 text-xs font-semibold text-[#F4D675]"
              >
                <Archive className="h-3.5 w-3.5" />
                <span>نسخة احتياطية</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('test-exec-guard', async () => {
                    try {
                      await apiRequest('/api/emp002/execute-order', {
                        method: 'POST',
                        body: JSON.stringify({ symbol: 'XAUUSD', side: 'BUY', lot: 0.01 }),
                      });
                      setFeedback({ type: 'err', text: 'تحذير: لم يتم حظر أمر التنفيذ!' });
                    } catch (err) {
                      setFeedback({
                        type: 'ok',
                        text: `نجاح حظر التنفيذ الإلزامي (403): ${err instanceof Error ? err.message : 'READ_ONLY_NO_EXECUTION_ALLOWED'}`,
                      });
                    }
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-2.5 py-1.5 text-xs font-semibold text-[#E34D59]"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>اختبار منع التنفيذ (403)</span>
              </button>
            </div>
          </div>

          <div className="mb-3 max-h-[170px] space-y-1.5 overflow-auto">
            {state.auditRecords.slice(0, 12).map((a) => (
              <div key={String(a.audit_id)} className="flex items-center justify-between rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-[11px]">
                <div>
                  <span className="font-en font-semibold text-[#F4D675]">{String(a.action)}</span>
                  <span className="mr-2 text-[#9298A5]">{String(a.actor_id)} ({String(a.actor_role)})</span>
                </div>
                <span className="font-mono-num text-[10px] text-[#9298A5]" dir="ltr">{String(a.record_hash).slice(0, 14)}...</span>
              </div>
            ))}
          </div>
          <div className="text-[11px] text-[#9298A5]">النسخ الاحتياطية المتحقق منها: {state.backups.length}</div>
        </section>

        {/* Section 23: System Settings & Configuration Revisions */}
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <h2 className="mb-1 text-sm font-bold text-[#F5F5F5]">23 · إعدادات النظام وإصدارات التكوين (Versioning & RBAC Lock)</h2>
          <p className="mb-3 text-xs text-[#9298A5]">لا يتغير أي معامل إلا بمراجعة إصدارية رسمية ويُمنع التغيير بعد قفل الاختبار النهائي.</p>
          {activeCfg && (
            <div className="mb-3 rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono-num font-bold text-[#F4D675]">{activeCfg.config_id} · {activeCfg.version}</span>
                <span className={`rounded border px-2 py-0.5 font-en text-[10px] ${emp002BadgeClass(activeCfg.status)}`}>{activeCfg.status}</span>
              </div>
              <div className="mt-1 font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
                dojiMaxBodyRatio={activeCfg.parameters.dojiMaxBodyRatio} · pinBarMinWickToBody={activeCfg.parameters.pinBarMinWickToBody} · marubozuMinBodyRatio={activeCfg.parameters.marubozuMinBodyRatio} · locked={String(Boolean(activeCfg.locked_for_final_test))}
              </div>
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={newVersion}
              onChange={(e) => setNewVersion(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs text-[#F5F5F5]"
              dir="ltr"
            />
            <input
              type="number"
              step="0.01"
              value={dojiMax}
              onChange={(e) => setDojiMax(Number(e.target.value))}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs text-[#F5F5F5]"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('propose-cfg', async () => {
                  await apiRequest('/api/emp002/config/revision', {
                    method: 'POST',
                    body: JSON.stringify({
                      newVersion,
                      changeSummary,
                      parameterOverrides: { dojiMaxBodyRatio: dojiMax },
                      action: 'PROPOSE',
                    }),
                  });
                  setFeedback({ type: 'ok', text: `تم اقتراح مراجعة التكوين ${newVersion} للمراجعة المستقلة.` });
                })
              }
              className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-bold text-[#F4D675]"
            >
              اقتراح مراجعة
            </button>
          </div>
          <input
            type="text"
            value={changeSummary}
            onChange={(e) => setChangeSummary(e.target.value)}
            className="mt-2 w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
          />
          <div className="mt-2 text-[11px] text-[#9298A5]">المراجعات المسجلة: {state.configRevisions.length}</div>
        </section>
      </div>
    </div>
  );
};
