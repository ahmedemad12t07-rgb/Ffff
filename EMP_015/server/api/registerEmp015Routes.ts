/**
 * EMP-015 – Testing, Statistics & Performance Engineer
 * Versioned Express REST API (`/api/v1/emp015/*`)
 * Enforces RBAC, Zod validation, Idempotency Keys, Rate Limiting,
 * Non-Self-Approval Guard (403), and full durable SQLite persistence.
 */
import type { Express, Request, Response } from 'express';
import { appendAuditLog } from '../../../server/db.ts';
import { requireAuth } from '../../../server/auth.ts';
import { createBoundedRateLimiter } from '../../../server/security/boundedRateLimiter.ts';
import { EMP015_IDENTITY, XAUUSD_CENT_REFERENCE_SPEC } from '../../config/constants.ts';
import {
  CompareVersionsSchema,
  EvaluateStrategySchema,
  GenerateSyntheticDataSchema,
  MonteCarloRunSchema,
} from '../../schemas/index.ts';
import {
  ensureEmp015Database,
  getEmp015IntegrationStatuses,
  getSyntheticBars,
  getVerifiedMarketBars,
  listEmp015Errors,
  listExistingStrategies,
  listExperiments,
  listMonteCarloRuns,
  listTestExecutions,
  listVersionComparisons,
  recordEmp015Error,
  resolveBrokerCentSpecFromDb,
} from '../../repositories/sqliteEmp015Repo.ts';
import {
  createAndSaveSyntheticBars,
  executeEmp015SelfTestSuite,
  runEmp015Evaluation,
  runEmp015MonteCarloStandalone,
  runEmp015VersionComparison,
} from '../../services/emp015Service.ts';

const emp015RateLimiter = createBoundedRateLimiter({ windowMs: 60_000, maxEntries: 2000 });
function allowRate(actorId: string, maxPerMin = 120): boolean {
  return emp015RateLimiter.allow(actorId, maxPerMin);
}

function canExecuteEmp015(req: Request): boolean {
  const role = req.user?.role_id || '';
  if (role === 'SUPER ADMIN' || role === 'CEO' || role === 'DIRECTOR' || role === 'ANALYST' || role === 'EMP-015') {
    return true;
  }
  return Boolean(req.permissions?.has('run_backtests'));
}

