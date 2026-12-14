import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Crown,
  Play,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import { ThreeGoldEmblem } from '../components/ThreeGoldEmblem';

interface CeoOverview {
  decisions: Array<{
    id: string;
    decision_type: string;
    title: string;
    rationale: string;
    risk_clearance: string;
    audit_clearance: string;
    issued_by: string;
    created_at: string;
  }>;
  tasks: Array<{
    id: string;
    title: string;
    assigned_agent_id: string;
    priority: string;
    status: string;
    verification_status: string;
  }>;
  strategies: Array<{ id: string; name: string; code: string; status: string; backtest_status: string }>;
  findings: Array<{ id: string; severity: string; target: string; finding: string; status: string }>;
  riskProfile: { halted: number; halt_reason: string | null; max_daily_drawdown_pct: number };
  agents: Array<{ id: string; name_ar: string; tier: string; status: string; task_count: number; last_report: string | null }>;
  policies: Array<{ id: string; title: string; rule: string }>;
}

interface V3Foundation {
  units: Array<{
    unit_id: string;
    name: string;
    owner: string;
    objective: string;
    restrictions: string;
    acceptance_tests: string;
    implemented: number;
    connected: number;
    tested: number;
    status: string;
  }>;
  stages: Array<{ stage_no: number; stage_code: string; title: string; acceptance_criteria: string; status: string }>;
  errors: Array<{ id: string; category: string; severity: string; title: string; status: string }>;
}

interface AgentMatrixRow {
  employeeId: string;
  employeeName: string;
  nameEn: string;
  tier: string;
  supervisorId: string | null;
  creationStatus: string;
  implementationStatus: string;
  connectionStatus: string;
  testStatus: string;
  approvalStatus: string;
  independenceLevel: string;
  assignedTasks: number;
  completedTasks: number;
  pendingTasks: number;
  failedTasks: number;
  runtimeStatus: string;
}

interface V4CommandCenter {
  ceoLifecycle: {
    designed: boolean;
    implemented: boolean;
    connected: boolean;
    tested: boolean;
    approved: boolean;
    approvalNote: string;
  };
  engines: Array<{
    engine_id: string;
    name_en: string;
    name_ar: string;
    description: string;
    designed: number;
    implemented: number;
    connected: number;
    tested: number;
    approved: number;
    status: string;
    last_run_at: string | null;
    last_output_summary: string | null;
  }>;
  managersStatus: AgentMatrixRow[];
  employeesStatus: AgentMatrixRow[];
  ceoTests: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;
  dailyCycles: Array<{
    id: string;
    triggered_by: string;
    phase_1_review_json: string;
    phase_2_priorities_json: string;
    phase_7_memory_id: string;
    status: string;
    created_at: string;
  }>;
  crises: Array<{
    id: string;
    severity: string;
    title: string;
    affected_units_json: string;
    frozen_operations_json: string;
    recovery_verified: number;
    independent_approval_by: string | null;
    status: string;
    created_at: string;
  }>;
  resourceUsage: Array<{
    id: string;
    service_key: string;
    agent_id: string;
    operation: string;
    latency_ms: number;
    units_consumed: number;
    budget_limit: number;
    status: string;
    created_at: string;
  }>;
  totalUnitsConsumed: number;
  knowledgeLinks: Array<{
    id: string;
    title: string;
    fact_or_assumption: string;
    linked_strategy_id: string | null;
    notes: string;
    review_status: string;
    created_at: string;
  }>;
  claimVerifications: Array<{
    id: string;
    claim_title: string;
    verdict: string;
    q10_remaining_gaps: string;
    created_at: string;
  }>;
  leadershipEvaluations: Array<{
    id: string;
    decision_accuracy_pct: number | null;
    exec_errors_count: number;
    delegation_accuracy_pct: number | null;
    governance_compliance_pct: number;
    detected_biases_json: string;
    self_approval_allowed: number;
    notes: string;
    created_at: string;
  }>;
}

const DECISION_CYCLE_13 = [
  '1. تحديد الهدف التنفيذي والمجال (XAUUSD)',
  '2. التحقق من جودة البيانات وصلاحيتها',
  '3. مراجعة H4 وH1 وM15 دون إجبار اتفاق',
  '4. قراءة تقارير المديرين الأربعة المستقلة',
  '5. فحص توافق الاستراتيجية وشروط عدم التداول',
  '6. احتساب التكاليف (السبريد/العمولة/الانزلاق)',
  '7. استشارة محرك المخاطر ومواصفات حساب السنت',
  '8. فحص عدم وجود أمر مكرر أو Kill Switch نشط',
  '9. فحص عدم وجود مخالفة Audit مفتوحة',
  '10. إصدار القرار النهائي (ACCEPT/REJECT/WAIT/REANALYZE/NO_TRADE)',
  '11. توثيق المبررات والبدائل ومستوى اليقين',
  '12. الحفظ في الذاكرة المؤسسية وسجل التدقيق SHA-256',
  '13. المراجعة اللاحقة عبر CEO-ENGINE-004',
];

