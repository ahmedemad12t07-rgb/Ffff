import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Database,
  FlaskConical,
  GitCompare,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { apiRequest } from '../../../src/lib/api';
import type {
  Emp015EvaluationResult,
  Emp015IntegrationStatus,
  Emp015TestExecutionRecord,
  MonteCarloResult,
  StrategyConfigParams,
  UnifiedPerformanceMetrics,
  VersionComparisonResult,
} from '../../types/index';
import type { CentContractSpec, Emp015Timeframe } from '../../config/constants';

interface OverviewResponse {
  identity: {
    institution: string;
    employeeId: string;
    officialNameEn: string;
    officialNameAr: string;
    directManager: string;
    executiveAuthority: string;
    primaryInstrument: string;
    supportedTimeframes: readonly Emp015Timeframe[];
    targetAccountType: 'CENT_ACCOUNT';
    accountCurrency: 'USC';
    approvalAuthority: false;
    version: string;
  };
  lifecycleState: 'IMPLEMENTED' | 'TESTED';
  approvalStatus: 'PENDING_INDEPENDENT_APPROVAL';
  strategies: Array<{
    id: string;
    name: string;
    code: string;
    status: string;
    market_regime: string;
    timeframe: string;
    params_json: string;
    current_version: string;
  }>;
  verifiedContractSpec: CentContractSpec | null;
  referenceSpecTemplate: CentContractSpec;
  dataAvailability: Record<Emp015Timeframe, { verifiedMarketBars: number; syntheticTestBars: number }>;
  integrations: Emp015IntegrationStatus[];
  experiments: Emp015EvaluationResult[];
  monteCarloRuns: Array<{
    mcId: string;
    idempotencyKey: string;
    experimentId: string | null;
    createdAt: string;
    result: MonteCarloResult;
  }>;
  versionComparisons: VersionComparisonResult[];
  errors: Array<{
    error_id: string;
    category: string;
    severity: string;
    message: string;
    context_json: string;
    actor_id: string;
    created_at: string;
  }>;
  tests: Emp015TestExecutionRecord[];
}

type WorkbenchTab = 'overview' | 'evaluation' | 'montecarlo' | 'robustness' | 'versions' | 'tests';

const REGIME_LABELS_AR: Record<string, string> = {
  TRENDING: 'سوق اتجاهي (Trending)',
  RANGING: 'سوق عرضي (Ranging)',
  HIGH_VOLATILITY: 'تقلب مرتفع (High Volatility)',
  LOW_VOLATILITY: 'تقلب منخفض (Low Volatility)',
  NEWS_DRIVEN: 'سوق أخباري (News-Driven)',
  UNSTABLE: 'غير مستقر (Unstable)',
  UNKNOWN: 'غير مصنّف (Unknown)',
};

function formatUsc(val: number | null | undefined): string {
  if (val == null || Number.isNaN(val)) return '—';
  return `${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USC`;
}

function formatNum(val: number | null | undefined, digits = 2): string {
  if (val == null || Number.isNaN(val)) return '—';
  return val.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function makeIdemKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
}

