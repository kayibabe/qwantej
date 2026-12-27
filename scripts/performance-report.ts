import 'dotenv/config';
import type { AccaStrategy, Fixture, MarketOption } from '../src/types/fixtures.ts';
import type { LedgerTicket } from '../src/types/ledger.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  marketSettlementMetrics,
} from '../src/utils/accaMath.ts';
import { isPriced } from '../src/utils/pickResolver.ts';
import { isStrictPrematchPrice } from '../src/utils/priceQuality.ts';
import { resolveMarketSelection } from '../src/utils/marketSelection.ts';
import { resolveFeaturedPick } from '../src/utils/featuredPickSnapshot.ts';
import { isAccaStrategy } from '../src/utils/strategy.ts';
import { studyPickForFixture } from '../server/lib/combinationRoi.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../server/lib/slateArchive.ts';
import { clusterRoiCi, fixtureClusterRoiCi } from '../server/lib/roiPromotion.ts';
import { readLedger } from '../server/lib/ticketLedger.ts';
import { computeSelectionClv } from '../server/lib/selectionClv.ts';
import { cnt, pad, round1, round2, seededRandom } from './lib/cli.ts';

/**
 * Strict performance report for the next major review.
 *
 * Four methodology rules, applied everywhere in this file:
 *   1. Exact prematch timestamps: a price counts only when `pricedAt` and
 *      `kickoffTimestamp` both parse and the capture is strictly before
 *      kickoff (isStrictPrematchPrice). Labels alone never qualify.
 *   2. Deduplication: a fixture archived under two dates counts once (earliest
 *      capture wins), and a fixture contributes one quote per canonical
 *      selection. Ledger tickets are deduplicated to one record per underlying
 *      set of legs.
 *   3. Fixture-clustered uncertainty: 95% intervals resample whole fixtures,
 *      the independent unit, with a seeded RNG so reloads do not jitter.
 *   4. CLV is reported only with exact closing timestamps; missing closing
 *      quotes stay unknown and never become zero.
 *
 * Asian totals settle with integer pushes and quarter-line half results;
 * half-win/half-loss rows stake 0.5 of the unit. Draw No Bet is excluded
 * throughout (archive prices are First Half Winner prices).
 */
const STRATEGY: AccaStrategy = isAccaStrategy(process.argv[2])
  ? process.argv[2]
  : 'balanced';
const MIN_SETTLED = Number.isFinite(Number(process.argv[3]))
  ? Number(process.argv[3])
  : 20;
const BOOTSTRAP_ITERATIONS = 2000;

const pct = (value: number | null): string =>
  value === null ? '   -' : `${value.toFixed(1)}%`;
const num = (value: number | null): string =>
  value === null ? '   -' : value.toFixed(2);

interface Observation {
  fixtureId: string;
  dateIso: string;
  odds: number;
  won: boolean;
  stake: number;
  returned: number;
}

interface ReportRow {
  label: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  returns: number;
  oddsSum: number;
  firstDateIso: string | null;
  lastDateIso: string | null;
  observations: Observation[];
}

const newRow = (label: string): ReportRow => ({
  label,
  settled: 0,
  wins: 0,
  losses: 0,
  voids: 0,
  stake: 0,
  returns: 0,
  oddsSum: 0,
  firstDateIso: null,
  lastDateIso: null,
  observations: [],
});

/** One settled pick, accounted with quarter-line fractions. */
function observe(
  row: ReportRow,
  fixture: Fixture,
  dateIso: string,
  market: MarketOption,
  status = evaluateMarketSettlement(fixture, market)
): boolean {
  if (!isDecidedSettlement(status)) return false;
  const metrics = marketSettlementMetrics(status, market.odds, 1);
  row.settled += metrics.settled;
  row.wins += metrics.wins;
  row.losses += metrics.losses;
  row.voids += metrics.voids;
  row.stake += metrics.stake;
  row.returns += metrics.returns;
  row.oddsSum += market.odds * metrics.stake;
  if (!row.firstDateIso || dateIso < row.firstDateIso) row.firstDateIso = dateIso;
  if (!row.lastDateIso || dateIso > row.lastDateIso) row.lastDateIso = dateIso;
  if (metrics.stake > 0) {
    row.observations.push({
      fixtureId: fixture.id,
      dateIso,
      odds: market.odds,
      won: status === 'Win' || status === 'Half Win',
      stake: metrics.stake,
      returned: metrics.returns,
    });
  }
  return true;
}

