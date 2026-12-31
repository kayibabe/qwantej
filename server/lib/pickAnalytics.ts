import type {
  AccaStrategy,
  Fixture,
  MarketOption,
  MarketType,
  SettlementStatus,
} from '../../src/types/fixtures.ts';
import type {
  FeaturedAnalyticsRow,
  FeaturedPickSample,
  FeaturedPickSource,
  MarketAnalyticsResponse,
  MarketAnalyticsRow,
  PickAnalyticsDay,
  PickAnalyticsResponse,
  PickAnalyticsRow,
} from '../../src/types/analytics.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  isWinningSettlement,
  marketSettlementMetrics,
} from '../../src/utils/accaMath.ts';
import { resolveFeaturedPick } from '../../src/utils/featuredPickSnapshot.ts';
import { isPriced } from '../../src/utils/pickResolver.ts';
import { isStrictPrematchPrice } from '../../src/utils/priceQuality.ts';
import {
  compareMarketTypes,
  compareSelections,
  isHalfGoalSelectionKey,
  resolveMarketSelection,
} from '../../src/utils/marketSelection.ts';
import { marketProbability } from '../../src/utils/probability.ts';
import { dnbPriceKind } from '../../src/utils/dnbPricing.ts';
import { mapWithConcurrency } from './concurrency.ts';
import { createTtlCache, registerAnalyticsCache } from './cache.ts';
import { listArchivedSlateDates, readArchivedSlate } from './slateArchive.ts';

/**
 * Inception-to-date record for the picks the engine already publishes.
 *
 * Unlike the board's 30-date hit-rate strip, this scan reads every archived
 * matchday and prices each settled pick at one flat unit. That makes hit rate,
 * net P&L and ROI directly comparable between the featured picks (angle, cover,
 * note) and the individual markets on the board. Void picks return their stake
 * and stay out of both the hit rate and the ROI denominator.
 *
 * Draw No Bet rows dated before the 2026-12-12 feed fix are dropped: the
 * archive stored First Half Winner prices under that label, and settling them
 * as full-time DNB invents voids and inflates ROI (see dnbPricing.ts). The
 * Match Slate filter study and the market-performance script do the same.
 */
const CACHE_TTL_MS = 10 * 60 * 1000;
const STAKE_PER_PICK = 1;
const ARCHIVE_READ_CONCURRENCY = 4;
const FEATURED_SOURCE_ORDER: FeaturedPickSource[] = ['angle', 'cover', 'note'];

interface Tally {
  key: string;
  label: string;
  firstDateIso?: string;
  lastDateIso?: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  returns: number;
  oddsSum: number;
  oddsCount: number;
  probabilitySum: number;
  probabilityCount: number;
}

interface SelectionTally extends Tally {
  marketType: MarketType;
}

interface FeaturedTally extends SelectionTally {
  source: FeaturedPickSource;
  /** Canonical selection key, shared with the individual-market rows. */
  selectionKey: string;
}

/** One settled selection pick, kept so odds floors can re-aggregate exactly. */
interface MarketSelectionSample {
  key: string;
  marketType: MarketType;
  odds: number;
  /** Margin-adjusted probability (percent), or null when unavailable. */
  probability: number | null;
  status: SettlementStatus;
}

const newTally = (key: string, label: string): Tally => ({
  key,
  label,
  settled: 0,
  wins: 0,
  losses: 0,
  voids: 0,
  stake: 0,
  returns: 0,
  oddsSum: 0,
  oddsCount: 0,
  probabilitySum: 0,
  probabilityCount: 0,
});

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

function isDecided(status: SettlementStatus): boolean {
  return isDecidedSettlement(status);
}

