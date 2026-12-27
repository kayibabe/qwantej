import 'dotenv/config';
import type { Fixture } from '../src/types/fixtures.ts';
import {
  hasChangedResult,
  overlayResults,
} from '../src/utils/resultOverlay.ts';
import {
  fetchApiFootball,
  getApiFootballLimits,
  resolveApiFootballKey,
  type RawApiFixture,
} from '../server/lib/apiFootball.ts';
import { toFixture } from '../server/lib/markets.ts';
import { settleSavedO25Scans } from '../server/lib/o25Scans.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
  writeArchivedSlate,
} from '../server/lib/slateArchive.ts';
import { settleLedgerFromArchives } from '../server/lib/ticketLedger.ts';
import {
  isIsoDate,
  parseCliArgs,
  requestsPerMinuteFrom,
  sleep,
} from './lib/cli.ts';

/**
 * Backfills every final score the feed has published since the last visit.
 *
 * The analytics refresh is deliberately bounded to recent matchdays so a page
 * left open cannot drain the API quota. This job is the recovery path for a
 * longer outage: it walks the whole archive, asks only for fixtures that are
 * still open, overlays status and score (never prices or picks), and then
 * settles the saved-ticket ledger from the updated archive.
 *
 * Resumable: each date is written as soon as it completes, so a stopped run
 * simply skips the dates it already settled on the next pass.
 *
 *   npm run results:refresh
 *   npm run results:refresh -- 2026-11-01 2026-11-30
 *   npm run results:refresh -- --dry-run
 */

const RESULT_BATCH_SIZE = 20;

interface Options {
  fromDateIso?: string;
  toDateIso?: string;
  dryRun: boolean;
  requestsPerMinute: number;
}

function parseOptions(argv: string[]): Options {
  const parsed = parseCliArgs(argv);
  const fromRaw = parsed.values.get('from') ?? parsed.positionals[0];
  const toRaw =
    parsed.values.get('to') ??
    (parsed.values.has('from') && !parsed.values.has('to')
      ? parsed.positionals[0]
      : parsed.positionals[1]);

  return {
    fromDateIso: isIsoDate(fromRaw) ? fromRaw : undefined,
    toDateIso: isIsoDate(toRaw) ? toRaw : undefined,
    dryRun: parsed.flags.has('dry-run'),
    requestsPerMinute: requestsPerMinuteFrom(parsed.values.get('rate')),
  };
}function isFinal(fixture: Fixture): boolean {
  return fixture.status === 'Finished' || fixture.status === 'Void';
}

function staleFixtures(fixtures: Fixture[], nowMs: number): Fixture[] {
  return fixtures.filter(
    (fixture) =>
      !isFinal(fixture) &&
      /^\d+$/.test(fixture.id) &&
      typeof fixture.kickoffTimestamp === 'number' &&
      fixture.kickoffTimestamp <= nowMs
  );
}

