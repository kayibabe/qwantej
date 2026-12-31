import type { Fixture, MarketOption, MarketType } from '../../src/types/fixtures.ts';
import type {
  RulebookMatch,
  RulebookMonitorDay,
  RulebookPick,
  RulebookRule,
  RulebookRuleStat,
  RulebookScreenResponse,
} from '../../src/types/analytics.ts';
import { evaluateMarketSettlement, marketSettlementMetrics } from '../../src/utils/accaMath.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { isPriced } from '../../src/utils/pickResolver.ts';
import { collectMarketSweepSamples, runMarketSweep, type MarketSweepSample } from './marketSweep.ts';
import { createSingleFlight, createTtlCache, registerAnalyticsCache } from './cache.ts';
import { listArchivedSlateDates, readArchivedSlate } from './slateArchive.ts';

export const RULEBOOK_VERSION = 'rb-2026-12-31-v2';

const TOP5_LEAGUE_IDS = new Set([39, 140, 78, 135, 61]); // EPL, La Liga, Bundesliga, Serie A, Ligue 1

function leagueRisk(competition: string): 'friendly' | 'small-volatile' | 'youth-reserve' | null {
  const c = (competition || '').toLowerCase();
  const raw = competition || '';
  if (c.includes('friendl')) return 'friendly';
  if (c === 'pro league') return 'small-volatile';
  // Youth/reserve/B-team competitions are high-variance for goal/clean-sheet markets.
  if (/\bu\d{2}\b/.test(c) || c.includes('youth') || c.includes('reserve') || c.includes('development') || /\b b$/.test(c) || /\b b\b/.test(raw)) return 'youth-reserve';
  return null;
}

function round1(v: number): number { return Math.round(v * 10) / 10; }
function round2(v: number): number { return Math.round(v * 100) / 100; }

export const RULEBOOK_RULES: RulebookRule[] = [
  {
    id: 'RB-O15',
    key: 'GOALS-O1.5',
    label: 'Over 1.5 Goals',
    marketType: 'Goals',
    minOdds: 1.15,
    maxOdds: 1.20,
    minHitRate: 80,
    minPicks: 200,
    version: RULEBOOK_VERSION,
    note: '80% window. xG floor blocks dead attacks; excludes big mismatch with weak side.',
    guards: {
      minSideXg: 0.9,
      minTotalXg: 2.3,
      excludeFriendly: true,
      excludeSmallVolatile: true,
    },
  },
  {
    id: 'RB-U45',
    key: 'GOALS-U4.5',
    label: 'Under 4.5 Goals',
    marketType: 'Goals',
    minOdds: 1.15,
    maxOdds: 1.25,
    minHitRate: 80,
    minPicks: 200,
    version: RULEBOOK_VERSION,
    note: 'Best frequency/ROI window. Capped odds + xG guards block shootouts/youth volatility.',
    guards: {
      maxTotalXg: 3.2,
      top5MaxTotalXg: 3.0,
      top5MaxTotalXgWhenOddsBelow: { odds: 1.45, maxTotalXg: 2.6 },
      excludeFriendly: true,
      excludeSmallVolatile: true,
    },
  },
  {
    id: 'RB-U35',
    key: 'GOALS-U3.5',
    label: 'Under 3.5 Goals',
    marketType: 'Goals',
    minOdds: 1.15,
    maxOdds: 1.20,
    minHitRate: 80,
    minPicks: 200,
    version: RULEBOOK_VERSION,
    note: 'Conservative low-odds unders window.',
    guards: { excludeFriendly: true, excludeSmallVolatile: true },
  },
  {
    id: 'RB-DC12',
    key: 'DC-12',
    label: '12 (Home or Away)',
    marketType: 'Double Chance',
    minOdds: 1.15,
    maxOdds: 1.20,
    minHitRate: 80,
    minPicks: 200,
    version: RULEBOOK_VERSION,
    note: 'Draw-avoidance leg; xG required. Skips low-xG / coin-flip draw profiles.',
    guards: { excludeFriendly: true, excludeSmallVolatile: true, minTotalXg: 1.8, minSideXg: 0.7 },
  },
  {
    id: 'RB-2H-O05',
    key: 'GOALS-2H-O0.5',
    label: 'Over 0.5 Goals (2nd Half)',
    marketType: 'Goals',
    minOdds: 1.15,
    maxOdds: 1.20,
    minHitRate: 80,
    minPicks: 200,
    version: RULEBOOK_VERSION,
    note: '2nd-half goal frequency window; needs some baseline xG.',
    guards: { excludeFriendly: true, excludeSmallVolatile: true, minTotalXg: 2.2, minSideXg: 0.8 },
  },
  {
    id: 'RB-2H-U25',
    key: 'GOALS-2H-U2.5',
    label: 'Under 2.5 Goals (2nd Half)',
    marketType: 'Goals',
    minOdds: 1.15,
    maxOdds: 1.20,
    minHitRate: 80,
    minPicks: 200,
    version: RULEBOOK_VERSION,
    note: '2nd-half cap frequency window.',
    guards: { excludeFriendly: true, excludeSmallVolatile: true },
  },
];

