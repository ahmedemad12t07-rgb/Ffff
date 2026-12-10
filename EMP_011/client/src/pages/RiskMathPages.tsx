import React, { useState } from 'react';
import { apiRequest } from '../../../../src/lib/api';
import { EMP011_I18N, tr } from '../localization/i18n';
import type { Emp011PageProps } from '../types';

export const PositionSizingPageView: React.FC<Emp011PageProps> = ({ lang, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [trade, setTrade] = useState({
    direction: 'BUY' as 'BUY' | 'SELL',
    entryPrice: '2650.30',
    stopLoss: '2640.30',
    takeProfit: '2670.30',
    requestedRiskPct: '0.5',
    estimatedSlippagePoints: '5',
    expectedHoldingDays: '1',
  });
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  const calculate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<Record<string, unknown>>('/api/v1/position-sizing/calculate', {
        method: 'POST',
        body: JSON.stringify({
          requestId: `CALC-${Date.now()}`,
          symbol: 'XAUUSD',
          direction: trade.direction,
          entryPrice: trade.entryPrice,
          stopLoss: trade.stopLoss,
          takeProfit: trade.takeProfit,
          requestedRiskPct: trade.requestedRiskPct,
          estimatedSlippagePoints: trade.estimatedSlippagePoints,
          expectedHoldingDays: Number(trade.expectedHoldingDays),
        }),
      });
      setResult(res);
      onNotify('ok', tr(lang, 'تم حساب حجم الصفقة بدقة Decimal.js.', 'Deterministic position size calculated.'));
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Calculation blocked');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={calculate} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'حاسبة حجم الصفقة المتقدمة (ENG-005 · التقريب للأسفل)', 'Advanced Position Sizing Engine (ENG-005 · Strict Floor Rounding)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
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
            <span className="text-[#9298A5]">Slippage (Points)</span>
            <input
              value={trade.estimatedSlippagePoints}
              onChange={(e) => setTrade({ ...trade, estimatedSlippagePoints: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Holding Days</span>
            <input
              value={trade.expectedHoldingDays}
              onChange={(e) => setTrade({ ...trade, expectedHoldingDays: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          {t.calculateSizeBtn}
        </button>
      </form>

      {result && (
        <pre className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-xs text-[#F5F5F5]" dir="ltr">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </div>
  );
};

export const StopLossAndRiskSummaryPageView: React.FC<Emp011PageProps & { mode: 'P08' | 'P09' | 'P10' | 'P11' | 'P12' }> = ({
  lang,
  data,
  mode,
}) => {
  const engineMap = {
    P08: ['ENG-006', 'ENG-007'],
    P09: ['ENG-004', 'ENG-008'],
    P10: ['ENG-010'],
    P11: ['ENG-009'],
    P12: ['ENG-014'],
  }[mode];

  const matched = data.engines.results.filter((e) => engineMap.includes(e.engineId));

  return (
    <div className="space-y-4">
      {matched.map((eng) => (
        <div key={eng.engineId} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#F4D675]">
              {eng.engineId} · {eng.engineName}
            </h3>
            <span
              className={`font-en font-bold ${
                eng.status === 'OK' ? 'text-[#2EBD85]' : eng.status === 'WARNING' ? 'text-[#F4D675]' : 'text-[#E34D59]'
              }`}
            >
              {eng.status}
            </span>
          </div>
          {eng.errors.length > 0 && (
            <div className="rounded border border-[#E34D59]/40 bg-[#E34D59]/10 p-2.5 text-[#E34D59]">
              {eng.errors.join(' | ')}
            </div>
          )}
          <pre className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]" dir="ltr">
            {JSON.stringify(eng.data, null, 2)}
          </pre>
        </div>
      ))}
    </div>
  );
};

export const CurrencyConversionPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [form, setForm] = useState({
    pair: 'USD/USC',
    fromCurrency: 'USD',
    toCurrency: 'USC',
    rate: '100',
    direction: 'DIRECT_MULTIPLY' as 'DIRECT_MULTIPLY' | 'INVERSE_DIVIDE' | 'IDENTITY_1_TO_1',
    source: 'VERIFIED_FX_FEED',
    maxAgeSeconds: '300',
  });
  const [busy, setBusy] = useState(false);

  const saveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/emp011/currency-rate', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          maxAgeSeconds: Number(form.maxAgeSeconds),
          timestampUtc: new Date().toISOString(),
        }),
      });
      onNotify('ok', tr(lang, 'تم حفظ سعر تحويل العملة بنجاح.', 'Currency conversion rate saved.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const eng015 = data.engines.results.find((e) => e.engineId === 'ENG-015');

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <form onSubmit={saveRate} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'استخبارات تحويل العملات (ENG-015 · F-020)', 'Currency Conversion Intelligence (ENG-015 · F-020)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <label className="space-y-1">
            <span className="text-[#9298A5]">Pair</span>
            <input
              value={form.pair}
              onChange={(e) => setForm({ ...form, pair: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Rate</span>
            <input
              value={form.rate}
              onChange={(e) => setForm({ ...form, rate: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">From Currency</span>
            <input
              value={form.fromCurrency}
              onChange={(e) => setForm({ ...form, fromCurrency: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">To Currency</span>
            <input
              value={form.toCurrency}
              onChange={(e) => setForm({ ...form, toCurrency: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-[#9298A5]">Direction</span>
            <select
              value={form.direction}
              onChange={(e) =>
                setForm({
                  ...form,
                  direction: e.target.value as 'DIRECT_MULTIPLY' | 'INVERSE_DIVIDE' | 'IDENTITY_1_TO_1',
                })
              }
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            >
              <option value="DIRECT_MULTIPLY">DIRECT_MULTIPLY</option>
              <option value="INVERSE_DIVIDE">INVERSE_DIVIDE</option>
              <option value="IDENTITY_1_TO_1">IDENTITY_1_TO_1</option>
            </select>
          </label>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          {t.saveCurrencyRateBtn}
        </button>
      </form>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3 text-xs">
        <h4 className="text-sm font-bold text-[#F5F5F5]">ENG-015 Current Snapshot</h4>
        <pre className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]" dir="ltr">
          {JSON.stringify(eng015?.data || {}, null, 2)}
        </pre>
      </div>
    </div>
  );
};
