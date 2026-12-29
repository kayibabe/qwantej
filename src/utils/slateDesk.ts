import type { ConfidenceClass, FrameworkStatus } from '../framework/config.ts';
import type {
  Fixture,
  MarketOption,
  MarketType,
  PriceQuality,
  SettlementStatus,
} from '../types/fixtures.ts';
import type {
  MarketAnalyticsRow,
  PickAnalyticsRow,
} from '../types/analytics.ts';
import { evaluateMarketSettlement } from './accaMath.ts';
import {
  isHiddenGoalMarket,
  resolveMarketSelection,
} from './marketSelection.ts';
import {
  MARKET_FAIR_BAND_IDS,
  inMarketFairBands,
  marketFairBandFor,
  type MarketFairBandId,
} from './marketFairBands.ts';
import {
  MARKET_FILTERS,
  PROBABILITY_THRESHOLDS,
  parseOddsInput,
} from './slateFilters.ts';
import {
  ODDS_BAND_CHIPS,
  type OddsBandId,
  type ProbabilityBasis,
  type SlateFilterState,
} from './slateFilterState.ts';

/**
 * Derivation layer for the Matchday desk.
 *
 * The desk has three working pages over one frozen slate: Fixtures (register
 * and card board), Picks (scored picks, shortlist and strategy) and the
 * Ticket. They must describe the same snapshot with the same numbers, so every
 * count, row and family roll-up is built here once and rendered by the views.
 */

/**
 * Pages of the Matchday Slate. Three working pages over one frozen slate:
 * Fixtures (register + card board), Picks (scored picks, shortlist and
 * strategy views) and the Ticket. The dashboard summary folded into a strip
 * above the tabs; its settled record moved to Analytics.
 */
export type SlateDeskSection = 'fixtures' | 'picks' | 'ticket';

export interface SlateDeskTabItem {
  id: SlateDeskSection;
  label: string;
}

export const SLATE_DESK_SECTIONS: readonly SlateDeskTabItem[] = [
  { id: 'fixtures', label: 'Fixtures' },
  { id: 'picks', label: 'Picks' },
  { id: 'ticket', label: 'Ticket' },
];

/**
 * Reader-facing names for the five priced market families. The analytics API
 * groups settled picks by `MarketType`, so this is the one mapping shared by
 * the chips, the family table and the ledger copy.
 */
export const MARKET_FAMILY_ORDER: readonly MarketType[] = [
  'BTTS',
  'Goals',
  'Double Chance',
  '1X2',
  'Draw No Bet',
];

const MARKET_FAMILY_LABELS: Record<MarketType, string> = {
  '1X2': 'Match Result',
  'Double Chance': 'Double Chance',
  Goals: 'Goals',
  BTTS: 'Both Teams to Score',
  'Draw No Bet': 'Draw No Bet',
};

export function marketFamilyLabel(type: MarketType): string {
  return MARKET_FAMILY_LABELS[type] ?? type;
}

