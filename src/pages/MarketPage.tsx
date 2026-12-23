import React, { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw, Upload } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import type { CandleBar, TimeframeAnalysis, TwelveDataLiveQuote } from '../types';

const TIMEFRAMES = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const;

interface MarketPayload {
  timeframe: string;
  bars: CandleBar[];
  structure: TimeframeAnalysis;
  timeframes: {
    h4: TimeframeAnalysis;
    h1: TimeframeAnalysis;
    m15: TimeframeAnalysis;
  };
  analyses: Array<{
    id: string;
    timeframe: string;
    data_source: string;
    is_demo: number;
    market_regime: string;
    bias: string;
    findings_json: string;
    uncertainty: string;
    recommendation: string;
    created_at: string;
  }>;
}

export const MarketPage: React.FC = () => {
  const [timeframe, setTimeframe] = useState<(typeof TIMEFRAMES)[number]>('M15');
  const [data, setData] = useState<MarketPayload | null>(null);
  const [liveQuote, setLiveQuote] = useState<TwelveDataLiveQuote | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Interactive technical overlay toggles
  const [layers, setLayers] = useState({
    supportResistance: true,
    supplyDemand: true,
    bosChoch: true,
    trendLine: true,
    highsLows: true,
    volatility: false,
  });

  const [hoveredBar, setHoveredBar] = useState<CandleBar | null>(null);
  const [csvText, setCsvText] = useState('');
  const [showCsvModal, setShowCsvModal] = useState(false);

  const loadMarket = useCallback(async (tf: string, silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const [candlesRes, quoteRes] = await Promise.all([
        apiRequest<MarketPayload>(`/api/market/candles?timeframe=${tf}`),
        apiRequest<{ connected: boolean; quote: TwelveDataLiveQuote | null }>('/api/market/quote').catch(() => null),
      ]);
      setData(candlesRes);
      if (quoteRes?.quote) {
        setLiveQuote(quoteRes.quote);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات السوق');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadMarket(timeframe);
  }, [timeframe, loadMarket]);

  useAutonomousSync(() => loadMarket(timeframe, true));

  const handleSyncLive = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ dataSource: string; candlesImported: number; latestPrice: number }>('/api/market/sync', {
        method: 'POST',
        body: JSON.stringify({ timeframe }),
      });
      setMsg(`تمت مزامنة ${res.candlesImported} شمعة حقيقية من ${res.dataSource} · السعر: $${res.latestPrice}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الاتصال بمزود السوق');
    } finally {
      await loadMarket(timeframe);
      setBusy(false);
    }
  };

  const handleSyncFreeCandles = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ dataSource: string; candlesImported: number; latestPrice: number; keySource?: string }>('/api/market/historical/sync', {
        method: 'POST',
        body: JSON.stringify({ timeframe, count: 180 }),
      });
      setMsg(`تم جلب ${res.candlesImported} شمعة تاريخية مباشرة من ${res.dataSource} · آخر سعر: $${res.latestPrice}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر جلب البيانات التاريخية لزوج XAUUSD');
    } finally {
      await loadMarket(timeframe);
      setBusy(false);
    }
  };

  const handleSyncSpotQuote = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ success: boolean; quote: { bid: number; ask: number; spread: number; last: number }; message: string }>('/api/mt5/sync-price', {
        method: 'POST',
        body: JSON.stringify({ symbol: 'XAUUSD' }),
      });
      setMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر جلب السعر اللحظي لزوج XAUUSD');
    } finally {
      await loadMarket(timeframe);
      setBusy(false);
    }
  };

  const handleLoadDemo = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ candlesGenerated: number }>('/api/market/demo-seed', { method: 'POST' });
      setMsg(`تم تحميل ${res.candlesGenerated} شمعة تجريبية موسومة بـ DEMO (غير حية) لجميع الأطر.`);
      await loadMarket(timeframe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تحميل بيانات DEMO');
    } finally {
      setBusy(false);
    }
  };

  const handleImportCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ candlesImported: number }>('/api/market/import-csv', {
        method: 'POST',
        body: JSON.stringify({ timeframe, csvContent: csvText }),
      });
      setMsg(`تم استيراد ${res.candlesImported} شمعة تاريخية من ملف CSV.`);
      setShowCsvModal(false);
      setCsvText('');
      await loadMarket(timeframe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل استيراد CSV');
    } finally {
      setBusy(false);
    }
  };

  const handleLogAnalysis = async () => {
    try {
      await apiRequest('/api/market/analyses', {
        method: 'POST',
        body: JSON.stringify({ timeframe }),
      });
      setMsg(`تم توثيق سجل التحليل الهيكلي لإطار ${timeframe} في الذاكرة المؤسسية.`);
      await loadMarket(timeframe);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ التحليل');
    }
  };

  const bars = data?.bars ?? [];
  const visibleBars = bars.slice(-72);
  const structure = data?.structure;
  const isDemo = bars.some((b) => b.is_demo === 1);

  // Compute SVG Candlestick chart geometry
  const chartW = 920;
  const chartH = 360;
  const padX = 52;
  const padY = 24;
  const minLow = visibleBars.length ? Math.min(...visibleBars.map((b) => b.low)) : 0;
  const maxHigh = visibleBars.length ? Math.max(...visibleBars.map((b) => b.high)) : 1;
  const priceSpan = Math.max(maxHigh - minLow, 1);
  const yOf = (p: number) => padY + ((maxHigh - p) / priceSpan) * (chartH - padY * 2);
  const stepX = visibleBars.length > 0 ? (chartW - padX * 2) / visibleBars.length : 10;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">غرفة استخبارات السوق · XAUUSD</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            مخطط شموع يابانية وأسعار حية مباشرة عبر Deriv WebSocket (frxXAUUSD الفوري) وبديل biquote.io الفوري · أما Yahoo Finance (GC=F) فهو عقد ذهب آجل COMEX Futures وليس سعر XAUUSD الفوري.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSyncFreeCandles}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>جلب شموع XAUUSD (Deriv / Yahoo)</span>
          </button>
          <button
            type="button"
            onClick={handleSyncSpotQuote}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#20B486]/40 bg-[#20B486]/15 px-3.5 py-2 text-xs font-bold text-[#20B486] hover:bg-[#20B486]/25"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            <span>تحديث السعر اللحظي (Deriv / Biquote)</span>
          </button>
          <button
            type="button"
            onClick={handleSyncLive}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3.5 py-2 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/20"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>مزامنة كاملة</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCsvModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>استيراد CSV</span>
          </button>
          <button
            type="button"
            onClick={handleLoadDemo}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#F2A93B]/40 bg-[#F2A93B]/10 px-3.5 py-2 text-xs font-semibold text-[#F2A93B]"
          >
            <Database className="h-3.5 w-3.5" />
            <span>تحميل بيانات DEMO</span>
          </button>
        </div>
      </div>

      {liveQuote && (
        <div className="grid grid-cols-2 gap-3 rounded-xl border border-[#20B486]/35 bg-[#11141B] p-3.5 text-xs sm:grid-cols-5">
          <div>
            <div className="text-[10px] text-[#9298A5]">المصدر المباشر</div>
            <div className="font-en mt-0.5 font-bold text-[#20B486]">{liveQuote.dataSource}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#9298A5]">السعر الوسطي (Spot)</div>
            <div className="font-mono-num mt-0.5 text-sm font-bold text-[#F4D675]" dir="ltr">${liveQuote.mid.toFixed(2)}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#9298A5]">Bid / Ask</div>
            <div className="font-mono-num mt-0.5 font-bold text-[#F5F5F5]" dir="ltr">
              ${liveQuote.bid.toFixed(2)} / ${liveQuote.ask.toFixed(2)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#9298A5]">السبريد (Spread)</div>
            <div className="font-mono-num mt-0.5 font-bold text-[#F5F5F5]" dir="ltr">{liveQuote.spread.toFixed(2)}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#9298A5]">وقت الاقتباس</div>
            <div className="font-mono-num mt-0.5 text-[#9298A5]" dir="ltr">
              {new Date(liveQuote.timestamp).toLocaleTimeString('en-GB')} ({liveQuote.latencyMs}ms)
            </div>
          </div>
        </div>
      )}

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-3 text-xs text-[#F4D675]">{msg}</div>}

      {/* Timeframe Switcher + Drawing Layers */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] p-3">
        <div className="flex items-center gap-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => setTimeframe(tf)}
              className={`font-en rounded-md px-3 py-1.5 text-xs font-bold ${
                timeframe === tf ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {[
            ['supportResistance', 'Support / Resistance'],
            ['supplyDemand', 'Supply / Demand'],
            ['bosChoch', 'BOS / CHOCH'],
            ['trendLine', 'Trend Lines'],
            ['highsLows', 'Highs & Lows'],
            ['volatility', 'Volatility Zones'],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setLayers((prev) => ({ ...prev, [k]: !prev[k as keyof typeof prev] }))}
              className={`font-en rounded border px-2.5 py-1 text-[11px] ${
                layers[k as keyof typeof layers]
                  ? 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F4D675]'
                  : 'border-[#292E38] bg-[#08090D] text-[#9298A5]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Chart + 10-Section Analysis Sidebar */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="luxury-surface rounded-2xl p-4 xl:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-3">
              <span className="font-en font-bold text-[#F4D675]">XAUUSD · {timeframe}</span>
              {isDemo && <span className="font-en font-bold text-[#F2A93B]">DEMO SYNTHETIC DATA (NOT LIVE)</span>}
              {!isDemo && visibleBars.length > 0 && (
                <span className="font-en text-[#20B486]">{visibleBars[visibleBars.length - 1].data_source}</span>
              )}
            </div>
            {hoveredBar && (
              <div className="font-mono-num text-[11px] text-[#F5F5F5]" dir="ltr">
                O:{hoveredBar.open} H:{hoveredBar.high} L:{hoveredBar.low} C:{hoveredBar.close}
              </div>
            )}
          </div>

          {loading ? (
            <div className="h-[360px] animate-pulse rounded-xl bg-[#08090D]" />
          ) : visibleBars.length === 0 ? (
            <div className="flex h-[360px] flex-col items-center justify-center rounded-xl border border-[#292E38] bg-[#08090D] p-6 text-center">
              <div className="font-en text-base font-bold text-[#E34D59]">MARKET DATA UNAVAILABLE</div>
              <p className="mt-2 max-w-md text-xs text-[#9298A5]">
                لا توجد شموع متوفرة لإطار {timeframe}. يمكنك مزامنة مصدر السوق أو استيراد ملف CSV تاريخي أو تحميل مجموعة DEMO.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <svg viewBox={`0 0 ${chartW} ${chartH}`} className="h-[360px] w-full min-w-[640px] rounded-xl bg-[#08090D]">
                {/* Horizontal price grid */}
                {[0.2, 0.4, 0.6, 0.8].map((r) => {
                  const y = padY + r * (chartH - padY * 2);
                  const priceVal = (maxHigh - r * priceSpan).toFixed(2);
                  return (
                    <g key={r}>
                      <line x1={padX} y1={y} x2={chartW - padX} y2={y} stroke="#1B202B" strokeWidth="1" />
                      <text x={chartW - 46} y={y + 3} fill="#9298A5" fontSize="10" fontFamily="JetBrains Mono">
                        {priceVal}
                      </text>
                    </g>
                  );
                })}

                {/* Supply & Demand Zones */}
                {layers.supplyDemand &&
                  structure?.supplyZones.map((z, idx) => (
                    <rect
                      key={`sup-${idx}`}
                      x={padX}
                      y={yOf(z.top)}
                      width={chartW - padX * 2}
                      height={Math.max(4, yOf(z.bottom) - yOf(z.top))}
                      fill="rgba(227, 77, 89, 0.14)"
                      stroke="rgba(227, 77, 89, 0.35)"
                      strokeWidth="0.8"
                    />
                  ))}
                {layers.supplyDemand &&
                  structure?.demandZones.map((z, idx) => (
                    <rect
                      key={`dem-${idx}`}
                      x={padX}
                      y={yOf(z.top)}
                      width={chartW - padX * 2}
                      height={Math.max(4, yOf(z.bottom) - yOf(z.top))}
                      fill="rgba(32, 180, 134, 0.14)"
                      stroke="rgba(32, 180, 134, 0.35)"
                      strokeWidth="0.8"
                    />
                  ))}

                {/* Support & Resistance Lines */}
                {layers.supportResistance &&
                  structure?.supportLevels.map((lvl, idx) => (
                    <line
                      key={`s-${idx}`}
                      x1={padX}
                      y1={yOf(lvl)}
                      x2={chartW - padX}
                      y2={yOf(lvl)}
                      stroke="#20B486"
                      strokeDasharray="4 4"
                      strokeWidth="1"
                    />
                  ))}
                {layers.supportResistance &&
                  structure?.resistanceLevels.map((lvl, idx) => (
                    <line
                      key={`r-${idx}`}
                      x1={padX}
                      y1={yOf(lvl)}
                      x2={chartW - padX}
                      y2={yOf(lvl)}
                      stroke="#E34D59"
                      strokeDasharray="4 4"
                      strokeWidth="1"
                    />
                  ))}

                {/* Trend Line across visible closes */}
                {layers.trendLine && visibleBars.length > 5 && (
                  <line
                    x1={padX + stepX * 2}
                    y1={yOf(visibleBars[2].close)}
                    x2={padX + stepX * (visibleBars.length - 1)}
                    y2={yOf(visibleBars[visibleBars.length - 1].close)}
                    stroke="#D4AF37"
                    strokeWidth="1.2"
                    strokeDasharray="6 3"
                    opacity="0.7"
                  />
                )}

                {/* Highs & Lows band */}
                {layers.highsLows && (
                  <>
                    <line x1={padX} y1={yOf(maxHigh)} x2={chartW - padX} y2={yOf(maxHigh)} stroke="#F4D675" strokeWidth="0.8" opacity="0.5" />
                    <line x1={padX} y1={yOf(minLow)} x2={chartW - padX} y2={yOf(minLow)} stroke="#F4D675" strokeWidth="0.8" opacity="0.5" />
                  </>
                )}

                {/* Candlesticks */}
                {visibleBars.map((b, idx) => {
                  const x = padX + idx * stepX + stepX * 0.5;
                  const bull = b.close >= b.open;
                  const color = bull ? '#20B486' : '#E34D59';
                  const topY = yOf(Math.max(b.open, b.close));
                  const botY = yOf(Math.min(b.open, b.close));
                  const bodyH = Math.max(2, botY - topY);
                  const candleW = Math.max(3, stepX * 0.62);

                  return (
                    <g key={`${b.ts}-${idx}`} onMouseEnter={() => setHoveredBar(b)} className="cursor-crosshair">
                      <line x1={x} y1={yOf(b.high)} x2={x} y2={yOf(b.low)} stroke={color} strokeWidth="1.2" />
                      <rect x={x - candleW / 2} y={topY} width={candleW} height={bodyH} fill={color} rx="0.8" />
                    </g>
                  );
                })}

                {/* BOS / CHOCH Markers */}
                {layers.bosChoch &&
                  structure?.bosMarkers.map((m, idx) => {
                    const barIdx = visibleBars.findIndex((b) => b.ts >= m.ts);
                    if (barIdx < 0) return null;
                    const mx = padX + barIdx * stepX;
                    const my = yOf(m.price);
                    return (
                      <g key={`bos-${idx}`}>
                        <circle cx={mx} cy={my} r="4" fill="#F4D675" />
                        <text x={mx + 6} y={my - 4} fill="#F4D675" fontSize="10" fontWeight="bold">
                          {m.type}
                        </text>
                      </g>
                    );
                  })}
              </svg>
            </div>
          )}

          {structure?.available && (
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={handleLogAnalysis}
                className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-2 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/20"
              >
                حفظ التحليل الحالي في السجل والذاكرة
              </button>
            </div>
          )}
        </div>

        {/* 10-Section Side Analysis Panel */}
        <aside className="luxury-surface space-y-2.5 rounded-2xl p-5 xl:col-span-4">
          <h2 className="text-base font-bold text-[#F5F5F5]">لوحة التحليل الفني المتكامل</h2>
          {[
            ['TREND ANALYSIS', structure?.available ? structure.bias : 'UNAVAILABLE'],
            ['MARKET STRUCTURE', structure?.available ? structure.structure : 'UNAVAILABLE'],
            ['PRICE ACTION', structure?.available && structure.lastPrice ? `Last Close: $${structure.lastPrice}` : 'UNAVAILABLE'],
            ['CANDLESTICK ANALYSIS', visibleBars.length ? (visibleBars[visibleBars.length - 1].close >= visibleBars[visibleBars.length - 1].open ? 'Bullish Candle Close' : 'Bearish Candle Close') : 'UNAVAILABLE'],
            ['INDICATORS', structure?.available ? `RSI(14): ${structure.rsi14} · SMA20: ${structure.sma20}` : 'UNAVAILABLE'],
            ['LIQUIDITY', structure?.available ? structure.liquidityStatus : 'UNVERIFIED'],
            ['VOLATILITY', structure?.available ? `${structure.volatility} (ATR14: ${structure.atr14})` : 'UNKNOWN'],
            ['TRADING SESSIONS', 'توقيت UTC الحالي: ' + new Date().toISOString().slice(11, 16)],
            ['ECONOMIC NEWS', 'NEWS API NOT CONNECTED'],
            ['SPREAD ANALYSIS', visibleBars.length && visibleBars[visibleBars.length - 1].spread ? `$${visibleBars[visibleBars.length - 1].spread}` : 'UNPROVIDED'],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between border-b border-[#292E38] pb-2 text-xs">
              <span className="font-en text-[#9298A5]">{k}</span>
              <span className="font-en font-semibold text-[#F5F5F5]" dir="ltr">{v}</span>
            </div>
          ))}
        </aside>
      </div>

      {/* Independent H4 / H1 / M15 Timeframes (never artificial consensus) */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {[data?.timeframes.h4, data?.timeframes.h1, data?.timeframes.m15].map((tfObj, idx) => {
          const label = ['H4', 'H1', 'M15'][idx];
          return (
            <div key={label} className="luxury-surface rounded-xl p-4">
              <div className="font-en flex items-center justify-between text-xs font-bold text-[#F4D675]">
                <span>{label} INDEPENDENT READOUT</span>
                <span>{tfObj?.isDemo ? 'DEMO' : tfObj?.available ? 'VERIFIED' : 'OFFLINE'}</span>
              </div>
              <div className="mt-3 space-y-1 text-xs text-[#9298A5]">
                <div>الاتجاه: <span className="font-en text-[#F5F5F5]">{tfObj?.available ? tfObj.bias : 'NO DATA'}</span></div>
                <div>البنية: <span className="font-en text-[#F5F5F5]">{tfObj?.available ? tfObj.structure : 'NO DATA'}</span></div>
                <div>السيولة: <span className="font-en text-[#F5F5F5]">{tfObj?.available ? tfObj.liquidityStatus : 'NO DATA'}</span></div>
              </div>
            </div>
          );
        })}
      </section>

      {/* Analysis History Table */}
      <section className="luxury-surface rounded-2xl p-5">
        <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">سجل التحليلات الموثقة</h2>
        {!data?.analyses.length ? (
          <p className="py-6 text-center text-xs text-[#9298A5]">لا توجد تحليلات محفوظة بعد.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-2">Analysis ID</th>
                  <th className="py-2">Timeframe</th>
                  <th className="py-2">Data Source</th>
                  <th className="py-2">Regime</th>
                  <th className="py-2">Recommendation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]">
                {data.analyses.map((a) => (
                  <tr key={a.id}>
                    <td className="font-mono-num py-2.5 text-[#F4D675]">{a.id}</td>
                    <td className="font-en py-2.5">{a.timeframe}</td>
                    <td className="font-en py-2.5">{a.data_source} {a.is_demo ? '(DEMO)' : ''}</td>
                    <td className="font-en py-2.5">{a.market_regime}</td>
                    <td className="py-2.5">{a.recommendation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {showCsvModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <form onSubmit={handleImportCsv} className="w-full max-w-lg space-y-4 rounded-2xl border border-[#D4AF37]/40 bg-[#11141B] p-6">
            <h3 className="text-base font-bold text-[#F5F5F5]">استيراد بيانات شمعات XAUUSD بصيغة CSV</h3>
            <p className="text-xs text-[#9298A5]" dir="ltr">
              Format: timestamp,open,high,low,close,volume
            </p>
            <textarea
              rows={8}
              required
              dir="ltr"
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={`timestamp,open,high,low,close,volume\n2026-12-01T10:00:00Z,2640.5,2644.2,2639.1,2643.0,1250`}
              className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5]"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCsvModal(false)} className="rounded-lg border border-[#292E38] px-4 py-2 text-xs text-[#9298A5]">
                إلغاء
              </button>
              <button type="submit" className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                استيراد لإطار {timeframe}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
