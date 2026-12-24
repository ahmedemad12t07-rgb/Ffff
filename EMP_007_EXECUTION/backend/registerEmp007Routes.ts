/**
 * EMP-007 – TITAN EXECUTION SUPREME
 * Express REST API Routes (RBAC Protected, 403 Hard Boundaries, Full 16-Screen & 30-Engine Support)
 */
import type { Express, Request, Response } from 'express';
import { appendAuditLog, db } from '../../server/db.ts';
import { getUserPermissions, requireAuth } from '../../server/auth.ts';
import { getUnifiedMarketHealth, getUnifiedXauusdCandles, syncUnifiedXauusdTimeframes } from '../../server/engines/unifiedMarketDataHub.ts';
import { runAll40Emp007Tests } from '../tests/emp007TestRunner.ts';
import {
  checkEmp007StorageAndDbHealth,
  ensureEmp007Database,
  getBigQueryAdapterStatus,
  getCloudStorageAdapterStatus,
  verifyEmp007AuditChain,
} from './db.ts';
import { listEngineCatalog, runEmp007EngineById } from './engines/index.ts';
import {
  buildAll12PeerContracts,
  EMP007_REPORT_TITLES,
  exportEmp007ReportCsv,
  exportEmp007ReportPdf,
  forbidEmp007ProhibitedAction,
  generateEmp007Report,
  registerEmp007ModelVersion,
  reviewEmp007Experiment,
} from './governanceReportsContracts.ts';
import {
  createInstrumentSpecification,
  ensureSeededDemoDatasets,
  listEmp007Datasets,
  listInstrumentSpecifications,
  loadDatasetBars,
  validateAndIngestHistoricalDataset,
} from './instrumentAndDataEngine.ts';
import {
  runControlledComparisonExperiment,
  runExecutionSimulation,
  runWalkForwardAndRobustness,
} from './labAndValidationEngine.ts';
import type { Emp007Timeframe } from './types.ts';

const EMP007_WRITE_ROLES = ['SUPER ADMIN', 'DIRECTOR', 'CEO', 'MGR-002', 'EMP-007', 'EMPLOYEE_007'];
const EMP007_AUDIT_ROLES = ['SUPER ADMIN', 'AUDITOR', 'MGR-004', 'RISK OFFICER'];

function requireEmp007Auth(req: Request, res: Response, next: () => void): void {
  requireAuth(req, res, next);
}

function hasWriteAccess(roleId: string): boolean {
  return EMP007_WRITE_ROLES.includes(roleId.toUpperCase()) || getUserPermissions(roleId).includes('manage_strategies');
}

