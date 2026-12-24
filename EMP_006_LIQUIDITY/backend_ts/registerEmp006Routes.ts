import type { Express, NextFunction, Request, Response } from 'express';
import { db } from '../../server/db.ts';
import { requireAuth } from '../../server/auth.ts';
import {
  appendEmp006AuditLog,
  ensureEmp006Database,
  getActiveAlgorithmParams,
  listEmp006ModelVersions,
  recordEmp006Failure,
  resolveEmp006Role,
} from './db.ts';
import {
  generateSyntheticDemoDataset,
  getEmp006DatasetById,
  getLiveMarketAdapterStatus,
  ingestAndValidateDataset,
  listEmp006Datasets,
} from './dataEngine.ts';
import {
  detectLiquidityEvents,
  detectLiquidityReferenceLevels,
  getStoredEventsForDataset,
  getStoredLevelsForDataset,
  persistLevelsAndEvents,
} from './liquidityEngine.ts';
import {
  analyzeMicrostructure,
  analyzeMultiTimeframeConfluence,
  analyzePostEventBehavior,
} from './behaviorAndMtfEngine.ts';
import {
  runHistoricalReplay,
  runResearchBacktest,
  runStatisticalValidation,
} from './validationBacktestAndReplayEngine.ts';
import {
  buildInstitutionalContractPacket,
  compareModelVersions,
  createModelVersionProposal,
  exportReportAsCsv,
  exportReportAsPdfBinary,
  generateInstitutional15SectionReport,
  generateOptionalGeminiExplanation,
  getEmp006PythonWorkerStatus,
  listEmp006FailureLog,
  reviewModelVersionProposal,
  validateAndImportContractPacket,
  verifyEmp006AuditChain,
} from './governanceReportAndHandoffEngine.ts';
import type {
  Emp006AlgorithmParams,
  Emp006DatasetRecord,
  Emp006LiquidityLevel,
  Emp006OperatingMode,
  Emp006ReplayMode,
  Emp006ReportRecord,
  Emp006Role,
  Emp006Timeframe,
} from './types.ts';

function requireEmp006Roles(allowed: Emp006Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error_code: 'EMP006_UNAUTHORIZED', error: 'Authentication required.' });
      return;
    }
    const role = resolveEmp006Role(user.id, user.role_id);
    if (!allowed.includes(role)) {
      res.status(403).json({
        error_code: 'EMP006_RBAC_DENIED',
        error: `Access denied for role ${role}. Required: ${allowed.join(' | ')}`,
      });
      return;
    }
    next();
  };
}

const ALL_READERS: Emp006Role[] = ['INSTITUTION_ADMIN', 'EMPLOYEE_006', 'AUDITOR', 'READ_ONLY_REVIEWER'];
const ANALYST_WRITERS: Emp006Role[] = ['INSTITUTION_ADMIN', 'EMPLOYEE_006'];
const AUDIT_REVIEWERS: Emp006Role[] = ['INSTITUTION_ADMIN', 'AUDITOR'];

