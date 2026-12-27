import { db } from '../db.ts';
import {
  evaluateSessionAndLiquidityConditions,
  type Emp010SessionEvaluation,
} from './emp010SessionEngine.ts';
import {
  evaluateEmp008ActiveNewsRisk,
  type Emp008ActiveNewsRisk,
} from './preExecutionGate.ts';
import {
  runSpecialistEmp006,
  runSpecialistEmp008,
  runSpecialistEmp009,
} from './marketIntelligenceEngine.ts';
import {
  evaluateDynamicCapitalProtection,
  inspectAccountProtection,
} from './riskDirectorEngine.ts';
import { getRiskProfile } from './riskEngine.ts';
import { ensureEmp006Database } from '../../EMP_006_LIQUIDITY/backend_ts/db.ts';
import { ensureEmp007Database, verifyEmp007AuditChain } from '../../EMP_007_EXECUTION/backend/db.ts';
import { listEmp007Datasets } from '../../EMP_007_EXECUTION/backend/instrumentAndDataEngine.ts';
import { runEmp007EngineById } from '../../EMP_007_EXECUTION/backend/engines/index.ts';
import { ensureEmp008Database, verifyEmp008AuditChain } from '../../EMP_008_NEWS/backend/db.ts';
import { ensureEmp009Database, verifyEmp009AuditChain } from '../../EMP_009/src/database/db.ts';
import { runAll20Emp009Engines } from '../../EMP_009/src/engines/index.ts';
import {
  ensureEmp011Database,
  getActiveEmergencyHalt,
  getActiveRiskPolicy,
  getLatestAccountSnapshot,
  getLatestBrokerSpecification,
  getLatestCurrencyRate,
  getLatestMarketSnapshot,
  getOpenPositions,
  getPendingOrders,
  verifyEmp011AuditChain,
} from '../../EMP_011/database/sqliteStore.ts';
import { runAll25Emp011Engines } from '../../EMP_011/core/engines/registry.ts';
import {
  ensureEmp012Database,
  getEmp012Dataset,
  getEmp012Spec,
  listEmp012Datasets,
  listEmp012Jobs,
  listEmp012Specs,
  verifyEmp012AuditChain,
} from '../../EMP_012/database/repositories/sqliteEmp012Repo.ts';
import { runAll30Emp012Engines } from '../../EMP_012/engines/registry.ts';
import {
  ensureEmp013Database,
  getBlockedDuplicatesCount,
  getLatestTestRun,
  getOperatingMode,
  listAccountSnapshots,
  listBrokerAcks,
  listContractSpecs,
  listEvidenceRecords as listEmp013EvidenceRecords,
  listExecutionCosts,
  listExecutionFills,
  listHaltEvents,
  listIncidents,
  listMarketSnapshots,
  listOrderEvents,
  listOrders,
  listPositionSnapshots,
  listReconciliationRecords,
  listSystemHealth,
  verifyEmp013AuditChain,
  verifyEvidenceChain,
} from '../../EMP_013/repositories/sqliteEmp013Repo.ts';
import { runAll18Emp013Engines } from '../../EMP_013/modules/registry.ts';
import {
  ensureEmp014Database,
  listAuditClaims,
  listAuditFindings,
  listAuditTasks,
  listEvidenceRecords as listEmp014EvidenceRecords,
  verifyEmp014AuditChain,
} from '../../EMP_014/repositories/sqliteEmp014Repo.ts';
import { collectEmp014LiveAuditInputs } from '../../EMP_014/modules/liveContextLoader.ts';
import { runAll18Emp014Engines } from '../../EMP_014/modules/registry.ts';
import {
  ensureEmp015Database,
  getVerifiedMarketBars,
  listEmp015Errors,
  listExperiments,
  listTestExecutions,
} from '../../EMP_015/repositories/sqliteEmp015Repo.ts';

export type Group2MindStatus = 'ACTIVE' | 'IDLE' | 'DEGRADED' | 'ERROR';

export type Group2SpecialistId =
  | 'EMP-006'
  | 'EMP-007'
  | 'EMP-008'
  | 'EMP-009'
  | 'EMP-010'
  | 'EMP-011'
  | 'EMP-012'
  | 'EMP-013'
  | 'EMP-014'
  | 'EMP-015';

