import 'dotenv/config';
import type { Fixture } from '../src/types/fixtures.ts';
import {
  fetchApiFootball,
  getApiFootballLimits,
  resolveApiFootballKey,
  type RawApiFixture,
  type RawApiOddsItem,
} from '../server/lib/apiFootball.ts';
import { mapWithConcurrency } from '../server/lib/concurrency.ts';
import { buildMarketsFromOdds, toFixture } from '../server/lib/markets.ts';
import {
  listArchivedSlateDates,
  mergeArchivedMarketAdditions,
  readArchivedSlate,
  writeArchivedSlate,
} from '../server/lib/slateArchive.ts';
import {
  isIsoDate,
  parseCliArgs,
  requestsPerMinuteFrom,
  sleep,
} from './lib/cli.ts';

/**
 * Backfills the durable slate archive without starting a new price era.
 *
 * 1. Finished fixtures with no half-time score get their public result fetched
 *    again so half-time ladders can settle.
 * 2. Already-priced fixtures get any market the current parser extracts (the
 *    full goal ladder, every Double Chance side and the half-time ladders)
 *    that the archived ladder never captured. Archived ids keep their frozen
 *    prices and picks; only `allMarkets` grows.
 *
 * Upstream only retains odds for recent matchdays. Dates whose odds feed has
 * expired are reported and skipped; their frozen prices stay as captured.
 *
 *   npx tsx scripts/backfill-market-catalog.ts
 *   npx tsx scripts/backfill-market-catalog.ts --write
 *   npx tsx scripts/backfill-market-catalog.ts --write --from=2026-12-13 --to=2026-12-20
 */

const RESULT_BATCH_SIZE = 20;
const ODDS_PAGE_CONCURRENCY = 4;
const DEFAULT_MAX_ODDS_PAGES = 100;

interface Options {
  write: boolean;
  fromDateIso?: string;
  toDateIso?: string;
  maxPages: number;
  requestsPerMinute: number;
}

function parseOptions(argv: string[]): Options {
  const parsed = parseCliArgs(argv);
  if (parsed.positionals.length > 0) {
    throw new Error(`Unknown option: ${parsed.positionals[0]}`);
  }
  for (const flag of parsed.flags) {
    if (flag !== 'write') throw new Error(`Unknown option: --${flag}`);
  }
  for (const key of parsed.values.keys()) {
    if (!['from', 'to', 'max-pages', 'rate'].includes(key)) {
      throw new Error(`Unknown option: --${key}`);
    }
  }

  const fromDateIso = parsed.values.get('from');
  if (fromDateIso !== undefined && !isIsoDate(fromDateIso)) {
    throw new Error(`Invalid --from value: ${fromDateIso}`);
  }
  const toDateIso = parsed.values.get('to');
  if (toDateIso !== undefined && !isIsoDate(toDateIso)) {
    throw new Error(`Invalid --to value: ${toDateIso}`);
  }

  let maxPages = DEFAULT_MAX_ODDS_PAGES;
  const maxPagesRaw = parsed.values.get('max-pages');
  if (maxPagesRaw !== undefined) {
    const value = Number(maxPagesRaw);
    if (!Number.isFinite(value) || value < 1) {
      throw new Error(`Invalid --max-pages value: --max-pages=${maxPagesRaw}`);
    }
    maxPages = Math.floor(value);
  }

  return {
    write: parsed.flags.has('write'),
    fromDateIso,
    toDateIso,
    maxPages,
    requestsPerMinute: requestsPerMinuteFrom(parsed.values.get('rate')),
  };
}

let requestIntervalMs = 1000;
let lastRequestAt = 0;

/** API-Football enforces a per-minute request cap; space calls out evenly. */
async function throttledFetch<T>(
  endpoint: string,
  params: Record<string, string | number>
) {
  const wait = lastRequestAt + requestIntervalMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
  return fetchApiFootball<T>(endpoint, params);
}

function missingHalftime(fixture: Fixture): boolean {
  return (
    fixture.status === 'Finished' &&
    (typeof fixture.score?.halftimeHome !== 'number' ||
      typeof fixture.score?.halftimeAway !== 'number')
  );
}

/** Fresh result fields only; the archived prices, picks and prose stay. */
function overlayResult(fixture: Fixture, update: Fixture): Fixture {
  const before = fixture.score;
  const after = update.score;
  const score = {
    home: after?.home ?? before?.home ?? null,
    away: after?.away ?? before?.away ?? null,
    halftimeHome: after?.halftimeHome ?? before?.halftimeHome ?? null,
    halftimeAway: after?.halftimeAway ?? before?.halftimeAway ?? null,
  };
  const changed =
    fixture.status !== update.status ||
    fixture.statusShort !== update.statusShort ||
    fixture.awaitingResult !== update.awaitingResult ||
    before?.home !== score.home ||
    before?.away !== score.away ||
    before?.halftimeHome !== score.halftimeHome ||
    before?.halftimeAway !== score.halftimeAway;
  if (!changed) return fixture;

  return {
    ...fixture,
    status: update.status,
    statusShort: update.statusShort,
    statusLong: update.statusLong,
    awaitingResult: update.awaitingResult,
    score,
    tacticalSummary: update.tacticalSummary || fixture.tacticalSummary,
  };
}

