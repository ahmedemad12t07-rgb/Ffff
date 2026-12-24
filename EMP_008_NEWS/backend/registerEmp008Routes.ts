/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
 * Express REST API Routes (RBAC Protected, Strict HTTP 403 Authority Boundaries)
 */
import type { Express, Request, Response } from 'express';
import { getUserPermissions, requireAuth } from '../../server/auth.ts';
import { db } from '../../server/db.ts';
import { isOfflineBuildMode } from '../../server/offlineMode.ts';
import { redactUrlAndSecrets } from '../../server/utils/connectionResilience.ts';
import { runAll38Emp008Tests } from '../tests/emp008TestRunner.ts';
import { probeEmp008SourceAdapter } from './adapters/sourceAdapters.ts';
import {
  appendEmp008AuditLog,
  EMP008_MODEL_VERSION,
  ensureEmp008Database,
  verifyEmp008AuditChain,
} from './db.ts';
import { listEmp008EngineCatalog, runEmp008EngineById } from './engines/index.ts';
import {
  computeAndSaveEventSurprise,
  correctNewsItemVersion,
  createEncryptedEmp008Backup,
  dispatchAll15PeerContracts,
  emitEmp008Alert,
  exportEmp008ReportCsv,
  exportEmp008ReportPdf,
  forbidEmp008ProhibitedAction,
  generateEmp008Report,
  manageCalendarLifecycleAction,
  queryPointInTimeWorldState,
  registerEmp008ModelVersion,
  reviewEmp008EventStudy,
  runAndPersistXauusdEventStudy,
  verifyAndStoreNewsItem,
  verifyEmp008BackupRestore,
} from './services/newsIntelligenceService.ts';
import type { Emp008ReportCategory, NewsImportanceLevel } from './types.ts';

const EMP008_OPERATOR_ROLES = ['SUPER ADMIN', 'SYSTEM_ADMIN', 'DIRECTOR', 'CEO', 'MGR-001', 'EMP-008', 'EMPLOYEE_OPERATOR'];
const EMP008_AUDITOR_ROLES = ['SUPER ADMIN', 'SYSTEM_ADMIN', 'AUDITOR', 'AUDITOR_READ_ONLY', 'MGR-004'];

function canWriteEmp008(roleId: string): boolean {
  return EMP008_OPERATOR_ROLES.includes(roleId.toUpperCase()) || getUserPermissions(roleId).includes('manage_strategies');
}

function canAuditEmp008(roleId: string): boolean {
  return EMP008_AUDITOR_ROLES.includes(roleId.toUpperCase()) || getUserPermissions(roleId).includes('audit_system');
}