interface FinalisedRow {
  label: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  returns: number;
  netPnl: number;
  roi: number | null;
  hitRate: number | null;
  avgOdds: number | null;
  ci: [number, number] | null;
  span: string;
}

function finalise(row: ReportRow, seedText: string, withCi = true): FinalisedRow {
  const netPnl = round2(row.returns - row.stake);
  const decided = row.wins + row.losses;
  const distinctFixtures = new Set(
    row.observations.map((observation) => observation.fixtureId)
  ).size;
  const ci =
    withCi && row.stake > 0 && distinctFixtures >= 2
      ? fixtureClusterRoiCi(
          row.observations,
          BOOTSTRAP_ITERATIONS,
          seededRandom(`${seedText}|${row.observations.length}`)
        )
      : null;
  return {
    label: row.label,
    settled: round2(row.settled),
    wins: round1(row.wins),
    losses: round1(row.losses),
    voids: round1(row.voids),
    stake: round2(row.stake),
    returns: round2(row.returns),
    netPnl,
    roi: row.stake > 0 ? round1((netPnl / row.stake) * 100) : null,
    hitRate: decided > 0 ? round1((row.wins / decided) * 100) : null,
    avgOdds: row.stake > 0 ? round2(row.oddsSum / row.stake) : null,
    ci,
    span:
      row.firstDateIso && row.lastDateIso
        ? row.firstDateIso === row.lastDateIso
          ? row.firstDateIso
          : `${row.firstDateIso}..${row.lastDateIso}`
        : '-',
  };
}

const HEADERS = [
  pad('selection', 30),
  pad('settled', 8, true),
  pad('W', 6, true),
  pad('L', 6, true),
  pad('void', 6, true),
  pad('hit%', 7, true),
  pad('avgOdd', 7, true),
  pad('stake', 7, true),
  pad('return', 8, true),
  pad('P&L', 8, true),
  pad('ROI', 7, true),
  pad('95% CI', 15, true),
].join(' ');

function printRows(title: string, rows: FinalisedRow[]): void {
  console.log('');
  console.log(title);
  console.log(HEADERS);
  console.log('-'.repeat(HEADERS.length));
  for (const row of rows) {
    const ci = row.ci ? `${row.ci[0].toFixed(1)}..${row.ci[1].toFixed(1)}` : '-';
    console.log(
      [
        pad(row.label.slice(0, 29), 30),
        pad(cnt(row.settled), 8, true),
        pad(cnt(row.wins), 6, true),
        pad(cnt(row.losses), 6, true),
        pad(cnt(row.voids), 6, true),
        pad(pct(row.hitRate), 7, true),
        pad(num(row.avgOdds), 7, true),
        pad(row.stake.toFixed(2), 7, true),
        pad(row.returns.toFixed(2), 8, true),
        pad(row.netPnl.toFixed(2), 8, true),
        pad(pct(row.roi), 7, true),
        pad(ci, 15, true),
      ].join(' ')
    );
  }
}

function totalOf(label: string, rows: FinalisedRow[]): FinalisedRow {
  const sum = (get: (row: FinalisedRow) => number): number =>
    rows.reduce((acc, row) => acc + get(row), 0);
  const stake = sum((row) => row.stake);
  const returns = sum((row) => row.returns);
  const netPnl = round2(returns - stake);
  const wins = sum((row) => row.wins);
  const losses = sum((row) => row.losses);
  const decided = wins + losses;
  const withOdds = rows.filter((row) => row.avgOdds !== null && row.stake > 0);
  const oddsWeight = withOdds.reduce((acc, row) => acc + row.stake, 0);
  return {
    label,
    settled: sum((row) => row.settled),
    wins,
    losses,
    voids: sum((row) => row.voids),
    stake: round2(stake),
    returns: round2(returns),
    netPnl,
    roi: stake > 0 ? round1((netPnl / stake) * 100) : null,
    hitRate: decided > 0 ? round1((wins / decided) * 100) : null,
    avgOdds:
      oddsWeight > 0
        ? round2(
            withOdds.reduce((acc, row) => acc + (row.avgOdds as number) * row.stake, 0) /
              oddsWeight
          )
        : null,
    ci: null,
    span: '-',
  };
}

