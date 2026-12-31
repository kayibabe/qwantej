import 'dotenv/config';
import {
  collectMarketSweepSamples,
  parseOddsBands,
  runMarketSweep,
  type MarketSweepRow,
  type MarketSweepSample,
  type PrematchMode,
} from '../server/lib/marketSweep.ts';
import {
  isIsoDate,
  pad,
  padTruncate,
  parseCliArgs,
} from './lib/cli.ts';

/**
 * Parameter sweep over archived individual-market picks.
 *
 * Slices the same pick samples that back Analytics -> Markets by date range,
 * odds band, selection key, market type, prematch quality and minimum win
 * probability, then reports hit rate, average odds, P&L and ROI per slice.
 * A split date adds before/after ROI so a positive result can be checked for
 * stability instead of being picked from one lucky week.
 */
const HELP = `Usage: npm run markets:sweep -- [options]

Date range:
  --from=YYYY-MM-DD          First archived matchday to include
  --to=YYYY-MM-DD            Last archived matchday to include
  --split=YYYY-MM-DD         Split date for before/after ROI stability
  --no-split                 Skip the before/after split

Slices:
  --odds-bands=LIST          Comma list, lower inclusive / upper exclusive
                             (default 1.01-1.2,1.2-1.5,1.5-2.0,2.0-3.0,3.0-5.0,5.0+)
  --selections=KEYS          Comma list of selection keys, e.g.
                             GOALS-2H-O0.5,GOALS-2H-U2.5,GOALS-O1.5
  --market-types=TYPES       Comma list, e.g. Goals,BTTS,1X2
  --probability-floors=LIST  Comma list of minimum probabilities (default 0)
  --prematch-modes=LIST      all, prematch (default both)
  --prematch-only            Shorthand for --prematch-modes=prematch

Result filters:
  --min-picks=N              Minimum settled picks per slice (default 100)
  --positive-only            Only slices with ROI above zero
  --stable-only              Only slices positive on both sides of the split
  --top=N                    Show at most N rows (default 25)
  --list-selections          List available selection keys and counts

Examples:
  npm run markets:sweep -- --from=2026-12-01 --to=2026-12-31
  npm run markets:sweep -- --from=2026-12-01 --to=2026-12-31 \\
    --selections=GOALS-2H-O0.5,GOALS-2H-U2.5,GOALS-O1.5 \\
    --odds-bands=1.2-1.3,1.3-1.4,1.4-1.6 \\
    --prematch-modes=all,prematch --probability-floors=0,60,70 \\
    --min-picks=200 --stable-only
`;

function csv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseTextList(value: string | undefined): string[] | null {
  const list = csv(value);
  return list.length > 0 ? list : null;
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || !Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer of at least ${min}.`);
  }
  return parsed;
}

function parseProbabilityFloors(
  value: string | undefined
): number[] {
  const tokens = csv(value ?? '0');
  if (tokens.length === 0) return [0];
  const floors = tokens.map((token) => {
    const parsed = Number(token);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      throw new Error(
        `Probability floors must be numbers between 0 and 100: "${token}".`
      );
    }
    return parsed;
  });
  return [...new Set(floors)].sort((a, b) => a - b);
}

function midpointIsoDate(minDate: string, maxDate: string): string {
  const start = Date.parse(`${minDate}T00:00:00.000Z`);
  const end = Date.parse(`${maxDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return maxDate;
  }
  const day = 24 * 60 * 60 * 1000;
  return new Date(start + Math.ceil((end - start) / 2 / day) * day)
    .toISOString()
    .slice(0, 10);
}

function parsePrematchModes(
  flags: Set<string>,
  value: string | undefined
): PrematchMode[] {
  if (flags.has('prematch-only')) return ['prematch'];
  const raw = csv(value ?? 'all,prematch');
  if (raw.length === 0) return ['all'];
  const modes: PrematchMode[] = [];
  for (const token of raw) {
    if (token !== 'all' && token !== 'prematch') {
      throw new Error(`Unknown prematch mode "${token}". Use all or prematch.`);
    }
    if (!modes.includes(token)) modes.push(token);
  }
  return modes;
}

function percent(value: number | null): string {
  return value === null ? '-' : `${value.toFixed(1)}%`;
}

function pnl(value: number): string {
  return value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2);
}

function printSelections(samples: MarketSweepSample[]): void {
  const byKey = new Map<
    string,
    { label: string; marketType: string; picks: number }
  >();
  for (const sample of samples) {
    const existing = byKey.get(sample.key);
    if (existing) existing.picks += 1;
    else {
      byKey.set(sample.key, {
        label: sample.label,
        marketType: sample.marketType,
        picks: 1,
      });
    }
  }
  const rows = [...byKey.entries()].sort(([a], [b]) => a.localeCompare(b));
  console.log(
    `${pad('key', 24)} ${pad('market type', 15)} ${pad('label', 38)} ${pad('picks', 7, true)}`
  );
  console.log('-'.repeat(88));
  for (const [key, value] of rows) {
    console.log(
      `${padTruncate(key, 24)} ${padTruncate(value.marketType, 15)} ${padTruncate(value.label, 38)} ${pad(value.picks, 7, true)}`
    );
  }
}

