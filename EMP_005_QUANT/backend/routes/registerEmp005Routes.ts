import type { Express, Request, Response } from 'express';
import { requireAuth, requireRole } from '../../../server/auth.ts';
import { db } from '../../../server/db.ts';
import { appendEmp005AuditLog, ensureEmp005Database } from '../../database/repositories/sqliteEmp005Repo.ts';
import type {
  Emp005ConflictPolicy,
  Emp005CostModelType,
  Emp005ReportType,
  Emp005StrategyRuleSpec,
  Emp005Timeframe,
} from '../../database/schemas/entities.ts';
import { executeAndPersistBacktest } from '../backtester/eventDrivenSimulator.ts';
import {
  buildSyntheticResearchXauusdCandles,
  importMarketDbToEmp005Dataset,
  parseEmp005CsvToCandles,
  persistEmp005Dataset,
} from '../data/dataValidationAndSpecs.ts';
import { updateRegimeConfig } from '../features/featureAndRegimeEngine.ts';
import {
  classifyBacktestFailures,
  dispatchInstitutionalHandoff,
  exportEmp005ReportCsv,
  generateEmp005Report,
  recordIndependentApprovalDecision,
  runEmp005MonitoringSnapshot,
  runPortfolioResearchComparison,
  verifyBacktestReproducibility,
} from '../governance/portfolioFailureAndHandoffEngine.ts';
import { probeEmp005PythonWorker } from '../integrations/pythonWorkerClient.ts';
import {
  createEmp005Hypothesis,
  createNewEmp005StrategyVersion,
  lockEmp005StrategyVersion,
  registerEmp005Strategy,
} from '../research/hypothesisAndStrategyEngine.ts';
import { getEmp005FullState } from '../state/emp005DashboardState.ts';
import {
  runMonteCarloSimulation,
  runParameterOptimization,
  runRobustnessStressSuite,
  runWalkForwardAnalysis,
  validateBacktestStatistically,
} from '../validation/statisticalAndValidationEngine.ts';
import { runAllEmp005VerificationTests } from '../../tests/emp005TestRunner.ts';

const EMP005_WRITE_ROLES = [
  'EMP_005',
  'MGR_002',
  'DIRECTOR',
  'CEO',
  'SUPER ADMIN',
];

