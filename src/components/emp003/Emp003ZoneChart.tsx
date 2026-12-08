import React, { useMemo, useState } from 'react';
import type { Emp003CandleUi, Emp003ZoneParsed } from './emp003Types';

interface Emp003ZoneChartProps {
  candles: Emp003CandleUi[];
  zones: Emp003ZoneParsed[];
  selectedZoneId?: string | null;
  onSelectZone?: (zoneId: string) => void;
}

function isSupply(type: string): boolean {
  return type === 'RESISTANCE' || type === 'SUPPLY_RBD' || type === 'SUPPLY_DBD';
}

export const Emp003ZoneChart: React.FC<Emp003ZoneChartProps> = ({
  candles,
  zones,
  selectedZoneId,
  onSelectZone,
}) => {
  const [visibleBars, setVisibleBars] = useState(90);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showInvalidation, setShowInvalidation] = useState(true);
  const [showInvalidatedZones, setShowInvalidatedZones] = useState(false);

  const slicedCandles = useMemo(() => {
    if (candles.length <= visibleBars) return candles;
    return candles.slice(candles.length - visibleBars);
  }, [candles, visibleBars]);

  const activeZones = useMemo(() => {
    return zones
      .filter((z) => z.lifecycle_state !== 'REJECTED_CANDIDATE' && z.lifecycle_state !== 'MERGED_INTO_CLUSTER')
      .filter((z) => showInvalidatedZones || z.lifecycle_state !== 'INVALIDATED')
      .slice(0, 18);
  }, [zones, showInvalidatedZones]);

  if (slicedCandles.length === 0) {
    return (
      <div className="flex h-72 items-center justify-center rounded-xl border border-[#292E38] bg-[#0B0D12] text-xs text-[#9298A5]">
        لا توجد شموع محملة للرسم البياني — اختر مجموعة بيانات أو أنشئ عينة بحثية أولاً.
      </div>
    );
  }

  const width = 920;
  const height = 380;
  const padL = 16;
  const padR = 72;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let minP = Math.min(...slicedCandles.map((c) => c.low));
  let maxP = Math.max(...slicedCandles.map((c) => c.high));
  for (const z of activeZones) {
    if (z.lower_boundary >= minP * 0.96 && z.upper_boundary <= maxP * 1.04) {
      minP = Math.min(minP, z.lower_boundary, showInvalidation ? z.invalidation_boundary : z.lower_boundary);
      maxP = Math.max(maxP, z.upper_boundary, showInvalidation ? z.invalidation_boundary : z.upper_boundary);
    }
  }
  const rangeP = Math.max(1, maxP - minP);
  const pMin = minP - rangeP * 0.06;
  const pMax = maxP + rangeP * 0.06;

  const yOf = (price: number) => padT + ((pMax - price) / (pMax - pMin)) * plotH;
  const barStep = plotW / Math.max(1, slicedCandles.length);
  const candleW = Math.max(2, Math.min(9, barStep * 0.65));

  const gridPrices = Array.from({ length: 5 }, (_, i) => pMin + ((pMax - pMin) * i) / 4);
  const hovered = hoverIdx !== null ? slicedCandles[hoverIdx] : slicedCandles[slicedCandles.length - 1];

  return (
    <div className="rounded-xl border border-[#292E38] bg-[#0B0D12] p-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-en font-bold text-[#F4D675]">XAUUSD ZONE OVERLAY</span>
          <span className="font-mono-num text-[#9298A5]" dir="ltr">
            O:{hovered.open.toFixed(2)} H:{hovered.high.toFixed(2)} L:{hovered.low.toFixed(2)} C:{hovered.close.toFixed(2)}
            {hovered.atr_14 ? ` · ATR14:${hovered.atr_14.toFixed(2)}` : ' · ATR14:NULL'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-[11px] text-[#9298A5]">
            <input
              type="checkbox"
              checked={showInvalidation}
              onChange={(e) => setShowInvalidation(e.target.checked)}
              className="accent-[#D4AF37]"
            />
            حدود الإبطال
          </label>
          <label className="flex items-center gap-1.5 text-[11px] text-[#9298A5]">
            <input
              type="checkbox"
              checked={showInvalidatedZones}
              onChange={(e) => setShowInvalidatedZones(e.target.checked)}
              className="accent-[#D4AF37]"
            />
            المناطق المبطلة
          </label>
          <div className="flex items-center gap-2 text-[11px] text-[#9298A5]">
            <span>الشموع: {slicedCandles.length}</span>
            <input
              type="range"
              min={30}
              max={Math.max(30, candles.length)}
              value={visibleBars}
              onChange={(e) => setVisibleBars(Number(e.target.value))}
              className="w-24 accent-[#D4AF37]"
            />
          </div>
        </div>
      </div>

      <div dir="ltr">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-[360px] w-full select-none">
        {/* Horizontal Price Grid */}
        {gridPrices.map((gp, i) => {
          const y = yOf(gp);
          return (
            <g key={i}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#1D222C" strokeDasharray="3 3" strokeWidth="1" />
              <text x={width - padR + 6} y={y + 3} fill="#9298A5" fontSize="10" fontFamily="monospace">
                {gp.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* Zones Overlay */}
        {activeZones.map((z) => {
          const yTop = yOf(z.upper_boundary);
          const yBot = yOf(z.lower_boundary);
          const yMid = yOf(z.midpoint);
          const yInv = yOf(z.invalidation_boundary);
          const sup = isSupply(z.type);
          const isSelected = selectedZoneId === z.zone_id;
          const isInv = z.lifecycle_state === 'INVALIDATED';
          const fill = isInv
            ? 'rgba(146,152,165,0.10)'
            : z.contextual_only
              ? 'rgba(212,175,55,0.12)'
              : sup
                ? 'rgba(227,77,89,0.18)'
                : 'rgba(39,179,118,0.18)';
          const stroke = isInv ? '#6E7480' : z.contextual_only ? '#D4AF37' : sup ? '#E34D59' : '#27B376';

          const knownMs = Date.parse(z.known_at_time);
          let startIdx = slicedCandles.findIndex((c) => Date.parse(c.candle_close_time) >= knownMs);
          if (startIdx < 0) startIdx = 0;
          const xStart = padL + startIdx * barStep;
          const zW = Math.max(12, width - padR - xStart);

          return (
            <g
              key={z.zone_id}
              onClick={() => onSelectZone?.(z.zone_id)}
              className="cursor-pointer"
            >
              <rect
                x={xStart}
                y={Math.min(yTop, yBot)}
                width={zW}
                height={Math.max(4, Math.abs(yBot - yTop))}
                fill={fill}
                stroke={stroke}
                strokeWidth={isSelected ? 1.8 : 0.8}
                strokeDasharray={isInv ? '4 3' : undefined}
              />
              {/* Midpoint dashed line */}
              <line
                x1={xStart}
                x2={width - padR}
                y1={yMid}
                y2={yMid}
                stroke={stroke}
                strokeWidth={0.7}
                strokeDasharray="2 3"
                opacity={0.75}
              />
              {/* Invalidation line */}
              {showInvalidation && !isInv && (
                <line
                  x1={xStart}
                  x2={width - padR}
                  y1={yInv}
                  y2={yInv}
                  stroke="#F4D675"
                  strokeWidth={0.6}
                  strokeDasharray="4 4"
                  opacity={0.55}
                />
              )}
              <text x={xStart + 4} y={Math.min(yTop, yBot) + 10} fill={stroke} fontSize="9" fontWeight="bold" fontFamily="monospace">
                {z.type} ({z.lifecycle_state}) [{z.lower_boundary.toFixed(1)}-{z.upper_boundary.toFixed(1)}]
              </text>
            </g>
          );
        })}

        {/* Candlesticks */}
        {slicedCandles.map((c, idx) => {
          const cx = padL + idx * barStep + barStep / 2;
          const bull = c.close >= c.open;
          const col = c.data_status === 'PROVISIONAL' ? '#F4D675' : bull ? '#27B376' : '#E34D59';
          const yH = yOf(c.high);
          const yL = yOf(c.low);
          const yO = yOf(c.open);
          const yC = yOf(c.close);
          const bodyTop = Math.min(yO, yC);
          const bodyH = Math.max(1.5, Math.abs(yC - yO));

          return (
            <g key={c.candle_id} onMouseEnter={() => setHoverIdx(idx)}>
              <line x1={cx} x2={cx} y1={yH} y2={yL} stroke={col} strokeWidth="1" />
              <rect
                x={cx - candleW / 2}
                y={bodyTop}
                width={candleW}
                height={bodyH}
                fill={col}
                opacity={hoverIdx === idx ? 1 : 0.88}
              />
            </g>
          );
        })}
      </svg>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-4 text-[10px] text-[#9298A5]">
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[#27B376]" /> الطلب / الدعم</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[#E34D59]" /> العرض / المقاومة</span>
        <span className="inline-flex items-center gap-1"><span className="h-0.5 w-4 bg-[#F4D675]" /> حد الإبطال (Alpha × ATR14)</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[#6E7480]" /> منطقة مبطلة (محفوظة تاريخياً)</span>
      </div>
    </div>
  );
};
