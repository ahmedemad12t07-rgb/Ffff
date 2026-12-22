import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  Database,
  FlaskConical,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  challengeLearningMind,
  evaluateLearningPromotions,
  fetchLearningMemory,
  fetchLearningMindDetail,
  fetchLearningOverview,
  requeueOutboxEntries,
  resumeLearningCandidate,
  rollbackLearningMind,
  runLearningDriftCheck,
  validateLearningMind,
} from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import type {
  LearningMindDetailResponse,
  LearningMindId,
  LearningOverviewResponse,
  MindLearningMemoryUi,
} from '../types';

const MEMORY_CATEGORIES = [
  'ALL',
  'EPISODIC_DECISION',
  'FAILURE_TAXONOMY',
  'MARKET_REGIME',
  'FEATURE_SIGNAL_PERFORMANCE',
  'CAUSAL_LESSON',
  'COUNTERFACTUAL',
  'STRATEGY_WEIGHT_LINEAGE',
  'GOVERNANCE_SAFETY',
] as const;

function provenanceLabel(prov?: string): { text: string; tone: string } {
  switch (prov) {
    case 'HISTORICAL_REPLAY':
      return { text: 'HISTORICAL_REPLAY (REAL DATA)', tone: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' };
    case 'BLOCK_BOOTSTRAP_MC':
      return { text: 'BLOCK_BOOTSTRAP_MC (DEMO/TRADE DATA)', tone: 'border-amber-500/40 bg-amber-500/10 text-amber-300' };
    case 'SYNTHETIC_SCENARIO':
      return { text: 'SYNTHETIC_SCENARIO', tone: 'border-rose-500/40 bg-rose-500/10 text-rose-300' };
    default:
      return { text: prov || 'PENDING', tone: 'border-[#292E38] bg-[#151922] text-[#9298A5]' };
  }
}

function memoryStatusTone(status?: string): string {
  switch (status) {
    case 'CONFIRMED_LESSON':
      return 'bg-emerald-500/15 text-emerald-300';
    case 'VERIFIED_FACT':
      return 'bg-sky-500/15 text-sky-300';
    case 'OBSERVATION':
      return 'bg-indigo-500/15 text-indigo-300';
    case 'REJECTED_LESSON':
      return 'bg-rose-500/20 text-rose-300';
    case 'OUTDATED_KNOWLEDGE':
      return 'bg-slate-500/20 text-slate-300';
    default:
      return 'bg-amber-500/15 text-amber-300';
  }
}

function driftTone(state: string): string {
  if (state === 'NORMAL') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300';
  if (state === 'DEGRADED' || state === 'VALIDATION_REQUIRED') return 'border-amber-500/40 bg-amber-500/10 text-amber-300';
  return 'border-rose-500/40 bg-rose-500/10 text-rose-300';
}

function lifecycleBadgeTone(lifecycle?: string): string {
  if (lifecycle === 'PAUSED' || lifecycle === 'GOVERNANCE_BLOCKED') {
    return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
  }
  if (lifecycle === 'PENDING_STATISTICAL_VALIDATION' || lifecycle === 'STRESS_PASSED') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
  }
  return 'border-[#292E38] bg-[#08090D] text-[#F4D675]';
}

function statisticalStatusAr(status?: string): string {
  switch (status) {
    case 'VALID':
      return 'صالح إحصائياً (VALID)';
    case 'TIE_OR_ZERO_VARIANCE':
      return 'تعادل أو تباين صفري — غير مؤهل لـ DSR/PBO';
    case 'INSUFFICIENT_SAMPLE':
      return 'عينة غير كافية (<10 مقارنات) — غير مؤهل للتحقق';
    default:
      return 'غير متاح بعد';
  }
}

function calibrationStatusAr(status?: string): string {
  switch (status) {
    case 'CALIBRATED':
      return 'معاير من صفقات مغلقة حقيقية';
    case 'NOT_APPLICABLE':
    case 'NON_PROBABILISTIC_MIND':
      return 'عقل غير احتمالي — Brier/ECE غير منطبق';
    case 'INSUFFICIENT_CALIBRATION_PAIRS':
    case 'INSUFFICIENT_CALIBRATION_SAMPLE':
      return 'بانتظار >=5 صفقات مغلقة مؤهلة للمعايرة';
    default:
      return 'غير متاح';
  }
}

