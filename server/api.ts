import { performance } from 'node:perf_hooks';
import type {
  DailySlateResponse,
  DeepAnalysisResponse,
  Fixture,
  MarketOption,
  PublicFixture,
  PublicSlateResponse,
  RecommendedPickRef,
  ServerTimings,
} from '../src/types/fixtures.ts';
import type { MatchDetailPackage } from '../src/types/matchDetail.ts';
import type { RefereeHistoryDetail } from '../src/types/referee.ts';
import { buildRecommendedAcca } from '../src/utils/accaEngine.ts';
import { appendFeaturedPickSnapshots } from '../src/utils/featuredPickSnapshot.ts';
import { guardTicket } from '../src/utils/ticketGuard.ts';
import { describeStrategy, isAccaStrategy } from '../src/utils/strategy.ts';
import { overlayResults } from '../src/utils/resultOverlay.ts';
import {
  buildMarketTicketPortfolio,
  describeMarketTicketTier,
  isMarketTicketTierId,
  marketTicketSummary,
} from '../src/utils/marketAcca.ts';
import { resolveAnalystNoteMarket } from '../src/utils/analystNote.ts';
import { recordDailyAccaTickets } from './lib/accaTicketArchive.ts';
import {
  attachFrameworkAssessments,
  stripFrameworkFromFixtures,
  summarizeFrameworkSlate,
} from './lib/frameworkAssessment.ts';
import {
  buildTeamKeyResolver,
  getFrameworkHistory,
} from './lib/frameworkHistory.ts';
import { getMarketCalibration } from './lib/marketCalibration.ts';
import { getProbabilityCalibration } from './lib/probabilityCalibration.ts';
import { applyFrameworkSlateControls } from './lib/frameworkSlate.ts';
import { hydrateFromDecisionLog } from './lib/decisionReplay.ts';
import { readDecisionFile } from './lib/frameworkDecisionLog.ts';
import { recordOddsSnapshots, getOddsMovement } from './lib/oddsSnapshots.ts';
import { evaluateAlertsForAllUsers } from './lib/alertsEngine.ts';
import { buildMatchDetailPackage } from './lib/matchDetail.ts';
import { recordMatchVerdicts } from './lib/matchVerdictArchive.ts';
import { buildMatchVerdictNarrative } from './lib/matchVerdictNarrative.ts';
import {
  cardsForecastForFixture,
  readCardsModel,
} from './lib/cardsModel.ts';
import {
  attachKnownReferees,
  readRefereeDetail,
  readRefereeIdentities,
  readRefereeSummaries,
} from './lib/refereeHistory.ts';
import {
  applySlateToLedger,
  closingQuotesBySelection,
  type ClosingQuote,
} from './lib/ticketLedger.ts';
import type {
  RawApiFixture,
  RawApiInjury,
  RawApiOddsItem,
  RawApiPrediction,
} from './lib/apiFootball.ts';
import {
  fetchApiFootball,
  getApiFootballLimits,
  resolveApiFootballBaseUrl,
  resolveApiFootballKey,
} from './lib/apiFootball.ts';
import {
  clearAnalyticsCaches,
  createSingleFlight,
  createTtlCache,
} from './lib/cache.ts';
import { mapWithConcurrency } from './lib/concurrency.ts';
import {
  archivedSlateNeedsRecapture,
  isOlderCapture,
  isSlateSettled,
  mergeArchivedPrices,
  readArchivedSlate,
  recaptureFixturePrices,
  writeArchivedSlate,
  type ArchivedSlate,
} from './lib/slateArchive.ts';
import {
  clearStandingsCache,
  enrichWithStandings,
} from './lib/standings.ts';
import {
  isAwaitingFeedResult,
  mapFixtureStatus,
  sortRawFixtures,
  toFixture,
} from './lib/markets.ts';
import { CAT_TIMEZONE, formatDisplayDate, getTodayIsoDate } from './lib/time.ts';
import {
  SOURCE_LINKS,
  errorMessage,
  fail,
  frameworkAccumulatorCheck,
  ok,
  parseMatchDetailRequest,
  parseRefereeDetailRequest,
  parseResultFixtureIds,
  parseTargetOdds,
  type ApiResult,
  type ErrorBody,
} from './handlers/shared.ts';
import { createAiHandlers } from './handlers/ai.ts';
import { createResearchHandlers } from './handlers/research.ts';
import { createTicketArchiveHandlers } from './handlers/ticketArchive.ts';

export {
  DEFAULT_MAX_LEGS,
  DEFAULT_TARGET_ODDS,
  MAX_LEG_LIMIT,
  MAX_TARGET_ODDS,
  MIN_TARGET_ODDS,
  PUBLIC_SLATE_CACHE_CONTROL,
  SLATE_CACHE_CONTROL,
  SOURCE_LINKS,
  parseMaxLegs,
  parseMatchDetailRequest,
  parseMinScore,
  parseRefereeDetailRequest,
  parseResultFixtureIds,
  parseTargetOdds,
  type ApiResult,
  type MatchDetailRequest,
} from './handlers/shared.ts';

const SLATE_TTL_MS = 1000 * 60 * 5;
/** How old an archived slate may be before a background refresh is worthwhile. */
const ARCHIVE_FRESH_MS = 1000 * 60 * 5;
const ARCHIVE_REFRESH_COOLDOWN_MS = 1000 * 60 * 2;
/** Ledger bookkeeping is cheap to skip and expensive to repeat per request. */
const LEDGER_REFRESH_INTERVAL_MS = 1000 * 60 * 5;
const PREDICTION_TTL_MS = 1000 * 60 * 30;
const ANALYSIS_TTL_MS = 1000 * 60 * 10;
const FIXTURE_INDEX_TTL_MS = 1000 * 60 * 60 * 6;
const RESULT_TTL_MS = 1000 * 60;

interface LoadedSlate {
  fixtures: Fixture[];
  capturedAt: string;
  source: 'live' | 'archive';
  /** Only the request that rebuilt the slate needs to write the archive. */
  needsArchive?: boolean;
  /** Measured inside getSlate, before per-request prediction enrichment. */
  timings?: Pick<ServerTimings, 'archiveReadMs' | 'buildMs'>;
}

const emptyTimings = (): ServerTimings => ({
  archiveReadMs: 0,
  buildMs: 0,
  predictionsMs: 0,
  persistMs: 0,
  ledgerMs: 0,
  totalMs: 0,
});

const ms = (value: number): string => `${value.toFixed(1)}ms`;

/** One structured line per phase snapshot, easy to grep in local server logs. */
function logSlateTimings(
  dateIso: string,
  source: string,
  timings: ServerTimings,
  phase: 'response' | 'background'
): void {
  console.log(
    `[slate timings] ${phase} date=${dateIso} source=${source} ` +
      `archiveRead=${ms(timings.archiveReadMs)} build=${ms(timings.buildMs)} ` +
      `predictions=${ms(timings.predictionsMs)} persist=${ms(timings.persistMs)} ` +
      `ledger=${ms(timings.ledgerMs)} total=${ms(timings.totalMs)}`
  );
}

/** Marks the response boundary and emits the blocking-phase log line. */
function finalizeTimings(
  dateIso: string,
  source: string,
  timings: ServerTimings,
  started: number
): ServerTimings {
  timings.totalMs = performance.now() - started;
  logSlateTimings(dateIso, source, timings, 'response');
  return timings;
}

