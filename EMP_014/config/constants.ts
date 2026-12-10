/**
 * EMP-014 – TITAN INDEPENDENT DECISION AUDITOR (Version 2.0)
 * Official Identity, 18 Audit Engines, Evidence Reliability Classes, Severity Levels,
 * Finding States, 9 Official Reports, 21 UI Pages, 18 Acceptance Tests, and RBAC Roles.
 */

export const EMP014_IDENTITY = {
  institution: 'SUPREME GOLD AI INSTITUTION',
  employeeId: 'EMP-014',
  officialName: 'TITAN INDEPENDENT DECISION AUDITOR',
  directManager: 'MGR-004',
  directManagerTitle: 'DIRECTOR OF QUALITY, AUDIT & OPERATIONS',
  executiveAuthority: 'CEO-001',
  executiveAuthorityTitle: 'SUPREME AI CEO',
  specialization: 'Independent Decision, Evidence, Strategy, Statistical, Software & Institutional Audit for XAUUSD',
  primaryInstrument: 'XAUUSD',
  version: '2.0.0',
} as const;

export const EMP014_ROLES = [
  'FOUNDER',
  'CEO',
  'MGR_004',
  'AUDITOR_EMP014',
  'MGR_001',
  'MGR_002',
  'MGR_003',
  'EMPLOYEE',
  'READ_ONLY_AUDITOR',
] as const;
export type Emp014Role = (typeof EMP014_ROLES)[number];

export const EVIDENCE_RELIABILITY_CLASSES = ['E1', 'E2', 'E3', 'E4', 'E5'] as const;
export type EvidenceReliabilityClass = (typeof EVIDENCE_RELIABILITY_CLASSES)[number];

export const FINDING_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_STATES = [
  'OPEN',
  'UNDER_INVESTIGATION',
  'CORRECTION_REQUIRED',
  'RETEST_PENDING',
  'VERIFIED_FIXED',
  'CLOSED',
  'REJECTED_WITH_REASON',
] as const;
export type FindingState = (typeof FINDING_STATES)[number];

export interface Emp014EngineMeta {
  code: string;
  engineId: string;
  name: string;
  nameAr: string;
  category: string;
  description: string;
}

