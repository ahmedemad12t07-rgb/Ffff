import type { AgentRecord, CandleBar, TwelveDataLiveQuote } from '../../types';

export type VisualMode = 'prestige' | 'focus';

export interface MindMeta {
  id: string;
  shortLabel: string;
  specialty: string;
  iconKey:
    | 'crown'
    | 'compass'
    | 'git'
    | 'shield'
    | 'audit'
    | 'structure'
    | 'liquidity'
    | 'volatility'
    | 'news'
    | 'hypothesis'
    | 'scanner'
    | 'backtest'
    | 'stress'
    | 'equity'
    | 'sizing'
    | 'hardstop'
    | 'memory'
    | 'feed'
    | 'compliance'
    | 'qa';
  accent: string;
  missionSummary: string;
}

export const MIND_META: Record<string, MindMeta> = {
  'CEO-001': {
    id: 'CEO-001',
    shortLabel: 'العقل الرئيس',
    specialty: 'القيادة التنفيذية والقرار الأعلى',
    iconKey: 'crown',
    accent: '#F4D675',
    missionSummary: 'تنسيق المديرين الأربعة وإصدار القرارات المقيدة بالمخاطر والتدقيق المستقل.',
  },
  'MGR-001': {
    id: 'MGR-001',
    shortLabel: 'التحليل',
    specialty: 'استخبارات السوق وبنية الذهب',
    iconKey: 'compass',
    accent: '#D4AF37',
    missionSummary: 'توحيد قراءات الاتجاه والسيولة والتذبذب والأخبار عبر أطر XAUUSD.',
  },
  'MGR-002': {
    id: 'MGR-002',
    shortLabel: 'الاستراتيجيات',
    specialty: 'الأبحاث الكمّية والفرص',
    iconKey: 'git',
    accent: '#5CA9E6',
    missionSummary: 'حوكمة الفرضيات ومراجعة الاختبارات التاريخية وصلاحية الاستراتيجيات.',
  },
  'MGR-003': {
    id: 'MGR-003',
    shortLabel: 'المخاطر',
    specialty: 'حماية رأس المال وحق النقض',
    iconKey: 'shield',
    accent: '#E38B4D',
    missionSummary: 'فرض حدود التراجع اليومي والكلي وإيقاف الطوارئ عند أي خرق.',
  },
  'MGR-004': {
    id: 'MGR-004',
    shortLabel: 'الأبحاث والتدقيق',
    specialty: 'التدقيق والجودة والامتثال',
    iconKey: 'audit',
    accent: '#56C4A7',
    missionSummary: 'التحقق المستقل من الأدلة والأخبار وجودة البيانات قبل أي اعتماد.',
  },
  'EMP-001': {
    id: 'EMP-001',
    shortLabel: 'البنية السعرية',
    specialty: 'BOS / CHOCH والاتجاه',
    iconKey: 'structure',
    accent: '#D4AF37',
    missionSummary: 'رصد كسور البنية السعرية وتحديد الاتجاه المؤسسي للذهب.',
  },
  'EMP-002': {
    id: 'EMP-002',
    shortLabel: 'السيولة والعرض',
    specialty: 'مناطق العرض والطلب',
    iconKey: 'liquidity',
    accent: '#E2C36B',
    missionSummary: 'تحديد تجمعات السيولة ومناطق الامتصاص ومصائد السعر.',
  },
  'EMP-003': {
    id: 'EMP-003',
    shortLabel: 'التذبذب والجلسات',
    specialty: 'ATR ونبض السيولة',
    iconKey: 'volatility',
    accent: '#C99E48',
    missionSummary: 'قياس سرعة الحركة وملاءمة جلسات طوكيو ولندن ونيويورك.',
  },
  'EMP-004': {
    id: 'EMP-004',
    shortLabel: 'الأخبار الكلية',
    specialty: 'التقويم الاقتصادي والفائدة',
    iconKey: 'news',
    accent: '#F2A93B',
    missionSummary: 'رصد بيانات التضخم والفائدة الأمريكية ومخاطر الأخبار العالية.',
  },
  'EMP-005': {
    id: 'EMP-005',
    shortLabel: 'هندسة الفرضيات',
    specialty: 'توثيق القواعد الرياضية',
    iconKey: 'hypothesis',
    accent: '#63B3ED',
    missionSummary: 'صياغة شروط الدخول والخروج ووقف الخسارة دون غموض.',
  },
  'EMP-006': {
    id: 'EMP-006',
    shortLabel: 'ماسح الفرص',
    specialty: 'تأهيل المرشحين',
    iconKey: 'scanner',
    accent: '#4F9DDE',
    missionSummary: 'فحص توافق شروط السوق مع الاستراتيجية دون تنفيذ تلقائي.',
  },
  'EMP-007': {
    id: 'EMP-007',
    shortLabel: 'الاختبار التاريخي',
    specialty: 'المحاكاة ومنحنى رأس المال',
    iconKey: 'backtest',
    accent: '#7A9CE8',
    missionSummary: 'تشغيل اختبارات تاريخية موثقة بسجل صفقات كامل.',
  },
  'EMP-008': {
    id: 'EMP-008',
    shortLabel: 'اختبار الإجهاد',
    specialty: 'السبريد والانزلاق وWF',
    iconKey: 'stress',
    accent: '#8C8CE6',
    missionSummary: 'اختبار حساسية الأرباح لتوسع السبريد والانزلاق وتغيّر الأنظمة.',
  },
  'EMP-009': {
    id: 'EMP-009',
    shortLabel: 'رأس المال',
    specialty: 'السيولة والهامش',
    iconKey: 'equity',
    accent: '#E38B4D',
    missionSummary: 'متابعة الرصيد والسيولة ومستوى الهامش المتاح لحظياً.',
  },
  'EMP-010': {
    id: 'EMP-010',
    shortLabel: 'حجم العقد',
    specialty: 'حساب المخاطر بدقة',
    iconKey: 'sizing',
    accent: '#E57A5F',
    missionSummary: 'تحديد حجم العقد الآمن وفق وقف الخسارة ومواصفات الوسيط.',
  },
  'EMP-011': {
    id: 'EMP-011',
    shortLabel: 'حارس الطوارئ',
    specialty: 'حدود التراجع والقتل',
    iconKey: 'hardstop',
    accent: '#E34D59',
    missionSummary: 'تطبيق الإيقاف الفوري عند الاقتراب من سقف التراجع اليومي.',
  },
  'EMP-012': {
    id: 'EMP-012',
    shortLabel: 'الذاكرة المؤسسية',
    specialty: 'الأرشفة والإصدارات',
    iconKey: 'memory',
    accent: '#4FB89D',
    missionSummary: 'حفظ القرارات والأدلة والدروس السابقة مع بصمة التحقق.',
  },
  'EMP-013': {
    id: 'EMP-013',
    shortLabel: 'تكامل البيانات',
    specialty: 'سلامة التغذية والاتصال',
    iconKey: 'feed',
    accent: '#3FA7A3',
    missionSummary: 'مراقبة حداثة أسعار الذهب وزمن استجابة المصادر.',
  },
  'EMP-014': {
    id: 'EMP-014',
    shortLabel: 'مدقق الامتثال',
    specialty: 'النقد المستقل للقرارات',
    iconKey: 'compliance',
    accent: '#6CC48E',
    missionSummary: 'كشف التجاوزات ورفض الاعتمادات غير المدعومة بأدلة.',
  },
  'EMP-015': {
    id: 'EMP-015',
    shortLabel: 'جودة الاختبارات',
    specialty: 'بوابات التحقق والإصدار',
    iconKey: 'qa',
    accent: '#5EB2B8',
    missionSummary: 'التأكد من صحة السجلات والاختبارات قبل رفع أي توصية.',
  },
};

