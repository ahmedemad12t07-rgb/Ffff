import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Database,
  Download,
  FileText,
  FlaskConical,
  Lock,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../../src/lib/api';
import type {
  CompletenessSummary,
  EvidenceRecord,
  InstitutionalResearchAuditReport,
  MindResearchAudit,
  ResearchClassification,
  ResearchDimensionCode,
} from '../types';

type SectionTabId =
  | 'overview'
  | 'minds'
  | 'managers'
  | 'employees'
  | 'engines'
  | 'data'
  | 'methodology'
  | 'evidence'
  | 'gaps'
  | 'matrix'
  | 'report';

const SECTION_TABS: Array<{ id: SectionTabId; label: string }> = [
  { id: 'overview', label: 'نظرة عامة' },
  { id: 'minds', label: 'العقول العشرون' },
  { id: 'managers', label: 'المدراء' },
  { id: 'employees', label: 'الموظفون' },
  { id: 'engines', label: 'محركات البحث' },
  { id: 'data', label: 'جودة البيانات' },
  { id: 'methodology', label: 'المنهجية والإحصاء' },
  { id: 'evidence', label: 'سجل الأدلة' },
  { id: 'gaps', label: 'سجل الفجوات' },
  { id: 'matrix', label: 'مصفوفة الاكتمال' },
  { id: 'report', label: 'التقرير النهائي' },
];

const ALL_CLASSIFICATIONS: ResearchClassification[] = [
  'VERIFIED COMPLETE',
  'PARTIALLY COMPLETE',
  'NOT COMPLETE',
  'NOT TESTED',
  'BLOCKED',
  'INVALID EVIDENCE',
  'NOT APPLICABLE',
];

const CLASSIFICATION_AR: Record<ResearchClassification, string> = {
  'VERIFIED COMPLETE': 'مكتمل ومُتحقق منه',
  'PARTIALLY COMPLETE': 'مكتمل جزئياً',
  'NOT COMPLETE': 'غير مكتمل',
  'NOT TESTED': 'غير مُختبَر',
  BLOCKED: 'محجوب بعائق',
  'INVALID EVIDENCE': 'دليل غير صالح',
  'NOT APPLICABLE': 'غير منطبق',
};

const CLASSIFICATION_TEXT_COLOR: Record<ResearchClassification, string> = {
  'VERIFIED COMPLETE': 'text-[#20B486]',
  'PARTIALLY COMPLETE': 'text-[#F2A93B]',
  'NOT COMPLETE': 'text-[#E34D59]',
  'NOT TESTED': 'text-[#9298A5]',
  BLOCKED: 'text-[#E34D59]',
  'INVALID EVIDENCE': 'text-[#E34D59]',
  'NOT APPLICABLE': 'text-[#9298A5]',
};

const FINAL_CLASS_COLOR: Record<InstitutionalResearchAuditReport['finalClassification'], string> = {
  'RESEARCH COMPLETE': 'text-[#20B486]',
  'RESEARCH PARTIALLY COMPLETE': 'text-[#F2A93B]',
  'RESEARCH INCOMPLETE': 'text-[#E34D59]',
  'RESEARCH STATUS NOT VERIFIABLE': 'text-[#9298A5]',
};

const DIMENSION_ORDER: ResearchDimensionCode[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

function sanitizeCsvCell(val: unknown): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function CategoryBreakdownLine({ summary }: { summary: CompletenessSummary }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#9298A5] tabular-nums">
      <span className="text-[#20B486]">مكتمل: {summary.verifiedComplete}</span>
      <span>·</span>
      <span className="text-[#F2A93B]">جزئي: {summary.partiallyComplete}</span>
      <span>·</span>
      <span className="text-[#E34D59]">ناقص: {summary.notComplete}</span>
      <span>·</span>
      <span>غير مختبر: {summary.notTested}</span>
      <span>·</span>
      <span className="text-[#E34D59]">محجوب: {summary.blocked}</span>
      <span>·</span>
      <span className="text-[#E34D59]">باطل: {summary.invalidEvidence}</span>
      <span>·</span>
      <span>غير منطبق: {summary.notApplicable}</span>
    </div>
  );
}

