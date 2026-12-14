import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  FileCheck2,
  Lock,
  Play,
  PlusCircle,
  PowerOff,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import { DemoTradingTerminal } from '../components/DemoTradingTerminal';
import {
  syncInstitutionTransactionToFirestore,
  syncTradingOperationToFirestore,
  syncTradingReportToFirestore,
  syncTradingSessionToFirestore,
} from '../firebase';
import type {
  AuthUser,
  InstitutionTransaction,
  PersistenceStatusResponse,
  TradingSessionOperation,
  TradingSessionRecord,
  TradingSessionReport,
} from '../types';

interface TradingSessionsPageProps {
  currentUser: AuthUser;
}

export const TradingSessionsPage: React.FC<TradingSessionsPageProps> = ({ currentUser }) => {
  const [activeSession, setActiveSession] = useState<TradingSessionRecord | null>(null);
  const [openSessions, setOpenSessions] = useState<TradingSessionRecord[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<TradingSessionRecord[]>([]);
  const [transactions, setTransactions] = useState<InstitutionTransaction[]>([]);
  const [persistence, setPersistence] = useState<PersistenceStatusResponse | null>(null);

  const [selectedArchiveId, setSelectedArchiveId] = useState<string | null>(null);
  const [selectedArchiveDetail, setSelectedArchiveDetail] = useState<{
    session: TradingSessionRecord;
    operations: TradingSessionOperation[];
    closingReport: TradingSessionReport | null;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [scopeAll, setScopeAll] = useState(false);

  // Manual Open Session Form
  const [accountRef, setAccountRef] = useState('ACC-PRIMARY');
  const [symbol, setSymbol] = useState('XAUUSD');
  const [mode, setMode] = useState<'SIMULATION' | 'PAPER_ANALYSIS'>('SIMULATION');
  const [openingBalance, setOpeningBalance] = useState('10000');
  const [openNotes, setOpenNotes] = useState('');

  // Record Operation Form
  const [opSide, setOpSide] = useState<'BUY' | 'SELL' | 'ADJUSTMENT'>('BUY');
  const [opVolume, setOpVolume] = useState('0.10');
  const [opEntryPrice, setOpEntryPrice] = useState('2650.00');
  const [opExitPrice, setOpExitPrice] = useState('');
  const [opPnl, setOpPnl] = useState('125.00');
  const [opNotes, setOpNotes] = useState('');

  // Explicit Close Confirmation Modal
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [closingNotes, setClosingNotes] = useState('');
  const [closeConfirmChecked, setCloseConfirmChecked] = useState(false);

  const canManage = currentUser.role_id !== 'VIEWER';
  const canViewAll = ['SUPER ADMIN', 'AUDITOR', 'CEO'].includes(currentUser.role_id);

  const loadAll = useCallback(async () => {
    try {
      setError(null);
      const q = scopeAll && canViewAll ? '?scope=all' : '';
      const [sessionsRes, txRes, persistRes] = await Promise.all([
        apiRequest<{
          activeSession: TradingSessionRecord | null;
          openSessions: TradingSessionRecord[];
          archivedSessions: TradingSessionRecord[];
        }>(`/api/trading-sessions${q}`),
        apiRequest<InstitutionTransaction[]>(`/api/transactions${q}`),
        apiRequest<PersistenceStatusResponse>('/api/persistence/status'),
      ]);
      setActiveSession(sessionsRes.activeSession);
      setOpenSessions(sessionsRes.openSessions || []);
      setArchivedSessions(sessionsRes.archivedSessions || []);
      setTransactions(txRes || []);
      setPersistence(persistRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات جلسات التداول');
    } finally {
      setLoading(false);
    }
  }, [scopeAll, canViewAll]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useAutonomousSync(loadAll);

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ session: TradingSessionRecord }>('/api/trading-sessions/open', {
        method: 'POST',
        body: JSON.stringify({
          accountRef,
          symbol,
          mode,
          openingBalance: Number(openingBalance),
          notes: openNotes,
        }),
      });
      void syncTradingSessionToFirestore(res.session.id, {
        accountRef: res.session.account_ref,
        symbol: res.session.symbol,
        mode: res.session.mode,
        openingBalance: res.session.opening_balance,
        currentBalance: res.session.current_balance,
        realizedPnl: res.session.realized_pnl,
        operationsCount: res.session.operations_count,
        status: res.session.status,
        openedAt: res.session.opened_at,
      }).catch(() => {});
      setOpenNotes('');
      setFeedback(`تم فتح جلسة التداول (${res.session.id}) بنجاح. ستبقى مفتوحة بشكل دائم حتى تنهيها يدوياً.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فتح جلسة التداول');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordOperation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    setError(null);
    setFeedback(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ session: TradingSessionRecord; operation: TradingSessionOperation }>(
        `/api/trading-sessions/${activeSession.id}/operations`,
        {
          method: 'POST',
          body: JSON.stringify({
            side: opSide,
            symbol: activeSession.symbol,
            volume: Number(opVolume),
            entryPrice: Number(opEntryPrice),
            exitPrice: opExitPrice.trim() ? Number(opExitPrice) : null,
            pnl: Number(opPnl),
            notes: opNotes,
          }),
        }
      );
      void syncTradingOperationToFirestore(res.operation.id, {
        sessionId: res.operation.session_id,
        side: res.operation.side,
        symbol: res.operation.symbol,
        volume: res.operation.volume,
        entryPrice: res.operation.entry_price,
        exitPrice: res.operation.exit_price,
        pnl: res.operation.pnl,
        balanceAfter: res.operation.balance_after,
        status: res.operation.status,
      }).catch(() => {});
      void syncTradingSessionToFirestore(res.session.id, {
        accountRef: res.session.account_ref,
        symbol: res.session.symbol,
        mode: res.session.mode,
        openingBalance: res.session.opening_balance,
        currentBalance: res.session.current_balance,
        realizedPnl: res.session.realized_pnl,
        operationsCount: res.session.operations_count,
        status: res.session.status,
        openedAt: res.session.opened_at,
      }).catch(() => {});
      void syncInstitutionTransactionToFirestore(`TX-${res.operation.id}`, {
        txType: 'TRADING_OPERATION',
        symbol: res.operation.symbol,
        title: `عملية ${res.operation.side} على ${res.operation.symbol}`,
        summary: `PnL: ${res.operation.pnl} · Balance: ${res.operation.balance_after}`,
        status: 'RECORDED',
        pageContext: 'trading-sessions',
      }).catch(() => {});

      setOpNotes('');
      setFeedback(`تم تسجيل العملية (${res.operation.side}) وحفظ الرصيد المحدّث (${res.session.current_balance.toFixed(2)}) في قاعدة البيانات الدائمة.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل العملية');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCloseSession = async () => {
    if (!activeSession || !closeConfirmChecked) return;
    setError(null);
    setFeedback(null);
    setBusy(true);
    try {
      const res = await apiRequest<{
        session: TradingSessionRecord;
        closingReport: TradingSessionReport;
        operations: TradingSessionOperation[];
      }>(`/api/trading-sessions/${activeSession.id}/close`, {
        method: 'POST',
        body: JSON.stringify({ confirmed: true, closingNotes }),
      });

      void syncTradingReportToFirestore(res.closingReport.id, {
        sessionId: res.closingReport.session_id,
        openingBalance: res.closingReport.opening_balance,
        closingBalance: res.closingReport.closing_balance,
        totalPnl: res.closingReport.total_pnl,
        totalOperations: res.closingReport.total_operations,
        buyCount: res.closingReport.buy_count,
        sellCount: res.closingReport.sell_count,
        reportHash: res.closingReport.report_hash,
      }).catch(() => {});
      void syncTradingSessionToFirestore(res.session.id, {
        accountRef: res.session.account_ref,
        symbol: res.session.symbol,
        mode: res.session.mode,
        openingBalance: res.session.opening_balance,
        currentBalance: res.session.current_balance,
        closingBalance: res.session.closing_balance,
        realizedPnl: res.session.realized_pnl,
        operationsCount: res.session.operations_count,
        status: 'CLOSED',
        openedAt: res.session.opened_at,
        closedAt: res.session.closed_at,
        closingReportId: res.closingReport.id,
      }).catch(() => {});

      setCloseModalOpen(false);
      setClosingNotes('');
      setCloseConfirmChecked(false);
      setSelectedArchiveId(res.session.id);
      setSelectedArchiveDetail(res);
      setFeedback(`تم إنهاء الجلسة (${res.session.id}) وأرشفتها وإصدار التقرير الختامي غير القابل للتعديل (${res.closingReport.id}).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنهاء الجلسة');
    } finally {
      setBusy(false);
    }
  };

  const handleInspectArchive = async (sessionId: string) => {
    setError(null);
    setSelectedArchiveId(sessionId);
    try {
      const detail = await apiRequest<{
        session: TradingSessionRecord;
        operations: TradingSessionOperation[];
        closingReport: TradingSessionReport | null;
      }>(`/api/trading-sessions/${sessionId}`);
      setSelectedArchiveDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فتح تفاصيل الجلسة المؤرشفة');
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-28 animate-pulse rounded-2xl border border-[#292E38] bg-[#151922]" />
        <div className="h-64 animate-pulse rounded-2xl border border-[#292E38] bg-[#151922]" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-en rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-0.5 text-[10px] font-bold text-[#F4D675]">
              PERMANENT INSTITUTIONAL SESSIONS
            </span>
            <span className="font-en rounded border border-[#20B486]/40 bg-[#20B486]/10 px-2 py-0.5 text-[10px] font-bold text-[#20B486]">
              REALISTIC DEMO EXECUTION (DERIV / YAHOO GC=F XAUUSD) · NO LIVE REAL MONEY
            </span>
          </div>
          <h1 className="mt-2 text-xl font-bold text-[#F5F5F5]">
            محرك الصفقات التجريبي الواقعي وإدارة جلسات التداول
          </h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            تنفيذ صفقات XAUUSD تجريبية بالأسعار الحية من Deriv WebSocket وYahoo Finance (GC=F) + biquote.io مع حساب الأرباح والخسائر والحفظ الدائم، ضمن جلسات تداول مفتوحة لا تنتهي تلقائياً.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canViewAll && (
            <button
              type="button"
              onClick={() => setScopeAll((v) => !v)}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                scopeAll
                  ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F4D675]'
                  : 'border-[#292E38] bg-[#151922] text-[#9298A5]'
              }`}
            >
              {scopeAll ? 'عرض جميع المستخدمين (مفعّل)' : 'عرض جلساتي فقط'}
            </button>
          )}
          <button
            type="button"
            onClick={() => loadAll()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs text-[#9298A5] hover:text-[#F4D675]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>تحديث السجلات</span>
          </button>
        </div>
      </div>

      {/* Persistence Engine Status Strip */}
      {persistence && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-4 text-xs sm:grid-cols-3">
          <div className="flex items-center gap-3">
            <Database className="h-4 w-4 shrink-0 text-[#20B486]" />
            <div>
              <div className="font-bold text-[#F5F5F5]">قاعدة البيانات المحلية الدائمة (SQLite)</div>
              <div className="font-en text-[11px] text-[#20B486]">ACTIVE · Non-Destructive Startup</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <ShieldCheck className={`h-4 w-4 shrink-0 ${persistence.postgresql.connected ? 'text-[#20B486]' : 'text-[#F2A93B]'}`} />
            <div>
              <div className="font-bold text-[#F5F5F5]">مزامنة PostgreSQL المؤسسية</div>
              <div className={`font-en text-[11px] ${persistence.postgresql.connected ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                {persistence.postgresql.mode}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Archive className="h-4 w-4 shrink-0 text-[#D4AF37]" />
            <div>
              <div className="font-bold text-[#F5F5F5]">إحصائيات الحفظ الدائم</div>
              <div className="font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
                Open: {persistence.counts.openTradingSessions} · Archived: {persistence.counts.archivedTradingSessions} · Tx: {persistence.counts.transactions}
              </div>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">
          {feedback}
        </div>
      )}

      {/* Realistic In-App Demo Trading Engine (Deriv WS / Yahoo+Biquote XAUUSD) */}
      <DemoTradingTerminal
        currentUser={currentUser}
        activeSessionId={activeSession?.id ?? null}
        onTradeChanged={() => {
          void loadAll();
        }}
      />

      {/* Active Open Session OR Open New Session */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left/Main Column: Active Session & Operations */}
        <div className="space-y-6 lg:col-span-8">
          {activeSession ? (
            <section className="luxury-surface-gold space-y-5 rounded-2xl p-6">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#292E38] pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded bg-[#20B486]/20 px-2.5 py-1 text-[11px] font-bold text-[#20B486]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      جلسة مفتوحة ومستمرة · لا تنتهي تلقائياً
                    </span>
                    <span className="font-en rounded bg-[#08090D] px-2.5 py-1 text-[11px] font-bold text-[#F4D675]">
                      {activeSession.id}
                    </span>
                    <span className="font-en rounded bg-[#08090D] px-2 py-1 text-[11px] text-[#9298A5]">
                      {activeSession.account_ref} · {activeSession.symbol} · {activeSession.mode}
                    </span>
                  </div>
                  <div className="mt-2 text-xs text-[#9298A5]">
                    تاريخ الفتح اليدوي:{' '}
                    <span className="font-mono-num text-[#F5F5F5]" dir="ltr">
                      {new Date(activeSession.opened_at).toLocaleString('en-GB')}
                    </span>
                    {activeSession.notes && <span className="mr-3 text-[#D1D5DB]">· {activeSession.notes}</span>}
                  </div>
                </div>

                {canManage && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setCloseConfirmChecked(false);
                      setCloseModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#E34D59]/60 bg-[#E34D59]/15 px-4 py-2.5 text-xs font-bold text-[#E34D59] hover:bg-[#E34D59] hover:text-white disabled:opacity-60"
                  >
                    <PowerOff className="h-4 w-4" />
                    <span>إنهاء الجلسة</span>
                  </button>
                )}
              </div>

              {/* Balance & PnL Metrics */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                  <div className="text-[11px] text-[#9298A5]">الرصيد الافتتاحي</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]" dir="ltr">
                    ${activeSession.opening_balance.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                  <div className="text-[11px] text-[#9298A5]">الرصيد الحالي الدائم</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#F4D675]" dir="ltr">
                    ${activeSession.current_balance.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                  <div className="text-[11px] text-[#9298A5]">صافي الربح / الخسارة</div>
                  <div
                    className={`font-mono-num mt-1 flex items-center gap-1 text-lg font-bold ${
                      activeSession.realized_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                    }`}
                    dir="ltr"
                  >
                    {activeSession.realized_pnl >= 0 ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                    {activeSession.realized_pnl >= 0 ? '+' : ''}
                    ${activeSession.realized_pnl.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                  <div className="text-[11px] text-[#9298A5]">عدد العمليات المحفوظة</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]" dir="ltr">
                    {activeSession.operations_count}
                  </div>
                </div>
              </div>

              {/* Record Operation Form */}
              {canManage && (
                <form
                  onSubmit={handleRecordOperation}
                  className="space-y-3 rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#F4D675]">تسجيل عملية شراء / بيع / تسوية جديدة داخل الجلسة</span>
                    <span className="font-en text-[10px] text-[#9298A5]">{activeSession.mode}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9298A5]">النوع</label>
                      <select
                        value={opSide}
                        onChange={(e) => setOpSide(e.target.value as 'BUY' | 'SELL' | 'ADJUSTMENT')}
                        className="font-en w-full rounded border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
                      >
                        <option value="BUY">BUY</option>
                        <option value="SELL">SELL</option>
                        <option value="ADJUSTMENT">ADJUSTMENT</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9298A5]">الحجم (Lots)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        dir="ltr"
                        value={opVolume}
                        onChange={(e) => setOpVolume(e.target.value)}
                        className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9298A5]">سعر الدخول</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        dir="ltr"
                        value={opEntryPrice}
                        onChange={(e) => setOpEntryPrice(e.target.value)}
                        className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9298A5]">سعر الخروج (اختياري)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        dir="ltr"
                        placeholder="—"
                        value={opExitPrice}
                        onChange={(e) => setOpExitPrice(e.target.value)}
                        className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9298A5]">الربح / الخسارة ($)</label>
                      <input
                        type="number"
                        step="0.01"
                        required
                        dir="ltr"
                        value={opPnl}
                        onChange={(e) => setOpPnl(e.target.value)}
                        className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2.5 py-2 text-[#F5F5F5]"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="text"
                      placeholder="ملاحظات العملية أو مبرر التحليل..."
                      value={opNotes}
                      onChange={(e) => setOpNotes(e.target.value)}
                      className="min-w-[220px] flex-1 rounded border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-60"
                    >
                      <PlusCircle className="h-4 w-4" />
                      <span>تسجيل وحفظ دائم</span>
                    </button>
                  </div>
                </form>
              )}

              {/* Active Operations Table */}
              <div>
                <h3 className="mb-2 text-xs font-bold text-[#F5F5F5]">سجل عمليات الجلسة المفتوحة</h3>
                {!activeSession.operations || activeSession.operations.length === 0 ? (
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-5 text-center text-xs text-[#9298A5]">
                    لم تُسجل عمليات في هذه الجلسة بعد. ستبقى الجلسة مفتوحة ومحفوظة حتى تقوم بإنهائها يدوياً.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-[#292E38] bg-[#08090D]">
                    <table className="w-full text-right text-xs">
                      <thead className="border-b border-[#292E38] text-[11px] text-[#9298A5]">
                        <tr>
                          <th className="px-3 py-2.5">النوع</th>
                          <th className="px-3 py-2.5">الأداة</th>
                          <th className="px-3 py-2.5">الحجم</th>
                          <th className="px-3 py-2.5">الدخول</th>
                          <th className="px-3 py-2.5">الخروج</th>
                          <th className="px-3 py-2.5">PnL</th>
                          <th className="px-3 py-2.5">الرصيد بعد</th>
                          <th className="px-3 py-2.5">الوقت</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292E38]/60">
                        {activeSession.operations.map((op) => (
                          <tr key={op.id}>
                            <td className="px-3 py-2 font-en font-bold">
                              <span
                                className={
                                  op.side === 'BUY'
                                    ? 'text-[#20B486]'
                                    : op.side === 'SELL'
                                      ? 'text-[#E34D59]'
                                      : 'text-[#F4D675]'
                                }
                              >
                                {op.side}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-en">{op.symbol}</td>
                            <td className="px-3 py-2 font-mono-num" dir="ltr">{op.volume}</td>
                            <td className="px-3 py-2 font-mono-num" dir="ltr">{op.entry_price}</td>
                            <td className="px-3 py-2 font-mono-num" dir="ltr">{op.exit_price ?? '—'}</td>
                            <td
                              className={`px-3 py-2 font-mono-num font-bold ${
                                op.pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                              }`}
                              dir="ltr"
                            >
                              {op.pnl >= 0 ? '+' : ''}
                              {op.pnl.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 font-mono-num text-[#F4D675]" dir="ltr">
                              ${op.balance_after.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
                              {new Date(op.created_at).toLocaleTimeString('en-GB')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          ) : (
            <section className="luxury-surface rounded-2xl p-8 text-center">
              <Play className="mx-auto h-8 w-8 text-[#D4AF37]" />
              <h2 className="mt-3 text-base font-bold text-[#F5F5F5]">لا توجد جلسة تداول مفتوحة حالياً</h2>
              <p className="mt-1 text-xs text-[#9298A5]">
                افتح جلسة تداول جديدة يدوياً من اللوحة الجانبية. تبدأ كل جلسة جديدة بسجل تشغيلي مستقل وتبقى مفتوحة بلا انتهاء تلقائي حتى تضغط «إنهاء الجلسة» وتؤكد العملية.
              </p>
            </section>
          )}
        </div>

        {/* Right Column: Manual Open New Trading Session */}
        <div className="space-y-6 lg:col-span-4">
          <section className="luxury-surface rounded-2xl p-5">
            <h2 className="text-sm font-bold text-[#F4D675]">فتح جلسة تداول جديدة يدوياً</h2>
            <p className="mt-1 text-[11px] text-[#9298A5]">
              مقصور على أصحاب الصلاحية في وضع المحاكاة أو التحليل الورقي.
            </p>

            {openSessions.some((s) => s.user_id === currentUser.id && s.account_ref === accountRef.trim()) && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#F2A93B]/40 bg-[#F2A93B]/10 p-3 text-[11px] text-[#F2A93B]">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  توجد جلسة مفتوحة حالياً على الحساب <span className="font-en font-bold">{accountRef}</span>. أنهِ الجلسة الحالية أولاً أو اختر مرجع حساب مختلفاً.
                </span>
              </div>
            )}

            <form onSubmit={handleOpenSession} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[#9298A5]">مرجع الحساب</label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={accountRef}
                  onChange={(e) => setAccountRef(e.target.value)}
                  className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[#9298A5]">الأداة</label>
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value)}
                    className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[#9298A5]">وضع الجلسة</label>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as 'SIMULATION' | 'PAPER_ANALYSIS')}
                    className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                  >
                    <option value="SIMULATION">SIMULATION</option>
                    <option value="PAPER_ANALYSIS">PAPER_ANALYSIS</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[#9298A5]">الرصيد الافتتاحي ($)</label>
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  required
                  dir="ltr"
                  value={openingBalance}
                  onChange={(e) => setOpeningBalance(e.target.value)}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[#9298A5]">ملاحظات الافتتاح</label>
                <input
                  type="text"
                  placeholder="خطة الجلسة / هدف المخاطرة..."
                  value={openNotes}
                  onChange={(e) => setOpenNotes(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                />
              </div>
              <button
                type="submit"
                disabled={!canManage || busy}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2.5 font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                <span>{canManage ? 'فتح جلسة التداول يدوياً' : 'دور VIEWER للعرض فقط'}</span>
              </button>
            </form>
          </section>

          {/* Recent User Persistent Transactions */}
          <section className="luxury-surface rounded-2xl p-5">
            <h2 className="text-sm font-bold text-[#F5F5F5]">سجل المعاملات الدائمة للمستخدم</h2>
            <div className="mt-3 max-h-72 space-y-2 overflow-y-auto text-xs">
              {transactions.length === 0 ? (
                <div className="text-[#9298A5]">لا توجد معاملات مسجلة بعد.</div>
              ) : (
                transactions.slice(0, 12).map((tx) => (
                  <div key={tx.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#F4D675]">{tx.title}</span>
                      <span className="font-en text-[10px] text-[#20B486]">{tx.status}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[#D1D5DB]">{tx.summary}</div>
                    <div className="font-mono-num mt-1 text-[10px] text-[#9298A5]" dir="ltr">
                      {tx.id} · {new Date(tx.created_at).toLocaleString('en-GB')}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Archive & Closing Reports Section */}
      <section className="luxury-surface rounded-2xl p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Archive className="h-5 w-5 text-[#D4AF37]" />
            <h2 className="text-base font-bold text-[#F5F5F5]">
              أرشيف جلسات التداول السابقة والتقارير الختامية
            </h2>
          </div>
          <span className="font-mono-num text-xs text-[#9298A5]">
            إجمالي الجلسات المؤرشفة: {archivedSessions.length}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            {archivedSessions.length === 0 ? (
              <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-6 text-center text-xs text-[#9298A5]">
                لا توجد جلسات مغلقة في الأرشيف بعد. عند إنهاء الجلسة الحالية يدوياً وتأكيدها، ستُحفظ هنا مع تقريرها الختامي الكامل.
              </div>
            ) : (
              archivedSessions.map((sess) => (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => handleInspectArchive(sess.id)}
                  className={`w-full rounded-xl border p-4 text-right text-xs transition ${
                    selectedArchiveId === sess.id
                      ? 'border-[#D4AF37] bg-[#D4AF37]/10'
                      : 'border-[#292E38] bg-[#08090D] hover:border-[#D4AF37]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-en font-bold text-[#F4D675]">{sess.id}</span>
                    <span
                      className={`font-mono-num font-bold ${
                        sess.realized_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                      }`}
                      dir="ltr"
                    >
                      {sess.realized_pnl >= 0 ? '+' : ''}${sess.realized_pnl.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9298A5]">
                    <span className="font-en">
                      {sess.account_ref} · {sess.symbol} · Ops: {sess.operations_count}
                    </span>
                    <span className="font-mono-num" dir="ltr">
                      ${sess.opening_balance.toFixed(2)} &rarr; ${(sess.closing_balance ?? sess.current_balance).toFixed(2)}
                    </span>
                  </div>
                  <div className="font-mono-num mt-1 text-[10px] text-[#9298A5]" dir="ltr">
                    Closed: {sess.closed_at ? new Date(sess.closed_at).toLocaleString('en-GB') : '—'}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-7">
            {selectedArchiveDetail ? (
              <div className="space-y-4 rounded-xl border border-[#D4AF37]/35 bg-[#08090D] p-5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
                  <div className="flex items-center gap-2">
                    <FileCheck2 className="h-4 w-4 text-[#20B486]" />
                    <span className="font-bold text-[#F5F5F5]">
                      التقرير الختامي للجلسة <span className="font-en text-[#F4D675]">{selectedArchiveDetail.session.id}</span>
                    </span>
                  </div>
                  <span className="font-en rounded bg-[#20B486]/15 px-2 py-0.5 text-[10px] font-bold text-[#20B486]">
                    IMMUTABLE ARCHIVED REPORT
                  </span>
                </div>

                {selectedArchiveDetail.closingReport && (
                  <>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
                        <div className="text-[10px] text-[#9298A5]">الرصيد الافتتاحي</div>
                        <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]" dir="ltr">
                          ${selectedArchiveDetail.closingReport.opening_balance.toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
                        <div className="text-[10px] text-[#9298A5]">الرصيد الختامي</div>
                        <div className="font-mono-num mt-1 font-bold text-[#F4D675]" dir="ltr">
                          ${selectedArchiveDetail.closingReport.closing_balance.toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
                        <div className="text-[10px] text-[#9298A5]">إجمالي الأرباح/الخسائر</div>
                        <div
                          className={`font-mono-num mt-1 font-bold ${
                            selectedArchiveDetail.closingReport.total_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                          }`}
                          dir="ltr"
                        >
                          {selectedArchiveDetail.closingReport.total_pnl >= 0 ? '+' : ''}
                          ${selectedArchiveDetail.closingReport.total_pnl.toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
                        <div className="text-[10px] text-[#9298A5]">العمليات (شراء / بيع)</div>
                        <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]" dir="ltr">
                          {selectedArchiveDetail.closingReport.total_operations} ({selectedArchiveDetail.closingReport.buy_count}B / {selectedArchiveDetail.closingReport.sell_count}S)
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3 text-[11px] text-[#9298A5]">
                      <div>
                        رقم التقرير: <span className="font-en text-[#F5F5F5]">{selectedArchiveDetail.closingReport.id}</span>
                      </div>
                      <div className="mt-1 truncate">
                        بصمة التحقق (SHA-256): <span className="font-mono-num text-[#F4D675]" dir="ltr">{selectedArchiveDetail.closingReport.report_hash}</span>
                      </div>
                      {selectedArchiveDetail.closingReport.summary?.closingNotes && (
                        <div className="mt-1 text-[#D1D5DB]">
                          ملاحظات الإغلاق: {selectedArchiveDetail.closingReport.summary.closingNotes}
                        </div>
                      )}
                    </div>
                  </>
                )}

                <div>
                  <div className="mb-2 font-bold text-[#F5F5F5]">كشف العمليات المؤرشفة ({selectedArchiveDetail.operations.length})</div>
                  {selectedArchiveDetail.operations.length === 0 ? (
                    <div className="text-[#9298A5]">لا توجد عمليات مسجلة داخل هذه الجلسة.</div>
                  ) : (
                    <div className="max-h-60 overflow-y-auto rounded-lg border border-[#292E38]">
                      <table className="w-full text-right text-[11px]">
                        <thead className="border-b border-[#292E38] bg-[#11141B] text-[#9298A5]">
                          <tr>
                            <th className="px-2.5 py-2">النوع</th>
                            <th className="px-2.5 py-2">الحجم</th>
                            <th className="px-2.5 py-2">الدخول</th>
                            <th className="px-2.5 py-2">PnL</th>
                            <th className="px-2.5 py-2">الرصيد بعد</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#292E38]/60">
                          {selectedArchiveDetail.operations.map((op) => (
                            <tr key={op.id}>
                              <td className="px-2.5 py-2 font-en font-bold">{op.side}</td>
                              <td className="px-2.5 py-2 font-mono-num" dir="ltr">{op.volume}</td>
                              <td className="px-2.5 py-2 font-mono-num" dir="ltr">{op.entry_price}</td>
                              <td
                                className={`px-2.5 py-2 font-mono-num font-bold ${
                                  op.pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                                }`}
                                dir="ltr"
                              >
                                {op.pnl >= 0 ? '+' : ''}
                                {op.pnl.toFixed(2)}
                              </td>
                              <td className="px-2.5 py-2 font-mono-num text-[#F4D675]" dir="ltr">
                                ${op.balance_after.toFixed(2)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex h-full min-h-[220px] items-center justify-center rounded-xl border border-dashed border-[#292E38] bg-[#08090D] p-6 text-center text-xs text-[#9298A5]">
                اختر أي جلسة سابقة من القائمة لعرض التقرير الختامي الكامل وجميع عملياتها.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Explicit Confirmation Modal for «إنهاء الجلسة» */}
      {closeModalOpen && activeSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg space-y-4 rounded-2xl border border-[#E34D59]/50 bg-[#11141B] p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-[#E34D59]" />
              <div>
                <h3 className="text-base font-bold text-[#F5F5F5]">تأكيد إنهاء جلسة التداول وإصدار التقرير الختامي</h3>
                <p className="mt-1 text-xs text-[#9298A5]">
                  لن تُغلق الجلسة إلا بعد تأكيدك هنا. عند الإغلاق سيتم أرشفة الجلسة <span className="font-en text-[#F4D675]">{activeSession.id}</span> نهائياً وإصدار تقرير ختامي غير قابل للتعديل.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
              <div>
                <div className="text-[#9298A5]">الرصيد الافتتاحي</div>
                <div className="font-mono-num font-bold text-[#F5F5F5]" dir="ltr">${activeSession.opening_balance.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-[#9298A5]">الرصيد الختامي المتوقع</div>
                <div className="font-mono-num font-bold text-[#F4D675]" dir="ltr">${activeSession.current_balance.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-[#9298A5]">إجمالي PnL</div>
                <div className={`font-mono-num font-bold ${activeSession.realized_pnl >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}`} dir="ltr">
                  {activeSession.realized_pnl >= 0 ? '+' : ''}${activeSession.realized_pnl.toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-[#9298A5]">عدد العمليات</div>
                <div className="font-mono-num font-bold text-[#F5F5F5]" dir="ltr">{activeSession.operations_count}</div>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9298A5]">ملاحظات الإغلاق الختامية (اختياري)</label>
              <textarea
                rows={2}
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                placeholder="ملخص قرار الإغلاق أو تقييم الأداء..."
                className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5]"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-[#F5F5F5]">
              <input
                type="checkbox"
                checked={closeConfirmChecked}
                onChange={(e) => setCloseConfirmChecked(e.target.checked)}
                className="h-4 w-4 accent-[#E34D59]"
              />
              <span>أؤكد رغبتي في إنهاء الجلسة نهائياً وإصدار التقرير الختامي وأرشفتها.</span>
            </label>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setCloseModalOpen(false)}
                className="rounded-lg border border-[#292E38] px-4 py-2 text-xs font-semibold text-[#9298A5] hover:text-[#F5F5F5]"
              >
                إلغاء والبقاء مفتوحة
              </button>
              <button
                type="button"
                disabled={!closeConfirmChecked || busy}
                onClick={handleConfirmCloseSession}
                className="inline-flex items-center gap-2 rounded-lg bg-[#E34D59] px-5 py-2 text-xs font-bold text-white hover:bg-[#E34D59]/90 disabled:opacity-50"
              >
                <PowerOff className="h-4 w-4" />
                <span>{busy ? 'جارٍ الإغلاق والأرشفة...' : 'تأكيد إنهاء الجلسة'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
