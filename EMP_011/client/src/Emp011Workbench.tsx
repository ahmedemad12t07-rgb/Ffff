import React, { useCallback, useEffect, useState } from 'react';
import { Languages, RefreshCw, ShieldCheck } from 'lucide-react';
import { OFFICIAL_26_UI_PAGES, type Emp011PageId } from '../../shared/constants/index';
import { apiRequest } from '../../../src/lib/api';
import { EMP011_I18N, type Emp011Lang } from './localization/i18n';
import type { Emp011OverviewResponse } from './types';
import {
  AccountConfigPageView,
  BrokerSpecsPageView,
  CapitalIntelligencePageView,
  CentVerificationPageView,
  DashboardPageView,
  RiskPolicyPageView,
} from './pages/AccountAndSpecsPages';
import {
  CurrencyConversionPageView,
  PositionSizingPageView,
  StopLossAndRiskSummaryPageView,
} from './pages/RiskMathPages';
import {
  DecisionHistoryPageView,
  EmergencyProtectionPageView,
  MonteCarloPageView,
  PortfolioAndCorrelationPageView,
  PreTradeValidationPageView,
  StressTestingPageView,
} from './pages/ProtectionAndSimPages';
import {
  AuditCenterPageView,
  DemoMonitoringPageView,
  GovernanceApprovalsPageView,
  HistoricalBacktestingPageView,
  InstitutionalReportsPageView,
  SystemHealthIntegrationsPageView,
} from './pages/GovernanceAuditBacktestPages';

