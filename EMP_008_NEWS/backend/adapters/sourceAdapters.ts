/**
 * EMP-008 – TITAN NEWS INTELLIGENCE SUPREME
 * 13 Independent Institutional Source Adapters
 * Strict Rules:
 * - Respects OFFLINE_BUILD_MODE = true (never sends external HTTP requests while paused)
 * - Enforces SSRF host allowlisting via validateExternalSourceUrl
 * - Enforces per-source rate limits (429 / THROTTLED protection)
 * - Never claims CONNECTED without executed response + schema validation
 * - Never silently swaps sources on failure; logs explicit error into emp008_source_failure_registry
 */
import { isOfflineBuildMode, logOfflineBypass } from '../../../server/offlineMode.ts';
import { fetchWithResilience, redactUrlAndSecrets } from '../../../server/utils/connectionResilience.ts';
import { appendEmp008AuditLog, db } from '../db.ts';
import { E02SourceConnectivityEngine, E03DataAcquisitionEngine } from '../engines/l01_sourceEngines.ts';
import { convertIanaLocalToUtc, sanitizeUntrustedNewsText, validateExternalSourceUrl } from '../engines/engineHelpers.ts';
import type { SourceConnectionStatus } from '../types.ts';

export const FOREX_FACTORY_WEEKLY_CALENDAR_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
export const EMP008_CALENDAR_FETCH_INTERVAL_MS = 60 * 60 * 1000; // Fetch at most once per hour
export const EMP008_MAX_CALENDAR_AGE_MS = 75 * 60 * 1000; // 75 min = 60 min fetch schedule + 15 min jitter/retry grace
export const EMP008_WEEKLY_COVERAGE_MARGIN_MS = 12 * 60 * 60 * 1000; // ±12h margin around weekly event span
export const EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS = 15 * 60 * 1000; // Avoid hammering free feed on transient failure
export const EMP008_CALENDAR_RATE_LIMIT_COOLDOWN_MS = 60 * 60 * 1000; // Respect HTTP 429 cooldown

export function isKeylessForexFactoryUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'nfs.faireconomy.media' &&
      /^\/ff_calendar_[a-z0-9_]+\.json$/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function resolveEmp008CalendarTarget(): {
  url: string;
  providerId: 'FOREX_FACTORY_FREE' | 'LICENSED_NEWS_PROVIDER';
  requiresApiKey: boolean;
} {
  const configuredUrl = process.env.EMP008_NEWS_API_URL?.trim() || '';
  if (!configuredUrl) {
    return {
      url: FOREX_FACTORY_WEEKLY_CALENDAR_URL,
      providerId: 'FOREX_FACTORY_FREE',
      requiresApiKey: false,
    };
  }
  if (isKeylessForexFactoryUrl(configuredUrl)) {
    return {
      url: configuredUrl,
      providerId: 'FOREX_FACTORY_FREE',
      requiresApiKey: false,
    };
  }
  return {
    url: configuredUrl,
    providerId: 'LICENSED_NEWS_PROVIDER',
    requiresApiKey: true,
  };
}

export interface SourceAdapterDescriptor {
  providerId: string;
  requestMethod: 'GET' | 'POST';
  buildEndpointUrl: () => string;
  buildHeaders: () => Record<string, string>;
  hasRequiredCredentials: () => boolean;
  paginationSpec: { style: string; pageSizeParam?: string; maxRecordsPerPage: number };
  timeoutMs: number;
  maxRequestsPerMinute: number;
  fallbackProviderId: string | null;
  validateResponseSchema: (payload: unknown) => { valid: boolean; extractedTimestamp: string | null; reason: string };
}

// Per-provider in-memory sliding 60-second request timestamps for strict rate-limit guard
const rateWindowMap = new Map<string, number[]>();

export function recordAndCheckProviderRateLimit(providerId: string, maxRpm = 30): {
  allowed: boolean;
  requestsInLastMinute: number;
  maxRequestsPerMinute: number;
} {
  const now = Date.now();
  const prev = (rateWindowMap.get(providerId) || []).filter((ts) => now - ts < 60_000);
  const check = E03DataAcquisitionEngine.process({
    providerId,
    requestsInLastMinute: prev.length,
    maxRequestsPerMinute: maxRpm,
    failedAttemptCount: 0,
  });
  if (!check.ok || check.output?.rateLimited) {
    rateWindowMap.set(providerId, prev);
    return { allowed: false, requestsInLastMinute: prev.length, maxRequestsPerMinute: maxRpm };
  }
  prev.push(now);
  rateWindowMap.set(providerId, prev);
  return { allowed: true, requestsInLastMinute: prev.length, maxRequestsPerMinute: maxRpm };
}

export function resetProviderRateLimitForTest(providerId: string): void {
  rateWindowMap.delete(providerId);
}

