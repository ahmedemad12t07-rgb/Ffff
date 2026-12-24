/**
 * Shared Connection Resilience & Freshness Utility
 * - Per-service Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN -> CLOSED)
 * - Timeout enforcement via AbortController
 * - Retry with Exponential Backoff + Jitter & HTTP 429 Retry-After support
 * - In-flight request deduplication (prevents duplicate upstream storms)
 * - Secret-safe URL/error redaction (never persists or logs API keys/tokens)
 * - Explicit data freshness classification (LIVE | STALE | EXPIRED | UNKNOWN)
 */

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerConfig {
  failureThreshold?: number;
  cooldownMs?: number;
}

export interface CircuitBreakerSnapshot {
  serviceKey: string;
  state: CircuitState;
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  openedUntil: string | null;
}

interface BreakerEntry {
  state: CircuitState;
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  openedUntilMs: number;
  failureThreshold: number;
  cooldownMs: number;
}

interface BufferedInFlightResponse {
  ok: boolean;
  status: number;
  headers: Array<[string, string]>;
  text: string;
}

const breakers = new Map<string, BreakerEntry>();
const inFlightRequests = new Map<string, Promise<BufferedInFlightResponse>>();

const SENSITIVE_PARAM_RE = /([?&](?:api[-_]?key|apikey|userid|token|registrationkey|secret|password|sig|signature|key)=)[^&\s"']+/gi;
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9\-._~+/=]{8,}/gi;
const PG_CREDS_RE = /(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi;

export function redactUrlAndSecrets(raw: string, extraSecret?: string | null): string {
  let cleaned = String(raw || '')
    .replace(SENSITIVE_PARAM_RE, '$1***REDACTED***')
    .replace(BEARER_RE, '$1***REDACTED***')
    .replace(PG_CREDS_RE, '$1***REDACTED***$2');
  if (extraSecret && extraSecret.length >= 4) {
    cleaned = cleaned.split(extraSecret).join('***REDACTED***');
  }
  return cleaned;
}

function getOrCreateBreaker(serviceKey: string, cfg?: CircuitBreakerConfig): BreakerEntry {
  const existing = breakers.get(serviceKey);
  if (existing) return existing;
  const entry: BreakerEntry = {
    state: 'CLOSED',
    consecutiveFailures: 0,
    totalSuccesses: 0,
    totalFailures: 0,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    lastLatencyMs: null,
    openedUntilMs: 0,
    failureThreshold: cfg?.failureThreshold ?? 3,
    cooldownMs: cfg?.cooldownMs ?? 30_000,
  };
  breakers.set(serviceKey, entry);
  return entry;
}

export function canAttemptServiceCall(serviceKey: string, cfg?: CircuitBreakerConfig): {
  allowed: boolean;
  state: CircuitState;
  retryAfterMs: number;
} {
  const b = getOrCreateBreaker(serviceKey, cfg);
  if (b.state === 'OPEN') {
    const remaining = b.openedUntilMs - Date.now();
    if (remaining <= 0) {
      b.state = 'HALF_OPEN';
      return { allowed: true, state: 'HALF_OPEN', retryAfterMs: 0 };
    }
    return { allowed: false, state: 'OPEN', retryAfterMs: remaining };
  }
  return { allowed: true, state: b.state, retryAfterMs: 0 };
}

export function recordServiceSuccess(serviceKey: string, latencyMs: number, cfg?: CircuitBreakerConfig): void {
  const b = getOrCreateBreaker(serviceKey, cfg);
  b.state = 'CLOSED';
  b.consecutiveFailures = 0;
  b.totalSuccesses += 1;
  b.openedUntilMs = 0;
  b.lastSuccessAt = new Date().toISOString();
  b.lastError = null;
  b.lastLatencyMs = Math.max(0, Math.round(latencyMs));
}

export function recordServiceFailure(
  serviceKey: string,
  errorMessage: string,
  latencyMs?: number,
  cfg?: CircuitBreakerConfig,
  extraSecret?: string | null
): void {
  const b = getOrCreateBreaker(serviceKey, cfg);
  const nowMs = Date.now();
  b.consecutiveFailures += 1;
  b.totalFailures += 1;
  b.lastFailureAt = new Date(nowMs).toISOString();
  b.lastError = redactUrlAndSecrets(errorMessage, extraSecret).slice(0, 400);
  if (typeof latencyMs === 'number') {
    b.lastLatencyMs = Math.max(0, Math.round(latencyMs));
  }
  if (b.consecutiveFailures >= b.failureThreshold || b.state === 'HALF_OPEN') {
    b.state = 'OPEN';
    b.openedUntilMs = nowMs + b.cooldownMs;
  }
}

export function getResilienceHealthSnapshot(): CircuitBreakerSnapshot[] {
  return Array.from(breakers.entries())
    .map(([serviceKey, b]) => ({
      serviceKey,
      state: b.state === 'OPEN' && Date.now() >= b.openedUntilMs ? 'HALF_OPEN' : b.state,
      consecutiveFailures: b.consecutiveFailures,
      totalSuccesses: b.totalSuccesses,
      totalFailures: b.totalFailures,
      lastSuccessAt: b.lastSuccessAt,
      lastFailureAt: b.lastFailureAt,
      lastError: b.lastError,
      lastLatencyMs: b.lastLatencyMs,
      openedUntil: b.state === 'OPEN' && b.openedUntilMs > 0 ? new Date(b.openedUntilMs).toISOString() : null,
    }))
    .sort((a, b) => a.serviceKey.localeCompare(b.serviceKey));
}

export function resetCircuitBreakerForTest(serviceKey?: string): void {
  if (serviceKey) {
    breakers.delete(serviceKey);
  } else {
    breakers.clear();
  }
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(10_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(10_000, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

export interface ResilientFetchOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  circuitBreaker?: CircuitBreakerConfig;
  dedupKey?: string;
  extraSecretToRedact?: string | null;
}

export interface ResilientFetchResult {
  ok: boolean;
  response: Response | null;
  text: string;
  httpStatus: number | null;
  latencyMs: number;
  attempts: number;
  circuitOpen: boolean;
  error: string | null;
}

export async function fetchWithResilience(
  serviceKey: string,
  url: string,
  init: RequestInit = {},
  options: ResilientFetchOptions = {}
): Promise<ResilientFetchResult> {
  const gate = canAttemptServiceCall(serviceKey, options.circuitBreaker);
  if (!gate.allowed) {
    return {
      ok: false,
      response: null,
      text: '',
      httpStatus: null,
      latencyMs: 0,
      attempts: 0,
      circuitOpen: true,
      error: `CIRCUIT_OPEN for ${serviceKey} (retry after ${Math.ceil(gate.retryAfterMs / 1000)}s)`,
    };
  }

  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRetries = options.maxRetries ?? 2;
  const baseBackoffMs = process.env.VITEST ? 5 : (options.baseBackoffMs ?? 350);
  const overallStart = Date.now();
  let lastHttp: number | null = null;
  let lastErr = 'Unknown network failure';

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const execFetch = async (): Promise<BufferedInFlightResponse> => {
        const rawResp = await fetch(url, { ...init, signal: controller.signal });
        const rawText = await rawResp.text().catch(() => '');
        return {
          ok: rawResp.ok,
          status: rawResp.status,
          headers: Array.from(rawResp.headers.entries()),
          text: rawText,
        };
      };
      const dedupKey = options.dedupKey && (init.method || 'GET').toUpperCase() === 'GET' ? options.dedupKey : null;
      let respPromise: Promise<BufferedInFlightResponse>;
      if (dedupKey && inFlightRequests.has(dedupKey)) {
        respPromise = inFlightRequests.get(dedupKey)!;
      } else {
        const rawPromise = execFetch();
        if (dedupKey) {
          inFlightRequests.set(dedupKey, rawPromise);
          rawPromise.finally(() => inFlightRequests.delete(dedupKey)).catch(() => undefined);
        }
        respPromise = rawPromise;
      }

      const buffered = await respPromise;
      clearTimeout(timer);
      const resp = new Response(buffered.status === 204 || buffered.status === 304 ? null : buffered.text, {
        status: buffered.status,
        headers: buffered.headers,
      });
      lastHttp = resp.status;
      const text = buffered.text;
      const latency = Date.now() - overallStart;

      if (buffered.ok) {
        recordServiceSuccess(serviceKey, latency, options.circuitBreaker);
        return {
          ok: true,
          response: resp,
          text,
          httpStatus: resp.status,
          latencyMs: latency,
          attempts: attempt,
          circuitOpen: false,
          error: null,
        };
      }

      lastErr = `HTTP ${resp.status}`;
      const isRetriableStatus = resp.status === 429 || resp.status >= 500;
      if (isRetriableStatus && attempt <= maxRetries) {
        const retryAfter = resp.status === 429 ? parseRetryAfterMs(resp.headers.get('retry-after')) : null;
        const backoff = retryAfter ?? Math.round(baseBackoffMs * Math.pow(2, attempt - 1) + Math.random() * 120);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      recordServiceFailure(serviceKey, lastErr, latency, options.circuitBreaker, options.extraSecretToRedact);
      return {
        ok: false,
        response: resp,
        text,
        httpStatus: resp.status,
        latencyMs: latency,
        attempts: attempt,
        circuitOpen: false,
        error: lastErr,
      };
    } catch (err) {
      clearTimeout(timer);
      const rawMsg = err instanceof Error ? err.message : 'Fetch error';
      lastErr = redactUrlAndSecrets(rawMsg, options.extraSecretToRedact);
      if (attempt <= maxRetries) {
        const backoff = Math.round(baseBackoffMs * Math.pow(2, attempt - 1) + Math.random() * 120);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
    }
  }

  const totalLatency = Date.now() - overallStart;
  recordServiceFailure(serviceKey, lastErr, totalLatency, options.circuitBreaker, options.extraSecretToRedact);
  return {
    ok: false,
    response: null,
    text: '',
    httpStatus: lastHttp,
    latencyMs: totalLatency,
    attempts: maxRetries + 1,
    circuitOpen: false,
    error: lastErr,
  };
}

export function classifyDataFreshness(
  timestampIso: string | null | undefined,
  maxLiveAgeSeconds: number,
  maxStaleAgeSeconds = maxLiveAgeSeconds * 4,
  nowMs = Date.now()
): { state: 'LIVE' | 'STALE' | 'EXPIRED' | 'UNKNOWN'; ageSeconds: number | null } {
  if (!timestampIso) return { state: 'UNKNOWN', ageSeconds: null };
  const parsedMs = Date.parse(timestampIso);
  if (!Number.isFinite(parsedMs)) return { state: 'UNKNOWN', ageSeconds: null };
  const ageSeconds = Math.max(0, Math.round((nowMs - parsedMs) / 1000));
  if (ageSeconds <= maxLiveAgeSeconds) return { state: 'LIVE', ageSeconds };
  if (ageSeconds <= maxStaleAgeSeconds) return { state: 'STALE', ageSeconds };
  return { state: 'EXPIRED', ageSeconds };
}
