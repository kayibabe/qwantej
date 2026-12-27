import 'dotenv/config';
import type { AccaStrategy } from '../src/types/fixtures.ts';
import type { LedgerTicket } from '../src/types/ledger.ts';
import type { PickAnalyticsRow } from '../src/types/analytics.ts';
import { computePickAnalytics } from '../server/lib/pickAnalytics.ts';
import { readLedger } from '../server/lib/ticketLedger.ts';
import { isAccaStrategy } from '../src/utils/strategy.ts';
import { pad } from './lib/cli.ts';

/**
 * Inception-to-date market performance report.
 *
 * Settles every priced market on every finished archived matchday at one flat
 * unit and prints hit rate, P&L and ROI grouped by market type, by canonical
 * selection and by featured-pick card, plus the shadow ticket ledger.
 *
 * Two archive defects are handled so the table cannot mislead:
 *   1. Archived "Draw No Bet" prices before 2026-12-12 are First Half Winner
 *      prices (see src/utils/dnbPricing.ts). computePickAnalytics drops them,
 *      so this report only ever includes genuine full-match DNB rows.
 *   2. Quarter goal lines (0.75/1.25/.../5.25) are stored compactly as
 *      ou-075..ou-525 and reformatted as 07.5..52.5 by the id parser. Their
 *      settlement used the real label, so only the display key is corrected.
 */
const STRATEGY: AccaStrategy = isAccaStrategy(process.argv[2])
  ? process.argv[2]
  : 'balanced';
const MIN_SETTLED = Number.isFinite(Number(process.argv[3]))
  ? Number(process.argv[3])
  : 20;

const pct = (value: number | null): string =>
  value === null ? '   -' : `${value.toFixed(1)}%`;
const num = (value: number | null): string =>
  value === null ? '   -' : value.toFixed(2);
/** `GOALS-O27.5` (from id `ou-275`) -> `GOALS-O2.75`, label `Over 2.75 Goals`. */
function fixQuarterLine<T extends PickAnalyticsRow>(row: T): T {
  const match = /^GOALS-([OU])(\d{2})\.(\d)$/.exec(row.key);
  if (!match) return row;
  const line = `${match[2][0]}.${match[2].slice(1)}${match[3]}`;
  const side = match[1] === 'O' ? 'Over' : 'Under';
  return {
    ...row,
    key: `GOALS-${match[1]}${line}`,
    label: `${side} ${line} Goals`,
  };
}

function printTable(title: string, rows: PickAnalyticsRow[]): void {
  console.log('');
  console.log(title);
  console.log(
    [
      pad('selection', 34),
      pad('settled', 8, true),
      pad('W', 5, true),
      pad('L', 5, true),
      pad('void', 5, true),
      pad('hit%', 7, true),
      pad('avgOdd', 7, true),
      pad('stake', 8, true),
      pad('return', 8, true),
      pad('P&L', 9, true),
      pad('ROI', 8, true),
    ].join(' ')
  );
  console.log('-'.repeat(105));
  for (const row of rows) {
    console.log(
      [
        pad(row.label.slice(0, 33), 34),
        pad(row.settled, 8, true),
        pad(row.wins, 5, true),
        pad(row.losses, 5, true),
        pad(row.voids, 5, true),
        pad(pct(row.hitRate), 7, true),
        pad(num(row.avgOdds), 7, true),
        pad(row.stake.toFixed(2), 8, true),
        pad(row.returns.toFixed(2), 8, true),
        pad(row.netPnl.toFixed(2), 9, true),
        pad(pct(row.roi), 8, true),
      ].join(' ')
    );
  }
}

