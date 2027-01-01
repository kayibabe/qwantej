import type { FeaturedPickSource } from './analytics.ts';
import type {
  AccaStrategy,
  Fixture,
  MarketType,
  PriceQuality,
  SettlementStatus,
} from './fixtures.ts';
import type { CardsForecast } from './cards.ts';
import type { MatchVerdict } from './matchVerdict.ts';
import type {
  ConfidenceClass,
  FrameworkStatus,
  ReasonCode,
} from '../framework/config.ts';

/**
 * One match, packaged for a detail surface.
 *
 * Every block is a read-side projection of data the app already holds: the
 * archived `Fixture`, its framework assessment (live or replayed from the
 * decision log) and the scoreline matrix. Nothing here is persisted; the
 * archive keeps the inputs and this package stays reproducible from them.
 */

export interface MatchDetailScore {
  home: number | null;
  away: number | null;
  halftimeHome: number | null;
  halftimeAway: number | null;
}

export interface MatchDetailContext {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  /** Competition round, e.g. "Regular Season - 19". */
  round: string | null;
  /** Season the league id refers to (API-Football uses its starting year). */
  season: number | null;
  matchDate: string;
  matchDateIso: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  venue: string;
  referee: string | null;
  status: Fixture['status'];
  statusShort: string | null;
  statusLong: string | null;
  /** Live minute, when the feed reports one. */
  elapsed: number | null;
  awaitingResult: boolean;
  score: MatchDetailScore;
}

export interface MatchIntelligenceSide {
  team: string;
  /** W/D/L string as captured from the feed. */
  form: string;
  /** Share of available points won across the displayed form, 0-100. */
  rating: number | null;
  /** Framework goals projection for this side. */
  lambdaFor: number | null;
  /** The opponent's projection. This is not observed xG against. */
  opponentLambda: number | null;
  leaguePosition: number | null;
}

export interface MatchIntelligence {
  home: MatchIntelligenceSide;
  away: MatchIntelligenceSide;
  lambdaTotal: number | null;
  source: 'framework' | 'market' | 'none';
  note: string;
}

export interface GoalDistributionBin {
  goals: number;
  probability: number;
  cumulative: number;
}

/** One priced selection joined with its model and de-vigged book numbers. */
export interface MatchDetailRow {
  marketId: string;
  /** Canonical selection identity, e.g. `GOALS-O2.5` or `1X2-H`. */
  selectionKey: string;
  label: string;
  marketType: MarketType;
  odds: number;
  /** Raw 1/odds percentage, before de-vig. */
  impliedPct: number;
  /** De-vigged benchmark probability, as a fraction. */
  pFair: number | null;
  /** Framework model probability, as a fraction. */
  pModel: number | null;
  /** Probability the value gates ran on, when recorded. */
  pUsed: number | null;
  /** Model minus fair, in percentage points. */
  edgePts: number | null;
  ev: number | null;
  evStress: number | null;
  confidence: ConfidenceClass | null;
  frameworkStatus: FrameworkStatus | null;
  reasonCodes: ReasonCode[];
  bookmaker: string | null;
  benchmarkBook: string | null;
  settlement: SettlementStatus;
}

export interface GoalsIntelligence {
  lambdaTotal: number | null;
  /** Total-goals pmf; empty when no model projection exists. */
  distribution: GoalDistributionBin[];
  rows: MatchDetailRow[];
}

export type RefereeCoverage = 'referee-only' | 'history';

export interface RefereeIntelligence {
  name: string;
  coverage: RefereeCoverage;
  matches: number | null;
  cardsPerMatch: number | null;
  expectedCards: number | null;
  rows: MatchDetailRow[];
  note: string;
}

export interface OddsIntelligence {
  /** Bookmaker margin removed from the benchmark book, in percent. */
  marginPct: number | null;
  benchmarkBook: string | null;
  rows: MatchDetailRow[];
}

export interface QualifiedPick extends MatchDetailRow {
  /** Featured card that pointed at this market, when one did. */
  featuredSource: FeaturedPickSource | null;
}

export type MatchDetailSectionKey =
  | 'intelligence'
  | 'goals'
  | 'referee'
  | 'odds'
  | 'picks'
  | 'verdict';

export interface SectionAvailability {
  available: boolean;
  reason?: string;
}

export interface MatchDetailProvenance {
  /** When the archived matchday was captured, when read from disk. */
  capturedAt: string | null;
  pricedAt: string | null;
  priceQuality: PriceQuality | null;
  frameworkVersion: string | null;
  modelVersion: string | null;
  /** Where the model and fair numbers came from for this package. */
  decisionSource: 'live' | 'decision-log' | 'none';
  strategy: AccaStrategy;
  sections: Record<MatchDetailSectionKey, SectionAvailability>;
}

export interface MatchDetailPackage {
  fixtureId: string;
  context: MatchDetailContext;
  intelligence: MatchIntelligence | null;
  goals: GoalsIntelligence | null;
  referee: RefereeIntelligence | null;
  /** Card-market base rate for this match, independent of a named referee. */
  cards: CardsForecast | null;
  odds: OddsIntelligence | null;
  picks: QualifiedPick[];
  /** Deterministic per-match verdict. Never a betting instruction. */
  verdict: MatchVerdict;
  /** Recent odds movement by market id (from snapshots), when available. */
  oddsMovementByMarketId?: Record<string, { deltaPct: number; snapshots: number; fromOdds: number; toOdds: number } | null>;
  provenance: MatchDetailProvenance;
}

/** Response returned by POST /api/fixtures/detail. */
export interface MatchDetailResponse {
  dateIso: string;
  capturedAt: string | null;
  fixtures: Fixture[];
  packages: MatchDetailPackage[];
}
