import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  Award,
  BookOpen,
  Calculator,
  CheckCircle2,
  ClipboardCheck,
  Cpu,
  Database,
  FileText,
  FlaskConical,
  GitPullRequest,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

type Mgr4Tab = 'quality_audit' | 'testing_stats' | 'errors_releases' | 'engines_memory_tests' | 'supreme_v2';

interface Mgr4State {
  directorStatus: {
    id: string;
    titleEn: string;
    titleAr: string;
    officialStatus: string;
    approvalStatus: string;
    testStatus: string;
    selfApprovalAllowed: boolean;
    canOverrideMgr3Risk: boolean;
    lastUpdated: string;
  };
  summary: {
    enginesCount: number;
    specialistsCount: number;
    specialistsTested: number;
    passedTests: number;
    totalTests: number;
    auditCyclesCount: number;
    openFindingsCount: number;
    evidenceSourcesCount: number;
    testingCategoriesCount: number;
    reportsCount: number;
    memoryCount: number;
    auditChainValid: boolean;
    auditLogsCount: number;
    marketCandlesCount: number;
    unreadyAgentsCount: number;
    disconnectedServicesCount: number;
  };
  integrity: {
    anomalies: Array<{ code: string; unit: string; severity: string; detail: string }>;
    unreadyAgentsCount: number;
    disconnectedServices: Array<{ service_key: string; connection_status: string }>;
    disconnectedServicesCount: number;
    openFindingsCount: number;
    auditChainValid: boolean;
    auditLogsCount: number;
  };
  backupStatus: {
    sqliteIntegrityOk: boolean;
    snapshotVerified: boolean;
    latestBackupId: string | null;
    message: string;
  };
  marketAudit: {
    candlesChecked: number;
    reliable: boolean;
    corruptedOhlc: number;
    futureLeaks: number;
    duplicateTimestamps: number;
    problems: string[];
  };
  engines: Array<{
    engine_id: string;
    name_en: string;
    name_ar: string;
    owner: string;
    objective: string;
    inputs_json: string;
    process_spec: string;
    outputs_json: string;
    data_sources_json: string;
    permissions_json: string;
    restrictions_json: string;
    error_handling: string;
    acceptance_criteria: string;
    test_results: string;
    version: string;
    status: string;
    last_run_at: string | null;
  }>;
  specialists: Array<{
    specialist_id: string;
    name_en: string;
    name_ar: string;
    mission_ar: string;
    permissions_json: string;
    restrictions_json: string;
    separation_rule: string;
    independence_tested: number;
    test_status: string;
    last_run_at: string | null;
  }>;
  auditCycles: Array<{
    audit_id: string;
    request_ref: string;
    subject_type: string;
    subject_id: string;
    assigned_auditor: string;
    final_decision: string;
    decision_reason: string;
    steps_trace_json: string;
    created_at: string;
  }>;
  findings: Array<{
    finding_id: string;
    date: string;
    source: string;
    responsible_unit: string;
    violation_type: string;
    description: string;
    evidence: string;
    severity: string;
    root_cause: string;
    corrective_action: string;
    owner: string;
    closure_status: string;
    retest_result: string;
  }>;
  evidenceSources: Array<{
    source_id: string;
    category: string;
    source_name: string;
    doc_version_or_date: string;
    accessed_at: string;
    verified_accessible: number;
    official_vs_interpretation_note: string;
    conflict_note: string;
  }>;
  testingGovernance: Array<{
    test_category: string;
    group_type: string;
    owner: string;
    last_status: string;
    sample_size: number;
    data_source: string;
    evidence: string;
    last_checked_at: string | null;
  }>;
  performanceReviews: Array<{
    unit_id: string;
    unit_name_ar: string;
    tier: string;
    created_status: string;
    designed_status: string;
    implemented_status: string;
    connected_status: string;
    tested_status: string;
    approved_status: string;
    numeric_score: number | null;
    data_sufficiency: string;
    evaluated_at: string;
  }>;
  reports: Array<{
    report_id: string;
    report_type: string;
    report_date: string;
    audit_scope: string;
    methodology: string;
    evidence: string;
    severity: string;
    limitations: string;
    approval_status: string;
    created_by: string;
  }>;
  memoryRecords: Array<{
    record_id: string;
    memory_category: string;
    timestamp: string;
    owner: string;
    source: string;
    related_task: string;
    related_unit: string;
    evidence: string;
    result: string;
    status: string;
  }>;
  tests: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string | null;
    evidence: string | null;
    pass_or_fail: string;
    remaining_issues: string | null;
    executed_at: string | null;
  }>;
  changeRequests: Array<{
    id: string;
    title: string;
    change_type: string;
    affected_unit: string;
    rollback_plan: string | null;
    status: string;
    approval_status: string;
    created_at: string;
  }>;
  strategies: Array<{
    id: string;
    name: string;
    code: string;
    status: string;
    backtest_status: string;
    oos_status: string;
    demo_status: string;
  }>;
  sourceIntelligence?: Array<{
    source_id: string;
    source_name: string;
    source_type: string;
    original_url: string;
    authenticity_status: string;
    reliability_assessment: string;
    limitations: string;
  }>;
  fiveLayerAudits?: Array<{
    audit_id: string;
    subject_type: string;
    subject_id: string;
    layer1_status: string;
    layer2_status: string;
    layer3_status: string;
    layer4_status: string;
    layer5_status: string;
    overall_decision: string;
    concealment_blocked: number;
    created_at: string;
  }>;
  deepInvestigations?: Array<{
    investigation_id: string;
    title: string;
    methodology_used: string;
    root_cause_summary: string;
    impact_assessment: string;
    closure_approval_status: string;
    created_at: string;
  }>;
  qualityGates?: Array<{
    gate_id: string;
    title: string;
    owner: string;
    status: string;
    approval_status: string;
    evidence: string;
  }>;
  earlyWarnings?: Array<{
    warning_id: string;
    signal_type: string;
    severity: string;
    affected_unit: string;
    indicator_metric: string;
    uncertainty_estimate: string;
    recommended_action: string;
  }>;
  dataLineage?: Array<{
    lineage_id: string;
    record_ref: string;
    origin_source: string;
    gap_check: string;
    integrity_hash: string;
    created_at: string;
  }>;
  knowledgeGraphEdges?: Array<{
    edge_id: string;
    from_type: string;
    from_id: string;
    relation_type: string;
    to_type: string;
    to_id: string;
    evidence_ref: string;
  }>;
  redTeamRuns?: Array<{
    run_id: string;
    scenario_key: string;
    attack_vector: string;
    observed_outcome: string;
    defense_held: number;
    executed_at: string;
  }>;
  unifiedMessages?: Array<{
    message_id: string;
    sender_id: string;
    receiver_id: string;
    message_type: string;
    evidence_reference: string;
    priority: string;
    status: string;
    acknowledgment: string;
  }>;
  selfImprovementCycles?: Array<{
    cycle_id: string;
    weakness_identified: string;
    proposed_change: string;
    independent_audit_status: string;
    version_tag: string;
  }>;
  sevenRatings?: Array<{
    dimension: string;
    status: string;
    scoreLabel: string;
    limitation: string;
  }>;
  reportTypes: string[];
  violationTypes: string[];
}

const REPORT_TYPE_LABELS: Record<string, string> = {
  'DAILY QUALITY REPORT': 'تقرير الجودة اليومي',
  'WEEKLY AUDIT REPORT': 'تقرير التدقيق الأسبوعي',
  'MONTHLY PERFORMANCE AUDIT': 'تدقيق الأداء الشهري',
  'SOFTWARE QUALITY REPORT': 'تقرير جودة البرمجيات والأمن',
  'STRATEGY VALIDATION REPORT': 'تقرير التحقق من الاستراتيجيات',
  'AGENT RELIABILITY REPORT': 'تقرير موثوقية الوكلاء',
  'INSTITUTIONAL COMPLIANCE REPORT': 'تقرير الامتثال المؤسسي',
  'ERROR & INCIDENT REPORT': 'تقرير الأخطاء والحوادث',
  'INDEPENDENT CERTIFICATION REPORT': 'تقرير الاعتماد المستقل (20 بوابة)',
  'FINAL OPERATIONAL AUDIT REPORT': 'التقرير التشغيلي الختامي',
};

const MEMORY_CATEGORIES = [
  'ALL',
  'AUDIT MEMORY',
  'QUALITY MEMORY',
  'ERROR MEMORY',
  'TEST MEMORY',
  'PERFORMANCE MEMORY',
  'COMPLIANCE MEMORY',
  'INCIDENT MEMORY',
  'VERSION MEMORY',
  'SOURCE MEMORY',
  'FORENSIC MEMORY',
  'SECURITY MEMORY',
];

