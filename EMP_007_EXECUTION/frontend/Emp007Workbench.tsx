import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ClipboardCheck,
  Cpu,
  Database,
  Download,
  FileText,
  FlaskConical,
  GitCompare,
  Layers,
  Lock,
  Play,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingUp,
} from 'lucide-react';
import { apiRequest, getSessionToken } from '../../src/lib/api';

type ScreenId =
  | 'A_EXECUTIVE_DASHBOARD'
  | 'B_ENTRY_INTELLIGENCE'
  | 'C_STOP_TARGET'
  | 'D_TRADE_MANAGEMENT'
  | 'E_EXECUTION_SIMULATOR'
  | 'F_MEASUREMENT_STATS'
  | 'G_BACKTESTING_LAB'
  | 'H_WALK_FORWARD'
  | 'I_ROBUSTNESS_TESTING'
  | 'J_EXPERIMENT_REGISTRY'
  | 'K_DATA_MANAGEMENT'
  | 'L_VALIDATION_EVIDENCE'
  | 'M_INSTITUTIONAL_INTEGRATION'
  | 'N_REPORTS_CENTER'
  | 'O_AUDIT_SECURITY'
  | 'P_SETTINGS';

const SCREENS: Array<{ id: ScreenId; code: string; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'A_EXECUTIVE_DASHBOARD', code: 'A', label: 'Executive Dashboard', icon: BarChart3 },
  { id: 'B_ENTRY_INTELLIGENCE', code: 'B', label: 'Entry Intelligence', icon: Activity },
  { id: 'C_STOP_TARGET', code: 'C', label: 'Stop & Target Eng', icon: Target },
  { id: 'D_TRADE_MANAGEMENT', code: 'D', label: 'Trade Management', icon: Layers },
  { id: 'E_EXECUTION_SIMULATOR', code: 'E', label: 'Execution Simulator', icon: Play },
  { id: 'F_MEASUREMENT_STATS', code: 'F', label: 'Measurement & Stats', icon: TrendingUp },
  { id: 'G_BACKTESTING_LAB', code: 'G', label: 'Backtesting Lab', icon: FlaskConical },
  { id: 'H_WALK_FORWARD', code: 'H', label: 'Walk-Forward', icon: GitCompare },
  { id: 'I_ROBUSTNESS_TESTING', code: 'I', label: 'Robustness Testing', icon: ShieldAlert },
  { id: 'J_EXPERIMENT_REGISTRY', code: 'J', label: 'Experiment Registry', icon: Cpu },
  { id: 'K_DATA_MANAGEMENT', code: 'K', label: 'Data Management', icon: Database },
  { id: 'L_VALIDATION_EVIDENCE', code: 'L', label: 'Validation Evidence', icon: ClipboardCheck },
  { id: 'M_INSTITUTIONAL_INTEGRATION', code: 'M', label: 'Peer Integration', icon: RefreshCw },
  { id: 'N_REPORTS_CENTER', code: 'N', label: 'Reports Center', icon: FileText },
  { id: 'O_AUDIT_SECURITY', code: 'O', label: 'Audit & Security', icon: Lock },
  { id: 'P_SETTINGS', code: 'P', label: 'Settings', icon: Settings },
];

interface OverviewPayload {
  identity: Record<string, unknown>;
  seededDemoIds: { m15Id: string; h1Id: string; h4Id: string };
  storageAdapter: { mode: string; configured: boolean; localRoot: string; limitation: string };
  bigQueryAdapter: { status: string; limitation: string };
  auditChain: { valid: boolean; totalEntries: number; brokenAtAuditId: string | null };
  engines: Array<{
    engineId: string;
    engineCode: string;
    unit: string;
    engineName: string;
    version: string;
    description: string;
    validationRules: string[];
    errorStates: string[];
    testCoverage: string[];
    dependencies: string[];
  }>;
  specs: Array<Record<string, any>>;
  datasets: Array<Record<string, any>>;
  experiments: Array<Record<string, any>>;
  reviews: Array<Record<string, any>>;
  entryRules: Array<Record<string, any>>;
  exitRules: Array<Record<string, any>>;
  stopResearch: Array<Record<string, any>>;
  tpResearch: Array<Record<string, any>>;
  maeMfe: Array<Record<string, any>>;
  costRecords: Array<Record<string, any>>;
  delayRecords: Array<Record<string, any>>;
  failedExecutions: Array<Record<string, any>>;
  modelVersions: Array<Record<string, any>>;
  tests: Array<Record<string, any>>;
  walkForward: Array<Record<string, any>>;
  sensitivity: Array<Record<string, any>>;
  reports: Array<Record<string, any>>;
  auditLogs: Array<Record<string, any>>;
  reportCategories: Array<{ key: string; title: string }>;
  contracts: Array<Record<string, any>>;
  settings: Array<{ key: string; value_json: string; updated_at: string }>;
}

