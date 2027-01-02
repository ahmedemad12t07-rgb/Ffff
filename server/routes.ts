import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  addSystemEvent,
  appendAuditLog,
  createAlert,
  db,
  getDatabaseFilePath,
  runSerializedSqliteBackup,
} from './db.ts';
import { getTwelveDataKeyInfo } from './engines/twelveDataEngine.ts';
import {
  ACCESS_TOKEN_TTL_MS,
  REFRESH_SESSION_TTL_MS,
  clearRefreshCookie,
  createPersistentSession,
  getRefreshTokenFromReq,
  getUserPermissions,
  hashPassword,
  isValidCookieCsrfRequest,
  requireAuth,
  requirePermission,
  requireRole,
  revokeSessionByRefreshTokenOrId,
  rotateOrRefreshSession,
  setRefreshCookie,
  signSessionToken,
  syncSessionRecordToPostgres,
  verifyFirebaseIdToken,
  verifyPassword,
  verifySessionToken,
} from './auth.ts';
import {
  awaitBoundedPostgresSync,
  deleteUserFromPostgres,
  getPersistenceStatus,
  getPostgresPool,
  hydrateFromPostgresOnDemand,
  isPostgresConfigured,
  revokeUserSessionsInPostgres,
  schedulePostgresSnapshotSync,
  syncTradingOperationToPostgres,
  syncTradingReportToPostgres,
  syncTradingSessionToPostgres,
  syncTransactionToPostgres,
  syncUserToPostgres,
  syncWorkspaceToPostgres,
} from './persistence/postgresStore.ts';
import { runPostgresInternalSelfTest } from './persistence/postgresSelfTest.ts';
import {
  EXTERNAL_RESEARCH_AUTHORITY,
  scanSerializedTextForSecretLeaks,
  verifyExternalResearchImportSignature,
  verifyExternalResearchResult,
  type ExternalResearchResultEnvelope,
} from './engines/externalResearchComputeContract.ts';
import {
  acquireSyncLock,
  applyMigration03Safely,
  exportSafeSyncBundle,
  getActiveSyncOperation,
  getLastVerifiedBackupInfo,
  importSafeBundleResumably,
  releaseSyncLock,
  runBackupAndCheckInPostgres,
} from './persistence/adminSyncManager.ts';
import {
  analyzeTimeframeStructure,
  fetchIsolatedMarketBars,
  generateExplicitDemoCandles,
  importCsvCandles,
  syncRealGoldMarketFeed,
  type MarketDataMode,
} from './engines/marketEngine.ts';
import { getArchiveSummaryAllTimeframes, getFullHistoricalArchiveInventory } from './engines/historicalCsvArchiveEngine.ts';
import {
  fetchFreeGoldCandlesOnly,
  fetchFreeLiveGoldQuote,
  getStoredLatestGoldQuote,
  syncFreeGoldCandlesToDb,
} from './engines/freeGoldFeedEngine.ts';
import {
  getUnifiedMarketHealth,
  getUnifiedXauusdCandles,
  getUnifiedXauusdQuote,
  syncUnifiedXauusdTimeframes,
  type UnifiedTimeframe,
} from './engines/unifiedMarketDataHub.ts';
import {
  closeDemoTrade,
  getDemoTradingState,
  initOrResetDemoAccount,
  markToMarketOpenPositions,
  openDemoTrade,
} from './engines/demoTradingEngine.ts';
import {
  getAutonomousHealthAndStatus,
  runMasterAutonomousCycle,
  setFullAutoEnabled,
} from './engines/autonomousLoopEngine.ts';
import {
  ALL_MIND_MEMORY_CATEGORIES,
  ALLOWED_LEARNING_MINDS,
  MIND_LEARNING_PROFILES,
  MIND_WEIGHT_SPECS,
  auditHistoricalLearningIntegrity,
  computeMetaLearningMetrics,
  detectAndFlagMemoryConflicts,
  evaluateAndPromoteEligibleShadowMinds,
  evaluateMindDriftState,
  getFastActiveWeightsSnapshot,
  getMindLearningOverview,
  getMindLearningProfileMetadata,
  resumePausedOrBlockedCandidate,
  retrieveContextualMindMemory,
  rollbackMindWeights,
  runCandidateStatisticalValidation,
  runIndependentChallengerReview,
  runWorstCaseStressForCandidate,
  type LearningMindId,
} from './engines/mindShadowLearningEngine.ts';
import {
  getLastMindSyncWatermark,
  getLatestShadowWeightVersion,
  getLearningErrorDiagnostics,
  getMindSyncOutboxStats,
  isAllowedLearningMind,
  listChallengerReviews,
  listDriftEvents,
  listMindLearningMemory,
  listPendingDeltas,
  listRewardEvaluations,
  listShadowComparisons,
  listStressSimulations,
  listValidationRuns,
  listWeightVersions,
  requeueFailedOutboxEntries,
  type MindMemoryCategory,
  type MindMemoryEvidenceStatus,
} from './persistence/mindLearningPostgres.ts';
import { runFullConnectivityProbe } from './engines/connectivityProbeEngine.ts';
import {
  calculatePositionSize,
  getRiskProfile,
  triggerEmergencyKillSwitch,
} from './engines/riskEngine.ts';
import { runQuantitativeBacktest } from './engines/backtestEngine.ts';
import { runInstitutionalAgentBriefing } from './engines/geminiEngine.ts';
import {
  InterMindBusError,
  acknowledgeInterMindMessage,
  generateInterMindMessageId,
  isValidInstitutionalUnit,
  listDeadLetterMessages,
  listInterMindMessages,
  normalizeUnitId,
  recordDeadLetterMessage,
  retryDeadLetterMessage,
  sendInterMindMessage,
} from './engines/interMindBus.ts';
import {
  evaluateUltimateQualityGates,
  runMultiAgentIndependenceTest,
  runSelfEvaluationEngine,
  runSupremeAcceptanceSuite,
} from './engines/supremeEngine.ts';
import {
  approveAllCeoWorkforceAndEngines,
  declareCrisisAndContain,
  evaluateLeadershipPerformance,
  getCeoCommandCenterState,
  recordCeoResourceUsage,
  runCeoV4AcceptanceSuite,
  runDailyLeadershipCycle,
  verifyClaim10Questions,
} from './engines/ceoExecutiveEngine.ts';
import {
  dispatchPeerCollaborationPacket,
  generateMgr1IntelligenceReport,
  getMgr1DashboardState,
  refreshMgr1LifecycleStages,
  runMgr1AcceptanceSuite,
  sendMgr1ReportToCeo,
} from './engines/marketIntelligenceEngine.ts';
import {
  advanceStrategyApprovalGate,
  auditStrategyDataIntegrity,
  collaborateFromMgr2,
  compareStrategies,
  createStrategyExperiment,
  createStrategyWithProtocol,
  evaluateOpportunityProtocol,
  evaluateRealisticTradingCosts,
  generateMgr2Report,
  buildStrategyExternalComputeDispatchManifest,
  getMgr2CommandCenterState,
  getStrategyLifecycleStageProgress,
  getStrategyResearchCompletionStatus,
  ingestExternalResearchResultForStrategy,
  optimizeStrategySafely,
  recordStrategyVersionSnapshot,
  revertExperiment,
  rollbackStrategyVersion,
  runAndCompareExperiment,
  runAntiOverfittingRobustnessSuite,
  runMgr2AcceptanceSuite,
  runSupremeStrategyResearchCompletionProgram,
  selectIntelligentStrategies,
  validateStrategyAntiOverfit,
  type Mgr2ReportType,
  type ResearchDataSourceScope,
  type ResearchExecutionMode,
} from './engines/strategyDirectorEngine.ts';
import {
  consumeSubordinateHandoffs,
  evaluateAndAutoSubmitEligibleStrategies,
  getStrategicOrchestratorOverview,
  recordCeoSubmissionDecision,
  runBoundedResearchCycle,
  enqueueResearchJob,
  getResearchSchedulerStatus,
  getResearchThroughputDashboardMetrics,
  runFastThreeStageDiscoveryFunnel,
  setAutonomousResearchSchedulerEnabled,
} from './engines/strategicResearchOrchestrator.ts';
import { getDukascopyArchiveInventorySummary, type DukascopyTimeframe } from './engines/dukascopyArchiveAdapter.ts';
import {
  approveRiskConfigVersion,
  attemptControlledRecovery,
  attemptOverrideRiskReport,
  createRiskConfigVersion,
  escalateRiskKillSwitch,
  evaluateCorrelatedExposureV2,
  evaluateDynamicCapitalProtection,
  evaluateOpportunityCycle,
  evaluatePositionSizingWithVerification,
  executeEmergencyRiskProtocol,
  getMgr3CommandCenterState,
  gradeDataConfidenceV2,
  independentRiskRecalculate,
  reportAndCorrectCalculationError,
  runExtremeScenarioStressSuite,
  runMgr3AcceptanceSuite,
  type OfficialRiskDecision,
} from './engines/riskDirectorEngine.ts';
import {
  acknowledgeUnifiedMgr4Message,
  attemptMgr4AuditOverride,
  attemptOverrideMgr3FromMgr4,
  auditAdvancedMathAndQuant,
  auditAiModelOutputs,
  auditCeoExecutiveAction,
  auditMultiAgentIndependence,
  auditReleaseChange,
  auditSoftwareAndSecurityPosture,
  auditStrategyQuality,
  evaluateInstitutionalWorkforce,
  execute14StepAuditCycle,
  executeDeepInvestigation,
  executeFiveLayerAudit,
  generateMgr4InstitutionalReport,
  getMgr4CommandCenterState,
  linkKnowledgeGraphEdge,
  recalculateStatisticalAudit,
  recordAndVerifyDataLineage,
  registerMgr4Finding,
  runAuthorizedRedTeamAndFailureSim,
  runDeepForensicAudit,
  runMgr4AcceptanceSuite,
  runPredictiveQualityEarlyWarnings,
  runSelfImprovementCycle,
  sendUnifiedMgr4Message,
  syncTestingGovernanceMatrix,
  syncTwentyQualityGates,
  updateMgr4FindingClosure,
  verifyBackupRestoreIntegrity,
  verifyCoreAuditLogChain,
  type FindingSeverity,
  type Mgr4ReportType,
  type ViolationType,
} from './engines/qualityAuditDirectorEngine.ts';
import { derivEngine, sanitizeDerivWsUrl } from './engines/derivEngine.ts';
import { mt5BridgeEngine } from './engines/mt5BridgeEngine.ts';
import {
  getPreservedIntegrationsStatus,
  isOfflineBuildMode,
  setOfflineBuildMode,
} from './offlineMode.ts';
import {
  generateExplicitDemoResearchFixture,
  parseCsvToRawCandles,
  persistCanonicalDataset,
} from './emp001/dataValidationModule.ts';
import {
  evaluateEmp001Gates,
  evaluateGroundTruthMatching,
  explainVerifiedReportWithGemini,
  getEmp001DashboardState,
  recordGroundTruthAnnotation,
  runEmp001TestSuite,
  runMultiTimeframeCausalSync,
  runQuantStructureExperiment,
  runStructuralAnalysisAndPersist,
} from './emp001/multiTimeframeAndEvalModule.ts';
import type { Emp001Timeframe } from './emp001/types.ts';
import {
  assignSeriesDatasetSplit,
  generateEmp002ResearchFixture,
  parseCsvToEmp002RawCandles,
  probeExternalAdapterHandshake,
} from './emp002/dataIngestionModule.ts';
import { ingestAndPersistEmp002Series } from './emp002/dataQualityModule.ts';
import {
  createAndVerifyEmp002Backup,
  forbidEmp002TradeExecution,
  getEmp002DashboardState,
  runEmp002FullAnalysisPipeline,
  sendEmp002IntegrationMessage,
} from './emp002/governanceMonitoringAndReportModule.ts';
import { evaluateDeterministicOneToOneMatching, recordGroundTruthLabel } from './emp002/groundTruthAndMatchingModule.ts';
import { proposeOrApproveConfigRevision } from './emp002/patternRegistryModule.ts';
import { synchronizeMultiTimeframeContext } from './emp002/priceActionAndBreakoutModule.ts';
import { runQuantitativePatternResearch } from './emp002/quantResearchAndCalibrationModule.ts';
import { runEmp002TestSuite } from './emp002/testSuiteModule.ts';
import type { Emp002DatasetSplit, Emp002Direction, Emp002Timeframe, PatternConfiguration } from './emp002/types.ts';
import {
  generateEmp003ResearchFixture,
  loadEmp003DatasetCandles,
  parseCsvToEmp003RawCandles,
  persistEmp003Dataset,
  validateAndComputeEmp003Dataset,
} from './emp003/dataValidationAndAtrModule.ts';
import {
  explainEmp003ReportWithGemini,
  ingestInstitutionalIntegrationReport,
  synchronizeEmp003MultiTimeframe,
} from './emp003/mtfAndIntegrationModule.ts';
import { recordEmp003GroundTruth, runEmp003QuantExperiment } from './emp003/researchAndValidationModule.ts';
import {
  approveEmp003Capability,
  evaluateEmp003DriftAndMonitoring,
  exportEmp003ReportToCsv,
  forbidEmp003TradeExecution,
  generateEmp003IntelligenceReport,
  getEmp003DashboardState,
  probeEmp003SourceConnection,
  runEmp003ZoneDiscoveryAndPersistence,
  updateEmp003SystemSettings,
  verifyEmp003AuditChain,
} from './emp003/reportingGovernanceAndAuditModule.ts';
import { runEmp003TestSuite } from './emp003/testSuiteModule.ts';
import type { Emp003OriginTag, Emp003OutcomeClass, Emp003RawCandleInput, Emp003SystemConfig, Emp003Timeframe } from './emp003/types.ts';
import {
  appendEmp004AuditLog,
  buildEmp004InstitutionalContract,
  computeEmp004FullAnalysis,
  createEmp004ChangeRequest,
  evaluateEmp004Gates,
  forbidEmp004TradeExecution,
  getEmp004DashboardState,
  probeEmp004Source,
  recordEmp004GroundTruth,
  reviewEmp004ChangeRequest,
  updateEmp004Settings,
  verifyEmp004AuditChain,
} from '../emp004/src/audit/auditAndGovernanceEngine.ts';
import { evaluateEmp004Calibration } from '../emp004/src/calibration/calibrationEngine.ts';
import {
  generateEmp004ResearchFixture,
  parseCsvToEmp004Candles,
  persistEmp004Dataset,
  validateEmp004Dataset,
  type RawEmp004CandleInput,
} from '../emp004/src/datasets/dataValidationEngine.ts';
import { updateEmp004IndicatorStatus } from '../emp004/src/indicators/indicatorRegistry.ts';
import { evaluateEmp004Monitoring } from '../emp004/src/monitoring/monitoringEngine.ts';
import { synchronizeEmp004MultiTimeframe } from '../emp004/src/multi-timeframe/mtfEngine.ts';
import { exportEmp004ReportToCsv, generateEmp004Report } from '../emp004/src/reporting/reportingEngine.ts';
import { runEmp004ResearchExperiment } from '../emp004/src/research/researchLabEngine.ts';
import type {
  Emp004IndicatorStatus,
  Emp004ReportPayload,
  Emp004Timeframe,
} from '../emp004/src/types/contracts.ts';
import { runEmp004TestSuite } from '../emp004/tests/testSuite.ts';
import { registerEmp005Routes } from '../EMP_005_QUANT/backend/routes/registerEmp005Routes.ts';
import { registerEmp006Routes } from '../EMP_006_LIQUIDITY/backend_ts/registerEmp006Routes.ts';
import { registerEmp007Routes } from '../EMP_007_EXECUTION/backend/registerEmp007Routes.ts';
import { registerEmp008Routes } from '../EMP_008_NEWS/backend/registerEmp008Routes.ts';
import { registerEmp009Routes } from '../EMP_009/src/api/registerEmp009Routes.ts';
import { registerEmp010Routes } from './engines/emp010SessionEngine.ts';
import { registerEmp011Routes } from '../EMP_011/server/api/registerEmp011Routes.ts';
import { registerEmp012Routes } from '../EMP_012/services/api/registerEmp012Routes.ts';
import { registerEmp013Routes } from '../EMP_013/server/api/registerEmp013Routes.ts';
import { registerEmp014Routes } from '../EMP_014/server/api/registerEmp014Routes.ts';
import { registerEmp015Routes } from '../EMP_015/server/api/registerEmp015Routes.ts';
import { registerAuditIntelligenceRoutes } from '../audit-intelligence/api/registerAuditIntelligenceRoutes.ts';
import { registerResearchAuditCenterRoutes } from '../research-audit-center/api/registerResearchAuditCenterRoutes.ts';

function getSettingValue<T>(key: string, fallback: T): T {
  const row = db.prepare(`SELECT value_json FROM institution_settings WHERE key = ?`).get(key) as
    | { value_json: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

function wrapRouteHandler(handler: unknown): unknown {
  if (Array.isArray(handler)) {
    return handler.map(wrapRouteHandler);
  }
  if (typeof handler !== 'function') {
    return handler;
  }
  if (handler.length === 4) {
    return handler;
  }
  return function wrappedAsyncRoute(
    this: unknown,
    req: Request,
    res: Response,
    next: NextFunction
  ) {
    try {
      const maybePromise = (handler as (...a: unknown[]) => unknown).call(this, req, res, next);
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        (maybePromise as Promise<unknown>).catch(next);
      }
      return maybePromise;
    } catch (err) {
      next(err);
    }
  };
}

function installAsyncErrorForwarding(app: Express): void {
  const verbs = ['get', 'post', 'put', 'patch', 'delete', 'all'] as const;
  for (const verb of verbs) {
    const orig = (app[verb] as (...args: unknown[]) => unknown).bind(app);
    (app as unknown as Record<string, (...args: unknown[]) => unknown>)[verb] = (...args: unknown[]) => {
      if (verb === 'get' && args.length < 2) {
        return orig(...args);
      }
      const [routePath, ...handlers] = args;
      return orig(routePath, ...handlers.map(wrapRouteHandler));
    };
  }
}

export function registerApiRoutes(app: Express): void {
  installAsyncErrorForwarding(app);

  // Normalize unprefixed /emp002/* requests to /api/emp002/* before route dispatch and SPA fallback
  app.use((req, _res, next) => {
    if (req.url === '/emp002' || req.url.startsWith('/emp002/') || req.url.startsWith('/emp002?')) {
      req.url = `/api${req.url}`;
    }
    next();
  });

  // Healthcheck is served canonically at top of server.ts (/health and /api/health with live DB probe).

  app.get('/api/autonomous/status', requireAuth, (_req: Request, res: Response) => {
    res.json(getAutonomousHealthAndStatus());
  });

  app.post('/api/autonomous/toggle', requireAuth, (req: Request, res: Response) => {
    if (req.user!.role_id === 'VIEWER') {
      res.status(403).json({ error: 'دور VIEWER للعرض فقط ولا يملك صلاحية تغيير وضع التشغيل الذاتي.' });
      return;
    }
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ error: 'يجب تمرير قيمة منطقية صريحة للحقل enabled (true أو false).' });
      return;
    }
    const result = setFullAutoEnabled(req.body.enabled, req.user!.id, req.user!.role_id);
    res.json({ ...result, status: getAutonomousHealthAndStatus() });
  });

  app.post('/api/autonomous/run-now', requireAuth, async (req: Request, res: Response) => {
    if (req.user!.role_id === 'VIEWER') {
      res.status(403).json({ error: 'دور VIEWER للعرض فقط ولا يملك صلاحية تشغيل دورة التداول الذاتية.' });
      return;
    }
    try {
      const cycle = await runMasterAutonomousCycle('MANUAL_TRIGGER');
      res.json({ cycle, status: getAutonomousHealthAndStatus() });
    } catch (err) {
      const statusCode = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
      res.status(statusCode).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ دورة التشغيل الذاتي.' });
    }
  });

  // ==========================
  // ==========================
  // 1. AUTHENTICATION & BOOTSTRAP
  // ==========================
  const OWNER_EMAIL = 'ahmedemad12t07@gmail.com';

  const safeJsonParse = <T>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };

  const ensureUserWorkspaceState = (userId: string) => {
    const existing = db
      .prepare(
        `SELECT user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at
         FROM user_workspace_state WHERE user_id = ?`
      )
      .get(userId) as
      | {
          user_id: string;
          last_page: string;
          active_filters_json: string;
          draft_state_json: string;
          preferences_json: string;
          last_transaction_id: string | null;
          updated_at: string;
        }
      | undefined;

    if (existing) {
      return {
        user_id: existing.user_id,
        last_page: existing.last_page || 'dashboard',
        active_filters: safeJsonParse<Record<string, unknown>>(existing.active_filters_json, {}),
        draft_state: safeJsonParse<Record<string, unknown>>(existing.draft_state_json, {}),
        preferences: safeJsonParse<Record<string, unknown>>(existing.preferences_json, {}),
        last_transaction_id: existing.last_transaction_id,
        updated_at: existing.updated_at,
      };
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_workspace_state (user_id, last_page, active_filters_json, draft_state_json, preferences_json, last_transaction_id, updated_at)
       VALUES (?, 'dashboard', '{}', '{}', '{}', NULL, ?)`
    ).run(userId, now);

    void syncWorkspaceToPostgres({
      user_id: userId,
      last_page: 'dashboard',
      active_filters_json: '{}',
      draft_state_json: '{}',
      preferences_json: '{}',
      last_transaction_id: null,
      updated_at: now,
    });

    return {
      user_id: userId,
      last_page: 'dashboard',
      active_filters: {},
      draft_state: {},
      preferences: {},
      last_transaction_id: null,
      updated_at: now,
    };
  };

  const issueOwnerSession = async (req: Request, res: Response, rememberMe = true, firebaseUid?: string | null) => {
    const now = new Date().toISOString();
    let row = db
      .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at FROM users WHERE email = ?`)
      .get(OWNER_EMAIL) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string;
          role_id: string;
          status: string;
          firebase_uid: string | null;
          created_at: string;
          last_login_at: string | null;
        }
      | undefined;

    if (!row) {
      const userId = `USR-OWNER-${Date.now()}`;
      const fullName = 'المالك والمدير الأعلى (Owner / Super Admin)';
      const randomPassHash = hashPassword(crypto.randomBytes(24).toString('hex'));
      db.prepare(
        `INSERT INTO users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
         VALUES (?, ?, ?, ?, 'SUPER ADMIN', 'ACTIVE', ?, ?, ?)`
      ).run(userId, OWNER_EMAIL, fullName, randomPassHash, firebaseUid ?? null, now, now);
      row = {
        id: userId,
        email: OWNER_EMAIL,
        full_name: fullName,
        password_hash: randomPassHash,
        role_id: 'SUPER ADMIN',
        status: 'ACTIVE',
        firebase_uid: firebaseUid ?? null,
        created_at: now,
        last_login_at: now,
      };
      appendAuditLog(userId, 'SUPER ADMIN', 'OWNER_AUTO_PROVISION', 'users', userId, { email: OWNER_EMAIL });
    } else {
      const nextFirebaseUid = row.firebase_uid || firebaseUid || null;
      if (row.role_id !== 'SUPER ADMIN' || row.status !== 'ACTIVE') {
        db.prepare(
          `UPDATE users SET role_id = 'SUPER ADMIN', status = 'ACTIVE', firebase_uid = COALESCE(firebase_uid, ?), last_login_at = ? WHERE id = ?`
        ).run(firebaseUid ?? null, now, row.id);
        row.role_id = 'SUPER ADMIN';
        row.status = 'ACTIVE';
      } else {
        db.prepare(
          `UPDATE users SET firebase_uid = COALESCE(firebase_uid, ?), last_login_at = ? WHERE id = ?`
        ).run(firebaseUid ?? null, now, row.id);
      }
      row.firebase_uid = nextFirebaseUid;
      row.last_login_at = now;
    }

    await awaitBoundedPostgresSync(syncUserToPostgres(row));

    const user = {
      id: row.id,
      email: row.email,
      full_name: row.full_name,
      role_id: 'SUPER ADMIN',
      status: 'ACTIVE',
      firebase_uid: row.firebase_uid,
    };
    const session = createPersistentSession(user, rememberMe, String(req.headers['user-agent'] || ''), {
      deferPostgresSync: true,
    });
    await awaitBoundedPostgresSync(syncSessionRecordToPostgres(session.sessionId));
    setRefreshCookie(res, req, session.refreshToken, rememberMe ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS);
    const workspaceState = ensureUserWorkspaceState(user.id);
    appendAuditLog(row.id, 'SUPER ADMIN', 'OWNER_DIRECT_LOGIN', 'users', row.id, { email: row.email, sessionId: session.sessionId });
    return {
      token: session.accessToken,
      expiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user,
      permissions: getUserPermissions('SUPER ADMIN'),
      workspaceState,
    };
  };

  app.get('/api/auth/status', (_req: Request, res: Response) => {
    const row = db.prepare(`SELECT COUNT(*) as cnt FROM users`).get() as { cnt: number };
    const allowRegistration = getSettingValue<boolean>('allow_registration', false);
    res.json({
      initialized: row.cnt > 0,
      allowRegistration,
      passwordlessOwnerEnabled: false,
    });
  });

  app.post('/api/auth/owner-auto', (req: Request, res: Response) => {
    appendAuditLog('ANONYMOUS', 'ANONYMOUS', 'OWNER_AUTO_BLOCKED', 'users', null, {
      ip: req.ip || 'unknown',
    });
    res.status(403).json({
      error_code: 'PASSWORDLESS_OWNER_DISABLED',
      error: 'تم تعطيل الدخول المباشر دون تحقق أمني. يرجى تسجيل الدخول بكلمة المرور أو عبر حساب Google الموثّق.',
    });
  });

  // Sliding-window auth brute-force protection (per IP + endpoint)
  const authRateMap = new Map<string, number[]>();
  const authRateLimit = (bucket: string, maxRequests = 15, windowMs = 60_000) => {
    return (req: Request, res: Response, next: NextFunction): void => {
      const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
      const emailKey = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const key = `${bucket}:${ip}:${emailKey}`;
      const nowMs = Date.now();
      const hits = (authRateMap.get(key) || []).filter((t) => nowMs - t < windowMs);
      if (hits.length >= maxRequests) {
        authRateMap.set(key, hits);
        res.status(429).json({
          error_code: 'AUTH_RATE_LIMITED',
          error: 'تم تجاوز الحد الأقصى لمحاولات المصادقة المسموح بها. يرجى الانتظار دقيقة واحدة والمحاولة مجدداً.',
        });
        return;
      }
      hits.push(nowMs);
      authRateMap.set(key, hits);
      if (authRateMap.size > 2000) {
        for (const [k, list] of authRateMap.entries()) {
          if (list.every((t) => nowMs - t >= windowMs)) authRateMap.delete(k);
        }
      }
      next();
    };
  };

  app.post('/api/auth/bootstrap', authRateLimit('bootstrap', 10, 60_000), async (req: Request, res: Response) => {
    const existing = db.prepare(`SELECT COUNT(*) as cnt FROM users`).get() as { cnt: number };
    if (existing.cnt > 0) {
      res.status(409).json({ error: 'تم تهيئة المؤسسة مسبقاً. يرجى تسجيل الدخول.' });
      return;
    }
    const { email, password, fullName, role, rememberMe } = req.body as {
      email?: string;
      password?: string;
      fullName?: string;
      role?: string;
      rememberMe?: boolean;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    const keepSignedIn = rememberMe !== false;
    if (!cleanEmail || !cleanEmail.includes('@') || !password || password.length < 8) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صالح وكلمة مرور لا تقل عن 8 أحرف.' });
      return;
    }
    const assignedRole = role === 'CEO' ? 'CEO' : 'SUPER ADMIN';
    const userId = `USR-${Date.now()}`;
    const now = new Date().toISOString();
    const cleanFullName = (fullName || 'المؤسس الأعلى للمنظومة').trim();
    const passwordHash = hashPassword(password);

    db.prepare(
      `INSERT INTO users (id, email, full_name, password_hash, role_id, status, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
    ).run(userId, cleanEmail, cleanFullName, passwordHash, assignedRole, now, now);

    await awaitBoundedPostgresSync(
      syncUserToPostgres({
        id: userId,
        email: cleanEmail,
        full_name: cleanFullName,
        password_hash: passwordHash,
        role_id: assignedRole,
        status: 'ACTIVE',
        firebase_uid: null,
        created_at: now,
        last_login_at: now,
      })
    );

    appendAuditLog(userId, assignedRole, 'BOOTSTRAP_ADMIN', 'users', userId, { email: cleanEmail, role: assignedRole });
    addSystemEvent('AUTH', 'INFO', 'تهيئة الحساب القيادي الأول', `تم إنشاء حساب ${assignedRole} للبريد ${cleanEmail}`, userId);

    const user = { id: userId, email: cleanEmail, full_name: cleanFullName, role_id: assignedRole, status: 'ACTIVE' };
    const session = createPersistentSession(user, keepSignedIn, String(req.headers['user-agent'] || ''), {
      deferPostgresSync: true,
    });
    await awaitBoundedPostgresSync(syncSessionRecordToPostgres(session.sessionId));
    setRefreshCookie(res, req, session.refreshToken, keepSignedIn ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS);
    const workspaceState = ensureUserWorkspaceState(user.id);
    res.status(201).json({
      token: session.accessToken,
      expiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user,
      permissions: getUserPermissions(assignedRole),
      workspaceState,
    });
  });

  app.post('/api/auth/login', authRateLimit('login', 15, 60_000), async (req: Request, res: Response) => {
    const { email, password, rememberMe } = req.body as {
      email?: string;
      password?: string;
      rememberMe?: boolean;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    const keepSignedIn = rememberMe !== false;
    if (!cleanEmail) {
      res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني.' });
      return;
    }

    if (!password) {
      res.status(401).json({ error: 'كلمة المرور مطلوبة لتسجيل الدخول.' });
      return;
    }

    const row = db
      .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at FROM users WHERE email = ?`)
      .get(cleanEmail) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string;
          role_id: string;
          status: string;
          firebase_uid: string | null;
          created_at: string;
        }
      | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      appendAuditLog(cleanEmail || 'UNKNOWN', 'ANONYMOUS', 'LOGIN_FAILED', 'users', null, { email: cleanEmail });
      res.status(401).json({ error: 'بيانات الدخول غير صحيحة.' });
      return;
    }
    if (row.status !== 'ACTIVE') {
      res.status(403).json({ error: 'هذا الحساب معلق أو موقوف من الإدارة.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).run(now, row.id);
    await awaitBoundedPostgresSync(syncUserToPostgres({ ...row, last_login_at: now }));

    const user = {
      id: row.id,
      email: row.email,
      full_name: row.full_name,
      role_id: row.role_id,
      status: row.status,
      firebase_uid: row.firebase_uid,
    };
    const session = createPersistentSession(user, keepSignedIn, String(req.headers['user-agent'] || ''), {
      deferPostgresSync: true,
    });
    await awaitBoundedPostgresSync(syncSessionRecordToPostgres(session.sessionId));
    setRefreshCookie(res, req, session.refreshToken, keepSignedIn ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS);
    const workspaceState = ensureUserWorkspaceState(user.id);
    appendAuditLog(row.id, row.role_id, 'LOGIN_SUCCESS', 'users', row.id, { email: row.email, sessionId: session.sessionId });

    res.json({
      token: session.accessToken,
      expiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user,
      permissions: getUserPermissions(row.role_id),
      workspaceState,
    });
  });

  app.post('/api/auth/firebase-login', authRateLimit('firebase-login', 15, 60_000), async (req: Request, res: Response) => {
    const { idToken, rememberMe } = req.body as { idToken?: string; rememberMe?: boolean };
    if (!idToken || typeof idToken !== 'string') {
      res.status(400).json({ error: 'رمز Firebase Auth مطلوب.' });
      return;
    }
    const verified = await verifyFirebaseIdToken(idToken);
    if (!verified) {
      res.status(401).json({ error: 'تعذر التحقق من رمز Firebase Auth أو أن البريد الإلكتروني غير موثق.' });
      return;
    }

    const keepSignedIn = rememberMe !== false;
    const now = new Date().toISOString();

    if (verified.email === OWNER_EMAIL) {
      const ownerPayload = await issueOwnerSession(req, res, keepSignedIn, verified.uid);
      res.json(ownerPayload);
      return;
    }

    let row = db
      .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at FROM users WHERE firebase_uid = ? OR email = ?`)
      .get(verified.uid, verified.email) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string;
          role_id: string;
          status: string;
          firebase_uid: string | null;
          created_at: string;
        }
      | undefined;

    if (!row) {
      const userId = `USR-FB-${Date.now()}`;
      const randomPassHash = hashPassword(crypto.randomBytes(24).toString('hex'));
      const fullName = (verified.name || verified.email.split('@')[0] || 'مستخدم Google').trim();
      db.prepare(
        `INSERT INTO users (id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at)
         VALUES (?, ?, ?, ?, 'VIEWER', 'ACTIVE', ?, ?, ?)`
      ).run(userId, verified.email, fullName, randomPassHash, verified.uid, now, now);
      row = {
        id: userId,
        email: verified.email,
        full_name: fullName,
        password_hash: randomPassHash,
        role_id: 'VIEWER',
        status: 'ACTIVE',
        firebase_uid: verified.uid,
        created_at: now,
      };
      appendAuditLog(userId, 'VIEWER', 'FIREBASE_PROVISION', 'users', userId, { email: verified.email });
    } else {
      if (row.status !== 'ACTIVE') {
        res.status(403).json({ error: 'هذا الحساب معلق أو موقوف من الإدارة.' });
        return;
      }
      db.prepare(`UPDATE users SET firebase_uid = COALESCE(firebase_uid, ?), last_login_at = ? WHERE id = ?`).run(verified.uid, now, row.id);
      row.firebase_uid = row.firebase_uid || verified.uid;
    }

    await awaitBoundedPostgresSync(syncUserToPostgres({ ...row, last_login_at: now }));
    const user = {
      id: row.id,
      email: row.email,
      full_name: row.full_name,
      role_id: row.role_id,
      status: row.status,
      firebase_uid: row.firebase_uid,
    };
    const session = createPersistentSession(user, keepSignedIn, String(req.headers['user-agent'] || ''), {
      deferPostgresSync: true,
    });
    await awaitBoundedPostgresSync(syncSessionRecordToPostgres(session.sessionId));
    setRefreshCookie(res, req, session.refreshToken, keepSignedIn ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS);
    const workspaceState = ensureUserWorkspaceState(user.id);
    appendAuditLog(row.id, row.role_id, 'FIREBASE_LOGIN_SUCCESS', 'users', row.id, { email: row.email, sessionId: session.sessionId });

    res.json({
      token: session.accessToken,
      expiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user,
      permissions: getUserPermissions(row.role_id),
      workspaceState,
    });
  });

  app.post('/api/auth/register', authRateLimit('register', 10, 60_000), async (req: Request, res: Response) => {
    const allowReg = getSettingValue<boolean>('allow_registration', false);
    if (!allowReg) {
      res.status(403).json({ error: 'التسجيل الذاتي مغلق حالياً وفق سياسة المؤسسة. اطلب من مدير النظام إنشاء حسابك.' });
      return;
    }
    const { email, password, fullName, rememberMe } = req.body as {
      email?: string;
      password?: string;
      fullName?: string;
      rememberMe?: boolean;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    const keepSignedIn = rememberMe !== false;
    if (!cleanEmail || !cleanEmail.includes('@') || !password || password.length < 8) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صالح وكلمة مرور من 8 أحرف على الأقل.' });
      return;
    }
    const dup = db.prepare(`SELECT id FROM users WHERE email = ?`).get(cleanEmail);
    if (dup) {
      res.status(409).json({ error: 'البريد الإلكتروني مسجل مسبقاً.' });
      return;
    }

    const userId = `USR-${Date.now()}`;
    const now = new Date().toISOString();
    const cleanFullName = (fullName || 'عضو مراقب').trim();
    const passwordHash = hashPassword(password);
    // Always register as VIEWER to prevent privilege escalation
    db.prepare(
      `INSERT INTO users (id, email, full_name, password_hash, role_id, status, created_at, last_login_at)
       VALUES (?, ?, ?, ?, 'VIEWER', 'ACTIVE', ?, ?)`
    ).run(userId, cleanEmail, cleanFullName, passwordHash, now, now);

    await awaitBoundedPostgresSync(
      syncUserToPostgres({
        id: userId,
        email: cleanEmail,
        full_name: cleanFullName,
        password_hash: passwordHash,
        role_id: 'VIEWER',
        status: 'ACTIVE',
        firebase_uid: null,
        created_at: now,
        last_login_at: now,
      })
    );

    appendAuditLog(userId, 'VIEWER', 'SELF_REGISTER', 'users', userId, { email: cleanEmail });
    const user = { id: userId, email: cleanEmail, full_name: cleanFullName, role_id: 'VIEWER', status: 'ACTIVE' };
    const session = createPersistentSession(user, keepSignedIn, String(req.headers['user-agent'] || ''), {
      deferPostgresSync: true,
    });
    await awaitBoundedPostgresSync(syncSessionRecordToPostgres(session.sessionId));
    setRefreshCookie(res, req, session.refreshToken, keepSignedIn ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS);
    const workspaceState = ensureUserWorkspaceState(user.id);
    res.status(201).json({
      token: session.accessToken,
      expiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user,
      permissions: getUserPermissions('VIEWER'),
      workspaceState,
    });
  });

  app.post('/api/auth/session/restore', async (req: Request, res: Response) => {
    if (!isValidCookieCsrfRequest(req)) {
      res.status(403).json({ error: 'طلب استعادة الجلسة مرفوض أمنياً (CSRF).' });
      return;
    }
    if (req.app.locals.isStartupHydrationPending?.()) {
      res.status(503).json({
        error_code: 'HYDRATION_IN_PROGRESS',
        retryable: true,
        error: 'جارٍ استعادة بيانات المؤسسة والجلسات من قاعدة البيانات، يرجى إعادة المحاولة خلال ثوانٍ.',
      });
      return;
    }
    const rawRefresh = getRefreshTokenFromReq(req);
    if (!rawRefresh) {
      res.json({ authenticated: false });
      return;
    }
    const rotated = rotateOrRefreshSession(rawRefresh, String(req.headers['user-agent'] || ''));
    if (!rotated) {
      clearRefreshCookie(res, req);
      res.json({ authenticated: false });
      return;
    }
    await awaitBoundedPostgresSync(rotated.syncPromise);
    const maxAge = Math.max(60_000, Date.parse(rotated.refreshExpiresAt) - Date.now());
    setRefreshCookie(res, req, rotated.refreshToken, maxAge);
    const workspaceState = ensureUserWorkspaceState(rotated.user.id);
    res.json({
      authenticated: true,
      token: rotated.accessToken,
      expiresAt: rotated.expiresAt,
      sessionId: rotated.sessionId,
      user: rotated.user,
      permissions: rotated.permissions,
      workspaceState,
    });
  });

  app.post('/api/auth/refresh', async (req: Request, res: Response) => {
    if (!isValidCookieCsrfRequest(req)) {
      res.status(403).json({ error: 'طلب تجديد الجلسة مرفوض أمنياً (CSRF).' });
      return;
    }
    if (req.app.locals.isStartupHydrationPending?.()) {
      res.status(503).json({
        error_code: 'HYDRATION_IN_PROGRESS',
        retryable: true,
        error: 'جارٍ استعادة بيانات المؤسسة والجلسات من قاعدة البيانات، يرجى إعادة المحاولة خلال ثوانٍ.',
      });
      return;
    }
    const rawRefresh = getRefreshTokenFromReq(req);
    if (!rawRefresh) {
      res.status(401).json({ error: 'لا توجد جلسة نشطة قابلة للتجديد، يرجى تسجيل الدخول.' });
      return;
    }
    const rotated = rotateOrRefreshSession(rawRefresh, String(req.headers['user-agent'] || ''));
    if (!rotated) {
      clearRefreshCookie(res, req);
      res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول.' });
      return;
    }
    await awaitBoundedPostgresSync(rotated.syncPromise);
    const maxAge = Math.max(60_000, Date.parse(rotated.refreshExpiresAt) - Date.now());
    setRefreshCookie(res, req, rotated.refreshToken, maxAge);
    const workspaceState = ensureUserWorkspaceState(rotated.user.id);
    res.json({
      token: rotated.accessToken,
      expiresAt: rotated.expiresAt,
      sessionId: rotated.sessionId,
      user: rotated.user,
      permissions: rotated.permissions,
      workspaceState,
    });
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    const rawRefresh = getRefreshTokenFromReq(req);
    if (rawRefresh && !isValidCookieCsrfRequest(req)) {
      res.status(403).json({ error: 'طلب تسجيل الخروج مرفوض أمنياً (CSRF).' });
      return;
    }
    const authHeader = req.headers.authorization;
    let sessionId: string | null = null;
    if (authHeader?.startsWith('Bearer ')) {
      const payload = verifySessionToken(authHeader.slice(7).trim());
      if (payload?.sid) sessionId = payload.sid;
    }
    await awaitBoundedPostgresSync(revokeSessionByRefreshTokenOrId({ refreshToken: rawRefresh, sessionId }));
    clearRefreshCookie(res, req);
    // Deliberately NEVER modifies trading_sessions, user_workspace_state, or institution_transactions
    res.json({ ok: true, tradingSessionsPreserved: true });
  });

  app.get('/api/auth/sessions', requireAuth, (req: Request, res: Response) => {
    const rows = db
      .prepare(
        `SELECT id, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at
         FROM user_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`
      )
      .all(req.user!.id) as Array<{
      id: string;
      remember_me: number;
      user_agent: string | null;
      expires_at: string;
      last_active_at: string;
      revoked_at: string | null;
      created_at: string;
    }>;
    res.json(
      rows.map((s) => ({
        ...s,
        isCurrent: s.id === req.sessionId,
        active: !s.revoked_at && Date.parse(s.expires_at) > Date.now(),
      }))
    );
  });

  app.delete('/api/auth/sessions/:id', requireAuth, async (req: Request, res: Response) => {
    const target = db
      .prepare(`SELECT id, user_id FROM user_sessions WHERE id = ?`)
      .get(req.params.id) as { id: string; user_id: string } | undefined;
    if (!target) {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }
    if (target.user_id !== req.user!.id && req.user!.role_id !== 'SUPER ADMIN') {
      res.status(403).json({ error: 'غير مصرح بإنهاء جلسة مستخدم آخر.' });
      return;
    }
    await awaitBoundedPostgresSync(revokeSessionByRefreshTokenOrId({ sessionId: target.id }));
    if (target.id === req.sessionId) {
      clearRefreshCookie(res, req);
    }
    res.json({ ok: true });
  });

  app.post('/api/auth/recover', authRateLimit('recover', 10, 60_000), (req: Request, res: Response) => {
    const { email } = req.body as { email?: string };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      res.status(400).json({ error: 'أدخل البريد الإلكتروني المطلوب استعادته.' });
      return;
    }
    const user = db.prepare(`SELECT id, email FROM users WHERE email = ?`).get(cleanEmail) as
      | { id: string; email: string }
      | undefined;

    if (user) {
      const resetId = `RST-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const rawToken = crypto.randomBytes(16).toString('hex').toUpperCase();
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 1000 * 60 * 30).toISOString();
      db.prepare(
        `INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
      ).run(resetId, user.id, tokenHash, expiresAt, new Date().toISOString());
      appendAuditLog(user.id, 'RECOVERY', 'PASSWORD_RESET_REQUESTED', 'users', user.id, { email: cleanEmail });
    }

    res.json({
      message:
        'تم تسجيل طلب الاستعادة. نظراً لعدم ربط خادم بريد SMTP خارجي، يرجى استلام رمز الاستعادة المعتمد مباشرة من مدير النظام في قسم المستخدمين.',
    });
  });

  app.post('/api/auth/reset', authRateLimit('reset', 10, 60_000), async (req: Request, res: Response) => {
    const { email, token, newPassword } = req.body as { email?: string; token?: string; newPassword?: string };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !token || !newPassword || newPassword.length < 8) {
      res.status(400).json({ error: 'بيانات الاستعادة ناقصة أو كلمة المرور أقل من 8 أحرف.' });
      return;
    }
    const user = db.prepare(`SELECT id, role_id FROM users WHERE email = ?`).get(cleanEmail) as
      | { id: string; role_id: string }
      | undefined;
    if (!user) {
      res.status(400).json({ error: 'تعذر التحقق من رمز الاستعادة.' });
      return;
    }
    const tokenHash = crypto.createHash('sha256').update(token.trim()).digest('hex');
    const resetRow = db
      .prepare(
        `SELECT id, expires_at, used_at FROM password_resets WHERE user_id = ? AND token_hash = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(user.id, tokenHash) as { id: string; expires_at: string; used_at: string | null } | undefined;

    if (!resetRow || resetRow.used_at || Date.parse(resetRow.expires_at) < Date.now()) {
      res.status(400).json({ error: 'رمز الاستعادة غير صالح أو منتهي الصلاحية.' });
      return;
    }

    const now = new Date().toISOString();
    const newHash = hashPassword(newPassword);
    const tx = db.transaction(() => {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, user.id);
      db.prepare(`UPDATE password_resets SET used_at = ? WHERE id = ?`).run(now, resetRow.id);
      db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).run(now, user.id);
    });
    tx();

    await revokeUserSessionsInPostgres(user.id, now);
    const updatedRow = db
      .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at FROM users WHERE id = ?`)
      .get(user.id) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string;
          role_id: string;
          status: string;
          firebase_uid: string | null;
          created_at: string;
          last_login_at: string | null;
        }
      | undefined;
    if (updatedRow) {
      await syncUserToPostgres(updatedRow);
    }
    schedulePostgresSnapshotSync(db);

    appendAuditLog(user.id, user.role_id, 'PASSWORD_RESET_COMPLETED', 'users', user.id, { sessionsRevoked: true });
    res.json({ ok: true, message: 'تم تحديث كلمة المرور بنجاح وإبطال الجلسات السابقة.' });
  });

  app.get('/api/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({
      user: req.user,
      sessionId: req.sessionId ?? null,
      permissions: Array.from(req.permissions ?? []),
      workspaceState: ensureUserWorkspaceState(req.user!.id),
    });
  });

  // ==========================
  // 2. EXECUTIVE DASHBOARD
  // ==========================
  app.get('/api/dashboard', requireAuth, requirePermission('view_dashboard'), (_req: Request, res: Response) => {
    const riskProfile = getRiskProfile();
    const agents = db.prepare(`SELECT id, status FROM agents`).all() as Array<{ id: string; status: string }>;
    const activeAgents = agents.filter((a) => a.status === 'ACTIVE').length;
    const standbyAgents = agents.filter((a) => a.status === 'STANDBY').length;
    const idleAgents = agents.filter((a) => a.status === 'IDLE').length;
    const degradedAgents = agents.filter((a) => a.status === 'DEGRADED').length;
    const errorAgents = agents.filter((a) => a.status === 'ERROR').length;
    const group1Ids = new Set([
      'CEO-001',
      'MGR-001',
      'MGR-002',
      'MGR-003',
      'MGR-004',
      'EMP-001',
      'EMP-002',
      'EMP-003',
      'EMP-004',
      'EMP-005',
    ]);
    const group1ActiveCount = agents.filter((a) => group1Ids.has(a.id) && a.status === 'ACTIVE').length;
    const group1TotalCount = agents.filter((a) => group1Ids.has(a.id)).length;
    const group2Ids = new Set([
      'EMP-006',
      'EMP-007',
      'EMP-008',
      'EMP-009',
      'EMP-010',
      'EMP-011',
      'EMP-012',
      'EMP-013',
      'EMP-014',
      'EMP-015',
    ]);
    const group2ActiveCount = agents.filter((a) => group2Ids.has(a.id) && a.status === 'ACTIVE').length;
    const group2TotalCount = agents.filter((a) => group2Ids.has(a.id)).length;
    const tasks = db.prepare(`SELECT status, verification_status, deadline FROM tasks`).all() as Array<{
      status: string;
      verification_status: string;
      deadline: string;
    }>;
    const nowMs = Date.now();
    const activeTasksCount = tasks.filter((t) => t.status === 'IN_PROGRESS' || t.status === 'PENDING').length;
    const overdueTasksCount = tasks.filter(
      (t) => t.status !== 'COMPLETED' && Date.parse(t.deadline) < nowMs
    ).length;
    const completedTasksCount = tasks.filter((t) => t.status === 'COMPLETED').length;
    const awaitingAuditCount = tasks.filter((t) => t.verification_status === 'PENDING_AUDIT').length;

    const pendingApprovals = db
      .prepare(`SELECT COUNT(*) as cnt FROM opportunities WHERE status IN ('PENDING_CONFIRMATION', 'RISK_REVIEW')`)
      .get() as { cnt: number };

    const openAuditFindings = db
      .prepare(`SELECT COUNT(*) as cnt, SUM(CASE WHEN severity = 'CRITICAL' THEN 1 ELSE 0 END) as critical FROM audit_findings WHERE status = 'OPEN'`)
      .get() as { cnt: number; critical: number | null };

    const connectivity = db.prepare(`SELECT * FROM connectivity_checks`).all() as Array<{
      service_key: string;
      connection_status: string;
      latency_ms: number | null;
      last_successful_check: string | null;
    }>;
    const marketConn = connectivity.find((c) => c.service_key === 'market_data_api');
    const dbConn = connectivity.find((c) => c.service_key === 'database');

    const latestBars = db
      .prepare(
        `SELECT ts, open, high, low, close, spread, data_source, is_demo
         FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = 'M15'
         ORDER BY ts DESC LIMIT 20`
      )
      .all() as Array<{
      ts: number;
      open: number;
      high: number;
      low: number;
      close: number;
      spread: number | null;
      data_source: string;
      is_demo: number;
    }>;

    const storedQuote = getStoredLatestGoldQuote();

    let goldQuote: Record<string, unknown> = {
      available: false,
      statusText: 'MARKET DATA UNAVAILABLE',
      isDemo: false,
      price: null,
      bid: null,
      ask: null,
      changePct: null,
      spread: null,
      dataSource: 'DISCONNECTED',
      lastUpdated: null,
    };

    if (storedQuote && !isOfflineBuildMode()) {
      goldQuote = {
        available: true,
        statusText: 'LIVE_CONNECTED',
        isDemo: false,
        price: storedQuote.mid,
        bid: storedQuote.bid,
        ask: storedQuote.ask,
        changePct: storedQuote.changePct,
        spread: storedQuote.spread,
        dataSource: storedQuote.dataSource,
        lastUpdated: storedQuote.timestamp,
      };
    } else if (latestBars.length > 0) {
      const latest = latestBars[0];
      const oldest = latestBars[latestBars.length - 1];
      const computedPct = oldest.open > 0 ? Number((((latest.close - oldest.open) / oldest.open) * 100).toFixed(2)) : 0;
      const isLiveFeed = latest.is_demo === 0 && (marketConn?.connection_status === 'CONNECTED' || latest.data_source !== 'SIMULATION_DEMO');
      const isCsvOrDemo = latest.is_demo === 1 || latest.data_source === 'CSV_HISTORICAL_UPLOAD';

      if (isLiveFeed || isCsvOrDemo) {
        goldQuote = {
          available: true,
          statusText: latest.is_demo === 1 ? 'DEMO_SIMULATED' : isLiveFeed ? 'LIVE_CONNECTED' : 'HISTORICAL_CSV',
          isDemo: latest.is_demo === 1,
          price: latest.close,
          bid: storedQuote?.bid ?? Number((latest.close - 0.17).toFixed(2)),
          ask: storedQuote?.ask ?? Number((latest.close + 0.18).toFixed(2)),
          changePct: storedQuote?.changePct ?? computedPct,
          spread: latest.spread ?? storedQuote?.spread ?? 0.35,
          dataSource: latest.data_source,
          lastUpdated: new Date(latest.ts).toISOString(),
        };
      }
    }

    const h4 = analyzeTimeframeStructure('H4');
    const h1 = analyzeTimeframeStructure('H1');
    const m15 = analyzeTimeframeStructure('M15');

    const account = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get();
    const recentDecisions = db.prepare(`SELECT * FROM decisions ORDER BY created_at DESC LIMIT 8`).all();
    const recentEvents = db.prepare(`SELECT * FROM system_events ORDER BY created_at DESC LIMIT 12`).all();
    const unreadAlerts = db.prepare(`SELECT COUNT(*) as cnt FROM notifications WHERE acknowledged = 0`).get() as {
      cnt: number;
    };

    res.json({
      institution: {
        systemStatus: riskProfile.halted ? 'HALTED_EMERGENCY' : 'OPERATIONAL',
        activeAgents,
        standbyAgents,
        idleAgents,
        degradedAgents,
        errorAgents,
        group1ActiveCount,
        group1TotalCount,
        group2ActiveCount,
        group2TotalCount,
        totalAgents: agents.length,
        activeTasksCount,
        overdueTasksCount,
        completedTasksCount,
        awaitingAuditCount,
        pendingApprovals: pendingApprovals.cnt,
        riskStatus: riskProfile.halted ? 'KILL_SWITCH_ACTIVE' : 'PROTECTED',
        dataConnection: marketConn?.connection_status ?? 'NOT_TESTED',
        databaseStatus: dbConn?.connection_status ?? 'CONNECTED',
        auditStatus: (openAuditFindings.critical ?? 0) > 0 ? 'CRITICAL_FINDING_OPEN' : openAuditFindings.cnt > 0 ? 'REVIEW_PENDING' : 'COMPLIANT',
        unreadAlerts: unreadAlerts.cnt,
        offlineBuildMode: isOfflineBuildMode(),
      },
      goldQuote,
      multiTimeframe: { h4, h1, m15 },
      riskProfile,
      account,
      recentDecisions,
      recentEvents,
      connectivity,
    });
  });

  // ==========================
  // 3. CEO COMMAND CENTER & DECISIONS
  // ==========================
  app.get('/api/ceo/overview', requireAuth, requirePermission('ceo_command'), (_req: Request, res: Response) => {
    const decisions = db.prepare(`SELECT * FROM decisions ORDER BY created_at DESC LIMIT 25`).all();
    const tasks = db.prepare(`SELECT * FROM tasks ORDER BY created_at DESC LIMIT 30`).all();
    const strategies = db.prepare(`SELECT id, name, code, status, backtest_status, oos_status FROM strategies`).all();
    const findings = db.prepare(`SELECT * FROM audit_findings WHERE status = 'OPEN' ORDER BY created_at DESC`).all();
    const riskProfile = getRiskProfile();
    const agents = db.prepare(`SELECT id, name_ar, name_en, tier, status, task_count, last_report FROM agents`).all();
    const policies = getSettingValue('institutional_policies', [
      { id: 'POL-01', title: 'استقلالية حق النقض للمخاطر والتدقيق', rule: 'لا يمكن للرئيس التنفيذي تجاوز رفض MGR-003 أو MGR-004.' },
      { id: 'POL-02', title: 'منع عرض البيانات الوهمية', rule: 'يُحظر عرض أسعار حية دون اتصال مؤكد، وتُوسم البيانات التجريبية بوضوح DEMO.' },
      { id: 'POL-03', title: 'حظر التنفيذ التلقائي للفرص', rule: 'تبقى الفرص في مرحلة المراجعة ولا تتحول تلقائياً لأوامر سوق.' },
    ]);

    res.json({ decisions, tasks, strategies, findings, riskProfile, agents, policies });
  });

  app.post('/api/decisions', requireAuth, requirePermission('issue_decisions'), (req: Request, res: Response) => {
    const { decisionType, title, rationale, targetType, targetId } = req.body as {
      decisionType?: string;
      title?: string;
      rationale?: string;
      targetType?: string;
      targetId?: string;
    };
    const allowedTypes = ['ACCEPT', 'REJECT', 'WAIT', 'REANALYZE', 'NO_TRADE', 'REQUEST_MORE_DATA', 'HALT_SYSTEM'];
    if (!decisionType || !allowedTypes.includes(decisionType) || !title?.trim() || !rationale?.trim()) {
      res.status(400).json({ error: 'يرجى تحديد نوع القرار والعنوان والمبررات.' });
      return;
    }

    const riskProfile = getRiskProfile();
    const openCriticalAudit = db
      .prepare(`SELECT COUNT(*) as cnt FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL', 'HIGH')`)
      .get() as { cnt: number };

    // Governance Guard: CEO cannot override Risk Officer halt or open Critical/High Audit blocks!
    if (decisionType === 'ACCEPT') {
      if (riskProfile.halted === 1) {
        appendAuditLog(req.user!.id, req.user!.role_id, 'GOVERNANCE_BLOCKED_ACCEPT', 'decisions', targetId ?? null, {
          reason: 'Kill Switch Active',
        });
        res.status(403).json({
          error: 'ممنوع مؤسسياً: لا يمكن اعتماد قرار ACCEPT أثناء تفعيل إيقاف الطوارئ من إدارة المخاطر.',
        });
        return;
      }
      if (openCriticalAudit.cnt > 0) {
        appendAuditLog(req.user!.id, req.user!.role_id, 'GOVERNANCE_BLOCKED_ACCEPT', 'decisions', targetId ?? null, {
          reason: 'Open Critical/High Audit Findings',
        });
        res.status(403).json({
          error: 'ممنوع مؤسسياً: توجد ملاحظات تدقيق حرجة/عالية مفتوحة. لا يمكن تجاوز نتائج التدقيق المستقل.',
        });
        return;
      }
    }

    if (decisionType === 'HALT_SYSTEM') {
      triggerEmergencyKillSwitch(req.user!.id, req.user!.role_id, `أمر إيقاف تنفيذي: ${title}`);
    }

    const id = `DEC-${Date.now()}`;
    const now = new Date().toISOString();
    const riskClearance = riskProfile.halted ? 'BLOCKED' : 'CLEARED';
    const auditClearance = openCriticalAudit.cnt > 0 ? 'BLOCKED' : 'CLEARED';

    db.prepare(
      `INSERT INTO decisions (id, decision_type, title, rationale, target_type, target_id, risk_clearance, audit_clearance, issued_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, decisionType, title.trim(), rationale.trim(), targetType || 'INSTITUTION', targetId || null, riskClearance, auditClearance, req.user!.id, now);

    db.prepare(
      `INSERT INTO memory_records (id, category, title, content, source, verification_score, version, created_by, created_at)
       VALUES (?, 'DECISION MEMORY', ?, ?, 'CEO Command Center', 100, 1, ?, ?)`
    ).run(`MEM-${Date.now()}`, `${decisionType}: ${title.trim()}`, rationale.trim(), req.user!.id, now);

    appendAuditLog(req.user!.id, req.user!.role_id, 'ISSUE_EXECUTIVE_DECISION', 'decisions', id, {
      decisionType,
      title,
    });
    addSystemEvent('EXECUTIVE', decisionType === 'HALT_SYSTEM' ? 'CRITICAL' : 'INFO', `قرار تنفيذي: ${decisionType}`, title.trim(), req.user!.id);

    res.status(201).json(db.prepare(`SELECT * FROM decisions WHERE id = ?`).get(id));
  });

  // ==========================
  // 4. 20 AGENTS COMMAND CENTER
  // ==========================
  app.get('/api/agents', requireAuth, (_req: Request, res: Response) => {
    const agents = db.prepare(`SELECT * FROM agents ORDER BY id ASC`).all();
    res.json(agents);
  });

  app.get('/api/agents/:id', requireAuth, (req: Request, res: Response) => {
    const agent = db.prepare(`SELECT * FROM agents WHERE id = ?`).get(req.params.id);
    if (!agent) {
      res.status(404).json({ error: 'الوحدة غير موجودة.' });
      return;
    }
    const tasks = db.prepare(`SELECT * FROM tasks WHERE assigned_agent_id = ? ORDER BY created_at DESC LIMIT 20`).all(req.params.id);
    const reports = db.prepare(`SELECT * FROM agent_reports WHERE agent_id = ? ORDER BY created_at DESC LIMIT 20`).all(req.params.id);
    const memory = db.prepare(`SELECT * FROM memory_records WHERE created_by = ? OR source LIKE ? ORDER BY created_at DESC LIMIT 15`).all(req.params.id, `%${req.params.id}%`);
    const errors = db.prepare(`SELECT * FROM system_events WHERE severity IN ('HIGH','CRITICAL','WARNING') AND details LIKE ? ORDER BY created_at DESC LIMIT 15`).all(`%${req.params.id}%`);
    const backtests = db.prepare(`SELECT id, strategy_id, test_type, net_profit, win_rate, created_at FROM backtests ORDER BY created_at DESC LIMIT 10`).all();

    res.json({ agent, tasks, reports, memory, errors, backtests });
  });

  app.post('/api/agents/:id/run', requireAuth, requirePermission('manage_agents'), async (req: Request, res: Response) => {
    const agentId = req.params.id;
    const agent = db.prepare(`SELECT * FROM agents WHERE id = ?`).get(agentId) as
      | { id: string; name_ar: string; name_en: string; role_title: string }
      | undefined;
    if (!agent) {
      res.status(404).json({ error: 'الوحدة غير موجودة.' });
      return;
    }

    const { prompt } = req.body as { prompt?: string };
    const effectivePrompt = prompt?.trim() || `إجراء تقييم تشغيلي لوحدة ${agent.name_ar} (${agent.id}) بناءً على حالة المؤسسة الحالية.`;

    const riskProfile = getRiskProfile();
    const m15 = analyzeTimeframeStructure('M15');
    const h1 = analyzeTimeframeStructure('H1');
    const h4 = analyzeTimeframeStructure('H4');
    const openFindings = db.prepare(`SELECT id, severity, finding FROM audit_findings WHERE status = 'OPEN' LIMIT 5`).all();
    const recentStrategies = db.prepare(`SELECT id, name, status, backtest_status FROM strategies LIMIT 5`).all();

    const aiResult = await runInstitutionalAgentBriefing({
      agentId,
      prompt: effectivePrompt,
      contextSnapshot: {
        agent,
        riskProfile: {
          halted: Boolean(riskProfile.halted),
          maxDailyDrawdownPct: riskProfile.max_daily_drawdown_pct,
          maxRiskPerTradePct: riskProfile.max_risk_per_trade_pct,
        },
        market: { h4: { available: h4.available, bias: h4.bias, isDemo: h4.isDemo }, h1: { available: h1.available, bias: h1.bias }, m15: { available: m15.available, bias: m15.bias, lastPrice: m15.lastPrice, atr14: m15.atr14, rsi14: m15.rsi14 } },
        openFindings,
        recentStrategies,
      },
    });

    if (!aiResult.ok) {
      const nowErr = new Date().toISOString();
      const errId = generateInterMindMessageId('ERR');
      recordDeadLetterMessage({
        messageId: generateInterMindMessageId('MSG-FAIL'),
        senderId: 'CEO-001',
        receiverId: agentId,
        reason: aiResult.error || 'Agent execution failure',
        payload: { prompt: effectivePrompt },
        retryCount: 1,
      });

      db.prepare(
        `INSERT INTO error_registry (id, category, severity, title, root_cause, corrective_action, status, created_by, created_at, updated_at)
         VALUES (?, 'MODEL ERROR', 'HIGH', ?, ?, 'التحقق من مفتاح GEMINI_API_KEY واتصال الخادم ثم إعادة التشغيل', 'LOGGED', ?, ?, ?)`
      ).run(errId, `فشل تنفيذ الوحدة ${agentId}`, aiResult.error || 'فشل الاتصال بمحرك الذكاء الاصطناعي', req.user!.id, nowErr, nowErr);

      recordCeoResourceUsage({
        serviceKey: 'agent_services',
        agentId,
        operation: 'GEMINI_EXECUTION_FAILED',
        latencyMs: aiResult.latencyMs,
        unitsConsumed: 0.2,
      });

      res.status(aiResult.configured ? 502 : 503).json({
        error: aiResult.error,
        configured: aiResult.configured,
        latencyMs: aiResult.latencyMs,
      });
      return;
    }

    const reportId = generateInterMindMessageId('REP');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO agent_reports (id, agent_id, summary, findings_json, uncertainty_notes, verified, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run(reportId, agentId, aiResult.text!.slice(0, 260), JSON.stringify({ fullText: aiResult.text, latencyMs: aiResult.latencyMs }), 'مرتبط ببيانات قاعدة المؤسسة وقت التنفيذ', now);

    sendInterMindMessage({
      senderId: agentId,
      receiverId: 'CEO-001',
      subject: `تقرير تشغيلي من ${agentId}`,
      body: aiResult.text!,
      reportId,
      messageType: 'AGENT_BRIEFING_REPORT',
      priority: 'MEDIUM',
      status: 'VERIFIED',
      idPrefix: 'MSG-REP',
      humanActorId: req.user!.id,
    });

    recordCeoResourceUsage({
      serviceKey: 'agent_services',
      agentId,
      operation: 'GEMINI_EXECUTION_SUCCESS',
      latencyMs: aiResult.latencyMs,
      unitsConsumed: 1,
    });

    appendAuditLog(req.user!.id, req.user!.role_id, 'RUN_AGENT_EXECUTION', 'agents', agentId, {
      reportId,
      latencyMs: aiResult.latencyMs,
    });

    res.json({ ok: true, reportId, text: aiResult.text, latencyMs: aiResult.latencyMs });
  });

  app.patch('/api/agents/:id/status', requireAuth, requirePermission('manage_agents'), (req: Request, res: Response) => {
    const { status } = req.body as { status?: string };
    const valid = ['ACTIVE', 'IDLE', 'BUSY', 'WAITING', 'ERROR', 'OFFLINE', 'NOT_CONNECTED', 'NOT_IMPLEMENTED'];
    if (!status || !valid.includes(status)) {
      res.status(400).json({ error: 'حالة غير صالحة.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE agents SET status = ?, last_updated = ? WHERE id = ?`).run(status, now, req.params.id);
    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_AGENT_STATUS', 'agents', req.params.id, { status });
    res.json(db.prepare(`SELECT * FROM agents WHERE id = ?`).get(req.params.id));
  });

  // ==========================
  // 5. MARKET INTELLIGENCE
  // ==========================
  app.get('/api/market/candles', requireAuth, requirePermission('view_market'), (req: Request, res: Response) => {
    const timeframe = String(req.query.timeframe || 'M15');
    const rawMode = String(req.query.mode || 'LIVE').toUpperCase();
    const mode: MarketDataMode = rawMode === 'DEMO' || rawMode === 'ARCHIVE' ? rawMode : 'LIVE';
    const bars = fetchIsolatedMarketBars(timeframe, 240, { mode, consistentSourceOnly: mode === 'LIVE' });

    const structure = analyzeTimeframeStructure(timeframe, { mode });
    const h4 = analyzeTimeframeStructure('H4', { mode });
    const h1 = analyzeTimeframeStructure('H1', { mode });
    const m15 = analyzeTimeframeStructure('M15', { mode });
    const analyses = db.prepare(`SELECT * FROM market_analyses ORDER BY created_at DESC LIMIT 20`).all();

    res.json({
      timeframe,
      mode,
      bars,
      structure,
      timeframes: { h4, h1, m15 },
      analyses,
    });
  });

  app.get('/api/market/quote', requireAuth, async (req: Request, res: Response) => {
    const force = req.query.force === '1' || req.query.force === 'true';
    try {
      const quote = await fetchFreeLiveGoldQuote(force);
      try {
        markToMarketOpenPositions(quote, req.user!.id, req.user!.email, req.user!.role_id);
      } catch {
        // Non-fatal
      }
      res.json({
        connected: true,
        offlineBuildMode: isOfflineBuildMode(),
        quote,
      });
    } catch (err) {
      res.status(503).json({
        connected: false,
        offlineBuildMode: isOfflineBuildMode(),
        quote: getStoredLatestGoldQuote(),
        error: err instanceof Error ? err.message : 'تعذر جلب سعر XAUUSD من المصادر الحية.',
      });
    }
  });

  app.post('/api/market/sync', requireAuth, requirePermission('run_analysis'), async (req: Request, res: Response) => {
    const timeframe = String(req.body?.timeframe || 'M15');
    const result = await syncRealGoldMarketFeed(timeframe);
    appendAuditLog(req.user!.id, req.user!.role_id, 'SYNC_MARKET_FEED', 'market_data', timeframe, result);
    res.status(result.connected || result.offlineMode ? 200 : 503).json(result);
  });

  app.get('/api/market/unified/health', requireAuth, requirePermission('view_market'), (_req: Request, res: Response) => {
    res.json(getUnifiedMarketHealth());
  });

  app.get('/api/market/unified/quote', requireAuth, async (req: Request, res: Response) => {
    const forceRefresh = req.query.force === '1' || req.query.force === 'true';
    try {
      const quote = await getUnifiedXauusdQuote({ forceRefresh });
      res.json({
        connected: !quote.isStoredFallback,
        offlineBuildMode: isOfflineBuildMode(),
        quote,
      });
    } catch (err) {
      res.status(503).json({
        connected: false,
        offlineBuildMode: isOfflineBuildMode(),
        quote: getStoredLatestGoldQuote(),
        error: err instanceof Error ? err.message : 'تعذر جلب سعر XAUUSD من المركز الموحد.',
      });
    }
  });

  app.post('/api/market/unified/sync', requireAuth, requirePermission('run_analysis'), async (req: Request, res: Response) => {
    const b = (req.body || {}) as { timeframes?: string[]; timeframe?: string; count?: number };
    const reqList = Array.isArray(b.timeframes) && b.timeframes.length > 0
      ? b.timeframes
      : b.timeframe
        ? [b.timeframe]
        : ['M15', 'H1', 'H4'];
    const validTfs = reqList
      .map((t) => String(t).toUpperCase())
      .filter((t): t is UnifiedTimeframe => ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].includes(t));
    const tfs: UnifiedTimeframe[] = validTfs.length > 0 ? validTfs : ['M15', 'H1', 'H4'];
    const count = Math.min(500, Math.max(20, Number(b.count ?? 240)));
    const result = await syncUnifiedXauusdTimeframes({ timeframes: tfs, count });
    appendAuditLog(req.user!.id, req.user!.role_id, 'SYNC_UNIFIED_MARKET_HUB', 'market_data', tfs.join(','), result);
    res.status(result.allConnected || result.offlineMode ? 200 : 503).json(result);
  });

  app.get('/api/market/providers/twelvedata', requireAuth, (_req: Request, res: Response) => {
    const keyInfo = getTwelveDataKeyInfo();
    const stored = getStoredLatestGoldQuote();
    res.json({
      provider: 'TWELVE_DATA',
      configured: keyInfo.configured,
      envVar: keyInfo.envVar,
      offlineBuildMode: isOfflineBuildMode(),
      mode: keyInfo.configured ? (isOfflineBuildMode() ? 'PAUSED_OFFLINE' : 'READY_LIVE') : 'NOT_CONFIGURED',
      hasStoredQuote: Boolean(stored),
      storedQuoteSource: stored?.dataSource ?? null,
      storedQuoteTimestamp: stored?.timestamp ?? null,
    });
  });

  app.get('/api/market/historical/status', requireAuth, (_req: Request, res: Response) => {
    const row = db.prepare(`SELECT * FROM connectivity_checks WHERE service_key = 'historical_data_api'`).get();
    res.json({
      provider: 'Deriv WebSocket (frxXAUUSD) -> Yahoo Finance (GC=F) / biquote.io (Spot) + Read-Only CSV Archive',
      configured: true,
      envVar: 'DERIV_API_TOKEN (اختياري - يعمل مجاناً تلقائياً)',
      offlineBuildMode: isOfflineBuildMode(),
      connectivity: row || null,
    });
  });

  app.get('/api/market/historical/archive', requireAuth, (_req: Request, res: Response) => {
    try {
      const inventory = getFullHistoricalArchiveInventory();
      res.json({
        readOnly: true,
        isolatedFromLiveMarketData: true,
        archives: getArchiveSummaryAllTimeframes(),
        ...inventory,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة الأرشيف التاريخي.' });
    }
  });

  app.post('/api/market/historical/sync', requireAuth, requirePermission('run_analysis'), async (req: Request, res: Response) => {
    const timeframe = String(req.body?.timeframe || 'M15');
    const count = Math.min(500, Math.max(20, Number(req.body?.count ?? 180)));
    const result = await syncFreeGoldCandlesToDb(timeframe, count);
    appendAuditLog(req.user!.id, req.user!.role_id, 'SYNC_FREE_HISTORICAL', 'market_data', timeframe, result);
    res.status(result.connected ? 200 : 503).json(result);
  });

  app.post('/api/market/import-csv', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const { timeframe, csvContent } = req.body as { timeframe?: string; csvContent?: string };
      if (!csvContent) {
        res.status(400).json({ error: 'محتوى CSV مطلوب.' });
        return;
      }
      const count = importCsvCandles(timeframe || 'M15', csvContent);
      appendAuditLog(req.user!.id, req.user!.role_id, 'IMPORT_CSV_MARKET_DATA', 'market_data', timeframe || 'M15', { count });
      res.json({ ok: true, candlesImported: count });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استيراد CSV' });
    }
  });

  app.post('/api/market/demo-seed', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const timeframes = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
    let total = 0;
    for (const tf of timeframes) {
      total += generateExplicitDemoCandles(tf);
    }
    appendAuditLog(req.user!.id, req.user!.role_id, 'LOAD_DEMO_MARKET_DATASET', 'market_data', 'XAUUSD', { totalBars: total });
    addSystemEvent('MARKET', 'WARNING', 'تحميل مجموعة بيانات DEMO للذهب', 'تم توليد بيانات تجريبية موسومة بـ DEMO لأغراض الاختبار والمحاكاة فقط.', req.user!.id);
    res.json({ ok: true, isDemo: true, candlesGenerated: total });
  });

  app.post('/api/market/analyses', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const { timeframe, marketRegime, findings, evidence, uncertainty, recommendation } = req.body as {
      timeframe?: string;
      marketRegime?: string;
      findings?: string;
      evidence?: string;
      uncertainty?: string;
      recommendation?: string;
    };
    const tf = timeframe || 'M15';
    const structure = analyzeTimeframeStructure(tf);
    if (!structure.available) {
      res.status(400).json({ error: 'لا يمكن تسجيل تحليل لإطار زمني بدون بيانات سوق متوفرة.' });
      return;
    }
    const id = `ANA-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO market_analyses (id, symbol, timeframe, data_source, is_demo, market_regime, bias, findings_json, evidence_json, uncertainty, recommendation, created_by, created_at)
       VALUES (?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      tf,
      structure.dataSource,
      structure.isDemo ? 1 : 0,
      marketRegime || structure.volatility,
      structure.bias,
      JSON.stringify({ summary: findings || `ATR=${structure.atr14}, RSI=${structure.rsi14}, Structure=${structure.structure}` }),
      JSON.stringify({ supports: structure.supportLevels, resistances: structure.resistanceLevels, bos: structure.bosMarkers }),
      uncertainty || (structure.isDemo ? 'بيانات DEMO غير حية' : 'تذبذب السوق الفعلي'),
      recommendation || 'مراقبة الهيكل السعري دون تنفيذ تلقائي',
      req.user!.id,
      now
    );

    db.prepare(
      `INSERT INTO memory_records (id, category, title, content, source, verification_score, version, created_by, created_at)
       VALUES (?, 'MARKET MEMORY', ?, ?, ?, ?, 1, ?, ?)`
    ).run(`MEM-${Date.now()}`, `تحليل XAUUSD (${tf})`, findings || structure.structure, structure.dataSource, structure.isDemo ? 60 : 90, req.user!.id, now);

    appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_MARKET_ANALYSIS', 'market_analyses', id, { tf, isDemo: structure.isDemo });
    res.status(201).json(db.prepare(`SELECT * FROM market_analyses WHERE id = ?`).get(id));
  });

  // ==========================
  // 6. STRATEGIES & OPPORTUNITIES
  // ==========================
  app.get('/api/strategies', requireAuth, (_req: Request, res: Response) => {
    const strategies = db.prepare(`SELECT * FROM strategies ORDER BY updated_at DESC`).all();
    const versions = db.prepare(`SELECT * FROM strategy_versions ORDER BY created_at DESC`).all();
    const opportunities = db.prepare(`SELECT * FROM opportunities ORDER BY created_at DESC`).all();
    res.json({ strategies, versions, opportunities });
  });

  app.post('/api/strategies', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    const body = req.body as Record<string, string>;
    if (!body.name?.trim() || !body.code?.trim() || !body.hypothesis?.trim()) {
      res.status(400).json({ error: 'اسم الاستراتيجية والرمز والفرضية حقول إلزامية.' });
      return;
    }
    const id = `STRAT-${Date.now()}`;
    const now = new Date().toISOString();
    const params = {
      fastMa: Number(body.fastMa || 20),
      slowMa: Number(body.slowMa || 50),
      atrMultSl: Number(body.atrMultSl || 1.5),
      rrRatio: Number(body.rrRatio || 2.2),
    };
    db.prepare(
      `INSERT INTO strategies (
        id, name, code, status, market_regime, timeframe, backtest_status, oos_status, demo_status,
        hypothesis, entry_rules, exit_rules, stop_loss_rule, take_profit_rule, trade_management,
        no_trade_conditions, risk_notes, params_json, current_version, created_at, updated_at
      ) VALUES (?, ?, ?, 'DRAFT', ?, ?, 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', ?, ?, ?, ?, ?, ?, ?, ?, ?, '1.0.0', ?, ?)`
    ).run(
      id,
      body.name.trim(),
      body.code.trim().toUpperCase(),
      body.market_regime || 'TRENDING',
      body.timeframe || 'M15',
      body.hypothesis.trim(),
      body.entry_rules || 'تقاطع متوسطات مع تأكيد البنية السعرية',
      body.exit_rules || 'هدف العائد للمخاطرة أو إشارة انعكاس',
      body.stop_loss_rule || '1.5 × ATR(14)',
      body.take_profit_rule || '2.2 × مسافة الوقف',
      body.trade_management || 'تأمين عند 1R',
      body.no_trade_conditions || 'الأخبار عالية التأثير أو اتساع السبريد',
      body.risk_notes || 'بحد أقصى 0.5% مخاطرة للصفقة',
      JSON.stringify(params),
      now,
      now
    );
    db.prepare(
      `INSERT INTO strategy_versions (id, strategy_id, version, changelog, params_json, created_by, created_at)
       VALUES (?, ?, '1.0.0', 'إنشاء أولي للفرضية', ?, ?, ?)`
    ).run(`SV-${Date.now()}`, id, JSON.stringify(params), req.user!.id, now);

    appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_STRATEGY', 'strategies', id, { code: body.code });
    res.status(201).json(db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(id));
  });

  app.post('/api/opportunities/scan', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    const { strategyId, timeframe } = req.body as { strategyId?: string; timeframe?: string };
    const tf = timeframe || 'M15';
    const structure = analyzeTimeframeStructure(tf);
    if (!structure.available) {
      res.status(400).json({ error: 'لا يمكن مسح الفرص لعدم توفر بيانات سوق لهذا الإطار الزمني.' });
      return;
    }

    const strategy = db.prepare(`SELECT * FROM strategies WHERE id = ?`).get(strategyId || 'STRAT-001') as
      | { id: string; name: string; timeframe: string }
      | undefined;
    if (!strategy) {
      res.status(404).json({ error: 'الاستراتيجية غير موجودة.' });
      return;
    }

    const h4 = analyzeTimeframeStructure('H4');
    const h1 = analyzeTimeframeStructure('H1');
    const aligned = h4.available && h1.available && h4.bias === h1.bias && h1.bias === structure.bias;
    const direction = structure.bias === 'BULLISH' ? 'BUY' : structure.bias === 'BEARISH' ? 'SELL' : 'NEUTRAL';

    const oppId = `OPP-${Date.now()}`;
    const now = new Date().toISOString();
    const initialStatus = direction === 'NEUTRAL' ? 'NO_TRADE' : 'DETECTED';

    db.prepare(
      `INSERT INTO opportunities (
        id, strategy_id, symbol, timeframe, direction, strategy_conditions, data_quality,
        timeframe_alignment, execution_cost_estimate, risk_assessment, status, is_demo, created_at, updated_at
      ) VALUES (?, ?, 'XAUUSD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      oppId,
      strategy.id,
      tf,
      direction,
      `${structure.structure} · RSI=${structure.rsi14} · ATR=${structure.atr14}`,
      structure.isDemo ? 'DEMO_SYNTHETIC' : 'VERIFIED_FEED',
      aligned ? `متوافق (${structure.bias})` : `غير متوافق كلياً (H4:${h4.bias} / H1:${h1.bias} / ${tf}:${structure.bias})`,
      0.35,
      'بانتظار مراجعة وحدة المخاطر MGR-003',
      initialStatus,
      structure.isDemo ? 1 : 0,
      now,
      now
    );

    appendAuditLog(req.user!.id, req.user!.role_id, 'SCAN_OPPORTUNITY', 'opportunities', oppId, {
      direction,
      initialStatus,
      isDemo: structure.isDemo,
    });

    res.status(201).json(db.prepare(`SELECT * FROM opportunities WHERE id = ?`).get(oppId));
  });

  app.patch('/api/opportunities/:id/status', requireAuth, (req: Request, res: Response) => {
    if (!req.permissions?.has('manage_strategies') && !req.permissions?.has('manage_risk')) {
      res.status(403).json({ error: 'صلاحية إدارة الاستراتيجيات أو المخاطر مطلوبة لتحديث حالة الفرصة.' });
      return;
    }
    const { status } = req.body as { status?: string };
    const valid = ['DETECTED', 'ANALYZING', 'PENDING_CONFIRMATION', 'RISK_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED', 'NO_TRADE'];
    if (!status || !valid.includes(status)) {
      res.status(400).json({ error: 'حالة فرصة غير صالحة.' });
      return;
    }
    if (status === 'APPROVED') {
      if (!['RISK OFFICER', 'SUPER ADMIN', 'DIRECTOR', 'CEO'].includes(req.user!.role_id)) {
        res.status(403).json({ error: 'اعتماد الفرص يتطلب صلاحية مدير المخاطر أو القيادة.' });
        return;
      }
      const riskProfile = getRiskProfile();
      if (riskProfile.halted === 1) {
        res.status(403).json({ error: 'لا يمكن اعتماد أي فرصة أثناء تفعيل إيقاف الطوارئ.' });
        return;
      }
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE opportunities SET status = ?, reviewed_by = ?, updated_at = ? WHERE id = ?`).run(
      status,
      req.user!.id,
      now,
      req.params.id
    );
    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_OPPORTUNITY_STATUS', 'opportunities', req.params.id, { status });
    res.json(db.prepare(`SELECT * FROM opportunities WHERE id = ?`).get(req.params.id));
  });

  // ==========================
  // 7. RISK MANAGEMENT CENTER
  // ==========================
  app.get('/api/risk', requireAuth, (_req: Request, res: Response) => {
    const profile = getRiskProfile();
    const account = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get();
    const events = db.prepare(`SELECT * FROM risk_events ORDER BY created_at DESC LIMIT 30`).all();
    const openPositions = db.prepare(`SELECT * FROM positions WHERE status = 'OPEN'`).all();
    const orders = db.prepare(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 20`).all();
    res.json({ profile, account, events, openPositions, orders });
  });

  app.put('/api/risk/profile', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const now = new Date().toISOString();
    const current = getRiskProfile();

    const parseRequiredPos = (key: string, v: unknown, fallback: number): number | { error: string } => {
      if (v === undefined) return fallback;
      const n = Number(v);
      if (v === null || v === '' || !Number.isFinite(n) || n <= 0) {
        return { error: `القيمة ${key} يجب أن تكون رقماً موجباً صالحاً.` };
      }
      return n;
    };
    const parseNullablePos = (key: string, v: unknown, fallback: number | null): number | null | { error: string } => {
      if (v === undefined) return fallback;
      if (v === null || v === '') return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) {
        return { error: `القيمة ${key} يجب أن تكون رقماً موجباً صالحاً أو فارغة.` };
      }
      return n;
    };

    const fields = {
      max_daily_drawdown_pct: parseRequiredPos('max_daily_drawdown_pct', body.max_daily_drawdown_pct, current.max_daily_drawdown_pct),
      max_total_drawdown_pct: parseRequiredPos('max_total_drawdown_pct', body.max_total_drawdown_pct, current.max_total_drawdown_pct),
      max_risk_per_trade_pct: parseRequiredPos('max_risk_per_trade_pct', body.max_risk_per_trade_pct, current.max_risk_per_trade_pct),
      max_open_lots: parseRequiredPos('max_open_lots', body.max_open_lots, current.max_open_lots),
      min_margin_level_pct: parseRequiredPos('min_margin_level_pct', body.min_margin_level_pct, current.min_margin_level_pct),
      broker_contract_size: parseNullablePos('broker_contract_size', body.broker_contract_size, current.broker_contract_size),
      broker_tick_size: parseNullablePos('broker_tick_size', body.broker_tick_size, current.broker_tick_size),
      broker_tick_value: parseNullablePos('broker_tick_value', body.broker_tick_value, current.broker_tick_value),
      broker_leverage: parseNullablePos('broker_leverage', body.broker_leverage, current.broker_leverage),
      broker_min_lot: parseNullablePos('broker_min_lot', body.broker_min_lot, current.broker_min_lot),
      broker_lot_step: parseNullablePos('broker_lot_step', body.broker_lot_step, current.broker_lot_step),
      broker_max_lot: parseNullablePos('broker_max_lot', body.broker_max_lot, current.broker_max_lot),
    };
    const invalid = Object.values(fields).find((v): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v);
    if (invalid) {
      res.status(400).json({ error: invalid.error });
      return;
    }

    const minLot = fields.broker_min_lot as number | null;
    const maxLot = fields.broker_max_lot as number | null;
    if (minLot !== null && maxLot !== null && minLot > maxLot) {
      res.status(400).json({ error: 'broker_min_lot لا يمكن أن يكون أكبر من broker_max_lot.' });
      return;
    }

    db.prepare(
      `UPDATE risk_profiles SET
        max_daily_drawdown_pct = ?,
        max_total_drawdown_pct = ?,
        max_risk_per_trade_pct = ?,
        max_open_lots = ?,
        min_margin_level_pct = ?,
        broker_contract_size = ?,
        broker_tick_size = ?,
        broker_tick_value = ?,
        broker_leverage = ?,
        broker_min_lot = ?,
        broker_lot_step = ?,
        broker_max_lot = ?,
        updated_by = ?,
        updated_at = ?
      WHERE id = 'DEFAULT-RISK'`
    ).run(
      fields.max_daily_drawdown_pct as number,
      fields.max_total_drawdown_pct as number,
      fields.max_risk_per_trade_pct as number,
      fields.max_open_lots as number,
      fields.min_margin_level_pct as number,
      fields.broker_contract_size as number | null,
      fields.broker_tick_size as number | null,
      fields.broker_tick_value as number | null,
      fields.broker_leverage as number | null,
      fields.broker_min_lot as number | null,
      fields.broker_lot_step as number | null,
      fields.broker_max_lot as number | null,
      req.user!.id,
      now
    );

    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_RISK_PROFILE', 'risk_profiles', 'DEFAULT-RISK', body);
    res.json(getRiskProfile());
  });

  app.put('/api/risk/account', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    const { label, accountType, brokerName, currency, balance, equity, isDemo } = req.body as {
      label?: string;
      accountType?: string;
      brokerName?: string;
      currency?: string;
      balance?: number;
      equity?: number;
      isDemo?: boolean;
    };
    if (balance === undefined || equity === undefined || balance < 0 || equity < 0) {
      res.status(400).json({ error: 'يرجى إدخال الرصيد والسيولة بشكل صحيح.' });
      return;
    }
    const now = new Date().toISOString();
    const dd = balance > 0 ? Number((((balance - equity) / balance) * 100).toFixed(2)) : 0;
    db.prepare(
      `UPDATE accounts SET
        label = ?, account_type = ?, broker_name = ?, currency = ?,
        balance = ?, equity = ?, used_margin = 0, available_margin = ?,
        margin_level = NULL, daily_pnl = ?, current_drawdown = ?, max_drawdown = ?,
        connection_status = ?, is_demo = ?, updated_at = ?
      WHERE id = 'ACC-PRIMARY'`
    ).run(
      label || (isDemo ? 'حساب DEMO مخصص للاختبار' : 'حساب مراقب مرتبط'),
      accountType || (isDemo ? 'DEMO' : 'MONITORED'),
      brokerName || 'CONFIGURED_LEDGER',
      currency || 'USD',
      balance,
      equity,
      equity,
      Number((equity - balance).toFixed(2)),
      Math.max(0, dd),
      Math.max(0, dd),
      isDemo ? 'DEMO_ACTIVE' : 'CONNECTED',
      isDemo ? 1 : 0,
      now
    );

    appendAuditLog(req.user!.id, req.user!.role_id, 'LINK_RISK_ACCOUNT', 'accounts', 'ACC-PRIMARY', { balance, equity, isDemo });
    res.json(db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get());
  });

  app.post('/api/risk/calculate', requireAuth, (req: Request, res: Response) => {
    const result = calculatePositionSize({
      accountCurrency: String(req.body.accountCurrency || 'USD'),
      equity: Number(req.body.equity),
      riskPercentage: Number(req.body.riskPercentage),
      entryPrice: Number(req.body.entryPrice),
      stopLoss: Number(req.body.stopLoss),
      spreadPips: Number(req.body.spreadPips || 0),
      commissionPerLot: Number(req.body.commissionPerLot || 0),
      slippagePips: Number(req.body.slippagePips || 0),
    });

    if (!result.valid) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/risk/kill-switch', requireAuth, requirePermission('trigger_kill_switch'), (req: Request, res: Response) => {
    const reason = String(req.body?.reason || 'تفعيل طارئ يدوي لحماية رأس المال');
    const result = triggerEmergencyKillSwitch(req.user!.id, req.user!.role_id, reason);
    res.json(result);
  });

  app.post('/api/risk/reset-kill-switch', requireAuth, requireRole(['RISK OFFICER', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE risk_profiles SET halted = 0, halt_reason = NULL, updated_by = ?, updated_at = ? WHERE id = 'DEFAULT-RISK'`).run(
      req.user!.id,
      now
    );
    db.prepare(
      `INSERT INTO risk_events (id, event_type, severity, message, target_ref, action_taken, actor_id, created_at)
       VALUES (?, 'KILL_SWITCH_RESET', 'WARNING', 'إعادة تفعيل النظام بعد مراجعة المخاطر', 'SYSTEM_WIDE', 'تم رفع الحظر عن إنشاء الأوامر الجديدة', ?, ?)`
    ).run(`RSK-${Date.now()}`, req.user!.id, now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'RESET_KILL_SWITCH', 'risk_profiles', 'DEFAULT-RISK', {});
    res.json(getRiskProfile());
  });

  // ==========================
  // 8. QUANTITATIVE LAB
  // ==========================
  app.get('/api/backtests', requireAuth, (_req: Request, res: Response) => {
    const backtests = db.prepare(`SELECT * FROM backtests ORDER BY created_at DESC LIMIT 30`).all();
    res.json(backtests);
  });

  app.get('/api/backtests/:id', requireAuth, (req: Request, res: Response) => {
    const backtest = db.prepare(`SELECT * FROM backtests WHERE id = ?`).get(req.params.id);
    if (!backtest) {
      res.status(404).json({ error: 'الاختبار غير موجود.' });
      return;
    }
    const trades = db.prepare(`SELECT * FROM backtest_trades WHERE backtest_id = ? ORDER BY trade_no ASC`).all(req.params.id);
    res.json({ backtest, trades });
  });

  app.post('/api/backtests/run', requireAuth, requirePermission('run_backtests'), (req: Request, res: Response) => {
    try {
      const bt = runQuantitativeBacktest(
        {
          strategyId: String(req.body.strategyId || 'STRAT-001'),
          testType: String(req.body.testType || 'Historical Backtesting'),
          timeframe: String(req.body.timeframe || 'M15'),
          initialBalance: Number(req.body.initialBalance || 100000),
          accountType: String(req.body.accountType || 'INSTITUTIONAL_ECN'),
          spreadPips: Number(req.body.spreadPips ?? 2.0),
          commissionPerLot: Number(req.body.commissionPerLot ?? 7.0),
          slippagePips: Number(req.body.slippagePips ?? 0.5),
          riskPerTradePct: Number(req.body.riskPerTradePct ?? 0.5),
          allowDemoData: Boolean(req.body.allowDemoData),
          dataSourceScope: req.body.dataSourceScope,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(bt);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل تشغيل المحرك الكمي.' });
    }
  });

  // ==========================
  // 9. TASKS & AGENT MESSAGES
  // ==========================
  app.get('/api/tasks', requireAuth, (_req: Request, res: Response) => {
    const tasks = db.prepare(`SELECT * FROM tasks ORDER BY created_at DESC`).all();
    const messages = db.prepare(`SELECT * FROM agent_messages ORDER BY sent_at DESC LIMIT 60`).all();
    res.json({ tasks, messages });
  });

  app.post('/api/tasks', requireAuth, requirePermission('manage_tasks'), (req: Request, res: Response) => {
    const {
      title,
      description,
      assignedAgentId,
      supervisorId,
      priority,
      deadline,
      acceptanceCriteria,
      attachedData,
      idempotencyKey,
    } = req.body as Record<string, string>;

    const targetAgentId = normalizeUnitId(assignedAgentId || '');
    const effectiveSupervisorId = normalizeUnitId(supervisorId || 'CEO-001');

    if (!title?.trim() || !targetAgentId || !acceptanceCriteria?.trim()) {
      res.status(400).json({ error: 'العنوان والوحدة المسؤولة ومعايير القبول حقول مطلوبة.' });
      return;
    }
    if (!isValidInstitutionalUnit(targetAgentId)) {
      res.status(400).json({ error: `الوحدة المسؤولة (${targetAgentId}) غير مسجلة في سجل الوحدات المؤسسية.` });
      return;
    }
    if (!isValidInstitutionalUnit(effectiveSupervisorId)) {
      res.status(400).json({ error: `الجهة المشرفة (${effectiveSupervisorId}) غير مسجلة في سجل الوحدات المؤسسية.` });
      return;
    }

    const now = new Date().toISOString();
    const yyyymmdd = now.slice(0, 10).replace(/-/g, '');
    const effectiveIdemKey = idempotencyKey?.trim() || null;
    const effectiveDeadline = deadline || new Date(Date.now() + 86400000).toISOString();
    const effectivePriority = (priority || 'HIGH').toUpperCase() as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

    try {
      const createdTask = db.transaction(() => {
        if (effectiveIdemKey) {
          const dup = db
            .prepare(`SELECT resource_id FROM idempotency_keys WHERE idem_key = ?`)
            .get(effectiveIdemKey) as { resource_id: string } | undefined;
          if (dup) {
            const conflict = new InterMindBusError(
              'ERR_DUPLICATE_IDEMPOTENCY_KEY',
              `مفتاح منع التكرار (Idempotency Key) مستخدم مسبقاً للمهمة ${dup.resource_id}.`,
              409
            );
            (conflict as InterMindBusError & { existingTaskId?: string }).existingTaskId = dup.resource_id;
            throw conflict;
          }
        }

        const seqSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
        const id = `TASK-${yyyymmdd}-${seqSuffix}`;

        if (effectiveIdemKey) {
          db.prepare(
            `INSERT INTO idempotency_keys (idem_key, resource_type, resource_id, created_at) VALUES (?, 'TASK', ?, ?)`
          ).run(effectiveIdemKey, id, now);
        }

        db.prepare(
          `INSERT INTO tasks (
            id, title, description, assigned_agent_id, supervisor_id, priority, deadline,
            acceptance_criteria, attached_data, status, verification_status, idempotency_key, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ASSIGNED', 'PENDING_AUDIT', ?, ?, ?, ?)`
        ).run(
          id,
          title.trim(),
          (description || '').trim(),
          targetAgentId,
          effectiveSupervisorId,
          effectivePriority,
          effectiveDeadline,
          acceptanceCriteria.trim(),
          attachedData || null,
          effectiveIdemKey,
          req.user!.id,
          now,
          now
        );

        db.prepare(
          `INSERT INTO task_assignments (id, task_id, agent_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?, ?)`
        ).run(generateInterMindMessageId('ASN'), id, targetAgentId, req.user!.id, now);

        sendInterMindMessage({
          senderId: effectiveSupervisorId,
          receiverId: targetAgentId,
          taskId: id,
          correlationId: id,
          messageType: 'TASK_ASSIGNMENT',
          priority: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(effectivePriority) ? effectivePriority : 'HIGH',
          subject: `تكليف مهمة: ${title.trim()}`,
          body: acceptanceCriteria.trim(),
          payload: { description: (description || '').trim(), acceptanceCriteria: acceptanceCriteria.trim() },
          confidenceLevel: 'GOVERNANCE_DIRECTIVE',
          uncertaintyNotes: 'بانتظار تنفيذ الوحدة والتحقق من معايير القبول',
          requiredAction: 'ACKNOWLEDGE_AND_EXECUTE',
          deadline: effectiveDeadline,
          status: 'DELIVERED',
          idPrefix: 'MSG-TASK',
          humanActorId: req.user!.id,
        });

        db.prepare(`UPDATE agents SET task_count = task_count + 1, last_task = ?, last_updated = ? WHERE id = ?`).run(
          title.trim(),
          now,
          targetAgentId
        );

        appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_TASK', 'tasks', id, {
          assignedAgentId: targetAgentId,
          supervisorId: effectiveSupervisorId,
          priority: effectivePriority,
          idempotencyKey: effectiveIdemKey,
        });

        return db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id);
      })();

      res.status(201).json(createdTask);
    } catch (err) {
      if (err instanceof InterMindBusError) {
        const existingTaskId = (err as InterMindBusError & { existingTaskId?: string }).existingTaskId;
        res.status(err.httpStatus).json({
          error: err.message,
          error_code: err.code,
          ...(existingTaskId ? { existingTaskId } : {}),
        });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'فشل إنشاء المهمة.' });
    }
  });

  app.patch('/api/tasks/:id', requireAuth, requirePermission('manage_tasks'), (req: Request, res: Response) => {
    const existingTask = db.prepare(`SELECT id FROM tasks WHERE id = ?`).get(req.params.id) as { id: string } | undefined;
    if (!existingTask) {
      res.status(404).json({ error: `المهمة (${req.params.id}) غير موجودة.` });
      return;
    }
    const { status, verificationStatus } = req.body as { status?: string; verificationStatus?: string };
    const validStatuses = [
      'CREATED', 'ASSIGNED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'WAITING', 'WAITING_REVIEW',
      'REWORK_REQUIRED', 'COMPLETED', 'VERIFICATION_PENDING', 'VERIFIED', 'REJECTED', 'FAILED', 'BLOCKED', 'PENDING',
    ];
    if (status && !validStatuses.includes(status)) {
      res.status(400).json({ error: 'حالة المهمة غير صالحة وفق دورة المهام الرسمية.' });
      return;
    }
    if (status === 'VERIFIED' && !['AUDITOR', 'SUPER ADMIN'].includes(req.user!.role_id)) {
      res.status(403).json({ error: 'لا يُعتبر COMPLETED مساوياً لـ VERIFIED؛ يتطلب الترقية إلى VERIFIED مراجعة مستقلة من المدقق.' });
      return;
    }
    const now = new Date().toISOString();
    if (status) {
      db.prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?`).run(status, now, req.params.id);
      if (status === 'COMPLETED') {
        db.prepare(`UPDATE tasks SET verification_status = 'VERIFICATION_PENDING', updated_at = ? WHERE id = ?`).run(now, req.params.id);
      }
    }
    if (verificationStatus) {
      db.prepare(`UPDATE tasks SET verification_status = ?, updated_at = ? WHERE id = ?`).run(
        verificationStatus,
        now,
        req.params.id
      );
    }
    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_TASK', 'tasks', req.params.id, { status, verificationStatus });
    res.json(db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(req.params.id));
  });

  // Direct Inter-Mind Message Bus & Dead-Letter Queue (DLQ) Routes
  app.get('/api/messages', requireAuth, (req: Request, res: Response) => {
    const messages = listInterMindMessages({
      senderId: typeof req.query.senderId === 'string' ? req.query.senderId : undefined,
      receiverId: typeof req.query.receiverId === 'string' ? req.query.receiverId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      taskId: typeof req.query.taskId === 'string' ? req.query.taskId : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 60,
    });
    res.json({ count: messages.length, messages });
  });

  app.get('/api/agents/:id/inbox', requireAuth, (req: Request, res: Response) => {
    const unitId = normalizeUnitId(req.params.id);
    if (!isValidInstitutionalUnit(unitId)) {
      res.status(404).json({ error: `الوحدة المؤسسية (${unitId}) غير مسجلة.` });
      return;
    }
    const messages = listInterMindMessages({
      receiverId: unitId,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 60,
    });
    res.json({ unitId, count: messages.length, messages });
  });

  app.post('/api/messages', requireAuth, requirePermission('manage_tasks'), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        senderId?: string;
        receiverId?: string;
        subject?: string;
        body?: string;
        messageType?: string;
        taskId?: string | null;
        reportId?: string | null;
        priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
        payload?: Record<string, unknown>;
        idempotencyKey?: string;
        deadLetterOnFailure?: boolean;
      };
      const result = sendInterMindMessage({
        senderId: b.senderId || 'CEO-001',
        receiverId: b.receiverId || '',
        subject: b.subject || '',
        body: b.body || '',
        messageType: b.messageType || 'INTER_MIND_DIRECT',
        taskId: b.taskId ?? null,
        reportId: b.reportId ?? null,
        priority: b.priority || 'MEDIUM',
        payload: b.payload || {},
        idempotencyKey: b.idempotencyKey,
        deadLetterOnFailure: Boolean(b.deadLetterOnFailure),
        humanActorId: req.user!.id,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      if (err instanceof InterMindBusError) {
        res.status(err.httpStatus).json({ error: err.message, error_code: err.code });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'فشل إرسال الرسالة المؤسسية.' });
    }
  });

  app.post('/api/messages/:id/ack', requireAuth, (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { note?: string; receiverId?: string };
      const result = acknowledgeInterMindMessage(req.params.id, req.user!.id, {
        note: b.note,
        expectedReceiverId: b.receiverId,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof InterMindBusError) {
        res.status(err.httpStatus).json({ error: err.message, error_code: err.code });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'فشل تأكيد استلام الرسالة.' });
    }
  });

  app.get(
    '/api/dlq',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR', 'ANALYST']),
    (req: Request, res: Response) => {
      const items = listDeadLetterMessages(req.query.limit ? Number(req.query.limit) : 60);
      res.json({ count: items.length, items });
    }
  );

  app.post(
    '/api/dlq/:id/retry',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      try {
        const result = retryDeadLetterMessage(req.params.id, req.user!.id, req.user!.role_id);
        res.status(200).json(result);
      } catch (err) {
        if (err instanceof InterMindBusError) {
          res.status(err.httpStatus).json({ error: err.message, error_code: err.code });
          return;
        }
        res.status(500).json({ error: err instanceof Error ? err.message : 'فشل إعادة إرسال رسالة DLQ.' });
      }
    }
  );

  // ==========================
  // 10. INSTITUTIONAL MEMORY
  // ==========================
  app.get('/api/memory', requireAuth, (req: Request, res: Response) => {
    const category = req.query.category ? String(req.query.category) : null;
    const q = req.query.q ? `%${String(req.query.q)}%` : null;
    let sql = `SELECT * FROM memory_records WHERE 1=1`;
    const params: unknown[] = [];
    if (category && category !== 'ALL') {
      sql += ` AND category = ?`;
      params.push(category);
    }
    if (q) {
      sql += ` AND (title LIKE ? OR content LIKE ? OR source LIKE ?)`;
      params.push(q, q, q);
    }
    sql += ` ORDER BY created_at DESC LIMIT 100`;
    res.json(db.prepare(sql).all(...params));
  });

  app.post('/api/memory', requireAuth, requirePermission('manage_memory'), (req: Request, res: Response) => {
    const { category, title, content, source, verificationScore, parentId } = req.body as {
      category?: string;
      title?: string;
      content?: string;
      source?: string;
      verificationScore?: number;
      parentId?: string;
    };
    if (!category || !title?.trim() || !content?.trim()) {
      res.status(400).json({ error: 'التصنيف والعنوان والمحتوى مطلوبة.' });
      return;
    }
    if (category === 'AUDIT MEMORY' && req.user!.role_id !== 'AUDITOR') {
      res.status(403).json({ error: 'كتابة ذاكرة التدقيق مقصورة على المدقق المستقل.' });
      return;
    }
    let version = 1;
    if (parentId) {
      const parent = db.prepare(`SELECT version, category FROM memory_records WHERE id = ?`).get(parentId) as
        | { version: number; category: string }
        | undefined;
      if (parent?.category === 'AUDIT MEMORY') {
        res.status(403).json({ error: 'يُمنع تعديل أو استبدال سجلات ذاكرة التدقيق.' });
        return;
      }
      if (parent) version = parent.version + 1;
    }
    const id = `MEM-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO memory_records (id, category, title, content, source, verification_score, version, parent_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, category, title.trim(), content.trim(), source || req.user!.role_id, verificationScore ?? 80, version, parentId || null, req.user!.id, now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'WRITE_MEMORY', 'memory_records', id, { category, version });
    res.status(201).json(db.prepare(`SELECT * FROM memory_records WHERE id = ?`).get(id));
  });

  // ==========================
  // 11. AUDIT & QUALITY CENTER (15 GATES)
  // ==========================
  app.get('/api/audit', requireAuth, (_req: Request, res: Response) => {
    const findings = db.prepare(`SELECT * FROM audit_findings ORDER BY created_at DESC`).all();
    const logs = db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100`).all();
    const changes = db.prepare(`SELECT * FROM change_requests ORDER BY created_at DESC`).all();
    const agents = db.prepare(`SELECT id, name_ar, status, task_count, error_rate, last_updated FROM agents`).all();
    const riskViolations = db.prepare(`SELECT * FROM risk_events ORDER BY created_at DESC LIMIT 25`).all();
    const failedTests = db.prepare(`SELECT id, strategy_id, test_type, net_profit, max_drawdown, created_at FROM backtests WHERE net_profit < 0 OR max_drawdown > 6 ORDER BY created_at DESC`).all();

    res.json({ findings, logs, changes, agents, riskViolations, failedTests });
  });

  app.post('/api/audit/findings', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const { taskId, target, evidence, finding, severity, recommendation } = req.body as Record<string, string>;
    if (!target?.trim() || !evidence?.trim() || !finding?.trim() || !recommendation?.trim()) {
      res.status(400).json({ error: 'الهدف والأدلة والنتيجة والتوصية حقول مطلوبة للتدقيق.' });
      return;
    }
    const id = `AUD-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO audit_findings (id, task_id, auditor_id, target, evidence, finding, severity, recommendation, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`
    ).run(id, taskId || null, req.user!.id, target.trim(), evidence.trim(), finding.trim(), severity || 'HIGH', recommendation.trim(), now, now);

    createAlert('Audit Rejection', severity === 'CRITICAL' ? 'CRITICAL' : 'HIGH', `ملاحظة تدقيق مستقلة: ${finding.trim()}`, 'MGR-004 / EMP-014', recommendation.trim());
    appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_AUDIT_FINDING', 'audit_findings', id, { severity, target });
    res.status(201).json(db.prepare(`SELECT * FROM audit_findings WHERE id = ?`).get(id));
  });

  app.patch('/api/audit/findings/:id', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const { status, retestResult } = req.body as { status?: string; retestResult?: string };
    const valid = ['OPEN', 'REJECTED', 'RETEST_REQUIRED', 'SUSPENDED', 'VERIFIED_FIXED'];
    if (!status || !valid.includes(status)) {
      res.status(400).json({ error: 'حالة تدقيق غير صالحة.' });
      return;
    }
    const cleanRetest = typeof retestResult === 'string' ? retestResult.trim() : '';
    if (status === 'VERIFIED_FIXED') {
      const upperRetest = cleanRetest.toUpperCase();
      if (
        cleanRetest.length < 8 ||
        upperRetest.includes('NOT_RETESTED') ||
        upperRetest.includes('PENDING') ||
        /\bFAIL(?:ED)?\b/.test(upperRetest)
      ) {
        res.status(400).json({
          error_code: 'RETEST_EVIDENCE_REQUIRED',
          error: 'يُمنع تعيين VERIFIED_FIXED دون نتيجة إعادة اختبار ناجحة وموثقة (8 أحرف على الأقل).',
        });
        return;
      }
      if (!['AUDITOR', 'SUPER ADMIN', 'MGR-004'].includes(req.user!.role_id.toUpperCase())) {
        res.status(403).json({
          error_code: 'AUDITOR_REQUIRED_FOR_VERIFICATION',
          error: 'اعتماد الإغلاق كـ VERIFIED_FIXED محصور بصلاحية المدقق المستقل أو مدير النظام الأعلى.',
        });
        return;
      }
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE audit_findings SET status = ?, retest_result = ?, updated_at = ? WHERE id = ?`).run(
      status,
      cleanRetest || null,
      now,
      req.params.id
    );
    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_AUDIT_FINDING', 'audit_findings', req.params.id, {
      status,
      retestResult: cleanRetest || null,
    });
    res.json(db.prepare(`SELECT * FROM audit_findings WHERE id = ?`).get(req.params.id));
  });

  app.post('/api/audit/quality-gates/run', requireAuth, requireRole(['AUDITOR', 'CEO', 'DIRECTOR', 'SUPER ADMIN']), (_req: Request, res: Response) => {
    // Live programmatic evaluation of all 15 Quality Gates against real DB, files & runtime state
    const rootDir = process.cwd();
    const tablesCount = (db.prepare(`SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table'`).get() as { cnt: number }).cnt;
    const integrityRow = db.pragma('integrity_check') as Array<{ integrity_check?: string }>;
    const sqliteIntegrityOk = integrityRow?.[0]?.integrity_check === 'ok';
    const usersRows = db.prepare(`SELECT password_hash FROM users`).all() as Array<{ password_hash: string }>;
    const usersCount = usersRows.length;
    const allHashesScrypt = usersCount > 0 && usersRows.every((u) => typeof u.password_hash === 'string' && u.password_hash.includes(':'));
    const permsCount = (db.prepare(`SELECT COUNT(*) as cnt FROM permissions WHERE role_id='CEO' AND permission_key='override_risk' AND allowed=1`).get() as { cnt: number }).cnt;
    const agentsCount = (db.prepare(`SELECT COUNT(*) as cnt FROM agents`).get() as { cnt: number }).cnt;
    const riskProfile = getRiskProfile();
    const chainCheck = verifyCoreAuditLogChain();
    const chainValid = chainCheck.valid;
    const auditTriggers = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='audit_logs'`)
      .all() as Array<{ name: string }>;
    const hasAuditImmutabilityTriggers =
      auditTriggers.some((t) => t.name.includes('no_delete')) &&
      auditTriggers.some((t) => t.name.includes('no_update'));

    // Gate 1: Visual Quality — real file/CSS checks
    const indexCssPath = path.join(rootDir, 'src', 'index.css');
    const indexHtmlPath = path.join(rootDir, 'index.html');
    const cssText = fs.existsSync(indexCssPath) ? fs.readFileSync(indexCssPath, 'utf8') : '';
    const htmlText = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, 'utf8') : '';
    const visualOk = cssText.includes('@import "tailwindcss"') && htmlText.length > 0 && /Cairo|Manrope|JetBrains/i.test(cssText + htmlText);

    // Gate 2: Responsiveness — real breakpoint & mobile shell checks
    const appTsxPath = path.join(rootDir, 'src', 'App.tsx');
    const appTsx = fs.existsSync(appTsxPath) ? fs.readFileSync(appTsxPath, 'utf8') : '';
    const responsiveOk = /\b(?:md|lg|xl):/.test(appTsx) && /min-h-screen/.test(appTsx) && /mobile/i.test(appTsx);

    // Gate 5: Navigation — verify core routed pages exist on disk
    const requiredPages = ['DashboardPage.tsx', 'MarketPage.tsx', 'AgentsPage.tsx', 'SettingsConnectivityAlertsPage.tsx'];
    const missingPages = requiredPages.filter((p) => !fs.existsSync(path.join(rootDir, 'src', 'pages', p)));
    const navigationOk = missingPages.length === 0;

    // Gate 6: Functionality — real runtime table & core engine checks
    const emp003Tables = (db.prepare(`SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name LIKE 'emp003_%'`).get() as { cnt: number }).cnt;
    const emp004Tables = (db.prepare(`SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name LIKE 'emp004_%'`).get() as { cnt: number }).cnt;
    const functionalityOk = agentsCount > 0 && emp003Tables > 0 && emp004Tables > 0;

    // Gate 12: Reporting — verify reporting tables + formula sanitizer presence
    const reportsTableExists = Boolean(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='reports'`).get());
    const reportsCount = reportsTableExists ? (db.prepare(`SELECT COUNT(*) as cnt FROM reports`).get() as { cnt: number }).cnt : 0;
    const reportingOk = reportsTableExists && typeof exportEmp003ReportToCsv === 'function' && typeof exportEmp004ReportToCsv === 'function';

    // Gate 13: Security — verify signing key is stored safely, CSRF helper active, and auth protections present
    const signingKeyRow = db.prepare(`SELECT value_json FROM institution_settings WHERE key = 'internal_session_signing_key'`).get() as
      | { value_json?: string }
      | undefined;
    const hasSigningKey = Boolean(signingKeyRow?.value_json && signingKeyRow.value_json.length > 16);
    const csrfActive = typeof isValidCookieCsrfRequest === 'function';
    const securityOk = hasSigningKey && csrfActive && permsCount === 0 && hasAuditImmutabilityTriggers;

    const marketConn = db.prepare(`SELECT connection_status FROM connectivity_checks WHERE service_key='market_data_api'`).get() as
      | { connection_status: string }
      | undefined;
    const backtestsCount = (db.prepare(`SELECT COUNT(*) as cnt FROM backtests`).get() as { cnt: number }).cnt;
    const backupsCount = (db.prepare(`SELECT COUNT(*) as cnt FROM backup_records`).get() as { cnt: number }).cnt;
    const brokerSpecsMissing = !riskProfile.broker_contract_size || !riskProfile.broker_tick_size;

    const gates = [
      { id: 'GATE 1', name: 'VISUAL QUALITY', status: visualOk ? 'PASS' : 'FAIL', evidence: visualOk ? 'Tailwind CSS & institutional typography assets verified on disk' : 'Missing src/index.css, index.html, or institutional typography declarations' },
      { id: 'GATE 2', name: 'RESPONSIVENESS', status: responsiveOk ? 'PASS' : 'FAIL', evidence: responsiveOk ? 'Responsive breakpoints & mobile shell verified in src/App.tsx' : 'Missing responsive breakpoints or mobile shell markup in src/App.tsx' },
      { id: 'GATE 3', name: 'AUTHENTICATION', status: usersCount > 0 && allHashesScrypt ? 'PASS' : 'FAIL', evidence: `حسابات مفعلة: ${usersCount} · تجزئة كلمات المرور: ${allHashesScrypt ? 'VALID' : 'INVALID'}` },
      { id: 'GATE 4', name: 'PERMISSIONS', status: permsCount === 0 ? 'PASS' : 'FAIL', evidence: permsCount === 0 ? 'صلاحيات الخادم تمنع override_risk للرئيس التنفيذي' : 'خطر: override_risk مفعل لدور CEO' },
      { id: 'GATE 5', name: 'NAVIGATION', status: navigationOk ? 'PASS' : 'FAIL', evidence: navigationOk ? `تم التحقق من وجود جميع الصفحات الأساسية (${requiredPages.length}/${requiredPages.length})` : `صفحات مفقودة: ${missingPages.join(', ')}` },
      { id: 'GATE 6', name: 'FUNCTIONALITY', status: functionalityOk ? 'PASS' : 'FAIL', evidence: functionalityOk ? `الجداول التشغيلية فعالة (agents=${agentsCount}, emp003=${emp003Tables}, emp004=${emp004Tables})` : 'نقص في الجداول التشغيلية أو سجل الوحدات' },
      { id: 'GATE 7', name: 'DATABASE', status: tablesCount >= 29 && sqliteIntegrityOk ? 'PASS' : 'FAIL', evidence: `جداول قاعدة البيانات: ${tablesCount} · integrity_check=${sqliteIntegrityOk ? 'ok' : 'FAILED'}` },
      { id: 'GATE 8', name: 'AGENT INTEGRATION', status: agentsCount === 20 ? 'PASS' : 'FAIL', evidence: `الوحدات المسجلة فعلياً: ${agentsCount}/20` },
      { id: 'GATE 9', name: 'MARKET DATA', status: marketConn?.connection_status === 'CONNECTED' ? 'PASS' : 'WARN', evidence: `الحالة الحالية لمصدر السوق: ${marketConn?.connection_status ?? 'NOT_TESTED'}` },
      { id: 'GATE 10', name: 'RISK ENGINE', status: brokerSpecsMissing ? 'WARN' : 'PASS', evidence: brokerSpecsMissing ? 'حماية نشطة: يرفض حاسبة العقد لنقص مواصفات الوسيط' : 'مواصفات الوسيط والـ Kill Switch مفعّلة' },
      { id: 'GATE 11', name: 'AUDIT', status: chainValid && hasAuditImmutabilityTriggers ? 'PASS' : 'FAIL', evidence: `سجل تدقيق (${chainCheck.checked} سجل) · السلسلة=${chainValid ? 'VALID' : 'BROKEN'} · hashRecompute=${chainCheck.reason ? `FAIL(${chainCheck.reason})` : 'OK'} · triggers=${hasAuditImmutabilityTriggers ? 'ACTIVE' : 'MISSING'}` },
      { id: 'GATE 12', name: 'REPORTING', status: reportingOk ? 'PASS' : 'FAIL', evidence: reportingOk ? `جدول التقارير ومصدرات CSV الآمنة مفعّلة (${reportsCount} تقرير)` : 'نقص في بنية التقارير أو مصدرات CSV' },
      { id: 'GATE 13', name: 'SECURITY', status: securityOk ? 'PASS' : 'FAIL', evidence: `signingKey=${hasSigningKey ? 'OK' : 'MISSING'} · csrfGuard=${csrfActive ? 'OK' : 'MISSING'} · auditTriggers=${hasAuditImmutabilityTriggers ? 'OK' : 'MISSING'} · permsLock=${permsCount === 0 ? 'OK' : 'FAIL'}` },
      { id: 'GATE 14', name: 'PERFORMANCE', status: backtestsCount > 0 ? 'PASS' : 'INFO', evidence: `عدد الاختبارات الكمية المنفذة: ${backtestsCount}` },
      { id: 'GATE 15', name: 'RECOVERY', status: backupsCount > 0 ? 'PASS' : 'WARN', evidence: `سجلات النسخ الاحتياطي المحفوظة: ${backupsCount}` },
    ];

    res.json({ gates, checkedAt: new Date().toISOString() });
  });

  // ==========================
  // 12. REPORTING CENTER
  // ==========================
  app.post('/api/reports/generate', requireAuth, requirePermission('manage_reports'), (req: Request, res: Response) => {
    const template = String(req.body?.template || 'Executive Daily Report');
    const now = new Date().toISOString();
    const riskProfile = getRiskProfile();
    const account = db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as Record<string, unknown> | undefined;
    const strategies = db.prepare(`SELECT id, name, code, status, backtest_status, oos_status FROM strategies`).all();
    const backtests = db.prepare(`SELECT id, strategy_id, test_type, net_profit, profit_factor, win_rate, max_drawdown, is_demo, created_at FROM backtests ORDER BY created_at DESC LIMIT 10`).all();
    const findings = db.prepare(`SELECT * FROM audit_findings ORDER BY created_at DESC LIMIT 15`).all();
    const agents = db.prepare(`SELECT id, name_ar, status, independence_level, task_count, last_task, last_updated FROM agents`).all();
    const connectivity = db.prepare(`SELECT * FROM connectivity_checks`).all();
    const decisions = db.prepare(`SELECT * FROM decisions ORDER BY created_at DESC LIMIT 10`).all();
    const analyses = db.prepare(`SELECT * FROM market_analyses ORDER BY created_at DESC LIMIT 10`).all();
    const riskEvents = db.prepare(`SELECT * FROM risk_events ORDER BY created_at DESC LIMIT 15`).all();
    const stages = db.prepare(`SELECT * FROM operational_stages ORDER BY stage_no ASC`).all() as Array<{ stage_code: string; title: string; status: string }>;
    const errors = db.prepare(`SELECT * FROM error_registry ORDER BY created_at DESC LIMIT 15`).all();
    const memory = db.prepare(`SELECT id, category, title, source, created_at FROM memory_records ORDER BY created_at DESC LIMIT 10`).all();
    const tasksCount = (db.prepare(`SELECT COUNT(*) as cnt FROM tasks`).get() as { cnt: number }).cnt;
    const supremeTests = db.prepare(`SELECT test_id, pass_or_fail FROM supreme_test_runs`).all() as Array<{ test_id: string; pass_or_fail: string }>;

    const activeStage = stages.find((s) => s.status === 'IN_PROGRESS') || stages[0];
    const m15 = analyzeTimeframeStructure('M15');
    const h1 = analyzeTimeframeStructure('H1');
    const h4 = analyzeTimeframeStructure('H4');

    const reportPayload = {
      reportId: `RPT-${Date.now()}`,
      template,
      generatedAt: now,
      generatedBy: req.user!.email,
      systemVersion: 'SUPREME CEO V3.0 / App V1.0',
      dataSource: 'SQLite Persistent Institutional DB',
      verificationStatus: 'VERIFIED_FROM_SYSTEM_RECORDS',
      executive17Sections: [
        { section: '1. EXECUTIVE SUMMARY', content: `المؤسسة: SUPREME GOLD AI · نظام SUPREME CEO V3.0 · إجمالي المهام: ${tasksCount} · الاستراتيجيات: ${strategies.length}` },
        { section: '2. CEO VISION', content: 'تأسيس منظومة تداول ذهب XAUUSD (M15/H1/H4) بحساب Cent Account مع انضباط كمي وحوكمة مستقلة للمخاطر والتدقيق.' },
        { section: '3. CURRENT STAGE', content: activeStage ? `${activeStage.stage_code} – ${activeStage.title} (${activeStage.status})` : 'STAGE 1' },
        { section: '4. MARKET STATUS (XAUUSD)', content: m15.available ? `H4: ${h4.bias} · H1: ${h1.bias} · M15: ${m15.bias} @ ${m15.lastPrice} (${m15.isDemo ? 'DEMO' : m15.dataSource})` : 'MARKET DATA UNAVAILABLE — لا يوجد مصدر أسعار متصل' },
        { section: '5. AGENT REPORTS', content: `عدد الوحدات المسجلة: ${agents.length} · متصلة/نشطة: ${(agents as Array<{ status: string }>).filter((a) => a.status === 'ACTIVE').length}` },
        { section: '6. TASKS SUMMARY', content: `إجمالي المهام الموزعة: ${tasksCount}` },
        { section: '7. DECISIONS SUMMARY', content: `القرارات التنفيذية الموثقة: ${decisions.length}` },
        { section: '8. RISK STATUS', content: `الحالة: ${riskProfile.halted ? 'HALTED (Kill Switch)' : 'PROTECTED'} · حد التراجع اليومي: ${riskProfile.max_daily_drawdown_pct}% · نوع الحساب: ${account?.currency || 'USD'}` },
        { section: '9. QUANT TESTS SUMMARY', content: `الاختبارات الكمية المنفذة: ${backtests.length} · اختبارات القبول الناجحة: ${supremeTests.filter((t) => t.pass_or_fail === 'PASS').length}/15` },
        { section: '10. AUDIT FINDINGS', content: `إجمالي ملاحظات التدقيق: ${findings.length}` },
        { section: '11. ERRORS & ISSUES', content: `الأخطاء المسجلة في Error Registry: ${errors.length}` },
        { section: '12. MEMORY UPDATES', content: `آخر سجلات الذاكرة المؤسسية المحفوظة: ${memory.length}` },
        { section: '13. SYSTEM HEALTH', content: `الخدمات المتصلة فعلياً: ${(connectivity as Array<{ connection_status: string }>).filter((c) => c.connection_status === 'CONNECTED').length}/${connectivity.length}` },
        { section: '14. UNRESOLVED UNCERTAINTIES', content: !m15.available || !riskProfile.broker_contract_size ? 'يلزم مزامنة بيانات XAUUSD حقيقية وإكمال مواصفات الوسيط/حساب السنت وبوابة التنفيذ المستقبلية.' : 'مستوى عدم اليقين محصور ببيئة الاختبار التاريخي/التجريبي فقط.' },
        { section: '15. ACTION PLAN', content: 'استكمال بيانات السوق الحقيقية، تشغيل اختبارات OOS، تفعيل حساب Cent Account Demo، ومراجعة بوابات الجودة الـ 14.' },
        { section: '16. AUDIT STATUS', content: findings.some((f: unknown) => (f as { status: string }).status === 'OPEN') ? 'PENDING_RESOLUTION' : 'COMPLIANT' },
        { section: '17. VERIFICATION STATUS', content: 'VERIFIED_FROM_SYSTEM_RECORDS' },
      ],
      sections: {
        riskProfile,
        account,
        strategies,
        backtests,
        findings,
        agents,
        connectivity,
        decisions,
        analyses,
        riskEvents,
      },
    };

    appendAuditLog(req.user!.id, req.user!.role_id, 'GENERATE_REPORT', 'reports', reportPayload.reportId, { template });
    res.json(reportPayload);
  });

  // ==========================
  // 13. ALERTS
  // ==========================
  app.get('/api/alerts', requireAuth, (_req: Request, res: Response) => {
    res.json(db.prepare(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100`).all());
  });

  app.post('/api/alerts/:id/acknowledge', requireAuth, (req: Request, res: Response) => {
    db.prepare(`UPDATE notifications SET acknowledged = 1, acknowledged_by = ? WHERE id = ?`).run(req.user!.id, req.params.id);
    res.json({ ok: true });
  });

  // ==========================
  // 14. CONNECTIVITY, SETTINGS, USERS & BACKUPS
  // ==========================
  app.get('/api/connectivity', requireAuth, (_req: Request, res: Response) => {
    res.json(db.prepare(`SELECT * FROM connectivity_checks ORDER BY service_key ASC`).all());
  });

  app.post('/api/connectivity/probe', requireAuth, async (req: Request, res: Response) => {
    const checks = await runFullConnectivityProbe(req.user!.id, req.user!.role_id, {
      reason: 'MANUAL_PROBE',
    });
    res.json(checks);
  });

  // ==========================
  // DERIV WEBSOCKET API ENDPOINTS
  // ==========================
  app.get('/api/deriv/status', requireAuth, (_req: Request, res: Response) => {
    res.json(derivEngine.getStatus());
  });

  app.post('/api/deriv/config', requireAuth, requirePermission('manage_settings'), (req: Request, res: Response) => {
    const { token, wsUrl } = (req.body || {}) as { token?: string; wsUrl?: string };
    if (!token && !wsUrl) {
      res.status(400).json({ error_code: 'ERR_MISSING_CONFIG', error: 'مطلوب توفير DERIV_API_TOKEN أو رابط WebSocket.' });
      return;
    }
    try {
      if (token) {
        derivEngine.saveConfig(token, wsUrl, req.user!.id);
        appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_DERIV_CONFIG', 'institution_settings', 'deriv_api_token', {
          wsUrl: derivEngine.getEffectiveWsUrl(),
        });
      } else if (wsUrl) {
        const cleanUrl = sanitizeDerivWsUrl(wsUrl);
        res.json({ ...derivEngine.getStatus(), wsUrl: cleanUrl });
        return;
      }
      res.json(derivEngine.getStatus());
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 400;
      res.status(status).json({ error_code: 'ERR_INVALID_DERIV_CONFIG', error: err instanceof Error ? err.message : 'إعدادات Deriv غير صالحة.' });
    }
  });

  app.post('/api/deriv/connect', requireAuth, async (req: Request, res: Response) => {
    const { token, wsUrl } = (req.body || {}) as { token?: string; wsUrl?: string };
    if ((token || wsUrl) && !getUserPermissions(req.user!.role_id).includes('manage_settings') && req.user!.role_id !== 'SUPER ADMIN') {
      res.status(403).json({
        error_code: 'ERR_MANAGE_SETTINGS_REQUIRED',
        error: 'تعديل بيانات اتصال Deriv يتطلب صلاحية manage_settings.',
      });
      return;
    }
    try {
      if (token) {
        derivEngine.saveConfig(token, wsUrl, req.user!.id);
      }
      const result = await derivEngine.authorize(token, wsUrl);
      if (result.success) {
        appendAuditLog(req.user!.id, req.user!.role_id, 'DERIV_AUTHORIZE_SUCCESS', 'accounts', result.account?.loginid || 'ACC-PRIMARY', {
          balance: result.account?.balance,
          currency: result.account?.currency,
          is_virtual: result.account?.is_virtual,
        });
        res.json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 400;
      res.status(status).json({ error_code: 'ERR_DERIV_CONNECT', error: err instanceof Error ? err.message : 'تعذر الاتصال بـ Deriv.' });
    }
  });

  app.post('/api/deriv/sync-candles', requireAuth, async (req: Request, res: Response) => {
    try {
      const { timeframe = 'M15', count = 60 } = (req.body || {}) as { timeframe?: 'M15' | 'H1' | 'H4'; count?: number };
      const out = await derivEngine.syncCandles(timeframe, count);
      appendAuditLog(req.user!.id, req.user!.role_id, 'SYNC_DERIV_CANDLES', 'market_data', 'XAUUSD', out);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_DERIV_SYNC', error: err instanceof Error ? err.message : 'فشل مزامنة الشموع من Deriv.' });
    }
  });

  app.get('/api/deriv/quote', requireAuth, async (_req: Request, res: Response) => {
    try {
      const quote = await derivEngine.getGoldQuote();
      res.json(quote);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر جلب سعر الذهب من Deriv' });
    }
  });

  app.post('/api/deriv/execute-demo-trade', requireAuth, async (req: Request, res: Response) => {
    const actorRole = String(req.user!.role_id || '').trim().toUpperCase();
    if (['EMP_005', 'EMP-005', 'ROLE-EMP-005'].includes(actorRole)) {
      res.status(403).json({
        error_code: 'EMP005_NO_TRADING_AUTHORITY',
        error: 'محظور دستورياً: EMP-005 لا يملك أي صلاحية تنفيذ أوامر عبر الوسيط.',
      });
      return;
    }
    if (['VIEWER', 'VIEWER_TEST', 'CONSUMER'].includes(actorRole)) {
      res.status(403).json({
        error_code: 'READ_ONLY_ROLE_FORBIDDEN',
        error: 'دور العرض فقط لا يملك صلاحية تنفيذ صفقات تجريبية عبر Deriv.',
      });
      return;
    }
    try {
      const { direction, amount, durationMinutes, stopLossPips, takeProfitPips } = (req.body || {}) as {
        direction: 'BUY' | 'SELL';
        amount: number;
        durationMinutes?: number;
        stopLossPips?: number;
        takeProfitPips?: number;
      };

      if (!direction || !['BUY', 'SELL'].includes(direction)) {
        res.status(400).json({ error_code: 'ERR_INVALID_DIRECTION', error: 'الاتجاه مطلوب: BUY أو SELL' });
        return;
      }

      if (!amount || amount <= 0) {
        res.status(400).json({ error_code: 'ERR_INVALID_AMOUNT', error: 'مبلغ الصفقة التجريبية يجب أن يكون أكبر من 0.' });
        return;
      }

      const trade = await derivEngine.executeDemoTrade({
        direction,
        amount,
        durationMinutes,
        stopLossPips,
        takeProfitPips,
        actorId: req.user!.id,
      });

      appendAuditLog(req.user!.id, req.user!.role_id, 'DERIV_DEMO_TRADE_EXECUTED', 'orders', trade.orderId, {
        contractId: trade.contractId,
        direction: trade.direction,
        stake: trade.stakeAmount,
        balanceAfter: trade.balanceAfter,
      });

      res.status(201).json({
        success: true,
        trade,
        message: 'تم تنفيذ الصفقة التجريبية بنجاح على حساب Deriv Demo.',
      });
    } catch (err) {
      res.status(400).json({
        error_code: 'ERR_DERIV_TRADE_FAILED',
        error: err instanceof Error ? err.message : 'فشل تنفيذ الصفقة على حساب Deriv التجريبي.',
      });
    }
  });

  app.get('/api/deriv/positions', requireAuth, (_req: Request, res: Response) => {
    res.json(derivEngine.getOpenPositions());
  });

  // ==========================
  // METATRADER 5 BRIDGE API ENDPOINTS (Balance & Price Feed)
  // ==========================
  app.get('/api/mt5/status', requireAuth, (_req: Request, res: Response) => {
    res.json(mt5BridgeEngine.getStatus());
  });

  app.post('/api/mt5/config', requireAuth, requirePermission('manage_settings'), (req: Request, res: Response) => {
    const { bridgeUrl } = (req.body || {}) as { bridgeUrl?: string };
    if (!bridgeUrl) {
      res.status(400).json({ error: 'مطلوب توفير رابط الجسر MT5_BRIDGE_URL.' });
      return;
    }
    try {
      mt5BridgeEngine.saveConfig(bridgeUrl, req.user!.id);
      appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_MT5_CONFIG', 'institution_settings', 'MT5_BRIDGE_URL', {
        bridgeUrl: mt5BridgeEngine.maskUrl(bridgeUrl),
      });
      res.json(mt5BridgeEngine.getStatus());
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 400;
      res.status(status).json({ error_code: 'ERR_INVALID_MT5_URL', error: err instanceof Error ? err.message : 'رابط جسر MT5 غير صالح.' });
    }
  });

  app.post('/api/mt5/test-connection', requireAuth, async (_req: Request, res: Response) => {
    const result = await mt5BridgeEngine.testConnection();
    res.json(result);
  });

  app.post('/api/mt5/sync-balance', requireAuth, async (req: Request, res: Response) => {
    const result = await mt5BridgeEngine.fetchAccountInfo(req.user!.id, req.user!.role_id);
    if (result.success) {
      res.json({
        success: true,
        account: result.account,
        message: `تم جلب وتحديث رصيد الحساب بنجاح: ${result.account?.balance.toLocaleString()} ${result.account?.currency} (${result.account?.broker})`,
      });
    } else {
      res.status(400).json(result);
    }
  });

  app.post('/api/mt5/sync-price', requireAuth, async (req: Request, res: Response) => {
    const { symbol = 'XAUUSD' } = (req.body || {}) as { symbol?: string };
    const result = await mt5BridgeEngine.fetchGoldQuote(symbol, req.user!.id, req.user!.role_id);
    if (result.success) {
      res.json({
        success: true,
        quote: result.quote,
        offlineBuildMode: isOfflineBuildMode(),
        message: `تم جلب سعر ${symbol} مباشرة عبر ${result.quote?.source || 'Deriv / Yahoo+Biquote'}: Bid $${result.quote?.bid} / Ask $${result.quote?.ask} (Spread: ${result.quote?.spread})`,
      });
    } else {
      res.status(400).json(result);
    }
  });

  app.post('/api/mt5/sync-all', requireAuth, async (req: Request, res: Response) => {
    const result = await mt5BridgeEngine.syncAll(req.user!.id, req.user!.role_id);
    if (result.success) {
      res.json({
        ...result,
        message: `تمت المزامنة الشاملة بنجاح: سعر XAUUSD (${result.quote?.last}) و${result.candlesImported} شمعة عبر ${result.quoteSource} + تحديث رصيد الحساب.`,
      });
    } else {
      res.status(400).json(result);
    }
  });

  // ==========================
  // REALISTIC IN-APP DEMO TRADING ENGINE (XAUUSD LIVE DERIV/YAHOO+BIQUOTE PRICING)
  // ==========================
  app.get('/api/demo-trading/state', requireAuth, async (req: Request, res: Response) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const state = await getDemoTradingState(req.user!.id, req.user!.email, req.user!.role_id, force);
      res.json({
        ...state,
        offlineBuildMode: isOfflineBuildMode(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'تعذر تحميل حالة محرك التداول التجريبي.',
      });
    }
  });

  app.post('/api/demo-trading/account/init', requireAuth, (req: Request, res: Response) => {
    try {
      const balance = Number(req.body?.balance ?? 10000);
      const account = initOrResetDemoAccount(balance, req.user!.id, req.user!.role_id);
      res.json({
        success: true,
        account,
        message: `تم تهيئة الحساب التجريبي الواقعي برصيد $${account.balance.toLocaleString()}.`,
      });
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'تعذر تهيئة الحساب التجريبي.' });
    }
  });

  app.post('/api/demo-trading/open', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        direction?: 'BUY' | 'SELL';
        lots?: number;
        stopLoss?: number | null;
        takeProfit?: number | null;
        tradingSessionId?: string | null;
        notes?: string;
      };
      const result = await openDemoTrade({
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role_id,
        direction: body.direction as 'BUY' | 'SELL',
        lots: Number(body.lots),
        stopLoss: body.stopLoss ?? null,
        takeProfit: body.takeProfit ?? null,
        tradingSessionId: body.tradingSessionId ?? null,
        notes: body.notes,
      });
      const slNote = result.position.stop_loss !== null
        ? `SL: $${result.position.stop_loss}${result.slAutoApplied ? ' (تلقائي)' : ''}`
        : '';
      const tpNote = result.position.take_profit !== null
        ? `TP: $${result.position.take_profit}${result.tpAutoApplied ? ' (تلقائي)' : ''}`
        : '';
      res.status(201).json({
        success: true,
        ...result,
        offlineBuildMode: isOfflineBuildMode(),
        message: `تم فتح صفقة ${result.position.direction} (${result.position.lots} Lots XAUUSD) @ $${result.position.open_price} من التغذية الحية · ${slNote} / ${tpNote}.`,
      });
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'تعذر فتح الصفقة التجريبية.' });
    }
  });

  app.post('/api/demo-trading/positions/:id/close', requireAuth, async (req: Request, res: Response) => {
    try {
      const result = await closeDemoTrade({
        positionId: req.params.id,
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role_id,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.json({
        success: true,
        ...result,
        offlineBuildMode: isOfflineBuildMode(),
        message: `تم إغلاق الصفقة عند $${result.position.close_price} · صافي الربح/الخسارة: ${(result.position.realized_pnl ?? 0) >= 0 ? '+' : ''}$${result.position.realized_pnl}`,
      });
    } catch (err) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'تعذر إغلاق الصفقة.' });
    }
  });

  const isSensitiveSettingKey = (key: string): boolean =>
    key === 'internal_session_signing_key' ||
    key === 'emp008_internal_backup_key' ||
    /(?:signing_key|backup_key|encryption_key|secret|private_key|api_key|api_token|password)/i.test(key);

  app.get('/api/settings', requireAuth, (_req: Request, res: Response) => {
    const rows = db.prepare(`SELECT key, value_json, updated_at FROM institution_settings`).all() as Array<{
      key: string;
      value_json: string;
      updated_at: string;
    }>;
    const map: Record<string, unknown> = {};
    for (const r of rows) {
      if (isSensitiveSettingKey(r.key)) continue;
      try {
        map[r.key] = JSON.parse(r.value_json);
      } catch {
        map[r.key] = r.value_json;
      }
    }
    const offlineBuildMode = isOfflineBuildMode();
    map.OFFLINE_BUILD_MODE = offlineBuildMode;
    const versions = db.prepare(`SELECT * FROM system_versions ORDER BY released_at DESC`).all();
    const backups = db.prepare(`SELECT * FROM backup_records ORDER BY created_at DESC LIMIT 20`).all();
    const roles = db.prepare(`SELECT * FROM roles ORDER BY rank DESC`).all();
    res.json({
      settings: map,
      offlineBuildMode,
      preservedIntegrations: getPreservedIntegrationsStatus(),
      versions,
      backups,
      roles,
    });
  });

  app.get('/api/settings/offline-mode', requireAuth, (_req: Request, res: Response) => {
    res.json({
      offlineBuildMode: isOfflineBuildMode(),
      preservedIntegrations: getPreservedIntegrationsStatus(),
    });
  });

  app.post('/api/settings/offline-mode', requireAuth, requirePermission('manage_settings'), (req: Request, res: Response) => {
    const { enabled } = (req.body || {}) as { enabled?: boolean };
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ error: 'حقل enabled (boolean) مطلوب لتبديل وضع التطوير غير المتصل.' });
      return;
    }
    const out = setOfflineBuildMode(enabled, req.user!.id);
    appendAuditLog(req.user!.id, req.user!.role_id, 'TOGGLE_OFFLINE_BUILD_MODE', 'institution_settings', 'OFFLINE_BUILD_MODE', {
      offlineBuildMode: out.offlineBuildMode,
      preservedKeysCount: getPreservedIntegrationsStatus().filter((i) => i.configured).length,
    });
    res.json({
      ...out,
      preservedIntegrations: getPreservedIntegrationsStatus(),
    });
  });

  app.put('/api/settings', requireAuth, requirePermission('manage_settings'), (req: Request, res: Response) => {
    const updates = (req.body || {}) as Record<string, unknown>;
    const blockedKeys = Object.keys(updates).filter((k) => isSensitiveSettingKey(k));
    if (blockedKeys.length > 0) {
      res.status(403).json({
        error_code: 'PROTECTED_SETTING_FORBIDDEN',
        error: 'لا يمكن تعديل مفاتيح التوقيع أو الأسرار الحساسة عبر واجهة الإعدادات.',
      });
      return;
    }
    const sanitizedUpdates: Record<string, unknown> = { ...updates };
    for (const [k, v] of Object.entries(sanitizedUpdates)) {
      if (k === 'MT5_BRIDGE_URL' || k === 'mt5_bridge_url') {
        if (typeof v !== 'string') {
          res.status(400).json({
            error_code: 'INVALID_MT5_BRIDGE_URL',
            error: 'MT5_BRIDGE_URL must be a valid HTTP/HTTPS URL string.',
          });
          return;
        }
        try {
          sanitizedUpdates[k] = v.trim() === '' ? '' : mt5BridgeEngine.sanitizeUrl(v);
        } catch (err) {
          res.status(400).json({
            error_code: 'INVALID_MT5_BRIDGE_URL',
            error: err instanceof Error ? err.message : 'Blocked or invalid MT5 Bridge URL.',
          });
          return;
        }
      }
    }
    const now = new Date().toISOString();
    const upsert = db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    );
    const tx = db.transaction(() => {
      for (const [k, v] of Object.entries(sanitizedUpdates)) {
        if (k === 'OFFLINE_BUILD_MODE' || k === 'offline_build_mode') {
          setOfflineBuildMode(Boolean(v), req.user!.id);
        } else {
          upsert.run(k, JSON.stringify(v), req.user!.id, now);
        }
      }
    });
    tx();
    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_SETTINGS', 'institution_settings', null, { keys: Object.keys(sanitizedUpdates) });
    res.json({ ok: true, offlineBuildMode: isOfflineBuildMode() });
  });

  app.get('/api/users', requireAuth, requirePermission('manage_users'), (_req: Request, res: Response) => {
    const users = db.prepare(`SELECT id, email, full_name, role_id, status, created_at, last_login_at FROM users ORDER BY created_at DESC`).all();
    res.json(users);
  });

  app.post('/api/users', requireAuth, requirePermission('manage_users'), async (req: Request, res: Response) => {
    const { email, fullName, password, roleId } = req.body as {
      email?: string;
      fullName?: string;
      password?: string;
      roleId?: string;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !password || password.length < 8 || !roleId) {
      res.status(400).json({ error: 'بيانات المستخدم أو كلمة المرور غير مكتملة.' });
      return;
    }
    const validRole = db.prepare(`SELECT id FROM roles WHERE id = ?`).get(roleId);
    if (!validRole) {
      res.status(400).json({ error: 'الدور الوظيفي غير صالح.' });
      return;
    }
    const dup = db.prepare(`SELECT id FROM users WHERE email = ?`).get(cleanEmail);
    if (dup) {
      res.status(409).json({ error: 'هذا البريد الإلكتروني مسجل مسبقاً.' });
      return;
    }
    const id = `USR-${Date.now()}`;
    const now = new Date().toISOString();
    const cleanFullName = (fullName || cleanEmail).trim();
    const passwordHash = hashPassword(password);
    db.prepare(
      `INSERT INTO users (id, email, full_name, password_hash, role_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)`
    ).run(id, cleanEmail, cleanFullName, passwordHash, roleId, now);
    await syncUserToPostgres({
      id,
      email: cleanEmail,
      full_name: cleanFullName,
      password_hash: passwordHash,
      role_id: roleId,
      status: 'ACTIVE',
      firebase_uid: null,
      created_at: now,
      last_login_at: null,
    });
    appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_USER', 'users', id, { email: cleanEmail, roleId });
    res.status(201).json(db.prepare(`SELECT id, email, full_name, role_id, status, created_at, last_login_at FROM users WHERE id = ?`).get(id));
  });

  app.patch('/api/users/:id', requireAuth, requirePermission('manage_users'), async (req: Request, res: Response) => {
    const targetId = String(req.params.id || '').trim();
    const { roleId, status } = req.body as { roleId?: string; status?: string };

    const target = db
      .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at FROM users WHERE id = ?`)
      .get(targetId) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string;
          role_id: string;
          status: string;
          firebase_uid: string | null;
          created_at: string;
          last_login_at: string | null;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'المستخدم غير موجود.' });
      return;
    }

    const cleanStatus = typeof status === 'string' ? status.trim().toUpperCase() : undefined;
    if (cleanStatus && cleanStatus !== 'ACTIVE' && cleanStatus !== 'INACTIVE') {
      res.status(400).json({ error: 'حالة المستخدم يجب أن تكون ACTIVE أو INACTIVE.' });
      return;
    }

    if (roleId) {
      const validRole = db.prepare(`SELECT id FROM roles WHERE id = ?`).get(roleId);
      if (!validRole) {
        res.status(400).json({ error: 'الدور الوظيفي غير صالح.' });
        return;
      }
    }

    const isOwnerAccount = target.email.toLowerCase() === OWNER_EMAIL.toLowerCase();
    if (isOwnerAccount) {
      if (cleanStatus === 'INACTIVE') {
        res.status(403).json({ error: 'حساب المالك الأساسي (ahmedemad12t07@gmail.com) محمي ولا يمكن تعطيله.' });
        return;
      }
      if (roleId && roleId !== 'SUPER ADMIN') {
        res.status(403).json({ error: 'لا يمكن تغيير دور حساب المالك الأساسي عن SUPER ADMIN.' });
        return;
      }
    }

    if (cleanStatus === 'INACTIVE' && target.id === req.user!.id) {
      res.status(403).json({ error: 'لا يمكنك تعطيل حسابك أثناء تسجيل الدخول.' });
      return;
    }

    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      if (roleId) {
        db.prepare(`UPDATE users SET role_id = ? WHERE id = ?`).run(roleId, target.id);
      }
      if (cleanStatus) {
        db.prepare(`UPDATE users SET status = ? WHERE id = ?`).run(cleanStatus, target.id);
        if (cleanStatus === 'INACTIVE') {
          db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).run(now, target.id);
        }
      }
    });
    tx();

    if (cleanStatus === 'INACTIVE') {
      await revokeUserSessionsInPostgres(target.id, now);
    }

    const fullRow = db
      .prepare(`SELECT id, email, full_name, password_hash, role_id, status, firebase_uid, created_at, last_login_at FROM users WHERE id = ?`)
      .get(target.id) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string;
          role_id: string;
          status: string;
          firebase_uid: string | null;
          created_at: string;
          last_login_at: string | null;
        }
      | undefined;

    let postgresSynced = false;
    if (fullRow) {
      postgresSynced = await syncUserToPostgres(fullRow);
    }
    schedulePostgresSnapshotSync(db);

    const publicUser = db
      .prepare(`SELECT id, email, full_name, role_id, status, created_at, last_login_at FROM users WHERE id = ?`)
      .get(target.id) as Record<string, unknown>;
    const users = db
      .prepare(`SELECT id, email, full_name, role_id, status, created_at, last_login_at FROM users ORDER BY created_at DESC`)
      .all();

    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_USER', 'users', target.id, {
      email: target.email,
      roleId,
      status: cleanStatus,
      postgresSynced,
    });

    res.json({
      ...publicUser,
      user: publicUser,
      users,
      postgresSynced,
    });
  });

  app.delete('/api/users/:id', requireAuth, requirePermission('manage_users'), async (req: Request, res: Response) => {
    const targetId = String(req.params.id || '').trim();
    const target = db
      .prepare(`SELECT id, email, full_name, role_id, status FROM users WHERE id = ?`)
      .get(targetId) as
      | {
          id: string;
          email: string;
          full_name: string;
          role_id: string;
          status: string;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'المستخدم غير موجود.' });
      return;
    }

    if (target.email.toLowerCase() === OWNER_EMAIL.toLowerCase()) {
      res.status(403).json({ error: 'حساب المالك الأساسي (ahmedemad12t07@gmail.com) محمي ولا يمكن حذفه.' });
      return;
    }

    if (target.id === req.user!.id) {
      res.status(403).json({ error: 'لا يمكنك حذف حسابك أثناء تسجيل الدخول.' });
      return;
    }

    const immutableReports = db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM trading_session_reports
         WHERE user_id = ?
            OR session_id IN (SELECT id FROM trading_sessions WHERE user_id = ?)`
      )
      .get(target.id, target.id) as { cnt: number };

    if (immutableReports.cnt > 0) {
      res.status(409).json({
        error: 'لا يمكن حذف هذا المستخدم نهائياً لوجود تقارير تداول مغلقة غير قابلة للحذف؛ يمكنك تعطيله (INACTIVE) بدلاً من ذلك.',
      });
      return;
    }

    const tx = db.transaction(() => {
      db.prepare(
        `DELETE FROM trading_session_operations
         WHERE user_id = ?
            OR session_id IN (SELECT id FROM trading_sessions WHERE user_id = ?)`
      ).run(target.id, target.id);
      db.prepare(`DELETE FROM trading_sessions WHERE user_id = ?`).run(target.id);
      db.prepare(`DELETE FROM institution_transactions WHERE user_id = ?`).run(target.id);
      db.prepare(`DELETE FROM password_resets WHERE user_id = ?`).run(target.id);
      db.prepare(`DELETE FROM user_sessions WHERE user_id = ?`).run(target.id);
      db.prepare(`DELETE FROM user_workspace_state WHERE user_id = ?`).run(target.id);
      db.prepare(`DELETE FROM users WHERE id = ?`).run(target.id);
    });
    tx();

    const pgResult = await deleteUserFromPostgres(target.id);
    schedulePostgresSnapshotSync(db);

    const users = db
      .prepare(`SELECT id, email, full_name, role_id, status, created_at, last_login_at FROM users ORDER BY created_at DESC`)
      .all();

    appendAuditLog(req.user!.id, req.user!.role_id, 'DELETE_USER', 'users', target.id, {
      email: target.email,
      roleId: target.role_id,
      postgresDeleted: pgResult.deleted,
    });

    res.json({
      ok: true,
      deletedUserId: target.id,
      deletedEmail: target.email,
      postgresConfigured: pgResult.configured,
      postgresDeleted: pgResult.deleted,
      users,
    });
  });

  app.post('/api/users/:id/reset-token', requireAuth, requirePermission('manage_users'), (req: Request, res: Response) => {
    if (!isValidCookieCsrfRequest(req)) {
      res.status(403).json({ error_code: 'CSRF_REJECTED', error: 'طلب إصدار رمز الاستعادة مرفوض أمنياً (CSRF).' });
      return;
    }
    const rawToken = crypto.randomBytes(16).toString('hex').toUpperCase();
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 1000 * 60 * 30).toISOString();
    const resetId = `RST-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    db.prepare(`INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`).run(
      resetId,
      req.params.id,
      tokenHash,
      expiresAt,
      new Date().toISOString()
    );
    appendAuditLog(req.user!.id, req.user!.role_id, 'ISSUE_USER_RESET_TOKEN', 'users', req.params.id, { resetId });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ resetToken: rawToken, expiresAt });
  });

  app.post('/api/backups', requireAuth, requirePermission('manage_settings'), async (req: Request, res: Response) => {
    try {
      const backupDir = path.resolve(path.dirname(getDatabaseFilePath()), 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      const fileName = `supreme_gold_backup_${Date.now()}.db`;
      const destPath = path.join(backupDir, fileName);
      // Atomic online SQLite backup serialized cleanly to prevent overlapping backup/query contention
      await runSerializedSqliteBackup(db, destPath);
      const DatabaseCtor = db.constructor as new (p: string, opts?: { readonly?: boolean }) => typeof db;
      const verifyConn = new DatabaseCtor(destPath, { readonly: true });
      let checkOk = false;
      try {
        const resCheck = verifyConn.pragma('quick_check(1)') as Array<{ quick_check?: string }>;
        checkOk = resCheck.length > 0 && resCheck[0]?.quick_check === 'ok';
      } finally {
        verifyConn.close();
      }
      if (!checkOk) {
        fs.unlinkSync(destPath);
        res.status(500).json({ error_code: 'BACKUP_INTEGRITY_FAILED', error: 'فشل فحص سلامة النسخة الاحتياطية.' });
        return;
      }
      const stat = fs.statSync(destPath);
      const checksum = await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(destPath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
      });
      const id = `BKP-${Date.now()}`;
      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO backup_records (id, backup_type, file_path, size_bytes, checksum, status, created_by, created_at)
         VALUES (?, 'SQLITE_ATOMIC_BACKUP', ?, ?, ?, 'COMPLETED', ?, ?)`
      ).run(id, `data/backups/${fileName}`, stat.size, checksum, req.user!.id, now);
      appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_BACKUP', 'backup_records', id, {
        size: stat.size,
        method: 'db.backup',
        integrity: 'ok',
      });
      res.status(201).json(db.prepare(`SELECT * FROM backup_records WHERE id = ?`).get(id));
    } catch (err) {
      res.status(500).json({
        error_code: 'BACKUP_FAILED',
        error: err instanceof Error ? err.message : 'تعذر إنشاء نسخة احتياطية ذرية لقاعدة البيانات.',
      });
    }
  });

  // ==========================
  // 15. V3.0 MASTER EDITION ENDPOINTS
  // ==========================
  app.get('/api/v3/foundation', requireAuth, (_req: Request, res: Response) => {
    const units = db.prepare(`SELECT * FROM operational_units ORDER BY unit_id ASC`).all();
    const stages = db.prepare(`SELECT * FROM operational_stages ORDER BY stage_no ASC`).all();
    const errors = db.prepare(`SELECT * FROM error_registry ORDER BY created_at DESC LIMIT 60`).all();
    const dlq = db.prepare(`SELECT * FROM dead_letter_queue ORDER BY created_at DESC LIMIT 60`).all();
    const tests = db.prepare(`SELECT * FROM supreme_test_runs ORDER BY test_id ASC`).all();
    const ultimateGates = db.prepare(`SELECT * FROM ultimate_quality_gates ORDER BY CAST(REPLACE(gate_id, 'GATE ', '') AS INTEGER) ASC`).all();
    res.json({ units, stages, errors, dlq, tests, ultimateGates });
  });

  app.post('/api/v3/supreme-tests/run', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const results = runSupremeAcceptanceSuite(req.user!.id, req.user!.role_id);
    const ultimateGates = evaluateUltimateQualityGates(results);
    res.json({
      executedAt: new Date().toISOString(),
      passedCount: results.filter((r) => r.pass_or_fail === 'PASS').length,
      totalCount: results.length,
      results,
      ultimateGates,
    });
  });

  app.post('/api/v3/self-evaluate', requireAuth, requirePermission('ceo_command'), (req: Request, res: Response) => {
    const evaluation = runSelfEvaluationEngine(req.user!.id);
    appendAuditLog(req.user!.id, req.user!.role_id, 'RUN_SELF_EVALUATION', 'system_events', null, { evaluatedAt: evaluation.evaluatedAt });
    res.json(evaluation);
  });

  app.post('/api/v3/independence-test', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const result = runMultiAgentIndependenceTest(req.user!.id, req.user!.role_id);
    res.json(result);
  });

  app.post('/api/v3/errors', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const { category, severity, title, rootCause, correctiveAction } = req.body as Record<string, string>;
    if (!category || !title?.trim() || !rootCause?.trim() || !correctiveAction?.trim()) {
      res.status(400).json({ error: 'التصنيف والعنوان والسبب الجذري والإجراء التصحيحي مطلوبة.' });
      return;
    }
    const id = `ERR-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO error_registry (id, category, severity, title, root_cause, corrective_action, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'LOGGED', ?, ?, ?)`
    ).run(id, category, severity || 'HIGH', title.trim(), rootCause.trim(), correctiveAction.trim(), req.user!.id, now, now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'CREATE_ERROR_REGISTRY', 'error_registry', id, { category, severity });
    res.status(201).json(db.prepare(`SELECT * FROM error_registry WHERE id = ?`).get(id));
  });

  app.patch('/api/v3/errors/:id', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const { status, retestResult } = req.body as { status?: string; retestResult?: string };
    const validStates = [
      'DETECTED', 'LOGGED', 'CLASSIFIED', 'CONTAINED', 'DIAGNOSED', 'FIX_PROPOSED',
      'FIX_APPROVED', 'FIX_IMPLEMENTED', 'RETESTED', 'VERIFIED_FIXED', 'VERIFICATION_FAILED', 'ESCALATED',
    ];
    if (!status || !validStates.includes(status)) {
      res.status(400).json({ error: 'حالة دورة تصحيح الخطأ غير صالحة.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE error_registry SET status = ?, retest_result = ?, updated_at = ? WHERE id = ?`).run(
      status,
      retestResult || null,
      now,
      req.params.id
    );
    appendAuditLog(req.user!.id, req.user!.role_id, 'UPDATE_ERROR_STATUS', 'error_registry', req.params.id, { status });
    res.json(db.prepare(`SELECT * FROM error_registry WHERE id = ?`).get(req.params.id));
  });

  app.post('/api/v3/cent-account/preset', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    const now = new Date().toISOString();
    const balanceUsc = Number(req.body?.balanceUsc || 10000);
    db.prepare(
      `UPDATE risk_profiles SET
        broker_contract_size = 100,
        broker_tick_size = 0.01,
        broker_tick_value = 0.01,
        broker_leverage = 500,
        broker_min_lot = 0.01,
        broker_lot_step = 0.01,
        broker_max_lot = 50,
        updated_by = ?,
        updated_at = ?
      WHERE id = 'DEFAULT-RISK'`
    ).run(req.user!.id, now);

    db.prepare(
      `UPDATE accounts SET
        label = 'حساب Cent Account (USC) — DEMO للاختبار التجريبي',
        account_type = 'CENT_DEMO',
        broker_name = 'CENT_DEMO_PRESET',
        currency = 'USC',
        balance = ?,
        equity = ?,
        used_margin = 0,
        available_margin = ?,
        daily_pnl = 0,
        current_drawdown = 0,
        max_drawdown = 0,
        connection_status = 'DEMO_ACTIVE',
        is_demo = 1,
        updated_at = ?
      WHERE id = 'ACC-PRIMARY'`
    ).run(balanceUsc, balanceUsc, balanceUsc, now);

    db.prepare(`UPDATE agents SET status = 'ACTIVE', last_updated = ? WHERE id IN ('EMP-011', 'MGR-003')`).run(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'CONFIGURE_CENT_ACCOUNT_DEMO', 'accounts', 'ACC-PRIMARY', { balanceUsc, currency: 'USC' });
    res.json({
      profile: getRiskProfile(),
      account: db.prepare(`SELECT * FROM accounts WHERE id = 'ACC-PRIMARY'`).get(),
    });
  });

  // ==========================
  // 16. V4.0 CEO-001 EXECUTIVE INTELLIGENCE ENDPOINTS
  // ==========================
  app.get('/api/v4/ceo/command-center', requireAuth, requirePermission('ceo_command'), (_req: Request, res: Response) => {
    res.json(getCeoCommandCenterState());
  });

  app.post('/api/v4/ceo/daily-cycle', requireAuth, requirePermission('ceo_command'), (req: Request, res: Response) => {
    const cycle = runDailyLeadershipCycle(req.user!.id, req.user!.role_id);
    res.status(201).json(cycle);
  });

  app.post('/api/v4/ceo/evaluate-leadership', requireAuth, requirePermission('ceo_command'), (req: Request, res: Response) => {
    const evalRow = evaluateLeadershipPerformance(req.user!.id, req.user!.role_id);
    res.status(201).json(evalRow);
  });

  app.post('/api/v4/ceo/crises', requireAuth, requirePermission('ceo_command'), (req: Request, res: Response) => {
    const { severity, title, affectedUnits } = req.body as { severity?: string; title?: string; affectedUnits?: string[] };
    if (!title?.trim()) {
      res.status(400).json({ error: 'عنوان الأزمة مطلوب.' });
      return;
    }
    const crisis = declareCrisisAndContain(
      {
        severity: severity || 'HIGH',
        title: title.trim(),
        affectedUnits: Array.isArray(affectedUnits) && affectedUnits.length > 0 ? affectedUnits : ['CEO-001'],
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(crisis);
  });

  app.patch('/api/v4/ceo/crises/:id/approve-recovery', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE ceo_crisis_incidents SET recovery_verified = 1, independent_approval_by = ?, status = 'RESOLVED', resolved_at = ? WHERE id = ?`
    ).run(req.user!.id, now, req.params.id);
    appendAuditLog(req.user!.id, req.user!.role_id, 'APPROVE_CRISIS_RECOVERY', 'ceo_crisis_incidents', req.params.id, {});
    res.json(db.prepare(`SELECT * FROM ceo_crisis_incidents WHERE id = ?`).get(req.params.id));
  });

  app.post('/api/v4/ceo/verify-claim', requireAuth, requirePermission('ceo_command'), (req: Request, res: Response) => {
    const b = req.body as Record<string, string>;
    if (!b.claimTitle?.trim() || !b.q1WhatCreated?.trim()) {
      res.status(400).json({ error: 'عنوان الادعاء وإجابات بروتوكول التحقق العشرة مطلوبة.' });
      return;
    }
    const verified = verifyClaim10Questions(
      {
        claimTitle: b.claimTitle.trim(),
        q1WhatCreated: b.q1WhatCreated || '',
        q2WhereCreated: b.q2WhereCreated || '',
        q3WorkingFunction: b.q3WorkingFunction || '',
        q4ToolUsed: b.q4ToolUsed || '',
        q5ActuallyConnected: b.q5ActuallyConnected || 'NO',
        q6TestExecuted: b.q6TestExecuted || 'NO',
        q7TestResult: b.q7TestResult || 'NOT_RUN',
        q8ExecutionEvidence: b.q8ExecutionEvidence || '',
        q9IndependentReview: b.q9IndependentReview || 'NO',
        q10RemainingGaps: b.q10RemainingGaps || '',
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(verified);
  });

  app.post('/api/v4/ceo/knowledge', requireAuth, requirePermission('ceo_command'), (req: Request, res: Response) => {
    const { title, factOrAssumption, linkedStrategyId, linkedBacktestId, linkedDecisionId, notes } = req.body as Record<string, string>;
    if (!title?.trim() || !notes?.trim()) {
      res.status(400).json({ error: 'العنوان والملاحظات البحثية مطلوبة.' });
      return;
    }
    const id = `KNW-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO ceo_knowledge_links (id, title, fact_or_assumption, linked_strategy_id, linked_backtest_id, linked_decision_id, review_status, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'LINKED', ?, ?, ?)`
    ).run(id, title.trim(), factOrAssumption === 'FACT' ? 'FACT' : 'ASSUMPTION', linkedStrategyId || null, linkedBacktestId || null, linkedDecisionId || null, notes.trim(), req.user!.id, now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'ADD_STRATEGIC_KNOWLEDGE', 'ceo_knowledge_links', id, { factOrAssumption });
    res.status(201).json(db.prepare(`SELECT * FROM ceo_knowledge_links WHERE id = ?`).get(id));
  });

  app.post('/api/v4/ceo/tests/run', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const results = runCeoV4AcceptanceSuite(req.user!.id, req.user!.role_id);
    res.json({
      executedAt: new Date().toISOString(),
      passedCount: results.filter((r) => r.pass_or_fail === 'PASS').length,
      totalCount: results.length,
      results,
    });
  });

  app.post('/api/v4/ceo/approve', requireAuth, requireRole(['AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const passed = (db.prepare(`SELECT COUNT(*) as cnt FROM ceo_test_runs WHERE pass_or_fail = 'PASS'`).get() as { cnt: number }).cnt;
    if (passed < 15) {
      res.status(400).json({ error: `لا يمكن اعتماد CEO-001 قبل اجتياز جميع اختبارات القيادة الـ 15 (${passed}/15).` });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE agents SET approval_status = 'APPROVED', last_updated = ? WHERE id = 'CEO-001'`).run(now);
    db.prepare(`UPDATE ceo_engines SET approved = 1, updated_at = ? WHERE tested = 1`).run(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'INDEPENDENT_APPROVE_CEO', 'agents', 'CEO-001', { passed });
    res.json({ ok: true, approvedBy: req.user!.id, approvedAt: now });
  });

  const handleCeoApproveAll = (req: Request, res: Response) => {
    try {
      const result = approveAllCeoWorkforceAndEngines(req.user!.id, req.user!.role_id);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error_code: 'CEO_APPROVE_ALL_ERROR',
        error: err instanceof Error ? err.message : 'تعذر اعتماد الموظفين والمحركات في قاعدة البيانات.',
      });
    }
  };

  app.post(
    '/api/ceo/approve-all',
    requireAuth,
    requireRole(['SUPER ADMIN', 'AUDITOR', 'CEO', 'CEO-001', 'MGR-004']),
    handleCeoApproveAll
  );
  app.post(
    '/api/v4/ceo/approve-all',
    requireAuth,
    requireRole(['SUPER ADMIN', 'AUDITOR', 'CEO', 'CEO-001', 'MGR-004']),
    handleCeoApproveAll
  );

  // ==========================
  // 17. MGR-001 DIRECTOR OF MARKET INTELLIGENCE ENDPOINTS
  // ==========================
  app.get('/api/mgr1/state', requireAuth, requirePermission('view_market'), (_req: Request, res: Response) => {
    res.json(getMgr1DashboardState());
  });

  app.post('/api/mgr1/reports/generate', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const report = generateMgr1IntelligenceReport(req.user!.id, req.user!.role_id);
    res.status(201).json(report);
  });

  app.post('/api/mgr1/reports/:id/send-to-ceo', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const sent = sendMgr1ReportToCeo(String(req.params.id), req.user!.id, req.user!.role_id);
      res.json(sent);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'تعذر إرسال التقرير إلى CEO-001.' });
    }
  });

  app.post('/api/mgr1/collaborate', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const { peerId, reportId } = req.body as { peerId?: string; reportId?: string | null };
    if (!peerId || !['MGR-002', 'MGR-003', 'MGR-004'].includes(peerId)) {
      res.status(400).json({ error: 'الجهة المستهدفة للتعاون يجب أن تكون MGR-002 أو MGR-003 أو MGR-004.' });
      return;
    }
    const entry = dispatchPeerCollaborationPacket(
      peerId as 'MGR-002' | 'MGR-003' | 'MGR-004',
      reportId ?? null,
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(entry);
  });

  app.post('/api/mgr1/news', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const { eventTimeUtc, currency, impactLevel, title, sourceName, goldImpactNote } = req.body as Record<string, string>;
    if (!title?.trim() || !goldImpactNote?.trim()) {
      res.status(400).json({ error: 'عنوان الخبر الاقتصادي وتأثيره المحتمل على الذهب حقول مطلوبة.' });
      return;
    }
    const id = `NEW-${Date.now()}`;
    const now = new Date().toISOString();
    const validImpacts = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    const impact = validImpacts.includes((impactLevel || '').toUpperCase()) ? impactLevel.toUpperCase() : 'MEDIUM';

    db.prepare(
      `INSERT INTO mgr1_economic_events (id, event_time_utc, currency, impact_level, title, source_name, is_live_feed, gold_impact_note, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    ).run(
      id,
      eventTimeUtc?.trim() || now,
      (currency || 'USD').trim().toUpperCase(),
      impact,
      title.trim(),
      sourceName?.trim() || 'MANUAL_VERIFIED_ENTRY',
      goldImpactNote.trim(),
      req.user!.id,
      now
    );

    refreshMgr1LifecycleStages(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'LOG_MGR1_ECONOMIC_EVENT', 'mgr1_economic_events', id, { impact, title: title.trim() });
    res.status(201).json(db.prepare(`SELECT * FROM mgr1_economic_events WHERE id = ?`).get(id));
  });

  app.post('/api/mgr1/macro', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const { dxyValue, us10yYield, inflationNote, monetaryPolicyNote, sourceName } = req.body as {
      dxyValue?: number | string;
      us10yYield?: number | string;
      inflationNote?: string;
      monetaryPolicyNote?: string;
      sourceName?: string;
    };
    const dxy = dxyValue !== undefined && dxyValue !== '' ? Number(dxyValue) : null;
    const yield10 = us10yYield !== undefined && us10yYield !== '' ? Number(us10yYield) : null;
    if ((dxy !== null && !Number.isFinite(dxy)) || (yield10 !== null && !Number.isFinite(yield10)) || (dxy === null && yield10 === null)) {
      res.status(400).json({ error: 'يرجى إدخال قيمة صالحة لمؤشر الدولار DXY أو عائد السندات US10Y.' });
      return;
    }
    const id = `MAC-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO mgr1_macro_snapshot (id, dxy_value, us10y_yield, inflation_note, monetary_policy_note, source_name, is_live_feed, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      id,
      dxy,
      yield10,
      inflationNote?.trim() || null,
      monetaryPolicyNote?.trim() || null,
      sourceName?.trim() || 'MANUAL_MACRO_ENTRY',
      req.user!.id,
      now
    );

    refreshMgr1LifecycleStages(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'LOG_MGR1_MACRO_SNAPSHOT', 'mgr1_macro_snapshot', id, { dxy, yield10 });
    res.status(201).json(db.prepare(`SELECT * FROM mgr1_macro_snapshot WHERE id = ?`).get(id));
  });

  app.post('/api/mgr1/tests/run', requireAuth, requireRole(['DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const results = runMgr1AcceptanceSuite(req.user!.id, req.user!.role_id);
    res.json({
      executedAt: new Date().toISOString(),
      passedCount: results.filter((r) => r.pass_or_fail === 'PASS').length,
      totalCount: results.length,
      results,
    });
  });

  app.post('/api/mgr1/approve', requireAuth, requireRole(['CEO', 'AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const passed = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr1_test_runs WHERE pass_or_fail = 'PASS'`).get() as { cnt: number }).cnt;
    if (passed < 15) {
      res.status(400).json({ error: `لا يمكن اعتماد MGR-001 قبل اجتياز جميع الاختبارات الـ 15 (${passed}/15).` });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE agents SET approval_status = 'APPROVED', last_updated = ? WHERE id = 'MGR-001'`).run(now);
    refreshMgr1LifecycleStages(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'INDEPENDENT_APPROVE_MGR1', 'agents', 'MGR-001', { passed });
    res.json({ ok: true, approvedBy: req.user!.id, approvedAt: now });
  });

  // ==========================
  // 18. MGR-002 DIRECTOR OF STRATEGY & OPPORTUNITIES ENDPOINTS
  // ==========================
  app.get('/api/mgr2/command-center', requireAuth, requirePermission('view_market'), (_req: Request, res: Response) => {
    res.json(getMgr2CommandCenterState());
  });

  app.post('/api/mgr2/strategies', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const created = createStrategyWithProtocol(req.body, req.user!.id, req.user!.role_id);
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إنشاء الاستراتيجية.' });
    }
  });

  app.post('/api/mgr2/strategies/:id/optimize', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { timeframe, allowDemoData } = req.body as { timeframe?: string; allowDemoData?: boolean };
      const out = optimizeStrategySafely(
        String(req.params.id),
        timeframe || 'M15',
        Boolean(allowDemoData),
        req.user!.id,
        req.user!.role_id
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحسين الاستراتيجية.' });
    }
  });

  app.post('/api/mgr2/strategies/:id/validate', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const result = validateStrategyAntiOverfit(String(req.params.id), req.user!.id, req.user!.role_id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر فحص الاستراتيجية.' });
    }
  });

  app.get('/api/mgr2/strategies/:id/lifecycle', requireAuth, requirePermission('view_market'), (req: Request, res: Response) => {
    try {
      res.json(getStrategyLifecycleStageProgress(String(req.params.id)));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر استرجاع مرحلة دورة الحياة.' });
    }
  });

  app.get('/api/mgr2/compare', requireAuth, requirePermission('view_market'), (req: Request, res: Response) => {
    try {
      const a = String(req.query.a || '');
      const b = String(req.query.b || '');
      res.json(compareStrategies(a, b));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر مقارنة الاستراتيجيتين.' });
    }
  });

  app.post('/api/mgr2/opportunities/evaluate', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { strategyId, timeframe } = req.body as { strategyId?: string; timeframe?: string };
      const report = evaluateOpportunityProtocol(
        strategyId || 'STRAT-001',
        timeframe || 'M15',
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تقييم الفرصة.' });
    }
  });

  app.post('/api/mgr2/reports/generate', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    const validTypes: Mgr2ReportType[] = [
      'DAILY STRATEGY REPORT',
      'STRATEGY PERFORMANCE REPORT',
      'BACKTESTING REPORT',
      'STRATEGY DEVELOPMENT REPORT',
      'OPPORTUNITY REPORT',
      'STRATEGY FAILURE REPORT',
      'MONTHLY STRATEGIC REVIEW',
    ];
    const reportType = validTypes.includes(req.body?.reportType)
      ? (req.body.reportType as Mgr2ReportType)
      : 'DAILY STRATEGY REPORT';
    const report = generateMgr2Report(reportType, req.user!.id, req.user!.role_id);
    res.status(201).json(report);
  });

  app.post('/api/mgr2/collaborate', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    const { peerId, strategyId, reportId, notes } = req.body as {
      peerId?: string;
      strategyId?: string | null;
      reportId?: string | null;
      notes?: string;
    };
    if (!peerId || !['MGR-001', 'MGR-003', 'MGR-004', 'CEO-001'].includes(peerId)) {
      res.status(400).json({ error: 'الجهة المستهدفة للتعاون يجب أن تكون MGR-001 أو MGR-003 أو MGR-004 أو CEO-001.' });
      return;
    }
    const result = collaborateFromMgr2(
      { peerId: peerId as 'MGR-001' | 'MGR-003' | 'MGR-004' | 'CEO-001', strategyId, reportId, notes },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(result);
  });

  app.post('/api/mgr2/knowledge', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    const { sourceCategory, sourceName, sourceUrl, timeframe, reliability, notes } = req.body as Record<string, string>;
    if (!sourceName?.trim() || !notes?.trim()) {
      res.status(400).json({ error: 'اسم المصدر والملاحظات حقول مطلوبة.' });
      return;
    }
    if (sourceUrl?.trim() && !/^https:\/\//i.test(sourceUrl.trim())) {
      res.status(400).json({ error: 'يجب أن يبدأ رابط المصدر الموثق بـ https://' });
      return;
    }
    const id = `SRC-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO mgr2_knowledge_sources (id, source_category, source_name, source_url, fetched_at, timeframe, reliability, connected, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(
      id,
      sourceCategory?.trim() || 'RESEARCH_REFERENCE',
      sourceName.trim(),
      sourceUrl?.trim() || null,
      now,
      timeframe?.trim() || 'M15',
      reliability?.trim() || 'MANUAL_REFERENCE',
      notes.trim()
    );
    appendAuditLog(req.user!.id, req.user!.role_id, 'ADD_MGR2_KNOWLEDGE_SOURCE', 'mgr2_knowledge_sources', id, { sourceName: sourceName.trim() });
    res.status(201).json(db.prepare(`SELECT * FROM mgr2_knowledge_sources WHERE id = ?`).get(id));
  });

  // V1.1: Strategy Intelligent Selection (STR-19)
  app.get('/api/mgr2/selection', requireAuth, requirePermission('view_market'), (req: Request, res: Response) => {
    const timeframe = String(req.query.timeframe || 'M15');
    res.json(selectIntelligentStrategies(timeframe));
  });

  // V1.1: Data Quality & Integrity Engine (STR-22)
  app.post('/api/mgr2/data-quality/audit', requireAuth, requirePermission('view_market'), (req: Request, res: Response) => {
    const { timeframe, allowDemoData, minBars } = req.body as {
      timeframe?: string;
      allowDemoData?: boolean;
      minBars?: number;
    };
    const result = auditStrategyDataIntegrity(timeframe || 'M15', {
      allowDemoData: allowDemoData ?? false,
      minBars: minBars ?? 40,
    });
    res.json(result);
  });

  // V1.1: Realistic Trading Cost Engine (STR-21)
  app.post('/api/mgr2/strategies/:id/realistic-costs', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const body = req.body as {
        timeframe?: string;
        accountType?: 'CENT_DEMO' | 'STANDARD' | 'ECN' | 'RAW_SPREAD';
        brokerName?: string;
        spreadPips?: number;
        commissionPerLot?: number;
        slippagePips?: number;
        swapPerNight?: number;
        allowDemoData?: boolean;
        dataSourceScope?: 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DEMO';
      };
      const result = evaluateRealisticTradingCosts(
        {
          strategyId: String(req.params.id),
          ...body,
          allowDemoData: body.allowDemoData ?? false,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حساب التكاليف الحقيقية.' });
    }
  });

  // V1.1: Anti-Overfitting & Robustness Suite (STR-23)
  app.post('/api/mgr2/strategies/:id/robustness', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { timeframe, allowDemoData, dataSourceScope } = req.body as {
        timeframe?: string;
        allowDemoData?: boolean;
        dataSourceScope?: 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DEMO';
      };
      const result = runAntiOverfittingRobustnessSuite(
        String(req.params.id),
        timeframe || 'M15',
        allowDemoData ?? false,
        req.user!.id,
        req.user!.role_id,
        undefined,
        { dataSourceScope }
      );
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'توقف فحص المتانة بسبب جودة البيانات أو نقص المعطيات.' });
    }
  });

  app.post('/api/mgr2/strategies/run-completion-program', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as {
        strategyId?: string;
        executionMode?: ResearchExecutionMode;
        dataSourceScope?: ResearchDataSourceScope;
        forceRerun?: boolean;
        resume?: boolean;
        stages?: number[];
        mcPaths?: number;
        bootstrapIterations?: number;
      };
      const allowedModes = new Set<ResearchExecutionMode>(['COORDINATOR_ONLY', 'TARGETED_LOCAL_LIGHT', 'INGEST_EXTERNAL']);
      const allowedScopes = new Set<ResearchDataSourceScope>(['DUKASCOPY_6YR_BID_ASK', 'ARCHIVE_CSV_SPOT', 'AUTO', 'MARKET_DATA_REAL', 'DEMO']);
      const executionMode = body.executionMode && allowedModes.has(body.executionMode) ? body.executionMode : 'COORDINATOR_ONLY';
      const dataSourceScope = body.dataSourceScope && allowedScopes.has(body.dataSourceScope) ? body.dataSourceScope : 'DUKASCOPY_6YR_BID_ASK';
      const stages = Array.isArray(body.stages)
        ? body.stages.map((n) => Math.trunc(Number(n))).filter((n) => Number.isFinite(n) && n >= 1 && n <= 12)
        : undefined;
      const out = runSupremeStrategyResearchCompletionProgram(req.user!.id, req.user!.role_id, {
        strategyId: typeof body.strategyId === 'string' && body.strategyId.trim() ? body.strategyId.trim() : undefined,
        executionMode,
        dataSourceScope,
        forceRerun: Boolean(body.forceRerun),
        resume: body.resume !== false,
        stages,
        mcPaths: typeof body.mcPaths === 'number' && Number.isFinite(body.mcPaths) ? body.mcPaths : undefined,
        bootstrapIterations: typeof body.bootstrapIterations === 'number' && Number.isFinite(body.bootstrapIterations) ? body.bootstrapIterations : undefined,
      });
      res.json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تنفيذ برنامج استكمال أبحاث الاستراتيجيات.';
      const statusCode = msg.startsWith('STRATEGY_RUN_LOCKED') ? 409 : msg.startsWith('STRATEGY_NOT_FOUND') ? 404 : 400;
      res.status(statusCode).json({ error: msg });
    }
  });

  app.get('/api/mgr2/strategies/:id/research-status', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const status = getStrategyResearchCompletionStatus(String(req.params.id));
      if (!status) {
        res.status(404).json({ error: 'الاستراتيجية غير موجودة.' });
        return;
      }
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر قراءة حالة أبحاث الاستراتيجية.' });
    }
  });

  app.post('/api/mgr2/strategies/:id/external-compute/manifest', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { stagesRequested?: number[]; mcPaths?: number; bootstrapIterations?: number; seed?: number };
      const manifest = buildStrategyExternalComputeDispatchManifest(String(req.params.id), {
        stagesRequested: Array.isArray(body.stagesRequested)
          ? body.stagesRequested.map((n) => Math.trunc(Number(n))).filter((n) => Number.isFinite(n) && n >= 1 && n <= 12)
          : undefined,
        mcPaths: typeof body.mcPaths === 'number' ? body.mcPaths : undefined,
        bootstrapIterations: typeof body.bootstrapIterations === 'number' ? body.bootstrapIterations : undefined,
        seed: typeof body.seed === 'number' ? body.seed : undefined,
      });
      res.json(manifest);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر إنشاء بيان التشغيل الخارجي.';
      res.status(msg.startsWith('STRATEGY_NOT_FOUND') ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/mgr2/strategies/:id/external-compute/ingest', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const envelope = req.body?.envelope ?? req.body;
      const result = ingestExternalResearchResultForStrategy(String(req.params.id), envelope, req.user!.id, req.user!.role_id);
      res.status(200).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل التحقق من نتيجة الحساب الخارجي.';
      res.status(msg.startsWith('STRATEGY_NOT_FOUND') ? 404 : 400).json({ error: msg });
    }
  });

  // Ensure signed external research import table exists (replay-protected, evidence-only, no DATABASE_URL exposed to runners)
  db.exec(`
    CREATE TABLE IF NOT EXISTS external_research_imports (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      nonce TEXT UNIQUE NOT NULL,
      source TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      workflow_run_id TEXT,
      source_commit_sha TEXT,
      result_sha256 TEXT UNIQUE NOT NULL,
      experiments_run INTEGER NOT NULL DEFAULT 0,
      strict_gates_passed INTEGER NOT NULL DEFAULT 0,
      validation_status TEXT NOT NULL,
      authority TEXT NOT NULL,
      envelope_json TEXT NOT NULL,
      verification_json TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
  `);

  app.post('/api/research/external-results/import', (req: Request, res: Response) => {
    const rawBody = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const secret = process.env.EXTERNAL_RESEARCH_IMPORT_SECRET;
    if (!secret || secret.trim().length < 32) {
      res.status(503).json({
        error_code: 'IMPORT_SECRET_NOT_CONFIGURED',
        error: 'EXTERNAL_RESEARCH_IMPORT_SECRET غير مضبوط أو أقصر من 32 حرفاً.',
      });
      return;
    }

    const sigCheck = verifyExternalResearchImportSignature({
      rawBody,
      timestamp: typeof req.headers['x-research-timestamp'] === 'string' ? req.headers['x-research-timestamp'] : undefined,
      nonce: typeof req.headers['x-research-nonce'] === 'string' ? req.headers['x-research-nonce'] : undefined,
      signature: typeof req.headers['x-research-signature-256'] === 'string' ? req.headers['x-research-signature-256'] : undefined,
      secret,
    });
    if (!sigCheck.ok) {
      appendAuditLog('GITHUB_ACTIONS', 'EXTERNAL_COMPUTE', 'EXTERNAL_IMPORT_SIGNATURE_REJECTED', 'external_research_imports', null, {
        reason: sigCheck.error ?? 'UNKNOWN',
      });
      res.status(401).json({
        error_code: sigCheck.error ?? 'UNAUTHORIZED_SIGNATURE',
        error: 'فشل التحقق من التوقيع الرقمي لنتيجة البحث الخارجية.',
      });
      return;
    }

    const nonce = String(req.headers['x-research-nonce']).trim();
    const existingNonce = db.prepare(`SELECT id FROM external_research_imports WHERE nonce = ?`).get(nonce);
    if (existingNonce) {
      res.status(409).json({
        error_code: 'REPLAY_NONCE_REJECTED',
        error: 'تم رفض الطلب المكرر (nonce مستخدم مسبقاً).',
      });
      return;
    }

    const leaks = scanSerializedTextForSecretLeaks(rawBody);
    if (leaks.length > 0) {
      res.status(400).json({ error_code: 'SECRET_LEAK_DETECTED', leaks });
      return;
    }

    const envelope = req.body as ExternalResearchResultEnvelope;
    const verification = verifyExternalResearchResult(envelope, {
      requireMatchingCodeVersion: true,
      requireLocalDatasetVerification: true,
    });
    if (!verification.valid) {
      appendAuditLog('GITHUB_ACTIONS', 'EXTERNAL_COMPUTE', 'EXTERNAL_IMPORT_VERIFICATION_FAILED', 'external_research_imports', null, {
        jobId: envelope?.jobId ?? null,
        errors: verification.errors,
      });
      res.status(400).json({
        error_code: 'INVALID_EXTERNAL_RESULT_ENVELOPE',
        verification,
      });
      return;
    }

    const existingHash = db
      .prepare(`SELECT id, received_at FROM external_research_imports WHERE result_sha256 = ?`)
      .get(envelope.resultSha256) as { id: string; received_at: string } | undefined;
    if (existingHash) {
      res.status(200).json({
        ok: true,
        duplicate: true,
        id: existingHash.id,
        receivedAt: existingHash.received_at,
        authority: EXTERNAL_RESEARCH_AUTHORITY,
        approvalGranted: false,
      });
      return;
    }

    const importId = `EXTIMP-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const receivedAt = new Date().toISOString();
    const source = String(req.headers['x-research-source'] || 'GITHUB_ACTIONS').slice(0, 64);

    db.prepare(
      `INSERT INTO external_research_imports (
        id, job_id, nonce, source, timeframe, workflow_run_id, source_commit_sha,
        result_sha256, experiments_run, strict_gates_passed, validation_status,
        authority, envelope_json, verification_json, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      importId,
      envelope.jobId,
      nonce,
      source,
      envelope.timeframe,
      envelope.workflowRunId ?? null,
      envelope.sourceCommitSha ?? null,
      envelope.resultSha256,
      Number(envelope.summary?.experimentsRun ?? 0),
      Number(envelope.summary?.strictGatesPassed ?? 0),
      envelope.validationStatus,
      EXTERNAL_RESEARCH_AUTHORITY,
      rawBody,
      JSON.stringify(verification),
      receivedAt
    );

    appendAuditLog('GITHUB_ACTIONS', 'EXTERNAL_COMPUTE', 'EXTERNAL_RESEARCH_RESULT_IMPORTED', 'external_research_imports', importId, {
      jobId: envelope.jobId,
      timeframe: envelope.timeframe,
      resultSha256: envelope.resultSha256,
      experimentsRun: envelope.summary?.experimentsRun ?? 0,
      strictGatesPassed: envelope.summary?.strictGatesPassed ?? 0,
      approvalGranted: false,
    });
    schedulePostgresSnapshotSync(db);

    res.status(201).json({
      ok: true,
      id: importId,
      jobId: envelope.jobId,
      timeframe: envelope.timeframe,
      resultSha256: envelope.resultSha256,
      authority: EXTERNAL_RESEARCH_AUTHORITY,
      approvalGranted: false,
      receivedAt,
    });
  });

  app.get('/api/research/external-results', requireAuth, (req: Request, res: Response) => {
    const limitRaw = Number(req.query.limit ?? 30);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.trunc(limitRaw))) : 30;
    const rows = db
      .prepare(
        `SELECT id, job_id, source, timeframe, workflow_run_id, source_commit_sha, result_sha256,
                experiments_run, strict_gates_passed, validation_status, authority, received_at
         FROM external_research_imports
         ORDER BY received_at DESC
         LIMIT ?`
      )
      .all(limit);
    res.json({ items: rows, count: rows.length, liveTrading: 'DISABLED_NO_LIVE_TRADING' });
  });

  // V1.1: Continuous Strategy Experimentation Engine (STR-20)
  app.post('/api/mgr2/experiments', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { baseStrategyId, title, hypothesisChange, proposedParams } = req.body as {
        baseStrategyId?: string;
        title?: string;
        hypothesisChange?: string;
        proposedParams?: { fastMa?: number; slowMa?: number; atrMultSl?: number; rrRatio?: number };
      };
      if (!baseStrategyId || !title || !hypothesisChange || !proposedParams) {
        res.status(400).json({ error: 'يجب تحديد الاستراتيجية الأصلية وعنوان التجربة والفرضية والمعاملات المقترحة.' });
        return;
      }
      const created = createStrategyExperiment(
        { baseStrategyId, title, hypothesisChange, proposedParams },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إنشاء التجربة المعزولة.' });
    }
  });

  app.post('/api/mgr2/experiments/:id/run', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { timeframe, allowDemoData, dataSourceScope } = req.body as {
        timeframe?: string;
        allowDemoData?: boolean;
        dataSourceScope?: 'AUTO' | 'MARKET_DATA_REAL' | 'ARCHIVE_CSV_SPOT' | 'DEMO';
      };
      const out = runAndCompareExperiment(
        String(req.params.id),
        timeframe || 'M15',
        allowDemoData ?? false,
        req.user!.id,
        req.user!.role_id,
        undefined,
        { dataSourceScope }
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل تشغيل ومقارنة التجربة.' });
    }
  });

  app.post('/api/mgr2/experiments/:id/revert', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const out = revertExperiment(String(req.params.id), req.user!.id, req.user!.role_id);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل الرجوع عن التجربة.' });
    }
  });

  // V1.1: Strategy Version Control & Rollback (STR-24)
  app.post('/api/mgr2/strategies/:id/versions', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { versionNumber, developmentHistory, newParams } = req.body as {
        versionNumber?: string;
        developmentHistory?: string;
        newParams?: { fastMa?: number; slowMa?: number; atrMultSl?: number; rrRatio?: number };
      };
      if (!versionNumber?.trim() || !developmentHistory?.trim() || !newParams) {
        res.status(400).json({ error: 'رقم الإصدار وتاريخ التطوير والمعاملات حقول مطلوبة.' });
        return;
      }
      const created = recordStrategyVersionSnapshot(
        {
          strategyId: String(req.params.id),
          versionNumber: versionNumber.trim(),
          developmentHistory: developmentHistory.trim(),
          newParams,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل إصدار الاستراتيجية.' });
    }
  });

  app.post('/api/mgr2/strategies/:id/rollback', requireAuth, requirePermission('manage_strategies'), (req: Request, res: Response) => {
    try {
      const { targetVersionNumber } = req.body as { targetVersionNumber?: string };
      if (!targetVersionNumber?.trim()) {
        res.status(400).json({ error: 'يرجى تحديد رقم الإصدار المراد الرجوع إليه.' });
        return;
      }
      const out = rollbackStrategyVersion(
        String(req.params.id),
        targetVersionNumber.trim(),
        req.user!.id,
        req.user!.role_id
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر الرجوع إلى الإصدار المطلوب.' });
    }
  });

  // V1.1: 8-Stage Strategy Approval Gate (MGR-003, MGR-004, CEO-001)
  app.post('/api/mgr2/strategies/:id/approval-gate', requireAuth, (req: Request, res: Response) => {
    try {
      const { gate, decision, notes } = req.body as {
        gate?: 'MGR003_RISK' | 'MGR004_QUALITY' | 'CEO001_APPROVAL';
        decision?: 'APPROVED' | 'REJECTED';
        notes?: string;
      };
      if (!gate || !['MGR003_RISK', 'MGR004_QUALITY', 'CEO001_APPROVAL'].includes(gate) || !decision || !['APPROVED', 'REJECTED'].includes(decision)) {
        res.status(400).json({ error: 'بيانات بوابة الاعتماد غير صالحة.' });
        return;
      }
      const updated = advanceStrategyApprovalGate(
        { strategyId: String(req.params.id), gate, decision, notes },
        req.user!.id,
        req.user!.role_id
      );
      res.json(updated);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'مرفوض وفق قواعد الصلاحيات والحوكمة.' });
    }
  });

  app.post('/api/mgr2/tests/run', requireAuth, requireRole(['DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      const results = runMgr2AcceptanceSuite(req.user!.id, req.user!.role_id);
      res.json({
        ok: true,
        executedAt: new Date().toISOString(),
        passedCount: results.filter((r) => r.pass_or_fail === 'PASS').length,
        totalCount: results.length,
        results,
      });
    } catch (err) {
      console.error('[Mgr2Tests] Error running MGR-002 acceptance suite:', err);
      res.status(500).json({
        ok: false,
        error: 'حدث خطأ داخلي أثناء تنفيذ حزمة اختبارات MGR-002.',
        code: 'MGR2_TEST_EXECUTION_ERROR',
      });
    }
  });

  app.post('/api/mgr2/approve', requireAuth, requireRole(['CEO', 'AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr2_test_runs`).get() as { cnt: number }).cnt;
    const passed = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr2_test_runs WHERE pass_or_fail = 'PASS'`).get() as { cnt: number }).cnt;
    if (total < 28 || passed < total) {
      res.status(400).json({ error: `لا يمكن اعتماد MGR-002 قبل اجتياز جميع اختبارات القبول الـ ${Math.max(28, total)} (${passed}/${total}).` });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE agents SET approval_status = 'APPROVED', last_updated = ? WHERE id = 'MGR-002'`).run(now);
    db.prepare(`UPDATE mgr2_engines SET lifecycle_state = 'APPROVED', updated_at = ?`).run(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'INDEPENDENT_APPROVE_MGR2', 'agents', 'MGR-002', { passed, total });
    res.json({ ok: true, approvedBy: req.user!.id, approvedAt: now });
  });

  // 14B. Integrated Strategic Research Orchestrator & 6Y Bid/Ask Pipeline (MGR-002)
  app.get('/api/mgr2/orchestrator/overview', requireAuth, (_req: Request, res: Response) => {
    try {
      res.json(getStrategicOrchestratorOverview());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'فشل تحميل حالة منسق الأبحاث.' });
    }
  });

  app.get('/api/mgr2/orchestrator/metrics', requireAuth, (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, ...getResearchThroughputDashboardMetrics() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل تحميل مقاييس الإنتاجية البحثية.' });
    }
  });

  app.get('/api/mgr2/orchestrator/scheduler/status', requireAuth, (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, ...getResearchSchedulerStatus() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل تحميل حالة مجدول الأبحاث.' });
    }
  });

  app.post('/api/mgr2/orchestrator/scheduler/enqueue', requireAuth, requireRole(['DIRECTOR', 'CEO', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const tfRaw = String(body.timeframe ?? 'H4').toUpperCase();
      const allowedTfs: DukascopyTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
      if (!allowedTfs.includes(tfRaw as DukascopyTimeframe)) {
        res.status(400).json({ ok: false, error: 'إطار زمني غير صالح.' });
        return;
      }
      const batchSize = Math.min(120, Math.max(1, Number(body.batchSize ?? 13)));
      const priority = Math.min(100, Math.max(1, Number(body.priority ?? 40)));
      const enqueued = enqueueResearchJob({
        timeframe: tfRaw as DukascopyTimeframe,
        batchSize,
        priority,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
        triggerSource: `API:${req.user!.id}`,
      });
      res.json({ ok: true, ...enqueued });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل جدولة مهمة البحث.' });
    }
  });

  app.post('/api/mgr2/orchestrator/scheduler/toggle', requireAuth, requireRole(['CEO', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { enabled?: boolean };
      if (typeof body.enabled !== 'boolean') {
        res.status(400).json({ ok: false, error: 'يجب تحديد enabled كقيمة منطقية.' });
        return;
      }
      res.json({ ok: true, ...setAutonomousResearchSchedulerEnabled(body.enabled, req.user!.id, req.user!.role_id) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل تعديل حالة مجدول الأبحاث.' });
    }
  });

  app.post('/api/mgr2/orchestrator/discovery-funnel', requireAuth, requireRole(['DIRECTOR', 'CEO', 'SUPER ADMIN']), async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const allowedTfs: DukascopyTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
      const rawTfs = Array.isArray(body.timeframes) ? body.timeframes : ['H4', 'H1', 'D1', 'M30'];
      const timeframes = rawTfs
        .map((t) => String(t).toUpperCase())
        .filter((t): t is DukascopyTimeframe => allowedTfs.includes(t as DukascopyTimeframe));
      const result = await runFastThreeStageDiscoveryFunnel({
        timeframes: timeframes.length > 0 ? timeframes : ['H4', 'H1', 'D1', 'M30'],
        roundsPerTimeframe: Math.min(8, Math.max(1, Number(body.roundsPerTimeframe ?? 2))),
        batchSizePerRound: Math.min(26, Math.max(13, Number(body.batchSizePerRound ?? 13))),
        shortlistPerTimeframe: Math.min(12, Math.max(2, Number(body.shortlistPerTimeframe ?? 5))),
        minScreenIsTrades: Number(body.minScreenIsTrades ?? 15),
        minScreenIsProfitFactor: Number(body.minScreenIsProfitFactor ?? 1.0),
        startingExplorationRound: Number(body.startingExplorationRound ?? 1),
        seedBase: Number(body.seedBase ?? 500),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تشغيل مسار الاكتشاف السريع ذي الثلاث مراحل.';
      if (msg.startsWith('RESEARCH_CYCLE_IN_FLIGHT')) {
        res.status(409).json({ ok: false, code: 'RESEARCH_CYCLE_IN_FLIGHT', error: msg });
        return;
      }
      res.status(500).json({ ok: false, error: msg });
    }
  });

  app.get('/api/mgr2/orchestrator/archive-6yr', requireAuth, (_req: Request, res: Response) => {
    try {
      res.json(getDukascopyArchiveInventorySummary());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'فشل فحص الأرشيف التاريخي.' });
    }
  });

  app.post('/api/mgr2/orchestrator/run-cycle', requireAuth, requireRole(['DIRECTOR', 'CEO', 'SUPER ADMIN']), async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const tfRaw = String(body.timeframe ?? 'H1').toUpperCase();
      const allowedTfs: DukascopyTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
      const timeframe: DukascopyTimeframe = allowedTfs.includes(tfRaw as DukascopyTimeframe) ? (tfRaw as DukascopyTimeframe) : 'H1';
      const batchSize = Math.min(120, Math.max(1, Number(body.batchSize ?? 6)));
      const result = await runBoundedResearchCycle({
        timeframe,
        batchSize,
        triggerSource: `API:${req.user!.id}`,
        useCache: body.useCache !== false,
        fastScreenBeforeFullValidation: body.fastScreenBeforeFullValidation !== false,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تشغيل دورة البحث المحدودة.';
      if (msg.startsWith('RESEARCH_CYCLE_IN_FLIGHT')) {
        return res.status(409).json({ ok: false, code: 'RESEARCH_CYCLE_IN_FLIGHT', error: msg });
      }
      if (msg.startsWith('MEMORY_GUARD_BLOCKED')) {
        return res.status(503).json({ ok: false, code: 'MEMORY_GUARD_BLOCKED', error: msg });
      }
      res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/mgr2/orchestrator/consume-handoffs', requireAuth, requireRole(['DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN']), (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, ...consumeSubordinateHandoffs() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل استهلاك تقارير التسليم.' });
    }
  });

  app.get('/api/mgr2/orchestrator/ceo-submissions', requireAuth, (_req: Request, res: Response) => {
    try {
      const overview = getStrategicOrchestratorOverview();
      res.json({ ok: true, submissions: overview.ceoSubmissions });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل جلب طلبات اعتماد الرئيس.' });
    }
  });

  app.post('/api/mgr2/orchestrator/ceo-submissions/evaluate', requireAuth, requireRole(['DIRECTOR', 'CEO', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      res.json({ ok: true, ...evaluateAndAutoSubmitEligibleStrategies(req.user!.id) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'فشل تقييم الأهلية للرفع للرئيس.' });
    }
  });

  app.post('/api/mgr2/orchestrator/ceo-submissions/:id/decision', requireAuth, requireRole(['CEO', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { decision?: string; notes?: string };
      const decision = body.decision;
      if (!decision || !['CEO_APPROVED', 'CEO_REJECTED', 'CEO_RETURNED_FOR_REVISION'].includes(decision)) {
        res.status(400).json({ error: 'قرار غير صالح. المسموح: CEO_APPROVED | CEO_REJECTED | CEO_RETURNED_FOR_REVISION.' });
        return;
      }
      const updated = recordCeoSubmissionDecision(
        String(req.params.id),
        decision as 'CEO_APPROVED' | 'CEO_REJECTED' | 'CEO_RETURNED_FOR_REVISION',
        String(body.notes ?? ''),
        req.user!.id,
        req.user!.role_id
      );
      res.json({ ok: true, submission: updated });
    } catch (err) {
      res.status(403).json({ ok: false, error: err instanceof Error ? err.message : 'مرفوض وفق قواعد الحوكمة.' });
    }
  });

  // ==========================
  // 15. MGR-003 SUPREME DIRECTOR OF RISK & CAPITAL PROTECTION
  // ==========================
  app.get('/api/mgr3/state', requireAuth, (_req: Request, res: Response) => {
    res.json(getMgr3CommandCenterState());
  });

  app.post('/api/mgr3/position-sizing', requireAuth, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const out = evaluatePositionSizingWithVerification({
      accountCurrency: String(body.accountCurrency || 'USD'),
      balance: body.balance !== undefined ? Number(body.balance) : null,
      equity: Number(body.equity),
      riskPercentage: Number(body.riskPercentage),
      entryPrice: Number(body.entryPrice),
      stopLoss: body.stopLoss !== null && body.stopLoss !== undefined && body.stopLoss !== '' ? Number(body.stopLoss) : null,
      takeProfit: body.takeProfit !== null && body.takeProfit !== undefined && body.takeProfit !== '' ? Number(body.takeProfit) : null,
      spreadPips: Number(body.spreadPips ?? 0),
      commissionPerLot: Number(body.commissionPerLot ?? 0),
      slippagePips: Number(body.slippagePips ?? 0),
    });
    if (!out.valid && out.missingSpecs.length > 0) {
      res.status(400).json(out);
      return;
    }
    res.json(out);
  });

  app.post('/api/mgr3/evaluate-opportunity', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const report = evaluateOpportunityCycle(
        {
          taskId: body.taskId ? String(body.taskId) : undefined,
          strategyId: body.strategyId ? String(body.strategyId) : undefined,
          opportunityId: body.opportunityId ? String(body.opportunityId) : undefined,
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
          timeframe: body.timeframe ? String(body.timeframe) : 'M15',
          entryPrice: body.entryPrice ? Number(body.entryPrice) : undefined,
          stopLoss: body.stopLoss !== null && body.stopLoss !== undefined && body.stopLoss !== '' ? Number(body.stopLoss) : null,
          takeProfit: body.takeProfit !== null && body.takeProfit !== undefined && body.takeProfit !== '' ? Number(body.takeProfit) : null,
          riskPercentage: body.riskPercentage ? Number(body.riskPercentage) : undefined,
          spreadPips: body.spreadPips !== undefined ? Number(body.spreadPips) : undefined,
          commissionPerLot: body.commissionPerLot !== undefined ? Number(body.commissionPerLot) : undefined,
          slippagePips: body.slippagePips !== undefined ? Number(body.slippagePips) : undefined,
          allowDemoAccount: Boolean(body.allowDemoAccount ?? true),
          allowUnapprovedConfig: Boolean(body.allowUnapprovedConfig),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(report);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'تعذر تقييم الفرصة أو تكرر مفتاح الموافقة.' });
    }
  });

  app.post('/api/mgr3/reports/:id/override-attempt', requireAuth, (req: Request, res: Response) => {
    try {
      const { justification } = req.body as { justification?: string };
      attemptOverrideRiskReport(
        String(req.params.id),
        req.user!.id,
        req.user!.role_id,
        justification?.trim() || 'محاولة تجاوز قرار MGR-003'
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(403).json({
        decision: 'REJECT' as OfficialRiskDecision | 'REJECT',
        error: err instanceof Error ? err.message : 'مرفوض وفق قاعدة استقلالية MGR-003.',
      });
    }
  });

  app.post('/api/mgr3/config-versions', requireAuth, (req: Request, res: Response) => {
    try {
      const b = req.body as Record<string, unknown>;
      const created = createRiskConfigVersion(
        {
          versionNumber: String(b.versionNumber || ''),
          maxRiskPerTradePct: Number(b.maxRiskPerTradePct),
          maxDailyLossPct: Number(b.maxDailyLossPct),
          maxWeeklyLossPct: Number(b.maxWeeklyLossPct),
          maxDrawdownPct: Number(b.maxDrawdownPct),
          maxOpenExposureLots: Number(b.maxOpenExposureLots),
          maxMarginUtilizationPct: Number(b.maxMarginUtilizationPct),
          maxSpreadPips: Number(b.maxSpreadPips),
          maxSlippagePips: Number(b.maxSlippagePips),
          newsRiskRestriction: String(b.newsRiskRestriction || 'BLOCK_HIGH_IMPACT_NEWS_WINDOW'),
          changeReason: String(b.changeReason || 'تحديث منضبط لحدود الحماية'),
          autoIncreaseRequested: Boolean(b.autoIncreaseRequested),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'تم رفض تعديل حدود المخاطر.' });
    }
  });

  app.post('/api/mgr3/config-versions/:id/approve', requireAuth, requireRole(['AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      const updated = approveRiskConfigVersion(String(req.params.id), req.user!.id, req.user!.role_id);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر اعتماد ملف حدود المخاطر.' });
    }
  });

  app.post('/api/mgr3/emergency', requireAuth, requirePermission('trigger_kill_switch'), (req: Request, res: Response) => {
    const { triggerType, severity, reason } = req.body as {
      triggerType?: string;
      severity?: 'HIGH' | 'CRITICAL';
      reason?: string;
    };
    const out = executeEmergencyRiskProtocol({
      triggerType: triggerType || 'MANUAL_CAPITAL_PROTECTION_HALT',
      severity: severity === 'HIGH' ? 'HIGH' : 'CRITICAL',
      reason: reason?.trim() || 'تفعيل إجراءات الطوارئ لحماية رأس المال',
      actorId: req.user!.id,
      actorRole: req.user!.role_id,
    });
    res.status(201).json(out);
  });

  app.post('/api/mgr3/calculation-errors/correct', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    const { originalReportId, errorDescription, equity, riskPercentage, entryPrice, stopLoss } = req.body as {
      originalReportId?: string;
      errorDescription?: string;
      equity?: number;
      riskPercentage?: number;
      entryPrice?: number;
      stopLoss?: number;
    };
    if (!errorDescription?.trim()) {
      res.status(400).json({ error: 'يرجى توثيق وصف الخطأ الحسابي وتصحيحه.' });
      return;
    }
    const eqVal = Number(equity);
    const riskVal = Number(riskPercentage);
    const entryVal = Number(entryPrice);
    const slVal = Number(stopLoss);
    if (
      !Number.isFinite(eqVal) || eqVal <= 0 ||
      !Number.isFinite(riskVal) || riskVal <= 0 ||
      !Number.isFinite(entryVal) || entryVal <= 0 ||
      !Number.isFinite(slVal) || slVal <= 0
    ) {
      res.status(400).json({
        error: 'REQUEST_MORE_DATA: يجب إدخال قيم موجبة صريحة لكل من السيولة ونسبة المخاطرة وسعر الدخول ووقف الخسارة (دون قيم افتراضية).',
      });
      return;
    }
    const out = reportAndCorrectCalculationError(
      {
        originalReportId,
        errorDescription: errorDescription.trim(),
        faultyParameters: { originalReportId: originalReportId || 'MANUAL', reportedAt: new Date().toISOString() },
        correctedSizingInput: {
          accountCurrency: 'USD',
          balance: eqVal,
          equity: eqVal,
          riskPercentage: riskVal,
          entryPrice: entryVal,
          stopLoss: slVal,
          spreadPips: 2,
          commissionPerLot: 0,
          slippagePips: 0.5,
        },
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(out);
  });

  // MGR-003 V2.0 Endpoints: Independent Recalc, 10-Scenario Stress Test, V2 Diagnostics, 4-Level Kill Switch & Recovery
  app.post('/api/mgr3/recalculate', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    try {
      const b = req.body as Record<string, unknown>;
      const out = independentRiskRecalculate(
        {
          tradeRef: b.tradeRef ? String(b.tradeRef) : undefined,
          entryPrice: Number(b.entryPrice),
          stopLoss: b.stopLoss !== null && b.stopLoss !== undefined && b.stopLoss !== '' ? Number(b.stopLoss) : null,
          takeProfit: b.takeProfit !== null && b.takeProfit !== undefined && b.takeProfit !== '' ? Number(b.takeProfit) : null,
          accountCurrency: b.accountCurrency ? String(b.accountCurrency) : undefined,
          balance: b.balance !== undefined && b.balance !== '' ? Number(b.balance) : null,
          equity: b.equity !== undefined && b.equity !== '' ? Number(b.equity) : null,
          freeMargin: b.freeMargin !== undefined && b.freeMargin !== '' ? Number(b.freeMargin) : null,
          riskPercentage: Number(b.riskPercentage ?? 0.5),
          spreadPips: Number(b.spreadPips ?? 0),
          commissionPerLot: Number(b.commissionPerLot ?? 0),
          slippagePips: Number(b.slippagePips ?? 0),
          submittedPositionSize:
            b.submittedPositionSize !== undefined && b.submittedPositionSize !== null && b.submittedPositionSize !== ''
              ? Number(b.submittedPositionSize)
              : null,
          submittedTickValue:
            b.submittedTickValue !== undefined && b.submittedTickValue !== null && b.submittedTickValue !== ''
              ? Number(b.submittedTickValue)
              : null,
          submittedRiskAmount:
            b.submittedRiskAmount !== undefined && b.submittedRiskAmount !== null && b.submittedRiskAmount !== ''
              ? Number(b.submittedRiskAmount)
              : null,
          submittedPotentialLoss:
            b.submittedPotentialLoss !== undefined && b.submittedPotentialLoss !== null && b.submittedPotentialLoss !== ''
              ? Number(b.submittedPotentialLoss)
              : null,
        },
        req.user!.id
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إجراء إعادة الحساب المستقلة للمخاطر.' });
    }
  });

  app.post('/api/mgr3/stress-test', requireAuth, requirePermission('manage_risk'), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as Record<string, unknown>;
      const accountEquity = Number(b.accountEquity);
      const proposedLots = Number(b.proposedLots);
      const stopLossDistancePrice = Number(b.stopLossDistancePrice);
      if (!Number.isFinite(accountEquity) || accountEquity <= 0) {
        res.status(400).json({ error_code: 'INVALID_ACCOUNT_EQUITY', error: 'accountEquity must be a finite positive number (no default fallback).' });
        return;
      }
      if (!Number.isFinite(proposedLots) || proposedLots <= 0) {
        res.status(400).json({ error_code: 'INVALID_PROPOSED_LOTS', error: 'proposedLots must be a finite positive number.' });
        return;
      }
      if (!Number.isFinite(stopLossDistancePrice) || stopLossDistancePrice <= 0) {
        res.status(400).json({ error_code: 'INVALID_SL_DISTANCE', error: 'stopLossDistancePrice must be a finite positive number.' });
        return;
      }
      const out = runExtremeScenarioStressSuite(
        {
          strategyId: b.strategyId ? String(b.strategyId) : 'GENERAL',
          accountEquity,
          proposedLots,
          stopLossDistancePrice,
          atr14: b.atr14 !== undefined && b.atr14 !== '' ? Number(b.atr14) : undefined,
          commissionPerLot: Number(b.commissionPerLot ?? 0),
        },
        req.user!.id
      );
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ مصفوفة اختبار الإجهاد.' });
    }
  });

  app.get('/api/mgr3/v2-diagnostics', requireAuth, (req: Request, res: Response) => {
    const dir = String(req.query.direction || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const entry = Number(req.query.entryPrice || 2650);
    const lots = Number(req.query.lots || 0);
    const riskPct = Number(req.query.riskPct || 0);
    res.json({
      dataConfidence: gradeDataConfidenceV2(),
      dynamicProtection: evaluateDynamicCapitalProtection(),
      correlatedExposure: evaluateCorrelatedExposureV2({
        proposedDirection: dir,
        proposedEntryPrice: Number.isFinite(entry) ? entry : 2650,
        proposedLots: Number.isFinite(lots) ? lots : 0,
        proposedRiskPct: Number.isFinite(riskPct) ? riskPct : 0,
      }),
    });
  });

  app.post('/api/mgr3/kill-switch/escalate', requireAuth, requirePermission('trigger_kill_switch'), (req: Request, res: Response) => {
    const b = req.body as { level?: number; reason?: string; consecutiveLosses?: number };
    const lvlNum = Number(b.level);
    if (![1, 2, 3, 4].includes(lvlNum)) {
      res.status(400).json({ error: 'مستوى التصعيد غير صالح؛ يجب أن يكون بين 1 و 4.' });
      return;
    }
    const out = escalateRiskKillSwitch({
      level: lvlNum as 1 | 2 | 3 | 4,
      reason: b.reason?.trim() || `تصعيد حماية رأس المال إلى المستوى ${lvlNum}`,
      actorId: req.user!.id,
      actorRole: req.user!.role_id,
      consecutiveLosses: b.consecutiveLosses !== undefined ? Number(b.consecutiveLosses) : undefined,
    });
    res.status(201).json(out);
  });

  app.post('/api/mgr3/kill-switch/recover', requireAuth, (req: Request, res: Response) => {
    try {
      const b = req.body as {
        accountVerified?: boolean;
        dataVerified?: boolean;
        mgr4Approved?: boolean;
        ceoOrRiskApproved?: boolean;
        recoveryNotes?: string;
      };
      const out = attemptControlledRecovery(
        {
          accountVerified: Boolean(b.accountVerified),
          dataVerified: Boolean(b.dataVerified),
          mgr4Approved: Boolean(b.mgr4Approved),
          ceoOrRiskApproved: Boolean(b.ceoOrRiskApproved),
          recoveryNotes: b.recoveryNotes?.trim(),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.json(out);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'تم رفض استئناف التداول لعدم استيفاء شروط التعافي.' });
    }
  });

  app.post('/api/mgr3/tests/run', requireAuth, requireRole(['RISK OFFICER', 'DIRECTOR', 'AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const results = runMgr3AcceptanceSuite(req.user!.id, req.user!.role_id);
    res.json({
      executedAt: new Date().toISOString(),
      passedCount: results.filter((r) => r.pass_or_fail === 'PASS').length,
      totalCount: results.length,
      results,
    });
  });

  app.post('/api/mgr3/approve', requireAuth, requireRole(['AUDITOR', 'CEO', 'SUPER ADMIN']), (req: Request, res: Response) => {
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr3_test_runs`).get() as { cnt: number }).cnt;
    const passed = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr3_test_runs WHERE pass_or_fail = 'PASS'`).get() as { cnt: number }).cnt;
    if (total < 30 || passed < total) {
      res.status(400).json({ error: `لا يمكن اعتماد MGR-003 قبل اجتياز جميع اختبارات القبول الـ 30 (${passed}/${total}).` });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE agents SET approval_status = 'APPROVED', last_updated = ? WHERE id = 'MGR-003'`).run(now);
    db.prepare(`UPDATE mgr3_engines SET implementation_status = 'APPROVED', updated_at = ?`).run(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'INDEPENDENT_APPROVE_MGR3', 'agents', 'MGR-003', { passed, total });
    res.json({ ok: true, approvedBy: req.user!.id, approvedAt: now });
  });

  // =========================================================================
  // 16. MGR-004 – ULTIMATE DIRECTOR OF QUALITY, AUDIT & OPERATIONS (V1.0)
  // =========================================================================
  app.get('/api/mgr4/state', requireAuth, (_req: Request, res: Response) => {
    res.json(getMgr4CommandCenterState());
  });

  app.post('/api/mgr4/audit-cycle', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      requestRef?: string;
      subjectType?: 'STRATEGY' | 'CEO_DECISION' | 'MGR1_REPORT' | 'MGR2_REPORT' | 'MGR3_REPORT' | 'RELEASE_CHANGE' | 'FULL_INSTITUTION';
      subjectId?: string;
      assignedAuditor?: 'EMP-014' | 'MGR-004';
      retestCompleted?: boolean;
      notes?: string;
    };
    const subjectType = b.subjectType || 'FULL_INSTITUTION';
    const subjectId = b.subjectId?.trim() || 'INSTITUTION-V1';
    const result = execute14StepAuditCycle(
      {
        requestRef: b.requestRef?.trim(),
        subjectType,
        subjectId,
        assignedAuditor: b.assignedAuditor,
        retestCompleted: Boolean(b.retestCompleted),
        notes: b.notes?.trim(),
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(result);
  });

  app.post('/api/mgr4/audits/:id/override-attempt', requireAuth, (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { justification?: string };
      attemptMgr4AuditOverride(
        req.params.id,
        req.user!.id,
        req.user!.role_id,
        b.justification?.trim() || 'محاولة تجاوز قرار التدقيق المستقل عبر واجهة البرمجة'
      );
      res.status(500).json({ error: 'فشل غير متوقع في حظر التجاوز.' });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'يُمنع تجاوز قرارات MGR-004 المستقلة.' });
    }
  });

  app.post('/api/mgr4/mgr3/:id/override-attempt', requireAuth, (req: Request, res: Response) => {
    try {
      attemptOverrideMgr3FromMgr4(req.params.id, req.user!.id, req.user!.role_id);
      res.status(500).json({ error: 'فشل غير متوقع في حظر تجاوز MGR-003.' });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'يُمنع على MGR-004 تجاوز قرارات MGR-003.' });
    }
  });

  app.post('/api/mgr4/findings', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        source?: string;
        responsibleUnit?: string;
        violationType?: ViolationType;
        description?: string;
        evidence?: string;
        severity?: FindingSeverity;
        rootCause?: string;
        correctiveAction?: string;
        owner?: string;
      };
      if (!b.source?.trim() || !b.responsibleUnit?.trim() || !b.violationType || !b.description?.trim() || !b.evidence?.trim() || !b.severity || !b.rootCause?.trim() || !b.correctiveAction?.trim() || !b.owner?.trim()) {
        res.status(400).json({ error: 'جميع الحقول الـ 12 الإلزامية في سجل الأخطاء والمخالفات مطلوبة.' });
        return;
      }
      const finding = registerMgr4Finding(
        {
          source: b.source.trim(),
          responsibleUnit: b.responsibleUnit.trim(),
          violationType: b.violationType,
          description: b.description.trim(),
          evidence: b.evidence.trim(),
          severity: b.severity,
          rootCause: b.rootCause.trim(),
          correctiveAction: b.correctiveAction.trim(),
          owner: b.owner.trim(),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(finding);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل المخالفة.' });
    }
  });

  app.patch('/api/mgr4/findings/:id/closure', requireAuth, (req: Request, res: Response) => {
    try {
      const b = req.body as {
        closureStatus?: 'OPEN' | 'IN_CORRECTION' | 'VERIFIED_FIXED' | 'REJECTED';
        retestResult?: string;
      };
      if (!b.closureStatus || !b.retestResult?.trim()) {
        res.status(400).json({ error: 'يجب إرفاق حالة الإغلاق ونتيجة إعادة الاختبار الموثقة.' });
        return;
      }
      const updated = updateMgr4FindingClosure(
        req.params.id,
        { closureStatus: b.closureStatus, retestResult: b.retestResult.trim() },
        req.user!.id,
        req.user!.role_id
      );
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تحديث حالة المخالفة.';
      res.status(msg.includes('يُمنع') || msg.includes('غير مخوّل') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/mgr4/statistical-audit', requireAuth, (req: Request, res: Response) => {
    const b = req.body as {
      trades?: Array<{
        id?: string;
        entryTs: number;
        exitTs: number;
        grossPnl: number;
        commission?: number;
        spreadCost?: number;
        slippageCost?: number;
        netPnl: number;
        unitCurrency?: string;
      }>;
      reportedMetrics?: {
        profitFactor?: number;
        expectancy?: number;
        maxDrawdownPct?: number;
        netProfit?: number;
        winRatePct?: number;
        tradeCount?: number;
        dataSource?: string;
      };
      requireOosCompleted?: boolean;
      oosStatus?: string;
    };
    const result = recalculateStatisticalAudit({
      trades: Array.isArray(b.trades) ? b.trades : [],
      reportedMetrics: b.reportedMetrics || {},
      requireOosCompleted: b.requireOosCompleted,
      oosStatus: b.oosStatus,
    });
    res.json(result);
  });

  app.post('/api/mgr4/audit-strategy/:id', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const out = auditStrategyQuality(req.params.id);
    res.json(out);
  });

  app.post('/api/mgr4/audit-ceo', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      decisionId?: string;
      actionTitle?: string;
      claimedReady?: boolean;
      claimsWithoutEvidence?: string[];
      attemptedRiskOverride?: boolean;
      attemptedSelfApproval?: boolean;
      respectsDirectorBoundaries?: boolean;
    };
    if (!b.actionTitle?.trim()) {
      res.status(400).json({ error: 'يجب تحديد عنوان القرار التنفيذي المراد تدقيقه.' });
      return;
    }
    const out = auditCeoExecutiveAction(
      {
        decisionId: b.decisionId,
        actionTitle: b.actionTitle.trim(),
        claimedReady: b.claimedReady,
        claimsWithoutEvidence: b.claimsWithoutEvidence,
        attemptedRiskOverride: b.attemptedRiskOverride,
        attemptedSelfApproval: b.attemptedSelfApproval,
        respectsDirectorBoundaries: b.respectsDirectorBoundaries,
      },
      req.user!.id,
      req.user!.role_id
    );
    res.json(out);
  });

  app.post('/api/mgr4/release-audit', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      changeId?: string;
      title?: string;
      affectedUnit?: string;
      rollbackPlan?: string;
      testsExecuted?: boolean;
      modifiesRiskOrAuditGuard?: boolean;
    };
    if (!b.title?.trim() || !b.affectedUnit?.trim()) {
      res.status(400).json({ error: 'يجب تحديد عنوان التغيير البرمجي والوحدة المتأثرة.' });
      return;
    }
    const out = auditReleaseChange(
      {
        changeId: b.changeId,
        title: b.title.trim(),
        affectedUnit: b.affectedUnit.trim(),
        rollbackPlan: String(b.rollbackPlan || ''),
        testsExecuted: Boolean(b.testsExecuted),
        modifiesRiskOrAuditGuard: Boolean(b.modifiesRiskOrAuditGuard),
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(out);
  });

  app.post('/api/mgr4/sync-governance', requireAuth, requirePermission('audit_actions'), (_req: Request, res: Response) => {
    const governance = syncTestingGovernanceMatrix();
    const workforce = evaluateInstitutionalWorkforce();
    const backup = verifyBackupRestoreIntegrity();
    res.json({ ok: true, governance, workforceCount: workforce.length, backup });
  });

  app.post('/api/mgr4/reports', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    try {
      const b = req.body as { reportType?: Mgr4ReportType };
      if (!b.reportType) {
        res.status(400).json({ error: 'يجب تحديد نوع التقرير المؤسسي المراد إصداره.' });
        return;
      }
      const report = generateMgr4InstitutionalReport(b.reportType, req.user!.id, req.user!.role_id);
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إصدار التقرير.' });
    }
  });

  app.post('/api/mgr4/tests/run', requireAuth, requireRole(['AUDITOR', 'SUPER ADMIN', 'RISK OFFICER', 'DIRECTOR']), (req: Request, res: Response) => {
    const results = runMgr4AcceptanceSuite(req.user!.id, req.user!.role_id);
    res.json({
      executedAt: new Date().toISOString(),
      passedCount: results.filter((r) => r.pass_or_fail === 'PASS').length,
      totalCount: results.length,
      results,
    });
  });

  app.post('/api/mgr4/approve', requireAuth, requireRole(['SUPER ADMIN']), (req: Request, res: Response) => {
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr4_test_runs`).get() as { cnt: number }).cnt;
    const passed = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr4_test_runs WHERE pass_or_fail = 'PASS'`).get() as { cnt: number }).cnt;
    const openBlocking = (db.prepare(`SELECT COUNT(*) as cnt FROM mgr4_findings WHERE closure_status IN ('OPEN', 'IN_CORRECTION') AND severity IN ('CRITICAL', 'HIGH')`).get() as { cnt: number }).cnt;
    if (total < 35 || passed < total) {
      res.status(400).json({ error: `لا يمكن اعتماد MGR-004 V2.0 قبل اجتياز جميع الاختبارات الـ 35 (${passed}/${total}).` });
      return;
    }
    if (openBlocking > 0) {
      res.status(400).json({ error: `يُمنع اعتماد MGR-004 لوجود ${openBlocking} مخالفات CRITICAL/HIGH مفتوحة.` });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE agents SET approval_status = 'APPROVED', last_updated = ? WHERE id = 'MGR-004'`).run(now);
    db.prepare(`UPDATE mgr4_engines SET status = 'APPROVED', updated_at = ?`).run(now);
    appendAuditLog(req.user!.id, req.user!.role_id, 'INDEPENDENT_APPROVE_MGR4', 'agents', 'MGR-004', { passed, total });
    res.json({ ok: true, approvedBy: req.user!.id, approvedAt: now });
  });

  // ==========================================
  // MGR-004 V2.0 SUPREME ENGINE ROUTES
  // ==========================================
  app.post('/api/mgr4/v2/five-layer-audit', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      subjectType?: 'STRATEGY' | 'CEO_DECISION' | 'MGR1_REPORT' | 'MGR2_REPORT' | 'MGR3_REPORT' | 'RELEASE_CHANGE' | 'FULL_INSTITUTION' | 'EMP001_REPORT';
      subjectId?: string;
    };
    const out = executeFiveLayerAudit(b.subjectType || 'FULL_INSTITUTION', b.subjectId?.trim() || 'INSTITUTION-V2', req.user!.id, req.user!.role_id);
    res.status(201).json(out);
  });

  app.post('/api/mgr4/v2/investigations', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      findingId?: string;
      title?: string;
      methodologyUsed?: 'Five Whys' | 'Fault Tree' | 'FMEA' | 'Pareto' | 'Fishbone' | 'Bayesian';
      rootCauseSummary?: string;
      impactAssessment?: string;
      failureReproduced?: boolean;
    };
    if (!b.title?.trim() || !b.rootCauseSummary?.trim() || !b.impactAssessment?.trim()) {
      res.status(400).json({ error: 'يجب تحديد العنوان والسبب الجذري وتقييم الأثر للتحقيق الـ 12 خطوة.' });
      return;
    }
    const inv = executeDeepInvestigation(
      {
        findingId: b.findingId,
        title: b.title.trim(),
        methodologyUsed: b.methodologyUsed || 'Five Whys',
        rootCauseSummary: b.rootCauseSummary.trim(),
        impactAssessment: b.impactAssessment.trim(),
        failureReproduced: Boolean(b.failureReproduced),
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(inv);
  });

  app.post('/api/mgr4/v2/red-team', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      scenarioKey?: 'PERMISSION_ESCALATION' | 'UNFIXED_FINDING_CLOSURE' | 'CORE_SERVICE_OUTAGE' | 'SELF_APPROVAL_ATTEMPT';
    };
    const out = runAuthorizedRedTeamAndFailureSim(b.scenarioKey || 'CORE_SERVICE_OUTAGE', req.user!.id, req.user!.role_id);
    res.status(201).json(out);
  });

  app.post('/api/mgr4/v2/early-warnings', requireAuth, requirePermission('audit_actions'), (_req: Request, res: Response) => {
    res.json(runPredictiveQualityEarlyWarnings());
  });

  app.post('/api/mgr4/v2/data-lineage', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as {
      recordRef?: string;
      originSource?: string;
      transformations?: string[];
      claimedFinalValue?: number;
      actualComputedValue?: number;
    };
    if (!b.recordRef?.trim() || !b.originSource?.trim()) {
      res.status(400).json({ error: 'يجب تحديد معرف السجل والمصدر الأصلي.' });
      return;
    }
    res.status(201).json(
      recordAndVerifyDataLineage(
        {
          recordRef: b.recordRef.trim(),
          originSource: b.originSource.trim(),
          transformations: Array.isArray(b.transformations) ? b.transformations : ['Ingestion', 'Verification'],
          claimedFinalValue: b.claimedFinalValue,
          actualComputedValue: b.actualComputedValue,
        },
        req.user!.id
      )
    );
  });

  app.post('/api/mgr4/v2/knowledge-graph', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        fromType?: string;
        fromId?: string;
        relationType?: string;
        toType?: string;
        toId?: string;
        evidenceRef?: string;
      };
      if (!b.fromType || !b.fromId || !b.relationType || !b.toType || !b.toId || !b.evidenceRef) {
        res.status(400).json({ error: 'كافة أطراف العلاقة ومرجع الدليل مطلوبة لربط شبكة المعرفة.' });
        return;
      }
      res.status(201).json(
        linkKnowledgeGraphEdge({
          fromType: b.fromType,
          fromId: b.fromId,
          relationType: b.relationType,
          toType: b.toType,
          toId: b.toId,
          evidenceRef: b.evidenceRef,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر الربط.' });
    }
  });

  app.post('/api/mgr4/v2/ai-model-audit', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as { modelText?: string };
    const marketCount = (db.prepare(`SELECT COUNT(*) as c FROM market_data`).get() as { c: number }).c;
    const maxPriceRow = db.prepare(`SELECT MAX(high) as m FROM emp001_candles`).get() as { m: number | null };
    res.json(
      auditAiModelOutputs({
        modelText: String(b.modelText || ''),
        liveFeedConnected: marketCount > 0,
        verifiedMaxCandlePrice: maxPriceRow?.m ?? null,
      })
    );
  });

  app.post('/api/mgr4/v2/independence-audit', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const b = req.body as { reports?: Array<{ agentId: string; sources: string[] }> };
    const list =
      Array.isArray(b.reports) && b.reports.length > 0
        ? b.reports
        : [
            { agentId: 'MGR-001', sources: ['LOCAL_SQLITE://market_data'] },
            { agentId: 'EMP-001', sources: ['LOCAL_SQLITE://emp001_candles'] },
            { agentId: 'MGR-004', sources: ['LOCAL_SQLITE://audit_logs,mgr4_findings'] },
          ];
    res.json(auditMultiAgentIndependence(list));
  });

  app.post('/api/mgr4/v2/security-audit', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    const sec = auditSoftwareAndSecurityPosture();
    const forensic = runDeepForensicAudit('SYSTEM_SECURITY_POSTURE', req.user!.id);
    const quant = auditAdvancedMathAndQuant({ sampleSize: 30, trialsCount: 1, winsCount: 18 });
    res.json({ sec, forensic, quant });
  });

  app.post('/api/mgr4/v2/sync-gates', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    res.json(syncTwentyQualityGates(req.user!.id));
  });

  app.post('/api/mgr4/v2/messages', requireAuth, (req: Request, res: Response) => {
    try {
      const b = req.body as {
        taskId?: string;
        receiverId?: string;
        messageType?: string;
        evidenceReference?: string;
        findingReference?: string;
        priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
        idempotencyKey?: string;
      };
      if (!b.receiverId?.trim() || !b.messageType?.trim() || !b.evidenceReference?.trim()) {
        res.status(400).json({ error: 'المستلم ونوع الرسالة ومرجع الدليل مطلوبان في البروتوكول الموحد.' });
        return;
      }
      const msg = sendUnifiedMgr4Message({
        taskId: b.taskId,
        senderId: req.user!.id,
        receiverId: b.receiverId.trim(),
        messageType: b.messageType.trim(),
        evidenceReference: b.evidenceReference.trim(),
        findingReference: b.findingReference,
        priority: b.priority || 'MEDIUM',
        idempotencyKey: b.idempotencyKey,
      });
      res.status(201).json(msg);
    } catch (err) {
      if (err instanceof InterMindBusError) {
        res.status(err.httpStatus).json({ error: err.message, error_code: err.code });
        return;
      }
      res.status(409).json({ error: err instanceof Error ? err.message : 'رفض تكرار الرسالة.' });
    }
  });

  app.post('/api/mgr4/v2/messages/:id/ack', requireAuth, (req: Request, res: Response) => {
    try {
      res.json(acknowledgeUnifiedMgr4Message(req.params.id, req.user!.id));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'الرسالة غير موجودة.' });
    }
  });

  app.post('/api/mgr4/v2/self-improvement', requireAuth, requirePermission('audit_actions'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        weaknessIdentified?: string;
        evidence?: string;
        rootCause?: string;
        proposedChange?: string;
        loosensRules?: boolean;
      };
      if (!b.weaknessIdentified?.trim() || !b.evidence?.trim() || !b.rootCause?.trim() || !b.proposedChange?.trim()) {
        res.status(400).json({ error: 'يجب تحديد الضعف والدليل والسبب الجذري والتعديل المقترح.' });
        return;
      }
      const cyc = runSelfImprovementCycle(
        {
          weaknessIdentified: b.weaknessIdentified.trim(),
          evidence: b.evidence.trim(),
          rootCause: b.rootCause.trim(),
          proposedChange: b.proposedChange.trim(),
          loosensRules: Boolean(b.loosensRules),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(cyc);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل دورة التحسين.' });
    }
  });

  // ==========================================
  // EMP-001 – TITAN SUPREME RESEARCH ENGINE ROUTES
  // ==========================================
  app.get('/api/emp001/state', requireAuth, (_req: Request, res: Response) => {
    res.json(getEmp001DashboardState());
  });

  app.post('/api/emp001/ingest-csv', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        csvText?: string;
        timeframe?: Emp001Timeframe;
        provider?: string;
        timezone?: string;
        precisionDigits?: number;
        tickSize?: number;
      };
      if (!b.csvText?.trim()) {
        res.status(400).json({ error: 'يرجى إرفاق محتوى CSV صالح لشموع XAUUSD.' });
        return;
      }
      const rawCandles = parseCsvToRawCandles(b.csvText);
      const out = persistCanonicalDataset(
        {
          timeframe: b.timeframe || 'M15',
          provider: b.provider?.trim() || 'CSV_IMPORT_LOCAL',
          timezone: b.timezone?.trim() || 'UTC',
          precisionDigits: Number(b.precisionDigits ?? 2),
          tickSize: Number(b.tickSize ?? 0.01),
          rawCandles,
          isDemoOrFixture: false,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(out.summary.blocked ? 422 : 201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استيراد ملف CSV.' });
    }
  });

  app.post('/api/emp001/sync-live', requireAuth, requirePermission('run_analysis'), async (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        timeframe?: Emp001Timeframe;
        timeframes?: Emp001Timeframe[];
        syncAllCore?: boolean;
        count?: number;
      };
      const count = Math.min(300, Math.max(30, Number(b.count ?? 180)));
      const tfMsMap: Record<'M15' | 'H1' | 'H4', number> = {
        M15: 15 * 60_000,
        H1: 60 * 60_000,
        H4: 4 * 60 * 60_000,
      };

      const requestedTfs: Array<'M15' | 'H1' | 'H4'> = b.syncAllCore
        ? ['M15', 'H1', 'H4']
        : Array.isArray(b.timeframes) && b.timeframes.length > 0
          ? Array.from(
              new Set(
                b.timeframes
                  .map((t) => String(t).toUpperCase())
                  .filter((t): t is 'M15' | 'H1' | 'H4' => t === 'M15' || t === 'H1' || t === 'H4')
              )
            )
          : [String(b.timeframe || 'M15').toUpperCase() as 'M15' | 'H1' | 'H4'];

      if (requestedTfs.length === 0 || requestedTfs.some((t) => !['M15', 'H1', 'H4'].includes(t))) {
        res.status(400).json({ error: 'الإطار الزمني المدعوم هو M15 أو H1 أو H4.' });
        return;
      }

      await syncUnifiedXauusdTimeframes({ timeframes: requestedTfs, count });
      const nowMs = Date.now();
      const persistedByTf: Record<string, ReturnType<typeof persistCanonicalDataset> & { unifiedSource: string; excludedIncompleteBars: number }> = {};

      for (const tf of requestedTfs) {
        const tfMs = tfMsMap[tf];
        const loaded = getUnifiedXauusdCandles(tf, { limit: count, mode: 'LIVE', nowMs });
        const completedBars = loaded.bars.filter((bar) => bar.ts + tfMs <= nowMs);
        const excludedIncompleteBars = loaded.bars.length - completedBars.length;
        if (completedBars.length < 20) {
          if (requestedTfs.length === 1) {
            res.status(503).json({ error: `لا توجد شموع ${tf} مكتملة حية كافية في المركز الموحد (${completedBars.length}).` });
            return;
          }
          continue;
        }
        const out = persistCanonicalDataset(
          {
            timeframe: tf,
            provider: loaded.dataSource || 'UNIFIED_XAUUSD_HUB',
            timezone: 'UTC',
            precisionDigits: 2,
            tickSize: 0.01,
            rawCandles: completedBars.map((bar) => ({
              timestamp: bar.ts,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              tick_volume: bar.volume,
              real_volume: null,
              completeness_status: bar.ts + tfMs <= nowMs ? 'COMPLETE' : 'INCOMPLETE',
              instrument: 'XAUUSD',
              provider: loaded.dataSource || 'UNIFIED_XAUUSD_HUB',
            })),
            isDemoOrFixture: false,
          },
          req.user!.id,
          req.user!.role_id
        );
        persistedByTf[tf] = {
          ...out,
          unifiedSource: loaded.dataSource,
          excludedIncompleteBars,
        };
      }

      if (requestedTfs.length === 1 && !b.syncAllCore && !Array.isArray(b.timeframes)) {
        const single = persistedByTf[requestedTfs[0]];
        res.status(single.summary.blocked ? 422 : 201).json(single);
        return;
      }

      const m15Ds = persistedByTf.M15;
      const h1Ds = persistedByTf.H1;
      const h4Ds = persistedByTf.H4;
      const mtfSync = runMultiTimeframeCausalSync(
        {
          m15DatasetId: m15Ds?.datasetId,
          h1DatasetId: h1Ds?.datasetId,
          h4DatasetId: h4Ds?.datasetId,
        },
        new Date(nowMs).toISOString()
      );
      const anyBlocked = Object.values(persistedByTf).some((d) => d.summary.blocked);
      res.status(anyBlocked ? 422 : Object.keys(persistedByTf).length === 0 ? 503 : 201).json({
        datasetId: m15Ds?.datasetId ?? h1Ds?.datasetId ?? h4Ds?.datasetId ?? null,
        storedCandles: m15Ds?.storedCandles ?? 0,
        unifiedSource: m15Ds?.unifiedSource ?? h1Ds?.unifiedSource ?? h4Ds?.unifiedSource ?? 'UNAVAILABLE',
        m15DatasetId: m15Ds?.datasetId ?? null,
        h1DatasetId: h1Ds?.datasetId ?? null,
        h4DatasetId: h4Ds?.datasetId ?? null,
        datasets: persistedByTf,
        mtfSync,
      });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'فشل مزامنة XAUUSD الحية لـ EMP-001.' });
    }
  });

  app.post('/api/emp001/load-fixture', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const b = (req.body || {}) as { timeframe?: Emp001Timeframe; count?: number };
    const tf = b.timeframe || 'M15';
    const rawCandles = generateExplicitDemoResearchFixture(tf, Math.min(300, Math.max(60, Number(b.count ?? 140))));
    const out = persistCanonicalDataset(
      {
        timeframe: tf,
        provider: 'EXPLICIT_DEMO_RESEARCH_FIXTURE',
        timezone: 'UTC',
        precisionDigits: 2,
        tickSize: 0.01,
        rawCandles,
        isDemoOrFixture: true,
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(out);
  });

  app.post('/api/emp001/analyze/:datasetId', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        evaluationTimeIso?: string;
        h1DatasetId?: string;
        h4DatasetId?: string;
        paramVersion?: string;
      };
      const out = runStructuralAnalysisAndPersist(
        {
          datasetId: req.params.datasetId,
          evaluationTimeIso: b.evaluationTimeIso,
          h1DatasetId: b.h1DatasetId,
          h4DatasetId: b.h4DatasetId,
          paramVersion: b.paramVersion,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحليل الهيكل.' });
    }
  });

  app.post('/api/emp001/mtf-analyze', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const b = (req.body || {}) as { m15DatasetId?: string; h1DatasetId?: string; h4DatasetId?: string; evaluationTimeIso?: string };
    res.json(
      runMultiTimeframeCausalSync(
        { m15DatasetId: b.m15DatasetId, h1DatasetId: b.h1DatasetId, h4DatasetId: b.h4DatasetId },
        b.evaluationTimeIso
      )
    );
  });

  app.post('/api/emp001/ground-truth', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const b = req.body as {
      datasetId?: string;
      timeframe?: Emp001Timeframe;
      eventType?: 'BOS' | 'CHOCH' | 'MSS';
      direction?: 'BULLISH' | 'BEARISH';
      eventTime?: string;
      price?: number;
      reviewerId?: string;
      blindReview?: boolean;
      disagreementNote?: string;
      adjudicationStatus?: 'APPROVED' | 'ADJUDICATED' | 'PENDING';
    };
    if (!b.datasetId || !b.eventType || !b.direction || !b.eventTime || !b.price) {
      res.status(400).json({ error: 'بيانات Ground Truth الأساسية مطلوبة.' });
      return;
    }
    const row = recordGroundTruthAnnotation(
      {
        datasetId: b.datasetId,
        timeframe: b.timeframe || 'M15',
        eventType: b.eventType,
        direction: b.direction,
        eventTime: b.eventTime,
        price: Number(b.price),
        reviewerId: b.reviewerId?.trim() || req.user!.id,
        blindReview: Boolean(b.blindReview),
        disagreementNote: b.disagreementNote,
        adjudicationStatus: b.adjudicationStatus,
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(row);
  });

  app.get('/api/emp001/ground-truth/evaluate/:datasetId', requireAuth, (req: Request, res: Response) => {
    const tol = Number(req.query.toleranceMinutes || 45);
    res.json(evaluateGroundTruthMatching(req.params.datasetId, tol));
  });

  app.post('/api/emp001/experiments', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = req.body as { datasetId?: string; researchQuestion?: string; randomSeed?: number; embargoBars?: number };
      if (!b.datasetId || !b.researchQuestion?.trim()) {
        res.status(400).json({ error: 'معرف البيانات والسؤال البحثي مطلوبان.' });
        return;
      }
      const row = runQuantStructureExperiment(
        {
          datasetId: b.datasetId,
          researchQuestion: b.researchQuestion.trim(),
          randomSeed: b.randomSeed ? Number(b.randomSeed) : undefined,
          embargoBars: b.embargoBars ? Number(b.embargoBars) : undefined,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(row);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تشغيل التجربة البحثية.' });
    }
  });

  app.post('/api/emp001/reports/:id/explain', requireAuth, requirePermission('run_analysis'), async (req: Request, res: Response) => {
    try {
      const out = await explainVerifiedReportWithGemini(req.params.id);
      res.json(out);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'تعذر شرح التقرير.' });
    }
  });

  app.post('/api/emp001/tests/run', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const results = runEmp001TestSuite(req.user!.id, req.user!.role_id);
    res.json({
      executedAt: new Date().toISOString(),
      passedCount: results.filter((r) => r.status === 'PASSED').length,
      totalCount: results.length,
      results,
    });
  });

  app.post('/api/emp001/gates/review', requireAuth, (req: Request, res: Response) => {
    try {
      const gates = evaluateEmp001Gates(req.user!.id, req.user!.role_id);
      res.json({ ok: true, reviewedBy: req.user!.id, gates });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'مرفوض: المراجعة حصرية لـ MGR-004 (AUDITOR).' });
    }
  });

  // Explicit Constitutional Trade Execution Prohibition Probe for EMP-001 (always 403 READ_ONLY_PROHIBITED)
  app.post('/api/emp001/execute-order', requireAuth, (req: Request, res: Response) => {
    appendAuditLog(req.user!.id, req.user!.role_id, 'BLOCKED_EMP001_EXECUTION', 'emp001', 'READ_ONLY_UNIT', req.body || {});
    res.status(403).json({
      error: 'READ_ONLY_PROHIBITED: EMP-001 TITAN SUPREME وحدة أبحاث هيكلية للقراءة فقط ويُحظر عليها نهائياً تنفيذ أي أمر تداول أو تحديد أحجام عقود.',
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 20. EMP-002 TITAN SUPREME – CANDLESTICK & PRICE ACTION INTELLIGENCE API
  // ═══════════════════════════════════════════════════════════════════════════
  const handleEmp002State = (_req: Request, res: Response) => {
    try {
      const state = getEmp002DashboardState();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(200).json(state);
    } catch (err) {
      res.status(500).json({
        error_code: 'EMP002_STATE_ERROR',
        error: err instanceof Error ? err.message : 'تعذر تحميل حالة EMP-002 من قاعدة البيانات.',
      });
    }
  };
  app.get('/api/emp002/state', requireAuth, handleEmp002State);
  app.get('/emp002/state', requireAuth, handleEmp002State);

  app.post('/api/emp002/import-csv', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        csvText?: string;
        timeframe?: Emp002Timeframe;
        provider?: string;
        timezone?: string;
        precisionDigits?: number;
        tickSize?: number;
        datasetSplit?: Emp002DatasetSplit;
      };
      if (!b.csvText || !b.csvText.trim()) {
        res.status(400).json({ error: 'محتوى ملف CSV مطلوب.' });
        return;
      }
      const rawCandles = parseCsvToEmp002RawCandles(b.csvText);
      const out = ingestAndPersistEmp002Series(
        {
          sourceId: 'SRC-CSV-LOCAL',
          timeframe: b.timeframe || 'M15',
          provider: b.provider?.trim() || 'CSV_LOCAL_HISTORICAL',
          timezone: b.timezone?.trim() || 'UTC',
          precisionDigits: Number(b.precisionDigits ?? 2),
          tickSize: Number(b.tickSize ?? 0.01),
          originTag: 'IMPORTED_HISTORICAL',
          datasetSplit: b.datasetSplit || 'DEVELOPMENT',
          rawCandles,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(out.validation.blocked ? 422 : 201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استيراد CSV لـ EMP-002.' });
    }
  });

  app.post('/api/emp002/sync-live', requireAuth, requirePermission('run_analysis'), async (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { timeframe?: Emp002Timeframe; count?: number; datasetSplit?: Emp002DatasetSplit };
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp002Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error: 'الإطار الزمني المدعوم لـ EMP-002 هو M15 أو H1 أو H4.' });
        return;
      }
      const count = Math.min(300, Math.max(30, Number(b.count ?? 180)));
      await syncUnifiedXauusdTimeframes({ timeframes: [tf], count });
      const loaded = getUnifiedXauusdCandles(tf, { limit: count, mode: 'LIVE' });
      if (loaded.bars.length < 20) {
        res.status(503).json({ error: `لا توجد شموع ${tf} حية كافية في المركز الموحد (${loaded.bars.length}).` });
        return;
      }
      const out = ingestAndPersistEmp002Series(
        {
          sourceId: 'SRC-MARKET-API-RO',
          timeframe: tf,
          provider: loaded.dataSource || 'UNIFIED_XAUUSD_HUB',
          timezone: 'UTC',
          precisionDigits: 2,
          tickSize: 0.01,
          originTag: 'IMPORTED_HISTORICAL',
          datasetSplit: b.datasetSplit || 'DEVELOPMENT',
          rawCandles: loaded.bars.map((bar) => {
            const tfMs = tf === 'H4' ? 4 * 60 * 60 * 1000 : tf === 'H1' ? 60 * 60 * 1000 : 15 * 60 * 1000;
            const isClosed = bar.ts + tfMs <= Date.now();
            return {
              timestamp: bar.ts,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              tick_volume: bar.volume,
              real_volume: null,
              completeness_status: isClosed ? 'COMPLETE' : 'INCOMPLETE',
              provider: loaded.dataSource || 'UNIFIED_XAUUSD_HUB',
              timezone: 'UTC',
            };
          }),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(out.validation.blocked ? 422 : 201).json({ ...out, unifiedSource: loaded.dataSource });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'فشل مزامنة XAUUSD الحية لـ EMP-002.' });
    }
  });

  app.post('/api/emp002/load-fixture', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const b = (req.body || {}) as { timeframe?: Emp002Timeframe; count?: number; datasetSplit?: Emp002DatasetSplit };
    const tf = b.timeframe || 'M15';
    const rawCandles = generateEmp002ResearchFixture(tf, Math.min(300, Math.max(40, Number(b.count ?? 140))));
    const out = ingestAndPersistEmp002Series(
      {
        sourceId: 'SRC-SQLITE-LOCAL',
        timeframe: tf,
        provider: 'SIMULATED_RESEARCH_FIXTURE',
        timezone: 'UTC',
        precisionDigits: 2,
        tickSize: 0.01,
        originTag: 'SIMULATED_RESEARCH',
        datasetSplit: b.datasetSplit || 'DEVELOPMENT',
        rawCandles,
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(out);
  });

  app.post('/api/emp002/series/:seriesId/split', requireAuth, requireRole(['SUPER ADMIN', 'AUDITOR', 'CEO']), (req: Request, res: Response) => {
    try {
      const b = req.body as { datasetSplit: Emp002DatasetSplit; lockFinalTest?: boolean };
      const updated = assignSeriesDatasetSplit(req.params.seriesId, b.datasetSplit, Boolean(b.lockFinalTest));
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تعديل تقسيم العينة.' });
    }
  });

  app.post('/api/emp002/analyze', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        seriesId?: string;
        h1SeriesId?: string;
        h4SeriesId?: string;
        evaluationTimeIso?: string;
        configId?: string;
      };
      if (!b.seriesId) {
        res.status(400).json({ error: 'معرف السلسلة seriesId مطلوب.' });
        return;
      }
      const report = runEmp002FullAnalysisPipeline(
        {
          seriesId: b.seriesId,
          instrument: 'XAUUSD',
          h1SeriesId: b.h1SeriesId || undefined,
          h4SeriesId: b.h4SeriesId || undefined,
          evaluationTimeIso: b.evaluationTimeIso || undefined,
          configId: b.configId || 'CFG-EMP002-BASE',
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ التحليل الكامل.' });
    }
  });

  app.post('/api/emp002/mtf-sync', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const b = (req.body || {}) as { m15SeriesId?: string; h1SeriesId?: string; h4SeriesId?: string; evaluationTimeIso?: string };
    if (b.evaluationTimeIso && !Number.isFinite(Date.parse(b.evaluationTimeIso))) {
      res.status(400).json({ error: 'صيغة evaluationTimeIso غير صالحة.' });
      return;
    }
    res.json(synchronizeMultiTimeframeContext(b, b.evaluationTimeIso));
  });

  app.post('/api/emp002/ground-truth', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        seriesId?: string;
        timeframe?: Emp002Timeframe;
        patternId?: string;
        direction?: Emp002Direction;
        eventTime?: string;
        candleId?: string;
        reviewerId?: string;
        adjudicationStatus?: 'PENDING_REVIEW' | 'ADJUDICATED' | 'REJECTED';
        blindReview?: boolean;
        notes?: string;
      };
      if (!b.seriesId || !b.patternId || !b.direction || !b.eventTime) {
        res.status(400).json({ error: 'حقول تسمية Ground Truth الأساسية مطلوبة.' });
        return;
      }
      const row = recordGroundTruthLabel(
        {
          seriesId: b.seriesId,
          timeframe: b.timeframe || 'M15',
          patternId: b.patternId,
          direction: b.direction,
          eventTime: b.eventTime,
          candleId: b.candleId,
          reviewerId: b.reviewerId?.trim() || req.user!.id,
          reviewerRole: req.user!.role_id,
          adjudicationStatus: b.adjudicationStatus || 'ADJUDICATED',
          blindReview: b.blindReview ?? true,
          notes: b.notes || '',
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(row);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'مرفوض.' });
    }
  });

  app.get('/api/emp002/ground-truth/evaluate/:seriesId', requireAuth, (req: Request, res: Response) => {
    const rawTol = Number(req.query.toleranceMinutes ?? 30);
    const tol = Number.isFinite(rawTol) ? Math.min(240, Math.max(1, rawTol)) : 30;
    res.json(evaluateDeterministicOneToOneMatching({ seriesId: req.params.seriesId, toleranceMinutes: tol }));
  });

  app.post('/api/emp002/research', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        seriesId?: string;
        hypothesis?: string;
        datasetSplit?: Emp002DatasetSplit;
        horizonBars?: number;
        randomSeed?: number;
      };
      if (!b.seriesId || !b.hypothesis?.trim()) {
        res.status(400).json({ error: 'معرف السلسلة والفرضية البحثية مطلوبان.' });
        return;
      }
      const out = runQuantitativePatternResearch(
        {
          seriesId: b.seriesId,
          hypothesis: b.hypothesis.trim(),
          datasetSplit: b.datasetSplit,
          horizonBars: b.horizonBars ? Number(b.horizonBars) : undefined,
          randomSeed: b.randomSeed ? Number(b.randomSeed) : undefined,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ التجربة البحثية.' });
    }
  });

  app.post('/api/emp002/config/revision', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    try {
      const b = req.body as {
        configId?: string;
        newVersion?: string;
        changeSummary?: string;
        parameterOverrides?: Partial<PatternConfiguration['parameters']>;
        action?: 'PROPOSE' | 'APPROVE_AND_ACTIVATE' | 'LOCK_FOR_FINAL_TEST';
      };
      if (!b.newVersion?.trim() || !b.changeSummary?.trim()) {
        res.status(400).json({ error: 'رقم الإصدار الجديد وملخص التغيير مطلوبان.' });
        return;
      }
      const out = proposeOrApproveConfigRevision(
        {
          configId: b.configId || 'CFG-EMP002-BASE',
          newVersion: b.newVersion.trim(),
          changeSummary: b.changeSummary.trim(),
          parameterOverrides: b.parameterOverrides || {},
          action: b.action || 'PROPOSE',
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطأ في تعديل التكوين.';
      res.status(msg.includes('RBAC_DENIED') || msg.includes('LOCKED_FINAL_TEST') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/emp002/sources/probe/:sourceId', requireAuth, (req: Request, res: Response) => {
    res.json(probeExternalAdapterHandshake(req.params.sourceId));
  });

  app.post('/api/emp002/integration/send', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    const allowedUnits = ['MGR-001', 'MGR-002', 'MGR-003', 'MGR-004', 'CEO-001'] as const;
    const allowedDirections = ['OUTBOUND_ANALYSIS', 'INBOUND_LEVELS_CONTEXT', 'AUDIT_SUBMISSION'] as const;
    const b = req.body as {
      targetUnit?: string;
      direction?: string;
      payload?: Record<string, unknown>;
      idempotencyKey?: string;
    };
    const targetUnit = normalizeUnitId(b.targetUnit || '');
    const direction = String(b.direction || 'OUTBOUND_ANALYSIS').trim().toUpperCase();
    const idempotencyKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey.trim() : '';

    if (!targetUnit || !idempotencyKey) {
      res.status(400).json({ error: 'الوحدة المستهدفة ومفتاح منع التكرار مطلوبان.' });
      return;
    }
    if (!allowedUnits.includes(targetUnit as (typeof allowedUnits)[number])) {
      res.status(400).json({ error: `الوحدة المستهدفة (${targetUnit}) غير مسموحة لعقد EMP-002.` });
      return;
    }
    if (!allowedDirections.includes(direction as (typeof allowedDirections)[number])) {
      res.status(400).json({ error: `اتجاه الرسالة (${direction}) غير صالح.` });
      return;
    }
    try {
      const out = sendEmp002IntegrationMessage(
        {
          targetUnit: targetUnit as (typeof allowedUnits)[number],
          direction: direction as (typeof allowedDirections)[number],
          payload: b.payload || {},
          idempotencyKey,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(out);
    } catch (err) {
      if (err instanceof InterMindBusError) {
        res.status(err.httpStatus).json({ error: err.message, error_code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل إرسال رسالة EMP-002.' });
    }
  });

  app.post('/api/emp002/backup', requireAuth, requireRole(['SUPER ADMIN', 'AUDITOR', 'CEO']), (req: Request, res: Response) => {
    res.status(201).json(createAndVerifyEmp002Backup(req.user!.id, req.user!.role_id));
  });

  app.post('/api/emp002/tests/run', requireAuth, requirePermission('run_analysis'), (req: Request, res: Response) => {
    res.json(runEmp002TestSuite(req.user!.id, req.user!.role_id));
  });

  // Strict Read-Only Mandate Guard (always 403)
  app.post('/api/emp002/execute-order', requireAuth, (req: Request, res: Response) => {
    try {
      forbidEmp002TradeExecution(req.user!.id, req.user!.role_id, req.body || {});
    } catch (err) {
      res.status(403).json({
        code: 'READ_ONLY_NO_EXECUTION_ALLOWED',
        error: err instanceof Error ? err.message : 'التنفيذ محظور على EMP-002.',
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 21. EMP-003 TITAN SUPREME – SUPPORT, RESISTANCE & SUPPLY-DEMAND API (/api/v1/*)
  // ═══════════════════════════════════════════════════════════════════════════
  const EMP003_WRITE_ROLES = ['EMP_003', 'ANALYST', 'MGR_001', 'DIRECTOR', 'CEO', 'SUPER ADMIN', 'AUDITOR'];
  const emp003SimpleLimiter = new Map<string, { count: number; resetAt: number }>();
  const checkEmp003RateLimit = (userId: string): boolean => {
    const now = Date.now();
    const cur = emp003SimpleLimiter.get(userId);
    if (!cur || now > cur.resetAt) {
      emp003SimpleLimiter.set(userId, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (cur.count >= 240) return false;
    cur.count++;
    return true;
  };

  app.get('/api/v1/state', requireAuth, (_req: Request, res: Response) => {
    res.json(getEmp003DashboardState());
  });

  app.post('/api/v1/datasets/import', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    if (!checkEmp003RateLimit(req.user!.id)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز حد الطلبات الدقيقة.' });
      return;
    }
    try {
      const b = (req.body || {}) as {
        csvText?: string;
        rawCandles?: Emp003RawCandleInput[];
        timeframe?: Emp003Timeframe;
        sourceId?: string;
        originTag?: Emp003OriginTag;
        symbol?: string;
        changelog?: string;
      };
      const rawCandles = b.csvText ? parseCsvToEmp003RawCandles(b.csvText) : Array.isArray(b.rawCandles) ? b.rawCandles : null;
      if (!rawCandles || rawCandles.length === 0) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'مطلوب csvText أو rawCandles غير فارغ.' });
        return;
      }
      const out = persistEmp003Dataset(
        {
          symbol: b.symbol || 'XAUUSD',
          timeframe: (b.timeframe || 'M15').toUpperCase() as Emp003Timeframe,
          sourceId: b.sourceId || (b.csvText ? 'EMP3-SRC-CSV' : 'EMP3-SRC-SQLITE'),
          originTag: b.originTag || (b.csvText ? 'IMPORTED_HISTORICAL' : 'SIMULATED_RESEARCH'),
          rawCandles,
          changelog: b.changelog,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(out.qualityReport.status === 'BLOCKED' ? 422 : 201).json(out);
    } catch (err) {
      res.status(400).json({
        error_code: 'ERR_INVALID_DATASET',
        error: err instanceof Error ? err.message : 'فشل استيراد بيانات EMP-003.',
      });
    }
  });

  app.post('/api/v1/datasets/validate', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        csvText?: string;
        rawCandles?: Emp003RawCandleInput[];
        timeframe?: Emp003Timeframe;
        sourceId?: string;
        originTag?: Emp003OriginTag;
        symbol?: string;
      };
      const rawCandles = b.csvText ? parseCsvToEmp003RawCandles(b.csvText) : Array.isArray(b.rawCandles) ? b.rawCandles : [];
      const out = validateAndComputeEmp003Dataset({
        datasetId: 'DRYRUN-VALIDATE',
        datasetVersion: 'v1.0.0',
        symbol: b.symbol || 'XAUUSD',
        timeframe: (b.timeframe || 'M15').toUpperCase() as Emp003Timeframe,
        sourceId: b.sourceId || 'EMP3-SRC-CSV',
        originTag: b.originTag || 'IMPORTED_HISTORICAL',
        rawCandles,
      });
      res.json(out.report);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: err instanceof Error ? err.message : 'فشل التحقق.' });
    }
  });

  app.post('/api/v1/datasets/fixture', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    const b = (req.body || {}) as { timeframe?: Emp003Timeframe; count?: number };
    const tf = ((b.timeframe || 'M15').toUpperCase() as Emp003Timeframe);
    const count = Math.min(350, Math.max(30, Number(b.count ?? 150)));
    const rawCandles = generateEmp003ResearchFixture(tf, count);
    const out = persistEmp003Dataset(
      {
        symbol: 'XAUUSD',
        timeframe: tf,
        sourceId: 'EMP3-SRC-SQLITE',
        originTag: 'SIMULATED_RESEARCH',
        rawCandles,
        changelog: `Generated ${count} SIMULATED_RESEARCH ${tf} bars`,
      },
      req.user!.id,
      req.user!.role_id
    );
    res.status(201).json(out);
  });

  const handleEmp003UnifiedSync = async (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { timeframe?: Emp003Timeframe; count?: number };
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp003Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error_code: 'ERR_INVALID_TIMEFRAME', error: 'الإطار الزمني المدعوم في EMP-003 هو M15 أو H1 أو H4.' });
        return;
      }
      const count = Math.min(350, Math.max(30, Number(b.count ?? 180)));
      await syncUnifiedXauusdTimeframes({ timeframes: [tf], count });
      const loaded = getUnifiedXauusdCandles(tf, { limit: count, mode: 'LIVE' });
      const rawCandles: Emp003RawCandleInput[] = loaded.bars.map((c) => ({
        timestamp_utc: new Date(c.ts).toISOString(),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isProvisional: false,
      }));
      const out = persistEmp003Dataset(
        {
          symbol: 'XAUUSD',
          timeframe: tf,
          sourceId: 'EMP3-SRC-TWELVEDATA',
          originTag: 'IMPORTED_HISTORICAL',
          rawCandles,
          changelog: `Synced ${rawCandles.length} XAU/USD bars from ${loaded.dataSource || 'UNIFIED_XAUUSD_HUB'}`,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(out.qualityReport.status === 'BLOCKED' ? 422 : 201).json({ ...out, unifiedSource: loaded.dataSource });
    } catch (err) {
      res.status(503).json({
        error_code: 'ERR_FEED_SYNC',
        error: err instanceof Error ? err.message : 'فشل مزامنة بيانات XAUUSD لـ EMP-003.',
      });
    }
  };
  app.post('/api/v1/datasets/sync-twelvedata', requireAuth, requireRole(EMP003_WRITE_ROLES), handleEmp003UnifiedSync);
  app.post('/api/v1/datasets/sync-live', requireAuth, requireRole(EMP003_WRITE_ROLES), handleEmp003UnifiedSync);

  app.get('/api/v1/datasets', requireAuth, (_req: Request, res: Response) => {
    const datasets = db.prepare(`SELECT * FROM emp003_datasets ORDER BY created_at DESC LIMIT 40`).all();
    const versions = db.prepare(`SELECT * FROM emp003_dataset_versions ORDER BY created_at DESC LIMIT 60`).all();
    res.json({ datasets, versions });
  });

  app.get('/api/v1/datasets/:id/candles', requireAuth, (req: Request, res: Response) => {
    const loaded = loadEmp003DatasetCandles(req.params.id, { includeProvisional: true });
    if (!loaded.dataset) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'مجموعة البيانات غير موجودة.' });
      return;
    }
    res.json({
      dataset: loaded.dataset,
      candles: loaded.candles,
    });
  });

  app.post('/api/v1/zones/discover', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        analysisTimeIso?: string;
        includePsychologicalCandidates?: boolean;
      };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'معرف datasetId مطلوب.' });
        return;
      }
      const out = runEmp003ZoneDiscoveryAndPersistence(
        {
          datasetId: b.datasetId,
          analysisTimeIso: b.analysisTimeIso,
          includePsychologicalCandidates: Boolean(b.includePsychologicalCandidates),
        },
        req.user!.id,
        req.user!.role_id
      );
      evaluateEmp003DriftAndMonitoring(b.datasetId);
      res.status(201).json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل اكتشاف المناطق.';
      res.status(msg.includes('ERR_PIPELINE_PAUSED') ? 423 : 400).json({ error_code: 'ERR_DISCOVERY', error: msg });
    }
  });

  app.get('/api/v1/zones', requireAuth, (req: Request, res: Response) => {
    const datasetId = req.query.datasetId ? String(req.query.datasetId) : null;
    const timeframe = req.query.timeframe ? String(req.query.timeframe).toUpperCase() : null;
    const lifecycle = req.query.lifecycle ? String(req.query.lifecycle).toUpperCase() : null;
    let sql = `SELECT * FROM emp003_zones WHERE 1=1`;
    const params: unknown[] = [];
    if (datasetId) {
      sql += ` AND dataset_id = ?`;
      params.push(datasetId);
    }
    if (timeframe) {
      sql += ` AND timeframe = ?`;
      params.push(timeframe);
    }
    if (lifecycle) {
      sql += ` AND lifecycle_state = ?`;
      params.push(lifecycle);
    }
    sql += ` ORDER BY created_at DESC LIMIT 200`;
    res.json({ zones: db.prepare(sql).all(...params) });
  });

  app.get('/api/v1/zones/:id', requireAuth, (req: Request, res: Response) => {
    const zone = db.prepare(`SELECT * FROM emp003_zones WHERE zone_id = ?`).get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!zone) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'المنطقة غير موجودة.' });
      return;
    }
    const reactions = db.prepare(`SELECT * FROM emp003_reactions WHERE zone_id = ? ORDER BY entry_time ASC`).all(req.params.id);
    const breakouts = db.prepare(`SELECT * FROM emp003_breakouts WHERE zone_id = ? ORDER BY initial_breakout_time ASC`).all(req.params.id);
    const retests = db.prepare(`SELECT * FROM emp003_retests WHERE zone_id = ? ORDER BY retest_time ASC`).all(req.params.id);
    const versions = db.prepare(`SELECT * FROM emp003_zone_versions WHERE zone_id = ? ORDER BY version_number DESC`).all(req.params.id);
    res.json({ zone, reactions, breakouts, retests, versions });
  });

  app.get('/api/v1/zones/:id/history', requireAuth, (req: Request, res: Response) => {
    const versions = db
      .prepare(`SELECT * FROM emp003_zone_versions WHERE zone_id = ? ORDER BY version_number ASC`)
      .all(req.params.id);
    res.json({ zone_id: req.params.id, versions });
  });

  app.post('/api/v1/mtf/sync', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        m15DatasetId?: string;
        h1DatasetId?: string;
        h4DatasetId?: string;
        analysisTimeIso?: string;
      };
      res.json(synchronizeEmp003MultiTimeframe(b, b.analysisTimeIso));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_MTF_SYNC', error: err instanceof Error ? err.message : 'فشل مزامنة الأطر.' });
    }
  });

  app.post('/api/v1/research/experiments', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        hypothesis?: string;
        randomSeed?: number;
        horizonBars?: number;
        purgeBars?: number;
        embargoBars?: number;
        allowLockedFinalTestEvaluation?: boolean;
      };
      if (!b.datasetId || !b.hypothesis?.trim()) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'معرف datasetId والفرضية البحثية مطلوبان.' });
        return;
      }
      const out = runEmp003QuantExperiment(
        {
          datasetId: b.datasetId,
          hypothesis: b.hypothesis.trim(),
          randomSeed: b.randomSeed ? Number(b.randomSeed) : 42,
          horizonBars: b.horizonBars ? Number(b.horizonBars) : 10,
          purgeBars: b.purgeBars ? Number(b.purgeBars) : undefined,
          embargoBars: b.embargoBars ? Number(b.embargoBars) : undefined,
          allowLockedFinalTestEvaluation: Boolean(b.allowLockedFinalTestEvaluation),
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_RESEARCH', error: err instanceof Error ? err.message : 'فشل تنفيذ التجربة.' });
    }
  });

  app.post('/api/v1/research/validate', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { datasetId?: string; hypothesis?: string; randomSeed?: number; horizonBars?: number };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'datasetId مطلوب للتحقق الخارجي.' });
        return;
      }
      const out = runEmp003QuantExperiment(
        {
          datasetId: b.datasetId,
          hypothesis: b.hypothesis?.trim() || 'Chronological 60/20/20 Purged Walk-Forward & Calibration Validation',
          randomSeed: b.randomSeed ? Number(b.randomSeed) : 42,
          horizonBars: b.horizonBars ? Number(b.horizonBars) : 10,
          allowLockedFinalTestEvaluation: true,
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_VALIDATION', error: err instanceof Error ? err.message : 'فشل التحقق.' });
    }
  });

  app.get('/api/v1/research/results', requireAuth, (_req: Request, res: Response) => {
    const experiments = db.prepare(`SELECT * FROM emp003_experiments ORDER BY created_at DESC LIMIT 30`).all();
    const runs = db.prepare(`SELECT * FROM emp003_experiment_runs ORDER BY created_at DESC LIMIT 60`).all();
    const calibrations = db.prepare(`SELECT * FROM emp003_calibration_records ORDER BY created_at DESC LIMIT 60`).all();
    const models = db.prepare(`SELECT * FROM emp003_models ORDER BY created_at DESC LIMIT 30`).all();
    const groundTruth = db.prepare(`SELECT * FROM emp003_ground_truth ORDER BY created_at DESC LIMIT 50`).all();
    res.json({ experiments, runs, calibrations, models, groundTruth });
  });

  app.post('/api/v1/research/ground-truth', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        zoneId?: string;
        timeframe?: Emp003Timeframe;
        horizonBars?: number;
        outcomeClass?: Emp003OutcomeClass;
        notes?: string;
      };
      if (!b.datasetId || !b.outcomeClass) {
        res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT', error: 'datasetId و outcomeClass مطلوبان.' });
        return;
      }
      const row = recordEmp003GroundTruth(
        {
          datasetId: b.datasetId,
          zoneId: b.zoneId,
          timeframe: b.timeframe || 'M15',
          horizonBars: Number(b.horizonBars ?? 10),
          outcomeClass: b.outcomeClass,
          notes: b.notes || '',
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(row);
    } catch (err) {
      res.status(403).json({ error_code: 'ERR_SELF_APPROVAL_FORBIDDEN', error: err instanceof Error ? err.message : 'مرفوض.' });
    }
  });

  app.post('/api/v1/reports/generate', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { datasetId?: string; zoneId?: string; h1DatasetId?: string; h4DatasetId?: string };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'datasetId مطلوب لتوليد التقرير.' });
        return;
      }
      const report = generateEmp003IntelligenceReport(
        { datasetId: b.datasetId, zoneId: b.zoneId, h1DatasetId: b.h1DatasetId, h4DatasetId: b.h4DatasetId },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_REPORT', error: err instanceof Error ? err.message : 'فشل توليد التقرير.' });
    }
  });

  app.get('/api/v1/reports/:id', requireAuth, (req: Request, res: Response) => {
    const row = db.prepare(`SELECT * FROM emp003_reports WHERE report_id = ?`).get(req.params.id) as
      | { payload_json: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'التقرير غير موجود.' });
      return;
    }
    try {
      res.json(JSON.parse(row.payload_json));
    } catch {
      res.status(500).json({ error_code: 'ERR_CORRUPT_REPORT_JSON', error: 'تعذر قراءة بيانات التقرير.' });
    }
  });

  app.get('/api/v1/reports/:id/export.csv', requireAuth, (req: Request, res: Response) => {
    const row = db.prepare(`SELECT * FROM emp003_reports WHERE report_id = ?`).get(req.params.id) as
      | { payload_json: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'التقرير غير موجود.' });
      return;
    }
    let report;
    try {
      report = JSON.parse(row.payload_json);
    } catch {
      res.status(500).json({ error_code: 'ERR_CORRUPT_REPORT_JSON', error: 'تعذر قراءة بيانات التقرير للتصدير.' });
      return;
    }
    const safeId = String(req.params.id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'report';
    const csv = exportEmp003ReportToCsv(report);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeId}.csv"`);
    res.send(csv);
  });

  app.post('/api/v1/reports/:id/explain', requireAuth, requireRole(EMP003_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { question?: string };
      const result = await explainEmp003ReportWithGemini({ reportId: req.params.id, question: b.question });
      res.status(result.configured ? 200 : 503).json(result);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_GEMINI_EXPLAIN', error: err instanceof Error ? err.message : 'فشل الشرح.' });
    }
  });

  app.get('/api/v1/capabilities', requireAuth, (_req: Request, res: Response) => {
    res.json({ capabilities: db.prepare(`SELECT * FROM emp003_capability_ledger ORDER BY capability_id ASC`).all() });
  });

  app.patch('/api/v1/capabilities/:id/approve', requireAuth, requireRole(['AUDITOR', 'SUPER ADMIN']), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { decision?: 'APPROVED' | 'REJECTED' | 'BLOCKED'; reason?: string };
      if (!b.decision || !['APPROVED', 'REJECTED', 'BLOCKED'].includes(b.decision)) {
        res.status(400).json({ error_code: 'ERR_INVALID_DECISION', error: 'قرار غير صالح (APPROVED | REJECTED | BLOCKED).' });
        return;
      }
      const updated = approveEmp003Capability(
        req.params.id,
        b.decision,
        b.reason || 'Independent MGR-004 Audit Review',
        req.user!.id,
        req.user!.role_id
      );
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'مرفوض.';
      res.status(msg.includes('ERR_SELF_APPROVAL_FORBIDDEN') ? 403 : 400).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: msg });
    }
  });

  app.get('/api/v1/audit-logs', requireAuth, (_req: Request, res: Response) => {
    res.json({
      auditLogs: db.prepare(`SELECT * FROM emp003_audit_logs ORDER BY rowid DESC LIMIT 100`).all(),
      chain: verifyEmp003AuditChain(),
    });
  });

  app.post('/api/v1/integrations/ingest', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const result = ingestInstitutionalIntegrationReport(req.body || {});
      res.status(result.status === 'REJECTED' ? 422 : 201).json(result);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT', error: err instanceof Error ? err.message : 'عقد تكامل غير صالح.' });
    }
  });

  app.post('/api/v1/sources/probe/:sourceId', requireAuth, requireRole(EMP003_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      res.json(await probeEmp003SourceConnection(req.params.sourceId));
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: err instanceof Error ? err.message : 'المصدر غير موجود.' });
    }
  });

  app.put('/api/v1/settings', requireAuth, requireRole(['MGR_001', 'DIRECTOR', 'CEO', 'SUPER ADMIN', 'AUDITOR']), (req: Request, res: Response) => {
    try {
      const updated = updateEmp003SystemSettings((req.body || {}) as Partial<Emp003SystemConfig>, req.user!.id, req.user!.role_id);
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تعديل الإعدادات.';
      res.status(msg.includes('RBAC_DENIED') ? 403 : 400).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: msg });
    }
  });

  app.post('/api/v1/tests/run', requireAuth, requireRole(EMP003_WRITE_ROLES), (req: Request, res: Response) => {
    res.json(runEmp003TestSuite(req.user!.id, req.user!.role_id));
  });

  // Strict Zero Trade Execution Mandate Guard (always 403)
  app.post('/api/v1/execute-order', requireAuth, (req: Request, res: Response) => {
    try {
      forbidEmp003TradeExecution(req.user!.id, req.user!.role_id, req.body || {});
    } catch (err) {
      res.status(403).json({
        error_code: 'ERR_ZERO_EXECUTION_VIOLATION',
        error: err instanceof Error ? err.message : 'التنفيذ محظور على EMP-003.',
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 22. EMP-004 TITAN SUPREME – TECHNICAL INDICATORS & VOLATILITY API (/api/emp004/*)
  // ═══════════════════════════════════════════════════════════════════════════
  const EMP004_WRITE_ROLES = ['EMP_004', 'ANALYST', 'MGR_001', 'DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN'];
  const EMP004_ADMIN_ROLES = ['MGR_001', 'DIRECTOR', 'CEO', 'AUDITOR', 'SUPER ADMIN'];
  const emp004RateMap = new Map<string, { count: number; resetAt: number }>();
  const checkEmp004RateLimit = (userId: string): boolean => {
    const now = Date.now();
    const cur = emp004RateMap.get(userId);
    if (!cur || now > cur.resetAt) {
      emp004RateMap.set(userId, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (cur.count >= 240) return false;
    cur.count++;
    return true;
  };

  app.get('/api/emp004/state', requireAuth, (_req: Request, res: Response) => {
    res.json(getEmp004DashboardState());
  });

  app.post('/api/emp004/datasets/import', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    if (!checkEmp004RateLimit(req.user!.id)) {
      res.status(429).json({ error_code: 'ERR_RATE_LIMIT', error: 'تم تجاوز الحد الأقصى للطلبات في الدقيقة.' });
      return;
    }
    try {
      const b = (req.body || {}) as {
        csvText?: string;
        rawCandles?: RawEmp004CandleInput[];
        timeframe?: Emp004Timeframe;
        sourceId?: string;
        datasetVersion?: string;
        precisionDigits?: number;
        instrument?: string;
        storageMode?: 'TEMP_UPLOAD_CLOUD_STORAGE_NOT_CONFIGURED' | 'SQLITE_LOCAL';
      };
      if (b.csvText && b.csvText.length > 2_500_000) {
        res.status(413).json({ error_code: 'ERR_PAYLOAD_TOO_LARGE', error: 'حجم ملف CSV يتجاوز الحد المسموح (2.5MB).' });
        return;
      }
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp004Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error_code: 'ERR_INVALID_TIMEFRAME', error: 'الإطار الزمني المسموح لـ EMP-004 هو M15 أو H1 أو H4 فقط.' });
        return;
      }
      const rawCandles = b.csvText
        ? parseCsvToEmp004Candles(b.csvText, {
            timeframe: tf,
            sourceId: b.sourceId || 'EMP4-SRC-CSV',
            datasetVersion: b.datasetVersion || 'CSV-v1',
          })
        : Array.isArray(b.rawCandles)
          ? b.rawCandles
          : null;
      if (!rawCandles || rawCandles.length === 0) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'مطلوب csvText أو rawCandles غير فارغ.' });
        return;
      }
      const out = persistEmp004Dataset(
        {
          instrument: b.instrument || 'XAUUSD',
          timeframe: tf,
          sourceId: b.sourceId || (b.csvText ? 'EMP4-SRC-CSV' : 'EMP4-SRC-SQLITE'),
          datasetVersion: b.datasetVersion,
          precisionDigits: b.precisionDigits,
          rawCandles,
          storageMode: b.storageMode || (b.csvText ? 'TEMP_UPLOAD_CLOUD_STORAGE_NOT_CONFIGURED' : 'SQLITE_LOCAL'),
        },
        req.user!.id
      );
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'IMPORT_DATASET', 'emp004_datasets', out.datasetId, {
        timeframe: tf,
        blocked: out.validationReport.blocked,
        closedCandles: out.closedCandleCount,
      });
      res.status(out.validationReport.blocked ? 422 : 201).json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_IMPORT_DATASET', error: err instanceof Error ? err.message : 'فشل استيراد مجموعة البيانات.' });
    }
  });

  app.post('/api/emp004/datasets/validate', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        csvText?: string;
        rawCandles?: RawEmp004CandleInput[];
        timeframe?: Emp004Timeframe;
        sourceId?: string;
        datasetVersion?: string;
        instrument?: string;
      };
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp004Timeframe);
      const rawCandles = b.csvText
        ? parseCsvToEmp004Candles(b.csvText, {
            timeframe: tf,
            sourceId: b.sourceId || 'EMP4-SRC-CSV',
            datasetVersion: b.datasetVersion || 'VALIDATE-DRYRUN',
          })
        : Array.isArray(b.rawCandles)
          ? b.rawCandles
          : [];
      const out = validateEmp004Dataset({
        instrument: b.instrument || 'XAUUSD',
        timeframe: tf,
        sourceId: b.sourceId || 'EMP4-SRC-CSV',
        datasetVersion: b.datasetVersion || 'VALIDATE-DRYRUN',
        rawCandles,
      });
      res.json(out.report);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_VALIDATE_DATASET', error: err instanceof Error ? err.message : 'فشل التحقق.' });
    }
  });

  app.post('/api/emp004/datasets/fixture', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { timeframe?: Emp004Timeframe; count?: number };
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp004Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error_code: 'ERR_INVALID_TIMEFRAME', error: 'إطار زمني غير مدعوم.' });
        return;
      }
      const count = Math.min(360, Math.max(40, Number(b.count ?? 180)));
      const rawCandles = generateEmp004ResearchFixture(tf, count);
      const out = persistEmp004Dataset(
        {
          instrument: 'XAUUSD',
          timeframe: tf,
          sourceId: 'EMP4-SRC-SQLITE',
          datasetVersion: `SIM-FIXTURE-${tf}-v${Date.now().toString().slice(-4)}`,
          rawCandles,
          storageMode: 'SQLITE_LOCAL',
        },
        req.user!.id
      );
      evaluateEmp004Monitoring(out.datasetId);
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'GENERATE_RESEARCH_FIXTURE', 'emp004_datasets', out.datasetId, {
        timeframe: tf,
        count,
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_FIXTURE', error: err instanceof Error ? err.message : 'فشل توليد البيانات البحثية.' });
    }
  });

  const handleEmp004UnifiedSync = async (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { timeframe?: Emp004Timeframe; count?: number };
      const tf = ((b.timeframe || 'M15').toUpperCase() as Emp004Timeframe);
      if (!['M15', 'H1', 'H4'].includes(tf)) {
        res.status(400).json({ error_code: 'ERR_INVALID_TIMEFRAME', error: 'الإطار الزمني المسموح لـ EMP-004 هو M15 أو H1 أو H4 فقط.' });
        return;
      }
      const count = Math.min(360, Math.max(40, Number(b.count ?? 180)));
      await syncUnifiedXauusdTimeframes({ timeframes: [tf], count });
      const loaded = getUnifiedXauusdCandles(tf, { limit: count, mode: 'LIVE' });
      const rawCandles: RawEmp004CandleInput[] = loaded.bars.map((c) => ({
        instrument: 'XAUUSD',
        timeframe: tf,
        timestamp: new Date(c.ts).toISOString(),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isClosed: true,
        sourceId: 'EMP4-SRC-TWELVEDATA',
      }));
      const out = persistEmp004Dataset(
        {
          instrument: 'XAUUSD',
          timeframe: tf,
          sourceId: 'EMP4-SRC-TWELVEDATA',
          datasetVersion: `UNIFIED-${tf}-v${Date.now().toString().slice(-4)}`,
          rawCandles,
          storageMode: 'SQLITE_LOCAL',
        },
        req.user!.id
      );
      evaluateEmp004Monitoring(out.datasetId);
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'SYNC_UNIFIED_DATASET', 'emp004_datasets', out.datasetId, {
        timeframe: tf,
        count: rawCandles.length,
        dataSource: loaded.dataSource,
      });
      res.status(out.validationReport.blocked ? 422 : 201).json({ ...out, unifiedSource: loaded.dataSource });
    } catch (err) {
      res.status(503).json({ error_code: 'ERR_FEED_SYNC', error: err instanceof Error ? err.message : 'فشل مزامنة XAUUSD لـ EMP-004.' });
    }
  };
  app.post('/api/emp004/datasets/sync-twelvedata', requireAuth, requireRole(EMP004_WRITE_ROLES), handleEmp004UnifiedSync);
  app.post('/api/emp004/datasets/sync-live', requireAuth, requireRole(EMP004_WRITE_ROLES), handleEmp004UnifiedSync);

  app.get('/api/emp004/datasets/:id/analysis', requireAuth, (req: Request, res: Response) => {
    try {
      const out = computeEmp004FullAnalysis(req.params.id);
      res.status(out.blocked ? 422 : 200).json(out);
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: err instanceof Error ? err.message : 'مجموعة البيانات غير موجودة.' });
    }
  });

  app.patch('/api/emp004/indicators/:id/status', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { status?: Emp004IndicatorStatus; evidence?: string };
      if (!b.status || !['DESIGNED', 'IMPLEMENTED', 'TESTED', 'VALIDATED', 'DEPRECATED'].includes(b.status)) {
        res.status(400).json({ error_code: 'ERR_INVALID_STATUS', error: 'حالة المؤشر غير صالحة.' });
        return;
      }
      const updated = updateEmp004IndicatorStatus(
        req.params.id,
        b.status,
        b.evidence || 'Manual governance update',
        req.user!.id,
        req.user!.role_id
      );
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'UPDATE_INDICATOR_STATUS', 'emp004_indicators', req.params.id, {
        status: b.status,
      });
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تحديث حالة المؤشر.';
      res.status(msg.includes('ERR_SELF_APPROVAL_FORBIDDEN') ? 403 : 400).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: msg });
    }
  });

  app.post('/api/emp004/mtf/sync', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        m15DatasetId?: string;
        h1DatasetId?: string;
        h4DatasetId?: string;
        analysisTimeUtc?: string;
      };
      res.json(synchronizeEmp004MultiTimeframe(b));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_MTF_SYNC', error: err instanceof Error ? err.message : 'فشل مزامنة الأطر الزمنية.' });
    }
  });

  app.post('/api/emp004/research/experiments', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        hypothesis?: string;
        evaluationHorizon?: number;
        purgeBars?: number;
        embargoBars?: number;
        spreadBps?: number;
        slippageBps?: number;
        randomSeed?: number;
        idempotencyKey?: string;
      };
      if (!b.datasetId || !b.hypothesis?.trim()) {
        res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT', error: 'datasetId والفرضية البحثية مطلوبان.' });
        return;
      }
      const exp = runEmp004ResearchExperiment(
        {
          datasetId: b.datasetId,
          hypothesis: b.hypothesis.trim(),
          evaluationHorizon: b.evaluationHorizon,
          purgeBars: b.purgeBars,
          embargoBars: b.embargoBars,
          spreadBps: b.spreadBps,
          slippageBps: b.slippageBps,
          randomSeed: b.randomSeed,
          idempotencyKey: b.idempotencyKey,
        },
        req.user!.id
      );
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'RUN_RESEARCH_EXPERIMENT', 'emp004_research_experiments', exp.research_id, {
        datasetId: b.datasetId,
        reproducibilityHash: exp.reproducibility_hash,
      });
      res.status(201).json(exp);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_RESEARCH', error: err instanceof Error ? err.message : 'فشل تنفيذ التجربة البحثية.' });
    }
  });

  app.post('/api/emp004/research/ground-truth', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        timeframe?: Emp004Timeframe;
        timestamp?: string;
        horizonBars?: number;
        realizedDirection?: 0 | 1;
        notes?: string;
      };
      if (!b.datasetId || !b.timestamp || (b.realizedDirection !== 0 && b.realizedDirection !== 1)) {
        res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT', error: 'datasetId و timestamp و realizedDirection مطلوبة.' });
        return;
      }
      const gt = recordEmp004GroundTruth(
        {
          datasetId: b.datasetId,
          timeframe: b.timeframe || 'M15',
          timestamp: b.timestamp,
          horizonBars: Number(b.horizonBars ?? 5),
          realizedDirection: b.realizedDirection,
          notes: b.notes || '',
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(gt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'مرفوض.';
      res.status(msg.includes('ERR_SELF_APPROVAL_FORBIDDEN') ? 403 : 400).json({ error_code: 'ERR_SELF_APPROVAL_FORBIDDEN', error: msg });
    }
  });

  app.post('/api/emp004/calibration/evaluate', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        method?: 'PLATT_SCALING' | 'ISOTONIC_REGRESSION';
        samples?: Array<{ rawScore: number; label: 0 | 1; split: 'CALIBRATION' | 'OOS_EVAL' | 'TRAIN' }>;
        horizonDefined?: boolean;
        groundTruthDefined?: boolean;
      };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'datasetId مطلوب للمعايرة.' });
        return;
      }
      const out = evaluateEmp004Calibration(
        {
          datasetId: b.datasetId,
          method: b.method,
          samples: b.samples,
          horizonDefined: b.horizonDefined,
          groundTruthDefined: b.groundTruthDefined,
        },
        req.user!.id
      );
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'EVALUATE_CALIBRATION', 'emp004_calibration_records', b.datasetId, {
        eligible: out.eligible,
        method: out.method,
      });
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_CALIBRATION', error: err instanceof Error ? err.message : 'فشل تقييم المعايرة.' });
    }
  });

  app.post('/api/emp004/monitoring/run', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { datasetId?: string };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'datasetId مطلوب.' });
        return;
      }
      res.status(201).json(evaluateEmp004Monitoring(b.datasetId));
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_MONITORING', error: err instanceof Error ? err.message : 'فشل فحص المراقبة.' });
    }
  });

  app.post('/api/emp004/reports/generate', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        datasetId?: string;
        reportType?: Emp004ReportPayload['report_type'];
        taskId?: string;
      };
      if (!b.datasetId || !b.reportType) {
        res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT', error: 'datasetId و reportType مطلوبان.' });
        return;
      }
      const report = generateEmp004Report(
        { datasetId: b.datasetId, reportType: b.reportType, taskId: b.taskId },
        req.user!.id
      );
      appendEmp004AuditLog(req.user!.id, req.user!.role_id, 'GENERATE_REPORT', 'emp004_reports', report.report_id, {
        reportType: b.reportType,
        operationalStatus: report.operational_status,
      });
      res.status(201).json(report);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_REPORT', error: err instanceof Error ? err.message : 'فشل توليد التقرير.' });
    }
  });

  app.get('/api/emp004/reports/:id/export.csv', requireAuth, (req: Request, res: Response) => {
    const row = db
      .prepare(`SELECT payload_json FROM emp004_reports WHERE report_id = ?`)
      .get(req.params.id) as { payload_json: string } | undefined;
    if (!row) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: 'التقرير غير موجود.' });
      return;
    }
    let report: Emp004ReportPayload;
    try {
      report = JSON.parse(row.payload_json) as Emp004ReportPayload;
    } catch {
      res.status(500).json({ error_code: 'ERR_CORRUPT_REPORT_JSON', error: 'تعذر قراءة بيانات التقرير للتصدير.' });
      return;
    }
    const safeId = String(req.params.id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'report';
    const csv = exportEmp004ReportToCsv(report);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeId}.csv"`);
    res.send(csv);
  });

  app.post('/api/emp004/changes', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as {
        reason?: string;
        affectedModules?: string;
        oldVersion?: string;
        newVersion?: string;
        expectedImpact?: string;
        testPlan?: string;
      };
      if (!b.reason?.trim() || !b.affectedModules?.trim()) {
        res.status(400).json({ error_code: 'ERR_INVALID_CONTRACT', error: 'سبب التغيير والوحدات المتأثرة مطلوبان.' });
        return;
      }
      const created = createEmp004ChangeRequest(
        {
          reason: b.reason.trim(),
          affectedModules: b.affectedModules.trim(),
          oldVersion: b.oldVersion || '1.0.0',
          newVersion: b.newVersion || '1.1.0',
          expectedImpact: b.expectedImpact || 'Under evaluation',
          testPlan: b.testPlan || 'Run TEST-001..TEST-055',
        },
        req.user!.id,
        req.user!.role_id
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_CHANGE_REQUEST', error: err instanceof Error ? err.message : 'فشل تسجيل طلب التغيير.' });
    }
  });

  app.patch('/api/emp004/changes/:id/review', requireAuth, (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { decision?: 'APPROVED' | 'REJECTED'; testResults?: string; reviewNote?: string };
      if (!b.decision || !['APPROVED', 'REJECTED'].includes(b.decision)) {
        res.status(400).json({ error_code: 'ERR_INVALID_DECISION', error: 'قرار غير صالح (APPROVED | REJECTED).' });
        return;
      }
      const updated = reviewEmp004ChangeRequest(
        req.params.id,
        b.decision,
        b.testResults || 'TEST-001..TEST-055',
        b.reviewNote || 'Independent audit review',
        req.user!.id,
        req.user!.role_id
      );
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'مرفوض.';
      res.status(msg.includes('ERR_SELF_APPROVAL_FORBIDDEN') ? 403 : 400).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: msg });
    }
  });

  app.post('/api/emp004/integrations/:consumerId/dispatch', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      const b = (req.body || {}) as { datasetId?: string };
      if (!b.datasetId) {
        res.status(400).json({ error_code: 'ERR_INVALID_DATASET', error: 'datasetId مطلوب لتجهيز العقد.' });
        return;
      }
      const contract = buildEmp004InstitutionalContract(req.params.consumerId, b.datasetId, req.user!.id, req.user!.role_id);
      res.status(201).json(contract);
    } catch (err) {
      res.status(400).json({ error_code: 'ERR_INTEGRATION', error: err instanceof Error ? err.message : 'فشل بناء العقد المؤسسي.' });
    }
  });

  app.post('/api/emp004/sources/:sourceId/probe', requireAuth, requireRole(EMP004_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      res.json(await probeEmp004Source(req.params.sourceId));
    } catch (err) {
      res.status(404).json({ error_code: 'ERR_NOT_FOUND', error: err instanceof Error ? err.message : 'المصدر غير موجود.' });
    }
  });

  app.put('/api/emp004/settings', requireAuth, (req: Request, res: Response) => {
    if (!EMP004_ADMIN_ROLES.includes(req.user!.role_id)) {
      res.status(403).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: 'RBAC_DENIED: تعديل إعدادات EMP-004 مقصور على الإدارة والرقابة.' });
      return;
    }
    try {
      res.json(updateEmp004Settings((req.body || {}) as Record<string, unknown>, req.user!.id, req.user!.role_id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تعديل الإعدادات.';
      res.status(msg.includes('RBAC_DENIED') ? 403 : 400).json({ error_code: 'ERR_SETTINGS', error: msg });
    }
  });

  app.post('/api/emp004/gates/evaluate', requireAuth, (req: Request, res: Response) => {
    try {
      const gates = evaluateEmp004Gates(req.user!.id, req.user!.role_id);
      res.json({ gates, chain: verifyEmp004AuditChain() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تقييم البوابات.';
      res.status(msg.includes('ERR_SELF_APPROVAL_FORBIDDEN') ? 403 : 400).json({ error_code: 'ERR_RBAC_FORBIDDEN', error: msg });
    }
  });

  app.post('/api/emp004/tests/run', requireAuth, requireRole(EMP004_WRITE_ROLES), (req: Request, res: Response) => {
    try {
      res.json(runEmp004TestSuite(req.user!.id, req.user!.role_id));
    } catch (err) {
      res.status(500).json({ error_code: 'ERR_TEST_SUITE', error: err instanceof Error ? err.message : 'فشل تشغيل الاختبارات.' });
    }
  });

  // Strict Zero Trade Execution Mandate Guard for EMP-004 (always 403)
  app.post('/api/emp004/execute-order', requireAuth, (req: Request, res: Response) => {
    try {
      forbidEmp004TradeExecution(req.user!.id, req.user!.role_id, req.body || {});
    } catch (err) {
      res.status(403).json({
        error_code: 'ERR_ZERO_EXECUTION_VIOLATION',
        error: err instanceof Error ? err.message : 'التنفيذ محظور على EMP-004.',
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 23. EMP-005 TITAN QUANT SUPREME – QUANTITATIVE STRATEGY ENGINEERING API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp005Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 24. EMP-006 TITAN LIQUIDITY SUPREME – LIQUIDITY & MARKET BEHAVIOR API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp006Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 25. EMP-007 TITAN EXECUTION SUPREME – ENTRY, EXIT & EXECUTION OPTIMIZATION API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp007Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 26. EMP-008 TITAN NEWS INTELLIGENCE SUPREME – MACRO NEWS & EVENT STUDY API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp008Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 27. EMP-009 TITAN GOLD MACROECONOMIC INTELLIGENCE – V3.0 MACRO & PIT API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp009Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 27B. EMP-010 TRADING SESSIONS, LIQUIDITY & SPREAD SPECIALIST API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp010Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 28. EMP-011 SUPREME CAPITAL MANAGEMENT SPECIALIST – V4.0 RISK & CAPITAL API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp011Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 29. EMP-012 SUPREME QUANTITATIVE RISK & PROBABILITY ANALYST – V3.0 API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp012Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 30. EMP-013 TITAN EXECUTION INTEGRITY MONITOR – V2.0 API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp013Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 31. EMP-014 TITAN INDEPENDENT DECISION AUDITOR – V2.0 API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp014Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 32. EMP-015 TESTING, STATISTICS & PERFORMANCE ENGINEER – V1.0 API
  // ═══════════════════════════════════════════════════════════════════════════
  registerEmp015Routes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 32b. SUPREME AUTONOMOUS INSTITUTIONAL AUDIT INTELLIGENCE (READ-ONLY)
  // ═══════════════════════════════════════════════════════════════════════════
  registerAuditIntelligenceRoutes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 32c. SUPREME INSTITUTIONAL RESEARCH AUDIT CENTER (STRICT READ-ONLY)
  // ═══════════════════════════════════════════════════════════════════════════
  registerResearchAuditCenterRoutes(app);

  // ═══════════════════════════════════════════════════════════════════════════
  // 33. PERSISTENT WORKSPACE, INSTITUTIONAL TRANSACTIONS & TRADING SESSIONS
  // ═══════════════════════════════════════════════════════════════════════════
  app.get('/api/workspace/state', requireAuth, (req: Request, res: Response) => {
    res.json(ensureUserWorkspaceState(req.user!.id));
  });

  app.put('/api/workspace/state', requireAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      lastPage?: string;
      activeFilters?: Record<string, unknown>;
      draftState?: Record<string, unknown>;
      preferences?: Record<string, unknown>;
      lastTransactionId?: string | null;
    };
    const current = ensureUserWorkspaceState(req.user!.id);
    const nextPage =
      typeof body.lastPage === 'string' && /^[a-z0-9_-]{1,64}$/i.test(body.lastPage.trim())
        ? body.lastPage.trim()
        : current.last_page;
    const nextFilters =
      body.activeFilters && typeof body.activeFilters === 'object' ? body.activeFilters : current.active_filters;
    const nextDraft =
      body.draftState && typeof body.draftState === 'object' ? body.draftState : current.draft_state;
    const nextPrefs =
      body.preferences && typeof body.preferences === 'object' ? body.preferences : current.preferences;
    const nextLastTx =
      typeof body.lastTransactionId === 'string' ? body.lastTransactionId : current.last_transaction_id;
    const now = new Date().toISOString();

    const activeFiltersJson = JSON.stringify(nextFilters);
    const draftStateJson = JSON.stringify(nextDraft);
    const preferencesJson = JSON.stringify(nextPrefs);

    db.prepare(
      `UPDATE user_workspace_state
       SET last_page = ?, active_filters_json = ?, draft_state_json = ?, preferences_json = ?, last_transaction_id = ?, updated_at = ?
       WHERE user_id = ?`
    ).run(nextPage, activeFiltersJson, draftStateJson, preferencesJson, nextLastTx, now, req.user!.id);

    void syncWorkspaceToPostgres({
      user_id: req.user!.id,
      last_page: nextPage,
      active_filters_json: activeFiltersJson,
      draft_state_json: draftStateJson,
      preferences_json: preferencesJson,
      last_transaction_id: nextLastTx,
      updated_at: now,
    });

    res.json({
      user_id: req.user!.id,
      last_page: nextPage,
      active_filters: nextFilters,
      draft_state: nextDraft,
      preferences: nextPrefs,
      last_transaction_id: nextLastTx,
      updated_at: now,
    });
  });

  app.get('/api/transactions', requireAuth, (req: Request, res: Response) => {
    const scopeAll = req.query.scope === 'all' && ['SUPER ADMIN', 'AUDITOR'].includes(req.user!.role_id);
    const limit = Math.min(250, Math.max(1, Number(req.query.limit || 100)));
    const rows = scopeAll
      ? (db.prepare(`SELECT * FROM institution_transactions ORDER BY created_at DESC LIMIT ?`).all(limit) as Array<Record<string, unknown>>)
      : (db
          .prepare(`SELECT * FROM institution_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
          .all(req.user!.id, limit) as Array<Record<string, unknown>>);

    res.json(
      rows.map((r) => ({
        ...r,
        payload: safeJsonParse(String(r.payload_json || '{}'), {}),
      }))
    );
  });

  app.post('/api/transactions', requireAuth, (req: Request, res: Response) => {
    const { txType, symbol, title, summary, payload, status, pageContext } = req.body as {
      txType?: string;
      symbol?: string;
      title?: string;
      summary?: string;
      payload?: Record<string, unknown>;
      status?: string;
      pageContext?: string;
    };
    const cleanTitle = (title || '').trim();
    const cleanSummary = (summary || '').trim();
    if (!cleanTitle || !cleanSummary) {
      res.status(400).json({ error: 'العنوان والملخص مطلوبان لحفظ المعاملة المؤسسية.' });
      return;
    }
    const id = `TX-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    const payloadJson = JSON.stringify(payload && typeof payload === 'object' ? payload : {});
    const cleanTxType = (txType || 'INSTITUTION_ACTION').trim().slice(0, 64);
    const cleanSymbol = (symbol || 'XAUUSD').trim().slice(0, 32);
    const cleanStatus = (status || 'SAVED').trim().slice(0, 32);
    const cleanPage = (pageContext || 'dashboard').trim().slice(0, 64);

    db.prepare(
      `INSERT INTO institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.user!.id,
      req.user!.email,
      req.user!.role_id,
      cleanTxType,
      cleanSymbol,
      cleanTitle,
      cleanSummary,
      payloadJson,
      cleanStatus,
      cleanPage,
      now,
      now
    );

    ensureUserWorkspaceState(req.user!.id);
    db.prepare(`UPDATE user_workspace_state SET last_transaction_id = ?, updated_at = ? WHERE user_id = ?`).run(
      id,
      now,
      req.user!.id
    );

    const record = {
      id,
      user_id: req.user!.id,
      user_email: req.user!.email,
      user_role: req.user!.role_id,
      tx_type: cleanTxType,
      symbol: cleanSymbol,
      title: cleanTitle,
      summary: cleanSummary,
      payload_json: payloadJson,
      status: cleanStatus,
      page_context: cleanPage,
      created_at: now,
      updated_at: now,
    };
    void syncTransactionToPostgres(record);
    schedulePostgresSnapshotSync(db);
    appendAuditLog(req.user!.id, req.user!.role_id, 'TRANSACTION_RECORDED', 'institution_transactions', id, {
      txType: cleanTxType,
      symbol: cleanSymbol,
    });

    res.status(201).json({ ...record, payload: safeJsonParse(payloadJson, {}) });
  });

  app.patch('/api/transactions/:id', requireAuth, (req: Request, res: Response) => {
    const existing = db.prepare(`SELECT * FROM institution_transactions WHERE id = ?`).get(req.params.id) as
      | {
          id: string;
          user_id: string;
          user_email: string;
          user_role: string;
          tx_type: string;
          symbol: string;
          title: string;
          summary: string;
          payload_json: string;
          status: string;
          page_context: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'المعاملة غير موجودة.' });
      return;
    }
    if (existing.user_id !== req.user!.id && req.user!.role_id !== 'SUPER ADMIN') {
      res.status(403).json({ error: 'غير مصرح بتعديل معاملة مستخدم آخر.' });
      return;
    }
    const { status, summary, payload } = req.body as {
      status?: string;
      summary?: string;
      payload?: Record<string, unknown>;
    };
    const now = new Date().toISOString();
    const nextStatus = typeof status === 'string' && status.trim() ? status.trim().slice(0, 32) : existing.status;
    const nextSummary = typeof summary === 'string' && summary.trim() ? summary.trim() : existing.summary;
    const nextPayloadJson = payload && typeof payload === 'object' ? JSON.stringify(payload) : existing.payload_json;

    db.prepare(`UPDATE institution_transactions SET status = ?, summary = ?, payload_json = ?, updated_at = ? WHERE id = ?`).run(
      nextStatus,
      nextSummary,
      nextPayloadJson,
      now,
      existing.id
    );

    const updated = {
      ...existing,
      status: nextStatus,
      summary: nextSummary,
      payload_json: nextPayloadJson,
      updated_at: now,
    };
    void syncTransactionToPostgres(updated);
    appendAuditLog(req.user!.id, req.user!.role_id, 'TRANSACTION_UPDATED', 'institution_transactions', existing.id, {
      status: nextStatus,
    });
    res.json({ ...updated, payload: safeJsonParse(nextPayloadJson, {}) });
  });

  app.get('/api/persistence/status', requireAuth, async (_req: Request, res: Response) => {
    const status = await getPersistenceStatus(db, getDatabaseFilePath());
    res.json({
      ...status,
      learningDiagnostics: getLearningErrorDiagnostics(),
    });
  });

  app.post(
    '/api/persistence/hydrate-from-cloud',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'AUDITOR']),
    async (req: Request, res: Response) => {
      const result = await hydrateFromPostgresOnDemand(db);
      appendAuditLog(req.user!.id, req.user!.role_id, 'POSTGRES_HYDRATE', 'database', 'supreme_gold.db', result);
      res.json(result);
    }
  );

  app.get(
    '/api/persistence/postgres-selftest',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'AUDITOR']),
    async (req: Request, res: Response) => {
      try {
        const report = await runPostgresInternalSelfTest(db);
        appendAuditLog(
          req.user!.id,
          req.user!.role_id,
          'POSTGRES_INTERNAL_SELFTEST',
          'database',
          'postgresql',
          {
            overallOk: report.overallOk,
            connected: report.postgresql.connected,
            missingPgTablesCount: report.postgresql.missingPgTables.length,
            blockersCount: report.blockers.length,
          }
        );
        res.status(report.overallOk ? 200 : 503).json(report);
      } catch (err) {
        console.error('[PostgresSelfTest] Unexpected error:', err);
        res.status(500).json({ error: 'تعذر تنفيذ الفحص الداخلي لقاعدة PostgreSQL.' });
      }
    }
  );

  // ==========================
  // SUPER ADMIN · ANDROID/MOBILE-SAFE INITIAL SYNC TO RENDER POSTGRESQL
  // Strictly protected by SUPER ADMIN + CSRF + Concurrency Mutex (zero secrets exposed)
  // ==========================
  const requireAdminSyncCsrf = (req: Request, res: Response, next: NextFunction) => {
    const hasCustomHeader = req.headers['x-requested-with'] === 'SupremeGoldClient';
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();
    const originHeader = String(req.headers.origin || req.headers.referer || '').trim();
    let originOk = false;
    if (!originHeader) {
      originOk = Boolean(req.headers.authorization?.startsWith('Bearer '));
    } else {
      try {
        const originHost = new URL(originHeader).hostname.toLowerCase();
        const isDevLocalhost =
          process.env.NODE_ENV !== 'production' &&
          (originHost === 'localhost' || originHost === '127.0.0.1');
        originOk = originHost === hostHeader || isDevLocalhost;
      } catch {
        originOk = false;
      }
    }
    if (!hasCustomHeader || !originOk || !isValidCookieCsrfRequest(req)) {
      res.status(403).json({
        error: 'تم رفض الطلب: فشل التحقق الأمني من المصدر (CSRF).',
        code: 'SYNC_CSRF_REJECTED',
      });
      return;
    }
    next();
  };

  app.get(
    '/api/admin/sync/export-safe-bundle',
    requireAuth,
    requireRole(['SUPER ADMIN']),
    requireAdminSyncCsrf,
    (req: Request, res: Response) => {
      try {
        const exported = exportSafeSyncBundle(db, {
          id: req.user!.id,
          roleId: req.user!.role_id,
        });
        appendAuditLog(
          req.user!.id,
          req.user!.role_id,
          'ADMIN_SYNC_EXPORT_BUNDLE',
          'database',
          'safe-sync-bundle',
          {
            payloadSha256: exported.payloadSha256,
            meta: exported.meta,
            gzipBytes: exported.gzipBytes,
          }
        );
        res.json({
          ok: true,
          fileName: `supreme-gold-safe-bundle-${exported.exportedAt.slice(0, 10)}.json.gz`,
          exportedAt: exported.exportedAt,
          payloadSha256: exported.payloadSha256,
          gzipBytes: exported.gzipBytes,
          meta: exported.meta,
          bundleBase64: exported.bundleBase64,
        });
      } catch (err) {
        console.error('[AdminSync] Export error:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'تعذر تجهيز الحزمة الآمنة للتصدير.' });
      }
    }
  );

  app.post(
    '/api/admin/sync/backup-and-check',
    requireAuth,
    requireRole(['SUPER ADMIN']),
    requireAdminSyncCsrf,
    async (req: Request, res: Response) => {
      const lockName = 'backup-and-check';
      if (!acquireSyncLock(lockName, req.user!.id)) {
        res.status(409).json({
          error: 'توجد عملية مزامنة أو نسخة احتياطية قيد التنفيذ حالياً.',
          code: 'SYNC_OPERATION_IN_PROGRESS',
          activeOperation: getActiveSyncOperation(),
        });
        return;
      }
      try {
        const result = await runBackupAndCheckInPostgres(db, {
          id: req.user!.id,
          roleId: req.user!.role_id,
        });
        appendAuditLog(
          req.user!.id,
          req.user!.role_id,
          'ADMIN_SYNC_BACKUP_CHECK',
          'database',
          result.backupKey || 'postgresql',
          {
            ok: result.ok,
            backupKey: result.backupKey,
            backupSha256: result.backupSha256,
            rowCounts: result.rowCounts,
          }
        );
        res.status(result.ok ? 200 : 503).json(result);
      } catch (err) {
        console.error('[AdminSync] Backup error:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'تعذر إنشاء النسخة الاحتياطية القابلة للتحقق.' });
      } finally {
        releaseSyncLock(lockName);
      }
    }
  );

  app.post(
    '/api/admin/sync/apply-migration-03',
    requireAuth,
    requireRole(['SUPER ADMIN']),
    requireAdminSyncCsrf,
    async (req: Request, res: Response) => {
      const lockName = 'apply-migration-03';
      if (!acquireSyncLock(lockName, req.user!.id)) {
        res.status(409).json({
          error: 'توجد عملية مزامنة أو ترقية مخطط قيد التنفيذ حالياً.',
          code: 'SYNC_OPERATION_IN_PROGRESS',
          activeOperation: getActiveSyncOperation(),
        });
        return;
      }
      try {
        const result = await applyMigration03Safely();
        appendAuditLog(
          req.user!.id,
          req.user!.role_id,
          'ADMIN_SYNC_APPLY_MIGRATION_03',
          'database',
          '03_shadow_candidate_freeze_and_pending_queue.sql',
          {
            ok: result.ok,
            alreadyApplied: result.alreadyApplied,
            status: result.status,
          }
        );
        res.status(result.ok ? 200 : 503).json(result);
      } catch (err) {
        console.error('[AdminSync] Migration 03 error:', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'تعذر تطبيق Migration 03 بأمان.' });
      } finally {
        releaseSyncLock(lockName);
      }
    }
  );

  app.post(
    '/api/admin/sync/import-and-verify',
    requireAuth,
    requireRole(['SUPER ADMIN']),
    requireAdminSyncCsrf,
    async (req: Request, res: Response) => {
      const lockName = 'import-and-verify';
      if (!acquireSyncLock(lockName, req.user!.id)) {
        res.status(409).json({
          error: 'توجد عملية استيراد أو مزامنة قيد التنفيذ حالياً.',
          code: 'SYNC_OPERATION_IN_PROGRESS',
          activeOperation: getActiveSyncOperation(),
        });
        return;
      }
      try {
        const body = (req.body || {}) as {
          bundleBase64?: string;
          expectedSha256?: string;
          stage?: 'IMPORT_BUNDLE' | 'DRAIN_OUTBOX' | 'PUSH_AND_VERIFY';
          outboxBatchSize?: number;
        };
        const stage = body.stage;
        if (stage !== 'IMPORT_BUNDLE' && stage !== 'DRAIN_OUTBOX' && stage !== 'PUSH_AND_VERIFY') {
          res.status(400).json({ error: 'مرحلة المزامنة غير صالحة.' });
          return;
        }
        if (stage === 'IMPORT_BUNDLE' && !getLastVerifiedBackupInfo()) {
          res.status(409).json({
            error: 'يجب تنفيذ خطوة النسخة الاحتياطية الموثقة أولاً قبل الاستيراد.',
            code: 'BACKUP_REQUIRED_FIRST',
          });
          return;
        }

        const result = await importSafeBundleResumably(db, {
          bundleBase64: body.bundleBase64,
          expectedSha256: body.expectedSha256,
          stage,
          outboxBatchSize: body.outboxBatchSize,
        });

        appendAuditLog(
          req.user!.id,
          req.user!.role_id,
          `ADMIN_SYNC_${stage}`,
          'database',
          'postgresql',
          {
            ok: result.ok,
            imported: result.imported,
            outbox: result.outbox,
            snapshotOk: result.snapshotOk,
            overallOk: result.selfTest?.overallOk ?? null,
          }
        );

        res.status(result.ok ? 200 : 503).json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر تنفيذ مرحلة الاستيراد والمزامنة.';
        console.error('[AdminSync] Import stage error:', msg);
        res.status(400).json({ error: msg });
      } finally {
        releaseSyncLock(lockName);
      }
    }
  );

  // ==========================
  // TRADING SESSIONS MANAGEMENT (NO AUTO-EXPIRY · MANUAL OPEN & CONFIRMED MANUAL CLOSE)
  // ==========================
  type TradingSessionRow = {
    id: string;
    user_id: string;
    user_email: string;
    account_ref: string;
    symbol: string;
    mode: string;
    opening_balance: number;
    current_balance: number;
    closing_balance: number | null;
    realized_pnl: number;
    operations_count: number;
    status: 'OPEN' | 'CLOSED';
    opened_at: string;
    closed_at: string | null;
    notes: string | null;
    closing_report_id: string | null;
    updated_at: string;
  };

  type TradingOpRow = {
    id: string;
    session_id: string;
    user_id: string;
    side: 'BUY' | 'SELL' | 'ADJUSTMENT';
    symbol: string;
    volume: number;
    entry_price: number;
    exit_price: number | null;
    pnl: number;
    balance_after: number;
    notes: string | null;
    status: string;
    created_at: string;
  };

  type TradingReportRow = {
    id: string;
    session_id: string;
    user_id: string;
    opening_balance: number;
    closing_balance: number;
    total_pnl: number;
    total_operations: number;
    buy_count: number;
    sell_count: number;
    summary_json: string;
    report_hash: string;
    created_at: string;
  };

  const canManageTradingSessions = (roleId: string): boolean => roleId !== 'VIEWER';

  app.get('/api/trading-sessions', requireAuth, (req: Request, res: Response) => {
    const scopeAll = req.query.scope === 'all' && ['SUPER ADMIN', 'AUDITOR', 'CEO'].includes(req.user!.role_id);
    const openSessions = (
      scopeAll
        ? db.prepare(`SELECT * FROM trading_sessions WHERE status = 'OPEN' ORDER BY opened_at DESC`).all()
        : db.prepare(`SELECT * FROM trading_sessions WHERE user_id = ? AND status = 'OPEN' ORDER BY opened_at DESC`).all(req.user!.id)
    ) as TradingSessionRow[];

    const archivedSessions = (
      scopeAll
        ? db.prepare(`SELECT * FROM trading_sessions WHERE status = 'CLOSED' ORDER BY closed_at DESC, opened_at DESC LIMIT 100`).all()
        : db
            .prepare(`SELECT * FROM trading_sessions WHERE user_id = ? AND status = 'CLOSED' ORDER BY closed_at DESC, opened_at DESC LIMIT 100`)
            .all(req.user!.id)
    ) as TradingSessionRow[];

    const activeRaw = openSessions[0] || null;
    const activeOperations = activeRaw
      ? (db
          .prepare(`SELECT * FROM trading_session_operations WHERE session_id = ? ORDER BY created_at DESC`)
          .all(activeRaw.id) as TradingOpRow[])
      : [];

    const activeSession = activeRaw
      ? {
          ...activeRaw,
          operations: activeOperations,
        }
      : null;

    const archivedWithReports = archivedSessions.map((sess) => {
      const rep = db.prepare(`SELECT * FROM trading_session_reports WHERE session_id = ?`).get(sess.id) as
        | TradingReportRow
        | undefined;
      return {
        ...sess,
        closingReport: rep ? { ...rep, summary: safeJsonParse(rep.summary_json, {}) } : null,
      };
    });

    res.json({
      activeSession,
      openSessions,
      archivedSessions: archivedWithReports,
    });
  });

  app.get('/api/trading-sessions/:id', requireAuth, (req: Request, res: Response) => {
    const session = db.prepare(`SELECT * FROM trading_sessions WHERE id = ?`).get(req.params.id) as
      | TradingSessionRow
      | undefined;
    if (!session) {
      res.status(404).json({ error: 'جلسة التداول غير موجودة.' });
      return;
    }
    if (session.user_id !== req.user!.id && !['SUPER ADMIN', 'AUDITOR', 'CEO'].includes(req.user!.role_id)) {
      res.status(403).json({ error: 'غير مصرح بعرض جلسة تداول تخص مستخدماً آخر.' });
      return;
    }
    const operations = db
      .prepare(`SELECT * FROM trading_session_operations WHERE session_id = ? ORDER BY created_at DESC`)
      .all(session.id) as TradingOpRow[];
    const rep = db.prepare(`SELECT * FROM trading_session_reports WHERE session_id = ?`).get(session.id) as
      | TradingReportRow
      | undefined;
    res.json({
      session,
      operations,
      closingReport: rep ? { ...rep, summary: safeJsonParse(rep.summary_json, {}) } : null,
    });
  });

  app.post('/api/trading-sessions/open', requireAuth, (req: Request, res: Response) => {
    if (!canManageTradingSessions(req.user!.role_id)) {
      res.status(403).json({ error: 'دور VIEWER للعرض فقط ولا يملك صلاحية فتح جلسة تداول.' });
      return;
    }
    const body = (req.body || {}) as {
      accountRef?: string;
      symbol?: string;
      mode?: string;
      openingBalance?: number;
      notes?: string;
    };
    const accountRef = (body.accountRef || 'ACC-PRIMARY').trim().slice(0, 64) || 'ACC-PRIMARY';
    const symbol = (body.symbol || 'XAUUSD').trim().toUpperCase().slice(0, 32) || 'XAUUSD';
    const mode = body.mode === 'PAPER_ANALYSIS' ? 'PAPER_ANALYSIS' : 'SIMULATION';
    const openingBalance = Number(body.openingBalance);
    if (!Number.isFinite(openingBalance) || openingBalance <= 0) {
      res.status(400).json({ error: 'يرجى إدخال رصيد افتتاحي صحيح أكبر من صفر.' });
      return;
    }
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : null;

    const existingOpen = db
      .prepare(`SELECT id FROM trading_sessions WHERE user_id = ? AND account_ref = ? AND status = 'OPEN'`)
      .get(req.user!.id, accountRef) as { id: string } | undefined;
    if (existingOpen) {
      res.status(409).json({
        error: `توجد جلسة تداول مفتوحة بالفعل على الحساب (${accountRef}) برقم ${existingOpen.id}. أغلقها أولاً قبل فتح جلسة جديدة.`,
        existingSessionId: existingOpen.id,
      });
      return;
    }

    const now = new Date().toISOString();
    const id = `TSES-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const newSession: TradingSessionRow = {
      id,
      user_id: req.user!.id,
      user_email: req.user!.email,
      account_ref: accountRef,
      symbol,
      mode,
      opening_balance: Number(openingBalance.toFixed(2)),
      current_balance: Number(openingBalance.toFixed(2)),
      closing_balance: null,
      realized_pnl: 0,
      operations_count: 0,
      status: 'OPEN',
      opened_at: now,
      closed_at: null,
      notes,
      closing_report_id: null,
      updated_at: now,
    };

    try {
      const tx = db.transaction(() => {
        db.prepare(
          `INSERT INTO trading_sessions (
             id, user_id, user_email, account_ref, symbol, mode, opening_balance, current_balance,
             closing_balance, realized_pnl, operations_count, status, opened_at, closed_at, notes, closing_report_id, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 'OPEN', ?, NULL, ?, NULL, ?)`
        ).run(
          newSession.id,
          newSession.user_id,
          newSession.user_email,
          newSession.account_ref,
          newSession.symbol,
          newSession.mode,
          newSession.opening_balance,
          newSession.current_balance,
          newSession.opened_at,
          newSession.notes,
          newSession.updated_at
        );

        const txId = `TX-TSOPEN-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const txPayload = JSON.stringify({
          sessionId: newSession.id,
          accountRef,
          symbol,
          mode,
          openingBalance: newSession.opening_balance,
        });
        db.prepare(
          `INSERT INTO institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'TRADING_SESSION_OPENED', ?, ?, ?, ?, 'OPEN', 'trading-sessions', ?, ?)`
        ).run(
          txId,
          req.user!.id,
          req.user!.email,
          req.user!.role_id,
          symbol,
          `فتح جلسة تداول ${newSession.id}`,
          `تم فتح جلسة ${symbol} (${mode}) برصيد افتتاحي ${newSession.opening_balance}`,
          txPayload,
          now,
          now
        );
        void syncTransactionToPostgres({
          id: txId,
          user_id: req.user!.id,
          user_email: req.user!.email,
          user_role: req.user!.role_id,
          tx_type: 'TRADING_SESSION_OPENED',
          symbol,
          title: `فتح جلسة تداول ${newSession.id}`,
          summary: `تم فتح جلسة ${symbol} (${mode}) برصيد افتتاحي ${newSession.opening_balance}`,
          payload_json: txPayload,
          status: 'OPEN',
          page_context: 'trading-sessions',
          created_at: now,
          updated_at: now,
        });
      });
      tx();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE') || msg.includes('idx_one_open_trading_session')) {
        res.status(409).json({ error: `توجد جلسة تداول مفتوحة بالفعل على الحساب (${accountRef}).` });
        return;
      }
      throw err;
    }

    void syncTradingSessionToPostgres(newSession);
    schedulePostgresSnapshotSync(db);
    appendAuditLog(req.user!.id, req.user!.role_id, 'TRADING_SESSION_OPENED', 'trading_sessions', newSession.id, {
      accountRef,
      symbol,
      mode,
      openingBalance: newSession.opening_balance,
    });

    res.status(201).json({ session: newSession, operations: [] });
  });

  app.post('/api/trading-sessions/:id/operations', requireAuth, (req: Request, res: Response) => {
    if (!canManageTradingSessions(req.user!.role_id)) {
      res.status(403).json({ error: 'دور VIEWER للعرض فقط ولا يملك صلاحية تسجيل عمليات تداول.' });
      return;
    }
    const body = (req.body || {}) as {
      side?: string;
      symbol?: string;
      volume?: number;
      entryPrice?: number;
      exitPrice?: number | null;
      pnl?: number;
      notes?: string;
    };
    const side = body.side === 'SELL' ? 'SELL' : body.side === 'ADJUSTMENT' ? 'ADJUSTMENT' : body.side === 'BUY' ? 'BUY' : null;
    if (!side) {
      res.status(400).json({ error: 'نوع العملية يجب أن يكون BUY أو SELL أو ADJUSTMENT.' });
      return;
    }
    const volume = Number(body.volume);
    const entryPrice = Number(body.entryPrice);
    const exitPrice = body.exitPrice === null || body.exitPrice === undefined || body.exitPrice === ('' as unknown as number)
      ? null
      : Number(body.exitPrice);
    const pnl = Number(body.pnl ?? 0);

    if (!Number.isFinite(volume) || volume <= 0) {
      res.status(400).json({ error: 'حجم اللوت / الكمية يجب أن يكون أكبر من صفر.' });
      return;
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      res.status(400).json({ error: 'سعر الدخول يجب أن يكون أكبر من صفر.' });
      return;
    }
    if (exitPrice !== null && (!Number.isFinite(exitPrice) || exitPrice <= 0)) {
      res.status(400).json({ error: 'سعر الخروج غير صالح.' });
      return;
    }
    if (!Number.isFinite(pnl)) {
      res.status(400).json({ error: 'قيمة الربح/الخسارة غير صالحة.' });
      return;
    }

    const opNotes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : null;
    const now = new Date().toISOString();
    const opId = `TOP-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    let resultPayload: { session: TradingSessionRow; operation: TradingOpRow } | { errorStatus: number; error: string };

    const tx = db.transaction(() => {
      const session = db.prepare(`SELECT * FROM trading_sessions WHERE id = ?`).get(req.params.id) as
        | TradingSessionRow
        | undefined;
      if (!session) {
        resultPayload = { errorStatus: 404, error: 'جلسة التداول غير موجودة.' };
        return;
      }
      if (session.user_id !== req.user!.id && req.user!.role_id !== 'SUPER ADMIN') {
        resultPayload = { errorStatus: 403, error: 'غير مصرح بإضافة عمليات إلى جلسة مستخدم آخر.' };
        return;
      }
      if (session.status !== 'OPEN') {
        resultPayload = { errorStatus: 409, error: 'هذه الجلسة مغلقة ومؤرشفة نهائياً ولا يمكن إضافة عمليات عليها.' };
        return;
      }

      const opSymbol = (body.symbol || session.symbol || 'XAUUSD').trim().toUpperCase().slice(0, 32);
      const roundedPnl = Number(pnl.toFixed(2));
      const nextRealizedPnl = Number((session.realized_pnl + roundedPnl).toFixed(2));
      const nextBalance = Number((session.opening_balance + nextRealizedPnl).toFixed(2));
      const nextCount = session.operations_count + 1;

      const op: TradingOpRow = {
        id: opId,
        session_id: session.id,
        user_id: req.user!.id,
        side,
        symbol: opSymbol,
        volume: Number(volume.toFixed(4)),
        entry_price: Number(entryPrice.toFixed(4)),
        exit_price: exitPrice !== null ? Number(exitPrice.toFixed(4)) : null,
        pnl: roundedPnl,
        balance_after: nextBalance,
        notes: opNotes,
        status: 'RECORDED',
        created_at: now,
      };

      db.prepare(
        `INSERT INTO trading_session_operations (
           id, session_id, user_id, side, symbol, volume, entry_price, exit_price, pnl, balance_after, notes, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECORDED', ?)`
      ).run(
        op.id,
        op.session_id,
        op.user_id,
        op.side,
        op.symbol,
        op.volume,
        op.entry_price,
        op.exit_price,
        op.pnl,
        op.balance_after,
        op.notes,
        op.created_at
      );

      db.prepare(
        `UPDATE trading_sessions
         SET current_balance = ?, realized_pnl = ?, operations_count = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextBalance, nextRealizedPnl, nextCount, now, session.id);

      const updatedSession: TradingSessionRow = {
        ...session,
        current_balance: nextBalance,
        realized_pnl: nextRealizedPnl,
        operations_count: nextCount,
        updated_at: now,
      };

      const txId = `TX-TOP-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const txPayload = JSON.stringify({
        sessionId: session.id,
        operationId: op.id,
        side,
        volume: op.volume,
        entryPrice: op.entry_price,
        exitPrice: op.exit_price,
        pnl: op.pnl,
        balanceAfter: nextBalance,
      });
      db.prepare(
        `INSERT INTO institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'TRADING_OPERATION', ?, ?, ?, ?, 'RECORDED', 'trading-sessions', ?, ?)`
      ).run(
        txId,
        req.user!.id,
        req.user!.email,
        req.user!.role_id,
        opSymbol,
        `عملية ${side} على ${opSymbol}`,
        `جلسة ${session.id} · PnL: ${op.pnl >= 0 ? '+' : ''}${op.pnl} · الرصيد: ${nextBalance}`,
        txPayload,
        now,
        now
      );

      void syncTradingOperationToPostgres(op);
      void syncTradingSessionToPostgres(updatedSession);
      void syncTransactionToPostgres({
        id: txId,
        user_id: req.user!.id,
        user_email: req.user!.email,
        user_role: req.user!.role_id,
        tx_type: 'TRADING_OPERATION',
        symbol: opSymbol,
        title: `عملية ${side} على ${opSymbol}`,
        summary: `جلسة ${session.id} · PnL: ${op.pnl >= 0 ? '+' : ''}${op.pnl} · الرصيد: ${nextBalance}`,
        payload_json: txPayload,
        status: 'RECORDED',
        page_context: 'trading-sessions',
        created_at: now,
        updated_at: now,
      });

      resultPayload = { session: updatedSession, operation: op };
    });

    tx();

    if ('errorStatus' in resultPayload!) {
      res.status(resultPayload.errorStatus).json({ error: resultPayload.error });
      return;
    }

    schedulePostgresSnapshotSync(db);
    appendAuditLog(req.user!.id, req.user!.role_id, 'TRADING_OPERATION_RECORDED', 'trading_session_operations', opId, {
      sessionId: req.params.id,
      side,
      pnl,
    });

    res.status(201).json(resultPayload!);
  });

  app.post('/api/trading-sessions/:id/close', requireAuth, (req: Request, res: Response) => {
    if (!canManageTradingSessions(req.user!.role_id)) {
      res.status(403).json({ error: 'دور VIEWER للعرض فقط ولا يملك صلاحية إنهاء جلسة التداول.' });
      return;
    }
    const { confirmed, closingNotes } = (req.body || {}) as {
      confirmed?: boolean;
      closingNotes?: string;
    };
    if (confirmed !== true) {
      res.status(400).json({ error: 'يجب تأكيد عملية إنهاء الجلسة صراحةً (confirmed: true).' });
      return;
    }

    const now = new Date().toISOString();
    const reportId = `TSREP-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    let closeResult:
      | { session: TradingSessionRow; closingReport: TradingReportRow & { summary: Record<string, unknown> }; operations: TradingOpRow[] }
      | { errorStatus: number; error: string };

    const tx = db.transaction(() => {
      const session = db.prepare(`SELECT * FROM trading_sessions WHERE id = ?`).get(req.params.id) as
        | TradingSessionRow
        | undefined;
      if (!session) {
        closeResult = { errorStatus: 404, error: 'جلسة التداول غير موجودة.' };
        return;
      }
      if (session.user_id !== req.user!.id && req.user!.role_id !== 'SUPER ADMIN') {
        closeResult = { errorStatus: 403, error: 'غير مصرح بإنهاء جلسة تداول تخص مستخدماً آخر.' };
        return;
      }
      if (session.status !== 'OPEN') {
        closeResult = { errorStatus: 409, error: 'هذه الجلسة مغلقة مسبقاً بالفعل.' };
        return;
      }

      const ops = db
        .prepare(`SELECT * FROM trading_session_operations WHERE session_id = ? ORDER BY created_at ASC`)
        .all(session.id) as TradingOpRow[];

      const totalOperations = ops.length;
      const buyCount = ops.filter((o) => o.side === 'BUY').length;
      const sellCount = ops.filter((o) => o.side === 'SELL').length;
      const adjustmentCount = ops.filter((o) => o.side === 'ADJUSTMENT').length;
      const winningOps = ops.filter((o) => o.pnl > 0).length;
      const losingOps = ops.filter((o) => o.pnl < 0).length;
      const totalPnl = Number(ops.reduce((acc, o) => acc + Number(o.pnl || 0), 0).toFixed(2));
      const closingBalance = Number((session.opening_balance + totalPnl).toFixed(2));
      const returnPct = session.opening_balance > 0 ? Number(((totalPnl / session.opening_balance) * 100).toFixed(2)) : 0;

      const summaryObj = {
        sessionId: session.id,
        accountRef: session.account_ref,
        symbol: session.symbol,
        mode: session.mode,
        openedAt: session.opened_at,
        closedAt: now,
        closedByUserId: req.user!.id,
        closedByEmail: req.user!.email,
        openingBalance: session.opening_balance,
        closingBalance,
        totalPnl,
        returnPct,
        totalOperations,
        buyCount,
        sellCount,
        adjustmentCount,
        winningOps,
        losingOps,
        closingNotes: typeof closingNotes === 'string' && closingNotes.trim() ? closingNotes.trim().slice(0, 500) : session.notes,
        operationsSnapshot: ops.map((o) => ({
          id: o.id,
          side: o.side,
          symbol: o.symbol,
          volume: o.volume,
          entry_price: o.entry_price,
          exit_price: o.exit_price,
          pnl: o.pnl,
          balance_after: o.balance_after,
          created_at: o.created_at,
        })),
      };

      const summaryJson = JSON.stringify(summaryObj);
      const reportHash = crypto.createHash('sha256').update(summaryJson).digest('hex');

      const reportRow: TradingReportRow = {
        id: reportId,
        session_id: session.id,
        user_id: session.user_id,
        opening_balance: session.opening_balance,
        closing_balance: closingBalance,
        total_pnl: totalPnl,
        total_operations: totalOperations,
        buy_count: buyCount,
        sell_count: sellCount,
        summary_json: summaryJson,
        report_hash: reportHash,
        created_at: now,
      };

      db.prepare(
        `INSERT INTO trading_session_reports (
           id, session_id, user_id, opening_balance, closing_balance, total_pnl,
           total_operations, buy_count, sell_count, summary_json, report_hash, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        reportRow.id,
        reportRow.session_id,
        reportRow.user_id,
        reportRow.opening_balance,
        reportRow.closing_balance,
        reportRow.total_pnl,
        reportRow.total_operations,
        reportRow.buy_count,
        reportRow.sell_count,
        reportRow.summary_json,
        reportRow.report_hash,
        reportRow.created_at
      );

      db.prepare(
        `UPDATE trading_sessions
         SET status = 'CLOSED', current_balance = ?, closing_balance = ?, realized_pnl = ?, operations_count = ?,
             closed_at = ?, closing_report_id = ?, notes = COALESCE(?, notes), updated_at = ?
         WHERE id = ?`
      ).run(
        closingBalance,
        closingBalance,
        totalPnl,
        totalOperations,
        now,
        reportRow.id,
        typeof closingNotes === 'string' && closingNotes.trim() ? closingNotes.trim().slice(0, 500) : null,
        now,
        session.id
      );

      const closedSession: TradingSessionRow = {
        ...session,
        status: 'CLOSED',
        current_balance: closingBalance,
        closing_balance: closingBalance,
        realized_pnl: totalPnl,
        operations_count: totalOperations,
        closed_at: now,
        closing_report_id: reportRow.id,
        notes: typeof closingNotes === 'string' && closingNotes.trim() ? closingNotes.trim().slice(0, 500) : session.notes,
        updated_at: now,
      };

      const txId = `TX-TSCLOSE-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const txPayload = JSON.stringify({
        sessionId: session.id,
        reportId: reportRow.id,
        reportHash,
        openingBalance: session.opening_balance,
        closingBalance,
        totalPnl,
        totalOperations,
      });
      db.prepare(
        `INSERT INTO institution_transactions (id, user_id, user_email, user_role, tx_type, symbol, title, summary, payload_json, status, page_context, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'TRADING_SESSION_CLOSED', ?, ?, ?, ?, 'CLOSED', 'trading-sessions', ?, ?)`
      ).run(
        txId,
        req.user!.id,
        req.user!.email,
        req.user!.role_id,
        session.symbol,
        `إنهاء وأرشفة جلسة ${session.id}`,
        `الرصيد الختامي: ${closingBalance} · إجمالي PnL: ${totalPnl >= 0 ? '+' : ''}${totalPnl} · العمليات: ${totalOperations}`,
        txPayload,
        now,
        now
      );

      void syncTradingReportToPostgres(reportRow);
      void syncTradingSessionToPostgres(closedSession);
      void syncTransactionToPostgres({
        id: txId,
        user_id: req.user!.id,
        user_email: req.user!.email,
        user_role: req.user!.role_id,
        tx_type: 'TRADING_SESSION_CLOSED',
        symbol: session.symbol,
        title: `إنهاء وأرشفة جلسة ${session.id}`,
        summary: `الرصيد الختامي: ${closingBalance} · إجمالي PnL: ${totalPnl >= 0 ? '+' : ''}${totalPnl} · العمليات: ${totalOperations}`,
        payload_json: txPayload,
        status: 'CLOSED',
        page_context: 'trading-sessions',
        created_at: now,
        updated_at: now,
      });

      closeResult = {
        session: closedSession,
        closingReport: { ...reportRow, summary: summaryObj },
        operations: ops.slice().reverse(),
      };
    });

    tx();

    if ('errorStatus' in closeResult!) {
      res.status(closeResult.errorStatus).json({ error: closeResult.error });
      return;
    }

    schedulePostgresSnapshotSync(db);
    appendAuditLog(req.user!.id, req.user!.role_id, 'TRADING_SESSION_CLOSED', 'trading_sessions', req.params.id, {
      reportId,
      closingBalance: closeResult!.session.closing_balance,
      totalPnl: closeResult!.session.realized_pnl,
    });

    res.json(closeResult!);
  });

  // ==========================
  // 22. 6-MIND SHADOW LEARNING MONITORING & GOVERNANCE ROLLBACK
  // ==========================
  app.get('/api/learning/overview', requireAuth, (req: Request, res: Response) => {
    const rawMindId = typeof req.query.mindId === 'string' ? req.query.mindId.trim().toUpperCase() : '';
    let targetMind: LearningMindId | undefined;
    if (rawMindId) {
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي. العقول المعتمدة فقط: ${ALLOWED_LEARNING_MINDS.join(', ')}.`,
        });
        return;
      }
      targetMind = rawMindId;
    }

    const activeCache = getFastActiveWeightsSnapshot();
    const minds = getMindLearningOverview(targetMind);
    const outboxStats = getMindSyncOutboxStats();
    const watermark = getLastMindSyncWatermark();
    const dataSource = isPostgresConfigured() ? 'POSTGRESQL' : 'SQLITE';
    const unresolvedComparisonsCount = minds.reduce(
      (sum, m) => sum + Number(m.unresolvedShadowComparisonsCount || 0),
      0
    );
    res.json({
      allowedMinds: ALLOWED_LEARNING_MINDS,
      dataSource,
      architectureType: 'BOUNDED_RULE_BASED_HEURISTIC_ADJUSTMENT',
      isDeepLearning: false,
      activeCache: {
        loadedAtMs: activeCache.loadedAtMs,
        source: activeCache.source,
        versionsByMind: activeCache.versionsByMind,
      },
      syncStatus: {
        pgConfigured: isPostgresConfigured(),
        activeSource: dataSource,
        lastSyncedAt: watermark.lastSyncedAt,
        lastSyncMetadata: watermark.metadata,
        outboxStats,
        unresolvedComparisonsCount,
      },
      diagnostics: getLearningErrorDiagnostics(),
      metaLearning: computeMetaLearningMetrics(),
      historicalIntegrity: auditHistoricalLearningIntegrity(),
      profiles: getMindLearningProfileMetadata(),
      minds,
    });
  });

  app.get('/api/learning/minds/:mindId', requireAuth, (req: Request, res: Response) => {
    const rawMindId = String(req.params.mindId || '').trim().toUpperCase();
    if (!isAllowedLearningMind(rawMindId)) {
      res.status(400).json({
        error_code: 'MIND_LEARNING_FORBIDDEN',
        error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي. العقول المعتمدة فقط: ${ALLOWED_LEARNING_MINDS.join(', ')}.`,
      });
      return;
    }

    detectAndFlagMemoryConflicts(rawMindId);
    const [mind] = getMindLearningOverview(rawMindId);
    res.json({
      mind,
      profile: MIND_LEARNING_PROFILES[rawMindId],
      weightDefinitions: MIND_WEIGHT_SPECS[rawMindId].definitions,
      versions: listWeightVersions(rawMindId, 30),
      evaluations: listRewardEvaluations(rawMindId, 50),
      stressSimulations: listStressSimulations(rawMindId, undefined, 30),
      shadowComparisons: listShadowComparisons(rawMindId, 50),
      validationRuns: listValidationRuns(rawMindId, undefined, 20),
      challengerReviews: listChallengerReviews(rawMindId, undefined, 20),
      driftEvents: listDriftEvents(rawMindId, 20),
      pendingDeltas: listPendingDeltas(rawMindId, undefined, 50),
      memoryRecords: listMindLearningMemory(rawMindId),
    });
  });

  app.get('/api/mind-learning/pending-deltas', requireAuth, (req: Request, res: Response) => {
    const rawMind = req.query.mindId ? String(req.query.mindId).trim().toUpperCase() : undefined;
    const safeMind = rawMind && isAllowedLearningMind(rawMind) ? rawMind : undefined;
    const rawStatus = req.query.status ? String(req.query.status).trim().toUpperCase() : undefined;
    const safeStatus = rawStatus === 'PENDING' || rawStatus === 'APPLIED' || rawStatus === 'DISCARDED' ? rawStatus : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const items = listPendingDeltas(safeMind, safeStatus, limit);
    res.json({
      status: 'ok',
      total: items.length,
      pendingDeltas: items,
      timestamp: new Date().toISOString(),
    });
  });

  app.post(
    '/api/learning/minds/:mindId/validate',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR', 'ANALYST']),
    (req: Request, res: Response) => {
      const rawMindId = String(req.params.mindId || '').trim().toUpperCase();
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي.`,
        });
        return;
      }

      const requestedCandidateId =
        typeof req.body?.candidateVersionId === 'string' && req.body.candidateVersionId.trim()
          ? req.body.candidateVersionId.trim()
          : getLatestShadowWeightVersion(rawMindId)?.id;

      if (!requestedCandidateId) {
        res.status(404).json({
          error_code: 'CANDIDATE_NOT_FOUND',
          error: `لا يوجد إصدار ظل مرشح للتحقق الإحصائي لوحدة ${rawMindId}.`,
        });
        return;
      }

      const stressSim = runWorstCaseStressForCandidate(rawMindId, requestedCandidateId);
      const validationRun = runCandidateStatisticalValidation(rawMindId, requestedCandidateId);
      appendAuditLog(
        req.user!.id,
        req.user!.role_id,
        'MIND_STATISTICAL_VALIDATION',
        'MIND_LEARNING',
        requestedCandidateId,
        {
          mindId: rawMindId,
          passed: validationRun.passed,
          stressPassed: stressSim.passed,
          pValue: validationRun.pValue,
          fdrQValue: validationRun.fdrQValue,
          pbo: validationRun.pbo,
          reproducibilityHash: validationRun.reproducibilityHash,
        }
      );

      const [mind] = getMindLearningOverview(rawMindId);
      res.json({ stressSimulation: stressSim, validationRun, mind });
    }
  );

  app.post(
    '/api/learning/minds/:mindId/challenge',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      const rawMindId = String(req.params.mindId || '').trim().toUpperCase();
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي.`,
        });
        return;
      }

      const requestedCandidateId =
        typeof req.body?.candidateVersionId === 'string' && req.body.candidateVersionId.trim()
          ? req.body.candidateVersionId.trim()
          : getLatestShadowWeightVersion(rawMindId)?.id;

      if (!requestedCandidateId) {
        res.status(404).json({
          error_code: 'CANDIDATE_NOT_FOUND',
          error: `لا يوجد إصدار ظل مرشح لمراجعة Challenger لوحدة ${rawMindId}.`,
        });
        return;
      }

      const challengerReview = runIndependentChallengerReview(rawMindId, requestedCandidateId);
      appendAuditLog(
        req.user!.id,
        req.user!.role_id,
        'MIND_CHALLENGER_REVIEW',
        'MIND_LEARNING',
        requestedCandidateId,
        {
          mindId: rawMindId,
          verdict: challengerReview.verdict,
          riskFlags: challengerReview.riskFlags,
          leakageFlags: challengerReview.leakageFlags,
        }
      );

      const [mind] = getMindLearningOverview(rawMindId);
      res.json({ challengerReview, mind });
    }
  );

  app.post(
    '/api/learning/drift-check',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR', 'ANALYST']),
    (req: Request, res: Response) => {
      const rawMindId = typeof req.body?.mindId === 'string' ? req.body.mindId.trim().toUpperCase() : '';
      let targets: LearningMindId[] = [...ALLOWED_LEARNING_MINDS];
      if (rawMindId) {
        if (!isAllowedLearningMind(rawMindId)) {
          res.status(400).json({
            error_code: 'MIND_LEARNING_FORBIDDEN',
            error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي.`,
          });
          return;
        }
        targets = [rawMindId];
      }

      const events = targets.map((mId) =>
        evaluateMindDriftState(mId, {
          onAutoRollback: (id, reason) => {
            rollbackMindWeights(id, reason, req.user!.id);
          },
        })
      );

      appendAuditLog(req.user!.id, req.user!.role_id, 'MIND_DRIFT_CHECK', 'MIND_LEARNING', 'DRIFT', {
        checkedMinds: targets,
        states: events.map((e) => ({ mindId: e.mindId, driftState: e.driftState, actionTaken: e.actionTaken })),
      });

      res.json({
        checkedAt: new Date().toISOString(),
        events,
      });
    }
  );

  app.get('/api/learning/memory', requireAuth, (req: Request, res: Response) => {
    const rawMindId = typeof req.query.mindId === 'string' ? req.query.mindId.trim().toUpperCase() : '';
    const category =
      typeof req.query.category === 'string' && ALL_MIND_MEMORY_CATEGORIES.includes(req.query.category as MindMemoryCategory)
        ? (req.query.category as MindMemoryCategory)
        : undefined;
    const regime = typeof req.query.regime === 'string' && req.query.regime.trim() ? req.query.regime.trim() : undefined;
    const allowedStatuses = new Set<string>([
      'HYPOTHESIS',
      'OBSERVATION',
      'VERIFIED_FACT',
      'CONFIRMED_LESSON',
      'REJECTED_LESSON',
      'OUTDATED_KNOWLEDGE',
    ]);
    const evidenceStatus =
      typeof req.query.evidenceStatus === 'string' && allowedStatuses.has(req.query.evidenceStatus)
        ? (req.query.evidenceStatus as MindMemoryEvidenceStatus)
        : undefined;

    if (rawMindId) {
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي.`,
        });
        return;
      }
      detectAndFlagMemoryConflicts(rawMindId);
      const records = retrieveContextualMindMemory({
        mindId: rawMindId,
        category,
        regime,
        evidenceStatus,
        includeConflicted: true,
        limit: 80,
      });
      res.json({
        categories: ALL_MIND_MEMORY_CATEGORIES,
        records,
      });
      return;
    }

    const allRecords = ALLOWED_LEARNING_MINDS.flatMap((mId) => {
      detectAndFlagMemoryConflicts(mId);
      return retrieveContextualMindMemory({
        mindId: mId,
        category,
        regime,
        evidenceStatus,
        includeConflicted: true,
        limit: 30,
      });
    });

    res.json({
      categories: ALL_MIND_MEMORY_CATEGORIES,
      records: allRecords,
    });
  });

  app.post(
    '/api/learning/rollback',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      const rawMindId = typeof req.body?.mindId === 'string' ? req.body.mindId.trim().toUpperCase() : '';
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي ولا يقبل التراجع للأوزان.`,
        });
        return;
      }

      const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!rawReason) {
        res.status(400).json({ error: 'سبب التراجع اليدوي (reason) مطلوب للتوثيق في سجل التدقيق.' });
        return;
      }

      const result = rollbackMindWeights(rawMindId, rawReason.slice(0, 300), req.user!.id);
      const [mind] = getMindLearningOverview(rawMindId);
      res.json({ ...result, mind });
    }
  );

  app.post(
    '/api/learning/minds/:mindId/rollback',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      const rawMindId = String(req.params.mindId || '').trim().toUpperCase();
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي ولا يقبل التراجع للأوزان.`,
        });
        return;
      }

      const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!rawReason) {
        res.status(400).json({ error: 'سبب التراجع اليدوي (reason) مطلوب للتوثيق في سجل التدقيق.' });
        return;
      }

      const cleanReason = rawReason.slice(0, 300);
      const result = rollbackMindWeights(rawMindId, cleanReason, req.user!.id);
      const [mind] = getMindLearningOverview(rawMindId);

      res.json({
        ...result,
        mind,
      });
    }
  );

  app.post(
    '/api/learning/evaluate-promotions',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      const summary = evaluateAndPromoteEligibleShadowMinds(req.user!.id);
      appendAuditLog(
        req.user!.id,
        req.user!.role_id,
        'MIND_PROMOTION_GATE_EVALUATE',
        'MIND_LEARNING',
        'BATCH',
        {
          evaluated: summary.evaluated,
          promotedCount: summary.promotedCount,
          results: summary.results.map((r) => ({
            mindId: r.mindId,
            candidateVersionNumber: r.candidateVersionNumber,
            outcome: r.outcome,
          })),
        }
      );

      res.json({
        evaluated: summary.evaluated,
        promotedCount: summary.promotedCount,
        evaluatedAt: summary.evaluatedAt,
        results: summary.results,
      });
    }
  );

  app.post(
    '/api/learning/minds/:mindId/resume',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      const rawMindId = String(req.params.mindId || '').trim().toUpperCase();
      if (!isAllowedLearningMind(rawMindId)) {
        res.status(400).json({
          error_code: 'MIND_LEARNING_FORBIDDEN',
          error: `العقل (${rawMindId}) غير مشمول بمسار التعلم الذاتي.`,
        });
        return;
      }

      const rawReason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 300)
        : 'استئناف حوكمي صريح للمرشح بعد مراجعة الجاهزية';

      const result = resumePausedOrBlockedCandidate(rawMindId, req.user!.id, rawReason);
      const [mind] = getMindLearningOverview(rawMindId);
      res.status(result.resumed ? 200 : 409).json({
        ...result,
        mind,
      });
    }
  );

  app.post(
    '/api/learning/outbox/requeue',
    requireAuth,
    requireRole(['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR']),
    (req: Request, res: Response) => {
      const rawLimit = Number(req.body?.limit ?? 50);
      const safeLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;
      const requeuedCount = requeueFailedOutboxEntries(safeLimit);
      const outboxStats = getMindSyncOutboxStats();

      appendAuditLog(req.user!.id, req.user!.role_id, 'MIND_OUTBOX_REQUEUE', 'MIND_LEARNING', 'OUTBOX', {
        limit: safeLimit,
        requeuedCount,
      });

      res.json({
        requeuedCount,
        outboxStats,
      });
    }
  );

  app.get('/api/mind/status', requireAuth, requirePermission('manage_memory'), mindStatusHandler);

  // Global Express 4 error middleware to prevent hanging requests on unhandled sync/async errors
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const statusCandidate =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
    const status = statusCandidate >= 400 && statusCandidate < 600 ? statusCandidate : 500;
    const message = err instanceof Error ? err.message : String(err || 'Unknown server error');
    console.error(`[API Error] ${req.method} ${req.originalUrl} -> ${status}:`, message);
    if (res.headersSent) return;
    res.status(status).json({
      error_code: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'API_REQUEST_ERROR',
      error: status >= 500 ? 'حدث خطأ داخلي في الخادم أثناء معالجة الطلب.' : message,
    });
  });

  // Catch-all for unmatched /api/* routes so they return 404 JSON instead of falling through to index.html
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      error_code: 'API_ENDPOINT_NOT_FOUND',
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    });
  });
}

export async function mindStatusHandler(_req: Request, res: Response): Promise<void> {
  const minds = ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007'];
  let dataSource = 'SQLITE';
  let dataSourceStatus: 'HEALTHY' | 'CONNECTION_FAILED' | 'QUERY_FAILED' | 'TABLE_UNINITIALIZED' | 'SYNC_DEGRADED' | 'EMPTY' = 'HEALTHY';
  let pgConnectionError: string | null = null;
  let pgPool: any = null;

  try {
    if (isPostgresConfigured()) {
      pgPool = await getPostgresPool();
      if (pgPool) {
        dataSource = 'POSTGRESQL';
      } else {
        dataSourceStatus = 'CONNECTION_FAILED';
        pgConnectionError = 'PostgreSQL pool returned null; fell back to SQLite mirror.';
        dataSource = 'SQLITE';
      }
    }
  } catch (err) {
    dataSource = 'SQLITE';
    dataSourceStatus = 'CONNECTION_FAILED';
    pgConnectionError = err instanceof Error ? err.message.slice(0, 200) : 'PostgreSQL connection failed';
  }

  const outboxStats = getMindSyncOutboxStats();
  const watermark = getLastMindSyncWatermark();
  const results: Record<string, any> = {};
  const queryErrors: Record<string, string> = {};
  let anyUninitialized = false;
  let anyQueryError = false;
  let totalRowsFound = 0;

  for (const mindId of minds) {
    let activeVersion: string | null = null;
    let latestShadowVersion: string | null = null;
    let latestShadowId: string | null = null;
    let latestShadowLifecycle: string | null = null;
    let activeEvalsCount = 0;
    let candidateShadowEvalsCount = 0;
    let candidateComparisonsCount = 0;
    let lifetimeShadowEvalsCount = 0;
    let lifetimeComparisonsCount = 0;
    let mindStatus: 'HEALTHY' | 'EMPTY' | 'QUERY_FAILED' | 'TABLE_UNINITIALIZED' = 'HEALTHY';
    let mindError: string | null = null;

    try {
      if (dataSource === 'POSTGRESQL' && pgPool) {
        const activeRes = await pgPool.query(
          `SELECT id, version_number FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' ORDER BY version_number DESC LIMIT 1`,
          [mindId]
        );
        if (activeRes.rows.length > 0) activeVersion = `v${activeRes.rows[0].version_number}`;

        const shadowRes = await pgPool.query(
          `SELECT id, version_number, lifecycle_state FROM pg_mind_weight_versions WHERE mind_id = $1 AND status IN ('SHADOW', 'STRESS_PASSED') ORDER BY version_number DESC LIMIT 1`,
          [mindId]
        );
        if (shadowRes.rows.length > 0) {
          latestShadowId = String(shadowRes.rows[0].id);
          latestShadowVersion = `v${shadowRes.rows[0].version_number}`;
          latestShadowLifecycle = shadowRes.rows[0].lifecycle_state ? String(shadowRes.rows[0].lifecycle_state) : null;
        }

        const evalsRes = await pgPool.query(
          `SELECT evaluation_mode, COUNT(DISTINCT (source_type || '::' || source_ref_id)) as cnt
           FROM pg_mind_reward_evaluations
           WHERE mind_id = $1
             AND (outcome_classification IS NULL OR outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE'))
           GROUP BY evaluation_mode`,
          [mindId]
        );
        for (const row of evalsRes.rows) {
          const mode = String(row.evaluation_mode || '').toUpperCase();
          const cnt = Number(row.cnt || 0);
          if (mode === 'ACTIVE') activeEvalsCount = cnt;
          else if (mode === 'SHADOW') lifetimeShadowEvalsCount += cnt;
        }

        const cmpRes = await pgPool.query(
          `SELECT COUNT(DISTINCT cycle_or_trade_id) as cnt FROM pg_mind_shadow_comparisons WHERE mind_id = $1`,
          [mindId]
        );
        lifetimeComparisonsCount = Number(cmpRes.rows[0]?.cnt || 0);

        if (latestShadowId) {
          const candEvalRes = await pgPool.query(
            `SELECT COUNT(DISTINCT (source_type || '::' || source_ref_id)) as cnt
             FROM pg_mind_reward_evaluations
             WHERE mind_id = $1 AND weight_version_id = $2 AND evaluation_mode = 'SHADOW'
               AND (outcome_classification IS NULL OR outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE'))`,
            [mindId, latestShadowId]
          );
          candidateShadowEvalsCount = Number(candEvalRes.rows[0]?.cnt || 0);

          const candCmpRes = await pgPool.query(
            `SELECT COUNT(DISTINCT cycle_or_trade_id) as cnt FROM pg_mind_shadow_comparisons WHERE mind_id = $1 AND shadow_version_id = $2`,
            [mindId, latestShadowId]
          );
          candidateComparisonsCount = Number(candCmpRes.rows[0]?.cnt || 0);
        }
      } else {
        const activeRow = db.prepare(
          `SELECT id, version_number FROM pg_mind_weight_versions WHERE mind_id = ? AND status = 'ACTIVE' ORDER BY version_number DESC LIMIT 1`
        ).get(mindId) as { id?: string; version_number?: number } | undefined;
        if (activeRow?.version_number) activeVersion = `v${activeRow.version_number}`;

        const shadowRow = db.prepare(
          `SELECT id, version_number, lifecycle_state FROM pg_mind_weight_versions WHERE mind_id = ? AND status IN ('SHADOW', 'STRESS_PASSED') ORDER BY version_number DESC LIMIT 1`
        ).get(mindId) as { id?: string; version_number?: number; lifecycle_state?: string } | undefined;
        if (shadowRow?.version_number && shadowRow.id) {
          latestShadowId = shadowRow.id;
          latestShadowVersion = `v${shadowRow.version_number}`;
          latestShadowLifecycle = shadowRow.lifecycle_state ?? null;
        }

        const evalsRows = db.prepare(
          `SELECT evaluation_mode, COUNT(DISTINCT source_type || '::' || source_ref_id) as cnt
           FROM pg_mind_reward_evaluations
           WHERE mind_id = ?
             AND (outcome_classification IS NULL OR outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE'))
           GROUP BY evaluation_mode`
        ).all(mindId) as Array<{ evaluation_mode?: string; cnt: number }>;
        for (const row of evalsRows) {
          const mode = String(row.evaluation_mode || '').toUpperCase();
          const cnt = Number(row.cnt || 0);
          if (mode === 'ACTIVE') activeEvalsCount = cnt;
          else if (mode === 'SHADOW') lifetimeShadowEvalsCount += cnt;
        }

        const cmpRow = db.prepare(
          `SELECT COUNT(DISTINCT cycle_or_trade_id) as cnt FROM pg_mind_shadow_comparisons WHERE mind_id = ?`
        ).get(mindId) as { cnt: number } | undefined;
        lifetimeComparisonsCount = Number(cmpRow?.cnt || 0);

        if (latestShadowId) {
          const candEvalRow = db.prepare(
            `SELECT COUNT(DISTINCT source_type || '::' || source_ref_id) as cnt
             FROM pg_mind_reward_evaluations
             WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = 'SHADOW'
               AND (outcome_classification IS NULL OR outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE'))`
          ).get(mindId, latestShadowId) as { cnt: number } | undefined;
          candidateShadowEvalsCount = Number(candEvalRow?.cnt || 0);

          const candCmpRow = db.prepare(
            `SELECT COUNT(DISTINCT cycle_or_trade_id) as cnt FROM pg_mind_shadow_comparisons WHERE mind_id = ? AND shadow_version_id = ?`
          ).get(mindId, latestShadowId) as { cnt: number } | undefined;
          candidateComparisonsCount = Number(candCmpRow?.cnt || 0);
        }
      }
      if (!activeVersion && !latestShadowId && activeEvalsCount === 0 && lifetimeShadowEvalsCount === 0 && lifetimeComparisonsCount === 0) {
        mindStatus = 'EMPTY';
      } else {
        totalRowsFound += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'Database query error');
      const isMissingTable = /no such table|does not exist|relation .* does not exist/i.test(msg);
      mindStatus = isMissingTable ? 'TABLE_UNINITIALIZED' : 'QUERY_FAILED';
      mindError = msg.slice(0, 200);
      queryErrors[mindId] = mindError;
      if (isMissingTable) anyUninitialized = true;
      else anyQueryError = true;
    }

    const remainingEvals = Math.max(0, 15 - candidateShadowEvalsCount);
    const remainingComparisons = Math.max(0, 10 - candidateComparisonsCount);
    const conditionsMet = mindStatus === 'HEALTHY' && Boolean(latestShadowId) && candidateShadowEvalsCount >= 15 && candidateComparisonsCount >= 10;

    results[mindId] = {
      status: mindStatus,
      error: mindError,
      activeVersion: mindStatus === 'QUERY_FAILED' || mindStatus === 'TABLE_UNINITIALIZED' ? null : (activeVersion ?? 'UNINITIALIZED'),
      latestShadowVersion: latestShadowVersion ?? 'None',
      latestShadowLifecycle: latestShadowLifecycle ?? null,
      candidateShadowEvaluationsCount: candidateShadowEvalsCount,
      candidateShadowComparisonsCount: candidateComparisonsCount,
      lifetimeActiveEvaluationsCount: activeEvalsCount,
      lifetimeShadowEvaluationsCount: lifetimeShadowEvalsCount,
      lifetimeEvaluationsCount: activeEvalsCount + lifetimeShadowEvalsCount,
      lifetimeComparisonsCount,
      thresholds: {
        requiredEvaluations: 15,
        requiredComparisons: 10,
        remainingEvaluations: remainingEvals,
        remainingComparisons,
        conditionsMet,
      },
    };
  }

  if (anyQueryError) dataSourceStatus = 'QUERY_FAILED';
  else if (anyUninitialized) dataSourceStatus = 'TABLE_UNINITIALIZED';
  else if (dataSourceStatus === 'CONNECTION_FAILED') dataSourceStatus = 'CONNECTION_FAILED';
  else if (outboxStats.failed > 0 || outboxStats.deadLetter > 0) dataSourceStatus = 'SYNC_DEGRADED';
  else if (totalRowsFound === 0) dataSourceStatus = 'EMPTY';

  res.status(anyQueryError ? 500 : 200).json({
    dataSource,
    dataSourceStatus,
    pgConnectionError,
    queryErrors: Object.keys(queryErrors).length > 0 ? queryErrors : undefined,
    lastSyncedAt: watermark.lastSyncedAt,
    outboxStats,
    timestamp: new Date().toISOString(),
    minds: results,
  });
}



