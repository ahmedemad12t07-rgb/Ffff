import React, { useEffect, useState } from 'react';
import { Crosshair, ExternalLink, FileText, RefreshCw, X } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { NavPageId } from '../../types';
import { HERO_BY_ID } from './three/councilHeroCatalog';

interface HeroReportPayload {
  agent?: {
    id: string;
    name_ar?: string;
    role_title?: string;
    status?: string;
    current_task?: string | null;
    last_activity?: string | null;
    last_error?: string | null;
  };
  tasks?: Array<{
    id: string;
    title?: string;
    status?: string;
    created_at?: string;
  }>;
  reports?: Array<{
    id: string;
    title?: string;
    summary?: string;
    recommendation?: string;
    created_at?: string;
  }>;
  errors?: Array<{
    id: string;
    event_type?: string;
    severity?: string;
    details?: string;
    created_at?: string;
  }>;
}

interface HeroReportDrawerProps {
  heroId: string | null;
  following: boolean;
  onToggleFollow: (heroId: string) => void;
  onClose: () => void;
  onNavigate?: (page: NavPageId) => void;
}

function mapHeroIdToPage(id: string): NavPageId | null {
  if (id === 'CEO-001') return 'ceo';
  if (id === 'MGR-001') return 'mgr1';
  if (id === 'MGR-002') return 'mgr2';
  if (id === 'MGR-003') return 'mgr3';
  if (id === 'MGR-004') return 'mgr4';
  if (/^EMP-(00[1-9]|01[0-5])$/.test(id)) {
    return id.toLowerCase().replace('-', '') as NavPageId;
  }
  return null;
}