const CEO_TABS = [
  { id: 'overview', label: 'A. Executive Overview' },
  { id: 'engines', label: 'B. 15 CEO Engines' },
  { id: 'workforce', label: 'C. 4 Managers & 15 Employees' },
  { id: 'tasks', label: 'D. Task Command' },
  { id: 'decisions', label: 'E. Executive Decisions' },
  { id: 'crisis', label: 'F. Crisis & Recovery' },
  { id: 'performance', label: 'G. Performance & Knowledge' },
  { id: 'audit', label: 'H. Audit, Claims & 15 CEO Tests' },
  { id: 'stages', label: '9 Stages & 18 Units' },
] as const;

export const CeoPage: React.FC = () => {
  const [tab, setTab] = useState<(typeof CEO_TABS)[number]['id']>('overview');
  const [data, setData] = useState<CeoOverview | null>(null);
  const [v3, setV3] = useState<V3Foundation | null>(null);
  const [v4, setV4] = useState<V4CommandCenter | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);

  const [decisionType, setDecisionType] = useState('WAIT');
  const [decisionTitle, setDecisionTitle] = useState('');
  const [decisionRationale, setDecisionRationale] = useState('');

  const [taskTitle, setTaskTitle] = useState('');
  const [taskAgent, setTaskAgent] = useState('MGR-001');
  const [taskCriteria, setTaskCriteria] = useState('');

  const [counselPrompt, setCounselPrompt] = useState('');
  const [counselReply, setCounselReply] = useState<string | null>(null);
  const [counselLoading, setCounselLoading] = useState(false);

  const [crisisForm, setCrisisForm] = useState({ severity: 'HIGH', title: '', affectedUnits: 'MGR-001, EMP-001' });
  const [claimForm, setClaimForm] = useState({
    claimTitle: '',
    q1WhatCreated: '',
    q2WhereCreated: '',
    q3WorkingFunction: '',
    q4ToolUsed: '',
    q5ActuallyConnected: 'NO',
    q6TestExecuted: 'NO',
    q7TestResult: 'NOT_RUN',
    q8ExecutionEvidence: '',
    q9IndependentReview: 'NO',
    q10RemainingGaps: '',
  });
  const [knowledgeForm, setKnowledgeForm] = useState({ title: '', factOrAssumption: 'FACT', linkedStrategyId: 'STRAT-001', notes: '' });

  const loadData = useCallback(async () => {
    try {
      setError(null);
      const [res, foundation, commandCenter] = await Promise.all([
        apiRequest<CeoOverview>('/api/ceo/overview'),
        apiRequest<V3Foundation>('/api/v3/foundation'),
        apiRequest<V4CommandCenter>('/api/v4/ceo/command-center'),
      ]);
      setData(res);
      setV3(foundation);
      setV4(commandCenter);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الوصول لغرفة الرئيس التنفيذي');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useAutonomousSync(loadData);

  const handleRunDailyCycle = async () => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/v4/ceo/daily-cycle', { method: 'POST' });
      setMsg('تم تنفيذ دورة القيادة اليومية ذات المراحل السبع وحفظها في الذاكرة المؤسسية.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل دورة القيادة');
    }
  };

  const handleEvaluateLeadership = async () => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/v4/ceo/evaluate-leadership', { method: 'POST' });
      setMsg('تم تشغيل محرك تقييم القيادة الذاتية (CEO-ENGINE-004) دون اعتماد ذاتي.');
      setTab('performance');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تقييم القيادة');
    }
  };

  const handleRunCeoTests = async () => {
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ passedCount: number; totalCount: number }>('/api/v4/ceo/tests/run', { method: 'POST' });
      setMsg(`تم تشغيل اختبارات القيادة الـ 15 فعلياً: ${res.passedCount}/${res.totalCount} PASS.`);
      setTab('audit');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'يتطلب تشغيل الاختبارات صلاحية المدقق أو مدير النظام');
    }
  };

  const handleApproveCeo = async () => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/v4/ceo/approve', { method: 'POST' });
      setMsg('تم تسجيل الاعتماد المستقل للرئيس التنفيذي CEO-001.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'الاعتماد النهائي مقصور على AUDITOR / SUPER ADMIN بعد نجاح الاختبارات الـ 15');
    }
  };

  const handleApproveAll = async () => {
    setApprovingAll(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{
        updatedAgents: number;
        updatedEngines: number;
        totalApprovedAgents: number;
        totalApprovedEngines: number;
      }>('/api/ceo/approve-all', { method: 'POST', body: '{}' });
      setMsg(
        `تم اعتماد الكل بنجاح: ${res.totalApprovedAgents} موظفاً ومديراً APPROVED · ${res.totalApprovedEngines} محركاً (Appr:1) · تم تحديث ${res.updatedAgents} وكيلاً و${res.updatedEngines} محركاً.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد الموظفين والمحركات في قاعدة البيانات.');
    } finally {
      setApprovingAll(false);
    }
  };

  const handleDeclareCrisis = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/v4/ceo/crises', {
        method: 'POST',
        body: JSON.stringify({
          severity: crisisForm.severity,
          title: crisisForm.title,
          affectedUnits: crisisForm.affectedUnits.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      setCrisisForm({ ...crisisForm, title: '' });
      setMsg('تم إعلان الأزمة واحتواء الوحدات المتضررة.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعلان الأزمة');
    }
  };

  const handleApproveRecovery = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/api/v4/ceo/crises/${id}/approve-recovery`, { method: 'PATCH' });
      setMsg('تم اعتماد الاستعادة من المدقق المستقل.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'اعتماد الاستعادة مقصور على صلاحية التدقيق المستقل');
    }
  };

  const handleVerifyClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest<{ verdict: string }>('/api/v4/ceo/verify-claim', {
        method: 'POST',
        body: JSON.stringify(claimForm),
      });
      setMsg(`نتيجة بروتوكول منع الادعاء الكاذب: ${res.verdict}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التحقق من الادعاء');
    }
  };

  const handleAddKnowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/v4/ceo/knowledge', {
        method: 'POST',
        body: JSON.stringify(knowledgeForm),
      });
      setKnowledgeForm({ ...knowledgeForm, title: '', notes: '' });
      setMsg('تم ربط المعرفة الاستراتيجية بسجل CEO-ENGINE-009.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة المعرفة');
    }
  };

  const handleIssueDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/decisions', {
        method: 'POST',
        body: JSON.stringify({ decisionType, title: decisionTitle, rationale: decisionRationale }),
      });
      setDecisionTitle('');
      setDecisionRationale('');
      setMsg('تم توثيق القرار التنفيذي وحفظه في الذاكرة المؤسسية وسجل التدقيق.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إصدار القرار');
    }
  };

  const handleDispatchTask = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title: taskTitle,
          assignedAgentId: taskAgent,
          supervisorId: 'CEO-001',
          priority: 'HIGH',
          acceptanceCriteria: taskCriteria,
        }),
      });
      setTaskTitle('');
      setTaskCriteria('');
      setMsg(`تم إرسال المهمة إلى ${taskAgent} وتوثيقها في سجل الرسائل.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء المهمة');
    }
  };

  const handleRunCounsel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!counselPrompt.trim()) return;
    setCounselLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ text: string }>('/api/agents/CEO-001/run', {
        method: 'POST',
        body: JSON.stringify({ prompt: counselPrompt }),
      });
      setCounselReply(res.text);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل استشارة CEO-001');
    } finally {
      setCounselLoading(false);
    }
  };

  if (loading) {
    return <div className="py-10 text-center text-sm text-[#9298A5]">جارٍ تحميل غرفة القيادة التنفيذية CEO-001 V4.0...</div>;
  }

  if (!data || !v4) {
    return (
      <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 p-6 text-sm text-[#E34D59]">
        {error || 'غير مصرح بالوصول إلى غرفة الرئيس التنفيذي.'}
      </div>
    );
  }

  const ceo = v4.ceoLifecycle;

  return (
    <div className="space-y-6">
      {/* Header Banner + A. CEO STATUS */}
      <div className="luxury-surface-gold grid grid-cols-1 items-center gap-6 rounded-2xl p-6 lg:grid-cols-12">
        <div className="lg:col-span-8 space-y-4">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#D4AF37]">
            <Crown className="h-4 w-4" />
            <span className="font-en">CEO-001 · SUPREME EXECUTIVE BRAIN V4.0</span>
          </div>
          <h1 className="text-2xl font-bold text-[#F5F5F5]">غرفة القيادة العليا للرئيس التنفيذي (V4.0)</h1>

          {/* A. CEO STATUS Strip (Explicitly separated lifecycle states) */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 text-xs">
            {[
              ['DESIGNED', ceo.designed],
              ['IMPLEMENTED', ceo.implemented],
              ['CONNECTED', ceo.connected],
              ['TESTED', ceo.tested],
              ['APPROVED', ceo.approved],
            ].map(([lbl, ok]) => (
              <div key={String(lbl)} className="rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-center">
                <div className="font-en text-[10px] text-[#9298A5]">{lbl}</div>
                <div className={`font-en mt-1 text-xs font-bold ${ok ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                  {ok ? 'YES' : 'PENDING'}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleRunDailyCycle}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D]"
            >
              <Play className="h-3.5 w-3.5" />
              <span>تشغيل دورة القيادة اليومية (7 مراحل)</span>
            </button>
            <button
              type="button"
              onClick={handleEvaluateLeadership}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#151922] px-3.5 py-2 text-xs font-bold text-[#F4D675]"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>تقييم القيادة (CEO-ENGINE-004)</span>
            </button>
            <button
              type="button"
              onClick={handleRunCeoTests}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-bold text-[#F5F5F5]"
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              <span>اختبارات CEO-001 الـ 15</span>
            </button>
            {!ceo.approved && (
              <button
                type="button"
                onClick={handleApproveCeo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#20B486]/40 bg-[#20B486]/10 px-3.5 py-2 text-xs font-bold text-[#20B486]"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>اعتماد مستقل (AUDITOR)</span>
              </button>
            )}
            <button
              type="button"
              disabled={approvingAll}
              onClick={() => void handleApproveAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#20B486]/50 bg-[#20B486]/15 px-3.5 py-2 text-xs font-bold text-[#20B486] hover:bg-[#20B486]/25 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{approvingAll ? 'جارٍ اعتماد الكل...' : 'Approve All / اعتماد الكل'}</span>
            </button>
          </div>
          <div className="text-[11px] text-[#9298A5]">{ceo.approvalNote}</div>
        </div>
        <div className="lg:col-span-4">
          <ThreeGoldEmblem heightClass="h-44" />
        </div>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-sm text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-sm text-[#20B486]">{msg}</div>}

      {/* Navigation */}
      <div className="flex gap-1.5 overflow-x-auto rounded-xl border border-[#292E38] bg-[#11141B] p-1.5">
        {CEO_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`font-en whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              tab === t.id ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:text-[#F5F5F5]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* A. OVERVIEW */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="luxury-surface rounded-xl p-5">
            <h2 className="text-base font-bold text-[#F5F5F5]">موجز المستشار التنفيذي (CEO-001 AI)</h2>
            <form onSubmit={handleRunCounsel} className="mt-3 space-y-3">
              <textarea
                rows={3}
                value={counselPrompt}
                onChange={(e) => setCounselPrompt(e.target.value)}
                placeholder="مثال: حلّل تعارض تقارير المديرين ورتب الأولويات المؤسسية لـ XAUUSD..."
                className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-sm text-[#F5F5F5]"
              />
              <button type="submit" disabled={counselLoading} className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                <Send className="h-3.5 w-3.5" />
                <span>{counselLoading ? 'جارٍ التشغيل...' : 'تشغيل تحليل CEO-001'}</span>
              </button>
            </form>
            {counselReply && (
              <div className="mt-4 whitespace-pre-wrap rounded-lg border border-[#D4AF37]/30 bg-[#08090D] p-4 text-xs text-[#F5F5F5]">{counselReply}</div>
            )}
          </div>

          <div className="luxury-surface rounded-xl p-5 space-y-3">
            <h2 className="text-base font-bold text-[#F5F5F5]">آخر دورات القيادة اليومية (7 مراحل)</h2>
            {v4.dailyCycles.length === 0 ? (
              <p className="text-xs text-[#9298A5]">لم تُشغّل دورة قيادة يومية بعد. اضغط الزر أعلاه للتنفيذ الفعلي.</p>
            ) : (
              v4.dailyCycles.slice(0, 4).map((cy) => {
                const prios = JSON.parse(cy.phase_2_priorities_json) as Array<{ rank: number; category: string; action: string }>;
                return (
                  <div key={cy.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs space-y-1">
                    <div className="flex justify-between font-en font-bold text-[#F4D675]">
                      <span>{cy.id}</span>
                      <span className="text-[#20B486]">{cy.status}</span>
                    </div>
                    <div className="text-[#9298A5]">Memory Ref: {cy.phase_7_memory_id}</div>
                    <ul className="list-disc pr-4 text-[11px] text-[#F5F5F5]">
                      {prios.slice(0, 3).map((p) => (
                        <li key={p.rank}>{p.category}: {p.action}</li>
                      ))}
                    </ul>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* B. 15 CEO ENGINES */}
      {tab === 'engines' && (
        <div className="luxury-surface rounded-xl p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#F5F5F5]">محركات القيادة التنفيذية الخمسة عشر (CEO-ENGINE-001 .. 015)</h2>
            <button
              type="button"
              disabled={approvingAll}
              onClick={() => void handleApproveAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#20B486]/50 bg-[#20B486]/15 px-3 py-1.5 text-xs font-bold text-[#20B486] hover:bg-[#20B486]/25 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{approvingAll ? 'جارٍ الاعتماد...' : 'Approve All / اعتماد الكل'}</span>
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {v4.engines.map((e) => (
              <div key={e.engine_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-en font-bold text-[#F4D675]">{e.engine_id}</span>
                  <span className="font-en font-bold text-[#20B486]">{e.status}</span>
                </div>
                <div className="font-bold text-[#F5F5F5]">{e.name_ar}</div>
                <div className="font-en text-[11px] text-[#D4AF37]">{e.name_en}</div>
                <div className="text-[11px] text-[#9298A5]">{e.description}</div>
                <div className="font-en pt-1 text-[10px] text-[#9298A5]">
                  Design:{e.designed} · Impl:{e.implemented} · Conn:{e.connected} · Test:{e.tested} ·{' '}
                  <span className={e.approved === 1 ? 'font-bold text-[#20B486]' : 'font-bold text-[#F2A93B]'}>
                    Appr:{e.approved}
                  </span>
                </div>
                {e.last_output_summary && <div className="text-[10px] text-[#20B486]">{e.last_output_summary}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* C. 4 MANAGERS & 15 EMPLOYEES MATRIX (REAL SEPARATE STATUSES) */}
      {tab === 'workforce' && (
        <div className="space-y-6">
          <div className="luxury-surface rounded-xl p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#F5F5F5]">B. حالة المديرين الأربعة (MANAGEMENT STATUS)</h2>
              <button
                type="button"
                disabled={approvingAll}
                onClick={() => void handleApproveAll()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#20B486]/50 bg-[#20B486]/15 px-3 py-1.5 text-xs font-bold text-[#20B486] hover:bg-[#20B486]/25 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>{approvingAll ? 'جارٍ الاعتماد...' : 'Approve All / اعتماد الكل'}</span>
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
              {v4.managersStatus.map((m) => (
                <div key={m.employeeId} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-1">
                  <div className="font-en font-bold text-[#F4D675]">{m.employeeId} · {m.implementationStatus}</div>
                  <div className="font-bold text-[#F5F5F5]">{m.employeeName}</div>
                  <div className="font-en text-[11px] text-[#9298A5]">
                    Conn: {m.connectionStatus} · Test: {m.testStatus} ·{' '}
                    <span className={m.approvalStatus === 'APPROVED' ? 'font-bold text-[#20B486]' : 'font-bold text-[#F2A93B]'}>
                      {m.approvalStatus}
                    </span>
                  </div>
                  <div className="font-mono-num text-[11px] text-[#F5F5F5]">
                    Assigned: {m.assignedTasks} · Verified: {m.completedTasks} · Pending: {m.pendingTasks}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="luxury-surface rounded-xl p-5">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">C. مصفوفة الموظفين الخمسة عشر (EMPLOYEE STATUS — بدون إكمال آلي كاذب)</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[11px] text-[#9298A5]">
                  <tr>
                    <th className="py-2">ID</th>
                    <th className="py-2">Name</th>
                    <th className="py-2">Created</th>
                    <th className="py-2">Impl</th>
                    <th className="py-2">Connection</th>
                    <th className="py-2">Test</th>
                    <th className="py-2">Approval</th>
                    <th className="py-2">Assigned</th>
                    <th className="py-2">Verified</th>
                    <th className="py-2">Pending</th>
                    <th className="py-2">Failed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {v4.employeesStatus.map((e) => (
                    <tr key={e.employeeId}>
                      <td className="font-en py-2 font-bold text-[#F4D675]">{e.employeeId}</td>
                      <td className="py-2 text-[#F5F5F5]">{e.employeeName}</td>
                      <td className="font-en py-2 text-[#20B486]">{e.creationStatus}</td>
                      <td className={`font-en py-2 font-bold ${e.implementationStatus === 'IMPLEMENTED' ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                        {e.implementationStatus}
                      </td>
                      <td className="font-en py-2 text-[#9298A5]">{e.connectionStatus}</td>
                      <td className="font-en py-2 text-[#9298A5]">{e.testStatus}</td>
                      <td className={`font-en py-2 font-bold ${e.approvalStatus === 'APPROVED' ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                        {e.approvalStatus}
                      </td>
                      <td className="font-mono-num py-2">{e.assignedTasks}</td>
                      <td className="font-mono-num py-2 text-[#20B486]">{e.completedTasks}</td>
                      <td className="font-mono-num py-2 text-[#F2A93B]">{e.pendingTasks}</td>
                      <td className="font-mono-num py-2 text-[#E34D59]">{e.failedTasks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* D. TASK COMMAND */}
      {tab === 'tasks' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleDispatchTask} className="luxury-surface space-y-4 rounded-xl p-5 lg:col-span-5">
            <h2 className="text-base font-bold text-[#F5F5F5]">إسناد مهمة قيادية جديدة</h2>
            <input type="text" required placeholder="عنوان المهمة" value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2.5 text-sm text-[#F5F5F5]" />
            <select value={taskAgent} onChange={(e) => setTaskAgent(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2.5 text-sm text-[#F5F5F5]">
              {data.agents.map((a) => (
                <option key={a.id} value={a.id}>{a.id} — {a.name_ar}</option>
              ))}
            </select>
            <textarea rows={3} required placeholder="معايير القبول" value={taskCriteria} onChange={(e) => setTaskCriteria(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-sm text-[#F5F5F5]" />
            <button type="submit" className="w-full rounded-lg bg-[#D4AF37] px-4 py-2.5 text-sm font-bold text-[#08090D]">توزيع المهمة</button>
          </form>
          <div className="luxury-surface rounded-xl p-5 lg:col-span-7">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">المهام الموزعة (COMPLETED لا يساوي VERIFIED)</h2>
            <div className="space-y-2">
              {data.tasks.length === 0 ? <p className="text-xs text-[#9298A5]">لا توجد مهام مسجلة حالياً.</p> : data.tasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                  <div>
                    <div className="font-semibold text-[#F5F5F5]">{t.title}</div>
                    <div className="font-en text-[#9298A5]">{t.id} · {t.assigned_agent_id}</div>
                  </div>
                  <div className="font-en font-bold text-[#F4D675]">{t.status}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* E. EXECUTIVE DECISIONS */}
      {tab === 'decisions' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleIssueDecision} className="luxury-surface space-y-4 rounded-xl p-5 lg:col-span-5">
            <h2 className="text-base font-bold text-[#F5F5F5]">إصدار قرار تنفيذي رسمي (CEO-ENGINE-006)</h2>
            <div className="grid grid-cols-2 gap-2">
              {['ACCEPT', 'REJECT', 'WAIT', 'REANALYZE', 'NO_TRADE', 'REQUEST_MORE_DATA', 'HALT_SYSTEM'].map((dt) => (
                <button
                  key={dt}
                  type="button"
                  onClick={() => setDecisionType(dt)}
                  className={`font-en rounded-lg border px-3 py-2 text-xs font-bold ${
                    decisionType === dt ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F4D675]' : 'border-[#292E38] bg-[#08090D] text-[#9298A5]'
                  }`}
                >
                  {dt}
                </button>
              ))}
            </div>
            <input type="text" required placeholder="عنوان القرار" value={decisionTitle} onChange={(e) => setDecisionTitle(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-sm text-[#F5F5F5]" />
            <textarea rows={3} required placeholder="المبررات والأدلة" value={decisionRationale} onChange={(e) => setDecisionRationale(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-sm text-[#F5F5F5]" />
            <button type="submit" className="w-full rounded-lg bg-[#D4AF37] px-4 py-2.5 text-sm font-bold text-[#08090D]">توثيق القرار</button>
            <ol className="space-y-1 border-t border-[#292E38] pt-3 text-[11px] text-[#9298A5]">
              {DECISION_CYCLE_13.map((s) => <li key={s}>{s}</li>)}
            </ol>
          </form>
          <div className="luxury-surface rounded-xl p-5 lg:col-span-7 space-y-3">
            <h2 className="text-base font-bold text-[#F5F5F5]">سجل القرارات التنفيذية</h2>
            {data.decisions.map((d) => (
              <div key={d.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                <div className="font-en font-bold text-[#F4D675]">{d.decision_type} · {d.id} · Risk:{d.risk_clearance} · Audit:{d.audit_clearance}</div>
                <div className="mt-1 font-semibold text-[#F5F5F5]">{d.title}</div>
                <div className="mt-0.5 text-[#9298A5]">{d.rationale}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* F. CRISIS & RECOVERY */}
      {tab === 'crisis' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleDeclareCrisis} className="luxury-surface space-y-3 rounded-xl p-5 text-xs lg:col-span-4">
            <h2 className="flex items-center gap-2 text-sm font-bold text-[#E34D59]">
              <AlertTriangle className="h-4 w-4" />
              <span>إعلان واحتواء أزمة (CEO-ENGINE-005)</span>
            </h2>
            <select value={crisisForm.severity} onChange={(e) => setCrisisForm({ ...crisisForm, severity: e.target.value })} className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]">
              <option value="CRITICAL">CRITICAL (يفعل التجميد الكامل)</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
            </select>
            <input type="text" required placeholder="عنوان الحادثة أو الأزمة" value={crisisForm.title} onChange={(e) => setCrisisForm({ ...crisisForm, title: e.target.value })} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
            <input type="text" placeholder="الوحدات المتأثرة (مفصولة بفاصلة)" value={crisisForm.affectedUnits} onChange={(e) => setCrisisForm({ ...crisisForm, affectedUnits: e.target.value })} className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" dir="ltr" />
            <button type="submit" className="w-full rounded-lg bg-[#E34D59] px-4 py-2.5 font-bold text-white">تجميد العمليات المتأثرة</button>
          </form>
          <div className="luxury-surface space-y-3 rounded-xl p-5 text-xs lg:col-span-8">
            <h2 className="text-sm font-bold text-[#F5F5F5]">سجل الأزمات وطلب الاعتماد المستقل للاستعادة</h2>
            {v4.crises.length === 0 ? <p className="text-[#9298A5]">لا توجد أزمات مسجلة حالياً.</p> : v4.crises.map((c) => (
              <div key={c.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-en font-bold text-[#E34D59]">{c.id} · {c.severity} · {c.status}</span>
                  {c.status === 'ACTIVE' && (
                    <button type="button" onClick={() => handleApproveRecovery(c.id)} className="rounded border border-[#20B486]/40 px-2.5 py-1 text-[11px] text-[#20B486]">
                      اعتماد الاستعادة (AUDITOR)
                    </button>
                  )}
                </div>
                <div className="mt-1 font-semibold text-[#F5F5F5]">{c.title}</div>
                <div className="mt-1 text-[#9298A5]">المتأثرة: {c.affected_units_json} · اعتماد الاستعادة: {c.independent_approval_by || 'PENDING_AUDITOR'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* G. PERFORMANCE, RESOURCES & KNOWLEDGE */}
      {tab === 'performance' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="luxury-surface rounded-xl p-5 text-xs space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#F5F5F5]">تقييم القيادة الذاتية (CEO-ENGINE-004)</h2>
                <button type="button" onClick={handleEvaluateLeadership} className="rounded bg-[#D4AF37] px-3 py-1.5 font-bold text-[#08090D]">تشغيل التقييم</button>
              </div>
              {v4.leadershipEvaluations.length === 0 ? (
                <p className="text-[#9298A5]">اضغط "تشغيل التقييم" لقياس القرارات والانحيازات.</p>
              ) : (
                v4.leadershipEvaluations.slice(0, 3).map((ev) => (
                  <div key={ev.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 space-y-1">
                    <div className="font-en font-bold text-[#F4D675]">{ev.id} · Gov: {ev.governance_compliance_pct}% · Errors: {ev.exec_errors_count}</div>
                    <div className="text-[#F5F5F5]">Self-Approval Allowed: {ev.self_approval_allowed ? 'YES' : 'NO (محظور دستورياً)'}</div>
                    <div className="text-[#9298A5]">{ev.detected_biases_json}</div>
                  </div>
                ))
              )}
            </div>

            <div className="luxury-surface rounded-xl p-5 text-xs space-y-3">
              <h2 className="text-sm font-bold text-[#F5F5F5]">مراقبة الموارد والتكاليف (CEO-ENGINE-008) — الإجمالي: <span className="font-mono-num text-[#F4D675]">{v4.totalUnitsConsumed}</span></h2>
              {v4.resourceUsage.length === 0 ? (
                <p className="text-[#9298A5]">لا توجد استدعاءات نماذج أو موارد مسجلة بعد.</p>
              ) : (
                <div className="max-h-56 overflow-y-auto space-y-2">
                  {v4.resourceUsage.slice(0, 10).map((r) => (
                    <div key={r.id} className="flex items-center justify-between rounded border border-[#292E38] bg-[#08090D] p-2.5">
                      <span className="font-en">{r.agent_id} · {r.operation} ({r.latency_ms}ms)</span>
                      <span className={`font-en font-bold ${r.status === 'BUDGET_EXCEEDED' ? 'text-[#E34D59]' : 'text-[#20B486]'}`}>
                        {r.units_consumed}u · {r.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <form onSubmit={handleAddKnowledge} className="luxury-surface space-y-3 rounded-xl p-5 text-xs lg:col-span-5">
              <h2 className="text-sm font-bold text-[#F5F5F5]">سجل المعرفة الاستراتيجية (CEO-ENGINE-009)</h2>
              <input type="text" required placeholder="عنوان البحث أو الفرضية" value={knowledgeForm.title} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, title: e.target.value })} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
              <select value={knowledgeForm.factOrAssumption} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, factOrAssumption: e.target.value })} className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]">
                <option value="FACT">FACT (حقيقة مثبتة باختبار)</option>
                <option value="ASSUMPTION">ASSUMPTION (افتراض بحثي)</option>
              </select>
              <textarea rows={2} required placeholder="النتيجة والربط بالمخاطر..." value={knowledgeForm.notes} onChange={(e) => setKnowledgeForm({ ...knowledgeForm, notes: e.target.value })} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-2.5 text-[#F5F5F5]" />
              <button type="submit" className="w-full rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]">ربط في سجل المعرفة</button>
            </form>
            <div className="luxury-surface space-y-2 rounded-xl p-5 text-xs lg:col-span-7">
              <h2 className="text-sm font-bold text-[#F5F5F5]">المعرفة الاستراتيجية المرتبطة</h2>
              {v4.knowledgeLinks.length === 0 ? <p className="text-[#9298A5]">لا توجد روابط معرفة مسجلة بعد.</p> : v4.knowledgeLinks.map((k) => (
                <div key={k.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                  <div className="font-en font-bold text-[#F4D675]">{k.id} · {k.fact_or_assumption} · {k.review_status}</div>
                  <div className="mt-1 font-semibold text-[#F5F5F5]">{k.title}</div>
                  <div className="text-[#9298A5]">{k.notes}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* H. AUDIT MONITOR, ANTI-FALSE-CLAIM 10 QUESTIONS & 15 CEO TESTS */}
      {tab === 'audit' && (
        <div className="space-y-6">
          <div className="luxury-surface rounded-xl p-5 text-xs">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold text-[#F5F5F5]">اختبارات الرئيس التنفيذي الإضافية (CEO-TEST-001 .. CEO-TEST-015)</h2>
              <button type="button" onClick={handleRunCeoTests} className="rounded bg-[#D4AF37] px-3 py-1.5 font-bold text-[#08090D]">تشغيل الاختبارات الـ 15</button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {v4.ceoTests.map((t) => (
                <div key={t.test_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-en font-bold text-[#F4D675]">{t.test_id}</span>
                    <span className={`font-en inline-flex items-center gap-1 font-bold ${t.pass_or_fail === 'PASS' ? 'text-[#20B486]' : t.pass_or_fail === 'FAIL' ? 'text-[#E34D59]' : 'text-[#9298A5]'}`}>
                      {t.pass_or_fail === 'PASS' && <CheckCircle2 className="h-3 w-3" />}
                      {t.pass_or_fail}
                    </span>
                  </div>
                  <div className="font-bold text-[#F5F5F5]">{t.title}</div>
                  <div className="text-[#9298A5]">الفعلي: {t.actual_result}</div>
                  <div className="text-[11px] text-[#9298A5]">الدليل: {t.evidence}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 text-xs">
            <form onSubmit={handleVerifyClaim} className="luxury-surface space-y-2.5 rounded-xl p-5 lg:col-span-6">
              <h2 className="text-sm font-bold text-[#D4AF37]">بروتوكول منع الادعاء الكاذب (الأسئلة العشرة)</h2>
              <input type="text" required placeholder="عنوان الإنجاز المدعى" value={claimForm.claimTitle} onChange={(e) => setClaimForm({ ...claimForm, claimTitle: e.target.value })} className="w-full rounded border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]" />
              <div className="grid grid-cols-2 gap-2">
                <input type="text" required placeholder="1. ماذا تم إنشاؤه؟" value={claimForm.q1WhatCreated} onChange={(e) => setClaimForm({ ...claimForm, q1WhatCreated: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="2. أين تم إنشاؤه؟" value={claimForm.q2WhereCreated} onChange={(e) => setClaimForm({ ...claimForm, q2WhereCreated: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="3. ما الوظيفة التي تعمل؟" value={claimForm.q3WorkingFunction} onChange={(e) => setClaimForm({ ...claimForm, q3WorkingFunction: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="4. ما الأداة المستخدمة؟" value={claimForm.q4ToolUsed} onChange={(e) => setClaimForm({ ...claimForm, q4ToolUsed: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="5. متصل فعلياً؟ (YES/NO)" value={claimForm.q5ActuallyConnected} onChange={(e) => setClaimForm({ ...claimForm, q5ActuallyConnected: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="6. تم تشغيل الاختبار؟ (YES/NO)" value={claimForm.q6TestExecuted} onChange={(e) => setClaimForm({ ...claimForm, q6TestExecuted: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="7. نتيجة الاختبار" value={claimForm.q7TestResult} onChange={(e) => setClaimForm({ ...claimForm, q7TestResult: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" required placeholder="8. دليل التنفيذ" value={claimForm.q8ExecutionEvidence} onChange={(e) => setClaimForm({ ...claimForm, q8ExecutionEvidence: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" placeholder="9. مراجعة مستقلة؟ (YES/NO)" value={claimForm.q9IndependentReview} onChange={(e) => setClaimForm({ ...claimForm, q9IndependentReview: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
                <input type="text" placeholder="10. ما الذي لا يزال ناقصاً؟" value={claimForm.q10RemainingGaps} onChange={(e) => setClaimForm({ ...claimForm, q10RemainingGaps: e.target.value })} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
              </div>
              <button type="submit" className="w-full rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]">فحص الإنجاز ومنع الادعاء الكاذب</button>
            </form>
            <div className="luxury-surface space-y-2 rounded-xl p-5 lg:col-span-6">
              <h2 className="text-sm font-bold text-[#F5F5F5]">سجل التحقق من الإنجازات</h2>
              {v4.claimVerifications.length === 0 ? <p className="text-[#9298A5]">لا توجد فحوصات تحقق مسجلة بعد.</p> : v4.claimVerifications.map((c) => (
                <div key={c.id} className="rounded border border-[#292E38] bg-[#08090D] p-3">
                  <div className="flex justify-between font-en font-bold">
                    <span className="text-[#F4D675]">{c.id}</span>
                    <span className={c.verdict === 'VERIFIED_WITH_EVIDENCE' ? 'text-[#20B486]' : 'text-[#E34D59]'}>{c.verdict}</span>
                  </div>
                  <div className="mt-1 text-[#F5F5F5]">{c.claim_title}</div>
                  <div className="text-[#9298A5]">النواقص: {c.q10_remaining_gaps}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* V3 9 STAGES & 18 UNITS */}
      {tab === 'stages' && v3 && (
        <div className="space-y-6">
          <div className="luxury-surface rounded-xl p-5">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">المراحل التشغيلية التسع (STAGE 1 .. STAGE 9)</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {v3.stages.map((st) => (
                <div key={st.stage_no} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-en font-bold text-[#F4D675]">{st.stage_code} · {st.title}</span>
                    <span className={`font-en font-bold ${st.status === 'IN_PROGRESS' ? 'text-[#20B486]' : 'text-[#9298A5]'}`}>{st.status}</span>
                  </div>
                  <div className="mt-2 text-[#9298A5]">{st.acceptance_criteria}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="luxury-surface rounded-xl p-5">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">الوحدات المؤسسية الـ 18 (V3.0)</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {v3.units.map((u) => (
                <div key={u.unit_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 text-xs">
                  <div className="flex justify-between font-en font-bold text-[#F4D675]">
                    <span>{u.unit_id} · {u.name}</span>
                    <span className="text-[#20B486]">{u.status}</span>
                  </div>
                  <div className="mt-1 text-[#F5F5F5]">{u.objective}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
