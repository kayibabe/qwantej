import type { ScoredPickRow } from './slateDesk.ts';
import {
  isHalfGoalSelectionKey,
  isHiddenGoalMarket,
} from './marketSelection.ts';
import {
  MARKET_FAIR_BANDS,
  type MarketFairBandId,
} from './marketFairBands.ts';
import { ticketPolicyFor } from './marketPolicy.ts';
import { isPreMatchFixture } from './priceQuality.ts';

/**
 * Analysis-derived Goals strategy tickets.
 *
 * The three rules below are the surviving buckets from the settled Goals
 * review: high Market-fair percentages combined with a model edge over the
 * de-vigged price. `Market fair %` is the stored one-decimal fair probability
 * (framework `pFair * 100`, falling back to the market fair percentage) and
 * `Edge` is `pModel - pFair` in percentage points.
 *
 * These are research qualification rules, not ticket-policy overrides. A
 * qualifying selection can still be barred by the current market policy; the
 * UI must keep it visible for research while refusing to add it to a ticket.
 */

export type AnalysisStrategyId =
  | 'market-fair-80-89-edge-5'
  | 'market-fair-80-89-edge-8'
  | 'market-fair-70-79-edge-8';

export interface AnalysisStrategyDefinition {
  id: AnalysisStrategyId;
  /** Short role label above the rule. */
  roleLabel: string;
  /** Exact analysis rule, shown as the strategy title. */
  title: string;
  /** Which Market fair % band the Goals selection must sit in. */
  fairBandId: MarketFairBandId;
  /** Minimum edge in percentage points (`pModel - pFair`). */
  minEdgePts: number;
  description: string;
}

export const ANALYSIS_STRATEGIES: readonly AnalysisStrategyDefinition[] = [
  {
    id: 'market-fair-80-89-edge-5',
    roleLabel: 'Primary / default',
    title: 'Market fair 80\u201389.9% + Edge \u2265 5 pts',
    fairBandId: '80-89.9',
    minEdgePts: 5,
    description:
      'Default Goals bucket: high Market fair percentage with at least +5 points of model edge.',
  },
  {
    id: 'market-fair-80-89-edge-8',
    roleLabel: 'Strict / narrow',
    title: 'Market fair 80\u201389.9% + Edge \u2265 8 pts',
    fairBandId: '80-89.9',
    minEdgePts: 8,
    description:
      'Narrower high-fair bucket: the same 80\u201389.9% band with a stricter +8 point edge floor.',
  },
  {
    id: 'market-fair-70-79-edge-8',
    roleLabel: 'Volume supplement',
    title: 'Market fair 70\u201379.9% + Edge \u2265 8 pts',
    fairBandId: '70-79.9',
    minEdgePts: 8,
    description:
      'Lower-fair supplement: 70\u201379.9% Market fair selections only when the edge is at least +8 points.',
  },
];

function fairBandFor(strategy: AnalysisStrategyDefinition) {
  const band = MARKET_FAIR_BANDS.find(
    (item) => item.id === strategy.fairBandId
  );
  if (!band) {
    throw new Error(`Unknown Market fair band: ${strategy.fairBandId}`);
  }
  return band;
}

function probabilityInBand(probability: number, band: (typeof MARKET_FAIR_BANDS)[number]): boolean {
  return (
    probability >= band.min &&
    (band.max === 100 ? probability <= band.max : probability < band.max)
  );
}

/** True when a scored row is in one strategy's analysis qualification set. */
export function qualifiesForStrategy(
  row: ScoredPickRow,
  strategy: AnalysisStrategyDefinition,
  goalsOnly: boolean = true
): boolean {
  if (goalsOnly && row.marketType !== 'Goals') return false;
  // The settled study excluded half-time ladders and hidden quarter/integer
  // goal lines; keep the same selection universe at read time.
  if (goalsOnly && isHalfGoalSelectionKey(row.selectionKey)) return false;
  if (goalsOnly && isHiddenGoalMarket(row.market, row.fixture)) return false;

  if (
    row.bookProbability === null ||
    !Number.isFinite(row.bookProbability) ||
    !probabilityInBand(row.bookProbability, fairBandFor(strategy))
  ) {
    return false;
  }
  if (
    row.edgePts === null ||
    !Number.isFinite(row.edgePts) ||
    row.edgePts < strategy.minEdgePts
  ) {
    return false;
  }
  return true;
}