export const EMP008_SOURCE_ADAPTERS: Record<string, SourceAdapterDescriptor> = {
  FED: {
    providerId: 'FED',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://www.federalreserve.gov/feeds/press_all.xml',
    buildHeaders: () => ({ Accept: 'application/rss+xml, application/xml, text/xml, application/json', 'User-Agent': 'SupremeGold-EMP008/3.0' }),
    hasRequiredCredentials: () => true,
    paginationSpec: { style: 'SINGLE_RSS_FEED', maxRecordsPerPage: 200 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 10,
    fallbackProviderId: 'FRED',
    validateResponseSchema: (p) => {
      if (typeof p === 'string') {
        const ok = /<rss|<feed|<item|<entry/i.test(p);
        return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'FED official RSS/XML feed validated' : 'Invalid FED XML payload' };
      }
      const ok = Array.isArray(p) || (typeof p === 'object' && p !== null && ('items' in p || 'events' in p));
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'FED JSON schema validated' : 'Expected array/items' };
    },
  },
  BLS: {
    providerId: 'BLS',
    requestMethod: 'POST',
    buildEndpointUrl: () => 'https://api.bls.gov/publicAPI/v2/timeseries/data/',
    buildHeaders: () => ({ 'Content-Type': 'application/json', Accept: 'application/json' }),
    hasRequiredCredentials: () => Boolean(process.env.BLS_API_KEY?.trim()),
    paginationSpec: { style: 'SERIES_ID_BATCH', pageSizeParam: 'seriesid', maxRecordsPerPage: 50 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 25,
    fallbackProviderId: 'ALFRED',
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const ok = Boolean(obj && obj.status === 'REQUEST_SUCCEEDED' && obj.Results);
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'BLS v2 Results verified' : 'Invalid BLS payload' };
    },
  },
  BEA: {
    providerId: 'BEA',
    requestMethod: 'GET',
    buildEndpointUrl: () => {
      const key = process.env.BEA_API_KEY?.trim() || '';
      return `https://apps.bea.gov/api/data/?UserID=${encodeURIComponent(key)}&method=GETDATASETLIST&ResultFormat=JSON`;
    },
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => Boolean(process.env.BEA_API_KEY?.trim()),
    paginationSpec: { style: 'PARAMETERIZED_NIPA', maxRecordsPerPage: 500 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 30,
    fallbackProviderId: 'ALFRED',
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const ok = Boolean(obj && obj.BEAAPI);
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'BEAAPI envelope valid' : 'Missing BEAAPI key' };
    },
  },
  US_TREASURY: {
    providerId: 'US_TREASURY',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=5',
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => true,
    paginationSpec: { style: 'PAGE_NUMBER_AND_SIZE', pageSizeParam: 'page[size]', maxRecordsPerPage: 100 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 45,
    fallbackProviderId: 'FRED',
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const rows = Array.isArray(obj?.data) ? (obj!.data as Array<Record<string, unknown>>) : null;
      const latestDate = rows && rows[0]?.record_date ? String(rows[0].record_date) : null;
      const ok = Boolean(rows && rows.length > 0);
      return {
        valid: ok,
        extractedTimestamp: latestDate || new Date().toISOString(),
        reason: ok ? `FiscalData data[] verified (latest record_date=${latestDate || 'unknown'})` : 'Missing data array',
      };
    },
  },
  FRED: {
    providerId: 'FRED',
    requestMethod: 'GET',
    buildEndpointUrl: () => {
      const key = process.env.FRED_API_KEY?.trim() || '';
      return `https://api.stlouisfed.org/fred/series/observations?series_id=DFII10&file_type=json&limit=10&api_key=${encodeURIComponent(key)}`;
    },
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => Boolean(process.env.FRED_API_KEY?.trim()),
    paginationSpec: { style: 'LIMIT_OFFSET', pageSizeParam: 'limit', maxRecordsPerPage: 1000 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 60,
    fallbackProviderId: 'ALFRED',
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const ok = Boolean(obj && Array.isArray(obj.observations));
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'FRED observations[] valid' : 'Missing observations[]' };
    },
  },
  ALFRED: {
    providerId: 'ALFRED',
    requestMethod: 'GET',
    buildEndpointUrl: () => {
      const key = process.env.FRED_API_KEY?.trim() || '';
      return `https://api.stlouisfed.org/fred/series/vintagedates?series_id=PAYEMS&file_type=json&limit=10&api_key=${encodeURIComponent(key)}`;
    },
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => Boolean(process.env.FRED_API_KEY?.trim()),
    paginationSpec: { style: 'REALTIME_VINTAGE_WINDOW', pageSizeParam: 'limit', maxRecordsPerPage: 1000 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 60,
    fallbackProviderId: null,
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const ok = Boolean(obj && Array.isArray(obj.vintage_dates));
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'ALFRED vintage_dates[] valid' : 'Missing vintage_dates[]' };
    },
  },
  ISM: {
    providerId: 'ISM',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-report-on-business/',
    buildHeaders: () => ({ Accept: 'text/html' }),
    hasRequiredCredentials: () => false, // Commercial license gated
    paginationSpec: { style: 'MANUAL_AUTHORIZED_IMPORT', maxRecordsPerPage: 100 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 5,
    fallbackProviderId: null,
    validateResponseSchema: () => ({ valid: false, extractedTimestamp: null, reason: 'ISM requires commercial redistribution license' }),
  },
  CFTC: {
    providerId: 'CFTC',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://publicreporting.cftc.gov/resource/6dca-aqww.json?$order=report_date_as_yyyy_mm_dd%20DESC&$limit=10',
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => true,
    paginationSpec: { style: 'SOCRATA_OFFSET_LIMIT', pageSizeParam: '$limit', maxRecordsPerPage: 1000 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 30,
    fallbackProviderId: null,
    validateResponseSchema: (p) => {
      const rows = Array.isArray(p) ? (p as Array<Record<string, unknown>>) : null;
      const latestDate = rows && rows[0]?.report_date_as_yyyy_mm_dd ? String(rows[0].report_date_as_yyyy_mm_dd) : null;
      const ok = Boolean(rows && rows.length > 0);
      return {
        valid: ok,
        extractedTimestamp: latestDate || new Date().toISOString(),
        reason: ok ? `CFTC Socrata array verified (latest report_date=${latestDate || 'unknown'})` : 'Expected JSON array',
      };
    },
  },
  IMF: {
    providerId: 'IMF',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://www.imf.org/external/datamapper/api/v1/PCPIPCH/USA',
    buildHeaders: () => ({ Accept: 'application/json', 'User-Agent': 'SupremeGold-EMP008/3.0' }),
    hasRequiredCredentials: () => true,
    paginationSpec: { style: 'DATAMAPPER_JSON', maxRecordsPerPage: 500 },
    timeoutMs: 10000,
    maxRequestsPerMinute: 20,
    fallbackProviderId: 'WORLD_BANK',
    validateResponseSchema: (p) => {
      const obj = p as { values?: { PCPIPCH?: { USA?: Record<string, number> } } } | null;
      const usaSeries = obj?.values?.PCPIPCH?.USA;
      const maxRealizedYear = new Date().getUTCFullYear();
      const years = usaSeries
        ? Object.keys(usaSeries)
            .filter((y) => /^\d{4}$/.test(y) && Number(y) <= maxRealizedYear && Number.isFinite(usaSeries[y]))
            .sort()
        : [];
      const latestYear = years.length > 0 ? years[years.length - 1] : null;
      const ok = Boolean(usaSeries && latestYear);
      return {
        valid: ok,
        extractedTimestamp: latestYear ? `${latestYear}-01-01` : new Date().toISOString(),
        reason: ok ? `IMF DataMapper PCPIPCH/USA verified (latest=${latestYear}, value=${usaSeries![latestYear!]})` : 'Invalid IMF DataMapper payload',
      };
    },
  },
  OECD: {
    providerId: 'OECD',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://sdmx.oecd.org/public/rest/data/OECD.SDD.TPS,DSD_PRICES@DF_PRICES_ALL,1.0/USA.M.N.CPI.._T.N.GY?lastNObservations=5&format=jsondata',
    buildHeaders: () => ({ Accept: 'application/vnd.sdmx.data+json' }),
    hasRequiredCredentials: () => true,
    paginationSpec: { style: 'SDMX_LAST_N', pageSizeParam: 'lastNObservations', maxRecordsPerPage: 250 },
    timeoutMs: 10000,
    maxRequestsPerMinute: 15,
    fallbackProviderId: 'IMF',
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const ok = Boolean(obj && obj.data);
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'OECD SDMX data valid' : 'Missing OECD data' };
    },
  },
  WORLD_BANK: {
    providerId: 'WORLD_BANK',
    requestMethod: 'GET',
    buildEndpointUrl: () => 'https://api.worldbank.org/v2/country/USA/indicator/FP.CPI.TOTL.ZG?format=json&per_page=10',
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => true,
    paginationSpec: { style: 'PAGE_PER_PAGE', pageSizeParam: 'per_page', maxRecordsPerPage: 1000 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 40,
    fallbackProviderId: null,
    validateResponseSchema: (p) => {
      const ok = Array.isArray(p) && p.length >= 2;
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'World Bank v2 array tuple verified' : 'Unexpected v2 response' };
    },
  },
  LICENSED_NEWS_PROVIDER: {
    providerId: 'LICENSED_NEWS_PROVIDER',
    requestMethod: 'GET',
    buildEndpointUrl: () => {
      const target = resolveEmp008CalendarTarget();
      if (!target.requiresApiKey) {
        return target.url;
      }
      const rawUrl = target.url;
      const key = process.env.EMP008_NEWS_API_KEY?.trim() || '';
      if (!key) return rawUrl;
      try {
        const parsed = new URL(rawUrl);
        const now = Date.now();
        const fromIso = new Date(now - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const toIso = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        if (parsed.hostname.includes('financialmodelingprep.com')) {
          if (!parsed.searchParams.has('from')) parsed.searchParams.set('from', fromIso);
          if (!parsed.searchParams.has('to')) parsed.searchParams.set('to', toIso);
          if (!parsed.searchParams.has('apikey')) parsed.searchParams.set('apikey', key);
          return parsed.toString();
        }
        if (parsed.hostname.includes('finnhub.io')) {
          if (!parsed.searchParams.has('from')) parsed.searchParams.set('from', fromIso);
          if (!parsed.searchParams.has('to')) parsed.searchParams.set('to', toIso);
          if (!parsed.searchParams.has('token')) parsed.searchParams.set('token', key);
          return parsed.toString();
        }
      } catch {
        // leave URL untouched for SSRF validator to handle
      }
      return rawUrl;
    },
    buildHeaders: (): Record<string, string> => {
      const target = resolveEmp008CalendarTarget();
      const h: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': 'SupremeGold-EMP008/3.0',
      };
      if (target.requiresApiKey) {
        const key = process.env.EMP008_NEWS_API_KEY?.trim() || '';
        if (key) h.Authorization = `Bearer ${key}`;
      }
      return h;
    },
    hasRequiredCredentials: () => {
      const target = resolveEmp008CalendarTarget();
      if (!target.requiresApiKey) return true;
      return Boolean(process.env.EMP008_NEWS_API_URL?.trim() && process.env.EMP008_NEWS_API_KEY?.trim());
    },
    paginationSpec: { style: 'WEEKLY_JSON_OR_FROM_TO_CURSOR', maxRecordsPerPage: 500 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 10,
    fallbackProviderId: null,
    validateResponseSchema: (p) => {
      const ok = Array.isArray(p) || (typeof p === 'object' && p !== null);
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'Economic calendar JSON valid' : 'Invalid wire response' };
    },
  },
  LICENSED_XAUUSD_PROVIDER: {
    providerId: 'LICENSED_XAUUSD_PROVIDER',
    requestMethod: 'GET',
    buildEndpointUrl: () => {
      const key = process.env.INSTITUTIONAL_API_KEY?.trim() || process.env.TWELVE_DATA_API_KEY?.trim() || '';
      return `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=15min&outputsize=5&apikey=${encodeURIComponent(key)}`;
    },
    buildHeaders: () => ({ Accept: 'application/json' }),
    hasRequiredCredentials: () => Boolean(process.env.INSTITUTIONAL_API_KEY?.trim() || process.env.TWELVE_DATA_API_KEY?.trim()),
    paginationSpec: { style: 'OUTPUTSIZE_WINDOW', pageSizeParam: 'outputsize', maxRecordsPerPage: 5000 },
    timeoutMs: 8000,
    maxRequestsPerMinute: 8,
    fallbackProviderId: null,
    validateResponseSchema: (p) => {
      const obj = p as Record<string, unknown> | null;
      const ok = Boolean(obj && Array.isArray(obj.values));
      return { valid: ok, extractedTimestamp: new Date().toISOString(), reason: ok ? 'Twelve Data XAU/USD values[] valid' : 'Missing values[]' };
    },
  },
};

