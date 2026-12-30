import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { Pool } from 'pg';
import { db } from '../db.ts';

const PG_TRANSIENT_CONNECTION_RE =
  /Connection terminated|connection timeout|timeout expired|57P01|ECONNRESET|ETIMEDOUT|ECONNREFUSED|terminating connection/i;

async function runPgClientTransaction<T>(
  pool: Pool,
  fn: (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }> }) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let released = false;
  let destroyConn = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (PG_TRANSIENT_CONNECTION_RE.test(msg)) {
      destroyConn = true;
    }
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    if (!released) {
      released = true;
      try {
        (client as { release: (err?: Error | boolean) => void }).release(destroyConn ? true : undefined);
      } catch {
        // ignore double-release or dead client cleanup
      }
    }
  }
}

export const ALLOWED_LEARNING_MINDS = [
  'CEO-001',
  'MGR-001',
  'MGR-002',
  'EMP-005',
  'EMP-006',
  'EMP-007',
] as const;

export type LearningMindId = (typeof ALLOWED_LEARNING_MINDS)[number];

export type MindWeightVersionStatus =
  | 'SHADOW'
  | 'STRESS_PASSED'
  | 'ACTIVE'
  | 'ARCHIVED'
  | 'ROLLED_BACK'
  | 'REJECTED';

export type MindLifecycleState =
  | 'SHADOW'
  | 'PENDING_STATISTICAL_VALIDATION'
  | 'PENDING_CHALLENGER_REVIEW'
  | 'PENDING_GOVERNANCE_APPROVAL'
  | 'ELIGIBLE_FOR_PROMOTION'
  | 'PROMOTED'
  | 'ACTIVE'
  | 'PAUSED'
  | 'GOVERNANCE_BLOCKED'
  | 'ARCHIVED'
  | 'ROLLED_BACK'
  | 'REJECTED';

export type MindDriftState =
  | 'NORMAL'
  | 'DEGRADED'
  | 'DEGRADED_PAUSE_LEARNING'
  | 'VALIDATION_REQUIRED'
  | 'AUTO_ROLLBACK'
  | 'GOVERNANCE_BLOCKED';

export type MindOutcomeClassification =
  | 'GOOD_DECISION_WIN'
  | 'GOOD_DECISION_UNLUCKY_LOSS'
  | 'BAD_DECISION_LUCKY_WIN'
  | 'BAD_DECISION_LOSS'
  | 'MISSED_OPPORTUNITY'
  | 'CORRECT_WAIT'
  | 'UNJUSTIFIED_WAIT'
  | 'UNRESOLVED'
  | 'INSUFFICIENT_EVIDENCE';

export type MindMemoryCategory =
  | 'EPISODIC_DECISION'
  | 'FAILURE_TAXONOMY'
  | 'MARKET_REGIME'
  | 'FEATURE_SIGNAL_PERFORMANCE'
  | 'CAUSAL_LESSON'
  | 'COUNTERFACTUAL'
  | 'STRATEGY_WEIGHT_LINEAGE'
  | 'GOVERNANCE_SAFETY';

export type MindMemoryEvidenceStatus =
  | 'HYPOTHESIS'
  | 'OBSERVATION'
  | 'VERIFIED_FACT'
  | 'CONFIRMED_LESSON'
  | 'REJECTED_LESSON'
  | 'OUTDATED_KNOWLEDGE';

export const ALL_MEMORY_EVIDENCE_STATUSES: readonly MindMemoryEvidenceStatus[] = [
  'HYPOTHESIS',
  'OBSERVATION',
  'VERIFIED_FACT',
  'CONFIRMED_LESSON',
  'REJECTED_LESSON',
  'OUTDATED_KNOWLEDGE',
] as const;

export function isValidMemoryEvidenceStatus(value: unknown): value is MindMemoryEvidenceStatus {
  return typeof value === 'string' && (ALL_MEMORY_EVIDENCE_STATUSES as readonly string[]).includes(value);
}

export type MindStressProvenance =
  | 'HISTORICAL_REPLAY'
  | 'BLOCK_BOOTSTRAP_MC'
  | 'SYNTHETIC_SCENARIO';

export type MindRewardSourceType =
  | 'CLOSED_TRADE'
  | 'COUNTERFACTUAL_WAIT'
  | 'BACKTEST_CHECK';

export type MindEvaluationMode = 'SHADOW' | 'ACTIVE';

export type MindEvidenceProvenance =
  | 'REAL_HISTORICAL_VERIFIED'
  | 'LIVE_MARKET_VERIFIED'
  | 'SYNTHETIC'
  | 'UNKNOWN'
  | 'INSUFFICIENT_EVIDENCE';

export const ALL_EVIDENCE_PROVENANCES: readonly MindEvidenceProvenance[] = [
  'REAL_HISTORICAL_VERIFIED',
  'LIVE_MARKET_VERIFIED',
  'SYNTHETIC',
  'UNKNOWN',
  'INSUFFICIENT_EVIDENCE',
] as const;

export const VERIFIED_REAL_PROVENANCES: readonly MindEvidenceProvenance[] = [
  'REAL_HISTORICAL_VERIFIED',
  'LIVE_MARKET_VERIFIED',
] as const;

export type LegacyEvidenceClassification =
  | 'VERIFIED_REAL'
  | 'SYNTHETIC'
  | 'UNKNOWN'
  | 'INSUFFICIENT_EVIDENCE';

export type EvidenceGateStage =
  | 'REWARD'
  | 'SHADOW_COMPARE'
  | 'STATISTICAL_VALIDATION'
  | 'CHALLENGER'
  | 'DRIFT'
  | 'META'
  | 'STRESS_SAFETY_TEST'
  | 'PROMOTION';

export interface EvidenceMetadata {
  evidenceProvenance: MindEvidenceProvenance;
  datasetId: string | null;
  candleSource: string | null;
  evaluationHorizon?: string | null;
  evaluatedAt: string | null;
  evidenceHash: string | null;
}

export interface EvidenceGateDecision {
  allowed: boolean;
  provenance: MindEvidenceProvenance;
  status:
    | 'ALLOWED'
    | 'EXCLUDED_SYNTHETIC'
    | 'EXCLUDED_UNKNOWN'
    | 'INSUFFICIENT_EVIDENCE'
    | 'INVALID_PROVENANCE_METADATA';
  reason: string;
}

export function isValidEvidenceProvenance(value: unknown): value is MindEvidenceProvenance {
  return typeof value === 'string' && (ALL_EVIDENCE_PROVENANCES as readonly string[]).includes(value);
}

export function isVerifiedRealProvenance(value: unknown): boolean {
  return value === 'REAL_HISTORICAL_VERIFIED' || value === 'LIVE_MARKET_VERIFIED';
}

export function isSyntheticOrDemoSourceName(source?: string | null): boolean {
  const s = String(source || '').trim().toUpperCase();
  if (!s) return false;
  return (
    s.includes('DEMO') ||
    s.includes('SYNTHETIC') ||
    s.includes('UNIT_TEST') ||
    s.includes('TEST_FIXTURE') ||
    s.includes('FIXTURE') ||
    s.includes('MOCK') ||
    s.includes('FAKE') ||
    s.includes('SIMULATED_DEMO') ||
    s === 'SYN'
  );
}

export function isVerifiedRealMarketSourceName(source?: string | null): boolean {
  const s = String(source || '').trim();
  if (!s) return false;
  if (isSyntheticOrDemoSourceName(s)) return false;
  const u = s.toUpperCase();
  return (
    u.includes('DERIV') ||
    u.includes('FRXXAUUSD') ||
    u.includes('MT5_LIVE') ||
    u.includes('XAUUSD_SPOT') ||
    u.includes('CSV_HISTORICAL_ARCHIVE') ||
    u.includes('CSV_SPOT') ||
    u.includes('DUKASCOPY') ||
    u.includes('YAHOO') ||
    u.includes('BIQUOTE') ||
    u.includes('OANDA') ||
    u.includes('TWELVE') ||
    u.includes('ALPHA_VANTAGE')
  );
}

export function computeEvidenceHash(payload: Record<string, unknown>): string {
  const sortedKeys = Object.keys(payload).sort();
  const normalized: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    normalized[k] = payload[k] === undefined ? null : payload[k];
  }
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function validateOhlcBarIntegrity(
  bars: Array<{ open: number; high: number; low: number; close: number; ts?: number }>
): { valid: boolean; invalidCount: number; reasons: string[] } {
  if (!Array.isArray(bars) || bars.length === 0) {
    return { valid: false, invalidCount: 0, reasons: ['EMPTY_BARS'] };
  }
  let invalidCount = 0;
  const reasons = new Set<string>();
  let prevTs = -Infinity;
  for (const b of bars) {
    const okNums =
      Number.isFinite(b.open) &&
      Number.isFinite(b.high) &&
      Number.isFinite(b.low) &&
      Number.isFinite(b.close) &&
      b.open > 0 &&
      b.high > 0 &&
      b.low > 0 &&
      b.close > 0;
    if (!okNums) {
      invalidCount += 1;
      reasons.add('NON_FINITE_OR_NON_POSITIVE_OHLC');
      continue;
    }
    if (b.high < Math.max(b.open, b.close, b.low) || b.low > Math.min(b.open, b.close, b.high)) {
      invalidCount += 1;
      reasons.add('OHLC_BOUNDS_VIOLATION');
    }
    if (typeof b.ts === 'number') {
      if (!Number.isFinite(b.ts) || b.ts <= 0) {
        invalidCount += 1;
        reasons.add('INVALID_TIMESTAMP');
      } else if (b.ts < prevTs) {
        invalidCount += 1;
        reasons.add('NON_MONOTONIC_TIMESTAMP');
      } else {
        prevTs = b.ts;
      }
    }
  }
  return { valid: invalidCount === 0, invalidCount, reasons: Array.from(reasons) };
}

export function classifyEvidenceProvenance(params: {
  claimedProvenance?: unknown;
  candleSource?: string | null;
  priceSource?: string | null;
  datasetId?: string | null;
  isDemo?: boolean | number | null;
  isSynthetic?: boolean | null;
  ohlcValid?: boolean | null;
  noLookahead?: boolean | null;
  horizonComplete?: boolean | null;
  cycleIntegrityValid?: boolean | null;
}): { provenance: MindEvidenceProvenance; reasons: string[] } {
  const reasons: string[] = [];
  const source = params.candleSource || params.priceSource || null;
  if (
    params.isDemo === true ||
    Number(params.isDemo) === 1 ||
    params.isSynthetic === true ||
    isSyntheticOrDemoSourceName(source) ||
    params.claimedProvenance === 'SYNTHETIC' ||
    params.claimedProvenance === 'SYNTHETIC_SCENARIO' ||
    params.claimedProvenance === 'BLOCK_BOOTSTRAP_MC'
  ) {
    reasons.push('SYNTHETIC_OR_DEMO_SOURCE');
    return { provenance: 'SYNTHETIC', reasons };
  }

  if (params.horizonComplete === false) {
    reasons.push('INCOMPLETE_HORIZON');
    return { provenance: 'INSUFFICIENT_EVIDENCE', reasons };
  }

  const claimed = isValidEvidenceProvenance(params.claimedProvenance)
    ? params.claimedProvenance
    : params.claimedProvenance === 'HISTORICAL_REPLAY'
      ? 'REAL_HISTORICAL_VERIFIED'
      : 'UNKNOWN';

  if (claimed === 'INSUFFICIENT_EVIDENCE') {
    reasons.push('EXPLICIT_INSUFFICIENT_EVIDENCE');
    return { provenance: 'INSUFFICIENT_EVIDENCE', reasons };
  }

  if (claimed === 'REAL_HISTORICAL_VERIFIED') {
    if (!isVerifiedRealMarketSourceName(source)) reasons.push('UNVERIFIED_OR_MISSING_HISTORICAL_SOURCE');
    if (!params.datasetId || !String(params.datasetId).trim()) reasons.push('MISSING_DATASET_ID');
    if (params.ohlcValid !== true) reasons.push('OHLC_NOT_VERIFIED');
    if (params.noLookahead !== true) reasons.push('NO_LOOKAHEAD_NOT_VERIFIED');
    if (params.horizonComplete !== true) reasons.push('HORIZON_NOT_VERIFIED');
    if (reasons.length === 0) return { provenance: 'REAL_HISTORICAL_VERIFIED', reasons: [] };
    return { provenance: 'UNKNOWN', reasons };
  }

  if (claimed === 'LIVE_MARKET_VERIFIED') {
    if (!isVerifiedRealMarketSourceName(source)) reasons.push('UNVERIFIED_OR_MISSING_LIVE_SOURCE');
    if (params.cycleIntegrityValid !== true) reasons.push('CYCLE_INTEGRITY_NOT_VERIFIED');
    if (reasons.length === 0) return { provenance: 'LIVE_MARKET_VERIFIED', reasons: [] };
    return { provenance: 'UNKNOWN', reasons };
  }

  reasons.push('MISSING_OR_UNVERIFIED_PROVENANCE');
  return { provenance: 'UNKNOWN', reasons };
}

export function evaluateEvidenceGate(params: {
  stage: EvidenceGateStage;
  evidenceProvenance?: unknown;
  datasetId?: string | null;
  candleSource?: string | null;
  evidenceHash?: string | null;
  requireMetadataForVerified?: boolean;
}): EvidenceGateDecision {
  const prov: MindEvidenceProvenance = isValidEvidenceProvenance(params.evidenceProvenance)
    ? params.evidenceProvenance
    : 'UNKNOWN';

  if (params.stage === 'STRESS_SAFETY_TEST') {
    return {
      allowed: true,
      provenance: prov,
      status: 'ALLOWED',
      reason: prov === 'SYNTHETIC' ? 'SYNTHETIC_ALLOWED_FOR_STRESS_SAFETY_ONLY' : 'ALLOWED_FOR_STRESS_SAFETY',
    };
  }

  if (prov === 'SYNTHETIC') {
    return {
      allowed: false,
      provenance: 'SYNTHETIC',
      status: 'EXCLUDED_SYNTHETIC',
      reason: `PROVENANCE_BLOCKED_SYNTHETIC_AT_${params.stage}: البيانات الاصطناعية ممنوعة من إثبات الأداء أو الترقية.`,
    };
  }
  if (prov === 'UNKNOWN') {
    return {
      allowed: false,
      provenance: 'UNKNOWN',
      status: 'EXCLUDED_UNKNOWN',
      reason: `PROVENANCE_BLOCKED_UNKNOWN_AT_${params.stage}: السجل غير الموثق المصدر ممنوع من التقييم أو الترقية.`,
    };
  }
  if (prov === 'INSUFFICIENT_EVIDENCE') {
    return {
      allowed: false,
      provenance: 'INSUFFICIENT_EVIDENCE',
      status: 'INSUFFICIENT_EVIDENCE',
      reason: `INSUFFICIENT_EVIDENCE_AT_${params.stage}: لا تتحول الأدلة غير المكتملة إلى نجاح أو فشل إحصائي.`,
    };
  }

  const requireMeta = params.requireMetadataForVerified !== false;
  if (requireMeta && (!params.candleSource || !isVerifiedRealMarketSourceName(params.candleSource))) {
    return {
      allowed: false,
      provenance: 'UNKNOWN',
      status: 'INVALID_PROVENANCE_METADATA',
      reason: `MISSING_OR_UNVERIFIED_CANDLE_SOURCE_AT_${params.stage}: مصدر الشموع/الأسعار غير موثق.`,
    };
  }
  if (requireMeta && (!params.datasetId || !String(params.datasetId).trim())) {
    return {
      allowed: false,
      provenance: 'UNKNOWN',
      status: 'INVALID_PROVENANCE_METADATA',
      reason: `MISSING_DATASET_ID_AT_${params.stage}: مرجع مجموعة البيانات (datasetId) مفقود.`,
    };
  }
  if (requireMeta && (!params.evidenceHash || !String(params.evidenceHash).trim())) {
    return {
      allowed: false,
      provenance: 'UNKNOWN',
      status: 'INVALID_PROVENANCE_METADATA',
      reason: `MISSING_EVIDENCE_HASH_AT_${params.stage}: بصمة الأدلة (evidenceHash) مفقودة.`,
    };
  }

  return {
    allowed: true,
    provenance: prov,
    status: 'ALLOWED',
    reason: 'VERIFIED_REAL_EVIDENCE_ALLOWED',
  };
}

export function classifyLegacyRecordProvenance(record: {
  evidenceProvenance?: unknown;
  provenance?: unknown;
  candleSource?: string | null;
  datasetId?: string | null;
  evidenceHash?: string | null;
  outcomeClassification?: string | null;
  details?: Record<string, unknown> | null;
}): LegacyEvidenceClassification {
  const ep = record.evidenceProvenance;
  const legacyProv = String(record.provenance || '').toUpperCase();
  const outcome = String(record.outcomeClassification || '').toUpperCase();

  if (outcome === 'UNRESOLVED' || outcome === 'INSUFFICIENT_EVIDENCE' || ep === 'INSUFFICIENT_EVIDENCE') {
    return 'INSUFFICIENT_EVIDENCE';
  }
  if (
    ep === 'SYNTHETIC' ||
    legacyProv === 'SYNTHETIC_SCENARIO' ||
    legacyProv === 'BLOCK_BOOTSTRAP_MC' ||
    isSyntheticOrDemoSourceName(record.candleSource) ||
    record.details?.usesDemoBars === true ||
    record.details?.isRealMarketData === false
  ) {
    return 'SYNTHETIC';
  }
  if (
    isVerifiedRealProvenance(ep) &&
    isVerifiedRealMarketSourceName(record.candleSource) &&
    Boolean(record.datasetId && String(record.datasetId).trim()) &&
    Boolean(record.evidenceHash && String(record.evidenceHash).trim())
  ) {
    return 'VERIFIED_REAL';
  }
  // Never promote blank provenance or bare legacy 'HIST'/'HISTORICAL_REPLAY' without verified source/dataset/hash
  return 'UNKNOWN';
}

export interface LegacyEvidenceAuditSummary {
  auditedAt: string;
  tables: Record<
    string,
    {
      total: number;
      VERIFIED_REAL: number;
      SYNTHETIC: number;
      UNKNOWN: number;
      INSUFFICIENT_EVIDENCE: number;
      excludedFromPromotion: number;
    }
  >;
  totals: {
    total: number;
    VERIFIED_REAL: number;
    SYNTHETIC: number;
    UNKNOWN: number;
    INSUFFICIENT_EVIDENCE: number;
    excludedFromPromotion: number;
  };
}

export function auditLegacyLearningEvidence(targetDb: Database.Database = db): LegacyEvidenceAuditSummary {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const emptyBucket = () => ({
    total: 0,
    VERIFIED_REAL: 0,
    SYNTHETIC: 0,
    UNKNOWN: 0,
    INSUFFICIENT_EVIDENCE: 0,
    excludedFromPromotion: 0,
  });

  const tables: LegacyEvidenceAuditSummary['tables'] = {
    pg_mind_reward_evaluations: emptyBucket(),
    pg_mind_shadow_comparisons: emptyBucket(),
    pg_mind_stress_simulations: emptyBucket(),
    pg_mind_validation_runs: emptyBucket(),
    pg_mind_challenger_reviews: emptyBucket(),
    pg_mind_weight_versions: emptyBucket(),
  };

  const bump = (table: string, cls: LegacyEvidenceClassification) => {
    const b = tables[table];
    b.total += 1;
    b[cls] += 1;
    if (cls !== 'VERIFIED_REAL') b.excludedFromPromotion += 1;
  };

  for (const r of targetDb.prepare(`SELECT evidence_provenance, dataset_id, candle_source, evidence_hash, outcome_classification, metrics_json FROM pg_mind_reward_evaluations`).all() as Array<Record<string, unknown>>) {
    const details = parseJsonSafe<Record<string, unknown>>(r.metrics_json, {});
    bump('pg_mind_reward_evaluations', classifyLegacyRecordProvenance({
      evidenceProvenance: r.evidence_provenance,
      provenance: details.provenance,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
      outcomeClassification: r.outcome_classification ? String(r.outcome_classification) : null,
      details,
    }));
  }

  for (const r of targetDb.prepare(`SELECT provenance, evidence_provenance, dataset_id, candle_source, evidence_hash, simulated_pnl_delta, counterfactual_details_json FROM pg_mind_shadow_comparisons`).all() as Array<Record<string, unknown>>) {
    const cf = parseJsonSafe<Record<string, unknown>>(r.counterfactual_details_json, {});
    const isUnresolved = cf.status === 'UNRESOLVED' || String(r.provenance || '').startsWith('UNRESOLVED_');
    bump('pg_mind_shadow_comparisons', classifyLegacyRecordProvenance({
      evidenceProvenance: isUnresolved ? 'INSUFFICIENT_EVIDENCE' : r.evidence_provenance,
      provenance: r.provenance,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
      details: cf,
    }));
  }

  for (const r of targetDb.prepare(`SELECT provenance, evidence_provenance, dataset_id, candle_source, evidence_hash, details_json FROM pg_mind_stress_simulations`).all() as Array<Record<string, unknown>>) {
    const details = parseJsonSafe<Record<string, unknown>>(r.details_json, {});
    bump('pg_mind_stress_simulations', classifyLegacyRecordProvenance({
      evidenceProvenance: r.evidence_provenance,
      provenance: r.provenance,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
      details,
    }));
  }

  for (const r of targetDb.prepare(`SELECT evidence_provenance, dataset_id, candle_source, evidence_hash, details_json FROM pg_mind_validation_runs`).all() as Array<Record<string, unknown>>) {
    const details = parseJsonSafe<Record<string, unknown>>(r.details_json, {});
    bump('pg_mind_validation_runs', classifyLegacyRecordProvenance({
      evidenceProvenance: r.evidence_provenance,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
      details,
    }));
  }

  for (const r of targetDb.prepare(`SELECT verdict, evidence_provenance, dataset_id, candle_source, evidence_hash, details_json FROM pg_mind_challenger_reviews`).all() as Array<Record<string, unknown>>) {
    const details = parseJsonSafe<Record<string, unknown>>(r.details_json, {});
    bump('pg_mind_challenger_reviews', classifyLegacyRecordProvenance({
      evidenceProvenance: r.verdict === 'NEEDS_EVIDENCE' ? 'INSUFFICIENT_EVIDENCE' : r.evidence_provenance,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
      details,
    }));
  }

  for (const r of targetDb.prepare(`SELECT provenance, evidence_provenance, dataset_id, candle_source, evidence_hash FROM pg_mind_weight_versions`).all() as Array<Record<string, unknown>>) {
    bump('pg_mind_weight_versions', classifyLegacyRecordProvenance({
      evidenceProvenance: r.evidence_provenance,
      provenance: r.provenance,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
    }));
  }

  const totals = emptyBucket();
  for (const b of Object.values(tables)) {
    totals.total += b.total;
    totals.VERIFIED_REAL += b.VERIFIED_REAL;
    totals.SYNTHETIC += b.SYNTHETIC;
    totals.UNKNOWN += b.UNKNOWN;
    totals.INSUFFICIENT_EVIDENCE += b.INSUFFICIENT_EVIDENCE;
    totals.excludedFromPromotion += b.excludedFromPromotion;
  }
  return { auditedAt: new Date().toISOString(), tables, totals };
}

export interface WeightBoundSpec {
  min: number;
  max: number;
  stepLimit: number;
}

export interface MindRewardEvaluationRecord {
  id: string;
  mindId: LearningMindId;
  sourceType: MindRewardSourceType;
  sourceRefId: string;
  weightVersionId: string | null;
  evaluationMode: MindEvaluationMode;
  rewardPoints: number;
  penaltyPoints: number;
  netScore: number;
  outcomePnl: number | null;
  regimeLabel: string | null;
  metrics: Record<string, unknown>;
  componentScores?: Record<string, number>;
  outcomeClassification?: MindOutcomeClassification;
  causalAttributionWeight?: number;
  reason: string;
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluatedAt?: string | null;
  evidenceHash?: string | null;
  createdAt: string;
}

