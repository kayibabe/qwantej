import 'dotenv/config';
import type { Fixture, MarketOption } from '../src/types/fixtures.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  marketSettlementMetrics,
} from '../src/utils/accaMath.ts';
import { isPriced } from '../src/utils/pickResolver.ts';
import { isStrictPrematchPrice } from '../src/utils/priceQuality.ts';
import { resolveMarketSelection } from '../src/utils/marketSelection.ts';
import { marketProbability } from '../src/utils/probability.ts';
import { angleConfidence } from '../src/utils/recommendedAngle.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../server/lib/slateArchive.ts';
import { fixtureClusterRoiCi } from '../server/lib/roiPromotion.ts';
import { readLedger } from '../server/lib/ticketLedger.ts';
import { cnt, pad, round1, round2, seededRandom } from './lib/cli.ts';
import { loadBestArchivedFixtures } from './lib/research.ts';

/**
 * Sweet-spot search across the full historical record.
 *
 * Two samples are crossed against every parameter the system records:
 *
 *   A. Archive market picks - every priced, strictly-prematch market on every
 *      finished archived match, settled against the final score, crossed
 *      market type x price band x confidence band x competition.
 *   B. Shadow-ledger legs - the picks the engine actually recorded, crossed
 *      with the framework parameters captured at decision time (status,
 *      confidence, model edge).
 *
 * Every cell reports flat one-unit P&L with a fixture-clustered 95% bootstrap
 * interval (picks settled from one match's score move together, so the
 * fixture is the independent unit) plus a split-half stability check: ROI in
 * the first half of the date range versus the second half. A cell only earns
 * the "sweet spot" label when it clears all three bars - minimum sample,
 * interval above zero, positive in both halves.
 *
 * Method rules shared with loss-analysis.ts / performance-report.ts:
 *   - strict prematch timestamps, one record per fixture and canonical
 *     selection, earliest capture wins;
 *   - Draw No Bet excluded everywhere (archive prices are First Half Winner
 *     mislabels);
 *   - quarter/integer totals settle with pushes and half results; void
 *     stakes return and stay out of hit rate and ROI.
 *
 * Everything here is in-sample. Multiple cells are searched at once, so a
 * few will clear zero by chance alone; confirm any adopted cell walk-forward
 * (scripts/walkforward.ts) before betting it.
 */
const MIN_SETTLED = Number.isFinite(Number(process.argv[2]))
  ? Number(process.argv[2])
  : 20;
const MIN_LEDGER = Math.min(MIN_SETTLED, 10);
const BOOTSTRAP_ITERATIONS = 2000;

const pct = (value: number | null): string =>
  value === null ? '   -' : `${value.toFixed(1)}%`;
const num = (value: number | null): string =>
  value === null ? '   -' : value.toFixed(2);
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

/** The app's own confidence classing of the de-vigged probability. */
const CONF_LABELS: Record<string, string> = {
  High: 'High (>=70%)',
  Solid: 'Solid (52-69%)',
  Moderate: 'Moderate (38-51%)',
  Speculative: 'Speculative (<38%)',
};
const CONF_ORDER = [
  CONF_LABELS.High,
  CONF_LABELS.Solid,
  CONF_LABELS.Moderate,
  CONF_LABELS.Speculative,
];
const confFor = (percent: number): string =>
  CONF_LABELS[angleConfidence(percent)] ?? angleConfidence(percent);

/** Model edge (pModel - pFair) in percentage points. */
const EDGE_BANDS: Band[] = [
  { label: 'edge >= +5pp', min: 5, max: Number.POSITIVE_INFINITY },
  { label: 'edge 0..+5pp', min: 0, max: 5 },
  { label: 'edge -5..0pp', min: -5, max: 0 },
  { label: 'edge < -5pp', min: Number.NEGATIVE_INFINITY, max: -5 },
];
const edgeBandFor = (pp: number): string =>
  EDGE_BANDS.find((band) => pp >= band.min && pp < band.max)?.label ?? 'edge < -5pp';

const STATUS_ORDER = [
  'QUALIFIED',
  'CONDITIONAL_REVIEW',
  'SCREEN_ONLY',
  'REJECTED',
  'INSUFFICIENT_DATA',
  'NO FRAMEWORK',
];

interface Sample {
  fixtureId: string;
  dateIso: string;
  odds: number;
  won: boolean;
  stake: number;
  returned: number;
  wins: number;
  losses: number;
  voids: number;
  /** De-vigged win probability for this quote, in percent. */
  fair: number;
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
  avgFair: number | null;
  gap: number | null;
  roi: number | null;
  ci: [number, number] | null;
  roiH1: number | null;
  roiH2: number | null;
}

