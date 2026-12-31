import { getDb } from './db.ts';
import type { Fixture } from '../../src/types/fixtures.ts';

export interface OddsSnapshotPoint { odds: number; capturedAt: string; bookmaker: string | null; }

export function recordOddsSnapshots(fixtures: Fixture[], capturedAt = new Date().toISOString()): void {
  const db = getDb();
  const stmt = db.prepare(
    'INSERT INTO odds_snapshots (fixture_id, market_id, selection_key, odds, bookmaker, captured_at) VALUES (?,?,?,?,?,?)'
  );
  const recent = db.prepare(
    'SELECT odds FROM odds_snapshots WHERE fixture_id = ? AND market_id = ? ORDER BY captured_at DESC LIMIT 1'
  );
  db.exec('BEGIN');
  try {
    for (const f of fixtures) {
      const markets = f.allMarkets ?? f.markets ?? [];
      for (const m of markets) {
        if (!(m.odds > 1)) continue;
        const last = recent.get(f.id, m.id) as { odds: number } | undefined;
        // Only store when odds changed (or first seen) to keep table small.
        if (last && Math.abs(last.odds - m.odds) < 0.001) continue;
        stmt.run(f.id, m.id, (m as any).selectionKey ?? null, m.odds, m.bookmaker ?? null, f.pricedAt ?? capturedAt);
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
  }
}

export function getOddsMovement(fixtureId: string, marketId: string, limit = 20): OddsSnapshotPoint[] {
  const db = getDb();
  const rows = db.prepare(
    'SELECT odds, captured_at as capturedAt, bookmaker FROM odds_snapshots WHERE fixture_id = ? AND market_id = ? ORDER BY captured_at ASC LIMIT ?'
  ).all(fixtureId, marketId, limit) as Array<{ odds: number; capturedAt: string; bookmaker: string | null }>;
  return rows.map(r => ({ odds: r.odds, capturedAt: r.capturedAt, bookmaker: r.bookmaker ?? null }));
}
