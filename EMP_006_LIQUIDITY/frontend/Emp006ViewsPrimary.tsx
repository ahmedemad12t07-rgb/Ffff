import React, { useMemo, useState } from 'react';
import type {
  Emp006AnalysisPayload,
  Emp006LiquidityEvent,
  Emp006LiquidityLevel,
  Emp006OverviewPayload,
  Emp006ScreenId,
  Emp006Timeframe,
} from './Emp006Types';
import { Emp006LiquidityChart } from './Emp006LiquidityChart';

interface PrimaryProps {
  screen: Emp006ScreenId;
  overview: Emp006OverviewPayload | null;
  analysis: Emp006AnalysisPayload | null;
  selectedDatasetId: string;
  searchQuery: string;
  timeframeFilter: string;
  dateFrom: string;
  dateTo: string;
  onGenerateDemo: (tf: Emp006Timeframe) => void;
  onIngestCsv: (name: string, tf: Emp006Timeframe, csvText: string, mapping: Record<string, string>) => void;
  onTestFirestore: () => void;
  firestoreStatus: string;
  onAttemptForbiddenTrade: () => void;
  forbiddenTradeMsg: string | null;
  onSelectEvent: (ev: Emp006LiquidityEvent) => void;
}

const PAGE_SIZE = 15;

