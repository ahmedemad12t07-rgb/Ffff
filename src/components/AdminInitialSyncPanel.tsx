import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  DatabaseBackup,
  Download,
  GitBranch,
  Loader2,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface ExportBundleResponse {
  ok: boolean;
  fileName: string;
  exportedAt: string;
  payloadSha256: string;
  gzipBytes: number;
  meta: {
    extendedTableCount: number;
    extendedRowCount: number;
    mindTableCount: number;
    mindRowCount: number;
    outboxPendingCount: number;
  };
  bundleBase64: string;
}

interface BackupCheckResponse {
  ok: boolean;
  backupKey: string | null;
  backupSha256: string | null;
  createdAt: string;
  rowCounts: Record<string, number>;
  error: string | null;
}

interface Migration03Response {
  ok: boolean;
  alreadyApplied: boolean;
  status: {
    applied: boolean;
    hasPendingDeltas: boolean;
    hasIsFrozen: boolean;
    hasFrozenAt: boolean;
  };
  error: string | null;
}

interface ImportStageResponse {
  ok: boolean;
  stage: string;
  imported?: {
    extendedTablesTouched: number;
    extendedRowsInserted: number;
    mindTablesTouched: number;
    mindRowsInserted: number;
    outboxRowsInserted: number;
    payloadSha256: string;
  };
  outbox?: {
    processed: number;
    failed: number;
    remainingPending: number;
    done: boolean;
  };
  snapshotOk?: boolean;
  selfTest?: {
    overallOk: boolean;
    blockers: string[];
    postgresql: {
      connected: boolean;
      databaseName: string | null;
      readWriteRollbackVerified: boolean;
      existingPgTablesCount: number;
      missingPgTables: string[];
      coreRowCounts: Record<string, number>;
      extendedSnapshot: {
        present: boolean;
        tableCount: number;
        totalRows: number;
        gzipBytes: number;
      };
      remoteOutboxPending: number | null;
      remoteOutboxFailed: number | null;
    };
  };
  error?: string;
}

