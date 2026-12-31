import type { Fixture } from '../../src/types/fixtures.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  marketSettlementMetrics,
} from '../../src/utils/accaMath.ts';
import { dnbPriceKind } from '../../src/utils/dnbPricing.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { isPriced } from '../../src/utils/pickResolver.ts';
import { isStrictPrematchPrice } from '../../src/utils/priceQuality.ts';
import { marketProbability } from '../../src/utils/probability.ts';
import { listArchivedSlateDates, readArchivedSlate } from './slateArchive.ts';

/**
 * Parameter sweep over the same archived individual-market picks that back the
 * Analytics -> Markets table. Each sample is one settled selection at one
 * archived price, so slicing by date, odds band, selection, probability floor or
 * prematch quality recomputes hit rate, P&L and ROI from the qualifying picks.
 */
export interface MarketSweepSample {
  date: string;
  fixtureId: string;
  key: string;
  label: string;
  marketType: string;
  odds: number;
  /** Margin-adjusted probability (percent), or null when unavailable. */
  probability: number | null;
  prematch: boolean;
  stake: number;
  returned: number;
  wins: number;
  losses: number;
}

export interface OddsBand {
  label: string;
  /** Inclusive lower bound. */
  min: number;
  /** Exclusive upper bound; null means open-ended. */
  max: number | null;
}

export type PrematchMode = 'all' | 'prematch';

export interface MarketSweepStats {
  picks: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  stake: number;
  returns: number;
  pnl: number;
  roi: number | null;
}

export interface MarketSweepRow extends MarketSweepStats {
  key: string;
  label: string;
  marketType: string;
  oddsBand: string;
  prematchMode: PrematchMode;
  probabilityFloor: number;
  /** Stats before `splitDate`; null when no split was requested. */
  before: MarketSweepStats | null;
  /** Stats on or after `splitDate`; null when no split was requested. */
  after: MarketSweepStats | null;
  /** Positive ROI in both halves of the split. */
  stable: boolean;
}

export interface MarketSweepOptions {
  oddsBands: OddsBand[];
  selections?: string[] | null;
  marketTypes?: string[] | null;
  prematchModes?: PrematchMode[] | null;
  probabilityFloors?: number[] | null;
  minPicks?: number;
  splitDate?: string | null;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Parse `--odds-bands=1.2-1.5,1.5-2.0,2.0+`; lower inclusive, upper exclusive. */
export function parseOddsBands(spec: string): OddsBand[] {
  const tokens = spec
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error('At least one odds band is required.');
  }
  const bands: OddsBand[] = [];
  for (const token of tokens) {
    const open = /^(\d+(?:\.\d+)?)\s*\+$/.exec(token);
    if (open) {
      const min = Number(open[1]);
      if (!(min > 0)) throw new Error(`Invalid odds band: ${token}`);
      bands.push({ label: token, min, max: null });
      continue;
    }
    const range = /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/.exec(token);
    if (!range) {
      throw new Error(
        `Invalid odds band "${token}". Use min-max or min+ (for example 1.2-1.5,2.0+).`
      );
    }
    const min = Number(range[1]);
    const max = Number(range[2]);
    if (!(min > 0) || !(max > min)) {
      throw new Error(`Invalid odds band: ${token}`);
    }
    bands.push({ label: token, min, max });
  }
  return bands;
}

function isSampleFixture(fixture: Fixture): boolean {
  return (
    fixture.status === 'Finished' &&
    fixture.score?.home !== null &&
    fixture.score?.home !== undefined &&
    fixture.score?.away !== null &&
    fixture.score?.away !== undefined &&
    fixture.markets.some(isPriced)
  );
}

/**
 * Read archived matchdays in `[fromDate, toDate]` with the same fixture
 * deduplication and Draw No Bet pre-fix exclusion as computePickAnalytics.
 */
export async function collectMarketSweepSamples(
  options: { fromDate?: string | null; toDate?: string | null } = {}
): Promise<MarketSweepSample[]> {
  const fromDate = options.fromDate ?? null;
  const toDate = options.toDate ?? null;
  if (fromDate && toDate && fromDate > toDate) {
    throw new Error(`Date range is reversed: ${fromDate} is after ${toDate}.`);
  }

  const dates = (await listArchivedSlateDates()).filter(
    (date) =>
      (!fromDate || date >= fromDate) && (!toDate || date <= toDate)
  );
  const seenFixtures = new Set<string>();
  const samples: MarketSweepSample[] = [];

  for (const date of dates) {
    const slate = await readArchivedSlate(date);
    if (!slate) continue;
    for (const fixture of slate.fixtures) {
      if (!isSampleFixture(fixture)) continue;
      if (seenFixtures.has(fixture.id)) continue;
      seenFixtures.add(fixture.id);

      for (const market of fixture.allMarkets ?? fixture.markets) {
        if (!isPriced(market)) continue;
        // Pre-2026-12-12 Draw No Bet rows are First Half Winner prices.
        if (
          market.marketType === 'Draw No Bet' &&
          dnbPriceKind(date) === 'fh-winner'
        ) {
          continue;
        }
        const status = evaluateMarketSettlement(fixture, market);
        if (!isDecidedSettlement(status)) continue;
        const resolved = resolveMarketSelection(market, fixture);
        const metrics = marketSettlementMetrics(status, market.odds, 1);
        if (metrics.settled === 0) continue;
        const probability = marketProbability(market);
        samples.push({
          date,
          fixtureId: fixture.id,
          key: resolved.key,
          label: resolved.label,
          marketType: resolved.marketType,
          odds: market.odds,
          probability: Number.isFinite(probability) ? probability : null,
          prematch: isStrictPrematchPrice(fixture),
          stake: metrics.stake,
          returned: metrics.returns,
          wins: metrics.wins,
          losses: metrics.losses,
        });
      }
    }
  }

  return samples;
}