export const Emp006ViewsPrimary: React.FC<PrimaryProps> = ({
  screen,
  overview,
  analysis,
  searchQuery,
  dateFrom,
  dateTo,
  onGenerateDemo,
  onIngestCsv,
  onTestFirestore,
  firestoreStatus,
  onAttemptForbiddenTrade,
  forbiddenTradeMsg,
  onSelectEvent,
}) => {
  const [csvName, setCsvName] = useState('XAUUSD_M15_UPLOAD');
  const [csvTf, setCsvTf] = useState<Emp006Timeframe>('M15');
  const [csvText, setCsvText] = useState(
    'timestamp,open,high,low,close,volume,bid,ask\n' +
      Array.from({ length: 24 }, (_, i) => {
        const ts = new Date(Date.UTC(2025, 2, 10, 0, i * 15)).toISOString();
        const o = (2910 + Math.sin(i * 0.4) * 2).toFixed(2);
        const c = (Number(o) + 0.6).toFixed(2);
        const h = (Math.max(Number(o), Number(c)) + 0.8).toFixed(2);
        const l = (Math.min(Number(o), Number(c)) - 0.7).toFixed(2);
        return `${ts},${o},${h},${l},${c},${140 + i},${(Number(c) - 0.12).toFixed(2)},${(Number(c) + 0.12).toFixed(2)}`;
      }).join('\n')
  );
  const [colTs, setColTs] = useState('timestamp');
  const [colO, setColO] = useState('open');
  const [colH, setColH] = useState('high');
  const [colL, setColL] = useState('low');
  const [colC, setColC] = useState('close');

  const [levelSortAsc, setLevelSortAsc] = useState(false);
  const [levelPage, setLevelPage] = useState(1);
  const [eventStateFilter, setEventStateFilter] = useState('ALL');
  const [eventPage, setEventPage] = useState(1);

  const activeDs = overview?.datasets.find((d) => d.datasetId === analysis?.datasetId) || overview?.datasets[0] || null;
  const q = searchQuery.trim().toLowerCase();

  const filteredLevels = useMemo(() => {
    if (!analysis) return [];
    const list = analysis.levels.filter((lv) => {
      if (dateFrom && lv.availabilityTimeIso < dateFrom) return false;
      if (dateTo && lv.availabilityTimeIso > `${dateTo}T23:59:59Z`) return false;
      if (!q) return true;
      return `${lv.levelId} ${lv.levelType} ${lv.side} ${lv.sessionTag} ${lv.notes}`.toLowerCase().includes(q);
    });
    return [...list].sort((a, b) => (levelSortAsc ? a.price - b.price : b.price - a.price));
  }, [analysis, dateFrom, dateTo, q, levelSortAsc]);

  const filteredEvents = useMemo(() => {
    if (!analysis) return [];
    return analysis.events.filter((ev) => {
      if (eventStateFilter !== 'ALL' && ev.state !== eventStateFilter) return false;
      if (dateFrom && ev.triggerTimeIso < dateFrom) return false;
      if (dateTo && ev.triggerTimeIso > `${dateTo}T23:59:59Z`) return false;
      if (!q) return true;
      return `${ev.eventId} ${ev.eventCategory} ${ev.levelType} ${ev.state} ${ev.direction}`.toLowerCase().includes(q);
    });
  }, [analysis, eventStateFilter, dateFrom, dateTo, q]);

  if (screen === 'S01_OVERVIEW') {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div className="text-[11px] uppercase tracking-wider text-[#9298A5]">Employee Identity</div>
            <div className="mt-1 font-en text-lg font-bold text-[#F4D675]">EMP-006 · TITAN LIQUIDITY</div>
            <div className="mt-1 text-xs text-[#9298A5]">Reports to MGR-002 · XAUUSD Exclusive</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div className="text-[11px] uppercase tracking-wider text-[#9298A5]">Active Algorithm</div>
            <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]">{overview?.activeParams.versionId ?? 'EMP6-ALG-V3.0.0'}</div>
            <div className="mt-1 text-xs text-[#20B486]">Causal Guard · Zero Live Authority</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div className="text-[11px] uppercase tracking-wider text-[#9298A5]">Audit Chain & RBAC</div>
            <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]">
              {overview?.auditChain.valid ? 'INTACT' : 'BROKEN'} · {overview?.auditChain.totalRecords ?? 0}
            </div>
            <div className="mt-1 text-xs text-[#9298A5]">Actor Role: {overview?.actorEmp006Role ?? 'EMPLOYEE_006'}</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div className="text-[11px] uppercase tracking-wider text-[#9298A5]">Datasets & Reports</div>
            <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]">
              {overview?.counts.datasets ?? 0} DS · {overview?.counts.reports ?? 0} RPT
            </div>
            <div className="mt-1 text-xs text-[#9298A5]">
              {overview?.liveAdapter.offlineBuildMode ? 'OFFLINE_BUILD_MODE = true' : 'Live Adapter Ready'}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#F4D675]">Zero Live-Trading Authority Safeguard</h3>
            <p className="text-xs leading-relaxed text-[#9298A5]">
              EMP-006 is strictly bounded to XAUUSD historical research, quantitative backtesting, and demo validation across H4 (External), H1 (Intermediate), and M15 (Operational). Brokerage order execution is hardcoded blocked.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onAttemptForbiddenTrade}
                className="rounded-lg border border-[#E34D59]/60 bg-[#E34D59]/10 px-3 py-1.5 text-xs font-semibold text-[#E34D59] hover:bg-[#E34D59]/20 whitespace-nowrap shrink-0"
              >
                Verify 403 Live Execution Block
              </button>
              <button
                type="button"
                onClick={onTestFirestore}
                className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37] whitespace-nowrap shrink-0"
              >
                Test Firestore Cloud Probe
              </button>
            </div>
            {forbiddenTradeMsg && (
              <div className="rounded border border-[#E34D59]/50 bg-[#0B0D12] p-2.5 text-xs text-[#E34D59]" dir="ltr">
                {forbiddenTradeMsg}
              </div>
            )}
            <div className="text-xs text-[#9298A5]" dir="ltr">
              Firestore Probe: {firestoreStatus}
            </div>
          </div>

          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <h3 className="text-sm font-bold text-[#F4D675]">Quick Synthetic Demo Fixture Generator</h3>
            <p className="text-xs text-[#9298A5]">
              Generate explicitly isolated SYNTHETIC DEMO DATA datasets (XAUUSD with BSL/SSL, EQH/EQL, sweeps, breakouts, and NY DST switch) for local offline verification.
            </p>
            <div className="flex flex-wrap gap-2">
              {(['M15', 'H1', 'H4'] as Emp006Timeframe[]).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onGenerateDemo(tf)}
                  className="rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/20 whitespace-nowrap shrink-0"
                >
                  Generate {tf} Demo Dataset
                </button>
              ))}
            </div>
            <div className="text-xs text-[#9298A5]" dir="ltr">
              Python FastAPI Service: {overview?.pythonWorker.status ?? 'OFFLINE_BUILD_MODE_ACTIVE'}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (screen === 'S02_INGESTION') {
    return (
      <div className="space-y-4 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">XAUUSD CSV Ingestion & Configurable Column Mapping</h3>
          <span className="text-xs text-[#9298A5]">Max 2.5 MB · Strict validation · Zero silent repair</span>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <input value={csvName} onChange={(e) => setCsvName(e.target.value)} placeholder="Dataset name" className="col-span-2 rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
          <select value={csvTf} onChange={(e) => setCsvTf(e.target.value as Emp006Timeframe)} className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]">
            <option value="M15">M15</option>
            <option value="H1">H1</option>
            <option value="H4">H4</option>
          </select>
          <input value={colTs} onChange={(e) => setColTs(e.target.value)} placeholder="Timestamp col" className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
          <input value={colO} onChange={(e) => setColO(e.target.value)} placeholder="Open col" className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
          <input value={colC} onChange={(e) => setColC(e.target.value)} placeholder="Close col" className="rounded border border-[#292E38] bg-[#0B0D12] px-2.5 py-1.5 text-xs text-[#F5F5F5]" />
        </div>
        <textarea
          rows={8}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          dir="ltr"
          className="w-full rounded border border-[#292E38] bg-[#0B0D12] p-3 font-mono-num text-xs text-[#F5F5F5]"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onIngestCsv(csvName, csvTf, csvText, { timestamp: colTs, open: colO, high: colH, low: colL, close: colC })}
            className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] whitespace-nowrap shrink-0"
          >
            Validate & Ingest CSV
          </button>
          <button
            type="button"
            onClick={() => onGenerateDemo(csvTf)}
            className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F5F5F5] whitespace-nowrap shrink-0"
          >
            Generate SYNTHETIC DEMO DATA ({csvTf})
          </button>
        </div>
      </div>
    );
  }

  if (screen === 'S03_DATA_QUALITY') {
    if (!activeDs) {
      return <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-6 text-xs text-[#9298A5]">Ingest or generate a dataset first.</div>;
    }
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
            <div className="text-[11px] text-[#9298A5]">Quality Status</div>
            <div className="font-mono-num mt-1 text-base font-bold text-[#20B486]">{activeDs.qualityStatus}</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
            <div className="text-[11px] text-[#9298A5]">NY DST Transitions</div>
            <div className="font-mono-num mt-1 text-base font-bold text-[#F5F5F5]">{activeDs.stats.dstTransitionDays}</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
            <div className="text-[11px] text-[#9298A5]">Gaps / Duplicates</div>
            <div className="font-mono-num mt-1 text-base font-bold text-[#F5F5F5]">{activeDs.stats.gapCount} / {activeDs.stats.duplicateCount}</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
            <div className="text-[11px] text-[#9298A5]">OHLC Violations</div>
            <div className="font-mono-num mt-1 text-base font-bold text-[#F5F5F5]">{activeDs.stats.ohlcViolationCount}</div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
            <div className="text-[11px] text-[#9298A5]">Storage Mode</div>
            <div className="mt-1 text-xs font-semibold text-[#F2A93B]">{activeDs.storageMode}</div>
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-2">
          <div className="text-xs font-bold text-[#F4D675]">Dataset SHA-256 & Validation Issues ({activeDs.issues.length})</div>
          <div className="font-mono-num text-[11px] text-[#9298A5]" dir="ltr">Hash: {activeDs.datasetHash} · Storage Target: {activeDs.gcsTargetUri}</div>
          {activeDs.issues.length === 0 ? (
            <div className="text-xs text-[#20B486]">Zero data integrity issues detected.</div>
          ) : (
            <div className="max-h-60 overflow-y-auto space-y-1">
              {activeDs.issues.map((iss, idx) => (
                <div key={idx} className="flex items-center justify-between border-b border-[#1D222D] py-1.5 text-xs" dir="ltr">
                  <span className={iss.severity === 'ERROR' ? 'text-[#E34D59]' : 'text-[#F2A93B]'}>{iss.code}</span>
                  <span className="text-[#9298A5]">{iss.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-6 text-xs text-[#9298A5]">
        Select a dataset and click Run Units 01–05 Analysis to inspect liquidity pools and events.
      </div>
    );
  }

  if (screen === 'S04_LIQUIDITY_MAP') {
    return (
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <Emp006LiquidityChart
          candles={analysis.candles}
          levels={analysis.levels}
          events={analysis.events}
          onSelectEvent={onSelectEvent}
        />
      </div>
    );
  }

  const renderLevelTable = (title: string, filterFn: (l: Emp006LiquidityLevel) => boolean) => {
    const rows = filteredLevels.filter(filterFn);
    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    const slice = rows.slice((levelPage - 1) * PAGE_SIZE, levelPage * PAGE_SIZE);
    return (
      <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">{title} ({rows.length})</h3>
          <div className="flex items-center gap-2 text-xs">
            <button type="button" onClick={() => setLevelSortAsc((s) => !s)} className="rounded border border-[#292E38] px-2 py-1 text-[#9298A5]">
              Sort Price {levelSortAsc ? 'ASC' : 'DESC'}
            </button>
            <button type="button" disabled={levelPage <= 1} onClick={() => setLevelPage((p) => Math.max(1, p - 1))} className="rounded border border-[#292E38] px-2 py-1 disabled:opacity-40">Prev</button>
            <span className="font-mono-num text-[#9298A5]">{levelPage}/{totalPages}</span>
            <button type="button" disabled={levelPage >= totalPages} onClick={() => setLevelPage((p) => Math.min(totalPages, p + 1))} className="rounded border border-[#292E38] px-2 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs" dir="ltr">
            <thead className="border-b border-[#292E38] text-[11px] uppercase text-[#9298A5]">
              <tr>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Price</th>
                <th className="py-2 pr-3">Scope</th>
                <th className="py-2 pr-3">Eps</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Created</th>
                <th className="py-2 pr-3">Available</th>
                <th className="py-2 pr-3">Origins</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D222D]">
              {slice.map((lv) => (
                <tr key={lv.levelId} className="hover:bg-[#151922]">
                  <td className="py-2 pr-3 font-semibold text-[#F4D675]">{lv.levelType}</td>
                  <td className="font-mono-num py-2 pr-3">{lv.price.toFixed(2)}</td>
                  <td className="py-2 pr-3 text-[#9298A5]">{lv.scope}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#9298A5]">{lv.epsilonUsed.toFixed(3)}</td>
                  <td className="py-2 pr-3 text-[#20B486]">{lv.status}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#9298A5]">{lv.creationTimeIso.slice(5, 16)}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#F5F5F5]">{lv.availabilityTimeIso.slice(5, 16)}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#9298A5]">{lv.originReferenceIds.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  if (screen === 'S05_BSL_SSL') return renderLevelTable('BSL & SSL Pools', (l) => l.levelType === 'BSL' || l.levelType === 'SSL');
  if (screen === 'S06_EQH_EQL') return renderLevelTable('Equal Highs (EQH) & Equal Lows (EQL) – Adaptive Epsilon Clustering', (l) => l.levelType === 'EQH' || l.levelType === 'EQL');
  if (screen === 'S07_SWINGS_CAUSAL') return renderLevelTable('Causal Swings (Strict Creation vs Confirmation vs Availability Delay)', (l) => l.levelType === 'SWING_HIGH' || l.levelType === 'SWING_LOW');
  if (screen === 'S08_SESSIONS_RANGE') return renderLevelTable('PDH/PDL, PWH/PWL, Session H/L & Range Equilibrium', (l) => ['PDH', 'PDL', 'PWH', 'PWL', 'SESSION_HIGH', 'SESSION_LOW', 'RANGE_HIGH', 'RANGE_LOW', 'RANGE_MIDPOINT'].includes(l.levelType));
  if (screen === 'S09_CLUSTERS') return renderLevelTable('Clustered Liquidity Zones (Preserving originReferenceIds)', (l) => l.levelType === 'CLUSTER_ZONE');

  if (screen === 'S10_EVENTS_EXPLORER') {
    const totalPages = Math.max(1, Math.ceil(filteredEvents.length / PAGE_SIZE));
    const slice = filteredEvents.slice((eventPage - 1) * PAGE_SIZE, eventPage * PAGE_SIZE);
    return (
      <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">Liquidity Events & 6-State Machine ({filteredEvents.length})</h3>
          <div className="flex items-center gap-2 text-xs">
            <select value={eventStateFilter} onChange={(e) => { setEventStateFilter(e.target.value); setEventPage(1); }} className="rounded border border-[#292E38] bg-[#0B0D12] px-2 py-1 text-xs">
              <option value="ALL">All States</option>
              <option value="OBSERVED">OBSERVED</option>
              <option value="CANDIDATE">CANDIDATE</option>
              <option value="CONFIRMED">CONFIRMED</option>
              <option value="INVALIDATED">INVALIDATED</option>
              <option value="EXPIRED">EXPIRED</option>
              <option value="UNVERIFIABLE">UNVERIFIABLE</option>
            </select>
            <button type="button" disabled={eventPage <= 1} onClick={() => setEventPage((p) => Math.max(1, p - 1))} className="rounded border border-[#292E38] px-2 py-1 disabled:opacity-40">Prev</button>
            <span className="font-mono-num text-[#9298A5]">{eventPage}/{totalPages}</span>
            <button type="button" disabled={eventPage >= totalPages} onClick={() => setEventPage((p) => Math.min(totalPages, p + 1))} className="rounded border border-[#292E38] px-2 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs" dir="ltr">
            <thead className="border-b border-[#292E38] text-[11px] uppercase text-[#9298A5]">
              <tr>
                <th className="py-2 pr-3">Category</th>
                <th className="py-2 pr-3">State</th>
                <th className="py-2 pr-3">Level</th>
                <th className="py-2 pr-3">Depth / ATR</th>
                <th className="py-2 pr-3">Direction</th>
                <th className="py-2 pr-3">Trigger Time</th>
                <th className="py-2 pr-3">Transitions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D222D]">
              {slice.map((ev) => (
                <tr key={ev.eventId} onClick={() => onSelectEvent(ev)} className="cursor-pointer hover:bg-[#151922]">
                  <td className="py-2 pr-3 font-semibold text-[#F4D675]">{ev.eventCategory}</td>
                  <td className="py-2 pr-3 text-[#20B486]">{ev.state}</td>
                  <td className="font-mono-num py-2 pr-3">{ev.levelType} @ {ev.levelPrice.toFixed(2)}</td>
                  <td className="font-mono-num py-2 pr-3">{ev.sweepDepth.toFixed(2)} ({ev.normalizedDepth.toFixed(2)} ATR)</td>
                  <td className="py-2 pr-3 text-[#9298A5]">{ev.direction}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#9298A5]">{ev.triggerTimeIso.slice(5, 16)}</td>
                  <td className="font-mono-num py-2 pr-3 text-[#D4AF37]">{ev.transitions.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (screen === 'S11_SWEEP_DEPTH') {
    const sweeps = filteredEvents.filter((e) => e.sweepDepth > 0);
    const maxNorm = Math.max(1, ...sweeps.map((s) => s.normalizedDepth));
    return (
      <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="text-sm font-bold text-[#F4D675]">BSL/SSL Depth & Normalized Depth (Depth / ATR)</h3>
        <div className="space-y-2">
          {sweeps.slice(0, 20).map((s) => (
            <div key={s.eventId} className="grid grid-cols-12 items-center gap-2 text-xs" dir="ltr">
              <div className="col-span-3 truncate font-mono-num text-[#F5F5F5]">{s.eventCategory} · {s.levelPrice.toFixed(2)}</div>
              <div className="col-span-7 h-2 rounded bg-[#0B0D12]">
                <div className="h-2 rounded bg-[#D4AF37]" style={{ width: `${Math.min(100, (s.normalizedDepth / maxNorm) * 100)}%` }} />
              </div>
              <div className="col-span-2 text-right font-mono-num text-[#9298A5]">{s.normalizedDepth.toFixed(2)} ATR</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (screen === 'S12_BREAKOUT_AMBIGUITY') {
    const subset = filteredEvents.filter((e) => ['BREAKOUT', 'FAILED_BREAKOUT', 'INTRABAR_AMBIGUOUS'].includes(e.eventCategory));
    return (
      <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="text-sm font-bold text-[#F4D675]">Breakout vs Failed Breakout vs Intrabar Ambiguity ({subset.length})</h3>
        {subset.length === 0 ? (
          <div className="text-xs text-[#9298A5]">No breakout or ambiguous intrabar events matched current filters.</div>
        ) : (
          <div className="space-y-2" dir="ltr">
            {subset.map((ev) => (
              <div key={ev.eventId} className="rounded border border-[#292E38] bg-[#0B0D12] p-3 text-xs">
                <div className="flex justify-between font-semibold">
                  <span className="text-[#F4D675]">{ev.eventCategory} · {ev.state}</span>
                  <span className="font-mono-num text-[#9298A5]">{ev.triggerTimeIso}</span>
                </div>
                <div className="mt-1 text-[#9298A5]">
                  Level {ev.levelType} @ {ev.levelPrice.toFixed(2)} · {ev.ambiguityReason ?? `Normalized depth ${ev.normalizedDepth.toFixed(2)} ATR`}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // S13_DISPLACEMENT
  return (
    <div className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
      <h3 className="text-sm font-bold text-[#F4D675]">Post-Event Displacement, Range Ratio & Zero-Range Safe Body Ratio</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs" dir="ltr">
          <thead className="border-b border-[#292E38] text-[11px] uppercase text-[#9298A5]">
            <tr>
              <th className="py-2 pr-3">Event</th>
              <th className="py-2 pr-3">Range/ATR</th>
              <th className="py-2 pr-3">Body Ratio</th>
              <th className="py-2 pr-3">Displacement</th>
              <th className="py-2 pr-3">Void / FVG</th>
              <th className="py-2 pr-3">Basis</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1D222D]">
            {analysis.behaviors.slice(0, 25).map((b) => (
              <tr key={b.eventId}>
                <td className="py-2 pr-3 font-mono-num text-[#F5F5F5]">{b.eventCategory}</td>
                <td className="font-mono-num py-2 pr-3">{b.rangeRatio.toFixed(2)}</td>
                <td className="font-mono-num py-2 pr-3">{b.bodyRatio.toFixed(2)}</td>
                <td className={`py-2 pr-3 ${b.displacementDetected ? 'text-[#20B486]' : 'text-[#9298A5]'}`}>{b.displacementDetected ? 'YES' : 'NO'}</td>
                <td className="font-mono-num py-2 pr-3 text-[#D4AF37]">{b.voidFvgDetected ? `${b.voidFvgBottom}–${b.voidFvgTop}` : '—'}</td>
                <td className="py-2 pr-3 text-[#9298A5]">{b.priceBasis}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
