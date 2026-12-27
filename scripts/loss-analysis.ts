import 'dotenv/config';
import type { AccaStrategy, Fixture, MarketOption } from '../src/types/fixtures.ts';
import type { LedgerTicket, LedgerTicketGates } from '../src/types/ledger.ts';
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
import {
  isFeaturedPickAllowed,
  isPickSurfaceAllowed,
  isTicketAllowedLeg,
} from '../src/utils/marketPolicy.ts';
import { listArchivedSlateDates, readArchivedSlate } from '../server/lib/slateArchive.ts';
import { readLedger, ticketGates } from '../server/lib/ticketLedger.ts';
import { computeSelectionClv } from '../server/lib/selectionClv.ts';
import { cnt, pad, round1, round2 } from './lib/cli.ts';

/**
 * Market loss review: where the money actually leaked, and what the model
 * got wrong at the price it took.
 *
 * Sections
 *   1. Loss concentration - which canonical selections account for the
 *      gross loss (Pareto view of the strict-prematch sample).
 *   2. Price-band calibration - realized hit rate against the break-even
 *      hit rate the quoted price demands, for every market pick and for
 *      the featured cards the board actually showed.
 *   3. Competition breakdown - the leagues that bleed.
 *   4. Shadow-ledger legs settled against the archive - the picks the
 *      engine really recorded, by market, price band, framework status,
 *      confidence class and model probability bucket. Model (pModel) and
 *      de-vigged book (pFair) are both scored against outcomes so we can
 *      see which one is better calibrated.
 *   5. Ticket filter simulation - post-hoc "what would have helped"
 *      views. These are in-sample and must be re-validated walk-forward
 *      before they become policy.
 *   6. CLV on the ledger tickets.
 *
 * Method rules, shared with performance-report.ts:
 *   - strict prematch timestamps (isStrictPrematchPrice), one record per
 *     fixture and canonical selection, earliest capture wins;
 *   - Draw No Bet excluded everywhere (archive prices are First Half
 *     Winner mislabels);
 *   - quarter/integer totals settle with pushes and half results;
 *   - void stakes return and stay out of hit rate and ROI.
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
interface Tally {
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  returns: number;
  oddsSum: number;
}

const newTally = (): Tally => ({
  settled: 0,
  wins: 0,
  losses: 0,
  voids: 0,
  stake: 0,
  returns: 0,
  oddsSum: 0,
});

function record(
  tally: Tally,
  odds: number,
  status: ReturnType<typeof evaluateMarketSettlement>
): void {
  if (!isDecidedSettlement(status)) return;
  const metrics = marketSettlementMetrics(status, odds, 1);
  if (metrics.settled === 0) return;
  tally.settled += metrics.settled;
  tally.voids += metrics.voids;
  if (metrics.stake === 0) return;
  tally.stake += metrics.stake;
  tally.oddsSum += odds * metrics.stake;
  tally.wins += metrics.wins;
  tally.losses += metrics.losses;
  tally.returns += metrics.returns;
}

interface Summary {
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  returns: number;
  netPnl: number;
  hitRate: number | null;
  avgOdds: number | null;
  breakEven: number | null;
  gap: number | null;
  roi: number | null;
}

function summarise(tally: Tally): Summary {
  const decided = tally.wins + tally.losses;
  const netPnl = round2(tally.returns - tally.stake);
  const avgOdds = tally.stake > 0 ? round2(tally.oddsSum / tally.stake) : null;
  const hitRate = decided > 0 ? round1((tally.wins / decided) * 100) : null;
  const breakEven = avgOdds && avgOdds > 0 ? round1(100 / avgOdds) : null;
  return {
    settled: round2(tally.settled),
    wins: round1(tally.wins),
    losses: round1(tally.losses),
    voids: round1(tally.voids),
    stake: round2(tally.stake),
    returns: round2(tally.returns),
    netPnl,
    hitRate,
    avgOdds,
    breakEven,
    gap: hitRate !== null && breakEven !== null ? round1(hitRate - breakEven) : null,
    roi: tally.stake > 0 ? round1((netPnl / tally.stake) * 100) : null,
  };
}

const HEADER = [
  pad('bucket', 26),
  pad('settled', 8, true),
  pad('W', 6, true),
  pad('L', 6, true),
  pad('void', 5, true),
  pad('hit%', 7, true),
  pad('avgOdd', 7, true),
  pad('BE%', 6, true),
  pad('gap', 6, true),
  pad('stake', 8, true),
  pad('P&L', 9, true),
  pad('ROI', 7, true),
].join(' ');

function printSummary(title: string, rows: [string, Summary][]): void {
  console.log('');
  console.log(title);
  console.log(HEADER);
  console.log('-'.repeat(HEADER.length));
  for (const [label, s] of rows) {
    console.log(
      [
        pad(label.slice(0, 25), 26),
        pad(cnt(s.settled), 8, true),
        pad(cnt(s.wins), 6, true),
        pad(cnt(s.losses), 6, true),
        pad(cnt(s.voids), 5, true),
        pad(pct(s.hitRate), 7, true),
        pad(num(s.avgOdds), 7, true),
        pad(pct(s.breakEven), 6, true),
        pad(s.gap === null ? '   -' : `${s.gap > 0 ? '+' : ''}${s.gap.toFixed(1)}`, 6, true),
        pad(s.stake.toFixed(2), 8, true),
        pad(s.netPnl.toFixed(2), 9, true),
        pad(pct(s.roi), 7, true),
      ].join(' ')
    );
  }
}

function totalTally(list: Tally[]): Tally {
  return list.reduce<Tally>(
    (acc, t) => ({
      settled: acc.settled + t.settled,
      wins: acc.wins + t.wins,
      losses: acc.losses + t.losses,
      voids: acc.voids + t.voids,
      stake: acc.stake + t.stake,
      returns: acc.returns + t.returns,
      oddsSum: acc.oddsSum + t.oddsSum,
    }),
    newTally()
  );
}

interface Band {
  label: string;
  min: number;
  max: number;
}

const ODDS_BANDS: Band[] = [
  { label: '1.00-1.19', min: 1.0, max: 1.2 },
  { label: '1.20-1.49', min: 1.2, max: 1.5 },
  { label: '1.50-1.79', min: 1.5, max: 1.8 },
  { label: '1.80-2.19', min: 1.8, max: 2.2 },
  { label: '2.20-2.74', min: 2.2, max: 2.75 },
  { label: '2.75-3.99', min: 2.75, max: 4 },
  { label: '4.00-6.99', min: 4, max: 7 },
  { label: '7.00+', min: 7, max: Number.POSITIVE_INFINITY },
];

const bandFor = (odds: number): Band =>
  ODDS_BANDS.find((band) => odds >= band.min && odds < band.max) ??
  ODDS_BANDS[ODDS_BANDS.length - 1];

/** pModel / pFair buckets, in percent. */
const PROB_BANDS: Band[] = [
  { label: 'below 40%', min: 0, max: 40 },
  { label: '40-50%', min: 40, max: 50 },
  { label: '50-60%', min: 50, max: 60 },
  { label: '60-70%', min: 60, max: 70 },
  { label: '70-80%', min: 70, max: 80 },
  { label: '80-90%', min: 80, max: 90 },
  { label: '90%+', min: 90, max: Number.POSITIVE_INFINITY },
];

