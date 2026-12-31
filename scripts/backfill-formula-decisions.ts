import 'dotenv/config';
import type { Fixture } from '../src/types/fixtures.ts';
import { attachFrameworkAssessments } from '../server/lib/frameworkAssessment.ts';
import {
  buildDecisionRecords,
  writeDecisionRecords,
} from '../server/lib/frameworkDecisionLog.ts';
import { applyFrameworkSlateControls } from '../server/lib/frameworkSlate.ts';
import { buildTeamKeyResolver, loadFrameworkHistory } from '../server/lib/frameworkHistory.ts';
import { getMarketCalibration } from '../server/lib/marketCalibration.ts';
import { getProbabilityCalibration } from '../server/lib/probabilityCalibration.ts';
import { listArchivedSlateDates, readArchivedSlate } from '../server/lib/slateArchive.ts';

/**
 * Backfill Formula Research / qualified-pick model decisions for archived matchdays.
 *
 * For each archived slate date it:
 * - loads the archived slate
 * - attaches framework assessments (model probabilities/edge/EV/confidence)
 * - applies framework slate controls (records decision log)
 *
 * This makes past matchdays available for the Formula Research admin page and
 * ensures decision logs exist for qualified-pick analysis.
 *
 * Usage:
 *   npx tsx scripts/backfill-formula-decisions.ts                  # dry run (all archived dates)
 *   npx tsx scripts/backfill-formula-decisions.ts --write          # write decision records
 *   npx tsx scripts/backfill-formula-decisions.ts --date=2026-12-17 --write
 *   npx tsx scripts/backfill-formula-decisions.ts --from=2026-12-01 --to=2026-12-31 --write
 *
 * Notes:
 * - Uses local archived slates/history only (no API-Football calls).
 * - Re-running is safe; decision records are written by the framework slate control path.
 */

function arg(name: string): string | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function within(date: string, from: string | null, to: string | null): boolean {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

async function main(): Promise<void> {
  const write = hasFlag('write');
  const onlyDate = arg('date');
  const from = arg('from');
  const to = arg('to');

  const allDates = await listArchivedSlateDates();
  const dates = allDates.filter((d) => (onlyDate ? d === onlyDate : within(d, from, to)));
  if (dates.length === 0) {
    console.log('No archived slate dates matched.');
    return;
  }

  const frameworkHistory = await loadFrameworkHistory();
  const resolveTeamKey = buildTeamKeyResolver(frameworkHistory);

  let totalFixtures = 0;
  let totalAssessed = 0;
  let totalQualified = 0;
  let totalDecisions = 0;
  let writtenDates = 0;

  for (const dateIso of dates) {
    const archived = await readArchivedSlate(dateIso);
    if (!archived || !Array.isArray(archived.fixtures) || archived.fixtures.length === 0) {
      console.log(`[skip] ${dateIso}: no archived slate`);
      continue;
    }

    const [calibration, probabilityCalibration] = await Promise.all([
      getMarketCalibration(),
      getProbabilityCalibration(dateIso),
    ]);

    let fixtures: Fixture[] = archived.fixtures.map((f) => ({ ...f }));
    // Past archived fixtures are often Finished; force assessment for backfill by
    // evaluating as Scheduled at decision time = kickoff (or match date noon).
    // This preserves odds-age semantics relative to kickoff.
    fixtures = fixtures.map((f) => ({
      ...f,
      status: f.status === 'Scheduled' ? f.status : ('Scheduled' as const),
    }));
    const decisionTime = (() => {
      const ts = fixtures.find((f) => typeof f.kickoffTimestamp === 'number')?.kickoffTimestamp;
      if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
      const t = Date.parse(`${dateIso}T12:00:00Z`);
      return Number.isFinite(t) ? t : Date.now();
    })();
    fixtures = attachFrameworkAssessments(
      fixtures,
      frameworkHistory,
      decisionTime,
      calibration,
      resolveTeamKey,
      probabilityCalibration
    );

    const assessedFixtures = fixtures.filter((f) => f.framework).length;
    const qualifiedMarkets = fixtures.reduce(
      (n, f) => n + (f.framework?.counts?.qualified ?? 0),
      0
    );
    const decisionCount = buildDecisionRecords(fixtures, decisionTime).length;

    totalFixtures += fixtures.length;
    totalAssessed += assessedFixtures;
    totalQualified += qualifiedMarkets;
    totalDecisions += decisionCount;

    if (write) {
      // applyFrameworkSlateControls records the decision log (and applies caps).
      // We only need the recording side for backfill, but using the same path
      // keeps output consistent with live assessment.
      await applyFrameworkSlateControls(fixtures, dateIso, decisionTime);
      writtenDates += 1;
      console.log(`[write] ${dateIso}: fixtures=${fixtures.length} assessed=${assessedFixtures} qualified=${qualifiedMarkets} decisions=${decisionCount}`);
    } else {
      console.log(`[dry]   ${dateIso}: fixtures=${fixtures.length} assessed=${assessedFixtures} qualified=${qualifiedMarkets} decisions=${decisionCount}`);
    }
  }

  console.log('---');
  console.log(`Dates: ${dates.length}`);
  console.log(`Fixtures: ${totalFixtures}`);
  console.log(`Assessed fixtures: ${totalAssessed}`);
  console.log(`Qualified markets: ${totalQualified}`);
  console.log(`Decision records: ${totalDecisions}`);
  console.log(write ? `Wrote decision logs for ${writtenDates} date(s).` : 'Dry run only (pass --write to apply).');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
