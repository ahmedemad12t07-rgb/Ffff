import React, { useState } from 'react';
import { ShieldAlert, CheckCircle2, AlertTriangle, RefreshCw, Database, Lock } from 'lucide-react';
import { apiRequest } from '../../../../src/lib/api';
import { EMP011_I18N, tr } from '../localization/i18n';
import type { Emp011PageProps } from '../types';

export const DashboardPageView: React.FC<Emp011PageProps & { onSelectPage: (id: string) => void }> = ({
  lang,
  data,
  onRefresh,
  onSelectPage,
}) => {
  const t = EMP011_I18N[lang];
  const eng001 = data.engines.results.find((e) => e.engineId === 'ENG-001');
  const eng003 = data.engines.results.find((e) => e.engineId === 'ENG-003');
  const eng009 = data.engines.results.find((e) => e.engineId === 'ENG-009');
  const eng010 = data.engines.results.find((e) => e.engineId === 'ENG-010');
  const passedGates = data.gates.filter((g) => g.status === 'PASSED').length;
  const passedTests = data.testResults.filter((r) => r.status === 'PASS').length;

  return (
    <div className="space-y-6">
      {/* Fail-Closed Governance Banners */}
      {(!data.account || data.account.centVerificationStatus !== 'VERIFIED' || !data.activePolicy) && (
        <div className="rounded-lg border border-[#D4AF37]/40 bg-[#151922] p-4 text-xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F4D675]" />
            <div className="space-y-1">
              <div className="font-bold text-[#F4D675]">{t.verifiedOnlyNote}</div>
              {(!data.account || data.account.centVerificationStatus !== 'VERIFIED') && (
                <div className="text-[#9298A5]">• {t.centUnverifiedWarning}</div>
              )}
              {!data.activePolicy && <div className="text-[#9298A5]">• {t.policyMissingWarning}</div>}
              <div className="text-[#9298A5]">• {t.executionProhibitedNotice}</div>
            </div>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9298A5]">{t.statusLabel}</div>
          <div className="mt-2 font-en text-base font-bold text-[#F4D675]">{data.operationalStatus}</div>
          <div className="mt-1 text-xs text-[#9298A5]">
            {tr(lang, 'حالة الحساب:', 'Account Status:')}{' '}
            <span className="font-en text-[#F5F5F5]">{data.account?.accountStatus || 'NOT_ESTABLISHED'}</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9298A5]">
            {t.protectionLevelLabel}
          </div>
          <div
            className={`mt-2 font-en text-base font-bold ${
              data.haltState.halted ? 'text-[#E34D59]' : 'text-[#2EBD85]'
            }`}
          >
            {data.haltState.protectionLevel}
          </div>
          <div className="mt-1 text-xs text-[#9298A5]">
            {tr(lang, 'صلاحية الدور:', 'Actor Role:')} <span className="font-en text-[#F5F5F5]">{data.actorRole}</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9298A5]">{t.accountUnitLabel}</div>
          <div className="mt-2 font-en text-base font-bold text-[#F5F5F5]">
            {data.account?.centVerificationStatus || 'ACCOUNT_SPECIFICATION_UNVERIFIED'}
          </div>
          <div className="mt-1 font-mono-num text-xs text-[#9298A5]" dir="ltr">
            {data.account
              ? `${data.account.equity} ${data.account.displayCurrency} (scale=${data.account.moneyScale || 'UNVERIFIED'})`
              : t.noData}
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9298A5]">{t.policyStatusLabel}</div>
          <div className="mt-2 font-en text-base font-bold text-[#F5F5F5]">
            {data.activePolicy ? `v${data.activePolicy.version} · APPROVED` : 'RISK_POLICY_NOT_CONFIGURED'}
          </div>
          <div className="mt-1 font-mono-num text-xs text-[#9298A5]">
            {tr(lang, 'بوابات القبول:', 'Acceptance Gates:')} {passedGates}/{data.gates.length}
          </div>
        </div>
      </div>

      {/* Infrastructure & Audit Integrity Summary */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs">
          <div className="flex items-center justify-between text-[#9298A5]">
            <span>{t.auditChainLabel}</span>
            <Lock className="h-4 w-4 text-[#D4AF37]" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className={`font-en font-bold ${data.auditChain.valid ? 'text-[#2EBD85]' : 'text-[#E34D59]'}`}>
              {data.auditChain.valid ? 'SHA-256 VERIFIED' : 'CHAIN_BROKEN'}
            </span>
            <span className="font-mono-num text-[#9298A5]">{data.auditChain.totalEntries} events</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs">
          <div className="flex items-center justify-between text-[#9298A5]">
            <span>{t.postgresLabel}</span>
            <Database className="h-4 w-4 text-[#D4AF37]" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className={`font-en font-bold ${data.postgresql.connected ? 'text-[#2EBD85]' : 'text-[#F4D675]'}`}>
              {data.postgresql.status}
            </span>
            <span className="font-en text-[#9298A5]">SQLite: ACTIVE</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs">
          <div className="flex items-center justify-between text-[#9298A5]">
            <span>{tr(lang, 'حالة الاختبارات والمحركات', 'Engines & Automated Tests')}</span>
            <CheckCircle2 className="h-4 w-4 text-[#D4AF37]" />
          </div>
          <div className="mt-2 flex items-baseline justify-between font-mono-num">
            <span className="text-[#F5F5F5]">
              {data.engines.summary.total} {tr(lang, 'محركاً', 'Engines')} · OK:{data.engines.summary.ok}
            </span>
            <span className="text-[#9298A5]">
              Tests: {data.testResults.length > 0 ? `${passedTests}/${data.testResults.length}` : 'NOT_RUN'}
            </span>
          </div>
        </div>
      </div>

      {/* Quick Telemetry Strip (ENG-001, ENG-003, ENG-009, ENG-010) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#F5F5F5]">
              {tr(lang, 'حالة المحركات الحتمية الـ 25', '25 Deterministic Capital Engines')}
            </h3>
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[#292E38] px-2.5 py-1 text-[11px] text-[#9298A5] hover:text-[#F4D675]"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t.refreshBtn}</span>
            </button>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-[#292E38]/60 text-xs">
            {data.engines.results.map((eng) => (
              <div key={eng.engineId} className="flex items-center justify-between py-2">
                <div>
                  <span className="font-mono-num font-bold text-[#D4AF37]">{eng.engineId}</span>{' '}
                  <span className="text-[#F5F5F5]">{eng.engineName}</span>
                </div>
                <span
                  className={`font-en text-[11px] font-bold ${
                    eng.status === 'OK'
                      ? 'text-[#2EBD85]'
                      : eng.status === 'WARNING'
                      ? 'text-[#F4D675]'
                      : 'text-[#E34D59]'
                  }`}
                >
                  {eng.status}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-3 text-xs">
          <h3 className="text-sm font-bold text-[#F5F5F5]">
            {tr(lang, 'ملخص التحقق التأسيسي السريع', 'Quick Verification Summary')}
          </h3>
          <div className="space-y-2 text-[#9298A5]">
            <div>
              <span className="font-en text-[#D4AF37]">ENG-001:</span>{' '}
              {(eng001?.data as { verificationStatus?: string } | undefined)?.verificationStatus || 'UNVERIFIED'}
            </div>
            <div>
              <span className="font-en text-[#D4AF37]">ENG-003:</span>{' '}
              {eng003?.status === 'OK'
                ? JSON.stringify(eng003.data)
                : tr(lang, 'بانتظار توثيق رصيد الحساب ومقياس السنت.', 'Awaiting verified balance & Cent scale.')}
            </div>
            <div>
              <span className="font-en text-[#D4AF37]">ENG-009:</span> {eng009?.status} ·{' '}
              {eng009?.errors[0] || tr(lang, 'مراقبة التراجع نشطة', 'Drawdown monitoring active')}
            </div>
            <div>
              <span className="font-en text-[#D4AF37]">ENG-010:</span> {eng010?.status} ·{' '}
              {eng010?.errors[0] || tr(lang, 'مراقبة الهامش نشطة', 'Margin monitoring active')}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              onClick={() => onSelectPage('P02_ACCOUNT_CONFIG')}
              className="whitespace-nowrap rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              {tr(lang, 'P02 إعداد الحساب', 'P02 Account Setup')}
            </button>
            <button
              type="button"
              onClick={() => onSelectPage('P06_RISK_POLICY')}
              className="whitespace-nowrap rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              {tr(lang, 'P06 سياسة المخاطر', 'P06 Risk Policy')}
            </button>
            <button
              type="button"
              onClick={() => onSelectPage('P18_PRE_TRADE_VALIDATION')}
              className="whitespace-nowrap rounded bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
            >
              {tr(lang, 'P18 بوابة التحقق', 'P18 Pre-Trade Gate')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const AccountConfigPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [form, setForm] = useState({
    accountId: data.account?.accountId || 'CENT-DEMO-001',
    accountType: (data.account?.accountType || 'CENT') as 'CENT' | 'STANDARD' | 'DEMO',
    brokerAccountType: data.account?.brokerAccountType || 'MT5_CENT_HEDGED',
    accountCurrency: data.account?.accountCurrency || 'USC',
    displayCurrency: data.account?.displayCurrency || 'USC',
    displayUnit: data.account?.displayUnit || 'US_CENT',
    moneyScale: data.account?.moneyScale || '100',
    centConversionVerified: data.account?.centConversionVerified ?? false,
    centVerificationSource: data.account?.centVerificationSource || 'BROKER_CONTRACT_SPEC_DOC',
    balance: data.account?.balance || '100000',
    equity: data.account?.equity || '100000',
    credit: data.account?.credit || '0',
    freeMargin: data.account?.freeMargin || '100000',
    usedMargin: data.account?.usedMargin || '0',
    realizedPnlToday: data.account?.realizedPnlToday || '0',
    floatingPnl: data.account?.floatingPnl || '0',
    peakEquity: data.account?.peakEquity || '100000',
    dailyStartingEquity: data.account?.dailyStartingEquity || '100000',
    dailyResetTimezone: data.account?.dailyResetTimezone || 'UTC',
    consecutiveLosses: String(data.account?.consecutiveLosses ?? 0),
    leverage: String(data.account?.leverage ?? 100),
    accountStatus: (data.account?.accountStatus === 'HALTED' ? 'HALTED' : 'ACTIVE') as 'ACTIVE' | 'READ_ONLY' | 'HALTED',
    broker: data.account?.broker || 'EXNESS_CENT_READONLY',
    platform: data.account?.platform || 'MT5',
    accountUnitConvention: data.account?.accountUnitConvention || '100 USC = 1 USD',
    source: 'VERIFIED_OPERATOR_SNAPSHOT',
  });

  const [quote, setQuote] = useState({
    bid: data.market?.bid || '2650.00',
    ask: data.market?.ask || '2650.30',
    spreadPoints: data.market?.spreadPoints || '30',
    source: 'XAUUSD_M15_QUOTE',
  });
  const [busy, setBusy] = useState(false);

  const submitSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/account/snapshot', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          consecutiveLosses: Number(form.consecutiveLosses),
          leverage: Number(form.leverage),
          timestampUtc: new Date().toISOString(),
        }),
      });
      onNotify('ok', tr(lang, 'تم حفظ لقطة الحساب والتحقق منها.', 'Account snapshot recorded & validated.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const submitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/emp011/market-snapshot', {
        method: 'POST',
        body: JSON.stringify({
          symbol: 'XAUUSD',
          ...quote,
          timestampUtc: new Date().toISOString(),
          maxAgeSeconds: 300,
          isDemo: true,
        }),
      });
      onNotify('ok', tr(lang, 'تم تحديث تسعير XAUUSD الفعلي.', 'XAUUSD quote snapshot saved.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <form onSubmit={submitSnapshot} className="lg:col-span-2 rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'إعداد وتسجيل لقطة الحساب الموثقة (ENG-001)', 'Verified Account Snapshot (ENG-001)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          <label className="space-y-1">
            <span className="text-[#9298A5]">Account ID</span>
            <input
              value={form.accountId}
              onChange={(e) => setForm({ ...form, accountId: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Account Type</span>
            <select
              value={form.accountType}
              onChange={(e) => setForm({ ...form, accountType: e.target.value as 'CENT' | 'STANDARD' | 'DEMO' })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            >
              <option value="CENT">CENT</option>
              <option value="STANDARD">STANDARD</option>
              <option value="DEMO">DEMO</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Account Currency</span>
            <input
              value={form.accountCurrency}
              onChange={(e) => setForm({ ...form, accountCurrency: e.target.value, displayCurrency: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Balance</span>
            <input
              value={form.balance}
              onChange={(e) => setForm({ ...form, balance: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Equity</span>
            <input
              value={form.equity}
              onChange={(e) => setForm({ ...form, equity: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Peak Equity</span>
            <input
              value={form.peakEquity}
              onChange={(e) => setForm({ ...form, peakEquity: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Daily Starting Equity</span>
            <input
              value={form.dailyStartingEquity}
              onChange={(e) => setForm({ ...form, dailyStartingEquity: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Free Margin</span>
            <input
              value={form.freeMargin}
              onChange={(e) => setForm({ ...form, freeMargin: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Used Margin</span>
            <input
              value={form.usedMargin}
              onChange={(e) => setForm({ ...form, usedMargin: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Money Scale (100 = 1 USD)</span>
            <input
              value={form.moneyScale}
              onChange={(e) => setForm({ ...form, moneyScale: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Leverage</span>
            <input
              value={form.leverage}
              onChange={(e) => setForm({ ...form, leverage: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Consecutive Losses</span>
            <input
              value={form.consecutiveLosses}
              onChange={(e) => setForm({ ...form, consecutiveLosses: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs text-[#F5F5F5]">
          <input
            type="checkbox"
            checked={form.centConversionVerified}
            onChange={(e) => setForm({ ...form, centConversionVerified: e.target.checked })}
          />
          <span>
            {tr(
              lang,
              'تم تأكيد معامل تحويل السنت بدليل رسمي من الوسيط (Cent Conversion Verified)',
              'Explicit Broker Cent Conversion Evidence Verified'
            )}
          </span>
        </label>

        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] disabled:opacity-50"
        >
          {t.saveSnapshotBtn}
        </button>
      </form>

      <form onSubmit={submitQuote} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F5F5F5]">
          {tr(lang, 'لقطة تسعير السوق XAUUSD', 'XAUUSD Market Quote Snapshot')}
        </h3>
        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="text-[#9298A5]">Bid</span>
            <input
              value={quote.bid}
              onChange={(e) => setQuote({ ...quote, bid: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[#9298A5]">Ask</span>
            <input
              value={quote.ask}
              onChange={(e) => setQuote({ ...quote, ask: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[#9298A5]">Spread (Points)</span>
            <input
              value={quote.spreadPoints}
              onChange={(e) => setQuote({ ...quote, spreadPoints: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="w-full whitespace-nowrap rounded border border-[#D4AF37] px-3 py-2 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/10"
        >
          {t.saveMarketQuoteBtn}
        </button>
      </form>
    </div>
  );
};

export const BrokerSpecsPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const s = data.activeSpec;
  const [form, setForm] = useState({
    specId: s?.specId || 'SPEC-XAUUSD-CENT-V1',
    symbol: 'XAUUSD',
    contractSize: s?.contractSize || '1',
    tickSize: s?.tickSize || '0.01',
    tickValue: s?.tickValue || '1',
    profitCurrency: s?.profitCurrency || 'USC',
    marginCurrency: s?.marginCurrency || 'USC',
    contractCurrency: 'XAU',
    minVolume: s?.minVolume || '0.01',
    maxVolume: s?.maxVolume || '100',
    volumeStep: s?.volumeStep || '0.01',
    marginRequirementMode: (s?.marginRequirementMode || 'LEVERAGE_BASED') as
      | 'LEVERAGE_BASED'
      | 'FIXED_PER_LOT'
      | 'PERCENTAGE',
    marginRateOrLeverage: s?.marginRateOrLeverage || '100',
    initialMarginPerLot: s?.initialMarginPerLot || '',
    stopLevelPoints: s?.stopLevelPoints || '10',
    commissionModel: (s?.commissionModel || 'PER_LOT_ROUND_TURN') as
      | 'NONE'
      | 'PER_LOT_ROUND_TURN'
      | 'PER_LOT_PER_SIDE'
      | 'FIXED_PER_TRADE'
      | 'TIERED',
    commissionValue: s?.commissionValue || '0',
    swapLongPerLot: s?.swapLongPerLot || '-0.5',
    swapShortPerLot: s?.swapShortPerLot || '-0.3',
    swapMode: (s?.swapMode || 'CURRENCY') as 'POINTS' | 'CURRENCY' | 'PERCENTAGE',
    contractCalculationMode: (s?.contractCalculationMode || 'METALS_CFD') as 'FOREX_CFD' | 'METALS_CFD' | 'FUTURES',
    executionSpecification: s?.executionSpecification || 'MARKET_EXECUTION_CENT_XAUUSD',
    source: 'VERIFIED_BROKER_CONTRACT_SHEET',
    verified: true,
    version: s?.version || '1.0.0',
  });
  const [busy, setBusy] = useState(false);

  const submitSpec = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/broker/specifications/validate', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          initialMarginPerLot: form.initialMarginPerLot.trim() ? form.initialMarginPerLot : null,
          tradingSessions: [{ session: '24/5', openUtc: '00:00', closeUtc: '23:59' }],
          verificationTimestampUtc: new Date().toISOString(),
        }),
      });
      onNotify('ok', tr(lang, 'تم التحقق من مواصفات الوسيط وحفظها.', 'Broker specification validated & saved.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={submitSpec} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'مواصفات عقد الوسيط XAUUSD (ENG-002)', 'XAUUSD Broker Contract Specifications (ENG-002)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
          <label className="space-y-1">
            <span className="text-[#9298A5]">Contract Size</span>
            <input
              value={form.contractSize}
              onChange={(e) => setForm({ ...form, contractSize: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Tick Size</span>
            <input
              value={form.tickSize}
              onChange={(e) => setForm({ ...form, tickSize: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Tick Value</span>
            <input
              value={form.tickValue}
              onChange={(e) => setForm({ ...form, tickValue: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Profit / Margin Currency</span>
            <input
              value={form.profitCurrency}
              onChange={(e) => setForm({ ...form, profitCurrency: e.target.value, marginCurrency: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Min Volume</span>
            <input
              value={form.minVolume}
              onChange={(e) => setForm({ ...form, minVolume: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Max Volume</span>
            <input
              value={form.maxVolume}
              onChange={(e) => setForm({ ...form, maxVolume: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Volume Step</span>
            <input
              value={form.volumeStep}
              onChange={(e) => setForm({ ...form, volumeStep: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Stop Level (Points)</span>
            <input
              value={form.stopLevelPoints}
              onChange={(e) => setForm({ ...form, stopLevelPoints: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Margin Mode</span>
            <select
              value={form.marginRequirementMode}
              onChange={(e) =>
                setForm({
                  ...form,
                  marginRequirementMode: e.target.value as 'LEVERAGE_BASED' | 'FIXED_PER_LOT' | 'PERCENTAGE',
                })
              }
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            >
              <option value="LEVERAGE_BASED">LEVERAGE_BASED</option>
              <option value="FIXED_PER_LOT">FIXED_PER_LOT</option>
              <option value="PERCENTAGE">PERCENTAGE</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Margin Rate / Leverage</span>
            <input
              value={form.marginRateOrLeverage}
              onChange={(e) => setForm({ ...form, marginRateOrLeverage: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Commission Model</span>
            <select
              value={form.commissionModel}
              onChange={(e) =>
                setForm({
                  ...form,
                  commissionModel: e.target.value as
                    | 'NONE'
                    | 'PER_LOT_ROUND_TURN'
                    | 'PER_LOT_PER_SIDE'
                    | 'FIXED_PER_TRADE'
                    | 'TIERED',
                })
              }
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            >
              <option value="NONE">NONE</option>
              <option value="PER_LOT_ROUND_TURN">PER_LOT_ROUND_TURN</option>
              <option value="PER_LOT_PER_SIDE">PER_LOT_PER_SIDE</option>
              <option value="FIXED_PER_TRADE">FIXED_PER_TRADE</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Commission Value</span>
            <input
              value={form.commissionValue}
              onChange={(e) => setForm({ ...form, commissionValue: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          {t.validateSpecBtn}
        </button>
      </form>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h4 className="mb-3 text-xs font-bold text-[#9298A5]">
          {tr(lang, 'سجل مواصفات الوسيط الموثقة', 'Verified Broker Specifications Registry')}
        </h4>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#292E38] text-[#9298A5]">
              <tr>
                <th className="py-2 pr-3">Spec ID</th>
                <th className="py-2 pr-3">Symbol</th>
                <th className="py-2 pr-3">Contract</th>
                <th className="py-2 pr-3">Tick Size / Val</th>
                <th className="py-2 pr-3">Step / Min / Max</th>
                <th className="py-2 pr-3">Commission</th>
                <th className="py-2">Verified</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]/50 font-mono-num">
              {data.brokerSpecs.map((row) => (
                <tr key={row.specId}>
                  <td className="py-2 pr-3 text-[#F4D675]">{row.specId}</td>
                  <td className="py-2 pr-3">{row.symbol}</td>
                  <td className="py-2 pr-3">{row.contractSize}</td>
                  <td className="py-2 pr-3">
                    {row.tickSize} / {row.tickValue} {row.profitCurrency}
                  </td>
                  <td className="py-2 pr-3">
                    {row.volumeStep} / {row.minVolume} / {row.maxVolume}
                  </td>
                  <td className="py-2 pr-3">
                    {row.commissionModel} ({row.commissionValue})
                  </td>
                  <td className="py-2 text-[#2EBD85]">{String(row.verified)}</td>
                </tr>
              ))}
              {data.brokerSpecs.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-[#9298A5]">
                    {t.noData}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export const CentVerificationPageView: React.FC<Emp011PageProps> = ({ lang, data }) => {
  const eng001 = data.engines.results.find((e) => e.engineId === 'ENG-001');
  const d = (eng001?.data || {}) as Record<string, unknown>;
  return (
    <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4 text-xs">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'التحقق الإلزامي من حساب السنت ووحدة المال', 'Cent Account & Money Scale Verification (ENG-001)')}
        </h3>
        <span className={`font-en font-bold ${eng001?.status === 'OK' ? 'text-[#2EBD85]' : 'text-[#E34D59]'}`}>
          {String(d.verificationStatus || 'ACCOUNT_SPECIFICATION_UNVERIFIED')}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
          <div className="text-[#9298A5]">Cent Conversion Verified</div>
          <div className="mt-1 font-en text-sm font-bold text-[#F5F5F5]">
            {String(data.account?.centConversionVerified ?? false)}
          </div>
        </div>
        <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
          <div className="text-[#9298A5]">Money Scale</div>
          <div className="mt-1 font-mono-num text-sm font-bold text-[#F5F5F5]">
            {data.account?.moneyScale || 'UNVERIFIED_DO_NOT_INFER'}
          </div>
        </div>
        <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
          <div className="text-[#9298A5]">Verification Source</div>
          <div className="mt-1 font-en text-sm font-bold text-[#F5F5F5]">
            {data.account?.centVerificationSource || 'NONE'}
          </div>
        </div>
      </div>
      {eng001 && eng001.errors.length > 0 && (
        <div className="rounded border border-[#E34D59]/40 bg-[#E34D59]/10 p-3 text-[#E34D59]">
          {eng001.errors.join(' | ')}
        </div>
      )}
    </div>
  );
};

export const CapitalIntelligencePageView: React.FC<Emp011PageProps> = ({ lang, data }) => {
  const eng003 = data.engines.results.find((e) => e.engineId === 'ENG-003');
  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3 text-xs">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'استخبارات رأس المال المعيارية (ENG-003)', 'Normalized Capital Intelligence (ENG-003)')}
        </h3>
        <pre className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]" dir="ltr">
          {JSON.stringify(eng003?.data || { status: 'NOT_ESTABLISHED' }, null, 2)}
        </pre>
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
        <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">
          {tr(lang, 'سجل المعادلات المالية الـ 28 (Decimal.js)', 'Official 28 Decimal.js Formulas Registry (F-001..F-028)')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#292E38] text-[#9298A5]">
              <tr>
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Formula</th>
                <th className="py-2 pr-3">Equation</th>
                <th className="py-2">Unit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292E38]/50">
              {data.formulas.map((f) => (
                <tr key={f.id}>
                  <td className="py-2 pr-3 font-mono-num font-bold text-[#D4AF37]">{f.id}</td>
                  <td className="py-2 pr-3">{lang === 'ar' ? f.nameAr : f.nameEn}</td>
                  <td className="py-2 pr-3 font-mono-num text-[#9298A5]" dir="ltr">
                    {f.equation}
                  </td>
                  <td className="py-2 font-en text-[#F5F5F5]">{f.outputUnit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export const RiskPolicyPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [form, setForm] = useState({
    version: '1.0.0',
    riskBaseMode: 'MIN_BALANCE_EQUITY' as 'BALANCE' | 'EQUITY' | 'MIN_BALANCE_EQUITY',
    riskPerTradePct: '0.5',
    dailyRiskLimitPct: '1.5',
    maxOpenRiskPct: '2.0',
    maxDailyDrawdownPct: '2.5',
    maxTotalDrawdownPct: '6.0',
    maxMarginUtilizationPct: '35.0',
    minFreeMarginAmount: '5000',
    minMarginLevelPct: '300',
    maxConsecutiveLosses: 4,
    maxPortfolioExposureLots: '2.0',
    maxGrossExposureBase: '200000',
    emergencyStopThresholdPct: '5.5',
    dailyResetTimezone: 'UTC',
    rationale: 'MGR-003 Capital Preservation Cent Policy for XAUUSD',
  });
  const [busy, setBusy] = useState(false);

  const createDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/risk-policy', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      onNotify('ok', tr(lang, 'تم إنشاء مسودة سياسة المخاطر.', 'Risk policy draft created.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Forbidden or invalid');
    } finally {
      setBusy(false);
    }
  };

  const approvePolicy = async (policyId: string) => {
    setBusy(true);
    try {
      await apiRequest('/api/v1/risk-policy/approve', {
        method: 'POST',
        body: JSON.stringify({ policyId, notes: 'Approved via MGR-003 Governance UI' }),
      });
      onNotify('ok', tr(lang, 'تم اعتماد سياسة المخاطر بنجاح.', 'Risk policy approved.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Approval denied');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-bold text-[#F5F5F5]">{t.policyStatusLabel}</span>
          <span className={`font-en font-bold ${data.activePolicy ? 'text-[#2EBD85]' : 'text-[#F4D675]'}`}>
            {data.activePolicy ? `APPROVED v${data.activePolicy.version}` : 'RISK_POLICY_NOT_CONFIGURED'}
          </span>
        </div>
        {data.actorRole !== 'MGR-003' && data.actorRole !== 'CEO' && (
          <div className="mt-2 flex items-center gap-2 text-[#E34D59]">
            <ShieldAlert className="h-4 w-4" />
            <span>
              {tr(
                lang,
                'فقط MGR-003 يملك صلاحية إنشاء أو اعتماد سياسات المخاطر.',
                'Only MGR-003 has authority to create or approve risk policies.'
              )}
            </span>
          </div>
        )}
      </div>

      <form onSubmit={createDraft} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'إنشاء مسودة سياسة مخاطر مؤسسية (MGR-003)', 'Create Risk Policy Draft (MGR-003 Only)')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
          <label className="space-y-1">
            <span className="text-[#9298A5]">Version</span>
            <input
              value={form.version}
              onChange={(e) => setForm({ ...form, version: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Risk Base Mode</span>
            <select
              value={form.riskBaseMode}
              onChange={(e) =>
                setForm({ ...form, riskBaseMode: e.target.value as 'BALANCE' | 'EQUITY' | 'MIN_BALANCE_EQUITY' })
              }
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
            >
              <option value="MIN_BALANCE_EQUITY">MIN_BALANCE_EQUITY</option>
              <option value="BALANCE">BALANCE</option>
              <option value="EQUITY">EQUITY</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Risk / Trade (%)</span>
            <input
              value={form.riskPerTradePct}
              onChange={(e) => setForm({ ...form, riskPerTradePct: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Max Open Risk (%)</span>
            <input
              value={form.maxOpenRiskPct}
              onChange={(e) => setForm({ ...form, maxOpenRiskPct: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Max Daily DD (%)</span>
            <input
              value={form.maxDailyDrawdownPct}
              onChange={(e) => setForm({ ...form, maxDailyDrawdownPct: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Max Total DD (%)</span>
            <input
              value={form.maxTotalDrawdownPct}
              onChange={(e) => setForm({ ...form, maxTotalDrawdownPct: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Min Margin Level (%)</span>
            <input
              value={form.minMarginLevelPct}
              onChange={(e) => setForm({ ...form, minMarginLevelPct: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#9298A5]">Max Lots Exposure</span>
            <input
              value={form.maxPortfolioExposureLots}
              onChange={(e) => setForm({ ...form, maxPortfolioExposureLots: e.target.value })}
              className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-mono-num text-[#F5F5F5]"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
        >
          {t.createPolicyBtn}
        </button>
      </form>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        <h4 className="mb-3 text-xs font-bold text-[#9298A5]">
          {tr(lang, 'تاريخ إصدارات سياسات المخاطر', 'Risk Policy Version History')}
        </h4>
        <div className="space-y-2 text-xs">
          {data.policies.map((p) => (
            <div key={p.policyId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#292E38] bg-[#08090D] p-3">
              <div>
                <span className="font-mono-num font-bold text-[#F4D675]">{p.policyId}</span> · v{p.version} ·{' '}
                <span className={p.status === 'APPROVED' ? 'text-[#2EBD85]' : 'text-[#9298A5]'}>{p.status}</span>
                <div className="mt-0.5 text-[11px] text-[#9298A5]">
                  Risk/Trade: {p.riskPerTradePct}% · Daily DD: {p.maxDailyDrawdownPct}% · Total DD: {p.maxTotalDrawdownPct}% · Margin Min: {p.minMarginLevelPct}%
                </div>
              </div>
              {p.status === 'DRAFT' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void approvePolicy(p.policyId)}
                  className="whitespace-nowrap rounded border border-[#D4AF37] px-3 py-1 text-[11px] font-bold text-[#F4D675]"
                >
                  {t.approvePolicyBtn}
                </button>
              )}
            </div>
          ))}
          {data.policies.length === 0 && <div className="text-[#9298A5]">{t.noData}</div>}
        </div>
      </div>
    </div>
  );
};