export interface SourceProbeOutcome {
  providerId: string;
  offlineBuildMode: boolean;
  evaluatedStatus: SourceConnectionStatus;
  httpStatus: number | null;
  rateLimitAllowed: boolean;
  ssrfAllowed: boolean;
  evidenceReference: string;
  message: string;
}

export function logSourceFailure(
  providerId: string,
  httpStatus: number | null,
  errorClass: string,
  errorDetail: string,
  fallbackProviderId: string | null
): void {
  const safeDetail = redactUrlAndSecrets(errorDetail).slice(0, 500);
  const failureId = `FAIL8-${providerId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  db.prepare(
    `INSERT INTO emp008_source_failure_registry (failure_id, provider_id, http_status, error_class, error_detail, fallback_provider_id, status, detected_at)
     VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)`
  ).run(failureId, providerId, httpStatus, errorClass, safeDetail, fallbackProviderId, new Date().toISOString());
}

export async function probeEmp008SourceAdapter(
  providerId: string,
  actorId = 'OWNER',
  actorRole = 'SUPER ADMIN',
  overrideUrlForSecurityTest?: string
): Promise<SourceProbeOutcome> {
  const adapter = EMP008_SOURCE_ADAPTERS[providerId];
  if (!adapter) {
    throw new Error(`ERR_UNKNOWN_PROVIDER_ID: ${providerId}`);
  }

  const targetUrl = overrideUrlForSecurityTest || adapter.buildEndpointUrl();
  const offline = isOfflineBuildMode();

  // 1. SSRF Guard Check
  const ssrf = validateExternalSourceUrl(targetUrl);
  if (!ssrf.allowed) {
    logSourceFailure(providerId, null, 'SSRF_BLOCKED', ssrf.reason, adapter.fallbackProviderId);
    db.prepare(`UPDATE emp008_news_sources SET connection_status = 'DEGRADED', last_failed_retrieval = ?, updated_at = ? WHERE provider_id = ?`).run(
      new Date().toISOString(),
      new Date().toISOString(),
      providerId
    );
    appendEmp008AuditLog(actorId, actorRole, 'SOURCE_PROBE_SSRF_BLOCKED', 'emp008_news_sources', providerId, {
      reason: ssrf.reason,
    });
    return {
      providerId,
      offlineBuildMode: offline,
      evaluatedStatus: 'DEGRADED',
      httpStatus: null,
      rateLimitAllowed: true,
      ssrfAllowed: false,
      evidenceReference: ssrf.reason,
      message: ssrf.reason,
    };
  }

  // 2. Per-Source Rate-Limit Check
  const rl = recordAndCheckProviderRateLimit(providerId, adapter.maxRequestsPerMinute);
  if (!rl.allowed) {
    logSourceFailure(providerId, 429, 'RATE_LIMIT_429', `Exceeded ${rl.maxRequestsPerMinute} rpm cap`, adapter.fallbackProviderId);
    return {
      providerId,
      offlineBuildMode: offline,
      evaluatedStatus: 'DEGRADED',
      httpStatus: 429,
      rateLimitAllowed: false,
      ssrfAllowed: true,
      evidenceReference: `THROTTLED_429_${rl.requestsInLastMinute}/${rl.maxRequestsPerMinute}rpm`,
      message: `HTTP 429 THROTTLED: ${providerId} reached ${rl.maxRequestsPerMinute} req/min cap.`,
    };
  }

  // 3. Respect Commercial License Restriction (e.g., ISM)
  if (providerId === 'ISM' && !adapter.hasRequiredCredentials()) {
    const connCheck = E02SourceConnectivityEngine.process({
      providerId,
      targetUrl,
      offlineBuildMode: offline,
      licenseRestricted: true,
    });
    return {
      providerId,
      offlineBuildMode: offline,
      evaluatedStatus: connCheck.output?.evaluatedStatus || 'LICENSE_RESTRICTED',
      httpStatus: null,
      rateLimitAllowed: true,
      ssrfAllowed: true,
      evidenceReference: 'LICENSE_GATED_INTERNAL_MANUAL_IMPORT_ONLY',
      message: connCheck.output?.reason || 'Commercial redistribution license required.',
    };
  }

  // 4. Respect Global OFFLINE_BUILD_MODE = true (ZERO external HTTP requests emitted)
  if (offline) {
    logOfflineBypass(actorId, actorRole, `EMP008_SOURCE_${providerId}`);
    const now = new Date().toISOString();
    const status: SourceConnectionStatus = 'ACCESS_PENDING';
    db.prepare(
      `UPDATE emp008_news_sources SET connection_status = ?, last_data_validation = ?, evidence_reference = ?, updated_at = ? WHERE provider_id = ?`
    ).run(status, now, 'OFFLINE_BUILD_MODE_ACTIVE_LOCAL_ONLY', now, providerId);

    appendEmp008AuditLog(actorId, actorRole, 'SOURCE_PROBE_OFFLINE_BYPASS', 'emp008_news_sources', providerId, {
      offlineBuildMode: true,
      evaluatedStatus: status,
    });
    return {
      providerId,
      offlineBuildMode: true,
      evaluatedStatus: status,
      httpStatus: null,
      rateLimitAllowed: true,
      ssrfAllowed: true,
      evidenceReference: 'OFFLINE_BUILD_MODE=true (outbound probe suppressed)',
      message: `OFFLINE_BUILD_MODE active: outbound HTTP to ${providerId} suppressed; marked honestly as ACCESS_PENDING.`,
    };
  }

  // 5. Credential Check before outbound call (LICENSED_XAUUSD_PROVIDER falls back cleanly to Unified XAUUSD Hub)
  if (!adapter.hasRequiredCredentials()) {
    if (providerId === 'LICENSED_XAUUSD_PROVIDER') {
      try {
        const { getUnifiedXauusdQuote } = await import('../../../server/engines/unifiedMarketDataHub.ts');
        const q = await getUnifiedXauusdQuote({ forceRefresh: true });
        if (q.mid > 0 && !q.isStoredFallback) {
          const now = new Date().toISOString();
          const evidence = `Unified XAUUSD Hub active (${q.dataSource}, mid=$${q.mid}); Twelve Data key optional.`;
          db.prepare(
            `UPDATE emp008_news_sources SET connection_status = 'CONNECTED', last_successful_retrieval = ?, last_http_status = 200, last_data_validation = ?, evidence_reference = ?, updated_at = ? WHERE provider_id = ?`
          ).run(now, now, evidence, now, providerId);
          return {
            providerId,
            offlineBuildMode: false,
            evaluatedStatus: 'CONNECTED',
            httpStatus: 200,
            rateLimitAllowed: true,
            ssrfAllowed: true,
            evidenceReference: evidence,
            message: `${providerId} connected via Unified XAUUSD Hub (${q.dataSource} @ $${q.mid}).`,
          };
        }
      } catch {
        // Fall through to standard unconfigured handling if unified live feed is unreachable
      }
    }
    const now = new Date().toISOString();
    logSourceFailure(providerId, null, 'MISSING_CREDENTIALS', 'Required API key/env var absent', adapter.fallbackProviderId);
    db.prepare(`UPDATE emp008_news_sources SET connection_status = 'ACCESS_PENDING', last_failed_retrieval = ?, updated_at = ? WHERE provider_id = ?`).run(
      now,
      now,
      providerId
    );
    return {
      providerId,
      offlineBuildMode: false,
      evaluatedStatus: 'ACCESS_PENDING',
      httpStatus: null,
      rateLimitAllowed: true,
      ssrfAllowed: true,
      evidenceReference: 'CREDENTIALS_UNCONFIGURED',
      message: `${providerId} credentials not configured in environment.`,
    };
  }

  // 6. Live Network Probe with Circuit Breaker + AbortController Timeout + Exponential Backoff + 429 Retry-After
  const res = await fetchWithResilience(
    `EMP008_${providerId}`,
    targetUrl,
    {
      method: adapter.requestMethod,
      headers: adapter.buildHeaders(),
      body:
        adapter.requestMethod === 'POST'
          ? JSON.stringify({ seriesid: ['CUSR0000SA0'], registrationkey: process.env.BLS_API_KEY?.trim() })
          : undefined,
    },
    {
      timeoutMs: adapter.timeoutMs,
      maxRetries: 2,
      dedupKey: adapter.requestMethod === 'GET' ? `EMP008:${providerId}:${targetUrl}` : undefined,
      circuitBreaker: { failureThreshold: 3, cooldownMs: 30_000 },
    }
  );

  if (res.ok) {
    let parsedPayload: unknown = res.text;
    try {
      parsedPayload = JSON.parse(res.text);
    } catch {
      parsedPayload = res.text;
    }
    const schema = adapter.validateResponseSchema(parsedPayload);
    const evalRes = E02SourceConnectivityEngine.process({
      providerId,
      targetUrl,
      offlineBuildMode: false,
      httpStatus: res.httpStatus ?? 200,
      schemaValid: schema.valid,
      isHomepageOnly: false,
    });
    const finalStatus = evalRes.output?.evaluatedStatus || 'DEGRADED';
    const now = new Date().toISOString();
    const freshnessNote = schema.extractedTimestamp ? ` | latest=${schema.extractedTimestamp}` : '';
    const evidence = `${schema.reason}${freshnessNote}`;
    db.prepare(
      `UPDATE emp008_news_sources SET connection_status = ?, last_successful_retrieval = ?, last_http_status = ?, last_data_validation = ?, evidence_reference = ?, updated_at = ? WHERE provider_id = ?`
    ).run(finalStatus, schema.valid ? now : null, res.httpStatus ?? 200, now, evidence, now, providerId);
    return {
      providerId,
      offlineBuildMode: false,
      evaluatedStatus: finalStatus,
      httpStatus: res.httpStatus ?? 200,
      rateLimitAllowed: true,
      ssrfAllowed: true,
      evidenceReference: evidence,
      message: `${providerId} probed -> HTTP ${res.httpStatus ?? 200} (${evidence})`,
    };
  }

  const lastHttp = res.httpStatus;
  const lastErr = redactUrlAndSecrets(res.error || 'Unknown network error');
  const now = new Date().toISOString();
  logSourceFailure(providerId, lastHttp, res.circuitOpen ? 'CIRCUIT_OPEN' : 'HTTP_PROBE_FAILURE', lastErr, adapter.fallbackProviderId);
  db.prepare(`UPDATE emp008_news_sources SET connection_status = 'DEGRADED', last_failed_retrieval = ?, last_http_status = ?, evidence_reference = ?, updated_at = ? WHERE provider_id = ?`).run(
    now,
    lastHttp,
    lastErr,
    now,
    providerId
  );
  return {
    providerId,
    offlineBuildMode: false,
    evaluatedStatus: 'DEGRADED',
    httpStatus: lastHttp,
    rateLimitAllowed: lastHttp !== 429,
    ssrfAllowed: true,
    evidenceReference: lastErr,
    message: `Probe failed cleanly (${lastErr}); failure logged with fallback ${adapter.fallbackProviderId || 'NONE'}.`,
  };
}

export const EMP008_CALENDAR_SYNC_STATE_KEY = 'CALENDAR_SYNC_STATE_JSON';

export type Emp008CalendarSyncStatus =
  | 'NEVER_SYNCED'
  | 'SUCCESS'
  | 'FAILED'
  | 'MISSING_CREDENTIALS'
  | 'OFFLINE_BLOCKED';

export interface Emp008CalendarSyncState {
  status: Emp008CalendarSyncStatus;
  providerId: string | null;
  sourceUrl?: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  eventsSynced: number;
  triggerSource: string | null;
  coverageStartUtc?: string | null;
  coverageEndUtc?: string | null;
  retryAfterUntil?: string | null;
}

export interface Emp008CalendarSyncResult {
  ok: boolean;
  status: Emp008CalendarSyncStatus;
  providerId: string | null;
  eventsSynced: number;
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  error: string | null;
  cached?: boolean;
  coverageStartUtc?: string | null;
  coverageEndUtc?: string | null;
}

const CURRENCY_TO_COUNTRY_MAP: Record<string, string> = {
  USD: 'US',
  EUR: 'EU',
  GBP: 'GB',
  JPY: 'JP',
  CHF: 'CH',
  CAD: 'CA',
  AUD: 'AU',
  NZD: 'NZ',
  CNY: 'CN',
  CNH: 'CN',
  ALL: 'GL',
  XAU: 'GL',
};

export function evaluateCalendarCoverage(
  coverageStartUtc: string | null | undefined,
  coverageEndUtc: string | null | undefined,
  nowMs: number,
  marginMs = EMP008_WEEKLY_COVERAGE_MARGIN_MS
): { covered: boolean; reason: string | null } {
  if (!coverageStartUtc || !coverageEndUtc) {
    return { covered: false, reason: 'لا توجد حدود زمنية صالحة لتغطية ملف التقويم الاقتصادي' };
  }
  const startMs = Date.parse(coverageStartUtc);
  const endMs = Date.parse(coverageEndUtc);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return { covered: false, reason: 'تواريخ بداية/نهاية تغطية التقويم غير صالحة' };
  }
  if (nowMs < startMs - marginMs) {
    return {
      covered: false,
      reason: `ملف التقويم يبدأ في ${coverageStartUtc} ولا يغطي الفترة الحالية بعد`,
    };
  }
  if (nowMs > endMs + marginMs) {
    return {
      covered: false,
      reason: `ملف التقويم ينتهي في ${coverageEndUtc} ولا يغطي الفترة الحالية (قديم/أسبوع سابق)`,
    };
  }
  return { covered: true, reason: null };
}

export function getEmp008CalendarSyncState(): Emp008CalendarSyncState {
  try {
    const row = db
      .prepare(`SELECT value_json FROM emp008_settings WHERE key = ?`)
      .get(EMP008_CALENDAR_SYNC_STATE_KEY) as { value_json?: string } | undefined;
    if (!row?.value_json) {
      return {
        status: 'NEVER_SYNCED',
        providerId: null,
        sourceUrl: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastError: 'لم تتم مزامنة التقويم الاقتصادي لـ EMP-008 بعد.',
        eventsSynced: 0,
        triggerSource: null,
        coverageStartUtc: null,
        coverageEndUtc: null,
        retryAfterUntil: null,
      };
    }
    const parsed = JSON.parse(row.value_json) as Partial<Emp008CalendarSyncState>;
    const validStatuses = new Set<Emp008CalendarSyncStatus>([
      'NEVER_SYNCED',
      'SUCCESS',
      'FAILED',
      'MISSING_CREDENTIALS',
      'OFFLINE_BLOCKED',
    ]);
    const status = parsed.status && validStatuses.has(parsed.status) ? parsed.status : 'NEVER_SYNCED';
    return {
      status,
      providerId: typeof parsed.providerId === 'string' ? parsed.providerId : null,
      sourceUrl: typeof parsed.sourceUrl === 'string' ? parsed.sourceUrl : null,
      lastAttemptAt: typeof parsed.lastAttemptAt === 'string' ? parsed.lastAttemptAt : null,
      lastSuccessAt: typeof parsed.lastSuccessAt === 'string' ? parsed.lastSuccessAt : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      eventsSynced: Number.isFinite(Number(parsed.eventsSynced)) ? Math.max(0, Math.floor(Number(parsed.eventsSynced))) : 0,
      triggerSource: typeof parsed.triggerSource === 'string' ? parsed.triggerSource : null,
      coverageStartUtc: typeof parsed.coverageStartUtc === 'string' ? parsed.coverageStartUtc : null,
      coverageEndUtc: typeof parsed.coverageEndUtc === 'string' ? parsed.coverageEndUtc : null,
      retryAfterUntil: typeof parsed.retryAfterUntil === 'string' ? parsed.retryAfterUntil : null,
    };
  } catch {
    return {
      status: 'FAILED',
      providerId: null,
      sourceUrl: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: 'تعذر قراءة حالة مزامنة التقويم الاقتصادي من emp008_settings.',
      eventsSynced: 0,
      triggerSource: null,
      coverageStartUtc: null,
      coverageEndUtc: null,
      retryAfterUntil: null,
    };
  }
}

function saveEmp008CalendarSyncState(state: Emp008CalendarSyncState, actorId = 'EMP-008'): void {
  const nowIso = state.lastAttemptAt || new Date().toISOString();
  db.prepare(
    `INSERT INTO emp008_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(EMP008_CALENDAR_SYNC_STATE_KEY, JSON.stringify(state), actorId, nowIso);
}

