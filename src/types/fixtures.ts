import type {
  FixtureModelSummary,
  MarketFrameworkAssessment,
} from '../framework/assessment.ts';
import type { CardsForecast } from './cards.ts';
import type { RefereeHistorySummary } from './referee.ts';
import type {
  ConfidenceClass,
  FrameworkStatus,
  ReasonCode,
  SuitabilityFlag,
} from '../framework/config.ts';

export type MarketType =
  | '1X2'
  | 'Double Chance'
  | 'Goals'
  | 'BTTS'
  | 'Draw No Bet';

export type AccaStrategy =
  | 'balanced'
  | 'favorites'
  | 'goals'
  | 'high-yield'
  | 'probability';

/**
 * Market-priced accumulator tiers ported from QwantEj. These are separate
 * from `AccaStrategy`: the tier builder ignores model edge and picks the most
 * likely combination inside a narrow combined-odds band from de-vigged prices.
 */
export type MarketTicketTierId = 'conservative' | 'balanced';

export type SettlementStatus =
  | 'Win'
  | 'Half Win'
  | 'Lost'
  | 'Half Loss'
  | 'Void'
  | 'Live'
  | 'Pending';

/**
 * How the stored price block was captured.
 *
 * `prematch` means the book was first archived before kickoff and can be
 * treated as a real betting price. `live` means the first capture happened
 * after the match started (usually a backfilled archive) and must not be used
 * for ROI or closing-line calculations.
 */
export type PriceQuality = 'prematch' | 'live' | 'unknown';

export interface MarketOption {
  id: string;
  marketType: MarketType;
  label: string;
  odds: number;
  /** Raw 1/odds percentage, still carrying the bookmaker's margin. */
  impliedProbability: number;
  /** Margin-adjusted probability (percent) used for ranking picks. */
  fairProbability?: number;
  rationale: string;
  /** Bookmaker that actually published this price (may differ from the fixture's primary book). */
  bookmaker?: string;
  /**
   * Latest pre-kickoff quote the shadow ledger recorded for this selection.
   * Joined onto the served slate only; it is never part of the archived price
   * block, because closing lines are a later observation.
   */
  closingOdds?: number;
  closingPricedAt?: string;
  /**
   * Framework decision for this selection. Present only while a fixture is
   * assessed; the archive strips it so stored slates stay lean.
   */
  framework?: MarketFrameworkAssessment;
}

/** Fixture-level roll-up of the framework decision, without the per-market rows. */
export interface FixtureFrameworkSummary {
  version: string;
  modelVersion: string;
  status: FrameworkStatus;
  confidence: ConfidenceClass;
  dataOk: boolean;
  flags: SuitabilityFlag[];
  reasonCodes: ReasonCode[];
  model: FixtureModelSummary | null;
  summary: string;
  counts: {
    qualified: number;
    review: number;
    screenOnly: number;
    rejected: number;
    insufficient: number;
  };
}

/** Aggregate of every fixture assessment on one matchday. */
export interface FrameworkSlateSummary {
  version: string;
  modelVersion: string;
  fixturesAssessed: number;
  fixturesWithModel: number;
  qualifiedMarkets: number;
  reviewMarkets: number;
  screenOnlyMarkets: number;
  rejectedMarkets: number;
  insufficientMarkets: number;
  note: string;
  /** Slate controller output, present once caps have been applied. */
  caps?: {
    stakedMarkets: number;
    cutByCaps: number;
    priorWeeklyStakeUnits: number;
    remainingWeeklyExposureUnits: number;
  };
}

/** API-Football's own 1X2 model, in percent. Independent of the bookmaker book. */
export interface ModelProbabilities {
  home: number | null;
  draw: number | null;
  away: number | null;
}