export default function ResearchAuditCenterPage() {
  const [report, setReport] = useState<InstitutionalResearchAuditReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<SectionTabId>('overview');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [classificationFilter, setClassificationFilter] = useState<ResearchClassification | 'ALL'>('ALL');
  const [selectedMind, setSelectedMind] = useState<MindResearchAudit | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<EvidenceRecord | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<InstitutionalResearchAuditReport>('/api/research-audit-center/full', {
        method: 'GET',
      });
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات مركز تدقيق الأبحاث.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const handleExportJson = useCallback(() => {
    if (!report) return;
    triggerDownload(
      `supreme-research-audit-${report.generatedAt.slice(0, 10)}.json`,
      JSON.stringify(report, null, 2),
      'application/json;charset=utf-8'
    );
  }, [report]);

  const handleExportCsv = useCallback(() => {
    if (!report) return;
    const headers = [
      'requirementId',
      'entityId',
      'entityType',
      'dimension',
      'classification',
      'maturityStage',
      'confidenceLevel',
      'requirementTitleAr',
      'verificationResult',
      'evidenceSource',
      'implementationLocation',
      'limitations',
    ];
    const rows = [
      headers.map(sanitizeCsvCell).join(','),
      ...report.evidenceRegister.map((e) =>
        [
          e.requirementId,
          e.entityId,
          e.entityType,
          e.dimension,
          e.classification,
          e.maturityStage,
          e.confidenceLevel,
          e.requirementTitleAr,
          e.verificationResult,
          e.evidenceSource,
          e.implementationLocation,
          e.limitations,
        ]
          .map(sanitizeCsvCell)
          .join(',')
      ),
    ];
    triggerDownload(
      `supreme-research-audit-${report.generatedAt.slice(0, 10)}.csv`,
      '\uFEFF' + rows.join('\r\n'),
      'text/csv;charset=utf-8'
    );
  }, [report]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const filteredMinds = useMemo(() => {
    if (!report) return [];
    let list = report.minds;
    if (activeTab === 'managers') list = list.filter((m) => m.category === 'MANAGER');
    if (activeTab === 'employees') list = list.filter((m) => m.category === 'EMPLOYEE');
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          m.nameAr.toLowerCase().includes(q) ||
          m.nameEn.toLowerCase().includes(q) ||
          m.roleTitle.toLowerCase().includes(q)
      );
    }
    if (classificationFilter !== 'ALL') {
      list = list.filter((m) => m.evidence.some((e) => e.classification === classificationFilter));
    }
    return list;
  }, [report, activeTab, searchQuery, classificationFilter]);

  const filteredEvidence = useMemo(() => {
    if (!report) return [];
    const base = activeTab === 'gaps' ? report.gapsRegister : report.evidenceRegister;
    const q = searchQuery.trim().toLowerCase();
    return base.filter((e) => {
      if (classificationFilter !== 'ALL' && e.classification !== classificationFilter) return false;
      if (!q) return true;
      return (
        e.requirementId.toLowerCase().includes(q) ||
        e.entityId.toLowerCase().includes(q) ||
        e.requirementTitleAr.toLowerCase().includes(q) ||
        e.verificationResult.toLowerCase().includes(q) ||
        e.evidenceSource.toLowerCase().includes(q)
      );
    });
  }, [report, activeTab, searchQuery, classificationFilter]);

  return (
    <div className="space-y-6 text-[#F5F5F5]" dir="rtl">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-[#292E38] pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-[#D4AF37]">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span>SUPREME INSTITUTIONAL RESEARCH AUDIT CENTER</span>
            <span className="text-[#9298A5]">·</span>
            <span className="text-[#9298A5]">قراءة فقط بالكامل (STRICT READ-ONLY)</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F5F5F5]">
            مركز تدقيق الأبحاث والتحقق العلمي المؤسسي
          </h1>
          <p className="text-sm text-[#9298A5] max-w-3xl">
            تقييم مستقل وموثّق بالأدلة لاكتمال الأبحاث والمنهجيات والتجارب والإثبات الإحصائي لجميع العقول العشرين والمحركات البحثية دون أي تعديل تشغيلي.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={() => void loadAudit()}
            disabled={loading}
            className="inline-flex items-center gap-2 border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-medium text-[#F5F5F5] hover:border-[#D4AF37]/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            تحديث القراءة
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={!report}
            className="inline-flex items-center gap-2 border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-medium text-[#F5F5F5] hover:border-[#D4AF37]/60 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[#D4AF37]" />
            JSON
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!report}
            className="inline-flex items-center gap-2 border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-medium text-[#F5F5F5] hover:border-[#D4AF37]/60 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[#D4AF37]" />
            CSV
          </button>
          <button
            type="button"
            onClick={handlePrint}
            disabled={!report}
            className="inline-flex items-center gap-2 border border-[#D4AF37]/50 bg-[#D4AF37]/10 px-3.5 py-2 text-xs font-medium text-[#F4D675] hover:bg-[#D4AF37]/20 disabled:opacity-50"
          >
            <Printer className="h-3.5 w-3.5" />
            طباعة التقرير
          </button>
        </div>
      </div>

      {/* Single-line navigation tabs */}
      <div className="overflow-x-auto border-b border-[#292E38] print:hidden">
        <div className="flex min-w-max items-center gap-1 pb-2">
          {SECTION_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`whitespace-nowrap px-3.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-b-2 border-[#D4AF37] text-[#F4D675]'
                    : 'text-[#9298A5] hover:text-[#F5F5F5]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Loading / Error states */}
      {loading && !report && (
        <div className="border border-[#292E38] bg-[#11141B] p-10 text-center text-sm text-[#9298A5]">
          جارٍ قراءة قاعدة البيانات وفحص ملفات الأبحاث بوضع القراءة فقط…
        </div>
      )}

      {error && (
        <div className="border border-[#E34D59]/40 bg-[#151922] p-5 text-sm text-[#E34D59]">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            تعذّر إتمام القراءة البحثية
          </div>
          <p className="mt-1 text-xs text-[#9298A5]">{error}</p>
        </div>
      )}

      {report && (
        <>
          {/* Shared Search & Classification Filter for list views */}
          {(activeTab === 'minds' ||
            activeTab === 'managers' ||
            activeTab === 'employees' ||
            activeTab === 'evidence' ||
            activeTab === 'gaps') && (
            <div className="flex flex-col gap-3 border border-[#292E38] bg-[#11141B] p-4 sm:flex-row sm:items-center sm:justify-between print:hidden">
              <div className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9298A5]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="بحث بالرمز أو الاسم أو المصدر أو وصف المتطلب…"
                  className="w-full border border-[#292E38] bg-[#08090D] py-2 pr-9 pl-3 text-xs text-[#F5F5F5] placeholder:text-[#9298A5]/70 focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-[#9298A5]">التصنيف:</label>
                <select
                  value={classificationFilter}
                  onChange={(e) => setClassificationFilter(e.target.value as ResearchClassification | 'ALL')}
                  className="border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                >
                  <option value="ALL">الكل (جميع التصنيفات)</option>
                  {ALL_CLASSIFICATIONS.map((c) => (
                    <option key={c} value={c}>
                      {CLASSIFICATION_AR[c]} ({c})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* 1. OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* Executive Verdict */}
              <div className="border border-[#292E38] bg-[#11141B] p-6">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="space-y-2 max-w-3xl">
                    <div className="text-xs text-[#9298A5]">التصنيف المؤسسي النهائي للأبحاث</div>
                    <div className={`text-2xl font-bold tracking-tight ${FINAL_CLASS_COLOR[report.finalClassification]}`}>
                      {report.finalClassification}
                    </div>
                    <p className="text-sm leading-relaxed text-[#F5F5F5]/90">{report.executiveAssessmentAr}</p>
                    <p className="text-xs text-[#9298A5]">{report.finalClassificationReasonAr}</p>
                  </div>
                  <div className="shrink-0 space-y-2 text-left tabular-nums">
                    <div className="text-xs text-[#9298A5]">الاكتمال البحثي المتحقق منه</div>
                    <div className="font-mono-num text-4xl font-bold text-[#F4D675]">
                      {report.overallCompleteness.displayValue}
                    </div>
                    <div className="text-xs text-[#9298A5]">
                      {report.overallCompleteness.verifiedComplete} / {report.overallCompleteness.applicableTotal} متطلب منطبق
                    </div>
                    <div className="text-[11px] text-[#9298A5]">
                      آخر قراءة: {new Date(report.generatedAt).toLocaleString('ar-EG')}
                    </div>
                  </div>
                </div>
                <div className="mt-5 border-t border-[#292E38] pt-4">
                  <CategoryBreakdownLine summary={report.overallCompleteness} />
                </div>
              </div>

              {/* KPI Strip (max 4 metrics per row) */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  {
                    label: 'العقول المكتشفة فعلياً',
                    value: `${report.coverage.totalMindsDiscovered}`,
                    sub: `تنفيذي: ${report.coverage.executiveCount} · مدراء: ${report.coverage.totalManagersDiscovered} · موظفون: ${report.coverage.totalEmployeesDiscovered}`,
                  },
                  {
                    label: 'اكتمال أبحاث المدراء',
                    value: report.managersCompleteness.displayValue,
                    sub: `${report.managersCompleteness.verifiedComplete} / ${report.managersCompleteness.applicableTotal} متطلب منطبق`,
                  },
                  {
                    label: 'اكتمال أبحاث الموظفين',
                    value: report.employeesCompleteness.displayValue,
                    sub: `${report.employeesCompleteness.verifiedComplete} / ${report.employeesCompleteness.applicableTotal} متطلب منطبق`,
                  },
                  {
                    label: 'اكتمال المحركات البحثية',
                    value: report.enginesCompleteness.displayValue,
                    sub: `${report.coverage.totalResearchEnginesDiscovered} محركاً مفحوصاً`,
                  },
                ].map((kpi) => (
                  <div key={kpi.label} className="border border-[#292E38] bg-[#151922] p-5">
                    <div className="text-xs text-[#9298A5]">{kpi.label}</div>
                    <div className="mt-2 font-mono-num text-2xl font-bold text-[#F5F5F5] tabular-nums">{kpi.value}</div>
                    <div className="mt-1 text-[11px] text-[#9298A5]">{kpi.sub}</div>
                  </div>
                ))}
              </div>

              {/* Evidence Buckets + Read-Only Metadata */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="border border-[#292E38] bg-[#11141B] p-5 space-y-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#F4D675]">
                    <FlaskConical className="h-4 w-4" />
                    توزيع الأدلة البحثية (منفصل تماماً عن التنفيذ البرمجي)
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs tabular-nums sm:grid-cols-3">
                    <div className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="text-[#9298A5]">متحقق منها</div>
                      <div className="mt-1 text-lg font-bold text-[#20B486]">{report.evidenceStatusBuckets.verified}</div>
                    </div>
                    <div className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="text-[#9298A5]">ناقصة أو جزئية</div>
                      <div className="mt-1 text-lg font-bold text-[#F2A93B]">{report.evidenceStatusBuckets.missingOrIncomplete}</div>
                    </div>
                    <div className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="text-[#9298A5]">غير مختبرة</div>
                      <div className="mt-1 text-lg font-bold text-[#9298A5]">{report.evidenceStatusBuckets.untested}</div>
                    </div>
                    <div className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="text-[#9298A5]">محجوبة بعائق</div>
                      <div className="mt-1 text-lg font-bold text-[#E34D59]">{report.evidenceStatusBuckets.blocked}</div>
                    </div>
                    <div className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="text-[#9298A5]">أدلة باطلة/عرض</div>
                      <div className="mt-1 text-lg font-bold text-[#E34D59]">{report.evidenceStatusBuckets.failedOrInvalid}</div>
                    </div>
                    <div className="border border-[#292E38] bg-[#151922] p-3">
                      <div className="text-[#9298A5]">غير منطبقة</div>
                      <div className="mt-1 text-lg font-bold text-[#9298A5]">{report.evidenceStatusBuckets.notApplicable}</div>
                    </div>
                  </div>
                  <p className="text-[11px] text-[#9298A5]">
                    المعادلة المعتمدة: {report.overallCompleteness.formulaNote}
                  </p>
                </div>

                <div className="border border-[#292E38] bg-[#11141B] p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#F4D675]">
                    <ShieldCheck className="h-4 w-4" />
                    ضمانات القراءة فقط ونطاق البيئة المفحوصة
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs border-b border-[#292E38] pb-3">
                    <div>
                      <span className="text-[#9298A5]">قاعدة البيانات: </span>
                      <span className="font-mono text-[#F5F5F5]">{report.databasePathLabel}</span>
                    </div>
                    <div>
                      <span className="text-[#9298A5]">عدد الجداول: </span>
                      <span className="font-mono-num text-[#F5F5F5]">{report.totalTablesDiscovered}</span>
                    </div>
                    <div>
                      <span className="text-[#9298A5]">PostgreSQL الخارجية: </span>
                      <span className={report.externalDatabaseStatus === 'CONNECTED' ? 'text-[#20B486]' : 'text-[#F2A93B]'}>
                        {report.externalDatabaseStatus}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#9298A5]">وضع الوصول: </span>
                      <span className="text-[#20B486]">STRICT READ-ONLY</span>
                    </div>
                  </div>
                  <ul className="space-y-1.5 text-xs text-[#9298A5]">
                    {report.readOnlyGuarantees.map((g, idx) => (
                      <li key={idx}>· {g}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* 2, 3, 4. MINDS / MANAGERS / EMPLOYEES */}
          {(activeTab === 'minds' || activeTab === 'managers' || activeTab === 'employees') && (
            <div className="overflow-x-auto border border-[#292E38] bg-[#11141B]">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] bg-[#151922] text-[#9298A5]">
                  <tr>
                    <th className="px-4 py-3 font-medium">الرمز</th>
                    <th className="px-4 py-3 font-medium">العقل</th>
                    <th className="px-4 py-3 font-medium">الفئة</th>
                    <th className="px-4 py-3 font-medium">التنفيذ</th>
                    <th className="px-4 py-3 font-medium">الاختبار</th>
                    <th className="px-4 py-3 font-medium">التحقق المستقل</th>
                    <th className="px-4 py-3 font-medium">البرهان العلمي</th>
                    <th className="px-4 py-3 font-medium">الاكتمال</th>
                    <th className="px-4 py-3 font-medium">الفجوات</th>
                    <th className="px-4 py-3 font-medium">فحص</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {filteredMinds.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-8 text-center text-[#9298A5]">
                        لا توجد عقول مطابقة لمرشح البحث أو التصنيف الحالي.
                      </td>
                    </tr>
                  ) : (
                    filteredMinds.map((mind) => (
                      <tr key={mind.id} className="hover:bg-[#151922]">
                        <td className="px-4 py-3 font-mono font-semibold text-[#F4D675]">{mind.id}</td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#F5F5F5]">{mind.nameAr}</div>
                          <div className="text-[11px] text-[#9298A5]">{mind.researchRoleSummaryAr}</div>
                        </td>
                        <td className="px-4 py-3 text-[#9298A5]">
                          {mind.category === 'EXECUTIVE' ? 'تنفيذي' : mind.category === 'MANAGER' ? 'مدير' : 'موظف'}
                        </td>
                        <td className={`px-4 py-3 ${mind.maturityBreakdown.implemented ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                          {mind.maturityBreakdown.implemented ? 'نعم' : 'لا'}
                        </td>
                        <td className={`px-4 py-3 ${mind.maturityBreakdown.tested ? 'text-[#20B486]' : 'text-[#9298A5]'}`}>
                          {mind.maturityBreakdown.tested ? 'نعم' : 'لا'}
                        </td>
                        <td className="px-4 py-3 text-[#9298A5]">
                          {mind.maturityBreakdown.independentlyValidated ? 'نعم' : 'لا'}
                        </td>
                        <td className="px-4 py-3 text-[#9298A5]">
                          {mind.maturityBreakdown.scientificallyDemonstrated ? 'نعم' : 'لا'}
                        </td>
                        <td className="px-4 py-3 font-mono-num tabular-nums text-[#F4D675]">
                          {mind.completeness.displayValue}
                        </td>
                        <td className="px-4 py-3 font-mono-num tabular-nums text-[#E34D59]">
                          {mind.gaps.length}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setSelectedMind(mind)}
                            className="text-[#D4AF37] hover:text-[#F4D675] underline-offset-4 hover:underline"
                          >
                            التفاصيل
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* 5. RESEARCH ENGINES */}
          {activeTab === 'engines' && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {report.engines.map((eng) => (
                <div key={eng.id} className="border border-[#292E38] bg-[#11141B] p-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-sm font-semibold text-[#F4D675]">{eng.name}</div>
                      <div className="text-xs text-[#9298A5]">{eng.categoryAr}</div>
                    </div>
                    <div className="text-left font-mono-num tabular-nums">
                      <div className="text-base font-bold text-[#F5F5F5]">{eng.completeness.displayValue}</div>
                      <div className={`text-[11px] ${eng.exists ? 'text-[#20B486]' : 'text-[#E34D59]'}`}>
                        {eng.exists ? `${eng.fileCount} ملف على القرص` : 'غير موجود'}
                      </div>
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-[#9298A5]">{eng.path}</div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#9298A5] tabular-nums">
                    {eng.associatedTables.map((t) => (
                      <span key={t.table}>
                        {t.table}:{' '}
                        <span className={t.rowCount && t.rowCount > 0 ? 'text-[#F5F5F5]' : 'text-[#E34D59]'}>
                          {t.exists ? t.rowCount : 'مفقود'}
                        </span>
                      </span>
                    ))}
                  </div>
                  <p className="text-xs text-[#9298A5] border-t border-[#292E38] pt-2">{eng.limitations}</p>
                  <CategoryBreakdownLine summary={eng.completeness} />
                </div>
              ))}
            </div>
          )}

          {/* 6. DATA & SOURCE VALIDATION */}
          {activeTab === 'data' && (
            <div className="space-y-4">
              <div className="border border-[#292E38] bg-[#11141B] p-5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#F4D675]">
                    <Database className="h-4 w-4" />
                    تقييم جودة ومصداقية مصادر البيانات البحثية
                  </div>
                  <span className={`text-xs font-semibold ${CLASSIFICATION_TEXT_COLOR[report.dataValidation.overallClassification]}`}>
                    {CLASSIFICATION_AR[report.dataValidation.overallClassification]}
                  </span>
                </div>
                <ul className="space-y-1 text-xs text-[#9298A5]">
                  {report.dataValidation.limitationsAr.map((l, i) => (
                    <li key={i}>· {l}</li>
                  ))}
                </ul>
              </div>

              <div className="overflow-x-auto border border-[#292E38] bg-[#11141B]">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[#292E38] bg-[#151922] text-[#9298A5]">
                    <tr>
                      <th className="px-4 py-3 font-medium">المصدر</th>
                      <th className="px-4 py-3 font-medium">الصفوف</th>
                      <th className="px-4 py-3 font-medium">حقيقي / عرض</th>
                      <th className="px-4 py-3 font-medium">تكرار / ناقص / ترتيب</th>
                      <th className="px-4 py-3 font-medium">التصنيف</th>
                      <th className="px-4 py-3 font-medium">ملاحظات التدقيق</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]">
                    {report.dataValidation.summary.map((item) => (
                      <tr key={item.sourceId} className="hover:bg-[#151922]">
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#F5F5F5]">{item.sourceName}</div>
                          <div className="font-mono text-[11px] text-[#9298A5]">{item.tableName}</div>
                        </td>
                        <td className="px-4 py-3 font-mono-num tabular-nums">{item.rowCount}</td>
                        <td className="px-4 py-3 font-mono-num tabular-nums">
                          {item.realRowCount ?? '—'} / {item.demoRowCount ?? '—'}
                        </td>
                        <td className="px-4 py-3 font-mono-num tabular-nums text-[#9298A5]">
                          {item.duplicateCount ?? '—'} · {item.missingFieldCount ?? '—'} · {item.outOfOrderCount ?? '—'}
                        </td>
                        <td className={`px-4 py-3 font-medium ${CLASSIFICATION_TEXT_COLOR[item.provenanceClassification]}`}>
                          {CLASSIFICATION_AR[item.provenanceClassification]}
                        </td>
                        <td className="px-4 py-3 max-w-md text-[#9298A5]">
                          <div>{item.notesAr}</div>
                          <div className="mt-1 text-[11px] text-[#9298A5]/80">{item.limitations}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 7. METHODOLOGY & SPECIALIZED AUDITS */}
          {activeTab === 'methodology' && (
            <div className="space-y-4">
              {report.specializedAudits.map((spec) => (
                <div key={spec.domain} className="border border-[#292E38] bg-[#11141B] p-5 space-y-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="text-base font-semibold text-[#F4D675]">{spec.titleAr}</div>
                      <p className="mt-1 text-xs text-[#9298A5]">{spec.descriptionAr}</p>
                      <div className="mt-1 text-[11px] text-[#9298A5]">
                        الوحدات الخاضعة: {spec.applicableEntities.join(' · ')}
                      </div>
                    </div>
                    <div className="font-mono-num text-xl font-bold text-[#F5F5F5] tabular-nums">
                      {spec.completeness.displayValue}
                    </div>
                  </div>
                  <CategoryBreakdownLine summary={spec.completeness} />
                  <div className="space-y-2 border-t border-[#292E38] pt-3">
                    {spec.criteria.map((c) => (
                      <div key={c.requirementId} className="flex flex-col gap-1 border border-[#292E38] bg-[#151922] p-3 text-xs sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <div className="font-medium text-[#F5F5F5]">{c.requirementTitleAr}</div>
                          <div className="text-[11px] text-[#9298A5]">{c.verificationResult}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedEvidence(c)}
                          className={`shrink-0 text-right font-medium ${CLASSIFICATION_TEXT_COLOR[c.classification]} hover:underline`}
                        >
                          {CLASSIFICATION_AR[c.classification]}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 8 & 9. EVIDENCE REGISTER / GAPS REGISTER */}
          {(activeTab === 'evidence' || activeTab === 'gaps') && (
            <div className="overflow-x-auto border border-[#292E38] bg-[#11141B]">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-[#292E38] bg-[#151922] text-[#9298A5]">
                  <tr>
                    <th className="px-4 py-3 font-medium">المعرّف</th>
                    <th className="px-4 py-3 font-medium">الجهة</th>
                    <th className="px-4 py-3 font-medium">البُعد</th>
                    <th className="px-4 py-3 font-medium">المتطلب</th>
                    <th className="px-4 py-3 font-medium">النتيجة الفعلية</th>
                    <th className="px-4 py-3 font-medium">التصنيف</th>
                    <th className="px-4 py-3 font-medium">الثقة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {filteredEvidence.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-[#9298A5]">
                        لا توجد سجلات مطابقة.
                      </td>
                    </tr>
                  ) : (
                    filteredEvidence.map((ev) => (
                      <tr
                        key={ev.requirementId}
                        onClick={() => setSelectedEvidence(ev)}
                        className="cursor-pointer hover:bg-[#151922]"
                      >
                        <td className="px-4 py-3 font-mono text-[#F4D675]">{ev.requirementId}</td>
                        <td className="px-4 py-3 font-mono text-[#F5F5F5]">{ev.entityId}</td>
                        <td className="px-4 py-3 text-[#9298A5]">{ev.dimension} · {ev.dimensionLabelAr}</td>
                        <td className="px-4 py-3 font-medium text-[#F5F5F5]">{ev.requirementTitleAr}</td>
                        <td className="px-4 py-3 max-w-sm text-[#9298A5]">{ev.verificationResult}</td>
                        <td className={`px-4 py-3 font-medium ${CLASSIFICATION_TEXT_COLOR[ev.classification]}`}>
                          {CLASSIFICATION_AR[ev.classification]}
                        </td>
                        <td className="px-4 py-3 text-[#9298A5]">{ev.confidenceLevel}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* 10. COMPLETENESS MATRIX */}
          {activeTab === 'matrix' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {report.dimensionMatrix.map((d) => (
                  <div key={d.code} className="border border-[#292E38] bg-[#151922] p-4">
                    <div className="text-xs text-[#9298A5]">البُعد {d.code} · {d.labelAr}</div>
                    <div className="mt-2 font-mono-num text-2xl font-bold text-[#F4D675] tabular-nums">
                      {d.completeness.displayValue}
                    </div>
                    <div className="mt-1 text-[11px] text-[#9298A5] tabular-nums">
                      {d.completeness.verifiedComplete} / {d.completeness.applicableTotal} منطبق
                    </div>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto border border-[#292E38] bg-[#11141B]">
                <table className="w-full text-right text-xs tabular-nums">
                  <thead className="border-b border-[#292E38] bg-[#151922] text-[#9298A5]">
                    <tr>
                      <th className="px-3 py-3 font-medium">العقل</th>
                      {DIMENSION_ORDER.map((d) => (
                        <th key={d} className="px-3 py-3 text-center font-medium">{d}</th>
                      ))}
                      <th className="px-3 py-3 text-center font-medium">الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]">
                    {report.minds.map((m) => (
                      <tr key={m.id} className="hover:bg-[#151922]">
                        <td className="px-3 py-2.5 font-mono text-[#F4D675]">{m.id}</td>
                        {DIMENSION_ORDER.map((d) => {
                          const cell = m.dimensionCompleteness[d];
                          const isNa = cell.applicableTotal === 0;
                          return (
                            <td
                              key={d}
                              className={`px-3 py-2.5 text-center font-mono-num ${
                                isNa
                                  ? 'text-[#9298A5]/60'
                                  : cell.percentage === 100
                                  ? 'text-[#20B486]'
                                  : (cell.percentage ?? 0) > 0
                                  ? 'text-[#F2A93B]'
                                  : 'text-[#E34D59]'
                              }`}
                            >
                              {isNa ? 'N/A' : cell.displayValue}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2.5 text-center font-mono-num font-bold text-[#F5F5F5]">
                          {m.completeness.displayValue}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 11. FINAL INSTITUTIONAL RESEARCH REPORT */}
          {activeTab === 'report' && (
            <div className="space-y-6 border border-[#292E38] bg-[#11141B] p-6">
              <div className="flex items-start justify-between gap-4 border-b border-[#292E38] pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-[#D4AF37]">
                    <FileText className="h-4 w-4" />
                    <span>التقرير البحثي المؤسسي النهائي</span>
                  </div>
                  <h2 className="mt-1 text-xl font-bold text-[#F5F5F5]">{report.auditCenterName}</h2>
                  <p className="mt-1 text-xs text-[#9298A5]">
                    لا ادّعاء بدون دليل · لا اكتمال بدون تحقق · لا شهادة بحثية بدون برهان قابل لإعادة الإنتاج
                  </p>
                </div>
                <div className={`text-sm font-bold ${FINAL_CLASS_COLOR[report.finalClassification]}`}>
                  {report.finalClassification}
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-[#F4D675]">الخلاصة التنفيذية</h3>
                <p className="text-sm leading-relaxed text-[#F5F5F5]/90">{report.executiveAssessmentAr}</p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="border border-[#292E38] bg-[#151922] p-4 space-y-2">
                  <h4 className="text-xs font-semibold text-[#F4D675]">قيود وحدود هذا التدقيق</h4>
                  <ul className="space-y-1.5 text-xs text-[#9298A5]">
                    {report.knownLimitationsAr.map((item, i) => (
                      <li key={i}>· {item}</li>
                    ))}
                  </ul>
                </div>
                <div className="border border-[#292E38] bg-[#151922] p-4 space-y-2">
                  <h4 className="text-xs font-semibold text-[#F4D675]">ضمانات السلامة والقراءة فقط</h4>
                  <ul className="space-y-1.5 text-xs text-[#9298A5]">
                    {report.readOnlyGuarantees.map((item, i) => (
                      <li key={i}>· {item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Mind Details Modal/Drawer */}
      {selectedMind && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 print:hidden">
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto border border-[#292E38] bg-[#11141B] p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 border-b border-[#292E38] pb-4">
              <div>
                <div className="font-mono text-xs text-[#D4AF37]">{selectedMind.id} · {selectedMind.tier}</div>
                <h3 className="mt-1 text-lg font-bold text-[#F5F5F5]">{selectedMind.nameAr}</h3>
                <p className="text-xs text-[#9298A5]">{selectedMind.roleTitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedMind(null)}
                className="p-1 text-[#9298A5] hover:text-[#F5F5F5]"
                aria-label="إغلاق"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              <div className="border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">الاكتمال</div>
                <div className="mt-1 font-mono-num text-lg font-bold text-[#F4D675]">{selectedMind.completeness.displayValue}</div>
              </div>
              <div className="border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">حالة التشغيل</div>
                <div className="mt-1 font-mono text-[#F5F5F5]">{selectedMind.operationalStatus}</div>
              </div>
              <div className="border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">عدد الملفات</div>
                <div className="mt-1 font-mono-num text-[#F5F5F5]">{selectedMind.codeFileCount}</div>
              </div>
              <div className="border border-[#292E38] bg-[#151922] p-3">
                <div className="text-[#9298A5]">الفجوات المفتوحة</div>
                <div className="mt-1 font-mono-num text-[#E34D59]">{selectedMind.gaps.length}</div>
              </div>
            </div>

            <CategoryBreakdownLine summary={selectedMind.completeness} />

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-[#F4D675]">الأدلة والمتطلبات ({selectedMind.evidence.length})</h4>
              {selectedMind.evidence.map((ev) => (
                <div key={ev.requirementId} className="border border-[#292E38] bg-[#151922] p-4 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#F5F5F5]">
                      {ev.dimension} · {ev.requirementTitleAr}
                    </span>
                    <span className={`font-medium ${CLASSIFICATION_TEXT_COLOR[ev.classification]}`}>
                      {CLASSIFICATION_AR[ev.classification]}
                    </span>
                  </div>
                  <div className="text-[#F5F5F5]/85">{ev.verificationResult}</div>
                  <div className="text-[11px] text-[#9298A5]">
                    المصدر: {ev.evidenceSource} · الموقع: {ev.implementationLocation} · الثقة: {ev.confidenceLevel}
                  </div>
                  <div className="text-[11px] text-[#9298A5]">الحدود: {ev.limitations}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Single Evidence Modal */}
      {selectedEvidence && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 print:hidden">
          <div className="w-full max-w-2xl border border-[#292E38] bg-[#11141B] p-6 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-4 border-b border-[#292E38] pb-3">
              <div>
                <div className="font-mono text-[#D4AF37]">{selectedEvidence.requirementId} · {selectedEvidence.entityId}</div>
                <h3 className="mt-1 text-base font-bold text-[#F5F5F5]">{selectedEvidence.requirementTitleAr}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEvidence(null)}
                className="p-1 text-[#9298A5] hover:text-[#F5F5F5]"
                aria-label="إغلاق"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-2 leading-relaxed">
              <div><span className="text-[#9298A5]">التصنيف: </span><span className={CLASSIFICATION_TEXT_COLOR[selectedEvidence.classification]}>{CLASSIFICATION_AR[selectedEvidence.classification]} ({selectedEvidence.classification})</span></div>
              <div><span className="text-[#9298A5]">مرحلة النضج: </span><span className="font-mono">{selectedEvidence.maturityStage}</span></div>
              <div><span className="text-[#9298A5]">المتطلب: </span>{selectedEvidence.requirementDetail}</div>
              <div><span className="text-[#9298A5]">إجراء التحقق: </span>{selectedEvidence.verificationProcedure}</div>
              <div><span className="text-[#9298A5]">النتيجة الفعلية: </span>{selectedEvidence.verificationResult}</div>
              <div><span className="text-[#9298A5]">مصدر الدليل: </span><span className="font-mono">{selectedEvidence.evidenceSource}</span></div>
              <div><span className="text-[#9298A5]">الموقع: </span><span className="font-mono">{selectedEvidence.implementationLocation}</span></div>
              <div><span className="text-[#9298A5]">الحدود والقيود: </span>{selectedEvidence.limitations}</div>
              <div><span className="text-[#9298A5]">مستوى الثقة: </span>{selectedEvidence.confidenceLevel}</div>
              <div><span className="text-[#9298A5]">طابع الزمن: </span><span className="font-mono">{selectedEvidence.evidenceTimestamp}</span></div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
