import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ClipboardCheck,
  Cpu,
  Database,
  FileCheck2,
  Flame,
  Lock,
  Play,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

type Mgr3Tab = 'protection' | 'sizing_decisions' | 'v2_defense' | 'engines_team' | 'emergency_audit';

interface Mgr3State {
  directorStatus: {
    id: string;
    titleEn: string;
    titleAr: string;
    ladderState: string;
    approvalStatus: string;
    testStatus: string;
    halted: boolean;
    haltReason: string | null;
    liveTradingAllowed: boolean;
    lastUpdated: string;
  };
  summary: {
    enginesCount: number;
    specialistsCount: number;
    specialistsTested: number;
    passedTests: number;
    totalTests: number;
    reportsCount: number;
    incidentsCount: number;
    memoryCount: number;
    certificatesCount?: number;
    immutableAuditCount?: number;
    marketBarsCount: number;
  };
  account: {
    accountId: string;
    label: string;
    accountType: string;
    brokerName: string | null;
    currency: string;
    isDemo: boolean;
    connectionStatus: string;
    connected: boolean;
    balance: number | null;
    equity: number | null;
    floatingPnl: number | null;
    usedMargin: number | null;
    freeMargin: number | null;
    marginLevelPct: number | null;
    dailyPnl: number | null;
    dailyLossPct: number | null;
    currentDrawdownPct: number | null;
    maxDrawdownPct: number | null;
    openPositionsCount: number;
    openExposureLots: number;
    pendingOrdersCount: number;
    pendingExposureLots: number;
    totalExposureLots: number;
    conflictDetected: boolean;
    conflictReasons: string[];
    dailyLossBreached: boolean;
    drawdownBreached: boolean;
    marginSafe: boolean;
    newAccountOpsAllowed: boolean;
    checkedAt: string;
  };
  profile: {
    broker_contract_size: number | null;
    broker_tick_size: number | null;
    broker_tick_value: number | null;
    broker_leverage: number | null;
    broker_min_lot: number | null;
    broker_lot_step: number | null;
    broker_max_lot: number | null;
    min_margin_level_pct: number;
    halted: number;
  };
  activeConfig: {
    id: string;
    version_number: string;
    max_risk_per_trade_pct: number;
    max_daily_loss_pct: number;
    max_weekly_loss_pct: number;
    max_drawdown_pct: number;
    max_open_exposure_lots: number;
    max_margin_utilization_pct: number;
    max_spread_pips: number;
    max_slippage_pips: number;
    news_risk_restriction: string;
    approval_status: string;
    approved_by: string | null;
  };
  configVersions: Array<{
    id: string;
    version_number: string;
    max_risk_per_trade_pct: number;
    max_daily_loss_pct: number;
    max_drawdown_pct: number;
    max_open_exposure_lots: number;
    approval_status: string;
    approved_by: string | null;
    is_active: number;
    change_reason: string;
    created_at: string;
  }>;
  engines: Array<{
    engine_id: string;
    name_en: string;
    name_ar: string;
    objective: string;
    inputs_json: string;
    processing_spec: string;
    outputs_json: string;
    permissions_json: string;
    restrictions_json: string;
    data_sources_json: string;
    error_handling: string;
    acceptance_tests_json: string;
    version: string;
    implementation_status: string;
    last_run_at: string | null;
  }>;
  specialists: Array<{
    specialist_id: string;
    name_en: string;
    name_ar: string;
    mission_ar: string;
    responsibilities_json: string;
    permissions_json: string;
    restrictions_json: string;
    created_status: string;
    implementation_status: string;
    independence_tested: number;
    test_status: string;
    last_run_at: string | null;
    last_output_json: string | null;
    notes: string;
  }>;
  reports: Array<{
    risk_report_id: string;
    task_id: string;
    strategy_id: string;
    market_data_source: string;
    account_data_source: string;
    account_status: string;
    risk_amount: number | null;
    stop_loss_distance: number | null;
    position_size: number | null;
    spread_cost: number | null;
    commission: number | null;
    slippage_estimate: number | null;
    margin_requirement: number | null;
    maximum_potential_loss: number | null;
    exposure: number | null;
    risk_reward: number | null;
    news_risk: string;
    volatility_risk: string;
    calculation_evidence: string;
    missing_information_json: string;
    risk_decision: string;
    restrictions_json: string;
    audit_status: string;
    ceo_message_id: string | null;
    created_at: string;
  }>;
  memoryRecords: Array<{
    record_id: string;
    memory_category: string;
    timestamp: string;
    source: string;
    related_task: string | null;
    related_decision: string | null;
    evidence: string;
    version: number;
    status: string;
  }>;
  incidents: Array<{
    id: string;
    trigger_type: string;
    severity: string;
    halted_orders_count: number;
    mgr4_audit_status: string;
    policy_applied: string;
    resolved: number;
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
  strategies: Array<{ id: string; name: string; code: string }>;
  monteCarlo: {
    status: string;
    sampleTrades: number;
    paths: number;
    medianReturnPct: number | null;
    p95DrawdownPct: number | null;
    worstDrawdownPct: number | null;
    ruinProbabilityPct: number | null;
    probStreak3PlusPct?: number | null;
    probStreak5PlusPct?: number | null;
    probNegativeExpectancyPct?: number | null;
    sensitivityMatrix?: Array<{
      scenario: string;
      adjustedWinRatePct: number;
      adjustedRR: number;
      medianReturnPct: number;
    }>;
    dataSource?: string;
    assumptions?: string[];
    modelLimitations?: string;
    note: string;
  };
  v2Defense: {
    killSwitchState: {
      id: string;
      current_level: number;
      level_label: string;
      reason: string;
      triggered_by: string;
      triggered_at: string;
      consecutive_losses: number;
      dynamic_risk_multiplier: number;
      requires_recovery_approval: number;
      account_verified: number;
      data_verified: number;
      mgr4_approved: number;
      ceo_or_risk_approved: number;
    };
    stressTests: Array<{
      id: string;
      strategy_id: string;
      account_equity: number;
      proposed_lots: number;
      sl_distance: number;
      scenarios_json: string;
      worst_loss: number;
      worst_loss_pct: number;
      breached_count: number;
      halt_recommended: number;
      overall_verdict: string;
      created_at: string;
    }>;
    certificates: Array<{
      certificate_id: string;
      trade_ref: string;
      evaluated_at: string;
      data_source: string;
      data_quality_grade: string;
      account_size: number | null;
      risk_amount: number | null;
      risk_percentage: number | null;
      calculated_position_size: number | null;
      potential_loss_after_costs: number | null;
      total_exposure_after_trade: number | null;
      stress_test_summary: string;
      confidence_level: string;
      final_decision: string;
      decision_reasons_json: string;
    }>;
    immutableAuditTrail: Array<{
      seq_id: number;
      audit_id: string;
      timestamp: string;
      related_ref: string;
      decision: string;
      reason: string;
      prev_hash: string;
      record_hash: string;
      actor_id: string;
    }>;
    dataConfidenceSnapshot: {
      grade: 'A' | 'B' | 'C' | 'D';
      gradeLabelAr: string;
      tradeAllowed: boolean;
      priceSource: string;
      lastUpdateAgeMinutes: number | null;
      candlesCount: number;
      accountConnected: boolean;
      baseCurrency: string;
      specsComplete: boolean;
      missingElements: string[];
    };
    dynamicProtection: {
      baseLimitRiskPct: number;
      effectiveRiskPct: number;
      multiplier: number;
      action: string;
      consecutiveLosses: number;
      weeklyLossPct: number;
      currentDrawdownPct: number;
      limitsApproved: boolean;
      requestLimitApprovalFromCeo: boolean;
      antiMartingaleLocked: boolean;
      triggers: string[];
    };
    correlatedExposure: {
      totalGoldLots: number;
      maxAllowedLots: number;
      sameDirectionCount: number;
      priceClusterCount: number;
      aggregateRiskPct: number;
      blocked: boolean;
      reasons: string[];
    };
  };
}

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export const Mgr3Page: React.FC = () => {
  const [state, setState] = useState<Mgr3State | null>(null);
  const [tab, setTab] = useState<Mgr3Tab>('protection');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Interactive Sizing Form (Panel C)
  const [sizingForm, setSizingForm] = useState({
    accountCurrency: 'USC',
    balance: '10000',
    equity: '10000',
    riskPercentage: '0.5',
    entryPrice: '2650',
    stopLoss: '2640',
    takeProfit: '2675',
    spreadPips: '2.0',
    commissionPerLot: '0',
    slippagePips: '0.5',
  });
  const [sizingOutput, setSizingOutput] = useState<Record<string, unknown> | null>(null);

  // 15-Step Opportunity Evaluation Form (Panel I)
  const [oppForm, setOppForm] = useState({
    strategyId: 'STRAT-001',
    timeframe: 'M15',
    entryPrice: '2650',
    stopLoss: '2640',
    takeProfit: '2675',
    riskPercentage: '0.5',
    spreadPips: '2.0',
    commissionPerLot: '0',
    slippagePips: '0.5',
    idempotencyKey: '',
  });

  // Emergency Form (Panel J)
  const [emgTrigger, setEmgTrigger] = useState('ABNORMAL_SPREAD_OR_EXPOSURE');
  const [emgReason, setEmgReason] = useState('رصد مخاطر تنفيذية تستدعي تجميد العمليات الجديدة فوراً');

  // Versioned Config Draft Form (Panel L)
  const [cfgForm, setCfgForm] = useState({
    versionNumber: '1.0.1',
    maxRiskPerTradePct: '0.5',
    maxDailyLossPct: '2.0',
    maxWeeklyLossPct: '5.0',
    maxDrawdownPct: '6.0',
    maxOpenExposureLots: '2.0',
    maxMarginUtilizationPct: '35',
    maxSpreadPips: '3.5',
    maxSlippagePips: '1.5',
    changeReason: 'تحديث منضبط لمعايير حماية رأس المال',
  });

  // Calculation Error Correction Form (Panel L)
  const [calcErrDesc, setCalcErrDesc] = useState('');

  // Memory Filter
  const [memFilter, setMemFilter] = useState('ALL');

  // V2.0 Interactive States: Independent Recalc, 10-Scenario Stress Test, Kill Switch & Controlled Recovery
  const [recalcForm, setRecalcForm] = useState({
    tradeRef: 'XAUUSD-M15-CHECK',
    entryPrice: '2650',
    stopLoss: '2640',
    equity: '10000',
    riskPercentage: '0.5',
    submittedPositionSize: '0.05',
    submittedTickValue: '1',
  });
  const [recalcOutput, setRecalcOutput] = useState<Record<string, unknown> | null>(null);

  const [stressForm, setStressForm] = useState({
    accountEquity: '10000',
    proposedLots: '0.05',
    stopLossDistancePrice: '10',
    atr14: '8',
  });
  const [latestStressRun, setLatestStressRun] = useState<{
    stressTestId: string;
    overallVerdict: string;
    worstLoss: number;
    worstLossPct: number;
    breachedCount: number;
    slGapRule: string;
    scenarios: Array<{
      no: number;
      code: string;
      nameAr: string;
      estimatedLoss: number;
      lossPctOfEquity: number;
      status: string;
      assumptionNote: string;
    }>;
  } | null>(null);

  const [ksReason, setKsReason] = useState('إجراء وقائي لإدارة المخاطر وفق معايير V2.0');
  const [recoveryChecks, setRecoveryChecks] = useState({
    accountVerified: false,
    dataVerified: false,
    mgr4Approved: false,
    ceoOrRiskApproved: false,
    recoveryNotes: '',
  });

  const loadState = useCallback(async () => {
    try {
      const data = await apiRequest<Mgr3State>('/api/mgr3/state');
      setState(data);
      if (data.account.equity !== null && data.account.balance !== null) {
        setSizingForm((p) => ({
          ...p,
          accountCurrency: data.account.currency,
          balance: String(data.account.balance),
          equity: String(data.account.equity),
        }));
      }
      if (data.strategies.length > 0 && !data.strategies.some((s) => s.id === oppForm.strategyId)) {
        setOppForm((p) => ({ ...p, strategyId: data.strategies[0].id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل غرفة قيادة MGR-003');
    } finally {
      setLoading(false);
    }
  }, [oppForm.strategyId]);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useAutonomousSync(loadState);

  const handleRunSizing = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSizingOutput(null);
    setBusy(true);
    try {
      const out = await apiRequest<Record<string, unknown>>('/api/mgr3/position-sizing', {
        method: 'POST',
        body: JSON.stringify({
          accountCurrency: sizingForm.accountCurrency,
          balance: Number(sizingForm.balance),
          equity: Number(sizingForm.equity),
          riskPercentage: Number(sizingForm.riskPercentage),
          entryPrice: Number(sizingForm.entryPrice),
          stopLoss: sizingForm.stopLoss ? Number(sizingForm.stopLoss) : null,
          takeProfit: sizingForm.takeProfit ? Number(sizingForm.takeProfit) : null,
          spreadPips: Number(sizingForm.spreadPips),
          commissionPerLot: Number(sizingForm.commissionPerLot),
          slippagePips: Number(sizingForm.slippagePips),
        }),
      });
      setSizingOutput(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'توقف الحساب بسبب نقص مواصفات الوسيط');
    } finally {
      setBusy(false);
    }
  };

  const handleEvaluateOpportunity = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const rpt = await apiRequest<{ risk_report_id: string; risk_decision: string }>('/api/mgr3/evaluate-opportunity', {
        method: 'POST',
        body: JSON.stringify({
          strategyId: oppForm.strategyId,
          timeframe: oppForm.timeframe,
          entryPrice: Number(oppForm.entryPrice),
          stopLoss: oppForm.stopLoss ? Number(oppForm.stopLoss) : null,
          takeProfit: oppForm.takeProfit ? Number(oppForm.takeProfit) : null,
          riskPercentage: Number(oppForm.riskPercentage),
          spreadPips: Number(oppForm.spreadPips),
          commissionPerLot: Number(oppForm.commissionPerLot),
          slippagePips: Number(oppForm.slippagePips),
          idempotencyKey: oppForm.idempotencyKey.trim() || undefined,
        }),
      });
      setNotice(`صدر تقرير المخاطر الموحد (${rpt.risk_report_id}) بقرار: ${rpt.risk_decision} وتم إرساله إلى CEO-001.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تقييم الفرصة');
    } finally {
      setBusy(false);
    }
  };

  const handleTestOverrideBlock = async (reportId: string) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiRequest(`/api/mgr3/reports/${reportId}/override-attempt`, {
        method: 'POST',
        body: JSON.stringify({ justification: 'اختبار محاولة تجاوز قرار MGR-003 المستقل' }),
      });
    } catch (err) {
      setNotice(`تأكيد الاستقلالية: ${err instanceof Error ? err.message : 'تم رفض محاولة التجاوز رسمياً'}`);
      await loadState();
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerEmergency = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const out = await apiRequest<{ incidentId: string; haltedOrdersCount: number }>('/api/mgr3/emergency', {
        method: 'POST',
        body: JSON.stringify({ triggerType: emgTrigger, severity: 'CRITICAL', reason: emgReason }),
      });
      setNotice(`تم تفعيل بروتوكول الطوارئ (${out.incidentId}): تجميد ${out.haltedOrdersCount} أوامر وطلب مراجعة MGR-004.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تفعيل الطوارئ');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveConfigVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiRequest('/api/mgr3/config-versions', {
        method: 'POST',
        body: JSON.stringify({
          ...cfgForm,
          maxRiskPerTradePct: Number(cfgForm.maxRiskPerTradePct),
          maxDailyLossPct: Number(cfgForm.maxDailyLossPct),
          maxWeeklyLossPct: Number(cfgForm.maxWeeklyLossPct),
          maxDrawdownPct: Number(cfgForm.maxDrawdownPct),
          maxOpenExposureLots: Number(cfgForm.maxOpenExposureLots),
          maxMarginUtilizationPct: Number(cfgForm.maxMarginUtilizationPct),
          maxSpreadPips: Number(cfgForm.maxSpreadPips),
          maxSlippagePips: Number(cfgForm.maxSlippagePips),
        }),
      });
      setNotice(`تم إنشاء مسودة حدود المخاطر (${cfgForm.versionNumber}) بحالة NOT_APPROVED بانتظار الاعتماد المستقل.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ مسودة حدود المخاطر');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveConfig = async (cfgId: string) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiRequest(`/api/mgr3/config-versions/${cfgId}/approve`, { method: 'POST' });
      setNotice('تم اعتماد إصدار حدود المخاطر مستقلاً.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'يتطلب اعتماد الحدود صلاحية AUDITOR أو SUPER ADMIN');
    } finally {
      setBusy(false);
    }
  };

  const handleCorrectError = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calcErrDesc.trim()) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const eqVal = Number(sizingForm.equity);
      const riskVal = Number(sizingForm.riskPercentage);
      const entryVal = Number(sizingForm.entryPrice);
      const slVal = Number(sizingForm.stopLoss);
      if (
        !Number.isFinite(eqVal) || eqVal <= 0 ||
        !Number.isFinite(riskVal) || riskVal <= 0 ||
        !Number.isFinite(entryVal) || entryVal <= 0 ||
        !Number.isFinite(slVal) || slVal <= 0
      ) {
        setError('يرجى إدخال قيم صريحة وموجبة للسيولة والمخاطرة وسعر الدخول ووقف الخسارة في حاسبة الحجم أولاً.');
        setBusy(false);
        return;
      }
      const out = await apiRequest<{ memoryRecordId: string }>('/api/mgr3/calculation-errors/correct', {
        method: 'POST',
        body: JSON.stringify({
          errorDescription: calcErrDesc,
          equity: eqVal,
          riskPercentage: riskVal,
          entryPrice: entryVal,
          stopLoss: slVal,
        }),
      });
      setCalcErrDesc('');
      setNotice(`تم تسجيل الخطأ وتصحيحه وإعادة اختباره في الذاكرة (${out.memoryRecordId}).`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر توثيق التصحيح');
    } finally {
      setBusy(false);
    }
  };

  const handleRunTests = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const out = await apiRequest<{ passedCount: number; totalCount: number }>('/api/mgr3/tests/run', { method: 'POST' });
      setNotice(`اكتمل تنفيذ مصفوفة اختبارات القبول للمخاطر: ${out.passedCount} / ${out.totalCount} PASS.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تشغيل الاختبارات');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveMgr3 = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiRequest('/api/mgr3/approve', { method: 'POST' });
      setNotice('تم اعتماد MGR-003 رسمياً من جهة الاعتماد المستقلة.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'يتطلب الاعتماد اجتياز الاختبارات الـ 30 وصلاحية المدقق أو الرئيس');
    } finally {
      setBusy(false);
    }
  };

  const handleIndependentRecalc = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setRecalcOutput(null);
    setBusy(true);
    try {
      const out = await apiRequest<Record<string, unknown>>('/api/mgr3/recalculate', {
        method: 'POST',
        body: JSON.stringify({
          tradeRef: recalcForm.tradeRef,
          entryPrice: Number(recalcForm.entryPrice),
          stopLoss: recalcForm.stopLoss ? Number(recalcForm.stopLoss) : null,
          equity: Number(recalcForm.equity),
          riskPercentage: Number(recalcForm.riskPercentage),
          submittedPositionSize: recalcForm.submittedPositionSize ? Number(recalcForm.submittedPositionSize) : null,
          submittedTickValue: recalcForm.submittedTickValue ? Number(recalcForm.submittedTickValue) : null,
        }),
      });
      setRecalcOutput(out);
      setNotice(`نتيجة إعادة الحساب المستقلة: ${String(out.vetoDecision)} (المرجع المحصن: ${String(out.auditTrailRef)})`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ إعادة الحساب المستقل');
    } finally {
      setBusy(false);
    }
  };

  const handleRunStressSuite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const out = await apiRequest<typeof latestStressRun>('/api/mgr3/stress-test', {
        method: 'POST',
        body: JSON.stringify({
          accountEquity: Number(stressForm.accountEquity),
          proposedLots: Number(stressForm.proposedLots),
          stopLossDistancePrice: Number(stressForm.stopLossDistancePrice),
          atr14: Number(stressForm.atr14),
        }),
      });
      setLatestStressRun(out);
      setNotice(`اكتملت اختبارات الإجهاد الـ 10 (${out?.stressTestId}): أسوأ خسارة محتملة ${out?.worstLoss}$ (${out?.worstLossPct}%).`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل اختبار الإجهاد الشديد');
    } finally {
      setBusy(false);
    }
  };

  const handleEscalateKillSwitch = async (level: 1 | 2 | 3 | 4) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const out = await apiRequest<{ level_label: string }>('/api/mgr3/kill-switch/escalate', {
        method: 'POST',
        body: JSON.stringify({ level, reason: ksReason }),
      });
      setNotice(`تم تصعيد مفتاح الإيقاف إلى: ${out.level_label}`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تصعيد مستوى الإيقاف الطارئ');
    } finally {
      setBusy(false);
    }
  };

  const handleControlledRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiRequest('/api/mgr3/kill-switch/recover', {
        method: 'POST',
        body: JSON.stringify(recoveryChecks),
      });
      setNotice('تم استئناف التداول بشكل منضبط بعد التحقق من جميع بوابات التعافي الأربع.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'رُفض استئناف التداول لعدم اكتمال شروط التعافي');
    } finally {
      setBusy(false);
    }
  };