export const Emp011Workbench: React.FC = () => {
  const [lang, setLang] = useState<Emp011Lang>('ar');
  const [activeSubPage, setActiveSubPage] = useState<Emp011PageId>('P01_DASHBOARD');
  const [filterText, setFilterText] = useState('');
  const [data, setData] = useState<Emp011OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  const t = EMP011_I18N[lang];

  const loadOverview = useCallback(async () => {
    try {
      setError(null);
      const res = await apiRequest<Emp011OverviewResponse>('/api/v1/emp011/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load EMP-011 overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const notify = (kind: 'ok' | 'err', msg: string) => {
    setNotice({ kind, msg });
  };

  const filteredPages = OFFICIAL_26_UI_PAGES.filter((p) => {
    if (!filterText.trim()) return true;
    const q = filterText.toLowerCase();
    return p.nameEn.toLowerCase().includes(q) || p.nameAr.includes(filterText) || p.id.toLowerCase().includes(q);
  });

  if (loading && !data) {
    return (
      <div className="flex min-h-[320px] items-center justify-center rounded-lg border border-[#292E38] bg-[#11141B] text-xs text-[#9298A5]">
        {t.loading}
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-lg border border-[#E34D59]/40 bg-[#11141B] p-6 text-xs text-[#E34D59]">{error}</div>
    );
  }

  if (!data) return null;

  const activeMeta = OFFICIAL_26_UI_PAGES.find((p) => p.id === activeSubPage) || OFFICIAL_26_UI_PAGES[0];

  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="space-y-5">
      {/* Institutional Header */}
      <header className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[#D4AF37]" />
              <h1 className="text-base font-bold text-[#F5F5F5]">{t.headerTitle}</h1>
            </div>
            <p className="text-xs text-[#9298A5]">{t.headerSubtitle}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[#9298A5]">
              <span>{t.managerAuthority}</span>
              <span>·</span>
              <span className="font-en text-[#F4D675]">{t.marketScope}</span>
              <span>·</span>
              <span className="font-en text-[#E34D59]">{t.readOnlyBadge}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              <Languages className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span>{t.langToggle}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[#D4AF37]/50 bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t.refreshBtn}</span>
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs ${
            notice.kind === 'ok'
              ? 'border-[#2EBD85]/40 bg-[#2EBD85]/10 text-[#2EBD85]'
              : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#E34D59]'
          }`}
        >
          <span>{notice.msg}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold">
            ×
          </button>
        </div>
      )}

      {/* 26-Page Navigation Rail + Active Page Canvas */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <aside className="xl:col-span-3 rounded-lg border border-[#292E38] bg-[#11141B] p-3 space-y-3">
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t.navSearchPlaceholder}
            className="w-full rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5] placeholder-[#9298A5]"
          />
          <div className="max-h-[620px] space-y-1 overflow-y-auto">
            {filteredPages.map((p) => {
              const active = activeSubPage === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActiveSubPage(p.id)}
                  className={`flex w-full items-center justify-between rounded px-2.5 py-2 text-start text-xs transition-colors ${
                    active ? 'bg-[#D4AF37] font-bold text-[#08090D]' : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
                  }`}
                >
                  <span className="truncate">{lang === 'ar' ? p.nameAr : p.nameEn}</span>
                  <span className={`font-mono-num text-[10px] ${active ? 'text-[#08090D]' : 'text-[#D4AF37]'}`}>
                    {String(p.num).padStart(2, '0')}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <section className="xl:col-span-9 space-y-4">
          <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
            <h2 className="text-sm font-bold text-[#F5F5F5]">
              <span className="font-mono-num text-[#D4AF37]">P{String(activeMeta.num).padStart(2, '0')}</span> ·{' '}
              {lang === 'ar' ? activeMeta.nameAr : activeMeta.nameEn}
            </h2>
            <span className="font-en text-[11px] text-[#9298A5]">{activeMeta.id}</span>
          </div>

          {activeSubPage === 'P01_DASHBOARD' && (
            <DashboardPageView
              lang={lang}
              data={data}
              onRefresh={loadOverview}
              onNotify={notify}
              onSelectPage={(id) => setActiveSubPage(id as Emp011PageId)}
            />
          )}
          {activeSubPage === 'P02_ACCOUNT_CONFIG' && (
            <AccountConfigPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P03_BROKER_SPECS' && (
            <BrokerSpecsPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P04_CENT_VERIFICATION' && (
            <CentVerificationPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P05_CAPITAL_INTELLIGENCE' && (
            <CapitalIntelligencePageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P06_RISK_POLICY' && (
            <RiskPolicyPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P07_POSITION_SIZING' && (
            <PositionSizingPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P08_STOP_LOSS_RISK' && (
            <StopLossAndRiskSummaryPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P08" />
          )}
          {activeSubPage === 'P09_TOTAL_OPEN_RISK' && (
            <StopLossAndRiskSummaryPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P09" />
          )}
          {activeSubPage === 'P10_MARGIN_INTELLIGENCE' && (
            <StopLossAndRiskSummaryPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P10" />
          )}
          {activeSubPage === 'P11_DRAWDOWN_MONITORING' && (
            <StopLossAndRiskSummaryPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P11" />
          )}
          {activeSubPage === 'P12_TRADING_COSTS' && (
            <StopLossAndRiskSummaryPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P12" />
          )}
          {activeSubPage === 'P13_CURRENCY_CONVERSION' && (
            <CurrencyConversionPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P14_PORTFOLIO_EXPOSURE' && (
            <PortfolioAndCorrelationPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P14" />
          )}
          {activeSubPage === 'P15_CORRELATION_RISK' && (
            <PortfolioAndCorrelationPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} mode="P15" />
          )}
          {activeSubPage === 'P16_STRESS_TESTING' && (
            <StressTestingPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P17_MONTE_CARLO' && (
            <MonteCarloPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P18_PRE_TRADE_VALIDATION' && (
            <PreTradeValidationPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P19_DECISION_HISTORY' && (
            <DecisionHistoryPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P20_EMERGENCY_PROTECTION' && (
            <EmergencyProtectionPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P21_GOVERNANCE_APPROVALS' && (
            <GovernanceApprovalsPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P22_AUDIT_CENTER' && (
            <AuditCenterPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P23_HISTORICAL_BACKTESTING' && (
            <HistoricalBacktestingPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P24_DEMO_MONITORING' && (
            <DemoMonitoringPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P25_INSTITUTIONAL_REPORTS' && (
            <InstitutionalReportsPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
          {activeSubPage === 'P26_SYSTEM_HEALTH' && (
            <SystemHealthIntegrationsPageView lang={lang} data={data} onRefresh={loadOverview} onNotify={notify} />
          )}
        </section>
      </div>
    </div>
  );
};