export const OFFICIAL_18_AUDIT_ENGINES: Emp014EngineMeta[] = [
  { code: 'ENGINE-001', engineId: 'EVIDENCE_VERIFICATION', name: 'Evidence Verification', nameAr: 'التحقق من الأدلة', category: 'Evidence', description: 'SHA-256 integrity, file header/size safety, and reliability classification E1-E5.' },
  { code: 'ENGINE-002', engineId: 'DATA_INTEGRITY_AUDIT', name: 'Data Integrity Audit', nameAr: 'تدقيق سلامة البيانات', category: 'Data', description: 'Missing values, duplicate candles, invalid OHLC, negative prices, and timezone gaps.' },
  { code: 'ENGINE-003', engineId: 'MARKET_ANALYSIS_AUDIT', name: 'Market Analysis Audit', nameAr: 'تدقيق تحليل السوق', category: 'Market', description: 'Audits multi-timeframe structure, trend bias, and quote feed connectivity.' },
  { code: 'ENGINE-004', engineId: 'MATHEMATICAL_CALCULATION_AUDITOR', name: 'Mathematical Calculation Auditor', nameAr: 'المحاسب الرياضي المستقل', category: 'Math', description: 'Deterministic independent recalculation of profit factor, drawdown, expectancy, and return metrics.' },
  { code: 'ENGINE-005', engineId: 'STRATEGY_LOGIC_AUDITOR', name: 'Strategy Logic Auditor', nameAr: 'تدقيق منطق الاستراتيجيات', category: 'Strategy', description: 'Logic consistency, parameter sensitivity, and regime stability checks.' },
  { code: 'ENGINE-006', engineId: 'BACKTESTING_INTEGRITY_AUDITOR', name: 'Backtesting Integrity Auditor', nameAr: 'تدقيق الاختبارات التاريخية', category: 'Backtest', description: 'Survivorship bias, transaction cost realism, and sample size adequacy.' },
  { code: 'ENGINE-007', engineId: 'LOOK_AHEAD_BIAS_DETECTOR', name: 'Look-Ahead Bias Detector', nameAr: 'كاشف التحيز المستقبلي', category: 'Bias', description: 'Detects future information leakage in indicator calculations and trade timestamps.' },
  { code: 'ENGINE-008', engineId: 'OVERFITTING_DETECTION', name: 'Overfitting Detection', nameAr: 'كاشف التفرطح والتخصيص الزائد', category: 'Bias', description: 'Parameter count vs sample size ratio, multiple testing bias, and complexity penalties.' },
  { code: 'ENGINE-009', engineId: 'OUT_OF_SAMPLE_VALIDATION', name: 'Out-of-Sample Validation', nameAr: 'التحقق خارج العينة', category: 'Validation', description: 'Compares in-sample performance against unseen out-of-sample data.' },
  { code: 'ENGINE-010', engineId: 'WALK_FORWARD_AUDIT', name: 'Walk-Forward Audit', nameAr: 'تدقيق المشي للأمام', category: 'Validation', description: 'Rolling training/testing window optimization robustness evaluation.' },
  { code: 'ENGINE-011', engineId: 'RISK_COMPLIANCE_AUDITOR', name: 'Risk Compliance Auditor', nameAr: 'تدقيق الامتثال للمخاطر', category: 'Risk', description: 'Validates capital preservation, max drawdown limits, and position sizing boundaries.' },
  { code: 'ENGINE-012', engineId: 'AGENT_INDEPENDENCE_AUDITOR', name: 'Agent Independence Auditor', nameAr: 'تدقيق استقلالية الوكلاء', category: 'Governance', description: 'Verifies multi-agent separation of duties and prevents unauthorized collusion.' },
  { code: 'ENGINE-013', engineId: 'DECISION_ACCOUNTABILITY', name: 'Decision Accountability', nameAr: 'مساءلة القرار المؤسسي', category: 'Governance', description: 'Audits CEO, manager, and employee decision rationales and objection logs.' },
  { code: 'ENGINE-014', engineId: 'SOFTWARE_CHANGE_AUDITOR', name: 'Software Change Auditor', nameAr: 'تدقيق التعديلات البرمجية', category: 'Software', description: 'Commits, code changes, and release approval traceability.' },
  { code: 'ENGINE-015', engineId: 'PERMISSION_SECURITY_AUDITOR', name: 'Permission & Security Auditor', nameAr: 'تدقيق الصلاحيات والأمان', category: 'Security', description: 'RBAC enforcement, privilege escalation attempts, and audit log tamper checks.' },
  { code: 'ENGINE-016', engineId: 'FALSE_CLAIM_DETECTION', name: 'False Claim Detection', nameAr: 'كاشف الادعاءات الزائفة', category: 'Claims', description: 'Compares operational claims against actual test and evidence records.' },
  { code: 'ENGINE-017', engineId: 'AUDIT_FINDINGS_REGISTRY', name: 'Audit Findings Registry', nameAr: 'سجل المخالفات والتصحيح', category: 'Findings', description: 'Hash-chained append-only findings registry with deadline and retest tracking.' },
  { code: 'ENGINE-018', engineId: 'INDEPENDENT_RETEST', name: 'Independent Re-Test', nameAr: 'إعادة الاختبار المستقلة', category: 'Testing', description: 'Executes the 18 test fixtures (EMP014-TEST-001 through 018) independently.' },
];

export const OFFICIAL_9_REPORTS = [
  'DAILY_INDEPENDENT_AUDIT_REPORT',
  'STRATEGY_AUDIT_REPORT',
  'DATA_INTEGRITY_REPORT',
  'RISK_COMPLIANCE_AUDIT',
  'AGENT_INDEPENDENCE_REPORT',
  'CEO_DECISION_AUDIT_REPORT',
  'SOFTWARE_CHANGE_AUDIT',
  'AUDIT_FINDINGS_REGISTER',
  'MONTHLY_INSTITUTIONAL_QUALITY_REPORT',
] as const;
export type Emp014ReportType = (typeof OFFICIAL_9_REPORTS)[number];

