import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ClipboardCheck,
  Cpu,
  FileText,
  GitCompare,
  Layers,
  Play,
  Plus,
  Radar,
  RotateCcw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

type Mgr2Tab = 'overview' | 'intelligence' | 'protocol' | 'engines' | 'governance';

interface StrategyMetrics {
  strategyId: string;
  hasRuns: boolean;
  winRate: number | null;
  profitFactor: number | null;
  expectedValue: number | null;
  maxDrawdown: number | null;
  riskToReward: number | null;
  totalTrades: number;
  performanceStability: string;
  regimeBreakdown: string;
  isDemoOnly: boolean;
}

interface EnrichedStrategy {
  id: string;
  name: string;
  code: string;
  status: string;
  market_regime: string;
  timeframe: string;
  backtest_status: string;
  oos_status: string;
  hypothesis: string;
  entry_rules: string;
  exit_rules: string;
  no_trade_conditions: string;
  current_version: string;
  protocol: {
    completed_stages_count: number;
    overfitting_risk: string;
    oos_verified: number;
    walk_forward_verified: number;
    sent_to_mgr3: number;
    sent_to_mgr4: number;
    submitted_to_ceo: number;
    validation_notes: string;
  } | null;
  metrics: StrategyMetrics;
}

interface Mgr2State {
  directorStatus: {
    id: string;
    titleEn: string;
    titleAr: string;
    ladderState: string;
    approvalStatus: string;
    testStatus: string;
    regimeSnapshot: {
      timeframe: string;
      regime: string;
      hasFalseSignalWarning: boolean;
      falseSignalFlags: string[];
    };
  };
  summaryCounts: {
    totalRegistered: number;
    inDevelopment: number;
    testedCount: number;
    approvedCount: number;
    haltedCount: number;
    passedTests: number;
    totalTests: number;
  };
  strategies: EnrichedStrategy[];
  bestPerformingStrategies: EnrichedStrategy[];
  haltedStrategies: EnrichedStrategy[];
  backtests: Array<{
    id: string;
    strategy_id: string;
    test_type: string;
    timeframe: string;
    is_demo: number;
    net_profit: number;
    profit_factor: number;
    win_rate: number;
    max_drawdown: number;
    total_trades: number;
  }>;
  opportunityReports: Array<{
    id: string;
    strategy_name: string;
    market_state: string;
    general_trend: string;
    timeframe: string;
    entry_zone: string;
    invalidation_level: string;
    targets_json: string;
    risk_reward_ratio: number | null;
    data_quality: string;
    confidence_score: number;
    confidence_basis: string;
    acceptance_reasons_json: string;
    rejection_reasons_json: string;
    verdict: string;
    created_at: string;
  }>;
  reports: Array<{
    id: string;
    report_type: string;
    title: string;
    summary: string;
    sent_to_ceo: number;
    ceo_message_id: string | null;
    created_at: string;
  }>;
  pendingTasks: Array<{ id: string; title: string; priority: string; status: string; verification_status: string }>;
  recentDecisions: Array<{ id: string; decision_type: string; title: string; issued_by: string; created_at: string }>;
  functionalUnits: Array<{
    unit_id: string;
    role_title_en: string;
    role_title_ar: string;
    responsibility_ar: string;
    lifecycle_state: string;
    is_physical_employee: number;
    notes: string;
  }>;
  engines: Array<{
    engine_id: string;
    name_en: string;
    name_ar: string;
    purpose: string;
    lifecycle_state: string;
    connected_source: string;
    last_output_summary: string | null;
  }>;
  knowledgeSources: Array<{
    id: string;
    source_category: string;
    source_name: string;
    timeframe: string;
    reliability: string;
    connected: number;
    notes: string;
  }>;
  collaborationLog: Array<{
    id: string;
    peer_id: string;
    channel_status: string;
    subject: string;
    created_at: string;
  }>;
  tests: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;
  v11Intelligence?: {
    selection: {
      timeframe: string;
      currentMarketRegime: string;
      hasSufficientEvidenceForSelection: boolean;
      selectionVerdict: string;
      bestHistorical: { code: string; name: string; metrics: StrategyMetrics } | null;
      bestCurrentMarketFit: { code: string; name: string; evidenceQualityScore: number } | null;
      bestRobust: { code: string; name: string; robustnessScore: number | null } | null;
      notSuitableCount: number;
      rankedStrategies: Array<{
        strategyId: string;
        code: string;
        name: string;
        targetRegime: string;
        classification: string;
        evidenceQualityScore: number;
        netProfitAfterCosts: number | null;
        robustnessScore: number | null;
        reasons: string[];
        lastUpdated: string;
        source: string;
      }>;
      lastUpdated: string;
      source: string;
    };
    costEvaluations: Array<{
      id: string;
      strategy_id: string;
      account_type: string;
      broker_name: string;
      market_regime: string;
      spread_pips: number;
      commission_per_lot: number;
      slippage_pips: number;
      swap_per_night: number;
      gross_profit: number;
      total_costs: number;
      net_profit: number;
      gross_profit_factor: number;
      net_profit_factor: number;
      turns_negative_after_costs: number;
      is_estimated: number;
      disclosure_note: string;
      created_at: string;
    }>;
    dataQualityAudits: Array<{
      id: string;
      timeframe: string;
      data_source: string;
      fetched_at: string | null;
      total_bars: number;
      missing_gaps: number;
      abnormal_spikes: number;
      duplicate_count: number;
      out_of_order_count: number;
      suitability_status: string;
      blocking_reasons_json: string;
      audited_at: string;
    }>;
    robustnessRuns: Array<{
      id: string;
      strategy_id: string;
      timeframe: string;
      oos_result_json: string;
      walk_forward_json: string;
      parameter_sensitivity_json: string;
      regime_performance_json: string;
      stress_test_json: string;
      monte_carlo_json: string;
      robustness_score: number;
      overfitting_risk: string;
      passed: number;
      data_source: string;
      created_at: string;
    }>;
    experiments: Array<{
      id: string;
      base_strategy_id: string;
      base_version: string;
      title: string;
      hypothesis_change: string;
      status: string;
      comparison_summary: string;
      oos_passed: number;
      walk_forward_passed: number;
      reverted_to_base: number;
      updated_at: string;
    }>;
    versionHistory: Array<{
      id: string;
      strategy_id: string;
      strategy_name: string;
      version_number: string;
      creation_date: string;
      development_history: string;
      parameter_changes_json: string;
      approval_status: string;
      current_status: string;
    }>;
    approvalGates: Array<{
      strategy_id: string;
      development_done: number;
      historical_testing_done: number;
      oos_validation_done: number;
      realistic_cost_done: number;
      robustness_testing_done: number;
      mgr003_risk_review_status: string;
      mgr004_quality_review_status: string;
      ceo_approval_status: string;
      demo_trading_eligible: number;
      current_gate: string;
      blocking_reasons_json: string;
      updated_at: string;
    }>;
    strategiesNeedingReview: Array<{
      strategyId: string;
      code: string;
      name: string;
      currentGate: string;
      blockingReasons: string[];
      lastUpdated: string;
    }>;
    lastUpdated: string;
    source: string;
  };
}

const REPORT_TYPES = [
  'DAILY STRATEGY REPORT',
  'STRATEGY PERFORMANCE REPORT',
  'BACKTESTING REPORT',
  'STRATEGY DEVELOPMENT REPORT',
  'OPPORTUNITY REPORT',
  'STRATEGY FAILURE REPORT',
  'MONTHLY STRATEGIC REVIEW',
] as const;

const LADDER_STEPS = ['DESIGNED', 'IMPLEMENTED', 'CONNECTED', 'TESTED', 'APPROVED'] as const;

