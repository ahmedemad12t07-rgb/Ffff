import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';
import { syncSessionToPostgres } from './persistence/postgresStore.ts';

export const ACCESS_TOKEN_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
export const REFRESH_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
export const REFRESH_COOKIE_NAME = 'sg_refresh_token';

let cachedSigningSecret: string | null = null;

export const MIN_PRODUCTION_SESSION_SECRET_LENGTH = 32;

export function assertProductionSessionSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const isProd = env.NODE_ENV === 'production';
  const isTest = env.VITEST === 'true';
  const isOfflineBuild = env.OFFLINE_BUILD_MODE === 'true';
  if (!isProd || isTest || isOfflineBuild) {
    return env.SESSION_SECRET?.trim() || null;
  }
  const secret = env.SESSION_SECRET?.trim() || '';
  if (secret.length < MIN_PRODUCTION_SESSION_SECRET_LENGTH) {
    throw new Error(
      `FATAL: SESSION_SECRET must be set to at least ${MIN_PRODUCTION_SESSION_SECRET_LENGTH} characters in production (NODE_ENV=production). Generate one with: openssl rand -hex 32`
    );
  }
  return secret;
}

function getSessionSigningSecret(): string {
  const prodChecked = assertProductionSessionSecret();
  if (prodChecked) return prodChecked;
  if (cachedSigningSecret) return cachedSigningSecret;

  try {
    const existing = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'internal_session_signing_key'`)
      .get() as { value_json: string } | undefined;
    if (existing?.value_json) {
      const parsed = JSON.parse(existing.value_json);
      if (typeof parsed === 'string' && parsed.length >= 32) {
        cachedSigningSecret = parsed;
        return cachedSigningSecret;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO institution_settings (key, value_json, updated_by, updated_at)
       VALUES ('internal_session_signing_key', ?, 'SYSTEM_AUTH', ?)`
    ).run(JSON.stringify(generated), now);
    const reread = db
      .prepare(`SELECT value_json FROM institution_settings WHERE key = 'internal_session_signing_key'`)
      .get() as { value_json: string } | undefined;
    cachedSigningSecret = reread?.value_json ? (JSON.parse(reread.value_json) as string) : generated;
    return cachedSigningSecret;
  } catch {
    cachedSigningSecret = crypto.randomBytes(32).toString('hex');
    return cachedSigningSecret;
  }
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role_id: string;
  status: string;
  firebase_uid?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      permissions?: Set<string>;
      sessionId?: string;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, originalHash] = stored.split(':');
  if (!salt || !originalHash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(originalHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function signSessionToken(
  user: AuthUser,
  options?: { sessionId?: string; jti?: string; expiresAtMs?: number }
): string {
  const secret = getSessionSigningSecret();
  const payload = {
    uid: user.id,
    email: user.email,
    role: user.role_id,
    sid: options?.sessionId,
    jti: options?.jti,
    exp: options?.expiresAtMs ?? Date.now() + ACCESS_TOKEN_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(
  token: string
): { uid: string; email: string; role: string; sid?: string; jti?: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const secret = getSessionSigningSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      uid: string;
      email: string;
      role: string;
      sid?: string;
      jti?: string;
      exp: number;
    };
    if (!parsed.uid || !parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hashRefreshToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export async function syncSessionRecordToPostgres(sessionId: string): Promise<boolean> {
  const row = db
    .prepare(
      `SELECT id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at
       FROM user_sessions WHERE id = ?`
    )
    .get(sessionId) as
    | {
        id: string;
        user_id: string;
        refresh_token_hash: string;
        access_jti: string;
        remember_me: number;
        user_agent: string | null;
        expires_at: string;
        last_active_at: string;
        revoked_at: string | null;
        created_at: string;
      }
    | undefined;
  if (!row) return false;
  return await syncSessionToPostgres(row);
}

export function createPersistentSession(
  user: AuthUser,
  rememberMe = true,
  userAgent?: string | null,
  options?: { deferPostgresSync?: boolean }
): {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  expiresAt: string;
  refreshExpiresAt: string;
  syncPromise: Promise<boolean>;
} {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const sessionId = `SES-${nowMs}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const rawRefreshToken = crypto.randomBytes(32).toString('hex');
  const refreshHash = hashRefreshToken(rawRefreshToken);
  const accessJti = crypto.randomBytes(12).toString('hex');
  const accessExpMs = nowMs + ACCESS_TOKEN_TTL_MS;
  const refreshTtl = rememberMe ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS;
  const refreshExpiresAt = new Date(nowMs + refreshTtl).toISOString();

  db.prepare(
    `INSERT INTO user_sessions (
      id, user_id, refresh_token_hash, access_jti, remember_me, user_agent, expires_at, last_active_at, revoked_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  ).run(
    sessionId,
    user.id,
    refreshHash,
    accessJti,
    rememberMe ? 1 : 0,
    userAgent ? String(userAgent).slice(0, 240) : null,
    refreshExpiresAt,
    nowIso,
    nowIso
  );

  const syncPromise = options?.deferPostgresSync
    ? Promise.resolve(false)
    : syncSessionToPostgres({
        id: sessionId,
        user_id: user.id,
        refresh_token_hash: refreshHash,
        access_jti: accessJti,
        remember_me: rememberMe ? 1 : 0,
        user_agent: userAgent ? String(userAgent).slice(0, 240) : null,
        expires_at: refreshExpiresAt,
        last_active_at: nowIso,
        revoked_at: null,
        created_at: nowIso,
      });

  const accessToken = signSessionToken(user, { sessionId, jti: accessJti, expiresAtMs: accessExpMs });

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    sessionId,
    expiresAt: new Date(accessExpMs).toISOString(),
    refreshExpiresAt,
    syncPromise,
  };
}

export function rotateOrRefreshSession(
  rawRefreshToken: string,
  userAgent?: string | null
): {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  expiresAt: string;
  refreshExpiresAt: string;
  user: AuthUser;
  permissions: string[];
  syncPromise: Promise<boolean>;
} | null {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') return null;
  const refreshHash = hashRefreshToken(rawRefreshToken.trim());

  const row = db
    .prepare(
      `SELECT s.id as session_id, s.user_id, s.remember_me, s.expires_at, s.revoked_at, s.created_at,
              u.id, u.email, u.full_name, u.role_id, u.status, u.firebase_uid
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = ?`
    )
    .get(refreshHash) as
    | {
        session_id: string;
        user_id: string;
        remember_me: number;
        expires_at: string;
        revoked_at: string | null;
        created_at: string;
        id: string;
        email: string;
        full_name: string;
        role_id: string;
        status: string;
        firebase_uid: string | null;
      }
    | undefined;

  if (!row || row.revoked_at || row.status !== 'ACTIVE') return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const newJti = crypto.randomBytes(12).toString('hex');
  const accessExpMs = nowMs + ACCESS_TOKEN_TTL_MS;
  const refreshTtl = row.remember_me ? REFRESH_SESSION_TTL_MS : ACCESS_TOKEN_TTL_MS;
  const nextRefreshExp = new Date(nowMs + refreshTtl).toISOString();

  db.prepare(
    `UPDATE user_sessions
     SET access_jti = ?, expires_at = ?, last_active_at = ?, user_agent = COALESCE(?, user_agent)
     WHERE id = ?`
  ).run(newJti, nextRefreshExp, nowIso, userAgent ? String(userAgent).slice(0, 240) : null, row.session_id);

  const syncPromise = syncSessionToPostgres({
    id: row.session_id,
    user_id: row.user_id,
    refresh_token_hash: refreshHash,
    access_jti: newJti,
    remember_me: row.remember_me,
    user_agent: userAgent ? String(userAgent).slice(0, 240) : null,
    expires_at: nextRefreshExp,
    last_active_at: nowIso,
    revoked_at: null,
    created_at: row.created_at,
  });

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role_id: row.role_id,
    status: row.status,
    firebase_uid: row.firebase_uid,
  };

  const accessToken = signSessionToken(user, {
    sessionId: row.session_id,
    jti: newJti,
    expiresAtMs: accessExpMs,
  });

  return {
    accessToken,
    refreshToken: rawRefreshToken.trim(),
    sessionId: row.session_id,
    expiresAt: new Date(accessExpMs).toISOString(),
    refreshExpiresAt: nextRefreshExp,
    user,
    permissions: getUserPermissions(user.role_id),
    syncPromise,
  };
}

export function revokeSessionByRefreshTokenOrId(opts: {
  refreshToken?: string | null;
  sessionId?: string | null;
}): Promise<boolean> {
  const now = new Date().toISOString();
  const tasks: Array<Promise<boolean>> = [];
  if (opts.refreshToken) {
    const hash = hashRefreshToken(opts.refreshToken.trim());
    const row = db.prepare(`SELECT * FROM user_sessions WHERE refresh_token_hash = ?`).get(hash) as
      | {
          id: string;
          user_id: string;
          refresh_token_hash: string;
          access_jti: string;
          remember_me: number;
          user_agent: string | null;
          expires_at: string;
          last_active_at: string;
          created_at: string;
        }
      | undefined;
    if (row) {
      db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE id = ?`).run(now, row.id);
      tasks.push(syncSessionToPostgres({ ...row, revoked_at: now }));
    }
  }
  if (opts.sessionId) {
    const row = db.prepare(`SELECT * FROM user_sessions WHERE id = ?`).get(opts.sessionId) as
      | {
          id: string;
          user_id: string;
          refresh_token_hash: string;
          access_jti: string;
          remember_me: number;
          user_agent: string | null;
          expires_at: string;
          last_active_at: string;
          created_at: string;
        }
      | undefined;
    if (row) {
      db.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE id = ?`).run(now, row.id);
      tasks.push(syncSessionToPostgres({ ...row, revoked_at: now }));
    }
  }
  if (tasks.length === 0) return Promise.resolve(false);
  return Promise.all(tasks).then((results) => results.every(Boolean));
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto.includes('https');
}

export function setRefreshCookie(res: Response, req: Request, rawRefreshToken: string, maxAgeMs = REFRESH_SESSION_TTL_MS): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(rawRefreshToken)}`,
    'Path=/api/auth',
    'HttpOnly',
    `Max-Age=${Math.max(60, Math.floor(maxAgeMs / 1000))}`,
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearRefreshCookie(res: Response, req: Request): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=`,
    'Path=/api/auth',
    'HttpOnly',
    'Max-Age=0',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function getRefreshTokenFromReq(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === REFRESH_COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function isValidCookieCsrfRequest(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'SupremeGoldClient') {
    return true;
  }
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();
  const originHeader = String(req.headers.origin || req.headers.referer || '').trim();
  if (!originHeader) {
    return Boolean(req.headers.authorization?.startsWith('Bearer '));
  }
  try {
    const parsed = new URL(originHeader);
    const originHost = parsed.hostname.toLowerCase();
    const isDevLocalhost =
      process.env.NODE_ENV !== 'production' &&
      (originHost === 'localhost' || originHost === '127.0.0.1');
    return originHost === hostHeader || isDevLocalhost;
  } catch {
    return false;
  }
}

let cachedJwks: { keys: Array<Record<string, unknown>>; expiresAt: number } | null = null;
let cachedFirebaseProjectId: string | null = null;

function getFirebaseProjectId(): string | null {
  if (cachedFirebaseProjectId) return cachedFirebaseProjectId;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) {
        cachedFirebaseProjectId = parsed.projectId;
        return cachedFirebaseProjectId;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<{
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
} | null> {
  const projectId = getFirebaseProjectId();
  if (!projectId || !idToken) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      iss?: string;
      aud?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub || !payload.email || !payload.email_verified) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) return null;

    if (!cachedJwks || cachedJwks.expiresAt < Date.now()) {
      const resp = await fetch(
        'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
      );
      if (!resp.ok) return null;
      const body = (await resp.json()) as { keys?: Array<Record<string, unknown>> };
      cachedJwks = {
        keys: body.keys || [],
        expiresAt: Date.now() + 1000 * 60 * 30,
      };
    }

    const jwk = cachedJwks.keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;

    const pubKey = crypto.createPublicKey({ key: jwk as unknown as crypto.JsonWebKey, format: 'jwk' });
    const verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      pubKey,
      Buffer.from(parts[2], 'base64url')
    );
    if (!verified) return null;

    return {
      uid: payload.sub,
      email: payload.email.toLowerCase(),
      emailVerified: Boolean(payload.email_verified),
      name: payload.name,
    };
  } catch {
    return null;
  }
}

