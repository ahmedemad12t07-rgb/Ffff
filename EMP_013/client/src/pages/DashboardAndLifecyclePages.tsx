/**
 * EMP-013 Pages 1–6:
 * 1. Executive Execution Dashboard
 * 2. Order Lifecycle
 * 3. Live Execution Monitor
 * 4. Broker Connectivity
 * 5. Duplicate Detection
 * 6. Slippage & Spread
 */
import React, { useState } from 'react';
import { ORDER_STATES, ALLOWED_ORDER_TRANSITIONS, type OrderState } from '../../../config/constants';
import type { Emp013Lang } from '../i18n/translations';
import { EMP013_I18N } from '../i18n/translations';
import { KpiCard, SlippageBarSvg, StateBanner, StatusLabel } from '../components/StatusAndCharts';

export const ExecutiveDashboardPage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onModeSwitch: (mode: 'SIMULATION' | 'PAPER' | 'DEMO') => Promise<void>;
  onNavigatePage: (id: string) => void;
  busy: boolean;
}> = ({ overview, lang, onModeSwitch, onNavigatePage, busy }) => {
  const t = EMP013_I18N[lang];
  const kpis = overview?.sweep?.kpis;
  const engines = overview?.sweep?.engines || {};
  const engineCatalog = overview?.catalogs?.engines || [];
  const evValid = Boolean(overview?.evidenceChain?.valid);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label={t.kpis.verificationRate}
          value={kpis?.orderVerificationRatePct != null ? `${kpis.orderVerificationRatePct}%` : 'N/A (0 orders)'}
          tone={kpis?.orderVerificationRatePct === 100 ? 'ok' : 'default'}
        />
        <KpiCard
          label={t.kpis.reconciliationRate}
          value={kpis?.reconciliationRatePct != null ? `${kpis.reconciliationRatePct}%` : 'N/A'}
          tone={kpis?.reconciliationRatePct === 100 ? 'ok' : 'warn'}
        />
        <KpiCard
          label={t.kpis.duplicatePrevention}
          value={kpis?.duplicatePreventionRatePct != null ? `${kpis.duplicatePreventionRatePct}%` : 'N/A'}
          tone="ok"
        />
        <KpiCard
          label={t.kpis.brokerAvailability}
          value={kpis?.brokerAvailabilityPct != null ? `${kpis.brokerAvailabilityPct}%` : 'N/A'}
          sublabel={`Mode: ${overview?.activeMode}`}
        />
        <KpiCard
          label={t.kpis.avgSlippage}
          value={kpis?.avgSlippagePoints != null ? `${kpis.avgSlippagePoints} pts` : 'N/A'}
        />
        <KpiCard
          label={t.kpis.missingEvidence}
          value={kpis?.missingEvidenceRatePct != null ? `${kpis.missingEvidenceRatePct}%` : '0.00%'}
          tone={kpis?.missingEvidenceRatePct === 0 || kpis?.missingEvidenceRatePct == null ? 'ok' : 'bad'}
        />
        <KpiCard
          label={t.kpis.testPassRate}
          value={kpis?.testPassRatePct != null ? `${kpis.testPassRatePct}%` : 'NOT_RUN'}
          tone={kpis?.testPassRatePct === 100 ? 'ok' : 'warn'}
        />
        <KpiCard
          label={t.kpis.evidenceChain}
          value={evValid ? `VALID (${overview?.evidenceChain?.totalRecords ?? 0})` : 'BROKEN'}
          tone={evValid ? 'ok' : 'bad'}
        />
      </div>

      {/* Mode Guard Panel */}
      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-[#F4D675]">{t.modeLabel}</div>
            <div className="mt-0.5 text-[11px] text-[#9298A5]">{t.demoDisabledHint}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['SIMULATION', 'PAPER', 'DEMO'] as const).map((m) => {
              const active = overview?.activeMode === m;
              const disabledDemo = m === 'DEMO' && !overview?.mt5BridgeVerifiedHealthy;
              return (
                <button
                  key={m}
                  type="button"
                  disabled={busy}
                  onClick={() => void onModeSwitch(m)}
                  className={`border px-3 py-1.5 font-mono text-xs font-semibold transition-colors ${
                    active
                      ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]'
                      : disabledDemo
                        ? 'border-[#292E38] bg-[#0C0E14] text-[#646B7A] hover:border-amber-500/40'
                        : 'border-[#292E38] bg-[#151922] text-[#E5E7EB] hover:border-[#D4AF37]/60'
                  }`}
                >
                  {m} {disabledDemo ? '(LOCKED)' : ''}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* All 18 Mandatory Engines Status Matrix */}
      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">
            {lang === 'ar' ? 'سجل المحركات الحتمية الثمانية عشر (ENG-001 .. ENG-018)' : '18 Deterministic Execution Integrity Engines (ENG-001 .. ENG-018)'}
          </h3>
          <button
            type="button"
            onClick={() => onNavigatePage('live-execution-monitor')}
            className="border border-[#D4AF37]/50 bg-[#151922] px-2.5 py-1 text-[11px] font-semibold text-[#F4D675] hover:bg-[#D4AF37]/10"
          >
            {t.buttons.submitTask}
          </button>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {engineCatalog.map((meta: any) => {
            const key = meta.code.replace('-', '_');
            const res = engines[key];
            const tone = !res
              ? 'muted'
              : res.status === 'VERIFIED' || res.validationPassed
                ? 'ok'
                : res.status === 'FAILED'
                  ? 'bad'
                  : 'warn';
            return (
              <div key={meta.code} className="border border-[#292E38] bg-[#151922] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-[#F4D675]">{meta.code}</span>
                  <StatusLabel tone={tone} text={res ? res.status : 'NOT_RUN'} />
                </div>
                <div className="mt-1 text-xs font-semibold text-[#F5F5F5]">
                  {lang === 'ar' ? meta.nameAr : meta.name}
                </div>
                <div className="mt-1 text-[11px] text-[#9298A5]">{meta.description}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const OrderLifecyclePage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onTransition: (orderId: string, newState: OrderState, reason: string) => Promise<void>;
}> = ({ overview, lang, onTransition }) => {
  const orders = overview?.orders || [];
  const events = overview?.orderEvents || [];
  const [selectedOrderId, setSelectedOrderId] = useState<string>(orders[0]?.orderId || '');
  const [targetState, setTargetState] = useState<OrderState>('RECONCILIATION_REQUIRED');
  const [reason, setReason] = useState('Manual lifecycle verification step');
  const [feedback, setFeedback] = useState<string | null>(null);

  const activeOrder = orders.find((o: any) => o.orderId === selectedOrderId) || orders[0];
  const legalTargets = activeOrder ? ALLOWED_ORDER_TRANSITIONS[activeOrder.state as OrderState] || [] : [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    setFeedback(null);
    try {
      await onTransition(activeOrder.orderId, targetState, reason);
      setFeedback(`Transition applied -> ${targetState}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Transition blocked');
    }
  };

  return (
    <div className="space-y-4">
      <StateBanner
        type="info"
        title={lang === 'ar' ? 'آلة الحالة الصارمة (12 حالة رسمية)' : 'Strict 12-State Order Machine Guard'}
        detail={
          lang === 'ar'
            ? 'يمنع الانتقال المباشر من SUBMITTED إلى VERIFIED، ويحظر إعادة إرسال أوامر UNKNOWN تلقائياً، ويشترط وجود إثبات Fill Ledger لحالة FILLED.'
            : 'Blocks direct SUBMITTED->VERIFIED jumps, prohibits auto-resending UNKNOWN orders, and requires Fill Ledger + 5-way match for VERIFIED.'
        }
      />

      {orders.length === 0 ? (
        <StateBanner type="warn" title="EMPTY LEDGER" detail={EMP013_I18N[lang].noOrders} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <form onSubmit={handleSubmit} className="space-y-3 border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="text-xs font-bold text-[#F4D675]">
              {lang === 'ar' ? 'اختبار انتقال حالة الأمر' : 'Order State Transition Console'}
            </h3>
            <div>
              <label className="block text-[11px] text-[#9298A5]">Order ID</label>
              <select
                value={activeOrder?.orderId || ''}
                onChange={(e) => setSelectedOrderId(e.target.value)}
                className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs text-[#F5F5F5]"
              >
                {orders.map((o: any) => (
                  <option key={o.orderId} value={o.orderId}>
                    {o.orderId} · {o.state} · {o.side} {o.requestedVolume}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-[11px] text-[#9298A5]">
              Legal transitions from <span className="font-mono text-[#F4D675]">{activeOrder?.state}</span>:{' '}
              <span className="font-mono text-emerald-300">{legalTargets.length ? legalTargets.join(', ') : 'TERMINAL'}</span>
            </div>
            <div>
              <label className="block text-[11px] text-[#9298A5]">Target State (including illegal test)</label>
              <select
                value={targetState}
                onChange={(e) => setTargetState(e.target.value as OrderState)}
                className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs text-[#F5F5F5]"
              >
                {ORDER_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#9298A5]">Audit Reason</label>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs text-[#F5F5F5]"
              />
            </div>
            <button type="submit" className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
              Apply State Guard Check
            </button>
            {feedback && <div className="border border-[#292E38] bg-[#0C0E14] p-2 font-mono text-[11px] text-[#F4D675]">{feedback}</div>}
          </form>

          <div className="border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Recent State Transition Events</h3>
            <div className="max-h-72 space-y-1.5 overflow-y-auto font-mono text-[11px]">
              {events.slice(0, 20).map((ev: any) => (
                <div key={ev.eventId} className="border border-[#292E38] bg-[#151922] p-2">
                  <div className="flex justify-between text-[#F5F5F5]">
                    <span>{ev.orderId}</span>
                    <span className="text-[#F4D675]">{ev.previousState} → {ev.newState}</span>
                  </div>
                  <div className="mt-0.5 text-[#9298A5]">{ev.reason}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const LiveExecutionMonitorPage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onSubmitOrder: (payload: Record<string, unknown>) => Promise<any>;
  busy: boolean;
}> = ({ overview, lang, onSubmitOrder, busy }) => {
  const t = EMP013_I18N[lang];
  const specs = overview?.specs || [];
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [requestedVolume, setRequestedVolume] = useState('0.10');
  const [requestedSl, setRequestedSl] = useState('2640.00');
  const [requestedTp, setRequestedTp] = useState('2665.00');
  const [requireSl, setRequireSl] = useState(true);
  const [scenario, setScenario] = useState('NORMAL_FILL');
  const [idempotencyKey, setIdempotencyKey] = useState(() => `IDEM_${Date.now()}`);
  const [specId, setSpecId] = useState(specs[0]?.specId || 'SPEC_XAUUSD_CENT_APPROVED');
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const runTask = async (reuseSameKey: boolean) => {
    setResultMsg(null);
    const key = reuseSameKey ? idempotencyKey : `IDEM_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    if (!reuseSameKey) setIdempotencyKey(key);
    try {
      const res = await onSubmitOrder({
        taskId: `TSK_${key}`,
        sourceUnit: 'MGR-002',
        strategyId: 'STRAT_GOLD_V3',
        symbol: 'XAUUSD',
        side,
        orderType: 'MARKET',
        requestedVolume: Number(requestedVolume),
        referenceBid: 2650.0,
        referenceAsk: 2650.3,
        requestedSl: scenario === 'MISSING_SL' ? null : requestedSl ? Number(requestedSl) : null,
        requestedTp: requestedTp ? Number(requestedTp) : null,
        requireSl,
        specId: specId || specs[0]?.specId || 'SPEC_XAUUSD_CENT_APPROVED',
        idempotencyKey: key,
        credentialsVerified: true,
        scenario,
      });
      setResultMsg(
        res?.duplicateBlocked
          ? `DUPLICATE BLOCKED cleanly by ENG-003 (Order ${res.order.orderId})`
          : `Order ${res.order.orderId} processed -> State: ${res.order.state} | Verification: ${res.order.verificationState}`
      );
    } catch (err) {
      setResultMsg(err instanceof Error ? err.message : 'Execution rejected');
    }
  };

  const orders = overview?.orders || [];

  return (
    <div className="space-y-4">
      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-[#F4D675]">{t.buttons.submitTask}</h3>
          <StatusLabel tone="info" text={`MODE: ${overview?.activeMode}`} />
        </div>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <label className="block text-[11px] text-[#9298A5]">Side</label>
            <select value={side} onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs">
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#9298A5]">Lot Volume</label>
            <input value={requestedVolume} onChange={(e) => setRequestedVolume(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs tabular-nums" />
          </div>
          <div>
            <label className="block text-[11px] text-[#9298A5]">Stop Loss</label>
            <input value={requestedSl} onChange={(e) => setRequestedSl(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs tabular-nums" />
          </div>
          <div>
            <label className="block text-[11px] text-[#9298A5]">Take Profit</label>
            <input value={requestedTp} onChange={(e) => setRequestedTp(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs tabular-nums" />
          </div>
          <div>
            <label className="block text-[11px] text-[#9298A5]">Execution Scenario</label>
            <select value={scenario} onChange={(e) => setScenario(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs">
              <option value="NORMAL_FILL">NORMAL_FILL</option>
              <option value="PARTIAL_FILL">PARTIAL_FILL</option>
              <option value="OUT_OF_ORDER_FILLS">OUT_OF_ORDER_FILLS</option>
              <option value="CANCEL_AFTER_PARTIAL">CANCEL_AFTER_PARTIAL</option>
              <option value="DISCONNECT_UNKNOWN">DISCONNECT_UNKNOWN</option>
              <option value="MISSING_SL">MISSING_SL (Triggers HALT)</option>
              <option value="REJECTED_MARGIN">REJECTED_MARGIN</option>
              <option value="SLIPPAGE_SPIKE">SLIPPAGE_SPIKE</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#9298A5]">Contract Spec</label>
            <select value={specId} onChange={(e) => setSpecId(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs">
              {specs.map((s: any) => (
                <option key={s.specId} value={s.specId}>
                  {s.specId}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-[#E5E7EB]">
            <input type="checkbox" checked={requireSl} onChange={(e) => setRequireSl(e.target.checked)} />
            Require Mandatory SL
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runTask(false)}
            className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
          >
            {t.buttons.submitTask}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runTask(true)}
            className="border border-amber-400/50 bg-[#151922] px-3 py-1.5 text-xs font-semibold text-amber-300"
          >
            {t.buttons.submitDuplicate}
          </button>
        </div>
        {resultMsg && (
          <div className="mt-3 border border-[#292E38] bg-[#0C0E14] p-2.5 font-mono text-xs text-[#F4D675]">
            {resultMsg}
          </div>
        )}
      </div>

      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Monitored XAUUSD Orders ({orders.length})</h3>
        {orders.length === 0 ? (
          <div className="text-xs text-[#7D8596]">{t.noOrders}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums" dir="ltr">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-2 pr-3">Order ID</th>
                  <th className="py-2 pr-3">Mode</th>
                  <th className="py-2 pr-3">Side / Vol</th>
                  <th className="py-2 pr-3">Filled</th>
                  <th className="py-2 pr-3">Avg Price</th>
                  <th className="py-2 pr-3">State</th>
                  <th className="py-2 pr-3">Verify</th>
                </tr>
              </thead>
              <tbody>
                {orders.slice(0, 20).map((o: any) => (
                  <tr key={o.orderId} className="border-b border-[#292E38]/60 text-[#E5E7EB]">
                    <td className="py-2 pr-3">{o.orderId}</td>
                    <td className="py-2 pr-3">{o.operatingMode}</td>
                    <td className="py-2 pr-3">{o.side} {o.requestedVolume}</td>
                    <td className="py-2 pr-3">{o.filledVolume}</td>
                    <td className="py-2 pr-3">{o.weightedAvgFillPrice ?? '-'}</td>
                    <td className="py-2 pr-3">
                      <StatusLabel tone={o.state === 'VERIFIED' ? 'ok' : o.state === 'UNKNOWN' || o.state === 'REJECTED' ? 'bad' : 'warn'} text={o.state} />
                    </td>
                    <td className="py-2 pr-3">{o.verificationState}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const BrokerConnectivityPage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onProbeBridge: () => Promise<void>;
  busy: boolean;
}> = ({ overview, lang, onProbeBridge, busy }) => {
  const t = EMP013_I18N[lang];
  const healthRecords = overview?.healthRecords || [];
  const eng14 = overview?.sweep?.engines?.ENG_014;

  return (
    <div className="space-y-4">
      <StateBanner
        type={overview?.mt5BridgeVerifiedHealthy ? 'success' : 'warn'}
        title={overview?.mt5BridgeVerifiedHealthy ? 'MT5 DEMO BRIDGE VERIFIED' : 'MT5 DEMO BRIDGE DISCONNECTED / NOT CONFIGURED'}
        detail={t.disconnectedBridge}
      />
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#292E38] bg-[#11141B] p-4">
        <div className="text-xs text-[#E5E7EB]">
          ENG-014 Availability:{' '}
          <span className="font-mono font-bold text-[#F4D675]">{eng14?.metrics?.availabilityPct ?? 'N/A'}%</span> · Reconnects:{' '}
          <span className="font-mono font-bold">{eng14?.metrics?.reconnectEvents ?? 0}</span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onProbeBridge()}
          className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
        >
          {t.buttons.probeBridge}
        </button>
      </div>
      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Connectivity & Heartbeat Telemetry</h3>
        <div className="space-y-1.5 font-mono text-[11px]">
          {healthRecords.slice(0, 15).map((h: any) => (
            <div key={h.healthId} className="flex flex-wrap items-center justify-between gap-2 border border-[#292E38] bg-[#151922] p-2">
              <span>{h.operatingMode} · {h.brokerStatus}</span>
              <span className="text-[#9298A5]">{h.detail}</span>
              <span className="text-[#F4D675]">{h.latencyMs != null ? `${h.latencyMs}ms` : 'N/A'}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const DuplicateDetectionPage: React.FC<{ overview: any; lang: Emp013Lang }> = ({ overview, lang }) => {
  const m = overview?.sweep?.engines?.ENG_003?.metrics;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Total Orders Checked" value={String(m?.totalOrders ?? 0)} />
        <KpiCard label="Blocked Duplicates" value={String(m?.blockedDuplicates ?? 0)} tone="ok" />
        <KpiCard label="Task Collisions" value={String(m?.duplicateTaskIds ?? 0)} tone={m?.duplicateTaskIds ? 'bad' : 'ok'} />
        <KpiCard label="Duplicate Fill Events" value={String(m?.duplicateExecutionIds ?? 0)} tone={m?.duplicateExecutionIds ? 'bad' : 'ok'} />
      </div>
      <StateBanner
        type="info"
        title={lang === 'ar' ? 'حماية التزامن على مستوى قاعدة البيانات' : 'SQLite Transaction & UNIQUE Lock Protection'}
        detail="emp013_orders enforces UNIQUE constraints on task_id, idempotency_key, and broker_order_id; emp013_execution_fills locks execution_id."
      />
    </div>
  );
};

export const SlippageSpreadPage: React.FC<{ overview: any; lang: Emp013Lang }> = ({ overview }) => {
  const slip = overview?.sweep?.engines?.ENG_005?.metrics;
  const spread = overview?.sweep?.engines?.ENG_006?.metrics;
  const perOrder = slip?.perOrder || [];
  const chartItems = perOrder.map((p: any) => ({ label: p.orderId, value: p.slippagePoints ?? 0 }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Avg Slippage (pts)" value={slip?.avgSlippagePoints != null ? `${slip.avgSlippagePoints}` : 'N/A'} />
        <KpiCard label="Max Adverse Slippage (pts)" value={slip?.maxAdverseSlippagePoints != null ? `${slip.maxAdverseSlippagePoints}` : 'N/A'} />
        <KpiCard label="Adverse Anomalies" value={String(slip?.anomalyCount ?? 0)} tone={slip?.anomalyCount ? 'bad' : 'ok'} />
        <KpiCard label="Avg Spread (pts)" value={spread?.avgSpreadPoints != null ? `${spread.avgSpreadPoints}` : 'N/A'} />
      </div>
      <SlippageBarSvg items={chartItems} emptyText="No filled orders with slippage measurements yet." />
    </div>
  );
};
