/**
 * EMP-008 LAYERS 02 & 03 – ECONOMIC EVENT INTELLIGENCE & NEWS IDENTITY / VERIFICATION
 * Engines 04..09
 */
import { EMP008_MODEL_VERSION, sha256Hex } from '../db.ts';
import type {
  Emp008EngineDescriptor,
  EventReleaseStatus,
  NewsVerificationStatus,
  SourceConfidenceClass,
} from '../types.ts';
import { buildEmp008Result, sanitizeUntrustedNewsText } from './engineHelpers.ts';

// ENGINE 04: Economic Calendar Engine (Strict Publication Proof & Schedule Preservation)
export interface EconomicCalendarEngineInput {
  eventId: string;
  scheduledAt: string;
  nowIso: string;
  publicationVerified: boolean;
  actualValue: number | null;
  cancelled?: boolean;
  rescheduledToIso?: string | null;
  existingRescheduleHistory?: Array<{ fromTs: string; toTs: string; reason: string; recordedAt: string }>;
  rescheduleReason?: string;
}
export interface EconomicCalendarEngineOutput {
  eventId: string;
  releaseStatus: EventReleaseStatus;
  cancellationStatus: 'NONE' | 'CANCELLED' | 'POSTPONED_INDEFINITELY';
  preservedOriginalSchedule: string;
  reschedulingHistory: Array<{ fromTs: string; toTs: string; reason: string; recordedAt: string }>;
}

