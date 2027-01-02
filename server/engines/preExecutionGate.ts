import { db } from '../db.ts';
import { isOfflineBuildMode } from '../offlineMode.ts';
import { ensureEmp008Database } from '../../EMP_008_NEWS/backend/db.ts';
import {
  EMP008_MAX_CALENDAR_AGE_MS,
  evaluateCalendarCoverage,
  getEmp008CalendarSyncState,
  type Emp008CalendarSyncStatus,
} from '../../EMP_008_NEWS/backend/adapters/sourceAdapters.ts';
import {
  ensureEmp011Database,
  getActiveEmergencyHalt,
  getActiveRiskPolicy,
} from '../../EMP_011/database/sqliteStore.ts';
import {
  ensureEmp014Database,
  listAuditFindings,
} from '../../EMP_014/repositories/sqliteEmp014Repo.ts';
import {
  evaluateSessionAndLiquidityConditions,
  type Emp010SessionEvaluation,
} from './emp010SessionEngine.ts';
import {
  DEFAULT_MAX_AUTONOMOUS_SPREAD_USD,
  evaluateLiveQuoteForAutonomousTrade,
  type AutonomousQuoteEvaluation,
  type LiveGoldQuote,
} from './freeGoldFeedEngine.ts';
import { runSpecialistEmp009 } from './marketIntelligenceEngine.ts';
import { detectInstitutionalIntegrityAnomalies } from './qualityAuditDirectorEngine.ts';
import {
  evaluateCorrelatedExposureV2,
  evaluateDynamicCapitalProtection,
  evaluatePositionSizingWithVerification,
  getActiveRiskConfig,
  gradeDataConfidenceV2,
  inspectAccountProtection,
} from './riskDirectorEngine.ts';
import { getRiskProfile } from './riskEngine.ts';
import {
  auditStrategyDataIntegrity,
  classifyMgr2MarketRegime,
  selectIntelligentStrategies,
} from './strategyDirectorEngine.ts';
import { getFastActiveWeightsSnapshot, type LearningMindId } from './mindShadowLearningEngine.ts';

export interface Emp008ActiveNewsRisk {
  specialistId: 'EMP-008';
  status: 'CLEAR' | 'CAUTION_REDUCED' | 'BLOCKED' | 'STALE_NEWS_BLOCK';
  sizeMultiplier: number;
  confidenceAdjustment: number;
  activeEvents: Array<{
    sourceTable: 'mgr1_economic_events' | 'emp008_economic_calendar' | 'emp008_alert_delivery_registry';
    id: string;
    title: string;
    importance: string;
    eventTimeUtc: string;
    minutesDelta: number;
  }>;
  unresolvedConflictsCount: number;
  blockReason: string | null;
  summary: string;
  syncStatus?: Emp008CalendarSyncStatus;
  lastSuccessfulSyncAt?: string | null;
  syncAgeMinutes?: number | null;
}

export interface UnifiedGateInput {
  direction: 'BUY' | 'SELL' | 'WAIT';
  signalConfidence: number;
  quote: LiveGoldQuote;
  nowMs?: number;
  requestedLots?: number;
  maxSpreadUsd?: number;
  timeframe?: string;
  cycleId?: string;
  autonomousMode?: boolean;
  requireApprovedStrategy?: boolean;
  enforceRegimeAndSignals?: boolean;
  weightsOverride?: Record<LearningMindId, Record<string, number>>;
}