export function getUserPermissions(roleId: string): string[] {
  const rows = db
    .prepare(`SELECT permission_key FROM permissions WHERE role_id = ? AND allowed = 1`)
    .all(roleId) as Array<{ permission_key: string }>;
  return rows.map((r) => r.permission_key);
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'مطلوب تسجيل الدخول للوصول إلى هذا المورد.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'انتهت صلاحية الجلسة أو الرمز غير صالح.' });
    return;
  }

  if (payload.sid) {
    const sess = db
      .prepare(`SELECT id, revoked_at, expires_at FROM user_sessions WHERE id = ? AND user_id = ?`)
      .get(payload.sid, payload.uid) as
      | { id: string; revoked_at: string | null; expires_at: string }
      | undefined;
    if (!sess || sess.revoked_at || Date.parse(sess.expires_at) <= Date.now()) {
      res.status(401).json({ error: 'تم إنهاء الجلسة أو انتهت صلاحيتها، يرجى تسجيل الدخول.' });
      return;
    }
    req.sessionId = sess.id;
  }

  const user = db
    .prepare(`SELECT id, email, full_name, role_id, status, firebase_uid FROM users WHERE id = ?`)
    .get(payload.uid) as AuthUser | undefined;

  if (!user || user.status !== 'ACTIVE') {
    res.status(403).json({ error: 'الحساب غير نشط أو تم تعليقه.' });
    return;
  }

  req.user = user;
  req.permissions = new Set(getUserPermissions(user.role_id));
  next();
}

export function requirePermission(permissionKey: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user || !req.permissions) {
      res.status(401).json({ error: 'غير مصرح.' });
      return;
    }
    if (!req.permissions.has(permissionKey)) {
      res.status(403).json({
        error: `صلاحية (${permissionKey}) مطلوبة لتنفيذ هذا الإجراء. دورك الحالي: ${req.user.role_id}`,
      });
      return;
    }
    next();
  };
}

export function requireRole(allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'غير مصرح.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role_id)) {
      res.status(403).json({
        error: `هذا الإجراء مقصور على الأدوار: ${allowedRoles.join(' / ')}`,
      });
      return;
    }
    next();
  };
}
