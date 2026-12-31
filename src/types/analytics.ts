import type {
  AccaStrategy,
  Fixture,
  MarketType,
  SettlementStatus,
} from './fixtures.ts';
import type {
  ConfidenceClass,
  FrameworkStatus,
  ReasonCode,
} from '../framework/config.ts';

/**
 * Flat-stake performance for one tracked pick or group of picks.
 *
 * Every archived price is settled with a one-unit stake, so rows are directly
 * comparable. Void stakes are returned and stay out of the stake, returns,
 * hit rate and ROI columns; only Win/Lost picks count towards the hit rate.
 */
export interface PickAnalyticsRow {
  key: string;
  label: string;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  hitRate: number | null;
  /** Stake on Win/Lost picks only. */
  stake: number;
  /** Returns from winners only; void stakes come back and are excluded. */
  returns: number;
  netPnl: number;
  roi: number | null;
  avgOdds: number | null;
  /** Average margin-adjusted win probability (percent) at the prices taken. */
  avgProbability: number | null;
  /** First/last matchday that contributed a settled pick. Set by the inception scan. */
  firstDateIso?: string;
  lastDateIso?: string;
}

export interface MarketAnalyticsRow extends PickAnalyticsRow {
  marketType: MarketType;
}

/** The three cards on a fixture that are tracked as featured picks. */
export type FeaturedPickSource = 'angle' | 'cover' | 'note';

/**
 * A featured pick rolled up by the card that published it and the canonical
 * selection it backed. `selectionKey` matches the individual-market rows (for
 * example `GOALS-O2.5`), so the same bet can be compared across both sections.
 */
export interface FeaturedAnalyticsRow extends PickAnalyticsRow {
  source: FeaturedPickSource;
  selectionKey: string;
  marketType: MarketType;
}

/** One matchday of cumulative performance, oldest first. */
export interface PickAnalyticsDay {
  dateIso: string;
  settled: number;
  featuredNetPnl: number;
  marketNetPnl: number;
  cumulativeFeatured: number;
  cumulativeMarkets: number;
}

/**
 * Odds-filtered slice of the individual-markets analytics. The server rebuilds
 * these rows from each archived pick whose own price clears `minOdds`, so the
 * hit rate, P&L and ROI describe only settled picks taken at or above that
 * price. `minOdds: null` is the unfiltered archive.
 */
export interface MarketAnalyticsResponse {
  strategy: AccaStrategy;
  generatedAt: string;
  minOdds: number | null;
  marketPicks: number;
  marketsByType: MarketAnalyticsRow[];
  marketsBySelection: MarketAnalyticsRow[];
}

export interface PickAnalyticsResponse {
  strategy: AccaStrategy;
  generatedAt: string;
  firstDateIso: string | null;
  lastDateIso: string | null;
  sampleDates: number;
  sampleFixtures: number;
  /** Finished fixtures skipped because an earlier archived date already counted them. */
  duplicateFixtures?: number;
  marketPicks: number;
  stakePerPick: number;
  priceQuality: { prematch: number; live: number; unknown: number };
  featured: PickAnalyticsRow[];
  /** Every featured pick, split by source then canonical selection. */
  featuredBySelection: FeaturedAnalyticsRow[];
  /** One roll-up row per market type, carrying its type for grouped rendering. */
  marketsByType: MarketAnalyticsRow[];
  /** Every priced selection, grouped by canonical selection rather than raw label. */
  marketsBySelection: MarketAnalyticsRow[];
  daily: PickAnalyticsDay[];
  /**
   * Per-pick outcomes behind `featuredBySelection`, used by the ROI promotion
   * job for a matchday-clustered bootstrap of each row's ROI interval.
   */
  featuredSelectionSamples?: FeaturedPickSample[];
}

/** One settled featured pick, tagged with the matchday it came from. */
export interface FeaturedPickSample {
  /** `${source}:${selectionKey}`, matching `FeaturedAnalyticsRow.key`. */
  key: string;
  dateIso: string;
  odds: number;
  won: boolean;
  /** Risked stake; quarter-line halves carry 0.5. Absent means 1. */
  stake?: number;
  /** Cash returned on that stake. Absent means `won ? odds : 0`. */
  returned?: number;
  /** Exact settlement, so a half win or push is not flattened to won/lost. */
  status?: SettlementStatus;
  /** Fixture context, attached by the inception scan for the results digest. */
  fixtureId?: string;
  homeTeam?: string;
  awayTeam?: string;
  competition?: string;
  /** Selection label as published, for example `Over 2.5 Goals`. */
  marketLabel?: string;
}

