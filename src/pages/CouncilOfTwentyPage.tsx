import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import {
  AlertTriangle,
  Crown,
  Eye,
  Play,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AgentRecord, AuthUser, CandleBar, NavPageId, TwelveDataLiveQuote } from '../types';
import { CouncilEntryGate } from '../components/council/CouncilEntryGate';
import { DecisionChamber } from '../components/council/DecisionChamber';
import { EmergencyStopControl } from '../components/council/EmergencyStopControl';
import { LeadershipPyramid } from '../components/council/LeadershipPyramid';
import {
  buildFallbackAgents,
  DEMO_XAU_CANDLES,
  getGlobalGoldSessions,
  type CouncilDashboardData,
  type VisualMode,
} from '../components/council/councilTypes';

interface CouncilOfTwentyPageProps {
  currentUser: AuthUser;
  onNavigate?: (page: NavPageId) => void;
}

const MODE_STORAGE_KEY = 'sg_council_visual_mode';
const MUTE_STORAGE_KEY = 'sg_council_muted';
const INTRO_SEEN_KEY = 'sg_council_intro_seen_session';

export const CouncilOfTwentyPage: React.FC<CouncilOfTwentyPageProps> = ({
  currentUser,
  onNavigate,
}) => {
  const [mode, setMode] = useState<VisualMode>(() => {
    try {
      const saved = window.localStorage.getItem(MODE_STORAGE_KEY);
      return saved === 'focus' ? 'focus' : 'prestige';
    } catch {
      return 'prestige';
    }
  });
  const [muted, setMuted] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [showGate, setShowGate] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(INTRO_SEEN_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const [demoRedAlertPreview, setDemoRedAlertPreview] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [data, setData] = useState<CouncilDashboardData>(() => ({
    agents: buildFallbackAgents(),
    agentsIsDemo: true,
    quote: null,
    quoteConnected: false,
    candles: [],
    candlesIsDemo: true,
    riskHalted: false,
    riskHaltReason: null,
    currentDrawdownPct: 0,
    maxDailyDdPct: 2,
    maxTotalDdPct: 6,
    maxRiskPerTradePct: 0.5,
    dailyPnl: null,
    balance: null,
    equity: null,
    openAlertsCount: 0,
    hasCriticalAlert: false,
    criticalAlertText: null,
    volatilityPct: 0.65,
  }));

  const loadCouncilData = useCallback(async () => {
    setRefreshing(true);
    try {
      const [agentsRes, riskRes, quoteRes, candlesRes, alertsRes] = await Promise.allSettled([
        apiRequest<AgentRecord[]>('/api/agents'),
        apiRequest<{
          profile?: {
            halted?: number;
            halt_reason?: string | null;
            max_daily_drawdown_pct?: number;
            max_total_drawdown_pct?: number;
            max_risk_per_trade_pct?: number;
          };
          account?: {
            current_drawdown?: number;
            daily_pnl?: number;
            balance?: number;
            equity?: number;
          };
        }>('/api/risk'),
        apiRequest<{ connected?: boolean; quote?: TwelveDataLiveQuote | null }>('/api/market/unified/quote'),
        apiRequest<{ bars?: CandleBar[] }>('/api/market/candles?timeframe=M15&mode=LIVE'),
        apiRequest<Array<{ severity?: string; acknowledged?: number; title?: string; message?: string }>>('/api/alerts'),
      ]);

      const nextAgents =
        agentsRes.status === 'fulfilled' && Array.isArray(agentsRes.value) && agentsRes.value.length > 0
          ? agentsRes.value
          : buildFallbackAgents();
      const agentsIsDemo =
        agentsRes.status !== 'fulfilled' || !Array.isArray(agentsRes.value) || agentsRes.value.length === 0;

      const riskVal = riskRes.status === 'fulfilled' ? riskRes.value : null;
      const riskHalted = Boolean(riskVal?.profile?.halted);
      const riskHaltReason = riskVal?.profile?.halt_reason ?? null;
      const currentDrawdownPct = Number(riskVal?.account?.current_drawdown ?? 0);
      const maxDailyDdPct = Number(riskVal?.profile?.max_daily_drawdown_pct ?? 2);
      const maxTotalDdPct = Number(riskVal?.profile?.max_total_drawdown_pct ?? 6);
      const maxRiskPerTradePct = Number(riskVal?.profile?.max_risk_per_trade_pct ?? 0.5);

      const quoteVal = quoteRes.status === 'fulfilled' ? quoteRes.value : null;
      const quote = quoteVal?.quote ?? null;
      const quoteConnected = Boolean(quoteVal?.connected && quote);

      const bars =
        candlesRes.status === 'fulfilled' && Array.isArray(candlesRes.value?.bars)
          ? candlesRes.value.bars
          : [];
      const candlesIsDemo = bars.length < 8;

      const series = bars.length >= 8 ? bars.slice(-24).map((b) => b.close) : DEMO_XAU_CANDLES;
      const minP = Math.min(...series);
      const maxP = Math.max(...series);
      const volatilityPct = minP > 0 ? ((maxP - minP) / minP) * 100 : 0.65;

      const alertsList = alertsRes.status === 'fulfilled' && Array.isArray(alertsRes.value) ? alertsRes.value : [];
      const openAlerts = alertsList.filter((a) => !a.acknowledged);
      const criticalAlert = openAlerts.find((a) => a.severity === 'CRITICAL' || a.severity === 'HIGH');

      setData({
        agents: nextAgents,
        agentsIsDemo,
        quote,
        quoteConnected,
        candles: bars,
        candlesIsDemo,
        riskHalted,
        riskHaltReason,
        currentDrawdownPct,
        maxDailyDdPct,
        maxTotalDdPct,
        maxRiskPerTradePct,
        dailyPnl: riskVal?.account?.daily_pnl ?? null,
        balance: riskVal?.account?.balance ?? null,
        equity: riskVal?.account?.equity ?? null,
        openAlertsCount: openAlerts.length,
        hasCriticalAlert: Boolean(criticalAlert) || riskHalted || currentDrawdownPct >= maxDailyDdPct * 0.85,
        criticalAlertText: riskHalted
          ? riskHaltReason || 'مفتاح الإيقاف الطارئ مفعّل.'
          : criticalAlert?.title || criticalAlert?.message || null,
        volatilityPct,
      });
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadCouncilData();
  }, [loadCouncilData]);

  const handleToggleMode = (next: VisualMode) => {
    setMode(next);
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, next);
    } catch {
      // Ignore storage error
    }
  };

  const handleToggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MUTE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleCompleteGate = useCallback(() => {
    setShowGate(false);
    try {
      window.sessionStorage.setItem(INTRO_SEEN_KEY, '1');
    } catch {
      // Ignore storage error
    }
  }, []);

  const alertActive = data.hasCriticalAlert || demoRedAlertPreview;

  const entrySummary = useMemo(() => {
    const activeCount = data.agents.filter(
      (a) => a.status === 'ACTIVE' || a.status === 'RUNNING' || a.status === 'IDLE' || a.status === 'WAITING'
    ).length;
    const openSessions = getGlobalGoldSessions().filter((s) => s.isOpen).map((s) => s.nameAr);
    return {
      activeMindsCount: activeCount,
      totalMinds: data.agents.length,
      goldPriceLabel: data.quote?.mid
        ? `$${data.quote.mid.toFixed(2)}`
        : `$${DEMO_XAU_CANDLES[DEMO_XAU_CANDLES.length - 1].toFixed(2)}`,
      goldIsDemo: !data.quoteConnected,
      riskHalted: data.riskHalted,
      openSessionNames: openSessions.length > 0 ? openSessions.join(' · ') : 'خارج ساعات الذروة',
    };
  }, [data]);

  return (
    <div
      className={`relative space-y-6 transition-colors duration-700 ${
        alertActive ? 'council-red-ambient' : ''
      }`}
    >
      {/* Fullscreen Cinematic Entry Gate (4s, skippable) */}
      <AnimatePresence>
        {showGate && (
          <CouncilEntryGate
            ownerName={currentUser.full_name}
            mode={mode}
            muted={muted}
            onToggleMute={handleToggleMute}
            onComplete={handleCompleteGate}
            summary={entrySummary}
          />
        )}
      </AnimatePresence>

      {/* Compact Sticky Command & Safety Bar */}
      <div
        className={`sticky top-16 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 backdrop-blur-md transition-colors ${
          alertActive
            ? 'border-[#E34D59]/60 bg-[#1B0B0F]/92'
            : 'border-[#D4AF37]/25 bg-[#0A0C12]/90'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/12 text-[#F4D675]">
            <Crown className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="text-sm font-bold text-[#F5F5F5] sm:text-base">
              مجلس العقول العشرين
            </h1>
            <p className="text-[11px] text-[#9298A5]">
              المرحلة الأولى · التداول الحي معطّل للسلامة
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Prestige / Focus Segmented Toggle */}
          <div
            role="group"
            aria-label="وضع العرض"
            className="inline-flex h-10 items-center rounded-lg border border-white/12 bg-[#08090D] p-1"
          >
            <button
              type="button"
              onClick={() => handleToggleMode('prestige')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
                mode === 'prestige'
                  ? 'bg-[#D4AF37] text-[#08090D]'
                  : 'text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>هيبة</span>
            </button>
            <button
              type="button"
              onClick={() => handleToggleMode('focus')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
                mode === 'focus'
                  ? 'bg-[#D4AF37] text-[#08090D]'
                  : 'text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              <span>تركيز</span>
            </button>
          </div>

          {/* Mute Toggle */}
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'تشغيل الصوت' : 'كتم الصوت'}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/12 bg-[#08090D] text-[#C9CDD6] transition-colors hover:border-[#D4AF37]/50 hover:text-[#F4D675]"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>

          {/* Replay Entry Gate */}
          <button
            type="button"
            onClick={() => setShowGate(true)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-white/12 bg-[#08090D] px-3 text-xs font-semibold whitespace-nowrap text-[#D6D8DF] transition-colors hover:border-[#D4AF37]/50 hover:text-[#F4D675]"
          >
            <Play className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">إعادة الدخول</span>
          </button>

          {/* Demo Red Alert Lighting Toggle */}
          <button
            type="button"
            onClick={() => setDemoRedAlertPreview((p) => !p)}
            aria-pressed={demoRedAlertPreview}
            className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
              demoRedAlertPreview
                ? 'border-[#E34D59] bg-[#E34D59]/20 text-[#FFB4BA]'
                : 'border-white/12 bg-[#08090D] text-[#C9CDD6] hover:border-[#E34D59]/50 hover:text-[#FF9BA3]'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            <span className="hidden md:inline">
              {demoRedAlertPreview ? 'إيقاف معاينة التنبيه' : 'معاينة تنبيه (تجريبي)'}
            </span>
          </button>

          {/* Refresh Real Data */}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadCouncilData()}
            aria-label="تحديث البيانات"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/12 bg-[#08090D] text-[#C9CDD6] transition-colors hover:border-[#D4AF37]/50 hover:text-[#F4D675] disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          {/* Always-Visible Emergency Kill Switch */}
          <EmergencyStopControl
            halted={data.riskHalted}
            haltReason={data.riskHaltReason}
            muted={muted}
            userRole={currentUser.role_id}
            onStatusChanged={() => void loadCouncilData()}
          />
        </div>
      </div>

      {/* Red Alert Banner when Active */}
      {alertActive && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E34D59]/60 bg-[#230B10]/90 px-5 py-3 text-xs text-[#FFD1D5]"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF8C95]" />
            <span className="font-bold">
              {demoRedAlertPreview && !data.hasCriticalAlert
                ? 'معاينة إضاءة التنبيه الأحمر (تجريبي) — تُفعّل تلقائياً عند الأخبار عالية التأثير أو خرق حد الخسارة.'
                : `تنبيه حرج نشط: ${data.criticalAlertText || 'يرجى مراجعة حالة المخاطر والتنبيهات فوراً.'}`}
            </span>
          </div>
          {demoRedAlertPreview && (
            <button
              type="button"
              onClick={() => setDemoRedAlertPreview(false)}
              className="font-semibold text-[#FFB4BA] underline underline-offset-4 hover:text-white"
            >
              إنهاء المعاينة
            </button>
          )}
        </div>
      )}

      {/* 1. Leadership Pyramid + Hall Center Pulse */}
      <LeadershipPyramid
        data={data}
        ownerName={currentUser.full_name}
        mode={mode}
        muted={muted}
        alertActive={alertActive}
        onNavigate={onNavigate}
      />

      {/* 2. Decision Chamber */}
      <DecisionChamber
        mode={mode}
        muted={muted}
        riskHalted={data.riskHalted}
        alertActive={alertActive}
      />

      {/* Quiet Phase 2 Roadmap Notice (Deferred pending owner approval) */}
      <footer className="rounded-2xl border border-white/10 bg-[#0B0D14]/80 px-5 py-4 text-xs text-[#9298A5]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="font-bold text-[#D4AF37]">المرحلة الثانية (بانتظار موافقتك):</span>{' '}
            اجتماع المجلس المتتابع · اسأل القاعة · سجل القرارات الكامل · آلة الزمن · لوحة شرف أدق عقل · خزنة الذهب.
          </div>
          <span className="text-[11px] text-[#7D8494]">
            الأرقام غير المتصلة بمصدر حي تحمل وسم «تجريبي».
          </span>
        </div>
      </footer>
    </div>
  );
};