function record(
  tally: Tally,
  market: MarketOption,
  status: SettlementStatus,
  dateIso?: string
): void {
  const metrics = marketSettlementMetrics(status, market.odds, STAKE_PER_PICK);
  if (metrics.settled === 0) return;
  tally.settled += metrics.settled;
  if (dateIso) {
    if (!tally.firstDateIso || dateIso < tally.firstDateIso) tally.firstDateIso = dateIso;
    if (!tally.lastDateIso || dateIso > tally.lastDateIso) tally.lastDateIso = dateIso;
  }

  tally.voids += metrics.voids;
  if (metrics.stake === 0) {
    // A full void returns the whole stake, so it is neither risked nor
    // returned as profit. Counting it on both sides would inflate the
    // denominator and mask ROI.
    return;
  }

  // Quarter-line halves stake only part of the unit; weighting by the risked
  // stake keeps averages and ROI on the same denominator.
  tally.stake += metrics.stake;
  tally.oddsSum += market.odds * metrics.stake;
  tally.oddsCount += metrics.stake;
  const probability = marketProbability(market);
  if (Number.isFinite(probability)) {
    tally.probabilitySum += probability * metrics.stake;
    tally.probabilityCount += metrics.stake;
  }
  tally.wins += metrics.wins;
  tally.losses += metrics.losses;
  tally.returns += metrics.returns;
}

function toRow(tally: Tally): PickAnalyticsRow {
  const decided = tally.wins + tally.losses;
  const netPnl = round2(tally.returns - tally.stake);
  return {
    key: tally.key,
    label: tally.label,
    settled: tally.settled,
    wins: tally.wins,
    losses: tally.losses,
    voids: tally.voids,
    hitRate: decided > 0 ? round1((tally.wins / decided) * 100) : null,
    firstDateIso: tally.firstDateIso,
    lastDateIso: tally.lastDateIso,
    stake: round2(tally.stake),
    returns: round2(tally.returns),
    netPnl,
    roi: tally.stake > 0 ? round1((netPnl / tally.stake) * 100) : null,
    avgOdds: tally.oddsCount > 0 ? round2(tally.oddsSum / tally.oddsCount) : null,
    avgProbability:
      tally.probabilityCount > 0
        ? round1(tally.probabilitySum / tally.probabilityCount)
        : null,
  };
}

function getTally(
  map: Map<string, Tally>,
  key: string,
  label: string
): Tally {
  let tally = map.get(key);
  if (!tally) {
    tally = newTally(key, label);
    map.set(key, tally);
  }
  return tally;
}

/**
 * Settles a featured pick once and files it under both its card (angle, cover
 * or note) and the canonical selection it backed. The two views therefore can
 * never disagree: every row below a card is one of the picks in its roll-up.
 */
function recordFeaturedPick(
  source: FeaturedPickSource,
  aggregate: Tally,
  featuredDate: Tally,
  featuredSelections: Map<string, FeaturedTally>,
  samples: Map<string, FeaturedPickSample[]>,
  fixture: Fixture,
  market: MarketOption,
  dateIso: string
): void {
  const status = evaluateMarketSettlement(fixture, market);
  if (!isDecided(status)) return;

  record(aggregate, market, status, dateIso);
  record(featuredDate, market, status, dateIso);

  const resolved = resolveMarketSelection(market, fixture);
  const key = `${source}:${resolved.key}`;
  let tally = featuredSelections.get(key);
  if (!tally) {
    tally = {
      ...newTally(key, resolved.label),
      source,
      selectionKey: resolved.key,
      marketType: resolved.marketType,
    };
    featuredSelections.set(key, tally);
  }
  record(tally, market, status, dateIso);
  const metrics = marketSettlementMetrics(status, market.odds, STAKE_PER_PICK);
  const list = samples.get(key) ?? [];
  list.push({
    key,
    dateIso,
    odds: market.odds,
    won: isWinningSettlement(status),
    stake: metrics.stake,
    returned: metrics.returns,
    status,
    fixtureId: fixture.id,
    homeTeam: fixture.homeTeam,
    awayTeam: fixture.awayTeam,
    competition: fixture.competition,
    marketLabel: resolved.label,
  });
  samples.set(key, list);
}

function sampleFixture(fixture: Fixture, prematchOnly: boolean): boolean {
  const decided =
    fixture.status === 'Finished' &&
    fixture.score?.home !== null &&
    fixture.score?.home !== undefined &&
    fixture.score?.away !== null &&
    fixture.score?.away !== undefined &&
    fixture.markets.some(isPriced);
  // The prematch slice verifies the exact capture timestamps rather than
  // trusting the stored quality label (see isStrictPrematchPrice).
  return decided && (!prematchOnly || isStrictPrematchPrice(fixture));
}