/**
 * Why a qualifying row cannot be added to the working ticket right now, or
 * null when both the pre-match gate and market policy allow it.
 */
export function strategyTicketBlockReason(
  row: ScoredPickRow
): string | null {
  if (!isPreMatchFixture(row.fixture)) {
    return 'This match has started, so its price can no longer be placed.';
  }
  const policy = ticketPolicyFor(row.market, row.fixture);
  if (!policy.allowInTicket) return policy.reason;
  return null;
}

export interface AnalysisStrategyRow {
  row: ScoredPickRow;
  /** Null when the row can be added to a ticket under current policy. */
  ticketBlockReason: string | null;
}

export interface AnalysisStrategyGroup {
  strategy: AnalysisStrategyDefinition;
  /** Every selection that meets the analysis rule, including policy-blocked research rows. */
  rows: AnalysisStrategyRow[];
  /** Qualifying rows that pass the current ticket policy and pre-match gate. */
  eligibleCount: number;
  /** Qualifying rows kept for research only (policy-barred or started). */
  blockedCount: number;
  /**
   * The one-per-fixture ticket this strategy contributes to the working slip:
   * the strongest eligible edge per match.
   */
  ticketLegs: ScoredPickRow[];
  /** Combined decimal odds of `ticketLegs`, rounded to two places. */
  combinedOdds: number;
}

function compareStrategyRows(
  a: AnalysisStrategyRow,
  b: AnalysisStrategyRow
): number {
  const kickoffDiff =
    (a.row.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) -
    (b.row.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER);
  if (kickoffDiff !== 0) return kickoffDiff;
  const edgeDiff = (b.row.edgePts ?? 0) - (a.row.edgePts ?? 0);
  if (edgeDiff !== 0) return edgeDiff;
  return a.row.key.localeCompare(b.row.key);
}

/** Builds the three analysis strategy groups from the scored slate rows. */
export function buildAnalysisStrategyGroups(
  rows: ScoredPickRow[],
  goalsOnly: boolean = true
): AnalysisStrategyGroup[] {
  return ANALYSIS_STRATEGIES.map((strategy) => {
    const strategyRows: AnalysisStrategyRow[] = rows
      .filter((row) => qualifiesForStrategy(row, strategy, goalsOnly))
      .map((row) => ({
        row,
        ticketBlockReason: strategyTicketBlockReason(row),
      }))
      .sort(compareStrategyRows);

    const byFixture = new Map<string, ScoredPickRow>();
    for (const item of strategyRows) {
      if (item.ticketBlockReason !== null) continue;
      if (!byFixture.has(item.row.fixtureId)) {
        byFixture.set(item.row.fixtureId, item.row);
      }
    }
    const ticketLegs = [...byFixture.values()].sort((a, b) =>
      compareStrategyRows(
        { row: a, ticketBlockReason: null },
        { row: b, ticketBlockReason: null }
      )
    );
    const combinedOdds =
      ticketLegs.length === 0
        ? 0
        : Math.round(
            ticketLegs.reduce((product, row) => product * row.odds, 1) * 100
          ) / 100;

    return {
      strategy,
      rows: strategyRows,
      eligibleCount: strategyRows.filter(
        (item) => item.ticketBlockReason === null
      ).length,
      blockedCount: strategyRows.filter(
        (item) => item.ticketBlockReason !== null
      ).length,
      ticketLegs,
      combinedOdds,
    };
  });
}
