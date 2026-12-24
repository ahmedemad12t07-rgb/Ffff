/**
 * EMP-011 – Express REST API v1 Routes
 * Enforces Zod validation, RBAC, sliding-window rate limiting, idempotency,
 * fail-closed execution prohibition, and verified-record-only Gemini explanations.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { requireAuth } from '../../../server/auth.ts';
import { generateInstitutionalGeminiContent } from '../../../server/engines/geminiEngine.ts';
import { isOfflineBuildMode } from '../../../server/offlineMode.ts';
import { mt5BridgeEngine } from '../../../server/engines/mt5BridgeEngine.ts';
import { createBoundedRateLimiter } from '../../../server/security/boundedRateLimiter.ts';
import {
  EMP011_IDENTITY,
  OFFICIAL_25_ENGINES,
  OFFICIAL_25_REPORTS,
  PROTECTION_LEVELS,
} from '../../shared/constants/index.ts';
import {
  AccountSnapshotInputSchema,
  BrokerSpecificationInputSchema,
  CurrencyRateInputSchema,
  HistoricalCsvImportSchema,
  MarketPriceSnapshotInputSchema,
  MonteCarloRequestSchema,
  ProposedTradeInputSchema,
  RecoveryApprovalSchema,
  RiskPolicyInputSchema,
  StressTestRequestSchema,
} from '../../shared/schemas/index.ts';
import type { AccountProfileSnapshot, BrokerSpecificationSnapshot, RiskPolicyRecord } from '../../shared/types/index.ts';
import { runEng001AccountConfiguration } from '../../core/account/index.ts';
import { evaluate23AcceptanceGates, generateInstitutionalReport, runEng025CapitalAudit } from '../../core/audit/index.ts';
import { validateAndRunHistoricalBacktest } from '../../core/backtesting/index.ts';
import { runEng002BrokerSpecification } from '../../core/broker_specs/index.ts';
import { runEng015CurrencyConversion } from '../../core/currency/index.ts';
import { runEng019And023PreTradeGate } from '../../core/decision_engine/index.ts';
import { validateReadOnlyImportPayload } from '../../core/demo_monitoring/index.ts';
import { runAll25Emp011Engines } from '../../core/engines/registry.ts';
import { runEng016ExposureIntelligence, runEng017CorrelationRisk } from '../../core/exposure/index.ts';
import { FORMULA_REGISTRY } from '../../core/formulas/index.ts';
import { hasEmp011Permission, mapInstitutionalRoleToEmp011Role } from '../../core/governance/index.ts';
import { runEng010MarginIntelligence } from '../../core/margin/index.ts';
import { runEng005PositionSizing } from '../../core/position_sizing/index.ts';
import { runEng009DrawdownIntelligence } from '../../core/protection/index.ts';
import { runEng004RiskBudget, runEng008TotalRiskAggregation } from '../../core/risk/index.ts';
import { runEng021StressTesting, runEng022MonteCarlo } from '../../core/simulation/index.ts';
import { checkPostgresHealth } from '../../database/postgresAdapter.ts';
import {
  appendEmp011AuditEvent,
  approveEmergencyRecovery,
  approveRiskPolicy,
  createDraftRiskPolicy,
  ensureEmp011Database,
  getActiveEmergencyHalt,
  getActiveRiskPolicy,
  getDecisionByIdempotencyKey,
  getEmp011PersistenceCounts,
  getLatestAccountSnapshot,
  getLatestBrokerSpecification,
  getLatestCurrencyRate,
  getLatestMarketSnapshot,
  getLatestTestBatch,
  getOpenPositions,
  getPendingOrders,
  listAuditEvents,
  listBrokerSpecifications,
  listHistoricalDatasets,
  listIncidents,
  listReports,
  listRiskDecisions,
  listRiskPolicies,
  persistRiskDecisionWithAudit,
  recordIncident,
  replacePositionsAndOrders,
  saveAccountSnapshot,
  saveBrokerSpecification,
  saveCurrencyRate,
  saveHistoricalDataset,
  saveMarketSnapshot,
  saveReportRecord,
  saveSimulationRun,
  saveTestExecutions,
  triggerEmergencyHalt,
  verifyEmp011AuditChain,
} from '../../database/sqliteStore.ts';
import { executeEmp011TestSuite } from '../../tests/suiteRunner.ts';
import { getEmp011IntegrationContracts } from '../integrations/contracts.ts';
import { EMP011_OPENAPI_SPEC } from '../openapi.ts';

const emp011RateLimiter = createBoundedRateLimiter({ windowMs: 60_000, maxEntries: 2000 });
function allowRate(actorId: string, maxPerMin = 60): boolean {
  return emp011RateLimiter.allow(actorId, maxPerMin);
}

function getActor(req: Request): { actorId: string; roleId: string } {
  return {
    actorId: req.user?.id || 'UNKNOWN',
    roleId: req.user?.role_id || 'OTHER_EMPLOYEE',
  };
}

export function registerEmp011Routes(app: Express): void {
  ensureEmp011Database();

  // OpenAPI 3.1 Spec
  app.get('/api/v1/openapi.json', requireAuth, (_req: Request, res: Response) => {
    res.json(EMP011_OPENAPI_SPEC);
  });

  // 1. Health & Persistence Status (both legacy /api/v1/health and standardized /api/v1/emp011/health)
  app.get(['/api/v1/health', '/api/v1/emp011/health'], requireAuth, async (_req: Request, res: Response) => {
    const pgHealth = await checkPostgresHealth();
    const auditChain = verifyEmp011AuditChain();
    const mt5Status = mt5BridgeEngine.getStatus();
    res.json({
      employee: EMP011_IDENTITY,
      status: 'OPERATIONAL_VALIDATION_MODE',
      sqlitePersistence: 'ACTIVE',
      postgresql: pgHealth,
      auditChain,
      mt5Bridge: mt5Status,
      offlineBuildMode: isOfflineBuildMode(),
      checkedAtUtc: new Date().toISOString(),
    });
  });

  // 2. Master Overview for EMP-011 26-page Workbench
  app.get('/api/v1/emp011/overview', requireAuth, async (req: Request, res: Response) => {
    try {
      const { roleId } = getActor(req);
      const account = getLatestAccountSnapshot();
      const spec = getLatestBrokerSpecification('XAUUSD');
      const policy = getActiveRiskPolicy();
      const market = getLatestMarketSnapshot('XAUUSD');
      const currencyRate =
        account && spec && spec.profitCurrency !== account.accountCurrency
          ? getLatestCurrencyRate(spec.profitCurrency, account.accountCurrency)
          : null;
      const openPositions = getOpenPositions(account?.accountId);
      const pendingOrders = getPendingOrders(account?.accountId);
      const haltState = getActiveEmergencyHalt();
      const auditChain = verifyEmp011AuditChain();
      const pgHealth = await checkPostgresHealth();
      const mt5Status = mt5BridgeEngine.getStatus();
      const testResults = getLatestTestBatch();
      const historicalDatasets = listHistoricalDatasets();

      const enginesRun = runAll25Emp011Engines({
        account,
        spec,
        policy,
        market,
        currencyRate,
        openPositions,
        pendingOrders,
        existingHaltActive: haltState.halted,
        actorRoleId: roleId,
        auditChainValid: auditChain.valid,
        totalAuditEvents: auditChain.totalEntries,
      });

      const gates = evaluate23AcceptanceGates({
        account,
        spec,
        policy,
        postgresConnected: pgHealth.connected,
        mt5BridgeConnected: mt5Status.connected,
        backtestValidatedCount: historicalDatasets.filter((d) => d.validationStatus !== 'BLOCKED').length,
        auditChainValid: auditChain.valid,
        testResults,
      });

      const established =
        Boolean(account && account.centVerificationStatus === 'VERIFIED') &&
        Boolean(spec && spec.verified) &&
        Boolean(policy && policy.status === 'APPROVED') &&
        !haltState.halted;

      res.json({
        identity: EMP011_IDENTITY,
        operationalStatus: haltState.halted
          ? 'HALTED'
          : established
          ? 'ESTABLISHED_VALIDATION_ACTIVE'
          : EMP011_IDENTITY.initialStatus,
        actorRole: mapInstitutionalRoleToEmp011Role(roleId),
        rawRole: roleId,
        account,
        brokerSpecs: listBrokerSpecifications(),
        activeSpec: spec,
        activePolicy: policy,
        policies: listRiskPolicies(),
        market,
        currencyRate,
        openPositions,
        pendingOrders,
        haltState,
        protectionLevels: PROTECTION_LEVELS,
        engines: {
          executedAtUtc: new Date().toISOString(),
          results: OFFICIAL_25_ENGINES.map((meta) => enginesRun.results[meta.id]),
          summary: {
            total: OFFICIAL_25_ENGINES.length,
            ...enginesRun.summary,
          },
        },
        formulas: FORMULA_REGISTRY,
        decisions: listRiskDecisions(40),
        auditEvents: listAuditEvents(60),
        auditChain,
        reportsCatalog: OFFICIAL_25_REPORTS,
        reports: listReports(30),
        historicalDatasets,
        testResults,
        gates,
        contracts: getEmp011IntegrationContracts(mt5Status.configured),
        incidents: listIncidents(25),
        postgresql: pgHealth,
        mt5Bridge: mt5Status,
        persistenceCounts: getEmp011PersistenceCounts(),
      });
    } catch (err) {
      res.status(500).json({
        errorCode: 'EMP011_OVERVIEW_ERROR',
        error: err instanceof Error ? err.message : 'Failed to load EMP-011 overview',
      });
    }
  });

  // 3. Account & Cent Verification
  app.get('/api/v1/account', requireAuth, (_req: Request, res: Response) => {
    const account = getLatestAccountSnapshot();
    const eng001 = runEng001AccountConfiguration(account);
    res.json({ account, validation: eng001 });
  });

  app.post('/api/v1/account/snapshot', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'record_account_snapshot')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to record account snapshot.' });
      return;
    }
    const parsed = AccountSnapshotInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const d = parsed.data;
    const snap: AccountProfileSnapshot = {
      accountId: d.accountId,
      accountType: d.accountType,
      brokerAccountType: d.brokerAccountType,
      accountCurrency: d.accountCurrency,
      displayCurrency: d.displayCurrency,
      displayUnit: d.displayUnit,
      moneyScale: d.moneyScale,
      centConversionVerified: d.centConversionVerified,
      centVerificationSource: d.centVerificationSource,
      centVerificationStatus: 'ACCOUNT_SPECIFICATION_UNVERIFIED',
      balance: d.balance,
      equity: d.equity,
      credit: d.credit,
      freeMargin: d.freeMargin,
      usedMargin: d.usedMargin,
      realizedPnlToday: d.realizedPnlToday,
      floatingPnl: d.floatingPnl,
      peakEquity: d.peakEquity,
      dailyStartingEquity: d.dailyStartingEquity,
      dailyResetTimezone: d.dailyResetTimezone,
      consecutiveLosses: d.consecutiveLosses,
      leverage: d.leverage,
      accountStatus: d.accountStatus,
      broker: d.broker,
      platform: d.platform,
      accountUnitConvention: d.accountUnitConvention,
      timestampUtc: d.timestampUtc,
      source: d.source,
      version: 1,
    };
    const saved = saveAccountSnapshot(snap, actorId, roleId);
    const validation = runEng001AccountConfiguration(saved);
    res.status(201).json({ account: saved, validation });
  });

  // 4. Broker Specifications
  app.get('/api/v1/broker/specifications', requireAuth, (_req: Request, res: Response) => {
    res.json({ specifications: listBrokerSpecifications(), active: getLatestBrokerSpecification('XAUUSD') });
  });

  app.post('/api/v1/broker/specifications/validate', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'validate_broker_spec')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to validate broker specifications.' });
      return;
    }
    const parsed = BrokerSpecificationInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const spec: BrokerSpecificationSnapshot = {
      ...parsed.data,
      initialMarginPerLot: parsed.data.initialMarginPerLot ?? null,
    };
    const check = runEng002BrokerSpecification(spec);
    if (!check.data.valid) {
      res.status(422).json({ errorCode: 'BROKER_SPEC_INVALID', validation: check });
      return;
    }
    const saved = saveBrokerSpecification(spec, actorId, roleId);
    res.status(201).json({ specification: saved, validation: check });
  });

  // 5. Risk Policy (Strictly MGR-003 / CEO for creation & approval)
  app.get('/api/v1/risk-policy', requireAuth, (_req: Request, res: Response) => {
    const active = getActiveRiskPolicy();
    res.json({
      status: active ? 'APPROVED' : 'RISK_POLICY_NOT_CONFIGURED',
      activePolicy: active,
      history: listRiskPolicies(),
    });
  });

  app.post('/api/v1/risk-policy', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'create_risk_policy')) {
      res.status(403).json({
        errorCode: 'EMP011_POLICY_AUTHORITY_DENIED',
        error: 'Only MGR-003 may create risk policies. Employees cannot alter policy limits.',
      });
      return;
    }
    const parsed = RiskPolicyInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const now = new Date().toISOString();
    const policy: RiskPolicyRecord = {
      policyId: `POL-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      ...parsed.data,
      status: 'DRAFT',
      createdBy: actorId,
      approvedBy: null,
      approvedAtUtc: null,
      createdAtUtc: now,
    };
    const saved = createDraftRiskPolicy(policy, actorId, roleId);
    res.status(201).json({ policy: saved });
  });

  app.post('/api/v1/risk-policy/approve', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'approve_risk_policy')) {
      res.status(403).json({
        errorCode: 'EMP011_POLICY_APPROVAL_DENIED',
        error: 'Only MGR-003 may approve risk policies.',
      });
      return;
    }
    const { policyId, notes } = req.body as { policyId?: string; notes?: string };
    if (!policyId) {
      res.status(400).json({ errorCode: 'MISSING_POLICY_ID', error: 'policyId is required.' });
      return;
    }
    try {
      const approved = approveRiskPolicy(policyId, actorId, roleId, notes || 'Approved by MGR-003');
      res.json({ policy: approved });
    } catch (err) {
      res.status(404).json({ errorCode: 'POLICY_NOT_FOUND', error: err instanceof Error ? err.message : 'Not found' });
    }
  });

  // 6. Market Quote & Currency Rate inputs
  app.post('/api/v1/emp011/market-snapshot', requireAuth, (req: Request, res: Response) => {
    const { roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'record_account_snapshot') && !hasEmp011Permission(roleId, 'validate_broker_spec')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to submit market snapshots.' });
      return;
    }
    const parsed = MarketPriceSnapshotInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    saveMarketSnapshot(parsed.data);
    res.status(201).json({ market: parsed.data });
  });

  app.post('/api/v1/emp011/currency-rate', requireAuth, (req: Request, res: Response) => {
    const { roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'record_account_snapshot') && !hasEmp011Permission(roleId, 'validate_broker_spec')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to submit currency rates.' });
      return;
    }
    const parsed = CurrencyRateInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    saveCurrencyRate(parsed.data);
    res.status(201).json({ currencyRate: parsed.data });
  });

  // 7. Position Sizing Calculator
  app.post('/api/v1/position-sizing/calculate', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'calculate_position_size') && !hasEmp011Permission(roleId, 'submit_trade_validation')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to calculate position sizing.' });
      return;
    }
    if (!allowRate(actorId)) {
      res.status(429).json({ errorCode: 'RATE_LIMIT_EXCEEDED', error: 'Too many requests.' });
      return;
    }
    const parsed = ProposedTradeInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification(parsed.data.symbol);
    const policy = getActiveRiskPolicy();
    const market = getLatestMarketSnapshot(parsed.data.symbol);
    if (!account || !spec || !policy || policy.status !== 'APPROVED') {
      res.status(422).json({
        errorCode: !policy ? 'RISK_POLICY_NOT_CONFIGURED' : 'PREREQUISITE_DATA_MISSING',
        error: 'Verified account, verified broker spec, and approved risk policy are required.',
      });
      return;
    }
    const acctCheck = runEng001AccountConfiguration(account);
    if (!acctCheck.data.validated) {
      res.status(422).json({ errorCode: acctCheck.data.verificationStatus, error: acctCheck.errors.join(' | ') });
      return;
    }
    const fxRate =
      spec.profitCurrency !== account.accountCurrency
        ? getLatestCurrencyRate(spec.profitCurrency, account.accountCurrency)
        : null;
    const fxEng = runEng015CurrencyConversion({
      fromCurrency: spec.profitCurrency,
      toCurrency: account.accountCurrency,
      rateSnapshot: fxRate,
      amountToConvert: spec.tickValue,
    });
    if (!fxEng.data.valid) {
      res.status(422).json({ errorCode: 'CURRENCY_CONVERSION_BLOCKED', error: fxEng.errors.join(' | ') });
      return;
    }
    const budgetEng = runEng004RiskBudget({ account, policy, requestedRiskPct: parsed.data.requestedRiskPct });
    if (budgetEng.status !== 'OK') {
      res.status(422).json({ errorCode: 'RISK_BUDGET_REJECTED', error: budgetEng.errors.join(' | ') });
      return;
    }
    const sizing = runEng005PositionSizing({
      trade: parsed.data,
      spec,
      market,
      riskBudgetAmount: budgetEng.data.perTradeRiskBudget,
      riskBase: budgetEng.data.riskBase,
      tickValueAccountCurrency: fxEng.data.convertedSampleUnit || spec.tickValue,
    });
    res.json({ sizing, budget: budgetEng.data, currency: fxEng.data });
  });

  // 8. Final 19-Step Pre-Trade Risk Gate
  app.post('/api/v1/risk/pre-trade/validate', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'run_pre_trade_validation') && !hasEmp011Permission(roleId, 'submit_trade_validation')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to run pre-trade risk validation.' });
      return;
    }
    if (!allowRate(actorId)) {
      res.status(429).json({ errorCode: 'RATE_LIMIT_EXCEEDED', error: 'Too many requests.' });
      return;
    }
    const parsed = ProposedTradeInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }

    if (parsed.data.idempotencyKey) {
      const existing = getDecisionByIdempotencyKey(parsed.data.idempotencyKey);
      if (existing) {
        res.json({ idempotentReplay: true, decisionRecord: existing });
        return;
      }
    }

    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification(parsed.data.symbol);
    const policy = getActiveRiskPolicy();
    const market = getLatestMarketSnapshot(parsed.data.symbol);
    const fxRate =
      account && spec && spec.profitCurrency !== account.accountCurrency
        ? getLatestCurrencyRate(spec.profitCurrency, account.accountCurrency)
        : null;
    const openPositions = getOpenPositions(account?.accountId);
    const pendingOrders = getPendingOrders(account?.accountId);
    const haltState = getActiveEmergencyHalt();

    try {
      const output = runEng019And023PreTradeGate({
        trade: { ...parsed.data, submittedBy: actorId },
        account,
        spec,
        policy,
        market,
        currencyRate: fxRate,
        openPositions,
        pendingOrders,
        existingHaltActive: haltState.halted,
      });

      persistRiskDecisionWithAudit(output.decisionRecord, actorId, roleId);

      if (
        output.decisionRecord.decision === 'HALT' &&
        !haltState.halted &&
        (hasEmp011Permission(roleId, 'trigger_emergency_halt') || hasEmp011Permission(roleId, 'trigger_halt'))
      ) {
        triggerEmergencyHalt({
          protectionLevel: output.decisionRecord.protectionLevel,
          triggers: output.decisionRecord.reasonCodes,
          actions: ['BLOCK_NEW_TRADES', 'HALT', 'ALERT_MGR_003'],
          actorId,
          actorRole: roleId,
        });
      }

      res.json({ idempotentReplay: false, ...output });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Critical pre-trade failure';
      recordIncident({
        errorClass: 'PRE_TRADE_VALIDATION_FAILURE',
        severity: 'CRITICAL',
        message: msg,
        fallbackTaken: 'Fail-closed: No PASS decision issued.',
      });
      res.status(500).json({ errorCode: 'PRE_TRADE_FAILED_CLOSED', error: msg });
    }
  });

  // 9. Decision History, Exposure, Margin, Drawdown Status
  app.get('/api/v1/risk/decisions', requireAuth, (_req: Request, res: Response) => {
    res.json({ decisions: listRiskDecisions(60) });
  });

  app.get('/api/v1/risk/exposure', requireAuth, (_req: Request, res: Response) => {
    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification('XAUUSD');
    const policy = getActiveRiskPolicy();
    const openPositions = getOpenPositions(account?.accountId);
    const pendingOrders = getPendingOrders(account?.accountId);
    if (!account || !spec) {
      res.json({ status: 'DATA_MISSING', exposure: null, totalRisk: null, correlation: null });
      return;
    }
    const exposure = runEng016ExposureIntelligence({ spec, policy, openPositions });
    const totalRisk = runEng008TotalRiskAggregation({
      account,
      spec,
      tickValueAccountCurrency: spec.tickValue,
      openPositions,
      pendingOrders,
      proposedTradeRisk: '0',
      maxOpenRiskBudget: policy ? String((Number(account.equity) * Number(policy.maxOpenRiskPct)) / 100) : '0',
    });
    const correlation = runEng017CorrelationRisk({
      primaryRisk: totalRisk.data.openPositionsRisk,
      secondaryRisk: totalRisk.data.pendingOrdersRisk,
    });
    res.json({ exposure, totalRisk, correlation });
  });

  app.get('/api/v1/margin/status', requireAuth, (_req: Request, res: Response) => {
    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification('XAUUSD');
    const policy = getActiveRiskPolicy();
    const market = getLatestMarketSnapshot('XAUUSD');
    if (!account) {
      res.json({ status: 'ACCOUNT_MISSING', margin: null });
      return;
    }
    const margin = runEng010MarginIntelligence({
      account,
      spec,
      policy,
      proposedVolumeLots: '0',
      entryPrice: market?.ask || '2650',
    });
    res.json({ margin });
  });

  app.get('/api/v1/drawdown/status', requireAuth, (_req: Request, res: Response) => {
    const account = getLatestAccountSnapshot();
    const policy = getActiveRiskPolicy();
    if (!account) {
      res.json({ status: 'ACCOUNT_MISSING', drawdown: null });
      return;
    }
    const drawdown = runEng009DrawdownIntelligence({ account, policy });
    res.json({ drawdown });
  });

  // 10. Stress & Monte Carlo Simulations
  app.post('/api/v1/simulation/stress', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'run_simulations')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to run stress simulations.' });
      return;
    }
    const parsed = StressTestRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification('XAUUSD');
    const policy = getActiveRiskPolicy();
    const market = getLatestMarketSnapshot('XAUUSD');
    if (!account || !spec) {
      res.status(422).json({ errorCode: 'MISSING_ACCOUNT_OR_SPEC', error: 'Account and broker specification required.' });
      return;
    }
    const result = runEng021StressTesting({
      account,
      spec,
      volumeLots: spec.minVolume,
      stopLossTicks: '1000',
      tickValueAccountCurrency: spec.tickValue,
      baseSpreadPoints: market?.spreadPoints || '30',
      usedMarginForPosition: '26.5',
      emergencyStopThresholdPct: policy?.emergencyStopThresholdPct || '10',
      stress: parsed.data,
    });
    saveSimulationRun({
      simulationType: 'STRESS_TEST',
      seed: null,
      inputs: parsed.data,
      results: result.data as unknown as Record<string, unknown>,
      createdBy: actorId,
    });
    res.json(result);
  });

  app.post('/api/v1/simulation/monte-carlo', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'run_simulations')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to run Monte Carlo simulations.' });
      return;
    }
    const parsed = MonteCarloRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const result = runEng022MonteCarlo(parsed.data);
    saveSimulationRun({
      simulationType: 'MONTE_CARLO',
      seed: parsed.data.seed,
      inputs: parsed.data,
      results: result.data as unknown as Record<string, unknown>,
      createdBy: actorId,
    });
    res.json(result);
  });

  // 11. Emergency Halt & Recovery Governance
  app.post('/api/v1/emp011/emergency/halt', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'trigger_emergency_halt') && !hasEmp011Permission(roleId, 'trigger_halt')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to trigger emergency halt.' });
      return;
    }
    const reason = String((req.body as { reason?: string })?.reason || 'MANUAL_CAPITAL_PROTECTION_HALT');
    const id = triggerEmergencyHalt({
      protectionLevel: 'LEVEL_4_HALTED',
      triggers: [reason],
      actions: ['BLOCK_NEW_TRADES', 'HALT', 'ALERT_MGR_003'],
      actorId,
      actorRole: roleId,
    });
    res.json({ halted: true, eventId: id });
  });

  app.post('/api/v1/emp011/emergency/recover', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    const halt = getActiveEmergencyHalt();
    const reqPerm = halt.protectionLevel === 'LEVEL_5_CRITICAL_ESCALATION' ? 'approve_critical_recovery' : 'approve_recovery';
    if (!hasEmp011Permission(roleId, reqPerm)) {
      res.status(403).json({
        errorCode: 'UNAUTHORIZED_RECOVERY_ATTEMPT',
        error: `Recovery requires ${halt.protectionLevel === 'LEVEL_5_CRITICAL_ESCALATION' ? 'CEO' : 'MGR-003'} approval.`,
      });
      return;
    }
    const parsed = RecoveryApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const out = approveEmergencyRecovery({
      actorId,
      actorRole: roleId,
      reason: parsed.data.reason,
      verifiedConditions: parsed.data.verifiedConditions,
    });
    res.json({ recovered: true, ...out });
  });

  // 12. Historical Backtesting CSV Import & Validation
  app.post('/api/v1/emp011/backtest/validate', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'run_backtest_validation')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role for backtest validation.' });
      return;
    }
    const parsed = HistoricalCsvImportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errorCode: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }
    const spec = getLatestBrokerSpecification('XAUUSD');
    const policy = getActiveRiskPolicy();
    const result = validateAndRunHistoricalBacktest({
      ...parsed.data,
      spec,
      policy,
    });
    saveHistoricalDataset(result);
    appendEmp011AuditEvent({
      actorId,
      actorRole: roleId,
      action: 'HISTORICAL_BACKTEST_VALIDATED',
      entityType: 'historical_dataset',
      entityId: result.datasetId,
      details: { validationStatus: result.validationStatus, barCount: result.barCount },
    });
    res.status(201).json(result);
  });

  // 13. Audit Events & Independent Audit
  app.get('/api/v1/audit/events', requireAuth, (_req: Request, res: Response) => {
    const events = listAuditEvents(100);
    const chain = verifyEmp011AuditChain();
    const audit = runEng025CapitalAudit({
      account: getLatestAccountSnapshot(),
      spec: getLatestBrokerSpecification('XAUUSD'),
      policy: getActiveRiskPolicy(),
      auditChainValid: chain.valid,
      totalAuditEvents: chain.totalEntries,
    });
    res.json({ events, chain, audit });
  });

  // 14. Institutional Reports (25 Official Reports)
  app.get('/api/v1/reports', requireAuth, (_req: Request, res: Response) => {
    res.json({ catalog: OFFICIAL_25_REPORTS, reports: listReports(40) });
  });

  app.post('/api/v1/reports', requireAuth, async (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'generate_reports')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to generate reports.' });
      return;
    }
    const reportCode = String((req.body as { reportCode?: string })?.reportCode || 'FINAL_INSTITUTIONAL_AUDIT');
    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification('XAUUSD');
    const policy = getActiveRiskPolicy();
    const pgHealth = await checkPostgresHealth();
    const mt5Status = mt5BridgeEngine.getStatus();
    const testResults = getLatestTestBatch();
    const testSummary = {
      total: testResults.length,
      passed: testResults.filter((t) => t.status === 'PASS').length,
      failed: testResults.filter((t) => t.status === 'FAIL').length,
      blocked: testResults.filter((t) => t.status === 'BLOCKED').length,
    };

    const report = generateInstitutionalReport({
      reportCode,
      account,
      spec,
      policy,
      engineSnapshot: {},
      decisionsCount: listRiskDecisions(100).length,
      auditEventsCount: verifyEmp011AuditChain().totalEntries,
      postgresStatus: pgHealth.status,
      mt5BridgeStatus: mt5Status.connected ? 'CONNECTED' : 'NOT_CONFIGURED',
      testSummary,
    });
    saveReportRecord(report);
    appendEmp011AuditEvent({
      actorId,
      actorRole: roleId,
      action: 'REPORT_GENERATED',
      entityType: 'report',
      entityId: report.reportId,
      details: { reportCode: report.reportCode, reportHash: report.reportHash },
    });
    res.status(201).json({ report });
  });

  // 15. Read-Only External Integration & Demo Validation
  app.post('/api/v1/integrations/account/import', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (!hasEmp011Permission(roleId, 'import_readonly_account')) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role for read-only import.' });
      return;
    }
    const validation = validateReadOnlyImportPayload(req.body);
    if (!validation.valid || !validation.payload) {
      const isExecAttempt = validation.errors.some((e) => e.includes('EMP011_EXECUTION_PROHIBITED'));
      res.status(isExecAttempt ? 403 : 400).json({
        errorCode: isExecAttempt ? 'EMP011_EXECUTION_PROHIBITED' : 'VALIDATION_ERROR',
        errors: validation.errors,
      });
      return;
    }
    const p = validation.payload;
    const acct: AccountProfileSnapshot = {
      accountId: 'DEMO-READONLY-001',
      accountType: p.account.accountType,
      brokerAccountType: `${p.account.platform}_${p.account.accountType}`,
      accountCurrency: p.account.currency.toUpperCase(),
      displayCurrency: p.account.currency.toUpperCase(),
      displayUnit: p.account.accountType === 'CENT' ? 'CENT' : p.account.currency.toUpperCase(),
      moneyScale: p.account.moneyScale != null ? String(p.account.moneyScale) : p.account.accountType === 'CENT' ? null : '1',
      centConversionVerified: p.account.centConversionVerified,
      centVerificationSource: p.account.centConversionVerified ? p.source : null,
      centVerificationStatus: 'ACCOUNT_SPECIFICATION_UNVERIFIED',
      balance: p.account.balance,
      equity: p.account.equity,
      credit: '0',
      freeMargin: p.account.freeMargin,
      usedMargin: p.account.usedMargin,
      realizedPnlToday: '0',
      floatingPnl: String(Number(p.account.equity) - Number(p.account.balance)),
      peakEquity: p.account.equity,
      dailyStartingEquity: p.account.balance,
      dailyResetTimezone: 'UTC',
      consecutiveLosses: 0,
      leverage: p.account.leverage,
      accountStatus: 'READ_ONLY',
      broker: p.account.broker,
      platform: p.account.platform,
      accountUnitConvention:
        p.account.accountType === 'CENT'
          ? p.account.centConversionVerified
            ? `${p.account.moneyScale} units = 1 base`
            : 'UNVERIFIED_CENT_SCALE'
          : '1:1 Base Currency',
      timestampUtc: p.timestampUtc,
      source: p.source,
      version: 1,
    };
    const savedAcct = saveAccountSnapshot(acct, actorId, roleId);

    const spec: BrokerSpecificationSnapshot = {
      specId: `SPEC-${p.symbolSpec.symbol}-${Date.now()}`,
      symbol: p.symbolSpec.symbol.toUpperCase(),
      contractSize: p.symbolSpec.contractSize,
      tickSize: p.symbolSpec.tickSize,
      tickValue: p.symbolSpec.tickValue,
      profitCurrency: p.account.currency.toUpperCase(),
      marginCurrency: p.account.currency.toUpperCase(),
      contractCurrency: 'XAU',
      minVolume: p.symbolSpec.minVolume,
      maxVolume: p.symbolSpec.maxVolume,
      volumeStep: p.symbolSpec.volumeStep,
      marginRequirementMode: 'LEVERAGE_BASED',
      marginRateOrLeverage: String(p.account.leverage),
      initialMarginPerLot: null,
      stopLevelPoints: '10',
      commissionModel: 'NONE',
      commissionValue: '0',
      swapLongPerLot: '0',
      swapShortPerLot: '0',
      swapMode: 'CURRENCY',
      tradingSessions: [{ session: '24/5', openUtc: '00:00', closeUtc: '23:59' }],
      contractCalculationMode: 'METALS_CFD',
      executionSpecification: 'READ_ONLY_BRIDGE_IMPORT',
      source: p.source,
      verified: true,
      verificationTimestampUtc: p.timestampUtc,
      version: `RO-${Date.now()}`,
    };
    saveBrokerSpecification(spec, actorId, roleId);

    replacePositionsAndOrders(
      savedAcct.accountId,
      p.openPositions.map((pos) => ({
        ...pos,
        swapAccrued: '0',
        commissionPaid: '0',
        openedAtUtc: p.timestampUtc,
      })),
      p.pendingOrders.map((ord) => ({
        ...ord,
        takeProfit: null,
        createdAtUtc: p.timestampUtc,
      }))
    );

    res.json({ imported: true, account: savedAcct, specification: spec, readOnlyEnforced: true });
  });

  app.get('/api/v1/integrations/status', requireAuth, async (_req: Request, res: Response) => {
    const mt5Status = mt5BridgeEngine.getStatus();
    const pgHealth = await checkPostgresHealth();
    res.json({
      mt5Bridge: mt5Status,
      postgresql: pgHealth,
      contracts: getEmp011IntegrationContracts(mt5Status.configured),
    });
  });

  // 16. Automated 75+ Test Suite Runner
  app.post('/api/v1/emp011/tests/run', requireAuth, async (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    if (
      !hasEmp011Permission(roleId, 'run_backtest_validation') &&
      !hasEmp011Permission(roleId, 'trigger_halt') &&
      !hasEmp011Permission(roleId, 'override_halt_approval')
    ) {
      res.status(403).json({ errorCode: 'FORBIDDEN', error: 'Insufficient role to execute EMP-011 test suite.' });
      return;
    }
    const out = await executeEmp011TestSuite();
    const batchId = `BATCH011-${Date.now()}`;
    saveTestExecutions(batchId, out.results);
    appendEmp011AuditEvent({
      actorId,
      actorRole: roleId,
      action: 'TEST_SUITE_EXECUTED',
      entityType: 'test_batch',
      entityId: batchId,
      details: out.summary,
    });
    res.json({ batchId, ...out });
  });

  // 17. Strict Read-Only Execution Guard (EMP-011 NEVER executes broker orders)
  app.post('/api/v1/emp011/execute-order', requireAuth, (req: Request, res: Response) => {
    const { actorId, roleId } = getActor(req);
    appendEmp011AuditEvent({
      actorId,
      actorRole: roleId,
      action: 'BLOCKED_EXECUTION_ATTEMPT',
      entityType: 'execution_guard',
      entityId: 'EMP-011',
      details: { body: req.body },
    });
    res.status(403).json({
      errorCode: 'EMP011_EXECUTION_PROHIBITED',
      error: 'EMP-011 is strictly forbidden from executing, modifying, or closing broker orders.',
    });
  });

  // 18. Gemini Explanation Endpoint (Strictly grounded in an existing verified decision/report record)
  app.post('/api/v1/emp011/explain', requireAuth, async (req: Request, res: Response) => {
    const { decisionId, reportId, language } = req.body as {
      decisionId?: string;
      reportId?: string;
      language?: 'ar' | 'en';
    };
    const decisions = listRiskDecisions(50);
    const reports = listReports(40);
    const targetDecision = decisionId ? decisions.find((d) => d.decisionId === decisionId) : null;
    const targetReport = reportId ? reports.find((r) => r.reportId === reportId) : null;

    if (!targetDecision && !targetReport) {
      res.status(404).json({
        errorCode: 'VERIFIED_RECORD_REQUIRED',
        error: 'Gemini explanation requires an existing verified decisionId or reportId.',
      });
      return;
    }

    const instruction =
      language === 'en'
        ? 'Explain ONLY the verified deterministic calculation record provided. Never invent numbers, never change policy, never issue a PASS verdict.'
        : 'اشرح فقط سجل الحسابات الموثق المرفق باللغة العربية الرصينة. يُمنع اختراع أي أرقام أو تعديل السياسة أو إصدار قرار موافقة.';

    const resGen = await generateInstitutionalGeminiContent({
      contents: `${instruction}\n\nVERIFIED_RECORD:\n${JSON.stringify(targetDecision || targetReport)}`,
      useThinkingConfig: false,
      respectOfflineMode: true,
    });

    if (resGen.offlineBlocked) {
      res.json({
        configured: false,
        offlineBlocked: true,
        groundedRecordId: targetDecision?.decisionId || targetReport?.reportId,
        explanation:
          language === 'en'
            ? `OFFLINE_BUILD_MODE is active. Deterministic summary: ${targetDecision ? `${targetDecision.decision} (${targetDecision.reasonSummary})` : `${targetReport!.reportCode} (${targetReport!.riskPolicyVersion})`}`
            : `وضع OFFLINE_BUILD_MODE نشط. الملخص الحتمي الموثق: ${targetDecision ? `${targetDecision.decision} (${targetDecision.reasonSummary})` : `${targetReport!.reportCode} (${targetReport!.riskPolicyVersion})`}`,
      });
      return;
    }

    if (!resGen.configured) {
      res.json({
        configured: false,
        groundedRecordId: targetDecision?.decisionId || targetReport?.reportId,
        explanation:
          language === 'en'
            ? `GEMINI_API_KEY is not configured. Deterministic summary: ${targetDecision ? `${targetDecision.decision} (${targetDecision.reasonSummary})` : `${targetReport!.reportCode} (${targetReport!.riskPolicyVersion})`}`
            : `مفتاح GEMINI_API_KEY غير مهيأ. الملخص الحتمي الموثق: ${targetDecision ? `${targetDecision.decision} (${targetDecision.reasonSummary})` : `${targetReport!.reportCode} (${targetReport!.riskPolicyVersion})`}`,
      });
      return;
    }

    if (resGen.ok) {
      res.json({
        configured: true,
        model: resGen.model,
        fallbackUsed: resGen.fallbackUsed,
        groundedRecordId: targetDecision?.decisionId || targetReport?.reportId,
        explanation: resGen.text || '',
      });
      return;
    }

    res.status(502).json({
      errorCode: 'GEMINI_UNAVAILABLE',
      error: resGen.error || 'Gemini request failed',
    });
  });
}