export function registerEmp007Routes(app: Express): void {
  // 1. Overview & State Bundle (for Executive Dashboard & Multi-Screen Workbench)
  app.get('/api/emp007/overview', requireEmp007Auth, (_req: Request, res: Response) => {
    try {
      ensureEmp007Database();
      const existingDemoRows = db
        .prepare(`SELECT dataset_id, timeframe FROM emp007_datasets WHERE is_synthetic_demo = 1 ORDER BY created_at ASC`)
        .all() as Array<{ dataset_id: string; timeframe: Emp007Timeframe }>;
      const seeded = {
        m15Id: existingDemoRows.find((e) => e.timeframe === 'M15')?.dataset_id ?? null,
        h1Id: existingDemoRows.find((e) => e.timeframe === 'H1')?.dataset_id ?? null,
        h4Id: existingDemoRows.find((e) => e.timeframe === 'H4')?.dataset_id ?? null,
      };
      const datasets = listEmp007Datasets();
      const specs = listInstrumentSpecifications();
      const engines = listEngineCatalog();
      const experiments = db.prepare(`SELECT * FROM emp007_experiments ORDER BY created_at DESC LIMIT 20`).all();
      const reviews = db.prepare(`SELECT * FROM emp007_experiment_reviews ORDER BY reviewed_at DESC LIMIT 20`).all();
      const entryRules = db.prepare(`SELECT * FROM emp007_entry_rules ORDER BY created_at DESC LIMIT 20`).all();
      const exitRules = db.prepare(`SELECT * FROM emp007_exit_rules ORDER BY created_at DESC LIMIT 20`).all();
      const stopResearch = db.prepare(`SELECT * FROM emp007_stop_loss_research ORDER BY created_at DESC LIMIT 20`).all();
      const tpResearch = db.prepare(`SELECT * FROM emp007_take_profit_research ORDER BY created_at DESC LIMIT 20`).all();
      const maeMfe = db.prepare(`SELECT * FROM emp007_mae_mfe_records ORDER BY created_at DESC LIMIT 50`).all();
      const costRecords = db.prepare(`SELECT * FROM emp007_trade_cost_records ORDER BY created_at DESC LIMIT 20`).all();
      const delayRecords = db.prepare(`SELECT * FROM emp007_execution_delays ORDER BY created_at DESC LIMIT 20`).all();
      const failedExecutions = db.prepare(`SELECT * FROM emp007_failed_executions ORDER BY created_at DESC LIMIT 30`).all();
      const modelVersions = db.prepare(`SELECT * FROM emp007_model_versions ORDER BY created_at DESC LIMIT 15`).all();
      const tests = db.prepare(`SELECT * FROM emp007_validation_evidence ORDER BY test_id ASC`).all();
      const walkForward = db.prepare(`SELECT * FROM emp007_walk_forward_results ORDER BY created_at DESC LIMIT 10`).all();
      const sensitivity = db.prepare(`SELECT * FROM emp007_parameter_sensitivity ORDER BY created_at DESC LIMIT 10`).all();
      const reports = db.prepare(`SELECT report_id, report_category, title, dataset_id, model_version, report_hash, ai_explanation, created_by, created_at FROM emp007_reports ORDER BY created_at DESC LIMIT 20`).all();
      const auditLogs = db.prepare(`SELECT * FROM emp007_audit_logs ORDER BY seq_id DESC LIMIT 60`).all();
      const contracts = seeded.m15Id ? buildAll12PeerContracts(seeded.m15Id) : [];
      const settings = db.prepare(`SELECT * FROM emp007_settings ORDER BY key ASC`).all();

      res.json({
        identity: {
          employeeId: 'EMP-007',
          officialName: 'TITAN EXECUTION SUPREME',
          role: 'ENTRY & EXIT OPTIMIZATION ANALYST',
          directManager: 'MGR-002',
          instrument: 'XAUUSD',
          primaryTimeframe: 'M15',
          supportingTimeframes: ['H1', 'H4'],
          noLiveTrading: true,
        },
        seededDemoIds: seeded,
        unifiedMarketContext: getUnifiedMarketHealth(),
        storageAdapter: getCloudStorageAdapterStatus(),
        bigQueryAdapter: getBigQueryAdapterStatus(),
        auditChain: verifyEmp007AuditChain(),
        engines,
        specs,
        datasets,
        experiments,
        reviews,
        entryRules,
        exitRules,
        stopResearch,
        tpResearch,
        maeMfe,
        costRecords,
        delayRecords,
        failedExecutions,
        modelVersions,
        tests,
        walkForward,
        sensitivity,
        reports,
        reportCategories: Object.entries(EMP007_REPORT_TITLES).map(([key, title]) => ({ key, title })),
        contracts,
        settings,
      });
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_EMP007_OVERVIEW', error: err instanceof Error ? err.message : 'Overview failure' });
    }
  });

  // 1b. Storage & Database Health (Backblaze B2 + Render PostgreSQL + SQLite, zero secrets)
  app.get('/api/emp007/storage/health', requireEmp007Auth, async (_req: Request, res: Response) => {
    try {
      const health = await checkEmp007StorageAndDbHealth();
      res.json(health);
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_EMP007_STORAGE_HEALTH', error: err instanceof Error ? err.message : 'Storage health failure' });
    }
  });

  // 2. Engine Catalog & Direct Single-Engine Execution (30 Engines)
  app.get('/api/emp007/engines', requireEmp007Auth, (_req: Request, res: Response) => {
    res.json({ total: 30, engines: listEngineCatalog() });
  });

  app.post('/api/emp007/engines/:engineId/execute', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Read-only role cannot execute EMP-007 engines.' });
      return;
    }
    try {
      const output = runEmp007EngineById(req.params.engineId, (req.body || {}) as Record<string, unknown>);
      res.json(output);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_ENGINE_EXEC', error: err instanceof Error ? err.message : 'Engine execution failed' });
    }
  });

  // 3. Instrument Specification Management
  app.post('/api/emp007/specs', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const spec = createInstrumentSpecification(req.body || {}, req.user!.id, req.user!.role_id);
      res.status(201).json(spec);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_INSTRUMENT_SPEC', error: err instanceof Error ? err.message : 'Invalid spec' });
    }
  });

  // 4. Historical Data Ingestion & Preview
  app.post('/api/emp007/datasets/sync-live', requireEmp007Auth, async (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as { timeframe?: Emp007Timeframe; count?: number; specId?: string | null };
      const tfRaw = String(b.timeframe || 'M15').toUpperCase();
      if (tfRaw !== 'M15' && tfRaw !== 'H1' && tfRaw !== 'H4') {
        res.status(400).json({ error_code: 'ERR_INVALID_TIMEFRAME', error: 'Timeframe must be M15, H1, or H4.' });
        return;
      }
      const tf: 'M15' | 'H1' | 'H4' = tfRaw;
      const count = Math.min(300, Math.max(30, Number(b.count ?? 180)));
      await syncUnifiedXauusdTimeframes({ timeframes: [tf], count });
      const loaded = getUnifiedXauusdCandles(tf, { limit: count, mode: 'LIVE' });
      const rawContent = JSON.stringify(
        loaded.bars.map((bar) => ({
          timestamp: new Date(bar.ts).toISOString(),
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          isClosed: true,
        }))
      );
      const out = validateAndIngestHistoricalDataset({
        name: `UNIFIED LIVE XAUUSD ${tf} (${loaded.bars.length} bars · ${loaded.dataSource})`,
        timeframe: tf,
        format: 'JSON',
        rawContent,
        specId: b.specId ?? null,
        isSyntheticDemo: false,
        actorId: req.user!.id,
        actorRole: req.user!.role_id,
      });
      res.status(201).json({ ...out, unifiedSource: loaded.dataSource });
    } catch (err) {
      res.status(503).json({ error_code: 'ERR_UNIFIED_SYNC', error: err instanceof Error ? err.message : 'Unified live XAUUSD sync failed.' });
    }
  });

  app.post('/api/emp007/datasets/ingest', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as {
        name?: string;
        timeframe?: Emp007Timeframe;
        format?: 'CSV' | 'JSON' | 'PARQUET_ADAPTER' | 'SYNTHETIC_DEMO';
        rawContent?: string;
        specId?: string | null;
        isSyntheticDemo?: boolean;
      };
      if (!b.name || !b.timeframe || !b.format || !b.rawContent) {
        res.status(400).json({ error_code: 'ERR_MISSING_DATASET_FIELDS', error: 'name, timeframe, format, and rawContent required.' });
        return;
      }
      if (b.rawContent.length > 5_000_000) {
        res.status(413).json({ error_code: 'ERR_PAYLOAD_TOO_LARGE', error: 'Dataset upload exceeds 5MB per request limit.' });
        return;
      }
      const out = validateAndIngestHistoricalDataset({
        name: b.name,
        timeframe: b.timeframe,
        format: b.format,
        rawContent: b.rawContent,
        specId: b.specId ?? null,
        isSyntheticDemo: Boolean(b.isSyntheticDemo),
        actorId: req.user!.id,
        actorRole: req.user!.role_id,
      });
      res.status(201).json({ dataset: out.dataset, qualityReport: out.qualityReport, barCount: out.bars.length });
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_DATASET_INGEST', error: err instanceof Error ? err.message : 'Dataset ingestion failed' });
    }
  });

  app.get('/api/emp007/datasets/:datasetId/bars', requireEmp007Auth, (req: Request, res: Response) => {
    try {
      const loaded = loadDatasetBars(req.params.datasetId);
      res.json({ dataset: loaded.dataset, spec: loaded.spec, bars: loaded.bars.slice(0, 300) });
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_DATASET_NOT_FOUND', error: err instanceof Error ? err.message : 'Not found' });
    }
  });

  // 5. Execution Simulation & Controlled Entry/Exit Comparison Lab
  app.post('/api/emp007/simulate', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as Record<string, unknown>;
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_MISSING_DATASET_ID', error: 'datasetId is required.' });
        return;
      }
      const sim = runExecutionSimulation(b as any, req.user!.id, req.user!.role_id);
      res.status(201).json(sim);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_SIMULATION', error: err instanceof Error ? err.message : 'Simulation failed' });
    }
  });

  app.post('/api/emp007/lab/compare', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as { datasetId?: string; mode?: 'ENTRY_COMPARISON' | 'EXIT_COMPARISON'; baseConfig?: Record<string, unknown> };
      if (!b.datasetId || !b.mode) {
        res.status(400).json({ error_code: 'ERR_INVALID_COMPARE', error: 'datasetId and mode (ENTRY_COMPARISON | EXIT_COMPARISON) required.' });
        return;
      }
      res.status(201).json(
        runControlledComparisonExperiment({
          datasetId: b.datasetId,
          mode: b.mode,
          baseConfig: b.baseConfig as any,
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_LAB_COMPARE', error: err instanceof Error ? err.message : 'Comparison failed' });
    }
  });

  // 6. Walk-Forward, Untouched OOS, & Robustness Analysis
  app.post('/api/emp007/walk-forward', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as { datasetId?: string; config?: Record<string, unknown> };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_MISSING_DATASET_ID', error: 'datasetId required.' });
        return;
      }
      res.status(201).json(runWalkForwardAndRobustness(b.datasetId, (b.config || {}) as any, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_WALK_FORWARD', error: err instanceof Error ? err.message : 'Walk-forward failed' });
    }
  });

  // 7. Governance: Independent Audit Review & Model Version Registry
  app.post('/api/emp007/experiments/:experimentId/review', requireEmp007Auth, (req: Request, res: Response) => {
    if (!EMP007_AUDIT_ROLES.includes(req.user!.role_id.toUpperCase())) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Independent Auditor/Manager role required.' });
      return;
    }
    try {
      const b = (req.body || {}) as { decision?: 'APPROVED' | 'REJECTED'; notes?: string };
      if (!b.decision || !['APPROVED', 'REJECTED'].includes(b.decision)) {
        res.status(400).json({ error_code: 'ERR_INVALID_DECISION', error: 'decision must be APPROVED or REJECTED.' });
        return;
      }
      res.json(reviewEmp007Experiment(req.params.experimentId, b.decision, b.notes || 'Independent audit review', req.user!.id, req.user!.role_id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Review failed';
      res.status(msg.includes('FORBIDDEN') ? 403 : 400).json({ error_code: 'ERR_REVIEW', error: msg });
    }
  });

  app.post('/api/emp007/model-versions', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as { versionId?: string; changeReason?: string };
      if (!b.versionId || !b.changeReason) {
        res.status(400).json({ error_code: 'ERR_INVALID_VERSION', error: 'versionId and changeReason required.' });
        return;
      }
      res.status(201).json(registerEmp007ModelVersion(b.versionId, b.changeReason, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_MODEL_VERSION', error: err instanceof Error ? err.message : 'Failed' });
    }
  });

  // 8. Reports (5 Categories, CSV & Binary PDF 1.4 Export)
  app.post('/api/emp007/reports/generate', requireEmp007Auth, async (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    try {
      const b = (req.body || {}) as { category?: keyof typeof EMP007_REPORT_TITLES; datasetId?: string };
      if (!b.category || !b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_REPORT_REQ', error: 'category and datasetId required.' });
        return;
      }
      const report = await generateEmp007Report(b.category, b.datasetId, req.user!.id, req.user!.role_id);
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_REPORT_GEN', error: err instanceof Error ? err.message : 'Failed to generate report' });
    }
  });

  app.get('/api/emp007/reports/:reportId/csv', requireEmp007Auth, (req: Request, res: Response) => {
    try {
      const out = exportEmp007ReportCsv(req.params.reportId);
      const safeFilename = out.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'report.csv';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.send(out.csv);
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_REPORT_CSV', error: err instanceof Error ? err.message : 'Not found' });
    }
  });

  app.get('/api/emp007/reports/:reportId/pdf', requireEmp007Auth, (req: Request, res: Response) => {
    try {
      const out = exportEmp007ReportPdf(req.params.reportId);
      const safeFilename = out.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'report.pdf';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.send(out.pdfBuffer);
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_REPORT_PDF', error: err instanceof Error ? err.message : 'Not found' });
    }
  });

  // 9. Automated 40-Test Verification Suite
  app.post('/api/emp007/tests/run', requireEmp007Auth, async (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role to run EMP-007 test suite.' });
      return;
    }
    try {
      const summary = await runAll40Emp007Tests(req.user!.id, req.user!.role_id);
      appendAuditLog(req.user!.id, req.user!.role_id, 'RUN_EMP007_TEST_SUITE', 'emp007_validation_evidence', 'T01..T40', {
        passed: summary.passed,
        total: summary.total,
      });
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_TEST_RUNNER', error: err instanceof Error ? err.message : 'Test runner error' });
    }
  });

  // 10. Settings Update (Strict Bounded Settings Only — No Risk/Live Broker Config)
  app.put('/api/emp007/settings', requireEmp007Auth, (req: Request, res: Response) => {
    if (!hasWriteAccess(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'Insufficient role.' });
      return;
    }
    ensureEmp007Database();
    const b = (req.body || {}) as Record<string, unknown>;
    const allowedKeys = [
      'emp007_default_cost_basis',
      'emp007_max_hold_bars',
      'emp007_ambiguity_policy',
      'emp007_oos_ratio',
      'emp007_embargo_bars',
      'emp007_gemini_explanations_enabled',
    ];
    const now = new Date().toISOString();
    const up = db.prepare(
      `INSERT INTO emp007_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    );
    for (const key of allowedKeys) {
      if (key in b) {
        up.run(key, JSON.stringify(b[key]), req.user!.id, now);
      }
    }
    res.json({ ok: true, settings: db.prepare(`SELECT * FROM emp007_settings ORDER BY key ASC`).all() });
  });

  // 11. Hard 403 Boundary Guards (Strictly Prohibits Live Execution / Capital Management / Risk Limit Override)
  const prohibitedEndpoints = [
    '/api/emp007/execute-order',
    '/api/emp007/broker/submit',
    '/api/emp007/live-trade',
    '/api/emp007/capital-allocation',
    '/api/emp007/override-risk-limits',
    '/api/emp007/risk/override',
  ];
  for (const ep of prohibitedEndpoints) {
    app.post(ep, requireEmp007Auth, (req: Request, res: Response) => {
      try {
        forbidEmp007ProhibitedAction(req.user!.id, req.user!.role_id, ep, req.body || {});
      } catch (err) {
        res.status(403).json({
          error_code: 'ERR_EMP007_PROHIBITED_AUTHORITY',
          error: err instanceof Error ? err.message : 'Prohibited action on EMP-007.',
        });
      }
    });
  }
}
