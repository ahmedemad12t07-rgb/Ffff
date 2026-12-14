import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Radar } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

interface StrategyRecord {
  id: string;
  name: string;
  code: string;
  status: string;
  market_regime: string;
  timeframe: string;
  backtest_status: string;
  oos_status: string;
  demo_status: string;
  hypothesis: string;
  entry_rules: string;
  exit_rules: string;
  stop_loss_rule: string;
  take_profit_rule: string;
  trade_management: string;
  no_trade_conditions: string;
  risk_notes: string;
  current_version: string;
}

interface OpportunityRecord {
  id: string;
  strategy_id: string;
  symbol: string;
  timeframe: string;
  direction: string;
  strategy_conditions: string;
  data_quality: string;
  timeframe_alignment: string;
  execution_cost_estimate: number;
  risk_assessment: string;
  status: string;
  is_demo: number;
  created_at: string;
}

const OPP_STATES = [
  'DETECTED',
  'ANALYZING',
  'PENDING_CONFIRMATION',
  'RISK_REVIEW',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'NO_TRADE',
] as const;

export const StrategiesPage: React.FC = () => {
  const [strategies, setStrategies] = useState<StrategyRecord[]>([]);
  const [versions, setVersions] = useState<Array<{ id: string; strategy_id: string; version: string; changelog: string; created_at: string }>>([]);
  const [opportunities, setOpportunities] = useState<OpportunityRecord[]>([]);
  const [selected, setSelected] = useState<StrategyRecord | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const [newForm, setNewForm] = useState({ name: '', code: '', timeframe: 'M15', market_regime: 'TRENDING', hypothesis: '' });
  const [scanTimeframe, setScanTimeframe] = useState('M15');
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const res = await apiRequest<{
      strategies: StrategyRecord[];
      versions: typeof versions;
      opportunities: OpportunityRecord[];
    }>('/api/strategies');
    setStrategies(res.strategies);
    setVersions(res.versions);
    setOpportunities(res.opportunities);
    if (!selected && res.strategies.length > 0) setSelected(res.strategies[0]);
  }, [selected]);

  useEffect(() => {
    loadAll().catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل الاستراتيجيات'));
  }, [loadAll]);

  useAutonomousSync(loadAll);

  const handleCreateStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      const created = await apiRequest<StrategyRecord>('/api/strategies', {
        method: 'POST',
        body: JSON.stringify(newForm),
      });
      setShowCreate(false);
      setNewForm({ name: '', code: '', timeframe: 'M15', market_regime: 'TRENDING', hypothesis: '' });
      setSelected(created);
      setMsg('تم حفظ الفرضية والإصدار التأسيسي 1.0.0.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الاستراتيجية');
    }
  };

  const handleScanOpportunity = async () => {
    if (!selected) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/opportunities/scan', {
        method: 'POST',
        body: JSON.stringify({ strategyId: selected.id, timeframe: scanTimeframe }),
      });
      setMsg('تم رصد وتوثيق حالة الفرصة دون أي تحويل تلقائي لأمر تداول.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل ماسح الفرص');
    }
  };

  const handleOppTransition = async (id: string, status: string) => {
    setError(null);
    try {
      await apiRequest(`/api/opportunities/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حالة الفرصة');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">غرفة الاستراتيجيات واكتشاف الفرص</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            توثيق الفرضيات وشروط عدم التداول، ومراقبة الفرص يدوياً عبر مسار الحوكمة دون أي تنفيذ تلقائي.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          <Plus className="h-4 w-4" />
          <span>إضافة استراتيجية</span>
        </button>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">{msg}</div>}

      {showCreate && (
        <form onSubmit={handleCreateStrategy} className="luxury-surface grid grid-cols-1 gap-4 rounded-2xl p-5 md:grid-cols-2">
          <input
            type="text"
            required
            placeholder="اسم الاستراتيجية"
            value={newForm.name}
            onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-sm text-[#F5F5F5]"
          />
          <input
            type="text"
            required
            dir="ltr"
            placeholder="Strategy Code (e.g. XAU-LIQ-V2)"
            value={newForm.code}
            onChange={(e) => setNewForm({ ...newForm, code: e.target.value })}
            className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-sm text-[#F5F5F5]"
          />
          <select
            value={newForm.timeframe}
            onChange={(e) => setNewForm({ ...newForm, timeframe: e.target.value })}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-sm text-[#F5F5F5]"
          >
            {['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map((tf) => (
              <option key={tf} value={tf}>{tf}</option>
            ))}
          </select>
          <select
            value={newForm.market_regime}
            onChange={(e) => setNewForm({ ...newForm, market_regime: e.target.value })}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-sm text-[#F5F5F5]"
          >
            <option value="TRENDING">TRENDING</option>
            <option value="RANGING">RANGING</option>
            <option value="HIGH_VOLATILITY">HIGH_VOLATILITY</option>
          </select>
          <textarea
            rows={3}
            required
            placeholder="الفرضية المؤسسية للاستراتيجية..."
            value={newForm.hypothesis}
            onChange={(e) => setNewForm({ ...newForm, hypothesis: e.target.value })}
            className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-sm text-[#F5F5F5] md:col-span-2"
          />
          <div className="flex justify-end gap-2 md:col-span-2">
            <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-[#292E38] px-4 py-2 text-xs text-[#9298A5]">
              إلغاء
            </button>
            <button type="submit" className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
              حفظ الاستراتيجية
            </button>
          </div>
        </form>
      )}

      {/* Strategy List + 10-Point Detail */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-4">
          {strategies.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelected(s)}
              className={`w-full rounded-xl border p-4 text-right transition-colors ${
                selected?.id === s.id ? 'border-[#D4AF37] bg-[#151922]' : 'border-[#292E38] bg-[#11141B]'
              }`}
            >
              <div className="font-en flex items-center justify-between text-xs font-bold text-[#F4D675]">
                <span>{s.id} · v{s.current_version}</span>
                <span>{s.status}</span>
              </div>
              <div className="mt-1.5 text-sm font-bold text-[#F5F5F5]">{s.name}</div>
              <div className="font-en mt-2 text-[11px] text-[#9298A5]">
                {s.timeframe} · {s.market_regime} · Backtest: {s.backtest_status} · OOS: {s.oos_status}
              </div>
            </button>
          ))}
        </div>

        {selected && (
          <div className="luxury-surface space-y-4 rounded-2xl p-6 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
              <div>
                <div className="font-en text-xs font-bold text-[#D4AF37]">{selected.code} · {selected.id}</div>
                <h2 className="text-lg font-bold text-[#F5F5F5]">{selected.name}</h2>
              </div>
              <span className="font-en text-xs text-[#9298A5]">
                Backtest: {selected.backtest_status} · OOS: {selected.oos_status} · Demo: {selected.demo_status}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              {[
                ['1. الفرضية', selected.hypothesis],
                ['2. شروط الدخول', selected.entry_rules],
                ['3. شروط الخروج', selected.exit_rules],
                ['4. وقف الخسارة', selected.stop_loss_rule],
                ['5. جني الأرباح', selected.take_profit_rule],
                ['6. إدارة الصفقة', selected.trade_management],
                ['7. شروط عدم التداول', selected.no_trade_conditions],
                ['8. المخاطر', selected.risk_notes],
              ].map(([title, body]) => (
                <div key={title} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                  <div className="font-bold text-[#F4D675]">{title}</div>
                  <div className="mt-1 leading-relaxed text-[#F5F5F5]">{body}</div>
                </div>
              ))}
            </div>

            <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
              <div className="font-bold text-[#F4D675]">9. حالة الاختبار و 10. الإصدارات</div>
              <div className="mt-2 space-y-1 text-[#9298A5]">
                {versions
                  .filter((v) => v.strategy_id === selected.id)
                  .map((v) => (
                    <div key={v.id} className="font-en">
                      v{v.version} — {v.changelog} ({new Date(v.created_at).toLocaleDateString('en-GB')})
                    </div>
                  ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Opportunity Scanner */}
      <section className="luxury-surface rounded-2xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-[#F5F5F5]">ماسح الفرص المحتملة · Opportunity Scanner</h2>
            <p className="mt-1 text-xs text-[#9298A5]">
              يفحص بيانات الإطار المختار ولا يحوّل أي فرصة إلى أمر تداول تلقائياً.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={scanTimeframe}
              onChange={(e) => setScanTimeframe(e.target.value)}
              className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
            >
              {['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map((tf) => (
                <option key={tf} value={tf}>{tf}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleScanOpportunity}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
            >
              <Radar className="h-4 w-4" />
              <span>فحص الفرص</span>
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {opportunities.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#9298A5]">لم يتم رصد أي فرص بعد. تأكد من توفر بيانات السوق ثم شغّل الفحص.</p>
          ) : (
            opportunities.map((o) => (
              <div key={o.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-en font-bold text-[#F4D675]">
                    {o.id} · {o.direction} · {o.timeframe} · {o.status} {o.is_demo ? '· DEMO' : ''}
                  </div>
                  <select
                    value={o.status}
                    onChange={(e) => handleOppTransition(o.id, e.target.value)}
                    className="font-en rounded border border-[#292E38] bg-[#151922] px-2 py-1 text-[11px] text-[#F5F5F5]"
                  >
                    {OPP_STATES.map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>
                <div className="mt-2 grid grid-cols-1 gap-2 text-[#9298A5] sm:grid-cols-3">
                  <div>الشروط: <span className="text-[#F5F5F5]">{o.strategy_conditions}</span></div>
                  <div>توافق الأطر: <span className="text-[#F5F5F5]">{o.timeframe_alignment}</span></div>
                  <div>التكلفة والمخاطر: <span className="text-[#F5F5F5]">${o.execution_cost_estimate} · {o.risk_assessment}</span></div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
