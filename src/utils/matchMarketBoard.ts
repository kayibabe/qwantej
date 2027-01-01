import type {
  ConfidenceClass,
  FrameworkStatus,
  ReasonCode,
} from '../framework/config.ts';
import type {
  Fixture,
  MarketOption,
  MarketType,
  SettlementStatus,
} from '../types/fixtures.ts';
import type {
  MatchDetailPackage,
  MatchDetailRow,
  QualifiedPick,
} from '../types/matchDetail.ts';
import { evaluateMarketSettlement } from './accaMath.ts';
import { isHiddenGoalSelectionKey } from './marketSelection.ts';

/**
 * One row shape for every market surface on a match.
 *
 * The detail package splits the same priced selections across odds, goals,
 * referee and picks blocks, while the slate carries them as MarketOptions with
 * a framework assessment attached. Normalising both into this shape lets the
 * modal show one market board instead of four overlapping tables.
 */
export interface MarketBoardRow {
  marketId: string;
  selectionKey: string;
  label: string;
  marketType: MarketType;
  odds: number;
  /** Model probability as a fraction (0–1). */
  pModel: number | null;
  /** De-vigged market probability as a fraction (0–1). */
  pFair: number | null;
  /** Model minus market fair, in percentage points. */
  edgePts: number | null;
  /** Expected return per unit staked, as a fraction (0.05 = +5%). */
  ev: number | null;
  confidence: ConfidenceClass | null;
  frameworkStatus: FrameworkStatus | null;
  reasonCodes: ReasonCode[];
  bookmaker: string | null;
  settlement: SettlementStatus;
  /** A framework-qualified pick for this fixture. */
  isPick: boolean;
  featuredSource: string | null;
  /** A selection the user had on a saved ticket. */
  isPersonalPick?: boolean;
  /** Present when the row came from a selectable fixture market. */
  market?: MarketOption;
  /** True when this market is the one already held in today's ticket. */
  inTicket?: boolean;
  /** When set, the row cannot be added to a ticket. */
  blockedReason?: string | null;
  /** Recent odds movement percent (positive = drifted longer odds). */
  oddsMovePct?: number | null;
  /** Compact odds movement label. */
  oddsMoveLabel?: string | null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function edgePts(
  pModel: number | null,
  pFair: number | null
): number | null {
  if (pModel === null || pFair === null) return null;
  return round2((pModel - pFair) * 100);
}

function safeMarketType(value: string): MarketType {
  return value as MarketType;
}

/**
 * Merge every priced selection in a match-detail package into one list.
 *
 * Odds rows are the broadest source; goal/referee rows fill any gaps, and picks
 * add their qualification flag. Hidden goal lines stay out of the visible
 * board, matching the old selection tables.
 */
export function buildMarketBoardRowsFromDetail(
  detail: MatchDetailPackage,
  options: {
    personalMarketIds?: ReadonlySet<string>;
  } = {}
): MarketBoardRow[] {
  const picksById = new Map(detail.picks.map((pick) => [pick.marketId, pick]));
  const rows = new Map<string, MarketBoardRow>();
  const personal = options.personalMarketIds;

  const add = (row: MatchDetailRow, pick?: QualifiedPick) => {
    if (isHiddenGoalSelectionKey(row.selectionKey)) return;
    const existing = rows.get(row.marketId);
    const nextPick = pick ?? picksById.get(row.marketId);
    const isPick = Boolean(nextPick) || existing?.isPick === true;
    const featuredSource =
      nextPick?.featuredSource ?? existing?.featuredSource ?? null;
    const move = detail.oddsMovementByMarketId?.[row.marketId];
    rows.set(row.marketId, {
      marketId: row.marketId,
      selectionKey: row.selectionKey,
      label: row.label,
      marketType: safeMarketType(row.marketType),
      odds: row.odds,
      pModel: row.pModel,
      pFair: row.pFair,
      edgePts: row.edgePts,
      ev: row.ev,
      confidence: row.confidence,
      frameworkStatus: row.frameworkStatus,
      reasonCodes: row.reasonCodes ?? [],
      bookmaker: row.bookmaker,
      settlement: row.settlement,
      isPick,
      featuredSource,
      isPersonalPick: Boolean(personal?.has(row.marketId)),
      oddsMovePct: move?.deltaPct ?? null,
      oddsMoveLabel: move ? `${move.fromOdds.toFixed(2)}→${move.toOdds.toFixed(2)}` : null,
    });
  };

  for (const row of detail.odds?.rows ?? []) {
    add(row, picksById.get(row.marketId));
  }
  for (const row of detail.goals?.rows ?? []) add(row);
  for (const row of detail.referee?.rows ?? []) add(row);
  for (const pick of detail.picks) add(pick, pick);

  if (personal) {
    for (const [marketId, row] of rows) {
      if (personal.has(marketId)) row.isPersonalPick = true;
    }
  }

  return [...rows.values()];
}

/**
 * Normalise fixture-level market options (the ticketing source) for the same
 * board. Callers pass the already-filtered market list and settlement source.
 */
export function buildMarketBoardRowsFromMarkets(
  markets: MarketOption[],
  options: {
    settlementFixture?: Fixture;
    personalMarketIds?: ReadonlySet<string>;
    heldMarketId?: string | null;
    blockedReason?: (market: MarketOption) => string | null;
  } = {}
): MarketBoardRow[] {
  const { settlementFixture, personalMarketIds, heldMarketId, blockedReason } =
    options;

  return markets.map((market) => {
    const framework = market.framework ?? null;
    const pFair =
      framework?.pFair ??
      (typeof market.fairProbability === 'number'
        ? market.fairProbability / 100
        : null);
    const pModel = framework?.pModel ?? null;
    const status = framework?.status ?? null;

    return {
      marketId: market.id,
      selectionKey: framework?.selectionKey ?? market.id,
      label: market.label,
      marketType: safeMarketType(market.marketType),
      odds: market.odds,
      pModel,
      pFair,
      edgePts:
        framework?.edge !== null && framework?.edge !== undefined
          ? round2(framework.edge * 100)
          : edgePts(pModel, pFair),
      ev: framework?.ev ?? null,
      confidence: framework?.confidence ?? null,
      frameworkStatus: status,
      reasonCodes: framework?.reasonCodes ?? [],
      bookmaker: market.bookmaker ?? framework?.executionBook ?? null,
      settlement: settlementFixture
        ? evaluateMarketSettlement(settlementFixture, market)
        : 'Pending',
      isPick:
        status === 'QUALIFIED' || status === 'CONDITIONAL_REVIEW',
      featuredSource: null,
      isPersonalPick: Boolean(personalMarketIds?.has(market.id)),
      market,
      inTicket: Boolean(heldMarketId && heldMarketId === market.id),
      blockedReason: blockedReason ? blockedReason(market) : null,
    };
  });
}
