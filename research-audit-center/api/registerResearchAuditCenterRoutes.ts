import type { Express, Request, Response, NextFunction } from 'express';
import { requireAuth, requireRole } from '../../server/auth.ts';
import { redactSensitiveAuditData } from '../db/readOnlyReader.ts';
import { runInstitutionalResearchAudit } from '../engine/researchAuditEngine.ts';
import type { InstitutionalResearchAuditReport } from '../types.ts';

const AUDIT_READ_ROLES = ['SUPER ADMIN', 'CEO', 'AUDITOR', 'RISK OFFICER', 'ANALYST'];

function sendJson(res: Response, payload: unknown): void {
  res.setHeader('X-Research-Audit-Mode', 'STRICT_READ_ONLY');
  res.json(redactSensitiveAuditData(payload));
}

function csvCell(val: unknown): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function getFreshReport(): InstitutionalResearchAuditReport {
  return runInstitutionalResearchAudit();
}

export function registerResearchAuditCenterRoutes(app: Express): void {
  // Enforce strict GET-only contract on the entire /api/research-audit-center namespace
  app.use('/api/research-audit-center', (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      res.status(405).json({
        error: 'Method not allowed: SUPREME INSTITUTIONAL RESEARCH AUDIT CENTER is strictly READ-ONLY.',
        code: 'READ_ONLY_AUDIT_CENTER',
        method: req.method,
      });
      return;
    }
    next();
  });

  // 1. Overview
  app.get('/api/research-audit-center/overview', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      sendJson(res, {
        generatedAt: report.generatedAt,
        auditCenterName: report.auditCenterName,
        auditMode: report.auditMode,
        databasePathLabel: report.databasePathLabel,
        databaseAccessible: report.databaseAccessible,
        readOnlyEnforced: report.readOnlyEnforced,
        externalDatabaseStatus: report.externalDatabaseStatus,
        totalTablesDiscovered: report.totalTablesDiscovered,
        finalClassification: report.finalClassification,
        finalClassificationReasonAr: report.finalClassificationReasonAr,
        executiveAssessmentAr: report.executiveAssessmentAr,
        coverage: report.coverage,
        overallCompleteness: report.overallCompleteness,
        managersCompleteness: report.managersCompleteness,
        employeesCompleteness: report.employeesCompleteness,
        enginesCompleteness: report.enginesCompleteness,
        evidenceStatusBuckets: report.evidenceStatusBuckets,
        readOnlyGuarantees: report.readOnlyGuarantees,
        knownLimitationsAr: report.knownLimitationsAr,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة ملخص مركز تدقيق الأبحاث.' });
    }
  });

  // 2. Full Report
  app.get('/api/research-audit-center/full', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      sendJson(res, getFreshReport());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ التدقيق البحثي القرائي.' });
    }
  });

  // 3. Minds list (optional ?category=MANAGER|EMPLOYEE|EXECUTIVE)
  app.get('/api/research-audit-center/minds', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      const category = String(req.query.category || '').toUpperCase().trim();
      const minds =
        category === 'MANAGER' || category === 'EMPLOYEE' || category === 'EXECUTIVE'
          ? report.minds.filter((m) => m.category === category)
          : report.minds;
      sendJson(res, {
        generatedAt: report.generatedAt,
        count: minds.length,
        minds,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة تدقيق العقول.' });
    }
  });

  // 4. Single mind detail
  app.get('/api/research-audit-center/minds/:id', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim().toUpperCase();
      if (!/^[A-Z0-9_-]{3,24}$/.test(id)) {
        res.status(400).json({ error: 'Invalid mind identifier.' });
        return;
      }
      const report = getFreshReport();
      const mind = report.minds.find((m) => m.id.toUpperCase() === id || m.code.toUpperCase() === id);
      if (!mind) {
        res.status(404).json({ error: 'Mind not found in institutional registry.' });
        return;
      }
      sendJson(res, { generatedAt: report.generatedAt, mind });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة تفاصيل تدقيق العقل.' });
    }
  });

  // 5. Research engines
  app.get('/api/research-audit-center/engines', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      sendJson(res, {
        generatedAt: report.generatedAt,
        completeness: report.enginesCompleteness,
        engines: report.engines,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة تدقيق المحركات البحثية.' });
    }
  });

  // 6. Data and source validation
  app.get('/api/research-audit-center/data-validation', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      sendJson(res, {
        generatedAt: report.generatedAt,
        dataValidation: report.dataValidation,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة تدقيق جودة البيانات.' });
    }
  });

  // 7. Specialized audits (QUANTITATIVE, MACHINE_LEARNING, AUTONOMOUS_LEARNING, MACROECONOMIC)
  app.get('/api/research-audit-center/specialized-audits', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      sendJson(res, {
        generatedAt: report.generatedAt,
        specializedAudits: report.specializedAudits,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة التدقيقات التخصصية.' });
    }
  });

  // 8. Evidence register
  app.get('/api/research-audit-center/evidence', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      const clsFilter = String(req.query.classification || '').toUpperCase().trim();
      const entityFilter = String(req.query.entityId || '').toUpperCase().trim();
      const items = report.evidenceRegister.filter((e) => {
        if (clsFilter && e.classification.toUpperCase() !== clsFilter) return false;
        if (entityFilter && e.entityId.toUpperCase() !== entityFilter) return false;
        return true;
      });
      sendJson(res, {
        generatedAt: report.generatedAt,
        total: report.evidenceRegister.length,
        filteredCount: items.length,
        buckets: report.evidenceStatusBuckets,
        evidence: items,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة سجل الأدلة.' });
    }
  });

  // 9. Gaps register
  app.get('/api/research-audit-center/gaps', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      const clsFilter = String(req.query.classification || '').toUpperCase().trim();
      const items = clsFilter
        ? report.gapsRegister.filter((e) => e.classification.toUpperCase() === clsFilter)
        : report.gapsRegister;
      sendJson(res, {
        generatedAt: report.generatedAt,
        totalGaps: report.gapsRegister.length,
        filteredCount: items.length,
        gaps: items,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة سجل الفجوات البحثية.' });
    }
  });

  // 10. Completeness matrix
  app.get('/api/research-audit-center/matrix', requireAuth, requireRole(AUDIT_READ_ROLES), (_req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      sendJson(res, {
        generatedAt: report.generatedAt,
        overallCompleteness: report.overallCompleteness,
        dimensionMatrix: report.dimensionMatrix,
        mindMatrix: report.minds.map((m) => ({
          id: m.id,
          nameAr: m.nameAr,
          category: m.category,
          completeness: m.completeness,
          dimensions: m.dimensionCompleteness,
          maturityBreakdown: m.maturityBreakdown,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة مصفوفة الاكتمال البحثي.' });
    }
  });

  // 11. Final Institutional Research Report (JSON or CSV export via ?format=csv)
  app.get('/api/research-audit-center/report', requireAuth, requireRole(AUDIT_READ_ROLES), (req: Request, res: Response) => {
    try {
      const report = getFreshReport();
      const format = String(req.query.format || 'json').toLowerCase().trim();
      if (format === 'csv') {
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
        const lines = [
          headers.map(csvCell).join(','),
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
              .map(csvCell)
              .join(',')
          ),
        ];
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="supreme-research-audit-report.csv"');
        res.setHeader('X-Research-Audit-Mode', 'STRICT_READ_ONLY');
        res.send('\uFEFF' + lines.join('\r\n'));
        return;
      }
      sendJson(res, report);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر إصدار التقرير البحثي النهائي.' });
    }
  });
}
