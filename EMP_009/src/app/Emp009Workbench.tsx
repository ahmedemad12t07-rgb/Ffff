import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Globe, Lock, RefreshCw, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../../../src/lib/api';
import { EMP009_28_PAGES, type Emp009OverviewData, type Emp009PageKey } from '../components/Emp009Types';
import { EngineDetailPanel } from '../components/EngineDetailPanel';
import { MacroAnalyticsPages } from '../pages/MacroAnalyticsPages';
import { GovernanceAdminPages } from '../pages/GovernanceAdminPages';

const GROUP_LABELS: Record<string, string> = {
  CORE: 'Core & Ingestion (P01–P02)',
  ENGINES_01_15: 'Macro Engines 01–15 (P03–P17)',
  QUANT_CAUSAL: 'Quant, Causal & PIT (P18–P23)',
  GOVERNANCE: 'Reports, Gates & Admin (P24–P28)',
};

export const Emp009Workbench: React.FC = () => {
  const [activePage, setActivePage] = useState<Emp009PageKey>('P01_OVERVIEW');
  const [asOfIso, setAsOfIso] = useState<string>('2026-03-28T00:00:00Z');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [data, setData] = useState<Emp009OverviewData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [engineBusy, setEngineBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<Emp009OverviewData>(`/api/emp009/overview?asOfIso=${encodeURIComponent(asOfIso)}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load EMP-009 overview');
    } finally {
      setLoading(false);
    }
  }, [asOfIso]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleReRunEngine = useCallback(
    async (engineId: string) => {
      setEngineBusy(true);
      try {
        await apiRequest(`/api/emp009/engines/${encodeURIComponent(engineId)}/run`, {
          method: 'POST',
          body: JSON.stringify({ asOfIso }),
        });
        setNotice(`Re-executed ${engineId} as of ${asOfIso}`);
        await loadOverview();
      } catch (err) {
        setNotice(err instanceof Error ? err.message : `Failed to run ${engineId}`);
      } finally {
        setEngineBusy(false);
      }
    },
    [asOfIso, loadOverview]
  );

  const filteredPages = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return EMP009_28_PAGES;
    return EMP009_28_PAGES.filter((p) => p.label.toLowerCase().includes(q) || p.code.toLowerCase().includes(q));
  }, [searchTerm]);

  const currentPageMeta = EMP009_28_PAGES.find((p) => p.key === activePage) || EMP009_28_PAGES[0];

  if (loading && !data) {
    return (
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-8 text-center text-xs font-mono text-[#9298A5]">
        Loading EMP-009 TITAN GOLD MACROECONOMIC INTELLIGENCE (20 Engines · 28 Views)...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="border border-red-500/40 bg-red-500/10 rounded-lg p-6 space-y-3 text-xs">
        <div className="font-bold text-red-300">Failed to load EMP-009</div>
        <div className="text-red-200">{error}</div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="rounded bg-[#D4AF37] px-3 py-1.5 font-bold text-[#08090D]"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  const isEngine01to15Page = currentPageMeta.group === 'ENGINES_01_15' && currentPageMeta.engineId;
  const activeEngine = isEngine01to15Page
    ? data.engines.find((e) => e.engineId === currentPageMeta.engineId)
    : undefined;

  return (
    <div className="space-y-4" dir="ltr">
      {/* Top Institutional Header */}
      <div className="border border-[#292E38] bg-[#11141B] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-[#F4D675]">
                <Globe className="h-4 w-4 text-[#D4AF37]" />
                <span>{data.identity.employeeId} · {data.identity.officialName}</span>
              </span>
              <span className="rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-0.5 font-mono text-[10px] font-bold text-[#F4D675]">
                {data.identity.instrument} ONLY
              </span>
              <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                {data.exactEngineCount} / 20 ENGINES
              </span>
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#9298A5]">
              Direct Manager: {data.identity.directManager} · Executive Authority: {data.identity.executiveAuthority} · {data.identity.modelVersion}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="text-[11px] font-mono text-[#9298A5]">AsOf PIT:</label>
            <input
              type="text"
              value={asOfIso}
              onChange={(e) => setAsOfIso(e.target.value)}
              className="w-44 rounded border border-[#292E38] bg-[#08090D] px-2 py-1 font-mono text-[11px] text-[#F5F5F5]"
            />
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Non-Dismissible Governance & Boundary Bar */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[#292E38] pt-2.5 text-[11px] font-mono">
          <span className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-red-300">
            <ShieldAlert className="h-3 w-3" />
            <span>NO_TRADE_AUTHORITY (HTTP 403 ENFORCED)</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300">
            <Lock className="h-3 w-3" />
            <span>OFFLINE_BUILD_MODE = {String(data.offlineBuildMode).toUpperCase()}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300">
            <AlertTriangle className="h-3 w-3" />
            <span>DEMO BENCHMARK ISOLATED ({data.pitSummary.visibleRecords} visible · {data.pitSummary.futureHiddenCount} future hidden)</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
            <ShieldCheck className="h-3 w-3" />
            <span>AUDIT CHAIN: {data.auditChain.valid ? 'INTACT' : 'BROKEN'} ({data.auditChain.totalEntries})</span>
          </span>
        </div>

        {notice && (
          <div className="flex items-center justify-between rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs text-[#F4D675]">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{notice}</span>
            </span>
            <button type="button" onClick={() => setNotice(null)} className="text-[10px] underline">
              Dismiss
            </button>
          </div>
        )}
      </div>

      {/* Main 28-Page Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Mobile Page Selector */}
        <div className="xl:hidden border border-[#292E38] bg-[#11141B] rounded-lg p-3">
          <select
            value={activePage}
            onChange={(e) => setActivePage(e.target.value as Emp009PageKey)}
            className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-mono text-xs text-[#F4D675]"
          >
            {EMP009_28_PAGES.map((p) => (
              <option key={p.key} value={p.key}>
                {p.code} — {p.label}
              </option>
            ))}
          </select>
        </div>

        {/* Desktop 28-Page Sidebar */}
        <aside className="hidden xl:block xl:col-span-3 border border-[#292E38] bg-[#11141B] rounded-lg p-3 space-y-3 h-fit max-h-[82vh] overflow-y-auto">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[#9298A5] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter 28 pages..."
              className="w-full rounded border border-[#292E38] bg-[#08090D] pl-8 pr-2.5 py-1.5 text-xs text-[#F5F5F5]"
            />
          </div>

          {(['CORE', 'ENGINES_01_15', 'QUANT_CAUSAL', 'GOVERNANCE'] as const).map((groupKey) => {
            const items = filteredPages.filter((p) => p.group === groupKey);
            if (items.length === 0) return null;
            return (
              <div key={groupKey} className="space-y-1">
                <div className="px-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-[#9298A5]">
                  {GROUP_LABELS[groupKey]}
                </div>
                {items.map((p) => {
                  const selected = p.key === activePage;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setActivePage(p.key)}
                      className={`flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[11px] font-mono transition-colors ${
                        selected
                          ? 'bg-[#D4AF37] font-bold text-[#08090D]'
                          : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
                      }`}
                    >
                      <span className="shrink-0 opacity-80">{p.code}</span>
                      <span className="truncate">{p.label}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>

        {/* Active View Area */}
        <section className="xl:col-span-9 space-y-3 min-w-0">
          <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
            <h2 className="text-sm font-bold font-mono text-[#F4D675]">
              [{currentPageMeta.code}] {currentPageMeta.label}
            </h2>
            <span className="text-[11px] font-mono text-[#9298A5]">{currentPageMeta.group}</span>
          </div>

          {activeEngine ? (
            <EngineDetailPanel
              engine={activeEngine}
              indicators={data.indicators}
              observations={data.observations}
              onReRun={handleReRunEngine}
              busy={engineBusy}
            />
          ) : ['P24_REPORTS', 'P25_TESTING_GATES', 'P26_AUDIT', 'P27_CONTRACTS', 'P28_MONITORING_ADMIN'].includes(activePage) ? (
            <GovernanceAdminPages
              pageKey={activePage}
              data={data}
              onRefresh={loadOverview}
              setNotice={(m) => setNotice(m)}
            />
          ) : (
            <MacroAnalyticsPages
              pageKey={activePage}
              data={data}
              onRefresh={loadOverview}
              onNavigate={(p) => setActivePage(p)}
              setNotice={(m) => setNotice(m)}
            />
          )}
        </section>
      </div>
    </div>
  );
};
