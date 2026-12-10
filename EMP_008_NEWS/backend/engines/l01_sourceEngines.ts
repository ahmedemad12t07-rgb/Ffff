/**
 * EMP-008 LAYER 01 – SOURCE INTELLIGENCE & CONNECTIVITY
 * Engines 01 (Source Registry), 02 (Source Connectivity), 03 (Data Acquisition)
 */
import { db, EMP008_MODEL_VERSION } from '../db.ts';
import type { Emp008EngineDescriptor, SourceConnectionStatus, SourceRegistryEntry } from '../types.ts';
import { buildEmp008Result, validateExternalSourceUrl } from './engineHelpers.ts';

// ENGINE 01: Source Registry Engine
export interface SourceRegistryInput {
  action: 'LIST' | 'UPSERT_METADATA';
  source?: Partial<SourceRegistryEntry> & { providerId: string };
}
export interface SourceRegistryOutput {
  totalSources: number;
  connectedCount: number;
  sources: Array<Record<string, unknown>>;
}

export const E01SourceRegistryEngine: Emp008EngineDescriptor<SourceRegistryInput, SourceRegistryOutput> = {
  engineId: 'E01_SOURCE_REGISTRY',
  engineNumber: 1,
  layer: 'L01_SOURCE_INTELLIGENCE',
  engineName: '01. Source Registry Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Maintains complete 22-field evidence-based inventory of all official economic, news, and market data sources.',
  inputSchema: { action: 'LIST|UPSERT_METADATA', source: 'SourceRegistryEntry?' },
  validationRules: ['Must never auto-upgrade connectionStatus to CONNECTED without executed verification proof'],
  outputSchema: { totalSources: 'number', connectedCount: 'number', sources: 'Array' },
  errorStates: ['ERR_INVALID_SOURCE_ID', 'ERR_FORBIDDEN_UNVERIFIED_CONNECTED_CLAIM'],
  requiredPermissions: ['SYSTEM_ADMIN', 'EMPLOYEE_OPERATOR', 'AUDITOR_READ_ONLY', 'MANAGER_READER'],
  testCoverage: ['T01', 'T31'],
  dependencies: ['emp008_news_sources'],
  validateInput(input) {
    if (input.action === 'UPSERT_METADATA') {
      if (!input.source?.providerId || !/^[a-zA-Z0-9_]{2,40}$/.test(input.source.providerId)) {
        return [{ code: 'ERR_INVALID_SOURCE_ID', field: 'source.providerId', message: 'Valid providerId required.', severity: 'ERROR' }];
      }
      if (input.source.connectionStatus === 'CONNECTED' && !input.source.evidenceReference) {
        return [{ code: 'ERR_FORBIDDEN_UNVERIFIED_CONNECTED_CLAIM', field: 'connectionStatus', message: 'CONNECTED state requires executed evidenceReference.', severity: 'ERROR' }];
      }
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);
    if (input.action === 'UPSERT_METADATA' && input.source) {
      const s = input.source;
      db.prepare(
        `UPDATE emp008_news_sources SET
          provider_name = COALESCE(?, provider_name),
          rate_limits = COALESCE(?, rate_limits),
          updated_at = ?
         WHERE provider_id = ?`
      ).run(s.providerName ?? null, s.rateLimits ?? null, new Date().toISOString(), s.providerId);
    }
    const rows = db.prepare(`SELECT * FROM emp008_news_sources ORDER BY provider_id ASC`).all() as Array<Record<string, unknown>>;
    return buildEmp008Result(this, 'EXECUTED', {
      totalSources: rows.length,
      connectedCount: rows.filter((r) => r.connection_status === 'CONNECTED').length,
      sources: rows,
    });
  },
};

// ENGINE 02: Source Connectivity Engine (Deterministic Pre-Flight Gate & Status Verification)
export interface SourceConnectivityInput {
  providerId: string;
  targetUrl: string;
  offlineBuildMode: boolean;
  httpStatus?: number | null;
  schemaValid?: boolean;
  isHomepageOnly?: boolean;
  licenseRestricted?: boolean;
}
export interface SourceConnectivityOutput {
  providerId: string;
  ssrfAllowed: boolean;
  evaluatedStatus: SourceConnectionStatus;
  homepageInsufficient: boolean;
  reason: string;
}

