import { Router } from 'express';
import {
  authenticateUser,
  clearSessionCookie,
  createSession,
  createUser,
  destroySession,
  readSessionToken,
  setSessionCookie,
  changePassword,
  requireAuth,
  type AuthedRequest,
} from '../lib/auth.ts';

export const authRouter = Router();

function safeName(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, 80) : '';
}
function safeEmail(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase().slice(0, 200) : '';
}
function safePassword(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

authRouter.post('/register', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const email = safeEmail(body.email);
  const name = safeName(body.name);
  const password = safePassword(body.password);
  if (!email || !/^[^@s]+@[^@s]+.[^@s]+$/.test(email)) {
    res.status(400).json({ error: 'A valid email is required.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  try {
    const user = createUser(email, name, password);
    const token = createSession(user.id);
    setSessionCookie(res, token);
    res.status(201).json({ user });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not create account.';
    const status = /already exists/i.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

authRouter.post('/login', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const email = safeEmail(body.email);
  const password = safePassword(body.password);
  const user = authenticateUser(email, password);
  if (!user) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  const token = createSession(user.id);
  setSessionCookie(res, token);
  res.json({ user });
});

authRouter.post('/logout', (req, res) => {
  const token = readSessionToken(req);
  destroySession(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/me', (req: AuthedRequest, res) => {
  res.json({ user: req.user ?? null, authEnabled: true });
});


authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
  try {
    changePassword(req.user!.id, currentPassword, newPassword);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not change password.' });
  }
});
