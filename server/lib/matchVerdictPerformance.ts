import { evaluateMarketSettlement, marketSettlementMetrics } from '../../src/utils/accaMath.ts';
import { readArchivedSlate } from './slateArchive.ts';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { matchVerdictArchiveDir, type MatchVerdictArchiveFile } from './matchVerdictArchive.ts';
import { closingQuotesBySelection } from './ticketLedger.ts';

interface Row {
  key: string;
  label: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  hitRate: number | null;
  roiPct: number | null;
  profitUnits: number;
  brierModel: number | null;
  avgClvPct: number | null;
  clvSamples: number;
}

const round = (v: number, d: number) => { const f = 10 ** d; return Math.round(v * f) / f; };

async function listDates(): Promise<string[]> {
  try {
    const names = await fs.readdir(matchVerdictArchiveDir());
    return names.filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).map((n) => n.slice(0, 10)).sort();
  } catch { return []; }
}

async function readFile(dateIso: string): Promise<MatchVerdictArchiveFile | null> {
  try {
    const raw = await fs.readFile(path.join(matchVerdictArchiveDir(), `${dateIso}.json`), 'utf8');
    const parsed = JSON.parse(raw) as MatchVerdictArchiveFile;
    if (!parsed || !Array.isArray(parsed.snapshots)) return null;
    return parsed;
  } catch { return null; }
}

type Tally = { settled: number; wins: number; losses: number; voids: number; profit: number; brierSum: number; brierN: number; clvSum: number; clvN: number };
const empty = (): Tally => ({ settled: 0, wins: 0, losses: 0, voids: 0, profit: 0, brierSum: 0, brierN: 0, clvSum: 0, clvN: 0 });

function add(t: Tally, metrics: ReturnType<typeof marketSettlementMetrics>, pModel: number | null, status: string, clvPct: number | null) {
  if (metrics.settled === 0) return;
  t.settled += metrics.stake;
  t.wins += metrics.wins;
  t.losses += metrics.losses;
  t.voids += metrics.voids;
  t.profit += metrics.netPnl;
  if ((status === 'Win' || status === 'Lost') && typeof pModel === 'number') {
    const outcome = status === 'Win' ? 1 : 0;
    t.brierSum += (pModel - outcome) ** 2;
    t.brierN += 1;
  }
  if (clvPct !== null) { t.clvSum += clvPct; t.clvN += 1; }
}

function row(key: string, label: string, t: Tally): Row {
  return {
    key, label,
    settled: t.settled,
    wins: t.wins,
    losses: t.losses,
    voids: t.voids,
    hitRate: t.settled > 0 ? round((t.wins / t.settled) * 100, 1) : null,
    roiPct: t.settled > 0 ? round((t.profit / t.settled) * 100, 1) : null,
    profitUnits: round(t.profit, 2),
    brierModel: t.brierN > 0 ? round(t.brierSum / t.brierN, 4) : null,
    avgClvPct: t.clvN > 0 ? round(t.clvSum / t.clvN, 2) : null,
    clvSamples: t.clvN,
  };
}

export async function computeMatchVerdictPerformance(): Promise<{
  generatedAt: string; dates: number; snapshots: number; settled: number; rows: Row[]; byMarket: Row[]; byFlag: Row[];
}> {
  const dates = await listDates();
  const byAction = new Map<string, Tally>();
  const byMarket = new Map<string, Tally>();
  const byFlag = new Map<string, Tally>();
  let snapshots = 0; let settledCount = 0;
  const closingQuotes = await closingQuotesBySelection().catch(() => new Map<string, { closingOdds: number }>());

  for (const dateIso of dates) {
    const archive = await readFile(dateIso);
    if (!archive) continue;
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    const latest = new Map<string, (typeof archive.snapshots)[number]>();
    for (const s of archive.snapshots) {
      const prev = latest.get(s.fixtureId);
      if (!prev || s.updatedAt >= prev.updatedAt) latest.set(s.fixtureId, s);
    }
    for (const snapshot of latest.values()) {
      snapshots += 1;
      const verdict = snapshot.verdict;
      const top = verdict.topPick;
      if (!top) continue;
      const fixture = slate.fixtures.find((f) => f.id === snapshot.fixtureId);
      if (!fixture) continue;
      const market = [...(fixture.allMarkets ?? []), ...fixture.markets].find((m) => m.id === top.marketId);
      const status = evaluateMarketSettlement(fixture, market ?? { id: top.marketId, label: top.label, marketType: top.marketType as any });
      const metrics = marketSettlementMetrics(status, top.odds);
      if (metrics.settled === 0) continue;
      settledCount += 1;
      const q = closingQuotes.get(`${snapshot.fixtureId}:${top.marketId}`);
      const clvPct = q && q.closingOdds > 1 ? ((top.odds / q.closingOdds) - 1) * 100 : null;
      const a = byAction.get(verdict.action) ?? empty(); add(a, metrics, top.pModel, status, clvPct); byAction.set(verdict.action, a);
      const mKey = top.marketType || 'unknown'; const mt = byMarket.get(mKey) ?? empty(); add(mt, metrics, top.pModel, status, clvPct); byMarket.set(mKey, mt);
      for (const flag of verdict.flags) { const ft = byFlag.get(flag.code) ?? empty(); add(ft, metrics, top.pModel, status, clvPct); byFlag.set(flag.code, ft); }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    dates: dates.length,
    snapshots,
    settled: settledCount,
    rows: ['act', 'watch', 'pass'].map((a) => row(a, a.toUpperCase(), byAction.get(a) ?? empty())),
    byMarket: [...byMarket.entries()].map(([k, t]) => row(k, k, t)).sort((a, b) => b.settled - a.settled),
    byFlag: [...byFlag.entries()].map(([k, t]) => row(k, k, t)).sort((a, b) => b.settled - a.settled),
  };
}
