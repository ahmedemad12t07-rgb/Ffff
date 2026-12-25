/**
 * EMP-009 – 10 Modular Institutional Source Adapters
 * Strict OFFLINE_BUILD_MODE Enforcement:
 * - While OFFLINE_BUILD_MODE = true, zero outbound HTTP requests are dispatched.
 * - Never fabricates CONNECTED status or fake live feeds.
 * - Never exposes API secrets in client-facing responses.
 * - Enforces HTTPS SSRF host allowlist on all configured endpoints.
 */
import crypto from 'node:crypto';
import { isOfflineBuildMode } from '../../../server/offlineMode.ts';
import { fetchWithResilience } from '../../../server/utils/connectionResilience.ts';
import { appendEmp009Audit, db, ensureEmp009Database } from '../database/db.ts';
import type { AdapterConfigSummary, ConnectionStatus } from '../core/types.ts';
import { adminSourceConfigSchema } from '../validation/schemas.ts';
import { ingestMacroObservation, appendObservationRevision } from '../vintages/vintageStore.ts';

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'api.stlouisfed.org',
  'www.federalreserve.gov',
  'apps.bea.gov',
  'api.bls.gov',
  'api.fiscaldata.treasury.gov',
  'publicreporting.cftc.gov',
  'www.gold.org',
  'www.spdrgoldshares.com',
  'api.spdrgoldshares.com',
  'data-api.ecb.europa.eu',
  'api.imf.org',
  'api.twelvedata.com',
]);

/** Exact troy ounces per metric tonne (1 fine troy oz = 31.1034768 g). */
export const FTO_PER_METRIC_TONNE = 32150.746568628;

export const IMF_GOLD_RESERVE_COUNTRIES = [
  'USA',
  'DEU',
  'ITA',
  'FRA',
  'CHN',
  'IND',
  'POL',
  'TUR',
  'JPN',
  'CHE',
  'SGP',
] as const;

// Server-side in-memory sealed override store (never sent to UI; complements process.env)
const sealedRuntimeCredentials = new Map<string, string>();

export function assertSafeAdapterUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('SSRF_GUARD_REJECTED: Only HTTPS official endpoints are allowed.');
  }
  if (!ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`SSRF_GUARD_REJECTED: Host ${parsed.hostname} is not in official institutional allowlist.`);
  }
  return parsed;
}

function resolveCredentialForSource(sourceId: string, envKeyName: string | null): string | null {
  const sealed = sealedRuntimeCredentials.get(sourceId)?.trim();
  if (sealed) return sealed;

  if (sourceId === 'SRC-MARKET') {
    const k = process.env.INSTITUTIONAL_API_KEY?.trim() || process.env.TWELVE_DATA_API_KEY?.trim();
    return k && k.length > 0 ? k : null;
  }

  if (!envKeyName) return null;
  const val = process.env[envKeyName]?.trim();
  return val && val.length > 0 ? val : null;
}

function hasCredentialForSource(sourceId: string, envKeyName: string | null): boolean {
  if (!envKeyName) return true;
  return Boolean(resolveCredentialForSource(sourceId, envKeyName));
}

export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const key of ['api_key', 'UserID', 'userid', 'apikey', 'token', 'registrationkey', 'key']) {
      if (u.searchParams.has(key)) {
        u.searchParams.set(key, '***REDACTED***');
      }
    }
    return u.toString();
  } catch {
    return rawUrl.replace(/([?&](?:api_key|UserID|userid|apikey|token|registrationkey)=)[^&]+/gi, '$1***REDACTED***');
  }
}

function redactErrorSecret(message: string, secret: string | null): string {
  let clean = redactSensitiveUrl(message);
  if (secret && secret.length >= 4) {
    clean = clean.split(secret).join('***REDACTED***');
  }
  return clean;
}

function getEffectiveEnvKeyLabel(sourceId: string, envKeyName: string | null): string | null {
  if (sourceId === 'SRC-MARKET') {
    if (process.env.TWELVE_DATA_API_KEY?.trim() && !process.env.INSTITUTIONAL_API_KEY?.trim()) {
      return 'TWELVE_DATA_API_KEY';
    }
    return 'INSTITUTIONAL_API_KEY | TWELVE_DATA_API_KEY';
  }
  return envKeyName;
}

export function listEmp009Adapters(): AdapterConfigSummary[] {
  ensureEmp009Database();
  const offline = isOfflineBuildMode();
  const rows = db.prepare(`SELECT * FROM emp009_sources ORDER BY source_id ASC`).all() as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const sourceId = String(row.source_id);
    const rawEnvKeyName = row.env_key_name ? String(row.env_key_name) : null;
    const credsOk = hasCredentialForSource(sourceId, rawEnvKeyName);
    let effectiveStatus = String(row.connection_status) as ConnectionStatus;
    if (offline && effectiveStatus === 'CONNECTED') {
      effectiveStatus = 'CONFIGURED_OFFLINE';
    }
    return {
      sourceId,
      providerName: String(row.provider_name),
      adapterCategory: String(row.adapter_category),
      endpointTemplate: String(row.endpoint_template),
      authMode: row.auth_mode as AdapterConfigSummary['authMode'],
      envKeyName: getEffectiveEnvKeyLabel(sourceId, rawEnvKeyName),
      credentialsConfigured: credsOk,
      requiresCredentials: Boolean(row.requires_credentials),
      isOptional: Boolean(row.is_optional),
      offlineBuildMode: offline,
      connectionStatus: effectiveStatus,
      lastRetrievalAt: row.last_retrieval_at ? String(row.last_retrieval_at) : null,
      lastHttpStatus: row.last_http_status !== null ? Number(row.last_http_status) : null,
      lastOutcome: row.last_outcome ? String(row.last_outcome) : null,
      notes: String(row.notes || ''),
    };
  });
}

export function updateAdminSourceConfig(
  rawInput: unknown,
  actorId: string,
  actorRole: string
): AdapterConfigSummary {
  ensureEmp009Database();
  const parsed = adminSourceConfigSchema.parse(rawInput);
  const existing = db.prepare(`SELECT * FROM emp009_sources WHERE source_id = ?`).get(parsed.sourceId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    throw new Error(`Unknown sourceId: ${parsed.sourceId}`);
  }

  if (parsed.endpointUrl) {
    assertSafeAdapterUrl(parsed.endpointUrl);
  }
  if (parsed.apiKeySecret) {
    sealedRuntimeCredentials.set(parsed.sourceId, parsed.apiKeySecret);
  }

  const now = new Date().toISOString();
  const nextStatus: ConnectionStatus =
    parsed.enabled === false
      ? 'DISABLED'
      : parsed.apiKeySecret && isOfflineBuildMode()
      ? 'CONFIGURED_OFFLINE'
      : (String(existing.connection_status) as ConnectionStatus);

  db.prepare(
    `UPDATE emp009_sources
     SET endpoint_template = COALESCE(?, endpoint_template),
         enabled = COALESCE(?, enabled),
         notes = COALESCE(?, notes),
         connection_status = ?,
         updated_at = ?
     WHERE source_id = ?`
  ).run(
    parsed.endpointUrl ?? null,
    parsed.enabled === undefined ? null : parsed.enabled ? 1 : 0,
    parsed.notes ?? null,
    nextStatus,
    now,
    parsed.sourceId
  );

  // Never log raw secrets in audit trail
  appendEmp009Audit(actorId, actorRole, 'ADMIN_SOURCE_CONFIG_UPDATED', 'emp009_sources', parsed.sourceId, {
    endpointUpdated: Boolean(parsed.endpointUrl),
    secretRotated: Boolean(parsed.apiKeySecret),
    enabled: parsed.enabled ?? Boolean(existing.enabled),
  });

  const updated = listEmp009Adapters().find((a) => a.sourceId === parsed.sourceId);
  if (!updated) throw new Error('Source lookup failure');
  return updated;
}

interface BuiltProviderRequest {
  url: string;
  redactedUrl: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

function buildProviderRequest(sourceId: string, baseEndpoint: string, secret: string | null): BuiltProviderRequest {
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'SupremeGold-EMP009/3.0',
    Accept: 'application/json, application/xml, text/csv, */*',
  };
  const url = new URL(baseEndpoint);

  if (sourceId === 'SRC-FRED') {
    if (!url.searchParams.has('series_id')) url.searchParams.set('series_id', 'DFII10');
    if (!url.searchParams.has('file_type')) url.searchParams.set('file_type', 'json');
    if (!url.searchParams.has('limit')) url.searchParams.set('limit', '5');
    if (!url.searchParams.has('sort_order')) url.searchParams.set('sort_order', 'desc');
    if (secret) url.searchParams.set('api_key', secret);
    const full = url.toString();
    return {
      url: full,
      redactedUrl: redactSensitiveUrl(full),
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/json' },
    };
  }