/**
 * Bookkeeping must never hold the response open. Errors are already contained
 * inside persistSlate / refreshLedgerForSlate, but keep a final guard so a
 * future change cannot turn background work into an unhandled rejection.
 */
function scheduleBackground(label: string, task: Promise<void>): void {
  void task.catch((error) => {
    console.warn(`[slate] background ${label} failed`, error);
  });
}

const slateCache = createTtlCache<LoadedSlate>(SLATE_TTL_MS, 60);
const resultCache = createTtlCache<Fixture>(RESULT_TTL_MS, 2000);
const predictionCache = createTtlCache<RawApiPrediction | null>(
  PREDICTION_TTL_MS,
  400
);
const analysisCache = createTtlCache<DeepAnalysisResponse>(ANALYSIS_TTL_MS, 200);
const fixtureIndex = createTtlCache<{
  homeTeam: string;
  awayTeam: string;
  competition: string;
}>(FIXTURE_INDEX_TTL_MS, 4000);

const slateFlight = createSingleFlight<LoadedSlate>();
const ledgerFlight = createSingleFlight<void>();
const predictionFlight = createSingleFlight<RawApiPrediction | null>();

/** Per-date markers so a burst of slate requests runs bookkeeping at most once. */
const lastLedgerRefreshAt = new Map<string, number>();
const lastArchiveRefreshAt = new Map<string, number>();

/** A late ordinary response must not evict a newer recaptured price era. */
function cacheSlateCapture(dateIso: string, slate: LoadedSlate): void {
  const current = slateCache.get(dateIso);
  if (current && isOlderCapture(slate.capturedAt, current.capturedAt)) return;
  slateCache.set(dateIso, slate);
}

/**
 * Ledger upkeep and the per-matchday Accumulator Ticket archive share one
 * time-gated pass (at most one run per date per interval). A failed pass leaves
 * the marker unset so the next request retries; both writes are idempotent.
 */
async function refreshLedgerForSlate(
  dateIso: string,
  fixtures: Fixture[]
): Promise<void> {
  const now = Date.now();
  if (
    now - (lastLedgerRefreshAt.get(dateIso) ?? Number.NEGATIVE_INFINITY) <
    LEDGER_REFRESH_INTERVAL_MS
  ) {
    return;
  }

  await ledgerFlight.run(dateIso, async () => {
    let complete = true;
    try {
      await applySlateToLedger(dateIso, fixtures, now);
    } catch (error) {
      complete = false;
      console.warn(`[ledger] could not refresh bookkeeping for ${dateIso}`, error);
    }
    try {
      await recordDailyAccaTickets(dateIso, fixtures, now);
    } catch (error) {
      complete = false;
      console.warn(
        `[acca-archive] could not archive slips for ${dateIso}`,
        error
      );
    }
    if (complete) lastLedgerRefreshAt.set(dateIso, Date.now());
  });
}

/** Writes a freshly built slate exactly once, after any per-request enrichment. */
async function persistSlate(
  dateIso: string,
  slate: LoadedSlate,
  strict = false
): Promise<void> {
  if (!slate.needsArchive) return;
  try {
    const updatedAt = new Date().toISOString();
    const written = await writeArchivedSlate({
      dateIso,
      capturedAt: slate.capturedAt,
      updatedAt,
      // Framework decisions are derived per request; the archive stores only
      // the frozen market inputs it can reproduce them from. Featured picks
      // are appended so a later recapture cannot rewrite what was captured.
      fixtures: appendFeaturedPickSnapshots(
        stripFrameworkFromFixtures(slate.fixtures),
        Date.parse(updatedAt)
      ),
    });
    if (!written) {
      if (strict) {
        throw new Error('a newer price capture was archived while this recapture was running');
      }
      return;
    }
    // New captures change the inputs behind every inception-to-date table.
    clearAnalyticsCaches();
  } catch (error) {
    // A read-only archive must not take the app down, except for an explicit
    // recapture whose whole promise is that the new prices are durable.
    if (strict) throw error;
    console.warn(`[slate] could not archive ${dateIso}`, error);
  }
}

/**
 * A past matchday is never rebuilt from `/fixtures?date=`. Only its results can
 * change, so a bounded `/fixtures?ids=` merge is enough to keep the archive
 * current while preserving the exact book the user was shown.
 */
async function refreshArchivedResults(
  dateIso: string,
  archived: ArchivedSlate
): Promise<void> {
  const ids = archived.fixtures
    .map((fixture) => fixture.id)
    .filter((id) => /^\d+$/.test(id));
  const fresh: Fixture[] = [];

  for (let offset = 0; offset < ids.length; offset += 20) {
    const response = await fetchApiFootball<RawApiFixture>('/fixtures', {
      ids: ids.slice(offset, offset + 20).join('-'),
    });
    const nowMs = Date.now();
    for (const raw of response.response ?? []) {
      fresh.push(toFixture(raw, undefined, dateIso, nowMs));
    }
  }

  const fixtures = overlayResults(archived.fixtures, fresh);
  const written = await writeArchivedSlate(
    {
      dateIso,
      capturedAt: archived.capturedAt,
      updatedAt: new Date().toISOString(),
      fixtures,
    },
    { expectedUpdatedAt: archived.updatedAt }
  );
  if (!written) {
    lastArchiveRefreshAt.delete(dateIso);
    return;
  }
  // A newly settled match must be visible in every analytics table on the next
  // request, not after each table's ten-minute TTL expires.
  clearAnalyticsCaches();
  indexFixtures(fixtures);
  cacheSlateCapture(dateIso, {
    fixtures,
    capturedAt: archived.capturedAt,
    source: 'archive',
  });
}

/**
 * Serves happen first; the refresh is deliberately fire-and-forget. If a
 * serverless runtime freezes the container before it finishes, the next visit
 * simply tries again — correctness never depends on the background work.
 */
function scheduleArchiveRefresh(dateIso: string, archived: ArchivedSlate): void {
  const now = Date.now();
  const updatedAt = Date.parse(archived.updatedAt);
  if (!Number.isFinite(updatedAt) || now - updatedAt < ARCHIVE_FRESH_MS) return;
  if (isSlateSettled(archived.fixtures, now)) return;
  if (now - (lastArchiveRefreshAt.get(dateIso) ?? 0) < ARCHIVE_REFRESH_COOLDOWN_MS) {
    return;
  }

  lastArchiveRefreshAt.set(dateIso, now);
  void refreshArchivedResults(dateIso, archived).catch((error) => {
    console.warn(`[slate] background refresh failed for ${dateIso}`, error);
  });
}

const MISSING_KEY_MESSAGE =
  'API_FOOTBALL_KEY is not configured. Please add your API-Football Pro key as API_FOOTBALL_KEY in Settings > Secrets.';


function missingApiKey(): ApiResult<ErrorBody> | null {
  if (resolveApiFootballKey()) return null;
  return fail(400, MISSING_KEY_MESSAGE);
}


/** Which API-Football host requests will hit, without leaking the full URL. */
function apiFootballHostLabel(): string {
  try {
    const custom = resolveApiFootballBaseUrl();
    if (!custom) return 'default';
    return new URL(custom).host;
  } catch {
    return 'invalid';
  }
}


function cleanLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 80) : fallback;
}