const newSampleFrom = (
  fixtureId: string,
  dateIso: string,
  odds: number,
  fair: number,
  status: ReturnType<typeof evaluateMarketSettlement>
): Sample | null => {
  const metrics = marketSettlementMetrics(status, odds, 1);
  if (metrics.settled === 0 || metrics.stake === 0) return null;
  return {
    fixtureId,
    dateIso,
    odds,
    won: metrics.returns > 0,
    stake: metrics.stake,
    returned: metrics.returns,
    wins: metrics.wins,
    losses: metrics.losses,
    voids: metrics.voids,
    fair,
  };
};

const roiOf = (samples: Sample[]): number | null => {
  const stake = samples.reduce((acc, s) => acc + s.stake, 0);
  if (stake <= 0) return null;
  const returned = samples.reduce((acc, s) => acc + s.returned, 0);
  return round1(((returned - stake) / stake) * 100);
};

function summarize(
  samples: Sample[],
  key: string,
  midpoint: string,
  minCi: number
): Summary {
  let wins = 0;
  let losses = 0;
  let voids = 0;
  let stake = 0;
  let returns = 0;
  let oddsSum = 0;
  let fairSum = 0;
  for (const s of samples) {
    wins += s.wins;
    losses += s.losses;
    voids += s.voids;
    stake += s.stake;
    returns += s.returned;
    oddsSum += s.odds * s.stake;
    fairSum += s.fair * s.stake;
  }
  const decided = wins + losses;
  const netPnl = round2(returns - stake);
  const avgOdds = stake > 0 ? round2(oddsSum / stake) : null;
  const hitRate = decided > 0 ? round1((wins / decided) * 100) : null;
  // The break-even a flat bettor faces is the price's own de-vigged
  // probability, not 1/mean(odds): in a wide band the winners are shorter
  // than the losers, so 1/mean(odds) flatters the cell.
  const avgFair = stake > 0 ? round1(fairSum / stake) : null;
  const stakedDays = new Set(
    samples.filter((s) => s.stake > 0).map((s) => s.dateIso)
  );
  const ci =
    decided >= minCi && stakedDays.size >= 2
      ? fixtureClusterRoiCi(samples, BOOTSTRAP_ITERATIONS, seededRandom(`${key}|${samples.length}`))
      : null;
  return {
    settled: samples.length,
    wins,
    losses,
    voids,
    stake: round2(stake),
    returns: round2(returns),
    netPnl,
    hitRate,
    avgOdds,
    avgFair,
    gap: hitRate !== null && avgFair !== null ? round1(hitRate - avgFair) : null,
    roi: stake > 0 ? round1((netPnl / stake) * 100) : null,
    ci,
    roiH1: roiOf(samples.filter((s) => s.dateIso <= midpoint)),
    roiH2: roiOf(samples.filter((s) => s.dateIso > midpoint)),
  };
}

const HEADER = [
  pad('cell', 34),
  pad('settled', 8, true),
  pad('W', 5, true),
  pad('L', 5, true),
  pad('hit%', 6, true),
  pad('avgOdd', 7, true),
  pad('FAIR%', 6, true),
  pad('gap', 5, true),
  pad('stake', 7, true),
  pad('P&L', 8, true),
  pad('ROI', 7, true),
  pad('95% CI', 15, true),
  pad('H1', 6, true),
  pad('H2', 6, true),
].join(' ');

function printCrossTab(
  title: string,
  groups: Map<string, Sample[]>,
  midpoint: string,
  minStaked: number,
  order?: string[],
  showPooled = true
): Summary[] {
  console.log('');
  console.log(title);
  console.log(HEADER);
  console.log('-'.repeat(HEADER.length));

  const computed = [...groups.entries()]
    .filter(([, samples]) =>
      samples.reduce((acc, s) => acc + s.wins + s.losses, 0) >= minStaked
    )
    .map(([label, samples]) => ({
      label,
      samples,
      s: summarize(samples, label, midpoint, minStaked),
    }));

  if (order) {
    computed.sort((a, b) => {
      const ia = order.indexOf(a.label);
      const ib = order.indexOf(b.label);
      if (ia >= 0 || ib >= 0) {
        if (ia < 0) return 1;
        if (ib < 0) return -1;
        return ia - ib;
      }
      return 0;
    });
  } else {
    computed.sort((a, b) => (b.s.roi ?? -Infinity) - (a.s.roi ?? -Infinity));
  }

  const printed: Summary[] = [];
  for (const row of computed) {
    printed.push(row.s);
    console.log(rowFor(row.label, row.s));
  }
  const pooled = computed.flatMap((row) => row.samples);
  if (pooled.length > 0 && showPooled) {
    const total = summarize(pooled, `total|${title}`, midpoint, minStaked);
    console.log(rowFor('ALL CELLS ABOVE', total));
  }
  console.log(
    `  cells below ${minStaked} staked picks are hidden;` +
      (showPooled
        ? ' the pooled row covers only what is shown.'
        : ' rows overlap, so no pooled total is shown.')
  );
  return printed;
}

