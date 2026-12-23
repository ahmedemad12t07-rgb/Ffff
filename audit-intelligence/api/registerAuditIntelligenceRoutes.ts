import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { Express, Request, Response } from 'express';
import { requireAuth, requireRole } from '../../server/auth.ts';
import { listAuditRunHistory, loadLatestAuditSnapshot } from '../db/auditStore.ts';
import { runInstitutionalAuditScan } from '../scanner/institutionalScanner.ts';
import { deepRedactObject } from '../scanner/secretGuard.ts';
import type { InstitutionalAuditSnapshot, ScanMode } from '../types.ts';

const AUDIT_READ_ROLES = ['SUPER ADMIN', 'CEO', 'AUDITOR', 'RISK OFFICER', 'ANALYST'];
const AUDIT_SCAN_ROLES = ['SUPER ADMIN', 'CEO', 'AUDITOR'];

function csvCell(val: unknown): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function isAuditSnapshotStale(latest: InstitutionalAuditSnapshot): boolean {
  const snapTime = latest.run?.startedAt || '';
  if (!snapTime) return true;
  const opDbPath = path.resolve(process.cwd(), 'data', 'supreme_gold.db');
  if (!fs.existsSync(opDbPath)) return false;

  let ro: Database.Database | null = null;
  try {
    ro = new Database(opDbPath, { readonly: true, fileMustExist: true });
    const queries = [
      `SELECT MAX(last_updated) AS ts FROM agents`,
      `SELECT MAX(executed_at) AS ts FROM emp001_tests`,
      `SELECT MAX(updated_at) AS ts FROM emp001_gates`,
      `SELECT MAX(checked_at) AS ts FROM connectivity_checks`,
    ];
    for (const q of queries) {
      try {
        const row = ro.prepare(q).get() as { ts?: string | null } | undefined;
        if (row?.ts && row.ts > snapTime) {
          return true;
        }
      } catch {
        // Ignore if table not present yet
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    try {
      ro?.close();
    } catch {
      // ignore close error
    }
  }
}

function getOrInitializeSnapshot(): InstitutionalAuditSnapshot {
  const latest = loadLatestAuditSnapshot();
  if (latest && !isAuditSnapshotStale(latest)) return latest;
  return runInstitutionalAuditScan('QUICK');
}

export function registerAuditIntelligenceRoutes(app: Express): void {
  // 1. Executive Overview & Latest Snapshot KPIs
  app.get('/api/audit-intelligence/overview', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      const snap = getOrInitializeSnapshot();
      res.json(
        deepRedactObject({
          run: snap.run,
          protectionIntegrity: snap.protectionIntegrity,
          unaccessibleSystems: snap.unaccessibleSystems,
          selfAuditSummary: {
            readOnlyOnOperationalDb: snap.selfAudit.readOnlyOnOperationalDb,
            externalAiCallsUsed: snap.selfAudit.externalAiCallsUsed,
            missingFunctionsCount: snap.selfAudit.missingFunctions.length,
            protectionIntegrityStatus: snap.selfAudit.protectionIntegrityStatus,
          },
        })
      );
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة ملخص الفحص المؤسسي.' });
    }
  });

  // 2. Trigger Real Read-Only Audit Scan (QUICK incremental or FULL)
  app.post('/api/audit-intelligence/scan', requireAuth, requireRole(AUDIT_SCAN_ROLES), (req: Request, res: Response) => {
    try {
      const rawMode = String(req.body?.mode || 'QUICK').toUpperCase();
      const mode: ScanMode = rawMode === 'FULL' ? 'FULL' : 'QUICK';
      const snap = runInstitutionalAuditScan(mode);
      res.status(200).json(deepRedactObject(snap));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ الفحص المؤسسي القرائي.' });
    }
  });

  // 3. Entities List (EMP / MGR / CEO / PROTECTED_SYSTEM / INFRASTRUCTURE / SELF_AUDIT)
  app.get('/api/audit-intelligence/entities', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    const tierFilter = typeof req.query.tier === 'string' ? req.query.tier.toUpperCase() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const q = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const items = snap.entities.filter((e) => {
      if (tierFilter && tierFilter !== 'ALL' && e.tier !== tierFilter) return false;
      if (statusFilter && statusFilter !== 'ALL' && e.overallStatus !== statusFilter) return false;
      if (q) {
        const hay = `${e.entityId} ${e.nameAr} ${e.nameEn} ${e.roleTitle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    res.json(deepRedactObject({ runId: snap.run.runId, count: items.length, entities: items }));
  });

  // 4. Single Entity Full Dossier
  app.get('/api/audit-intelligence/entities/:id', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    const targetId = String(req.params.id || '').trim().toUpperCase();
    const entity = snap.entities.find((e) => e.entityId.toUpperCase() === targetId);
    if (!entity) {
      res.status(404).json({ error: `الجهة (${targetId}) غير موجودة في نتائج الفحص.` });
      return;
    }
    const relatedRequirements = snap.requirements.filter(
      (r) => r.beneficiaries.includes(entity.entityId) || r.primaryEntityId === entity.entityId
    );
    const relatedEngineering = snap.engineeringReports.filter((r) => r.entityId === entity.entityId);
    const relatedRootCauses = snap.rootCauses.filter(
      (rc) =>
        rc.affectedEmployees.includes(entity.entityId) ||
        rc.affectedDirectors.includes(entity.entityId) ||
        (entity.entityId === 'CEO-001' && Boolean(rc.ceoImpactAr))
    );
    res.json(deepRedactObject({ entity, relatedRequirements, relatedEngineering, relatedRootCauses }));
  });

  // 5. MY REQUIRED ACTIONS (Deduplicated Personal Requirements — ZERO Secret Values)
  app.get('/api/audit-intelligence/my-actions', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    const includeExternal = req.query.includeExternal !== 'false';
    const items = snap.requirements.filter((r) => {
      if (r.registryState === 'NOT_REQUIRED' || r.registryState === 'RESOLVED_VERIFIED') return false;
      if (r.category === 'A_USER_ACTION_REQUIRED') return true;
      if (includeExternal && (r.category === 'C_EXTERNAL_SERVICE_REQUIRED' || r.category === 'D_CONFIGURATION_REQUIRED')) {
        return true;
      }
      return false;
    });
    const priorityOrder: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
    items.sort((a, b) => (priorityOrder[a.priority] ?? 9) - (priorityOrder[b.priority] ?? 9) || a.taskId.localeCompare(b.taskId));
    res.json(
      deepRedactObject({
        runId: snap.run.runId,
        count: items.length,
        userActionOnlyCount: items.filter((i) => i.category === 'A_USER_ACTION_REQUIRED').length,
        items,
      })
    );
  });

  // 6. Detailed Engineering Reports (Category B)
  app.get('/api/audit-intelligence/engineering-reports', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    res.json(deepRedactObject({ runId: snap.run.runId, count: snap.engineeringReports.length, reports: snap.engineeringReports }));
  });

  // 7. Root Causes & Dependency Graph
  app.get('/api/audit-intelligence/root-causes', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    res.json(
      deepRedactObject({
        runId: snap.run.runId,
        rootCauses: snap.rootCauses,
        dependencyEdges: snap.dependencyEdges,
      })
    );
  });

  // 8. Persistent Task & Requirements Registry (Categories A–F)
  app.get('/api/audit-intelligence/tasks', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    const category = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : '';
    const priority = typeof req.query.priority === 'string' ? req.query.priority.toUpperCase() : '';
    const entityId = typeof req.query.entityId === 'string' ? req.query.entityId.trim().toUpperCase() : '';

    const items = snap.requirements.filter((r) => {
      if (category && category !== 'ALL' && r.category !== category) return false;
      if (priority && priority !== 'ALL' && r.priority !== priority) return false;
      if (entityId && entityId !== 'ALL' && !r.beneficiaries.includes(entityId) && r.primaryEntityId !== entityId) return false;
      return true;
    });
    res.json(deepRedactObject({ runId: snap.run.runId, count: items.length, tasks: items }));
  });

  // 9. Self-Audit Report of the Audit Center Itself
  app.get('/api/audit-intelligence/self-audit', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    res.json(deepRedactObject({ runId: snap.run.runId, selfAudit: snap.selfAudit, protectionIntegrity: snap.protectionIntegrity }));
  });

  // 10. Scan History & Cache Efficiency
  app.get('/api/audit-intelligence/history', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    res.json(deepRedactObject({ history: listAuditRunHistory(limit) }));
  });

  // 11. Safe Secret-Redacted Export (JSON or CSV)
  app.get('/api/audit-intelligence/export', requireAuth, requireRole(AUDIT_SCAN_ROLES), (req: Request, res: Response) => {
    const snap = getOrInitializeSnapshot();
    const format = String(req.query.format || 'json').toLowerCase();
    if (format === 'csv') {
      const header = ['TaskId', 'Category', 'Priority', 'Status', 'RegistryState', 'Title', 'EnvVar', 'Beneficiaries', 'FirstDiscovered', 'LastVerified']
        .map(csvCell)
        .join(',');
      const rows = deepRedactObject(snap.requirements).map((r) =>
        [
          r.taskId,
          r.category,
          r.priority,
          r.status,
          r.registryState,
          r.titleAr,
          r.envVarName || '',
          r.beneficiaries.join('|'),
          r.firstDiscoveredAt,
          r.lastVerifiedAt,
        ]
          .map(csvCell)
          .join(',')
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="audit-intelligence-${snap.run.runId}.csv"`);
      res.send([header, ...rows].join('\n'));
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit-intelligence-${snap.run.runId}.json"`);
    res.json(deepRedactObject(snap));
  });
}