/** Match Slate angle performance after a probability floor and selection pool. */
export interface SlateFilterAngleRow {
  key: string;
  threshold: number;
  strategy: AccaStrategy;
  /** Fixtures that passed the pool's qualifying-market probability floor. */
  fixtures: number;
  settled: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  stake: number;
  returns: number;
  netPnl: number;
  roi: number | null;
  avgOdds: number | null;
  /** Average fair chance of the strategy angle, even if it is below the floor. */
  avgAngleProbability: number | null;
  /** Settled angle picks whose own fair probability clears the floor. */
  anglePicksAtThreshold: number;
}

/** One direct market tile when its own fair probability clears the floor. */
export interface SlateFilterSelectionRow extends MarketAnalyticsRow {
  threshold: number;
  /**
   * Average model-over-book gap (percentage points) where measurable — for
   * DNB rows, the model's renormalized share of decisive outcomes against the
   * de-vigged price. Null when no recorded pick carries a model comparison.
   */
  avgModelEdge?: number | null;
}

/**
 * Replay of the Match Slate's selected-market pool at fixed fair
 * probability floors. DNB rows are included only from the 2026-12-12 feed fix
 * onward, because earlier DNB prices were mislabeled First Half Winner prices.
 */
export interface SlateFilterPerformanceResponse {
  generatedAt: string;
  firstDateIso: string | null;
  lastDateIso: string | null;
  sampleDates: number;
  sampleFixtures: number;
  thresholds: number[];
  /** One strategy angle per fixture passing a threshold. */
  angleRows: SlateFilterAngleRow[];
  /** Direct tile results; a fixture may contribute multiple selection rows. */
  selectionRows: SlateFilterSelectionRow[];
  /** Number of prematch finished fixtures with invalid historical (pre-fix) DNB prices. */
  excludedDnbFixtures: number;
  caveats: string[];
}

/* ------------------------------------------------------------------ */
/* Section x confidence band x market ROI study                        */
/* ------------------------------------------------------------------ */

/** Confidence bands published by the featured-pick engine. */
export type RoiBand = 'High' | 'Solid' | 'Moderate' | 'Speculative';

/** `All` is the aggregate across every band, not a fourth model band. */
export type CombinationRoiBand = RoiBand | 'All';

/**
 * Which family a combination row belongs to:
 *  - `section-band`: section x band x market (the main study)
 *  - `section`: section x market with every band pooled (the "All" chip)
 *  - `market`: every requested market staked directly from the price ladder
 */
export type CombinationRoiScope = 'section-band' | 'section' | 'market';

/** One flat-stake combination in the inception-to-date ROI study. */
export interface CombinationRoiRow {
  key: string;
  scope: CombinationRoiScope;
  /** Null only for direct-market rows. */
  section: FeaturedPickSource | null;
  band: CombinationRoiBand;
  marketKey: string;
  marketLabel: string;
  /** Win + Lost + Void. */
  settled: number;
  /** Win + Lost. Voids are returned and never risked. */
  staked: number;
  wins: number;
  losses: number;
  voids: number;
  winRate: number | null;
  avgOdds: number | null;
  netPnl: number;
  roi: number | null;
  /** Matchdays with a positive net result / matchdays with a staked pick. */
  positiveDates: number;
  totalDates: number;
  roiCiLow: number | null;
  roiCiHigh: number | null;
  firstDateIso: string | null;
  lastDateIso: string | null;
  /** Below the study's minimum settled count: descriptive, not evidence. */
  smallSample: boolean;
}

export interface CombinationRoiMarket {
  key: string;
  label: string;
}

