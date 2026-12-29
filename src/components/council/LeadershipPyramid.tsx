import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Calculator,
  CandlestickChart,
  Compass,
  Crown,
  Database,
  ExternalLink,
  FileSearch,
  FlaskConical,
  Gauge,
  GitCompare,
  Globe2,
  Layers,
  Newspaper,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import royalPalaceHallImg from '../../assets/images/royal_palace_hall_1798534948360.jpg';
import type { AgentRecord, NavPageId } from '../../types';
import { CouncilHallCanvas } from './CouncilHallCanvas';
import { playMindSelectSound } from './councilAudio';
import {
  DEMO_XAU_CANDLES,
  getGlobalGoldSessions,
  getStatusInfo,
  MIND_META,
  type CouncilDashboardData,
  type MindMeta,
  type VisualMode,
} from './councilTypes';

interface LeadershipPyramidProps {
  data: CouncilDashboardData;
  ownerName: string;
  mode: VisualMode;
  muted: boolean;
  alertActive: boolean;
  onNavigate?: (page: NavPageId) => void;
}

const ICON_MAP: Record<MindMeta['iconKey'], React.ComponentType<{ className?: string }>> = {
  crown: Crown,
  compass: Compass,
  git: GitCompare,
  shield: ShieldAlert,
  audit: ShieldCheck,
  structure: CandlestickChart,
  liquidity: Layers,
  volatility: Activity,
  news: Newspaper,
  hypothesis: BookOpen,
  scanner: FileSearch,
  backtest: BarChart3,
  stress: FlaskConical,
  equity: Gauge,
  sizing: Calculator,
  hardstop: ShieldOff,
  memory: Database,
  feed: Wifi,
  compliance: Scale,
  qa: Sparkles,
};

const AGENT_TO_PAGE: Record<string, NavPageId> = {
  'CEO-001': 'ceo',
  'MGR-001': 'mgr1',
  'MGR-002': 'mgr2',
  'MGR-003': 'mgr3',
  'MGR-004': 'mgr4',
  'EMP-001': 'emp001',
  'EMP-002': 'emp002',
  'EMP-003': 'emp003',
  'EMP-004': 'emp004',
  'EMP-005': 'emp005',
  'EMP-006': 'emp006',
  'EMP-007': 'emp007',
  'EMP-008': 'emp008',
  'EMP-009': 'emp009',
  'EMP-010': 'emp010',
  'EMP-011': 'emp011',
  'EMP-012': 'emp012',
  'EMP-013': 'emp013',
  'EMP-014': 'emp014',
  'EMP-015': 'emp015',
};

const DIRECTOR_ORDER = ['MGR-001', 'MGR-002', 'MGR-003', 'MGR-004'];