async function fetchFreshResults(
  dateIso: string,
  ids: string[]
): Promise<{ byId: Map<string, Fixture>; requests: number }> {
  const byId = new Map<string, Fixture>();
  let requests = 0;

  for (let offset = 0; offset < ids.length; offset += RESULT_BATCH_SIZE) {
    const response = await throttledFetch<RawApiFixture>('/fixtures', {
      ids: ids.slice(offset, offset + RESULT_BATCH_SIZE).join('-'),
    });
    requests += 1;
    const nowMs = Date.now();
    for (const raw of response.response ?? []) {
      const fixture = toFixture(raw, undefined, dateIso, nowMs);
      byId.set(fixture.id, fixture);
    }
  }

  return { byId, requests };
}

async function fetchOddsForDate(
  dateIso: string,
  maxPages: number
): Promise<{
  byFixtureId: Map<number, RawApiOddsItem>;
  requests: number;
  truncated: boolean;
}> {
  const byFixtureId = new Map<number, RawApiOddsItem>();
  let requests = 0;
  const first = await throttledFetch<RawApiOddsItem>('/odds', {
    date: dateIso,
    page: 1,
  });
  requests += 1;
  const add = (items: RawApiOddsItem[] | undefined): void => {
    for (const item of items ?? []) {
      if (item.fixture?.id) byFixtureId.set(item.fixture.id, item);
    }
  };
  add(first.response);

  const totalPages = first.paging?.total ?? 1;
  const pageCount = Math.min(totalPages, maxPages);
  const pages = Array.from(
    { length: Math.max(0, pageCount - 1) },
    (_, index) => index + 2
  );
  await mapWithConcurrency(pages, ODDS_PAGE_CONCURRENCY, async (page) => {
    const response = await throttledFetch<RawApiOddsItem>('/odds', {
      date: dateIso,
      page,
    });
    requests += 1;
    add(response.response);
  });

  return { byFixtureId, requests, truncated: totalPages > maxPages };
}

type MarketFamily = 'half' | 'ou35' | 'dc' | 'other';

function marketFamily(marketId: string): MarketFamily {
  if (/-ou-u?(1h|2h)-/.test(marketId)) return 'half';
  if (/-ou-u?35$/.test(marketId)) return 'ou35';
  if (/-dc-(1x|x2|12)$/.test(marketId)) return 'dc';
  return 'other';
}