function rowFor(label: string, s: Summary): string {
  const ci =
    s.ci === null ? '        -' : `${s.ci[0].toFixed(1)}..${s.ci[1].toFixed(1)}`;
  return [
    pad(label.slice(0, 33), 34),
    pad(cnt(s.settled), 8, true),
    pad(cnt(s.wins), 5, true),
    pad(cnt(s.losses), 5, true),
    pad(pct(s.hitRate), 6, true),
    pad(num(s.avgOdds), 7, true),
    pad(pct(s.avgFair), 6, true),
    pad(s.gap === null ? '   -' : `${s.gap > 0 ? '+' : ''}${s.gap.toFixed(1)}`, 5, true),
    pad(s.stake.toFixed(2), 7, true),
    pad(s.netPnl.toFixed(2), 8, true),
    pad(pct(s.roi), 7, true),
    pad(ci, 15, true),
    pad(pct(s.roiH1), 6, true),
    pad(pct(s.roiH2), 6, true),
  ].join(' ');
}

// ---------------------------------------------------------------------------
// Sample A: every priced market pick in the archive.
// ---------------------------------------------------------------------------

interface ArchiveSample extends Sample {
  type: string;
  oddsBand: string;
  conf: string;
  competition: string;
}

async function scanArchive(): Promise<{
  samples: ArchiveSample[];
  fixtures: number;
  firstDateIso: string;
  lastDateIso: string;
}> {
  const dates = (await listArchivedSlateDates()).sort();
  const samples: ArchiveSample[] = [];
  const seenFixtureIds = new Set<string>();
  let fixtures = 0;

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
      fixtures += 1;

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
        const sample = newSampleFrom(
          fixture.id,
          dateIso,
          market.odds,
          marketProbability(market),
          status
        );
        if (!sample) continue;
        samples.push({
          ...sample,
          type: market.marketType,
          oddsBand: bandFor(market.odds).label,
          conf: confFor(marketProbability(market)),
          competition: fixture.competition,
        });
      }
    }
  }
  return {
    samples,
    fixtures,
    firstDateIso: dates[0] ?? '',
    lastDateIso: dates[dates.length - 1] ?? '',
  };
}

const groupBy = <T extends Sample>(
  samples: T[],
  keyOf: (sample: T) => string
): Map<string, Sample[]> => {
  const groups = new Map<string, Sample[]>();
  for (const sample of samples) {
    const key = keyOf(sample);
    const list = groups.get(key) ?? [];
    list.push(sample);
    groups.set(key, list);
  }
  return groups;
};

function midpointOf(samples: Sample[]): string {
  const days = [...new Set(samples.map((s) => s.dateIso))].sort();
  return days[Math.floor((days.length - 1) / 2)] ?? '';
}

// ---------------------------------------------------------------------------
// Sample B: shadow-ledger legs with their framework parameters.
// ---------------------------------------------------------------------------

interface LedgerSample extends Sample {
  type: string;
  oddsBand: string;
  status: string;
  confidence: string;
  edgeBand: string;
  /** Percent beat/miss versus the closing quote: (closing ÷ placed) − 1. */
  clvPct: number | null;
}