export function registerEmp015Routes(app: Express): void {
  ensureEmp015Database();

  app.get('/api/v1/emp015/health', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات المسموح به لـ EMP-015.' });
      return;
    }
    const integrations = getEmp015IntegrationStatuses();
    const tests = listTestExecutions();
    const passed = tests.filter((t) => t.status === 'PASS').length;
    const failed = tests.filter((t) => t.status === 'FAIL').length;
    const notRun = tests.filter((t) => t.status === 'NOT_RUN').length;

    res.json({
      status: 'IMPLEMENTED',
      approvalAuthority: false,
      identity: EMP015_IDENTITY,
      integrations,
      testSummary: { total: tests.length, passed, failed, notRun },
    });
  });

  app.get('/api/v1/emp015/overview', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات المسموح به لـ EMP-015.' });
      return;
    }

    const strategies = listExistingStrategies();
    const verifiedSpec = resolveBrokerCentSpecFromDb();
    const integrations = getEmp015IntegrationStatuses();
    const experiments = listExperiments(30);
    const monteCarloRuns = listMonteCarloRuns(20);
    const versionComparisons = listVersionComparisons(20);
    const errors = listEmp015Errors(30);
    const tests = listTestExecutions();

    const dataAvailability = {
      M15: {
        verifiedMarketBars: getVerifiedMarketBars('M15').length,
        syntheticTestBars: getSyntheticBars('M15').length,
      },
      H1: {
        verifiedMarketBars: getVerifiedMarketBars('H1').length,
        syntheticTestBars: getSyntheticBars('H1').length,
      },
      H4: {
        verifiedMarketBars: getVerifiedMarketBars('H4').length,
        syntheticTestBars: getSyntheticBars('H4').length,
      },
    };

    const allTestsRun = tests.length > 0 && tests.every((t) => t.status !== 'NOT_RUN');
    const allTestsPassed = allTestsRun && tests.every((t) => t.status === 'PASS');

    res.json({
      identity: EMP015_IDENTITY,
      lifecycleState: allTestsPassed ? 'TESTED' : 'IMPLEMENTED',
      approvalStatus: 'PENDING_INDEPENDENT_APPROVAL',
      strategies,
      verifiedContractSpec: verifiedSpec,
      referenceSpecTemplate: XAUUSD_CENT_REFERENCE_SPEC,
      dataAvailability,
      integrations,
      experiments,
      monteCarloRuns,
      versionComparisons,
      errors,
      tests,
    });
  });

  app.post('/api/v1/emp015/synthetic-data/generate', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات.' });
      return;
    }
    if (!canExecuteEmp015(req)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'صلاحية تشغيل الاختبارات الكمية مطلوبة.' });
      return;
    }

    const parsed = GenerateSyntheticDataSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues.map((i) => i.message).join('; ') });
      return;
    }

    try {
      const info = createAndSaveSyntheticBars(parsed.data);
      appendAuditLog(actorId, req.user!.role_id, 'EMP015_GENERATE_SYNTHETIC_DATA', 'emp015_synthetic_bars', parsed.data.timeframe, info);
      res.status(201).json(info);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل توليد البيانات التجريبية.';
      res.status(500).json({ error_code: 'ERR_EMP015_SYNTHETIC', error: msg });
    }
  });

  app.post('/api/v1/emp015/evaluate', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات.' });
      return;
    }
    if (!canExecuteEmp015(req)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'صلاحية تشغيل التقييم الكمي مطلوبة.' });
      return;
    }

    const parsed = EvaluateStrategySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      return;
    }

    try {
      const result = runEmp015Evaluation(parsed.data, actorId, req.user!.role_id);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل التقييم الكمي في EMP-015.';
      recordEmp015Error({
        category: 'EVALUATION_RUNTIME_ERROR',
        severity: 'HIGH',
        message: msg,
        context: { strategyId: parsed.data.strategyId, timeframe: parsed.data.timeframe },
        actorId,
      });
      res.status(500).json({ error_code: 'ERR_EMP015_EVAL', error: msg });
    }
  });

  app.post('/api/v1/emp015/monte-carlo', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات.' });
      return;
    }
    if (!canExecuteEmp015(req)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'صلاحية تشغيل محاكاة مونت كارلو مطلوبة.' });
      return;
    }

    const parsed = MonteCarloRunSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      return;
    }

    try {
      const result = runEmp015MonteCarloStandalone(parsed.data, actorId, req.user!.role_id);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تشغيل محاكاة مونت كارلو في EMP-015.';
      res.status(500).json({ error_code: 'ERR_EMP015_MONTE_CARLO', error: msg });
    }
  });

  app.post('/api/v1/emp015/compare-versions', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات.' });
      return;
    }
    if (!canExecuteEmp015(req)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'صلاحية مقارنة الإصدارات مطلوبة.' });
      return;
    }

    const parsed = CompareVersionsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      return;
    }

    try {
      const result = runEmp015VersionComparison(parsed.data, actorId, req.user!.role_id);
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل مقارنة الإصدارات في EMP-015.';
      res.status(500).json({ error_code: 'ERR_EMP015_COMPARE', error: msg });
    }
  });

  app.post('/api/v1/emp015/tests/run', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    if (!allowRate(actorId)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات.' });
      return;
    }
    if (!canExecuteEmp015(req)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'صلاحية تشغيل حزمة الاختبارات مطلوبة.' });
      return;
    }

    try {
      const tests = executeEmp015SelfTestSuite(actorId, req.user!.role_id);
      appendAuditLog(actorId, req.user!.role_id, 'EMP015_RUN_SELF_TESTS', 'emp015_test_executions', 'SUITE', {
        total: tests.length,
        passed: tests.filter((t) => t.status === 'PASS').length,
        failed: tests.filter((t) => t.status === 'FAIL').length,
      });
      res.json({ tests });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تشغيل اختبارات EMP-015.';
      res.status(500).json({ error_code: 'ERR_EMP015_TESTS', error: msg });
    }
  });

  // Strict Constitutional Boundary: EMP-015 can NEVER self-approve itself or a strategy!
  app.post('/api/v1/emp015/approve-attempt', requireAuth, (req: Request, res: Response) => {
    const actorId = req.user?.id || 'UNKNOWN';
    recordEmp015Error({
      category: 'SELF_APPROVAL_BLOCKED',
      severity: 'HIGH',
      message: 'محاولة اعتماد استراتيجية أو اعتماد ذاتي عبر EMP-015 مرفوضة دستورياً — الاعتماد من صلاحيات MGR-004 / CEO-001 فقط.',
      context: { body: req.body || {} },
      actorId,
    });
    appendAuditLog(actorId, req.user!.role_id, 'EMP015_SELF_APPROVAL_BLOCKED', 'emp015', 'APPROVAL_GATE', {
      blocked: true,
    });
    res.status(403).json({
      error_code: 'ERR_SELF_APPROVAL_FORBIDDEN',
      error: 'محظور دستورياً: لا يملك EMP-015 صلاحية اعتماد الاستراتيجيات أو اعتماد نفسه (APPROVED). يجب العرض على MGR-004 / EMP-014 / CEO-001.',
    });
  });
}
