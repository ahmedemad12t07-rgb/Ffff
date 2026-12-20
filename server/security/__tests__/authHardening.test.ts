import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { isValidCookieCsrfRequest } from '../../auth.ts';
import { registerApiRoutes } from '../../routes.ts';

async function requestJson(
  baseUrl: string,
  method: string,
  path: string,
  opts?: { body?: unknown; headers?: Record<string, string> }
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(opts?.headers || {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

describe('Helium Security Hardening Regression Suite', () => {
  let server: http.Server;
  let baseUrl: string;
  let adminToken: string;
  let adminUserId: string;
  const ownerEmail = 'ahmedemad12t07@gmail.com';
  const initialPassword = `SupGold!${crypto.randomBytes(6).toString('hex')}`;
  const rotatedPassword = `Rotated!${crypto.randomBytes(6).toString('hex')}`;

  beforeAll(async () => {
    initDatabase();
    db.prepare(`DELETE FROM user_sessions`).run();
    db.prepare(`DELETE FROM password_resets`).run();
    db.prepare(`DELETE FROM users`).run();

    const app = express();
    app.use(express.json());
    registerApiRoutes(app);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('does not expose ownerEmail and reports passwordlessOwnerEnabled as false', async () => {
    const res = await requestJson(baseUrl, 'GET', '/api/auth/status');
    expect(res.status).toBe(200);
    expect(res.data.passwordlessOwnerEnabled).toBe(false);
    expect('ownerEmail' in res.data).toBe(false);
    expect(res.data.initialized).toBe(false);
  });

  it('blocks anonymous POST /api/auth/owner-auto with 403 and no token', async () => {
    const res = await requestJson(baseUrl, 'POST', '/api/auth/owner-auto', {
      body: { rememberMe: true },
    });
    expect(res.status).toBe(403);
    expect(res.data.error_code).toBe('PASSWORDLESS_OWNER_DISABLED');
    expect(res.data.token).toBeUndefined();
  });

  it('requires a strong password during bootstrap even for the owner email', async () => {
    const bad = await requestJson(baseUrl, 'POST', '/api/auth/bootstrap', {
      body: { email: ownerEmail, fullName: 'Owner' },
    });
    expect(bad.status).toBe(400);

    const ok = await requestJson(baseUrl, 'POST', '/api/auth/bootstrap', {
      body: { email: ownerEmail, password: initialPassword, fullName: 'Owner' },
    });
    expect(ok.status).toBe(201);
    expect(typeof ok.data.token).toBe('string');
    adminToken = String(ok.data.token);
    adminUserId = String((ok.data.user as { id: string }).id);
  });

  it('rejects passwordless login for the owner email and accepts valid password', async () => {
    const noPass = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      body: { email: ownerEmail },
    });
    expect(noPass.status).toBe(401);
    expect(noPass.data.token).toBeUndefined();

    const wrongPass = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      body: { email: ownerEmail, password: 'WrongPassword123!' },
    });
    expect(wrongPass.status).toBe(401);

    const valid = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      body: { email: ownerEmail, password: initialPassword },
    });
    expect(valid.status).toBe(200);
    expect(typeof valid.data.token).toBe('string');
    adminToken = String(valid.data.token);
  });

  it('protects GET /api/mind-learning/pending-deltas with authentication', async () => {
    const unauth = await requestJson(baseUrl, 'GET', '/api/mind-learning/pending-deltas');
    expect(unauth.status).toBe(401);

    const authed = await requestJson(baseUrl, 'GET', '/api/mind-learning/pending-deltas', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(authed.status).toBe(200);
    expect(authed.data.status).toBe('ok');
  });

  it('revokes all existing active sessions after password reset', async () => {
    const rawToken = 'TESTRESETTOKEN01';
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    db.prepare(
      `INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
    ).run(`RST-TEST-${Date.now()}`, adminUserId, tokenHash, expiresAt, new Date().toISOString());

    const resetRes = await requestJson(baseUrl, 'POST', '/api/auth/reset', {
      body: { email: ownerEmail, token: rawToken, newPassword: rotatedPassword },
    });
    expect(resetRes.status).toBe(200);

    const meWithOldToken = await requestJson(baseUrl, 'GET', '/api/auth/me', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(meWithOldToken.status).toBe(401);

    const loginOld = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      body: { email: ownerEmail, password: initialPassword },
    });
    expect(loginOld.status).toBe(401);

    const loginNew = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      body: { email: ownerEmail, password: rotatedPassword },
    });
    expect(loginNew.status).toBe(200);
    adminToken = String(loginNew.data.token);
  });

  it('rejects localhost Origin fallback in CSRF check when NODE_ENV is production', () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const fakeReqLocal = {
        headers: {
          host: 'gold.example.com',
          origin: 'http://localhost:3000',
        },
      } as unknown as Parameters<typeof isValidCookieCsrfRequest>[0];
      expect(isValidCookieCsrfRequest(fakeReqLocal)).toBe(false);

      const fakeReqSameHost = {
        headers: {
          host: 'gold.example.com',
          origin: 'https://gold.example.com',
        },
      } as unknown as Parameters<typeof isValidCookieCsrfRequest>[0];
      expect(isValidCookieCsrfRequest(fakeReqSameHost)).toBe(true);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('never exposes internal_session_signing_key or deriv_api_token in GET /api/settings and blocks overwriting signing key', async () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO institution_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'TEST', ?)`
    ).run('internal_session_signing_key', JSON.stringify('secret-signing-value'), now);
    db.prepare(
      `INSERT OR REPLACE INTO institution_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'TEST', ?)`
    ).run('deriv_api_token', JSON.stringify('secret-deriv-token'), now);

    const getRes = await requestJson(baseUrl, 'GET', '/api/settings', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(getRes.status).toBe(200);
    const settings = (getRes.data.settings || {}) as Record<string, unknown>;
    expect('internal_session_signing_key' in settings).toBe(false);
    expect('deriv_api_token' in settings).toBe(false);

    const putRes = await requestJson(baseUrl, 'PUT', '/api/settings', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { internal_session_signing_key: 'attacker-controlled-key' },
    });
    expect(putRes.status).toBe(403);
    expect(putRes.data.error_code).toBe('PROTECTED_SETTING_FORBIDDEN');
  });
});
