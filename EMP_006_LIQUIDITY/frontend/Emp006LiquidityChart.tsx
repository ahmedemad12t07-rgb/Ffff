import React, { useMemo, useState } from 'react';
import type { Emp006Candle, Emp006LiquidityEvent, Emp006LiquidityLevel } from './Emp006Types';

interface Props {
  candles: Emp006Candle[];
  levels: Emp006LiquidityLevel[];
  events: Emp006LiquidityEvent[];
  cursorBarIndex?: number;
  onSelectEvent?: (ev: Emp006LiquidityEvent) => void;
}

export const Emp006LiquidityChart: React.FC<Props> = ({
  candles,
  levels,
  events,
  cursorBarIndex,
  onSelectEvent,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [showEqLevels, setShowEqLevels] = useState(true);
  const [showSwings, setShowSwings] = useState(true);

  const visibleSlice = useMemo(() => {
    const end = cursorBarIndex !== undefined ? Math.min(candles.length, cursorBarIndex + 1) : candles.length;
    const start = Math.max(0, end - 90);
    return { items: candles.slice(start, end), startIdx: start };
  }, [candles, cursorBarIndex]);

  if (visibleSlice.items.length === 0) {
    return (
      <div className="flex h-72 items-center justify-center rounded-lg border border-[#292E38] bg-[#0B0D12] text-xs text-[#9298A5]">
        No candles available for SVG liquidity plot.
      </div>
    );
  }

  const width = 960;
  const height = 340;
  const padL = 16;
  const padR = 64;
  const padT = 18;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const minLow = Math.min(...visibleSlice.items.map((c) => c.low));
  const maxHigh = Math.max(...visibleSlice.items.map((c) => c.high));
  const span = Math.max(0.5, maxHigh - minLow);
  const yScale = (price: number) => padT + ((maxHigh - price) / span) * plotH;
  const stepX = plotW / Math.max(1, visibleSlice.items.length);
  const candleW = Math.max(2.5, Math.min(8, stepX * 0.62));

  const visibleLevels = levels.filter((lv) => {
    if (!showEqLevels && (lv.levelType === 'EQH' || lv.levelType === 'EQL')) return false;
    if (!showSwings && (lv.levelType === 'BSL' || lv.levelType === 'SSL' || lv.levelType === 'SWING_HIGH' || lv.levelType === 'SWING_LOW')) return false;
    return lv.price >= minLow - span * 0.08 && lv.price <= maxHigh + span * 0.08;
  }).slice(0, 26);

  const visibleEvents = events.filter(
    (ev) => ev.triggerBarIndex >= visibleSlice.startIdx && ev.triggerBarIndex < visibleSlice.startIdx + visibleSlice.items.length
  );

  const hovered = hoveredIdx !== null ? visibleSlice.items[hoveredIdx] : visibleSlice.items[visibleSlice.items.length - 1];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="font-mono-num flex flex-wrap items-center gap-3 text-[#9298A5]" dir="ltr">
          <span className="font-semibold text-[#F4D675]">XAUUSD Liquidity Plot</span>
          {hovered && (
            <>
              <span>{hovered.utcIso.slice(0, 16).replace('T', ' ')}Z</span>
              <span>O {hovered.open.toFixed(2)}</span>
              <span>H {hovered.high.toFixed(2)}</span>
              <span>L {hovered.low.toFixed(2)}</span>
              <span>C {hovered.close.toFixed(2)}</span>
              <span>ATR {hovered.atr.toFixed(2)}</span>
              <span className="text-[#D4AF37]">{hovered.session}</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowEqLevels((v) => !v)}
            className={`rounded border px-2 py-1 text-[11px] whitespace-nowrap shrink-0 ${
              showEqLevels ? 'border-[#D4AF37] text-[#F4D675]' : 'border-[#292E38] text-[#9298A5]'
            }`}
          >
            EQH/EQL ({levels.filter((l) => l.levelType === 'EQH' || l.levelType === 'EQL').length})
          </button>
          <button
            type="button"
            onClick={() => setShowSwings((v) => !v)}
            className={`rounded border px-2 py-1 text-[11px] whitespace-nowrap shrink-0 ${
              showSwings ? 'border-[#20B486] text-[#20B486]' : 'border-[#292E38] text-[#9298A5]'
            }`}
          >
            BSL/SSL
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#0B0D12] p-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-[340px] w-full min-w-[680px]">
          {/* Horizontal grid + price scale */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const p = maxHigh - t * span;
            const y = yScale(p);
            return (
              <g key={t}>
                <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1D222D" strokeDasharray="3 3" />
                <text x={width - padR + 6} y={y + 3} fill="#7B8291" fontSize="10" fontFamily="monospace">
                  {p.toFixed(2)}
                </text>
              </g>
            );
          })}

          {/* Reference Levels */}
          {visibleLevels.map((lv) => {
            const relStart = Math.max(0, lv.availabilityBarIndex - visibleSlice.startIdx);
            const x1 = padL + relStart * stepX;
            const y = yScale(lv.price);
            const color =
              lv.levelType === 'EQH' || lv.levelType === 'BSL' || lv.levelType === 'PDH'
                ? '#E34D59'
                : lv.levelType === 'EQL' || lv.levelType === 'SSL' || lv.levelType === 'PDL'
                ? '#20B486'
                : '#D4AF37';
            return (
              <g key={lv.levelId}>
                <line
                  x1={x1}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke={color}
                  strokeWidth={lv.levelType === 'EQH' || lv.levelType === 'EQL' ? 1.4 : 0.9}
                  strokeDasharray={lv.levelType === 'EQH' || lv.levelType === 'EQL' ? '5 3' : '2 2'}
                  opacity={0.78}
                />
                <text x={width - padR - 4} y={y - 3} textAnchor="end" fill={color} fontSize="8.5" fontFamily="monospace">
                  {lv.levelType} {lv.price.toFixed(2)}
                </text>
              </g>
            );
          })}

          {/* Candlesticks */}
          {visibleSlice.items.map((c, idx) => {
            const cx = padL + idx * stepX + stepX / 2;
            const isUp = c.close >= c.open;
            const col = isUp ? '#20B486' : '#E34D59';
            const yH = yScale(c.high);
            const yL = yScale(c.low);
            const yO = yScale(c.open);
            const yC = yScale(c.close);
            const bodyTop = Math.min(yO, yC);
            const bodyH = Math.max(1.5, Math.abs(yC - yO));
            return (
              <g key={c.index} onMouseEnter={() => setHoveredIdx(idx)} className="cursor-crosshair">
                <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={col} strokeWidth={1.1} />
                <rect x={cx - candleW / 2} y={bodyTop} width={candleW} height={bodyH} fill={col} />
              </g>
            );
          })}

          {/* Event Markers */}
          {visibleEvents.map((ev) => {
            const relIdx = ev.triggerBarIndex - visibleSlice.startIdx;
            const cx = padL + relIdx * stepX + stepX / 2;
            const candle = visibleSlice.items[relIdx];
            if (!candle) return null;
            const isTop = ev.direction === 'BEARISH_SWEEP' || ev.direction === 'BULLISH_BREAKOUT';
            const cy = isTop ? yScale(candle.high) - 10 : yScale(candle.low) + 12;
            const fill =
              ev.eventCategory === 'FAILED_BREAKOUT'
                ? '#F2A93B'
                : ev.eventCategory === 'BREAKOUT'
                ? '#38BDF8'
                : ev.eventCategory === 'INTRABAR_AMBIGUOUS'
                ? '#A855F7'
                : '#F4D675';
            return (
              <g key={ev.eventId} onClick={() => onSelectEvent?.(ev)} className="cursor-pointer">
                <circle cx={cx} cy={cy} r={4.5} fill={fill} stroke="#08090D" strokeWidth={1} />
                <text x={cx} y={isTop ? cy - 6 : cy + 10} textAnchor="middle" fill={fill} fontSize="8" fontFamily="monospace">
                  {ev.eventCategory === 'FAILED_BREAKOUT' ? 'FB' : ev.eventCategory === 'BREAKOUT' ? 'BO' : ev.eventCategory === 'INTRABAR_AMBIGUOUS' ? 'AMB' : 'SW'}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