const CACHE_TTL_MS = 10 * 60 * 1000;
const sampleCache = createTtlCache<MarketSweepSample[]>(CACHE_TTL_MS, 1);
const sampleFlight = createSingleFlight<MarketSweepSample[]>();
registerAnalyticsCache(() => sampleCache.clear());

async function loadSamples(force = false): Promise<MarketSweepSample[]> {
  if (!force) {
    const cached = sampleCache.get('all');
    if (cached) return cached;
  }
  return sampleFlight.run('all', async () => {
    const samples = await collectMarketSweepSamples({});
    sampleCache.set('all', samples);
    return samples;
  });
}

function fixtureScore(fixture: Fixture): string | null {
  const h = fixture.score?.home; const a = fixture.score?.away;
  if (typeof h !== 'number' || typeof a !== 'number') return null;
  return `${h}-${a}`;
}

function resultDetail(fixture: Fixture, market: MarketOption): string {
  const home = fixture.score?.home; const away = fixture.score?.away;
  const htHome = fixture.score?.halftimeHome; const htAway = fixture.score?.halftimeAway;
  const hasScore = typeof home === 'number' && typeof away === 'number';
  const hasHt = typeof htHome === 'number' && typeof htAway === 'number';
  if (!hasScore) return 'Match score not available yet.';
  const total = (home as number) + (away as number);
  const htTotal = hasHt ? (htHome as number) + (htAway as number) : null;
  const shTotal = hasHt ? total - (htTotal as number) : null;
  const label = `${market.label} ${market.id}`.toLowerCase();
  const is2h = label.includes('2h') || label.includes('2nd half') || label.includes('second half');
  const is1h = label.includes('1h') || label.includes('1st half') || label.includes('first half');
  if (is2h && shTotal !== null) return `2nd half goals: ${shTotal} (HT ${htHome}-${htAway}, FT ${home}-${away}).`;
  if (is1h && htTotal !== null) return `1st half goals: ${htTotal} (HT ${htHome}-${htAway}).`;
  if (market.marketType === 'BTTS') return `Both teams scored: ${(home as number) > 0 && (away as number) > 0 ? 'yes' : 'no'} (FT ${home}-${away}).`;
  if (market.marketType === '1X2' || market.marketType === 'Double Chance' || market.marketType === 'Draw No Bet') return `Full time: ${home}-${away}${hasHt ? ` (HT ${htHome}-${htAway})` : ''}.`;
  return `Total goals: ${total} (FT ${home}-${away}${hasHt ? `, HT ${htHome}-${htAway}` : ''}).`;
}

function getXg(fixture: Fixture): { home: number; away: number; total: number; min: number; gap: number } | null {
  const h = fixture.modelXgHome;
  const a = fixture.modelXgAway;
  const has = Number.isFinite(h) && Number.isFinite(a) && (((h as number) > 0) || ((a as number) > 0));
  if (!has) return null;
  const home = h as number;
  const away = a as number;
  return { home, away, total: home + away, min: Math.min(home, away), gap: Math.abs(home - away) };
}