/** One scored selection: a priced market carrying a positive model edge. */
export interface ScoredPickRow {
  /** `${fixtureId}:${marketId}` */
  key: string;
  fixtureId: string;
  fixture: Fixture;
  market: MarketOption;
  marketType: MarketType;
  family: string;
  selectionKey: string;
  selectionLabel: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  /** `2–1` once a score is known, otherwise null. */
  score: string | null;
  /** Short fixture state: Scheduled / Live 63' / Full time / Void. */
  state: string;
  result: SettlementStatus;
  frameworkStatus: FrameworkStatus;
  /** The framework admitted this selection at the decision point. */
  qualified: boolean;
  confidence: ConfidenceClass;
  /** Raw model probability in percent. */
  modelProbability: number | null;
  /** Platt-calibrated model probability in percent, when a fit was available. */
  calibratedProbability?: number | null;
  /** Probability the value gates actually used, in percent. */
  usedProbability?: number | null;
  /** De-vigged book probability in percent. */
  bookProbability: number | null;
  /** Raw model minus book, in percentage points. */
  edgePts: number | null;
  /** Used/blended probability minus book, in percentage points. */
  edgeUsedPts?: number | null;
  odds: number;
  /** Bookmaker that published the captured price, when known. */
  bookmaker?: string | null;
  /** ISO timestamp for the archived price block. */
  pricedAt?: string | null;
  /** Whether the captured price was taken before or after kickoff. */
  priceQuality?: PriceQuality | null;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function scoreLabel(fixture: Fixture): string | null {
  const home = fixture.score?.home;
  const away = fixture.score?.away;
  if (typeof home !== 'number' || typeof away !== 'number') return null;
  return `${home}–${away}`;
}

export function fixtureStateLabel(fixture: Fixture): string {
  if (fixture.status === 'Void') return 'Void';
  if (fixture.status === 'Live') {
    return fixture.elapsed ? `Live ${fixture.elapsed}'` : 'Live';
  }
  if (fixture.status === 'Finished') {
    return fixture.awaitingResult ? 'Full time · awaiting score' : 'Full time';
  }
  if (fixture.awaitingResult) return 'Kickoff passed';
  return 'Scheduled';
}

/** The desk's own preference order: admitted picks first, then edge, then kickoff. */
export function compareScoredPicks(a: ScoredPickRow, b: ScoredPickRow): number {
  // "Authoritative" means the framework admitted it. A held outlier can
  // carry the largest raw edge, so qualification outranks the number.
  if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
  const edgeDiff = (b.edgePts ?? 0) - (a.edgePts ?? 0);
  if (edgeDiff !== 0) return edgeDiff;
  return (
    (a.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) -
    (b.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER)
  );
}

/** A copy of `rows` in the desk's preference order. */
export function rankScoredPicks(rows: ScoredPickRow[]): ScoredPickRow[] {
  return [...rows].sort(compareScoredPicks);
}

/**
 * Every priced selection with a model edge, strongest first.
 *
 * Negative edges are kept: the Picks page shows the other side of a line on
 * request ("All assessed"), and hiding it at build time would make that
 * impossible. Default views filter to a positive edge.
 *
 * Reads `allMarkets` when the slate shipped it so goal lines and cover
 * outcomes beyond the five headline cards are scored too. Half-time ladders
 * carry no framework decision and are naturally skipped, as are the hidden
 * quarter/integer goal lines.
 */
export function buildScoredPickRows(fixtures: Fixture[]): ScoredPickRow[] {
  const rows: ScoredPickRow[] = [];
  for (const fixture of fixtures) {
    const markets = fixture.allMarkets ?? fixture.markets;
    for (const market of markets) {
      // Quarter and integer goal lines are archived and settled, but they are
      // not listed on the desk (see isListedGoalLine).
      if (isHiddenGoalMarket(market, fixture)) continue;
      const framework = market.framework;
      if (!framework) continue;
      const edge = framework.edge;
      if (typeof edge !== 'number' || !Number.isFinite(edge)) {
        continue;
      }

      const selection = resolveMarketSelection(market, fixture);
      const modelProbability =
        typeof framework.pModel === 'number'
          ? round1(framework.pModel * 100)
          : null;
      const calibratedProbability =
        typeof framework.pModelCalibrated === 'number'
          ? round1(framework.pModelCalibrated * 100)
          : null;
      const usedProbability =
        typeof framework.pUsed === 'number'
          ? round1(framework.pUsed * 100)
          : modelProbability;
      const bookProbability =
        typeof framework.pFair === 'number'
          ? round1(framework.pFair * 100)
          : typeof market.fairProbability === 'number'
            ? market.fairProbability
            : null;
      const edgeUsedRaw =
        typeof framework.value?.edgeUsed === 'number'
          ? framework.value.edgeUsed
          : typeof framework.pUsed === 'number' && typeof framework.pFair === 'number'
            ? framework.pUsed - framework.pFair
            : edge;

      rows.push({
        key: `${fixture.id}:${market.id}`,
        fixtureId: fixture.id,
        fixture,
        market,
        marketType: market.marketType,
        family: marketFamilyLabel(market.marketType),
        selectionKey: selection.key,
        selectionLabel: selection.label,
        kickoffTime: fixture.kickoffTime,
        kickoffTimestamp:
          typeof fixture.kickoffTimestamp === 'number'
            ? fixture.kickoffTimestamp
            : null,
        score: scoreLabel(fixture),
        state: fixtureStateLabel(fixture),
        result: evaluateMarketSettlement(fixture, market),
        frameworkStatus: framework.status,
        qualified: framework.status === 'QUALIFIED',
        confidence: framework.confidence,
        modelProbability,
        calibratedProbability,
        usedProbability,
        bookProbability,
        edgePts: round1(edge * 100),
        edgeUsedPts: round1(edgeUsedRaw * 100),
        odds: market.odds,
        bookmaker:
          market.bookmaker ??
          fixture.bookmakerName ??
          framework.executionBook ??
          framework.benchmarkBook ??
          null,
        pricedAt: fixture.pricedAt ?? null,
        priceQuality: fixture.priceQuality ?? null,
      });
    }
  }

  return rows.sort(compareScoredPicks);
}

/**
 * The probability estimates a floor reads for one pick, in basis order.
 *
 * Missing values are skipped rather than treated as zero: a pick with no
 * model figure should still be judgeable on the book, and vice versa.
 */
export function rowProbabilityValues(
  row: ScoredPickRow,
  basis: ProbabilityBasis
): number[] {
  const values: number[] = [];
  if (basis !== 'model' && row.bookProbability !== null) {
    values.push(row.bookProbability);
  }
  if (basis !== 'book' && row.modelProbability !== null) {
    values.push(row.modelProbability);
  }
  return values;
}

/**
 * Whether a pick clears a win-probability floor.
 *
 * `both` is the strict reading: every estimate the pick carries must clear
 * the floor, so a generous model number cannot mask a skeptical book.
 */
export function passesProbabilityFloor(
  row: ScoredPickRow,
  floor: number,
  basis: ProbabilityBasis
): boolean {
  if (floor <= 0) return true;
  const values = rowProbabilityValues(row, basis);
  return values.length > 0 && values.every((value) => value >= floor);
}

/**
 * Narrows scored picks by the shared slate filter state.
 *
 * The same state drives the card board, so a floor or market chip set on
 * Picks travels with the user instead of living in a second, competing store.
 * Search and the edge floor stay in the view: they are not slate filters.
 */
export function filterScoredPicks(
  rows: ScoredPickRow[],
  filters: SlateFilterState
): ScoredPickRow[] {
  const selected = new Set(filters.marketSelections);
  const minOdds = parseOddsInput(filters.minOddsInput);
  const maxOdds = parseOddsInput(filters.maxOddsInput);
  return rows.filter(
    (row) =>
      (filters.marketType === 'all' || row.marketType === filters.marketType) &&
      (selected.size === 0 || selected.has(row.selectionKey)) &&
      (filters.marketFairBands.length === 0 ||
        row.marketType !== 'Goals' ||
        inMarketFairBands(row.bookProbability, filters.marketFairBands)) &&
      passesProbabilityFloor(
        row,
        filters.minProbability,
        filters.probabilityBasis
      ) &&
      (minOdds <= 0 || row.odds >= minOdds) &&
      (maxOdds <= 0 || row.odds <= maxOdds)
  );
}

export interface ScoredPickFacets {
  /** For each offered floor: picks clearing it with the floor itself relaxed. */
  probabilities: Record<number, number>;
  /** For each market chip: picks remaining with the chips themselves relaxed. */
  selections: Record<string, number>;
  /** Picks remaining with every market chip relaxed (the "All" chip). */
  selectionsTotal: number;
  /** For each fair band: Goals picks in it with the band filter relaxed. */
  fairBands: Record<MarketFairBandId, number>;
  /** Goals picks with the fair band filter relaxed (the "Any" band chip). */
  fairBandsTotal: number;
  /** For each odds band chip: picks remaining if that minimum were applied. */
  oddsBands: Record<OddsBandId, number>;
}

/**
 * Facet counts for the Picks filter bar.
 *
 * Each dimension is counted with its own filter relaxed, so a chip answers
 * "how many picks would I see if I clicked this?", not "how many survive the
 * filter I already clicked". Every other active filter still narrows the
 * count.
 */
export function scoredPickFacets(
  rows: ScoredPickRow[],
  filters: SlateFilterState
): ScoredPickFacets {
  const selected = new Set(filters.marketSelections);
  const minOdds = parseOddsInput(filters.minOddsInput);
  const maxOdds = parseOddsInput(filters.maxOddsInput);

  const passes = (
    row: ScoredPickRow,
    skip: 'probability' | 'selection' | 'fairBands' | 'odds'
  ): boolean => {
    if (filters.marketType !== 'all' && row.marketType !== filters.marketType) {
      return false;
    }
    if (
      skip !== 'selection' &&
      selected.size > 0 &&
      !selected.has(row.selectionKey)
    ) {
      return false;
    }
    if (
      skip !== 'fairBands' &&
      filters.marketFairBands.length > 0 &&
      row.marketType === 'Goals' &&
      !inMarketFairBands(row.bookProbability, filters.marketFairBands)
    ) {
      return false;
    }
    if (
      skip !== 'probability' &&
      !passesProbabilityFloor(
        row,
        filters.minProbability,
        filters.probabilityBasis
      )
    ) {
      return false;
    }
    if (
      skip !== 'odds' &&
      ((minOdds > 0 && row.odds < minOdds) ||
        (maxOdds > 0 && row.odds > maxOdds))
    ) {
      return false;
    }
    return true;
  };

  const probabilities: Record<number, number> = {};
  for (const threshold of PROBABILITY_THRESHOLDS) {
    probabilities[threshold] = rows.filter(
      (row) =>
        passes(row, 'probability') &&
        passesProbabilityFloor(row, threshold, filters.probabilityBasis)
    ).length;
  }

  const selections: Record<string, number> = {};
  for (const selection of MARKET_FILTERS) selections[selection.key] = 0;
  let selectionsTotal = 0;
  for (const row of rows) {
    if (!passes(row, 'selection')) continue;
    selectionsTotal += 1;
    if (row.selectionKey in selections) selections[row.selectionKey] += 1;
  }

  const fairBands = Object.fromEntries(
    MARKET_FAIR_BAND_IDS.map((id) => [id, 0])
  ) as Record<MarketFairBandId, number>;
  let fairBandsTotal = 0;
  for (const row of rows) {
    if (row.marketType !== 'Goals' || !passes(row, 'fairBands')) continue;
    fairBandsTotal += 1;
    const band = marketFairBandFor(row.bookProbability);
    if (band) fairBands[band] += 1;
  }

  const oddsBands = Object.fromEntries(
    ODDS_BAND_CHIPS.map((band) => [band.id, 0])
  ) as Record<OddsBandId, number>;
  for (const band of ODDS_BAND_CHIPS) {
    const threshold =
      band.id === 'all' ? 0 : Number.parseInt(band.id, 10) / 100;
    oddsBands[band.id] = rows.filter(
      (row) =>
        passes(row, 'odds') &&
        row.odds >= threshold &&
        (maxOdds <= 0 || row.odds <= maxOdds)
    ).length;
  }

  return {
    probabilities,
    selections,
    selectionsTotal,
    fairBands,
    fairBandsTotal,
    oddsBands,
  };
}

/** Strongest scored pick per fixture, for the register's model-pick column. */
export function bestPickByFixture(
  rows: ScoredPickRow[]
): Map<string, ScoredPickRow> {
  const best = new Map<string, ScoredPickRow>();
  // Rows arrive strongest first, so the first pick seen for a fixture wins.
  for (const row of rows) {
    if (!best.has(row.fixtureId)) best.set(row.fixtureId, row);
  }
  return best;
}

export interface SlateOverview {
  total: number;
  leagues: number;
  finished: number;
  live: number;
  scheduled: number;
  voided: number;
}

export function slateOverview(fixtures: Fixture[]): SlateOverview {
  const leagues = new Set<string>();
  let finished = 0;
  let live = 0;
  let scheduled = 0;
  let voided = 0;

  for (const fixture of fixtures) {
    leagues.add(fixture.competition);
    if (fixture.status === 'Finished') finished += 1;
    else if (fixture.status === 'Live') live += 1;
    else if (fixture.status === 'Void') voided += 1;
    else scheduled += 1;
  }

  return {
    total: fixtures.length,
    leagues: leagues.size,
    finished,
    live,
    scheduled,
    voided,
  };
}

export interface CompetitionCount {
  name: string;
  count: number;
}

/** Every competition on the slate, busiest first, for one shared chip row. */
export function competitionCounts(
  fixtures: readonly Fixture[]
): CompetitionCount[] {
  const counts = new Map<string, number>();
  for (const fixture of fixtures) {
    counts.set(fixture.competition, (counts.get(fixture.competition) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));
}

export function countQualifiedPicks(rows: ScoredPickRow[]): number {
  return rows.filter((row) => row.qualified).length;
}

/** One market family's settled record, rebuilt from the analytics rows. */
export interface FamilyRecord {
  marketType: MarketType;
  label: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  netPnl: number;
  hitRate: number | null;
  roi: number | null;
  /** Decided-pick-weighted average implied probability of the prices taken. */
  avgProbability: number | null;
  /** Stake-weighted average decimal odds of the prices taken. */
  avgOdds: number | null;
  /** Hit rate needed to break even at the average odds taken. */
  breakEvenHitRate: number | null;
  /**
   * Hit rate minus avgProbability, in percentage points. Negative means the
   * family won less often than its prices implied (overconfident selection);
   * positive means it beat the implied probability.
   */
  calibrationGapPts: number | null;
}

/**
 * Groups the analytics API's per-type rows into one record per family.
 *
 * The API already publishes hit rate and ROI per row; they are recomputed from
 * the summed counts so a family split across several rows still adds up.
 */
export function summariseFamilyRecords(
  rows: MarketAnalyticsRow[]
): FamilyRecord[] {
  const byType = new Map<MarketType, FamilyRecord>();
  // Each row's avgProbability is already price-weighted inside the row, so the
  // family roll-up weights it again by the decided picks behind it.
  const probabilitySum = new Map<MarketType, number>();
  const probabilityWeight = new Map<MarketType, number>();
  const oddsSum = new Map<MarketType, number>();
  const oddsWeight = new Map<MarketType, number>();
  for (const row of rows) {
    const current =
      byType.get(row.marketType) ??
      ({
        marketType: row.marketType,
        label: marketFamilyLabel(row.marketType),
        settled: 0,
        wins: 0,
        losses: 0,
        voids: 0,
        stake: 0,
        netPnl: 0,
        hitRate: null,
        roi: null,
        avgProbability: null,
        avgOdds: null,
        breakEvenHitRate: null,
        calibrationGapPts: null,
      } satisfies FamilyRecord);

    current.settled += row.settled;
    current.wins += row.wins;
    current.losses += row.losses;
    current.voids += row.voids;
    current.stake += row.stake;
    current.netPnl += row.netPnl;
    byType.set(row.marketType, current);

    const decided = row.wins + row.losses;
    if (row.avgProbability !== null && decided > 0) {
      probabilitySum.set(
        row.marketType,
        (probabilitySum.get(row.marketType) ?? 0) + row.avgProbability * decided
      );
      probabilityWeight.set(
        row.marketType,
        (probabilityWeight.get(row.marketType) ?? 0) + decided
      );
    }
    // Server avgOdds is weighted by staked units inside each row; weight by
    // the same stake so a five-pick row cannot outweigh a large family sample.
    if (row.avgOdds !== null && row.stake > 0) {
      oddsSum.set(
        row.marketType,
        (oddsSum.get(row.marketType) ?? 0) + row.avgOdds * row.stake
      );
      oddsWeight.set(
        row.marketType,
        (oddsWeight.get(row.marketType) ?? 0) + row.stake
      );
    }
  }

  return [...byType.values()]
    .map((record) => {
      const decided = record.wins + record.losses;
      const hitRate =
        decided > 0 ? round1((record.wins / decided) * 100) : null;
      const weight = probabilityWeight.get(record.marketType) ?? 0;
      const avgProbability =
        weight > 0
          ? round1((probabilitySum.get(record.marketType) ?? 0) / weight)
          : null;
      const oddsWeightTotal = oddsWeight.get(record.marketType) ?? 0;
      const avgOdds =
        oddsWeightTotal > 0
          ? Math.round(((oddsSum.get(record.marketType) ?? 0) / oddsWeightTotal) * 100) / 100
          : null;
      return {
        ...record,
        stake: Math.round(record.stake * 100) / 100,
        netPnl: Math.round(record.netPnl * 100) / 100,
        hitRate,
        roi:
          record.stake > 0
            ? round1((record.netPnl / record.stake) * 100)
            : null,
        avgProbability,
        avgOdds,
        breakEvenHitRate:
          avgOdds !== null && avgOdds > 1 ? round1(100 / avgOdds) : null,
        calibrationGapPts:
          hitRate !== null && avgProbability !== null
            ? round1(hitRate - avgProbability)
            : null,
      };
    })
    .sort(
      (a, b) =>
        MARKET_FAMILY_ORDER.indexOf(a.marketType) -
        MARKET_FAMILY_ORDER.indexOf(b.marketType)
    );
}

export interface ModelRecord {
  settled: number;
  wins: number;
  losses: number;
  stake: number;
  netPnl: number;
  hitRate: number | null;
  roi: number | null;
  /** Best family by ROI with a meaningful sample, or null. */
  bestFamily: FamilyRecord | null;
}

/**
 * One aggregate line across every family.
 *
 * `minSettledForBest` keeps a five-pick family from being crowned "best" on a
 * single lucky winner; below the floor the family is still listed, just not
 * promoted.
 */
export function aggregateModelRecord(
  records: FamilyRecord[],
  minSettledForBest = 30
): ModelRecord {
  let settled = 0;
  let wins = 0;
  let losses = 0;
  let stake = 0;
  let netPnl = 0;

  for (const record of records) {
    settled += record.settled;
    wins += record.wins;
    losses += record.losses;
    stake += record.stake;
    netPnl += record.netPnl;
  }

  const decided = wins + losses;
  const eligible = records.filter(
    (record) =>
      record.roi !== null && record.settled >= minSettledForBest
  );
  const bestFamily =
    eligible.length > 0
      ? eligible.reduce((best, record) =>
          (record.roi ?? 0) > (best.roi ?? 0) ? record : best
        )
      : null;

  return {
    settled,
    wins,
    losses,
    stake: Math.round(stake * 100) / 100,
    netPnl: Math.round(netPnl * 100) / 100,
    hitRate: decided > 0 ? round1((wins / decided) * 100) : null,
    roi: stake > 0 ? round1((netPnl / stake) * 100) : null,
    bestFamily,
  };
}

/** Flat-stake settled record rolled up from one or more analytics rows. */
export interface PickRecordSummary {
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  stake: number;
  netPnl: number;
  hitRate: number | null;
  roi: number | null;
  avgOdds: number | null;
  avgProbability: number | null;
  breakEvenHitRate: number | null;
}

/**
 * Adds up analytics rows (for example the three featured-pick cards) into one
 * record that also carries the context needed to read it honestly: average
 * odds taken and the break-even hit rate those odds imply.
 */
export function summarisePickRecord(
  rows: PickAnalyticsRow[]
): PickRecordSummary {
  let settled = 0;
  let wins = 0;
  let losses = 0;
  let voids = 0;
  let stake = 0;
  let netPnl = 0;
  let oddsSum = 0;
  let oddsWeight = 0;
  let probabilitySum = 0;
  let probabilityWeight = 0;

  for (const row of rows) {
    settled += row.settled;
    wins += row.wins;
    losses += row.losses;
    voids += row.voids;
    stake += row.stake;
    netPnl += row.netPnl;

    if (row.avgOdds !== null && row.stake > 0) {
      oddsSum += row.avgOdds * row.stake;
      oddsWeight += row.stake;
    }
    const decided = row.wins + row.losses;
    if (row.avgProbability !== null && decided > 0) {
      probabilitySum += row.avgProbability * decided;
      probabilityWeight += decided;
    }
  }

  const decided = wins + losses;
  const roundedStake = Math.round(stake * 100) / 100;
  const roundedNetPnl = Math.round(netPnl * 100) / 100;
  const avgOdds =
    oddsWeight > 0
      ? Math.round((oddsSum / oddsWeight) * 100) / 100
      : null;

  return {
    settled,
    wins,
    losses,
    voids,
    stake: roundedStake,
    netPnl: roundedNetPnl,
    hitRate: decided > 0 ? round1((wins / decided) * 100) : null,
    roi:
      roundedStake > 0 ? round1((roundedNetPnl / roundedStake) * 100) : null,
    avgOdds,
    avgProbability:
      probabilityWeight > 0
        ? round1(probabilitySum / probabilityWeight)
        : null,
    breakEvenHitRate:
      avgOdds !== null && avgOdds > 1 ? round1(100 / avgOdds) : null,
  };
}

/** `2026-12-20` as `20 Dec`, for compact date-range copy. */
export function shortIsoDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
  });
}

/** `2026-12-20` as `Sun 20 Dec`. */
export function weekdayIsoDate(iso: string): string {
  const parsed = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
  });
}