function summarizeStats(list: MarketSweepSample[]): MarketSweepStats {
  let wins = 0;
  let losses = 0;
  let stake = 0;
  let returns = 0;
  let oddsSum = 0;
  for (const sample of list) {
    if (sample.stake <= 0) continue;
    wins += sample.wins;
    losses += sample.losses;
    stake += sample.stake;
    returns += sample.returned;
    oddsSum += sample.odds * sample.stake;
  }
  const decided = wins + losses;
  const pnl = returns - stake;
  return {
    picks: list.length,
    wins: round1(wins),
    losses: round1(losses),
    hitRate: decided > 0 ? round1((wins / decided) * 100) : null,
    avgOdds: stake > 0 ? round2(oddsSum / stake) : null,
    stake: round2(stake),
    returns: round2(returns),
    pnl: round2(pnl),
    roi: stake > 0 ? round1((pnl / stake) * 100) : null,
  };
}

const sortValue = (row: MarketSweepRow): number =>
  row.roi === null ? Number.NEGATIVE_INFINITY : row.roi;

/** Evaluate every selection x odds band x prematch mode x probability floor. */
export function runMarketSweep(
  samples: MarketSweepSample[],
  options: MarketSweepOptions
): MarketSweepRow[] {
  const selections = options.selections?.length
    ? new Set(options.selections.map((key) => key.trim().toUpperCase()))
    : null;
  const marketTypes = options.marketTypes?.length
    ? new Set(options.marketTypes.map((type) => type.trim().toLowerCase()))
    : null;
  const prematchModes: PrematchMode[] = options.prematchModes?.length
    ? options.prematchModes
    : ['all'];
  const probabilityFloors = options.probabilityFloors?.length
    ? options.probabilityFloors
    : [0];
  const minPicks = Math.max(0, options.minPicks ?? 0);
  const splitDate = options.splitDate ?? null;

  const filtered = samples.filter(
    (sample) =>
      (!selections || selections.has(sample.key.toUpperCase())) &&
      (!marketTypes || marketTypes.has(sample.marketType.toLowerCase()))
  );

  const bySelection = new Map<string, MarketSweepSample[]>();
  for (const sample of filtered) {
    const list = bySelection.get(sample.key) ?? [];
    list.push(sample);
    bySelection.set(sample.key, list);
  }

  const rows: MarketSweepRow[] = [];
  for (const selectionSamples of bySelection.values()) {
    const { key, label, marketType } = selectionSamples[0];
    for (const band of options.oddsBands) {
      const inBand = selectionSamples.filter(
        (sample) =>
          sample.odds >= band.min &&
          (band.max === null || sample.odds < band.max)
      );
      if (inBand.length === 0) continue;
      for (const prematchMode of prematchModes) {
        const byQuality =
          prematchMode === 'prematch'
            ? inBand.filter((sample) => sample.prematch)
            : inBand;
        if (byQuality.length === 0) continue;
        for (const probabilityFloor of probabilityFloors) {
          const list =
            probabilityFloor > 0
              ? byQuality.filter(
                  (sample) =>
                    sample.probability !== null &&
                    sample.probability >= probabilityFloor
                )
              : byQuality;
          if (list.length < minPicks) continue;

          const overall = summarizeStats(list);
          const before = splitDate
            ? summarizeStats(list.filter((sample) => sample.date < splitDate))
            : null;
          const after = splitDate
            ? summarizeStats(list.filter((sample) => sample.date >= splitDate))
            : null;
          const stable =
            before !== null &&
            after !== null &&
            before.picks > 0 &&
            after.picks > 0 &&
            (before.roi ?? -Infinity) > 0 &&
            (after.roi ?? -Infinity) > 0;

          rows.push({
            key,
            label,
            marketType,
            oddsBand: band.label,
            prematchMode,
            probabilityFloor,
            ...overall,
            before,
            after,
            stable,
          });
        }
      }
    }
  }

  return rows.sort(
    (a, b) =>
      sortValue(b) - sortValue(a) ||
      b.picks - a.picks ||
      a.label.localeCompare(b.label) ||
      a.oddsBand.localeCompare(b.oddsBand) ||
      a.prematchMode.localeCompare(b.prematchMode) ||
      a.probabilityFloor - b.probabilityFloor
  );
}