/** API-Football quotes model percentages as strings ("45%"). */
function parsePercent(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const parsed = Number.parseFloat(String(value).replace('%', ''));
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

async function fetchOddsForDate(
  dateIso: string
): Promise<Map<number, RawApiOddsItem>> {
  const oddsByFixtureId = new Map<number, RawApiOddsItem>();

  const firstPage = await fetchApiFootball<RawApiOddsItem>('/odds', {
    date: dateIso,
    page: 1,
  }).catch(() => ({ paging: { total: 1 }, response: [] as RawApiOddsItem[] }));

  for (const item of firstPage.response ?? []) {
    if (item.fixture?.id) oddsByFixtureId.set(item.fixture.id, item);
  }

  const totalPages = Math.min(firstPage.paging?.total ?? 1, 10);
  if (totalPages > 1) {
    const pages = await Promise.all(
      Array.from({ length: totalPages - 1 }, (_, idx) =>
        fetchApiFootball<RawApiOddsItem>('/odds', {
          date: dateIso,
          page: idx + 2,
        }).catch(() => ({ response: [] as RawApiOddsItem[] }))
      )
    );
    for (const page of pages) {
      for (const item of page.response ?? []) {
        if (item.fixture?.id) oddsByFixtureId.set(item.fixture.id, item);
      }
    }
  }

  return oddsByFixtureId;
}

/**
 * The date-wide odds feed only covers so many pages; fill in the highest-value
 * fixtures that are still unpriced with a targeted /odds?fixture= call.
 * Pre-match fixtures are targeted first, and the calls are bounded so a wide
 * date cannot open hundreds of concurrent upstream requests.
 */
const ODDS_ENRICH_CONCURRENCY = 2;

/** A scheduled fixture whose kickoff has not passed yet still has pre-match odds on offer. */
function isPreMatchUnpriced(raw: RawApiFixture, nowMs: number): boolean {
  const status = mapFixtureStatus(raw.fixture?.status?.short);
  if (status !== 'Scheduled') return false;
  const kickoffTs = raw.fixture?.timestamp
    ? raw.fixture.timestamp * 1000
    : undefined;
  return !isAwaitingFeedResult(status, kickoffTs, nowMs);
}

async function enrichMissingOdds(
  rawFixtures: RawApiFixture[],
  oddsByFixtureId: Map<number, RawApiOddsItem>,
  nowMs: number
): Promise<void> {
  const missing = rawFixtures
    .filter((raw) => {
      if (oddsByFixtureId.has(raw.fixture.id)) return false;
      const status = mapFixtureStatus(raw.fixture?.status?.short);
      if (status === 'Live' || status === 'Finished') return true;
      return isPreMatchUnpriced(raw, nowMs);
    })
    // Pre-match fixtures first: they are the ones with bookie odds on offer.
    .sort(
      (a, b) =>
        Number(isPreMatchUnpriced(b, nowMs)) -
        Number(isPreMatchUnpriced(a, nowMs))
    );

  if (missing.length === 0) return;

  await mapWithConcurrency(
    missing,
    ODDS_ENRICH_CONCURRENCY,
    async (raw) => {
      const response = await fetchApiFootball<RawApiOddsItem>('/odds', {
        fixture: raw.fixture.id,
      }).catch(() => ({ response: [] as RawApiOddsItem[] }));
      for (const item of response.response ?? []) {
        if (item.fixture?.id) oddsByFixtureId.set(item.fixture.id, item);
      }
    }
  );
}

async function buildSlate(dateIso: string): Promise<Fixture[]> {
  const [fixturesResp, oddsByFixtureId] = await Promise.all([
    fetchApiFootball<RawApiFixture>('/fixtures', {
      date: dateIso,
      timezone: CAT_TIMEZONE,
    }),
    fetchOddsForDate(dateIso),
  ]);

  const rawFixtures = fixturesResp.response ?? [];
  if (rawFixtures.length === 0) {
    throw new Error(
      `No football matches found on API-Football for ${formatDisplayDate(
        dateIso
      )} (${dateIso}).`
    );
  }

  const nowMs = Date.now();
  await enrichMissingOdds(rawFixtures, oddsByFixtureId, nowMs);

  const pricedIds = new Set(oddsByFixtureId.keys());
  const fixtures = sortRawFixtures(rawFixtures, pricedIds, nowMs).map((raw) =>
    toFixture(raw, oddsByFixtureId.get(raw.fixture.id), dateIso, nowMs)
  );

  indexFixtures(fixtures);
  return fixtures;
}

/** Remembers team names so /analyze works even for archived matchdays. */
function indexFixtures(fixtures: Fixture[]): void {
  for (const fixture of fixtures) {
    fixtureIndex.set(fixture.id, {
      homeTeam: fixture.homeTeam,
      awayTeam: fixture.awayTeam,
      competition: fixture.competition,
    });
  }
}

/**
 * Pushes a background settlement pass into the in-memory caches. Without this
 * a five-minute slate cache could keep serving a live scoreline after the
 * archive (and the ticket ledger) had already settled the match.
 */
export function publishRefreshedResults(
  dateIso: string,
  fresh: Fixture[]
): void {
  const byId = new Map(fresh.map((fixture) => [fixture.id, fixture]));
  const cached = slateCache.get(dateIso);
  if (cached) {
    slateCache.set(dateIso, {
      ...cached,
      fixtures: cached.fixtures.map((fixture) => {
        const update = byId.get(fixture.id);
        if (!update) return fixture;
        return {
          ...fixture,
          status: update.status,
          statusShort: update.statusShort,
          statusLong: update.statusLong,
          awaitingResult: update.awaitingResult,
          score: update.score,
        };
      }),
    });
  }

  for (const fixture of fresh) {
    resultCache.set(fixture.id, fixture);
  }
  indexFixtures(fresh);
}

/**
 * Cache → archive → API, in that order.
 *
 * - A settled matchday is served from disk and never costs another API call.
 * - A requested-but-unsettled matchday refreshes results, but prices already
 *   archived for a kicked-off fixture are preserved.
 * - An explicit price recapture replaces even kicked-off prices and restamps
 *   the slate; it is the only path that unfreezes a matchday.
 * - If the API fails, an archived slate is served instead of an error page.
 */
async function getSlate(
  dateIso: string,
  force = false,
  recapturePrices = false
): Promise<LoadedSlate> {
  if (!force && !recapturePrices) {
    const cached = slateCache.get(dateIso);
    if (cached) return cached;
  }

  const flightKey = `${dateIso}:${recapturePrices ? 'recapture' : force ? 'force' : 'normal'}`;
  return slateFlight.run(flightKey, async () => {
    const archiveStart = performance.now();
    const archived = await readArchivedSlate(dateIso);
    const archiveReadMs = performance.now() - archiveStart;
    const nowMs = Date.now();
    // An archived price snapshot that has outlived the framework's odds-age
    // limit would hold every pick as STALE_ODDS. Refresh it automatically,
    // keeping kicked-off price blocks frozen (merge, not explicit recapture).
    const autoRecapture =
      archived !== null &&
      !force &&
      !recapturePrices &&
      archivedSlateNeedsRecapture(archived, nowMs);

    // Stale-while-revalidate: a saved matchday is served immediately. A stale
    // one also schedules a cheap results-only refresh for the next visit.
    // An explicit refresh, recapture, or auto-recapture pays for a full rebuild.
    if (archived && !force && !recapturePrices && !autoRecapture) {
      indexFixtures(archived.fixtures);
      const served: LoadedSlate = {
        fixtures: archived.fixtures,
        capturedAt: archived.capturedAt,
        source: 'archive',
        timings: { archiveReadMs, buildMs: 0 },
      };
      cacheSlateCapture(dateIso, served);
      if (!isSlateSettled(archived.fixtures, nowMs)) {
        scheduleArchiveRefresh(dateIso, archived);
      }
      return served;
    }

    let fixtures: Fixture[];
    let buildMs = 0;
    let freshPricedIds = new Set<string>();
    try {
      const buildStart = performance.now();
      const fresh = await buildSlate(dateIso);
      buildMs = performance.now() - buildStart;
      freshPricedIds = new Set(
        fresh
          .filter((fixture) => fixture.markets.length > 0)
          .map((fixture) => fixture.id)
      );
      fixtures = !archived
        ? fresh
        : recapturePrices
          ? recaptureFixturePrices(fresh, archived.fixtures, nowMs)
          : mergeArchivedPrices(archived.fixtures, fresh);

      // A cold odds pull for an old date can come back empty. Never trade a
      // priced archive for an unpriced one just because the user asked to
      // recapture it.
      if (
        recapturePrices &&
        archived?.fixtures.some((fixture) => fixture.markets.length > 0) &&
        fixtures.every((fixture) => fixture.markets.length === 0)
      ) {
        throw new Error('the odds feed returned no prices for this date');
      }
    } catch (error) {
      // An explicit recapture must fail rather than silently serve the frozen
      // board the user asked to replace.
      if (recapturePrices) {
        throw new Error(
          `Could not recapture prices for ${dateIso}: ${errorMessage(
            error,
            'the odds feed is unavailable'
          )}`
        );
      }
      if (!archived) throw error;
      console.warn(
        `[slate] API-Football failed for ${dateIso}; serving the archive instead.`,
        error
      );
      indexFixtures(archived.fixtures);
      const fallback: LoadedSlate = {
        fixtures: archived.fixtures,
        capturedAt: archived.capturedAt,
        source: 'archive',
        timings: { archiveReadMs, buildMs },
      };
      cacheSlateCapture(dateIso, fallback);
      return fallback;
    }

    const captureMs = Date.now();
    // Recapture and auto-recapture start a new price era for the date, so the
    // slate's capture stamp moves with it. Every other path preserves the
    // original stamp.
    const capturedAt =
      recapturePrices || autoRecapture
        ? new Date(captureMs).toISOString()
        : archived?.capturedAt ?? new Date(captureMs).toISOString();
    const pricedAt = new Date(captureMs).toISOString();
    for (const fixture of fixtures) {
      // Scheduled prices keep moving; kicked-off prices stay frozen with the
      // timestamp that belongs to them unless the user recaptures the date.
      // An archived scheduled book kept because the fresh feed was empty is
      // still the old quote and must keep its old timestamp.
      const hasFreshBook = freshPricedIds.has(fixture.id);
      if (
        fixture.markets.length > 0 &&
        (recapturePrices ||
          (fixture.status === 'Scheduled' && hasFreshBook) ||
          !fixture.pricedAt)
      ) {
        fixture.pricedAt = pricedAt;
      }
    }

    indexFixtures(fixtures);

    // The caller persists after per-request enrichment, so the archive is
    // written once with the same fixtures the user actually received.
    const loaded: LoadedSlate = {
      fixtures,
      capturedAt,
      source: 'live',
      needsArchive: true,
      timings: { archiveReadMs, buildMs },
    };
    cacheSlateCapture(dateIso, loaded);
    return loaded;
  });
}

async function fetchPrediction(fixtureId: string): Promise<RawApiPrediction | null> {
  const cached = predictionCache.get(fixtureId);
  if (cached !== undefined) return cached;

  return predictionFlight.run(fixtureId, async () => {
    const response = await fetchApiFootball<RawApiPrediction>('/predictions', {
      fixture: fixtureId,
    }).catch(() => null);

    const prediction = response?.response?.[0] ?? null;
    predictionCache.set(fixtureId, prediction);
    return prediction;
  });
}

/**
 * A fixture carrying `modelDataAt` already has the model snapshot persisted in
 * the archive, so a date change can reuse it instead of paying for another
 * upstream `/predictions` call. Explicit refresh is the only reason to refetch.
 */
export function needsPredictionRefresh(
  fixture: Fixture | undefined,
  force: boolean
): boolean {
  if (!fixture) return false;
  return force || !fixture.modelDataAt;
}

/**
 * Prediction enrichment is quota-bound and skipped for sealed matchdays. The
 * board derives its own analyst note from fixture data when these API fields
 * are absent, so no user action is needed to see a note on every fixture.
 */
const PREDICTION_ENRICH_LIMIT = 40;
/** Requests held back for the schedule, results and the on-demand brief. */
const PREDICTION_QUOTA_RESERVE = 6;

function predictionTargetIds(fixtures: Fixture[]): string[] {
  const priced = fixtures.filter((fixture) => fixture.markets.length > 0);
  const limits = getApiFootballLimits();
  let budget = PREDICTION_ENRICH_LIMIT;
  if (
    limits?.planHint === 'free-or-limited' &&
    limits.requestsRemaining !== null
  ) {
    budget = Math.max(
      0,
      Math.min(budget, limits.requestsRemaining - PREDICTION_QUOTA_RESERVE)
    );
  }
  return priced.slice(0, budget).map((fixture) => fixture.id);
}

/**
 * Attaches form, model advice and the analyst note to the requested fixtures.
 * Works on the per-request fixture copies so the cached slate is never mutated.
 * Returns the time spent
 * waiting on the prediction feed (0 when the durable archive was enough).
 */
async function enrichWithPredictions(
  fixtures: Fixture[],
  fixtureIds: string[],
  force = false
): Promise<number> {
  const started = performance.now();
  const uniqueIds = [...new Set(fixtureIds)];
  if (uniqueIds.length === 0) return 0;

  const pendingIds = uniqueIds.filter((fixtureId) =>
    needsPredictionRefresh(
      fixtures.find((fixture) => fixture.id === fixtureId),
      force
    )
  );
  if (pendingIds.length === 0) return 0;

  // Bound the fan-out: a full slate must not fire 40 simultaneous upstream
  // calls, which would trip API-Football's burst limits even on a large plan.
  const predictions: Array<{
    fixtureId: string;
    data: RawApiPrediction | null;
  }> = [];
  let cursor = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(8, pendingIds.length) },
      async () => {
        while (cursor < pendingIds.length) {
          const fixtureId = pendingIds[cursor++];
          predictions.push({
            fixtureId,
            data: await fetchPrediction(fixtureId),
          });
        }
      }
    )
  );

  for (const { fixtureId, data } of predictions) {
    const target = fixtures.find((fixture) => fixture.id === fixtureId);
    if (!target) continue;

    // Mark the attempt even when the provider returned nothing; otherwise a
    // permanently unavailable prediction would be re-requested on every visit.
    target.modelDataAt = new Date().toISOString();
    if (!data) continue;

    const homeForm = data.teams?.home?.league?.form?.slice(-5);
    const awayForm = data.teams?.away?.league?.form?.slice(-5);
    if (homeForm) target.formHome = homeForm.split('').join('-');
    if (awayForm) target.formAway = awayForm.split('').join('-');

    const advice = data.predictions?.advice;
    const pct = data.predictions?.percent;

    // Kept in their own fields: overwriting `tacticalSummary` made the seven
    // ticket fixtures read differently from the rest of the board.
    if (advice) {
      // The captured market speaks for the advice recorded alongside it. When
      // the provider's advice changes on a recapture, the new wording has to be
      // re-resolved from its own words — otherwise the card would grade the new
      // text against the selection the old text named.
      const unchanged = target.modelAdvice === advice;
      target.modelAdvice = advice;
      target.analystNoteMarketId = resolveAnalystNoteMarket(target, advice, {
        preferRecorded: unchanged,
      })?.id;
    }
    if (pct) {
      target.modelProbabilities = {
        home: parsePercent(pct.home),
        draw: parsePercent(pct.draw),
        away: parsePercent(pct.away),
      };
    }
  }

  return performance.now() - started;
}