function totalRow(label: string, rows: PickAnalyticsRow[]): PickAnalyticsRow {
  const sum = (get: (row: PickAnalyticsRow) => number): number =>
    rows.reduce((acc, row) => acc + get(row), 0);
  const wins = sum((row) => row.wins);
  const losses = sum((row) => row.losses);
  const stake = sum((row) => row.stake);
  const returns = sum((row) => row.returns);
  const netPnl = Math.round((returns - stake) * 100) / 100;
  // Weighted by the decided picks behind each row so merged lines keep a
  // meaningful average instead of falling back to a dash.
  const decided = (row: PickAnalyticsRow): number => row.wins + row.losses;
  const withOdds = rows.filter((row) => row.avgOdds !== null && decided(row) > 0);
  const oddsWeight = withOdds.reduce((acc, row) => acc + decided(row), 0);
  const withProb = rows.filter(
    (row) => row.avgProbability !== null && decided(row) > 0
  );
  const probWeight = withProb.reduce((acc, row) => acc + decided(row), 0);
  const avgOdds =
    oddsWeight > 0
      ? Math.round(
          (withOdds.reduce(
            (acc, row) => acc + (row.avgOdds as number) * decided(row),
            0
          ) /
            oddsWeight) *
            100
        ) / 100
      : null;
  const avgProbability =
    probWeight > 0
      ? Math.round(
          (withProb.reduce(
            (acc, row) => acc + (row.avgProbability as number) * decided(row),
            0
          ) /
            probWeight) *
            10
        ) / 10
      : null;
  return {
    key: 'total',
    label,
    settled: sum((row) => row.settled),
    wins,
    losses,
    voids: sum((row) => row.voids),
    hitRate: wins + losses > 0 ? Math.round((wins / (wins + losses)) * 1000) / 10 : null,
    stake: Math.round(stake * 100) / 100,
    returns: Math.round(returns * 100) / 100,
    netPnl,
    roi: stake > 0 ? Math.round((netPnl / stake) * 1000) / 10 : null,
    avgOdds,
    avgProbability,
  };
}

async function ledgerSection(): Promise<void> {
  // Same file resolution the app uses (honours QWANTEJ_LEDGER_FILE/DIR).
  const ledger = await readLedger();
  const tickets = ledger.tickets;

  console.log('');
  console.log('SHADOW LEDGER - tickets the system actually recorded (1 unit each)');
  console.log(
    [
      pad('group', 22),
      pad('tickets', 9, true),
      pad('won', 5, true),
      pad('lost', 5, true),
      pad('void', 5, true),
      pad('open', 6, true),
      pad('hit%', 7, true),
      pad('stake', 8, true),
      pad('return', 9, true),
      pad('P&L', 9, true),
      pad('ROI', 8, true),
    ].join(' ')
  );
  console.log('-'.repeat(103));

  // `kind` separates engine tickets from shape controls that share a strategy.
  const groupKey = (ticket: LedgerTicket): string =>
    ticket.kind === 'strategy'
      ? ticket.strategy
      : `${ticket.kind}: ${ticket.strategy}`;
  const byGroup = new Map<string, LedgerTicket[]>();
  for (const ticket of tickets) {
    const key = groupKey(ticket);
    const list = byGroup.get(key) ?? [];
    list.push(ticket);
    byGroup.set(key, list);
  }

  const fmtPct = (value: number | null): string =>
    value === null ? '-' : `${value.toFixed(1)}%`;
  const printLedgerRow = (label: string, list: LedgerTicket[]): void => {
    const won = list.filter((t) => t.status === 'Win');
    const lost = list.filter((t) => t.status === 'Lost');
    const decided = [...won, ...lost];
    const voided = list.filter((t) => t.status === 'Void').length;
    const open = list.length - decided.length - voided;
    const stake = decided.reduce((acc, t) => acc + t.stake, 0);
    const returns = won.reduce(
      (acc, t) => acc + (t.settledReturn ?? t.stake * t.totalOdds),
      0
    );
    const pnl = returns - stake;
    const hit = decided.length > 0 ? (won.length / decided.length) * 100 : null;
    const roi = stake > 0 ? (pnl / stake) * 100 : null;
    console.log(
      [
        pad(label.slice(0, 21), 22),
        pad(list.length, 9, true),
        pad(won.length, 5, true),
        pad(lost.length, 5, true),
        pad(voided, 5, true),
        pad(open, 6, true),
        pad(fmtPct(hit), 7, true),
        pad(stake.toFixed(2), 8, true),
        pad(returns.toFixed(2), 9, true),
        pad(pnl.toFixed(2), 9, true),
        pad(fmtPct(roi), 8, true),
      ].join(' ')
    );
  };

  for (const [label, list] of [...byGroup.entries()].sort()) {
    printLedgerRow(label, list);
  }
  console.log('-'.repeat(103));
  printLedgerRow('ALL', tickets);

  const dnbLegs = tickets.reduce(
    (acc, t) => acc + t.legs.filter((l) => l.marketType === 'Draw No Bet').length,
    0
  );
  const dnbTickets = tickets.filter((t) =>
    t.legs.some((l) => l.marketType === 'Draw No Bet')
  );
  const dnbDecided = dnbTickets.filter(
    (t) => t.status === 'Win' || t.status === 'Lost'
  );
  const dnbPnl = dnbDecided.reduce(
    (acc, t) =>
      acc +
      (t.status === 'Win'
        ? (t.settledReturn ?? t.stake * t.totalOdds) - t.stake
        : -t.stake),
    0
  );
  console.log('');
  console.log(
    `DNB exposure in ledger: ${dnbLegs} legs across ${dnbTickets.length} tickets (${dnbDecided.length} decided, those tickets' combined P&L ${dnbPnl.toFixed(2)}).`
  );
  console.log(
    '  That is a ticket-level figure, not a DNB-leg measurement: every one of those legs was priced from First Half Winner odds.'
  );
}

