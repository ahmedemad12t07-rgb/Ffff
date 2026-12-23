import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FileCode2,
  GitBranch,
  Lock,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../../src/lib/api';
import type {
  AuditEntityReport,
  AuditEvidenceStatus,
  InstitutionalAuditSnapshot,
  RequirementCategory,
  RequirementItem,
} from '../types';

type TabId =
  | 'overview'
  | 'my-actions'
  | 'employees'
  | 'directors'
  | 'ceo'
  | 'protected'
  | 'infrastructure'
  | 'engineering'
  | 'root-causes'
  | 'tasks'
  | 'self-audit';

const STATUS_LABEL_AR: Record<AuditEvidenceStatus, string> = {
  PRESENT: 'موجود',
  CONNECTED: 'متصل',
  FUNCTIONAL: 'يعمل',
  VERIFIED: 'تم التحقق',
  PARTIAL: 'جزئي',
  DEGRADED: 'جودة منخفضة',
  FAILED: 'فشل',
  MISSING: 'غير موجود',
  BLOCKED: 'متوقف بعائق',
  UNKNOWN: 'غير مؤكد',
};

const STATUS_TEXT_CLASS: Record<AuditEvidenceStatus, string> = {
  VERIFIED: 'text-emerald-400',
  FUNCTIONAL: 'text-emerald-400',
  CONNECTED: 'text-emerald-400',
  PRESENT: 'text-[#F4D675]',
  PARTIAL: 'text-amber-400',
  DEGRADED: 'text-amber-400',
  FAILED: 'text-rose-400',
  MISSING: 'text-rose-400',
  BLOCKED: 'text-rose-400',
  UNKNOWN: 'text-[#9298A5]',
};

const CATEGORY_LABEL_AR: Record<RequirementCategory, string> = {
  A_USER_ACTION_REQUIRED: 'A · يتطلب تدخلك الشخصي',
  B_PROGRAMMING_REQUIRED: 'B · يتطلب برمجة / تعديل كود',
  C_EXTERNAL_SERVICE_REQUIRED: 'C · يتطلب خدمة خارجية',
  D_CONFIGURATION_REQUIRED: 'D · إعداد / تحقق صلاحية',
  E_COMPLETED_VERIFIED: 'E · مكتمل وتم التحقق منه',
  F_BLOCKED_UNKNOWN: 'F · معاق / غير مؤكد',
};

const PRIORITY_LABEL_AR: Record<string, string> = {
  CRITICAL: 'حرجة',
  HIGH: 'عالية',
  MEDIUM: 'متوسطة',
  LOW: 'منخفضة',
};

const REGISTRY_STATE_LABEL_AR: Record<RequirementItem['registryState'], string> = {
  OPEN: 'مفتوح',
  STILL_OPEN: 'لا يزال مفتوحاً',
  RESOLVED_VERIFIED: 'محلول وموثق',
  BLOCKED: 'معاق',
  NOT_REQUIRED: 'غير مطلوب / مستبعد',
};

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'overview', label: 'نظرة عامة' },
  { id: 'my-actions', label: 'المطلوب مني فقط' },
  { id: 'employees', label: 'الموظفون (15)' },
  { id: 'directors', label: 'المديرون (4)' },
  { id: 'ceo', label: 'الرئيس CEO' },
  { id: 'protected', label: 'الأنظمة المحمية' },
  { id: 'infrastructure', label: 'البنية التحتية' },
  { id: 'engineering', label: 'التقارير الهندسية' },
  { id: 'root-causes', label: 'الأسباب والخريطة' },
  { id: 'tasks', label: 'سجل المهام' },
  { id: 'self-audit', label: 'فحص المركز نفسه' },
];

