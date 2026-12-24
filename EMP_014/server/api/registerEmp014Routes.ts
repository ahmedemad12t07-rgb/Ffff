/**
 * EMP-014 – Versioned Express REST API (`/api/v1/emp014/*`)
 * Enforces RBAC, Zod validation, hash-chained audit logging, and verified-record Gemini explainer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { requireAuth } from '../../../server/auth.ts';
import { generateInstitutionalGeminiContent, getConfiguredGeminiApiKey } from '../../../server/engines/geminiEngine.ts';
import { createBoundedRateLimiter } from '../../../server/security/boundedRateLimiter.ts';
import { EMP014_IDENTITY, OFFICIAL_18_AUDIT_ENGINES, OFFICIAL_9_REPORTS, OFFICIAL_21_UI_PAGES, OFFICIAL_18_TEST_FIXTURES } from '../../config/constants.ts';
import { AuditTaskCreateSchema, AuditClaimCreateSchema, EvidenceUploadSchema, FindingCreateSchema, FindingStatusUpdateSchema, ReportGenerateSchema, GeminiExplainSchema } from '../../schemas/index.ts';
import type { AuditTaskRecord, AuditClaimRecord, EvidenceRecord, AuditFindingRecord, AuditReportRecord } from '../../types/index.ts';
import { runAll18Emp014Engines } from '../../modules/registry.ts';
import { collectEmp014LiveAuditInputs } from '../../modules/liveContextLoader.ts';
import {
  appendEmp014AuditEvent,
  deleteAuditFinding,
  ensureEmp014Database,
  listAuditClaims,
  listAuditFindings,
  listAuditTasks,
  listEvidenceRecords,
  listIntegrationStatuses,
  listAuditReports,
  saveAuditClaim,
  saveAuditFinding,
  saveAuditTask,
  saveEvidenceRecord,
  verifyEmp014AuditChain,
} from '../../repositories/sqliteEmp014Repo.ts';
import { hasEmp014Permission, mapRawRoleToEmp014Role, type Emp014Permission } from '../../security/rbac.ts';
import { generateOfficialEmp014Report } from '../../reports/index.ts';
import { executeEmp014AcceptanceSuite } from '../../services/acceptanceSuite.ts';

const emp014RateLimiter = createBoundedRateLimiter({ windowMs: 60_000, maxEntries: 2000 });
function allowRate(actorId: string, maxPerMin = 150): boolean {
  return emp014RateLimiter.allow(actorId, maxPerMin);
}

function getActor(req: Request) {
  const rawRole = req.user?.role_id || 'VIEWER';
  return {
    actorId: req.user?.id || 'UNKNOWN',
    rawRole,
    mappedRole: mapRawRoleToEmp014Role(rawRole),
  };
}

function checkPerm(req: Request, res: Response, perm: Emp014Permission): boolean {
  const actor = getActor(req);
  if (!allowRate(actor.actorId)) {
    res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'Rate limit exceeded for EMP-014.' });
    return false;
  }
  if (!hasEmp014Permission(actor.rawRole, perm)) {
    appendEmp014AuditEvent({
      actorId: actor.actorId,
      action: `DENIED_${perm}`,
      targetType: 'RBAC',
      targetId: req.path,
    });
    res.status(403).json({
      error_code: 'ERR_RBAC_FORBIDDEN',
      error: `Role '${actor.mappedRole}' lacks required EMP-014 permission '${perm}'.`,
    });
    return false;
  }
  return true;
}

export function registerEmp014Routes(app: Express): void {
  ensureEmp014Database();

  app.get('/api/v1/emp014/health', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_AUDIT')) return;
    const actor = getActor(req);
    const chain = verifyEmp014AuditChain();
    res.json({
      status: 'OK',
      identity: EMP014_IDENTITY,
      actor,
      auditChain: chain,
      enginesCount: OFFICIAL_18_AUDIT_ENGINES.length,
      reportsCount: OFFICIAL_9_REPORTS.length,
      uiPagesCount: OFFICIAL_21_UI_PAGES.length,
      fixturesCount: OFFICIAL_18_TEST_FIXTURES.length,
      geminiConfigured: Boolean(getConfiguredGeminiApiKey()),
    });
  });

  app.get('/api/v1/emp014/overview', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_AUDIT')) return;
    const actor = getActor(req);
    const tasks = listAuditTasks();
    const claims = listAuditClaims();
    const evidence = listEvidenceRecords();
    const findings = listAuditFindings();
    const reports = listAuditReports();
    const integrations = listIntegrationStatuses();
    const auditChain = verifyEmp014AuditChain();

    const sweep = runAll18Emp014Engines(
      collectEmp014LiveAuditInputs({
        evidenceList: evidence,
        claims,
        findings,
      })
    );

    res.json({
      identity: EMP014_IDENTITY,
      actor,
      sweep,
      tasks,
      claims,
      evidence,
      findings,
      reports,
      integrations,
      auditChain,
      catalogs: {
        engines: OFFICIAL_18_AUDIT_ENGINES,
        reports: OFFICIAL_9_REPORTS,
        pages: OFFICIAL_21_UI_PAGES,
        tests: OFFICIAL_18_TEST_FIXTURES,
      },
    });
  });

  app.post('/api/v1/emp014/tasks', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'CREATE_AUDIT_TASK')) return;
    const actor = getActor(req);
    const parsed = AuditTaskCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    const task: AuditTaskRecord = {
      taskId: d.taskId || `TSK14_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      targetUnit: d.targetUnit,
      auditScope: d.auditScope,
      objective: d.objective,
      status: 'IN_PROGRESS',
      ownerUid: actor.actorId,
      createdAt: now,
      updatedAt: now,
    };
    saveAuditTask(task);
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'CREATE_AUDIT_TASK', targetType: 'TASK', targetId: task.taskId });
    res.status(201).json({ task });
  });

  app.post('/api/v1/emp014/claims', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'REGISTER_CLAIM')) return;
    const actor = getActor(req);
    const parsed = AuditClaimCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    const claim: AuditClaimRecord = {
      claimId: `CLM14_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      taskId: d.taskId,
      claimText: d.claimText,
      sourceType: d.sourceType,
      assertedBy: d.assertedBy,
      reliabilityClass: d.reliabilityClass,
      status: 'PENDING_REVIEW',
      ownerUid: actor.actorId,
      createdAt: now,
      updatedAt: now,
    };
    saveAuditClaim(claim);
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'REGISTER_CLAIM', targetType: 'CLAIM', targetId: claim.claimId });
    res.status(201).json({ claim });
  });

  app.post('/api/v1/emp014/evidence/upload', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'UPLOAD_EVIDENCE')) return;
    const actor = getActor(req);
    const parsed = EvidenceUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const d = parsed.data;
    let decoded: Buffer;
    try {
      decoded = Buffer.from(d.fileContentBase64, 'base64');
    } catch {
      res.status(400).json({ error_code: 'ERR_INVALID_BASE64', error: 'Evidence file content is not valid base64.' });
      return;
    }
    if (decoded.length === 0 || decoded.length > 5 * 1024 * 1024) {
      res.status(400).json({ error_code: 'ERR_INVALID_FILE_SIZE', error: 'Evidence file must be between 1 byte and 5 MB.' });
      return;
    }
    const fileHash = crypto.createHash('sha256').update(decoded).digest('hex');
    const evidenceId = `EVD14_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const vaultRoot = path.resolve(process.cwd(), 'data', 'emp014_evidence');
    fs.mkdirSync(vaultRoot, { recursive: true });
    const safeFileName = `${evidenceId}_${fileHash.slice(0, 12)}.bin`;
    const resolvedTarget = path.resolve(vaultRoot, safeFileName);
    if (!resolvedTarget.startsWith(vaultRoot + path.sep)) {
      res.status(400).json({ error_code: 'ERR_INVALID_PATH', error: 'Invalid evidence storage path.' });
      return;
    }
    fs.writeFileSync(resolvedTarget, decoded);
    const persistedBytes = fs.readFileSync(resolvedTarget);
    const verifiedHash = crypto.createHash('sha256').update(persistedBytes).digest('hex');
    if (verifiedHash !== fileHash) {
      try { fs.unlinkSync(resolvedTarget); } catch { /* ignore */ }
      res.status(500).json({ error_code: 'ERR_EVIDENCE_INTEGRITY', error: 'Stored evidence failed SHA-256 verification.' });
      return;
    }
    const now = new Date().toISOString();
    const evidence: EvidenceRecord = {
      evidenceId,
      taskId: d.taskId,
      claimId: d.claimId,
      fileName: path.basename(d.fileName),
      fileSize: decoded.length,
      mimeType: d.mimeType,
      reliabilityClass: d.reliabilityClass,
      fileHashSha256: verifiedHash,
      storageUri: `local-vault://emp014_evidence/${safeFileName}`,
      ownerUid: actor.actorId,
      createdAt: now,
    };
    saveEvidenceRecord(evidence);
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'UPLOAD_EVIDENCE', targetType: 'EVIDENCE', targetId: evidence.evidenceId });
    res.status(201).json({ evidence });
  });

  app.post('/api/v1/emp014/findings', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'CREATE_FINDING')) return;
    const actor = getActor(req);
    const parsed = FindingCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    const finding: AuditFindingRecord = {
      findingId: `FND14_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      taskId: d.taskId,
      unitId: d.unitId,
      title: d.title,
      description: d.description,
      severity: d.severity,
      status: 'OPEN',
      correctiveAction: d.correctiveAction,
      deadline: d.deadline,
      ownerUid: actor.actorId,
      createdAt: now,
      updatedAt: now,
    };
    saveAuditFinding(finding);
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'CREATE_FINDING', targetType: 'FINDING', targetId: finding.findingId });
    res.status(201).json({ finding });
  });

  app.post('/api/v1/emp014/findings/:findingId/status', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'UPDATE_FINDING_STATUS')) return;
    const actor = getActor(req);
    const findings = listAuditFindings();
    const target = findings.find((f) => f.findingId === req.params.findingId);
    if (!target) {
      res.status(404).json({ error_code: 'ERR_FINDING_NOT_FOUND', error: 'Finding not found.' });
      return;
    }
    const parsed = FindingStatusUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const updated = {
      ...target,
      status: parsed.data.status,
      updatedAt: new Date().toISOString(),
    };
    saveAuditFinding(updated);
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'UPDATE_FINDING_STATUS', targetType: 'FINDING', targetId: target.findingId });
    res.json({ finding: updated });
  });

  app.delete('/api/v1/emp014/findings/:findingId', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'DELETE_FINDING')) return;
    const actor = getActor(req);
    deleteAuditFinding(req.params.findingId);
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'DELETE_FINDING', targetType: 'FINDING', targetId: req.params.findingId });
    res.json({ deleted: true });
  });

  app.post('/api/v1/emp014/reports/generate', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'GENERATE_REPORT')) return;
    const actor = getActor(req);
    const parsed = ReportGenerateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const report = generateOfficialEmp014Report({
      reportType: parsed.data.reportType,
      generatedBy: `${actor.actorId} (${actor.mappedRole})`,
    });
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'GENERATE_REPORT', targetType: 'REPORT', targetId: report.reportId });
    res.status(201).json({ report });
  });

  app.post('/api/v1/emp014/tests/run', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'RUN_ENGINES')) return;
    const actor = getActor(req);
    const testRun = await executeEmp014AcceptanceSuite();
    appendEmp014AuditEvent({ actorId: actor.actorId, action: 'RUN_18_TEST_FIXTURES', targetType: 'TEST_LAB', targetId: 'FIXTURES' });
    res.json({ testRun });
  });

  app.post('/api/v1/emp014/explain', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_AUDIT')) return;
    const parsed = GeminiExplainSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message });
      return;
    }
    const prompt = `Explain institutional independent audit context for EMP-014: ${parsed.data.question}`;
    const resGen = await generateInstitutionalGeminiContent({
      contents: prompt,
      useThinkingConfig: false,
      respectOfflineMode: true,
    });
    if (resGen.offlineBlocked) {
      res.json({
        configured: false,
        offlineBlocked: true,
        explanation: 'OFFLINE_BUILD_MODE = true: Outbound Gemini API explanation paused. All 18 audit engines operate deterministically without AI text generation.',
      });
      return;
    }
    if (!resGen.configured) {
      res.json({
        configured: false,
        explanation: 'GEMINI_API_KEY is not configured on the server. All 18 audit engines operate deterministically without AI text generation.',
      });
      return;
    }
    if (resGen.ok) {
      res.json({
        configured: true,
        model: resGen.model,
        fallbackUsed: resGen.fallbackUsed,
        explanation: resGen.text || '',
      });
      return;
    }
    res.status(502).json({ error_code: 'ERR_GEMINI', error: resGen.error || 'Gemini error' });
  });
}