export const STATUS_AR: Record<string, { label: string; color: string }> = {
  ACTIVE: { label: 'نشط', color: '#20B486' },
  RUNNING: { label: 'قيد التشغيل', color: '#F4D675' },
  IDLE: { label: 'جاهز', color: '#9CC4B8' },
  WAITING: { label: 'بانتظار إشارة', color: '#F2A93B' },
  NOT_CONNECTED: { label: 'غير متصل بمصدر حي', color: '#9298A5' },
  ERROR: { label: 'تنبيه خطأ', color: '#E34D59' },
  HALTED: { label: 'متوقف طارئاً', color: '#E34D59' },
};

export function getStatusInfo(status?: string) {
  if (!status) return { label: 'غير محدد', color: '#9298A5' };
  return STATUS_AR[status.toUpperCase()] ?? { label: status, color: '#9298A5' };
}

export interface GlobalSessionStatus {
  id: 'tokyo' | 'london' | 'newyork';
  nameAr: string;
  hoursUtc: string;
  isOpen: boolean;
  isOverlap: boolean;
}

export function getGlobalGoldSessions(now: Date = new Date()): GlobalSessionStatus[] {
  const utcHour = now.getUTCHours() + now.getUTCMinutes() / 60;
  const tokyoOpen = utcHour >= 0 && utcHour < 9;
  const londonOpen = utcHour >= 8 && utcHour < 17;
  const nyOpen = utcHour >= 13 && utcHour < 22;
  const overlap = londonOpen && nyOpen;

  return [
    { id: 'tokyo', nameAr: 'طوكيو', hoursUtc: '00:00–09:00 UTC', isOpen: tokyoOpen, isOverlap: tokyoOpen && londonOpen },
    { id: 'london', nameAr: 'لندن', hoursUtc: '08:00–17:00 UTC', isOpen: londonOpen, isOverlap: overlap },
    { id: 'newyork', nameAr: 'نيويورك', hoursUtc: '13:00–22:00 UTC', isOpen: nyOpen, isOverlap: overlap },
  ];
}