export function registerEmp006Routes(app: Express): void {
  ensureEmp006Database();
  // Status & Overview
  app.get('/api/emp006/overview', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    ensureEmp006Database();
    const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
    const datasets = listEmp006Datasets(false);
    const versions = listEmp006ModelVersions();
    const activeParams = getActiveAlgorithmParams();
    const liveAdapter = getLiveMarketAdapterStatus();
    const pythonWorker = getEmp006PythonWorkerStatus();
    const auditChain = verifyEmp006AuditChain();

    const reportsCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM emp006_reports`).get() as { cnt: number }).cnt;
    const validationsCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM emp006_validation_runs`).get() as { cnt: number }).cnt;
    const backtestsCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM emp006_backtest_runs`).get() as { cnt: number }).cnt;
    const contractsCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM emp006_contracts`).get() as { cnt: number }).cnt;

    res.json({
      identity: {
        employeeId: 'EMP-006',
        officialName: 'TITAN LIQUIDITY SUPREME',
        roleTitle: 'LIQUIDITY & MARKET BEHAVIOR INTELLIGENCE ANALYST',
        institution: 'SUPREME GOLD AI INSTITUTION',
        directManager: 'MGR-002',
        instrument: 'XAUUSD',
        timeframes: { H4: 'External Context', H1: 'Intermediate Context', M15: 'Operational Context' },
        realTradingProhibited: true,
      },
      actorEmp006Role: role,
      activeParams,
      counts: {
        datasets: datasets.length,
        versions: versions.length,
        reports: reportsCount,
        validations: validationsCount,
        backtests: backtestsCount,
        contracts: contractsCount,
      },
      datasets,
      versions,
      liveAdapter,
      pythonWorker,
      auditChain,
    });
  });

  // Strict Zero-Live-Trading Enforcement Route (HARDCODED 403)
  app.post('/api/emp006/execute-order', requireAuth, (req: Request, res: Response) => {
    ensureEmp006Database();
    const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
    appendEmp006AuditLog(req.user!.id, role, 'BLOCKED_LIVE_TRADING_ATTEMPT', 'LIVE_EXECUTION', {
      payloadKeys: Object.keys((req.body || {}) as Record<string, unknown>),
    });
    recordEmp006Failure(
      'AUTHORITY_GUARD',
      'CRITICAL',
      'EMP006_NO_LIVE_TRADING_AUTHORITY',
      'Blocked prohibited brokerage/live order submission attempt on EMP-006.',
      'Rejected request with HTTP 403.'
    );
    res.status(403).json({
      error_code: 'EMP006_NO_LIVE_TRADING_AUTHORITY',
      error: 'REAL TRADING IS STRICTLY PROHIBITED FOR EMP-006 – TITAN LIQUIDITY SUPREME.',
      instrument: 'XAUUSD',
      liveTradingAuthority: false,
    });
  });

  // Live Unified XAUUSD Sync (Read-Only Single-Source Historical Import)
  app.post('/api/emp006/datasets/sync-live', requireAuth, requireEmp006Roles(ANALYST_WRITERS), async (req: Request, res: Response) => {
    try {
      ensureEmp006Database();
      const b = (req.body || {}) as { timeframe?: Emp006Timeframe; count?: number };
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp006Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error_code: 'EMP006_INVALID_TIMEFRAME', error: 'Timeframe must be M15, H1, or H4.' });
        return;
      }
      const count = Math.min(300, Math.max(40, Number(b.count ?? 180)));
      const { getUnifiedXauusdCandles, syncUnifiedXauusdTimeframes } = await import('../../server/engines/unifiedMarketDataHub.ts');
      await syncUnifiedXauusdTimeframes({ timeframes: [tf], count });
      const loaded = getUnifiedXauusdCandles(tf, { limit: count, mode: 'LIVE' });
      if (loaded.bars.length < 30) {
        res.status(503).json({
          error_code: 'EMP006_INSUFFICIENT_LIVE_BARS',
          error: `Unified feed returned only ${loaded.bars.length} ${tf} bars; minimum 30 required.`,
        });
        return;
      }
      const candlesInput = loaded.bars.map((bar) => ({
        timestamp: new Date(bar.ts).toISOString(),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        source: loaded.dataSource || 'UNIFIED_XAUUSD_HUB',
        feedDomain: 'SPOT_XAUUSD' as const,
      }));
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const { dataset, duplicateOfDatasetId } = ingestAndValidateDataset({
        name: `UNIFIED LIVE XAUUSD ${tf} (${candlesInput.length} bars · ${loaded.dataSource})`,
        timeframe: tf,
        sourceType: 'HISTORICAL_CSV',
        isSyntheticDemo: false,
        candlesInput,
        ownerUid: req.user!.id,
        actorRole: role,
      });
      res.status(201).json({ dataset, duplicateOfDatasetId, unifiedSource: loaded.dataSource });
    } catch (err) {
      res.status(503).json({
        error_code: 'EMP006_UNIFIED_SYNC_FAILED',
        error: err instanceof Error ? err.message : 'Unified live XAUUSD sync failed.',
      });
    }
  });

  // Dataset Ingestion (CSV with configurable column mapping or structured candles)
  app.post('/api/emp006/datasets/ingest', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        name?: string;
        timeframe?: Emp006Timeframe;
        sourceType?: 'HISTORICAL_CSV' | 'TWELVE_DATA' | 'SYNTHETIC_DEMO';
        isSyntheticDemo?: boolean;
        csvText?: string;
        mapping?: Record<string, string>;
        candlesInput?: Array<Record<string, unknown>>;
      };

      if (b.csvText && Buffer.byteLength(b.csvText, 'utf8') > 2621440) {
        res.status(413).json({
          error_code: 'EMP006_CSV_TOO_LARGE',
          error: 'CSV payload exceeds 2.5 MB ingestion bound (2621440 bytes).',
        });
        return;
      }

      const tf: Emp006Timeframe = b.timeframe && ['M15', 'H1', 'H4'].includes(b.timeframe) ? b.timeframe : 'M15';
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);

      const { dataset, duplicateOfDatasetId } = ingestAndValidateDataset({
        name: b.name || `XAUUSD_${tf}_${Date.now()}`,
        timeframe: tf,
        sourceType: b.sourceType || 'HISTORICAL_CSV',
        isSyntheticDemo: Boolean(b.isSyntheticDemo),
        csvText: b.csvText,
        mapping: b.mapping,
        candlesInput: b.candlesInput as never,
        ownerUid: req.user!.id,
        actorRole: role,
      });

      res.status(duplicateOfDatasetId ? 200 : 201).json({
        duplicateOfDatasetId,
        dataset: { ...dataset, candlesCount: dataset.candles.length },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Dataset ingestion failed';
      res.status(400).json({ error_code: 'EMP006_INGEST_ERROR', error: msg });
    }
  });

  // Explicit SYNTHETIC DEMO DATA Fixture Generator
  app.post('/api/emp006/datasets/demo', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { timeframe?: Emp006Timeframe; barsCount?: number; seedTag?: string };
      const tf: Emp006Timeframe = b.timeframe && ['M15', 'H1', 'H4'].includes(b.timeframe) ? b.timeframe : 'M15';
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const dataset = generateSyntheticDemoDataset(tf, b.barsCount ?? 140, req.user!.id, role, b.seedTag || 'V3_GOLD');
      res.status(201).json({ isSyntheticDemo: true, dataset: { ...dataset, candles: undefined } });
    } catch (err) {
      res.status(400).json({ error_code: 'EMP006_DEMO_ERROR', error: err instanceof Error ? err.message : 'Demo generation failed' });
    }
  });

  app.get('/api/emp006/datasets', requireAuth, requireEmp006Roles(ALL_READERS), (_req: Request, res: Response) => {
    res.json({ datasets: listEmp006Datasets(false) });
  });

  app.get('/api/emp006/datasets/:datasetId', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    const ds = getEmp006DatasetById(req.params.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    res.json(ds);
  });

  // Run Full Units 01-05 Detection Pipeline on a Dataset
  app.post('/api/emp006/analyze/:datasetId', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    const ds = getEmp006DatasetById(req.params.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    if (ds.qualityStatus === 'BLOCKED') {
      res.status(422).json({
        error_code: 'EMP006_DATA_QUALITY_BLOCKED',
        error: 'Dataset qualityStatus is BLOCKED. Refusing silent repair or unverified detection.',
        issues: ds.issues,
      });
      return;
    }
    const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
    const params = getActiveAlgorithmParams((req.body as { versionId?: string })?.versionId);
    const levels = detectLiquidityReferenceLevels(ds, params);
    const { updatedLevels, events } = detectLiquidityEvents(ds, levels, req.user!.id, params);
    persistLevelsAndEvents(ds.datasetId, updatedLevels, events, req.user!.id, role);
    const behaviors = analyzePostEventBehavior(ds, events, updatedLevels, params);
    const microstructure = analyzeMicrostructure(ds, params);
    const mtf = analyzeMultiTimeframeConfluence({ [ds.timeframe]: ds }, { [ds.timeframe]: updatedLevels });

    res.json({
      datasetId: ds.datasetId,
      timeframe: ds.timeframe,
      isSyntheticDemo: ds.isSyntheticDemo,
      modelVersion: params.versionId,
      candles: ds.candles,
      levels: updatedLevels,
      events,
      behaviors,
      microstructure,
      mtf,
    });
  });

  app.get('/api/emp006/analyze/:datasetId', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    const ds = getEmp006DatasetById(req.params.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    const params = getActiveAlgorithmParams();
    let levels = getStoredLevelsForDataset(ds.datasetId);
    let events = getStoredEventsForDataset(ds.datasetId);
    if (levels.length === 0 && ds.qualityStatus !== 'BLOCKED') {
      levels = detectLiquidityReferenceLevels(ds, params);
      const det = detectLiquidityEvents(ds, levels, req.user!.id, params);
      levels = det.updatedLevels;
      events = det.events;
    }
    const behaviors = analyzePostEventBehavior(ds, events, levels, params);
    const microstructure = analyzeMicrostructure(ds, params);
    res.json({
      datasetId: ds.datasetId,
      timeframe: ds.timeframe,
      isSyntheticDemo: ds.isSyntheticDemo,
      modelVersion: params.versionId,
      candles: ds.candles,
      levels,
      events,
      behaviors,
      microstructure,
    });
  });

  // Multi-Timeframe Cross Alignment (H4 + H1 + M15)
  app.post('/api/emp006/mtf/align', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    const b = (req.body || {}) as { h4DatasetId?: string; h1DatasetId?: string; m15DatasetId?: string };
    const datasetsByTf: Partial<Record<Emp006Timeframe, Emp006DatasetRecord>> = {};
    const levelsByTf: Partial<Record<Emp006Timeframe, Emp006LiquidityLevel[]>> = {};

    const pairs: Array<[Emp006Timeframe, string | undefined]> = [
      ['H4', b.h4DatasetId],
      ['H1', b.h1DatasetId],
      ['M15', b.m15DatasetId],
    ];
    for (const [tf, dsId] of pairs) {
      if (!dsId) continue;
      const ds = getEmp006DatasetById(dsId);
      if (ds) {
        datasetsByTf[tf] = ds;
        levelsByTf[tf] = detectLiquidityReferenceLevels(ds);
      }
    }
    res.json(analyzeMultiTimeframeConfluence(datasetsByTf, levelsByTf));
  });

  // Historical Replay (ONLINE vs RETROSPECTIVE)
  app.post('/api/emp006/replay/:datasetId', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    const ds = getEmp006DatasetById(req.params.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    const b = (req.body || {}) as { cursorBarIndex?: number; mode?: Emp006ReplayMode };
    const mode: Emp006ReplayMode = b.mode === 'RETROSPECTIVE' ? 'RETROSPECTIVE' : 'ONLINE';
    const levels = detectLiquidityReferenceLevels(ds);
    const { updatedLevels, events } = detectLiquidityEvents(ds, levels, req.user!.id);
    const frame = runHistoricalReplay(ds, updatedLevels, events, b.cursorBarIndex ?? Math.floor(ds.candles.length / 2), mode);
    res.json(frame);
  });

  // Statistical Validation Engine (UNIT 06)
  app.post('/api/emp006/validate/:datasetId', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    const ds = getEmp006DatasetById(req.params.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    if (ds.qualityStatus === 'BLOCKED') {
      res.status(422).json({ error_code: 'EMP006_DATA_QUALITY_BLOCKED', error: 'Blocked dataset cannot be statistically validated.' });
      return;
    }
    const b = (req.body || {}) as { mode?: Emp006ReplayMode; externalLabels?: Record<string, boolean> };
    const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
    const levels = detectLiquidityReferenceLevels(ds);
    const { updatedLevels, events } = detectLiquidityEvents(ds, levels, req.user!.id);
    const behaviors = analyzePostEventBehavior(ds, events, updatedLevels);
    const run = runStatisticalValidation(ds, updatedLevels, events, behaviors, b.mode || 'ONLINE', req.user!.id, role, b.externalLabels);
    res.status(201).json(run);
  });

  app.get('/api/emp006/validations', requireAuth, requireEmp006Roles(ALL_READERS), (_req: Request, res: Response) => {
    ensureEmp006Database();
    const rows = db.prepare(`SELECT payload_json FROM emp006_validation_runs ORDER BY created_at DESC LIMIT 30`).all() as Array<{ payload_json: string }>;
    res.json({ runs: rows.map((r) => JSON.parse(r.payload_json)) });
  });

  // Quantitative Research Backtest (Strict Research-Only, Zero Real Trading)
  app.post('/api/emp006/backtest/:datasetId', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    const ds = getEmp006DatasetById(req.params.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    const b = (req.body || {}) as { mode?: Emp006OperatingMode };
    const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
    const levels = detectLiquidityReferenceLevels(ds);
    const { updatedLevels, events } = detectLiquidityEvents(ds, levels, req.user!.id);
    const behaviors = analyzePostEventBehavior(ds, events, updatedLevels);
    const bt = runResearchBacktest(ds, events, behaviors, b.mode || 'QUANTITATIVE_BACKTEST', req.user!.id, role);
    res.status(201).json(bt);
  });

  // Model Versioning & Governance Separation of Duties
  app.get('/api/emp006/versions', requireAuth, requireEmp006Roles(ALL_READERS), (_req: Request, res: Response) => {
    res.json({ versions: listEmp006ModelVersions() });
  });

  app.post('/api/emp006/versions', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { versionId?: string; overrides?: Partial<Emp006AlgorithmParams>; changeReason?: string };
      if (!b.versionId || !b.changeReason) {
        res.status(400).json({ error_code: 'EMP006_INVALID_REQUEST', error: 'versionId and changeReason are required.' });
        return;
      }
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const created = createModelVersionProposal(b.versionId, b.overrides || {}, b.changeReason, req.user!.id, role);
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error_code: 'EMP006_VERSION_ERROR', error: err instanceof Error ? err.message : 'Failed to create version' });
    }
  });

  app.post('/api/emp006/versions/:versionId/review', requireAuth, requireEmp006Roles(AUDIT_REVIEWERS), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { decision?: 'APPROVED' | 'REJECTED'; reviewNotes?: string };
      if (!b.decision || !['APPROVED', 'REJECTED'].includes(b.decision)) {
        res.status(400).json({ error_code: 'EMP006_INVALID_DECISION', error: 'Decision must be APPROVED or REJECTED.' });
        return;
      }
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const reviewed = reviewModelVersionProposal(req.params.versionId, b.decision, b.reviewNotes || '', req.user!.id, role);
      res.json(reviewed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Review failed';
      res.status(msg.includes('ERR_SELF_APPROVAL_FORBIDDEN') ? 403 : 400).json({ error_code: 'EMP006_REVIEW_ERROR', error: msg });
    }
  });

  app.get('/api/emp006/versions/compare', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    try {
      const a = String(req.query.a || '');
      const b = String(req.query.b || '');
      res.json(compareModelVersions(a, b));
    } catch (err) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: err instanceof Error ? err.message : 'Version missing' });
    }
  });

  // 15-Section Reports + CSV & Binary PDF Export + Optional Gemini Narrative
  app.post('/api/emp006/reports/:datasetId', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    try {
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const report = generateInstitutional15SectionReport(req.params.datasetId, req.user!.id, role);
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error_code: 'EMP006_REPORT_ERROR', error: err instanceof Error ? err.message : 'Report generation failed' });
    }
  });

  app.get('/api/emp006/reports', requireAuth, requireEmp006Roles(ALL_READERS), (_req: Request, res: Response) => {
    ensureEmp006Database();
    const rows = db.prepare(`SELECT payload_json FROM emp006_reports ORDER BY created_at DESC LIMIT 30`).all() as Array<{ payload_json: string }>;
    res.json({ reports: rows.map((r) => JSON.parse(r.payload_json) as Emp006ReportRecord) });
  });

  app.get('/api/emp006/reports/:reportId/export/csv', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    ensureEmp006Database();
    const row = db.prepare(`SELECT payload_json FROM emp006_reports WHERE report_id = ?`).get(req.params.reportId) as { payload_json: string } | undefined;
    if (!row) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Report not found.' });
      return;
    }
    let report: Emp006ReportRecord;
    try {
      report = JSON.parse(row.payload_json) as Emp006ReportRecord;
    } catch {
      res.status(500).json({ error_code: 'EMP006_CORRUPT_REPORT', error: 'Stored report payload is invalid JSON.' });
      return;
    }
    const csv = exportReportAsCsv(report);
    const safeReportId = String(report.reportId || req.params.reportId || 'report').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'report';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeReportId}.csv"`);
    res.send(csv);
  });

  app.get('/api/emp006/reports/:reportId/export/pdf', requireAuth, requireEmp006Roles(ALL_READERS), (req: Request, res: Response) => {
    ensureEmp006Database();
    const row = db.prepare(`SELECT payload_json FROM emp006_reports WHERE report_id = ?`).get(req.params.reportId) as { payload_json: string } | undefined;
    if (!row) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: 'Report not found.' });
      return;
    }
    let report: Emp006ReportRecord;
    try {
      report = JSON.parse(row.payload_json) as Emp006ReportRecord;
    } catch {
      res.status(500).json({ error_code: 'EMP006_CORRUPT_REPORT', error: 'Stored report payload is invalid JSON.' });
      return;
    }
    const pdfBuffer = exportReportAsPdfBinary(report);
    const safeReportId = String(report.reportId || req.params.reportId || 'report').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'report';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeReportId}.pdf"`);
    res.send(pdfBuffer);
  });

  app.post('/api/emp006/reports/:reportId/explain', requireAuth, requireEmp006Roles(ALL_READERS), async (req: Request, res: Response) => {
    try {
      res.json(await generateOptionalGeminiExplanation(req.params.reportId));
    } catch (err) {
      res.status(404).json({ error_code: 'EMP006_NOT_FOUND', error: err instanceof Error ? err.message : 'Report not found' });
    }
  });

  // Institutional Handoff Contracts (EMP-001..005, EMP-010, MGR-002..004, EMP-014..015)
  app.post('/api/emp006/contracts/dispatch', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { targetEmployee?: string; datasetId?: string };
      if (!b.targetEmployee || !b.datasetId) {
        res.status(400).json({ error_code: 'EMP006_INVALID_CONTRACT_REQUEST', error: 'targetEmployee and datasetId are required.' });
        return;
      }
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const packet = buildInstitutionalContractPacket(b.targetEmployee, b.datasetId, req.user!.id, role);
      res.status(201).json(packet);
    } catch (err) {
      res.status(400).json({ error_code: 'EMP006_CONTRACT_ERROR', error: err instanceof Error ? err.message : 'Contract build failed' });
    }
  });

  app.post('/api/emp006/contracts/import', requireAuth, requireEmp006Roles(ANALYST_WRITERS), (req: Request, res: Response) => {
    try {
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const result = validateAndImportContractPacket((req.body || {}) as Record<string, unknown>, req.user!.id, role);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error_code: 'EMP006_CONTRACT_IMPORT_ERROR', error: err instanceof Error ? err.message : 'Import failed' });
    }
  });

  app.get('/api/emp006/contracts', requireAuth, requireEmp006Roles(ALL_READERS), (_req: Request, res: Response) => {
    ensureEmp006Database();
    const rows = db.prepare(`SELECT * FROM emp006_contracts ORDER BY created_at DESC LIMIT 50`).all() as Array<Record<string, unknown>>;
    res.json({
      contracts: rows.map((r) => ({
        packetId: r.packet_id,
        targetEmployee: r.target_employee,
        contractType: r.contract_type,
        datasetId: r.dataset_id,
        timeframe: r.timeframe,
        modelVersion: r.model_version,
        payloadHash: r.payload_hash,
        payload: JSON.parse(String(r.payload_json)),
        createdByUid: r.created_by_uid,
        createdAt: r.created_at,
      })),
    });
  });

  // Audit Log, Failure Log, RBAC Matrix & Transitions
  app.get('/api/emp006/audit', requireAuth, requireEmp006Roles(ALL_READERS), (_req: Request, res: Response) => {
    ensureEmp006Database();
    const logs = db.prepare(`SELECT * FROM emp006_audit_logs ORDER BY seq DESC LIMIT 100`).all();
    const transitions = db.prepare(`SELECT * FROM emp006_event_transitions ORDER BY created_at DESC LIMIT 100`).all();
    const failures = listEmp006FailureLog();
    const chain = verifyEmp006AuditChain();
    res.json({ chain, logs, transitions, failures });
  });

  app.post('/api/emp006/rbac/assign', requireAuth, requireEmp006Roles(['INSTITUTION_ADMIN']), (req: Request, res: Response) => {
    ensureEmp006Database();
    const b = (req.body || {}) as { userId?: string; emp006Role?: Emp006Role };
    const validRoles: Emp006Role[] = ['INSTITUTION_ADMIN', 'EMPLOYEE_006', 'AUDITOR', 'READ_ONLY_REVIEWER'];
    if (!b.userId || !b.emp006Role || !validRoles.includes(b.emp006Role)) {
      res.status(400).json({ error_code: 'EMP006_INVALID_RBAC', error: 'userId and valid emp006Role required.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO emp006_roles (user_id, emp006_role, assigned_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET emp006_role = excluded.emp006_role, assigned_by = excluded.assigned_by, updated_at = excluded.updated_at`
    ).run(b.userId, b.emp006Role, req.user!.id, now, now);
    appendEmp006AuditLog(req.user!.id, 'INSTITUTION_ADMIN', 'ASSIGN_EMP006_ROLE', b.userId, { emp006Role: b.emp006Role });
    res.json({ userId: b.userId, emp006Role: b.emp006Role, updatedAt: now });
  });

  // Executable 58-Test Acceptance Suite (Lazy import avoids circular import if tests import engines)
  app.post('/api/emp006/tests/run', requireAuth, requireEmp006Roles(ANALYST_WRITERS), async (req: Request, res: Response) => {
    try {
      const { runEmp006Suite58 } = await import('../tests/emp006TestRunner.ts');
      const role = resolveEmp006Role(req.user!.id, req.user!.role_id);
      const summary = runEmp006Suite58(req.user!.id, role);
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error_code: 'EMP006_TEST_SUITE_ERROR', error: err instanceof Error ? err.message : 'Test execution error' });
    }
  });
}
