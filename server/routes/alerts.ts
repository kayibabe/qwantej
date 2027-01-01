import { Router } from 'express';
import crypto from 'node:crypto';
import { getDb } from '../lib/db.ts';
import { requireAuth, requirePlan, type AuthedRequest } from '../lib/auth.ts';

export const alertsRouter = Router();
// Alerts are a Pro feature.
alertsRouter.use(requireAuth, requirePlan('pro'));
const now = () => new Date().toISOString();
const id = (p:string) => p + '_' + crypto.randomBytes(10).toString('hex');

alertsRouter.get('/rules', requireAuth, (req: AuthedRequest, res) => {
  const rows = getDb().prepare('SELECT id,type,threshold,enabled,created_at as createdAt FROM alert_rules WHERE user_id=? ORDER BY created_at DESC').all(req.user!.id);
  res.json({ rules: rows });
});

alertsRouter.post('/rules', requireAuth, (req: AuthedRequest, res) => {
  const body = (req.body ?? {}) as any;
  const type = ['edge','odds_drop','kickoff'].includes(body.type) ? String(body.type) : null;
  if (!type) { res.status(400).json({ error: 'Invalid rule type.' }); return; }
  const threshold = typeof body.threshold === 'number' && Number.isFinite(body.threshold) ? body.threshold : null;
  const row = { id: id('rule'), user_id: req.user!.id, type, threshold, enabled: 1, created_at: now() };
  getDb().prepare('INSERT INTO alert_rules (id,user_id,type,threshold,enabled,created_at) VALUES (?,?,?,?,?,?)')
    .run(row.id,row.user_id,row.type,row.threshold,row.enabled,row.created_at);
  res.status(201).json({ rule: { id: row.id, type: row.type, threshold: row.threshold, enabled: true, createdAt: row.created_at } });
});

alertsRouter.delete('/rules/:id', requireAuth, (req: AuthedRequest, res) => {
  getDb().prepare('DELETE FROM alert_rules WHERE user_id=? AND id=?').run(req.user!.id, String(req.params.id));
  res.json({ ok: true });
});

alertsRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  const rows = getDb().prepare('SELECT id,type,title,body,meta_json as metaJson,read_at as readAt,created_at as createdAt FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(req.user!.id);
  res.json({ notifications: rows });
});

alertsRouter.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  getDb().prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(now(), req.user!.id);
  res.json({ ok: true });
});
