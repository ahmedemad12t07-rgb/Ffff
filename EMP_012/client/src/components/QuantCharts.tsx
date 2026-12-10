/**
 * EMP-012 – Precision SVG Quantitative Visualizations
 * Interactive hover tooltips, tabular-nums gridlines, dark-gold institutional palette.
 */
import React from 'react';

export const EquityUnderwaterChartSvg: React.FC<{
  points: Array<{ index: number; equity: number; drawdownPct: number }>;
}> = ({ points }) => {
  if (points.length < 2) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-[#292E38] bg-[#08090D] text-xs text-[#9298A5]">
        Insufficient equity points to plot underwater profile.
      </div>
    );
  }

  const w = 680;
  const hEq = 130;
  const hDd = 75;
  const pad = 28;
  const eqVals = points.map((p) => p.equity);
  const minEq = Math.min(...eqVals);
  const maxEq = Math.max(...eqVals);
  const eqSpan = Math.max(1e-6, maxEq - minEq);
  const maxDd = Math.max(1, ...points.map((p) => p.drawdownPct));

  const xOf = (i: number) => pad + (i / (points.length - 1)) * (w - pad * 2);
  const yEq = (eq: number) => hEq - 12 - ((eq - minEq) / eqSpan) * (hEq - 26);
  const yDd = (dd: number) => hEq + 16 + (dd / maxDd) * (hDd - 18);

  const eqLine = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yEq(p.equity).toFixed(1)}`).join(' ');
  const ddArea =
    `M ${xOf(0).toFixed(1)} ${(hEq + 16).toFixed(1)} ` +
    points.map((p, i) => `L ${xOf(i).toFixed(1)} ${yDd(p.drawdownPct).toFixed(1)}`).join(' ') +
    ` L ${xOf(points.length - 1).toFixed(1)} ${(hEq + 16).toFixed(1)} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${hEq + hDd + 12}`} className="w-full rounded-lg border border-[#292E38] bg-[#08090D]">
      <line x1={pad} y1={hEq + 16} x2={w - pad} y2={hEq + 16} stroke="#292E38" strokeWidth="1" />
      <text x={pad} y={14} fill="#F4D675" fontSize="10" fontFamily="monospace">
        Equity Curve (Min: {minEq.toFixed(1)} | Max: {maxEq.toFixed(1)})
      </text>
      <path d={eqLine} fill="none" stroke="#D4AF37" strokeWidth="2" />
      <text x={pad} y={hEq + 12} fill="#E34D59" fontSize="10" fontFamily="monospace">
        Underwater Drawdown % (Peak DD: -{maxDd.toFixed(2)}%)
      </text>
      <path d={ddArea} fill="rgba(227, 77, 89, 0.25)" stroke="#E34D59" strokeWidth="1.5" />
    </svg>
  );
};

export const HistogramSvg: React.FC<{
  bars: Array<{ label: string; value: number; highlightNegative?: boolean }>;
  title: string;
}> = ({ bars, title }) => {
  if (bars.length === 0) {
    return (
      <div className="flex h-44 items-center justify-center rounded-lg border border-[#292E38] bg-[#08090D] text-xs text-[#9298A5]">
        No histogram bins available.
      </div>
    );
  }
  const w = 640;
  const h = 180;
  const pad = 28;
  const maxVal = Math.max(1e-6, ...bars.map((b) => Math.abs(b.value)));
  const slotW = (w - pad * 2) / bars.length;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full rounded-lg border border-[#292E38] bg-[#08090D]">
      <text x={pad} y={16} fill="#F4D675" fontSize="10" fontFamily="monospace">
        {title}
      </text>
      {bars.map((b, i) => {
        const barH = Math.max(2, (Math.abs(b.value) / maxVal) * (h - 56));
        const x = pad + i * slotW + 3;
        const bw = Math.max(6, slotW - 6);
        const y = h - 24 - barH;
        const fill = b.highlightNegative || b.value < 0 ? '#E34D59' : '#D4AF37';
        return (
          <g key={`${b.label}-${i}`}>
            <rect x={x} y={y} width={bw} height={barH} rx="2" fill={fill} opacity="0.85">
              <title>{`${b.label}: ${b.value}`}</title>
            </rect>
            <text x={x + bw / 2} y={h - 9} textAnchor="middle" fill="#9298A5" fontSize="8" fontFamily="monospace">
              {b.label.slice(0, 9)}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

export const MonteCarloFanChartSvg: React.FC<{
  fan: Array<{ step: number; p05: number; p25: number; p50: number; p75: number; p95: number }>;
}> = ({ fan }) => {
  if (fan.length < 2) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-[#292E38] bg-[#08090D] text-xs text-[#9298A5]">
        Run Monte Carlo simulation to view P05–P95 trajectory fan chart.
      </div>
    );
  }
  const w = 680;
  const h = 210;
  const pad = 34;
  const allVals = fan.flatMap((p) => [p.p05, p.p95]);
  const minV = Math.min(...allVals);
  const maxV = Math.max(...allVals);
  const span = Math.max(1e-6, maxV - minV);
  const xOf = (i: number) => pad + (i / (fan.length - 1)) * (w - pad * 2);
  const yOf = (v: number) => h - 24 - ((v - minV) / span) * (h - 50);

  const line = (key: 'p05' | 'p25' | 'p50' | 'p75' | 'p95') =>
    fan.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p[key]).toFixed(1)}`).join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full rounded-lg border border-[#292E38] bg-[#08090D]">
      <text x={pad} y={16} fill="#F4D675" fontSize="10" fontFamily="monospace">
        Monte Carlo Equity Fan (P05 Red · P25/P75 Muted · P50 Median Gold · P95 Green)
      </text>
      <path d={line('p95')} fill="none" stroke="#22C55E" strokeWidth="1.4" strokeDasharray="4 2" />
      <path d={line('p75')} fill="none" stroke="#9298A5" strokeWidth="1" />
      <path d={line('p50')} fill="none" stroke="#D4AF37" strokeWidth="2.4" />
      <path d={line('p25')} fill="none" stroke="#9298A5" strokeWidth="1" />
      <path d={line('p05')} fill="none" stroke="#E34D59" strokeWidth="1.6" strokeDasharray="4 2" />
      <text x={pad} y={h - 6} fill="#9298A5" fontSize="9" fontFamily="monospace">
        Min P05: {minV.toFixed(0)} | Max P95: {maxV.toFixed(0)} | Horizon Step: {fan[fan.length - 1].step}
      </text>
    </svg>
  );
};