async function main(): Promise<void> {
  const started = Date.now();
  const options = parseOptions(process.argv.slice(2));

  if (!resolveApiFootballKey()) {
    console.error(
      '[results-refresh] API_FOOTBALL_KEY is not configured; nothing to do.'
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

  const intervalMs = Math.ceil(60_000 / options.requestsPerMinute);
  let lastRequestAt = 0;
  let totalRequests = 0;
  let totalStale = 0;
  let totalResolved = 0;
  let totalVoided = 0;
  let totalStillOpen = 0;
  let datesChanged = 0;
  const failures: Array<{ dateIso: string; error: string }> = [];

  console.log(
    `[results-refresh] scanning ${dates.length} archived matchdays` +
      (options.fromDateIso ? ` from ${options.fromDateIso}` : '') +
      (options.toDateIso ? ` to ${options.toDateIso}` : '') +
      (options.dryRun ? ' (dry run)' : '') +
      ` · max ${options.requestsPerMinute} requests/min`
  );

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;

    const nowMs = Date.now();
    const stale = staleFixtures(slate.fixtures, nowMs);
    if (stale.length === 0) continue;

    totalStale += stale.length;

    if (options.dryRun) {
      console.log(`[results-refresh] ${dateIso} · ${stale.length} stale fixture(s)`);
      continue;
    }

    const fresh: Fixture[] = [];
    let requests = 0;

    try {
      for (let offset = 0; offset < stale.length; offset += RESULT_BATCH_SIZE) {
        const wait = lastRequestAt + intervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastRequestAt = Date.now();

        const response = await fetchApiFootball<RawApiFixture>('/fixtures', {
          ids: stale
            .slice(offset, offset + RESULT_BATCH_SIZE)
            .map((fixture) => fixture.id)
            .join('-'),
        });
        requests += 1;
        totalRequests += 1;

        const fetchedAt = Date.now();
        for (const raw of response.response ?? []) {
          fresh.push(toFixture(raw, undefined, dateIso, fetchedAt));
        }
      }

      if (fresh.length === 0) {
        continue;
      }

      const fixtures = overlayResults(slate.fixtures, fresh);
      const beforeById = new Map(
        slate.fixtures.map((fixture) => [fixture.id, fixture])
      );
      const changed = fixtures.some((fixture) => {
        const before = beforeById.get(fixture.id);
        return before ? hasChangedResult(before, fixture) : false;
      });

      const updatedById = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
      const resolved = stale.filter((fixture) => {
        const updated = updatedById.get(fixture.id);
        return updated?.status === 'Finished' && fixture.status !== 'Finished';
      }).length;
      const voided = stale.filter((fixture) => {
        const updated = updatedById.get(fixture.id);
        return updated?.status === 'Void' && fixture.status !== 'Void';
      }).length;
      const stillOpen = stale.filter(
        (fixture) => !isFinal(updatedById.get(fixture.id) ?? fixture)
      ).length;

      if (changed) {
        const written = await writeArchivedSlate(
          {
            dateIso,
            capturedAt: slate.capturedAt,
            updatedAt: new Date().toISOString(),
            fixtures,
          },
          { expectedUpdatedAt: slate.updatedAt }
        );
        if (written) datesChanged += 1;
      }

      totalResolved += resolved;
      totalVoided += voided;
      totalStillOpen += stillOpen;

      console.log(
        `[results-refresh] ${dateIso} · ${stale.length} stale · ` +
          `${resolved} finished · ${voided} void · ${stillOpen} still open · ` +
          `${requests} request(s)${changed ? '' : ' · no change'}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ dateIso, error: message });
      console.error(`[results-refresh] ${dateIso} failed: ${message}`);
      // Auth and quota failures are systemic; stop rather than spend the rest
      // of the run failing on every remaining date.
      if (/quota|request limit|token|api key|subscription/i.test(message)) {
        console.error('[results-refresh] stopping early; rerun after the key/quota is fixed.');
        break;
      }
    }
  }

  let settledTickets = 0;
  let o25 = { files: 0, rows: 0 };
  if (!options.dryRun) {
    try {
      settledTickets = await settleLedgerFromArchives();
    } catch (error) {
      console.error(
        '[results-refresh] could not settle the ticket ledger',
        error instanceof Error ? error.message : error
      );
    }
    try {
      o25 = await settleSavedO25Scans();
    } catch (error) {
      console.error(
        '[results-refresh] could not settle saved O25 scans',
        error instanceof Error ? error.message : error
      );
    }
  }

  const limits = getApiFootballLimits();
  console.log(
    `[results-refresh] done in ${((Date.now() - started) / 1000).toFixed(1)}s · ` +
      `${totalStale} stale fixture(s) checked · ${datesChanged} date(s) updated · ` +
      `${totalResolved} finished · ${totalVoided} void · ${totalStillOpen} still open · ` +
      `${totalRequests} request(s)` +
      (settledTickets > 0 ? ` · ${settledTickets} ledger ticket(s) settled` : '') +
      (o25.files > 0
        ? ` · ${o25.files} O25 scan file(s) settled (${o25.rows} row(s))`
        : '')
  );
  if (limits) {
    console.log(
      `[results-refresh] API quota: ${limits.requestsRemaining ?? '?'}/${limits.requestsLimit ?? '?'} remaining`
    );
  }
  if (failures.length > 0) {
    console.error('[results-refresh] failures', failures);
    process.exitCode = 1;
  }
  if (totalStale > 0 && totalStillOpen > 0 && !options.dryRun) {
    console.log(
      `[results-refresh] ${totalStillOpen} fixture(s) are still open upstream ` +
        '(postponed, abandoned, or result not yet published). Rerun later to retry them.'
    );
  }
  if (options.dryRun) {
    console.log('[results-refresh] dry run only; no files were written.');
  }
}

main().catch((error) => {
  console.error('[results-refresh] unexpected failure', error);
  process.exitCode = 1;
});