export interface CombinationRoiResponse {
  strategy: AccaStrategy;
  generatedAt: string;
  firstDateIso: string | null;
  lastDateIso: string | null;
  sampleDates: number;
  sampleFixtures: number;
  stakePerPick: number;
  minSample: number;
  bands: RoiBand[];
  markets: CombinationRoiMarket[];
  /** All three scopes; the view filters by `scope` and `band`. */
  rows: CombinationRoiRow[];
  priceQuality: PickAnalyticsResponse['priceQuality'];
  /** How many settled fixtures still carry a frozen featured-pick snapshot. */
  snapshotFixtures: number;
  caveats: string[];
}

/* ------------------------------------------------------------------ */
/* Daily matches behind a positive section x band x market read        */
/* ------------------------------------------------------------------ */

/**
 * One `section × band × market` cell whose inception-to-date ROI is positive.
 * These are the parameters used to label matches in the daily feed.
 */
export interface PositiveReadCombo {
  /** The study row key: `${section}:${band}:${marketKey}`. */
  key: string;
  section: FeaturedPickSource;
  sectionLabel: string;
  /** `All` means the section×market row pooled across bands. */
  band: CombinationRoiBand;
  marketKey: string;
  marketLabel: string;
  /** `Analyst Note · High · Over 2.5 Goals`. */
  label: string;
  roi: number | null;
  staked: number;
  smallSample: boolean;
  roiCiLow: number | null;
  roiCiHigh: number | null;
  /** Matchdays that contributed a settled staked pick to this cell. */
  positiveDates: number;
  totalDates: number;
  /**
   * Clears the minimum sample and its matchday-clustered 95% interval lies
   * wholly above zero. Still descriptive: an interval clearing zero is not proof
   * of edge, only the weakest evidence bar the study sets.
   */
  qualified: boolean;
  /**
   * Qualified here and positive again in a study that stops before this one's
   * latest contributing matchday. The cell survived one out-of-sample cut.
   */
  confirmed: boolean;
  /** Qualified and positive on at least half its matchdays (minimum two). */
  stable: boolean;
}

/**
 * The bettable card behind one positive combo. Built from the same frozen
 * market the study measured, so a slip leg and its label cannot disagree.
 */
export interface PositiveReadPick {
  /** The combo this pick came from: `${section}:${band}:${marketKey}`. */
  comboKey: string;
  /** `Analyst Note · High · Over 2.5 Goals`. */
  label: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  matchDate: string;
  kickoffTime: string;
  marketId: string;
  marketLabel: string;
  marketType: MarketType;
  odds: number;
  impliedProbability: number;
  fairProbability: number | null;
  rationale: string;
  bookmaker?: string;
  /**
   * Confidence band of the price this card is currently quoting. Live prices
   * are re-banded from the current book, so this can differ from `studyBand`.
   */
  band: RoiBand;
  /** The band of the study cell that matched this pick. */
  studyBand: RoiBand | 'All';
  /**
   * True when a live price drifted out of the study's band and the pick was
   * matched by section and market instead of the exact triple.
   */
  bandDrift: boolean;
  /** Settlement of this exact market; only Pending picks can join a live slip. */
  status: SettlementStatus;
}

/** A matchday fixture and every positive combination its cards matched. */
export interface PositiveReadMatch {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  status: Fixture['status'];
  /** `2–1`, or null before a final score exists. */
  score: string | null;
  /** Every positive parameter this fixture matched, band then section order. */
  combos: PositiveReadCombo[];
  /** Bettable cards aligned with `combos` via `comboKey`. */
  picks: PositiveReadPick[];
}

/** The fixed parameter space the study evaluates, positive or not. */
export interface PositiveReadUniverse {
  sections: FeaturedPickSource[];
  bands: CombinationRoiBand[];
  markets: Array<{ key: string; label: string }>;
  marketLabels: Record<string, string>;
}

export interface PositiveReadMatchesResponse {
  strategy: AccaStrategy;
  dateIso: string;
  /** Archive is the default; live explicitly pulls the upstream slate. */
  source: 'archive' | 'live';
  generatedAt: string;
  /** When the display study was computed. */
  studyGeneratedAt: string;
  /** Matchday left out of the display study, or null when nothing was cut. */
  studyExcludedDateIso: string | null;
  /** Staked picks below which the study calls a cell a small sample. */
  minSample: number;
  /** The fixed section × band × market space, so the UI can disclose it. */
  universe: PositiveReadUniverse;
  /** Positive cells that also clear the qualification bar. */
  qualifiedCount: number;
  /** Positive cells that survived the prior-cutoff check. */
  confirmedCount: number;
  /** Most recent archived matchdays, newest first, for the date picker. */
  availableDates: string[];
  /** The active positive-read parameters driving this feed. */
  combos: PositiveReadCombo[];
  matches: PositiveReadMatch[];
  caveats: string[];
}