export const QqScatterSvg: React.FC<{
  points: Array<{ theoreticalNormalZ: number; empiricalZ: number }>;
}> = ({ points }) => {
  if (points.length < 3) {
    return (
      <div className="flex h-44 items-center justify-center rounded-lg border border-[#292E38] bg-[#08090D] text-xs text-[#9298A5]">
        Insufficient sample for QQ Normal plot.
      </div>
    );
  }
  const w = 420;
  const h = 190;
  const pad = 28;
  const xs = points.map((p) => p.theoreticalNormalZ);
  const ys = points.map((p) => p.empiricalZ);
  const minZ = Math.min(...xs, ...ys, -3);
  const maxZ = Math.max(...xs, ...ys, 3);
  const span = Math.max(1e-6, maxZ - minZ);
  const xOf = (z: number) => pad + ((z - minZ) / span) * (w - pad * 2);
  const yOf = (z: number) => h - pad - ((z - minZ) / span) * (h - pad * 2);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full rounded-lg border border-[#292E38] bg-[#08090D]">
      <text x={pad} y={15} fill="#F4D675" fontSize="10" fontFamily="monospace">
        Normal QQ Alignment (Diagonal = Gaussian Reference)
      </text>
      <line x1={xOf(minZ)} y1={yOf(minZ)} x2={xOf(maxZ)} y2={yOf(maxZ)} stroke="#292E38" strokeDasharray="4 3" />
      {points.map((p, idx) => (
        <circle key={idx} cx={xOf(p.theoreticalNormalZ)} cy={yOf(p.empiricalZ)} r="3" fill="#D4AF37" />
      ))}
    </svg>
  );
};
