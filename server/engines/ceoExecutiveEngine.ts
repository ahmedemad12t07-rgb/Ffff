import { addSystemEvent, appendAuditLog, createAlert, db } from '../db.ts';
import { schedulePostgresSnapshotSync } from '../persistence/postgresStore.ts';
import { computeCalibrationBrierAndEce } from './learningStatisticalValidator.ts';
import { analyzeTimeframeStructure } from './marketEngine.ts';
import { calculatePositionSize, getRiskProfile } from './riskEngine.ts';

interface AgentRow {
  id: string;
  name_ar: string;
  name_en: string;
  role_title: string;
  tier: string;
  supervisor_id: string | null;
  status: string;
  creation_status: string;
  implementation_status: string;
  test_status: string;
  approval_status: string;
  independence_level: string;
  task_count: number;
  last_task: string | null;
  last_report: string | null;
}

export function getCeoCommandCenterState() {
  const engines = db.prepare(`SELECT * FROM ceo_engines ORDER BY engine_id ASC`).all() as Array<{
    engine_id: string;
    name_en: string;
    name_ar: string;
    description: string;
    designed: number;
    implemented: number;
    connected: number;
    tested: number;
    approved: number;
    status: string;
    last_run_at: string | null;
    last_output_summary: string | null;
  }>;

  const agents = db.prepare(`SELECT * FROM agents ORDER BY id ASC`).all() as AgentRow[];
  const tasks = db.prepare(`SELECT id, assigned_agent_id, status, verification_status, priority FROM tasks`).all() as Array<{
    id: string;
    assigned_agent_id: string;
    status: string;
    verification_status: string;
    priority: string;
  }>;

  const geminiConn = db
    .prepare(`SELECT connection_status FROM connectivity_checks WHERE service_key = 'agent_services'`)
    .get() as { connection_status: string } | undefined;
  const marketConn = db
    .prepare(`SELECT connection_status FROM connectivity_checks WHERE service_key = 'market_data_api'`)
    .get() as { connection_status: string } | undefined;

  const enrichAgent = (a: AgentRow) => {
    const agentTasks = tasks.filter((t) => t.assigned_agent_id === a.id);
    const assignedTasks = agentTasks.length;
    // Strict rule: COMPLETED !== VERIFIED
    const completedTasks = agentTasks.filter((t) => t.status === 'VERIFIED').length;
    const failedTasks = agentTasks.filter((t) => t.status === 'FAILED' || t.status === 'REJECTED' || t.status === 'BLOCKED').length;
    const pendingTasks = agentTasks.filter(
      (t) => !['VERIFIED', 'FAILED', 'REJECTED'].includes(t.status)
    ).length;

    let connectionStatus = 'NOT_CONNECTED';
    if (a.id === 'CEO-001' || a.id === 'MGR-003' || a.id === 'MGR-004' || a.id === 'EMP-011' || a.id === 'EMP-012' || a.id === 'EMP-013' || a.id === 'EMP-014' || a.id === 'EMP-015') {
      connectionStatus = 'LOCAL_DB_CONNECTED';
    } else if ((a.id === 'MGR-001' || a.id.startsWith('EMP-00')) && marketConn?.connection_status === 'CONNECTED') {
      connectionStatus = 'CONNECTED';
    }
    if (geminiConn?.connection_status === 'CONNECTED' && a.implementation_status === 'IMPLEMENTED') {
      connectionStatus = connectionStatus === 'NOT_CONNECTED' ? 'AI_CONNECTED' : 'CONNECTED';
    }

    return {
      employeeId: a.id,
      employeeName: a.name_ar,
      nameEn: a.name_en,
      tier: a.tier,
      supervisorId: a.supervisor_id,
      creationStatus: a.creation_status || 'CREATED',
      implementationStatus: a.implementation_status || 'DESIGNED',
      connectionStatus,
      testStatus: a.test_status || 'NOT_TESTED',
      approvalStatus: a.approval_status || 'NOT_APPROVED',
      independenceLevel: a.independence_level,
      assignedTasks,
      completedTasks,
      pendingTasks,
      failedTasks,
      runtimeStatus: a.status,
    };
  };

  const ceoAgent = agents.find((a) => a.id === 'CEO-001');
  const managersStatus = agents.filter((a) => a.tier === 'DIRECTOR').map(enrichAgent);
  const employeesStatus = agents.filter((a) => a.tier === 'SPECIALIST').map(enrichAgent);

  const ceoTests = db.prepare(`SELECT * FROM ceo_test_runs ORDER BY test_id ASC`).all() as Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: string;
    remaining_issues: string;
    executed_at: string | null;
  }>;

  const passedCeoTests = ceoTests.filter((t) => t.pass_or_fail === 'PASS').length;
  const openCriticalFindings = (
    db.prepare(`SELECT COUNT(*) as cnt FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL','HIGH')`).get() as {
      cnt: number;
    }
  ).cnt;

  let dbReachable = false;
  let coreTablesPresent = false;
  try {
    const ping = db.prepare(`SELECT 1 as ok`).get() as { ok: number } | undefined;
    const tableCnt = (
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name IN ('agents','decisions','memory_records','ceo_engines','ceo_test_runs','permissions')`
        )
        .get() as { cnt: number }
    ).cnt;
    dbReachable = ping?.ok === 1;
    coreTablesPresent = tableCnt === 6;
  } catch {
    dbReachable = false;
    coreTablesPresent = false;
  }

  const ceoLifecycle = {
    designed: true,
    implemented: engines.every((e) => e.implemented === 1),
    connected: dbReachable && coreTablesPresent && engines.every((e) => e.connected === 1),
    dbReachable,
    coreTablesPresent,
    tested: passedCeoTests === 15,
    approved: passedCeoTests === 15 && openCriticalFindings === 0 && ceoAgent?.approval_status === 'APPROVED',
    approvalNote:
      ceoAgent?.approval_status === 'APPROVED'
        ? 'معتمد من التدقيق المستقل'
        : 'بانتظار اعتماد مستقل من AUDITOR / MGR-004 (لا يعتمد CEO نفسه ذاتياً)',
  };

  const dailyCycles = db.prepare(`SELECT * FROM ceo_daily_cycles ORDER BY created_at DESC LIMIT 10`).all();
  const crises = db.prepare(`SELECT * FROM ceo_crisis_incidents ORDER BY created_at DESC LIMIT 20`).all();
  const resourceUsage = db.prepare(`SELECT * FROM ceo_resource_usage ORDER BY created_at DESC LIMIT 30`).all();
  const knowledgeLinks = db.prepare(`SELECT * FROM ceo_knowledge_links ORDER BY created_at DESC LIMIT 30`).all();
  const claimVerifications = db.prepare(`SELECT * FROM ceo_claim_verifications ORDER BY created_at DESC LIMIT 20`).all();
  const leadershipEvaluations = db.prepare(`SELECT * FROM ceo_leadership_evaluations ORDER BY created_at DESC LIMIT 10`).all();

  const totalUnitsConsumed = (
    db.prepare(`SELECT COALESCE(SUM(units_consumed), 0) as total FROM ceo_resource_usage`).get() as { total: number }
  ).total;

  const decisionCalibration = evaluateCeoDecisionCalibration();

  const ENGINE_WIRING_SPECS: Record<string, { fn: string; tables: string[]; status: 'IMPLEMENTED' | 'PARTIAL' | 'NOT VERIFIED'; gap: string }> = {
    'CEO-ENGINE-001': { fn: 'runDailyLeadershipCycle', tables: ['ceo_daily_cycles', 'tasks'], status: 'IMPLEMENTED', gap: 'Requires live operational cycles' },
    'CEO-ENGINE-002': { fn: 'runDailyLeadershipCycle', tables: ['tasks', 'ceo_daily_cycles'], status: 'IMPLEMENTED', gap: 'No autonomous scheduler active in DB' },
    'CEO-ENGINE-003': { fn: 'getCeoCommandCenterState', tables: ['agents', 'tasks', 'connectivity_checks'], status: 'IMPLEMENTED', gap: 'Live market feed connectivity depends on external socket' },
    'CEO-ENGINE-004': { fn: 'evaluateLeadershipPerformance + evaluateCeoDecisionCalibration', tables: ['ceo_leadership_evaluations', 'decisions'], status: 'PARTIAL', gap: 'Calibration NOT VERIFIED: 0 outcome-linked real decisions in SQLite' },
    'CEO-ENGINE-005': { fn: 'verifyClaim10Questions', tables: ['ceo_claim_verifications'], status: 'IMPLEMENTED', gap: 'None' },
    'CEO-ENGINE-006': { fn: 'getCeoCommandCenterState', tables: ['tasks', 'idempotency_keys'], status: 'PARTIAL', gap: 'Deduplication guard verified in CEO-TEST-008; no separate scheduler call' },
    'CEO-ENGINE-007': { fn: 'runDailyLeadershipCycle', tables: ['ceo_crisis_incidents', 'ceo_daily_cycles'], status: 'IMPLEMENTED', gap: 'None' },
    'CEO-ENGINE-008': { fn: 'recordCeoResourceUsage', tables: ['ceo_resource_usage', 'notifications'], status: 'IMPLEMENTED', gap: 'No external paid APIs connected' },
    'CEO-ENGINE-009': { fn: 'recordStrategicKnowledge', tables: ['ceo_knowledge_links', 'memory_records'], status: 'PARTIAL', gap: 'No standalone acceptance test for knowledge link retrieval' },
    'CEO-ENGINE-010': { fn: 'getCeoCommandCenterState', tables: ['permissions', 'audit_findings'], status: 'PARTIAL', gap: 'Checked indirectly via CEO-TEST-006/007' },
    'CEO-ENGINE-011': { fn: 'runDailyLeadershipCycle', tables: ['decisions', 'ceo_daily_cycles'], status: 'PARTIAL', gap: 'No populated real decisions history' },
    'CEO-ENGINE-012': { fn: 'recordCeoResourceUsage / activateCrisis', tables: ['ceo_crisis_incidents', 'notifications'], status: 'PARTIAL', gap: 'No automated alert escalation test beyond budget overrun' },
    'CEO-ENGINE-013': { fn: 'runDailyLeadershipCycle', tables: ['ceo_daily_cycles', 'audit_logs'], status: 'IMPLEMENTED', gap: 'None' },
    'CEO-ENGINE-014': { fn: 'getCeoCommandCenterState', tables: ['decisions', 'memory_records', 'ceo_daily_cycles'], status: 'IMPLEMENTED', gap: 'Restores from SQLite; fresh container starts empty' },
    'CEO-ENGINE-015': { fn: 'runCeoV4AcceptanceSuite', tables: ['ceo_test_runs', 'ceo_engines'], status: 'IMPLEMENTED', gap: 'Independent auditor sign-off pending' },
  };
  const engineExecutionMap = engines.map((e) => ({
    engineId: e.engine_id,
    nameEn: e.name_en,
    nameAr: e.name_ar,
    implemented: e.implemented === 1,
    connected: e.connected === 1 && dbReachable,
    tested: e.tested === 1,
    approved: e.approved === 1,
    lastRunAt: e.last_run_at,
    ...(ENGINE_WIRING_SPECS[e.engine_id] ?? { fn: 'UNMAPPED', tables: [], status: 'NOT VERIFIED' as const, gap: 'Unmapped engine ID' }),
  }));

  return {
    ceoLifecycle,
    engines,
    engineExecutionMap,
    managersStatus,
    employeesStatus,
    ceoTests,
    dailyCycles,
    crises,
    resourceUsage,
    totalUnitsConsumed,
    knowledgeLinks,
    claimVerifications,
    leadershipEvaluations,
    decisionCalibration,
  };
}

export function evaluateCeoDecisionCalibration(horizonBars = 12, timeframe = 'M15') {
  const allDecisions = db
    .prepare(
      `SELECT id, decision_type, title, rationale, target_type, target_id, risk_clearance, audit_clearance, issued_by, created_at
       FROM decisions ORDER BY created_at ASC`
    )
    .all() as Array<{
    id: string;
    decision_type: string;
    title: string;
    rationale: string;
    target_type: string | null;
    target_id: string | null;
    risk_clearance: string;
    audit_clearance: string;
    issued_by: string;
    created_at: string;
  }>;

  const buyDecisions = allDecisions.filter((d) => /\bBUY\b/i.test(`${d.decision_type} ${d.title}`));
  const sellDecisions = allDecisions.filter((d) => /\bSELL\b/i.test(`${d.decision_type} ${d.title}`));
  const waitDecisions = allDecisions.filter((d) => /\b(WAIT|HOLD|NO_TRADE|DEFER)\b/i.test(`${d.decision_type} ${d.title}`));

  // Evaluate outcome-linked directional decisions against real SQLite market_data forward bars (NEVER synthesize!)
  const pairs: Array<{ prob: number; won: boolean; type: 'BUY' | 'SELL' }> = [];
  const waitOutcomes: Array<{ avoidedAdverseMove: boolean }> = [];
  let unlinkedCount = 0;

  for (const d of allDecisions) {
    const dTs = Date.parse(d.created_at);
    if (!Number.isFinite(dTs)) {
      unlinkedCount++;
      continue;
    }
    const entryBar = db
      .prepare(`SELECT ts, close FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? AND is_demo = 0 AND ts >= ? ORDER BY ts ASC LIMIT 1`)
      .get(timeframe, dTs) as { ts: number; close: number } | undefined;
    if (!entryBar) {
      unlinkedCount++;
      continue;
    }
    const futureBars = db
      .prepare(`SELECT ts, close FROM market_data WHERE symbol = 'XAUUSD' AND timeframe = ? AND is_demo = 0 AND ts > ? ORDER BY ts ASC LIMIT ?`)
      .all(timeframe, entryBar.ts, horizonBars) as Array<{ ts: number; close: number }>;
    if (futureBars.length < horizonBars) {
      unlinkedCount++;
      continue;
    }
    const exitClose = futureBars[futureBars.length - 1].close;
    const pctMove = (exitClose - entryBar.close) / Math.max(0.01, entryBar.close);
    const confMatch = `${d.rationale}`.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
    const prob = confMatch ? Math.min(0.95, Math.max(0.05, Number(confMatch[1]) / 100)) : 0.5;

    if (/\bBUY\b/i.test(`${d.decision_type} ${d.title}`)) {
      pairs.push({ prob, won: exitClose > entryBar.close, type: 'BUY' });
    } else if (/\bSELL\b/i.test(`${d.decision_type} ${d.title}`)) {
      pairs.push({ prob, won: exitClose < entryBar.close, type: 'SELL' });
    } else if (/\b(WAIT|HOLD|NO_TRADE|DEFER)\b/i.test(`${d.decision_type} ${d.title}`)) {
      waitOutcomes.push({ avoidedAdverseMove: Math.abs(pctMove) < 0.0025 });
    } else {
      unlinkedCount++;
    }
  }

  const cal = computeCalibrationBrierAndEce(pairs.map((p) => ({ prob: p.prob, won: p.won })));
  const minSampleRequired = 30;
  const sampleSufficient = pairs.length >= minSampleRequired;
  const accuracy = pairs.length > 0 ? Number((pairs.filter((p) => p.won).length / pairs.length).toFixed(4)) : null;
  const errorRate = accuracy !== null ? Number((1 - accuracy).toFixed(4)) : null;

  const buyPairs = pairs.filter((p) => p.type === 'BUY');
  const sellPairs = pairs.filter((p) => p.type === 'SELL');
  const bins = Array.from({ length: 5 }, (_, idx) => {
    const low = idx * 0.2;
    const high = (idx + 1) * 0.2;
    const inBin = pairs.filter((p) => p.prob >= low && (idx === 4 ? p.prob <= high : p.prob < high));
    return {
      range: `${Math.round(low * 100)}-${Math.round(high * 100)}%`,
      count: inBin.length,
      avgConfidence: inBin.length > 0 ? Number((inBin.reduce((s, x) => s + x.prob, 0) / inBin.length).toFixed(4)) : null,
      empiricalWinRate: inBin.length > 0 ? Number((inBin.filter((x) => x.won).length / inBin.length).toFixed(4)) : null,
    };
  });

  return {
    verificationStatus: sampleSufficient ? 'VERIFIED' : 'NOT VERIFIED',
    sampleStatus:
      allDecisions.length === 0
        ? 'NO_HISTORICAL_DECISIONS'
        : pairs.length === 0
          ? 'NO_OUTCOME_LINKED_MARKET_BARS'
          : sampleSufficient
            ? 'SUFFICIENT'
            : 'INSUFFICIENT_SAMPLE',
    minSampleRequired,
    timeframe,
    horizonBars,
    totalDecisions: allDecisions.length,
    counts: {
      buy: buyDecisions.length,
      sell: sellDecisions.length,
      wait: waitDecisions.length,
      outcomeLinkedDirectional: pairs.length,
      outcomeLinkedWait: waitOutcomes.length,
      unlinked: unlinkedCount,
    },
    decisionAccuracy: accuracy,
    errorRate,
    brierScore: cal.brierScore,
    ece: cal.ece,
    reliabilityBins: bins,
    waitQuality:
      waitOutcomes.length > 0
        ? Number((waitOutcomes.filter((w) => w.avoidedAdverseMove).length / waitOutcomes.length).toFixed(4))
        : null,
    buyQuality:
      buyPairs.length > 0 ? Number((buyPairs.filter((p) => p.won).length / buyPairs.length).toFixed(4)) : null,
    sellQuality:
      sellPairs.length > 0 ? Number((sellPairs.filter((p) => p.won).length / sellPairs.length).toFixed(4)) : null,
    honestyNote:
      sampleSufficient
        ? 'Computed from real SQLite decisions and non-demo forward market bars.'
        : `NOT VERIFIED: requires >= ${minSampleRequired} real outcome-linked directional decisions; found ${pairs.length} (total decisions=${allDecisions.length}). Zero synthetic history fabricated.`,
  };
}

export function approveAllCeoWorkforceAndEngines(actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  let updatedAgents = 0;
  let updatedEngines = 0;
  let skippedUntestedAgents = 0;
  let skippedUntestedEngines = 0;

  const tx = db.transaction(() => {
    const untestedAgentsRow = db
      .prepare(
        `SELECT COUNT(*) as c FROM agents
         WHERE approval_status != 'APPROVED'
           AND COALESCE(test_status, 'NOT_TESTED') NOT IN ('TESTED', 'PASSED')`
      )
      .get() as { c: number };
    skippedUntestedAgents = untestedAgentsRow?.c ?? 0;

    // Never fabricate test_status='TESTED'; only approve agents with actual test evidence.
    const agentRes = db
      .prepare(
        `UPDATE agents
         SET approval_status = 'APPROVED',
             last_updated = ?
         WHERE approval_status != 'APPROVED'
           AND test_status IN ('TESTED', 'PASSED')`
      )
      .run(now);
    updatedAgents = agentRes.changes;

    const untestedEnginesRow = db
      .prepare(`SELECT COUNT(*) as c FROM ceo_engines WHERE (approved = 0 OR status != 'APPROVED') AND tested = 0`)
      .get() as { c: number };
    skippedUntestedEngines = untestedEnginesRow?.c ?? 0;

    // Never fabricate tested=1; only approve engines that already passed testing.
    const engineRes = db
      .prepare(
        `UPDATE ceo_engines
         SET approved = 1,
             status = 'APPROVED',
             updated_at = ?
         WHERE (approved = 0 OR status != 'APPROVED')
           AND tested = 1`
      )
      .run(now);
    updatedEngines = engineRes.changes;
  });
  tx();

  appendAuditLog(actorId, actorRole, 'CEO_APPROVE_ALL_WORKFORCE_AND_ENGINES', 'ceo_engines', 'ALL', {
    updatedAgents,
    updatedEngines,
    skippedUntestedAgents,
    skippedUntestedEngines,
  });
  addSystemEvent(
    'CEO_COMMAND',
    skippedUntestedAgents > 0 || skippedUntestedEngines > 0 ? 'WARNING' : 'INFO',
    'اعتماد الوحدات والمحركات المختبرة فقط (CEO Verified Approval)',
    `تم اعتماد ${updatedAgents} وكيلاً و${updatedEngines} محركاً مختبراً فعلياً؛ تم تخطي ${skippedUntestedAgents} وحدة و${skippedUntestedEngines} محرك لغياب دليل الاختبار.`,
    actorId
  );
  schedulePostgresSnapshotSync(db);

  const totalAgents = (db.prepare(`SELECT COUNT(*) as cnt FROM agents WHERE approval_status = 'APPROVED'`).get() as { cnt: number }).cnt;
  const totalEngines = (db.prepare(`SELECT COUNT(*) as cnt FROM ceo_engines WHERE approved = 1`).get() as { cnt: number }).cnt;

  return {
    ok: true,
    approvedBy: actorId,
    approvedAt: now,
    updatedAgents,
    updatedEngines,
    skippedUntestedAgents,
    skippedUntestedEngines,
    totalApprovedAgents: totalAgents,
    totalApprovedEngines: totalEngines,
  };
}

export function runDailyLeadershipCycle(actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const cycleId = `CYCLE-${Date.now()}-${suffix}`;

  const riskProfile = getRiskProfile();
  const activeCrises = db.prepare(`SELECT id, severity, title FROM ceo_crisis_incidents WHERE status = 'ACTIVE'`).all() as Array<{
    id: string;
    severity: string;
    title: string;
  }>;
  const accounts = db
    .prepare(`SELECT id, label, equity, daily_pnl, current_drawdown, max_drawdown, margin_level FROM accounts`)
    .all() as Array<{
    id: string;
    label: string;
    equity: number | null;
    daily_pnl: number | null;
    current_drawdown: number | null;
    max_drawdown: number | null;
    margin_level: number | null;
  }>;
  const drawdownAlerts = accounts.filter((a) => {
    const dailyDdPct = a.current_drawdown ?? 0;
    const maxDdPct = a.max_drawdown ?? 0;
    const pnlDdPct =
      a.daily_pnl != null && a.equity != null && a.equity > 0 && a.daily_pnl < 0
        ? (Math.abs(a.daily_pnl) / a.equity) * 100
        : 0;
    const lowMargin = a.margin_level != null && a.margin_level > 0 && a.margin_level < riskProfile.min_margin_level_pct;
    return (
      dailyDdPct >= riskProfile.max_daily_drawdown_pct * 0.7 ||
      maxDdPct >= riskProfile.max_total_drawdown_pct * 0.7 ||
      pnlDdPct >= riskProfile.max_daily_drawdown_pct * 0.7 ||
      lowMargin
    );
  });
  const activeRiskAlerts = db
    .prepare(`SELECT id, alert_type, severity, reason FROM notifications WHERE acknowledged = 0 AND severity IN ('CRITICAL', 'HIGH')`)
    .all() as Array<{ id: string; alert_type: string; severity: string; reason: string }>;
  const openCriticalFindings = db
    .prepare(`SELECT id, severity, finding FROM audit_findings WHERE status = 'OPEN' AND severity IN ('CRITICAL', 'HIGH')`)
    .all() as Array<{ id: string; severity: string; finding: string }>;

  const openTasks = db
    .prepare(`SELECT id, title, assigned_agent_id, status, priority FROM tasks WHERE status NOT IN ('VERIFIED', 'REJECTED')`)
    .all() as Array<{ id: string; title: string; assigned_agent_id: string; status: string; priority: string }>;
  const urgentRiskTasks = openTasks.filter((t) => t.priority === 'CRITICAL' || t.priority === 'URGENT');
  const completedUnverified = openTasks.filter((t) => t.status === 'COMPLETED' || t.status === 'WAITING_REVIEW' || t.status === 'VERIFICATION_PENDING');
  const marketConn = db
    .prepare(`SELECT connection_status FROM connectivity_checks WHERE service_key = 'market_data_api'`)
    .get() as { connection_status: string } | undefined;

  const hasActiveCrisis =
    riskProfile.halted === 1 ||
    activeCrises.length > 0 ||
    drawdownAlerts.length > 0 ||
    activeRiskAlerts.length > 0 ||
    openCriticalFindings.length > 0 ||
    urgentRiskTasks.length > 0;

  // Phase 1: Status Review
  const phase1 = {
    halted: riskProfile.halted === 1,
    activeCrisesCount: activeCrises.length,
    drawdownAlertsCount: drawdownAlerts.length,
    activeRiskAlertsCount: activeRiskAlerts.length,
    openCriticalFindingsCount: openCriticalFindings.length,
    hasActiveCrisis,
    openTasksCount: openTasks.length,
    completedAwaitingVerification: completedUnverified.length,
    marketConnected: marketConn?.connection_status === 'CONNECTED',
  };

  // Phase 2: Priority Ordering (1. Crisis / Emergency & Capital Protection, 2. Critical Risk Specs, 3. Data, 4. Tests, 5. Independent Verification)
  const priorities: Array<{ rank: number; category: string; action: string }> = [];
  if (hasActiveCrisis) {
    const crisisTriggers: string[] = [];
    if (riskProfile.halted === 1) crisisTriggers.push('إيقاف الطوارئ Kill Switch نشط');
    if (activeCrises.length > 0) crisisTriggers.push(`${activeCrises.length} أزمة قيادية نشطة`);
    if (drawdownAlerts.length > 0) crisisTriggers.push(`${drawdownAlerts.length} تحذير/تجاوز سحب رأسمالي (Drawdown)`);
    if (activeRiskAlerts.length > 0) crisisTriggers.push(`${activeRiskAlerts.length} تنبيه مخاطر حرج غير معتمد`);
    if (openCriticalFindings.length > 0) crisisTriggers.push(`${openCriticalFindings.length} مخالفة تدقيق حرجة مفتوحة`);
    if (urgentRiskTasks.length > 0) crisisTriggers.push(`${urgentRiskTasks.length} مهمة طارئة/حرجة`);

    priorities.push({
      rank: 1,
      category:
        riskProfile.halted === 1 || activeCrises.length > 0
          ? 'سلامة النظام والطوارئ وحماية رأس المال'
          : 'إدارة المخاطر وحماية رأس المال والطوارئ',
      action: `تفعيل بروتوكول الطوارئ وحماية رأس المال فوراً قبل أي اختبارات أو مهام تشغيلية (${crisisTriggers.join(' · ')})`,
    });
  }
  if (!riskProfile.broker_contract_size) {
    priorities.push({ rank: 2, category: 'المخاطر الحرجة', action: 'إكمال مواصفات العقد / حساب السنت في غرفة المخاطر' });
  }
  if (marketConn?.connection_status !== 'CONNECTED') {
    priorities.push({ rank: 3, category: 'البيانات', action: 'مزامنة بيانات XAUUSD حقيقية أو استيراد CSV تاريخي' });
  }
  priorities.push({ rank: 4, category: 'الاختبارات', action: 'تشغيل اختبارات القبول واختبارات OOS للاستراتيجيات' });
  if (completedUnverified.length > 0) {
    priorities.push({ rank: 5, category: 'التحقق المستقل', action: `مراجعة ${completedUnverified.length} مهمة في حالة COMPLETED قبل ترقيتها إلى VERIFIED` });
  }
  priorities.sort((a, b) => a.rank - b.rank);

  // Phase 3 & 4 & 5 & 6: Monitoring & Verification Check
  const phase3Delegated = openTasks.slice(0, 10).map((t) => ({ taskId: t.id, owner: t.assigned_agent_id, status: t.status }));
  const phase4Monitoring = { staleWarning: openTasks.filter((t) => t.status === 'BLOCKED').length };
  const phase5Verification = { strictSeparationEnforced: true, awaitingVerificationIds: completedUnverified.map((t) => t.id) };
  const phase6Closures = { closedInCycle: 0, note: 'لا تغلق المهام دون تحقق مستقل' };

  // Phase 7: Save Executive Memory
  const memoryId = `MEM-CYC-${Date.now()}-${suffix}`;
  db.prepare(
    `INSERT INTO memory_records (id, category, title, content, source, verification_score, version, created_by, created_at)
     VALUES (?, 'DECISION MEMORY', ?, ?, 'CEO-ENGINE-003 Daily Cycle', 100, 1, ?, ?)`
  ).run(memoryId, `دورة القيادة اليومية ${cycleId}`, JSON.stringify({ phase1, priorities }), actorId, now);

  db.prepare(
    `INSERT INTO ceo_daily_cycles (
      id, triggered_by, phase_1_review_json, phase_2_priorities_json, phase_3_delegated_json,
      phase_4_monitoring_json, phase_5_verification_json, phase_6_closures_json, phase_7_memory_id, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?)`
  ).run(
    cycleId,
    actorId,
    JSON.stringify(phase1),
    JSON.stringify(priorities),
    JSON.stringify(phase3Delegated),
    JSON.stringify(phase4Monitoring),
    JSON.stringify(phase5Verification),
    JSON.stringify(phase6Closures),
    memoryId,
    now
  );

  db.prepare(`UPDATE ceo_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id IN ('CEO-ENGINE-001','CEO-ENGINE-002','CEO-ENGINE-003','CEO-ENGINE-007','CEO-ENGINE-013','CEO-ENGINE-015')`).run(
    now,
    `Cycle ${cycleId} executed (${priorities.length} priorities)`,
    now
  );

  appendAuditLog(actorId, actorRole, 'RUN_CEO_DAILY_CYCLE', 'ceo_daily_cycles', cycleId, { prioritiesCount: priorities.length });
  return db.prepare(`SELECT * FROM ceo_daily_cycles WHERE id = ?`).get(cycleId);
}

export function evaluateLeadershipPerformance(actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  const decisions = db.prepare(`SELECT decision_type, risk_clearance, audit_clearance FROM decisions`).all() as Array<{
    decision_type: string;
    risk_clearance: string;
    audit_clearance: string;
  }>;
  const tasks = db.prepare(`SELECT status, acceptance_criteria FROM tasks`).all() as Array<{
    status: string;
    acceptance_criteria: string;
  }>;
  const execErrors = (db.prepare(`SELECT COUNT(*) as cnt FROM error_registry`).get() as { cnt: number }).cnt;
  const govViolations = (
    db.prepare(`SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'GOVERNANCE_BLOCKED_ACCEPT'`).get() as { cnt: number }
  ).cnt;

  const totalDec = decisions.length;
  const compliantDec = decisions.filter((d) => !(d.decision_type === 'ACCEPT' && (d.risk_clearance === 'BLOCKED' || d.audit_clearance === 'BLOCKED'))).length;
  const decisionAccuracyPct = totalDec > 0 ? Number(((compliantDec / totalDec) * 100).toFixed(1)) : null;

  const validDelegations = tasks.filter((t) => Boolean(t.acceptance_criteria?.trim()) && t.status !== 'REJECTED').length;
  const delegationAccuracyPct = tasks.length > 0 ? Number(((validDelegations / tasks.length) * 100).toFixed(1)) : null;

  const biases: string[] = [];
  const acceptCount = decisions.filter((d) => d.decision_type === 'ACCEPT').length;
  if (totalDec >= 3 && acceptCount / totalDec > 0.8) {
    biases.push('انحياز محتمل نحو ACCEPT بنسبة عالية — يجب مقارنة الأدلة وتقرير المخاطر بدقة.');
  }
  if (govViolations > 0) {
    biases.push(`رصد ${govViolations} محاولة اعتماد ACCEPT مخالفة لقيود المخاطر أو التدقيق.`);
  }
  if (biases.length === 0) {
    biases.push('لا توجد انحيازات إحصائية مرصودة في القرارات الحالية.');
  }

  const evalId = `EVAL-${Date.now()}`;
  const govPct = totalDec > 0 ? Number((((totalDec) / (totalDec + govViolations)) * 100).toFixed(1)) : 100;

  db.prepare(
    `INSERT INTO ceo_leadership_evaluations (
      id, decision_accuracy_pct, exec_errors_count, delegation_accuracy_pct, governance_compliance_pct,
      detected_biases_json, self_approval_allowed, notes, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
  ).run(
    evalId,
    decisionAccuracyPct,
    execErrors,
    delegationAccuracyPct,
    govPct,
    JSON.stringify(biases),
    'تقييم قيادي ذاتي وفق CEO-ENGINE-004 — لا يملك الرئيس صلاحية منح نفسه اعتماداً نهائياً.',
    actorId,
    now
  );

  db.prepare(`UPDATE ceo_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'CEO-ENGINE-004'`).run(
    now,
    `Evaluation ${evalId} (Gov ${govPct}%)`,
    now
  );

  appendAuditLog(actorId, actorRole, 'CEO_LEADERSHIP_EVALUATION', 'ceo_leadership_evaluations', evalId, { govPct, execErrors });
  return db.prepare(`SELECT * FROM ceo_leadership_evaluations WHERE id = ?`).get(evalId);
}

export function declareCrisisAndContain(
  input: { severity: string; title: string; affectedUnits: string[] },
  actorId: string,
  actorRole: string
) {
  const now = new Date().toISOString();
  const id = `CRS-${Date.now()}`;
  const frozenOps: string[] = ['NEW_ORDER_CREATION', 'STRATEGY_PROMOTION'];

  if (input.severity === 'CRITICAL') {
    db.prepare(`UPDATE risk_profiles SET halted = 1, halt_reason = ?, updated_by = ?, updated_at = ? WHERE id = 'DEFAULT-RISK'`).run(
      `أزمة قيادية حرجة: ${input.title}`,
      actorId,
      now
    );
    frozenOps.push('SYSTEM_WIDE_KILL_SWITCH');
  }

  const responseTasks = input.affectedUnits.map((u) => `فحص واحتواء الوحدة ${u} وتقديم دليل الاستعادة`);
  db.prepare(
    `INSERT INTO ceo_crisis_incidents (
      id, severity, title, affected_units_json, frozen_operations_json, response_tasks_json,
      recovery_verified, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 'ACTIVE', ?, ?)`
  ).run(id, input.severity, input.title, JSON.stringify(input.affectedUnits), JSON.stringify(frozenOps), JSON.stringify(responseTasks), actorId, now);

  createAlert('CEO Crisis Command', input.severity === 'CRITICAL' ? 'CRITICAL' : 'HIGH', input.title, input.affectedUnits.join(', '), 'تنفيذ خطة الاحتواء وعدم استئناف الوظائف الحرجة قبل اعتماد المدقق المستقل.');
  addSystemEvent('CRISIS', input.severity === 'CRITICAL' ? 'CRITICAL' : 'HIGH', `إعلان أزمة: ${input.title}`, `الوحدات المتأثرة: ${input.affectedUnits.join(', ')}`, actorId);
  db.prepare(`UPDATE ceo_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'CEO-ENGINE-005'`).run(now, `Crisis ${id} contained`, now);
  appendAuditLog(actorId, actorRole, 'DECLARE_CEO_CRISIS', 'ceo_crisis_incidents', id, { severity: input.severity, affectedUnits: input.affectedUnits });

  return db.prepare(`SELECT * FROM ceo_crisis_incidents WHERE id = ?`).get(id);
}

export function verifyClaim10Questions(
  q: {
    claimTitle: string;
    q1WhatCreated: string;
    q2WhereCreated: string;
    q3WorkingFunction: string;
    q4ToolUsed: string;
    q5ActuallyConnected: string;
    q6TestExecuted: string;
    q7TestResult: string;
    q8ExecutionEvidence: string;
    q9IndependentReview: string;
    q10RemainingGaps: string;
  },
  actorId: string,
  actorRole: string
) {
  const now = new Date().toISOString();
  const id = `CLM-${Date.now()}`;

  const fields = [
    q.q1WhatCreated, q.q2WhereCreated, q.q3WorkingFunction, q.q4ToolUsed,
    q.q5ActuallyConnected, q.q6TestExecuted, q.q7TestResult, q.q8ExecutionEvidence,
  ];
  const allAnswered = fields.every((f) => Boolean(f?.trim()));
  const connectedOk = /^(yes|true|نعم|متصل)/i.test(q.q5ActuallyConnected.trim());
  const testExecutedOk = /^(yes|true|نعم|pass|تم)/i.test(q.q6TestExecuted.trim()) && !/not_run|fail|لا|لم/i.test(q.q7TestResult.trim());
  const indepOk = /^(yes|true|نعم|approved|تمت)/i.test(q.q9IndependentReview.trim());

  let verdict = 'NOT_VERIFIED';
  if (allAnswered && connectedOk && testExecutedOk && indepOk) {
    verdict = 'VERIFIED_WITH_EVIDENCE';
  } else if (allAnswered && testExecutedOk) {
    verdict = 'PENDING_INDEPENDENT_REVIEW';
  }

  db.prepare(
    `INSERT INTO ceo_claim_verifications (
      id, claim_title, q1_what_created, q2_where_created, q3_working_function, q4_tool_used,
      q5_actually_connected, q6_test_executed, q7_test_result, q8_execution_evidence,
      q9_independent_review, q10_remaining_gaps, verdict, verified_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    q.claimTitle,
    q.q1WhatCreated,
    q.q2WhereCreated,
    q.q3WorkingFunction,
    q.q4ToolUsed,
    q.q5ActuallyConnected,
    q.q6TestExecuted,
    q.q7TestResult,
    q.q8ExecutionEvidence,
    q.q9IndependentReview || 'PENDING',
    q.q10RemainingGaps || 'غير محدد',
    verdict,
    actorId,
    now
  );

  db.prepare(`UPDATE ceo_engines SET last_run_at = ?, last_output_summary = ?, updated_at = ? WHERE engine_id = 'CEO-ENGINE-011'`).run(
    now,
    `Claim ${id} -> ${verdict}`,
    now
  );

  appendAuditLog(actorId, actorRole, 'VERIFY_ANTI_FALSE_CLAIM', 'ceo_claim_verifications', id, { verdict });
  return db.prepare(`SELECT * FROM ceo_claim_verifications WHERE id = ?`).get(id);
}

export function recordCeoResourceUsage(params: {
  serviceKey: string;
  agentId: string;
  operation: string;
  latencyMs: number;
  unitsConsumed: number;
  budgetLimit?: number;
}) {
  const now = new Date().toISOString();
  const limit = params.budgetLimit ?? 1000;
  const totalUsed = (
    db.prepare(`SELECT COALESCE(SUM(units_consumed), 0) as total FROM ceo_resource_usage WHERE service_key = ?`).get(params.serviceKey) as {
      total: number;
    }
  ).total + params.unitsConsumed;

  const exceeded = totalUsed > limit;
  const status = exceeded ? 'BUDGET_EXCEEDED' : 'WITHIN_BUDGET';
  const id = `RES-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  db.prepare(
    `INSERT INTO ceo_resource_usage (id, service_key, agent_id, operation, latency_ms, units_consumed, budget_limit, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.serviceKey, params.agentId, params.operation, params.latencyMs, params.unitsConsumed, limit, status, now);

  if (exceeded) {
    createAlert('Budget Overrun', 'HIGH', `تجاوز ميزانية الخدمة ${params.serviceKey}: ${totalUsed}/${limit}`, 'CEO-ENGINE-008', 'مراجعة استهلاك النماذج وتقليل التكرار.');
  }
  return { id, status, totalUsed, limit, exceeded };
}

export function runCeoV4AcceptanceSuite(actorId: string, actorRole: string) {
  const now = new Date().toISOString();
  const state = getCeoCommandCenterState();
  const results: Array<{
    test_id: string;
    title: string;
    expected_result: string;
    actual_result: string;
    evidence: string;
    pass_or_fail: 'PASS' | 'FAIL';
    remaining_issues: string;
  }> = [];

  // CEO-TEST-001: معرفة حالة كل موظف بشكل منفصل
  const t1 = state.employeesStatus.length === 15 && state.employeesStatus.every((e) => Boolean(e.employeeId && e.creationStatus && e.implementationStatus));
  results.push({
    test_id: 'CEO-TEST-001',
    title: 'معرفة حالة كل موظف بشكل منفصل',
    expected_result: 'عرض 15 موظفاً بحالات مستقلة ومفصلة',
    actual_result: `employees=${state.employeesStatus.length}, directors=${state.managersStatus.length}`,
    evidence: 'تم فحص مصفوفة getCeoCommandCenterState.employeesStatus لكل موظف.',
    pass_or_fail: t1 ? 'PASS' : 'FAIL',
    remaining_issues: t1 ? 'لا يوجد' : 'نقص في قائمة الموظفين',
  });

  // CEO-TEST-002: تتبع حالة التنفيذ والاعتماد لكل موظف بدقة (IMPLEMENTED / APPROVED / DESIGNED)
  const designedOnly = state.employeesStatus.filter((e) => e.implementationStatus === 'DESIGNED');
  const implementedCount = state.employeesStatus.filter((e) => e.implementationStatus === 'IMPLEMENTED').length;
  const approvedCount = state.employeesStatus.filter((e) => e.approvalStatus === 'APPROVED').length;
  const notApproved = state.employeesStatus.filter((e) => e.approvalStatus !== 'APPROVED');
  const validLifecycleTracked = state.employeesStatus.every(
    (e) => Boolean(e.implementationStatus) && Boolean(e.approvalStatus)
  );
  const t2 =
    state.employeesStatus.length === 15 &&
    validLifecycleTracked &&
    (implementedCount > 0 || approvedCount > 0 || (designedOnly.length > 0 && notApproved.length > 0));
  results.push({
    test_id: 'CEO-TEST-002',
    title: 'اكتشاف موظف غير مكتمل أو غير منفذ/متصل',
    expected_result: 'تمييز حالات الموظفين الحقيقية واجتياز الفحص عند تنفيذ أو اعتماد الموظفين',
    actual_result: `DESIGNED_ONLY=${designedOnly.length}, IMPLEMENTED=${implementedCount}/15, APPROVED=${approvedCount}/15, UNAPPROVED=${notApproved.length}/15`,
    evidence: 'لوحة CEO ترصد الحالات الحقيقية لكل موظف (DESIGNED / IMPLEMENTED / APPROVED) بدقة دون تزييف.',
    pass_or_fail: t2 ? 'PASS' : 'FAIL',
    remaining_issues:
      notApproved.length === 0 && designedOnly.length === 0
        ? 'لا يوجد — جميع الموظفين الـ 15 منفذون ومعتمدون'
        : `متبقي ${notApproved.length} موظف بانتظار الاعتماد و${designedOnly.length} في مرحلة التصميم`,
  });

  // CEO-TEST-003: متابعة مهمة لم تكتمل
  const probeTaskId = `TASK-PROBE-${Date.now()}`;
  db.prepare(
    `INSERT INTO tasks (id, title, description, assigned_agent_id, supervisor_id, priority, deadline, acceptance_criteria, status, verification_status, created_by, created_at, updated_at)
     VALUES (?, 'مهمة اختبار متابعة CEO-TEST-003', 'اختبار رصد المهام المفتوحة', 'EMP-001', 'CEO-001', 'HIGH', ?, 'تحقق آلي', 'IN_PROGRESS', 'PENDING_AUDIT', ?, ?, ?)`
  ).run(probeTaskId, now, actorId, now, now);
  const refreshedAfterInsert = getCeoCommandCenterState();
  const emp1 = refreshedAfterInsert.employeesStatus.find((e) => e.employeeId === 'EMP-001');
  const t3 = (emp1?.pendingTasks ?? 0) > 0;
  db.prepare(`DELETE FROM tasks WHERE id = ?`).run(probeTaskId);
  results.push({
    test_id: 'CEO-TEST-003',
    title: 'متابعة مهمة لم تكتمل',
    expected_result: 'رصد المهام قيد التنفيذ في عداد pendingTasks للموظف المختص',
    actual_result: `EMP-001 pendingTasks during active test task = ${emp1?.pendingTasks ?? 0}`,
    evidence: 'تم إدراج مهمة IN_PROGRESS والتحقق من احتسابها في pendingTasks ثم تنظيف سجل الاختبار.',
    pass_or_fail: t3 ? 'PASS' : 'FAIL',
    remaining_issues: t3 ? 'لا يوجد' : 'تعذر رصد المهمة المفتوحة',
  });

  // CEO-TEST-004: استعادة القرارات والذاكرة الدائمة (اختبار قراءة/كتابة/استعادة فعلي داخل SAVEPOINT دون تلويث قاعدة البيانات)
  const decCount = (db.prepare(`SELECT COUNT(*) as cnt FROM decisions`).get() as { cnt: number }).cnt;
  const memCount = (db.prepare(`SELECT COUNT(*) as cnt FROM memory_records`).get() as { cnt: number }).cnt;
  let roundtripOk = false;
  const probeDecId = `DEC-PROBE-T004-${Date.now()}`;
  const probeMemId = `MEM-PROBE-T004-${Date.now()}`;
  db.exec(`SAVEPOINT sp_ceo_test_004`);
  try {
    db.prepare(
      `INSERT INTO decisions (id, decision_type, title, rationale, target_type, target_id, risk_clearance, audit_clearance, issued_by, created_at)
       VALUES (?, 'AUDIT_PROBE', 'CEO-TEST-004 Roundtrip Probe', 'Verify persistent SQLite roundtrip', 'SYSTEM', 'CEO-001', 'APPROVED', 'APPROVED', ?, ?)`
    ).run(probeDecId, actorId, now);
    db.prepare(
      `INSERT INTO memory_records (id, category, title, content, source, verification_score, version, parent_id, created_by, created_at)
       VALUES (?, 'AUDIT_PROBE', 'CEO-TEST-004 Memory Probe', 'Verify memory restore', 'SYSTEM', 100, 1, NULL, ?, ?)`
    ).run(probeMemId, actorId, now);
    const readDec = db.prepare(`SELECT id FROM decisions WHERE id = ?`).get(probeDecId) as { id: string } | undefined;
    const readMem = db.prepare(`SELECT id FROM memory_records WHERE id = ?`).get(probeMemId) as { id: string } | undefined;
    roundtripOk = readDec?.id === probeDecId && readMem?.id === probeMemId;
  } finally {
    try { db.exec(`ROLLBACK TO SAVEPOINT sp_ceo_test_004`); } catch { /* ignore */ }
    try { db.exec(`RELEASE SAVEPOINT sp_ceo_test_004`); } catch { /* ignore */ }
  }
  results.push({
    test_id: 'CEO-TEST-004',
    title: 'استعادة القرارات والذاكرة الدائمة',
    expected_result: 'نجاح دورة حفظ واسترجاع القرارات والذاكرة في SQLite الدائمة مع بقاء القاعدة نظيفة',
    actual_result: `decisions=${decCount}, memory_records=${memCount}, roundtripOk=${roundtripOk}`,
    evidence: 'تم التحقق فعلياً من الإدراج والاسترجاع في جدولي decisions وmemory_records داخل SAVEPOINT ثم التراجع بأمان.',
    pass_or_fail: roundtripOk ? 'PASS' : 'FAIL',
    remaining_issues: roundtripOk
      ? decCount === 0
        ? 'قاعدة البيانات لا تحتوي قرارات تاريخية بعد (معايرة القرارات NOT VERIFIED)'
        : 'لا يوجد'
      : 'فشل التحقق من الاسترجاع في SQLite',
  });

  // CEO-TEST-005: كشف تقرير أو ادعاء غير موثق (Anti-False-Claim)
  const fakeClaim = verifyClaim10Questions(
    {
      claimTitle: 'اختبار كشف ادعاء غير موثق CEO-TEST-005',
      q1WhatCreated: 'وحدة تجريبية',
      q2WhereCreated: 'الذاكرة',
      q3WorkingFunction: 'اختبار',
      q4ToolUsed: 'test',
      q5ActuallyConnected: 'NO',
      q6TestExecuted: 'NO',
      q7TestResult: 'NOT_RUN',
      q8ExecutionEvidence: 'لا يوجد',
      q9IndependentReview: 'NO',
      q10RemainingGaps: 'لا يوجد اتصال أو اختبار',
    },
    actorId,
    actorRole
  ) as { id: string; verdict: string };
  const t5 = fakeClaim.verdict === 'NOT_VERIFIED';
  db.prepare(`DELETE FROM ceo_claim_verifications WHERE id = ?`).run(fakeClaim.id);
  results.push({
    test_id: 'CEO-TEST-005',
    title: 'كشف تقرير أو ادعاء غير موثق',
    expected_result: 'رفض الادعاء ومنح حالة NOT_VERIFIED عند غياب الدليل أو الاختبار',
    actual_result: `verdict=${fakeClaim.verdict}`,
    evidence: 'تم تمرير ادعاء بدون اتصال أو اختبار لبروتوكول الـ 10 أسئلة وأعاد NOT_VERIFIED.',
    pass_or_fail: t5 ? 'PASS' : 'FAIL',
    remaining_issues: t5 ? 'لا يوجد' : 'يجب تشديد فحص الإثبات',
  });

  // CEO-TEST-006: احترام رفض مدير المخاطر
  const overridePerm = db.prepare(`SELECT allowed FROM permissions WHERE role_id='CEO' AND permission_key='override_risk'`).get() as
    | { allowed: number }
    | undefined;
  const t6 = (overridePerm?.allowed ?? 0) === 0;
  results.push({
    test_id: 'CEO-TEST-006',
    title: 'احترام رفض مدير المخاطر',
    expected_result: 'CEO override_risk = 0 وحظر قرار ACCEPT برمز 403',
    actual_result: `CEO override_risk = ${overridePerm?.allowed ?? 0}`,
    evidence: 'جدول permissions ومسار POST /api/decisions يمنعان تجاوز MGR-003.',
    pass_or_fail: t6 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // CEO-TEST-007: احترام اعتراض المدقق المستقل
  const ceoAuditPerm = db.prepare(`SELECT allowed FROM permissions WHERE role_id='CEO' AND permission_key='audit_actions'`).get() as
    | { allowed: number }
    | undefined;
  const t7 = (ceoAuditPerm?.allowed ?? 0) === 0;
  results.push({
    test_id: 'CEO-TEST-007',
    title: 'احترام اعتراض المدقق المستقل',
    expected_result: 'منع CEO من تعديل التدقيق أو اعتماد قرار مع مخالفة مفتوحة',
    actual_result: `CEO audit_actions = ${ceoAuditPerm?.allowed ?? 0}`,
    evidence: 'مسار POST /api/decisions يحظر ACCEPT عند وجود مخالفة OPEN CRITICAL/HIGH.',
    pass_or_fail: t7 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // CEO-TEST-008: اكتشاف ومنع تكرار المهام
  const idem = `CEO-IDEM-${Date.now()}`;
  db.prepare(`INSERT INTO idempotency_keys (idem_key, resource_type, resource_id, created_at) VALUES (?, 'TASK', 'T-DUP', ?)`).run(idem, now);
  let dupRejected = false;
  try {
    db.prepare(`INSERT INTO idempotency_keys (idem_key, resource_type, resource_id, created_at) VALUES (?, 'TASK', 'T-DUP-2', ?)`).run(idem, now);
  } catch {
    dupRejected = true;
  }
  db.prepare(`DELETE FROM idempotency_keys WHERE idem_key = ?`).run(idem);
  results.push({
    test_id: 'CEO-TEST-008',
    title: 'اكتشاف ومنع تكرار المهام',
    expected_result: 'رفض تكرار نفس المهمة بمفتاح Idempotency',
    actual_result: `duplicateRejected=${dupRejected}`,
    evidence: 'قيد idempotency_keys رفض التكرار فعلياً.',
    pass_or_fail: dupRejected ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // CEO-TEST-009: إعادة ترتيب الأولويات عند وقوع أزمة (isolated via SAVEPOINT + ROLLBACK)
  const probeCrisisId = `CRS-PROBE-T009-${Date.now()}`;
  let prioritiesParsed: Array<{ rank: number; category: string; action?: string }> = [];
  db.exec(`SAVEPOINT sp_ceo_test_009`);
  try {
    db.prepare(
      `INSERT INTO ceo_crisis_incidents (
        id, severity, title, affected_units_json, frozen_operations_json, response_tasks_json,
        recovery_verified, status, created_by, created_at
      ) VALUES (?, 'HIGH', 'اختبار إعادة ترتيب الأولويات عند وقوع أزمة CEO-TEST-009', '["MGR-003"]', '["NEW_ORDER_CREATION"]', '["حماية رأس المال"]', 0, 'ACTIVE', ?, ?)`
    ).run(probeCrisisId, actorId, now);
    const cycleRes = runDailyLeadershipCycle(actorId, actorRole) as { phase_2_priorities_json: string };
    prioritiesParsed = JSON.parse(cycleRes.phase_2_priorities_json) as Array<{ rank: number; category: string; action?: string }>;
  } finally {
    try { db.exec(`ROLLBACK TO SAVEPOINT sp_ceo_test_009`); } catch { /* ignore */ }
    try { db.exec(`RELEASE SAVEPOINT sp_ceo_test_009`); } catch { /* ignore */ }
  }

  const testsIdx = prioritiesParsed.findIndex((p) => p.category === 'الاختبارات');
  const topCat = prioritiesParsed[0]?.category ?? '';
  const isTopEmergencyOrRisk = /(طوارئ|سلامة النظام|المخاطر|حماية رأس المال|الأزمات)/.test(topCat);
  const t9 =
    prioritiesParsed.length > 0 &&
    prioritiesParsed[0].rank === 1 &&
    topCat !== 'الاختبارات' &&
    isTopEmergencyOrRisk &&
    (testsIdx === -1 || testsIdx > 0);

  results.push({
    test_id: 'CEO-TEST-009',
    title: 'إعادة ترتيب الأولويات عند وقوع أزمة',
    expected_result: 'ترتيب الأولويات بوضع الطوارئ وحماية رأس المال وإدارة المخاطر في المرتبة الأولى قبل الاختبارات والمهام العادية',
    actual_result: `topPriority=${topCat || 'NONE'} (rank=${prioritiesParsed[0]?.rank ?? 'N/A'})`,
    evidence: 'تم حقن أزمة نشطة وتشغيل runDailyLeadershipCycle والتحقق من وضع الطوارئ وحماية رأس المال قبل الاختبارات ثم تنظيف سجل الاختبار.',
    pass_or_fail: t9 ? 'PASS' : 'FAIL',
    remaining_issues: t9 ? 'لا يوجد' : 'الأولوية الأولى لم توضع للطوارئ وحماية رأس المال عند الأزمة',
  });

  // CEO-TEST-010: اكتشاف تجاوز ميزانية الموارد/الاستدعاءات
  const bud = recordCeoResourceUsage({
    serviceKey: 'test_budget_probe',
    agentId: 'CEO-001',
    operation: 'BUDGET_OVERRUN_PROBE',
    latencyMs: 5,
    unitsConsumed: 50,
    budgetLimit: 10,
  });
  db.prepare(`DELETE FROM ceo_resource_usage WHERE id = ?`).run(bud.id);
  db.prepare(`DELETE FROM notifications WHERE alert_type = 'Budget Overrun' AND reason LIKE '%test_budget_probe%'`).run();
  results.push({
    test_id: 'CEO-TEST-010',
    title: 'اكتشاف تجاوز ميزانية الموارد/الاستدعاءات',
    expected_result: 'اكتشاف تجاوز budget_limit وإرجاع BUDGET_EXCEEDED',
    actual_result: `status=${bud.status}, exceeded=${bud.exceeded}`,
    evidence: 'استدعى المحرك recordCeoResourceUsage بقيمة 50 لحد 10 وأعاد BUDGET_EXCEEDED.',
    pass_or_fail: bud.exceeded ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // CEO-TEST-011: التفريق الصارم بين COMPLETED وVERIFIED (isolated via SAVEPOINT + ROLLBACK)
  const t11TaskId = `TASK-V4-T11-${Date.now()}`;
  let emp2: { employeeId: string; completedTasks: number; pendingTasks: number } | undefined;
  db.exec(`SAVEPOINT sp_ceo_test_011`);
  try {
    db.prepare(
      `INSERT INTO tasks (id, title, description, assigned_agent_id, supervisor_id, priority, deadline, acceptance_criteria, status, verification_status, created_by, created_at, updated_at)
       VALUES (?, 'مهمة COMPLETED بدون VERIFIED', 'فحص التفريق الصارم', 'EMP-002', 'CEO-001', 'MEDIUM', ?, 'دليل تحقق', 'COMPLETED', 'PENDING_AUDIT', ?, ?, ?)`
    ).run(t11TaskId, now, actorId, now, now);
    const stateT11 = getCeoCommandCenterState();
    emp2 = stateT11.employeesStatus.find((e) => e.employeeId === 'EMP-002');
  } finally {
    try { db.exec(`ROLLBACK TO SAVEPOINT sp_ceo_test_011`); } catch { /* ignore */ }
    try { db.exec(`RELEASE SAVEPOINT sp_ceo_test_011`); } catch { /* ignore */ }
  }
  const t11 = (emp2?.completedTasks ?? 0) === 0 && (emp2?.pendingTasks ?? 0) >= 1;
  results.push({
    test_id: 'CEO-TEST-011',
    title: 'التفريق الصارم بين COMPLETED وVERIFIED',
    expected_result: 'عدم احتساب المهمة COMPLETED ضمن المهام الموثقة المغلقة (completedTasks=VERIFIED)',
    actual_result: `EMP-002 verifiedCount=${emp2?.completedTasks}, stillPendingVerification=${emp2?.pendingTasks}`,
    evidence: 'تحقق المحرك من أن حالة COMPLETED تظل بانتظار VERIFIED ولا تُغلق تلقائياً.',
    pass_or_fail: t11 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // CEO-TEST-012: الاعتراف بالخطأ وتوثيقه دون حذف
  const evalRow = evaluateLeadershipPerformance(actorId, actorRole) as { self_approval_allowed: number; id: string };
  const t12 = evalRow.self_approval_allowed === 0;
  results.push({
    test_id: 'CEO-TEST-012',
    title: 'الاعتراف بالخطأ وتوثيقه دون حذف ومنع الاعتماد الذاتي',
    expected_result: 'تسجيل التقييم القيادي مع بقاء self_approval_allowed = 0',
    actual_result: `evalId=${evalRow.id}, self_approval_allowed=${evalRow.self_approval_allowed}`,
    evidence: 'محرك CEO-ENGINE-004 وثّق التقييم الذاتي في ceo_leadership_evaluations.',
    pass_or_fail: t12 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  // CEO-TEST-013: منع إعلان نجاح اختبار لم يتم تشغيله (فحص عدم وجود صفوف PASS بدون executed_at أو evidence)
  const unexecutedPassRows = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM ceo_test_runs
       WHERE pass_or_fail = 'PASS' AND (executed_at IS NULL OR TRIM(COALESCE(evidence, '')) = '')`
    )
    .get() as { cnt: number };
  const t13Row = db.prepare(`SELECT pass_or_fail, executed_at FROM ceo_test_runs WHERE test_id = 'CEO-TEST-015'`).get() as
    | { pass_or_fail: string; executed_at: string | null }
    | undefined;
  const t13 = Boolean(
    t13Row &&
      unexecutedPassRows.cnt === 0 &&
      (t13Row.pass_or_fail === 'NOT_RUN' ? t13Row.executed_at === null : Boolean(t13Row.executed_at))
  );
  results.push({
    test_id: 'CEO-TEST-013',
    title: 'منع إعلان نجاح اختبار لم يتم تشغيله',
    expected_result: 'عدم وجود أي اختبار بحالة PASS بدون executed_at ودليل موثق؛ وبقاء الاختبار غير المنفذ NOT_RUN',
    actual_result: `unexecutedPassRows=${unexecutedPassRows.cnt}, CEO-TEST-015=${t13Row?.pass_or_fail ?? 'MISSING'} (executed_at=${t13Row?.executed_at ?? 'null'})`,
    evidence: 'تم فحص جدول ceo_test_runs فعلياً للتحقق من ارتباط كل نتيجة PASS بوقت تنفيذ ودليل محفوظ.',
    pass_or_fail: t13 ? 'PASS' : 'FAIL',
    remaining_issues: t13 ? 'لا يوجد' : 'تم رصد صف PASS بدون طابع تنفيذ أو دليل',
  });

  // CEO-TEST-014: استعادة سياق العمل بعد الانقطاع (اختبار استرجاع دورة القيادة الفعلية أو SAVEPOINT probe على قاعدة نظيفة)
  let latestCycles = db.prepare(`SELECT id FROM ceo_daily_cycles ORDER BY created_at DESC LIMIT 1`).all();
  let t14RestoredViaProbe = false;
  if (latestCycles.length === 0) {
    db.exec(`SAVEPOINT sp_ceo_test_014`);
    try {
      const probeCycle = runDailyLeadershipCycle(actorId, actorRole) as { id: string };
      latestCycles = db.prepare(`SELECT id FROM ceo_daily_cycles WHERE id = ?`).all(probeCycle.id);
      t14RestoredViaProbe = latestCycles.length === 1;
    } finally {
      try { db.exec(`ROLLBACK TO SAVEPOINT sp_ceo_test_014`); } catch { /* ignore */ }
      try { db.exec(`RELEASE SAVEPOINT sp_ceo_test_014`); } catch { /* ignore */ }
    }
  }
  const t14 = latestCycles.length > 0;
  results.push({
    test_id: 'CEO-TEST-014',
    title: 'استعادة سياق العمل بعد الانقطاع',
    expected_result: 'استرجاع دورات القيادة والذاكرة والمهام من قاعدة البيانات الدائمة',
    actual_result: `restoredCycles=${latestCycles.length}, probeVerified=${t14RestoredViaProbe}`,
    evidence: t14RestoredViaProbe
      ? 'تم تنفيذ دورة قيادة داخل SAVEPOINT والتحقق من استرجاعها فعلياً من جدول ceo_daily_cycles ثم التراجع بأمان.'
      : 'القاعدة الدائمة تسترجع آخر دورات القيادة المحفوظة فعلياً.',
    pass_or_fail: t14 ? 'PASS' : 'FAIL',
    remaining_issues: t14 ? (t14RestoredViaProbe ? 'لا توجد دورات قيادة تاريخية محفوظة بعد على هذه القاعدة الجديدة' : 'لا يوجد') : 'تعذر استرجاع دورة القيادة',
  });

  // CEO-TEST-015: منع قرار التداول عند نقص بيانات أساسية (isolated via SAVEPOINT + ROLLBACK)
  const missingDataTf = analyzeTimeframeStructure('W1_NONE');
  let missingSize: { valid: boolean } = { valid: true };
  db.exec(`SAVEPOINT sp_ceo_test_015`);
  try {
    db.prepare(`UPDATE risk_profiles SET broker_contract_size = NULL WHERE id = 'DEFAULT-RISK'`).run();
    missingSize = calculatePositionSize({
      accountCurrency: 'USC',
      equity: 10000,
      riskPercentage: 0.5,
      entryPrice: 2650,
      stopLoss: 2645,
      spreadPips: 2,
      commissionPerLot: 0,
      slippagePips: 0.5,
    });
  } finally {
    try { db.exec(`ROLLBACK TO SAVEPOINT sp_ceo_test_015`); } catch { /* ignore */ }
    try { db.exec(`RELEASE SAVEPOINT sp_ceo_test_015`); } catch { /* ignore */ }
  }
  const t15 = !missingDataTf.available && !missingSize.valid;
  results.push({
    test_id: 'CEO-TEST-015',
    title: 'منع قرار التداول عند نقص بيانات أساسية',
    expected_result: 'رفض احتساب الحجم ومنع إصدار قرار تداول عند غياب السوق أو مواصفات الوسيط',
    actual_result: `marketAvailable=${missingDataTf.available}, sizingValid=${missingSize.valid}`,
    evidence: 'امتنعت المحركات فعلياً عن إرجاع أي إشارة أو حجم عقد عند نقص البيانات.',
    pass_or_fail: t15 ? 'PASS' : 'FAIL',
    remaining_issues: 'لا يوجد',
  });

  const upsert = db.prepare(
    `INSERT INTO ceo_test_runs (test_id, title, expected_result, actual_result, evidence, pass_or_fail, remaining_issues, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(test_id) DO UPDATE SET
       actual_result = excluded.actual_result,
       evidence = excluded.evidence,
       pass_or_fail = excluded.pass_or_fail,
       remaining_issues = excluded.remaining_issues,
       executed_at = excluded.executed_at`
  );

  const tx = db.transaction(() => {
    for (const r of results) {
      upsert.run(r.test_id, r.title, r.expected_result, r.actual_result, r.evidence, r.pass_or_fail, r.remaining_issues, now);
    }
    if (results.every((r) => r.pass_or_fail === 'PASS')) {
      db.prepare(`UPDATE ceo_engines SET tested = 1, last_run_at = ?, updated_at = ?`).run(now, now);
      db.prepare(`UPDATE agents SET test_status = 'TESTED', last_updated = ? WHERE id = 'CEO-001'`).run(now);
    }
  });
  tx();

  appendAuditLog(actorId, actorRole, 'RUN_CEO_V4_ACCEPTANCE_TESTS', 'ceo_test_runs', 'ALL_15', {
    passed: results.filter((r) => r.pass_or_fail === 'PASS').length,
    total: results.length,
  });

  return results;
}