export interface AnalyticsRefreshResult {
  checkedDates: string[];
  refreshedDates: string[];
  changedDates: string[];
  errors: string[];
  /** Set when the upstream feed is not configured. */
  skipped?: string;
}

/* ------------------------------------------------------------------ */
/* Positive-ROI promotion registry                                     */
/* ------------------------------------------------------------------ */

/** Lifecycle of a featured selection in the ROI registry. */
export type RoiRegistryStatus = 'watch' | 'promoted' | 'demoted' | 'retired';

/**
 * One persisted `(strategy, source, selectionKey)` row. Only `promoted` rows are
 * admitted to a research accumulator; the other states keep the history so a
 * noisy daily snapshot cannot silently rewrite it.
 */
export interface RoiRegistryEntry {
  strategy: AccaStrategy;
  source: FeaturedPickSource;
  selectionKey: string;
  marketType: MarketType;
  label: string;
  settled: number;
  wins: number;
  losses: number;
  roi: number | null;
  roiCiLow: number | null;
  roiCiHigh: number | null;
  hitRateCiLow: number | null;
  hitRateCiHigh: number | null;
  avgOdds: number | null;
  firstDateIso: string | null;
  lastDateIso: string | null;
  status: RoiRegistryStatus;
  promotedAt: string | null;
  /** Snapshot where the settled count last increased. */
  lastSeenDateIso: string | null;
  /** Consecutive snapshots that met every promotion rule. */
  qualifyingStreak: number;
  /** Consecutive snapshots that failed at least one rule. */
  failingStreak: number;
  reason: string;
  snapshotDateIso: string;
}

/** Tunable thresholds for the daily promotion state machine. */
export interface RoiPromotionConfig {
  /** Prematch-only analytics are supplied by the caller; this records the intent. */
  prematchOnly: boolean;
  minSettled: number;
  minSpanDays: number;
  /** Lower bound of the clustered ROI interval must clear zero. */
  requirePositiveCi: boolean;
  /** Consecutive qualifying snapshots before a row is promoted. */
  promoteAfter: number;
  /** Consecutive failing snapshots before a promoted row is demoted. */
  demoteAfter: number;
  /** Days without a new settled pick before a row is retired. */
  retireAfterDays: number;
}

export interface RoiPromotionResult {
  strategy: AccaStrategy;
  snapshotDateIso: string;
  config: RoiPromotionConfig;
  entries: RoiRegistryEntry[];
  promotedKeys: string[];
  /** Human-readable summary of this snapshot's transitions. */
  transitions: string[];
  analytics: {
    generatedAt: string;
    sampleDates: number;
    sampleFixtures: number;
    priceQuality: PickAnalyticsResponse['priceQuality'];
  };
}

/** One qualified/considered market on the daily table. */
export interface QualifiedPickRow {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTimestamp: number | null;
  kickoffCat: string;
  source: FeaturedPickSource;
  selectionKey: string;
  selectionLabel: string;
  marketType: MarketType;
  marketId: string;
  odds: number;
  fairProbability: number | null;
  /** Outcome of this card's selection in this fixture. Optional for older cached rows. */
  result?: SettlementStatus;
  status: RoiRegistryStatus | 'untracked';
  roi: number | null;
  roiCiLow: number | null;
  roiCiHigh: number | null;
  settled: number;
  eligibleForAcca: boolean;
  reason: string;
  /** Framework decision for this card's selection, when one was assessed. */
  frameworkStatus?: FrameworkStatus | null;
  frameworkReasonCodes?: ReasonCode[];
  frameworkConfidence?: ConfidenceClass | null;
  /** Fraction, not percentage points. */
  frameworkEdge?: number | null;
  frameworkEvStress?: number | null;
}

