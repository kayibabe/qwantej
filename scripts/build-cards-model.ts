import 'dotenv/config';
import type { Fixture } from '../src/types/fixtures.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../server/lib/slateArchive.ts';
import { isIsoDate, parseCliArgs } from './lib/cli.ts';
import {
  readCachedCardEvents,
  readRefereeIdentities,
} from '../server/lib/refereeHistory.ts';
import {
  buildCardsModelFile,
  evaluateCardsModel,
  toCardsMatchSample,
  writeCardsModel,
} from '../server/lib/cardsModel.ts';
import {
  readTeamCardsFile,
  teamCardRates,
} from '../server/lib/teamCards.ts';

/**
 * Fits the card-market base rates from the archive.
 *
 * Card events are cached per fixture (see `referees:build`), and the archived
 * slate supplies the referee, teams and competition for each one. The model is
 * rebuilt from those inputs, so a stopped event run simply means a smaller fit
 * until the next one.
 *
 *   npm run cards:build
 *   npm run cards:build -- --from=2026-09-01 --to=2026-12-20
 *   npm run cards:build -- --dry-run
 */

interface Options {
  fromDateIso?: string;
  toDateIso?: string;
  dryRun: boolean;
}

function parseOptions(argv: string[]): Options {
  const parsed = parseCliArgs(argv);
  const fromDateIso = parsed.values.get('from');
  const toDateIso = parsed.values.get('to');
  return {
    fromDateIso: isIsoDate(fromDateIso) ? fromDateIso : undefined,
    toDateIso: isIsoDate(toDateIso) ? toDateIso : undefined,
    dryRun: parsed.flags.has('dry-run'),
  };
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const dates = (await listArchivedSlateDates())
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
    for (const fixture of slate.fixtures) byId.set(fixture.id, fixture);
  }

  const [events, identities] = await Promise.all([
    readCachedCardEvents(),
    readRefereeIdentities(),
  ]);
  const samples = Object.values(events).flatMap((cached) => {
    const fixture = byId.get(cached.fixtureId);
    if (!fixture) return [];
    const sample = toCardsMatchSample(fixture, cached, identities);
    return sample ? [sample] : [];
  });

  const teamStats = teamCardRates(await readTeamCardsFile());
  const model = buildCardsModelFile(samples, Date.now(), teamStats);
  const evaluation = evaluateCardsModel(samples);
  // Persisted with the model so the app can gate a match-specific claim on it.
  model.evaluation = evaluation;

  console.log(
    `[cards] ${samples.length} match sample(s) across ${dates.length} matchday(s) · ` +
      `global ${model.globalMean.toFixed(2)} cards/match · ` +
      `dispersion ${model.dispersion.toFixed(3)}`
  );
  console.log(
    `[cards] ${Object.keys(model.competitions).length} competition(s) · ` +
      `${Object.keys(model.referees).length} referee(s) · ` +
      `${Object.keys(model.homeTeams).length} home team(s) · ` +
      `${Object.keys(model.awayTeams).length} away team(s) · ` +
      `${Object.keys(teamStats).length} team rate(s) from provider statistics`
  );
  if (evaluation) {
    console.log(
      `[cards] holdout (${evaluation.trainMatches} train / ${evaluation.testMatches} test) · ` +
        `log loss ${evaluation.modelLogLoss.toFixed(4)} vs ${evaluation.baselineLogLoss.toFixed(4)} baseline · ` +
        `Brier ${evaluation.modelBrier.toFixed(4)} vs ${evaluation.baselineBrier.toFixed(4)}`
    );
  } else {
    console.log('[cards] not enough samples for a holdout evaluation yet.');
  }

  if (options.dryRun) {
    console.log('[cards] dry run only; no model written.');
    return;
  }
  await writeCardsModel(model);
  console.log('[cards] model written.');
}

main().catch((error) => {
  console.error('[cards] unexpected failure', error);
  process.exitCode = 1;
});
