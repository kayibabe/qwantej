import type { Fixture, MarketOption, MarketType } from '../../src/types/fixtures.ts';
import type {
  HitRateScreenCriteria,
  HitRateScreenMarket,
  HitRateScreenMatch,
  HitRateScreenPick,
  HitRateScreenResponse,
} from '../../src/types/analytics.ts';
import { evaluateMarketSettlement, marketSettlementMetrics } from '../../src/utils/accaMath.ts';
import { dnbPriceKind } from '../../src/utils/dnbPricing.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { isPriced } from '../../src/utils/pickResolver.ts';
import { marketProbability } from '../../src/utils/probability.ts';
import { createSingleFlight, createTtlCache, registerAnalyticsCache } from './cache.ts';
import {
  collectMarketSweepSamples,
  runMarketSweep,
  type MarketSweepSample,
} from './marketSweep.ts';

/**
 * Daily hit-rate screen.
 *
 * Two deliberately separate steps:
 *   1. The historical study aggregates every settled archived selection at the
 *      odds floor (all market parameters: every selection key, matchday and
 *      price-quality band, with no probability floor). A selection key qualifies
 *      only when its settled sample is large enough and its hit rate clears the
 *      threshold. The reviewed matchday is excluded from the study so the labels
 *      are out-of-sample.
 *   2. The reviewed matchday's priced fixtures are scanned for the qualifying
 *      keys at or above the same odds floor.
 *
 * Hit rate alone is not an edge signal. Short prices can clear a 70% hit-rate
 * floor while still losing money after bookmaker margin; the response carries
 * the historical ROI and caveats so the screen cannot be read as a value call.
 */

export const DEFAULT_HIT_RATE_CRITERIA: HitRateScreenCriteria = {
  minHitRate: 70,
  // Strictly more than 1,000 selected matches, as the screen's original rule.
  minPicks: 1001,
  minOdds: 1.2,
};

const CACHE_TTL_MS = 10 * 60 * 1000;
const sampleCache = createTtlCache<MarketSweepSample[]>(CACHE_TTL_MS, 1);
const sampleFlight = createSingleFlight<MarketSweepSample[]>();
registerAnalyticsCache(() => sampleCache.clear());

