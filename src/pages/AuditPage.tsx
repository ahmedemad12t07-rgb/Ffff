import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

interface AuditPayload {
  findings: Array<{
    id: string;
    task_id: string | null;
    auditor_id: string;
    target: string;
    evidence: string;
    finding: string;
    severity: string;
    recommendation: string;
    status: string;
    retest_result: string | null;
    created_at: string;
  }>;
  logs: Array<{
    id: number;
    actor_id: string;
    actor_role: string;
    action: string;
    target_type: string;
    record_hash: string;
    created_at: string;
  }>;
  agents: Array<{ id: string; name_ar: string; status: string; task_count: number; error_rate: number | null }>;
  riskViolations: Array<{ id: string; event_type: string; severity: string; message: string; created_at: string }>;
  failedTests: Array<{ id: string; strategy_id: string; test_type: string; net_profit: number; max_drawdown: number }>;
}

interface V3AuditData {
  tests: Array<{
    test_id: string;
    title: string;
    expected_behavior: string;
    actual_behavior: string;
    pass_or_fail: string;
    evidence: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;
  ultimateGates: Array<{
    gate_id: string;
    name: string;
    owner: string;
    prerequisites: string;
    tests: string;
    acceptance_criteria: string;
    evidence: string;
    status: string;
    approval: string;
  }>;
  errors: Array<{
    id: string;
    category: string;
    severity: string;
    title: string;
    root_cause: string;
    corrective_action: string;
    status: string;
  }>;
  dlq: Array<{
    id: string;
    message_id: string;
    sender_id: string;
    receiver_id: string;
    reason: string;
    retry_count: number;
    created_at: string;
  }>;
}

const ERROR_CATEGORIES = [
  'MODEL ERROR', 'DATA ERROR', 'STRATEGY ERROR', 'RISK CALCULATION ERROR',
  'ACCOUNT SPEC ERROR', 'EXECUTION ERROR', 'DATABASE ERROR', 'API ERROR',
  'MESSAGE BUS ERROR', 'AUDIT ERROR', 'SECURITY ERROR', 'UI ERROR',
];

const AUDIT_SECTIONS = [
  '15 Supreme Tests',
  '14 Ultimate Gates',
  'Audit Findings',
  'Error Registry',
  'Dead Letter Queue',
  'Immutable Audit Log',
  '15 Quality Gates',
] as const;

export const AuditPage: React.FC = () => {
  const [data, setData] = useState<AuditPayload | null>(null);
  const [v3Data, setV3Data] = useState<V3AuditData | null>(null);
  const [section, setSection] = useState<(typeof AUDIT_SECTIONS)[number]>('15 Supreme Tests');
  const [gates, setGates] = useState<Array<{ id: string; name: string; status: string; evidence: string }>>([]);
  const [form, setForm] = useState({ target: '', evidence: '', finding: '', severity: 'HIGH', recommendation: '' });
  const [errForm, setErrForm] = useState({ category: 'DATA ERROR', severity: 'HIGH', title: '', rootCause: '', correctiveAction: '' });
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    const [res, foundation] = await Promise.all([
      apiRequest<AuditPayload>('/api/audit'),
      apiRequest<V3AuditData>('/api/v3/foundation'),
    ]);
    setData(res);
    setV3Data(foundation);
  }, []);

  useEffect(() => {
    loadAudit().catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل لوحة التدقيق'));
  }, [loadAudit]);

  useAutonomousSync(loadAudit);

  const handleCreateFinding = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/audit/findings', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setForm({ target: '', evidence: '', finding: '', severity: 'HIGH', recommendation: '' });
      setMsg('تم تسجيل نتيجة التدقيق المستقلة وتوليد تنبيه حوكمة.');
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'صلاحية المدقق مطلوبة لإضافة ملاحظات التدقيق');
    }
  };

  const handleFindingAction = async (id: string, status: string) => {
    setError(null);
    try {
      await apiRequest(`/api/audit/findings/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, retestResult: status === 'VERIFIED_FIXED' ? 'تم التحقق من الإصلاح' : undefined }),
      });
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'صلاحية المدقق مطلوبة لتنفيذ هذا الإجراء');
    }
  };

  const handleRunQualityGates = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ gates: typeof gates }>('/api/audit/quality-gates/run', { method: 'POST' });
      setGates(res.gates);
      setSection('15 Quality Gates');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل فحص بوابات الجودة');
    }
  };

  const handleRunSupremeTests = async () => {
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ passedCount: number; totalCount: number }>('/api/v3/supreme-tests/run', { method: 'POST' });
      setMsg(`تم تنفيذ مصفوفة الاختبارات القبولية الـ 15 فعلياً: ${res.passedCount}/${res.totalCount} PASS.`);
      setSection('15 Supreme Tests');
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'صلاحية المدقق مطلوبة لتشغيل اختبارات القبول');
    }
  };

  const handleRunIndependenceTest = async () => {
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ resultingLevel: string }>('/api/v3/independence-test', { method: 'POST' });
      setMsg(`تم التحقق من استقلالية الأدوار والذاكرة: ${res.resultingLevel}`);
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'صلاحية المدقق مطلوبة لتشغيل اختبار الاستقلالية');
    }
  };

  const handleCreateErrorRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/v3/errors', { method: 'POST', body: JSON.stringify(errForm) });
      setErrForm({ category: 'DATA ERROR', severity: 'HIGH', title: '', rootCause: '', correctiveAction: '' });
      setMsg('تم توثيق الخطأ في سجل Error Registry الدائم.');
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'صلاحية المدقق مطلوبة لتسجيل الأخطاء');
    }
  };

  if (!data) {
    return <div className="py-10 text-center text-sm text-[#9298A5]">جارٍ تحميل غرفة التدقيق والجودة المستقلة MGR-004...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-en text-xs font-bold text-[#D4AF37]">MGR-004 · EMP-014 · EMP-015 INDEPENDENT AUDIT</div>
          <h1 className="mt-1 text-xl font-bold text-[#F5F5F5]">غرفة الجودة والتدقيق المستقل</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            سجل تدقيق مشفر بالسلاسل غير قابل للحذف أو التعديل حتى من الرئيس التنفيذي.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleRunSupremeTests}
            className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2.5 text-xs font-bold text-[#08090D]"
          >
            <ClipboardCheck className="h-4 w-4" />
            <span>تشغيل الاختبارات الإلزامية الـ 15</span>
          </button>
          <button
            type="button"
            onClick={handleRunIndependenceTest}
            className="rounded-lg border border-[#D4AF37]/40 bg-[#151922] px-3.5 py-2.5 text-xs font-bold text-[#F4D675]"
          >
            اختبار استقلالية العقول
          </button>
          <button
            type="button"
            onClick={handleRunQualityGates}
            className="rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2.5 text-xs font-bold text-[#F5F5F5]"
          >
            بوابات الجودة 15
          </button>
        </div>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">{msg}</div>}

      <div className="flex gap-1.5 overflow-x-auto rounded-xl border border-[#292E38] bg-[#11141B] p-1.5">
        {AUDIT_SECTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setSection(s)}
            className={`font-en whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold ${
              section === s ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5]'
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      {section === 'Audit Findings' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleCreateFinding} className="luxury-surface space-y-3 rounded-2xl p-5 text-xs lg:col-span-4">
            <h2 className="text-sm font-bold text-[#F5F5F5]">تسجيل نتيجة تدقيق / اعتراض مستقل</h2>
            <input
              type="text"
              required
              placeholder="الهدف (Target e.g. STRAT-001 / CEO-001)"
              value={form.target}
              onChange={(e) => setForm({ ...form, target: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            />
            <select
              value={form.severity}
              onChange={(e) => setForm({ ...form, severity: e.target.value })}
              className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            >
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
            <textarea
              rows={2}
              required
              placeholder="الأدلة المثبتة (Evidence)"
              value={form.evidence}
              onChange={(e) => setForm({ ...form, evidence: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-[#F5F5F5]"
            />
            <textarea
              rows={2}
              required
              placeholder="نتيجة التدقيق والمخالفة (Finding)"
              value={form.finding}
              onChange={(e) => setForm({ ...form, finding: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-[#F5F5F5]"
            />
            <input
              type="text"
              required
              placeholder="التوصية والإجراء الملزم"
              value={form.recommendation}
              onChange={(e) => setForm({ ...form, recommendation: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            />
            <button type="submit" className="w-full rounded-lg bg-[#E34D59] px-4 py-2.5 font-bold text-white">
              إصدار ملاحظة تدقيق
            </button>
          </form>

          <div className="luxury-surface space-y-3 rounded-2xl p-5 lg:col-span-8">
            <h2 className="text-sm font-bold text-[#F5F5F5]">جدول نتائج التدقيق</h2>
            {data.findings.length === 0 ? (
              <p className="py-10 text-center text-xs text-[#9298A5]">لا توجد نتائج تدقيق مفتوحة حالياً.</p>
            ) : (
              data.findings.map((f) => (
                <div key={f.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-en font-bold text-[#F4D675]">
                      {f.id} · {f.severity} · {f.target} · {f.status}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleFindingAction(f.id, 'REJECTED')}
                        className="rounded border border-[#E34D59]/40 px-2 py-1 text-[11px] text-[#E34D59]"
                      >
                        رفض الاعتماد
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFindingAction(f.id, 'RETEST_REQUIRED')}
                        className="rounded border border-[#F2A93B]/40 px-2 py-1 text-[11px] text-[#F2A93B]"
                      >
                        طلب إعادة الاختبار
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFindingAction(f.id, 'VERIFIED_FIXED')}
                        className="rounded border border-[#20B486]/40 px-2 py-1 text-[11px] text-[#20B486]"
                      >
                        التحقق من الإصلاح
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 font-semibold text-[#F5F5F5]">{f.finding}</div>
                  <div className="mt-1 text-[#9298A5]">الأدلة: {f.evidence} · التوصية: {f.recommendation}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {section === '15 Quality Gates' && (
        <div className="luxury-surface rounded-2xl p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-bold text-[#F5F5F5]">نتائج اختبار بوابات الجودة المؤسسية (15 Gates)</h2>
            <button type="button" onClick={handleRunQualityGates} className="text-xs text-[#D4AF37]">
              إعادة الفحص الآن
            </button>
          </div>
          {gates.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#9298A5]">اضغط "تشغيل بوابات الجودة الـ 15" لبدء التحقق المباشر.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {gates.map((g) => (
                <div key={g.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-en font-bold text-[#F4D675]">{g.id} · {g.name}</span>
                    <span
                      className={`font-en inline-flex items-center gap-1 font-bold ${
                        g.status === 'PASS' ? 'text-[#20B486]' : g.status === 'FAIL' ? 'text-[#E34D59]' : 'text-[#F2A93B]'
                      }`}
                    >
                      {g.status === 'PASS' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                      {g.status}
                    </span>
                  </div>
                  <div className="mt-2 text-[#9298A5]">{g.evidence}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {section === 'Immutable Audit Log' && (
        <div className="luxury-surface rounded-2xl p-5">
          <h2 className="mb-3 text-sm font-bold text-[#F5F5F5]">سجل التدقيق التشفيري غير القابل للحذف</h2>
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-2">#</th>
                  <th className="py-2">Actor / Role</th>
                  <th className="py-2">Action</th>
                  <th className="py-2">SHA-256 Chain Hash</th>
                  <th className="py-2">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]">
                {data.logs.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono-num py-2 text-[#D4AF37]">{l.id}</td>
                    <td className="font-en py-2">{l.actor_role}</td>
                    <td className="font-en py-2 font-semibold text-[#F5F5F5]">{l.action}</td>
                    <td className="font-mono-num py-2 text-[10px] text-[#9298A5]" dir="ltr">{l.record_hash.slice(0, 20)}...</td>
                    <td className="font-mono-num py-2 text-[#9298A5]">{new Date(l.created_at).toLocaleString('en-GB')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === '15 Supreme Tests' && v3Data && (
        <div className="luxury-surface rounded-2xl p-5">
          <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">مصفوفة اختبارات القبول الإلزامية (TEST-001 .. TEST-015)</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {v3Data.tests.map((t) => (
              <div key={t.test_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-en font-bold text-[#F4D675]">{t.test_id} · {t.title}</span>
                  <span className={`font-en font-bold ${t.pass_or_fail === 'PASS' ? 'text-[#20B486]' : t.pass_or_fail === 'FAIL' ? 'text-[#E34D59]' : 'text-[#9298A5]'}`}>
                    {t.pass_or_fail}
                  </span>
                </div>
                <div className="text-[#9298A5]">المتوقع: {t.expected_behavior}</div>
                <div className="text-[#F5F5F5]">الفعلي: {t.actual_behavior}</div>
                <div className="text-[11px] text-[#9298A5]">الدليل: {t.evidence}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === '14 Ultimate Gates' && v3Data && (
        <div className="luxury-surface rounded-2xl p-5">
          <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">بوابات الجودة الأعلى الـ 14 (Ultimate V3.0 Gates)</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {v3Data.ultimateGates.map((g) => (
              <div key={g.gate_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-en font-bold text-[#F4D675]">{g.gate_id} · {g.name}</span>
                  <span className={`font-en font-bold ${g.status === 'PASS' ? 'text-[#20B486]' : g.status === 'DEGRADED' ? 'text-[#F2A93B]' : 'text-[#9298A5]'}`}>
                    {g.status}
                  </span>
                </div>
                <div className="text-[#9298A5]">المسؤول: <span className="font-en text-[#F5F5F5]">{g.owner}</span> · الاعتماد: {g.approval}</div>
                <div className="text-[#F5F5F5]">{g.acceptance_criteria}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === 'Error Registry' && v3Data && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleCreateErrorRecord} className="luxury-surface space-y-3 rounded-2xl p-5 text-xs lg:col-span-4">
            <h2 className="text-sm font-bold text-[#F5F5F5]">تسجيل خطأ جديد (12 فئة)</h2>
            <select
              value={errForm.category}
              onChange={(e) => setErrForm({ ...errForm, category: e.target.value })}
              className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            >
              {ERROR_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input
              type="text"
              required
              placeholder="عنوان الخطأ"
              value={errForm.title}
              onChange={(e) => setErrForm({ ...errForm, title: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            />
            <textarea
              rows={2}
              required
              placeholder="السبب الجذري (Root Cause)"
              value={errForm.rootCause}
              onChange={(e) => setErrForm({ ...errForm, rootCause: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-[#F5F5F5]"
            />
            <textarea
              rows={2}
              required
              placeholder="الإجراء التصحيحي"
              value={errForm.correctiveAction}
              onChange={(e) => setErrForm({ ...errForm, correctiveAction: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-[#F5F5F5]"
            />
            <button type="submit" className="w-full rounded-lg bg-[#E34D59] px-4 py-2.5 font-bold text-white">
              توثيق في Error Registry
            </button>
          </form>
          <div className="luxury-surface space-y-2 rounded-2xl p-5 text-xs lg:col-span-8">
            <h2 className="text-sm font-bold text-[#F5F5F5]">سجل الأخطاء الدائم</h2>
            {v3Data.errors.length === 0 ? (
              <p className="py-8 text-center text-[#9298A5]">لا توجد أخطاء مسجلة حالياً.</p>
            ) : (
              v3Data.errors.map((er) => (
                <div key={er.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                  <div className="font-en font-bold text-[#F4D675]">{er.id} · {er.category} · {er.status}</div>
                  <div className="mt-1 font-semibold text-[#F5F5F5]">{er.title}</div>
                  <div className="mt-1 text-[#9298A5]">السبب: {er.root_cause} · التصحيح: {er.corrective_action}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {section === 'Dead Letter Queue' && v3Data && (
        <div className="luxury-surface rounded-2xl p-5 text-xs">
          <h2 className="mb-3 text-sm font-bold text-[#F5F5F5]">قائمة الرسائل الفاشلة (Dead Letter Queue)</h2>
          {v3Data.dlq.length === 0 ? (
            <p className="py-8 text-center text-[#9298A5]">قائمة Dead Letter Queue فارغة.</p>
          ) : (
            <div className="space-y-2">
              {v3Data.dlq.map((d) => (
                <div key={d.id} className="rounded-lg border border-[#E34D59]/30 bg-[#08090D] p-3">
                  <div className="font-en font-bold text-[#E34D59]">{d.id} · {d.sender_id} → {d.receiver_id} (Retries: {d.retry_count})</div>
                  <div className="mt-1 text-[#F5F5F5]">{d.reason}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
