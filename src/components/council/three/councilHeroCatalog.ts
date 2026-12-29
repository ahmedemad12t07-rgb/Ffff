export type HeroTier = 'CEO' | 'DIRECTOR' | 'KNIGHT';

export type DepartmentId = 'EXECUTIVE' | 'ANALYSIS' | 'STRATEGY' | 'RISK' | 'RESEARCH';

export interface HeroDefinition {
  id: string;
  personaAr: string;
  roleTitleAr: string;
  specialtyAr: string;
  tier: HeroTier;
  department: DepartmentId;
  supervisorId: string | null;
  auraHex: string;
  accentHex: string;
  hairHex: string;
  capeHex: string;
  scale: number;
  shoulderWidth: number;
  hairStyle: 'CROWN_SPIKE' | 'ICE_SWEEP' | 'REGAL_LONG' | 'SHORT_GUARD' | 'HOODED_SAGE' | 'KNIGHT_A' | 'KNIGHT_B';
  deskPos: [number, number, number];
  deskFacingY: number;
  meetingSpot: [number, number, number];
  standFacingY: number;
  briefSpot?: [number, number, number];
}

export const PALACE_COLORS = {
  obsidian: 0x05060a,
  navy: 0x0b1026,
  gold: 0xd4af37,
  goldBright: 0xf4d675,
  blue: 0x5ce1ff,
  profit: 0x2ee6a6,
  danger: 0xff3b5c,
  amber: 0xe38b4d,
  marbleDark: 0x0a0d16,
} as const;

export const HALL_LAYOUT = {
  floorRadius: 27,
  domeRadius: 29,
  sunPos: [0, 6.2, 0] as [number, number, number],
  tableCenter: [0, 0, 0] as [number, number, number],
  tableRadius: 3.1,
  tableHeight: 0.96,
  throneDaisPos: [0, 0, -13.2] as [number, number, number],
  throneTopY: 1.55,
  throneSeatZ: -13.4,
  ceoDescendPos: [0, 0, -4.6] as [number, number, number],
  groundSlamPos: [0, 0, -3.9] as [number, number, number],
} as const;

function arcDesk(
  radius: number,
  angleDeg: number
): { deskPos: [number, number, number]; deskFacingY: number; briefSpot: [number, number, number] } {
  const rad = (angleDeg * Math.PI) / 180;
  const x = Math.sin(rad) * radius;
  const z = Math.cos(rad) * radius;
  // Facing toward the central Gold Sun (0, 0, 0)
  const facing = Math.atan2(-x, -z);
  const bx = Math.sin(rad) * (radius - 2.2);
  const bz = Math.cos(rad) * (radius - 2.2);
  return {
    deskPos: [Number(x.toFixed(2)), 0, Number(z.toFixed(2))],
    deskFacingY: facing,
    briefSpot: [Number(bx.toFixed(2)), 0, Number(bz.toFixed(2))],
  };
}

// 4 Directors positioned around the inner council ring (radius 6.2)
const d1 = arcDesk(6.6, -54);  // MGR-001 Analysis (front-left)
const d2 = arcDesk(6.6, -126); // MGR-002 Strategy (back-left)
const d3 = arcDesk(6.6, 54);   // MGR-003 Risk (front-right)
const d4 = arcDesk(6.6, 126);  // MGR-004 Research & Audit (back-right)

// 15 Knights grouped naturally behind their respective Director (outer ring radius 11.4–12.4)
const e1 = arcDesk(11.6, -34);
const e2 = arcDesk(11.8, -50);
const e3 = arcDesk(11.8, -66);
const e4 = arcDesk(11.6, -82);

const e5 = arcDesk(11.6, -104);
const e6 = arcDesk(12.2, -120);
const e7 = arcDesk(12.2, -136);
const e8 = arcDesk(11.6, -152);

const e9 = arcDesk(11.6, 38);
const e10 = arcDesk(12.0, 56);
const e11 = arcDesk(11.6, 74);

const e12 = arcDesk(11.6, 102);
const e13 = arcDesk(12.2, 118);
const e14 = arcDesk(12.2, 134);
const e15 = arcDesk(11.6, 150);

