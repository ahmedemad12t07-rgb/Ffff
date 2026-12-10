/**
 * EMP-009 – Data Vintage & First-Print Immutable Store
 * Original release values are never overwritten; revisions create append-only vintage snapshots.
 */
import crypto from 'node:crypto';
import { appendEmp009Audit, db, ensureEmp009Database, sha256Hex } from '../database/db.ts';
import type { RevisionHistoryEntry } from '../core/types.ts';
import { pitIngestObservationSchema, pitRevisionSchema } from '../validation/schemas.ts';

export function ingestMacroObservation(
  rawInput: unknown,
  actorId: string,
  actorRole: string
): { dataId: string; vintageId: string; recordHash: string } {
  ensureEmp009Database();
  const input = pitIngestObservationSchema.parse(rawInput);
  const now = new Date().toISOString();
  const dataId = `OBS-${input.indicatorId}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const vintageId = `VIN-${dataId}-0`;

  const recordHash = sha256Hex({
    dataId,
    indicatorId: input.indicatorId,
    originalReleaseValue: input.value,
    releaseTimestamp: input.releaseTimestamp,
    availabilityTimestamp: input.availabilityTimestamp,
    dataVintage: input.dataVintage,
    sourceId: input.sourceId,
    isDemo: input.isDemo,
  });

  db.prepare(
    `INSERT INTO emp009_macro_observations
     (data_id, indicator_id, original_release_value, revised_values_json, release_timestamp, publication_timestamp, availability_timestamp,
      observation_period, data_vintage, retrieval_timestamp, source_id, source_version, revision_history_json, timezone,
      data_frequency, unit, data_status, is_demo, is_estimate, record_hash, created_at)
     VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    dataId,
    input.indicatorId,
    input.value,
    input.releaseTimestamp,
    input.publicationTimestamp,
    input.availabilityTimestamp,
    input.observationPeriod,
    input.dataVintage,
    now,
    input.sourceId,
    input.sourceVersion,
    input.timezone,
    input.dataFrequency,
    input.unit,
    input.dataStatus,
    input.isDemo ? 1 : 0,
    input.isEstimate ? 1 : 0,
    recordHash,
    now
  );

  db.prepare(
    `INSERT INTO emp009_data_vintages
     (vintage_id, data_id, indicator_id, vintage_date, revision_number, value, reason, source_version, snapshot_hash, is_demo, created_at)
     VALUES (?, ?, ?, ?, 0, ?, 'Initial immutable first-print release', ?, ?, ?, ?)`
  ).run(
    vintageId,
    dataId,
    input.indicatorId,
    input.dataVintage,
    input.value,
    input.sourceVersion,
    sha256Hex({ vintageId, dataId, value: input.value, rev: 0 }),
    input.isDemo ? 1 : 0,
    now
  );

  appendEmp009Audit(actorId, actorRole, 'PIT_OBSERVATION_INGESTED', 'emp009_macro_observations', dataId, {
    indicatorId: input.indicatorId,
    dataStatus: input.dataStatus,
    isDemo: input.isDemo,
  });

  return { dataId, vintageId, recordHash };
}

export function appendObservationRevision(
  rawInput: unknown,
  actorId: string,
  actorRole: string
): { vintageId: string; revisionNumber: number; snapshotHash: string } {
  ensureEmp009Database();
  const input = pitRevisionSchema.parse(rawInput);
  const row = db
    .prepare(`SELECT * FROM emp009_macro_observations WHERE data_id = ?`)
    .get(input.dataId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error(`Observation not found: ${input.dataId}`);
  }
  if (Date.parse(input.revisionTimestamp) <= Date.parse(String(row.release_timestamp))) {
    throw new Error('REVISION_TIMESTAMP_INVALID: Revision timestamp must follow official original release.');
  }

  const existingRevs = JSON.parse(String(row.revision_history_json || '[]')) as RevisionHistoryEntry[];
  const nextRevNum = existingRevs.length + 1;
  const newEntry: RevisionHistoryEntry = {
    revisionNumber: nextRevNum,
    revisedValue: input.revisedValue,
    revisionTimestamp: input.revisionTimestamp,
    vintageDate: input.vintageDate,
    reason: input.reason,
    sourceVersion: input.sourceVersion,
  };
  const updatedRevs = [...existingRevs, newEntry];
  const now = new Date().toISOString();
  const vintageId = `VIN-${input.dataId}-${nextRevNum}`;
  const snapshotHash = sha256Hex({ vintageId, dataId: input.dataId, revisedValue: input.revisedValue, nextRevNum });

  // Note: SQLite trigger blocks modifying original_release_value, release_timestamp, indicator_id, data_vintage!
  db.prepare(
    `UPDATE emp009_macro_observations
     SET revised_values_json = ?, revision_history_json = ?
     WHERE data_id = ?`
  ).run(JSON.stringify(updatedRevs), JSON.stringify(updatedRevs), input.dataId);

  db.prepare(
    `INSERT INTO emp009_data_vintages
     (vintage_id, data_id, indicator_id, vintage_date, revision_number, value, reason, source_version, snapshot_hash, is_demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    vintageId,
    input.dataId,
    String(row.indicator_id),
    input.vintageDate,
    nextRevNum,
    input.revisedValue,
    input.reason,
    input.sourceVersion,
    snapshotHash,
    Number(row.is_demo || 0),
    now
  );

  appendEmp009Audit(actorId, actorRole, 'PIT_REVISION_APPENDED', 'emp009_data_vintages', vintageId, {
    dataId: input.dataId,
    revisionNumber: nextRevNum,
  });

  return { vintageId, revisionNumber: nextRevNum, snapshotHash };
}

export function listVintagesForIndicator(indicatorId?: string): Array<Record<string, unknown>> {
  ensureEmp009Database();
  if (indicatorId) {
    return db
      .prepare(`SELECT * FROM emp009_data_vintages WHERE indicator_id = ? ORDER BY vintage_date DESC, revision_number DESC`)
      .all(indicatorId) as Array<Record<string, unknown>>;
  }
  return db
    .prepare(`SELECT * FROM emp009_data_vintages ORDER BY created_at DESC, revision_number DESC LIMIT 120`)
    .all() as Array<Record<string, unknown>>;
}