export interface UnifiedPreExecutionGateResult {
  allowed: boolean;
  hardGovernanceBlocked: boolean;
  finalSignal: 'BUY' | 'SELL' | 'WAIT';
  adjustedConfidence: number;
  finalLots: number;
  decisionClass: 'ALLOW' | 'WAIT' | 'REJECT' | 'BLOCK';
  auditApprovalStatus:
    | 'APPROVED_BY_MGR004_VERIFIED'
    | 'BLOCKED_BY_MGR004_GATE'
    | 'BLOCKED_BY_EMP011_HALT'
    | 'BLOCKED_BY_MGR003_KILL_SWITCH'
    | 'REJECTED_BY_UNIFIED_GATE'
    | 'WAIT_NO_TRADE_VERIFIED';
  riskClearance: string;
  auditorId: 'MGR-004';
  primaryBlockCode: string | null;
  primaryBlockSource: string | null;
  primaryBlockReason: string | null;
  blockingSources: string[];
  blockReasons: Array<{
    code: string;
    source: string;
    detail: string;
    actualValue?: number | string | null;
    thresholdValue?: number | string | null;
  }>;
  warnings: string[];
  quoteTimestamp: string;
  quoteGuard: AutonomousQuoteEvaluation;
  emp010: Emp010SessionEvaluation;
  emp008: Emp008ActiveNewsRisk;
  emp009Macro: ReturnType<typeof runSpecialistEmp009>;
  mgr002: {
    allowed: boolean;
    regime: string;
    mtfConflictStatus: string;
    liquiditySweep: string;
    priceActionPattern: string;
    strategySelectionVerdict: string;
    approvedStrategyId: string | null;
    approvedStrategyVersion: string | null;
    approvedStrategyRequired: boolean;
    coldStartMode: boolean;
    sizeMultiplier: number;
    confidenceAdjustment: number;
    reasons: string[];
  };
  mgr003: {
    allowed: boolean;
    capitalAction: string;
    multiplier: number;
    effectiveRiskPct: number;
    dataConfidenceGrade: string;
    suggestedPositionSize: number | null;
    correlatedExposureBlocked: boolean;
    emp011Halted: boolean;
    emp011PolicyViolation: string | null;
    reasons: string[];
  };
  mgr004: {
    allowed: boolean;
    offlineBuildMode: boolean;
    auditChainValid: boolean;
    openCriticalLegacyFindings: number;
    openCriticalMgr4Findings: number;
    emp014BlockingFindings: number;
    integrityAnomaliesCount: number;
    marketIntegrityPassed: boolean;
    reasons: string[];
  };
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function computeProvisionalSlTp(params: {
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  lots?: number | null;
  contractSize?: number | null;
  equity?: number | null;
  maxRiskPerTradePct?: number | null;
  spread?: number;
  atr14?: number | null;
  emp7Weights?: Record<string, number>;
  slAtrMultiplier?: number;
  tpRrRatio?: number;
}): { stopLoss: number; takeProfit: number; slDistance: number; tpDistance: number } {
  const emp7 = params.emp7Weights ?? getFastActiveWeightsSnapshot().weightsByMind['EMP-007'] ?? {};
  const rawSlMult = Number.isFinite(params.slAtrMultiplier) ? params.slAtrMultiplier : emp7.slAtrMultiplier;
  const slAtrMultiplier = Number.isFinite(rawSlMult)
    ? Math.min(2.6, Math.max(1.1, Number(rawSlMult)))
    : 1.5;
  const rawTpRr = Number.isFinite(params.tpRrRatio) ? params.tpRrRatio : emp7.tpRrRatio;
  const tpRrRatio = Number.isFinite(rawTpRr)
    ? Math.min(3.2, Math.max(1.4, Number(rawTpRr)))
    : 2.0;
  const missingFields: string[] = [];
  if (typeof params.atr14 !== 'number' || !Number.isFinite(params.atr14) || params.atr14 <= 0) {
    missingFields.push('atr14');
  }
  if (typeof params.lots !== 'number' || !Number.isFinite(params.lots) || params.lots <= 0) {
    missingFields.push('lots');
  }
  if (typeof params.contractSize !== 'number' || !Number.isFinite(params.contractSize) || params.contractSize <= 0) {
    missingFields.push('contractSize');
  }
  if (typeof params.equity !== 'number' || !Number.isFinite(params.equity) || params.equity <= 0) {
    missingFields.push('equity');
  }
  if (
    typeof params.maxRiskPerTradePct !== 'number' ||
    !Number.isFinite(params.maxRiskPerTradePct) ||
    params.maxRiskPerTradePct <= 0
  ) {
    missingFields.push('maxRiskPerTradePct');
  }
  if (missingFields.length > 0) {
    throw Object.assign(
      new Error(`REQUEST_MORE_DATA: قيم ناقصة لحساب SL/TP المبدئي (${missingFields.join(', ')}) — تم منع استخدام أي قيمة افتراضية.`),
      { code: 'REQUEST_MORE_DATA', missingFields }
    );
  }
  const atrAnchor = params.atr14!;
  const nominalSlDistance = round2(Math.max(2.5, Math.min(18.0, atrAnchor * slAtrMultiplier)));
  const lots = params.lots!;
  const contractSize = params.contractSize!;
  const equity = params.equity!;
  const maxRiskPct = params.maxRiskPerTradePct!;
  const spread =
    typeof params.spread === 'number' && Number.isFinite(params.spread) && params.spread >= 0
      ? params.spread
      : 0;
  const dollarPerPoint = Math.max(0.01, lots * contractSize);
  const maxRiskUsd = Math.max(25, equity * (Math.max(0.1, maxRiskPct) / 100));
  const minSafeDistance = Math.max(2.5, round2(spread * 5));

  let slDistance = nominalSlDistance;
  if (dollarPerPoint * nominalSlDistance > maxRiskUsd) {
    slDistance = Math.min(nominalSlDistance, Math.max(minSafeDistance, round2(maxRiskUsd / dollarPerPoint)));
  }
  const tpDistance = round2(slDistance * tpRrRatio);

  if (params.direction === 'BUY') {
    return {
      stopLoss: round2(Math.max(0.01, params.entryPrice - slDistance)),
      takeProfit: round2(params.entryPrice + tpDistance),
      slDistance,
      tpDistance,
    };
  }
  return {
    stopLoss: round2(params.entryPrice + slDistance),
    takeProfit: round2(Math.max(0.01, params.entryPrice - tpDistance)),
    slDistance,
    tpDistance,
  };
}

function ensurePrimaryDemoSlotIfUnlinked(): void {
  // Never silently convert an UNLINKED / NOT_CONNECTED primary account into a fake DEMO_ACTIVE account
  // with an invented $10,000 balance. Explicit demo activation must be performed intentionally.
  return;
}

export function evaluateEmp008ActiveNewsRisk(
  nowMs = Date.now(),
  options?: { maxSyncAgeMs?: number }
): Emp008ActiveNewsRisk {
  try {
    ensureEmp008Database();
  } catch {
    // non-fatal if emp008 tables already exist or fail partially
  }

  const maxSyncAgeMs =
    typeof options?.maxSyncAgeMs === 'number' && Number.isFinite(options.maxSyncAgeMs) && options.maxSyncAgeMs > 0
      ? options.maxSyncAgeMs
      : EMP008_MAX_CALENDAR_AGE_MS;
  const syncState = getEmp008CalendarSyncState();
  const parsedLastSuccessMs = syncState.lastSuccessAt ? Date.parse(syncState.lastSuccessAt) : NaN;
  const hasValidLastSuccess = Number.isFinite(parsedLastSuccessMs);
  const syncAgeMs = hasValidLastSuccess ? Math.max(0, nowMs - parsedLastSuccessMs) : Number.POSITIVE_INFINITY;
  const syncAgeMinutes = hasValidLastSuccess ? Number((syncAgeMs / 60_000).toFixed(1)) : null;
  const requiresCoverageCheck =
    syncState.providerId === 'FOREX_FACTORY_FREE' ||
    Boolean(syncState.coverageStartUtc) ||
    Boolean(syncState.coverageEndUtc);
  const coverageCheck = requiresCoverageCheck
    ? evaluateCalendarCoverage(syncState.coverageStartUtc, syncState.coverageEndUtc, nowMs)
    : { covered: true, reason: null };
  const isCalendarSyncStaleOrFailed =
    syncState.status !== 'SUCCESS' || !hasValidLastSuccess || syncAgeMs > maxSyncAgeMs || !coverageCheck.covered;

  const activeEvents: Emp008ActiveNewsRisk['activeEvents'] = [];
  let hasBlockingWindow = false;
  let hasCautionWindow = false;
  let unresolvedConflictsCount = 0;

  try {
    const mgr1Rows = db
      .prepare(
        `SELECT id, event_time_utc, currency, impact_level, title
         FROM mgr1_economic_events
         WHERE UPPER(impact_level) IN ('HIGH', 'CRITICAL')`
      )
      .all() as Array<{
      id: string;
      event_time_utc: string;
      currency: string;
      impact_level: string;
      title: string;
    }>;

    for (const r of mgr1Rows) {
      const ts = Date.parse(r.event_time_utc);
      if (!Number.isFinite(ts)) continue;
      const diffMin = Number(((ts - nowMs) / 60_000).toFixed(1));
      if (diffMin >= -30 && diffMin <= 45) {
        hasBlockingWindow = true;
        activeEvents.push({
          sourceTable: 'mgr1_economic_events',
          id: r.id,
          title: r.title,
          importance: r.impact_level,
          eventTimeUtc: r.event_time_utc,
          minutesDelta: diffMin,
        });
      } else if (diffMin > 45 && diffMin <= 90) {
        hasCautionWindow = true;
        activeEvents.push({
          sourceTable: 'mgr1_economic_events',
          id: r.id,
          title: r.title,
          importance: r.impact_level,
          eventTimeUtc: r.event_time_utc,
          minutesDelta: diffMin,
        });
      }
    }
  } catch {
    // ignore if table absent
  }

  try {
    const calRows = db
      .prepare(
        `SELECT event_id, event_name, importance, scheduled_at, utc_time
         FROM emp008_economic_calendar
         WHERE UPPER(importance) IN ('HIGH', 'CRITICAL')
           AND COALESCE(UPPER(cancellation_status), 'NONE') != 'CANCELLED'
           AND COALESCE(UPPER(release_status), 'SCHEDULED') != 'CANCELLED'
           AND UPPER(COALESCE(data_class, '')) NOT IN ('DEMONSTRATION DATA', 'DEMO', 'SYNTHETIC', 'TEST_FIXTURE')
           AND UPPER(COALESCE(event_name, '')) NOT LIKE '%PLACEHOLDER%'`
      )
      .all() as Array<{
      event_id: string;
      event_name: string;
      importance: string;
      scheduled_at: string;
      utc_time: string | null;
    }>;

    for (const r of calRows) {
      const iso = r.utc_time || r.scheduled_at;
      const ts = Date.parse(iso);
      if (!Number.isFinite(ts)) continue;
      const diffMin = Number(((ts - nowMs) / 60_000).toFixed(1));
      if (diffMin >= -30 && diffMin <= 45) {
        hasBlockingWindow = true;
        activeEvents.push({
          sourceTable: 'emp008_economic_calendar',
          id: r.event_id,
          title: r.event_name,
          importance: r.importance,
          eventTimeUtc: iso,
          minutesDelta: diffMin,
        });
      } else if (diffMin > 45 && diffMin <= 90) {
        hasCautionWindow = true;
        activeEvents.push({
          sourceTable: 'emp008_economic_calendar',
          id: r.event_id,
          title: r.event_name,
          importance: r.importance,
          eventTimeUtc: iso,
          minutesDelta: diffMin,
        });
      }
    }

    const alertRows = db
      .prepare(
        `SELECT alert_id, event_id, importance, scheduled_time, reason
         FROM emp008_alert_delivery_registry
         WHERE UPPER(importance) IN ('HIGH', 'CRITICAL')
           AND COALESCE(UPPER(delivery_status), '') != 'CANCELLED'`
      )
      .all() as Array<{
      alert_id: string;
      event_id: string;
      importance: string;
      scheduled_time: string;
      reason: string;
    }>;

    for (const a of alertRows) {
      const ts = Date.parse(a.scheduled_time);
      if (!Number.isFinite(ts)) continue;
      const diffMin = Number(((ts - nowMs) / 60_000).toFixed(1));
      if (diffMin >= -30 && diffMin <= 45) {
        hasBlockingWindow = true;
        activeEvents.push({
          sourceTable: 'emp008_alert_delivery_registry',
          id: a.alert_id,
          title: `${a.event_id}: ${a.reason}`,
          importance: a.importance,
          eventTimeUtc: a.scheduled_time,
          minutesDelta: diffMin,
        });
      }
    }

    const conflictRows = db
      .prepare(
        `SELECT conflict_id, detected_at
         FROM emp008_conflicting_reports
         WHERE UPPER(COALESCE(resolution_status, 'OPEN')) IN ('OPEN', 'UNRESOLVED')`
      )
      .all() as Array<{ conflict_id: string; detected_at: string }>;

    unresolvedConflictsCount = conflictRows.filter((c) => {
      const ts = Date.parse(c.detected_at);
      return Number.isFinite(ts) && Math.abs(nowMs - ts) <= 6 * 3600 * 1000;
    }).length;
    if (unresolvedConflictsCount > 0) {
      hasCautionWindow = true;
    }
  } catch {
    // non-fatal
  }

  if (hasBlockingWindow) {
    const top = activeEvents[0];
    const blockReason = `نافذة خبر اقتصادي عالي التأثير (${top.title} · فارق ${top.minutesDelta} دقيقة) — حظر الدخول الجديد لحماية رأس المال.`;
    return {
      specialistId: 'EMP-008',
      status: 'BLOCKED',
      sizeMultiplier: 0,
      confidenceAdjustment: -30,
      activeEvents,
      unresolvedConflictsCount,
      blockReason,
      summary: blockReason,
      syncStatus: syncState.status,
      lastSuccessfulSyncAt: syncState.lastSuccessAt,
      syncAgeMinutes,
    };
  }

  if (isCalendarSyncStaleOrFailed) {
    const maxAgeMin = Math.round(maxSyncAgeMs / 60_000);
    const reasonDetail =
      syncState.status === 'NEVER_SYNCED'
        ? 'لم تتم مزامنة التقويم الاقتصادي لـ EMP-008 بعد'
        : syncState.status !== 'SUCCESS'
          ? `فشل آخر جلب للتقويم الاقتصادي (${syncState.status}${syncState.lastError ? `: ${syncState.lastError}` : ''})`
          : !hasValidLastSuccess
            ? 'الطابع الزمني لآخر مزامنة تقويم اقتصادي غير صالح'
            : !coverageCheck.covered
              ? `التقويم الاقتصادي لا يغطي الفترة الحالية (${coverageCheck.reason})`
              : `آخر مزامنة ناجحة للتقويم الاقتصادي قديمة (${syncAgeMinutes} دقيقة > الحد الأقصى ${maxAgeMin} دقيقة)`;
    const blockReason = `STALE_NEWS_BLOCK: ${reasonDetail} — يُمنع التداول ولا يُسمح بإرجاع CLEAR.`;
    return {
      specialistId: 'EMP-008',
      status: 'STALE_NEWS_BLOCK',
      sizeMultiplier: 0,
      confidenceAdjustment: -30,
      activeEvents,
      unresolvedConflictsCount,
      blockReason,
      summary: blockReason,
      syncStatus: syncState.status,
      lastSuccessfulSyncAt: syncState.lastSuccessAt,
      syncAgeMinutes,
    };
  }

  if (hasCautionWindow) {
    const summary =
      unresolvedConflictsCount > 0
        ? `تعارض أخبار غير محسوم في EMP-008 (${unresolvedConflictsCount}) أو خبر مرتقب خلال 90 دقيقة — تقليص الحجم والثقة.`
        : `خبر اقتصادي عالي التأثير مقترب خلال ${activeEvents[0]?.minutesDelta ?? 60} دقيقة — تقليص المخاطرة للنصف.`;
    return {
      specialistId: 'EMP-008',
      status: 'CAUTION_REDUCED',
      sizeMultiplier: 0.5,
      confidenceAdjustment: -10,
      activeEvents,
      unresolvedConflictsCount,
      blockReason: null,
      summary,
      syncStatus: syncState.status,
      lastSuccessfulSyncAt: syncState.lastSuccessAt,
      syncAgeMinutes,
    };
  }

  return {
    specialistId: 'EMP-008',
    status: 'CLEAR',
    sizeMultiplier: 1.0,
    confidenceAdjustment: 0,
    activeEvents,
    unresolvedConflictsCount,
    blockReason: null,
    summary: `التقويم الاقتصادي محدّث (${syncAgeMinutes ?? 0} دقيقة) ولا توجد أخبار عالية التأثير ضمن نافذة التنفيذ (-30/+45 دقيقة).`,
    syncStatus: syncState.status,
    lastSuccessfulSyncAt: syncState.lastSuccessAt,
    syncAgeMinutes,
  };
}

export function evaluateUnifiedPreExecutionGate(input: UnifiedGateInput): UnifiedPreExecutionGateResult {
  const nowMs =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const timeframe = input.timeframe || 'M15';
  const maxSpreadUsd =
    typeof input.maxSpreadUsd === 'number' && input.maxSpreadUsd > 0
      ? input.maxSpreadUsd
      : DEFAULT_MAX_AUTONOMOUS_SPREAD_USD;
  const requestedLots =
    typeof input.requestedLots === 'number' && Number.isFinite(input.requestedLots) && input.requestedLots > 0
      ? round2(input.requestedLots)
      : null;
  const enforceRegimeAndSignals = input.enforceRegimeAndSignals !== false;

  const blockReasons: UnifiedPreExecutionGateResult['blockReasons'] = [];
  const warnings: string[] = [];

  // Read fast cached ACTIVE weights snapshot (with instant default fallback) merged with optional overrides
  const activeSnap = getFastActiveWeightsSnapshot().weightsByMind;
  const weightsByMind = {
    ...activeSnap,
    ...(input.weightsOverride ?? {}),
  };
  const ceoWeights = weightsByMind['CEO-001'] ?? activeSnap['CEO-001'] ?? {};
  const mgr1Weights = weightsByMind['MGR-001'] ?? activeSnap['MGR-001'] ?? {};
  const emp7Weights = weightsByMind['EMP-007'] ?? activeSnap['EMP-007'] ?? {};

  // 1. Live quote freshness, weekend/rollover UTC market closure & spread sanity
  const quoteGuard = evaluateLiveQuoteForAutonomousTrade(input.quote, {
    maxSpreadUsd,
    nowMs,
  });
  if (!quoteGuard.allowed) {
    const qCode = quoteGuard.reasonCode || 'QUOTE_GUARD_BLOCKED';
    blockReasons.push({
      code: qCode,
      source: 'FREE_GOLD_FEED',
      detail: quoteGuard.detail,
      ...(qCode === 'HIGH_SPREAD_BLOCKED'
        ? { actualValue: quoteGuard.spreadUsd ?? input.quote.spread, thresholdValue: maxSpreadUsd }
        : qCode === 'STALE_QUOTE'
          ? { actualValue: input.quote.ageSeconds ?? null, thresholdValue: null }
          : {}),
    });
  } else if (emp7Weights.maxSpreadToleranceRatio < 0.85) {
    const learnedSpreadCap = round2(maxSpreadUsd * Math.max(0.45, Math.min(1.0, emp7Weights.maxSpreadToleranceRatio)));
    if (input.quote.spread > learnedSpreadCap) {
      blockReasons.push({
        code: 'HIGH_SPREAD_BLOCKED',
        source: 'EMP-007',
        detail: `السبريد الحالي ($${input.quote.spread}) يتجاوز حد حساسية التنفيذ المتعلم لدى EMP-007 ($${learnedSpreadCap}).`,
        actualValue: input.quote.spread,
        thresholdValue: learnedSpreadCap,
      });
    }
  }

  // 2. MGR-002 + EMP-001/002/004/006 + EMP-009 market intelligence & strategy compatibility
  const mgr2Snapshot = classifyMgr2MarketRegime(timeframe, {
    weightsOverride: input.weightsOverride,
  });
  const strategySelection = selectIntelligentStrategies(timeframe, {
    weightsOverride: input.weightsOverride,
    persistTelemetry: !input.weightsOverride,
  });
  const emp009Macro = runSpecialistEmp009();

  // 3. EMP-010 Trading Session, Liquidity & Spread Norm
  const emp010 = evaluateSessionAndLiquidityConditions({
    nowMs,
    spreadUsd: input.quote.spreadReported === false ? null : input.quote.spread,
    spreadReported: input.quote.spreadReported,
    maxSpreadUsd,
    volatilityClass: mgr2Snapshot.indicators.volatilityClassification,
    atr14: mgr2Snapshot.indicators.atr14,
    cycleId: input.cycleId ?? null,
    persistSnapshot: false,
  });

  if (emp010.tradeEligibility === 'BLOCKED') {
    blockReasons.push({
      code: 'EMP010_SESSION_BLOCKED',
      source: 'EMP-010',
      detail: emp010.blockReason || `جلسة التداول ${emp010.activeSession} محظورة التنفيذ حالياً.`,
      actualValue: emp010.spreadUsd ?? emp010.activeSession,
      thresholdValue: maxSpreadUsd,
    });
  } else if (emp010.warnings.length > 0) {
    warnings.push(...emp010.warnings);
  }

  // 4. EMP-008 Active High-Impact Economic News, Calendar Freshness & Alert Window
  const emp008 = evaluateEmp008ActiveNewsRisk(nowMs);
  if (emp008.status === 'STALE_NEWS_BLOCK') {
    blockReasons.push({
      code: 'STALE_NEWS_BLOCK',
      source: 'EMP-008',
      detail: emp008.blockReason || emp008.summary,
      actualValue: emp008.syncAgeMinutes ?? emp008.syncStatus ?? 'UNKNOWN',
      thresholdValue: Math.round(EMP008_MAX_CALENDAR_AGE_MS / 60_000),
    });
  } else if (emp008.status === 'BLOCKED') {
    blockReasons.push({
      code: 'EMP008_HIGH_IMPACT_NEWS_WINDOW',
      source: 'EMP-008',
      detail: emp008.blockReason || emp008.summary,
    });
  } else if (emp008.status === 'CAUTION_REDUCED') {
    warnings.push(emp008.summary);
  }

  // 5. Evaluate MGR-002 Regime, False Signals & Strategy Compatibility
  const mgr2Reasons: string[] = [];
  let mgr2Allowed = true;
  let mgr2SizeMultiplier = 1.0;
  let mgr2ConfidenceAdj = 0;

  const ranked = strategySelection.rankedStrategies || [];
  const hasAnyBacktestRuns = ranked.some((r) => r.sufficientTrades);
  const coldStartMode = !hasAnyBacktestRuns && !strategySelection.hasSufficientEvidenceForSelection;
  const approvedStratCache = db
    .prepare(
      `SELECT s.id, s.current_version
       FROM strategies s
       JOIN mgr2_approval_gates g ON g.strategy_id = s.id
       WHERE s.status = 'APPROVED'
         AND g.demo_trading_eligible = 1
         AND g.ceo_approval_status = 'APPROVED'
         AND g.mgr003_risk_review_status = 'APPROVED'
         AND g.mgr004_quality_review_status = 'APPROVED'
       ORDER BY s.updated_at DESC
       LIMIT 1`
    )
    .get() as { id: string; current_version: string } | undefined;

  if (enforceRegimeAndSignals) {
    if (
      !mgr2Snapshot.quality.available ||
      mgr2Snapshot.quality.isDemo ||
      mgr2Snapshot.indicators.atr14 === null ||
      mgr2Snapshot.indicators.status !== 'OK' ||
      !mgr2Snapshot.mtf.allAvailable ||
      !mgr2Snapshot.mtf.sourceConsistent
    ) {
      mgr2Allowed = false;
      const msg =
        mgr2Snapshot.indicators.atrGuardReason ||
        mgr2Snapshot.mtf.conflictDetails ||
        'DATA UNAVAILABLE: بيانات LIVE غير متوفرة أو غير متجانسة أو ATR14 غير صالح — يمنع إصدار إشارة تداول.';
      mgr2Reasons.push(msg);
      blockReasons.push({
        code: 'MGR002_DATA_UNAVAILABLE',
        source: 'MGR-002',
        detail: msg,
      });
    }

    if (mgr2Snapshot.regime === 'ظروف غير مناسبة للتداول') {
      mgr2Allowed = false;
      mgr2Reasons.push(
        `نظام السوق MGR-002 غير مناسب للتداول (${mgr2Snapshot.mtf.conflictStatus}: ${mgr2Snapshot.mtf.conflictDetails})`
      );
      blockReasons.push({
        code: 'MGR002_REGIME_UNSUITABLE',
        source: 'MGR-002',
        detail: mgr2Reasons[mgr2Reasons.length - 1],
      });
    }

    if (
      mgr2Snapshot.indicators.atr14 !== null &&
      mgr2Snapshot.indicators.volatilityClassification === 'HIGH VOLATILITY' &&
      mgr2Snapshot.mtf.conflictStatus !== 'NO_CONFLICT'
    ) {
      mgr2Allowed = false;
      const msg = `رفض MGR-002: تقلب مرتفع مع تعارض الأطر الزمنية (${mgr2Snapshot.mtf.conflictStatus}).`;
      mgr2Reasons.push(msg);
      blockReasons.push({ code: 'MGR002_HIGH_VOL_CONFLICT', source: 'MGR-002', detail: msg });
    }

    if (input.direction === 'BUY') {
      if (mgr2Snapshot.regime === 'اتجاه هابط') {
        mgr2Allowed = false;
        const msg = 'تعارض اتجاهي: إشارة BUY مرفوضة لأن نظام السوق MGR-002 في اتجاه هابط.';
        mgr2Reasons.push(msg);
        blockReasons.push({ code: 'MGR002_COUNTERTREND_BUY_REJECTED', source: 'MGR-002', detail: msg });
      }
      if (
        mgr2Snapshot.liquidity.sweepBehavior === 'BUY_SIDE_LIQUIDITY_SWEEP_REJECTION' ||
        mgr2Snapshot.priceAction.pattern === 'BEARISH_PINBAR_REJECTION' ||
        mgr2Snapshot.priceAction.pattern === 'BEARISH_ENGULFING'
      ) {
        mgr2Allowed = false;
        const msg = `تحذير سيولة/شموع معاكس لـ BUY (${mgr2Snapshot.liquidity.sweepBehavior} / ${mgr2Snapshot.priceAction.pattern}).`;
        mgr2Reasons.push(msg);
        blockReasons.push({ code: 'EMP006_BUY_LIQUIDITY_REJECTION', source: 'EMP-006/MGR-002', detail: msg });
      }
    } else if (input.direction === 'SELL') {
      if (mgr2Snapshot.regime === 'اتجاه صاعد') {
        mgr2Allowed = false;
        const msg = 'تعارض اتجاهي: إشارة SELL مرفوضة لأن نظام السوق MGR-002 في اتجاه صاعد.';
        mgr2Reasons.push(msg);
        blockReasons.push({ code: 'MGR002_COUNTERTREND_SELL_REJECTED', source: 'MGR-002', detail: msg });
      }
      if (
        mgr2Snapshot.liquidity.sweepBehavior === 'SELL_SIDE_LIQUIDITY_SWEEP_RECLAIM' ||
        mgr2Snapshot.priceAction.pattern === 'BULLISH_PINBAR_REJECTION' ||
        mgr2Snapshot.priceAction.pattern === 'BULLISH_ENGULFING'
      ) {
        mgr2Allowed = false;
        const msg = `تحذير سيولة/شموع معاكس لـ SELL (${mgr2Snapshot.liquidity.sweepBehavior} / ${mgr2Snapshot.priceAction.pattern}).`;
        mgr2Reasons.push(msg);
        blockReasons.push({ code: 'EMP006_SELL_LIQUIDITY_RECLAIM', source: 'EMP-006/MGR-002', detail: msg });
      }
    }

    const approvedStrategyRequired = input.requireApprovedStrategy ?? Boolean(input.autonomousMode);
    if (approvedStrategyRequired && !approvedStratCache && (input.direction === 'BUY' || input.direction === 'SELL')) {
      mgr2Allowed = false;
      const msg =
        'MGR-002 [حوكمة إلزامية]: لا توجد استراتيجية معتمدة رسمياً (APPROVED + demo_trading_eligible=1) بعد موافقات MGR-003 وMGR-004 وCEO-001 — يُحظر تنفيذ أي إشارة خام على الحساب التجريبي.';
      mgr2Reasons.push(msg);
      blockReasons.push({
        code: 'MGR002_NO_APPROVED_STRATEGY',
        source: 'MGR-002',
        detail: msg,
        actualValue: 'NONE',
        thresholdValue: 'APPROVED_ELIGIBLE_STRATEGY',
      });
    }

    if (
      hasAnyBacktestRuns &&
      !strategySelection.bestCurrentMarketFit &&
      !strategySelection.bestRobust &&
      ranked.every((r) => r.classification === 'STRATEGY NOT SUITABLE')
    ) {
      mgr2Allowed = false;
      const msg = `MGR-002: جميع الاستراتيجيات المختبرة غير مؤهلة للسوق الحالي (${strategySelection.selectionVerdict}).`;
      mgr2Reasons.push(msg);
      blockReasons.push({ code: 'MGR002_STRATEGY_REJECTED', source: 'MGR-002', detail: msg });
    } else if (coldStartMode) {
      warnings.push('MGR-002 في وضع البداية المنضبط (لا توجد نتائج Out-of-Sample كافية بعد — تطبيق انضباط النظام والسيولة والاستراتيجية المعتمدة).');
    }

    const conflictScale = Math.max(0.4, Math.min(2.0, (ceoWeights.directorConflictPenaltyWeight ?? 0.25) / 0.25));
    const regimeAlignWeight = Math.max(0.7, Math.min(1.4, ceoWeights.regimeAlignmentWeight ?? 1.0));
    const macroScale = Math.max(0.4, Math.min(1.8, (mgr1Weights.macroWeightEmp009 ?? 0.25) / 0.25));

    // EMP-007 learned entryPullbackScoreMin filter against chasing overextended M15 candles
    if (
      (input.direction === 'BUY' || input.direction === 'SELL') &&
      mgr2Snapshot.indicators.sma20 !== null &&
      mgr2Snapshot.indicators.atr14 !== null &&
      mgr2Snapshot.indicators.atr14 > 0
    ) {
      const entryRef = input.direction === 'BUY' ? input.quote.ask : input.quote.bid;
      const chasingExt =
        input.direction === 'BUY'
          ? Math.max(0, entryRef - mgr2Snapshot.indicators.sma20)
          : Math.max(0, mgr2Snapshot.indicators.sma20 - entryRef);
      const pullbackScore = round2(Math.max(0, Math.min(1, 1 - chasingExt / (2.5 * mgr2Snapshot.indicators.atr14))));
      const minPullback = Math.max(0.35, Math.min(0.8, emp7Weights.entryPullbackScoreMin ?? 0.55));
      if (pullbackScore < minPullback) {
        mgr2Allowed = false;
        const msg = `رفض EMP-007 لمطاردة سعرية ممتدة (pullbackScore=${pullbackScore} < الحد المتعلم ${minPullback}).`;
        mgr2Reasons.push(msg);
        blockReasons.push({
          code: 'EMP007_PULLBACK_SCORE_LOW',
          source: 'EMP-007',
          detail: msg,
          actualValue: pullbackScore,
          thresholdValue: minPullback,
        });
      }
    }

    // CEO-001 regimeAlignmentWeight adjustment for clean trend & MTF alignment
    const regimeAligned =
      mgr2Snapshot.mtf.conflictStatus === 'NO_CONFLICT' &&
      ((input.direction === 'BUY' && mgr2Snapshot.regime === 'اتجاه صاعد') ||
        (input.direction === 'SELL' && mgr2Snapshot.regime === 'اتجاه هابط'));
    if (regimeAligned) {
      mgr2ConfidenceAdj += round2((regimeAlignWeight - 1.0) * 16);
    }

    // EMP-006 stopHuntPenaltyWeight deduction on liquidity wick traps
    if ((mgr2Snapshot.liquidity.stopHuntPenalty ?? 0) > 0) {
      mgr2ConfidenceAdj -= round2(mgr2Snapshot.liquidity.stopHuntPenalty * 0.6);
      warnings.push(`EMP-006: تحذير مصائد السيولة يخصم من ثقة الدخول (${mgr2Snapshot.liquidity.stopHuntPenalty}).`);
    }

    if (mgr2Snapshot.priceAction.pattern === 'DOJI_INDECISION') {
      mgr2ConfidenceAdj -= 8;
      mgr2SizeMultiplier = Math.min(mgr2SizeMultiplier, 0.75);
      warnings.push('EMP-002: شمعة تردد DOJI تقلل الثقة وحجم المركز.');
    }
    if (mgr2Snapshot.mtf.conflictStatus === 'MINOR_PULLBACK_CONFLICT') {
      mgr2ConfidenceAdj -= round2(10 * conflictScale);
      mgr2SizeMultiplier = Math.min(mgr2SizeMultiplier, 0.75);
      warnings.push('MGR-001/MGR-002: تباين ثانوي بين الأطر الزمنية يخفض الثقة.');
    }
    if (
      (input.direction === 'BUY' && emp009Macro.macroBias === 'BEARISH_HEADWIND_STRONG_USD') ||
      (input.direction === 'SELL' && emp009Macro.macroBias === 'BULLISH_TAILWIND_SOFT_USD')
    ) {
      mgr2ConfidenceAdj -= round2(8 * macroScale);
      warnings.push(`EMP-009: معاكسة ماكرو (${emp009Macro.macroBias}) تقلل الثقة.`);
    }
  }

  // 6. MGR-003 + EMP-011 Capital Protection, Sizing, Correlated Exposure & Policy Cross-Check
  ensurePrimaryDemoSlotIfUnlinked();
  const profile = getRiskProfile();
  const riskConfig = getActiveRiskConfig();
  const acctRow = db.prepare(`SELECT currency, balance, equity FROM accounts WHERE id = 'ACC-PRIMARY'`).get() as
    | { currency?: string; balance?: number | null; equity?: number | null }
    | undefined;
  const toNullablePositive = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const accountCurrency = String(acctRow?.currency ?? '').trim().toUpperCase();
  const brokerOverride = {
    contractSize: toNullablePositive(profile.broker_contract_size),
    tickSize: toNullablePositive(profile.broker_tick_size),
    tickValue: toNullablePositive(profile.broker_tick_value),
    leverage: toNullablePositive(profile.broker_leverage),
    minLot: toNullablePositive(profile.broker_min_lot),
    lotStep: toNullablePositive(profile.broker_lot_step),
    maxLot: toNullablePositive(profile.broker_max_lot),
    accountCurrency,
  };
  const missingBrokerSpecs: string[] = [];
  if (brokerOverride.contractSize === null) missingBrokerSpecs.push('broker_contract_size');
  if (brokerOverride.tickSize === null) missingBrokerSpecs.push('broker_tick_size');
  if (brokerOverride.tickValue === null) missingBrokerSpecs.push('broker_tick_value');
  if (brokerOverride.leverage === null) missingBrokerSpecs.push('broker_leverage');
  if (brokerOverride.minLot === null) missingBrokerSpecs.push('broker_min_lot');
  if (brokerOverride.lotStep === null) missingBrokerSpecs.push('broker_lot_step');
  if (brokerOverride.maxLot === null) missingBrokerSpecs.push('broker_max_lot');
  if (!brokerOverride.accountCurrency) missingBrokerSpecs.push('account_currency');

  const acctSnap = inspectAccountProtection();
  const capProt = evaluateDynamicCapitalProtection();
  const spreadPips = Number((input.quote.spread * 10).toFixed(2));
  const confGrade = gradeDataConfidenceV2({
    timeframe,
    brokerOverride,
    commissionPerLot: 0,
    spreadPips,
  });

  try {
    ensureEmp011Database();
  } catch {
    // non-fatal
  }
  const emp011Halt = getActiveEmergencyHalt();
  const emp011Policy = getActiveRiskPolicy();
  let emp011PolicyViolation: string | null = null;

  const mgr3Reasons: string[] = [];
  let mgr3Allowed = true;

  if (profile.halted === 1) {
    mgr3Allowed = false;
    const msg = `Kill Switch مفعل (${profile.halt_reason || 'Emergency Halt'}).`;
    mgr3Reasons.push(msg);
    blockReasons.push({ code: 'MGR003_KILL_SWITCH_HALTED', source: 'MGR-003', detail: msg });
  }
  if (emp011Halt.halted) {
    mgr3Allowed = false;
    const msg = `توقف طوارئ EMP-011 مفعل (${emp011Halt.protectionLevel}: ${emp011Halt.triggers.join(' | ') || emp011Halt.eventId}).`;
    mgr3Reasons.push(msg);
    blockReasons.push({ code: 'EMP011_EMERGENCY_HALT', source: 'EMP-011', detail: msg });
  }
  if (emp011Policy) {
    const maxDd = Number(emp011Policy.maxTotalDrawdownPct);
    const maxDaily = Number(emp011Policy.maxDailyDrawdownPct);
    const currentDd = Number(acctSnap.currentDrawdownPct ?? 0);
    const currentDailyLoss = Number(acctSnap.dailyLossPct ?? 0);
    if (Number.isFinite(maxDd) && maxDd > 0 && currentDd >= maxDd) {
      emp011PolicyViolation = `تجاوز حد التراجع في سياسة EMP-011 (${currentDd}% >= ${maxDd}%).`;
    } else if (Number.isFinite(maxDaily) && maxDaily > 0 && currentDailyLoss >= maxDaily) {
      emp011PolicyViolation = `تجاوز حد الخسارة اليومية في سياسة EMP-011 (${currentDailyLoss}% >= ${maxDaily}%).`;
    }
    if (emp011PolicyViolation) {
      const violatedDd = Number.isFinite(maxDd) && maxDd > 0 && currentDd >= maxDd;
      mgr3Allowed = false;
      mgr3Reasons.push(emp011PolicyViolation);
      blockReasons.push({
        code: 'EMP011_POLICY_LIMIT_BREACHED',
        source: 'EMP-011',
        detail: emp011PolicyViolation,
        actualValue: violatedDd ? currentDd : currentDailyLoss,
        thresholdValue: violatedDd ? maxDd : maxDaily,
      });
    }
  }

  if (capProt.action === 'BLOCK_NEW_TRADES' || !acctSnap.newAccountOpsAllowed) {
    mgr3Allowed = false;
    const detail = [
      ...acctSnap.conflictReasons,
      ...capProt.triggers,
      !acctSnap.connected ? 'حساب التداول غير متصل.' : '',
      !acctSnap.marginSafe ? 'مستوى الهامش غير آمن.' : '',
    ]
      .filter(Boolean)
      .join(' | ') || `حظر فتح الصفقات (${capProt.action})`;
    mgr3Reasons.push(detail);
    blockReasons.push({ code: 'MGR003_CAPITAL_PROTECTION_BLOCK', source: 'MGR-003', detail });
  }

  if (!confGrade.tradeAllowed && confGrade.grade === 'D') {
    mgr3Allowed = false;
    const msg = `جودة البيانات فئة D غير صالحة للتداول: ${confGrade.missingElements.join('، ')}`;
    mgr3Reasons.push(msg);
    blockReasons.push({ code: 'MGR003_DATA_CONFIDENCE_D', source: 'MGR-003', detail: msg });
  } else if (confGrade.grade === 'C' && input.direction !== 'WAIT') {
    mgr3Allowed = false;
    const msg = `جودة البيانات فئة C محظورة للتداول التلقائي: ${confGrade.missingElements.join('، ')}`;
    mgr3Reasons.push(msg);
    blockReasons.push({ code: 'MGR003_DATA_CONFIDENCE_C', source: 'MGR-003', detail: msg });
  }

  let suggestedPositionSize: number | null = requestedLots;
  let finalLots: number = requestedLots ?? 0;
  let correlatedExposureBlocked = false;

  if (missingBrokerSpecs.length > 0) {
    mgr3Allowed = false;
    const msg = `مواصفات الوسيط غير مكتملة (${missingBrokerSpecs.join('، ')}). تم رفض العملية بحالة REQUEST_MORE_DATA التزاماً بحظر التخمين.`;
    mgr3Reasons.push(msg);
    blockReasons.push({
      code: 'REQUEST_MORE_DATA',
      source: 'MGR-003',
      detail: msg,
      actualValue: missingBrokerSpecs.join(','),
      thresholdValue: 'ALL_BROKER_SPECS_REQUIRED',
    });
    suggestedPositionSize = null;
    finalLots = 0;
  } else if (input.direction === 'BUY' || input.direction === 'SELL') {
    const entryPrice = input.direction === 'BUY' ? input.quote.ask : input.quote.bid;
    const rawEquity = acctSnap.equity ?? acctSnap.balance;
    if (rawEquity === null || rawEquity === undefined || !Number.isFinite(Number(rawEquity)) || Number(rawEquity) <= 0) {
      mgr3Allowed = false;
      const msg = 'رصيد/سيولة الحساب غير متوفرة أو غير متصلة — لا يمكن اختلاق رصيد 10,000 لحساب حجم العقد.';
      mgr3Reasons.push(msg);
      blockReasons.push({ code: 'MGR003_ACCOUNT_BALANCE_MISSING', source: 'MGR-003', detail: msg });
    } else {
    const equity = Number(rawEquity);
    const provisionalLots = requestedLots ?? brokerOverride.minLot!;
    if (
      typeof mgr2Snapshot.indicators.atr14 !== 'number' ||
      !Number.isFinite(mgr2Snapshot.indicators.atr14) ||
      mgr2Snapshot.indicators.atr14 <= 0
    ) {
      mgr3Allowed = false;
      const msg = 'REQUEST_MORE_DATA: مؤشر ATR(14) غير متوفر أو غير صالح — تم منع حساب SL/TP بقيمة افتراضية (3.3333).';
      mgr3Reasons.push(msg);
      blockReasons.push({ code: 'REQUEST_MORE_DATA', source: 'MGR-003', detail: msg });
    } else {
    const provisional = computeProvisionalSlTp({
      direction: input.direction,
      entryPrice,
      lots: provisionalLots,
      contractSize: brokerOverride.contractSize!,
      equity,
      maxRiskPerTradePct: riskConfig.max_risk_per_trade_pct,
      spread: input.quote.spread,
      atr14: mgr2Snapshot.indicators.atr14,
      emp7Weights,
    });

    const effectiveRiskPct = capProt.effectiveRiskPct > 0 ? capProt.effectiveRiskPct : riskConfig.max_risk_per_trade_pct;
    const sizing = evaluatePositionSizingWithVerification({
      accountCurrency: brokerOverride.accountCurrency,
      balance: acctSnap.balance ?? equity,
      equity,
      riskPercentage: effectiveRiskPct,
      entryPrice,
      stopLoss: provisional.stopLoss,
      spreadPips,
      commissionPerLot: 0,
      slippagePips: 0,
      brokerOverride,
    });

    suggestedPositionSize = sizing.suggestedPositionSize;

    const spreadOnlyUnapprovedReject =
      !sizing.valid &&
      !sizing.error &&
      sizing.suggestedPositionSize !== null &&
      riskConfig.approval_status !== 'APPROVED' &&
      input.quote.spread <= maxSpreadUsd;

    if (!sizing.valid && !spreadOnlyUnapprovedReject) {
      mgr3Allowed = false;
      const msg = sizing.error || `فشل التحقق المستقل لحجم العقد (${sizing.decisionHint}).`;
      mgr3Reasons.push(msg);
      blockReasons.push({ code: 'MGR003_POSITION_SIZING_REJECTED', source: 'MGR-003', detail: msg });
      finalLots = 0;
    } else {
      const ceoDefensiveSizeMult =
        typeof ceoWeights.riskAppetiteMultiplier === 'number' && ceoWeights.riskAppetiteMultiplier < 0.75
          ? Math.max(0.4, ceoWeights.riskAppetiteMultiplier)
          : 1.0;
      const combinedMultiplier = Math.max(
        0,
        Math.min(
          capProt.multiplier,
          emp010.sizeMultiplier,
          emp008.sizeMultiplier,
          mgr2SizeMultiplier,
          ceoDefensiveSizeMult
        )
      );
      const baseDesiredLots = requestedLots ?? (sizing.suggestedPositionSize ?? provisionalLots);
      const boundedLots = Math.min(
        baseDesiredLots,
        sizing.suggestedPositionSize ?? baseDesiredLots,
        baseDesiredLots * combinedMultiplier
      );
      const stepped = Math.floor(boundedLots / brokerOverride.lotStep! + 1e-9) * brokerOverride.lotStep!;
      finalLots = round2(stepped);

      if (finalLots < brokerOverride.minLot!) {
        mgr3Allowed = false;
        const msg = `حجم العقد المنضبط (${finalLots}) أقل من الحد الأدنى (${brokerOverride.minLot!}) بعد تطبيق معاملات المخاطر والسيولة.`;
        mgr3Reasons.push(msg);
        blockReasons.push({
          code: 'MGR003_SIZE_BELOW_MIN_LOT',
          source: 'MGR-003',
          detail: msg,
          actualValue: finalLots,
          thresholdValue: brokerOverride.minLot!,
        });
        finalLots = 0;
      } else {
        const exposure = evaluateCorrelatedExposureV2({
          proposedDirection: input.direction,
          proposedEntryPrice: entryPrice,
          proposedLots: finalLots,
          proposedRiskPct: effectiveRiskPct,
        });
        if (exposure.blocked) {
          correlatedExposureBlocked = true;
          mgr3Allowed = false;
          const msg = `رفض التعرض المترابط MGR-003: ${exposure.reasons.join(' | ')}`;
          mgr3Reasons.push(msg);
          blockReasons.push({ code: 'MGR003_CORRELATED_EXPOSURE_BLOCKED', source: 'MGR-003', detail: msg });
        }
      }
    }
    }
    }
  }

  // 7. MGR-004 + EMP-014 Integrity, Audit Findings & Governance Verification
  try {
    ensureEmp014Database();
  } catch {
    // non-fatal
  }

  const offlineModeActive = isOfflineBuildMode();
  const openCriticalLegacyFindings = (
    db
      .prepare(`SELECT COUNT(*) as cnt FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL', 'HIGH')`)
      .get() as { cnt: number }
  ).cnt;
  const openCriticalMgr4Findings = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM mgr4_findings WHERE severity IN ('CRITICAL', 'HIGH') AND closure_status != 'VERIFIED_FIXED'`
      )
      .get() as { cnt: number }
  ).cnt;
  const emp014Findings = listAuditFindings();
  const emp014Blockers = emp014Findings.filter(
    (f) =>
      (f.severity === 'CRITICAL' || f.severity === 'HIGH') &&
      !['CLOSED', 'VERIFIED_FIXED', 'RESOLVED'].includes(String(f.status).toUpperCase())
  );
  const integrity = detectInstitutionalIntegrityAnomalies();
  const criticalIntegrityAnomalies = integrity.anomalies.filter((a) => a.severity === 'CRITICAL');
  const mktIntegrity = auditStrategyDataIntegrity(timeframe, { allowDemoData: false });

  const mgr4Reasons: string[] = [];
  let mgr4Allowed = true;

  if (offlineModeActive) {
    mgr4Allowed = false;
    mgr4Reasons.push('وضع OFFLINE_BUILD_MODE مفعل — يمنع التنفيذ الحي.');
    blockReasons.push({
      code: 'OFFLINE_BUILD_MODE_ACTIVE',
      source: 'MGR-004',
      detail: 'وضع التطوير غير المتصل OFFLINE_BUILD_MODE مفعل — يحظر التداول التلقائي.',
    });
  }
  if (openCriticalLegacyFindings > 0) {
    mgr4Allowed = false;
    const msg = `توجد ${openCriticalLegacyFindings} مخالفة تدقيق حرجة/عالية مفتوحة في audit_findings.`;
    mgr4Reasons.push(msg);
    blockReasons.push({ code: 'MGR004_OPEN_CRITICAL_FINDING', source: 'MGR-004', detail: msg });
  }
  if (openCriticalMgr4Findings > 0) {
    mgr4Allowed = false;
    const msg = `توجد ${openCriticalMgr4Findings} مخالفة غير مغلقة في mgr4_findings.`;
    mgr4Reasons.push(msg);
    blockReasons.push({ code: 'MGR004_UNVERIFIED_MGR4_FINDING', source: 'MGR-004', detail: msg });
  }
  if (emp014Blockers.length > 0) {
    mgr4Allowed = false;
    const msg = `EMP-014 رصد ${emp014Blockers.length} مخالفة حرجة/عالية مفتوحة (${emp014Blockers[0].findingId}: ${emp014Blockers[0].title}).`;
    mgr4Reasons.push(msg);
    blockReasons.push({ code: 'EMP014_CRITICAL_AUDIT_FINDING', source: 'EMP-014', detail: msg });
  }
  if (!integrity.auditChainValid || criticalIntegrityAnomalies.length > 0) {
    mgr4Allowed = false;
    const msg = !integrity.auditChainValid
      ? 'انقطاع سلامة سلسلة التجزئة SHA-256 في audit_logs.'
      : criticalIntegrityAnomalies.map((a) => a.detail).join(' | ');
    mgr4Reasons.push(msg);
    blockReasons.push({ code: 'MGR004_INTEGRITY_CHAIN_FAULT', source: 'MGR-004', detail: msg });
  }
  const mktHardCorruption =
    mktIntegrity.abnormalSpikes > 0 ||
    mktIntegrity.duplicateCount > 0 ||
    mktIntegrity.outOfOrderCount > 0 ||
    mktIntegrity.blockingReasons.some(
      (f: string) => f.includes('شاذة') || f.includes('تالف') || f.includes('فاسد') || f.includes('مكرر') || f.includes('معكوس')
    );
  const marketIntegrityPassed = !mktHardCorruption && mktIntegrity.suitabilityStatus !== 'BLOCKED_UNRELIABLE';

  if (mktIntegrity.suitabilityStatus === 'BLOCKED_UNRELIABLE' && input.direction !== 'WAIT') {
    if (mktHardCorruption) {
      mgr4Allowed = false;
      const msg = `فشل تدقيق سلامة بيانات السوق (${timeframe}): ${mktIntegrity.blockingReasons.join(' | ')}`;
      mgr4Reasons.push(msg);
      blockReasons.push({ code: 'MGR004_MARKET_DATA_CORRUPTION', source: 'MGR-004/MGR-002', detail: msg });
    } else if (mktIntegrity.blockingReasons.length > 0) {
      warnings.push(...mktIntegrity.blockingReasons);
    }
  }

  const newsCautionScale = Math.max(0.4, Math.min(1.8, (mgr1Weights.newsCautionWeight ?? 0.35) / 0.35));
  const confCeiling = Math.min(95, Math.max(82, mgr1Weights.confidenceCeiling ?? 92));
  const confFloor = Math.max(50, Math.min(68, mgr1Weights.confidenceFloor ?? 52));

  const adjustedConfidence = round2(
    Math.max(
      0,
      Math.min(
        confCeiling,
        input.signalConfidence +
          emp010.confidenceAdjustment +
          emp008.confidenceAdjustment * newsCautionScale +
          mgr2ConfidenceAdj
      )
    )
  );

  // If confidence fell below MGR-001 learned/baseline floor due to signal/session/news penalties, downgrade actionable signal
  if ((input.direction === 'BUY' || input.direction === 'SELL') && adjustedConfidence < confFloor) {
    blockReasons.push({
      code: 'LOW_ADJUSTED_CONFIDENCE_WAIT',
      source: 'MGR-001',
      detail: `انخفضت الثقة المعدّلة إلى ${adjustedConfidence}% (أدنى من الحد ${confFloor}%) بعد احتساب مخاطر الجلسة والأخبار والسوق — تحويل القرار إلى WAIT.`,
      actualValue: adjustedConfidence,
      thresholdValue: confFloor,
    });
  }

  const hardGovernanceBlocked = !mgr4Allowed || profile.halted === 1 || emp011Halt.halted;
  const isActionableSignal = input.direction === 'BUY' || input.direction === 'SELL';
  const allowed =
    !hardGovernanceBlocked &&
    quoteGuard.allowed &&
    emp010.tradeEligibility !== 'BLOCKED' &&
    emp008.status !== 'BLOCKED' &&
    emp008.status !== 'STALE_NEWS_BLOCK' &&
    mgr2Allowed &&
    mgr3Allowed &&
    blockReasons.length === 0 &&
    isActionableSignal;

  const finalSignal: 'BUY' | 'SELL' | 'WAIT' = allowed ? input.direction : 'WAIT';

  // Strict 4-way classification: BLOCK (governance/security halt) vs REJECT (actionable signal blocked by guard)
  // vs WAIT (no actionable signal; never mislabeled as REJECT) vs ALLOW (all gates passed)
  const decisionClass: UnifiedPreExecutionGateResult['decisionClass'] = hardGovernanceBlocked
    ? 'BLOCK'
    : !isActionableSignal
      ? 'WAIT'
      : allowed
        ? 'ALLOW'
        : 'REJECT';

  const auditApprovalStatus: UnifiedPreExecutionGateResult['auditApprovalStatus'] = hardGovernanceBlocked
    ? !mgr4Allowed
      ? 'BLOCKED_BY_MGR004_GATE'
      : emp011Halt.halted
        ? 'BLOCKED_BY_EMP011_HALT'
        : 'BLOCKED_BY_MGR003_KILL_SWITCH'
    : decisionClass === 'REJECT'
      ? 'REJECTED_BY_UNIFIED_GATE'
      : decisionClass === 'WAIT'
        ? 'WAIT_NO_TRADE_VERIFIED'
        : 'APPROVED_BY_MGR004_VERIFIED';

  const riskClearance = !mgr3Allowed
    ? 'BLOCKED_MGR003_EMP011'
    : !quoteGuard.allowed || emp010.tradeEligibility === 'BLOCKED' || emp008.status === 'BLOCKED' || emp008.status === 'STALE_NEWS_BLOCK'
      ? 'BLOCKED_MARKET_NEWS_SESSION'
      : !isActionableSignal
        ? 'NEUTRAL_WAIT'
        : 'CLEARED_BY_MGR003_EMP011';

  const hardPrimaryBlock = hardGovernanceBlocked
    ? blockReasons.find(
        (b) =>
          b.source === 'MGR-004' ||
          b.source === 'EMP-014' ||
          b.source.startsWith('MGR-004/') ||
          b.source === 'EMP-011' ||
          b.source === 'MGR-003'
      )
    : undefined;
  const primaryBlock = hardPrimaryBlock ?? blockReasons[0] ?? null;
  const primaryBlockSource = primaryBlock?.source ?? null;
  const blockingSources = Array.from(new Set(blockReasons.map((b) => b.source).filter(Boolean)));

  return {
    allowed,
    hardGovernanceBlocked,
    finalSignal,
    adjustedConfidence,
    finalLots: allowed ? finalLots : 0,
    decisionClass,
    auditApprovalStatus,
    riskClearance,
    auditorId: 'MGR-004',
    primaryBlockCode: primaryBlock?.code ?? null,
    primaryBlockSource,
    primaryBlockReason: primaryBlock ? `${primaryBlock.code}: ${primaryBlock.detail}` : null,
    blockingSources,
    blockReasons,
    warnings,
    quoteTimestamp: input.quote.timestamp,
    quoteGuard,
    emp010,
    emp008,
    emp009Macro,
    mgr002: {
      allowed: mgr2Allowed,
      regime: mgr2Snapshot.regime,
      mtfConflictStatus: mgr2Snapshot.mtf.conflictStatus,
      liquiditySweep: mgr2Snapshot.liquidity.sweepBehavior,
      priceActionPattern: mgr2Snapshot.priceAction.pattern,
      strategySelectionVerdict: strategySelection.selectionVerdict,
      approvedStrategyId: approvedStratCache?.id ?? null,
      approvedStrategyVersion: approvedStratCache?.current_version ?? null,
      approvedStrategyRequired: input.requireApprovedStrategy ?? Boolean(input.autonomousMode),
      coldStartMode,
      sizeMultiplier: mgr2SizeMultiplier,
      confidenceAdjustment: mgr2ConfidenceAdj,
      reasons: mgr2Reasons,
    },
    mgr003: {
      allowed: mgr3Allowed,
      capitalAction: capProt.action,
      multiplier: capProt.multiplier,
      effectiveRiskPct: capProt.effectiveRiskPct,
      dataConfidenceGrade: confGrade.grade,
      suggestedPositionSize,
      correlatedExposureBlocked,
      emp011Halted: emp011Halt.halted,
      emp011PolicyViolation,
      reasons: mgr3Reasons,
    },
    mgr004: {
      allowed: mgr4Allowed,
      offlineBuildMode: offlineModeActive,
      auditChainValid: integrity.auditChainValid,
      openCriticalLegacyFindings,
      openCriticalMgr4Findings,
      emp014BlockingFindings: emp014Blockers.length,
      integrityAnomaliesCount: criticalIntegrityAnomalies.length,
      marketIntegrityPassed,
      reasons: mgr4Reasons,
    },
  };
}
