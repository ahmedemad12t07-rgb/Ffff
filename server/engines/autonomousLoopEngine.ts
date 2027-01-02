import crypto from 'node:crypto';
import { addSystemEvent, appendAuditLog, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import {
  getPostgresPool,
  isPostgresConfigured,
  schedulePostgresSnapshotSync,
} from '../persistence/postgresStore.ts';
import { evaluateLeadershipPerformance, runDailyLeadershipCycle } from './ceoExecutiveEngine.ts';
import { runFullConnectivityProbe } from './connectivityProbeEngine.ts';
import {
  ensureDemoAccountReady,
  getDemoPriceMonitorStats,
  markToMarketOpenPositions,
  openDemoTrade,
  startDemoPriceMonitor,
  stopDemoPriceMonitor,
} from './demoTradingEngine.ts';
import {
  evaluateSessionAndLiquidityConditions,
  type Emp010SessionEvaluation,
} from './emp010SessionEngine.ts';
import {
  evaluateEmp008ActiveNewsRisk,
  evaluateUnifiedPreExecutionGate,
  type Emp008ActiveNewsRisk,
  type UnifiedPreExecutionGateResult,
} from './preExecutionGate.ts';
import { analyzeTimeframeStructure } from './marketEngine.ts';
import {
  generateMgr1IntelligenceReport,
  refreshMgr1LifecycleStages,
  runSpecialistEmp006,
  runSpecialistEmp009,
} from './marketIntelligenceEngine.ts';
import {
  evaluateInstitutionalWorkforce,
  runPredictiveQualityEarlyWarnings,
  syncTestingGovernanceMatrix,
} from './qualityAuditDirectorEngine.ts';
import {
  evaluateDynamicCapitalProtection,
  gradeDataConfidenceV2,
  inspectAccountProtection,
} from './riskDirectorEngine.ts';
import { getRiskProfile } from './riskEngine.ts';
import {
  classifyMgr2MarketRegime,
  selectIntelligentStrategies,
  syncStrategyApprovalGate,
} from './strategyDirectorEngine.ts';
import {
  registerMasterCycleInFlightProbe,
  startAutonomousResearchScheduler,
  stopAutonomousResearchScheduler,
} from './strategicResearchOrchestrator.ts';
import {
  runGroup1SpecialistTelemetry,
  type Group1MindStatus,
} from './group1LiveTelemetry.ts';
import {
  GROUP2_MIND_IDS,
  runGroup2SpecialistTelemetry,
} from './group2LiveTelemetry.ts';
import { ensureEmp011Database, getActiveEmergencyHalt } from '../../EMP_011/database/sqliteStore.ts';
import { ensureEmp014Database, listAuditFindings } from '../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { syncEmp008EconomicCalendar } from '../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import {
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  evaluateLiveQuoteForAutonomousTrade,
  fetchFreeLiveGoldQuote,
  getStoredLatestGoldQuote,
  isQuoteEligibleForMarkToMarket,
  MAX_LIVE_QUOTE_AGE_SECONDS,
  syncFreeGoldCandlesToDb,
  type LiveGoldQuote,
} from './freeGoldFeedEngine.ts';
import {
  ALLOWED_LEARNING_MINDS,
  backfillUnresolvedCounterfactualWaitsAndComparisons,
  buildMindMemoryContextHints,
  evaluateAndPromoteEligibleShadowMinds,
  evaluateMindDriftState,
  getFastActiveWeightsSnapshot,
  getFastShadowWeightsSnapshot,
  getShadowMindWeights,
  isCandidateAcceptingShadowEvidence,
  isMarketClosedOrStaleReason,
  recordInstitutionalLesson,
  recordLearningHookFailure,
  recordShadowComparison,
  rollbackMindWeights,
  updateShadowWeightsBounded,
  type LearningMindId,
} from './mindShadowLearningEngine.ts';
import {
  getMindSyncOutboxStats,
  listRewardEvaluations,
  processMindSyncOutbox,
  recoverStaleProcessingOutboxEntries,
} from '../persistence/mindLearningPostgres.ts';

export const MASTER_LOOP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const PRICE_MONITOR_INTERVAL_MS = 15 * 1000; // 15 seconds
export const OUTBOX_DRAIN_INTERVAL_MS = 60 * 1000; // 60 seconds
export const AUTO_DEFAULT_LOTS = 0.05;
export const AUTO_MAX_OPEN_POSITIONS = 2;
export const AUTO_MAX_SPREAD_USD = DEFAULT_MAX_AUTONOMOUS_SPREAD_USD;

export interface AutonomousCycleStep {
  stepKey:
    | 'A_MARKET_FEED'
    | 'B_INTELLIGENCE_SIGNAL'
    | 'C_LEADERSHIP_AUDIT'
    | 'D_TRADE_EXECUTION'
    | 'E_SL_TP_PROTECTION'
    | 'F_FULL_SYSTEM_SYNC';
  titleAr: string;
  status: 'COMPLETED' | 'SKIPPED' | 'FAILED';
  detail: string;
  completedAt: string;
}

export interface AutonomousCycleRecord {
  id: string;
  trigger_source: string;
  status: string;
  signal: string;
  confidence: number;
  market_price: number | null;
  market_regime: string | null;
  decision_id: string | null;
  opportunity_id: string | null;
  leadership_cycle_id: string | null;
  audit_approval_status: string;
  trade_executed: number;
  trade_position_id: string | null;
  trade_skip_reason: string | null;
  steps_json: string;
  error_message: string | null;
  duration_ms: number;
  started_at: string;
  completed_at: string;
}

let masterLoopTimer: NodeJS.Timeout | null = null;
let masterLoopStartupTimeout: NodeJS.Timeout | null = null;
let masterLoopRetryTimeout: NodeJS.Timeout | null = null;
let outboxDrainTimer: NodeJS.Timeout | null = null;
let outboxDrainInFlight = false;
let cycleInFlight = false;
let activeCycleToken: string | null = null;
let cycleStartedAtMs = 0;
const CYCLE_STALE_TIMEOUT_MS = 10 * 60_000;
const FEED_CALL_TIMEOUT_MS = 25_000;
const TRANSIENT_RETRY_DELAY_MS = 30_000;
const MAX_TRANSIENT_RETRIES = 1;
const FAILED_THRESHOLD_CONSECUTIVE = 3;
let nextCycleAt: string | null = null;
let retryScheduledAt: string | null = null;
let transientRetriesUsed = 0;
let consecutiveFailures = 0;
let lastFailureAt: string | null = null;
let lastErrorMessage: string | null = null;
let lastSuccessfulCycleAt: string | null = null;
let lastCycleTriggerSource: string | null = null;

const ENGINE_STATE_SETTINGS_KEY = 'AUTONOMOUS_ENGINE_STATE_JSON';

interface PersistedEngineState {
  consecutiveFailures: number;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  lastSuccessfulCycleAt: string | null;
  lastCycleTriggerSource: string | null;
  updatedAt: string;
}

function loadPersistedEngineState(): void {
  try {
    const row = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = ?`)
      .get(ENGINE_STATE_SETTINGS_KEY) as { value_json?: string } | undefined;
    if (!row?.value_json) return;
    const parsed = JSON.parse(row.value_json) as Partial<PersistedEngineState>;
    if (typeof parsed.consecutiveFailures === 'number' && Number.isFinite(parsed.consecutiveFailures) && parsed.consecutiveFailures >= 0) {
      consecutiveFailures = Math.floor(parsed.consecutiveFailures);
    }
    if (typeof parsed.lastFailureAt === 'string' || parsed.lastFailureAt === null) {
      lastFailureAt = parsed.lastFailureAt;
    }
    if (typeof parsed.lastErrorMessage === 'string' || parsed.lastErrorMessage === null) {
      lastErrorMessage = parsed.lastErrorMessage;
    }
    if (typeof parsed.lastSuccessfulCycleAt === 'string' || parsed.lastSuccessfulCycleAt === null) {
      lastSuccessfulCycleAt = parsed.lastSuccessfulCycleAt;
    }
    if (typeof parsed.lastCycleTriggerSource === 'string' || parsed.lastCycleTriggerSource === null) {
      lastCycleTriggerSource = parsed.lastCycleTriggerSource;
    }
  } catch {
    // Keep safe defaults if persisted metadata is malformed
  }
}

function persistEngineState(actorId = 'SYSTEM'): void {
  try {
    const now = new Date().toISOString();
    const payload: PersistedEngineState = {
      consecutiveFailures,
      lastFailureAt,
      lastErrorMessage,
      lastSuccessfulCycleAt,
      lastCycleTriggerSource,
      updatedAt: now,
    };
    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(ENGINE_STATE_SETTINGS_KEY, JSON.stringify(payload), actorId, now);
  } catch {
    // Non-fatal persistence warning; cycle record remains primary source of truth
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`TIMEOUT (${timeoutMs}ms): ${label}`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

export function getMaxAllowedAutonomousSpreadUsd(): number {
  try {
    const settingRow = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'AUTO_MAX_SPREAD_USD'`)
      .get() as { value_json?: string } | undefined;
    if (settingRow?.value_json !== undefined) {
      const parsed = Number(JSON.parse(settingRow.value_json));
      if (Number.isFinite(parsed) && parsed > 0) {
        return round2(parsed);
      }
    }
  } catch {
    // fallback to next source
  }

  try {
    const approvedCfg = db
      .prepare(
        `SELECT max_spread_pips
         FROM mgr3_risk_config_versions
         WHERE is_active = 1 AND approval_status = 'APPROVED'
         ORDER BY created_at DESC
         LIMIT 1`
      )
      .get() as { max_spread_pips?: number } | undefined;
    if (approvedCfg && Number.isFinite(Number(approvedCfg.max_spread_pips)) && Number(approvedCfg.max_spread_pips) > 0) {
      const val = Number(approvedCfg.max_spread_pips);
      // Gold pips (0.10 USD/pip) vs direct USD threshold
      return round2(val >= 1.5 ? val * 0.1 : val);
    }
  } catch {
    // fallback to default
  }

  return AUTO_MAX_SPREAD_USD;
}

export function isFullAutoEnabled(): boolean {
  const row = db
    .prepare(`SELECT value_json FROM institution_settings WHERE key = 'FULL_AUTO_ENABLED'`)
    .get() as { value_json?: string } | undefined;
  if (!row || typeof row.value_json !== 'string') {
    return true;
  }
  try {
    return Boolean(JSON.parse(row.value_json));
  } catch {
    return String(row.value_json).trim().toLowerCase() !== 'false';
  }
}