export interface MindStressSimulationRecord {
  id: string;
  mindId: LearningMindId;
  candidateVersionId: string;
  scenarioCode: string;
  scenarioLabel: string;
  passed: boolean;
  worstDrawdownPct: number;
  worstLossUsd: number;
  riskCapBreached: boolean;
  costMultiplier: number;
  provenance?: MindStressProvenance;
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluatedAt?: string | null;
  evidenceHash?: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MindWeightVersionRecord {
  id: string;
  mindId: LearningMindId;
  versionNumber: number;
  parentVersionId: string | null;
  status: MindWeightVersionStatus;
  lifecycleState: MindLifecycleState;
  validationRunId: string | null;
  challengerVerdict: string | null;
  challengerRunId: string | null;
  driftState: MindDriftState;
  provenance: string;
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evidenceHash?: string | null;
  weights: Record<string, number>;
  bounds: Record<string, WeightBoundSpec>;
  rewardScoreAtSave: number;
  lastStressSimId: string | null;
  mgr003Cleared: boolean;
  mgr004Cleared: boolean;
  sha256Hash: string;
  changeReason: string;
  promotedBy: string | null;
  isFrozen: boolean;
  frozenAt: string | null;
  evidenceTargetEvals: number;
  evidenceTargetComparisons: number;
  createdAt: string;
  promotedAt: string | null;
}

export interface MindShadowComparisonRecord {
  id: string;
  mindId: LearningMindId;
  cycleOrTradeId: string;
  activeVersionId: string;
  shadowVersionId: string;
  activeDecision: string;
  shadowDecision: string;
  diverged: boolean;
  activeConfidence: number | null;
  shadowConfidence: number | null;
  simulatedPnlDelta: number | null;
  provenance?: string;
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluationHorizon?: string | null;
  evaluatedAt?: string | null;
  evidenceHash?: string | null;
  counterfactualDetails?: Record<string, unknown>;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MindSyncOutboxRecord {
  id: string;
  eventType: string;
  aggregateId: string;
  payloadJson: Record<string, unknown>;
  status: 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED' | 'DEAD_LETTER';
  attempts: number;
  errorMessage: string | null;
  lastErrorCode: string | null;
  nextRetryAt: string | null;
  lastAttemptAt: string | null;
  processingStartedAt?: string | null;
  processingWorkerId?: string | null;
  syncDurationMs?: number | null;
  createdAt: string;
  processedAt: string | null;
}

export interface MindLearningMemoryRecord {
  id: string;
  mindId: LearningMindId;
  memoryType: string;
  memoryKey: string;
  memoryValue: Record<string, unknown>;
  memoryCategory?: MindMemoryCategory;
  evidenceStatus?: MindMemoryEvidenceStatus;
  confidence?: number;
  regime?: string | null;
  sessionName?: string | null;
  errorClass?: string | null;
  sourceDecisionId?: string | null;
  relatedVersionIds?: string[];
  evidenceIds?: string[];
  expiresAt?: string | null;
  conflictFlag?: boolean;
  staleFlag?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MindValidationRunRecord {
  id: string;
  mindId: LearningMindId;
  candidateVersionId: string;
  baselineVersionId: string | null;
  passed: boolean;
  sampleSize: number;
  pairedCount: number;
  pValue: number | null;
  fdrQValue: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  wilcoxonStat: number | null;
  dsr: number | null;
  pbo: number | null;
  brierScore: number | null;
  ece: number | null;
  costStressPassed: boolean;
  reproducibilityHash: string;
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluatedAt?: string | null;
  evidenceHash?: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MindChallengerReviewRecord {
  id: string;
  mindId: LearningMindId;
  candidateVersionId: string;
  verdict: 'PASSED' | 'REJECTED' | 'NEEDS_EVIDENCE';
  riskFlags: string[];
  concentrationScore: number;
  singleWeightSensitivity: number;
  costCollapseFlag: boolean;
  temporalInstabilityScore: number;
  leakageFlags: string[];
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluatedAt?: string | null;
  evidenceHash?: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MindDriftEventRecord {
  id: string;
  mindId: LearningMindId;
  driftState: MindDriftState;
  psiScore: number | null;
  ksStat: number | null;
  rewardDriftZ: number | null;
  calibrationDecay: number | null;
  dataQualityScore: number | null;
  actionTaken: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MindSyncStateRecord {
  id: string;
  stateKey: string;
  lastSyncedAt: string;
  syncMetadata: Record<string, unknown>;
  updatedAt: string;
}

export type MindPendingDeltaStatus = 'PENDING' | 'APPLIED' | 'DISCARDED';
export type MindPendingDeltaSourceType = 'AUTONOMOUS_WAIT_BACKFILL' | 'CLOSED_TRADE' | 'MANUAL_PROPOSED' | 'SYSTEM_ADJUSTMENT';

export interface MindPendingDeltaRecord {
  id: string;
  mindId: LearningMindId;
  frozenCandidateId: string | null;
  sourceType: MindPendingDeltaSourceType;
  sourceRefId: string | null;
  idempotencyKey: string;
  proposedDeltas: Record<string, number>;
  algorithmUsed: string;
  avgNetScore: number;
  changeReason: string;
  status: MindPendingDeltaStatus;
  appliedToVersionId: string | null;
  resolutionNote: string | null;
  createdAt: string;
  appliedAt: string | null;
}

type PostgresPoolProvider = () => Promise<Pool | null>;
export interface MindLearningPostgresHealth {
  configured: boolean;
  connected: boolean;
  inBackoff: boolean;
  backoffReason: string | null;
  backoffRemainingMs: number;
  lastError: string | null;
}
type PostgresHealthProvider = () => MindLearningPostgresHealth;
let postgresPoolProvider: PostgresPoolProvider | null = null;
let postgresHealthProvider: PostgresHealthProvider | null = null;
let mindCacheInvalidator: (() => void) | null = null;
let sqliteSchemaInitialized = false;

let learningMirrorFailures = 0;
let learningHookFailures = 0;
let lastLearningError: string | null = null;
let lastLearningErrorAt: string | null = null;

export interface MindMirrorErrorRecord {
  id: string;
  source: string;
  errorCode: string | null;
  errorMessage: string;
  mindId: string | null;
  context: Record<string, unknown>;
  createdAt: string;
}

export interface MirrorErrorMeta {
  source?: string;
  errorCode?: string | null;
  mindId?: string | null;
  context?: Record<string, unknown>;
}

function sanitizeMirrorErrorText(input: unknown): string {
  const raw = input instanceof Error ? input.message : String(input ?? 'UNKNOWN_MIRROR_ERROR');
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/(?:api[_-]?key|token|secret|password)\s*[=:]\s*[^\s,;]+/gi, (match) => `${match.split(/[=:]/)[0]}=[REDACTED]`)
    .slice(0, 600);
}

export function recordLearningMirrorFailure(
  err: unknown,
  meta?: MirrorErrorMeta,
  targetDb: Database.Database = db
): void {
  const nowIso = new Date().toISOString();
  const source = (meta?.source || 'POSTGRES_MIRROR').slice(0, 80);
  const errorCode = meta?.errorCode ? String(meta.errorCode).slice(0, 80) : null;
  const mindId = meta?.mindId ? String(meta.mindId).slice(0, 24) : null;
  const cleanMsg = sanitizeMirrorErrorText(err);
  const contextJson = JSON.stringify(meta?.context ?? {});

  learningMirrorFailures += 1;
  lastLearningError = `${source}: ${cleanMsg}`;
  lastLearningErrorAt = nowIso;

  try {
    ensureMindLearningSqliteSchemaOn(targetDb);
    const id = generateLearningRecordId('MME');
    targetDb
      .prepare(
        `INSERT INTO pg_mind_mirror_errors (id, source, error_code, error_message, mind_id, context_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, source, errorCode, cleanMsg, mindId, contextJson, nowIso);

    if (postgresPoolProvider) {
      const provider = postgresPoolProvider;
      void provider()
        .then((pool) => {
          if (!pool) return;
          return pool.query(
            `INSERT INTO pg_mind_mirror_errors (id, source, error_code, error_message, mind_id, context_json, created_at)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz)
             ON CONFLICT (id) DO NOTHING`,
            [id, source, errorCode, cleanMsg, mindId, contextJson, nowIso]
          );
        })
        .catch(() => {
          // Never recurse mirror error logging if PG itself is unreachable
        });
    }
  } catch {
    // Must stay non-blocking
  }
}

export function listLearningMirrorErrors(limit = 50, targetDb: Database.Database = db): MindMirrorErrorRecord[] {
  try {
    ensureMindLearningSqliteSchemaOn(targetDb);
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = targetDb
      .prepare(
        `SELECT id, source, error_code, error_message, mind_id, context_json, created_at
         FROM pg_mind_mirror_errors
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(safeLimit) as Array<{
      id: string;
      source: string;
      error_code: string | null;
      error_message: string;
      mind_id: string | null;
      context_json: string | null;
      created_at: string;
    }>;
    return rows.map((r) => {
      let context: Record<string, unknown> = {};
      try {
        context = r.context_json ? (JSON.parse(r.context_json) as Record<string, unknown>) : {};
      } catch {
        context = {};
      }
      return {
        id: r.id,
        source: r.source,
        errorCode: r.error_code ?? null,
        errorMessage: r.error_message,
        mindId: r.mind_id ?? null,
        context,
        createdAt: r.created_at,
      };
    });
  } catch {
    return [];
  }
}

export function countLearningMirrorErrors(): number {
  try {
    ensureMindLearningSqliteSchema();
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_mirror_errors`).get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

export function recordLearningHookFailure(context: string, err: unknown): void {
  learningHookFailures += 1;
  lastLearningError = `${context}: ${sanitizeMirrorErrorText(err)}`;
  lastLearningErrorAt = new Date().toISOString();
}

export function getLearningErrorDiagnostics(): {
  learningMirrorFailures: number;
  learningHookFailures: number;
  persistentMirrorErrorCount: number;
  recentMirrorErrors: MindMirrorErrorRecord[];
  lastLearningError: string | null;
  lastLearningErrorAt: string | null;
} {
  return {
    learningMirrorFailures,
    learningHookFailures,
    persistentMirrorErrorCount: countLearningMirrorErrors(),
    recentMirrorErrors: listLearningMirrorErrors(15),
    lastLearningError,
    lastLearningErrorAt,
  };
}

export function registerMindLearningPostgresPoolProvider(provider: PostgresPoolProvider): void {
  postgresPoolProvider = provider;
}

export function registerMindLearningPostgresHealthProvider(provider: PostgresHealthProvider): void {
  postgresHealthProvider = provider;
}

export function getRegisteredPostgresHealth(): MindLearningPostgresHealth | null {
  return postgresHealthProvider ? postgresHealthProvider() : null;
}

export function registerMindCacheInvalidator(invalidator: () => void): void {
  mindCacheInvalidator = invalidator;
}

export function isAllowedLearningMind(mindId: string): mindId is LearningMindId {
  return (ALLOWED_LEARNING_MINDS as readonly string[]).includes(mindId);
}

export function assertLearningMindId(mindId: string): LearningMindId {
  if (!isAllowedLearningMind(mindId)) {
    throw new Error(
      `MIND_LEARNING_FORBIDDEN: الوحدة (${mindId}) غير مخولة بالتعلم الذاتي. المسموح فقط: ${ALLOWED_LEARNING_MINDS.join(', ')}.`
    );
  }
  return mindId;
}

export function generateLearningRecordId(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export async function ensureMindLearningPostgresSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pg_mind_reward_evaluations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      source_type TEXT NOT NULL CHECK (source_type IN ('CLOSED_TRADE','COUNTERFACTUAL_WAIT','BACKTEST_CHECK')),
      source_ref_id TEXT NOT NULL,
      weight_version_id TEXT,
      evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW' CHECK (evaluation_mode IN ('SHADOW','ACTIVE')),
      reward_points DOUBLE PRECISION NOT NULL,
      penalty_points DOUBLE PRECISION NOT NULL,
      net_score DOUBLE PRECISION NOT NULL,
      outcome_pnl DOUBLE PRECISION,
      regime_label TEXT,
      metrics_json JSONB NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_eval_mind_ts
      ON pg_mind_reward_evaluations(mind_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_stress_simulations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      scenario_code TEXT NOT NULL,
      scenario_label TEXT NOT NULL,
      passed BOOLEAN NOT NULL,
      worst_drawdown_pct DOUBLE PRECISION NOT NULL,
      worst_loss_usd DOUBLE PRECISION NOT NULL,
      risk_cap_breached BOOLEAN NOT NULL,
      cost_multiplier DOUBLE PRECISION NOT NULL DEFAULT 3.0,
      details_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_stress_cand
      ON pg_mind_stress_simulations(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_weight_versions (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      version_number INTEGER NOT NULL,
      parent_version_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED')),
      weights_json JSONB NOT NULL,
      bounds_json JSONB NOT NULL,
      reward_score_at_save DOUBLE PRECISION NOT NULL DEFAULT 0,
      last_stress_sim_id TEXT REFERENCES pg_mind_stress_simulations(id) ON DELETE SET NULL,
      mgr003_cleared BOOLEAN NOT NULL DEFAULT FALSE,
      mgr004_cleared BOOLEAN NOT NULL DEFAULT FALSE,
      sha256_hash TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      promoted_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      promoted_at TIMESTAMPTZ,
      UNIQUE(mind_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_mind_active_unique
      ON pg_mind_weight_versions(mind_id)
      WHERE status = 'ACTIVE';
    CREATE INDEX IF NOT EXISTS idx_pg_mind_weights_mind_ver
      ON pg_mind_weight_versions(mind_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_shadow_comparisons (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      cycle_or_trade_id TEXT NOT NULL,
      active_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      shadow_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      active_decision TEXT NOT NULL,
      shadow_decision TEXT NOT NULL,
      diverged BOOLEAN NOT NULL,
      active_confidence DOUBLE PRECISION,
      shadow_confidence DOUBLE PRECISION,
      simulated_pnl_delta DOUBLE PRECISION,
      details_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_shadow_cmp_mind_ts
      ON pg_mind_shadow_comparisons(mind_id, created_at DESC);

    DO $$
    DECLARE
      v_fk_name text;
      v_deltype "char";
      v_orphan_cnt integer := 0;
    BEGIN
      -- Safety Rule: Prohibit silent automatic mutations on production rows.
      -- Check for orphan stress simulation references without modifying data.
      SELECT COUNT(*) INTO v_orphan_cnt
      FROM pg_mind_weight_versions w
      WHERE w.last_stress_sim_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM pg_mind_stress_simulations s WHERE s.id = w.last_stress_sim_id
        );

      -- Precise constraint discovery specifically for last_stress_sim_id referencing pg_mind_stress_simulations
      SELECT c.conname, c.confdeltype INTO v_fk_name, v_deltype
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.conrelid = 'pg_mind_weight_versions'::regclass
        AND c.contype = 'f'
        AND a.attname = 'last_stress_sim_id'
        AND c.confrelid = 'pg_mind_stress_simulations'::regclass
      LIMIT 1;

      -- Only reconcile foreign key if no orphan records exist
      IF v_orphan_cnt = 0 THEN
        IF v_deltype IS NULL OR v_deltype <> 'n' THEN
          IF v_fk_name IS NOT NULL THEN
            EXECUTE format('ALTER TABLE pg_mind_weight_versions DROP CONSTRAINT %I', v_fk_name);
          END IF;
          ALTER TABLE pg_mind_weight_versions
            ADD CONSTRAINT pg_mind_weight_versions_last_stress_sim_id_fkey
            FOREIGN KEY (last_stress_sim_id)
            REFERENCES pg_mind_stress_simulations(id)
            ON DELETE SET NULL;
        END IF;
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS pg_mind_learning_memory (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      memory_type TEXT NOT NULL,
      memory_key TEXT NOT NULL,
      memory_value JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(mind_id, memory_type, memory_key)
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_memory_lookup
      ON pg_mind_learning_memory(mind_id, memory_type);

    CREATE TABLE IF NOT EXISTS pg_mind_sync_outbox (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      payload_json JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER')),
      attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      next_retry_at TIMESTAMPTZ,
      last_error_code TEXT,
      last_attempt_at TIMESTAMPTZ,
      processing_started_at TIMESTAMPTZ,
      processing_worker_id TEXT,
      sync_duration_ms INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      processed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_pending
      ON pg_mind_sync_outbox(status, created_at ASC)
      WHERE status = 'PENDING';
    ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS last_error_code TEXT;
    ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS processing_worker_id TEXT;
    ALTER TABLE pg_mind_sync_outbox ADD COLUMN IF NOT EXISTS sync_duration_ms INTEGER;
    CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_processing
      ON pg_mind_sync_outbox(status, processing_started_at ASC)
      WHERE status = 'PROCESSING';
    DO $$
    DECLARE
      v_conname TEXT;
      v_condef TEXT;
    BEGIN
      SELECT c.conname, pg_get_constraintdef(c.oid)
        INTO v_conname, v_condef
        FROM pg_constraint c
       WHERE c.conrelid = 'pg_mind_sync_outbox'::regclass
         AND c.contype = 'c'
         AND pg_get_constraintdef(c.oid) ILIKE '%status%'
       LIMIT 1;
      IF v_conname IS NOT NULL AND v_condef NOT ILIKE '%PROCESSING%' THEN
        EXECUTE format('ALTER TABLE pg_mind_sync_outbox DROP CONSTRAINT %I', v_conname);
        ALTER TABLE pg_mind_sync_outbox
          ADD CONSTRAINT pg_mind_sync_outbox_status_check
          CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER'));
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS pg_mind_sync_state (
      id TEXT PRIMARY KEY,
      state_key TEXT NOT NULL UNIQUE,
      last_synced_at TIMESTAMPTZ NOT NULL,
      sync_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS pg_mind_validation_runs (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      baseline_version_id TEXT,
      passed BOOLEAN NOT NULL,
      sample_size INTEGER NOT NULL DEFAULT 0,
      paired_count INTEGER NOT NULL DEFAULT 0,
      p_value DOUBLE PRECISION,
      fdr_q_value DOUBLE PRECISION,
      ci_low DOUBLE PRECISION,
      ci_high DOUBLE PRECISION,
      wilcoxon_stat DOUBLE PRECISION,
      dsr DOUBLE PRECISION,
      pbo DOUBLE PRECISION,
      brier_score DOUBLE PRECISION,
      ece DOUBLE PRECISION,
      cost_stress_passed BOOLEAN NOT NULL DEFAULT FALSE,
      reproducibility_hash TEXT NOT NULL,
      details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_val_cand
      ON pg_mind_validation_runs(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_challenger_reviews (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      verdict TEXT NOT NULL,
      risk_flags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      concentration_score DOUBLE PRECISION NOT NULL DEFAULT 0,
      single_weight_sensitivity DOUBLE PRECISION NOT NULL DEFAULT 0,
      cost_collapse_flag BOOLEAN NOT NULL DEFAULT FALSE,
      temporal_instability_score DOUBLE PRECISION NOT NULL DEFAULT 0,
      leakage_flags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_challenger_cand
      ON pg_mind_challenger_reviews(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_drift_events (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      drift_state TEXT NOT NULL,
      psi_score DOUBLE PRECISION,
      ks_stat DOUBLE PRECISION,
      reward_drift_z DOUBLE PRECISION,
      calibration_decay DOUBLE PRECISION,
      data_quality_score DOUBLE PRECISION,
      action_taken TEXT NOT NULL,
      details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_drift_mind
      ON pg_mind_drift_events(mind_id, created_at DESC);

    -- Additive non-destructive column extensions on existing PG tables
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS lifecycle_state TEXT NOT NULL DEFAULT 'SHADOW';
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS validation_run_id TEXT;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS challenger_verdict TEXT;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS challenger_run_id TEXT;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS drift_state TEXT NOT NULL DEFAULT 'NORMAL';
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS provenance TEXT NOT NULL DEFAULT 'SYSTEM_LEARNED';

    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS component_scores_json JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS outcome_classification TEXT;
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS causal_attribution_weight DOUBLE PRECISION;

    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS provenance TEXT NOT NULL DEFAULT 'LIVE_CYCLE_SHADOW_COMPARE';
    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS counterfactual_details_json JSONB DEFAULT '{}'::jsonb;

    ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS provenance TEXT NOT NULL DEFAULT 'SYNTHETIC_SCENARIO';

    -- Additive non-destructive evidence integrity provenance columns (default UNKNOWN; never auto-upgrade legacy rows)
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS evidence_provenance TEXT NOT NULL DEFAULT 'UNKNOWN';
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS dataset_id TEXT;
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS candle_source TEXT;
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_reward_evaluations ADD COLUMN IF NOT EXISTS evidence_hash TEXT;

    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS evidence_provenance TEXT NOT NULL DEFAULT 'UNKNOWN';
    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS dataset_id TEXT;
    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS candle_source TEXT;
    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS evaluation_horizon TEXT;
    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_shadow_comparisons ADD COLUMN IF NOT EXISTS evidence_hash TEXT;

    ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS evidence_provenance TEXT NOT NULL DEFAULT 'UNKNOWN';
    ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS dataset_id TEXT;
    ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS candle_source TEXT;
    ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_stress_simulations ADD COLUMN IF NOT EXISTS evidence_hash TEXT;

    ALTER TABLE pg_mind_validation_runs ADD COLUMN IF NOT EXISTS evidence_provenance TEXT NOT NULL DEFAULT 'UNKNOWN';
    ALTER TABLE pg_mind_validation_runs ADD COLUMN IF NOT EXISTS dataset_id TEXT;
    ALTER TABLE pg_mind_validation_runs ADD COLUMN IF NOT EXISTS candle_source TEXT;
    ALTER TABLE pg_mind_validation_runs ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_validation_runs ADD COLUMN IF NOT EXISTS evidence_hash TEXT;

    ALTER TABLE pg_mind_challenger_reviews ADD COLUMN IF NOT EXISTS evidence_provenance TEXT NOT NULL DEFAULT 'UNKNOWN';
    ALTER TABLE pg_mind_challenger_reviews ADD COLUMN IF NOT EXISTS dataset_id TEXT;
    ALTER TABLE pg_mind_challenger_reviews ADD COLUMN IF NOT EXISTS candle_source TEXT;
    ALTER TABLE pg_mind_challenger_reviews ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_challenger_reviews ADD COLUMN IF NOT EXISTS evidence_hash TEXT;

    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS evidence_provenance TEXT NOT NULL DEFAULT 'UNKNOWN';
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS dataset_id TEXT;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS candle_source TEXT;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS evidence_hash TEXT;

    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS memory_category TEXT NOT NULL DEFAULT 'EPISODIC_DECISION';
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS evidence_status TEXT NOT NULL DEFAULT 'HYPOTHESIS';
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION DEFAULT 0.5;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS regime TEXT;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS session_name TEXT;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS error_class TEXT;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS source_decision_id TEXT;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS related_version_ids_json JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS evidence_ids_json JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS conflict_flag BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE pg_mind_learning_memory ADD COLUMN IF NOT EXISTS stale_flag BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS evidence_target_evals INTEGER NOT NULL DEFAULT 15;
    ALTER TABLE pg_mind_weight_versions ADD COLUMN IF NOT EXISTS evidence_target_comparisons INTEGER NOT NULL DEFAULT 10;

    CREATE TABLE IF NOT EXISTS pg_mind_pending_deltas (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      frozen_candidate_id TEXT,
      source_type TEXT NOT NULL DEFAULT 'SYSTEM_ADJUSTMENT',
      source_ref_id TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      proposed_deltas_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      algorithm_used TEXT NOT NULL DEFAULT 'SYSTEM_LEARNED',
      avg_net_score DOUBLE PRECISION NOT NULL DEFAULT 0,
      change_reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPLIED','DISCARDED')),
      applied_to_version_id TEXT,
      resolution_note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      applied_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_pending_deltas_lookup
      ON pg_mind_pending_deltas(mind_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS pg_mind_mirror_errors (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      error_code TEXT,
      error_message TEXT NOT NULL,
      mind_id TEXT,
      context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_mirror_errors_created
      ON pg_mind_mirror_errors(created_at DESC);
  `);
}

const MIND_LEARNING_SQLITE_DDL = `
    CREATE TABLE IF NOT EXISTS pg_mind_reward_evaluations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      source_type TEXT NOT NULL CHECK (source_type IN ('CLOSED_TRADE','COUNTERFACTUAL_WAIT','BACKTEST_CHECK')),
      source_ref_id TEXT NOT NULL,
      weight_version_id TEXT,
      evaluation_mode TEXT NOT NULL DEFAULT 'SHADOW' CHECK (evaluation_mode IN ('SHADOW','ACTIVE')),
      reward_points REAL NOT NULL,
      penalty_points REAL NOT NULL,
      net_score REAL NOT NULL,
      outcome_pnl REAL,
      regime_label TEXT,
      metrics_json TEXT NOT NULL,
      component_scores_json TEXT DEFAULT '{}',
      outcome_classification TEXT,
      causal_attribution_weight REAL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_eval_mind_ts
      ON pg_mind_reward_evaluations(mind_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_mind_eval_version_mode
      ON pg_mind_reward_evaluations(mind_id, weight_version_id, evaluation_mode);

    CREATE TABLE IF NOT EXISTS pg_mind_stress_simulations (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      scenario_code TEXT NOT NULL,
      scenario_label TEXT NOT NULL,
      passed INTEGER NOT NULL,
      worst_drawdown_pct REAL NOT NULL,
      worst_loss_usd REAL NOT NULL,
      risk_cap_breached INTEGER NOT NULL,
      cost_multiplier REAL NOT NULL DEFAULT 3.0,
      provenance TEXT NOT NULL DEFAULT 'SYNTHETIC_SCENARIO',
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_stress_cand
      ON pg_mind_stress_simulations(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_weight_versions (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      version_number INTEGER NOT NULL,
      parent_version_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('SHADOW','STRESS_PASSED','ACTIVE','ARCHIVED','ROLLED_BACK','REJECTED')),
      lifecycle_state TEXT NOT NULL DEFAULT 'SHADOW',
      validation_run_id TEXT,
      challenger_verdict TEXT,
      challenger_run_id TEXT,
      drift_state TEXT NOT NULL DEFAULT 'NORMAL',
      provenance TEXT NOT NULL DEFAULT 'SYSTEM_LEARNED',
      weights_json TEXT NOT NULL,
      bounds_json TEXT NOT NULL,
      reward_score_at_save REAL NOT NULL DEFAULT 0,
      last_stress_sim_id TEXT REFERENCES pg_mind_stress_simulations(id) ON DELETE SET NULL,
      mgr003_cleared INTEGER NOT NULL DEFAULT 0,
      mgr004_cleared INTEGER NOT NULL DEFAULT 0,
      sha256_hash TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      promoted_by TEXT,
      is_frozen INTEGER NOT NULL DEFAULT 0,
      frozen_at TEXT,
      evidence_target_evals INTEGER NOT NULL DEFAULT 15,
      evidence_target_comparisons INTEGER NOT NULL DEFAULT 10,
      created_at TEXT NOT NULL,
      promoted_at TEXT,
      UNIQUE(mind_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_mind_active_unique
      ON pg_mind_weight_versions(mind_id)
      WHERE status = 'ACTIVE';
    CREATE INDEX IF NOT EXISTS idx_pg_mind_weights_mind_ver
      ON pg_mind_weight_versions(mind_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_shadow_comparisons (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      cycle_or_trade_id TEXT NOT NULL,
      active_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      shadow_version_id TEXT NOT NULL REFERENCES pg_mind_weight_versions(id),
      active_decision TEXT NOT NULL,
      shadow_decision TEXT NOT NULL,
      diverged INTEGER NOT NULL,
      active_confidence REAL,
      shadow_confidence REAL,
      simulated_pnl_delta REAL,
      provenance TEXT NOT NULL DEFAULT 'LIVE_CYCLE_SHADOW_COMPARE',
      counterfactual_details_json TEXT DEFAULT '{}',
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_shadow_cmp_mind_ts
      ON pg_mind_shadow_comparisons(mind_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_mind_shadow_cmp_shadow_ver
      ON pg_mind_shadow_comparisons(mind_id, shadow_version_id);

    CREATE TABLE IF NOT EXISTS pg_mind_learning_memory (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      memory_type TEXT NOT NULL,
      memory_key TEXT NOT NULL,
      memory_value TEXT NOT NULL,
      memory_category TEXT NOT NULL DEFAULT 'EPISODIC_DECISION',
      evidence_status TEXT NOT NULL DEFAULT 'HYPOTHESIS',
      confidence REAL DEFAULT 0.5,
      regime TEXT,
      session_name TEXT,
      error_class TEXT,
      source_decision_id TEXT,
      related_version_ids_json TEXT DEFAULT '[]',
      evidence_ids_json TEXT DEFAULT '[]',
      expires_at TEXT,
      conflict_flag INTEGER NOT NULL DEFAULT 0,
      stale_flag INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(mind_id, memory_type, memory_key)
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_memory_lookup
      ON pg_mind_learning_memory(mind_id, memory_type);

    CREATE TABLE IF NOT EXISTS pg_mind_validation_runs (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      baseline_version_id TEXT,
      passed INTEGER NOT NULL,
      sample_size INTEGER NOT NULL DEFAULT 0,
      paired_count INTEGER NOT NULL DEFAULT 0,
      p_value REAL,
      fdr_q_value REAL,
      ci_low REAL,
      ci_high REAL,
      wilcoxon_stat REAL,
      dsr REAL,
      pbo REAL,
      brier_score REAL,
      ece REAL,
      cost_stress_passed INTEGER NOT NULL DEFAULT 0,
      reproducibility_hash TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_val_cand
      ON pg_mind_validation_runs(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_challenger_reviews (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      candidate_version_id TEXT NOT NULL,
      verdict TEXT NOT NULL,
      risk_flags_json TEXT NOT NULL DEFAULT '[]',
      concentration_score REAL NOT NULL DEFAULT 0,
      single_weight_sensitivity REAL NOT NULL DEFAULT 0,
      cost_collapse_flag INTEGER NOT NULL DEFAULT 0,
      temporal_instability_score REAL NOT NULL DEFAULT 0,
      leakage_flags_json TEXT NOT NULL DEFAULT '[]',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_challenger_cand
      ON pg_mind_challenger_reviews(candidate_version_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_drift_events (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      drift_state TEXT NOT NULL,
      psi_score REAL,
      ks_stat REAL,
      reward_drift_z REAL,
      calibration_decay REAL,
      data_quality_score REAL,
      action_taken TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_drift_mind
      ON pg_mind_drift_events(mind_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pg_mind_sync_outbox (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER')),
      attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      next_retry_at TEXT,
      last_error_code TEXT,
      last_attempt_at TEXT,
      processing_started_at TEXT,
      processing_worker_id TEXT,
      sync_duration_ms INTEGER,
      created_at TEXT NOT NULL,
      processed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_pending
      ON pg_mind_sync_outbox(status, created_at ASC);

    CREATE TABLE IF NOT EXISTS pg_mind_sync_state (
      id TEXT PRIMARY KEY,
      state_key TEXT NOT NULL UNIQUE,
      last_synced_at TEXT NOT NULL,
      sync_metadata TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pg_mind_pending_deltas (
      id TEXT PRIMARY KEY,
      mind_id TEXT NOT NULL CHECK (mind_id IN ('CEO-001','MGR-001','MGR-002','EMP-005','EMP-006','EMP-007')),
      frozen_candidate_id TEXT,
      source_type TEXT NOT NULL DEFAULT 'SYSTEM_ADJUSTMENT',
      source_ref_id TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      proposed_deltas_json TEXT NOT NULL DEFAULT '{}',
      algorithm_used TEXT NOT NULL DEFAULT 'SYSTEM_LEARNED',
      avg_net_score REAL NOT NULL DEFAULT 0,
      change_reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPLIED','DISCARDED')),
      applied_to_version_id TEXT,
      resolution_note TEXT,
      created_at TEXT NOT NULL,
      applied_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_pending_deltas_lookup
      ON pg_mind_pending_deltas(mind_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS pg_mind_mirror_errors (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      error_code TEXT,
      error_message TEXT NOT NULL,
      mind_id TEXT,
      context_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_mind_mirror_errors_created
      ON pg_mind_mirror_errors(created_at DESC);
`;

function ensureSqliteColumn(
  targetDb: Database.Database,
  tableName: string,
  columnName: string,
  columnDefSql: string
): void {
  const cols = targetDb.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    targetDb.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefSql}`);
  }
}

function ensureMindLearningAdditiveSqliteColumns(targetDb: Database.Database): void {
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'lifecycle_state', `TEXT NOT NULL DEFAULT 'SHADOW'`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'validation_run_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'challenger_verdict', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'challenger_run_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'drift_state', `TEXT NOT NULL DEFAULT 'NORMAL'`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'provenance', `TEXT NOT NULL DEFAULT 'SYSTEM_LEARNED'`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'is_frozen', `INTEGER NOT NULL DEFAULT 0`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'frozen_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'evidence_target_evals', `INTEGER NOT NULL DEFAULT 15`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'evidence_target_comparisons', `INTEGER NOT NULL DEFAULT 10`);

  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'component_scores_json', `TEXT DEFAULT '{}'`);
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'outcome_classification', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'causal_attribution_weight', `REAL`);

  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'provenance', `TEXT NOT NULL DEFAULT 'LIVE_CYCLE_SHADOW_COMPARE'`);
  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'counterfactual_details_json', `TEXT DEFAULT '{}'`);

  ensureSqliteColumn(targetDb, 'pg_mind_stress_simulations', 'provenance', `TEXT NOT NULL DEFAULT 'SYNTHETIC_SCENARIO'`);

  // Additive non-destructive evidence provenance columns (default UNKNOWN; never auto-upgrade legacy rows)
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'evidence_provenance', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'dataset_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'candle_source', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'evaluated_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_reward_evaluations', 'evidence_hash', `TEXT`);

  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'evidence_provenance', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'dataset_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'candle_source', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'evaluation_horizon', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'evaluated_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_shadow_comparisons', 'evidence_hash', `TEXT`);

  ensureSqliteColumn(targetDb, 'pg_mind_stress_simulations', 'evidence_provenance', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureSqliteColumn(targetDb, 'pg_mind_stress_simulations', 'dataset_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_stress_simulations', 'candle_source', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_stress_simulations', 'evaluated_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_stress_simulations', 'evidence_hash', `TEXT`);

  ensureSqliteColumn(targetDb, 'pg_mind_validation_runs', 'evidence_provenance', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureSqliteColumn(targetDb, 'pg_mind_validation_runs', 'dataset_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_validation_runs', 'candle_source', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_validation_runs', 'evaluated_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_validation_runs', 'evidence_hash', `TEXT`);

  ensureSqliteColumn(targetDb, 'pg_mind_challenger_reviews', 'evidence_provenance', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureSqliteColumn(targetDb, 'pg_mind_challenger_reviews', 'dataset_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_challenger_reviews', 'candle_source', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_challenger_reviews', 'evaluated_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_challenger_reviews', 'evidence_hash', `TEXT`);

  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'evidence_provenance', `TEXT NOT NULL DEFAULT 'UNKNOWN'`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'dataset_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'candle_source', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_weight_versions', 'evidence_hash', `TEXT`);

  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'memory_category', `TEXT NOT NULL DEFAULT 'EPISODIC_DECISION'`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'evidence_status', `TEXT NOT NULL DEFAULT 'HYPOTHESIS'`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'confidence', `REAL DEFAULT 0.5`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'regime', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'session_name', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'error_class', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'source_decision_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'related_version_ids_json', `TEXT DEFAULT '[]'`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'evidence_ids_json', `TEXT DEFAULT '[]'`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'expires_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'conflict_flag', `INTEGER NOT NULL DEFAULT 0`);
  ensureSqliteColumn(targetDb, 'pg_mind_learning_memory', 'stale_flag', `INTEGER NOT NULL DEFAULT 0`);

  ensureSqliteColumn(targetDb, 'pg_mind_sync_outbox', 'next_retry_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_sync_outbox', 'last_error_code', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_sync_outbox', 'last_attempt_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_sync_outbox', 'processing_started_at', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_sync_outbox', 'processing_worker_id', `TEXT`);
  ensureSqliteColumn(targetDb, 'pg_mind_sync_outbox', 'sync_duration_ms', `INTEGER`);
}

function upgradeSqliteOutboxTableForProcessingState(targetDb: Database.Database): void {
  const row = targetDb
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pg_mind_sync_outbox' LIMIT 1`)
    .get() as { sql?: string } | undefined;
  const tableSql = row?.sql || '';
  if (!tableSql) return;
  if (/CHECK\s*\([^)]*status/i.test(tableSql) && !/PROCESSING/i.test(tableSql)) {
    const existingCols = new Set(
      (targetDb.prepare(`PRAGMA table_info(pg_mind_sync_outbox)`).all() as Array<{ name: string }>).map(
        (c) => c.name
      )
    );
    const colExpr = (name: string, fallbackSql: string) => (existingCols.has(name) ? name : `${fallbackSql} AS ${name}`);
    targetDb.transaction(() => {
      targetDb.exec(`
        CREATE TABLE pg_mind_sync_outbox_v7 (
          id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          aggregate_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DEAD_LETTER')),
          attempts INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          next_retry_at TEXT,
          last_error_code TEXT,
          last_attempt_at TEXT,
          processing_started_at TEXT,
          processing_worker_id TEXT,
          sync_duration_ms INTEGER,
          created_at TEXT NOT NULL,
          processed_at TEXT
        );
        INSERT INTO pg_mind_sync_outbox_v7 (
          id, event_type, aggregate_id, payload_json, status, attempts,
          error_message, next_retry_at, last_error_code, last_attempt_at,
          processing_started_at, processing_worker_id, sync_duration_ms,
          created_at, processed_at
        )
        SELECT
          id, event_type, aggregate_id, payload_json, status, attempts,
          error_message,
          ${colExpr('next_retry_at', 'NULL')},
          ${colExpr('last_error_code', 'NULL')},
          ${colExpr('last_attempt_at', 'NULL')},
          ${colExpr('processing_started_at', 'NULL')},
          ${colExpr('processing_worker_id', 'NULL')},
          ${colExpr('sync_duration_ms', 'NULL')},
          created_at, processed_at
        FROM pg_mind_sync_outbox;
        DROP TABLE pg_mind_sync_outbox;
        ALTER TABLE pg_mind_sync_outbox_v7 RENAME TO pg_mind_sync_outbox;
        CREATE INDEX IF NOT EXISTS idx_pg_mind_sync_outbox_pending
          ON pg_mind_sync_outbox(status, created_at ASC);
      `);
    })();
  }
}

function repairLegacyLifecycleStatesOn(targetDb: Database.Database): void {
  targetDb.prepare(
    `UPDATE pg_mind_weight_versions
     SET lifecycle_state = CASE status
       WHEN 'ACTIVE' THEN 'ACTIVE'
       WHEN 'ARCHIVED' THEN 'ARCHIVED'
       WHEN 'ROLLED_BACK' THEN 'ROLLED_BACK'
       WHEN 'REJECTED' THEN 'REJECTED'
       WHEN 'STRESS_PASSED' THEN 'PENDING_STATISTICAL_VALIDATION'
       ELSE lifecycle_state
     END
     WHERE lifecycle_state = 'SHADOW'
       AND status IN ('ACTIVE', 'ARCHIVED', 'ROLLED_BACK', 'REJECTED', 'STRESS_PASSED')`
  ).run();
}

export function ensureMindLearningSqliteSchemaOn(targetDb: Database.Database): void {
  if (targetDb === db && sqliteSchemaInitialized) {
    const row = targetDb
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sqlite_master
         WHERE type = 'table'
           AND name IN (
             'pg_mind_weight_versions',
             'pg_mind_learning_memory',
             'pg_mind_sync_outbox',
             'pg_mind_sync_state',
             'pg_mind_validation_runs',
             'pg_mind_challenger_reviews',
             'pg_mind_drift_events',
             'pg_mind_pending_deltas',
             'pg_mind_mirror_errors'
           )`
      )
      .get() as { cnt?: number } | undefined;
    if (Number(row?.cnt || 0) === 9) {
      const cols = targetDb.prepare(`PRAGMA table_info(pg_mind_sync_outbox)`).all() as Array<{ name: string }>;
      if (cols.some((c) => c.name === 'processing_started_at')) return;
    }
  }
  targetDb.exec(MIND_LEARNING_SQLITE_DDL);
  upgradeSqliteOutboxTableForProcessingState(targetDb);
  ensureMindLearningAdditiveSqliteColumns(targetDb);
  repairLegacyLifecycleStatesOn(targetDb);
  if (targetDb === db) {
    sqliteSchemaInitialized = true;
  }
}

export function ensureMindLearningSqliteSchema(): void {
  ensureMindLearningSqliteSchemaOn(db);
}

let mirrorWriteQueue: Promise<void> = Promise.resolve();

function mirrorToPostgresNonBlocking(task: (pool: Pool) => Promise<void>): void {
  if (!postgresPoolProvider) return;
  const health = postgresHealthProvider ? postgresHealthProvider() : null;
  // Durable outbox already holds the event atomically; avoid flooding PG pool during active backoff
  if (health?.inBackoff) return;
  const provider = postgresPoolProvider;
  mirrorWriteQueue = mirrorWriteQueue
    .then(async () => {
      const h2 = postgresHealthProvider ? postgresHealthProvider() : null;
      if (h2?.inBackoff) return;
      const pool = await provider();
      if (!pool) return;
      await task(pool);
    })
    .catch((err) => {
      recordLearningMirrorFailure(err, { source: 'MIRROR_QUEUE' });
      console.warn('[MindLearningPostgres] Non-blocking mirror error:', err instanceof Error ? err.message : err);
    });
}

export async function flushMindLearningMirrorQueue(timeoutMs = 3000): Promise<void> {
  const safeTimeout = Math.max(100, timeoutMs);
  await Promise.race([
    mirrorWriteQueue.catch(() => undefined),
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, safeTimeout);
      if (typeof t.unref === 'function') t.unref();
    }),
  ]);
}

async function resolvePgSafeStressSimId(
  pool: Pool,
  stressSimId: string | null | undefined,
  targetDb: Database.Database = db
): Promise<string | null> {
  if (!stressSimId) return null;
  const checkExisting = await pool.query(
    `SELECT 1 FROM pg_mind_stress_simulations WHERE id = $1 LIMIT 1`,
    [stressSimId]
  );
  if (checkExisting.rows.length > 0) {
    return stressSimId;
  }

  const localRow = targetDb
    .prepare(`SELECT * FROM pg_mind_stress_simulations WHERE id = ?`)
    .get(stressSimId) as Record<string, unknown> | undefined;

  if (localRow) {
    await pool.query(
      `INSERT INTO pg_mind_stress_simulations (
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, provenance, details_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        String(localRow.id),
        String(localRow.mind_id),
        String(localRow.candidate_version_id),
        String(localRow.scenario_code),
        String(localRow.scenario_label),
        Number(localRow.passed) === 1 || localRow.passed === true,
        Number(localRow.worst_drawdown_pct),
        Number(localRow.worst_loss_usd),
        Number(localRow.risk_cap_breached) === 1 || localRow.risk_cap_breached === true,
        Number(localRow.cost_multiplier ?? 3.0),
        String(localRow.provenance ?? 'SYNTHETIC_SCENARIO'),
        toJsonText(localRow.details_json, '{}'),
        toIsoTimestamp(localRow.created_at),
      ]
    );
    const verifyInserted = await pool.query(
      `SELECT 1 FROM pg_mind_stress_simulations WHERE id = $1 LIMIT 1`,
      [stressSimId]
    );
    if (verifyInserted.rows.length > 0) {
      return stressSimId;
    }
  }