function printResults(
  rows: MarketSweepRow[],
  totalRows: number,
  limit: number,
  hasSplit: boolean
): void {
  if (rows.length === 0) {
    console.log(
      '\nNo slices matched. Lower --min-picks, widen the date range, or remove --positive-only / --stable-only.'
    );
    return;
  }
  const shown = rows.slice(0, limit);
  const headers = [
    pad('selection', 48),
    pad('band', 14),
    pad('quality', 9),
    pad('prob', 6, true),
    pad('picks', 7, true),
    pad('hit%', 7, true),
    pad('avg', 6, true),
    pad('P&L', 10, true),
    pad('ROI', 8, true),
    pad('before', 8, true),
    pad('after', 8, true),
    pad('stable', 7, true),
  ].join(' ');
  console.log(
    `\nResults: showing ${shown.length} of ${rows.length} matching slice(s) (${totalRows} evaluated)`
  );
  console.log(headers);
  console.log('-'.repeat(headers.length));
  for (const row of shown) {
    const selection = `${row.label} [${row.key}]`;
    const probability =
      row.probabilityFloor > 0 ? `${row.probabilityFloor}%` : '-';
    const before = hasSplit ? percent(row.before?.roi ?? null) : '-';
    const after = hasSplit ? percent(row.after?.roi ?? null) : '-';
    const stable = !hasSplit ? '-' : row.stable ? 'yes' : 'no';
    console.log(
      [
        padTruncate(selection, 48),
        padTruncate(row.oddsBand, 14),
        padTruncate(row.prematchMode, 9),
        pad(probability, 6, true),
        pad(row.picks, 7, true),
        pad(percent(row.hitRate), 7, true),
        pad(row.avgOdds === null ? '-' : row.avgOdds.toFixed(2), 6, true),
        pad(pnl(row.pnl), 10, true),
        pad(percent(row.roi), 8, true),
        pad(before, 8, true),
        pad(after, 8, true),
        pad(stable, 7, true),
      ].join(' ')
    );
  }
}

async function main(): Promise<void> {
  const { flags, values } = parseCliArgs(process.argv.slice(2));
  if (flags.has('help')) {
    console.log(HELP);
    return;
  }

  const fromDate = values.get('from');
  if (fromDate !== undefined && !isIsoDate(fromDate)) {
    throw new Error('--from must be a YYYY-MM-DD date.');
  }
  const toDate = values.get('to');
  if (toDate !== undefined && !isIsoDate(toDate)) {
    throw new Error('--to must be a YYYY-MM-DD date.');
  }
  const requestedSplit = values.get('split');
  if (requestedSplit !== undefined && !isIsoDate(requestedSplit)) {
    throw new Error('--split must be a YYYY-MM-DD date.');
  }

  const oddsBands = parseOddsBands(
    values.get('odds-bands') ??
      '1.01-1.2,1.2-1.5,1.5-2.0,2.0-3.0,3.0-5.0,5.0+'
  );
  const selections = parseTextList(values.get('selections'));
  const marketTypes = parseTextList(values.get('market-types'));
  const prematchModes = parsePrematchModes(flags, values.get('prematch-modes'));
  const probabilityFloors = parseProbabilityFloors(
    values.get('probability-floors')
  );
  const minPicks = parseInteger(
    values.get('min-picks'),
    100,
    '--min-picks',
    1
  );
  const top = parseInteger(values.get('top'), 25, '--top', 1);
  const positiveOnly = flags.has('positive-only');
  const stableOnly = flags.has('stable-only');

  const samples = await collectMarketSweepSamples({ fromDate, toDate });
  if (samples.length === 0) {
    throw new Error(
      `No settled archived picks found${fromDate || toDate ? ` in ${fromDate ?? '...'}..${toDate ?? '...'}` : ''}.`
    );
  }
  if (flags.has('list-selections')) {
    printSelections(samples);
    return;
  }

  const sampleDates = [...new Set(samples.map((sample) => sample.date))].sort();
  const firstDate = sampleDates[0];
  const lastDate = sampleDates[sampleDates.length - 1];
  const hasSplit = !flags.has('no-split');
  let splitDate = hasSplit
    ? (requestedSplit ?? midpointIsoDate(firstDate, lastDate))
    : null;
  if (hasSplit && sampleDates.length < 2) {
    // One day cannot have a before/after comparison; keep the overall row.
    splitDate = null;
  }

  const allRows = runMarketSweep(samples, {
    oddsBands,
    selections,
    marketTypes,
    prematchModes,
    probabilityFloors,
    minPicks,
    splitDate,
  });
  const filteredRows = allRows.filter(
    (row) =>
      (!positiveOnly || (row.roi ?? 0) > 0) &&
      (!stableOnly || row.stable)
  );

  console.log('Market parameter sweep');
  console.log(
    `Dates: ${firstDate}..${lastDate} (${sampleDates.length} archived matchday(s))`
  );
  console.log(
    `Split: ${splitDate ? `< ${splitDate} vs >= ${splitDate}` : 'off'}`
  );
  console.log(
    `Picks scanned: ${samples.length} | min picks per slice: ${minPicks}`
  );
  console.log(`Odds bands: ${oddsBands.map((band) => band.label).join(', ')}`);
  console.log(
    `Selections: ${selections?.join(', ') ?? 'all'} | Market types: ${marketTypes?.join(', ') ?? 'all'}`
  );
  console.log(
    `Prematch modes: ${prematchModes.join(', ')} | Probability floors: ${probabilityFloors.map((floor) => (floor > 0 ? `${floor}%` : 'any')).join(', ')}`
  );
  console.log(
    `Filters: ${positiveOnly ? 'ROI > 0' : 'any ROI'}${stableOnly ? ', positive both halves' : ''}`
  );

  printResults(filteredRows, allRows.length, top, splitDate !== null);
  console.log(
    '\nFlat 1-unit stakes. before/after are ROI on either side of the split date. stable = positive ROI in both halves.'
  );
}

main().catch((error) => {
  console.error(
    `[market-sweep] ${error instanceof Error ? error.message : String(error)}`
  );
  process.exitCode = 1;
});
