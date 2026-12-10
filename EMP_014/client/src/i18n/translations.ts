/**
 * EMP-014 – Bilingual Arabic / English Dictionary (RTL / LTR Support)
 */
export type Emp014Lang = 'ar' | 'en';

export const EMP014_I18N = {
  ar: {
    brandTitle: 'EMP-014 – تدقيق القرارات المستقل (TITAN INDEPENDENT DECISION AUDITOR)',
    subtitle: 'منصة التدقيق المؤسسي المستقل للقرارات، الأدلة، الاستراتيجيات، والرياضيات لـ XAUUSD (الإصدار 2.0)',
    realTradingBanner: 'محظور تماماً تنفيذ التداول الحقيقي أو إرسال أوامر وسيط — التدقيق والمراجعة حصراً',
    refresh: 'تحديث البيانات الحية',
    modeLabel: 'وضع التشغيل',
    loading: 'جارٍ فحص المحركات الثمانية عشر للتدقيق المستقل...',
    noTasks: 'لا توجد مهام تدقيق مسجلة حتى الآن. استخدم قسم إصدار مهمة تدقيق جديدة للبدء.',
    categories: {
      Overview: 'نظرة عامة',
      'Audit & Claims': 'التدقيق والادعاءات',
      Engines: 'المحركات التخصصية',
      'Testing & Governance': 'الاختبارات والحوكمة',
      Reports: 'التقارير والسجلات',
    },
    kpis: {
      evidenceVerification: 'التحقق من الأدلة',
      dataIntegrity: 'سلامة البيانات',
      mathPrecision: 'الدقة الرياضية',
      strategyRobustness: 'صلابة الاستراتيجيات',
      riskCompliance: 'امتثال المخاطر',
      falseClaimDetection: 'كشف الادعاءات',
      findingsResolution: 'معالجة المخالفات',
      retestPassRate: 'نجاح إعادة الاختبار',
    },
    buttons: {
      createTask: 'إصدار مهمة تدقيق',
      registerClaim: 'تسجيل ادعاء جديد',
      uploadEvidence: 'رفع دليل (E1-E5)',
      createFinding: 'تسجيل مخالفة جديدة',
      runTests: 'تشغيل مختبر الاختبارات الـ 18',
      generateReport: 'توليد التقرير الرسمي',
      askGemini: 'تفسير عبر Gemini',
    },
  },
  en: {
    brandTitle: 'EMP-014 – TITAN INDEPENDENT DECISION AUDITOR',
    subtitle: 'Independent Institutional Auditing Platform for Decisions, Evidence, Strategies & Math for XAUUSD (v2.0)',
    realTradingBanner: 'REAL TRADING STRICTLY PROHIBITED — Audit, verification & compliance oversight only',
    refresh: 'Refresh Live State',
    modeLabel: 'Operating Mode',
    loading: 'Evaluating all 18 independent institutional audit engines...',
    noTasks: 'No audit tasks recorded yet. Create an audit task to begin investigation.',
    categories: {
      Overview: 'Overview',
      'Audit & Claims': 'Audit & Claims',
      Engines: 'Specialized Engines',
      'Testing & Governance': 'Testing & Governance',
      Reports: 'Reports & Ledger',
    },
    kpis: {
      evidenceVerification: 'Evidence Verification',
      dataIntegrity: 'Data Integrity Score',
      mathPrecision: 'Math Precision Rate',
      strategyRobustness: 'Strategy Robustness',
      riskCompliance: 'Risk Compliance Rate',
      falseClaimDetection: 'False Claim Detection',
      findingsResolution: 'Findings Resolution',
      retestPassRate: 'Retest Pass Rate',
    },
    buttons: {
      createTask: 'Create Audit Task',
      registerClaim: 'Register Audit Claim',
      uploadEvidence: 'Upload Evidence (E1-E5)',
      createFinding: 'Create Audit Finding',
      runTests: 'Run 18 Test Laboratory',
      generateReport: 'Generate Official Report',
      askGemini: 'Explain with Gemini',
    },
  },
} as const;