const MetricsSummaryRow: React.FC<{ label: string; metrics: UnifiedPerformanceMetrics | null }> = ({
  label,
  metrics,
}) => {
  if (!metrics) {
    return (
      <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs text-[#9298A5]">
        {label}: لا توجد نتائج محسوبة بعد.
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-2.5">
        <span className="text-sm font-semibold text-[#F5F5F5]">{label}</span>
        <span
          className={`font-mono-num text-xs font-semibold ${
            metrics.status === 'OK'
              ? 'text-[#20B486]'
              : metrics.status === 'NO_TRADE'
                ? 'text-[#F2A93B]'
                : 'text-[#E34D59]'
          }`}
        >
          {metrics.status} {metrics.statusReason ? `· ${metrics.statusReason}` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-xs sm:grid-cols-4 lg:grid-cols-6">
        <div>
          <div className="text-[#9298A5]">صافي الربح</div>
          <div
            dir="ltr"
            className={`font-mono-num mt-0.5 text-sm font-semibold ${
              metrics.netProfitUsc >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
            }`}
          >
            {formatUsc(metrics.netProfitUsc)}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">إجمالي الربح / الخسارة</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            {formatNum(metrics.grossProfitUsc)} / {formatNum(metrics.grossLossUsc)}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">معامل الربح (PF)</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm font-semibold text-[#F4D675]">
            {metrics.profitFactor != null ? formatNum(metrics.profitFactor, 3) : 'N/A'}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">التوقع الرياضي (Expectancy)</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            {formatUsc(metrics.expectancyUsc)}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">نسبة الفوز / الصفقات</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            {formatNum(metrics.winRatePct)}% ({metrics.tradeCount})
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">التراجع الأعظمي (Max DD)</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm font-semibold text-[#E34D59]">
            {formatNum(metrics.maxDrawdownPct)}% ({formatNum(metrics.maxDrawdownUsc)} USC)
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">نسبة العائد للمخاطرة</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            1 : {formatNum(metrics.riskRewardRatio, 2)}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">متوسط الربح / الخسارة</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            +{formatNum(metrics.averageWinUsc)} / -{formatNum(metrics.averageLossUsc)}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">التعرض الزمني (Exposure)</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            {formatNum(metrics.exposurePct)}%
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">إجمالي التكاليف</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F2A93B]">
            {formatUsc(metrics.transactionCosts.totalUsc)}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">فحص عدم خصم السبريد مرتين</div>
          <div className="font-mono-num mt-0.5 text-sm text-[#20B486]">
            {metrics.transactionCosts.doubleDeductionCheckPassed ? 'PASS (محقق)' : 'FAIL'}
          </div>
        </div>
        <div>
          <div className="text-[#9298A5]">Sharpe / Sortino / Calmar</div>
          <div dir="ltr" className="font-mono-num mt-0.5 text-sm text-[#F5F5F5]">
            {metrics.sharpeRatio ?? '—'} / {metrics.sortinoRatio ?? '—'} / {metrics.calmarRatio ?? '—'}
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 border-t border-[#292E38] pt-2 text-[11px] text-[#9298A5]">
        <span>
          تفصيل التكاليف:{' '}
          <span className="font-mono-num text-[#F5F5F5]" dir="ltr">
            Spread={formatNum(metrics.transactionCosts.spreadUsc)} · Comm={formatNum(metrics.transactionCosts.commissionUsc)} · Slip={formatNum(metrics.transactionCosts.slippageUsc)} · Swap={formatNum(metrics.transactionCosts.swapUsc)} USC
          </span>
        </span>
        <span>
          فاصل الثقة 95% لمتوسط الصفقة:{' '}
          <span className="font-mono-num text-[#F5F5F5]" dir="ltr">
            [{formatNum(metrics.confidence95.meanTradePnlLowUsc)}, {formatNum(metrics.confidence95.meanTradePnlHighUsc)}] USC
          </span>
        </span>
      </div>
    </div>
  );
};

export const Emp015Workbench: React.FC = () => {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('overview');

  // Active selection states
  const [selectedExperimentId, setSelectedExperimentId] = useState<string | null>(null);
  const [activeMonteCarlo, setActiveMonteCarlo] = useState<{
    mcId: string;
    createdAt: string;
    result: MonteCarloResult;
  } | null>(null);
  const [activeComparison, setActiveComparison] = useState<VersionComparisonResult | null>(null);

  // Synthetic data generator form
  const [synthTimeframe, setSynthTimeframe] = useState<Emp015Timeframe>('M15');
  const [synthBarCount, setSynthBarCount] = useState(480);
  const [synthSeed, setSynthSeed] = useState(20260415);

  // Evaluation form
  const [evalStrategyId, setEvalStrategyId] = useState('STRAT-001');
  const [evalTimeframe, setEvalTimeframe] = useState<Emp015Timeframe>('M15');
  const [evalDataClass, setEvalDataClass] = useState<'SYNTHETIC_TEST_DATA' | 'VERIFIED_MARKET_DATA'>('SYNTHETIC_TEST_DATA');
  const [evalInitialBalanceUsc, setEvalInitialBalanceUsc] = useState(100_000);
  const [specConfirmedByOperator, setSpecConfirmedByOperator] = useState(true);
  const [specContractSizeOz, setSpecContractSizeOz] = useState(100);
  const [specTickValueUsc, setSpecTickValueUsc] = useState(100);
  const [fastMa, setFastMa] = useState(20);
  const [slowMa, setSlowMa] = useState(50);
  const [atrMultSl, setAtrMultSl] = useState(1.5);
  const [rrRatio, setRrRatio] = useState(2.2);
  const [riskPerTradePct, setRiskPerTradePct] = useState(0.5);
  const [spreadPips, setSpreadPips] = useState(2.5);
  const [commissionPerLotUsc, setCommissionPerLotUsc] = useState(700);
  const [slippagePips, setSlippagePips] = useState(0.5);
  const [purgeBars, setPurgeBars] = useState(10);
  const [embargoBars, setEmbargoBars] = useState(10);
  const [walkForwardFolds, setWalkForwardFolds] = useState(3);

  // Monte Carlo form
  const [mcPaths, setMcPaths] = useState(10_000);
  const [mcSeed, setMcSeed] = useState(15042026);
  const [mcTimeoutMs, setMcTimeoutMs] = useState(4000);
  const [mcInitialUsc, setMcInitialUsc] = useState(100_000);

  // Version Comparison form
  const [oldVersionParams, setOldVersionParams] = useState<StrategyConfigParams>({
    versionTag: '1.0.0',
    fastMa: 20,
    slowMa: 50,
    atrPeriod: 14,
    atrMultSl: 1.5,
    rrRatio: 2.2,
    rsiPeriod: 14,
    rsiMin: 30,
    rsiMax: 70,
    riskPerTradePct: 0.5,
  });
  const [newVersionParams, setNewVersionParams] = useState<StrategyConfigParams>({
    versionTag: '1.1.0',
    fastMa: 15,
    slowMa: 45,
    atrPeriod: 14,
    atrMultSl: 1.8,
    rrRatio: 2.5,
    rsiPeriod: 14,
    rsiMin: 32,
    rsiMax: 68,
    riskPerTradePct: 0.5,
  });

  const loadOverview = useCallback(async () => {
    try {
      setLoading(true);
      const data = await apiRequest<OverviewResponse>('/api/v1/emp015/overview');
      setOverview(data);
      if (data.experiments.length > 0 && !selectedExperimentId) {
        setSelectedExperimentId(data.experiments[0].experimentId);
      }
      if (data.monteCarloRuns.length > 0 && !activeMonteCarlo) {
        setActiveMonteCarlo(data.monteCarloRuns[0]);
      }
      if (data.versionComparisons.length > 0 && !activeComparison) {
        setActiveComparison(data.versionComparisons[0]);
      }
    } catch (err) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تحميل بيانات EMP-015.',
      });
    } finally {
      setLoading(false);
    }
  }, [activeComparison, activeMonteCarlo, selectedExperimentId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const activeExperiment = useMemo(() => {
    if (!overview || overview.experiments.length === 0) return null;
    return (
      overview.experiments.find((e) => e.experimentId === selectedExperimentId) ??
      overview.experiments[0]
    );
  }, [overview, selectedExperimentId]);

  const buildExplicitContractSpec = (): CentContractSpec | undefined => {
    if (!specConfirmedByOperator && !overview?.verifiedContractSpec) {
      return undefined;
    }
    if (!specConfirmedByOperator && overview?.verifiedContractSpec) {
      return { ...overview.verifiedContractSpec, verified: false };
    }
    return {
      specId: 'XAUUSD-CENT-CONFIRMED',
      symbol: 'XAUUSD',
      accountType: 'CENT_ACCOUNT',
      accountCurrency: 'USC',
      contractSizeOz: specContractSizeOz,
      centsPerUsd: 100,
      tickSize: 0.01,
      tickValueUsc: specTickValueUsc,
      pipSize: 0.1,
      minLot: 0.01,
      lotStep: 0.01,
      maxLot: 50,
      verified: true,
      source: 'OPERATOR_CONFIRMED_CENT_SPEC',
    };
  };

  const handleGenerateSynthetic = async () => {
    setBusyAction('synth');
    setActionMessage(null);
    try {
      const res = await apiRequest<{
        timeframe: Emp015Timeframe;
        barCount: number;
        seed: number;
        dataClassification: string;
      }>('/api/v1/emp015/synthetic-data/generate', {
        method: 'POST',
        body: JSON.stringify({
          timeframe: synthTimeframe,
          barCount: synthBarCount,
          seed: synthSeed,
          basePrice: 2650,
        }),
      });
      setActionMessage({
        type: 'ok',
        text: `تم توليد وحفظ ${res.barCount} شمعة اختبار اصطناعية (${res.dataClassification}) لإطار ${res.timeframe} بالبذرة ${res.seed}.`,
      });
      await loadOverview();
    } catch (err) {
      setActionMessage({ type: 'err', text: err instanceof Error ? err.message : 'فشل توليد البيانات الاصطناعية.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunEvaluation = async () => {
    setBusyAction('eval');
    setActionMessage(null);
    try {
      const res = await apiRequest<Emp015EvaluationResult>('/api/v1/emp015/evaluate', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: makeIdemKey('UI_EVAL'),
          strategyId: evalStrategyId,
          timeframe: evalTimeframe,
          initialBalanceUsc: evalInitialBalanceUsc,
          dataClassification: evalDataClass,
          contractSpec: buildExplicitContractSpec(),
          strategyParams: {
            versionTag: '1.0.0',
            fastMa,
            slowMa,
            atrPeriod: 14,
            atrMultSl,
            rrRatio,
            rsiPeriod: 14,
            rsiMin: 30,
            rsiMax: 70,
            riskPerTradePct,
          },
          costModel: {
            spreadPips,
            commissionPerLotUsc: commissionPerLotUsc,
            slippagePips,
            swapPerNightUsc: 0,
          },
          purgeBars,
          embargoBars,
          walkForwardFolds,
          monteCarloPaths: mcPaths,
          monteCarloSeed: mcSeed,
          monteCarloTimeoutMs: mcTimeoutMs,
          runSensitivity: true,
          runStressTests: true,
        }),
      });
      setSelectedExperimentId(res.experimentId);
      setActiveTab('evaluation');
      setActionMessage({
        type: res.overallStatus === 'COMPLETED' ? 'ok' : 'warn',
        text:
          res.overallStatus === 'REQUEST_MORE_DATA'
            ? `REQUEST_MORE_DATA: ${res.blockingReasons.join(' | ')}`
            : `اكتمل التقييم ${res.experimentId} بحالة ${res.overallStatus} (${res.dataClassification}) — الاعتماد: ${res.approvalStatus}.`,
      });
      await loadOverview();
    } catch (err) {
      setActionMessage({ type: 'err', text: err instanceof Error ? err.message : 'فشل تشغيل التقييم الكمي.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunMonteCarlo = async () => {
    setBusyAction('mc');
    setActionMessage(null);
    try {
      const res = await apiRequest<{
        mcId: string;
        createdAt: string;
        result: MonteCarloResult;
      }>('/api/v1/emp015/monte-carlo', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: makeIdemKey('UI_MC'),
          experimentId: activeExperiment?.experimentId,
          initialCapitalUsc: mcInitialUsc,
          paths: mcPaths,
          seed: mcSeed,
          timeoutMs: mcTimeoutMs,
        }),
      });
      setActiveMonteCarlo(res);
      setActiveTab('montecarlo');
      setActionMessage({
        type: res.result.status === 'COMPLETED' ? 'ok' : 'warn',
        text: `Monte Carlo (${res.mcId}): ${res.result.completedPaths}/${res.result.requestedPaths} مسار · Seed=${res.result.seed} · P50=${formatUsc(res.result.terminalBalanceQuantilesUsc.p50)}.`,
      });
      await loadOverview();
    } catch (err) {
      setActionMessage({ type: 'err', text: err instanceof Error ? err.message : 'فشل تشغيل محاكاة مونت كارلو.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunVersionComparison = async () => {
    setBusyAction('compare');
    setActionMessage(null);
    try {
      const res = await apiRequest<VersionComparisonResult>('/api/v1/emp015/compare-versions', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: makeIdemKey('UI_CMP'),
          strategyId: evalStrategyId,
          timeframe: evalTimeframe,
          initialBalanceUsc: evalInitialBalanceUsc,
          dataClassification: evalDataClass,
          contractSpec: buildExplicitContractSpec(),
          costModel: {
            spreadPips,
            commissionPerLotUsc,
            slippagePips,
            swapPerNightUsc: 0,
          },
          oldVersion: oldVersionParams,
          newVersion: newVersionParams,
          purgeBars,
          embargoBars,
        }),
      });
      setActiveComparison(res);
      setActiveTab('versions');
      setActionMessage({
        type: res.verdict === 'NEW_IMPROVED_OOS' ? 'ok' : 'warn',
        text: `نتيجة مقارنة الإصدارات (${res.comparisonId}): ${res.verdict}`,
      });
      await loadOverview();
    } catch (err) {
      setActionMessage({ type: 'err', text: err instanceof Error ? err.message : 'فشلت مقارنة الإصدارات.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunSelfTests = async () => {
    setBusyAction('tests');
    setActionMessage(null);
    try {
      const res = await apiRequest<{ tests: Emp015TestExecutionRecord[] }>('/api/v1/emp015/tests/run', {
        method: 'POST',
      });
      const passed = res.tests.filter((t) => t.status === 'PASS').length;
      setActiveTab('tests');
      setActionMessage({
        type: passed === res.tests.length ? 'ok' : 'warn',
        text: `تم تنفيذ حزمة الاختبارات فعلياً: ${passed} ناجح من أصل ${res.tests.length}.`,
      });
      await loadOverview();
    } catch (err) {
      setActionMessage({ type: 'err', text: err instanceof Error ? err.message : 'فشل تشغيل الاختبارات.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestSelfApprovalBlock = async () => {
    setBusyAction('approve_guard');
    setActionMessage(null);
    try {
      await apiRequest('/api/v1/emp015/approve-attempt', {
        method: 'POST',
        body: JSON.stringify({ strategyId: evalStrategyId }),
      });
      setActionMessage({ type: 'err', text: 'تحذير أمني: لم يتم حظر الاعتماد الذاتي!' });
    } catch (err) {
      setActionMessage({
        type: 'ok',
        text: `تم إثبات الحماية الدستورية (HTTP 403): ${err instanceof Error ? err.message : 'محظور'}`,
      });
      await loadOverview();
    } finally {
      setBusyAction(null);
    }
  };

  const passedTestsCount = overview?.tests.filter((t) => t.status === 'PASS').length ?? 0;
  const totalTestsCount = overview?.tests.length ?? 0;

  return (
    <div className="space-y-6">
      {/* Header & Honest Lifecycle Disclosure */}
      <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#9298A5]">
              <span className="font-en font-semibold text-[#D4AF37]">EMP-015</span>
              <span aria-hidden="true">·</span>
              <span>XAUUSD Cent Account (USC)</span>
              <span aria-hidden="true">·</span>
              <span>M15 / H1 / H4</span>
              <span aria-hidden="true">·</span>
              <span>المرجعية: MGR-004 / CEO-001</span>
            </div>
            <h1 className="text-xl font-bold text-[#F5F5F5] sm:text-2xl">
              مهندس الاختبارات والإحصاءات والأداء الكمي
            </h1>
            <p className="text-xs leading-relaxed text-[#9298A5]">
              تقييم كمي محايد قائم على البيانات المفحوصة، التحقق من عدم تسرب البيانات المستقبلية، الفصل الصارم بين البيانات الاصطناعية والحقيقية، محاكاة مونت كارلو ببذرة ثابتة، وحفظ جميع التجارب الفاشلة دون إخفاء.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading || busyAction !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-medium text-[#F5F5F5] transition-colors hover:border-[#D4AF37]/50 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث البيانات</span>
            </button>

            <button
              type="button"
              onClick={() => void handleRunSelfTests()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-medium text-[#F4D675] transition-colors hover:border-[#D4AF37] disabled:opacity-50 whitespace-nowrap"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span>{busyAction === 'tests' ? 'جارٍ التشغيل...' : 'تشغيل الاختبارات التنفيذية'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleRunEvaluation()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] transition-colors hover:bg-[#F4D675] disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{busyAction === 'eval' ? 'جارٍ التقييم...' : 'تشغيل تقييم كمي شامل'}</span>
            </button>
          </div>
        </div>

        {/* Constitutional & State Summary Strip */}
        <div className="mt-5 grid grid-cols-2 gap-4 border-t border-[#292E38] pt-4 text-xs sm:grid-cols-4">
          <div>
            <div className="text-[#9298A5]">حالة التطوير والاختبار</div>
            <div className="font-mono-num mt-1 font-semibold text-[#F4D675]">
              {overview?.lifecycleState ?? 'IMPLEMENTED'} · ({passedTestsCount}/{totalTestsCount} PASS)
            </div>
          </div>
          <div>
            <div className="text-[#9298A5]">سلطة الاعتماد (Approval Authority)</div>
            <div className="mt-1 font-semibold text-[#F2A93B]">
              PENDING_INDEPENDENT_APPROVAL (لا يعتمد ذاتياً)
            </div>
          </div>
          <div>
            <div className="text-[#9298A5]">بيانات السوق الحقيقية (XAUUSD)</div>
            <div className="font-mono-num mt-1 text-[#F5F5F5]" dir="ltr">
              M15: {overview?.dataAvailability.M15.verifiedMarketBars ?? 0} · H1: {overview?.dataAvailability.H1.verifiedMarketBars ?? 0} · H4: {overview?.dataAvailability.H4.verifiedMarketBars ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[#9298A5]">بيانات الاختبار الاصطناعية (SYNTHETIC)</div>
            <div className="font-mono-num mt-1 text-[#F5F5F5]" dir="ltr">
              M15: {overview?.dataAvailability.M15.syntheticTestBars ?? 0} · H1: {overview?.dataAvailability.H1.syntheticTestBars ?? 0} · H4: {overview?.dataAvailability.H4.syntheticTestBars ?? 0}
            </div>
          </div>
        </div>
      </section>

      {/* Action Feedback */}
      {actionMessage && (
        <div
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs ${
            actionMessage.type === 'ok'
              ? 'border-[#20B486]/40 bg-[#20B486]/10 text-[#F5F5F5]'
              : actionMessage.type === 'warn'
                ? 'border-[#F2A93B]/40 bg-[#F2A93B]/10 text-[#F5F5F5]'
                : 'border-[#E34D59]/40 bg-[#E34D59]/10 text-[#F5F5F5]'
          }`}
        >
          <span>{actionMessage.text}</span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            className="text-[#9298A5] hover:text-[#F5F5F5] whitespace-nowrap"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[#292E38] bg-[#11141B] p-1.5">
        {(
          [
            { id: 'overview', label: 'التكامل ومواصفات العقد', icon: Database },
            { id: 'evaluation', label: 'التقييم والانقسامات الزمنية', icon: BarChart3 },
            { id: 'montecarlo', label: 'محاكاة Monte Carlo', icon: Activity },
            { id: 'robustness', label: 'الحساسية والضغط والأنظمة', icon: Sliders },
            { id: 'versions', label: 'مقارنة الإصدارات والأخطاء', icon: GitCompare },
            { id: 'tests', label: 'مختبر الاختبارات الحية', icon: ShieldCheck },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[#D4AF37] text-[#08090D]'
                  : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW, INTEGRATIONS, DATA & CONTRACT SPEC */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Integration Matrix (Honest Statuses) */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 lg:col-span-7">
            <h2 className="mb-1 text-base font-semibold text-[#F5F5F5]">
              01. خريطة التكامل الفعلي وحالات الاتصال
            </h2>
            <p className="mb-4 text-xs text-[#9298A5]">
              يُعرض هنا الاتصال الحقيقي فقط؛ أي مزود غير موثق يظهر بحالة PENDING صريحة مع ذكر السبب.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-2.5 font-medium">الوحدة</th>
                    <th className="py-2.5 font-medium">الحالة</th>
                    <th className="py-2.5 font-medium">التفسير والدليل الفعلي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {(overview?.integrations ?? []).map((item) => (
                    <tr key={item.unitId} className="hover:bg-[#151922]/60">
                      <td className="py-3 font-medium text-[#F5F5F5]">{item.label}</td>
                      <td className="py-3">
                        <span
                          className={`font-mono-num font-semibold ${
                            item.status === 'CONNECTED'
                              ? 'text-[#20B486]'
                              : item.status === 'PENDING'
                                ? 'text-[#F2A93B]'
                                : 'text-[#E34D59]'
                          }`}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="py-3 text-[#9298A5]">{item.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Constitutional Self-Approval Gate Test */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#292E38] pt-4">
              <div className="text-xs text-[#9298A5]">
                فحص البوابة الدستورية: لا يملك EMP-015 صلاحية منح حالة APPROVED لنفسه أو لأي استراتيجية.
              </div>
              <button
                type="button"
                onClick={() => void handleTestSelfApprovalBlock()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-2 rounded-lg border border-[#E34D59]/40 bg-[#151922] px-3 py-1.5 text-xs font-medium text-[#E34D59] hover:bg-[#E34D59]/10 whitespace-nowrap"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>اختبار حظر الاعتماد الذاتي (403)</span>
              </button>
            </div>
          </section>

          {/* Controls: Synthetic Data Generator & Contract Spec Confirmation */}
          <section className="space-y-6 lg:col-span-5">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="mb-1 text-base font-semibold text-[#F5F5F5]">
                02. توليد بيانات اختبار اصطناعية (SYNTHETIC_TEST_DATA)
              </h2>
              <p className="mb-4 text-xs text-[#9298A5]">
                مفصولة تماماً عن البيانات الحقيقية في جدول مستقل وتُوسم صراحة بأنها اصطناعية.
              </p>

              <div className="grid grid-cols-3 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-[#9298A5]">الإطار الزمني</span>
                  <select
                    value={synthTimeframe}
                    onChange={(e) => setSynthTimeframe(e.target.value as Emp015Timeframe)}
                    className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                  >
                    <option value="M15">M15</option>
                    <option value="H1">H1</option>
                    <option value="H4">H4</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[#9298A5]">عدد الشموع</span>
                  <input
                    type="number"
                    min={100}
                    max={2000}
                    value={synthBarCount}
                    onChange={(e) => setSynthBarCount(Number(e.target.value))}
                    className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[#9298A5]">البذرة (Seed)</span>
                  <input
                    type="number"
                    min={1}
                    value={synthSeed}
                    onChange={(e) => setSynthSeed(Number(e.target.value))}
                    className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                  />
                </label>
              </div>

              <button
                type="button"
                onClick={() => void handleGenerateSynthetic()}
                disabled={busyAction !== null}
                className="mt-4 w-full rounded-lg border border-[#D4AF37]/50 bg-[#151922] px-4 py-2 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/10 disabled:opacity-50"
              >
                {busyAction === 'synth' ? 'جارٍ التوليد والحفظ...' : 'توليد وحفظ شموع SYNTHETIC_TEST_DATA'}
              </button>
            </div>

            {/* Cent Account Contract Spec & Cost Model */}
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="mb-1 text-base font-semibold text-[#F5F5F5]">
                03. مواصفات عقد XAUUSD (Cent Account · USC)
              </h2>
              <p className="mb-3 text-xs text-[#9298A5]">
                إذا أُلغي تأكيد العقد ولم يوجد سجل مؤكد من EMP-011، سيرفض المحرك التخمين ويرد بـ REQUEST_MORE_DATA.
              </p>

              <label className="mb-3 flex items-center gap-2.5 text-xs text-[#F5F5F5]">
                <input
                  type="checkbox"
                  checked={specConfirmedByOperator}
                  onChange={(e) => setSpecConfirmedByOperator(e.target.checked)}
                  className="h-4 w-4 accent-[#D4AF37]"
                />
                <span>تأكيد مواصفات عقد Cent Account الصريحة (إلغاء التحديد لاختبار REQUEST_MORE_DATA)</span>
              </label>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-[#9298A5]">حجم العقد (أونصة/لوت)</span>
                  <input
                    type="number"
                    value={specContractSizeOz}
                    onChange={(e) => setSpecContractSizeOz(Number(e.target.value))}
                    className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#9298A5]">قيمة التيك (USC)</span>
                  <input
                    type="number"
                    value={specTickValueUsc}
                    onChange={(e) => setSpecTickValueUsc(Number(e.target.value))}
                    className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                  />
                </label>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: EVALUATION PARAMETERS, SPLITS, LOOK-AHEAD AUDIT, WALK-FORWARD */}
      {activeTab === 'evaluation' && (
        <div className="space-y-6">
          {/* Configuration Form */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#F5F5F5]">
                  إعدادات التقييم الكمي ومنع التحيز الزمني
                </h2>
                <p className="text-xs text-[#9298A5]">
                  فصل تام بين VERIFIED_MARKET_DATA و SYNTHETIC_TEST_DATA مع تطبيق Purging و Embargo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunEvaluation()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{busyAction === 'eval' ? 'جارٍ التنفيذ...' : 'تنفيذ التقييم وحفظ النتيجة'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <label className="space-y-1">
                <span className="text-[#9298A5]">الاستراتيجية</span>
                <select
                  value={evalStrategyId}
                  onChange={(e) => setEvalStrategyId(e.target.value)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                >
                  {(overview?.strategies ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.id} · {s.name}
                    </option>
                  ))}
                  {(!overview || overview.strategies.length === 0) && (
                    <option value="STRAT-001">STRAT-001</option>
                  )}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">الإطار الزمني</span>
                <select
                  value={evalTimeframe}
                  onChange={(e) => setEvalTimeframe(e.target.value as Emp015Timeframe)}
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                >
                  <option value="M15">M15</option>
                  <option value="H1">H1</option>
                  <option value="H4">H4</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">مصدر البيانات</span>
                <select
                  value={evalDataClass}
                  onChange={(e) =>
                    setEvalDataClass(e.target.value as 'SYNTHETIC_TEST_DATA' | 'VERIFIED_MARKET_DATA')
                  }
                  className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                >
                  <option value="SYNTHETIC_TEST_DATA">SYNTHETIC_TEST_DATA</option>
                  <option value="VERIFIED_MARKET_DATA">VERIFIED_MARKET_DATA</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">الرصيد الابتدائي (USC)</span>
                <input
                  type="number"
                  value={evalInitialBalanceUsc}
                  onChange={(e) => setEvalInitialBalanceUsc(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">Purge / Embargo (شموع)</span>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={purgeBars}
                    onChange={(e) => setPurgeBars(Number(e.target.value))}
                    className="font-mono-num w-1/2 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[#F5F5F5]"
                  />
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={embargoBars}
                    onChange={(e) => setEmbargoBars(Number(e.target.value))}
                    className="font-mono-num w-1/2 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[#F5F5F5]"
                  />
                </div>
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">Walk-Forward Folds</span>
                <input
                  type="number"
                  min={2}
                  max={8}
                  value={walkForwardFolds}
                  onChange={(e) => setWalkForwardFolds(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">Fast / Slow MA</span>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    value={fastMa}
                    onChange={(e) => setFastMa(Number(e.target.value))}
                    className="font-mono-num w-1/2 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[#F5F5F5]"
                  />
                  <input
                    type="number"
                    value={slowMa}
                    onChange={(e) => setSlowMa(Number(e.target.value))}
                    className="font-mono-num w-1/2 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[#F5F5F5]"
                  />
                </div>
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">ATR SL Mult / R:R</span>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    step="0.1"
                    value={atrMultSl}
                    onChange={(e) => setAtrMultSl(Number(e.target.value))}
                    className="font-mono-num w-1/2 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[#F5F5F5]"
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={rrRatio}
                    onChange={(e) => setRrRatio(Number(e.target.value))}
                    className="font-mono-num w-1/2 rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[#F5F5F5]"
                  />
                </div>
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">المخاطرة/صفقة (%)</span>
                <input
                  type="number"
                  step="0.1"
                  value={riskPerTradePct}
                  onChange={(e) => setRiskPerTradePct(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">Spread (pips)</span>
                <input
                  type="number"
                  step="0.1"
                  value={spreadPips}
                  onChange={(e) => setSpreadPips(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">العمولة/لوت (USC)</span>
                <input
                  type="number"
                  value={commissionPerLotUsc}
                  onChange={(e) => setCommissionPerLotUsc(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[#9298A5]">الانزلاق (pips)</span>
                <input
                  type="number"
                  step="0.1"
                  value={slippagePips}
                  onChange={(e) => setSlippagePips(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>
            </div>
          </section>

          {/* Active Experiment Result */}
          {!activeExperiment ? (
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
              لم يُسجل أي تقييم كمي حتى الآن. ولّد بيانات اصطناعية أو اختر VERIFIED_MARKET_DATA ثم اضغط "تنفيذ التقييم وحفظ النتيجة".
            </div>
          ) : (
            <div className="space-y-6">
              {/* Experiment Banner + Look-Ahead Audit */}
              <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#292E38] pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#9298A5]">
                      <span className="font-mono-num font-semibold text-[#F4D675]">
                        {activeExperiment.experimentId}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{activeExperiment.strategyId} v{activeExperiment.strategyVersion}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activeExperiment.timeframe}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          activeExperiment.dataClassification === 'VERIFIED_MARKET_DATA'
                            ? 'text-[#20B486] font-semibold'
                            : 'text-[#F2A93B] font-semibold'
                        }
                      >
                        {activeExperiment.dataClassification}
                      </span>
                    </div>
                    <div className="text-xs text-[#9298A5]">
                      الحالة: <span className="font-mono-num font-semibold text-[#F5F5F5]">{activeExperiment.overallStatus}</span>
                      {' · '}
                      الاعتماد: <span className="font-mono-num text-[#F2A93B]">{activeExperiment.approvalStatus}</span>
                      {' · '}
                      البصمة: <span className="font-mono-num text-[#9298A5]" dir="ltr">{activeExperiment.reproducibilityHash.slice(0, 16)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    {activeExperiment.lookAheadAudit.passed ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#20B486]">
                        <CheckCircle2 className="h-4 w-4" />
                        No Look-Ahead Bias: PASS
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#E34D59]">
                        <ShieldAlert className="h-4 w-4" />
                        Look-Ahead Violation Detected
                      </span>
                    )}
                  </div>
                </div>

                {activeExperiment.blockingReasons.length > 0 && (
                  <div className="mt-3 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 p-3 text-xs text-[#F5F5F5]">
                    {activeExperiment.blockingReasons.join(' | ')}
                  </div>
                )}
                {activeExperiment.warnings.length > 0 && (
                  <div className="mt-3 rounded-lg border border-[#F2A93B]/40 bg-[#F2A93B]/10 p-3 text-xs text-[#F5F5F5]">
                    {activeExperiment.warnings.join(' | ')}
                  </div>
                )}

                {activeExperiment.splitAudit && (
                  <div className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-5">
                    <div>
                      <div className="text-[#9298A5]">In-Sample</div>
                      <div className="font-mono-num mt-0.5 text-[#F5F5F5]">
                        {activeExperiment.splitAudit.inSampleRange.barsCount} شمعة
                      </div>
                    </div>
                    <div>
                      <div className="text-[#9298A5]">Purged Gap</div>
                      <div className="font-mono-num mt-0.5 text-[#F2A93B]">
                        {activeExperiment.splitAudit.purgedBeforeValidation} شمعة مستبعدة
                      </div>
                    </div>
                    <div>
                      <div className="text-[#9298A5]">Validation</div>
                      <div className="font-mono-num mt-0.5 text-[#F5F5F5]">
                        {activeExperiment.splitAudit.validationRange.barsCount} شمعة
                      </div>
                    </div>
                    <div>
                      <div className="text-[#9298A5]">Embargo Gap</div>
                      <div className="font-mono-num mt-0.5 text-[#F2A93B]">
                        {activeExperiment.splitAudit.embargoBeforeOos} شمعة حظر زمني
                      </div>
                    </div>
                    <div>
                      <div className="text-[#9298A5]">Out-of-Sample (OOS)</div>
                      <div className="font-mono-num mt-0.5 font-semibold text-[#F4D675]">
                        {activeExperiment.splitAudit.outOfSampleRange.barsCount} شمعة
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* IS / Validation / OOS Unified Accounting */}
              <div className="space-y-4">
                <MetricsSummaryRow label="أداء خارج العينة (Out-of-Sample / OOS)" metrics={activeExperiment.outOfSampleMetrics} />
                <MetricsSummaryRow label="أداء التحقق (Validation)" metrics={activeExperiment.validationMetrics} />
                <MetricsSummaryRow label="أداء داخل العينة (In-Sample / IS)" metrics={activeExperiment.inSampleMetrics} />
              </div>

              {/* Walk-Forward Table */}
              {activeExperiment.walkForwardFolds.length > 0 && (
                <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
                  <h3 className="mb-3 text-sm font-semibold text-[#F5F5F5]">
                    تحليل Walk-Forward المتدحرج (مع Purging و Embargo بين كل نافذة)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead>
                        <tr className="border-b border-[#292E38] text-[#9298A5]">
                          <th className="py-2">النافذة</th>
                          <th className="py-2">شموع Train / Test</th>
                          <th className="py-2">صافي ربح IS</th>
                          <th className="py-2">صافي ربح OOS</th>
                          <th className="py-2">PF (OOS)</th>
                          <th className="py-2">Max DD (OOS)</th>
                          <th className="py-2">التدهور %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292E38]">
                        {activeExperiment.walkForwardFolds.map((fold) => (
                          <tr key={fold.foldNo} className="hover:bg-[#151922]/60">
                            <td className="font-mono-num py-2.5 text-[#F4D675]">Fold #{fold.foldNo}</td>
                            <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                              {fold.trainBars} / {fold.testBars} (P:{fold.purgeBars}, E:{fold.embargoBars})
                            </td>
                            <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                              {formatUsc(fold.inSampleMetrics.netProfitUsc)}
                            </td>
                            <td
                              className={`font-mono-num py-2.5 font-semibold ${
                                fold.outOfSampleMetrics.netProfitUsc >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                              }`}
                              dir="ltr"
                            >
                              {formatUsc(fold.outOfSampleMetrics.netProfitUsc)}
                            </td>
                            <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                              {fold.outOfSampleMetrics.profitFactor ?? 'N/A'}
                            </td>
                            <td className="font-mono-num py-2.5 text-[#E34D59]" dir="ltr">
                              {formatNum(fold.outOfSampleMetrics.maxDrawdownPct)}%
                            </td>
                            <td className="font-mono-num py-2.5 text-[#F2A93B]" dir="ltr">
                              {fold.degradationPct != null ? `${formatNum(fold.degradationPct)}%` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SEEDED MONTE CARLO SIMULATION */}
      {activeTab === 'montecarlo' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#F5F5F5]">
                  محاكاة مونت كارلو ببذرة ثابتة (Reproducible Seeded Monte Carlo)
                </h2>
                <p className="text-xs text-[#9298A5]">
                  الافتراضي 10,000 مسار (100–50,000) مع حارس مهلة الموارد Timeout Guard — النتائج احتمالية وليست ضماناً.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunMonteCarlo()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50 whitespace-nowrap"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>{busyAction === 'mc' ? 'جارٍ التشغيل...' : 'تشغيل محاكاة مونت كارلو'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              <label className="space-y-1">
                <span className="text-[#9298A5]">عدد المسارات (100 - 50,000)</span>
                <input
                  type="number"
                  min={100}
                  max={50000}
                  value={mcPaths}
                  onChange={(e) => setMcPaths(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">البذرة الثابتة (Seed)</span>
                <input
                  type="number"
                  min={1}
                  value={mcSeed}
                  onChange={(e) => setMcSeed(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">مهلة الموارد (ms)</span>
                <input
                  type="number"
                  min={100}
                  max={10000}
                  value={mcTimeoutMs}
                  onChange={(e) => setMcTimeoutMs(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#9298A5]">رأس المال الابتدائي (USC)</span>
                <input
                  type="number"
                  value={mcInitialUsc}
                  onChange={(e) => setMcInitialUsc(Number(e.target.value))}
                  className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-2.5 py-2 text-[#F5F5F5]"
                />
              </label>
            </div>
          </section>

          {(() => {
            const mc = activeMonteCarlo?.result ?? activeExperiment?.monteCarlo ?? null;
            if (!mc) {
              return (
                <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
                  لا توجد محاكاة مونت كارلو معروضة بعد. اضغط "تشغيل محاكاة مونت كارلو" أعلاه.
                </div>
              );
            }

            const maxBucketPct = Math.max(1, ...mc.histogramBuckets.map((b) => b.pct));

            return (
              <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2 text-[#9298A5]">
                    <span className="font-mono-num font-semibold text-[#F4D675]">
                      Seed={mc.seed}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num text-[#F5F5F5]">
                      {mc.completedPaths}/{mc.requestedPaths} مسار
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num">{mc.elapsedMs} ms</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num text-[#20B486]">{mc.status}</span>
                  </div>
                  <div className="text-[#F2A93B]">{mc.disclaimer}</div>
                </div>

                <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4 lg:grid-cols-6">
                  <div>
                    <div className="text-[#9298A5]">احتمال الربح</div>
                    <div dir="ltr" className="font-mono-num mt-1 text-base font-bold text-[#20B486]">
                      {formatNum(mc.probabilityOfProfitPct)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">المتوسط P50 (الرصيد النهائي)</div>
                    <div dir="ltr" className="font-mono-num mt-1 text-base font-bold text-[#F4D675]">
                      {formatUsc(mc.terminalBalanceQuantilesUsc.p50)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">أسوأ 5% (P05)</div>
                    <div dir="ltr" className="font-mono-num mt-1 text-base font-semibold text-[#E34D59]">
                      {formatUsc(mc.terminalBalanceQuantilesUsc.p05)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">أفضل 5% (P95)</div>
                    <div dir="ltr" className="font-mono-num mt-1 text-base font-semibold text-[#20B486]">
                      {formatUsc(mc.terminalBalanceQuantilesUsc.p95)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">تراجع P95 / P99</div>
                    <div dir="ltr" className="font-mono-num mt-1 text-base font-semibold text-[#E34D59]">
                      {formatNum(mc.maxDrawdownPctQuantiles.p95)}% / {formatNum(mc.maxDrawdownPctQuantiles.p99)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">خطر تراجع ≥ 20%</div>
                    <div dir="ltr" className="font-mono-num mt-1 text-base font-semibold text-[#F2A93B]">
                      {formatNum(mc.probabilityOf20PctDrawdownPct)}%
                    </div>
                  </div>
                </div>

                {/* SVG Histogram Distribution */}
                {mc.histogramBuckets.length > 0 && (
                  <div className="border-t border-[#292E38] pt-4">
                    <div className="mb-3 text-xs font-medium text-[#9298A5]">
                      توزيع عدم اليقين للرصيد النهائي عبر المسارات (USC)
                    </div>
                    <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
                      {mc.histogramBuckets.map((b, idx) => {
                        const heightPct = Math.max(4, Math.round((b.pct / maxBucketPct) * 100));
                        return (
                          <div key={idx} className="flex flex-col items-center justify-end gap-1.5">
                            <div className="font-mono-num text-[10px] text-[#9298A5]">
                              {formatNum(b.pct, 1)}%
                            </div>
                            <div className="flex h-28 w-full items-end rounded bg-[#08090D] p-1">
                              <div
                                className="w-full rounded-sm bg-[#D4AF37]"
                                style={{ height: `${heightPct}%` }}
                              />
                            </div>
                            <div className="font-mono-num text-center text-[9px] text-[#9298A5]" dir="ltr">
                              {Math.round(b.minUsc)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            );
          })()}
        </div>
      )}

      {/* TAB 4: PARAMETER SENSITIVITY, STRESS TESTING (1x..5x), 7 MARKET REGIMES */}
      {activeTab === 'robustness' && (
        <div className="space-y-6">
          {!activeExperiment ? (
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
              شغّل تقييماً كمياً أولاً لعرض مصفوفة حساسية الإعدادات، اختبارات الضغط 1x–5x، وتحليل حالات السوق السبع.
            </div>
          ) : (
            <>
              {/* Spread & Slippage Stress Testing */}
              <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
                <h2 className="mb-1 text-base font-semibold text-[#F5F5F5]">
                  اختبار الضغط للسبريد والانزلاق السعري (Spread & Slippage Stress 1x → 5x)
                </h2>
                <p className="mb-4 text-xs text-[#9298A5]">
                  قياس صمود الاستراتيجية خارج العينة عند تضاعف تكاليف التنفيذ حتى 5 أضعاف.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-[#292E38] text-[#9298A5]">
                        <th className="py-2">السيناريو</th>
                        <th className="py-2">السبريد / الانزلاق الفعلي</th>
                        <th className="py-2">صافي الربح (USC)</th>
                        <th className="py-2">Profit Factor</th>
                        <th className="py-2">Max DD %</th>
                        <th className="py-2">الصمود</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {activeExperiment.stressTests.map((s) => (
                        <tr key={s.scenarioName} className="hover:bg-[#151922]/60">
                          <td className="py-2.5 font-medium text-[#F5F5F5]">{s.scenarioName}</td>
                          <td className="font-mono-num py-2.5 text-[#9298A5]" dir="ltr">
                            {s.effectiveSpreadPips} / {s.effectiveSlippagePips} pips
                          </td>
                          <td
                            className={`font-mono-num py-2.5 font-semibold ${
                              s.metrics.netProfitUsc >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                            }`}
                            dir="ltr"
                          >
                            {formatUsc(s.metrics.netProfitUsc)}
                          </td>
                          <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                            {s.metrics.profitFactor ?? 'N/A'}
                          </td>
                          <td className="font-mono-num py-2.5 text-[#E34D59]" dir="ltr">
                            {formatNum(s.metrics.maxDrawdownPct)}%
                          </td>
                          <td className="font-mono-num py-2.5">
                            <span className={s.survivalPassed ? 'text-[#20B486]' : 'text-[#E34D59]'}>
                              {s.survivalPassed ? 'SURVIVED' : 'FAILED'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Parameter Sensitivity Grid */}
              {activeExperiment.parameterSensitivity && (
                <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold text-[#F5F5F5]">
                        تحليل حساسية المعاملات (Parameter Sensitivity Grid)
                      </h2>
                      <p className="text-xs text-[#9298A5]">
                        التحقق من استقرار الأداء عبر تغيّر معاملات المتوسطات ومضاعف وقف الخسارة.
                      </p>
                    </div>
                    <div className="font-mono-num text-xs text-[#F4D675]">
                      استقرار الشبكة: {activeExperiment.parameterSensitivity.stabilityScore}%
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead>
                        <tr className="border-b border-[#292E38] text-[#9298A5]">
                          <th className="py-2">Fast / Slow MA</th>
                          <th className="py-2">ATR Mult / R:R</th>
                          <th className="py-2">الصفقات</th>
                          <th className="py-2">صافي الربح (USC)</th>
                          <th className="py-2">Profit Factor</th>
                          <th className="py-2">Max DD %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#292E38]">
                        {activeExperiment.parameterSensitivity.cells.map((c, i) => (
                          <tr key={i} className="hover:bg-[#151922]/60">
                            <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                              {c.fastMa} / {c.slowMa}
                            </td>
                            <td className="font-mono-num py-2.5 text-[#9298A5]" dir="ltr">
                              {c.atrMultSl}x / {c.rrRatio}
                            </td>
                            <td className="font-mono-num py-2.5 text-[#F5F5F5]">{c.tradeCount}</td>
                            <td
                              className={`font-mono-num py-2.5 font-semibold ${
                                c.netProfitUsc >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                              }`}
                              dir="ltr"
                            >
                              {formatUsc(c.netProfitUsc)}
                            </td>
                            <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                              {c.profitFactor ?? 'N/A'}
                            </td>
                            <td className="font-mono-num py-2.5 text-[#E34D59]" dir="ltr">
                              {formatNum(c.maxDrawdownPct)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* 7 Market Regimes Breakdown */}
              <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
                <h2 className="mb-1 text-base font-semibold text-[#F5F5F5]">
                  الأداء عبر حالات السوق السبع (7 Market Regimes)
                </h2>
                <p className="mb-4 text-xs text-[#9298A5]">
                  تصنيف سببي خالٍ من التسرب المستقبلي لكل شمعة وصفقة عبر الأنظمة السبعة.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-[#292E38] text-[#9298A5]">
                        <th className="py-2">حالة السوق</th>
                        <th className="py-2">عدد الشموع</th>
                        <th className="py-2">عدد الصفقات</th>
                        <th className="py-2">صافي الربح (USC)</th>
                        <th className="py-2">Win Rate %</th>
                        <th className="py-2">Profit Factor</th>
                        <th className="py-2">Max DD %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292E38]">
                      {activeExperiment.regimeBreakdown.map((r) => (
                        <tr key={r.regime} className="hover:bg-[#151922]/60">
                          <td className="py-2.5 font-medium text-[#F5F5F5]">
                            {REGIME_LABELS_AR[r.regime] ?? r.regime}
                          </td>
                          <td className="font-mono-num py-2.5 text-[#9298A5]">{r.barsCount}</td>
                          <td className="font-mono-num py-2.5 text-[#F5F5F5]">{r.tradeCount}</td>
                          <td
                            className={`font-mono-num py-2.5 font-semibold ${
                              r.netProfitUsc >= 0 ? 'text-[#20B486]' : 'text-[#E34D59]'
                            }`}
                            dir="ltr"
                          >
                            {formatUsc(r.netProfitUsc)}
                          </td>
                          <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                            {formatNum(r.winRatePct)}%
                          </td>
                          <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                            {r.profitFactor ?? 'N/A'}
                          </td>
                          <td className="font-mono-num py-2.5 text-[#E34D59]" dir="ltr">
                            {formatNum(r.maxDrawdownPct)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* TAB 5: VERSION COMPARISON & UNHIDDEN EXPERIMENTS / ERRORS LEDGER */}
      {activeTab === 'versions' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#F5F5F5]">
                  مقارنة الإصدارات: OLD_VERSION مقابل NEW_VERSION
                </h2>
                <p className="text-xs text-[#9298A5]">
                  تقييم موضوعي خارج العينة + تحت ضغط السبريد، مع حفظ جميع المقارنات الفاشلة في SQLite دون حذف.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunVersionComparison()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50 whitespace-nowrap"
              >
                <GitCompare className="h-3.5 w-3.5" />
                <span>{busyAction === 'compare' ? 'جارٍ المقارنة...' : 'تشغيل مقارنة الإصدارات'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
              <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-4 space-y-3">
                <div className="font-semibold text-[#9298A5]">OLD_VERSION</div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[#9298A5]">الإصدار</span>
                    <input
                      value={oldVersionParams.versionTag}
                      onChange={(e) => setOldVersionParams({ ...oldVersionParams, versionTag: e.target.value })}
                      className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2 py-1.5 text-[#F5F5F5]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#9298A5]">Fast / Slow</span>
                    <div className="flex gap-1">
                      <input
                        type="number"
                        value={oldVersionParams.fastMa}
                        onChange={(e) => setOldVersionParams({ ...oldVersionParams, fastMa: Number(e.target.value) })}
                        className="font-mono-num w-1/2 rounded border border-[#292E38] bg-[#11141B] px-1.5 py-1.5 text-[#F5F5F5]"
                      />
                      <input
                        type="number"
                        value={oldVersionParams.slowMa}
                        onChange={(e) => setOldVersionParams({ ...oldVersionParams, slowMa: Number(e.target.value) })}
                        className="font-mono-num w-1/2 rounded border border-[#292E38] bg-[#11141B] px-1.5 py-1.5 text-[#F5F5F5]"
                      />
                    </div>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#9298A5]">R:R</span>
                    <input
                      type="number"
                      step="0.1"
                      value={oldVersionParams.rrRatio}
                      onChange={(e) => setOldVersionParams({ ...oldVersionParams, rrRatio: Number(e.target.value) })}
                      className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2 py-1.5 text-[#F5F5F5]"
                    />
                  </label>
                </div>
              </div>

              <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-4 space-y-3">
                <div className="font-semibold text-[#F4D675]">NEW_VERSION</div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[#9298A5]">الإصدار</span>
                    <input
                      value={newVersionParams.versionTag}
                      onChange={(e) => setNewVersionParams({ ...newVersionParams, versionTag: e.target.value })}
                      className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2 py-1.5 text-[#F5F5F5]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#9298A5]">Fast / Slow</span>
                    <div className="flex gap-1">
                      <input
                        type="number"
                        value={newVersionParams.fastMa}
                        onChange={(e) => setNewVersionParams({ ...newVersionParams, fastMa: Number(e.target.value) })}
                        className="font-mono-num w-1/2 rounded border border-[#292E38] bg-[#11141B] px-1.5 py-1.5 text-[#F5F5F5]"
                      />
                      <input
                        type="number"
                        value={newVersionParams.slowMa}
                        onChange={(e) => setNewVersionParams({ ...newVersionParams, slowMa: Number(e.target.value) })}
                        className="font-mono-num w-1/2 rounded border border-[#292E38] bg-[#11141B] px-1.5 py-1.5 text-[#F5F5F5]"
                      />
                    </div>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[#9298A5]">R:R</span>
                    <input
                      type="number"
                      step="0.1"
                      value={newVersionParams.rrRatio}
                      onChange={(e) => setNewVersionParams({ ...newVersionParams, rrRatio: Number(e.target.value) })}
                      className="font-mono-num w-full rounded border border-[#292E38] bg-[#11141B] px-2 py-1.5 text-[#F5F5F5]"
                    />
                  </label>
                </div>
              </div>
            </div>

            {activeComparison && (
              <div className="mt-5 border-t border-[#292E38] pt-4 text-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono-num font-semibold text-[#F4D675]">
                    {activeComparison.comparisonId} · {activeComparison.oldVersion.versionTag} → {activeComparison.newVersion.versionTag}
                  </span>
                  <span
                    className={`font-mono-num font-semibold ${
                      activeComparison.verdict === 'NEW_IMPROVED_OOS'
                        ? 'text-[#20B486]'
                        : activeComparison.verdict === 'NEW_DEGRADED_OR_REJECTED'
                          ? 'text-[#E34D59]'
                          : 'text-[#F2A93B]'
                    }`}
                  >
                    {activeComparison.verdict}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                  <div>
                    <div className="text-[#9298A5]">فرق صافي الربح (OOS)</div>
                    <div dir="ltr" className="font-mono-num mt-0.5 text-[#F5F5F5]">
                      {formatUsc(activeComparison.deltas.netProfitDeltaUsc)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">فرق Profit Factor</div>
                    <div dir="ltr" className="font-mono-num mt-0.5 text-[#F5F5F5]">
                      {activeComparison.deltas.profitFactorDelta ?? 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">فرق التراجع الأعظمي</div>
                    <div dir="ltr" className="font-mono-num mt-0.5 text-[#F5F5F5]">
                      {formatNum(activeComparison.deltas.maxDrawdownPctDelta)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">فرق التوقع الرياضي</div>
                    <div dir="ltr" className="font-mono-num mt-0.5 text-[#F5F5F5]">
                      {formatUsc(activeComparison.deltas.expectancyDeltaUsc)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#9298A5]">فرق عدد الصفقات</div>
                    <div dir="ltr" className="font-mono-num mt-0.5 text-[#F5F5F5]">
                      {activeComparison.deltas.tradeCountDelta}
                    </div>
                  </div>
                </div>
                <div className="text-[#9298A5]">{activeComparison.notes.join(' | ')}</div>
              </div>
            )}
          </section>

          {/* Complete Experiment Ledger (including FAILED / REQUEST_MORE_DATA) */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <h3 className="mb-3 text-sm font-semibold text-[#F5F5F5]">
              سجل التجارب الكمي المحفوظ (يحفظ التجارب الفاشلة والناجحة دون إخفاء)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-2">رقم التجربة</th>
                    <th className="py-2">الاستراتيجية / الإطار</th>
                    <th className="py-2">تصنيف البيانات</th>
                    <th className="py-2">الحالة</th>
                    <th className="py-2">صافي OOS (USC)</th>
                    <th className="py-2">PF</th>
                    <th className="py-2">الاعتماد</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {(overview?.experiments ?? []).map((exp) => (
                    <tr
                      key={exp.experimentId}
                      onClick={() => {
                        setSelectedExperimentId(exp.experimentId);
                        setActiveTab('evaluation');
                      }}
                      className="cursor-pointer hover:bg-[#151922]"
                    >
                      <td className="font-mono-num py-2.5 text-[#F4D675]">{exp.experimentId}</td>
                      <td className="py-2.5 text-[#F5F5F5]">
                        {exp.strategyId} · {exp.timeframe}
                      </td>
                      <td className="font-mono-num py-2.5 text-[#9298A5]">{exp.dataClassification}</td>
                      <td className="font-mono-num py-2.5 text-[#F5F5F5]">{exp.overallStatus}</td>
                      <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                        {formatUsc(exp.outOfSampleMetrics?.netProfitUsc)}
                      </td>
                      <td className="font-mono-num py-2.5 text-[#F5F5F5]" dir="ltr">
                        {exp.outOfSampleMetrics?.profitFactor ?? 'N/A'}
                      </td>
                      <td className="font-mono-num py-2.5 text-[#F2A93B]">{exp.approvalStatus}</td>
                    </tr>
                  ))}
                  {(!overview || overview.experiments.length === 0) && (
                    <tr>
                      <td colSpan={7} className="py-4 text-center text-[#9298A5]">
                        لا توجد تجارب محفوظة بعد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Errors Registry */}
          <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#F5F5F5]">
              <AlertTriangle className="h-4 w-4 text-[#F2A93B]" />
              <span>سجل الأخطاء والحوادث الكمية والأمنية (emp015_errors)</span>
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-[#292E38] text-[#9298A5]">
                    <th className="py-2">المعرف</th>
                    <th className="py-2">التصنيف</th>
                    <th className="py-2">الخطورة</th>
                    <th className="py-2">التفاصيل</th>
                    <th className="py-2">الوقت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {(overview?.errors ?? []).map((err) => (
                    <tr key={err.error_id} className="hover:bg-[#151922]/60">
                      <td className="font-mono-num py-2.5 text-[#9298A5]">{err.error_id}</td>
                      <td className="font-mono-num py-2.5 text-[#F2A93B]">{err.category}</td>
                      <td className="font-mono-num py-2.5 text-[#E34D59]">{err.severity}</td>
                      <td className="py-2.5 text-[#F5F5F5]">{err.message}</td>
                      <td className="font-mono-num py-2.5 text-[#9298A5]" dir="ltr">
                        {err.created_at.slice(0, 19).replace('T', ' ')}
                      </td>
                    </tr>
                  ))}
                  {(!overview || overview.errors.length === 0) && (
                    <tr>
                      <td colSpan={5} className="py-4 text-center text-[#9298A5]">
                        لا توجد أخطاء مسجلة.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 6: LIVE TEST EXECUTION LAB */}
      {activeTab === 'tests' && (
        <section className="rounded-xl border border-[#292E38] bg-[#11141B] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#F5F5F5]">
                مختبر الاختبارات التحققية الحية (EMP-015 Live Verification Suite)
              </h2>
              <p className="text-xs text-[#9298A5]">
                تظهر كل حالة على حقيقتها (NOT_RUN / PASS / FAIL) مع دليل التنفيذ الفعلي وزمن التنفيذ من SQLite.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleRunSelfTests()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675] disabled:opacity-50 whitespace-nowrap"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span>{busyAction === 'tests' ? 'جارٍ التشغيل...' : 'تشغيل الاختبارات العشرة الآن'}</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-[#292E38] text-[#9298A5]">
                  <th className="py-2.5">الاختبار</th>
                  <th className="py-2.5">الفئة</th>
                  <th className="py-2.5">الوصف</th>
                  <th className="py-2.5">الحالة</th>
                  <th className="py-2.5">الدليل الفعلي</th>
                  <th className="py-2.5">المدة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]">
                {(overview?.tests ?? []).map((t) => (
                  <tr key={t.testId} className="hover:bg-[#151922]/60">
                    <td className="font-mono-num py-3 text-[#F4D675]">{t.testId}</td>
                    <td className="font-mono-num py-3 text-[#9298A5]">{t.category}</td>
                    <td className="py-3 font-medium text-[#F5F5F5]">{t.titleAr}</td>
                    <td className="font-mono-num py-3 font-semibold">
                      <span
                        className={
                          t.status === 'PASS'
                            ? 'text-[#20B486]'
                            : t.status === 'FAIL'
                              ? 'text-[#E34D59]'
                              : 'text-[#F2A93B]'
                        }
                      >
                        {t.status}
                      </span>
                    </td>
                    <td className="font-mono-num py-3 text-[#9298A5]" dir="ltr">
                      {t.evidence}
                    </td>
                    <td className="font-mono-num py-3 text-[#9298A5]" dir="ltr">
                      {t.durationMs} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
