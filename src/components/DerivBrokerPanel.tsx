import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  DollarSign,
  Eye,
  EyeOff,
  Globe,
  Key,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

export interface DerivAccountInfo {
  loginid: string;
  fullname: string;
  email: string;
  balance: number;
  currency: string;
  is_virtual: number;
  scopes: string[];
  landing_company_name: string;
  last_authorized_at: string;
}

export interface DerivTick {
  symbol: string;
  deriv_symbol: string;
  quote: number;
  bid: number;
  ask: number;
  spread: number;
  timestamp: string;
  epoch: number;
}

export interface DerivStatusResponse {
  configured: boolean;
  offlineBuildMode?: boolean;
  wsUrl: string;
  tokenMasked: string | null;
  connected: boolean;
  account: DerivAccountInfo | null;
  lastTick: DerivTick | null;
}

export const DERIV_TICK_MAX_LIVE_AGE_SEC = 120;

export type DerivTickDisplayState = 'LIVE' | 'STALE' | 'OFFLINE' | 'DISCONNECTED' | 'UNAVAILABLE';

export function deriveDerivTickDisplayState(
  status: Pick<DerivStatusResponse, 'connected' | 'offlineBuildMode' | 'account' | 'lastTick'> | null,
  nowMs: number = Date.now()
): {
  state: DerivTickDisplayState;
  isDemo: boolean;
  ageSeconds: number | null;
  label: string;
} {
  const isDemo = status?.account ? status.account.is_virtual === 1 : true;
  if (!status || !status.lastTick || !Number.isFinite(status.lastTick.quote)) {
    return {
      state: 'UNAVAILABLE',
      isDemo,
      ageSeconds: null,
      label: 'الحالة: UNAVAILABLE (لا توجد تكة حية)',
    };
  }
  const tickMs = Number.isFinite(status.lastTick.epoch) && status.lastTick.epoch > 0
    ? status.lastTick.epoch * 1000
    : Date.parse(status.lastTick.timestamp);
  const ageSeconds = Number.isFinite(tickMs) ? Math.max(0, Math.floor((nowMs - tickMs) / 1000)) : null;
  const spreadLabel = Number.isFinite(status.lastTick.spread) ? `سبريد Deriv: ${status.lastTick.spread} $` : 'سبريد غير متوفر';
  const modeSuffix = isDemo ? ' · DEMO' : '';

  if (status.offlineBuildMode) {
    return {
      state: 'OFFLINE',
      isDemo,
      ageSeconds,
      label: `${spreadLabel} · OFFLINE${modeSuffix}`,
    };
  }
  if (!status.connected) {
    return {
      state: 'DISCONNECTED',
      isDemo,
      ageSeconds,
      label: `${spreadLabel} · STALE / DISCONNECTED${modeSuffix}`,
    };
  }
  if (ageSeconds === null || ageSeconds > DERIV_TICK_MAX_LIVE_AGE_SEC) {
    return {
      state: 'STALE',
      isDemo,
      ageSeconds,
      label: `${spreadLabel} · STALE${ageSeconds !== null ? ` (${ageSeconds}s)` : ''}${modeSuffix}`,
    };
  }
  return {
    state: 'LIVE',
    isDemo,
    ageSeconds,
    label: `${spreadLabel} · LIVE${modeSuffix}`,
  };
}

