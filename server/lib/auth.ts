import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from './db.ts';

export type UserRole = 'free' | 'pro' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  emailVerified: boolean;
}

const SESSION_COOKIE = 'qwantej_session';
const SESSION_DAYS = 30;

function nowIso(): string { return new Date().toISOString(); }
function id(prefix: string): string { return prefix + '_' + crypto.randomBytes(16).toString('hex'); }

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, salt, hash] = stored.split(':');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const actual = Buffer.from(hash, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (actual.length !== derived.length) return false;
  return crypto.timingSafeEqual(actual, derived);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (!k) continue;
    out[k] = decodeURIComponent(rest.join('='));
  }
  return out;
}

export function createUser(email: string, name: string, password: string, roleOverride?: UserRole): AuthUser {
  const db = getDb();
  const normalized = email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalized) as { id: string } | undefined;
  if (existing) throw new Error('An account with this email already exists.');
  const userId = id('usr');
  const ts = nowIso();
  // Admin bootstrap is explicit (env) to avoid accidental privilege in production.
  const adminEmails = (process.env.QWANTEJ_ADMIN_EMAILS || '').split(',').map(v=>v.trim().toLowerCase()).filter(Boolean);
  const resolvedRole: UserRole = roleOverride ?? (adminEmails.includes(normalized) ? 'admin' : 'free');
  // Pro is a subscription plan, not a stored role: users.role stays 'free'
  // and normalizeRole() derives Pro from the active subscription.
  const storedRole: UserRole = resolvedRole === 'admin' ? 'admin' : 'free';
  const plan = resolvedRole === 'free' ? 'free' : 'pro';
  const status = resolvedRole === 'free' ? 'inactive' : 'active';
  db.prepare(
    'INSERT INTO users (id,email,name,password_hash,role,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run(userId, normalized, name.trim() || normalized.split('@')[0], hashPassword(password), storedRole, 0, ts, ts);
  db.prepare(
    'INSERT OR IGNORE INTO subscriptions (user_id, plan, status, updated_at) VALUES (?,?,?,?)'
  ).run(userId, plan, status, ts);
  return { id: userId, email: normalized, name: name.trim() || normalized.split('@')[0], role: resolvedRole, emailVerified: false };
}

export function authenticateUser(email: string, password: string): AuthUser | null {
  const db = getDb();
  const normalized = email.trim().toLowerCase();
  const row = db.prepare('SELECT id,email,name,password_hash,role,email_verified FROM users WHERE email = ?').get(normalized) as
    | { id: string; email: string; name: string; password_hash: string; role: UserRole; email_verified: number }
    | undefined;
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return { id: row.id, email: row.email, name: row.name, role: normalizeRole(row), emailVerified: !!row.email_verified };
}

export function createSession(userId: string): string {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const ts = nowIso();
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)')
    .run(id('sess'), userId, tokenHash, expires, ts);
  return token;
}

export function getUserBySessionToken(token: string | undefined): AuthUser | null {
  if (!token) return null;
  const db = getDb();
  const tokenHash = hashToken(token);
  const row = db.prepare(
    `SELECT u.id,u.email,u.name,u.role,u.email_verified,s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  ).get(tokenHash) as
    | { id: string; email: string; name: string; role: UserRole; email_verified: number; expires_at: string }
    | undefined;
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, role: normalizeRole(row), emailVerified: !!row.email_verified };
}

function normalizeRole(row: { id: string; role: UserRole }): UserRole {
  // Admin stays admin. Otherwise role is driven by subscription plan.
  if (row.role === 'admin') return 'admin';
  const db = getDb();
  const sub = db.prepare('SELECT plan,status,current_period_end FROM subscriptions WHERE user_id = ?').get(row.id) as
    | { plan: string; status: string; current_period_end: string | null }
    | undefined;
  if (!sub) return 'free';
  const active = sub.status === 'active' && (!sub.current_period_end || Date.parse(sub.current_period_end) > Date.now());
  return active && sub.plan === 'pro' ? 'pro' : 'free';
}

export function destroySession(token: string | undefined): void {
  if (!token) return;
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function changePassword(userId: string, currentPassword: string, newPassword: string): void {
  const db = getDb();
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    throw new Error('Current password is incorrect.');
  }
  if (newPassword.length < 8) throw new Error('New password must be at least 8 characters.');
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(newPassword), nowIso(), userId);
}

export function setSessionCookie(res: Response, token: string): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 24 * 60 * 60}${secure}`);
}

export function clearSessionCookie(res: Response): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`);
}

export function readSessionToken(req: Request): string | undefined {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE];
}

export interface AuthedRequest extends Request {
  user?: AuthUser | null;
}

export function attachUser(req: AuthedRequest, _res: Response, next: NextFunction): void {
  try {
    req.user = getUserBySessionToken(readSessionToken(req));
  } catch {
    req.user = null;
  }
  next();
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }
  next();
}

export function requirePlan(minRole: UserRole) {
  const rank: Record<UserRole, number> = { free: 0, pro: 1, admin: 2 };
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    if (rank[user.role] < rank[minRole]) {
      res.status(403).json({ error: 'This feature requires a Pro plan.', code: 'PLAN_REQUIRED', plan: minRole });
      return;
    }
    next();
  };
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  const user = req.user;
  if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
  if (user.role !== 'admin') { res.status(403).json({ error: 'Admin access required.', code: 'ADMIN_REQUIRED' }); return; }
  next();
}

/** Basic CSRF mitigation for cookie-authenticated state-changing requests. */
export function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') { next(); return; }
  // Only enforce when a session cookie is present (cookie-auth).
  if (!readSessionToken(req)) { next(); return; }
  const origin = String(req.headers.origin || '');
  const referer = String(req.headers.referer || '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const allowedHosts = new Set([host, ...String(process.env.APP_ORIGIN || '').replace(/^https?:\/\//,'').split(',').map(v=>v.trim()).filter(Boolean)]);
  const source = origin || referer;
  if (!source) {
    // Allow non-browser/CLI clients with no origin; cookie browsers normally send Origin.
    if (process.env.NODE_ENV === 'production') { res.status(403).json({ error: 'Missing request origin.' }); return; }
    next(); return;
  }
  try {
    const u = new URL(source);
    if (allowedHosts.has(u.host)) { next(); return; }
  } catch {}
  res.status(403).json({ error: 'Cross-site request blocked.' });
}
