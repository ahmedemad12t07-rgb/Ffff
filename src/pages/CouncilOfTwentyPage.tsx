import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Cpu,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthUser, CandleBar, NavPageId, TwelveDataLiveQuote } from '../types';
import { EmergencyStopControl } from '../components/council/EmergencyStopControl';
import { HeroReportDrawer } from '../components/council/HeroReportDrawer';
import { CouncilHall3D } from '../components/council/three/CouncilHall3D';
import { HERO_BY_ID } from '../components/council/three/councilHeroCatalog';
import type {
  CouncilSceneMode,
  MarketAtmosphere,
  SimCaption,
} from '../components/council/three/councilSimulation';

interface CouncilOfTwentyPageProps {
  currentUser: AuthUser;
  onNavigate?: (page: NavPageId) => void;
}

interface LiveHallTelemetry {
  quoteMid: number | null;
  quoteConnected: boolean;
  priceDirection: 'up' | 'down' | 'flat';
  volatilityPct: number;
  mt5Connected: boolean;
  balance: number | null;
  equity: number | null;
  openPositionsCount: number | null;
  riskHalted: boolean;
  riskHaltReason: string | null;
  maxRiskPerTradePct: number;
  maxDailyDdPct: number;
  maxTotalDdPct: number;
  agentsCount: number | null;
  hasCriticalAlert: boolean;
  criticalAlertText: string | null;
  newsConnected: boolean;
}

const MUTE_STORAGE_KEY = 'sg_council_muted';
const LITE_STORAGE_KEY = 'sg_council_3d_lite';

const SCENE_MODES: Array<{ id: CouncilSceneMode; labelAr: string }> = [
  { id: 'employee-to-director', labelAr: 'موظف ← مدير' },
  { id: 'overview', labelAr: 'نظرة عامة' },
  { id: 'opportunity-council', labelAr: 'فرصة والختم' },
  { id: 'profit-celebrate', labelAr: 'احتفال ربح' },
  { id: 'loss-review', labelAr: 'مراجعة خسارة' },
];

const QUICK_HEROES = ['CEO-001', 'MGR-001', 'MGR-002', 'MGR-003', 'MGR-004'] as const;

