import crypto from 'node:crypto';
import { getDb } from './db.ts';
import type { Fixture } from '../../src/types/fixtures.ts';

const now = () => new Date().toISOString();
const nid = () => 'note_' + crypto.randomBytes(10).toString('hex');

function hasRecent(db: any, userId: string, key: string): boolean {
  const row = db.prepare("SELECT id FROM notifications WHERE user_id=? AND meta_json LIKE ? AND created_at > ? LIMIT 1")
    .get(userId, `%"${key}"%`, new Date(Date.now() - 6*60*60*1000).toISOString());
  return !!row;
}

export function evaluateAlertsForAllUsers(fixtures: Fixture[]): void {
  const db = getDb();
  const users = db.prepare("SELECT DISTINCT user_id FROM alert_rules WHERE enabled=1").all() as Array<{user_id:string}>;
  if (users.length === 0) return;
  const insert = db.prepare("INSERT INTO notifications (id,user_id,type,title,body,meta_json,read_at,created_at) VALUES (?,?,?,?,?,?,NULL,?)");

  for (const { user_id } of users) {
    const rules = db.prepare("SELECT id,type,threshold FROM alert_rules WHERE user_id=? AND enabled=1").all(user_id) as Array<{id:string;type:string;threshold:number|null}>;
    for (const rule of rules) {
      if (rule.type === 'edge') {
        const th = typeof rule.threshold === 'number' ? rule.threshold : 5;
        for (const f of fixtures) {
          for (const m of (f.markets ?? [])) {
            const edge = (m as any).modelEdgePts ?? (m as any).edgePts ?? (typeof (m as any).modelProbability === 'number' && typeof (m as any).fairProbability === 'number' ? ((m as any).modelProbability - (m as any).fairProbability) : null);
            if (typeof edge !== 'number' || edge < th) continue;
            const key = `edge:${f.id}:${m.id}:${th}`;
            if (hasRecent(db, user_id, key)) continue;
            insert.run(nid(), user_id, 'edge', 'Edge alert', `${f.homeTeam} vs ${f.awayTeam}: ${(m as any).label || 'market'} edge ${edge.toFixed(1)}pp (>= ${th}pp)`, JSON.stringify({ key, fixtureId: f.id, marketId: m.id }), now());
          }
        }
      } else if (rule.type === 'kickoff') {
        const mins = typeof rule.threshold === 'number' ? rule.threshold : 60;
        const nowMs = Date.now();
        for (const f of fixtures) {
          const ts = (f as any).kickoffTimestamp ?? (f as any).kickoffTs ?? null;
          const k = typeof ts === 'number' ? ts : (Date.parse(String((f as any).kickoffAt || (f as any).kickoff || '')) || NaN);
          if (!Number.isFinite(k)) continue;
          const diffMin = (k - nowMs) / 60000;
          if (diffMin < 0 || diffMin > mins) continue;
          const key = `kickoff:${f.id}:${mins}`;
          if (hasRecent(db, user_id, key)) continue;
          insert.run(nid(), user_id, 'kickoff', 'Kickoff soon', `${f.homeTeam} vs ${f.awayTeam} starts in ${Math.round(diffMin)} min`, JSON.stringify({ key, fixtureId: f.id }), now());
        }
      } else if (rule.type === 'odds_drop') {
        const pct = typeof rule.threshold === 'number' ? rule.threshold : 5;
        for (const f of fixtures) {
          for (const m of (f.allMarkets ?? f.markets ?? [])) {
            const rows = db.prepare('SELECT odds FROM odds_snapshots WHERE fixture_id=? AND market_id=? ORDER BY captured_at DESC LIMIT 2').all(f.id, m.id) as Array<{odds:number}>;
            if (rows.length < 2) continue;
            const [latest, prev] = rows;
            if (!(prev.odds > 1)) continue;
            const dropPct = ((prev.odds - latest.odds) / prev.odds) * 100;
            if (dropPct < pct) continue;
            const key = `odds_drop:${f.id}:${m.id}:${latest.odds}`;
            if (hasRecent(db, user_id, key)) continue;
            insert.run(nid(), user_id, 'odds_drop', 'Odds drop alert', `${f.homeTeam} vs ${f.awayTeam}: ${(m as any).label || 'market'} dropped ${dropPct.toFixed(1)}% (${prev.odds.toFixed(2)} → ${latest.odds.toFixed(2)})`, JSON.stringify({ key, fixtureId: f.id, marketId: m.id }), now());
          }
        }
      }
    }
  }
}
