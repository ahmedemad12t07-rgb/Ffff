/**
 * EMP-013 – TITAN EXECUTION INTEGRITY MONITOR (18-Page Bilingual RTL/LTR Workbench)
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { OFFICIAL_18_UI_PAGES, type Emp013ReportType, type OrderState } from '../../config/constants';
import { apiRequest } from '../../../src/lib/api';
import { EMP013_I18N, type Emp013Lang } from './i18n/translations';
import { StateBanner, StatusLabel } from './components/StatusAndCharts';
import {
  BrokerConnectivityPage,
  DuplicateDetectionPage,
  ExecutiveDashboardPage,
  LiveExecutionMonitorPage,
  OrderLifecyclePage,
  SlippageSpreadPage,
} from './pages/DashboardAndLifecyclePages';
import {
  AccountConsistencyPage,
  EmergencyHaltCenterPage,
  ExecutionCostAnalysisPage,
  IncidentCenterPage,
  PartialFillsPage,
  PositionsReconciliationPage,
  SlTpVerificationPage,
} from './pages/IntegrityAndProtectionPages';
import {
  AuditEvidencePage,
  ContractSpecificationsPage,
  ReportsAndGeminiPage,
  SettingsPermissionsPage,
  TestCenter35Page,
} from './pages/GovernanceAndReportsPages';

const CATEGORIES = ['Overview', 'Lifecycle', 'Integrity', 'Protection', 'Governance'] as const;

export const Emp013Workbench: React.FC = () => {
  const [lang, setLang] = useState<Emp013Lang>('ar');
  const [activePageId, setActivePageId] = useState<string>('executive-dashboard');
  const [overview, setOverview] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const t = EMP013_I18N[lang];

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<any>('/api/v1/emp013/overview');
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load EMP-013 execution monitor.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const withRefresh = async <T,>(fn: () => Promise<T>): Promise<T> => {
    setBusy(true);
    setError(null);
    try {
      const result = await fn();
      await loadOverview();
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'EMP-013 action failed.';
      setError(msg);
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const renderPage = () => {
    if (loading && !overview) {
      return (
        <div className="border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
          {t.loading}
        </div>
      );
    }
    switch (activePageId) {
      case 'executive-dashboard':
        return (
          <ExecutiveDashboardPage
            overview={overview}
            lang={lang}
            busy={busy}
            onNavigatePage={setActivePageId}
            onModeSwitch={async (mode) => {
              await withRefresh(() =>
                apiRequest('/api/v1/emp013/mode', { method: 'POST', body: JSON.stringify({ mode }) })
              );
            }}
          />
        );
      case 'order-lifecycle':
        return (
          <OrderLifecyclePage
            overview={overview}
            lang={lang}
            onTransition={async (orderId, newState: OrderState, reason) => {
              await withRefresh(() =>
                apiRequest(`/api/v1/emp013/orders/${encodeURIComponent(orderId)}/transition`, {
                  method: 'POST',
                  body: JSON.stringify({ newState, reason, source: 'EMP013_WORKBENCH' }),
                })
              );
            }}
          />
        );
      case 'live-execution-monitor':
        return (
          <LiveExecutionMonitorPage
            overview={overview}
            lang={lang}
            busy={busy}
            onSubmitOrder={(payload) =>
              withRefresh(() =>
                apiRequest('/api/v1/emp013/orders/monitor', {
                  method: 'POST',
                  body: JSON.stringify(payload),
                })
              )
            }
          />
        );
      case 'broker-connectivity':
        return (
          <BrokerConnectivityPage
            overview={overview}
            lang={lang}
            busy={busy}
            onProbeBridge={async () => {
              await withRefresh(() => apiRequest('/api/v1/emp013/bridge/probe', { method: 'POST', body: '{}' }));
            }}
          />
        );
      case 'duplicate-detection':
        return <DuplicateDetectionPage overview={overview} lang={lang} />;
      case 'slippage-spread':
        return <SlippageSpreadPage overview={overview} lang={lang} />;
      case 'partial-fills':
        return (
          <PartialFillsPage
            overview={overview}
            onIngestFill={(orderId, payload) =>
              withRefresh(() =>
                apiRequest(`/api/v1/emp013/orders/${encodeURIComponent(orderId)}/fills`, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                })
              )
            }
          />
        );
      case 'sl-tp-verification':
        return <SlTpVerificationPage overview={overview} lang={lang} />;
      case 'positions-reconciliation':
        return (
          <PositionsReconciliationPage
            overview={overview}
            lang={lang}
            busy={busy}
            onRunReconcile={async () => {
              await withRefresh(() => apiRequest('/api/v1/emp013/reconcile', { method: 'POST', body: '{}' }));
            }}
          />
        );
      case 'account-consistency':
        return <AccountConsistencyPage overview={overview} />;
      case 'incident-center':
        return (
          <IncidentCenterPage
            overview={overview}
            onResolveIncident={async (incidentId) => {
              await withRefresh(() =>
                apiRequest(`/api/v1/emp013/incidents/${encodeURIComponent(incidentId)}/resolve`, {
                  method: 'POST',
                  body: '{}',
                })
              );
            }}
          />
        );
      case 'emergency-halt-center':
        return (
          <EmergencyHaltCenterPage
            overview={overview}
            lang={lang}
            onHaltAction={async (action, payload) => {
              await withRefresh(() =>
                apiRequest(`/api/v1/emp013/halt/${action}`, { method: 'POST', body: JSON.stringify(payload) })
              );
            }}
          />
        );
      case 'execution-cost-analysis':
        return <ExecutionCostAnalysisPage overview={overview} />;
      case 'contract-specifications':
        return (
          <ContractSpecificationsPage
            overview={overview}
            onCreateSpec={async (payload) => {
              await withRefresh(() =>
                apiRequest('/api/v1/emp013/specs', { method: 'POST', body: JSON.stringify(payload) })
              );
            }}
          />
        );
      case 'audit-evidence':
        return (
          <AuditEvidencePage
            overview={overview}
            onAppendCorrection={async (payload) => {
              await withRefresh(() =>
                apiRequest('/api/v1/emp013/evidence/correction', { method: 'POST', body: JSON.stringify(payload) })
              );
            }}
          />
        );
      case 'test-center':
        return (
          <TestCenter35Page
            overview={overview}
            lang={lang}
            busy={busy}
            onRun35Tests={async () => {
              await withRefresh(() => apiRequest('/api/v1/emp013/tests/run-35', { method: 'POST', body: '{}' }));
            }}
          />
        );
      case 'reports':
        return (
          <ReportsAndGeminiPage
            overview={overview}
            lang={lang}
            onGenerateReport={async (reportType: Emp013ReportType) => {
              await withRefresh(() =>
                apiRequest('/api/v1/emp013/reports/generate', {
                  method: 'POST',
                  body: JSON.stringify({ reportType }),
                })
              );
            }}
            onAskGemini={async (question, language) => {
              const res = await apiRequest<{ explanation: string }>('/api/v1/emp013/explain', {
                method: 'POST',
                body: JSON.stringify({ question, language }),
              });
              return res.explanation;
            }}
          />
        );
      case 'settings-permissions':
      default:
        return (
          <SettingsPermissionsPage
            overview={overview}
            onDispatchIntegration={async (unitId) => {
              await withRefresh(() =>
                apiRequest(`/api/v1/emp013/integrations/${encodeURIComponent(unitId)}/dispatch`, {
                  method: 'POST',
                  body: '{}',
                })
              );
            }}
            onVerifyBackup={() => apiRequest('/api/v1/emp013/backup/verify', { method: 'POST', body: '{}' })}
          />
        );
    }
  };

  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="space-y-4">
      {/* Header Ribbon */}
      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[#F4D675]">
              <ShieldCheck className="h-5 w-5" />
              <h1 className="text-sm font-bold sm:text-base">{t.brandTitle}</h1>
            </div>
            <p className="mt-1 text-xs text-[#9298A5]">{t.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusLabel
              tone={overview?.isHalted ? 'bad' : 'ok'}
              text={`${t.haltStatus}: ${overview?.latestHalt?.state || 'NORMAL'}`}
            />
            <StatusLabel tone="info" text={`${t.modeLabel}: ${overview?.activeMode || 'SIMULATION'}`} />
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
              className="border border-[#292E38] bg-[#151922] px-2.5 py-1 font-mono text-xs text-[#F4D675]"
            >
              {lang === 'ar' ? 'EN / LTR' : 'AR / RTL'}
            </button>
            <button
              type="button"
              disabled={loading || busy}
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1.5 border border-[#D4AF37]/50 bg-[#151922] px-2.5 py-1 text-xs font-semibold text-[#F4D675]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t.refresh}</span>
            </button>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2 border-t border-[#292E38] pt-2.5 text-[11px] font-semibold text-[#F28B93]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{t.realTradingBanner}</span>
        </div>
      </div>

      {error && <StateBanner type="error" title="EMP-013 Guard / API Notice" detail={error} />}

      {/* 18 Official Pages Navigation Matrix */}
      <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-3">
        {CATEGORIES.map((cat) => (
          <div key={cat} className="flex flex-wrap items-center gap-1.5">
            <span className="w-32 shrink-0 text-[11px] font-bold text-[#D4AF37]">
              {t.categories[cat]}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {OFFICIAL_18_UI_PAGES.filter((p) => p.category === cat).map((p) => {
                const active = activePageId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setActivePageId(p.id)}
                    className={`border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      active
                        ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]'
                        : 'border-[#292E38] bg-[#151922] text-[#9298A5] hover:text-[#F5F5F5]'
                    }`}
                  >
                    {p.number}. {lang === 'ar' ? p.titleAr : p.titleEn}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Active Page Content */}
      {renderPage()}
    </div>
  );
};