export function buildFallbackAgents(): AgentRecord[] {
  const now = new Date().toISOString();
  const supervisors: Record<string, string | null> = {
    'CEO-001': null,
    'MGR-001': 'CEO-001',
    'MGR-002': 'CEO-001',
    'MGR-003': 'CEO-001',
    'MGR-004': 'CEO-001',
    'EMP-001': 'MGR-001',
    'EMP-002': 'MGR-001',
    'EMP-003': 'MGR-001',
    'EMP-004': 'MGR-001',
    'EMP-005': 'MGR-002',
    'EMP-006': 'MGR-002',
    'EMP-007': 'MGR-002',
    'EMP-008': 'MGR-002',
    'EMP-009': 'MGR-003',
    'EMP-010': 'MGR-003',
    'EMP-011': 'MGR-003',
    'EMP-012': 'MGR-004',
    'EMP-013': 'MGR-004',
    'EMP-014': 'MGR-004',
    'EMP-015': 'MGR-004',
  };

  return Object.values(MIND_META).map((m) => ({
    id: m.id,
    code: m.id,
    name_ar: m.shortLabel,
    name_en: m.id,
    role_title: m.specialty,
    tier: m.id === 'CEO-001' ? 'EXECUTIVE' : m.id.startsWith('MGR-') ? 'DIRECTOR' : 'SPECIALIST',
    supervisor_id: supervisors[m.id] ?? null,
    status: m.id.startsWith('EMP-00') ? 'WAITING' : 'IDLE',
    last_task: null,
    last_report: null,
    task_count: 0,
    error_rate: null,
    responsibilities_json: JSON.stringify([m.missionSummary]),
    permissions_json: JSON.stringify([]),
    last_updated: now,
  }));
}

export interface CouncilDirectorOpinion {
  directorId: string;
  departmentAr: string;
  stance: 'APPROVE' | 'CAUTION' | 'REJECT';
  stanceLabel: string;
  confidencePct: number;
  summary: string;
  evidenceNote: string;
}

export interface CouncilDecisionCase {
  id: string;
  title: string;
  symbol: string;
  direction: 'BUY' | 'SELL' | 'HOLD';
  proposedRiskPct: number;
  isDemo: boolean;
  contextLine: string;
  opinions: CouncilDirectorOpinion[];
  contrarian: {
    mindId: string;
    titleAr: string;
    verdictLabel: string;
    flaws: string[];
    questionToCeo: string;
  };
  defaultCeoSeal: {
    decision: 'APPROVED' | 'REJECTED';
    reason: string;
    sealedAt: string;
  };
}