interface SampleAccounting {
  matchdays: number;
  archivedFixtures: number;
  finishedScored: number;
  duplicates: number;
  /** Finished schedule/result-only rows: no book was returned, so no pricedAt exists. */
  unpriced: number;
  strictPrematch: number;
  liveLabel: number;
  missingTimestamps: number;
  capturedAtOrAfterKickoff: number;
}

async function scan(): Promise<{
  accounting: SampleAccounting;
  byType: Map<string, ReportRow>;
  bySelection: Map<string, ReportRow>;
  cards: Map<string, ReportRow>;
  cells: Map<string, ReportRow>;
  fixturesById: Map<string, Fixture>;
  clv: { covered: number; total: number; sum: number; positive: number };
}> {
  const dates = (await listArchivedSlateDates()).sort();
  const accounting: SampleAccounting = {
    matchdays: dates.length,
    archivedFixtures: 0,
    finishedScored: 0,
    duplicates: 0,
    unpriced: 0,
    strictPrematch: 0,
    liveLabel: 0,
    missingTimestamps: 0,
    capturedAtOrAfterKickoff: 0,
  };
  const byType = new Map<string, ReportRow>();
  const bySelection = new Map<string, ReportRow>();
  const cards = new Map<string, ReportRow>();
  const cells = new Map<string, ReportRow>();
  const fixturesById = new Map<string, Fixture>();
  const clv = { covered: 0, total: 0, sum: 0, positive: 0 };
  const seenFixtureIds = new Set<string>();

  const rowFor = (map: Map<string, ReportRow>, key: string, label: string): ReportRow => {
    let row = map.get(key);
    if (!row) {
      row = newRow(label);
      map.set(key, row);
    }
    return row;
  };

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;

    for (const fixture of slate.fixtures) {
      const previous = fixturesById.get(fixture.id);
      if (!previous || (previous.status !== 'Finished' && fixture.status === 'Finished')) {
        fixturesById.set(fixture.id, fixture);
      }
      accounting.archivedFixtures += 1;
      const home = fixture.score?.home;
      const away = fixture.score?.away;
      if (
        fixture.status !== 'Finished' ||
        home === null || home === undefined ||
        away === null || away === undefined
      ) {
        continue;
      }
      accounting.finishedScored += 1;
      // Schedule/result-only fixtures never had a price to timestamp. Skip
      // them before deduplication so they neither inflate "missing timestamps"
      // nor block a later genuinely priced copy of the same fixture.
      if (!(fixture.allMarkets ?? fixture.markets).some(isPriced)) {
        accounting.unpriced += 1;
        continue;
      }
      if (seenFixtureIds.has(fixture.id)) {
        accounting.duplicates += 1;
        continue;
      }
      seenFixtureIds.add(fixture.id);
      if (!isStrictPrematchPrice(fixture)) {
        if (fixture.priceQuality === 'live') accounting.liveLabel += 1;
        else if (
          !fixture.pricedAt ||
          !fixture.kickoffTimestamp ||
          !Number.isFinite(Date.parse(fixture.pricedAt)) ||
          !Number.isFinite(fixture.kickoffTimestamp)
        ) {
          accounting.missingTimestamps += 1;
        } else {
          accounting.capturedAtOrAfterKickoff += 1;
        }
        continue;
      }
      accounting.strictPrematch += 1;

      // Direct ladder: one quote per canonical selection, DNB excluded.
      const seenSelections = new Set<string>();
      for (const market of fixture.allMarkets ?? fixture.markets) {
        if (!isPriced(market)) continue;
        if (market.marketType === 'Draw No Bet') continue;
        const selection = resolveMarketSelection(market, fixture);
        if (selection.key.startsWith('DNB-')) continue;
        if (seenSelections.has(selection.key)) continue;
        seenSelections.add(selection.key);

        const status = evaluateMarketSettlement(fixture, market);
        if (!isDecidedSettlement(status)) continue;

        observe(rowFor(byType, market.marketType, market.marketType), fixture, dateIso, market, status);
        observe(rowFor(bySelection, selection.key, selection.label), fixture, dateIso, market, status);

        // Exact-timestamp selection CLV: a later pre-kickoff closing quote.
        clv.total += 1;
        const closingMs = market.closingPricedAt ? Date.parse(market.closingPricedAt) : NaN;
        const placedMs = fixture.pricedAt ? Date.parse(fixture.pricedAt) : NaN;
        const kickoffMs = fixture.kickoffTimestamp ?? NaN;
        if (
          typeof market.closingOdds === 'number' &&
          market.closingOdds > 1 &&
          Number.isFinite(closingMs) &&
          Number.isFinite(placedMs) &&
          Number.isFinite(kickoffMs) &&
          closingMs >= placedMs &&
          closingMs < kickoffMs
        ) {
          clv.covered += 1;
          const clvPct = (market.odds / market.closingOdds - 1) * 100;
          clv.sum += clvPct;
          if (clvPct > 0) clv.positive += 1;
        }
      }

      // Featured cards: what the board recommended, DNB-backed picks excluded.
      for (const source of ['angle', 'cover', 'note'] as const) {
        const market = resolveFeaturedPick(fixture, STRATEGY, source);
        if (!market || !isPriced(market)) continue;
        if (market.marketType === 'Draw No Bet') continue;
        const cardName =
          source === 'angle' ? 'Model angle' : source === 'cover' ? 'Alternative cover' : 'Research note';
        observe(rowFor(cards, source, cardName), fixture, dateIso, market);

        // Band cells carry the frozen-research-rule view (section x band x market).
        const study = studyPickForFixture(fixture, STRATEGY, source);
        if (study && isDecidedSettlement(study.status)) {
          const cellKey = `${source}:${study.band}:${study.selectionKey}`;
          const cellLabel = `${source} | ${study.band} | ${study.marketLabel}`;
          observe(rowFor(cells, cellKey, cellLabel), fixture, dateIso, study.market, study.status);
        }
      }
    }
  }

  return { accounting, byType, bySelection, cards, cells, fixturesById, clv };
}