export interface QualifiedPicksResponse {
  dateIso: string;
  strategy: AccaStrategy;
  generatedAt: string;
  rows: QualifiedPickRow[];
  /** Number of rows currently admitted to the research accumulator. */
  eligibleCount: number;
}

/** Research accumulator result returned by the ROI builder. */
export interface RoiAccaResponse {
  dateIso: string;
  strategy: AccaStrategy;
  targetOdds: number;
  maxLegs: number;
  legs: import('./fixtures.ts').AccaLeg[];
  totalOdds: number;
  targetReached: boolean;
  economics: import('./fixtures.ts').TicketEconomicsSummary;
  recommended: false;
  /** Hard guarantee: generated tickets live in the shadow ledger, never at a bookmaker. */
  mode: 'research-shadow';
  /** Flat one-unit stake used when the shadow ticket is recorded. */
  stake: 1;
  reason: string;
  riskWarning: string;
  /** Qualified rows that were not used, with the reason for exclusion. */
  rejected: Array<{ fixtureId: string; marketId: string; reason: string }>;
}

/* ------------------------------------------------------------------ */
/* Accumulator ticket replay                                           */
/* ------------------------------------------------------------------ */

/** One control combination replayed against the archived matchdays. */
export interface TicketVariantConfig {
  id: string;
  label: string;
  /** Which slip control this row explains. */
  group: 'shape' | 'strategy' | 'odds' | 'legs' | 'current';
  strategy: AccaStrategy;
  /** The slip's "Min Odds" value, i.e. the builder target. */
  targetOdds: number;
  /** Absent when the target decides the leg count (policy cap: 5). */
  maxLegs?: number;
  description?: string;
}

export type TicketReplayStatus = 'Win' | 'Lost' | 'Void';

/** One matchday's reconstructed ticket for a control combination. */
export interface TicketReplayDay {
  dateIso: string;
  status: TicketReplayStatus;
  legs: number;
  odds: number;
  /** Whether the built ticket actually reached the requested target. */
  targetMet: boolean;
}

export interface TicketReplaySummary {
  /** Matchdays where the builder produced a settleable ticket. */
  tickets: number;
  wins: number;
  losses: number;
  voids: number;
  hitRate: number | null;
  /** Hit rate needed to break even at the average price taken. */
  breakEvenHitRate: number | null;
  /** Share of tickets whose combined odds reached the target. */
  targetHitRate: number | null;
  /** Flat one-unit stake per ticket; voids are returned, not staked. */
  roi: number | null;
  netPnl: number;
  avgOdds: number | null;
  avgLegs: number | null;
  maxDrawdown: number;
  longestLossStreak: number;
  firstDateIso: string | null;
  lastDateIso: string | null;
}

export interface TicketReplayRow extends TicketVariantConfig {
  summary: TicketReplaySummary;
  daily: TicketReplayDay[];
}

export interface TicketReplayResponse {
  generatedAt: string;
  firstDateIso: string | null;
  lastDateIso: string | null;
  /** Matchdays with at least one clean pre-match priced fixture. */
  matchdays: number;
  pricedFixtures: number;
  /** Finished fixtures excluded because their price was not captured pre-match. */
  excludedFixtures: number;
  stakePerTicket: number;
  shapes: TicketReplayRow[];
  strategies: TicketReplayRow[];
  odds: TicketReplayRow[];
  legs: TicketReplayRow[];
  /** The exact strategy / min odds / max legs held by the slip when loaded. */
  current: TicketReplayRow | null;
}

/* ------------------------------------------------------------------ */
/* High + Solid archive filter and accumulator simulation              */
/* ------------------------------------------------------------------ */

/** The two grades the Pick Guide shortlist allows as real legs. */
export type GradeFilterGrade = Extract<RoiBand, 'High' | 'Solid'>;

/** One archived Recommended Angle card that cleared the grade filter. */
export interface GradeFilterMatch {
  fixtureId: string;
  dateIso: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  matchDate: string;
  kickoffTime: string;
  grade: GradeFilterGrade;
  marketId: string;
  marketLabel: string;
  marketType: MarketType;
  odds: number;
  fairProbability: number | null;
  status: SettlementStatus;
}

