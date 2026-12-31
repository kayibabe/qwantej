import { Router } from 'express';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { deleteTicketArchive, getTicketArchive, putTicketArchive } from '../api.ts';
import { getDb } from '../lib/db.ts';
import type { AuthedRequest } from '../lib/auth.ts';

/** Server mirror of the saved-ticket archive (per-user when authenticated). */
export const ticketsRouter = Router();

function dbList(userId: string) {
  const db = getDb();
  const rows = db.prepare('SELECT ticket_id, payload, updated_at FROM user_tickets WHERE user_id = ? ORDER BY updated_at DESC').all(userId) as Array<{ticket_id:string; payload:string; updated_at:string}>;
  const tickets = rows.map(r => { try { return JSON.parse(r.payload); } catch { return null; } }).filter(Boolean);
  return { tickets, updatedAt: rows[0]?.updated_at ?? null };
}

ticketsRouter.get('/archive', async (req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user) {
    res.status(200).json(dbList(req.user.id));
    return;
  }
  const result = await getTicketArchive();
  res.status(result.status).json(result.body);
});

ticketsRouter.put('/archive', async (req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user) {
    const body = req.body as any;
    const tickets = Array.isArray(body?.tickets) ? body.tickets : (Array.isArray(body) ? body : []);
    const db = getDb();
    const now = new Date().toISOString();
    const upsert = db.prepare(`INSERT INTO user_tickets (user_id,ticket_id,payload,updated_at) VALUES (?,?,?,?)
      ON CONFLICT(user_id,ticket_id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at`);
    const delAll = db.prepare('DELETE FROM user_tickets WHERE user_id = ?');
    // Replace semantics to match existing archive PUT.
    db.exec('BEGIN');
    try {
      delAll.run(req.user!.id);
      for (const t of tickets) {
        if (!t || typeof t !== 'object' || !t.id) continue;
        upsert.run(req.user!.id, String(t.id), JSON.stringify(t), now);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    res.status(200).json({ tickets, updatedAt: now });
    return;
  }
  const result = await putTicketArchive(req.body);
  res.status(result.status).json(result.body);
});

ticketsRouter.delete('/archive/:id', async (req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user) {
    getDb().prepare('DELETE FROM user_tickets WHERE user_id = ? AND ticket_id = ?').run(req.user.id, String(req.params.id));
    res.status(200).json({ ok: true });
    return;
  }
  const result = await deleteTicketArchive(req.params.id);
  res.status(result.status).json(result.body);
});


ticketsRouter.post('/share/:id', async (req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.user) { res.status(401).json({ error: 'Sign in required.' }); return; }
  const ticketId = String(req.params.id);
  const db = getDb();
  const ticket = db.prepare('SELECT payload FROM user_tickets WHERE user_id=? AND ticket_id=?').get(req.user.id, ticketId) as {payload:string}|undefined;
  if (!ticket) { res.status(404).json({ error: 'Ticket not found.' }); return; }
  const existing = db.prepare('SELECT token FROM ticket_shares WHERE user_id=? AND ticket_id=?').get(req.user.id, ticketId) as {token:string}|undefined;
  if (existing) { res.json({ token: existing.token, url: '/share/' + existing.token }); return; }
  const token = crypto.randomBytes(12).toString('base64url');
  db.prepare('INSERT INTO ticket_shares (token,user_id,ticket_id,created_at) VALUES (?,?,?,?)').run(token, req.user.id, ticketId, new Date().toISOString());
  res.status(201).json({ token, url: '/share/' + token });
});

ticketsRouter.get('/public/:token', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = String(req.params.token || '');
  const db = getDb();
  const row = db.prepare('SELECT user_id, ticket_id FROM ticket_shares WHERE token=?').get(token) as {user_id:string; ticket_id:string}|undefined;
  if (!row) { res.status(404).json({ error: 'Shared ticket not found.' }); return; }
  const ticket = db.prepare('SELECT payload FROM user_tickets WHERE user_id=? AND ticket_id=?').get(row.user_id, row.ticket_id) as {payload:string}|undefined;
  if (!ticket) { res.status(404).json({ error: 'Shared ticket not found.' }); return; }
  try { res.json({ ticket: JSON.parse(ticket.payload) }); } catch { res.status(500).json({ error: 'Invalid ticket data.' }); }
});