function ticketSignature(ticket: LedgerTicket): string {
  return [
    ticket.legs
      .map((leg) => `${leg.fixtureId}|${leg.marketId}`)
      .sort()
      .join(','),
    ticket.totalOdds,
  ].join('#');
}

async function ledgerSection(fixturesById: Map<string, Fixture>): Promise<void> {
  const ledger = await readLedger();
  const tickets = [...ledger.tickets].sort((a, b) => a.dateIso.localeCompare(b.dateIso));

  // One record per underlying set of legs: repeated variants of the same bets
  // (recorded by different builders or on different days) are not new evidence.
  const bySignature = new Map<string, LedgerTicket>();
  let duplicates = 0;
  for (const ticket of tickets) {
    const signature = ticketSignature(ticket);
    if (bySignature.has(signature)) {
      duplicates += 1;
      continue;
    }
    bySignature.set(signature, ticket);
  }
  const deduped = [...bySignature.values()];

  const summarise = (list: LedgerTicket[]) => {
    const won = list.filter((ticket) => ticket.status === 'Win');
    const lost = list.filter((ticket) => ticket.status === 'Lost');
    const voided = list.filter((ticket) => ticket.status === 'Void').length;
    const stake = [...won, ...lost].reduce((acc, ticket) => acc + ticket.stake, 0);
    const returns = won.reduce(
      (acc, ticket) => acc + (ticket.settledReturn ?? ticket.stake * ticket.totalOdds),
      0
    );
    const decided = won.length + lost.length;
    const withClv = list.filter((ticket) => Number.isFinite(ticket.clvPct));
    return {
      tickets: list.length,
      won: won.length,
      lost: lost.length,
      voided,
      open: list.length - decided - voided,
      stake,
      returns,
      netPnl: round2(returns - stake),
      roi: stake > 0 ? round1(((returns - stake) / stake) * 100) : null,
      hitRate: decided > 0 ? round1((won.length / decided) * 100) : null,
      withClv: withClv.length,
      clvSum: withClv.reduce((acc, ticket) => acc + (ticket.clvPct as number), 0),
      // Matchday-clustered interval: an accumulator's legs are one slate.
      ci:
        decided >= 2 && new Set(list.filter((t) => t.status === 'Win' || t.status === 'Lost').map((t) => t.dateIso)).size >= 2
          ? clusterRoiCi(
              list
                .filter((ticket) => ticket.status === 'Win' || ticket.status === 'Lost')
                .map((ticket) => ({
                  dateIso: ticket.dateIso,
                  odds: ticket.totalOdds,
                  won: ticket.status === 'Win',
                  stake: ticket.stake,
                  returned:
                    ticket.status === 'Win'
                      ? (ticket.settledReturn ?? ticket.stake * ticket.totalOdds)
                      : 0,
                })),
              BOOTSTRAP_ITERATIONS,
              seededRandom(`ledger|${list.length}`)
            )
          : null,
    };
  };

  const raw = summarise(tickets);
  const clean = summarise(deduped);

  console.log('');
  console.log('SHADOW LEDGER - flat one-unit tickets, raw vs deduplicated');
  console.log(
    [
      pad('view', 14),
      pad('tickets', 8, true),
      pad('dupes', 6, true),
      pad('won', 5, true),
      pad('lost', 5, true),
      pad('void', 5, true),
      pad('open', 5, true),
      pad('hit%', 7, true),
      pad('stake', 8, true),
      pad('return', 9, true),
      pad('P&L', 8, true),
      pad('ROI', 7, true),
      pad('95% CI', 15, true),
      pad('CLV n', 7, true),
      pad('avgCLV', 8, true),
    ].join(' ')
  );
  const line = (
    view: string,
    summary: ReturnType<typeof summarise>,
    dupes: number
  ): void => {
    const ci = summary.ci ? `${summary.ci[0].toFixed(1)}..${summary.ci[1].toFixed(1)}` : '-';
    console.log(
      [
        pad(view, 14),
        pad(summary.tickets, 8, true),
        pad(dupes, 6, true),
        pad(summary.won, 5, true),
        pad(summary.lost, 5, true),
        pad(summary.voided, 5, true),
        pad(summary.open, 5, true),
        pad(pct(summary.hitRate), 7, true),
        pad(summary.stake.toFixed(2), 8, true),
        pad(summary.returns.toFixed(2), 9, true),
        pad(summary.netPnl.toFixed(2), 8, true),
        pad(pct(summary.roi), 7, true),
        pad(ci, 15, true),
        pad(summary.withClv, 7, true),
        pad(
          summary.withClv > 0 ? `${(summary.clvSum / summary.withClv).toFixed(2)}%` : '-',
          8,
          true
        ),
      ].join(' ')
    );
  };
  line('raw', raw, 0);
  line('deduplicated', clean, duplicates);

  const selection = computeSelectionClv(ledger, fixturesById);
  console.log('');
  console.log('LEDGER-BACKED SELECTION CLV - exact placed and closing quote timestamps');
  if (selection.covered === 0) {
    console.log(
      `  0/${selection.total} decided prematch legs have both exact quotes; legacy legs without placedPricedAt stay unknown`
    );
  } else {
    console.log(
      `  ${selection.covered}/${selection.total} legs covered, mean CLV ${selection.meanPct?.toFixed(2) ?? '-'}% ` +
        `95% CI ${selection.ci95 ? `${selection.ci95[0].toFixed(2)}%..${selection.ci95[1].toFixed(2)}%` : 'insufficient sample'} ` +
        `${selection.positive}/${selection.covered} positive · ${selection.staleQuotes} stale quote(s) excluded`
    );
    for (const row of selection.bySelection.filter((entry) => entry.covered > 0).slice(0, 15)) {
      console.log(
        `  ${row.label.padEnd(28)} ${String(row.covered).padStart(4)}/${String(row.total).padEnd(4)} mean ${(row.meanPct ?? 0).toFixed(2).padStart(7)}%  positive ${row.positive}/${row.covered}`
      );
    }
  }
}