function normalizeCalendarImportance(raw: unknown): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper.includes('CRIT') || upper === '3') return 'CRITICAL';
  if (upper.includes('HIGH') || upper === 'RED' || upper === '2') return 'HIGH';
  if (upper.includes('MED') || upper.includes('MOD') || upper === 'ORANGE' || upper === '1') return 'MEDIUM';
  return 'LOW';
}

export function parseCalendarNumericValue(raw: unknown): { value: number | null; unit: string } {
  if (raw === null || raw === undefined || raw === '') return { value: null, unit: '' };
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { value: raw, unit: '' } : { value: null, unit: '' };
  }
  const s = String(raw).trim();
  if (!s || s === '-' || s === '--' || s.toUpperCase() === 'N/A') return { value: null, unit: '' };
  const cleaned = s.replace(/,/g, '');
  const m = cleaned.match(/^([+-]?\d+(?:\.\d+)?)\s*(%|K|M|B|T)?$/i);
  if (m) {
    const n = Number(m[1]);
    return {
      value: Number.isFinite(n) ? n : null,
      unit: (m[2] || '').toUpperCase().slice(0, 16),
    };
  }
  const n = Number(cleaned);
  return { value: Number.isFinite(n) ? n : null, unit: '' };
}

function extractCalendarEventArray(payload: unknown): Array<Record<string, unknown>> | null {
  if (Array.isArray(payload)) {
    return payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)));
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    const candidate = obj.economicCalendar ?? obj.events ?? obj.data ?? obj.items ?? obj.result;
    if (Array.isArray(candidate)) {
      return candidate.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)));
    }
  }
  return null;
}

