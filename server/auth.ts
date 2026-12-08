import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role_id: string;
  status: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      permissions?: Set<string>;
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

export function signSessionToken(user: AuthUser): string {
  const payload = {
    uid: user.id,
    email: user.email,
    role: user.role_id,
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): { uid: string; email: string; role: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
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
      exp: number;
    };
    if (!parsed.uid || !parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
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
  const user = db
    .prepare(`SELECT id, email, full_name, role_id, status FROM users WHERE id = ?`)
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