function passesContextGuards(fixture: Fixture, rule: RulebookRule, odds: number): boolean {
  const g = rule.guards;
  if (!g) return true;
  const risk = leagueRisk(fixture.competition);
  if (g.excludeFriendly && risk === 'friendly') return false;
  if (g.excludeSmallVolatile && (risk === 'small-volatile' || risk === 'youth-reserve')) return false;

  const xg = getXg(fixture);
  // If guards require xG but we don't have it, fail closed for xG-specific guards.
  const needsXg = g.minTotalXg != null || g.maxTotalXg != null || g.minSideXg != null || g.maxXgGap != null || g.top5MaxTotalXg != null || g.top5MaxTotalXgWhenOddsBelow != null
    || rule.key === 'DC-12' || rule.key === 'GOALS-O1.5' || rule.key === 'GOALS-U4.5' || rule.key === 'GOALS-2H-O0.5';
  if (needsXg && !xg) return false;
  if (!xg) return true;

  if (g.minTotalXg != null && xg.total < g.minTotalXg) return false;
  if (g.maxTotalXg != null && xg.total >= g.maxTotalXg) return false;
  if (g.minSideXg != null && xg.min < g.minSideXg) return false;
  // O1.5: block big mismatch when the weaker side is too low (dead-team risk).
  if (rule.key === 'GOALS-O1.5' && xg.gap >= 1.3 && xg.min < 1.0) return false;
  if (g.maxXgGap != null && xg.gap > g.maxXgGap) return false;

  // U4.5: two high-output sides create blowup risk even when total xG is moderate.
  if (rule.key === 'GOALS-U4.5' && xg.home >= 1.6 && xg.away >= 1.6) return false;

  // DC-12: avoid low-xG coin-flip draws (both teams weak or nearly identical).
  if (rule.key === 'DC-12') {
    if (xg.total < 1.8) return false;
    if (xg.min < 0.7) return false;
    if (xg.gap < 0.25) return false;
  }

  const isTop5 = TOP5_LEAGUE_IDS.has(Number(fixture.leagueId));
  if (isTop5 && g.top5MaxTotalXg != null && xg.total >= g.top5MaxTotalXg) return false;
  if (isTop5 && g.top5MaxTotalXgWhenOddsBelow && odds < g.top5MaxTotalXgWhenOddsBelow.odds && xg.total >= g.top5MaxTotalXgWhenOddsBelow.maxTotalXg) return false;

  return true;
}

function ruleStatsFor(samples: MarketSweepSample[], excludeDateIso: string | null): RulebookRuleStat[] {
  const historical = excludeDateIso ? samples.filter((s) => s.date !== excludeDateIso) : samples;
  return RULEBOOK_RULES.map((rule) => {
    const rows = runMarketSweep(historical, {
      oddsBands: [{ label: `${rule.minOdds}-${rule.maxOdds}`, min: rule.minOdds, max: rule.maxOdds }],
      selections: [rule.key],
      prematchModes: ['all'],
      probabilityFloors: [0],
      minPicks: 1,
    });
    const row = rows[0];
    const picks = row?.picks ?? 0;
    const wins = row?.wins ?? 0;
    const losses = row?.losses ?? 0;
    const hitRate = row?.hitRate ?? null;
    const avgOdds = row?.avgOdds ?? null;
    const roi = row?.roi ?? null;
    const pnl = row ? (row.returns - row.stake) : 0;
    const breakEvenHitRate = avgOdds && avgOdds > 1 ? round1((1 / avgOdds) * 100) : null;
    return {
      ...rule,
      picks, wins, losses, hitRate, avgOdds, roi,
      pnl: round2(pnl),
      breakEvenHitRate,
      qualified: picks >= rule.minPicks && (hitRate ?? 0) >= rule.minHitRate,
      matchesToday: 0,
    };
  });
}

function pickScore(p: RulebookPick): number {
  const edge = (p.historicalHitRate ?? 0) - (p.breakEvenHitRate ?? 100);
  return edge;
}