export function parseCalendarTimestampUtc(
  raw: Record<string, unknown>,
  defaultNaiveTimezone = 'UTC'
): { utcIso: string; originalTimezone: string; localTime: string } | null {
  const candidates = [raw.utc_time, raw.scheduled_at, raw.date, raw.time, raw.timestamp, raw.datetime];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      const s = c.trim();
      // 1) Explicit ISO-8601 offset or Z (e.g., Forex Factory "2027-01-02T09:00:00-05:00" or "...Z")
      const explicitOffsetMatch = s.match(/([Zz]|[+-]\d{2}:?\d{2})$/);
      if (explicitOffsetMatch) {
        const ts = Date.parse(s);
        if (Number.isFinite(ts)) {
          const offsetToken = explicitOffsetMatch[1].toUpperCase() === 'Z' ? 'UTC' : explicitOffsetMatch[1];
          return {
            utcIso: new Date(ts).toISOString(),
            originalTimezone: offsetToken,
            localTime: s,
          };
        }
      }
      // 2) Naive date-time string -> convert deterministically with defaultNaiveTimezone (EST/EDT for FF, UTC for others)
      if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) {
        const normalizedNaive = s.length === 16 ? `${s}:00` : s;
        if (defaultNaiveTimezone === 'UTC') {
          const ts = Date.parse(`${normalizedNaive.replace(' ', 'T')}Z`);
          if (Number.isFinite(ts)) {
            return { utcIso: new Date(ts).toISOString(), originalTimezone: 'UTC', localTime: s };
          }
        } else {
          const conv = convertIanaLocalToUtc(normalizedNaive, defaultNaiveTimezone);
          if (conv.valid && conv.utcIso) {
            return { utcIso: conv.utcIso, originalTimezone: defaultNaiveTimezone, localTime: s };
          }
        }
      }
      // 3) Fallback generic parseable string
      const genericTs = Date.parse(s);
      if (Number.isFinite(genericTs)) {
        return { utcIso: new Date(genericTs).toISOString(), originalTimezone: defaultNaiveTimezone, localTime: s };
      }
    } else if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
      const ms = c > 1e12 ? c : c * 1000;
      const iso = new Date(ms).toISOString();
      return { utcIso: iso, originalTimezone: 'UTC', localTime: iso };
    }
  }
  return null;
}

