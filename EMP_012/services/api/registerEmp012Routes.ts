/**
 * EMP-012 – Versioned Express REST API (`/api/v1/emp012/*` & dedicated `/api/v1/*` analytics routes)
 * Enforces Zod validation, RBAC, sliding-window rate limiting, fail-closed prohibitions,
 * async Monte Carlo/Walk-Forward job runner, and verified-record-only Gemini explanations.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { requireAuth } from '../../../server/auth.ts';
import { generateInstitutionalGeminiContent, getConfiguredGeminiApiKey } from '../../../server/engines/geminiEngine.ts';
import { getUnifiedMarketHealth } from '../../../server/engines/unifiedMarketDataHub.ts';
import { createBoundedRateLimiter } from '../../../server/security/boundedRateLimiter.ts';
import {
  EMP012_IDENTITY,
  OFFICIAL_16_GATES,
  OFFICIAL_26_UI_PAGES,
  OFFICIAL_30_ENGINES,
} from '../../config/constants.ts';
import {
  DatasetAnalysisRequestSchema,
  DatasetPreviewImportSchema,
  EscalationRequestSchema,
  GateSignOffSchema,
  GeminiExplainRequestSchema,
  MonteCarloRequestSchema,
  OutOfSampleRequestSchema,
  ReportGenerateSchema,
  RobustnessRequestSchema,
  VarCvarRequestSchema,
  WalkForwardRequestSchema,
  XauusdSpecInputSchema,
} from '../../schemas/index.ts';
import type { QuantitativeDatasetRecord } from '../../types/index.ts';
import { runEngine001Statistical } from '../../engines/statistical/index.ts';
import { runEngine003Expectancy } from '../../engines/expectancy/index.ts';
import { runEngine006Drawdown } from '../../engines/drawdown/index.ts';
import { runEngine007LosingStreak } from '../../engines/losing-streak/index.ts';
import { runEngine009MonteCarlo } from '../../engines/monte-carlo/index.ts';
import { runEngine010RiskOfRuin } from '../../engines/risk-of-ruin/index.ts';
import { runEngine011Var } from '../../engines/var/index.ts';
import { runEngine012Cvar } from '../../engines/cvar/index.ts';
import { runEngine016OutOfSample } from '../../engines/out-of-sample/index.ts';
import { runEngine017WalkForward } from '../../engines/walk-forward/index.ts';
import { runEngine018ParameterSensitivity } from '../../engines/parameter-sensitivity/index.ts';
import { runEngine026Robustness } from '../../engines/robustness/index.ts';
import { runEngine027TransactionCost } from '../../engines/transaction-cost/index.ts';
import { runEngine029IndependentRecalculation } from '../../engines/independent-recalculation/index.ts';
import { runAll30Emp012Engines } from '../../engines/registry.ts';
import {
  appendEmp012AuditEvent,
  ensureEmp012Database,
  getEmp012Dataset,
  getEmp012GateDecisionsMap,
  getEmp012Job,
  getEmp012Spec,
  listEmp012Alerts,
  listEmp012AuditEvents,
  listEmp012Datasets,
  listEmp012Escalations,
  listEmp012Jobs,
  listEmp012Reports,
  listEmp012Specs,
  loadDeterministicBenchmarkDataset,
  saveEmp012Alert,
  saveEmp012Dataset,
  saveEmp012Escalation,
  saveEmp012GateDecision,
  saveEmp012Job,
  saveEmp012Report,
  saveEmp012Spec,
  verifyEmp012AuditChain,
} from '../../database/repositories/sqliteEmp012Repo.ts';
import {
  canApproveGate,
  forbidEmp012ProhibitedOperation,
  getPermissionsForEmp012Role,
  hasEmp012Permission,
  mapInstitutionalRoleToEmp012Role,
} from '../governance/rbac.ts';
import {
  buildXauusdCentSpec,
  parseCsvRows,
  previewAndValidateDataset,
} from '../ingestion/index.ts';
import { getEmp012IntegrationContracts } from '../integrations/contracts.ts';
import { cancelSimulationJob, enqueueAsyncJob } from '../jobs/jobRunner.ts';
import { sha256Hex } from '../../utils/math.ts';

const emp012RateLimiter = createBoundedRateLimiter({ windowMs: 60_000, maxEntries: 2000 });
function allowRate(actorId: string, maxPerMin = 120): boolean {
  return emp012RateLimiter.allow(actorId, maxPerMin);
}

function getActor(req: Request): { actorId: string; roleId: string } {
  return {
    actorId: req.user?.id || 'UNKNOWN',
    roleId: req.user?.role_id || 'VIEWER',
  };
}

function resolveDatasetOrThrow(datasetId?: string): QuantitativeDatasetRecord | null {
  if (datasetId) return getEmp012Dataset(datasetId);
  const all = listEmp012Datasets();
  if (all.length === 0) return null;
  return getEmp012Dataset(all[0].datasetId);
}

export function registerEmp012Routes(app: Express): void {
  ensureEmp012Database();

  // 1. Health & Governance Overview
  app.get('/api/v1/emp012/health', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    const chain = verifyEmp012AuditChain();
    res.json({
      status: 'OK',
      identity: EMP012_IDENTITY,
      mappedRole: mapInstitutionalRoleToEmp012Role(actor.roleId),
      permissions: getPermissionsForEmp012Role(mapInstitutionalRoleToEmp012Role(actor.roleId)),
      enginesCount: OFFICIAL_30_ENGINES.length,
      gatesCount: OFFICIAL_16_GATES.length,
      uiPagesCount: OFFICIAL_26_UI_PAGES.length,
      auditChain: chain,
      datasetsCount: listEmp012Datasets().length,
      specsCount: listEmp012Specs().length,
      geminiConfigured: Boolean(getConfiguredGeminiApiKey()),
    });
  });

  // 2. Full Workbench Overview (Runs all 30 engines + 16 gates for active/selected dataset)
  app.get('/api/v1/emp012/overview', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    const requestedDatasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
    const seed = Number(req.query.seed) > 0 ? Number(req.query.seed) : 42012;
    const dataset = resolveDatasetOrThrow(requestedDatasetId);
    const specs = listEmp012Specs();
    const datasets = listEmp012Datasets();
    const auditChain = verifyEmp012AuditChain();

    if (!dataset) {
      res.json({
        identity: EMP012_IDENTITY,
        actorRole: mapInstitutionalRoleToEmp012Role(actor.roleId),
        hasDataset: false,
        dataset: null,
        spec: specs[0] ?? null,
        datasets,
        specs,
        enginesRegistry: OFFICIAL_30_ENGINES,
        gatesCatalog: OFFICIAL_16_GATES,
        uiPages: OFFICIAL_26_UI_PAGES,
        analysis: null,
        integrations: getEmp012IntegrationContracts(null),
        unifiedMarketContext: getUnifiedMarketHealth(),
        jobs: listEmp012Jobs(20),
        alerts: listEmp012Alerts(),
        escalations: listEmp012Escalations(),
        reports: listEmp012Reports(),
        auditLogs: listEmp012AuditEvents(50),
        auditChain,
      });
      return;
    }

    const spec = getEmp012Spec(dataset.specId);
    const approvals = getEmp012GateDecisionsMap(dataset.datasetId);
    const analysis = runAll30Emp012Engines({
      dataset,
      spec,
      seed,
      mcIterations: 1000,
      existingApprovals: approvals,
    });

    res.json({
      identity: EMP012_IDENTITY,
      actorRole: mapInstitutionalRoleToEmp012Role(actor.roleId),
      hasDataset: true,
      dataset: {
        ...dataset,
        tradesPreview: dataset.trades.slice(0, 120),
      },
      spec,
      datasets,
      specs,
      enginesRegistry: OFFICIAL_30_ENGINES,
      gatesCatalog: OFFICIAL_16_GATES,
      uiPages: OFFICIAL_26_UI_PAGES,
      analysis,
      integrations: getEmp012IntegrationContracts(analysis.computedAtIso),
      unifiedMarketContext: getUnifiedMarketHealth(),
      jobs: listEmp012Jobs(20),
      alerts: listEmp012Alerts(),
      escalations: listEmp012Escalations(),
      reports: listEmp012Reports(),
      auditLogs: listEmp012AuditEvents(50),
      auditChain,
    });
  });

  // 3. Load Deterministic Benchmark Fixture (explicit user action only; BACKTEST tagged)
  app.post('/api/v1/emp012/datasets/benchmark', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'IMPORT_DATASET')) {
      res.status(403).json({ error_code: 'ERR_FORBIDDEN', error: 'Dataset import not permitted for role.' });
      return;
    }
    const { spec, dataset } = loadDeterministicBenchmarkDataset(actor.actorId);
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: 'LOAD_BENCHMARK_DATASET',
      targetType: 'DATASET',
      targetId: dataset.datasetId,
      outcome: 'SUCCESS',
      details: { specId: spec.specId, tradeCount: dataset.tradeCount, dataScope: dataset.dataScope },
    });
    res.status(201).json({ spec, dataset });
  });

  // 4. XAUUSD & Cent Specification Registry
  app.get('/api/v1/emp012/specs', requireAuth, (_req: Request, res: Response) => {
    res.json({ specs: listEmp012Specs() });
  });

  app.post('/api/v1/emp012/specs', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'REGISTER_SPEC')) {
      res.status(403).json({ error_code: 'ERR_FORBIDDEN', error: 'Spec registration not permitted.' });
      return;
    }
    const parsed = XauusdSpecInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const spec = buildXauusdCentSpec(parsed.data);
    saveEmp012Spec(spec, actor.actorId);
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: 'REGISTER_XAUUSD_CENT_SPEC',
      targetType: 'SPEC',
      targetId: spec.specId,
      outcome: spec.isVerified ? 'SUCCESS' : 'BLOCKED',
      details: { validationStatus: spec.validationStatus, blockingReasons: spec.blockingReasons },
    });
    res.status(201).json({ spec });
  });

  // 5. Dataset Preview, Validation & Confirmed Import (2-step safe ingestion)
  app.get('/api/v1/emp012/datasets', requireAuth, (_req: Request, res: Response) => {
    res.json({ datasets: listEmp012Datasets() });
  });

  app.post('/api/v1/emp012/datasets/upload', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!allowRate(actor.actorId, 40)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'Rate limit exceeded.' });
      return;
    }
    if (!hasEmp012Permission(actor.roleId, 'IMPORT_DATASET')) {
      res.status(403).json({ error_code: 'ERR_FORBIDDEN', error: 'Import forbidden for role.' });
      return;
    }

    const parsed = DatasetPreviewImportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const data = parsed.data;
    const spec = getEmp012Spec(data.specId);
    if (!spec) {
      res.status(400).json({
        error_code: 'ERR_SPEC_NOT_FOUND',
        error: `XAUUSD spec '${data.specId}' does not exist. Register spec first.`,
      });
      return;
    }
    if (!spec.isVerified || spec.validationStatus !== 'VERIFIED') {
      res.status(422).json({
        error_code: 'ERR_UNVERIFIED_CENT_SPEC_BLOCKED',
        error: 'Specification is unverified or incomplete (Cent conversion/contract/tick must be verified).',
        blockingReasons: spec.blockingReasons,
      });
      return;
    }
    if (spec.accountCurrency !== 'UNKNOWN' && spec.accountCurrency !== data.accountCurrency) {
      res.status(422).json({
        error_code: 'ERR_SPEC_CURRENCY_MISMATCH',
        error: `Dataset currency '${data.accountCurrency}' mismatches spec currency '${spec.accountCurrency}'.`,
      });
      return;
    }

    let rawRows: Array<Record<string, unknown>> = [];
    let rawText = '';
    if (data.format === 'CSV' && data.rawContent) {
      rawText = data.rawContent;
      rawRows = parseCsvRows(data.rawContent);
    } else if (data.trades) {
      rawRows = data.trades;
      rawText = JSON.stringify(data.trades);
    } else if (data.rawContent) {
      rawText = data.rawContent;
      try {
        const j = JSON.parse(data.rawContent);
        rawRows = Array.isArray(j) ? j : Array.isArray(j.trades) ? j.trades : [];
      } catch {
        res.status(400).json({ error_code: 'ERR_INVALID_JSON', error: 'Invalid JSON rawContent.' });
        return;
      }
    }

    const preview = previewAndValidateDataset({
      rawRows: rawRows as any,
      rawCandles: data.candles,
      rawFileTextForHash: rawText,
      strategyId: data.strategyId,
      timeframe: data.timeframe,
      dataScope: data.dataScope,
      expectedCurrency: data.accountCurrency,
      initialEquity: data.initialEquity,
    });

    if (!data.confirmImport) {
      res.json({
        mode: 'PREVIEW_ONLY',
        readyToConfirm: preview.validationReport.validForImport,
        validationReport: preview.validationReport,
        sampleNormalizedTrades: preview.normalizedTrades.slice(0, 10),
      });
      return;
    }

    if (!preview.validationReport.validForImport) {
      res.status(422).json({
        error_code: 'ERR_DATASET_VALIDATION_FAILED',
        error: 'Dataset has blocking cleaning/integrity errors and cannot be imported.',
        validationReport: preview.validationReport,
      });
      return;
    }

    const sameNameDatasets = listEmp012Datasets().filter((d) => d.name === data.name);
    if (sameNameDatasets.length > 0 && !data.replaceExisting) {
      res.status(409).json({
        error_code: 'ERR_DATASET_VERSION_CONFLICT',
        error: `Dataset "${data.name}" already exists (v${Math.max(...sameNameDatasets.map((d) => d.version))}). Set replaceExisting=true to create a new versioned revision.`,
      });
      return;
    }
    const maxVersion = sameNameDatasets.reduce((m, d) => Math.max(m, d.version), 0);
    const version = maxVersion + 1;
    const datasetId = `DS_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const record: QuantitativeDatasetRecord = {
      datasetId,
      version,
      name: data.name,
      strategyId: data.strategyId,
      instrument: 'XAUUSD',
      timeframe: data.timeframe,
      dataScope: data.dataScope,
      accountCurrency: data.accountCurrency,
      initialEquity: data.initialEquity,
      specId: spec.specId,
      rawFileHash: preview.validationReport.fileSha256,
      datasetHash: preview.validationReport.normalizedSha256,
      tradeCount: preview.normalizedTrades.length,
      startTimeIso: preview.normalizedTrades[0].openTimeIso,
      endTimeIso: preview.normalizedTrades[preview.normalizedTrades.length - 1].closeTimeIso,
      costQualitySummary: {
        actualCount: preview.normalizedTrades.filter((t) => t.costProvenance === 'ACTUAL').length,
        estimatedCount: preview.normalizedTrades.filter((t) => t.costProvenance === 'ESTIMATED').length,
        assumedCount: preview.normalizedTrades.filter((t) => t.costProvenance === 'ASSUMED').length,
        missingCount: preview.normalizedTrades.filter((t) => t.costProvenance === 'MISSING').length,
      },
      validationReport: preview.validationReport,
      trades: preview.normalizedTrades,
      candles: preview.normalizedCandles,
      createdBy: actor.actorId,
      createdAtIso: new Date().toISOString(),
    };

    saveEmp012Dataset(record);
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: 'CONFIRM_IMPORT_DATASET',
      targetType: 'DATASET',
      targetId: datasetId,
      outcome: 'SUCCESS',
      details: { version, tradeCount: record.tradeCount, datasetHash: record.datasetHash },
    });

    res.status(201).json({ mode: 'IMPORTED', dataset: record });
  });

  // 6. Dedicated Engine Analytics Endpoints (/api/v1/analysis/* + /api/v1/emp012/analysis/*)
  const extractReturnsAndTrades = (body: Record<string, unknown>) => {
    const parsed = DatasetAnalysisRequestSchema.safeParse(body);
    if (!parsed.success) return { error: parsed.error.flatten() };
    if (parsed.data.returns && parsed.data.returns.length > 0) {
      return {
        returns: parsed.data.returns,
        trades: [],
        equityCurve: parsed.data.equityCurve,
        initialEquity: parsed.data.initialEquity ?? 10_000,
      };
    }
    const ds = resolveDatasetOrThrow(parsed.data.datasetId);
    if (!ds) return { error: 'Dataset not found.' };
    const pnls = ds.trades.map((t) => t.netPnl);
    const eq = [ds.initialEquity];
    let cur = ds.initialEquity;
    for (const p of pnls) {
      cur += p;
      eq.push(cur);
    }
    return {
      returns: pnls,
      trades: ds.trades,
      equityCurve: parsed.data.equityCurve ?? eq,
      initialEquity: ds.initialEquity,
      dataset: ds,
    };
  };

  app.post('/api/v1/analysis/expectancy', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const ctx = extractReturnsAndTrades(req.body || {});
    if ('error' in ctx) {
      res.status(400).json({ error_code: 'ERR_INVALID_INPUT', details: ctx.error });
      return;
    }
    res.json(runEngine003Expectancy(ctx.trades, ctx.returns));
  });

  app.post('/api/v1/analysis/statistics', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const ctx = extractReturnsAndTrades(req.body || {});
    if ('error' in ctx) {
      res.status(400).json({ error_code: 'ERR_INVALID_INPUT', details: ctx.error });
      return;
    }
    res.json({
      statistical: runEngine001Statistical(ctx.trades, ctx.returns),
      costSensitivity: ctx.trades.length > 0 ? runEngine027TransactionCost(ctx.trades) : null,
      streaks: runEngine007LosingStreak(ctx.returns),
    });
  });

  app.post('/api/v1/analysis/drawdown', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const ctx = extractReturnsAndTrades(req.body || {});
    if ('error' in ctx) {
      res.status(400).json({ error_code: 'ERR_INVALID_INPUT', details: ctx.error });
      return;
    }
    const eq = ctx.equityCurve && ctx.equityCurve.length > 0 ? ctx.equityCurve : [ctx.initialEquity];
    res.json(runEngine006Drawdown(eq));
  });

  app.post('/api/v1/analysis/risk-of-ruin', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const ctx = extractReturnsAndTrades(req.body || {});
    if ('error' in ctx) {
      res.status(400).json({ error_code: 'ERR_INVALID_INPUT', details: ctx.error });
      return;
    }
    res.json(
      runEngine010RiskOfRuin(ctx.returns, {
        initialCapital: ctx.initialEquity,
        seed: Number(req.body?.seed) || 42012,
        iterations: Number(req.body?.iterations) || 1500,
      })
    );
  });

  app.post('/api/v1/analysis/var', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const parsed = VarCvarRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = parsed.data.returns ? null : resolveDatasetOrThrow(parsed.data.datasetId);
    const series = parsed.data.returns ?? ds?.trades.map((t) => t.netPnl) ?? [];
    res.json(
      runEngine011Var(series, {
        confidenceLevel: parsed.data.confidenceLevel,
        capitalBase: ds?.initialEquity ?? parsed.data.capitalBase,
        seed: parsed.data.seed,
        simulationIterations: parsed.data.simulationIterations,
      })
    );
  });

  app.post('/api/v1/analysis/cvar', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const parsed = VarCvarRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = parsed.data.returns ? null : resolveDatasetOrThrow(parsed.data.datasetId);
    const series = parsed.data.returns ?? ds?.trades.map((t) => t.netPnl) ?? [];
    res.json(
      runEngine012Cvar(series, {
        confidenceLevel: parsed.data.confidenceLevel,
        capitalBase: ds?.initialEquity ?? parsed.data.capitalBase,
        seed: parsed.data.seed,
      })
    );
  });

  // 7. Monte Carlo & Async Jobs
  app.post('/api/v1/simulations/monte-carlo', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_SIMULATION')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_SIMULATION permission required.' });
      return;
    }
    if (!allowRate(actor.actorId, 40)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'Rate limit exceeded.' });
      return;
    }
    const parsed = MonteCarloRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const cfg = parsed.data;
    const ds = cfg.returns ? null : resolveDatasetOrThrow(cfg.datasetId);
    const series = cfg.returns ?? ds?.trades.map((t) => t.netPnl) ?? [];
    if (series.length === 0) {
      res.status(422).json({ error_code: 'ERR_EMPTY_SERIES', error: 'No trade returns available.' });
      return;
    }
    const initCap = ds?.initialEquity ?? cfg.initialCapital;

    if (cfg.runAsync) {
      const job = enqueueAsyncJob({
        datasetId: ds?.datasetId ?? 'INLINE_SERIES',
        strategyId: ds?.strategyId ?? cfg.strategyId ?? 'INLINE',
        jobType: 'MONTE_CARLO',
        seed: cfg.seed,
        config: { ...cfg, initialCapital: initCap },
        requestedBy: actor.actorId,
        callbacks: { saveJob: saveEmp012Job, getJob: getEmp012Job },
        worker: () => runEngine009MonteCarlo(series, { ...cfg, initialCapital: initCap }),
      });
      res.status(202).json({ async: true, job });
      return;
    }

    const result = runEngine009MonteCarlo(series, { ...cfg, initialCapital: initCap });
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: 'RUN_MONTE_CARLO',
      targetType: 'SIMULATION',
      targetId: ds?.datasetId ?? 'INLINE',
      outcome: 'SUCCESS',
      details: { mode: cfg.mode, iterations: cfg.iterations, seed: cfg.seed },
    });
    res.json(result);
  });

  app.get('/api/v1/emp012/jobs/:jobId', requireAuth, (req: Request, res: Response) => {
    const job = getEmp012Job(req.params.jobId);
    if (!job) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Simulation job not found.' });
      return;
    }
    res.json({ job });
  });

  app.post('/api/v1/emp012/jobs/:jobId/cancel', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_SIMULATION')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_SIMULATION permission required to cancel jobs.' });
      return;
    }
    const updated = cancelSimulationJob(req.params.jobId, { saveJob: saveEmp012Job, getJob: getEmp012Job });
    if (!updated) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Job not found.' });
      return;
    }
    res.json({ job: updated });
  });

  // 8. Validation Endpoints (OOS, Walk-Forward, Robustness, Independent Recalculation)
  app.post('/api/v1/validation/out-of-sample', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const parsed = OutOfSampleRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = getEmp012Dataset(parsed.data.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    res.json(
      runEngine016OutOfSample(ds.trades, {
        inSampleRatio: parsed.data.inSampleRatio,
        initialEquity: ds.initialEquity,
      })
    );
  });

  app.post('/api/v1/validation/walk-forward', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const parsed = WalkForwardRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = getEmp012Dataset(parsed.data.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    res.json(
      runEngine017WalkForward(ds.trades, {
        mode: parsed.data.mode,
        folds: parsed.data.folds,
        oosFraction: parsed.data.oosFraction,
      })
    );
  });

  app.post('/api/v1/validation/robustness', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const parsed = RobustnessRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = getEmp012Dataset(parsed.data.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    const paramGridEnv = parsed.data.parameterGrid
      ? runEngine018ParameterSensitivity(parsed.data.parameterGrid)
      : null;
    res.json({
      robustness: runEngine026Robustness(ds.trades, {
        removeTopCount: parsed.data.removeTopCount,
        plateauFraction: paramGridEnv?.metrics.plateauStabilityFraction ?? null,
      }),
      costSensitivity: runEngine027TransactionCost(ds.trades, {
        multipliers: parsed.data.costMultipliers,
      }),
      parameterSensitivity: paramGridEnv,
    });
  });

  app.post('/api/v1/validation/independent-recalculation', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RUN_ANALYSIS')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'RUN_ANALYSIS permission required.' });
      return;
    }
    const ds = resolveDatasetOrThrow(req.body?.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    res.json(runEngine029IndependentRecalculation(ds.trades, ds.initialEquity));
  });

  // 9. Institutional Gates Sign-Off (Strict Separation of Duties: EMP-012 self-approval -> 403)
  app.post('/api/v1/emp012/gates/decide', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    const parsed = GateSignOffSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const gateDef = OFFICIAL_16_GATES.find((g) => g.gateId === parsed.data.gateId);
    if (!gateDef) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Unknown gateId.' });
      return;
    }
    const check = canApproveGate(actor.roleId, gateDef.approvingAuthority);
    if (!check.allowed) {
      appendEmp012AuditEvent({
        actorId: actor.actorId,
        actorRole: actor.roleId,
        action: 'ATTEMPT_GATE_APPROVAL',
        targetType: 'GATE',
        targetId: gateDef.gateId,
        outcome: 'DENIED',
        details: { reason: check.reason },
      });
      res.status(403).json({ error_code: 'ERR_SEPARATION_OF_DUTIES_FORBIDDEN', error: check.reason });
      return;
    }

    saveEmp012GateDecision({
      datasetId: parsed.data.datasetId,
      gateId: parsed.data.gateId,
      approvalStatus: parsed.data.decision,
      approvedBy: actor.actorId,
      approvedRole: check.mappedRole,
      decisionNote: parsed.data.decisionNote,
    });
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: `GATE_${parsed.data.decision}`,
      targetType: 'GATE',
      targetId: parsed.data.gateId,
      outcome: 'SUCCESS',
      details: { datasetId: parsed.data.datasetId, note: parsed.data.decisionNote },
    });
    res.json({ status: 'OK', gateId: parsed.data.gateId, decision: parsed.data.decision });
  });

  // 10. Escalations, Alerts, Reports & Audit Trail
  app.post('/api/v1/institutional/escalations', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'RAISE_ESCALATION')) {
      res.status(403).json({ error_code: 'ERR_FORBIDDEN', error: 'Role cannot raise escalation.' });
      return;
    }
    const parsed = EscalationRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const esc = saveEmp012Escalation({
      ...parsed.data,
      evidenceSummary: parsed.data.evidenceSummary ?? {},
      createdBy: actor.actorId,
    });
    const alertId = `ALT12_${Date.now()}`;
    saveEmp012Alert({
      alertId,
      datasetId: parsed.data.datasetId,
      strategyId: 'ACTIVE',
      severity: parsed.data.severity,
      sourceEngine: 'ENG-030',
      title: `Escalation to ${parsed.data.targetAuthority}`,
      message: parsed.data.reason,
      status: 'OPEN',
      createdAtIso: new Date().toISOString(),
      acknowledgedBy: null,
    });
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: 'RAISE_INSTITUTIONAL_ESCALATION',
      targetType: 'ESCALATION',
      targetId: String(esc.escalationId),
      outcome: 'SUCCESS',
      details: parsed.data,
    });
    res.status(201).json({ escalation: esc });
  });

  app.post('/api/v1/emp012/reports/generate', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'GENERATE_REPORT')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'GENERATE_REPORT permission required.' });
      return;
    }
    const parsed = ReportGenerateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = getEmp012Dataset(parsed.data.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    const spec = getEmp012Spec(ds.specId);
    const approvals = getEmp012GateDecisionsMap(ds.datasetId);
    const full = runAll30Emp012Engines({
      dataset: ds,
      spec,
      seed: parsed.data.seed,
      existingApprovals: approvals,
    });

    const reportId = `RPT12_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const createdAtIso = new Date().toISOString();
    const payload = {
      identity: EMP012_IDENTITY,
      datasetMeta: {
        datasetId: ds.datasetId,
        version: ds.version,
        dataScope: ds.dataScope,
        tradeCount: ds.tradeCount,
        datasetHash: ds.datasetHash,
      },
      spec,
      summaryEngines: full.engines,
      gates: full.gates,
    };
    const reportHash = sha256Hex(payload);
    const report = {
      reportId,
      datasetId: ds.datasetId,
      strategyId: ds.strategyId,
      reportType: parsed.data.reportType,
      title: parsed.data.title ?? `${parsed.data.reportType} — ${ds.name}`,
      datasetHash: ds.datasetHash,
      specHash: spec?.specHash ?? 'UNVERIFIED',
      codeVersion: EMP012_IDENTITY.version,
      reportHash,
      payload,
      createdBy: actor.actorId,
      createdAtIso,
    };
    saveEmp012Report(report);
    appendEmp012AuditEvent({
      actorId: actor.actorId,
      actorRole: actor.roleId,
      action: 'GENERATE_QUANT_REPORT',
      targetType: 'REPORT',
      targetId: reportId,
      outcome: 'SUCCESS',
      details: { reportType: parsed.data.reportType, reportHash },
    });
    res.status(201).json({ report });
  });

  app.get('/api/v1/emp012/audit', requireAuth, (_req: Request, res: Response) => {
    res.json({
      auditChain: verifyEmp012AuditChain(),
      events: listEmp012AuditEvents(150),
    });
  });

  // 11. Verified-Record-Only Gemini Explainer (NEVER computes numbers, explains verified outputs only)
  app.post('/api/v1/emp012/explain', requireAuth, async (req: Request, res: Response) => {
    const actor = getActor(req);
    if (!hasEmp012Permission(actor.roleId, 'GENERATE_REPORT')) {
      res.status(403).json({ error_code: 'ERR_ROLE_FORBIDDEN', error: 'GENERATE_REPORT permission required.' });
      return;
    }
    const parsed = GeminiExplainRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', details: parsed.error.flatten() });
      return;
    }
    const ds = getEmp012Dataset(parsed.data.datasetId);
    if (!ds) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'Dataset not found.' });
      return;
    }
    const spec = getEmp012Spec(ds.specId);
    const full = runAll30Emp012Engines({ dataset: ds, spec, seed: 42012, mcIterations: 1000 });

    const verifiedDigest = {
      datasetId: ds.datasetId,
      dataScope: ds.dataScope,
      tradeCount: ds.tradeCount,
      netExpectancy: full.engines.ENGINE_003.metrics.netExpectancyPerTrade,
      profitFactor: full.engines.ENGINE_001.metrics.profitFactorNet,
      maxDrawdownPct: full.engines.ENGINE_006.metrics.maxDrawdownPct,
      ruinAt50Pct: full.engines.ENGINE_010.metrics.ruinAt50Pct,
      var95: full.engines.ENGINE_011.metrics.primaryHistoricalVarLoss,
      cvar95: full.engines.ENGINE_012.metrics.primaryHistoricalCvarLoss,
      overfittingRiskScore: full.engines.ENGINE_019.metrics.overfittingRiskScore,
      robustnessScore: full.engines.ENGINE_026.metrics.robustnessScore,
      recalculationVerdict: full.engines.ENGINE_029.metrics.reconciliationVerdict,
      executiveVerdict: full.engines.ENGINE_030.metrics.executiveVerdict,
    };

    const prompt =
      `You are explaining verified institutional quantitative risk outputs from EMP-012 (never invent or alter any number, never recommend trade entry/exit or lot size). ` +
      `Topic: ${parsed.data.focusTopic}. Language: ${parsed.data.language === 'ar' ? 'Arabic' : 'English'}. ` +
      `Verified Metrics JSON:\n${JSON.stringify(verifiedDigest, null, 2)}`;

    const resGen = await generateInstitutionalGeminiContent({
      contents: prompt,
      useThinkingConfig: false,
      respectOfflineMode: true,
    });

    if (resGen.offlineBlocked || !resGen.configured) {
      res.json({
        mode: resGen.offlineBlocked ? 'DETERMINISTIC_OFFLINE_BUILD_MODE' : 'DETERMINISTIC_VERIFIED_BRIEF',
        geminiConfigured: false,
        offlineBlocked: resGen.offlineBlocked,
        explanation:
          `Verified EMP-012 Quantitative Risk Brief (${ds.datasetId}, Scope=${ds.dataScope}): ` +
          `N=${ds.tradeCount} trades | Net Expectancy=${verifiedDigest.netExpectancy} | PF=${verifiedDigest.profitFactor} | ` +
          `MaxDD=${verifiedDigest.maxDrawdownPct}% | Risk-of-Ruin(50%)=${(verifiedDigest.ruinAt50Pct * 100).toFixed(2)}% | ` +
          `VaR95=${verifiedDigest.var95} / CVaR95=${verifiedDigest.cvar95} | ` +
          `Overfitting Score=${verifiedDigest.overfittingRiskScore}/100 | Independent Recalculation=${verifiedDigest.recalculationVerdict}. ` +
          `Verdict: ${verifiedDigest.executiveVerdict}. (${resGen.offlineBlocked ? 'OFFLINE_BUILD_MODE = true' : 'GEMINI_API_KEY not configured on server'}; deterministic record brief returned.)`,
        verifiedDigest,
      });
      return;
    }

    if (resGen.ok) {
      appendEmp012AuditEvent({
        actorId: actor.actorId,
        actorRole: actor.roleId,
        action: 'GEMINI_VERIFIED_EXPLANATION',
        targetType: 'DATASET',
        targetId: ds.datasetId,
        outcome: 'SUCCESS',
        details: { focusTopic: parsed.data.focusTopic, model: resGen.model, fallbackUsed: resGen.fallbackUsed },
      });
      res.json({
        mode: 'GEMINI_VERIFIED_EXPLANATION',
        geminiConfigured: true,
        model: resGen.model,
        fallbackUsed: resGen.fallbackUsed,
        explanation: resGen.text ?? 'Empty Gemini explanation.',
        verifiedDigest,
      });
      return;
    }

    res.json({
      mode: 'DETERMINISTIC_FALLBACK_ON_LLM_ERROR',
      geminiConfigured: true,
      explanation: `Gemini request unavailable (${resGen.error || 'unknown error'}). Deterministic verified summary: Verdict=${verifiedDigest.executiveVerdict}, MaxDD=${verifiedDigest.maxDrawdownPct}%, CVaR95=${verifiedDigest.cvar95}.`,
      verifiedDigest,
    });
  });

  // 12. Strict Prohibited Boundary Endpoints (Always 403)
  app.post('/api/v1/emp012/execute-order', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    try {
      forbidEmp012ProhibitedOperation('EXECUTE_ORDER');
    } catch (err) {
      appendEmp012AuditEvent({
        actorId: actor.actorId,
        actorRole: actor.roleId,
        action: 'PROHIBITED_EXECUTE_ORDER',
        targetType: 'EXECUTION',
        targetId: 'BLOCKED',
        outcome: 'DENIED',
        details: { body: req.body ?? {} },
      });
      res.status(403).json({
        error_code: 'ERR_PROHIBITED_EXECUTION_BOUNDARY',
        error: err instanceof Error ? err.message : 'Execution forbidden for EMP-012.',
      });
    }
  });

  app.post('/api/v1/emp012/lot-sizing/override', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    try {
      forbidEmp012ProhibitedOperation('DETERMINE_EXECUTABLE_LOT_SIZE');
    } catch (err) {
      appendEmp012AuditEvent({
        actorId: actor.actorId,
        actorRole: actor.roleId,
        action: 'PROHIBITED_EXECUTABLE_LOT_SIZE',
        targetType: 'CAPITAL_MANAGEMENT',
        targetId: 'BLOCKED',
        outcome: 'DENIED',
        details: { body: req.body ?? {} },
      });
      res.status(403).json({
        error_code: 'ERR_PROHIBITED_LOT_SIZING_BOUNDARY',
        error: err instanceof Error ? err.message : 'Executable lot sizing belongs to EMP-011 only.',
      });
    }
  });
}
