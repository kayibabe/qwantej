import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Fixture } from '../../src/types/fixtures.ts';
import { DEFAULT_FRAMEWORK_CONFIG } from '../../src/framework/config.ts';
import { updateJsonAtomic } from './atomicWrite.ts';

/**
 * Permanent, on-disk slate archive.
 *
 * Every matchday pulled from API-Football is written here once and then read
 * from disk on later visits. A fully settled matchday is never requested from
 * the API again, so a date browsed today is still complete a year from now.
 *
 * What is frozen when a match has kicked off:
 *   - `markets` (prices, fair probabilities, rationales)
 *   - `recommendedPickId` (the balanced pick the server derived from them)
 *
 * Freezing those inputs is what persists the pick: `resolvePick(fixture, …)`
 * replays the exact recommendation the user saw, for every strategy, until the
 * user explicitly recaptures the date. Recapture is the only path allowed to
 * replace a kicked-off price block; ordinary refreshes must not.
 */

const RESULT_GRACE_MS = 1000 * 60 * 60 * 36;

export interface ArchivedSlate {
  dateIso: string;
  /** First time this matchday was captured. */
  capturedAt: string;
  /** Last time results were merged in. */
  updatedAt: string;
  fixtures: Fixture[];
}

function archiveDir(): string {
  return (
    process.env.QWANTEJ_ARCHIVE_DIR ??
    path.join(process.cwd(), 'data', 'slates')
  );
}

function fileFor(dateIso: string): string {
  return path.join(archiveDir(), `${dateIso}.json`);
}