function matchFixtures(fixtures: Fixture[], rules: RulebookRuleStat[], dateIso: string): { matches: RulebookMatch[]; matchedPickCount: number } {
  const byKey = new Map(rules.filter((r) => r.qualified).map((r) => [r.key, r]));
  const matches: RulebookMatch[] = [];
  let matchedPickCount = 0;

  for (const fixture of fixtures) {
    const seen = new Set<string>();
    const candidates: RulebookPick[] = [];
    for (const market of fixture.allMarkets ?? fixture.markets) {
      if (!isPriced(market)) continue;
      const resolved = resolveMarketSelection(market, fixture);
      const rule = byKey.get(resolved.key);
      if (!rule || seen.has(resolved.key)) continue;
      if (market.odds < rule.minOdds || market.odds > rule.maxOdds) continue;
      if (!passesContextGuards(fixture, rule, market.odds)) continue;
      seen.add(resolved.key);

      const status = evaluateMarketSettlement(fixture, market);
      const metrics = marketSettlementMetrics(status, market.odds, 1);
      const payoutPerUnit = status === 'Pending' || status === 'Live' ? null : Math.round(metrics.returns * 100) / 100;
      const xg = getXg(fixture);
      candidates.push({
        fixtureId: fixture.id,
        marketId: market.id,
        marketLabel: market.label,
        selectionKey: resolved.key,
        selectionLabel: resolved.label,
        marketType: resolved.marketType as MarketType,
        odds: market.odds,
        ruleId: rule.id,
        ruleVersion: rule.version,
        historicalHitRate: rule.hitRate,
        historicalPicks: rule.picks,
        historicalAvgOdds: rule.avgOdds,
        historicalRoi: rule.roi,
        breakEvenHitRate: rule.breakEvenHitRate,
        ruleMinOdds: rule.minOdds,
        ruleMaxOdds: rule.maxOdds,
        status,
        resultDetail: resultDetail(fixture, market),
        payoutPerUnit,
        context: xg ? { xgHome: xg.home, xgAway: xg.away, totalXg: round2(xg.total), minXg: round2(xg.min), xgGap: round2(xg.gap) } : { xgHome: null, xgAway: null, totalXg: null, minXg: null, xgGap: null },
      });
    }
    if (candidates.length === 0) continue;
    // One leg per match: avoid correlation (same-match goal-line/DC stacks).
    candidates.sort((a, b) => pickScore(b) - pickScore(a) || (b.historicalRoi ?? -999) - (a.historicalRoi ?? -999) || b.odds - a.odds);
    const picks = [candidates[0]];
    const chosenRule = byKey.get(picks[0].selectionKey);
    if (chosenRule) chosenRule.matchesToday += 1;
    matchedPickCount += 1;

    matches.push({
      fixtureId: fixture.id,
      homeTeam: fixture.homeTeam,
      awayTeam: fixture.awayTeam,
      competition: fixture.competition,
      country: fixture.country,
      matchDate: fixture.matchDate,
      kickoffTime: fixture.kickoffTime,
      kickoffTimestamp: fixture.kickoffTimestamp ?? null,
      status: fixture.status,
      score: fixtureScore(fixture),
      picks,
    });
  }

  matches.sort((a, b) => (a.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) - (b.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) || a.homeTeam.localeCompare(b.homeTeam));
  return { matches, matchedPickCount };
}

function emptyDay(dateIso: string): RulebookMonitorDay {
  return { dateIso, picks: 0, settled: 0, wins: 0, losses: 0, hitRate: null, avgOdds: null, roi: null, pnl: 0, pending: 0 };
}

function summarizeDay(dateIso: string, legs: Array<{ settled: boolean; won: boolean | null; odds: number }>): RulebookMonitorDay {
  const settledLegs = legs.filter((l) => l.settled);
  const wins = settledLegs.filter((l) => l.won === true).length;
  const losses = settledLegs.filter((l) => l.won === false).length;
  const stake = settledLegs.length;
  const returns = settledLegs.reduce((acc, l) => acc + (l.won ? l.odds : 0), 0);
  const pnl = returns - stake;
  const avgOdds = settledLegs.length > 0 ? settledLegs.reduce((a, l) => a + l.odds, 0) / settledLegs.length : null;
  return {
    dateIso,
    picks: legs.length,
    settled: settledLegs.length,
    wins,
    losses,
    hitRate: settledLegs.length > 0 ? round1((wins / settledLegs.length) * 100) : null,
    avgOdds: avgOdds == null ? null : round2(avgOdds),
    roi: stake > 0 ? round1((pnl / stake) * 100) : null,
    pnl: round2(pnl),
    pending: legs.length - settledLegs.length,
  };
}

