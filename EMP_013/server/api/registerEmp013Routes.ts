/**
 * EMP-013 – TITAN EXECUTION INTEGRITY MONITOR (Version 2.0)
 * Versioned Express REST API (`/api/v1/emp013/*`)
 * Enforces RBAC (7 roles), Zod validation, HMAC-SHA256 anti-replay webhooks,
 * strict non-real-trading prohibition (403), rate limiting, and verified-record Gemini explainer.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { requireAuth } from '../../../server/auth.ts';
import { generateInstitutionalGeminiContent } from '../../../server/engines/geminiEngine.ts';
import { isOfflineBuildMode } from '../../../server/offlineMode.ts';
import {
  EMP013_IDENTITY,
  EMP013_INSTITUTIONAL_PEERS,
  EMP013_ROLES,
  OFFICIAL_12_REPORTS,
  OFFICIAL_18_ENGINES,
  OFFICIAL_18_UI_PAGES,
  OFFICIAL_35_TESTS_CATALOG,
} from '../../config/constants.ts';
import {
  BridgeWebhookSchema,
  ContractSpecCreateSchema,
  EvidenceCorrectionSchema,
  GeminiExplainSchema,
  HaltActionSchema,
  IngestFillSchema,
  ModeChangeSchema,
  OrderMonitorSubmitSchema,
  OrderTransitionSchema,
  ReportGenerateSchema,
} from '../../schemas/index.ts';
import type { ContractSpecification, ExecutionFill } from '../../types/index.ts';
import { calcRemainingVolume, calcWeightedAverageFillPrice, sha256Hex } from '../../utils/decimal.ts';
import { runAll18Emp013Engines } from '../../modules/registry.ts';
import { validateContractSpecification } from '../../modules/volume-validation/index.ts';
import { reconcileSingleOrder } from '../../modules/reconciliation/index.ts';
import { computeOrderExecutionCost } from '../../modules/execution-cost/index.ts';
import { verifyOrderPostExecution } from '../../modules/post-execution-verification/index.ts';
import {
  appendEmp013AuditLog,
  appendEvidenceRecord,
  checkAndRecordBridgeNonce,
  ensureEmp013Database,
  exportEmp013BackupSnapshot,
  getBlockedDuplicatesCount,
  getContractSpec,
  getLatestTestRun,
  getOperatingMode,
  getOrder,
  listAccountSnapshots,
  listBrokerAcks,
  listContractSpecs,
  listEmp013AuditLogs,
  listEvidenceRecords,
  listExecutionCosts,
  listExecutionFills,
  listHaltEvents,
  listIncidents,
  listIntegrations,
  listMarketSnapshots,
  listOrderEvents,
  listOrders,
  listPositionSnapshots,
  listReconciliationRecords,
  listReports,
  listSystemHealth,
  saveContractSpec,
  saveExecutionCost,
  saveExecutionFillIdempotent,
  saveIncident,
  saveMarketSnapshot,
  saveReconciliationRecord,
  saveSystemHealth,
  setOperatingMode,
  updateIntegrationStatus,
  updateOrder,
  verifyEmp013AuditChain,
  verifyEvidenceChain,
} from '../../repositories/sqliteEmp013Repo.ts';
import {
  canExecuteRealTrading,
  getEmp013PermissionsForRole,
  hasEmp013Permission,
  mapRawRoleToEmp013Role,
  type Emp013Permission,
} from '../../security/rbac.ts';
import { sanitizeExternalBrokerText, verifyBridgeSignedMessage } from '../../security/hmacBridge.ts';
import { generateOfficialEmp013Report } from '../../reports/index.ts';
import {
  mt5DemoAdapter,
  processHaltStep,
  submitMonitoredOrderTask,
  transitionOrderStateWithGuard,
} from '../../services/executionService.ts';
import { executeEmp013AcceptanceSuite } from '../../services/acceptanceSuite.ts';

const emp013RateBuckets = new Map<string, number[]>();
function allowRate(actorId: string, maxPerMin = 150): boolean {
  const now = Date.now();
  const prev = (emp013RateBuckets.get(actorId) || []).filter((t) => now - t < 60_000);
  if (prev.length >= maxPerMin) return false;
  prev.push(now);
  emp013RateBuckets.set(actorId, prev);
  return true;
}

function getActor(req: Request) {
  const rawRole = req.user?.role_id || 'VIEWER';
  return {
    actorId: req.user?.id || 'UNKNOWN',
    rawRole,
    mappedRole: mapRawRoleToEmp013Role(rawRole),
  };
}

function checkPerm(req: Request, res: Response, perm: Emp013Permission): boolean {
  const actor = getActor(req);
  if (!allowRate(actor.actorId)) {
    res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'Rate limit exceeded for EMP-013.' });
    return false;
  }
  if (!hasEmp013Permission(actor.rawRole, perm)) {
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: `DENIED_${perm}`,
      targetType: 'RBAC',
      targetId: req.path,
      outcome: 'BLOCKED',
      details: { rawRole: actor.rawRole, requiredPermission: perm },
    });
    res.status(403).json({
      error_code: 'ERR_RBAC_FORBIDDEN',
      error: `Role '${actor.mappedRole}' lacks required EMP-013 permission '${perm}'.`,
    });
    return false;
  }
  return true;
}

export function registerEmp013Routes(app: Express): void {
  ensureEmp013Database();

  // 1. Health & Identity
  app.get('/api/v1/emp013/health', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_MONITOR')) return;
    const actor = getActor(req);
    const activeMode = getOperatingMode();
    const evidenceChain = verifyEvidenceChain();
    const auditChain = verifyEmp013AuditChain();
    const latestHalt = listHaltEvents()[0] ?? null;
    res.json({
      status: 'OK',
      identity: EMP013_IDENTITY,
      actor,
      permissions: getEmp013PermissionsForRole(actor.mappedRole),
      activeMode,
      realTradingBlocked: true,
      mt5BridgeConfigured: mt5DemoAdapter.isConfigured(),
      mt5BridgeVerifiedHealthy: mt5DemoAdapter.isVerifiedHealthy(),
      haltState: latestHalt?.state ?? 'NORMAL',
      enginesCount: OFFICIAL_18_ENGINES.length,
      reportsCount: OFFICIAL_12_REPORTS.length,
      uiPagesCount: OFFICIAL_18_UI_PAGES.length,
      testsCount: OFFICIAL_35_TESTS_CATALOG.length,
      evidenceChain,
      auditChain,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // 2. Full Real-Time Execution Integrity Overview (runs all 18 deterministic engines)
  app.get('/api/v1/emp013/overview', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_MONITOR')) return;
    const actor = getActor(req);
    const activeMode = getOperatingMode();
    const specs = listContractSpecs();
    const orders = listOrders(250);
    const orderEvents = listOrderEvents(300);
    const acks = listBrokerAcks();
    const fills = listExecutionFills();
    const positions = listPositionSnapshots();
    const accounts = listAccountSnapshots();
    const markets = listMarketSnapshots();
    const costs = listExecutionCosts();
    const reconciliations = listReconciliationRecords();
    const incidents = listIncidents();
    const evidence = listEvidenceRecords(300);
    const haltEvents = listHaltEvents();
    const healthRecords = listSystemHealth();
    const latestTestRun = getLatestTestRun();
    const blockedDuplicatesCount = getBlockedDuplicatesCount();

    const sweep = runAll18Emp013Engines({
      activeMode,
      specs,
      orders,
      orderEvents,
      acks,
      fills,
      positions,
      accounts,
      markets,
      costs,
      reconciliations,
      incidents,
      evidence,
      haltEvents,
      healthRecords,
      blockedDuplicatesCount,
      latestTestRun,
    });

    const latestHalt = haltEvents[0] ?? null;
    const isHalted = Boolean(
      latestHalt && ['HALT_REQUESTED', 'HALT_ACTIVE', 'HALT_FAILED', 'RESUME_PENDING'].includes(latestHalt.state)
    );

    res.json({
      identity: EMP013_IDENTITY,
      actor,
      permissions: getEmp013PermissionsForRole(actor.mappedRole),
      activeMode,
      realTradingBlocked: true,
      mt5BridgeConfigured: mt5DemoAdapter.isConfigured(),
      mt5BridgeVerifiedHealthy: mt5DemoAdapter.isVerifiedHealthy(),
      isHalted,
      latestHalt,
      sweep,
      specs,
      orders,
      orderEvents,
      acks,
      fills,
      positions,
      accounts,
      markets,
      costs,
      reconciliations,
      incidents,
      evidence,
      evidenceChain: verifyEvidenceChain(),
      haltEvents,
      healthRecords,
      auditLogs: listEmp013AuditLogs(150),
      auditChain: verifyEmp013AuditChain(),
      latestTestRun,
      reports: listReports(),
      integrations: listIntegrations(),
      catalogs: {
        engines: OFFICIAL_18_ENGINES,
        reports: OFFICIAL_12_REPORTS,
        pages: OFFICIAL_18_UI_PAGES,
        tests: OFFICIAL_35_TESTS_CATALOG,
        roles: EMP013_ROLES,
        peers: EMP013_INSTITUTIONAL_PEERS,
      },
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  // 3. Hard Block on Real Trading (Always HTTP 403)
  app.post('/api/v1/emp013/execute-real-trade', requireAuth, (req: Request, res: Response) => {
    const actor = getActor(req);
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'REAL_TRADING_BLOCKED',
      targetType: 'SECURITY_GUARD',
      targetId: 'REAL_TRADING',
      outcome: 'BLOCKED',
      details: { path: req.path },
    });
    try {
      canExecuteRealTrading();
    } catch (err) {
      res.status(403).json({
        error_code: 'ERR_REAL_TRADING_FORBIDDEN',
        error: err instanceof Error ? err.message : 'Real trading is strictly prohibited on EMP-013.',
      });
    }
  });

  // 4. Switch Operating Mode (SIMULATION | PAPER | DEMO [guarded]; REAL_TRADING strictly 403)
  app.post('/api/v1/emp013/mode', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'SWITCH_MODE')) return;
    const actor = getActor(req);
    const parsed = ModeChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid mode payload.' });
      return;
    }

    if (parsed.data.mode === 'REAL_TRADING') {
      appendEmp013AuditLog({
        actorId: actor.actorId,
        actorRole: actor.mappedRole,
        action: 'SWITCH_MODE_REAL_TRADING_BLOCKED',
        targetType: 'MODE',
        targetId: 'REAL_TRADING',
        outcome: 'BLOCKED',
        details: {},
      });
      res.status(403).json({
        error_code: 'ERR_REAL_TRADING_FORBIDDEN',
        error: 'ERR_REAL_TRADING_FORBIDDEN: Real trading mode is permanently disabled in EMP-013.',
      });
      return;
    }

    if (parsed.data.mode === 'DEMO') {
      const probe = await mt5DemoAdapter.probeBridgeHealth();
      saveSystemHealth(probe);
      if (!mt5DemoAdapter.isVerifiedHealthy()) {
        res.status(409).json({
          error_code: 'ERR_DEMO_MODE_DISABLED',
          error: probe.detail,
          bridgeHealth: probe,
        });
        return;
      }
    }

    const previousMode = getOperatingMode();
    setOperatingMode(parsed.data.mode);
    appendEvidenceRecord({
      taskId: 'SYSTEM_MODE',
      orderId: 'MODE_CHANGE',
      source: 'EMP013_GOVERNANCE',
      actor: actor.actorId,
      previousState: previousMode,
      newState: parsed.data.mode,
      evidenceReference: `MODE_${previousMode}_TO_${parsed.data.mode}`,
    });
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'SWITCH_OPERATING_MODE',
      targetType: 'MODE',
      targetId: parsed.data.mode,
      outcome: 'SUCCESS',
      details: { previousMode, newMode: parsed.data.mode },
    });

    res.json({ activeMode: parsed.data.mode, previousMode });
  });

  // 5. Register Verified Contract Specification (Never Assume Contract Specs)
  app.post('/api/v1/emp013/specs', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'REGISTER_CONTRACT_SPEC')) return;
    const actor = getActor(req);
    const parsed = ContractSpecCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid contract spec.' });
      return;
    }
    const d = parsed.data;
    const specId = d.specId || `SPEC_XAUUSD_${d.accountType}_${Date.now()}`;
    const baseSpec: Omit<ContractSpecification, 'specHash'> = {
      specId,
      symbol: d.symbol,
      brokerName: d.brokerName,
      accountType: d.accountType,
      accountCurrency: d.accountCurrency,
      contractSize: d.contractSize,
      tickSize: d.tickSize,
      tickValue: d.tickValue,
      digits: d.digits,
      minVolume: d.minVolume,
      maxVolume: d.maxVolume,
      volumeStep: d.volumeStep,
      stopLevelPoints: d.stopLevelPoints,
      freezeLevelPoints: d.freezeLevelPoints,
      profitCalcRules: d.profitCalcRules,
      marginRequirementInitialPct: d.marginRequirementInitialPct,
      tradingSessions: d.tradingSessions,
      source: d.source,
      isVerified: d.isVerified,
      validationErrors: [],
      createdAt: new Date().toISOString(),
    };
    const fullSpec: ContractSpecification = { ...baseSpec, specHash: sha256Hex(baseSpec) };
    const check = validateContractSpecification(fullSpec);
    if (!check.isValid) {
      res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT_SPEC', error: check.errors.join(' | ') });
      return;
    }
    saveContractSpec(fullSpec);
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'REGISTER_CONTRACT_SPEC',
      targetType: 'CONTRACT_SPEC',
      targetId: fullSpec.specId,
      outcome: 'SUCCESS',
      details: { accountType: fullSpec.accountType, accountCurrency: fullSpec.accountCurrency, specHash: fullSpec.specHash },
    });
    res.status(201).json({ spec: fullSpec });
  });

  // 6. Submit Execution Monitoring Task (Atomic Idempotency + Scenario Execution + Reconciliation)
  app.post('/api/v1/emp013/orders/monitor', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'SUBMIT_MONITOR_TASK')) return;
    const actor = getActor(req);
    const parsed = OrderMonitorSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid task input.' });
      return;
    }

    try {
      const result = await submitMonitoredOrderTask({
        ...parsed.data,
        actorId: actor.actorId,
        actorRole: actor.mappedRole,
      });
      res.status(result.duplicateBlocked ? 200 : 201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Execution task rejected.';
      const code = msg.startsWith('ERR_') ? msg.split(':')[0].split(' ')[0] : 'ERR_ORDER_SUBMISSION';
      res.status(code === 'ERR_EXECUTION_HALTED' ? 409 : 400).json({ error_code: code, error: msg });
    }
  });

  // 7. Strict State Machine Order Transition
  app.post('/api/v1/emp013/orders/:orderId/transition', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'TRANSITION_ORDER')) return;
    const actor = getActor(req);
    const parsed = OrderTransitionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid transition input.' });
      return;
    }
    try {
      const updated = transitionOrderStateWithGuard({
        orderId: req.params.orderId,
        newState: parsed.data.newState,
        reason: parsed.data.reason,
        source: parsed.data.source,
        actorId: actor.actorId,
        actorRole: actor.mappedRole,
      });
      res.json({ order: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transition rejected.';
      res.status(400).json({ error_code: 'ERR_ILLEGAL_TRANSITION', error: msg });
    }
  });

  // 8. Idempotent Execution Fill Ingestion (Out-of-order safe, Decimal weighted average)
  app.post('/api/v1/emp013/orders/:orderId/fills', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'INGEST_FILL')) return;
    const actor = getActor(req);
    const order = getOrder(req.params.orderId);
    if (!order) {
      res.status(404).json({ error_code: 'ERR_ORDER_NOT_FOUND', error: `Order ${req.params.orderId} not found.` });
      return;
    }
    const parsed = IngestFillSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid fill payload.' });
      return;
    }

    const spec = getContractSpec(order.specId);
    const fill: ExecutionFill = {
      executionId: parsed.data.executionId,
      orderId: order.orderId,
      brokerOrderId: order.brokerOrderId || `BRK_${order.orderId}`,
      fillVolume: parsed.data.fillVolume,
      fillPrice: parsed.data.fillPrice,
      fillTimestampUtc: parsed.data.fillTimestampUtc,
      brokerReference: sanitizeExternalBrokerText(parsed.data.brokerReference, 96),
      commission: parsed.data.commission,
      swap: parsed.data.swap,
      accountCurrency: spec?.accountCurrency || 'USC',
      evidenceReference: parsed.data.evidenceReference,
    };

    const { inserted } = saveExecutionFillIdempotent(fill);
    const allFills = listExecutionFills(order.orderId);
    const { filledVolume, remainingVolume } = calcRemainingVolume(order.requestedVolume, allFills);
    const weightedAvgFillPrice = calcWeightedAverageFillPrice(allFills);
    const prevState = order.state;
    const nextState =
      remainingVolume <= 1e-6 && allFills.length > 0
        ? 'FILLED'
        : filledVolume > 0
          ? 'PARTIALLY_FILLED'
          : order.state;

    const updatedOrder = {
      ...order,
      filledVolume,
      remainingVolume,
      weightedAvgFillPrice,
      actualSl: parsed.data.actualSl !== undefined ? parsed.data.actualSl : order.actualSl,
      actualTp: parsed.data.actualTp !== undefined ? parsed.data.actualTp : order.actualTp,
      state: nextState,
      positionState: remainingVolume > 1e-6 ? ('OPEN_PARTIAL' as const) : ('OPEN_FULL' as const),
      updatedAt: new Date().toISOString(),
    };
    updateOrder(updatedOrder);

    if (spec) {
      const cost = computeOrderExecutionCost(updatedOrder, allFills, spec);
      if (cost) saveExecutionCost(cost);
    }

    if (inserted) {
      appendEvidenceRecord({
        taskId: order.taskId,
        orderId: order.orderId,
        source: 'ENG-010_FILL_LEDGER',
        actor: actor.actorId,
        previousState: prevState,
        newState: nextState,
        evidenceReference: `FILL_${fill.executionId}_${fill.fillVolume}@${fill.fillPrice}`,
      });
    }

    res.json({ inserted, duplicateFillIgnored: !inserted, order: updatedOrder, fills: allFills });
  });

  // 9. Run 5-Way Reconciliation (ENG-012 + ENG-018)
  app.post('/api/v1/emp013/reconcile', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'RUN_RECONCILIATION')) return;
    const actor = getActor(req);
    const targetOrderId = typeof req.body?.orderId === 'string' ? req.body.orderId : undefined;
    const targets = targetOrderId ? ([getOrder(targetOrderId)].filter(Boolean) as NonNullable<ReturnType<typeof getOrder>>[]) : listOrders(100);
    if (targetOrderId && targets.length === 0) {
      res.status(404).json({ error_code: 'ERR_ORDER_NOT_FOUND', error: `Order ${targetOrderId} not found.` });
      return;
    }

    const acks = listBrokerAcks();
    const positions = listPositionSnapshots();
    const latestAcc = listAccountSnapshots()[0] ?? null;
    const evidenceList = listEvidenceRecords(300);
    const incidents = listIncidents();
    const missingSlOrders = new Set(incidents.filter((i) => i.category === 'MISSING_SL' && i.orderId).map((i) => i.orderId!));

    const results = targets.map((order) => {
      const fills = listExecutionFills(order.orderId);
      const recon = reconcileSingleOrder({
        order,
        acks,
        fills,
        positions,
        latestAccount: latestAcc,
        brokerReportedStatus: order.state === 'UNKNOWN' ? 'UNKNOWN' : order.state,
      });
      saveReconciliationRecord(recon);

      const spec = getContractSpec(order.specId);
      if (spec) {
        const post = verifyOrderPostExecution({
          order,
          spec,
          reconciliation: recon,
          evidenceList,
          hasMissingSlIncident: missingSlOrders.has(order.orderId),
        });
        if (post.passed && order.state === 'FILLED') {
          const prev = order.state;
          const verifiedOrder = { ...order, state: 'VERIFIED' as const, verificationState: 'VERIFIED' as const, updatedAt: new Date().toISOString() };
          updateOrder(verifiedOrder);
          appendEvidenceRecord({
            taskId: order.taskId,
            orderId: order.orderId,
            source: 'ENG-012_RECONCILE',
            actor: actor.actorId,
            previousState: prev,
            newState: 'VERIFIED',
            evidenceReference: recon.evidenceRef,
          });
        }
      }
      return recon;
    });

    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'RUN_5WAY_RECONCILIATION',
      targetType: 'RECONCILIATION',
      targetId: targetOrderId ?? 'ALL_ORDERS',
      outcome: 'SUCCESS',
      details: { count: results.length, matched: results.filter((r) => r.outcome === 'MATCHED').length },
    });

    res.json({ reconciliations: results });
  });

  // 10. Emergency HALT System (Request -> Apply -> Independent Review -> Resume)
  const handleHaltAction = async (req: Request, res: Response, action: 'REQUEST' | 'APPLY' | 'REVIEW' | 'RESUME', perm: Emp013Permission) => {
    if (!checkPerm(req, res, perm)) return;
    const actor = getActor(req);
    const parsed = HaltActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid HALT payload.' });
      return;
    }
    try {
      const event = await processHaltStep({
        action,
        actorId: actor.actorId,
        actorRole: actor.mappedRole,
        reason: parsed.data.reason,
        note: parsed.data.note,
        externalGatewayConfirmed: parsed.data.externalGatewayConfirmed,
      });
      res.json({ haltEvent: event });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'HALT operation rejected.';
      const status = msg.includes('SEPARATION') || msg.includes('FORBIDDEN') ? 403 : 400;
      res.status(status).json({ error_code: status === 403 ? 'ERR_SEPARATION_OF_DUTIES' : 'ERR_HALT_WORKFLOW', error: msg });
    }
  };

  app.post('/api/v1/emp013/halt/request', requireAuth, (req, res) => void handleHaltAction(req, res, 'REQUEST', 'REQUEST_HALT'));
  app.post('/api/v1/emp013/halt/apply', requireAuth, (req, res) => void handleHaltAction(req, res, 'APPLY', 'APPLY_HALT'));
  app.post('/api/v1/emp013/halt/review', requireAuth, (req, res) => void handleHaltAction(req, res, 'REVIEW', 'REVIEW_HALT'));
  app.post('/api/v1/emp013/halt/resume', requireAuth, (req, res) => void handleHaltAction(req, res, 'RESUME', 'RESUME_EXECUTION'));

  // 11. Resolve Execution Incident
  app.post('/api/v1/emp013/incidents/:incidentId/resolve', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'RESOLVE_INCIDENT')) return;
    const actor = getActor(req);
    const incidents = listIncidents();
    const target = incidents.find((i) => i.incidentId === req.params.incidentId);
    if (!target) {
      res.status(404).json({ error_code: 'ERR_INCIDENT_NOT_FOUND', error: `Incident ${req.params.incidentId} not found.` });
      return;
    }
    const updated = {
      ...target,
      status: 'RESOLVED' as const,
      resolvedAtUtc: new Date().toISOString(),
      resolvedBy: `${actor.actorId} (${actor.mappedRole})`,
    };
    saveIncident(updated);
    appendEvidenceRecord({
      taskId: 'INCIDENT_RESOLUTION',
      orderId: target.orderId || target.incidentId,
      source: 'ENG-015',
      actor: actor.actorId,
      previousState: target.status,
      newState: 'RESOLVED',
      evidenceReference: `RESOLVED_${target.incidentId}`,
    });
    res.json({ incident: updated });
  });

  // 11b. Live Unified XAUUSD Quote Snapshot Sync (Read-Only Monitoring Snapshot, NEVER real trading)
  app.post('/api/v1/emp013/market/sync-live', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_MONITOR')) return;
    const actor = getActor(req);
    try {
      const { getUnifiedXauusdQuote } = await import('../../../server/engines/unifiedMarketDataHub.ts');
      const q = await getUnifiedXauusdQuote({ forceRefresh: true });
      const tsMs = Date.parse(q.timestamp);
      const stale = q.isStoredFallback || !Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 300_000;
      const snapshot = {
        snapshotId: `MKT_UNI_${Date.now()}`,
        symbol: 'XAUUSD' as const,
        bid: q.bid,
        ask: q.ask,
        spreadPoints: Math.round((q.ask - q.bid) * 100),
        source: q.dataSource,
        operatingMode: getOperatingMode(),
        quoteTimestampUtc: q.timestamp,
        stale,
      };
      saveMarketSnapshot(snapshot);
      appendEmp013AuditLog({
        actorId: actor.actorId,
        actorRole: actor.mappedRole,
        action: 'SYNC_UNIFIED_MARKET_SNAPSHOT',
        targetType: 'MARKET_SNAPSHOT',
        targetId: snapshot.snapshotId,
        outcome: 'SUCCESS',
        details: { dataSource: q.dataSource, bid: q.bid, ask: q.ask, stale, isLive: q.isLive },
      });
      res.status(201).json({ snapshot, quote: q });
    } catch (err) {
      res.status(503).json({
        error_code: 'ERR_UNIFIED_QUOTE_UNAVAILABLE',
        error: err instanceof Error ? err.message : 'Failed to sync unified XAUUSD quote.',
      });
    }
  });

  // 12. Probe External MT5 Demo Bridge (honest NOT_CONFIGURED / DISCONNECTED / CONNECTED)
  app.post('/api/v1/emp013/bridge/probe', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_MONITOR')) return;
    const health = await mt5DemoAdapter.probeBridgeHealth();
    saveSystemHealth(health);
    res.json({ bridgeHealth: health, mt5BridgeVerifiedHealthy: mt5DemoAdapter.isVerifiedHealthy() });
  });

  // 13. Authenticated External MT5 Bridge Webhook (HMAC-SHA256 + Anti-Replay Nonce +-60s)
  app.post('/api/v1/emp013/bridge/webhook', (req: Request, res: Response) => {
    const parsed = BridgeWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Malformed bridge message.' });
      return;
    }
    const verification = verifyBridgeSignedMessage({
      nonce: parsed.data.nonce,
      timestampMs: parsed.data.timestampMs,
      signatureHex: parsed.data.signatureHex,
      eventType: parsed.data.eventType,
      payload: parsed.data.payload,
      seenNonceCheck: checkAndRecordBridgeNonce,
    });
    if (!verification.valid) {
      appendEmp013AuditLog({
        actorId: 'MT5_BRIDGE_GATEWAY',
        actorRole: 'EXTERNAL_BRIDGE',
        action: 'BRIDGE_WEBHOOK_REJECTED',
        targetType: 'BRIDGE_WEBHOOK',
        targetId: parsed.data.nonce,
        outcome: 'BLOCKED',
        details: { reason: verification.reason, eventType: parsed.data.eventType },
      });
      res.status(401).json({
        error_code: verification.reason?.split(':')[0] || 'ERR_BRIDGE_AUTH_FAILED',
        error: verification.reason,
      });
      return;
    }

    appendEmp013AuditLog({
      actorId: 'MT5_BRIDGE_GATEWAY',
      actorRole: 'EXTERNAL_BRIDGE',
      action: `BRIDGE_EVENT_${parsed.data.eventType}`,
      targetType: 'BRIDGE_WEBHOOK',
      targetId: parsed.data.nonce,
      outcome: 'SUCCESS',
      details: { eventType: parsed.data.eventType, sanitizedNote: sanitizeExternalBrokerText(parsed.data.payload?.note ?? '') },
    });
    res.json({ accepted: true, eventType: parsed.data.eventType, nonce: parsed.data.nonce });
  });

  // 14. Execute Official 35-Test Acceptance Suite (TEST-001 through TEST-035)
  app.post('/api/v1/emp013/tests/run-35', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'RUN_ACCEPTANCE_TESTS')) return;
    const actor = getActor(req);
    try {
      const testRun = await executeEmp013AcceptanceSuite(actor.actorId, actor.mappedRole);
      appendEmp013AuditLog({
        actorId: actor.actorId,
        actorRole: actor.mappedRole,
        action: 'RUN_35_ACCEPTANCE_TESTS',
        targetType: 'TEST_SUITE',
        targetId: testRun.runId,
        outcome: testRun.failedCount === 0 ? 'SUCCESS' : 'FAILED',
        details: { totalTests: testRun.totalTests, passedCount: testRun.passedCount, passRatePct: testRun.passRatePct },
      });
      res.json({ testRun });
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_TEST_SUITE', error: err instanceof Error ? err.message : 'Acceptance suite error.' });
    }
  });

  // 15. Generate Any of the 12 Official Execution Integrity Reports
  app.post('/api/v1/emp013/reports/generate', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'GENERATE_REPORT')) return;
    const actor = getActor(req);
    const parsed = ReportGenerateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid report type.' });
      return;
    }
    const report = generateOfficialEmp013Report({
      reportType: parsed.data.reportType,
      generatedBy: `${actor.actorId} (${actor.mappedRole})`,
      periodStartUtc: parsed.data.periodStartUtc,
      periodEndUtc: parsed.data.periodEndUtc,
    });
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'GENERATE_REPORT',
      targetType: 'REPORT',
      targetId: report.reportId,
      outcome: 'SUCCESS',
      details: { reportType: report.reportType, reportHash: report.reportHash },
    });
    res.status(201).json({ report });
  });

  // 16. Append Immutable Evidence Correction Entry (Never alters/deletes history)
  app.post('/api/v1/emp013/evidence/correction', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'VERIFY_EVIDENCE')) return;
    const actor = getActor(req);
    const parsed = EvidenceCorrectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid correction payload.' });
      return;
    }
    const record = appendEvidenceRecord({
      taskId: parsed.data.taskId,
      orderId: parsed.data.orderId,
      source: 'CORRECTION_EVENT',
      actor: `${actor.actorId} (${actor.mappedRole})`,
      previousState: `CORRECTION_OF:${parsed.data.targetEventId}`,
      newState: 'CORRECTION_RECORDED',
      evidenceReference: `${parsed.data.evidenceReference} | ${parsed.data.correctionReason}`,
    });
    res.status(201).json({ record, evidenceChain: verifyEvidenceChain() });
  });

  // 17. Institutional Inter-Unit Contract Dispatch (8 Units: MGR-002, MGR-003, EMP-011, EMP-012, MGR-004, EMP-014, EMP-015, CEO-001)
  app.post('/api/v1/emp013/integrations/:unitId/dispatch', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'GENERATE_REPORT')) return;
    const actor = getActor(req);
    const { unitId } = req.params;
    const peer = EMP013_INSTITUTIONAL_PEERS.find((p) => p.unitId === unitId);
    if (!peer) {
      res.status(404).json({ error_code: 'ERR_UNIT_NOT_FOUND', error: `Unknown institutional unit '${unitId}'.` });
      return;
    }

    const activeMode = getOperatingMode();
    const orders = listOrders(50);
    const incidents = listIncidents();
    const halt = listHaltEvents()[0] ?? null;
    const payload = {
      from: EMP013_IDENTITY.employeeId,
      to: unitId,
      operatingMode: activeMode,
      timestampUtc: new Date().toISOString(),
      summary: {
        ordersCount: orders.length,
        openIncidents: incidents.filter((i) => i.status !== 'RESOLVED').length,
        haltState: halt?.state ?? 'NORMAL',
        evidenceChainValid: verifyEvidenceChain().valid,
      },
    };
    const payloadHash = sha256Hex(payload);
    const updated = updateIntegrationStatus(
      unitId,
      'CONNECTED',
      payloadHash,
      `Dispatched signed contract packet (${payloadHash.slice(0, 12)}) to ${peer.name}`
    );
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'INTEGRATION_CONTRACT_DISPATCH',
      targetType: 'INTEGRATION',
      targetId: unitId,
      outcome: 'SUCCESS',
      details: { payloadHash },
    });
    res.json({ integration: updated, packet: payload, payloadHash });
  });

  // 18. Backup Export & Integrity Verification
  app.get('/api/v1/emp013/backup', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'MANAGE_SETTINGS_BACKUP')) return;
    const snapshot = exportEmp013BackupSnapshot();
    res.json(snapshot);
  });

  app.post('/api/v1/emp013/backup/verify', requireAuth, (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'MANAGE_SETTINGS_BACKUP')) return;
    const actor = getActor(req);
    const snapshot = exportEmp013BackupSnapshot();
    const evidenceChain = verifyEvidenceChain();
    const auditChain = verifyEmp013AuditChain();
    appendEmp013AuditLog({
      actorId: actor.actorId,
      actorRole: actor.mappedRole,
      action: 'BACKUP_INTEGRITY_VERIFIED',
      targetType: 'BACKUP',
      targetId: snapshot.snapshotId,
      outcome: evidenceChain.valid && auditChain.valid ? 'SUCCESS' : 'FAILED',
      details: { integrityHash: snapshot.integrityHash, evidenceValid: evidenceChain.valid, auditValid: auditChain.valid },
    });
    res.json({
      verified: evidenceChain.valid && auditChain.valid,
      snapshotId: snapshot.snapshotId,
      integrityHash: snapshot.integrityHash,
      counts: snapshot.counts,
      evidenceChain,
      auditChain,
    });
  });

  // 19. Verified-Record-Only Gemini Execution Explainer (Never computes math or overrides decisions)
  app.post('/api/v1/emp013/explain', requireAuth, async (req: Request, res: Response) => {
    if (!checkPerm(req, res, 'READ_MONITOR')) return;
    const parsed = GeminiExplainSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: parsed.error.issues[0]?.message || 'Invalid explain prompt.' });
      return;
    }

    if (isOfflineBuildMode()) {
      res.json({
        configured: false,
        offlineBlocked: true,
        explanation:
          parsed.data.language === 'ar'
            ? 'وضع OFFLINE_BUILD_MODE نشط. جميع قرارات التنفيذ والمطابقة تُحسب حتمياً بالمحركات الثمانية عشر دون استدعاء Gemini الخارجي.'
            : 'OFFLINE_BUILD_MODE is active. All 18 execution integrity engines remain 100% deterministic without outbound Gemini calls.',
      });
      return;
    }

    const orders = listOrders(15);
    const incidents = listIncidents().slice(0, 10);
    const latestHalt = listHaltEvents()[0] ?? null;
    const latestTest = getLatestTestRun();
    const evidenceChain = verifyEvidenceChain();

    const verifiedContext = {
      employee: EMP013_IDENTITY.employeeId,
      activeMode: getOperatingMode(),
      realTradingBlocked: true,
      haltState: latestHalt?.state ?? 'NORMAL',
      haltReason: latestHalt?.reason ?? null,
      ordersCount: orders.length,
      recentOrders: orders.slice(0, 5).map((o) => ({
        orderId: o.orderId,
        state: o.state,
        verificationState: o.verificationState,
        requestedVolume: o.requestedVolume,
        filledVolume: o.filledVolume,
        weightedAvgFillPrice: o.weightedAvgFillPrice,
      })),
      openIncidents: incidents.filter((i) => i.status !== 'RESOLVED').map((i) => ({
        id: i.incidentId,
        category: i.category,
        severity: i.severity,
        title: i.title,
      })),
      latestTestRunSummary: latestTest
        ? { runId: latestTest.runId, passed: latestTest.passedCount, total: latestTest.totalTests, passRatePct: latestTest.passRatePct }
        : 'NOT_RUN',
      evidenceChainValid: evidenceChain.valid,
    };

    const systemInstruction =
      'You are the strict execution-integrity explainer for EMP-013 (TITAN EXECUTION INTEGRITY MONITOR) at SUPREME GOLD AI INSTITUTION. ' +
      'Summarize ONLY the provided verified SQLite execution records. Never invent fills, never assume real trading is allowed, and never fabricate broker status.';
    const prompt =
      `Language: ${parsed.data.language === 'ar' ? 'Arabic (Institutional Financial)' : 'English (Institutional Financial)'}\n` +
      `Question: ${sanitizeExternalBrokerText(parsed.data.question, 400)}\n` +
      `Verified System State JSON:\n${JSON.stringify(verifiedContext, null, 2)}`;

    const resGen = await generateInstitutionalGeminiContent({
      contents: prompt,
      systemInstruction,
      useThinkingConfig: false,
      respectOfflineMode: true,
    });

    if (resGen.offlineBlocked || !resGen.configured) {
      res.json({
        configured: false,
        offlineBlocked: resGen.offlineBlocked,
        explanation:
          parsed.data.language === 'ar'
            ? 'مفتاح GEMINI_API_KEY غير مُعدّ في بيئة الخادم. جميع قرارات التنفيذ والمطابقة تُحسب حتمياً بالمحركات الثمانية عشر ولا تتأثر بعدم توفر الشرح النصي.'
            : 'GEMINI_API_KEY is not configured on the server. All 18 execution integrity engines remain 100% deterministic without AI text generation.',
      });
      return;
    }

    if (resGen.ok) {
      res.json({
        configured: true,
        model: resGen.model,
        fallbackUsed: resGen.fallbackUsed,
        explanation: resGen.text || 'No narrative returned.',
      });
      return;
    }

    res.status(502).json({
      error_code: 'ERR_GEMINI_UNAVAILABLE',
      error: resGen.error || 'Gemini explanation request failed.',
    });
  });
}
