/**
 * EMP-009 – Consensus Snapshot Governance
 * Rejects post-event consensus entries and never fabricates missing consensus values.
 */
import crypto from 'node:crypto';
import { appendEmp009Audit, db, ensureEmp009Database, sha256Hex } from '../database/db.ts';
import { consensusCreateSchema } from '../validation/schemas.ts';

export function recordPreReleaseConsensus(
  rawInput: unknown,
  actorId: string,
  actorRole: string
): { consensusId: string; consensusConfidence: string; recordHash: string } {
  ensureEmp009Database();
  const parsed = consensusCreateSchema.parse(rawInput);

  const now = new Date().toISOString();
  const consensusId = `CON-${parsed.eventId}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const hasDispersion = parsed.consensusStdDev !== null && parsed.consensusStdDev !== undefined;
  const contributors = parsed.contributorCount ?? 0;

  let confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNAVAILABLE' = 'LOW';
  if (contributors >= 15 && hasDispersion) {
    confidence = 'HIGH';
  } else if (contributors >= 5) {
    confidence = 'MEDIUM';
  }

  const recordHash = sha256Hex({
    consensusId,
    eventId: parsed.eventId,
    consensusValue: parsed.consensusValue,
    capturedAtIso: parsed.capturedAtIso,
    releaseAtIso: parsed.releaseAtIso,
  });

  db.prepare(
    `INSERT INTO emp009_consensus_snapshots
     (consensus_id, event_id, indicator_id, consensus_provider, consensus_value, consensus_high, consensus_low,
      consensus_std_dev, contributor_count, captured_at_iso, release_at_iso, revision_history_json, consensus_confidence, is_demo, record_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)`
  ).run(
    consensusId,
    parsed.eventId,
    parsed.indicatorId,
    parsed.consensusProvider,
    parsed.consensusValue,
    parsed.consensusHigh ?? null,
    parsed.consensusLow ?? null,
    parsed.consensusStdDev ?? null,
    parsed.contributorCount ?? null,
    parsed.capturedAtIso,
    parsed.releaseAtIso,
    confidence,
    parsed.isDemo ? 1 : 0,
    recordHash,
    now
  );

  appendEmp009Audit(actorId, actorRole, 'PRE_RELEASE_CONSENSUS_RECORDED', 'emp009_consensus_snapshots', consensusId, {
    eventId: parsed.eventId,
    capturedAtIso: parsed.capturedAtIso,
    releaseAtIso: parsed.releaseAtIso,
  });

  return { consensusId, consensusConfidence: confidence, recordHash };
}

export function getPreReleaseConsensusForEvent(eventId: string, releaseAtIso?: string): Record<string, unknown> | null {
  ensureEmp009Database();
  const row = db
    .prepare(
      `SELECT * FROM emp009_consensus_snapshots
       WHERE event_id = ?
       ORDER BY captured_at_iso DESC LIMIT 1`
    )
    .get(eventId) as Record<string, unknown> | undefined;

  if (!row) return null;
  if (releaseAtIso && Date.parse(String(row.captured_at_iso)) >= Date.parse(releaseAtIso)) {
    return null;
  }
  return row;
}
