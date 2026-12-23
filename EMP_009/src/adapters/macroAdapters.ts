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
import { ingestMacroObservation } from '../vintages/vintageStore.ts';

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'api.stlouisfed.org',
  'www.federalreserve.gov',
  'apps.bea.gov',
  'api.bls.gov',
  'api.fiscaldata.treasury.gov',
  'publicreporting.cftc.gov',
  'www.gold.org',
  'www.spdrgoldshares.com',
  'data-api.ecb.europa.eu',
  'api.twelvedata.com',
]);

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
    if (secret) url.searchParams.set('UserID', secret);
    if (!url.searchParams.has('method')) url.searchParams.set('method', 'GetData');
    if (!url.searchParams.has('DataSetName')) url.searchParams.set('DataSetName', 'NIPA');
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

interface ParsedObservationCandidate {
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
}

function persistLiveObservationIfNew(
  candidate: ParsedObservationCandidate,
  actorId: string,
  actorRole: string
): { inserted: boolean; dataId: string } {
  const existing = db
    .prepare(
      `SELECT data_id FROM emp009_macro_observations
       WHERE indicator_id = ? AND data_vintage = ? AND source_id = ? AND is_demo = 0
       LIMIT 1`
    )
    .get(candidate.indicatorId, candidate.dataVintage, candidate.sourceId) as { data_id: string } | undefined;

  if (existing) {
    return { inserted: false, dataId: existing.data_id };
  }

  const ing = ingestMacroObservation(
    {
      ...candidate,
      dataStatus: 'VERIFIED',
      isDemo: false,
      isEstimate: false,
    },
    actorId,
    actorRole
  );
  return { inserted: true, dataId: ing.dataId };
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
  outcome: 'OFFLINE_BLOCKED' | 'CREDENTIALS_MISSING' | 'SUCCESS' | 'HTTP_ERROR' | 'SCHEMA_INVALID';
  connectionStatus: ConnectionStatus;
  offlineBuildMode: boolean;
  recordsIngested: number;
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

  // 2. Enforce credentials check when required (SRC-MARKET falls back cleanly to Unified XAUUSD Hub when optional key is absent)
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
          message = 'SPDR Gold Shares returned PDF binary rather than parseable CSV archive (bot/disclaimer gate).';
        } else if (ct.includes('text/html') || text.trim().startsWith('<')) {
          outcome = 'SCHEMA_INVALID';
          nextStatus = 'DEGRADED';
          message = 'SPDR Gold Shares returned HTML page instead of CSV data.';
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
          const parsed = JSON.parse(text) as { BEAAPI?: { Error?: { APIErrorDescription?: string }; Results?: { Data?: Array<Record<string, string>> } } };
          const apiErr = parsed?.BEAAPI?.Error;
          const rowsData = parsed?.BEAAPI?.Results?.Data;
          if (apiErr || !Array.isArray(rowsData) || rowsData.length === 0) {
            outcome = 'SCHEMA_INVALID';
            nextStatus = 'DEGRADED';
            message = apiErr?.APIErrorDescription ? `BEA error: ${apiErr.APIErrorDescription}` : 'BEA payload missing BEAAPI.Results.Data[].';
          } else {
            const gdpRow = rowsData.find((r) => String(r.LineNumber) === '1' && r.DataValue && r.TimePeriod);
            if (gdpRow) {
              const val = Number.parseFloat(String(gdpRow.DataValue).replace(/,/g, ''));
              const tp = String(gdpRow.TimePeriod);
              const year = tp.slice(0, 4);
              const q = tp.slice(4);
              const qEnd = q === 'Q1' ? '03-31' : q === 'Q2' ? '06-30' : q === 'Q3' ? '09-30' : '12-31';
              const dt = `${year}-${qEnd}`;
              if (Number.isFinite(val)) {
                candidates.push({
                  indicatorId: 'GDP_QOQ_SAAR',
                  value: val,
                  releaseTimestamp: `${dt}T12:30:00Z`,
                  publicationTimestamp: `${dt}T12:30:00Z`,
                  availabilityTimestamp: `${dt}T12:31:00Z`,
                  observationPeriod: `${year}-${q}`,
                  dataVintage: dt,
                  sourceId: 'SRC-BEA',
                  sourceVersion: 'bea-nipa-v1',
                  timezone: 'America/New_York',
                  dataFrequency: 'QUARTERLY',
                  unit: '%',
                });
              }
            }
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
    if (outcome === 'SUCCESS' && candidates.length > 0) {
      for (const c of candidates) {
        const saved = persistLiveObservationIfNew(c, actorId, actorRole);
        if (saved.inserted) recordsIngested += 1;
      }
      if (recordsIngested > 0) {
        message = `${message} Ingested ${recordsIngested} new verified live observation(s).`;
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
  const publicSourceIds = ['SRC-FED', 'SRC-TREASURY', 'SRC-CFTC', 'SRC-MARKET', 'SRC-ETF', 'SRC-GLOBAL-CB'];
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
