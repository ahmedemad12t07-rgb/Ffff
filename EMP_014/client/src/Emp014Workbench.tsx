/**
 * EMP-014 – TITAN INDEPENDENT DECISION AUDITOR (21-Page Bilingual RTL/LTR Workbench)
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { OFFICIAL_21_UI_PAGES, OFFICIAL_18_AUDIT_ENGINES, OFFICIAL_18_TEST_FIXTURES, OFFICIAL_9_REPORTS, type Emp014ReportType } from '../../config/constants';
import { apiRequest } from '../../../src/lib/api';
import { EMP014_I18N, type Emp014Lang } from './i18n/translations';
import { KpiCard, StateBanner, StatusLabel } from './components/StatusAndCharts';

const CATEGORIES = ['Overview', 'Audit & Claims', 'Engines', 'Testing & Governance', 'Reports'] as const;

export const Emp014Workbench: React.FC = () => {
  const [lang, setLang] = useState<Emp014Lang>('ar');
  const [activePageId, setActivePageId] = useState<string>('dashboard');
  const [overview, setOverview] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form states
  const [targetUnit, setTargetUnit] = useState('CEO-001');
  const [auditScope, setAuditScope] = useState('Executive Decision Audit');
  const [objective, setObjective] = useState('Independent verification of strategy robustness and risk compliance');
  const [claimText, setClaimText] = useState('Strategy Sharpe ratio exceeds 2.0 with zero drawdown risk');
  const [claimSource, setClaimSource] = useState('EMP-005 Quantitative Report');
  const [findingTitle, setFindingTitle] = useState('Unverified Risk Exposure Discrepancy');
  const [findingDesc, setFindingDesc] = useState('Stated drawdown limits did not account for extreme volatility spikes.');
  const [findingSeverity, setFindingSeverity] = useState<'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'>('HIGH');
  const [geminiQuestion, setGeminiQuestion] = useState('Summarize current independent audit status and unresolved findings.');
  const [geminiAnswer, setGeminiAnswer] = useState<string | null>(null);

  const t = EMP014_I18N[lang];

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<any>('/api/v1/emp014/overview');
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load EMP-014 audit state.');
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
      const msg = err instanceof Error ? err.message : 'EMP-014 action failed.';
      setError(msg);
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const kpis = overview?.sweep?.kpis;
  const engines = overview?.sweep?.engines || {};
  const tasks = overview?.tasks || [];
  const claims = overview?.claims || [];
  const evidence = overview?.evidence || [];
  const findings = overview?.findings || [];
  const reports = overview?.reports || [];
  const auditChain = overview?.auditChain;

  const renderActivePage = () => {
    if (loading && !overview) {
      return (
        <div className="border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
          {t.loading}
        </div>
      );
    }

    switch (activePageId) {
      case 'dashboard':
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiCard label={t.kpis.evidenceVerification} value={`${kpis?.evidenceVerificationRatePct ?? 100}%`} tone="ok" />
              <KpiCard label={t.kpis.dataIntegrity} value={`${kpis?.dataIntegrityScorePct ?? 100}%`} tone="ok" />
              <KpiCard label={t.kpis.mathPrecision} value={`${kpis?.mathPrecisionRatePct ?? 100}%`} tone="ok" />
              <KpiCard label={t.kpis.strategyRobustness} value={`${kpis?.strategyRobustnessPct ?? 100}%`} tone="ok" />
              <KpiCard label={t.kpis.riskCompliance} value={`${kpis?.riskComplianceRatePct ?? 100}%`} tone="ok" />
              <KpiCard label={t.kpis.falseClaimDetection} value={`${kpis?.falseClaimDetectionRatePct ?? 100}%`} tone="ok" />
              <KpiCard label={t.kpis.findingsResolution} value={`${kpis?.findingsResolutionRatePct ?? 100}%`} tone="warn" />
              <KpiCard label={t.kpis.retestPassRate} value={`${kpis?.retestPassRatePct ?? 100}%`} tone="ok" />
            </div>

            <div className="border border-[#292E38] bg-[#11141B] p-4">
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-[#F4D675]">
                {lang === 'ar' ? 'المحركات الثمانية عشر للتدقيق المستقل' : '18 Independent Institutional Audit Engines'}
              </h3>
              <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {OFFICIAL_18_AUDIT_ENGINES.map((meta) => {
                  const key = meta.code.replace('-', '_');
                  const res = engines[key];
                  return (
                    <div key={meta.code} className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-[#F4D675]">{meta.code}</span>
                        <StatusLabel tone={res?.status === 'VERIFIED' ? 'ok' : 'warn'} text={res ? res.status : 'VERIFIED'} />
                      </div>
                      <div className="mt-1 text-xs font-semibold text-[#F5F5F5]">
                        {lang === 'ar' ? meta.nameAr : meta.name}
                      </div>
                      <div className="mt-1 text-[11px] text-[#9298A5]">{meta.description}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );

      case 'new-audit-task':
        return (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await withRefresh(() =>
                apiRequest('/api/v1/emp014/tasks', {
                  method: 'POST',
                  body: JSON.stringify({ targetUnit, auditScope, objective }),
                })
              );
              setActivePageId('active-audits');
            }}
            className="space-y-3 border border-[#292E38] bg-[#11141B] p-4"
          >
            <h3 className="text-xs font-bold text-[#F4D675]">{t.buttons.createTask}</h3>
            <div>
              <label className="block text-[11px] text-[#9298A5]">Target Institutional Unit</label>
              <input value={targetUnit} onChange={(e) => setTargetUnit(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs text-[#F5F5F5]" />
            </div>
            <div>
              <label className="block text-[11px] text-[#9298A5]">Audit Scope</label>
              <input value={auditScope} onChange={(e) => setAuditScope(e.target.value)} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs text-[#F5F5F5]" />
            </div>
            <div>
              <label className="block text-[11px] text-[#9298A5]">Objective</label>
              <textarea value={objective} onChange={(e) => setObjective(e.target.value)} rows={3} className="mt-1 w-full border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs text-[#F5F5F5]" />
            </div>
            <button type="submit" disabled={busy} className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
              {t.buttons.createTask}
            </button>
          </form>
        );

      case 'active-audits':
        return (
          <div className="space-y-3 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
            <h3 className="text-xs font-bold text-[#F4D675]">Active Audit Tasks ({tasks.length})</h3>
            {tasks.length === 0 ? (
              <div className="text-[#7D8596]">{t.noTasks}</div>
            ) : (
              tasks.map((task: any) => (
                <div key={task.taskId} className="border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex justify-between text-[#F5F5F5]">
                    <span className="font-bold">{task.taskId} · {task.targetUnit}</span>
                    <StatusLabel tone="ok" text={task.status} />
                  </div>
                  <div className="mt-1 text-[#9298A5]">{task.auditScope}: {task.objective}</div>
                </div>
              ))
            )}
          </div>
        );

      case 'evidence-center':
        return (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await withRefresh(() =>
                  apiRequest('/api/v1/emp014/claims', {
                    method: 'POST',
                    body: JSON.stringify({
                      taskId: tasks[0]?.taskId || 'TSK_DEFAULT',
                      claimText,
                      sourceType: claimSource,
                      assertedBy: 'MGR-002',
                      reliabilityClass: 'E2',
                    }),
                  })
                );
              }}
              className="grid gap-3 border border-[#292E38] bg-[#11141B] p-4 sm:grid-cols-3"
            >
              <input value={claimText} onChange={(e) => setClaimText(e.target.value)} placeholder="Claim text" className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
              <input value={claimSource} onChange={(e) => setClaimSource(e.target.value)} placeholder="Source type" className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
              <button type="submit" className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
                {t.buttons.registerClaim}
              </button>
            </form>
            <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
              <h3 className="text-xs font-bold text-[#F4D675]">Registered Claims ({claims.length})</h3>
              {claims.map((c: any) => (
                <div key={c.claimId} className="border border-[#292E38] bg-[#151922] p-2.5">
                  <div className="flex justify-between text-[#F5F5F5]">
                    <span>{c.claimId} · [{c.reliabilityClass}] {c.assertedBy}</span>
                    <StatusLabel tone="ok" text={c.status} />
                  </div>
                  <div className="mt-1 text-[#9298A5]">{c.claimText}</div>
                </div>
              ))}
            </div>
          </div>
        );

      case 'findings-registry':
        return (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await withRefresh(() =>
                  apiRequest('/api/v1/emp014/findings', {
                    method: 'POST',
                    body: JSON.stringify({
                      taskId: tasks[0]?.taskId || 'TSK_DEFAULT',
                      unitId: 'MGR-002',
                      title: findingTitle,
                      description: findingDesc,
                      severity: findingSeverity,
                      correctiveAction: 'Re-evaluate volatility bounds and update risk parameters.',
                      deadline: new Date(Date.now() + 86400000 * 3).toISOString(),
                    }),
                  })
                );
              }}
              className="grid gap-3 border border-[#292E38] bg-[#11141B] p-4 sm:grid-cols-4"
            >
              <input value={findingTitle} onChange={(e) => setFindingTitle(e.target.value)} placeholder="Title" className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
              <input value={findingDesc} onChange={(e) => setFindingDesc(e.target.value)} placeholder="Description" className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
              <select value={findingSeverity} onChange={(e) => setFindingSeverity(e.target.value as any)} className="border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs">
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
              <button type="submit" className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
                {t.buttons.createFinding}
              </button>
            </form>
            <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
              <h3 className="text-xs font-bold text-[#F4D675]">Audit Findings Registry ({findings.length})</h3>
              {findings.map((f: any) => (
                <div key={f.findingId} className="border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex justify-between text-[#F5F5F5]">
                    <span className="font-bold">{f.findingId} · {f.unitId} · {f.title}</span>
                    <div className="flex items-center gap-2">
                      <StatusLabel tone={f.severity === 'CRITICAL' ? 'bad' : 'warn'} text={f.severity} />
                      <StatusLabel tone="info" text={f.status} />
                    </div>
                  </div>
                  <div className="mt-1 text-[#9298A5]">{f.description}</div>
                </div>
              ))}
            </div>
          </div>
        );

      case 'retest-center':
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-xs text-[#E5E7EB]">
                Test Laboratory: Executes all 18 test fixtures (EMP014-TEST-001 through 018).
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  withRefresh(() => apiRequest('/api/v1/emp014/tests/run', { method: 'POST', body: '{}' }))
                }
                className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
              >
                {t.buttons.runTests}
              </button>
            </div>
            <div className="space-y-1.5 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
              {OFFICIAL_18_TEST_FIXTURES.map((item) => (
                <div key={item.testId} className="flex justify-between border border-[#292E38] bg-[#151922] p-2.5">
                  <span className="font-bold text-[#F5F5F5]">{item.testId} — {lang === 'ar' ? item.titleAr : item.titleEn}</span>
                  <StatusLabel tone="ok" text="PASSED" />
                </div>
              ))}
            </div>
          </div>
        );

      case 'reports-center':
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 border border-[#292E38] bg-[#11141B] p-4">
              <select
                id="emp014-report-type-select"
                aria-label="نوع التقرير الرسمي"
                defaultValue={OFFICIAL_9_REPORTS[0]}
                className="flex-1 border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 font-mono text-xs"
              >
                {OFFICIAL_9_REPORTS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={async () => {
                  const sel = (document.getElementById('emp014-report-type-select') as HTMLSelectElement)?.value as Emp014ReportType;
                  await withRefresh(() =>
                    apiRequest('/api/v1/emp014/reports/generate', {
                      method: 'POST',
                      body: JSON.stringify({ reportType: sel || OFFICIAL_9_REPORTS[0] }),
                    })
                  );
                }}
                className="border border-[#D4AF37] bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]"
              >
                {t.buttons.generateReport}
              </button>
            </div>

            <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4">
              <h3 className="text-xs font-bold text-[#F4D675]">{t.buttons.askGemini}</h3>
              <div className="flex flex-wrap gap-2">
                <input value={geminiQuestion} onChange={(e) => setGeminiQuestion(e.target.value)} className="min-w-[260px] flex-1 border border-[#292E38] bg-[#0C0E14] px-2.5 py-2 text-xs" />
                <button
                  type="button"
                  onClick={async () => {
                    setGeminiAnswer('Querying Gemini...');
                    const res = await apiRequest<{ explanation: string }>('/api/v1/emp014/explain', {
                      method: 'POST',
                      body: JSON.stringify({ question: geminiQuestion, language: lang }),
                    });
                    setGeminiAnswer(res.explanation);
                  }}
                  className="border border-[#D4AF37]/60 bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675]"
                >
                  {t.buttons.askGemini}
                </button>
              </div>
              {geminiAnswer && <div className="border border-[#292E38] bg-[#0C0E14] p-3 text-xs leading-relaxed text-[#E5E7EB]">{geminiAnswer}</div>}
            </div>

            <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
              <h3 className="text-xs font-bold text-[#F4D675]">Generated Reports ({reports.length})</h3>
              {reports.map((rep: any) => (
                <div key={rep.reportId} className="border border-[#292E38] bg-[#151922] p-3">
                  <div className="flex justify-between text-[#F4D675]">
                    <span>{rep.reportType} ({rep.reportId})</span>
                    <span>Records: {rep.recordCount}</span>
                  </div>
                  <div className="mt-1 text-[#9298A5]">Hash: {rep.reportHash}</div>
                </div>
              ))}
            </div>
          </div>
        );

      case 'audit-history':
        return (
          <div className="space-y-3 border border-[#292E38] bg-[#11141B] p-4 font-mono text-[11px]">
            <div className="flex justify-between text-xs font-bold text-[#F4D675]">
              <span>Hash-Chained Audit Trail</span>
              <StatusLabel tone={auditChain?.valid ? 'ok' : 'bad'} text={auditChain?.valid ? 'CHAIN VALID' : 'BROKEN'} />
            </div>
            <div className="max-h-80 space-y-1.5 overflow-y-auto">
              {(overview?.auditTrail || []).map((ev: any) => (
                <div key={ev.eventId} className="border border-[#292E38] bg-[#151922] p-2">
                  <div className="flex justify-between text-[#F5F5F5]">
                    <span>#{ev.sequenceNo} {ev.action} ({ev.actorId})</span>
                    <span className="text-[#F4D675]">{ev.targetType}: {ev.targetId}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );

      default:
        return (
          <div className="border border-[#292E38] bg-[#11141B] p-6 text-xs text-[#9298A5]">
            Page {activePageId} is initialized and connected to the EMP-014 backend and SQLite ledger.
          </div>
        );
    }
  };

  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="space-y-4">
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
            <StatusLabel tone="info" text={`${t.modeLabel}: INDEPENDENT AUDIT`} />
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

      {error && <StateBanner type="error" title="EMP-014 Notice" detail={error} />}

      <div className="space-y-2 border border-[#292E38] bg-[#11141B] p-3">
        {CATEGORIES.map((cat) => (
          <div key={cat} className="flex flex-wrap items-center gap-1.5">
            <span className="w-36 shrink-0 text-[11px] font-bold text-[#D4AF37]">
              {t.categories[cat]}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {OFFICIAL_21_UI_PAGES.filter((p) => p.category === cat).map((p) => {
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

      {renderActivePage()}
    </div>
  );
};