  return null;
}

export async function ensureWeightVersionInPg(
  pool: Pool,
  versionId: string,
  targetDb: Database.Database = db
): Promise<string | null> {
  if (!versionId) return null;

  const byIdRes = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE id = $1 LIMIT 1`,
    [versionId]
  );
  if (byIdRes.rows.length > 0) {
    return String(byIdRes.rows[0].id);
  }

  const localRow = targetDb
    .prepare(`SELECT * FROM pg_mind_weight_versions WHERE id = ?`)
    .get(versionId) as Record<string, unknown> | undefined;
  if (!localRow) {
    return null;
  }

  const mindId = String(localRow.mind_id);
  const versionNumber = Number(localRow.version_number);

  const byMindVerRes = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
    [mindId, versionNumber]
  );
  if (byMindVerRes.rows.length > 0) {
    return String(byMindVerRes.rows[0].id);
  }

  const rawStressId = localRow.last_stress_sim_id ? String(localRow.last_stress_sim_id) : null;
  const safeStressId = await resolvePgSafeStressSimId(pool, rawStressId, targetDb);

  let insertStatus = String(localRow.status);
  if (insertStatus === 'ACTIVE') {
    const activePg = await pool.query(
      `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2 LIMIT 1`,
      [mindId, String(localRow.id)]
    );
    if (activePg.rows.length > 0) {
      console.warn(
        `[MindLearningPG] Conflicting ACTIVE weight version ${String(localRow.id)} for ${mindId} quarantined as SHADOW (existing ACTIVE=${String(activePg.rows[0].id)} preserved).`
      );
      insertStatus = 'SHADOW';
    }
  }

  await pool.query(
    `INSERT INTO pg_mind_weight_versions (
      id, mind_id, version_number, parent_version_id, status,
      weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
      mgr003_cleared, mgr004_cleared, sha256_hash, change_reason,
      promoted_by, created_at, promoted_at
    ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::timestamptz,$16::timestamptz)
    ON CONFLICT DO NOTHING`,
    [
      String(localRow.id),
      mindId,
      versionNumber,
      localRow.parent_version_id ? String(localRow.parent_version_id) : null,
      insertStatus,
      toJsonText(localRow.weights_json, '{}'),
      toJsonText(localRow.bounds_json, '{}'),
      Number(localRow.reward_score_at_save ?? 0),
      safeStressId,
      Number(localRow.mgr003_cleared) === 1 || localRow.mgr003_cleared === true,
      Number(localRow.mgr004_cleared) === 1 || localRow.mgr004_cleared === true,
      String(localRow.sha256_hash),
      String(localRow.change_reason),
      localRow.promoted_by ? String(localRow.promoted_by) : null,
      toIsoTimestamp(localRow.created_at),
      toOptionalIsoTimestamp(localRow.promoted_at),
    ]
  );

  const confirmById = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE id = $1 LIMIT 1`,
    [versionId]
  );
  if (confirmById.rows.length > 0) {
    return String(confirmById.rows[0].id);
  }

  const confirmByMindVer = await pool.query(
    `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
    [mindId, versionNumber]
  );
  return confirmByMindVer.rows.length > 0 ? String(confirmByMindVer.rows[0].id) : null;
}

export function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  const matchFallbackShape = (val: unknown): val is T => {
    if (val === null || val === undefined) return false;
    if (Array.isArray(fallback)) return Array.isArray(val);
    if (typeof fallback === 'object' && fallback !== null) {
      return typeof val === 'object' && !Array.isArray(val);
    }
    return typeof val === typeof fallback;
  };
  if (typeof raw === 'object') return matchFallbackShape(raw) ? raw : fallback;
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return matchFallbackShape(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function mapRewardRow(row: any): MindRewardEvaluationRecord {
  const evProv: MindEvidenceProvenance = isValidEvidenceProvenance(row.evidence_provenance)
    ? row.evidence_provenance
    : 'UNKNOWN';
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    sourceType: String(row.source_type) as MindRewardSourceType,
    sourceRefId: String(row.source_ref_id),
    weightVersionId: row.weight_version_id ? String(row.weight_version_id) : null,
    evaluationMode: String(row.evaluation_mode || 'SHADOW') as MindEvaluationMode,
    rewardPoints: Number(row.reward_points),
    penaltyPoints: Number(row.penalty_points),
    netScore: Number(row.net_score),
    outcomePnl: row.outcome_pnl !== null && row.outcome_pnl !== undefined ? Number(row.outcome_pnl) : null,
    regimeLabel: row.regime_label ? String(row.regime_label) : null,
    metrics: parseJsonSafe<Record<string, unknown>>(row.metrics_json, {}),
    componentScores: parseJsonSafe<Record<string, number>>(row.component_scores_json, {}),
    outcomeClassification: row.outcome_classification
      ? (String(row.outcome_classification) as MindOutcomeClassification)
      : undefined,
    causalAttributionWeight:
      row.causal_attribution_weight !== null && row.causal_attribution_weight !== undefined
        ? Number(row.causal_attribution_weight)
        : undefined,
    reason: String(row.reason),
    evidenceProvenance: evProv,
    datasetId: row.dataset_id ? String(row.dataset_id) : null,
    candleSource: row.candle_source ? String(row.candle_source) : null,
    evaluatedAt: row.evaluated_at ? String(row.evaluated_at) : null,
    evidenceHash: row.evidence_hash ? String(row.evidence_hash) : null,
    createdAt: String(row.created_at),
  };
}

function mapStressRow(row: any): MindStressSimulationRecord {
  const evProv: MindEvidenceProvenance = isValidEvidenceProvenance(row.evidence_provenance)
    ? row.evidence_provenance
    : 'UNKNOWN';
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    candidateVersionId: String(row.candidate_version_id),
    scenarioCode: String(row.scenario_code),
    scenarioLabel: String(row.scenario_label),
    passed: Boolean(Number(row.passed) === 1 || row.passed === true),
    worstDrawdownPct: Number(row.worst_drawdown_pct),
    worstLossUsd: Number(row.worst_loss_usd),
    riskCapBreached: Boolean(Number(row.risk_cap_breached) === 1 || row.risk_cap_breached === true),
    costMultiplier: Number(row.cost_multiplier),
    provenance: (row.provenance ? String(row.provenance) : 'SYNTHETIC_SCENARIO') as MindStressProvenance,
    evidenceProvenance: evProv,
    datasetId: row.dataset_id ? String(row.dataset_id) : null,
    candleSource: row.candle_source ? String(row.candle_source) : null,
    evaluatedAt: row.evaluated_at ? String(row.evaluated_at) : null,
    evidenceHash: row.evidence_hash ? String(row.evidence_hash) : null,
    details: parseJsonSafe<Record<string, unknown>>(row.details_json, {}),
    createdAt: String(row.created_at),
  };
}

function inferLifecycleFromStatus(status: MindWeightVersionStatus): MindLifecycleState {
  if (status === 'ACTIVE') return 'ACTIVE';
  if (status === 'ARCHIVED') return 'ARCHIVED';
  if (status === 'ROLLED_BACK') return 'ROLLED_BACK';
  if (status === 'REJECTED') return 'REJECTED';
  if (status === 'STRESS_PASSED') return 'PENDING_GOVERNANCE_APPROVAL';
  return 'SHADOW';
}

function mapWeightVersionRow(row: any): MindWeightVersionRecord {
  const status = String(row.status) as MindWeightVersionStatus;
  const evProv: MindEvidenceProvenance = isValidEvidenceProvenance(row.evidence_provenance)
    ? row.evidence_provenance
    : 'UNKNOWN';
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    versionNumber: Number(row.version_number),
    parentVersionId: row.parent_version_id ? String(row.parent_version_id) : null,
    status,
    lifecycleState: (row.lifecycle_state ? String(row.lifecycle_state) : inferLifecycleFromStatus(status)) as MindLifecycleState,
    validationRunId: row.validation_run_id ? String(row.validation_run_id) : null,
    challengerVerdict: row.challenger_verdict ? String(row.challenger_verdict) : null,
    challengerRunId: row.challenger_run_id ? String(row.challenger_run_id) : null,
    driftState: (row.drift_state ? String(row.drift_state) : 'NORMAL') as MindDriftState,
    provenance: row.provenance ? String(row.provenance) : 'SYSTEM_LEARNED',
    evidenceProvenance: evProv,
    datasetId: row.dataset_id ? String(row.dataset_id) : null,
    candleSource: row.candle_source ? String(row.candle_source) : null,
    evidenceHash: row.evidence_hash ? String(row.evidence_hash) : null,
    weights: parseJsonSafe<Record<string, number>>(row.weights_json, {}),
    bounds: parseJsonSafe<Record<string, WeightBoundSpec>>(row.bounds_json, {}),
    rewardScoreAtSave: Number(row.reward_score_at_save ?? 0),
    lastStressSimId: row.last_stress_sim_id ? String(row.last_stress_sim_id) : null,
    mgr003Cleared: Boolean(Number(row.mgr003_cleared) === 1 || row.mgr003_cleared === true),
    mgr004Cleared: Boolean(Number(row.mgr004_cleared) === 1 || row.mgr004_cleared === true),
    sha256Hash: String(row.sha256_hash),
    changeReason: String(row.change_reason),
    promotedBy: row.promoted_by ? String(row.promoted_by) : null,
    isFrozen: Boolean(Number(row.is_frozen) === 1 || row.is_frozen === true),
    frozenAt: row.frozen_at ? String(row.frozen_at) : null,
    evidenceTargetEvals: Number(row.evidence_target_evals ?? 15),
    evidenceTargetComparisons: Number(row.evidence_target_comparisons ?? 10),
    createdAt: String(row.created_at),
    promotedAt: row.promoted_at ? String(row.promoted_at) : null,
  };
}

function mapShadowComparisonRow(row: any): MindShadowComparisonRecord {
  const evProv: MindEvidenceProvenance = isValidEvidenceProvenance(row.evidence_provenance)
    ? row.evidence_provenance
    : 'UNKNOWN';
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    cycleOrTradeId: String(row.cycle_or_trade_id),
    activeVersionId: String(row.active_version_id),
    shadowVersionId: String(row.shadow_version_id),
    activeDecision: String(row.active_decision),
    shadowDecision: String(row.shadow_decision),
    diverged: Boolean(Number(row.diverged) === 1 || row.diverged === true),
    activeConfidence:
      row.active_confidence !== null && row.active_confidence !== undefined ? Number(row.active_confidence) : null,
    shadowConfidence:
      row.shadow_confidence !== null && row.shadow_confidence !== undefined ? Number(row.shadow_confidence) : null,
    simulatedPnlDelta:
      row.simulated_pnl_delta !== null && row.simulated_pnl_delta !== undefined
        ? Number(row.simulated_pnl_delta)
        : null,
    provenance: row.provenance ? String(row.provenance) : 'LIVE_CYCLE_SHADOW_COMPARE',
    evidenceProvenance: evProv,
    datasetId: row.dataset_id ? String(row.dataset_id) : null,
    candleSource: row.candle_source ? String(row.candle_source) : null,
    evaluationHorizon: row.evaluation_horizon ? String(row.evaluation_horizon) : null,
    evaluatedAt: row.evaluated_at ? String(row.evaluated_at) : null,
    evidenceHash: row.evidence_hash ? String(row.evidence_hash) : null,
    counterfactualDetails: parseJsonSafe<Record<string, unknown>>(row.counterfactual_details_json, {}),
    details: parseJsonSafe<Record<string, unknown>>(row.details_json, {}),
    createdAt: String(row.created_at),
  };
}

function mapPendingDeltaRow(row: any): MindPendingDeltaRecord {
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    frozenCandidateId: row.frozen_candidate_id ? String(row.frozen_candidate_id) : null,
    sourceType: (row.source_type ? String(row.source_type) : 'SYSTEM_ADJUSTMENT') as MindPendingDeltaSourceType,
    sourceRefId: row.source_ref_id ? String(row.source_ref_id) : null,
    idempotencyKey: String(row.idempotency_key || row.id),
    proposedDeltas: parseJsonSafe<Record<string, number>>(row.proposed_deltas_json, {}),
    algorithmUsed: String(row.algorithm_used || 'SYSTEM_LEARNED'),
    avgNetScore: Number(row.avg_net_score ?? 0),
    changeReason: String(row.change_reason || ''),
    status: (row.status ? String(row.status) : 'PENDING') as MindPendingDeltaStatus,
    appliedToVersionId: row.applied_to_version_id ? String(row.applied_to_version_id) : null,
    resolutionNote: row.resolution_note ? String(row.resolution_note) : null,
    createdAt: String(row.created_at),
    appliedAt: row.applied_at ? String(row.applied_at) : null,
  };
}

export function queueMindSyncOutbox(
  eventType: string,
  aggregateId: string,
  payload: Record<string, unknown>,
  targetDb: Database.Database = db
): MindSyncOutboxRecord {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const payloadJson = JSON.stringify(payload);

  // Deduplicate exact identical PENDING events without discarding sequential state updates
  const existing = targetDb
    .prepare(
      `SELECT id, attempts, error_message, last_error_code, next_retry_at, last_attempt_at, created_at
       FROM pg_mind_sync_outbox
       WHERE status = 'PENDING' AND event_type = ? AND aggregate_id = ? AND payload_json = ?
       ORDER BY created_at ASC, rowid ASC
       LIMIT 1`
    )
    .get(eventType, aggregateId, payloadJson) as
    | {
        id: string;
        attempts: number;
        error_message: string | null;
        last_error_code: string | null;
        next_retry_at: string | null;
        last_attempt_at: string | null;
        created_at: string;
      }
    | undefined;
  if (existing) {
    return {
      id: existing.id,
      eventType,
      aggregateId,
      payloadJson: payload,
      status: 'PENDING',
      attempts: Number(existing.attempts ?? 0),
      errorMessage: existing.error_message,
      lastErrorCode: existing.last_error_code,
      nextRetryAt: existing.next_retry_at,
      lastAttemptAt: existing.last_attempt_at,
      createdAt: existing.created_at,
      processedAt: null,
    };
  }

  const id = generateLearningRecordId('OUTBOX');
  const createdAt = new Date().toISOString();

  targetDb
    .prepare(
      `INSERT INTO pg_mind_sync_outbox (
        id, event_type, aggregate_id, payload_json, status, attempts,
        error_message, next_retry_at, last_error_code, last_attempt_at, created_at, processed_at
      ) VALUES (?, ?, ?, ?, 'PENDING', 0, NULL, NULL, NULL, NULL, ?, NULL)`
    )
    .run(id, eventType, aggregateId, payloadJson, createdAt);

  return {
    id,
    eventType,
    aggregateId,
    payloadJson: payload,
    status: 'PENDING',
    attempts: 0,
    errorMessage: null,
    lastErrorCode: null,
    nextRetryAt: null,
    lastAttemptAt: null,
    createdAt,
    processedAt: null,
  };
}

export function getMindSyncOutboxStats(targetDb: Database.Database = db): {
  pending: number;
  processing: number;
  retrying: number;
  processed: number;
  failed: number;
  deadLetter: number;
  oldestPendingCreatedAt: string | null;
  oldestPendingAgeSec: number | null;
  avgSyncDurationMs: number | null;
  lastSyncDurationMs: number | null;
  successRatePct: number | null;
} {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const rows = targetDb
    .prepare(
      `SELECT status, CASE WHEN attempts > 0 THEN 1 ELSE 0 END AS has_attempts, COUNT(*) AS cnt
       FROM pg_mind_sync_outbox
       GROUP BY status, CASE WHEN attempts > 0 THEN 1 ELSE 0 END`
    )
    .all() as Array<{ status: string; has_attempts: number; cnt: number }>;
  const stats = {
    pending: 0,
    processing: 0,
    retrying: 0,
    processed: 0,
    failed: 0,
    deadLetter: 0,
    oldestPendingCreatedAt: null as string | null,
    oldestPendingAgeSec: null as number | null,
    avgSyncDurationMs: null as number | null,
    lastSyncDurationMs: null as number | null,
    successRatePct: null as number | null,
  };
  for (const r of rows) {
    const cnt = Number(r.cnt || 0);
    if (r.status === 'PENDING') {
      stats.pending += cnt;
      if (Number(r.has_attempts || 0) > 0) stats.retrying += cnt;
    } else if (r.status === 'PROCESSING') {
      stats.processing += cnt;
    } else if (r.status === 'PROCESSED') {
      stats.processed += cnt;
    } else if (r.status === 'DEAD_LETTER') {
      stats.deadLetter += cnt;
      stats.failed += cnt;
    } else if (r.status === 'FAILED') {
      stats.failed += cnt;
    }
  }

  const oldestRow = targetDb
    .prepare(
      `SELECT created_at FROM pg_mind_sync_outbox
       WHERE status IN ('PENDING', 'PROCESSING')
       ORDER BY created_at ASC LIMIT 1`
    )
    .get() as { created_at?: string } | undefined;
  if (oldestRow?.created_at) {
    stats.oldestPendingCreatedAt = String(oldestRow.created_at);
    const parsedMs = Date.parse(stats.oldestPendingCreatedAt);
    if (Number.isFinite(parsedMs)) {
      stats.oldestPendingAgeSec = Math.max(0, Math.round((Date.now() - parsedMs) / 1000));
    }
  }

  const latencyRow = targetDb
    .prepare(
      `SELECT AVG(sync_duration_ms) AS avg_ms,
              (SELECT sync_duration_ms FROM pg_mind_sync_outbox
               WHERE status = 'PROCESSED' AND sync_duration_ms IS NOT NULL
               ORDER BY processed_at DESC LIMIT 1) AS last_ms
       FROM pg_mind_sync_outbox
       WHERE status = 'PROCESSED' AND sync_duration_ms IS NOT NULL`
    )
    .get() as { avg_ms?: number | null; last_ms?: number | null } | undefined;
  if (latencyRow && latencyRow.avg_ms !== null && latencyRow.avg_ms !== undefined && Number.isFinite(Number(latencyRow.avg_ms))) {
    stats.avgSyncDurationMs = Math.round(Number(latencyRow.avg_ms));
  }
  if (latencyRow && latencyRow.last_ms !== null && latencyRow.last_ms !== undefined && Number.isFinite(Number(latencyRow.last_ms))) {
    stats.lastSyncDurationMs = Math.round(Number(latencyRow.last_ms));
  }

  const terminalTotal = stats.processed + stats.failed;
  if (terminalTotal > 0) {
    stats.successRatePct = Number(((stats.processed / terminalTotal) * 100).toFixed(1));
  }

  return stats;
}

export function getLastMindSyncWatermark(targetDb: Database.Database = db): {
  lastSyncedAt: string | null;
  updatedAt: string | null;
  metadata: Record<string, unknown>;
} {
  try {
    ensureMindLearningSqliteSchemaOn(targetDb);
    const row = targetDb
      .prepare(`SELECT last_synced_at, sync_metadata, updated_at FROM pg_mind_sync_state WHERE state_key = 'MIND_LEARNING_WATERMARK' LIMIT 1`)
      .get() as { last_synced_at?: string; sync_metadata?: string; updated_at?: string } | undefined;
    if (!row) return { lastSyncedAt: null, updatedAt: null, metadata: {} };
    return {
      lastSyncedAt: row.last_synced_at ?? null,
      updatedAt: row.updated_at ?? null,
      metadata: parseJsonSafe<Record<string, unknown>>(row.sync_metadata, {}),
    };
  } catch {
    return { lastSyncedAt: null, updatedAt: null, metadata: {} };
  }
}

export function listOutboxFailures(limit = 50, targetDb: Database.Database = db): MindSyncOutboxRecord[] {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = targetDb
    .prepare(
      `SELECT * FROM pg_mind_sync_outbox
       WHERE status IN ('FAILED', 'DEAD_LETTER') OR (status = 'PENDING' AND attempts > 0)
       ORDER BY COALESCE(last_attempt_at, created_at) DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    eventType: String(r.event_type),
    aggregateId: String(r.aggregate_id),
    payloadJson: parseJsonSafe<Record<string, unknown>>(r.payload_json, {}),
    status: String(r.status) as MindSyncOutboxRecord['status'],
    attempts: Number(r.attempts || 0),
    errorMessage: r.error_message ? String(r.error_message) : null,
    lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
    nextRetryAt: r.next_retry_at ? String(r.next_retry_at) : null,
    lastAttemptAt: r.last_attempt_at ? String(r.last_attempt_at) : null,
    processingStartedAt: r.processing_started_at ? String(r.processing_started_at) : null,
    processingWorkerId: r.processing_worker_id ? String(r.processing_worker_id) : null,
    syncDurationMs:
      r.sync_duration_ms !== null && r.sync_duration_ms !== undefined ? Number(r.sync_duration_ms) : null,
    createdAt: String(r.created_at),
    processedAt: r.processed_at ? String(r.processed_at) : null,
  }));
}

export function requeueFailedOutboxEntries(limit = 50, targetDb: Database.Database = db): number {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const info = targetDb
    .prepare(
      `UPDATE pg_mind_sync_outbox
       SET status = 'PENDING', next_retry_at = NULL, processing_started_at = NULL, processing_worker_id = NULL
       WHERE id IN (
         SELECT id FROM pg_mind_sync_outbox
         WHERE status IN ('FAILED', 'DEAD_LETTER')
         ORDER BY created_at ASC
         LIMIT ?
       )`
    )
    .run(safeLimit);
  return info.changes;
}

export function recoverStaleProcessingOutboxEntries(
  staleAfterMs = 120_000,
  targetDb: Database.Database = db,
  nowMs = Date.now()
): number {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const cutoffIso = new Date(nowMs - Math.max(5_000, staleAfterMs)).toISOString();
  const info = targetDb
    .prepare(
      `UPDATE pg_mind_sync_outbox
       SET status = 'PENDING',
           next_retry_at = NULL,
           processing_started_at = NULL,
           processing_worker_id = NULL,
           error_message = COALESCE(error_message, 'RECOVERED_FROM_STALE_PROCESSING_LEASE')
       WHERE status = 'PROCESSING'
         AND (processing_started_at IS NULL OR processing_started_at <= ?)`
    )
    .run(cutoffIso);
  return info.changes;
}

export function computeOutboxBackoffMs(
  attemptCount: number,
  options?: { jitter?: boolean; deterministicRandom?: number }
): number {
  const safeAttempt = Math.max(1, Math.min(10, Math.floor(attemptCount)));
  const base = Math.min(300_000, 5_000 * 2 ** (safeAttempt - 1));
  if (options?.jitter === false) return base;
  const rand =
    typeof options?.deterministicRandom === 'number' && Number.isFinite(options.deterministicRandom)
      ? Math.max(0, Math.min(1, options.deterministicRandom))
      : Math.random();
  // Bounded ±20% decorrelated jitter to prevent synchronized thundering herd retries
  const jitterFactor = 0.8 + rand * 0.4;
  return Math.max(1_000, Math.min(300_000, Math.round(base * jitterFactor)));
}

