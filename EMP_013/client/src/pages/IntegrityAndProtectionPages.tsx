/**
 * EMP-013 Pages 7–13:
 * 7. Partial Fills
 * 8. SL/TP Verification
 * 9. Positions Reconciliation
 * 10. Account Consistency
 * 11. Incident Center
 * 12. Emergency HALT Center
 * 13. Execution Cost Analysis
 */
import React, { useState } from 'react';
import { HALT_REASONS, type HaltReason } from '../../../config/constants';
import type { Emp013Lang } from '../i18n/translations';
import { EMP013_I18N } from '../i18n/translations';
import { KpiCard, StateBanner, StatusLabel } from '../components/StatusAndCharts';

export const PartialFillsPage: React.FC<{
  overview: any;
  onIngestFill: (orderId: string, payload: Record<string, unknown>) => Promise<any>;
}> = ({ overview, onIngestFill }) => {
  const orders = overview?.orders || [];
  const fills = overview?.fills || [];
  const eng10 = overview?.sweep?.engines?.ENG_010?.metrics;
  const [orderId, setOrderId] = useState(orders[0]?.orderId || '');
  const [executionId, setExecutionId] = useState(() => `EX_${Date.now()}`);
  const [fillVolume, setFillVolume] = useState('0.05');
  const [fillPrice, setFillPrice] = useState('2650.45');
  const [msg, setMsg] = useState<string | null>(null);

  const submitFill = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = orderId || orders[0]?.orderId;
    if (!targetId) return;
    setMsg(null);
    try {
      const res = await onIngestFill(targetId, {
        executionId,
        fillVolume: Number(fillVolume),
        fillPrice: Number(fillPrice),
        fillTimestampUtc: new Date().toISOString(),
        brokerReference: `BRK_REF_${executionId}`,
        commission: 0.25,
        swap: 0,
        evidenceReference: `FILL_LEDGER_${executionId}`,
      });
      setMsg(
        res.duplicateFillIgnored
          ? `Idempotent lock: duplicate executionId '${executionId}' ignored cleanly.`
          : `Fill accepted. Order filled=${res.order.filledVolume} remaining=${res.order.remainingVolume} weightedAvg=${res.order.weightedAvgFillPrice}`
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Fill ingestion failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Total Fills" value={String(fills.length)} />
        <KpiCard label="Partial Orders" value={String(eng10?.partiallyFilledCount ?? 0)} />
        <KpiCard label="Out-of-Order Handled" value={String(eng10?.outOfOrderOrdersCount ?? 0)} />
        <KpiCard label="Cancelled w/ Prior Fill" value={String(eng10?.cancelledWithPriorFillCount ?? 0)} />
      </div>

      {orders.length > 0 && (
        <form onSubmit={submitFill} className="grid gap-3 border border-[#292E38] bg-[#11141B] p-4 sm:grid-cols-5">
          <select value={orderId || orders[0]?.orderId} onChange={(e) => setOrderId(e.target.value)} className="border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs">
            {orders.map((o: any) => (
              <option key={o.orderId} value={o.orderId}>
                {o.orderId} ({o.filledVolume}/{o.requestedVolume})
              </option>
            ))}
          </select>
          <input value={executionId} onChange={(e) => setExecutionId(e.target.value)} placeholder="executionId" className="border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs" />
          <input value={fillVolume} onChange={(e) => setFillVolume(e.target.value)} placeholder="fillVolume" className="border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs" />
          <input value={fillPrice} onChange={(e) => setFillPrice(e.target.value)} placeholder="fillPrice" className="border border-[#292E38] bg-[#0C0E14] px-2 py-1.5 font-mono text-xs" />
          <button type="submit" className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
            Ingest Fill Idempotently
          </button>
          {msg && <div className="sm:col-span-5 font-mono text-xs text-[#F4D675]">{msg}</div>}
        </form>
      )}

      <div className="border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Fill Ledger ({fills.length})</h3>
        <div className="max-h-64 space-y-1.5 overflow-y-auto">
          {fills.slice(0, 30).map((f: any) => (
            <div key={f.executionId} className="flex flex-wrap justify-between border border-[#292E38] bg-[#151922] p-2">
              <span>{f.executionId} → {f.orderId}</span>
              <span className="text-[#F4D675]">{f.fillVolume} @ {f.fillPrice}</span>
              <span className="text-[#9298A5]">{f.fillTimestampUtc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const SlTpVerificationPage: React.FC<{ overview: any; lang: Emp013Lang }> = ({ overview, lang }) => {
  const sl = overview?.sweep?.engines?.ENG_008?.metrics;
  const tp = overview?.sweep?.engines?.ENG_009?.metrics;
  const orders = overview?.orders || [];

  return (
    <div className="space-y-4">
      <StateBanner
        type="warn"
        title={lang === 'ar' ? 'سياسة وقف الخسارة الصارمة' : 'Strict Zero Auto-Insertion SL Policy'}
        detail={
          lang === 'ar'
            ? 'لا يقوم EMP-013 أبداً بإضافة وقف خسارة تلقائياً أو تداول حقيقي؛ أي غياب لوقف الخسارة الإلزامي يُنشئ حادث CRITICAL ويطلق HALT_REQUESTED.'
            : 'EMP-013 audits Requested SL/TP vs Actual SL/TP and NEVER auto-inserts Stop Loss. Missing required SL triggers CRITICAL incident + HALT_REQUESTED.'
        }
      />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Missing Required SL" value={String(sl?.missingRequiredSlCount ?? 0)} tone={sl?.missingRequiredSlCount ? 'bad' : 'ok'} />
        <KpiCard label="SL Drift Orders" value={String(sl?.slDeviationCount ?? 0)} />
        <KpiCard label="Missing / Invalid TP" value={String((tp?.missingTpCount ?? 0) + (tp?.invalidTpCount ?? 0))} />
        <KpiCard label="SL Protection Status" value={overview?.sweep?.engines?.ENG_008?.status || 'NOT_RUN'} />
      </div>
      <div className="overflow-x-auto border border-[#292E38] bg-[#11141B] p-4">
        <table className="w-full text-left font-mono text-[11px] tabular-nums" dir="ltr">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-2">Order</th>
              <th className="py-2">Side</th>
              <th className="py-2">Req SL</th>
              <th className="py-2">Actual SL</th>
              <th className="py-2">Req TP</th>
              <th className="py-2">Actual TP</th>
            </tr>
          </thead>
          <tbody>
            {orders.slice(0, 20).map((o: any) => (
              <tr key={o.orderId} className="border-b border-[#292E38]/50">
                <td className="py-1.5">{o.orderId}</td>
                <td className="py-1.5">{o.side}</td>
                <td className="py-1.5">{o.requestedSl ?? 'NULL'}</td>
                <td className={`py-1.5 ${o.actualSl == null ? 'text-[#F28B93]' : 'text-emerald-300'}`}>{o.actualSl ?? 'MISSING'}</td>
                <td className="py-1.5">{o.requestedTp ?? 'NULL'}</td>
                <td className="py-1.5">{o.actualTp ?? 'NULL'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const PositionsReconciliationPage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onRunReconcile: () => Promise<void>;
  busy: boolean;
}> = ({ overview, lang, onRunReconcile, busy }) => {
  const t = EMP013_I18N[lang];
  const recs = overview?.reconciliations || [];
  const eng12 = overview?.sweep?.engines?.ENG_012?.metrics;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#292E38] bg-[#11141B] p-4">
        <div className="text-xs text-[#E5E7EB]">
          5-Way Matched Rate:{' '}
          <span className="font-mono font-bold text-[#F4D675]">{eng12?.reconciliationRatePct ?? 'N/A'}%</span> · Mismatched:{' '}
          <span className="font-mono font-bold text-[#F28B93]">{eng12?.mismatchedCount ?? 0}</span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onRunReconcile()}
          className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
        >
          {t.buttons.runReconcile}
        </button>
      </div>
      <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        {recs.length === 0 ? (
          <div className="text-[#7D8596]">No reconciliation records yet.</div>
        ) : (
          recs.slice(0, 20).map((r: any) => (
            <div key={r.reconciliationId} className="border border-[#292E38] bg-[#151922] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{r.reconciliationId} · Order: {r.orderId}</span>
                <StatusLabel tone={r.outcome === 'MATCHED' ? 'ok' : r.outcome === 'MISMATCHED' ? 'bad' : 'warn'} text={r.outcome} />
              </div>
              {r.discrepancies?.length > 0 && (
                <div className="mt-1 text-[#F28B93]">Discrepancies: {r.discrepancies.join(' | ')}</div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const AccountConsistencyPage: React.FC<{ overview: any }> = ({ overview }) => {
  const accounts = overview?.accounts || [];
  const eng13 = overview?.sweep?.engines?.ENG_013?.metrics;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Snapshots Audited" value={String(eng13?.snapshotsCount ?? 0)} />
        <KpiCard label="Inconsistent Snapshots" value={String(eng13?.inconsistentCount ?? 0)} tone={eng13?.inconsistentCount ? 'bad' : 'ok'} />
        <KpiCard label="Latest Equity" value={accounts[0] ? `${accounts[0].equity} ${accounts[0].accountCurrency}` : 'N/A'} />
        <KpiCard label="Latest Free Margin" value={accounts[0] ? `${accounts[0].freeMargin} ${accounts[0].accountCurrency}` : 'N/A'} />
      </div>
      <div className="border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        {accounts.slice(0, 12).map((a: any) => (
          <div key={a.snapshotId} className="flex flex-wrap justify-between border-b border-[#292E38]/60 py-2">
            <span>{a.snapshotId} ({a.accountCurrency})</span>
            <span>Bal: {a.balance} | Eq: {a.equity} | PnL: {a.floatingPnl}</span>
            <StatusLabel tone={a.consistent ? 'ok' : 'bad'} text={a.consistent ? 'CONSISTENT' : 'MISMATCH'} />
          </div>
        ))}
      </div>
    </div>
  );
};

export const IncidentCenterPage: React.FC<{
  overview: any;
  onResolveIncident: (incidentId: string) => Promise<void>;
}> = ({ overview, onResolveIncident }) => {
  const incidents = overview?.incidents || [];
  return (
    <div className="space-y-3 border border-[#292E38] bg-[#11141B] p-4">
      <h3 className="text-xs font-bold text-[#F4D675]">Execution Incidents & MGR-003 Escalations ({incidents.length})</h3>
      {incidents.length === 0 ? (
        <div className="text-xs text-[#7D8596]">No execution incidents logged.</div>
      ) : (
        incidents.map((inc: any) => (
          <div key={inc.incidentId} className="border border-[#292E38] bg-[#151922] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono font-bold text-[#F5F5F5]">
                {inc.incidentId} · {inc.category} ({inc.engineCode})
              </div>
              <div className="flex items-center gap-2">
                <StatusLabel tone={inc.severity === 'CRITICAL' ? 'bad' : 'warn'} text={inc.severity} />
                <StatusLabel tone={inc.status === 'RESOLVED' ? 'ok' : 'info'} text={inc.status} />
                {inc.status !== 'RESOLVED' && (
                  <button
                    type="button"
                    onClick={() => void onResolveIncident(inc.incidentId)}
                    className="border border-emerald-500/50 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300"
                  >
                    Resolve
                  </button>
                )}
              </div>
            </div>
            <div className="mt-1 text-[#E5E7EB]">{inc.title}</div>
            <div className="mt-0.5 text-[11px] text-[#9298A5]">{inc.description}</div>
          </div>
        ))
      )}
    </div>
  );
};

export const EmergencyHaltCenterPage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onHaltAction: (action: 'request' | 'apply' | 'review' | 'resume', payload: Record<string, unknown>) => Promise<void>;
}> = ({ overview, lang, onHaltAction }) => {
  const [reason, setReason] = useState<HaltReason>('BROKER_STATE_MISMATCH');
  const [note, setNote] = useState('Emergency integrity review action');
  const [extConfirmed, setExtConfirmed] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const halts = overview?.haltEvents || [];
  const latest = overview?.latestHalt;

  const exec = async (action: 'request' | 'apply' | 'review' | 'resume') => {
    setMsg(null);
    try {
      await onHaltAction(action, { reason, note, externalGatewayConfirmed: extConfirmed });
      setMsg(`HALT step '${action.toUpperCase()}' executed.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : `HALT '${action}' blocked`);
    }
  };

  return (
    <div className="space-y-4">
      <StateBanner
        type={overview?.isHalted ? 'error' : 'info'}
        title={`Current HALT State: ${latest?.state || 'NORMAL'}`}
        detail={
          lang === 'ar'
            ? 'لا يجوز للموظف الذي طلب HALT أن يستأنف التنفيذ بنفسه (فصل الصلاحيات إجباري بين EMP-013 و MGR-004 / CEO-001). عند فشل تأكيد البوابة الخارجية يُسجل HALT_FAILED.'
            : 'Separation of duties strictly enforced: the requester/monitor cannot self-resume. Unconfirmed external gateway requests report HALT_FAILED honestly.'
        }
      />
      <div className="space-y-3 border border-[#292E38] bg-[#11141B] p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <select value={reason} onChange={(e) => setReason(e.target.value as HaltReason)} className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs">
            {HALT_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <input value={note} onChange={(e) => setNote(e.target.value)} className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
          <label className="flex items-center gap-2 text-xs text-[#E5E7EB]">
            <input type="checkbox" checked={extConfirmed} onChange={(e) => setExtConfirmed(e.target.checked)} />
            External Gateway Confirms Halt
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void exec('request')} className="border border-[#E34D59] bg-[#E34D59]/20 px-3 py-1.5 text-xs font-bold text-[#F7A8AE]">
            1. REQUEST HALT
          </button>
          <button type="button" onClick={() => void exec('apply')} className="border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-300">
            2. APPLY HALT
          </button>
          <button type="button" onClick={() => void exec('review')} className="border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-bold text-[#F4D675]">
            3. INDEPENDENT REVIEW
          </button>
          <button type="button" onClick={() => void exec('resume')} className="border border-emerald-500/60 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-300">
            4. RESUME EXECUTION
          </button>
        </div>
        {msg && <div className="border border-[#292E38] bg-[#0C0E14] p-2 font-mono text-xs text-[#F4D675]">{msg}</div>}
      </div>
      <div className="border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        {halts.slice(0, 12).map((h: any) => (
          <div key={h.haltId} className="flex flex-wrap justify-between border-b border-[#292E38]/60 py-2">
            <span>{h.haltId} · {h.reason}</span>
            <StatusLabel tone={h.state === 'RESUMED' ? 'ok' : h.state.includes('FAILED') || h.state.includes('ACTIVE') ? 'bad' : 'warn'} text={h.state} />
            <span className="text-[#9298A5]">Req: {h.requestedBy} | Rev: {h.reviewedBy ?? '-'}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const ExecutionCostAnalysisPage: React.FC<{ overview: any }> = ({ overview }) => {
  const costs = overview?.costs || [];
  const eng16 = overview?.sweep?.engines?.ENG_016?.metrics;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard label="Orders Costed" value={String(eng16?.ordersCosted ?? 0)} />
        <KpiCard label="Total Cost (USC/USD)" value={String(eng16?.totalCostAllOrders ?? 0)} />
        <KpiCard label="Avg Cost / Order" value={eng16?.avgCostPerOrder != null ? String(eng16.avgCostPerOrder) : 'N/A'} />
        <KpiCard label="Commission Sum" value={String(costs.reduce((s: number, c: any) => s + Number(c.commissionCost || 0), 0).toFixed(4))} />
      </div>
      <div className="overflow-x-auto border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px] tabular-nums" dir="ltr">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-[#292E38] text-[#9298A5]">
              <th className="py-2">Order</th>
              <th className="py-2">Currency</th>
              <th className="py-2">Spread Cost</th>
              <th className="py-2">Slippage Cost</th>
              <th className="py-2">Commission</th>
              <th className="py-2">Total Cost</th>
            </tr>
          </thead>
          <tbody>
            {costs.slice(0, 20).map((c: any) => (
              <tr key={c.costId} className="border-b border-[#292E38]/50">
                <td className="py-1.5">{c.orderId}</td>
                <td className="py-1.5">{c.currency}</td>
                <td className="py-1.5">{c.spreadCost}</td>
                <td className="py-1.5">{c.slippageCost}</td>
                <td className="py-1.5">{c.commissionCost}</td>
                <td className="py-1.5 text-[#F4D675]">{c.totalCost}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