export interface Fixture {
  id: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  matchDate: string;
  matchDateIso: string;
  kickoffTime: string;
  kickoffTimestamp?: number;
  awaitingResult?: boolean;
  status: 'Scheduled' | 'Live' | 'Finished' | 'Void';
  statusShort?: string;
  statusLong?: string;
  score?: {
    home: number | null;
    away: number | null;
    halftimeHome?: number | null;
    halftimeAway?: number | null;
  };
  venue: string;
  /** Competition round from the feed, e.g. "Regular Season - 19". */
  round?: string;
  /** Match referee as published by the feed, when it names one. */
  referee?: string;
  /**
   * Card-market forecast for this match, derived at read time from the
   * referee/competition/team archive. Never persisted with the slate.
   */
  cardsForecast?: CardsForecast | null;
  /** Live minute reported by the feed; null before kickoff or when absent. */
  elapsed?: number | null;
  /** Upstream competition and team ids, kept for durable standings lookups. */
  leagueId?: number;
  leagueSeason?: number;
  homeTeamId?: number;
  awayTeamId?: number;
  formHome: string;
  formAway: string;
  tacticalSummary: string;
  recommendedPickId: string;
  bookmakerName?: string;
  hasLiveOdds: boolean;
  /** The headline selections shown on the board and used by the pick engine. */
  markets: MarketOption[];
  /**
   * Every priced selection captured from the odds feed, including goal lines
   * and cover outcomes held back from the board's five-card shortlist. The
   * analytics rebuild reads this so each selection gets its own record. Older
   * archives omit it, in which case `markets` remains the full priced set.
   */
  allMarkets?: MarketOption[];
  /** API-Football model's one-line pick, when the provider returned one. */
  modelAdvice?: string;
  /**
   * The priced market the analyst note maps to. Captured alongside `modelAdvice`
   * so the note can carry a Win/Lost qualifier exactly like the angle and cover.
   */
  analystNoteMarketId?: string;
  /** API-Football model 1X2 percentages. Shown beside the de-vigged book, never merged into it. */
  modelProbabilities?: ModelProbabilities;
  /** ISO timestamp when these prices were captured into the permanent archive. */
  pricedAt?: string;
  /** Whether this price block was captured before or after kickoff. */
  priceQuality?: PriceQuality;
  /**
   * When the model snapshot (advice, probabilities and form) was captured into
   * the archive. Presence means a date change can reuse the durable copy
   * instead of paying for another `/predictions` upstream call.
   */
  modelDataAt?: string;
  /**
   * Append-only history of the three featured cards for every strategy, one
   * snapshot per price capture. Recapture starts a new price era without
   * erasing what the earlier era actually recommended.
   */
  featuredPickSnapshots?: FeaturedPickSnapshot[];
  /** Framework decision for this fixture. Stripped before archival. */
  framework?: FixtureFrameworkSummary;
  /**
   * Framework expected goals captured at assessment time. Kept as stable
   * fields because the full framework decision is stripped before archival,
   * so settled matches still show the projection the user saw pre-match.
   */
  modelXgHome?: number;
  modelXgAway?: number;
  /**
   * League-table positions captured with the pick, from API-Football
   * standings. Stable fields survive the archive even though the raw
   * standings response is not stored.
   */
  positionHome?: number | null;
  positionAway?: number | null;
  /** ISO timestamp when the standings snapshot was captured. */
  standingsAt?: string;
}

/**
 * Guest-safe fixture shape. Deliberately excludes prices, picks, rationales,
 * form and model output so none of the betting specifics leave the server for
 * the public landing page.
 */
export interface PublicFixture {
  id: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  matchDate: string;
  kickoffTime: string;
  status: Fixture['status'];
}

/**
 * Phase timings for one slate delivery. `persistMs` and `ledgerMs` measure the
 * hand-off to background bookkeeping — the real durations are logged when that
 * work settles, since it is deliberately not awaited before the response.
 */
export interface ServerTimings {
  archiveReadMs: number;
  buildMs: number;
  predictionsMs: number;
  persistMs: number;
  ledgerMs: number;
  totalMs: number;
}

/** Response returned by GET /api/fixtures/public/today. */
export interface PublicSlateResponse {
  date: string;
  displayDate: string;
  timezoneLabel: string;
  fixtures: PublicFixture[];
  cachedAt: string;
  serverTimings?: ServerTimings;
}

