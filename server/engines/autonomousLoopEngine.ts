import crypto from 'node:crypto';
import { addSystemEvent, appendAuditLog, db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import { schedulePostgresSnapshotSync } from '../persistence/postgresStore.ts';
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
import { analyzeTimeframeStructure } from './marketEngine.ts';
import { generateMgr1IntelligenceReport, refreshMgr1LifecycleStages } from './marketIntelligenceEngine.ts';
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
import { runAll20Emp009Engines } from '../../EMP_009/src/engines/index.ts';
import {
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  evaluateLiveQuoteForAutonomousTrade,
  fetchFreeLiveGoldQuote,
  getStoredLatestGoldQuote,
  isQuoteEligibleForMarkToMarket,
  MAX_LIVE_QUOTE_AGE_SECONDS,
  syncFreeGoldCandlesToDb,
  type AutonomousQuoteEvaluation,
  type LiveGoldQuote,
} from './freeGoldFeedEngine.ts';

export const MASTER_LOOP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const PRICE_MONITOR_INTERVAL_MS = 15 * 1000; // 15 seconds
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
let cycleInFlight = false;
let nextCycleAt: string | null = null;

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
       WHERE status = 'ACTIVE' AND role_id IN ('SUPER ADMIN', 'CEO', 'TRADER')
       ORDER BY CASE role_id WHEN 'SUPER ADMIN' THEN 0 WHEN 'CEO' THEN 1 ELSE 2 END, created_at ASC
       LIMIT 1`
    )
    .get() as { id: string; email: string; role_id: string } | undefined;

  if (owner) {
    return { id: owner.id, email: owner.email, role: owner.role_id };
  }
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

function deriveAutonomousSignal(
  m15: ReturnType<typeof analyzeTimeframeStructure>,
  h1: ReturnType<typeof analyzeTimeframeStructure>,
  h4: ReturnType<typeof analyzeTimeframeStructure>,
  mgr1Report: Mgr1ReportRow
): {
  signal: 'BUY' | 'SELL' | 'WAIT';
  confidence: number;
  rationale: string;
} {
  if (!m15.available || typeof m15.lastPrice !== 'number') {
    return {
      signal: 'WAIT',
      confidence: 0,
      rationale: 'شموع XAUUSD M15 غير مكتملة بعد لإصدار إشارة تداول موثوقة.',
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

  if (score >= 2 && h4Bias !== 'BEARISH') {
    const conf = Math.min(95, Math.max(58, baseConf + score * 5));
    return {
      signal: 'BUY',
      confidence: conf,
      rationale: `إشارة شراء ذاتية BUY (${regime}): ${reasons.join(' · ')} | متوسط20=${sma20}, متوسط50=${sma50}.`,
    };
  }

  if (score <= -2 && h4Bias !== 'BULLISH') {
    const conf = Math.min(95, Math.max(58, baseConf + Math.abs(score) * 5));
    return {
      signal: 'SELL',
      confidence: conf,
      rationale: `إشارة بيع ذاتية SELL (${regime}): ${reasons.join(' · ')} | متوسط20=${sma20}, متوسط50=${sma50}.`,
    };
  }

  return {
    signal: 'WAIT',
    confidence: Math.max(40, baseConf),
    rationale: `حياد استراتيجي WAIT (${regime}) · الدرجة المركبة=${score} · ${reasons.join(' · ') || 'توازن نطاق سعري'}`,
  };
}

export async function runMasterAutonomousCycle(
  triggerSource: 'AUTO_5M_LOOP' | 'STARTUP_SYNC' | 'MANUAL_TRIGGER' = 'AUTO_5M_LOOP'
): Promise<AutonomousCycleRecord & { steps: AutonomousCycleStep[] }> {
  if (cycleInFlight) {
    throw Object.assign(new Error('توجد دورة تشغيل ذاتي قيد التنفيذ حالياً، يرجى الانتظار لحظات.'), { status: 409 });
  }

  cycleInFlight = true;
  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const cycleId = `AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const actor = getSystemActor();
  const steps: AutonomousCycleStep[] = [];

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
  let marketGuardBlock: AutonomousQuoteEvaluation | null = null;

  try {
    // ---------------------------------------------------------
    // Step أ: جلب أحدث أسعار XAUUSD من Deriv WS (أو Yahoo + biquote.io احتياطياً) وتحديث السوق
    // ---------------------------------------------------------
    let liveQuote: LiveGoldQuote;
    try {
      liveQuote = await fetchFreeLiveGoldQuote(true);
    } catch (err) {
      const stored = getStoredLatestGoldQuote();
      if (!stored) throw err;
      liveQuote = stored;
    }
    marketPrice = liveQuote.mid;

    const maxSpreadUsd = getMaxAllowedAutonomousSpreadUsd();
    const initialQuoteGuard = evaluateLiveQuoteForAutonomousTrade(liveQuote, {
      maxAgeSeconds: MAX_LIVE_QUOTE_AGE_SECONDS,
      maxSpreadUsd,
    });

    const m15Sync = await syncFreeGoldCandlesToDb('M15', 180);
    // Refresh M5, H1, H4, and D1 timeframes every 5-minute cycle without blocking primary M15 flow
    const extraTfSync = await Promise.allSettled([
      syncFreeGoldCandlesToDb('M5', 120),
      syncFreeGoldCandlesToDb('H1', 120),
      syncFreeGoldCandlesToDb('H4', 80),
      syncFreeGoldCandlesToDb('D1', 60),
    ]);
    const syncedExtraTfCount = extraTfSync.filter((r) => r.status === 'fulfilled').length;

    // Immediate mark-to-market & SL/TP check on existing open positions only when quote is live and passes sanity guard
    const m2mEligibility = isQuoteEligibleForMarkToMarket(liveQuote);
    if (m2mEligibility.eligible) {
      markToMarketOpenPositions(liveQuote, actor.id, actor.email, actor.role);
    }

    // Refresh open trading_sessions heartbeat timestamp so live session views stay synchronized
    const openPosCountNow = (
      db.prepare(`SELECT COUNT(*) as cnt FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`).get() as {
        cnt: number;
      }
    ).cnt;
    if (openPosCountNow > 0) {
      db.prepare(`UPDATE trading_sessions SET updated_at = ? WHERE status = 'OPEN'`).run(new Date().toISOString());
    }

    const feedGuardLabel = initialQuoteGuard.allowed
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
    // Step ب: تشغيل العقول النشطة وتحليل السوق وإصدار قرار التداول + فحص بوابات السوق/السبريد/الحداثة
    // ---------------------------------------------------------
    const m15Struct = analyzeTimeframeStructure('M15');
    const h1Struct = analyzeTimeframeStructure('H1');
    const h4Struct = analyzeTimeframeStructure('H4');
    const mgr1Report = generateMgr1IntelligenceReport('MGR-001', 'DIRECTOR') as Mgr1ReportRow;
    marketRegime = mgr1Report.primary_regime;

    const derived = deriveAutonomousSignal(m15Struct, h1Struct, h4Struct, mgr1Report);
    const rawSignal = derived.signal;
    signal = derived.signal;
    confidence = round2(derived.confidence);

    if (!initialQuoteGuard.allowed) {
      marketGuardBlock = initialQuoteGuard;
      if (rawSignal !== 'WAIT') {
        signal = 'WAIT';
        appendAuditLog('MGR-003', 'RISK', initialQuoteGuard.reasonCode || 'MARKET_GUARD_BLOCKED', 'autonomous_cycles', cycleId, {
          rawSignal,
          convertedTo: 'WAIT',
          reasonCode: initialQuoteGuard.reasonCode,
          detail: initialQuoteGuard.detail,
          spreadUsd: initialQuoteGuard.spreadUsd,
          maxSpreadUsd: initialQuoteGuard.maxSpreadUsd,
          ageSeconds: initialQuoteGuard.ageSeconds,
          quoteTimestamp: liveQuote.timestamp,
          dataSource: liveQuote.dataSource,
          isStoredFallback: Boolean(liveQuote.isStoredFallback),
          isLive: Boolean(liveQuote.isLive),
        });
        addSystemEvent(
          'AUTONOMOUS_ENGINE',
          'WARNING',
          `منع فتح صفقة ${rawSignal} تلقائياً (${initialQuoteGuard.reasonCode})`,
          initialQuoteGuard.detail,
          actor.id
        );
      }
    }

    const nowB = new Date().toISOString();
    const cycleHeadline =
      marketGuardBlock && rawSignal !== 'WAIT'
        ? `دورة ذاتية ${cycleId}: ${rawSignal}->WAIT (${marketGuardBlock.reasonCode}) @ $${liveQuote.mid}`
        : `دورة ذاتية ${cycleId}: ${signal} @ $${liveQuote.mid}`;

    db.prepare(
      `UPDATE agents
       SET status = 'ACTIVE', last_report = ?, last_updated = ?
       WHERE id IN (
         'CEO-001',
         'MGR-001', 'MGR-002', 'MGR-003', 'MGR-004',
         'EMP-001', 'EMP-002', 'EMP-003', 'EMP-004', 'EMP-005',
         'EMP-006', 'EMP-007', 'EMP-008', 'EMP-009', 'EMP-010',
         'EMP-011', 'EMP-012', 'EMP-013', 'EMP-014', 'EMP-015'
       )`
    ).run(cycleHeadline, nowB);

    steps.push({
      stepKey: 'B_INTELLIGENCE_SIGNAL',
      titleAr: 'تشغيل العقول النشطة وتحليل السوق وإصدار القرار',
      status: 'COMPLETED',
      detail:
        marketGuardBlock && rawSignal !== 'WAIT'
          ? `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime}) -> الإشارة الفنية ${rawSignal} حُوِّلت إلى WAIT بسبب ${marketGuardBlock.reasonCode}: ${marketGuardBlock.detail}`
          : `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime}) -> القرار الأولي: ${signal} (ثقة ${confidence}%) · ${derived.rationale}`,
      completedAt: nowB,
    });

    // ---------------------------------------------------------
    // Step ج: تشغيل دورة القيادة اليومية واعتماد AUDITOR / MGR-004 تلقائياً دون PENDING
    // ---------------------------------------------------------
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

    const riskProfile = getRiskProfile();
    const openCriticalFindings = (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL', 'HIGH')`)
        .get() as { cnt: number }
    ).cnt;

    const isHalted = riskProfile.halted === 1;
    const complianceBlocked = isHalted || openCriticalFindings > 0 || isOfflineBuildMode();
    auditApprovalStatus = complianceBlocked ? 'BLOCKED_BY_MGR004_RISK_GATE' : 'APPROVED_BY_MGR004_AUTO';

    const nowC = new Date().toISOString();
    decisionId = `DEC-AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const strategyRow = db
      .prepare(`SELECT id FROM strategies ORDER BY CASE WHEN id = 'STRAT-001' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`)
      .get() as { id: string } | undefined;

    if (strategyRow) {
      opportunityId = `OPP-AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const oppStatus = complianceBlocked ? 'BLOCKED' : 'APPROVED';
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
        `Live Free Feed (${m15Struct.dataSource})`,
        `H4:${h4Struct.bias} | H1:${h1Struct.bias} | M15:${m15Struct.bias}`,
        liveQuote.spread,
        complianceBlocked
          ? `محظور حوكمة: halted=${riskProfile.halted}, criticalAudit=${openCriticalFindings}`
          : `معتمد آلياً من AUDITOR / MGR-004 (${AUTO_DEFAULT_LOTS} Lots, SL/TP آلي)`,
        oppStatus,
        nowC,
        nowC
      );
    }

    const decisionType = complianceBlocked ? 'NO_TRADE' : signal === 'WAIT' ? 'WAIT' : 'ACCEPT';
    const riskClearance = complianceBlocked ? 'BLOCKED_RISK_GATE' : 'CLEARED_BY_MGR003_AUTO';

    db.prepare(
      `INSERT INTO decisions (
         id, decision_type, title, rationale, target_type, target_id,
         risk_clearance, audit_clearance, issued_by, created_at
       ) VALUES (?, ?, ?, ?, 'opportunities', ?, ?, ?, 'CEO-001', ?)`
    ).run(
      decisionId,
      decisionType,
      `قرار ذاتي (${signal}) لـ XAUUSD @ $${liveQuote.mid}`,
      `${derived.rationale} | دورة القيادة: ${leadershipCycleId} (${topPriorityText})`,
      opportunityId,
      riskClearance,
      auditApprovalStatus,
      nowC
    );

    db.prepare(`UPDATE mgr1_intelligence_reports SET sent_to_ceo = 1 WHERE id = ?`).run(mgr1Report.id);

    if (!complianceBlocked) {
      db.prepare(`UPDATE agents SET approval_status = 'APPROVED', last_updated = ? WHERE id = 'CEO-001'`).run(nowC);
    }

    db.prepare(
      `INSERT INTO memory_records (
         id, category, title, content, source, verification_score, version, parent_id, created_by, created_at
       ) VALUES (?, 'AUTONOMOUS_EXECUTION', ?, ?, 'MGR-004', ?, 1, NULL, 'MGR-004', ?)`
    ).run(
      `MEM-AUTO-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      `اعتماد ذاتي ${auditApprovalStatus} · ${signal} XAUUSD`,
      `الدورة ${cycleId} | القيادة ${leadershipCycleId} | القرار ${decisionId} | السعر $${liveQuote.mid} | ${derived.rationale}`,
      Math.round(confidence),
      nowC
    );

    appendAuditLog('MGR-004', 'AUDITOR', 'AUTO_AUDIT_APPROVAL_MGR004', 'decisions', decisionId, {
      cycleId,
      leadershipCycleId,
      opportunityId,
      signal,
      auditApprovalStatus,
      riskClearance,
      openCriticalFindings,
      halted: isHalted,
    });

    steps.push({
      stepKey: 'C_LEADERSHIP_AUDIT',
      titleAr: 'دورة القيادة اليومية واعتماد AUDITOR / MGR-004',
      status: 'COMPLETED',
      detail: `دورة القيادة ${leadershipCycleId} (الأولوية: ${topPriorityText}) · القرار ${decisionId} · حالة التدقيق: ${auditApprovalStatus} (بدون تعليق PENDING)`,
      completedAt: nowC,
    });

    // ---------------------------------------------------------
    // Step د & هـ: تنفيذ الصفقة التلقائية 0.05 Lots (بحد أقصى صفقتين مفتوحتين) + SL/TP آلي
    // ---------------------------------------------------------
    const openPositionsRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`)
      .get() as { cnt: number };
    const openCount = openPositionsRow?.cnt ?? 0;

    if (complianceBlocked) {
      tradeSkipReason = isHalted
        ? `SYSTEM_HALTED_KILL_SWITCH (${riskProfile.halt_reason || 'Kill Switch'})`
        : 'BLOCKED_OPEN_CRITICAL_AUDIT_FINDING';
      steps.push({
        stepKey: 'D_TRADE_EXECUTION',
        titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
        status: 'SKIPPED',
        detail: `تم حظر التنفيذ وفق بوابة الحوكمة: ${tradeSkipReason}`,
        completedAt: new Date().toISOString(),
      });
      steps.push({
        stepKey: 'E_SL_TP_PROTECTION',
        titleAr: 'تطبيق وقف الخسارة SL وجني الأرباح TP تلقائياً',
        status: 'SKIPPED',
        detail: 'لم تُفتح صفقة جديدة بسبب حظر بوابة المخاطر/التدقيق.',
        completedAt: new Date().toISOString(),
      });
    } else if (signal === 'WAIT') {
      tradeSkipReason = marketGuardBlock
        ? `${marketGuardBlock.reasonCode}: ${marketGuardBlock.detail}`
        : 'SIGNAL_IS_WAIT_NO_CLEAR_SETUP';
      steps.push({
        stepKey: 'D_TRADE_EXECUTION',
        titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
        status: 'SKIPPED',
        detail: marketGuardBlock
          ? `تم منع الفتح وتحويل القرار إلى WAIT (${marketGuardBlock.reasonCode}): ${marketGuardBlock.detail}`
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
      const preOpenGuard = evaluateLiveQuoteForAutonomousTrade(liveQuote, {
        maxAgeSeconds: MAX_LIVE_QUOTE_AGE_SECONDS,
        maxSpreadUsd,
      });

      if (!preOpenGuard.allowed) {
        const preOpenSignal = signal;
        signal = 'WAIT';
        tradeSkipReason = `${preOpenGuard.reasonCode}: ${preOpenGuard.detail}`;
        appendAuditLog('MGR-003', 'RISK', preOpenGuard.reasonCode || 'MARKET_GUARD_BLOCKED', 'autonomous_cycles', cycleId, {
          rawSignal: preOpenSignal,
          convertedTo: 'WAIT',
          reasonCode: preOpenGuard.reasonCode,
          detail: preOpenGuard.detail,
          spreadUsd: preOpenGuard.spreadUsd,
          maxSpreadUsd: preOpenGuard.maxSpreadUsd,
        });
        addSystemEvent(
          'AUTONOMOUS_ENGINE',
          'WARNING',
          `منع فتح صفقة ${preOpenSignal} قبل التنفيذ (${preOpenGuard.reasonCode})`,
          preOpenGuard.detail,
          actor.id
        );
        steps.push({
          stepKey: 'D_TRADE_EXECUTION',
          titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
          status: 'SKIPPED',
          detail: `تم منع التنفيذ وتحويل القرار إلى WAIT (${preOpenGuard.reasonCode}): ${preOpenGuard.detail}`,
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
        try {
          const opened = await openDemoTrade({
            userId: actor.id,
            userEmail: actor.email,
            userRole: actor.role,
            direction: signal,
            lots: AUTO_DEFAULT_LOTS,
            stopLoss: null,
            takeProfit: null,
            notes: `تنفيذ ذاتي 100% (${cycleId}) · اعتماد MGR-004 (${decisionId})`,
            autonomousMode: true,
            maxSpreadUsd,
          });
          tradeExecuted = true;
          tradePositionId = opened.position.id;

          const slDist = round2(Math.abs(opened.position.open_price - (opened.position.stop_loss ?? opened.position.open_price)));
          const tpDist = round2(Math.abs((opened.position.take_profit ?? opened.position.open_price) - opened.position.open_price));

          steps.push({
            stepKey: 'D_TRADE_EXECUTION',
            titleAr: 'تنفيذ الصفقة التلقائي (0.05 Lots)',
            status: 'COMPLETED',
            detail: `تم فتح صفقة ${signal} بحجم ${AUTO_DEFAULT_LOTS} Lots بسعر دخول $${opened.position.open_price} (${opened.position.id})`,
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
          const guardCodes = new Set([
            'MARKET_CLOSED_UTC',
            'STALE_QUOTE',
            'STORED_FALLBACK_BLOCKED',
            'NO_LIVE_QUOTE',
            'HIGH_SPREAD_BLOCKED',
          ]);
          if (guardCode && guardCodes.has(guardCode)) {
            const preOpenSignal = signal;
            const errMsg = openErr instanceof Error ? openErr.message : String(openErr);
            signal = 'WAIT';
            tradeSkipReason = `${guardCode}: ${errMsg}`;
            appendAuditLog('MGR-003', 'RISK', guardCode, 'autonomous_cycles', cycleId, {
              rawSignal: preOpenSignal,
              convertedTo: 'WAIT',
              reasonCode: guardCode,
              detail: errMsg,
            });
            addSystemEvent(
              'AUTONOMOUS_ENGINE',
              'WARNING',
              `منع فتح صفقة ${preOpenSignal} عند التنفيذ (${guardCode})`,
              errMsg,
              actor.id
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
    }

    // ---------------------------------------------------------
    // Step و: المزامنة الشاملة لكل أجزاء المؤسسة كل 5 دقائق (الاتصالات، المدراء MGR-001..004، الموظفين EMP-001..015)
    // ---------------------------------------------------------
    const nowSync = new Date().toISOString();
    const syncNotes: string[] = [];

    try {
      const checks = (await runFullConnectivityProbe(actor.id, actor.role, {
        reason: 'AUTO_5M_CYCLE',
        skipAuditLog: true,
      })) as Array<{ connection_status?: string }>;
      const connectedCount = checks.filter((c) => c.connection_status === 'CONNECTED').length;
      syncNotes.push(`الاتصالات والماكرو والأخبار (${connectedCount}/${checks.length})`);
    } catch {
      syncNotes.push('الاتصالات (تعذر الفحص الجزئي)');
    }

    try {
      refreshMgr1LifecycleStages(nowSync);
      syncNotes.push('MGR-001');
    } catch {
      // non-fatal
    }

    try {
      const mgr2Regime = classifyMgr2MarketRegime('M15');
      const mgr2Selection = selectIntelligentStrategies('M15');
      if (strategyRow) {
        syncStrategyApprovalGate(strategyRow.id);
      }
      db.prepare(`UPDATE agents SET status = 'ACTIVE', last_task = ?, last_updated = ? WHERE id = 'MGR-002'`).run(
        `نظام السوق: ${mgr2Regime.regime} | ${mgr2Selection.selectionVerdict}`,
        nowSync
      );
      syncNotes.push('MGR-002');
    } catch {
      // non-fatal
    }

    try {
      const acctSnap = inspectAccountProtection();
      const capProt = evaluateDynamicCapitalProtection();
      const confGrade = gradeDataConfidenceV2({ timeframe: 'M15' });
      db.prepare(`UPDATE agents SET status = 'ACTIVE', last_task = ?, last_updated = ? WHERE id = 'MGR-003'`).run(
        `حماية رأس المال: ${capProt.action} | ثقة البيانات: ${confGrade.grade} | Equity $${acctSnap.equity ?? '—'}`,
        nowSync
      );
      syncNotes.push('MGR-003');
    } catch {
      // non-fatal
    }

    try {
      syncTestingGovernanceMatrix();
      const workforce = evaluateInstitutionalWorkforce();
      const warnings = runPredictiveQualityEarlyWarnings();
      db.prepare(`UPDATE agents SET status = 'ACTIVE', last_task = ?, last_updated = ? WHERE id = 'MGR-004'`).run(
        `حوكمة التدقيق: ${workforce.length} وحدة مقيمة · ${warnings.length} إنذار مبكر`,
        nowSync
      );
      syncNotes.push(`MGR-004 (${workforce.length} وحدة)`);
    } catch {
      // non-fatal
    }

    try {
      const emp009Results = runAll20Emp009Engines(nowSync);
      syncNotes.push(`EMP-009 (${emp009Results.length} محرك)`);
    } catch {
      // non-fatal
    }

    const unitTaskMap: Record<string, string> = {
      'CEO-001': `قيادة الدورة ${cycleId} · الأولوية: ${topPriorityText}`,
      'MGR-001': `تقرير ${mgr1Report.id} (${mgr1Report.primary_regime}) · ثقة ${confidence}%`,
      'EMP-001': `بنية XAUUSD M15 (${m15Struct.bias || 'NEUTRAL'}) · آخر سعر $${liveQuote.mid}`,
      'EMP-002': `مراقبة الشموع وسلوك السعر @ $${liveQuote.mid}`,
      'EMP-003': `مستويات السيولة والدعوم والمقاومات على H1/H4/M15`,
      'EMP-004': `تذبذب ومؤشرات M5/M15/H1/H4/D1 المحدثة`,
      'EMP-005': `تحديث فرضيات الاستراتيجيات الكمية لنظام ${marketRegime || 'XAUUSD'}`,
      'EMP-006': `مسح الفرص والسيولة · القرار ${signal} (${confidence}%)`,
      'EMP-007': `جاهزية محرك التنفيذ والانزلاق (${openCount}/${AUTO_MAX_OPEN_POSITIONS} صفقات)`,
      'EMP-011': `مراقبة حدود التراجع ورأس المال (0.05 Lots ثابت)`,
      'EMP-012': `أرشفة السجلات والذاكرة المؤسسية للدورة ${cycleId}`,
      'EMP-013': `مراقبة زمن استجابة القاعدة والوسيط والتغذية الحية`,
      'EMP-014': `التدقيق المستقل لقرارات الدورة (${auditApprovalStatus})`,
      'EMP-015': `مصفوفة الجودة والاختبارات وحماية بوابات النظام`,
    };

    const updAgentTask = db.prepare(
      `UPDATE agents SET status = 'ACTIVE', last_task = COALESCE(?, last_task), last_report = ?, last_updated = ? WHERE id = ?`
    );
    for (const [unitId, taskText] of Object.entries(unitTaskMap)) {
      updAgentTask.run(taskText, cycleHeadline, nowSync, unitId);
    }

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
        syncedModules: syncNotes,
      }),
      actor.id,
      nowSync
    );

    steps.push({
      stepKey: 'F_FULL_SYSTEM_SYNC',
      titleAr: 'مزامنة وتحديث المؤسسة بالكامل (المدراء + 15 وحدة + الاتصالات)',
      status: 'COMPLETED',
      detail: `تم تحديث ${syncNotes.join(' · ')} وجميع الوحدات الـ 20 وحفظ اللقطة الدائمة.`,
      completedAt: nowSync,
    });
  } catch (err) {
    status = 'FAILED';
    errorMessage = err instanceof Error ? err.message : String(err);
    auditApprovalStatus = auditApprovalStatus === 'PENDING' ? 'FAILED_BEFORE_AUDIT' : auditApprovalStatus;
    steps.push({
      stepKey: steps.length === 0 ? 'A_MARKET_FEED' : 'D_TRADE_EXECUTION',
      titleAr: 'استثناء أثناء الدورة التلقائية',
      status: 'FAILED',
      detail: errorMessage,
      completedAt: new Date().toISOString(),
    });
    addSystemEvent('AUTONOMOUS_ENGINE', 'WARNING', 'تعثر دورة التشغيل الذاتي', errorMessage, actor.id);
  } finally {
    cycleInFlight = false;
  }

  const completedAt = new Date().toISOString();
  const durationMs = Math.max(1, Date.now() - startedMs);
  const stepsJson = JSON.stringify(steps);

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

  if (masterLoopTimer) {
    nextCycleAt = new Date(Date.now() + MASTER_LOOP_INTERVAL_MS).toISOString();
  }

  schedulePostgresSnapshotSync(db);

  const saved = db.prepare(`SELECT * FROM autonomous_cycles WHERE id = ?`).get(cycleId) as AutonomousCycleRecord;
  return { ...saved, steps };
}

function startMasterLoopTimer(): void {
  if (masterLoopTimer) return;
  nextCycleAt = new Date(Date.now() + MASTER_LOOP_INTERVAL_MS).toISOString();
  masterLoopTimer = setInterval(() => {
    if (!isFullAutoEnabled()) return;
    void runMasterAutonomousCycle('AUTO_5M_LOOP').catch((err) => {
      console.warn('[AutonomousLoop] 5-min cycle error:', err instanceof Error ? err.message : err);
    });
  }, MASTER_LOOP_INTERVAL_MS);
  if (typeof masterLoopTimer.unref === 'function') {
    masterLoopTimer.unref();
  }
}

function stopMasterLoopTimer(): void {
  if (masterLoopStartupTimeout) {
    clearTimeout(masterLoopStartupTimeout);
    masterLoopStartupTimeout = null;
  }
  if (masterLoopTimer) {
    clearInterval(masterLoopTimer);
    masterLoopTimer = null;
  }
  nextCycleAt = null;
}

export function initAutonomousSystem(): void {
  // Always keep the 15-second SL/TP monitor running so any open demo position is protected 24/7
  startDemoPriceMonitor(PRICE_MONITOR_INTERVAL_MS);

  const enabled = isFullAutoEnabled();
  if (!enabled) {
    console.log('[AutonomousLoop] Initialized in PAUSED state (FULL_AUTO_ENABLED=false); 15s SL/TP monitor active.');
    return;
  }

  startMasterLoopTimer();

  const lastRow = db
    .prepare(`SELECT started_at FROM autonomous_cycles ORDER BY started_at DESC LIMIT 1`)
    .get() as { started_at?: string } | undefined;
  const elapsedSinceLastMs = lastRow?.started_at ? Date.now() - Date.parse(lastRow.started_at) : Number.POSITIVE_INFINITY;

  // Automatically trigger an initial cycle shortly after startup if no recent cycle ran within 5 minutes
  if (!Number.isFinite(elapsedSinceLastMs) || elapsedSinceLastMs >= MASTER_LOOP_INTERVAL_MS) {
    masterLoopStartupTimeout = setTimeout(() => {
      if (!isFullAutoEnabled() || cycleInFlight) return;
      void runMasterAutonomousCycle('STARTUP_SYNC').catch((err) => {
        console.warn('[AutonomousLoop] Startup cycle skipped:', err instanceof Error ? err.message : err);
      });
    }, 6000);
    if (typeof masterLoopStartupTimeout.unref === 'function') {
      masterLoopStartupTimeout.unref();
    }
  }

  console.log('[AutonomousLoop] FULL AUTO active: 5-min Master Cycle + 15-sec SL/TP Protection Monitor.');
}

export function stopAutonomousSystem(): void {
  stopMasterLoopTimer();
  stopDemoPriceMonitor();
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

  const engineStatus =
    riskProfile.halted === 1 ? 'HALTED' : fullAutoEnabled ? 'RUNNING' : 'PAUSED';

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

  return {
    fullAutoEnabled,
    engine: {
      status: engineStatus,
      halted: riskProfile.halted === 1,
      haltReason: riskProfile.halt_reason,
      runningCycle: cycleInFlight,
      masterLoopActive: masterLoopTimer !== null,
      masterLoopIntervalMs: MASTER_LOOP_INTERVAL_MS,
      nextCycleAt,
      priceMonitorActive: monitorStats.active,
      priceMonitorIntervalMs: monitorStats.intervalMs,
      priceMonitorLastRunAt: monitorStats.lastRunAt,
      priceMonitorError: monitorStats.lastError,
      lastAutoClosedTrades: monitorStats.lastAutoClosedTrades,
      openPositionsCount: openPositions.length,
      maxConcurrentPositions: AUTO_MAX_OPEN_POSITIONS,
      defaultLotSize: AUTO_DEFAULT_LOTS,
      twelveDataConfigured: false,
      freeMarketFeedConfigured: true,
      primaryFeedProvider: 'Deriv WS (frxXAUUSD) -> Yahoo (GC=F) + biquote.io',
      offlineMode: isOfflineBuildMode(),
    },
    lastFullSync,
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