function badgeColor(st: string): string {
  if (['APPROVED', 'TESTED', 'PASS', 'VERIFIED_CHANNEL', 'OPPORTUNITY_QUALIFIED'].includes(st)) return 'text-[#20B486]';
  if (['FAIL', 'HIGH_OVERFITTING_DETECTED'].includes(st) || st.startsWith('NO TRADE')) return 'text-[#E34D59]';
  if (['CONNECTED', 'IMPLEMENTED', 'PARTIAL'].includes(st)) return 'text-[#F2A93B]';
  return 'text-[#9298A5]';
}

function safeJsonArr(raw: string): string[] {
  try {
    return JSON.parse(raw) as string[];
  } catch {
    return [];
  }
}

export const Mgr2Page: React.FC = () => {
  const [state, setState] = useState<Mgr2State | null>(null);
  const [activeTab, setActiveTab] = useState<Mgr2Tab>('overview');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create Strategy Form
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    name: '',
    code: '',
    timeframe: 'M15',
    marketRegime: 'TRENDING',
    hypothesis: '',
    entryRules: '',
    exitRules: '',
    invalidationRule: '',
    noTradeConditions: '',
  });

  // Comparison & Opportunity Evaluation Controls
  const [compareA, setCompareA] = useState('STRAT-001');
  const [compareB, setCompareB] = useState('STRAT-002');
  const [compareResult, setCompareResult] = useState<{
    winner: string;
    strategyA: { meta: { code: string }; metrics: StrategyMetrics };
    strategyB: { meta: { code: string }; metrics: StrategyMetrics };
  } | null>(null);

  const [evalStratId, setEvalStratId] = useState('STRAT-001');
  const [evalTf, setEvalTf] = useState('M15');
  const [reportType, setReportType] = useState<(typeof REPORT_TYPES)[number]>('DAILY STRATEGY REPORT');

  // V1.1 Interactive Intelligence Controls
  const [v11StratId, setV11StratId] = useState('STRAT-001');
  const [costAccountType, setCostAccountType] = useState<'CENT_DEMO' | 'STANDARD' | 'ECN' | 'RAW_SPREAD'>('CENT_DEMO');
  const [expTitle, setExpTitle] = useState('');
  const [expHypothesis, setExpHypothesis] = useState('');
  const [expFastMa, setExpFastMa] = useState(14);
  const [expSlowMa, setExpSlowMa] = useState(38);

  const loadState = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    try {
      const res = await apiRequest<Mgr2State>('/api/mgr2/command-center');
      setState(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل لوحة MGR-002');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useAutonomousSync(() => loadState(true));

  const handleCreateStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const created = await apiRequest<{ id: string; code: string }>('/api/mgr2/strategies', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setShowCreate(false);
      setForm({
        name: '',
        code: '',
        timeframe: 'M15',
        marketRegime: 'TRENDING',
        hypothesis: '',
        entryRules: '',
        exitRules: '',
        invalidationRule: '',
        noTradeConditions: '',
      });
      setMsg(`تم تأسيس الاستراتيجية ${created.code} وفق بروتوكول الـ 12 مرحلة وحفظها في الذاكرة المؤسسية.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الاستراتيجية');
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async (id: string) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ overfittingRisk: string; passed: boolean; rejectionReasons: string[] }>(
        `/api/mgr2/strategies/${id}/validate`,
        { method: 'POST' }
      );
      setMsg(
        res.passed
          ? `نجحت الاستراتيجية ${id} في فحص المتانة (${res.overfittingRisk}).`
          : `لم تُعتمد الاستراتيجية ${id}: ${res.rejectionReasons.join(' | ')}`
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فحص الاستراتيجية');
    } finally {
      setBusy(false);
    }
  };

  const handleOptimize = async (id: string) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ selectedParams: { fastMa: number; slowMa: number; rrRatio: number } }>(
        `/api/mgr2/strategies/${id}/optimize`,
        { method: 'POST', body: JSON.stringify({ timeframe: 'M15', allowDemoData: true }) }
      );
      setMsg(`اكتمل التحسين المحمي من الإفراط في الملاءمة: MA ${res.selectedParams.fastMa}/${res.selectedParams.slowMa} · RR ${res.selectedParams.rrRatio}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل التحسين (تأكد من توفر شموع XAUUSD كافية)');
    } finally {
      setBusy(false);
    }
  };

  const handleCompare = async () => {
    setError(null);
    try {
      const res = await apiRequest<NonNullable<typeof compareResult>>(`/api/mgr2/compare?a=${compareA}&b=${compareB}`);
      setCompareResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشلت مقارنة الاستراتيجيتين');
    }
  };

  const handleEvaluateOpportunity = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const rpt = await apiRequest<{ id: string; verdict: string }>('/api/mgr2/opportunities/evaluate', {
        method: 'POST',
        body: JSON.stringify({ strategyId: evalStratId, timeframe: evalTf }),
      });
      setMsg(`نتيجة فحص الفرصة (${rpt.id}): ${rpt.verdict}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تقييم الفرصة');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateReport = async () => {
    setBusy(true);
    setError(null);
    try {
      const rpt = await apiRequest<{ id: string; summary: string }>('/api/mgr2/reports/generate', {
        method: 'POST',
        body: JSON.stringify({ reportType }),
      });
      setMsg(`تم إنشاء التقرير ${rpt.id}: ${rpt.summary}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل إنشاء التقرير');
    } finally {
      setBusy(false);
    }
  };

  const handleCollaborate = async (peerId: 'MGR-001' | 'MGR-003' | 'MGR-004' | 'CEO-001', reportId?: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ messageId: string; channelStatus: string }>('/api/mgr2/collaborate', {
        method: 'POST',
        body: JSON.stringify({ peerId, strategyId: evalStratId, reportId: reportId || null }),
      });
      setMsg(`تم إرسال الحزمة إلى ${peerId} (${res.channelStatus} · ${res.messageId}).`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل الإرسال المؤسسي');
    } finally {
      setBusy(false);
    }
  };

  const handleRunTests = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ passedCount: number; totalCount: number }>('/api/mgr2/tests/run', { method: 'POST' });
      setMsg(`اكتمل تشغيل اختبارات القبول لـ MGR-002: ${res.passedCount} / ${res.totalCount} PASS.`);
      setActiveTab('governance');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تشغيل اختبارات MGR-002');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveMgr2 = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/mgr2/approve', { method: 'POST' });
      setMsg('تم اعتماد MGR-002 مؤسسياً من جهة مستقلة.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد MGR-002');
    } finally {
      setBusy(false);
    }
  };

  const handleAuditDataQuality = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ suitabilityStatus: string; totalBars: number; blockingReasons: string[] }>(
        '/api/mgr2/data-quality/audit',
        { method: 'POST', body: JSON.stringify({ timeframe: evalTf, allowDemoData: true }) }
      );
      setMsg(`فحص جودة البيانات (${evalTf}): ${res.suitabilityStatus} · الشموع: ${res.totalBars}${res.blockingReasons.length ? ` · ${res.blockingReasons.join(' | ')}` : ''}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل فحص جودة البيانات');
    } finally {
      setBusy(false);
    }
  };

  const handleEvaluateCosts = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{
        grossPerformance: { profit: number };
        netPerformance: { profit: number; totalCosts: number };
        turnsNegativeAfterCosts: boolean;
        disclosureNote: string;
      }>(`/api/mgr2/strategies/${v11StratId}/realistic-costs`, {
        method: 'POST',
        body: JSON.stringify({ timeframe: evalTf, accountType: costAccountType, allowDemoData: true }),
      });
      setMsg(
        `حساب التكاليف الحقيقية (${costAccountType}): Gross=${res.grossPerformance.profit} | Costs=${res.netPerformance.totalCosts} | Net=${res.netPerformance.profit} · ${res.disclosureNote}`
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حساب التكاليف الحقيقية');
    } finally {
      setBusy(false);
    }
  };

  const handleRunRobustness = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ robustnessScore: number; overfittingRisk: string; passed: boolean }>(
        `/api/mgr2/strategies/${v11StratId}/robustness`,
        { method: 'POST', body: JSON.stringify({ timeframe: evalTf, allowDemoData: true }) }
      );
      setMsg(`اختبار المتانة (STR-23): الدرجة ${res.robustnessScore}/100 · ${res.overfittingRisk} · النتيجة: ${res.passed ? 'PASS' : 'NEEDS_REVIEW'}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'توقف اختبار المتانة');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateExperiment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const created = await apiRequest<{ id: string }>('/api/mgr2/experiments', {
        method: 'POST',
        body: JSON.stringify({
          baseStrategyId: v11StratId,
          title: expTitle,
          hypothesisChange: expHypothesis,
          proposedParams: { fastMa: expFastMa, slowMa: expSlowMa, atrMultSl: 1.5, rrRatio: 2.2 },
        }),
      });
      setExpTitle('');
      setExpHypothesis('');
      setMsg(`تم إنشاء تجربة معزولة (${created.id}) دون تعديل الاستراتيجية الأصلية.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء التجربة');
    } finally {
      setBusy(false);
    }
  };

  const handleRunExperiment = async (expId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ status: string; comparison_summary: string }>(`/api/mgr2/experiments/${expId}/run`, {
        method: 'POST',
        body: JSON.stringify({ timeframe: evalTf, allowDemoData: true }),
      });
      setMsg(`نتيجة التجربة (${res.status}): ${res.comparison_summary}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل التجربة');
    } finally {
      setBusy(false);
    }
  };

  const handleRevertExperiment = async (expId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/mgr2/experiments/${expId}/revert`, { method: 'POST' });
      setMsg(`تم الرجوع عن التجربة ${expId} والإبقاء على النسخة الأصلية.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل الرجوع عن التجربة');
    } finally {
      setBusy(false);
    }
  };

  const handleRollbackVersion = async (strategyId: string, versionNumber: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ restoredVersion: string }>(`/api/mgr2/strategies/${strategyId}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ targetVersionNumber: versionNumber }),
      });
      setMsg(`تم الرجوع الفعلي للاستراتيجية ${strategyId} إلى الإصدار ${res.restoredVersion} مع حفظ السجل التاريخي.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل الرجوع للإصدار السابق');
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceGate = async (strategyId: string, gate: 'MGR003_RISK' | 'MGR004_QUALITY' | 'CEO001_APPROVAL') => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/mgr2/strategies/${strategyId}/approval-gate`, {
        method: 'POST',
        body: JSON.stringify({ gate, decision: 'APPROVED' }),
      });
      setMsg(`تم تحديث بوابة الاعتماد (${gate}) للاستراتيجية ${strategyId}.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'مرفوض وفق قواعد الحوكمة والصلاحيات');
    } finally {
      setBusy(false);
    }
  };

  const currentLadderIdx = state ? LADDER_STEPS.indexOf(state.directorStatus.ladderState as (typeof LADDER_STEPS)[number]) : 0;

  return (
    <div className="space-y-6">
      {/* Header + 5-Stage Honest Progression Ladder */}
      <header className="luxury-surface rounded-2xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#9298A5]">
              <Layers className="h-4 w-4 text-[#D4AF37]" />
              <span className="font-en font-bold text-[#F4D675]">MGR-002 STRATEGY COMMAND CENTER</span>
              <span aria-hidden="true">·</span>
              <span className="font-en">XAUUSD (H4 / H1 / M15)</span>
              <span aria-hidden="true">·</span>
              <span>تنسيق مباشر مع MGR-001 وتحت سلطة CEO-001</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">مدير الاستراتيجيات والفرص — MGR-002</h1>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#9298A5]">
              منظومة استراتيجية كمية تحول استخبارات الذهب إلى استراتيجيات مكتوبة ومختبرة خارج العينة ومقارنة بالأرقام الفعلية، دون تغيير حدود رأس المال أو تجاوز MGR-003 أو تنفيذ تداول حقيقي.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleEvaluateOpportunity}
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-60"
            >
              <Radar className="h-4 w-4" />
              <span>فحص فرصة الآن</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleRunTests}
              className="inline-flex items-center gap-2 rounded-lg border border-[#D4AF37]/50 bg-[#151922] px-4 py-2.5 text-xs font-semibold text-[#F4D675] hover:border-[#F4D675] disabled:opacity-60"
            >
              <Play className="h-4 w-4" />
              <span>اختبارات القبول ({state?.summaryCounts.totalTests ?? 28})</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleApproveMgr2}
              className="inline-flex items-center gap-2 rounded-lg border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-2.5 text-xs font-semibold text-[#20B486] hover:bg-[#20B486]/20 disabled:opacity-60"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>اعتماد مستقل</span>
            </button>
          </div>
        </div>

        {/* 5-Stage Ladder: DESIGNED -> IMPLEMENTED -> CONNECTED -> TESTED -> APPROVED */}
        <div className="mt-6 grid grid-cols-2 gap-3 border-t border-[#292E38] pt-5 sm:grid-cols-5">
          {LADDER_STEPS.map((step, idx) => {
            const reached = idx <= currentLadderIdx;
            return (
              <div key={step} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                <div className="font-en text-[11px] font-bold text-[#9298A5]">{step}</div>
                <div className={`font-en mt-1 text-xs font-bold ${reached ? 'text-[#20B486]' : 'text-[#9298A5]'}`}>
                  {reached ? 'VERIFIED' : 'PENDING'}
                </div>
              </div>
            );
          })}
        </div>
      </header>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-3 text-xs text-[#F4D675]">{msg}</div>}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[#292E38] bg-[#11141B] p-1.5">
        {[
          { id: 'overview', label: 'لوحة القيادة والمقاييس الثمانية', icon: Layers },
          { id: 'intelligence', label: 'الذكاء الاستراتيجي V1.1 (الاختيار · التكاليف · المتانة · الإصدارات)', icon: Activity },
          { id: 'protocol', label: 'بروتوكول الـ 12 مرحلة والمقارنة والتحسين', icon: GitCompare },
          { id: 'engines', label: 'الفرص والمحركات الـ 24 والوحدات الـ 15', icon: Cpu },
          { id: 'governance', label: `التقارير والتعاون والاختبارات (${state?.summaryCounts.totalTests ?? 28})`, icon: ClipboardCheck },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as Mgr2Tab)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                active ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {loading && !state ? (
        <div className="h-64 animate-pulse rounded-2xl bg-[#11141B]" />
      ) : (
        <>
          {/* TAB 1: Strategy Command Center 13 Items + 8 Metrics */}
          {activeTab === 'overview' && state && (
            <div className="space-y-6">
              {/* Items 1..6 Counters */}
              <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">
                {[
                  ['حالة المدير', state.directorStatus.ladderState],
                  ['المسجلة فعلياً', state.summaryCounts.totalRegistered],
                  ['قيد التطوير', state.summaryCounts.inDevelopment],
                  ['المختبرة', state.summaryCounts.testedCount],
                  ['المعتمدة', state.summaryCounts.approvedCount],
                  ['المتوقفة', state.summaryCounts.haltedCount],
                ].map(([label, val]) => (
                  <div key={String(label)} className="luxury-surface rounded-xl p-4">
                    <div className="text-[11px] text-[#9298A5]">{label}</div>
                    <div className="font-mono-num mt-1 text-lg font-bold text-[#F4D675]">{val}</div>
                  </div>
                ))}
              </div>

              {/* Best Performing & Current Market Regime */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="text-base font-bold text-[#F5F5F5]">7. أفضل الاستراتيجيات أداءً وفق بيانات موثقة</h2>
                  {state.bestPerformingStrategies.length === 0 ? (
                    <p className="mt-4 text-xs text-[#9298A5]">
                      لا توجد استراتيجيات مصنفة كأفضل أداء بعد — يجب تشغيل اختبارات Backtest وOOS حقيقية أولاً.
                    </p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {state.bestPerformingStrategies.map((s) => (
                        <div key={s.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                          <div className="flex items-center justify-between font-bold text-[#F4D675]">
                            <span className="font-en">{s.code}</span>
                            <span className="font-mono-num">PF: {s.metrics.profitFactor}</span>
                          </div>
                          <div className="mt-1 text-[#F5F5F5]">{s.name}</div>
                          <div className="mt-1 text-[11px] text-[#9298A5]">
                            Win Rate: {s.metrics.winRate}% · MaxDD: {s.metrics.maxDrawdown}% · Expectancy: {s.metrics.expectedValue} · Trades: {s.metrics.totalTrades}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="text-base font-bold text-[#F5F5F5]">حالة السوق الاستراتيجية وكشف الإشارات الكاذبة (STR-12 / STR-17)</h2>
                  <div className="mt-3 rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                    <div className="text-[#9298A5]">تصنيف السوق الحالي (M15):</div>
                    <div className="mt-1 text-lg font-bold text-[#F4D675]">{state.directorStatus.regimeSnapshot.regime}</div>
                    {state.directorStatus.regimeSnapshot.falseSignalFlags.length > 0 && (
                      <ul className="mt-3 space-y-1 border-t border-[#292E38] pt-2 text-[11px] text-[#E34D59]">
                        {state.directorStatus.regimeSnapshot.falseSignalFlags.map((f, i) => (
                          <li key={i}>• {f}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              </div>

              {/* 8-Metric Performance Table & Backtest Ledger */}
              <section className="luxury-surface rounded-2xl p-6">
                <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">6 & 10. جدول الأداء الكمي (8 مقاييس حقيقية)</h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-[#292E38] text-[#9298A5]">
                      <tr>
                        <th className="py-2 pl-3">الاستراتيجية</th>
                        <th className="py-2 pl-3">Win Rate</th>
                        <th className="py-2 pl-3">Profit Factor</th>
                        <th className="py-2 pl-3">Expected Value</th>
                        <th className="py-2 pl-3">Max Drawdown</th>
                        <th className="py-2 pl-3">R:R</th>
                        <th className="py-2 pl-3">Trades</th>
                        <th className="py-2">الاستقرار والبيئة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {state.strategies.map((s) => (
                        <tr key={s.id}>
                          <td className="py-2.5 pl-3">
                            <div className="font-en font-bold text-[#F4D675]">{s.code}</div>
                            <div className="text-[11px] text-[#9298A5]">{s.name}</div>
                          </td>
                          <td className="font-mono-num py-2.5 pl-3">{s.metrics.winRate !== null ? `${s.metrics.winRate}%` : 'NOT_RUN'}</td>
                          <td className="font-mono-num py-2.5 pl-3">{s.metrics.profitFactor ?? 'NOT_RUN'}</td>
                          <td className="font-mono-num py-2.5 pl-3">{s.metrics.expectedValue ?? 'NOT_RUN'}</td>
                          <td className="font-mono-num py-2.5 pl-3">{s.metrics.maxDrawdown !== null ? `${s.metrics.maxDrawdown}%` : 'NOT_RUN'}</td>
                          <td className="font-mono-num py-2.5 pl-3">{s.metrics.riskToReward ?? 'NOT_RUN'}</td>
                          <td className="font-mono-num py-2.5 pl-3">{s.metrics.totalTrades}</td>
                          <td className="py-2.5 text-[11px] text-[#9298A5]">{s.metrics.performanceStability} · {s.metrics.regimeBreakdown}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Pending Tasks (Item 11) + Decisions (Item 12) + Verifiable Sources */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">11 & 12. المهام المعلقة وسجل القرارات</h2>
                  <div className="space-y-3 text-xs">
                    <div className="font-semibold text-[#F4D675]">مهام MGR-002 المعلقة ({state.pendingTasks.length})</div>
                    {state.pendingTasks.length === 0 ? (
                      <p className="text-[#9298A5]">لا توجد مهام معلقة مسندة إلى MGR-002.</p>
                    ) : (
                      state.pendingTasks.map((t) => (
                        <div key={t.id} className="flex items-center justify-between border-b border-[#292E38] pb-2">
                          <span>{t.title}</span>
                          <span className="font-en text-[#F2A93B]">{t.status}</span>
                        </div>
                      ))
                    )}
                    <div className="pt-2 font-semibold text-[#F4D675]">أحدث القرارات المؤسسية ({state.recentDecisions.length})</div>
                    {state.recentDecisions.length === 0 ? (
                      <p className="text-[#9298A5]">لا توجد قرارات تنفيذية مسجلة بعد.</p>
                    ) : (
                      state.recentDecisions.slice(0, 5).map((d) => (
                        <div key={d.id} className="flex items-center justify-between border-b border-[#292E38] pb-2">
                          <span>{d.title}</span>
                          <span className="font-en text-[#20B486]">{d.decision_type}</span>
                        </div>
                      ))
                    )}
                  </div>
                </section>

                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">مصادر المعرفة والبيانات القابلة للتحقق</h2>
                  <div className="space-y-2.5 text-xs">
                    {state.knowledgeSources.map((ks) => (
                      <div key={ks.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#F5F5F5]">{ks.source_name}</span>
                          <span className={`font-en font-bold ${ks.connected ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                            {ks.connected ? 'CONNECTED' : 'NOT_CONNECTED'}
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-[#9298A5]">{ks.notes}</div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* TAB 1.5: V1.1 STRATEGY INTELLIGENCE DASHBOARD */}
          {activeTab === 'intelligence' && state && state.v11Intelligence && (
            <div className="space-y-6">
              {/* Control Bar */}
              <section className="luxury-surface rounded-2xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-bold text-[#F5F5F5]">مركز الذكاء الاستراتيجي V1.1</h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#9298A5]">
                      <span>المصدر: {state.v11Intelligence.source}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">آخر تحديث: {state.v11Intelligence.lastUpdated.slice(0, 19).replace('T', ' ')}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select value={v11StratId} onChange={(e) => setV11StratId(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                      {state.strategies.map((s) => (
                        <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                      ))}
                    </select>
                    <select value={costAccountType} onChange={(e) => setCostAccountType(e.target.value as 'CENT_DEMO' | 'STANDARD' | 'ECN' | 'RAW_SPREAD')} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                      <option value="CENT_DEMO">CENT_DEMO</option>
                      <option value="STANDARD">STANDARD</option>
                      <option value="ECN">ECN</option>
                      <option value="RAW_SPREAD">RAW_SPREAD</option>
                    </select>
                    <button type="button" disabled={busy} onClick={handleAuditDataQuality} className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675]">
                      فحص جودة البيانات (STR-22)
                    </button>
                    <button type="button" disabled={busy} onClick={handleEvaluateCosts} className="rounded-lg border border-[#D4AF37]/50 bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675]">
                      حساب Gross مقابل Net (STR-21)
                    </button>
                    <button type="button" disabled={busy} onClick={handleRunRobustness} className="rounded-lg bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D]">
                      اختبار المتانة الشامل (STR-23)
                    </button>
                  </div>
                </div>

                {/* Intelligent Selection Summary (STR-19) */}
                <div className="mt-5 grid grid-cols-1 gap-3 border-t border-[#292E38] pt-4 md:grid-cols-4 text-xs">
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                    <div className="text-[#9298A5]">قرار الاختيار الذكي (STR-19)</div>
                    <div className="mt-1 font-bold text-[#F4D675]">{state.v11Intelligence.selection.selectionVerdict}</div>
                    <div className="mt-1 text-[11px] text-[#9298A5]">السوق: {state.v11Intelligence.selection.currentMarketRegime}</div>
                  </div>
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                    <div className="font-en text-[#9298A5]">BEST HISTORICAL STRATEGY</div>
                    <div className="mt-1 font-bold text-[#F5F5F5]">{state.v11Intelligence.selection.bestHistorical?.code ?? 'INSUFFICIENT_EVIDENCE'}</div>
                  </div>
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                    <div className="font-en text-[#9298A5]">BEST CURRENT MARKET-FIT</div>
                    <div className="mt-1 font-bold text-[#20B486]">{state.v11Intelligence.selection.bestCurrentMarketFit?.code ?? 'NONE_QUALIFIED'}</div>
                  </div>
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                    <div className="font-en text-[#9298A5]">BEST ROBUST / NOT SUITABLE</div>
                    <div className="mt-1 font-bold text-[#F5F5F5]">
                      {state.v11Intelligence.selection.bestRobust?.code ?? 'NONE'} · غير صالحة: {state.v11Intelligence.selection.notSuitableCount}
                    </div>
                  </div>
                </div>
              </section>

              {/* 1. Ranked Strategies by Evidence Quality + Acceptance/Rejection Reasons */}
              <section className="luxury-surface rounded-2xl p-6">
                <h3 className="mb-3 text-base font-bold text-[#F5F5F5]">ترتيب الاستراتيجيات حسب جودة الأدلة وأسباب القبول والرفض</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-[#292E38] text-[#9298A5]">
                      <tr>
                        <th className="py-2 pl-3">الاستراتيجية</th>
                        <th className="py-2 pl-3">التصنيف (STR-19)</th>
                        <th className="py-2 pl-3">جودة الأدلة</th>
                        <th className="py-2 pl-3">صافي التكاليف</th>
                        <th className="py-2 pl-3">المتانة</th>
                        <th className="py-2 pl-3">الأسباب</th>
                        <th className="py-2">التحديث والمصدر</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {state.v11Intelligence.selection.rankedStrategies.map((r) => (
                        <tr key={r.strategyId} className="align-top">
                          <td className="py-2.5 pl-3">
                            <div className="font-en font-bold text-[#F4D675]">{r.code}</div>
                            <div className="text-[11px] text-[#9298A5]">{r.name}</div>
                          </td>
                          <td className={`font-en py-2.5 pl-3 font-bold ${badgeColor(r.classification)}`}>{r.classification}</td>
                          <td className="font-mono-num py-2.5 pl-3 text-[#F5F5F5]">{r.evidenceQualityScore}/100</td>
                          <td className="font-mono-num py-2.5 pl-3">{r.netProfitAfterCosts !== null ? `$${r.netProfitAfterCosts}` : 'NOT_RUN'}</td>
                          <td className="font-mono-num py-2.5 pl-3">{r.robustnessScore !== null ? `${r.robustnessScore}/100` : 'NOT_RUN'}</td>
                          <td className="py-2.5 pl-3 text-[11px] text-[#9298A5]">{r.reasons.length ? r.reasons.join(' · ') : 'مستوفية للمعايير المختبرة'}</td>
                          <td className="py-2.5 text-[11px] text-[#9298A5]">
                            <div>{r.lastUpdated.slice(0, 19).replace('T', ' ')}</div>
                            <div className="font-en">{r.source}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* 2. Gross vs Net Performance & Trading Costs + Data Quality Audits */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="luxury-surface rounded-2xl p-6">
                  <h3 className="mb-3 text-base font-bold text-[#F5F5F5]">مقارنة الأداء الإجمالي والصافي وتكاليف التداول (STR-21)</h3>
                  {state.v11Intelligence.costEvaluations.length === 0 ? (
                    <p className="text-xs text-[#9298A5]">لم تُجرَ تقييمات تكلفة حقيقية بعد — اضغط "حساب Gross مقابل Net" أعلاه.</p>
                  ) : (
                    <div className="space-y-3 text-xs">
                      {state.v11Intelligence.costEvaluations.slice(0, 5).map((c) => (
                        <div key={c.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-en font-bold text-[#F4D675]">{c.strategy_id} · {c.account_type}</span>
                            <span className="font-mono-num text-[11px] text-[#9298A5]">{c.created_at.slice(0, 19).replace('T', ' ')}</span>
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-2 font-mono-num">
                            <div>Gross: <span className="text-[#F5F5F5]">${c.gross_profit}</span></div>
                            <div>Costs: <span className="text-[#E34D59]">-${c.total_costs}</span></div>
                            <div>Net: <span className={c.net_profit > 0 ? 'text-[#20B486]' : 'text-[#E34D59]'}>${c.net_profit}</span></div>
                          </div>
                          <div className="mt-1.5 text-[11px] text-[#9298A5]">
                            Spread: {c.spread_pips} · Comm: ${c.commission_per_lot} · Slip: {c.slippage_pips} · Swap: ${c.swap_per_night} · {c.disclosure_note}
                          </div>
                          {c.turns_negative_after_costs === 1 && (
                            <div className="mt-1 text-[11px] font-bold text-[#E34D59]">مرفوضة للاعتماد: رابحة قبل التكاليف وخاسرة بعد التكاليف.</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="luxury-surface rounded-2xl p-6">
                  <h3 className="mb-3 text-base font-bold text-[#F5F5F5]">تقارير جودة وسلامة البيانات (STR-22)</h3>
                  {state.v11Intelligence.dataQualityAudits.length === 0 ? (
                    <p className="text-xs text-[#9298A5]">لم تُجرَ تدقيقات جودة بيانات بعد — اضغط "فحص جودة البيانات" أعلاه.</p>
                  ) : (
                    <div className="space-y-3 text-xs">
                      {state.v11Intelligence.dataQualityAudits.slice(0, 5).map((dq) => (
                        <div key={dq.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5">
                          <div className="flex items-center justify-between">
                            <span className="font-en font-bold text-[#F4D675]">{dq.timeframe} · {dq.data_source}</span>
                            <span className={`font-en font-bold ${dq.suitability_status === 'SUITABLE' ? 'text-[#20B486]' : dq.suitability_status === 'BLOCKED_UNRELIABLE' ? 'text-[#E34D59]' : 'text-[#F2A93B]'}`}>
                              {dq.suitability_status}
                            </span>
                          </div>
                          <div className="mt-1.5 font-mono-num text-[11px] text-[#9298A5]">
                            Bars: {dq.total_bars} · Gaps: {dq.missing_gaps} · Spikes: {dq.abnormal_spikes} · Dups: {dq.duplicate_count} · OutOfOrder: {dq.out_of_order_count}
                          </div>
                          <div className="mt-1 text-[11px] text-[#9298A5]">توقيت التدقيق: {dq.audited_at.slice(0, 19).replace('T', ' ')}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {/* 3. OOS, Parameter Sensitivity, Market Regime & Monte Carlo (STR-23) */}
              <section className="luxury-surface rounded-2xl p-6">
                <h3 className="mb-3 text-base font-bold text-[#F5F5F5]">نتائج المتانة وحساسية الإعدادات والأداء حسب حالة السوق وخارج العينة (STR-23)</h3>
                {state.v11Intelligence.robustnessRuns.length === 0 ? (
                  <p className="text-xs text-[#9298A5]">لم تُنفذ اختبارات المتانة الشاملة بعد — تأكد من توفر الشموع ثم اضغط "اختبار المتانة الشامل".</p>
                ) : (
                  <div className="space-y-4 text-xs">
                    {state.v11Intelligence.robustnessRuns.slice(0, 3).map((rb) => {
                      const sens = (() => { try { return JSON.parse(rb.parameter_sensitivity_json) as Array<{ variant: string; netProfit: number; profitFactor: number; stable: boolean }>; } catch { return []; } })();
                      const reg = (() => { try { return JSON.parse(rb.regime_performance_json) as { highVolatility: { trades: number; netProfit: number }; normalOrCalm: { trades: number; netProfit: number } }; } catch { return null; } })();
                      const mc = (() => { try { return JSON.parse(rb.monte_carlo_json) as { status: string; worstDrawdown95Pct: number | null; positivePathRatePct: number | null }; } catch { return null; } })();
                      const oos = (() => { try { return JSON.parse(rb.oos_result_json) as { inSamplePf: number; oosPf: number; oosNetProfit: number }; } catch { return null; } })();
                      return (
                        <div key={rb.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-en font-bold text-[#F4D675]">{rb.strategy_id} · {rb.timeframe} · {rb.data_source}</span>
                            <span className="font-mono-num text-[#F5F5F5]">Robustness: {rb.robustness_score}/100 · {rb.overfitting_risk}</span>
                          </div>
                          {oos && (
                            <div className="font-mono-num text-[11px] text-[#9298A5]">
                              OOS: InSample PF={oos.inSamplePf} · OOS PF={oos.oosPf} · OOS Net=${oos.oosNetProfit}
                              {reg ? ` | Regime HighVol=$${reg.highVolatility.netProfit} (${reg.highVolatility.trades}) · Normal=$${reg.normalOrCalm.netProfit} (${reg.normalOrCalm.trades})` : ''}
                              {mc ? ` | MonteCarlo (${mc.status}): DD95=${mc.worstDrawdown95Pct ?? 'N/A'}% · PosRate=${mc.positivePathRatePct ?? 'N/A'}%` : ''}
                            </div>
                          )}
                          {sens.length > 0 && (
                            <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-5">
                              {sens.map((sv) => (
                                <div key={sv.variant} className="rounded-lg border border-[#292E38] bg-[#11141B] p-2 text-[11px]">
                                  <div className="font-en text-[#9298A5]">{sv.variant}</div>
                                  <div className="font-mono-num font-bold text-[#F5F5F5]">PF {sv.profitFactor} · ${sv.netProfit}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 4. Continuous Experimentation Engine (STR-20) & Version Control + Rollback (STR-24) */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="luxury-surface rounded-2xl p-6 space-y-4">
                  <h3 className="text-base font-bold text-[#F5F5F5]">سجل التجارب المستمرة (معزولة عن المعتمد — STR-20)</h3>
                  <form onSubmit={handleCreateExperiment} className="grid grid-cols-1 gap-2 rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-xs sm:grid-cols-2">
                    <input required placeholder="عنوان التجربة" value={expTitle} onChange={(e) => setExpTitle(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]" />
                    <input required placeholder="فرضية التحسين" value={expHypothesis} onChange={(e) => setExpHypothesis(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]" />
                    <input type="number" value={expFastMa} onChange={(e) => setExpFastMa(Number(e.target.value))} placeholder="Fast MA" className="font-mono-num rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]" />
                    <input type="number" value={expSlowMa} onChange={(e) => setExpSlowMa(Number(e.target.value))} placeholder="Slow MA" className="font-mono-num rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]" />
                    <button type="submit" disabled={busy} className="rounded-lg bg-[#D4AF37] px-3 py-2 font-bold text-[#08090D] sm:col-span-2">
                      إنشاء تجربة معزولة
                    </button>
                  </form>
                  <div className="space-y-2 text-xs">
                    {state.v11Intelligence.experiments.map((ex) => (
                      <div key={ex.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-[#F4D675]">{ex.title} ({ex.base_strategy_id})</span>
                          <span className="font-en text-[11px] font-bold text-[#9298A5]">{ex.status}</span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#9298A5]">{ex.comparison_summary}</p>
                        <div className="mt-2 flex gap-2">
                          <button type="button" disabled={busy} onClick={() => handleRunExperiment(ex.id)} className="rounded-md border border-[#D4AF37]/40 px-2.5 py-1 text-[11px] text-[#F4D675]">
                            اختبار ومقارنة بالأصل
                          </button>
                          <button type="button" disabled={busy} onClick={() => handleRevertExperiment(ex.id)} className="rounded-md border border-[#292E38] px-2.5 py-1 text-[11px] text-[#9298A5]">
                            رجوع للأصل
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="luxury-surface rounded-2xl p-6 space-y-4">
                  <h3 className="text-base font-bold text-[#F5F5F5]">سجل إصدارات الاستراتيجيات والرجوع لإصدار سابق (STR-24)</h3>
                  <div className="space-y-2 text-xs max-h-96 overflow-y-auto">
                    {state.v11Intelligence.versionHistory.map((v) => (
                      <div key={v.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-en font-bold text-[#F4D675]">{v.strategy_id} · v{v.version_number}</span>
                          <span className="font-mono-num text-[11px] text-[#9298A5]">{v.creation_date.slice(0, 19).replace('T', ' ')}</span>
                        </div>
                        <div className="mt-1 text-[#F5F5F5]">{v.development_history}</div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-[#9298A5]">
                          <span>الحالة: {v.current_status} · الاعتماد: {v.approval_status}</span>
                          {!v.version_number.includes('ROLLBACK') && (
                            <button type="button" disabled={busy} onClick={() => handleRollbackVersion(v.strategy_id, v.version_number)} className="inline-flex items-center gap-1 rounded-md border border-[#292E38] px-2 py-1 text-[#F4D675] hover:border-[#D4AF37]">
                              <RotateCcw className="h-3 w-3" />
                              <span>رجوع لهذا الإصدار</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              {/* 5. Strategies Needing Review & 8-Stage Strategy Approval Gate */}
              <section className="luxury-surface rounded-2xl p-6">
                <h3 className="mb-3 text-base font-bold text-[#F5F5F5]">بوابة الاعتماد ذات المراحل الـ 8 والاستراتيجيات التي تحتاج إلى مراجعة</h3>
                <div className="space-y-3 text-xs">
                  {state.v11Intelligence.strategiesNeedingReview.map((sr) => {
                    const gate = state.v11Intelligence?.approvalGates.find((g) => g.strategy_id === sr.strategyId);
                    return (
                      <div key={sr.strategyId} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-en font-bold text-[#F4D675]">{sr.code}</span>
                            <span className="mx-2 text-[#9298A5]">·</span>
                            <span className="text-[#F5F5F5]">{sr.name}</span>
                          </div>
                          <span className="font-en font-bold text-[#F2A93B]">المرحلة الحالية: {sr.currentGate}</span>
                        </div>
                        {gate && (
                          <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4 text-[#9298A5]">
                            <div>1-2. التطوير والباكتست: {gate.historical_testing_done ? 'PASS' : 'PENDING'}</div>
                            <div>3-5. OOS والتكاليف والمتانة: {gate.oos_validation_done && gate.realistic_cost_done && gate.robustness_testing_done ? 'PASS' : 'PENDING'}</div>
                            <div>6-7. MGR-003 / MGR-004: {gate.mgr003_risk_review_status} / {gate.mgr004_quality_review_status}</div>
                            <div>8. CEO-001 / Demo: {gate.ceo_approval_status} / {gate.demo_trading_eligible ? 'ELIGIBLE' : 'LOCKED'}</div>
                          </div>
                        )}
                        <div className="text-[11px] text-[#E34D59]">أسباب التعليق/المراجعة: {sr.blockingReasons.join(' · ')}</div>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button type="button" disabled={busy} onClick={() => handleAdvanceGate(sr.strategyId, 'MGR003_RISK')} className="rounded-md border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F5F5F5]">
                            مراجعة MGR-003 (المخاطر)
                          </button>
                          <button type="button" disabled={busy} onClick={() => handleAdvanceGate(sr.strategyId, 'MGR004_QUALITY')} className="rounded-md border border-[#292E38] bg-[#151922] px-2.5 py-1 text-[11px] text-[#F5F5F5]">
                            مراجعة MGR-004 (الجودة)
                          </button>
                          <button type="button" disabled={busy} onClick={() => handleAdvanceGate(sr.strategyId, 'CEO001_APPROVAL')} className="rounded-md border border-[#20B486]/40 bg-[#20B486]/10 px-2.5 py-1 text-[11px] text-[#20B486]">
                            اعتماد CEO-001 النهائي
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {/* TAB 2: 12-Stage Protocol, Create Strategy, Anti-Overfit Validation & Side-by-Side Comparison */}
          {activeTab === 'protocol' && state && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-bold text-[#F5F5F5]">بروتوكول تطوير الاستراتيجيات (12 مرحلة) والتحقق من المتانة</h2>
                <button
                  type="button"
                  onClick={() => setShowCreate((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
                >
                  <Plus className="h-4 w-4" />
                  <span>تطوير استراتيجية جديدة (STR-06)</span>
                </button>
              </div>

              {showCreate && (
                <form onSubmit={handleCreateStrategy} className="luxury-surface grid grid-cols-1 gap-3 rounded-2xl p-6 md:grid-cols-2">
                  <input required placeholder="اسم الاستراتيجية" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <input required dir="ltr" placeholder="Code (e.g. XAU-MTF-PULLBACK)" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <select value={form.timeframe} onChange={(e) => setForm({ ...form, timeframe: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                    <option value="M15">M15 (الأساسي للفرص)</option>
                    <option value="H1">H1 (التأكيد)</option>
                    <option value="H4">H4 (السياق)</option>
                  </select>
                  <input required placeholder="ظروف السوق المناسبة (مثال: اتجاه صاعد)" value={form.marketRegime} onChange={(e) => setForm({ ...form, marketRegime: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <textarea required rows={2} placeholder="1. الفكرة والفرضية القابلة للاختبار" value={form.hypothesis} onChange={(e) => setForm({ ...form, hypothesis: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5] md:col-span-2" />
                  <input required placeholder="3. قواعد الدخول الواضحة" value={form.entryRules} onChange={(e) => setForm({ ...form, entryRules: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <input required placeholder="3. قواعد الخروج الواضحة" value={form.exitRules} onChange={(e) => setForm({ ...form, exitRules: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <input required placeholder="4. شرط إبطال الفكرة التداولية" value={form.invalidationRule} onChange={(e) => setForm({ ...form, invalidationRule: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <input placeholder="شروط عدم التداول" value={form.noTradeConditions} onChange={(e) => setForm({ ...form, noTradeConditions: e.target.value })} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]" />
                  <div className="flex justify-end gap-2 md:col-span-2">
                    <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-[#292E38] px-4 py-2 text-xs text-[#9298A5]">إلغاء</button>
                    <button type="submit" disabled={busy} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">حفظ الاستراتيجية والبروتوكول</button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {state.strategies.map((s) => (
                  <div key={s.id} className="luxury-surface rounded-2xl p-5 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-en text-xs font-bold text-[#F4D675]">{s.code} · {s.id}</div>
                        <h3 className="text-sm font-bold text-[#F5F5F5]">{s.name}</h3>
                      </div>
                      <span className="font-mono-num text-xs text-[#9298A5]">
                        {s.protocol?.completed_stages_count ?? 6} / 12 مرحلة
                      </span>
                    </div>
                    <p className="text-xs text-[#9298A5]">{s.hypothesis}</p>
                    <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-[11px] text-[#9298A5]">
                      <div>خطر الإفراط في الملاءمة: <span className={`font-en font-bold ${badgeColor(s.protocol?.overfitting_risk || '')}`}>{s.protocol?.overfitting_risk || 'NOT_EVALUATED'}</span></div>
                      <div className="mt-1">ملاحظات التحقق: {s.protocol?.validation_notes || 'بانتظار الفحص'}</div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy} onClick={() => handleValidate(s.id)} className="rounded-lg border border-[#D4AF37]/50 px-3 py-1.5 text-xs font-semibold text-[#F4D675]">
                        فحص OOS ومنع Overfitting
                      </button>
                      <button type="button" disabled={busy} onClick={() => handleOptimize(s.id)} className="rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs text-[#F5F5F5]">
                        تحسين محمي OOS (STR-07)
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Multi-Strategy Comparison Tool (STR-08) */}
              <section className="luxury-surface rounded-2xl p-6">
                <h3 className="text-base font-bold text-[#F5F5F5]">مقارنة الاستراتيجيات المستقلة (STR-08)</h3>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <select value={compareA} onChange={(e) => setCompareA(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                    {state.strategies.map((s) => <option key={s.id} value={s.id}>{s.code} ({s.id})</option>)}
                  </select>
                  <span className="text-xs text-[#9298A5]">مقابل</span>
                  <select value={compareB} onChange={(e) => setCompareB(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                    {state.strategies.map((s) => <option key={s.id} value={s.id}>{s.code} ({s.id})</option>)}
                  </select>
                  <button type="button" onClick={handleCompare} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                    قارن الآن
                  </button>
                </div>
                {compareResult && (
                  <div className="mt-4 rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                    <div className="font-bold text-[#F4D675]">النتيجة / الأفضل: {compareResult.winner}</div>
                    <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 text-[#9298A5]">
                      <div>{compareResult.strategyA.meta.code}: PF={compareResult.strategyA.metrics.profitFactor ?? 'NOT_RUN'} · WR={compareResult.strategyA.metrics.winRate ?? 'NOT_RUN'}%</div>
                      <div>{compareResult.strategyB.meta.code}: PF={compareResult.strategyB.metrics.profitFactor ?? 'NOT_RUN'} · WR={compareResult.strategyB.metrics.winRate ?? 'NOT_RUN'}%</div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 3: Opportunity Detection (13 Fields / NO TRADE), 18 Engines & 15 Functional Units */}
          {activeTab === 'engines' && state && (
            <div className="space-y-6">
              <section className="luxury-surface rounded-2xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-[#F5F5F5]">بروتوكول اكتشاف الفرص (13 بنداً أو NO TRADE)</h2>
                    <p className="text-xs text-[#9298A5]">لا يخترع فرصة أبداً عند نقص البيانات أو غياب الشروط.</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select value={evalStratId} onChange={(e) => setEvalStratId(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                      {state.strategies.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                    </select>
                    <select value={evalTf} onChange={(e) => setEvalTf(e.target.value)} className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                      <option value="M15">M15</option>
                      <option value="H1">H1</option>
                      <option value="H4">H4</option>
                    </select>
                    <button type="button" disabled={busy} onClick={handleEvaluateOpportunity} className="rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                      فحص الفرصة
                    </button>
                  </div>
                </div>

                <div className="mt-4 space-y-3">
                  {state.opportunityReports.length === 0 ? (
                    <p className="py-4 text-center text-xs text-[#9298A5]">لم يُنفذ أي فحص فرصة بعد.</p>
                  ) : (
                    state.opportunityReports.slice(0, 5).map((opp) => (
                      <div key={opp.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-[#F4D675]">{opp.id} · {opp.strategy_name} ({opp.timeframe})</span>
                          <span className={`font-bold ${badgeColor(opp.verdict)}`}>{opp.verdict}</span>
                        </div>
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3 text-[#9298A5]">
                          <div>حالة السوق: <span className="text-[#F5F5F5]">{opp.market_state}</span></div>
                          <div>منطقة الدخول: <span className="font-mono-num text-[#F5F5F5]">{opp.entry_zone}</span></div>
                          <div>مستوى الإبطال: <span className="font-mono-num text-[#F5F5F5]">{opp.invalidation_level}</span></div>
                          <div>الجودة: <span className="font-en text-[#F5F5F5]">{opp.data_quality}</span></div>
                          <div>الثقة: <span className="font-mono-num text-[#F5F5F5]">{opp.confidence_score}/100</span></div>
                          <div>R:R: <span className="font-mono-num text-[#F5F5F5]">{opp.risk_reward_ratio ?? 'N/A'}</span></div>
                        </div>
                        {safeJsonArr(opp.rejection_reasons_json).length > 0 && (
                          <div className="mt-2 text-[11px] text-[#E34D59]">
                            أسباب الرفض المحتملة: {safeJsonArr(opp.rejection_reasons_json).join(' · ')}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* 24 Strategic Intelligence Engines */}
              <section className="luxury-surface rounded-2xl p-6">
                <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">محركات الذكاء الاستراتيجي (STR-01 .. STR-24)</h2>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {state.engines.map((eng) => (
                    <div key={eng.engine_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono-num font-bold text-[#F4D675]">{eng.engine_id}</span>
                        <span className={`font-en font-bold ${badgeColor(eng.lifecycle_state)}`}>{eng.lifecycle_state}</span>
                      </div>
                      <div className="mt-1 font-bold text-[#F5F5F5]">{eng.name_ar}</div>
                      <div className="font-en text-[11px] text-[#9298A5]">{eng.name_en}</div>
                      <p className="mt-1 text-[11px] text-[#9298A5]">{eng.purpose}</p>
                      {eng.last_output_summary && <div className="mt-1.5 text-[10px] text-[#20B486]">{eng.last_output_summary}</div>}
                    </div>
                  ))}
                </div>
              </section>

              {/* 15 Functional Workforce Units (Strictly DESIGNED — not physical employees!) */}
              <section className="luxury-surface rounded-2xl p-6">
                <h2 className="mb-1 text-base font-bold text-[#F5F5F5]">الوحدات الوظيفية المقترحة (STR-EMP-001 .. STR-EMP-015)</h2>
                <p className="mb-4 text-xs text-[#F2A93B]">
                  ملاحظة حوكمة إلزامية: هذه وحدات وظيفية مصممة (DESIGNED) بانتظار التأسيس الفعلي المستقل للموظفين — وليست موظفين مكتملين.
                </p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {state.functionalUnits.map((u) => (
                    <div key={u.unit_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono-num font-bold text-[#F4D675]">{u.unit_id}</span>
                        <span className="font-en text-[11px] font-bold text-[#9298A5]">{u.lifecycle_state} · PHYSICAL: NO</span>
                      </div>
                      <div className="mt-1 font-semibold text-[#F5F5F5]">{u.role_title_ar}</div>
                      <div className="text-[11px] text-[#9298A5]">{u.responsibility_ar}</div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: 7 Official Reports, Collaboration & 15 Acceptance Tests */}
          {activeTab === 'governance' && state && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="text-base font-bold text-[#F5F5F5]">نظام التقارير السبعة الرسمي</h2>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <select value={reportType} onChange={(e) => setReportType(e.target.value as (typeof REPORT_TYPES)[number])} className="flex-1 rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]">
                      {REPORT_TYPES.map((rt) => <option key={rt} value={rt}>{rt}</option>)}
                    </select>
                    <button type="button" disabled={busy} onClick={handleGenerateReport} className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                      <FileText className="h-3.5 w-3.5" />
                      <span>توليد التقرير</span>
                    </button>
                  </div>
                  <div className="mt-4 space-y-2 text-xs">
                    {state.reports.map((r) => (
                      <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                        <div>
                          <div className="font-en font-bold text-[#F4D675]">{r.report_type}</div>
                          <div className="text-[#F5F5F5]">{r.summary}</div>
                        </div>
                        <button type="button" disabled={busy} onClick={() => handleCollaborate('CEO-001', r.id)} className="inline-flex items-center gap-1 rounded-lg border border-[#D4AF37]/40 px-2.5 py-1.5 text-[11px] text-[#F4D675]">
                          <Send className="h-3 w-3" />
                          <span>{r.sent_to_ceo ? 'مرسل لـ CEO-001' : 'إرسال لـ CEO-001'}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="luxury-surface rounded-2xl p-6">
                  <h2 className="text-base font-bold text-[#F5F5F5]">التعاون المؤسسي (MGR-001 / MGR-003 / MGR-004 / CEO-001)</h2>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(['MGR-001', 'MGR-003', 'MGR-004', 'CEO-001'] as const).map((peer) => (
                      <button key={peer} type="button" disabled={busy} onClick={() => handleCollaborate(peer)} className="font-en rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37]">
                        تعاون مع {peer}
                      </button>
                    ))}
                  </div>
                  <div className="mt-4 space-y-2 text-xs">
                    {state.collaborationLog.slice(0, 6).map((c) => (
                      <div key={c.id} className="flex items-center justify-between border-b border-[#292E38] pb-2">
                        <div>
                          <div className="font-semibold text-[#F5F5F5]">{c.subject}</div>
                          <div className="font-en text-[11px] text-[#9298A5]">{c.peer_id}</div>
                        </div>
                        <span className={`font-en text-[11px] font-bold ${badgeColor(c.channel_status)}`}>{c.channel_status}</span>
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              {/* Mandatory Acceptance Tests */}
              <section className="luxury-surface rounded-2xl p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-[#F5F5F5]">اختبارات القبول الإلزامية ({state.summaryCounts.totalTests} اختباراً · MGR2-TEST-001 .. {String(state.summaryCounts.totalTests).padStart(3, '0')})</h2>
                    <p className="text-xs text-[#9298A5]">الإجمالي: {state.summaryCounts.passedTests} / {state.summaryCounts.totalTests} PASS</p>
                  </div>
                  <button type="button" disabled={busy} onClick={handleRunTests} className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>تشغيل الاختبارات الآن</span>
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="border-b border-[#292E38] text-[#9298A5]">
                      <tr>
                        <th className="py-2 pl-3">الاختبار</th>
                        <th className="py-2 pl-3">النتيجة المتوقعة</th>
                        <th className="py-2 pl-3">النتيجة الفعلية والدليل</th>
                        <th className="py-2">الحالة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {state.tests.map((t) => (
                        <tr key={t.test_id} className="align-top">
                          <td className="py-2.5 pl-3">
                            <div className="font-mono-num font-bold text-[#F4D675]">{t.test_id}</div>
                            <div className="font-semibold text-[#F5F5F5]">{t.title}</div>
                          </td>
                          <td className="py-2.5 pl-3 text-[#9298A5]">{t.expected_result}</td>
                          <td className="py-2.5 pl-3">
                            <div className="text-[#F5F5F5]">{t.actual_result}</div>
                            <div className="text-[11px] text-[#9298A5]">{t.evidence}</div>
                          </td>
                          <td className={`font-en py-2.5 font-bold ${badgeColor(t.pass_or_fail)}`}>{t.pass_or_fail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
};