export const GROUP2_MIND_IDS: Group2SpecialistId[] = [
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
];

export interface Group2MindOutcome {
  mindId: Group2SpecialistId;
  status: Group2MindStatus;
  summaryText: string;
  engineRan: string;
  metrics: Record<string, string | number | boolean | null>;
  error?: string;
}

export interface Group2TelemetryResult {
  durationMs: number;
  zeroLiveExecution: true;
  outcomes: Record<Group2SpecialistId, Group2MindOutcome>;
  activeCount: number;
  idleCount: number;
  degradedCount: number;
  errorCount: number;
}

export interface Group2TelemetryParams {
  nowMs?: number;
  cycleId?: string;
  marketPrice?: number;
  bidPrice?: number;
  spreadUsd?: number | null;
  spreadReported?: boolean;
  maxSpreadUsd?: number;
  volatilityClass?: string;
  atr14?: number | null;
  proposedLots?: number;
  persistEmp010Snapshot?: boolean;
  preComputedEmp008Risk?: Emp008ActiveNewsRisk;
  preComputedEmp010Session?: Emp010SessionEvaluation;
}

function safeCount(sql: string, params: unknown[] = []): number {
  try {
    const row = db.prepare(sql).get(...params) as { cnt?: number; c?: number } | undefined;
    return Number(row?.cnt ?? row?.c ?? 0);
  } catch {
    return 0;
  }
}

function buildErrorOutcome(mindId: Group2SpecialistId, engineRan: string, err: unknown): Group2MindOutcome {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    mindId,
    status: 'ERROR',
    engineRan,
    summaryText: `تعذر تشغيل ${mindId} (${engineRan}): ${msg}`,
    metrics: {},
    error: msg,
  };
}

/**
 * Executes real, non-destructive deterministic telemetry & audit checks across all
 * 10 Group 2 minds (EMP-006..EMP-015).
 * Strictly enforces truthful statuses:
 * - ACTIVE only when engines run cleanly on required real data/inputs
 * - IDLE when waiting on datasets, tests, or quotes (never faked as ACTIVE)
 * - DEGRADED when audit chains fail, open critical incidents/halts exist, or checks fail
 * - ERROR when an underlying engine throws an exception
 */
