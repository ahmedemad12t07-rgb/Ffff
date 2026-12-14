import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  DollarSign,
  Globe,
  Key,
  Layers,
  Link2,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

export interface Mt5AccountData {
  login: string | number | null;
  broker: string;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number | null;
  leverage: number | null;
  floatingPnl: number;
  server: string | null;
  isDemo: boolean;
  asOf: string;
}

export interface Mt5QuoteData {
  symbol: string;
  bid: number;
  ask: number;
  spread: number;
  last: number;
  timestamp: string;
  latencyMs: number;
}

export interface Mt5BridgeStatusResponse {
  configured: boolean;
  source: 'SECRETS_ENV' | 'DB_SETTINGS' | 'FREE_FEED' | 'NONE';
  bridgeUrlMasked: string | null;
  connected: boolean;
  lastSuccessfulCheck: string | null;
  lastError: string | null;
  latencyMs: number | null;
  twelveDataConfigured?: boolean;
  quoteSource?: string;
  cachedAccount: Mt5AccountData | null;
  cachedQuote: Mt5QuoteData | null;
}

interface Props {
  compact?: boolean;
  onSyncComplete?: () => void;
}

export const Mt5BridgePanel: React.FC<Props> = ({ compact = false, onSyncComplete }) => {
  const [status, setStatus] = useState<Mt5BridgeStatusResponse | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiRequest<Mt5BridgeStatusResponse>('/api/mt5/status');
      setStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل حالة بوابة البيانات والأرصدة');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus().catch(() => {});
  }, [loadStatus]);

  useAutonomousSync(loadStatus);

  const handleTestConnection = async () => {
    setBusyAction('test');
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ success: boolean; latencyMs: number; error?: string; provider?: string }>('/api/mt5/test-connection', {
        method: 'POST',
      });
      if (res.success) {
        setMsg(`تم التحقق بنجاح عبر ${res.provider || 'Deriv WS / Yahoo+Biquote'} بزمن استجابة ${res.latencyMs} ms.`);
      } else {
        setError(res.error || 'فشل فحص الاتصال.');
      }
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل فحص الاتصال');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncBalance = async () => {
    setBusyAction('balance');
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        account: Mt5AccountData;
        message: string;
      }>('/api/mt5/sync-balance', { method: 'POST' });
      setMsg(res.message);
      await loadStatus();
      if (onSyncComplete) onSyncComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل جلب وتحديث رصيد الحساب');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncPrice = async () => {
    setBusyAction('price');
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        quote: Mt5QuoteData;
        message: string;
      }>('/api/mt5/sync-price', {
        method: 'POST',
        body: JSON.stringify({ symbol: 'XAUUSD' }),
      });
      setMsg(res.message);
      await loadStatus();
      if (onSyncComplete) onSyncComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل جلب أسعار الذهب من المصادر الحية');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncAll = async () => {
    setBusyAction('all');
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        account?: Mt5AccountData;
        quote?: Mt5QuoteData;
        errors: string[];
        message: string;
      }>('/api/mt5/sync-all', { method: 'POST' });
      if (res.success) {
        setMsg(res.message);
      }
      if (res.errors && res.errors.length > 0) {
        setError(res.errors.join(' | '));
      }
      await loadStatus();
      if (onSyncComplete) onSyncComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشلت المزامنة الشاملة');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveCustomUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customUrl.trim()) return;
    setBusyAction('saveUrl');
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/mt5/config', {
        method: 'POST',
        body: JSON.stringify({ bridgeUrl: customUrl.trim() }),
      });
      setMsg('تم حفظ رابط الجسر بنجاح في إعدادات المؤسسة.');
      setCustomUrl('');
      setShowConfig(false);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل حفظ رابط الجسر');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading) {
    return (
      <div className="luxury-surface rounded-2xl p-6 text-center text-xs text-[#9298A5]">
        <RefreshCw className="mx-auto mb-2 h-5 w-5 animate-spin text-[#D4AF37]" />
        جارٍ فحص بوابة الأسعار الحية (Deriv / Yahoo+Biquote) وحالة الرصيد...
      </div>
    );
  }

  const isConfigured = status?.configured;
  const isConnected = status?.connected;
  const account = status?.cachedAccount;
  const quote = status?.cachedQuote;

  return (
    <div className="luxury-surface space-y-4 rounded-2xl border border-[#D4AF37]/30 p-5 text-xs text-[#F5F5F5]">
      {/* Header & Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#292E38] pb-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/15 text-[#D4AF37]">
            <Server className="h-5 w-5" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-en text-sm font-bold text-[#F5F5F5]">Deriv WS & Yahoo/Biquote Quotes + Account Gateway</h2>
              <span
                className={`font-en rounded px-2 py-0.5 text-[10px] font-bold ${
                  isConnected
                    ? 'border border-[#20B486]/40 bg-[#20B486]/15 text-[#20B486]'
                    : isConfigured
                      ? 'border border-[#F2A93B]/40 bg-[#F2A93B]/15 text-[#F2A93B]'
                      : 'border border-[#9298A5]/40 bg-[#9298A5]/15 text-[#9298A5]'
                }`}
              >
                {isConnected ? 'LIVE CONNECTED' : isConfigured ? 'STANDBY / CONFIGURED' : 'NOT CONFIGURED'}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[#9298A5]">
              مزامنة الأسعار اللحظية والشموع التاريخية لزوج XAUUSD مجاناً عبر <span className="font-en text-[#F4D675]">Deriv WebSocket (frxXAUUSD)</span> وبديل <span className="font-en text-[#F4D675]">Yahoo (GC=F) + biquote.io</span>.
            </p>
          </div>
        </div>

        {/* Source Badge & Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {status?.source && status.source !== 'NONE' && (
            <span className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1 text-[10px] text-[#9298A5]">
              SOURCE: <span className="font-bold text-[#F4D675]">{status.source === 'FREE_FEED' ? 'DERIV / YAHOO FREE' : status.source === 'SECRETS_ENV' ? 'MT5 SECRETS' : 'DATABASE'}</span>
            </span>
          )}

          <button
            type="button"
            onClick={handleSyncAll}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] shadow-sm transition hover:bg-[#e5c158] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'all' ? 'animate-spin' : ''}`} />
            <span>{busyAction === 'all' ? 'جارٍ المزامنة الشاملة...' : 'مزامنة شاملة (الرصيد والأسعار)'}</span>
          </button>

          <button
            type="button"
            onClick={handleTestConnection}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-xs font-semibold text-[#D1D5DB] hover:bg-[#1A1F2B] disabled:opacity-50"
          >
            <Zap className={`h-3.5 w-3.5 text-[#F4D675] ${busyAction === 'test' ? 'animate-spin' : ''}`} />
            <span>فحص الاتصال</span>
          </button>
        </div>
      </div>

      {/* Messages */}
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 p-3 text-[11px] text-[#E34D59]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="flex-1">{error}</div>
        </div>
      )}
      {msg && (
        <div className="flex items-start gap-2 rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 p-3 text-[11px] text-[#20B486]">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="flex-1">{msg}</div>
        </div>
      )}

      {/* URL Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-xs">
        <div className="flex items-center gap-2">
          <Link2 className="h-4 w-4 text-[#D4AF37]" />
          <span className="text-[#9298A5]">رابط خادم الجسر:</span>
          <span className="font-mono text-[#F4D675]" dir="ltr">
            {status?.bridgeUrlMasked || 'غير مهيأ في process.env.MT5_BRIDGE_URL'}
          </span>
          {status?.latencyMs !== null && status?.latencyMs !== undefined && (
            <span className="font-mono text-[10px] text-[#20B486]">({status.latencyMs} ms)</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowConfig(!showConfig)}
          className="text-[11px] font-semibold text-[#9298A5] underline decoration-dotted hover:text-[#F4D675]"
        >
          {showConfig ? 'إخفاء الإعداد' : 'تعديل أو إدخال رابط يدوي'}
        </button>
      </div>

      {/* Collapsible Config Input */}
      {showConfig && (
        <form onSubmit={handleSaveCustomUrl} className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <div className="text-[11px] text-[#9298A5]">
            إذا لم يكن المتغير متاحاً في أسرار AI Studio Secrets، يمكنك حفظ رابط الجسر هنا مباشرة (مثال: <code className="text-[#F4D675]">http://localhost:5000</code> أو رابط <code className="text-[#F4D675]">ngrok / railway</code> الخاص بجهازك):
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              dir="ltr"
              placeholder="http://127.0.0.1:5000 أو https://your-bridge.ngrok-free.app"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              className="font-mono flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
            />
            <button
              type="submit"
              disabled={busyAction === 'saveUrl' || !customUrl.trim()}
              className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#e5c158] disabled:opacity-50"
            >
              حفظ الرابط
            </button>
          </div>
        </form>
      )}

      {/* Grid: 1. Live Account Balance / 2. Live Market Quotes */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Account Balance Card */}
        <div className="rounded-xl border border-[#292E38] bg-[#08090D]/90 p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-[#20B486]" />
              <span className="font-bold text-[#F5F5F5]">بيانات الرصيد والمحفظة الحقيقية</span>
            </div>
            <button
              type="button"
              onClick={handleSyncBalance}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-[#20B486] hover:text-[#2cd19d] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${busyAction === 'balance' ? 'animate-spin' : ''}`} />
              <span>مزامنة الرصيد فقط</span>
            </button>
          </div>

          {account ? (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">الرصيد (Balance)</div>
                <div className="font-mono mt-1 text-base font-bold text-[#20B486]" dir="ltr">
                  ${account.balance.toLocaleString()}
                </div>
                <div className="text-[9px] text-[#9298A5] font-mono">{account.currency}</div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">السيولة (Equity)</div>
                <div className="font-mono mt-1 text-base font-bold text-[#F4D675]" dir="ltr">
                  ${account.equity.toLocaleString()}
                </div>
                <div className="text-[9px] text-[#9298A5] font-mono">
                  {account.floatingPnl >= 0 ? `+${account.floatingPnl}` : account.floatingPnl} PnL
                </div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">الهامش المتاح</div>
                <div className="font-mono mt-1 text-base font-bold text-[#F5F5F5]" dir="ltr">
                  ${account.freeMargin.toLocaleString()}
                </div>
                <div className="text-[9px] text-[#9298A5]">
                  {account.marginLevel ? `${account.marginLevel}% Level` : 'No open margin'}
                </div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">الوسيط / الخادم</div>
                <div className="font-mono mt-1 truncate text-xs font-bold text-[#F5F5F5]" title={account.broker}>
                  {account.broker}
                </div>
                <div className="text-[9px] text-[#9298A5] font-mono">
                  {account.login ? `Login: ${account.login}` : (account.isDemo ? 'DEMO' : 'LIVE')}
                </div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">الهامش المستخدم</div>
                <div className="font-mono mt-1 text-xs font-bold text-[#D1D5DB]" dir="ltr">
                  ${account.margin.toLocaleString()}
                </div>
                <div className="text-[9px] text-[#9298A5] font-mono">
                  {account.leverage ? `Leverage: 1:${account.leverage}` : 'Default'}
                </div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">توقيت آخر جلب</div>
                <div className="font-mono mt-1 text-[11px] font-bold text-[#9298A5]" dir="ltr">
                  {new Date(account.asOf).toLocaleTimeString('en-GB')}
                </div>
                <div className="text-[9px] text-[#20B486]">ACC-PRIMARY Synced</div>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-[#292E38] p-4 text-center text-[#9298A5]">
              لم يتم جلب بيانات الرصيد بعد. اضغط على «مزامنة شاملة» أو «مزامنة الرصيد فقط».
            </div>
          )}
        </div>

        {/* Live Gold Price Quote Card */}
        <div className="rounded-xl border border-[#292E38] bg-[#08090D]/90 p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-[#F4D675]" />
              <span className="font-bold text-[#F5F5F5]">أسعار الذهب اللحظية (XAUUSD)</span>
            </div>
            <button
              type="button"
              onClick={handleSyncPrice}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-[#F4D675] hover:text-[#e5c158] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${busyAction === 'price' ? 'animate-spin' : ''}`} />
              <span>مزامنة الأسعار فقط</span>
            </button>
          </div>

          {quote ? (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="flex items-center justify-between text-[10px] text-[#9298A5]">
                  <span>سعر الشراء (Bid)</span>
                  <ArrowDownRight className="h-3 w-3 text-[#20B486]" />
                </div>
                <div className="font-mono mt-1 text-base font-bold text-[#20B486]" dir="ltr">
                  ${quote.bid.toFixed(2)}
                </div>
                <div className="text-[9px] text-[#9298A5]">سعر البيع المباشر</div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="flex items-center justify-between text-[10px] text-[#9298A5]">
                  <span>سعر الطلب (Ask)</span>
                  <ArrowUpRight className="h-3 w-3 text-[#E34D59]" />
                </div>
                <div className="font-mono mt-1 text-base font-bold text-[#E34D59]" dir="ltr">
                  ${quote.ask.toFixed(2)}
                </div>
                <div className="text-[9px] text-[#9298A5]">سعر الشراء المباشر</div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">السبريد (Spread)</div>
                <div className="font-mono mt-1 text-base font-bold text-[#F4D675]" dir="ltr">
                  {quote.spread.toFixed(2)}
                </div>
                <div className="text-[9px] text-[#9298A5] font-mono">
                  {quote.spread <= 0.35 ? 'سبريد مؤسسي ممتاز' : 'سبريد معتدل'}
                </div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">آخر سعر تنفيذ (Last)</div>
                <div className="font-mono mt-1 text-xs font-bold text-[#F5F5F5]" dir="ltr">
                  ${quote.last.toFixed(2)}
                </div>
                <div className="text-[9px] text-[#9298A5]">XAUUSD Spot</div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">زمن الاستجابة (Latency)</div>
                <div className="font-mono mt-1 text-xs font-bold text-[#20B486]" dir="ltr">
                  {quote.latencyMs} ms
                </div>
                <div className="text-[9px] text-[#20B486]">استجابة حية</div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-2.5">
                <div className="text-[10px] text-[#9298A5]">توقيت الاقتباس</div>
                <div className="font-mono mt-1 text-[11px] font-bold text-[#9298A5]" dir="ltr">
                  {new Date(quote.timestamp).toLocaleTimeString('en-GB')}
                </div>
                <div className="text-[9px] text-[#20B486]">Market Store Updated</div>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-[#292E38] p-4 text-center text-[#9298A5]">
              لم يتم جلب أسعار الذهب من الجسر بعد. اضغط على «مزامنة الأسعار فقط» أو «مزامنة شاملة».
            </div>
          )}
        </div>
      </div>

      {/* Institutional Safeguards Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#292E38] pt-3 text-[11px] text-[#9298A5]">
        <div className="flex items-center gap-1.5">
          <ShieldCheck className="h-4 w-4 text-[#D4AF37]" />
          <span>حوكمة SUPREME GOLD: الاتصال بالجسر مخصص حصرياً لقراءة الأرصدة والأسعار دون أي تفويض لتنفيذ الصفقات الحية.</span>
        </div>
        <div className="font-mono text-[10px] text-[#F4D675]">XAUUSD · M15 / H1 / H4 Normalized</div>
      </div>
    </div>
  );
};