export function setFullAutoEnabled(
  enabled: boolean,
  actorId: string,
  actorRole: string
): { fullAutoEnabled: boolean; updatedAt: string } {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
     VALUES ('FULL_AUTO_ENABLED', ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(JSON.stringify(Boolean(enabled)), actorId, now);

  appendAuditLog(actorId, actorRole, 'FULL_AUTO_TOGGLED', 'institution_settings', 'FULL_AUTO_ENABLED', {
    fullAutoEnabled: Boolean(enabled),
  });

  addSystemEvent(
    'AUTONOMOUS_ENGINE',
    'INFO',
    enabled ? 'تفعيل التشغيل الذاتي الشامل (FULL AUTO)' : 'إيقاف التشغيل الذاتي الشامل مؤقتاً',
    enabled
      ? 'تم تشغيل حلقة الخادم الموحدة (5 دقائق) ومراقب الإغلاق اللحظي (15 ثانية) تلقائياً.'
      : 'تم إيقاف فتح الصفقات التلقائي مع استمرار مراقبة حماية SL/TP للصفقات المفتوحة.',
    actorId
  );

  if (enabled) {
    startMasterLoopTimer();
    const riskProfile = getRiskProfile();
    if (riskProfile.halted !== 1) {
      scheduleCatchupCycleIfStale(2000);
    }
  } else {
    stopMasterLoopTimer();
  }

  schedulePostgresSnapshotSync(db);
  return { fullAutoEnabled: Boolean(enabled), updatedAt: now };
}

function getSystemActor(): { id: string; email: string; role: string } {
  const owner = db
    .prepare(
      `SELECT id, email, role_id FROM users
       WHERE status = 'ACTIVE' AND role_id IN ('SUPER ADMIN', 'CEO', 'DIRECTOR', 'TRADER')
       ORDER BY CASE role_id WHEN 'SUPER ADMIN' THEN 0 WHEN 'CEO' THEN 1 WHEN 'DIRECTOR' THEN 2 ELSE 3 END, created_at ASC
       LIMIT 1`
    )
    .get() as { id: string; email: string; role_id: string } | undefined;

  if (owner) {
    return { id: owner.id, email: owner.email, role: owner.role_id };
  }

  const anyActive = db
    .prepare(`SELECT id, email, role_id FROM users WHERE status = 'ACTIVE' ORDER BY created_at ASC LIMIT 1`)
    .get() as { id: string; email: string; role_id: string } | undefined;
  if (anyActive) {
    return { id: anyActive.id, email: anyActive.email, role: anyActive.role_id };
  }

  db.prepare(
    `INSERT OR IGNORE INTO users (id, email, full_name, password_hash, role_id, status, created_at)
     VALUES ('CEO-001', 'ceo@supremegold.local', 'CEO Autonomous System Service', '!SYSTEM_SERVICE_NO_LOGIN!', 'CEO', 'ACTIVE', ?)`
  ).run(new Date().toISOString());

  return { id: 'CEO-001', email: 'ceo@supremegold.local', role: 'CEO' };
}

interface Mgr1ReportRow {
  id: string;
  primary_regime: string;
  confidence_score: number;
  intelligence_recommendation: string;
}

interface CeoDailyCycleRow {
  id: string;
  phase_2_priorities_json: string;
}

export interface AutonomousSignalContext {
  emp006?: ReturnType<typeof runSpecialistEmp006>;
  emp008Risk?: Emp008ActiveNewsRisk;
  emp010Session?: Emp010SessionEvaluation;
  emp009Macro?: ReturnType<typeof runSpecialistEmp009>;
  mgr2Regime?: ReturnType<typeof classifyMgr2MarketRegime>;
  activeWeights?: Record<LearningMindId, Record<string, number>>;
}

export function deriveAutonomousSignal(
  m15: ReturnType<typeof analyzeTimeframeStructure>,
  h1: ReturnType<typeof analyzeTimeframeStructure>,
  h4: ReturnType<typeof analyzeTimeframeStructure>,
  mgr1Report: Mgr1ReportRow,
  context?: AutonomousSignalContext
): {
  signal: 'BUY' | 'SELL' | 'WAIT';
  confidence: number;
  rationale: string;
} {
  if (
    !m15.available ||
    m15.isDemo ||
    m15.atr14 === null ||
    !h1.available ||
    h1.isDemo ||
    !h4.available ||
    h4.isDemo ||
    typeof m15.lastPrice !== 'number' ||
    context?.mgr2Regime?.mtf?.sourceConsistent === false
  ) {
    return {
      signal: 'WAIT',
      confidence: 0,
      rationale: 'DATA UNAVAILABLE — لا تتوفر بيانات LIVE صالحة ومتجانسة المصدر عبر H4/H1/M15 أو مؤشر ATR14 معلق؛ يُمنع إصدار إشارة تداول أو الرجوع إلى DEMO.',
    };
  }

  const lastClose = m15.lastPrice;
  const rsi = m15.rsi14 ?? 50;
  const sma20 = m15.sma20 ?? lastClose;
  const sma50 = m15.sma50 ?? lastClose;
  const h1Bias = h1.available ? h1.bias : 'NEUTRAL_RANGE';
  const h4Bias = h4.available ? h4.bias : 'NEUTRAL_RANGE';
  const regime = mgr1Report.primary_regime || 'UNKNOWN';
  const baseConf = Number(mgr1Report.confidence_score ?? 60);

  let score = 0;
  const reasons: string[] = [];

  if (m15.bias === 'BULLISH') {
    score += 2;
    reasons.push('اتجاه M15 صاعد (SMA20 > SMA50)');
  } else if (m15.bias === 'BEARISH') {
    score -= 2;
    reasons.push('اتجاه M15 هابط (SMA20 < SMA50)');
  }

  if (lastClose > sma20 && rsi >= 51 && rsi <= 74) {
    score += 1;
    reasons.push(`السعر أعلى SMA20 مع RSI14=${rsi}`);
  } else if (lastClose < sma20 && rsi <= 49 && rsi >= 26) {
    score -= 1;
    reasons.push(`السعر أدنى SMA20 مع RSI14=${rsi}`);
  }

  if (h1Bias === 'BULLISH') {
    score += 1;
    reasons.push('دعم H1 الصاعد');
  } else if (h1Bias === 'BEARISH') {
    score -= 1;
    reasons.push('دعم H1 الهابط');
  }

  if (h4Bias === 'BULLISH') {
    score += 1;
    reasons.push('توافق H4 الصاعد');
  } else if (h4Bias === 'BEARISH') {
    score -= 1;
    reasons.push('توافق H4 الهابط');
  }

  // Respect extreme RSI exhaustion and major regime conflicts
  if (rsi >= 78 && score > 0) {
    return {
      signal: 'WAIT',
      confidence: Math.max(35, baseConf - 15),
      rationale: `تشبع شرائي حاد على M15 (RSI14=${rsi}) — تأجيل الشراء لحماية رأس المال.`,
    };
  }
  if (rsi <= 22 && score < 0) {
    return {
      signal: 'WAIT',
      confidence: Math.max(35, baseConf - 15),
      rationale: `تشبع بيعي حاد على M15 (RSI14=${rsi}) — تأجيل البيع لحماية رأس المال.`,
    };
  }

  // Integrate EMP-008 news risk, EMP-010 session clarity, MGR-002 regime & EMP-006 liquidity sweeps
  if (context?.emp008Risk?.status === 'STALE_NEWS_BLOCK') {
    return {
      signal: 'WAIT',
      confidence: Math.max(20, baseConf - 30),
      rationale: `EMP-008 حظر الإشارة بسبب تقادم أو فشل مزامنة التقويم الاقتصادي (STALE_NEWS_BLOCK): ${context.emp008Risk.blockReason}`,
    };
  }
  if (context?.emp008Risk?.status === 'BLOCKED') {
    return {
      signal: 'WAIT',
      confidence: Math.max(25, baseConf - 30),
      rationale: `EMP-008 حظر الإشارة مؤقتاً بسبب نافذة خبر اقتصادي عالي التأثير: ${context.emp008Risk.blockReason}`,
    };
  }

  if (context?.emp010Session?.tradeEligibility === 'BLOCKED') {
    return {
      signal: 'WAIT',
      confidence: Math.max(25, baseConf - 25),
      rationale: `EMP-010 حظر الإشارة بسبب حالة الجلسة/السيولة (${context.emp010Session.activeSession}): ${context.emp010Session.blockReason}`,
    };
  }

  if (context?.mgr2Regime?.regime === 'ظروف غير مناسبة للتداول') {
    return {
      signal: 'WAIT',
      confidence: Math.max(30, baseConf - 25),
      rationale: `MGR-002: ظروف غير مناسبة للتداول (${context.mgr2Regime.mtf.conflictStatus}) — الانتظار إلزامي.`,
    };
  }

  const ceoW = context?.activeWeights?.['CEO-001'];
  const mgr1W = context?.activeWeights?.['MGR-001'];
  const mgr2W = context?.activeWeights?.['MGR-002'];
  const mtfWeight = Math.max(0.65, Math.min(1.35, mgr1W?.mtfAlignmentWeight ?? 1.0));
  const trendWeight = Math.max(0.7, Math.min(1.35, mgr2W?.trendRegimeBiasWeight ?? 1.0));
  const macroWeightScale = Math.max(0.4, Math.min(1.8, (mgr1W?.macroWeightEmp009 ?? 0.25) / 0.25));
  const confCeiling = Math.min(95, Math.max(82, mgr1W?.confidenceCeiling ?? 92));
  const defensiveWaitAdj = ceoW ? round2((ceoW.defensiveWaitBias - 0.15) * -15) : 0;

  const regimeAlignW = Math.max(0.7, Math.min(1.4, ceoW?.regimeAlignmentWeight ?? 1.0));
  const isTrendLike =
    regime.includes('صاعد') ||
    regime.includes('هابط') ||
    regime.includes('TREND') ||
    String(context?.mgr2Regime?.regime || '').includes('اتجاه');
  const alignedWithTrend =
    isTrendLike && ((score >= 2 && h4Bias === 'BULLISH') || (score <= -2 && h4Bias === 'BEARISH'));
  const regimeAlignmentAdj = alignedWithTrend
    ? round2((regimeAlignW - 1.0) * 14)
    : round2((regimeAlignW - 1.0) * -8);
  const stopHuntPenalty = Math.max(0, Number(context?.emp006?.stopHuntPenalty ?? 0));

  let envConfAdj =
    (context?.emp008Risk?.confidenceAdjustment ?? 0) +
    (context?.emp010Session?.confidenceAdjustment ?? 0) +
    defensiveWaitAdj +
    regimeAlignmentAdj -
    stopHuntPenalty;

  if (stopHuntPenalty > 0) {
    reasons.push(`خصم مصيدة سيولة EMP-006 (-${stopHuntPenalty})`);
  }
  if (context?.emp010Session) {
    reasons.push(`جلسة ${context.emp010Session.activeSession}`);
  }
  if (context?.emp008Risk && context.emp008Risk.status === 'CAUTION_REDUCED') {
    reasons.push('تنبيه حذر أخبار EMP-008');
  }

  const sweep = context?.emp006?.sweepBehavior;
  if (score >= 2 && h4Bias !== 'BEARISH') {
    if (sweep === 'BUY_SIDE_LIQUIDITY_SWEEP_REJECTION') {
      return {
        signal: 'WAIT',
        confidence: Math.max(35, baseConf - 15),
        rationale: `EMP-006/MGR-002: رفض شرائي لوجود سحب سيولة عكسي عند القمة (${sweep}).`,
      };
    }
    if (context?.emp009Macro?.macroBias === 'BEARISH_HEADWIND_STRONG_USD') {
      envConfAdj -= round2(6 * macroWeightScale);
      reasons.push('معاكسة ماكرو EMP-009 (قوة الدولار)');
    } else if (context?.emp009Macro?.macroBias === 'BULLISH_TAILWIND_SOFT_USD') {
      envConfAdj += round2(3 * macroWeightScale);
      reasons.push('دعم ماكرو EMP-009');
    }
    const weightedBonus = score * 5 * ((mtfWeight + trendWeight) / 2);
    const conf = round2(Math.min(confCeiling, Math.max(45, baseConf + weightedBonus + envConfAdj)));
    return {
      signal: 'BUY',
      confidence: conf,
      rationale: `إشارة شراء ذاتية BUY (${regime}): ${reasons.join(' · ')} | متوسط20=${sma20}, متوسط50=${sma50}.`,
    };
  }

  if (score <= -2 && h4Bias !== 'BULLISH') {
    if (sweep === 'SELL_SIDE_LIQUIDITY_SWEEP_RECLAIM') {
      return {
        signal: 'WAIT',
        confidence: Math.max(35, baseConf - 15),
        rationale: `EMP-006/MGR-002: رفض بيعي لوجود استرداد سيولة عكسي عند القاع (${sweep}).`,
      };
    }
    if (context?.emp009Macro?.macroBias === 'BULLISH_TAILWIND_SOFT_USD') {
      envConfAdj -= round2(6 * macroWeightScale);
      reasons.push('معاكسة ماكرو EMP-009 (ضعف الدولار)');
    } else if (context?.emp009Macro?.macroBias === 'BEARISH_HEADWIND_STRONG_USD') {
      envConfAdj += round2(3 * macroWeightScale);
      reasons.push('دعم ماكرو EMP-009');
    }
    const weightedBonus = Math.abs(score) * 5 * ((mtfWeight + trendWeight) / 2);
    const conf = round2(Math.min(confCeiling, Math.max(45, baseConf + weightedBonus + envConfAdj)));
    return {
      signal: 'SELL',
      confidence: conf,
      rationale: `إشارة بيع ذاتية SELL (${regime}): ${reasons.join(' · ')} | متوسط20=${sma20}, متوسط50=${sma50}.`,
    };
  }

  return {
    signal: 'WAIT',
    confidence: round2(Math.max(35, baseConf + envConfAdj)),
    rationale: `حياد استراتيجي WAIT (${regime}) · الدرجة المركبة=${score} · ${reasons.join(' · ') || 'توازن نطاق سعري'}`,
  };
}

export async function runMasterAutonomousCycle(
  triggerSource: 'AUTO_5M_LOOP' | 'STARTUP_SYNC' | 'MANUAL_TRIGGER' | 'RETRY_RECOVERY' = 'AUTO_5M_LOOP'
): Promise<AutonomousCycleRecord & { steps: AutonomousCycleStep[] }> {
  if (cycleInFlight) {
    if (cycleStartedAtMs > 0 && Date.now() - cycleStartedAtMs > CYCLE_STALE_TIMEOUT_MS) {
      const prevToken = activeCycleToken;
      console.warn(`[AutonomousLoop] Stale cycle lock detected (>10m, prev=${prevToken ?? 'unknown'}) — resetting lock safely.`);
      addSystemEvent(
        'AUTONOMOUS_ENGINE',
        'WARNING',
        'تحرير قفل دورة متأخرة (Stale Lock Recovery)',
        `تم تحرير قفل الدورة السابقة ${prevToken ?? 'unknown'} بعد تجاوز مهلة ${Math.round(CYCLE_STALE_TIMEOUT_MS / 60000)} دقيقة.`,
        'SYSTEM'
      );
      cycleInFlight = false;
      activeCycleToken = null;
      cycleStartedAtMs = 0;
    } else {
      throw Object.assign(new Error('توجد دورة تشغيل ذاتي قيد التنفيذ حالياً، يرجى الانتظار لحظات.'), { status: 409 });
    }
  }

  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const cycleId = `AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  cycleInFlight = true;
  activeCycleToken = cycleId;
  cycleStartedAtMs = startedMs;
  const actor = getSystemActor();
  const steps: AutonomousCycleStep[] = [];
  let currentStepKey: AutonomousCycleStep['stepKey'] = 'A_MARKET_FEED';

  let status = 'COMPLETED';
  let signal: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  let confidence = 0;
  let marketPrice: number | null = null;
  let marketRegime: string | null = null;
  let decisionId: string | null = null;
  let opportunityId: string | null = null;
  let leadershipCycleId: string | null = null;
  let auditApprovalStatus = 'PENDING';
  let tradeExecuted = false;
  let tradePositionId: string | null = null;
  let tradeSkipReason: string | null = null;
  let errorMessage: string | null = null;
  let cycleRowPersistedInTx = false;
  let shadowLearningTaskPayload: {
    cycleId: string;
    finalSignal: 'BUY' | 'SELL' | 'WAIT';
    rawSignal: 'BUY' | 'SELL' | 'WAIT';
    activeConfidence: number;
    shadowSignal: 'BUY' | 'SELL' | 'WAIT';
    shadowConfidence: number;
    marketPrice: number;
    referencePriceBefore: number | null;
    spreadUsd: number;
    atr14: number | null;
    marketRegime: string | null;
    hardGovernanceBlocked: boolean;
    waitReason: string | null;
    marketClosedOrStale?: boolean;
    memoryContextByMind?: Record<string, { retrievedCount: number; confirmedCount: number; conflictCount: number; advisoryDelta: number }>;
  } | null = null;

  try {
    const nowMs = Date.now();
    const offlineModeAtStart = isOfflineBuildMode();

    // ---------------------------------------------------------
    // Step أ: فحص وضع الأوفلاين أولاً، ثم جلب أحدث أسعار XAUUSD وتحديث السوق
    // ---------------------------------------------------------
    let liveQuote: LiveGoldQuote;
    let m15Sync: { connected: boolean; candlesImported: number; dataSource: string };
    let syncedExtraTfCount = 0;

    if (offlineModeAtStart) {
      const stored = getStoredLatestGoldQuote(nowMs);
      if (stored) {
        liveQuote = stored;
      } else {
        const lastBar = db
          .prepare(`SELECT close, spread, ts FROM market_data WHERE symbol = 'XAUUSD' AND is_demo = 0 ORDER BY ts DESC LIMIT 1`)
          .get() as { close?: number; spread?: number | null; ts?: number } | undefined;
        const barClose = Number(lastBar?.close);
        if (!lastBar || !Number.isFinite(barClose) || barClose <= 0) {
          throw new Error(
            'OFFLINE_MARKET_DATA_UNAVAILABLE: لا توجد تسعيرة محفوظة أو شمعة محلية حقيقية (is_demo=0) لـ XAUUSD في وضع OFFLINE_BUILD_MODE.'
          );
        }
        const mid = barClose;
        const rawSpread =
          lastBar.spread !== null && lastBar.spread !== undefined ? Number(lastBar.spread) : NaN;
        const spreadReported = Number.isFinite(rawSpread) && rawSpread >= 0;
        const spread = spreadReported ? rawSpread : 0;
        liveQuote = {
          symbol: 'XAUUSD',
          bid: round2(mid - spread / 2),
          ask: round2(mid + spread / 2),
          mid: round2(mid),
          spread: round2(spread),
          spreadReported,
          last: round2(mid),
          open: round2(mid),
          high: round2(mid),
          low: round2(mid),
          previousClose: round2(mid),
          change: 0,
          changePct: 0,
          timestamp: lastBar?.ts ? new Date(lastBar.ts).toISOString() : new Date(nowMs).toISOString(),
          latencyMs: 0,
          dataSource: 'OFFLINE_BUILD_MODE_LOCAL_ONLY',
          keySource: 'OFFLINE_LOCAL_DB',
          cached: true,
          isLive: false,
          isStoredFallback: true,
          ageSeconds: 0,
          staleReason: 'OFFLINE_BUILD_MODE',
        };
      }
      m15Sync = { connected: false, candlesImported: 0, dataSource: 'OFFLINE_BUILD_MODE' };
    } else {
      try {
        liveQuote = await withTimeout(fetchFreeLiveGoldQuote(true), FEED_CALL_TIMEOUT_MS, 'fetchFreeLiveGoldQuote');
      } catch (err) {
        const stored = getStoredLatestGoldQuote(nowMs);
        if (!stored) throw err;
        liveQuote = stored;
      }

      try {
        m15Sync = await withTimeout(syncFreeGoldCandlesToDb('M15', 240), FEED_CALL_TIMEOUT_MS, 'syncFreeGoldCandlesToDb(M15)');
      } catch {
        m15Sync = { connected: false, candlesImported: 0, dataSource: 'M15_SYNC_TIMEOUT_OR_ERROR' };
      }
      // Refresh M5, H1, H4, and D1 timeframes every 5-minute cycle with full 240-bar window on H1/H4
      const extraTfSync = await Promise.allSettled([
        withTimeout(syncFreeGoldCandlesToDb('M5', 120), FEED_CALL_TIMEOUT_MS, 'syncFreeGoldCandlesToDb(M5)'),
        withTimeout(syncFreeGoldCandlesToDb('H1', 240), FEED_CALL_TIMEOUT_MS, 'syncFreeGoldCandlesToDb(H1)'),
        withTimeout(syncFreeGoldCandlesToDb('H4', 240), FEED_CALL_TIMEOUT_MS, 'syncFreeGoldCandlesToDb(H4)'),
        withTimeout(syncFreeGoldCandlesToDb('D1', 120), FEED_CALL_TIMEOUT_MS, 'syncFreeGoldCandlesToDb(D1)'),
      ]);
      syncedExtraTfCount = extraTfSync.filter((r) => r.status === 'fulfilled').length;

      // Immediate mark-to-market & SL/TP check on existing open positions only when quote is live and passes sanity guard
      const m2mEligibility = isQuoteEligibleForMarkToMarket(liveQuote, { nowMs });
      if (m2mEligibility.eligible) {
        markToMarketOpenPositions(liveQuote, actor.id, actor.email, actor.role);
      }
    }

    marketPrice = liveQuote.mid;
    const maxSpreadUsd = getMaxAllowedAutonomousSpreadUsd();
    const initialQuoteGuard = evaluateLiveQuoteForAutonomousTrade(liveQuote, {
      maxAgeSeconds: MAX_LIVE_QUOTE_AGE_SECONDS,
      maxSpreadUsd,
      nowMs,
    });

    // Refresh open trading_sessions heartbeat timestamp so live session views stay synchronized
    const openPosCountNow = (
      db.prepare(`SELECT COUNT(*) as cnt FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`).get() as {
        cnt: number;
      }
    ).cnt;
    if (openPosCountNow > 0) {
      db.prepare(`UPDATE trading_sessions SET updated_at = ? WHERE status = 'OPEN'`).run(new Date().toISOString());
    }

    const feedGuardLabel = offlineModeAtStart
      ? 'وضع التطوير غير المتصل OFFLINE_BUILD_MODE (محلي فقط)'
      : initialQuoteGuard.allowed
        ? `تغذية حية صالحة (spread $${(initialQuoteGuard.spreadUsd ?? liveQuote.spread).toFixed(2)} <= $${maxSpreadUsd.toFixed(2)})`
        : `بوابة الحماية: ${initialQuoteGuard.reasonCode}`;

    steps.push({
      stepKey: 'A_MARKET_FEED',
      titleAr: 'جلب أسعار XAUUSD اللحظية وتحديث السوق',
      status: 'COMPLETED',
      detail: `Bid $${liveQuote.bid} / Ask $${liveQuote.ask} (Mid $${liveQuote.mid} · Spread $${liveQuote.spread}) · ${feedGuardLabel} · تحديث ${m15Sync.candlesImported} شمعة M15 + ${syncedExtraTfCount}/4 أطر (M5/H1/H4/D1) عبر ${m15Sync.dataSource || liveQuote.dataSource}`,
      completedAt: new Date().toISOString(),
    });

    // ---------------------------------------------------------
    // Step ب: تشغيل العقول النشطة + دمج إشارات السوق والأخبار والجلسات والسيولة + بوابة القرار الموحدة
    // ---------------------------------------------------------
    currentStepKey = 'B_INTELLIGENCE_SIGNAL';
    const m15Struct = analyzeTimeframeStructure('M15');
    const h1Struct = analyzeTimeframeStructure('H1');
    const h4Struct = analyzeTimeframeStructure('H4');
    const mgr1Report = generateMgr1IntelligenceReport('MGR-001', 'DIRECTOR') as Mgr1ReportRow;
    marketRegime = mgr1Report.primary_regime;

    const emp006Snap = runSpecialistEmp006('M15');
    // Automatically sync EMP-008 economic calendar every cycle (respects OFFLINE_BUILD_MODE & timeout).
    // On failure or staleness, evaluateEmp008ActiveNewsRisk() fails closed with STALE_NEWS_BLOCK.
    let emp008SyncNote = 'SKIPPED';
    try {
      const calSync = await withTimeout(
        syncEmp008EconomicCalendar({ nowMs, triggerSource, actorId: 'EMP-008', actorRole: 'SPECIALIST' }),
        FEED_CALL_TIMEOUT_MS,
        'syncEmp008EconomicCalendar'
      );
      emp008SyncNote = calSync.ok
        ? `OK(${calSync.eventsSynced})`
        : `${calSync.status}`;
    } catch (err) {
      emp008SyncNote = `TIMEOUT_OR_ERR(${err instanceof Error ? err.message.slice(0, 60) : 'UNKNOWN'})`;
    }
    const emp008Risk = evaluateEmp008ActiveNewsRisk(nowMs);
    const mgr2Preview = classifyMgr2MarketRegime('M15');
    const effectiveSpreadUsd = liveQuote.spreadReported === false ? null : liveQuote.spread;
    const emp010Session = evaluateSessionAndLiquidityConditions({
      nowMs,
      spreadUsd: effectiveSpreadUsd,
      spreadReported: liveQuote.spreadReported,
      maxSpreadUsd,
      volatilityClass: mgr2Preview.indicators.volatilityClassification,
      atr14: mgr2Preview.indicators.atr14,
      cycleId,
      persistSnapshot: false,
    });
    const emp009Macro = runSpecialistEmp009();
    const activeMindsSnap = getFastActiveWeightsSnapshot();
    const shadowMindsSnap = getFastShadowWeightsSnapshot();
    const shadowMgr1Report = generateMgr1IntelligenceReport('MGR-001', 'DIRECTOR', {
      weightsOverride: shadowMindsSnap.weightsByMind,
      persistReport: false,
    }) as Mgr1ReportRow;
    const shadowEmp006Snap = runSpecialistEmp006(
      'M15',
      undefined,
      shadowMindsSnap.weightsByMind['EMP-006']
    );
    const shadowMgr2Preview = classifyMgr2MarketRegime('M15', {
      weightsOverride: shadowMindsSnap.weightsByMind,
    });

    const derived = deriveAutonomousSignal(m15Struct, h1Struct, h4Struct, mgr1Report, {
      emp006: emp006Snap,
      emp008Risk,
      emp010Session,
      emp009Macro,
      mgr2Regime: mgr2Preview,
      activeWeights: activeMindsSnap.weightsByMind,
    });
    const shadowDerived = deriveAutonomousSignal(m15Struct, h1Struct, h4Struct, shadowMgr1Report, {
      emp006: shadowEmp006Snap,
      emp008Risk,
      emp010Session,
      emp009Macro,
      mgr2Regime: shadowMgr2Preview,
      activeWeights: shadowMindsSnap.weightsByMind,
    });
    const rawSignal = derived.signal;

    // Unified Pre-Execution Gate BEFORE opening any trade (MGR-002 + MGR-003/EMP-011 + MGR-004/EMP-014 + EMP-008/010)
    const unifiedGate: UnifiedPreExecutionGateResult = evaluateUnifiedPreExecutionGate({
      direction: rawSignal,
      signalConfidence: derived.confidence,
      quote: liveQuote,
      nowMs,
      requestedLots: AUTO_DEFAULT_LOTS,
      maxSpreadUsd,
      timeframe: 'M15',
      cycleId,
      autonomousMode: true,
      enforceRegimeAndSignals: true,
    });

    signal = unifiedGate.finalSignal;
    confidence = round2(unifiedGate.adjustedConfidence);
    auditApprovalStatus = unifiedGate.auditApprovalStatus;

    let shadowFinalSignal: 'BUY' | 'SELL' | 'WAIT' = unifiedGate.hardGovernanceBlocked ? 'WAIT' : shadowDerived.signal;
    let shadowAdjustedConfidence = round2(shadowDerived.confidence);
    try {
      const shadowUnifiedGate: UnifiedPreExecutionGateResult = evaluateUnifiedPreExecutionGate({
        direction: shadowDerived.signal,
        signalConfidence: shadowDerived.confidence,
        quote: liveQuote,
        nowMs,
        requestedLots: AUTO_DEFAULT_LOTS,
        maxSpreadUsd,
        timeframe: 'M15',
        cycleId,
        autonomousMode: true,
        enforceRegimeAndSignals: true,
        weightsOverride: shadowMindsSnap.weightsByMind,
      });
      shadowFinalSignal = shadowUnifiedGate.finalSignal;
      shadowAdjustedConfidence = round2(shadowUnifiedGate.adjustedConfidence);
    } catch (err) {
      recordLearningHookFailure('autonomousLoopEngine.shadowUnifiedGate', err);
    }

    if (unifiedGate.decisionClass === 'BLOCK' || unifiedGate.decisionClass === 'REJECT') {
      tradeSkipReason = unifiedGate.primaryBlockReason;
    }

    const nowB = new Date().toISOString();
    const cycleHeadline =
      unifiedGate.decisionClass === 'BLOCK' || unifiedGate.decisionClass === 'REJECT'
        ? `دورة ذاتية ${cycleId}: ${rawSignal}->WAIT [${unifiedGate.decisionClass}] (${unifiedGate.primaryBlockSource ?? 'UNIFIED_GATE'}: ${unifiedGate.primaryBlockCode}) @ $${liveQuote.mid}`
        : `دورة ذاتية ${cycleId}: ${signal} @ $${liveQuote.mid}`;

    // NOTE: Do NOT blindly stamp Group 1 (CEO-001, MGR-001..004, EMP-001..005) or
    // Group 2 (EMP-006..EMP-015) as ACTIVE here; their real per-mind statuses are
    // computed strictly from engine execution results below (Step F).

    steps.push({
      stepKey: 'B_INTELLIGENCE_SIGNAL',
      titleAr: 'تشغيل العقول النشطة + دمج الأخبار والجلسات وبوابة التحقق الموحدة',
      status: 'COMPLETED',
      detail:
        unifiedGate.decisionClass === 'BLOCK' || unifiedGate.decisionClass === 'REJECT'
          ? `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime} | جلسة ${emp010Session.activeSession} | أخبار ${emp008Risk.status} [مزامنة ${emp008SyncNote}]) -> الإشارة ${rawSignal} صُنّفت ${unifiedGate.decisionClass} عبر ${unifiedGate.primaryBlockSource ?? 'UNIFIED_GATE'} (${unifiedGate.primaryBlockReason})`
          : unifiedGate.decisionClass === 'WAIT'
            ? `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime} | جلسة ${emp010Session.activeSession} | أخبار ${emp008Risk.status} [مزامنة ${emp008SyncNote}]) -> لا توجد إشارة صالحة (WAIT · ثقة ${confidence}%)${unifiedGate.primaryBlockReason ? ` · حواجز سوق نشطة: ${unifiedGate.primaryBlockReason}` : ''}`
            : `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime} | جلسة ${emp010Session.activeSession} | أخبار ${emp008Risk.status} [مزامنة ${emp008SyncNote}]) -> القرار الموحد: ${signal} (ثقة ${confidence}%) · ${derived.rationale}`,
      completedAt: nowB,
    });

    // ---------------------------------------------------------
    // Step ج: دورة القيادة اليومية والتحقق المستقل MGR-004 / EMP-014 دون تسجيل WAIT كـ APPROVED
    // ---------------------------------------------------------
    currentStepKey = 'C_LEADERSHIP_AUDIT';
    const leadershipResult = runDailyLeadershipCycle('CEO-001', 'CEO') as CeoDailyCycleRow;
    try {
      const lastEval = db
        .prepare(`SELECT created_at FROM ceo_leadership_evaluations ORDER BY created_at DESC LIMIT 1`)
        .get() as { created_at?: string } | undefined;
      const evalAgeMs = lastEval?.created_at ? Date.now() - Date.parse(lastEval.created_at) : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(evalAgeMs) || evalAgeMs >= 60 * 60 * 1000) {
        evaluateLeadershipPerformance('CEO-001', 'CEO');
      }
    } catch {
      // keep leadership cycle resilient
    }
    leadershipCycleId = leadershipResult.id;
    let topPriorityText = 'إدارة المخاطر والتنفيذ';
    try {
      const parsedPriorities = JSON.parse(leadershipResult.phase_2_priorities_json) as Array<{
        category?: string;
        action?: string;
      }>;
      if (Array.isArray(parsedPriorities) && parsedPriorities[0]) {
        topPriorityText = parsedPriorities[0].category || parsedPriorities[0].action || topPriorityText;
      }
    } catch {
      // keep default
    }

    const openPositionsRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`)
      .get() as { cnt: number };
    const openCount = openPositionsRow?.cnt ?? 0;

    const nowC = new Date().toISOString();
    decisionId = `DEC-AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const approvedStratId = unifiedGate.mgr002.approvedStrategyId;
    const strategyRow = approvedStratId
      ? ({ id: approvedStratId } as { id: string })
      : (db
          .prepare(`SELECT id FROM strategies ORDER BY CASE WHEN id = 'STRAT-001' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`)
          .get() as { id: string } | undefined);

    const wasBlockedOrRejected =
      unifiedGate.decisionClass === 'BLOCK' || unifiedGate.decisionClass === 'REJECT';
    const canApproveOpportunity =
      !wasBlockedOrRejected &&
      unifiedGate.allowed &&
      Boolean(approvedStratId) &&
      (signal === 'BUY' || signal === 'SELL') &&
      openCount < AUTO_MAX_OPEN_POSITIONS;

    const resolveGateActorRole = (source: string | null): string => {
      if (!source) return 'SYSTEM';
      if (source === 'MGR-004' || source === 'EMP-014' || source.startsWith('MGR-004/')) return 'AUDITOR';
      if (source === 'MGR-003' || source === 'EMP-011') return 'RISK';
      if (source === 'MGR-002' || source === 'EMP-006' || source === 'EMP-007' || source === 'EMP-006/MGR-002') {
        return 'STRATEGY';
      }
      if (source === 'EMP-010' || source === 'EMP-008' || source === 'FREE_GOLD_FEED') return 'MARKET_GUARD';
      if (source === 'MGR-001' || source === 'CEO-001') return 'DIRECTOR';
      return 'SYSTEM';
    };

    const effectiveBlockerActor =
      unifiedGate.decisionClass === 'BLOCK'
        ? !unifiedGate.mgr004.allowed
          ? unifiedGate.primaryBlockSource || 'MGR-004'
          : unifiedGate.mgr003.emp011Halted
            ? 'EMP-011'
            : 'MGR-003'
        : unifiedGate.decisionClass === 'REJECT'
          ? unifiedGate.primaryBlockSource || 'UNIFIED_GATE'
          : 'UNIFIED_GATE';
    const effectiveBlockerRole = resolveGateActorRole(
      unifiedGate.decisionClass === 'WAIT' || unifiedGate.decisionClass === 'ALLOW' ? null : effectiveBlockerActor
    );
    const auditorFindingsTotal =
      unifiedGate.mgr004.emp014BlockingFindings +
      unifiedGate.mgr004.openCriticalLegacyFindings +
      unifiedGate.mgr004.openCriticalMgr4Findings;

    const oppIdToInsert = strategyRow
      ? `OPP-AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
      : null;
    if (oppIdToInsert) {
      opportunityId = oppIdToInsert;
    }
    const oppStatus = wasBlockedOrRejected
      ? 'BLOCKED'
      : signal === 'WAIT'
        ? 'WAIT_NO_TRADE'
        : !approvedStratId
          ? 'UNAPPROVED_STRATEGY_BLOCKED'
          : openCount >= AUTO_MAX_OPEN_POSITIONS
            ? 'DEFERRED_MAX_POSITIONS'
            : 'APPROVED';

    const oppRiskAssessment = wasBlockedOrRejected
      ? `${unifiedGate.decisionClass === 'BLOCK' ? 'محظور' : 'مرفوض'} من البوابة الموحدة (${effectiveBlockerActor}): ${unifiedGate.primaryBlockReason || 'حوكمة/مخاطر'}`
      : signal === 'WAIT'
        ? `حياد WAIT — لا توجد فرصة تداول معتمدة للتنفيذ${unifiedGate.primaryBlockReason ? ` (معلومة سوق: ${unifiedGate.primaryBlockReason})` : ''}`
        : !approvedStratId
          ? 'محظور: لا توجد استراتيجية معتمدة رسمياً (APPROVED + demo_trading_eligible=1) — يُحظر ختم APPROVED على مسودة'
          : openCount >= AUTO_MAX_OPEN_POSITIONS
            ? `مؤجل لبلوغ الحد الأقصى للصفقات المفتوحة (${openCount}/${AUTO_MAX_OPEN_POSITIONS})`
            : `معتمد بالاستراتيجية (${approvedStratId}) بعد اجتياز MGR-002 + MGR-003/EMP-011 + MGR-004/EMP-014 (${unifiedGate.finalLots} Lots, SL/TP آلي)`;

    const safeSpreadCost = Number.isFinite(Number(liveQuote.spread))
      ? round2(Math.max(0, Number(liveQuote.spread)))
      : Number.isFinite(Number(liveQuote.ask) - Number(liveQuote.bid))
        ? round2(Math.max(0, Number(liveQuote.ask) - Number(liveQuote.bid)))
        : 0;

    const decisionType = wasBlockedOrRejected ? 'NO_TRADE' : signal === 'WAIT' ? 'WAIT' : 'ACCEPT';
    const riskClearance = unifiedGate.riskClearance;
    const cycleSkipReasonForTx =
      unifiedGate.decisionClass === 'WAIT'
        ? unifiedGate.primaryBlockReason || 'SIGNAL_IS_WAIT_NO_CLEAR_SETUP'
        : tradeSkipReason;

    // Persist autonomous_cycles + opportunities + decisions + memory_records + audit_logs + system_events
    // inside ONE atomic SQLite transaction so a decision or audit record can never exist without its cycle.
    const persistGateDecisionTx = db.transaction(() => {
      db.prepare(
        `INSERT INTO autonomous_cycles (
           id, trigger_source, status, signal, confidence, market_price, market_regime,
           decision_id, opportunity_id, leadership_cycle_id, audit_approval_status,
           trade_executed, trade_position_id, trade_skip_reason, steps_json,
           error_message, duration_ms, started_at, completed_at
         ) VALUES (?, ?, 'IN_PROGRESS', ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, '[]', NULL, 0, ?, ?)`
      ).run(
        cycleId,
        triggerSource,
        signal,
        confidence,
        marketPrice,
        marketRegime,
        decisionId,
        opportunityId,
        leadershipCycleId,
        auditApprovalStatus,
        cycleSkipReasonForTx,
        startedAt,
        nowC
      );

      if (strategyRow && opportunityId) {
        db.prepare(
          `INSERT INTO opportunities (
             id, strategy_id, symbol, timeframe, direction, strategy_conditions, data_quality,
             timeframe_alignment, execution_cost_estimate, risk_assessment, status, is_demo,
             reviewed_by, created_at, updated_at
           ) VALUES (?, ?, 'XAUUSD', 'M15', ?, ?, ?, ?, ?, ?, ?, 0, 'MGR-004', ?, ?)`
        ).run(
          opportunityId,
          strategyRow.id,
          signal,
          derived.rationale,
          `Feed (${m15Struct.dataSource}) · ConfGrade=${unifiedGate.mgr003.dataConfidenceGrade}`,
          `H4:${h4Struct.bias} | H1:${h1Struct.bias} | M15:${m15Struct.bias}`,
          safeSpreadCost,
          oppRiskAssessment,
          oppStatus,
          nowC,
          nowC
        );
      }

      db.prepare(
        `INSERT INTO decisions (
           id, decision_type, title, rationale, target_type, target_id,
           risk_clearance, audit_clearance, issued_by, created_at
         ) VALUES (?, ?, ?, ?, 'opportunities', ?, ?, ?, 'CEO-001', ?)`
      ).run(
        decisionId,
        decisionType,
        `قرار ذاتي (${unifiedGate.decisionClass}: ${signal}) لـ XAUUSD @ $${liveQuote.mid}`,
        `${derived.rationale} | دورة القيادة: ${leadershipCycleId} (${topPriorityText}) | القرار: ${unifiedGate.decisionClass} | المصدر المانع: ${unifiedGate.primaryBlockSource ?? 'NONE'} | المدقق المستقل: MGR-004 | بوابة موحدة: ${unifiedGate.primaryBlockReason || 'CLEARED'}`,
        opportunityId,
        riskClearance,
        auditApprovalStatus,
        nowC
      );

      db.prepare(`UPDATE mgr1_intelligence_reports SET sent_to_ceo = 1 WHERE id = ?`).run(mgr1Report.id);

      // Do NOT grant CEO-001 self-approval during an autonomous loop cycle;
      // approval_status must be controlled explicitly through governance verification.

      db.prepare(
        `INSERT INTO memory_records (
           id, category, title, content, source, verification_score, version, parent_id, created_by, created_at
         ) VALUES (?, 'AUTONOMOUS_EXECUTION', ?, ?, ?, ?, 1, NULL, ?, ?)`
      ).run(
        `MEM-AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        `قرار موحد [${unifiedGate.decisionClass}] ${auditApprovalStatus} · ${signal} XAUUSD`,
        `الدورة ${cycleId} | القيادة ${leadershipCycleId} | القرار ${decisionId} | التصنيف ${unifiedGate.decisionClass} | المصدر المانع ${unifiedGate.primaryBlockSource ?? 'NONE'} | المدقق المستقل MGR-004 | السعر $${liveQuote.mid} | ${unifiedGate.primaryBlockReason || derived.rationale}`,
        effectiveBlockerActor,
        Math.round(confidence),
        effectiveBlockerActor,
        nowC
      );

      appendAuditLog(
        effectiveBlockerActor,
        effectiveBlockerRole,
        'UNIFIED_PRE_EXECUTION_GATE_DECISION',
        'decisions',
        decisionId,
        {
          cycleId,
          leadershipCycleId,
          opportunityId,
          rawSignal,
          finalSignal: signal,
          decisionClass: unifiedGate.decisionClass,
          auditApprovalStatus,
          riskClearance,
          blockerSource: unifiedGate.primaryBlockSource,
          blockingSources: unifiedGate.blockingSources,
          auditorId: unifiedGate.auditorId,
          auditorBlocked: !unifiedGate.mgr004.allowed,
          auditorFindingsCount: auditorFindingsTotal,
          primaryBlockCode: unifiedGate.primaryBlockCode,
          primaryBlockReason: unifiedGate.primaryBlockReason,
          canApproveOpportunity,
          mgr002Regime: unifiedGate.mgr002.regime,
          mgr003Action: unifiedGate.mgr003.capitalAction,
          dataConfidenceGrade: unifiedGate.mgr003.dataConfidenceGrade,
          emp008Status: unifiedGate.emp008.status,
          emp010Session: unifiedGate.emp010.activeSession,
          emp014BlockingFindings: unifiedGate.mgr004.emp014BlockingFindings,
          spreadUsd: liveQuote.spread,
          maxSpreadUsd,
          quoteTimestamp: liveQuote.timestamp,
          dataSource: liveQuote.dataSource,
          blockReasons: unifiedGate.blockReasons,
        }
      );

      if (unifiedGate.decisionClass === 'BLOCK') {
        addSystemEvent(
          'AUTONOMOUS_ENGINE',
          'CRITICAL',
          `حظر حوكمي/أمني من بوابة القرار الموحدة (${effectiveBlockerActor}: ${unifiedGate.primaryBlockCode ?? 'BLOCK'})`,
          `الدورة ${cycleId} | القرار ${decisionId} | ${unifiedGate.primaryBlockReason ?? auditApprovalStatus}`,
          effectiveBlockerActor
        );
      } else if (unifiedGate.decisionClass === 'REJECT') {
        addSystemEvent(
          'AUTONOMOUS_ENGINE',
          'WARNING',
          `بوابة القرار الموحدة رفضت ${rawSignal} (${effectiveBlockerActor}: ${unifiedGate.primaryBlockCode ?? 'REJECT'})`,
          `الدورة ${cycleId} | القرار ${decisionId} | ${unifiedGate.primaryBlockReason ?? auditApprovalStatus}`,
          effectiveBlockerActor
        );
      } else if (unifiedGate.decisionClass === 'WAIT') {
        addSystemEvent(
          'AUTONOMOUS_ENGINE',
          'INFO',
          `قرار بوابة موحدة WAIT — لا توجد إشارة تداول صالحة`,
          `الدورة ${cycleId} | القرار ${decisionId}${unifiedGate.primaryBlockReason ? ` | حواجز سوق مرصودة: ${unifiedGate.primaryBlockReason} (${unifiedGate.blockingSources.join(', ')})` : ''}`,
          'UNIFIED_GATE'
        );
      } else {
        addSystemEvent(
          'AUTONOMOUS_ENGINE',
          'INFO',
          `بوابة القرار الموحدة اعتمدت إشارة ${signal}`,
          `الدورة ${cycleId} | القرار ${decisionId} | المدقق المستقل: MGR-004 | ثقة ${confidence}%`,
          'UNIFIED_GATE'
        );
      }
    });
    persistGateDecisionTx();
    cycleRowPersistedInTx = true;

    steps.push({
      stepKey: 'C_LEADERSHIP_AUDIT',
      titleAr: 'دورة القيادة اليومية وبوابة التحقق MGR-002 / MGR-003 / MGR-004',
      status: 'COMPLETED',
      detail: `دورة القيادة ${leadershipCycleId} (الأولوية: ${topPriorityText}) · القرار ${decisionId} (${decisionType} / ${unifiedGate.decisionClass}) · المصدر المانع: ${unifiedGate.primaryBlockSource ?? 'NONE'} · التدقيق المستقل MGR-004: ${auditApprovalStatus} · المخاطر: ${riskClearance}`,
      completedAt: nowC,
    });

    // ---------------------------------------------------------
    // Step د & هـ: تنفيذ الصفقة التلقائية بنفس لقطة السعر المنضبطة + SL/TP آلي
    // ---------------------------------------------------------
    currentStepKey = 'D_TRADE_EXECUTION';
    if (unifiedGate.hardGovernanceBlocked) {
      tradeSkipReason = unifiedGate.primaryBlockReason || 'BLOCKED_BY_UNIFIED_GOVERNANCE_GATE';
      steps.push({
        stepKey: 'D_TRADE_EXECUTION',
        titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
        status: 'SKIPPED',
        detail: `تم حظر التنفيذ وفق بوابة الحوكمة والتدقيق: ${tradeSkipReason}`,
        completedAt: new Date().toISOString(),
      });
      steps.push({
        stepKey: 'E_SL_TP_PROTECTION',
        titleAr: 'تطبيق وقف الخسارة SL وجني الأرباح TP تلقائياً',
        status: 'SKIPPED',
        detail: 'لم تُفتح صفقة جديدة بسبب حظر بوابة المخاطر/التدقيق.',
        completedAt: new Date().toISOString(),
      });
    } else if (signal === 'WAIT' || !unifiedGate.allowed) {
      tradeSkipReason =
        unifiedGate.primaryBlockReason || tradeSkipReason || 'SIGNAL_IS_WAIT_NO_CLEAR_SETUP';
      steps.push({
        stepKey: 'D_TRADE_EXECUTION',
        titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
        status: 'SKIPPED',
        detail: unifiedGate.primaryBlockReason
          ? `تم منع التنفيذ عبر البوابة الموحدة (${unifiedGate.primaryBlockReason})`
          : `إشارة السوق الحالية WAIT (${derived.rationale}) — لا توجد صفقة مطلوبة الآن.`,
        completedAt: new Date().toISOString(),
      });
      steps.push({
        stepKey: 'E_SL_TP_PROTECTION',
        titleAr: 'تطبيق وقف الخسارة SL وجني الأرباح TP تلقائياً',
        status: 'SKIPPED',
        detail: `تستمر مراقبة الصفقات المفتوحة حالياً (${openCount}/${AUTO_MAX_OPEN_POSITIONS}) كل 15 ثانية.`,
        completedAt: new Date().toISOString(),
      });
    } else if (openCount >= AUTO_MAX_OPEN_POSITIONS) {
      tradeSkipReason = `MAX_CONCURRENT_OPEN_POSITIONS_REACHED (${openCount}/${AUTO_MAX_OPEN_POSITIONS})`;
      steps.push({
        stepKey: 'D_TRADE_EXECUTION',
        titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
        status: 'SKIPPED',
        detail: `تم الوصول للحد الأقصى المسموح من الصفقات المفتوحة (${openCount}/${AUTO_MAX_OPEN_POSITIONS}) — لم يتم فتح صفقة ${signal} جديدة.`,
        completedAt: new Date().toISOString(),
      });
      steps.push({
        stepKey: 'E_SL_TP_PROTECTION',
        titleAr: 'تطبيق وقف الخسارة SL وجني الأرباح TP تلقائياً',
        status: 'COMPLETED',
        detail: `حماية SL/TP نشطة كل 15 ثانية على الصفقات الـ ${openCount} المفتوحة حالياً.`,
        completedAt: new Date().toISOString(),
      });
    } else {
      try {
        if (!Number.isFinite(unifiedGate.finalLots) || unifiedGate.finalLots <= 0) {
          throw Object.assign(
            new Error('تم رفض التنفيذ التلقائي (Fail-Closed): حجم العقد المحسوب من MGR-003 غير موجب.'),
            { code: 'MGR003_SIZE_BELOW_MIN_LOT' }
          );
        }
        const execLots = unifiedGate.finalLots;
        const opened = await openDemoTrade({
          userId: actor.id,
          userEmail: actor.email,
          userRole: actor.role,
          direction: signal,
          lots: execLots,
          stopLoss: null,
          takeProfit: null,
          notes: `تنفيذ ذاتي موحد (${cycleId}) · اعتماد MGR-002/003/004 (${decisionId})`,
          autonomousMode: true,
          maxSpreadUsd,
          nowMs,
          prefetchedQuote: liveQuote,
          preEvaluatedGate: unifiedGate,
        });
        tradeExecuted = true;
        tradePositionId = opened.position.id;

        const slDist = round2(Math.abs(opened.position.open_price - (opened.position.stop_loss ?? opened.position.open_price)));
        const tpDist = round2(Math.abs((opened.position.take_profit ?? opened.position.open_price) - opened.position.open_price));

        steps.push({
          stepKey: 'D_TRADE_EXECUTION',
          titleAr: `تنفيذ الصفقة التلقائي (${opened.position.lots} Lots)`,
          status: 'COMPLETED',
          detail: `تم فتح صفقة ${signal} بحجم ${opened.position.lots} Lots بسعر دخول $${opened.position.open_price} (${opened.position.id})`,
          completedAt: new Date().toISOString(),
        });
        steps.push({
          stepKey: 'E_SL_TP_PROTECTION',
          titleAr: 'تطبيق وقف الخسارة SL وجني الأرباح TP تلقائياً',
          status: 'COMPLETED',
          detail: `SL: $${opened.position.stop_loss} (فارق $${slDist}) · TP: $${opened.position.take_profit} (فارق $${tpDist}) · المراقبة النشطة كل 15 ثانية.`,
          completedAt: new Date().toISOString(),
        });
      } catch (openErr) {
        const guardCode = (openErr as { code?: string })?.code;
        const knownGateCodes = new Set([
          'MARKET_CLOSED_UTC',
          'STALE_QUOTE',
          'STORED_FALLBACK_BLOCKED',
          'NO_LIVE_QUOTE',
          'HIGH_SPREAD_BLOCKED',
          'OUT_OF_RANGE_PRICE',
          'ABNORMAL_PRICE_JUMP',
          'UNCONFIRMED_GAP_JUMP',
          'EMP010_SESSION_BLOCKED',
          'EMP008_HIGH_IMPACT_NEWS_WINDOW',
          'STALE_NEWS_BLOCK',
          'REQUEST_MORE_DATA',
          'MGR002_REGIME_UNSUITABLE',
          'MGR002_HIGH_VOL_CONFLICT',
          'MGR002_COUNTERTREND_BUY_REJECTED',
          'MGR002_COUNTERTREND_SELL_REJECTED',
          'EMP006_BUY_LIQUIDITY_REJECTION',
          'EMP006_SELL_LIQUIDITY_RECLAIM',
          'MGR002_STRATEGY_REJECTED',
          'MGR003_KILL_SWITCH_HALTED',
          'EMP011_EMERGENCY_HALT',
          'EMP011_POLICY_LIMIT_BREACHED',
          'MGR003_CAPITAL_PROTECTION_BLOCK',
          'MGR003_DATA_CONFIDENCE_C',
          'MGR003_DATA_CONFIDENCE_D',
          'MGR003_POSITION_SIZING_REJECTED',
          'MGR003_SIZE_BELOW_MIN_LOT',
          'MGR003_CORRELATED_EXPOSURE_BLOCKED',
          'OFFLINE_BUILD_MODE_ACTIVE',
          'MGR004_OPEN_CRITICAL_FINDING',
          'MGR004_UNVERIFIED_MGR4_FINDING',
          'EMP014_CRITICAL_AUDIT_FINDING',
          'MGR004_INTEGRITY_CHAIN_FAULT',
          'MGR004_MARKET_DATA_CORRUPTION',
          'LOW_ADJUSTED_CONFIDENCE_WAIT',
          'UNIFIED_GATE_BLOCKED',
        ]);
        if (guardCode && knownGateCodes.has(guardCode)) {
          const preOpenSignal = signal;
          const errMsg = openErr instanceof Error ? openErr.message : String(openErr);
          const errGate = (openErr as { gateResult?: UnifiedPreExecutionGateResult })?.gateResult;
          const guardSource =
            errGate?.primaryBlockSource ||
            (guardCode.startsWith('EMP010_')
              ? 'EMP-010'
              : guardCode.startsWith('EMP008_') || guardCode === 'STALE_NEWS_BLOCK'
                ? 'EMP-008'
                : guardCode === 'REQUEST_MORE_DATA'
                  ? 'MGR-003'
                : guardCode.startsWith('EMP011_')
                  ? 'EMP-011'
                  : guardCode.startsWith('EMP014_')
                    ? 'EMP-014'
                    : guardCode.startsWith('EMP006_')
                      ? 'EMP-006/MGR-002'
                      : guardCode.startsWith('EMP007_')
                        ? 'EMP-007'
                        : guardCode.startsWith('MGR002_')
                          ? 'MGR-002'
                          : guardCode.startsWith('MGR004_') || guardCode === 'OFFLINE_BUILD_MODE_ACTIVE'
                            ? 'MGR-004'
                            : guardCode.startsWith('MGR003_')
                              ? 'MGR-003'
                              : ['MARKET_CLOSED_UTC', 'STALE_QUOTE', 'STORED_FALLBACK_BLOCKED', 'NO_LIVE_QUOTE', 'HIGH_SPREAD_BLOCKED', 'OUT_OF_RANGE_PRICE', 'ABNORMAL_PRICE_JUMP', 'UNCONFIRMED_GAP_JUMP'].includes(guardCode)
                                ? 'FREE_GOLD_FEED'
                                : 'UNIFIED_GATE');
          const guardRole = resolveGateActorRole(guardSource);
          signal = 'WAIT';
          tradeSkipReason = `${guardCode}: ${errMsg}`;
          appendAuditLog(guardSource, guardRole, guardCode, 'autonomous_cycles', cycleId, {
            rawSignal: preOpenSignal,
            convertedTo: 'WAIT',
            decisionClass: errGate?.decisionClass ?? 'REJECT',
            blockerSource: guardSource,
            auditorId: 'MGR-004',
            reasonCode: guardCode,
            detail: errMsg,
          });
          addSystemEvent(
            'AUTONOMOUS_ENGINE',
            'WARNING',
            `منع فتح صفقة ${preOpenSignal} عند التنفيذ (${guardSource}: ${guardCode})`,
            errMsg,
            guardSource
          );
          steps.push({
            stepKey: 'D_TRADE_EXECUTION',
            titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
            status: 'SKIPPED',
            detail: errMsg,
            completedAt: new Date().toISOString(),
          });
          steps.push({
            stepKey: 'E_SL_TP_PROTECTION',
            titleAr: 'تطبيق وقف الخسارة SL وجني الأرباح TP تلقائياً',
            status: 'SKIPPED',
            detail: `تستمر مراقبة الصفقات المفتوحة حالياً (${openCount}/${AUTO_MAX_OPEN_POSITIONS}) كل 15 ثانية.`,
            completedAt: new Date().toISOString(),
          });
        } else {
          throw openErr;
        }
      }
    }

    // ---------------------------------------------------------
    // Step و: المزامنة الشاملة الدقيقة لكل أجزاء المؤسسة (المدراء MGR-001..004 + الوحدات EMP-001..015)
    // ---------------------------------------------------------
    currentStepKey = 'F_FULL_SYSTEM_SYNC';
    const nowSync = new Date().toISOString();
    const syncNotes: string[] = [];

    try {
      const checks = (await runFullConnectivityProbe(actor.id, actor.role, {
        reason: 'AUTO_5M_CYCLE',
        skipAuditLog: true,
      })) as Array<{ connection_status?: string }>;
      const connectedCount = checks.filter((c) => c.connection_status === 'CONNECTED').length;
      syncNotes.push(`الاتصالات (${connectedCount}/${checks.length})`);
    } catch {
      syncNotes.push('الاتصالات (فحص جزئي)');
    }

    let persistedEmp10: Emp010SessionEvaluation | undefined;
    try {
      persistedEmp10 = evaluateSessionAndLiquidityConditions({
        nowMs,
        spreadUsd: liveQuote.spreadReported === false ? null : liveQuote.spread,
        spreadReported: liveQuote.spreadReported,
        maxSpreadUsd,
        volatilityClass: mgr2Preview.indicators.volatilityClassification,
        atr14: mgr2Preview.indicators.atr14,
        cycleId,
        persistSnapshot: true,
      });
      syncNotes.push(`EMP-010 (${persistedEmp10.activeSession})`);
    } catch {
      // non-fatal
    }

    // Track truthful per-mind status for ALL 10 Group 1 minds (CEO-001, MGR-001..004, EMP-001..005)
    const group1Statuses: Record<string, Group1MindStatus> = {
      'CEO-001': leadershipCycleId ? 'ACTIVE' : 'DEGRADED',
      'MGR-001': 'DEGRADED',
      'MGR-002': 'DEGRADED',
      'MGR-003': 'DEGRADED',
      'MGR-004': 'DEGRADED',
      'EMP-001': 'IDLE',
      'EMP-002': 'IDLE',
      'EMP-003': 'IDLE',
      'EMP-004': 'IDLE',
      'EMP-005': 'IDLE',
    };

    try {
      refreshMgr1LifecycleStages(nowSync);
      group1Statuses['MGR-001'] = mgr1Report?.id ? 'ACTIVE' : 'DEGRADED';
      syncNotes.push('MGR-001');
    } catch {
      group1Statuses['MGR-001'] = 'ERROR';
    }

    let mgr2SummaryTask = `نظام السوق: ${unifiedGate.mgr002.regime} | ${unifiedGate.mgr002.strategySelectionVerdict}`;
    try {
      const mgr2Regime = classifyMgr2MarketRegime('M15');
      const mgr2Selection = selectIntelligentStrategies('M15');
      if (strategyRow) {
        syncStrategyApprovalGate(strategyRow.id);
      }
      mgr2SummaryTask = `نظام السوق: ${mgr2Regime.regime} | ${mgr2Selection.selectionVerdict}`;
      group1Statuses['MGR-002'] = 'ACTIVE';
      db.prepare(`UPDATE agents SET status = 'ACTIVE', last_task = ?, last_updated = ? WHERE id = 'MGR-002'`).run(
        mgr2SummaryTask,
        nowSync
      );
      syncNotes.push('MGR-002');
    } catch {
      group1Statuses['MGR-002'] = 'ERROR';
    }

    let emp011HaltedLabel = 'مستقر';
    let mgr3SpecsSuffix = '';
    try {
      const riskProf = getRiskProfile();
      const acctSnap = inspectAccountProtection();
      const capProt = evaluateDynamicCapitalProtection();
      const toNullablePositive = (v: unknown): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      const mgr3BrokerOverride = {
        contractSize: toNullablePositive(riskProf.broker_contract_size),
        tickSize: toNullablePositive(riskProf.broker_tick_size),
        tickValue: toNullablePositive(riskProf.broker_tick_value),
        leverage: toNullablePositive(riskProf.broker_leverage),
        minLot: toNullablePositive(riskProf.broker_min_lot),
        lotStep: toNullablePositive(riskProf.broker_lot_step),
        maxLot: toNullablePositive(riskProf.broker_max_lot),
        accountCurrency: String(acctSnap.currency ?? '').trim().toUpperCase(),
      };
      const missingMgr3Specs: string[] = [];
      if (mgr3BrokerOverride.contractSize === null) missingMgr3Specs.push('broker_contract_size');
      if (mgr3BrokerOverride.tickSize === null) missingMgr3Specs.push('broker_tick_size');
      if (mgr3BrokerOverride.tickValue === null) missingMgr3Specs.push('broker_tick_value');
      if (mgr3BrokerOverride.leverage === null) missingMgr3Specs.push('broker_leverage');
      if (mgr3BrokerOverride.minLot === null) missingMgr3Specs.push('broker_min_lot');
      if (mgr3BrokerOverride.lotStep === null) missingMgr3Specs.push('broker_lot_step');
      if (mgr3BrokerOverride.maxLot === null) missingMgr3Specs.push('broker_max_lot');
      if (!mgr3BrokerOverride.accountCurrency) missingMgr3Specs.push('account_currency');

      const confGrade = gradeDataConfidenceV2({
        timeframe: 'M15',
        brokerOverride: mgr3BrokerOverride,
        commissionPerLot: 0,
        spreadPips: Number((liveQuote.spread * 10).toFixed(2)),
      });
      try {
        ensureEmp011Database();
        const emp11Halt = getActiveEmergencyHalt();
        emp011HaltedLabel = emp11Halt.halted ? `HALTED (${emp11Halt.protectionLevel})` : 'CLEAR';
      } catch {
        emp011HaltedLabel = 'LOCAL_OK';
      }
      group1Statuses['MGR-003'] = 'ACTIVE';
      mgr3SpecsSuffix =
        missingMgr3Specs.length > 0 ? ` | REQUEST_MORE_DATA (${missingMgr3Specs.join(',')})` : '';
      db.prepare(`UPDATE agents SET status = 'ACTIVE', last_task = ?, last_updated = ? WHERE id = 'MGR-003'`).run(
        `حماية رأس المال: ${capProt.action} | ثقة البيانات: ${confGrade.grade}${mgr3SpecsSuffix} | Equity $${acctSnap.equity ?? '—'} | EMP-011=${emp011HaltedLabel}`,
        nowSync
      );
      syncNotes.push('MGR-003');
    } catch {
      group1Statuses['MGR-003'] = 'ERROR';
    }

    let emp014OpenBlockers = unifiedGate.mgr004.emp014BlockingFindings;
    try {
      syncTestingGovernanceMatrix();
      const workforce = evaluateInstitutionalWorkforce();
      const warnings = runPredictiveQualityEarlyWarnings();
      try {
        ensureEmp014Database();
        emp014OpenBlockers = listAuditFindings().filter(
          (f) =>
            (f.severity === 'CRITICAL' || f.severity === 'HIGH') &&
            !['CLOSED', 'VERIFIED_FIXED', 'RESOLVED'].includes(String(f.status).toUpperCase())
        ).length;
      } catch {
        // keep value from unified gate
      }
      group1Statuses['MGR-004'] = 'ACTIVE';
      db.prepare(`UPDATE agents SET status = 'ACTIVE', last_task = ?, last_updated = ? WHERE id = 'MGR-004'`).run(
        `تدقيق MGR-004: ${workforce.length} وحدة مقيمة · ${warnings.length} إنذار مبكر · EMP-014 مخالفات حرجة=${emp014OpenBlockers}`,
        nowSync
      );
      syncNotes.push(`MGR-004 (${workforce.length} وحدة)`);
    } catch {
      group1Statuses['MGR-004'] = 'ERROR';
    }

    // Run real pure causal deterministic engines for EMP-001..EMP-005 (EMP-005 strictly RESEARCH_ONLY)
    const g1Telemetry = runGroup1SpecialistTelemetry({
      nowMs,
      marketPrice: liveQuote.mid,
      spreadUsd: liveQuote.spreadReported === false ? undefined : liveQuote.spread,
    });
    for (const id of ['EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005'] as const) {
      group1Statuses[id] = g1Telemetry.outcomes[id].status;
    }
    syncNotes.push(
      `G1-Specialists (${g1Telemetry.activeCount}/5 ACTIVE, ${g1Telemetry.barsAnalyzed} M15 bars, ${g1Telemetry.durationMs}ms)`
    );

    // Run real deterministic non-destructive telemetry across ALL 10 Group 2 minds (EMP-006..EMP-015)
    const g2Telemetry = runGroup2SpecialistTelemetry({
      nowMs,
      cycleId,
      marketPrice: liveQuote.mid,
      bidPrice: liveQuote.bid,
      spreadUsd: liveQuote.spreadReported === false ? null : liveQuote.spread,
      spreadReported: liveQuote.spreadReported,
      maxSpreadUsd,
      volatilityClass: mgr2Preview.indicators.volatilityClassification,
      atr14: mgr2Preview.indicators.atr14,
      proposedLots: unifiedGate.finalLots || AUTO_DEFAULT_LOTS,
      persistEmp010Snapshot: false,
      preComputedEmp008Risk: emp008Risk,
      preComputedEmp010Session: persistedEmp10,
    });
    syncNotes.push(
      `G2-Minds (${g2Telemetry.activeCount}/10 ACTIVE, ${g2Telemetry.idleCount} IDLE, ${g2Telemetry.degradedCount} DEGRADED, ${g2Telemetry.durationMs}ms)`
    );

    // Group 1 updates (truthful per-mind status & real engine output — ZERO static fake strings)
    const group1TaskMap: Record<string, string> = {
      'CEO-001': `قيادة الدورة ${cycleId} · الأولوية: ${topPriorityText} · القرار: ${signal}`,
      'MGR-001': `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime}) · ثقة ${confidence}%`,
      'MGR-002': mgr2SummaryTask,
      'MGR-003': `حماية رأس المال: ${unifiedGate.mgr003.capitalAction} · ثقة=${unifiedGate.mgr003.dataConfidenceGrade}${mgr3SpecsSuffix} · EMP-011=${emp011HaltedLabel}`,
      'MGR-004': `تدقيق MGR-004 مستقل · مخالفات EMP-014 الحرجة=${emp014OpenBlockers} · حظر MGR-004=${unifiedGate.mgr004.allowed ? 'لا' : 'نعم'} · قرار البوابة=${unifiedGate.decisionClass}`,
      'EMP-001': g1Telemetry.outcomes['EMP-001'].summaryText,
      'EMP-002': g1Telemetry.outcomes['EMP-002'].summaryText,
      'EMP-003': g1Telemetry.outcomes['EMP-003'].summaryText,
      'EMP-004': g1Telemetry.outcomes['EMP-004'].summaryText,
      'EMP-005': g1Telemetry.outcomes['EMP-005'].summaryText,
    };

    const updAgentTruthful = db.prepare(
      `UPDATE agents SET status = ?, last_task = COALESCE(?, last_task), last_report = ?, last_updated = ? WHERE id = ?`
    );
    for (const [unitId, taskText] of Object.entries(group1TaskMap)) {
      updAgentTruthful.run(group1Statuses[unitId] ?? 'IDLE', taskText, cycleHeadline, nowSync, unitId);
    }

    // Group 2 (EMP-006..EMP-015) — real per-mind status & real engine telemetry (ZERO blind ACTIVE stamps)
    const group2Statuses: Record<string, string> = {};
    for (const unitId of GROUP2_MIND_IDS) {
      const outcome = g2Telemetry.outcomes[unitId];
      group2Statuses[unitId] = outcome.status;
      updAgentTruthful.run(outcome.status, outcome.summaryText, cycleHeadline, nowSync, unitId);
    }

    const group1Values = Object.entries(group1Statuses);
    const group1ActiveCount = group1Values.filter(([, s]) => s === 'ACTIVE').length;
    const group1NonActive = group1Values.filter(([, s]) => s !== 'ACTIVE').map(([id, s]) => `${id}:${s}`);

    const group2Values = Object.entries(group2Statuses);
    const group2ActiveCount = group2Values.filter(([, s]) => s === 'ACTIVE').length;
    const group2NonActive = group2Values.filter(([, s]) => s !== 'ACTIVE').map(([id, s]) => `${id}:${s}`);

    if (group1ActiveCount < 10) {
      addSystemEvent(
        'AUTONOMOUS_ENGINE',
        'WARNING',
        `انخفاض العقول النشطة في المجموعة الأولى (${group1ActiveCount}/10)`,
        `الوحدات غير النشطة: ${group1NonActive.join(', ')}`,
        actor.id
      );
    }

    const EXPECTED_STANDBY_IDLE_UNITS = new Set(['EMP-012', 'EMP-015']);
    const group2UnexpectedNonActive = group2Values
      .filter(([id, s]) => s !== 'ACTIVE' && !(s === 'IDLE' && EXPECTED_STANDBY_IDLE_UNITS.has(id)))
      .map(([id, s]) => `${id}:${s}`);

    if (group2UnexpectedNonActive.length > 0) {
      addSystemEvent(
        'AUTONOMOUS_ENGINE',
        'WARNING',
        `رصد عقول غير نشطة في المجموعة الثانية (${group2ActiveCount}/10)`,
        `الحالات غير المتوقعة: ${group2UnexpectedNonActive.join(', ')} · كافة الحالات: ${group2NonActive.join(', ')}`,
        actor.id
      );
    }

    const group1Summary = {
      activeCount: group1ActiveCount,
      totalCount: 10,
      nonActive: group1NonActive,
      barsAnalyzed: g1Telemetry.barsAnalyzed,
      durationMs: g1Telemetry.durationMs,
      zeroLiveExecutionEmp005: true,
      statuses: group1Statuses,
    };

    const group2Summary = {
      activeCount: group2ActiveCount,
      idleCount: g2Telemetry.idleCount,
      degradedCount: g2Telemetry.degradedCount,
      errorCount: g2Telemetry.errorCount,
      totalCount: 10,
      nonActive: group2NonActive,
      durationMs: g2Telemetry.durationMs,
      zeroLiveExecution: g2Telemetry.zeroLiveExecution,
      statuses: group2Statuses,
    };

    db.prepare(
      `INSERT INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('LAST_FULL_APP_SYNC_JSON', ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(
      JSON.stringify({
        cycleId,
        syncedAt: nowSync,
        marketPrice: liveQuote.mid,
        signal,
        confidence,
        auditApprovalStatus,
        emp008Status: emp008Risk.status,
        emp010Session: emp010Session.activeSession,
        mgr002Regime: unifiedGate.mgr002.regime,
        mgr003Action: unifiedGate.mgr003.capitalAction,
        group1Summary,
        group2Summary,
        syncedModules: syncNotes,
      }),
      actor.id,
      nowSync
    );

    steps.push({
      stepKey: 'F_FULL_SYSTEM_SYNC',
      titleAr: 'مزامنة وتحديث المؤسسة بالكامل (المجموعتان الأولى والثانية فعلياً + مزامنة الاتصالات)',
      status: 'COMPLETED',
      detail: `تم تحديث ${syncNotes.join(' · ')} (المجموعة الأولى: ${group1ActiveCount}/10 · المجموعة الثانية: ${group2ActiveCount}/10) وحفظ اللقطة الدائمة.`,
      completedAt: nowSync,
    });

    const effectiveWaitReason = tradeSkipReason ?? unifiedGate.primaryBlockReason;
    const marketClosedOrStale = isMarketClosedOrStaleReason(effectiveWaitReason);

    // Connect institutional contextual memory & conflict detection directly into decision cycle telemetry
    // Skip write-heavy reuse tracking when market is closed / quote is stale to avoid spurious DB/outbox churn.
    const memoryContextByMind: Record<string, { retrievedCount: number; confirmedCount: number; conflictCount: number; advisoryDelta: number }> = {};
    for (const mId of ALLOWED_LEARNING_MINDS) {
      try {
        const hints = buildMindMemoryContextHints({
          mindId: mId,
          regime: marketRegime,
          sessionName: emp010Session.activeSession ?? null,
          trackReuse: !marketClosedOrStale,
          limit: 6,
        });
        memoryContextByMind[mId] = {
          retrievedCount: hints.retrievedCount,
          confirmedCount: hints.confirmedCount,
          conflictCount: hints.conflictCount,
          advisoryDelta: hints.advisoryConfidenceDelta,
        };
      } catch (err) {
        recordLearningHookFailure(`autonomousLoopEngine.memoryHints.${mId}`, err);
      }
    }
    const memSummaryTotal = Object.values(memoryContextByMind).reduce((s, m) => s + m.retrievedCount, 0);
    const memConfirmedTotal = Object.values(memoryContextByMind).reduce((s, m) => s + m.confirmedCount, 0);
    const lastSyncStep = steps[steps.length - 1];
    if (lastSyncStep && lastSyncStep.stepKey === 'F_FULL_SYSTEM_SYNC' && memSummaryTotal > 0) {
      lastSyncStep.detail = `${lastSyncStep.detail} · ذاكرة سياقية: ${memSummaryTotal} (${memConfirmedTotal} مؤكد)`;
    }

    shadowLearningTaskPayload = {
      cycleId,
      finalSignal: signal,
      rawSignal,
      activeConfidence: confidence,
      shadowSignal: shadowFinalSignal,
      shadowConfidence: shadowAdjustedConfidence,
      marketPrice: liveQuote.mid,
      referencePriceBefore: m15Struct.lastPrice ?? null,
      spreadUsd: liveQuote.spread,
      atr14:
        typeof mgr2Preview.indicators.atr14 === 'number' && Number.isFinite(mgr2Preview.indicators.atr14) && mgr2Preview.indicators.atr14 > 0
          ? mgr2Preview.indicators.atr14
          : null,
      marketRegime,
      hardGovernanceBlocked: unifiedGate.hardGovernanceBlocked,
      waitReason: effectiveWaitReason,
      marketClosedOrStale: isMarketClosedOrStaleReason(effectiveWaitReason),
      memoryContextByMind,
    };
  } catch (err) {
    status = 'FAILED';
    errorMessage = err instanceof Error ? err.message : String(err);
    auditApprovalStatus = auditApprovalStatus === 'PENDING' ? 'FAILED_BEFORE_AUDIT' : auditApprovalStatus;
    steps.push({
      stepKey: currentStepKey,
      titleAr: 'استثناء أثناء الدورة التلقائية',
      status: 'FAILED',
      detail: errorMessage,
      completedAt: new Date().toISOString(),
    });
    addSystemEvent('AUTONOMOUS_ENGINE', 'WARNING', `تعثر دورة التشغيل الذاتي (${currentStepKey})`, errorMessage, actor.id);
  } finally {
    // Only release lock if this invocation still owns it (prevents stale cycle from clobbering newer cycle)
    if (activeCycleToken === cycleId) {
      cycleInFlight = false;
      activeCycleToken = null;
      cycleStartedAtMs = 0;
    }
  }

  const completedAt = new Date().toISOString();
  const durationMs = Math.max(1, Date.now() - startedMs);
  const stepsJson = JSON.stringify(steps);

  lastCycleTriggerSource = triggerSource;
  if (status === 'COMPLETED') {
    consecutiveFailures = 0;
    transientRetriesUsed = 0;
    lastErrorMessage = null;
    lastSuccessfulCycleAt = completedAt;
    if (masterLoopRetryTimeout) {
      clearTimeout(masterLoopRetryTimeout);
      masterLoopRetryTimeout = null;
    }
    retryScheduledAt = null;
  } else {
    consecutiveFailures += 1;
    lastFailureAt = completedAt;
    lastErrorMessage = errorMessage;
    if (
      (triggerSource === 'AUTO_5M_LOOP' || triggerSource === 'STARTUP_SYNC') &&
      transientRetriesUsed < MAX_TRANSIENT_RETRIES &&
      masterLoopTimer !== null &&
      isFullAutoEnabled() &&
      getRiskProfile().halted !== 1
    ) {
      transientRetriesUsed += 1;
      retryScheduledAt = new Date(Date.now() + TRANSIENT_RETRY_DELAY_MS).toISOString();
      if (masterLoopRetryTimeout) clearTimeout(masterLoopRetryTimeout);
      masterLoopRetryTimeout = setTimeout(() => {
        masterLoopRetryTimeout = null;
        retryScheduledAt = null;
        if (!isFullAutoEnabled() || cycleInFlight || getRiskProfile().halted === 1) return;
        void runMasterAutonomousCycle('RETRY_RECOVERY').catch((retryErr) => {
          console.warn('[AutonomousLoop] Retry recovery cycle failed:', retryErr instanceof Error ? retryErr.message : retryErr);
        });
      }, TRANSIENT_RETRY_DELAY_MS);
      if (typeof masterLoopRetryTimeout.unref === 'function') {
        masterLoopRetryTimeout.unref();
      }
    }
  }
  persistEngineState(actor.id);

  try {
    if (cycleRowPersistedInTx) {
      db.prepare(
        `UPDATE autonomous_cycles
         SET status = ?, signal = ?, confidence = ?, market_price = ?, market_regime = ?,
             audit_approval_status = ?, trade_executed = ?, trade_position_id = ?,
             trade_skip_reason = ?, steps_json = ?, error_message = ?, duration_ms = ?,
             completed_at = ?
         WHERE id = ?`
      ).run(
        status,
        signal,
        confidence,
        marketPrice,
        marketRegime,
        auditApprovalStatus,
        tradeExecuted ? 1 : 0,
        tradePositionId,
        tradeSkipReason,
        stepsJson,
        errorMessage,
        durationMs,
        completedAt,
        cycleId
      );
    } else {
      db.prepare(
        `INSERT INTO autonomous_cycles (
           id, trigger_source, status, signal, confidence, market_price, market_regime,
           decision_id, opportunity_id, leadership_cycle_id, audit_approval_status,
           trade_executed, trade_position_id, trade_skip_reason, steps_json,
           error_message, duration_ms, started_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        cycleId,
        triggerSource,
        status,
        signal,
        confidence,
        marketPrice,
        marketRegime,
        decisionId,
        opportunityId,
        leadershipCycleId,
        auditApprovalStatus,
        tradeExecuted ? 1 : 0,
        tradePositionId,
        tradeSkipReason,
        stepsJson,
        errorMessage,
        durationMs,
        startedAt,
        completedAt
      );
    }
  } catch (dbErr) {
    console.error('[AutonomousCycle] Failed to persist cycle row:', dbErr instanceof Error ? dbErr.message : dbErr);
  }

  if (masterLoopTimer) {
    if (triggerSource === 'MANUAL_TRIGGER' || triggerSource === 'STARTUP_SYNC' || triggerSource === 'RETRY_RECOVERY') {
      rescheduleMasterLoopTimer();
    } else {
      nextCycleAt = new Date(Date.now() + MASTER_LOOP_INTERVAL_MS).toISOString();
    }
  }

  console.log(
    `[AutonomousCycle] ${cycleId} | trigger=${triggerSource} | status=${status} | signal=${signal} (${confidence}%) | price=$${marketPrice ?? 'N/A'} | executed=${tradeExecuted ? 'YES' : 'NO'}${tradeSkipReason ? ` (${tradeSkipReason.slice(0, 60)})` : ''} | ${durationMs}ms`
  );

  schedulePostgresSnapshotSync(db);

  if (shadowLearningTaskPayload) {
    const task = shadowLearningTaskPayload;
    setImmediate(() => {
      try {
        if (!db.open) return;
        const trackedMinds: LearningMindId[] = ['CEO-001', 'MGR-001', 'MGR-002', 'EMP-005', 'EMP-006', 'EMP-007'];
        for (const mindId of trackedMinds) {
          const shadowState = getShadowMindWeights(mindId);
          if (shadowState.isShadowCandidate && !isCandidateAcceptingShadowEvidence(shadowState.version)) {
            continue;
          }
          recordShadowComparison({
            mindId,
            cycleOrTradeId: task.cycleId,
            activeDecision: task.finalSignal,
            shadowDecision: task.shadowSignal,
            activeConfidence: task.activeConfidence,
            shadowConfidence: task.shadowConfidence,
            details: {
              rawSignal: task.rawSignal,
              marketPrice: task.marketPrice,
              marketRegime: task.marketRegime,
              atr14: task.atr14,
              hardGovernanceBlocked: task.hardGovernanceBlocked,
              marketClosedOrStale: Boolean(task.marketClosedOrStale),
              memoryContext: task.memoryContextByMind?.[mindId] ?? null,
            },
          });
        }

        // Skip recording episodic lessons and counterfactual rewards when market is closed / quote is stale
        if (task.marketClosedOrStale) {
          console.log(`[AutonomousCycle] ${task.cycleId} skipped learning reward/memory write (market closed/stale).`);
          return;
        }

        // Episodic decision record for CEO-001
        try {
          recordInstitutionalLesson({
            mindId: 'CEO-001',
            category: 'EPISODIC_DECISION',
            memoryKey: `CYCLE_${task.finalSignal}_${task.marketRegime || 'UNKNOWN'}`,
            title: `دورة ${task.cycleId}: ${task.finalSignal} (${task.marketRegime || 'UNKNOWN'})`,
            summary: `إشارة أولية=${task.rawSignal} · نهائي=${task.finalSignal} · ثقة=${task.activeConfidence}% · ظل=${task.shadowSignal}`,
            polarity: task.hardGovernanceBlocked ? 'NEGATIVE' : 'NEUTRAL',
            regime: task.marketRegime,
            sourceDecisionId: task.cycleId,
            evidenceId: task.cycleId,
          });
        } catch (err) {
          recordLearningHookFailure('autonomousLoopEngine.recordEpisodicLesson', err);
        }

        const backfill = backfillUnresolvedCounterfactualWaitsAndComparisons({
          currentCycleId: task.cycleId,
          currentMarketPrice: task.marketPrice,
          spreadUsd: task.spreadUsd,
          atr14: task.atr14,
          regimeLabel: task.marketRegime,
          horizonMs: 15 * 60_000, // Match M15 candle timeframe to eliminate artificial UNRESOLVED_NO_HORIZON_BARS
          batchLimit: 25,
          evaluationMode: 'SHADOW',
        });

        try {
          evaluateAndPromoteEligibleShadowMinds('AUTONOMOUS_PROMOTION_GATE');
        } catch (err) {
          recordLearningHookFailure('autonomousLoopEngine.evaluateAndPromotePreUpdate', err);
        }

        const resolvedWaitEvaluations = backfill.waitEvaluationRecords.filter(
          (e) => e.outcomeClassification !== 'UNRESOLVED' && e.outcomeClassification !== 'INSUFFICIENT_EVIDENCE'
        );
        if (resolvedWaitEvaluations.length > 0) {
          for (const mindId of ALLOWED_LEARNING_MINDS) {
            try {
              const drift = evaluateMindDriftState(mindId, {
                onAutoRollback: (id, reason) => {
                  rollbackMindWeights(id, reason, 'DRIFT_AUTO_ROLLBACK');
                },
              });
              if (
                drift.driftState === 'DEGRADED_PAUSE_LEARNING' ||
                drift.driftState === 'AUTO_ROLLBACK' ||
                drift.driftState === 'GOVERNANCE_BLOCKED'
              ) {
                continue;
              }
              const shadowEvals = listRewardEvaluations(mindId, 20, 'SHADOW');
              if (shadowEvals.length >= 3) {
                updateShadowWeightsBounded(mindId, {
                  evaluationMode: 'SHADOW',
                  minEvaluationsRequired: 3,
                  lookbackEvaluations: 8,
                  sourceType: 'AUTONOMOUS_WAIT_BACKFILL',
                  sourceRefId: task.cycleId,
                  idempotencyKey: `WAIT-BACKFILL-${task.cycleId}-${mindId}`,
                  changeReason: `تحديث ظل تلقائي منضبط بعد تقييم ${backfill.evaluatedWaitsCount} دورة انتظار بديلة`,
                });
              }
            } catch (err) {
              recordLearningHookFailure(`autonomousLoopEngine.updateShadowWeightsBounded.${mindId}`, err);
            }
          }
        }

        try {
          evaluateAndPromoteEligibleShadowMinds('AUTONOMOUS_PROMOTION_GATE');
        } catch (err) {
          recordLearningHookFailure('autonomousLoopEngine.evaluateAndPromoteEligibleShadowMinds', err);
        }
      } catch (err) {
        recordLearningHookFailure('autonomousLoopEngine.shadowLearningSetImmediate', err);
      }
    });
  }

  const saved = db.prepare(`SELECT * FROM autonomous_cycles WHERE id = ?`).get(cycleId) as AutonomousCycleRecord | undefined;
  if (!saved) {
    return {
      id: cycleId,
      trigger_source: triggerSource,
      status,
      signal,
      confidence,
      market_price: marketPrice,
      market_regime: marketRegime,
      decision_id: decisionId,
      opportunity_id: opportunityId,
      leadership_cycle_id: leadershipCycleId,
      audit_approval_status: auditApprovalStatus,
      trade_executed: tradeExecuted ? 1 : 0,
      trade_position_id: tradePositionId,
      trade_skip_reason: tradeSkipReason,
      steps_json: stepsJson,
      error_message: errorMessage,
      duration_ms: durationMs,
      started_at: startedAt,
      completed_at: completedAt,
      steps,
    };
  }
  return { ...saved, steps };
}

function runScheduledLoopTick(): void {
  if (!isFullAutoEnabled()) return;
  if (getRiskProfile().halted === 1) {
    // Respect emergency kill-switch halt: do not run new cycles or mutate decisions while HALTED
    return;
  }
  if (cycleInFlight) {
    nextCycleAt = new Date(Date.now() + MASTER_LOOP_INTERVAL_MS).toISOString();
    return;
  }
  void runMasterAutonomousCycle('AUTO_5M_LOOP').catch((err) => {
    console.warn('[AutonomousLoop] 5-min cycle error:', err instanceof Error ? err.message : err);
  });
}

function startMasterLoopTimer(): void {
  if (masterLoopTimer) return;
  nextCycleAt = new Date(Date.now() + MASTER_LOOP_INTERVAL_MS).toISOString();
  masterLoopTimer = setInterval(runScheduledLoopTick, MASTER_LOOP_INTERVAL_MS);
  if (typeof masterLoopTimer.unref === 'function') {
    masterLoopTimer.unref();
  }
}

function rescheduleMasterLoopTimer(): void {
  if (masterLoopTimer) {
    clearInterval(masterLoopTimer);
    masterLoopTimer = null;
  }
  startMasterLoopTimer();
}

function scheduleCatchupCycleIfStale(delayMs: number): void {
  if (masterLoopStartupTimeout) return;
  const lastRow = db
    .prepare(`SELECT started_at FROM autonomous_cycles ORDER BY started_at DESC LIMIT 1`)
    .get() as { started_at?: string } | undefined;
  const elapsedSinceLastMs = lastRow?.started_at ? Date.now() - Date.parse(lastRow.started_at) : Number.POSITIVE_INFINITY;

  if (!Number.isFinite(elapsedSinceLastMs) || elapsedSinceLastMs >= MASTER_LOOP_INTERVAL_MS) {
    masterLoopStartupTimeout = setTimeout(() => {
      masterLoopStartupTimeout = null;
      if (!isFullAutoEnabled() || cycleInFlight || getRiskProfile().halted === 1) return;
      void runMasterAutonomousCycle('STARTUP_SYNC').catch((err) => {
        console.warn('[AutonomousLoop] Startup/catchup cycle skipped:', err instanceof Error ? err.message : err);
      });
    }, delayMs);
    if (typeof masterLoopStartupTimeout.unref === 'function') {
      masterLoopStartupTimeout.unref();
    }
  }
}

function stopMasterLoopTimer(): void {
  if (masterLoopStartupTimeout) {
    clearTimeout(masterLoopStartupTimeout);
    masterLoopStartupTimeout = null;
  }
  if (masterLoopRetryTimeout) {
    clearTimeout(masterLoopRetryTimeout);
    masterLoopRetryTimeout = null;
  }
  if (masterLoopTimer) {
    clearInterval(masterLoopTimer);
    masterLoopTimer = null;
  }
  retryScheduledAt = null;
  nextCycleAt = null;
}

function runOutboxDrainTick(): void {
  if (outboxDrainInFlight || !isPostgresConfigured()) return;
  const stats = getMindSyncOutboxStats(db);
  if (stats.pending === 0 && stats.processing === 0) return;
  outboxDrainInFlight = true;
  void getPostgresPool()
    .then(async (pool) => {
      if (!pool) return;
      await processMindSyncOutbox(pool, db, 50, {
        respectBackoff: true,
        workerId: 'AUTONOMOUS-OUTBOX-DRAIN',
      });
    })
    .catch((err) => {
      recordLearningHookFailure('autonomousLoopEngine.outboxDrainTick', err);
    })
    .finally(() => {
      outboxDrainInFlight = false;
    });
}

function startOutboxDrainTimer(): void {
  if (outboxDrainTimer) return;
  outboxDrainTimer = setInterval(runOutboxDrainTick, OUTBOX_DRAIN_INTERVAL_MS);
  if (typeof outboxDrainTimer.unref === 'function') {
    outboxDrainTimer.unref();
  }
}

function stopOutboxDrainTimer(): void {
  if (outboxDrainTimer) {
    clearInterval(outboxDrainTimer);
    outboxDrainTimer = null;
  }
}

export function isMasterAutonomousCycleInFlight(): boolean {
  return cycleInFlight;
}

export function initAutonomousSystem(): void {
  loadPersistedEngineState();
  registerMasterCycleInFlightProbe(isMasterAutonomousCycleInFlight);
  try {
    const recovered = recoverStaleProcessingOutboxEntries(120_000, db);
    if (recovered > 0) {
      console.log(`[AutonomousLoop] Recovered ${recovered} stale outbox PROCESSING leases back to PENDING.`);
    }
  } catch (err) {
    recordLearningHookFailure('autonomousLoopEngine.recoverStaleProcessingOutboxEntries', err);
  }
  startOutboxDrainTimer();

  // Always keep the 15-second SL/TP monitor running so any open demo position is protected 24/7
  startDemoPriceMonitor(PRICE_MONITOR_INTERVAL_MS);

  // Start bounded autonomous strategy research scheduler (respects RESEARCH_AUTONOMOUS_ENABLED & single-flight & RAM guard)
  try {
    startAutonomousResearchScheduler();
  } catch (err) {
    console.warn('[AutonomousLoop] Research scheduler startup warning:', err instanceof Error ? err.message : err);
  }

  const enabled = isFullAutoEnabled();
  if (!enabled) {
    console.log('[AutonomousLoop] Initialized in PAUSED state (FULL_AUTO_ENABLED=false); 15s SL/TP monitor active.');
    return;
  }

  startMasterLoopTimer();
  scheduleCatchupCycleIfStale(1500);

  console.log('[AutonomousLoop] FULL AUTO active: 5-min Master Cycle + 15-sec SL/TP Protection Monitor.');
}

export function stopAutonomousSystem(): void {
  registerMasterCycleInFlightProbe(null);
  stopMasterLoopTimer();
  stopOutboxDrainTimer();
  stopDemoPriceMonitor();
  stopAutonomousResearchScheduler();
}

export function getAutonomousHealthAndStatus() {
  const fullAutoEnabled = isFullAutoEnabled();
  const riskProfile = getRiskProfile();
  const account = ensureDemoAccountReady();
  const liveQuote = getStoredLatestGoldQuote();
  const monitorStats = getDemoPriceMonitorStats();

  const openPositions = db
    .prepare(`SELECT * FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN' ORDER BY opened_at DESC`)
    .all() as Array<Record<string, unknown>>;

  const lastCycleRow = db
    .prepare(`SELECT * FROM autonomous_cycles ORDER BY started_at DESC LIMIT 1`)
    .get() as AutonomousCycleRecord | undefined;

  const recentCycleRows = db
    .prepare(`SELECT * FROM autonomous_cycles ORDER BY started_at DESC LIMIT 12`)
    .all() as AutonomousCycleRecord[];

  const lastTradeRow = db
    .prepare(
      `SELECT id, account_id, symbol, direction, lots, open_price, close_price, stop_loss, take_profit,
              unrealized_pnl, realized_pnl, status, price_source, notes, opened_at, closed_at
       FROM positions
       WHERE account_id = 'ACC-PRIMARY'
       ORDER BY COALESCE(closed_at, opened_at) DESC
       LIMIT 1`
    )
    .get() as Record<string, unknown> | undefined;

  const parseCycle = (row: AutonomousCycleRecord) => {
    let steps: AutonomousCycleStep[] = [];
    try {
      steps = JSON.parse(row.steps_json) as AutonomousCycleStep[];
    } catch {
      steps = [];
    }
    return {
      id: row.id,
      triggerSource: row.trigger_source,
      status: row.status,
      signal: row.signal,
      confidence: row.confidence,
      marketPrice: row.market_price,
      marketRegime: row.market_regime,
      decisionId: row.decision_id,
      opportunityId: row.opportunity_id,
      leadershipCycleId: row.leadership_cycle_id,
      auditApprovalStatus: row.audit_approval_status,
      tradeExecuted: row.trade_executed === 1,
      tradePositionId: row.trade_position_id,
      tradeSkipReason: row.trade_skip_reason,
      steps,
      errorMessage: row.error_message,
      durationMs: row.duration_ms,
      startedAt: row.started_at,
      completedAt: row.completed_at,
    };
  };

  const masterLoopActive = masterLoopTimer !== null;
  const engineStatus: 'RUNNING' | 'PAUSED' | 'HALTED' | 'STOPPED' | 'FAILED' =
    riskProfile.halted === 1
      ? 'HALTED'
      : !fullAutoEnabled
        ? 'PAUSED'
        : !masterLoopActive
          ? 'STOPPED'
          : consecutiveFailures >= FAILED_THRESHOLD_CONSECUTIVE
            ? 'FAILED'
            : 'RUNNING';

  let lastFullSync: Record<string, unknown> | null = null;
  try {
    const syncRow = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'LAST_FULL_APP_SYNC_JSON'`)
      .get() as { value_json?: string } | undefined;
    if (syncRow?.value_json) {
      lastFullSync = JSON.parse(syncRow.value_json) as Record<string, unknown>;
    }
  } catch {
    lastFullSync = null;
  }

  let cycleStats = { completed: 0, failed: 0, executedTrades: 0, skippedTrades: 0 };
  try {
    const statsRow = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
           SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN trade_executed = 1 THEN 1 ELSE 0 END) AS executed_trades,
           SUM(CASE WHEN status = 'COMPLETED' AND trade_executed = 0 THEN 1 ELSE 0 END) AS skipped_trades
         FROM autonomous_cycles`
      )
      .get() as
      | { completed?: number | null; failed?: number | null; executed_trades?: number | null; skipped_trades?: number | null }
      | undefined;
    cycleStats = {
      completed: Number(statsRow?.completed ?? 0),
      failed: Number(statsRow?.failed ?? 0),
      executedTrades: Number(statsRow?.executed_trades ?? 0),
      skippedTrades: Number(statsRow?.skipped_trades ?? 0),
    };
  } catch {
    // keep zeros
  }

  const twelveDataConfigured = Boolean(
    process.env.TWELVE_DATA_API_KEY?.trim() || process.env.INSTITUTIONAL_API_KEY?.trim()
  );

  return {
    fullAutoEnabled,
    engine: {
      status: engineStatus,
      halted: riskProfile.halted === 1,
      haltReason: riskProfile.halt_reason,
      runningCycle: cycleInFlight,
      masterLoopActive,
      masterLoopIntervalMs: MASTER_LOOP_INTERVAL_MS,
      nextCycleAt,
      retryScheduledAt,
      consecutiveFailures,
      lastFailureAt,
      lastErrorMessage,
      lastSuccessfulCycleAt,
      lastCycleTriggerSource,
      cycleStats,
      priceMonitorActive: monitorStats.active,
      priceMonitorIntervalMs: monitorStats.intervalMs,
      priceMonitorLastRunAt: monitorStats.lastRunAt,
      priceMonitorError: monitorStats.lastError,
      lastAutoClosedTrades: monitorStats.lastAutoClosedTrades,
      openPositionsCount: openPositions.length,
      maxConcurrentPositions: AUTO_MAX_OPEN_POSITIONS,
      defaultLotSize: AUTO_DEFAULT_LOTS,
      twelveDataConfigured,
      freeMarketFeedConfigured: true,
      primaryFeedProvider: 'Deriv WS (frxXAUUSD) -> Yahoo (GC=F) + biquote.io',
      offlineMode: isOfflineBuildMode(),
    },
    lastFullSync,
    group1Summary: (lastFullSync as { group1Summary?: Record<string, unknown> } | null)?.group1Summary ?? null,
    group2Summary: (lastFullSync as { group2Summary?: Record<string, unknown> } | null)?.group2Summary ?? null,
    lastCycle: lastCycleRow ? parseCycle(lastCycleRow) : null,
    lastTrade: lastTradeRow
      ? {
          id: lastTradeRow.id,
          symbol: lastTradeRow.symbol,
          direction: lastTradeRow.direction,
          lots: lastTradeRow.lots,
          openPrice: lastTradeRow.open_price,
          closePrice: lastTradeRow.close_price,
          stopLoss: lastTradeRow.stop_loss,
          takeProfit: lastTradeRow.take_profit,
          unrealizedPnl: lastTradeRow.unrealized_pnl,
          realizedPnl: lastTradeRow.realized_pnl,
          status: lastTradeRow.status,
          priceSource: lastTradeRow.price_source,
          notes: lastTradeRow.notes,
          openedAt: lastTradeRow.opened_at,
          closedAt: lastTradeRow.closed_at,
        }
      : null,
    recentCycles: recentCycleRows.map(parseCycle),
    openPositions,
    account: {
      id: account.id,
      balance: account.balance,
      equity: account.equity,
      usedMargin: account.used_margin,
      availableMargin: account.available_margin,
      dailyPnl: account.daily_pnl,
    },
    liveQuote,
  };
}

export interface GateRecordIntegrityReport {
  checkedAt: string;
  healthy: boolean;
  counts: {
    autonomousCycles: number;
    autoDecisions: number;
    autoOpportunities: number;
    gateAuditLogs: number;
    orphanDecisionsWithoutCycle: number;
    orphanAuditLogsWithoutDecision: number;
    orphanAuditLogsWithoutCycle: number;
    orphanOpportunitiesWithoutCycle: number;
    cyclesWithoutDecision: number;
  };
  orphanDecisionIds: string[];
  orphanAuditLogIds: number[];
  orphanOpportunityIds: string[];
  cyclesWithoutDecisionIds: string[];
}

/**
 * Pure read-only integrity check across autonomous_cycles, decisions, opportunities,
 * and Unified Gate audit_logs. Never deletes or modifies historical records.
 */
export function inspectGateRecordIntegrity(): GateRecordIntegrityReport {
  const autonomousCycles = (
    db.prepare(`SELECT COUNT(*) as cnt FROM autonomous_cycles`).get() as { cnt: number }
  ).cnt;
  const autoDecisions = (
    db.prepare(`SELECT COUNT(*) as cnt FROM decisions WHERE id LIKE 'DEC-AUTO-%'`).get() as { cnt: number }
  ).cnt;
  const autoOpportunities = (
    db.prepare(`SELECT COUNT(*) as cnt FROM opportunities WHERE id LIKE 'OPP-AUTO-%'`).get() as { cnt: number }
  ).cnt;
  const gateAuditLogs = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM audit_logs
         WHERE action IN ('UNIFIED_PRE_EXECUTION_GATE_MGR004', 'UNIFIED_PRE_EXECUTION_GATE_DECISION')`
      )
      .get() as { cnt: number }
  ).cnt;

  const orphanDecisionIds = (
    db
      .prepare(
        `SELECT d.id FROM decisions d
         LEFT JOIN autonomous_cycles c ON c.decision_id = d.id
         WHERE d.id LIKE 'DEC-AUTO-%' AND c.id IS NULL
         ORDER BY d.created_at DESC`
      )
      .all() as Array<{ id: string }>
  ).map((r) => r.id);

  const orphanAuditRows = db
    .prepare(
      `SELECT a.id, a.target_id FROM audit_logs a
       LEFT JOIN decisions d ON d.id = a.target_id
       LEFT JOIN autonomous_cycles c ON c.decision_id = a.target_id
       WHERE a.action IN ('UNIFIED_PRE_EXECUTION_GATE_MGR004', 'UNIFIED_PRE_EXECUTION_GATE_DECISION')
         AND (d.id IS NULL OR c.id IS NULL)
       ORDER BY a.id DESC`
    )
    .all() as Array<{ id: number; target_id: string | null }>;

  const orphanAuditLogsWithoutDecision = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM audit_logs a
         LEFT JOIN decisions d ON d.id = a.target_id
         WHERE a.action IN ('UNIFIED_PRE_EXECUTION_GATE_MGR004', 'UNIFIED_PRE_EXECUTION_GATE_DECISION')
           AND d.id IS NULL`
      )
      .get() as { cnt: number }
  ).cnt;

  const orphanAuditLogsWithoutCycle = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM audit_logs a
         LEFT JOIN autonomous_cycles c ON c.decision_id = a.target_id
         WHERE a.action IN ('UNIFIED_PRE_EXECUTION_GATE_MGR004', 'UNIFIED_PRE_EXECUTION_GATE_DECISION')
           AND c.id IS NULL`
      )
      .get() as { cnt: number }
  ).cnt;

  const orphanOpportunityIds = (
    db
      .prepare(
        `SELECT o.id FROM opportunities o
         LEFT JOIN autonomous_cycles c ON c.opportunity_id = o.id
         WHERE o.id LIKE 'OPP-AUTO-%' AND c.id IS NULL
         ORDER BY o.created_at DESC`
      )
      .all() as Array<{ id: string }>
  ).map((r) => r.id);

  const cyclesWithoutDecisionIds = (
    db
      .prepare(
        `SELECT id FROM autonomous_cycles
         WHERE status = 'COMPLETED' AND decision_id IS NULL
         ORDER BY started_at DESC`
      )
      .all() as Array<{ id: string }>
  ).map((r) => r.id);

  const healthy =
    orphanDecisionIds.length === 0 &&
    orphanAuditLogsWithoutDecision === 0 &&
    orphanAuditLogsWithoutCycle === 0 &&
    orphanOpportunityIds.length === 0 &&
    cyclesWithoutDecisionIds.length === 0;

  return {
    checkedAt: new Date().toISOString(),
    healthy,
    counts: {
      autonomousCycles,
      autoDecisions,
      autoOpportunities,
      gateAuditLogs,
      orphanDecisionsWithoutCycle: orphanDecisionIds.length,
      orphanAuditLogsWithoutDecision,
      orphanAuditLogsWithoutCycle,
      orphanOpportunitiesWithoutCycle: orphanOpportunityIds.length,
      cyclesWithoutDecision: cyclesWithoutDecisionIds.length,
    },
    orphanDecisionIds,
    orphanAuditLogIds: orphanAuditRows.map((r) => r.id),
    orphanOpportunityIds,
    cyclesWithoutDecisionIds,
  };
}

