import { Router } from 'express';
import {
  createUser,
  hashPassword,
  requireAdmin,
  requireAuth,
  type AuthedRequest,
  type UserRole,
} from '../lib/auth.ts';
import { getDb } from '../lib/db.ts';

export const adminUsersRouter = Router();

const ROLES: readonly UserRole[] = ['free', 'pro', 'admin'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  email_verified: number;
  created_at: string;
  updated_at: string;
  plan: string | null;
  status: string | null;
  current_period_end: string | null;
}

interface AdminUserDto {
  id: string;
  email: string;
  name: string;
  /** Effective access tier: admin > pro (active subscription) > free. */
  role: UserRole;
  plan: string;
  status: string;
  currentPeriodEnd: string | null;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

function effectiveRole(row: Pick<UserRow, 'role' | 'plan' | 'status' | 'current_period_end'>): UserRole {
  if (row.role === 'admin') return 'admin';
  const active =
    row.status === 'active' &&
    (!row.current_period_end || Date.parse(row.current_period_end) > Date.now());
  return active && row.plan === 'pro' ? 'pro' : 'free';
}

function toDto(row: UserRow): AdminUserDto {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: effectiveRole(row),
    plan: row.plan ?? 'free',
    status: row.status ?? 'inactive',
    currentPeriodEnd: row.current_period_end ?? null,
    emailVerified: !!row.email_verified,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const USER_SELECT = `
  SELECT u.id, u.email, u.name, u.role, u.email_verified, u.created_at, u.updated_at,
         s.plan, s.status, s.current_period_end
  FROM users u
  LEFT JOIN subscriptions s ON s.user_id = u.id
`;

function loadUser(id: string): UserRow | undefined {
  return getDb().prepare(`${USER_SELECT} WHERE u.id = ?`).get(id) as UserRow | undefined;
}

function safeText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function parseRole(value: unknown): UserRole | null {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
    ? (value as UserRole)
    : null;
}

function applyRole(userId: string, role: UserRole): void {
  const db = getDb();
  const ts = new Date().toISOString();
  // Admin is stored on users.role; Pro/Free live on the subscription so that
  // normalizeRole() and login resolve the same effective tier as this module.
  const storedRole: UserRole = role === 'admin' ? 'admin' : 'free';
  db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(storedRole, ts, userId);
  const plan = role === 'free' ? 'free' : 'pro';
  const status = role === 'free' ? 'inactive' : 'active';
  db.prepare(
    `INSERT INTO subscriptions (user_id, plan, status, current_period_end, updated_at)
     VALUES (?, ?, ?, NULL, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       plan = excluded.plan,
       status = excluded.status,
       current_period_end = excluded.current_period_end,
       updated_at = excluded.updated_at`
  ).run(userId, plan, status, ts);
}

adminUsersRouter.use(requireAuth, requireAdmin);

adminUsersRouter.get('/', (_req, res) => {
  const rows = getDb().prepare(`${USER_SELECT} ORDER BY u.created_at DESC, u.email ASC`).all() as unknown as UserRow[];
  res.json({ users: rows.map(toDto) });
});

adminUsersRouter.post('/', (req: AuthedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const email = safeText(body.email, 200).toLowerCase();
  const name = safeText(body.name, 80);
  const password = typeof body.password === 'string' ? body.password : '';
  const role = body.role === undefined ? 'free' : parseRole(body.role);

  if (!email || !EMAIL_RE.test(email)) {
    res.status(400).json({ error: 'A valid email is required.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  if (!role) {
    res.status(400).json({ error: 'Role must be free, pro or admin.' });
    return;
  }

  try {
    const created = createUser(email, name, password, role);
    const row = loadUser(created.id);
    res.status(201).json({ user: row ? toDto(row) : created });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not create user.';
    res.status(/already exists/i.test(message) ? 409 : 400).json({ error: message });
  }
});

adminUsersRouter.patch('/:id', (req: AuthedRequest, res) => {
  const db = getDb();
  const target = loadUser(req.params.id);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const ts = new Date().toISOString();
  const updates: string[] = [];
  const params: Array<string | number> = [];

  if (body.name !== undefined) {
    const name = safeText(body.name, 80);
    if (!name) { res.status(400).json({ error: 'Name cannot be empty.' }); return; }
    updates.push('name = ?');
    params.push(name);
  }

  if (body.email !== undefined) {
    const email = safeText(body.email, 200).toLowerCase();
    if (!email || !EMAIL_RE.test(email)) {
      res.status(400).json({ error: 'A valid email is required.' });
      return;
    }
    const clash = db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, target.id) as { id: string } | undefined;
    if (clash) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    updates.push('email = ?');
    params.push(email);
  }

  let nextRole: UserRole | null = null;
  if (body.role !== undefined) {
    nextRole = parseRole(body.role);
    if (!nextRole) {
      res.status(400).json({ error: 'Role must be free, pro or admin.' });
      return;
    }
    if (target.id === req.user!.id && nextRole !== 'admin') {
      res.status(400).json({ error: 'You cannot change your own admin role.' });
      return;
    }
  }

  let nextPassword: string | null = null;
  if (typeof body.password === 'string' && body.password.length > 0) {
    if (body.password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    nextPassword = body.password;
  }

  if (updates.length > 0) {
    params.push(ts, target.id);
    db.prepare(`UPDATE users SET ${updates.join(', ')}, updated_at = ? WHERE id = ?`).run(...params);
  }
  if (nextPassword) {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(hashPassword(nextPassword), ts, target.id);
    // Force re-login anywhere this account was signed in.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }
  if (nextRole) applyRole(target.id, nextRole);

  const row = loadUser(target.id);
  res.json({ user: row ? toDto(row) : null });
});

adminUsersRouter.delete('/:id', (req: AuthedRequest, res) => {
  if (req.params.id === req.user!.id) {
    res.status(400).json({ error: 'You cannot delete your own account.' });
    return;
  }
  const target = getDb().prepare('SELECT id FROM users WHERE id = ?').get(req.params.id) as { id: string } | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  getDb().prepare('DELETE FROM users WHERE id = ?').run(target.id);
  res.json({ ok: true });
});
