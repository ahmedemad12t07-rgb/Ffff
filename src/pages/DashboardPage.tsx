import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, TrendingDown, TrendingUp } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import type { NavPageId, TimeframeAnalysis } from '../types';

interface DashboardData {
  institution: {
    systemStatus: string;
    activeAgents: number;
    standbyAgents?: number;
    idleAgents?: number;
    degradedAgents?: number;
    errorAgents?: number;
    group1ActiveCount?: number;
    group1TotalCount?: number;
    group2ActiveCount?: number;
    group2TotalCount?: number;
    totalAgents: number;
    activeTasksCount: number;
    overdueTasksCount: number;
    completedTasksCount: number;
    awaitingAuditCount: number;
    pendingApprovals: number;
    riskStatus: string;
    dataConnection: string;
    databaseStatus: string;
    auditStatus: string;
    unreadAlerts: number;
  };
  goldQuote: {
    available: boolean;
    statusText: string;
    isDemo: boolean;
    price: number | null;
    bid?: number | null;
    ask?: number | null;
    changePct: number | null;
    spread: number | null;
    dataSource: string;
    lastUpdated: string | null;
  };
  multiTimeframe: {
    h4: TimeframeAnalysis;
    h1: TimeframeAnalysis;
    m15: TimeframeAnalysis;
  };
  riskProfile: {
    halted: number;
    halt_reason: string | null;
    max_daily_drawdown_pct: number;
    max_total_drawdown_pct: number;
  };
  account: {
    label: string;
    balance: number | null;
    equity: number | null;
    current_drawdown: number | null;
    max_drawdown: number | null;
    used_margin: number | null;
    margin_level: number | null;
    connection_status: string;
    is_demo: number;
  } | null;
  recentDecisions: Array<{
    id: string;
    decision_type: string;
    title: string;
    issued_by: string;
    created_at: string;
  }>;
  recentEvents: Array<{
    id: string;
    category: string;
    severity: string;
    title: string;
    details: string;
    created_at: string;
  }>;
}