export interface AccaLeg {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  matchDate?: string;
  kickoffTime: string;
  marketId: string;
  marketLabel: string;
  marketType: MarketType;
  odds: number;
  impliedProbability: number;
  /** Margin-adjusted probability (percent) this leg was picked on. */
  fairProbability?: number;
  rationale: string;
  bookmaker?: string;
  locked?: boolean;
  /** Set when the user clicked this market rather than the auto-builder. */
  manual?: boolean;
  /** Framework decision copied from the market this leg was built from. */
  framework?: MarketFrameworkAssessment;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface RecommendedPickRef {
  fixtureId: string;
  marketId: string;
}

/**
 * One featured card as it was captured, independent of any later price change.
 * The id, label and canonical key are enough to settle the pick even when a
 * recapture replaces the fixture's price block.
 */
export interface FeaturedPickRef {
  marketId: string;
  selectionKey: string;
  label: string;
  marketType: MarketType;
  odds: number;
  fairProbability?: number;
  bookmaker?: string;
}

/** The three board cards frozen with one capture of a fixture's prices. */
export interface FeaturedPickSnapshot {
  capturedAt: string;
  strategy: AccaStrategy;
  angle: FeaturedPickRef | null;
  cover: FeaturedPickRef | null;
  note: FeaturedPickRef | null;
}

/** Structural economics of a ticket, after removing the bookmaker margin. */
export interface TicketEconomicsSummary {
  legCount: number;
  totalOdds: number;
  /** Margin-adjusted chance every leg lands, as a percentage. */
  fairChance: number;
  /** Hit rate the quoted price needs to break even, as a percentage. */
  breakEvenChance: number;
  /** Fair chance minus break-even, in percentage points. */
  edgePts: number;
  /** Expected return per unit staked, as a percentage. */
  expectedRoi: number;
  /** How far the quoted price sits above fair (1.00 = no margin). */
  combinedOverround: number;
  /**
   * `fair` when every leg had a de-vigged probability; `implied` when the
   * guard had to fall back to the quoted prices, which understates the loss.
   */
  basis: 'fair' | 'implied';
  /** Fair combined price for the model/fair joint probability. */
  fairOdds?: number;
  /** Joint model probability as a percentage, when model probabilities exist. */
  modelChance?: number;
  /** Expected value of the ticket as a fraction (e.g. 0.06 = +6%). */
  expectedValue?: number;
  /** Fractional-Kelly suggested stake as a fraction of bankroll. */
  kellyStakePct?: number;
}

export interface TicketGuardSummary {
  recommended: boolean;
  reason: string;
  originalLegCount: number;
  trimmedCount: number;
  economics: TicketEconomicsSummary;
  /**
   * Set for market-priced tier tickets. They are recommended as disclosed
   * likely-winners picks with no claimed edge, not because fair chance beats
   * the break-even rate.
   */
  marketPriced?: boolean;
  marketTier?: MarketTicketTierId;
  marketLabel?: string;
  /** Average bookmaker margin paid per leg, percent. */
  averageMargin?: number;
  /** Joint model probability as a percentage, when model probabilities exist. */
  jointProbability?: number;
  /** Fair combined odds implied by the joint model probability. */
  fairOdds?: number | null;
  /** Ticket expected value as a fraction. */
  ticketEv?: number;
  /** Quarter-Kelly stake suggestion as a percentage of bankroll, after caps. */
  stakePct?: number;
  /** True when joint probability is below the normal-stake minimum. */
  lottery?: boolean;
  /** Every leg clears the hard p × odds − 1 EV gate. */
  legEvGatePassed?: boolean;
  /** One leg per match, max two per league and family concentration. */
  exposureOk?: boolean;
  exposureViolations?: string[];
}

/** Honest economics of a market-priced tier ticket carried on the slate. */
export interface MarketTicketSummary {
  tier: MarketTicketTierId;
  label: string;
  legCount: number;
  combinedOdds: number;
  /** Joint de-vigged win chance, percent. */
  fairChance: number;
  /** Expected return per unit staked, fraction. */
  expectedValue: number;
  /** Expected ROI, percent. */
  expectedRoi: number;
  /** Average bookmaker margin paid per leg, percent. */
  averageMargin: number;
}

export interface DailySlateResponse {
  date: string;
  displayDate: string;
  timezoneLabel: string;
  dataProvider: string;
  strategy: AccaStrategy;
  minOdds: number;
  strategyName: string;
  strategySummary: string;
  fixtures: Fixture[];
  recommendedLegIds: RecommendedPickRef[];
  /**
   * Set when the request asked the shared market-priced tier builder for a
   * ticket instead of the model/edge strategy engine.
   */
  marketTier?: MarketTicketTierId;
  /** Honest economics of the selected market-priced tier ticket. */
  marketTicket?: MarketTicketSummary;
  /** Present when the server applied the structural EV gate. */
  ticketGuard?: TicketGuardSummary;
  /** Framework decision layer summary for this matchday. */
  framework?: FrameworkSlateSummary;
  /**
   * Card history for each referee named on this slate, keyed by the feed's
   * spelling. Optional so older cached responses still parse.
   */
  refereeSummaries?: Record<string, RefereeHistorySummary>;
  sources: GroundingSource[];
  cachedAt: string;
  /** `archive` means the slate came from disk without any API-Football call. */
  slateSource?: 'live' | 'archive';
  /** When this matchday's prices were first captured into the archive. */
  capturedAt?: string;
  /** Per-phase server timings for this response. */
  serverTimings?: ServerTimings;
}

/** AI Desk controls active when a filtered slip was added. */
export interface AiDeskTicketFilters {
  market: string;
  competition: string;
  riskMode: 'conservative' | 'balanced' | 'aggressive';
  minScore: number;
}

/** Accumulator Ticket controls active when the slip was generated. */
export interface BuilderSlipFilters {
  shape:
    | 'safe'
    | 'balanced'
    | 'value'
    | 'lottery'
    | 'market-conservative'
    | 'market-balanced'
    | 'custom';
  strategy: AccaStrategy;
  minOdds: number;
  marketTier: MarketTicketTierId | null;
}

export interface SavedTicket {
  id: string;
  name: string;
  createdAt: string;
  /** Last local edit (for example a stake change); drives backup/sync merges. */
  updatedAt?: string;
  date: string;
  /** ISO match date, used to re-settle the slip without the live slate loaded. */
  dateIso?: string;
  stake: number;
  totalOdds: number;
  legs: AccaLeg[];
  /** Set when the saved slip was built by a market-priced tier. */
  marketTier?: MarketTicketTierId;
  /** Structured AI Desk filters behind a filtered slip name. */
  aiFilters?: AiDeskTicketFilters;
  /** Structured Accumulator Ticket shape/strategy/target behind the name. */
  builderFilters?: BuilderSlipFilters;
}

export interface DeepAnalysisResponse {
  fixtureId: string;
  summary: string;
  keyFactors: string[];
  teamNews: string;
  bestAngle: string;
  formHome?: string;
  formAway?: string;
  sources: GroundingSource[];
}

/** One line of the historical record for a per-match pick. */
export interface PickRecordEntry {
  key: 'angle' | 'cover' | 'note';
  label: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  /** Wins as a percentage of non-void settled picks; null when there are none. */
  hitRate: number | null;
  /**
   * Flat 1-unit ROI at the frozen archived prices, as a percentage of the
   * risked stake. Pushed halves are excluded like voids; null with no stake.
   */
  roi: number | null;
}

/**
 * Hit rates rebuilt from archived slates. Every pick is recomputed from the
 * frozen prices with the current strategy, then settled from the final score.
 */
export interface PickRecordsResponse {
  strategy: AccaStrategy;
  sampleDates: number;
  sampleFixtures: number;
  records: PickRecordEntry[];
  generatedAt: string;
}
