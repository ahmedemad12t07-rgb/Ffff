/**
 * EMP-013 Pages 14–18:
 * 14. Contract Specifications
 * 15. Audit Evidence
 * 16. Test Center (35 Acceptance Tests)
 * 17. Official 12 Reports + Verified-Record Gemini Explainer
 * 18. Settings, RBAC Matrix, 8 Inter-Unit Contracts, Backup & Audit Logs
 */
import React, { useState } from 'react';
import { OFFICIAL_12_REPORTS, type Emp013ReportType } from '../../../config/constants';
import type { Emp013Lang } from '../i18n/translations';
import { EMP013_I18N } from '../i18n/translations';
import { KpiCard, StateBanner, StatusLabel } from '../components/StatusAndCharts';

export const ContractSpecificationsPage: React.FC<{
  overview: any;
  onCreateSpec: (payload: Record<string, unknown>) => Promise<void>;
}> = ({ overview, onCreateSpec }) => {
  const specs = overview?.specs || [];
  const [brokerName, setBrokerName] = useState('EXNESS_CENT_DEMO_VERIFIED');
  const [accountType, setAccountType] = useState<'CENT' | 'STANDARD'>('CENT');
  const [accountCurrency, setAccountCurrency] = useState('USC');
  const [msg, setMsg] = useState<string | null>(null);

  const submitSpec = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await onCreateSpec({
        symbol: 'XAUUSD',
        brokerName,
        accountType,
        accountCurrency,
        contractSize: 1,
        tickSize: 0.01,
        tickValue: 1,
        digits: 2,
        minVolume: 0.01,
        maxVolume: 50,
        volumeStep: 0.01,
        stopLevelPoints: 50,
        freezeLevelPoints: 20,
        profitCalcRules: `FOREX_CFD_${accountType}_XAUUSD`,
        marginRequirementInitialPct: 1,
        tradingSessions: '00:00-23:00 UTC',
        source: 'APPROVED_SPEC_FORM',
        isVerified: true,
      });
      setMsg('Verified XAUUSD contract specification persisted with SHA-256 hash.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Spec registration failed');
    }
  };

  return (
    <div className="space-y-4">
      <StateBanner
        type="info"
        title="No Assumed Broker Specifications"
        detail="EMP-013 validates tickSize, digits, contractSize, min/max/step lot rules, and USC/USD currency strictly against registered verified specs."
      />
      <form onSubmit={submitSpec} className="grid gap-3 border border-[#292E38] bg-[#11141B] p-4 sm:grid-cols-4">
        <input value={brokerName} onChange={(e) => setBrokerName(e.target.value)} className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs" />
        <select value={accountType} onChange={(e) => setAccountType(e.target.value as 'CENT' | 'STANDARD')} className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs">
          <option value="CENT">CENT</option>
          <option value="STANDARD">STANDARD</option>
        </select>
        <input value={accountCurrency} onChange={(e) => setAccountCurrency(e.target.value)} className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs" />
        <button type="submit" className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
          Register Verified XAUUSD Spec
        </button>
        {msg && <div className="sm:col-span-4 font-mono text-xs text-[#F4D675]">{msg}</div>}
      </form>
      <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        {specs.map((s: any) => (
          <div key={s.specId} className="border border-[#292E38] bg-[#151922] p-3">
            <div className="flex justify-between">
              <span className="font-bold text-[#F4D675]">{s.specId} · {s.brokerName}</span>
              <StatusLabel tone={s.isVerified ? 'ok' : 'bad'} text={s.isVerified ? 'VERIFIED' : 'UNVERIFIED'} />
            </div>
            <div className="mt-1 text-[#9298A5]">
              {s.accountType} ({s.accountCurrency}) | Lot: {s.minVolume}–{s.maxVolume} step {s.volumeStep} | Tick: {s.tickSize} | Hash: {s.specHash?.slice(0, 16)}...
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const AuditEvidencePage: React.FC<{
  overview: any;
  onAppendCorrection: (payload: Record<string, unknown>) => Promise<void>;
}> = ({ overview, onAppendCorrection }) => {
  const evidence = overview?.evidence || [];
  const chain = overview?.evidenceChain;
  const [targetEventId, setTargetEventId] = useState(evidence[0]?.eventId || 'EV_TARGET');
  const [reason, setReason] = useState('Append-only correction clarification');
  const [msg, setMsg] = useState<string | null>(null);

  const submitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    await onAppendCorrection({
      targetEventId: targetEventId || evidence[0]?.eventId || 'EV_TARGET',
      orderId: evidence[0]?.orderId || 'CORRECTION_EVENT',
      taskId: evidence[0]?.taskId || 'CORRECTION_TASK',
      correctionReason: reason,
      evidenceReference: `CORRECTION_${Date.now()}`,
    });
    setMsg('Immutable correction entry appended; original evidence preserved unchanged.');
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <KpiCard label="Evidence Chain Status" value={chain?.valid ? 'VALID' : 'BROKEN'} tone={chain?.valid ? 'ok' : 'bad'} />
        <KpiCard label="Immutable Records" value={String(chain?.totalRecords ?? evidence.length)} />
        <KpiCard label="SQLite Triggers" value="NO UPDATE / NO DELETE" tone="ok" />
      </div>
      <form onSubmit={submitCorrection} className="grid gap-3 border border-[#292E38] bg-[#11141B] p-4 sm:grid-cols-3">
        <input value={targetEventId} onChange={(e) => setTargetEventId(e.target.value)} placeholder="Target Event ID" className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs" />
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Correction reason" className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
        <button type="submit" className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
          Append Correction Record
        </button>
        {msg && <div className="sm:col-span-3 font-mono text-xs text-emerald-300">{msg}</div>}
      </form>
      <div className="max-h-80 space-y-1.5 overflow-y-auto border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        {evidence.slice(0, 30).map((ev: any) => (
          <div key={ev.eventId} className="border border-[#292E38] bg-[#151922] p-2">
            <div className="flex justify-between text-[#F5F5F5]">
              <span>#{ev.sequenceNo} {ev.eventId} · {ev.source}</span>
              <span className="text-[#F4D675]">{ev.previousState} → {ev.newState}</span>
            </div>
            <div className="mt-0.5 text-[#9298A5]">
              Order: {ev.orderId} | Ref: {ev.evidenceReference} | SHA256: {ev.integrityHash?.slice(0, 20)}...
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const TestCenter35Page: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onRun35Tests: () => Promise<void>;
  busy: boolean;
}> = ({ overview, lang, onRun35Tests, busy }) => {
  const t = EMP013_I18N[lang];
  const latestRun = overview?.latestTestRun;
  const catalog = overview?.catalogs?.tests || [];
  const [catFilter, setCatFilter] = useState<string>('ALL');

  const items = latestRun?.results || catalog.map((c: any) => ({ ...c, passOrFail: 'NOT_RUN', actualResult: 'Not executed yet' }));
  const filtered = catFilter === 'ALL' ? items : items.filter((i: any) => i.category === catFilter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#292E38] bg-[#11141B] p-4">
        <div className="text-xs">
          Latest Execution:{' '}
          <span className="font-mono font-bold text-[#F4D675]">
            {latestRun ? `${latestRun.passedCount}/${latestRun.totalTests} PASSED (${latestRun.passRatePct}%)` : 'NOT_RUN'}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onRun35Tests()}
          className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
        >
          {t.buttons.run35Tests}
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {['ALL', 'UNIT', 'INTEGRATION', 'SECURITY', 'ADVERSARIAL', 'RECOVERY'].map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCatFilter(cat)}
            className={`border px-2.5 py-1 font-mono text-[11px] ${
              catFilter === cat ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]' : 'border-[#292E38] bg-[#151922] text-[#9298A5]'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="space-y-1.5 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        {filtered.map((item: any) => (
          <div key={item.testId} className="border border-[#292E38] bg-[#151922] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F5F5F5]">{item.testId} [{item.category}] — {item.title}</span>
              <StatusLabel
                tone={item.passOrFail === 'PASS' ? 'ok' : item.passOrFail === 'FAIL' ? 'bad' : 'muted'}
                text={item.passOrFail || 'NOT_RUN'}
              />
            </div>
            <div className="mt-1 text-[#9298A5]">Actual: {item.actualResult}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const ReportsAndGeminiPage: React.FC<{
  overview: any;
  lang: Emp013Lang;
  onGenerateReport: (reportType: Emp013ReportType) => Promise<void>;
  onAskGemini: (question: string, language: 'ar' | 'en') => Promise<string>;
}> = ({ overview, lang, onGenerateReport, onAskGemini }) => {
  const t = EMP013_I18N[lang];
  const [reportType, setReportType] = useState<Emp013ReportType>(OFFICIAL_12_REPORTS[0]);
  const [question, setQuestion] = useState(
    lang === 'ar'
      ? 'لخص حالة نزاهة التنفيذ الحالية وأي حوادث أو قيود قائمة من السجلات الموثقة.'
      : 'Summarize current execution integrity status, unresolved incidents, and limitations from verified records.'
  );
  const [answer, setAnswer] = useState<string | null>(null);
  const reports = overview?.reports || [];

  const handleGemini = async () => {
    setAnswer('Querying verified records...');
    try {
      const text = await onAskGemini(question, lang);
      setAnswer(text);
    } catch (err) {
      setAnswer(err instanceof Error ? err.message : 'Gemini explainer unavailable');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 border border-[#292E38] bg-[#11141B] p-4">
        <select value={reportType} onChange={(e) => setReportType(e.target.value as Emp013ReportType)} className="flex-1 border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs">
          {OFFICIAL_12_REPORTS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <button type="button" onClick={() => void onGenerateReport(reportType)} className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
          {t.buttons.generateReport}
        </button>
      </div>

      <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="text-xs font-bold text-[#F4D675]">{t.buttons.askGemini}</h3>
        <div className="flex flex-wrap gap-2">
          <input value={question} onChange={(e) => setQuestion(e.target.value)} className="min-w-[260px] flex-1 border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
          <button type="button" onClick={() => void handleGemini()} className="border border-[#D4AF37]/60 bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675]">
            {t.buttons.askGemini}
          </button>
        </div>
        {answer && <div className="border border-[#292E38] bg-[#0C0E14] p-3 text-xs leading-relaxed text-[#E5E7EB]">{answer}</div>}
      </div>

      <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        <h3 className="text-xs font-bold text-[#F4D675]">Generated Official Reports ({reports.length})</h3>
        {reports.slice(0, 12).map((rep: any) => (
          <div key={rep.reportId} className="border border-[#292E38] bg-[#151922] p-3">
            <div className="flex flex-wrap justify-between gap-2 text-[#F4D675]">
              <span>{rep.reportType} ({rep.reportId})</span>
              <span>Records: {rep.recordCount}</span>
            </div>
            <div className="mt-1 text-[#9298A5]">Source: {rep.dataSource} | SHA256: {rep.reportHash?.slice(0, 24)}...</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const SettingsPermissionsPage: React.FC<{
  overview: any;
  onDispatchIntegration: (unitId: string) => Promise<void>;
  onVerifyBackup: () => Promise<any>;
}> = ({ overview, onDispatchIntegration, onVerifyBackup }) => {
  const [backupResult, setBackupResult] = useState<string | null>(null);
  const integrations = overview?.integrations || [];
  const auditLogs = overview?.auditLogs || [];

  const handleBackup = async () => {
    const res = await onVerifyBackup();
    setBackupResult(`Snapshot ${res.snapshotId} | Integrity Verified=${String(res.verified)} | Hash=${res.integrityHash?.slice(0, 18)}...`);
  };

  return (
    <div className="space-y-4">
      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-[#F4D675]">RBAC Identity & Permissions</h3>
          <StatusLabel tone="info" text={`ROLE: ${overview?.actor?.mappedRole}`} />
        </div>
        <div className="font-mono text-[11px] text-[#9298A5]">
          Active Permissions: {(overview?.permissions || []).join(', ')}
        </div>
      </div>

      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <h3 className="mb-2 text-xs font-bold text-[#F4D675]">8 Institutional Inter-Unit Contracts</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {integrations.map((intg: any) => (
            <div key={intg.unitId} className="flex items-center justify-between gap-2 border border-[#292E38] bg-[#151922] p-2.5 text-xs">
              <div>
                <div className="font-mono font-bold text-[#F5F5F5]">{intg.unitId} — {intg.name}</div>
                <div className="text-[11px] text-[#9298A5]">{intg.role}</div>
              </div>
              <button
                type="button"
                onClick={() => void onDispatchIntegration(intg.unitId)}
                className="border border-[#D4AF37]/50 bg-[#0C0E14] px-2.5 py-1 font-mono text-[11px] text-[#F4D675]"
              >
                {intg.status} · Dispatch
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="border border-[#292E38] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-[#F4D675]">Backup & Chain Verification</h3>
          <button type="button" onClick={() => void handleBackup()} className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]">
            Export & Verify Backup Integrity
          </button>
        </div>
        {backupResult && <div className="mt-2 font-mono text-xs text-emerald-300">{backupResult}</div>}
      </div>

      <div className="border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
        <h3 className="mb-2 text-xs font-bold text-[#F4D675]">Immutable Security & Governance Audit Trail ({auditLogs.length})</h3>
        <div className="max-h-60 space-y-1 overflow-y-auto">
          {auditLogs.slice(0, 25).map((a: any) => (
            <div key={a.auditId} className="flex flex-wrap justify-between border-b border-[#292E38]/50 py-1">
              <span>{a.action} ({a.actorRole})</span>
              <StatusLabel tone={a.outcome === 'SUCCESS' ? 'ok' : 'bad'} text={a.outcome} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