export function runGroup2SpecialistTelemetry(params: Group2TelemetryParams = {}): Group2TelemetryResult {
  const startedMs = Date.now();
  const nowMs = params.nowMs ?? startedMs;
  const nowIso = new Date(nowMs).toISOString();
  const liveMid = Number.isFinite(params.marketPrice) ? Number(params.marketPrice) : 0;
  const hasValidSpread =
    params.spreadReported !== false &&
    typeof params.spreadUsd === 'number' &&
    Number.isFinite(params.spreadUsd) &&
    params.spreadUsd >= 0;
  const liveSpread: number | null = hasValidSpread ? Number(params.spreadUsd) : null;
  const spreadStatus: 'AVAILABLE' | 'UNAVAILABLE' = hasValidSpread ? 'AVAILABLE' : 'UNAVAILABLE';
  const bidPrice =
    Number.isFinite(params.bidPrice) && Number(params.bidPrice) > 0
      ? Number(params.bidPrice)
      : liveMid > 0 && liveSpread !== null
        ? Number((liveMid - liveSpread / 2).toFixed(3))
        : 0;
  const maxSpreadUsd = Number.isFinite(params.maxSpreadUsd) && Number(params.maxSpreadUsd) > 0 ? Number(params.maxSpreadUsd) : 1.5;

  const outcomes = {} as Record<Group2SpecialistId, Group2MindOutcome>;

  // ── 1. EMP-006: Liquidity & Stop-Hunt Specialist ───────────────────────────
  try {
    ensureEmp006Database();
    const e6 = runSpecialistEmp006('M15', undefined, undefined, { mode: 'LIVE' });
    const auditLogsCount = safeCount(`SELECT COUNT(*) as c FROM emp006_audit_logs`);
    if (e6.status === 'DATA UNAVAILABLE') {
      outcomes['EMP-006'] = {
        mindId: 'EMP-006',
        status: 'IDLE',
        engineRan: 'runSpecialistEmp006(M15)',
        summaryText: 'بيانات السيولة غير كافية (<20 شمعة M15) — في وضع انتظار (IDLE)',
        metrics: { status: e6.status, auditLogsCount },
      };
    } else {
      outcomes['EMP-006'] = {
        mindId: 'EMP-006',
        status: 'ACTIVE',
        engineRan: 'runSpecialistEmp006(M15)',
        summaryText: `سيولة M15: ${e6.sweepBehavior} · BSL=${e6.buySidePools[0] ?? '—'} · SSL=${e6.sellSidePools[0] ?? '—'} · خطر=${e6.stopHuntRiskScore}`,
        metrics: {
          sweepBehavior: e6.sweepBehavior,
          equalHighsDetected: e6.equalHighsDetected,
          equalLowsDetected: e6.equalLowsDetected,
          stopHuntRiskScore: e6.stopHuntRiskScore,
          stopHuntPenalty: e6.stopHuntPenalty,
          auditLogsCount,
        },
      };
    }
  } catch (err) {
    outcomes['EMP-006'] = buildErrorOutcome('EMP-006', 'runSpecialistEmp006', err);
  }

  // ── 2. EMP-007: Execution Simulator & Spread/Cost Pricing ──────────────────
  try {
    ensureEmp007Database();
    const auditChain = verifyEmp007AuditChain();
    const datasets = listEmp007Datasets();
    const openDemoPositions = safeCount(
      `SELECT COUNT(*) as c FROM positions WHERE account_id = 'ACC-PRIMARY' AND status = 'OPEN'`
    );
    const lotsToEval = Number.isFinite(params.proposedLots) && Number(params.proposedLots) > 0 ? Number(params.proposedLots) : 0.05;

    if (!auditChain.valid) {
      outcomes['EMP-007'] = {
        mindId: 'EMP-007',
        status: 'DEGRADED',
        engineRan: 'verifyEmp007AuditChain',
        summaryText: `خلل في سلسلة تدقيق EMP-007 عند ${auditChain.brokenAtAuditId ?? 'UNKNOWN'}`,
        metrics: {
          auditChainValid: false,
          auditEntries: auditChain.totalEntries,
          datasetsCount: datasets.length,
          zeroLiveExecution: true,
        },
      };
    } else if (bidPrice <= 0 || liveSpread === null) {
      outcomes['EMP-007'] = {
        mindId: 'EMP-007',
        status: 'IDLE',
        engineRan: 'E23_BID_ASK_SPREAD',
        summaryText:
          liveSpread === null
            ? 'السبريد الفعلي غير متوفر (spread_status=UNAVAILABLE) — في وضع انتظار (WAIT/IDLE) دون افتراض 0.35'
            : 'في انتظار تسعير صالح لتشغيل محرك تكلفة التنفيذ والسبريد (IDLE)',
        metrics: {
          auditChainValid: true,
          auditEntries: auditChain.totalEntries,
          datasetsCount: datasets.length,
          openDemoPositions,
          spreadStatus,
          spreadUsd: liveSpread,
          spreadCostUsd: null,
          zeroLiveExecution: true,
        },
      };
    } else {
      const e23 = runEmp007EngineById('E23_BID_ASK_SPREAD', {
        bidPrice,
        spreadPrice: liveSpread,
        direction: 'LONG',
        action: 'ENTRY',
        lots: lotsToEval,
        contractSize: 100,
        costBasis: 'EMBEDDED_IN_BID_ASK',
      }) as { status: string; output?: { executionPrice?: number; spreadCostUsd?: number; doubleCountPrevented?: boolean } | null };

      const e23Passed = e23.status === 'EXECUTED' && Boolean(e23.output?.doubleCountPrevented);
      outcomes['EMP-007'] = {
        mindId: 'EMP-007',
        status: e23Passed ? 'ACTIVE' : 'DEGRADED',
        engineRan: 'E23_BID_ASK_SPREAD+verifyEmp007AuditChain',
        summaryText: e23Passed
          ? `تسعير التنفيذ محاكاة فقط (Zero Live): Ask=$${e23.output?.executionPrice ?? '—'} · تكلفة سبريد=$${e23.output?.spreadCostUsd ?? 0} · صفقات مفتوحة=${openDemoPositions}`
          : `فشل التحقق في محرك EMP-007 (E23_BID_ASK_SPREAD status=${e23.status})`,
        metrics: {
          auditChainValid: true,
          auditEntries: auditChain.totalEntries,
          datasetsCount: datasets.length,
          openDemoPositions,
          spreadStatus: 'AVAILABLE',
          spreadUsd: liveSpread,
          spreadCostUsd: e23.output?.spreadCostUsd ?? null,
          doubleCountPrevented: Boolean(e23.output?.doubleCountPrevented),
          zeroLiveExecution: true,
        },
      };
    }
  } catch (err) {
    outcomes['EMP-007'] = buildErrorOutcome('EMP-007', 'EMP-007ExecutionEngine', err);
  }

  // ── 3. EMP-008: Economic News Risk & Calendar Guard ────────────────────────
  try {
    ensureEmp008Database();
    const auditChain = verifyEmp008AuditChain();
    const sourcesCount = safeCount(`SELECT COUNT(*) as c FROM emp008_news_sources`);
    const calendarCount = safeCount(`SELECT COUNT(*) as c FROM emp008_economic_calendar`);
    const newsRisk = params.preComputedEmp008Risk ?? evaluateEmp008ActiveNewsRisk(nowMs);
    const e8Specialist = runSpecialistEmp008();

    if (!auditChain.valid) {
      outcomes['EMP-008'] = {
        mindId: 'EMP-008',
        status: 'DEGRADED',
        engineRan: 'verifyEmp008AuditChain+evaluateEmp008ActiveNewsRisk',
        summaryText: `خلل في سلسلة تدقيق الأخبار EMP-008 (${auditChain.brokenAtAuditId ?? 'BROKEN'})`,
        metrics: { auditChainValid: false, sourcesCount, calendarCount },
      };
    } else if (sourcesCount === 0 && calendarCount === 0 && e8Specialist.status === 'DATA UNAVAILABLE') {
      outcomes['EMP-008'] = {
        mindId: 'EMP-008',
        status: 'IDLE',
        engineRan: 'evaluateEmp008ActiveNewsRisk',
        summaryText: 'لا توجد مصادر أخبار أو أحداث اقتصادية مسجلة (IDLE)',
        metrics: { auditChainValid: true, sourcesCount: 0, calendarCount: 0 },
      };
    } else {
      outcomes['EMP-008'] = {
        mindId: 'EMP-008',
        status: 'ACTIVE',
        engineRan: 'evaluateEmp008ActiveNewsRisk+runSpecialistEmp008',
        summaryText: `مراقبة الأخبار: ${newsRisk.status} · أحداث نشطة=${newsRisk.activeEvents.length} · مصادر=${sourcesCount} · تقويم=${calendarCount}`,
        metrics: {
          auditChainValid: true,
          newsGateStatus: newsRisk.status,
          activeEventsCount: newsRisk.activeEvents.length,
          confidenceAdjustment: newsRisk.confidenceAdjustment,
          sourcesCount,
          calendarCount,
        },
      };
    }
  } catch (err) {
    outcomes['EMP-008'] = buildErrorOutcome('EMP-008', 'evaluateEmp008ActiveNewsRisk', err);
  }

  // ── 4. EMP-009: Gold Macroeconomic 20-Engine Intelligence ──────────────────
  try {
    ensureEmp009Database();
    const auditChain = verifyEmp009AuditChain();
    const engines20 = runAll20Emp009Engines(nowIso);
    const e9Macro = runSpecialistEmp009();

    if (!auditChain.valid || engines20.length < 20) {
      outcomes['EMP-009'] = {
        mindId: 'EMP-009',
        status: 'DEGRADED',
        engineRan: 'runAll20Emp009Engines',
        summaryText: `تدهور EMP-009: سلسلة التدقيق=${auditChain.valid} · محركات=${engines20.length}/20`,
        metrics: {
          auditChainValid: auditChain.valid,
          enginesExecuted: engines20.length,
          macroBias: e9Macro.macroBias,
        },
      };
    } else {
      outcomes['EMP-009'] = {
        mindId: 'EMP-009',
        status: 'ACTIVE',
        engineRan: 'runAll20Emp009Engines+runSpecialistEmp009',
        summaryText: `تحليل الماكرو والذهب (${e9Macro.macroBias}) · ${engines20.length}/20 محرك ماكرو نشط`,
        metrics: {
          auditChainValid: true,
          enginesExecuted: engines20.length,
          macroBias: e9Macro.macroBias,
          liveMacroFeed: e9Macro.liveFeedConnected,
        },
      };
    }
  } catch (err) {
    outcomes['EMP-009'] = buildErrorOutcome('EMP-009', 'runAll20Emp009Engines', err);
  }

  // ── 5. EMP-010: Session Timing & Spread Liquidity Engine ───────────────────
  try {
    if (!hasValidSpread && !params.preComputedEmp010Session) {
      outcomes['EMP-010'] = {
        mindId: 'EMP-010',
        status: 'IDLE',
        engineRan: 'evaluateSessionAndLiquidityConditions',
        summaryText: 'السبريد الفعلي غير متوفر (spread_status=UNAVAILABLE) — في انتظار تسعير Bid/Ask صالح لتقييم الجلسة والسيولة (WAIT/IDLE)',
        metrics: {
          spreadStatus: 'UNAVAILABLE',
          spreadUsd: null,
          tradeEligibility: 'BLOCKED',
          snapshotsCount: safeCount(`SELECT COUNT(*) as c FROM emp010_session_snapshots`),
        },
      };
    } else {
      const emp10 =
        params.preComputedEmp010Session ??
        evaluateSessionAndLiquidityConditions({
          nowMs,
          spreadUsd: liveSpread,
          spreadReported: hasValidSpread,
          maxSpreadUsd,
          volatilityClass: params.volatilityClass ?? 'MEDIUM',
          atr14: params.atr14 ?? null,
          cycleId: params.cycleId,
          persistSnapshot: params.persistEmp010Snapshot ?? false,
        });
      const snapshotsCount = safeCount(`SELECT COUNT(*) as c FROM emp010_session_snapshots`);
      const emp10SpreadLabel = emp10.spreadStatus === 'AVAILABLE' && emp10.spreadUsd !== null ? `$${emp10.spreadUsd}` : 'UNAVAILABLE';
      outcomes['EMP-010'] = {
        mindId: 'EMP-010',
        status: emp10.spreadStatus === 'UNAVAILABLE' ? 'IDLE' : 'ACTIVE',
        engineRan: 'evaluateSessionAndLiquidityConditions',
        summaryText: `جلسة ${emp10.activeSession} (${emp10.tradeEligibility}) · سبريد ${emp10SpreadLabel} · معامل الحجم=${emp10.sizeMultiplier} · لقطات=${snapshotsCount}`,
        metrics: {
          activeSession: emp10.activeSession,
          tradeEligibility: emp10.tradeEligibility,
          spreadStatus: emp10.spreadStatus,
          spreadUsd: emp10.spreadUsd,
          spreadRatioToTypical: emp10.spreadToNormalRatio,
          sizeMultiplier: emp10.sizeMultiplier,
          snapshotsCount,
        },
      };
    }
  } catch (err) {
    outcomes['EMP-010'] = buildErrorOutcome('EMP-010', 'evaluateSessionAndLiquidityConditions', err);
  }

  // ── 6. EMP-011: Risk, Capital Protection & Emergency Halt ──────────────────
  try {
    ensureEmp011Database();
    const auditChain = verifyEmp011AuditChain();
    const haltState = getActiveEmergencyHalt();
    const policy = getActiveRiskPolicy();
    const account = getLatestAccountSnapshot();
    const spec = getLatestBrokerSpecification('XAUUSD');
    const market = getLatestMarketSnapshot('XAUUSD');
    const currencyRate =
      account && spec && spec.profitCurrency !== account.accountCurrency
        ? getLatestCurrencyRate(spec.profitCurrency, account.accountCurrency)
        : null;
    const openPositions = getOpenPositions(account?.accountId);
    const pendingOrders = getPendingOrders(account?.accountId);

    const engines25 = runAll25Emp011Engines({
      account,
      spec,
      policy,
      market,
      currencyRate,
      openPositions,
      pendingOrders,
      existingHaltActive: haltState.halted,
      actorRoleId: 'SYSTEM_AUDIT',
      auditChainValid: auditChain.valid,
      totalAuditEvents: auditChain.totalEntries,
    });

    const instRisk = getRiskProfile();
    const capProt = evaluateDynamicCapitalProtection();
    const instAcct = inspectAccountProtection();
    const emergencyHalted = haltState.halted || instRisk.halted === 1;
    const degraded = !auditChain.valid || engines25.summary.failed > 0 || emergencyHalted;

    outcomes['EMP-011'] = {
      mindId: 'EMP-011',
      status: degraded ? 'DEGRADED' : 'ACTIVE',
      engineRan: 'runAll25Emp011Engines+evaluateDynamicCapitalProtection',
      summaryText: emergencyHalted
        ? `إيقاف طوارئ مفعل (${haltState.protectionLevel ?? instRisk.halt_reason ?? 'HALTED'}) · إجراء رأس المال=${capProt.action}`
        : `حماية رأس المال: ${capProt.action} · 25 محرك (ok=${engines25.summary.ok}, failed=${engines25.summary.failed}) · Equity=$${instAcct.equity ?? '—'}`,
      metrics: {
        auditChainValid: auditChain.valid,
        halted: emergencyHalted,
        protectionLevel: haltState.protectionLevel ?? null,
        capitalAction: capProt.action,
        enginesOk: engines25.summary.ok,
        enginesWarning: engines25.summary.warning,
        enginesBlocked: engines25.summary.blocked,
        enginesFailed: engines25.summary.failed,
      },
    };
  } catch (err) {
    outcomes['EMP-011'] = buildErrorOutcome('EMP-011', 'runAll25Emp011Engines', err);
  }

  // ── 7. EMP-012: Quantitative Simulation & Monte Carlo (30 Engines) ─────────
  try {
    ensureEmp012Database();
    const auditChain = verifyEmp012AuditChain();
    const datasets = listEmp012Datasets();
    const specs = listEmp012Specs();
    const jobs = listEmp012Jobs(20);
    const failedJobs = jobs.filter((j) => j.status === 'FAILED').length;
    const backtestsCount = safeCount(`SELECT COUNT(*) as c FROM backtests`);

    if (!auditChain.valid || failedJobs > 0) {
      outcomes['EMP-012'] = {
        mindId: 'EMP-012',
        status: 'DEGRADED',
        engineRan: 'verifyEmp012AuditChain+listEmp012Jobs',
        summaryText: `تدهور EMP-012: سلسلة التدقيق=${auditChain.valid} · مهام فاشلة=${failedJobs}`,
        metrics: {
          auditChainValid: auditChain.valid,
          datasetsCount: datasets.length,
          specsCount: specs.length,
          jobsCount: jobs.length,
          failedJobs,
        },
      };
    } else if (datasets.length > 0) {
      const latestDs = getEmp012Dataset(datasets[0].datasetId);
      const spec = (datasets[0].specId ? getEmp012Spec(datasets[0].specId) : null) ?? specs[0] ?? null;
      if (latestDs) {
        const sweep30 = runAll30Emp012Engines({
          dataset: latestDs,
          spec,
          mcIterations: 100,
        });
        const passGates = sweep30.gates.filter((g) => g.automatedStatus === 'PASS').length;
        outcomes['EMP-012'] = {
          mindId: 'EMP-012',
          status: 'ACTIVE',
          engineRan: 'runAll30Emp012Engines',
          summaryText: `تشغيل 30 محرك كمي على ${latestDs.datasetId}: بوابات ناجحة=${passGates}/${sweep30.gates.length} · مهام=${jobs.length}`,
          metrics: {
            auditChainValid: true,
            datasetsCount: datasets.length,
            jobsCount: jobs.length,
            enginesCount: Object.keys(sweep30.engines).length,
            gatesPassed: passGates,
            gatesTotal: sweep30.gates.length,
          },
        };
      } else {
        outcomes['EMP-012'] = {
          mindId: 'EMP-012',
          status: 'IDLE',
          engineRan: 'listEmp012Datasets',
          summaryText: 'سجل مجموعة البيانات الكمية فارغ — في وضع انتظار (IDLE)',
          metrics: { auditChainValid: true, datasetsCount: 0, specsCount: specs.length, jobsCount: jobs.length, backtestsCount },
        };
      }
    } else {
      outcomes['EMP-012'] = {
        mindId: 'EMP-012',
        status: 'IDLE',
        engineRan: 'verifyEmp012AuditChain+listEmp012Datasets',
        summaryText: `في انتظار تحميل بيانات كمية (0 مجموعات بيانات · ${backtestsCount} سجل backtest · سلسلة التدقيق سليمة)`,
        metrics: {
          auditChainValid: true,
          datasetsCount: 0,
          specsCount: specs.length,
          jobsCount: jobs.length,
          backtestsCount,
        },
      };
    }
  } catch (err) {
    outcomes['EMP-012'] = buildErrorOutcome('EMP-012', 'runAll30Emp012Engines', err);
  }

  // ── 8. EMP-013: Execution Integrity, Reconciliation & Halt Guard ───────────
  try {
    ensureEmp013Database();
    const evidenceChain = verifyEvidenceChain();
    const auditChain = verifyEmp013AuditChain();
    const activeMode = getOperatingMode();
    const specs = listContractSpecs();
    const orders = listOrders(150);
    const orderEvents = listOrderEvents(200);
    const acks = listBrokerAcks();
    const fills = listExecutionFills();
    const positions = listPositionSnapshots();
    const accounts = listAccountSnapshots();
    const markets = listMarketSnapshots();
    const costs = listExecutionCosts();
    const reconciliations = listReconciliationRecords();
    const incidents = listIncidents();
    const evidence = listEmp013EvidenceRecords(200);
    const haltEvents = listHaltEvents();
    const healthRecords = listSystemHealth(50);
    const latestTestRun = getLatestTestRun();
    const blockedDuplicatesCount = getBlockedDuplicatesCount();

    const sweep18 = runAll18Emp013Engines({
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
    const openCriticalIncidents = incidents.filter((inc) => {
      const st = String(inc.status ?? '').toUpperCase();
      const sev = String(inc.severity ?? '').toUpperCase();
      const closed = ['CLOSED', 'RESOLVED', 'MITIGATED', 'VERIFIED_FIXED'].includes(st);
      return !closed && sev === 'CRITICAL';
    }).length;
    const mainOrdersCount = safeCount(`SELECT COUNT(*) as c FROM orders WHERE account_id = 'ACC-PRIMARY'`);
    const degraded = !evidenceChain.valid || !auditChain.valid || openCriticalIncidents > 0 || isHalted;

    outcomes['EMP-013'] = {
      mindId: 'EMP-013',
      status: degraded ? 'DEGRADED' : 'ACTIVE',
      engineRan: 'runAll18Emp013Engines+verifyEvidenceChain',
      summaryText: degraded
        ? `تنبيه سلامة التنفيذ EMP-013: حوادث حرجة مفتوحة=${openCriticalIncidents} · إيقاف=${isHalted} · سلسلة الأدلة=${evidenceChain.valid}`
        : `سلامة التنفيذ (18 محرك · وضع ${activeMode}): أوامر=${orders.length} (رئيسي=${mainOrdersCount}) · حوادث حرجة=${openCriticalIncidents} · التكرارات المحظورة=${blockedDuplicatesCount}`,
      metrics: {
        evidenceChainValid: evidenceChain.valid,
        auditChainValid: auditChain.valid,
        operatingMode: activeMode,
        isHalted,
        openCriticalIncidents,
        emp013OrdersCount: orders.length,
        mainOrdersCount,
        blockedDuplicatesCount,
        realTradingBlocked: true,
        enginesCount: Object.keys(sweep18.engines).length,
      },
    };
  } catch (err) {
    outcomes['EMP-013'] = buildErrorOutcome('EMP-013', 'runAll18Emp013Engines', err);
  }

  // ── 9. EMP-014: Independent Institutional Auditor (18 Real SQLite Engines) ─
  try {
    ensureEmp014Database();
    const auditChain = verifyEmp014AuditChain();
    const claims = listAuditClaims();
    const findings = listAuditFindings();
    const evidenceList = listEmp014EvidenceRecords();
    const tasks = listAuditTasks();

    const liveInputs = collectEmp014LiveAuditInputs({
      evidenceList,
      claims,
      findings,
    });
    const sweep18 = runAll18Emp014Engines(liveInputs);

    const openCriticalFindings = findings.filter(
      (f) =>
        (f.severity === 'CRITICAL' || f.severity === 'HIGH') &&
        !['CLOSED', 'VERIFIED_FIXED', 'RESOLVED'].includes(String(f.status).toUpperCase())
    ).length;
    const degraded = !auditChain.valid || openCriticalFindings > 0;

    outcomes['EMP-014'] = {
      mindId: 'EMP-014',
      status: degraded ? 'DEGRADED' : 'ACTIVE',
      engineRan: 'runAll18Emp014Engines+collectEmp014LiveAuditInputs',
      summaryText: degraded
        ? `تنبيه تدقيق EMP-014: مخالفات مفتوحة عالية/حرجة=${openCriticalFindings} · سلسلة التدقيق=${auditChain.valid}`
        : `التدقيق المستقل (18 محرك SQLite): مهام=${tasks.length} · قرارات مدققة=${liveInputs.decisionSummary.decisionsLogged} · مخالفات مفتوحة=${openCriticalFindings}`,
      metrics: {
        auditChainValid: auditChain.valid,
        openCriticalFindings,
        totalFindings: findings.length,
        tasksCount: tasks.length,
        decisionsLogged: liveInputs.decisionSummary.decisionsLogged,
        dataIntegrityScorePct: sweep18.kpis.dataIntegrityScorePct,
        riskComplianceRatePct: sweep18.kpis.riskComplianceRatePct,
      },
    };
  } catch (err) {
    outcomes['EMP-014'] = buildErrorOutcome('EMP-014', 'runAll18Emp014Engines', err);
  }

  // ── 10. EMP-015: Testing, Statistics & Performance Engineer ───────────────
  try {
    ensureEmp015Database();
    const tests = listTestExecutions();
    const experiments = listExperiments(30);
    const errors = listEmp015Errors(30);
    const verifiedM15Bars = getVerifiedMarketBars('M15');

    const passedTests = tests.filter((t) => t.status === 'PASS').length;
    const failedTests = tests.filter((t) => t.status === 'FAIL').length;
    const notRunTests = tests.filter((t) => t.status === 'NOT_RUN').length;
    const criticalErrors = errors.filter((e) => {
      const sev = String((e as { severity?: string }).severity ?? '').toUpperCase();
      return sev === 'CRITICAL' || sev === 'ERROR';
    }).length;

    let status: Group2MindStatus = 'IDLE';
    let summaryText = `بانتظار تشغيل مصفوفة الاختبارات (${notRunTests}/${tests.length} NOT_RUN · تجارب=${experiments.length} · شموع M15=${verifiedM15Bars.length})`;
    if (failedTests > 0 || criticalErrors > 0) {
      status = 'DEGRADED';
      summaryText = `تدهور EMP-015: اختبارات فاشلة=${failedTests}/${tests.length} · أخطاء حرجة=${criticalErrors} · ناجح=${passedTests}`;
    } else if (passedTests > 0 || experiments.length > 0) {
      status = 'ACTIVE';
      summaryText = `مصفوفة الاختبارات: اجتاز ${passedTests}/${tests.length} (متبقي ${notRunTests}) · تجارب OOS=${experiments.length}`;
    }

    outcomes['EMP-015'] = {
      mindId: 'EMP-015',
      status,
      engineRan: 'emp015ExecutionRegistryAudit',
      summaryText,
      metrics: {
        totalTests: tests.length,
        passedTests,
        failedTests,
        notRunTests,
        experimentsCount: experiments.length,
        criticalErrors,
        verifiedM15Bars: verifiedM15Bars.length,
      },
    };
  } catch (err) {
    outcomes['EMP-015'] = buildErrorOutcome('EMP-015', 'emp015ExecutionRegistryAudit', err);
  }

  let activeCount = 0;
  let idleCount = 0;
  let degradedCount = 0;
  let errorCount = 0;
  for (const id of GROUP2_MIND_IDS) {
    const st = outcomes[id].status;
    if (st === 'ACTIVE') activeCount++;
    else if (st === 'IDLE') idleCount++;
    else if (st === 'DEGRADED') degradedCount++;
    else errorCount++;
  }

  return {
    durationMs: Math.max(1, Date.now() - startedMs),
    zeroLiveExecution: true,
    outcomes,
    activeCount,
    idleCount,
    degradedCount,
    errorCount,
  };
}