export function getHealth(): ApiResult<{
  ok: boolean;
  date: string;
  hasApiFootballKey: boolean;
  apiFootballHost: string;
  rateLimitPerMinute: number;
  /** Last quota snapshot observed on an upstream response, if any. */
  apiFootballLimits: ReturnType<typeof getApiFootballLimits>;
}> {
  return ok({
    ok: true,
    date: getTodayIsoDate(),
    hasApiFootballKey: Boolean(resolveApiFootballKey()),
    apiFootballHost: apiFootballHostLabel(),
    rateLimitPerMinute: Number(process.env.API_RATE_LIMIT_PER_MIN) || 60,
    apiFootballLimits: getApiFootballLimits(),
  });
}

/**
 * Projects a full fixture onto the guest-safe shape. Use this for every public
 * payload: adding a field here is an explicit decision, never a spread of the
 * internal fixture.
 */
export function toPublicFixture(fixture: Fixture): PublicFixture {
  return {
    id: fixture.id,
    homeTeam: fixture.homeTeam,
    awayTeam: fixture.awayTeam,
    competition: fixture.competition,
    country: fixture.country,
    matchDate: fixture.matchDate,
    kickoffTime: fixture.kickoffTime,
    status: fixture.status,
  };
}

/**
 * Guest-facing match list for the landing page. The full slate is still loaded
 * through the shared cache/archive path, but prices, recommended picks,
 * rationales and model output never cross the wire to an unauthenticated user.
 */
