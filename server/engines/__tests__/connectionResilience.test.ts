import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canAttemptServiceCall,
  classifyDataFreshness,
  fetchWithResilience,
  getResilienceHealthSnapshot,
  recordServiceFailure,
  recordServiceSuccess,
  redactUrlAndSecrets,
  resetCircuitBreakerForTest,
} from '../../utils/connectionResilience.ts';

describe('Connection Resilience Utility (Circuit Breaker, Retry, Redaction, Freshness)', () => {
  beforeEach(() => {
    resetCircuitBreakerForTest();
    vi.restoreAllMocks();
  });

  it('transitions circuit breaker CLOSED -> OPEN -> HALF_OPEN -> CLOSED cleanly', async () => {
    const key = 'TEST_SVC_CB';
    expect(canAttemptServiceCall(key, { failureThreshold: 2, cooldownMs: 40 }).allowed).toBe(true);

    recordServiceFailure(key, 'HTTP 503', 100, { failureThreshold: 2, cooldownMs: 40 });
    expect(canAttemptServiceCall(key, { failureThreshold: 2, cooldownMs: 40 }).state).toBe('CLOSED');

    recordServiceFailure(key, 'HTTP 503', 120, { failureThreshold: 2, cooldownMs: 40 });
    const blocked = canAttemptServiceCall(key, { failureThreshold: 2, cooldownMs: 40 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.state).toBe('OPEN');

    await new Promise((r) => setTimeout(r, 50));
    const halfOpen = canAttemptServiceCall(key, { failureThreshold: 2, cooldownMs: 40 });
    expect(halfOpen.allowed).toBe(true);
    expect(halfOpen.state).toBe('HALF_OPEN');

    recordServiceSuccess(key, 80, { failureThreshold: 2, cooldownMs: 40 });
    const snap = getResilienceHealthSnapshot().find((s) => s.serviceKey === key);
    expect(snap?.state).toBe('CLOSED');
    expect(snap?.consecutiveFailures).toBe(0);
    expect(snap?.totalSuccesses).toBe(1);
  });

  it('retries transient HTTP 503 and 429 Retry-After then succeeds', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response('temp unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const res = await fetchWithResilience('TEST_RETRY', 'https://example.invalid/data', {}, { maxRetries: 2, timeoutMs: 2000 });
    expect(res.ok).toBe(true);
    expect(res.attempts).toBe(3);
    expect(res.httpStatus).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('redacts secrets from query params, Bearer headers, Postgres URLs, and raw values', () => {
    const secret = 'SUPER_SECRET_KEY_123456';
    const raw = `GET https://api.example.com/v1?api_key=${secret}&UserID=abc&token=xyz Bearer eyJhbGciOiJIUzI1NiJ9.payload postgres://admin:TopSecretPass@host:5432/db raw=${secret}`;
    const cleaned = redactUrlAndSecrets(raw, secret);
    expect(cleaned).not.toContain(secret);
    expect(cleaned).not.toContain('TopSecretPass');
    expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(cleaned).toContain('***REDACTED***');
  });

  it('classifies data freshness strictly as LIVE, STALE, EXPIRED, or UNKNOWN', () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    expect(classifyDataFreshness('2026-12-23T11:59:30Z', 60, 240, now).state).toBe('LIVE');
    expect(classifyDataFreshness('2026-12-23T11:57:00Z', 60, 240, now).state).toBe('STALE');
    expect(classifyDataFreshness('2026-12-23T11:50:00Z', 60, 240, now).state).toBe('EXPIRED');
    expect(classifyDataFreshness(null, 60, 240, now).state).toBe('UNKNOWN');
  });
});