export function getLearningMigrationStatus(targetDb: Database.Database = db): {
  sqliteSchemaVersion: string;
  sqliteOutboxProcessingReady: boolean;
  missingSqliteTables: string[];
  migrationScripts: string[];
} {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const expectedTables = [
    'pg_mind_weight_versions',
    'pg_mind_reward_evaluations',
    'pg_mind_shadow_comparisons',
    'pg_mind_stress_simulations',
    'pg_mind_learning_memory',
    'pg_mind_sync_outbox',
    'pg_mind_sync_state',
    'pg_mind_validation_runs',
    'pg_mind_challenger_reviews',
    'pg_mind_drift_events',
    'pg_mind_pending_deltas',
    'pg_mind_mirror_errors',
  ];
  const existing = new Set(
    (
      targetDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'pg_mind_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );
  const missingSqliteTables = expectedTables.filter((t) => !existing.has(t));
  const outboxCols = new Set(
    (targetDb.prepare(`PRAGMA table_info(pg_mind_sync_outbox)`).all() as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  const sqliteOutboxProcessingReady =
    outboxCols.has('processing_started_at') &&
    outboxCols.has('processing_worker_id') &&
    outboxCols.has('sync_duration_ms');
  return {
    sqliteSchemaVersion: sqliteOutboxProcessingReady ? 'V7_05_OUTBOX_PROCESSING' : 'V6_04_LEGACY',
    sqliteOutboxProcessingReady,
    missingSqliteTables,
    migrationScripts: [
      '01_readonly_precheck_diagnostic.sql',
      '02_corrected_production_migration.sql',
      '03_shadow_candidate_freeze_and_pending_queue.sql',
      '04_v6_outbox_calibration_lifecycle_hardening.sql',
      '05_v7_outbox_processing_state_and_metrics.sql',
    ],
  };
}

function extractPgErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return String((err as { code: string }).code).slice(0, 60);
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const prefixMatch = msg.match(/^([A-Z][A-Z0-9_]{2,48}):/);
  if (prefixMatch) return prefixMatch[1];
  if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|TIMEOUT/i.test(msg)) return 'PG_CONNECTION_UNAVAILABLE';
  return 'PG_OUTBOX_EXEC_ERROR';
}

export interface ProcessOutboxOptions {
  respectBackoff?: boolean;
  nowMs?: number;
  deadLetterOnExhaustion?: boolean;
  workerId?: string;
}

let outboxProcessingChain: Promise<void> = Promise.resolve();

export async function processMindSyncOutbox(
  pool: Pool,
  targetDb: Database.Database = db,
  batchSize = 50,
  options?: ProcessOutboxOptions
): Promise<{ processed: number; failed: number }> {
  let result = { processed: 0, failed: 0 };
  const runTask = async (): Promise<void> => {
    result = await processMindSyncOutboxInternal(pool, targetDb, batchSize, options);
  };
  const next = outboxProcessingChain.then(runTask, runTask);
  outboxProcessingChain = next.catch(() => undefined);
  await next;
  return result;
}

async function processMindSyncOutboxInternal(
  pool: Pool,
  targetDb: Database.Database,
  batchSize: number,
  options?: ProcessOutboxOptions
): Promise<{ processed: number; failed: number }> {
  ensureMindLearningSqliteSchemaOn(targetDb);
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const workerId = options?.workerId || `OUTBOX-WORKER-${process.pid}`;

  // Recover any stale mid-flight PROCESSING leases left over from an unexpected crash or restart
  recoverStaleProcessingOutboxEntries(120_000, targetDb, nowMs);

  const rows = (
    options?.respectBackoff
      ? targetDb
          .prepare(
            `SELECT * FROM pg_mind_sync_outbox
             WHERE status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?)
             ORDER BY created_at ASC, rowid ASC
             LIMIT ?`
          )
          .all(nowIso, batchSize)
      : targetDb
          .prepare(
            `SELECT * FROM pg_mind_sync_outbox
             WHERE status = 'PENDING'
             ORDER BY created_at ASC, rowid ASC
             LIMIT ?`
          )
          .all(batchSize)
  ) as Array<{
    id: string;
    event_type: string;
    aggregate_id: string;
    payload_json: string;
    attempts: number;
    created_at: string;
  }>;

  let processed = 0;
  let failed = 0;
  let totalDurationMs = 0;

  for (const row of rows) {
    const claimStartIso = new Date().toISOString();
    const opStartedMs = Date.now();
    const claimInfo = targetDb
      .prepare(
        `UPDATE pg_mind_sync_outbox
         SET status = 'PROCESSING',
             processing_started_at = ?,
             processing_worker_id = ?,
             last_attempt_at = ?
         WHERE id = ? AND status = 'PENDING'`
      )
      .run(claimStartIso, workerId, claimStartIso, row.id);
    if (claimInfo.changes !== 1) continue;

    try {
      const payload = parseJsonSafe<Record<string, unknown>>(row.payload_json, {});

      if (row.event_type === 'MIND_WEIGHT_VERSION_SAVED') {
        const safeStress = await resolvePgSafeStressSimId(pool, payload.lastStressSimId as string | null, targetDb);
        let insertStatus = String(payload.status || 'SHADOW');
        if (insertStatus === 'ACTIVE') {
          const activePg = await pool.query(
            `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2 LIMIT 1`,
            [payload.mindId, payload.id]
          );
          if (activePg.rows.length > 0) {
            console.warn(
              `[MindLearningPG] Outbox ACTIVE version ${String(payload.id)} for ${String(payload.mindId)} quarantined as SHADOW (existing ACTIVE=${String(activePg.rows[0].id)} preserved).`
            );
            insertStatus = 'SHADOW';
          }
        }
        await pool.query(
          `INSERT INTO pg_mind_weight_versions (
            id, mind_id, version_number, parent_version_id, status,
            lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
            weights_json, bounds_json,
            reward_score_at_save, last_stress_sim_id, mgr003_cleared, mgr004_cleared,
            is_frozen, frozen_at, evidence_target_evals, evidence_target_comparisons,
            sha256_hash, change_reason, promoted_by, created_at, promoted_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$18,$19::timestamptz,$20,$21,$22,$23,$24,$25::timestamptz,$26::timestamptz)
          ON CONFLICT DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.versionNumber,
            payload.parentVersionId ?? null,
            insertStatus,
            payload.lifecycleState ?? inferLifecycleFromStatus(insertStatus as MindWeightVersionStatus),
            payload.validationRunId ?? null,
            payload.challengerVerdict ?? null,
            payload.challengerRunId ?? null,
            payload.driftState ?? 'NORMAL',
            payload.provenance ?? 'SYSTEM_LEARNED',
            toJsonText(payload.weights),
            toJsonText(payload.bounds),
            Number(payload.rewardScoreAtSave ?? 0),
            safeStress,
            Boolean(payload.mgr003Cleared),
            Boolean(payload.mgr004Cleared),
            Boolean(payload.isFrozen ?? (insertStatus === 'SHADOW' || insertStatus === 'STRESS_PASSED')),
            toOptionalIsoTimestamp(payload.frozenAt),
            Number(payload.evidenceTargetEvals ?? 15) || 15,
            Number(payload.evidenceTargetComparisons ?? 10) || 10,
            String(payload.sha256Hash || ''),
            String(payload.changeReason || ''),
            payload.promotedBy ?? null,
            toIsoTimestamp(payload.createdAt),
            toOptionalIsoTimestamp(payload.promotedAt),
          ]
        );
      } else if (row.event_type === 'MIND_WEIGHT_STATUS_UPDATED') {
        const pgTargetId =
          (await ensureWeightVersionInPg(pool, String(payload.id), targetDb)) || String(payload.id);
        const safeStress = await resolvePgSafeStressSimId(pool, payload.lastStressSimId as string | null, targetDb);
        const targetStatus = String(payload.status || '');
        const preventRegressionGuard =
          targetStatus === 'SHADOW' || targetStatus === 'STRESS_PASSED'
            ? ` AND status NOT IN ('ACTIVE', 'ARCHIVED', 'ROLLED_BACK')`
            : '';
        await pool.query(
          `UPDATE pg_mind_weight_versions
           SET status = $1,
               lifecycle_state = COALESCE($2, lifecycle_state),
               validation_run_id = COALESCE($3, validation_run_id),
               challenger_verdict = COALESCE($4, challenger_verdict),
               challenger_run_id = COALESCE($5, challenger_run_id),
               drift_state = COALESCE($6, drift_state),
               last_stress_sim_id = COALESCE($7, last_stress_sim_id),
               mgr003_cleared = COALESCE($8, mgr003_cleared),
               mgr004_cleared = COALESCE($9, mgr004_cleared),
               is_frozen = COALESCE($10, is_frozen),
               frozen_at = COALESCE($11::timestamptz, frozen_at),
               promoted_by = COALESCE($12, promoted_by),
               promoted_at = COALESCE($13::timestamptz, promoted_at),
               change_reason = COALESCE($14, change_reason)
           WHERE id = $15${preventRegressionGuard}`,
          [
            payload.status,
            payload.lifecycleState ?? null,
            payload.validationRunId ?? null,
            payload.challengerVerdict ?? null,
            payload.challengerRunId ?? null,
            payload.driftState ?? null,
            safeStress,
            payload.mgr003Cleared ?? null,
            payload.mgr004Cleared ?? null,
            payload.isFrozen ?? null,
            toOptionalIsoTimestamp(payload.frozenAt),
            payload.promotedBy ?? null,
            toOptionalIsoTimestamp(payload.promotedAt),
            payload.changeReason ?? null,
            pgTargetId,
          ]
        );
      } else if (row.event_type === 'MIND_WEIGHT_PROMOTED') {
        const pgCandidateId =
          (await ensureWeightVersionInPg(pool, String(payload.candidateVersionId), targetDb)) ||
          String(payload.candidateVersionId);
        await runPgClientTransaction(pool, async (client) => {
          await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ARCHIVED',
                 lifecycle_state = 'ARCHIVED',
                 is_frozen = FALSE
             WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
            [payload.mindId, pgCandidateId]
          );
          let promoRes = await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ACTIVE',
                 lifecycle_state = 'PROMOTED',
                 is_frozen = FALSE,
                 validation_run_id = COALESCE($1, validation_run_id),
                 challenger_run_id = COALESCE($2, challenger_run_id),
                 challenger_verdict = COALESCE($3, challenger_verdict),
                 mgr003_cleared = $4,
                 mgr004_cleared = $5,
                 promoted_by = $6,
                 promoted_at = $7::timestamptz
             WHERE id = $8 AND mind_id = $9`,
            [
              payload.validationRunId ?? null,
              payload.challengerRunId ?? null,
              payload.challengerVerdict ?? null,
              Boolean(payload.mgr003Cleared),
              Boolean(payload.mgr004Cleared),
              payload.promotedBy ?? null,
              toIsoTimestamp(payload.promotedAt),
              pgCandidateId,
              payload.mindId,
            ]
          );
          if ((promoRes.rowCount ?? 0) === 0 && payload.candidateVersionNumber !== null && payload.candidateVersionNumber !== undefined) {
            promoRes = await client.query(
              `UPDATE pg_mind_weight_versions
               SET status = 'ACTIVE',
                   lifecycle_state = 'PROMOTED',
                   validation_run_id = COALESCE($1, validation_run_id),
                   challenger_run_id = COALESCE($2, challenger_run_id),
                   challenger_verdict = COALESCE($3, challenger_verdict),
                   mgr003_cleared = $4,
                   mgr004_cleared = $5,
                   promoted_by = $6,
                   promoted_at = $7::timestamptz
               WHERE mind_id = $8 AND version_number = $9`,
              [
                payload.validationRunId ?? null,
                payload.challengerRunId ?? null,
                payload.challengerVerdict ?? null,
                Boolean(payload.mgr003Cleared),
                Boolean(payload.mgr004Cleared),
                payload.promotedBy ?? null,
                toIsoTimestamp(payload.promotedAt),
                payload.mindId,
                Number(payload.candidateVersionNumber),
              ]
            );
          }
          if ((promoRes.rowCount ?? 0) === 0) {
            throw new Error(
              `PG_OUTBOX_PROMOTION_ZERO_ROWS: لم يتم العثور على الإصدار (${payload.mindId} ${pgCandidateId}) للترقية.`
            );
          }
        });
      } else if (row.event_type === 'MIND_WEIGHT_ROLLED_BACK') {
        const pgCurrentId =
          (await ensureWeightVersionInPg(pool, String(payload.currentActiveVersionId), targetDb)) ||
          String(payload.currentActiveVersionId);
        const pgTargetId =
          (await ensureWeightVersionInPg(pool, String(payload.targetVersionId), targetDb)) ||
          String(payload.targetVersionId);
        const rollbackNote = `${String(payload.reason || '')} [Rolled back by ${String(payload.actorId || '')} at ${String(payload.nowIso || '')}]`;

        await runPgClientTransaction(pool, async (client) => {
          const rbRes = await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ROLLED_BACK',
                 lifecycle_state = 'ROLLED_BACK',
                 change_reason = $1
             WHERE id = $2 AND mind_id = $3`,
            [rollbackNote, pgCurrentId, payload.mindId]
          );
          if ((rbRes.rowCount ?? 0) === 0 && payload.currentVersionNumber !== null && payload.currentVersionNumber !== undefined) {
            await client.query(
              `UPDATE pg_mind_weight_versions
               SET status = 'ROLLED_BACK',
                   lifecycle_state = 'ROLLED_BACK',
                   change_reason = $1
               WHERE mind_id = $2 AND version_number = $3`,
              [rollbackNote, payload.mindId, Number(payload.currentVersionNumber)]
            );
          }

          await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ARCHIVED',
                 lifecycle_state = 'ARCHIVED'
             WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
            [payload.mindId, pgTargetId]
          );

          let restoreRes = await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ACTIVE',
                 lifecycle_state = 'ACTIVE',
                 promoted_by = $1,
                 promoted_at = $2::timestamptz
             WHERE id = $3 AND mind_id = $4`,
            [payload.actorId ?? null, toIsoTimestamp(payload.nowIso), pgTargetId, payload.mindId]
          );
          if ((restoreRes.rowCount ?? 0) === 0 && payload.targetVersionNumber !== null && payload.targetVersionNumber !== undefined) {
            restoreRes = await client.query(
              `UPDATE pg_mind_weight_versions
               SET status = 'ACTIVE',
                   lifecycle_state = 'ACTIVE',
                   promoted_by = $1,
                   promoted_at = $2::timestamptz
               WHERE mind_id = $3 AND version_number = $4`,
              [payload.actorId ?? null, toIsoTimestamp(payload.nowIso), payload.mindId, Number(payload.targetVersionNumber)]
            );
          }
          if ((restoreRes.rowCount ?? 0) === 0) {
            throw new Error(
              `PG_OUTBOX_ROLLBACK_ZERO_ROWS: لم يتم العثور على الإصدار المستهدف (${payload.mindId} ${pgTargetId}) للاستعادة.`
            );
          }
        });
      } else if (row.event_type === 'MIND_STRESS_SIM_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_stress_simulations (
            id, mind_id, candidate_version_id, scenario_code, scenario_label,
            passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
            cost_multiplier, provenance, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.candidateVersionId,
            payload.scenarioCode,
            payload.scenarioLabel,
            Boolean(payload.passed),
            Number(payload.worstDrawdownPct || 0),
            Number(payload.worstLossUsd || 0),
            Boolean(payload.riskCapBreached),
            Number(payload.costMultiplier || 3.0),
            payload.provenance ?? 'SYNTHETIC_SCENARIO',
            toJsonText(payload.details),
            toIsoTimestamp(payload.createdAt),
          ]
        );
      } else if (row.event_type === 'MIND_REWARD_EVAL_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_reward_evaluations (
            id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
            reward_points, penalty_points, net_score, outcome_pnl, regime_label,
            metrics_json, component_scores_json, outcome_classification, causal_attribution_weight,
            reason, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.sourceType,
            payload.sourceRefId,
            payload.weightVersionId ?? null,
            payload.evaluationMode || 'SHADOW',
            Number(payload.rewardPoints || 0),
            Number(payload.penaltyPoints || 0),
            Number(payload.netScore || 0),
            payload.outcomePnl !== null && payload.outcomePnl !== undefined ? Number(payload.outcomePnl) : null,
            payload.regimeLabel ?? null,
            toJsonText(payload.metrics),
            toJsonText(payload.componentScores ?? {}),
            payload.outcomeClassification ?? null,
            payload.causalAttributionWeight ?? null,
            payload.reason || '',
            toIsoTimestamp(payload.createdAt),
          ]
        );
      } else if (row.event_type === 'MIND_SHADOW_CMP_SAVED') {
        const pgActiveId = await ensureWeightVersionInPg(pool, String(payload.activeVersionId), targetDb);
        const pgShadowId = await ensureWeightVersionInPg(pool, String(payload.shadowVersionId), targetDb);
        if (!pgActiveId || !pgShadowId) {
          throw new Error(
            `PG_OUTBOX_SHADOW_CMP_VERSION_MISSING: تعذر مطابقة active(${String(payload.activeVersionId)}) أو shadow(${String(payload.shadowVersionId)}) في PostgreSQL.`
          );
        }
        await pool.query(
          `INSERT INTO pg_mind_shadow_comparisons (
            id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
            active_decision, shadow_decision, diverged, active_confidence,
            shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz)
          ON CONFLICT (id) DO UPDATE SET
            simulated_pnl_delta = COALESCE(EXCLUDED.simulated_pnl_delta, pg_mind_shadow_comparisons.simulated_pnl_delta),
            counterfactual_details_json = CASE
              WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
                THEN EXCLUDED.counterfactual_details_json
              ELSE pg_mind_shadow_comparisons.counterfactual_details_json
            END,
            provenance = CASE
              WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
                THEN EXCLUDED.provenance
              ELSE pg_mind_shadow_comparisons.provenance
            END`,
          [
            payload.id,
            payload.mindId,
            payload.cycleOrTradeId,
            pgActiveId,
            pgShadowId,
            payload.activeDecision,
            payload.shadowDecision,
            Boolean(payload.diverged),
            payload.activeConfidence ?? null,
            payload.shadowConfidence ?? null,
            payload.simulatedPnlDelta ?? null,
            payload.provenance ?? 'LIVE_CYCLE_SHADOW_COMPARE',
            toJsonText(payload.counterfactualDetails ?? {}),
            toJsonText(payload.details),
            toIsoTimestamp(payload.createdAt),
          ]
        );
      } else if (row.event_type === 'MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED') {
        const targetId = String(payload.id || row.aggregate_id);
        const updRes = await pool.query(
          `UPDATE pg_mind_shadow_comparisons
           SET simulated_pnl_delta = COALESCE($1, simulated_pnl_delta),
               counterfactual_details_json = $2::jsonb,
               provenance = $3
           WHERE id = $4`,
          [
            payload.simulatedPnlDelta ?? null,
            toJsonText(payload.counterfactualDetails ?? {}, '{}'),
            String(payload.provenance ?? 'DETERMINISTIC_BAR_REPLAY'),
            targetId,
          ]
        );
        if ((updRes.rowCount ?? 0) === 0) {
          const localCmp = targetDb
            .prepare(`SELECT * FROM pg_mind_shadow_comparisons WHERE id = ? LIMIT 1`)
            .get(targetId) as Record<string, unknown> | undefined;
          if (localCmp) {
            const pgActiveId = await ensureWeightVersionInPg(pool, String(localCmp.active_version_id), targetDb);
            const pgShadowId = await ensureWeightVersionInPg(pool, String(localCmp.shadow_version_id), targetDb);
            if (pgActiveId && pgShadowId) {
              await pool.query(
                `INSERT INTO pg_mind_shadow_comparisons (
                  id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
                  active_decision, shadow_decision, diverged, active_confidence,
                  shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json, details_json, created_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz)
                ON CONFLICT (id) DO UPDATE SET
                  simulated_pnl_delta = COALESCE(EXCLUDED.simulated_pnl_delta, pg_mind_shadow_comparisons.simulated_pnl_delta),
                  counterfactual_details_json = EXCLUDED.counterfactual_details_json,
                  provenance = EXCLUDED.provenance`,
                [
                  String(localCmp.id),
                  String(localCmp.mind_id),
                  String(localCmp.cycle_or_trade_id),
                  pgActiveId,
                  pgShadowId,
                  String(localCmp.active_decision),
                  String(localCmp.shadow_decision),
                  Number(localCmp.diverged) === 1 || localCmp.diverged === true,
                  localCmp.active_confidence !== null && localCmp.active_confidence !== undefined
                    ? Number(localCmp.active_confidence)
                    : null,
                  localCmp.shadow_confidence !== null && localCmp.shadow_confidence !== undefined
                    ? Number(localCmp.shadow_confidence)
                    : null,
                  payload.simulatedPnlDelta ?? localCmp.simulated_pnl_delta ?? null,
                  String(payload.provenance ?? localCmp.provenance ?? 'DETERMINISTIC_BAR_REPLAY'),
                  toJsonText(payload.counterfactualDetails ?? localCmp.counterfactual_details_json ?? {}, '{}'),
                  toJsonText(localCmp.details_json ?? '{}', '{}'),
                  toIsoTimestamp(localCmp.created_at),
                ]
              );
            }
          }
        }
      } else if (row.event_type === 'MIND_MEMORY_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_learning_memory (
            id, mind_id, memory_type, memory_key, memory_value,
            memory_category, evidence_status, confidence, regime, session_name, error_class,
            source_decision_id, related_version_ids_json, evidence_ids_json, expires_at,
            conflict_flag, stale_flag, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz,$16,$17,$18::timestamptz,$19::timestamptz)
          ON CONFLICT (mind_id, memory_type, memory_key) DO UPDATE SET
            memory_value = EXCLUDED.memory_value,
            memory_category = EXCLUDED.memory_category,
            evidence_status = EXCLUDED.evidence_status,
            confidence = EXCLUDED.confidence,
            regime = COALESCE(EXCLUDED.regime, pg_mind_learning_memory.regime),
            session_name = COALESCE(EXCLUDED.session_name, pg_mind_learning_memory.session_name),
            error_class = COALESCE(EXCLUDED.error_class, pg_mind_learning_memory.error_class),
            source_decision_id = COALESCE(EXCLUDED.source_decision_id, pg_mind_learning_memory.source_decision_id),
            related_version_ids_json = EXCLUDED.related_version_ids_json,
            evidence_ids_json = EXCLUDED.evidence_ids_json,
            expires_at = EXCLUDED.expires_at,
            conflict_flag = EXCLUDED.conflict_flag,
            stale_flag = EXCLUDED.stale_flag,
            updated_at = EXCLUDED.updated_at`,
          [
            payload.id,
            payload.mindId,
            payload.memoryType,
            payload.memoryKey,
            toJsonText(payload.memoryValue),
            payload.memoryCategory ?? 'EPISODIC_DECISION',
            payload.evidenceStatus ?? 'HYPOTHESIS',
            Number(payload.confidence ?? 0.5),
            payload.regime ?? null,
            payload.sessionName ?? null,
            payload.errorClass ?? null,
            payload.sourceDecisionId ?? null,
            toJsonText(payload.relatedVersionIds ?? [], '[]'),
            toJsonText(payload.evidenceIds ?? [], '[]'),
            toOptionalIsoTimestamp(payload.expiresAt),
            Boolean(payload.conflictFlag),
            Boolean(payload.staleFlag),
            toIsoTimestamp(payload.createdAt),
            toIsoTimestamp(payload.updatedAt),
          ]
        );
      } else if (row.event_type === 'MIND_VALIDATION_RUN_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_validation_runs (
            id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
            p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
            cost_stress_passed, reproducibility_hash, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.candidateVersionId,
            payload.baselineVersionId ?? null,
            Boolean(payload.passed),
            Number(payload.sampleSize || 0),
            Number(payload.pairedCount || 0),
            payload.pValue ?? null,
            payload.fdrQValue ?? null,
            payload.ciLow ?? null,
            payload.ciHigh ?? null,
            payload.wilcoxonStat ?? null,
            payload.dsr ?? null,
            payload.pbo ?? null,
            payload.brierScore ?? null,
            payload.ece ?? null,
            Boolean(payload.costStressPassed),
            String(payload.reproducibilityHash || ''),
            toJsonText(payload.details),
            toIsoTimestamp(payload.createdAt),
          ]
        );
      } else if (row.event_type === 'MIND_CHALLENGER_REVIEW_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_challenger_reviews (
            id, mind_id, candidate_version_id, verdict, risk_flags_json,
            concentration_score, single_weight_sensitivity, cost_collapse_flag,
            temporal_instability_score, leakage_flags_json, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.candidateVersionId,
            payload.verdict,
            toJsonText(payload.riskFlags ?? [], '[]'),
            Number(payload.concentrationScore || 0),
            Number(payload.singleWeightSensitivity || 0),
            Boolean(payload.costCollapseFlag),
            Number(payload.temporalInstabilityScore || 0),
            toJsonText(payload.leakageFlags ?? [], '[]'),
            toJsonText(payload.details),
            toIsoTimestamp(payload.createdAt),
          ]
        );
      } else if (row.event_type === 'MIND_DRIFT_EVENT_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_drift_events (
            id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
            calibration_decay, data_quality_score, action_taken, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.driftState,
            payload.psiScore ?? null,
            payload.ksStat ?? null,
            payload.rewardDriftZ ?? null,
            payload.calibrationDecay ?? null,
            payload.dataQualityScore ?? null,
            String(payload.actionTaken || ''),
            toJsonText(payload.details),
            toIsoTimestamp(payload.createdAt),
          ]
        );
      } else if (row.event_type === 'MIND_PENDING_DELTA_SAVED') {
        await pool.query(
          `INSERT INTO pg_mind_pending_deltas (
            id, mind_id, frozen_candidate_id, source_type, source_ref_id, idempotency_key,
            proposed_deltas_json, algorithm_used, avg_net_score, change_reason,
            status, applied_to_version_id, resolution_note, created_at, applied_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15::timestamptz)
          ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            payload.id,
            payload.mindId,
            payload.frozenCandidateId ?? null,
            payload.sourceType ?? 'SYSTEM_ADJUSTMENT',
            payload.sourceRefId ?? null,
            String(payload.idempotencyKey || payload.id),
            toJsonText(payload.proposedDeltas, '{}'),
            String(payload.algorithmUsed || 'SYSTEM_LEARNED'),
            Number(payload.avgNetScore ?? 0),
            String(payload.changeReason || ''),
            String(payload.status || 'PENDING'),
            payload.appliedToVersionId ?? null,
            payload.resolutionNote ?? null,
            toIsoTimestamp(payload.createdAt),
            toOptionalIsoTimestamp(payload.appliedAt),
          ]
        );
      } else if (row.event_type === 'MIND_PENDING_DELTA_BATCH_UPDATED') {
        const ids = Array.isArray(payload.deltaIds) ? payload.deltaIds.map(String) : [];
        if (ids.length > 0) {
          await pool.query(
            `UPDATE pg_mind_pending_deltas
             SET status = $1,
                 applied_to_version_id = COALESCE($2, applied_to_version_id),
                 resolution_note = COALESCE($3, resolution_note),
                 applied_at = COALESCE($4::timestamptz, applied_at)
             WHERE mind_id = $5 AND id = ANY($6::text[]) AND status = 'PENDING'`,
            [
              String(payload.targetStatus || 'APPLIED'),
              payload.appliedToVersionId ?? null,
              payload.resolutionNote ?? null,
              toIsoTimestamp(payload.appliedAt),
              payload.mindId,
              ids,
            ]
          );
        }
      } else {
        throw new Error(`UNKNOWN_OUTBOX_EVENT_TYPE: ${row.event_type}`);
      }

      // Mark local outbox as PROCESSED strictly AFTER PostgreSQL confirmation
      const processedAtIso = new Date().toISOString();
      const syncDurationMs = Math.max(1, Date.now() - opStartedMs);
      totalDurationMs += syncDurationMs;
      targetDb
        .prepare(
          `UPDATE pg_mind_sync_outbox
           SET status = 'PROCESSED', processed_at = ?, attempts = attempts + 1, error_message = NULL,
               last_error_code = NULL, next_retry_at = NULL, last_attempt_at = ?,
               processing_started_at = NULL, processing_worker_id = NULL, sync_duration_ms = ?
           WHERE id = ? AND status = 'PROCESSING'`
        )
        .run(processedAtIso, processedAtIso, syncDurationMs, row.id);

      // Mirror processed outbox record to PostgreSQL
      await pool
        .query(
          `INSERT INTO pg_mind_sync_outbox (
            id, event_type, aggregate_id, payload_json, status, attempts, error_message,
            processing_started_at, processing_worker_id, sync_duration_ms, created_at, processed_at
          ) VALUES ($1,$2,$3,$4::jsonb,'PROCESSED',$5,NULL,NULL,NULL,$6,$7::timestamptz,$8::timestamptz)
          ON CONFLICT (id) DO UPDATE SET
            status = 'PROCESSED',
            sync_duration_ms = COALESCE(EXCLUDED.sync_duration_ms, pg_mind_sync_outbox.sync_duration_ms),
            processed_at = EXCLUDED.processed_at`,
          [
            row.id,
            row.event_type,
            row.aggregate_id,
            row.payload_json,
            row.attempts + 1,
            syncDurationMs,
            toIsoTimestamp(row.created_at),
            processedAtIso,
          ]
        )
        .catch(() => undefined);

      processed += 1;
    } catch (err: unknown) {
      failed += 1;
      const errMsg = sanitizeMirrorErrorText(err);
      const errCode = extractPgErrorCode(err);
      const newAttempts = row.attempts + 1;
      const attemptAtIso = new Date(nowMs).toISOString();
      const failDurationMs = Math.max(1, Date.now() - opStartedMs);
      const exhaustStatus = options?.deadLetterOnExhaustion ? 'DEAD_LETTER' : newAttempts >= 6 ? 'DEAD_LETTER' : 'FAILED';
      const nextStatus = newAttempts >= 5 ? exhaustStatus : 'PENDING';
      const nextRetryAtIso =
        nextStatus === 'PENDING' ? new Date(nowMs + computeOutboxBackoffMs(newAttempts)).toISOString() : null;

      targetDb
        .prepare(
          `UPDATE pg_mind_sync_outbox
           SET attempts = ?, error_message = ?, last_error_code = ?, last_attempt_at = ?,
               next_retry_at = ?, status = ?, processing_started_at = NULL, processing_worker_id = NULL,
               sync_duration_ms = ?
           WHERE id = ?`
        )
        .run(
          newAttempts,
          errMsg,
          errCode,
          attemptAtIso,
          nextRetryAtIso,
          nextStatus,
          failDurationMs,
          row.id
        );

      if (nextStatus === 'FAILED' || nextStatus === 'DEAD_LETTER') {
        recordLearningMirrorFailure(
          err,
          {
            source: nextStatus === 'DEAD_LETTER' ? 'OUTBOX_DEAD_LETTER' : 'OUTBOX_MAX_RETRIES',
            errorCode: errCode,
            context: {
              outboxId: row.id,
              eventType: row.event_type,
              aggregateId: row.aggregate_id,
              attempts: newAttempts,
              status: nextStatus,
            },
          },
          targetDb
        );
      }
    }
  }

  // Update sync watermark with latency & success rate telemetry
  if (processed > 0 || failed > 0) {
    const nowIso = new Date().toISOString();
    const outboxSnapshot = getMindSyncOutboxStats(targetDb);
    const metaJson = JSON.stringify({
      processedCount: processed,
      failedCount: failed,
      avgBatchLatencyMs: processed > 0 ? Math.round(totalDurationMs / processed) : null,
      successRatePct: outboxSnapshot.successRatePct,
      pendingRemaining: outboxSnapshot.pending,
    });
    if (processed > 0) {
      targetDb
        .prepare(
          `INSERT INTO pg_mind_sync_state (id, state_key, last_synced_at, sync_metadata, updated_at)
           VALUES (?, 'MIND_LEARNING_WATERMARK', ?, ?, ?)
           ON CONFLICT(state_key) DO UPDATE SET
             last_synced_at = excluded.last_synced_at,
             sync_metadata = excluded.sync_metadata,
             updated_at = excluded.updated_at`
        )
        .run('STATE-MIND-WATERMARK', nowIso, metaJson, nowIso);

      await pool
        .query(
          `INSERT INTO pg_mind_sync_state (id, state_key, last_synced_at, sync_metadata, updated_at)
           VALUES ($1, 'MIND_LEARNING_WATERMARK', $2::timestamptz, $3::jsonb, $4::timestamptz)
           ON CONFLICT (state_key) DO UPDATE SET
             last_synced_at = EXCLUDED.last_synced_at,
             sync_metadata = EXCLUDED.sync_metadata,
             updated_at = EXCLUDED.updated_at`,
          ['STATE-MIND-WATERMARK', nowIso, metaJson, nowIso]
        )
        .catch(() => undefined);
    }
  }

  return { processed, failed };
}