/**
 * True for a Draw No Bet market whose archived price is a First Half Winner
 * quote (every matchday before the 2026-12-12 feed fix). Those rows cannot be
 * settled as full-time DNB, so every roll-up skips them.
 */
function isInvalidDnb(market: MarketOption, dateIso: string): boolean {
  return (
    market.marketType === 'Draw No Bet' &&
    dnbPriceKind(dateIso) === 'fh-winner'
  );
}

function qualityKey(fixture: Fixture): 'prematch' | 'live' | 'unknown' {
  return fixture.priceQuality === 'prematch' || fixture.priceQuality === 'live'
    ? fixture.priceQuality
    : 'unknown';
}

function buildDaily(
  featuredByDate: Map<string, Tally>,
  marketByDate: Map<string, Tally>
): PickAnalyticsDay[] {
  const dates = [
    ...new Set([...featuredByDate.keys(), ...marketByDate.keys()]),
  ].sort();
  let cumulativeFeatured = 0;
  let cumulativeMarkets = 0;

  return dates.map((dateIso) => {
    const featured = toRow(
      featuredByDate.get(dateIso) ?? newTally(dateIso, dateIso)
    );
    const markets = toRow(
      marketByDate.get(dateIso) ?? newTally(dateIso, dateIso)
    );
    cumulativeFeatured = round2(cumulativeFeatured + featured.netPnl);
    cumulativeMarkets = round2(cumulativeMarkets + markets.netPnl);

    return {
      dateIso,
      settled: featured.settled + markets.settled,
      featuredNetPnl: featured.netPnl,
      marketNetPnl: markets.netPnl,
      cumulativeFeatured,
      cumulativeMarkets,
    };
  });
}

const cache = createTtlCache<PickAnalyticsResponse>(CACHE_TTL_MS, 8);
const marketSampleCache = createTtlCache<MarketSelectionSample[]>(
  CACHE_TTL_MS,
  8
);
registerAnalyticsCache(() => {
  cache.clear();
  marketSampleCache.clear();
});

function sortTypeRows(rows: MarketAnalyticsRow[]): MarketAnalyticsRow[] {
  return rows.sort(
    (a, b) =>
      compareMarketTypes(a.marketType, b.marketType) ||
      a.label.localeCompare(b.label)
  );
}

function sortSelectionRows(rows: MarketAnalyticsRow[]): MarketAnalyticsRow[] {
  return rows.sort(
    (a, b) =>
      compareSelections(a, b) ||
      b.settled - a.settled ||
      a.label.localeCompare(b.label)
  );
}

function addMarketSample(tally: Tally, sample: MarketSelectionSample): void {
  const metrics = marketSettlementMetrics(
    sample.status,
    sample.odds,
    STAKE_PER_PICK
  );
  if (metrics.settled === 0) return;
  tally.settled += metrics.settled;
  tally.voids += metrics.voids;
  if (metrics.stake === 0) return;
  tally.stake += metrics.stake;
  tally.oddsSum += sample.odds * metrics.stake;
  tally.oddsCount += metrics.stake;
  if (sample.probability !== null) {
    tally.probabilitySum += sample.probability * metrics.stake;
    tally.probabilityCount += metrics.stake;
  }
  tally.wins += metrics.wins;
  tally.losses += metrics.losses;
  tally.returns += metrics.returns;
}

function aggregateFilteredMarkets(
  base: PickAnalyticsResponse,
  samples: MarketSelectionSample[],
  minOdds: number
): MarketAnalyticsResponse {
  const metadata = new Map(
    base.marketsBySelection.map((row) => [row.key, row])
  );
  const typeTallies = new Map<string, Tally>();
  const selectionTallies = new Map<string, SelectionTally>();
  let marketPicks = 0;

  for (const sample of samples) {
    if (sample.odds < minOdds) continue;
    const meta = metadata.get(sample.key);
    if (!meta) continue;
    let selection = selectionTallies.get(sample.key);
    if (!selection) {
      selection = {
        ...newTally(sample.key, meta.label),
        marketType: meta.marketType,
      };
      selectionTallies.set(sample.key, selection);
    }
    addMarketSample(selection, sample);
    if (!isHalfGoalSelectionKey(sample.key)) {
      addMarketSample(
        getTally(typeTallies, sample.marketType, sample.marketType),
        sample
      );
      marketPicks += 1;
    }
  }

  return {
    strategy: base.strategy,
    generatedAt: base.generatedAt,
    minOdds,
    marketPicks,
    marketsByType: sortTypeRows(
      [...typeTallies.values()].map((tally) => ({
        ...toRow(tally),
        marketType: tally.key as MarketAnalyticsRow['marketType'],
      }))
    ),
    marketsBySelection: sortSelectionRows(
      [...selectionTallies.values()].map((tally) => ({
        ...toRow(tally),
        marketType: tally.marketType,
      }))
    ),
  };
}

