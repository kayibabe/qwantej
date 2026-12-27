import type { Fixture, SettlementStatus } from '../../src/types/fixtures.ts';
import type {
  AssessmentFixtureInput,
  AssessmentMarketInput,
} from '../../src/framework/assessment.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import type { TeamKeyResolver } from '../../server/lib/frameworkHistory.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../../server/lib/slateArchive.ts';

/** Win/Lost/Void only — settlement statuses that can be counted as decided. */
export function isDecidedStatus(status: SettlementStatus): boolean {
  return status === 'Win' || status === 'Lost' || status === 'Void';
}

/**
 * Most complete archived copy per fixture, same rule as the other reports:
 * prefer a copy with a final score when the archive holds several captures.
 */
export async function loadBestArchivedFixtures(): Promise<Map<string, Fixture>> {
  const fixtures = new Map<string, Fixture>();
  for (const dateIso of await listArchivedSlateDates()) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    for (const fixture of slate.fixtures) {
      const existing = fixtures.get(fixture.id);
      const scored =
        fixture.status === 'Finished' &&
        fixture.score?.home !== null &&
        fixture.score?.home !== undefined &&
        fixture.score?.away !== null &&
        fixture.score?.away !== undefined;
      const existingScored =
        existing &&
        existing.status === 'Finished' &&
        existing.score?.home !== null &&
        existing.score?.home !== undefined &&
        existing.score?.away !== null &&
        existing.score?.away !== undefined;
      if (!existing || (scored && !existingScored)) fixtures.set(fixture.id, fixture);
    }
  }
  return fixtures;
}

/** Archived slates hold final scores; the framework only assesses prematch. */
export function asPrematch(fixture: Fixture): Fixture {
  const copy = structuredClone(fixture) as Fixture;
  return {
    ...copy,
    status: 'Scheduled',
    statusShort: 'NS',
    statusLong: undefined,
    awaitingResult: false,
    score: { home: null, away: null, halftimeHome: null, halftimeAway: null },
  };
}

/**
 * Point-in-time decision timestamp: two hours before the first kickoff, or the
 * archive capture time, or noon UTC of the matchday, whichever is earliest.
 */
export function decisionTimeFor(
  dateIso: string,
  capturedAt: string,
  fixtures: Fixture[]
): number {
  const kickoffs = fixtures
    .map((fixture) => fixture.kickoffTimestamp)
    .filter(
      (value): value is number =>
        typeof value === 'number' && Number.isFinite(value) && value > 0
    );
  const candidates = [
    kickoffs.length > 0
      ? Math.min(...kickoffs) - 2 * 60 * 60 * 1000
      : Number.NaN,
    Date.parse(capturedAt),
    Date.parse(`${dateIso}T12:00:00.000Z`),
  ].filter((value) => Number.isFinite(value));
  return candidates.length > 0 ? Math.min(...candidates) : Date.now();
}

function toMarketInput(
  fixture: Fixture,
  market: Fixture['markets'][number]
): AssessmentMarketInput {
  return {
    id: market.id,
    selectionKey: resolveMarketSelection(market, fixture).key,
    odds: market.odds,
    bookmaker: market.bookmaker,
  };
}

/** Pre-match fixture shape consumed by the framework assessment ensemble. */
export function toAssessmentInput(
  fixture: Fixture,
  resolveTeamKey: TeamKeyResolver
): AssessmentFixtureInput {
  const all = fixture.allMarkets ?? fixture.markets;
  return {
    id: fixture.id,
    homeTeam: fixture.homeTeam,
    awayTeam: fixture.awayTeam,
    competition: fixture.competition,
    country: fixture.country,
    homeTeamKey: resolveTeamKey(fixture.country, fixture.homeTeam),
    awayTeamKey: resolveTeamKey(fixture.country, fixture.awayTeam),
    competitionKey: `${fixture.country}::${fixture.competition.trim().toLowerCase()}`,
    matchDateIso: fixture.matchDateIso,
    kickoffTimestamp: fixture.kickoffTimestamp,
    status: fixture.status,
    pricedAt: fixture.pricedAt,
    markets: fixture.markets.map((market) => toMarketInput(fixture, market)),
    allMarkets: all.map((market) => toMarketInput(fixture, market)),
  };
}
