import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  ChevronDown,
  Clock,
  Play,
  Power,
  ShieldCheck,
  SkipForward,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { emitAutonomousSync } from '../lib/useAutonomousSync';

interface AutonomousStep {
  stepKey: string;
  titleAr: string;
  status: 'COMPLETED' | 'SKIPPED' | 'FAILED';
  detail: string;
  completedAt: string;
}

interface AutonomousStatusResponse {
  fullAutoEnabled: boolean;
  engine: {
    status: 'RUNNING' | 'PAUSED' | 'HALTED' | 'STOPPED' | 'FAILED';
    halted: boolean;
    haltReason: string | null;
    runningCycle: boolean;
    masterLoopActive: boolean;
    masterLoopIntervalMs: number;
    nextCycleAt: string | null;
    retryScheduledAt?: string | null;
    consecutiveFailures?: number;
    lastFailureAt?: string | null;
    lastErrorMessage?: string | null;
    lastSuccessfulCycleAt?: string | null;
    priceMonitorActive: boolean;
    priceMonitorIntervalMs: number;
    priceMonitorLastRunAt: string | null;
    priceMonitorError?: string | null;
    lastAutoClosedTrades?: unknown[];
    openPositionsCount: number;
    maxConcurrentPositions: number;
    defaultLotSize: number;
  };
  lastFullSync?: {
    cycleId?: string;
    syncedAt?: string;
    syncedModules?: string[];
  } | null;
  lastCycle: {
    id: string;
    triggerSource: string;
    status: string;
    signal: string;
    confidence: number;
    marketPrice: number | null;
    marketRegime: string | null;
    decisionId: string | null;
    opportunityId: string | null;
    leadershipCycleId: string | null;
    auditApprovalStatus: string;
    tradeExecuted: boolean;
    tradePositionId: string | null;
    tradeSkipReason: string | null;
    steps: AutonomousStep[];
    errorMessage: string | null;
    durationMs: number;
    startedAt: string;
    completedAt: string;
  } | null;
  lastTrade: {
    id: string;
    symbol: string;
    direction: string;
    lots: number;
    openPrice: number;
    closePrice: number | null;
    stopLoss: number | null;
    takeProfit: number | null;
    unrealizedPnl: number | null;
    realizedPnl: number | null;
    status: string;
    openedAt: string;
    closedAt: string | null;
  } | null;
  account: {
    balance: number;
    equity: number;
    availableMargin: number;
    dailyPnl: number;
  };
  liveQuote: {
    bid: number;
    ask: number;
    mid: number;
  } | null;
}

interface FullAutoHeaderControlProps {
  userRole: string;
  onOpenTradingSessions?: () => void;
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const FullAutoHeaderControl: React.FC<FullAutoHeaderControlProps> = ({
  userRole,
  onOpenTradingSessions,
}) => {
  const [statusData, setStatusData] = useState<AutonomousStatusResponse | null>(null);
  const [openDrawer, setOpenDrawer] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastSyncSignatureRef = useRef<string | null>(null);

  const canMutate = userRole !== 'VIEWER';

  const buildSyncSignature = useCallback((data: AutonomousStatusResponse): string => {
    const closedLen = Array.isArray(data.engine?.lastAutoClosedTrades) ? data.engine.lastAutoClosedTrades.length : 0;
    return [
      data.engine?.status ?? '',
      data.lastCycle?.id ?? '',
      data.lastCycle?.status ?? '',
      data.lastCycle?.completedAt ?? '',
      data.lastFullSync?.syncedAt ?? '',
      String(data.engine?.consecutiveFailures ?? 0),
      String(data.engine?.openPositionsCount ?? 0),
      String(closedLen),
    ].join('|');
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const data = await apiRequest<AutonomousStatusResponse>('/api/autonomous/status');
      const nextSig = buildSyncSignature(data);
      const prevSig = lastSyncSignatureRef.current;
      lastSyncSignatureRef.current = nextSig;
      setStatusData(data);

      if (prevSig !== null && prevSig !== nextSig) {
        emitAutonomousSync({
          cycleId: data.lastCycle?.id,
          completedAt: data.lastCycle?.completedAt,
          syncedAt: data.lastFullSync?.syncedAt,
          openPositionsCount: data.engine?.openPositionsCount,
          reason: 'POLL_CYCLE_CHANGED',
        });
      }
    } catch {
      // Keep UI resilient if poll skips transiently
    }
  }, [buildSyncSignature]);