export async function getPublicTodayFixtures(): Promise<
  ApiResult<PublicSlateResponse | ErrorBody>
> {
  const missing = missingApiKey();
  if (missing) return missing;

  const started = performance.now();
  const timings = emptyTimings();

  try {
    const dateIso = getTodayIsoDate();
    const loaded = await getSlate(dateIso);
    if (loaded.timings) Object.assign(timings, loaded.timings);

    // Archive writes are bookkeeping, not a precondition for serving the list.
    if (loaded.needsArchive) {
      const persistStart = performance.now();
      scheduleBackground(
        'persist',
        persistSlate(dateIso, loaded).then(() => {
          timings.persistMs = performance.now() - persistStart;
          logSlateTimings(dateIso, loaded.source, timings, 'background');
        })
      );
    }

    return ok({
      date: dateIso,
      displayDate: formatDisplayDate(dateIso),
      timezoneLabel: 'CAT (GMT+2) Kickoff Times',
      fixtures: loaded.fixtures.map(toPublicFixture),
      cachedAt: new Date().toISOString(),
      serverTimings: finalizeTimings(dateIso, loaded.source, timings, started),
    });
  } catch (error) {
    console.error('Error fetching public match list:', error);
    return fail(500, errorMessage(error, 'Failed to load today’s matches.'));
  }
}


