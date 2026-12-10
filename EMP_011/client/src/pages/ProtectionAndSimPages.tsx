import React, { useState } from 'react';
import { ShieldAlert, Sparkles } from 'lucide-react';
import { apiRequest } from '../../../../src/lib/api';
import { EMP011_I18N, tr } from '../localization/i18n';
import type { Emp011PageProps } from '../types';

export const PortfolioAndCorrelationPageView: React.FC<Emp011PageProps & { mode: 'P14' | 'P15' }> = ({
  lang,
  data,
  mode,
}) => {
  const eng = data.engines.results.find((e) => e.engineId === (mode === 'P14' ? 'ENG-016' : 'ENG-017'));
  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {eng?.engineId} · {eng?.engineName}
        </h3>
        <pre className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]" dir="ltr">
          {JSON.stringify(eng?.data || {}, null, 2)}
        </pre>
      </div>

      {mode === 'P14' && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
          <h4 className="mb-3 font-bold text-[#9298A5]">
            {tr(lang, 'المراكز المفتوحة والأوامر المعلقة (للقراءة فقط)', 'Open Positions & Pending Orders (Read-Only)')}
          </h4>
          <div className="text-[#9298A5]">
            Open Positions: {data.openPositions.length} · Pending Orders: {data.pendingOrders.length}
          </div>
          {(data.openPositions.length > 0 || data.pendingOrders.length > 0) && (
            <pre className="mt-3 overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]" dir="ltr">
              {JSON.stringify({ openPositions: data.openPositions, pendingOrders: data.pendingOrders }, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

export const StressTestingPageView: React.FC<Emp011PageProps> = ({ lang, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [stress, setStress] = useState({
    spreadMultiplier: '3',
    slippageShockPoints: '50',
    gapShockPrice: '15',
    consecutiveLossesCount: '5',
    correlatedLossFactor: '1.5',
    currencyShockPct: '5',
    marginIncreaseMultiplier: '2',
    equityShockPct: '10',
    liquidityHaircutPct: '20',
  });
  const [out, setOut] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  const runStress = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<Record<string, unknown>>('/api/v1/simulation/stress', {
        method: 'POST',
        body: JSON.stringify({
          ...stress,
          consecutiveLossesCount: Number(stress.consecutiveLossesCount),
        }),
      });
      setOut(res);
      onNotify('ok', tr(lang, 'اكتملت سيناريوهات الضغط الـ 9.', '9 stress test scenarios evaluated.'));
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Stress test failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={runStress} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'اختبارات السيناريو والضغط القسري (ENG-021)', 'Scenario & Stress Testing (ENG-021)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          {Object.entries(stress).map(([k, v]) => (
            <label key={k} className="space-y-1">
              <span className="text-[#9298A5]">{k}</span>
              <input
                value={v}
                onChange={(e) => setStress({ ...stress, [k]: e.target.value })}
                className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
              />
            </label>
          ))}
        </div>
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          {t.runStressBtn}
        </button>
      </form>
      {out && (
        <pre className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs text-[#F5F5F5]" dir="ltr">
          {JSON.stringify(out, null, 2)}
        </pre>
      )}
    </div>
  );
};

export const MonteCarloPageView: React.FC<Emp011PageProps> = ({ lang, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [mc, setMc] = useState({
    simulations: '500',
    horizonTrades: '100',
    seed: '42011',
    riskPerTradePct: '0.5',
    ruinThresholdPct: '20',
    limitBreachPct: '6',
    returnsCsv: '1.2,-0.5,0.8,-0.5,1.5,-0.5,-0.5,2.0,0.4,-0.5,1.1,-0.5',
  });
  const [out, setOut] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  const runMc = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const tradeReturnsPct = mc.returnsCsv
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((x) => Number.isFinite(x));
      const res = await apiRequest<Record<string, unknown>>('/api/v1/simulation/monte-carlo', {
        method: 'POST',
        body: JSON.stringify({
          simulations: Number(mc.simulations),
          horizonTrades: Number(mc.horizonTrades),
          samplingMethod: 'HISTORICAL_BOOTSTRAP',
          seed: Number(mc.seed),
          historicalDataPeriod: 'EMP011_VERIFIED_SAMPLE',
          riskPerTradePct: mc.riskPerTradePct,
          ruinThresholdPct: mc.ruinThresholdPct,
          limitBreachPct: mc.limitBreachPct,
          tradeReturnsPct,
        }),
      });
      setOut(res);
      onNotify('ok', tr(lang, 'اكتملت محاكاة مونت كارلو ببذرة حتمية.', 'Seeded Monte Carlo simulation complete.'));
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Monte Carlo failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={runMc} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'محاكاة مونت كارلو للمخاطر (ENG-022 · Seed Reproducible)', 'Monte Carlo Risk Simulation (ENG-022 · Deterministic Seed)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          <label className="space-y-1">
            <span className="text-[#9298A5]">Simulations</span>
            <input
              value={mc.simulations}
              onChange={(e) => setMc({ ...mc, simulations: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Horizon Trades</span>
            <input
              value={mc.horizonTrades}
              onChange={(e) => setMc({ ...mc, horizonTrades: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">PRNG Seed</span>
            <input
              value={mc.seed}
              onChange={(e) => setMc({ ...mc, seed: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1 sm:col-span-3">
            <span className="text-[#9298A5]">Observed Historical Trade Returns (%)</span>
            <input
              value={mc.returnsCsv}
              onChange={(e) => setMc({ ...mc, returnsCsv: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          {t.runMonteCarloBtn}
        </button>
      </form>
      {out && (
        <pre className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs text-[#F5F5F5]" dir="ltr">
          {JSON.stringify(out, null, 2)}
        </pre>
      )}
    </div>
  );
};

export const PreTradeValidationPageView: React.FC<Emp011PageProps> = ({ lang, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [trade, setTrade] = useState({
    direction: 'BUY' as 'BUY' | 'SELL',
    entryPrice: '2650.30',
    stopLoss: '2640.30',
    takeProfit: '2670.30',
    requestedRiskPct: '0.5',
    estimatedSlippagePoints: '5',
    idempotencyKey: `IDEMP-${Date.now()}`,
  });
  const [gateOut, setGateOut] = useState<{
    decisionRecord?: { decisionId: string; decision: string; protectionLevel: string; reasonSummary: string };
    steps?: Array<{ step: number; name: string; passed: boolean; detail: string }>;
  } | null>(null);
  const [explanation, setExplanation] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const runGate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setExplanation('');
    try {
      const res = await apiRequest<typeof gateOut>('/api/v1/risk/pre-trade/validate', {
        method: 'POST',
        body: JSON.stringify({
          requestId: `REQ-${Date.now()}`,
          symbol: 'XAUUSD',
          ...trade,
        }),
      });
      setGateOut(res);
      onNotify(
        res?.decisionRecord?.decision === 'PASS_RISK_CHECK' ? 'ok' : 'err',
        `${res?.decisionRecord?.decision || 'COMPLETED'}: ${res?.decisionRecord?.reasonSummary || ''}`
      );
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Pre-trade validation error');
    } finally {
      setBusy(false);
    }
  };

  const askGemini = async () => {
    if (!gateOut?.decisionRecord?.decisionId) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ explanation: string }>('/api/v1/emp011/explain', {
        method: 'POST',
        body: JSON.stringify({ decisionId: gateOut.decisionRecord.decisionId, language: lang }),
      });
      setExplanation(res.explanation);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Gemini unavailable');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={runGate} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'بوابة التحقق الحتمي قبل الصفقة (19 خطوة · ENG-019 + ENG-023)', '19-Step Pre-Trade Risk Gate (ENG-019 + ENG-023)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          <label className="space-y-1">
            <span className="text-[#9298A5]">Direction</span>
            <select
              value={trade.direction}
              onChange={(e) => setTrade({ ...trade, direction: e.target.value as 'BUY' | 'SELL' })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            >
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Entry Price</span>
            <input
              value={trade.entryPrice}
              onChange={(e) => setTrade({ ...trade, entryPrice: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Stop Loss</span>
            <input
              value={trade.stopLoss}
              onChange={(e) => setTrade({ ...trade, stopLoss: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Take Profit</span>
            <input
              value={trade.takeProfit}
              onChange={(e) => setTrade({ ...trade, takeProfit: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Requested Risk (%)</span>
            <input
              value={trade.requestedRiskPct}
              onChange={(e) => setTrade({ ...trade, requestedRiskPct: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Idempotency Key</span>
            <input
              value={trade.idempotencyKey}
              onChange={(e) => setTrade({ ...trade, idempotencyKey: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={busy}
            className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
          >
            {t.runPreTradeBtn}
          </button>
          {gateOut?.decisionRecord && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void askGemini()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[#D4AF37] px-3 py-2 text-xs font-bold text-[#F4D675]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{t.explainGeminiBtn}</span>
            </button>
          )}
        </div>
      </form>

      {explanation && (
        <div className="rounded-lg border border-[#D4AF37]/40 bg-[#151922] p-4 text-xs leading-relaxed text-[#F5F5F5]">
          {explanation}
        </div>
      )}

      {gateOut?.decisionRecord && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono-num text-[#9298A5]">{gateOut.decisionRecord.decisionId}</span>
            <span
              className={`font-en text-sm font-bold ${
                gateOut.decisionRecord.decision === 'PASS_RISK_CHECK' ? 'text-[#2EBD85]' : 'text-[#E34D59]'
              }`}
            >
              {gateOut.decisionRecord.decision} · {gateOut.decisionRecord.protectionLevel}
            </span>
          </div>
          <div className="text-[#F5F5F5]">{gateOut.decisionRecord.reasonSummary}</div>
          {gateOut.steps && (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 pt-2">
              {gateOut.steps.map((s) => (
                <div
                  key={s.step}
                  className="flex items-center justify-between rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5"
                >
                  <span>
                    <span className="font-mono-num text-[#D4AF37]">#{s.step}</span> {s.name}
                  </span>
                  <span className={s.passed ? 'font-en text-[#2EBD85]' : 'font-en text-[#E34D59]'}>
                    {s.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const DecisionHistoryPageView: React.FC<Emp011PageProps> = ({ lang, data, onNotify }) => {
  const [exp, setExp] = useState<string>('');

  const explainId = async (decisionId: string) => {
    try {
      const res = await apiRequest<{ explanation: string }>('/api/v1/emp011/explain', {
        method: 'POST',
        body: JSON.stringify({ decisionId, language: lang }),
      });
      setExp(`${decisionId}: ${res.explanation}`);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Explain failed');
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {exp && (
        <div className="rounded-lg border border-[#D4AF37]/40 bg-[#151922] p-4 text-[#F5F5F5]">{exp}</div>
      )}
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 overflow-x-auto">
        <h3 className="mb-3 text-sm font-bold text-[#F4D675]">
          {tr(lang, 'سجل قرارات المخاطر والتدقيق (ENG-023)', 'Risk Decision Ledger (ENG-023)')}
        </h3>
        <table className="w-full text-left">
          <thead className="border-b border-[#292E38] text-[#9298A5]">
            <tr>
              <th className="py-2 pr-3">Decision ID</th>
              <th className="py-2 pr-3">Verdict</th>
              <th className="py-2 pr-3">Protection</th>
              <th className="py-2 pr-3">Reason</th>
              <th className="py-2 pr-3">Expires</th>
              <th className="py-2">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#292E38]/50 font-mono-num">
            {data.decisions.map((d) => (
              <tr key={d.decisionId}>
                <td className="py-2 pr-3 text-[#F4D675]">{d.decisionId}</td>
                <td
                  className={`py-2 pr-3 font-en font-bold ${
                    d.decision === 'PASS_RISK_CHECK' ? 'text-[#2EBD85]' : 'text-[#E34D59]'
                  }`}
                >
                  {d.decision}
                </td>
                <td className="py-2 pr-3 font-en">{d.protectionLevel}</td>
                <td className="py-2 pr-3 text-[#9298A5]">{d.reasonSummary}</td>
                <td className="py-2 pr-3">{d.expiresAtUtc}</td>
                <td className="py-2">
                  <button
                    type="button"
                    onClick={() => void explainId(d.decisionId)}
                    className="whitespace-nowrap rounded border border-[#292E38] px-2 py-1 text-[11px] text-[#F4D675]"
                  >
                    Explain
                  </button>
                </td>
              </tr>
            ))}
            {data.decisions.length === 0 && (
              <tr>
                <td colSpan={6} className="py-4 text-center text-[#9298A5]">
                  {EMP011_I18N[lang].noData}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const EmergencyProtectionPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [reason, setReason] = useState('MGR-003 verified equity & exposure stabilization recovery');
  const [busy, setBusy] = useState(false);

  const triggerHalt = async () => {
    setBusy(true);
    try {
      await apiRequest('/api/v1/emp011/emergency/halt', {
        method: 'POST',
        body: JSON.stringify({ reason: 'OPERATOR_CAPITAL_PRESERVATION_HALT' }),
      });
      onNotify('err', tr(lang, 'تم تفعيل الإيقاف الطارئ LEVEL_4_HALTED.', 'Emergency HALT activated.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Halt denied');
    } finally {
      setBusy(false);
    }
  };

  const approveRecovery = async () => {
    setBusy(true);
    try {
      await apiRequest('/api/v1/emp011/emergency/recover', {
        method: 'POST',
        body: JSON.stringify({ reason, verifiedConditions: true }),
      });
      onNotify('ok', tr(lang, 'تم اعتماد استعادة الحالة التشغيلية بنجاح.', 'Emergency recovery approved.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Recovery denied');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className={`h-5 w-5 ${data.haltState.halted ? 'text-[#E34D59]' : 'text-[#2EBD85]'}`} />
            <h3 className="text-sm font-bold text-[#F5F5F5]">
              {t.protectionLevelLabel}: {data.haltState.protectionLevel}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void triggerHalt()}
            className="whitespace-nowrap rounded border border-[#E34D59] px-3 py-1.5 font-bold text-[#E34D59] hover:bg-[#E34D59]/10"
          >
            {t.triggerHaltBtn}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="min-w-[260px] flex-1 rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-[#F5F5F5]"
          />
          <button
            type="button"
            disabled={busy || !data.haltState.halted}
            onClick={() => void approveRecovery()}
            className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-1.5 font-bold text-[#08090D] disabled:opacity-40"
          >
            {t.approveRecoveryBtn}
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
        <h4 className="mb-3 text-sm font-bold text-[#F4D675]">
          {tr(lang, 'مستويات حماية رأس المال الخمسة الرسمية', '5 Official Capital Protection Levels')}
        </h4>
        <div className="space-y-2">
          {data.protectionLevels.map((lvl) => (
            <div
              key={lvl.code}
              className={`rounded border p-3 ${
                data.haltState.protectionLevel === lvl.code
                  ? 'border-[#D4AF37] bg-[#151922]'
                  : 'border-[#292E38] bg-[#08090D]'
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span className="text-[#F4D675]">{lang === 'ar' ? lvl.nameAr : lvl.nameEn}</span>
                <span className="font-en text-[#9298A5]">Authority: {lvl.approvalAuthority}</span>
              </div>
              <div className="mt-1 text-[#9298A5]">Trigger: {lvl.trigger}</div>
              <div className="mt-0.5 text-[#F5F5F5]">Action: {lvl.requiredAction}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