export const E02SourceConnectivityEngine: Emp008EngineDescriptor<SourceConnectivityInput, SourceConnectivityOutput> = {
  engineId: 'E02_SOURCE_CONNECTIVITY',
  engineNumber: 2,
  layer: 'L01_SOURCE_INTELLIGENCE',
  engineName: '02. Source Connectivity Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Enforces SSRF allowlisting and strict connectivity evidence rules (homepage 200 != API CONNECTED).',
  inputSchema: { providerId: 'string', targetUrl: 'string', offlineBuildMode: 'boolean', httpStatus: 'number?', schemaValid: 'boolean?', isHomepageOnly: 'boolean?' },
  validationRules: ['Blocks SSRF private/loopback URLs', 'CONNECTED requires HTTP 2xx + schemaValid=true + !isHomepageOnly'],
  outputSchema: { providerId: 'string', ssrfAllowed: 'boolean', evaluatedStatus: 'SourceConnectionStatus', homepageInsufficient: 'boolean', reason: 'string' },
  errorStates: ['ERR_SSRF_BLOCKED_PRIVATE_HOST', 'ERR_SSRF_HOST_NOT_ALLOWLISTED', 'ERR_OFFLINE_BUILD_MODE_ACTIVE'],
  requiredPermissions: ['SYSTEM_ADMIN', 'EMPLOYEE_OPERATOR'],
  testCoverage: ['T01', 'T33'],
  dependencies: ['E01_SOURCE_REGISTRY'],
  validateInput(input) {
    if (!input.providerId || !input.targetUrl) {
      return [{ code: 'ERR_MISSING_PROVIDER_URL', field: 'targetUrl', message: 'providerId and targetUrl required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const urlCheck = validateExternalSourceUrl(input.targetUrl);
    if (!urlCheck.allowed) {
      return buildEmp008Result(
        this,
        'BLOCKED',
        null,
        [{ code: 'ERR_SSRF_GUARD', field: 'targetUrl', message: urlCheck.reason, severity: 'ERROR' }]
      );
    }

    if (input.licenseRestricted) {
      return buildEmp008Result(this, 'EXECUTED', {
        providerId: input.providerId,
        ssrfAllowed: true,
        evaluatedStatus: 'LICENSE_RESTRICTED',
        homepageInsufficient: false,
        reason: 'Source requires commercial license agreement.',
      });
    }

    if (input.offlineBuildMode) {
      return buildEmp008Result(
        this,
        'EXECUTED',
        {
          providerId: input.providerId,
          ssrfAllowed: true,
          evaluatedStatus: 'ACCESS_PENDING',
          homepageInsufficient: false,
          reason: 'OFFLINE_BUILD_MODE=true: External network probes paused cleanly without faking CONNECTED.',
        },
        [],
        ['External calls suppressed while OFFLINE_BUILD_MODE is enabled.']
      );
    }

    if (input.isHomepageOnly) {
      return buildEmp008Result(this, 'EXECUTED', {
        providerId: input.providerId,
        ssrfAllowed: true,
        evaluatedStatus: 'PUBLIC_WEB_VERIFIED',
        homepageInsufficient: true,
        reason: 'Public homepage reachable, which does NOT constitute structured API connectivity.',
      });
    }

    if (input.httpStatus !== undefined && input.httpStatus !== null) {
      if (input.httpStatus >= 200 && input.httpStatus < 300 && input.schemaValid) {
        return buildEmp008Result(this, 'EXECUTED', {
          providerId: input.providerId,
          ssrfAllowed: true,
          evaluatedStatus: 'CONNECTED',
          homepageInsufficient: false,
          reason: `HTTP ${input.httpStatus} verified with valid schema.`,
        });
      }
      return buildEmp008Result(this, 'EXECUTED', {
        providerId: input.providerId,
        ssrfAllowed: true,
        evaluatedStatus: input.httpStatus >= 500 || input.httpStatus === 429 ? 'DEGRADED' : 'DISCONNECTED',
        homepageInsufficient: false,
        reason: `HTTP ${input.httpStatus} or invalid schema prevented CONNECTED promotion.`,
      });
    }

    return buildEmp008Result(this, 'EXECUTED', {
      providerId: input.providerId,
      ssrfAllowed: true,
      evaluatedStatus: 'API_DOCUMENTED',
      homepageInsufficient: false,
      reason: 'Awaiting live network probe execution.',
    });
  },
};

// ENGINE 03: Data Acquisition Engine (Rate Limit, Exponential Backoff Plan & Failure Recovery Routing)
export interface DataAcquisitionInput {
  providerId: string;
  requestsInLastMinute: number;
  maxRequestsPerMinute: number;
  failedAttemptCount: number;
  maxRetries?: number;
  fallbackProviderId?: string | null;
}
export interface DataAcquisitionOutput {
  allowed: boolean;
  rateLimited: boolean;
  nextBackoffMs: number;
  shouldEscalateToFallback: boolean;
  fallbackProviderId: string | null;
  silentSubstitutionProhibited: boolean;
}

export const E03DataAcquisitionEngine: Emp008EngineDescriptor<DataAcquisitionInput, DataAcquisitionOutput> = {
  engineId: 'E03_DATA_ACQUISITION',
  engineNumber: 3,
  layer: 'L01_SOURCE_INTELLIGENCE',
  engineName: '03. Data Acquisition Engine',
  version: EMP008_MODEL_VERSION,
  description: 'Manages rate-limit enforcement, exponential backoff scheduling, and explicit-provenance fallback selection.',
  inputSchema: { providerId: 'string', requestsInLastMinute: 'number', maxRequestsPerMinute: 'number', failedAttemptCount: 'number', maxRetries: 'number?', fallbackProviderId: 'string?' },
  validationRules: ['maxRequestsPerMinute > 0', 'Never permits silent substitution between providers'],
  outputSchema: { allowed: 'boolean', rateLimited: 'boolean', nextBackoffMs: 'number', shouldEscalateToFallback: 'boolean', fallbackProviderId: 'string|null', silentSubstitutionProhibited: 'boolean' },
  errorStates: ['ERR_RATE_LIMIT_EXCEEDED', 'ERR_INVALID_QUOTA_PARAM'],
  requiredPermissions: ['EMPLOYEE_OPERATOR', 'SERVICE_ACCOUNT', 'SYSTEM_ADMIN'],
  testCoverage: ['T01', 'T33', 'T34'],
  dependencies: ['E02_SOURCE_CONNECTIVITY'],
  validateInput(input) {
    if (!input.providerId || input.maxRequestsPerMinute <= 0 || input.requestsInLastMinute < 0 || input.failedAttemptCount < 0) {
      return [{ code: 'ERR_INVALID_QUOTA_PARAM', field: 'maxRequestsPerMinute', message: 'Valid quota counters required.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEmp008Result(this, 'REJECTED', null, issues);

    const rateLimited = input.requestsInLastMinute >= input.maxRequestsPerMinute;
    const maxRetries = input.maxRetries ?? 3;
    const shouldEscalateToFallback = input.failedAttemptCount >= maxRetries;
    const nextBackoffMs = input.failedAttemptCount === 0 ? 0 : Math.min(30_000, 500 * Math.pow(2, input.failedAttemptCount - 1));

    if (rateLimited) {
      return buildEmp008Result(
        this,
        'BLOCKED',
        {
          allowed: false,
          rateLimited: true,
          nextBackoffMs: 60_000,
          shouldEscalateToFallback: Boolean(input.fallbackProviderId),
          fallbackProviderId: input.fallbackProviderId ?? null,
          silentSubstitutionProhibited: true,
        },
        [{ code: 'ERR_RATE_LIMIT_EXCEEDED', field: 'requestsInLastMinute', message: `Provider ${input.providerId} rate limit reached (${input.requestsInLastMinute}/${input.maxRequestsPerMinute} rpm).`, severity: 'ERROR' }]
      );
    }

    return buildEmp008Result(this, 'EXECUTED', {
      allowed: true,
      rateLimited: false,
      nextBackoffMs,
      shouldEscalateToFallback,
      fallbackProviderId: shouldEscalateToFallback ? (input.fallbackProviderId ?? null) : null,
      silentSubstitutionProhibited: true,
    });
  },
};
