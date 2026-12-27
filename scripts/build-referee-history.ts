import 'dotenv/config';
import type { Fixture } from '../src/types/fixtures.ts';
import {
  fetchApiFootball,
  getApiFootballLimits,
  resolveApiFootballKey,
  type RawApiEvent,
  type RawApiFixture,
} from '../server/lib/apiFootball.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../server/lib/slateArchive.ts';
import {
  normalizeRefereeKey,
  readCachedCardEvents,
  readRefereeCheckTimes,
  readRefereeIdentities,
  rebuildRefereeHistory,
  summarizeCardEvents,
  writeCachedCardEvents,
  writeRefereeCheckTimes,
  writeRefereeHistoryFile,
  writeRefereeIdentities,
} from '../server/lib/refereeHistory.ts';
import {
  isIsoDate,
  limitFrom,
  parseCliArgs,
  requestsPerMinuteFrom,
  sleep,
} from './lib/cli.ts';

/**
 * Builds referee card history from the archive.
 *
 * API-Football has no referee endpoint, so this walks our own finished
 * fixtures: it can backfill referee names for older archives, then fetches the
 * card events of matches it has not cached yet. Every upstream call is bounded
 * by `--limit` and rate-limited, and the referee aggregate is rebuilt from the
 * cache, so a stopped run simply resumes next time.
 *
 *   npm run referees:build
 *   npm run referees:build -- --limit=100 --backfill-referees
 *   npm run referees:build -- --limit=200 --include-unrefereed
 *   npm run referees:build -- --from=2026-09-01 --to=2026-12-20
 *   npm run referees:build -- --dry-run
 */

const FIXTURE_BATCH_SIZE = 20;
/** Days before a fixture with no published referee is asked about again. */
const REFEREE_RETRY_DAYS = 7;

interface Options {
  fromDateIso?: string;
  toDateIso?: string;
  /** Total upstream requests this run may spend. */
  limit: number;
  backfillReferees: boolean;
  /** Ignore the retry window and re-ask for every missing referee. */
  recheckReferees: boolean;
  /**
   * Also cache card events for finished fixtures without a referee. The card
   * model needs labels from matches whose referee was never captured.
   */
  includeUnrefereed: boolean;
  dryRun: boolean;
  requestsPerMinute: number;
}

function parseOptions(argv: string[]): Options {
  const parsed = parseCliArgs(argv);
  const fromDateIso = parsed.values.get('from');
  const toDateIso = parsed.values.get('to');
  return {
    fromDateIso: isIsoDate(fromDateIso) ? fromDateIso : undefined,
    toDateIso: isIsoDate(toDateIso) ? toDateIso : undefined,
    limit: limitFrom(parsed.values.get('limit'), 50),
    backfillReferees: parsed.flags.has('backfill-referees'),
    recheckReferees: parsed.flags.has('recheck-referees'),
    includeUnrefereed: parsed.flags.has('include-unrefereed'),
    dryRun: parsed.flags.has('dry-run'),
    requestsPerMinute: requestsPerMinuteFrom(parsed.values.get('rate')),
  };
}function isSystemic(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /quota|request limit|token|api key|subscription/i.test(message);
}