async function main(): Promise<void> {
  const analytics = await computePickAnalytics(STRATEGY, true);
  const prematch = await computePickAnalytics(STRATEGY, true, { prematchOnly: true });

  console.log('MARKET PERFORMANCE - inception to date, flat 1 unit per pick');
  console.log(`strategy             : ${STRATEGY}`);
  console.log(
    `matchdays            : ${analytics.firstDateIso} .. ${analytics.lastDateIso} (${analytics.sampleDates} days)`
  );
  console.log(
    `settled fixtures     : ${analytics.sampleFixtures}   priced market picks: ${analytics.marketPicks} (pre-fix DNB rows already dropped)`
  );
  console.log(
    `price quality        : prematch ${analytics.priceQuality.prematch}, live ${analytics.priceQuality.live}, unknown ${analytics.priceQuality.unknown}`
  );

  const types = analytics.marketsByType;

  printTable(
    'BY MARKET TYPE - every priced market on every finished match (all prices)',
    [
      ...types
        .filter((row) => row.settled >= MIN_SETTLED)
        .sort((a, b) => b.settled - a.settled),
      totalRow('ALL MARKET TYPES', types),
    ]
  );

  printTable(
    'BY MARKET TYPE - prematch prices only (what was actually bettable before kickoff)',
    [
      ...prematch.marketsByType
        .filter((row) => row.settled >= MIN_SETTLED)
        .sort((a, b) => b.settled - a.settled),
      totalRow('ALL MARKET TYPES (PREMATCH)', prematch.marketsByType),
    ]
  );

  const selections = analytics.marketsBySelection.map(fixQuarterLine);
  const rollup = new Map<string, PickAnalyticsRow>();
  for (const row of selections) {
    const existing = rollup.get(row.key);
    if (!existing) {
      rollup.set(row.key, row);
      continue;
    }
    rollup.set(row.key, totalRow(existing.label, [existing, row]));
  }
  const merged = [...rollup.values()];

  printTable(`BY SELECTION - settled >= ${MIN_SETTLED} (all prices)`, [
    ...merged
      .filter((row) => row.settled >= MIN_SETTLED)
      .sort((a, b) => b.settled - a.settled),
    totalRow('ALL SELECTIONS', merged),
  ]);
  console.log(
    `  rows below ${MIN_SETTLED} settled are hidden above; totals include every row.`
  );

  // Card totals rebuilt from the per-selection rows so a card split across
  // several selections still adds up.
  const featuredRows = (analytics.featuredBySelection ?? []).map(fixQuarterLine);
  const sourceNames: Record<string, string> = {
    angle: 'Model angle',
    cover: 'Alternative cover',
    note: 'Research note',
  };
  const cards = (['angle', 'cover', 'note'] as const).map((source) =>
    totalRow(
      sourceNames[source],
      featuredRows.filter((row) => row.source === source)
    )
  );
  printTable(
    'BY FEATURED PICK CARD - what the board recommended (best-effort before pick snapshots existed)',
    [...cards, totalRow('ALL FEATURED CARDS', cards)]
  );

  const daily = analytics.daily.map((day) => ({
    dateIso: day.dateIso,
    netPnl: day.marketNetPnl,
  }));
  const expectedTotal = types.reduce((acc, row) => acc + row.netPnl, 0);
  console.log('');
  if (daily.length === 0) {
    console.log('DAILY MARKET P&L     : no settled matchdays in the archive');
  } else {
    const negative = daily.filter((day) => day.netPnl < 0).length;
    const best = daily.reduce((acc, day) =>
      day.netPnl > acc.netPnl ? day : acc
    );
    const worst = daily.reduce((acc, day) =>
      day.netPnl < acc.netPnl ? day : acc
    );
    const summed = daily.reduce((acc, day) => acc + day.netPnl, 0);
    console.log(
      `DAILY MARKET P&L     : ${daily.length} matchdays, ${negative} negative, best ${best.dateIso} (${best.netPnl.toFixed(2)}), worst ${worst.dateIso} (${worst.netPnl.toFixed(2)})`
    );
    console.log(
      `                       days sum to ${summed.toFixed(2)} against the market-type total ${expectedTotal.toFixed(2)}`
    );
  }

  await ledgerSection();
}

main().catch((error) => {
  console.error('market-performance failed', error);
  process.exitCode = 1;
});