async function buildMonitor(options: { fromDate?: string | null; toDate?: string | null }): Promise<{ fromDate: string | null; toDate: string | null; days: RulebookMonitorDay[]; totals: RulebookMonitorDay }> {
  const fromDate = options.fromDate ?? null;
  const toDate = options.toDate ?? null;
  const dates = (await listArchivedSlateDates()).filter((d) => (!fromDate || d >= fromDate) && (!toDate || d <= toDate));

  // Pre-qualify using all samples except none? For monitor we apply the fixed rulebook rules (windows+guards),
  // not the dynamic hit-rate threshold - same spirit as locked rules (fixed rules). Qualification is frequency-based
  // but the rule definitions themselves are the contract; we still report historical stats separately.
  const allLegs: Array<{ dateIso: string; settled: boolean; won: boolean | null; odds: number }> = [];
  const days: RulebookMonitorDay[] = [];

  // For monitor we need historical rule stats for ranking (use full sample excl none; fixed rules but ranking uses BE).
  const samples = await loadSamples(false);
  const ruleStats = ruleStatsFor(samples, null);
  const statByKey = new Map(ruleStats.map((r) => [r.key, r]));

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    const legs: Array<{ settled: boolean; won: boolean | null; odds: number }> = [];
    for (const f of slate.fixtures) {
      const seen = new Set<string>();
      const candidates: Array<{ settled: boolean; won: boolean | null; odds: number; edge: number; roi: number }> = [];
      for (const market of f.allMarkets ?? f.markets) {
        if (!isPriced(market)) continue;
        const resolved = resolveMarketSelection(market, f);
        const rule = RULEBOOK_RULES.find((r) => r.key === resolved.key);
        if (!rule || seen.has(resolved.key)) continue;
        if (market.odds < rule.minOdds || market.odds > rule.maxOdds) continue;
        if (!passesContextGuards(f, rule, market.odds)) continue;
        seen.add(resolved.key);
        const status = evaluateMarketSettlement(f, market);
        const metrics = marketSettlementMetrics(status, market.odds, 1);
        const settled = status !== 'Pending' && status !== 'Live';
        const won = settled ? metrics.wins > 0 : null;
        const st = statByKey.get(rule.key);
        const edge = (st?.hitRate ?? 0) - (st?.breakEvenHitRate ?? 100);
        candidates.push({ settled, won, odds: market.odds, edge, roi: st?.roi ?? -999 });
      }
      if (candidates.length === 0) continue;
      candidates.sort((a, b) => b.edge - a.edge || b.roi - a.roi || b.odds - a.odds);
      const best = candidates[0];
      legs.push({ settled: best.settled, won: best.won, odds: best.odds });
    }
    if (legs.length === 0) continue;
    allLegs.push(...legs.map((l) => ({ ...l, dateIso })));
    days.push(summarizeDay(dateIso, legs));
  }

  days.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
  const totals = summarizeDay('all', allLegs);
  totals.dateIso = 'all';
  return { fromDate, toDate, days, totals };
}

export async function buildRulebookScreenResponse(args: {
  dateIso: string;
  source: 'archive' | 'live';
  fixtures: Fixture[];
  force?: boolean;
  generatedAt?: string;
}): Promise<RulebookScreenResponse> {
  const samples = await loadSamples(args.force === true);
  const historical = samples.filter((s) => s.date !== args.dateIso);
  const sampleDates = [...new Set(historical.map((s) => s.date))].sort();

  const rules = ruleStatsFor(samples, args.dateIso);
  const { matches, matchedPickCount } = matchFixtures(args.fixtures, rules, args.dateIso);
  const monitor = await buildMonitor({});

  return {
    dateIso: args.dateIso,
    source: args.source,
    generatedAt: args.generatedAt ?? new Date().toISOString(),
    rulebookVersion: RULEBOOK_VERSION,
    study: { firstDateIso: sampleDates[0] ?? null, lastDateIso: sampleDates[sampleDates.length - 1] ?? null, sampleDates: sampleDates.length, samplePicks: historical.length },
    excludedDateIso: args.dateIso,
    fixturesScanned: args.fixtures.length,
    fixturesWithMatches: matches.length,
    matchedPickCount,
    rules: rules.sort((a, b) => b.matchesToday - a.matchesToday || (b.hitRate ?? 0) - (a.hitRate ?? 0)),
    matches,
    monitor,
    caveats: [
      'Merged rulebook: 80% acca odds windows + locked-rules context guards (xG/league), qualified by historical hit rate with the reviewed day excluded (out-of-sample).',
      'One leg per match is enforced (best edge = hit-rate minus break-even) to avoid correlated same-match stacks.',
      'Guards fail closed when required xG is missing; DC-12 also skips low-xG/coin-flip draw profiles; U4.5 skips dual-high-xG shootouts and youth/reserve competitions.',
      'Hit rate is a frequency signal, not value/edge. Each rule shows break-even hit rate and historical ROI; do not treat frequency as profit.',
      'Monitor applies the fixed rulebook (windows + guards + one-per-match) across archived slates; retrospective ledger, not a live forward test.',
    ],
  };
}