export const HERO_CATALOG: HeroDefinition[] = [
  // CEO-001 — صقر العرش
  {
    id: 'CEO-001',
    personaAr: 'صقر العرش',
    roleTitleAr: 'الرئيس التنفيذي الأعلى',
    specialtyAr: 'القيادة والقرار الأعلى وختم المجلس',
    tier: 'CEO',
    department: 'EXECUTIVE',
    supervisorId: null,
    auraHex: '#D4AF37',
    accentHex: '#F4D675',
    hairHex: '#F3F6FF',
    capeHex: '#0A0D18',
    scale: 1.18,
    shoulderWidth: 1.08,
    hairStyle: 'CROWN_SPIKE',
    deskPos: [0, HALL_LAYOUT.throneTopY, HALL_LAYOUT.throneSeatZ],
    deskFacingY: 0,
    meetingSpot: HALL_LAYOUT.ceoDescendPos,
    standFacingY: 0,
  },

  // 4 Directors
  {
    id: 'MGR-001',
    personaAr: 'عين الصقيع',
    roleTitleAr: 'مدير التحليل واستخبارات السوق',
    specialtyAr: 'بنية الذهب والسيولة والأطر الزمنية',
    tier: 'DIRECTOR',
    department: 'ANALYSIS',
    supervisorId: 'CEO-001',
    auraHex: '#5CE1FF',
    accentHex: '#5CE1FF',
    hairHex: '#CFEFFF',
    capeHex: '#0B162C',
    scale: 1.06,
    shoulderWidth: 1.02,
    hairStyle: 'ICE_SWEEP',
    deskPos: d1.deskPos,
    deskFacingY: d1.deskFacingY,
    meetingSpot: [-3.55, 0, 1.55],
    standFacingY: Math.atan2(3.55, -1.55),
    briefSpot: d1.briefSpot,
  },
  {
    id: 'MGR-002',
    personaAr: 'سيدة الرقعة',
    roleTitleAr: 'مديرة الاستراتيجيات والكمّيات',
    specialtyAr: 'الفرضيات والاختبارات والفرص',
    tier: 'DIRECTOR',
    department: 'STRATEGY',
    supervisorId: 'CEO-001',
    auraHex: '#5CE1FF',
    accentHex: '#D4AF37',
    hairHex: '#1D2746',
    capeHex: '#10142A',
    scale: 1.02,
    shoulderWidth: 0.92,
    hairStyle: 'REGAL_LONG',
    deskPos: d2.deskPos,
    deskFacingY: d2.deskFacingY,
    meetingSpot: [-3.2, 0, -2.0],
    standFacingY: Math.atan2(3.2, 2.0),
    briefSpot: d2.briefSpot,
  },
  {
    id: 'MGR-003',
    personaAr: 'الجبل',
    roleTitleAr: 'مدير المخاطر وحماية رأس المال',
    specialtyAr: 'حدود 0.5% / 2% / 6% وحق النقض',
    tier: 'DIRECTOR',
    department: 'RISK',
    supervisorId: 'CEO-001',
    auraHex: '#E38B4D',
    accentHex: '#D4AF37',
    hairHex: '#3B342C',
    capeHex: '#1A130F',
    scale: 1.12,
    shoulderWidth: 1.24,
    hairStyle: 'SHORT_GUARD',
    deskPos: d3.deskPos,
    deskFacingY: d3.deskFacingY,
    meetingSpot: [3.55, 0, 1.55],
    standFacingY: Math.atan2(-3.55, -1.55),
    briefSpot: d3.briefSpot,
  },
  {
    id: 'MGR-004',
    personaAr: 'حارس المخطوطات',
    roleTitleAr: 'مدير الأبحاث والتدقيق المستقل',
    specialtyAr: 'التحقق من الأدلة والاعتراض التوثيقي',
    tier: 'DIRECTOR',
    department: 'RESEARCH',
    supervisorId: 'CEO-001',
    auraHex: '#2EE6A6',
    accentHex: '#2EE6A6',
    hairHex: '#D4E6DF',
    capeHex: '#0A1C1B',
    scale: 1.05,
    shoulderWidth: 0.98,
    hairStyle: 'HOODED_SAGE',
    deskPos: d4.deskPos,
    deskFacingY: d4.deskFacingY,
    meetingSpot: [3.2, 0, -2.0],
    standFacingY: Math.atan2(-3.2, 2.0),
    briefSpot: d4.briefSpot,
  },

  // Analysis Knights (EMP-001..004)
  {
    id: 'EMP-001',
    personaAr: 'فارس البنية السعرية',
    roleTitleAr: 'محلل BOS / CHOCH',
    specialtyAr: 'رصد كسور البنية والاتجاه المؤسسي',
    tier: 'KNIGHT',
    department: 'ANALYSIS',
    supervisorId: 'MGR-001',
    auraHex: '#5CE1FF',
    accentHex: '#5CE1FF',
    hairHex: '#A7D8F5',
    capeHex: '#0B1324',
    scale: 0.96,
    shoulderWidth: 0.96,
    hairStyle: 'KNIGHT_A',
    deskPos: e1.deskPos,
    deskFacingY: e1.deskFacingY,
    meetingSpot: e1.briefSpot,
    standFacingY: e1.deskFacingY,
    briefSpot: e1.briefSpot,
  },
  {
    id: 'EMP-002',
    personaAr: 'فارس السيولة',
    roleTitleAr: 'محلل العرض والطلب',
    specialtyAr: 'تجمعات السيولة ومناطق الامتصاص',
    tier: 'KNIGHT',
    department: 'ANALYSIS',
    supervisorId: 'MGR-001',
    auraHex: '#5CE1FF',
    accentHex: '#D4AF37',
    hairHex: '#22283A',
    capeHex: '#0B1324',
    scale: 0.95,
    shoulderWidth: 0.95,
    hairStyle: 'KNIGHT_B',
    deskPos: e2.deskPos,
    deskFacingY: e2.deskFacingY,
    meetingSpot: e2.briefSpot,
    standFacingY: e2.deskFacingY,
    briefSpot: e2.briefSpot,
  },
  {
    id: 'EMP-003',
    personaAr: 'فارس التذبذب',
    roleTitleAr: 'محلل ATR والجلسات',
    specialtyAr: 'سرعة الحركة ونبض لندن ونيويورك',
    tier: 'KNIGHT',
    department: 'ANALYSIS',
    supervisorId: 'MGR-001',
    auraHex: '#5CE1FF',
    accentHex: '#5CE1FF',
    hairHex: '#596782',
    capeHex: '#0B1324',
    scale: 0.96,
    shoulderWidth: 0.97,
    hairStyle: 'SHORT_GUARD',
    deskPos: e3.deskPos,
    deskFacingY: e3.deskFacingY,
    meetingSpot: e3.briefSpot,
    standFacingY: e3.deskFacingY,
    briefSpot: e3.briefSpot,
  },
  {
    id: 'EMP-004',
    personaAr: 'فارس الأخبار الكلية',
    roleTitleAr: 'محلل التقويم والفائدة',
    specialtyAr: 'رصد بيانات التضخم والأخبار عالية التأثير',
    tier: 'KNIGHT',
    department: 'ANALYSIS',
    supervisorId: 'MGR-001',
    auraHex: '#D4AF37',
    accentHex: '#5CE1FF',
    hairHex: '#C5B08B',
    capeHex: '#0B1324',
    scale: 0.95,
    shoulderWidth: 0.95,
    hairStyle: 'ICE_SWEEP',
    deskPos: e4.deskPos,
    deskFacingY: e4.deskFacingY,
    meetingSpot: e4.briefSpot,
    standFacingY: e4.deskFacingY,
    briefSpot: e4.briefSpot,
  },

  // Strategy Knights (EMP-005..008)
  {
    id: 'EMP-005',
    personaAr: 'فارس الفرضيات',
    roleTitleAr: 'مهندس القواعد الرياضية',
    specialtyAr: 'توثيق شروط الدخول والخروج بدقة',
    tier: 'KNIGHT',
    department: 'STRATEGY',
    supervisorId: 'MGR-002',
    auraHex: '#5CE1FF',
    accentHex: '#D4AF37',
    hairHex: '#1F2536',
    capeHex: '#0D1022',
    scale: 0.96,
    shoulderWidth: 0.96,
    hairStyle: 'KNIGHT_A',
    deskPos: e5.deskPos,
    deskFacingY: e5.deskFacingY,
    meetingSpot: e5.briefSpot,
    standFacingY: e5.deskFacingY,
    briefSpot: e5.briefSpot,
  },
  {
    id: 'EMP-006',
    personaAr: 'فارس الرصد',
    roleTitleAr: 'ماسح الفرص',
    specialtyAr: 'تأهيل المرشحين دون تنفيذ تلقائي',
    tier: 'KNIGHT',
    department: 'STRATEGY',
    supervisorId: 'MGR-002',
    auraHex: '#5CE1FF',
    accentHex: '#5CE1FF',
    hairHex: '#7A8CA8',
    capeHex: '#0D1022',
    scale: 0.95,
    shoulderWidth: 0.95,
    hairStyle: 'KNIGHT_B',
    deskPos: e6.deskPos,
    deskFacingY: e6.deskFacingY,
    meetingSpot: e6.briefSpot,
    standFacingY: e6.deskFacingY,
    briefSpot: e6.briefSpot,
  },
  {
    id: 'EMP-007',
    personaAr: 'فارس الزمن التاريخي',
    roleTitleAr: 'محلل الباكتيست',
    specialtyAr: 'محاكاة الصفقات التاريخية ومنحنى الرصيد',
    tier: 'KNIGHT',
    department: 'STRATEGY',
    supervisorId: 'MGR-002',
    auraHex: '#5CE1FF',
    accentHex: '#D4AF37',
    hairHex: '#DCE3F2',
    capeHex: '#0D1022',
    scale: 0.96,
    shoulderWidth: 0.96,
    hairStyle: 'REGAL_LONG',
    deskPos: e7.deskPos,
    deskFacingY: e7.deskFacingY,
    meetingSpot: e7.briefSpot,
    standFacingY: e7.deskFacingY,
    briefSpot: e7.briefSpot,
  },
  {
    id: 'EMP-008',
    personaAr: 'فارس الإجهاد',
    roleTitleAr: 'اختبار السبريد والانزلاق',
    specialtyAr: 'فحص حساسية الاستراتيجية لتكاليف التنفيذ',
    tier: 'KNIGHT',
    department: 'STRATEGY',
    supervisorId: 'MGR-002',
    auraHex: '#D4AF37',
    accentHex: '#5CE1FF',
    hairHex: '#2C3144',
    capeHex: '#0D1022',
    scale: 0.97,
    shoulderWidth: 0.98,
    hairStyle: 'SHORT_GUARD',
    deskPos: e8.deskPos,
    deskFacingY: e8.deskFacingY,
    meetingSpot: e8.briefSpot,
    standFacingY: e8.deskFacingY,
    briefSpot: e8.briefSpot,
  },

  // Risk Knights (EMP-009..011)
  {
    id: 'EMP-009',
    personaAr: 'فارس الخزينة',
    roleTitleAr: 'مراقب رأس المال والهامش',
    specialtyAr: 'متابعة الرصيد والهامش المتاح',
    tier: 'KNIGHT',
    department: 'RISK',
    supervisorId: 'MGR-003',
    auraHex: '#D4AF37',
    accentHex: '#E38B4D',
    hairHex: '#43382E',
    capeHex: '#15100D',
    scale: 0.98,
    shoulderWidth: 1.02,
    hairStyle: 'SHORT_GUARD',
    deskPos: e9.deskPos,
    deskFacingY: e9.deskFacingY,
    meetingSpot: e9.briefSpot,
    standFacingY: e9.deskFacingY,
    briefSpot: e9.briefSpot,
  },
  {
    id: 'EMP-010',
    personaAr: 'فارس الميزان',
    roleTitleAr: 'حساب حجم العقد',
    specialtyAr: 'ضبط المخاطرة بنسبة 0.5% كحد أقصى',
    tier: 'KNIGHT',
    department: 'RISK',
    supervisorId: 'MGR-003',
    auraHex: '#D4AF37',
    accentHex: '#E38B4D',
    hairHex: '#1D1E25',
    capeHex: '#15100D',
    scale: 0.96,
    shoulderWidth: 1.0,
    hairStyle: 'KNIGHT_A',
    deskPos: e10.deskPos,
    deskFacingY: e10.deskFacingY,
    meetingSpot: e10.briefSpot,
    standFacingY: e10.deskFacingY,
    briefSpot: e10.briefSpot,
  },
  {
    id: 'EMP-011',
    personaAr: 'حارس الإيقاف',
    roleTitleAr: 'حماية التراجع والطوارئ',
    specialtyAr: 'تطبيق الإيقاف الفوري عند خرق الحدود',
    tier: 'KNIGHT',
    department: 'RISK',
    supervisorId: 'MGR-003',
    auraHex: '#FF3B5C',
    accentHex: '#FF3B5C',
    hairHex: '#281F22',
    capeHex: '#180B0F',
    scale: 0.99,
    shoulderWidth: 1.04,
    hairStyle: 'SHORT_GUARD',
    deskPos: e11.deskPos,
    deskFacingY: e11.deskFacingY,
    meetingSpot: e11.briefSpot,
    standFacingY: e11.deskFacingY,
    briefSpot: e11.briefSpot,
  },

  // Research & Audit Knights (EMP-012..015)
  {
    id: 'EMP-012',
    personaAr: 'فارس الذاكرة',
    roleTitleAr: 'أرشفة المؤسسة والإصدارات',
    specialtyAr: 'حفظ القرارات والأدلة والدروس السابقة',
    tier: 'KNIGHT',
    department: 'RESEARCH',
    supervisorId: 'MGR-004',
    auraHex: '#2EE6A6',
    accentHex: '#2EE6A6',
    hairHex: '#B6C9C3',
    capeHex: '#0A1718',
    scale: 0.95,
    shoulderWidth: 0.94,
    hairStyle: 'HOODED_SAGE',
    deskPos: e12.deskPos,
    deskFacingY: e12.deskFacingY,
    meetingSpot: e12.briefSpot,
    standFacingY: e12.deskFacingY,
    briefSpot: e12.briefSpot,
  },
  {
    id: 'EMP-013',
    personaAr: 'فارس النبض',
    roleTitleAr: 'سلامة التغذية والاتصال',
    specialtyAr: 'مراقبة حداثة أسعار الذهب والمصادر',
    tier: 'KNIGHT',
    department: 'RESEARCH',
    supervisorId: 'MGR-004',
    auraHex: '#2EE6A6',
    accentHex: '#5CE1FF',
    hairHex: '#212936',
    capeHex: '#0A1718',
    scale: 0.95,
    shoulderWidth: 0.95,
    hairStyle: 'KNIGHT_B',
    deskPos: e13.deskPos,
    deskFacingY: e13.deskFacingY,
    meetingSpot: e13.briefSpot,
    standFacingY: e13.deskFacingY,
    briefSpot: e13.briefSpot,
  },
  {
    id: 'EMP-014',
    personaAr: 'فارس النقد',
    roleTitleAr: 'مدقق الامتثال والمعترض',
    specialtyAr: 'كشف الثغرات ورفض القرارات غير المثبتة',
    tier: 'KNIGHT',
    department: 'RESEARCH',
    supervisorId: 'MGR-004',
    auraHex: '#2EE6A6',
    accentHex: '#D4AF37',
    hairHex: '#DDE7E3',
    capeHex: '#0A1718',
    scale: 0.97,
    shoulderWidth: 0.97,
    hairStyle: 'KNIGHT_A',
    deskPos: e14.deskPos,
    deskFacingY: e14.deskFacingY,
    meetingSpot: e14.briefSpot,
    standFacingY: e14.deskFacingY,
    briefSpot: e14.briefSpot,
  },
  {
    id: 'EMP-015',
    personaAr: 'فارس البوابات',
    roleTitleAr: 'جودة الاختبارات والإصدار',
    specialtyAr: 'التحقق من السجلات قبل أي اعتماد',
    tier: 'KNIGHT',
    department: 'RESEARCH',
    supervisorId: 'MGR-004',
    auraHex: '#2EE6A6',
    accentHex: '#D4AF37',
    hairHex: '#46585A',
    capeHex: '#0A1718',
    scale: 0.95,
    shoulderWidth: 0.95,
    hairStyle: 'SHORT_GUARD',
    deskPos: e15.deskPos,
    deskFacingY: e15.deskFacingY,
    meetingSpot: e15.briefSpot,
    standFacingY: e15.deskFacingY,
    briefSpot: e15.briefSpot,
  },
];

export const HERO_BY_ID: Record<string, HeroDefinition> = Object.fromEntries(
  HERO_CATALOG.map((h) => [h.id, h])
);
