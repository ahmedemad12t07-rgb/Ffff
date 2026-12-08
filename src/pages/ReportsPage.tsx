import React, { useState } from 'react';
import { Download, FileText, Printer } from 'lucide-react';
import { apiRequest } from '../lib/api';

const REPORT_TEMPLATES = [
  'Executive Daily Report',
  'Market Intelligence Report',
  'Strategy Performance Report',
  'Risk Management Report',
  'Agent Performance Report',
  'Independent Audit Report',
  'Historical Backtest Report',
  'Demo Trading Report',
  'System Health Report',
  'Incident Report',
] as const;

interface GeneratedReport {
  reportId: string;
  template: string;
  generatedAt: string;
  generatedBy: string;
  systemVersion: string;
  dataSource: string;
  verificationStatus: string;
  executive17Sections?: Array<{ section: string; content: string }>;
  sections: {
    riskProfile: Record<string, unknown>;
    account: Record<string, unknown> | null;
    strategies: Array<Record<string, unknown>>;
    backtests: Array<Record<string, unknown>>;
    findings: Array<Record<string, unknown>>;
    agents: Array<Record<string, unknown>>;
    connectivity: Array<Record<string, unknown>>;
    decisions: Array<Record<string, unknown>>;
    analyses: Array<Record<string, unknown>>;
    riskEvents: Array<Record<string, unknown>>;
  };
}

export const ReportsPage: React.FC = () => {
  const [selectedTemplate, setSelectedTemplate] = useState<(typeof REPORT_TEMPLATES)[number]>('Executive Daily Report');
  const [report, setReport] = useState<GeneratedReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async (template = selectedTemplate) => {
    setSelectedTemplate(template);
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<GeneratedReport>('/api/reports/generate', {
        method: 'POST',
        body: JSON.stringify({ template }),
      });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء التقرير');
    } finally {
      setLoading(false);
    }
  };

  const handleExportCsv = () => {
    if (!report) return;
    const rows = [
      ['Report ID', report.reportId],
      ['Template', report.template],
      ['Generated At', report.generatedAt],
      ['Data Source', report.dataSource],
      ['System Version', report.systemVersion],
      ['Verification Status', report.verificationStatus],
      ['Agents Count', String(report.sections.agents.length)],
      ['Strategies Count', String(report.sections.strategies.length)],
      ['Backtests Count', String(report.sections.backtests.length)],
      ['Audit Findings', String(report.sections.findings.length)],
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${report.reportId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">مركز التقارير المؤسسية</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            10 قوالب تقارير مؤسسية معتمدة من بيانات النظام الفعلية مع الطباعة والتصدير CSV/PDF.
          </p>
        </div>
        {report && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-semibold text-[#F5F5F5]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>تصدير CSV</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D]"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>طباعة / تصدير PDF</span>
            </button>
          </div>
        )}
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}

      <div className="no-print grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        {REPORT_TEMPLATES.map((tpl) => (
          <button
            key={tpl}
            type="button"
            onClick={() => handleGenerate(tpl)}
            disabled={loading}
            className={`font-en rounded-xl border p-3 text-left text-xs font-semibold transition-colors ${
              selectedTemplate === tpl
                ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F4D675]'
                : 'border-[#292E38] bg-[#11141B] text-[#9298A5] hover:text-[#F5F5F5]'
            }`}
          >
            <FileText className="mb-1.5 h-4 w-4 text-[#D4AF37]" />
            <div>{tpl}</div>
          </button>
        ))}
      </div>

      {report ? (
        <article className="luxury-surface print-only-light space-y-5 rounded-2xl p-6">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#292E38] pb-4">
            <div>
              <div className="font-en text-xs font-bold text-[#D4AF37]">SUPREME GOLD AI INSTITUTION</div>
              <h2 className="font-en mt-1 text-xl font-bold">{report.template}</h2>
            </div>
            <div className="font-mono-num text-left text-xs text-[#9298A5]" dir="ltr">
              <div>Report ID: {report.reportId}</div>
              <div>Date: {new Date(report.generatedAt).toLocaleString('en-GB')}</div>
              <div>Version: {report.systemVersion}</div>
              <div>Source: {report.dataSource}</div>
              <div>Status: {report.verificationStatus}</div>
            </div>
          </header>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
            <div className="rounded-lg border border-[#292E38] p-3">
              <div>الوحدات المسجلة</div>
              <div className="font-mono-num mt-1 text-lg font-bold text-[#F4D675]">{report.sections.agents.length}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] p-3">
              <div>الاستراتيجيات</div>
              <div className="font-mono-num mt-1 text-lg font-bold">{report.sections.strategies.length}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] p-3">
              <div>الاختبارات الكمية</div>
              <div className="font-mono-num mt-1 text-lg font-bold">{report.sections.backtests.length}</div>
            </div>
            <div className="rounded-lg border border-[#292E38] p-3">
              <div>ملاحظات التدقيق</div>
              <div className="font-mono-num mt-1 text-lg font-bold">{report.sections.findings.length}</div>
            </div>
          </div>

          <div className="space-y-4 text-xs">
            <div>
              <h3 className="mb-2 font-bold text-[#D4AF37]">حالة الخدمات والاتصالات</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {report.sections.connectivity.map((c) => (
                  <div key={String(c.service_key)} className="rounded border border-[#292E38] p-2.5 font-en">
                    {String(c.service_name)}: <strong>{String(c.connection_status)}</strong>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="mb-2 font-bold text-[#D4AF37]">آخر القرارات التنفيذية</h3>
              {report.sections.decisions.length === 0 ? (
                <p className="text-[#9298A5]">لا توجد قرارات مسجلة في الفترة الحالية.</p>
              ) : (
                <ul className="space-y-1">
                  {report.sections.decisions.map((d) => (
                    <li key={String(d.id)}>
                      <span className="font-en font-bold">{String(d.decision_type)}</span> — {String(d.title)}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {report.executive17Sections && (
              <div>
                <h3 className="mb-2 font-bold text-[#D4AF37]">التقرير التنفيذي الموحد (17 قسماً مؤسسياً V3.0)</h3>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {report.executive17Sections.map((sec) => (
                    <div key={sec.section} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                      <div className="font-en text-[11px] font-bold text-[#F4D675]">{sec.section}</div>
                      <div className="mt-1 text-xs text-[#F5F5F5]">{sec.content}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </article>
      ) : (
        <div className="luxury-surface rounded-2xl p-10 text-center text-xs text-[#9298A5]">
          اختر أحد القوالب العشرة أعلاه لتوليد التقرير الرسمي مباشرة من قاعدة البيانات.
        </div>
      )}
    </div>
  );
};
