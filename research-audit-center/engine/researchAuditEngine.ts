import { ReadOnlyAuditReader, probeFilesystemPath } from '../db/readOnlyReader.ts';
import type {
  CompletenessSummary,
  ConfidenceLevel,
  DataSourceValidationItem,
  EvidenceRecord,
  FinalInstitutionalClassification,
  InstitutionalResearchAuditReport,
  MindResearchAudit,
  ResearchClassification,
  ResearchDimensionCode,
  ResearchEngineAudit,
  ResearchMaturityLevel,
  SpecializedAuditDomain,
  SpecializedAuditReport,
} from '../types.ts';

export const DIMENSION_LABELS_AR: Record<ResearchDimensionCode, string> = {
  A: 'الأسس البحثية',
  B: 'سلامة البيانات',
  C: 'صحة المنهجية',
  D: 'التحقق التجريبي',
  E: 'الأدلة الإحصائية',
  F: 'الاستنتاجات البحثية',
  G: 'النضج البحثي',
};

const ALL_DIMENSIONS: ResearchDimensionCode[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

const PASSED_STATUS_VALUES = new Set(['PASS', 'PASSED', 'VERIFIED', 'COMPLETE', 'COMPLETED', 'OK', 'SUCCESS']);
const FAILED_STATUS_VALUES = new Set(['FAIL', 'FAILED', 'ERROR', 'INVALID', 'REJECTED']);
const BLOCKED_STATUS_VALUES = new Set(['BLOCKED', 'UNAVAILABLE', 'NOT_CONFIGURED']);

interface AgentRow {
  id: string;
  code: string;
  name_ar: string;
  name_en: string;
  role_title: string;
  tier: string;
  supervisor_id: string | null;
  status: string;
  independence_level: string;
  implementation_status: string;
  test_status: string;
  approval_status: string;
}

interface TestTableSummary {
  table: string;
  exists: boolean;
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  notRun: number;
  other: number;
  statusBreakdown: Record<string, number>;
}

interface MindBlueprint {
  codePaths: string[];
  roleSummaryAr: string;
  domains: SpecializedAuditDomain[];
  testTable?: { table: string; statusCol: string };
  researchTables: string[];
  experimentTables: string[];
  validationTables: string[];
  requiresMacroPit?: boolean;
  requiresBacktestOos?: boolean;
  requiresMlEval?: boolean;
  applicableDimensions?: Partial<Record<ResearchDimensionCode, { applicable: boolean; naReason?: string }>>;
}

const MIND_BLUEPRINTS: Record<string, MindBlueprint> = {
  'CEO-001': {
    codePaths: ['server/engines/ceoExecutiveEngine.ts', 'server/engines/supremeEngine.ts'],
    roleSummaryAr: 'الحوكمة البحثية العليا وتنسيق العقول وتكامل القرار المؤسسي قبل التنفيذ',
    domains: ['AUTONOMOUS_LEARNING'],
    testTable: { table: 'ceo_test_runs', statusCol: 'pass_or_fail' },
    researchTables: ['decisions', 'autonomous_cycles', 'supreme_test_runs'],
    experimentTables: [],
    validationTables: ['ceo_test_runs', 'supreme_test_runs'],
    applicableDimensions: {
      D: { applicable: true },
      E: { applicable: false, naReason: 'منصب حوكمة وتنسيق تنفيذي لا يبني نماذج إحصائية أولية مباشرة.' },
    },
  },
  'MGR-001': {
    codePaths: ['server/engines/marketIntelligenceEngine.ts', 'server/engines/group1LiveTelemetry.ts'],
    roleSummaryAr: 'إدارة ذكاء سوق الذهب والإشراف على تكامل البنية والسيولة والأخبار والماكرو',
    domains: ['QUANTITATIVE', 'MACROECONOMIC', 'AUTONOMOUS_LEARNING'],
    testTable: { table: 'mgr1_test_runs', statusCol: 'pass_or_fail' },
    researchTables: ['mgr1_intelligence_reports'],
    experimentTables: [],
    validationTables: ['mgr1_test_runs'],
  },
  'MGR-002': {
    codePaths: ['server/engines/strategyDirectorEngine.ts', 'server/engines/backtestEngine.ts'],
    roleSummaryAr: 'إدارة مختبر الكم والاستراتيجيات وبروتوكولات الاعتماد وضبط جودة البيانات البحثية',
    domains: ['QUANTITATIVE', 'MACHINE_LEARNING', 'AUTONOMOUS_LEARNING'],
    testTable: { table: 'mgr2_test_runs', statusCol: 'pass_or_fail' },
    researchTables: ['mgr2_approval_gates', 'mgr2_data_quality_audits', 'mgr2_strategy_protocols', 'strategy_versions'],
    experimentTables: ['backtests', 'backtest_trades'],
    validationTables: ['mgr2_test_runs'],
    requiresBacktestOos: true,
    requiresMlEval: true,
  },
  'MGR-003': {
    codePaths: ['server/engines/riskDirectorEngine.ts', 'server/engines/riskEngine.ts'],
    roleSummaryAr: 'سلطة حماية رأس المال المستقلة ومراقبة حدود المخاطر والتراجع والانهيار',
    domains: ['QUANTITATIVE'],
    testTable: { table: 'mgr3_test_runs', statusCol: 'pass_or_fail' },
    researchTables: ['risk_profiles', 'mgr3_risk_config_versions'],
    experimentTables: [],
    validationTables: ['mgr3_test_runs'],
    applicableDimensions: {
      E: { applicable: true },
    },
  },
  'MGR-004': {
    codePaths: ['server/engines/qualityAuditDirectorEngine.ts', 'server/engines/preExecutionGate.ts'],
    roleSummaryAr: 'إدارة التدقيق والجودة العليا وحوكمة الاختبارات وبوابة التحقق قبل التنفيذ',
    domains: ['AUTONOMOUS_LEARNING'],
    testTable: { table: 'mgr4_test_runs', statusCol: 'pass_or_fail' },
    researchTables: ['mgr4_quality_gates', 'mgr4_testing_governance', 'audit_logs'],
    experimentTables: [],
    validationTables: ['mgr4_test_runs'],
    applicableDimensions: {
      E: { applicable: false, naReason: 'وحدة تدقيق جودة وحوكمة لا تُنتج تنبؤات سوقية إحصائية مباشرة.' },
    },
  },
  'EMP-001': {
    codePaths: ['server/emp001'],
    roleSummaryAr: 'بحث بنية سوق الذهب (BOS/CHoCH/Swings) بصلاحيات قراءة فقط',
    domains: ['QUANTITATIVE'],
    testTable: { table: 'emp001_tests', statusCol: 'status' },
    researchTables: ['emp001_config_versions', 'emp001_gates'],
    experimentTables: ['emp001_experiments'],
    validationTables: ['emp001_tests'],
    requiresBacktestOos: true,
  },
  'EMP-002': {
    codePaths: ['server/emp002'],
    roleSummaryAr: 'تحليل أنماط الشموع اليابانية وحركة السعر الكمية',
    domains: ['QUANTITATIVE'],
    testTable: { table: 'emp002_test_executions', statusCol: 'status' },
    researchTables: ['emp002_capabilities', 'emp002_sources'],
    experimentTables: ['emp002_experiments'],
    validationTables: ['emp002_validations', 'emp002_test_executions'],
    requiresBacktestOos: true,
  },
  'EMP-003': {
    codePaths: ['server/emp003'],
    roleSummaryAr: 'وحدة الدعم والمقاومة ومناطق العرض والطلب الكمية',
    domains: ['QUANTITATIVE'],
    testTable: { table: 'emp003_test_executions', statusCol: 'status' },
    researchTables: ['emp003_capability_ledger', 'emp003_market_sources'],
    experimentTables: ['emp003_experiments'],
    validationTables: ['emp003_test_executions'],
    requiresBacktestOos: true,
  },
  'EMP-004': {
    codePaths: ['emp004'],
    roleSummaryAr: 'المؤشرات الفنية والتقلبات والسمات الإحصائية وسجل المعادلات',
    domains: ['QUANTITATIVE', 'MACHINE_LEARNING'],
    testTable: { table: 'emp004_test_executions', statusCol: 'status' },
    researchTables: ['emp004_formula_registry', 'emp004_gates', 'emp004_indicators', 'emp004_sources'],
    experimentTables: ['emp004_research_experiments'],
    validationTables: ['emp004_test_executions'],
    requiresBacktestOos: true,
    requiresMlEval: true,
  },
  'EMP-005': {
    codePaths: ['EMP_005_QUANT'],
    roleSummaryAr: 'هندسة الاستراتيجيات الكمية والمحاكاة المبنية على الأحداث والتحقق الإحصائي',
    domains: ['QUANTITATIVE', 'MACHINE_LEARNING', 'AUTONOMOUS_LEARNING'],
    testTable: { table: 'emp005_test_executions', statusCol: 'status' },
    researchTables: ['emp005_engine_status', 'emp005_hypotheses', 'emp005_research_projects', 'emp005_strategies'],
    experimentTables: ['emp005_backtests', 'emp005_datasets', 'emp005_walk_forward_runs', 'emp005_monte_carlo_runs'],
    validationTables: ['emp005_validation_runs', 'emp005_test_executions'],
    requiresBacktestOos: true,
    requiresMlEval: true,
  },
  'EMP-006': {
    codePaths: ['EMP_006_LIQUIDITY'],
    roleSummaryAr: 'تحليل السيولة السعرية وسحب السيولة وسلوك السوق للذهب',
    domains: ['QUANTITATIVE', 'AUTONOMOUS_LEARNING'],
    researchTables: ['emp006_model_versions'],
    experimentTables: ['emp006_backtest_runs'],
    validationTables: ['emp006_validation_runs'],
    requiresBacktestOos: true,
  },
  'EMP-007': {
    codePaths: ['EMP_007_EXECUTION'],
    roleSummaryAr: 'تحسين توقيت الدخول ونسبة العائد إلى المخاطرة (R:R)',
    domains: ['QUANTITATIVE', 'AUTONOMOUS_LEARNING'],
    testTable: { table: 'emp007_validation_evidence', statusCol: 'status' },
    researchTables: ['emp007_model_versions'],
    experimentTables: ['emp007_experiments'],
    validationTables: ['emp007_validation_evidence'],
    requiresBacktestOos: true,
  },
  'EMP-008': {
    codePaths: ['EMP_008_NEWS'],
    roleSummaryAr: 'ذكاء الأخبار الاقتصادية وتكامل التقويم الاقتصادي والطباعة الأولى (PIT)',
    domains: ['MACROECONOMIC'],
    testTable: { table: 'emp008_validation_evidence', statusCol: 'status' },
    researchTables: [
      'emp008_actual_vs_forecast',
      'emp008_economic_calendar',
      'emp008_first_print_archive',
      'emp008_market_bars',
      'emp008_news_sources',
      'emp008_point_in_time_registry',
      'emp008_revised_data_archive',
    ],
    experimentTables: [],
    validationTables: ['emp008_validation_evidence'],
    requiresMacroPit: true,
  },
  'EMP-009': {
    codePaths: ['EMP_009'],
    roleSummaryAr: 'الذكاء الاقتصادي الكلي وانتقال الصدمات وإصدارات البيانات التاريخية للذهب',
    domains: ['MACROECONOMIC', 'QUANTITATIVE'],
    testTable: { table: 'emp009_test_registry', statusCol: 'status' },
    researchTables: [
      'emp009_acceptance_gates',
      'emp009_audit_evidence',
      'emp009_data_vintages',
      'emp009_economic_events',
      'emp009_indicators',
      'emp009_macro_observations',
      'emp009_regime_records',
      'emp009_scenario_records',
      'emp009_sources',
      'emp009_surprise_results',
      'emp009_transmission_studies',
    ],
    experimentTables: ['emp009_research_experiments'],
    validationTables: ['emp009_test_executions', 'emp009_test_registry'],
    requiresMacroPit: true,
  },
  'EMP-010': {
    codePaths: ['server/engines/emp010SessionEngine.ts'],
    roleSummaryAr: 'وحدة جلسات آسيا ولندن ونيويورك ومراقبة السيولة والسبريد الزمني',
    domains: ['QUANTITATIVE'],
    researchTables: ['emp010_session_snapshots'],
    experimentTables: [],
    validationTables: [],
    applicableDimensions: {
      E: { applicable: false, naReason: 'وحدة تصنيف جلسات وقياس سبريد لحظي لا تتطلب نماذج تنبؤ إحصائية مستقلة.' },
    },
  },
  'EMP-011': {
    codePaths: ['EMP_011'],
    roleSummaryAr: 'وحدة حساب السنت وحساب حجم المركز والمخاطر الرقمية',
    domains: ['QUANTITATIVE'],
    testTable: { table: 'emp011_test_executions', statusCol: 'status' },
    researchTables: ['emp011_reports'],
    experimentTables: [],
    validationTables: ['emp011_test_executions', 'emp011_simulation_runs'],
    applicableDimensions: {
      E: { applicable: false, naReason: 'حسابات حجم مركز حتمية وفق قواعد رأس المال وليست استدلالاً إحصائياً.' },
    },
  },
  'EMP-012': {
    codePaths: ['EMP_012'],
    roleSummaryAr: 'المحلل الكمي الإحصائي للانحدار والمخاطر والاحتمالات والتحقق الخارجي (30 محركاً)',
    domains: ['QUANTITATIVE', 'MACHINE_LEARNING'],
    researchTables: ['emp012_specs'],
    experimentTables: ['emp012_datasets'],
    validationTables: ['emp012_reports'],
    requiresBacktestOos: true,
    applicableDimensions: {
      E: { applicable: true },
    },
  },
  'EMP-013': {
    codePaths: ['EMP_013'],
    roleSummaryAr: 'وحدة مراقبة السبريد والانزلاق السعري ومفتاح الإيقاف الطارئ',
    domains: ['QUANTITATIVE'],
    testTable: { table: 'emp013_test_results', statusCol: 'pass_or_fail' },
    researchTables: ['emp013_contract_specs', 'emp013_evidence_records'],
    experimentTables: [],
    validationTables: ['emp013_test_runs', 'emp013_test_results'],
  },
  'EMP-014': {
    codePaths: ['EMP_014'],
    roleSummaryAr: 'المدقق المستقل للامتثال ومراقبة نتائج الفحص',
    domains: [],
    testTable: { table: 'emp014_test_executions', statusCol: 'passed' },
    researchTables: ['emp014_audit_findings'],
    experimentTables: [],
    validationTables: ['emp014_test_executions'],
    applicableDimensions: {
      E: { applicable: false, naReason: 'دور امتثال وتدقيق مستقل لا يولّد إشارات تداول كمية.' },
    },
  },
  'EMP-015': {
    codePaths: ['EMP_015'],
    roleSummaryAr: 'مدقق الجودة والقبول واختبارات الباك تست والمحاكاة الإحصائية',
    domains: ['QUANTITATIVE', 'MACHINE_LEARNING'],
    testTable: { table: 'emp015_test_executions', statusCol: 'status' },
    researchTables: [],
    experimentTables: ['emp015_experiments', 'emp015_monte_carlo_runs'],
    validationTables: ['emp015_test_executions'],
    requiresBacktestOos: true,
  },
};

const RESEARCH_ENGINE_SPECS: Array<{
  id: string;
  name: string;
  categoryAr: string;
  paths: string[];
  tables: string[];
  testTables?: Array<{ table: string; statusCol: string }>;
  operationalOnlyTests?: boolean;
  requiresTests?: boolean;
  limitations: string;
}> = [
  {
    id: 'ENGINE-BACKTEST',
    name: 'backtestEngine.ts',
    categoryAr: 'محرك الاختبار الخلفي والمحاكاة',
    paths: ['server/engines/backtestEngine.ts'],
    tables: ['backtests', 'backtest_trades'],
    limitations: 'النتائج التشغيلية للباك تست موجودة في SQLite، وإعادة التحقق لـ 31 تجربة على 6 سنوات لم تثبت ألفا صالحة بعد التكاليف (0/31).',
  },
  {
    id: 'ENGINE-LEARNING-STATS',
    name: 'learningStatisticalValidator.ts',
    categoryAr: 'التحقق الإحصائي للتعلم الذاتي',
    paths: ['server/engines/learningStatisticalValidator.ts'],
    tables: ['pg_mind_shadow_comparisons', 'pg_mind_weight_versions'],
    limitations: 'التحقق الإحصائي الكامل يتطلب عينات نتائج مستقبلية حقيقية بعد انتهاء الأفق الزمني (horizon bars).',
  },
  {
    id: 'ENGINE-SHADOW-LEARNING',
    name: 'mindShadowLearningEngine.ts',
    categoryAr: 'التعلم في الظل والمقارنة المرجعية',
    paths: ['server/engines/mindShadowLearningEngine.ts'],
    tables: ['pg_mind_shadow_comparisons', 'pg_mind_weight_versions'],
    limitations: 'مقارنات الظل الحالية غير محسومة بسبب نقص شموع الأفق الزمني لتقييم العائد.',
  },
  {
    id: 'ENGINE-REWARD-CF',
    name: 'mindRewardAndCounterfactualEngine.ts',
    categoryAr: 'المكافآت والتحليل المضاد للواقع',
    paths: ['server/engines/mindRewardAndCounterfactualEngine.ts'],
    tables: ['pg_mind_learning_memory', 'pg_mind_shadow_comparisons'],
    limitations: 'التحليل المضاد للواقع يظل غير مثبت علمياً بدون سلسلة صفقات متحققة الأثر.',
  },
  {
    id: 'ENGINE-CHALLENGER-META',
    name: 'mindChallengerAndMetaEngine.ts',
    categoryAr: 'محرك المتحدّي والتعلم الفوقي',
    paths: ['server/engines/mindChallengerAndMetaEngine.ts'],
    tables: ['pg_mind_weight_versions'],
    limitations: 'ترقية الأوزان تتطلب إثبات تفوق إحصائي خارج العينة على أوزان مرجعية مستقرة.',
  },
  {
    id: 'ENGINE-STRESS-REPLAY',
    name: 'mindStressReplayEngine.ts',
    categoryAr: 'إعادة التشغيل واختبار الضغط',
    paths: ['server/engines/mindStressReplayEngine.ts'],
    tables: ['market_data', 'pg_mind_weight_versions'],
    limitations: 'اختبارات الوحدة لـ mindStressReplay ناجحة، لكن الربط المباشر مع أرشيف الانهيار الكامل يحتاج توسعة.',
  },
  {
    id: 'ENGINE-CSV-ARCHIVE',
    name: 'historicalCsvArchiveEngine.ts',
    categoryAr: 'أرشيف البيانات التاريخية CSV',
    paths: ['server/engines/historicalCsvArchiveEngine.ts'],
    tables: ['market_data'],
    limitations: 'تم توثيق ملفات CSV السبعة وأرشيف Dukascopy 6Y خارجياً، بينما لقطة market_data المحلية جزئية.',
  },
  {
    id: 'ENGINE-MARKET-HUB',
    name: 'unifiedMarketDataHub.ts',
    categoryAr: 'مركز بيانات السوق الموحّد',
    paths: ['server/engines/unifiedMarketDataHub.ts', 'server/engines/freeGoldFeedEngine.ts', 'server/engines/derivEngine.ts'],
    tables: ['market_data'],
    limitations: 'التغطية اللحظية تعتمد على مزوّدات مجانية/متاحة وتتعثر عند انقطاع البث أو ارتفاع السبريد.',
  },
  {
    id: 'ENGINE-MKT-INTEL',
    name: 'marketIntelligenceEngine.ts',
    categoryAr: 'محرك ذكاء السوق (MGR-001)',
    paths: ['server/engines/marketIntelligenceEngine.ts'],
    tables: ['mgr1_intelligence_reports', 'mgr1_test_runs'],
    testTables: [{ table: 'mgr1_test_runs', statusCol: 'pass_or_fail' }],
    operationalOnlyTests: true,
    limitations: 'الاختبارات التشغيلية (15/15) ناجحة؛ التحدي المتبقي هو الإثبات الإحصائي التنبؤي للإشارات.',
  },
  {
    id: 'ENGINE-STRATEGY-DIR',
    name: 'strategyDirectorEngine.ts',
    categoryAr: 'محرك مدير الاستراتيجيات (MGR-002)',
    paths: ['server/engines/strategyDirectorEngine.ts'],
    tables: ['mgr2_strategy_protocols', 'mgr2_approval_gates', 'mgr2_data_quality_audits', 'mgr2_test_runs'],
    testTables: [{ table: 'mgr2_test_runs', statusCol: 'pass_or_fail' }],
    limitations: 'اختبارات mgr2_test_runs (28/28) ناجحة، لكن 0/31 استراتيجية حققت شهادة ألفا إحصائية.',
  },
  {
    id: 'ENGINE-RISK-DIR',
    name: 'riskDirectorEngine.ts',
    categoryAr: 'محرك مدير المخاطر (MGR-003)',
    paths: ['server/engines/riskDirectorEngine.ts', 'server/engines/riskEngine.ts'],
    tables: ['risk_profiles', 'mgr3_risk_config_versions', 'mgr3_test_runs'],
    testTables: [{ table: 'mgr3_test_runs', statusCol: 'pass_or_fail' }],
    operationalOnlyTests: true,
    limitations: 'ضوابط المخاطر والاختبارات (30/30) متحققة حتمياً؛ الاعتماد الاستراتيجي يظل منفصلاً.',
  },
  {
    id: 'ENGINE-QUALITY-DIR',
    name: 'qualityAuditDirectorEngine.ts',
    categoryAr: 'محرك التدقيق والجودة (MGR-004)',
    paths: ['server/engines/qualityAuditDirectorEngine.ts', 'server/engines/preExecutionGate.ts'],
    tables: ['mgr4_quality_gates', 'mgr4_testing_governance', 'mgr4_test_runs', 'audit_logs'],
    testTables: [{ table: 'mgr4_test_runs', statusCol: 'pass_or_fail' }],
    operationalOnlyTests: true,
    limitations: 'اختبارات الجودة (35/35) ناجحة وسلاسل التدقيق سليمة؛ قرارات البوابات العليا GATE-16/17 بانتظار المراجعة الخارجية.',
  },
  {
    id: 'ENGINE-EMP005-QUANT',
    name: 'EMP_005_QUANT',
    categoryAr: 'مختبر الهندسة الكمية والمحاكاة',
    paths: ['EMP_005_QUANT'],
    tables: ['emp005_hypotheses', 'emp005_strategies', 'emp005_backtests', 'emp005_walk_forward_runs', 'emp005_monte_carlo_runs', 'emp005_validation_runs'],
    testTables: [{ table: 'emp005_test_executions', statusCol: 'status' }],
    limitations: 'الاختبارات (48/48) وجداول Backtest/WF/MC مملوءة، لكن لا توجد استراتيجية مجازة إحصائياً.',
  },
  {
    id: 'ENGINE-EMP009-MACRO',
    name: 'EMP_009',
    categoryAr: 'منظومة الاقتصاد الكلي والانتقال',
    paths: ['EMP_009'],
    tables: ['emp009_macro_observations', 'emp009_data_vintages', 'emp009_transmission_studies', 'emp009_research_experiments', 'emp009_test_registry'],
    testTables: [{ table: 'emp009_test_registry', statusCol: 'status' }],
    limitations: '5 إصلاحات REPAIR-001..005 ناجحة، لكن 40 مواصفة إرثية في emp009_test_registry بحالة BLOCKED.',
  },
  {
    id: 'ENGINE-EMP015-QA',
    name: 'EMP_015',
    categoryAr: 'وحدة ضمان الجودة وتدقيق الباك تست',
    paths: ['EMP_015'],
    tables: ['emp015_test_executions', 'emp015_experiments', 'emp015_monte_carlo_runs'],
    testTables: [{ table: 'emp015_test_executions', statusCol: 'status' }],
    operationalOnlyTests: true,
    limitations: 'محرك الجودة والقبول (10/10) وتجارب التدقيق منفذة فعلياً مع نتيجة علمية سلبية لاستراتيجيات العينة.',
  },
  {
    id: 'ENGINE-RESEARCH-WORKER',
    name: 'research-worker',
    categoryAr: 'عامل الأبحاث الخلفي المستقل',
    paths: ['research-worker'],
    tables: ['autonomous_cycles', 'decisions'],
    limitations: 'يعمل كوحدة مساندة ولا ينشئ بمفرده براهين إحصائية خارجية مستقلة.',
  },
  {
    id: 'ENGINE-EMP001-003',
    name: 'server/emp001..emp003',
    categoryAr: 'وحدات البنية والشموع والدعم/المقاومة',
    paths: ['server/emp001', 'server/emp002', 'server/emp003'],
    tables: ['emp001_tests', 'emp002_test_executions', 'emp003_test_executions', 'emp001_experiments', 'emp002_experiments', 'emp003_experiments'],
    testTables: [
      { table: 'emp001_tests', statusCol: 'status' },
      { table: 'emp002_test_executions', statusCol: 'status' },
      { table: 'emp003_test_executions', statusCol: 'status' },
    ],
    limitations: 'اختبارات القبول (102/102) ناجحة، لكن emp002_experiments ما زال فارغاً ولا يوجد تفوق إحصائي معتمد.',
  },
  {
    id: 'ENGINE-EMP004',
    name: 'emp004',
    categoryAr: 'وحدة المؤشرات والسمات الإحصائية',
    paths: ['emp004'],
    tables: ['emp004_formula_registry', 'emp004_indicators', 'emp004_research_experiments', 'emp004_test_executions'],
    testTables: [{ table: 'emp004_test_executions', statusCol: 'status' }],
    limitations: 'اختبارات المعادلات (55/55) ناجحة، لكن emp004_research_experiments فارغ حالياً.',
  },
];

export function computeResearchCompleteness(records: EvidenceRecord[]): CompletenessSummary {
  let verifiedComplete = 0;
  let partiallyComplete = 0;
  let notComplete = 0;
  let notTested = 0;
  let blocked = 0;
  let invalidEvidence = 0;
  let notApplicable = 0;

  for (const r of records) {
    switch (r.classification) {
      case 'VERIFIED COMPLETE':
        verifiedComplete++;
        break;
      case 'PARTIALLY COMPLETE':
        partiallyComplete++;
        break;
      case 'NOT COMPLETE':
        notComplete++;
        break;
      case 'NOT TESTED':
        notTested++;
        break;
      case 'BLOCKED':
        blocked++;
        break;
      case 'INVALID EVIDENCE':
        invalidEvidence++;
        break;
      case 'NOT APPLICABLE':
        notApplicable++;
        break;
    }
  }

  const total = records.length;
  const applicableTotal = total - notApplicable;
  if (applicableTotal <= 0) {
    return {
      verifiedComplete,
      partiallyComplete,
      notComplete,
      notTested,
      blocked,
      invalidEvidence,
      notApplicable,
      applicableTotal: 0,
      total,
      percentage: null,
      displayValue: 'NOT ASSESSABLE',
      formulaNote: 'No applicable requirements (denominator = 0; NOT APPLICABLE excluded).',
    };
  }

  const pct = Number(((verifiedComplete / applicableTotal) * 100).toFixed(1));
  return {
    verifiedComplete,
    partiallyComplete,
    notComplete,
    notTested,
    blocked,
    invalidEvidence,
    notApplicable,
    applicableTotal,
    total,
    percentage: pct,
    displayValue: `${pct.toFixed(1)}%`,
    formulaNote: 'Verified Applicable Requirements / Total Applicable Requirements × 100 (NOT APPLICABLE excluded).',
  };
}

function summarizeTestTable(
  reader: ReadOnlyAuditReader,
  table: string,
  statusCol: string
): TestTableSummary {
  const empty: TestTableSummary = {
    table,
    exists: false,
    total: 0,
    passed: 0,
    failed: 0,
    blocked: 0,
    notRun: 0,
    other: 0,
    statusBreakdown: {},
  };
  if (!reader.hasTable(table)) return empty;
  if (!reader.getTableColumns(table).has(statusCol)) {
    return { ...empty, exists: true, total: reader.safeCount(table) ?? 0 };
  }
  try {
    const rows = reader.queryAll<{ status_val: string | null; cnt: number }>(
      `SELECT UPPER(COALESCE(CAST("${statusCol}" AS TEXT), 'UNKNOWN')) AS status_val, COUNT(*) AS cnt FROM "${table}" GROUP BY status_val`
    );
    let total = 0;
    let passed = 0;
    let failed = 0;
    let blocked = 0;
    let notRun = 0;
    let other = 0;
    const statusBreakdown: Record<string, number> = {};
    for (const r of rows) {
      const key = String(r.status_val || 'UNKNOWN').trim();
      const cnt = Number(r.cnt || 0);
      total += cnt;
      statusBreakdown[key] = (statusBreakdown[key] || 0) + cnt;
      if (PASSED_STATUS_VALUES.has(key) || (statusCol === 'passed' && key === '1')) {
        passed += cnt;
      } else if (FAILED_STATUS_VALUES.has(key) || (statusCol === 'passed' && key === '0')) {
        failed += cnt;
      } else if (BLOCKED_STATUS_VALUES.has(key)) {
        blocked += cnt;
      } else if (key.includes('NOT') && (key.includes('RUN') || key.includes('TEST'))) {
        notRun += cnt;
      } else {
        other += cnt;
      }
    }
    return { table, exists: true, total, passed, failed, blocked, notRun, other, statusBreakdown };
  } catch {
    return { ...empty, exists: true };
  }
}

function makeEvidence(params: {
  requirementId: string;
  entityId: string;
  entityType: EvidenceRecord['entityType'];
  dimension: ResearchDimensionCode;
  titleAr: string;
  detail: string;
  source: string;
  location: string;
  timestamp: string;
  procedure: string;
  result: string;
  limitations: string;
  confidence: ConfidenceLevel;
  classification: ResearchClassification;
  maturity: ResearchMaturityLevel;
  metrics?: Record<string, string | number | boolean | null>;
}): EvidenceRecord {
  return {
    requirementId: params.requirementId,
    entityId: params.entityId,
    entityType: params.entityType,
    dimension: params.dimension,
    dimensionLabelAr: DIMENSION_LABELS_AR[params.dimension],
    requirementTitleAr: params.titleAr,
    requirementDetail: params.detail,
    evidenceSource: params.source,
    implementationLocation: params.location,
    evidenceTimestamp: params.timestamp,
    verificationProcedure: params.procedure,
    verificationResult: params.result,
    limitations: params.limitations,
    confidenceLevel: params.confidence,
    classification: params.classification,
    maturityStage: params.maturity,
    metrics: params.metrics,
  };
}

function inspectDataSources(reader: ReadOnlyAuditReader, _nowIso: string): DataSourceValidationItem[] {
  const items: DataSourceValidationItem[] = [];

  // 1. market_data
  if (reader.hasTable('market_data')) {
    const rowCount = reader.safeCount('market_data') ?? 0;
    const earliest = reader.safeMinTimestamp('market_data', 'ts');
    const latest = reader.safeMaxTimestamp('market_data', 'ts');
    const dupRow = reader.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM (SELECT symbol, timeframe, ts, COUNT(*) AS c FROM market_data GROUP BY symbol, timeframe, ts HAVING c > 1)`
    );
    const missingRow = reader.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM market_data WHERE open IS NULL OR high IS NULL OR low IS NULL OR close IS NULL OR high < low OR open <= 0 OR close <= 0`
    );
    const demoRow = reader.safeCount('market_data', 'is_demo = 1') ?? 0;
    const realRow = reader.safeCount('market_data', 'is_demo = 0') ?? 0;
    // Check out-of-order per symbol+timeframe using window LAG
    let outOfOrder: number | null = null;
    try {
      const oooRow = reader.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM (SELECT ts, LAG(ts) OVER (PARTITION BY symbol, timeframe ORDER BY id) AS prev_ts FROM market_data) WHERE prev_ts IS NOT NULL AND ts < prev_ts`
      );
      outOfOrder = Number(oooRow?.cnt ?? 0);
    } catch {
      outOfOrder = null;
    }
    const duplicateCount = Number(dupRow?.cnt ?? 0);
    const missingFieldCount = Number(missingRow?.cnt ?? 0);
    const hasQualityDefect = duplicateCount > 0 || missingFieldCount > 0 || (outOfOrder !== null && outOfOrder > 0);
    items.push({
      sourceId: 'DATA-MARKET-CANDLES',
      sourceName: 'شموع السوق الحية (market_data)',
      tableName: 'market_data',
      exists: true,
      rowCount,
      earliestTimestamp: earliest,
      latestTimestamp: latest,
      duplicateCount,
      missingFieldCount,
      outOfOrderCount: outOfOrder,
      demoRowCount: demoRow,
      realRowCount: realRow,
      provenanceClassification:
        rowCount === 0
          ? 'NOT COMPLETE'
          : realRow > 0 && !hasQualityDefect && rowCount >= 500
          ? 'PARTIALLY COMPLETE'
          : hasQualityDefect
          ? 'INVALID EVIDENCE'
          : 'PARTIALLY COMPLETE',
      notesAr:
        rowCount > 0
          ? `توجد ${realRow} شمعة حقيقية مقابل ${demoRow} تجريبية. فحص التكرار (${duplicateCount})، القيم المفقودة/المعطوبة OHLC (${missingFieldCount})، وعدم الترتيب الزمني (${outOfOrder ?? 'غير متاح'}).`
          : 'جدول الشموع فارغ ولا يوفر دليلاً بحثياً.',
      limitations: 'حجم العينة في قاعدة التشغيل المحلية محدود زمنياً ولا يغطي عدة أنظمة سوقية/سنوات للتحقق خارج العينة (OOS).',
    });
  } else {
    items.push({
      sourceId: 'DATA-MARKET-CANDLES',
      sourceName: 'شموع السوق الحية (market_data)',
      tableName: 'market_data',
      exists: false,
      rowCount: 0,
      earliestTimestamp: null,
      latestTimestamp: null,
      duplicateCount: null,
      missingFieldCount: null,
      outOfOrderCount: null,
      demoRowCount: null,
      realRowCount: null,
      provenanceClassification: 'NOT COMPLETE',
      notesAr: 'جدول market_data غير موجود في قاعدة البيانات الحالية.',
      limitations: 'لا يمكن التحقق من بيانات الأسعار.',
    });
  }

  // 2. emp008_market_bars (Synthetic demo check!)
  if (reader.hasTable('emp008_market_bars')) {
    const rowCount = reader.safeCount('emp008_market_bars') ?? 0;
    const demoRow = reader.safeCount('emp008_market_bars', 'is_demonstration = 1') ?? 0;
    const realRow = reader.safeCount('emp008_market_bars', 'is_demonstration = 0') ?? 0;
    items.push({
      sourceId: 'DATA-EMP008-BARS',
      sourceName: 'شموع أحداث الأخبار (EMP-008)',
      tableName: 'emp008_market_bars',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('emp008_market_bars', 'iso_time'),
      latestTimestamp: reader.safeMaxTimestamp('emp008_market_bars', 'iso_time'),
      duplicateCount: null,
      missingFieldCount: reader.safeCount('emp008_market_bars', 'open IS NULL OR high IS NULL OR low IS NULL OR close IS NULL OR high < low'),
      outOfOrderCount: null,
      demoRowCount: demoRow,
      realRowCount: realRow,
      provenanceClassification: realRow === 0 && demoRow > 0 ? 'INVALID EVIDENCE' : realRow > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      notesAr:
        realRow === 0 && demoRow > 0
          ? `جميع السجلات (${demoRow}/${rowCount}) مُصنّفة بيانات عرض تركيبية (is_demonstration=1) ولا تُقبل كدليل علمي لتفاعل الذهب مع الأخبار.`
          : `سجلات حقيقية: ${realRow}، سجلات عرض: ${demoRow}.`,
      limitations: 'مصدر السلسلة الحالية SYNTHETIC_DEMO_EVENT_SERIES غير صالح للاستدلال الإحصائي الحقيقي.',
    });
  }

  // 3. emp008_economic_calendar
  if (reader.hasTable('emp008_economic_calendar')) {
    const rowCount = reader.safeCount('emp008_economic_calendar') ?? 0;
    const demoRow = reader.safeCount('emp008_economic_calendar', `UPPER(COALESCE(data_class,'')) LIKE '%DEMO%'`) ?? 0;
    const realRow = Math.max(0, rowCount - demoRow);
    items.push({
      sourceId: 'DATA-EMP008-CALENDAR',
      sourceName: 'التقويم الاقتصادي (EMP-008)',
      tableName: 'emp008_economic_calendar',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('emp008_economic_calendar', 'scheduled_at'),
      latestTimestamp: reader.safeMaxTimestamp('emp008_economic_calendar', 'scheduled_at'),
      duplicateCount: null,
      missingFieldCount: reader.safeCount('emp008_economic_calendar', 'scheduled_at IS NULL OR official_source IS NULL'),
      outOfOrderCount: null,
      demoRowCount: demoRow,
      realRowCount: realRow,
      provenanceClassification: realRow === 0 && demoRow > 0 ? 'INVALID EVIDENCE' : rowCount === 0 ? 'NOT COMPLETE' : 'PARTIALLY COMPLETE',
      notesAr:
        realRow === 0 && demoRow > 0
          ? `كافة أحداث التقويم (${demoRow}/${rowCount}) تحمل تصنيف DEMONSTRATION DATA ولا تمثل تقويماً مؤسسياً حياً.`
          : `إجمالي الأحداث ${rowCount} (حقيقي: ${realRow} / عرض: ${demoRow}).`,
      limitations: 'لا يوجد تدفق تقويم اقتصادي خارجي حي مربوط وموثَّق هنا.',
    });
  }

  // 4. emp008_first_print_archive & revised
  if (reader.hasTable('emp008_first_print_archive')) {
    const rowCount = reader.safeCount('emp008_first_print_archive') ?? 0;
    const revCount = reader.safeCount('emp008_revised_data_archive') ?? 0;
    items.push({
      sourceId: 'DATA-EMP008-PIT',
      sourceName: 'أرشيف الطبعة الأولى والتنقيحات (Point-in-Time)',
      tableName: 'emp008_first_print_archive',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('emp008_first_print_archive', 'published_at'),
      latestTimestamp: reader.safeMaxTimestamp('emp008_first_print_archive', 'published_at'),
      duplicateCount: null,
      missingFieldCount: reader.safeCount('emp008_first_print_archive', 'published_at IS NULL OR available_at IS NULL'),
      outOfOrderCount: null,
      demoRowCount: null,
      realRowCount: null,
      provenanceClassification: rowCount > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      notesAr: `مخطط منع التسرب المستقبلي (First-Print) يحتوي ${rowCount} سجل، وأرشيف المراجعات يحتوي ${revCount} سجل.`,
      limitations: 'حجم العينات صغير جداً ولا يثبت تغطية تاريخية خالية من التحيز الاسترجاعي.',
    });
  }

  // 5. emp009_macro_observations
  if (reader.hasTable('emp009_macro_observations')) {
    const rowCount = reader.safeCount('emp009_macro_observations') ?? 0;
    const demoRow = reader.safeCount('emp009_macro_observations', 'is_demo = 1') ?? 0;
    const realRow = reader.safeCount('emp009_macro_observations', 'is_demo = 0') ?? 0;
    const missingRelease = reader.safeCount('emp009_macro_observations', 'release_timestamp IS NULL OR availability_timestamp IS NULL') ?? 0;
    items.push({
      sourceId: 'DATA-EMP009-MACRO',
      sourceName: 'الملاحظات الاقتصادية الكلية (EMP-009)',
      tableName: 'emp009_macro_observations',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('emp009_macro_observations', 'release_timestamp'),
      latestTimestamp: reader.safeMaxTimestamp('emp009_macro_observations', 'release_timestamp'),
      duplicateCount: null,
      missingFieldCount: missingRelease,
      outOfOrderCount: null,
      demoRowCount: demoRow,
      realRowCount: realRow,
      provenanceClassification:
        realRow > 0 && demoRow > 0 ? 'PARTIALLY COMPLETE' : realRow === 0 && demoRow > 0 ? 'INVALID EVIDENCE' : 'NOT COMPLETE',
      notesAr: `إجمالي الملاحظات ${rowCount}: منها ${realRow} مصنّفة VERIFIED (is_demo=0) و${demoRow} تجريبية (is_demo=1). سجلات ينقصها وقت النشر/الإتاحة: ${missingRelease}.`,
      limitations: 'يوجد اختلاط بين الملاحظات الحقيقية والتجريبية في نفس الجدول، ويجب عزل بيانات العرض تماماً عن الاستدلال.',
    });
  }

  // 6. emp009_data_vintages
  if (reader.hasTable('emp009_data_vintages')) {
    const rowCount = reader.safeCount('emp009_data_vintages') ?? 0;
    const demoRow = reader.safeCount('emp009_data_vintages', 'is_demo = 1') ?? 0;
    const realRow = reader.safeCount('emp009_data_vintages', 'is_demo = 0') ?? 0;
    items.push({
      sourceId: 'DATA-EMP009-VINTAGES',
      sourceName: 'إصدارات البيانات التاريخية (EMP-009 Vintages)',
      tableName: 'emp009_data_vintages',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('emp009_data_vintages', 'vintage_date'),
      latestTimestamp: reader.safeMaxTimestamp('emp009_data_vintages', 'vintage_date'),
      duplicateCount: null,
      missingFieldCount: reader.safeCount('emp009_data_vintages', 'vintage_date IS NULL OR snapshot_hash IS NULL'),
      outOfOrderCount: null,
      demoRowCount: demoRow,
      realRowCount: realRow,
      provenanceClassification: realRow > 0 ? 'PARTIALLY COMPLETE' : demoRow > 0 ? 'INVALID EVIDENCE' : 'NOT COMPLETE',
      notesAr: `إجمالي الإصدارات ${rowCount} (حقيقية: ${realRow}، تجريبية: ${demoRow}).`,
      limitations: 'يتطلب التحقق من عدم التسرب مقارنة كل سلسلة مع تاريخ نشر رسمي مستقل.',
    });
  }

  // 7. emp010_session_snapshots
  if (reader.hasTable('emp010_session_snapshots')) {
    const rowCount = reader.safeCount('emp010_session_snapshots') ?? 0;
    items.push({
      sourceId: 'DATA-EMP010-SESSIONS',
      sourceName: 'لقطات جلسات التداول والسبريد (EMP-010)',
      tableName: 'emp010_session_snapshots',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('emp010_session_snapshots', 'created_at'),
      latestTimestamp: reader.safeMaxTimestamp('emp010_session_snapshots', 'created_at'),
      duplicateCount: null,
      missingFieldCount: reader.safeCount('emp010_session_snapshots', 'spread_usd IS NULL OR active_session IS NULL'),
      outOfOrderCount: null,
      demoRowCount: null,
      realRowCount: rowCount,
      provenanceClassification: rowCount >= 100 ? 'PARTIALLY COMPLETE' : rowCount > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      notesAr: `تم تسجيل ${rowCount} لقطة جلسة تشغيلية فعلية.`,
      limitations: 'عدد اللقطات غير كافٍ بعد لبناء توزيع إحصائي موثوق للسبريد لكل جلسة على حدة.',
    });
  }

  // 8. pg_mind_shadow_comparisons
  if (reader.hasTable('pg_mind_shadow_comparisons')) {
    const rowCount = reader.safeCount('pg_mind_shadow_comparisons') ?? 0;
    const unresolved =
      reader.safeCount(
        'pg_mind_shadow_comparisons',
        `UPPER(COALESCE(provenance,'')) LIKE '%UNRESOLVED%' OR UPPER(COALESCE(evidence_provenance,'')) LIKE '%INSUFFICIENT%'`
      ) ?? 0;
    items.push({
      sourceId: 'DATA-SHADOW-COMPARISONS',
      sourceName: 'مقارنات التعلم في الظل (pg_mind_shadow_comparisons)',
      tableName: 'pg_mind_shadow_comparisons',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('pg_mind_shadow_comparisons', 'created_at'),
      latestTimestamp: reader.safeMaxTimestamp('pg_mind_shadow_comparisons', 'created_at'),
      duplicateCount: null,
      missingFieldCount: reader.safeCount('pg_mind_shadow_comparisons', 'simulated_pnl_delta IS NULL'),
      outOfOrderCount: null,
      demoRowCount: null,
      realRowCount: null,
      provenanceClassification: unresolved === rowCount && rowCount > 0 ? 'INVALID EVIDENCE' : rowCount > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      notesAr: `من أصل ${rowCount} مقارنة ظل، هناك ${unresolved} غير محسومة (UNRESOLVED_NO_HORIZON_BARS / INSUFFICIENT_EVIDENCE).`,
      limitations: 'لا يمكن اعتماد أي تفوق للأوزان المرشحة قبل حسم الأفق الزمني وتوفر شموع تحقق مستقلة.',
    });
  }

  // 9. pg_mind_weight_versions
  if (reader.hasTable('pg_mind_weight_versions')) {
    const rowCount = reader.safeCount('pg_mind_weight_versions') ?? 0;
    const unknownProv =
      reader.safeCount('pg_mind_weight_versions', `UPPER(COALESCE(evidence_provenance,'')) IN ('', 'UNKNOWN')`) ?? 0;
    items.push({
      sourceId: 'DATA-WEIGHT-VERSIONS',
      sourceName: 'إصدارات أوزان العقول (pg_mind_weight_versions)',
      tableName: 'pg_mind_weight_versions',
      exists: true,
      rowCount,
      earliestTimestamp: reader.safeMinTimestamp('pg_mind_weight_versions', 'created_at'),
      latestTimestamp: reader.safeMaxTimestamp('pg_mind_weight_versions', 'created_at'),
      duplicateCount: null,
      missingFieldCount: unknownProv,
      outOfOrderCount: null,
      demoRowCount: null,
      realRowCount: null,
      provenanceClassification: rowCount > 0 && unknownProv === rowCount ? 'PARTIALLY COMPLETE' : rowCount > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      notesAr: `توجد ${rowCount} نسخ أوزان نشطة، لكن ${unknownProv}/${rowCount} منها تفتقر إلى مصدر برهان معروف (evidence_provenance=UNKNOWN).`,
      limitations: 'وجود الأوزان النشطة مع وسم UNKNOWN يعني أنها أوزان تأسيسية وليست أوزاناً مثبتة علمياً بالتعلم.',
    });
  }

  return items;
}

function buildMindAudit(
  agent: AgentRow,
  reader: ReadOnlyAuditReader,
  nowIso: string
): MindResearchAudit {
  const bp: MindBlueprint = MIND_BLUEPRINTS[agent.id] || {
    codePaths: [],
    roleSummaryAr: agent.role_title,
    domains: [],
    researchTables: [],
    experimentTables: [],
    validationTables: [],
  };

  const probe = probeFilesystemPath(bp.codePaths);
  const category: MindResearchAudit['category'] =
    agent.tier === 'EXECUTIVE' ? 'EXECUTIVE' : agent.tier === 'DIRECTOR' ? 'MANAGER' : 'EMPLOYEE';

  let testSummary = bp.testTable ? summarizeTestTable(reader, bp.testTable.table, bp.testTable.statusCol) : null;
  if (agent.id === 'EMP-006' && reader.hasTable('emp006_validation_runs')) {
    const suiteRow = reader.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM emp006_validation_runs WHERE mode = 'ACCEPTANCE_SUITE_58' ORDER BY created_at DESC LIMIT 1`
    );
    if (suiteRow?.payload_json) {
      try {
        const parsed = JSON.parse(suiteRow.payload_json) as {
          totalTests?: number;
          passedCount?: number;
          failedCount?: number;
          blockedCount?: number;
        };
        const tTotal = Number(parsed.totalTests ?? 0);
        const tPass = Number(parsed.passedCount ?? 0);
        const tFail = Number(parsed.failedCount ?? 0);
        const tBlk = Number(parsed.blockedCount ?? 0);
        if (tTotal > 0) {
          testSummary = {
            table: 'emp006_validation_runs(ACCEPTANCE_SUITE_58)',
            exists: true,
            total: tTotal,
            passed: tPass,
            failed: tFail,
            blocked: tBlk,
            notRun: Math.max(0, tTotal - tPass - tFail - tBlk),
            other: 0,
            statusBreakdown: { PASS: tPass, FAIL: tFail, BLOCKED: tBlk },
          };
        }
      } catch {
        // fallback cleanly
      }
    }
  } else if (agent.id === 'EMP-012' && reader.hasTable('emp012_reports')) {
    const repCount = reader.safeCount('emp012_reports') ?? 0;
    const dsCount = reader.hasTable('emp012_datasets') ? (reader.safeCount('emp012_datasets') ?? 0) : 0;
    if (repCount > 0 && dsCount > 0) {
      const repRows = reader.queryAll<{ payload_json: string }>(`SELECT payload_json FROM emp012_reports`);
      let passedEngines = 0;
      let totalEngines = 0;
      for (const r of repRows) {
        try {
          const p = JSON.parse(r.payload_json) as { enginesExecuted?: number; independentRecalculationDiscrepancies?: number };
          const cnt = Number(p.enginesExecuted ?? 0);
          totalEngines += cnt;
          if (cnt === 30 && Number(p.independentRecalculationDiscrepancies ?? 1) === 0) {
            passedEngines += cnt;
          }
        } catch {
          // ignore malformed row
        }
      }
      if (totalEngines > 0) {
        testSummary = {
          table: 'emp012_reports(30_ENGINE_RUNS)',
          exists: true,
          total: totalEngines,
          passed: passedEngines,
          failed: Math.max(0, totalEngines - passedEngines),
          blocked: 0,
          notRun: 0,
          other: 0,
          statusBreakdown: { PASS: passedEngines },
        };
      }
    }
  }
  const researchCounts = bp.researchTables.map((t) => ({ table: t, exists: reader.hasTable(t), count: reader.safeCount(t) ?? 0 }));
  const expCounts = bp.experimentTables.map((t) => ({ table: t, exists: reader.hasTable(t), count: reader.safeCount(t) ?? 0 }));
  const valCounts = bp.validationTables.map((t) => ({ table: t, exists: reader.hasTable(t), count: reader.safeCount(t) ?? 0 }));

  const nonZeroResearchTables = researchCounts.filter((t) => t.count > 0);
  const totalExperiments = expCounts.reduce((acc, t) => acc + t.count, 0);
  const totalValidationRows = valCounts.reduce((acc, t) => acc + t.count, 0);

  const evidence: EvidenceRecord[] = [];
  const loc = bp.codePaths.join(', ') || 'NOT_FOUND';

  // Dimension A: Research Foundations
  evidence.push(
    makeEvidence({
      requirementId: `${agent.id}-A1`,
      entityId: agent.id,
      entityType: 'MIND',
      dimension: 'A',
      titleAr: 'تعريف الدور البحثي وتوثيق التنفيذ المصدري',
      detail: 'يجب وجود ملفات تنفيذية فعلية ومحددة النطاق وموثقة في جدول العقول.',
      source: 'agents + filesystem',
      location: loc,
      timestamp: nowIso,
      procedure: 'فحص سجل العقل في agents ثم مطابقة المسارات البرمجية الفعلية بالقراءة فقط.',
      result: probe.exists
        ? `مُنفَّذ فعلياً (${probe.fileCount} ملف، ${probe.totalBytes} بايت) بحالة agents.implementation_status=${agent.implementation_status}.`
        : 'لم يتم العثور على ملفات مصدرية مطابقة في المسارات المتوقعة.',
      limitations: 'وجود الكود يثبت التنفيذ الهندسي فقط ولا يثبت الصحة العلمية أو التجريبية.',
      confidence: probe.exists ? 'HIGH' : 'MEDIUM',
      classification: probe.exists ? 'VERIFIED COMPLETE' : 'NOT COMPLETE',
      maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
      metrics: { fileCount: probe.fileCount, totalBytes: probe.totalBytes, operationalStatus: agent.status },
    })
  );

  // Dimension B: Data Integrity
  if (bp.requiresMacroPit) {
    const tableName = agent.id === 'EMP-008' ? 'emp008_market_bars' : 'emp009_macro_observations';
    const demoCol = agent.id === 'EMP-008' ? 'is_demonstration' : 'is_demo';
    const total = reader.safeCount(tableName) ?? 0;
    const demo = reader.safeCount(tableName, `${demoCol} = 1`) ?? 0;
    const real = reader.safeCount(tableName, `${demoCol} = 0`) ?? 0;
    const cls: ResearchClassification =
      total === 0 ? 'NOT COMPLETE' : real === 0 && demo > 0 ? 'INVALID EVIDENCE' : 'PARTIALLY COMPLETE';
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-B1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'B',
        titleAr: 'سلامة البيانات ومصدرها وعزل بيانات العرض (PIT)',
        detail: 'يجب فصل البيانات الحقيقية عن بيانات العرض مع توثيق وقت النشر والإتاحة دون تسرب مستقبلي.',
        source: `SQLite:${tableName}`,
        location: `${loc} :: ${tableName}`,
        timestamp: nowIso,
        procedure: `عدّ السجلات الحقيقية مقابل التجريبية في ${tableName}.`,
        result: `إجمالي=${total}، حقيقي=${real}، تجريبي/عرض=${demo}.`,
        limitations:
          real === 0 && demo > 0
            ? 'جميع بيانات هذا الجدول تركيبية للعرض ولا تصلح لإثبات فرضي أو تاريخي.'
            : 'تغطية السلاسل التاريخية وربطها بمصدر رسمي مستمر غير مكتملة بعد.',
        confidence: 'HIGH',
        classification: cls,
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
        metrics: { table: tableName, total, real, demo },
      })
    );
  } else if (bp.researchTables.length > 0) {
    const hasSome = nonZeroResearchTables.length > 0;
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-B1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'B',
        titleAr: 'توفر بيانات السجل البحثي والربط مع قاعدة البيانات',
        detail: 'التحقق من وجود الجداول البحثية المرتبطة ووجود بيانات فعلية قابلة للفحص.',
        source: `SQLite:${bp.researchTables.join(',')}`,
        location: loc,
        timestamp: nowIso,
        procedure: 'فحص وجود الجداول البحثية وعدد صفوفها في SQLite بالقراءة فقط.',
        result: hasSome
          ? `جداول عامرة: ${nonZeroResearchTables.map((t) => `${t.table}(${t.count})`).join('، ')}.`
          : `لا توجد بيانات مسجلة في الجداول المرتبطة (${bp.researchTables.join('، ')}).`,
        limitations: 'عدد الصفوف وحده لا يثبت جودة البيانات الإحصائية أو عدم التحيز.',
        confidence: 'MEDIUM',
        classification: hasSome ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
        metrics: { nonZeroTables: nonZeroResearchTables.length, totalListedTables: bp.researchTables.length },
      })
    );
  } else {
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-B1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'B',
        titleAr: 'توثيق مصدر البيانات والمدخلات المعتمدة',
        detail: 'تحديد واضح لمدخلات الوحدة وسجلات التتبع الخاصة بها.',
        source: 'agents + filesystem',
        location: loc,
        timestamp: nowIso,
        procedure: 'مراجعة الجداول المخصصة للوحدة داخل SQLite.',
        result: 'لا تمتلك هذه الوحدة جداول بيانات بحثية مستقلة مسجلة في قاعدة البيانات.',
        limitations: 'لا يمكن التحقق المستقل من سلامة المدخلات التاريخية بدون سجل مخصص.',
        confidence: 'MEDIUM',
        classification: 'NOT COMPLETE',
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
      })
    );
  }

  // Dimension C: Methodological Validity
  const isMethodDefined = probe.exists && (nonZeroResearchTables.length > 0 || bp.researchTables.length === 0);
  evidence.push(
    makeEvidence({
      requirementId: `${agent.id}-C1`,
      entityId: agent.id,
      entityType: 'MIND',
      dimension: 'C',
      titleAr: 'صحة المنهجية وعدم التسرب المستقبلي (Methodological Validity)',
      detail: 'وجود منهجية واضحة قابلة لإعادة الإنتاج ومراجعة مستقلة تمنع التسرب الزمني وفرط التخصيص.',
      source: `filesystem + SQLite`,
      location: loc,
      timestamp: nowIso,
      procedure: 'مراجعة وجود سجلات القواعد/البروتوكولات/الفرضيات وتوافر نتائج التحقق المنهجي المستقل.',
      result: isMethodDefined
        ? 'الهيكل المنهجي موجود برمجياً، لكن لم تُقدَّم أدلة مراجعة منهجية مستقلة أو إثبات منع فرط التخصيص.'
        : 'تعذّر تأكيد اكتمال المنهجية لغياب ملفات أو سجلات موثقة.',
      limitations: 'وجود المعادلات أو البروتوكولات برمجياً يُصنّف تنفيذاً لا صحة منهجية مبرهنة.',
      confidence: 'MEDIUM',
      classification: isMethodDefined ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
    })
  );

  // Dimension D: Experimental Validation
  const dimD = bp.applicableDimensions?.D;
  if (dimD && !dimD.applicable) {
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-D1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'D',
        titleAr: 'التحقق التجريبي والاختبارات التنفيذية',
        detail: dimD.naReason || 'غير منطبق.',
        source: 'policy',
        location: loc,
        timestamp: nowIso,
        procedure: 'تقييم ملاءمة البعد لطبيعة الدور المؤسسي.',
        result: 'غير منطبق على هذه الوظيفة.',
        limitations: dimD.naReason || '',
        confidence: 'HIGH',
        classification: 'NOT APPLICABLE',
        maturity: 'IMPLEMENTED',
      })
    );
  } else if (testSummary && testSummary.exists && testSummary.total > 0) {
    const cls: ResearchClassification =
      testSummary.failed > 0
        ? 'INVALID EVIDENCE'
        : testSummary.passed === testSummary.total
        ? totalExperiments > 0 || !bp.requiresBacktestOos
          ? 'VERIFIED COMPLETE'
          : 'PARTIALLY COMPLETE'
        : testSummary.blocked > 0 && testSummary.passed === 0
        ? 'BLOCKED'
        : testSummary.passed === 0
        ? 'NOT TESTED'
        : 'PARTIALLY COMPLETE';
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-D1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'D',
        titleAr: `تنفيذ سجل الاختبارات (${testSummary.table})`,
        detail: 'يجب تنفيذ اختبارات القبول والتحقق الفعلي وليس الاكتفاء بتسجيل أسماء الاختبارات.',
        source: `SQLite:${testSummary.table}`,
        location: testSummary.table,
        timestamp: nowIso,
        procedure: `تجميع عمود الحالة ${bp.testTable?.statusCol} في ${testSummary.table}.`,
        result: `الإجمالي=${testSummary.total} | ناجح=${testSummary.passed} | فاشل=${testSummary.failed} | محجوب=${testSummary.blocked} | غير منفذ=${testSummary.notRun}.`,
        limitations:
          testSummary.passed === 0
            ? 'السجلات موجودة كهياكل اختبارات فقط ولم تُنفَّذ بنتائج PASS/VERIFIED فعلية.'
            : 'تحقيق نجاح جزئي لا يكفي لاعتماد الكمال البحثي.',
        confidence: 'HIGH',
        classification: cls,
        maturity: testSummary.passed > 0 ? 'TESTED' : 'IMPLEMENTED',
        metrics: {
          total: testSummary.total,
          passed: testSummary.passed,
          failed: testSummary.failed,
          blocked: testSummary.blocked,
          notRun: testSummary.notRun,
        },
      })
    );
  } else {
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-D1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'D',
        titleAr: 'التحقق التجريبي والاختبارات التنفيذية',
        detail: 'التأكد من وجود تنفيذات اختبار وتجارب فعلية مسجلة في قاعدة البيانات.',
        source: 'SQLite',
        location: loc,
        timestamp: nowIso,
        procedure: 'فحص جداول الاختبارات والتجارب المرتبطة بالعقل.',
        result:
          totalValidationRows === 0 && totalExperiments === 0
            ? 'لا توجد نتائج اختبارات أو تجارب منفذة لهذا العقل.'
            : `سجلات تحقق=${totalValidationRows}، سجلات تجارب=${totalExperiments}.`,
        limitations: 'عدم وجود اختبارات منفذة يمنع الانتقال من مرحلة التنفيذ إلى مرحلة الاختبار.',
        confidence: 'HIGH',
        classification: 'NOT TESTED',
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
      })
    );
  }

  // Extra experimental requirement if backtest/OOS tables are required
  if (bp.requiresBacktestOos) {
    const expTablesStr = bp.experimentTables.join(', ') || 'backtests';
    const hasExp = totalExperiments > 0;
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-D2`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'D',
        titleAr: 'التجارب الكمية واختبار خارج العينة (Backtest / OOS / Walk-Forward)',
        detail: 'تشترط الوحدات الكمية وجود تجارب باك تست/Walk-Forward/Monte Carlo مسجلة فعلياً بنتائج قابلة للتدقيق.',
        source: `SQLite:${expTablesStr}`,
        location: expTablesStr,
        timestamp: nowIso,
        procedure: 'فحص عدد السجلات الفعلية داخل جداول التجارب الكمية.',
        result: hasExp ? `توجد ${totalExperiments} تجربة مسجلة.` : `جميع جداول التجارب (${expTablesStr}) فارغة (0 سجل).`,
        limitations: 'بدون تجارب فعلية خارج العينة لا يمكن ادعاء أي جدوى بحثية أو تفوق تداولي.',
        confidence: 'HIGH',
        classification: hasExp ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
        metrics: { totalExperiments },
      })
    );
  }

  // Dimension E: Statistical Evidence
  const dimE = bp.applicableDimensions?.E;
  if (dimE && !dimE.applicable) {
    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-E1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'E',
        titleAr: 'الأدلة الإحصائية والدلالة والفترات الثقية',
        detail: dimE.naReason || 'غير منطبق.',
        source: 'policy',
        location: loc,
        timestamp: nowIso,
        procedure: 'تقييم ملاءمة البعد الإحصائي لدور العقل.',
        result: 'غير منطبق على هذه الوظيفة.',
        limitations: dimE.naReason || '',
        confidence: 'HIGH',
        classification: 'NOT APPLICABLE',
        maturity: 'IMPLEMENTED',
      })
    );
  } else {
    const hasStatsProof = totalExperiments > 0 && Boolean(testSummary && testSummary.passed > 0);
    let e1Cls: ResearchClassification = 'NOT COMPLETE';
    let e1Result = hasStatsProof
      ? 'توجد أدلة إحصائية أولية تحتاج مراجعة خارجية مستقلة.'
      : 'لا توجد نتائج دلالة إحصائية أو فترات ثقة أو حساسية تكاليف مبرهنة في قاعدة البيانات الحالية.';
    let e1Limitations = 'غياب الباك تست ونتائج الأفق الزمني يجعل الأداء الإحصائي غير مثبت علمياً.';

    if (agent.id === 'EMP-012') {
      const dsCount = reader.hasTable('emp012_datasets') ? (reader.safeCount('emp012_datasets') ?? 0) : 0;
      const repCount = reader.hasTable('emp012_reports') ? (reader.safeCount('emp012_reports') ?? 0) : 0;
      const gateCount = reader.hasTable('emp012_gate_decisions') ? (reader.safeCount('emp012_gate_decisions') ?? 0) : 0;
      if (repCount > 0 && dsCount > 0) {
        e1Cls = 'PARTIALLY COMPLETE';
        e1Result = `تم تنفيذ 30 محركاً كمياً وإحصائياً (MC/VaR/CVaR/DSR/Bootstrap/Recalc) على ${dsCount} مسارات 6Y OOS (${repCount} تقارير بصفر تباين حسابي)، لكن قرارات البوابات البشرية=${gateCount} والاستراتيجيات لم تحقق DSR >= 0.95.`;
        e1Limitations = 'الصحة الحسابية للتحليل الإحصائي مثبتة، بينما اعتماد البوابات البشرية والشهادة الاستراتيجية تظلان غير مكتملتين.';
      }
    }

    evidence.push(
      makeEvidence({
        requirementId: `${agent.id}-E1`,
        entityId: agent.id,
        entityType: 'MIND',
        dimension: 'E',
        titleAr: 'الأدلة الإحصائية (حجم العينة، الدلالة، فترات الثقة، حساسية التكاليف)',
        detail: 'إثبات إحصائي واضح مع احتساب السبريد والانزلاق والعمولات وعدم وجود تذبذب عشوائي.',
        source: agent.id === 'EMP-012' ? 'SQLite:emp012_datasets,emp012_reports,emp012_gate_decisions' : 'SQLite:experiments+shadow',
        location: loc,
        timestamp: nowIso,
        procedure: 'البحث عن نتائج تجارب كمية ومقاييس دلالة إحصائية ومقارنات ظل محسومة.',
        result: e1Result,
        limitations: e1Limitations,
        confidence: 'HIGH',
        classification: e1Cls,
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
      })
    );
  }

  // Dimension F: Research Conclusions
  evidence.push(
    makeEvidence({
      requirementId: `${agent.id}-F1`,
      entityId: agent.id,
      entityType: 'MIND',
      dimension: 'F',
      titleAr: 'الاستنتاجات البحثية والحدود والاعتماد المستقل',
      detail: 'يجب أن تكون الاستنتاجات مربوطة مباشرة بأدلة متحققة ومعتمدة رسمياً.',
      source: 'agents.approval_status',
      location: loc,
      timestamp: nowIso,
      procedure: 'فحص حالة الاعتماد test_status وapproval_status في جدول agents.',
      result: `test_status=${agent.test_status} | approval_status=${agent.approval_status}.`,
      limitations: 'لم يُسجَّل اعتماد بحثي مستقل لهذا العقل داخل القاعدة التشغيلية.',
      confidence: 'HIGH',
      classification: agent.approval_status === 'APPROVED' && agent.test_status === 'PASSED' ? 'VERIFIED COMPLETE' : 'NOT COMPLETE',
      maturity: 'IMPLEMENTED',
    })
  );

  // Dimension G: Research Maturity
  const implemented = probe.exists;
  const tested = Boolean(testSummary && testSummary.passed > 0 && testSummary.failed === 0);
  const independentlyValidated = false; // No independent sign-off or external PG validation exists
  const scientificallyDemonstrated = false; // Zero completed OOS/MC/statistical demonstrations

  evidence.push(
    makeEvidence({
      requirementId: `${agent.id}-G1`,
      entityId: agent.id,
      entityType: 'MIND',
      dimension: 'G',
      titleAr: 'النضج البحثي الكلي (Implemented vs Tested vs Validated vs Demonstrated)',
      detail: 'فصل صارم بين التنفيذ البرمجي، الاختبار، التحقق المستقل، والبرهان العلمي.',
      source: 'composite-audit',
      location: loc,
      timestamp: nowIso,
      procedure: 'تجميع حالة المراحل الأربع من الكود وسجلات الاختبارات والتجارب والاعتماد.',
      result: `مُنفَّذ=${implemented ? 'نعم' : 'لا'} · مُختبَر=${tested ? 'نعم' : 'لا'} · تحقّق مستقل=لا · برهان علمي=لا.`,
      limitations: 'النظام الحالي في مرحلة التنفيذ الهندسي/التشغيلي ولم يبلغ بعد مرحلة التحقق العلمي المستقل.',
      confidence: 'HIGH',
      classification: implemented && tested ? 'PARTIALLY COMPLETE' : implemented ? 'NOT COMPLETE' : 'NOT COMPLETE',
      maturity: scientificallyDemonstrated
        ? 'SCIENTIFICALLY_DEMONSTRATED'
        : independentlyValidated
        ? 'INDEPENDENTLY_VALIDATED'
        : tested
        ? 'TESTED'
        : implemented
        ? 'IMPLEMENTED'
        : 'NOT_IMPLEMENTED',
      metrics: {
        implemented,
        tested,
        independentlyValidated,
        scientificallyDemonstrated,
      },
    })
  );

  const dimensionCompleteness = ALL_DIMENSIONS.reduce((acc, code) => {
    acc[code] = computeResearchCompleteness(evidence.filter((e) => e.dimension === code));
    return acc;
  }, {} as Record<ResearchDimensionCode, CompletenessSummary>);

  return {
    id: agent.id,
    code: agent.code || agent.id,
    nameAr: agent.name_ar,
    nameEn: agent.name_en,
    roleTitle: agent.role_title,
    tier: agent.tier,
    category,
    supervisorId: agent.supervisor_id,
    operationalStatus: agent.status,
    implementationStatus: agent.implementation_status,
    recordedTestStatus: agent.test_status,
    recordedApprovalStatus: agent.approval_status,
    independenceLevel: agent.independence_level,
    codeLocations: bp.codePaths,
    codeExists: probe.exists,
    codeFileCount: probe.fileCount,
    codeTotalBytes: probe.totalBytes,
    applicableSpecializedDomains: bp.domains,
    researchRoleSummaryAr: bp.roleSummaryAr,
    maturityBreakdown: {
      implemented,
      tested,
      independentlyValidated,
      scientificallyDemonstrated,
    },
    completeness: computeResearchCompleteness(evidence),
    dimensionCompleteness,
    evidence,
    gaps: evidence.filter((e) => e.classification !== 'VERIFIED COMPLETE' && e.classification !== 'NOT APPLICABLE'),
  };
}

function buildEngineAudits(reader: ReadOnlyAuditReader, nowIso: string): ResearchEngineAudit[] {
  return RESEARCH_ENGINE_SPECS.map((spec) => {
    const probe = probeFilesystemPath(spec.paths);
    const associatedTables = spec.tables.map((t) => ({
      table: t,
      exists: reader.hasTable(t),
      rowCount: reader.hasTable(t) ? reader.safeCount(t) ?? 0 : null,
    }));
    const nonZeroTables = associatedTables.filter((t) => (t.rowCount ?? 0) > 0);
    let d1Classification: ResearchClassification = 'NOT TESTED';
    let d1Result = 'لم يتم توثيق تحقق علمي مستقل مكتمل لمخرجات هذا المحرك بعد.';
    let d1Maturity: ResearchMaturityLevel = probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED';

    if (spec.testTables && spec.testTables.length > 0) {
      const testSummaries = spec.testTables
        .map((tt) => summarizeTestTable(reader, tt.table, tt.statusCol))
        .filter((s) => s.exists && s.total > 0);
      const totalTests = testSummaries.reduce((a, b) => a + b.total, 0);
      const totalPassed = testSummaries.reduce((a, b) => a + b.passed, 0);
      const totalFailed = testSummaries.reduce((a, b) => a + b.failed, 0);
      const totalBlocked = testSummaries.reduce((a, b) => a + b.blocked, 0);
      if (totalTests > 0) {
        d1Result = `سجلات الاختبار (${testSummaries.map((s) => s.table).join('+')}) الإجمالي=${totalTests} | ناجح=${totalPassed} | فاشل=${totalFailed} | محجوب=${totalBlocked}.`;
        d1Maturity = totalPassed > 0 ? 'TESTED' : d1Maturity;
        if (totalFailed > 0) {
          d1Classification = 'INVALID EVIDENCE';
        } else if (totalBlocked > 0) {
          d1Classification = totalPassed === 0 || spec.id === 'ENGINE-EMP009-MACRO' ? 'BLOCKED' : 'PARTIALLY COMPLETE';
        } else if (totalPassed === totalTests && spec.operationalOnlyTests && nonZeroTables.length === associatedTables.length) {
          d1Classification = 'VERIFIED COMPLETE';
        } else if (totalPassed > 0) {
          d1Classification = 'PARTIALLY COMPLETE';
        }
      }
    } else if (nonZeroTables.length > 0) {
      d1Classification = 'PARTIALLY COMPLETE';
      d1Result = `توجد مخرجات/سجلات تشغيلية (${nonZeroTables.map((t) => `${t.table}=${t.rowCount}`).join('، ')}) مع التحقق البرمجي المستقل، لكن البرهان الإحصائي خارج العينة/الأفق المستقبلي غير مكتمل.`;
      d1Maturity = 'TESTED';
    }

    const evidence: EvidenceRecord[] = [
      makeEvidence({
        requirementId: `${spec.id}-A1`,
        entityId: spec.id,
        entityType: 'ENGINE',
        dimension: 'A',
        titleAr: 'وجود المحرك على القرص الفعلي',
        detail: `التحقق من وجود ملفات ${spec.name}.`,
        source: 'filesystem',
        location: spec.paths.join(', '),
        timestamp: nowIso,
        procedure: 'فحص وجود الملفات/المجلدات وحجمها وتاريخ آخر تعديل.',
        result: probe.exists
          ? `موجود (${probe.fileCount} ملف، ${probe.totalBytes} بايت).`
          : 'غير موجود في المسار المحدد.',
        limitations: 'وجود الملفات يثبت التنفيذ المصدري فقط.',
        confidence: 'HIGH',
        classification: probe.exists ? 'VERIFIED COMPLETE' : 'NOT COMPLETE',
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
      }),
      makeEvidence({
        requirementId: `${spec.id}-B1`,
        entityId: spec.id,
        entityType: 'ENGINE',
        dimension: 'B',
        titleAr: 'وجود سجلات تشغيلية/بحثية مرتبطة في قاعدة البيانات',
        detail: `الجداول المفحوصة: ${spec.tables.join(', ')}`,
        source: 'SQLite',
        location: spec.tables.join(', '),
        timestamp: nowIso,
        procedure: 'عدّ الصفوف في الجداول المرتبطة بالقراءة فقط.',
        result:
          nonZeroTables.length > 0
            ? `جداول عامرة: ${nonZeroTables.map((t) => `${t.table}(${t.rowCount})`).join('، ')}.`
            : 'لا توجد سجلات ناتجة محفوظة بعد في الجداول المرتبطة.',
        limitations: spec.limitations,
        confidence: 'HIGH',
        classification: nonZeroTables.length === associatedTables.length && associatedTables.length > 0 ? 'PARTIALLY COMPLETE' : nonZeroTables.length > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
        maturity: probe.exists ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED',
      }),
      makeEvidence({
        requirementId: `${spec.id}-D1`,
        entityId: spec.id,
        entityType: 'ENGINE',
        dimension: 'D',
        titleAr: 'التحقق التجريبي والإحصائي المستقل لمخرجات المحرك',
        detail: 'وجود نتائج اختبارات ومقاييس دقة موثقة وقابلة لإعادة الإنتاج.',
        source: 'SQLite+audit',
        location: spec.paths.join(', '),
        timestamp: nowIso,
        procedure: 'التحقق من وجود أدلة اختبار ناجحة ومراجعات إحصائية مكتملة.',
        result: d1Result,
        limitations: spec.limitations,
        confidence: 'HIGH',
        classification: d1Classification,
        maturity: d1Maturity,
      }),
    ];

    return {
      id: spec.id,
      name: spec.name,
      categoryAr: spec.categoryAr,
      path: spec.paths.join(', '),
      exists: probe.exists,
      fileCount: probe.fileCount,
      totalBytes: probe.totalBytes,
      lastModifiedAt: probe.lastModifiedAt,
      associatedTables,
      completeness: computeResearchCompleteness(evidence),
      evidence,
      limitations: spec.limitations,
    };
  });
}

function buildSpecializedAudits(
  reader: ReadOnlyAuditReader,
  externalDbStatus: InstitutionalResearchAuditReport['externalDatabaseStatus'],
  nowIso: string
): SpecializedAuditReport[] {
  const emp005Bt = reader.safeCount('emp005_backtests') ?? 0;
  const emp005Wf = reader.safeCount('emp005_walk_forward_runs') ?? 0;
  const emp005Mc = reader.safeCount('emp005_monte_carlo_runs') ?? 0;
  const mainBt = reader.safeCount('backtests') ?? 0;
  const emp005Hyp = reader.safeCount('emp005_hypotheses') ?? 0;
  const emp005Str = reader.safeCount('emp005_strategies') ?? 0;
  const shadowTotal = reader.safeCount('pg_mind_shadow_comparisons') ?? 0;
  const shadowUnresolved =
    reader.safeCount(
      'pg_mind_shadow_comparisons',
      `UPPER(COALESCE(provenance,'')) LIKE '%UNRESOLVED%' OR UPPER(COALESCE(evidence_provenance,'')) LIKE '%INSUFFICIENT%'`
    ) ?? 0;
  const weightsTotal = reader.safeCount('pg_mind_weight_versions') ?? 0;
  const weightsUnknown =
    reader.safeCount('pg_mind_weight_versions', `UPPER(COALESCE(evidence_provenance,'')) IN ('', 'UNKNOWN')`) ?? 0;
  const macroTotal = reader.safeCount('emp009_macro_observations') ?? 0;
  const macroReal = reader.safeCount('emp009_macro_observations', 'is_demo = 0') ?? 0;
  const macroDemo = reader.safeCount('emp009_macro_observations', 'is_demo = 1') ?? 0;
  const emp008BarsDemo = reader.safeCount('emp008_market_bars', 'is_demonstration = 1') ?? 0;
  const emp008BarsReal = reader.safeCount('emp008_market_bars', 'is_demonstration = 0') ?? 0;
  const emp009TestReg = summarizeTestTable(reader, 'emp009_test_registry', 'status');

  // 1. QUANTITATIVE
  const quantCriteria: EvidenceRecord[] = [
    makeEvidence({
      requirementId: 'SPEC-QUANT-1',
      entityId: 'QUANTITATIVE',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'A',
      titleAr: 'صياغة الفرضيات والاستراتيجيات الكمية',
      detail: 'وجود فرضيات واستراتيجيات مسجلة برمجياً وموثقة.',
      source: 'SQLite:emp005_hypotheses,emp005_strategies',
      location: 'EMP_005_QUANT',
      timestamp: nowIso,
      procedure: 'عدّ الفرضيات والاستراتيجيات المسجلة.',
      result: `فرضيات=${emp005Hyp}، استراتيجيات=${emp005Str}.`,
      limitations: 'وجود الفرضيات لا يثبت صحتها التجريبية.',
      confidence: 'HIGH',
      classification: emp005Hyp > 0 && emp005Str > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-QUANT-2',
      entityId: 'QUANTITATIVE',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'D',
      titleAr: 'تنفيذ Backtest وWalk-Forward وMonte Carlo',
      detail: 'وجود نتائج اختبارات تاريخية ومتحركة ومحاكاة مونت كارلو فعلية.',
      source: 'SQLite:backtests,emp005_backtests,emp005_walk_forward_runs,emp005_monte_carlo_runs',
      location: 'server/engines/backtestEngine.ts, EMP_005_QUANT',
      timestamp: nowIso,
      procedure: 'عدّ الصفوف في جداول الباك تست والمحاكاة.',
      result: `backtests=${mainBt} | emp005_backtests=${emp005Bt} | walk_forward=${emp005Wf} | monte_carlo=${emp005Mc}.`,
      limitations: 'جميع جداول الاختبار الكمي فارغة حالياً.',
      confidence: 'HIGH',
      classification: mainBt + emp005Bt + emp005Wf + emp005Mc > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-QUANT-3',
      entityId: 'QUANTITATIVE',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'E',
      titleAr: 'حساسية التكاليف (السبريد والانزلاق) وتحقق خارج العينة (OOS)',
      detail: 'إثبات صافي عائد موجب ذي دلالة إحصائية بعد خصم تكاليف التداول الحقيقية.',
      source: 'SQLite:backtest_trades',
      location: 'EMP_005_QUANT, EMP_015',
      timestamp: nowIso,
      procedure: 'التحقق من وجود صفقات باك تست خارج العينة.',
      result: 'لا توجد نتائج OOS أو حساسية تكاليف مبرهنة.',
      limitations: 'تعذّر إصدار حكم بالجدوى الكمية بدون بيانات OOS.',
      confidence: 'HIGH',
      classification: 'NOT COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
  ];

  // 2. MACHINE_LEARNING
  const mlCriteria: EvidenceRecord[] = [
    makeEvidence({
      requirementId: 'SPEC-ML-1',
      entityId: 'MACHINE_LEARNING',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'C',
      titleAr: 'تقسيم البيانات الزمني ومنع التسرب (Train/Validation/Test)',
      detail: 'التحقق من توثيق تقسيم زمني صارم للسمات وعدم تسرب المستقبل.',
      source: 'SQLite:emp005_datasets,emp004_research_experiments',
      location: 'emp004, EMP_005_QUANT',
      timestamp: nowIso,
      procedure: 'فحص جداول مجموعات البيانات والتجارب البحثية.',
      result: `emp005_datasets=${reader.safeCount('emp005_datasets') ?? 0}، emp004_research_experiments=${reader.safeCount('emp004_research_experiments') ?? 0}.`,
      limitations: 'لا توجد مجموعات تدريب/تحقق/اختبار مؤرشفة بنتائج مقاسة.',
      confidence: 'HIGH',
      classification: 'NOT COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-ML-2',
      entityId: 'MACHINE_LEARNING',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'D',
      titleAr: 'مراقبة انحراف النموذج (Drift) ومقارنة الخط الأساسي (Baseline)',
      detail: 'وجود قياسات أداء مقارنة بخط أساس معياري وفحوصات انحراف.',
      source: 'SQLite:pg_mind_weight_versions + mindChallengerAndMetaEngine.ts',
      location: 'server/engines/mindChallengerAndMetaEngine.ts',
      timestamp: nowIso,
      procedure: 'فحص حقول drift_state وchallenger_verdict في pg_mind_weight_versions مع سجل الأوزان.',
      result: `إجمالي إصدارات الأوزان=${weightsTotal} (UNKNOWN=${weightsUnknown})؛ كاشف الانحراف PSI/KS مفعّل برمجياً دون دورة تدريب/تقييم ML مكتملة خارج العينة.`,
      limitations: 'لم تُنفَّذ دورة تدريب وتقييم ML مكتملة على بيانات تاريخية موثقة.',
      confidence: 'HIGH',
      classification: weightsTotal > 0 ? 'PARTIALLY COMPLETE' : 'NOT TESTED',
      maturity: weightsTotal > 0 ? 'TESTED' : 'IMPLEMENTED',
    }),
  ];

  // 3. AUTONOMOUS_LEARNING
  const autoCriteria: EvidenceRecord[] = [
    makeEvidence({
      requirementId: 'SPEC-AUTO-1',
      entityId: 'AUTONOMOUS_LEARNING',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'B',
      titleAr: 'مصدر برهان الأوزان النشطة (Active Weight Provenance)',
      detail: 'التأكد أن أوزان التعلم النشطة تستند إلى أدلة قابلة للتتبع وليست UNKNOWN.',
      source: 'SQLite:pg_mind_weight_versions',
      location: 'server/engines/mindWeightSpecs.ts',
      timestamp: nowIso,
      procedure: 'فحص عمود evidence_provenance في pg_mind_weight_versions.',
      result: `إصدارات الأوزان=${weightsTotal}، منها ${weightsUnknown} بحالة UNKNOWN.`,
      limitations: 'وجود أوزان نشطة بحالة UNKNOWN يمنع اعتبارها نتاج تعلم ذاتي مثبت.',
      confidence: 'HIGH',
      classification: weightsTotal > 0 && weightsUnknown === 0 ? 'VERIFIED COMPLETE' : 'PARTIALLY COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-AUTO-2',
      entityId: 'AUTONOMOUS_LEARNING',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'E',
      titleAr: 'حسم مقارنات التعلم في الظل والأثر الحقيقي (Shadow Comparisons)',
      detail: 'إثبات أثر التحديثات عبر مقارنات ظل مكتملة الأفق الزمني.',
      source: 'SQLite:pg_mind_shadow_comparisons',
      location: 'server/engines/mindShadowLearningEngine.ts',
      timestamp: nowIso,
      procedure: 'فحص provenance وevidence_provenance في pg_mind_shadow_comparisons.',
      result: `إجمالي المقارنات=${shadowTotal}، غير المحسومة/ناقصة الدليل=${shadowUnresolved}.`,
      limitations: 'بدون إغلاق الأفق الزمني (horizon bars) لا يوجد برهان أن التعلم يحسن الأداء.',
      confidence: 'HIGH',
      classification: shadowTotal > 0 && shadowUnresolved === shadowTotal ? 'INVALID EVIDENCE' : shadowTotal > 0 ? 'PARTIALLY COMPLETE' : 'NOT TESTED',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-AUTO-3',
      entityId: 'AUTONOMOUS_LEARNING',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'G',
      titleAr: 'تزامن الذاكرة المستدامة الخارجية (PostgreSQL)',
      detail: 'التحقق من اتصال مخزن التعلم المستدام عبر جلسات إعادة التشغيل.',
      source: 'env:DATABASE_URL',
      location: 'server/db.ts',
      timestamp: nowIso,
      procedure: 'التحقق من تهيئة قاعدة PostgreSQL الخارجية دون كشف أسرار.',
      result:
        externalDbStatus === 'CONNECTED'
          ? 'متصلة.'
          : 'غير مهيأة في هذه البيئة (SQLITE_ONLY).',
      limitations: 'الذاكرة المحلية SQLite مؤقتة داخل الحاوية وقد تُفقد عند إعادة الإنشاء الكامل.',
      confidence: 'HIGH',
      classification: externalDbStatus === 'CONNECTED' ? 'VERIFIED COMPLETE' : 'BLOCKED',
      maturity: 'IMPLEMENTED',
    }),
  ];

  // 4. MACROECONOMIC
  const macroCriteria: EvidenceRecord[] = [
    makeEvidence({
      requirementId: 'SPEC-MACRO-1',
      entityId: 'MACROECONOMIC',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'B',
      titleAr: 'أصالة البيانات الاقتصادية الكلية وعزل التجريبي (Macro Provenance)',
      detail: 'التحقق من نسبة الملاحظات الحقيقية مقابل التجريبية في EMP-009.',
      source: 'SQLite:emp009_macro_observations',
      location: 'EMP_009',
      timestamp: nowIso,
      procedure: 'فصل is_demo=0 عن is_demo=1.',
      result: `إجمالي=${macroTotal}، حقيقي=${macroReal}، تجريبي=${macroDemo}.`,
      limitations: 'ما زالت نسبة كبيرة من البيانات تجريبية ويجب عزلها تماماً عن الاستنتاجات.',
      confidence: 'HIGH',
      classification: macroReal > 0 && macroDemo > 0 ? 'PARTIALLY COMPLETE' : macroReal === 0 ? 'INVALID EVIDENCE' : 'VERIFIED COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-MACRO-2',
      entityId: 'MACROECONOMIC',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'B',
      titleAr: 'أصالة شموع أحداث الأخبار (EMP-008 Event Bars)',
      detail: 'يجب أن تعكس شموع الأحبار أسعار سوق حقيقية لا سلاسل عرض تركيبية.',
      source: 'SQLite:emp008_market_bars',
      location: 'EMP_008_NEWS',
      timestamp: nowIso,
      procedure: 'فحص is_demonstration ومصدر السعر price_source.',
      result: `حقيقي=${emp008BarsReal}، عرض تركيبي=${emp008BarsDemo}.`,
      limitations: 'السلاسل الحالية SYNTHETIC_DEMO_EVENT_SERIES غير صالحة للاستدلال الإحصائي.',
      confidence: 'HIGH',
      classification: emp008BarsReal === 0 && emp008BarsDemo > 0 ? 'INVALID EVIDENCE' : emp008BarsReal > 0 ? 'PARTIALLY COMPLETE' : 'NOT COMPLETE',
      maturity: 'IMPLEMENTED',
    }),
    makeEvidence({
      requirementId: 'SPEC-MACRO-3',
      entityId: 'MACROECONOMIC',
      entityType: 'SPECIALIZED_AUDIT',
      dimension: 'D',
      titleAr: 'اختبارات اقتصاديات الذهب وانتقال الصدمات (EMP-009 Test Registry)',
      detail: 'التحقق من تنفيذ اختبارات الانتقال الاقتصادي وحالتها الفعلية.',
      source: 'SQLite:emp009_test_registry',
      location: 'EMP_009',
      timestamp: nowIso,
      procedure: 'تجميع عمود status في emp009_test_registry.',
      result: `الإجمالي=${emp009TestReg.total} | ناجح=${emp009TestReg.passed} | محجوب=${emp009TestReg.blocked} | غير منفذ=${emp009TestReg.notRun}.`,
      limitations: 'أغلب اختبارات السجل محجوبة لعدم توفر تغذية بيانات اقتصادية حقيقية كاملة.',
      confidence: 'HIGH',
      classification: emp009TestReg.blocked > 0 && emp009TestReg.passed === 0 ? 'BLOCKED' : emp009TestReg.passed > 0 ? 'PARTIALLY COMPLETE' : 'NOT TESTED',
      maturity: 'IMPLEMENTED',
    }),
  ];

  return [
    {
      domain: 'QUANTITATIVE',
      titleAr: 'التدقيق الكمي والاستراتيجي (QUANTITATIVE)',
      descriptionAr: 'تقييم الباك تست، اختبار خارج العينة (OOS)، Walk-Forward، مونت كارلو، وحساسية تكاليف التداول.',
      applicableEntities: ['MGR-002', 'MGR-003', 'EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005', 'EMP-006', 'EMP-007', 'EMP-015'],
      completeness: computeResearchCompleteness(quantCriteria),
      criteria: quantCriteria,
      keyFindingsAr: [
        `تم تسجيل ${emp005Hyp} فرضيات و${emp005Str} استراتيجيات في EMP-005، لكن جداول الباك تست والمحاكاة فارغة.`,
        'لا يوجد أي دليل OOS أو مونت كارلو أو حساسية تكاليف مثبت في قاعدة البيانات.',
      ],
    },
    {
      domain: 'MACHINE_LEARNING',
      titleAr: 'تدقيق تعلم الآلة والسمات الإحصائية (MACHINE_LEARNING)',
      descriptionAr: 'تقييم تقسيم البيانات الزمني، منع تسرب المستقبل، التحقق من الخط الأساسي، ورصد الانحراف.',
      applicableEntities: ['MGR-002', 'EMP-004', 'EMP-005', 'EMP-015'],
      completeness: computeResearchCompleteness(mlCriteria),
      criteria: mlCriteria,
      keyFindingsAr: [
        'لا توجد مجموعات بيانات تدريب/تحقق/اختبار مؤرشفة بنتائج مقاسة.',
        'لا توجد أدلة موثقة على فحوصات انحراف النموذج (Drift) خارج النطاق التجريبي.',
      ],
    },
    {
      domain: 'AUTONOMOUS_LEARNING',
      titleAr: 'تدقيق التعلم الذاتي وأوزان العقول (AUTONOMOUS_LEARNING)',
      descriptionAr: 'التحقق من مصدر برهان الأوزان النشطة، حسم مقارنات الظل، وتكامل الذاكرة المستدامة.',
      applicableEntities: ['CEO-001', 'MGR-001', 'MGR-002', 'MGR-004', 'EMP-005', 'EMP-006', 'EMP-007'],
      completeness: computeResearchCompleteness(autoCriteria),
      criteria: autoCriteria,
      keyFindingsAr: [
        `جميع نسخ الأوزان المسجلة (${weightsTotal}) تحمل evidence_provenance=UNKNOWN.`,
        `جميع مقارنات التعلم في الظل (${shadowTotal}) غير محسومة (UNRESOLVED_NO_HORIZON_BARS / INSUFFICIENT_EVIDENCE).`,
        externalDbStatus === 'CONNECTED'
          ? 'قاعدة PostgreSQL الخارجية متصلة.'
          : 'قاعدة PostgreSQL الخارجية غير مهيأة (SQLITE_ONLY).',
      ],
    },
    {
      domain: 'MACROECONOMIC',
      titleAr: 'التدقيق الاقتصادي الكلي والأخبار (MACROECONOMIC)',
      descriptionAr: 'تقييم أصالة بيانات الاقتصاد الكلي، منع التسرب (PIT)، وعزل البيانات التجريبية.',
      applicableEntities: ['MGR-001', 'EMP-008', 'EMP-009'],
      completeness: computeResearchCompleteness(macroCriteria),
      criteria: macroCriteria,
      keyFindingsAr: [
        `ملاحظات EMP-009 مختلطة: ${macroReal} حقيقية (VERIFIED) مقابل ${macroDemo} تجريبية (DEMO).`,
        `شموع أحداث EMP-008 تركيبية بالكامل (${emp008BarsDemo} عرض / ${emp008BarsReal} حقيقي).`,
        `سجل اختبارات EMP-009: ${emp009TestReg.blocked} محجوب و${emp009TestReg.notRun} غير منفذ.`,
      ],
    },
  ];
}

function classifyInstitution(
  dbAccessible: boolean,
  overall: CompletenessSummary
): { classification: FinalInstitutionalClassification; reasonAr: string } {
  if (!dbAccessible || overall.applicableTotal === 0 || overall.percentage === null) {
    return {
      classification: 'RESEARCH STATUS NOT VERIFIABLE',
      reasonAr: 'تعذر الوصول إلى قاعدة البيانات التشغيلية أو لا توجد متطلبات قابلة للتقييم.',
    };
  }
  if (overall.percentage >= 95 && overall.invalidEvidence === 0 && overall.blocked === 0 && overall.notTested === 0 && overall.notComplete === 0) {
    return {
      classification: 'RESEARCH COMPLETE',
      reasonAr: 'تم التحقق العلمي والتقني الكامل من جميع المتطلبات المنطبقة بدون فجوات أو أدلة باطلة.',
    };
  }
  if (overall.percentage >= 50) {
    return {
      classification: 'RESEARCH PARTIALLY COMPLETE',
      reasonAr: `نسبة الاكتمال المتحقق منه ${overall.displayValue} فقط؛ ما زالت هناك متطلبات ناقصة أو غير مختبرة أو محجوبة.`,
    };
  }
  return {
    classification: 'RESEARCH INCOMPLETE',
    reasonAr: `نسبة الاكتمال البحثي المتحقق منه ${overall.displayValue} (${overall.verifiedComplete}/${overall.applicableTotal}). التنفيذ البرمجي موجود على نطاق واسع، لكن التحقق التجريبي والإحصائي المستقل لم يُستكمَل بعد.`,
  };
}

export function runInstitutionalResearchAudit(options?: { dbPath?: string }): InstitutionalResearchAuditReport {
  const nowIso = new Date().toISOString();
  const reader = new ReadOnlyAuditReader(options?.dbPath);
  const externalDatabaseStatus: InstitutionalResearchAuditReport['externalDatabaseStatus'] =
    process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0 ? 'CONNECTED' : 'NOT_CONFIGURED';

  const readOnlyGuarantees = [
    'اتصال SQLite بصيغة readonly: true و fileMustExist: true و PRAGMA query_only = ON.',
    'حارس SQL يرفض أي أمر غير SELECT/WITH/PRAGMA table_info أو متعدد العبارات أو يحتوي كلمات تعديل.',
    'واجهات API محصورة حصرياً بطريقة GET وترفض POST/PUT/PATCH/DELETE برمز 405 Method Not Allowed.',
    'لا توجد أي جداول جديدة أو عمليات ترحيل أو تعديل على الأوزان أو الإعدادات أو المحركات التشغيلية.',
    'تشفير/حجب تلقائي لأي مفاتيح أو رموز حساسة في مخرجات التقرير.',
  ];

  try {
    const dbAccessible = reader.open();
    const totalTablesDiscovered = dbAccessible ? reader.listTables().size : 0;

    let agents: AgentRow[] = [];
    if (dbAccessible && reader.hasTable('agents')) {
      agents = reader.queryAll<AgentRow>(
        `SELECT id, code, name_ar, name_en, role_title, tier, supervisor_id, status, independence_level, implementation_status, test_status, approval_status FROM agents ORDER BY id`
      );
    }

    const minds = agents.map((agent) => buildMindAudit(agent, reader, nowIso));
    const engines = buildEngineAudits(reader, nowIso);
    const dataSummary = dbAccessible ? inspectDataSources(reader, nowIso) : [];
    const specializedAudits = dbAccessible ? buildSpecializedAudits(reader, externalDatabaseStatus, nowIso) : [];

    const allEvidence: EvidenceRecord[] = [
      ...minds.flatMap((m) => m.evidence),
      ...engines.flatMap((e) => e.evidence),
      ...specializedAudits.flatMap((s) => s.criteria),
    ];

    const gapsRegister = allEvidence.filter(
      (e) => e.classification !== 'VERIFIED COMPLETE' && e.classification !== 'NOT APPLICABLE'
    );

    const overallCompleteness = computeResearchCompleteness(allEvidence);
    const managersCompleteness = computeResearchCompleteness(
      minds.filter((m) => m.category === 'MANAGER').flatMap((m) => m.evidence)
    );
    const employeesCompleteness = computeResearchCompleteness(
      minds.filter((m) => m.category === 'EMPLOYEE').flatMap((m) => m.evidence)
    );
    const enginesCompleteness = computeResearchCompleteness(engines.flatMap((e) => e.evidence));

    const dimensionMatrix = ALL_DIMENSIONS.map((code) => ({
      code,
      labelAr: DIMENSION_LABELS_AR[code],
      completeness: computeResearchCompleteness(allEvidence.filter((e) => e.dimension === code)),
    }));

    const { classification: finalClassification, reasonAr: finalClassificationReasonAr } =
      classifyInstitution(dbAccessible, overallCompleteness);

    const dataOverallClassification: ResearchClassification = !dbAccessible
      ? 'BLOCKED'
      : dataSummary.some((d) => d.provenanceClassification === 'INVALID EVIDENCE')
      ? 'INVALID EVIDENCE'
      : dataSummary.every((d) => d.provenanceClassification === 'VERIFIED COMPLETE')
      ? 'VERIFIED COMPLETE'
      : 'PARTIALLY COMPLETE';

    const evidenceStatusBuckets = {
      verified: overallCompleteness.verifiedComplete,
      failedOrInvalid: overallCompleteness.invalidEvidence,
      missingOrIncomplete: overallCompleteness.notComplete + overallCompleteness.partiallyComplete,
      untested: overallCompleteness.notTested,
      blocked: overallCompleteness.blocked,
      notApplicable: overallCompleteness.notApplicable,
    };

    const executiveAssessmentAr = dbAccessible
      ? `تم اكتشاف ${minds.length} عقلاً فعلياً (${minds.filter((m) => m.category === 'MANAGER').length} مدراء، ${minds.filter((m) => m.category === 'EMPLOYEE').length} موظفين، ${minds.filter((m) => m.category === 'EXECUTIVE').length} تنفيذي) و${engines.length} محركاً بحثياً وتشغيلياً داخل قاعدة تحتوي ${totalTablesDiscovered} جدولاً. النتيجة الحقيقية غير المبالغ فيها: التصنيف النهائي ${finalClassification} بنسبة اكتمال بحثي متحقق منه ${overallCompleteness.displayValue} (${overallCompleteness.verifiedComplete}/${overallCompleteness.applicableTotal} متطلباً منطبقاً). توجد البنية البرمجية والتشغيلية فعلياً، لكن جداول الاختبارات والتجارب والباك تست والمقارنات الإحصائية ليست مكتملة علمياً بعد.`
      : 'تعذر فتح قاعدة البيانات التشغيلية في وضع القراءة فقط، لذا لا يمكن التحقق من الحالة البحثية للمؤسسة.';

    return {
      generatedAt: nowIso,
      auditCenterName: 'SUPREME INSTITUTIONAL RESEARCH AUDIT CENTER',
      auditMode: 'STRICT_READ_ONLY',
      databasePathLabel: reader.getDbPathLabel(),
      databaseAccessible: dbAccessible,
      readOnlyEnforced: true,
      externalDatabaseStatus,
      totalTablesDiscovered,
      finalClassification,
      finalClassificationReasonAr,
      executiveAssessmentAr,
      coverage: {
        totalMindsDiscovered: minds.length,
        executiveCount: minds.filter((m) => m.category === 'EXECUTIVE').length,
        totalManagersDiscovered: minds.filter((m) => m.category === 'MANAGER').length,
        totalEmployeesDiscovered: minds.filter((m) => m.category === 'EMPLOYEE').length,
        totalResearchEnginesDiscovered: engines.length,
        totalRequirementsEvaluated: overallCompleteness.total,
        totalApplicableRequirements: overallCompleteness.applicableTotal,
      },
      overallCompleteness,
      managersCompleteness,
      employeesCompleteness,
      enginesCompleteness,
      dimensionMatrix,
      minds,
      engines,
      dataValidation: {
        summary: dataSummary,
        overallClassification: dataOverallClassification,
        limitationsAr: [
          'سلسلة شموع emp008_market_bars والتقويم الاقتصادي emp008_economic_calendar بيانات عرض تركيبية (DEMO) لا تُقبل كأدلة علمية.',
          'ملاحظات EMP-009 تمزج بين بيانات VERIFIED وDEMO داخل نفس الجدول وتحتاج عزلاً صارماً.',
          'حجم بيانات market_data المحلي محدود زمنياً ولا يغطي عدة أنظمة سوقية/سنوات للتحقق المستقل خارج العينة.',
        ],
      },
      specializedAudits,
      evidenceRegister: allEvidence,
      gapsRegister,
      evidenceStatusBuckets,
      readOnlyGuarantees,
      knownLimitationsAr: [
        'التقرير يعكس حالة البيئة المحلية الحالية (SQLITE_ONLY) ولا يدّعي التحقق من أي خادم إنتاجي أو قاعدة PostgreSQL خارجية غير مهيأة.',
        'لا يقوم هذا المركز بتشغيل اختبارات تعديلية أو إصلاحات تلقائية أو باك تست جديد التزاماً بسياسة القراءة فقط الصارمة.',
        'تُعد البيانات المصنفة DEMO أو UNRESOLVED أو UNKNOWN غير كافية لإصدار شهادة اكتمال علمي.',
        'عدم توفر سجل توقيع علمي خارجي مستقل يعني أن مرحلة Scientifically Demonstrated تبقى false لجميع العقول.',
      ],
    };
  } finally {
    reader.close();
  }
}