async function main(): Promise<void> {
  const started = Date.now();
  const options = parseOptions(process.argv.slice(2));

  const allDates = await listArchivedSlateDates();
  const dates = allDates
    .filter(
      (dateIso) =>
        (!options.fromDateIso || dateIso >= options.fromDateIso) &&
        (!options.toDateIso || dateIso <= options.toDateIso)
    )
    .sort();

  const byId = new Map<string, Fixture>();
  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    for (const fixture of slate.fixtures) {
      // Only a finished match has a full card record.
      if (fixture.status !== 'Finished') continue;
      byId.set(fixture.id, fixture);
    }
  }
  const fixtures = [...byId.values()];

  const identities = await readRefereeIdentities();
  const events = await readCachedCardEvents();
  const checkedAt = await readRefereeCheckTimes();
  const retryBeforeMs =
    Date.now() - REFEREE_RETRY_DAYS * 24 * 60 * 60 * 1000;

  const missingReferees = fixtures.filter((fixture) => {
    if (fixture.referee?.trim() || identities[fixture.id]) return false;
    if (options.recheckReferees) return true;
    const checked = checkedAt[fixture.id];
    if (!checked) return true;
    const checkedMs = Date.parse(checked);
    // An unreadable timestamp is treated as stale, never as fresh.
    return !Number.isFinite(checkedMs) || checkedMs < retryBeforeMs;
  });
  // The card model learns from any finished match, not only the ones whose
  // referee was captured, so `--include-unrefereed` widens the event queue.
  const needsEvents = (fixture: Fixture): boolean =>
    (options.includeUnrefereed ||
      Boolean(fixture.referee?.trim() || identities[fixture.id])) &&
    !events[fixture.id];
  const eventTargets = fixtures.filter(needsEvents);

  console.log(
    `[referees] ${fixtures.length} finished fixture(s) in ${dates.length} matchday(s) · ` +
      `${missingReferees.length} without a referee · ` +
      `${eventTargets.length} without cached card events · ` +
      `limit ${options.limit} request(s)` +
      (options.dryRun ? ' · dry run' : '')
  );

  if (options.dryRun) {
    console.log('[referees] dry run only; no requests or writes.');
    return;
  }

  let budget = options.limit;
  let requests = 0;
  let backfillRequests = 0;
  let refereesBackfilled = 0;
  let checksChanged = false;
  let eventsFetched = 0;
  let eventsUnavailable = 0;
  let matchesWithCards = 0;
  const failures: string[] = [];

  const intervalMs = Math.ceil(60_000 / options.requestsPerMinute);
  let lastRequestAt = 0;
  const pace = async () => {
    const wait = lastRequestAt + intervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  };

  const hasKey = Boolean(resolveApiFootballKey());

  const fetchEvents = async (queue: Fixture[]): Promise<void> => {
    for (const fixture of queue) {
      if (budget <= 0) return;
      if (!hasKey) {
        console.warn('[referees] API_FOOTBALL_KEY is not configured; cannot fetch card events.');
        return;
      }
      try {
        await pace();
        const response = await fetchApiFootball<RawApiEvent>('/fixtures/events', {
          fixture: fixture.id,
        });
        budget -= 1;
        requests += 1;
        const summary = summarizeCardEvents(
          fixture,
          response.response ?? [],
          new Date().toISOString()
        );
        events[fixture.id] = summary;
        await writeCachedCardEvents(summary);
        if (summary.unavailable) {
          // Cached so the fixture is not retried, but never counted as a
          // zero-card match.
          eventsUnavailable += 1;
          continue;
        }
        eventsFetched += 1;
        if (summary.yellow + summary.red > 0) matchesWithCards += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`events ${fixture.id}: ${message}`);
        if (isSystemic(error)) return;
      }
    }
  };

  if (options.backfillReferees && missingReferees.length > 0 && budget > 0) {
    if (!hasKey) {
      console.warn('[referees] API_FOOTBALL_KEY is not configured; skipping referee backfill.');
    } else {
      for (
        let offset = 0;
        offset < missingReferees.length && budget > 0;
        offset += FIXTURE_BATCH_SIZE
      ) {
        const batch = missingReferees.slice(offset, offset + FIXTURE_BATCH_SIZE);
        try {
          await pace();
          const response = await fetchApiFootball<RawApiFixture>('/fixtures', {
            ids: batch.map((fixture) => fixture.id).join('-'),
          });
          budget -= 1;
          requests += 1;
          backfillRequests += 1;

          // Spend the next requests on the matches this batch just identified,
          // so a small budget still produces card history instead of only names.
          const checkedNow = new Date().toISOString();
          const identified: Fixture[] = [];
          for (const raw of response.response ?? []) {
            const fixtureId = String(raw.fixture.id);
            // Remember the lookup even when the feed published no referee, so
            // the next bounded run moves past this fixture instead of retrying it.
            checkedAt[fixtureId] = checkedNow;
            checksChanged = true;

            const referee = raw.fixture.referee?.trim();
            if (!referee) continue;
            identities[fixtureId] = referee;
            refereesBackfilled += 1;
            const fixture = byId.get(fixtureId);
            if (fixture && !events[fixtureId]) identified.push(fixture);
          }
          await fetchEvents(identified);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push(`referee batch ${batch[0]}: ${message}`);
          if (isSystemic(error)) break;
        }
      }
      await writeRefereeIdentities(identities);
      if (checksChanged) await writeRefereeCheckTimes(checkedAt);
      console.log(
        `[referees] backfilled ${refereesBackfilled} referee name(s) in ${backfillRequests} request(s).`
      );
    }
  }

  await fetchEvents(fixtures.filter(needsEvents));

  const history = rebuildRefereeHistory(fixtures, identities, events);
  await writeRefereeHistoryFile(history);
  const referees = new Set(
    Object.values(history.fixtures).map((record) => normalizeRefereeKey(record.referee))
  );

  console.log(
    `[referees] done in ${((Date.now() - started) / 1000).toFixed(1)}s · ` +
      `${eventsFetched} event feed(s) cached (${matchesWithCards} with cards, ${eventsUnavailable} with no feed data) · ` +
      `${Object.keys(history.fixtures).length} match record(s) across ${referees.size} referee(s) · ` +
      `${requests} request(s)`
  );

  const limits = getApiFootballLimits();
  if (limits) {
    console.log(
      `[referees] API quota: ${limits.requestsRemaining ?? '?'}/${limits.requestsLimit ?? '?'} remaining`
    );
  }
  const pendingAtEnd = fixtures.filter(
    (fixture) =>
      Boolean(fixture.referee?.trim() || identities[fixture.id]) &&
      !events[fixture.id]
  ).length;
  if (pendingAtEnd > 0) {
    console.log(
      `[referees] ${pendingAtEnd} fixture(s) still need card events. Rerun to continue.`
    );
  }
  if (failures.length > 0) {
    console.error('[referees] failures', failures);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[referees] unexpected failure', error);
  process.exitCode = 1;
});