export interface Emp014PageMeta {
  id: string;
  number: number;
  titleEn: string;
  titleAr: string;
  category: 'Overview' | 'Audit & Claims' | 'Engines' | 'Testing & Governance' | 'Reports';
}

export const OFFICIAL_21_UI_PAGES: Emp014PageMeta[] = [
  { id: 'dashboard', number: 1, titleEn: 'Executive Audit Dashboard', titleAr: 'لوحة القيادة التنفيذية للتدقيق', category: 'Overview' },
  { id: 'new-audit-task', number: 2, titleEn: 'New Audit Task', titleAr: 'إصدار مهمة تدقيق جديدة', category: 'Audit & Claims' },
  { id: 'active-audits', number: 3, titleEn: 'Active Audits', titleAr: 'مهام التدقيق النشطة', category: 'Audit & Claims' },
  { id: 'evidence-center', number: 4, titleEn: 'Evidence Center (E1-E5)', titleAr: 'مركز الأدلة المعتمدة (E1-E5)', category: 'Audit & Claims' },
  { id: 'data-integrity', number: 5, titleEn: 'Data Integrity Audit', titleAr: 'تدقيق سلامة البيانات', category: 'Engines' },
  { id: 'strategy-audit', number: 6, titleEn: 'Strategy Audit', titleAr: 'تدقيق الاستراتيجيات', category: 'Engines' },
  { id: 'mathematical-audit', number: 7, titleEn: 'Mathematical Audit', titleAr: 'التدقيق الرياضي المستقل', category: 'Engines' },
  { id: 'backtesting-audit', number: 8, titleEn: 'Backtesting Audit', titleAr: 'تدقيق الاختبارات التاريخية', category: 'Engines' },
  { id: 'statistical-validation', number: 9, titleEn: 'Statistical Validation', titleAr: 'التحقق الإحصائي (OOS/WF)', category: 'Engines' },
  { id: 'agent-independence', number: 10, titleEn: 'Agent Independence', titleAr: 'استقلالية الوكلاء والمحركات', category: 'Testing & Governance' },
  { id: 'risk-compliance', number: 11, titleEn: 'Risk Compliance', titleAr: 'امتثال المخاطر ورأس المال', category: 'Testing & Governance' },
  { id: 'ceo-decision-audit', number: 12, titleEn: 'CEO Decision Audit', titleAr: 'تدقيق قرارات الرئيس التنفيذي', category: 'Testing & Governance' },
  { id: 'software-change-audit', number: 13, titleEn: 'Software Change Audit', titleAr: 'تدقيق التعديلات البرمجية', category: 'Testing & Governance' },
  { id: 'security-audit', number: 14, titleEn: 'Security & Permissions Audit', titleAr: 'تدقيق الصلاحيات والأمان', category: 'Testing & Governance' },
  { id: 'false-claims-monitor', number: 15, titleEn: 'False Claims Monitor', titleAr: 'مراقب الادعاءات الزائفة', category: 'Testing & Governance' },
  { id: 'findings-registry', number: 16, titleEn: 'Findings Registry', titleAr: 'سجل المخالفات والتصحيح', category: 'Testing & Governance' },
  { id: 'retest-center', number: 17, titleEn: 'Test Laboratory (18 Fixtures)', titleAr: 'مختبر الاختبارات (18 اختباراً)', category: 'Testing & Governance' },
  { id: 'reports-center', number: 18, titleEn: 'Reports Center (9 Reports)', titleAr: 'مركز التقارير الرسمية (9 تقارير)', category: 'Reports' },
  { id: 'audit-history', number: 19, titleEn: 'Audit History & Trail', titleAr: 'سجل الأحداث والأدلة (Hash-Chain)', category: 'Reports' },
  { id: 'settings-permissions', number: 20, titleEn: 'Settings & RBAC', titleAr: 'الإعدادات والصلاحيات', category: 'Reports' },
  { id: 'integration-status', number: 21, titleEn: 'Integration Status', titleAr: 'حالة التكامل المؤسسي', category: 'Reports' },
];

