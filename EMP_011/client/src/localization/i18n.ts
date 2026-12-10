/**
 * EMP-011 – Bilingual Localization Dictionary (Arabic RTL / English LTR)
 */
export type Emp011Lang = 'ar' | 'en';

export const EMP011_I18N: Record<
  Emp011Lang,
  {
    headerTitle: string;
    headerSubtitle: string;
    institution: string;
    managerAuthority: string;
    marketScope: string;
    readOnlyBadge: string;
    refreshBtn: string;
    runTestsBtn: string;
    prohibitExecBtn: string;
    langToggle: string;
    navSearchPlaceholder: string;
    noData: string;
    loading: string;
    statusLabel: string;
    protectionLevelLabel: string;
    accountUnitLabel: string;
    policyStatusLabel: string;
    auditChainLabel: string;
    postgresLabel: string;
    mt5Label: string;
    saveSnapshotBtn: string;
    validateSpecBtn: string;
    createPolicyBtn: string;
    approvePolicyBtn: string;
    calculateSizeBtn: string;
    runPreTradeBtn: string;
    runStressBtn: string;
    runMonteCarloBtn: string;
    triggerHaltBtn: string;
    approveRecoveryBtn: string;
    validateBacktestBtn: string;
    importReadOnlyBtn: string;
    generateReportBtn: string;
    explainGeminiBtn: string;
    downloadOpenApiBtn: string;
    saveMarketQuoteBtn: string;
    saveCurrencyRateBtn: string;
    verifiedOnlyNote: string;
    centUnverifiedWarning: string;
    policyMissingWarning: string;
    executionProhibitedNotice: string;
  }