  useEffect(() => {
    void fetchStatus();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchStatus();
      }
    }, 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchStatus();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [fetchStatus]);

  useEffect(() => {
    if (!openDrawer) return;
    const handleOutside = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpenDrawer(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [openDrawer]);

  const handleToggle = async () => {
    if (!canMutate || toggling || !statusData) return;
    setToggling(true);
    setFeedback(null);
    try {
      const nextEnabled = !statusData.fullAutoEnabled;
      const res = await apiRequest<{ fullAutoEnabled: boolean; status: AutonomousStatusResponse }>(
        '/api/autonomous/toggle',
        {
          method: 'POST',
          body: JSON.stringify({ enabled: nextEnabled }),
        }
      );
      lastSyncSignatureRef.current = buildSyncSignature(res.status);
      setStatusData(res.status);
      emitAutonomousSync({
        cycleId: res.status.lastCycle?.id,
        completedAt: res.status.lastCycle?.completedAt,
        syncedAt: res.status.lastFullSync?.syncedAt,
        openPositionsCount: res.status.engine?.openPositionsCount,
        reason: 'TOGGLED',
      });
      const nextStatus = res.status.engine?.status ?? (res.fullAutoEnabled ? 'RUNNING' : 'PAUSED');
      setFeedback(
        nextStatus === 'HALTED'
          ? `تم حفظ التفضيل، لكن المحرك ما يزال موقوفاً طارئاً (HALTED)${res.status.engine?.haltReason ? `: ${res.status.engine.haltReason}` : ''}.`
          : nextStatus === 'STOPPED'
            ? 'الإعداد مفعّل لكن المجدول متوقف حالياً (STOPPED).'
            : res.fullAutoEnabled
              ? 'تم تفعيل التشغيل الذاتي الشامل (FULL AUTO) — يعمل تلقائياً كل 5 دقائق + حماية SL/TP كل 15 ثانية.'
              : 'تم إيقاف التشغيل الذاتي مؤقتاً (تبقى حماية SL/TP نشطة للصفقات المفتوحة).'
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'تعذر تغيير حالة التشغيل الذاتي.');
    } finally {
      setToggling(false);
    }
  };

  const handleRunNow = async () => {
    if (!canMutate || runningNow) return;
    setRunningNow(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        cycle: AutonomousStatusResponse['lastCycle'];
        status: AutonomousStatusResponse;
      }>('/api/autonomous/run-now', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      lastSyncSignatureRef.current = buildSyncSignature(res.status);
      setStatusData(res.status);
      emitAutonomousSync({
        cycleId: res.cycle?.id ?? res.status.lastCycle?.id,
        completedAt: res.cycle?.completedAt ?? res.status.lastCycle?.completedAt,
        syncedAt: res.status.lastFullSync?.syncedAt,
        openPositionsCount: res.status.engine?.openPositionsCount,
        reason: 'MANUAL_RUN',
      });
      const sig = res.cycle?.signal ?? 'WAIT';
      const traded = res.cycle?.tradeExecuted
        ? `وتم تنفيذ صفقة 0.05 Lots (${res.cycle.tradePositionId})`
        : 'دون فتح صفقة جديدة';
      setFeedback(`اكتملت الدورة الذاتية بنجاح: إشارة ${sig} (${res.cycle?.auditApprovalStatus}) ${traded}.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'تعذر تشغيل الدورة الفورية.');
    } finally {
      setRunningNow(false);
    }
  };

  const enabled = statusData?.fullAutoEnabled ?? true;
  const engineStatus = statusData?.engine?.status ?? (enabled ? 'RUNNING' : 'PAUSED');
  const openCount = statusData?.engine?.openPositionsCount ?? 0;
  const maxOpen = statusData?.engine?.maxConcurrentPositions ?? 2;
  const isBusy = runningNow || Boolean(statusData?.engine?.runningCycle);
  const isAlertState = engineStatus === 'HALTED' || engineStatus === 'FAILED' || engineStatus === 'STOPPED';
  const badgeLabel =
    engineStatus === 'RUNNING'
      ? 'FULL AUTO'
      : engineStatus;

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`flex items-center gap-1.5 rounded-xl border px-2 py-1 text-xs transition ${
          engineStatus === 'HALTED' || engineStatus === 'FAILED'
            ? 'border-rose-500/50 bg-rose-950/30 text-rose-200'
            : engineStatus === 'STOPPED'
              ? 'border-amber-500/50 bg-amber-950/30 text-amber-200'
              : engineStatus === 'RUNNING'
                ? 'border-[#D4AF37]/60 bg-[#D4AF37]/10 text-[#F4D675]'
                : 'border-[#292E38] bg-[#151922] text-[#9298A5]'
        }`}
      >
        <button
          type="button"
          onClick={() => void handleToggle()}
          disabled={!canMutate || toggling}
          title={enabled ? 'إيقاف التشغيل الذاتي الشامل مؤقتاً' : 'تفعيل التشغيل الذاتي الشامل (FULL AUTO)'}
          className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 font-semibold hover:bg-black/20 disabled:opacity-60"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              engineStatus === 'HALTED' || engineStatus === 'FAILED'
                ? 'bg-rose-400'
                : engineStatus === 'STOPPED'
                  ? 'bg-amber-400'
                  : engineStatus === 'RUNNING'
                    ? isBusy
                      ? 'animate-ping bg-emerald-400'
                      : 'bg-emerald-400'
                    : 'bg-[#6A7180]'
            }`}
          />
          <Bot className="h-3.5 w-3.5 shrink-0 text-[#D4AF37]" />
          <span className="whitespace-nowrap">التشغيل الذاتي</span>
          <span className="font-en text-[10px] font-bold tracking-wide">
            {badgeLabel}
          </span>
        </button>

        <span className="hidden h-3.5 w-px bg-[#292E38] sm:inline-block" />

        <button
          type="button"
          onClick={() => setOpenDrawer((prev) => !prev)}
          className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-[11px] hover:bg-black/20"
          aria-expanded={openDrawer}
          aria-label="تفاصيل التشغيل الذاتي الشامل"
        >
          <span className="hidden font-en text-[#F5F5F5] md:inline">
            {openCount}/{maxOpen} Pos
          </span>
          {statusData?.liveQuote && (
            <span className="hidden font-en text-[#D4AF37] xl:inline">
              XAU ${statusData.liveQuote.mid.toFixed(2)}
            </span>
          )}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${openDrawer ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {openDrawer && (
        <div
          dir="rtl"
          className="fixed left-3 right-3 top-16 z-50 rounded-2xl border border-[#D4AF37]/35 bg-[#0E1118]/98 p-4 shadow-2xl backdrop-blur-md sm:absolute sm:left-0 sm:right-auto sm:top-full sm:mt-2 sm:w-[460px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F4D675]">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-bold text-[#F5F5F5]">
                  التشغيل الذاتي الشامل <span className="font-en text-xs text-[#F4D675]">FULL AUTO</span>
                </div>
                <div className="text-[11px] text-[#9298A5]">
                  دورة شاملة كل 5 دقائق · مراقبة وإغلاق SL/TP كل 15 ثانية
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleToggle()}
              disabled={!canMutate || toggling}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition disabled:opacity-50 ${
                enabled
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'border-[#D4AF37]/40 bg-[#D4AF37]/15 text-[#F4D675] hover:bg-[#D4AF37]/25'
              }`}
            >
              <Power className="h-3.5 w-3.5" />
              <span>{toggling ? 'جاري الحفظ...' : enabled ? 'مفعّل (إيقاف)' : 'تفعيل تلقائي'}</span>
            </button>
          </div>

          {feedback && (
            <div className="mt-3 rounded-xl border border-[#D4AF37]/30 bg-[#151922] px-3 py-2 text-xs text-[#F4D675]">
              {feedback}
            </div>
          )}

          {(isAlertState || statusData?.engine?.lastErrorMessage) && (
            <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-950/25 px-3 py-2 text-[11px] text-rose-200">
              <div className="font-semibold">
                {engineStatus === 'HALTED'
                  ? `إيقاف طوارئ مفعل (HALTED)${statusData?.engine?.haltReason ? `: ${statusData.engine.haltReason}` : ''}`
                  : engineStatus === 'STOPPED'
                    ? 'المجدول الزمني متوقف (STOPPED) رغم تفعيل FULL AUTO.'
                    : `تعثر متكرر (${statusData?.engine?.consecutiveFailures ?? 0}): ${statusData?.engine?.lastErrorMessage ?? 'خطأ غير محدد'}`}
              </div>
              {statusData?.engine?.retryScheduledAt && (
                <div className="mt-0.5 text-[10px] text-amber-200">
                  إعادة محاولة تعافٍ مجدولة: {formatTimeShort(statusData.engine.retryScheduledAt)}
                </div>
              )}
            </div>
          )}

          <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
            <div className="rounded-xl border border-[#292E38] bg-[#151922] p-2.5">
              <div className="text-[10px] text-[#9298A5]">حالة المحرك</div>
              <div className="mt-0.5 font-en font-bold text-[#F4D675]">{engineStatus}</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#151922] p-2.5">
              <div className="text-[10px] text-[#9298A5]">الصفقات المفتوحة</div>
              <div className="mt-0.5 font-en font-bold text-[#F5F5F5]">
                {openCount} / {maxOpen}
              </div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#151922] p-2.5">
              <div className="text-[10px] text-[#9298A5]">الرصيد / السيولة</div>
              <div className="mt-0.5 font-en font-bold text-emerald-300">
                {statusData?.account?.equity !== null && statusData?.account?.equity !== undefined
                  ? `$${Number(statusData.account.equity).toFixed(2)}`
                  : 'غير متوفر'}
              </div>
            </div>
          </div>

          {/* Last Cycle Pipeline */}
          <div className="mt-3 rounded-xl border border-[#292E38] bg-[#121620] p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 font-semibold text-[#F5F5F5]">
                <Activity className="h-3.5 w-3.5 text-[#D4AF37]" />
                <span>آخر دورة تشغيل ذاتي</span>
              </span>
              <span className="font-en text-[11px] text-[#9298A5]">
                {statusData?.lastCycle
                  ? `${statusData.lastCycle.signal} · ${formatTimeShort(statusData.lastCycle.completedAt)}`
                  : 'بانتظار الدورة الأولى'}
              </span>
            </div>

            {statusData?.lastCycle ? (
              <div className="mt-2 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#C5CAD3]">
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{statusData.lastCycle.auditApprovalStatus}</span>
                  </span>
                  <span className="font-en text-[#9298A5]">
                    {statusData.lastCycle.durationMs}ms · ${statusData.lastCycle.marketPrice ?? '—'}
                  </span>
                </div>

                <div className="space-y-1 pt-1">
                  {statusData.lastCycle.steps.map((s) => (
                    <div
                      key={s.stepKey}
                      className="flex items-start gap-2 rounded-lg border border-[#232833] bg-[#0B0E14] px-2.5 py-1.5 text-[11px]"
                    >
                      {s.status === 'COMPLETED' ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : s.status === 'FAILED' ? (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                      ) : (
                        <SkipForward className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF37]" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-[#F5F5F5]">{s.titleAr}</div>
                        <div className="text-[10px] leading-relaxed text-[#9298A5]">{s.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mt-2 text-[11px] text-[#9298A5]">
                لم تُسجل أي دورة بعد — اضغط "تشغيل دورة فورية" أو انتظر المجدول التلقائي.
              </div>
            )}
          </div>

          {/* Last Trade Summary */}
          {statusData?.lastTrade && (
            <div className="mt-3 rounded-xl border border-[#292E38] bg-[#151922] p-2.5 text-[11px]">
              <div className="flex items-center justify-between text-[#9298A5]">
                <span>آخر صفقة منفذة ذاتياً / تجريبياً</span>
                <span className="font-en font-semibold text-[#F4D675]">{statusData.lastTrade.status}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-en text-[#F5F5F5]">
                <span>
                  {statusData.lastTrade.direction} {statusData.lastTrade.lots} Lots @ $
                  {statusData.lastTrade.openPrice}
                </span>
                <span className="text-[#9298A5]">
                  SL: ${statusData.lastTrade.stopLoss ?? '—'} · TP: ${statusData.lastTrade.takeProfit ?? '—'}
                </span>
              </div>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-1 text-[10px] text-[#9298A5]">
              <Clock className="h-3 w-3 text-[#D4AF37]" />
              <span>
                الدورة القادمة:{' '}
                {engineStatus === 'HALTED'
                  ? 'موقوفة طارئاً'
                  : engineStatus === 'PAUSED'
                    ? 'متوقفة'
                    : !statusData?.engine?.masterLoopActive
                      ? 'المجدول غير نشط'
                      : formatTimeShort(statusData?.engine?.nextCycleAt)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {onOpenTradingSessions && (
                <button
                  type="button"
                  onClick={() => {
                    setOpenDrawer(false);
                    onOpenTradingSessions();
                  }}
                  className="rounded-xl border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#C5CAD3] hover:text-[#F4D675]"
                >
                  سجل الصفقات
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleRunNow()}
                disabled={!canMutate || isBusy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{isBusy ? 'جاري التنفيذ...' : 'تشغيل دورة فورية'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