export async function computePickAnalytics(
  strategy: AccaStrategy,
  force = false,
  options: { prematchOnly?: boolean } = {}
): Promise<PickAnalyticsResponse> {
  const prematchOnly = options.prematchOnly === true;
  const cacheKey = `${strategy}:${prematchOnly ? 'prematch' : 'all'}`;
  const cached = cache.get(cacheKey);
  if (cached && marketSampleCache.get(cacheKey) && !force) return cached;

  const dates = await listArchivedSlateDates();
  const slates: (Awaited<ReturnType<typeof readArchivedSlate>> | undefined)[] =
    new Array(dates.length);
  await mapWithConcurrency(dates, ARCHIVE_READ_CONCURRENCY, async (dateIso, i) => {
    slates[i] = await readArchivedSlate(dateIso);
  });

  const angle = newTally('angle', 'Model angle');
  const cover = newTally('cover', 'Alternative cover');
  const note = newTally('note', 'Research note');
  const featuredSelections = new Map<string, FeaturedTally>();
  const featuredSamples = new Map<string, FeaturedPickSample[]>();
  const marketsByType = new Map<string, Tally>();
  const selections = new Map<string, SelectionTally>();
  const marketSamples: MarketSelectionSample[] = [];
  const featuredByDate = new Map<string, Tally>();
  const marketByDate = new Map<string, Tally>();
  const priceQuality = { prematch: 0, live: 0, unknown: 0 };
  const usedDates: string[] = [];
  const seenFixtureIds = new Set<string>();
  let sampleFixtures = 0;
  let duplicateFixtures = 0;
  let marketPicks = 0;

  for (let i = 0; i < dates.length; i += 1) {
    const dateIso = dates[i];
    const slate = slates[i];
    if (!slate) continue;

    let dateUsed = false;
    for (const fixture of slate.fixtures) {
      if (!sampleFixture(fixture, prematchOnly)) continue;
      // The same fixture must not be counted twice when it appears under more
      // than one archived date; the earliest capture wins.
      if (seenFixtureIds.has(fixture.id)) {
        duplicateFixtures += 1;
        continue;
      }
      seenFixtureIds.add(fixture.id);
      dateUsed = true;
      sampleFixtures += 1;

      const featuredDate = getTally(featuredByDate, dateIso, dateIso);
      for (const source of ['angle', 'cover', 'note'] as const) {
        const market = resolveFeaturedPick(fixture, strategy, source);
        if (!market || isInvalidDnb(market, dateIso)) continue;
        const aggregate = source === 'angle' ? angle : source === 'cover' ? cover : note;
        recordFeaturedPick(
          source,
          aggregate,
          featuredDate,
          featuredSelections,
          featuredSamples,
          fixture,
          market,
          dateIso
        );
      }

      // New archives keep the full priced ladder in `allMarkets` while the
      // board only sees five headlines. Older archives have no such field.
      for (const market of fixture.allMarkets ?? fixture.markets) {
        if (!isPriced(market)) continue;
        if (isInvalidDnb(market, dateIso)) continue;
        const status = evaluateMarketSettlement(fixture, market);
        if (!isDecided(status)) continue;

        const resolved = resolveMarketSelection(market, fixture);
        // Half-time goal ladders settle and chart as their own selection rows,
        // but stay out of market-type totals, the daily market-PnL series and
        // the headline pick count, which all compare the 90-minute book.
        if (!isHalfGoalSelectionKey(resolved.key)) {
          const byType = getTally(
            marketsByType,
            market.marketType,
            market.marketType
          );
          record(byType, market, status);
          record(
            getTally(marketByDate, dateIso, dateIso),
            market,
            status
          );
          priceQuality[qualityKey(fixture)] += 1;
          marketPicks += 1;
        }

        let selection = selections.get(resolved.key);
        if (!selection) {
          selection = {
            ...newTally(resolved.key, resolved.label),
            marketType: resolved.marketType,
          };
          selections.set(resolved.key, selection);
        }
        record(selection, market, status);
        const probability = marketProbability(market);
        marketSamples.push({
          key: resolved.key,
          marketType: market.marketType,
          odds: market.odds,
          probability: Number.isFinite(probability) ? probability : null,
          status,
        });
      }
    }
    if (dateUsed) usedDates.push(dateIso);
  }

  const sortedDates = [...usedDates].sort();
  const byTypeRows: MarketAnalyticsRow[] = sortTypeRows(
    [...marketsByType.values()].map((tally) => ({
      ...toRow(tally),
      marketType: tally.key as MarketAnalyticsRow['marketType'],
    }))
  );
  const selectionRows: MarketAnalyticsRow[] = sortSelectionRows(
    [...selections.values()].map((tally) => ({
      ...toRow(tally),
      marketType: tally.marketType,
    }))
  );
  const featuredSelectionRows: FeaturedAnalyticsRow[] = [
    ...featuredSelections.values(),
  ]
    .map((tally) => ({
      ...toRow(tally),
      source: tally.source,
      selectionKey: tally.selectionKey,
      marketType: tally.marketType,
    }))
    .sort(
      (a, b) =>
        FEATURED_SOURCE_ORDER.indexOf(a.source) -
          FEATURED_SOURCE_ORDER.indexOf(b.source) ||
        // `key` carries the source prefix; compare on the canonical part so
        // the same Home/Goals/BTTS/Double Chance/DNB order is used throughout.
        compareSelections(
          { ...a, key: a.selectionKey },
          { ...b, key: b.selectionKey }
        ) ||
        b.settled - a.settled ||
        a.label.localeCompare(b.label)
    );

  const result: PickAnalyticsResponse = {
    strategy,
    generatedAt: new Date().toISOString(),
    firstDateIso: sortedDates[0] ?? null,
    lastDateIso: sortedDates[sortedDates.length - 1] ?? null,
    sampleDates: sortedDates.length,
    sampleFixtures,
    duplicateFixtures,
    marketPicks,
    stakePerPick: STAKE_PER_PICK,
    priceQuality,
    featured: [toRow(angle), toRow(cover), toRow(note)],
    featuredBySelection: featuredSelectionRows,
    marketsByType: byTypeRows,
    marketsBySelection: selectionRows,
    daily: buildDaily(featuredByDate, marketByDate),
    featuredSelectionSamples: [...featuredSamples.values()].flat(),
  };
  cache.set(cacheKey, result);
  marketSampleCache.set(cacheKey, marketSamples);
  return result;
}