/** A leg inside a simulated accumulator ticket. */
export interface GradeFilterTicketLeg {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  marketLabel: string;
  grade: GradeFilterGrade;
  odds: number;
  status: SettlementStatus;
}

/** One hypothetical accumulator built from filtered cards on a matchday. */
export interface GradeFilterTicket {
  id: string;
  dateIso: string;
  status: TicketReplayStatus;
  legs: number;
  odds: number;
  pnl: number;
  picks: GradeFilterTicketLeg[];
}

export interface GradeFilterPickSummary {
  matches: number;
  settled: number;
  staked: number;
  wins: number;
  losses: number;
  voids: number;
  hitRate: number | null;
  avgOdds: number | null;
  netPnl: number;
  roi: number | null;
}

export interface GradeFilterTicketSummary {
  tickets: number;
  wins: number;
  losses: number;
  voids: number;
  hitRate: number | null;
  avgOdds: number | null;
  netPnl: number;
  roi: number | null;
  positiveDays: number;
}

export interface GradeFilterResponse {
  strategy: AccaStrategy;
  generatedAt: string;
  firstDateIso: string | null;
  lastDateIso: string | null;
  matchdays: number;
  grades: GradeFilterGrade[];
  priceFilter: 'prematch';
  stakePerPick: number;
  stakePerTicket: number;
  targetLegs: number;
  matches: GradeFilterMatch[];
  pickSummary: GradeFilterPickSummary;
  tickets: GradeFilterTicket[];
  ticketSummary: GradeFilterTicketSummary;
  caveats: string[];
}

/* ------------------------------------------------------------------ */
/* Daily hit-rate screen                                               */
/* ------------------------------------------------------------------ */

/** Thresholds that decide which selection keys qualify historically. */
export interface HitRateScreenCriteria {
  /** Inclusive minimum historical hit rate, percent. */
  minHitRate: number;
  /** Inclusive minimum settled picks; 1001 means strictly more than 1,000. */
  minPicks: number;
  /** Inclusive minimum decimal odds applied to both history and today. */
  minOdds: number;
}

export interface HitRateScreenMarket {
  key: string;
  label: string;
  marketType: MarketType;
  picks: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  stake: number;
  returns: number;
  pnl: number;
  roi: number | null;
  /** Fixtures on the reviewed matchday that offer this selection at the odds floor. */
  matchCount: number;
}

export interface HitRateScreenPick {
  fixtureId: string;
  marketId: string;
  marketLabel: string;
  selectionKey: string;
  selectionLabel: string;
  marketType: MarketType;
  odds: number;
  impliedProbability: number;
  fairProbability: number | null;
  historicalHitRate: number | null;
  historicalPicks: number;
  historicalAvgOdds: number | null;
  /** Settlement for the reviewed matchday fixture (Pending/Live when not finished). */
  status: SettlementStatus;
  /** Short factual explanation of how the market settled. */
  resultDetail: string;
  /** Return for 1 unit stake when settled; null while pending/live. */
  payoutPerUnit: number | null;
}

export interface HitRateScreenMatch {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  matchDate: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  status: Fixture['status'];
  score: string | null;
  picks: HitRateScreenPick[];
}

export interface HitRateScreenResponse {
  dateIso: string;
  source: 'archive' | 'live';
  generatedAt: string;
  criteria: HitRateScreenCriteria;
  study: {
    firstDateIso: string | null;
    lastDateIso: string | null;
    sampleDates: number;
    samplePicks: number;
  };
  /** Matchday kept out of the historical study for out-of-sample labelling. */
  excludedDateIso: string | null;
  fixturesScanned: number;
  fixturesWithMatches: number;
  matchedPickCount: number;
  qualifiedMarkets: HitRateScreenMarket[];
  matches: HitRateScreenMatch[];
  caveats: string[];
}

/* ------------------------------------------------------------------ */
/* 80% hit-rate accumulator rule screen                               */
/* ------------------------------------------------------------------ */

export interface Acca80RuleStat {
  key: string;
  label: string;
  marketType: MarketType;
  minOdds: number;
  maxOdds: number;
  minHitRate: number;
  minPicks: number;
  note: string;
  picks: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  roi: number | null;
  qualified: boolean;
  matchesToday: number;
}

