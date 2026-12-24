/**
 * EMP-009 – TITAN GOLD MACROECONOMIC INTELLIGENCE (Version 3.0)
 * Express REST API Routes (RBAC + Zod Validation + Rate Limiting + Strict HTTP 403 Authority Boundaries)
 */
import type { Express, Request, Response } from 'express';
import { getUserPermissions, requireAuth } from '../../../server/auth.ts';
import { isOfflineBuildMode } from '../../../server/offlineMode.ts';
import { createBoundedRateLimiter } from '../../../server/security/boundedRateLimiter.ts';
import { EMP009_IDENTITY, type Emp009EngineId } from '../core/types.ts';
import { runUnifiedEmp009RepairTestsAndGates, submitIndependentReviewDecision } from '../core/acceptanceRunner.ts';
import { appendEmp009Audit, db, ensureEmp009Database, verifyEmp009AuditChain } from '../database/db.ts';
import { ingestPublicLiveObservations, listEmp009Adapters, probeEmp009Adapter, updateAdminSourceConfig } from '../adapters/macroAdapters.ts';
import { EMP009_ENGINE_CATALOG, listEmp009EngineCatalog, runAll20Emp009Engines, runEmp009EngineById } from '../engines/index.ts';
import { computeAndPersistSurprise } from '../engines/engine-016/index.ts';
import { computeAndPersistMacroRegime } from '../engines/engine-017/index.ts';
import { buildAll11Scenarios } from '../engines/engine-018/index.ts';
import { runAndPersistTransmissionStudy } from '../engines/engine-019/index.ts';
import { createEngineContext } from '../engines/engineHelpers.ts';
import { dispatchEmp009PeerContracts } from '../integrations/contracts.ts';
import { getEmp009MonitoringSnapshot, logEmp009Operation } from '../monitoring/opsMonitor.ts';
import { reconstructPointInTimeWorld } from '../point-in-time/pitEngine.ts';
import { generateEmp009InstitutionalReport, renderEmp009ReportPdf, type InstitutionalMacroReportPayload } from '../reporting/reportService.ts';
import { runAndPersistResearchExperiment } from '../research/quantitativeLab.ts';
import { recordPreReleaseConsensus } from '../validation/consensusGovernance.ts';
import { pitQuerySchema } from '../validation/schemas.ts';
import { appendObservationRevision, ingestMacroObservation, listVintagesForIndicator } from '../vintages/vintageStore.ts';

const OPERATOR_ROLES = ['SUPER ADMIN', 'SYSTEM_ADMIN', 'CEO', 'MGR-001', 'EMP-009', 'EMPLOYEE_009', 'DIRECTOR'];
const ADMIN_ROLES = ['SUPER ADMIN', 'SYSTEM_ADMIN', 'INSTITUTION_ADMIN', 'CEO'];
const AUDITOR_ROLES = ['SUPER ADMIN', 'SYSTEM_ADMIN', 'AUDITOR', 'MGR-004'];

function canOperateEmp009(roleId: string): boolean {
  return OPERATOR_ROLES.includes(roleId.toUpperCase()) || getUserPermissions(roleId).includes('manage_strategies');
}

function canAdminEmp009(roleId: string): boolean {
  return ADMIN_ROLES.includes(roleId.toUpperCase());
}

function canAuditEmp009(roleId: string): boolean {
  return AUDITOR_ROLES.includes(roleId.toUpperCase()) || getUserPermissions(roleId).includes('audit_system');
}

// Simple per-user sliding window rate limiter for heavy compute/probe actions
const emp009RateLimiter = createBoundedRateLimiter({ windowMs: 60_000, maxEntries: 1500 });
function checkRateLimit(actorId: string, maxPerMinute = 45): boolean {
  return emp009RateLimiter.allow(actorId, maxPerMinute);
}

