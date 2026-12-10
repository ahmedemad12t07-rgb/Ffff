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
import { appendEmp009Audit, db, ensureEmp009Database } from '../database/db.ts';
import type { AdapterConfigSummary, ConnectionStatus } from '../core/types.ts';
import { adminSourceConfigSchema } from '../validation/schemas.ts';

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

function hasCredentialForSource(sourceId: string, envKeyName: string | null): boolean {
  if (!envKeyName) return true;
  if (sealedRuntimeCredentials.has(sourceId)) return true;
  const val = process.env[envKeyName]?.trim();
  return Boolean(val && val.length > 0);
}

export function listEmp009Adapters(): AdapterConfigSummary[] {
  ensureEmp009Database();
  const offline = isOfflineBuildMode();
  const rows = db.prepare(`SELECT * FROM emp009_sources ORDER BY source_id ASC`).all() as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const sourceId = String(row.source_id);
    const envKeyName = row.env_key_name ? String(row.env_key_name) : null;
    const credsOk = hasCredentialForSource(sourceId, envKeyName);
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
      envKeyName,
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
  const envKeyName = row.env_key_name ? String(row.env_key_name) : null;
  const endpoint = String(row.endpoint_template);

  // 1. Respect OFFLINE_BUILD_MODE strictly
  if (offline) {
    const credsOk = hasCredentialForSource(sourceId, envKeyName);
    const nextStatus: ConnectionStatus = credsOk && Boolean(row.requires_credentials) ? 'CONFIGURED_OFFLINE' : 'NOT_CONNECTED';
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'OFFLINE_BLOCKED', 0, 'OFFLINE_BUILD_MODE = true: outbound request blocked by institutional setting.', 0, ?, ?)`
    ).run(logId, sourceId, endpoint, actorId, now);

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
      message: 'OFFLINE_BUILD_MODE = true: outbound HTTP probe blocked; external source remains NOT_CONNECTED / CONFIGURED_OFFLINE.',
    };
  }

  // 2. Enforce credentials check when required
  if (Boolean(row.requires_credentials) && !hasCredentialForSource(sourceId, envKeyName)) {
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'CREDENTIALS_MISSING', 0, 'Missing server-side credential', 0, ?, ?)`
    ).run(logId, sourceId, endpoint, actorId, now);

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
      message: `Missing required credential (${envKeyName || 'ADMIN_CONFIGURED'}). Connection remains NOT_CONNECTED.`,
    };
  }

  // 3. Real SSRF-validated outbound probe when OFFLINE_BUILD_MODE = false
  assertSafeAdapterUrl(endpoint);
  const start = Date.now();
  try {
    const resp = await fetch(endpoint, { method: 'HEAD', signal: AbortSignal.timeout(6000) });
    const latency = Date.now() - start;
    const ok = resp.ok;
    const outcome = ok ? 'SUCCESS' : 'HTTP_ERROR';
    const nextStatus: ConnectionStatus = ok ? 'CONNECTED' : 'DEGRADED';

    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    ).run(logId, sourceId, endpoint, resp.status, outcome, ok ? null : `HTTP ${resp.status}`, latency, actorId, now);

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
      message: ok ? `Live endpoint reachable (HTTP ${resp.status}).` : `Endpoint returned HTTP ${resp.status}.`,
    };
  } catch (err) {
    const latency = Date.now() - start;
    const errMsg = err instanceof Error ? err.message : 'Network error';
    db.prepare(
      `INSERT INTO emp009_source_retrieval_logs
       (log_id, source_id, request_url_redacted, http_status, outcome, records_ingested, error_message, latency_ms, created_by, created_at)
       VALUES (?, ?, ?, 0, 'HTTP_ERROR', 0, ?, ?, ?, ?)`
    ).run(logId, sourceId, endpoint, errMsg, latency, actorId, now);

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
      message: `Live probe failed: ${errMsg}`,
    };
  }
}