export const DEMO_DECISION_CASE: CouncilDecisionCase = {
  id: 'SIM-DEC-2026-001',
  title: 'مراجعة فرضية ارتداد الذهب من منطقة طلب H1',
  symbol: 'XAUUSD',
  direction: 'HOLD',
  proposedRiskPct: 0.5,
  isDemo: true,
  contextLine: 'نموذج تجريبي توضيحي لمعاينة غرفة القرار — لا يُنشئ أي أمر تداول حقيقي.',
  opinions: [
    {
      directorId: 'MGR-001',
      departmentAr: 'التحليل واستخبارات السوق',
      stance: 'APPROVE',
      stanceLabel: 'مؤيد بحذر',
      confidencePct: 68,
      summary: 'البنية السعرية على إطار H4 تميل للصعود مع سحب سيولة واضح قرب القاع الداخلي.',
      evidenceNote: 'يحتاج تأكيد إغلاق M15 فوق آخر قمة هابطة قبل أي تفعيل.',
    },
    {
      directorId: 'MGR-002',
      departmentAr: 'الاستراتيجيات والكمّيات',
      stance: 'CAUTION',
      stanceLabel: 'متحفظ إحصائياً',
      confidencePct: 44,
      summary: 'العينة التاريخية الحالية ما زالت قيد إعادة التحقق ولا تكفي لاعتماد تفوّق إحصائي صلب.',
      evidenceNote: 'بوابات PBO وDSR تتطلب سجل صفقات خام متكامل بعد التكاليف.',
    },
    {
      directorId: 'MGR-003',
      departmentAr: 'المخاطر وحماية رأس المال',
      stance: 'APPROVE',
      stanceLabel: 'ضمن الحدود',
      confidencePct: 79,
      summary: 'حجم المخاطرة المقترح 0.5% يقع ضمن سقف سياسة DEFAULT-RISK (حد يومي 2% وكلي 6%).',
      evidenceNote: 'يُمنع التنفيذ التلقائي طالما وضع الوسيط مغلق.',
    },
    {
      directorId: 'MGR-004',
      departmentAr: 'الأبحاث والتدقيق والجودة',
      stance: 'REJECT',
      stanceLabel: 'اعتراض توثيقي',
      confidencePct: 86,
      summary: 'عدم اكتمال التحقق الخارجي من أثر السبريد المرتفع أثناء تداخل الجلسات يمنع الاعتماد النهائي.',
      evidenceNote: 'مطلوب إعادة اختبار مستقل للفرضية على بيانات خارج العينة.',
    },
  ],
  contrarian: {
    mindId: 'EMP-014',
    titleAr: 'العقل المعارض · مدقق الامتثال المستقل',
    verdictLabel: 'كشف ثغرات التوصية',
    flaws: [
      'الاعتماد على تأكيد شمعة واحدة يرفع احتمال الإشارة الكاذبة عند توسع السبريد.',
      'صافي الأرباح بعد العمولات والانزلاق غير مثبت بعد في سجل مستقل موقّع.',
      'احتمال تداخل خبر أمريكي عالي التأثير يغيّر سلوك التذبذب خلال دقائق.',
    ],
    questionToCeo: 'هل تبرّر الأدلة الحالية كسر قاعدة التحفظ أم يجب الإبقاء على وضع الانتظار؟',
  },
  defaultCeoSeal: {
    decision: 'REJECTED',
    reason: 'تُؤجَّل التوصية التزاماً بحكم المراجع المستقل (MGR-004) وملاحظة العقل المعارض حتى اكتمال أدلة خارج العينة بعد التكاليف.',
    sealedAt: 'ختم تجريبي',
  },
};

export const DEMO_XAU_CANDLES: number[] = [
  2641.2, 2642.8, 2641.5, 2644.1, 2646.0, 2644.9, 2647.3, 2649.1,
  2648.0, 2650.4, 2652.8, 2651.2, 2654.0, 2653.1, 2655.6, 2654.4,
  2657.2, 2656.5, 2659.0, 2661.3, 2659.8, 2662.4, 2664.1, 2663.2,
];

export interface CouncilDashboardData {
  agents: AgentRecord[];
  agentsIsDemo: boolean;
  quote: TwelveDataLiveQuote | null;
  quoteConnected: boolean;
  candles: CandleBar[];
  candlesIsDemo: boolean;
  riskHalted: boolean;
  riskHaltReason: string | null;
  currentDrawdownPct: number;
  maxDailyDdPct: number;
  maxTotalDdPct: number;
  maxRiskPerTradePct: number;
  dailyPnl: number | null;
  balance: number | null;
  equity: number | null;
  openAlertsCount: number;
  hasCriticalAlert: boolean;
  criticalAlertText: string | null;
  volatilityPct: number;
}