export function saveMindLearningMemory(
  mindId: LearningMindId,
  memoryType: string,
  memoryKey: string,
  memoryValue: Record<string, unknown>,
  targetDb: Database.Database = db,
  meta?: {
    memoryCategory?: MindMemoryCategory;
    evidenceStatus?: MindMemoryEvidenceStatus;
    confidence?: number;
    regime?: string | null;
    sessionName?: string | null;
    errorClass?: string | null;
    sourceDecisionId?: string | null;
    relatedVersionIds?: string[];
    evidenceIds?: string[];
    expiresAt?: string | null;
    conflictFlag?: boolean;
    staleFlag?: boolean;
    skipOutbox?: boolean;
  }
): MindLearningMemoryRecord {
  ensureMindLearningSqliteSchemaOn(targetDb);
  assertLearningMindId(mindId);
  const hasNonAsciiKey = /[^A-Za-z0-9_-]/.test(memoryKey);
  const baseId = `MEM-${mindId}-${memoryType}-${memoryKey}`.toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  const id = hasNonAsciiKey
    ? `${baseId}_${crypto.createHash('sha256').update(`${mindId}::${memoryType}::${memoryKey}`).digest('hex').slice(0, 8).toUpperCase()}`
    : baseId;
  const now = new Date().toISOString();
  const valueJson = JSON.stringify(memoryValue);
  const memoryCategory = meta?.memoryCategory ?? 'EPISODIC_DECISION';
  const evidenceStatus = meta?.evidenceStatus ?? 'HYPOTHESIS';
  const confidence = typeof meta?.confidence === 'number' && Number.isFinite(meta.confidence)
    ? Math.max(0, Math.min(1, meta.confidence))
    : 0.5;
  const relatedJson = JSON.stringify(meta?.relatedVersionIds ?? []);
  const evidenceJson = JSON.stringify(meta?.evidenceIds ?? []);

  const rec: MindLearningMemoryRecord = {
    id,
    mindId,
    memoryType,
    memoryKey,
    memoryValue,
    memoryCategory,
    evidenceStatus,
    confidence,
    regime: meta?.regime ?? null,
    sessionName: meta?.sessionName ?? null,
    errorClass: meta?.errorClass ?? null,
    sourceDecisionId: meta?.sourceDecisionId ?? null,
    relatedVersionIds: meta?.relatedVersionIds ?? [],
    evidenceIds: meta?.evidenceIds ?? [],
    expiresAt: meta?.expiresAt ?? null,
    conflictFlag: Boolean(meta?.conflictFlag),
    staleFlag: Boolean(meta?.staleFlag),
    createdAt: now,
    updatedAt: now,
  };

  targetDb.transaction(() => {
    targetDb
      .prepare(
        `INSERT INTO pg_mind_learning_memory (
          id, mind_id, memory_type, memory_key, memory_value,
          memory_category, evidence_status, confidence, regime, session_name, error_class,
          source_decision_id, related_version_ids_json, evidence_ids_json, expires_at,
          conflict_flag, stale_flag, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(mind_id, memory_type, memory_key) DO UPDATE SET
          memory_value = excluded.memory_value,
          memory_category = excluded.memory_category,
          evidence_status = excluded.evidence_status,
          confidence = excluded.confidence,
          regime = COALESCE(excluded.regime, pg_mind_learning_memory.regime),
          session_name = COALESCE(excluded.session_name, pg_mind_learning_memory.session_name),
          error_class = COALESCE(excluded.error_class, pg_mind_learning_memory.error_class),
          source_decision_id = COALESCE(excluded.source_decision_id, pg_mind_learning_memory.source_decision_id),
          related_version_ids_json = excluded.related_version_ids_json,
          evidence_ids_json = excluded.evidence_ids_json,
          expires_at = excluded.expires_at,
          conflict_flag = excluded.conflict_flag,
          stale_flag = excluded.stale_flag,
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        mindId,
        memoryType,
        memoryKey,
        valueJson,
        memoryCategory,
        evidenceStatus,
        confidence,
        rec.regime,
        rec.sessionName,
        rec.errorClass,
        rec.sourceDecisionId,
        relatedJson,
        evidenceJson,
        rec.expiresAt,
        rec.conflictFlag ? 1 : 0,
        rec.staleFlag ? 1 : 0,
        now,
        now
      );

    if (!meta?.skipOutbox) {
      queueMindSyncOutbox('MIND_MEMORY_SAVED', id, rec as unknown as Record<string, unknown>, targetDb);
    }
  })();

  if (!meta?.skipOutbox) {
    mirrorToPostgresNonBlocking(async (pool) => {
      await pool.query(
        `INSERT INTO pg_mind_learning_memory (
          id, mind_id, memory_type, memory_key, memory_value,
          memory_category, evidence_status, confidence, regime, session_name, error_class,
          source_decision_id, related_version_ids_json, evidence_ids_json, expires_at,
          conflict_flag, stale_flag, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz,$16,$17,$18::timestamptz,$19::timestamptz)
        ON CONFLICT (mind_id, memory_type, memory_key) DO UPDATE SET
          memory_value = EXCLUDED.memory_value,
          memory_category = EXCLUDED.memory_category,
          evidence_status = EXCLUDED.evidence_status,
          confidence = EXCLUDED.confidence,
          regime = COALESCE(EXCLUDED.regime, pg_mind_learning_memory.regime),
          session_name = COALESCE(EXCLUDED.session_name, pg_mind_learning_memory.session_name),
          error_class = COALESCE(EXCLUDED.error_class, pg_mind_learning_memory.error_class),
          source_decision_id = COALESCE(EXCLUDED.source_decision_id, pg_mind_learning_memory.source_decision_id),
          related_version_ids_json = EXCLUDED.related_version_ids_json,
          evidence_ids_json = EXCLUDED.evidence_ids_json,
          expires_at = EXCLUDED.expires_at,
          conflict_flag = EXCLUDED.conflict_flag,
          stale_flag = EXCLUDED.stale_flag,
          updated_at = EXCLUDED.updated_at`,
        [
          id,
          mindId,
          memoryType,
          memoryKey,
          valueJson,
          memoryCategory,
          evidenceStatus,
          confidence,
          rec.regime,
          rec.sessionName,
          rec.errorClass,
          rec.sourceDecisionId,
          relatedJson,
          evidenceJson,
          rec.expiresAt,
          Boolean(rec.conflictFlag),
          Boolean(rec.staleFlag),
          now,
          now,
        ]
      );
    });
  }

  return rec;
}

function mapMemoryRow(row: Record<string, unknown>): MindLearningMemoryRecord {
  return {
    id: String(row.id),
    mindId: assertLearningMindId(String(row.mind_id)),
    memoryType: String(row.memory_type),
    memoryKey: String(row.memory_key),
    memoryValue: parseJsonSafe<Record<string, unknown>>(row.memory_value, {}),
    memoryCategory: (row.memory_category ? String(row.memory_category) : 'EPISODIC_DECISION') as MindMemoryCategory,
    evidenceStatus: (row.evidence_status ? String(row.evidence_status) : 'HYPOTHESIS') as MindMemoryEvidenceStatus,
    confidence: row.confidence !== null && row.confidence !== undefined ? Number(row.confidence) : 0.5,
    regime: row.regime ? String(row.regime) : null,
    sessionName: row.session_name ? String(row.session_name) : null,
    errorClass: row.error_class ? String(row.error_class) : null,
    sourceDecisionId: row.source_decision_id ? String(row.source_decision_id) : null,
    relatedVersionIds: parseJsonSafe<string[]>(row.related_version_ids_json, []),
    evidenceIds: parseJsonSafe<string[]>(row.evidence_ids_json, []),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    conflictFlag: Boolean(Number(row.conflict_flag) === 1 || row.conflict_flag === true),
    staleFlag: Boolean(Number(row.stale_flag) === 1 || row.stale_flag === true),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getMindLearningMemory(
  mindId: LearningMindId,
  memoryType: string,
  memoryKey: string,
  targetDb: Database.Database = db
): MindLearningMemoryRecord | null {
  ensureMindLearningSqliteSchemaOn(targetDb);
  assertLearningMindId(mindId);
  const row = targetDb
    .prepare(
      `SELECT * FROM pg_mind_learning_memory
       WHERE mind_id = ? AND memory_type = ? AND memory_key = ?`
    )
    .get(mindId, memoryType, memoryKey) as Record<string, unknown> | undefined;

  if (!row) return null;
  return mapMemoryRow(row);
}

export function listMindLearningMemory(
  mindId: LearningMindId,
  memoryType?: string,
  targetDb: Database.Database = db
): MindLearningMemoryRecord[] {
  ensureMindLearningSqliteSchemaOn(targetDb);
  assertLearningMindId(mindId);
  let rows: Array<Record<string, unknown>>;
  if (memoryType) {
    rows = targetDb
      .prepare(
        `SELECT * FROM pg_mind_learning_memory
         WHERE mind_id = ? AND (memory_type = ? OR memory_category = ?)
         ORDER BY updated_at DESC`
      )
      .all(mindId, memoryType, memoryType) as Array<Record<string, unknown>>;
  } else {
    rows = targetDb
      .prepare(
        `SELECT * FROM pg_mind_learning_memory
         WHERE mind_id = ?
         ORDER BY updated_at DESC`
      )
      .all(mindId) as Array<Record<string, unknown>>;
  }

  return rows.map(mapMemoryRow);
}

export function insertRewardEvaluation(record: MindRewardEvaluationRecord): MindRewardEvaluationRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const metricsJson = JSON.stringify(record.metrics ?? {});
  const componentScoresJson = JSON.stringify(record.componentScores ?? {});
  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(record.evidenceProvenance)
    ? record.evidenceProvenance
    : 'UNKNOWN';
  const datasetId = record.datasetId ?? null;
  const candleSource = record.candleSource ?? null;
  const evaluatedAt = record.evaluatedAt ?? record.createdAt;
  const evidenceHash =
    record.evidenceHash ??
    computeEvidenceHash({
      id: record.id,
      mindId: record.mindId,
      sourceType: record.sourceType,
      sourceRefId: record.sourceRefId,
      weightVersionId: record.weightVersionId,
      evidenceProvenance,
      datasetId,
      candleSource,
      netScore: record.netScore,
      evaluatedAt,
    });
  const normalized: MindRewardEvaluationRecord = {
    ...record,
    evidenceProvenance,
    datasetId,
    candleSource,
    evaluatedAt,
    evidenceHash,
  };

  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_reward_evaluations (
        id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
        reward_points, penalty_points, net_score, outcome_pnl, regime_label,
        metrics_json, component_scores_json, outcome_classification, causal_attribution_weight,
        reason, created_at, evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      normalized.id,
      normalized.mindId,
      normalized.sourceType,
      normalized.sourceRefId,
      normalized.weightVersionId ?? null,
      normalized.evaluationMode,
      normalized.rewardPoints,
      normalized.penaltyPoints,
      normalized.netScore,
      normalized.outcomePnl ?? null,
      normalized.regimeLabel ?? null,
      metricsJson,
      componentScoresJson,
      normalized.outcomeClassification ?? null,
      normalized.causalAttributionWeight ?? null,
      normalized.reason,
      normalized.createdAt,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluatedAt,
      evidenceHash
    );

    queueMindSyncOutbox('MIND_REWARD_EVAL_SAVED', normalized.id, normalized as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_reward_evaluations (
        id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
        reward_points, penalty_points, net_score, outcome_pnl, regime_label,
        metrics_json, component_scores_json, outcome_classification, causal_attribution_weight,
        reason, created_at, evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17::timestamptz,$18,$19,$20,$21::timestamptz,$22)
      ON CONFLICT (id) DO NOTHING`,
      [
        normalized.id,
        normalized.mindId,
        normalized.sourceType,
        normalized.sourceRefId,
        normalized.weightVersionId ?? null,
        normalized.evaluationMode,
        normalized.rewardPoints,
        normalized.penaltyPoints,
        normalized.netScore,
        normalized.outcomePnl ?? null,
        normalized.regimeLabel ?? null,
        metricsJson,
        componentScoresJson,
        normalized.outcomeClassification ?? null,
        normalized.causalAttributionWeight ?? null,
        normalized.reason,
        normalized.createdAt,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluatedAt,
        evidenceHash,
      ]
    );
  });

  return normalized;
}

export function listRewardEvaluations(
  mindId?: LearningMindId,
  limit = 50,
  evaluationMode?: MindEvaluationMode,
  candidateVersionId?: string
): MindRewardEvaluationRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (mindId && candidateVersionId && evaluationMode) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, candidateVersionId, evaluationMode, safeLimit);
    return rows.map(mapRewardRow);
  }
  if (mindId && candidateVersionId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE mind_id = ? AND weight_version_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, candidateVersionId, safeLimit);
    return rows.map(mapRewardRow);
  }
  if (mindId && evaluationMode) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE mind_id = ? AND evaluation_mode = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, evaluationMode, safeLimit);
    return rows.map(mapRewardRow);
  }
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapRewardRow);
  }
  if (evaluationMode) {
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_reward_evaluations
         WHERE evaluation_mode = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(evaluationMode, safeLimit);
    return rows.map(mapRewardRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_reward_evaluations
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapRewardRow);
}

export function listActiveVersionEvaluationsForMind(
  mindId: LearningMindId,
  weightVersionId: string,
  limit = 10
): MindRewardEvaluationRecord[] {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_reward_evaluations
       WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = 'ACTIVE'
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(mindId, weightVersionId, Math.max(1, Math.min(100, limit)));
  return rows.map(mapRewardRow);
}

export function insertStressSimulation(record: MindStressSimulationRecord): MindStressSimulationRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const detailsJson = JSON.stringify(record.details ?? {});
  const provenance: MindStressProvenance = record.provenance ?? 'SYNTHETIC_SCENARIO';
  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(record.evidenceProvenance)
    ? record.evidenceProvenance
    : provenance === 'SYNTHETIC_SCENARIO' || provenance === 'BLOCK_BOOTSTRAP_MC'
      ? 'SYNTHETIC'
      : 'UNKNOWN';
  const datasetId = record.datasetId ?? null;
  const candleSource = record.candleSource ?? null;
  const evaluatedAt = record.evaluatedAt ?? record.createdAt;
  const evidenceHash =
    record.evidenceHash ??
    computeEvidenceHash({
      id: record.id,
      mindId: record.mindId,
      candidateVersionId: record.candidateVersionId,
      scenarioCode: record.scenarioCode,
      provenance,
      evidenceProvenance,
      datasetId,
      candleSource,
      worstDrawdownPct: record.worstDrawdownPct,
      worstLossUsd: record.worstLossUsd,
      evaluatedAt,
    });
  const normalized: MindStressSimulationRecord = {
    ...record,
    provenance,
    evidenceProvenance,
    datasetId,
    candleSource,
    evaluatedAt,
    evidenceHash,
  };

  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_stress_simulations (
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, provenance, details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      normalized.id,
      normalized.mindId,
      normalized.candidateVersionId,
      normalized.scenarioCode,
      normalized.scenarioLabel,
      normalized.passed ? 1 : 0,
      normalized.worstDrawdownPct,
      normalized.worstLossUsd,
      normalized.riskCapBreached ? 1 : 0,
      normalized.costMultiplier,
      provenance,
      detailsJson,
      normalized.createdAt,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluatedAt,
      evidenceHash
    );

    queueMindSyncOutbox('MIND_STRESS_SIM_SAVED', normalized.id, normalized as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_stress_simulations (
        id, mind_id, candidate_version_id, scenario_code, scenario_label,
        passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
        cost_multiplier, provenance, details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz,$14,$15,$16,$17::timestamptz,$18)
      ON CONFLICT (id) DO NOTHING`,
      [
        normalized.id,
        normalized.mindId,
        normalized.candidateVersionId,
        normalized.scenarioCode,
        normalized.scenarioLabel,
        normalized.passed,
        normalized.worstDrawdownPct,
        normalized.worstLossUsd,
        normalized.riskCapBreached,
        normalized.costMultiplier,
        provenance,
        detailsJson,
        normalized.createdAt,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluatedAt,
        evidenceHash,
      ]
    );
  });

  return normalized;
}

export function getStressSimulationById(id: string): MindStressSimulationRecord | null {
  ensureMindLearningSqliteSchema();
  const row = db.prepare(`SELECT * FROM pg_mind_stress_simulations WHERE id = ?`).get(id);
  return row ? mapStressRow(row) : null;
}

export function listStressSimulations(
  mindId?: LearningMindId,
  candidateVersionId?: string,
  limit = 50
): MindStressSimulationRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (candidateVersionId) {
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_stress_simulations
         WHERE candidate_version_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(candidateVersionId, safeLimit);
    return rows.map(mapStressRow);
  }
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_stress_simulations
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapStressRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_stress_simulations
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapStressRow);
}

export function insertWeightVersion(
  record: Omit<
    MindWeightVersionRecord,
    | 'lifecycleState'
    | 'validationRunId'
    | 'challengerVerdict'
    | 'challengerRunId'
    | 'driftState'
    | 'provenance'
    | 'isFrozen'
    | 'frozenAt'
    | 'evidenceTargetEvals'
    | 'evidenceTargetComparisons'
  > &
    Partial<
      Pick<
        MindWeightVersionRecord,
        | 'lifecycleState'
        | 'validationRunId'
        | 'challengerVerdict'
        | 'challengerRunId'
        | 'driftState'
        | 'provenance'
        | 'isFrozen'
        | 'frozenAt'
        | 'evidenceTargetEvals'
        | 'evidenceTargetComparisons'
      >
    >
): MindWeightVersionRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const weightsJson = JSON.stringify(record.weights);
  const boundsJson = JSON.stringify(record.bounds);
  const lifecycleState: MindLifecycleState = record.lifecycleState ?? inferLifecycleFromStatus(record.status);
  const validationRunId = record.validationRunId ?? null;
  const challengerVerdict = record.challengerVerdict ?? null;
  const challengerRunId = record.challengerRunId ?? null;
  const driftState: MindDriftState = record.driftState ?? 'NORMAL';
  const provenance = record.provenance ?? 'SYSTEM_LEARNED';
  const activeTesting = record.status === 'SHADOW' || record.status === 'STRESS_PASSED';
  const isFrozen = record.isFrozen ?? activeTesting;
  const frozenAt = record.frozenAt !== undefined ? record.frozenAt : isFrozen ? record.createdAt : null;
  const evidenceTargetEvals = Number(record.evidenceTargetEvals ?? 15) || 15;
  const evidenceTargetComparisons = Number(record.evidenceTargetComparisons ?? 10) || 10;

  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(record.evidenceProvenance)
    ? record.evidenceProvenance
    : 'UNKNOWN';
  const datasetId = record.datasetId ?? null;
  const candleSource = record.candleSource ?? null;
  const evidenceHash = record.evidenceHash ?? null;

  const normalizedRecord: MindWeightVersionRecord = {
    ...record,
    lifecycleState,
    validationRunId,
    challengerVerdict,
    challengerRunId,
    driftState,
    provenance,
    evidenceProvenance,
    datasetId,
    candleSource,
    evidenceHash,
    isFrozen,
    frozenAt,
    evidenceTargetEvals,
    evidenceTargetComparisons,
  };

  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_weight_versions (
        id, mind_id, version_number, parent_version_id, status,
        lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
        weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
        mgr003_cleared, mgr004_cleared, is_frozen, frozen_at, evidence_target_evals, evidence_target_comparisons,
        sha256_hash, change_reason, promoted_by, created_at, promoted_at,
        evidence_provenance, dataset_id, candle_source, evidence_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      normalizedRecord.id,
      normalizedRecord.mindId,
      normalizedRecord.versionNumber,
      normalizedRecord.parentVersionId ?? null,
      normalizedRecord.status,
      normalizedRecord.lifecycleState,
      normalizedRecord.validationRunId,
      normalizedRecord.challengerVerdict,
      normalizedRecord.challengerRunId,
      normalizedRecord.driftState,
      normalizedRecord.provenance,
      weightsJson,
      boundsJson,
      normalizedRecord.rewardScoreAtSave,
      normalizedRecord.lastStressSimId ?? null,
      normalizedRecord.mgr003Cleared ? 1 : 0,
      normalizedRecord.mgr004Cleared ? 1 : 0,
      normalizedRecord.isFrozen ? 1 : 0,
      normalizedRecord.frozenAt,
      normalizedRecord.evidenceTargetEvals,
      normalizedRecord.evidenceTargetComparisons,
      normalizedRecord.sha256Hash,
      normalizedRecord.changeReason,
      normalizedRecord.promotedBy ?? null,
      normalizedRecord.createdAt,
      normalizedRecord.promotedAt ?? null,
      evidenceProvenance,
      datasetId,
      candleSource,
      evidenceHash
    );

    queueMindSyncOutbox('MIND_WEIGHT_VERSION_SAVED', normalizedRecord.id, normalizedRecord as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    const safeStressSimId = await resolvePgSafeStressSimId(pool, normalizedRecord.lastStressSimId);

    // Pre-check remote uniqueness on (mind_id, version_number) and protect existing ACTIVE row
    let mirrorStatus = normalizedRecord.status;
    try {
      const existingAtVer = await pool.query(
        `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
        [normalizedRecord.mindId, normalizedRecord.versionNumber]
      );
      if (existingAtVer.rows.length > 0) {
        const remoteId = String(existingAtVer.rows[0].id);
        recordObservedPgMaxVersion(normalizedRecord.mindId, normalizedRecord.versionNumber);
        if (remoteId !== normalizedRecord.id) {
          console.warn(
            `[MindLearningPG] Mirror skipped conflicting version_number: ${normalizedRecord.mindId} v${normalizedRecord.versionNumber} already exists in PG as ${remoteId} (local=${normalizedRecord.id}).`
          );
        }
        return;
      }
      if (mirrorStatus === 'ACTIVE') {
        const activePg = await pool.query(
          `SELECT id FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2 LIMIT 1`,
          [normalizedRecord.mindId, normalizedRecord.id]
        );
        if (activePg.rows.length > 0) {
          console.warn(
            `[MindLearningPG] Mirror quarantined conflicting ACTIVE ${normalizedRecord.id} for ${normalizedRecord.mindId} as SHADOW (existing ACTIVE=${String(activePg.rows[0].id)} preserved).`
          );
          mirrorStatus = 'SHADOW';
        }
      }
    } catch {
      // Proceed to ON CONFLICT DO NOTHING insert below if pre-check is unsupported by mock pool
    }

    try {
      await pool.query(
        `INSERT INTO pg_mind_weight_versions (
          id, mind_id, version_number, parent_version_id, status,
          lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, is_frozen, frozen_at, evidence_target_evals, evidence_target_comparisons,
          sha256_hash, change_reason, promoted_by, created_at, promoted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$18,$19::timestamptz,$20,$21,$22,$23,$24,$25::timestamptz,$26::timestamptz)
        ON CONFLICT DO NOTHING`,
        [
          normalizedRecord.id,
          normalizedRecord.mindId,
          normalizedRecord.versionNumber,
          normalizedRecord.parentVersionId ?? null,
          mirrorStatus,
          mirrorStatus === 'SHADOW' && normalizedRecord.status === 'ACTIVE' ? 'SHADOW' : normalizedRecord.lifecycleState,
          normalizedRecord.validationRunId,
          normalizedRecord.challengerVerdict,
          normalizedRecord.challengerRunId,
          normalizedRecord.driftState,
          normalizedRecord.provenance,
          weightsJson,
          boundsJson,
          normalizedRecord.rewardScoreAtSave,
          safeStressSimId,
          normalizedRecord.mgr003Cleared,
          normalizedRecord.mgr004Cleared,
          normalizedRecord.isFrozen,
          normalizedRecord.frozenAt,
          normalizedRecord.evidenceTargetEvals,
          normalizedRecord.evidenceTargetComparisons,
          normalizedRecord.sha256Hash,
          normalizedRecord.changeReason,
          normalizedRecord.promotedBy ?? null,
          normalizedRecord.createdAt,
          normalizedRecord.promotedAt ?? null,
        ]
      );
      recordObservedPgMaxVersion(normalizedRecord.mindId, normalizedRecord.versionNumber);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (code === '23505' || /pg_mind_weight_versions_mind_id_version_number_key|unique constraint/i.test(msg)) {
        recordObservedPgMaxVersion(normalizedRecord.mindId, normalizedRecord.versionNumber);
        console.warn(
          `[MindLearningPG] Idempotent mirror conflict suppressed for ${normalizedRecord.mindId} v${normalizedRecord.versionNumber} (${normalizedRecord.id}).`
        );
        return;
      }
      throw err;
    }
  });

  return normalizedRecord;
}