const probBandFor = (percent: number): Band =>
  PROB_BANDS.find((band) => percent >= band.min && percent < band.max) ??
  PROB_BANDS[PROB_BANDS.length - 1];

interface SelectionRow {
  key: string;
  label: string;
  tally: Tally;
  fixtures: Set<string>;
}

interface ArchiveScan {
  bySelection: Map<string, SelectionRow>;
  byBand: Map<string, Tally>;
  featuredByBand: Map<string, Tally>;
  featuredByCard: Map<string, Tally>;
  byCompetition: Map<string, Tally>;
  all: Tally;
  /** Ladder picks the longshot bar now keeps off every pick surface. */
  barred: Tally;
  allowed: Tally;
  /** The same bar applied to the featured cards the board actually showed. */
  featuredBarred: Tally;
  featuredAllowed: Tally;
  sampleFixtures: number;
}

async function scanArchive(): Promise<ArchiveScan> {
  const dates = (await listArchivedSlateDates()).sort();
  const bySelection = new Map<string, SelectionRow>();
  const byBand = new Map<string, Tally>();
  const featuredByBand = new Map<string, Tally>();
  const featuredByCard = new Map<string, Tally>();
  const byCompetition = new Map<string, Tally>();
  const all = newTally();
  const barred = newTally();
  const allowed = newTally();
  const featuredBarred = newTally();
  const featuredAllowed = newTally();
  const seenFixtureIds = new Set<string>();
  let sampleFixtures = 0;

  const tallyFor = (map: Map<string, Tally>, key: string): Tally => {
    let tally = map.get(key);
    if (!tally) {
      tally = newTally();
      map.set(key, tally);
    }
    return tally;
  };

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;

    for (const fixture of slate.fixtures) {
      if (fixture.status !== 'Finished') continue;
      const home = fixture.score?.home;
      const away = fixture.score?.away;
      if (home === null || home === undefined || away === null || away === undefined) {
        continue;
      }
      if (seenFixtureIds.has(fixture.id)) continue;
      if (!isStrictPrematchPrice(fixture)) continue;
      seenFixtureIds.add(fixture.id);
      sampleFixtures += 1;

      // One quote per canonical selection on the direct ladder.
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

        record(all, market.odds, status);
        // Would the new pick-surface bar have kept this selection off the
        // board entirely? Raw ladders stay intact either way.
        if (isPickSurfaceAllowed(market, fixture)) {
          record(allowed, market.odds, status);
        } else {
          record(barred, market.odds, status);
        }
        record(tallyFor(byBand, bandFor(market.odds).label), market.odds, status);
        record(
          tallyFor(byCompetition, fixture.competition),
          market.odds,
          status
        );

        let row = bySelection.get(selection.key);
        if (!row) {
          row = { key: selection.key, label: selection.label, tally: newTally(), fixtures: new Set() };
          bySelection.set(selection.key, row);
        }
        record(row.tally, market.odds, status);
        row.fixtures.add(fixture.id);
      }

      // Featured cards: what the board actually recommended.
      for (const source of ['angle', 'cover', 'note'] as const) {
        const market = resolveFeaturedPick(fixture, STRATEGY, source);
        if (!market || !isPriced(market)) continue;
        if (market.marketType === 'Draw No Bet') continue;
        const status = evaluateMarketSettlement(fixture, market);
        if (!isDecidedSettlement(status)) continue;
        record(tallyFor(featuredByCard, source), market.odds, status);
        record(tallyFor(featuredByBand, bandFor(market.odds).label), market.odds, status);
        if (isFeaturedPickAllowed(market, fixture)) {
          record(featuredAllowed, market.odds, status);
        } else {
          record(featuredBarred, market.odds, status);
        }
      }
    }
  }

  return {
    bySelection,
    byBand,
    featuredByBand,
    featuredByCard,
    byCompetition,
    all,
    barred,
    allowed,
    featuredBarred,
    featuredAllowed,
    sampleFixtures,
  };
}

