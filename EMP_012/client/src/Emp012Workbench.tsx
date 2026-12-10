/**
 * EMP-012 – SUPREME QUANTITATIVE RISK & PROBABILITY ANALYST (26-Page Workbench)
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { OFFICIAL_26_UI_PAGES } from '../../config/constants';
import { apiRequest } from '../../../src/lib/api';
import {
  DataCleaningLogView,
  DatasetUploadCenterView,
  ExecutiveDashboardView,
  XauusdSpecRegistryView,
} from './pages/IngestionAndOverviewPages';
import {
  CorrelationDependencePageView,
  DescriptiveStatsPageView,
  DrawdownUnderwaterPageView,
  ExpectancyLabPageView,
  MonteCarloLabPageView,
  ReturnDistributionPageView,
  RiskOfRuinStudioPageView,
  StreakProbabilityPageView,
  VarCvarTailPageView,
  VolatilityRatiosPageView,
} from './pages/PerformanceAndRiskPages';
import {
  ConfidencePowerPageView,
  IndependentRecalculationPageView,
  InstitutionalGatesIntegrationsPageView,
  MultipleTestingPageView,
  OutOfSamplePageView,
  OverfittingLeakagePageView,
  ParameterSensitivityPageView,
  RegimeRiskPageView,
  ReportsGeminiPageView,
  RobustnessCostPageView,
  SettingsPermissionsAuditPageView,
  WalkForwardPageView,
} from './pages/ValidationAndGovernancePages';
import { NoDatasetBanner } from './components/PageHeaderAndStates';

const CATEGORIES = ['Overview', 'Ingestion', 'Performance', 'Risk & Tail', 'Validation', 'Governance'] as const;

export const Emp012Workbench: React.FC = () => {
  const [activePageId, setActivePageId] = useState<string>('executive-dashboard');
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [overview, setOverview] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyBenchmark, setBusyBenchmark] = useState(false);

  const loadOverview = useCallback(async (datasetOverride?: string) => {
    setLoading(true);
    setError(null);
    try {
      const dsParam = datasetOverride ?? selectedDatasetId;
      const query = dsParam ? `?datasetId=${encodeURIComponent(dsParam)}` : '';
      const res = await apiRequest<any>(`/api/v1/emp012/overview${query}`);
      setOverview(res);
      if (res?.dataset?.datasetId && !selectedDatasetId) {
        setSelectedDatasetId(res.dataset.datasetId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load EMP-012 quantitative state.');
    } finally {
      setLoading(false);
    }
  }, [selectedDatasetId]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleLoadBenchmark = async () => {
    setBusyBenchmark(true);
    try {
      const res = await apiRequest<any>('/api/v1/emp012/datasets/benchmark', { method: 'POST', body: '{}' });
      setSelectedDatasetId(res.dataset.datasetId);
      await loadOverview(res.dataset.datasetId);
    } finally {
      setBusyBenchmark(false);
    }
  };

  const activeMeta = OFFICIAL_26_UI_PAGES.find((p) => p.id === activePageId) ?? OFFICIAL_26_UI_PAGES[0];
  const engines = overview?.analysis?.engines;

  const renderPageBody = () => {
    if (loading && !overview) {
      return (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
          Evaluating 30 quantitative engines and verifying XAUUSD Cent provenance...
        </div>
      );
    }
    if (error) {
      return (
        <div className="rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 p-4 text-xs text-[#E34D59]">
          {error}
        </div>
      );
    }

    switch (activePageId) {
      case 'executive-dashboard':
        return (
          <ExecutiveDashboardView
            overview={overview}
            loading={busyBenchmark}
            onLoadBenchmark={handleLoadBenchmark}
            onNavigatePage={setActivePageId}
          />
        );
      case 'dataset-upload-validation':
        return (
          <DatasetUploadCenterView
            specs={overview?.specs || []}
            onDatasetImported={() => loadOverview()}
          />
        );
      case 'xauusd-cent-specs':
        return (
          <XauusdSpecRegistryView
            specs={overview?.specs || []}
            onSpecCreated={() => loadOverview()}
          />
        );
      case 'data-cleaning-normalization':
        return <DataCleaningLogView dataset={overview?.dataset} />;
      case 'settings-permissions':
        return (
          <SettingsPermissionsAuditPageView
            actorRole={overview?.actorRole || 'VIEWER'}
            auditLogs={overview?.auditLogs || []}
            auditChain={overview?.auditChain}
            onRefresh={() => loadOverview()}
          />
        );
      default:
        break;
    }

    if (!overview?.hasDataset || !engines) {
      return (
        <NoDatasetBanner
          onLoadBenchmark={handleLoadBenchmark}
          onGoUpload={() => setActivePageId('dataset-upload-validation')}
          loading={busyBenchmark}
        />
      );
    }

    switch (activePageId) {
      case 'descriptive-statistics':
        return <DescriptiveStatsPageView engines={engines} />;
      case 'expectancy-r-multiple':
        return <ExpectancyLabPageView engines={engines} />;
      case 'return-distribution':
        return <ReturnDistributionPageView engines={engines} />;
      case 'volatility-ratios':
        return <VolatilityRatiosPageView engines={engines} />;
      case 'drawdown-underwater':
        return <DrawdownUnderwaterPageView engines={engines} />;
      case 'streak-probability':
        return <StreakProbabilityPageView engines={engines} />;
      case 'monte-carlo-lab':
        return (
          <MonteCarloLabPageView
            datasetId={overview.dataset?.datasetId}
            defaultEngine={engines.ENGINE_009}
            jobs={overview.jobs || []}
            onRefresh={() => loadOverview()}
          />
        );
      case 'risk-of-ruin':
        return <RiskOfRuinStudioPageView engines={engines} />;
      case 'var-cvar-tail':
        return <VarCvarTailPageView engines={engines} />;
      case 'correlation-dependence':
        return <CorrelationDependencePageView engines={engines} />;
      case 'out-of-sample':
        return <OutOfSamplePageView datasetId={overview.dataset?.datasetId} engines={engines} />;
      case 'walk-forward':
        return <WalkForwardPageView datasetId={overview.dataset?.datasetId} engines={engines} />;
      case 'parameter-sensitivity':
        return <ParameterSensitivityPageView engines={engines} />;
      case 'overfitting-leakage':
        return <OverfittingLeakagePageView engines={engines} />;
      case 'multiple-testing':
        return <MultipleTestingPageView engines={engines} />;
      case 'confidence-power':
        return <ConfidencePowerPageView engines={engines} />;
      case 'regime-risk':
        return <RegimeRiskPageView engines={engines} />;
      case 'robustness-cost-erosion':
        return <RobustnessCostPageView engines={engines} />;
      case 'independent-recalculation':
        return <IndependentRecalculationPageView datasetId={overview.dataset?.datasetId} engines={engines} />;
      case 'institutional-gates-integrations':
        return (
          <InstitutionalGatesIntegrationsPageView
            datasetId={overview.dataset?.datasetId}
            gates={overview.analysis?.gates || []}
            integrations={overview.integrations || []}
            onRefresh={() => loadOverview()}
          />
        );
      case 'reports-evidence-ai':
        return (
          <ReportsGeminiPageView
            dataset={overview.dataset}
            reports={overview.reports || []}
            engines={engines}
            onRefresh={() => loadOverview()}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Institutional Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#D4AF37]/40 bg-[#08090D] text-[#F4D675]">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono-num text-xs font-bold text-[#D4AF37]">EMP-012</span>
              <h1 className="text-sm font-bold text-[#F5F5F5]">
                SUPREME QUANTITATIVE RISK &amp; PROBABILITY ANALYST
              </h1>
            </div>
            <p className="text-[11px] text-[#9298A5]">
              MGR-003 Direct Report · XAUUSD (M15/H1/H4) · Cent Account · 30 Engines · 16 Gates · 26 UI Pages
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedDatasetId}
            onChange={(e) => {
              setSelectedDatasetId(e.target.value);
              loadOverview(e.target.value);
            }}
            className="rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-xs text-[#F5F5F5]"
          >
            <option value="">-- Active Dataset --</option>
            {(overview?.datasets || []).map((ds: any) => (
              <option key={ds.datasetId} value={ds.datasetId}>
                {ds.name} ({ds.dataScope}, N={ds.tradeCount})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => loadOverview()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Grouped 26-Page Selector */}
      <div className="grid gap-4 lg:grid-cols-12">
        <aside className="rounded-lg border border-[#292E38] bg-[#11141B] p-3 lg:col-span-3">
          <div className="space-y-3">
            {CATEGORIES.map((cat) => (
              <div key={cat}>
                <div className="mb-1 px-2 text-[10px] font-bold uppercase tracking-wider text-[#9298A5]">
                  {cat}
                </div>
                <div className="space-y-0.5">
                  {OFFICIAL_26_UI_PAGES.filter((p) => p.category === cat).map((page) => {
                    const active = page.id === activePageId;
                    return (
                      <button
                        key={page.id}
                        type="button"
                        onClick={() => setActivePageId(page.id)}
                        className={`flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                          active
                            ? 'bg-[#D4AF37] font-bold text-[#08090D]'
                            : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
                        }`}
                      >
                        <span className="font-mono-num w-5 shrink-0 text-[10px] opacity-80">
                          {String(page.number).padStart(2, '0')}
                        </span>
                        <span className="truncate">{page.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Active Page Canvas */}
        <section className="space-y-4 lg:col-span-9">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-mono-num text-[10px] text-[#D4AF37]">
                  PAGE {String(activeMeta.number).padStart(2, '0')} / 26 · {activeMeta.category.toUpperCase()}
                </div>
                <h2 className="text-base font-bold text-[#F5F5F5]">{activeMeta.title}</h2>
                <p className="text-xs text-[#9298A5]">{activeMeta.subtitle}</p>
              </div>
            </div>
          </div>

          {renderPageBody()}
        </section>
      </div>
    </div>
  );
};