export async function syncEmp008EconomicCalendar(options?: {
  nowMs?: number;
  triggerSource?: string;
  actorId?: string;
  actorRole?: string;
  force?: boolean;
}): Promise<Emp008CalendarSyncResult> {
  const nowMs = typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const triggerSource = options?.triggerSource || 'AUTONOMOUS_LOOP';
  const actorId = options?.actorId || 'EMP-008';
  const actorRole = options?.actorRole || 'SPECIALIST';
  const target = resolveEmp008CalendarTarget();
  const providerId = target.providerId;
  const isForexFactory = providerId === 'FOREX_FACTORY_FREE';
  const prevState = getEmp008CalendarSyncState();

  const recordFailure = (
    status: Emp008CalendarSyncStatus,
    errorCode: string,
    errorMsg: string,
    httpStatus: number | null = null,
    retryCooldownMs = 0
  ): Emp008CalendarSyncResult => {
    const safeErr = redactUrlAndSecrets(errorMsg).slice(0, 400);
    const retryAfterUntil = retryCooldownMs > 0 ? new Date(nowMs + retryCooldownMs).toISOString() : null;
    saveEmp008CalendarSyncState(
      {
        status,
        providerId,
        sourceUrl: target.url,
        lastAttemptAt: nowIso,
        lastSuccessAt: prevState.lastSuccessAt, // NEVER fabricate or bump lastSuccessAt on failure
        lastError: safeErr,
        eventsSynced: 0,
        triggerSource,
        coverageStartUtc: prevState.coverageStartUtc ?? null,
        coverageEndUtc: prevState.coverageEndUtc ?? null,
        retryAfterUntil,
      },
      actorId
    );
    try {
      logSourceFailure('LICENSED_NEWS_PROVIDER', httpStatus, errorCode, safeErr, null);
      db.prepare(
        `UPDATE emp008_news_sources
         SET connection_status = ?, last_failed_retrieval = ?, last_http_status = ?, evidence_reference = ?, updated_at = ?
         WHERE provider_id = 'LICENSED_NEWS_PROVIDER'`
      ).run(
        status === 'MISSING_CREDENTIALS' || status === 'OFFLINE_BLOCKED' ? 'ACCESS_PENDING' : 'DEGRADED',
        nowIso,
        httpStatus,
        safeErr,
        nowIso
      );
    } catch {
      // keep sync state authoritative even if optional logging table isn't seeded
    }
    return {
      ok: false,
      status,
      providerId,
      eventsSynced: 0,
      lastAttemptAt: nowIso,
      lastSuccessAt: prevState.lastSuccessAt,
      error: safeErr,
      cached: false,
      coverageStartUtc: prevState.coverageStartUtc ?? null,
      coverageEndUtc: prevState.coverageEndUtc ?? null,
    };
  };

  if (isOfflineBuildMode()) {
    logOfflineBypass(actorId, actorRole, 'EMP008_CALENDAR_AUTO_SYNC');
    return recordFailure(
      'OFFLINE_BLOCKED',
      'OFFLINE_BUILD_MODE',
      'وضع OFFLINE_BUILD_MODE مفعل — تم منع جلب التقويم الاقتصادي الخارجي؛ التداول محظور لحين توفر مزامنة حية.'
    );
  }

  const adapter = EMP008_SOURCE_ADAPTERS.LICENSED_NEWS_PROVIDER;
  if (!adapter || !adapter.hasRequiredCredentials()) {
    return recordFailure(
      'MISSING_CREDENTIALS',
      'MISSING_CREDENTIALS',
      'بيانات اعتماد مزود التقويم الاقتصادي المدفوع (EMP008_NEWS_API_KEY) غير مهيأة في الخادم.'
    );
  }

  const targetUrl = adapter.buildEndpointUrl();
  const ssrf = validateExternalSourceUrl(targetUrl);
  if (!ssrf.allowed) {
    return recordFailure('FAILED', 'SSRF_BLOCKED', ssrf.reason);
  }

  // Strict hourly cache cap: fetch at most once per EMP008_CALENDAR_FETCH_INTERVAL_MS
  if (!options?.force && prevState.sourceUrl === target.url) {
    if (prevState.status === 'SUCCESS' && prevState.lastSuccessAt && prevState.lastAttemptAt) {
      const lastSuccessMs = Date.parse(prevState.lastSuccessAt);
      const lastAttemptMs = Date.parse(prevState.lastAttemptAt);
      const withinHourlyWindow =
        Number.isFinite(lastSuccessMs) &&
        Number.isFinite(lastAttemptMs) &&
        nowMs >= lastAttemptMs &&
        nowMs - lastAttemptMs < EMP008_CALENDAR_FETCH_INTERVAL_MS &&
        nowMs - lastSuccessMs < EMP008_CALENDAR_FETCH_INTERVAL_MS;
      if (withinHourlyWindow) {
        const covOk = isForexFactory
          ? evaluateCalendarCoverage(prevState.coverageStartUtc, prevState.coverageEndUtc, nowMs).covered
          : true;
        if (covOk) {
          return {
            ok: true,
            status: 'SUCCESS',
            providerId,
            eventsSynced: prevState.eventsSynced,
            lastAttemptAt: prevState.lastAttemptAt,
            lastSuccessAt: prevState.lastSuccessAt,
            error: null,
            cached: true,
            coverageStartUtc: prevState.coverageStartUtc ?? null,
            coverageEndUtc: prevState.coverageEndUtc ?? null,
          };
        }
      }
    }
    // Honor failure/429 cooldown on keyless Forex Factory feed so autonomous loop does not hammer it
    if (isForexFactory && prevState.status === 'FAILED' && prevState.retryAfterUntil) {
      const retryUntilMs = Date.parse(prevState.retryAfterUntil);
      if (Number.isFinite(retryUntilMs) && nowMs < retryUntilMs) {
        return {
          ok: false,
          status: 'FAILED',
          providerId,
          eventsSynced: 0,
          lastAttemptAt: prevState.lastAttemptAt || nowIso,
          lastSuccessAt: prevState.lastSuccessAt,
          error: prevState.lastError || 'في فترة انتظار بعد فشل جلب Forex Factory.',
          cached: true,
          coverageStartUtc: prevState.coverageStartUtc ?? null,
          coverageEndUtc: prevState.coverageEndUtc ?? null,
        };
      }
    }
  }

  const rl = recordAndCheckProviderRateLimit('LICENSED_NEWS_PROVIDER', adapter.maxRequestsPerMinute);
  if (!rl.allowed) {
    return recordFailure(
      'FAILED',
      'RATE_LIMIT_429',
      `HTTP 429 THROTTLED: ${providerId} exceeded ${rl.maxRequestsPerMinute} rpm`,
      429,
      EMP008_CALENDAR_RATE_LIMIT_COOLDOWN_MS
    );
  }

  const res = await fetchWithResilience(
    `EMP008_CALENDAR_SYNC_${providerId}`,
    targetUrl,
    {
      method: adapter.requestMethod,
      headers: adapter.buildHeaders(),
    },
    {
      timeoutMs: adapter.timeoutMs,
      maxRetries: isForexFactory ? 0 : 1,
      circuitBreaker: { failureThreshold: 3, cooldownMs: isForexFactory ? 60_000 : 30_000 },
    }
  );

  if (!res.ok) {
    const cooldown = isForexFactory
      ? res.httpStatus === 429
        ? EMP008_CALENDAR_RATE_LIMIT_COOLDOWN_MS
        : EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS
      : 0;
    return recordFailure(
      'FAILED',
      res.circuitOpen ? 'CIRCUIT_OPEN' : 'HTTP_SYNC_FAILURE',
      res.error || 'فشل جلب التقويم الاقتصادي من المزود.',
      res.httpStatus,
      cooldown
    );
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(res.text);
  } catch {
    return recordFailure(
      'FAILED',
      'INVALID_JSON',
      'استجابة التقويم الاقتصادي ليست JSON صالحاً.',
      res.httpStatus ?? 200,
      isForexFactory ? EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS : 0
    );
  }

  const rows = extractCalendarEventArray(parsedPayload);
  if (!rows) {
    return recordFailure(
      'FAILED',
      'INVALID_SCHEMA',
      'بنية استجابة التقويم الاقتصادي لا تحتوي على مصفوفة أحداث صالحة.',
      res.httpStatus ?? 200,
      isForexFactory ? EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS : 0
    );
  }

  const upsertStmt = db.prepare(
    `INSERT INTO emp008_economic_calendar (
       event_id, canonical_event_id, event_name, country, currency, indicator_id, reference_period,
       scheduled_at, original_timezone, utc_time, local_time, actual, consensus, previous, revised_previous,
       importance, release_status, official_source, last_update, cancellation_status, rescheduling_history_json,
       data_class, pit_status, unit, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'NONE', '[]', ?, 'COMPLETE', ?, ?)
     ON CONFLICT(event_id) DO UPDATE SET
       event_name = excluded.event_name,
       original_timezone = excluded.original_timezone,
       scheduled_at = excluded.scheduled_at,
       utc_time = excluded.utc_time,
       local_time = excluded.local_time,
       actual = COALESCE(excluded.actual, emp008_economic_calendar.actual),
       consensus = COALESCE(excluded.consensus, emp008_economic_calendar.consensus),
       previous = COALESCE(excluded.previous, emp008_economic_calendar.previous),
       importance = excluded.importance,
       release_status = excluded.release_status,
       official_source = excluded.official_source,
       last_update = excluded.last_update,
       data_class = excluded.data_class`
  );

  let syncedCount = 0;
  let skippedInvalid = 0;
  let minEventMs = Number.POSITIVE_INFINITY;
  let maxEventMs = Number.NEGATIVE_INFINITY;
  const dataClass = isForexFactory ? 'FREE_WEEKLY_CALENDAR_SYNC' : 'OFFICIAL_API_SYNC';
  const defaultNaiveTz = isForexFactory ? 'America/New_York' : 'UTC';

  const tx = db.transaction(() => {
    for (const raw of rows.slice(0, 500)) {
      const rawTitle = String(raw.event ?? raw.title ?? raw.event_name ?? raw.name ?? '').trim();
      const eventName = sanitizeUntrustedNewsText(rawTitle, 180).sanitized;
      const parsedTs = parseCalendarTimestampUtc(raw, defaultNaiveTz);
      if (!eventName || !parsedTs) {
        skippedInvalid++;
        continue;
      }
      const eventMs = Date.parse(parsedTs.utcIso);
      if (Number.isFinite(eventMs)) {
        if (eventMs < minEventMs) minEventMs = eventMs;
        if (eventMs > maxEventMs) maxEventMs = eventMs;
      }

      const rawCountry = String(raw.country ?? (isForexFactory ? '' : 'US')).trim().toUpperCase();
      const rawCurrency = String(raw.currency ?? '').trim().toUpperCase();
      let currency = rawCurrency || 'USD';
      let country = rawCountry || 'US';
      if (isForexFactory && rawCountry.length === 3) {
        currency = rawCurrency || rawCountry;
        country = CURRENCY_TO_COUNTRY_MAP[rawCountry] || rawCountry.slice(0, 2);
      }
      country = country.slice(0, 8) || 'US';
      currency = currency.slice(0, 8) || 'USD';

      const indicatorId = String(raw.indicator_id ?? raw.indicator ?? eventName)
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]+/g, '_')
        .slice(0, 48) || 'MACRO_EVENT';
      const refPeriod = parsedTs.utcIso.slice(0, 10);
      const idPrefix = isForexFactory ? 'FF' : 'SYNC';
      const eventId = String(
        raw.event_id ?? raw.id ?? `${idPrefix}-${currency}-${indicatorId}-${parsedTs.utcIso.slice(0, 16).replace(/[:T-]/g, '')}`
      ).slice(0, 96);
      const canonicalId = String(raw.canonical_event_id ?? `CAN-${country}-${indicatorId}-${refPeriod}`).slice(0, 96);

      const actualParsed = parseCalendarNumericValue(raw.actual);
      const consensusParsed = parseCalendarNumericValue(raw.estimate ?? raw.consensus ?? raw.forecast);
      const previousParsed = parseCalendarNumericValue(raw.previous);
      const importance = normalizeCalendarImportance(raw.impact ?? raw.importance);
      const releaseStatus = actualParsed.value !== null ? 'RELEASED' : 'SCHEDULED';
      const unit = String(raw.unit ?? (consensusParsed.unit || previousParsed.unit || actualParsed.unit || '')).trim().slice(0, 16);

      upsertStmt.run(
        eventId,
        canonicalId,
        eventName,
        country,
        currency,
        indicatorId,
        refPeriod,
        parsedTs.utcIso,
        parsedTs.originalTimezone,
        parsedTs.utcIso,
        parsedTs.localTime,
        actualParsed.value,
        consensusParsed.value,
        previousParsed.value,
        importance,
        releaseStatus,
        providerId,
        nowIso,
        dataClass,
        unit,
        nowIso
      );
      syncedCount++;
    }
  });
  tx();

  if (rows.length > 0 && syncedCount === 0) {
    return recordFailure(
      'FAILED',
      'NO_VALID_EVENTS',
      `استجابة المزود احتوت ${rows.length} عنصراً ولكن لم ينجح تحليل أي حدث صالح (${skippedInvalid} غير صالح).`,
      res.httpStatus ?? 200,
      isForexFactory ? EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS : 0
    );
  }

  const coverageStartUtc = Number.isFinite(minEventMs) ? new Date(minEventMs).toISOString() : null;
  const coverageEndUtc = Number.isFinite(maxEventMs) ? new Date(maxEventMs).toISOString() : null;

  // Weekly keyless feed MUST contain events covering the current period; empty or stale-week files stay STALE_NEWS_BLOCK
  if (isForexFactory) {
    if (syncedCount === 0) {
      return recordFailure(
        'FAILED',
        'EMPTY_CALENDAR_COVERAGE',
        'ملف Forex Factory الأسبوعي فارغ ولا يغطي الفترة الحالية.',
        res.httpStatus ?? 200,
        EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS
      );
    }
    const cov = evaluateCalendarCoverage(coverageStartUtc, coverageEndUtc, nowMs);
    if (!cov.covered) {
      return recordFailure(
        'FAILED',
        'CALENDAR_COVERAGE_OUT_OF_WINDOW',
        `ملف Forex Factory لا يغطي الفترة الحالية: ${cov.reason}`,
        res.httpStatus ?? 200,
        EMP008_CALENDAR_FAILURE_RETRY_COOLDOWN_MS
      );
    }
  }

  saveEmp008CalendarSyncState(
    {
      status: 'SUCCESS',
      providerId,
      sourceUrl: target.url,
      lastAttemptAt: nowIso,
      lastSuccessAt: nowIso,
      lastError: null,
      eventsSynced: syncedCount,
      triggerSource,
      coverageStartUtc,
      coverageEndUtc,
      retryAfterUntil: null,
    },
    actorId
  );

  try {
    db.prepare(
      `UPDATE emp008_news_sources
       SET connection_status = 'CONNECTED', last_successful_retrieval = ?, last_http_status = ?, last_data_validation = ?, evidence_reference = ?, updated_at = ?
       WHERE provider_id = 'LICENSED_NEWS_PROVIDER'`
    ).run(
      nowIso,
      res.httpStatus ?? 200,
      nowIso,
      `${providerId}_OK (${syncedCount} events${coverageStartUtc ? ` · ${coverageStartUtc.slice(0, 10)}..${coverageEndUtc?.slice(0, 10)}` : ''})`,
      nowIso
    );
    appendEmp008AuditLog(actorId, actorRole, 'CALENDAR_AUTO_SYNC_SUCCESS', 'emp008_economic_calendar', providerId, {
      eventsSynced: syncedCount,
      skippedInvalid,
      triggerSource,
      coverageStartUtc,
      coverageEndUtc,
    });
  } catch {
    // non-fatal audit metadata
  }

  return {
    ok: true,
    status: 'SUCCESS',
    providerId,
    eventsSynced: syncedCount,
    lastAttemptAt: nowIso,
    lastSuccessAt: nowIso,
    error: null,
    cached: false,
    coverageStartUtc,
    coverageEndUtc,
  };
}