export async function getTodayFixtures(
  body: unknown
): Promise<ApiResult<DailySlateResponse | ErrorBody>> {
  const missing = missingApiKey();
  if (missing) return missing;

  const started = performance.now();
  const timings = emptyTimings();

  try {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};

    const requestedDate =
      typeof source.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(source.date)
        ? source.date
        : getTodayIsoDate();

    const minOdds = parseTargetOdds(source.minOdds);

    const strategy = isAccaStrategy(source.strategy)
      ? source.strategy
      : 'balanced';

    // Optional market-priced tier (QwantEj-style likely-winners builder).
    // Unknown values fall back to the model/edge strategy path so a stale
    // client can never send the slate down a half-configured branch.
    const marketTier = isMarketTicketTierId(source.marketTier)
      ? source.marketTier
      : null;

    // Recapture is an explicit force: it must bypass the client/server slate
    // caches and replace even prices frozen after kickoff.
    const recapturePrices = Boolean(source.recapturePrices);
    const forceRefresh = Boolean(source.forceRefresh) || recapturePrices;
    if (forceRefresh) {
      slateCache.delete(requestedDate);
      lastLedgerRefreshAt.delete(requestedDate);
      lastArchiveRefreshAt.delete(requestedDate);
      // An explicit refresh pays the full upstream cost, including fresh
      // predictions and results rather than the TTL-cached copies.
      predictionCache.clear();
      resultCache.clear();
      clearStandingsCache();
    }

    const loaded = await getSlate(requestedDate, forceRefresh, recapturePrices);
    if (loaded.timings) Object.assign(timings, loaded.timings);
    // Shallow copies: prediction enrichment writes to these, not to the cache.
    let fixtures = loaded.fixtures.map((fixture) => ({ ...fixture }));

    // Referee names captured after an archive was written live in the identity
    // cache. Joining them here keeps older matchdays informative and lets the
    // next archive write persist the name onto the fixture.
    fixtures = attachKnownReferees(fixtures, await readRefereeIdentities());

    // Framework decision layer: attach one assessment per scheduled fixture
    // before any pick or accumulator is built. Unassessed fixtures keep the
    // legacy resolver path.
    const frameworkHistory = await getFrameworkHistory();
    const [calibration, probabilityCalibration] = await Promise.all([
      getMarketCalibration(),
      getProbabilityCalibration(requestedDate),
    ]);
    const resolveTeamKey = buildTeamKeyResolver(frameworkHistory);
    const decisionTime = Date.now();
    fixtures = attachFrameworkAssessments(
      fixtures,
      frameworkHistory,
      decisionTime,
      calibration,
      resolveTeamKey,
      probabilityCalibration
    );
    // Slate controller: rank, cap and record every decision before picks are
    // built, so a capped selection can never reach the recommended ticket.
    const controlled = await applyFrameworkSlateControls(
      fixtures,
      requestedDate,
      decisionTime
    );
    fixtures = controlled.fixtures;
    // Archived slates drop derived framework output. Replaying the durable
    // decision log keeps the model probability, edge and EV on finished cards.
    fixtures = await hydrateFromDecisionLog(fixtures, requestedDate, decisionTime);
    try { recordOddsSnapshots(fixtures); evaluateAlertsForAllUsers(fixtures); } catch (e) { console.warn('[odds-snapshots/alerts] failed', e); }
    const frameworkCaps = {
      stakedMarkets: fixtures.reduce(
        (count, fixture) =>
          count +
          fixture.markets.filter((market) => market.framework?.staked).length,
        0
      ),
      cutByCaps: controlled.caps.cutByCaps,
      priorWeeklyStakeUnits: controlled.caps.priorWeeklyStakeUnits,
      remainingWeeklyExposureUnits:
        controlled.caps.remainingWeeklyExposureUnits,
    };

    const marketTicket = marketTier
      ? buildMarketTicketPortfolio(fixtures, { nowMs: decisionTime })[marketTier]
      : null;
    const rawLegs = marketTier
      ? marketTicket?.legs ?? []
      : buildRecommendedAcca(fixtures, minOdds, strategy);
    // Structural gate: the slip is open-ended, so the whole target-driven ticket
    // is graded rather than trimmed. The guard withholds the "recommended" label
    // when the de-vigged chance sits below the price's break-even rate or when
    // the leg count compounds more margin than the evidence supports.
    // Market-priced tier tickets already have a fixed shape and disclose their
    // negative EV rather than being dropped by the edge/fair-floor gate.
    const guard = guardTicket(rawLegs, {
      keepAllLegs: true,
      ...(marketTier ? { marketTier } : {}),
    });
    const legs = guard.legs;
    const accaCheck = marketTier ? null : frameworkAccumulatorCheck(legs);
    const frameworkRejected =
      accaCheck !== null && accaCheck.status !== 'QUALIFIED';
    const guardReason = frameworkRejected
      ? `${guard.reason} Framework: ${accaCheck.reasonCodes.join(', ')}.`
      : guard.reason;

    // Sealed matchdays skip the prediction feed entirely: the match is over.
    // A stale archive served by SWR reuses the model data captured with it.
    const hadModelData = fixtures.map((fixture) => Boolean(fixture.modelDataAt));
    const hadStandings = fixtures.map((fixture) => Boolean(fixture.standingsAt));
    if (!isSlateSettled(fixtures, Date.now())) {
      timings.predictionsMs = await enrichWithPredictions(
        fixtures,
        predictionTargetIds(fixtures),
        forceRefresh
      );
    }
    // League positions are fetched once per competition, with the leagues that
    // carry a recommended pick served first when quota is tight. Failures only
    // leave the position blank; they never hold up the slate.
    await enrichWithStandings(
      fixtures,
      new Set(legs.map((leg) => leg.fixtureId)),
      forceRefresh
    );
    // An archive hit can still gain model data or standings. Persist those
    // markers so later visits reuse them instead of paying for upstream calls.
    const needsEnrichmentPersist = fixtures.some(
      (fixture, index) =>
        (fixture.modelDataAt && !hadModelData[index]) ||
        (fixture.standingsAt && !hadStandings[index])
    );
    // Keep the in-memory cache in step with the durable copy so a burst of
    // requests does not re-enter the enrichment paths before the archive write.
    loaded.fixtures = fixtures;

    // Bookkeeping is deliberately not awaited: the slate is served as soon as
    // predictions are attached. Both helpers swallow their own errors, and
    // scheduleBackground is a final guard against an unhandled rejection.
    const bookkeeping: Promise<void>[] = [];
    let recapturePersist: Promise<void> | undefined;
    if (loaded.needsArchive || needsEnrichmentPersist) {
      const persistStart = performance.now();
      const persist = persistSlate(
        requestedDate,
        {
          ...loaded,
          fixtures,
          needsArchive: true,
        },
        recapturePrices
      ).then(() => {
        timings.persistMs = performance.now() - persistStart;
      });
      bookkeeping.push(persist);
      // A recapture is only confirmed once the new prices are durable: the
      // next visit must not fall back to the board the user just replaced.
      if (recapturePrices) {
        recapturePersist = persist.catch((error) => {
          if (slateCache.get(requestedDate)?.capturedAt === loaded.capturedAt) {
            slateCache.delete(requestedDate);
          }
          throw error;
        });
      }
    }

    // Closing prices, settlement and shadow recording share one ledger pass,
    // time-gated so repeated slate requests do not pay for it again.
    const ledgerStart = performance.now();
    bookkeeping.push(
      refreshLedgerForSlate(requestedDate, fixtures).then(() => {
        timings.ledgerMs = performance.now() - ledgerStart;
      })
    );
    scheduleBackground(
      'bookkeeping',
      Promise.all(bookkeeping).then(() => {
        logSlateTimings(requestedDate, loaded.source, timings, 'background');
      })
    );
    if (recapturePersist) await recapturePersist;

    // Closing lines live in the shadow ledger, not in the archive. Join them
    // onto the served copy only, after the archive write, so the frozen price
    // block is never rewritten with a later observation. A slate where nothing
    // has kicked off cannot have a closing quote, so it skips the ledger read.
    const closingQuotes = fixtures.some(
      (fixture) => fixture.status !== 'Scheduled'
    )
      ? await closingQuotesBySelection()
      : new Map<string, ClosingQuote>();
    if (closingQuotes.size > 0) {
      fixtures = fixtures.map((fixture) => {
        const attach = (market: MarketOption): MarketOption => {
          const quote = closingQuotes.get(`${fixture.id}:${market.id}`);
          return quote ? { ...market, ...quote } : market;
        };
        return {
          ...fixture,
          markets: fixture.markets.map(attach),
          allMarkets: fixture.allMarkets?.map(attach),
        };
      });
    }

    // Card-market base rates are derived, not archived: join them onto the
    // served copy after the archive write, alongside closing quotes.
    const cardsModel = await readCardsModel();
    if (cardsModel) {
      fixtures = fixtures.map((fixture) => ({
        ...fixture,
        cardsForecast: cardsForecastForFixture(cardsModel, fixture),
      }));
    }

    const recommendedLegIds: RecommendedPickRef[] = legs.map((leg) => ({
      fixtureId: leg.fixtureId,
      marketId: leg.marketId,
    }));

    const strategyCopy = marketTier
      ? describeMarketTicketTier(marketTier)
      : describeStrategy(strategy, minOdds);

    const refereeSummaries = Object.fromEntries(
      await readRefereeSummaries([
        ...new Set(
          fixtures
            .map((fixture) => fixture.referee?.trim())
            .filter((name): name is string => Boolean(name))
        ),
      ])
    );

    return ok({
      date: requestedDate,
      displayDate: formatDisplayDate(requestedDate),
      timezoneLabel: 'CAT (GMT+2) Kickoff Times',
      dataProvider: 'API-Football Pro',
      // Market-priced tiers ride the "Most Likely" strategy label; the tier
      // itself travels in `marketTier` and in the ticket summary.
      strategy: marketTier ? 'probability' : strategy,
      minOdds,
      strategyName: strategyCopy.title,
      strategySummary: strategyCopy.summary,
      fixtures,
      recommendedLegIds,
      ...(marketTier
        ? {
            marketTier,
            ...(marketTicket
              ? { marketTicket: marketTicketSummary(marketTicket) }
              : {}),
          }
        : {}),
      ticketGuard: {
        recommended: guard.recommended && !frameworkRejected,
        reason: guardReason,
        originalLegCount: guard.originalLegCount,
        trimmedCount: guard.trimmedCount,
        economics: guard.economics,
        ...(guard.marketPriced
          ? {
              marketPriced: true,
              marketTier: guard.marketTier,
              marketLabel: guard.marketLabel,
              averageMargin: guard.averageMargin,
            }
          : {}),
      },
      framework: summarizeFrameworkSlate(fixtures, frameworkCaps),
      refereeSummaries,
      sources: SOURCE_LINKS(requestedDate),
      cachedAt: new Date().toISOString(),
      slateSource: loaded.source,
      capturedAt: loaded.capturedAt,
      serverTimings: finalizeTimings(requestedDate, loaded.source, timings, started),
    });
  } catch (error) {
    console.error('Error fetching today fixtures:', error);
    return fail(
      500,
      errorMessage(error, 'Failed to load today’s fixtures.')
    );
  }
}