export const E04EconomicCalendarEngine: Emp008EngineDescriptor<EconomicCalendarEngineInput, EconomicCalendarEngineOutput> = {
  engineId: 'E04_ECONOMIC_CALENDAR',
  engineNumber: 4,
  layer: 'L02_ECONOMIC_CALENDAR',
  engineName: '04. Economic Calendar Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Manages event lifecycle states; elapsed time never marks an event RELEASED without verified publication evidence.',
  inputSchema: { eventId: 'string', scheduledAt: 'ISO', nowIso: 'ISO', publicationVerified: 'boolean', actualValue: 'number|null', cancelled: 'boolean?', rescheduledToIso: 'ISO|null?' },
  validationRules: ['scheduledAt must be valid ISO UTC', 'Cannot enter RELEASED without publicationVerified && actualValue !== null'],
  outputSchema: { eventId: 'string', releaseStatus: 'EventReleaseStatus', cancellationStatus: 'string', preservedOriginalSchedule: 'ISO', reschedulingHistory: 'Array' },
  errorStates: ['ERR_INVALID_SCHEDULE_TS'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'SERVICE_ACCOUNT', 'SYSTEM_ADMIN'],
  testCoverage: ['T10', 'T11', 'T12'],
  dependencies: ['E16_TIMEZONE'],
  validateInput(input) {
    if (!input.eventId || !Number.isFinite(Date.parse(input.scheduledAt)) || !Number.isFinite(Date.parse(input.nowIso))) {
      return [{ code: 'ERR_INVALID_SCHEDULE_TS', field: 'scheduledAt', message: 'Valid eventId, scheduledAt, and nowIso required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const history = [...(input.existingRescheduleHistory || [])];
    if (input.cancelled) {
      return buildEmp008Result(this, 'EXECUTED', {
        eventId: input.eventId,
        releaseStatus: 'CANCELLED',
        cancellationStatus: 'CANCELLED',
        preservedOriginalSchedule: history[0]?.fromTs || input.scheduledAt,
        reschedulingHistory: history,
      });
    }

    if (input.rescheduledToIso && Number.isFinite(Date.parse(input.rescheduledToIso))) {
      history.push({
        fromTs: input.scheduledAt,
        toTs: input.rescheduledToIso,
        reason: input.rescheduleReason || 'Official agency schedule revision',
        recordedAt: input.nowIso,
      });
      return buildEmp008Result(this, 'EXECUTED', {
        eventId: input.eventId,
        releaseStatus: 'RESCHEDULED',
        cancellationStatus: 'NONE',
        preservedOriginalSchedule: history[0].fromTs,
        reschedulingHistory: history,
      });
    }

    if (input.publicationVerified && input.actualValue !== null) {
      return buildEmp008Result(this, 'EXECUTED', {
        eventId: input.eventId,
        releaseStatus: 'RELEASED',
        cancellationStatus: 'NONE',
        preservedOriginalSchedule: history[0]?.fromTs || input.scheduledAt,
        reschedulingHistory: history,
      });
    }

    // Critical Law: Passing of scheduled time alone does NOT prove publication -> mark DELAYED
    const elapsedMs = Date.parse(input.nowIso) - Date.parse(input.scheduledAt);
    const releaseStatus: EventReleaseStatus = elapsedMs > 5 * 60_000 ? 'DELAYED' : 'SCHEDULED';
    return buildEmp008Result(this, 'EXECUTED', {
      eventId: input.eventId,
      releaseStatus,
      cancellationStatus: 'NONE',
      preservedOriginalSchedule: history[0]?.fromTs || input.scheduledAt,
      reschedulingHistory: history,
    });
  },
};

// ENGINE 05: Event Identity Resolution Engine
export interface EventIdentityInput {
  issuingAuthority: string;
  country: string;
  indicatorId: string;
  referencePeriod: string;
  scheduledDateKey: string; // e.g. 2026-03-06
  compareWith?: { issuingAuthority: string; country: string; indicatorId: string; referencePeriod: string; scheduledDateKey: string };
}
export interface EventIdentityOutput {
  canonicalEventId: string;
  sameCanonicalEvent: boolean | null;
  separationReason: string;
}

export const E05EventIdentityResolutionEngine: Emp008EngineDescriptor<EventIdentityInput, EventIdentityOutput> = {
  engineId: 'E05_EVENT_IDENTITY_RESOLUTION',
  engineNumber: 5,
  layer: 'L02_ECONOMIC_CALENDAR',
  engineName: '05. Event Identity Resolution Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Builds strict canonical IDs from (authority, country, indicator, referencePeriod); refuses fuzzy name merging.',
  inputSchema: { issuingAuthority: 'string', country: 'string', indicatorId: 'string', referencePeriod: 'string', scheduledDateKey: 'string' },
  validationRules: ['All 5 tuple parts required', 'Distinct indicatorId (e.g. NFP vs UNEMP) never merge on shared timestamp'],
  outputSchema: { canonicalEventId: 'string', sameCanonicalEvent: 'boolean|null', separationReason: 'string' },
  errorStates: ['ERR_INCOMPLETE_EVENT_IDENTITY'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER', 'SERVICE_ACCOUNT'],
  testCoverage: ['T24'],
  dependencies: ['E10_INDICATOR_DICTIONARY'],
  validateInput(input) {
    if (!input.issuingAuthority || !input.country || !input.indicatorId || !input.referencePeriod || !input.scheduledDateKey) {
      return [{ code: 'ERR_INCOMPLETE_EVENT_IDENTITY', field: 'indicatorId', message: 'Authority, country, indicatorId, referencePeriod & scheduledDateKey required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);
    const norm = (v: string) => v.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    const cid = `CAN-${norm(input.country)}-${norm(input.issuingAuthority)}-${norm(input.indicatorId)}-${norm(input.referencePeriod)}`;

    let sameCanonicalEvent: boolean | null = null;
    let separationReason = 'Canonical tuple deterministically hashed.';
    if (input.compareWith) {
      const c2 = `CAN-${norm(input.compareWith.country)}-${norm(input.compareWith.issuingAuthority)}-${norm(input.compareWith.indicatorId)}-${norm(input.compareWith.referencePeriod)}`;
      sameCanonicalEvent = cid === c2 && norm(input.scheduledDateKey) === norm(input.compareWith.scheduledDateKey);
      separationReason = sameCanonicalEvent
        ? 'Identical authority, country, indicator, reference period and release window.'
        : `Kept strictly separate (${cid} != ${c2}) even if released simultaneously.`;
    }
    return buildEmp008Result(this, 'EXECUTED', {
      canonicalEventId: cid,
      sameCanonicalEvent,
      separationReason,
    });
  },
};

// ENGINE 06: News Identity Engine
export interface NewsIdentityInput {
  canonicalEventId: string;
  headline: string;
  publisher: string;
  originalPublisher: string;
  originalUrl: string;
  originalSourceId: string;
  fullContextText: string;
  versionId?: string;
}
export interface NewsIdentityOutput {
  sanitizedHeadline: string;
  sanitizedContext: string;
  isSecondaryRedistribution: boolean;
  contentHash: string;
  versionId: string;
  injectionWarning: boolean;
}

export const E06NewsIdentityEngine: Emp008EngineDescriptor<NewsIdentityInput, NewsIdentityOutput> = {
  engineId: 'E06_NEWS_IDENTITY',
  engineNumber: 6,
  layer: 'L03_NEWS_VERIFICATION',
  engineName: '06. News Identity Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Distinguishes wire/aggregator publisher from original issuer, sanitizes untrusted text, and assigns SHA-256 content hashes.',
  inputSchema: { canonicalEventId: 'string', headline: 'string', publisher: 'string', originalPublisher: 'string', originalUrl: 'string', originalSourceId: 'string', fullContextText: 'string' },
  validationRules: ['Treats external headlines/body as untrusted input', 'Records originalPublisher separately from wire publisher'],
  outputSchema: { sanitizedHeadline: 'string', sanitizedContext: 'string', isSecondaryRedistribution: 'boolean', contentHash: 'sha256', versionId: 'string', injectionWarning: 'boolean' },
  errorStates: ['ERR_INVALID_NEWS_IDENTITY'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'SERVICE_ACCOUNT'],
  testCoverage: ['T02', 'T13', 'T32'],
  dependencies: ['E05_EVENT_IDENTITY_RESOLUTION'],
  validateInput(input) {
    if (!input.canonicalEventId || !input.headline?.trim() || !input.publisher?.trim() || !input.originalPublisher?.trim()) {
      return [{ code: 'ERR_INVALID_NEWS_IDENTITY', field: 'headline', message: 'Canonical ID, headline, publisher and originalPublisher required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const hClean = sanitizeUntrustedNewsText(input.headline, 360);
    const cClean = sanitizeUntrustedNewsText(input.fullContextText || '', 3000);
    const isSecondary = input.publisher.trim().toLowerCase() !== input.originalPublisher.trim().toLowerCase();
    const contentHash = sha256Hex(`${input.canonicalEventId}|${hClean.sanitized}|${input.originalSourceId}|${cClean.sanitized}`);

    return buildEmp008Result(this, 'EXECUTED', {
      sanitizedHeadline: hClean.sanitized,
      sanitizedContext: cClean.sanitized,
      isSecondaryRedistribution: isSecondary,
      contentHash,
      versionId: input.versionId || 'v1',
      injectionWarning: hClean.injectionAttemptDetected || cClean.injectionAttemptDetected,
    });
  },
};

// ENGINE 07: News Verification Engine (10-Step Evidentiary Procedure)
export interface NewsVerificationInput {
  headlineOnly: boolean;
  originalSourceRetrieved: boolean;
  publicationTimestampValid: boolean;
  fullContextChecked: boolean;
  independentConfirmationSources: string[]; // must exclude duplicate wire echoes
  wireOriginEchoes?: string[];
  conflictingReportsDetected: boolean;
  isOfficialScheduledNotice?: boolean;
  correctedFromPrior?: boolean;
  cancelled?: boolean;
  delayed?: boolean;
}
export interface NewsVerificationOutput {
  verificationStatus: NewsVerificationStatus;
  sourceConfidence: SourceConfidenceClass;
  genuineIndependentCount: number;
  completedProcedureSteps: string[];
  failureReasons: string[];
}

export const E07NewsVerificationEngine: Emp008EngineDescriptor<NewsVerificationInput, NewsVerificationOutput> = {
  engineId: 'E07_NEWS_VERIFICATION',
  engineNumber: 7,
  layer: 'L03_NEWS_VERIFICATION',
  engineName: '07. News Verification Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Executes 10-step news verification procedure; forbids treating headline-only or single wire echo as VERIFIED.',
  inputSchema: { headlineOnly: 'boolean', originalSourceRetrieved: 'boolean', publicationTimestampValid: 'boolean', fullContextChecked: 'boolean', independentConfirmationSources: 'string[]', conflictingReportsDetected: 'boolean' },
  validationRules: ['Headline alone => INSUFFICIENT EVIDENCE + UNCONFIRMED', 'Wire echo repeating original wire does not count as independent confirmation'],
  outputSchema: { verificationStatus: 'NewsVerificationStatus', sourceConfidence: 'SourceConfidenceClass', genuineIndependentCount: 'number', completedProcedureSteps: 'string[]', failureReasons: 'string[]' },
  errorStates: ['ERR_INVALID_VERIFICATION_INPUT'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'AUDITOR_READ_ONLY', 'SYSTEM_ADMIN'],
  testCoverage: ['T05', 'T06', 'T13', 'T21'],
  dependencies: ['E06_NEWS_IDENTITY', 'E09_CONFLICTING_REPORT'],
  validateInput(input) {
    if (!Array.isArray(input.independentConfirmationSources)) {
      return [{ code: 'ERR_INVALID_VERIFICATION_INPUT', field: 'independentConfirmationSources', message: 'Array required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const echoes = new Set((input.wireOriginEchoes || []).map((x) => x.trim().toLowerCase()));
    const genuine = Array.from(
      new Set(
        input.independentConfirmationSources
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && !echoes.has(s.toLowerCase()))
      )
    );

    const steps: string[] = [];
    const failures: string[] = [];
    if (input.originalSourceRetrieved) steps.push('1-3: Original issuer & statement retrieved');
    else failures.push('Original official statement missing');

    if (input.publicationTimestampValid) steps.push('4: Publication timestamp validated');
    else failures.push('Publication timestamp invalid or unverified');

    if (input.fullContextChecked && !input.headlineOnly) steps.push('5: Full release context checked');
    else failures.push('Headline-only input insufficient for institutional confirmation');

    if (genuine.length > 0) steps.push(`6: Independent confirmation verified (${genuine.join(', ')})`);
    if (input.conflictingReportsDetected) failures.push('7: Conflicting reports unresolved');
    if (input.correctedFromPrior) steps.push('8: Correction version logged');
    steps.push('9-10: Verification status assigned & evidence preserved');

    if (input.cancelled) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'CANCELLED',
        sourceConfidence: input.originalSourceRetrieved ? 'HIGH' : 'MEDIUM',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }
    if (input.delayed) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'DELAYED',
        sourceConfidence: input.originalSourceRetrieved ? 'MEDIUM' : 'LOW',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }
    if (input.correctedFromPrior && !input.conflictingReportsDetected) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'CORRECTED',
        sourceConfidence: input.originalSourceRetrieved && genuine.length > 0 ? 'HIGH' : 'MEDIUM',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }
    if (input.headlineOnly || !input.publicationTimestampValid) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'UNCONFIRMED',
        sourceConfidence: 'INSUFFICIENT EVIDENCE',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }
    if (input.conflictingReportsDetected) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'REPORTED',
        sourceConfidence: 'LOW',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }
    if (input.isOfficialScheduledNotice && input.originalSourceRetrieved) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'OFFICIAL SCHEDULED',
        sourceConfidence: 'HIGH',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }
    if (input.originalSourceRetrieved && input.fullContextChecked && genuine.length >= 1) {
      return buildEmp008Result(this, 'EXECUTED', {
        verificationStatus: 'VERIFIED',
        sourceConfidence: 'HIGH',
        genuineIndependentCount: genuine.length,
        completedProcedureSteps: steps,
        failureReasons: failures,
      });
    }

    return buildEmp008Result(this, 'EXECUTED', {
      verificationStatus: input.fullContextChecked ? 'REPORTED' : 'UNCONFIRMED',
      sourceConfidence: input.fullContextChecked ? 'MEDIUM' : 'LOW',
      genuineIndependentCount: genuine.length,
      completedProcedureSteps: steps,
      failureReasons: failures,
    });
  },
};

// ENGINE 08: Duplicate Detection Engine
export interface DuplicateDetectionInput {
  candidateCanonicalEventId: string;
  candidateHeadline: string;
  candidateHash: string;
  existingItems: Array<{ newsId: string; canonicalEventId: string; headline: string; contentHash: string }>;
}
export interface DuplicateDetectionOutput {
  isDuplicate: boolean;
  matchType: 'EXACT_HASH' | 'NEAR_TOKEN_SIMILARITY' | 'NONE';
  matchedNewsId: string | null;
  jaccardSimilarity: number;
}

export const E08DuplicateDetectionEngine: Emp008EngineDescriptor<DuplicateDetectionInput, DuplicateDetectionOutput> = {
  engineId: 'E08_DUPLICATE_DETECTION',
  engineNumber: 8,
  layer: 'L03_NEWS_VERIFICATION',
  engineName: '08. Duplicate Detection Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Detects exact SHA-256 duplicates and syndicated wire paraphrases within the same canonical event.',
  inputSchema: { candidateCanonicalEventId: 'string', candidateHeadline: 'string', candidateHash: 'string', existingItems: 'Array' },
  validationRules: ['Must check exact hash before token Jaccard similarity'],
  outputSchema: { isDuplicate: 'boolean', matchType: 'string', matchedNewsId: 'string|null', jaccardSimilarity: 'number' },
  errorStates: ['ERR_INVALID_DUPLICATE_CHECK'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'SERVICE_ACCOUNT'],
  testCoverage: ['T03'],
  dependencies: ['E06_NEWS_IDENTITY'],
  validateInput(input) {
    if (!input.candidateCanonicalEventId || !input.candidateHeadline || !Array.isArray(input.existingItems)) {
      return [{ code: 'ERR_INVALID_DUPLICATE_CHECK', field: 'existingItems', message: 'Valid candidate & existingItems required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const exact = input.existingItems.find((e) => e.contentHash === input.candidateHash);
    if (exact) {
      return buildEmp008Result(this, 'EXECUTED', {
        isDuplicate: true,
        matchType: 'EXACT_HASH',
        matchedNewsId: exact.newsId,
        jaccardSimilarity: 1,
      });
    }

    const tokenize = (s: string) =>
      new Set(
        s
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length > 2)
      );
    const candTokens = tokenize(input.candidateHeadline);
    let bestScore = 0;
    let bestId: string | null = null;
    for (const item of input.existingItems.filter((x) => x.canonicalEventId === input.candidateCanonicalEventId)) {
      const t = tokenize(item.headline);
      const inter = [...candTokens].filter((x) => t.has(x)).length;
      const union = new Set([...candTokens, ...t]).size;
      const j = union === 0 ? 0 : inter / union;
      if (j > bestScore) {
        bestScore = j;
        bestId = item.newsId;
      }
    }
    const isNear = bestScore >= 0.72;
    return buildEmp008Result(this, 'EXECUTED', {
      isDuplicate: isNear,
      matchType: isNear ? 'NEAR_TOKEN_SIMILARITY' : 'NONE',
      matchedNewsId: isNear ? bestId : null,
      jaccardSimilarity: Number(bestScore.toFixed(4)),
    });
  },
};

// ENGINE 09: Conflicting Report Engine
export interface ConflictingReportInput {
  canonicalEventId: string;
  primaryReport: { newsId: string; sourceId: string; claimedValue: string; timestampIso: string; isOriginalIssuer: boolean };
  secondaryReport: { newsId: string; sourceId: string; claimedValue: string; timestampIso: string; isOriginalIssuer: boolean };
}
export interface ConflictingReportOutput {
  conflictDetected: boolean;
  resolutionStatus: 'RESOLVED_BY_OFFICIAL_ISSUER' | 'UNRESOLVED_ESCALATED' | 'NO_CONFLICT';
  preferredNewsId: string | null;
  escalationRequired: boolean;
  preservedRecordsCount: number;
}

export const E09ConflictingReportEngine: Emp008EngineDescriptor<ConflictingReportInput, ConflictingReportOutput> = {
  engineId: 'E09_CONFLICTING_REPORT',
  engineNumber: 9,
  layer: 'L03_NEWS_VERIFICATION',
  engineName: '09. Conflicting Report Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Detects conflicting claims, preserves all competing records without deletion, and escalates non-official conflicts.',
  inputSchema: { canonicalEventId: 'string', primaryReport: 'object', secondaryReport: 'object' },
  validationRules: ['Must never delete conflicting report records', 'Only official issuer breaks tie; otherwise UNRESOLVED_ESCALATED'],
  outputSchema: { conflictDetected: 'boolean', resolutionStatus: 'string', preferredNewsId: 'string|null', escalationRequired: 'boolean', preservedRecordsCount: 'number' },
  errorStates: ['ERR_INVALID_CONFLICT_INPUT'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'AUDITOR_READ_ONLY'],
  testCoverage: ['T04'],
  dependencies: ['E07_NEWS_VERIFICATION'],
  validateInput(input) {
    if (!input.canonicalEventId || !input.primaryReport?.newsId || !input.secondaryReport?.newsId) {
      return [{ code: 'ERR_INVALID_CONFLICT_INPUT', field: 'primaryReport', message: 'Both reports required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const diff = input.primaryReport.claimedValue.trim() !== input.secondaryReport.claimedValue.trim();
    if (!diff) {
      return buildEmp008Result(this, 'EXECUTED', {
        conflictDetected: false,
        resolutionStatus: 'NO_CONFLICT',
        preferredNewsId: input.primaryReport.newsId,
        escalationRequired: false,
        preservedRecordsCount: 2,
      });
    }

    if (input.primaryReport.isOriginalIssuer && !input.secondaryReport.isOriginalIssuer) {
      return buildEmp008Result(this, 'EXECUTED', {
        conflictDetected: true,
        resolutionStatus: 'RESOLVED_BY_OFFICIAL_ISSUER',
        preferredNewsId: input.primaryReport.newsId,
        escalationRequired: false,
        preservedRecordsCount: 2,
      });
    }
    if (input.secondaryReport.isOriginalIssuer && !input.primaryReport.isOriginalIssuer) {
      return buildEmp008Result(this, 'EXECUTED', {
        conflictDetected: true,
        resolutionStatus: 'RESOLVED_BY_OFFICIAL_ISSUER',
        preferredNewsId: input.secondaryReport.newsId,
        escalationRequired: false,
        preservedRecordsCount: 2,
      });
    }

    return buildEmp008Result(this, 'EXECUTED', {
      conflictDetected: true,
      resolutionStatus: 'UNRESOLVED_ESCALATED',
      preferredNewsId: null,
      escalationRequired: true,
      preservedRecordsCount: 2,
    });
  },
};