export function InstitutionalAuditIntelligencePage({ userRole }: { userRole?: string }) {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [snapshot, setSnapshot] = useState<InstitutionalAuditSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [taskCategoryFilter, setTaskCategoryFilter] = useState<string>('ALL');
  const [includeExternalInActions, setIncludeExternalInActions] = useState(true);
  const [selectedEntity, setSelectedEntity] = useState<AuditEntityReport | null>(null);

  const canScan = ['SUPER ADMIN', 'CEO', 'AUDITOR'].includes(String(userRole || '').toUpperCase());

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overview, entRes, myActRes, engRes, rcRes, tasksRes, selfRes] = await Promise.all([
        apiRequest<{
          run: InstitutionalAuditSnapshot['run'];
          protectionIntegrity: InstitutionalAuditSnapshot['protectionIntegrity'];
          unaccessibleSystems: InstitutionalAuditSnapshot['unaccessibleSystems'];
        }>('/api/audit-intelligence/overview'),
        apiRequest<{ entities: AuditEntityReport[] }>('/api/audit-intelligence/entities'),
        apiRequest<{ items: RequirementItem[] }>('/api/audit-intelligence/my-actions?includeExternal=true'),
        apiRequest<{ reports: InstitutionalAuditSnapshot['engineeringReports'] }>('/api/audit-intelligence/engineering-reports'),
        apiRequest<{
          rootCauses: InstitutionalAuditSnapshot['rootCauses'];
          dependencyEdges: InstitutionalAuditSnapshot['dependencyEdges'];
        }>('/api/audit-intelligence/root-causes'),
        apiRequest<{ tasks: RequirementItem[] }>('/api/audit-intelligence/tasks'),
        apiRequest<{ selfAudit: InstitutionalAuditSnapshot['selfAudit'] }>('/api/audit-intelligence/self-audit'),
      ]);

      setSnapshot({
        run: overview.run,
        protectionIntegrity: overview.protectionIntegrity,
        unaccessibleSystems: overview.unaccessibleSystems,
        entities: entRes.entities,
        requirements: tasksRes.tasks.length >= myActRes.items.length ? tasksRes.tasks : myActRes.items,
        engineeringReports: engRes.reports,
        rootCauses: rcRes.rootCauses,
        dependencyEdges: rcRes.dependencyEdges,
        selfAudit: selfRes.selfAudit,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات مركز الفحص المؤسسي.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleScan = async (mode: 'QUICK' | 'FULL') => {
    setScanning(true);
    setError(null);
    try {
      const res = await apiRequest<InstitutionalAuditSnapshot>('/api/audit-intelligence/scan', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      setSnapshot(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ الفحص المؤسسي.');
    } finally {
      setScanning(false);
    }
  };

  const handleExport = (format: 'json' | 'csv') => {
    if (!snapshot) return;
    const isCsv = format === 'csv';
    const content = isCsv
      ? [
          'TaskId,Category,Priority,Status,RegistryState,Title,EnvVar,Beneficiaries,LastVerified',
          ...snapshot.requirements.map((r) =>
            [
              r.taskId,
              r.category,
              r.priority,
              r.status,
              r.registryState,
              `"${r.titleAr.replace(/"/g, '""')}"`,
              r.envVarName || '',
              `"${r.beneficiaries.join('|')}"`,
              r.lastVerifiedAt,
            ].join(',')
          ),
        ].join('\n')
      : JSON.stringify(snapshot, null, 2);

    const blob = new Blob([content], { type: isCsv ? 'text/csv;charset=utf-8;' : 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-intelligence-${snapshot.run.runId}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const employees = useMemo(() => (snapshot?.entities || []).filter((e) => e.tier === 'EMPLOYEE'), [snapshot]);
  const directors = useMemo(() => (snapshot?.entities || []).filter((e) => e.tier === 'DIRECTOR'), [snapshot]);
  const ceo = useMemo(() => (snapshot?.entities || []).find((e) => e.tier === 'EXECUTIVE') || null, [snapshot]);
  const protectedSystems = useMemo(
    () => (snapshot?.entities || []).filter((e) => e.tier === 'PROTECTED_SYSTEM'),
    [snapshot]
  );
  const infra = useMemo(() => (snapshot?.entities || []).find((e) => e.tier === 'INFRASTRUCTURE') || null, [snapshot]);

  const myActions = useMemo(() => {
    const order: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
    return (snapshot?.requirements || [])
      .filter((r) => {
        if (r.registryState === 'NOT_REQUIRED' || r.registryState === 'RESOLVED_VERIFIED') return false;
        if (r.category === 'A_USER_ACTION_REQUIRED') return true;
        return includeExternalInActions && (r.category === 'C_EXTERNAL_SERVICE_REQUIRED' || r.category === 'D_CONFIGURATION_REQUIRED');
      })
      .sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9));
  }, [snapshot, includeExternalInActions]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (snapshot?.requirements || []).filter((r) => {
      if (taskCategoryFilter !== 'ALL' && r.category !== taskCategoryFilter) return false;
      if (q) {
        const hay = `${r.taskId} ${r.titleAr} ${r.envVarName || ''} ${r.beneficiaries.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [snapshot, search, taskCategoryFilter]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((e) => {
      if (!q) return true;
      return `${e.entityId} ${e.nameAr} ${e.nameEn} ${e.roleTitle}`.toLowerCase().includes(q);
    });
  }, [employees, search]);

  if (loading && !snapshot) {
    return (
      <div className="space-y-4 p-2">
        <div className="h-16 animate-pulse rounded-lg border border-[#292E38] bg-[#11141B]" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-[#292E38] bg-[#11141B]" />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-lg border border-[#292E38] bg-[#11141B]" />
      </div>
    );
  }

  return (
    <div dir="rtl" className="space-y-6 text-[#F5F5F5]">
      {/* Header Zone */}
      <div className="flex flex-col gap-4 border-b border-[#292E38] pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1">
          <div className="text-xs text-[#9298A5]">
            <span>SUPREME AUTONOMOUS INSTITUTIONAL AUDIT INTELLIGENCE</span>
            <span aria-hidden="true"> · </span>
            <span>وضع القراءة والتشخيص فقط</span>
          </div>
          <h1 className="text-xl font-bold tracking-tight text-[#F5F5F5] sm:text-2xl">
            مركز الذكاء المؤسسي للفحص والتشخيص واكتشاف المتطلبات
          </h1>
          {snapshot && (
            <p className="text-xs text-[#9298A5] tabular-nums">
              آخر فحص: {new Date(snapshot.run.completedAt).toLocaleString('ar-EG')} · معرف التشغيل: {snapshot.run.runId} · المدة: {snapshot.run.durationMs}ms · ذاكرة التخزين المؤقت: {snapshot.run.filesReusedFromCache} ملف معاد استخدامه / {snapshot.run.filesFreshlyScanned} فُحص حديثاً
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canScan && (
            <>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleScan('QUICK')}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#08090D] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                <span>{scanning ? 'جارٍ الفحص...' : 'فحص سريع'}</span>
              </button>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleScan('FULL')}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-[#292E38] bg-[#151922] px-4 py-2 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]/60 disabled:opacity-50"
              >
                <span>فحص شامل</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#9298A5] hover:text-[#F5F5F5]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs text-[#9298A5] hover:text-[#F5F5F5]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>JSON</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-200 hover:text-white">
            إغلاق
          </button>
        </div>
      )}

      {/* Navigation Segmented Bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#292E38] pb-2">
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[#D4AF37] text-[#08090D]'
                  : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* 1. OVERVIEW */}
      {activeTab === 'overview' && snapshot && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4 xl:grid-cols-7">
            <KpiBlock label="الجاهزية الفعلية" value={snapshot.run.institutionalReadinessPct !== null ? `${snapshot.run.institutionalReadinessPct}%` : 'NOT ENOUGH EVIDENCE'} sub={snapshot.run.institutionalReadinessLabel} />
            <KpiBlock label="الموظفون" value={String(snapshot.run.employeesScanned)} sub="EMP-001 .. EMP-015" />
            <KpiBlock label="المديرون" value={String(snapshot.run.directorsScanned)} sub="MGR-001 .. MGR-004" />
            <KpiBlock label="حالة الرئيس" value={STATUS_LABEL_AR[snapshot.run.ceoStatus]} sub="CEO-001" valueClass={STATUS_TEXT_CLASS[snapshot.run.ceoStatus]} />
            <KpiBlock label="ملفات ومحركات" value={`${snapshot.run.enginesFunctional}/${snapshot.run.enginesOrFilesScanned}`} sub={`ناقص/جزئي: ${snapshot.run.enginesMissingOrPartial}`} />
            <KpiBlock label="المطلوب منك" value={String(snapshot.run.userActionCount)} sub="فئة A" valueClass="text-[#F4D675]" />
            <KpiBlock label="تعديلات برمجية" value={String(snapshot.run.programmingCount)} sub="فئة B + تقارير هندسية" valueClass="text-amber-400" />
          </div>

          <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
            <KpiBlock label="خدمات خارجية (C)" value={String(snapshot.run.externalServiceCount)} />
            <KpiBlock label="إعداد / تحقق (D)" value={String(snapshot.run.configurationCount)} />
            <KpiBlock label="مكتمل ومتحقق (E)" value={String(snapshot.run.completedVerifiedCount)} valueClass="text-emerald-400" />
            <KpiBlock label="معاق / غير مؤكد (F)" value={String(snapshot.run.blockedUnknownCount)} valueClass="text-rose-400" />
            <KpiBlock label="جداول SQLite" value={String(snapshot.run.dbTablesCount)} sub={snapshot.run.sqliteReadOnlyVerified ? 'قراءة فقط مفعّلة' : 'تحذير صلاحية'} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#F5F5F5]">سلامة الأنظمة المستقلة المحمية</h2>
                <span className="text-xs text-emerald-400">
                  {snapshot.protectionIntegrity.status === 'VERIFIED_INTACT'
                    ? 'سليمة دون أي تعديل'
                    : snapshot.protectionIntegrity.status === 'BASELINE_INITIALIZED'
                      ? 'تم تأسيس بصمة الحماية'
                      : 'رُصد تغيّر خارج المركز'}
                </span>
              </div>
              <div className="divide-y divide-[#292E38]">
                {protectedSystems.map((sys) => (
                  <div key={sys.entityId} className="flex items-center justify-between py-3 text-xs">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">{sys.nameEn}</div>
                      <div className="text-[#9298A5]">{sys.nameAr}</div>
                    </div>
                    <div className="text-left tabular-nums">
                      <div className={STATUS_TEXT_CLASS[sys.overallStatus]}>{STATUS_LABEL_AR[sys.overallStatus]}</div>
                      <div className="text-[#9298A5]">{sys.enginesCount} ملف · قراءة فقط</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#F5F5F5]">أنظمة لم يمكن التحقق منها مباشرة</h2>
                <span className="text-xs text-[#9298A5]">{snapshot.unaccessibleSystems.length} قيود</span>
              </div>
              <div className="divide-y divide-[#292E38]">
                {snapshot.unaccessibleSystems.map((u, idx) => (
                  <div key={idx} className="py-3 text-xs">
                    <div className="font-semibold text-[#F5F5F5]">{u.target}</div>
                    <div className="mt-1 text-[#9298A5]">{u.reasonAr}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 text-xs text-[#9298A5]">
            <div className="mb-1 font-semibold text-[#F5F5F5]">منهجية حساب نسبة الجاهزية الفعلية</div>
            <p>
              يتم حساب كل جهة بناءً على متوسط مرجح للأدلة الفعلية فقط (VERIFIED=100% · FUNCTIONAL=85% · CONNECTED=75% · PARTIAL=45% · DEGRADED=35% · PRESENT=25% · FAILED/MISSING/BLOCKED=0%). تُستبعد الفحوصات المجهولة (UNKNOWN) من المقام، وتُعرض عبارة NOT ENOUGH EVIDENCE إذا قلّت الأدلة الفعلية عن 3 فحوصات.
            </p>
          </div>
        </div>
      )}

      {/* 2. MY REQUIRED ACTIONS */}
      {activeTab === 'my-actions' && snapshot && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#292E38] bg-[#11141B] p-4">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
                <UserCheck className="h-4 w-4 text-[#D4AF37]" />
                <span>المطلوب مني فقط (MY REQUIRED ACTIONS)</span>
              </div>
              <p className="text-xs text-[#9298A5]">
                مجمّع بدون تكرار عبر جميع الموظفين والمديرين — لا تُعرض أي قيم سرية أبداً، فقط أسماء المتغيرات وحالتها.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#F5F5F5]">
              <input
                type="checkbox"
                checked={includeExternalInActions}
                onChange={(e) => setIncludeExternalInActions(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>إظهار الخدمات الخارجية (C) ومتطلبات التحقق (D)</span>
            </label>
          </div>

          {myActions.length === 0 ? (
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
              لا توجد متطلبات مفتوحة ضمن هذا الفلتر حالياً.
            </div>
          ) : (
            <div className="space-y-3">
              {myActions.map((item) => (
                <RequirementCard key={item.taskId} item={item} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. EMPLOYEES */}
      {activeTab === 'employees' && (
        <div className="space-y-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute top-2.5 right-3 h-4 w-4 text-[#9298A5]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث برقم الموظف أو الاسم أو الاختصاص..."
              className="w-full rounded-lg border border-[#292E38] bg-[#11141B] py-2 pr-9 pl-3 text-xs text-[#F5F5F5] placeholder:text-[#9298A5] focus:border-[#D4AF37] focus:outline-none"
            />
          </div>
          <EntityTable entities={filteredEmployees} onSelect={setSelectedEntity} />
        </div>
      )}

      {/* 4. DIRECTORS */}
      {activeTab === 'directors' && <EntityTable entities={directors} onSelect={setSelectedEntity} />}

      {/* 5. CEO */}
      {activeTab === 'ceo' && ceo && <EntityDetailInline entity={ceo} onOpenFull={() => setSelectedEntity(ceo)} />}

      {/* 6. PROTECTED SYSTEMS */}
      {activeTab === 'protected' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs text-[#9298A5]">
            <div className="mb-1 flex items-center gap-2 font-bold text-[#F5F5F5]">
              <Lock className="h-4 w-4 text-[#D4AF37]" />
              <span>حماية الاستقلال التام للأنظمة المؤسسية الثلاثة</span>
            </div>
            تم فحص هذه الأنظمة بوضع القراءة فقط دون تعديل أي سطر برمجي أو قاعدة بيانات أو صلاحية. حالة بصمة الملفات:{' '}
            <span className="font-semibold text-emerald-400">{snapshot?.protectionIntegrity.status}</span> (تم التحقق من{' '}
            {snapshot?.protectionIntegrity.protectedFilesChecked} ملف محمي).
          </div>
          <EntityTable entities={protectedSystems} onSelect={setSelectedEntity} />
        </div>
      )}

      {/* 7. INFRASTRUCTURE */}
      {activeTab === 'infrastructure' && infra && (
        <div className="space-y-4">
          <EntityDetailInline entity={infra} onOpenFull={() => setSelectedEntity(infra)} />
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
              <Server className="h-4 w-4 text-[#D4AF37]" />
              <span>سجل فحوصات الاتصال المسجلة (connectivity_checks)</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs tabular-nums">
                <thead className="border-b border-[#292E38] text-[#9298A5]">
                  <tr>
                    <th className="py-2 pr-2 font-medium">الخدمة</th>
                    <th className="py-2 font-medium">الحالة</th>
                    <th className="py-2 font-medium">التفاصيل</th>
                    <th className="py-2 pl-2 font-medium">آخر فحص</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#292E38]">
                  {infra.dataSources.map((src) => (
                    <tr key={src.sourceId} className="hover:bg-[#151922]/60">
                      <td className="py-2.5 pr-2 font-medium text-[#F5F5F5]">{src.providerName}</td>
                      <td className={`py-2.5 font-semibold ${STATUS_TEXT_CLASS[src.connectionStatus]}`}>
                        {STATUS_LABEL_AR[src.connectionStatus]} · {src.rawStatus}
                      </td>
                      <td className="py-2.5 text-[#9298A5]">{src.notes || '—'}</td>
                      <td className="py-2.5 pl-2 text-[#9298A5]">
                        {src.lastRetrievalAt ? new Date(src.lastRetrievalAt).toLocaleString('ar-EG') : 'لم يُسجل'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 8. ENGINEERING REPORTS */}
      {activeTab === 'engineering' && snapshot && (
        <div className="space-y-4">
          {snapshot.engineeringReports.length === 0 ? (
            <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-8 text-center text-xs text-[#9298A5]">
              لم تُرصد علامات TODO/NOT_IMPLEMENTED/BLOCKED برمجية في الملفات المفحوصة.
            </div>
          ) : (
            snapshot.engineeringReports.map((rpt) => (
              <div key={rpt.reportId} className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-3">
                  <div className="flex items-center gap-2">
                    <FileCode2 className="h-4 w-4 text-[#D4AF37]" />
                    <span className="font-bold text-[#F5F5F5]">{rpt.reportId} · {rpt.entityId}</span>
                  </div>
                  <span className="text-[#9298A5]">أولوية: {PRIORITY_LABEL_AR[rpt.priority]} · ثقة الكود المقترح: {rpt.proposedCodeConfidence}</span>
                </div>
                <div className="font-mono text-[11px] text-[#F4D675]">{rpt.fullPath}</div>
                <p className="text-[#F5F5F5]">{rpt.problemAr}</p>
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <div className="font-semibold text-[#9298A5]">السبب التقني</div>
                    <div className="mt-1 text-[#F5F5F5]">{rpt.technicalCauseAr}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-[#9298A5]">السلوك المطلوب</div>
                    <div className="mt-1 text-[#F5F5F5]">{rpt.desiredBehaviorAr}</div>
                  </div>
                </div>
                {rpt.relevantCurrentCode && (
                  <pre dir="ltr" className="overflow-x-auto rounded border border-[#292E38] bg-[#08090D] p-3 font-mono text-[11px] text-[#E5E7EB]">
                    {rpt.relevantCurrentCode}
                  </pre>
                )}
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <div className="font-semibold text-[#9298A5]">خطوات التنفيذ اليدوي</div>
                    <ul className="mt-1 list-disc space-y-1 pr-4 text-[#F5F5F5]">
                      {rpt.manualStepsAr.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  </div>
                  <div>
                    <div className="font-semibold text-[#9298A5]">الاختبارات المطلوبة</div>
                    <ul className="mt-1 list-disc space-y-1 pr-4 text-[#F5F5F5]">
                      {rpt.requiredTestsAr.map((t, i) => <li key={i}>{t}</li>)}
                    </ul>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 9. ROOT CAUSES & DEPENDENCY MAP */}
      {activeTab === 'root-causes' && snapshot && (
        <div className="space-y-6">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
              <GitBranch className="h-4 w-4 text-[#D4AF37]" />
              <span>خريطة الاعتماديات الهيكلية للمؤسسة (CEO ← المديرون ← الموظفون)</span>
            </div>
            <DependencyMapSvg entities={snapshot.entities} />
          </div>

          <div className="space-y-3">
            {snapshot.rootCauses.map((rc) => (
              <div key={rc.findingId} className="space-y-3 rounded-lg border border-[#292E38] bg-[#11141B] p-5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292E38] pb-2">
                  <div className="flex items-center gap-2 font-bold text-[#F5F5F5]">
                    <AlertTriangle className="h-4 w-4 text-amber-400" />
                    <span>{rc.titleAr}</span>
                  </div>
                  <span className="text-[#9298A5]">{rc.findingId} · أولوية: {PRIORITY_LABEL_AR[rc.severity]}</span>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <div className="font-semibold text-[#9298A5]">السبب المباشر</div>
                    <div className="mt-1 text-[#F5F5F5]">{rc.directCauseAr}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-[#9298A5]">السبب الجذري</div>
                    <div className="mt-1 text-[#F5F5F5]">{rc.rootCauseAr}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-[#9298A5]">تأثير على CEO</div>
                    <div className="mt-1 text-[#F5F5F5]">{rc.ceoImpactAr}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-[#9298A5]">الحل المقترح</div>
                    <div className="mt-1 text-[#F4D675]">{rc.proposedSolutionAr}</div>
                  </div>
                </div>
                <div className="text-[#9298A5]">
                  الموظفون المتأثرون: {rc.affectedEmployees.join('، ') || 'لا يوجد'} · المديرون: {rc.affectedDirectors.join('، ') || 'لا يوجد'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 10. PERSISTENT TASK REGISTRY */}
      {activeTab === 'tasks' && snapshot && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={taskCategoryFilter}
              onChange={(e) => setTaskCategoryFilter(e.target.value)}
              className="rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-xs text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="ALL">جميع التصنيفات (A–F)</option>
              {(Object.keys(CATEGORY_LABEL_AR) as RequirementCategory[]).map((cat) => (
                <option key={cat} value={cat}>{CATEGORY_LABEL_AR[cat]}</option>
              ))}
            </select>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث في Task ID أو المتغير أو الجهة..."
              className="w-full max-w-xs rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-xs text-[#F5F5F5] placeholder:text-[#9298A5] focus:border-[#D4AF37] focus:outline-none"
            />
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B]">
            <table className="w-full text-right text-xs tabular-nums">
              <thead className="border-b border-[#292E38] text-[#9298A5]">
                <tr>
                  <th className="py-3 pr-4 font-medium">Task ID</th>
                  <th className="py-3 font-medium">المتطلب</th>
                  <th className="py-3 font-medium">التصنيف</th>
                  <th className="py-3 font-medium">الجهات المستفيدة</th>
                  <th className="py-3 font-medium">الأولوية</th>
                  <th className="py-3 pl-4 font-medium">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#292E38]">
                {filteredTasks.map((t) => (
                  <tr key={t.taskId} className="hover:bg-[#151922]/60">
                    <td className="py-2.5 pr-4 font-mono text-[11px] text-[#F4D675]">{t.taskId}</td>
                    <td className="py-2.5 font-medium text-[#F5F5F5]">{t.titleAr}</td>
                    <td className="py-2.5 text-[#9298A5]">{CATEGORY_LABEL_AR[t.category]}</td>
                    <td className="py-2.5 text-[#9298A5]">{t.beneficiaries.join('، ')}</td>
                    <td className="py-2.5 text-[#F5F5F5]">{PRIORITY_LABEL_AR[t.priority]}</td>
                    <td className={`py-2.5 pl-4 font-semibold ${STATUS_TEXT_CLASS[t.status]}`}>
                      {STATUS_LABEL_AR[t.status]} · {t.registryState}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 11. SELF-AUDIT */}
      {activeTab === 'self-audit' && snapshot && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5 text-xs">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
              <ShieldCheck className="h-4 w-4 text-[#D4AF37]" />
              <span>التقرير الذاتي لمركز الذكاء المؤسسي للفحص والتشخيص</span>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <SelfList title="القدرات المتوفرة فعلياً" items={snapshot.selfAudit.capabilitiesPresent} />
              <SelfList title="وظائف فحص ناقصة" items={snapshot.selfAudit.missingFunctions} />
              <SelfList title="مصادر لا يستطيع الوصول إليها" items={snapshot.selfAudit.inaccessibleSources} />
              <SelfList title="نقاط ضعف التشخيص" items={snapshot.selfAudit.diagnosticWeaknesses} />
              <SelfList title="احتياجات برمجية مستقبلية" items={snapshot.selfAudit.programmingNeeds} />
              <SelfList title="اختبارات مطلوبة" items={snapshot.selfAudit.requiredTests} />
            </div>
            <div className="mt-4 border-t border-[#292E38] pt-3 text-[#9298A5]">
              مسار قاعدة البيانات المعزولة: <span className="font-mono text-[#F5F5F5]">{snapshot.selfAudit.isolatedDbPath}</span> · استهلاك AI خارجي: <span className="tabular-nums text-emerald-400">{snapshot.selfAudit.externalAiCallsUsed}</span> · القاعدة التشغيلية مقيدة بقراءة فقط: <span className="text-emerald-400">{snapshot.selfAudit.readOnlyOnOperationalDb ? 'نعم' : 'لا'}</span>
            </div>
          </div>
        </div>
      )}

      {/* Entity Detail Drawer */}
      {selectedEntity && (
        <div className="fixed inset-0 z-50 flex justify-start bg-black/70">
          <div className="flex h-full w-full max-w-2xl flex-col overflow-y-auto border-l border-[#292E38] bg-[#11141B] p-6">
            <div className="mb-4 flex items-start justify-between border-b border-[#292E38] pb-4">
              <div>
                <div className="font-mono text-xs text-[#F4D675]">{selectedEntity.entityId} · {selectedEntity.tier}</div>
                <h2 className="mt-1 text-lg font-bold text-[#F5F5F5]">{selectedEntity.nameAr}</h2>
                <div className="text-xs text-[#9298A5]">{selectedEntity.nameEn}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntity(null)}
                className="rounded-lg border border-[#292E38] p-2 text-[#9298A5] hover:text-[#F5F5F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <EntityDetailBody entity={selectedEntity} />
          </div>
          <div className="flex-1" onClick={() => setSelectedEntity(null)} />
        </div>
      )}
    </div>
  );
}

function KpiBlock({
  label,
  value,
  sub,
  valueClass = 'text-[#F5F5F5]',
}: {
  label: string;
  value: string;
  sub?: string;
  valueClass?: string;
}) {
  return (
    <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-4">
      <div className="text-[11px] text-[#9298A5]">{label}</div>
      <div className={`mt-1 text-lg font-bold tabular-nums ${valueClass}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-[#9298A5]">{sub}</div>}
    </div>
  );
}

function RequirementCard({ item }: { item: RequirementItem }) {
  return (
    <div className="space-y-2 rounded-lg border border-[#292E38] bg-[#11141B] p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-bold text-[#F5F5F5]">{item.titleAr}</div>
        <div className="flex items-center gap-2 text-[#9298A5] tabular-nums">
          <span className="font-mono text-[#F4D675]">{item.taskId}</span>
          <span>·</span>
          <span>{PRIORITY_LABEL_AR[item.priority]}</span>
          <span>·</span>
          <span className={STATUS_TEXT_CLASS[item.status]}>{STATUS_LABEL_AR[item.status]}</span>
          <span>·</span>
          <span>{REGISTRY_STATE_LABEL_AR[item.registryState]}</span>
        </div>
      </div>

      <div className="text-[#9298A5]">
        التصنيف: {CATEGORY_LABEL_AR[item.category]} · الجهات المستفيدة: <span className="text-[#F5F5F5]">{item.beneficiaries.join('، ')}</span>
      </div>

      {item.envVarName && (
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="font-mono text-[#F4D675]">متغير البيئة: {item.envVarName}</span>
          {item.nonSecretSuggestedValue && (
            <span className="font-mono text-[#9298A5]">قيمة غير سرية مقترحة: {item.nonSecretSuggestedValue}</span>
          )}
          {item.officialUrl && (
            <a
              href={item.officialUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
            >
              <span>المصدر الرسمي</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      <p className="text-[#F5F5F5]">{item.reasonAr}</p>
      <div className="text-[#9298A5]">الوظيفة التي يتيحها: {item.unlockedCapabilityAr}</div>
      <div className="text-[#9298A5]">مكان الإضافة: {item.whereToAddAr}</div>
      <div className="border-t border-[#292E38] pt-2 text-[11px] text-[#9298A5] tabular-nums">
        آخر تحقق: {new Date(item.lastVerifiedAt).toLocaleString('ar-EG')} · النتيجة: {item.lastVerificationResult}
      </div>
    </div>
  );
}

function EntityTable({
  entities,
  onSelect,
}: {
  entities: AuditEntityReport[];
  onSelect: (e: AuditEntityReport) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-[#292E38] bg-[#11141B]">
      <table className="w-full text-right text-xs tabular-nums">
        <thead className="border-b border-[#292E38] text-[#9298A5]">
          <tr>
            <th className="py-3 pr-4 font-medium">الرمز</th>
            <th className="py-3 font-medium">الجهة</th>
            <th className="py-3 font-medium">المشرف</th>
            <th className="py-3 font-medium">الحالة الدليلية</th>
            <th className="py-3 font-medium">الجاهزية</th>
            <th className="py-3 font-medium">الملفات</th>
            <th className="py-3 pl-4 font-medium">إجراء</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#292E38]">
          {entities.map((e) => (
            <tr key={e.entityId} className="hover:bg-[#151922]/60">
              <td className="py-2.5 pr-4 font-mono text-[#F4D675]">{e.entityId}</td>
              <td className="py-2.5">
                <div className="font-medium text-[#F5F5F5]">{e.nameAr}</div>
                <div className="text-[11px] text-[#9298A5]">{e.roleTitle}</div>
              </td>
              <td className="py-2.5 text-[#9298A5]">{e.supervisorId || '—'}</td>
              <td className={`py-2.5 font-semibold ${STATUS_TEXT_CLASS[e.overallStatus]}`}>
                {STATUS_LABEL_AR[e.overallStatus]} · {e.operationalStatusRaw}
              </td>
              <td className="py-2.5 text-[#F5F5F5]">
                {e.readiness.scorePct !== null ? `${e.readiness.scorePct}%` : 'NOT ENOUGH EVIDENCE'}
              </td>
              <td className="py-2.5 text-[#9298A5]">{e.enginesCount}</td>
              <td className="py-2.5 pl-4">
                <button
                  type="button"
                  onClick={() => onSelect(e)}
                  className="whitespace-nowrap rounded border border-[#292E38] px-2.5 py-1 text-[11px] text-[#F4D675] hover:border-[#D4AF37]"
                >
                  عرض التقرير
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EntityDetailInline({ entity, onOpenFull }: { entity: AuditEntityReport; onOpenFull: () => void }) {
  return (
    <div className="rounded-lg border border-[#292E38] bg-[#11141B] p-5">
      <div className="mb-4 flex items-start justify-between gap-4 border-b border-[#292E38] pb-3">
        <div>
          <div className="font-mono text-xs text-[#F4D675]">{entity.entityId}</div>
          <h2 className="text-base font-bold text-[#F5F5F5]">{entity.nameAr}</h2>
          <p className="text-xs text-[#9298A5]">{entity.nameEn}</p>
        </div>
        <button
          type="button"
          onClick={onOpenFull}
          className="rounded-lg border border-[#292E38] px-3 py-1.5 text-xs text-[#F4D675] hover:border-[#D4AF37]"
        >
          فتح التفاصيل الكاملة
        </button>
      </div>
      <EntityDetailBody entity={entity} />
    </div>
  );
}

function EntityDetailBody({ entity }: { entity: AuditEntityReport }) {
  return (
    <div className="space-y-5 text-xs">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiBlock label="الجاهزية" value={entity.readiness.scorePct !== null ? `${entity.readiness.scorePct}%` : 'NOT ENOUGH EVIDENCE'} />
        <KpiBlock label="فحوصات عاملة/متحققة" value={String(entity.readiness.verifiedCount + entity.readiness.functionalCount)} valueClass="text-emerald-400" />
        <KpiBlock label="جزئية" value={String(entity.readiness.partialCount)} valueClass="text-amber-400" />
        <KpiBlock label="مفقودة/معاقة/فاشلة" value={String(entity.readiness.missingCount + entity.readiness.blockedCount + entity.readiness.failedCount)} valueClass="text-rose-400" />
      </div>

      <div>
        <h3 className="mb-2 font-bold text-[#F5F5F5]">الأدلة والفحوصات المنفذة</h3>
        <div className="divide-y divide-[#292E38] border-y border-[#292E38]">
          {entity.checks.map((c) => (
            <div key={c.checkId} className="py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#F5F5F5]">{c.labelAr}</span>
                <span className={`font-semibold ${STATUS_TEXT_CLASS[c.status]}`}>{STATUS_LABEL_AR[c.status]}</span>
              </div>
              <div className="mt-0.5 text-[#9298A5]">{c.detail}</div>
              <div className="mt-0.5 font-mono text-[10px] text-[#9298A5]">
                {c.evidence.method} · {c.evidence.source} · ثقة: {c.evidence.confidence}
              </div>
            </div>
          ))}
        </div>
      </div>

      {entity.gapsSummaryAr.length > 0 && (
        <div>
          <h3 className="mb-2 font-bold text-amber-400">النواقص المكتشفة</h3>
          <ul className="list-disc space-y-1 pr-4 text-[#F5F5F5]">
            {entity.gapsSummaryAr.map((g, i) => <li key={i}>{g}</li>)}
          </ul>
        </div>
      )}

      {entity.unverifiedItemsAr.length > 0 && (
        <div>
          <h3 className="mb-2 font-bold text-[#9298A5]">نقاط لم يُتحقق منها بعد</h3>
          <ul className="list-disc space-y-1 pr-4 text-[#9298A5]">
            {entity.unverifiedItemsAr.map((u, i) => <li key={i}>{u}</li>)}
          </ul>
        </div>
      )}

      {entity.dataSources.length > 0 && (
        <div>
          <h3 className="mb-2 font-bold text-[#F5F5F5]">مصادر البيانات ({entity.dataSources.length})</h3>
          <div className="divide-y divide-[#292E38] border-y border-[#292E38]">
            {entity.dataSources.map((s) => (
              <div key={s.sourceId} className="flex items-center justify-between gap-2 py-2">
                <div>
                  <div className="font-medium text-[#F5F5F5]">{s.sourceId} · {s.providerName}</div>
                  {s.envVarName && <div className="font-mono text-[10px] text-[#9298A5]">{s.envVarName}: {s.envVarPresent ? 'PRESENT' : 'MISSING'}</div>}
                </div>
                <span className={STATUS_TEXT_CLASS[s.connectionStatus]}>{STATUS_LABEL_AR[s.connectionStatus]}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <h3 className="mb-2 font-bold text-[#F5F5F5]">الملفات البرمجية المفحوصة ({entity.filesInspected.length})</h3>
        <div className="max-h-56 overflow-y-auto rounded border border-[#292E38] bg-[#08090D] p-2 font-mono text-[11px]">
          {entity.filesInspected.map((f) => (
            <div key={f.path} className="flex items-center justify-between gap-2 py-0.5 text-[#9298A5]">
              <span className="truncate">{f.path}</span>
              <span className="shrink-0 tabular-nums">{f.exists ? `${f.linesCount}L` : 'MISSING'}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SelfList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <div className="mb-1.5 font-bold text-[#F4D675]">{title}</div>
      <ul className="list-disc space-y-1 pr-4 text-[#F5F5F5]">
        {items.map((it, idx) => <li key={idx}>{it}</li>)}
      </ul>
    </div>
  );
}

function DependencyMapSvg({ entities }: { entities: AuditEntityReport[] }) {
  const ceo = entities.find((e) => e.tier === 'EXECUTIVE');
  const mgrs = entities.filter((e) => e.tier === 'DIRECTOR');
  const empsByMgr = (mgrId: string) => entities.filter((e) => e.tier === 'EMPLOYEE' && e.supervisorId === mgrId);

  const width = 920;
  const height = 280;
  const mgrX = [120, 350, 580, 800];

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full min-w-[700px]" role="img" aria-label="خريطة اعتماديات المؤسسة">
        {/* CEO -> Directors lines */}
        {mgrs.map((m, i) => (
          <line key={m.entityId} x1={width / 2} y1={52} x2={mgrX[i]} y2={112} stroke="#292E38" strokeWidth={1.5} />
        ))}
        {/* Directors -> Employees lines */}
        {mgrs.map((m, i) => {
          const subs = empsByMgr(m.entityId);
          return subs.map((emp, j) => {
            const spread = subs.length > 1 ? 150 : 0;
            const startX = mgrX[i] - spread / 2;
            const ex = subs.length > 1 ? startX + (j * spread) / (subs.length - 1) : mgrX[i];
            const ey = 212 + (j % 2 === 0 ? 0 : 28);
            return (
              <g key={emp.entityId}>
                <line x1={mgrX[i]} y1={148} x2={ex} y2={ey} stroke="#292E38" strokeWidth={1} />
                <rect x={ex - 28} y={ey} width={56} height={24} rx={5} fill="#151922" stroke="#292E38" />
                <text x={ex} y={ey + 15} textAnchor="middle" fill="#F5F5F5" fontSize="9" fontFamily="monospace">
                  {emp.entityId}
                </text>
              </g>
            );
          });
        })}
        {/* CEO Node */}
        {ceo && (
          <g>
            <rect x={width / 2 - 58} y={16} width={116} height={36} rx={6} fill="#151922" stroke="#D4AF37" strokeWidth={1.5} />
            <text x={width / 2} y={38} textAnchor="middle" fill="#F4D675" fontSize="12" fontWeight="bold" fontFamily="monospace">
              {ceo.entityId}
            </text>
          </g>
        )}
        {/* Director Nodes */}
        {mgrs.map((m, i) => (
          <g key={m.entityId}>
            <rect x={mgrX[i] - 50} y={112} width={100} height={36} rx={6} fill="#151922" stroke="#D4AF37" strokeOpacity={0.65} />
            <text x={mgrX[i]} y={134} textAnchor="middle" fill="#F5F5F5" fontSize="11" fontWeight="bold" fontFamily="monospace">
              {m.entityId}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
