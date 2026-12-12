import React, { useMemo, useState } from 'react';
import type { Emp004SeriesPoint } from './emp004Types';

interface Props {
  series: Emp004SeriesPoint[];
}

export const Emp004IndicatorChart: React.FC<Props> = ({ series }) => {
  const [showSma, setShowSma] = useState(true);
  const [showEma, setShowEma] = useState(true);
  const [showBb, setShowBb] = useState(true);
  const [showKc, setShowKc] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const visible = useMemo(() => series.slice(-90), [series]);

  const layout = useMemo(() => {
    if (visible.length === 0) return null;
    const width = 920;
    const mainH = 260;
    const subH = 90;
    const padL = 16;
    const padR = 58;
    const plotW = width - padL - padR;

    let minP = Infinity;
    let maxP = -Infinity;
    for (const p of visible) {
      if (p.low < minP) minP = p.low;
      if (p.high > maxP) maxP = p.high;
      if (showBb && p.volatility.bollinger.lower !== null && p.volatility.bollinger.lower < minP) {
        minP = p.volatility.bollinger.lower;
      }
      if (showBb && p.volatility.bollinger.upper !== null && p.volatility.bollinger.upper > maxP) {
        maxP = p.volatility.bollinger.upper;
      }
      if (showKc && p.volatility.keltner.lower !== null && p.volatility.keltner.lower < minP) {
        minP = p.volatility.keltner.lower;
      }
      if (showKc && p.volatility.keltner.upper !== null && p.volatility.keltner.upper > maxP) {
        maxP = p.volatility.keltner.upper;
      }
    }
    const spanP = Math.max(0.5, maxP - minP);
    const yP = (price: number) => 14 + ((maxP - price) / spanP) * (mainH - 28);
    const xAt = (idx: number) => padL + ((idx + 0.5) / visible.length) * plotW;

    const maxAtr = Math.max(0.1, ...visible.map((p) => p.volatility.atr14 ?? 0));
    const yAtr = (v: number) => mainH + 18 + (1 - v / maxAtr) * (subH - 28);
    const yRsi = (v: number) => mainH + subH + 22 + (1 - v / 100) * (subH - 28);

    const buildLine = (vals: Array<number | null>, yFn: (v: number) => number) => {
      const segs: string[] = [];
      let drawing = false;
      vals.forEach((v, idx) => {
        if (v === null || !Number.isFinite(v)) {
          drawing = false;
          return;
        }
        const cmd = drawing ? 'L' : 'M';
        segs.push(`${cmd}${xAt(idx).toFixed(1)},${yFn(v).toFixed(1)}`);
        drawing = true;
      });
      return segs.join(' ');
    };

    return {
      width,
      totalH: mainH + subH * 2 + 34,
      mainH,
      subH,
      padL,
      padR,
      minP,
      maxP,
      maxAtr,
      barW: Math.max(2, Math.min(8, plotW / visible.length - 1.5)),
      xAt,
      yP,
      yAtr,
      yRsi,
      smaPath: buildLine(visible.map((p) => p.sma20), yP),
      emaPath: buildLine(visible.map((p) => p.ema20), yP),
      bbUpPath: buildLine(visible.map((p) => p.volatility.bollinger.upper), yP),
      bbLoPath: buildLine(visible.map((p) => p.volatility.bollinger.lower), yP),
      kcUpPath: buildLine(visible.map((p) => p.volatility.keltner.upper), yP),
      kcLoPath: buildLine(visible.map((p) => p.volatility.keltner.lower), yP),
      atrPath: buildLine(visible.map((p) => p.volatility.atr14), yAtr),
      rsiPath: buildLine(visible.map((p) => p.momentum.indicatorValues.rsi14), yRsi),
    };
  }, [visible, showBb, showKc]);

  if (!layout || visible.length === 0) {
    return (
      <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
        لا توجد شموع مغلقة متاحة للرسم البياني.
      </div>
    );
  }

  const activePt = visible[hoverIdx ?? visible.length - 1];

  return (
    <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-en font-bold text-[#F4D675]">XAUUSD · EMP-004 OVERLAY CHART</span>
          <span className="font-mono-num text-[#9298A5]" dir="ltr">
            O {activePt.open.toFixed(2)} · H {activePt.high.toFixed(2)} · L {activePt.low.toFixed(2)} · C {activePt.close.toFixed(2)}
          </span>
          <span className="font-mono-num text-[#38BDF8]" dir="ltr">
            RSI14: {activePt.momentum.indicatorValues.rsi14?.toFixed(2) ?? '—'}
          </span>
          <span className="font-mono-num text-[#D4AF37]" dir="ltr">
            ATR14: {activePt.volatility.atr14?.toFixed(3) ?? '—'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => setShowSma((s) => !s)}
            className={`rounded border px-2.5 py-1 font-en ${showSma ? 'border-[#38BDF8]/60 bg-[#38BDF8]/10 text-[#38BDF8]' : 'border-[#292E38] text-[#9298A5]'}`}
          >
            SMA20
          </button>
          <button
            type="button"
            onClick={() => setShowEma((s) => !s)}
            className={`rounded border px-2.5 py-1 font-en ${showEma ? 'border-[#D4AF37]/60 bg-[#D4AF37]/10 text-[#F4D675]' : 'border-[#292E38] text-[#9298A5]'}`}
          >
            EMA20
          </button>
          <button
            type="button"
            onClick={() => setShowBb((s) => !s)}
            className={`rounded border px-2.5 py-1 font-en ${showBb ? 'border-[#A78BFA]/60 bg-[#A78BFA]/10 text-[#A78BFA]' : 'border-[#292E38] text-[#9298A5]'}`}
          >
            Bollinger (ddof=0)
          </button>
          <button
            type="button"
            onClick={() => setShowKc((s) => !s)}
            className={`rounded border px-2.5 py-1 font-en ${showKc ? 'border-[#22C55E]/60 bg-[#22C55E]/10 text-[#22C55E]' : 'border-[#292E38] text-[#9298A5]'}`}
          >
            Keltner
          </button>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${layout.width} ${layout.totalH}`}
        className="w-full select-none overflow-visible rounded-lg border border-[#292E38] bg-[#08090D]"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* Main price grid */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const price = layout.maxP - t * (layout.maxP - layout.minP);
          const y = layout.yP(price);
          return (
            <g key={t}>
              <line x1={layout.padL} x2={layout.width - layout.padR} y1={y} y2={y} stroke="#1D222C" strokeDasharray="3 3" />
              <text x={layout.width - layout.padR + 6} y={y + 3} fill="#9298A5" fontSize="10" fontFamily="monospace">
                {price.toFixed(1)}
              </text>
            </g>
          );
        })}

        {/* Bollinger & Keltner overlays */}
        {showBb && layout.bbUpPath && <path d={layout.bbUpPath} fill="none" stroke="#A78BFA" strokeWidth="1.1" strokeOpacity="0.7" />}
        {showBb && layout.bbLoPath && <path d={layout.bbLoPath} fill="none" stroke="#A78BFA" strokeWidth="1.1" strokeOpacity="0.7" />}
        {showKc && layout.kcUpPath && <path d={layout.kcUpPath} fill="none" stroke="#22C55E" strokeWidth="1" strokeDasharray="4 3" />}
        {showKc && layout.kcLoPath && <path d={layout.kcLoPath} fill="none" stroke="#22C55E" strokeWidth="1" strokeDasharray="4 3" />}
        {showSma && layout.smaPath && <path d={layout.smaPath} fill="none" stroke="#38BDF8" strokeWidth="1.4" />}
        {showEma && layout.emaPath && <path d={layout.emaPath} fill="none" stroke="#F4D675" strokeWidth="1.4" />}

        {/* Candlesticks */}
        {visible.map((pt, idx) => {
          const x = layout.xAt(idx);
          const bull = pt.close >= pt.open;
          const color = bull ? '#22C55E' : '#E34D59';
          const yTop = layout.yP(Math.max(pt.open, pt.close));
          const yBot = layout.yP(Math.min(pt.open, pt.close));
          return (
            <g key={`${pt.timestamp}-${idx}`} onMouseEnter={() => setHoverIdx(idx)} className="cursor-crosshair">
              <rect x={x - layout.barW / 2 - 2} y={8} width={layout.barW + 4} height={layout.totalH - 16} fill="transparent" />
              <line x1={x} x2={x} y1={layout.yP(pt.high)} y2={layout.yP(pt.low)} stroke={color} strokeWidth="1" />
              <rect
                x={x - layout.barW / 2}
                y={yTop}
                width={layout.barW}
                height={Math.max(1.5, yBot - yTop)}
                fill={color}
              />
            </g>
          );
        })}

        {/* ATR Subpanel */}
        <line x1={layout.padL} x2={layout.width - layout.padR} y1={layout.mainH + 8} y2={layout.mainH + 8} stroke="#292E38" />
        <text x={layout.padL + 4} y={layout.mainH + 20} fill="#D4AF37" fontSize="10" fontFamily="monospace">
          ATR14 (Wilder)
        </text>
        {layout.atrPath && <path d={layout.atrPath} fill="none" stroke="#D4AF37" strokeWidth="1.4" />}

        {/* RSI Subpanel */}
        <line x1={layout.padL} x2={layout.width - layout.padR} y1={layout.mainH + layout.subH + 12} y2={layout.mainH + layout.subH + 12} stroke="#292E38" />
        <line x1={layout.padL} x2={layout.width - layout.padR} y1={layout.yRsi(70)} y2={layout.yRsi(70)} stroke="#E34D59" strokeOpacity="0.35" strokeDasharray="3 3" />
        <line x1={layout.padL} x2={layout.width - layout.padR} y1={layout.yRsi(30)} y2={layout.yRsi(30)} stroke="#22C55E" strokeOpacity="0.35" strokeDasharray="3 3" />
        <text x={layout.padL + 4} y={layout.mainH + layout.subH + 24} fill="#38BDF8" fontSize="10" fontFamily="monospace">
          RSI14 (70 / 30 bounds)
        </text>
        {layout.rsiPath && <path d={layout.rsiPath} fill="none" stroke="#38BDF8" strokeWidth="1.4" />}

        {/* Hover line */}
        {hoverIdx !== null && (
          <line
            x1={layout.xAt(hoverIdx)}
            x2={layout.xAt(hoverIdx)}
            y1={8}
            y2={layout.totalH - 8}
            stroke="#F4D675"
            strokeOpacity="0.4"
            strokeDasharray="2 2"
          />
        )}
      </svg>
    </div>
  );
};