async function main(): Promise<void> {
  const { accounting, byType, bySelection, cards, cells, fixturesById, clv } = await scan();

  console.log('PERFORMANCE REPORT - exact prematch timestamps, deduplicated, fixture-clustered');
  console.log(`strategy             : ${STRATEGY}`);
  console.log('method               : pricedAt strictly before kickoff; one record per fixture and');
  console.log('                       selection; quarter/integer totals settled with pushes and halves;');
  console.log('                       95% CIs resample whole fixtures (2,000 draws, seeded).');
  console.log('excluded             : Draw No Bet archive prices (First Half Winner mislabel).');
  console.log('');
  console.log('SAMPLE ACCOUNTING');
  console.log(`  archived matchdays       : ${accounting.matchdays}`);
  console.log(`  archived fixture records : ${accounting.archivedFixtures}`);
  console.log(`  finished with a score    : ${accounting.finishedScored}`);
  console.log(`  duplicate records removed: ${accounting.duplicates}`);
  console.log(`  unpriced fixtures skipped : ${accounting.unpriced}`);
  console.log(`  strict prematch fixtures : ${accounting.strictPrematch}`);
  console.log(
    `  excluded, not verifiable : live label ${accounting.liveLabel}, missing timestamps ${accounting.missingTimestamps}, captured at/after kickoff ${accounting.capturedAtOrAfterKickoff}`
  );

  const typeRows = [...byType.values()]
    .filter((row) => row.settled >= MIN_SETTLED)
    .map((row) => finalise(row, `type|${row.label}`))
    .sort((a, b) => b.stake - a.stake);
  const allTypeRows = [...byType.values()].map((row) =>
    finalise(row, `type-all|${row.label}`, false)
  );
  printRows(
    `BY MARKET TYPE - strict prematch, deduplicated (settled >= ${MIN_SETTLED})`,
    [...typeRows, totalOf('ALL MARKET TYPES', allTypeRows)]
  );

  const selectionRows = [...bySelection.values()]
    .filter((row) => row.settled >= MIN_SETTLED)
    .map((row) => finalise(row, `sel|${row.label}`))
    .sort((a, b) => b.stake - a.stake);
  const allSelectionRows = [...bySelection.values()].map((row) =>
    finalise(row, `sel-all|${row.label}`, false)
  );
  printRows(
    `BY SELECTION - strict prematch, deduplicated (settled >= ${MIN_SETTLED})`,
    [...selectionRows, totalOf('ALL SELECTIONS', allSelectionRows)]
  );

  const cardRows = [...cards.values()]
    .map((row) => finalise(row, `card|${row.label}`))
    .sort((a, b) => b.stake - a.stake);
  printRows('BY FEATURED CARD - what the board recommended', [
    ...cardRows,
    totalOf('ALL FEATURED CARDS', cardRows),
  ]);

  const cellRows = [...cells.entries()]
    .filter(([, row]) => row.settled >= MIN_SETTLED)
    .map(([key, row]) => ({ key, ...finalise(row, `cell|${key}`) }))
    .sort((a, b) => b.stake - a.stake);
  printRows(
    `FEATURED CELLS - section x band x market (settled >= ${MIN_SETTLED})`,
    cellRows.map(({ key: _key, ...row }) => row)
  );

  const frozen = cellRows.find((row) => row.label === 'angle | High | Over 2.5 Goals');
  console.log('');
  if (frozen) {
    console.log(
      `FROZEN RESEARCH RULE (angle/High/Over 2.5): ${cnt(frozen.settled)} settled, ROI ${pct(frozen.roi)}, CI ${frozen.ci ? `${frozen.ci[0].toFixed(1)}..${frozen.ci[1].toFixed(1)}` : '-'}, span ${frozen.span}`
    );
  } else {
    console.log(
      `FROZEN RESEARCH RULE (angle/High/Over 2.5): below ${MIN_SETTLED} settled under the strict gates - no signal yet.`
    );
  }

  console.log('');
  console.log('ARCHIVE PRICE-BLOCK CLV (expected to be sparse; use ledger-backed CLV below)');
  console.log(
    `  selection level : ${clv.covered}/${clv.total} settled picks have an exact closing quote${
      clv.covered > 0
        ? `, avg CLV ${(clv.sum / clv.covered).toFixed(2)}%, ${clv.positive}/${clv.covered} positive`
        : ' - archive rows carry no closing timestamps, so CLV stays unknown'
    }`
  );

  await ledgerSection(fixturesById);
}

main().catch((error) => {
  console.error('performance report failed', error);
  process.exitCode = 1;
});