async function main(): Promise<void> {
  const started = Date.now();
  const options = parseOptions(process.argv.slice(2));
  requestIntervalMs = Math.ceil(60_000 / options.requestsPerMinute);

  if (!resolveApiFootballKey()) {
    console.error(
      '[market-catalog] API_FOOTBALL_KEY is not configured; nothing to do.'
    );
    process.exitCode = 1;
    return;
  }

  const allDates = await listArchivedSlateDates();
  const dates = allDates
    .filter(
      (dateIso) =>
        (!options.fromDateIso || dateIso >= options.fromDateIso) &&
        (!options.toDateIso || dateIso <= options.toDateIso)
    )
    .sort();

  console.log(
    `[market-catalog] scanning ${dates.length} archived matchday(s)` +
      (options.fromDateIso ? ` from ${options.fromDateIso}` : '') +
      (options.toDateIso ? ` to ${options.toDateIso}` : '') +
      ` at max ${options.requestsPerMinute} requests/min` +
      (options.write ? '' : ' (dry run)')
  );

  let totalRequests = 0;
  let datesChanged = 0;
  let halftimesFilled = 0;
  let fixturesWithAdditions = 0;
  let marketsAdded = 0;
  let addedHalf = 0;
  let addedOu35 = 0;
  let addedDc = 0;
  let addedOther = 0;

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;

    let fixtures = slate.fixtures;
    let requests = 0;
    let dateHalftimes = 0;

    const missingIds = fixtures
      .filter(missingHalftime)
      .map((fixture) => fixture.id)
      .filter((id) => /^\d+$/.test(id));
    if (missingIds.length > 0) {
      const freshResults = await fetchFreshResults(dateIso, missingIds);
      requests += freshResults.requests;
      fixtures = fixtures.map((fixture) => {
        if (!missingHalftime(fixture)) return fixture;
        const update = freshResults.byId.get(fixture.id);
        if (!update) return fixture;
        const merged = overlayResult(fixture, update);
        if (
          merged !== fixture &&
          typeof merged.score?.halftimeHome === 'number' &&
          typeof merged.score?.halftimeAway === 'number'
        ) {
          dateHalftimes += 1;
        }
        return merged;
      });
    }

    const priced = fixtures.filter((fixture) => fixture.markets.length > 0);
    let dateWithOdds = 0;
    let dateAdded = 0;
    let dateHalf = 0;
    let dateOu35 = 0;
    let dateDc = 0;
    let dateOther = 0;
    let dateFixturesWithAdditions = 0;
    let oddsTruncated = false;

    if (priced.length > 0) {
      const odds = await fetchOddsForDate(dateIso, options.maxPages);
      requests += odds.requests;
      oddsTruncated = odds.truncated;

      const freshSources: Fixture[] = [];
      for (const fixture of priced) {
        if (!/^\d+$/.test(fixture.id)) continue;
        const entry = odds.byFixtureId.get(Number(fixture.id));
        if (!entry) continue;
        dateWithOdds += 1;
        const built = buildMarketsFromOdds(
          fixture.id,
          fixture.homeTeam,
          fixture.awayTeam,
          entry
        );
        if (built.allMarkets.length === 0) continue;
        freshSources.push({
          ...fixture,
          markets: built.markets,
          allMarkets: built.allMarkets,
        });
      }

      const merged = mergeArchivedMarketAdditions(fixtures, freshSources);
      fixtures = fixtures.map((fixture, index) => {
        const next = merged[index];
        if (!next || next === fixture) return fixture;
        const beforeIds = new Set(
          (fixture.allMarkets ?? fixture.markets).map((market) => market.id)
        );
        const additions = (next.allMarkets ?? next.markets).filter(
          (market) => !beforeIds.has(market.id)
        );
        if (additions.length === 0) return fixture;
        dateFixturesWithAdditions += 1;
        for (const market of additions) {
          dateAdded += 1;
          const family = marketFamily(market.id);
          if (family === 'half') dateHalf += 1;
          else if (family === 'ou35') dateOu35 += 1;
          else if (family === 'dc') dateDc += 1;
          else dateOther += 1;
        }
        return next;
      });
    }

    const changed = fixtures.some(
      (fixture, index) => fixture !== slate.fixtures[index]
    );
    let written = false;
    if (changed && options.write) {
      written = await writeArchivedSlate(
        {
          dateIso,
          capturedAt: slate.capturedAt,
          updatedAt: new Date().toISOString(),
          fixtures,
        },
        { expectedUpdatedAt: slate.updatedAt }
      );
      if (!written) {
        throw new Error(
          `${dateIso} archive changed while backfilling; rerun to apply`
        );
      }
      datesChanged += 1;
    }

    totalRequests += requests;
    halftimesFilled += dateHalftimes;
    fixturesWithAdditions += dateFixturesWithAdditions;
    marketsAdded += dateAdded;
    addedHalf += dateHalf;
    addedOu35 += dateOu35;
    addedDc += dateDc;
    addedOther += dateOther;

    if (changed || dateHalftimes > 0 || requests > 0) {
      console.log(
        `[market-catalog] ${dateIso} · fixtures=${fixtures.length} ` +
          `priced=${priced.length} withFreshOdds=${dateWithOdds} ` +
          `requests=${requests} · HTfilled=${dateHalftimes} ` +
          `fixturesUpdated=${dateFixturesWithAdditions} added=${dateAdded} ` +
          `(half=${dateHalf} ou35=${dateOu35} dc=${dateDc} other=${dateOther})` +
          (oddsTruncated ? ' · odds pages truncated' : '') +
          (changed ? (written ? ' · written' : ' · would write') : '')
      );
    }
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `[market-catalog] done in ${seconds}s · ${totalRequests} request(s) · ` +
      `${halftimesFilled} half-time score(s) filled · ` +
      `${fixturesWithAdditions} fixture ladder(s) extended · ` +
      `${marketsAdded} market(s) added ` +
      `(half=${addedHalf} ou35=${addedOu35} dc=${addedDc} other=${addedOther})` +
      (options.write
        ? ` · ${datesChanged} date(s) written`
        : ' · dry run only; pass --write to apply')
  );
  const limits = getApiFootballLimits();
  if (limits) {
    console.log(
      `[market-catalog] API quota: ${limits.requestsRemaining ?? '?'}/${limits.requestsLimit ?? '?'} remaining`
    );
  }
}

main().catch((error) => {
  console.error('[market-catalog] unexpected failure', error);
  process.exitCode = 1;
});