/** Newest-first list of matchdays with a durable slate, for archive scans. */
export async function listArchivedSlateDates(): Promise<string[]> {
  try {
    const names = await fs.readdir(archiveDir());
    return names
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .map((name) => name.slice(0, 10))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

export async function readArchivedSlate(
  dateIso: string
): Promise<ArchivedSlate | null> {
  try {
    const raw = await fs.readFile(fileFor(dateIso), 'utf8');
    const parsed = JSON.parse(raw) as ArchivedSlate;
    if (!parsed || !Array.isArray(parsed.fixtures)) return null;
    if (typeof parsed.capturedAt !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** True when an incoming snapshot belongs to an older price capture. */
export function isOlderCapture(incoming: string, current: string): boolean {
  const incomingMs = Date.parse(incoming);
  const currentMs = Date.parse(current);
  return (
    Number.isFinite(incomingMs) &&
    Number.isFinite(currentMs) &&
    incomingMs < currentMs
  );
}

const SKIP_STALE_ARCHIVE_WRITE = Symbol('skip-stale-archive-write');

export interface ArchiveWriteOptions {
  /** Revision the caller read before starting its network/enrichment work. */
  expectedUpdatedAt?: string;
}

/**
 * Atomically persists a snapshot unless a newer price capture or archive
 * revision won the race. Returns false for a skipped stale write so an explicit
 * recapture can fail loudly instead of claiming its snapshot became durable.
 */
export async function writeArchivedSlate(
  slate: ArchivedSlate,
  options: ArchiveWriteOptions = {}
): Promise<boolean> {
  try {
    await updateJsonAtomic<ArchivedSlate | null>(
      fileFor(slate.dateIso),
      null,
      (current) => {
        if (
          options.expectedUpdatedAt !== undefined &&
          (!current || current.updatedAt !== options.expectedUpdatedAt)
        ) {
          throw SKIP_STALE_ARCHIVE_WRITE;
        }
        if (current && isOlderCapture(slate.capturedAt, current.capturedAt)) {
          throw SKIP_STALE_ARCHIVE_WRITE;
        }
        return slate;
      }
    );
    return true;
  } catch (error) {
    if (error === SKIP_STALE_ARCHIVE_WRITE) return false;
    throw error;
  }
}

export function isFixtureFinal(fixture: Fixture, nowMs: number): boolean {
  if (fixture.status === 'Void') return true;
  if (fixture.status === 'Finished') {
    // A finished status without a score cannot settle a market. Keep it open
    // until the feed publishes the full-time score; the grace window below
    // still seals a feed that never does.
    if (
      typeof fixture.score?.home === 'number' &&
      typeof fixture.score?.away === 'number'
    ) {
      return true;
    }
  }
  // Feed never published a result: seal after a grace window instead of
  // refetching the same match forever.
  if (!fixture.kickoffTimestamp) return false;
  return nowMs - fixture.kickoffTimestamp > RESULT_GRACE_MS;
}

export function isSlateSettled(fixtures: Fixture[], nowMs: number): boolean {
  return fixtures.length > 0 && fixtures.every((f) => isFixtureFinal(f, nowMs));
}

/**
 * True when an archived matchday still has pre-match prices the framework
 * would reject as stale. Settled matchdays are never refreshed, and fixtures
 * that have already kicked off keep their frozen price block; only scheduled
 * fixtures with a listed book can benefit from a fresh capture.
 */
export function archivedSlateNeedsRecapture(
  archived: Pick<ArchivedSlate, 'capturedAt' | 'fixtures'>,
  nowMs: number,
  maxOddsAgeSeconds: number = DEFAULT_FRAMEWORK_CONFIG.maxOddsAgeSeconds
): boolean {
  if (!Number.isFinite(maxOddsAgeSeconds) || maxOddsAgeSeconds <= 0) {
    return false;
  }
  if (
    archived.fixtures.length === 0 ||
    isSlateSettled(archived.fixtures, nowMs)
  ) {
    return false;
  }
  const maxAgeMs = maxOddsAgeSeconds * 1000;
  const snapshotMs = Date.parse(archived.capturedAt);
  return archived.fixtures.some((fixture) => {
    if (
      fixture.status !== 'Scheduled' ||
      fixture.awaitingResult ||
      fixture.markets.length === 0
    ) {
      return false;
    }
    const priceMs = fixture.pricedAt ? Date.parse(fixture.pricedAt) : snapshotMs;
    // An undated quote cannot be trusted as fresh either.
    if (!Number.isFinite(priceMs)) return true;
    return nowMs - priceMs > maxAgeMs;
  });
}

/**
 * Explicit recapture: replaces the frozen price block with the freshly fetched
 * one and restamps it, while carrying over the model snapshot that the cold
 * build does not fetch. Unlike `mergeArchivedPrices`, kicked-off fixtures take
 * the new book too. Callers must treat the returned prices as live/late and
 * persist the slate with a new `capturedAt`.
 */
export function recaptureFixturePrices(
  fresh: Fixture[],
  archived: Fixture[],
  nowMs: number
): Fixture[] {
  const savedById = new Map(archived.map((fixture) => [fixture.id, fixture]));
  const pricedAt = new Date(nowMs).toISOString();

  return fresh.map((fixture) => {
    const saved = savedById.get(fixture.id);
    const modelSnapshot = saved
      ? {
          modelDataAt: fixture.modelDataAt ?? saved.modelDataAt,
          modelAdvice: fixture.modelAdvice ?? saved.modelAdvice,
          modelProbabilities: fixture.modelProbabilities ?? saved.modelProbabilities,
          analystNoteMarketId:
            fixture.analystNoteMarketId ?? saved.analystNoteMarketId,
          formHome: fixture.formHome === '—' ? saved.formHome : fixture.formHome,
          formAway: fixture.formAway === '—' ? saved.formAway : fixture.formAway,
          modelXgHome: fixture.modelXgHome ?? saved.modelXgHome,
          modelXgAway: fixture.modelXgAway ?? saved.modelXgAway,
          leagueId: fixture.leagueId ?? saved.leagueId,
          leagueSeason: fixture.leagueSeason ?? saved.leagueSeason,
          round: fixture.round ?? saved.round,
          referee: fixture.referee ?? saved.referee,
          homeTeamId: fixture.homeTeamId ?? saved.homeTeamId,
          awayTeamId: fixture.awayTeamId ?? saved.awayTeamId,
          positionHome: fixture.positionHome ?? saved.positionHome,
          positionAway: fixture.positionAway ?? saved.positionAway,
          standingsAt: fixture.standingsAt ?? saved.standingsAt,
          // Pick history spans price eras: a recapture appends, never replaces.
          featuredPickSnapshots:
            fixture.featuredPickSnapshots ?? saved.featuredPickSnapshots,
        }
      : {};

    return {
      ...fixture,
      ...modelSnapshot,
      ...(fixture.markets.length > 0 ? { pricedAt } : {}),
    };
  });
}

/** The minimum a fresh book needs to contribute missing market ids. */
export type MarketAdditionSource = Pick<Fixture, 'id' | 'markets' | 'allMarkets'>;

/**
 * Surgical backfill for an already-priced fixture: keeps every frozen price,
 * pick, timestamp and price-quality label, and appends only market ids the
 * fresh book quotes that the archived ladder never captured. Existing ids keep
 * their archived price so the historical board and pick stay intact.
 *
 * Unpriced archived fixtures are left untouched: backfilling them would invent
 * a historical pick the board never showed. Additions land in `allMarkets`
 * only, so the frozen `markets` shortlist and recommended pick do not move.
 */
export function mergeArchivedMarketAdditions(
  archived: Fixture[],
  fresh: MarketAdditionSource[]
): Fixture[] {
  const freshById = new Map(fresh.map((fixture) => [fixture.id, fixture]));

  return archived.map((fixture) => {
    if (fixture.markets.length === 0) return fixture;
    const update = freshById.get(fixture.id);
    if (!update) return fixture;
    const incoming = update.allMarkets ?? update.markets;
    if (incoming.length === 0) return fixture;
    const existing = fixture.allMarkets ?? fixture.markets;
    const known = new Set(existing.map((market) => market.id));
    const additions = incoming.filter((market) => !known.has(market.id));
    if (additions.length === 0) return fixture;
    return {
      ...fixture,
      allMarkets: [...existing, ...additions],
    };
  });
}

/**
 * Merges fresh results over an archived slate without losing its prices.
 *
 * Pre-kickoff prices still move, so a scheduled fixture takes a non-empty fresh
 * book. An empty feed response must not erase a previously captured book. Once
 * a fixture has kicked off, the archived price block wins: that is the market
 * the user was actually shown, and the one their ticket was built from.
 */
export function mergeArchivedPrices(
  archived: Fixture[],
  fresh: Fixture[]
): Fixture[] {
  const previous = new Map(archived.map((fixture) => [fixture.id, fixture]));

  return fresh.map((fixture) => {
    const saved = previous.get(fixture.id);
    const featuredPickSnapshots =
      saved?.featuredPickSnapshots ?? fixture.featuredPickSnapshots;
    if (!saved || saved.markets.length === 0) {
      return featuredPickSnapshots
        ? { ...fixture, featuredPickSnapshots }
        : fixture;
    }
    if (fixture.status === 'Scheduled' && fixture.markets.length > 0) {
      // A scheduled match is often repriced before the feed assigns a referee.
      // Keep the archived name rather than erasing it with the fresh copy.
      const carried = {
        ...fixture,
        round: fixture.round ?? saved.round,
        referee: fixture.referee ?? saved.referee,
      };
      return featuredPickSnapshots
        ? { ...carried, featuredPickSnapshots }
        : carried;
    }

    return {
      ...fixture,
      markets: saved.markets,
      allMarkets: saved.allMarkets ?? saved.markets,
      recommendedPickId: saved.recommendedPickId,
      bookmakerName: saved.bookmakerName,
      hasLiveOdds: saved.hasLiveOdds,
      pricedAt: saved.pricedAt,
      priceQuality: saved.priceQuality,
      featuredPickSnapshots,
      modelXgHome: fixture.modelXgHome ?? saved.modelXgHome,
      modelXgAway: fixture.modelXgAway ?? saved.modelXgAway,
      leagueId: fixture.leagueId ?? saved.leagueId,
      leagueSeason: fixture.leagueSeason ?? saved.leagueSeason,
      round: fixture.round ?? saved.round,
      referee: fixture.referee ?? saved.referee,
      homeTeamId: fixture.homeTeamId ?? saved.homeTeamId,
      awayTeamId: fixture.awayTeamId ?? saved.awayTeamId,
      positionHome: fixture.positionHome ?? saved.positionHome,
      positionAway: fixture.positionAway ?? saved.positionAway,
      standingsAt: fixture.standingsAt ?? saved.standingsAt,
    };
  });
}
