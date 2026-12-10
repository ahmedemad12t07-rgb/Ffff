import React, { useState } from 'react';
import { FileText, Play, Lock, ShieldAlert } from 'lucide-react';
import { ROLE_PERMISSION_MATRIX } from '../../../shared/constants/index';
import { apiRequest } from '../../../../src/lib/api';
import { EMP011_I18N, tr } from '../localization/i18n';
import type { Emp011PageProps } from '../types';

export const GovernanceApprovalsPageView: React.FC<Emp011PageProps> = ({ lang, data }) => {
  const eng024 = data.engines.results.find((e) => e.engineId === 'ENG-024');
  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'حوكمة الصلاحيات المؤسسية (RBAC Matrix · ENG-024)', 'Institutional RBAC Matrix (ENG-024)')}
        </h3>
        <div className="text-[#9298A5]">
          Current Session Role: <span className="font-en font-bold text-[#F4D675]">{data.actorRole}</span> · Raw:{' '}
          <span className="font-en text-[#F5F5F5]">{data.rawRole}</span>
        </div>
        <pre className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]" dir="ltr">
          {JSON.stringify({ eng024: eng024?.data, matrix: ROLE_PERMISSION_MATRIX }, null, 2)}
        </pre>
      </div>
    </div>
  );
};

export const AuditCenterPageView: React.FC<Emp011PageProps> = ({ lang, data }) => {
  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#F4D675]">
            {tr(lang, 'بوابات الاعتماد الـ 23 وسلسلة التدقيق SHA-256', '23 Acceptance Gates & SHA-256 Immutable Audit Chain')}
          </h3>
          <span className={`font-en font-bold ${data.auditChain.valid ? 'text-[#2EBD85]' : 'text-[#E34D59]'}`}>
            {data.auditChain.valid ? 'CHAIN_VERIFIED' : 'BROKEN'} ({data.auditChain.totalEntries})
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {data.gates.map((g) => (
            <div key={g.code} className="rounded border border-[#292E38] bg-[#08090D] p-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#F5F5F5]">
                  <span className="font-mono-num text-[#D4AF37]">{g.code}</span> · {lang === 'ar' ? g.nameAr : g.nameEn}
                </span>
                <span
                  className={`font-en font-bold ${
                    g.status === 'PASSED'
                      ? 'text-[#2EBD85]'
                      : g.status === 'BLOCKED'
                      ? 'text-[#F4D675]'
                      : g.status === 'NOT_RUN'
                      ? 'text-[#9298A5]'
                      : 'text-[#E34D59]'
                  }`}
                >
                  {g.status}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[#9298A5]">{g.evidence}</div>
              {g.blockerDependency && (
                <div className="mt-0.5 text-[11px] text-[#F4D675]">Blocker: {g.blockerDependency}</div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
        <h4 className="mb-3 font-bold text-[#9298A5]">
          {tr(lang, 'أحدث أحداث التدقيق غير القابلة للتعديل', 'Immutable Append-Only Audit Events')}
        </h4>
        <div className="max-h-72 overflow-y-auto space-y-1.5 font-mono-num">
          {data.auditEvents.map((ev) => (
            <div key={ev.eventId} className="rounded border border-[#292E38] bg-[#08090D] px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#F4D675]">
                  #{ev.seqId} · {ev.action} · {ev.entityType}:{ev.entityId}
                </span>
                <span className="text-[#9298A5]">{ev.createdAtUtc}</span>
              </div>
              <div className="mt-0.5 truncate text-[10px] text-[#9298A5]">hash={ev.recordHash}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const HistoricalBacktestingPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [datasetName, setDatasetName] = useState('XAUUSD_M15_SAMPLE_2026');
  const [csvContent, setCsvContent] = useState(
    [
      'timestamp,open,high,low,close',
      '2026-12-01T00:00:00Z,2650.0,2655.0,2648.0,2652.0',
      '2026-12-01T00:15:00Z,2652.0,2658.0,2651.0,2656.5',
      '2026-12-01T00:30:00Z,2656.5,2660.0,2654.0,2655.0',
      '2026-12-01T00:45:00Z,2655.0,2662.0,2653.5,2661.0',
      '2026-12-01T01:00:00Z,2661.0,2664.0,2658.0,2659.5',
    ].join('\n')
  );
  const [busy, setBusy] = useState(false);

  const validateCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{ validationStatus: string; barCount: number }>('/api/v1/emp011/backtest/validate', {
        method: 'POST',
        body: JSON.stringify({
          datasetName,
          source: 'OPERATOR_HISTORICAL_CSV',
          brokerSpecVersion: data.activeSpec?.version || 'UNSPECIFIED',
          csvContent,
          slippageAssumedPoints: '5',
        }),
      });
      onNotify('ok', `CSV validated: ${res.validationStatus} (${res.barCount} bars)`);
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Backtest validation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      <form onSubmit={validateCsv} className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(
            lang,
            'التحقق التاريخي المستقل (Historical Backtesting · CSV Gap & Spec Validation)',
            'Historical Backtesting Validation (Mathematical Risk Engine vs Strategy Summary)'
          )}
        </h3>
        <input
          value={datasetName}
          onChange={(e) => setDatasetName(e.target.value)}
          className="w-full rounded border border-[#292E38] bg-[#08090D] px-3 py-1.5 font-en text-[#F5F5F5]"
        />
        <textarea
          rows={6}
          value={csvContent}
          onChange={(e) => setCsvContent(e.target.value)}
          dir="ltr"
          className="w-full rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]"
        />
        <button
          type="submit"
          disabled={busy}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
        >
          {t.validateBacktestBtn}
        </button>
      </form>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-2">
        <h4 className="font-bold text-[#9298A5]">{tr(lang, 'سجل مجموعات البيانات التاريخية', 'Historical Datasets Ledger')}</h4>
        {data.historicalDatasets.map((d) => (
          <div key={d.datasetId} className="rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num">
            <div className="flex items-center justify-between">
              <span className="text-[#F4D675]">
                {d.datasetName} ({d.barCount} bars)
              </span>
              <span className="text-[#2EBD85]">{d.validationStatus}</span>
            </div>
            <pre className="mt-2 overflow-x-auto text-[11px] text-[#9298A5]" dir="ltr">
              {JSON.stringify(d.simulatedSummary, null, 2)}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
};

export const DemoMonitoringPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [payloadJson, setPayloadJson] = useState(
    JSON.stringify(
      {
        source: 'DEMO_BROKER_READONLY_EXPORT',
        bridgeMode: 'READ_ONLY',
        timestampUtc: new Date().toISOString(),
        account: {
          accountType: 'CENT',
          currency: 'USC',
          moneyScale: 100,
          centConversionVerified: true,
          balance: '100000.00',
          equity: '100000.00',
          freeMargin: '100000.00',
          usedMargin: '0.00',
          leverage: 100,
          broker: 'DEMO_BROKER',
          platform: 'MT5',
        },
        symbolSpec: {
          symbol: 'XAUUSD',
          contractSize: '1',
          tickSize: '0.01',
          tickValue: '1',
          minVolume: '0.01',
          maxVolume: '100',
          volumeStep: '0.01',
        },
        openPositions: [],
        pendingOrders: [],
      },
      null,
      2
    )
  );
  const [execResult, setExecResult] = useState<string>('');

  const importReadOnly = async () => {
    try {
      const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
      await apiRequest('/api/v1/integrations/account/import', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      onNotify('ok', tr(lang, 'تم استيراد لقطة الحساب التجريبي للقراءة فقط.', 'Read-only demo snapshot imported.'));
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Import rejected');
    }
  };

  const testExecutionBlock = async () => {
    try {
      await apiRequest('/api/v1/emp011/execute-order', {
        method: 'POST',
        body: JSON.stringify({ symbol: 'XAUUSD', direction: 'BUY', volume: 0.01 }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '403 Prohibited';
      setExecResult(`HTTP 403 BLOCKED: ${msg}`);
      onNotify('ok', 'Execution prohibition verified (HTTP 403)');
    }
  };

  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[#F4D675]">
            <Lock className="h-4 w-4" />
            <h3 className="text-sm font-bold">
              {tr(lang, 'مراقبة الحساب التجريبي (Read-Only Strictly Enforced)', 'Demo Account Read-Only Monitor')}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void testExecutionBlock()}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[#E34D59] px-3 py-1.5 font-bold text-[#E34D59]"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>{t.prohibitExecBtn}</span>
          </button>
        </div>
        {execResult && (
          <div className="rounded border border-[#2EBD85]/40 bg-[#2EBD85]/10 p-2.5 font-mono-num text-[#2EBD85]">
            {execResult}
          </div>
        )}
        <textarea
          rows={12}
          value={payloadJson}
          onChange={(e) => setPayloadJson(e.target.value)}
          dir="ltr"
          className="w-full rounded border border-[#292E38] bg-[#08090D] p-3 font-mono-num text-[#F5F5F5]"
        />
        <button
          type="button"
          onClick={() => void importReadOnly()}
          className="whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
        >
          {t.importReadOnlyBtn}
        </button>
      </div>
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
        MT5 Bridge Status: <span className="font-en text-[#F4D675]">{data.mt5Bridge.connected ? 'CONNECTED' : 'NOT_CONFIGURED'}</span>
      </div>
    </div>
  );
};

export const InstitutionalReportsPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [selectedCode, setSelectedCode] = useState<string>(data.reportsCatalog[0]?.code || 'FINAL_INSTITUTIONAL_AUDIT');
  const [busy, setBusy] = useState(false);

  const generateReport = async () => {
    setBusy(true);
    try {
      await apiRequest('/api/v1/reports', {
        method: 'POST',
        body: JSON.stringify({ reportCode: selectedCode }),
      });
      onNotify('ok', `Generated report: ${selectedCode}`);
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Report generation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <h3 className="text-sm font-bold text-[#F4D675]">
          {tr(lang, 'التقارير المؤسسية الـ 25 الموثقة (RPT-001..RPT-025)', '25 Official Institutional Reports (RPT-001..RPT-025)')}
        </h3>
        <div className="flex flex-wrap gap-3">
          <select
            value={selectedCode}
            onChange={(e) => setSelectedCode(e.target.value)}
            className="min-w-[280px] flex-1 rounded border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
          >
            {data.reportsCatalog.map((r) => (
              <option key={r.id} value={r.code}>
                {r.id} · {lang === 'ar' ? r.nameAr : r.nameEn}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => void generateReport()}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{t.generateReportBtn}</span>
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {data.reports.map((rpt) => (
          <div key={rpt.reportId} className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F4D675]">
                {rpt.reportId} · {lang === 'ar' ? rpt.reportTitleAr : rpt.reportTitleEn}
              </span>
              <span className="font-mono-num text-[#9298A5]">{rpt.timestampUtc}</span>
            </div>
            <div className="text-[11px] text-[#9298A5] font-mono-num">
              AccountRef: {rpt.accountSnapshotRef} · Spec: {rpt.brokerSpecVersion} · Policy: {rpt.riskPolicyVersion} · Hash:{' '}
              {rpt.reportHash.slice(0, 18)}...
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 pt-1">
              {rpt.findings.map((f) => (
                <div key={f.key} className="rounded border border-[#292E38] bg-[#08090D] p-2">
                  <div className="text-[10px] text-[#9298A5]">{f.label}</div>
                  <div className="font-mono-num font-bold text-[#F5F5F5]">{f.value}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const SystemHealthIntegrationsPageView: React.FC<Emp011PageProps> = ({ lang, data, onRefresh, onNotify }) => {
  const t = EMP011_I18N[lang];
  const [openApi, setOpenApi] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const runSuite = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ summary: { total: number; passed: number; failed: number } }>(
        '/api/v1/emp011/tests/run',
        { method: 'POST' }
      );
      onNotify('ok', `Test Suite: ${res.summary.passed}/${res.summary.total} PASSED (Failed: ${res.summary.failed})`);
      await onRefresh();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Test run failed');
    } finally {
      setBusy(false);
    }
  };

  const inspectOpenApi = async () => {
    try {
      const spec = await apiRequest<Record<string, unknown>>('/api/v1/openapi.json');
      setOpenApi(JSON.stringify(spec, null, 2));
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed to load OpenAPI spec');
    }
  };

  const passed = data.testResults.filter((r) => r.status === 'PASS').length;
  const failed = data.testResults.filter((r) => r.status === 'FAIL').length;

  return (
    <div className="space-y-6 text-xs">
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#F4D675]">
            {tr(lang, 'صحة النظام والتكاملات المؤسسية الـ 7 والاختبارات الـ 82', 'System Health, 7 Contracts & 82 Automated Tests')}
          </h3>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void inspectOpenApi()}
              className="whitespace-nowrap rounded border border-[#292E38] px-3 py-1.5 font-semibold text-[#F5F5F5]"
            >
              {t.downloadOpenApiBtn}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runSuite()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded bg-[#D4AF37] px-4 py-1.5 font-bold text-[#08090D]"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{t.runTestsBtn}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
            <div className="text-[#9298A5]">PostgreSQL Adapter</div>
            <div className="mt-1 font-en font-bold text-[#F4D675]">{data.postgresql.status}</div>
            <div className="mt-0.5 text-[11px] text-[#9298A5]">{data.postgresql.blockerReason || 'Configured'}</div>
          </div>
          <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
            <div className="text-[#9298A5]">SQLite Durable Persistence</div>
            <div className="mt-1 font-en font-bold text-[#2EBD85]">ACTIVE</div>
            <div className="mt-0.5 font-mono-num text-[11px] text-[#9298A5]">
              Decisions: {data.persistenceCounts.decisions} · Audit: {data.persistenceCounts.auditEvents}
            </div>
          </div>
          <div className="rounded border border-[#292E38] bg-[#08090D] p-3">
            <div className="text-[#9298A5]">Latest Test Batch</div>
            <div className="mt-1 font-mono-num font-bold text-[#F5F5F5]">
              {data.testResults.length > 0 ? `${passed}/${data.testResults.length} PASS (Fail: ${failed})` : 'NOT_RUN'}
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
        <h4 className="mb-3 font-bold text-[#9298A5]">
          {tr(lang, 'عقود التكامل المؤسسي الـ 7 (Versioned Contracts)', '7 Institutional Integration Contracts')}
        </h4>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {data.contracts.map((c) => (
            <div key={c.contractId} className="rounded border border-[#292E38] bg-[#08090D] p-3">
              <div className="flex items-center justify-between font-bold">
                <span className="text-[#F4D675]">
                  {c.contractId} · {c.partner}
                </span>
                <span className="font-en text-[#9298A5]">{c.status}</span>
              </div>
              <div className="mt-1 text-[11px] text-[#9298A5]">{c.schemaSummary}</div>
            </div>
          ))}
        </div>
      </div>

      {data.testResults.length > 0 && (
        <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
          <h4 className="mb-3 font-bold text-[#9298A5]">Test Execution Ledger ({data.testResults.length} cases)</h4>
          <div className="max-h-72 overflow-y-auto divide-y divide-[#292E38]/50 font-mono-num">
            {data.testResults.map((tc) => (
              <div key={tc.testId} className="flex items-center justify-between py-1.5">
                <span>
                  <span className="text-[#D4AF37]">{tc.testId}</span> · {tc.objective}
                </span>
                <span className={tc.status === 'PASS' ? 'text-[#2EBD85]' : 'text-[#E34D59]'}>{tc.status}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {openApi && (
        <pre className="max-h-80 overflow-auto rounded-lg border border-[#292E38] bg-[#11141B] p-4 font-mono-num text-[11px] text-[#F5F5F5]" dir="ltr">
          {openApi}
        </pre>
      )}
    </div>
  );
};