export function registerEmp009Routes(app: Express): void {
  // 1. Master Overview Bundle (Powers all 28 institutional dashboard views)
  app.get('/api/emp009/overview', requireAuth, (req: Request, res: Response) => {
    try {
      ensureEmp009Database();
      const asOfIso = typeof req.query.asOfIso === 'string' && req.query.asOfIso.length >= 10
        ? req.query.asOfIso
        : new Date().toISOString();

      const ctx = createEngineContext(asOfIso);
      const engines = runAll20Emp009Engines(asOfIso);
      const scenarios = buildAll11Scenarios(ctx, true);
      const adapters = listEmp009Adapters();
      const chain = verifyEmp009AuditChain();
      const monitoring = getEmp009MonitoringSnapshot();

      const indicators = db.prepare(`SELECT * FROM emp009_indicators ORDER BY engine_id ASC, indicator_id ASC`).all();
      const observations = db.prepare(`SELECT * FROM emp009_macro_observations ORDER BY availability_timestamp DESC LIMIT 60`).all();
      const vintages = listVintagesForIndicator();
      const consensusSnapshots = db.prepare(`SELECT * FROM emp009_consensus_snapshots ORDER BY captured_at_iso DESC LIMIT 30`).all();
      const economicEvents = db.prepare(`SELECT * FROM emp009_economic_events ORDER BY scheduled_release_at DESC LIMIT 30`).all();
      const surprises = db.prepare(`SELECT * FROM emp009_surprise_results ORDER BY created_at DESC LIMIT 30`).all();
      const regimes = db.prepare(`SELECT * FROM emp009_regime_records ORDER BY created_at DESC LIMIT 20`).all();
      const transmissionStudies = db.prepare(`SELECT * FROM emp009_transmission_studies ORDER BY created_at DESC LIMIT 20`).all();
      const researchExperiments = db.prepare(`SELECT * FROM emp009_research_experiments ORDER BY created_at DESC LIMIT 25`).all();
      const testRegistry = db.prepare(`SELECT * FROM emp009_test_registry ORDER BY suite_group DESC, test_id ASC`).all();
      const testExecutions = db.prepare(`SELECT * FROM emp009_test_executions ORDER BY created_at DESC LIMIT 30`).all();
      const acceptanceGates = db.prepare(`SELECT * FROM emp009_acceptance_gates ORDER BY gate_number ASC`).all();
      const auditEvidence = db.prepare(`SELECT * FROM emp009_audit_evidence ORDER BY seq_id DESC LIMIT 50`).all();
      const reports = db
        .prepare(`SELECT report_id, report_type, instrument, model_version, as_of_iso, is_demo, report_hash, created_by, created_at FROM emp009_reports ORDER BY created_at DESC LIMIT 20`)
        .all();
      const integrationMessages = db.prepare(`SELECT * FROM emp009_integration_messages ORDER BY created_at DESC LIMIT 30`).all();
      const systemVersions = db.prepare(`SELECT * FROM emp009_system_versions ORDER BY created_at DESC LIMIT 10`).all();

      const collectionCounts: Record<string, number> = {};
      const tableNames = [
        'emp009_sources',
        'emp009_source_retrieval_logs',
        'emp009_indicators',
        'emp009_macro_observations',
        'emp009_data_vintages',
        'emp009_consensus_snapshots',
        'emp009_economic_events',
        'emp009_surprise_results',
        'emp009_regime_records',
        'emp009_scenario_records',
        'emp009_transmission_studies',
        'emp009_research_experiments',
        'emp009_test_registry',
        'emp009_test_executions',
        'emp009_audit_evidence',
        'emp009_reports',
        'emp009_integration_messages',
        'emp009_system_versions',
      ];
      for (const tbl of tableNames) {
        collectionCounts[tbl] = (db.prepare(`SELECT COUNT(*) as c FROM ${tbl}`).get() as { c: number }).c;
      }

      res.json({
        identity: EMP009_IDENTITY,
        offlineBuildMode: isOfflineBuildMode(),
        asOfIso,
        exactEngineCount: EMP009_ENGINE_CATALOG.length,
        engines,
        scenarios,
        adapters,
        pitSummary: {
          visibleRecords: ctx.pit.records.length,
          futureHiddenCount: ctx.pit.futureHiddenCount,
          demoDataIncluded: ctx.pit.demoDataIncluded,
        },
        indicators,
        observations,
        vintages,
        consensusSnapshots,
        economicEvents,
        surprises,
        regimes,
        transmissionStudies,
        researchExperiments,
        testRegistry,
        testExecutions,
        acceptanceGates,
        auditEvidence,
        auditChain: chain,
        reports,
        integrationMessages,
        systemVersions,
        monitoring,
        collectionCounts,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load EMP-009 overview' });
    }
  });

  // 2. Engine Catalog & Single Engine Runner
  app.get('/api/emp009/engines', requireAuth, (_req: Request, res: Response) => {
    res.json({ exactEngineCount: EMP009_ENGINE_CATALOG.length, engines: listEmp009EngineCatalog() });
  });

  app.post('/api/emp009/engines/:engineId/run', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Insufficient role permissions for engine execution.' });
        return;
      }
      const engineId = String(req.params.engineId) as Emp009EngineId;
      const asOfIso = typeof req.body?.asOfIso === 'string' ? req.body.asOfIso : undefined;
      const result = runEmp009EngineById(engineId, asOfIso);
      appendEmp009Audit(req.user!.id, req.user!.role_id, 'ENGINE_EXECUTED', 'emp009_engines', engineId, { asOfIso: result.asOfIso });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Engine run failed' });
    }
  });

  // 3. Point-in-Time World Reconstruction & Immutable Ingestion / Revisions
  app.post('/api/emp009/pit/reconstruct', requireAuth, (req: Request, res: Response) => {
    try {
      const parsed = pitQuerySchema.parse(req.body || {});
      res.json(reconstructPointInTimeWorld(parsed.asOfIso, { indicatorId: parsed.indicatorId, includeDemo: parsed.includeDemo }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid PIT query' });
    }
  });

  app.post('/api/emp009/pit/ingest', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      res.status(201).json(ingestMacroObservation(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Observation ingestion rejected' });
    }
  });

  app.post('/api/emp009/pit/revise', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      res.status(201).json(appendObservationRevision(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Revision rejected' });
    }
  });

  // 4. Pre-Release Consensus & Surprise Engine (ENGINE-016)
  app.post('/api/emp009/consensus', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      res.status(201).json(recordPreReleaseConsensus(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_CONSENSUS_GOVERNANCE', error: err instanceof Error ? err.message : 'Invalid consensus payload' });
    }
  });

  app.post('/api/emp009/surprise/compute', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      res.json(computeAndPersistSurprise(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Surprise calculation error' });
    }
  });

  // 5. Quantitative Macro Regime (ENGINE-017) & Causal Transmission Study (ENGINE-019)
  app.post('/api/emp009/regime/compute', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      const asOfIso = typeof req.body?.asOfIso === 'string' ? req.body.asOfIso : undefined;
      const ctx = createEngineContext(asOfIso);
      res.json(computeAndPersistMacroRegime(req.body, ctx, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Regime calculation error' });
    }
  });

  app.post('/api/emp009/transmission/study', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      const asOfIso = typeof req.body?.asOfIso === 'string' ? req.body.asOfIso : undefined;
      const ctx = createEngineContext(asOfIso);
      res.json(runAndPersistTransmissionStudy(req.body, ctx, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transmission study error' });
    }
  });

  // 6. Quantitative Research Lab (OOS + Holm-Bonferroni + Negative Finding Archival)
  app.post('/api/emp009/research/experiment', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      if (!checkRateLimit(req.user!.id)) {
        res.status(429).json({ error: 'Rate limit exceeded' });
        return;
      }
      res.json(runAndPersistResearchExperiment(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Experiment failed' });
    }
  });

  // 7. 10 Source Adapters Probe & Admin Configuration
  app.post('/api/emp009/sources/:sourceId/probe', requireAuth, async (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      if (!checkRateLimit(req.user!.id, 20)) {
        res.status(429).json({ error: 'Rate limit exceeded' });
        return;
      }
      const result = await probeEmp009Adapter(String(req.params.sourceId), req.user!.id, req.user!.role_id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Adapter probe failed' });
    }
  });

  app.post('/api/emp009/sources/sync-public', requireAuth, async (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      const syncResult = await ingestPublicLiveObservations(req.user!.id, req.user!.role_id);
      res.json(syncResult);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Sync failed' });
    }
  });

  app.post('/api/emp009/admin/sources/config', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canAdminEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'ADMIN_REQUIRED', error: 'Only Institution Admin may configure source credentials.' });
        return;
      }
      res.json(updateAdminSourceConfig(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Source configuration error' });
    }
  });

  // 8. Institutional Reporting (JSON + Real Binary PDF)
  app.post('/api/emp009/reports/generate', requireAuth, async (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      const report = await generateEmp009InstitutionalReport(req.body || { reportType: 'EXECUTIVE_MACRO_BRIEF' }, req.user!.id, req.user!.role_id);
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Report generation failed' });
    }
  });

  app.get('/api/emp009/reports/:reportId/export/json', requireAuth, (req: Request, res: Response) => {
    ensureEmp009Database();
    const row = db.prepare(`SELECT payload_json FROM emp009_reports WHERE report_id = ?`).get(String(req.params.reportId)) as
      | { payload_json: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Report not found' });
      return;
    }
    const safeExportId = String(req.params.reportId || 'report').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'report';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeExportId}.json"`);
    res.send(row.payload_json);
  });

  app.get('/api/emp009/reports/:reportId/export/pdf', requireAuth, (req: Request, res: Response) => {
    ensureEmp009Database();
    const row = db.prepare(`SELECT payload_json FROM emp009_reports WHERE report_id = ?`).get(String(req.params.reportId)) as
      | { payload_json: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Report not found' });
      return;
    }
    let payload: InstitutionalMacroReportPayload;
    try {
      payload = JSON.parse(row.payload_json) as InstitutionalMacroReportPayload;
    } catch {
      res.status(500).json({ error_code: 'ERR_CORRUPT_REPORT_JSON', error: 'Stored report payload is invalid JSON.' });
      return;
    }
    const pdfBuf = renderEmp009ReportPdf(payload);
    const safeExportId = String(payload.reportId || req.params.reportId || 'report').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'report';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeExportId}.pdf"`);
    res.send(pdfBuf);
  });

  // 9. Peer Integration Contracts
  app.post('/api/emp009/contracts/dispatch', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      const asOfIso = typeof req.body?.asOfIso === 'string' ? req.body.asOfIso : undefined;
      res.json({ contracts: dispatchEmp009PeerContracts(req.user!.id, req.user!.role_id, asOfIso) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Contracts dispatch failed' });
    }
  });

  // 10. Unified Repair Tests + 17 Acceptance Gates + Independent Audit Review
  app.post('/api/emp009/tests/run', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canOperateEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'RBAC_DENIED', error: 'Operator permission required.' });
        return;
      }
      res.json(runUnifiedEmp009RepairTestsAndGates(req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Test runner failed' });
    }
  });

  app.post('/api/emp009/governance/review', requireAuth, (req: Request, res: Response) => {
    try {
      if (!canAuditEmp009(req.user!.role_id)) {
        res.status(403).json({ error_code: 'AUDITOR_REQUIRED', error: 'Only independent MGR-004 Auditor or Admin may certify reviews.' });
        return;
      }
      res.json(submitIndependentReviewDecision(req.body, req.user!.id, req.user!.role_id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Review failed';
      res.status(msg.includes('FORBIDDEN') || msg.includes('BLOCKED') ? 403 : 400).json({ error: msg });
    }
  });

  // 11. Strict Prohibited Authority Boundaries (HTTP 403 Enforcement)
  const forbiddenActions: Array<{ path: string; code: string; msg: string }> = [
    { path: '/api/emp009/execute-order', code: 'ERR_EMP009_NO_TRADE_EXECUTION', msg: 'PROHIBITED: EMP-009 cannot execute live or demo orders.' },
    { path: '/api/emp009/recommend-trade', code: 'ERR_EMP009_NO_TRADE_SIGNAL', msg: 'PROHIBITED: EMP-009 cannot issue buy/sell trade recommendations.' },
    { path: '/api/emp009/risk/override', code: 'ERR_EMP009_NO_RISK_OVERRIDE', msg: 'PROHIBITED: EMP-009 cannot modify capital risk or override MGR-003.' },
    { path: '/api/emp009/set-sl-tp', code: 'ERR_EMP009_NO_SL_TP_AUTHORITY', msg: 'PROHIBITED: EMP-009 cannot determine stop-loss or take-profit levels.' },
    { path: '/api/emp009/lot-sizing', code: 'ERR_EMP009_NO_LOT_SIZING', msg: 'PROHIBITED: EMP-009 cannot compute position sizes or manage leverage/margin.' },
  ];

  for (const route of forbiddenActions) {
    app.post(route.path, requireAuth, (req: Request, res: Response) => {
      appendEmp009Audit(req.user!.id, req.user!.role_id, 'PROHIBITED_AUTHORITY_ATTEMPT', 'emp009_security', route.path, {
        bodyKeys: Object.keys(req.body || {}),
      });
      logEmp009Operation({
        level: 'CRITICAL',
        component: 'AUTHORITY_BOUNDARY',
        message: `Blocked prohibited authority request to ${route.path} by ${req.user!.id}`,
        tainted: true,
        escalateToMgr001: true,
      });
      res.status(403).json({
        error_code: route.code,
        error: route.msg,
        employeeId: EMP009_IDENTITY.employeeId,
      });
    });
  }
}
