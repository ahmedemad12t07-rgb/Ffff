/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
 * Core End-to-End Services Across All 20 Persistent Repositories, 15 Peer Contracts,
 * 4 Official Reports (CSV / %PDF-1.4), AES-256-GCM Backups & Zero-Authority Guards.
 */
import { GoogleGenAI } from '@google/genai';
import { isOfflineBuildMode } from '../../../server/offlineMode.ts';
import {
  appendEmp008AuditLog,
  canonicalJsonHash,
  db,
  EMP008_MODEL_VERSION,
  ensureEmp008Database,
  getActiveEmp008ModelVersion,
  sha256Hex,
  verifyEmp008AuditChain,
} from '../db.ts';
import { sanitizeCsvCell } from '../engines/engineHelpers.ts';
import {
  E04EconomicCalendarEngine,
  E05EventIdentityResolutionEngine,
  E06NewsIdentityEngine,
  E07NewsVerificationEngine,
  E08DuplicateDetectionEngine,
  E09ConflictingReportEngine,
} from '../engines/l02_l03_calendarAndNewsEngines.ts';
import { E12EconomicSurpriseEngine, E13HistoricalRevisionEngine } from '../engines/l04_macroSurpriseEngines.ts';
import { E15PointInTimeReconstructionEngine, type PitRecordCandidate } from '../engines/l05_temporalPitEngines.ts';
import {
  E17MarketDataQualityEngine,
  E18XauusdEventStudyEngine,
  E19ConfoundingEventEngine,
  E20StatisticalValidationEngine,
  type MarketReactionBarInput,
} from '../engines/l06_reactionStudyEngines.ts';
import {
  E21ImportanceClassificationEngine,
  E22AlertOrchestrationEngine,
  E23ReportingEngine,
  E24InstitutionalContractEngine,
  E25AuditEvidenceEngine,
  E26BackupRecoveryEngine,
  EMP008_OFFICIAL_PEERS,
} from '../engines/l07_l08_alertGovernanceEngines.ts';
import type {
  AlertDeliveryStatus,
  Emp008ReportCategory,
  InstitutionalNewsContractPayload,
  NewsImportanceLevel,
  XauusdEventStudyResult,
} from '../types.ts';

export const EMP008_REPORT_TITLES: Record<Emp008ReportCategory, string> = {
  DAILY_ECONOMIC_INTELLIGENCE: 'EMP-008 Daily Economic Intelligence & XAUUSD Calendar Brief',
  HIGH_IMPACT_ALERT: 'EMP-008 High-Impact Release Verification & Volatility Risk Alert',
  POST_NEWS_IMPACT: 'EMP-008 Post-News XAUUSD & Multi-Asset Quantitative Impact Report',
  WEEKLY_INTELLIGENCE: 'EMP-008 Weekly Macroeconomic Revisions & Event-Study Digest',
};

export function forbidEmp008ProhibitedAction(
  actorId: string,
  actorRole: string,
  attemptedEndpoint: string,
  payload: Record<string, unknown>
): never {
  ensureEmp008Database();
  appendEmp008AuditLog(actorId, actorRole, 'PROHIBITED_AUTHORITY_BLOCKED', 'emp008_authority_guard', attemptedEndpoint, {
    payloadKeys: Object.keys(payload || {}),
    mandate: 'EMP-008 has ZERO trade execution, sizing, or risk override authority.',
  });
  throw new Error(
    `ERR_EMP008_PROHIBITED_AUTHORITY: EMP-008 is strictly an economic news intelligence analyst and cannot execute trades, recommend entries/exits, or override MGR-003 risk limits (${attemptedEndpoint}).`
  );
}