export interface Acca80Pick {
  fixtureId: string;
  marketId: string;
  marketLabel: string;
  selectionKey: string;
  selectionLabel: string;
  marketType: MarketType;
  odds: number;
  historicalHitRate: number | null;
  historicalPicks: number;
  historicalAvgOdds: number | null;
  historicalRoi: number | null;
  ruleMinOdds: number;
  ruleMaxOdds: number;
  status: SettlementStatus;
  resultDetail: string;
  payoutPerUnit: number | null;
}

export interface Acca80Match {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  matchDate: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  status: Fixture['status'];
  score: string | null;
  picks: Acca80Pick[];
}

export interface Acca80ScreenResponse {
  dateIso: string;
  source: 'archive' | 'live';
  generatedAt: string;
  study: { firstDateIso: string | null; lastDateIso: string | null; sampleDates: number; samplePicks: number };
  excludedDateIso: string | null;
  fixturesScanned: number;
  fixturesWithMatches: number;
  matchedPickCount: number;
  rules: Acca80RuleStat[];
  matches: Acca80Match[];
  caveats: string[];
}

/* ------------------------------------------------------------------ */
/* Qualified Acca Rulebook (merged: 80% windows + locked guards +     */
/* hit-rate qualification + locked-rules monitor)                     */
/* ------------------------------------------------------------------ */

export interface RulebookContextGuards {
  minTotalXg?: number;
  maxTotalXg?: number;
  minSideXg?: number;
  maxXgGap?: number;
  /** When set, only these league IDs are allowed (top-5 style). */
  allowedLeagueIds?: number[];
  excludeFriendly?: boolean;
  excludeSmallVolatile?: boolean;
  /** Extra top-5 tightening: max total xG when league is in allowedLeagueIds. */
  top5MaxTotalXg?: number;
  /** Extra top-5 tightening: max total xG when odds below this threshold. */
  top5MaxTotalXgWhenOddsBelow?: { odds: number; maxTotalXg: number };
}

export interface RulebookRule {
  id: string;
  key: string;
  label: string;
  marketType: MarketType;
  minOdds: number;
  maxOdds: number;
  minHitRate: number;
  minPicks: number;
  note: string;
  version: string;
  guards?: RulebookContextGuards;
}

export interface RulebookRuleStat extends RulebookRule {
  picks: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  roi: number | null;
  pnl: number;
  breakEvenHitRate: number | null;
  qualified: boolean;
  matchesToday: number;
}

export interface RulebookPick {
  fixtureId: string;
  marketId: string;
  marketLabel: string;
  selectionKey: string;
  selectionLabel: string;
  marketType: MarketType;
  odds: number;
  ruleId: string;
  ruleVersion: string;
  historicalHitRate: number | null;
  historicalPicks: number;
  historicalAvgOdds: number | null;
  historicalRoi: number | null;
  breakEvenHitRate: number | null;
  ruleMinOdds: number;
  ruleMaxOdds: number;
  status: SettlementStatus;
  resultDetail: string;
  payoutPerUnit: number | null;
  context?: {
    xgHome: number | null;
    xgAway: number | null;
    totalXg: number | null;
    minXg: number | null;
    xgGap: number | null;
  };
}

export interface RulebookMatch {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  country: string;
  matchDate: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  status: Fixture['status'];
  score: string | null;
  picks: RulebookPick[];
}

export interface RulebookMonitorDay {
  dateIso: string;
  picks: number;
  settled: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  roi: number | null;
  pnl: number;
  pending: number;
}

export interface RulebookScreenResponse {
  dateIso: string;
  source: 'archive' | 'live';
  generatedAt: string;
  rulebookVersion: string;
  study: { firstDateIso: string | null; lastDateIso: string | null; sampleDates: number; samplePicks: number };
  excludedDateIso: string | null;
  fixturesScanned: number;
  fixturesWithMatches: number;
  matchedPickCount: number;
  rules: RulebookRuleStat[];
  matches: RulebookMatch[];
  monitor: {
    fromDate: string | null;
    toDate: string | null;
    days: RulebookMonitorDay[];
    totals: RulebookMonitorDay;
  };
  caveats: string[];
}
