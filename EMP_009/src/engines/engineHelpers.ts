/**
 * Shared Analytical Helpers for EMP-009 Engines (Not an engine itself; strict 20-engine governance preserved).
 */
import { EMP009_IDENTITY, type DataStatus, type Emp009EngineId, type EngineExecutionResult, type FindingClassification, type LifecycleBadge } from '../core/types.ts';
import { sha256Hex } from '../database/db.ts';
import { reconstructPointInTimeWorld, type PitSnapshotRow } from '../point-in-time/pitEngine.ts';

export interface EngineContext {
  asOfIso: string;
  pit: ReturnType<typeof reconstructPointInTimeWorld>;
}

export function createEngineContext(asOfIso?: string): EngineContext {
  const effectiveAsOf = asOfIso || new Date().toISOString();
  const pit = reconstructPointInTimeWorld(effectiveAsOf, { includeDemo: true });
  return { asOfIso: effectiveAsOf, pit };
}

export function getPitSeries(ctx: EngineContext, indicatorId: string): PitSnapshotRow[] {
  return ctx.pit.records
    .filter((r) => r.indicatorId === indicatorId)
    .sort((a, b) => Date.parse(a.availabilityTimestamp) - Date.parse(b.availabilityTimestamp));
}

export function getLatestPit(ctx: EngineContext, indicatorId: string): PitSnapshotRow | null {
  return ctx.pit.latestByIndicator[indicatorId] ?? null;
}

export function computeMeanAndStd(values: number[]): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (values.length < 2) return { mean, std: 0 };
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1);
  return { mean, std: Math.sqrt(variance) };
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function computeMad(values: number[]): number {
  if (values.length === 0) return 0;
  const med = computeMedian(values);
  const absDevs = values.map((v) => Math.abs(v - med));
  return computeMedian(absDevs) * 1.4826;
}

export function buildEngineResult(params: {
  engineId: Emp009EngineId;
  engineName: string;
  domain: string;
  asOfIso: string;
  usedRows: Array<PitSnapshotRow | null>;
  findings: Array<{ classification: FindingClassification; label: string; value: string; detail: string }>;
  metrics: Record<string, number | string | boolean | null>;
  limitations: string[];
  summary: string;
  forceEstimateStatus?: boolean;
}): EngineExecutionResult {
  const nonNullRows = params.usedRows.filter((r): r is PitSnapshotRow => r !== null);
  const isDemoDataUsed = nonNullRows.some((r) => r.isDemo);
  let dataStatus: DataStatus = 'VERIFIED';
  if (nonNullRows.length === 0) {
    dataStatus = 'BLOCKED';
  } else if (isDemoDataUsed) {
    dataStatus = 'DEMO';
  } else if (params.forceEstimateStatus || nonNullRows.some((r) => r.isEstimate)) {
    dataStatus = 'ESTIMATED';
  }

  const lifecycleState: LifecycleBadge = 'IMPLEMENTED';
  const executedAt = new Date().toISOString();
  const reproducibilityHash = sha256Hex({
    engineId: params.engineId,
    asOfIso: params.asOfIso,
    modelVersion: EMP009_IDENTITY.modelVersion,
    metrics: params.metrics,
    dataIds: nonNullRows.map((r) => `${r.dataId}@${r.activeVintageAtAsOf}`),
  });

  return {
    engineId: params.engineId,
    engineName: params.engineName,
    domain: params.domain,
    executedAt,
    modelVersion: EMP009_IDENTITY.modelVersion,
    asOfIso: params.asOfIso,
    isDemoDataUsed,
    dataStatus,
    lifecycleState,
    findings: params.findings,
    metrics: params.metrics,
    limitations: params.limitations,
    summary: params.summary,
    reproducibilityHash,
  };
}