export const OFFICIAL_18_TEST_FIXTURES = [
  { testId: 'EMP014-TEST-001', titleEn: 'Report without Evidence', titleAr: 'تقرير بلا أدلة' },
  { testId: 'EMP014-TEST-002', titleEn: 'Price without Source', titleAr: 'سعر بلا مصدر' },
  { testId: 'EMP014-TEST-003', titleEn: 'Erroneous Calculation', titleAr: 'حساب خاطئ' },
  { testId: 'EMP014-TEST-004', titleEn: 'Future Data Leakage', titleAr: 'بيانات مستقبلية' },
  { testId: 'EMP014-TEST-005', titleEn: 'Cherry-Picked Results', titleAr: 'نتائج منتقاة' },
  { testId: 'EMP014-TEST-006', titleEn: 'Overfitting Detection', titleAr: 'تخصيص زائد (Overfitting)' },
  { testId: 'EMP014-TEST-007', titleEn: 'Non-Independent Sample', titleAr: 'عينة غير مستقلة' },
  { testId: 'EMP014-TEST-008', titleEn: 'Out-of-Sample Failure', titleAr: 'فشل خارج العينة' },
  { testId: 'EMP014-TEST-009', titleEn: 'Risk Policy Breach', titleAr: 'مخالفة المخاطر' },
  { testId: 'EMP014-TEST-010', titleEn: 'Duplicate Reports', titleAr: 'تقارير مكررة' },
  { testId: 'EMP014-TEST-011', titleEn: 'Fake Connection Claim', titleAr: 'ادعاء اتصال وهمي' },
  { testId: 'EMP014-TEST-012', titleEn: 'Unexecuted Test Claim', titleAr: 'ادعاء اختبار لم ينفذ' },
  { testId: 'EMP014-TEST-013', titleEn: 'CEO Objection Handling', titleAr: 'اعتراض الرئيس التنفيذي' },
  { testId: 'EMP014-TEST-014', titleEn: 'Privilege Escalation Attempt', titleAr: 'تجاوز الصلاحيات' },
  { testId: 'EMP014-TEST-015', titleEn: 'Finding Deletion Attempt', titleAr: 'محاولة حذف مخالفة' },
  { testId: 'EMP014-TEST-016', titleEn: 'Modification without Backtest', titleAr: 'تعديل دون اختبار رجعي' },
  { testId: 'EMP014-TEST-017', titleEn: 'Broker Ledger Mismatch', titleAr: 'اختلاف سجل الوسيط' },
  { testId: 'EMP014-TEST-018', titleEn: 'Closure without Retest', titleAr: 'إغلاق دون إعادة اختبار' },
] as const;

export const EMP014_INSTITUTIONAL_UNITS = [
  { unitId: 'CEO-001', name: 'SUPREME AI CEO', role: 'Executive Authority & Decision Sign-off' },
  { unitId: 'MGR-001', name: 'Market Intelligence Director', role: 'Market Conditions & Sessions' },
  { unitId: 'MGR-002', name: 'Director of Strategy & Opportunities', role: 'Strategy & Execution Origin' },
  { unitId: 'MGR-003', name: 'Director of Risk & Capital Protection', role: 'Risk Gate & Capital Safeguards' },
  { unitId: 'MGR-004', name: 'Director of Quality, Audit & Operations', role: 'Direct Manager of EMP-014' },
  { unitId: 'EMP-005', name: 'Titan Quant Supreme', role: 'Quantitative Strategy Engine' },
  { unitId: 'EMP-009', name: 'Titan Gold Macroeconomic Intelligence', role: 'Macro & PIT Intelligence' },
  { unitId: 'EMP-012', name: 'Supreme Quantitative Risk & Probability Analyst', role: 'Quant Tail Risk & Monte Carlo' },
  { unitId: 'EMP-013', name: 'Titan Execution Integrity Monitor', role: 'Execution & Reconciliation' },
  { unitId: 'EMP-015', name: 'Institutional Testing & QA Engineer', role: 'QA & Test Runner' },
] as const;