  if (sourceId === 'SRC-BEA') {
    if (url.pathname === '/api/data') {
      url.pathname = '/api/data/';
    }
    if (secret) url.searchParams.set('UserID', secret);
    if (!url.searchParams.has('method')) url.searchParams.set('method', 'GetData');
    if (!url.searchParams.has('datasetname') && !url.searchParams.has('DataSetName')) {
      url.searchParams.set('datasetname', 'NIPA');
    }
    if (!url.searchParams.has('TableName')) url.searchParams.set('TableName', 'T10101');
    if (!url.searchParams.has('Frequency')) url.searchParams.set('Frequency', 'Q');
    if (!url.searchParams.has('Year')) url.searchParams.set('Year', 'LAST5');
    if (!url.searchParams.has('ResultFormat')) url.searchParams.set('ResultFormat', 'JSON');
    const full = url.toString();
    return {
      url: full,
      redactedUrl: redactSensitiveUrl(full),
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/json' },
    };
  }

  if (sourceId === 'SRC-BLS') {
    const currentYear = new Date().getUTCFullYear();
    const full = url.toString();
    return {
      url: full,
      redactedUrl: redactSensitiveUrl(full),
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        seriesid: ['CUSR0000SA0', 'CES0000000001', 'LNS14000000'],
        startyear: String(currentYear - 1),
        endyear: String(currentYear),
        ...(secret ? { registrationkey: secret } : {}),
      }),
    };
  }

  if (sourceId === 'SRC-MARKET') {
    if (!url.searchParams.has('symbol')) url.searchParams.set('symbol', 'XAU/USD');
    if (!url.searchParams.has('interval')) url.searchParams.set('interval', '1day');
    if (!url.searchParams.has('outputsize')) url.searchParams.set('outputsize', '5');
    if (secret) url.searchParams.set('apikey', secret);
    const full = url.toString();
    return {
      url: full,
      redactedUrl: redactSensitiveUrl(full),
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/json' },
    };
  }

  if (sourceId === 'SRC-TREASURY') {
    if (!url.searchParams.has('sort')) url.searchParams.set('sort', '-record_date');
    if (!url.searchParams.has('page[size]')) url.searchParams.set('page[size]', '20');
    const full = url.toString();
    return {
      url: full,
      redactedUrl: full,
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/json' },
    };
  }

  if (sourceId === 'SRC-CFTC') {
    if (!url.searchParams.has('$limit')) url.searchParams.set('$limit', '10');
    if (!url.searchParams.has('$where')) {
      url.searchParams.set('$where', "market_and_exchange_names like '%GOLD%'");
    }
    if (!url.searchParams.has('$order')) url.searchParams.set('$order', 'report_date_as_yyyy_mm_dd DESC');
    const full = url.toString();
    return {
      url: full,
      redactedUrl: full,
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/json' },
    };
  }

  if (sourceId === 'SRC-GLOBAL-CB') {
    if (url.pathname === '/service/data/FM' || url.pathname === '/service/data/FM/') {
      url.pathname = '/service/data/FM/B.U2.EUR.4F.KR.DFR.LEV';
    }
    if (!url.searchParams.has('lastNObservations')) url.searchParams.set('lastNObservations', '5');
    if (!url.searchParams.has('format')) url.searchParams.set('format', 'jsondata');
    const full = url.toString();
    return {
      url: full,
      redactedUrl: full,
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/vnd.sdmx.data+json, application/json' },
    };
  }

  if (sourceId === 'SRC-FED') {
    const full = url.toString();
    return {
      url: full,
      redactedUrl: full,
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/rss+xml, application/xml, text/xml' },
    };
  }

  if (sourceId === 'SRC-IMF-IFS') {
    if (!url.searchParams.has('lastNObservations')) url.searchParams.set('lastNObservations', '3');
    const full = url.toString();
    return {
      url: full,
      redactedUrl: full,
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/vnd.sdmx.structurespecificdata+xml, application/xml, text/xml' },
    };
  }

  if (sourceId === 'SRC-UST-GOLD') {
    if (!url.searchParams.has('sort')) url.searchParams.set('sort', '-record_date');
    if (!url.searchParams.has('page[size]')) url.searchParams.set('page[size]', '50');
    const full = url.toString();
    return {
      url: full,
      redactedUrl: full,
      method: 'GET',
      headers: { ...baseHeaders, Accept: 'application/json' },
    };
  }

  if (sourceId === 'SRC-WGC') {
    const full = url.toString();
    return {
      url: full,
      redactedUrl: redactSensitiveUrl(full),
      method: 'GET',
      headers: {
        ...baseHeaders,
        Accept: 'application/json',
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      },
    };
  }

  const full = url.toString();
  return {
    url: full,
    redactedUrl: redactSensitiveUrl(full),
    method: 'GET',
    headers: baseHeaders,
  };
}

export interface ParsedObservationCandidate {
  indicatorId: string;
  value: number;
  releaseTimestamp: string;
  publicationTimestamp: string;
  availabilityTimestamp: string;
  observationPeriod: string;
  dataVintage: string;
  sourceId: string;
  sourceVersion: string;
  timezone: string;
  dataFrequency: string;
  unit: string;
  auditDetails?: Record<string, unknown>;
}