export const HeroReportDrawer: React.FC<HeroReportDrawerProps> = ({
  heroId,
  following,
  onToggleFollow,
  onClose,
  onNavigate,
}) => {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [payload, setPayload] = useState<HeroReportPayload | null>(null);

  const fetchReport = async (id: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<HeroReportPayload>(`/api/agents/${encodeURIComponent(id)}`);
      setPayload(res);
    } catch (err) {
      setPayload(null);
      setErrorMsg(err instanceof Error ? err.message : 'غير متصل بسجل الوكيل حالياً.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!heroId) {
      setPayload(null);
      setErrorMsg(null);
      return;
    }
    void fetchReport(heroId);
  }, [heroId]);

  if (!heroId) return null;
  const hero = HERO_BY_ID[heroId];
  if (!hero) return null;

  const pageTarget = mapHeroIdToPage(heroId);
  const realStatus = payload?.agent?.status || 'غير متصل';
  const reports = payload?.reports ?? [];
  const tasks = payload?.tasks ?? [];
  const errors = payload?.errors ?? [];

  return (
    <aside
      dir="rtl"
      aria-label={`تقرير ${hero.personaAr}`}
      className="pointer-events-auto fixed top-12 bottom-11 right-0 z-40 flex w-full max-w-[360px] flex-col border-l border-[#D4AF37]/30 bg-[rgba(5,6,10,0.88)] text-[#F5F5F5] shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-white/10 px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: hero.auraHex }}
            />
            <span className="font-en text-[11px] font-semibold tracking-wider text-[#D4AF37]">
              {hero.id}
            </span>
          </div>
          <h2 className="mt-1 truncate text-lg font-bold text-[#F5F5F5]">
            {hero.personaAr}
          </h2>
          <p className="mt-0.5 text-xs text-[#A7B2CC]">{hero.roleTitleAr}</p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="إغلاق التقرير"
          className="flex h-8 w-8 shrink-0 items-center justify-center border border-white/15 text-[#C9CDD6] transition-colors hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 border-b border-white/10 px-5 py-2.5">
        <button
          type="button"
          onClick={() => onToggleFollow(hero.id)}
          className={`inline-flex h-8 items-center gap-1.5 border px-3 text-xs font-semibold transition-colors ${
            following
              ? 'border-[#5CE1FF] bg-[#5CE1FF]/15 text-[#5CE1FF]'
              : 'border-white/15 text-[#D6D8DF] hover:border-[#D4AF37]/60 hover:text-[#F4D675]'
          }`}
        >
          <Crosshair className="h-3.5 w-3.5" />
          <span>{following ? 'إيقاف التتبّع' : 'تتبّع بالكاميرا'}</span>
        </button>

        <button
          type="button"
          onClick={() => void fetchReport(hero.id)}
          disabled={loading}
          aria-label="تحديث التقرير"
          className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-[#D6D8DF] transition-colors hover:border-[#D4AF37]/60 hover:text-[#F4D675] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>

        {pageTarget && onNavigate && (
          <button
            type="button"
            onClick={() => onNavigate(pageTarget)}
            className="mr-auto inline-flex h-8 items-center gap-1 text-[11px] font-semibold text-[#D4AF37] hover:text-[#F4D675]"
          >
            <span>صفحة الوحدة</span>
            <ExternalLink className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Body (open hairline sections — zero cards) */}
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-xs">
        <div className="space-y-2 border-b border-white/10 pb-4">
          <div className="flex items-center justify-between">
            <span className="text-[#8E98B0]">الاختصاص</span>
            <span className="text-left text-[#E8ECF5]">{hero.specialtyAr}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#8E98B0]">الحالة في الخادم</span>
            <span
              className={`font-en font-semibold ${
                realStatus === 'غير متصل'
                  ? 'text-[#FF3B5C]'
                  : realStatus === 'ACTIVE' || realStatus === 'RUNNING'
                    ? 'text-[#2EE6A6]'
                    : 'text-[#F4D675]'
              }`}
            >
              {realStatus}
            </span>
          </div>
          {payload?.agent?.current_task && (
            <div className="pt-1 text-[11px] leading-relaxed text-[#CFD8EC]">
              <span className="text-[#8E98B0]">المهمة الحالية: </span>
              {payload.agent.current_task}
            </div>
          )}
          {payload?.agent?.last_activity && (
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#8E98B0]">آخر نشاط</span>
              <span className="font-en text-[#A7B2CC]">
                {new Date(payload.agent.last_activity).toLocaleString('ar-EG', {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          )}
        </div>

        {loading && (
          <p className="py-4 text-center text-[#8E98B0]">جارٍ قراءة التقرير الفعلي من الخادم...</p>
        )}

        {errorMsg && !loading && (
          <div className="border-r-2 border-[#FF3B5C] pr-3 text-[#FFB4BA]">
            <div className="font-semibold">تعذّر الاتصال بسجل الوحدة</div>
            <p className="mt-1 text-[11px] text-[#E09CA3]">{errorMsg}</p>
          </div>
        )}

        {!loading && !errorMsg && (
          <>
            {/* Real Reports */}
            <section className="space-y-2.5 border-b border-white/10 pb-4">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#D4AF37]">
                <FileText className="h-3.5 w-3.5" />
                <span>أحدث التقارير الحقيقية ({reports.length})</span>
              </div>
              {reports.length === 0 ? (
                <p className="text-[11px] text-[#8E98B0]">
                  لا توجد تقارير حية مسجّلة لهذه الوحدة بعد.
                </p>
              ) : (
                <div className="space-y-3">
                  {reports.slice(0, 5).map((r) => (
                    <div key={r.id} className="border-r border-[#D4AF37]/40 pr-2.5">
                      <div className="font-semibold text-[#F5F5F5]">
                        {r.title || 'تقرير وحدة'}
                      </div>
                      {r.summary && (
                        <p className="mt-0.5 line-clamp-3 text-[11px] leading-relaxed text-[#BAC4DC]">
                          {r.summary}
                        </p>
                      )}
                      {r.recommendation && (
                        <div className="mt-1 text-[10px] font-semibold text-[#5CE1FF]">
                          التوصية: {r.recommendation}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Real Tasks */}
            <section className="space-y-2 border-b border-white/10 pb-4">
              <div className="text-[11px] font-bold text-[#5CE1FF]">
                المهام المسندة ({tasks.length})
              </div>
              {tasks.length === 0 ? (
                <p className="text-[11px] text-[#8E98B0]">لا توجد مهام مسجّلة حالياً.</p>
              ) : (
                <ul className="space-y-1.5">
                  {tasks.slice(0, 6).map((t) => (
                    <li key={t.id} className="flex items-start justify-between gap-2 text-[11px]">
                      <span className="text-[#DCE2F0]">{t.title || t.id}</span>
                      <span className="font-en shrink-0 text-[10px] text-[#D4AF37]">
                        {t.status || '—'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Real Errors */}
            {errors.length > 0 && (
              <section className="space-y-2">
                <div className="text-[11px] font-bold text-[#FF3B5C]">
                  ملاحظات وأخطاء مسجّلة ({errors.length})
                </div>
                <ul className="space-y-1.5">
                  {errors.slice(0, 4).map((e) => (
                    <li key={e.id} className="border-r border-[#FF3B5C]/60 pr-2 text-[11px] text-[#FFB4BA]">
                      <span className="font-en text-[10px] text-[#FF3B5C]">{e.severity}: </span>
                      {e.details || e.event_type}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>

      {/* Footer truth label */}
      <div className="border-t border-white/10 px-5 py-2.5 text-[10px] text-[#8E98B0]">
        المصدر: <span className="font-en text-[#CFD8EC]">GET /api/agents/{hero.id}</span> · تجريبي فقط (التداول الحي معطّل)
      </div>
    </aside>
  );
};
