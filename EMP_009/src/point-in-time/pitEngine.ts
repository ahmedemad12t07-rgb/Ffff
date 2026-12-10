/**
 * EMP-009 – Point-in-Time (PIT) World Reconstruction Engine
 * Enforces anti-lookahead leakage: only exposes observations where availability_timestamp <= asOfIso,
 * and returns the value strictly matching the highest vintage known at or before asOfIso.
 */
import { ensureEmp009Database, db } from '../database/db.ts';
import type { PointInTimeMacroRecord, RevisionHistoryEntry } from '../core/types.ts';

export interface PitSnapshotRow extends PointInTimeMacroRecord {
  effectiveValueAtAsOf: number;
  activeVintageAtAsOf: string;
  revisionCountKnownAtAsOf: number;
}

export function reconstructPointInTimeWorld(
  asOfIso: string,
  options: { indicatorId?: string; includeDemo?: boolean } = {}
): {
  asOfIso: string;
  records: PitSnapshotRow[];
  latestByIndicator: Record<string, PitSnapshotRow>;
  futureHiddenCount: number;
  demoDataIncluded: boolean;
} {
  ensureEmp009Database();
  const asOfMs = Date.parse(asOfIso);
  if (Number.isNaN(asOfMs)) {
    throw new Error(`Invalid PIT asOfIso timestamp: ${asOfIso}`);
  }
  const includeDemo = options.includeDemo ?? true;

  const allObs = (
    options.indicatorId
      ? db.prepare(`SELECT * FROM emp009_macro_observations WHERE indicator_id = ? ORDER BY availability_timestamp ASC`).all(options.indicatorId)
      : db.prepare(`SELECT * FROM emp009_macro_observations ORDER BY availability_timestamp ASC`).all()
  ) as Array<Record<string, unknown>>;

  let futureHiddenCount = 0;
  const visible: PitSnapshotRow[] = [];

  for (const row of allObs) {
    const isDemo = Boolean(row.is_demo);
    if (!includeDemo && isDemo) continue;

    const availIso = String(row.availability_timestamp);
    if (Date.parse(availIso) > asOfMs) {
      futureHiddenCount++;
      continue;
    }

    const revisions = JSON.parse(String(row.revision_history_json || '[]')) as RevisionHistoryEntry[];
    // Filter revisions strictly known at or before asOfIso
    const knownRevisions = revisions
      .filter((r) => Date.parse(r.revisionTimestamp) <= asOfMs)
      .sort((a, b) => a.revisionNumber - b.revisionNumber);

    const effectiveValue =
      knownRevisions.length > 0
        ? knownRevisions[knownRevisions.length - 1].revisedValue
        : Number(row.original_release_value);

    const activeVintage =
      knownRevisions.length > 0
        ? knownRevisions[knownRevisions.length - 1].vintageDate
        : String(row.data_vintage);

    visible.push({
      dataId: String(row.data_id),
      indicatorId: String(row.indicator_id),
      originalReleaseValue: Number(row.original_release_value),
      revisedValues: knownRevisions,
      releaseTimestamp: String(row.release_timestamp),
      publicationTimestamp: String(row.publication_timestamp),
      availabilityTimestamp: availIso,
      observationPeriod: String(row.observation_period),
      dataVintage: String(row.data_vintage),
      retrievalTimestamp: String(row.retrieval_timestamp),
      sourceId: String(row.source_id),
      sourceVersion: String(row.source_version),
      revisionHistory: knownRevisions,
      timezone: String(row.timezone),
      dataFrequency: row.data_frequency as PointInTimeMacroRecord['dataFrequency'],
      unit: String(row.unit),
      dataStatus: row.data_status as PointInTimeMacroRecord['dataStatus'],
      isDemo,
      isEstimate: Boolean(row.is_estimate),
      recordHash: String(row.record_hash),
      effectiveValueAtAsOf: effectiveValue,
      activeVintageAtAsOf: activeVintage,
      revisionCountKnownAtAsOf: knownRevisions.length,
    });
  }

  const latestByIndicator: Record<string, PitSnapshotRow> = {};
  for (const item of visible) {
    const prev = latestByIndicator[item.indicatorId];
    if (!prev || Date.parse(item.availabilityTimestamp) >= Date.parse(prev.availabilityTimestamp)) {
      latestByIndicator[item.indicatorId] = item;
    }
  }

  return {
    asOfIso,
    records: visible,
    latestByIndicator,
    futureHiddenCount,
    demoDataIncluded: visible.some((v) => v.isDemo),
  };
}