export const CouncilOfTwentyPage: React.FC<CouncilOfTwentyPageProps> = ({
  currentUser,
  onNavigate,
}) => {
  const [sceneMode, setSceneMode] = useState<CouncilSceneMode>('employee-to-director');
  const [selectedHeroId, setSelectedHeroId] = useState<string | null>(null);
  const [followHeroId, setFollowHeroId] = useState<string | null>(null);
  const [dockOpen, setDockOpen] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState<{
    key: number;
    target: 'scene' | 'throne' | 'overview' | 'table';
  }>({ key: 0, target: 'scene' });

  const [muted, setMuted] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  const [liteMode, setLiteMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(LITE_STORAGE_KEY);
      if (saved === '1') return true;
      if (saved === '0') return false;
      return typeof window !== 'undefined' && window.innerWidth < 768;
    } catch {
      return false;
    }
  });

  const [caption, setCaption] = useState<SimCaption>({
    titleAr: 'عرض حي: فارس البنية السعرية ← عين الصقيع',
    phaseAr: 'الموظف جالس يكتب قبل الوقوف والتوجّه إلى مدير التحليل (محاكاة بصرية)',
    isPreview: true,
    accentHex: '#5CE1FF',
  });

  const [telemetry, setTelemetry] = useState<LiveHallTelemetry>({
    quoteMid: null,
    quoteConnected: false,
    priceDirection: 'flat',
    volatilityPct: 0.45,
    mt5Connected: false,
    balance: null,
    equity: null,
    openPositionsCount: null,
    riskHalted: false,
    riskHaltReason: null,
    maxRiskPerTradePct: 0.5,
    maxDailyDdPct: 2,
    maxTotalDdPct: 6,
    agentsCount: null,
    hasCriticalAlert: false,
    criticalAlertText: null,
    newsConnected: false,
  });

  const loadRealTelemetry = useCallback(async () => {
    setRefreshing(true);
    try {
      const [agentsRes, riskRes, quoteRes, candlesRes, mt5Res, positionsRes, alertsRes] =
        await Promise.allSettled([
          apiRequest<Array<{ id: string }>>('/api/agents'),
          apiRequest<{
            profile?: {
              halted?: number;
              halt_reason?: string | null;
              max_daily_drawdown_pct?: number;
              max_total_drawdown_pct?: number;
              max_risk_per_trade_pct?: number;
            };
            account?: {
              balance?: number | null;
              equity?: number | null;
              current_drawdown?: number | null;
            };
          }>('/api/risk'),
          apiRequest<{ connected?: boolean; quote?: TwelveDataLiveQuote | null }>(
            '/api/market/unified/quote'
          ),
          apiRequest<{ bars?: CandleBar[] }>('/api/market/candles?timeframe=M15&mode=LIVE'),
          apiRequest<{ connected?: boolean; status?: string; balance?: number | null; equity?: number | null }>(
            '/api/mt5/status'
          ),
          apiRequest<unknown[]>('/api/deriv/positions'),
          apiRequest<Array<{ severity?: string; acknowledged?: number; title?: string; message?: string }>>(
            '/api/alerts'
          ),
        ]);

      const agentsCount =
        agentsRes.status === 'fulfilled' && Array.isArray(agentsRes.value)
          ? agentsRes.value.length
          : null;

      const riskVal = riskRes.status === 'fulfilled' ? riskRes.value : null;
      const riskHalted = Boolean(riskVal?.profile?.halted);
      const riskHaltReason = riskVal?.profile?.halt_reason ?? null;
      const maxRiskPerTradePct = Number(riskVal?.profile?.max_risk_per_trade_pct ?? 0.5);
      const maxDailyDdPct = Number(riskVal?.profile?.max_daily_drawdown_pct ?? 2);
      const maxTotalDdPct = Number(riskVal?.profile?.max_total_drawdown_pct ?? 6);
      const currentDd = Number(riskVal?.account?.current_drawdown ?? 0);

      const quoteVal = quoteRes.status === 'fulfilled' ? quoteRes.value : null;
      const quoteConnected = Boolean(quoteVal?.connected && quoteVal?.quote?.mid);
      const quoteMid = quoteConnected && quoteVal?.quote?.mid ? Number(quoteVal.quote.mid) : null;

      let priceDirection: 'up' | 'down' | 'flat' = 'flat';
      let volatilityPct = 0.45;
      if (candlesRes.status === 'fulfilled' && Array.isArray(candlesRes.value?.bars) && candlesRes.value.bars.length >= 2) {
        const bars = candlesRes.value.bars;
        const recent = bars.slice(-24);
        const firstClose = recent[0].close;
        const lastClose = recent[recent.length - 1].close;
        if (lastClose > firstClose) priceDirection = 'up';
        else if (lastClose < firstClose) priceDirection = 'down';
        const minP = Math.min(...recent.map((b) => b.low));
        const maxP = Math.max(...recent.map((b) => b.high));
        volatilityPct = minP > 0 ? ((maxP - minP) / minP) * 100 : 0.45;
      }

      const mt5Val = mt5Res.status === 'fulfilled' ? mt5Res.value : null;
      const mt5Connected = Boolean(mt5Val?.connected || mt5Val?.status === 'CONNECTED');

      const balance =
        typeof mt5Val?.balance === 'number' && mt5Connected
          ? mt5Val.balance
          : typeof riskVal?.account?.balance === 'number'
            ? riskVal.account.balance
            : null;
      const equity =
        typeof mt5Val?.equity === 'number' && mt5Connected
          ? mt5Val.equity
          : typeof riskVal?.account?.equity === 'number'
            ? riskVal.account.equity
            : null;

      const openPositionsCount =
        positionsRes.status === 'fulfilled' && Array.isArray(positionsRes.value)
          ? positionsRes.value.length
          : null;

      const alertsList =
        alertsRes.status === 'fulfilled' && Array.isArray(alertsRes.value) ? alertsRes.value : [];
      const openAlerts = alertsList.filter((a) => !a.acknowledged);
      const crit = openAlerts.find((a) => a.severity === 'CRITICAL' || a.severity === 'HIGH');

      setTelemetry({
        quoteMid,
        quoteConnected,
        priceDirection,
        volatilityPct,
        mt5Connected,
        balance,
        equity,
        openPositionsCount,
        riskHalted,
        riskHaltReason,
        maxRiskPerTradePct,
        maxDailyDdPct,
        maxTotalDdPct,
        agentsCount,
        hasCriticalAlert: Boolean(crit) || riskHalted || currentDd >= maxDailyDdPct * 0.85,
        criticalAlertText: riskHalted
          ? riskHaltReason || 'تم تفعيل الإيقاف الطارئ.'
          : crit?.title || crit?.message || null,
        newsConnected: false,
      });
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadRealTelemetry();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadRealTelemetry();
      }
    }, 30000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadRealTelemetry();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadRealTelemetry]);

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

  const handleToggleLite = () => {
    setLiteMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(LITE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleToggleFollow = useCallback((heroId: string) => {
    setFollowHeroId((curr) => (curr === heroId ? null : heroId));
  }, []);

  const atmosphere: MarketAtmosphere = useMemo(
    () => ({
      priceDirection: telemetry.priceDirection,
      volatilityPct: telemetry.volatilityPct,
      alertActive: telemetry.hasCriticalAlert,
      halted: telemetry.riskHalted,
    }),
    [telemetry.priceDirection, telemetry.volatilityPct, telemetry.hasCriticalAlert, telemetry.riskHalted]
  );

  return (
    <div dir="rtl" className="fixed inset-0 z-40 overflow-hidden bg-[#05060A] text-[#F5F5F5]">
      {/* Full-viewport live 3D palace canvas */}
      <CouncilHall3D
        mode={sceneMode}
        liteMode={liteMode}
        muted={muted}
        selectedHeroId={selectedHeroId}
        followHeroId={followHeroId}
        atmosphere={atmosphere}
        cameraPresetTrigger={cameraPresetTrigger}
        onSelectHero={(id) => {
          setSelectedHeroId(id);
          if (!id) setFollowHeroId(null);
        }}
        onCaptionChange={setCaption}
      />

      {/* Minimal Top HUD Strip — Zero cards, zero backdrop-filter over WebGL */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-50 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[#D4AF37]/20 bg-[rgba(5,6,10,0.78)] px-3 py-2 sm:px-5">
        <div className="pointer-events-auto flex items-center gap-2.5">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              aria-label="رجوع إلى لوحة التحكم"
              className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-[#D6D8DF] transition-colors hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
          )}
          <div className="leading-tight">
            <h1 className="text-sm font-bold text-[#F4D675] sm:text-base">
              مجلس العقول العشرين
            </h1>
            <p className="text-[10px] text-[#A7B2CC]">
              معطّل — تجريبي أولاً · حدود المخاطرة:{' '}
              <span className="font-en text-[#F5F5F5]">
                {telemetry.maxRiskPerTradePct}% / {telemetry.maxDailyDdPct}% / {telemetry.maxTotalDdPct}%
              </span>
            </p>
          </div>
        </div>

        {/* Real telemetry inline strip (unlinked sources honestly show «غير متصل») */}
        <div className="hidden items-center gap-4 text-[11px] lg:flex">
          <div>
            <span className="text-[#8E98B0]">XAUUSD: </span>
            <span
              className={`font-en font-semibold ${
                telemetry.quoteConnected ? 'text-[#F4D675]' : 'text-[#FF3B5C]'
              }`}
            >
              {telemetry.quoteConnected && telemetry.quoteMid !== null
                ? `$${telemetry.quoteMid.toFixed(2)}`
                : 'غير متصل'}
            </span>
          </div>
          <div>
            <span className="text-[#8E98B0]">MT5: </span>
            <span
              className={`font-semibold ${
                telemetry.mt5Connected ? 'text-[#2EE6A6]' : 'text-[#FF3B5C]'
              }`}
            >
              {telemetry.mt5Connected ? 'متصل' : 'غير متصل'}
            </span>
          </div>
          <div>
            <span className="text-[#8E98B0]">الرصيد: </span>
            <span className="font-en font-semibold text-[#DCE2F0]">
              {telemetry.balance !== null ? `$${telemetry.balance.toFixed(0)}` : 'غير متصل'}
            </span>
          </div>
          <div>
            <span className="text-[#8E98B0]">الصفقات: </span>
            <span className="font-en font-semibold text-[#DCE2F0]">
              {telemetry.openPositionsCount !== null ? telemetry.openPositionsCount : 'غير متصل'}
            </span>
          </div>
          <div>
            <span className="text-[#8E98B0]">الأخبار: </span>
            <span className="font-semibold text-[#FF3B5C]">
              {telemetry.newsConnected ? 'متصل' : 'غير متصل'}
            </span>
          </div>
        </div>

        {/* Right Controls + Always-Visible Kill Switch */}
        <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={handleToggleLite}
            aria-pressed={liteMode}
            title="تبديل الأداء للهاتف أو الأجهزة الخفيفة"
            className={`inline-flex h-8 items-center gap-1 border px-2 text-[11px] font-semibold transition-colors ${
              liteMode
                ? 'border-[#5CE1FF] bg-[#5CE1FF]/15 text-[#5CE1FF]'
                : 'border-white/15 text-[#C9CDD6] hover:border-[#D4AF37]/60 hover:text-[#F4D675]'
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>{liteMode ? 'وضع خفيف' : 'كامل'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'تشغيل الصوت' : 'كتم الصوت'}
            className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-[#C9CDD6] transition-colors hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>

          <EmergencyStopControl
            halted={telemetry.riskHalted}
            haltReason={telemetry.riskHaltReason}
            muted={muted}
            userRole={currentUser.role_id}
            onStatusChanged={() => void loadRealTelemetry()}
          />
        </div>
      </header>

      {/* Quiet Event Caption & Mobile Risk/Link Line (bottom-above-dock, no floating mid cards) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-12 z-20 flex justify-center px-3">
        <div
          style={{ borderRightColor: telemetry.hasCriticalAlert ? '#FF3B5C' : caption.accentHex }}
          className="max-w-xl border-r-2 bg-[rgba(5,6,10,0.72)] px-3.5 py-1.5 text-center"
        >
          <div className="text-[11px] font-bold text-[#F5F5F5]">
            {telemetry.hasCriticalAlert
              ? `تنبيه مخاطرة نشط: ${telemetry.criticalAlertText || 'يرجى المراجعة فوراً'}`
              : caption.titleAr}
          </div>
          <div className="text-[10px] text-[#B8C4DD]">
            {telemetry.hasCriticalAlert
              ? 'إيقاف كل التداول متاح في الأعلى · التداول الحي معطّل'
              : caption.phaseAr}
          </div>
        </div>
      </div>

      {/* Collapsible Bottom Control Dock */}
      <nav
        aria-label="أدوات صالة المجلس"
        className="pointer-events-auto fixed inset-x-0 bottom-0 z-30 border-t border-[#D4AF37]/25 bg-[rgba(5,6,10,0.84)]"
      >
        <div className="flex h-11 items-center justify-between gap-2 px-3 sm:px-5">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {SCENE_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setSceneMode(m.id);
                  setFollowHeroId(null);
                  setCameraPresetTrigger((prev) => ({ key: prev.key + 1, target: 'scene' }));
                }}
                className={`h-7 shrink-0 border-b-2 px-2.5 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                  sceneMode === m.id
                    ? 'border-[#D4AF37] text-[#F4D675]'
                    : 'border-transparent text-[#A7B2CC] hover:text-[#F5F5F5]'
                }`}
              >
                {m.labelAr}
              </button>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadRealTelemetry()}
              disabled={refreshing}
              aria-label="تحديث البيانات الحية"
              className="inline-flex h-7 w-7 items-center justify-center border border-white/15 text-[#C9CDD6] hover:border-[#D4AF37]/60 hover:text-[#F4D675] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setDockOpen((o) => !o)}
              className="inline-flex h-7 items-center gap-1 border border-white/15 px-2 text-[11px] font-semibold text-[#D6D8DF] hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
            >
              <span>{dockOpen ? 'إخفاء' : 'الأبطال'}</span>
              {dockOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Expanded Row: Quick Hero Focus + Camera Presets + Mobile Real Telemetry */}
        {dockOpen && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-3 py-2 text-[11px] sm:px-5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[#8E98B0]">القيادة:</span>
              {QUICK_HEROES.map((hid) => {
                const def = HERO_BY_ID[hid];
                const active = selectedHeroId === hid;
                return (
                  <button
                    key={hid}
                    type="button"
                    onClick={() => {
                      setSelectedHeroId(hid);
                      setFollowHeroId(hid);
                    }}
                    className={`border px-2 py-0.5 font-semibold transition-colors ${
                      active
                        ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F4D675]'
                        : 'border-white/15 text-[#CFD8EC] hover:border-[#D4AF37]/50'
                    }`}
                  >
                    {def.personaAr}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[#8E98B0]">الكاميرا:</span>
              <button
                type="button"
                onClick={() => {
                  setFollowHeroId(null);
                  setCameraPresetTrigger((p) => ({ key: p.key + 1, target: 'throne' }));
                }}
                className="border border-white/15 px-2 py-0.5 text-[#CFD8EC] hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
              >
                العرش
              </button>
              <button
                type="button"
                onClick={() => {
                  setFollowHeroId(null);
                  setCameraPresetTrigger((p) => ({ key: p.key + 1, target: 'table' }));
                }}
                className="border border-white/15 px-2 py-0.5 text-[#CFD8EC] hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
              >
                طاولة المجلس
              </button>
              <button
                type="button"
                onClick={() => {
                  setFollowHeroId(null);
                  setCameraPresetTrigger((p) => ({ key: p.key + 1, target: 'overview' }));
                }}
                className="border border-white/15 px-2 py-0.5 text-[#CFD8EC] hover:border-[#D4AF37]/60 hover:text-[#F4D675]"
              >
                القاعة كاملة
              </button>
            </div>

            <div className="flex w-full flex-wrap items-center gap-3 border-t border-white/10 pt-1.5 text-[10px] text-[#A7B2CC] lg:hidden">
              <span>
                XAUUSD:{' '}
                <strong className={telemetry.quoteConnected ? 'text-[#F4D675]' : 'text-[#FF3B5C]'}>
                  {telemetry.quoteConnected && telemetry.quoteMid !== null
                    ? `$${telemetry.quoteMid.toFixed(2)}`
                    : 'غير متصل'}
                </strong>
              </span>
              <span>
                MT5:{' '}
                <strong className={telemetry.mt5Connected ? 'text-[#2EE6A6]' : 'text-[#FF3B5C]'}>
                  {telemetry.mt5Connected ? 'متصل' : 'غير متصل'}
                </strong>
              </span>
              <span>
                الأخبار: <strong className="text-[#FF3B5C]">غير متصل</strong>
              </span>
              <span>
                الوكلاء: <strong className="font-en text-[#F5F5F5]">{telemetry.agentsCount ?? 'غير متصل'}</strong>
              </span>
            </div>
          </div>
        )}
      </nav>

      {/* Real Hero Report Side Drawer (opens only on hero click) */}
      <HeroReportDrawer
        heroId={selectedHeroId}
        following={Boolean(selectedHeroId && followHeroId === selectedHeroId)}
        onToggleFollow={handleToggleFollow}
        onClose={() => {
          setSelectedHeroId(null);
          setFollowHeroId(null);
        }}
        onNavigate={onNavigate}
      />
    </div>
  );
};