export function updateWeightVersionStatus(params: {
  id: string;
  status: MindWeightVersionStatus;
  lifecycleState?: MindLifecycleState;
  validationRunId?: string | null;
  challengerVerdict?: string | null;
  challengerRunId?: string | null;
  driftState?: MindDriftState;
  lastStressSimId?: string | null;
  mgr003Cleared?: boolean;
  mgr004Cleared?: boolean;
  isFrozen?: boolean;
  frozenAt?: string | null;
  promotedBy?: string | null;
  promotedAt?: string | null;
  changeReason?: string;
}): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  const existing = getWeightVersionById(params.id);
  if (!existing) return null;

  const nextStressId = params.lastStressSimId !== undefined ? params.lastStressSimId : existing.lastStressSimId;
  const nextMgr003 = params.mgr003Cleared !== undefined ? params.mgr003Cleared : existing.mgr003Cleared;
  const nextMgr004 = params.mgr004Cleared !== undefined ? params.mgr004Cleared : existing.mgr004Cleared;
  const nextPromotedBy = params.promotedBy !== undefined ? params.promotedBy : existing.promotedBy;
  const nextPromotedAt = params.promotedAt !== undefined ? params.promotedAt : existing.promotedAt;
  const nextReason = params.changeReason !== undefined ? params.changeReason : existing.changeReason;
  const nextLifecycle = params.lifecycleState ?? inferLifecycleFromStatus(params.status);
  const nextValId = params.validationRunId !== undefined ? params.validationRunId : existing.validationRunId;
  const nextChallengerVerdict =
    params.challengerVerdict !== undefined ? params.challengerVerdict : existing.challengerVerdict;
  const nextChallengerRunId =
    params.challengerRunId !== undefined ? params.challengerRunId : existing.challengerRunId;
  const nextDriftState = params.driftState ?? existing.driftState;
  const isTerminal =
    params.status === 'ACTIVE' ||
    params.status === 'ARCHIVED' ||
    params.status === 'ROLLED_BACK' ||
    params.status === 'REJECTED';
  const nextIsFrozen = params.isFrozen !== undefined ? params.isFrozen : isTerminal ? false : existing.isFrozen;
  const nextFrozenAt = params.frozenAt !== undefined ? params.frozenAt : existing.frozenAt;

  db.transaction(() => {
    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = ?,
           lifecycle_state = ?,
           validation_run_id = ?,
           challenger_verdict = ?,
           challenger_run_id = ?,
           drift_state = ?,
           last_stress_sim_id = ?,
           mgr003_cleared = ?,
           mgr004_cleared = ?,
           is_frozen = ?,
           frozen_at = ?,
           promoted_by = ?,
           promoted_at = ?,
           change_reason = ?
       WHERE id = ?`
    ).run(
      params.status,
      nextLifecycle,
      nextValId ?? null,
      nextChallengerVerdict ?? null,
      nextChallengerRunId ?? null,
      nextDriftState,
      nextStressId ?? null,
      nextMgr003 ? 1 : 0,
      nextMgr004 ? 1 : 0,
      nextIsFrozen ? 1 : 0,
      nextFrozenAt ?? null,
      nextPromotedBy ?? null,
      nextPromotedAt ?? null,
      nextReason,
      params.id
    );

    queueMindSyncOutbox('MIND_WEIGHT_STATUS_UPDATED', params.id, {
      ...params,
      lifecycleState: nextLifecycle,
      validationRunId: nextValId,
      challengerVerdict: nextChallengerVerdict,
      challengerRunId: nextChallengerRunId,
      driftState: nextDriftState,
      isFrozen: nextIsFrozen,
      frozenAt: nextFrozenAt,
    } as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    const safeStressSimId = await resolvePgSafeStressSimId(pool, nextStressId);
    await pool.query(
      `UPDATE pg_mind_weight_versions
       SET status = $1,
           lifecycle_state = $2,
           validation_run_id = $3,
           challenger_verdict = $4,
           challenger_run_id = $5,
           drift_state = $6,
           last_stress_sim_id = $7,
           mgr003_cleared = $8,
           mgr004_cleared = $9,
           is_frozen = $10,
           frozen_at = $11::timestamptz,
           promoted_by = $12,
           promoted_at = $13::timestamptz,
           change_reason = $14
       WHERE id = $15`,
      [
        params.status,
        nextLifecycle,
        nextValId ?? null,
        nextChallengerVerdict ?? null,
        nextChallengerRunId ?? null,
        nextDriftState,
        safeStressSimId,
        nextMgr003,
        nextMgr004,
        nextIsFrozen,
        nextFrozenAt ?? null,
        nextPromotedBy ?? null,
        nextPromotedAt ?? null,
        nextReason,
        params.id,
      ]
    );
  });

  return getWeightVersionById(params.id);
}

export function promoteWeightVersionTransactional(params: {
  mindId: LearningMindId;
  candidateVersionId: string;
  validationRunId?: string | null;
  challengerRunId?: string | null;
  challengerVerdict?: string | null;
  mgr003Cleared: boolean;
  mgr004Cleared: boolean;
  promotedBy: string;
  promotedAt: string;
}): MindWeightVersionRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(params.mindId);

  const candidatePre = getWeightVersionById(params.candidateVersionId);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ARCHIVED',
           lifecycle_state = 'ARCHIVED',
           is_frozen = 0
       WHERE mind_id = ? AND status = 'ACTIVE' AND id != ?`
    ).run(params.mindId, params.candidateVersionId);

    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ACTIVE',
           lifecycle_state = 'PROMOTED',
           is_frozen = 0,
           validation_run_id = COALESCE(?, validation_run_id),
           challenger_run_id = COALESCE(?, challenger_run_id),
           challenger_verdict = COALESCE(?, challenger_verdict),
           mgr003_cleared = ?,
           mgr004_cleared = ?,
           promoted_by = ?,
           promoted_at = ?
       WHERE id = ? AND mind_id = ?`
    ).run(
      params.validationRunId ?? null,
      params.challengerRunId ?? null,
      params.challengerVerdict ?? null,
      params.mgr003Cleared ? 1 : 0,
      params.mgr004Cleared ? 1 : 0,
      params.promotedBy,
      params.promotedAt,
      params.candidateVersionId,
      params.mindId
    );

    queueMindSyncOutbox('MIND_WEIGHT_PROMOTED', params.candidateVersionId, {
      ...params,
      candidateVersionNumber: candidatePre?.versionNumber ?? null,
    });
  });

  tx();

  const candidateSnapshot = getWeightVersionById(params.candidateVersionId);

  mirrorToPostgresNonBlocking(async (pool) => {
    const pgCandidateId =
      (await ensureWeightVersionInPg(pool, params.candidateVersionId)) || params.candidateVersionId;
    try {
      await runPgClientTransaction(pool, async (client) => {
        await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ARCHIVED',
               lifecycle_state = 'ARCHIVED',
               is_frozen = FALSE
           WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
          [params.mindId, pgCandidateId]
        );
        let promoRes = await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ACTIVE',
               lifecycle_state = 'PROMOTED',
               is_frozen = FALSE,
               validation_run_id = COALESCE($1, validation_run_id),
               challenger_run_id = COALESCE($2, challenger_run_id),
               challenger_verdict = COALESCE($3, challenger_verdict),
               mgr003_cleared = $4,
               mgr004_cleared = $5,
               promoted_by = $6,
               promoted_at = $7::timestamptz
           WHERE id = $8 AND mind_id = $9`,
          [
            params.validationRunId ?? null,
            params.challengerRunId ?? null,
            params.challengerVerdict ?? null,
            params.mgr003Cleared,
            params.mgr004Cleared,
            params.promotedBy,
            params.promotedAt,
            pgCandidateId,
            params.mindId,
          ]
        );
        if ((promoRes.rowCount ?? 0) === 0 && candidateSnapshot) {
          promoRes = await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ACTIVE',
                 lifecycle_state = 'PROMOTED',
                 validation_run_id = COALESCE($1, validation_run_id),
                 challenger_run_id = COALESCE($2, challenger_run_id),
                 challenger_verdict = COALESCE($3, challenger_verdict),
                 mgr003_cleared = $4,
                 mgr004_cleared = $5,
                 promoted_by = $6,
                 promoted_at = $7::timestamptz
             WHERE mind_id = $8 AND version_number = $9`,
            [
              params.validationRunId ?? null,
              params.challengerRunId ?? null,
              params.challengerVerdict ?? null,
              params.mgr003Cleared,
              params.mgr004Cleared,
              params.promotedBy,
              params.promotedAt,
              params.mindId,
              candidateSnapshot.versionNumber,
            ]
          );
        }
        if ((promoRes.rowCount ?? 0) === 0) {
          throw new Error(
            `PG_PROMOTION_ZERO_ROWS: لم يتم تحديث أي سجل في PostgreSQL للترقية (${params.mindId} ${pgCandidateId}).`
          );
        }
      });
    } catch (err) {
      recordLearningMirrorFailure(err, {
        source: 'PROMOTION_MIRROR',
        errorCode: 'PG_PROMOTION_MIRROR_FAILED',
        mindId: params.mindId,
        context: { candidateVersionId: params.candidateVersionId },
      });
      console.warn('[MindLearningPostgres] Promotion mirror failed:', err instanceof Error ? err.message : err);
    }
  });

  const promoted = getWeightVersionById(params.candidateVersionId);
  if (!promoted) {
    throw new Error(`WEIGHT_VERSION_NOT_FOUND: تعذر العثور على الإصدار (${params.candidateVersionId}) بعد الترقية.`);
  }
  return promoted;
}

export function rollbackWeightVersionTransactional(params: {
  mindId: LearningMindId;
  currentActiveVersionId: string;
  targetVersionId: string;
  reason: string;
  actorId: string;
  nowIso: string;
}): MindWeightVersionRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(params.mindId);

  const currentLocal = getWeightVersionById(params.currentActiveVersionId);
  const targetLocal = getWeightVersionById(params.targetVersionId);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ROLLED_BACK',
           lifecycle_state = 'ROLLED_BACK',
           is_frozen = 0,
           change_reason = ?
       WHERE id = ? AND mind_id = ?`
    ).run(`${params.reason} [Rolled back by ${params.actorId} at ${params.nowIso}]`, params.currentActiveVersionId, params.mindId);

    db.prepare(
      `UPDATE pg_mind_weight_versions
       SET status = 'ACTIVE',
           lifecycle_state = 'ACTIVE',
           is_frozen = 0,
           promoted_by = ?,
           promoted_at = ?
       WHERE id = ? AND mind_id = ?`
    ).run(params.actorId, params.nowIso, params.targetVersionId, params.mindId);

    queueMindSyncOutbox('MIND_WEIGHT_ROLLED_BACK', params.targetVersionId, {
      ...params,
      currentVersionNumber: currentLocal?.versionNumber ?? null,
      targetVersionNumber: targetLocal?.versionNumber ?? null,
    });
  });

  tx();

  mirrorToPostgresNonBlocking(async (pool) => {
    const pgCurrentId =
      (await ensureWeightVersionInPg(pool, params.currentActiveVersionId)) || params.currentActiveVersionId;
    const pgTargetId =
      (await ensureWeightVersionInPg(pool, params.targetVersionId)) || params.targetVersionId;
    const rollbackNote = `${params.reason} [Rolled back by ${params.actorId} at ${params.nowIso}]`;

    try {
      await runPgClientTransaction(pool, async (client) => {
        const rbRes = await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ROLLED_BACK',
               lifecycle_state = 'ROLLED_BACK',
               change_reason = $1
           WHERE id = $2 AND mind_id = $3`,
          [rollbackNote, pgCurrentId, params.mindId]
        );
        if ((rbRes.rowCount ?? 0) === 0 && currentLocal) {
          await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ROLLED_BACK',
                 lifecycle_state = 'ROLLED_BACK',
                 change_reason = $1
             WHERE mind_id = $2 AND version_number = $3`,
            [rollbackNote, params.mindId, currentLocal.versionNumber]
          );
        }

        await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ARCHIVED',
               lifecycle_state = 'ARCHIVED'
           WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2`,
          [params.mindId, pgTargetId]
        );

        let restoreRes = await client.query(
          `UPDATE pg_mind_weight_versions
           SET status = 'ACTIVE',
               lifecycle_state = 'ACTIVE',
               promoted_by = $1,
               promoted_at = $2::timestamptz
           WHERE id = $3 AND mind_id = $4`,
          [params.actorId, params.nowIso, pgTargetId, params.mindId]
        );
        if ((restoreRes.rowCount ?? 0) === 0 && targetLocal) {
          restoreRes = await client.query(
            `UPDATE pg_mind_weight_versions
             SET status = 'ACTIVE',
                 lifecycle_state = 'ACTIVE',
                 promoted_by = $1,
                 promoted_at = $2::timestamptz
             WHERE mind_id = $3 AND version_number = $4`,
            [params.actorId, params.nowIso, params.mindId, targetLocal.versionNumber]
          );
        }
        if ((restoreRes.rowCount ?? 0) === 0) {
          throw new Error(
            `PG_ROLLBACK_ZERO_ROWS: لم يتم العثور على الإصدار المستهدف للاستعادة في PostgreSQL (${params.mindId} ${pgTargetId}).`
          );
        }
      });
    } catch (err) {
      recordLearningMirrorFailure(err, {
        source: 'ROLLBACK_MIRROR',
        errorCode: 'PG_ROLLBACK_MIRROR_FAILED',
        mindId: params.mindId,
        context: { currentActiveVersionId: params.currentActiveVersionId, targetVersionId: params.targetVersionId },
      });
      console.warn('[MindLearningPostgres] Rollback mirror failed:', err instanceof Error ? err.message : err);
    }
  });

  const restored = getWeightVersionById(params.targetVersionId);
  if (!restored) {
    throw new Error(`ROLLBACK_TARGET_NOT_FOUND: تعذر استعادة الإصدار (${params.targetVersionId}).`);
  }
  return restored;
}

export function getWeightVersionById(id: string): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  const row = db.prepare(`SELECT * FROM pg_mind_weight_versions WHERE id = ?`).get(id);
  return row ? mapWeightVersionRow(row) : null;
}

export function getActiveWeightVersion(mindId: LearningMindId): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const row = db
    .prepare(
      `SELECT * FROM pg_mind_weight_versions
       WHERE mind_id = ? AND status = 'ACTIVE'
       ORDER BY version_number DESC
       LIMIT 1`
    )
    .get(mindId);
  return row ? mapWeightVersionRow(row) : null;
}

export function getLatestShadowWeightVersion(mindId: LearningMindId): MindWeightVersionRecord | null {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const row = db
    .prepare(
      `SELECT * FROM pg_mind_weight_versions
       WHERE mind_id = ? AND status IN ('SHADOW', 'STRESS_PASSED')
       ORDER BY version_number DESC
       LIMIT 1`
    )
    .get(mindId);
  return row ? mapWeightVersionRow(row) : null;
}

const observedPgMaxVersionByMind = new Map<LearningMindId, number>();

export function recordObservedPgMaxVersion(mindId: LearningMindId, versionNumber: number): void {
  if (!Number.isFinite(versionNumber) || versionNumber <= 0) return;
  const prev = observedPgMaxVersionByMind.get(mindId) ?? 0;
  if (versionNumber > prev) {
    observedPgMaxVersionByMind.set(mindId, Math.floor(versionNumber));
  }
}

export function resetObservedPgMaxVersions(): void {
  observedPgMaxVersionByMind.clear();
}

export function getNextWeightVersionNumber(mindId: LearningMindId): number {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(mindId);
  const row = db
    .prepare(`SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM pg_mind_weight_versions WHERE mind_id = ?`)
    .get(mindId) as { max_ver: number };
  const sqliteMax = Number(row.max_ver || 0);
  const pgMax = observedPgMaxVersionByMind.get(mindId) ?? 0;
  return Math.max(sqliteMax, pgMax) + 1;
}

export function listWeightVersions(mindId?: LearningMindId, limit = 50): MindWeightVersionRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_weight_versions
         WHERE mind_id = ?
         ORDER BY version_number DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapWeightVersionRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_weight_versions
       ORDER BY created_at DESC, version_number DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapWeightVersionRow);
}

export function insertShadowComparison(record: MindShadowComparisonRecord): MindShadowComparisonRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const detailsJson = JSON.stringify(record.details ?? {});
  const counterfactualDetailsJson = JSON.stringify(record.counterfactualDetails ?? {});
  const provenance = record.provenance ?? 'LIVE_CYCLE_SHADOW_COMPARE';
  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(record.evidenceProvenance)
    ? record.evidenceProvenance
    : 'UNKNOWN';
  const datasetId = record.datasetId ?? null;
  const candleSource = record.candleSource ?? null;
  const evaluationHorizon = record.evaluationHorizon ?? null;
  const evaluatedAt = record.evaluatedAt ?? record.createdAt;
  const evidenceHash =
    record.evidenceHash ??
    computeEvidenceHash({
      id: record.id,
      mindId: record.mindId,
      cycleOrTradeId: record.cycleOrTradeId,
      activeVersionId: record.activeVersionId,
      shadowVersionId: record.shadowVersionId,
      datasetId,
      evaluationHorizon,
      evidenceProvenance,
      candleSource,
      simulatedPnlDelta: record.simulatedPnlDelta ?? null,
      evaluatedAt,
    });
  const normalized: MindShadowComparisonRecord = {
    ...record,
    provenance,
    evidenceProvenance,
    datasetId,
    candleSource,
    evaluationHorizon,
    evaluatedAt,
    evidenceHash,
  };

  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_shadow_comparisons (
        id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
        active_decision, shadow_decision, diverged, active_confidence,
        shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json,
        details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluation_horizon, evaluated_at, evidence_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      normalized.id,
      normalized.mindId,
      normalized.cycleOrTradeId,
      normalized.activeVersionId,
      normalized.shadowVersionId,
      normalized.activeDecision,
      normalized.shadowDecision,
      normalized.diverged ? 1 : 0,
      normalized.activeConfidence ?? null,
      normalized.shadowConfidence ?? null,
      normalized.simulatedPnlDelta ?? null,
      provenance,
      counterfactualDetailsJson,
      detailsJson,
      normalized.createdAt,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluationHorizon,
      evaluatedAt,
      evidenceHash
    );

    queueMindSyncOutbox('MIND_SHADOW_CMP_SAVED', normalized.id, normalized as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    const pgActiveVersionId = await ensureWeightVersionInPg(pool, normalized.activeVersionId);
    const pgShadowVersionId = await ensureWeightVersionInPg(pool, normalized.shadowVersionId);
    if (!pgActiveVersionId || !pgShadowVersionId) {
      recordLearningMirrorFailure(
        new Error(
          `PG_SHADOW_CMP_VERSION_MISSING: تعذر مطابقة active(${normalized.activeVersionId}) أو shadow(${normalized.shadowVersionId}) في PostgreSQL.`
        ),
        {
          source: 'SHADOW_CMP_MIRROR',
          errorCode: 'PG_SHADOW_CMP_VERSION_MISSING',
          mindId: normalized.mindId,
          context: { activeVersionId: normalized.activeVersionId, shadowVersionId: normalized.shadowVersionId },
        }
      );
      return;
    }

    await pool.query(
      `INSERT INTO pg_mind_shadow_comparisons (
        id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
        active_decision, shadow_decision, diverged, active_confidence,
        shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json,
        details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluation_horizon, evaluated_at, evidence_hash
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz,$16,$17,$18,$19,$20::timestamptz,$21)
      ON CONFLICT (id) DO UPDATE SET
        simulated_pnl_delta = COALESCE(EXCLUDED.simulated_pnl_delta, pg_mind_shadow_comparisons.simulated_pnl_delta),
        counterfactual_details_json = CASE
          WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
            THEN EXCLUDED.counterfactual_details_json
          ELSE pg_mind_shadow_comparisons.counterfactual_details_json
        END,
        provenance = CASE
          WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
            THEN EXCLUDED.provenance
          ELSE pg_mind_shadow_comparisons.provenance
        END,
        evidence_provenance = CASE
          WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
            THEN EXCLUDED.evidence_provenance
          ELSE pg_mind_shadow_comparisons.evidence_provenance
        END,
        dataset_id = COALESCE(EXCLUDED.dataset_id, pg_mind_shadow_comparisons.dataset_id),
        candle_source = COALESCE(EXCLUDED.candle_source, pg_mind_shadow_comparisons.candle_source),
        evaluation_horizon = COALESCE(EXCLUDED.evaluation_horizon, pg_mind_shadow_comparisons.evaluation_horizon),
        evaluated_at = COALESCE(EXCLUDED.evaluated_at, pg_mind_shadow_comparisons.evaluated_at),
        evidence_hash = COALESCE(EXCLUDED.evidence_hash, pg_mind_shadow_comparisons.evidence_hash)`,
      [
        normalized.id,
        normalized.mindId,
        normalized.cycleOrTradeId,
        pgActiveVersionId,
        pgShadowVersionId,
        normalized.activeDecision,
        normalized.shadowDecision,
        normalized.diverged,
        normalized.activeConfidence ?? null,
        normalized.shadowConfidence ?? null,
        normalized.simulatedPnlDelta ?? null,
        provenance,
        counterfactualDetailsJson,
        detailsJson,
        normalized.createdAt,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluationHorizon,
        evaluatedAt,
        evidenceHash,
      ]
    );
  });

  return normalized;
}

export function updateShadowComparisonCounterfactual(params: {
  id: string;
  simulatedPnlDelta: number | null;
  counterfactualDetails: Record<string, unknown>;
  provenance?: string;
  evidenceProvenance?: MindEvidenceProvenance;
  datasetId?: string | null;
  candleSource?: string | null;
  evaluationHorizon?: string | null;
  evaluatedAt?: string | null;
  evidenceHash?: string | null;
}): boolean {
  ensureMindLearningSqliteSchema();
  const detailsObj = params.counterfactualDetails ?? {};
  const detailsJson = JSON.stringify(detailsObj);
  const provenance = params.provenance ?? 'DETERMINISTIC_BAR_REPLAY';
  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(params.evidenceProvenance)
    ? params.evidenceProvenance
    : provenance.startsWith('UNRESOLVED_')
      ? 'INSUFFICIENT_EVIDENCE'
      : 'UNKNOWN';
  const datasetId = params.datasetId ?? null;
  const candleSource = params.candleSource ?? null;
  const evaluationHorizon = params.evaluationHorizon ?? null;
  const evaluatedAt = params.evaluatedAt ?? new Date().toISOString();
  const evidenceHash =
    params.evidenceHash ??
    computeEvidenceHash({
      id: params.id,
      simulatedPnlDelta: params.simulatedPnlDelta,
      provenance,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluationHorizon,
      evaluatedAt,
    });

  // Skip redundant writes & duplicate outbox rows when an unresolved comparison is unchanged
  const existing = db
    .prepare(
      `SELECT simulated_pnl_delta, provenance, counterfactual_details_json
       FROM pg_mind_shadow_comparisons
       WHERE id = ?`
    )
    .get(params.id) as
    | {
        simulated_pnl_delta: number | null;
        provenance: string | null;
        counterfactual_details_json: string | null;
      }
    | undefined;

  if (!existing) {
    return false;
  }

  if (
    existing.simulated_pnl_delta === null &&
    params.simulatedPnlDelta === null &&
    String(existing.provenance ?? '') === provenance
  ) {
    let prevReason = '';
    if (existing.counterfactual_details_json) {
      try {
        const parsed = JSON.parse(existing.counterfactual_details_json) as { unresolvedReason?: unknown };
        prevReason = typeof parsed?.unresolvedReason === 'string' ? parsed.unresolvedReason : '';
      } catch {
        prevReason = '';
      }
    }
    const nextReason = typeof detailsObj.unresolvedReason === 'string' ? detailsObj.unresolvedReason : '';
    if (prevReason === nextReason) {
      return false;
    }
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE pg_mind_shadow_comparisons
       SET simulated_pnl_delta = ?,
           counterfactual_details_json = ?,
           provenance = ?,
           evidence_provenance = ?,
           dataset_id = COALESCE(?, dataset_id),
           candle_source = COALESCE(?, candle_source),
           evaluation_horizon = COALESCE(?, evaluation_horizon),
           evaluated_at = ?,
           evidence_hash = ?
       WHERE id = ?`
    ).run(
      params.simulatedPnlDelta,
      detailsJson,
      provenance,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluationHorizon,
      evaluatedAt,
      evidenceHash,
      params.id
    );

    queueMindSyncOutbox('MIND_SHADOW_CMP_COUNTERFACTUAL_UPDATED', params.id, {
      id: params.id,
      simulatedPnlDelta: params.simulatedPnlDelta,
      counterfactualDetails: detailsObj,
      provenance,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluationHorizon,
      evaluatedAt,
      evidenceHash,
    });
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `UPDATE pg_mind_shadow_comparisons
       SET simulated_pnl_delta = $1,
           counterfactual_details_json = $2::jsonb,
           provenance = $3,
           evidence_provenance = $4,
           dataset_id = COALESCE($5, dataset_id),
           candle_source = COALESCE($6, candle_source),
           evaluation_horizon = COALESCE($7, evaluation_horizon),
           evaluated_at = $8::timestamptz,
           evidence_hash = $9
       WHERE id = $10`,
      [
        params.simulatedPnlDelta,
        detailsJson,
        provenance,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluationHorizon,
        evaluatedAt,
        evidenceHash,
        params.id,
      ]
    );
  });

  return true;
}

export function listShadowComparisons(
  mindId?: LearningMindId,
  limit = 50,
  shadowVersionId?: string
): MindShadowComparisonRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (mindId && shadowVersionId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_shadow_comparisons
         WHERE mind_id = ? AND shadow_version_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, shadowVersionId, safeLimit);
    return rows.map(mapShadowComparisonRow);
  }
  if (mindId) {
    assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_shadow_comparisons
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(mindId, safeLimit);
    return rows.map(mapShadowComparisonRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_shadow_comparisons
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapShadowComparisonRow);
}

/**
 * Canonical single-source-of-truth filter & deduplicator for mind reward evaluations.
 * Excludes non-evidence rows (UNRESOLVED / INSUFFICIENT_EVIDENCE) and non-finite netScore,
 * then deduplicates by (sourceType, sourceRefId), preferring ACTIVE over SHADOW (or newest).
 */
export function deduplicateAndFilterEvaluations(
  rows: MindRewardEvaluationRecord[],
  options?: { excludeUnresolved?: boolean; preferActive?: boolean }
): { unique: MindRewardEvaluationRecord[]; duplicatesRemovedCount: number; unresolvedExcludedCount: number } {
  const excludeUnresolved = options?.excludeUnresolved !== false;
  const preferActive = options?.preferActive !== false;

  let unresolvedExcludedCount = 0;
  const eligible: MindRewardEvaluationRecord[] = [];
  for (const r of rows) {
    if (!Number.isFinite(r.netScore)) continue;
    if (
      excludeUnresolved &&
      (r.outcomeClassification === 'UNRESOLVED' || r.outcomeClassification === 'INSUFFICIENT_EVIDENCE')
    ) {
      unresolvedExcludedCount += 1;
      continue;
    }
    eligible.push(r);
  }

  const dedupMap = new Map<string, MindRewardEvaluationRecord>();
  for (const evItem of eligible) {
    const key = `${evItem.sourceType}::${evItem.sourceRefId}`;
    const prev = dedupMap.get(key);
    if (!prev) {
      dedupMap.set(key, evItem);
      continue;
    }
    if (preferActive) {
      const prevIsActive = prev.evaluationMode === 'ACTIVE';
      const currIsActive = evItem.evaluationMode === 'ACTIVE';
      if ((currIsActive && !prevIsActive) || (currIsActive === prevIsActive && evItem.createdAt >= prev.createdAt)) {
        dedupMap.set(key, evItem);
      }
    } else if (evItem.createdAt >= prev.createdAt) {
      dedupMap.set(key, evItem);
    }
  }

  const unique = Array.from(dedupMap.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    unique,
    duplicatesRemovedCount: Math.max(0, eligible.length - unique.length),
    unresolvedExcludedCount,
  };
}

/**
 * Lists oldest matured unresolved shadow comparisons (created_at <= maxCreatedAtIso)
 * so counterfactual bar replay processes completed horizons first instead of newest unmatured cycles.
 */
export function listMaturedUnresolvedShadowComparisons(
  maxCreatedAtIso: string,
  limit = 25
): MindShadowComparisonRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, limit));
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_shadow_comparisons
       WHERE simulated_pnl_delta IS NULL
         AND created_at <= ?
         AND provenance != 'UNRESOLVED_NO_ENTRY_PRICE'
       ORDER BY created_at ASC
       LIMIT ?`
    )
    .all(maxCreatedAtIso, safeLimit);
  return rows.map(mapShadowComparisonRow);
}

export function countUnresolvedShadowComparisonsForMind(mindId: LearningMindId): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM pg_mind_shadow_comparisons
       WHERE mind_id = ? AND simulated_pnl_delta IS NULL`
    )
    .get(safeMind) as { cnt: number };
  return Number(row?.cnt || 0);
}

/**
 * Candidate-specific evidence count: counts ONLY unique, resolved evaluations explicitly tagged
 * with candidateVersionId and the requested evaluationMode (defaults to 'SHADOW').
 * Never counts UNRESOLVED / INSUFFICIENT_EVIDENCE or duplicate (source_type, source_ref_id) rows.
 */
export function countRewardEvaluationsForMind(
  mindId: LearningMindId,
  candidateVersionId: string,
  evaluationMode: MindEvaluationMode = 'SHADOW',
  options?: { includeUnresolved?: boolean }
): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  if (!candidateVersionId || !candidateVersionId.trim()) return 0;
  if (options?.includeUnresolved) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM pg_mind_reward_evaluations
         WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = ?`
      )
      .get(safeMind, candidateVersionId, evaluationMode) as { cnt: number };
    return Number(row?.cnt || 0);
  }
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT source_type || '::' || source_ref_id) AS cnt
       FROM pg_mind_reward_evaluations
       WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = ?
         AND (outcome_classification IS NULL OR outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE'))`
    )
    .get(safeMind, candidateVersionId, evaluationMode) as { cnt: number };
  return Number(row?.cnt || 0);
}

/**
 * Candidate-specific shadow comparison count: counts ONLY unique cycle_or_trade_id comparisons
 * where shadow_version_id matches candidateVersionId.
 */
export function countShadowComparisonsForMind(
  mindId: LearningMindId,
  candidateVersionId: string
): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  if (!candidateVersionId || !candidateVersionId.trim()) return 0;
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT cycle_or_trade_id) AS cnt
       FROM pg_mind_shadow_comparisons
       WHERE mind_id = ? AND shadow_version_id = ?`
    )
    .get(safeMind, candidateVersionId) as { cnt: number };
  return Number(row?.cnt || 0);
}

export function countVerifiedRewardEvaluationsForMind(
  mindId: LearningMindId,
  candidateVersionId: string,
  evaluationMode: MindEvaluationMode = 'SHADOW'
): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  if (!candidateVersionId || !candidateVersionId.trim()) return 0;
  const rows = db
    .prepare(
      `SELECT source_type, source_ref_id, evidence_provenance, dataset_id, candle_source, evidence_hash
       FROM pg_mind_reward_evaluations
       WHERE mind_id = ? AND weight_version_id = ? AND evaluation_mode = ?
         AND (outcome_classification IS NULL OR outcome_classification NOT IN ('UNRESOLVED', 'INSUFFICIENT_EVIDENCE'))`
    )
    .all(safeMind, candidateVersionId, evaluationMode) as Array<Record<string, unknown>>;
  const uniqueVerified = new Set<string>();
  for (const r of rows) {
    const gate = evaluateEvidenceGate({
      stage: 'PROMOTION',
      evidenceProvenance: r.evidence_provenance,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
    });
    if (gate.allowed) uniqueVerified.add(`${String(r.source_type)}::${String(r.source_ref_id)}`);
  }
  return uniqueVerified.size;
}

export function countVerifiedShadowComparisonsForMind(
  mindId: LearningMindId,
  candidateVersionId: string,
  activeVersionId?: string | null
): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  if (!candidateVersionId || !candidateVersionId.trim()) return 0;
  const rows = activeVersionId
    ? (db
        .prepare(
          `SELECT cycle_or_trade_id, evidence_provenance, dataset_id, candle_source, evidence_hash
           FROM pg_mind_shadow_comparisons
           WHERE mind_id = ? AND shadow_version_id = ? AND active_version_id = ?`
        )
        .all(safeMind, candidateVersionId, activeVersionId) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT cycle_or_trade_id, evidence_provenance, dataset_id, candle_source, evidence_hash
           FROM pg_mind_shadow_comparisons
           WHERE mind_id = ? AND shadow_version_id = ?`
        )
        .all(safeMind, candidateVersionId) as Array<Record<string, unknown>>);
  const uniqueVerified = new Set<string>();
  for (const r of rows) {
    const gate = evaluateEvidenceGate({
      stage: 'PROMOTION',
      evidenceProvenance: r.evidence_provenance,
      datasetId: r.dataset_id ? String(r.dataset_id) : null,
      candleSource: r.candle_source ? String(r.candle_source) : null,
      evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
    });
    if (gate.allowed) uniqueVerified.add(String(r.cycle_or_trade_id));
  }
  return uniqueVerified.size;
}

export function countLifetimeRewardEvaluationsForMind(
  mindId: LearningMindId,
  evaluationMode?: MindEvaluationMode
): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  if (evaluationMode) {
    const row = db
      .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations WHERE mind_id = ? AND evaluation_mode = ?`)
      .get(safeMind, evaluationMode) as { cnt: number };
    return Number(row?.cnt || 0);
  }
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations WHERE mind_id = ?`)
    .get(safeMind) as { cnt: number };
  return Number(row?.cnt || 0);
}

export function countLifetimeShadowComparisonsForMind(mindId: LearningMindId): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(mindId);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_shadow_comparisons WHERE mind_id = ?`)
    .get(safeMind) as { cnt: number };
  return Number(row?.cnt || 0);
}

export function insertValidationRun(record: MindValidationRunRecord): MindValidationRunRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const detailsJson = JSON.stringify(record.details ?? {});
  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(record.evidenceProvenance)
    ? record.evidenceProvenance
    : 'UNKNOWN';
  const datasetId = record.datasetId ?? null;
  const candleSource = record.candleSource ?? null;
  const evaluatedAt = record.evaluatedAt ?? record.createdAt;
  const evidenceHash = record.evidenceHash ?? record.reproducibilityHash;
  const normalized: MindValidationRunRecord = {
    ...record,
    evidenceProvenance,
    datasetId,
    candleSource,
    evaluatedAt,
    evidenceHash,
  };
  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_validation_runs (
        id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
        p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
        cost_stress_passed, reproducibility_hash, details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      normalized.id,
      normalized.mindId,
      normalized.candidateVersionId,
      normalized.baselineVersionId ?? null,
      normalized.passed ? 1 : 0,
      normalized.sampleSize,
      normalized.pairedCount,
      normalized.pValue ?? null,
      normalized.fdrQValue ?? null,
      normalized.ciLow ?? null,
      normalized.ciHigh ?? null,
      normalized.wilcoxonStat ?? null,
      normalized.dsr ?? null,
      normalized.pbo ?? null,
      normalized.brierScore ?? null,
      normalized.ece ?? null,
      normalized.costStressPassed ? 1 : 0,
      normalized.reproducibilityHash,
      detailsJson,
      normalized.createdAt,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluatedAt,
      evidenceHash
    );

    queueMindSyncOutbox('MIND_VALIDATION_RUN_SAVED', normalized.id, normalized as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_validation_runs (
        id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
        p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
        cost_stress_passed, reproducibility_hash, details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::timestamptz,$21,$22,$23,$24::timestamptz,$25)
      ON CONFLICT (id) DO NOTHING`,
      [
        normalized.id,
        normalized.mindId,
        normalized.candidateVersionId,
        normalized.baselineVersionId ?? null,
        normalized.passed,
        normalized.sampleSize,
        normalized.pairedCount,
        normalized.pValue ?? null,
        normalized.fdrQValue ?? null,
        normalized.ciLow ?? null,
        normalized.ciHigh ?? null,
        normalized.wilcoxonStat ?? null,
        normalized.dsr ?? null,
        normalized.pbo ?? null,
        normalized.brierScore ?? null,
        normalized.ece ?? null,
        normalized.costStressPassed,
        normalized.reproducibilityHash,
        detailsJson,
        normalized.createdAt,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluatedAt,
        evidenceHash,
      ]
    );
  });

  return normalized;
}

function mapValidationRunRow(r: Record<string, unknown>): MindValidationRunRecord {
  return {
    id: String(r.id),
    mindId: assertLearningMindId(String(r.mind_id)),
    candidateVersionId: String(r.candidate_version_id),
    baselineVersionId: r.baseline_version_id ? String(r.baseline_version_id) : null,
    passed: Boolean(Number(r.passed) === 1 || r.passed === true),
    sampleSize: Number(r.sample_size || 0),
    pairedCount: Number(r.paired_count || 0),
    pValue: r.p_value !== null && r.p_value !== undefined ? Number(r.p_value) : null,
    fdrQValue: r.fdr_q_value !== null && r.fdr_q_value !== undefined ? Number(r.fdr_q_value) : null,
    ciLow: r.ci_low !== null && r.ci_low !== undefined ? Number(r.ci_low) : null,
    ciHigh: r.ci_high !== null && r.ci_high !== undefined ? Number(r.ci_high) : null,
    wilcoxonStat: r.wilcoxon_stat !== null && r.wilcoxon_stat !== undefined ? Number(r.wilcoxon_stat) : null,
    dsr: r.dsr !== null && r.dsr !== undefined ? Number(r.dsr) : null,
    pbo: r.pbo !== null && r.pbo !== undefined ? Number(r.pbo) : null,
    brierScore: r.brier_score !== null && r.brier_score !== undefined ? Number(r.brier_score) : null,
    ece: r.ece !== null && r.ece !== undefined ? Number(r.ece) : null,
    costStressPassed: Boolean(Number(r.cost_stress_passed) === 1 || r.cost_stress_passed === true),
    reproducibilityHash: String(r.reproducibility_hash),
    evidenceProvenance: isValidEvidenceProvenance(r.evidence_provenance) ? r.evidence_provenance : 'UNKNOWN',
    datasetId: r.dataset_id ? String(r.dataset_id) : null,
    candleSource: r.candle_source ? String(r.candle_source) : null,
    evaluatedAt: r.evaluated_at ? String(r.evaluated_at) : null,
    evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
    details: parseJsonSafe<Record<string, unknown>>(r.details_json, {}),
    createdAt: String(r.created_at),
  };
}

export function getValidationRunById(id: string): MindValidationRunRecord | null {
  ensureMindLearningSqliteSchema();
  const r = db.prepare(`SELECT * FROM pg_mind_validation_runs WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return r ? mapValidationRunRow(r) : null;
}

export function listValidationRuns(mindId?: LearningMindId, candidateVersionId?: string, limit = 30): MindValidationRunRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  let rows: Array<Record<string, unknown>>;
  if (candidateVersionId) {
    rows = db.prepare(`SELECT * FROM pg_mind_validation_runs WHERE candidate_version_id = ? ORDER BY created_at DESC LIMIT ?`).all(candidateVersionId, safeLimit) as Array<Record<string, unknown>>;
  } else if (mindId) {
    assertLearningMindId(mindId);
    rows = db.prepare(`SELECT * FROM pg_mind_validation_runs WHERE mind_id = ? ORDER BY created_at DESC LIMIT ?`).all(mindId, safeLimit) as Array<Record<string, unknown>>;
  } else {
    rows = db.prepare(`SELECT * FROM pg_mind_validation_runs ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>;
  }
  return rows.map(mapValidationRunRow);
}