/**
 * Individual-markets table, optionally restricted to picks whose own archived
 * odds clear `minOdds`. Unlike filtering the pre-aggregated rows on average
 * odds, this re-settles the subset from the stored pick samples, so hit rate,
 * P&L and ROI describe only the picked prices at or above the floor.
 */
export async function computeMarketAnalytics(
  strategy: AccaStrategy,
  options: { prematchOnly?: boolean; minOdds?: number | null; force?: boolean } = {}
): Promise<MarketAnalyticsResponse> {
  const prematchOnly = options.prematchOnly === true;
  const force = options.force === true;
  const minOdds =
    typeof options.minOdds === 'number' &&
    Number.isFinite(options.minOdds) &&
    options.minOdds > 0
      ? options.minOdds
      : null;
  const base = await computePickAnalytics(strategy, force, { prematchOnly });
  if (minOdds === null) {
    return {
      strategy: base.strategy,
      generatedAt: base.generatedAt,
      minOdds: null,
      marketPicks: base.marketPicks,
      marketsByType: base.marketsByType,
      marketsBySelection: base.marketsBySelection,
    };
  }
  const cacheKey = `${strategy}:${prematchOnly ? 'prematch' : 'all'}`;
  const samples = marketSampleCache.get(cacheKey) ?? [];
  return aggregateFilteredMarkets(base, samples, minOdds);
}
