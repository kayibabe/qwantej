import 'dotenv/config';
import { computeSelectionClv } from '../server/lib/selectionClv.ts';
import { readLedger } from '../server/lib/ticketLedger.ts';
import { pad } from './lib/cli.ts';
import { loadBestArchivedFixtures } from './lib/research.ts';

/**
 * CLV coverage report.
 *
 * CLV is the only forward-looking evidence of an edge, so it is reported with
 * the same discipline as ROI: exact quotes only, a close near kickoff, whole
 * fixtures resampled for the interval, and no cell trusted below the sample
 * floor the promotion whitelist uses.
 *
 * Usage:
 *   npx tsx scripts/clv-report.ts
 *   npx tsx scripts/clv-report.ts 100     # minimum covered legs per cell
 */
const MIN_CELL = (() => {
  const parsed = Number(process.argv[2]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 100;
})();

const pct = (value: number | null): string =>
  value === null ? '      -' : `${value.toFixed(2)}%`.padStart(7);

async function main(): Promise<void> {
  const [ledger, fixtures] = await Promise.all([
    readLedger(),
    loadBestArchivedFixtures(),
  ]);
  const summary = computeSelectionClv(ledger, fixtures);

  console.log('CLV REPORT - exact placed and closing quotes, close within 60 min of kickoff');
  console.log(
    `coverage        : ${summary.covered}/${summary.total} decided prematch legs ` +
      `(${summary.total > 0 ? ((100 * summary.covered) / summary.total).toFixed(1) : '0.0'}%)`
  );
  console.log(`stale quotes    : ${summary.staleQuotes} excluded (captured too early)`);
  console.log(
    `mean CLV        : ${pct(summary.meanPct)}  ` +
      `95% CI ${summary.ci95 ? `${summary.ci95[0].toFixed(2)}%..${summary.ci95[1].toFixed(2)}%` : 'not enough covered legs'}  ` +
      `positive ${summary.positive}/${summary.covered}`
  );
  console.log(
    `split halves    : H1 ${pct(summary.meanPctH1)} · H2 ${pct(summary.meanPctH2)}  ` +
      `(a cell is promotable only when both are positive)`
  );

  const table = (
    title: string,
    rows: typeof summary.bySelection
  ): void => {
    console.log('');
    console.log(title);
    console.log(
      [pad('cell', 44), pad('covered', 8, true), pad('total', 6, true), pad('mean', 8, true), pad('positive', 9, true)].join(' ')
    );
    console.log('-'.repeat(78));
    const shown = rows.filter((row) => row.covered >= MIN_CELL).slice(0, 20);
    if (shown.length === 0) {
      console.log(`  no cell has ${MIN_CELL}+ covered legs yet.`);
      return;
    }
    for (const row of shown) {
      console.log(
        [
          pad(row.label.slice(0, 43), 44),
          pad(String(row.covered), 8, true),
          pad(String(row.total), 6, true),
          pad(pct(row.meanPct), 8, true),
          pad(`${row.positive}/${row.covered}`, 9, true),
        ].join(' ')
      );
    }
  };

  table(`BY SELECTION - covered >= ${MIN_CELL}`, summary.bySelection);
  table(`BY MARKET x COMPETITION - covered >= ${MIN_CELL}`, summary.byMarketLeague);

  console.log('');
  console.log(
    'A cell is promotable only with a positive mean, a clustered interval above zero and both halves positive;'
  );
  console.log(
    'this report shows the sample, not a verdict. Nothing here is a proven edge until that interval clears zero.'
  );
}

main().catch((error) => {
  console.error('clv-report failed', error);
  process.exitCode = 1;
});