export interface PrewarmResult {
  dateIso: string;
  source: 'live' | 'archive';
  fixtureCount: number;
  /** False when an existing archive already had everything needed. */
  archived: boolean;
  serverTimings: ServerTimings;
}

/**
 * Scheduled-entrypoint work: build (or reuse) a matchday, attach model advice
 * and analyst notes for its priced fixtures, then write to the archive with an awaited
 * persist, so the first user request of the day is a pure archive read.
 */
export async function prewarmSlate(
  dateIso?: string
): Promise<ApiResult<PrewarmResult | ErrorBody>> {
  const missing = missingApiKey();
  if (missing) return missing;

  const started = performance.now();
  const timings = emptyTimings();
  const target =
    typeof dateIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateIso)
      ? dateIso
      : getTodayIsoDate();

  try {
    const loaded = await getSlate(target);
    if (loaded.timings) Object.assign(timings, loaded.timings);
    const fixtures = loaded.fixtures.map((fixture) => ({ ...fixture }));

    const hadModelData = fixtures.map((fixture) => Boolean(fixture.modelDataAt));
    if (!isSlateSettled(fixtures, Date.now())) {
      timings.predictionsMs = await enrichWithPredictions(
        fixtures,
        predictionTargetIds(fixtures)
      );
    }
    const needsModelPersist = fixtures.some(
      (fixture, index) => fixture.modelDataAt && !hadModelData[index]
    );
    loaded.fixtures = fixtures;

    if (loaded.needsArchive || needsModelPersist) {
      const persistStart = performance.now();
      await persistSlate(target, {
        ...loaded,
        fixtures,
        needsArchive: true,
      });
      timings.persistMs = performance.now() - persistStart;
    }

    return ok({
      dateIso: target,
      source: loaded.source,
      fixtureCount: fixtures.length,
      archived: loaded.needsArchive === true || needsModelPersist,
      serverTimings: finalizeTimings(target, loaded.source, timings, started),
    });
  } catch (error) {
    console.error(`[prewarm] failed for ${target}`, error);
    return fail(500, errorMessage(error, 'Failed to pre-warm the slate.'));
  }
}


export async function getMatchDetail(
  body: unknown
): Promise<
  ApiResult<
    | {
        dateIso: string;
        capturedAt: string | null;
        fixtures: Fixture[];
        packages: MatchDetailPackage[];
      }
    | ErrorBody
  >
> {
  const request = parseMatchDetailRequest(body);
  if (!request) {
    return fail(
      400,
      'A valid dateIso (YYYY-MM-DD) and fixtureIds array are required.'
    );
  }

  try {
    const archived = await readArchivedSlate(request.dateIso);
    const archivedById = new Map(
      (archived?.fixtures ?? []).map((fixture) => [fixture.id, fixture])
    );

    const fixtures = request.fixtureIds.flatMap((id) => {
      const saved = archivedById.get(id);
      if (!saved) return [];

      // Keep the archived prices/analysis, but never show an older scoreline
      // than the one already refreshed for the saved slips.
      const fresher = resultCache.get(id);
      return [
        fresher
          ? {
              ...saved,
              status: fresher.status,
              statusShort: fresher.statusShort,
              statusLong: fresher.statusLong,
              awaitingResult: fresher.awaitingResult,
              score: fresher.score,
            }
          : saved,
      ];
    });

    // Referee names captured after an archive was written live in the identity
    // cache, so join them before the package reads `fixture.referee`.
    const identities = await readRefereeIdentities();
    const withReferees = attachKnownReferees(fixtures, identities);

    // Slate archives deliberately strip framework output. Replay the durable
    // decisions before packaging, including scheduled fixtures: this surface
    // has no live assessment to fall back on.
    const decisionFile = await readDecisionFile(request.dateIso);
    const hydrated = await hydrateFromDecisionLog(
      withReferees,
      request.dateIso,
      Date.now(),
      { includeScheduled: true }
    );
    const capturedAt = archived?.capturedAt ?? null;
    const refereeNames = [
      ...new Set(
        hydrated
          .map((fixture) => fixture.referee?.trim())
          .filter((name): name is string => Boolean(name))
      ),
    ];
    const refereeSummaries = await readRefereeSummaries(refereeNames);
    const cardsModel = await readCardsModel();
    const packages = hydrated.map((fixture) => {
      const oddsMovementByMarketId: Record<string, { deltaPct: number; snapshots: number; fromOdds: number; toOdds: number } | null> = {};
      for (const market of (fixture.allMarkets ?? fixture.markets).slice(0, 20)) {
        try {
          const points = getOddsMovement(fixture.id, market.id, 10);
          if (points.length >= 2) {
            const fromOdds = points[0].odds;
            const toOdds = points[points.length - 1].odds;
            if (fromOdds > 1 && toOdds > 1) {
              oddsMovementByMarketId[market.id] = {
                fromOdds,
                toOdds,
                snapshots: points.length,
                deltaPct: ((toOdds - fromOdds) / fromOdds) * 100,
              };
            }
          }
        } catch {
          // odds snapshot DB may be unavailable
        }
      }
      return buildMatchDetailPackage(fixture, {
        capturedAt,
        decisionSource: decisionFile ? 'decision-log' : 'none',
        refereeHistory: fixture.referee
          ? refereeSummaries.get(fixture.referee) ?? null
          : null,
        cardsForecast: cardsModel
          ? cardsForecastForFixture(cardsModel, fixture)
          : null,
        oddsMovementByMarketId,
      });
    });

    void recordMatchVerdicts(
      request.dateIso,
      packages.map((pkg) => ({ fixtureId: pkg.fixtureId, verdict: pkg.verdict }))
    ).catch((error) => {
      console.error('[match-verdict] archive write failed', error);
    });

    return ok({
      dateIso: request.dateIso,
      capturedAt,
      fixtures: hydrated,
      packages,
    });
  } catch (error) {
    console.error('Error reading archived match detail:', error);
    return fail(500, 'Could not read the archived matchday.');
  }
}


export async function getMatchVerdictNarrative(
  body: unknown
): Promise<ApiResult<{ fixtureId: string; narrative: MatchDetailPackage['verdict']['narrative'] } | ErrorBody>> {
  const request = parseMatchDetailRequest(body);
  if (!request || request.fixtureIds.length !== 1) {
    return fail(400, 'A valid dateIso (YYYY-MM-DD) and a single fixtureIds entry are required.');
  }
  const detail = await getMatchDetail({ dateIso: request.dateIso, fixtureIds: request.fixtureIds });
  if (detail.status !== 200 || !('packages' in detail.body)) {
    return fail(detail.status, 'Could not load match detail for narrative.');
  }
  const pkg = detail.body.packages[0];
  if (!pkg) return fail(404, 'Match detail not found.');
  const narrative = await buildMatchVerdictNarrative(pkg.fixtureId, pkg.verdict, pkg.context, pkg.provenance);
  return ok({ fixtureId: pkg.fixtureId, narrative });
}

