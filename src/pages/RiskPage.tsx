import React, { useCallback, useEffect, useState } from 'react';
import { Calculator, ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import { Mt5BridgePanel } from '../components/Mt5BridgePanel';

interface RiskPayload {
  profile: {
    max_daily_drawdown_pct: number;
    max_total_drawdown_pct: number;
    max_risk_per_trade_pct: number;
    max_open_lots: number;
    min_margin_level_pct: number;
    broker_contract_size: number | null;
    broker_tick_size: number | null;
    broker_tick_value: number | null;
    broker_leverage: number | null;
    broker_min_lot: number | null;
    broker_lot_step: number | null;
    broker_max_lot: number | null;
    halted: number;
    halt_reason: string | null;
  };
  account: {
    label: string;
    account_type: string;
    currency: string;
    balance: number | null;
    equity: number | null;
    available_margin: number | null;
    used_margin: number | null;
    margin_level: number | null;
    daily_pnl: number | null;
    current_drawdown: number | null;
    connection_status: string;
    is_demo: number;
  };
  events: Array<{
    id: string;
    event_type: string;
    severity: string;
    message: string;
    action_taken: string;
    actor_id: string;
    created_at: string;
  }>;
}

export const RiskPage: React.FC = () => {
  const [data, setData] = useState<RiskPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Calculator inputs
  const [calcInput, setCalcInput] = useState({
    accountCurrency: 'USD',
    equity: '100000',
    riskPercentage: '0.5',
    entryPrice: '2650',
    stopLoss: '2640',
    commissionPerLot: '7',
    spreadPips: '2',
    slippagePips: '0.5',
  });
  const [calcResult, setCalcResult] = useState<{
    riskAmount?: number;
    estimatedLoss?: number;
    suggestedPositionSize?: number;
    marginEstimate?: number;
    riskStatus?: string;
    error?: string;
    missingSpecs?: string[];
  } | null>(null);

  // Broker specs & Risk Limits form
  const [specsForm, setSpecsForm] = useState({
    max_daily_drawdown_pct: '2',
    max_total_drawdown_pct: '6',
    max_risk_per_trade_pct: '0.5',
    max_open_lots: '2',
    broker_contract_size: '',
    broker_tick_size: '',
    broker_tick_value: '',
    broker_leverage: '',
    broker_min_lot: '',
    broker_lot_step: '',
    broker_max_lot: '',
  });

  const [acctForm, setAcctForm] = useState({ balance: '100000', equity: '100000', isDemo: true });
  const [killReason, setKillReason] = useState('حماية طارئة لرأس المال');

  const loadRisk = useCallback(async () => {
    try {
      const res = await apiRequest<RiskPayload>('/api/risk');
      setData(res);
      setSpecsForm({
        max_daily_drawdown_pct: String(res.profile.max_daily_drawdown_pct),
        max_total_drawdown_pct: String(res.profile.max_total_drawdown_pct),
        max_risk_per_trade_pct: String(res.profile.max_risk_per_trade_pct),
        max_open_lots: String(res.profile.max_open_lots),
        broker_contract_size: res.profile.broker_contract_size ? String(res.profile.broker_contract_size) : '',
        broker_tick_size: res.profile.broker_tick_size ? String(res.profile.broker_tick_size) : '',
        broker_tick_value: res.profile.broker_tick_value ? String(res.profile.broker_tick_value) : '',
        broker_leverage: res.profile.broker_leverage ? String(res.profile.broker_leverage) : '',
        broker_min_lot: res.profile.broker_min_lot ? String(res.profile.broker_min_lot) : '',
        broker_lot_step: res.profile.broker_lot_step ? String(res.profile.broker_lot_step) : '',
        broker_max_lot: res.profile.broker_max_lot ? String(res.profile.broker_max_lot) : '',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل غرفة المخاطر');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRisk();
  }, [loadRisk]);

  useAutonomousSync(loadRisk);

  const handleCalculate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCalcResult(null);
    try {
      const res = await apiRequest<NonNullable<typeof calcResult>>('/api/risk/calculate', {
        method: 'POST',
        body: JSON.stringify(calcInput),
      });
      setCalcResult(res);
    } catch (err) {
      setCalcResult({ error: err instanceof Error ? err.message : 'مواصفات الوسيط ناقصة' });
    }
  };

  const handleSaveSpecs = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/risk/profile', {
        method: 'PUT',
        body: JSON.stringify(specsForm),
      });
      setMsg('تم حفظ حدود الحماية ومواصفات الوسيط بنجاح.');
      await loadRisk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تحديث حدود المخاطر');
    }
  };

  const handleFillStandardGoldSpecs = () => {
    setSpecsForm((prev) => ({
      ...prev,
      broker_contract_size: '100',
      broker_tick_size: '0.01',
      broker_tick_value: '1',
      broker_leverage: '100',
      broker_min_lot: '0.01',
      broker_lot_step: '0.01',
      broker_max_lot: '20',
    }));
  };

  const handleConfigureCentDemo = async () => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/v3/cent-account/preset', {
        method: 'POST',
        body: JSON.stringify({ balanceUsc: 10000 }),
      });
      setCalcInput((prev) => ({ ...prev, accountCurrency: 'USC', equity: '10000', commissionPerLot: '0' }));
      setMsg('تم تفعيل إعدادات حساب السنت التجريبي (Cent Account USC · DEMO) ومواصفات العقد الخاصة به.');
      await loadRisk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر ضبط حساب السنت');
    }
  };

  const handleLinkAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/risk/account', {
        method: 'PUT',
        body: JSON.stringify({
          balance: Number(acctForm.balance),
          equity: Number(acctForm.equity),
          isDemo: acctForm.isDemo,
        }),
      });
      setMsg('تم ربط بيانات رأس المال بنجاح.');
      await loadRisk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر ربط الحساب');
    }
  };

  const handleKillSwitch = async () => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/risk/kill-switch', {
        method: 'POST',
        body: JSON.stringify({ reason: killReason }),
      });
      setMsg('تم تفعيل إيقاف الطوارئ (Emergency Kill Switch) وتجميد الأوامر الجديدة.');
      await loadRisk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تفعيل إيقاف الطوارئ');
    }
  };

  const handleResetKillSwitch = async () => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/risk/reset-kill-switch', { method: 'POST' });
      setMsg('تم رفع الحظر بعد مراجعة مسؤول المخاطر.');
      await loadRisk();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل رفع الحظر');
    }
  };

  if (loading || !data) {
    return <div className="py-10 text-center text-sm text-[#9298A5]">جارٍ تحميل مركز حماية رأس المال MGR-003...</div>;
  }

  const acct = data.account;
  const prof = data.profile;
  const ddUsedPct = acct.current_drawdown ?? 0;
  const ddRatio = Math.min(100, Math.round((ddUsedPct / Math.max(prof.max_daily_drawdown_pct, 0.1)) * 100));

  return (
    <div className="space-y-6">
      {/* Independent Capital Protection Banner + Emergency Kill Switch */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="luxury-surface-gold rounded-2xl p-6 lg:col-span-8">
          <div className="flex items-center gap-2 text-xs font-bold text-[#D4AF37]">
            <ShieldCheck className="h-4 w-4" />
            <span className="font-en">MGR-003 · INDEPENDENT CAPITAL PROTECTION CENTER</span>
          </div>
          <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">غرفة إدارة المخاطر وحماية رأس المال</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            سلطة مستقلة لحساب حجم العقد، مراقبة التراجع اليومي والهامش، وإيقاف الطوارئ الفوري دون إغلاق أعمى للمراكز.
          </p>

          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['Balance', acct.balance !== null ? `${acct.balance.toLocaleString()} ${acct.currency}` : 'NOT LINKED'],
              ['Equity', acct.equity !== null ? `${acct.equity.toLocaleString()} ${acct.currency}` : 'NOT LINKED'],
              ['Available Margin', acct.available_margin !== null ? `${acct.available_margin.toLocaleString()} ${acct.currency}` : '—'],
              ['Account Type', `${acct.account_type} (${acct.is_demo ? 'DEMO' : 'UNLINKED'})`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                <div className="font-en text-[11px] text-[#9298A5]">{k}</div>
                <div className="font-mono-num mt-1 text-sm font-bold text-[#F4D675]" dir="ltr">{v}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Emergency Kill Switch Card */}
        <div
          className={`flex flex-col justify-between rounded-2xl border p-6 lg:col-span-4 ${
            prof.halted ? 'border-[#E34D59] bg-[#E34D59]/15' : 'border-[#E34D59]/45 bg-[#151922]'
          }`}
        >
          <div>
            <div className="font-en flex items-center gap-2 text-xs font-bold text-[#E34D59]">
              <ShieldAlert className="h-4 w-4" />
              <span>EMERGENCY KILL SWITCH</span>
            </div>
            <div className="mt-2 text-sm font-bold text-[#F5F5F5]">
              {prof.halted ? 'الحالة: النظام متوقف طوارئ' : 'زر إيقاف الطوارئ الفوري'}
            </div>
            <p className="mt-1 text-xs text-[#9298A5]">
              يوقف إنشاء أي أوامر جديدة، يوثق الحادثة، ويرسل تنبيهاً حرجاً مع فحص الأوامر القائمة.
            </p>
            <input
              type="text"
              value={killReason}
              onChange={(e) => setKillReason(e.target.value)}
              placeholder="سبب التفعيل الطارئ..."
              className="mt-3 w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
            />
          </div>

          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={handleKillSwitch}
              className="flex-1 rounded-xl bg-[#E34D59] px-4 py-3 text-xs font-bold text-white hover:bg-[#E34D59]/90"
            >
              تفعيل إيقاف الطوارئ
            </button>
            {prof.halted === 1 && (
              <button
                type="button"
                onClick={handleResetKillSwitch}
                className="rounded-xl border border-[#20B486] bg-[#20B486]/15 px-3 py-3 text-xs font-bold text-[#20B486]"
              >
                رفع الحظر
              </button>
            )}
          </div>
        </div>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">{msg}</div>}

      {/* Protection Limits + Position Size Calculator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Position Size Calculator */}
        <form onSubmit={handleCalculate} className="luxury-surface space-y-4 rounded-2xl p-6 lg:col-span-6">
          <div className="flex items-center gap-2 text-base font-bold text-[#F5F5F5]">
            <Calculator className="h-4 w-4 text-[#D4AF37]" />
            <span>حاسبة حجم العقد والمخاطر</span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            {[
              ['accountCurrency', 'العملة'],
              ['equity', 'رأس المال (Equity)'],
              ['riskPercentage', 'نسبة المخاطرة %'],
              ['entryPrice', 'سعر الدخول'],
              ['stopLoss', 'وقف الخسارة'],
              ['spreadPips', 'السبريد (نقاط)'],
              ['commissionPerLot', 'العمولة لكل لوت ($)'],
              ['slippagePips', 'الانزلاق المتوقع (نقاط)'],
            ].map(([field, label]) => (
              <div key={field}>
                <label className="mb-1 block text-[#9298A5]">{label}</label>
                <input
                  type="text"
                  dir="ltr"
                  value={calcInput[field as keyof typeof calcInput]}
                  onChange={(e) => setCalcInput({ ...calcInput, [field]: e.target.value })}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                />
              </div>
            ))}
          </div>

          <button
            type="submit"
            className="w-full rounded-lg bg-[#D4AF37] px-4 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
          >
            احتساب حجم العقد والهامش
          </button>

          {calcResult && (
            <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
              {calcResult.error ? (
                <div className="text-[#E34D59]">{calcResult.error}</div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>مبلغ المخاطرة: <span className="font-mono-num font-bold text-[#F4D675]">${calcResult.riskAmount}</span></div>
                  <div>الخسارة المقدرة بالتكاليف: <span className="font-mono-num font-bold text-[#E34D59]">${calcResult.estimatedLoss}</span></div>
                  <div>حجم العقد المقترح: <span className="font-mono-num font-bold text-[#20B486]">{calcResult.suggestedPositionSize} Lots</span></div>
                  <div>الهامش المقدر: <span className="font-mono-num font-bold text-[#F5F5F5]">${calcResult.marginEstimate}</span></div>
                  <div className="col-span-2">حالة المخاطرة: <span className="font-en font-bold text-[#F4D675]">{calcResult.riskStatus}</span></div>
                </div>
              )}
            </div>
          )}
        </form>

        {/* Broker Specs & Protection Gauges */}
        <div className="space-y-6 lg:col-span-6">
          <div className="luxury-surface rounded-2xl p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#F5F5F5]">حدود الحماية ومواصفات الوسيط</h2>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleConfigureCentDemo}
                  className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2.5 py-1 text-[11px] font-bold text-[#F4D675] hover:bg-[#D4AF37]/20"
                >
                  تفعيل Cent Account DEMO (USC)
                </button>
                <button
                  type="button"
                  onClick={handleFillStandardGoldSpecs}
                  title="يملأ الحقول مؤقتاً كنموذج مرجعي يدوي فقط ولا يحفظ تلقائياً — راجع مواصفات وسيطك الفعلية قبل الاعتماد."
                  className="text-xs text-[#D4AF37] underline-offset-4 hover:underline"
                >
                  تعبئة نموذج مرجعي يدوي (راجع وسيطك)
                </button>
              </div>
            </div>

            {([
              prof.broker_contract_size,
              prof.broker_tick_size,
              prof.broker_tick_value,
              prof.broker_leverage,
              prof.broker_min_lot,
              prof.broker_lot_step,
              prof.broker_max_lot,
            ].some((v) => v === null || v === undefined || Number(v) <= 0)) && (
              <div className="mt-3 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-3 py-2 text-[11px] text-[#F5A3A9]">
                بعض مواصفات الوسيط غير مدخلة. لا يخمّن النظام هذه القيم؛ أدخلها يدوياً من منصة وسيطك (MT5/Contract Specification) ثم اضغط «اعتماد الحدود والمواصفات».
              </div>
            )}

            <div className="mt-4">
              <div className="mb-1 flex justify-between text-xs text-[#9298A5]">
                <span>استهلاك حد التراجع اليومي ({prof.max_daily_drawdown_pct}%)</span>
                <span className="font-mono-num">{ddUsedPct}%</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#08090D]">
                <div
                  className={`h-full ${ddRatio > 80 ? 'bg-[#E34D59]' : 'bg-[#D4AF37]'}`}
                  style={{ width: `${ddRatio}%` }}
                />
              </div>
            </div>

            <form onSubmit={handleSaveSpecs} className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
              {[
                ['max_daily_drawdown_pct', 'حد التراجع اليومي %', 'مثال: 2'],
                ['max_total_drawdown_pct', 'حد التراجع الكلي %', 'مثال: 6'],
                ['max_risk_per_trade_pct', 'مخاطرة الصفقة %', 'مثال: 0.5'],
                ['broker_contract_size', 'Contract Size', 'أدخل من وسيطك'],
                ['broker_tick_size', 'Tick Size', 'أدخل من وسيطك'],
                ['broker_tick_value', 'Tick Value ($)', 'أدخل من وسيطك'],
                ['broker_leverage', 'Leverage', 'أدخل من وسيطك'],
                ['broker_min_lot', 'Min Lot', 'أدخل من وسيطك'],
                ['broker_lot_step', 'Lot Step', 'أدخل من وسيطك'],
                ['broker_max_lot', 'Max Lot', 'أدخل من وسيطك'],
              ].map(([k, lbl, ph]) => (
                <div key={k}>
                  <label className="mb-1 block text-[#9298A5]">{lbl}</label>
                  <input
                    type="number"
                    step="any"
                    dir="ltr"
                    placeholder={ph}
                    value={specsForm[k as keyof typeof specsForm]}
                    onChange={(e) => setSpecsForm({ ...specsForm, [k]: e.target.value })}
                    className="font-mono-num w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
                  />
                </div>
              ))}
              <div className="col-span-full flex justify-end pt-2">
                <button type="submit" className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                  اعتماد الحدود والمواصفات
                </button>
              </div>
            </form>
          </div>

          {/* Real MetaTrader 5 Bridge Sync */}
          <Mt5BridgePanel onSyncComplete={loadRisk} />

          <form onSubmit={handleLinkAccount} className="luxury-surface grid grid-cols-3 items-end gap-3 rounded-2xl p-5 text-xs">
            <div>
              <label className="mb-1 block text-[#9298A5]">الرصيد ($)</label>
              <input
                type="number"
                dir="ltr"
                value={acctForm.balance}
                onChange={(e) => setAcctForm({ ...acctForm, balance: e.target.value })}
                className="font-mono-num w-full rounded border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[#9298A5]">السيولة ($)</label>
              <input
                type="number"
                dir="ltr"
                value={acctForm.equity}
                onChange={(e) => setAcctForm({ ...acctForm, equity: e.target.value })}
                className="font-mono-num w-full rounded border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
              />
            </div>
            <button type="submit" className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/15 px-3 py-2 font-bold text-[#F4D675]">
              ربط حساب DEMO
            </button>
          </form>
        </div>
      </div>

      {/* Risk Event Log */}
      <section className="luxury-surface rounded-2xl p-6">
        <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">سجل أحداث ومخالفات المخاطر</h2>
        {data.events.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#9298A5]">لم تُسجل أحداث مخاطر أو مخالفات بعد.</p>
        ) : (
          <div className="space-y-2">
            {data.events.map((ev) => (
              <div key={ev.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className={`font-en font-bold ${ev.severity === 'CRITICAL' ? 'text-[#E34D59]' : 'text-[#F2A93B]'}`}>
                    {ev.event_type} · {ev.severity}
                  </span>
                  <span className="font-mono-num text-[#9298A5]">{new Date(ev.created_at).toLocaleString('en-GB')}</span>
                </div>
                <div className="mt-1 text-[#F5F5F5]">{ev.message} — {ev.action_taken}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
