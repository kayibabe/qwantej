import 'dotenv/config';
import type { Fixture } from '../src/types/fixtures.ts';
import {
  fetchApiFootball,
  getApiFootballLimits,
  resolveApiFootballKey,
} from '../server/lib/apiFootball.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../server/lib/slateArchive.ts';
import {
  emptyTeamCardsFile,
  parseTeamCardStatistics,
  readTeamCardsFile,
  teamCardsKey,
  writeTeamCardsFile,
  type RawApiTeamStatistics,
  type TeamCardsFile,
} from '../server/lib/teamCards.ts';
import {
  isIsoDate,
  limitFrom,
  parseCliArgs,
  requestsPerMinuteFrom,
  sleep,
} from './lib/cli.ts';

/**
 * Caches API-Football season card totals for every team on an archived slate.
 *
 * The card model can then rate a team from a league we have never archived a
 * finished match in. One request covers one team's whole season in a
 * competition, and the cache is keyed by league, season and team, so a rerun
 * only pays for what is new.
 *
 *   npm run cards:teams
 *   npm run cards:teams -- --limit=100
 *   npm run cards:teams -- --from=2026-12-01 --to=2026-12-22
 *   npm run cards:teams -- --dry-run
 */

interface Options {
  fromDateIso?: string;
  toDateIso?: string;
  /** Total upstream requests this run may spend. */
  limit: number;
  requestsPerMinute: number;
  dryRun: boolean;
}

interface Target {
  key: string;
  teamId: number;
  teamName: string;
  leagueId: number;
  season: number;
}

function parseOptions(argv: string[]): Options {
  const parsed = parseCliArgs(argv);
  const fromDateIso = parsed.values.get('from');
  const toDateIso = parsed.values.get('to');
  return {
    fromDateIso: isIsoDate(fromDateIso) ? fromDateIso : undefined,
    toDateIso: isIsoDate(toDateIso) ? toDateIso : undefined,
    limit: limitFrom(parsed.values.get('limit'), 50),
    requestsPerMinute: requestsPerMinuteFrom(parsed.values.get('rate')),
    dryRun: parsed.flags.has('dry-run'),
  };
}function isSystemic(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /quota|request limit|token|api key|subscription/i.test(message);
}

/** One entry per team-season, newest slate first, so today is covered first. */
async function collectTargets(dates: string[]): Promise<Target[]> {
  const seen = new Map<string, Target>();
  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    for (const fixture of slate.fixtures as Fixture[]) {
      const leagueId = fixture.leagueId;
      const season = fixture.leagueSeason;
      if (leagueId === undefined || season === undefined) continue;
      const teams: Array<[number | undefined, string]> = [
        [fixture.homeTeamId, fixture.homeTeam],
        [fixture.awayTeamId, fixture.awayTeam],
      ];
      for (const [teamId, teamName] of teams) {
        if (teamId === undefined) continue;
        const key = teamCardsKey(leagueId, season, teamId);
        if (!seen.has(key)) {
          seen.set(key, { key, teamId, teamName, leagueId, season });
        }
      }
    }
  }
  return [...seen.values()];
}

async function main(): Promise<void> {
  const started = Date.now();
  const options = parseOptions(process.argv.slice(2));
  const dates = (await listArchivedSlateDates())
    .filter(
      (dateIso) =>
        (!options.fromDateIso || dateIso >= options.fromDateIso) &&
        (!options.toDateIso || dateIso <= options.toDateIso)
    )
    .sort()
    .reverse();

  const targets = await collectTargets(dates);
  const cached = (await readTeamCardsFile()) ?? emptyTeamCardsFile();
  const pending = targets.filter((target) => !cached.teams[target.key]);

  console.log(
    `[team-cards] ${targets.length} team-season(s) on ${dates.length} matchday(s) · ` +
      `${pending.length} not cached · limit ${options.limit} request(s)` +
      (options.dryRun ? ' · dry run' : '')
  );

  if (options.dryRun) {
    console.log('[team-cards] dry run only; no requests or writes.');
    return;
  }
  if (pending.length === 0) {
    console.log('[team-cards] cache is complete for this range.');
    return;
  }
  if (!resolveApiFootballKey()) {
    console.warn('[team-cards] API_FOOTBALL_KEY is not configured.');
    return;
  }

  const intervalMs = Math.ceil(60_000 / options.requestsPerMinute);
  let lastRequestAt = 0;
  const pace = async () => {
    const wait = lastRequestAt + intervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  };

  const file: TeamCardsFile = cached;
  let requests = 0;
  let stored = 0;
  let empty = 0;
  const failures: string[] = [];

  for (const target of pending) {
    if (requests >= options.limit) break;
    try {
      await pace();
      const response = await fetchApiFootball<RawApiTeamStatistics>(
        '/teams/statistics',
        {
          league: target.leagueId,
          season: target.season,
          team: target.teamId,
        }
      );
      requests += 1;
      // /teams/statistics answers with one object, not the array most
      // endpoints use, so accept both shapes.
      const raw = response.response as unknown;
      const payload = (Array.isArray(raw) ? raw[0] : raw) as
        | RawApiTeamStatistics
        | undefined;
      const parsed = parseTeamCardStatistics(payload ?? {});
      if (!parsed) {
        empty += 1;
        continue;
      }
      file.teams[target.key] = {
        teamId: target.teamId,
        teamName: target.teamName,
        leagueId: target.leagueId,
        season: target.season,
        ...parsed,
      };
      stored += 1;
      // Checkpoint so an interrupted run keeps what it already paid for.
      if (stored % 25 === 0) {
        file.updatedAt = new Date().toISOString();
        await writeTeamCardsFile(file);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${target.key}: ${message}`);
      if (isSystemic(error)) break;
    }
  }

  file.updatedAt = new Date().toISOString();
  if (stored > 0) await writeTeamCardsFile(file);

  console.log(
    `[team-cards] done in ${((Date.now() - started) / 1000).toFixed(1)}s · ` +
      `${stored} stored, ${empty} without card data · ${requests} request(s)`
  );
  const limits = getApiFootballLimits();
  if (limits) {
    console.log(
      `[team-cards] API quota: ${limits.requestsRemaining ?? '?'}/${limits.requestsLimit ?? '?'} remaining`
    );
  }
  if (failures.length > 0) {
    console.error('[team-cards] failures', failures);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[team-cards] unexpected failure', error);
  process.exitCode = 1;
});