export function registerEmp005Routes(app: Express): void {
  ensureEmp005Database();

  app.get('/api/emp005/state', requireAuth, async (_req: Request, res: Response) => {
    try {
      res.json(await getEmp005FullState());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load EMP-005 state.' });
    }
  });

  app.post('/api/emp005/datasets/import-csv', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { csvText?: string; timeframe?: Emp005Timeframe; datasetVersion?: string };
      if (!b.csvText) {
        res.status(400).json({ error: 'csvText is required.' });
        return;
      }
      if (b.csvText.length > 2_500_000) {
        res.status(413).json({ error: 'CSV payload exceeds 2.5MB limit.' });
        return;
      }
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp005Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error: 'Timeframe must be M15, H1, or H4 for XAUUSD.' });
        return;
      }
      const candles = parseEmp005CsvToCandles(b.csvText);
      const out = persistEmp005Dataset({
        datasetVersion: b.datasetVersion || `CSV-${tf}-${Date.now()}`,
        timeframe: tf,
        sourceName: 'CSV_USER_UPLOAD',
        originTag: 'IMPORTED_HISTORICAL',
        candles,
        actorId: req.user!.id,
        actorRole: req.user!.role_id,
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'CSV import failed.' });
    }
  });

  app.post('/api/emp005/datasets/import-market', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const tf = (((req.body?.timeframe as string) || 'M15').toUpperCase() as Emp005Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error: 'Timeframe must be M15, H1, or H4.' });
        return;
      }
      res.status(201).json(importMarketDbToEmp005Dataset(tf, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Market DB import failed.' });
    }
  });

  app.post('/api/emp005/datasets/sync-live', requireAuth, requireRole(EMP005_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      const tf = (((req.body?.timeframe as string) || 'M15').toUpperCase() as Emp005Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error: 'Timeframe must be M15, H1, or H4.' });
        return;
      }
      const { syncUnifiedXauusdTimeframes } = await import('../../../server/engines/unifiedMarketDataHub.ts');
      const syncResult = await syncUnifiedXauusdTimeframes({ timeframes: [tf], count: 240 });
      const imported = importMarketDbToEmp005Dataset(tf, req.user!.id, req.user!.role_id);
      res.status(201).json({ ...imported, unifiedSync: syncResult });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'Unified live XAUUSD sync failed for EMP-005.' });
    }
  });

  app.post('/api/emp005/datasets/generate-synthetic', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const count = Math.min(1200, Math.max(60, Number(req.body?.count ?? 260)));
      const seed = Number(req.body?.seed ?? 42);
      const tf = (((req.body?.timeframe as string) || 'M15').toUpperCase() as Emp005Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error: 'Timeframe must be M15, H1, or H4.' });
        return;
      }
      const candles = buildSyntheticResearchXauusdCandles(count, tf, seed, 'MIXED_TREND_RANGE');
      const out = persistEmp005Dataset({
        datasetVersion: `SYNTH-${tf}-${count}-S${seed}`,
        timeframe: tf,
        sourceName: 'SYNTHETIC_FIXTURE_GENERATOR',
        originTag: 'SYNTHETIC_TEST_DATA',
        candles,
        actorId: req.user!.id,
        actorRole: req.user!.role_id,
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Synthetic fixture generation failed.' });
    }
  });

  app.post('/api/emp005/datasets/:id/lock-split', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    ensureEmp005Database();
    const result = db.prepare(`UPDATE emp005_datasets SET split_locked = 1 WHERE dataset_id = ?`).run(req.params.id);
    if (result.changes === 0) {
      res.status(404).json({ error: `Dataset not found: ${req.params.id}` });
      return;
    }
    appendEmp005AuditLog(req.user!.id, req.user!.role_id, 'LOCK_DATASET_SPLIT', 'emp005_datasets', req.params.id, {
      datasetId: req.params.id,
      splitLocked: true,
    });
    res.json({ datasetId: req.params.id, splitLocked: true });
  });

  app.post('/api/emp005/hypotheses', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const out = createEmp005Hypothesis({
        projectId: b.projectId,
        title: String(b.title || ''),
        problemStatement: String(b.problemStatement || ''),
        mathematicalRationale: String(b.mathematicalRationale || ''),
        regimeAssumption: String(b.regimeAssumption || 'TRENDING_UP'),
        expectedFailureModes: Array.isArray(b.expectedFailureModes) ? b.expectedFailureModes : ['COST_ERODED'],
        actorId: req.user!.id,
        actorRole: req.user!.role_id,
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create hypothesis.' });
    }
  });

  app.post('/api/emp005/strategies', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const spec = req.body as Emp005StrategyRuleSpec;
      res.status(201).json(registerEmp005Strategy(spec, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register strategy.' });
    }
  });

  app.post('/api/emp005/strategies/:id/versions', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const { newVersion, spec } = req.body as { newVersion: string; spec: Emp005StrategyRuleSpec };
      res.status(201).json(createNewEmp005StrategyVersion(req.params.id, newVersion, spec, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create strategy version.' });
    }
  });

  app.post('/api/emp005/strategies/:id/lock', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const version = String(req.body?.version || '1.0.0');
      lockEmp005StrategyVersion(req.params.id, version, req.user!.id, req.user!.role_id);
      res.json({ strategyId: req.params.id, version, locked: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to lock strategy version.' });
    }
  });

  app.put('/api/emp005/regime-config', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      res.json(updateRegimeConfig(req.body || {}, req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update regime config.' });
    }
  });

  app.post('/api/emp005/backtests/run', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const out = executeAndPersistBacktest({
        strategyId: String(b.strategyId || 'EMP5-STRAT-001'),
        strategyVersion: b.strategyVersion,
        datasetId: String(b.datasetId || ''),
        specId: String(b.specId || 'SPEC-XAUUSD-V1'),
        costModel: (b.costModel || 'REALISTIC_BROKER_SPEC_MODEL') as Emp005CostModelType,
        conflictPolicy: (b.conflictPolicy || 'CONSERVATIVE_SL_FIRST') as Emp005ConflictPolicy,
        splitType: b.splitType || 'FULL_RESEARCH',
        randomSeed: Number(b.randomSeed ?? 42),
        overrideParams: b.overrideParams,
        actorId: req.user!.id,
        actorRole: req.user!.role_id,
      });
      res.status(201).json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Backtest failed.';
      res.status(msg.includes('BLOCKED_') ? 422 : 400).json({ error: msg });
    }
  });

  app.get('/api/emp005/backtests/:id/details', requireAuth, (req: Request, res: Response) => {
    ensureEmp005Database();
    const bt = db.prepare(`SELECT * FROM emp005_backtests WHERE backtest_id = ?`).get(req.params.id);
    if (!bt) {
      res.status(404).json({ error: 'Backtest not found.' });
      return;
    }
    const orders = db.prepare(`SELECT * FROM emp005_orders WHERE backtest_id = ? ORDER BY sequence_number ASC`).all(req.params.id);
    const fills = db.prepare(`SELECT * FROM emp005_fills WHERE backtest_id = ? ORDER BY sequence_number ASC`).all(req.params.id);
    const trades = db.prepare(`SELECT * FROM emp005_trades WHERE backtest_id = ? ORDER BY rowid ASC`).all(req.params.id);
    res.json({ backtest: bt, orders, fills, trades });
  });

  app.post('/api/emp005/validation/statistics', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      res.json(
        validateBacktestStatistically({
          backtestId: String(req.body?.backtestId || ''),
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Statistical validation failed.' });
    }
  });

  app.post('/api/emp005/validation/walk-forward', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.json(
        runWalkForwardAnalysis({
          strategyId: String(b.strategyId || 'EMP5-STRAT-001'),
          datasetId: String(b.datasetId || ''),
          specId: String(b.specId || 'SPEC-XAUUSD-V1'),
          mode: b.mode === 'EXPANDING' ? 'EXPANDING' : 'ROLLING',
          windowsCount: Number(b.windowsCount ?? 4),
          costModel: b.costModel,
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Walk-Forward failed.' });
    }
  });

  app.post('/api/emp005/optimization/run', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.json(
        runParameterOptimization({
          strategyId: String(b.strategyId || 'EMP5-STRAT-001'),
          datasetId: String(b.datasetId || ''),
          specId: String(b.specId || 'SPEC-XAUUSD-V1'),
          method: b.method || 'GRID',
          costModel: b.costModel,
          randomSeed: Number(b.randomSeed ?? 42),
          maxTrials: Number(b.maxTrials ?? 12),
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Optimization failed.' });
    }
  });

  app.post('/api/emp005/validation/stress', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.json(
        runRobustnessStressSuite({
          strategyId: String(b.strategyId || 'EMP5-STRAT-001'),
          datasetId: String(b.datasetId || ''),
          specId: String(b.specId || 'SPEC-XAUUSD-V1'),
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Stress test failed.' });
    }
  });

  app.post('/api/emp005/validation/monte-carlo', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.json(
        runMonteCarloSimulation({
          backtestId: String(b.backtestId || ''),
          simulationsCount: Number(b.simulationsCount ?? 1000),
          mode: b.mode || 'BLOCK_BOOTSTRAP',
          blockSize: Number(b.blockSize ?? 3),
          randomSeed: Number(b.randomSeed ?? 42),
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Monte Carlo failed.' });
    }
  });

  app.post('/api/emp005/portfolio/correlate', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      res.json(
        runPortfolioResearchComparison({
          backtestIds: Array.isArray(req.body?.backtestIds) ? req.body.backtestIds : [],
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Portfolio correlation failed.' });
    }
  });

  app.post('/api/emp005/failures/classify', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      res.json(classifyBacktestFailures(String(req.body?.backtestId || ''), req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failure classification failed.' });
    }
  });

  app.post('/api/emp005/reproducibility/verify', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      res.json(verifyBacktestReproducibility(String(req.body?.backtestId || ''), req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reproducibility verification failed.' });
    }
  });

  app.get('/api/emp005/monitoring', requireAuth, async (_req: Request, res: Response) => {
    try {
      res.json(await runEmp005MonitoringSnapshot());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Monitoring snapshot failed.' });
    }
  });

  app.post('/api/emp005/reports/generate', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.status(201).json(
        generateEmp005Report({
          reportType: b.reportType as Emp005ReportType,
          strategyId: b.strategyId,
          datasetId: b.datasetId,
          backtestId: b.backtestId,
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Report generation failed.' });
    }
  });

  app.get('/api/emp005/reports/:id/export.csv', requireAuth, (req: Request, res: Response) => {
    try {
      const csv = exportEmp005ReportCsv(req.params.id);
      const safeFileId = String(req.params.id).replace(/[^A-Za-z0-9._-]/g, '_') || 'emp005_report';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileId}.csv"`);
      res.send(csv);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Report export failed.' });
    }
  });

  app.post('/api/emp005/handoffs', requireAuth, requireRole(EMP005_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.status(201).json(
        dispatchInstitutionalHandoff({
          targetUnit: b.targetUnit || 'MGR-002',
          strategyId: String(b.strategyId || 'EMP5-STRAT-001'),
          summary: String(b.summary || 'Research handoff package'),
          metricsPayload: b.metricsPayload || {},
          idempotencyKey: typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined,
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Handoff dispatch failed.' });
    }
  });

  app.post('/api/emp005/approvals', requireAuth, (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      res.status(201).json(
        recordIndependentApprovalDecision({
          targetType: b.targetType || 'STRATEGY',
          targetId: String(b.targetId || 'EMP5-STRAT-001'),
          decision: b.decision || 'APPROVED',
          notes: String(b.notes || 'Independent governance review'),
          actorId: req.user!.id,
          actorRole: req.user!.role_id,
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Approval rejected.';
      res.status(msg.includes('403_') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/emp005/python-worker/probe', requireAuth, async (req: Request, res: Response) => {
    const rawOverride = typeof req.body?.overrideUrl === 'string' ? req.body.overrideUrl.trim() : undefined;
    if (rawOverride && !EMP005_WRITE_ROLES.includes(req.user!.role_id.toUpperCase())) {
      res.status(403).json({
        error_code: 'ERR_RBAC_FORBIDDEN',
        error: 'Only authorized operators/admins may supply a custom worker overrideUrl.',
      });
      return;
    }
    res.json(await probeEmp005PythonWorker(rawOverride));
  });

  app.post('/api/emp005/tests/run', requireAuth, requireRole(EMP005_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      res.json(await runAllEmp005VerificationTests(req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'EMP-005 test suite failed.' });
    }
  });

  // HARD MANDATE RESTRICTION: EMP-005 HAS ZERO REAL TRADING AUTHORITY
  app.post('/api/emp005/execute-order', requireAuth, (_req: Request, res: Response) => {
    res.status(403).json({
      error_code: 'EMP005_NO_LIVE_TRADING_AUTHORITY',
      error: 'ABSOLUTE RESTRICTION: EMP-005 has ZERO live trading authority. Only historical simulation and research paper simulation are permitted.',
    });
  });
}