async function scanLedgerLegs(fixtures: Map<string, Fixture>): Promise<LedgerSample[]> {
  const ledger = await readLedger();
  const samples: LedgerSample[] = [];
  const seen = new Set<string>();

  for (const ticket of ledger.tickets) {
    if (ticket.status !== 'Win' && ticket.status !== 'Lost') continue;
    for (const leg of ticket.legs) {
      const legKey = `${leg.fixtureId}:${leg.marketId}`;
      if (seen.has(legKey)) continue;
      seen.add(legKey);
      if (leg.marketType === 'Draw No Bet') continue;

      const fixture = fixtures.get(leg.fixtureId);
      if (!fixture) continue;
      const market: MarketOption = {
        id: leg.marketId,
        marketType: leg.marketType,
        label: leg.marketLabel,
        odds: leg.odds,
        impliedProbability: leg.impliedProbability,
        rationale: leg.rationale ?? '',
      };
      const status = evaluateMarketSettlement(fixture, market);
      if (!isDecidedSettlement(status)) continue;
      const sample = newSampleFrom(
        leg.fixtureId,
        ticket.dateIso,
        leg.odds,
        leg.fairProbability ?? leg.impliedProbability,
        status
      );
      if (!sample) continue;

      const fw = leg.framework;
      const edgePp =
        typeof fw?.edge === 'number' && Number.isFinite(fw.edge) ? fw.edge * 100 : null;
      samples.push({
        ...sample,
        type: leg.marketType,
        oddsBand: bandFor(leg.odds).label,
        status: fw?.status ?? 'NO FRAMEWORK',
        confidence: fw?.confidence ?? 'Unknown',
        edgeBand: edgePp === null ? 'no model edge' : edgeBandFor(edgePp),
        clvPct:
          typeof leg.closingOdds === 'number' && leg.closingOdds > 1
            ? Math.round((leg.closingOdds / leg.odds - 1) * 1000) / 10
            : null,
      });
    }
  }
  return samples;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/** Hand-picked policy filters over the legs the engine actually recorded. */
function sectionHFilters(samples: LedgerSample[], ledgerMid: string): void {
  const shortBands = new Set(['1.00-1.19', '1.20-1.49']);
  const midBands = new Set(['1.50-1.79', '1.80-2.19', '2.20-2.74', '2.75-3.99']);
  const filters: Array<[string, LedgerSample[]]> = [
    ['ALL decided legs', samples],
    ['framework QUALIFIED', samples.filter((s) => s.status === 'QUALIFIED')],
    ['model edge >= +5pp', samples.filter((s) => s.edgeBand === 'edge >= +5pp')],
    [
      'model edge >= +5pp, Goals only',
      samples.filter((s) => s.edgeBand === 'edge >= +5pp' && s.type === 'Goals'),
    ],
    [
      'model edge >= +5pp, odds 1.50-3.99',
      samples.filter((s) => s.edgeBand === 'edge >= +5pp' && midBands.has(s.oddsBand)),
    ],
    ['short prices (< 1.50)', samples.filter((s) => shortBands.has(s.oddsBand))],
    ['mid prices (1.50-3.99)', samples.filter((s) => midBands.has(s.oddsBand))],
    ['confidence High or Medium', samples.filter((s) => s.confidence === 'High' || s.confidence === 'Medium')],
    ['positive leg CLV (beat the close)', samples.filter((s) => s.clvPct !== null && s.clvPct > 0)],
    ['negative leg CLV (lost to the close)', samples.filter((s) => s.clvPct !== null && s.clvPct <= 0)],
  ];
  const groups = new Map<string, Sample[]>();
  for (const [label, list] of filters) groups.set(label, list);
  printCrossTab(
    'H. COMBINED POLICY FILTERS - what the engine recorded, filtered the way a rule would',
    groups,
    ledgerMid,
    MIN_LEDGER,
    filters.map(([label]) => label),
    false
  );
}

interface Verdict {
  label: string;
  s: Summary;
}

function classify(cell: string, s: Summary): Verdict | null {
  if (s.stake <= 0 || s.roi === null || s.roi <= 0) return null;
  const stable = s.roiH1 !== null && s.roiH2 !== null && s.roiH1 > 0 && s.roiH2 > 0;
  const confirmed = s.ci !== null && s.ci[0] > 0;
  if (confirmed && stable) return { label: `SWEET SPOT       ${cell}`, s };
  if (confirmed) return { label: `confirmed (H2 weak) ${cell}`, s };
  if (stable) return { label: `stable, CI crosses  ${cell}`, s };
  return null;
}

function verdictSection(
  title: string,
  cells: Array<[string, Sample[]]>,
  midpoint: string,
  minStaked: number
): Verdict[] {
  const verdicts: Verdict[] = [];
  for (const [cell, samples] of cells) {
    const s = summarize(samples, cell, midpoint, minStaked);
    if (s.ci === null) continue;
    const verdict = classify(cell, s);
    if (verdict) verdicts.push(verdict);
  }
  verdicts.sort((a, b) => (b.s.roi ?? 0) - (a.s.roi ?? 0));

  console.log('');
  console.log(title);
  if (verdicts.length === 0) {
    console.log('  no positive cell survived the confidence checks.');
    return verdicts;
  }
  for (const verdict of verdicts.slice(0, 25)) {
    const ci = verdict.s.ci ? `${verdict.s.ci[0].toFixed(1)}..${verdict.s.ci[1].toFixed(1)}` : '-';
    console.log(
      `  ${verdict.label.padEnd(52)} n=${cnt(verdict.s.stake).padStart(6)}  ` +
        `ROI ${pct(verdict.s.roi).padStart(7)}  CI ${ci.padStart(15)}  ` +
        `hit ${pct(verdict.s.hitRate)} vs fair ${pct(verdict.s.avgFair)}  ` +
        `H1 ${pct(verdict.s.roiH1)} / H2 ${pct(verdict.s.roiH2)}`
    );
  }
  if (verdicts.length > 25) {
    console.log(`  ... ${verdicts.length - 25} more positive cells omitted.`);
  }
  return verdicts;
}

function antiSpotSection(
  cells: Array<[string, Sample[]]>,
  midpoint: string,
  minStaked: number
): void {
  const negative: Array<{ cell: string; s: Summary }> = [];
  for (const [cell, samples] of cells) {
    const decided = samples.reduce((acc, s) => acc + s.wins + s.losses, 0);
    if (decided < minStaked) continue;
    const s = summarize(samples, cell, midpoint, minStaked);
    if (s.ci !== null && s.ci[1] < 0) negative.push({ cell, s });
  }
  negative.sort((a, b) => (a.s.roi ?? 0) - (b.s.roi ?? 0));
  console.log('');
  console.log('ANTI-SPOTS - cells whose 95% interval sits entirely below zero (avoid these)');
  if (negative.length === 0) {
    console.log('  none at this sample threshold.');
    return;
  }
  for (const row of negative.slice(0, 12)) {
    const ci = row.s.ci ? `${row.s.ci[0].toFixed(1)}..${row.s.ci[1].toFixed(1)}` : '-';
    console.log(
      `  ${row.cell.padEnd(52)} n=${cnt(row.s.stake).padStart(6)}  ` +
        `ROI ${pct(row.s.roi).padStart(7)}  CI ${ci.padStart(15)}  hit ${pct(row.s.hitRate)} vs fair ${pct(row.s.avgFair)}`
    );
  }
  if (negative.length > 12) {
    console.log(`  ... ${negative.length - 12} more significantly negative cells omitted.`);
  }
}

async function main(): Promise<void> {
  console.log('SWEET-SPOT SEARCH - every settled market pick and every recorded framework parameter');
  console.log(`min staked picks per cell : ${MIN_SETTLED} (ledger cells: ${MIN_LEDGER})`);
  console.log(
    'rules                     : strict prematch, fixture dedup, one quote per selection, DNB excluded, flat 1 unit'
  );

  const archive = await scanArchive();
  const midpoint = midpointOf(archive.samples);
  console.log(
    `archive                   : ${archive.firstDateIso} .. ${archive.lastDateIso}, ` +
      `${archive.fixtures} fixtures, ${archive.samples.length} settled market picks (split at ${midpoint})`
  );

  const typeOdds = groupBy(archive.samples, (s) => `${s.type} @ ${s.oddsBand}`);
  const typeConf = groupBy(archive.samples, (s) => `${s.type} / ${s.conf}`);
  const oddsConf = groupBy(archive.samples, (s) => `${s.oddsBand} / ${s.conf}`);
  const byCompetition = groupBy(archive.samples, (s) => s.competition);

  printCrossTab(
    `A. MARKET TYPE x PRICE BAND - cells with >= ${MIN_SETTLED} settled, ranked by ROI`,
    typeOdds,
    midpoint,
    MIN_SETTLED
  );
  printCrossTab(
    'B. MARKET TYPE x MODEL CONFIDENCE BAND',
    typeConf,
    midpoint,
    MIN_SETTLED,
    CONF_ORDER
  );
  printCrossTab('C. PRICE BAND x MODEL CONFIDENCE BAND', oddsConf, midpoint, MIN_SETTLED, [
    ...ODDS_BANDS.map((b) => b.label),
  ].flatMap((label) => CONF_ORDER.map((conf) => `${label} / ${conf}`)));

  const competitionEntries = [...byCompetition.entries()].filter(
    ([, samples]) => samples.reduce((acc, s) => acc + s.wins + s.losses, 0) >= MIN_SETTLED
  );
  const competitionRanked = competitionEntries
    .map(([label, samples]) => ({
      label,
      s: summarize(samples, `comp|${label}`, midpoint, MIN_SETTLED),
    }))
    .sort((a, b) => (b.s.roi ?? 0) - (a.s.roi ?? 0));
  console.log('');
  console.log(
    `D. COMPETITIONS - settled >= ${MIN_SETTLED}, best ${Math.min(10, competitionRanked.length)} first`
  );
  console.log(HEADER);
  console.log('-'.repeat(HEADER.length));
  for (const row of competitionRanked.slice(0, 10)) {
    console.log(rowFor(row.label, row.s));
  }
  if (competitionRanked.length > 10) {
    console.log('  ... worst 5 for contrast');
    for (const row of competitionRanked.slice(-5)) {
      console.log(rowFor(row.label, row.s));
    }
  }

  const archiveCells: Array<[string, Sample[]]> = [
    ...typeOdds.entries(),
    ...typeConf.entries(),
    ...oddsConf.entries(),
  ];
  verdictSection(
    'E. SWEET SPOTS - positive cells ranked by ROI (SWEET SPOT = CI above zero AND positive in both halves)',
    archiveCells,
    midpoint,
    MIN_SETTLED
  );
  antiSpotSection(archiveCells, midpoint, MIN_SETTLED);

  const fixtures = await loadBestArchivedFixtures();
  const ledgerSamples = await scanLedgerLegs(fixtures);
  console.log('');
  console.log(
    `F. SHADOW-LEDGER PARAMETERS - ${ledgerSamples.length} decided legs settled against the archive`
  );
  if (ledgerSamples.length > 0) {
    const ledgerMid = midpointOf(ledgerSamples);
    const statusOdds = groupBy(ledgerSamples, (s) => `${s.status} @ ${s.oddsBand}`);
    const confType = groupBy(ledgerSamples, (s) => `${s.confidence} / ${s.type}`);
    const edgeType = groupBy(ledgerSamples, (s) => `${s.edgeBand} / ${s.type}`);

    printCrossTab(
      'F1. FRAMEWORK STATUS x PRICE BAND (ledger legs)',
      statusOdds,
      ledgerMid,
      MIN_LEDGER,
      STATUS_ORDER.flatMap((status) => ODDS_BANDS.map((b) => `${status} @ ${b.label}`))
    );
    printCrossTab('F2. MODEL CONFIDENCE x MARKET TYPE (ledger legs)', confType, ledgerMid, MIN_LEDGER);
    printCrossTab('F3. MODEL EDGE x MARKET TYPE (ledger legs)', edgeType, ledgerMid, MIN_LEDGER, [
      ...EDGE_BANDS.map((b) => b.label),
      'no model edge',
    ].flatMap((band) => ['1X2', 'Double Chance', 'Goals', 'Draw No Bet', 'BTTS', 'Both Teams To Score'].map((t) => `${band} / ${t}`)));

    const ledgerCells: Array<[string, Sample[]]> = [
      ...statusOdds.entries(),
      ...confType.entries(),
      ...edgeType.entries(),
    ];
    verdictSection(
      'G. LEDGER SWEET SPOTS - recorded parameters whose legs beat the price',
      ledgerCells,
      ledgerMid,
      MIN_LEDGER
    );

    sectionHFilters(ledgerSamples, ledgerMid);
  }

  console.log('');
  console.log('CAVEATS');
  console.log(
    '  - every table is in-sample; searching many cells means some clear zero by chance. Re-validate any adopted cell walk-forward.'
  );
  console.log(
    '  - FAIR% is the stake-weighted de-vigged probability of the quotes taken; gap = realized hit% minus FAIR%. A positive gap means the book underpriced that cell.'
  );
  console.log(
    '  - the interval resamples whole fixtures, but cells still share fixtures with each other; treat cross-cell rankings as suggestive, not additive.'
  );
  console.log(
    '  - archive picks are the full ladder (what was bettable), ledger legs are what the engine actually recorded; they answer different questions.'
  );
  console.log(
    '  - leg CLV compares the placed price with the latest pre-kickoff quote; positive means the bet beat the closing price.'
  );
  console.log(
    '  - a positive ROI at flat stakes is an observed edge, not a proven one: confirm CLV stays positive on the same cell as it grows.'
  );
}

main().catch((error) => {
  console.error('sweet-spots failed', error);
  process.exitCode = 1;
});