export async function getRefereeDetail(
  body: unknown
): Promise<ApiResult<RefereeHistoryDetail | ErrorBody>> {
  const name = parseRefereeDetailRequest(body);
  if (!name) return fail(400, 'A referee name is required.');

  try {
    return ok(await readRefereeDetail(name));
  } catch (error) {
    console.error('Error reading referee history:', error);
    return fail(500, 'Could not read the referee history.');
  }
}

export async function refreshResults(
  body: unknown
): Promise<ApiResult<{ fixtures: Fixture[]; cachedAt: string } | ErrorBody>> {
  const missing = missingApiKey();
  if (missing) return missing;

  const source =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};

  const fixtureIds = parseResultFixtureIds(source.fixtureIds);
  if (fixtureIds.length === 0) {
    return fail(400, 'fixtureIds must be a non-empty array of IDs.');
  }

  const forceRefresh = Boolean(source.forceRefresh);
  if (forceRefresh) {
    for (const id of fixtureIds) resultCache.delete(id);
  }

  try {
    const missingIds = fixtureIds.filter((id) => resultCache.get(id) === undefined);
    if (missingIds.length > 0) {
      const response = await fetchApiFootball<RawApiFixture>('/fixtures', {
        ids: missingIds.join('-'),
      });
      const nowMs = Date.now();
      const todayIso = getTodayIsoDate();

      for (const raw of response.response ?? []) {
        const fixture = toFixture(raw, undefined, todayIso, nowMs);
        resultCache.set(fixture.id, fixture);
        fixtureIndex.set(fixture.id, {
          homeTeam: fixture.homeTeam,
          awayTeam: fixture.awayTeam,
          competition: fixture.competition,
        });
      }
    }

    const fixtures = fixtureIds
      .map((id) => resultCache.get(id))
      .filter((fixture): fixture is Fixture => Boolean(fixture));

    return ok({ fixtures, cachedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Error refreshing saved-slip results:', error);
    return fail(502, errorMessage(error, 'Failed to refresh match results.'));
  }
}

export async function analyzeFixture(
  body: unknown
): Promise<ApiResult<DeepAnalysisResponse | ErrorBody>> {
  const missing = missingApiKey();
  if (missing) return missing;

  try {
    const source =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};

    const fixtureId = String(source.fixtureId || '').trim();
    if (!/^\d+$/.test(fixtureId)) {
      return fail(400, 'fixtureId is required.');
    }

    if (!Boolean(source.forceRefresh)) {
      const cached = analysisCache.get(fixtureId);
      if (cached) return ok(cached);
    }

    // Prefer team names cached from the live slate; client-supplied labels are
    // only a fallback and are length-capped.
    const known = fixtureIndex.get(fixtureId);
    const homeTeam = known?.homeTeam ?? cleanLabel(source.homeTeam, 'Home');
    const awayTeam = known?.awayTeam ?? cleanLabel(source.awayTeam, 'Away');

    const [pred, injResp] = await Promise.all([
      fetchPrediction(fixtureId),
      fetchApiFootball<RawApiInjury>('/injuries', {
        fixture: fixtureId,
      }).catch(() => ({ response: [] as RawApiInjury[] })),
    ]);

    const injuries = injResp.response ?? [];

    const homeFormRaw = pred?.teams?.home?.league?.form?.slice(-5);
    const awayFormRaw = pred?.teams?.away?.league?.form?.slice(-5);
    const formHome = homeFormRaw ? homeFormRaw.split('').join('-') : undefined;
    const formAway = awayFormRaw ? awayFormRaw.split('').join('-') : undefined;

    const pct = pred?.predictions?.percent;
    const advice = pred?.predictions?.advice;
    const comment = pred?.predictions?.winner?.comment;

    const keyFactors: string[] = [];
    if (pct) {
      keyFactors.push(
        `Provider's chances: ${homeTeam} ${pct.home || '-'}, Draw ${pct.draw || '-'}, ${awayTeam} ${pct.away || '-'}.`
      );
    }
    if (pred?.comparison?.form) {
      keyFactors.push(
        `Recent form: ${homeTeam} ${pred.comparison.form.home || '-'} vs ${awayTeam} ${pred.comparison.form.away || '-'}.`
      );
    }
    if (pred?.comparison?.att && pred?.comparison?.def) {
      keyFactors.push(
        `Attack and defence: ${homeTeam} (${pred.comparison.att.home || '-'} attack / ${pred.comparison.def.home || '-'} defence) vs ${awayTeam} (${pred.comparison.att.away || '-'} attack / ${pred.comparison.def.away || '-'} defence).`
      );
    }
    if (Array.isArray(pred?.h2h) && pred.h2h.length > 0) {
      const recentH2H = pred.h2h
        .slice(0, 3)
        .map(
          (m) =>
            `${m.teams?.home?.name || 'Home'} ${m.goals?.home ?? '-'}-${m.goals?.away ?? '-'} ${m.teams?.away?.name || 'Away'}`
        )
        .join(' · ');
      keyFactors.push(`Last meetings: ${recentH2H}.`);
    }

    const teamNews =
      injuries.length > 0
        ? injuries
            .slice(0, 6)
            .map(
              (inj) =>
                `${inj.player?.name || 'Player'} (${inj.team?.name || 'Squad'}: ${inj.player?.reason || inj.player?.type || 'Unavailable'})`
            )
            .join('; ')
        : 'No injuries or suspensions reported for this match.';

    const result: DeepAnalysisResponse = {
      fixtureId,
      summary:
        comment ||
        advice ||
        `Data provider's statistical breakdown for ${homeTeam} vs ${awayTeam}.`,
      keyFactors,
      teamNews,
      bestAngle:
        advice || 'Use Double Chance or Over 1.5 Goals to balance ticket variance.',
      formHome,
      formAway,
      sources: [
        {
          title: `API-Football Predictions & Injuries (Fixture #${fixtureId})`,
          uri: 'https://www.api-football.com/documentation-v3#tag/Predictions',
        },
      ],
    };

    analysisCache.set(fixtureId, result);
    return ok(result);
  } catch (error) {
    console.error('Error analyzing fixture:', error);
    return fail(500, errorMessage(error, 'Failed to fetch match report.'));
  }
}

const researchHandlers = createResearchHandlers(getSlate);
export const {
  getPickRecords,
  getPickAnalytics,
  getMarketAnalytics,
  getSlateFilterPerformance,
  getHitRateScreen,
  getLockedRulesMonitorResult,
  getAcca80Screen,
  getRulebookScreen,
  getRulebookResearch,
  saveRulebookResearchSnapshot,
  reviewRulebookResearchPromotion,
  getCombinationRoi,
  getGradeFilter,
  getPositiveReadMatches,
  refreshAnalytics,
  getTicketAnalytics,
  getLedgerSummaryResult,
  getRoiRegistry,
  getQualifiedPicks,
  buildRoiAccaTicket,
} = researchHandlers;

const aiHandlers = createAiHandlers(getSlate);
export const {
  getAiBriefing,
  getAiAccumulator,
  getAiPerformance,
} = aiHandlers;

export { buildAiAgentReport } from './lib/aiAgentDesk.ts';

const ticketArchiveHandlers = createTicketArchiveHandlers();
export const {
  getTicketArchive,
  putTicketArchive,
  deleteTicketArchive,
} = ticketArchiveHandlers;