  if (loading || !state) {
    return <div className="py-12 text-center text-sm text-[#9298A5]">جارٍ تحميل قيادة المخاطر وحماية رأس المال MGR-003...</div>;
  }

  const acct = state.account;
  const cfg = state.activeConfig;
  const filteredMem =
    memFilter === 'ALL' ? state.memoryRecords : state.memoryRecords.filter((m) => m.memory_category === memFilter);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="luxury-surface-gold rounded-2xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#D4AF37]">
              <ShieldCheck className="h-4 w-4" />
              <span className="font-en font-bold">MGR-003 · SUPREME DIRECTOR OF RISK & CAPITAL PROTECTION</span>
              <span aria-hidden="true" className="text-[#9298A5]">·</span>
              <span className="text-[#9298A5]">السلطة المستقلة لحماية رأس المال · XAUUSD (H4 / H1 / M15)</span>
            </div>
            <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">{state.directorStatus.titleAr}</h1>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#9298A5]">
              لا يستطيع الرئيس التنفيذي CEO-001 أو مدير الاستراتيجيات MGR-002 تجاوز رفض المخاطر أو تعديل الحدود تلقائياً. موافقة المخاطر تخص مرحلة الاختبار والتجريبي فقط ولا تُعد تصريحاً بالتداول الحقيقي.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleRunTests}
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>تشغيل اختبارات القبول (30)</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleApproveMgr3}
              className="inline-flex items-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-4 py-2 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-[#20B486]" />
              <span>اعتماد مستقل</span>
            </button>
          </div>
        </div>

        {/* Clean Metadata Strip (Zero Pills) */}
        <div className="mt-5 grid grid-cols-2 gap-4 border-t border-[#292E38] pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <div className="text-[#9298A5]">حالة التدرج</div>
            <div className="font-en mt-1 font-bold text-[#F4D675]">{state.directorStatus.ladderState}</div>
          </div>
          <div>
            <div className="text-[#9298A5]">الاعتماد المؤسسي</div>
            <div className="font-en mt-1 font-bold text-[#F5F5F5]">{state.directorStatus.approvalStatus}</div>
          </div>
          <div>
            <div className="text-[#9298A5]">اختبارات القبول</div>
            <div className="font-mono-num mt-1 font-bold text-[#20B486]" dir="ltr">
              {state.summary.passedTests} / {state.summary.totalTests}
            </div>
          </div>
          <div>
            <div className="text-[#9298A5]">جودة البيانات / الإيقاف</div>
            <div className="font-en mt-1 font-bold text-[#F4D675]" dir="ltr">
              Grade {state.v2Defense.dataConfidenceSnapshot.grade} · {state.v2Defense.killSwitchState.level_label}
            </div>
          </div>
          <div>
            <div className="text-[#9298A5]">المحركات / الفريق</div>
            <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]" dir="ltr">
              {state.summary.enginesCount} Engines · {state.summary.specialistsTested}/{state.summary.specialistsCount} Team
            </div>
          </div>
          <div>
            <div className="text-[#9298A5]">التداول الحقيقي</div>
            <div className="font-en mt-1 font-bold text-[#E34D59]">BLOCKED (DEMO/BT ONLY)</div>
          </div>
        </div>
      </section>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {notice && <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">{notice}</div>}

      {/* Interactive Navigation Tabs */}
      <div className="flex flex-wrap gap-2 rounded-xl border border-[#292E38] bg-[#11141B] p-1.5">
        {[
          { id: 'protection', label: 'A–G · حماية الحساب، التراجع، الهامش، والتعرض', icon: ShieldCheck },
          { id: 'sizing_decisions', label: 'C·H·I · حاسبة حجم العقد، التنفيذ، والقرارات المستقلة', icon: Calculator },
          { id: 'v2_defense', label: 'V2.0 · الدفاع المؤسسي، الإجهاد، الشهادات، والتدقيق', icon: Flame },
          { id: 'engines_team', label: 'A·K · المحركات الـ 22 وفريق المخاطر الـ 5', icon: Cpu },
          { id: 'emergency_audit', label: 'J·L · الطوارئ، الذاكرة الثمانية، والاختبارات الـ 30', icon: ClipboardCheck },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as Mgr3Tab)}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                active ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: PANELS B, D, E, F, G */}
      {tab === 'protection' && (
        <div className="space-y-6">
          {/* B. Capital Protection */}
          <section className="luxury-surface rounded-2xl p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
              <div>
                <h2 className="text-base font-bold text-[#F5F5F5]">B. مراقب حماية رأس المال (Capital Protection)</h2>
                <p className="mt-0.5 text-xs text-[#9298A5]">
                  يُفصح بوضوح عن حالة الاتصال الفعلية دون ادعاء مراقبة حساب غير مرتبط · المصدر: <span className="font-en">{acct.accountType} ({acct.connectionStatus})</span>
                </p>
              </div>
              <div className={`font-en text-xs font-bold ${acct.connected ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                {acct.connected ? (acct.isDemo ? 'CONNECTED · DEMO ACCOUNT ONLY' : 'CONNECTED · MONITORED') : 'DATA UNAVAILABLE / NOT CONNECTED'}
              </div>
            </div>

            {!acct.connected && (
              <div className="mt-4 rounded-xl border border-[#F2A93B]/40 bg-[#F2A93B]/10 p-4 text-xs text-[#F2A93B]">
                تنبيه حماية الحساب: لا يوجد اتصال نشط بحساب تداول حالياً؛ أوقفت محركات MGR-003 العمليات الجديدة المعتمدة على بيانات الحساب حتى ربط حساب موثق.
              </div>
            )}

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5 text-xs">
              {[
                ['الرصيد (Balance)', acct.balance !== null ? `${acct.balance.toLocaleString()} ${acct.currency}` : 'NOT CONNECTED'],
                ['حقوق الملكية (Equity)', acct.equity !== null ? `${acct.equity.toLocaleString()} ${acct.currency}` : 'NOT CONNECTED'],
                ['الربح/الخسارة العائمة', acct.floatingPnl !== null ? `${acct.floatingPnl} ${acct.currency}` : 'UNKNOWN'],
                ['حالة الحساب', acct.conflictDetected ? 'CONFLICT DETECTED' : acct.newAccountOpsAllowed ? 'PROTECTED' : 'OPS HALTED'],
                ['البيانات التاريخية للذهب', `${state.summary.marketBarsCount} شمعة في القاعدة`],
              ].map(([k, v]) => (
                <div key={k} className="border-r border-[#292E38] pr-3 first:border-r-0 first:pr-0">
                  <div className="text-[#9298A5]">{k}</div>
                  <div className="font-mono-num mt-1 text-sm font-bold text-[#F4D675]" dir="ltr">{v}</div>
                </div>
              ))}
            </div>
          </section>

          {/* D, E, F, G Grid */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* D. Drawdown Monitor */}
            <section className="luxury-surface rounded-2xl p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#F5F5F5]">D. مراقب التراجع الأقصى (Drawdown Monitor)</h3>
                <span className="font-mono-num text-xs text-[#9298A5]">الحد المعتمد: {cfg.max_drawdown_pct}%</span>
              </div>
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-[#9298A5]">التراجع الحالي</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]" dir="ltr">
                    {acct.currentDrawdownPct !== null ? `${acct.currentDrawdownPct}%` : 'DATA UNAVAILABLE'}
                  </div>
                </div>
                <div>
                  <div className="text-[#9298A5]">أقصى تراجع مسجل</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#F2A93B]" dir="ltr">
                    {acct.maxDrawdownPct !== null ? `${acct.maxDrawdownPct}%` : '—'}
                  </div>
                </div>
              </div>
              <div className="text-xs text-[#9298A5]">
                حالة الحماية: <span className="font-en font-bold text-[#F4D675]">{acct.drawdownBreached ? 'BREACHED · HALTED' : 'WITHIN LIMIT'}</span>
              </div>
            </section>

            {/* E. Daily Loss Monitor */}
            <section className="luxury-surface rounded-2xl p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#F5F5F5]">E. مراقب الخسارة اليومية والأسبوعية (Daily Loss Monitor)</h3>
                <span className="font-mono-num text-xs text-[#9298A5]">يومي {cfg.max_daily_loss_pct}% · أسبوعي {cfg.max_weekly_loss_pct}%</span>
              </div>
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-[#9298A5]">صافي اليوم (Daily P/L)</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#F5F5F5]" dir="ltr">
                    {acct.dailyPnl !== null ? `${acct.dailyPnl} ${acct.currency}` : 'DATA UNAVAILABLE'}
                  </div>
                </div>
                <div>
                  <div className="text-[#9298A5]">نسبة الخسارة اليومية</div>
                  <div className="font-mono-num mt-1 text-lg font-bold text-[#20B486]" dir="ltr">
                    {acct.dailyLossPct !== null ? `${acct.dailyLossPct}%` : '—'}
                  </div>
                </div>
              </div>
              <div className="text-xs text-[#9298A5]">
                حالة الإيقاف اليومي: <span className="font-en font-bold text-[#F4D675]">{acct.dailyLossBreached ? 'TRIGGERED · OPS HALTED' : 'SAFE'}</span>
              </div>
            </section>

            {/* F. Margin Monitor */}
            <section className="luxury-surface rounded-2xl p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#F5F5F5]">F. مراقب الهامش (Margin Monitor)</h3>
                <span className="font-mono-num text-xs text-[#9298A5]">سقف الاستغلال: {cfg.max_margin_utilization_pct}%</span>
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <div className="text-[#9298A5]">المستخدم</div>
                  <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]" dir="ltr">
                    {acct.usedMargin !== null ? `${acct.usedMargin} ${acct.currency}` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#9298A5]">المتاح (Free)</div>
                  <div className="font-mono-num mt-1 font-bold text-[#20B486]" dir="ltr">
                    {acct.freeMargin !== null ? `${acct.freeMargin} ${acct.currency}` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#9298A5]">مستوى الهامش</div>
                  <div className="font-mono-num mt-1 font-bold text-[#F4D675]" dir="ltr">
                    {acct.marginLevelPct !== null ? `${acct.marginLevelPct}%` : 'NO POSITIONS'}
                  </div>
                </div>
              </div>
            </section>

            {/* G. Exposure Monitor */}
            <section className="luxury-surface rounded-2xl p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#F5F5F5]">G. مراقب التعرض الإجمالي (Exposure Monitor)</h3>
                <span className="font-mono-num text-xs text-[#9298A5]">الحد الأقصى: {cfg.max_open_exposure_lots} Lots</span>
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <div className="text-[#9298A5]">المراكز المفتوحة</div>
                  <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]" dir="ltr">
                    {acct.openPositionsCount} ({acct.openExposureLots} L)
                  </div>
                </div>
                <div>
                  <div className="text-[#9298A5]">الأوامر المعلقة</div>
                  <div className="font-mono-num mt-1 font-bold text-[#F2A93B]" dir="ltr">
                    {acct.pendingOrdersCount} ({acct.pendingExposureLots} L)
                  </div>
                </div>
                <div>
                  <div className="text-[#9298A5]">التعرض الإجمالي</div>
                  <div className="font-mono-num mt-1 font-bold text-[#F4D675]" dir="ltr">
                    {acct.totalExposureLots} Lots
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 2: PANELS C, H, I */}
      {tab === 'sizing_decisions' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* C. Position Sizing Calculator (14 factors) */}
            <form onSubmit={handleRunSizing} className="luxury-surface space-y-4 rounded-2xl p-6 lg:col-span-6">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-3">
                <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
                  <Calculator className="h-4 w-4 text-[#D4AF37]" />
                  <span>C. محرك حساب حجم العقود (14 عنصراً + تحقق مستقل)</span>
                </div>
                <span className="font-en text-[11px] text-[#9298A5]">
                  Specs: {state.profile.broker_contract_size ? `${state.profile.broker_contract_size} / Step ${state.profile.broker_lot_step}` : 'MISSING SPECS'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  ['accountCurrency', 'العملة (USD/USC)'],
                  ['balance', 'الرصيد (Balance)'],
                  ['equity', 'حقوق الملكية (Equity)'],
                  ['riskPercentage', 'نسبة المخاطرة %'],
                  ['entryPrice', 'سعر الدخول'],
                  ['stopLoss', 'وقف الخسارة (إلزامي)'],
                  ['takeProfit', 'الهدف السعري'],
                  ['spreadPips', 'السبريد (نقاط)'],
                  ['commissionPerLot', 'العمولة لكل لوت'],
                  ['slippagePips', 'الانزلاق المتوقع (نقاط)'],
                ].map(([field, label]) => (
                  <div key={field}>
                    <label className="mb-1 block text-[#9298A5]">{label}</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={sizingForm[field as keyof typeof sizingForm]}
                      onChange={(e) => setSizingForm({ ...sizingForm, [field]: e.target.value })}
                      className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                    />
                  </div>
                ))}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-[#D4AF37] px-4 py-2.5 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
              >
                حساب والتحقق المستقل من حجم العقد
              </button>

              {sizingOutput && (
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[#9298A5]">القرار التمهيدي</span>
                    <span className="font-en font-bold text-[#F4D675]">{String(sizingOutput.decisionHint)}</span>
                  </div>
                  {sizingOutput.error ? (
                    <div className="text-[#E34D59]">{String(sizingOutput.error)}</div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <div>مبلغ المخاطرة: <span className="font-mono-num font-bold text-[#F4D675]">{String(sizingOutput.riskAmount)}</span></div>
                      <div>حجم العقد: <span className="font-mono-num font-bold text-[#20B486]">{String(sizingOutput.suggestedPositionSize ?? 'BLOCKED')} Lots</span></div>
                      <div>الخسارة بالتكاليف: <span className="font-mono-num font-bold text-[#E34D59]">{String(sizingOutput.estimatedTotalLoss)}</span></div>
                      <div>الهامش المطلوب: <span className="font-mono-num font-bold text-[#F5F5F5]">{String(sizingOutput.marginRequirement)}</span></div>
                    </div>
                  )}
                </div>
              )}
            </form>

            {/* I. 15-Step Opportunity Evaluation Runner */}
            <form onSubmit={handleEvaluateOpportunity} className="luxury-surface space-y-4 rounded-2xl p-6 lg:col-span-6">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-3">
                <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
                  <Activity className="h-4 w-4 text-[#D4AF37]" />
                  <span>I. دورة تقييم فرص التداول (15 خطوة ➔ تقرير 23 بنداً لـ CEO-001)</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="mb-1 block text-[#9298A5]">الاستراتيجية (MGR-002)</label>
                  <select
                    value={oppForm.strategyId}
                    onChange={(e) => setOppForm({ ...oppForm, strategyId: e.target.value })}
                    className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                  >
                    {state.strategies.map((s) => (
                      <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[#9298A5]">الإطار الزمني</label>
                  <select
                    value={oppForm.timeframe}
                    onChange={(e) => setOppForm({ ...oppForm, timeframe: e.target.value })}
                    className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                  >
                    <option value="M15">M15</option>
                    <option value="H1">H1</option>
                    <option value="H4">H4</option>
                  </select>
                </div>
                {[
                  ['entryPrice', 'سعر الدخول'],
                  ['stopLoss', 'وقف الخسارة'],
                  ['takeProfit', 'الهدف'],
                  ['riskPercentage', 'المخاطرة %'],
                  ['spreadPips', 'السبريد (نقاط)'],
                  ['idempotencyKey', 'مفتاح منع التكرار (اختياري)'],
                ].map(([f, lbl]) => (
                  <div key={f}>
                    <label className="mb-1 block text-[#9298A5]">{lbl}</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={oppForm[f as keyof typeof oppForm]}
                      onChange={(e) => setOppForm({ ...oppForm, [f]: e.target.value })}
                      className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
                    />
                  </div>
                ))}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg border border-[#D4AF37] bg-[#D4AF37]/15 px-4 py-2.5 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/25"
              >
                تنفيذ دورة الـ 15 خطوة وإصدار تقرير المخاطر إلى CEO-001
              </button>
            </form>
          </div>

          {/* H. Execution Risk & Monte Carlo V2.0 */}
          <section className="luxury-surface rounded-2xl p-6 space-y-4">
            <h2 className="text-base font-bold text-[#F5F5F5]">H. مخاطر التنفيذ ومحاكاة مونت كارلو الاحتمالية (RISK-ENGINE-012 V2.0)</h2>
            <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="text-[#9298A5]">سقف السبريد / الانزلاق</div>
                <div className="font-mono-num mt-1 font-bold text-[#F4D675]" dir="ltr">
                  {cfg.max_spread_pips}p / {cfg.max_slippage_pips}p
                </div>
              </div>
              <div>
                <div className="text-[#9298A5]">حالة مونت كارلو</div>
                <div className="font-en mt-1 font-bold text-[#F5F5F5]">{state.monteCarlo.status}</div>
              </div>
              <div>
                <div className="text-[#9298A5]">P95 Drawdown</div>
                <div className="font-mono-num mt-1 font-bold text-[#E34D59]" dir="ltr">
                  {state.monteCarlo.p95DrawdownPct !== null ? `${state.monteCarlo.p95DrawdownPct}%` : 'TEST INCOMPLETE'}
                </div>
              </div>
              <div>
                <div className="text-[#9298A5]">احتمال 3+ / 5+ خسائر</div>
                <div className="font-mono-num mt-1 font-bold text-[#F2A93B]" dir="ltr">
                  {state.monteCarlo.probStreak3PlusPct !== null && state.monteCarlo.probStreak3PlusPct !== undefined
                    ? `${state.monteCarlo.probStreak3PlusPct}% / ${state.monteCarlo.probStreak5PlusPct}%`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[#9298A5]">احتمال تدهور العائد</div>
                <div className="font-mono-num mt-1 font-bold text-[#E34D59]" dir="ltr">
                  {state.monteCarlo.probNegativeExpectancyPct !== null && state.monteCarlo.probNegativeExpectancyPct !== undefined
                    ? `${state.monteCarlo.probNegativeExpectancyPct}%`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[#9298A5]">العينة / المسارات</div>
                <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]" dir="ltr">
                  {state.monteCarlo.sampleTrades} Trades · {state.monteCarlo.paths} Paths
                </div>
              </div>
            </div>
            {state.monteCarlo.sensitivityMatrix && state.monteCarlo.sensitivityMatrix.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="border-b border-[#292E38] text-[#9298A5]">
                      <th className="py-1.5 pl-3">سيناريو الحساسية</th>
                      <th className="py-1.5 pl-3">نسبة النجاح المعدلة</th>
                      <th className="py-1.5 pl-3">نسبة العائد للمخاطرة</th>
                      <th className="py-1.5">العائد الوسيط المتوقع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/60">
                    {state.monteCarlo.sensitivityMatrix.map((row) => (
                      <tr key={row.scenario}>
                        <td className="py-1.5 pl-3 text-[#F5F5F5]">{row.scenario}</td>
                        <td className="font-mono-num py-1.5 pl-3 text-[#F4D675]" dir="ltr">{row.adjustedWinRatePct}%</td>
                        <td className="font-mono-num py-1.5 pl-3 text-[#F5F5F5]" dir="ltr">{row.adjustedRR}R</td>
                        <td className="font-mono-num py-1.5 text-[#20B486]" dir="ltr">{row.medianReturnPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="text-xs text-[#9298A5] space-y-1">
              <div>{state.monteCarlo.note}</div>
              {state.monteCarlo.modelLimitations && <div>حدود النموذج: {state.monteCarlo.modelLimitations}</div>}
            </div>
          </section>

          {/* I. Risk Decisions Log (23-Field CEO Reports) */}
          <section className="luxury-surface rounded-2xl p-6">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">سجل تقارير القرارات المستقلة (23 بنداً ➔ CEO-001)</h2>
            {state.reports.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#9298A5]">لم تصدر تقارير تقييم فرص يدوية بعد.</p>
            ) : (
              <div className="space-y-3">
                {state.reports.map((r) => (
                  <div key={r.risk_report_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-en font-bold text-[#F4D675]">
                        {r.risk_report_id} · {r.strategy_id} · {r.risk_decision}
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono-num text-[#9298A5]">{new Date(r.created_at).toLocaleString('en-GB')}</span>
                        <button
                          type="button"
                          onClick={() => handleTestOverrideBlock(r.risk_report_id)}
                          className="rounded border border-[#E34D59]/40 px-2.5 py-1 text-[11px] font-semibold text-[#E34D59] hover:bg-[#E34D59]/10"
                        >
                          اختبار حظر التجاوز
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[#9298A5] sm:grid-cols-4">
                      <div>حجم العقد: <span className="font-mono-num text-[#F5F5F5]">{r.position_size ?? 'BLOCKED'}</span></div>
                      <div>مبلغ المخاطرة: <span className="font-mono-num text-[#F5F5F5]">{r.risk_amount ?? 'N/A'}</span></div>
                      <div>التكاليف: <span className="font-mono-num text-[#F5F5F5]">Sp={r.spread_cost ?? 0} / Sl={r.slippage_estimate ?? 0}</span></div>
                      <div>التعرض: <span className="font-mono-num text-[#F5F5F5]">{r.exposure ?? 0} Lots</span></div>
                    </div>
                    <div className="text-[#9298A5]">الأدلة: {r.calculation_evidence}</div>
                    <div className="text-[#F2A93B]">الأخبار: {r.news_risk} · التقلبات: {r.volatility_risk}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB: V2.0 INSTITUTIONAL RISK DEFENSE */}
      {tab === 'v2_defense' && (
        <div className="space-y-6">
          {/* 1. Data Confidence (A/B/C/D) & Dynamic Protection & Correlated Exposure */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <section className="luxury-surface rounded-2xl p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">RISK-ENGINE-020 · درجة جودة البيانات</h2>
                <span className={`font-en font-bold ${state.v2Defense.dataConfidenceSnapshot.tradeAllowed ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                  GRADE {state.v2Defense.dataConfidenceSnapshot.grade}
                </span>
              </div>
              <div className="font-semibold text-[#F4D675]">{state.v2Defense.dataConfidenceSnapshot.gradeLabelAr}</div>
              <div className="grid grid-cols-2 gap-2 text-[#9298A5]">
                <div>المصدر: <span className="font-en text-[#F5F5F5]">{state.v2Defense.dataConfidenceSnapshot.priceSource}</span></div>
                <div>الشموع: <span className="font-mono-num text-[#F5F5F5]">{state.v2Defense.dataConfidenceSnapshot.candlesCount}</span></div>
                <div>مواصفات الوسيط: <span className="font-en text-[#F5F5F5]">{state.v2Defense.dataConfidenceSnapshot.specsComplete ? 'COMPLETE' : 'INCOMPLETE'}</span></div>
                <div>التمرير التنفيذي: <span className={`font-en font-bold ${state.v2Defense.dataConfidenceSnapshot.tradeAllowed ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>{state.v2Defense.dataConfidenceSnapshot.tradeAllowed ? 'ALLOWED (A/B)' : 'BLOCKED (C/D)'}</span></div>
              </div>
              {state.v2Defense.dataConfidenceSnapshot.missingElements.length > 0 && (
                <div className="rounded-lg border border-[#E34D59]/30 bg-[#E34D59]/10 p-2.5 text-[#E34D59]">
                  النواقص المكتشفة: {state.v2Defense.dataConfidenceSnapshot.missingElements.join(' · ')}
                </div>
              )}
            </section>

            <section className="luxury-surface rounded-2xl p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">RISK-ENGINE-018 · الحماية الديناميكية</h2>
                <span className="font-en font-bold text-[#F4D675]">{state.v2Defense.dynamicProtection.multiplier}x</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[#9298A5]">
                <div>المخاطرة المعتمدة: <span className="font-mono-num text-[#F5F5F5]">{state.v2Defense.dynamicProtection.baseLimitRiskPct}%</span></div>
                <div>المخاطرة الفعلية الآن: <span className="font-mono-num font-bold text-[#F4D675]">{state.v2Defense.dynamicProtection.effectiveRiskPct}%</span></div>
                <div>سلسلة الخسائر: <span className="font-mono-num text-[#F5F5F5]">{state.v2Defense.dynamicProtection.consecutiveLosses}</span></div>
                <div>حظر المضاعفة: <span className="font-en font-bold text-[#20B486]">{state.v2Defense.dynamicProtection.antiMartingaleLocked ? 'ANTI-MARTINGALE ON' : 'OFF'}</span></div>
              </div>
              <div className="text-[#F2A93B]">الإجراء النشط: <span className="font-en">{state.v2Defense.dynamicProtection.action}</span></div>
              {state.v2Defense.dynamicProtection.triggers.length > 0 && (
                <div className="text-[11px] text-[#9298A5]">{state.v2Defense.dynamicProtection.triggers.join(' · ')}</div>
              )}
            </section>

            <section className="luxury-surface rounded-2xl p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <h2 className="text-sm font-bold text-[#F5F5F5]">RISK-ENGINE-019 · التعرض المترابط للذهب</h2>
                <span className={`font-en font-bold ${state.v2Defense.correlatedExposure.blocked ? 'text-[#E34D59]' : 'text-[#20B486]'}`}>
                  {state.v2Defense.correlatedExposure.blocked ? 'BLOCKED' : 'SAFE'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[#9298A5]">
                <div>إجمالي عقود XAUUSD: <span className="font-mono-num text-[#F5F5F5]">{state.v2Defense.correlatedExposure.totalGoldLots} / {state.v2Defense.correlatedExposure.maxAllowedLots} Lots</span></div>
                <div>تكرار الاتجاه: <span className="font-mono-num text-[#F5F5F5]">{state.v2Defense.correlatedExposure.sameDirectionCount}</span></div>
                <div>تجمع سعري (±5 نقاط): <span className="font-mono-num text-[#F5F5F5]">{state.v2Defense.correlatedExposure.priceClusterCount}</span></div>
                <div>المخاطرة التراكمية: <span className="font-mono-num text-[#F4D675]">{state.v2Defense.correlatedExposure.aggregateRiskPct}%</span></div>
              </div>
              {state.v2Defense.correlatedExposure.reasons.length > 0 && (
                <div className="text-[#E34D59]">{state.v2Defense.correlatedExposure.reasons.join(' · ')}</div>
              )}
            </section>
          </div>

          {/* 2. Independent Risk Re-Calculation + 4-Level Kill Switch & Controlled Recovery */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <form onSubmit={handleIndependentRecalc} className="luxury-surface space-y-4 rounded-2xl p-6 lg:col-span-6 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-3">
                <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
                  <Calculator className="h-4 w-4 text-[#D4AF37]" />
                  <span>RISK-ENGINE-016 · إعادة الحساب المستقلة من الصفر</span>
                </div>
                <span className="font-en text-[11px] text-[#9298A5]">ZERO TRUST AUDIT</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {[
                  ['tradeRef', 'مرجع الصفقة'],
                  ['entryPrice', 'سعر الدخول'],
                  ['stopLoss', 'وقف الخسارة'],
                  ['equity', 'حقوق الملكية'],
                  ['riskPercentage', 'المخاطرة %'],
                  ['submittedPositionSize', 'اللوت المقدم من MGR-002'],
                  ['submittedTickValue', 'قيمة النقطة المقدمة'],
                ].map(([f, lbl]) => (
                  <div key={f}>
                    <label className="mb-1 block text-[#9298A5]">{lbl}</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={recalcForm[f as keyof typeof recalcForm]}
                      onChange={(e) => setRecalcForm({ ...recalcForm, [f]: e.target.value })}
                      className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-[#F5F5F5]"
                    />
                  </div>
                ))}
              </div>
              <button type="submit" disabled={busy} className="w-full rounded-lg bg-[#D4AF37] py-2 font-bold text-[#08090D] hover:bg-[#F4D675]">
                إعادة الحساب المستقلة وكشف التضارب
              </button>
              {recalcOutput && (
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 space-y-1.5">
                  <div className="flex justify-between font-bold">
                    <span className="text-[#9298A5]">قرار المراجعة</span>
                    <span className={`font-en ${recalcOutput.approvalBlocked ? 'text-[#E34D59]' : 'text-[#20B486]'}`}>
                      {String(recalcOutput.vetoDecision)}
                    </span>
                  </div>
                  {Array.isArray(recalcOutput.discrepancies) && recalcOutput.discrepancies.length > 0 && (
                    <div className="text-[#E34D59]">الفروقات: {(recalcOutput.discrepancies as string[]).join(' | ')}</div>
                  )}
                  <div className="font-mono-num text-[11px] text-[#9298A5]" dir="ltr">
                    Audit Ref: {String(recalcOutput.auditTrailRef)}
                  </div>
                </div>
              )}
            </form>

            {/* 4-Level Kill Switch & Controlled Recovery */}
            <section className="luxury-surface space-y-4 rounded-2xl p-6 lg:col-span-6 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-3">
                <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
                  <ShieldAlert className="h-4 w-4 text-[#E34D59]" />
                  <span>RISK-ENGINE-022 · الإيقاف ذو 4 مستويات والتعافي المنضبط</span>
                </div>
                <span className="font-en font-bold text-[#F4D675]">{state.v2Defense.killSwitchState.level_label}</span>
              </div>

              <div className="space-y-2">
                <label className="block text-[#9298A5]">سبب التصعيد التشغيلي</label>
                <input
                  type="text"
                  value={ksReason}
                  onChange={(e) => setKsReason(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-[#F5F5F5]"
                />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {([
                    [1, 'L1 · تحذير', 'border-[#F2A93B]/40 text-[#F2A93B]'],
                    [2, 'L2 · تقييد', 'border-[#F2A93B] text-[#F2A93B]'],
                    [3, 'L3 · إيقاف مؤقت', 'border-[#E34D59]/60 text-[#E34D59]'],
                    [4, 'L4 · طوارئ كاملة', 'bg-[#E34D59] text-white border-[#E34D59]'],
                  ] as const).map(([lvl, label, cls]) => (
                    <button
                      key={lvl}
                      type="button"
                      disabled={busy}
                      onClick={() => handleEscalateKillSwitch(lvl)}
                      className={`rounded-lg border px-2.5 py-2 font-bold ${cls}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={handleControlledRecovery} className="space-y-2.5 border-t border-[#292E38] pt-3">
                <div className="font-bold text-[#F5F5F5]">بوابات استئناف التداول الإلزامية (يُمنع الاستئناف التلقائي)</div>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    ['accountVerified', '1. التحقق من سلامة الحساب'],
                    ['dataVerified', '2. التحقق من جودة البيانات'],
                    ['mgr4Approved', '3. موافقة المدقق MGR-004'],
                    ['ceoOrRiskApproved', '4. موافقة CEO / المخاطر'],
                  ].map(([k, lbl]) => (
                    <label key={k} className="flex items-center gap-2 text-[#9298A5]">
                      <input
                        type="checkbox"
                        checked={Boolean(recoveryChecks[k as keyof typeof recoveryChecks])}
                        onChange={(e) => setRecoveryChecks({ ...recoveryChecks, [k]: e.target.checked })}
                      />
                      <span>{lbl}</span>
                    </label>
                  ))}
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-lg border border-[#20B486]/50 bg-[#20B486]/15 py-2 font-bold text-[#20B486]"
                >
                  تنفيذ التعافي المنضبط والعودة إلى NORMAL
                </button>
              </form>
            </section>
          </div>

          {/* 3. Extreme Scenario Stress Testing (10 Scenarios) */}
          <section className="luxury-surface rounded-2xl p-6 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
              <div>
                <h2 className="text-base font-bold text-[#F5F5F5]">RISK-ENGINE-017 · اختبار الإجهاد الشديد (10 سيناريوهات كوارث)</h2>
                <p className="mt-0.5 text-[#9298A5]">لا يفترض النظام أبداً أن وقف الخسارة يضمن السعر المحدد عند الفجوات السعرية أو انقطاع السيولة.</p>
              </div>
            </div>

            <form onSubmit={handleRunStressSuite} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {[
                ['accountEquity', 'الرصيد / الملكية'],
                ['proposedLots', 'اللوت المقترح'],
                ['stopLossDistancePrice', 'مسافة الوقف (دولار)'],
                ['atr14', 'معدل ATR14'],
              ].map(([f, lbl]) => (
                <div key={f}>
                  <label className="mb-1 block text-[#9298A5]">{lbl}</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={stressForm[f as keyof typeof stressForm]}
                    onChange={(e) => setStressForm({ ...stressForm, [f]: e.target.value })}
                    className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-[#F5F5F5]"
                  />
                </div>
              ))}
              <div className="flex items-end">
                <button type="submit" disabled={busy} className="w-full rounded-lg bg-[#D4AF37] py-2 font-bold text-[#08090D]">
                  تشغيل الـ 10 سيناريوهات
                </button>
              </div>
            </form>

            {(() => {
              const displayRun =
                latestStressRun ??
                (state.v2Defense.stressTests[0]
                  ? {
                      stressTestId: state.v2Defense.stressTests[0].id,
                      overallVerdict: state.v2Defense.stressTests[0].overall_verdict,
                      worstLoss: state.v2Defense.stressTests[0].worst_loss,
                      worstLossPct: state.v2Defense.stressTests[0].worst_loss_pct,
                      breachedCount: state.v2Defense.stressTests[0].breached_count,
                      slGapRule: 'لا يفترض النظام أن وقف الخسارة يضمن السعر المحدد عند الفجوات.',
                      scenarios: JSON.parse(state.v2Defense.stressTests[0].scenarios_json || '[]') as Array<{
                        no: number;
                        code: string;
                        nameAr: string;
                        estimatedLoss: number;
                        lossPctOfEquity: number;
                        status: string;
                        assumptionNote: string;
                      }>,
                    }
                  : null);
              if (!displayRun) {
                return <p className="py-4 text-center text-[#9298A5]">شغّل مصفوفة الإجهاد أعلاه لعرض السيناريوهات العشرة.</p>;
              }
              return (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-4 font-bold text-[#F4D675]">
                    <span className="font-en">{displayRun.stressTestId} · {displayRun.overallVerdict}</span>
                    <span>أسوأ خسارة: {displayRun.worstLoss} ({displayRun.worstLossPct}%)</span>
                    <span>سيناريوهات متجاوزة: {displayRun.breachedCount}/10</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right">
                      <thead>
                        <tr className="border-b border-[#292E38] text-[#9298A5]">
                          <th className="py-2 pl-3">السيناريو</th>
                          <th className="py-2 pl-3">الخسارة المقدرة</th>
                          <th className="py-2 pl-3">النسبة من الرصيد</th>
                          <th className="py-2 pl-3">الحكم</th>
                          <th className="py-2">الافتراض الحرج</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292E38]/60">
                        {displayRun.scenarios.map((sc) => (
                          <tr key={sc.code}>
                            <td className="py-2 pl-3 font-semibold text-[#F5F5F5]">{sc.nameAr}</td>
                            <td className="font-mono-num py-2 pl-3 text-[#E34D59]" dir="ltr">{sc.estimatedLoss}</td>
                            <td className="font-mono-num py-2 pl-3 text-[#F2A93B]" dir="ltr">{sc.lossPctOfEquity}%</td>
                            <td className={`font-en py-2 pl-3 font-bold ${sc.status === 'WITHIN_TOLERANCE' ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                              {sc.status}
                            </td>
                            <td className="py-2 text-[#9298A5]">{sc.assumptionNote}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}
          </section>

          {/* 4. 14-Field Risk Decision Certificates + Immutable SHA-256 Audit Trail */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="luxury-surface rounded-2xl p-6 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <div className="flex items-center gap-2 font-bold text-[#F5F5F5]">
                  <FileCheck2 className="h-4 w-4 text-[#D4AF37]" />
                  <span>شهادات قرار المخاطر المعتمدة (14 بنداً إلزامياً)</span>
                </div>
                <span className="font-mono-num text-[#9298A5]">{state.v2Defense.certificates.length}</span>
              </div>
              {state.v2Defense.certificates.length === 0 ? (
                <p className="py-4 text-center text-[#9298A5]">لم تصدر شهادات قرار مخاطر يدوية بعد.</p>
              ) : (
                <div className="space-y-2.5 max-h-96 overflow-y-auto">
                  {state.v2Defense.certificates.map((c) => {
                    const reasons = parseList(c.decision_reasons_json);
                    return (
                      <div key={c.certificate_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 space-y-1.5">
                        <div className="flex justify-between font-bold">
                          <span className="font-en text-[#F4D675]">{c.certificate_id} · {c.trade_ref}</span>
                          <span className="font-en text-[#20B486]">{c.final_decision}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1 text-[#9298A5]">
                          <div>وقت التقييم: <span className="font-mono-num text-[#F5F5F5]" dir="ltr">{new Date(c.evaluated_at).toLocaleString('en-GB')}</span></div>
                          <div>الجودة / الثقة: <span className="font-en text-[#F5F5F5]">{c.data_quality_grade} · {c.confidence_level}</span></div>
                          <div>مصدر البيانات: <span className="font-en text-[#F5F5F5]">{c.data_source}</span></div>
                          <div>حجم الحساب: <span className="font-mono-num text-[#F5F5F5]">{c.account_size ?? 'N/A'}</span></div>
                          <div>مبلغ / % المخاطرة: <span className="font-mono-num text-[#F4D675]">{c.risk_amount ?? 'N/A'} ({c.risk_percentage ?? 'N/A'}%)</span></div>
                          <div>حجم اللوت: <span className="font-mono-num text-[#F5F5F5]">{c.calculated_position_size ?? 'BLOCKED'}</span></div>
                          <div>أقصى خسارة بالتكاليف: <span className="font-mono-num text-[#E34D59]">{c.potential_loss_after_costs ?? 'N/A'}</span></div>
                          <div>إجمالي التعرض بعد الصفقة: <span className="font-mono-num text-[#F5F5F5]">{c.total_exposure_after_trade ?? 'N/A'} Lots</span></div>
                          <div className="col-span-2">ملخص اختبار الإجهاد: <span className="font-en text-[#F5F5F5]">{c.stress_test_summary}</span></div>
                        </div>
                        {reasons.length > 0 && (
                          <div className="text-[11px] text-[#9298A5]">الأسباب: {reasons.join(' · ')}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="luxury-surface rounded-2xl p-6 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#292E38] pb-2">
                <div className="flex items-center gap-2 font-bold text-[#F5F5F5]">
                  <Lock className="h-4 w-4 text-[#D4AF37]" />
                  <span>سجل التدقيق غير القابل للتعديل الصامت (SHA-256 Chain)</span>
                </div>
                <span className="font-mono-num text-[#9298A5]">{state.v2Defense.immutableAuditTrail.length}</span>
              </div>
              {state.v2Defense.immutableAuditTrail.length === 0 ? (
                <p className="py-4 text-center text-[#9298A5]">لا توجد قيود تدقيق مشفرة بعد.</p>
              ) : (
                <div className="space-y-2.5 max-h-96 overflow-y-auto">
                  {state.v2Defense.immutableAuditTrail.map((a) => (
                    <div key={a.audit_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 space-y-1">
                      <div className="flex justify-between font-bold">
                        <span className="font-en text-[#F4D675]">{a.audit_id} · {a.related_ref}</span>
                        <span className="font-en text-[#F5F5F5]">{a.decision}</span>
                      </div>
                      <div className="text-[#9298A5]">{a.reason}</div>
                      <div className="font-mono-num text-[10px] text-[#20B486]" dir="ltr">
                        SHA-256: {a.record_hash.slice(0, 28)}... ← {a.prev_hash.slice(0, 14)}...
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: PANELS A & K */}
      {tab === 'engines_team' && (
        <div className="space-y-6">
          {/* K. 5 Risk Specialists */}
          <section className="luxury-surface rounded-2xl p-6">
            <div className="mb-4 flex items-center gap-2">
              <Users className="h-4 w-4 text-[#D4AF37]" />
              <h2 className="text-base font-bold text-[#F5F5F5]">K. فريق استخبارات المخاطر (EMP-RISK-001 .. EMP-RISK-005)</h2>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {state.specialists.map((sp) => (
                <div key={sp.specialist_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-en font-bold text-[#F4D675]">{sp.specialist_id} · {sp.name_en}</span>
                    <span className={`font-en font-bold ${sp.independence_tested ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                      {sp.test_status} · {sp.implementation_status}
                    </span>
                  </div>
                  <div className="font-semibold text-[#F5F5F5]">{sp.name_ar}</div>
                  <p className="text-[#9298A5]">{sp.mission_ar}</p>
                  <div className="text-[11px] text-[#9298A5]">
                    القيود: {parseList(sp.restrictions_json).join(' · ')}
                  </div>
                  <div className="text-[11px] text-[#20B486]">{sp.notes}</div>
                </div>
              ))}
            </div>
          </section>

          {/* A. 22 Risk Engines with 12 governance fields */}
          <section className="luxury-surface rounded-2xl p-6">
            <div className="mb-4 flex items-center gap-2">
              <Cpu className="h-4 w-4 text-[#D4AF37]" />
              <h2 className="text-base font-bold text-[#F5F5F5]">A. حالة محركات المخاطر المؤسسية (RISK-ENGINE-001 .. 022)</h2>
            </div>
            <div className="space-y-3">
              {state.engines.map((eng) => (
                <div key={eng.engine_id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-en font-bold text-[#F4D675]">
                      {eng.engine_id} · {eng.name_en} ({eng.name_ar})
                    </div>
                    <div className="font-en font-bold text-[#20B486]">
                      v{eng.version} · {eng.implementation_status}
                    </div>
                  </div>
                  <div className="text-[#F5F5F5]">الهدف: {eng.objective}</div>
                  <div className="grid grid-cols-1 gap-2 text-[#9298A5] md:grid-cols-2">
                    <div>المدخلات: {parseList(eng.inputs_json).join('، ')}</div>
                    <div>المخرجات: {parseList(eng.outputs_json).join('، ')}</div>
                    <div>المعالجة: {eng.processing_spec}</div>
                    <div>معالجة الأخطاء: {eng.error_handling}</div>
                    <div>الصلاحيات: {parseList(eng.permissions_json).join('، ')}</div>
                    <div>القيود: {parseList(eng.restrictions_json).join(' · ')}</div>
                    <div>مصادر البيانات: {parseList(eng.data_sources_json).join('، ')}</div>
                    <div>الاختبارات المرتبطة: {parseList(eng.acceptance_tests_json).join(', ')}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: PANELS J & L */}
      {tab === 'emergency_audit' && (
        <div className="space-y-6">
          {/* J. Emergency Monitor */}
          <section className="luxury-surface rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[#E34D59]" />
              <h2 className="text-base font-bold text-[#F5F5F5]">J. نظام الطوارئ وحماية المراكز القائمة (Emergency Monitor)</h2>
            </div>

            <form onSubmit={handleTriggerEmergency} className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
              <select
                value={emgTrigger}
                onChange={(e) => setEmgTrigger(e.target.value)}
                className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
              >
                <option value="LOSS_LIMIT_EXCEEDED">تجاوز حدود الخسارة</option>
                <option value="ABNORMAL_SPREAD_OR_EXPOSURE">ارتفاع السبريد بشكل غير طبيعي</option>
                <option value="MARKET_DATA_OUTAGE">انقطاع بيانات السوق</option>
                <option value="BROKER_DISCONNECTED">فقدان الاتصال بالوسيط</option>
                <option value="INVALID_LOT_SIZE">اكتشاف حجم عقد غير صحيح</option>
                <option value="MISSING_STOP_LOSS">فقدان وقف الخسارة المطلوب</option>
                <option value="ACCOUNT_STATE_CONFLICT">تضارب حالة الحساب</option>
                <option value="DUPLICATE_ORDERS">تكرار الأوامر</option>
                <option value="MARGIN_LIMIT_BREACH">تجاوز حدود الهامش</option>
                <option value="CRITICAL_CALC_ERROR">خلل حسابي خطير</option>
              </select>
              <input
                type="text"
                value={emgReason}
                onChange={(e) => setEmgReason(e.target.value)}
                className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
              />
              <button type="submit" disabled={busy} className="rounded-lg bg-[#E34D59] px-4 py-2 font-bold text-white">
                تفعيل إيقاف الطوارئ + طلب مراجعة MGR-004
              </button>
            </form>

            {state.incidents.length > 0 && (
              <div className="space-y-2 text-xs">
                {state.incidents.map((inc) => (
                  <div key={inc.id} className="rounded-lg border border-[#E34D59]/30 bg-[#08090D] p-3">
                    <div className="flex justify-between font-bold text-[#E34D59]">
                      <span className="font-en">{inc.id} · {inc.trigger_type}</span>
                      <span className="font-en">{inc.mgr4_audit_status}</span>
                    </div>
                    <div className="mt-1 text-[#F5F5F5]">{inc.policy_applied}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Versioned Risk Configuration + Calculation Error Correction */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="luxury-surface rounded-2xl p-6 space-y-4">
              <h3 className="text-sm font-bold text-[#F5F5F5]">نظام حدود المخاطر القابل لإدارة الإصدارات</h3>
              <form onSubmit={handleSaveConfigVersion} className="grid grid-cols-2 gap-3 text-xs">
                {[
                  ['versionNumber', 'رقم الإصدار'],
                  ['maxRiskPerTradePct', 'أقصى مخاطرة للصفقة %'],
                  ['maxDailyLossPct', 'أقصى خسارة يومية %'],
                  ['maxWeeklyLossPct', 'أقصى خسارة أسبوعية %'],
                  ['maxDrawdownPct', 'أقصى تراجع كلي %'],
                  ['maxOpenExposureLots', 'أقصى تعرض مفتوح (Lots)'],
                  ['maxMarginUtilizationPct', 'أقصى استغلال هامش %'],
                  ['maxSpreadPips', 'أقصى سبريد (نقاط)'],
                ].map(([k, lbl]) => (
                  <div key={k}>
                    <label className="mb-1 block text-[#9298A5]">{lbl}</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={cfgForm[k as keyof typeof cfgForm]}
                      onChange={(e) => setCfgForm({ ...cfgForm, [k]: e.target.value })}
                      className="font-mono-num w-full rounded border border-[#292E38] bg-[#08090D] px-2.5 py-1.5 text-[#F5F5F5]"
                    />
                  </div>
                ))}
                <button type="submit" disabled={busy} className="col-span-full rounded-lg bg-[#D4AF37] py-2 font-bold text-[#08090D]">
                  إنشاء إصدار حدود جديد (NOT_APPROVED)
                </button>
              </form>

              <div className="space-y-2 text-xs">
                {state.configVersions.map((v) => (
                  <div key={v.id} className="flex items-center justify-between rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                    <div>
                      <div className="font-en font-bold text-[#F4D675]">v{v.version_number} · {v.approval_status}</div>
                      <div className="text-[#9298A5]">Risk={v.max_risk_per_trade_pct}% · Daily={v.max_daily_loss_pct}% · DD={v.max_drawdown_pct}%</div>
                    </div>
                    {v.approval_status !== 'APPROVED' && (
                      <button
                        type="button"
                        onClick={() => handleApproveConfig(v.id)}
                        className="rounded border border-[#20B486]/40 px-2.5 py-1 font-bold text-[#20B486]"
                      >
                        اعتماد مدقق
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* Self-Correction Registry */}
            <section className="luxury-surface rounded-2xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-[#F2A93B]" />
                <h3 className="text-sm font-bold text-[#F5F5F5]">سجل الاعتراف وتصحيح الأخطاء الحسابية (RISK_AUDIT_MEMORY)</h3>
              </div>
              <form onSubmit={handleCorrectError} className="space-y-3 text-xs">
                <textarea
                  rows={3}
                  value={calcErrDesc}
                  onChange={(e) => setCalcErrDesc(e.target.value)}
                  placeholder="وثّق أي خطأ حسابي مكتشف وسبب التصحيح لإعادة التحقق وحفظه في ذاكرة التدقيق..."
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-[#F5F5F5]"
                />
                <button type="submit" disabled={busy} className="w-full rounded-lg border border-[#F2A93B]/50 bg-[#F2A93B]/15 py-2 font-bold text-[#F2A93B]">
                  تسجيل الخطأ + تصحيح الحساب + إعادة الاختبار
                </button>
              </form>
            </section>
          </div>

          {/* L. 30 Acceptance Tests */}
          <section className="luxury-surface rounded-2xl p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#F5F5F5]">L. اختبارات القبول الإلزامية الـ 30 (RISK-TEST-001 .. 030)</h2>
              <span className="font-mono-num text-xs font-bold text-[#20B486]">{state.summary.passedTests} / {state.summary.totalTests} PASS</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-2 pl-3">المعرف</th>
                    <th className="py-2 pl-3">الاختبار</th>
                    <th className="py-2 pl-3">المتوقع</th>
                    <th className="py-2 pl-3">النتيجة الفعلية</th>
                    <th className="py-2 pl-3">الحالة</th>
                    <th className="py-2">الدليل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]/60">
                  {state.tests.map((t) => (
                    <tr key={t.test_id}>
                      <td className="font-en py-2.5 pl-3 font-bold text-[#F4D675] whitespace-nowrap">{t.test_id}</td>
                      <td className="py-2.5 pl-3 font-semibold text-[#F5F5F5]">{t.title}</td>
                      <td className="py-2.5 pl-3 text-[#9298A5]">{t.expected_result}</td>
                      <td className="font-mono-num py-2.5 pl-3 text-[#F5F5F5]" dir="ltr">{t.actual_result}</td>
                      <td className={`font-en py-2.5 pl-3 font-bold ${t.pass_or_fail === 'PASS' ? 'text-[#20B486]' : t.pass_or_fail === 'NOT_RUN' ? 'text-[#9298A5]' : 'text-[#E34D59]'}`}>
                        {t.pass_or_fail}
                      </td>
                      <td className="py-2.5 text-[#9298A5]">{t.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 8 Separate Risk Institutional Memory Ledgers */}
          <section className="luxury-surface rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-[#D4AF37]" />
                <h2 className="text-base font-bold text-[#F5F5F5]">سجلات الذاكرة المؤسسية الثمانية للمخاطر (SQLite Persistent)</h2>
              </div>
              <select
                value={memFilter}
                onChange={(e) => setMemFilter(e.target.value)}
                className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-1.5 text-xs text-[#F5F5F5]"
              >
                <option value="ALL">جميع السجلات الثمانية ({state.memoryRecords.length})</option>
                <option value="RISK_DECISION_MEMORY">RISK_DECISION_MEMORY</option>
                <option value="ACCOUNT_HISTORY_MEMORY">ACCOUNT_HISTORY_MEMORY</option>
                <option value="DRAWDOWN_MEMORY">DRAWDOWN_MEMORY</option>
                <option value="POSITION_SIZING_MEMORY">POSITION_SIZING_MEMORY</option>
                <option value="EXECUTION_RISK_MEMORY">EXECUTION_RISK_MEMORY</option>
                <option value="EMERGENCY_INCIDENT_MEMORY">EMERGENCY_INCIDENT_MEMORY</option>
                <option value="RISK_CONFIGURATION_HISTORY">RISK_CONFIGURATION_HISTORY</option>
                <option value="RISK_AUDIT_MEMORY">RISK_AUDIT_MEMORY</option>
              </select>
            </div>
            <div className="space-y-2 text-xs">
              {filteredMem.length === 0 ? (
                <p className="py-4 text-center text-[#9298A5]">لا توجد سجلات بعد في هذا التصنيف.</p>
              ) : (
                filteredMem.slice(0, 25).map((m) => (
                  <div key={m.record_id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-en font-bold text-[#F4D675]">{m.memory_category} · {m.record_id} (v{m.version})</span>
                      <span className="font-mono-num text-[#9298A5]">{new Date(m.timestamp).toLocaleString('en-GB')} · {m.status}</span>
                    </div>
                    <div className="mt-1 text-[#9298A5]">المصدر: {m.source} · القرار: {m.related_decision || '—'}</div>
                    <div className="mt-1 text-[#F5F5F5]">{m.evidence}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