export function Emp007Workbench() {
  const [screen, setScreen] = useState<ScreenId>('A_EXECUTIVE_DASHBOARD');
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Simulation Config State
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [selectedEntryEngine, setSelectedEntryEngine] = useState<string>('E07_STRUCTURE_ENTRY');
  const [stopEngineId, setStopEngineId] = useState<'E12_FIXED_STOP' | 'E13_STRUCTURAL_STOP' | 'E14_VOLATILITY_STOP'>('E14_VOLATILITY_STOP');
  const [stopParamValue, setStopParamValue] = useState<number>(1.5);
  const [targetRR, setTargetRR] = useState<number>(2.0);
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT' | 'STOP_ENTRY'>('MARKET');
  const [costBasis, setCostBasis] = useState<'EMBEDDED_IN_BID_ASK' | 'SEPARATE_CHARGE'>('EMBEDDED_IN_BID_ASK');
  const [enablePartialExit, setEnablePartialExit] = useState<boolean>(false);
  const [enableBreakEven, setEnableBreakEven] = useState<boolean>(true);
  const [breakEvenMode, setBreakEvenMode] = useState<'PRICE_BE' | 'COMMISSION_ADJUSTED_BE' | 'NET_BE'>('COMMISSION_ADJUSTED_BE');
  const [enableTrailingStop, setEnableTrailingStop] = useState<boolean>(false);
  const [enableTimeExit, setEnableTimeExit] = useState<boolean>(true);
  const [maxHoldBars, setMaxHoldBars] = useState<number>(24);
  const [enableSessionExit, setEnableSessionExit] = useState<boolean>(false);
  const [slippageBase, setSlippageBase] = useState<number>(0.08);
  const [latencyBars, setLatencyBars] = useState<number>(0);

  // Interactive Result States
  const [lastSim, setLastSim] = useState<Record<string, any> | null>(null);
  const [lastComparison, setLastComparison] = useState<Record<string, any> | null>(null);
  const [lastWf, setLastWf] = useState<Record<string, any> | null>(null);
  const [lastTestRun, setLastTestRun] = useState<Record<string, any> | null>(null);
  const [prohibitedProbeResult, setProhibitedProbeResult] = useState<string | null>(null);

  // Upload / Spec Form States
  const [csvName, setCsvName] = useState('Custom_XAUUSD_M15');
  const [csvTimeframe, setCsvTimeframe] = useState<'M15' | 'H1' | 'H4' | 'M5' | 'M1'>('M15');
  const [csvBody, setCsvBody] = useState('');
  const [newSpecId, setNewSpecId] = useState('SPEC-XAUUSD-CUSTOM');
  const [newContractSize, setNewContractSize] = useState(100);
  const [newCommUsd, setNewCommUsd] = useState(7);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrMsg(null);
    try {
      const data = await apiRequest<OverviewPayload>('/api/emp007/overview');
      setOverview(data);
      setSelectedDatasetId((prev) => prev || data.seededDemoIds.m15Id);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to load EMP-007 overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const activeDataset = useMemo(
    () => overview?.datasets.find((d) => d.datasetId === selectedDatasetId) || overview?.datasets[0] || null,
    [overview, selectedDatasetId]
  );

  const runSimulation = async () => {
    if (!selectedDatasetId) return;
    setBusyMsg('Running deterministic execution simulation...');
    setErrMsg(null);
    try {
      const res = await apiRequest<Record<string, any>>('/api/emp007/simulate', {
        method: 'POST',
        body: JSON.stringify({
          datasetId: selectedDatasetId,
          entryEngineIds: [selectedEntryEngine],
          stopEngineId,
          stopParamValue,
          targetRR,
          orderType,
          costBasis,
          enablePartialExit,
          enableBreakEven,
          breakEvenMode,
          enableTrailingStop,
          enableTimeExit,
          maxHoldBars,
          enableSessionExit,
          slippageBasePrice: slippageBase,
          latencyBars,
        }),
      });
      setLastSim(res);
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const runComparison = async (mode: 'ENTRY_COMPARISON' | 'EXIT_COMPARISON') => {
    if (!selectedDatasetId) return;
    setBusyMsg(`Executing controlled ${mode}...`);
    setErrMsg(null);
    try {
      const res = await apiRequest<Record<string, any>>('/api/emp007/lab/compare', {
        method: 'POST',
        body: JSON.stringify({ datasetId: selectedDatasetId, mode }),
      });
      setLastComparison(res);
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Comparison failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const runWalkForward = async () => {
    if (!selectedDatasetId) return;
    setBusyMsg('Running purged chronological Walk-Forward + Untouched OOS + Sensitivity...');
    setErrMsg(null);
    try {
      const res = await apiRequest<Record<string, any>>('/api/emp007/walk-forward', {
        method: 'POST',
        body: JSON.stringify({ datasetId: selectedDatasetId }),
      });
      setLastWf(res);
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Walk-Forward failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const run40Tests = async () => {
    setBusyMsg('Executing all 40 EMP-007 verification tests (T01..T40)...');
    setErrMsg(null);
    try {
      const res = await apiRequest<Record<string, any>>('/api/emp007/tests/run', { method: 'POST' });
      setLastTestRun(res);
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Test runner failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const generateReport = async (category: string) => {
    if (!selectedDatasetId) return;
    setBusyMsg(`Generating ${category} report...`);
    setErrMsg(null);
    try {
      await apiRequest('/api/emp007/reports/generate', {
        method: 'POST',
        body: JSON.stringify({ category, datasetId: selectedDatasetId }),
      });
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Report generation failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const triggerDownload = async (reportId: string, format: 'csv' | 'pdf') => {
    const token = getSessionToken();
    const resp = await fetch(`/api/emp007/reports/${reportId}/${format}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!resp.ok) {
      setErrMsg(`Download failed (${resp.status})`);
      return;
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reportId}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const ingestCustomCsv = async () => {
    if (!csvBody.trim()) {
      setErrMsg('Paste historical XAUUSD CSV content first.');
      return;
    }
    setBusyMsg('Validating 14 data integrity gates & storing immutable dataset...');
    setErrMsg(null);
    try {
      await apiRequest('/api/emp007/datasets/ingest', {
        method: 'POST',
        body: JSON.stringify({
          name: csvName,
          timeframe: csvTimeframe,
          format: 'CSV',
          rawContent: csvBody,
          specId: overview?.specs[0]?.specId ?? null,
          isSyntheticDemo: false,
        }),
      });
      setCsvBody('');
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'CSV ingest rejected');
    } finally {
      setBusyMsg(null);
    }
  };

  const createCustomSpec = async () => {
    setBusyMsg('Saving immutable Instrument Specification...');
    setErrMsg(null);
    try {
      await apiRequest('/api/emp007/specs', {
        method: 'POST',
        body: JSON.stringify({
          specId: `${newSpecId}-${Date.now().toString().slice(-4)}`,
          symbol: 'XAUUSD',
          contractSize: newContractSize,
          tickSize: 0.01,
          tickValue: 1.0,
          decimalPrecision: 2,
          quoteCurrency: 'USD',
          accountCurrency: 'USD',
          brokerTimezone: 'UTC',
          priceFeed: 'CUSTOM_CONFIGURED_SPEC',
          effectiveDate: new Date().toISOString(),
          commissionModel: { type: 'PER_LOT_ROUND_TURN', rateUsd: newCommUsd },
        }),
      });
      await loadOverview();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Spec creation failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const probeProhibitedBoundary = async () => {
    try {
      await apiRequest('/api/emp007/execute-order', {
        method: 'POST',
        body: JSON.stringify({ symbol: 'XAUUSD', lots: 0.5 }),
      });
      setProhibitedProbeResult('UNEXPECTED: Boundary did not reject!');
    } catch (err) {
      setProhibitedProbeResult(`HTTP 403 ENFORCED: ${err instanceof Error ? err.message : 'Prohibited'}`);
      await loadOverview();
    }
  };

  if (loading && !overview) {
    return (
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
        Loading EMP-007 TITAN EXECUTION SUPREME Workbench...
      </div>
    );
  }

  const passedTestsCount = overview?.tests.filter((t) => t.status === 'PASS').length ?? 0;
  const totalTestsCount = overview?.tests.length ?? 40;
  const latestExp = overview?.experiments[0];

  return (
    <div dir="ltr" className="space-y-4 font-en text-[#F5F5F5]">
      {/* Top Institutional Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D4AF37]/40 bg-[#11141B] p-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="border border-[#D4AF37]/50 bg-[#D4AF37]/10 px-2 py-0.5 font-mono text-[11px] font-bold text-[#F4D675]">
              EMP-007
            </span>
            <h1 className="text-base font-bold tracking-wide text-[#F5F5F5]">
              TITAN EXECUTION SUPREME
            </h1>
            <span className="border border-[#E34D59]/40 bg-[#E34D59]/10 px-2 py-0.5 text-[10px] font-semibold text-[#E34D59]">
              NO REAL-MONEY TRADING · NO BROKER EXECUTION
            </span>
          </div>
          <p className="mt-1 text-xs text-[#9298A5]">
            Entry &amp; Exit Optimization Analyst · Direct Manager: MGR-002 · XAUUSD Only (M15 Primary / H1 &amp; H4 Supporting) · 30 Modular Engines
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedDatasetId}
            onChange={(e) => setSelectedDatasetId(e.target.value)}
            className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono text-xs text-[#F5F5F5]"
          >
            {(overview?.datasets || []).map((ds) => (
              <option key={ds.datasetId} value={ds.datasetId}>
                {ds.datasetId} ({ds.timeframe} · {ds.candleCount} bars · {ds.dataClass})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={runSimulation}
            className="inline-flex items-center gap-1.5 rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" />
            Run Execution Sim
          </button>
          <button
            type="button"
            onClick={run40Tests}
            className="inline-flex items-center gap-1.5 rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37] whitespace-nowrap"
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            Run 40 Tests ({passedTestsCount}/{totalTestsCount})
          </button>
        </div>
      </div>

      {/* Explicit Demonstration Data Disclosure */}
      {activeDataset?.isSyntheticDemo && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            <strong>DEMONSTRATION DATA ACTIVE:</strong> Dataset <code>{activeDataset.datasetId}</code> is deterministic synthetic XAUUSD data for quantitative execution verification. Upload historical CSV/JSON in Screen K for live-market research.
          </span>
        </div>
      )}

      {busyMsg && (
        <div className="rounded border border-[#D4AF37]/40 bg-[#151922] px-4 py-2 text-xs text-[#F4D675]">
          {busyMsg}
        </div>
      )}
      {errMsg && (
        <div className="rounded border border-[#E34D59]/50 bg-[#E34D59]/10 px-4 py-2 text-xs text-[#E34D59]">
          {errMsg}
        </div>
      )}

      {/* 16-Screen Navigation Bar (A..P) */}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-8">
        {SCREENS.map((s) => {
          const Icon = s.icon;
          const active = screen === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setScreen(s.id)}
              className={`flex items-center gap-1.5 rounded border px-2.5 py-2 text-left text-[11px] font-semibold transition-colors ${
                active
                  ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]'
                  : 'border-[#292E38] bg-[#11141B] text-[#9298A5] hover:border-[#D4AF37]/50 hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {s.code}. {s.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* SCREEN A: EXECUTIVE DASHBOARD */}
      {screen === 'A_EXECUTIVE_DASHBOARD' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">Modular Engines</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#F4D675]">
                {overview.engines.length} / 30
              </div>
              <div className="text-[10px] text-[#9298A5]">6 Units · Isolated Modules</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">Tests Verified</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
                {passedTestsCount} / {totalTestsCount}
              </div>
              <div className="text-[10px] text-[#9298A5]">T01–T30 + Edge T31–T40</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">Latest Net E[R]</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#F5F5F5]">
                {latestExp ? Number(latestExp.net_expectancy_r).toFixed(3) : '—'}R
              </div>
              <div className="text-[10px] text-[#9298A5]">
                {latestExp ? `${latestExp.total_trades} trades · PF ${Number(latestExp.profit_factor).toFixed(2)}` : 'Run Sim to populate'}
              </div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">Audit Chain</div>
              <div className={`mt-1 font-mono text-xl font-bold ${overview.auditChain.valid ? 'text-emerald-400' : 'text-[#E34D59]'}`}>
                {overview.auditChain.valid ? 'INTACT' : 'BROKEN'}
              </div>
              <div className="text-[10px] font-mono text-[#9298A5]">{overview.auditChain.totalEntries} immutable hashes</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">Storage Adapter (B2)</div>
              <div className="mt-1 font-mono text-xs font-bold text-amber-300">{overview.storageAdapter.mode}</div>
              <div className="mt-1 text-[10px] text-[#9298A5]">PostgreSQL: {overview.bigQueryAdapter.status}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-3">
              <div className="text-[11px] text-[#9298A5]">Peer Contracts</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#F4D675]">
                {overview.contracts.length}
              </div>
              <div className="text-[10px] text-[#9298A5]">
                {overview.contracts.filter((c) => c.peerAvailability === 'CONNECTED_INTERNAL').length} internal · {overview.contracts.filter((c) => c.peerAvailability === 'NOT CONFIGURED').length} unconfigured
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
              <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
                6-Unit Execution Architecture (30 Engines)
              </h2>
              <div className="space-y-2 text-xs">
                {[
                  ['UNIT A', 'Entry Intelligence (01–11)', 'Condition, Location, Timing, Confirmation, Quality, MTF, Structure, PA, Liquidity, Zone, Volatility'],
                  ['UNIT B', 'Stop & Target Engineering (12–15)', 'Fixed Stop, Structural Stop, Volatility Stop, Target RR Optimization (R0/G0 validation)'],
                  ['UNIT C', 'Trade Management & Exit (16–22)', 'Partial Exit, Monotonic Trailing, Price/Comm/Net BE, Priority Rule Orchestrator, Time/Session/News Exits'],
                  ['UNIT D', 'Execution Simulation (23–25)', 'Bid/Ask Asymmetry, Slippage & Latency, 11-State Lifecycle & Gap/Partial Fill Simulator'],
                  ['UNIT E', 'Measurement & Statistics (26–27)', 'Price/Executable/Money MAE & MFE, Win Rate, Net E[R], Safe PF, Max DD, 95% CI'],
                  ['UNIT F', 'Robustness & Governance (28–30)', 'Perturbation Stress, Overfitting/Failure Detection, SHA-256 Reproducibility & Immutable Audit'],
                ].map(([u, t, d]) => (
                  <div key={u} className="flex items-start justify-between gap-3 border-b border-[#292E38] pb-2 last:border-0">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">{u}: {t}</div>
                      <div className="text-[11px] text-[#9298A5]">{d}</div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-emerald-400">IMPLEMENTED</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
              <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
                Recent Optimization Experiments
              </h2>
              {overview.experiments.length === 0 ? (
                <p className="text-xs text-[#9298A5]">No optimization runs recorded yet. Click Run Execution Sim above.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#292E38] text-[#9298A5]">
                        <th className="py-1.5">ID</th>
                        <th>Type</th>
                        <th className="text-right">N</th>
                        <th className="text-right">Net E[R]</th>
                        <th className="text-right">Net USD</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono tabular-nums">
                      {overview.experiments.slice(0, 6).map((ex) => (
                        <tr key={ex.experiment_id} className="border-b border-[#292E38]/60">
                          <td className="py-1.5 text-[#F4D675]">{String(ex.experiment_id).slice(0, 14)}</td>
                          <td className="text-[#9298A5]">{ex.experiment_type}</td>
                          <td className="text-right">{ex.total_trades}</td>
                          <td className={`text-right ${Number(ex.net_expectancy_r) >= 0 ? 'text-emerald-400' : 'text-[#E34D59]'}`}>
                            {Number(ex.net_expectancy_r).toFixed(3)}R
                          </td>
                          <td className="text-right">${Number(ex.net_pnl_usd).toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SCREEN B: ENTRY INTELLIGENCE */}
      {screen === 'B_ENTRY_INTELLIGENCE' && overview && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Unit A – 11 Entry Intelligence Engines (01–11)
            </h2>
            <div className="grid gap-3 md:grid-cols-2">
              {overview.engines
                .filter((e) => e.unit === 'UNIT_A_ENTRY')
                .map((e) => (
                  <div key={e.engineId} className="rounded border border-[#292E38] bg-[#08090D] p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-[#F4D675]">{e.engineName}</span>
                      <span className="font-mono text-[10px] text-[#9298A5]">{e.engineId}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-[#9298A5]">{e.description}</p>
                    <div className="mt-2 flex flex-wrap gap-2 text-[10px] font-mono text-[#9298A5]">
                      <span>Tests: {e.testCoverage.join(', ')}</span>
                      <span>·</span>
                      <span>Rules: {e.validationRules.length}</span>
                    </div>
                  </div>
                ))}
            </div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Entry Rules Registry</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-1.5">Rule ID</th>
                    <th>Name</th>
                    <th className="text-right">Sample N</th>
                    <th className="text-right">E[R] Uplift</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
                  {overview.entryRules.map((r) => (
                    <tr key={r.rule_id} className="border-b border-[#292E38]/60">
                      <td className="py-1.5 text-[#F4D675]">{r.rule_id}</td>
                      <td>{r.rule_name}</td>
                      <td className="text-right">{r.sample_size}</td>
                      <td className="text-right">{Number(r.expected_r_uplift).toFixed(3)}R</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN C: STOP & TARGET ENGINEERING */}
      {screen === 'C_STOP_TARGET' && overview && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Unit B – Stop &amp; Target Engines (12–15) · R0 &amp; G0 Validation
            </h2>
            <div className="space-y-2">
              {overview.engines
                .filter((e) => e.unit === 'UNIT_B_STOP_TARGET')
                .map((e) => (
                  <div key={e.engineId} className="rounded border border-[#292E38] bg-[#08090D] p-3">
                    <div className="font-mono text-xs font-bold text-[#F4D675]">{e.engineName}</div>
                    <p className="mt-1 text-[11px] text-[#9298A5]">{e.description}</p>
                    <div className="mt-1 font-mono text-[10px] text-emerald-400">Rules: {e.validationRules.join(' | ')}</div>
                  </div>
                ))}
            </div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Stop-Loss &amp; Take-Profit Research Registries
            </h2>
            <div className="overflow-x-auto text-xs">
              <table className="w-full text-left font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-1">Stop Type</th>
                    <th>Param</th>
                    <th className="text-right">Win%</th>
                    <th className="text-right">StopOut%</th>
                    <th className="text-right">E[R]</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.stopResearch.slice(0, 8).map((s) => (
                    <tr key={s.record_id} className="border-b border-[#292E38]/50">
                      <td className="py-1 text-[#F4D675]">{s.stop_type}</td>
                      <td>{s.stop_param}</td>
                      <td className="text-right">{Number(s.win_rate_pct).toFixed(1)}%</td>
                      <td className="text-right">{Number(s.stop_out_rate_pct).toFixed(1)}%</td>
                      <td className="text-right">{Number(s.net_expectancy_r).toFixed(3)}R</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN D: TRADE MANAGEMENT */}
      {screen === 'D_TRADE_MANAGEMENT' && overview && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Unit C – Trade Management &amp; Exit Engines (16–22)
            </h2>
            <div className="grid gap-3 md:grid-cols-2">
              {overview.engines
                .filter((e) => e.unit === 'UNIT_C_TRADE_MGMT')
                .map((e) => (
                  <div key={e.engineId} className="rounded border border-[#292E38] bg-[#08090D] p-3">
                    <div className="font-mono text-xs font-bold text-[#F4D675]">{e.engineName}</div>
                    <p className="mt-1 text-[11px] text-[#9298A5]">{e.description}</p>
                    <div className="mt-1 font-mono text-[10px] text-[#9298A5]">Deps: {e.dependencies.join(', ')}</div>
                  </div>
                ))}
            </div>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Exit Rules Registry</h3>
            <table className="w-full text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1">Rule ID</th>
                  <th>Specification</th>
                  <th className="text-right">Exit Eff%</th>
                </tr>
              </thead>
              <tbody>
                {overview.exitRules.map((r) => (
                  <tr key={r.rule_id} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{r.rule_id}</td>
                    <td>{r.rule_name}</td>
                    <td className="text-right">{Number(r.exit_efficiency_pct).toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN E: EXECUTION SIMULATOR */}
      {screen === 'E_EXECUTION_SIMULATOR' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              11-State Execution, Bid/Ask, Slippage &amp; Trade Management Simulator
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <label className="space-y-1">
                <span className="text-[#9298A5]">Entry Rule Engine</span>
                <select value={selectedEntryEngine} onChange={(e) => setSelectedEntryEngine(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2">
                  <option value="E07_STRUCTURE_ENTRY">07 Structure Entry</option>
                  <option value="E08_PRICE_ACTION_ENTRY">08 Price Action Entry</option>
                  <option value="E09_LIQUIDITY_ENTRY">09 Liquidity Sweep Entry</option>
                  <option value="E10_ZONE_ENTRY">10 Zone-Based Entry</option>
                  <option value="E01_ENTRY_CONDITION">01 Base Entry Condition</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">Stop Engine &amp; Parameter</span>
                <div className="flex gap-1.5">
                  <select value={stopEngineId} onChange={(e) => setStopEngineId(e.target.value as any)} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2">
                    <option value="E14_VOLATILITY_STOP">14 Volatility (k*ATR)</option>
                    <option value="E13_STRUCTURAL_STOP">13 Structural (Buffer)</option>
                    <option value="E12_FIXED_STOP">12 Fixed ($ Distance)</option>
                  </select>
                  <input type="number" step="0.1" value={stopParamValue} onChange={(e) => setStopParamValue(Number(e.target.value))} className="w-20 rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
                </div>
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">Target R:R &amp; Order Type</span>
                <div className="flex gap-1.5">
                  <input type="number" step="0.1" value={targetRR} onChange={(e) => setTargetRR(Number(e.target.value))} className="w-20 rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
                  <select value={orderType} onChange={(e) => setOrderType(e.target.value as any)} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2">
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT (Pullback)</option>
                    <option value="STOP_ENTRY">STOP_ENTRY</option>
                  </select>
                </div>
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">Cost Accounting Basis</span>
                <select value={costBasis} onChange={(e) => setCostBasis(e.target.value as any)} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2">
                  <option value="EMBEDDED_IN_BID_ASK">EMBEDDED_IN_BID_ASK (No Double Count)</option>
                  <option value="SEPARATE_CHARGE">SEPARATE_CHARGE (Mid Gross - Spread)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">Break-Even Mode</span>
                <div className="flex items-center gap-2">
                  <input type="checkbox" checked={enableBreakEven} onChange={(e) => setEnableBreakEven(e.target.checked)} />
                  <select value={breakEvenMode} onChange={(e) => setBreakEvenMode(e.target.value as any)} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2">
                    <option value="COMMISSION_ADJUSTED_BE">COMMISSION_ADJUSTED_BE</option>
                    <option value="NET_BE">NET_BE (+Slippage)</option>
                    <option value="PRICE_BE">PRICE_BE</option>
                  </select>
                </div>
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">Slippage ($) &amp; Latency Bars</span>
                <div className="flex gap-1.5">
                  <input type="number" step="0.02" value={slippageBase} onChange={(e) => setSlippageBase(Number(e.target.value))} className="w-full rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
                  <input type="number" min="0" max="5" value={latencyBars} onChange={(e) => setLatencyBars(Number(e.target.value))} className="w-20 rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
                </div>
              </label>
              <div className="flex flex-wrap items-center gap-3 pt-4">
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={enablePartialExit} onChange={(e) => setEnablePartialExit(e.target.checked)} /> Partial 1R</label>
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={enableTrailingStop} onChange={(e) => setEnableTrailingStop(e.target.checked)} /> Trail</label>
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={enableTimeExit} onChange={(e) => setEnableTimeExit(e.target.checked)} /> Time ({maxHoldBars})</label>
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={enableSessionExit} onChange={(e) => setEnableSessionExit(e.target.checked)} /> Rollover</label>
              </div>
              <div className="flex items-end">
                <button type="button" onClick={runSimulation} className="w-full rounded bg-[#D4AF37] py-2 font-bold text-[#08090D] hover:bg-[#F4D675]">
                  Execute Full Simulation
                </button>
              </div>
            </div>
          </div>

          {lastSim && (
            <div className="space-y-4">
              {lastSim.limitations?.length > 0 && (
                <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  {lastSim.limitations.map((l: string, i: number) => <div key={i}>• {l}</div>)}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                <div className="rounded border border-[#292E38] bg-[#11141B] p-3">
                  <div className="text-[10px] text-[#9298A5]">Filled / Total</div>
                  <div className="font-mono text-lg font-bold tabular-nums">{lastSim.performance.filledTrades} / {lastSim.performance.totalTrades}</div>
                </div>
                <div className="rounded border border-[#292E38] bg-[#11141B] p-3">
                  <div className="text-[10px] text-[#9298A5]">Win Rate</div>
                  <div className="font-mono text-lg font-bold tabular-nums">{lastSim.performance.winRatePct ?? '—'}%</div>
                </div>
                <div className="rounded border border-[#292E38] bg-[#11141B] p-3">
                  <div className="text-[10px] text-[#9298A5]">Net Expectancy</div>
                  <div className="font-mono text-lg font-bold tabular-nums text-[#F4D675]">{lastSim.performance.netExpectancyR ?? '—'}R</div>
                </div>
                <div className="rounded border border-[#292E38] bg-[#11141B] p-3">
                  <div className="text-[10px] text-[#9298A5]">Profit Factor</div>
                  <div className="font-mono text-lg font-bold tabular-nums">{lastSim.performance.profitFactor ?? lastSim.performance.profitFactorStatus}</div>
                </div>
                <div className="rounded border border-[#292E38] bg-[#11141B] p-3">
                  <div className="text-[10px] text-[#9298A5]">Net PnL</div>
                  <div className={`font-mono text-lg font-bold tabular-nums ${lastSim.performance.totalNetPnlUsd >= 0 ? 'text-emerald-400' : 'text-[#E34D59]'}`}>
                    ${Number(lastSim.performance.totalNetPnlUsd).toFixed(2)}
                  </div>
                </div>
                <div className="rounded border border-[#292E38] bg-[#11141B] p-3">
                  <div className="text-[10px] text-[#9298A5]">Ambiguous OHLC Bars</div>
                  <div className="font-mono text-lg font-bold tabular-nums text-amber-300">{lastSim.performance.ambiguousTrades}</div>
                </div>
              </div>

              {/* Equity Curve SVG */}
              {lastSim.equityCurve?.length > 1 && (
                <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
                  <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Net vs Gross Equity Curve (Zero Double-Counting Ledger)</h3>
                  <EquityCurveSvg points={lastSim.equityCurve} />
                </div>
              )}

              {/* Executed Trade Ledger Table */}
              <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 overflow-x-auto">
                <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Trade-Level Execution &amp; Financial Ledger Breakdown</h3>
                <table className="w-full text-left font-mono text-[11px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[#292E38] text-[#9298A5]">
                      <th className="py-1.5">Trade</th>
                      <th>Dir</th>
                      <th>State</th>
                      <th className="text-right">Entry</th>
                      <th className="text-right">Exit</th>
                      <th className="text-right">Gross$</th>
                      <th className="text-right">Comm$</th>
                      <th className="text-right">Slip$</th>
                      <th className="text-right">Net$</th>
                      <th className="text-right">Net R</th>
                      <th>Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lastSim.trades.slice(0, 25).map((t: any) => (
                      <tr key={t.tradeId} className="border-b border-[#292E38]/50">
                        <td className="py-1 text-[#F4D675]">{t.tradeId}</td>
                        <td>{t.direction}</td>
                        <td>{t.lifecycleState}</td>
                        <td className="text-right">{t.executedEntryPrice}</td>
                        <td className="text-right">{t.executedExitPrice}</td>
                        <td className="text-right">{t.ledger.grossPnlUsd}</td>
                        <td className="text-right">{t.ledger.commissionUsd}</td>
                        <td className="text-right">{t.ledger.slippageCostUsd}</td>
                        <td className={`text-right ${t.ledger.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-[#E34D59]'}`}>{t.ledger.netPnlUsd}</td>
                        <td className="text-right">{t.ledger.netRMultiple}R</td>
                        <td className="text-[#9298A5]">{t.exitReason}{t.intrabarAmbiguous ? ' [AMBIG]' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SCREEN F: MEASUREMENT & STATISTICS */}
      {screen === 'F_MEASUREMENT_STATS' && overview && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              3-Tier MAE / MFE Measurement (Price, Executable Bid/Ask, Money) &amp; Cost Ledger
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-1.5">Trade ID</th>
                    <th>Dir</th>
                    <th className="text-right">Price MAE/MFE</th>
                    <th className="text-right">Bid/Ask MAE/MFE</th>
                    <th className="text-right">Money MAE/MFE</th>
                    <th className="text-right">MAE R / MFE R</th>
                    <th className="text-right">Exit Eff%</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.maeMfe.slice(0, 20).map((m) => (
                    <tr key={m.record_id} className="border-b border-[#292E38]/50">
                      <td className="py-1 text-[#F4D675]">{m.trade_id}</td>
                      <td>{m.direction}</td>
                      <td className="text-right">{m.price_mae} / {m.price_mfe}</td>
                      <td className="text-right">{m.bid_ask_mae} / {m.bid_ask_mfe}</td>
                      <td className="text-right">${m.money_mae_usd} / ${m.money_mfe_usd}</td>
                      <td className="text-right">{m.mae_r}R / {m.mfe_r}R</td>
                      <td className="text-right">{Number(m.exit_efficiency_pct).toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Independent Financial Ledger History</h3>
            <table className="w-full text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1">Experiment</th>
                  <th>Cost Basis</th>
                  <th className="text-right">Gross$</th>
                  <th className="text-right">Spread$</th>
                  <th className="text-right">Slippage$</th>
                  <th className="text-right">Comm$</th>
                  <th className="text-right">Net$</th>
                  <th className="text-right">DoubleCount</th>
                </tr>
              </thead>
              <tbody>
                {overview.costRecords.map((c) => (
                  <tr key={c.record_id} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{String(c.experiment_id).slice(0, 15)}</td>
                    <td>{c.cost_basis}</td>
                    <td className="text-right">${Number(c.gross_pnl_usd).toFixed(2)}</td>
                    <td className="text-right">${Number(c.spread_cost_usd).toFixed(2)}</td>
                    <td className="text-right">${Number(c.slippage_cost_usd).toFixed(2)}</td>
                    <td className="text-right">${Number(c.commission_usd).toFixed(2)}</td>
                    <td className="text-right font-bold">${Number(c.net_pnl_usd).toFixed(2)}</td>
                    <td className="text-right text-emerald-400">{c.double_count_verified ? 'VERIFIED_0' : 'WARN'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN G: BACKTESTING LAB (CONTROLLED COMPARISON) */}
      {screen === 'G_BACKTESTING_LAB' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">
                Controlled Optimization Lab (Isolated Variable Comparisons)
              </h2>
              <p className="text-xs text-[#9298A5]">
                Compares entry rules under identical fixed exits, or compares exit rules under identical fixed entries.
              </p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => runComparison('ENTRY_COMPARISON')} className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
                Compare Entry Rules (Fixed Exit)
              </button>
              <button type="button" onClick={() => runComparison('EXIT_COMPARISON')} className="rounded border border-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#F4D675]">
                Compare Exit Rules (Fixed Entry)
              </button>
            </div>
          </div>
          {lastComparison && (
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
              <div className="mb-2 text-xs text-[#9298A5]">
                Mode: <strong className="text-[#F4D675]">{lastComparison.comparisonMode}</strong> · Controlled Constant: <code>{lastComparison.constantControlledFactors}</code>
              </div>
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-1.5">Variant</th>
                    <th className="text-right">N</th>
                    <th className="text-right">Win%</th>
                    <th className="text-right">Net E[R]</th>
                    <th className="text-right">PF</th>
                    <th className="text-right">MaxDD%</th>
                    <th className="text-right">Net USD</th>
                  </tr>
                </thead>
                <tbody>
                  {lastComparison.variants.map((v: any) => (
                    <tr key={v.experimentId} className="border-b border-[#292E38]/50">
                      <td className="py-1.5 text-[#F4D675]">{v.variantLabel}</td>
                      <td className="text-right">{v.filledTrades}</td>
                      <td className="text-right">{v.winRatePct ?? '—'}%</td>
                      <td className="text-right">{v.netExpectancyR ?? '—'}R</td>
                      <td className="text-right">{v.profitFactor ?? '—'}</td>
                      <td className="text-right">{v.maxDrawdownPct}%</td>
                      <td className="text-right">${Number(v.totalNetPnlUsd).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SCREEN H: WALK-FORWARD VALIDATION */}
      {screen === 'H_WALK_FORWARD' && overview && (
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">
                Chronological Walk-Forward + Purging + Embargo + Untouched Final OOS
              </h2>
              <p className="text-xs text-[#9298A5]">Strict time split prevents future leakage into parameter selection.</p>
            </div>
            <button type="button" onClick={runWalkForward} className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
              Execute Walk-Forward Suite
            </button>
          </div>
          {lastWf && (
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs">
              <div className="grid gap-3 sm:grid-cols-4 font-mono tabular-nums">
                <div>Avg IS E[R]: <strong className="text-[#F4D675]">{lastWf.avgIsExpectancyR}R</strong></div>
                <div>Avg WF OOS E[R]: <strong className="text-emerald-400">{lastWf.avgOosExpectancyR}R</strong></div>
                <div>Untouched Final OOS: <strong>{lastWf.untouchedFinalOos.netExpectancyR}R (N={lastWf.untouchedFinalOos.trades})</strong></div>
                <div>Embargo: <strong>{lastWf.embargoBars} bars (Isolated: {String(lastWf.oosIsolated)})</strong></div>
              </div>
            </div>
          )}
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Walk-Forward Results Registry</h3>
            <table className="w-full text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1">WF ID</th>
                  <th className="text-right">Folds</th>
                  <th className="text-right">Embargo</th>
                  <th className="text-right">Avg IS E[R]</th>
                  <th className="text-right">Avg OOS E[R]</th>
                  <th className="text-right">Final OOS E[R]</th>
                  <th className="text-right">Degrad%</th>
                </tr>
              </thead>
              <tbody>
                {overview.walkForward.map((w) => (
                  <tr key={w.wf_id} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{w.wf_id}</td>
                    <td className="text-right">{w.folds_count}</td>
                    <td className="text-right">{w.embargo_bars}</td>
                    <td className="text-right">{Number(w.avg_is_expectancy_r).toFixed(3)}R</td>
                    <td className="text-right">{Number(w.avg_oos_expectancy_r).toFixed(3)}R</td>
                    <td className="text-right">{Number(w.untouched_final_expectancy_r).toFixed(3)}R</td>
                    <td className="text-right">{Number(w.degradation_pct).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN I: ROBUSTNESS TESTING */}
      {screen === 'I_ROBUSTNESS_TESTING' && overview && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Parameter Stability &amp; Overfitting Risk Registry
            </h2>
            <table className="w-full text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1">Sensitivity ID</th>
                  <th>Dataset</th>
                  <th>Target Params</th>
                  <th className="text-right">Stability Index</th>
                  <th>Overfitting Risk</th>
                </tr>
              </thead>
              <tbody>
                {overview.sensitivity.map((s) => (
                  <tr key={s.sens_id} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{s.sens_id}</td>
                    <td>{s.dataset_id}</td>
                    <td>{s.target_parameter}</td>
                    <td className="text-right">{Number(s.stability_index).toFixed(3)}</td>
                    <td className={s.overfitting_risk === 'LOW' ? 'text-emerald-400' : 'text-amber-300'}>{s.overfitting_risk}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN J: EXPERIMENT REGISTRY */}
      {screen === 'J_EXPERIMENT_REGISTRY' && overview && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 overflow-x-auto">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
            Immutable Optimization Experiments &amp; Model Versions
          </h2>
          <table className="w-full text-left font-mono text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Experiment ID</th>
                <th>Type</th>
                <th>Engine</th>
                <th>Model</th>
                <th className="text-right">Trades</th>
                <th className="text-right">E[R]</th>
                <th>Hash</th>
              </tr>
            </thead>
            <tbody>
              {overview.experiments.map((ex) => (
                <tr key={ex.experiment_id} className="border-b border-[#292E38]/50">
                  <td className="py-1.5 text-[#F4D675]">{ex.experiment_id}</td>
                  <td>{ex.experiment_type}</td>
                  <td>{ex.engine_id}</td>
                  <td>{ex.model_version}</td>
                  <td className="text-right">{ex.total_trades}</td>
                  <td className="text-right">{Number(ex.net_expectancy_r).toFixed(3)}R</td>
                  <td className="text-[#9298A5]">{String(ex.reproducibility_hash).slice(0, 14)}...</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* SCREEN K: DATA MANAGEMENT & INSTRUMENT SPEC */}
      {screen === 'K_DATA_MANAGEMENT' && overview && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">Ingest Historical XAUUSD CSV (14 Validation Gates)</h2>
            <div className="flex gap-2 text-xs">
              <input value={csvName} onChange={(e) => setCsvName(e.target.value)} className="flex-1 rounded border border-[#292E38] bg-[#08090D] p-2" placeholder="Dataset Name" />
              <select value={csvTimeframe} onChange={(e) => setCsvTimeframe(e.target.value as any)} className="rounded border border-[#292E38] bg-[#08090D] p-2 font-mono">
                <option value="M15">M15</option>
                <option value="H1">H1</option>
                <option value="H4">H4</option>
                <option value="M5">M5</option>
                <option value="M1">M1</option>
              </select>
            </div>
            <textarea
              value={csvBody}
              onChange={(e) => setCsvBody(e.target.value)}
              rows={5}
              placeholder="timestamp,open,high,low,close,spread,volume"
              className="w-full rounded border border-[#292E38] bg-[#08090D] p-2 font-mono text-[11px]"
            />
            <button type="button" onClick={ingestCustomCsv} className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
              Validate &amp; Ingest Dataset
            </button>
          </div>

          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">Instrument Specifications (XAUUSD Configurable)</h2>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <input value={newSpecId} onChange={(e) => setNewSpecId(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
              <input type="number" value={newContractSize} onChange={(e) => setNewContractSize(Number(e.target.value))} className="rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
              <input type="number" value={newCommUsd} onChange={(e) => setNewCommUsd(Number(e.target.value))} className="rounded border border-[#292E38] bg-[#08090D] p-2 font-mono" />
            </div>
            <button type="button" onClick={createCustomSpec} className="rounded border border-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#F4D675]">
              Create Versioned Spec
            </button>
            <div className="space-y-1 text-[11px] font-mono text-[#9298A5]">
              {overview.specs.map((s) => (
                <div key={s.specId} className="border-b border-[#292E38]/60 py-1">
                  <strong className="text-[#F4D675]">{s.specId}</strong> · Contract={s.contractSize} · Tick={s.tickSize} · Comm=${s.commissionModel?.rateUsd}/lot
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SCREEN L: VALIDATION EVIDENCE (40 TESTS) */}
      {screen === 'L_VALIDATION_EVIDENCE' && overview && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Automated Validation Suite ({passedTestsCount}/{totalTestsCount} PASS · T01–T40)
            </h2>
            <button type="button" onClick={run40Tests} className="rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
              Execute All 40 Tests
            </button>
          </div>
          {lastTestRun && (
            <div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2 font-mono text-xs text-emerald-300">
              Latest Run: {lastTestRun.passed}/{lastTestRun.total} PASS @ {lastTestRun.executedAt}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1.5">Test ID</th>
                  <th>Category</th>
                  <th>Objective</th>
                  <th>Actual Result</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[11px]">
                {overview.tests.map((t) => (
                  <tr key={t.test_id} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{t.test_id}</td>
                    <td className="text-[#9298A5]">{t.category}</td>
                    <td className="font-en text-[#F5F5F5]">{t.objective}</td>
                    <td className="text-[#9298A5]">{t.actual_result}</td>
                    <td className={t.status === 'PASS' ? 'text-emerald-400 font-bold' : t.status === 'FAIL' ? 'text-[#E34D59] font-bold' : 'text-amber-300'}>
                      {t.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN M: INSTITUTIONAL INTEGRATION (12 PEERS) */}
      {screen === 'M_INSTITUTIONAL_INTEGRATION' && overview && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 overflow-x-auto">
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
            12 Institutional Peer Contracts (Strict Versioned Envelope)
          </h2>
          <table className="w-full text-left font-mono text-xs">
            <thead>
              <tr className="border-b border-[#292E38] text-[#9298A5]">
                <th className="py-1.5">Contract</th>
                <th>Source → Destination</th>
                <th>Availability</th>
                <th>Quality</th>
                <th>Rule Version</th>
                <th>Limitations</th>
              </tr>
            </thead>
            <tbody>
              {overview.contracts.map((c) => (
                <tr key={c.contractId} className="border-b border-[#292E38]/50">
                  <td className="py-1.5 text-[#F4D675]">{c.contractId}</td>
                  <td>{c.sourceId} → {c.destinationId}</td>
                  <td className={c.peerAvailability === 'NOT CONFIGURED' ? 'text-amber-300' : 'text-emerald-400'}>{c.peerAvailability}</td>
                  <td>{c.qualityStatus}</td>
                  <td>{c.ruleVersion}</td>
                  <td className="font-en text-[11px] text-[#9298A5]">{c.limitations?.join('; ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* SCREEN N: REPORTS CENTER (5 CATEGORIES + CSV & BINARY PDF) */}
      {screen === 'N_REPORTS_CENTER' && overview && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
              Generate 5 Official Institutional Reports (CSV &amp; Binary PDF 1.4)
            </h2>
            <div className="flex flex-wrap gap-2">
              {overview.reportCategories.map((rc) => (
                <button
                  key={rc.key}
                  type="button"
                  onClick={() => generateReport(rc.key)}
                  className="rounded border border-[#D4AF37]/50 bg-[#08090D] px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37] hover:text-[#08090D]"
                >
                  + {rc.title}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1.5">Report ID</th>
                  <th>Title</th>
                  <th>Dataset</th>
                  <th>Hash</th>
                  <th className="text-right">Export</th>
                </tr>
              </thead>
              <tbody>
                {overview.reports.map((r) => (
                  <tr key={r.report_id} className="border-b border-[#292E38]/50">
                    <td className="py-1.5 text-[#F4D675]">{r.report_id}</td>
                    <td className="font-en">{r.title}</td>
                    <td>{r.dataset_id}</td>
                    <td className="text-[#9298A5]">{String(r.report_hash).slice(0, 14)}...</td>
                    <td className="text-right space-x-2">
                      <button type="button" onClick={() => triggerDownload(r.report_id, 'csv')} className="inline-flex items-center gap-1 rounded border border-[#292E38] px-2 py-1 text-[10px] hover:border-[#D4AF37]">
                        <Download className="h-3 w-3" /> CSV
                      </button>
                      <button type="button" onClick={() => triggerDownload(r.report_id, 'pdf')} className="inline-flex items-center gap-1 rounded border border-[#D4AF37]/50 px-2 py-1 text-[10px] text-[#F4D675] hover:bg-[#D4AF37]/10">
                        <Download className="h-3 w-3" /> PDF
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN O: AUDIT & SECURITY */}
      {screen === 'O_AUDIT_SECURITY' && overview && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-[#F4D675]">
                <ShieldCheck className="h-4 w-4" />
                Zero Live-Trading / Zero Risk-Override Authority Probe &amp; Append-Only Audit Chain
              </div>
              <p className="mt-1 text-xs text-[#9298A5]">
                Chain Valid: {String(overview.auditChain.valid)} · Entries: {overview.auditChain.totalEntries}
              </p>
              {prohibitedProbeResult && (
                <div className="mt-2 font-mono text-xs text-emerald-400">{prohibitedProbeResult}</div>
              )}
            </div>
            <button type="button" onClick={probeProhibitedBoundary} className="rounded border border-[#E34D59] px-3 py-1.5 text-xs font-bold text-[#E34D59] hover:bg-[#E34D59]/10">
              Test Prohibited Live Order Guard (Expect 403)
            </button>
          </div>
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Immutable Audit Trail</h3>
            <table className="w-full text-left font-mono text-[11px]">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1">Audit ID</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>SHA-256 Hash</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {overview.auditLogs.slice(0, 20).map((a) => (
                  <tr key={a.audit_id} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{a.audit_id}</td>
                    <td>{a.actor_id}</td>
                    <td>{a.action}</td>
                    <td>{a.target_type}:{a.target_id}</td>
                    <td className="text-[#9298A5]">{String(a.record_hash).slice(0, 14)}...</td>
                    <td>{a.created_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCREEN P: SETTINGS */}
      {screen === 'P_SETTINGS' && overview && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[#F4D675]">
            EMP-007 Research Configuration &amp; Adapter Disclosure
          </h2>
          <div className="grid gap-3 md:grid-cols-2 text-xs">
            <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
              <div className="font-bold text-[#F4D675]">Backblaze B2 Object Storage Adapter</div>
              <div className="mt-1 font-mono text-amber-300">{overview.storageAdapter.mode}</div>
              <div className="mt-1 text-[11px] text-[#9298A5]">{overview.storageAdapter.limitation}</div>
            </div>
            <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
              <div className="font-bold text-[#F4D675]">Render PostgreSQL Ledger Compatibility</div>
              <div className="mt-1 font-mono text-amber-300">{overview.bigQueryAdapter.status}</div>
              <div className="mt-1 text-[11px] text-[#9298A5]">{overview.bigQueryAdapter.limitation}</div>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-1">Setting Key</th>
                  <th>Value</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {overview.settings.map((s) => (
                  <tr key={s.key} className="border-b border-[#292E38]/50">
                    <td className="py-1 text-[#F4D675]">{s.key}</td>
                    <td>{s.value_json}</td>
                    <td className="text-[#9298A5]">{s.updated_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function EquityCurveSvg({ points }: { points: Array<{ tradeNo: number; grossEquity: number; netEquity: number }> }) {
  const width = 760;
  const height = 180;
  const pad = 22;
  const vals = points.flatMap((p) => [p.grossEquity, p.netEquity]);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);

  const toPath = (key: 'grossEquity' | 'netEquity') =>
    points
      .map((p, idx) => {
        const x = pad + (idx / Math.max(1, points.length - 1)) * (width - pad * 2);
        const y = height - pad - ((p[key] - minV) / span) * (height - pad * 2);
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full">
      <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="#292E38" strokeWidth="1" />
      <path d={toPath('grossEquity')} fill="none" stroke="#9298A5" strokeWidth="1.5" strokeDasharray="4 3" />
      <path d={toPath('netEquity')} fill="none" stroke="#D4AF37" strokeWidth="2.2" />
      <text x={pad} y={14} fill="#D4AF37" fontSize="10" fontFamily="monospace">
        Solid Gold = Net Equity (After Costs) | Dashed = Gross Equity
      </text>
    </svg>
  );
}