function roundTo4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function getMonthEndIso(year: number, month: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function getPrevYearMonth(yearMonth: string): string {
  const [yStr, mStr] = yearMonth.split('-');
  const y = Number.parseInt(yStr, 10);
  const m = Number.parseInt(mStr, 10);
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
}

function normalizeIsoTimestamp(raw: string | null | undefined, fallbackIso: string): string {
  if (!raw) return fallbackIso;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return fallbackIso;
  return new Date(parsed).toISOString();
}

function readXmlAttribute(tagAttrs: string, attrName: string): string | null {
  const match = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i').exec(tagAttrs);
  return match ? match[1].trim() : null;
}

/**
 * Parses IMF International Liquidity (IMF.STA,IL v13.0.1) SDMX 2.1 StructureSpecific XML
 * for officially reported monetary gold holdings (RGV_REVS, UNIT=FTO, FREQUENCY=M).
 * Preserves exact FTO->metric-tonne conversion, publication/update timestamps, and emits
 * IMF_GOLD_NET_CHANGE_PANEL_TONNES strictly for countries reporting consecutive months t and t-1.
 * Never labels holdings or MoM delta as equivalent to WGC/Metals Focus estimated demand.
 */
export function parseImfGoldReservesXml(
  xmlText: string,
  retrievedAtIso: string = new Date().toISOString()
): {
  candidates: ParsedObservationCandidate[];
  publicationDate: string | null;
  updateDate: string | null;
  countriesParsed: string[];
  skippedNonFtoSeries: number;
  deltaPanelCountries: string[];
  deltaPeriod: string | null;
} {
  if (!xmlText || (!xmlText.includes('<Series') && !xmlText.includes(':Series'))) {
    throw new Error('IMF SDMX XML missing <Series> elements.');
  }

  const pubDateRaw =
    /\bPUBLICATION_DATE="([^"]+)"/i.exec(xmlText)?.[1] ??
    /<(?:[a-zA-Z0-9_]+:)?Prepared>([^<]+)<\/(?:[a-zA-Z0-9_]+:)?Prepared>/i.exec(xmlText)?.[1] ??
    null;
  const updateDateRaw = /\bUPDATE_DATE="([^"]+)"/i.exec(xmlText)?.[1] ?? null;

  const retrievedMs = Date.parse(retrievedAtIso) || Date.now();
  const safeRetrievedIso = new Date(retrievedMs).toISOString();
  const pubIso = normalizeIsoTimestamp(pubDateRaw, safeRetrievedIso);
  const availIso = new Date(Math.max(Date.parse(pubIso), retrievedMs)).toISOString();
  const pubDateOnly = pubIso.slice(0, 10);

  const seriesRegex = /<(?:[a-zA-Z0-9_]+:)?Series\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?Series>/gi;
  const obsRegex = /<(?:[a-zA-Z0-9_]+:)?Obs\b([^>]*)\/?>/gi;

  const byCountryMonth = new Map<string, Map<string, { fto: number; tonnes: number; monthEnd: string }>>();
  const allMonths = new Set<string>();
  const countriesParsed = new Set<string>();
  let skippedNonFtoSeries = 0;

  let seriesMatch: RegExpExecArray | null;
  while ((seriesMatch = seriesRegex.exec(xmlText)) !== null) {
    const attrs = seriesMatch[1] || '';
    const body = seriesMatch[2] || '';
    const country = readXmlAttribute(attrs, 'COUNTRY') ?? readXmlAttribute(attrs, 'REF_AREA');
    const indicator = readXmlAttribute(attrs, 'INDICATOR');
    const unit = readXmlAttribute(attrs, 'UNIT') ?? readXmlAttribute(attrs, 'UNIT_MEASURE');
    const freq = readXmlAttribute(attrs, 'FREQUENCY') ?? readXmlAttribute(attrs, 'FREQ');

    if (!country || !/^[A-Z]{3}$/.test(country)) continue;
    if (indicator && indicator !== 'RGV_REVS') continue;
    if (freq && freq !== 'M') continue;
    if (unit !== 'FTO') {
      skippedNonFtoSeries += 1;
      continue;
    }

    const monthMap = byCountryMonth.get(country) ?? new Map<string, { fto: number; tonnes: number; monthEnd: string }>();
    obsRegex.lastIndex = 0;
    let obsMatch: RegExpExecArray | null;
    while ((obsMatch = obsRegex.exec(body)) !== null) {
      const obsAttrs = obsMatch[1] || '';
      const timePeriod = readXmlAttribute(obsAttrs, 'TIME_PERIOD');
      const obsValueRaw = readXmlAttribute(obsAttrs, 'OBS_VALUE');
      if (!timePeriod || obsValueRaw === null || obsValueRaw === '') continue;

      const ymMatch = /^(\d{4})-M(\d{2})$/.exec(timePeriod) ?? /^(\d{4})-(\d{2})$/.exec(timePeriod);
      if (!ymMatch) continue;
      const year = Number.parseInt(ymMatch[1], 10);
      const month = Number.parseInt(ymMatch[2], 10);
      if (month < 1 || month > 12) continue;

      const fto = Number.parseFloat(obsValueRaw);
      if (!Number.isFinite(fto) || fto < 0) continue;

      const yearMonth = `${ymMatch[1]}-${ymMatch[2]}`;
      const monthEnd = getMonthEndIso(year, month);
      monthMap.set(yearMonth, { fto, tonnes: roundTo4(fto / FTO_PER_METRIC_TONNE), monthEnd });
      allMonths.add(yearMonth);
    }

    if (monthMap.size > 0) {
      byCountryMonth.set(country, monthMap);
      countriesParsed.add(country);
    }
  }

  const candidates: ParsedObservationCandidate[] = [];

  for (const [country, monthMap] of byCountryMonth.entries()) {
    const sortedMonths = Array.from(monthMap.keys()).sort();
    const latestMonth = sortedMonths[sortedMonths.length - 1];
    const latest = monthMap.get(latestMonth);
    if (!latest) continue;
    const obsReleaseIso = `${latest.monthEnd}T00:00:00.000Z`;
    const effectivePubIso = Date.parse(pubIso) >= Date.parse(obsReleaseIso) ? pubIso : obsReleaseIso;
    const effectiveAvailIso = new Date(Math.max(Date.parse(effectivePubIso), retrievedMs)).toISOString();

    candidates.push({
      indicatorId: `IMF_GOLD_HOLDINGS_${country}`,
      value: latest.tonnes,
      releaseTimestamp: obsReleaseIso,
      publicationTimestamp: effectivePubIso,
      availabilityTimestamp: effectiveAvailIso,
      observationPeriod: latestMonth,
      dataVintage: pubDateOnly >= latest.monthEnd ? pubDateOnly : latest.monthEnd,
      sourceId: 'SRC-IMF-IFS',
      sourceVersion: 'imf-il-13.0.1|RGV_REVS.FTO',
      timezone: 'UTC',
      dataFrequency: 'MONTHLY',
      unit: 'TONNES',
      auditDetails: {
        classification: 'OFFICIAL_GOLD_HOLDINGS',
        country,
        rawFineTroyOunces: latest.fto,
        tonnesConversionFactor: FTO_PER_METRIC_TONNE,
        sourcePublicationDate: pubDateRaw,
        sourceUpdateDate: updateDateRaw,
        equivalentToWgcEstimatedDemand: false,
      },
    });
  }

  // Compute reported MoM holdings delta ONLY across countries reporting consecutive months t and t-1
  const sortedAllMonths = Array.from(allMonths).sort().reverse();
  let deltaPeriod: string | null = null;
  let deltaPanelCountries: string[] = [];

  for (const monthT of sortedAllMonths) {
    const prevMonth = getPrevYearMonth(monthT);
    const contributors: Array<{ country: string; prevTonnes: number; currTonnes: number; deltaTonnes: number }> = [];
    for (const [country, monthMap] of byCountryMonth.entries()) {
      const curr = monthMap.get(monthT);
      const prev = monthMap.get(prevMonth);
      if (curr && prev) {
        contributors.push({
          country,
          prevTonnes: prev.tonnes,
          currTonnes: curr.tonnes,
          deltaTonnes: roundTo4(curr.tonnes - prev.tonnes),
        });
      }
    }
    if (contributors.length > 0) {
      deltaPeriod = monthT;
      deltaPanelCountries = contributors.map((c) => c.country).sort();
      const totalDeltaTonnes = roundTo4(contributors.reduce((sum, c) => sum + c.deltaTonnes, 0));
      const [yStr, mStr] = monthT.split('-');
      const monthEnd = getMonthEndIso(Number.parseInt(yStr, 10), Number.parseInt(mStr, 10));
      const obsReleaseIso = `${monthEnd}T00:00:00.000Z`;
      const effectivePubIso = Date.parse(pubIso) >= Date.parse(obsReleaseIso) ? pubIso : obsReleaseIso;
      const effectiveAvailIso = new Date(Math.max(Date.parse(effectivePubIso), retrievedMs)).toISOString();

      candidates.push({
        indicatorId: 'IMF_GOLD_NET_CHANGE_PANEL_TONNES',
        value: totalDeltaTonnes,
        releaseTimestamp: obsReleaseIso,
        publicationTimestamp: effectivePubIso,
        availabilityTimestamp: effectiveAvailIso,
        observationPeriod: monthT,
        dataVintage: pubDateOnly >= monthEnd ? pubDateOnly : monthEnd,
        sourceId: 'SRC-IMF-IFS',
        sourceVersion: 'imf-il-13.0.1|MoM_DELTA',
        timezone: 'UTC',
        dataFrequency: 'MONTHLY',
        unit: 'TONNES',
        auditDetails: {
          classification: 'REPORTED_HOLDINGS_DELTA',
          prevMonth,
          currentMonth: monthT,
          countryCount: contributors.length,
          countries: deltaPanelCountries,
          contributors,
          sourcePublicationDate: pubDateRaw,
          sourceUpdateDate: updateDateRaw,
          equivalentToWgcEstimatedDemand: false,
          note: 'Sum of MoM changes in officially reported IMF IL holdings only; excludes non-reporting/OTC/unreported flows.',
        },
      });
      break;
    }
  }

  return {
    candidates,
    publicationDate: pubDateRaw,
    updateDate: updateDateRaw,
    countriesParsed: Array.from(countriesParsed).sort(),
    skippedNonFtoSeries,
    deltaPanelCountries,
    deltaPeriod,
  };
}

/**
 * Parses U.S. Treasury Fiscal Data Status Report of U.S. Government Gold Reserve JSON
 * (v2/accounting/od/gold_reserve). Sums all reporting Mint/Fed facilities on the latest record_date
 * and converts exact fine troy ounces to metric tonnes.
 */