function parseResponsibilities(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function buildSparklinePath(values: number[], width: number, height: number): { line: string; area: string; lastX: number; lastY: number; isUp: boolean } {
  if (values.length < 2) {
    return { line: '', area: '', lastX: width, lastY: height / 2, isUp: true };
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(0.01, max - min);
  const padY = 6;
  const usableH = height - padY * 2;
  const points = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * width;
    const y = padY + (1 - (v - min) / span) * usableH;
    return { x, y };
  });
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L ${width.toFixed(1)} ${height.toFixed(1)} L 0 ${height.toFixed(1)} Z`;
  const last = points[points.length - 1];
  return {
    line,
    area,
    lastX: last.x,
    lastY: last.y,
    isUp: values[values.length - 1] >= values[0],
  };
}

export const LeadershipPyramid: React.FC<LeadershipPyramidProps> = ({
  data,
  ownerName,
  mode,
  muted,
  alertActive,
  onNavigate,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const isPrestige = mode === 'prestige';

  const agentMap = useMemo(() => {
    const map = new Map<string, AgentRecord>();
    data.agents.forEach((a) => map.set(a.id, a));
    return map;
  }, [data.agents]);

  const ceoAgent = agentMap.get('CEO-001');
  const directors = DIRECTOR_ORDER.map((id) => agentMap.get(id)).filter((a): a is AgentRecord => Boolean(a));
  const employees = useMemo(() => {
    return Array.from({ length: 15 }, (_, i) => {
      const id = `EMP-${String(i + 1).padStart(3, '0')}`;
      return agentMap.get(id);
    }).filter((a): a is AgentRecord => Boolean(a));
  }, [agentMap]);

  const selectedAgent = selectedId ? agentMap.get(selectedId) ?? null : null;
  const selectedMeta = selectedId ? MIND_META[selectedId] ?? null : null;

  const sessions = useMemo(() => getGlobalGoldSessions(), []);

  // Sparkline series (real candles or explicitly labeled demo fallback)
  const closeSeries = useMemo(() => {
    if (data.candles.length >= 8) {
      return data.candles.slice(-32).map((b) => b.close);
    }
    return DEMO_XAU_CANDLES;
  }, [data.candles]);
  const chartIsDemo = data.candles.length < 8 || data.candlesIsDemo;
  const spark = useMemo(() => buildSparklinePath(closeSeries, 220, 56), [closeSeries]);

  const ddPct = Math.max(0, data.currentDrawdownPct);
  const ddRatio = Math.min(1, data.maxDailyDdPct > 0 ? ddPct / data.maxDailyDdPct : 0);

  // Desktop SVG coordinates (normalized 1000 x 560) for crisp pulsing light threads
  const directorCoords: Record<string, { x: number; y: number }> = {
    'MGR-001': { x: 840, y: 218 },
    'MGR-002': { x: 615, y: 238 },
    'MGR-003': { x: 385, y: 238 },
    'MGR-004': { x: 160, y: 218 },
  };
  const ceoCoord = { x: 500, y: 82 };

  const employeeCoords = useMemo(() => {
    const out: Record<string, { x: number; y: number }> = {};
    const total = employees.length;
    employees.forEach((emp, i) => {
      const t = total > 1 ? i / (total - 1) : 0.5;
      // Right-to-left wide symmetrical arc (index 0 at far right, index 14 at far left)
      const x = 945 - t * 890;
      const arcOffset = Math.pow((t - 0.5) * 2, 2); // 0 at center, 1 at wings
      const y = 415 - arcOffset * 58;
      out[emp.id] = { x, y };
    });
    return out;
  }, [employees]);

  const handleSelectMind = (id: string) => {
    setSelectedId((prev) => (prev === id ? null : id));
    playMindSelectSound(muted, id === 'CEO-001' || id.startsWith('MGR-'));
  };

  // Orb pulse duration accelerates with market volatility
  const pulseDurationSec = Math.max(1.1, Math.min(3.4, 2.9 - data.volatilityPct * 0.55));
  const selectedFocusOffset = selectedId
    ? selectedId === 'CEO-001'
      ? { scale: 1.04, y: 12 }
      : selectedId.startsWith('MGR-')
        ? { scale: 1.03, y: 4 }
        : { scale: 1.02, y: -6 }
    : { scale: 1, y: 0 };

  return (
    <section
      aria-label="هرم القيادة — مجلس العقول العشرين"
      className={`relative overflow-hidden rounded-3xl border transition-colors duration-500 ${
        alertActive
          ? 'border-[#E34D59]/60 shadow-[0_0_60px_rgba(227,77,89,0.2)]'
          : 'border-[#D4AF37]/30 shadow-[0_20px_70px_rgba(0,0,0,0.65)]'
      }`}
    >
      {/* Royal Obsidian-Gold Marble Hall Backdrop */}
      <img
        src={royalPalaceHallImg}
        alt=""
        referrerPolicy="no-referrer"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-50 brightness-[0.72]"
      />
      {/* Deep Celestial Navy + Marble Reflection Veil */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 transition-colors duration-700 ${
          alertActive
            ? 'bg-[radial-gradient(ellipse_at_top,rgba(120,20,30,0.48)_0%,rgba(12,8,14,0.88)_55%,#07060A_100%)]'
            : 'bg-[radial-gradient(ellipse_at_top,rgba(18,28,54,0.52)_0%,rgba(8,10,16,0.86)_52%,#06070B_100%)]'
        }`}
      />

      {/* Celestial Star Dome + Gold Dust Canvas */}
      <CouncilHallCanvas
        mode={mode}
        volatilityPct={data.volatilityPct}
        alertActive={alertActive}
      />

      {/* Main Hall Interactive Layer */}
      <div className="relative z-10 px-4 pt-6 pb-5 sm:px-8 sm:pt-8 sm:pb-6">
        {/* Quiet Hall Heading */}
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-[#D4AF37]/15 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#D4AF37]">
              <span>هرم القيادة الملكي</span>
              <span className="text-[#9298A5]">·</span>
              <span className="text-[#9298A5]">
                {data.agentsIsDemo ? 'بيانات تجريبية مؤقتة' : 'مربوط بسجل العقول الفعلي'}
              </span>
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#F5F5F5] sm:text-2xl">
              قاعة العقول العشرين
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#C4C9D4]">
            <span>انقر أي عقل للتكبير وعرض التقرير</span>
            {data.riskHalted && (
              <span className="font-bold text-[#FF8C95]">تنبيه: الإيقاف الطارئ نشط</span>
            )}
          </div>
        </div>

        {/* ============================================================
            DESKTOP ROYAL STAGE (with exact SVG light-thread geometry)
            ============================================================ */}
        <motion.div
          animate={isPrestige ? selectedFocusOffset : { scale: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          className="relative mx-auto hidden h-[520px] w-full max-w-[1160px] lg:block"
        >
          {/* Animated SVG Information Threads: Employee → Director → CEO */}
          <svg
            viewBox="0 0 1000 560"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <defs>
              <linearGradient id="goldThreadGrad" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor={alertActive ? '#E34D59' : '#D4AF37'} stopOpacity="0.16" />
                <stop offset="100%" stopColor={alertActive ? '#FF9BA3' : '#F4D675'} stopOpacity="0.72" />
              </linearGradient>
            </defs>

            {/* Reflective marble arch rings beneath pyramid */}
            <ellipse
              cx="500"
              cy="430"
              rx="455"
              ry="74"
              fill="none"
              stroke={alertActive ? 'rgba(227,77,89,0.22)' : 'rgba(212,175,55,0.16)'}
              strokeWidth="1"
            />
            <ellipse
              cx="500"
              cy="430"
              rx="290"
              ry="42"
              fill="none"
              stroke={alertActive ? 'rgba(227,77,89,0.14)' : 'rgba(212,175,55,0.12)'}
              strokeWidth="1"
              strokeDasharray="4 6"
            />

            {/* Director → CEO pulsing light threads */}
            {directors.map((dir) => {
              const from = directorCoords[dir.id];
              if (!from) return null;
              const isHighlighted =
                selectedId === 'CEO-001' ||
                selectedId === dir.id ||
                agentMap.get(selectedId ?? '')?.supervisor_id === dir.id;
              const midX = (from.x + ceoCoord.x) / 2;
              const d = `M ${from.x} ${from.y} Q ${midX} ${from.y - 68} ${ceoCoord.x} ${ceoCoord.y}`;
              return (
                <g key={`link-${dir.id}`}>
                  <path
                    d={d}
                    fill="none"
                    stroke={alertActive ? 'rgba(227,77,89,0.34)' : isHighlighted ? 'rgba(244,214,117,0.85)' : 'rgba(212,175,55,0.28)'}
                    strokeWidth={isHighlighted ? '2.2' : '1.4'}
                  />
                  {isPrestige && (
                    <path
                      d={d}
                      fill="none"
                      stroke={alertActive ? '#FF9BA3' : '#F4D675'}
                      strokeWidth={isHighlighted ? '2.6' : '1.7'}
                      strokeDasharray="10 80"
                      className="council-flow-line"
                    />
                  )}
                </g>
              );
            })}

            {/* Employee → Director pulsing light threads */}
            {employees.map((emp) => {
              const from = employeeCoords[emp.id];
              const supId = emp.supervisor_id ?? 'MGR-001';
              const to = directorCoords[supId];
              if (!from || !to) return null;
              const isHighlighted = selectedId === emp.id || selectedId === supId;
              const meta = MIND_META[emp.id];
              const d = `M ${from.x} ${from.y} C ${from.x} ${(from.y + to.y) / 2 + 25}, ${to.x} ${(from.y + to.y) / 2 - 20}, ${to.x} ${to.y}`;
              return (
                <g key={`link-${emp.id}`}>
                  <path
                    d={d}
                    fill="none"
                    stroke={isHighlighted ? (meta?.accent ?? '#F4D675') : 'url(#goldThreadGrad)'}
                    strokeOpacity={isHighlighted ? 0.9 : 0.34}
                    strokeWidth={isHighlighted ? '1.8' : '0.95'}
                  />
                  {isPrestige && (
                    <path
                      d={d}
                      fill="none"
                      stroke={alertActive ? '#FF9BA3' : meta?.accent ?? '#F4D675'}
                      strokeWidth={isHighlighted ? '2.2' : '1.1'}
                      strokeDasharray="7 95"
                      className="council-flow-line-slow"
                    />
                  )}
                </g>
              );
            })}
          </svg>

          {/* ── 1. CEO Elevated Platform ── */}
          {ceoAgent && (
            <button
              type="button"
              onClick={() => handleSelectMind('CEO-001')}
              style={{ left: '50%', top: '14.5%' }}
              className="group absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer focus-visible:outline-none"
              aria-label="العقل الرئيس CEO-001"
            >
              {/* Aura & Rotating Golden Rings */}
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute -inset-7 rounded-full ${
                  alertActive
                    ? 'bg-[radial-gradient(circle,rgba(227,77,89,0.42)_0%,transparent_70%)]'
                    : 'bg-[radial-gradient(circle,rgba(244,214,117,0.34)_0%,transparent_70%)]'
                }`}
              />
              <svg
                aria-hidden="true"
                viewBox="0 0 140 140"
                className={`pointer-events-none absolute -inset-7 h-[calc(100%+56px)] w-[calc(100%+56px)] ${
                  isPrestige ? 'council-spin-slow' : ''
                }`}
              >
                <circle
                  cx="70"
                  cy="70"
                  r="64"
                  fill="none"
                  stroke={alertActive ? 'rgba(227,77,89,0.5)' : 'rgba(244,214,117,0.45)'}
                  strokeWidth="1"
                  strokeDasharray="18 10 4 10"
                />
                <circle
                  cx="70"
                  cy="70"
                  r="56"
                  fill="none"
                  stroke={alertActive ? 'rgba(255,155,163,0.3)' : 'rgba(212,175,55,0.28)'}
                  strokeWidth="1"
                />
              </svg>

              <div
                className={`relative flex h-24 w-24 flex-col items-center justify-center rounded-full border-2 bg-gradient-to-b from-[#1E1A11] via-[#11131B] to-[#08090D] shadow-[0_14px_45px_rgba(212,175,55,0.35)] transition-transform duration-300 group-hover:scale-105 ${
                  selectedId === 'CEO-001'
                    ? 'border-[#F4D675] ring-4 ring-[#F4D675]/25'
                    : alertActive
                      ? 'border-[#E34D59]'
                      : 'border-[#D4AF37]/80'
                }`}
              >
                <Crown className={`h-7 w-7 ${alertActive ? 'text-[#FF9BA3]' : 'text-[#F4D675]'}`} />
                <span className="mt-1 text-[11px] font-bold text-[#F5F5F5]">العقل الرئيس</span>
                <span className="font-en text-[10px] font-semibold tracking-wider text-[#D4AF37]">
                  CEO-001
                </span>
              </div>
            </button>
          )}

          {/* ── 2. Four Directors on Illuminated Pillars ── */}
          {directors.map((dir) => {
            const pos = directorCoords[dir.id];
            const meta = MIND_META[dir.id];
            const Icon = meta ? ICON_MAP[meta.iconKey] : Compass;
            const isSel = selectedId === dir.id;
            const st = getStatusInfo(dir.status);
            return (
              <button
                key={dir.id}
                type="button"
                onClick={() => handleSelectMind(dir.id)}
                style={{
                  left: `${(pos.x / 1000) * 100}%`,
                  top: `${(pos.y / 560) * 100}%`,
                }}
                className="group absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer focus-visible:outline-none"
              >
                {/* Vertical Illuminated Pillar Shaft beneath Director */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-full left-1/2 h-14 w-12 -translate-x-1/2 bg-gradient-to-b from-[#D4AF37]/18 via-[#D4AF37]/5 to-transparent"
                />
                <div
                  className={`relative flex w-40 flex-col items-center rounded-2xl border bg-[#0E1119]/92 px-3 py-3 text-center backdrop-blur-md transition-all duration-300 group-hover:-translate-y-1 ${
                    isSel
                      ? 'border-[#F4D675] shadow-[0_0_28px_rgba(244,214,117,0.3)]'
                      : 'border-[#D4AF37]/35 shadow-[0_12px_32px_rgba(0,0,0,0.5)] hover:border-[#D4AF37]/75'
                  }`}
                >
                  <div
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10"
                    style={{ backgroundColor: `${meta?.accent ?? '#D4AF37'}1A`, color: meta?.accent ?? '#F4D675' }}
                  >
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="mt-2 text-xs font-bold text-[#F5F5F5]">{meta?.shortLabel ?? dir.name_ar}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                    <span className="font-en text-[#9298A5]">{dir.id}</span>
                    <span className="text-[#545B6B]">·</span>
                    <span style={{ color: st.color }}>{st.label}</span>
                  </div>
                </div>
              </button>
            );
          })}

          {/* ── 3. Fifteen Employees in a Wide Arc ── */}
          {employees.map((emp) => {
            const pos = employeeCoords[emp.id];
            const meta = MIND_META[emp.id];
            const Icon = meta ? ICON_MAP[meta.iconKey] : Activity;
            const isSel = selectedId === emp.id;
            const isSubOfSel = selectedId && emp.supervisor_id === selectedId;
            return (
              <button
                key={emp.id}
                type="button"
                onClick={() => handleSelectMind(emp.id)}
                title={`${emp.id} — ${emp.name_ar}`}
                style={{
                  left: `${(pos.x / 1000) * 100}%`,
                  top: `${(pos.y / 560) * 100}%`,
                }}
                className="group absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer focus-visible:outline-none"
              >
                <div
                  className={`flex h-12 w-12 items-center justify-center rounded-2xl border bg-[#0D1018]/92 transition-all duration-200 group-hover:scale-110 ${
                    isSel
                      ? 'scale-115 border-[#F4D675] shadow-[0_0_24px_rgba(244,214,117,0.45)]'
                      : isSubOfSel
                        ? 'border-[#F4D675]/65'
                        : 'border-white/12 hover:border-[#D4AF37]/60'
                  }`}
                  style={{
                    color: meta?.accent ?? '#D4AF37',
                    boxShadow: isSel ? `0 0 22px ${meta?.accent ?? '#D4AF37'}55` : undefined,
                  }}
                >
                  <Icon className="h-5 w-5" />
                </div>
                <div className="pointer-events-none mt-1.5 text-center">
                  <div className="font-en text-[10px] font-semibold tracking-tight text-[#C7CCD6]">
                    {emp.id.replace('EMP-', '')}
                  </div>
                  <div className="hidden max-w-[66px] truncate text-[10px] text-[#9298A5] xl:block">
                    {meta?.shortLabel}
                  </div>
                </div>
              </button>
            );
          })}

          {/* ── 4. Owner's Throne at the Front of the Hall ── */}
          <div
            style={{ left: '50%', bottom: '18px' }}
            className="absolute -translate-x-1/2 text-center"
          >
            <div className="flex items-center gap-3 rounded-2xl border border-[#F4D675]/45 bg-gradient-to-t from-[#19150C]/95 to-[#0D1018]/90 px-5 py-2.5 shadow-[0_8px_36px_rgba(212,175,55,0.25)] backdrop-blur-md">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#F4D675]/50 bg-[#D4AF37]/15 text-[#F4D675]">
                <Crown className="h-4 w-4" />
              </div>
              <div className="text-right">
                <div className="text-[11px] font-semibold text-[#D4AF37]">مقعد المالك</div>
                <div className="text-xs font-bold text-[#F5F5F5]">{ownerName}</div>
              </div>
            </div>
          </div>
        </motion.div>

        {/* ============================================================
            MOBILE & TABLET RESPONSIVE PYRAMID
            ============================================================ */}
        <div className="space-y-5 lg:hidden">
          {/* CEO */}
          {ceoAgent && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => handleSelectMind('CEO-001')}
                className={`flex w-full max-w-xs items-center gap-4 rounded-2xl border px-4 py-4 text-right transition-colors ${
                  selectedId === 'CEO-001'
                    ? 'border-[#F4D675] bg-[#18150E]/95'
                    : 'border-[#D4AF37]/50 bg-[#0E1119]/92'
                }`}
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[#F4D675]/60 bg-[#D4AF37]/15 text-[#F4D675]">
                  <Crown className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-[#F5F5F5]">العقل الرئيس</div>
                  <div className="mt-0.5 text-[11px] text-[#9298A5]">
                    CEO-001 · {getStatusInfo(ceoAgent.status).label}
                  </div>
                </div>
              </button>
            </div>
          )}

          {/* 4 Directors */}
          <div className="grid grid-cols-2 gap-3">
            {directors.map((dir) => {
              const meta = MIND_META[dir.id];
              const Icon = meta ? ICON_MAP[meta.iconKey] : Compass;
              const st = getStatusInfo(dir.status);
              return (
                <button
                  key={dir.id}
                  type="button"
                  onClick={() => handleSelectMind(dir.id)}
                  className={`flex flex-col items-start rounded-2xl border p-3.5 text-right transition-colors ${
                    selectedId === dir.id
                      ? 'border-[#F4D675] bg-[#151821]'
                      : 'border-[#D4AF37]/30 bg-[#0E1119]/90'
                  }`}
                >
                  <div
                    className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10"
                    style={{ backgroundColor: `${meta?.accent ?? '#D4AF37'}1A`, color: meta?.accent ?? '#F4D675' }}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="mt-2.5 text-xs font-bold text-[#F5F5F5]">{meta?.shortLabel ?? dir.name_ar}</div>
                  <div className="mt-0.5 text-[11px]" style={{ color: st.color }}>
                    {dir.id} · {st.label}
                  </div>
                </button>
              );
            })}
          </div>

          {/* 15 Employees */}
          <div>
            <div className="mb-2.5 text-[11px] font-semibold text-[#9298A5]">
              العقول المتخصصة (15)
            </div>
            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5">
              {employees.map((emp) => {
                const meta = MIND_META[emp.id];
                const Icon = meta ? ICON_MAP[meta.iconKey] : Activity;
                return (
                  <button
                    key={emp.id}
                    type="button"
                    onClick={() => handleSelectMind(emp.id)}
                    className={`flex min-h-[68px] flex-col items-center justify-center rounded-xl border p-2 text-center transition-colors ${
                      selectedId === emp.id
                        ? 'border-[#F4D675] bg-[#191A24]'
                        : 'border-white/10 bg-[#0C0F16]/88'
                    }`}
                  >
                    <Icon className="h-4 w-4" style={{ color: meta?.accent ?? '#D4AF37' }} />
                    <span className="mt-1.5 text-[10px] font-semibold leading-tight text-[#E1E4EB]">
                      {meta?.shortLabel ?? emp.id}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Owner Seat */}
          <div className="flex justify-center pt-1">
            <div className="inline-flex items-center gap-3 rounded-2xl border border-[#F4D675]/40 bg-[#15120A]/90 px-4 py-2">
              <Crown className="h-4 w-4 text-[#F4D675]" />
              <span className="text-xs font-bold text-[#F5F5F5]">مقعد المالك · {ownerName}</span>
            </div>
          </div>
        </div>

        {/* ============================================================
            Selected Mind Zoom Inspector Drawer
            ============================================================ */}
        <AnimatePresence>
          {selectedAgent && selectedMeta && (
            <motion.div
              key={selectedAgent.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.25 }}
              className="mt-5 rounded-2xl border border-[#F4D675]/45 bg-[#0A0D14]/94 p-5 backdrop-blur-md"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-white/15"
                    style={{
                      backgroundColor: `${selectedMeta.accent}1E`,
                      color: selectedMeta.accent,
                    }}
                  >
                    {React.createElement(ICON_MAP[selectedMeta.iconKey], { className: 'h-6 w-6' })}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-en font-bold text-[#F4D675]">{selectedAgent.id}</span>
                      <span className="text-[#545B6B]">·</span>
                      <span style={{ color: getStatusInfo(selectedAgent.status).color }}>
                        {getStatusInfo(selectedAgent.status).label}
                      </span>
                      {data.agentsIsDemo && (
                        <>
                          <span className="text-[#545B6B]">·</span>
                          <span className="text-[#F2A93B]">تجريبي</span>
                        </>
                      )}
                    </div>
                    <h3 className="mt-1 text-lg font-bold text-[#F5F5F5]">
                      {selectedAgent.name_ar}
                    </h3>
                    <p className="mt-0.5 text-xs text-[#9298A5]">{selectedMeta.specialty}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {onNavigate && AGENT_TO_PAGE[selectedAgent.id] && (
                    <button
                      type="button"
                      onClick={() => onNavigate(AGENT_TO_PAGE[selectedAgent.id])}
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3.5 text-xs font-bold text-[#F4D675] transition-colors hover:bg-[#D4AF37]/25"
                    >
                      <span>فتح صفحة الوحدة</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    aria-label="إغلاق بطاقة العقل"
                    className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#292E38] text-[#9298A5] hover:bg-white/5 hover:text-[#F5F5F5]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 border-t border-white/10 pt-4 md:grid-cols-3">
                <div>
                  <div className="text-[11px] font-semibold text-[#D4AF37]">المهمة</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#D6D8DF]">
                    {parseResponsibilities(selectedAgent.responsibilities_json)[0] || selectedMeta.missionSummary}
                  </p>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[#D4AF37]">آخر تقرير مسجّل</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#D6D8DF]">
                    {selectedAgent.last_report || 'لا يوجد تقرير حديث مسجّل بعد — بانتظار دورة التشغيل القادمة.'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-6 md:justify-end">
                  <div>
                    <div className="text-[11px] text-[#9298A5]">عدد المهام</div>
                    <div className="mt-1 font-mono-num text-base font-bold text-[#F5F5F5]">
                      {selectedAgent.task_count ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#9298A5]">المشرف المباشر</div>
                    <div className="mt-1 font-en text-sm font-bold text-[#F4D675]">
                      {selectedAgent.supervisor_id || 'المالك'}
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ============================================================
            ATMOSPHERIC CENTER STRIP:
            نبض المؤسسة · شارت XAUUSD · مقياس المخاطر · الجلسات العالمية
            ============================================================ */}
        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-[#D4AF37]/20 pt-5 md:grid-cols-2 xl:grid-cols-4">
          {/* 1. Pulse Orb ("نبض المؤسسة") */}
          <div className="flex items-center gap-4 rounded-2xl border border-white/10 bg-[#0A0D14]/80 px-4 py-3.5 backdrop-blur-sm">
            <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
              <span
                aria-hidden="true"
                style={{
                  animationDuration: `${pulseDurationSec.toFixed(2)}s`,
                }}
                className={`absolute inset-0 rounded-full ${
                  alertActive
                    ? 'bg-[#E34D59]/35'
                    : 'bg-[#F4D675]/28'
                } ${isPrestige ? 'council-orb-breathe' : ''}`}
              />
              <span
                className={`relative h-6 w-6 rounded-full shadow-lg ${
                  alertActive
                    ? 'bg-gradient-to-br from-[#FFB4BA] to-[#E34D59] shadow-[#E34D59]/60'
                    : 'bg-gradient-to-br from-[#FFF0B8] via-[#D4AF37] to-[#8F6F15] shadow-[#D4AF37]/60'
                }`}
              />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-[#D4AF37]">نبض المؤسسة</div>
              <div className="mt-0.5 text-sm font-bold text-[#F5F5F5]">
                {alertActive ? 'حالة استنفار' : data.volatilityPct > 1.2 ? 'حركة نشطة' : 'تذبذب متوازن'}
              </div>
              <div className="mt-0.5 font-mono-num text-[11px] text-[#9298A5]">
                تذبذب {data.volatilityPct.toFixed(2)}%
                {chartIsDemo ? ' · تجريبي' : ''}
              </div>
            </div>
          </div>

          {/* 2. Live Gold Mini-Chart */}
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0A0D14]/80 px-4 py-3 backdrop-blur-sm">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-[#D4AF37]">
                XAUUSD {chartIsDemo && !data.quoteConnected ? '· تجريبي' : ''}
              </div>
              <div className="mt-0.5 font-mono-num text-lg font-bold text-[#F5F5F5]">
                {data.quote?.mid
                  ? `$${data.quote.mid.toFixed(2)}`
                  : `$${closeSeries[closeSeries.length - 1].toFixed(2)}`}
              </div>
              <div className="mt-0.5 font-mono-num text-[11px] text-[#9298A5]">
                {data.quote?.spread != null
                  ? `السبريد ${data.quote.spread.toFixed(2)}`
                  : 'شموع توضيحية'}
              </div>
            </div>
            <svg viewBox="0 0 220 56" className="h-14 w-32 shrink-0 overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id="xauArea" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={spark.isUp ? '#F4D675' : '#E34D59'} stopOpacity="0.32" />
                  <stop offset="100%" stopColor={spark.isUp ? '#F4D675' : '#E34D59'} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={spark.area} fill="url(#xauArea)" />
              <path
                d={spark.line}
                fill="none"
                stroke={spark.isUp ? '#F4D675' : '#E34D59'}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx={spark.lastX} cy={spark.lastY} r="3" fill={spark.isUp ? '#FFF1BA' : '#FF9BA3'} />
            </svg>
          </div>

          {/* 3. Risk Meter */}
          <div className="flex flex-col justify-center rounded-2xl border border-white/10 bg-[#0A0D14]/80 px-4 py-3.5 backdrop-blur-sm">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[#D4AF37]">مقياس المخاطر اليومي</span>
              <span className="font-mono-num text-[#F5F5F5]">
                {ddPct.toFixed(2)}% / {data.maxDailyDdPct.toFixed(1)}%
              </span>
            </div>
            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                style={{ width: `${Math.max(4, ddRatio * 100)}%` }}
                className={`h-full rounded-full transition-all duration-500 ${
                  data.riskHalted || ddRatio > 0.75
                    ? 'bg-[#E34D59]'
                    : ddRatio > 0.45
                      ? 'bg-[#F2A93B]'
                      : 'bg-gradient-to-l from-[#F4D675] to-[#20B486]'
                }`}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-[#9298A5]">
              <span>سقف الصفقة {data.maxRiskPerTradePct}%</span>
              <span>حد كلي {data.maxTotalDdPct}%</span>
            </div>
          </div>

          {/* 4. Global Session Globe Indicator */}
          <div className="flex flex-col justify-center rounded-2xl border border-white/10 bg-[#0A0D14]/80 px-4 py-3.5 backdrop-blur-sm">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-[#D4AF37]">
              <Globe2 className="h-3.5 w-3.5" />
              <span>جلسات الذهب العالمية (UTC)</span>
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
              {sessions.map((s) => (
                <div key={s.id} className="flex flex-col items-start">
                  <span
                    className={`font-bold ${
                      s.isOpen ? 'text-[#F4D675]' : 'text-[#6F7685]'
                    }`}
                  >
                    {s.nameAr}
                  </span>
                  <span className="mt-0.5 text-[10px] text-[#9298A5]">
                    {s.isOpen ? (s.isOverlap ? 'تداخل قوي' : 'مفتوحة') : 'مغلقة'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
