import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  DollarSign,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import type { AuthUser, DemoTradingStateResponse } from '../types';

interface Props {
  currentUser: AuthUser;
  activeSessionId?: string | null;
  onTradeChanged?: () => void;
}

function formatShortPositionId(id: string): string {
  if (!id) return '—';
  return id.length > 14 ? `#${id.slice(-10)}` : id;
}

function formatTradeDateTimeGmt2(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const formatted = d.toLocaleString('en-GB', {
    timeZone: 'Africa/Khartoum',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return `${formatted} GMT+2`;
}

export const DemoTradingTerminal: React.FC<Props> = ({
  currentUser,
  activeSessionId,
  onTradeChanged,
}) => {
  const [state, setState] = useState<DemoTradingStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [autoPoll, setAutoPoll] = useState(true);

  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [lots, setLots] = useState('0.10');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [tradeNotes, setTradeNotes] = useState('');
  const [resetBalanceInput, setResetBalanceInput] = useState('10000');
  const [showResetBox, setShowResetBox] = useState(false);

  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canTrade = currentUser.role_id !== 'VIEWER';

  const loadState = useCallback(async (forceQuote = false) => {
    try {
      const res = await apiRequest<DemoTradingStateResponse>(
        `/api/demo-trading/state${forceQuote ? '?force=1' : ''}`
      );
      setState(res);
      if (res.autoClosedIds && res.autoClosedIds.length > 0) {
        const summaries = (res.autoClosedTrades || [])
          .map(
            (t) =>
              `${t.direction} @ $${t.closePrice.toFixed(2)} (${t.closeStatus === 'CLOSED_TP' ? 'TP' : 'SL'}: ${t.realizedPnl >= 0 ? '+' : ''}$${t.realizedPnl.toFixed(2)})`
          )
          .join(' · ');
        setMsg(
          summaries
            ? `تم الإغلاق التلقائي عند ملامسة SL/TP: ${summaries}`
            : `تم إغلاق ${res.autoClosedIds.length} صفقة تلقائياً عند ملامسة وقف الخسارة أو جني الأرباح.`
        );
        if (onTradeChanged) onTradeChanged();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات محرك التداول التجريبي');
    } finally {
      setLoading(false);
    }
  }, [onTradeChanged]);

  useEffect(() => {
    void loadState(false);
  }, [loadState]);

  useAutonomousSync(() => loadState(false));

  useEffect(() => {
    if (!autoPoll) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadState(true);
      }
    }, 10000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadState(true);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [autoPoll, loadState]);

  const handleRefreshQuote = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await loadState(true);
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canTrade) return;
    setSubmitting(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/demo-trading/open', {
        method: 'POST',
        body: JSON.stringify({
          direction,
          lots: Number(lots),
          stopLoss: stopLoss.trim() ? Number(stopLoss) : null,
          takeProfit: takeProfit.trim() ? Number(takeProfit) : null,
          tradingSessionId: activeSessionId ?? null,
          notes: tradeNotes.trim() || undefined,
        }),
      });
      setMsg(res.message);
      setStopLoss('');
      setTakeProfit('');
      setTradeNotes('');
      await loadState(false);
      if (onTradeChanged) onTradeChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل فتح الصفقة التجريبية');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClosePosition = async (positionId: string) => {
    setClosingId(positionId);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/demo-trading/positions/${positionId}/close`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setMsg(res.message);
      await loadState(false);
      if (onTradeChanged) onTradeChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إغلاق الصفقة');
    } finally {
      setClosingId(null);
    }
  };

  const handleResetDemoBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/demo-trading/account/init', {
        method: 'POST',
        body: JSON.stringify({ balance: Number(resetBalanceInput) }),
      });
      setMsg(res.message);
      setShowResetBox(false);
      await loadState(false);
      if (onTradeChanged) onTradeChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعادة ضبط الرصيد التجريبي');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading || !state) {
    return (
      <div className="luxury-surface rounded-2xl p-6 text-center text-xs text-[#9298A5]">
        <RefreshCw className="mx-auto mb-2 h-5 w-5 animate-spin text-[#D4AF37]" />
        جارٍ تشغيل محرك التداول التجريبي الواقعي وجلب سعر XAUUSD الحي...
      </div>
    );
  }

  const { quote, account, riskProfile, openPositions, closedPositions } = state;
  const floatingTotal = openPositions.reduce((s, p) => s + Number(p.unrealized_pnl || 0), 0);
  const contractSize =
    riskProfile.broker_contract_size !== null && Number(riskProfile.broker_contract_size) > 0
      ? Number(riskProfile.broker_contract_size)
      : null;
  const leverage =
    riskProfile.broker_leverage !== null && Number(riskProfile.broker_leverage) > 0
      ? Number(riskProfile.broker_leverage)
      : null;
  const accountEquity =
    account.equity !== null && Number(account.equity) > 0
      ? Number(account.equity)
      : account.balance !== null && Number(account.balance) > 0
        ? Number(account.balance)
        : null;
  const parsedLots = Number(lots);
  const execPricePreview = quote ? (direction === 'BUY' ? quote.ask : quote.bid) : null;
  const estMargin =
    execPricePreview && contractSize && leverage && Number.isFinite(parsedLots) && parsedLots > 0
      ? Number(((parsedLots * contractSize * execPricePreview) / leverage).toFixed(2))
      : null;

  const previewSlTp = (() => {
    if (!execPricePreview || !contractSize || !accountEquity) return null;
    const safeLots = Number.isFinite(parsedLots) && parsedLots > 0 ? parsedLots : Number(riskProfile.broker_min_lot || 0);
    if (!Number.isFinite(safeLots) || safeLots <= 0) return null;
    const dollarPerPoint = Math.max(0.01, safeLots * contractSize);
    const maxRiskPct = Math.max(0.1, Number(riskProfile.max_risk_per_trade_pct || 2));
    const maxRiskUsd = Math.max(25, accountEquity * (maxRiskPct / 100));
    const minSafeDist = Math.max(2.5, Number(((quote?.spread ?? 0.35) * 5).toFixed(2)));
    let slDist = 5.0;
    if (dollarPerPoint * 5.0 > maxRiskUsd) {
      slDist = Math.min(5.0, Math.max(minSafeDist, Number((maxRiskUsd / dollarPerPoint).toFixed(2))));
    }
    const tpDist = Number((slDist * 2).toFixed(2));
    return direction === 'BUY'
      ? {
          sl: Number(Math.max(0.01, execPricePreview - slDist).toFixed(2)),
          tp: Number((execPricePreview + tpDist).toFixed(2)),
          slDist,
          tpDist,
        }
      : {
          sl: Number((execPricePreview + slDist).toFixed(2)),
          tp: Number(Math.max(0.01, execPricePreview - tpDist).toFixed(2)),
          slDist,
          tpDist,
        };
  })();

  return (
    <section className="luxury-surface-gold space-y-5 rounded-2xl p-6 text-xs text-[#F5F5F5]">
      {/* Header + Live XAU/USD Ticker */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#292E38] pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-en rounded border border-[#20B486]/40 bg-[#20B486]/15 px-2.5 py-0.5 text-[10px] font-bold text-[#20B486]">
              REALISTIC DEMO ENGINE · NO VPS REQUIRED
            </span>
            <span className="font-en rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2.5 py-0.5 text-[10px] font-bold text-[#F4D675]">
              {quote?.dataSource || 'DERIV WS / YAHOO+BIQUOTE LIVE'}
            </span>
            {!state.offlineBuildMode && (
              <span className="font-en rounded bg-[#20B486]/15 px-2 py-0.5 text-[10px] font-bold text-[#20B486]">
                ONLINE MODE ACTIVE
              </span>
            )}
          </div>
          <h2 className="mt-2 text-lg font-bold text-[#F5F5F5]">
            محرك الصفقات التجريبي الواقعي · XAUUSD
          </h2>
          <p className="mt-0.5 text-[11px] text-[#9298A5]">
            فتح وإغلاق صفقات XAUUSD بالأسعار الفعلية اللحظية (Deriv frxXAUUSD / Yahoo Finance GC=F + biquote.io)، مع تطبيق SL/TP افتراضياً تلقائياً وإغلاق فوري عند ملامستهما.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoPoll((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
              autoPoll
                ? 'border-[#20B486] bg-[#20B486]/15 text-[#20B486]'
                : 'border-[#292E38] bg-[#08090D] text-[#9298A5] hover:text-[#F4D675]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>{autoPoll ? 'مراقبة SL/TP حية كل 10 ث' : 'تفعيل مراقبة الأسعار الحية'}</span>
          </button>
          <button
            type="button"
            onClick={handleRefreshQuote}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'جارٍ التحديث...' : 'تحديث السعر الحقيقي'}</span>
          </button>
        </div>
      </div>

      {/* Kill Switch Warning */}
      {riskProfile.halted === 1 && (
        <div className="flex items-center gap-2 rounded-xl border border-[#E34D59] bg-[#E34D59]/15 px-4 py-3 text-xs text-[#E34D59]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>نظام الطوارئ Kill Switch مفعّل ({riskProfile.halt_reason}) — يُمنع فتح صفقات جديدة حتى رفع الحظر.</span>
        </div>
      )}

      {state.quoteError && (
        <div className="flex items-center gap-2 rounded-xl border border-[#F2A93B]/40 bg-[#F2A93B]/10 px-4 py-3 text-xs text-[#F2A93B]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{state.quoteError}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {msg && (
        <div className="flex items-center gap-2 rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{msg}</span>
        </div>
      )}

      {/* Live Quote + Demo Account Balance Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        <div className="rounded-xl border border-[#20B486]/35 bg-[#08090D] p-3">
          <div className="text-[10px] text-[#9298A5]">سعر البيع (Bid)</div>
          <div className="font-mono-num mt-1 text-base font-bold text-[#20B486]" dir="ltr">
            {quote ? `$${quote.bid.toFixed(2)}` : '—'}
          </div>
          <div className="text-[9px] text-[#9298A5]">{quote?.dataSource || 'Live Feed'}</div>
        </div>
        <div className="rounded-xl border border-[#E34D59]/35 bg-[#08090D] p-3">
          <div className="text-[10px] text-[#9298A5]">سعر الشراء (Ask)</div>
          <div className="font-mono-num mt-1 text-base font-bold text-[#E34D59]" dir="ltr">
            {quote ? `$${quote.ask.toFixed(2)}` : '—'}
          </div>
          <div className="text-[9px] text-[#9298A5]">Spread: {quote ? quote.spread.toFixed(2) : '—'}</div>
        </div>
        <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
          <div className="flex items-center justify-between text-[10px] text-[#9298A5]">
            <span>الرصيد (Balance)</span>
            <button
              type="button"
              onClick={() => setShowResetBox((v) => !v)}
              className="text-[10px] text-[#D4AF37] underline"
            >
              ضبط
            </button>
          </div>
          <div className="font-mono-num mt-1 text-base font-bold text-[#F5F5F5]" dir="ltr">
            ${account.balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="rounded-xl border border-[#D4AF37]/35 bg-[#08090D] p-3">
          <div className="text-[10px] text-[#9298A5]">السيولة (Equity)</div>
          <div className="font-mono-num mt-1 text-base font-bold text-[#F4D675]" dir="ltr">
            ${account.equity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
          <div className="text-[10px] text-[#9298A5]">الربح/الخسارة العائمة</div>
          <div
            className={`font-mono-num mt-1 text-base font-bold ${
              floatingTotal >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
            }`}
            dir="ltr"
          >
            {floatingTotal >= 0 ? '+' : ''}${floatingTotal.toFixed(2)}
          </div>
        </div>
        <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
          <div className="text-[10px] text-[#9298A5]">الهامش المستخدم</div>
          <div className="font-mono-num mt-1 text-sm font-bold text-[#F5F5F5]" dir="ltr">
            ${account.used_margin.toFixed(2)}
          </div>
          <div className="text-[9px] text-[#9298A5]">
            متاح: ${account.available_margin.toFixed(2)}
          </div>
        </div>
        <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
          <div className="text-[10px] text-[#9298A5]">مستوى الهامش</div>
          <div className="font-mono-num mt-1 text-sm font-bold text-[#20B486]" dir="ltr">
            {account.margin_level !== null ? `${account.margin_level.toFixed(1)}%` : '∞ Safe'}
          </div>
          <div className="text-[9px] text-[#9298A5]">
            {leverage && contractSize ? `1:${leverage} · ${contractSize}oz` : 'مواصفات الوسيط غير مكتملة'}
          </div>
        </div>
      </div>

      {/* Optional Demo Balance Init/Reset Bar */}
      {showResetBox && (
        <form
          onSubmit={handleResetDemoBalance}
          className="flex flex-wrap items-center gap-3 rounded-xl border border-[#D4AF37]/40 bg-[#08090D] p-3"
        >
          <DollarSign className="h-4 w-4 text-[#D4AF37]" />
          <span className="text-[#D1D5DB]">تحديد رأس مال الحساب التجريبي ($):</span>
          <input
            type="number"
            min="100"
            max="10000000"
            step="100"
            dir="ltr"
            value={resetBalanceInput}
            onChange={(e) => setResetBalanceInput(e.target.value)}
            className="font-mono-num w-36 rounded border border-[#292E38] bg-[#11141B] px-3 py-1.5 text-[#F5F5F5]"
          />
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-[#D4AF37] px-3.5 py-1.5 font-bold text-[#08090D]"
          >
            اعتماد الرصيد
          </button>
          <button
            type="button"
            onClick={() => setShowResetBox(false)}
            className="text-[#9298A5] hover:text-[#F5F5F5]"
          >
            إلغاء
          </button>
        </form>
      )}

      {/* Main Grid: Order Ticket + Open Positions */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Order Ticket */}
        <form
          onSubmit={handleOpenTrade}
          className="space-y-3 rounded-xl border border-[#292E38] bg-[#08090D] p-4 lg:col-span-4"
        >
          <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
            <span className="font-bold text-[#F4D675]">تذكرة تنفيذ صفقة XAUUSD تجريبية</span>
            <span className="font-en text-[10px] text-[#9298A5]">Instant Market</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDirection('BUY')}
              className={`flex flex-col items-center rounded-lg border py-2.5 transition ${
                direction === 'BUY'
                  ? 'border-[#20B486] bg-[#20B486]/20 text-[#20B486]'
                  : 'border-[#292E38] bg-[#11141B] text-[#9298A5]'
              }`}
            >
              <span className="font-en flex items-center gap-1 font-bold">
                <ArrowUpRight className="h-3.5 w-3.5" /> BUY
              </span>
              <span className="font-mono-num mt-0.5 text-[11px]" dir="ltr">
                {quote ? `$${quote.ask.toFixed(2)}` : '—'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setDirection('SELL')}
              className={`flex flex-col items-center rounded-lg border py-2.5 transition ${
                direction === 'SELL'
                  ? 'border-[#E34D59] bg-[#E34D59]/20 text-[#E34D59]'
                  : 'border-[#292E38] bg-[#11141B] text-[#9298A5]'
              }`}
            >
              <span className="font-en flex items-center gap-1 font-bold">
                <ArrowDownRight className="h-3.5 w-3.5" /> SELL
              </span>
              <span className="font-mono-num mt-0.5 text-[11px]" dir="ltr">
                {quote ? `$${quote.bid.toFixed(2)}` : '—'}
              </span>
            </button>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#9298A5]">
              <span>حجم العقد (Lots)</span>
              <div className="flex gap-1">
                {['0.01', '0.05', '0.10', '0.50'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setLots(preset)}
                    className={`font-mono-num rounded px-1.5 py-0.5 text-[10px] ${
                      lots === preset ? 'bg-[#D4AF37] text-[#08090D] font-bold' : 'bg-[#11141B] text-[#9298A5]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={riskProfile.broker_max_lot ?? 50}
              required
              dir="ltr"
              value={lots}
              onChange={(e) => setLots(e.target.value)}
              className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#9298A5]">وقف الخسارة (SL)</label>
              <input
                type="number"
                step="0.01"
                dir="ltr"
                placeholder={previewSlTp ? `تلقائي: $${previewSlTp.sl.toFixed(2)}` : 'تلقائي'}
                value={stopLoss}
                onChange={(e) => setStopLoss(e.target.value)}
                className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9298A5]">جني الأرباح (TP)</label>
              <input
                type="number"
                step="0.01"
                dir="ltr"
                placeholder={previewSlTp ? `تلقائي: $${previewSlTp.tp.toFixed(2)}` : 'تلقائي'}
                value={takeProfit}
                onChange={(e) => setTakeProfit(e.target.value)}
                className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
              />
            </div>
          </div>

          {previewSlTp && (
            <div className="rounded-lg border border-[#D4AF37]/25 bg-[#11141B] px-3 py-1.5 text-[10px] text-[#9298A5]">
              عند ترك الحقول فارغة يُطبّق تلقائياً: <span className="font-mono-num text-[#E34D59]" dir="ltr">SL ${previewSlTp.sl.toFixed(2)} (-${previewSlTp.slDist.toFixed(2)})</span> · <span className="font-mono-num text-[#20B486]" dir="ltr">TP ${previewSlTp.tp.toFixed(2)} (+${previewSlTp.tpDist.toFixed(2)})</span>
            </div>
          )}

          <input
            type="text"
            placeholder="سبب أو ملاحظة الصفقة (اختياري)..."
            value={tradeNotes}
            onChange={(e) => setTradeNotes(e.target.value)}
            className="w-full rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
          />

          <div className="flex items-center justify-between rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[11px] text-[#9298A5]">
            <span>الهامش التقديري المطلوب:</span>
            <span className="font-mono-num font-bold text-[#F4D675]" dir="ltr">
              {estMargin !== null ? `$${estMargin.toFixed(2)}` : 'أكمل مواصفات الوسيط'}
            </span>
          </div>

          <button
            type="submit"
            disabled={!canTrade || submitting || !quote || riskProfile.halted === 1 || estMargin === null}
            className={`w-full rounded-lg py-2.5 text-xs font-bold transition disabled:opacity-50 ${
              direction === 'BUY'
                ? 'bg-[#20B486] text-[#08090D] hover:bg-[#27cc99]'
                : 'bg-[#E34D59] text-white hover:bg-[#f05c68]'
            }`}
          >
            {!canTrade
              ? 'دور VIEWER للعرض فقط'
              : submitting
                ? 'جارٍ التنفيذ بالسعر الفعلي...'
                : `تنفيذ صفقة ${direction} (${lots} Lots) @ $${execPricePreview?.toFixed(2) ?? '—'}`}
          </button>
        </form>

        {/* Open & Closed Positions */}
        <div className="space-y-4 lg:col-span-8">
          {/* Open Positions */}
          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-bold text-[#F5F5F5]">
                الصفقات المفتوحة حالياً ({openPositions.length})
              </span>
              <span className="text-[11px] text-[#9298A5]">تقييم فوري وفق السعر اللحظي ({quote?.dataSource || 'Live Feed'})</span>
            </div>

            {openPositions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#292E38] p-6 text-center text-[#9298A5]">
                لا توجد صفقات تجريبية مفتوحة حالياً. استخدم تذكرة التنفيذ لفتح صفقة XAUUSD بالسعر الحقيقي.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[#292E38] text-[11px] text-[#9298A5]">
                    <tr>
                      <th className="px-2.5 py-2">الاتجاه</th>
                      <th className="px-2.5 py-2">الحجم</th>
                      <th className="px-2.5 py-2">سعر الدخول</th>
                      <th className="px-2.5 py-2">السعر الحالي</th>
                      <th className="px-2.5 py-2">SL / TP</th>
                      <th className="px-2.5 py-2">الربح العائم</th>
                      <th className="px-2.5 py-2">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/60">
                    {openPositions.map((pos) => {
                      const curPrice = quote ? (pos.direction === 'BUY' ? quote.bid : quote.ask) : null;
                      const pnl = Number(pos.unrealized_pnl || 0);
                      return (
                        <tr key={pos.id}>
                          <td className="px-2.5 py-2.5 font-en font-bold">
                            <span className={pos.direction === 'BUY' ? 'text-[#20B486]' : 'text-[#E34D59]'}>
                              {pos.direction}
                            </span>
                          </td>
                          <td className="px-2.5 py-2.5 font-mono-num" dir="ltr">{pos.lots}</td>
                          <td className="px-2.5 py-2.5 font-mono-num" dir="ltr">${pos.open_price.toFixed(2)}</td>
                          <td className="px-2.5 py-2.5 font-mono-num text-[#F4D675]" dir="ltr">
                            {curPrice !== null ? `$${curPrice.toFixed(2)}` : '—'}
                          </td>
                          <td className="px-2.5 py-2.5 font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
                            {pos.stop_loss ?? '—'} / {pos.take_profit ?? '—'}
                          </td>
                          <td
                            className={`px-2.5 py-2.5 font-mono-num font-bold ${
                              pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                            }`}
                            dir="ltr"
                          >
                            <span className="inline-flex items-center gap-1">
                              {pnl >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                              {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}
                            </span>
                          </td>
                          <td className="px-2.5 py-2.5">
                            {canTrade && (
                              <button
                                type="button"
                                disabled={closingId === pos.id}
                                onClick={() => handleClosePosition(pos.id)}
                                className="rounded border border-[#E34D59]/50 bg-[#E34D59]/15 px-2.5 py-1 text-[11px] font-bold text-[#E34D59] hover:bg-[#E34D59] hover:text-white disabled:opacity-50"
                              >
                                {closingId === pos.id ? 'جارٍ الإغلاق...' : 'إغلاق بالسعر الفعلي'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Closed Trades History */}
          <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-bold text-[#F5F5F5]">سجل الصفقات المغلقة ({closedPositions.length})</span>
              <span className="text-[11px] text-[#9298A5]">محفوظة بشكل دائم في قاعدة البيانات</span>
            </div>
            {closedPositions.length === 0 ? (
              <div className="py-3 text-center text-[11px] text-[#9298A5]">لا توجد صفقات مغلقة بعد.</div>
            ) : (
              <div className="max-h-64 overflow-x-auto overflow-y-auto">
                <table className="w-full text-right text-[11px]">
                  <thead className="border-b border-[#292E38] text-[#9298A5]">
                    <tr>
                      <th className="px-2 py-1.5 whitespace-nowrap">رقم الصفقة</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">النوع</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">الحجم</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">الدخول</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">SL / TP</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">الإغلاق</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">الربح المحقق</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">الحالة</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">وقت الفتح (GMT+2)</th>
                      <th className="px-2 py-1.5 whitespace-nowrap">وقت الإغلاق (GMT+2)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/50">
                    {closedPositions.slice(0, 20).map((cp) => {
                      const rpnl = Number(cp.realized_pnl || 0);
                      return (
                        <tr key={cp.id}>
                          <td
                            className="px-2 py-1.5 font-mono-num whitespace-nowrap text-[#D4AF37]"
                            dir="ltr"
                            title={cp.id}
                          >
                            {formatShortPositionId(cp.id)}
                          </td>
                          <td className="px-2 py-1.5 font-en font-bold whitespace-nowrap">
                            <span className={cp.direction === 'BUY' ? 'text-[#20B486]' : 'text-[#E34D59]'}>
                              {cp.direction}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap" dir="ltr">{cp.lots}</td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap" dir="ltr">${cp.open_price.toFixed(2)}</td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap text-[#9298A5]" dir="ltr">
                            {cp.stop_loss ?? '—'} / {cp.take_profit ?? '—'}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap" dir="ltr">
                            {cp.close_price !== null ? `$${cp.close_price.toFixed(2)}` : '—'}
                          </td>
                          <td
                            className={`px-2 py-1.5 font-mono-num font-bold whitespace-nowrap ${
                              rpnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                            }`}
                            dir="ltr"
                          >
                            {rpnl >= 0 ? '+' : ''}${rpnl.toFixed(2)}
                          </td>
                          <td className="px-2 py-1.5 font-en whitespace-nowrap" title={cp.price_source ?? undefined}>
                            <span
                              className={`font-bold ${
                                cp.status === 'CLOSED_TP'
                                  ? 'text-[#20B486]'
                                  : cp.status === 'CLOSED_SL'
                                    ? 'text-[#E34D59]'
                                    : 'text-[#9298A5]'
                              }`}
                            >
                              {cp.status}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap text-[#9298A5]" dir="ltr">
                            {formatTradeDateTimeGmt2(cp.opened_at)}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap text-[#9298A5]" dir="ltr">
                            {formatTradeDateTimeGmt2(cp.closed_at)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
