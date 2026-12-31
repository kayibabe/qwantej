import type { Fixture, MarketOption, MarketType } from '../../src/types/fixtures.ts';
import type { Acca80Match, Acca80Pick, Acca80RuleStat, Acca80ScreenResponse } from '../../src/types/analytics.ts';
import { evaluateMarketSettlement, marketSettlementMetrics } from '../../src/utils/accaMath.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { isPriced } from '../../src/utils/pickResolver.ts';
import { ACCA80_RULES } from '../../src/utils/acca80Rules.ts';
import { collectMarketSweepSamples, runMarketSweep, type MarketSweepSample } from './marketSweep.ts';
import { createSingleFlight, createTtlCache, registerAnalyticsCache } from './cache.ts';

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

export async function buildAcca80ScreenResponse(args: {
  dateIso: string;
  source: 'archive' | 'live';
  fixtures: Fixture[];
  force?: boolean;
  generatedAt?: string;
}): Promise<Acca80ScreenResponse> {
  const samples = await loadSamples(args.force === true);
  const historical = samples.filter((s) => s.date !== args.dateIso);
  const sampleDates = [...new Set(historical.map((s) => s.date))].sort();

  const ruleStats: Acca80RuleStat[] = ACCA80_RULES.map((rule) => {
    const rows = runMarketSweep(historical, {
      oddsBands: [{ label: `${rule.minOdds}-${rule.maxOdds}`, min: rule.minOdds, max: rule.maxOdds }],
      selections: [rule.key],
      prematchModes: ['all'],
      probabilityFloors: [0],
      minPicks: 1,
    });
    const row = rows[0];
    return {
      ...rule,
      picks: row?.picks ?? 0,
      wins: row?.wins ?? 0,
      losses: row?.losses ?? 0,
      hitRate: row?.hitRate ?? null,
      avgOdds: row?.avgOdds ?? null,
      roi: row?.roi ?? null,
      qualified: (row?.picks ?? 0) >= rule.minPicks && (row?.hitRate ?? 0) >= rule.minHitRate,
      matchesToday: 0,
    };
  });

  const byKey = new Map(ruleStats.filter((r) => r.qualified).map((r) => [r.key, r]));
  const matches: Acca80Match[] = [];
  for (const fixture of args.fixtures) {
    const seen = new Set<string>();
    const picks: Acca80Pick[] = [];
    for (const market of fixture.allMarkets ?? fixture.markets) {
      if (!isPriced(market)) continue;
      const resolved = resolveMarketSelection(market, fixture);
      const rule = byKey.get(resolved.key);
      if (!rule || seen.has(resolved.key)) continue;
      if (market.odds < rule.minOdds || market.odds > rule.maxOdds) continue;
      seen.add(resolved.key);
      rule.matchesToday += 1;
      const status = evaluateMarketSettlement(fixture, market);
      const metrics = marketSettlementMetrics(status, market.odds, 1);
      const payoutPerUnit = status === 'Pending' || status === 'Live' ? null : Math.round(metrics.returns * 100) / 100;
      picks.push({
        fixtureId: fixture.id,
        marketId: market.id,
        marketLabel: market.label,
        selectionKey: resolved.key,
        selectionLabel: resolved.label,
        marketType: resolved.marketType as MarketType,
        odds: market.odds,
        historicalHitRate: rule.hitRate,
        historicalPicks: rule.picks,
        historicalAvgOdds: rule.avgOdds,
        historicalRoi: rule.roi,
        ruleMinOdds: rule.minOdds,
        ruleMaxOdds: rule.maxOdds,
        status,
        resultDetail: resultDetail(fixture, market),
        payoutPerUnit,
      });
    }
    if (picks.length === 0) continue;
    picks.sort((a, b) => b.historicalHitRate! - a.historicalHitRate! || b.odds - a.odds);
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

  const matchedPickCount = matches.reduce((n, m) => n + m.picks.length, 0);
  return {
    dateIso: args.dateIso,
    source: args.source,
    generatedAt: args.generatedAt ?? new Date().toISOString(),
    study: { firstDateIso: sampleDates[0] ?? null, lastDateIso: sampleDates[sampleDates.length - 1] ?? null, sampleDates: sampleDates.length, samplePicks: historical.length },
    excludedDateIso: args.dateIso,
    fixturesScanned: args.fixtures.length,
    fixturesWithMatches: matches.length,
    matchedPickCount,
    rules: ruleStats.sort((a, b) => b.matchesToday - a.matchesToday || (b.hitRate ?? 0) - (a.hitRate ?? 0)),
    matches,
    caveats: [
      'Each market uses its own odds window (e.g. U4.5 1.15-1.25, others 1.15-1.20). A pick qualifies only when the price is inside that window.',
      'Historical hit rates come from all archived settled selections in that window, excluding the reviewed matchday (out-of-sample).',
      '80% hit rate is a frequency filter, not value/edge. All these rule windows are near break-even or negative ROI in the historical study; check ROI before using as acca legs.',
      'Avoid stacking correlated legs from the same match (related goal lines).',
    ],
  };
}
