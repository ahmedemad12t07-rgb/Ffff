import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

interface Emp010Evaluation {
  specialistId: 'EMP-010';
  status: 'OK' | 'SESSION_BLOCKED' | 'CAUTION';
  utcTime: string;
  hourUtc: number;
  minuteUtc: number;
  activeSession: string;
  expectedLiquidity: string;
  clarity: string;
  marketCondition: string;
  spreadUsd: number | null;
  typicalSpreadUsd: number;
  maxAllowedSpreadUsd: number;
  spreadToNormalRatio: number | null;
  tradeEligibility: 'ALLOW' | 'CAUTION_REDUCED' | 'BLOCKED';
  sizeMultiplier: number;
  confidenceAdjustment: number;
  blockReason: string | null;
  warnings: string[];
  snapshotId: string | null;
}

interface Emp010SnapshotRow {
  id: string;
  cycle_id: string | null;
  utc_time: string;
  hour_utc: number;
  active_session: string;
  expected_liquidity: string;
  clarity: string;
  volatility_class: string;
  spread_usd: number | null;
  typical_spread_usd: number;
  spread_to_normal_ratio: number | null;
  trade_eligibility: string;
  size_multiplier: number;
  confidence_adjustment: number;
  block_reason: string | null;
  warnings_json: string;
  created_at: string;
}

interface Emp010OverviewResponse {
  specialistId: 'EMP-010';
  nameEn: string;
  nameAr: string;
  current: Emp010Evaluation;
  snapshots: Emp010SnapshotRow[];
}