function section1Concentration(scan: ArchiveScan): void {
  const rows = [...scan.bySelection.values()].filter((row) => row.tally.stake > 0);
  rows.sort((a, b) => a.tally.returns - a.tally.stake - (b.tally.returns - b.tally.stake));
  const grossLoss = rows
    .filter((row) => row.tally.returns - row.tally.stake < 0)
    .reduce((acc, row) => acc + (row.tally.stake - row.tally.returns), 0);
  const grossProfit = rows
    .filter((row) => row.tally.returns - row.tally.stake > 0)
    .reduce((acc, row) => acc + (row.tally.returns - row.tally.stake), 0);

  console.log('');
  console.log(
    `1. LOSS CONCENTRATION - strict prematch, ${scan.sampleFixtures} fixtures, flat 1 unit per pick`
  );
  console.log(
    `   gross loss ${grossLoss.toFixed(2)} across losing selections, gross profit ${grossProfit.toFixed(
      2
    )} across winners, net ${(grossProfit - grossLoss).toFixed(2)}`
  );
  console.log('');
  console.log(
    [
      pad('worst selection', 26),
      pad('settled', 8, true),
      pad('hit%', 7, true),
      pad('avgOdd', 7, true),
      pad('P&L', 9, true),
      pad('cum % of gross loss', 19, true),
    ].join(' ')
  );
  console.log('-'.repeat(76));
  let running = 0;
  let printed = 0;
  for (const row of rows) {
    const loss = row.tally.stake - row.tally.returns;
    if (loss <= 0) break;
    running += loss;
    printed += 1;
    if (printed > 15) break;
    const s = summarise(row.tally);
    console.log(
      [
        pad(row.label.slice(0, 25), 26),
        pad(cnt(s.settled), 8, true),
        pad(pct(s.hitRate), 7, true),
        pad(num(s.avgOdds), 7, true),
        pad((-loss).toFixed(2), 9, true),
        pad(`${((100 * running) / grossLoss).toFixed(1)}%`, 19, true),
      ].join(' ')
    );
  }
  const top5 = rows
    .slice(0, 5)
    .reduce((acc, row) => acc + (row.tally.stake - row.tally.returns), 0);
  console.log(
    `   top 5 losing selections alone account for ${((100 * top5) / grossLoss).toFixed(
      1
    )}% of every unit lost.`
  );
}

function section2PriceBands(scan: ArchiveScan): void {
  const rows: [string, Summary][] = ODDS_BANDS.map((band): [string, Summary] => {
    const tally = scan.byBand.get(band.label);
    return [band.label, summarise(tally ?? newTally())];
  }).filter(([, s]) => s.settled > 0);
  rows.push(['ALL BANDS', summarise(scan.all)]);
  printSummary('2a. PRICE-BAND CALIBRATION - every strict-prematch market pick', rows);

  const featuredRows: [string, Summary][] = ODDS_BANDS.map((band): [string, Summary] => {
    const tally = scan.featuredByBand.get(band.label);
    return [band.label, summarise(tally ?? newTally())];
  }).filter(([, s]) => s.settled > 0);
  const featuredAll = totalTally([...scan.featuredByBand.values()]);
  featuredRows.push(['ALL BANDS', summarise(featuredAll)]);
  printSummary(
    `2b. PRICE-BAND CALIBRATION - featured cards only (${STRATEGY} strategy, what the board showed)`,
    featuredRows
  );

  const cardNames: Record<string, string> = {
    angle: 'Model angle',
    cover: 'Alternative cover',
    note: 'Research note',
  };
  const cardRows: [string, Summary][] = [...scan.featuredByCard.entries()].map(
    ([key, tally]) => [cardNames[key] ?? key, summarise(tally)]
  );
  cardRows.push(['ALL FEATURED CARDS', summarise(featuredAll)]);
  printSummary('2c. FEATURED CARDS - hit rate vs the break-even the price demands', cardRows);
}