interface DashboardPageProps {
  onNavigate: (page: NavPageId) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate }) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      setError(null);
      const res = await apiRequest<DashboardData>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل لوحة القيادة');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useAutonomousSync(loadDashboard);

  const handleSyncGold = async () => {
    setSyncing(true);
    try {
      await apiRequest('/api/market/sync', { method: 'POST', body: JSON.stringify({ timeframe: 'M15' }) });
    } catch {
      // Handled honestly in reloaded state
    } finally {
      await loadDashboard();
      setSyncing(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-[#292E38] bg-[#151922]" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 p-6 text-sm text-[#E34D59]">
        {error || 'تعذر تحميل البيانات.'}
      </div>
    );
  }

  const { institution, goldQuote, multiTimeframe, account, recentDecisions, recentEvents } = data;

  const statusCards = [
    { label: 'SYSTEM STATUS', val: institution.systemStatus, tone: institution.systemStatus === 'OPERATIONAL' ? 'text-[#20B486]' : 'text-[#E34D59]' },
    { label: 'AGENTS STATUS', val: `${institution.activeAgents} / ${institution.totalAgents} ACTIVE`, tone: institution.activeAgents > 0 ? 'text-[#20B486]' : 'text-[#F2A93B]' },
    { label: 'ACTIVE TASKS', val: String(institution.activeTasksCount), tone: 'text-[#F4D675]' },
    { label: 'PENDING APPROVALS', val: String(institution.pendingApprovals), tone: institution.pendingApprovals > 0 ? 'text-[#F2A93B]' : 'text-[#F5F5F5]' },
    { label: 'RISK STATUS', val: institution.riskStatus, tone: institution.riskStatus === 'PROTECTED' ? 'text-[#20B486]' : 'text-[#E34D59]' },
    { label: 'DATA CONNECTION', val: institution.dataConnection, tone: institution.dataConnection === 'CONNECTED' ? 'text-[#20B486]' : 'text-[#E34D59]' },
    { label: 'DATABASE STATUS', val: institution.databaseStatus, tone: 'text-[#20B486]' },
    { label: 'AUDIT STATUS', val: institution.auditStatus, tone: institution.auditStatus === 'COMPLIANT' ? 'text-[#20B486]' : 'text-[#F2A93B]' },
  ];

  return (
    <div className="space-y-6">
      {data.riskProfile.halted === 1 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#E34D59] bg-[#E34D59]/15 px-5 py-4">
          <div className="flex items-center gap-3 text-sm font-semibold text-[#F5F5F5]">
            <ShieldAlert className="h-5 w-5 text-[#E34D59]" />
            <span>تنبيه طوارئ: النظام في حالة إيقاف طوارئ (Kill Switch Active) — {data.riskProfile.halt_reason}</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('risk')}
            className="rounded-lg bg-[#E34D59] px-4 py-2 text-xs font-bold text-white hover:bg-[#E34D59]/90"
          >
            إدارة الطوارئ
          </button>
        </div>
      )}

      {/* Section 2: Institution 8 Status Cards */}
      <section aria-label="حالة المؤسسة">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#F5F5F5]">حالة المؤسسة التشغيلية</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('trading-sessions')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/20"
            >
              <span>جلسات التداول الدائمة</span>
            </button>
            <button
              type="button"
              onClick={loadDashboard}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#9298A5] hover:text-[#F4D675]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>تحديث الحالة</span>
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {statusCards.map((c) => (
            <div key={c.label} className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[11px] font-semibold tracking-wider text-[#9298A5]">{c.label}</div>
              <div className={`font-mono-num mt-2 text-sm font-bold ${c.tone}`} dir="ltr">
                {c.val}
              </div>
              {c.label === 'AGENTS STATUS' && (
                <div className="font-mono-num mt-1 text-[10px] text-[#9298A5]" dir="ltr">
                  G1: {institution.group1ActiveCount ?? 0}/{institution.group1TotalCount ?? 10} · G2: {institution.group2ActiveCount ?? 0}/{institution.group2TotalCount ?? 10}
                  {((institution.idleAgents ?? 0) + (institution.degradedAgents ?? 0) + (institution.errorAgents ?? 0) + (institution.standbyAgents ?? 0)) > 0
                    ? ` · IDLE:${institution.idleAgents ?? 0} DEG:${institution.degradedAgents ?? 0} ERR:${institution.errorAgents ?? 0} SBY:${institution.standbyAgents ?? 0}`
                    : ''}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Section 3: XAUUSD Gold Card + Section 5: Risk Capital Summary */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="luxury-surface-gold rounded-2xl p-6 lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="font-en text-xs font-semibold tracking-[0.16em] text-[#D4AF37]">
                XAUUSD · GOLD INSTITUTIONAL FEED
              </div>
              <h2 className="mt-1 text-lg font-bold text-[#F5F5F5]">مؤشر الذهب الفوري</h2>
            </div>
            <button
              type="button"
              onClick={handleSyncGold}
              disabled={syncing}
              className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/15 px-3.5 py-2 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/25 disabled:opacity-60"
            >
              {syncing ? 'جارٍ فحص المزود...' : 'مزامنة بيانات السوق'}
            </button>
          </div>

          {!goldQuote.available ? (
            <div className="mt-6 rounded-xl border border-[#292E38] bg-[#08090D] p-6 text-center">
              <div className="font-en text-lg font-bold tracking-wider text-[#E34D59]">
                MARKET DATA UNAVAILABLE
              </div>
              <p className="mt-2 text-xs text-[#9298A5]">
                لا يوجد اتصال نشط بمصدر بيانات الذهب حالياً. لا يتم عرض أي سعر قديم باعتباره سعراً حياً.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('market')}
                className="mt-4 rounded-lg border border-[#D4AF37]/35 px-4 py-2 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/10"
              >
                فتح غرفة استخبارات السوق (رفع CSV / تفعيل DEMO)
              </button>
            </div>
          ) : (
            <div className="mt-6 space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-4">
                <div className="flex items-baseline gap-3" dir="ltr">
                  <span className="font-mono-num text-4xl font-bold text-[#F4D675]">
                    ${goldQuote.price?.toFixed(2)}
                  </span>
                  {goldQuote.changePct !== null && (
                    <span
                      className={`font-mono-num inline-flex items-center gap-1 text-sm font-semibold ${
                        goldQuote.changePct >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                      }`}
                    >
                      {goldQuote.changePct >= 0 ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                      {goldQuote.changePct >= 0 ? '+' : ''}
                      {goldQuote.changePct}%
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#9298A5]">
                  المصدر: <span className="font-en text-[#F5F5F5]">{goldQuote.dataSource}</span>
                  {goldQuote.isDemo && (
                    <span className="font-en mr-2 font-bold text-[#F2A93B]">· DEMO DATA (NOT LIVE)</span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-[#292E38] pt-4 sm:grid-cols-4">
                <div>
                  <div className="text-[11px] text-[#9298A5]">Bid / Ask (Live Feed)</div>
                  <div className="font-mono-num mt-1 text-xs font-bold text-[#20B486]" dir="ltr">
                    {goldQuote.bid && goldQuote.ask ? `$${goldQuote.bid.toFixed(2)} / $${goldQuote.ask.toFixed(2)}` : multiTimeframe.m15.bias}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#9298A5]">حالة التقلب / الاتجاه</div>
                  <div className="font-en mt-1 text-xs font-bold text-[#F5F5F5]">{multiTimeframe.m15.bias}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[#9298A5]">السبريد</div>
                  <div className="font-mono-num mt-1 text-xs font-bold text-[#F5F5F5]" dir="ltr">
                    {goldQuote.spread !== null ? `${goldQuote.spread}` : 'غير مزود'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#9298A5]">آخر تحديث</div>
                  <div className="font-mono-num mt-1 text-xs text-[#F5F5F5]" dir="ltr">
                    {goldQuote.lastUpdated ? new Date(goldQuote.lastUpdated).toLocaleTimeString('en-GB') : '—'}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 5: Risk Summary */}
        <section className="luxury-surface rounded-2xl p-6 lg:col-span-5">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-en text-xs font-semibold tracking-wider text-[#9298A5]">RISK SUMMARY</div>
              <h2 className="mt-1 text-lg font-bold text-[#F5F5F5]">ملخص المخاطر ورأس المال</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('risk')}
              className="text-xs font-semibold text-[#D4AF37] hover:text-[#F4D675]"
            >
              غرفة المخاطر ←
            </button>
          </div>

          {!account || account.connection_status === 'NOT_CONNECTED' ? (
            <div className="mt-6 rounded-xl border border-[#292E38] bg-[#08090D] p-5 text-center">
              <div className="font-en text-sm font-bold text-[#F2A93B]">ACCOUNT NOT LINKED</div>
              <p className="mt-1.5 text-xs text-[#9298A5]">
                لم يتم ربط حساب تداول أو حساب اختبار بعد. لا تُعرض أرقام رصيد افتراضية قبل الربط.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('risk')}
                className="mt-3 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F5F5F5] hover:border-[#D4AF37]"
              >
                ربط حساب أو إعداد DEMO
              </button>
            </div>
          ) : (
            <div className="mt-5 grid grid-cols-2 gap-4">
              <div>
                <div className="text-xs text-[#9298A5]">Current Equity</div>
                <div className="font-mono-num mt-1 text-base font-bold text-[#F4D675]" dir="ltr">
                  ${account.equity?.toLocaleString() ?? '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#9298A5]">Balance</div>
                <div className="font-mono-num mt-1 text-base font-bold text-[#F5F5F5]" dir="ltr">
                  ${account.balance?.toLocaleString() ?? '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#9298A5]">Daily Drawdown</div>
                <div className="font-mono-num mt-1 text-sm font-semibold text-[#F5F5F5]" dir="ltr">
                  {account.current_drawdown ?? 0}%
                </div>
              </div>
              <div>
                <div className="text-xs text-[#9298A5]">Maximum Drawdown</div>
                <div className="font-mono-num mt-1 text-sm font-semibold text-[#F5F5F5]" dir="ltr">
                  {account.max_drawdown ?? 0}%
                </div>
              </div>
              <div>
                <div className="text-xs text-[#9298A5]">Open Exposure / Margin</div>
                <div className="font-mono-num mt-1 text-sm text-[#9298A5]" dir="ltr">
                  ${account.used_margin ?? 0}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#9298A5]">Account Mode</div>
                <div className="font-en mt-1 text-xs font-bold text-[#F2A93B]">
                  {account.is_demo ? 'DEMO ACCOUNT' : 'MONITORED'}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Section 4: General Market Analysis (6 cards — independent timeframes) */}
      <section aria-label="التحليل العام">
        <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">التحليل الهيكلي العام (أطر منفصلة)</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { k: 'H4 MARKET BIAS', v: multiTimeframe.h4.available ? multiTimeframe.h4.bias : 'UNAVAILABLE' },
            { k: 'H1 MARKET STRUCTURE', v: multiTimeframe.h1.available ? multiTimeframe.h1.structure : 'UNAVAILABLE' },
            { k: 'M15 MARKET CONDITION', v: multiTimeframe.m15.available ? multiTimeframe.m15.bias : 'UNAVAILABLE' },
            { k: 'LIQUIDITY STATUS', v: multiTimeframe.m15.available ? multiTimeframe.m15.liquidityStatus : 'UNVERIFIED' },
            { k: 'VOLATILITY STATUS', v: multiTimeframe.m15.available ? multiTimeframe.m15.volatility : 'UNKNOWN' },
            { k: 'NEWS RISK', v: 'CALENDAR API NOT CONNECTED' },
          ].map((item) => (
            <div key={item.k} className="luxury-surface rounded-xl p-4">
              <div className="font-en text-[10px] font-semibold tracking-wider text-[#9298A5]">{item.k}</div>
              <div className="font-en mt-2 text-xs font-bold text-[#F5F5F5]" dir="ltr">
                {item.v}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Sections 6, 7, 8: Decisions, Tasks, Event Log */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* CEO Decisions */}
        <section className="luxury-surface rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#F5F5F5]">آخر قرارات الرئيس التنفيذي</h3>
            <button type="button" onClick={() => onNavigate('ceo')} className="text-xs text-[#D4AF37]">
              غرفة القيادة ←
            </button>
          </div>
          {recentDecisions.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#9298A5]">لم تُصدر قرارات تنفيذية بعد.</p>
          ) : (
            <ul className="divide-y divide-[#292E38]">
              {recentDecisions.map((d) => (
                <li key={d.id} className="py-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-en font-bold text-[#F4D675]">{d.decision_type}</span>
                    <span className="font-mono-num text-[11px] text-[#9298A5]">
                      {new Date(d.created_at).toLocaleDateString('en-GB')}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-[#F5F5F5]">{d.title}</div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Tasks Summary */}
        <section className="luxury-surface rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#F5F5F5]">ملخص المهام المؤسسية</h3>
            <button type="button" onClick={() => onNavigate('tasks')} className="text-xs text-[#D4AF37]">
              إدارة المهام ←
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2">
            <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
              <div className="text-xs text-[#9298A5]">المهام النشطة</div>
              <div className="font-mono-num mt-1 text-xl font-bold text-[#F4D675]">{institution.activeTasksCount}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
              <div className="text-xs text-[#9298A5]">المهام المتأخرة</div>
              <div className="font-mono-num mt-1 text-xl font-bold text-[#E34D59]">{institution.overdueTasksCount}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
              <div className="text-xs text-[#9298A5]">المهام المكتملة</div>
              <div className="font-mono-num mt-1 text-xl font-bold text-[#20B486]">{institution.completedTasksCount}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
              <div className="text-xs text-[#9298A5]">تنتظر التدقيق</div>
              <div className="font-mono-num mt-1 text-xl font-bold text-[#F2A93B]">{institution.awaitingAuditCount}</div>
            </div>
          </div>
        </section>

        {/* Operational Event Log */}
        <section className="luxury-surface rounded-xl p-5">
          <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">سجل الأحداث التشغيلية</h3>
          {recentEvents.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#9298A5]">لا توجد أحداث مسجلة بعد.</p>
          ) : (
            <ul className="max-h-60 divide-y divide-[#292E38] overflow-y-auto">
              {recentEvents.map((ev) => (
                <li key={ev.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span
                      className={`font-en font-semibold ${
                        ev.severity === 'CRITICAL'
                          ? 'text-[#E34D59]'
                          : ev.severity === 'WARNING'
                            ? 'text-[#F2A93B]'
                            : 'text-[#D4AF37]'
                      }`}
                    >
                      {ev.category} · {ev.severity}
                    </span>
                    <span className="font-mono-num text-[10px] text-[#9298A5]">
                      {new Date(ev.created_at).toLocaleTimeString('en-GB')}
                    </span>
                  </div>
                  <div className="mt-1 font-medium text-[#F5F5F5]">{ev.title}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};