function safeParseWarnings(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export const Emp010Page: React.FC = () => {
  const [overview, setOverview] = useState<Emp010OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [spreadInput, setSpreadInput] = useState('');
  const [volatilityClass, setVolatilityClass] = useState('NORMAL VOLATILITY');
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      setError(null);
      const res = await apiRequest<Emp010OverviewResponse>('/api/emp010/overview');
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات وحدة EMP-010');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useAutonomousSync(loadOverview);

  const handleEvaluateSnapshot = async () => {
    setEvaluating(true);
    setError(null);
    try {
      const parsedSpread = spreadInput.trim() === '' ? null : Number(spreadInput.trim());
      if (parsedSpread !== null && (!Number.isFinite(parsedSpread) || parsedSpread < 0)) {
        throw new Error('يرجى إدخال قيمة سبريد رقمية صالحة (>= 0)');
      }
      await apiRequest('/api/emp010/evaluate', {
        method: 'POST',
        body: JSON.stringify({
          spreadUsd: parsedSpread,
          volatilityClass,
          persistSnapshot: true,
        }),
      });
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تقييم الجلسة عبر EMP-010');
    } finally {
      setEvaluating(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-28 animate-pulse rounded-xl border border-[#292E38] bg-[#151922]" />
        <div className="h-64 animate-pulse rounded-xl border border-[#292E38] bg-[#151922]" />
      </div>
    );
  }

  const current = overview?.current;
  const snapshots = overview?.snapshots ?? [];

  const eligibilityTone =
    current?.tradeEligibility === 'ALLOW'
      ? 'text-[#20B486]'
      : current?.tradeEligibility === 'CAUTION_REDUCED'
        ? 'text-[#F2A93B]'
        : 'text-[#E34D59]';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-en text-xs font-bold tracking-wider text-[#D4AF37]">
            EMP-010 · TRADING SESSIONS & LIQUIDITY SPECIALIST
          </div>
          <h1 className="mt-1 text-xl font-bold text-[#F5F5F5]">
            {overview?.nameAr || 'مراقب جلسات التداول والسيولة والسبريد'}
          </h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            مراقبة نوافذ الجلسات العالمية (آسيا، لندن، التداخل، نيويورك، التمديد) وفحص اتساع السبريد ومعاملات الحجم والثقة لـ XAUUSD.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#9298A5] hover:text-[#F4D675]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>تحديث القراءة</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">
          {error}
        </div>
      )}

      {current && (
        <>
          {current.blockReason && (
            <div className="flex items-start gap-3 rounded-xl border border-[#E34D59]/50 bg-[#E34D59]/10 p-4 text-xs text-[#F5F5F5]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#E34D59]" />
              <div>
                <div className="font-bold text-[#E34D59]">حظر/تقييد الجلسة الحالية</div>
                <div className="mt-1">{current.blockReason}</div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold text-[#9298A5]">ACTIVE SESSION</div>
              <div className="font-en mt-2 text-xs font-bold text-[#F4D675]" dir="ltr">
                {current.activeSession}
              </div>
            </div>
            <div className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold text-[#9298A5]">TRADE ELIGIBILITY</div>
              <div className={`font-en mt-2 text-xs font-bold ${eligibilityTone}`} dir="ltr">
                {current.tradeEligibility}
              </div>
            </div>
            <div className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold text-[#9298A5]">UTC CLOCK</div>
              <div className="font-mono-num mt-2 flex items-center gap-1.5 text-xs font-bold text-[#F5F5F5]" dir="ltr">
                <Clock className="h-3.5 w-3.5 text-[#D4AF37]" />
                {String(current.hourUtc).padStart(2, '0')}:{String(current.minuteUtc).padStart(2, '0')} UTC
              </div>
            </div>
            <div className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold text-[#9298A5]">SPREAD / TYPICAL</div>
              <div className="font-mono-num mt-2 text-xs font-bold text-[#F5F5F5]" dir="ltr">
                {current.spreadUsd !== null ? `$${current.spreadUsd.toFixed(2)}` : 'N/A'} / ${current.typicalSpreadUsd.toFixed(2)}
                {current.spreadToNormalRatio !== null ? ` (${current.spreadToNormalRatio}x)` : ''}
              </div>
            </div>
            <div className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold text-[#9298A5]">SIZE MULTIPLIER</div>
              <div className="font-mono-num mt-2 text-xs font-bold text-[#F4D675]" dir="ltr">
                {current.sizeMultiplier}x
              </div>
            </div>
            <div className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold text-[#9298A5]">CONFIDENCE DELTA</div>
              <div className="font-mono-num mt-2 text-xs font-bold text-[#F5F5F5]" dir="ltr">
                {current.confidenceAdjustment >= 0 ? `+${current.confidenceAdjustment}` : current.confidenceAdjustment}%
              </div>
            </div>
          </div>

          <div className="luxury-surface rounded-2xl p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#F5F5F5]">التقييم الفوري وتسجيل لقطة جلسة</h2>
                <p className="mt-0.5 text-xs text-[#9298A5]">
                  وضوح السيولة: <span className="font-en text-[#F4D675]">{current.clarity}</span> · السيولة المتوقعة:{' '}
                  <span className="font-en text-[#F5F5F5]">{current.expectedLiquidity}</span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-[#9298A5]">اختبار سبريد مخصص ($ - اختياري)</label>
                <input
                  type="text"
                  value={spreadInput}
                  onChange={(e) => setSpreadInput(e.target.value)}
                  placeholder="اتركه فارغاً لاستخدام السبريد المخزن"
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#9298A5]">تصنيف التقلب</label>
                <select
                  value={volatilityClass}
                  onChange={(e) => setVolatilityClass(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                >
                  <option value="LOW VOLATILITY">LOW VOLATILITY</option>
                  <option value="NORMAL VOLATILITY">NORMAL VOLATILITY</option>
                  <option value="HIGH VOLATILITY">HIGH VOLATILITY</option>
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => void handleEvaluateSnapshot()}
                  disabled={evaluating}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-60"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{evaluating ? 'جارٍ التقييم...' : 'تشغيل التقييم وحفظ اللقطة'}</span>
                </button>
              </div>
            </div>

            {current.warnings.length > 0 && (
              <ul className="mt-4 space-y-1.5 border-t border-[#292E38] pt-3 text-xs text-[#F2A93B]">
                {current.warnings.map((w, idx) => (
                  <li key={`${idx}-${w}`}>• {w}</li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <section className="luxury-surface rounded-2xl p-5">
        <h2 className="mb-3 text-sm font-bold text-[#F5F5F5]">سجل لقطات الجلسات والسيولة ({snapshots.length})</h2>
        {snapshots.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#9298A5]">لا توجد لقطات جلسة مسجلة بعد.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-2 pr-2 font-en">ID</th>
                  <th className="py-2 font-en">UTC</th>
                  <th className="py-2 font-en">SESSION</th>
                  <th className="py-2 font-en">ELIGIBILITY</th>
                  <th className="py-2 font-en">SPREAD</th>
                  <th className="py-2 font-en">SIZE MULT</th>
                  <th className="py-2">ملاحظات / تحذيرات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]/60">
                {snapshots.map((s) => {
                  const warns = safeParseWarnings(s.warnings_json);
                  return (
                    <tr key={s.id} className="hover:bg-[#151922]/60">
                      <td className="py-2 pr-2 font-en text-[11px] text-[#D4AF37]" dir="ltr">
                        {s.id}
                      </td>
                      <td className="py-2 font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
                        {new Date(s.utc_time).toLocaleString('en-GB')}
                      </td>
                      <td className="py-2 font-en text-[11px] text-[#F5F5F5]" dir="ltr">
                        {s.active_session}
                      </td>
                      <td className="py-2 font-en text-[11px] font-semibold" dir="ltr">
                        <span
                          className={
                            s.trade_eligibility === 'ALLOW'
                              ? 'text-[#20B486]'
                              : s.trade_eligibility === 'CAUTION_REDUCED'
                                ? 'text-[#F2A93B]'
                                : 'text-[#E34D59]'
                          }
                        >
                          {s.trade_eligibility}
                        </span>
                      </td>
                      <td className="py-2 font-mono-num text-[11px] text-[#F5F5F5]" dir="ltr">
                        {s.spread_usd !== null ? `$${Number(s.spread_usd).toFixed(2)}` : '—'}
                        {s.spread_to_normal_ratio !== null ? ` (${s.spread_to_normal_ratio}x)` : ''}
                      </td>
                      <td className="py-2 font-mono-num text-[11px] text-[#F4D675]" dir="ltr">
                        {s.size_multiplier}x
                      </td>
                      <td className="py-2 text-[11px] text-[#9298A5]">
                        {s.block_reason || warns[0] || s.clarity}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