export const DerivBrokerPanel: React.FC = () => {
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [wsUrl, setWsUrl] = useState('wss://api.derivws.com/trading/v1/options/ws/public');
  const [status, setStatus] = useState<DerivStatusResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Trade form states
  const [tradeDirection, setTradeDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [tradeAmount, setTradeAmount] = useState<number>(10);
  const [tradeDuration, setTradeDuration] = useState<number>(15);
  const [lastTradeResult, setLastTradeResult] = useState<any | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await apiRequest<DerivStatusResponse>('/api/deriv/status');
      setStatus(res);
      setStatusError(null);
      if (res.wsUrl) setWsUrl(res.wsUrl);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'تعذر جلب حالة اتصال Deriv');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useAutonomousSync(fetchStatus);

  const handleConnect = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setActionBusy('connect');
    setMsg(null);
    setLastTradeResult(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        account?: DerivAccountInfo;
        error?: string;
        latencyMs: number;
      }>('/api/deriv/connect', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim() || undefined, wsUrl: wsUrl.trim() }),
      });

      if (res.success && res.account) {
        setMsg({
          type: 'ok',
          text: `تم الاتصال بنجاح وتفويض الحساب التجريبي (${res.account.loginid}) برصيد ${res.account.balance.toLocaleString()} ${res.account.currency} (زمن الاستجابة: ${res.latencyMs}ms)`,
        });
      } else {
        setMsg({ type: 'err', text: res.error || 'فشل الاتصال بـ Deriv WebSocket' });
      }
      await fetchStatus();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'تعذر إتمام الاتصال' });
    } finally {
      setActionBusy(null);
    }
  };

  const handleSyncCandles = async () => {
    setActionBusy('sync');
    setMsg(null);
    try {
      const res = await apiRequest<{ count: number; timeframe: string; latestClose: number; source: string }>(
        '/api/deriv/sync-candles',
        {
          method: 'POST',
          body: JSON.stringify({ timeframe: 'M15', count: 60 }),
        }
      );
      setMsg({
        type: 'ok',
        text: `تمت مزامنة ${res.count} شمعة لحظية لإطار ${res.timeframe} بسعر إغلاق $${res.latestClose.toFixed(2)} من ${res.source}.`,
      });
      await fetchStatus();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'فشل مزامنة الشموع' });
    } finally {
      setActionBusy(null);
    }
  };

  const handleExecuteTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionBusy('trade');
    setMsg(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        trade: any;
        message: string;
      }>('/api/deriv/execute-demo-trade', {
        method: 'POST',
        body: JSON.stringify({
          direction: tradeDirection,
          amount: tradeAmount,
          durationMinutes: tradeDuration,
        }),
      });

      setLastTradeResult(res.trade);
      setMsg({
        type: 'ok',
        text: `تم تنفيذ الصفقة التجريبية (${res.trade.direction}) بنجاح! رقم العقد: ${res.trade.contractId}، رصيد الحساب المتبقي: $${res.trade.balanceAfter}.`,
      });
      await fetchStatus();
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'فشل تنفيذ الصفقة التجريبية' });
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      {/* Header Banner */}
      <div className="rounded-xl border border-[#D4AF37]/30 bg-gradient-to-r from-[#11141B] via-[#151922] to-[#11141B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#D4AF37]/20 text-[#D4AF37]">
                <Zap className="h-4 w-4" />
              </span>
              <span className="font-en text-sm font-bold text-[#F5F5F5]">Deriv API Direct WebSocket Integration</span>
              <span className="rounded bg-[#20B486]/20 px-2 py-0.5 text-[10px] font-bold text-[#20B486]">
                DEMO / VIRTUAL ONLY
              </span>
            </div>
            <p className="mt-1 text-[#9298A5]">
              اتصال مباشر عبر WebSocket بسيرفرات Deriv لجلب أسعار الذهب اللحظية (<span className="font-en text-[#F4D675]">frxXAUUSD</span>) وتنفيذ صفقات الحساب التجريبي بديلاً عن MT5.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-en text-xs font-bold ${
                status?.offlineBuildMode
                  ? 'border border-[#F2A93B]/30 bg-[#F2A93B]/10 text-[#F2A93B]'
                  : status?.connected
                    ? 'border border-[#20B486]/30 bg-[#20B486]/10 text-[#20B486]'
                    : 'border border-[#F2A93B]/30 bg-[#F2A93B]/10 text-[#F2A93B]'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${status?.connected && !status?.offlineBuildMode ? 'bg-[#20B486] animate-pulse' : 'bg-[#F2A93B]'}`} />
              {status?.offlineBuildMode ? 'OFFLINE BUILD MODE' : status?.connected ? 'WEBSOCKET CONNECTED' : 'PENDING CONFIGURATION'}
            </span>
          </div>
        </div>
        {status?.offlineBuildMode && (
          <div className="mt-3 rounded-lg border border-[#F2A93B]/40 bg-[#F2A93B]/10 px-3 py-2 text-[11px] text-[#F2A93B]">
            وضع التطوير غير المتصل مفعّل (OFFLINE_BUILD_MODE = true): تم إيقاف اتصال Deriv WebSocket الخارجي مؤقتاً مع إبقاء DERIV_API_TOKEN ورابط WebSocket محفوظين لإعادة التفعيل بضغطة زر.
          </div>
        )}
      </div>

      {msg && (
        <div
          className={`flex items-start gap-2 rounded-xl border p-4 text-xs ${
            msg.type === 'ok'
              ? 'border-[#20B486]/30 bg-[#20B486]/10 text-[#20B486]'
              : 'border-[#E34D59]/30 bg-[#E34D59]/10 text-[#E34D59]'
          }`}
        >
          {msg.type === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Account Info Cards (if connected) */}
      {status?.account && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
            <div className="text-[11px] text-[#9298A5]">رقم الحساب التجريبي (Login ID)</div>
            <div className="mt-1 font-en text-base font-bold text-[#F4D675]">{status.account.loginid}</div>
            <div className="mt-0.5 text-[10px] text-[#20B486]">
              {status.account.is_virtual === 1 ? 'حساب تجريبي معتمد (Virtual Demo)' : 'حساب حقيقي'}
            </div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
            <div className="text-[11px] text-[#9298A5]">الرصيد المتاح (Balance)</div>
            <div className="mt-1 font-mono-num text-lg font-bold text-[#F5F5F5]">
              ${Number(status.account.balance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              <span className="mr-1 text-xs text-[#9298A5]">{status.account.currency}</span>
            </div>
            <div className="mt-0.5 text-[10px] text-[#9298A5]">محدث لحظياً عبر WebSocket</div>
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
            <div className="text-[11px] text-[#9298A5]">سعر الذهب المباشر (frxXAUUSD)</div>
            <div className="mt-1 font-mono-num text-lg font-bold text-[#38BDF8]">
              {status.lastTick ? `$${status.lastTick.quote.toFixed(2)}` : 'غير متوفر'}
            </div>
            <div className="mt-0.5 text-[10px] text-[#9298A5]">
              {deriveDerivTickDisplayState(status).label}
            </div>
            {statusError && (
              <div className="mt-1 text-[10px] text-[#E34D59]">
                تعذر تحديث الحالة: {statusError}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
            <div className="text-[11px] text-[#9298A5]">صلاحيات التوكن (Scopes)</div>
            <div className="mt-1 font-en text-xs font-semibold text-[#F5F5F5]">
              {status.account.scopes?.join(' · ') || 'read · trade'}
            </div>
            <div className="mt-0.5 text-[10px] text-[#20B486]">صلاحية القراءة والتنفيذ التجريبي</div>
          </div>
        </div>
      )}

      {/* Configuration Form */}
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
          <Key className="h-4 w-4 text-[#D4AF37]" />
          <span>إعدادات الاتصال بمفتاح DERIV_API_TOKEN</span>
        </h3>
        <p className="mt-1 text-[#9298A5]">
          أدخل مفتاح التوكن الخاص بحسابك التجريبي في Deriv، وسيتم حفظه واستخدامه في جلسات قراءة الأسعار وتنفيذ الأوامر التجريبية.
        </p>

        <form onSubmit={handleConnect} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-[#F5F5F5]">
                رابط WebSocket (Deriv WS Endpoint)
              </label>
              <div className="relative">
                <input
                  type="text"
                  dir="ltr"
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                  placeholder="wss://api.derivws.com/trading/v1/options/ws/public"
                  className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <p className="mt-1 text-[10px] text-[#9298A5]">
                البث العام الفوري لـ <span className="font-en">frxXAUUSD</span> يستخدم <span className="font-en">wss://api.derivws.com/trading/v1/options/ws/public</span> تلقائياً (الرابط القديم <span className="font-en">ws.derivws.com</span> متوقف بـ HTTP 530).
              </p>
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#F5F5F5]">
                متغير DERIV_API_TOKEN
                {status?.tokenMasked && (
                  <span className="mr-2 font-en text-[11px] text-[#20B486]">
                    (المفتاح الحالي: {status.tokenMasked})
                  </span>
                )}
              </label>
              <div className="relative">
                <input
                  type={showToken ? 'text' : 'password'}
                  dir="ltr"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={status?.tokenMasked ? 'اتركه فارغاً للاحتفاظ بالمفتاح الحالي، أو أدخل مفتاحاً جديداً' : 'أدخل مفتاح Deriv API Token'}
                  className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 pr-10 text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute left-2.5 top-2.5 text-[#9298A5] hover:text-[#F5F5F5]"
                >
                  {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="mt-1 text-[10px] text-[#9298A5]">
                من لوحة تحكم Deriv: توجه إلى <span className="font-en">Account Settings → API Token</span> واختر صلاحيات <span className="font-en">Read</span> و <span className="font-en">Trade</span>.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={actionBusy !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-2.5 font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${actionBusy === 'connect' ? 'animate-spin' : ''}`} />
              <span>{actionBusy === 'connect' ? 'جارٍ الاتصال والتفويض...' : 'حفظ وتوصيل Deriv WebSocket'}</span>
            </button>

            <button
              type="button"
              onClick={handleSyncCandles}
              disabled={actionBusy !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-[#292E38] bg-[#08090D] px-4 py-2.5 font-semibold text-[#F5F5F5] hover:border-[#D4AF37] disabled:opacity-50"
            >
              <Activity className="h-4 w-4 text-[#38BDF8]" />
              <span>مزامنة شموع الذهب M15 الفورية</span>
            </button>
          </div>
        </form>
      </div>

      {/* Interactive Demo Trading Test Panel */}
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
              <DollarSign className="h-4 w-4 text-[#20B486]" />
              <span>لوحة تنفيذ الصفقات على الحساب التجريبي (Deriv Demo Trade Console)</span>
            </h3>
            <p className="mt-1 text-[#9298A5]">
              اختبار تنفيذ أوامر الشراء والبيع المباشرة على زوج الذهب مقابل الدولار (<span className="font-en">frxXAUUSD</span>) في حساب Deriv التجريبي الآمن.
            </p>
          </div>
          <span className="rounded bg-[#D4AF37]/10 px-2.5 py-1 font-en text-[11px] font-bold text-[#F4D675]">
            ZERO REAL CAPITAL RISK
          </span>
        </div>

        <form onSubmit={handleExecuteTrade} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block font-medium text-[#9298A5]">نوع الصفقة / الاتجاه</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTradeDirection('BUY')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 font-bold transition-all ${
                    tradeDirection === 'BUY'
                      ? 'bg-[#20B486] text-[#08090D] shadow-md shadow-[#20B486]/20'
                      : 'border border-[#292E38] bg-[#08090D] text-[#9298A5] hover:text-[#F5F5F5]'
                  }`}
                >
                  <ArrowUpRight className="h-4 w-4" />
                  <span>شراء (BUY/CALL)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTradeDirection('SELL')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 font-bold transition-all ${
                    tradeDirection === 'SELL'
                      ? 'bg-[#E34D59] text-[#F5F5F5] shadow-md shadow-[#E34D59]/20'
                      : 'border border-[#292E38] bg-[#08090D] text-[#9298A5] hover:text-[#F5F5F5]'
                  }`}
                >
                  <ArrowDownRight className="h-4 w-4" />
                  <span>بيع (SELL/PUT)</span>
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#9298A5]">مبلغ الصفقة التجريبي (Stake USD)</label>
              <div className="relative">
                <input
                  type="number"
                  min={1}
                  max={5000}
                  step={1}
                  value={tradeAmount}
                  onChange={(e) => setTradeAmount(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                />
                <span className="absolute left-3 top-2.5 font-en text-[#9298A5]">USD</span>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#9298A5]">مدة العقد (Minutes / Expiry)</label>
              <select
                value={tradeDuration}
                onChange={(e) => setTradeDuration(Number(e.target.value))}
                className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
              >
                <option value={5}>5 دقائق (M5)</option>
                <option value={15}>15 دقيقة (M15 - الأساسي)</option>
                <option value={30}>30 دقيقة (M30)</option>
                <option value={60}>60 دقيقة (H1)</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-[#292E38] pt-4">
            <div className="text-[11px] text-[#9298A5]">
              الربح التقديري المتوقع: <span className="font-mono-num font-bold text-[#20B486]">${(tradeAmount * 1.95).toFixed(2)} USD</span> (+95%)
            </div>

            <button
              type="submit"
              disabled={actionBusy !== null}
              className={`inline-flex items-center gap-2 rounded-lg px-6 py-2.5 font-bold transition-all disabled:opacity-50 ${
                tradeDirection === 'BUY'
                  ? 'bg-[#20B486] text-[#08090D] hover:bg-[#20B486]/90'
                  : 'bg-[#E34D59] text-[#F5F5F5] hover:bg-[#E34D59]/90'
              }`}
            >
              <Play className="h-4 w-4" />
              <span>{actionBusy === 'trade' ? 'جارٍ إرسال الأمر إلى Deriv...' : `تنفيذ صفقة ${tradeDirection === 'BUY' ? 'شراء' : 'بيع'} تجريبية`}</span>
            </button>
          </div>
        </form>

        {/* Last Executed Trade Result */}
        {lastTradeResult && (
          <div className="mt-4 rounded-lg border border-[#20B486]/30 bg-[#20B486]/10 p-4 font-mono-num text-xs text-[#F5F5F5]">
            <div className="flex items-center justify-between border-b border-[#20B486]/20 pb-2">
              <span className="font-bold text-[#20B486]">تفاصيل الصفقة المنفذة بنجاح في Deriv Demo</span>
              <span className="font-en text-[11px] text-[#9298A5]">{lastTradeResult.executedAt}</span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <span className="text-[#9298A5]">رقم العقد:</span>
                <div className="font-bold text-[#F4D675]">{lastTradeResult.contractId}</div>
              </div>
              <div>
                <span className="text-[#9298A5]">رقم المعاملة (Tx):</span>
                <div className="font-bold">{lastTradeResult.transactionId}</div>
              </div>
              <div>
                <span className="text-[#9298A5]">سعر الدخول:</span>
                <div className="font-bold">${Number(lastTradeResult.spotPrice).toFixed(2)}</div>
              </div>
              <div>
                <span className="text-[#9298A5]">الرصيد بعد الشراء:</span>
                <div className="font-bold text-[#20B486]">${Number(lastTradeResult.balanceAfter).toFixed(2)}</div>
              </div>
            </div>
            <div className="mt-2 text-[11px] text-[#9298A5]">{lastTradeResult.longcode}</div>
          </div>
        )}
      </div>
    </div>
  );
};