export async function loadHitRateSamples(
  force = false
): Promise<MarketSweepSample[]> {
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

export interface HistoricalQualifier extends HitRateScreenMarket {
  /** Filled for one matchday; zero until matching runs. */
  matchCount: number;
}

export function selectHitRateQualifiers(
  samples: MarketSweepSample[],
  criteria: HitRateScreenCriteria,
  excludeDateIso?: string | null
): HistoricalQualifier[] {
  const historical = excludeDateIso
    ? samples.filter((sample) => sample.date !== excludeDateIso)
    : samples;
  if (historical.length === 0) return [];

  const rows = runMarketSweep(historical, {
    oddsBands: [
      {
        label: `>=${criteria.minOdds}`,
        min: criteria.minOdds,
        max: null,
      },
    ],
    prematchModes: ['all'],
    probabilityFloors: [0],
    minPicks: 1,
  });

  return rows
    .filter(
      (row) =>
        row.picks >= criteria.minPicks &&
        row.hitRate !== null &&
        row.hitRate >= criteria.minHitRate
    )
    .map((row) => ({
      key: row.key,
      label: row.label,
      marketType: row.marketType as MarketType,
      picks: row.picks,
      wins: row.wins,
      losses: row.losses,
      hitRate: row.hitRate,
      avgOdds: row.avgOdds,
      stake: row.stake,
      returns: row.returns,
      pnl: row.pnl,
      roi: row.roi,
      matchCount: 0,
    }))
    .sort(
      (a, b) =>
        b.picks - a.picks ||
        (b.hitRate ?? 0) - (a.hitRate ?? 0) ||
        a.label.localeCompare(b.label)
    );
}

function fixtureScore(fixture: Fixture): string | null {
  const home = fixture.score?.home;
  const away = fixture.score?.away;
  if (typeof home !== 'number' || typeof away !== 'number') return null;
  return `${home}-${away}`;
}

function goalsDetail(fixture: Fixture, market: MarketOption): string {
  const home = fixture.score?.home;
  const away = fixture.score?.away;
  const htHome = fixture.score?.halftimeHome;
  const htAway = fixture.score?.halftimeAway;
  const label = `${market.label} ${market.id}`.toLowerCase();
  const hasScore = typeof home === 'number' && typeof away === 'number';
  const hasHt = typeof htHome === 'number' && typeof htAway === 'number';
  if (!hasScore) return 'Match score not available yet.';
  const total = (home as number) + (away as number);
  const htTotal = hasHt ? (htHome as number) + (htAway as number) : null;
  const shTotal = hasHt ? total - (htTotal as number) : null;
  const is2h = label.includes('2h') || label.includes('2nd half') || label.includes('second half');
  const is1h = label.includes('1h') || label.includes('1st half') || label.includes('first half');
  if (is2h && shTotal !== null) return `2nd half goals: ${shTotal} (HT ${htHome}-${htAway}, FT ${home}-${away}).`;
  if (is1h && htTotal !== null) return `1st half goals: ${htTotal} (HT ${htHome}-${htAway}).`;
  if (market.marketType === 'BTTS') return `Both teams scored: ${(home as number) > 0 && (away as number) > 0 ? 'yes' : 'no'} (FT ${home}-${away}).`;
  if (market.marketType === '1X2' || market.marketType === 'Double Chance' || market.marketType === 'Draw No Bet') {
    return `Full time: ${home}-${away}${hasHt ? ` (HT ${htHome}-${htAway})` : ''}.`;
  }
  return `Total goals: ${total} (FT ${home}-${away}${hasHt ? `, HT ${htHome}-${htAway}` : ''}).`;
}

function isExcludedHistoricalDnb(
  market: MarketOption,
  dateIso: string
): boolean {
  return (
    market.marketType === 'Draw No Bet' && dnbPriceKind(dateIso) === 'fh-winner'
  );
}

export function matchFixturesToQualifiedMarkets(
  fixtures: Fixture[],
  qualifiers: HistoricalQualifier[],
  options: { dateIso: string; minOdds: number }
): { matches: HitRateScreenMatch[]; markets: HitRateScreenMarket[] } {
  const byKey = new Map(qualifiers.map((row) => [row.key, row]));
  const matchCounts = new Map<string, number>();
  const matches: HitRateScreenMatch[] = [];

  for (const fixture of fixtures) {
    const seenKeys = new Set<string>();
    const picks: HitRateScreenPick[] = [];
    for (const market of fixture.allMarkets ?? fixture.markets) {
      if (!isPriced(market)) continue;
      if (market.odds < options.minOdds) continue;
      if (isExcludedHistoricalDnb(market, options.dateIso)) continue;

      const resolved = resolveMarketSelection(market, fixture);
      const qualifier = byKey.get(resolved.key);
      if (!qualifier || seenKeys.has(resolved.key)) continue;
      seenKeys.add(resolved.key);
      matchCounts.set(qualifier.key, (matchCounts.get(qualifier.key) ?? 0) + 1);

      const status = evaluateMarketSettlement(fixture, market);
      const metrics = marketSettlementMetrics(status, market.odds, 1);
      const payoutPerUnit = status === 'Pending' || status === 'Live' ? null : Math.round(metrics.returns * 100) / 100;
      picks.push({
        fixtureId: fixture.id,
        marketId: market.id,
        marketLabel: market.label,
        selectionKey: resolved.key,
        selectionLabel: resolved.label,
        marketType: resolved.marketType,
        odds: market.odds,
        impliedProbability: market.impliedProbability,
        fairProbability: Number.isFinite(market.fairProbability as number)
          ? (market.fairProbability as number)
          : null,
        historicalHitRate: qualifier.hitRate,
        historicalPicks: qualifier.picks,
        historicalAvgOdds: qualifier.avgOdds,
        status,
        resultDetail: goalsDetail(fixture, market),
        payoutPerUnit,
      });
    }

    if (picks.length === 0) continue;
    picks.sort(
      (a, b) =>
        b.odds - a.odds ||
        a.selectionLabel.localeCompare(b.selectionLabel)
    );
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

  matches.sort(
    (a, b) =>
      (a.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) -
        (b.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) ||
      a.homeTeam.localeCompare(b.homeTeam)
  );

  const markets = qualifiers
    .map((row) => ({
      ...row,
      matchCount: matchCounts.get(row.key) ?? 0,
    }))
    .sort(
      (a, b) =>
        b.matchCount - a.matchCount ||
        b.picks - a.picks ||
        (b.hitRate ?? 0) - (a.hitRate ?? 0) ||
        a.label.localeCompare(b.label)
    );

  return { matches, markets };
}

export function buildHitRateScreenResponse(args: {
  dateIso: string;
  source: 'archive' | 'live';
  fixtures: Fixture[];
  samples: MarketSweepSample[];
  criteria: HitRateScreenCriteria;
  generatedAt?: string;
}): HitRateScreenResponse {
  const { dateIso, source, fixtures, samples, criteria } = args;
  const historical = samples.filter((sample) => sample.date !== dateIso);
  const qualifiers = selectHitRateQualifiers(samples, criteria, dateIso);
  const { matches, markets } = matchFixturesToQualifiedMarkets(fixtures, qualifiers, {
    dateIso,
    minOdds: criteria.minOdds,
  });
  const sampleDates = [...new Set(historical.map((sample) => sample.date))].sort();
  const matchedPickCount = matches.reduce(
    (total, match) => total + match.picks.length,
    0
  );
  const breakEvenAtFloor = 100 / criteria.minOdds;

  return {
    dateIso,
    source,
    generatedAt: args.generatedAt ?? new Date().toISOString(),
    criteria,
    study: {
      firstDateIso: sampleDates[0] ?? null,
      lastDateIso: sampleDates[sampleDates.length - 1] ?? null,
      sampleDates: sampleDates.length,
      samplePicks: historical.length,
    },
    excludedDateIso: dateIso,
    fixturesScanned: fixtures.length,
    fixturesWithMatches: matches.length,
    matchedPickCount,
    qualifiedMarkets: markets,
    matches,
    caveats: [
      `History uses every archived settled selection at odds >= ${criteria.minOdds.toFixed(2)}, with ${criteria.minPicks} minimum picks and a ${criteria.minHitRate}% hit-rate floor.`,
      `Hit rate is not edge: at odds ${criteria.minOdds.toFixed(2)} the break-even hit rate is ${breakEvenAtFloor.toFixed(1)}%. Short-priced markets can clear a 70% hit-rate floor and still lose money after bookmaker margin.`,
      `The reviewed matchday (${dateIso}) is left out of the historical study so its labels are out-of-sample.`,
      'Descriptive research only; not betting advice or a staking signal.',
    ],
  };
}