export function insertChallengerReview(record: MindChallengerReviewRecord): MindChallengerReviewRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const riskFlagsJson = JSON.stringify(record.riskFlags ?? []);
  const leakageFlagsJson = JSON.stringify(record.leakageFlags ?? []);
  const detailsJson = JSON.stringify(record.details ?? {});
  const evidenceProvenance: MindEvidenceProvenance = isValidEvidenceProvenance(record.evidenceProvenance)
    ? record.evidenceProvenance
    : 'UNKNOWN';
  const datasetId = record.datasetId ?? null;
  const candleSource = record.candleSource ?? null;
  const evaluatedAt = record.evaluatedAt ?? record.createdAt;
  const evidenceHash =
    record.evidenceHash ??
    computeEvidenceHash({
      id: record.id,
      mindId: record.mindId,
      candidateVersionId: record.candidateVersionId,
      verdict: record.verdict,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluatedAt,
    });
  const normalized: MindChallengerReviewRecord = {
    ...record,
    evidenceProvenance,
    datasetId,
    candleSource,
    evaluatedAt,
    evidenceHash,
  };

  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_challenger_reviews (
        id, mind_id, candidate_version_id, verdict, risk_flags_json,
        concentration_score, single_weight_sensitivity, cost_collapse_flag,
        temporal_instability_score, leakage_flags_json, details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      normalized.id,
      normalized.mindId,
      normalized.candidateVersionId,
      normalized.verdict,
      riskFlagsJson,
      normalized.concentrationScore,
      normalized.singleWeightSensitivity,
      normalized.costCollapseFlag ? 1 : 0,
      normalized.temporalInstabilityScore,
      leakageFlagsJson,
      detailsJson,
      normalized.createdAt,
      evidenceProvenance,
      datasetId,
      candleSource,
      evaluatedAt,
      evidenceHash
    );

    queueMindSyncOutbox('MIND_CHALLENGER_REVIEW_SAVED', normalized.id, normalized as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_challenger_reviews (
        id, mind_id, candidate_version_id, verdict, risk_flags_json,
        concentration_score, single_weight_sensitivity, cost_collapse_flag,
        temporal_instability_score, leakage_flags_json, details_json, created_at,
        evidence_provenance, dataset_id, candle_source, evaluated_at, evidence_hash
      ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::timestamptz,$13,$14,$15,$16::timestamptz,$17)
      ON CONFLICT (id) DO NOTHING`,
      [
        normalized.id,
        normalized.mindId,
        normalized.candidateVersionId,
        normalized.verdict,
        riskFlagsJson,
        normalized.concentrationScore,
        normalized.singleWeightSensitivity,
        normalized.costCollapseFlag,
        normalized.temporalInstabilityScore,
        leakageFlagsJson,
        detailsJson,
        normalized.createdAt,
        evidenceProvenance,
        datasetId,
        candleSource,
        evaluatedAt,
        evidenceHash,
      ]
    );
  });

  return normalized;
}

export function listChallengerReviews(mindId?: LearningMindId, candidateVersionId?: string, limit = 30): MindChallengerReviewRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  let rows: Array<Record<string, unknown>>;
  if (candidateVersionId) {
    rows = db.prepare(`SELECT * FROM pg_mind_challenger_reviews WHERE candidate_version_id = ? ORDER BY created_at DESC LIMIT ?`).all(candidateVersionId, safeLimit) as Array<Record<string, unknown>>;
  } else if (mindId) {
    assertLearningMindId(mindId);
    rows = db.prepare(`SELECT * FROM pg_mind_challenger_reviews WHERE mind_id = ? ORDER BY created_at DESC LIMIT ?`).all(mindId, safeLimit) as Array<Record<string, unknown>>;
  } else {
    rows = db.prepare(`SELECT * FROM pg_mind_challenger_reviews ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>;
  }
  return rows.map((r) => ({
    id: String(r.id),
    mindId: assertLearningMindId(String(r.mind_id)),
    candidateVersionId: String(r.candidate_version_id),
    verdict: String(r.verdict) as MindChallengerReviewRecord['verdict'],
    riskFlags: parseJsonSafe<string[]>(r.risk_flags_json, []),
    concentrationScore: Number(r.concentration_score || 0),
    singleWeightSensitivity: Number(r.single_weight_sensitivity || 0),
    costCollapseFlag: Boolean(Number(r.cost_collapse_flag) === 1 || r.cost_collapse_flag === true),
    temporalInstabilityScore: Number(r.temporal_instability_score || 0),
    leakageFlags: parseJsonSafe<string[]>(r.leakage_flags_json, []),
    evidenceProvenance: isValidEvidenceProvenance(r.evidence_provenance) ? r.evidence_provenance : 'UNKNOWN',
    datasetId: r.dataset_id ? String(r.dataset_id) : null,
    candleSource: r.candle_source ? String(r.candle_source) : null,
    evaluatedAt: r.evaluated_at ? String(r.evaluated_at) : null,
    evidenceHash: r.evidence_hash ? String(r.evidence_hash) : null,
    details: parseJsonSafe<Record<string, unknown>>(r.details_json, {}),
    createdAt: String(r.created_at),
  }));
}