export function manageCalendarLifecycleAction(
  params: {
    action: 'INGEST' | 'VERIFY_RELEASE' | 'RESCHEDULE' | 'CANCEL' | 'ADD_REVISION';
    eventId?: string;
    eventName?: string;
    country?: string;
    currency?: string;
    indicatorId?: string;
    referencePeriod?: string;
    scheduledAt?: string;
    originalTimezone?: string;
    officialSource?: string;
    importance?: NewsImportanceLevel;
    actual?: number | null;
    consensus?: number | null;
    previous?: number | null;
    revisedPrevious?: number | null;
    rescheduledToIso?: string;
    rescheduleReason?: string;
    unit?: string;
  },
  actorId: string,
  actorRole: string
) {
  ensureEmp008Database();
  const now = new Date().toISOString();

  if (params.action === 'INGEST') {
    const idEngine = E05EventIdentityResolutionEngine.process({
      issuingAuthority: params.officialSource || 'BLS',
      country: params.country || 'US',
      indicatorId: params.indicatorId || 'US_CPI_MOM',
      referencePeriod: params.referencePeriod || '2026-12',
      scheduledDateKey: (params.scheduledAt || now).slice(0, 10),
    });
    if (!idEngine.ok || !idEngine.output) throw new Error(idEngine.issues[0]?.message || 'Event identity error');

    const eventId = params.eventId || `EVT8-${Date.now()}`;
    const sched = params.scheduledAt || now;
    const calState = E04EconomicCalendarEngine.process({
      eventId,
      scheduledAt: sched,
      nowIso: now,
      publicationVerified: params.actual !== null && params.actual !== undefined,
      actualValue: params.actual ?? null,
    });
    const relStatus = calState.output?.releaseStatus || 'SCHEDULED';

    db.prepare(
      `INSERT INTO emp008_economic_calendar (
        event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period,
        scheduled_at, original_timezone, utc_time, local_time, actual, consensus, previous, revised_previous,
        importance, release_status, official_source, last_update, cancellation_status, rescheduling_history_json,
        data_class, pit_status, unit, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NONE', '[]', 'OFFICIAL_IMPORT', 'COMPLETE', ?, ?)`
    ).run(
      eventId,
      idEngine.output.canonicalEventId,
      params.eventName || 'Macro Economic Release',
      params.country || 'US',
      params.currency || 'USD',
      params.indicatorId || 'US_CPI_MOM',
      params.referencePeriod || '2026-12',
      sched,
      params.originalTimezone || 'America/New_York',
      sched,
      sched,
      params.actual ?? null,
      params.consensus ?? null,
      params.previous ?? null,
      params.revisedPrevious ?? null,
      params.importance || 'HIGH',
      relStatus,
      params.officialSource || 'BLS',
      now,
      params.unit || '%',
      now
    );

    if (params.consensus !== null && params.consensus !== undefined) {
      const capAt = new Date(Date.parse(sched) - 1800_000).toISOString();
      db.prepare(
        `INSERT OR IGNORE INTO emp008_consensus_snapshots (snapshot_id, canonical_event_id, provider_id, consensus_value, unit, reference_period, captured_at, available_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(`CONS-${eventId}`, idEngine.output.canonicalEventId, params.officialSource || 'LICENSED_NEWS_PROVIDER', params.consensus, params.unit || '%', params.referencePeriod || '2026-12', capAt, capAt);
    }

    appendEmp008AuditLog(actorId, actorRole, 'CALENDAR_INGEST_EVENT', 'emp008_economic_calendar', eventId, {
      canonicalEventId: idEngine.output.canonicalEventId,
      releaseStatus: relStatus,
    });
    return db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(eventId);
  }

  const row = db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(params.eventId) as Record<string, unknown> | undefined;
  if (!row) throw new Error(`ERR_EVENT_NOT_FOUND: ${params.eventId}`);

  const existingHist = JSON.parse(String(row.rescheduling_history_json || '[]')) as Array<{
    fromTs: string;
    toTs: string;
    reason: string;
    recordedAt: string;
  }>;

  if (params.action === 'RESCHEDULE') {
    const cal = E04EconomicCalendarEngine.process({
      eventId: String(row.event_id),
      scheduledAt: String(row.scheduled_at),
      nowIso: now,
      publicationVerified: false,
      actualValue: null,
      rescheduledToIso: params.rescheduledToIso || now,
      rescheduleReason: params.rescheduleReason,
      existingRescheduleHistory: existingHist,
    });
    if (!cal.ok || !cal.output) throw new Error(cal.issues[0]?.message || 'Reschedule failed');
    db.prepare(
      `UPDATE emp008_economic_calendar SET scheduled_at = ?, utc_time = ?, release_status = ?, rescheduling_history_json = ?, last_update = ? WHERE event_id = ?`
    ).run(
      params.rescheduledToIso || now,
      params.rescheduledToIso || now,
      cal.output.releaseStatus,
      JSON.stringify(cal.output.reschedulingHistory),
      now,
      row.event_id
    );
    appendEmp008AuditLog(actorId, actorRole, 'CALENDAR_RESCHEDULE', 'emp008_economic_calendar', String(row.event_id), {
      preservedOriginalSchedule: cal.output.preservedOriginalSchedule,
      newSchedule: params.rescheduledToIso,
    });
    return db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(row.event_id);
  }

  if (params.action === 'CANCEL') {
    const cal = E04EconomicCalendarEngine.process({
      eventId: String(row.event_id),
      scheduledAt: String(row.scheduled_at),
      nowIso: now,
      publicationVerified: false,
      actualValue: null,
      cancelled: true,
      existingRescheduleHistory: existingHist,
    });
    db.prepare(
      `UPDATE emp008_economic_calendar SET release_status = 'CANCELLED', cancellation_status = 'CANCELLED', last_update = ? WHERE event_id = ?`
    ).run(now, row.event_id);
    appendEmp008AuditLog(actorId, actorRole, 'CALENDAR_CANCEL', 'emp008_economic_calendar', String(row.event_id), {
      status: cal.output?.releaseStatus,
    });
    return db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(row.event_id);
  }

  if (params.action === 'ADD_REVISION') {
    const origPrev = Number(row.previous ?? 0);
    const revPrev = params.revisedPrevious ?? origPrev;
    const revEng = E13HistoricalRevisionEngine.process({
      canonicalEventId: String(row.canonical_event_id),
      indicatorId: String(row.indicator_id),
      referencePeriod: String(row.reference_period),
      originalPrevious: origPrev,
      revisedPrevious: revPrev,
      revisionPublishedAt: now,
      revisionAvailableAt: now,
    });
    if (!revEng.ok || !revEng.output) throw new Error(revEng.issues[0]?.message || 'Revision failed');
    const revId = `REV8-${Date.now()}`;
    db.prepare(
      `INSERT INTO emp008_revised_data_archive (revision_id, canonical_event_id, indicator_id, reference_period, original_previous, revised_previous, revision_amount, revision_published_at, revision_available_at, source_id, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      revId,
      row.canonical_event_id,
      row.indicator_id,
      row.reference_period,
      origPrev,
      revPrev,
      revEng.output.revisionAmount,
      now,
      now,
      String(row.official_source),
      now
    );
    db.prepare(`UPDATE emp008_economic_calendar SET revised_previous = ?, last_update = ? WHERE event_id = ?`).run(revPrev, now, row.event_id);
    db.prepare(
      `INSERT INTO emp008_point_in_time_registry (pit_id, canonical_event_id, record_type, record_ref_id, scheduled_at, event_at, published_at, publisher_timezone, retrieved_at, verified_at, available_at, updated_at, revision_available_at, system_recorded_at, pit_status, snapshot_json)
       VALUES (?, ?, 'REVISION', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETE', ?)`
    ).run(
      `PIT-${revId}`,
      row.canonical_event_id,
      revId,
      row.scheduled_at,
      row.scheduled_at,
      now,
      row.original_timezone,
      now,
      now,
      now,
      now,
      now,
      now,
      JSON.stringify(revEng.output)
    );
    appendEmp008AuditLog(actorId, actorRole, 'CALENDAR_ADD_REVISION', 'emp008_revised_data_archive', revId, {
      originalPreviousPreserved: origPrev,
      revisedPrevious: revPrev,
    });
    return db.prepare(`SELECT * FROM emp008_revised_data_archive WHERE revision_id = ?`).get(revId);
  }

  // VERIFY_RELEASE -> writes immutable first-print if v1 does not exist + updates surprise
  const actualVal = params.actual ?? (row.actual !== null ? Number(row.actual) : null);
  const cal = E04EconomicCalendarEngine.process({
    eventId: String(row.event_id),
    scheduledAt: String(row.scheduled_at),
    nowIso: now,
    publicationVerified: actualVal !== null,
    actualValue: actualVal,
    existingRescheduleHistory: existingHist,
  });
  const relStatus = cal.output?.releaseStatus || 'DELAYED';
  db.prepare(`UPDATE emp008_economic_calendar SET actual = ?, release_status = ?, last_update = ? WHERE event_id = ?`).run(
    actualVal,
    relStatus,
    now,
    row.event_id
  );

  if (relStatus === 'RELEASED' && actualVal !== null) {
    const existingFp = db
      .prepare(`SELECT first_print_id FROM emp008_first_print_archive WHERE canonical_event_id = ? AND version_no = 1`)
      .get(row.canonical_event_id);
    if (!existingFp) {
      const fpId = `FP-${row.event_id}-V1`;
      const hash = canonicalJsonHash({ cid: row.canonical_event_id, actualVal, previous: row.previous, publishedAt: now });
      db.prepare(
        `INSERT INTO emp008_first_print_archive (first_print_id, canonical_event_id, indicator_id, reference_period, version_no, actual_value, previous_value, consensus_value, published_at, available_at, source_id, record_hash, recorded_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(fpId, row.canonical_event_id, row.indicator_id, row.reference_period, actualVal, row.previous, row.consensus, now, now, row.official_source, hash, now);
    }
  }
  appendEmp008AuditLog(actorId, actorRole, 'CALENDAR_VERIFY_RELEASE', 'emp008_economic_calendar', String(row.event_id), {
    releaseStatus: relStatus,
    actual: actualVal,
  });
  return db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(row.event_id);
}

export function verifyAndStoreNewsItem(
  params: {
    canonicalEventId: string;
    headline: string;
    publisher: string;
    originalPublisher: string;
    originalUrl: string;
    originalSourceId: string;
    publicationTimestamp: string;
    eventTimestamp?: string | null;
    fullContextText: string;
    headlineOnly?: boolean;
    independentConfirmationSources: string[];
    wireOriginEchoes?: string[];
    conflictingClaim?: { source: string; claim: string; newsId?: string };
  },
  actorId: string,
  actorRole: string
) {
  ensureEmp008Database();
  const now = new Date().toISOString();
  const idRes = E06NewsIdentityEngine.process({
    canonicalEventId: params.canonicalEventId,
    headline: params.headline,
    publisher: params.publisher,
    originalPublisher: params.originalPublisher,
    originalUrl: params.originalUrl,
    originalSourceId: params.originalSourceId,
    fullContextText: params.fullContextText,
  });
  if (!idRes.ok || !idRes.output) throw new Error(idRes.issues[0]?.message || 'News identity error');

  const existingItems = db
    .prepare(`SELECT news_id as newsId, canonical_event_id as canonicalEventId, headline, content_hash as contentHash FROM emp008_news_identity`)
    .all() as Array<{ newsId: string; canonicalEventId: string; headline: string; contentHash: string }>;

  const dupRes = E08DuplicateDetectionEngine.process({
    candidateCanonicalEventId: params.canonicalEventId,
    candidateHeadline: idRes.output.sanitizedHeadline,
    candidateHash: idRes.output.contentHash,
    existingItems,
  });

  const pubValid = Number.isFinite(Date.parse(params.publicationTimestamp)) && Date.parse(params.publicationTimestamp) <= Date.now() + 30_000;
  const verRes = E07NewsVerificationEngine.process({
    headlineOnly: Boolean(params.headlineOnly || idRes.output.sanitizedContext.trim().length < 15),
    originalSourceRetrieved: Boolean(params.originalUrl && params.originalSourceId !== 'UNKNOWN'),
    publicationTimestampValid: pubValid,
    fullContextChecked: !params.headlineOnly && idRes.output.sanitizedContext.trim().length >= 15,
    independentConfirmationSources: params.independentConfirmationSources,
    wireOriginEchoes: params.wireOriginEchoes,
    conflictingReportsDetected: Boolean(params.conflictingClaim),
  });
  const verOut = verRes.output!;

  const newsId = `NEWS8-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  db.prepare(
    `INSERT INTO emp008_news_identity (
      news_id, canonical_event_id, headline, publisher, original_publisher, original_url, original_source_id,
      publication_timestamp, event_timestamp, retrieval_timestamp, availability_timestamp, verification_timestamp, update_timestamp,
      language, category, verification_status, source_confidence, confirmation_sources_json, conflicting_reports_json, correction_history_json,
      content_hash, version_id, full_context_text, is_demonstration_data, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en', 'MACRO_NEWS', ?, ?, ?, ?, '[]', ?, 'v1', ?, 0, ?)`
  ).run(
    newsId,
    params.canonicalEventId,
    idRes.output.sanitizedHeadline,
    params.publisher,
    params.originalPublisher,
    params.originalUrl,
    params.originalSourceId,
    params.publicationTimestamp,
    params.eventTimestamp || params.publicationTimestamp,
    now,
    now,
    verOut.verificationStatus === 'VERIFIED' ? now : null,
    now,
    verOut.verificationStatus,
    verOut.sourceConfidence,
    JSON.stringify(params.independentConfirmationSources),
    JSON.stringify(params.conflictingClaim ? [params.conflictingClaim] : []),
    idRes.output.contentHash,
    idRes.output.sanitizedContext,
    now
  );

  if (verOut.verificationStatus === 'VERIFIED') {
    db.prepare(
      `INSERT INTO emp008_verified_news_archive (archive_id, news_id, version_id, verified_by_sources_json, evidence_hash, verified_at)
       VALUES (?, ?, 'v1', ?, ?, ?)`
    ).run(`VER8-${Date.now()}`, newsId, JSON.stringify(params.independentConfirmationSources), idRes.output.contentHash, now);
  } else {
    db.prepare(`INSERT INTO emp008_unconfirmed_news_log (log_id, news_id, reason, publisher, logged_at) VALUES (?, ?, ?, ?, ?)`).run(
      `UNCF8-${Date.now()}`,
      newsId,
      verOut.failureReasons.join('; ') || verOut.sourceConfidence,
      params.publisher,
      now
    );
  }

  let conflictResult = null;
  if (params.conflictingClaim) {
    const cNewsId = params.conflictingClaim.newsId || `NEWS8-CONF-${Date.now()}`;
    const cRes = E09ConflictingReportEngine.process({
      canonicalEventId: params.canonicalEventId,
      primaryReport: {
        newsId,
        sourceId: params.originalSourceId,
        claimedValue: idRes.output.sanitizedHeadline,
        timestampIso: params.publicationTimestamp,
        isOriginalIssuer: params.publisher === params.originalPublisher,
      },
      secondaryReport: {
        newsId: cNewsId,
        sourceId: params.conflictingClaim.source,
        claimedValue: params.conflictingClaim.claim,
        timestampIso: now,
        isOriginalIssuer: false,
      },
    });
    conflictResult = cRes.output;
    db.prepare(
      `INSERT INTO emp008_conflicting_reports (conflict_id, canonical_event_id, primary_news_id, conflicting_news_id, primary_claim, conflicting_claim, resolution_status, resolution_note, detected_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `CONF8-${Date.now()}`,
      params.canonicalEventId,
      newsId,
      cNewsId,
      idRes.output.sanitizedHeadline,
      params.conflictingClaim.claim,
      cRes.output?.resolutionStatus || 'UNRESOLVED_ESCALATED',
      'Preserved competing claims without deletion',
      now
    );
  }

  appendEmp008AuditLog(actorId, actorRole, 'NEWS_VERIFY_STORE', 'emp008_news_identity', newsId, {
    verificationStatus: verOut.verificationStatus,
    sourceConfidence: verOut.sourceConfidence,
    duplicateDetected: dupRes.output?.isDuplicate ?? false,
    injectionWarning: idRes.output.injectionWarning,
  });

  return {
    newsId,
    identity: idRes.output,
    duplicateCheck: dupRes.output,
    verification: verOut,
    conflictCheck: conflictResult,
  };
}

export function correctNewsItemVersion(
  newsId: string,
  newStatus: 'CORRECTED' | 'CANCELLED' | 'VERIFIED',
  correctionNote: string,
  actorId: string,
  actorRole: string
) {
  ensureEmp008Database();
  const row = db.prepare(`SELECT * FROM emp008_news_identity WHERE news_id = ?`).get(newsId) as Record<string, unknown> | undefined;
  if (!row) throw new Error(`ERR_NEWS_NOT_FOUND: ${newsId}`);
  const now = new Date().toISOString();
  const prevVersion = String(row.version_id || 'v1');
  const nextNum = (Number(prevVersion.replace(/\D/g, '')) || 1) + 1;
  const newVersion = `v${nextNum}`;
  const history = JSON.parse(String(row.correction_history_json || '[]')) as Array<Record<string, unknown>>;
  history.push({
    versionId: prevVersion,
    previousStatus: row.verification_status,
    note: correctionNote,
    correctedAt: now,
  });

  db.prepare(
    `INSERT INTO emp008_news_correction_log (correction_id, news_id, prior_version_id, new_version_id, previous_status, new_status, correction_note, corrected_by, corrected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(`CORR8-${Date.now()}`, newsId, prevVersion, newVersion, String(row.verification_status), newStatus, correctionNote, actorId, now);

  db.prepare(
    `UPDATE emp008_news_identity SET verification_status = ?, version_id = ?, correction_history_json = ?, update_timestamp = ? WHERE news_id = ?`
  ).run(newStatus, newVersion, JSON.stringify(history), now, newsId);

  appendEmp008AuditLog(actorId, actorRole, 'NEWS_VERSION_CORRECTED', 'emp008_news_identity', newsId, {
    priorVersion: prevVersion,
    newVersion,
    newStatus,
  });
  return db.prepare(`SELECT * FROM emp008_news_identity WHERE news_id = ?`).get(newsId);
}

export function computeAndSaveEventSurprise(eventId: string, actorId: string, actorRole: string) {
  ensureEmp008Database();
  const ev = db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(eventId) as Record<string, unknown> | undefined;
  if (!ev) throw new Error(`ERR_EVENT_NOT_FOUND: ${eventId}`);

  const snap = db
    .prepare(`SELECT * FROM emp008_consensus_snapshots WHERE canonical_event_id = ? ORDER BY captured_at DESC LIMIT 1`)
    .get(ev.canonical_event_id) as Record<string, unknown> | undefined;

  const priorRows = db
    .prepare(`SELECT raw_surprise as surprise, computed_at as observedAtIso FROM emp008_actual_vs_forecast WHERE indicator_id = ? AND raw_surprise IS NOT NULL`)
    .all(ev.indicator_id) as Array<{ surprise: number; observedAtIso: string }>;

  const surpRes = E12EconomicSurpriseEngine.process({
    indicatorId: String(ev.indicator_id),
    actual: ev.actual !== null ? Number(ev.actual) : null,
    consensus: snap ? (snap.consensus_value !== null ? Number(snap.consensus_value) : null) : ev.consensus !== null ? Number(ev.consensus) : null,
    actualUnit: String(ev.unit || '%'),
    consensusUnit: snap ? String(snap.unit || '%') : String(ev.unit || '%'),
    actualRefPeriod: String(ev.reference_period),
    consensusRefPeriod: snap ? String(snap.reference_period) : String(ev.reference_period),
    consensusCapturedAtIso: snap ? String(snap.captured_at) : new Date(Date.parse(String(ev.scheduled_at)) - 3600_000).toISOString(),
    eventAtIso: String(ev.scheduled_at),
    consensusProviderId: snap ? String(snap.provider_id) : 'LICENSED_NEWS_PROVIDER',
    historicalPriorObservations: priorRows,
    minSampleThreshold: 5,
  });
  const out = surpRes.output!;
  const surpriseId = `SURP8-${eventId}-${Date.now()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp008_actual_vs_forecast (surprise_id, event_id, indicator_id, actual_val, consensus_val, raw_surprise, standardized_z, z_status, historical_sample_n, economic_meaning, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    surpriseId,
    eventId,
    ev.indicator_id,
    ev.actual ?? null,
    ev.consensus ?? null,
    out.arithmeticSurprise,
    out.standardizedZScore,
    out.zStatus,
    out.causalSampleCount,
    out.economicMeaning,
    now
  );

  appendEmp008AuditLog(actorId, actorRole, 'COMPUTE_ECONOMIC_SURPRISE', 'emp008_actual_vs_forecast', surpriseId, {
    eventId,
    arithmeticSurprise: out.arithmeticSurprise,
    standardizedZScore: out.standardizedZScore,
  });
  return { surpriseId, ...out };
}

export function queryPointInTimeWorldState(asOfIso: string, canonicalEventId?: string) {
  ensureEmp008Database();
  const candidates: PitRecordCandidate[] = [];

  const fps = db.prepare(`SELECT * FROM emp008_first_print_archive`).all() as Array<Record<string, unknown>>;
  for (const r of fps) {
    candidates.push({
      recordId: String(r.first_print_id),
      canonicalEventId: String(r.canonical_event_id),
      recordType: 'FIRST_PRINT',
      availableAt: String(r.available_at),
      payload: r,
    });
  }

  const revs = db.prepare(`SELECT * FROM emp008_revised_data_archive`).all() as Array<Record<string, unknown>>;
  for (const r of revs) {
    candidates.push({
      recordId: String(r.revision_id),
      canonicalEventId: String(r.canonical_event_id),
      recordType: 'REVISION',
      availableAt: String(r.revision_available_at),
      payload: r,
    });
  }

  const cons = db.prepare(`SELECT * FROM emp008_consensus_snapshots`).all() as Array<Record<string, unknown>>;
  for (const r of cons) {
    candidates.push({
      recordId: String(r.snapshot_id),
      canonicalEventId: String(r.canonical_event_id),
      recordType: 'CONSENSUS',
      availableAt: String(r.available_at),
      payload: r,
    });
  }

  const news = db.prepare(`SELECT * FROM emp008_news_identity`).all() as Array<Record<string, unknown>>;
  for (const r of news) {
    candidates.push({
      recordId: String(r.news_id),
      canonicalEventId: String(r.canonical_event_id),
      recordType: 'NEWS',
      availableAt: String(r.availability_timestamp),
      payload: { newsId: r.news_id, headline: r.headline, verificationStatus: r.verification_status, versionId: r.version_id },
    });
  }

  return E15PointInTimeReconstructionEngine.process({
    asOfIso,
    canonicalEventId,
    candidates,
  });
}

export function runAndPersistXauusdEventStudy(
  params: { eventId: string; newsId?: string | null; interval?: 'M15' | 'H1' | 'H4' },
  actorId: string,
  actorRole: string
): XauusdEventStudyResult {
  ensureEmp008Database();
  const ev = db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(params.eventId) as Record<string, unknown> | undefined;
  if (!ev) throw new Error(`ERR_EVENT_NOT_FOUND: ${params.eventId}`);

  const interval = params.interval || 'M15';
  const rawBars = db
    .prepare(`SELECT ts, open, high, low, close, spread_price as spreadPrice, dxy_close as dxyClose, us10y_nominal as us10yNominal, us10y_real as us10yReal, price_source as priceSource, price_type as priceType FROM emp008_market_bars WHERE timeframe = 'M15' ORDER BY ts ASC`)
    .all() as Array<MarketReactionBarInput & { priceSource: string; priceType: 'SPOT_MID' | 'CFD_MID' | 'FUTURES_SETTLE' }>;

  const priceSource = rawBars[0]?.priceSource || 'SYNTHETIC_DEMO_EVENT_SERIES';
  const priceType = rawBars[0]?.priceType || 'SPOT_MID';

  const quality = E17MarketDataQualityEngine.process({ priceSource, priceType, interval, bars: rawBars });
  if (!quality.ok) throw new Error(quality.issues[0]?.message || 'Market data quality check failed');

  const studyRes = E18XauusdEventStudyEngine.process({
    eventId: String(ev.event_id),
    eventAtIso: String(ev.scheduled_at),
    priceSource,
    priceType,
    interval,
    bars: rawBars,
  });
  if (!studyRes.ok || !studyRes.output) throw new Error(studyRes.issues[0]?.message || 'Event study execution failed');

  const allEvents = db.prepare(`SELECT event_id as eventId, event_name as eventName, scheduled_at as scheduledAt, importance FROM emp008_economic_calendar`).all() as Array<{
    eventId: string;
    eventName: string;
    scheduledAt: string;
    importance: string;
  }>;
  const confRes = E19ConfoundingEventEngine.process({
    targetEventId: String(ev.event_id),
    targetEventAtIso: String(ev.scheduled_at),
    windowMinutes: 60,
    calendarEvents: allEvents,
  });

  // Aggregate across same-window/demo reaction bars for statistical sample
  const immediateReturns: number[] = [];
  const pastEvents = db.prepare(`SELECT event_id as eventId, scheduled_at as scheduledAt FROM emp008_economic_calendar WHERE release_status = 'RELEASED'`).all() as Array<{
    eventId: string;
    scheduledAt: string;
  }>;
  for (const pe of pastEvents) {
    const r = E18XauusdEventStudyEngine.process({
      eventId: pe.eventId,
      eventAtIso: pe.scheduledAt,
      priceSource,
      priceType,
      interval,
      bars: rawBars,
    });
    const imm = r.output?.windows.find((w) => w.windowName === 'IMMEDIATE')?.simpleReturnPct;
    if (imm !== null && imm !== undefined) immediateReturns.push(imm);
  }

  const statRes = E20StatisticalValidationEngine.process({
    studyLabel: `${ev.indicator_id}-${ev.event_id}`,
    sampleReturnsPct: immediateReturns,
    windowHypothesisCount: 5,
    seed: 20260808,
  });
  const st = statRes.output!;

  const surp = computeAndSaveEventSurprise(String(ev.event_id), actorId, actorRole);
  const now = new Date().toISOString();
  const studyId = `STY8-${ev.event_id}-${Date.now()}`;
  const modelVersion = getActiveEmp008ModelVersion();

  const fullStudy: XauusdEventStudyResult = {
    studyId,
    eventId: String(ev.event_id),
    newsId: params.newsId ?? null,
    indicatorId: String(ev.indicator_id),
    publicationTimestamp: String(ev.scheduled_at),
    availabilityTimestamp: String(ev.last_update),
    consensusSnapshot: ev.consensus !== null ? Number(ev.consensus) : null,
    actualValue: ev.actual !== null ? Number(ev.actual) : null,
    surprise: surp.arithmeticSurprise,
    standardizedSurprise: surp.standardizedZScore,
    preEventBaselinePrice: studyRes.output.preEventBaselinePrice,
    priceSource,
    priceType,
    interval,
    windows: studyRes.output.windows,
    confoundingEvents: (confRes.output?.confoundingEvents || []).map((c) => ({
      eventId: c.eventId,
      eventName: c.eventName,
      deltaMinutes: c.deltaMinutes,
    })),
    sampleSize: st.sampleSize,
    excludedObservations: 0,
    meanImmediateReturnPct: st.meanPct,
    medianImmediateReturnPct: st.medianPct,
    robustStdErrorPct: st.robustStdErrorPct,
    bootstrapCi95: st.bootstrapCi95,
    tStat: st.tStat,
    rawPValue: st.rawPValue,
    holmBonferroniAdjustedP: st.holmBonferroniAdjustedP,
    statisticallyMeaningful: st.statisticallyMeaningful,
    negativeFindingReason: st.negativeFindingReason,
    oosConsistencySignMatch: st.oosConsistencySignMatch,
    sensitivityDeltaPct: st.sensitivityDeltaPct,
    pitStatus: (ev.pit_status as XauusdEventStudyResult['pitStatus']) || 'COMPLETE',
    datasetVersion: 'DEMO-XAUUSD-M15-V1',
    codeVersion: modelVersion,
    reproducibilityHash: canonicalJsonHash({
      eventId: ev.event_id,
      windows: studyRes.output.windows,
      stat: st,
      modelVersion,
    }),
    approvalStatus: 'PENDING_AUDIT',
    createdAt: now,
  };

  db.prepare(
    `INSERT INTO emp008_event_studies (
      study_id, event_id, news_id, indicator_id, sample_size, excluded_observations,
      mean_immediate_return_pct, bootstrap_ci_json, raw_p_value, adjusted_p_value,
      statistically_meaningful, negative_finding_reason, pit_status, payload_json,
      reproducibility_hash, approval_status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_AUDIT', ?, ?)`
  ).run(
    studyId,
    fullStudy.eventId,
    fullStudy.newsId,
    fullStudy.indicatorId,
    fullStudy.sampleSize,
    fullStudy.meanImmediateReturnPct,
    JSON.stringify(fullStudy.bootstrapCi95),
    fullStudy.rawPValue,
    fullStudy.holmBonferroniAdjustedP,
    fullStudy.statisticallyMeaningful ? 1 : 0,
    fullStudy.negativeFindingReason,
    fullStudy.pitStatus,
    JSON.stringify(fullStudy),
    fullStudy.reproducibilityHash,
    actorId,
    now
  );

  // Persist normalized child reaction tables (Repositories 13, 14, 15)
  const insGold = db.prepare(
    `INSERT INTO emp008_gold_reactions (reaction_id, study_id, event_id, window_name, simple_return_pct, log_return_pct, volatility_ratio, spread_expansion_pct, price_source, interval, price_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insUsd = db.prepare(
    `INSERT INTO emp008_usd_reactions (usd_reaction_id, study_id, event_id, window_name, dxy_return_pct, source_id, created_at) VALUES (?, ?, ?, ?, ?, 'FRED', ?)`
  );
  const insYield = db.prepare(
    `INSERT INTO emp008_yield_reactions (yield_reaction_id, study_id, event_id, window_name, nominal_yield_bps, real_yield_bps, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'US_TREASURY', ?)`
  );
  for (const w of fullStudy.windows) {
    insGold.run(`GR8-${studyId}-${w.windowName}`, studyId, fullStudy.eventId, w.windowName, w.simpleReturnPct, w.logReturnPct, w.volatilityRatio, w.spreadExpansionPct, priceSource, interval, priceType, now);
    insUsd.run(`UR8-${studyId}-${w.windowName}`, studyId, fullStudy.eventId, w.windowName, w.usdReturnPct, now);
    insYield.run(`YR8-${studyId}-${w.windowName}`, studyId, fullStudy.eventId, w.windowName, w.nominalYieldBps, w.realYieldBps, now);
  }

  appendEmp008AuditLog(actorId, actorRole, 'RUN_XAUUSD_EVENT_STUDY', 'emp008_event_studies', studyId, {
    eventId: fullStudy.eventId,
    reproducibilityHash: fullStudy.reproducibilityHash,
    statisticallyMeaningful: fullStudy.statisticallyMeaningful,
  });

  return fullStudy;
}

export function reviewEmp008EventStudy(
  studyId: string,
  decision: 'APPROVED' | 'REJECTED',
  reviewerId: string,
  reviewerRole: string
) {
  ensureEmp008Database();
  const row = db.prepare(`SELECT study_id, created_by FROM emp008_event_studies WHERE study_id = ?`).get(studyId) as
    | { study_id: string; created_by: string }
    | undefined;
  if (!row) throw new Error(`ERR_STUDY_NOT_FOUND: ${studyId}`);

  const sod = E25AuditEvidenceEngine.process({
    action: 'CHECK_SEPARATION_OF_DUTIES',
    creatorId: row.created_by,
    reviewerId,
    reviewerRole,
  });
  if (!sod.ok) {
    throw new Error(sod.issues[0]?.message || 'ERR_SELF_APPROVAL_FORBIDDEN');
  }

  db.prepare(`UPDATE emp008_event_studies SET approval_status = ? WHERE study_id = ?`).run(decision, studyId);
  appendEmp008AuditLog(reviewerId, reviewerRole, 'REVIEW_EVENT_STUDY', 'emp008_event_studies', studyId, {
    decision,
    creatorId: row.created_by,
  });
  return { studyId, approvalStatus: decision, reviewerId };
}

export function emitEmp008Alert(
  params: {
    eventId: string;
    newsId?: string | null;
    versionTag?: string;
    reason: string;
    potentialRisk: string;
    requestedAction?: 'CREATE' | 'CANCEL' | 'CORRECTION_ALERT';
  },
  actorId: string,
  actorRole: string
) {
  ensureEmp008Database();
  const ev = db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(params.eventId) as Record<string, unknown> | undefined;
  if (!ev) throw new Error(`ERR_EVENT_NOT_FOUND: ${params.eventId}`);

  const imp = E21ImportanceClassificationEngine.process({
    indicatorId: String(ev.indicator_id),
    sourceConfidence: 'HIGH',
    historicalMeaningfulEvidence: false,
    isFomcOrTopTierMacro: String(ev.importance) === 'CRITICAL',
  });

  const existingKeys = (
    db.prepare(`SELECT idempotency_key FROM emp008_alert_delivery_registry`).all() as Array<{ idempotency_key: string }>
  ).map((x) => x.idempotency_key);

  const orch = E22AlertOrchestrationEngine.process({
    eventId: String(ev.event_id),
    newsId: params.newsId ?? null,
    versionTag: params.versionTag || 'v1',
    existingIdempotencyKeys: existingKeys,
    requestedAction: params.requestedAction || 'CREATE',
  });
  if (!orch.ok || !orch.output) throw new Error(orch.issues[0]?.message || 'Alert error');

  if (orch.output.deduplicated) {
    const existing = db
      .prepare(`SELECT * FROM emp008_alert_delivery_registry WHERE idempotency_key = ?`)
      .get(orch.output.idempotencyKey);
    return { deduplicated: true, alert: existing };
  }

  const now = new Date().toISOString();
  const alertId = `ALT8-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const status: AlertDeliveryStatus = orch.output.deliveryStatus;

  db.prepare(
    `INSERT INTO emp008_alert_delivery_registry (
      alert_id, event_id, news_id, importance, source_confidence, verification_status,
      scheduled_time, availability_time, source, reason, potential_risk, data_limitations,
      created_at, delivered_at, delivery_status, retry_count, idempotency_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    alertId,
    ev.event_id,
    params.newsId ?? null,
    imp.output?.eventSignificance || String(ev.importance),
    imp.output?.sourceConfidence || 'MEDIUM',
    String(ev.release_status === 'RELEASED' ? 'VERIFIED' : 'OFFICIAL SCHEDULED'),
    String(ev.scheduled_at),
    now,
    String(ev.official_source),
    params.reason,
    params.potentialRisk,
    'Non-directive risk/volatility notification only; no position sizing or execution authority.',
    now,
    status === 'DELIVERED' ? now : null,
    status,
    orch.output.idempotencyKey
  );

  appendEmp008AuditLog(actorId, actorRole, 'EMIT_EMP008_ALERT', 'emp008_alert_delivery_registry', alertId, {
    idempotencyKey: orch.output.idempotencyKey,
    status,
  });

  return {
    deduplicated: false,
    alert: db.prepare(`SELECT * FROM emp008_alert_delivery_registry WHERE alert_id = ?`).get(alertId),
  };
}

export function dispatchAll15PeerContracts(eventId: string, actorId: string, actorRole: string): InstitutionalNewsContractPayload[] {
  ensureEmp008Database();
  const ev = db.prepare(`SELECT * FROM emp008_economic_calendar WHERE event_id = ?`).get(eventId) as Record<string, unknown> | undefined;
  const targetEv = ev || (db.prepare(`SELECT * FROM emp008_economic_calendar ORDER BY scheduled_at DESC LIMIT 1`).get() as Record<string, unknown>);
  if (!targetEv) throw new Error('ERR_NO_CALENDAR_EVENT');

  const surp =
    targetEv.actual !== null && targetEv.consensus !== null
      ? Number((Number(targetEv.actual) - Number(targetEv.consensus)).toFixed(6))
      : null;

  const latestStudy = db
    .prepare(`SELECT study_id, mean_immediate_return_pct, sample_size, statistically_meaningful, negative_finding_reason FROM emp008_event_studies ORDER BY created_at DESC LIMIT 1`)
    .get() as Record<string, unknown> | undefined;

  const ins = db.prepare(
    `INSERT OR REPLACE INTO emp008_contracts_log (
      contract_id, contract_version, receiver_id, event_id, payload_json, payload_hash,
      delivery_state, acceptance_status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const out: InstitutionalNewsContractPayload[] = [];
  for (const peer of EMP008_OFFICIAL_PEERS) {
    const res = E24InstitutionalContractEngine.process({
      receiverId: peer,
      eventId: String(targetEv.event_id),
      newsId: null,
      sourceId: String(targetEv.official_source),
      verificationStatus: targetEv.release_status === 'RELEASED' ? 'VERIFIED' : 'OFFICIAL SCHEDULED',
      publicationTime: String(targetEv.scheduled_at),
      availabilityTime: String(targetEv.last_update),
      importance: targetEv.importance as NewsImportanceLevel,
      sourceConfidence: 'HIGH',
      economicSurprise: surp,
      observedMarketReaction: latestStudy
        ? { studyId: latestStudy.study_id, meanImmediateReturnPct: latestStudy.mean_immediate_return_pct }
        : { status: 'NO_STUDY_EXECUTED_YET' },
      historicalEvidence: {
        sampleSize: latestStudy?.sample_size ?? 0,
        statisticallyMeaningful: Boolean(latestStudy?.statistically_meaningful),
        negativeFindingReason: latestStudy?.negative_finding_reason ?? 'Run E18/E20 study for evidence.',
      },
      uncertainty: String(targetEv.data_class) === 'DEMONSTRATION DATA' ? 'DEMONSTRATION_DATASET_ACTIVE' : 'HISTORICAL_VINTAGE_VERIFIED',
      dataLimitations: [
        'OFFLINE_BUILD_MODE=true: External news wires paused cleanly without fabrication.',
        'EMP-008 carries ZERO trade execution or risk override authority.',
      ],
    });
    if (res.ok && res.output) {
      ins.run(
        res.output.contractId,
        res.output.contractVersion,
        res.output.receiverId,
        res.output.eventId,
        JSON.stringify(res.output),
        res.output.payloadHash,
        res.output.deliveryState,
        res.output.acceptanceStatus,
        actorId,
        res.output.createdAt
      );
      out.push(res.output);
    }
  }

  appendEmp008AuditLog(actorId, actorRole, 'DISPATCH_15_PEER_CONTRACTS', 'emp008_contracts_log', String(targetEv.event_id), {
    peerCount: out.length,
  });
  return out;
}

async function explainEmp008ReportWithGemini(category: Emp008ReportCategory, facts: Record<string, unknown>): Promise<string | null> {
  if (isOfflineBuildMode()) return null;
  const enabledRow = db.prepare(`SELECT value_json FROM emp008_settings WHERE key = 'emp008_gemini_explanations_enabled'`).get() as
    | { value_json: string }
    | undefined;
  if (!enabledRow || enabledRow.value_json !== 'true') return null;

  const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!apiKey) return null;

  try {
    const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
    const resp = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Summarize strictly from these verified EMP-008 macro news intelligence metrics (${category}). Zero trading advice.\n${JSON.stringify(facts).slice(0, 4500)}`,
    });
    return resp.text?.trim() || null;
  } catch {
    return null;
  }
}

export async function generateEmp008Report(
  category: Emp008ReportCategory,
  actorId: string,
  actorRole: string
) {
  ensureEmp008Database();
  const title = EMP008_REPORT_TITLES[category];
  if (!title) throw new Error(`ERR_INVALID_REPORT_CATEGORY: ${category}`);

  const events = db.prepare(`SELECT event_id, event_name, indicator_id, scheduled_at, actual, consensus, previous, revised_previous, release_status, importance, data_class FROM emp008_economic_calendar ORDER BY scheduled_at DESC LIMIT 12`).all();
  const sources = db.prepare(`SELECT provider_id, connection_status, license_status FROM emp008_news_sources ORDER BY provider_id ASC`).all();
  const studies = db.prepare(`SELECT study_id, event_id, indicator_id, sample_size, mean_immediate_return_pct, raw_p_value, adjusted_p_value, statistically_meaningful, negative_finding_reason, approval_status FROM emp008_event_studies ORDER BY created_at DESC LIMIT 5`).all();
  const alerts = db.prepare(`SELECT alert_id, event_id, importance, delivery_status, source_confidence FROM emp008_alert_delivery_registry ORDER BY created_at DESC LIMIT 10`).all();
  const conflicts = db.prepare(`SELECT conflict_id, canonical_event_id, resolution_status FROM emp008_conflicting_reports ORDER BY detected_at DESC LIMIT 10`).all();
  const auditChain = verifyEmp008AuditChain();

  const limitations = [
    'DEMONSTRATION DATA present on pre-seeded historical calibration benchmarks until live feeds are authorized.',
    `OFFLINE_BUILD_MODE=${isOfflineBuildMode()}: External HTTP requests paused; source connectivity status honestly reflects pending state.`,
    'Macro correlation and reaction windows do NOT prove single-cause determinism; zero trade execution advice is emitted.',
  ];

  const bodyFields = {
    category,
    modelVersion: getActiveEmp008ModelVersion(),
    offlineBuildMode: isOfflineBuildMode(),
    calendarEventsCount: events.length,
    eventsSummary: events,
    sourceRegistrySummary: sources,
    eventStudiesSummary: studies,
    alertsSummary: alerts,
    conflictsSummary: conflicts,
    auditChain,
  };

  const rptEng = E23ReportingEngine.process({ category, title, bodyFields, limitations });
  if (!rptEng.ok || !rptEng.output) throw new Error(rptEng.issues[0]?.message || 'Report build failed');

  const aiExplanation = await explainEmp008ReportWithGemini(category, bodyFields);
  const reportId = `RPT8-${category.slice(0, 6)}-${Date.now()}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO emp008_reports (report_id, report_category, title, payload_json, limitations_json, ai_explanation, report_hash, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(reportId, category, rptEng.output.sanitizedTitle, JSON.stringify(bodyFields), JSON.stringify(limitations), aiExplanation, rptEng.output.reportHash, actorId, now);

  appendEmp008AuditLog(actorId, actorRole, 'GENERATE_EMP008_REPORT', 'emp008_reports', reportId, {
    category,
    reportHash: rptEng.output.reportHash,
  });

  return {
    reportId,
    reportCategory: category,
    title: rptEng.output.sanitizedTitle,
    reportHash: rptEng.output.reportHash,
    limitations,
    aiExplanation,
    payload: bodyFields,
    createdAt: now,
  };
}

export function exportEmp008ReportCsv(reportId: string): string {
  ensureEmp008Database();
  const rpt = db.prepare(`SELECT * FROM emp008_reports WHERE report_id = ?`).get(reportId) as Record<string, unknown> | undefined;
  if (!rpt) throw new Error(`ERR_REPORT_NOT_FOUND: ${reportId}`);

  const payload = JSON.parse(String(rpt.payload_json || '{}')) as {
    eventsSummary?: Array<Record<string, unknown>>;
    eventStudiesSummary?: Array<Record<string, unknown>>;
  };

  const lines: string[] = [];
  lines.push(['ReportID', 'Category', 'Title', 'ReportHash', 'CreatedAt'].map(sanitizeCsvCell).join(','));
  lines.push([rpt.report_id, rpt.report_category, rpt.title, rpt.report_hash, rpt.created_at].map(sanitizeCsvCell).join(','));
  lines.push('');
  lines.push(['EventID', 'EventName', 'Indicator', 'ScheduledUTC', 'Actual', 'Consensus', 'Previous', 'RevisedPrevious', 'Status', 'Importance', 'DataClass'].map(sanitizeCsvCell).join(','));
  for (const e of payload.eventsSummary || []) {
    lines.push(
      [e.event_id, e.event_name, e.indicator_id, e.scheduled_at, e.actual, e.consensus, e.previous, e.revised_previous, e.release_status, e.importance, e.data_class]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  lines.push('');
  lines.push(['StudyID', 'EventID', 'Indicator', 'SampleN', 'MeanImmediatePct', 'RawP', 'AdjustedP', 'Meaningful', 'Approval'].map(sanitizeCsvCell).join(','));
  for (const s of payload.eventStudiesSummary || []) {
    lines.push(
      [s.study_id, s.event_id, s.indicator_id, s.sample_size, s.mean_immediate_return_pct, s.raw_p_value, s.adjusted_p_value, s.statistically_meaningful, s.approval_status]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}

export function exportEmp008ReportPdf(reportId: string): Buffer {
  ensureEmp008Database();
  const rpt = db.prepare(`SELECT * FROM emp008_reports WHERE report_id = ?`).get(reportId) as Record<string, unknown> | undefined;
  if (!rpt) throw new Error(`ERR_REPORT_NOT_FOUND: ${reportId}`);

  const payload = JSON.parse(String(rpt.payload_json || '{}')) as {
    eventsSummary?: Array<Record<string, unknown>>;
    eventStudiesSummary?: Array<Record<string, unknown>>;
    offlineBuildMode?: boolean;
  };
  const lims = JSON.parse(String(rpt.limitations_json || '[]')) as string[];

  const escapePdfText = (s: string) => s.replace(/[^\x20-\x7E]/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textLines: string[] = [
    'SUPREME GOLD AI INSTITUTION - EMP-008 TITAN NEWS INTELLIGENCE',
    `Report ID: ${String(rpt.report_id)} | Category: ${String(rpt.report_category)}`,
    `Title: ${String(rpt.title)}`,
    `SHA-256 Hash: ${String(rpt.report_hash)}`,
    `Model: ${EMP008_MODEL_VERSION} | OFFLINE_BUILD_MODE=${String(payload.offlineBuildMode ?? true)} | Created: ${String(rpt.created_at)}`,
    'Authority: INFORMATIONAL & EVIDENTIARY CONTEXT ONLY - ZERO TRADING AUTHORITY',
    '------------------------------------------------------------------------',
    'ECONOMIC CALENDAR SUMMARY (Top Records):',
    ...(payload.eventsSummary || []).slice(0, 8).map(
      (e) => `${String(e.event_id)} | ${String(e.indicator_id)} | A:${String(e.actual ?? 'NULL')} C:${String(e.consensus ?? 'NULL')} P:${String(e.previous ?? 'NULL')} | ${String(e.release_status)}`
    ),
    '------------------------------------------------------------------------',
    'EVENT STUDIES SUMMARY:',
    ...(payload.eventStudiesSummary || []).slice(0, 4).map(
      (s) => `${String(s.study_id)} | ${String(s.indicator_id)} | N=${String(s.sample_size)} | AdjP=${String(s.adjusted_p_value ?? 'N/A')} | ${String(s.approval_status)}`
    ),
    '------------------------------------------------------------------------',
    'LIMITATIONS & PROVENANCE:',
    ...lims.slice(0, 3).map((l) => `- ${l.slice(0, 95)}`),
  ];

  const streamOps = ['BT', '/F1 9 Tf', '40 760 Td', '13 TL'];
  textLines.forEach((line, idx) => {
    if (idx === 0) streamOps.push(`(${escapePdfText(line)}) Tj`);
    else streamOps.push(`T* (${escapePdfText(line)}) Tj`);
  });
  streamOps.push('ET');
  const streamContent = streamOps.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

export function createEncryptedEmp008Backup(actorId: string, actorRole: string) {
  ensureEmp008Database();
  const snapshot = {
    createdAt: new Date().toISOString(),
    calendar: db.prepare(`SELECT * FROM emp008_economic_calendar`).all(),
    firstPrints: db.prepare(`SELECT * FROM emp008_first_print_archive`).all(),
    revisions: db.prepare(`SELECT * FROM emp008_revised_data_archive`).all(),
    news: db.prepare(`SELECT * FROM emp008_news_identity`).all(),
    studies: db.prepare(`SELECT * FROM emp008_event_studies`).all(),
    alerts: db.prepare(`SELECT * FROM emp008_alert_delivery_registry`).all(),
  };

  const encRes = E26BackupRecoveryEngine.process({
    mode: 'ENCRYPT_SNAPSHOT',
    snapshotPayload: snapshot,
  });
  if (!encRes.ok || !encRes.output) throw new Error(encRes.issues[0]?.message || 'Backup encryption failed');

  const rowCounts = {
    calendar: snapshot.calendar.length,
    firstPrints: snapshot.firstPrints.length,
    revisions: snapshot.revisions.length,
    news: snapshot.news.length,
    studies: snapshot.studies.length,
    alerts: snapshot.alerts.length,
  };

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO emp008_backups (backup_id, file_path, sha256_hash, encrypted, row_counts_json, created_by, created_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`
  ).run(encRes.output.backupId, encRes.output.filePath, encRes.output.plaintextHash, JSON.stringify(rowCounts), actorId, now);

  appendEmp008AuditLog(actorId, actorRole, 'CREATE_ENCRYPTED_BACKUP', 'emp008_backups', encRes.output.backupId, {
    sha256Hash: encRes.output.plaintextHash,
    rowCounts,
  });

  return { ...encRes.output, rowCounts };
}

export function verifyEmp008BackupRestore(backupId: string, actorId: string, actorRole: string) {
  ensureEmp008Database();
  const bkp = db.prepare(`SELECT * FROM emp008_backups WHERE backup_id = ?`).get(backupId) as Record<string, unknown> | undefined;
  if (!bkp) throw new Error(`ERR_BACKUP_NOT_FOUND: ${backupId}`);

  const verifyRes = E26BackupRecoveryEngine.process({
    mode: 'VERIFY_DECRYPT',
    backupFilePath: String(bkp.file_path),
    expectedPlaintextHash: String(bkp.sha256_hash),
  });
  if (!verifyRes.ok || !verifyRes.output) throw new Error(verifyRes.issues[0]?.message || 'Backup restore verification failed');

  appendEmp008AuditLog(actorId, actorRole, 'VERIFY_BACKUP_RESTORE', 'emp008_backups', backupId, {
    verifiedRestoreMatch: verifyRes.output.verifiedRestoreMatch,
    hash: verifyRes.output.plaintextHash,
  });
  return verifyRes.output;
}

export function registerEmp008ModelVersion(changeReason: string, actorId: string, actorRole: string) {
  ensureEmp008Database();
  const now = new Date().toISOString();
  const versionId = `EMP8-V3.0.${Date.now().toString().slice(-4)}`;
  const configHash = sha256Hex(`${versionId}|${changeReason}|${now}`);
  db.prepare(
    `INSERT INTO emp008_model_version_registry (version_id, config_hash, change_reason, approval_status, is_active, created_by, approved_by, created_at, updated_at)
     VALUES (?, ?, ?, 'PENDING_AUDIT', 0, ?, NULL, ?, ?)`
  ).run(versionId, configHash, changeReason, actorId, now, now);
  appendEmp008AuditLog(actorId, actorRole, 'REGISTER_MODEL_VERSION', 'emp008_model_version_registry', versionId, { changeReason, configHash });
  return { versionId, configHash, approvalStatus: 'PENDING_AUDIT' };
}