export function registerEmp008Routes(app: Express): void {
  // 1. Overview Bundle
  app.get('/api/emp008/overview', requireAuth, (_req: Request, res: Response) => {
    try {
      ensureEmp008Database();
      const sources = db.prepare(`SELECT * FROM emp008_news_sources ORDER BY provider_id ASC`).all();
      const calendar = db.prepare(`SELECT * FROM emp008_economic_calendar ORDER BY scheduled_at DESC LIMIT 40`).all();
      const indicators = db.prepare(`SELECT * FROM emp008_indicator_dictionary ORDER BY indicator_id ASC`).all();
      const newsItems = db.prepare(`SELECT * FROM emp008_news_identity ORDER BY created_at DESC LIMIT 40`).all();
      const firstPrints = db.prepare(`SELECT * FROM emp008_first_print_archive ORDER BY recorded_at DESC LIMIT 30`).all();
      const revisions = db.prepare(`SELECT * FROM emp008_revised_data_archive ORDER BY recorded_at DESC LIMIT 30`).all();
      const consensusSnapshots = db.prepare(`SELECT * FROM emp008_consensus_snapshots ORDER BY captured_at DESC LIMIT 30`).all();
      const surprises = db.prepare(`SELECT * FROM emp008_actual_vs_forecast ORDER BY computed_at DESC LIMIT 30`).all();
      const conflicts = db.prepare(`SELECT * FROM emp008_conflicting_reports ORDER BY detected_at DESC LIMIT 20`).all();
      const corrections = db.prepare(`SELECT * FROM emp008_news_correction_log ORDER BY corrected_at DESC LIMIT 20`).all();
      const studies = db.prepare(`SELECT * FROM emp008_event_studies ORDER BY created_at DESC LIMIT 20`).all();
      const alerts = db.prepare(`SELECT * FROM emp008_alert_delivery_registry ORDER BY created_at DESC LIMIT 30`).all();
      const sourceFailures = db.prepare(`SELECT * FROM emp008_source_failure_registry ORDER BY detected_at DESC LIMIT 25`).all();
      const modelVersions = db.prepare(`SELECT * FROM emp008_model_version_registry ORDER BY created_at DESC LIMIT 15`).all();
      const contracts = db.prepare(`SELECT * FROM emp008_contracts_log ORDER BY receiver_id ASC`).all();
      const reports = db
        .prepare(`SELECT report_id, report_category, title, limitations_json, ai_explanation, report_hash, created_by, created_at FROM emp008_reports ORDER BY created_at DESC LIMIT 20`)
        .all();
      const backups = db.prepare(`SELECT * FROM emp008_backups ORDER BY created_at DESC LIMIT 15`).all();
      const tests = db.prepare(`SELECT * FROM emp008_validation_evidence ORDER BY test_id ASC`).all();
      const settings = db.prepare(`SELECT * FROM emp008_settings ORDER BY key ASC`).all();
      const auditLogs = db.prepare(`SELECT * FROM emp008_audit_logs ORDER BY seq_id DESC LIMIT 50`).all();

      const repositoryCounts: Record<string, number> = {};
      const repoNames = [
        'emp008_economic_calendar',
        'emp008_news_sources',
        'emp008_news_identity',
        'emp008_verified_news_archive',
        'emp008_unconfirmed_news_log',
        'emp008_conflicting_reports',
        'emp008_consensus_snapshots',
        'emp008_actual_vs_forecast',
        'emp008_first_print_archive',
        'emp008_revised_data_archive',
        'emp008_point_in_time_registry',
        'emp008_event_studies',
        'emp008_gold_reactions',
        'emp008_usd_reactions',
        'emp008_yield_reactions',
        'emp008_news_correction_log',
        'emp008_alert_delivery_registry',
        'emp008_model_version_registry',
        'emp008_source_failure_registry',
        'emp008_validation_evidence',
      ];
      for (const tbl of repoNames) {
        repositoryCounts[tbl] = (db.prepare(`SELECT COUNT(*) as c FROM ${tbl}`).get() as { c: number }).c;
      }

      res.json({
        identity: {
          employeeId: 'EMP-008',
          name: 'TITAN NEWS INTELLIGENCE SUPREME',
          role: 'ECONOMIC NEWS INTELLIGENCE ANALYST',
          manager: 'MGR-001',
          market: 'XAUUSD',
          primaryTimeframe: 'M15',
          supportingTimeframes: ['H1', 'H4'],
          modelVersion: EMP008_MODEL_VERSION,
          offlineBuildMode: isOfflineBuildMode(),
          authorityMode: 'ANALYTICAL_AND_EVIDENTIARY_ONLY',
        },
        engines: listEmp008EngineCatalog(),
        repositoryCounts,
        sources,
        calendar,
        indicators,
        newsItems,
        firstPrints,
        revisions,
        consensusSnapshots,
        surprises,
        conflicts,
        corrections,
        studies,
        alerts,
        sourceFailures,
        modelVersions,
        contracts,
        reports,
        backups,
        tests,
        settings,
        auditLogs,
        auditChain: verifyEmp008AuditChain(),
      });
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_EMP008_OVERVIEW', error: err instanceof Error ? err.message : 'Overview error' });
    }
  });

  // 2. Source Adapter Probe
  app.post('/api/emp008/sources/:providerId/probe', requireAuth, async (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const outcome = await probeEmp008SourceAdapter(String(req.params.providerId), req.user!.id, req.user!.role_id);
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_SOURCE_PROBE', error: err instanceof Error ? err.message : 'Source probe error' });
    }
  });

  // 3. Economic Calendar Lifecycle
  app.post('/api/emp008/events/action', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const body = (req.body || {}) as {
        action: 'INGEST' | 'VERIFY_RELEASE' | 'RESCHEDULE' | 'CANCEL' | 'ADD_REVISION';
        eventId?: string;
        eventName?: string;
        country?: string;
        currency?: string;
        indicatorId?: string;
        referencePeriod?: string;
        scheduledAt?: string;
        originalTimezone?: string;
        officialSource?: string;
        importance?: NewsImportanceLevel;
        actual?: number | null;
        consensus?: number | null;
        previous?: number | null;
        revisedPrevious?: number | null;
        rescheduledToIso?: string;
        rescheduleReason?: string;
        unit?: string;
      };
      const out = manageCalendarLifecycleAction(body, req.user!.id, req.user!.role_id);
      res.json({ record: out });
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_CALENDAR_ACTION', error: err instanceof Error ? err.message : 'Calendar action error' });
    }
  });

  // 4. News Verify & Correct
  app.post('/api/emp008/news/verify', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const b = (req.body || {}) as {
        canonicalEventId: string;
        headline: string;
        publisher: string;
        originalPublisher: string;
        originalUrl: string;
        originalSourceId: string;
        publicationTimestamp: string;
        fullContextText: string;
        headlineOnly?: boolean;
        independentConfirmationSources?: string[];
        conflictingClaim?: { source: string; claim: string };
      };
      const out = verifyAndStoreNewsItem(
        {
          ...b,
          independentConfirmationSources: b.independentConfirmationSources || [],
        },
        req.user!.id,
        req.user!.role_id
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_NEWS_VERIFY', error: err instanceof Error ? err.message : 'News verify failed' });
    }
  });

  app.post('/api/emp008/news/correct', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const { newsId, newStatus, correctionNote } = (req.body || {}) as {
        newsId: string;
        newStatus: 'CORRECTED' | 'CANCELLED' | 'VERIFIED';
        correctionNote: string;
      };
      res.json({ item: correctNewsItemVersion(newsId, newStatus, correctionNote, req.user!.id, req.user!.role_id) });
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_NEWS_CORRECT', error: err instanceof Error ? err.message : 'News correction error' });
    }
  });

  // 5. Surprise & Point-in-Time Query
  app.post('/api/emp008/surprise/compute', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const { eventId } = (req.body || {}) as { eventId: string };
      res.json(computeAndSaveEventSurprise(eventId, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_SURPRISE', error: err instanceof Error ? err.message : 'Surprise computation error' });
    }
  });

  app.post('/api/emp008/pit/query', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id) && !canAuditEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator or auditor permission required.' });
        return;
      }
      const { asOfIso, canonicalEventId } = (req.body || {}) as { asOfIso: string; canonicalEventId?: string };
      res.json(queryPointInTimeWorldState(asOfIso, canonicalEventId));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_PIT_QUERY', error: err instanceof Error ? err.message : 'PIT query failed' });
    }
  });

  // 6. XAUUSD Event Studies & Separation-of-Duties Review
  app.post('/api/emp008/event-studies/run', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const { eventId, newsId, interval } = (req.body || {}) as { eventId: string; newsId?: string; interval?: 'M15' | 'H1' | 'H4' };
      const study = runAndPersistXauusdEventStudy({ eventId, newsId, interval }, req.user!.id, req.user!.role_id);
      res.json({ study });
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_EVENT_STUDY', error: err instanceof Error ? err.message : 'Event study error' });
    }
  });

  app.post('/api/emp008/event-studies/:studyId/review', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canAuditEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Independent auditor permission required.' });
        return;
      }
      const { decision } = (req.body || {}) as { decision: 'APPROVED' | 'REJECTED' };
      res.json(reviewEmp008EventStudy(String(req.params.studyId), decision, req.user!.id, req.user!.role_id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Review failed';
      res.status(msg.includes('SELF_APPROVAL') ? 403 : 400).json({ error_code: 'ERR_STUDY_REVIEW', error: msg });
    }
  });

  // 7. Alerts & Peer Contracts
  app.post('/api/emp008/alerts/emit', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const body = (req.body || {}) as {
        eventId: string;
        newsId?: string;
        versionTag?: string;
        reason: string;
        potentialRisk: string;
        requestedAction?: 'CREATE' | 'CANCEL' | 'CORRECTION_ALERT';
      };
      res.json(emitEmp008Alert(body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_ALERT_EMIT', error: err instanceof Error ? err.message : 'Alert emit failed' });
    }
  });

  app.post('/api/emp008/contracts/dispatch', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const { eventId } = (req.body || {}) as { eventId?: string };
      const contracts = dispatchAll15PeerContracts(eventId || 'EVT8-NFP-202602', req.user!.id, req.user!.role_id);
      res.json({ count: contracts.length, contracts });
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_CONTRACTS', error: err instanceof Error ? err.message : 'Contract dispatch failed' });
    }
  });

  // 8. Official Reports (JSON + Formula-Safe CSV + Binary %PDF-1.4)
  app.post('/api/emp008/reports/generate', requireAuth, async (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      const { category } = (req.body || {}) as { category: Emp008ReportCategory };
      const rpt = await generateEmp008Report(category || 'DAILY_ECONOMIC_INTELLIGENCE', req.user!.id, req.user!.role_id);
      res.json(rpt);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_REPORT_GEN', error: err instanceof Error ? err.message : 'Report generation error' });
    }
  });

  app.get('/api/emp008/reports/:reportId/csv', requireAuth, (req: Request, res: Response) => {
    try {
      const safeId = String(req.params.reportId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'report';
      const csv = exportEmp008ReportCsv(String(req.params.reportId));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeId}.csv"`);
      res.send(csv);
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_REPORT_CSV', error: err instanceof Error ? err.message : 'CSV export error' });
    }
  });

  app.get('/api/emp008/reports/:reportId/pdf', requireAuth, (req: Request, res: Response) => {
    try {
      const safeId = String(req.params.reportId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'report';
      const buf = exportEmp008ReportPdf(String(req.params.reportId));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeId}.pdf"`);
      res.send(buf);
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_REPORT_PDF', error: err instanceof Error ? err.message : 'PDF export error' });
    }
  });

  // 9. Backups, Model Versions, Direct Engine Runner & 38-Test Suite
  app.post('/api/emp008/backup/create', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Admin/Operator required.' });
        return;
      }
      res.json(createEncryptedEmp008Backup(req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_BACKUP_CREATE', error: err instanceof Error ? err.message : 'Backup failed' });
    }
  });

  app.post('/api/emp008/backup/:backupId/verify-restore', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id) && !canAuditEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Admin/Operator or Auditor required.' });
        return;
      }
      res.json(verifyEmp008BackupRestore(String(req.params.backupId), req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_BACKUP_RESTORE', error: err instanceof Error ? err.message : 'Verify restore failed' });
    }
  });

  app.post('/api/emp008/model-versions', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator required.' });
        return;
      }
      const { changeReason } = (req.body || {}) as { changeReason: string };
      res.json(registerEmp008ModelVersion(changeReason || 'Analytical baseline update', req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_MODEL_VERSION', error: err instanceof Error ? err.message : 'Model version error' });
    }
  });

  app.post('/api/emp008/settings', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Admin/Operator required.' });
        return;
      }
      const { key, value } = (req.body || {}) as { key: string; value: unknown };
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
      ).run(key, JSON.stringify(value), req.user!.id, now);
      appendEmp008AuditLog(req.user!.id, req.user!.role_id, 'UPDATE_SETTING', 'emp008_settings', key, { value });
      res.json({ ok: true, key, value, updatedAt: now });
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_SETTING', error: err instanceof Error ? err.message : 'Setting update error' });
    }
  });

  app.post('/api/emp008/engines/:engineId/run', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canWriteEmp008(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator permission required.' });
        return;
      }
      res.json(runEmp008EngineById(String(req.params.engineId), (req.body || {}) as Record<string, unknown>));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_ENGINE_RUN', error: err instanceof Error ? err.message : 'Engine execution failed' });
    }
  });

  const TEST_SUITE_TIMEOUT_MS = 20_000;
  let emp008TestSuiteInFlight = false;
  let emp008ActiveRunId: string | null = null;
  let emp008ActiveStartedAt: number | null = null;
  let emp008LastRunOutcome: {
    runId: string;
    status: 'COMPLETED' | 'FAILED';
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    passedCount?: number;
    totalCount?: number;
    error?: string;
  } | null = null;

  app.get('/api/emp008/tests/status', requireAuth, (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user || (!canWriteEmp008(req.user.role_id) && !canAuditEmp008(req.user.role_id))) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Operator or auditor permission required.' });
      return;
    }
    res.status(200).json({
      inFlight: emp008TestSuiteInFlight,
      activeRunId: emp008ActiveRunId,
      activeStartedAt: emp008ActiveStartedAt ? new Date(emp008ActiveStartedAt).toISOString() : null,
      elapsedMs: emp008TestSuiteInFlight && emp008ActiveStartedAt ? Date.now() - emp008ActiveStartedAt : 0,
      timeoutMs: TEST_SUITE_TIMEOUT_MS,
      lastRunOutcome: emp008LastRunOutcome,
    });
  });

  app.post('/api/emp008/tests/run', requireAuth, async (req: Request, res: Response) => {
    const reqStartedAt = Date.now();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    try {
      if (!req.user || !canWriteEmp008(req.user.role_id)) {
        res.status(403).json({
          error_code: 'ERR_RBAC_FORBIDDEN',
          error: 'Operator permission required.',
        });
        return;
      }

      if (emp008TestSuiteInFlight) {
        const elapsedMs = emp008ActiveStartedAt ? Date.now() - emp008ActiveStartedAt : 0;
        const retryAfterSec = Math.max(5, Math.ceil(Math.max(5_000, TEST_SUITE_TIMEOUT_MS - elapsedMs) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(409).json({
          error_code: 'ERR_TEST_SUITE_IN_PROGRESS',
          error: 'A 38-test EMP-008 suite execution is already running. Please wait for it to finish.',
          inFlight: true,
          activeRunId: emp008ActiveRunId,
          elapsedMs,
          retryAfterSeconds: retryAfterSec,
          statusEndpoint: '/api/emp008/tests/status',
        });
        return;
      }

      const runId = `EMP008_RUN_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      emp008TestSuiteInFlight = true;
      emp008ActiveRunId = runId;
      emp008ActiveStartedAt = reqStartedAt;
      let timer: NodeJS.Timeout | undefined;
      const runPromise = runAll38Emp008Tests(req.user.id, req.user.role_id);
      runPromise
        .then((summary) => {
          emp008LastRunOutcome = {
            runId,
            status: 'COMPLETED',
            startedAt: new Date(reqStartedAt).toISOString(),
            finishedAt: new Date().toISOString(),
            durationMs: Date.now() - reqStartedAt,
            passedCount: typeof (summary as { passedCount?: number }).passedCount === 'number'
              ? (summary as { passedCount?: number }).passedCount
              : undefined,
            totalCount: typeof (summary as { totalCount?: number }).totalCount === 'number'
              ? (summary as { totalCount?: number }).totalCount
              : undefined,
          };
        })
        .catch((err) => {
          const msg = redactUrlAndSecrets(err instanceof Error ? err.message : String(err || '38-test runner error')).slice(0, 400);
          emp008LastRunOutcome = {
            runId,
            status: 'FAILED',
            startedAt: new Date(reqStartedAt).toISOString(),
            finishedAt: new Date().toISOString(),
            durationMs: Date.now() - reqStartedAt,
            error: msg,
          };
        })
        .finally(() => {
          if (emp008ActiveRunId === runId) {
            emp008TestSuiteInFlight = false;
            emp008ActiveRunId = null;
            emp008ActiveStartedAt = null;
          }
        });
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`EMP-008 38-test suite exceeded ${TEST_SUITE_TIMEOUT_MS}ms deadline`);
            (err as Error & { code?: string }).code = 'ERR_TEST_SUITE_TIMEOUT';
            reject(err);
          }, TEST_SUITE_TIMEOUT_MS);
          if (typeof timer.unref === 'function') timer.unref();
        });

        const summary = await Promise.race([
          runPromise,
          timeoutPromise,
        ]);

        if (res.headersSent) return;
        res.status(200).json({ ...summary, runId });
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const isTimeout = code === 'ERR_TEST_SUITE_TIMEOUT';
      const rawMessage = err instanceof Error ? err.message : String(err || '38-test runner error');
      const safeMessage = redactUrlAndSecrets(rawMessage).slice(0, 400);
      console.error(
        `[EMP-008] POST /api/emp008/tests/run failed after ${Date.now() - reqStartedAt}ms (actor=${req.user?.id || 'unknown'}):`,
        safeMessage
      );
      if (res.headersSent) return;
      if (isTimeout) {
        res.setHeader('Retry-After', '5');
      }
      res.status(isTimeout ? 504 : 500).json({
        error_code: isTimeout ? 'ERR_TEST_SUITE_TIMEOUT' : 'ERR_TEST_SUITE',
        error: safeMessage,
        durationMs: Date.now() - reqStartedAt,
        inFlightStillActive: isTimeout ? emp008TestSuiteInFlight : false,
        activeRunId: isTimeout ? emp008ActiveRunId : null,
        statusEndpoint: '/api/emp008/tests/status',
      });
    }
  });

  // 10. Strict HTTP 403 Authority Guards (Zero Live Trading / Recommendations / Risk Overrides / Broker Execution)
  const blockedEndpoints = [
    '/api/emp008/execute-order',
    '/api/emp008/recommend-trade',
    '/api/emp008/risk/override',
    '/api/emp008/broker/submit',
  ];
  for (const ep of blockedEndpoints) {
    app.post(ep, requireAuth, (req: Request, res: Response) => {
      try {
        forbidEmp008ProhibitedAction(req.user!.id, req.user!.role_id, ep, (req.body || {}) as Record<string, unknown>);
      } catch (err) {
        res.status(403).json({
          error_code: 'ERR_EMP008_PROHIBITED_AUTHORITY',
          error: err instanceof Error ? err.message : 'Prohibited authority blocked on EMP-008.',
        });
      }
    });
  }
}