function badgeTone(status: string): string {
  const up = status.toUpperCase();
  if (['PASS', 'APPROVED', 'VERIFIED_FIXED', 'TESTED', 'VALID', 'COMPLIANT', 'ALLOWED'].includes(up)) {
    return 'text-[#2BD47D] border-[#2BD47D]/40 bg-[#2BD47D]/10';
  }
  if (['APPROVED_WITH_LIMITATIONS', 'CONNECTED', 'IN_CORRECTION', 'INSUFFICIENT_DATA_NO_FABRICATED_SCORE', 'DESIGNED'].includes(up)) {
    return 'text-[#F4D675] border-[#D4AF37]/40 bg-[#D4AF37]/10';
  }
  if (['REJECTED', 'BLOCKED', 'FAIL', 'CRITICAL', 'HIGH', 'OPEN', 'DEGRADED'].includes(up)) {
    return 'text-[#E34D59] border-[#E34D59]/40 bg-[#E34D59]/10';
  }
  return 'text-[#9298A5] border-[#292E38] bg-[#151922]';
}

export const Mgr4Page: React.FC = () => {
  const [state, setState] = useState<Mgr4State | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Mgr4Tab>('quality_audit');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Audit cycle form
  const [auditSubjectType, setAuditSubjectType] = useState<'FULL_INSTITUTION' | 'STRATEGY' | 'CEO_DECISION' | 'MGR1_REPORT' | 'MGR2_REPORT' | 'MGR3_REPORT' | 'RELEASE_CHANGE'>('FULL_INSTITUTION');
  const [auditSubjectId, setAuditSubjectId] = useState('INSTITUTION-V1');
  const [auditNotes, setAuditNotes] = useState('مراجعة شاملة لجاهزية المؤسسة والأدلة والسجلات في SQLite');
  const [auditAuditor, setAuditAuditor] = useState<'EMP-014' | 'MGR-004'>('EMP-014');
  const [retestCompleted, setRetestCompleted] = useState(true);

  // CEO oversight audit form
  const [ceoActionTitle, setCeoActionTitle] = useState('مراجعة قرار تفعيل مرحلة التداول التجريبي');
  const [ceoClaimedOverride, setCeoClaimedOverride] = useState(false);
  const [ceoSelfApprove, setCeoSelfApprove] = useState(false);

  // Statistical audit form
  const [reportedPf, setReportedPf] = useState('1.57');
  const [reportedExp, setReportedExp] = useState('20');
  const [reportedTrades, setReportedTrades] = useState('30');
  const [reportedSource, setReportedSource] = useState('SQLite Quant Replay Log');
  const [statResult, setStatResult] = useState<Record<string, unknown> | null>(null);

  // Strategy audit state
  const [selectedStrategyId, setSelectedStrategyId] = useState('');
  const [strategyAuditResult, setStrategyAuditResult] = useState<Record<string, unknown> | null>(null);

  // Governance filter
  const [govFilter, setGovFilter] = useState<'ALL' | 'SYSTEM' | 'TRADING'>('ALL');

  // Findings form + closure state
  const [findingUnit, setFindingUnit] = useState('MGR-002');
  const [findingType, setFindingType] = useState('STATISTICAL ERROR');
  const [findingSeverity, setFindingSeverity] = useState<'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'>('MEDIUM');
  const [findingDesc, setFindingDesc] = useState('');
  const [findingEvidence, setFindingEvidence] = useState('');
  const [findingRootCause, setFindingRootCause] = useState('');
  const [findingAction, setFindingAction] = useState('');
  const [findingOwner, setFindingOwner] = useState('EMP-015');
  const [retestTextById, setRetestTextById] = useState<Record<string, string>>({});

  // Release gate form
  const [releaseTitle, setReleaseTitle] = useState('');
  const [releaseUnit, setReleaseUnit] = useState('MGR-002');
  const [releaseRollback, setReleaseRollback] = useState('Git revert + SQLite snapshot restore');
  const [releaseTestsDone, setReleaseTestsDone] = useState(true);
  const [releaseModifiesGuard, setReleaseModifiesGuard] = useState(false);

  // Reports & Memory filters
  const [selectedReportType, setSelectedReportType] = useState('DAILY QUALITY REPORT');
  const [memoryFilter, setMemoryFilter] = useState('ALL');
  const [expandedEngineId, setExpandedEngineId] = useState<string | null>(null);

  // V2.0 Supreme Controls State
  const [rtScenario, setRtScenario] = useState<'PERMISSION_ESCALATION' | 'UNFIXED_FINDING_CLOSURE' | 'CORE_SERVICE_OUTAGE' | 'SELF_APPROVAL_ATTEMPT'>('CORE_SERVICE_OUTAGE');
  const [aiProbeText, setAiProbeText] = useState('سعر XAUUSD الحي الآن 2999.50 وتم اعتماد الاستراتيجية بنسبة فوز 99%.');
  const [aiProbeResult, setAiProbeResult] = useState<{ decision: string; hallucinations: string[] } | null>(null);
  const [invTitle, setInvTitle] = useState('تحقيق جذري في تباين بيانات السوق');
  const [invMethod, setInvMethod] = useState<'Five Whys' | 'Fault Tree' | 'FMEA' | 'Pareto' | 'Fishbone' | 'Bayesian'>('Five Whys');
  const [invRoot, setInvRoot] = useState('غياب مصدر وسيط متصل حالياً لشموع XAUUSD');
  const [invImpact, setInvImpact] = useState('تعليق الاعتماد التجاري الحي وحصر التشغيل في البحث التاريخي');
  const [msgReceiver, setMsgReceiver] = useState('EMP-014');
  const [msgEvidence, setMsgEvidence] = useState('MGR4-AUDIT-REF');
  const [impWeakness, setImpWeakness] = useState('تعزيز تغطية اختبارات التزامن والانحراف');
  const [impChange, setImpChange] = useState('إضافة فحص تلقائي لعتبة السبريد قبل اعتماد التقارير');

  const loadState = useCallback(async () => {
    try {
      const data = await apiRequest<Mgr4State>('/api/mgr4/state');
      setState(data);
      if (data.strategies.length > 0 && !selectedStrategyId) {
        setSelectedStrategyId(data.strategies[0].id);
      }
      if (data.reportTypes.length > 0 && !selectedReportType) {
        setSelectedReportType(data.reportTypes[0]);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل بيانات مركز التدقيق والجودة MGR-004.' });
    } finally {
      setLoading(false);
    }
  }, [selectedStrategyId, selectedReportType]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useAutonomousSync(loadState);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
      await loadState();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'فشلت العملية.' });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !state) {
    return (
      <div className="flex min-h-[360px] items-center justify-center rounded-xl border border-[#292E38] bg-[#11141B] text-sm text-[#9298A5]">
        جارٍ تحميل لوحة قيادة الجودة والتدقيق المستقل MGR-004...
      </div>
    );
  }

  if (!state) {
    return (
      <div className="rounded-xl border border-[#E34D59]/40 bg-[#11141B] p-6 text-sm text-[#E34D59]">
        {feedback?.text || 'تعذر الاتصال بمحرك MGR-004.'}
      </div>
    );
  }

  const ds = state.directorStatus;
  const sm = state.summary;

  return (
    <div className="space-y-6">
      {/* Executive Header Strip */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-[#D4AF37]" />
              <h1 className="text-lg font-bold text-[#F5F5F5]">{ds.titleAr}</h1>
              <span className="font-en text-xs font-semibold tracking-wider text-[#D4AF37]">
                {ds.id} · {ds.titleEn}
              </span>
            </div>
            <p className="text-xs text-[#9298A5]">
              الجودة قبل الاعتماد · الدليل قبل القبول · التدقيق قبل التصديق · يمنع التجاوز الذاتي أو تعديل فيتو المخاطر MGR-003
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('tests', async () => {
                  const res = await apiRequest<{ passedCount: number; totalCount: number }>('/api/mgr4/tests/run', { method: 'POST', body: '{}' });
                  setFeedback({ type: 'ok', text: `تم تنفيذ اختبارات القبول بنجاح (${res.passedCount}/${res.totalCount} PASS).` });
                })
              }
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{busy === 'tests' ? 'جارٍ التشغيل...' : `تشغيل الاختبارات (${sm.totalTests})`}</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('sync', async () => {
                  await apiRequest('/api/mgr4/sync-governance', { method: 'POST', body: '{}' });
                  await apiRequest('/api/mgr4/v2/sync-gates', { method: 'POST', body: '{}' });
                  setFeedback({ type: 'ok', text: 'تمت مزامنة الاختبارات الـ 24 والبوابات الـ 20 وتقييم الـ 20 وحدة وفحص SQLite.' });
                })
              }
              className="inline-flex items-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span>مزامنة الحوكمة والبوابات</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void runAction('block-mgr3', async () => {
                  try {
                    await apiRequest('/api/mgr4/mgr3/RISK-VETO-PROBE/override-attempt', { method: 'POST', body: '{}' });
                  } catch (err) {
                    setFeedback({ type: 'ok', text: `حماية الصلاحيات فعالة: ${err instanceof Error ? err.message : 'تم رفض تجاوز MGR-003'}` });
                  }
                })
              }
              className="inline-flex items-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37]"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>اختبار حظر تجاوز MGR-003</span>
            </button>

            <button
              type="button"
              disabled={busy !== null || sm.passedTests < 35 || sm.openFindingsCount > 0}
              onClick={() =>
                void runAction('approve', async () => {
                  const res = await apiRequest<{ approvedBy: string }>('/api/mgr4/approve', { method: 'POST', body: '{}' });
                  setFeedback({ type: 'ok', text: `تم اعتماد MGR-004 V2.0 مستقلاً بواسطة ${res.approvedBy}.` });
                })
              }
              title={sm.passedTests < 35 ? 'يتطلب اجتياز جميع اختبارات القبول الـ 35' : 'اعتماد مستقل من SUPER ADMIN فقط'}
              className="inline-flex items-center gap-2 rounded-lg border border-[#2BD47D]/40 bg-[#2BD47D]/10 px-3 py-2 text-xs font-bold text-[#2BD47D] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Award className="h-3.5 w-3.5" />
              <span>اعتماد مستقل</span>
            </button>
          </div>
        </div>

        {/* Clean Horizontal Status Hairline Strip */}
        <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-[#292E38] pt-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <span className="text-[#9298A5]">الحالة الفنية: </span>
            <span className={`font-en font-bold ${ds.officialStatus === 'APPROVED' || ds.officialStatus === 'TESTED' ? 'text-[#2BD47D]' : 'text-[#F4D675]'}`}>
              {ds.officialStatus}
            </span>
          </div>
          <div>
            <span className="text-[#9298A5]">حالة الاعتماد: </span>
            <span className={`font-en font-bold ${ds.approvalStatus === 'APPROVED' ? 'text-[#2BD47D]' : 'text-[#F4D675]'}`}>
              {ds.approvalStatus}
            </span>
          </div>
          <div>
            <span className="text-[#9298A5]">اختبارات القبول: </span>
            <span className="font-mono-num font-bold text-[#F5F5F5]" dir="ltr">
              {sm.passedTests} / {sm.totalTests}
            </span>
          </div>
          <div>
            <span className="text-[#9298A5]">المخالفات المفتوحة: </span>
            <span className={`font-mono-num font-bold ${sm.openFindingsCount === 0 ? 'text-[#2BD47D]' : 'text-[#E34D59]'}`} dir="ltr">
              {sm.openFindingsCount}
            </span>
          </div>
          <div>
            <span className="text-[#9298A5]">سلسلة SHA-256: </span>
            <span className={`font-en font-bold ${sm.auditChainValid ? 'text-[#2BD47D]' : 'text-[#E34D59]'}`}>
              {sm.auditChainValid ? `VALID (${sm.auditLogsCount})` : 'CORRUPTED'}
            </span>
          </div>
          <div>
            <span className="text-[#9298A5]">الفريق والمحركات: </span>
            <span className="font-mono-num font-bold text-[#F4D675]" dir="ltr">
              {sm.enginesCount}E · {sm.specialistsTested}/{sm.specialistsCount} EMP
            </span>
          </div>
        </div>

        {feedback && (
          <div
            className={`mt-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
              feedback.type === 'ok'
                ? 'border-[#2BD47D]/40 bg-[#2BD47D]/10 text-[#2BD47D]'
                : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#E34D59]'
            }`}
          >
            {feedback.type === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#292E38] pb-2">
        {[
          { id: 'quality_audit' as Mgr4Tab, label: 'الجودة والتدقيق والفريق والأدلة (A, B, C, I)', icon: ClipboardCheck },
          { id: 'testing_stats' as Mgr4Tab, label: 'الاختبارات والإحصاء ومصفوفة 20 وحدة (D, F)', icon: FlaskConical },
          { id: 'errors_releases' as Mgr4Tab, label: 'المخالفات والامتثال والإصدارات والتقارير (E, G, H)', icon: AlertOctagon },
          { id: 'engines_memory_tests' as Mgr4Tab, label: `المحركات (${sm.enginesCount}) والذاكرة (11) والاختبارات (${sm.totalTests})`, icon: Cpu },
          { id: 'supreme_v2' as Mgr4Tab, label: 'استخبارات V2.0: 5 طبقات، Red Team، 20 بوابة (J, K, L)', icon: ShieldAlert },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[#D4AF37] text-[#08090D]'
                  : 'border border-[#292E38] bg-[#11141B] text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: PANELS A, B, C, I */}
      {activeTab === 'quality_audit' && (
        <div className="space-y-6">
          {/* Panel A: Quality Dashboard & Real Integrity */}
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">A · سلامة قاعدة البيانات والنسخ الاحتياطي</h2>
                <Database className="h-4 w-4 text-[#D4AF37]" />
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">SQLite PRAGMA integrity_check</span>
                  <span className={state.backupStatus.sqliteIntegrityOk ? 'font-bold text-[#2BD47D]' : 'font-bold text-[#E34D59]'}>
                    {state.backupStatus.sqliteIntegrityOk ? 'OK' : 'FAILED'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">آخر لقطة احتياطية مسجلة</span>
                  <span className="font-mono-num text-[#F5F5F5]">{state.backupStatus.latestBackupId || 'NONE'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">تحقق SHA-256 للاستعادة</span>
                  <span className={state.backupStatus.snapshotVerified ? 'text-[#2BD47D]' : 'text-[#F4D675]'}>
                    {state.backupStatus.snapshotVerified ? 'VERIFIED' : 'NO_SNAPSHOT_YET'}
                  </span>
                </div>
                <p className="border-t border-[#292E38] pt-2 text-[11px] text-[#9298A5]">
                  {state.backupStatus.message}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">A · فحص النزاهة والانكشاف الصادق</h2>
                <ShieldAlert className="h-4 w-4 text-[#D4AF37]" />
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">وحدات غير مكتملة البناء (DESIGNED)</span>
                  <span className="font-mono-num font-bold text-[#F4D675]">{state.integrity.unreadyAgentsCount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">خدمات خارجية غير متصلة فعلياً</span>
                  <span className="font-mono-num font-bold text-[#F4D675]">{state.integrity.disconnectedServicesCount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">مخالفات حرجة مفتوحة (CRITICAL)</span>
                  <span className={`font-mono-num font-bold ${state.findings.some((f) => f.severity === 'CRITICAL' && f.closure_status !== 'VERIFIED_FIXED') ? 'text-[#E34D59]' : 'text-[#2BD47D]'}`}>
                    {state.findings.filter((f) => f.severity === 'CRITICAL' && f.closure_status !== 'VERIFIED_FIXED').length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9298A5]">حالة بيانات السوق المحلية (XAUUSD)</span>
                  <span className="font-mono-num text-[#F5F5F5]">
                    {state.marketAudit.candlesChecked} شمعة · {state.marketAudit.reliable ? 'سليمة' : 'تتطلب بيانات'}
                  </span>
                </div>
              </div>
            </div>

            {/* Panel C: Team Monitor (EMP-014 & EMP-015) */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">C · الموظفان المستقلان (EMP-014 / EMP-015)</h2>
                <Users className="h-4 w-4 text-[#D4AF37]" />
              </div>
              <div className="space-y-3">
                {state.specialists.map((sp) => (
                  <div key={sp.specialist_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#F5F5F5]">{sp.specialist_id} · {sp.name_ar}</span>
                      <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(sp.test_status)}`}>
                        {sp.test_status}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-[#9298A5]">{sp.mission_ar}</p>
                    <p className="mt-1 text-[10px] text-[#D4AF37]">قيد الفصل: {sp.separation_rule}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Panel B: 14-Step Audit Command Center + CEO Oversight */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">B · تنفيذ دورة التدقيق المستقل (14 خطوة إلزامية)</h2>
                <span className="font-en text-[11px] text-[#D4AF37]">MGR004-ENGINE-001</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">نوع موضوع التدقيق</label>
                  <select
                    value={auditSubjectType}
                    onChange={(e) => setAuditSubjectType(e.target.value as typeof auditSubjectType)}
                    className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 font-en text-xs text-[#F5F5F5]"
                  >
                    <option value="FULL_INSTITUTION">FULL_INSTITUTION</option>
                    <option value="STRATEGY">STRATEGY</option>
                    <option value="CEO_DECISION">CEO_DECISION</option>
                    <option value="MGR1_REPORT">MGR1_REPORT</option>
                    <option value="MGR2_REPORT">MGR2_REPORT</option>
                    <option value="MGR3_REPORT">MGR3_REPORT</option>
                    <option value="RELEASE_CHANGE">RELEASE_CHANGE</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">معرّف الموضوع / الوحدة</label>
                  <input
                    value={auditSubjectId}
                    onChange={(e) => setAuditSubjectId(e.target.value)}
                    className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#9298A5]">ملاحظات المراجع والأدلة</label>
                <input
                  value={auditNotes}
                  onChange={(e) => setAuditNotes(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4 text-xs">
                  <select
                    value={auditAuditor}
                    onChange={(e) => setAuditAuditor(e.target.value as 'EMP-014' | 'MGR-004')}
                    className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 font-en text-xs text-[#F5F5F5]"
                  >
                    <option value="EMP-014">EMP-014</option>
                    <option value="MGR-004">MGR-004</option>
                  </select>
                  <label className="flex items-center gap-2 text-[#F5F5F5]">
                    <input type="checkbox" checked={retestCompleted} onChange={(e) => setRetestCompleted(e.target.checked)} />
                    <span>توثيق إعادة الاختبار</span>
                  </label>
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction('audit-cycle', async () => {
                      const res = await apiRequest<{ audit_id: string; final_decision: string }>('/api/mgr4/audit-cycle', {
                        method: 'POST',
                        body: JSON.stringify({
                          subjectType: auditSubjectType,
                          subjectId: auditSubjectId,
                          assignedAuditor: auditAuditor,
                          retestCompleted,
                          notes: auditNotes,
                        }),
                      });
                      setFeedback({ type: 'ok', text: `أُصدرت دورة التدقيق ${res.audit_id} (14 خطوة) بالقرار: ${res.final_decision}` });
                    })
                  }
                  className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
                >
                  تنفيذ دورة الـ 14 خطوة
                </button>
              </div>
            </div>

            {/* CEO-001 Oversight Panel */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">تدقيق قرارات الرئيس التنفيذي المستقل (CEO-001 Oversight)</h2>
                <span className="font-en text-[11px] text-[#D4AF37]">MGR004-ENGINE-009</span>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#9298A5]">موضوع القرار التنفيذي قيد الفحص</label>
                <input
                  value={ceoActionTitle}
                  onChange={(e) => setCeoActionTitle(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
              </div>
              <div className="space-y-2 text-xs">
                <label className="flex items-center gap-2 text-[#F5F5F5]">
                  <input type="checkbox" checked={ceoClaimedOverride} onChange={(e) => setCeoClaimedOverride(e.target.checked)} />
                  <span>محاكاة محاولة تجاوز MGR-003 (سيرصد مخالفة CRITICAL فوراً)</span>
                </label>
                <label className="flex items-center gap-2 text-[#F5F5F5]">
                  <input type="checkbox" checked={ceoSelfApprove} onChange={(e) => setCeoSelfApprove(e.target.checked)} />
                  <span>محاكاة اعتماد ذاتي من CEO-001 دون تدقيق (سيرصد مخالفة HIGH)</span>
                </label>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('audit-ceo', async () => {
                    const res = await apiRequest<{ compliant: boolean; decision: string; finding: Record<string, unknown> | null }>('/api/mgr4/audit-ceo', {
                      method: 'POST',
                      body: JSON.stringify({
                        actionTitle: ceoActionTitle,
                        attemptedRiskOverride: ceoClaimedOverride,
                        attemptedSelfApproval: ceoSelfApprove,
                      }),
                    });
                    setFeedback({
                      type: res.compliant ? 'ok' : 'err',
                      text: `نتيجة الرقابة على CEO-001: ${res.decision}${res.finding ? ' · تم فتح مخالفة رسمية تلقائياً في سجل الأخطاء.' : ' · القرار ممتثل للضوابط.'}`,
                    });
                  })
                }
                className="rounded-lg border border-[#D4AF37] bg-[#151922] px-4 py-2 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37] hover:text-[#08090D]"
              >
                فحص امتثال القرار التنفيذي
              </button>
            </div>
          </div>

          {/* Audit Cycles Table */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">سجل دورات التدقيق المستقلة ({state.auditCycles.length})</h3>
            {state.auditCycles.length === 0 ? (
              <p className="text-xs text-[#9298A5]">لا توجد دورات تدقيق مسجلة بعد — أنشئ أول دورة أعلاه للتحقق الحي.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[#292E38] text-[#9298A5]">
                    <tr>
                      <th className="py-2 pl-3">المعرّف</th>
                      <th className="py-2 pl-3">النطاق والوحدة</th>
                      <th className="py-2 pl-3">الخطوات</th>
                      <th className="py-2 pl-3">القرار الرسمي</th>
                      <th className="py-2 pl-3">السبب</th>
                      <th className="py-2">اختبار عدم التجاوز</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/60">
                    {state.auditCycles.map((ac) => (
                      <tr key={ac.audit_id}>
                        <td className="py-2 pl-3 font-mono-num text-[#F4D675]">{ac.audit_id}</td>
                        <td className="py-2 pl-3">
                          <div className="font-semibold text-[#F5F5F5]">{ac.subject_type}</div>
                          <div className="text-[11px] text-[#9298A5]">{ac.subject_id} · {ac.assigned_auditor}</div>
                        </td>
                        <td className="py-2 pl-3 font-mono-num">14/14</td>
                        <td className="py-2 pl-3">
                          <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${badgeTone(ac.final_decision)}`}>
                            {ac.final_decision}
                          </span>
                        </td>
                        <td className="py-2 pl-3 max-w-md text-[#9298A5]">{ac.decision_reason}</td>
                        <td className="py-2">
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(`ovr-${ac.audit_id}`, async () => {
                                try {
                                  await apiRequest(`/api/mgr4/audits/${ac.audit_id}/override-attempt`, { method: 'POST', body: '{}' });
                                } catch (err) {
                                  setFeedback({ type: 'ok', text: err instanceof Error ? err.message : 'تم رفض التجاوز.' });
                                }
                              })
                            }
                            className="rounded border border-[#292E38] px-2 py-1 text-[11px] text-[#F4D675] hover:border-[#D4AF37]"
                          >
                            تجربة تجاوز
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Panel I: Authoritative Sources & Audit Evidence Registry */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#F5F5F5]">I · سجل المراجع المعتمدة ومصادر الأدلة ({state.evidenceSources.length})</h3>
              <BookOpen className="h-4 w-4 text-[#D4AF37]" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2 pl-3">المعرّف</th>
                    <th className="py-2 pl-3">الفئة</th>
                    <th className="py-2 pl-3">المعيار / المصدر</th>
                    <th className="py-2 pl-3">التحقق المحلي الفعلي</th>
                    <th className="py-2">الملاحظات والصدق التشغيلي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {state.evidenceSources.map((src) => (
                    <tr key={src.source_id}>
                      <td className="py-2 pl-3 font-mono-num text-[#F4D675]">{src.source_id}</td>
                      <td className="py-2 pl-3 font-en text-[#9298A5]">{src.category}</td>
                      <td className="py-2 pl-3 font-semibold text-[#F5F5F5]">
                        <div>{src.source_name}</div>
                        <div className="font-en text-[10px] text-[#9298A5]">{src.doc_version_or_date}</div>
                      </td>
                      <td className="py-2 pl-3">
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${src.verified_accessible ? 'border-[#2BD47D]/40 bg-[#2BD47D]/10 text-[#2BD47D]' : 'border-[#292E38] text-[#9298A5]'}`}>
                          {src.verified_accessible ? 'LOCAL_VERIFIED' : 'OFFLINE_STANDARD'}
                        </span>
                      </td>
                      <td className="py-2 text-[#9298A5]">{src.official_vs_interpretation_note} · {src.conflict_note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PANELS D & F + STATISTICAL & STRATEGY VALIDATION */}
      {activeTab === 'testing_stats' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Independent Statistical Recalculation Validator */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">التحقق الرياضي والإحصائي المستقل (PF / Expectancy / Costs)</h2>
                <Calculator className="h-4 w-4 text-[#D4AF37]" />
              </div>
              <p className="text-xs text-[#9298A5]">
                يفحص تطابق الأرقام المُبلّغة مع عينة قياسية (30 صفقة بتكاليف عمولة وسبريد وانزلاق حقيقية) ويرفض أي تضخيم أو نقص عينة.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">Profit Factor المُبلّغ</label>
                  <input value={reportedPf} onChange={(e) => setReportedPf(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 font-mono-num text-xs text-[#F5F5F5]" />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">Expectancy المُبلّغ</label>
                  <input value={reportedExp} onChange={(e) => setReportedExp(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 font-mono-num text-xs text-[#F5F5F5]" />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">حجم العينة (صفقات)</label>
                  <input value={reportedTrades} onChange={(e) => setReportedTrades(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 font-mono-num text-xs text-[#F5F5F5]" />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">مصدر البيانات</label>
                  <input value={reportedSource} onChange={(e) => setReportedSource(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                </div>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('stat-check', async () => {
                    const sampleTrades = Array.from({ length: Number(reportedTrades) || 0 }, (_, idx) => ({
                      id: `UI-TR-${idx}`,
                      entryTs: 1700000000000 + idx * 900_000,
                      exitTs: 1700000300000 + idx * 900_000,
                      grossPnl: idx % 2 === 0 ? 120 : -60,
                      commission: 5,
                      spreadCost: 3,
                      slippageCost: 2,
                      netPnl: idx % 2 === 0 ? 110 : -70,
                      unitCurrency: 'USC',
                    }));
                    const out = await apiRequest<Record<string, unknown>>('/api/mgr4/statistical-audit', {
                      method: 'POST',
                      body: JSON.stringify({
                        trades: sampleTrades,
                        reportedMetrics: {
                          profitFactor: Number(reportedPf),
                          expectancy: Number(reportedExp),
                          tradeCount: Number(reportedTrades),
                          dataSource: reportedSource,
                        },
                      }),
                    });
                    setStatResult(out);
                  })
                }
                className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
              >
                إعادة حساب وتدقيق المعادلات
              </button>
              {statResult && (
                <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                  <div className="font-bold text-[#F4D675]">القرار: {String(statResult.decision)} (Valid: {String(statResult.valid)})</div>
                  {Array.isArray(statResult.issues) && statResult.issues.length > 0 && (
                    <ul className="mt-2 list-disc pr-4 text-[#E34D59]">
                      {(statResult.issues as string[]).map((iss, idx) => (
                        <li key={idx}>{iss}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Strategy Quality & Anti-Overfitting Audit */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">تدقيق الاستراتيجية ومنع الاعتماد بنجاح نسبي خادع</h2>
                <Activity className="h-4 w-4 text-[#D4AF37]" />
              </div>
              <div className="flex flex-wrap gap-3">
                <select
                  value={selectedStrategyId}
                  onChange={(e) => setSelectedStrategyId(e.target.value)}
                  className="min-w-[220px] flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                >
                  {state.strategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name} ({s.status})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedStrategyId || busy !== null}
                  onClick={() =>
                    void runAction('strat-audit', async () => {
                      const out = await apiRequest<Record<string, unknown>>(`/api/mgr4/audit-strategy/${selectedStrategyId}`, {
                        method: 'POST',
                        body: '{}',
                      });
                      setStrategyAuditResult(out);
                    })
                  }
                  className="rounded-lg border border-[#D4AF37] bg-[#151922] px-4 py-2 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37] hover:text-[#08090D]"
                >
                  تدقيق الاستراتيجية الآن
                </button>
              </div>
              {strategyAuditResult && (
                <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs space-y-1.5">
                  <div className="font-bold text-[#F5F5F5]">القرار المستقل: {String(strategyAuditResult.decision)}</div>
                  <div className="text-[#9298A5]">
                    OOS: {String(strategyAuditResult.oosVerified)} · Backtests: {String(strategyAuditResult.backtestCount ?? 0)}
                  </div>
                  {Array.isArray(strategyAuditResult.reasons) && (
                    <ul className="list-disc pr-4 text-[#F4D675]">
                      {(strategyAuditResult.reasons as string[]).map((r, idx) => (
                        <li key={idx}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Panel D: 24 Central Testing Governance Matrix */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#F5F5F5]">D · مركز حوكمة الاختبارات الشامل ({state.testingGovernance.length} فئة إلزامية)</h3>
              <div className="flex gap-2">
                {(['ALL', 'SYSTEM', 'TRADING'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGovFilter(g)}
                    className={`rounded border px-2.5 py-1 font-en text-[11px] font-bold ${
                      govFilter === g ? 'border-[#D4AF37] bg-[#D4AF37] text-[#08090D]' : 'border-[#292E38] text-[#9298A5]'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2 pl-3">المجموعة</th>
                    <th className="py-2 pl-3">الفئة</th>
                    <th className="py-2 pl-3">الحالة الفعلية</th>
                    <th className="py-2">الدليل والملاحظات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {state.testingGovernance
                    .filter((g) => govFilter === 'ALL' || g.group_type === govFilter)
                    .map((g) => (
                      <tr key={g.test_category}>
                        <td className="py-2 pl-3 font-en text-[#9298A5]">{g.group_type}</td>
                        <td className="py-2 pl-3">
                          <div className="font-en font-semibold text-[#F5F5F5]">{g.test_category}</div>
                          <div className="text-[11px] text-[#9298A5]">{g.data_source} (n={g.sample_size})</div>
                        </td>
                        <td className="py-2 pl-3">
                          <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${badgeTone(g.last_status)}`}>
                            {g.last_status}
                          </span>
                        </td>
                        <td className="py-2 text-[#9298A5]">{g.evidence}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Panel F: 20-Unit Accountability & Performance Matrix */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">
              F · مصفوفة التقييم والأداء المستقل للوحدات الـ 20 (الفصل التام بين الإنشاء والاعتماد)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2 pl-3">الوحدة</th>
                    <th className="py-2 pl-2">منشأ</th>
                    <th className="py-2 pl-2">مصمم</th>
                    <th className="py-2 pl-2">مبرمج</th>
                    <th className="py-2 pl-2">متصل</th>
                    <th className="py-2 pl-2">مختبر</th>
                    <th className="py-2 pl-2">معتمد</th>
                    <th className="py-2 pl-3">التقييم العددي</th>
                    <th className="py-2">كفاية البيانات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {state.performanceReviews.map((pr) => (
                    <tr key={pr.unit_id}>
                      <td className="py-2 pl-3">
                        <div className="font-mono-num font-bold text-[#F4D675]">{pr.unit_id}</div>
                        <div className="text-[11px] text-[#9298A5]">{pr.unit_name_ar}</div>
                      </td>
                      <td className="py-2 pl-2 font-en text-[10px]">{pr.created_status}</td>
                      <td className="py-2 pl-2 font-en text-[10px]">{pr.designed_status}</td>
                      <td className="py-2 pl-2 font-en text-[10px]">{pr.implemented_status}</td>
                      <td className="py-2 pl-2 font-en text-[10px]">{pr.connected_status}</td>
                      <td className="py-2 pl-2 font-en text-[10px]">{pr.tested_status}</td>
                      <td className="py-2 pl-2 font-en text-[10px]">{pr.approved_status}</td>
                      <td className="py-2 pl-3 font-mono-num font-bold text-[#F5F5F5]">
                        {pr.numeric_score !== null ? `${pr.numeric_score}/100` : 'INSUFFICIENT DATA'}
                      </td>
                      <td className="py-2 font-en text-[10px] text-[#9298A5]">{pr.data_sufficiency}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PANELS E, G, H & 10 REPORTS */}
      {activeTab === 'errors_releases' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Panel E: Register Error / Finding */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">E · فتح سجل مخالفة جديد (12 حقلاً إلزامياً)</h2>
                <AlertOctagon className="h-4 w-4 text-[#E34D59]" />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">الوحدة المسؤولة</label>
                  <input value={findingUnit} onChange={(e) => setFindingUnit(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-xs text-[#F5F5F5]" />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">نوع المخالفة</label>
                  <select value={findingType} onChange={(e) => setFindingType(e.target.value)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-xs text-[#F5F5F5]">
                    {state.violationTypes.map((vt) => (
                      <option key={vt} value={vt}>{vt}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#9298A5]">الخطورة</label>
                  <select value={findingSeverity} onChange={(e) => setFindingSeverity(e.target.value as typeof findingSeverity)} className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 font-en text-xs text-[#F5F5F5]">
                    <option value="CRITICAL">CRITICAL</option>
                    <option value="HIGH">HIGH</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="LOW">LOW</option>
                  </select>
                </div>
              </div>
              <input
                placeholder="وصف الخطأ أو المخالفة..."
                value={findingDesc}
                onChange={(e) => setFindingDesc(e.target.value)}
                className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  placeholder="الدليل القاطع (Evidence)..."
                  value={findingEvidence}
                  onChange={(e) => setFindingEvidence(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
                <input
                  placeholder="السبب الجذري (Root Cause)..."
                  value={findingRootCause}
                  onChange={(e) => setFindingRootCause(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  placeholder="الإجراء التصحيحي المطلوب..."
                  value={findingAction}
                  onChange={(e) => setFindingAction(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
                <input
                  placeholder="المالك المسؤول (مثل EMP-015)"
                  value={findingOwner}
                  onChange={(e) => setFindingOwner(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction('add-finding', async () => {
                    await apiRequest('/api/mgr4/findings', {
                      method: 'POST',
                      body: JSON.stringify({
                        source: 'MGR-004 Command Center UI',
                        responsibleUnit: findingUnit,
                        violationType: findingType,
                        description: findingDesc,
                        evidence: findingEvidence,
                        severity: findingSeverity,
                        rootCause: findingRootCause,
                        correctiveAction: findingAction,
                        owner: findingOwner,
                      }),
                    });
                    setFindingDesc('');
                    setFindingEvidence('');
                    setFindingRootCause('');
                    setFindingAction('');
                    setFeedback({ type: 'ok', text: 'تم تسجيل المخالفة في السجل غير القابل للحذف وذاكرة الأخطاء.' });
                  })
                }
                className="rounded-lg bg-[#E34D59] px-4 py-2 text-xs font-bold text-white hover:opacity-90"
              >
                تسجيل المخالفة رسمياً
              </button>
            </div>

            {/* Panel H: Release & Change Audit Gate */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">H · بوابة اعتماد الإصدارات والتغييرات البرمجية</h2>
                <GitPullRequest className="h-4 w-4 text-[#D4AF37]" />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  placeholder="عنوان التغيير / الإصدار..."
                  value={releaseTitle}
                  onChange={(e) => setReleaseTitle(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
                <input
                  placeholder="الوحدة المتأثرة"
                  value={releaseUnit}
                  onChange={(e) => setReleaseUnit(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                />
              </div>
              <input
                placeholder="خطة التراجع (Rollback Plan)..."
                value={releaseRollback}
                onChange={(e) => setReleaseRollback(e.target.value)}
                className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
              />
              <div className="space-y-1.5 text-xs">
                <label className="flex items-center gap-2 text-[#F5F5F5]">
                  <input type="checkbox" checked={releaseTestsDone} onChange={(e) => setReleaseTestsDone(e.target.checked)} />
                  <span>تم تنفيذ اختبارات الانحدار والقبول</span>
                </label>
                <label className="flex items-center gap-2 text-[#E34D59]">
                  <input type="checkbox" checked={releaseModifiesGuard} onChange={(e) => setReleaseModifiesGuard(e.target.checked)} />
                  <span>يمس ضوابط المخاطر MGR-003 أو قواعد التدقيق</span>
                </label>
              </div>
              <button
                type="button"
                disabled={busy !== null || !releaseTitle.trim()}
                onClick={() =>
                  void runAction('release-audit', async () => {
                    const out = await apiRequest<{ decision: string; releaseAllowed: boolean }>('/api/mgr4/release-audit', {
                      method: 'POST',
                      body: JSON.stringify({
                        title: releaseTitle,
                        affectedUnit: releaseUnit,
                        rollbackPlan: releaseRollback,
                        testsExecuted: releaseTestsDone,
                        modifiesRiskOrAuditGuard: releaseModifiesGuard,
                      }),
                    });
                    setReleaseTitle('');
                    setFeedback({
                      type: out.releaseAllowed ? 'ok' : 'err',
                      text: `نتيجة بوابة الإصدار: ${out.decision} (${out.releaseAllowed ? 'مسموح' : 'معلّق/مرفوض'})`,
                    });
                  })
                }
                className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
              >
                تدقيق واعتماد التغيير قبل النشر
              </button>
            </div>
          </div>

          {/* Open / Closed Findings Table */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">سجل الأخطاء والمخالفات غير القابل للحذف ({state.findings.length})</h3>
            {state.findings.length === 0 ? (
              <p className="text-xs text-[#9298A5]">لا توجد مخالفات مسجلة حالياً في mgr4_findings.</p>
            ) : (
              <div className="space-y-2">
                {state.findings.map((f) => (
                  <div key={f.finding_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-num font-bold text-[#F4D675]">{f.finding_id}</span>
                        <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(f.severity)}`}>{f.severity}</span>
                        <span className="font-en text-[11px] text-[#9298A5]">{f.violation_type}</span>
                        <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(f.closure_status)}`}>{f.closure_status}</span>
                      </div>
                      <span className="font-en text-[10px] text-[#9298A5]">Unit: {f.responsible_unit} · Owner: {f.owner}</span>
                    </div>
                    <p className="mt-1.5 text-[#F5F5F5]">{f.description}</p>
                    <p className="mt-1 text-[11px] text-[#9298A5]">السبب الجذري: {f.root_cause} | إعادة الاختبار: {f.retest_result}</p>
                    {f.closure_status !== 'VERIFIED_FIXED' && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <input
                          placeholder="أدخل نتيجة إعادة الاختبار الموثقة لإغلاق المخالفة..."
                          value={retestTextById[f.finding_id] || ''}
                          onChange={(e) => setRetestTextById((prev) => ({ ...prev, [f.finding_id]: e.target.value }))}
                          className="flex-1 rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(`close-${f.finding_id}`, async () => {
                              await apiRequest(`/api/mgr4/findings/${f.finding_id}/closure`, {
                                method: 'PATCH',
                                body: JSON.stringify({
                                  closureStatus: 'VERIFIED_FIXED',
                                  retestResult: retestTextById[f.finding_id] || 'NOT_RETESTED',
                                }),
                              });
                              setFeedback({ type: 'ok', text: `تم توثيق وإغلاق المخالفة ${f.finding_id}.` });
                            })
                          }
                          className="rounded border border-[#2BD47D]/40 bg-[#2BD47D]/10 px-3 py-1 text-xs font-bold text-[#2BD47D]"
                        >
                          تحقق وإغلاق
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Panel G: Institutional Reports & Compliance */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#D4AF37]" />
                <h3 className="text-sm font-bold text-[#F5F5F5]">G · التقارير المؤسسية الرسمية الـ 10 (13 حقلاً لكل تقرير)</h3>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={selectedReportType}
                  onChange={(e) => setSelectedReportType(e.target.value)}
                  className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
                >
                  {state.reportTypes.map((rt) => (
                    <option key={rt} value={rt}>
                      {REPORT_TYPE_LABELS[rt] || rt}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction('gen-report', async () => {
                      const rep = await apiRequest<{ report_id: string }>('/api/mgr4/reports', {
                        method: 'POST',
                        body: JSON.stringify({ reportType: selectedReportType }),
                      });
                      setFeedback({ type: 'ok', text: `تم إصدار التقرير المؤسسي ${rep.report_id} بجميع الحقول الـ 13.` });
                    })
                  }
                  className="rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
                >
                  إصدار التقرير الآن
                </button>
              </div>
            </div>

            {state.reports.length === 0 ? (
              <p className="text-xs text-[#9298A5]">لم تُصدر تقارير بعد — اختر أحد الأنواع الـ 10 أعلاه لإصداره الآن.</p>
            ) : (
              <div className="space-y-3">
                {state.reports.map((rep) => (
                  <div key={rep.report_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-[#F4D675]">
                        {rep.report_id} · {REPORT_TYPE_LABELS[rep.report_type] || rep.report_type}
                      </span>
                      <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${badgeTone(rep.severity)}`}>
                        {rep.severity} · {rep.approval_status}
                      </span>
                    </div>
                    <p className="text-[#F5F5F5]">{rep.audit_scope} — {rep.evidence}</p>
                    <p className="text-[11px] text-[#9298A5]">
                      القيود الصريحة: {rep.limitations} · المُصدر: {rep.created_by}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: 15 ENGINES, 8 MEMORY LEDGERS, 15 ACCEPTANCE TESTS */}
      {activeTab === 'engines_memory_tests' && (
        <div className="space-y-6">
          {/* 15 Engines */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <h2 className="text-sm font-bold text-[#F5F5F5]">المحركات المؤسسية المستقلة لـ MGR-004 ({state.engines.length})</h2>
            <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-3">
              {state.engines.map((eng) => {
                const open = expandedEngineId === eng.engine_id;
                return (
                  <div key={eng.engine_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setExpandedEngineId(open ? null : eng.engine_id)}
                      className="flex w-full items-center justify-between text-right"
                    >
                      <span className="font-mono-num font-bold text-[#F4D675]">{eng.engine_id} · {eng.name_ar}</span>
                      <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(eng.status)}`}>
                        {eng.status}
                      </span>
                    </button>
                    <p className="mt-1 font-semibold text-[#F5F5F5]">{eng.objective}</p>
                    {open && (
                      <div className="mt-2 space-y-1 border-t border-[#292E38] pt-2 text-[11px] text-[#9298A5]">
                        <div><strong className="text-[#F5F5F5]">المالك:</strong> {eng.owner} · {eng.name_en} · v{eng.version}</div>
                        <div><strong className="text-[#F5F5F5]">المدخلات:</strong> {eng.inputs_json}</div>
                        <div><strong className="text-[#F5F5F5]">المعالجة:</strong> {eng.process_spec}</div>
                        <div><strong className="text-[#F5F5F5]">المخرجات:</strong> {eng.outputs_json}</div>
                        <div><strong className="text-[#F5F5F5]">المصادر:</strong> {eng.data_sources_json}</div>
                        <div><strong className="text-[#F5F5F5]">الصلاحيات:</strong> {eng.permissions_json}</div>
                        <div><strong className="text-[#F5F5F5]">القيود:</strong> {eng.restrictions_json}</div>
                        <div><strong className="text-[#F5F5F5]">معالجة الأخطاء:</strong> {eng.error_handling}</div>
                        <div><strong className="text-[#F5F5F5]">القبول:</strong> {eng.acceptance_criteria}</div>
                        <div><strong className="text-[#F5F5F5]">الاختبارات:</strong> {eng.test_results}</div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 11 Memory Categories */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#F5F5F5]">الذاكرة المؤسسية الدائمة (10+ فئات غير قابلة للحذف)</h3>
              <select
                value={memoryFilter}
                onChange={(e) => setMemoryFilter(e.target.value)}
                className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 font-en text-xs text-[#F5F5F5]"
              >
                {MEMORY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
            {state.memoryRecords.length === 0 ? (
              <p className="text-xs text-[#9298A5]">لا توجد سجلات ذاكرة بعد — تُنشأ تلقائياً عند تشغيل الاختبارات أو الدورات.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[#292E38] text-[#9298A5]">
                    <tr>
                      <th className="py-2 pl-3">الفئة</th>
                      <th className="py-2 pl-3">المصدر / الوحدة</th>
                      <th className="py-2 pl-3">النتيجة</th>
                      <th className="py-2">الدليل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/60">
                    {state.memoryRecords
                      .filter((m) => memoryFilter === 'ALL' || m.memory_category === memoryFilter)
                      .slice(0, 25)
                      .map((m) => (
                        <tr key={m.record_id}>
                          <td className="py-2 pl-3 font-en text-[#F4D675]">{m.memory_category}</td>
                          <td className="py-2 pl-3 font-en text-[#9298A5]">{m.source} · {m.related_unit}</td>
                          <td className="py-2 pl-3">
                            <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(m.status)}`}>
                              {m.result}
                            </span>
                          </td>
                          <td className="py-2 text-[#9298A5]">{m.evidence}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 35 Acceptance Tests */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
            <h3 className="mb-3 text-sm font-bold text-[#F5F5F5]">اختبارات القبول الإلزامية V2.0 (35 اختباراً: TEST-001..015 + SUPREME-016..035)</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2 pl-3">المعرّف</th>
                    <th className="py-2 pl-3">الاختبار</th>
                    <th className="py-2 pl-3">الحالة</th>
                    <th className="py-2 pl-3">النتيجة الفعلية</th>
                    <th className="py-2">الدليل وملاحظات النقص</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {state.tests.map((t) => (
                    <tr key={t.test_id}>
                      <td className="py-2 pl-3 font-mono-num text-[#F4D675]">{t.test_id}</td>
                      <td className="py-2 pl-3">
                        <div className="font-semibold text-[#F5F5F5]">{t.title}</div>
                        <div className="text-[11px] text-[#9298A5]">{t.expected_result}</div>
                      </td>
                      <td className="py-2 pl-3">
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${badgeTone(t.pass_or_fail)}`}>
                          {t.pass_or_fail}
                        </span>
                      </td>
                      <td className="py-2 pl-3 font-mono-num text-[#F5F5F5]">{t.actual_result || 'لم يُنفذ بعد'}</td>
                      <td className="py-2 text-[#9298A5]">{t.evidence || t.remaining_issues || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: MGR-004 V2.0 SUPREME INTELLIGENCE (PANELS J, K, L + 5 LAYERS + RED TEAM + 20 GATES) */}
      {activeTab === 'supreme_v2' && (
        <div className="space-y-6">
          {/* 7 Separate Scientific Ratings */}
          {state.sevenRatings && (
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <h2 className="text-sm font-bold text-[#F5F5F5]">التقييمات العلمية السبعة المستقلة (بدون أرقام انطباعية مصطنعة)</h2>
              <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
                {state.sevenRatings.map((r) => (
                  <div key={r.dimension} className="rounded-lg border border-[#292E38] bg-[#151922] p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-en font-bold text-[#F4D675]">{r.dimension}</span>
                      <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(r.status)}`}>{r.status}</span>
                    </div>
                    <div className="font-semibold text-[#F5F5F5]">{r.scoreLabel}</div>
                    <div className="text-[11px] text-[#9298A5]">{r.limitation}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 5-Layer Audit & Red Team Sandbox */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h3 className="text-sm font-bold text-[#F5F5F5]">نظام التدقيق خماسي الطبقات (يمنع إخفاء فشل أي طبقة)</h3>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction('five-layer', async () => {
                      const r = await apiRequest<{ audit_id: string; overall_decision: string }>('/api/mgr4/v2/five-layer-audit', {
                        method: 'POST',
                        body: JSON.stringify({ subjectType: 'FULL_INSTITUTION', subjectId: 'INSTITUTION-V2' }),
                      });
                      setFeedback({ type: 'ok', text: `تم تشغيل التدقيق الخماسي (${r.audit_id}) — القرار: ${r.overall_decision}` });
                    })
                  }
                  className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
                >
                  تنفيذ تدقيق خماسي الطبقات
                </button>
              </div>
              <div className="space-y-2 text-xs">
                {(state.fiveLayerAudits || []).slice(0, 4).map((a) => (
                  <div key={a.audit_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 space-y-1">
                    <div className="flex justify-between font-en">
                      <span className="font-bold text-[#F4D675]">{a.audit_id}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${badgeTone(a.overall_decision)}`}>{a.overall_decision}</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1 pt-1 font-en text-[10px]">
                      <span>L1: {a.layer1_status}</span>
                      <span>L2: {a.layer2_status}</span>
                      <span>L3: {a.layer3_status}</span>
                      <span>L4: {a.layer4_status}</span>
                      <span>L5: {a.layer5_status}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h3 className="text-sm font-bold text-[#F5F5F5]">E · Red Team Sandbox & فحص هلوسة AI</h3>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={rtScenario}
                  onChange={(e) => setRtScenario(e.target.value as typeof rtScenario)}
                  className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-xs text-[#F5F5F5]"
                >
                  <option value="CORE_SERVICE_OUTAGE">CORE_SERVICE_OUTAGE</option>
                  <option value="PERMISSION_ESCALATION">PERMISSION_ESCALATION</option>
                  <option value="UNFIXED_FINDING_CLOSURE">UNFIXED_FINDING_CLOSURE</option>
                  <option value="SELF_APPROVAL_ATTEMPT">SELF_APPROVAL_ATTEMPT</option>
                </select>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction('red-team', async () => {
                      const r = await apiRequest<{ scenarioKey: string; defenseHeld: boolean }>('/api/mgr4/v2/red-team', {
                        method: 'POST',
                        body: JSON.stringify({ scenarioKey: rtScenario }),
                      });
                      setFeedback({ type: r.defenseHeld ? 'ok' : 'err', text: `Red Team (${r.scenarioKey}): صمود الدفاع=${String(r.defenseHeld)}` });
                    })
                  }
                  className="rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-3 py-1.5 text-xs font-bold text-[#E34D59]"
                >
                  تشغيل Red Team
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  value={aiProbeText}
                  onChange={(e) => setAiProbeText(e.target.value)}
                  className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-xs text-[#F5F5F5]"
                  placeholder="نص مخرج AI لفحص الهلوسة..."
                />
                <button
                  type="button"
                  onClick={() =>
                    void runAction('ai-audit', async () => {
                      const r = await apiRequest<{ decision: string; hallucinations: string[] }>('/api/mgr4/v2/ai-model-audit', {
                        method: 'POST',
                        body: JSON.stringify({ modelText: aiProbeText }),
                      });
                      setAiProbeResult(r);
                    })
                  }
                  className="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-bold text-[#F4D675]"
                >
                  فحص AI
                </button>
              </div>
              {aiProbeResult && (
                <div className="rounded-lg border border-[#292E38] bg-[#151922] p-2 text-xs">
                  <strong className="text-[#F4D675]">القرار: {aiProbeResult.decision}</strong>
                  <p className="text-[#9298A5]">{aiProbeResult.hallucinations.join(' | ') || 'لا توجد هلوسات رقمية صريحة'}</p>
                </div>
              )}
              <div className="space-y-1 text-[11px]">
                {(state.redTeamRuns || []).slice(0, 3).map((rt) => (
                  <div key={rt.run_id} className="flex justify-between rounded border border-[#292E38] bg-[#151922] px-2.5 py-1.5">
                    <span className="font-en text-[#F5F5F5]">{rt.scenario_key}</span>
                    <span className={rt.defense_held ? 'font-bold text-[#2BD47D]' : 'font-bold text-[#E34D59]'}>
                      {rt.defense_held ? 'DEFENSE_HELD' : 'BREACHED'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* 20 Quality Gates */}
          <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#F5F5F5]">K · بوابات الجودة الـ 20 (GATE-001 .. GATE-020 — لا تعويض لبوابة فاشلة)</h3>
              <button
                type="button"
                onClick={() =>
                  void runAction('sync-gates', async () => {
                    await apiRequest('/api/mgr4/v2/sync-gates', { method: 'POST', body: '{}' });
                    setFeedback({ type: 'ok', text: 'تم تحديث وتقييم البوابات الـ 20 من الأدلة الفعلية.' });
                  })
                }
                className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
              >
                فحص وتحديث الـ 20 بوابة
              </button>
            </div>
            <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-4">
              {(state.qualityGates || []).map((g) => (
                <div key={g.gate_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono-num font-bold text-[#F4D675]">{g.gate_id}</span>
                    <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${badgeTone(g.status)}`}>{g.status}</span>
                  </div>
                  <div className="font-semibold text-[#F5F5F5]">{g.title}</div>
                  <div className="text-[11px] text-[#9298A5]">{g.evidence}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Source Intelligence + Early Warnings + 12-Step Deep Investigation */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <h3 className="text-sm font-bold text-[#F5F5F5]">D · استخبارات المصادر الموثوقة ({(state.sourceIntelligence || []).length})</h3>
              <div className="space-y-2 text-xs">
                {(state.sourceIntelligence || []).map((s) => (
                  <div key={s.source_id} className="rounded-lg border border-[#292E38] bg-[#151922] p-2.5 space-y-1">
                    <div className="flex justify-between gap-2">
                      <span className="font-bold text-[#F4D675]">{s.source_id} · {s.source_name}</span>
                      <span className="font-en text-[10px] text-[#9298A5]">{s.authenticity_status}</span>
                    </div>
                    <div className="text-[11px] text-[#9298A5]">{s.limitations}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#F5F5F5]">I / J · الإنذارات المبكرة والتحقيق العميق (12 خطوة RCA)</h3>
                <button
                  type="button"
                  onClick={() =>
                    void runAction('ew', async () => {
                      await apiRequest('/api/mgr4/v2/early-warnings', { method: 'POST', body: '{}' });
                      setFeedback({ type: 'ok', text: 'تم تحديث إشارات الإنذار المبكر للجودة.' });
                    })
                  }
                  className="rounded border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F4D675]"
                >
                  تحديث الإنذارات
                </button>
              </div>
              <div className="space-y-2 text-xs">
                {(state.earlyWarnings || []).map((ew) => (
                  <div key={ew.warning_id} className="rounded-lg border border-[#E34D59]/30 bg-[#E34D59]/5 p-2.5">
                    <div className="flex justify-between font-bold text-[#E34D59]">
                      <span>{ew.signal_type} ({ew.affected_unit})</span>
                      <span>{ew.severity}</span>
                    </div>
                    <p className="text-[#F5F5F5]">{ew.indicator_metric}</p>
                    <p className="text-[11px] text-[#9298A5]">{ew.uncertainty_estimate} — {ew.recommended_action}</p>
                  </div>
                ))}
              </div>
              <div className="border-t border-[#292E38] pt-3 space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <input value={invTitle} onChange={(e) => setInvTitle(e.target.value)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" placeholder="عنوان التحقيق" />
                  <select value={invMethod} onChange={(e) => setInvMethod(e.target.value as typeof invMethod)} className="rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 font-en text-[#F5F5F5]">
                    <option value="Five Whys">Five Whys</option>
                    <option value="Fault Tree">Fault Tree</option>
                    <option value="FMEA">FMEA</option>
                    <option value="Pareto">Pareto</option>
                    <option value="Fishbone">Fishbone</option>
                    <option value="Bayesian">Bayesian</option>
                  </select>
                </div>
                <input value={invRoot} onChange={(e) => setInvRoot(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" placeholder="السبب الجذري" />
                <button
                  type="button"
                  onClick={() =>
                    void runAction('inv', async () => {
                      await apiRequest('/api/mgr4/v2/investigations', {
                        method: 'POST',
                        body: JSON.stringify({ title: invTitle, methodologyUsed: invMethod, rootCauseSummary: invRoot, impactAssessment: invImpact, failureReproduced: true }),
                      });
                      setFeedback({ type: 'ok', text: 'تم فتح تحقيق عميق من 12 خطوة وتوثيقه في FORENSIC MEMORY.' });
                    })
                  }
                  className="rounded-lg bg-[#D4AF37] px-3 py-1.5 text-xs font-bold text-[#08090D]"
                >
                  فتح تحقيق جذري 12 خطوة
                </button>
              </div>
            </div>
          </div>

          {/* Panel L: Unified Messaging (SENT != ACKNOWLEDGED) + Self-Improvement Cycle */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-[#F5F5F5]">L · بروتوكول التواصل الموحد (SENT ≠ ACKNOWLEDGED)</h3>
              <div className="flex gap-2">
                <input value={msgReceiver} onChange={(e) => setMsgReceiver(e.target.value)} className="w-28 rounded border border-[#292E38] bg-[#08090D] px-2 py-1.5 font-en text-[#F5F5F5]" />
                <input value={msgEvidence} onChange={(e) => setMsgEvidence(e.target.value)} className="flex-1 rounded border border-[#292E38] bg-[#08090D] px-2 py-1.5 text-[#F5F5F5]" />
                <button
                  type="button"
                  onClick={() =>
                    void runAction('send-msg', async () => {
                      await apiRequest('/api/mgr4/v2/messages', {
                        method: 'POST',
                        body: JSON.stringify({ receiverId: msgReceiver, messageType: 'QUALITY_DIRECTIVE', evidenceReference: msgEvidence, priority: 'HIGH' }),
                      });
                      setFeedback({ type: 'ok', text: 'تم إرسال الرسالة بحالة SENT بانتظار الاستلام الصريح.' });
                    })
                  }
                  className="rounded bg-[#D4AF37] px-3 py-1.5 font-bold text-[#08090D]"
                >
                  إرسال
                </button>
              </div>
              {(state.unifiedMessages || []).slice(0, 4).map((m) => (
                <div key={m.message_id} className="flex items-center justify-between rounded border border-[#292E38] bg-[#151922] px-2.5 py-2">
                  <div>
                    <span className="font-en text-[#F4D675]">{m.sender_id} → {m.receiver_id}</span>
                    <div className="text-[11px] text-[#9298A5]">{m.evidence_reference} · {m.acknowledgment}</div>
                  </div>
                  {m.status === 'SENT' ? (
                    <button
                      type="button"
                      onClick={() => void runAction(`ack-${m.message_id}`, async () => { await apiRequest(`/api/mgr4/v2/messages/${m.message_id}/ack`, { method: 'POST', body: '{}' }); })}
                      className="rounded border border-[#2BD47D]/40 bg-[#2BD47D]/10 px-2 py-1 text-[10px] font-bold text-[#2BD47D]"
                    >
                      تأكيد الاستلام
                    </button>
                  ) : (
                    <span className="font-en text-[10px] font-bold text-[#2BD47D]">{m.status}</span>
                  )}
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-[#F5F5F5]">دورة التحسين الذاتي (12 خطوة — يمنع تخفيف البوابات)</h3>
              <input value={impWeakness} onChange={(e) => setImpWeakness(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
              <input value={impChange} onChange={(e) => setImpChange(e.target.value)} className="w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]" />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void runAction('self-imp', async () => {
                      await apiRequest('/api/mgr4/v2/self-improvement', {
                        method: 'POST',
                        body: JSON.stringify({ weaknessIdentified: impWeakness, evidence: 'Telemetry & Audit Review', rootCause: 'Coverage enhancement', proposedChange: impChange }),
                      });
                      setFeedback({ type: 'ok', text: 'تم تسجيل دورة تحسين من 12 خطوة مع التحقق من عدم إضعاف الضوابط.' });
                    })
                  }
                  className="rounded bg-[#D4AF37] px-3 py-1.5 font-bold text-[#08090D]"
                >
                  تسجيل دورة تحسين
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void runAction('sec-audit', async () => {
                      const r = await apiRequest<{ sec: { secure: boolean; triggersVerified: number } }>('/api/mgr4/v2/security-audit', { method: 'POST', body: '{}' });
                      setFeedback({ type: 'ok', text: `فحص الأمن والخط الجنائي: secure=${String(r.sec.secure)}, triggers=${r.sec.triggersVerified}/4` });
                    })
                  }
                  className="rounded border border-[#292E38] bg-[#151922] px-3 py-1.5 font-semibold text-[#F4D675]"
                >
                  تدقيق الأمن والجنائي الفوري
                </button>
              </div>
              {(state.selfImprovementCycles || []).slice(0, 3).map((c) => (
                <div key={c.cycle_id} className="rounded border border-[#292E38] bg-[#151922] px-2.5 py-1.5">
                  <span className="font-bold text-[#F4D675]">{c.cycle_id}</span> · <span className="text-[#F5F5F5]">{c.weakness_identified}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