export const LearningIntelligencePage: React.FC<{ userRole: string }> = ({ userRole }) => {
  const [overview, setOverview] = useState<LearningOverviewResponse | null>(null);
  const [selectedMind, setSelectedMind] = useState<LearningMindId>('CEO-001');
  const [detail, setDetail] = useState<LearningMindDetailResponse | null>(null);
  const [memoryRecords, setMemoryRecords] = useState<MindLearningMemoryUi[]>([]);
  const [memoryCategory, setMemoryCategory] = useState<string>('ALL');
  const [rollbackReason, setRollbackReason] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const canGovern = ['SUPER ADMIN', 'CEO', 'RISK OFFICER', 'AUDITOR'].includes(userRole);
  const canValidate = canGovern || userRole === 'ANALYST';

  const loadAll = useCallback(async () => {
    const [ov, det, mem] = await Promise.all([
      fetchLearningOverview(),
      fetchLearningMindDetail(selectedMind),
      fetchLearningMemory({ mindId: selectedMind, category: memoryCategory }),
    ]);
    setOverview(ov);
    setDetail(det);
    setMemoryRecords(mem.records);
  }, [selectedMind, memoryCategory]);

  useEffect(() => {
    loadAll().catch((err) =>
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل بيانات التعلم المؤسسي.' })
    );
  }, [loadAll]);

  useAutonomousSync(loadAll);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    setBanner(null);
    try {
      await fn();
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'فشل تنفيذ الإجراء.' });
    } finally {
      setBusyAction(null);
    }
  };

  const mindSummary = detail?.mind ?? overview?.minds.find((m) => m.mindId === selectedMind) ?? null;
  const activeVer = detail?.mind.activeVersion;
  const shadowVer = detail?.mind.shadowVersion;
  const latestVal = detail?.validationRuns?.[0] ?? mindSummary?.latestValidationRun ?? null;
  const latestCh = detail?.challengerReviews?.[0] ?? mindSummary?.latestChallengerReview ?? null;

  return (
    <div className="space-y-6">
      {/* Header & Aggregate Health */}
      <div className="flex flex-col gap-4 rounded-2xl border border-[#292E38] bg-[#11141B] p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold tracking-wider text-[#F4D675]">
            <Brain className="h-4 w-4 text-[#D4AF37]" />
            <span>SUPREME SIX-MIND INSTITUTIONAL LEARNING</span>
          </div>
          <h1 className="mt-1 text-xl font-bold text-[#F5F5F5]">
            مركز الذكاء والتعلّم المؤسسي للعقول الستة (CEO-001 · MGR-001/002 · EMP-005/006/007)
          </h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            بنية التعلم الحالية: <span className="font-en font-semibold text-[#F4D675]">Bounded Rule-Based / Heuristic Adjustment (NOT Deep Learning)</span> · فصل صارم بين ACTIVE و SHADOW، تحقق إحصائي مستقل (Wilcoxon / BH-FDR / PBO / Brier / ECE)، مراجعة Challenger، وحماية MGR-003/MGR-004.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction('refresh', async () => {})}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F5F5F5] hover:border-[#D4AF37]/50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D4AF37] ${busyAction === 'refresh' ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>

          {canValidate && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                runAction('drift', async () => {
                  const res = await runLearningDriftCheck();
                  setBanner({ kind: 'ok', text: `تم فحص الانجراف لـ ${res.events.length} عقول بنجاح.` });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-2 text-xs font-semibold text-[#F4D675] hover:border-[#D4AF37]"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>فحص الانجراف للجميع</span>
            </button>
          )}

          {canGovern && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                runAction('promote', async () => {
                  const res = await evaluateLearningPromotions();
                  setBanner({
                    kind: 'ok',
                    text: `تقييم الترقيات: فُحص ${res.evaluated} مرشحين، وتمت ترقية ${res.promotedCount}.`,
                  });
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 py-2 text-xs font-bold text-[#08090D] hover:bg-[#F4D675]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>تقييم بوابات الترقية</span>
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
            banner.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
          }`}
        >
          {banner.kind === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Meta-Learning & Persistence Sync KPI Strip */}
      {overview && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">العقول الخاضعة للتعلم</div>
              <div className="mt-1 font-en text-lg font-bold tabular-nums text-[#F4D675]">{overview.allowedMinds.length} / 6</div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">استقرار الإصدارات (Meta)</div>
              <div className="mt-1 font-en text-lg font-bold tabular-nums text-emerald-300">
                {(overview.metaLearning.aggregate.avgVersionStabilityScore * 100).toFixed(1)}%
              </div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">معدل الترقية الكاذبة</div>
              <div className="mt-1 font-en text-lg font-bold tabular-nums text-[#F5F5F5]">
                {(overview.metaLearning.aggregate.avgFalsePromotionRate * 100).toFixed(1)}%
              </div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="text-[11px] text-[#9298A5]">عقول متوقفة / متراجعة</div>
              <div className="mt-1 font-en text-lg font-bold tabular-nums text-amber-300">
                {overview.metaLearning.aggregate.pausedOrRolledBackMinds}
              </div>
            </div>
            <div className="rounded-xl border border-[#292E38] bg-[#11141B] p-4">
              <div className="flex items-center justify-between text-[11px] text-[#9298A5]">
                <span>مصدر الحفظ والمزامنة</span>
                <Database className="h-3.5 w-3.5 text-[#D4AF37]" />
              </div>
              <div className="mt-1 font-en text-sm font-bold text-[#F5F5F5]">
                {overview.syncStatus?.activeSource ?? overview.dataSource ?? overview.activeCache.source}
              </div>
              <div className="text-[10px] tabular-nums text-[#9298A5]">
                الكاش: {overview.activeCache.source} · أخطاء المرآة: {overview.diagnostics.learningMirrorFailures} / {overview.diagnostics.persistentMirrorErrorCount ?? 0}
              </div>
              {overview.diagnostics.recentMirrorErrors && overview.diagnostics.recentMirrorErrors.length > 0 && (
                <div className="mt-1 truncate text-[10px] text-rose-300" title={overview.diagnostics.recentMirrorErrors[0].errorMessage}>
                  آخر خطأ: [{overview.diagnostics.recentMirrorErrors[0].source}] {overview.diagnostics.recentMirrorErrors[0].errorMessage}
                </div>
              )}
            </div>
          </div>

          {overview.syncStatus && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#292E38] bg-[#11141B] px-4 py-2.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-3 text-[#9298A5]">
                <span>
                  حالة Outbox:{' '}
                  <span className="font-en font-semibold tabular-nums text-[#F5F5F5]">
                    P:{overview.syncStatus.outboxStats.pending} · PRC:{overview.syncStatus.outboxStats.processing ?? 0} · R:{overview.syncStatus.outboxStats.retrying ?? 0} · OK:{overview.syncStatus.outboxStats.processed} · F:{overview.syncStatus.outboxStats.failed} · DL:{overview.syncStatus.outboxStats.deadLetter ?? 0}
                  </span>
                </span>
                {overview.syncStatus.outboxStats.oldestPendingAgeSec != null && overview.syncStatus.outboxStats.oldestPendingAgeSec > 0 && (
                  <span className="text-amber-300">
                    أقدم PENDING: <span className="font-en tabular-nums">{overview.syncStatus.outboxStats.oldestPendingAgeSec}s</span>
                  </span>
                )}
                {overview.syncStatus.outboxStats.successRatePct != null && (
                  <span className="text-emerald-300">
                    نسبة النجاح: <span className="font-en tabular-nums">{overview.syncStatus.outboxStats.successRatePct}%</span>
                  </span>
                )}
                <span>
                  مقارنات غير محسومة:{' '}
                  <span className="font-en font-semibold tabular-nums text-amber-300">
                    {overview.syncStatus.unresolvedComparisonsCount}
                  </span>
                </span>
              </div>
              <div className="flex items-center gap-3">
                {canGovern && (overview.syncStatus.outboxStats.failed > 0 || (overview.syncStatus.outboxStats.deadLetter ?? 0) > 0) && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      runAction('requeue', async () => {
                        const res = await requeueOutboxEntries();
                        setBanner({ kind: 'ok', text: `تم إعادة إدراج ${res.requeuedCount} رسالة فاشلة إلى الصف بنجاح.` });
                      })
                    }
                    className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold text-amber-300 hover:bg-amber-500/20"
                  >
                    إعادة محاولة الرسائل الفاشلة (Requeue)
                  </button>
                )}
                <div className="font-en tabular-nums text-[#9298A5]">
                  LAST SYNC: <span className="text-[#F4D675]">{overview.syncStatus.lastSyncedAt ? new Date(overview.syncStatus.lastSyncedAt).toLocaleString() : 'LOCAL_PRIMARY_NO_PG_SYNC_YET'}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Six-Mind Selector Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {(overview?.minds ?? []).map((m) => {
          const isSelected = m.mindId === selectedMind;
          return (
            <button
              key={m.mindId}
              type="button"
              onClick={() => setSelectedMind(m.mindId)}
              className={`rounded-xl border p-4 text-right transition-colors ${
                isSelected
                  ? 'border-[#D4AF37] bg-[#151922]'
                  : 'border-[#292E38] bg-[#11141B] hover:border-[#D4AF37]/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-en text-sm font-bold text-[#F4D675]">{m.mindId}</span>
                <div className="flex items-center gap-1.5">
                  {m.profile?.zeroExecutionAuthority && (
                    <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                      ZERO LIVE EXEC
                    </span>
                  )}
                  <span className={`rounded border px-1.5 py-0.5 font-en text-[10px] font-bold ${driftTone(m.driftState)}`}>
                    {m.driftState}
                  </span>
                </div>
              </div>
              <div className="mt-1 text-xs font-semibold text-[#F5F5F5]">{m.titleAr}</div>
              <div className="mt-2 flex flex-wrap items-center gap-2 font-en text-[11px]">
                <span className="rounded bg-[#08090D] px-2 py-0.5 text-emerald-300">
                  ACTIVE v{m.activeVersion.versionNumber}
                </span>
                {m.historicalUnverifiedPromotion && (
                  <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                    HISTORICAL_UNVERIFIED_PROMOTION
                  </span>
                )}
                {m.shadowVersion ? (
                  <span className={`rounded border px-2 py-0.5 ${lifecycleBadgeTone(m.shadowVersion.lifecycleState)}`}>
                    SHADOW v{m.shadowVersion.versionNumber} ({m.shadowVersion.lifecycleState})
                  </span>
                ) : (
                  <span className="rounded bg-[#08090D] px-2 py-0.5 text-[#9298A5]">NO CANDIDATE</span>
                )}
                {m.shadowDirectionDivergenceCount === 0 && (
                  <span className="rounded bg-[#08090D] px-1.5 py-0.5 text-[10px] text-[#9298A5]">
                    NO_DIR_DIVERGENCE
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] tabular-nums text-[#9298A5]">
                <span>أدلة المرشح الحالي: {m.candidateShadowEvaluationsCount}/15 · مقارنات: {m.candidateShadowComparisonsCount}/10</span>
                <span>الإجمالي التراكمي: {m.lifetimeEvaluationsCount} · {m.rewardConfigVersion ?? 'REWARD_V3'}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 font-en text-[10px] text-[#9298A5]">
                <span>
                  DRIFT_CAUSE: <span className="text-[#F4D675]">{m.driftCause ?? 'NOMINAL'}</span>
                </span>
                {m.stressEvidenceTier && m.stressEvidenceTier !== 'NONE' && (
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                      m.stressEvidenceTier === 'REAL_HISTORICAL_PRESENT'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : m.stressEvidenceTier === 'BOOTSTRAP_ONLY'
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                          : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    }`}
                  >
                    {m.stressEvidenceTier}
                  </span>
                )}
                {m.stressProvenanceSummary && (
                  <span>
                    SYN:{m.stressProvenanceSummary.synthetic} / HIST:{m.stressProvenanceSummary.historical} / MC:{m.stressProvenanceSummary.bootstrapMc}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Detailed Mind Inspector */}
      {mindSummary && detail && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          {/* Left 2 cols: Statistical Validation, Challenger & Weights */}
          <div className="space-y-6 xl:col-span-2">
            {/* Specialized Learning Profile + Governance Actions */}
            <div className="rounded-2xl border border-[#292E38] bg-[#11141B] p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-[#D4AF37]">الملف التعليمي المتخصص — {selectedMind}</div>
                  <div className="mt-1 font-en text-sm font-bold text-[#F5F5F5]">{detail.profile.algorithmName}</div>
                  <p className="mt-1 text-xs text-[#9298A5]">{detail.profile.objective}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canGovern && shadowVer && (shadowVer.lifecycleState === 'PAUSED' || shadowVer.lifecycleState === 'GOVERNANCE_BLOCKED' || mindSummary.candidateAcceptingEvidence === false) && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        runAction('resume', async () => {
                          const res = await resumeLearningCandidate(selectedMind, 'استئناف حوكمي يدوي من لوحة التعلم');
                          setBanner({
                            kind: res.resumed ? 'ok' : 'err',
                            text: res.resumed
                              ? `تم استئناف المرشح لـ ${selectedMind} بنجاح.`
                              : `تعذر استئناف المرشح: ${res.reason}`,
                          });
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>استئناف التقييم</span>
                    </button>
                  )}
                  {canValidate && shadowVer && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        runAction('validate', async () => {
                          const res = await validateLearningMind(selectedMind, shadowVer.id);
                          setBanner({
                            kind: res.validationRun.passed ? 'ok' : 'err',
                            text: `التحقق الإحصائي للمرشح v${shadowVer.versionNumber}: ${res.validationRun.passed ? 'PASSED' : 'FAILED'} (p=${res.validationRun.pValue}, q=${res.validationRun.fdrQValue})`,
                          });
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
                    >
                      <FlaskConical className="h-3.5 w-3.5" />
                      <span>تشغيل التحقق والضغط</span>
                    </button>
                  )}
                  {canGovern && shadowVer && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        runAction('challenge', async () => {
                          const res = await challengeLearningMind(selectedMind, shadowVer.id);
                          setBanner({
                            kind: res.challengerReview.verdict === 'PASSED' ? 'ok' : 'err',
                            text: `مراجعة Challenger المستقلة: ${res.challengerReview.verdict}`,
                          });
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3 py-1.5 text-xs font-semibold text-[#F5F5F5]"
                    >
                      <ShieldCheck className="h-3.5 w-3.5 text-[#D4AF37]" />
                      <span>مراجعة Challenger</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Validation & Challenger Metrics */}
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F4D675]">بوابة التحقق الإحصائي</span>
                    <span
                      className={`rounded px-2 py-0.5 font-en text-[10px] font-bold ${
                        latestVal
                          ? latestVal.passed
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                          : 'bg-[#151922] text-[#9298A5]'
                      }`}
                    >
                      {latestVal
                        ? latestVal.passed
                          ? 'VALIDATED'
                          : mindSummary.statisticalStatus && mindSummary.statisticalStatus !== 'VALID'
                            ? mindSummary.statisticalStatus
                            : 'FAILED'
                        : 'PENDING'}
                    </span>
                  </div>
                  {latestVal ? (
                    <div className="mt-3 space-y-2">
                      <div className="grid grid-cols-2 gap-2 font-en text-[11px] tabular-nums sm:grid-cols-3">
                        <div>
                          <span className="text-[#9298A5]">p / q:</span>{' '}
                          <span className="text-[#F5F5F5]">{latestVal.pValue ?? 'غير متاح'} / {latestVal.fdrQValue ?? 'غير متاح'}</span>
                        </div>
                        <div>
                          <span className="text-[#9298A5]">95% CI:</span>{' '}
                          <span className="text-[#F5F5F5]">[{latestVal.ciLow ?? '—'}, {latestVal.ciHigh ?? '—'}]</span>
                        </div>
                        <div>
                          <span className="text-[#9298A5]">DSR / PBO:</span>{' '}
                          <span className={latestVal.dsr === null || latestVal.pbo === null ? 'text-amber-300' : 'text-[#F5F5F5]'}>
                            {latestVal.dsr !== null && latestVal.pbo !== null
                              ? `${latestVal.dsr} / ${latestVal.pbo}`
                              : 'غير متاح'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#9298A5]">Brier / ECE:</span>{' '}
                          <span className={latestVal.brierScore === null ? 'text-amber-300' : 'text-[#F5F5F5]'}>
                            {latestVal.brierScore !== null && latestVal.ece !== null
                              ? `${latestVal.brierScore} / ${latestVal.ece}`
                              : 'غير متاح'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#9298A5]">Cost 2x:</span>{' '}
                          <span className={latestVal.costStressPassed ? 'text-emerald-300' : 'text-rose-300'}>
                            {latestVal.costStressPassed ? 'PASS' : 'FAIL'}
                          </span>
                        </div>
                        <div className="truncate" title={latestVal.reproducibilityHash}>
                          <span className="text-[#9298A5]">Hash:</span>{' '}
                          <span className="text-[#F4D675]">{latestVal.reproducibilityHash.slice(0, 10)}…</span>
                        </div>
                      </div>
                      <div className="text-[10px] text-[#9298A5]">
                        الحالة الإحصائية: <span className="text-[#F5F5F5]">{statisticalStatusAr(mindSummary.statisticalStatus)}</span> · المعايرة: <span className="text-[#F5F5F5]">{calibrationStatusAr(mindSummary.calibrationStatus)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-3 text-xs text-[#9298A5]">
                      لم يُجرَ فحص تحقق إحصائي للمرشح بعد — لذلك تظل قيم <span className="font-en text-[#F4D675]">DSR / PBO / Brier / ECE</span> غير متاحة، وتُحجب الترقية حتى اكتمال الأدلة واجتياز التحقق و<span className="font-en">Challenger</span>.
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F4D675]">مراجعة Challenger المستقلة</span>
                    <span
                      className={`rounded px-2 py-0.5 font-en text-[10px] font-bold ${
                        latestCh?.verdict === 'PASSED'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : latestCh?.verdict === 'REJECTED'
                            ? 'bg-rose-500/15 text-rose-300'
                            : 'bg-[#151922] text-[#9298A5]'
                      }`}
                    >
                      {latestCh?.verdict ?? 'PENDING'}
                    </span>
                  </div>
                  {latestCh ? (
                    <div className="mt-3 space-y-1.5 font-en text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-[#9298A5]">Concentration / Weight Cliff:</span>
                        <span className="text-[#F5F5F5]">
                          {(latestCh.concentrationScore * 100).toFixed(1)}% / {latestCh.singleWeightSensitivity}x
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#9298A5]">Cost Collapse / Temporal Shift:</span>
                        <span className="text-[#F5F5F5]">
                          {latestCh.costCollapseFlag ? 'YES' : 'NO'} / {latestCh.temporalInstabilityScore}
                        </span>
                      </div>
                      {latestCh.riskFlags.length > 0 && (
                        <div className="text-[10px] text-rose-300">Flags: {latestCh.riskFlags.join(' · ')}</div>
                      )}
                    </div>
                  ) : (
                    <div className="mt-3 text-xs text-[#9298A5]">لم تُجرَ مراجعة Challenger للمرشح بعد.</div>
                  )}
                </div>
              </div>
            </div>

            {/* Active vs Shadow Weights Table */}
            <div className="rounded-2xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="text-sm font-bold text-[#F5F5F5]">الأوزان المعتمدة مقابل أوزان الظل ومستهلكوها</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="border-b border-[#292E38] text-[11px] text-[#9298A5]">
                      <th className="py-2 pr-2">المعامل</th>
                      <th className="py-2">ACTIVE (v{activeVer?.versionNumber ?? 1})</th>
                      <th className="py-2">SHADOW {shadowVer ? `(v${shadowVer.versionNumber})` : '—'}</th>
                      <th className="py-2">النطاق والخطوة</th>
                      <th className="py-2">المستهلك التشغيلي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]/60">
                    {Object.entries(detail.weightDefinitions).map(([k, def]) => {
                      const actVal = activeVer?.weights?.[k] ?? def.defaultValue;
                      const shVal = shadowVer?.weights?.[k];
                      return (
                        <tr key={k} className="hover:bg-[#151922]/60">
                          <td className="py-2.5 pr-2">
                            <div className="font-en font-semibold text-[#F4D675]">{k}</div>
                            <div className="text-[10px] text-[#9298A5]">{def.rationale}</div>
                          </td>
                          <td className="py-2.5 font-en font-bold text-emerald-300">{actVal}</td>
                          <td className="py-2.5 font-en font-bold text-amber-300">
                            {shVal !== undefined ? shVal : '—'}
                          </td>
                          <td className="py-2.5 font-en text-[11px] text-[#9298A5]">
                            [{def.bounds.min}, {def.bounds.max}] ±{def.bounds.stepLimit}
                          </td>
                          <td className="py-2.5 font-en text-[11px] text-[#F5F5F5]">{def.consumer}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Stress Replay History with Honest Provenance */}
            <div className="rounded-2xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="text-sm font-bold text-[#F5F5F5]">سجل اختبارات الضغط وإفصاح مصدر البيانات (Provenance)</h2>
              <div className="mt-3 space-y-2">
                {detail.stressSimulations.length === 0 ? (
                  <div className="text-xs text-[#9298A5]">لا توجد اختبارات ضغط مسجلة لهذا العقل بعد.</div>
                ) : (
                  detail.stressSimulations.slice(0, 8).map((sim) => {
                    const prov = provenanceLabel(sim.provenance);
                    return (
                      <div
                        key={sim.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs"
                      >
                        <div>
                          <span className="font-en font-bold text-[#F5F5F5]">{sim.scenarioCode}</span>
                          <span className="mx-2 text-[#9298A5]">·</span>
                          <span className="text-[#9298A5]">{sim.scenarioLabel}</span>
                        </div>
                        <div className="flex items-center gap-2 font-en text-[11px]">
                          <span className={`rounded border px-2 py-0.5 font-bold ${prov.tone}`}>{prov.text}</span>
                          <span className="text-[#9298A5]">DD {sim.worstDrawdownPct}%</span>
                          <span className={sim.passed ? 'font-bold text-emerald-300' : 'font-bold text-rose-300'}>
                            {sim.passed ? 'PASS' : 'FAIL'}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Right col: Governance Rollback, Drift Monitor, 8-Category Institutional Memory */}
          <div className="space-y-6">
            {canGovern && (
              <div className="rounded-2xl border border-[#292E38] bg-[#11141B] p-5">
                <div className="flex items-center gap-2 text-xs font-bold text-rose-300">
                  <ShieldAlert className="h-4 w-4" />
                  <span>التراجع السيادي (Governance Rollback)</span>
                </div>
                <p className="mt-1 text-[11px] text-[#9298A5]">
                  يستعيد الإصدار السابق الآمن فوراً مع توثيق السبب في سجل التدقيق (محمي ضد النزول أدنى v1).
                </p>
                <input
                  type="text"
                  value={rollbackReason}
                  onChange={(e) => setRollbackReason(e.target.value)}
                  placeholder="سبب التراجع الإلزامي للتدقيق..."
                  className="mt-3 w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5] placeholder:text-[#9298A5]"
                />
                <button
                  type="button"
                  disabled={busyAction !== null || !rollbackReason.trim()}
                  onClick={() =>
                    runAction('rollback', async () => {
                      const res = await rollbackLearningMind(selectedMind, rollbackReason.trim());
                      setRollbackReason('');
                      setBanner({
                        kind: res.rolledBack ? 'ok' : 'err',
                        text: res.rolledBack ? `تم تنفيذ التراجع بنجاح لـ ${selectedMind}.` : res.reasons.join(' | '),
                      });
                    })
                  }
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-bold text-rose-200 disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>تنفيذ التراجع الفوري</span>
                </button>
              </div>
            )}

            {/* Drift Events */}
            <div className="rounded-2xl border border-[#292E38] bg-[#11141B] p-5">
              <h2 className="text-sm font-bold text-[#F5F5F5]">مراقبة الانجراف وجودة البيانات</h2>
              <div className="mt-3 space-y-2">
                {detail.driftEvents.length === 0 ? (
                  <div className="text-xs text-[#9298A5]">لا توجد أحداث انجراف مسجلة بعد — الحالة المستقرة الافتراضية.</div>
                ) : (
                  detail.driftEvents.slice(0, 5).map((ev) => (
                    <div key={ev.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className={`rounded border px-2 py-0.5 font-en text-[10px] font-bold ${driftTone(ev.driftState)}`}>
                          {ev.driftState}
                        </span>
                        <span className="font-en text-[10px] text-[#9298A5]">{ev.actionTaken}</span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-1 font-en text-[11px] text-[#9298A5]">
                        <span>PSI: {ev.psiScore ?? '—'}</span>
                        <span>KS: {ev.ksStat ?? '—'}</span>
                        <span>Reward Z: {ev.rewardDriftZ ?? '—'}</span>
                        <span>Cal Decay: {ev.calibrationDecay ?? '—'}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* 8-Category Institutional Memory Explorer */}
            <div className="rounded-2xl border border-[#292E38] bg-[#11141B] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[#F5F5F5]">الذاكرة المؤسسية (8 فئات · 6 حالات أدلة)</h2>
                  <div className="mt-0.5 font-en text-[10px] tabular-nums text-[#9298A5]">
                    CONF:{mindSummary.memorySummary.confirmedCount} · FACT:{mindSummary.memorySummary.verifiedFactCount ?? 0} · OBS:{mindSummary.memorySummary.observationCount ?? 0} · HYP:{mindSummary.memorySummary.hypothesisCount} · REJ:{mindSummary.memorySummary.rejectedCount ?? 0} · OUT:{mindSummary.memorySummary.outdatedCount ?? 0} · RETR:{mindSummary.memorySummary.totalRetrievals ?? 0} · USED:{mindSummary.memorySummary.decisionUsageCount ?? 0}
                  </div>
                </div>
                <select
                  value={memoryCategory}
                  onChange={(e) => setMemoryCategory(e.target.value)}
                  className="rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-1 font-en text-[11px] text-[#F4D675]"
                >
                  {MEMORY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="mt-3 max-h-[380px] space-y-2 overflow-y-auto">
                {memoryRecords.length === 0 ? (
                  <div className="text-xs text-[#9298A5]">لا توجد دروس محفوظة ضمن هذا التصنيف بعد.</div>
                ) : (
                  memoryRecords.slice(0, 20).map((rec) => (
                    <div key={rec.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-en text-[10px] font-bold text-[#D4AF37]">
                          {rec.memoryCategory || rec.memoryType}
                        </span>
                        <div className="flex items-center gap-1 font-en text-[10px]">
                          <span className={`rounded px-1.5 py-0.5 font-bold ${memoryStatusTone(rec.evidenceStatus)}`}>
                            {rec.evidenceStatus || 'HYPOTHESIS'}
                          </span>
                          {rec.conflictFlag && <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-300">CONFLICT</span>}
                          {rec.staleFlag && <span className="rounded bg-slate-500/20 px-1.5 py-0.5 text-slate-300">STALE</span>}
                        </div>
                      </div>
                      <div className="mt-1 font-semibold text-[#F5F5F5]">
                        {String(rec.memoryValue?.title ?? rec.memoryKey)}
                      </div>
                      <div className="mt-1 text-[11px] text-[#9298A5]">
                        {String(rec.memoryValue?.summary ?? '')}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