function section3Competitions(scan: ArchiveScan): void {
  const rows = [...scan.byCompetition.entries()]
    .filter(([, tally]) => tally.settled >= MIN_SETTLED)
    .map(([label, tally]) => ({ label, tally, s: summarise(tally) }))
    .sort((a, b) => a.s.netPnl - b.s.netPnl);
  const worst = rows.slice(0, 15);
  printSummary(
    `3. LOSSES BY COMPETITION - strict prematch, worst 15 (settled >= ${MIN_SETTLED})`,
    worst.map((row) => [row.label, row.s])
  );
  const best = rows.slice(-8).reverse();
  printSummary('   best 8 for contrast', best.map((row) => [row.label, row.s]));
}

interface LegRow {
  tally: Tally;
  /** Sum of pModel (or pFair) over decided legs with a probability. */
  probSum: number;
  probCount: number;
  brierSum: number;
  brierCount: number;
}

const newLegRow = (): LegRow => ({
  tally: newTally(),
  probSum: 0,
  probCount: 0,
  brierSum: 0,
  brierCount: 0,
});

function recordLeg(
  row: LegRow,
  odds: number,
  status: ReturnType<typeof evaluateMarketSettlement>,
  probability: number | null,
  target: number
): void {
  const before = row.tally.wins + row.tally.losses;
  record(row.tally, odds, status);
  const after = row.tally.wins + row.tally.losses;
  if (after === before || probability === null) return;
  const weight = after - before;
  row.probSum += probability * weight;
  row.probCount += weight;
  // Brier on the decisive weight only; half results carry half a unit.
  row.brierSum += weight * (probability - target) ** 2;
  row.brierCount += weight;
}

interface LedgerScan {
  fixtures: Map<string, Fixture>;
  missingFixtures: number;
  undecidable: number;
  settledLegs: number;
  byType: Map<string, LegRow>;
  byBand: Map<string, LegRow>;
  byCompetition: Map<string, LegRow>;
  byStatus: Map<string, LegRow>;
  byConfidence: Map<string, LegRow>;
  byPModel: Map<string, LegRow>;
  byPFair: Map<string, LegRow>;
  /** Legs carrying both probabilities, scored on the identical sample. */
  paired: { count: number; modelBrier: number; fairBrier: number };
}