export function parseUsTreasuryGoldReserveJson(
  jsonText: string,
  retrievedAtIso: string = new Date().toISOString()
): {
  candidates: ParsedObservationCandidate[];
  recordDate: string;
  facilityCount: number;
  totalFineTroyOunces: number;
} {
  const parsed = JSON.parse(jsonText) as {
    data?: Array<Record<string, string | number | null | undefined>>;
  };
  if (!Array.isArray(parsed?.data) || parsed.data.length === 0) {
    throw new Error('U.S. Treasury gold_reserve payload missing non-empty data[] array.');
  }

  const validDates = parsed.data
    .map((r) => String(r.record_date || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .reverse();

  if (validDates.length === 0) {
    throw new Error('U.S. Treasury gold_reserve payload contains no valid record_date values.');
  }
  const latestDate = validDates[0];

  const rowsForDate = parsed.data.filter((r) => String(r.record_date || '').slice(0, 10) === latestDate);
  let totalFto = 0;
  let facilityCount = 0;
  const facilities: Array<{ facility: string; fto: number }> = [];

  for (const row of rowsForDate) {
    const rawFto = String(row.fine_troy_ounce_qty ?? '').replace(/,/g, '').trim();
    const fto = Number.parseFloat(rawFto);
    if (!Number.isFinite(fto) || fto < 0) continue;
    totalFto += fto;
    facilityCount += 1;
    const label = [row.facility_desc, row.location_desc].filter(Boolean).join(' — ') || String(row.form_desc || `facility-${facilityCount}`);
    facilities.push({
      facility: label,
      fto,
    });
  }

  if (facilityCount === 0 || totalFto <= 0) {
    throw new Error(`U.S. Treasury gold_reserve contained no valid fine_troy_ounce_qty rows for ${latestDate}.`);
  }

  const totalTonnes = roundTo4(totalFto / FTO_PER_METRIC_TONNE);
  const obsReleaseIso = `${latestDate}T21:00:00.000Z`;
  const retrievedMs = Date.parse(retrievedAtIso) || Date.now();
  const availIso = new Date(Math.max(Date.parse(obsReleaseIso), retrievedMs)).toISOString();

  return {
    candidates: [
      {
        indicatorId: 'UST_GOLD_HOLDINGS_TONNES',
        value: totalTonnes,
        releaseTimestamp: obsReleaseIso,
        publicationTimestamp: obsReleaseIso,
        availabilityTimestamp: availIso,
        observationPeriod: latestDate.slice(0, 7),
        dataVintage: latestDate,
        sourceId: 'SRC-UST-GOLD',
        sourceVersion: 'ust-gold-reserve-v2',
        timezone: 'America/New_York',
        dataFrequency: 'MONTHLY',
        unit: 'TONNES',
        auditDetails: {
          classification: 'OFFICIAL_GOLD_HOLDINGS',
          recordDate: latestDate,
          facilityCount,
          rawFineTroyOunces: roundTo4(totalFto),
          tonnesConversionFactor: FTO_PER_METRIC_TONNE,
          facilities,
          equivalentToWgcEstimatedDemand: false,
        },
      },
    ],
    recordDate: latestDate,
    facilityCount,
    totalFineTroyOunces: roundTo4(totalFto),
  };
}

const MONTH_NAME_TO_NUMBER: Record<string, string> = {
  january: '01',
  jan: '01',
  february: '02',
  feb: '02',
  march: '03',
  mar: '03',
  april: '04',
  apr: '04',
  may: '05',
  june: '06',
  jun: '06',
  july: '07',
  jul: '07',
  august: '08',
  aug: '08',
  september: '09',
  sep: '09',
  sept: '09',
  october: '10',
  oct: '10',
  november: '11',
  nov: '11',
  december: '12',
  dec: '12',
};

function parseSpdrDateToIso(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const mdy = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(trimmed);
  if (mdy) {
    const month = MONTH_NAME_TO_NUMBER[mdy[1].toLowerCase()];
    if (!month) return null;
    const day = mdy[2].padStart(2, '0');
    return `${mdy[3]}-${month}-${day}`;
  }
  return null;
}

function parseFormattedNumber(raw: string | number | undefined | null): number {
  if (raw === undefined || raw === null) return NaN;
  const cleaned = String(raw).replace(/US\$|\$|,|%/gi, '').trim();
  return Number.parseFloat(cleaned);
}

/**
 * Parses official SPDR Gold Shares (GLD) JSON API payload from
 * https://api.spdrgoldshares.com/api/v1/data?product=gld&exchange=NYSE&lang=en
 * owned by World Gold Trust Services LLC.
 */
export function parseSpdrGoldSharesJson(
  jsonText: string,
  retrievedAtIso: string = new Date().toISOString()
): {
  candidates: ParsedObservationCandidate[];
  asOfDate: string;
  totalTonnes: number;
  totalOunces: number | null;
  dataOwner: string;
} {
  const parsed = JSON.parse(jsonText) as {
    data?: {
      total_tonnes?: { value?: string | number; date?: string };
      total_ounces?: { value?: string | number; date?: string };
      total_nav_usd?: { value?: string | number; date?: string };
      shares_outstanding?: { value?: string | number; date?: string };
      nav_share_usd?: { value?: string | number; date?: string };
    };
    metadata?: {
      dataOwner?: string;
      generatedDate?: string;
      attribution?: string;
      dataFormat?: string;
    };
  };

  const tonnesField = parsed?.data?.total_tonnes;
  const tonnes = parseFormattedNumber(tonnesField?.value);
  const asOfDate = parseSpdrDateToIso(tonnesField?.date);
  if (!Number.isFinite(tonnes) || tonnes <= 0 || !asOfDate) {
    throw new Error('SPDR Gold Shares JSON missing valid data.total_tonnes.{value,date}.');
  }

  const totalOuncesRaw = parseFormattedNumber(parsed?.data?.total_ounces?.value);
  const totalOunces = Number.isFinite(totalOuncesRaw) && totalOuncesRaw > 0 ? totalOuncesRaw : null;
  const ouncesImpliedTonnes = totalOunces !== null ? roundTo4(totalOunces / FTO_PER_METRIC_TONNE) : null;
  const crossCheckDiffTonnes = ouncesImpliedTonnes !== null ? roundTo4(tonnes - ouncesImpliedTonnes) : null;

  const totalNavUsd = parseFormattedNumber(parsed?.data?.total_nav_usd?.value);
  const sharesOutstanding = parseFormattedNumber(parsed?.data?.shares_outstanding?.value);
  const dataOwner = parsed?.metadata?.dataOwner?.trim() || 'World Gold Trust Services LLC';

  const obsReleaseIso = `${asOfDate}T21:30:00.000Z`;
  const generatedRaw = parsed?.metadata?.generatedDate?.trim();
  const generatedIso = generatedRaw ? normalizeIsoTimestamp(generatedRaw.includes('T') ? generatedRaw : `${generatedRaw.replace(' ', 'T')}Z`, obsReleaseIso) : obsReleaseIso;
  const effectivePubIso = Date.parse(generatedIso) >= Date.parse(obsReleaseIso) ? generatedIso : obsReleaseIso;
  const retrievedMs = Date.parse(retrievedAtIso) || Date.now();
  const availIso = new Date(Math.max(Date.parse(effectivePubIso), retrievedMs)).toISOString();

  return {
    candidates: [
      {
        indicatorId: 'ETF_GOLD_HOLDINGS',
        value: roundTo4(tonnes),
        releaseTimestamp: obsReleaseIso,
        publicationTimestamp: effectivePubIso,
        availabilityTimestamp: availIso,
        observationPeriod: asOfDate,
        dataVintage: asOfDate,
        sourceId: 'SRC-ETF',
        sourceVersion: 'spdr-gld-api-v1',
        timezone: 'America/New_York',
        dataFrequency: 'DAILY',
        unit: 'TONNES',
        auditDetails: {
          classification: 'OFFICIAL_ETF_HOLDINGS',
          product: 'GLD',
          exchange: 'NYSE',
          dataOwner,
          attribution: parsed?.metadata?.attribution ?? null,
          sourceGeneratedDate: generatedRaw ?? null,
          totalOunces,
          ouncesImpliedTonnes,
          crossCheckDiffTonnes,
          sharesOutstanding: Number.isFinite(sharesOutstanding) ? sharesOutstanding : null,
          totalNavUsd: Number.isFinite(totalNavUsd) ? totalNavUsd : null,
          reportedDateString: tonnesField?.date ?? null,
        },
      },
    ],
    asOfDate,
    totalTonnes: roundTo4(tonnes),
    totalOunces,
    dataOwner,
  };
}

interface BeaErrorEnvelope {
  APIErrorCode?: string;
  APIErrorDescription?: string;
  ErrorDetail?: { Description?: string };
}

/**
 * Parses official BEA NIPA GetData JSON payload (TableName=T10101, Frequency=Q).
 * Handles both BEAAPI.Results.Error and legacy BEAAPI.Error envelopes, redacts any key leaks,
 * and sorts valid quarterly rows descending so the latest observation (never the oldest) is selected.
 */
export function parseBeaNipaJson(
  jsonText: string,
  secret: string | null = null,
  retrievedAtIso: string = new Date().toISOString()
): {
  ok: true;
  candidates: ParsedObservationCandidate[];
  timePeriod: string;
  value: number;
} | {
  ok: false;
  errorCode: string | null;
  errorMessage: string;
  isRetryableNipaRetrievalError: boolean;
} {
  const parsed = JSON.parse(jsonText) as {
    BEAAPI?: {
      Error?: BeaErrorEnvelope;
      Results?: {
        Error?: BeaErrorEnvelope;
        Data?: Array<Record<string, string>>;
      };
    };
  };

  const apiErr = parsed?.BEAAPI?.Results?.Error ?? parsed?.BEAAPI?.Error;
  if (apiErr) {
    const rawDesc = apiErr.APIErrorDescription || 'Unknown BEA API error';
    const rawDetail = apiErr.ErrorDetail?.Description;
    const code = apiErr.APIErrorCode ? String(apiErr.APIErrorCode) : null;
    const combined = [
      code ? `[Code ${code}]` : null,
      rawDesc,
      rawDetail ? `Detail: ${rawDetail}` : null,
    ]
      .filter(Boolean)
      .join(' ');
    const cleanMsg = redactErrorSecret(combined, secret);
    const isAuthError = code === '1' || code === '4' || /userid|api key|not active/i.test(rawDesc);
    const isRetryableNipaRetrievalError = !isAuthError && /error retrieving nipa data/i.test(rawDesc);
    return {
      ok: false,
      errorCode: code,
      errorMessage: `BEA error: ${cleanMsg}`,
      isRetryableNipaRetrievalError,
    };
  }

  const rowsData = parsed?.BEAAPI?.Results?.Data;
  if (!Array.isArray(rowsData) || rowsData.length === 0) {
    return {
      ok: false,
      errorCode: null,
      errorMessage: 'BEA payload missing BEAAPI.Results.Data[].',
      isRetryableNipaRetrievalError: false,
    };
  }

  const validGdpRows = rowsData
    .filter((r) => {
      if (String(r.LineNumber) !== '1') return false;
      const tp = String(r.TimePeriod || '').trim();
      if (!/^\d{4}Q[1-4]$/.test(tp)) return false;
      const rawVal = String(r.DataValue || '').replace(/,/g, '').trim();
      if (!rawVal || rawVal === '...' || rawVal === '---') return false;
      return Number.isFinite(Number.parseFloat(rawVal));
    })
    .sort((a, b) => String(b.TimePeriod).localeCompare(String(a.TimePeriod)));

  const gdpRow = validGdpRows[0];
  if (!gdpRow) {
    return {
      ok: false,
      errorCode: null,
      errorMessage: 'BEA NIPA Data[] contained no valid quarterly LineNumber=1 GDP observations.',
      isRetryableNipaRetrievalError: false,
    };
  }

  const val = Number.parseFloat(String(gdpRow.DataValue).replace(/,/g, ''));
  const tp = String(gdpRow.TimePeriod).trim();
  const year = tp.slice(0, 4);
  const q = tp.slice(4);
  const qEnd = q === 'Q1' ? '03-31' : q === 'Q2' ? '06-30' : q === 'Q3' ? '09-30' : '12-31';
  const dt = `${year}-${qEnd}`;
  const obsReleaseIso = `${dt}T12:30:00.000Z`;
  const retrievedMs = Date.parse(retrievedAtIso) || Date.now();
  const availIso = new Date(Math.max(Date.parse(obsReleaseIso), retrievedMs)).toISOString();

  return {
    ok: true,
    timePeriod: `${year}-${q}`,
    value: val,
    candidates: [
      {
        indicatorId: 'GDP_QOQ_SAAR',
        value: val,
        releaseTimestamp: obsReleaseIso,
        publicationTimestamp: obsReleaseIso,
        availabilityTimestamp: availIso,
        observationPeriod: `${year}-${q}`,
        dataVintage: dt,
        sourceId: 'SRC-BEA',
        sourceVersion: 'bea-nipa-t10101-q',
        timezone: 'America/New_York',
        dataFrequency: 'QUARTERLY',
        unit: '%',
        auditDetails: {
          classification: 'OFFICIAL_NATIONAL_ACCOUNTS',
          datasetName: 'NIPA',
          tableName: String(gdpRow.TableName || 'T10101'),
          seriesCode: gdpRow.SeriesCode ?? null,
          lineNumber: String(gdpRow.LineNumber),
          lineDescription: gdpRow.LineDescription ?? null,
          timePeriod: tp,
          clUnit: gdpRow.CL_UNIT ?? null,
          unitMult: gdpRow.UNIT_MULT ?? null,
          rowsInspected: validGdpRows.length,
        },
      },
    ],
  };
}

function persistLiveObservationIfNew(
  candidate: ParsedObservationCandidate,
  actorId: string,
  actorRole: string
): { inserted: boolean; revised: boolean; dataId: string } {
  const existing = db
    .prepare(
      `SELECT data_id, original_release_value, release_timestamp, revision_history_json
       FROM emp009_macro_observations
       WHERE indicator_id = ? AND observation_period = ? AND source_id = ? AND is_demo = 0
       ORDER BY release_timestamp ASC
       LIMIT 1`
    )
    .get(candidate.indicatorId, candidate.observationPeriod, candidate.sourceId) as
    | {
        data_id: string;
        original_release_value: number;
        release_timestamp: string;
        revision_history_json: string;
      }
    | undefined;

  if (existing) {
    let history: Array<{ revisedValue?: number; revisionTimestamp?: string }> = [];
    try {
      const parsed = JSON.parse(existing.revision_history_json || '[]');
      if (Array.isArray(parsed)) history = parsed;
    } catch {
      history = [];
    }
    const latestValue =
      history.length > 0 && Number.isFinite(Number(history[history.length - 1]?.revisedValue))
        ? Number(history[history.length - 1].revisedValue)
        : Number(existing.original_release_value);

    if (Math.abs(latestValue - candidate.value) <= 1e-4) {
      return { inserted: false, revised: false, dataId: existing.data_id };
    }

    const candPubMs = Date.parse(candidate.publicationTimestamp);
    const origRelMs = Date.parse(existing.release_timestamp);
    const lastRevMs = history.reduce((max, h) => {
      const ms = h.revisionTimestamp ? Date.parse(h.revisionTimestamp) : 0;
      return Number.isFinite(ms) && ms > max ? ms : max;
    }, origRelMs);

    if (Number.isFinite(candPubMs) && candPubMs > origRelMs && candPubMs > lastRevMs) {
      appendObservationRevision(
        {
          dataId: existing.data_id,
          revisedValue: candidate.value,
          revisionTimestamp: candidate.publicationTimestamp,
          vintageDate: candidate.dataVintage,
          reason: `Official source revision detected from ${candidate.sourceId} (${latestValue} -> ${candidate.value})`,
          sourceVersion: candidate.sourceVersion,
        },
        actorId,
        actorRole
      );
      if (candidate.auditDetails) {
        appendEmp009Audit(actorId, actorRole, 'OFFICIAL_SOURCE_REVISION_RECORDED', 'emp009_macro_observations', existing.data_id, {
          indicatorId: candidate.indicatorId,
          sourceId: candidate.sourceId,
          observationPeriod: candidate.observationPeriod,
          previousValue: latestValue,
          revisedValue: candidate.value,
          ...candidate.auditDetails,
        });
      }
      return { inserted: false, revised: true, dataId: existing.data_id };
    }

    return { inserted: false, revised: false, dataId: existing.data_id };
  }

  const { auditDetails, ...observationFields } = candidate;
  const ing = ingestMacroObservation(
    {
      ...observationFields,
      dataStatus: 'VERIFIED',
      isDemo: false,
      isEstimate: false,
    },
    actorId,
    actorRole
  );
  if (auditDetails) {
    appendEmp009Audit(actorId, actorRole, 'OFFICIAL_SOURCE_PROVENANCE_RECORDED', 'emp009_macro_observations', ing.dataId, {
      indicatorId: candidate.indicatorId,
      sourceId: candidate.sourceId,
      observationPeriod: candidate.observationPeriod,
      value: candidate.value,
      unit: candidate.unit,
      ...auditDetails,
    });
  }
  return { inserted: true, revised: false, dataId: ing.dataId };
}

function parseFedH15Csv(csvText: string): ParsedObservationCandidate[] {
  const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const headerIdx = lines.findIndex((l) => l.startsWith('"Time Period"') || l.startsWith('Time Period,'));
  if (headerIdx < 0 || headerIdx + 1 >= lines.length) return [];
  const cols = lines[headerIdx].split(',').map((c) => c.replace(/^"|"$/g, '').trim());
  const y10Idx = cols.indexOf('RIFLGFCY10_N.B');
  const y2Idx = cols.indexOf('RIFLGFCY02_N.B');
  const latestLine = lines[lines.length - 1];
  const cells = latestLine.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
  const obsDate = cells[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(obsDate)) return [];

  const out: ParsedObservationCandidate[] = [];
  if (y10Idx > 0) {
    const val = Number.parseFloat(cells[y10Idx]);
    if (Number.isFinite(val)) {
      out.push({
        indicatorId: 'US10Y_NOMINAL',
        value: val,
        releaseTimestamp: `${obsDate}T21:15:00Z`,
        publicationTimestamp: `${obsDate}T21:15:00Z`,
        availabilityTimestamp: `${obsDate}T21:16:00Z`,
        observationPeriod: obsDate,
        dataVintage: obsDate,
        sourceId: 'SRC-FED',
        sourceVersion: 'fed-h15-ddp-csv',
        timezone: 'America/New_York',
        dataFrequency: 'DAILY',
        unit: '%',
      });
    }
  }
  if (y2Idx > 0) {
    const val = Number.parseFloat(cells[y2Idx]);
    if (Number.isFinite(val)) {
      out.push({
        indicatorId: 'US2Y_NOMINAL',
        value: val,
        releaseTimestamp: `${obsDate}T21:15:00Z`,
        publicationTimestamp: `${obsDate}T21:15:00Z`,
        availabilityTimestamp: `${obsDate}T21:16:00Z`,
        observationPeriod: obsDate,
        dataVintage: obsDate,
        sourceId: 'SRC-FED',
        sourceVersion: 'fed-h15-ddp-csv',
        timezone: 'America/New_York',
        dataFrequency: 'DAILY',
        unit: '%',
      });
    }
  }
  return out;
}

export async function probeEmp009Adapter(
  sourceId: string,
  actorId: string,
  actorRole: string
): Promise<{
  sourceId: string;
  httpStatus: number;
  outcome: 'OFFLINE_BLOCKED' | 'CREDENTIALS_MISSING' | 'OPTIONAL_UNCONFIGURED' | 'SUCCESS' | 'HTTP_ERROR' | 'SCHEMA_INVALID';
  connectionStatus: ConnectionStatus;
  offlineBuildMode: boolean;
  recordsIngested: number;
  recordsRevised?: number;
  message: string;
}> {
  ensureEmp009Database();
  const row = db.prepare(`SELECT * FROM emp009_sources WHERE source_id = ?`).get(sourceId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new Error(`Unknown sourceId: ${sourceId}`);
  }

  const now = new Date().toISOString();
  const logId = `LOG009-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const offline = isOfflineBuildMode();
  const rawEnvKeyName = row.env_key_name ? String(row.env_key_name) : null;
  const effectiveKeyLabel = getEffectiveEnvKeyLabel(sourceId, rawEnvKeyName);
  const endpoint = String(row.endpoint_template);
  const secret = resolveCredentialForSource(sourceId, rawEnvKeyName);

  // 1. Respect OFFLINE_BUILD_MODE strictly
  if (offline) {
    const credsOk = hasCredentialForSource(sourceId, rawEnvKeyName);
    const nextStatus: ConnectionStatus = credsOk && Boolean(row.requires_credentials) ? 'CONFIGURED_OFFLINE' : 'NOT_CONNECTED';
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'OFFLINE_BLOCKED', 0, 'OFFLINE_BUILD_MODE = true: outbound request blocked by institutional setting.', 0, ?, ?)`
    ).run(logId, sourceId, redactSensitiveUrl(endpoint), actorId, now);

    db.prepare(
      `UPDATE emp009_sources
       SET connection_status = ?, last_retrieval_at = ?, last_http_status = 0, last_outcome = 'OFFLINE_BLOCKED', updated_at = ?
       WHERE source_id = ?`
    ).run(nextStatus, now, now, sourceId);

    appendEmp009Audit(actorId, actorRole, 'SOURCE_PROBE_OFFLINE_BLOCKED', 'emp009_sources', sourceId, { offline: true });

    return {
      sourceId,
      httpStatus: 0,
      outcome: 'OFFLINE_BLOCKED',
      connectionStatus: nextStatus,
      offlineBuildMode: true,
      recordsIngested: 0,
      message: 'OFFLINE_BUILD_MODE = true: outbound HTTP probe blocked; external source remains NOT_CONNECTED / CONFIGURED_OFFLINE.',
    };
  }

  // 2a. Optional WGC source without token is honestly OPTIONAL_UNCONFIGURED (never a blocking failure or fabricated success)
  if (sourceId === 'SRC-WGC' && !secret) {
    const optionalMsg =
      'SRC-WGC is OPTIONAL (WGC_DATA_TOKEN not configured). Quarterly WGC/Metals Focus demand estimates remain explicitly MISSING; free official holdings are provided by SRC-IMF-IFS and SRC-UST-GOLD.';
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'OPTIONAL_UNCONFIGURED', 0, ?, 0, ?, ?)`
    ).run(logId, sourceId, redactSensitiveUrl(endpoint), optionalMsg, actorId, now);

    db.prepare(
      `UPDATE emp009_sources
       SET connection_status = 'NOT_CONNECTED', last_retrieval_at = ?, last_http_status = 0, last_outcome = 'OPTIONAL_UNCONFIGURED', updated_at = ?
       WHERE source_id = ?`
    ).run(now, now, sourceId);

    appendEmp009Audit(actorId, actorRole, 'OPTIONAL_SOURCE_UNCONFIGURED', 'emp009_sources', sourceId, {
      isOptional: true,
      tokenConfigured: false,
    });

    return {
      sourceId,
      httpStatus: 0,
      outcome: 'OPTIONAL_UNCONFIGURED',
      connectionStatus: 'NOT_CONNECTED',
      offlineBuildMode: false,
      recordsIngested: 0,
      recordsRevised: 0,
      message: optionalMsg,
    };
  }

  // 2b. Enforce credentials check when required (SRC-MARKET falls back cleanly to Unified XAUUSD Hub when optional key is absent)
  if (Boolean(row.requires_credentials) && !secret) {
    if (sourceId === 'SRC-MARKET') {
      try {
        const { getUnifiedXauusdQuote } = await import('../../../server/engines/unifiedMarketDataHub.ts');
        const q = await getUnifiedXauusdQuote({ forceRefresh: true });
        if (q.mid > 0 && !q.isStoredFallback) {
          const tsIso = q.timestamp || now;
          const availIso = new Date(Math.max(Date.parse(tsIso) || 0, Date.parse(now))).toISOString();
          const dt = tsIso.slice(0, 10);
          let ingested = 0;
          try {
            const saved = persistLiveObservationIfNew(
              {
                indicatorId: 'XAUUSD_SPOT',
                value: q.mid,
                releaseTimestamp: tsIso,
                publicationTimestamp: tsIso,
                availabilityTimestamp: availIso,
                observationPeriod: dt,
                dataVintage: dt,
                sourceId: 'SRC-MARKET',
                sourceVersion: q.primaryStatus === 'CONNECTED' ? 'deriv-ws' : 'unified-xauusd-hub',
                timezone: 'UTC',
                dataFrequency: 'DAILY',
                unit: 'USD/OZ',
              },
              actorId,
              actorRole
            );
            if (saved.inserted) ingested += 1;
          } catch (ingestErr) {
            console.warn('EMP-009 SRC-MARKET live observation ingest skipped:', ingestErr instanceof Error ? ingestErr.message : String(ingestErr));
          }
          db.prepare(
            `INSERT INTO emp009_source_retrieval_logs
             (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
             VALUES (?, ?, 'unified://xauusd-market-hub', 200, 'SUCCESS', ?, NULL, ?, ?, ?)`
          ).run(logId, sourceId, ingested, q.latencyMs ?? 0, actorId, now);
          db.prepare(
            `UPDATE emp009_sources
             SET connection_status = 'CONNECTED', last_retrieval_at = ?, last_http_status = 200, last_outcome = 'SUCCESS', updated_at = ?
             WHERE source_id = ?`
          ).run(now, now, sourceId);
          return {
            sourceId,
            httpStatus: 200,
            outcome: 'SUCCESS',
            connectionStatus: 'CONNECTED',
            offlineBuildMode: false,
            recordsIngested: ingested,
            message: `SRC-MARKET connected via Unified XAUUSD Hub (${q.dataSource} @ $${q.mid}); Twelve Data key optional.`,
          };
        }
      } catch {
        // Fall through to honest CREDENTIALS_MISSING if live hub is unreachable
      }
    }
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'CREDENTIALS_MISSING', 0, ?, 0, ?, ?)`
    ).run(logId, sourceId, redactSensitiveUrl(endpoint), `Missing server-side credential (${effectiveKeyLabel || 'ADMIN_CONFIGURED'})`, actorId, now);

    db.prepare(
      `UPDATE emp009_sources
       SET connection_status = 'NOT_CONNECTED', last_retrieval_at = ?, last_http_status = 0, last_outcome = 'CREDENTIALS_MISSING', updated_at = ?
       WHERE source_id = ?`
    ).run(now, now, sourceId);

    return {
      sourceId,
      httpStatus: 0,
      outcome: 'CREDENTIALS_MISSING',
      connectionStatus: 'NOT_CONNECTED',
      offlineBuildMode: false,
      recordsIngested: 0,
      message: `Missing required credential (${effectiveKeyLabel || 'ADMIN_CONFIGURED'}). Connection remains NOT_CONNECTED.`,
    };
  }

  // 3. Real SSRF-validated outbound probe when OFFLINE_BUILD_MODE = false
  assertSafeAdapterUrl(endpoint);
  const built = buildProviderRequest(sourceId, endpoint, secret);
  assertSafeAdapterUrl(built.url);

  const start = Date.now();
  try {
    const res = await fetchWithResilience(
      `EMP009_${sourceId}`,
      built.url,
      {
        method: built.method,
        headers: built.headers,
        body: built.body,
      },
      {
        timeoutMs: sourceId === 'SRC-GLOBAL-CB' ? 6000 : 9000,
        maxRetries: sourceId === 'SRC-GLOBAL-CB' ? 1 : 2,
        dedupKey: built.method === 'GET' ? `EMP009:${sourceId}:${built.redactedUrl}` : undefined,
        extraSecretToRedact: secret,
        circuitBreaker: { failureThreshold: 3, cooldownMs: 30_000 },
      }
    );
    const latency = res.latencyMs || Date.now() - start;
    if (!res.response) {
      throw new Error(res.error || 'Upstream connection failed');
    }
    const resp = res.response;
    const text = res.text;
    const ct = resp.headers.get('content-type') || '';

    let outcome: 'SUCCESS' | 'HTTP_ERROR' | 'SCHEMA_INVALID' = resp.ok ? 'SUCCESS' : 'HTTP_ERROR';
    let nextStatus: ConnectionStatus = resp.ok ? 'CONNECTED' : 'DEGRADED';
    let message = resp.ok
      ? `Live endpoint reachable (HTTP ${resp.status}).`
      : resp.status === 429
      ? 'Upstream rate limit exceeded (HTTP 429).'
      : `Endpoint returned HTTP ${resp.status}.`;
    const candidates: ParsedObservationCandidate[] = [];

    if (resp.ok) {
      if (!text || text.trim().length === 0) {
        outcome = 'SCHEMA_INVALID';
        nextStatus = 'DEGRADED';
        message = 'Empty response body from upstream provider.';
      } else if (sourceId === 'SRC-ETF') {
        if (ct.includes('application/pdf') || text.startsWith('%PDF')) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'SPDR Gold Shares returned PDF binary rather than parseable JSON/CSV data.';
        } else if (ct.includes('text/html') || text.trim().startsWith('<')) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'SPDR Gold Shares returned HTML page instead of JSON/CSV data.';
        } else if (ct.includes('application/json') || text.trim().startsWith('{')) {
          try {
            const parsed = parseSpdrGoldSharesJson(text, now);
            candidates.push(...parsed.candidates);
            message = `SPDR Gold Shares (GLD) official JSON API parsed (${parsed.asOfDate}, ${parsed.totalTonnes} tonnes, owner=${parsed.dataOwner}).`;
          } catch (err) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = err instanceof Error ? err.message : 'SPDR Gold Shares JSON parsing failed.';
          }
        } else {
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          const hasCsvHeader = lines.some((l) => /date/i.test(l) && /tonnes|ounces|gld/i.test(l));
          if (!hasCsvHeader || lines.length < 2) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = 'SPDR Gold Shares CSV missing expected Date/Tonnes headers.';
          } else {
            const cols = lines[0].split(',').map((c) => c.trim().toLowerCase());
            const dateIdx = cols.findIndex((c) => c.includes('date'));
            const tonnesIdx = cols.findIndex((c) => c.includes('tonnes'));
            const lastRow = lines[lines.length - 1].split(',');
            const dVal = dateIdx >= 0 ? lastRow[dateIdx]?.trim() : '';
            const tVal = tonnesIdx >= 0 ? Number.parseFloat(lastRow[tonnesIdx] || '') : NaN;
            if (dVal && Number.isFinite(tVal)) {
              const isoDate = dVal.slice(0, 10);
              candidates.push({
                indicatorId: 'ETF_GOLD_HOLDINGS',
                value: tVal,
                releaseTimestamp: `${isoDate}T21:30:00Z`,
                publicationTimestamp: `${isoDate}T21:30:00Z`,
                availabilityTimestamp: `${isoDate}T21:35:00Z`,
                observationPeriod: isoDate,
                dataVintage: isoDate,
                sourceId: 'SRC-ETF',
                sourceVersion: 'spdr-gld-csv',
                timezone: 'America/New_York',
                dataFrequency: 'DAILY',
                unit: 'TONNES',
              });
            }
          }
        }
      } else if (sourceId === 'SRC-FED') {
        if (!text.includes('<rdf:RDF') && !text.includes('<rss') && !text.includes('<item') && !text.includes('<channel')) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'Federal Reserve H.15 feed failed XML/RSS schema validation.';
        } else {
          // Also retrieve official H.15 CMT yield table CSV from www.federalreserve.gov when reachable
          try {
            const h15CsvRes = await fetch(
              'https://www.federalreserve.gov/datadownload/Output.aspx?rel=H15&series=bf17364827e38702b42a58cf8eaa3f78&lastobs=5&from=&to=&filetype=csv&label=include&layout=seriescolumn',
              { headers: { 'User-Agent': 'SupremeGold-EMP009/3.0', Accept: 'text/csv' }, signal: AbortSignal.timeout(8000) }
            );
            if (h15CsvRes.ok) {
              const csvText = await h15CsvRes.text();
              candidates.push(...parseFedH15Csv(csvText));
            }
          } catch {
            // H.15 RSS XML already validated cleanly
          }
        }
      } else if (sourceId === 'SRC-TREASURY') {
        try {
          const parsed = JSON.parse(text) as { data?: Array<Record<string, string>> };
          if (!Array.isArray(parsed?.data)) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = 'Treasury Fiscal Data payload missing data[] array.';
          } else {
            const notesRow = parsed.data.find((r) => r.security_desc === 'Treasury Notes');
            if (notesRow?.avg_interest_rate_amt && notesRow?.record_date) {
              const val = Number.parseFloat(notesRow.avg_interest_rate_amt);
              if (Number.isFinite(val)) {
                const recDate = notesRow.record_date.slice(0, 10);
                candidates.push({
                  indicatorId: 'US10Y_NOMINAL',
                  value: val,
                  releaseTimestamp: `${recDate}T20:30:00Z`,
                  publicationTimestamp: `${recDate}T20:30:00Z`,
                  availabilityTimestamp: `${recDate}T20:35:00Z`,
                  observationPeriod: recDate.slice(0, 7),
                  dataVintage: recDate,
                  sourceId: 'SRC-TREASURY',
                  sourceVersion: 'v2-fiscal-data',
                  timezone: 'America/New_York',
                  dataFrequency: 'MONTHLY',
                  unit: '%',
                });
              }
            }
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'Treasury Fiscal Data payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-CFTC') {
        try {
          const parsed = JSON.parse(text) as Array<Record<string, string | number>>;
          if (!Array.isArray(parsed)) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = 'CFTC Socrata payload is not a valid JSON array.';
          } else {
            const comexRow = parsed.find((r) => String(r.market_and_exchange_names || '').includes('GOLD - COMMODITY EXCHANGE INC.'));
            if (comexRow) {
              const longPos = Number(comexRow.noncomm_positions_long_all || 0);
              const shortPos = Number(comexRow.noncomm_positions_short_all || 0);
              const netPos = longPos - shortPos;
              const repDateStr = String(comexRow.report_date_as_yyyy_mm_dd || '').slice(0, 10);
              if (Number.isFinite(netPos) && /^\d{4}-\d{2}-\d{2}$/.test(repDateStr)) {
                candidates.push({
                  indicatorId: 'COT_MM_NET_POS',
                  value: netPos,
                  releaseTimestamp: `${repDateStr}T19:30:00Z`,
                  publicationTimestamp: `${repDateStr}T19:30:00Z`,
                  availabilityTimestamp: `${repDateStr}T19:31:00Z`,
                  observationPeriod: repDateStr,
                  dataVintage: repDateStr,
                  sourceId: 'SRC-CFTC',
                  sourceVersion: 'socrata-6dca-aqww',
                  timezone: 'America/New_York',
                  dataFrequency: 'WEEKLY',
                  unit: 'CONTRACTS',
                });
              }
            }
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'CFTC Socrata payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-FRED') {
        try {
          const parsed = JSON.parse(text) as { error_code?: number; error_message?: string; observations?: Array<{ date?: string; value?: string }> };
          if (parsed?.error_code || !Array.isArray(parsed?.observations)) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = parsed?.error_message ? `FRED error: ${parsed.error_message}` : 'FRED payload missing observations[] array.';
          } else {
            const validObs = parsed.observations.find((o) => o.date && o.value && o.value !== '.' && Number.isFinite(Number(o.value)));
            if (!validObs) {
              outcome = 'SCHEMA_INVALID';
              nextStatus = 'DEGRADED';
              message = 'FRED observations[] contained no numeric values.';
            } else {
              const dt = String(validObs.date).slice(0, 10);
              candidates.push({
                indicatorId: 'TIPS_10Y_REAL',
                value: Number(validObs.value),
                releaseTimestamp: `${dt}T21:00:00Z`,
                publicationTimestamp: `${dt}T21:00:00Z`,
                availabilityTimestamp: `${dt}T21:05:00Z`,
                observationPeriod: dt,
                dataVintage: dt,
                sourceId: 'SRC-FRED',
                sourceVersion: 'fred-api-v1',
                timezone: 'America/New_York',
                dataFrequency: 'DAILY',
                unit: '%',
              });
            }
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'FRED payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-BEA') {
        try {
          let beaParsed = parseBeaNipaJson(text, secret, now);
          // Official BEA NIPA safeguard: if Year=LAST5 triggers "Error retrieving NIPA data", retry once with explicit completed years
          if (!beaParsed.ok && beaParsed.isRetryableNipaRetrievalError) {
            const retryUrl = new URL(built.url);
            const curYear = new Date().getUTCFullYear();
            const explicitYears = Array.from({ length: 5 }, (_, idx) => curYear - 5 + idx).join(',');
            retryUrl.searchParams.set('Year', explicitYears);
            assertSafeAdapterUrl(retryUrl.toString());
            const retryRes = await fetchWithResilience(
              `EMP009_${sourceId}_RETRY`,
              retryUrl.toString(),
              { method: 'GET', headers: built.headers },
              {
                timeoutMs: 9000,
                maxRetries: 1,
                extraSecretToRedact: secret,
                circuitBreaker: { failureThreshold: 3, cooldownMs: 30_000 },
              }
            );
            if (retryRes.response?.ok && retryRes.text) {
              beaParsed = parseBeaNipaJson(retryRes.text, secret, now);
            }
          }

          if (!beaParsed.ok) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = beaParsed.errorMessage;
          } else {
            candidates.push(...beaParsed.candidates);
            message = `BEA NIPA T10101 parsed latest quarterly GDP (${beaParsed.timePeriod}: ${beaParsed.value}%).`;
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'BEA payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-BLS') {
        try {
          const parsed = JSON.parse(text) as { status?: string; message?: string[]; Results?: { series?: Array<{ seriesID?: string; data?: Array<{ year?: string; period?: string; value?: string }> }> } };
          if (parsed?.status !== 'REQUEST_SUCCEEDED' || !Array.isArray(parsed?.Results?.series)) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = `BLS v2 request failed schema/status validation (${parsed?.status || 'UNKNOWN'}).`;
          } else {
            const unempSeries = parsed.Results.series.find((s) => s.seriesID === 'LNS14000000');
            const latestUnemp = unempSeries?.data?.[0];
            if (latestUnemp?.year && latestUnemp?.period?.startsWith('M') && latestUnemp?.value) {
              const month = latestUnemp.period.slice(1).padStart(2, '0');
              const val = Number.parseFloat(latestUnemp.value);
              if (Number.isFinite(val) && month !== '13') {
                const dt = `${latestUnemp.year}-${month}-01`;
                candidates.push({
                  indicatorId: 'UNEMP_RATE',
                  value: val,
                  releaseTimestamp: `${dt}T13:30:00Z`,
                  publicationTimestamp: `${dt}T13:30:00Z`,
                  availabilityTimestamp: `${dt}T13:31:00Z`,
                  observationPeriod: `${latestUnemp.year}-${month}`,
                  dataVintage: dt,
                  sourceId: 'SRC-BLS',
                  sourceVersion: 'bls-v2',
                  timezone: 'America/New_York',
                  dataFrequency: 'MONTHLY',
                  unit: '%',
                });
              }
            }
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'BLS v2 payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-MARKET') {
        try {
          const parsed = JSON.parse(text) as { status?: string; code?: number; message?: string; values?: Array<{ datetime?: string; close?: string }> };
          if (parsed?.status === 'error' || !Array.isArray(parsed?.values) || parsed.values.length === 0) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = parsed?.message ? `Market provider error: ${redactErrorSecret(parsed.message, secret)}` : 'Twelve Data payload missing values[] array.';
          } else {
            const latestBar = parsed.values[0];
            const val = Number.parseFloat(String(latestBar?.close || ''));
            const dt = String(latestBar?.datetime || '').slice(0, 10);
            if (Number.isFinite(val) && /^\d{4}-\d{2}-\d{2}$/.test(dt)) {
              candidates.push({
                indicatorId: 'XAUUSD_SPOT',
                value: val,
                releaseTimestamp: `${dt}T21:00:00Z`,
                publicationTimestamp: `${dt}T21:00:00Z`,
                availabilityTimestamp: `${dt}T21:01:00Z`,
                observationPeriod: dt,
                dataVintage: dt,
                sourceId: 'SRC-MARKET',
                sourceVersion: 'twelvedata-v1',
                timezone: 'UTC',
                dataFrequency: 'DAILY',
                unit: 'USD/OZ',
              });
            }
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'Market provider payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-GLOBAL-CB') {
        try {
          const parsed = JSON.parse(text) as { dataSets?: Array<{ series?: Record<string, { observations?: Record<string, Array<number>> }> }>; structure?: { dimensions?: { observation?: Array<{ values?: Array<{ id?: string }> }> } } };
          const seriesObj = parsed?.dataSets?.[0]?.series;
          if (!seriesObj || typeof seriesObj !== 'object') {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = 'ECB SDMX JSON payload missing dataSets[0].series.';
          } else {
            const firstKey = Object.keys(seriesObj)[0];
            const obsMap = firstKey ? seriesObj[firstKey]?.observations : undefined;
            const obsDates = parsed?.structure?.dimensions?.observation?.[0]?.values || [];
            if (obsMap) {
              const keys = Object.keys(obsMap).sort((a, b) => Number(a) - Number(b));
              const lastIdx = keys[keys.length - 1];
              const rateVal = lastIdx !== undefined ? Number(obsMap[lastIdx]?.[0]) : NaN;
              const dateId = lastIdx !== undefined ? obsDates[Number(lastIdx)]?.id : undefined;
              if (Number.isFinite(rateVal) && dateId) {
                const isoDate = dateId.length === 7 ? `${dateId}-01` : dateId.slice(0, 10);
                candidates.push({
                  indicatorId: 'ECB_DFR_RATE',
                  value: rateVal,
                  releaseTimestamp: `${isoDate}T13:15:00Z`,
                  publicationTimestamp: `${isoDate}T13:15:00Z`,
                  availabilityTimestamp: `${isoDate}T13:16:00Z`,
                  observationPeriod: dateId.slice(0, 7),
                  dataVintage: isoDate,
                  sourceId: 'SRC-GLOBAL-CB',
                  sourceVersion: 'ecb-sdmx-v1',
                  timezone: 'Europe/Frankfurt',
                  dataFrequency: 'MONTHLY',
                  unit: '%',
                });
              }
            }
          }
        } catch {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'ECB SDMX payload is not valid JSON.';
        }
      } else if (sourceId === 'SRC-IMF-IFS') {
        try {
          const parsed = parseImfGoldReservesXml(text, now);
          if (parsed.candidates.length === 0) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = 'IMF International Liquidity XML returned zero valid FTO gold reserve series.';
          } else {
            candidates.push(...parsed.candidates);
            message = `IMF IL (RGV_REVS.FTO) parsed ${parsed.countriesParsed.length} countries${parsed.deltaPeriod ? ` + MoM delta (${parsed.deltaPeriod}, ${parsed.deltaPanelCountries.length} reporting)` : ''}.`;
          }
        } catch (err) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = err instanceof Error ? err.message : 'IMF SDMX XML parsing failed.';
        }
      } else if (sourceId === 'SRC-UST-GOLD') {
        try {
          const parsed = parseUsTreasuryGoldReserveJson(text, now);
          candidates.push(...parsed.candidates);
          message = `U.S. Treasury gold reserve parsed (${parsed.recordDate}, ${parsed.facilityCount} facilities, ${parsed.totalFineTroyOunces} FTO).`;
        } catch (err) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = err instanceof Error ? err.message : 'U.S. Treasury gold_reserve parsing failed.';
        }
      } else if (sourceId === 'SRC-WGC') {
        if (ct.includes('text/html') || text.trim().startsWith('<')) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'WGC Goldhub returned HTML portal page rather than structured JSON API feed.';
        } else {
          try {
            const parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object') {
              outcome = 'SCHEMA_INVALID';
              nextStatus = 'DEGRADED';
              message = 'WGC payload invalid JSON structure.';
            }
          } catch {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = 'WGC payload is not valid JSON.';
          }
        }
      }
    }

    let recordsIngested = 0;
    let recordsRevised = 0;
    if (outcome === 'SUCCESS' && candidates.length > 0) {
      for (const c of candidates) {
        const saved = persistLiveObservationIfNew(c, actorId, actorRole);
        if (saved.inserted) recordsIngested += 1;
        if (saved.revised) recordsRevised += 1;
      }
      if (recordsIngested > 0 || recordsRevised > 0) {
        message = `${message} Ingested ${recordsIngested} new verified observation(s)${recordsRevised > 0 ? `, recorded ${recordsRevised} official revision(s)` : ''}.`;
      } else {
        message = `${message} Live payload verified (${candidates.length} series checked, already up to date).`;
      }
    }

    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(logId, sourceId, built.redactedUrl, resp.status, outcome, recordsIngested, outcome === 'SUCCESS' ? null : message, latency, actorId, now);

    db.prepare(
      `UPDATE emp009_sources
       SET connection_status = ?, last_retrieval_at = ?, last_http_status = ?, last_outcome = ?, updated_at = ?
       WHERE source_id = ?`
    ).run(nextStatus, now, resp.status, outcome, now, sourceId);

    return {
      sourceId,
      httpStatus: resp.status,
      outcome,
      connectionStatus: nextStatus,
      offlineBuildMode: false,
      recordsIngested,
      recordsRevised,
      message,
    };
  } catch (err) {
    const latency = Date.now() - start;
    const rawMsg = err instanceof Error ? err.message : 'Network error';
    const errMsg = redactErrorSecret(rawMsg, secret);
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'HTTP_ERROR', 0, ?, ?, ?, ?)`
    ).run(logId, sourceId, built.redactedUrl, errMsg, latency, actorId, now);

    db.prepare(
      `UPDATE emp009_sources
       SET connection_status = 'NOT_CONNECTED', last_retrieval_at = ?, last_http_status = 0, last_outcome = 'HTTP_ERROR', updated_at = ?
       WHERE source_id = ?`
    ).run(now, now, sourceId);

    return {
      sourceId,
      httpStatus: 0,
      outcome: 'HTTP_ERROR',
      connectionStatus: 'NOT_CONNECTED',
      offlineBuildMode: false,
      recordsIngested: 0,
      message: `Live probe failed: ${errMsg}`,
    };
  }
}

export async function ingestPublicLiveObservations(
  actorId: string,
  actorRole: string
): Promise<{
  syncedSources: string[];
  degradedOrOfflineSources: string[];
  ingestedObservations: Array<{ indicatorId: string; sourceId: string; value: number; period: string; dataId: string }>;
  errors: Array<{ sourceId: string; error: string }>;
}> {
  ensureEmp009Database();
  const publicSourceIds = [
    'SRC-FED',
    'SRC-TREASURY',
    'SRC-CFTC',
    'SRC-MARKET',
    'SRC-ETF',
    'SRC-GLOBAL-CB',
    'SRC-IMF-IFS',
    'SRC-UST-GOLD',
  ];
  const syncedSources: string[] = [];
  const degradedOrOfflineSources: string[] = [];
  const errors: Array<{ sourceId: string; error: string }> = [];

  if (isOfflineBuildMode()) {
    for (const sid of publicSourceIds) {
      await probeEmp009Adapter(sid, actorId, actorRole);
      degradedOrOfflineSources.push(sid);
    }
    return { syncedSources, degradedOrOfflineSources, ingestedObservations: [], errors };
  }

  const startedAt = new Date().toISOString();
  for (const sid of publicSourceIds) {
    const res = await probeEmp009Adapter(sid, actorId, actorRole);
    if (res.connectionStatus === 'CONNECTED' && res.outcome === 'SUCCESS') {
      syncedSources.push(sid);
    } else {
      degradedOrOfflineSources.push(sid);
      errors.push({ sourceId: sid, error: res.message });
    }
  }

  const liveRows = db
    .prepare(
      `SELECT data_id, indicator_id, source_id, original_release_value, observation_period
       FROM emp009_macro_observations
       WHERE is_demo = 0 AND created_at >= ?
       ORDER BY created_at DESC`
    )
    .all(startedAt) as Array<{
    data_id: string;
    indicator_id: string;
    source_id: string;
    original_release_value: number;
    observation_period: string;
  }>;

  const ingestedObservations = liveRows.map((r) => ({
    indicatorId: r.indicator_id,
    sourceId: r.source_id,
    value: Number(r.original_release_value),
    period: r.observation_period,
    dataId: r.data_id,
  }));

  return { syncedSources, degradedOrOfflineSources, ingestedObservations, errors };
}