export function insertDriftEvent(record: MindDriftEventRecord): MindDriftEventRecord {
  ensureMindLearningSqliteSchema();
  assertLearningMindId(record.mindId);
  const detailsJson = JSON.stringify(record.details ?? {});
  db.transaction(() => {
    db.prepare(
      `INSERT INTO pg_mind_drift_events (
        id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
        calibration_decay, data_quality_score, action_taken, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id,
      record.mindId,
      record.driftState,
      record.psiScore ?? null,
      record.ksStat ?? null,
      record.rewardDriftZ ?? null,
      record.calibrationDecay ?? null,
      record.dataQualityScore ?? null,
      record.actionTaken,
      detailsJson,
      record.createdAt
    );

    queueMindSyncOutbox('MIND_DRIFT_EVENT_SAVED', record.id, record as unknown as Record<string, unknown>);
  })();

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_drift_events (
        id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
        calibration_decay, data_quality_score, action_taken, details_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::timestamptz)
      ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.mindId,
        record.driftState,
        record.psiScore ?? null,
        record.ksStat ?? null,
        record.rewardDriftZ ?? null,
        record.calibrationDecay ?? null,
        record.dataQualityScore ?? null,
        record.actionTaken,
        detailsJson,
        record.createdAt,
      ]
    );
  });

  return record;
}

export function listDriftEvents(mindId?: LearningMindId, limit = 30): MindDriftEventRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = mindId
    ? (db.prepare(`SELECT * FROM pg_mind_drift_events WHERE mind_id = ? ORDER BY created_at DESC LIMIT ?`).all(assertLearningMindId(mindId), safeLimit) as Array<Record<string, unknown>>)
    : (db.prepare(`SELECT * FROM pg_mind_drift_events ORDER BY created_at DESC LIMIT ?`).all(safeLimit) as Array<Record<string, unknown>>);
  return rows.map((r) => ({
    id: String(r.id),
    mindId: assertLearningMindId(String(r.mind_id)),
    driftState: String(r.drift_state) as MindDriftState,
    psiScore: r.psi_score !== null && r.psi_score !== undefined ? Number(r.psi_score) : null,
    ksStat: r.ks_stat !== null && r.ks_stat !== undefined ? Number(r.ks_stat) : null,
    rewardDriftZ: r.reward_drift_z !== null && r.reward_drift_z !== undefined ? Number(r.reward_drift_z) : null,
    calibrationDecay: r.calibration_decay !== null && r.calibration_decay !== undefined ? Number(r.calibration_decay) : null,
    dataQualityScore: r.data_quality_score !== null && r.data_quality_score !== undefined ? Number(r.data_quality_score) : null,
    actionTaken: String(r.action_taken),
    details: parseJsonSafe<Record<string, unknown>>(r.details_json, {}),
    createdAt: String(r.created_at),
  }));
}

function toIsoTimestamp(value: unknown, fallback = new Date().toISOString()): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return fallback;
}

function toOptionalIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return null;
}

function toJsonText(value: unknown, fallback = '{}'): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.stringify(value);
  } catch {
    return fallback;
  }
}

export async function pushMindLearningToPostgres(
  poolOverride?: Pool | null,
  sqliteDbOverride?: Database.Database
): Promise<{
  pushed: boolean;
  pushedVersions: number;
  pushedPendingDeltas: number;
  counts: {
    stressSimulations: number;
    weightVersions: number;
    rewardEvaluations: number;
    shadowComparisons: number;
    learningMemory: number;
    pushedPendingDeltas: number;
  };
}> {
  const counts = {
    stressSimulations: 0,
    weightVersions: 0,
    rewardEvaluations: 0,
    shadowComparisons: 0,
    learningMemory: 0,
    pushedPendingDeltas: 0,
  };
  const targetDb = sqliteDbOverride ?? db;
  ensureMindLearningSqliteSchemaOn(targetDb);

  const pool = poolOverride !== undefined ? poolOverride : postgresPoolProvider ? await postgresPoolProvider() : null;
  if (!pool) return { pushed: false, pushedVersions: 0, pushedPendingDeltas: 0, counts };

  try {
    const stressRows = targetDb
      .prepare(`SELECT * FROM pg_mind_stress_simulations ORDER BY created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    for (const r of stressRows) {
      await pool.query(
        `INSERT INTO pg_mind_stress_simulations (
          id, mind_id, candidate_version_id, scenario_code, scenario_label,
          passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
          cost_multiplier, provenance, details_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz)
        ON CONFLICT (id) DO NOTHING`,
        [
          r.id,
          r.mind_id,
          r.candidate_version_id,
          r.scenario_code,
          r.scenario_label,
          Number(r.passed) === 1 || r.passed === true,
          Number(r.worst_drawdown_pct),
          Number(r.worst_loss_usd),
          Number(r.risk_cap_breached) === 1 || r.risk_cap_breached === true,
          Number(r.cost_multiplier ?? 3.0),
          r.provenance ?? 'SYNTHETIC_SCENARIO',
          toJsonText(r.details_json, '{}'),
          toIsoTimestamp(r.created_at),
        ]
      );
      counts.stressSimulations += 1;
    }

    const confirmedStressIds = new Set<string>();
    const pgStressRes = await pool.query(`SELECT id FROM pg_mind_stress_simulations`);
    for (const row of pgStressRes.rows) {
      if (row.id) confirmedStressIds.add(String(row.id));
    }

    const versionRows = targetDb
      .prepare(`SELECT * FROM pg_mind_weight_versions ORDER BY mind_id ASC, version_number ASC`)
      .all() as Array<Record<string, unknown>>;
    const localToPgVersionId = new Map<string, string>();
    for (const v of versionRows) {
      const rawStressId = v.last_stress_sim_id ? String(v.last_stress_sim_id) : null;
      const safeStressId =
        rawStressId && confirmedStressIds.has(rawStressId)
          ? rawStressId
          : await resolvePgSafeStressSimId(pool, rawStressId, targetDb);
      if (safeStressId) confirmedStressIds.add(safeStressId);

      const existingPgAtVersion = await pool.query(
        `SELECT id, status, promoted_by, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = $1 AND version_number = $2 LIMIT 1`,
        [v.mind_id, Number(v.version_number)]
      );
      if (existingPgAtVersion.rows.length > 0 && String(existingPgAtVersion.rows[0].id) !== String(v.id)) {
        localToPgVersionId.set(String(v.id), String(existingPgAtVersion.rows[0].id));
        continue;
      }

      if (String(v.status) === 'ACTIVE') {
        const activePg = await pool.query(
          `SELECT id, version_number, promoted_at, created_at FROM pg_mind_weight_versions WHERE mind_id = $1 AND status = 'ACTIVE' AND id != $2 LIMIT 1`,
          [v.mind_id, v.id]
        );
        if (activePg.rows.length > 0) {
          const remoteTs = toOptionalIsoTimestamp(activePg.rows[0].promoted_at) || toIsoTimestamp(activePg.rows[0].created_at);
          const localTs = toOptionalIsoTimestamp(v.promoted_at) || toIsoTimestamp(v.created_at);
          const localWins =
            Number(v.version_number) > Number(activePg.rows[0].version_number) ||
            (Number(v.version_number) === Number(activePg.rows[0].version_number) && localTs > remoteTs);
          if (localWins) {
            await pool.query(
              `UPDATE pg_mind_weight_versions SET status = 'ARCHIVED', lifecycle_state = 'ARCHIVED', is_frozen = FALSE WHERE id = $1 AND status = 'ACTIVE'`,
              [activePg.rows[0].id]
            );
          } else {
            await pool.query(
              `INSERT INTO pg_mind_weight_versions (
                id, mind_id, version_number, parent_version_id, status,
                lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
                weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
                mgr003_cleared, mgr004_cleared, is_frozen, frozen_at, evidence_target_evals, evidence_target_comparisons,
                sha256_hash, change_reason, promoted_by, created_at, promoted_at
              ) VALUES ($1,$2,$3,$4,'ARCHIVED','ARCHIVED',$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,FALSE,$16::timestamptz,$17,$18,$19,$20,$21,$22::timestamptz,$23::timestamptz)
              ON CONFLICT (id) DO NOTHING`,
              [
                v.id,
                v.mind_id,
                Number(v.version_number),
                v.parent_version_id ?? null,
                v.validation_run_id ?? null,
                v.challenger_verdict ?? null,
                v.challenger_run_id ?? null,
                v.drift_state ?? 'NORMAL',
                v.provenance ?? 'SYSTEM_LEARNED',
                toJsonText(v.weights_json, '{}'),
                toJsonText(v.bounds_json, '{}'),
                Number(v.reward_score_at_save ?? 0),
                safeStressId,
                Number(v.mgr003_cleared) === 1 || v.mgr003_cleared === true,
                Number(v.mgr004_cleared) === 1 || v.mgr004_cleared === true,
                toOptionalIsoTimestamp(v.frozen_at),
                Number(v.evidence_target_evals ?? 15) || 15,
                Number(v.evidence_target_comparisons ?? 10) || 10,
                String(v.sha256_hash),
                String(v.change_reason),
                v.promoted_by ?? null,
                toIsoTimestamp(v.created_at),
                toOptionalIsoTimestamp(v.promoted_at),
              ]
            );
            localToPgVersionId.set(String(v.id), String(v.id));
            counts.weightVersions += 1;
            continue;
          }
        }
      }

      await pool.query(
        `INSERT INTO pg_mind_weight_versions (
          id, mind_id, version_number, parent_version_id, status,
          lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
          weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
          mgr003_cleared, mgr004_cleared, is_frozen, frozen_at, evidence_target_evals, evidence_target_comparisons,
          sha256_hash, change_reason, promoted_by, created_at, promoted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$18,$19::timestamptz,$20,$21,$22,$23,$24,$25::timestamptz,$26::timestamptz)
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          lifecycle_state = EXCLUDED.lifecycle_state,
          validation_run_id = COALESCE(EXCLUDED.validation_run_id, pg_mind_weight_versions.validation_run_id),
          challenger_verdict = COALESCE(EXCLUDED.challenger_verdict, pg_mind_weight_versions.challenger_verdict),
          challenger_run_id = COALESCE(EXCLUDED.challenger_run_id, pg_mind_weight_versions.challenger_run_id),
          drift_state = COALESCE(EXCLUDED.drift_state, pg_mind_weight_versions.drift_state),
          last_stress_sim_id = COALESCE(EXCLUDED.last_stress_sim_id, pg_mind_weight_versions.last_stress_sim_id),
          mgr003_cleared = EXCLUDED.mgr003_cleared,
          mgr004_cleared = EXCLUDED.mgr004_cleared,
          is_frozen = EXCLUDED.is_frozen,
          frozen_at = COALESCE(EXCLUDED.frozen_at, pg_mind_weight_versions.frozen_at),
          change_reason = EXCLUDED.change_reason,
          promoted_by = COALESCE(EXCLUDED.promoted_by, pg_mind_weight_versions.promoted_by),
          promoted_at = COALESCE(EXCLUDED.promoted_at, pg_mind_weight_versions.promoted_at)
          WHERE pg_mind_weight_versions.status != EXCLUDED.status
             OR (EXCLUDED.promoted_at IS NOT NULL AND (pg_mind_weight_versions.promoted_at IS NULL OR EXCLUDED.promoted_at > pg_mind_weight_versions.promoted_at))`,
        [
          v.id,
          v.mind_id,
          Number(v.version_number),
          v.parent_version_id ?? null,
          String(v.status),
          String(v.lifecycle_state || inferLifecycleFromStatus(String(v.status) as MindWeightVersionStatus)),
          v.validation_run_id ?? null,
          v.challenger_verdict ?? null,
          v.challenger_run_id ?? null,
          v.drift_state ?? 'NORMAL',
          v.provenance ?? 'SYSTEM_LEARNED',
          toJsonText(v.weights_json, '{}'),
          toJsonText(v.bounds_json, '{}'),
          Number(v.reward_score_at_save ?? 0),
          safeStressId,
          Number(v.mgr003_cleared) === 1 || v.mgr003_cleared === true,
          Number(v.mgr004_cleared) === 1 || v.mgr004_cleared === true,
          Number(v.is_frozen) === 1 || v.is_frozen === true,
          toOptionalIsoTimestamp(v.frozen_at),
          Number(v.evidence_target_evals ?? 15) || 15,
          Number(v.evidence_target_comparisons ?? 10) || 10,
          String(v.sha256_hash),
          String(v.change_reason),
          v.promoted_by ?? null,
          toIsoTimestamp(v.created_at),
          toOptionalIsoTimestamp(v.promoted_at),
        ]
      );
      localToPgVersionId.set(String(v.id), String(v.id));
      counts.weightVersions += 1;
    }

    const evalBatchSize = 500;
    for (let offset = 0; ; offset += evalBatchSize) {
      const evalRows = targetDb
        .prepare(`SELECT * FROM pg_mind_reward_evaluations ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`)
        .all(evalBatchSize, offset) as Array<Record<string, unknown>>;
      if (evalRows.length === 0) break;
      for (const e of evalRows) {
        await pool.query(
          `INSERT INTO pg_mind_reward_evaluations (
            id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
            reward_points, penalty_points, net_score, outcome_pnl, regime_label,
            metrics_json, component_scores_json, outcome_classification, causal_attribution_weight,
            reason, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            e.id,
            e.mind_id,
            e.source_type,
            e.source_ref_id,
            e.weight_version_id ?? null,
            e.evaluation_mode ?? 'SHADOW',
            Number(e.reward_points),
            Number(e.penalty_points),
            Number(e.net_score),
            e.outcome_pnl !== null && e.outcome_pnl !== undefined ? Number(e.outcome_pnl) : null,
            e.regime_label ?? null,
            toJsonText(e.metrics_json, '{}'),
            toJsonText(e.component_scores_json, '{}'),
            e.outcome_classification ?? null,
            e.causal_attribution_weight !== null && e.causal_attribution_weight !== undefined
              ? Number(e.causal_attribution_weight)
              : null,
            String(e.reason),
            toIsoTimestamp(e.created_at),
          ]
        );
        counts.rewardEvaluations += 1;
      }
      if (evalRows.length < evalBatchSize) break;
    }

    const cmpRows = targetDb
      .prepare(`SELECT * FROM pg_mind_shadow_comparisons ORDER BY created_at ASC, id ASC`)
      .all() as Array<Record<string, unknown>>;
    for (const c of cmpRows) {
      const rawActiveId = String(c.active_version_id);
      const rawShadowId = String(c.shadow_version_id);
      let pgActiveId = localToPgVersionId.get(rawActiveId) ?? null;
      if (!pgActiveId) {
        pgActiveId = await ensureWeightVersionInPg(pool, rawActiveId, targetDb);
        if (pgActiveId) localToPgVersionId.set(rawActiveId, pgActiveId);
      }
      let pgShadowId = localToPgVersionId.get(rawShadowId) ?? null;
      if (!pgShadowId) {
        pgShadowId = await ensureWeightVersionInPg(pool, rawShadowId, targetDb);
        if (pgShadowId) localToPgVersionId.set(rawShadowId, pgShadowId);
      }
      if (!pgActiveId || !pgShadowId) {
        recordLearningMirrorFailure(
          new Error(`PG_PUSH_CMP_VERSION_MISSING: ${rawActiveId} / ${rawShadowId}`),
          {
            source: 'PUSH_SYNC_CMP',
            errorCode: 'PG_PUSH_CMP_VERSION_MISSING',
            context: { rawActiveId, rawShadowId },
          }
        );
        continue;
      }

      await pool.query(
        `INSERT INTO pg_mind_shadow_comparisons (
          id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
          active_decision, shadow_decision, diverged, active_confidence,
          shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json, details_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz)
        ON CONFLICT (id) DO UPDATE SET
          simulated_pnl_delta = COALESCE(EXCLUDED.simulated_pnl_delta, pg_mind_shadow_comparisons.simulated_pnl_delta),
          counterfactual_details_json = CASE
            WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
              THEN EXCLUDED.counterfactual_details_json
            ELSE pg_mind_shadow_comparisons.counterfactual_details_json
          END,
          provenance = CASE
            WHEN EXCLUDED.simulated_pnl_delta IS NOT NULL OR pg_mind_shadow_comparisons.simulated_pnl_delta IS NULL
              THEN EXCLUDED.provenance
            ELSE pg_mind_shadow_comparisons.provenance
          END`,
        [
          c.id,
          c.mind_id,
          c.cycle_or_trade_id,
          pgActiveId,
          pgShadowId,
          c.active_decision,
          c.shadow_decision,
          Number(c.diverged) === 1 || c.diverged === true,
          c.active_confidence !== null && c.active_confidence !== undefined ? Number(c.active_confidence) : null,
          c.shadow_confidence !== null && c.shadow_confidence !== undefined ? Number(c.shadow_confidence) : null,
          c.simulated_pnl_delta !== null && c.simulated_pnl_delta !== undefined ? Number(c.simulated_pnl_delta) : null,
          c.provenance ?? 'LIVE_CYCLE_SHADOW_COMPARE',
          toJsonText(c.counterfactual_details_json, '{}'),
          toJsonText(c.details_json, '{}'),
          toIsoTimestamp(c.created_at),
        ]
      );
      counts.shadowComparisons += 1;
    }

    const memoryRows = targetDb
      .prepare(`SELECT * FROM pg_mind_learning_memory ORDER BY updated_at ASC`)
      .all() as Array<Record<string, unknown>>;
    for (const m of memoryRows) {
      await pool.query(
        `INSERT INTO pg_mind_learning_memory (
          id, mind_id, memory_type, memory_key, memory_value,
          memory_category, evidence_status, confidence, regime, session_name, error_class,
          source_decision_id, related_version_ids_json, evidence_ids_json, expires_at,
          conflict_flag, stale_flag, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::timestamptz,$16,$17,$18::timestamptz,$19::timestamptz)
        ON CONFLICT (mind_id, memory_type, memory_key) DO UPDATE SET
          memory_value = EXCLUDED.memory_value,
          memory_category = EXCLUDED.memory_category,
          evidence_status = EXCLUDED.evidence_status,
          confidence = EXCLUDED.confidence,
          conflict_flag = EXCLUDED.conflict_flag,
          stale_flag = EXCLUDED.stale_flag,
          updated_at = EXCLUDED.updated_at
          WHERE pg_mind_learning_memory.updated_at < EXCLUDED.updated_at`,
        [
          m.id,
          m.mind_id,
          m.memory_type,
          m.memory_key,
          toJsonText(m.memory_value, '{}'),
          m.memory_category ?? 'EPISODIC_DECISION',
          m.evidence_status ?? 'HYPOTHESIS',
          Number(m.confidence ?? 0.5),
          m.regime ?? null,
          m.session_name ?? null,
          m.error_class ?? null,
          m.source_decision_id ?? null,
          toJsonText(m.related_version_ids_json, '[]'),
          toJsonText(m.evidence_ids_json, '[]'),
          toOptionalIsoTimestamp(m.expires_at),
          Number(m.conflict_flag) === 1 || m.conflict_flag === true,
          Number(m.stale_flag) === 1 || m.stale_flag === true,
          toIsoTimestamp(m.created_at),
          toIsoTimestamp(m.updated_at),
        ]
      );
      counts.learningMemory += 1;
    }

    const histBatchSize = 500;
    for (let offset = 0; ; offset += histBatchSize) {
      const valRows = targetDb
        .prepare(`SELECT * FROM pg_mind_validation_runs ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`)
        .all(histBatchSize, offset) as Array<Record<string, unknown>>;
      if (valRows.length === 0) break;
      for (const vr of valRows) {
        await pool.query(
          `INSERT INTO pg_mind_validation_runs (
            id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
            p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
            cost_stress_passed, reproducibility_hash, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            vr.id, vr.mind_id, vr.candidate_version_id, vr.baseline_version_id ?? null,
            Number(vr.passed) === 1 || vr.passed === true,
            Number(vr.sample_size || 0), Number(vr.paired_count || 0),
            vr.p_value ?? null, vr.fdr_q_value ?? null, vr.ci_low ?? null, vr.ci_high ?? null,
            vr.wilcoxon_stat ?? null, vr.dsr ?? null, vr.pbo ?? null, vr.brier_score ?? null, vr.ece ?? null,
            Number(vr.cost_stress_passed) === 1 || vr.cost_stress_passed === true,
            String(vr.reproducibility_hash || ''), toJsonText(vr.details_json, '{}'), toIsoTimestamp(vr.created_at),
          ]
        );
      }
      if (valRows.length < histBatchSize) break;
    }

    for (let offset = 0; ; offset += histBatchSize) {
      const chRows = targetDb
        .prepare(`SELECT * FROM pg_mind_challenger_reviews ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`)
        .all(histBatchSize, offset) as Array<Record<string, unknown>>;
      if (chRows.length === 0) break;
      for (const cr of chRows) {
        await pool.query(
          `INSERT INTO pg_mind_challenger_reviews (
            id, mind_id, candidate_version_id, verdict, risk_flags_json,
            concentration_score, single_weight_sensitivity, cost_collapse_flag,
            temporal_instability_score, leakage_flags_json, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            cr.id, cr.mind_id, cr.candidate_version_id, cr.verdict, toJsonText(cr.risk_flags_json, '[]'),
            Number(cr.concentration_score || 0), Number(cr.single_weight_sensitivity || 0),
            Number(cr.cost_collapse_flag) === 1 || cr.cost_collapse_flag === true,
            Number(cr.temporal_instability_score || 0), toJsonText(cr.leakage_flags_json, '[]'),
            toJsonText(cr.details_json, '{}'), toIsoTimestamp(cr.created_at),
          ]
        );
      }
      if (chRows.length < histBatchSize) break;
    }

    for (let offset = 0; ; offset += histBatchSize) {
      const drRows = targetDb
        .prepare(`SELECT * FROM pg_mind_drift_events ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`)
        .all(histBatchSize, offset) as Array<Record<string, unknown>>;
      if (drRows.length === 0) break;
      for (const dr of drRows) {
        await pool.query(
          `INSERT INTO pg_mind_drift_events (
            id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
            calibration_decay, data_quality_score, action_taken, details_json, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::timestamptz)
          ON CONFLICT (id) DO NOTHING`,
          [
            dr.id, dr.mind_id, dr.drift_state, dr.psi_score ?? null, dr.ks_stat ?? null, dr.reward_drift_z ?? null,
            dr.calibration_decay ?? null, dr.data_quality_score ?? null, String(dr.action_taken || ''),
            toJsonText(dr.details_json, '{}'), toIsoTimestamp(dr.created_at),
          ]
        );
      }
      if (drRows.length < histBatchSize) break;
    }

    let pushedPendingCount = 0;
    const pendingBatchSize = 500;
    for (let offset = 0; ; offset += pendingBatchSize) {
      const pendingRows = targetDb
        .prepare(`SELECT * FROM pg_mind_pending_deltas ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`)
        .all(pendingBatchSize, offset) as Array<Record<string, unknown>>;
      if (pendingRows.length === 0) break;
      for (const pd of pendingRows) {
        await pool.query(
          `INSERT INTO pg_mind_pending_deltas (
            id, mind_id, frozen_candidate_id, source_type, source_ref_id, idempotency_key,
            proposed_deltas_json, algorithm_used, avg_net_score, change_reason,
            status, applied_to_version_id, resolution_note, created_at, applied_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15::timestamptz)
          ON CONFLICT (idempotency_key) DO UPDATE SET
            status = CASE
              WHEN pg_mind_pending_deltas.status = 'PENDING' AND EXCLUDED.status IN ('APPLIED','DISCARDED')
                THEN EXCLUDED.status
              ELSE pg_mind_pending_deltas.status
            END,
            applied_to_version_id = COALESCE(EXCLUDED.applied_to_version_id, pg_mind_pending_deltas.applied_to_version_id),
            resolution_note = COALESCE(EXCLUDED.resolution_note, pg_mind_pending_deltas.resolution_note),
            applied_at = COALESCE(EXCLUDED.applied_at, pg_mind_pending_deltas.applied_at)`,
          [
            pd.id,
            pd.mind_id,
            pd.frozen_candidate_id ?? null,
            pd.source_type ?? 'SYSTEM_ADJUSTMENT',
            pd.source_ref_id ?? null,
            String(pd.idempotency_key),
            toJsonText(pd.proposed_deltas_json, '{}'),
            String(pd.algorithm_used || 'SYSTEM_LEARNED'),
            Number(pd.avg_net_score ?? 0),
            String(pd.change_reason || ''),
            String(pd.status || 'PENDING'),
            pd.applied_to_version_id ?? null,
            pd.resolution_note ?? null,
            toIsoTimestamp(pd.created_at),
            toOptionalIsoTimestamp(pd.applied_at),
          ]
        );
        pushedPendingCount += 1;
      }
      if (pendingRows.length < pendingBatchSize) break;
    }
    counts.pushedPendingDeltas = pushedPendingCount;

    // Flush pending Outbox events ready for retry during push (drain up to 10 batches)
    for (let pass = 0; pass < 10; pass += 1) {
      const outboxRes = await processMindSyncOutbox(pool, targetDb, 100, { respectBackoff: true }).catch((outboxErr) => {
        console.warn('[MindLearningPostgres] Outbox sync warning:', outboxErr);
        return { processed: 0, failed: 1 };
      });
      if (outboxRes.processed === 0 || outboxRes.failed > 0) break;
    }

    console.log(
      `[MindLearningPostgres] Synced to PG: versions=${counts.weightVersions}, stress=${counts.stressSimulations}, evals=${counts.rewardEvaluations}, comparisons=${counts.shadowComparisons}, memory=${counts.learningMemory}`
    );

    return {
      pushed: true,
      pushedVersions: counts.weightVersions,
      pushedPendingDeltas: counts.pushedPendingDeltas,
      counts,
    };
  } catch (err) {
    recordLearningMirrorFailure(err, { source: 'PUSH_SYNC', errorCode: 'PG_PUSH_SYNC_FAILED' });
    console.warn('[MindLearningPostgres] Push sync error:', err instanceof Error ? err.message : err);
    return {
      pushed: false,
      pushedVersions: 0,
      pushedPendingDeltas: 0,
      counts,
    };
  }
}

export async function hydrateMindLearningFromPostgres(
  poolOverride?: Pool | null,
  sqliteDbOverride?: Database.Database
): Promise<{
  hydrated: boolean;
  counts: {
    stressSimulations: number;
    weightVersions: number;
    rewardEvaluations: number;
    shadowComparisons: number;
    learningMemory: number;
    pendingDeltas?: number;
  };
}> {
  const counts = {
    stressSimulations: 0,
    weightVersions: 0,
    rewardEvaluations: 0,
    shadowComparisons: 0,
    learningMemory: 0,
    pendingDeltas: 0,
  };
  const targetDb = sqliteDbOverride ?? db;
  ensureMindLearningSqliteSchemaOn(targetDb);

  const pool = poolOverride !== undefined ? poolOverride : postgresPoolProvider ? await postgresPoolProvider() : null;
  if (!pool) return { hydrated: false, counts };

  try {
    const rowLimit = Math.max(
      100,
      Math.min(500, Number(process.env.PG_STARTUP_MIND_LIMIT || 300) || 300)
    );

    // Hydrate sequentially table-by-table: fetch -> SQLite tx insert -> release array.
    // Preserves FK ordering (stress_simulations -> weight_versions -> shadow_comparisons)
    // while preventing all 9 pg_mind_* result sets from sitting in RAM simultaneously.

    // 1. pg_mind_stress_simulations
    {
      let stressRows: any[] = (
        await pool.query(`SELECT * FROM pg_mind_stress_simulations ORDER BY created_at DESC LIMIT $1`, [rowLimit])
      ).rows.reverse();
      targetDb.transaction((rows: any[]) => {
        const insStress = targetDb.prepare(
          `INSERT OR IGNORE INTO pg_mind_stress_simulations (
            id, mind_id, candidate_version_id, scenario_code, scenario_label,
            passed, worst_drawdown_pct, worst_loss_usd, risk_cap_breached,
            cost_multiplier, provenance, details_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of rows) {
          const info = insStress.run(
            String(r.id),
            String(r.mind_id),
            String(r.candidate_version_id),
            String(r.scenario_code),
            String(r.scenario_label),
            Number(r.passed) === 1 || r.passed === true ? 1 : 0,
            Number(r.worst_drawdown_pct),
            Number(r.worst_loss_usd),
            Number(r.risk_cap_breached) === 1 || r.risk_cap_breached === true ? 1 : 0,
            Number(r.cost_multiplier ?? 3.0),
            r.provenance ? String(r.provenance) : 'SYNTHETIC_SCENARIO',
            toJsonText(r.details_json, '{}'),
            toIsoTimestamp(r.created_at)
          );
          counts.stressSimulations += info.changes;
        }
      })(stressRows);
      stressRows = [];
    }

    // 2. pg_mind_weight_versions (per mind so no mind loses its ACTIVE/SHADOW/STRESS_PASSED lineage)
    {
      const versionRowsById = new Map<string, any>();
      for (const mId of ALLOWED_LEARNING_MINDS) {
        try {
          const activeShadowRes = await pool.query(
            `SELECT * FROM pg_mind_weight_versions WHERE mind_id = $1 AND status IN ('ACTIVE', 'SHADOW', 'STRESS_PASSED') ORDER BY version_number DESC LIMIT 10`,
            [mId]
          );
          for (const r of activeShadowRes.rows) {
            versionRowsById.set(String(r.id), r);
            recordObservedPgMaxVersion(mId, Number(r.version_number));
          }
          const recentRes = await pool.query(
            `SELECT * FROM pg_mind_weight_versions WHERE mind_id = $1 ORDER BY version_number DESC LIMIT 25`,
            [mId]
          );
          for (const r of recentRes.rows) {
            versionRowsById.set(String(r.id), r);
            recordObservedPgMaxVersion(mId, Number(r.version_number));
          }
        } catch {
          // Fallback below if mock pool only handles the combined query
        }
      }
      let versionRows = Array.from(versionRowsById.values());
      versionRowsById.clear();
      if (versionRows.length === 0) {
        const combinedVerRes = await pool.query(
          `SELECT * FROM pg_mind_weight_versions ORDER BY mind_id ASC, version_number DESC LIMIT $1`,
          [Math.min(500, rowLimit + 200)]
        );
        versionRows = combinedVerRes.rows;
        for (const r of versionRows) {
          const m = String(r.mind_id) as LearningMindId;
          if (ALLOWED_LEARNING_MINDS.includes(m)) {
            recordObservedPgMaxVersion(m, Number(r.version_number));
          }
        }
      }
      versionRows.sort((a, b) => {
        const cmpMind = String(a.mind_id).localeCompare(String(b.mind_id));
        return cmpMind !== 0 ? cmpMind : Number(a.version_number) - Number(b.version_number);
      });
      // Record true PG high-water mark per mind so next version allocation never collides on UNIQUE(mind_id, version_number)
      try {
        const maxVerRes = await pool.query(
          `SELECT mind_id, COALESCE(MAX(version_number), 0) AS max_ver FROM pg_mind_weight_versions GROUP BY mind_id`
        );
        for (const r of maxVerRes.rows) {
          const m = String(r.mind_id) as LearningMindId;
          if (ALLOWED_LEARNING_MINDS.includes(m)) {
            recordObservedPgMaxVersion(m, Number(r.max_ver || 0));
          }
        }
      } catch {
        // Non-fatal on mock pools
      }

      targetDb.transaction((rows: any[]) => {
        const getVersionById = targetDb.prepare(`SELECT * FROM pg_mind_weight_versions WHERE id = ?`);
        const getVersionByMindNum = targetDb.prepare(
          `SELECT * FROM pg_mind_weight_versions WHERE mind_id = ? AND version_number = ? LIMIT 1`
        );
        const getActiveForMind = targetDb.prepare(
          `SELECT * FROM pg_mind_weight_versions WHERE mind_id = ? AND status = 'ACTIVE' LIMIT 1`
        );
        const countEvalRef = targetDb.prepare(
          `SELECT COUNT(*) AS cnt FROM pg_mind_reward_evaluations WHERE weight_version_id = ?`
        );
        const countCmpRef = targetDb.prepare(
          `SELECT COUNT(*) AS cnt FROM pg_mind_shadow_comparisons WHERE active_version_id = ? OR shadow_version_id = ?`
        );
        const countChildRef = targetDb.prepare(
          `SELECT COUNT(*) AS cnt FROM pg_mind_weight_versions WHERE parent_version_id = ?`
        );
        const hasStressId = targetDb.prepare(`SELECT 1 FROM pg_mind_stress_simulations WHERE id = ?`);
        const insVersion = targetDb.prepare(
          `INSERT INTO pg_mind_weight_versions (
            id, mind_id, version_number, parent_version_id, status,
            lifecycle_state, validation_run_id, challenger_verdict, challenger_run_id, drift_state, provenance,
            weights_json, bounds_json, reward_score_at_save, last_stress_sim_id,
            mgr003_cleared, mgr004_cleared, is_frozen, frozen_at, evidence_target_evals, evidence_target_comparisons,
            sha256_hash, change_reason, promoted_by, created_at, promoted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        for (const r of rows) {
          const id = String(r.id);
          const mindId = String(r.mind_id);
          const versionNumber = Number(r.version_number);
          const status = String(r.status) as MindWeightVersionStatus;
          const lifecycleState = r.lifecycle_state ? String(r.lifecycle_state) : inferLifecycleFromStatus(status);
          const validationRunId = r.validation_run_id ? String(r.validation_run_id) : null;
          const challengerVerdict = r.challenger_verdict ? String(r.challenger_verdict) : null;
          const challengerRunId = r.challenger_run_id ? String(r.challenger_run_id) : null;
          const driftState = r.drift_state ? String(r.drift_state) : 'NORMAL';
          const provenance = r.provenance ? String(r.provenance) : 'SYSTEM_LEARNED';
          const createdAt = toIsoTimestamp(r.created_at);
          const promotedAt = toOptionalIsoTimestamp(r.promoted_at);
          const promotedBy = r.promoted_by ? String(r.promoted_by) : null;
          const rawStressId = r.last_stress_sim_id ? String(r.last_stress_sim_id) : null;
          const safeStressId = rawStressId && hasStressId.get(rawStressId) ? rawStressId : null;
          const mgr003Cleared = Number(r.mgr003_cleared) === 1 || r.mgr003_cleared === true ? 1 : 0;
          const mgr004Cleared = Number(r.mgr004_cleared) === 1 || r.mgr004_cleared === true ? 1 : 0;
          const activeTesting = status === 'SHADOW' || status === 'STRESS_PASSED';
          const isFrozen =
            r.is_frozen !== undefined && r.is_frozen !== null
              ? (Number(r.is_frozen) === 1 || r.is_frozen === true) && activeTesting
                ? 1
                : 0
              : activeTesting
                ? 1
                : 0;
          const frozenAt = r.frozen_at ? toOptionalIsoTimestamp(r.frozen_at) : isFrozen ? createdAt : null;
          const evidenceTargetEvals = Number(r.evidence_target_evals ?? 15) || 15;
          const evidenceTargetComparisons = Number(r.evidence_target_comparisons ?? 10) || 10;

          const existingById = getVersionById.get(id) as Record<string, unknown> | undefined;
          if (existingById) {
            const localStamp = String(existingById.promoted_at || existingById.created_at || '');
            const remoteStamp = promotedAt || createdAt;
            const statusChanged = String(existingById.status) !== status;
            if (remoteStamp > localStamp || (statusChanged && existingById.status === 'SHADOW')) {
              if (status === 'ACTIVE') {
                targetDb
                  .prepare(`UPDATE pg_mind_weight_versions SET status = 'ARCHIVED', lifecycle_state = 'ARCHIVED', is_frozen = 0 WHERE mind_id = ? AND status = 'ACTIVE' AND id != ?`)
                  .run(mindId, id);
              }
              const info = targetDb
                .prepare(
                  `UPDATE pg_mind_weight_versions
                   SET status = ?,
                       lifecycle_state = ?,
                       validation_run_id = COALESCE(?, validation_run_id),
                       challenger_verdict = COALESCE(?, challenger_verdict),
                       challenger_run_id = COALESCE(?, challenger_run_id),
                       drift_state = COALESCE(?, drift_state),
                       last_stress_sim_id = COALESCE(?, last_stress_sim_id),
                       mgr003_cleared = ?,
                       mgr004_cleared = ?,
                       is_frozen = ?,
                       frozen_at = COALESCE(?, frozen_at),
                       change_reason = ?,
                       promoted_by = COALESCE(?, promoted_by),
                       promoted_at = COALESCE(?, promoted_at)
                   WHERE id = ?`
                )
                .run(
                  status,
                  lifecycleState,
                  validationRunId,
                  challengerVerdict,
                  challengerRunId,
                  driftState,
                  safeStressId,
                  mgr003Cleared,
                  mgr004Cleared,
                  isFrozen,
                  frozenAt,
                  String(r.change_reason),
                  promotedBy,
                  promotedAt,
                  id
                );
              counts.weightVersions += info.changes;
            }
            continue;
          }

          const existingAtNum = getVersionByMindNum.get(mindId, versionNumber) as Record<string, unknown> | undefined;
          if (existingAtNum) {
            const localId = String(existingAtNum.id);
            const isSeed =
              Number(existingAtNum.version_number) === 1 &&
              String(existingAtNum.promoted_by || '') === 'SYSTEM_BASELINE_SEED';
            const refTotal =
              (countEvalRef.get(localId) as { cnt: number }).cnt +
              (countCmpRef.get(localId, localId) as { cnt: number }).cnt +
              (countChildRef.get(localId) as { cnt: number }).cnt;
            if (isSeed && refTotal === 0) {
              targetDb.prepare(`DELETE FROM pg_mind_weight_versions WHERE id = ?`).run(localId);
            } else {
              continue;
            }
          }

          let insertStatus = status;
          let insertLifecycle = lifecycleState;
          let insertFrozen = isFrozen;
          if (status === 'ACTIVE') {
            insertFrozen = 0;
            const currentActive = getActiveForMind.get(mindId) as Record<string, unknown> | undefined;
            if (currentActive) {
              const localIsSeed = String(currentActive.promoted_by || '') === 'SYSTEM_BASELINE_SEED';
              const localActiveVer = Number(currentActive.version_number || 0);
              const localStamp = String(currentActive.promoted_at || currentActive.created_at || '');
              const remoteStamp = promotedAt || createdAt;
              if (localIsSeed || versionNumber > localActiveVer || (versionNumber === localActiveVer && remoteStamp > localStamp)) {
                targetDb
                  .prepare(`UPDATE pg_mind_weight_versions SET status = 'ARCHIVED', lifecycle_state = 'ARCHIVED', is_frozen = 0 WHERE id = ?`)
                  .run(String(currentActive.id));
              } else {
                insertStatus = 'ARCHIVED';
                insertLifecycle = 'ARCHIVED';
              }
            }
          }

          const info = insVersion.run(
            id,
            mindId,
            versionNumber,
            r.parent_version_id ? String(r.parent_version_id) : null,
            insertStatus,
            insertLifecycle,
            validationRunId,
            challengerVerdict,
            challengerRunId,
            driftState,
            provenance,
            toJsonText(r.weights_json, '{}'),
            toJsonText(r.bounds_json, '{}'),
            Number(r.reward_score_at_save ?? 0),
            safeStressId,
            mgr003Cleared,
            mgr004Cleared,
            insertFrozen,
            frozenAt,
            evidenceTargetEvals,
            evidenceTargetComparisons,
            String(r.sha256_hash),
            String(r.change_reason),
            promotedBy,
            createdAt,
            promotedAt
          );
          counts.weightVersions += info.changes;
        }
      })(versionRows);
      versionRows = [];
    }

    // 3. pg_mind_reward_evaluations
    {
      let evalRows: any[] = (
        await pool.query(`SELECT * FROM pg_mind_reward_evaluations ORDER BY created_at DESC LIMIT $1`, [rowLimit])
      ).rows.reverse();
      targetDb.transaction((rows: any[]) => {
        const insEval = targetDb.prepare(
          `INSERT OR IGNORE INTO pg_mind_reward_evaluations (
            id, mind_id, source_type, source_ref_id, weight_version_id, evaluation_mode,
            reward_points, penalty_points, net_score, outcome_pnl, regime_label,
            metrics_json, component_scores_json, outcome_classification, causal_attribution_weight,
            reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const e of rows) {
          const info = insEval.run(
            String(e.id),
            String(e.mind_id),
            String(e.source_type),
            String(e.source_ref_id),
            e.weight_version_id ? String(e.weight_version_id) : null,
            String(e.evaluation_mode || 'SHADOW'),
            Number(e.reward_points),
            Number(e.penalty_points),
            Number(e.net_score),
            e.outcome_pnl !== null && e.outcome_pnl !== undefined ? Number(e.outcome_pnl) : null,
            e.regime_label ? String(e.regime_label) : null,
            toJsonText(e.metrics_json, '{}'),
            toJsonText(e.component_scores_json, '{}'),
            e.outcome_classification ? String(e.outcome_classification) : null,
            e.causal_attribution_weight !== null && e.causal_attribution_weight !== undefined
              ? Number(e.causal_attribution_weight)
              : null,
            String(e.reason),
            toIsoTimestamp(e.created_at)
          );
          counts.rewardEvaluations += info.changes;
        }
      })(evalRows);
      evalRows = [];
    }

    // 4. pg_mind_shadow_comparisons
    {
      let cmpRows: any[] = (
        await pool.query(`SELECT * FROM pg_mind_shadow_comparisons ORDER BY created_at DESC LIMIT $1`, [rowLimit])
      ).rows.reverse();
      targetDb.transaction((rows: any[]) => {
        const hasVersionId = targetDb.prepare(`SELECT 1 FROM pg_mind_weight_versions WHERE id = ?`);
        const insCmp = targetDb.prepare(
          `INSERT OR IGNORE INTO pg_mind_shadow_comparisons (
            id, mind_id, cycle_or_trade_id, active_version_id, shadow_version_id,
            active_decision, shadow_decision, diverged, active_confidence,
            shadow_confidence, simulated_pnl_delta, provenance, counterfactual_details_json, details_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const c of rows) {
          const activeVerId = String(c.active_version_id);
          const shadowVerId = String(c.shadow_version_id);
          if (!hasVersionId.get(activeVerId) || !hasVersionId.get(shadowVerId)) {
            continue;
          }
          const info = insCmp.run(
            String(c.id),
            String(c.mind_id),
            String(c.cycle_or_trade_id),
            activeVerId,
            shadowVerId,
            String(c.active_decision),
            String(c.shadow_decision),
            Number(c.diverged) === 1 || c.diverged === true ? 1 : 0,
            c.active_confidence !== null && c.active_confidence !== undefined ? Number(c.active_confidence) : null,
            c.shadow_confidence !== null && c.shadow_confidence !== undefined ? Number(c.shadow_confidence) : null,
            c.simulated_pnl_delta !== null && c.simulated_pnl_delta !== undefined ? Number(c.simulated_pnl_delta) : null,
            c.provenance ? String(c.provenance) : 'LIVE_CYCLE_SHADOW_COMPARE',
            toJsonText(c.counterfactual_details_json, '{}'),
            toJsonText(c.details_json, '{}'),
            toIsoTimestamp(c.created_at)
          );
          counts.shadowComparisons += info.changes;
        }
      })(cmpRows);
      cmpRows = [];
    }

    // 5. pg_mind_learning_memory
    {
      let memoryRows: any[] = (
        await pool
          .query(`SELECT * FROM pg_mind_learning_memory ORDER BY updated_at DESC LIMIT $1`, [rowLimit])
          .catch(() => ({ rows: [] as any[] }))
      ).rows.reverse();
      if (memoryRows.length > 0) {
        targetDb.transaction((rows: any[]) => {
          const insMemory = targetDb.prepare(
            `INSERT INTO pg_mind_learning_memory (
              id, mind_id, memory_type, memory_key, memory_value,
              memory_category, evidence_status, confidence, regime, session_name, error_class,
              source_decision_id, related_version_ids_json, evidence_ids_json, expires_at,
              conflict_flag, stale_flag, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(mind_id, memory_type, memory_key) DO UPDATE SET
              memory_value = excluded.memory_value,
              memory_category = excluded.memory_category,
              evidence_status = excluded.evidence_status,
              confidence = excluded.confidence,
              conflict_flag = excluded.conflict_flag,
              stale_flag = excluded.stale_flag,
              updated_at = excluded.updated_at
              WHERE excluded.updated_at > pg_mind_learning_memory.updated_at`
          );
          for (const m of rows) {
            const info = insMemory.run(
              String(m.id),
              String(m.mind_id),
              String(m.memory_type),
              String(m.memory_key),
              toJsonText(m.memory_value, '{}'),
              m.memory_category ? String(m.memory_category) : 'EPISODIC_DECISION',
              m.evidence_status ? String(m.evidence_status) : 'HYPOTHESIS',
              Number(m.confidence ?? 0.5),
              m.regime ? String(m.regime) : null,
              m.session_name ? String(m.session_name) : null,
              m.error_class ? String(m.error_class) : null,
              m.source_decision_id ? String(m.source_decision_id) : null,
              toJsonText(m.related_version_ids_json, '[]'),
              toJsonText(m.evidence_ids_json, '[]'),
              toOptionalIsoTimestamp(m.expires_at),
              Number(m.conflict_flag) === 1 || m.conflict_flag === true ? 1 : 0,
              Number(m.stale_flag) === 1 || m.stale_flag === true ? 1 : 0,
              toIsoTimestamp(m.created_at),
              toIsoTimestamp(m.updated_at)
            );
            counts.learningMemory += info.changes;
          }
        })(memoryRows);
        memoryRows = [];
      }
    }

    // 6. pg_mind_validation_runs
    {
      let valRows: any[] = (
        await pool
          .query(`SELECT * FROM pg_mind_validation_runs ORDER BY created_at DESC LIMIT $1`, [rowLimit])
          .catch(() => ({ rows: [] as any[] }))
      ).rows.reverse();
      if (valRows.length > 0) {
        targetDb.transaction((rows: any[]) => {
          const insVal = targetDb.prepare(
            `INSERT OR IGNORE INTO pg_mind_validation_runs (
              id, mind_id, candidate_version_id, baseline_version_id, passed, sample_size, paired_count,
              p_value, fdr_q_value, ci_low, ci_high, wilcoxon_stat, dsr, pbo, brier_score, ece,
              cost_stress_passed, reproducibility_hash, details_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const vr of rows) {
            insVal.run(
              String(vr.id), String(vr.mind_id), String(vr.candidate_version_id), vr.baseline_version_id ? String(vr.baseline_version_id) : null,
              Number(vr.passed) === 1 || vr.passed === true ? 1 : 0,
              Number(vr.sample_size || 0), Number(vr.paired_count || 0),
              vr.p_value !== null && vr.p_value !== undefined ? Number(vr.p_value) : null,
              vr.fdr_q_value !== null && vr.fdr_q_value !== undefined ? Number(vr.fdr_q_value) : null,
              vr.ci_low !== null && vr.ci_low !== undefined ? Number(vr.ci_low) : null,
              vr.ci_high !== null && vr.ci_high !== undefined ? Number(vr.ci_high) : null,
              vr.wilcoxon_stat !== null && vr.wilcoxon_stat !== undefined ? Number(vr.wilcoxon_stat) : null,
              vr.dsr !== null && vr.dsr !== undefined ? Number(vr.dsr) : null,
              vr.pbo !== null && vr.pbo !== undefined ? Number(vr.pbo) : null,
              vr.brier_score !== null && vr.brier_score !== undefined ? Number(vr.brier_score) : null,
              vr.ece !== null && vr.ece !== undefined ? Number(vr.ece) : null,
              Number(vr.cost_stress_passed) === 1 || vr.cost_stress_passed === true ? 1 : 0,
              String(vr.reproducibility_hash || ''), toJsonText(vr.details_json, '{}'), toIsoTimestamp(vr.created_at)
            );
          }
        })(valRows);
        valRows = [];
      }
    }

    // 7. pg_mind_challenger_reviews
    {
      let chRows: any[] = (
        await pool
          .query(`SELECT * FROM pg_mind_challenger_reviews ORDER BY created_at DESC LIMIT $1`, [rowLimit])
          .catch(() => ({ rows: [] as any[] }))
      ).rows.reverse();
      if (chRows.length > 0) {
        targetDb.transaction((rows: any[]) => {
          const insCh = targetDb.prepare(
            `INSERT OR IGNORE INTO pg_mind_challenger_reviews (
              id, mind_id, candidate_version_id, verdict, risk_flags_json,
              concentration_score, single_weight_sensitivity, cost_collapse_flag,
              temporal_instability_score, leakage_flags_json, details_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const cr of rows) {
            insCh.run(
              String(cr.id), String(cr.mind_id), String(cr.candidate_version_id), String(cr.verdict),
              toJsonText(cr.risk_flags_json, '[]'), Number(cr.concentration_score || 0), Number(cr.single_weight_sensitivity || 0),
              Number(cr.cost_collapse_flag) === 1 || cr.cost_collapse_flag === true ? 1 : 0,
              Number(cr.temporal_instability_score || 0), toJsonText(cr.leakage_flags_json, '[]'),
              toJsonText(cr.details_json, '{}'), toIsoTimestamp(cr.created_at)
            );
          }
        })(chRows);
        chRows = [];
      }
    }

    // 8. pg_mind_drift_events
    {
      let drRows: any[] = (
        await pool
          .query(`SELECT * FROM pg_mind_drift_events ORDER BY created_at DESC LIMIT $1`, [rowLimit])
          .catch(() => ({ rows: [] as any[] }))
      ).rows.reverse();
      if (drRows.length > 0) {
        targetDb.transaction((rows: any[]) => {
          const insDr = targetDb.prepare(
            `INSERT OR IGNORE INTO pg_mind_drift_events (
              id, mind_id, drift_state, psi_score, ks_stat, reward_drift_z,
              calibration_decay, data_quality_score, action_taken, details_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const dr of rows) {
            insDr.run(
              String(dr.id), String(dr.mind_id), String(dr.drift_state),
              dr.psi_score !== null && dr.psi_score !== undefined ? Number(dr.psi_score) : null,
              dr.ks_stat !== null && dr.ks_stat !== undefined ? Number(dr.ks_stat) : null,
              dr.reward_drift_z !== null && dr.reward_drift_z !== undefined ? Number(dr.reward_drift_z) : null,
              dr.calibration_decay !== null && dr.calibration_decay !== undefined ? Number(dr.calibration_decay) : null,
              dr.data_quality_score !== null && dr.data_quality_score !== undefined ? Number(dr.data_quality_score) : null,
              String(dr.action_taken || ''), toJsonText(dr.details_json, '{}'), toIsoTimestamp(dr.created_at)
            );
          }
        })(drRows);
        drRows = [];
      }
    }

    // 9. pg_mind_pending_deltas
    {
      let pendingRows: any[] = (
        await pool
          .query(`SELECT * FROM pg_mind_pending_deltas ORDER BY created_at DESC LIMIT $1`, [rowLimit])
          .catch(() => ({ rows: [] as any[] }))
      ).rows.reverse();
      if (pendingRows.length > 0) {
        targetDb.transaction((rows: any[]) => {
          const insPending = targetDb.prepare(
            `INSERT INTO pg_mind_pending_deltas (
              id, mind_id, frozen_candidate_id, source_type, source_ref_id, idempotency_key,
              proposed_deltas_json, algorithm_used, avg_net_score, change_reason,
              status, applied_to_version_id, resolution_note, created_at, applied_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(idempotency_key) DO UPDATE SET
              status = CASE
                WHEN pg_mind_pending_deltas.status = 'PENDING' AND excluded.status IN ('APPLIED', 'DISCARDED')
                  THEN excluded.status
                ELSE pg_mind_pending_deltas.status
              END,
              applied_to_version_id = COALESCE(excluded.applied_to_version_id, pg_mind_pending_deltas.applied_to_version_id),
              resolution_note = COALESCE(excluded.resolution_note, pg_mind_pending_deltas.resolution_note),
              applied_at = COALESCE(excluded.applied_at, pg_mind_pending_deltas.applied_at)`
          );
          for (const pd of rows) {
            const info = insPending.run(
              String(pd.id),
              String(pd.mind_id),
              pd.frozen_candidate_id ? String(pd.frozen_candidate_id) : null,
              String(pd.source_type || 'SYSTEM_ADJUSTMENT'),
              pd.source_ref_id ? String(pd.source_ref_id) : null,
              String(pd.idempotency_key || pd.id),
              toJsonText(pd.proposed_deltas_json, '{}'),
              String(pd.algorithm_used || 'SYSTEM_LEARNED'),
              Number(pd.avg_net_score ?? 0),
              String(pd.change_reason || ''),
              String(pd.status || 'PENDING'),
              pd.applied_to_version_id ? String(pd.applied_to_version_id) : null,
              pd.resolution_note ? String(pd.resolution_note) : null,
              toIsoTimestamp(pd.created_at),
              toOptionalIsoTimestamp(pd.applied_at)
            );
            counts.pendingDeltas += info.changes;
          }
        })(pendingRows);
        pendingRows = [];
      }
    }

    if (counts.weightVersions > 0 && mindCacheInvalidator) {
      mindCacheInvalidator();
    }

    return { hydrated: true, counts };
  } catch (err) {
    recordLearningMirrorFailure(err, { source: 'HYDRATE_SYNC', errorCode: 'PG_HYDRATE_SYNC_FAILED' });
    return { hydrated: false, counts };
  }
}

export function insertPendingDeltaIdempotent(
  record: Omit<MindPendingDeltaRecord, 'status' | 'appliedToVersionId' | 'resolutionNote' | 'appliedAt'> &
    Partial<Pick<MindPendingDeltaRecord, 'status' | 'appliedToVersionId' | 'resolutionNote' | 'appliedAt'>>
): { record: MindPendingDeltaRecord; inserted: boolean } {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(record.mindId);
  const existing = db
    .prepare(`SELECT * FROM pg_mind_pending_deltas WHERE idempotency_key = ? LIMIT 1`)
    .get(record.idempotencyKey);
  if (existing) {
    return { record: mapPendingDeltaRow(existing), inserted: false };
  }

  const normalized: MindPendingDeltaRecord = {
    ...record,
    mindId: safeMind,
    status: record.status ?? 'PENDING',
    appliedToVersionId: record.appliedToVersionId ?? null,
    resolutionNote: record.resolutionNote ?? null,
    appliedAt: record.appliedAt ?? null,
  };
  const deltasJson = JSON.stringify(normalized.proposedDeltas ?? {});

  let inserted = false;
  db.transaction(() => {
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO pg_mind_pending_deltas (
          id, mind_id, frozen_candidate_id, source_type, source_ref_id, idempotency_key,
          proposed_deltas_json, algorithm_used, avg_net_score, change_reason,
          status, applied_to_version_id, resolution_note, created_at, applied_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        normalized.id,
        normalized.mindId,
        normalized.frozenCandidateId,
        normalized.sourceType,
        normalized.sourceRefId,
        normalized.idempotencyKey,
        deltasJson,
        normalized.algorithmUsed,
        normalized.avgNetScore,
        normalized.changeReason,
        normalized.status,
        normalized.appliedToVersionId,
        normalized.resolutionNote,
        normalized.createdAt,
        normalized.appliedAt
      );
    inserted = info.changes > 0;
    if (inserted) {
      queueMindSyncOutbox(
        'MIND_PENDING_DELTA_SAVED',
        normalized.id,
        normalized as unknown as Record<string, unknown>
      );
    }
  })();

  if (!inserted) {
    const conflictRow = db
      .prepare(`SELECT * FROM pg_mind_pending_deltas WHERE idempotency_key = ? LIMIT 1`)
      .get(normalized.idempotencyKey);
    return {
      record: conflictRow ? mapPendingDeltaRow(conflictRow) : normalized,
      inserted: false,
    };
  }

  mirrorToPostgresNonBlocking(async (pool) => {
    await pool.query(
      `INSERT INTO pg_mind_pending_deltas (
        id, mind_id, frozen_candidate_id, source_type, source_ref_id, idempotency_key,
        proposed_deltas_json, algorithm_used, avg_net_score, change_reason,
        status, applied_to_version_id, resolution_note, created_at, applied_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15::timestamptz)
      ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        normalized.id,
        normalized.mindId,
        normalized.frozenCandidateId,
        normalized.sourceType,
        normalized.sourceRefId,
        normalized.idempotencyKey,
        deltasJson,
        normalized.algorithmUsed,
        normalized.avgNetScore,
        normalized.changeReason,
        normalized.status,
        normalized.appliedToVersionId,
        normalized.resolutionNote,
        normalized.createdAt,
        normalized.appliedAt,
      ]
    );
  });

  return { record: normalized, inserted: true };
}

export function listPendingDeltas(
  mindId?: LearningMindId,
  status?: MindPendingDeltaStatus,
  limit = 100
): MindPendingDeltaRecord[] {
  ensureMindLearningSqliteSchema();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (mindId && status) {
    const safeMind = assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_pending_deltas
         WHERE mind_id = ? AND status = ?
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`
      )
      .all(safeMind, status, safeLimit);
    return rows.map(mapPendingDeltaRow);
  }
  if (mindId) {
    const safeMind = assertLearningMindId(mindId);
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_pending_deltas
         WHERE mind_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(safeMind, safeLimit);
    return rows.map(mapPendingDeltaRow);
  }
  if (status) {
    const rows = db
      .prepare(
        `SELECT * FROM pg_mind_pending_deltas
         WHERE status = ?
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`
      )
      .all(status, safeLimit);
    return rows.map(mapPendingDeltaRow);
  }
  const rows = db
    .prepare(
      `SELECT * FROM pg_mind_pending_deltas
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(mapPendingDeltaRow);
}

export function countPendingDeltas(
  mindId?: LearningMindId,
  status: MindPendingDeltaStatus = 'PENDING'
): number {
  ensureMindLearningSqliteSchema();
  if (mindId) {
    const safeMind = assertLearningMindId(mindId);
    const row = db
      .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_pending_deltas WHERE mind_id = ? AND status = ?`)
      .get(safeMind, status) as { cnt: number };
    return Number(row?.cnt || 0);
  }
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM pg_mind_pending_deltas WHERE status = ?`)
    .get(status) as { cnt: number };
  return Number(row?.cnt || 0);
}

export function markPendingDeltasResolvedTransactional(params: {
  mindId: LearningMindId;
  deltaIds: string[];
  targetStatus: 'APPLIED' | 'DISCARDED';
  appliedToVersionId: string | null;
  resolutionNote: string;
  appliedAt: string;
}): number {
  ensureMindLearningSqliteSchema();
  const safeMind = assertLearningMindId(params.mindId);
  if (params.deltaIds.length === 0) return 0;

  let changed = 0;
  db.transaction(() => {
    const stmt = db.prepare(
      `UPDATE pg_mind_pending_deltas
       SET status = ?,
           applied_to_version_id = ?,
           resolution_note = ?,
           applied_at = ?
       WHERE id = ? AND mind_id = ? AND status = 'PENDING'`
    );
    for (const id of params.deltaIds) {
      const info = stmt.run(
        params.targetStatus,
        params.appliedToVersionId,
        params.resolutionNote,
        params.appliedAt,
        id,
        safeMind
      );
      changed += info.changes;
    }

    if (changed > 0) {
      queueMindSyncOutbox(
        'MIND_PENDING_DELTA_BATCH_UPDATED',
        `${safeMind}-${params.appliedToVersionId || 'DISCARDED'}`,
        {
          mindId: safeMind,
          deltaIds: params.deltaIds,
          targetStatus: params.targetStatus,
          appliedToVersionId: params.appliedToVersionId,
          resolutionNote: params.resolutionNote,
          appliedAt: params.appliedAt,
        }
      );
    }
  })();

  if (changed > 0) {
    mirrorToPostgresNonBlocking(async (pool) => {
      await pool.query(
        `UPDATE pg_mind_pending_deltas
         SET status = $1,
             applied_to_version_id = COALESCE($2, applied_to_version_id),
             resolution_note = COALESCE($3, resolution_note),
             applied_at = COALESCE($4::timestamptz, applied_at)
         WHERE mind_id = $5 AND id = ANY($6::text[]) AND status = 'PENDING'`,
        [
          params.targetStatus,
          params.appliedToVersionId,
          params.resolutionNote,
          params.appliedAt,
          safeMind,
          params.deltaIds,
        ]
      );
    });
  }

  return changed;
}