async function scanLedgerLegs(): Promise<LedgerScan> {
  const dates = await listArchivedSlateDates();
  const fixtures = new Map<string, Fixture>();
  for (const dateIso of dates) {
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

  const ledger = await readLedger();
  const scan: LedgerScan = {
    fixtures,
    missingFixtures: 0,
    undecidable: 0,
    settledLegs: 0,
    byType: new Map(),
    byBand: new Map(),
    byCompetition: new Map(),
    byStatus: new Map(),
    byConfidence: new Map(),
    byPModel: new Map(),
    byPFair: new Map(),
    paired: { count: 0, modelBrier: 0, fairBrier: 0 },
  };
  const rowFor = (map: Map<string, LegRow>, key: string): LegRow => {
    let row = map.get(key);
    if (!row) {
      row = newLegRow();
      map.set(key, row);
    }
    return row;
  };

  const seen = new Set<string>();
  for (const ticket of ledger.tickets) {
    if (ticket.status !== 'Win' && ticket.status !== 'Lost') continue;
    for (const leg of ticket.legs) {
      const legKey = `${leg.fixtureId}:${leg.marketId}`;
      if (seen.has(legKey)) continue;
      seen.add(legKey);

      const fixture = fixtures.get(leg.fixtureId);
      if (!fixture) {
        scan.missingFixtures += 1;
        continue;
      }
      const market: MarketOption = {
        id: leg.marketId,
        marketType: leg.marketType,
        label: leg.marketLabel,
        odds: leg.odds,
        impliedProbability: leg.impliedProbability,
        rationale: leg.rationale ?? '',
      };
      const status = evaluateMarketSettlement(fixture, market);
      if (!isDecidedSettlement(status)) {
        scan.undecidable += 1;
        continue;
      }
      scan.settledLegs += 1;
      const target = status === 'Win' || status === 'Half Win' ? 1 : 0;
      const pModel =
        typeof leg.framework?.pModel === 'number' &&
        Number.isFinite(leg.framework.pModel) &&
        leg.framework.pModel > 0 &&
        leg.framework.pModel < 1
          ? leg.framework.pModel
          : null;
      const pFair =
        typeof leg.fairProbability === 'number' &&
        Number.isFinite(leg.fairProbability) &&
        leg.fairProbability > 0 &&
        leg.fairProbability < 100
          ? leg.fairProbability / 100
          : null;

      recordLeg(rowFor(scan.byType, leg.marketType), leg.odds, status, pModel, target);
      recordLeg(
        rowFor(scan.byBand, bandFor(leg.odds).label),
        leg.odds,
        status,
        pModel,
        target
      );
      recordLeg(
        rowFor(scan.byCompetition, leg.competition),
        leg.odds,
        status,
        pModel,
        target
      );
      if (leg.framework) {
        recordLeg(
          rowFor(scan.byStatus, leg.framework.status),
          leg.odds,
          status,
          pModel,
          target
        );
        recordLeg(
          rowFor(scan.byConfidence, leg.framework.confidence),
          leg.odds,
          status,
          pModel,
          target
        );
      } else {
        recordLeg(rowFor(scan.byStatus, 'NO FRAMEWORK'), leg.odds, status, pModel, target);
      }
      if (pModel !== null && pFair !== null) {
        const metrics = marketSettlementMetrics(status, leg.odds, 1);
        if (metrics.stake > 0) {
          const weight = metrics.stake;
          scan.paired.count += weight;
          scan.paired.modelBrier += weight * (pModel - target) ** 2;
          scan.paired.fairBrier += weight * (pFair - target) ** 2;
        }
      }
      if (pModel !== null) {
        recordLeg(
          rowFor(scan.byPModel, probBandFor(pModel * 100).label),
          leg.odds,
          status,
          pModel,
          target
        );
      }
      if (pFair !== null) {
        recordLeg(
          rowFor(scan.byPFair, probBandFor(pFair * 100).label),
          leg.odds,
          status,
          pFair,
          target
        );
      }
    }
  }
  return scan;
}

function legTable(
  title: string,
  map: Map<string, LegRow>,
  order?: string[]
): void {
  const entries = [...map.entries()];
  entries.sort((a, b) => {
    const indexA = order ? order.indexOf(a[0]) : -1;
    const indexB = order ? order.indexOf(b[0]) : -1;
    if (indexA >= 0 || indexB >= 0) {
      if (indexA < 0) return 1;
      if (indexB < 0) return -1;
      return indexA - indexB;
    }
    return b[1].tally.settled - a[1].tally.settled;
  });
  const rows: [string, Summary][] = entries.map(([label, row]) => [label, summarise(row.tally)]);
  rows.push([
    'ALL (this table)',
    summarise(totalTally(entries.map(([, row]) => row.tally))),
  ]);
  printSummary(title, rows);
}

interface CalibrationRow {
  label: string;
  s: Summary;
  avgP: number | null;
  brier: number | null;
}

function calibrationTable(
  title: string,
  map: Map<string, LegRow>,
  order: string[]
): void {
  const rows: CalibrationRow[] = order
    .filter((key) => map.has(key))
    .map((key) => {
      const row = map.get(key) as LegRow;
      const base = summarise(row.tally);
      // Probabilities are stored as fractions; tables speak percent.
      const avgP = row.probCount > 0 ? round1((row.probSum / row.probCount) * 100) : null;
      const brier = row.brierCount > 0 ? round4(row.brierSum / row.brierCount) : null;
      // `gap` carries hit minus predicted probability in this table.
      const gap =
        avgP !== null && base.hitRate !== null ? round1(base.hitRate - avgP) : null;
      return {
        label: `${key} (p=${avgP === null ? '-' : avgP.toFixed(1)}%)`,
        s: { ...base, gap },
        avgP,
        brier,
      };
    });

  // Column totals: the pooled calibration picture for this table.
  const pooled = [...map.values()].reduce(
    (acc, row) => ({
      settled: acc.settled + row.tally.settled,
      wins: acc.wins + row.tally.wins,
      losses: acc.losses + row.tally.losses,
      voids: acc.voids + row.tally.voids,
      stake: acc.stake + row.tally.stake,
      returns: acc.returns + row.tally.returns,
      oddsSum: acc.oddsSum + row.tally.oddsSum,
      probSum: acc.probSum + row.probSum,
      probCount: acc.probCount + row.probCount,
      brierSum: acc.brierSum + row.brierSum,
      brierCount: acc.brierCount + row.brierCount,
    }),
    { ...newTally(), probSum: 0, probCount: 0, brierSum: 0, brierCount: 0 }
  );
  if (pooled.probCount > 0) {
    const base = summarise(pooled);
    const avgP = round1((pooled.probSum / pooled.probCount) * 100);
    const gap =
      base.hitRate !== null ? round1(base.hitRate - avgP) : null;
    rows.push({
      label: `ALL (p=${avgP.toFixed(1)}%)`,
      s: { ...base, gap },
      avgP,
      brier: pooled.brierCount > 0 ? round4(pooled.brierSum / pooled.brierCount) : null,
    });
  }
  console.log('');
  console.log(title);
  console.log(
    [
      pad('probability bucket', 26),
      pad('settled', 8, true),
      pad('W', 6, true),
      pad('L', 6, true),
      pad('hit%', 7, true),
      pad('avg p', 7, true),
      pad('gap', 6, true),
      pad('Brier', 7, true),
      pad('avgOdd', 7, true),
      pad('P&L', 9, true),
      pad('ROI', 7, true),
    ].join(' ')
  );
  console.log('-'.repeat(101));
  for (const row of rows) {
    const { s } = row;
    console.log(
      [
        pad(row.label.slice(0, 25), 26),
        pad(cnt(s.settled), 8, true),
        pad(cnt(s.wins), 6, true),
        pad(cnt(s.losses), 6, true),
        pad(pct(s.hitRate), 7, true),
        pad(pct(row.avgP), 7, true),
        pad(s.gap === null ? '   -' : `${s.gap > 0 ? '+' : ''}${s.gap.toFixed(1)}`, 6, true),
        pad(row.brier === null ? '   -' : row.brier.toFixed(4), 7, true),
        pad(num(s.avgOdds), 7, true),
        pad(s.netPnl.toFixed(2), 9, true),
        pad(pct(s.roi), 7, true),
      ].join(' ')
    );
  }
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function section4LedgerLegs(scan: LedgerScan): void {
  console.log('');
  console.log(
    `4. SHADOW-LEDGER LEGS settled against the archive - ${scan.settledLegs} decided legs` +
      ` (${scan.missingFixtures} not in archive, ${scan.undecidable} undecided)`
  );

  legTable('4a. by market type', scan.byType);
  legTable('4b. by price band', scan.byBand, ODDS_BANDS.map((band) => band.label));
  // Small sample: show the ten biggest competitions instead of a threshold cut.
  const competitionTop = new Map(
    [...scan.byCompetition.entries()]
      .sort((a, b) => b[1].tally.settled - a[1].tally.settled)
      .slice(0, 10)
  );
  legTable('4c. by competition (top 10 by settled legs)', competitionTop);
  legTable('4d. by framework status', scan.byStatus, [
    'QUALIFIED',
    'CONDITIONAL_REVIEW',
    'SCREEN_ONLY',
    'REJECTED',
    'INSUFFICIENT_DATA',
    'NO FRAMEWORK',
  ]);
  legTable('4e. by framework confidence', scan.byConfidence, [
    'High',
    'Medium',
    'Low',
    'Insufficient evidence',
  ]);

  calibrationTable(
    '4f. MODEL CALIBRATION - legs bucketed by model probability (pModel), realized vs predicted',
    scan.byPModel,
    PROB_BANDS.map((band) => band.label)
  );
  calibrationTable(
    '4g. BOOK CALIBRATION - same legs bucketed by de-vigged book probability (pFair)',
    scan.byPFair,
    PROB_BANDS.map((band) => band.label)
  );
  if (scan.paired.count > 0) {
    console.log('');
    console.log(
      `   PAIRED BRIER (identical legs carrying both probabilities, n=${cnt(scan.paired.count)}): ` +
        `model pModel ${round4(scan.paired.modelBrier / scan.paired.count).toFixed(4)} vs ` +
        `book pFair ${round4(scan.paired.fairBrier / scan.paired.count).toFixed(4)} ` +
        `(lower is better; the de-vigged book is the benchmark to beat)`
    );
  }
}

interface TicketSummary {
  n: number;
  won: number;
  lost: number;
  stake: number;
  returns: number;
  oddsSum: number;
}

function summariseTickets(list: LedgerTicket[]): TicketSummary {
  const won = list.filter((t) => t.status === 'Win');
  const lost = list.filter((t) => t.status === 'Lost');
  const decided = [...won, ...lost];
  const stake = decided.length;
  const returns = won.reduce(
    (acc, t) => acc + (t.settledReturn ?? t.stake * t.totalOdds),
    0
  );
  return {
    n: decided.length,
    won: won.length,
    lost: lost.length,
    stake,
    returns,
    oddsSum: decided.reduce((acc, t) => acc + t.totalOdds, 0),
  };
}

function ticketRow(text: string, list: LedgerTicket[]): [string, Summary] {
  const s = summariseTickets(list);
  const netPnl = round2(s.returns - s.stake);
  const decidedCount = s.won + s.lost;
  return [
    text,
    {
      settled: s.n,
      wins: s.won,
      losses: s.lost,
      voids: 0,
      stake: s.stake,
      returns: round2(s.returns),
      netPnl,
      hitRate: decidedCount > 0 ? round1((s.won / decidedCount) * 100) : null,
      avgOdds: decidedCount > 0 ? round2(s.oddsSum / decidedCount) : null,
      breakEven: null,
      gap: null,
      roi: s.stake > 0 ? round1((netPnl / s.stake) * 100) : null,
    },
  ];
}

function section5Filters(ledgerTickets: LedgerTicket[]): void {
  const decided = ledgerTickets.filter(
    (t) => t.status === 'Win' || t.status === 'Lost'
  );

  const minLegFp = (ticket: LedgerTicket): number =>
    Math.min(...ticket.legs.map((leg) => leg.fairProbability ?? 100));
  const avgLegOdds = (ticket: LedgerTicket): number =>
    ticket.legs.reduce((acc, leg) => acc + leg.odds, 0) / ticket.legs.length;

  const views: [string, LedgerTicket[]][] = [
    ['ALL decided tickets', decided],
    ['minus high-yield strategy', decided.filter((t) => t.strategy !== 'high-yield')],
    ['minus balanced strategy', decided.filter((t) => t.strategy !== 'balanced')],
    ['minus goals strategy', decided.filter((t) => t.strategy !== 'goals')],
    ['minus favorites strategy', decided.filter((t) => t.strategy !== 'favorites')],
    ['minus probability strategy', decided.filter((t) => t.strategy !== 'probability')],
    ['engine tickets only (kind=strategy)', decided.filter((t) => t.kind === 'strategy')],
    ['shape controls only (kind=shape)', decided.filter((t) => t.kind === 'shape')],
    ['roi whitelist only (kind=roi)', decided.filter((t) => t.kind === 'roi')],
    ['guard recommended = true', decided.filter((t) => t.guardRecommended === true)],
    ['guard recommended = false', decided.filter((t) => t.guardRecommended === false)],
    ['every leg fairProb >= 60%', decided.filter((t) => minLegFp(t) >= 60)],
    ['every leg fairProb >= 70%', decided.filter((t) => minLegFp(t) >= 70)],
    ['avg leg odds <= 1.80', decided.filter((t) => avgLegOdds(t) <= 1.8)],
    ['avg leg odds <= 2.20', decided.filter((t) => avgLegOdds(t) <= 2.2)],
    ['CLV > 0 at close', decided.filter((t) => Number.isFinite(t.clvPct) && (t.clvPct as number) > 0)],
    ['CLV <= 0 at close', decided.filter((t) => Number.isFinite(t.clvPct) && (t.clvPct as number) <= 0)],
    ['2 legs max', decided.filter((t) => t.legCount <= 2)],
    ['4+ legs', decided.filter((t) => t.legCount >= 4)],
  ];

  const rows: [string, Summary][] = views
    .map(([text, list]) => (list.length >= 10 ? ticketRow(text, list) : null))
    .filter((row): row is [string, Summary] => row !== null);
  printSummary(
    '5. TICKET FILTER SIMULATION - post-hoc, in-sample; re-validate walk-forward before adopting. avgOdd = mean accumulator odds',
    rows
  );
}

function section6Clv(ledgerTickets: LedgerTicket[]): void {
  const withClv = ledgerTickets.filter(
    (t) =>
      (t.status === 'Win' || t.status === 'Lost') && Number.isFinite(t.clvPct)
  );
  const avg = (list: LedgerTicket[]): number =>
    list.length > 0
      ? list.reduce((acc, t) => acc + (t.clvPct as number), 0) / list.length
      : Number.NaN;
  const won = withClv.filter((t) => t.status === 'Win');
  const lost = withClv.filter((t) => t.status === 'Lost');
  const positive = withClv.filter((t) => (t.clvPct as number) > 0);

  console.log('');
  console.log('6. CLOSING-LINE VALUE on decided ledger tickets');
  console.log(
    `   ${withClv.length} tickets carry a closing quote; avg CLV ${avg(withClv).toFixed(3)}%, ` +
      `${positive.length}/${withClv.length} positive (${((100 * positive.length) / withClv.length).toFixed(1)}%)`
  );
  console.log(
    `   winning tickets avg CLV ${avg(won).toFixed(3)}% (n=${won.length}); ` +
      `losing tickets avg CLV ${avg(lost).toFixed(3)}% (n=${lost.length})`
  );
  const byStrategy = new Map<string, LedgerTicket[]>();
  for (const ticket of withClv) {
    const key = `${ticket.kind}: ${ticket.strategy}`;
    const list = byStrategy.get(key) ?? [];
    list.push(ticket);
    byStrategy.set(key, list);
  }
  for (const [key, list] of [...byStrategy.entries()].sort()) {
    console.log(
      `   ${key.padEnd(24)} n=${String(list.length).padStart(4)}  avg ${avg(list)
        .toFixed(3)
        .padStart(7)}%  positive ${list
        .filter((t) => (t.clvPct as number) > 0)
        .length}/${list.length}`
    );
  }
}

/**
 * The corrections, replayed over the same historical record: what the new
 * pick-surface bar would never have shown, and which tickets the ticket
 * admission gates would have let through. Post-hoc like section 5 — the
 * survivors are the estimate of corrected performance, on however few
 * tickets remain after every gate in sequence.
 */
function section7PolicyReplay(scan: ArchiveScan, ledgerTickets: LedgerTicket[]): void {
  const rows = (entries: [string, Tally][]): [string, Summary][] =>
    entries.map(([text, tally]) => [text, summarise(tally)]);

  console.log('');
  console.log(
    '7. POLICY REPLAY - the new admission rules run over the historical record'
  );

  printSummary(
    '7a. pick surface - longshot goal-line bar (Over 4.5+, Under 0.5) on every surface',
    rows([
      ['ALL ladder picks (as was)', scan.all],
      ['now barred (never shown)', scan.barred],
      ['still allowed', scan.allowed],
    ])
  );
  const barredStake = scan.barred.stake;
  const barredPnl = round2(scan.barred.returns - scan.barred.stake);
  console.log(
    `   the bar removes ${cnt(barredStake)} picks (${((100 * barredStake) / scan.all.stake).toFixed(
      1
    )}% of ladder stake) that historically returned ${barredPnl.toFixed(2)}; ` +
      `the allowed surface alone ran ${round2(scan.allowed.returns - scan.allowed.stake).toFixed(2)}.`
  );

  printSummary(
    `7b. featured cards - the featured admission (>=70% fair, <=1.6 odds, no tail) on what the board recommended (${STRATEGY})`,
    rows([
      ['featured cards (as was)', totalTally([...scan.featuredByBand.values()])],
      ['featured now barred', scan.featuredBarred],
      ['featured still allowed', scan.featuredAllowed],
    ])
  );

  // Ticket admission, gate by gate, in the order the engine applies them:
  // selection policy → 2–3 leg shape → fair floor → framework qualification →
  // the remaining value/stress/confidence gates. Each row is a subset of the
  // one above it, so the last row is what the corrected policy keeps.
  const decided = ledgerTickets.filter(
    (t) => t.status === 'Win' || t.status === 'Lost'
  );
  const gatesOf = (ticket: LedgerTicket): LedgerTicketGates =>
    ticket.gates ?? ticketGates(ticket.legs);
  const noBarredLegs = (ticket: LedgerTicket): boolean =>
    ticket.legs.length > 0 && ticket.legs.every((leg) => isTicketAllowedLeg(leg));
  const inShape = (ticket: LedgerTicket): boolean =>
    ticket.legCount >= 2 && ticket.legCount <= 3;

  const selectionKept = decided.filter(noBarredLegs);
  const shapeKept = selectionKept.filter(inShape);
  const fairKept = shapeKept.filter((t) => gatesOf(t).fairProbability);
  const qualifiedKept = fairKept.filter((t) => gatesOf(t).qualified);
  const allGates = qualifiedKept.filter((t) => gatesOf(t).pass);

  printSummary(
    '7c. ticket admission - every new gate applied in sequence (post-hoc, in-sample)',
    [
      ticketRow('ALL decided tickets (as was)', decided),
      ticketRow('+ no barred selection', selectionKept),
      ticketRow('+ 2-3 leg shape', shapeKept),
      ticketRow('+ every leg fair >= 70%', fairKept),
      ticketRow('+ every leg QUALIFIED', qualifiedKept),
      ticketRow('+ full gate pass', allGates),
    ]
  );

  const keptIds = new Set(allGates.map((t) => t.id));
  const rejected = decided.filter((t) => !keptIds.has(t.id));
  const rejectedSummary = summariseTickets(rejected);
  const keptSummary = summariseTickets(allGates);
  console.log(
    `   the full policy rejects ${rejectedSummary.n}/${decided.length} historical tickets ` +
      `(P&L ${(rejectedSummary.returns - rejectedSummary.stake).toFixed(2)}) and keeps ` +
      `${keptSummary.n} (P&L ${(keptSummary.returns - keptSummary.stake).toFixed(2)}).`
  );
  if (keptSummary.n < 30) {
    console.log(
      `   n=${keptSummary.n} is too small to trust: the legacy ledger predates the framework, ` +
        `so most old legs are honestly "not qualified" rather than "bad". Judge new-policy ` +
        `performance on fresh tickets as they accumulate.`
    );
  }
}

async function main(): Promise<void> {
  console.log('MARKET LOSS REVIEW');
  console.log(`strategy             : ${STRATEGY}`);
  console.log(`settled threshold    : ${MIN_SETTLED}`);

  const scan = await scanArchive();
  section1Concentration(scan);
  section2PriceBands(scan);
  section3Competitions(scan);

  const ledgerScan = await scanLedgerLegs();
  section4LedgerLegs(ledgerScan);

  const ledger = await readLedger();
  section5Filters(ledger.tickets);
  section6Clv(ledger.tickets);

  const selection = computeSelectionClv(ledger, ledgerScan.fixtures);
  console.log('');
  console.log('6b. SELECTION-LEVEL CLV from exact placed and closing ledger quotes');
  if (selection.covered === 0) {
    console.log(
      `  0/${selection.total} decided prematch legs covered; legacy legs without placedPricedAt stay unknown`
    );
  } else {
    console.log(
      `  ${selection.covered}/${selection.total} covered, mean ${selection.meanPct?.toFixed(3) ?? '-'}%, ` +
        `95% CI ${selection.ci95 ? `${selection.ci95[0].toFixed(2)}%..${selection.ci95[1].toFixed(2)}%` : 'insufficient sample'}, ` +
        `${selection.positive}/${selection.covered} positive, ${selection.staleQuotes} stale quote(s) excluded`
    );
    for (const row of selection.bySelection.filter((entry) => entry.covered > 0).slice(0, 10)) {
      console.log(
        `  ${row.label.padEnd(28)} ${String(row.covered).padStart(4)}/${String(row.total).padEnd(4)} mean ${(row.meanPct ?? 0).toFixed(3).padStart(7)}%  positive ${row.positive}/${row.covered}`
      );
    }
  }

  section7PolicyReplay(scan, ledger.tickets);
}

main().catch((error) => {
  console.error('loss-analysis failed', error);
  process.exitCode = 1;
});