> = {
  ar: {
    headerTitle: 'EMP-011 · المختص الأعلى لإدارة رأس المال وهندسة المخاطر',
    headerSubtitle: 'نظام حتمي للحفاظ على رأس المال والتحقق قبل الصفقات – XAUUSD · Cent Account',
    institution: 'SUPREME GOLD AI INSTITUTION',
    managerAuthority: 'المدير المباشر: MGR-003 · المرجعية العليا: CEO-001',
    marketScope: 'XAUUSD فقط · حساب السنت (Cent Account)',
    readOnlyBadge: 'للقراءة فقط · تنفيذ الأوامر محظور',
    refreshBtn: 'تحديث البيانات',
    runTestsBtn: 'تشغيل 82 اختباراً',
    prohibitExecBtn: 'اختبار حظر التنفيذ (403)',
    langToggle: 'English (LTR)',
    navSearchPlaceholder: 'بحث في الصفحات الـ 26...',
    noData: 'غير متوفر / لم يتم التحقق بعد',
    loading: 'جارٍ تحميل بيانات رأس المال...',
    statusLabel: 'الحالة التشغيلية',
    protectionLevelLabel: 'مستوى الحماية الحالي',
    accountUnitLabel: 'حالة وحدة المال (Cent)',
    policyStatusLabel: 'حالة سياسة المخاطر',
    auditChainLabel: 'سلامة سلسلة التدقيق',
    postgresLabel: 'قاعدة PostgreSQL',
    mt5Label: 'جسر MT5 (للقراءة فقط)',
    saveSnapshotBtn: 'حفظ لقطة الحساب الموثقة',
    validateSpecBtn: 'التحقق وحفظ مواصفات الوسيط',
    createPolicyBtn: 'إنشاء مسودة سياسة (MGR-003)',
    approvePolicyBtn: 'اعتماد السياسة (MGR-003)',
    calculateSizeBtn: 'حساب حجم الصفقة الحتمي',
    runPreTradeBtn: 'تشغيل بوابة التحقق (19 خطوة)',
    runStressBtn: 'تشغيل اختبار الضغط',
    runMonteCarloBtn: 'تشغيل محاكاة مونت كارلو',
    triggerHaltBtn: 'تفعيل الإيقاف الطارئ (HALT)',
    approveRecoveryBtn: 'اعتماد الاستعادة والحوكمة',
    validateBacktestBtn: 'فحص ملف CSV التاريخي',
    importReadOnlyBtn: 'استيراد لقطة حساب تجريبي (Read-Only)',
    generateReportBtn: 'توليد التقرير المؤسسي',
    explainGeminiBtn: 'شرح السجل الموثق عبر Gemini',
    downloadOpenApiBtn: 'عرض OpenAPI 3.1',
    saveMarketQuoteBtn: 'حفظ تسعير السوق XAUUSD',
    saveCurrencyRateBtn: 'حفظ سعر تحويل العملة',
    verifiedOnlyNote: 'نظام صارم لاختيار الحفظ (Fail-Closed): يُمنع اختراع الأرصدة أو المواصفات أو تحويل السنت.',
    centUnverifiedWarning: 'تحويل السنت غير موثق بدليل وسيط صريح (ACCOUNT_SPECIFICATION_UNVERIFIED).',
    policyMissingWarning: 'لا توجد سياسة مخاطر معتمدة من MGR-003 (RISK_POLICY_NOT_CONFIGURED).',
    executionProhibitedNotice: 'EMP-011 معزول بالكامل عن إرسال أو تعديل أو إغلاق صفقات الوسيط.',
  },
  en: {
    headerTitle: 'EMP-011 · SUPREME CAPITAL MANAGEMENT SPECIALIST',
    headerSubtitle: 'Deterministic Capital Preservation & Pre-Trade Risk Gate – XAUUSD · Cent Account',
    institution: 'SUPREME GOLD AI INSTITUTION',
    managerAuthority: 'Direct Manager: MGR-003 · Executive Authority: CEO-001',
    marketScope: 'XAUUSD Only · Cent Account',
    readOnlyBadge: 'READ-ONLY · ORDER EXECUTION PROHIBITED',
    refreshBtn: 'Refresh State',
    runTestsBtn: 'Run 82 Tests',
    prohibitExecBtn: 'Test Execution Block (403)',
    langToggle: 'العربية (RTL)',
    navSearchPlaceholder: 'Filter 26 pages...',
    noData: 'Not Established / Unverified',
    loading: 'Loading capital & risk telemetry...',
    statusLabel: 'Operational Status',
    protectionLevelLabel: 'Protection Level',
    accountUnitLabel: 'Cent Scale Verification',
    policyStatusLabel: 'Risk Policy Status',
    auditChainLabel: 'Audit Hash Chain',
    postgresLabel: 'PostgreSQL Status',
    mt5Label: 'MT5 Read-Only Bridge',
    saveSnapshotBtn: 'Save Verified Account Snapshot',
    validateSpecBtn: 'Validate & Save Broker Spec',
    createPolicyBtn: 'Create Draft Policy (MGR-003)',
    approvePolicyBtn: 'Approve Policy (MGR-003)',
    calculateSizeBtn: 'Calculate Deterministic Size',
    runPreTradeBtn: 'Run 19-Step Pre-Trade Gate',
    runStressBtn: 'Run Stress Simulation',
    runMonteCarloBtn: 'Run Monte Carlo Simulation',
    triggerHaltBtn: 'Trigger Emergency HALT',
    approveRecoveryBtn: 'Approve Governance Recovery',
    validateBacktestBtn: 'Validate Historical CSV',
    importReadOnlyBtn: 'Import Read-Only Demo Snapshot',
    generateReportBtn: 'Generate Institutional Report',
    explainGeminiBtn: 'Explain Verified Record (Gemini)',
    downloadOpenApiBtn: 'Inspect OpenAPI 3.1',
    saveMarketQuoteBtn: 'Save Market Quote XAUUSD',
    saveCurrencyRateBtn: 'Save FX Conversion Rate',
    verifiedOnlyNote: 'Fail-Closed Discipline: Never infers balances, broker specs, policies, or Cent scaling.',
    centUnverifiedWarning: 'Cent scaling unverified by explicit broker evidence (ACCOUNT_SPECIFICATION_UNVERIFIED).',
    policyMissingWarning: 'No MGR-003 approved risk policy active (RISK_POLICY_NOT_CONFIGURED).',
    executionProhibitedNotice: 'EMP-011 is strictly prohibited from sending, modifying, or closing broker orders.',
  },
};

export function tr(lang: Emp011Lang, ar: string, en: string): string {
  return lang === 'ar' ? ar : en;
}
