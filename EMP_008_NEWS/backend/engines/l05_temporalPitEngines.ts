/**
 * EMP-008 LAYER 05 – POINT-IN-TIME & TEMPORAL INTEGRITY
 * Engines 14 (Temporal Integrity), 15 (Point-in-Time Reconstruction), 16 (Timezone & DST Engine)
 */
import { EMP008_MODEL_VERSION } from '../db.ts';
import type {
  Emp008EngineDescriptor,
  PointInTimeStatus,
  TemporalEnvelope,
} from '../types.ts';
import { buildEmp008Result, convertIanaLocalToUtc } from './engineHelpers.ts';

// ENGINE 14: Temporal Integrity Engine (10-Timestamp Bitemporal Enforcement)
export interface TemporalIntegrityInput {
  envelope: TemporalEnvelope;
  nowIso: string;
  allowFutureScheduled?: boolean;
}
export interface TemporalIntegrityOutput {
  valid: boolean;
  pitStatus: PointInTimeStatus;
  violations: string[];
  bitemporalSpanMs: number | null;
}

export const E14TemporalIntegrityEngine: Emp008EngineDescriptor<TemporalIntegrityInput, TemporalIntegrityOutput> = {
  engineId: 'E14_TEMPORAL_INTEGRITY',
  engineNumber: 14,
  layer: 'L05_POINT_IN_TIME',
  engineName: '14. Temporal Integrity Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Enforces strict bitemporal ordering across scheduledAt, eventAt, publishedAt, retrievedAt, verifiedAt, availableAt, and systemRecordedAt.',
  inputSchema: { envelope: 'TemporalEnvelope (10 fields)', nowIso: 'ISO', allowFutureScheduled: 'boolean?' },
  validationRules: [
    'Rejects future publishedAt > nowIso (beyond 30s clock skew tolerance)',
    'availableAt >= publishedAt and retrievedAt >= publishedAt',
    'revisionAvailableAt >= availableAt when present',
  ],
  outputSchema: { valid: 'boolean', pitStatus: 'PointInTimeStatus', violations: 'string[]', bitemporalSpanMs: 'number|null' },
  errorStates: ['ERR_FUTURE_PUBLICATION_TIMESTAMP', 'ERR_TEMPORAL_ORDER_VIOLATION', 'ERR_MISSING_AVAILABLE_AT'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'AUDITOR_READ_ONLY', 'SYSTEM_ADMIN'],
  testCoverage: ['T05', 'T06', 'T07'],
  dependencies: ['E16_TIMEZONE'],
  validateInput(input) {
    if (!input.envelope || !Number.isFinite(Date.parse(input.nowIso))) {
      return [{ code: 'ERR_INVALID_TEMPORAL_ENVELOPE', field: 'nowIso', message: 'Valid envelope and nowIso required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const e = input.envelope;
    const nowMs = Date.parse(input.nowIso);
    const violations: string[] = [];

    const parseOpt = (v: string | null, label: string): number | null => {
      if (!v) return null;
      const ms = Date.parse(v);
      if (!Number.isFinite(ms)) {
        violations.push(`Malformed timestamp in ${label}`);
        return null;
      }
      return ms;
    };

    const schedMs = parseOpt(e.scheduledAt, 'scheduledAt');
    const eventMs = parseOpt(e.eventAt, 'eventAt');
    const pubMs = parseOpt(e.publishedAt, 'publishedAt');
    const retMs = parseOpt(e.retrievedAt, 'retrievedAt');
    const verMs = parseOpt(e.verifiedAt, 'verifiedAt');
    const availMs = parseOpt(e.availableAt, 'availableAt');
    const revAvailMs = parseOpt(e.revisionAvailableAt, 'revisionAvailableAt');
    const sysMs = parseOpt(e.systemRecordedAt, 'systemRecordedAt');

    if (pubMs !== null && pubMs > nowMs + 30_000) {
      violations.push('publishedAt is strictly in the future relative to nowIso');
    }
    if (availMs === null && pubMs !== null) {
      violations.push('availableAt missing for published record');
    }
    if (pubMs !== null && retMs !== null && retMs < pubMs - 5_000) {
      violations.push('retrievedAt precedes publishedAt');
    }
    if (pubMs !== null && availMs !== null && availMs < pubMs) {
      violations.push('availableAt precedes publishedAt');
    }
    if (availMs !== null && revAvailMs !== null && revAvailMs < availMs) {
      violations.push('revisionAvailableAt precedes original availableAt');
    }
    if (verMs !== null && retMs !== null && verMs < retMs - 5_000) {
      violations.push('verifiedAt precedes retrievedAt');
    }
    if (schedMs !== null && eventMs !== null && !input.allowFutureScheduled && eventMs < schedMs - 7 * 86_400_000) {
      violations.push('eventAt is anomalously earlier than scheduledAt');
    }
    if (!e.publisherTimezone || e.publisherTimezone.toUpperCase() === 'UNKNOWN') {
      violations.push('publisherTimezone is UNKNOWN');
    }

    let pitStatus: PointInTimeStatus = 'COMPLETE';
    if (violations.some((v) => v.includes('future') || v.includes('precedes') || v.includes('Malformed'))) {
      pitStatus = 'UNVERIFIABLE';
    } else if (violations.length > 0) {
      pitStatus = 'POINT_IN_TIME_INCOMPLETE';
    } else if (sysMs === null || schedMs === null) {
      pitStatus = 'PARTIAL';
    }

    const span = pubMs !== null && availMs !== null ? Math.max(0, availMs - pubMs) : null;
    if (pitStatus === 'UNVERIFIABLE') {
      return buildEmp008Result(
        this,
        'REJECTED',
        null,
        violations.map((v) => ({ code: 'ERR_TEMPORAL_INTEGRITY', field: 'envelope', message: v, severity: 'ERROR' }))
      );
    }

    return buildEmp008Result(this, 'EXECUTED', {
      valid: violations.length === 0,
      pitStatus,
      violations,
      bitemporalSpanMs: span,
    });
  },
};

// ENGINE 15: Point-in-Time Reconstruction Engine (Exact asOf(ts) Historical World State)
export interface PitRecordCandidate {
  recordId: string;
  canonicalEventId: string;
  recordType: 'FIRST_PRINT' | 'REVISION' | 'CONSENSUS' | 'NEWS' | 'CALENDAR';
  availableAt: string;
  payload: Record<string, unknown>;
}
export interface PointInTimeQueryInput {
  asOfIso: string;
  canonicalEventId?: string;
  candidates: PitRecordCandidate[];
}
export interface PointInTimeQueryOutput {
  asOfIso: string;
  pitStatus: PointInTimeStatus;
  includedCount: number;
  excludedFutureCount: number;
  excludedRecordIds: string[];
  reconstructedFirstPrints: PitRecordCandidate[];
  reconstructedRevisions: PitRecordCandidate[];
  reconstructedConsensus: PitRecordCandidate[];
  reconstructedNews: PitRecordCandidate[];
}

export const E15PointInTimeReconstructionEngine: Emp008EngineDescriptor<PointInTimeQueryInput, PointInTimeQueryOutput> = {
  engineId: 'E15_POINT_IN_TIME_RECONSTRUCTION',
  engineNumber: 15,
  layer: 'L05_POINT_IN_TIME',
  engineName: '15. Point-in-Time Reconstruction Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Reconstructs exact historical information state available_at <= asOfIso, strictly filtering future revisions and post-cutoff leaks.',
  inputSchema: { asOfIso: 'ISO', canonicalEventId: 'string?', candidates: 'PitRecordCandidate[]' },
  validationRules: ['Strictly enforces availableAt <= asOfIso', 'Never merges revised prints into pre-revision views'],
  outputSchema: { pitStatus: 'PointInTimeStatus', includedCount: 'number', excludedFutureCount: 'number', reconstructedFirstPrints: 'Array', reconstructedRevisions: 'Array' },
  errorStates: ['ERR_INVALID_ASOF_TS'],
  requiredPermissions: ['RESEARCHER', 'EMPLOYEE_OPERATOR', 'AUDITOR_READ_ONLY', 'MANAGER_READER'],
  testCoverage: ['T26', 'T27'],
  dependencies: ['E14_TEMPORAL_INTEGRITY'],
  validateInput(input) {
    if (!Number.isFinite(Date.parse(input.asOfIso)) || !Array.isArray(input.candidates)) {
      return [{ code: 'ERR_INVALID_ASOF_TS', field: 'asOfIso', message: 'Valid asOfIso and candidates array required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const cutoffMs = Date.parse(input.asOfIso);
    const scoped = input.canonicalEventId
      ? input.candidates.filter((c) => c.canonicalEventId === input.canonicalEventId)
      : input.candidates;

    const included: PitRecordCandidate[] = [];
    const excludedIds: string[] = [];
    let hasMalformed = false;

    for (const cand of scoped) {
      const avMs = Date.parse(cand.availableAt);
      if (!Number.isFinite(avMs)) {
        hasMalformed = true;
        excludedIds.push(cand.recordId);
        continue;
      }
      if (avMs <= cutoffMs) {
        included.push(cand);
      } else {
        excludedIds.push(cand.recordId);
      }
    }

    const firstPrints = included.filter((c) => c.recordType === 'FIRST_PRINT');
    const revisions = included.filter((c) => c.recordType === 'REVISION');
    const consensus = included.filter((c) => c.recordType === 'CONSENSUS');
    const news = included.filter((c) => c.recordType === 'NEWS');

    let pitStatus: PointInTimeStatus = 'COMPLETE';
    if (hasMalformed) pitStatus = 'POINT_IN_TIME_INCOMPLETE';
    else if (included.length === 0) pitStatus = 'POINT_IN_TIME_INCOMPLETE';
    else if (firstPrints.length === 0 && consensus.length === 0 && news.length === 0) pitStatus = 'PARTIAL';

    return buildEmp008Result(this, 'EXECUTED', {
      asOfIso: input.asOfIso,
      pitStatus,
      includedCount: included.length,
      excludedFutureCount: excludedIds.length,
      excludedRecordIds: excludedIds,
      reconstructedFirstPrints: firstPrints,
      reconstructedRevisions: revisions,
      reconstructedConsensus: consensus,
      reconstructedNews: news,
    });
  },
};

// ENGINE 16: Timezone & DST Engine
export interface TimezoneEngineInput {
  localTimestamp: string;
  ianaTimezone: string;
}
export interface TimezoneEngineOutput {
  valid: boolean;
  utcIso: string | null;
  originalTimezone: string;
  utcOffsetMinutes: number | null;
  dstActive: boolean | null;
  anomaly: 'NONE' | 'UNKNOWN_TIMEZONE' | 'INVALID_TIMESTAMP' | 'NON_EXISTENT_DST_GAP' | 'AMBIGUOUS_DST_OVERLAP';
}

export const E16TimezoneEngine: Emp008EngineDescriptor<TimezoneEngineInput, TimezoneEngineOutput> = {
  engineId: 'E16_TIMEZONE',
  engineNumber: 16,
  layer: 'L05_POINT_IN_TIME',
  engineName: '16. Timezone & DST Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Converts publisher local times (e.g. America/New_York EST/EDT) to canonical UTC ISO while preserving original timezone & catching DST gaps/overlaps.',
  inputSchema: { localTimestamp: 'YYYY-MM-DD HH:mm:ss', ianaTimezone: 'IANA TZ' },
  validationRules: ['Must reject UNKNOWN timezones cleanly', 'Must detect DST spring-forward non-existent hours and fall-back overlaps'],
  outputSchema: { valid: 'boolean', utcIso: 'ISO|null', originalTimezone: 'string', utcOffsetMinutes: 'number|null', dstActive: 'boolean|null', anomaly: 'string' },
  errorStates: ['ERR_UNKNOWN_TIMEZONE', 'ERR_NON_EXISTENT_DST_GAP'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'RESEARCHER', 'SERVICE_ACCOUNT'],
  testCoverage: ['T08', 'T09'],
  dependencies: [],
  validateInput(input) {
    if (!input.localTimestamp?.trim()) {
      return [{ code: 'ERR_MISSING_LOCAL_TS', field: 'localTimestamp', message: 'localTimestamp required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const res = convertIanaLocalToUtc(input.localTimestamp, input.ianaTimezone);
    if (!res.valid) {
      return buildEmp008Result(
        this,
        'REJECTED',
        null,
        [{ code: `ERR_${res.anomaly}`, field: 'ianaTimezone', message: `Timezone conversion failed: ${res.anomaly}`, severity: 'ERROR' }]
      );
    }

    return buildEmp008Result(this, 'EXECUTED', {
      valid: res.valid,
      utcIso: res.utcIso,
      originalTimezone: input.ianaTimezone,
      utcOffsetMinutes: res.utcOffsetMinutes,
      dstActive: res.dstActive,
      anomaly: res.anomaly,
    });
  },
};