function base64ToBlob(base64: string, contentType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: contentType });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const AdminInitialSyncPanel: React.FC = () => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [lastExportMeta, setLastExportMeta] = useState<Omit<ExportBundleResponse, 'bundleBase64'> | null>(null);
  const [backupResult, setBackupResult] = useState<BackupCheckResponse | null>(null);
  const [migrationResult, setMigrationResult] = useState<Migration03Response | null>(null);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [finalReport, setFinalReport] = useState<ImportStageResponse | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [expectedShaInput, setExpectedShaInput] = useState('');

  const handleExport = async () => {
    setBusyStep('export');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<ExportBundleResponse>('/api/admin/sync/export-safe-bundle');
      const blob = base64ToBlob(res.bundleBase64, 'application/gzip');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      const { bundleBase64: _discard, ...metaOnly } = res;
      setLastExportMeta(metaOnly);
      setExpectedShaInput(res.payloadSha256);
      setStatusMsg(
        `تم تصدير الحزمة الآمنة (${(res.gzipBytes / 1024).toFixed(1)} KB) بدون أي أسرار. احتفظ بقيمة التحقق SHA-256 لرفعها على Render.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تصدير الحزمة.');
    } finally {
      setBusyStep(null);
    }
  };

  const handleBackupAndCheck = async () => {
    setBusyStep('backup');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<BackupCheckResponse>('/api/admin/sync/backup-and-check', {
        method: 'POST',
      });
      setBackupResult(res);
      setStatusMsg(`تم التحقق من PostgreSQL وحفظ نسخة احتياطية موثقة: ${res.backupKey}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر إنشاء النسخة الاحتياطية.');
    } finally {
      setBusyStep(null);
    }
  };

  const handleApplyMigration03 = async () => {
    setBusyStep('migration');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<Migration03Response>('/api/admin/sync/apply-migration-03', {
        method: 'POST',
      });
      setMigrationResult(res);
      setStatusMsg(
        res.alreadyApplied
          ? 'Migration 03 مطبقة مسبقاً ومتحقق منها.'
          : 'تم تطبيق Migration 03 بنجاح دون أي حذف بيانات.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تطبيق Migration 03.');
    } finally {
      setBusyStep(null);
    }
  };

  const handleImportAndSync = async () => {
    if (!selectedFile) {
      setErrorMsg('اختر ملف الحزمة (.json.gz) أولاً.');
      return;
    }
    setBusyStep('import');
    setErrorMsg(null);
    setStatusMsg(null);
    setImportProgress('جارٍ رفع الحزمة والتحقق من سلامتها...');
    try {
      const buf = await selectedFile.arrayBuffer();
      const bundleBase64 = arrayBufferToBase64(buf);

      // Stage 1: Safe idempotent import into SQLite working store
      const importRes = await apiRequest<ImportStageResponse>('/api/admin/sync/import-and-verify', {
        method: 'POST',
        body: JSON.stringify({
          stage: 'IMPORT_BUNDLE',
          bundleBase64,
          expectedSha256: expectedShaInput.trim() || undefined,
        }),
      });
      setFinalReport(importRes);

      // Stage 2: Resumable outbox draining in 50-row batches (safe across Render Free timeouts)
      let remaining = importRes.outbox?.remainingPending ?? 0;
      let totalProcessed = 0;
      let guard = 0;
      while (remaining > 0 && guard < 100) {
        guard += 1;
        setImportProgress(`جارٍ معالجة عمليات Outbox... المتبقي: ${remaining}`);
        const batch = await apiRequest<ImportStageResponse>('/api/admin/sync/import-and-verify', {
          method: 'POST',
          body: JSON.stringify({
            stage: 'DRAIN_OUTBOX',
            outboxBatchSize: 50,
          }),
        });
        totalProcessed += batch.outbox?.processed ?? 0;
        remaining = batch.outbox?.remainingPending ?? 0;
        if ((batch.outbox?.processed ?? 0) === 0) {
          throw new Error(`توقف تفريغ Outbox مع بقاء ${remaining} عملية معلّقة. يمكنك إعادة المحاولة لاستكمال الباقي.`);
        }
      }

      // Stage 3: Single non-destructive push + live PostgreSQL verification report
      setImportProgress('جارٍ دفع اللقطة المضغوطة وقراءة الأرقام الفعلية من PostgreSQL...');
      const verifyRes = await apiRequest<ImportStageResponse>('/api/admin/sync/import-and-verify', {
        method: 'POST',
        body: JSON.stringify({ stage: 'PUSH_AND_VERIFY' }),
      });
      setFinalReport(verifyRes);
      setImportProgress(null);
      setStatusMsg(
        `اكتملت المزامنة (تمت معالجة ${totalProcessed} عملية Outbox). راجع الأرقام الفعلية من PostgreSQL أدناه.`
      );
    } catch (err) {
      setImportProgress(null);
      setErrorMsg(err instanceof Error ? err.message : 'توقفت المزامنة — يمكنك إعادة الضغط للاستئناف بأمان.');
    } finally {
      setBusyStep(null);
    }
  };

  return (
    <div className="mt-6 space-y-4 rounded-xl border border-[#D4AF37]/30 bg-[#08090D] p-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#F4D675]">
            لوحة المزامنة الأولية الآمنة لـ Render Free (SUPER ADMIN فقط)
          </h3>
          <p className="mt-1 text-[#9298A5]">
            مصممة للتشغيل من الهاتف دون Terminal: تصدير حزمة خالية من الأسرار، نسخة احتياطية موثقة، Migration 03، ومزامنة قابلة للاستئناف دون حذف أو تكرار.
          </p>
        </div>
      </div>

      {statusMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-[#20B486]/40 bg-[#20B486]/10 p-3 text-[#20B486]">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 p-3 text-[#E34D59]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {importProgress && (
        <div className="flex items-center gap-2 rounded-lg border border-[#F2A93B]/40 bg-[#F2A93B]/10 p-3 text-[#F2A93B]">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{importProgress}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          disabled={Boolean(busyStep)}
          onClick={handleExport}
          className="flex items-center justify-center gap-2 rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-4 py-3 font-bold text-[#F4D675] active:scale-[0.99] disabled:opacity-50"
        >
          {busyStep === 'export' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          <span>1. تصدير الحزمة الآمنة (.gz) للهاتف</span>
        </button>

        <button
          type="button"
          disabled={Boolean(busyStep)}
          onClick={handleBackupAndCheck}
          className="flex items-center justify-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-4 py-3 font-bold text-[#F5F5F5] active:scale-[0.99] disabled:opacity-50"
        >
          {busyStep === 'backup' ? <Loader2 className="h-4 w-4 animate-spin" /> : <DatabaseBackup className="h-4 w-4" />}
          <span>2. فحص PG + نسخة احتياطية موثقة</span>
        </button>

        <button
          type="button"
          disabled={Boolean(busyStep)}
          onClick={handleApplyMigration03}
          className="flex items-center justify-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-4 py-3 font-bold text-[#F5F5F5] active:scale-[0.99] disabled:opacity-50"
        >
          {busyStep === 'migration' ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitBranch className="h-4 w-4" />}
          <span>3. فحص / تطبيق Migration 03</span>
        </button>

        <div className="flex flex-col gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".gz,application/gzip,application/x-gzip,application/octet-stream"
            className="hidden"
            onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
          />
          <button
            type="button"
            disabled={Boolean(busyStep)}
            onClick={() => fileRef.current?.click()}
            className="flex items-center justify-center gap-2 rounded-lg border border-[#292E38] bg-[#151922] px-4 py-3 font-bold text-[#D1D5DB] disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            <span className="truncate">{selectedFile ? selectedFile.name : 'اختيار ملف الحزمة (.json.gz)'}</span>
          </button>
        </div>
      </div>

      <div className="space-y-2 rounded-lg border border-[#292E38] bg-[#11151E] p-3">
        <label className="block text-[11px] text-[#9298A5]">
          بصمة التحقق للنقل SHA-256 (اختيارية إن كنت ترفع الحزمة يدوياً، يُنصح بنسخها من خطوة التصدير)
        </label>
        <input
          type="text"
          dir="ltr"
          value={expectedShaInput}
          onChange={(e) => setExpectedShaInput(e.target.value)}
          placeholder="SHA-256 hex..."
          className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[11px] text-[#F5F5F5]"
        />
        <button
          type="button"
          disabled={Boolean(busyStep) || !selectedFile}
          onClick={handleImportAndSync}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-3 font-bold text-[#08090D] active:scale-[0.99] disabled:opacity-50"
        >
          {busyStep === 'import' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          <span>4. رفع الحزمة + المزامنة القابلة للاستئناف + تقرير PostgreSQL</span>
        </button>
      </div>

      {lastExportMeta && (
        <div className="rounded-lg border border-[#292E38] bg-[#11151E] p-3 font-mono-num text-[11px]" dir="ltr">
          <div>Exported: {lastExportMeta.meta.extendedTableCount} extended tables ({lastExportMeta.meta.extendedRowCount} rows) | {lastExportMeta.meta.mindTableCount} mind tables ({lastExportMeta.meta.mindRowCount} rows) | {lastExportMeta.meta.outboxPendingCount} pending outbox</div>
          <div className="mt-1 break-all text-[#F4D675]">SHA-256: {lastExportMeta.payloadSha256}</div>
        </div>
      )}

      {backupResult && (
        <div className="rounded-lg border border-[#292E38] bg-[#11151E] p-3 font-mono-num text-[11px]" dir="ltr">
          <div>Backup: {backupResult.backupKey || 'FAILED'}</div>
          {backupResult.backupSha256 && <div className="break-all text-[#20B486]">SHA-256: {backupResult.backupSha256}</div>}
        </div>
      )}

      {migrationResult && (
        <div className="rounded-lg border border-[#292E38] bg-[#11151E] p-3 font-mono-num text-[11px]" dir="ltr">
          Migration 03: applied={String(migrationResult.status.applied)} | alreadyApplied={String(migrationResult.alreadyApplied)} | pending_deltas={String(migrationResult.status.hasPendingDeltas)} | is_frozen={String(migrationResult.status.hasIsFrozen)}
        </div>
      )}

      {finalReport?.selfTest && (
        <div className="rounded-lg border border-[#292E38] bg-[#11151E] p-3 font-mono-num text-[11px]" dir="ltr">
          <div className={finalReport.selfTest.overallOk ? 'font-bold text-[#20B486]' : 'font-bold text-[#F2A93B]'}>
            PG Self-Test: overallOk={String(finalReport.selfTest.overallOk)} | connected={String(finalReport.selfTest.postgresql.connected)} | tables={finalReport.selfTest.postgresql.existingPgTablesCount} | rwRollback={String(finalReport.selfTest.postgresql.readWriteRollbackVerified)}
          </div>
          <div className="mt-1 text-[#D1D5DB]">
            Extended Snapshot: present={String(finalReport.selfTest.postgresql.extendedSnapshot.present)} | tables={finalReport.selfTest.postgresql.extendedSnapshot.tableCount} | rows={finalReport.selfTest.postgresql.extendedSnapshot.totalRows} | gzipBytes={finalReport.selfTest.postgresql.extendedSnapshot.gzipBytes}
          </div>
          <div className="mt-1 text-[#D1D5DB]">
            Remote Outbox: pending={String(finalReport.selfTest.postgresql.remoteOutboxPending)} | failed={String(finalReport.selfTest.postgresql.remoteOutboxFailed)}
          </div>
          {finalReport.selfTest.blockers.length > 0 && (
            <div className="mt-1 text-[#E34D59]">
              Blockers: {finalReport.selfTest.blockers.join(' ; ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
