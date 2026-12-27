import type {
  AccaLeg,
  Fixture,
  MarketOption,
  MarketTicketSummary,
  MarketTicketTierId,
} from '../types/fixtures.ts';
import { legFromMarket } from './accaEngine.ts';
import { isTicketAllowed } from './marketPolicy.ts';
import { isHiddenGoalMarket } from './marketSelection.ts';
import { isPriced } from './pickResolver.ts';
import { inferPriceQuality } from './priceQuality.ts';

/**
 * Market-priced ("honest likely winners") accumulator builder.
 *
 * Ported from the QwantEj accumulator optimiser. Instead of chasing model edge
 * — which selecting the biggest model-market disagreements turned into a
 * losing lottery — each leg is priced at the bookmaker's de-vigged (fair)
 * probability, and a tier picks the most likely combination inside a narrow
 * combined-odds band. The tiers are deliberately short:
 *
 *   Conservative: exactly 3 legs, combined odds 2.00–2.60, leg odds 1.20–1.65
 *   Balanced:     exactly 3 legs, combined odds 3.00–4.00, leg odds 1.25–2.30
 *
 * Every leg pays a bookmaker margin, so the expected return is normally
 * slightly negative. That is disclosed rather than hidden: the objective
 * trades the joint chance of winning against the margin paid, and the ticket
 * claims no value edge. The product promise is honest likelihood and a tight
 * leg budget, not a fantasy positive-EV parlay.
 */

export type { MarketTicketTierId } from '../types/fixtures.ts';

/** Runtime guard for the wire/request `marketTier` field. */
export function isMarketTicketTierId(
  value: unknown
): value is MarketTicketTierId {
  return value === 'conservative' || value === 'balanced';
}

export interface MarketTicketSpec {
  id: MarketTicketTierId;
  label: string;
  minLegs: number;
  maxLegs: number;
  minCombinedOdds: number;
  maxCombinedOdds: number;
  minLegOdds: number;
  maxLegOdds: number;
  /** Minimum joint de-vigged win chance (fraction). */
  minAdjustedProbability: number;
  /** Pairwise correlation ceiling between legs (fraction). */
  maxPairCorrelation: number;
}

/**
 * Mirrors QwantEj's `MARKET_TICKET_SPECS`. Leg odds are additionally clamped
 * to `maxPublicLegOdds` (default 2.00), matching their public-tier setting.
 */
export const MARKET_TICKET_SPECS: readonly MarketTicketSpec[] = [
  {
    id: 'conservative',
    label: 'Conservative · 3 legs',
    minLegs: 3,
    maxLegs: 3,
    minCombinedOdds: 2.0,
    maxCombinedOdds: 2.6,
    minLegOdds: 1.2,
    maxLegOdds: 1.65,
    minAdjustedProbability: 0.3,
    maxPairCorrelation: 0.05,
  },
  {
    id: 'balanced',
    label: 'Balanced · 3 legs',
    minLegs: 3,
    maxLegs: 3,
    minCombinedOdds: 3.0,
    maxCombinedOdds: 4.0,
    minLegOdds: 1.25,
    maxLegOdds: 2.3,
    minAdjustedProbability: 0.14,
    maxPairCorrelation: 0.1,
  },
];

export const CONSERVATIVE_SPEC = MARKET_TICKET_SPECS[0];
export const BALANCED_SPEC = MARKET_TICKET_SPECS[1];

export interface MarketAccaOptions {
  /**
   * Maximum loss of stake against the fair price for one leg (fraction).
   * A leg priced far above its fair chance gives away more of the stake per
   * leg, and legs multiply. QwantEj uses 0.07 against their sharper books;
   * QwantEj's archived prices carry a wider margin distribution, so the
   * default is tuned by `scripts/market-acca-backtest.ts`.
   */
  maxLegMargin?: number;
  /** Reject a quote that is implausibly above fair (stale/mismapped). */
  maxLegPriceAdvantage?: number;
  /** Hard ceiling for any single market-priced public leg. */
  maxPublicLegOdds?: number;
  /** Maximum legs from one competition. */
  maxLegsPerLeague?: number;
  /** Beam width for the combination search. */
  beamWidth?: number;
  /** Legs considered after ranking, before the beam search. */
  candidateLimit?: number;
  /**
   * `live` only builds from upcoming pre-match fixtures. `replay` lets the
   * historical backtest feed settled fixtures as if they were pre-match.
   */
  mode?: 'live' | 'replay';
  /** Decision time for the live freshness check. Defaults to Date.now(). */
  nowMs?: number;
}

export interface MarketPortfolioOptions extends MarketAccaOptions {
  /** Max matches shared between two published tiers. */
  maxSharedMatches?: number;
  /** Max tiers a single match may appear on. */
  maxMatchExposure?: number;
  /** Max tiers a single match/market may appear on. */
  maxMatchMarketExposure?: number;
}

export interface MarketTicket {
  tier: MarketTicketTierId;
  label: string;
  legs: AccaLeg[];
  /** Product of the quoted decimal odds. */
  combinedOdds: number;
  /** Joint de-vigged win chance, fraction (0..1). */
  probability: number;
  /** Joint de-vigged win chance, percent (0..100). */
  fairChance: number;
  /** Expected return per unit staked at the quoted odds (fraction). */
  expectedValue: number;
  /** Expected ROI as a percentage. */
  expectedRoi: number;
  /** Probability-weighted average bookmaker margin paid on the legs, percent. */
  averageMargin: number;
}

export interface MarketTicketPortfolio {
  conservative: MarketTicket | null;
  balanced: MarketTicket | null;
}

export interface MarketCorrelationDetail {
  left: string;
  right: string;
  coefficient: number;
  reasons: string[];
}

const DEFAULT_MAX_LEG_MARGIN = 0.1;
const DEFAULT_MAX_PRICE_ADVANTAGE = 0.03;
const DEFAULT_MAX_PUBLIC_LEG_ODDS = 2.0;
const DEFAULT_MAX_LEGS_PER_LEAGUE = 2;
const DEFAULT_BEAM_WIDTH = 800;
const DEFAULT_CANDIDATE_LIMIT = 30;

interface CandidateLeg {
  leg: AccaLeg;
  fixture: Fixture;
  market: MarketOption;
  key: string;
  matchId: string;
  competitionId: string;
  teamKeys: string[];
  kickoffMs: number;
  odds: number;
  fairProbability: number;
  expectedValue: number;
  margin: number;
  family: string;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10000) / 10000;

/**
 * Market-family buckets used for correlation haircuts. Matches QwantEj's
 * `_market_family`, mapped from QwantEj's market types.
 */
export function marketFamily(market: MarketOption): string {
  switch (market.marketType) {
    case 'Goals':
      return 'totals';
    case 'BTTS':
      return 'btts';
    case 'Double Chance':
      return 'double_chance';
    case 'Draw No Bet':
      return 'draw_no_bet';
    case '1X2':
      return 'match_result';
  }
}

function competitionKey(fixture: Fixture): string {
  return fixture.leagueId !== undefined
    ? `league:${fixture.leagueId}`
    : `competition:${fixture.competition}`;
}

function kickoffMs(fixture: Fixture): number {
  if (typeof fixture.kickoffTimestamp === 'number') return fixture.kickoffTimestamp;
  const parsed = Date.parse(`${fixture.matchDateIso}T12:00:00Z`);
  return Number.isFinite(parsed) ? parsed : 0;
}

function teamKeys(fixture: Fixture): string[] {
  const home =
    fixture.homeTeamId !== undefined
      ? `team:${fixture.homeTeamId}`
      : `team:${fixture.homeTeam}`;
  const away =
    fixture.awayTeamId !== undefined
      ? `team:${fixture.awayTeamId}`
      : `team:${fixture.awayTeam}`;
  return [home, away];
}

interface EligibilityContext {
  spec: MarketTicketSpec;
  options: Required<
    Pick<
      MarketAccaOptions,
      | 'maxLegMargin'
      | 'maxLegPriceAdvantage'
      | 'maxPublicLegOdds'
      | 'mode'
      | 'nowMs'
    >
  >;
}

function legEligibility(
  fixture: Fixture,
  market: MarketOption,
  context: EligibilityContext
): string | null {
  const { spec, options } = context;
  if (!isPriced(market)) return 'MISSING_ODDS';
  if (!isTicketAllowed(market, fixture)) return 'MARKET_POLICY_EXCLUDED';
  if (isHiddenGoalMarket(market, fixture)) return 'HIDDEN_GOAL_LINE';
  if (
    typeof market.fairProbability !== 'number' ||
    !Number.isFinite(market.fairProbability) ||
    market.fairProbability <= 0
  ) {
    return 'MISSING_FAIR_PRICE';
  }
  const maxLegOdds = Math.min(spec.maxLegOdds, options.maxPublicLegOdds);
  if (market.odds < spec.minLegOdds || market.odds > maxLegOdds) {
    return 'LEG_ODDS_OUT_OF_TIER_BAND';
  }
  const fair = market.fairProbability / 100;
  const expectedValue = fair * market.odds - 1;
  if (expectedValue < -options.maxLegMargin) return 'MARGIN_TOO_HIGH';
  if (expectedValue > options.maxLegPriceAdvantage) return 'PRICE_OUT_OF_LINE';
  return null;
}

function fixtureEligibility(
  fixture: Fixture,
  options: Required<Pick<MarketAccaOptions, 'mode' | 'nowMs'>>
): boolean {
  const markets = fixture.allMarkets ?? fixture.markets;
  if (markets.length === 0) return false;
  if (inferPriceQuality(fixture) === 'live') return false;
  if (options.mode === 'replay') return true;
  if (fixture.status !== 'Scheduled' || fixture.awaitingResult) return false;
  if (
    typeof fixture.kickoffTimestamp === 'number' &&
    fixture.kickoffTimestamp <= options.nowMs
  ) {
    return false;
  }
  // A capture timestamp at/after kickoff is not a pre-match price even if a
  // stale label says otherwise.
  if (fixture.pricedAt && typeof fixture.kickoffTimestamp === 'number') {
    const capturedMs = Date.parse(fixture.pricedAt);
    if (Number.isFinite(capturedMs) && capturedMs >= fixture.kickoffTimestamp) {
      return false;
    }
  }
  return true;
}

function isEligibleLeg(
  fixture: Fixture,
  market: MarketOption,
  spec: MarketTicketSpec,
  options: MarketPortfolioOptions
): { leg: CandidateLeg } | { reason: string } {
  const context: EligibilityContext = {
    spec,
    options: {
      maxLegMargin: options.maxLegMargin ?? DEFAULT_MAX_LEG_MARGIN,
      maxLegPriceAdvantage:
        options.maxLegPriceAdvantage ?? DEFAULT_MAX_PRICE_ADVANTAGE,
      maxPublicLegOdds: options.maxPublicLegOdds ?? DEFAULT_MAX_PUBLIC_LEG_ODDS,
      mode: options.mode ?? 'live',
      nowMs: options.nowMs ?? Date.now(),
    },
  };
  const reason = legEligibility(fixture, market, context);
  if (reason) return { reason };
  const fairProbability = (market.fairProbability as number) / 100;
  const expectedValue = fairProbability * market.odds - 1;
  const leg = legFromMarket(fixture, market);
  return {
    leg: {
      leg,
      fixture,
      market,
      key: `${fixture.id}:${market.id}`,
      matchId: fixture.id,
      competitionId: competitionKey(fixture),
      teamKeys: teamKeys(fixture),
      kickoffMs: kickoffMs(fixture),
      odds: market.odds,
      fairProbability,
      expectedValue,
      margin: -expectedValue,
      family: marketFamily(market),
    },
  };
}

/**
 * Exposed for diagnostics and tests: why a selection was excluded from a tier,
 * or null when it is eligible.
 */
export function marketLegRejectionReason(
  fixture: Fixture,
  market: MarketOption,
  spec: MarketTicketSpec,
  options: MarketAccaOptions = {}
): string | null {
  if (!fixtureEligibility(fixture, {
    mode: options.mode ?? 'live',
    nowMs: options.nowMs ?? Date.now(),
  })) {
    return 'FIXTURE_NOT_ELIGIBLE';
  }
  const result = isEligibleLeg(fixture, market, spec, options);
  return 'reason' in result ? result.reason : null;
}

function marketLegTarget(spec: MarketTicketSpec): number {
  const midLegs = (spec.minLegs + spec.maxLegs) / 2;
  const upper = Number.isFinite(spec.maxCombinedOdds)
    ? spec.maxCombinedOdds
    : spec.minCombinedOdds * 4;
  return Math.sqrt(Math.max(spec.minCombinedOdds, 1.01) * upper) ** (1 / midLegs);
}

/**
 * Low margin first, nudged toward the tier's typical leg price. Ranking on
 * probability alone keeps only 1.2x favourites, whose combinations never reach
 * the Balanced odds band; the final pick among valid tickets is still the most
 * likely combination.
 */
function marketLegScore(candidate: CandidateLeg, target: number): number {
  return candidate.expectedValue - 0.05 * Math.abs(Math.log(candidate.odds / target));
}

function pairCorrelation(
  left: CandidateLeg,
  right: CandidateLeg
): MarketCorrelationDetail {
  if (left.matchId === right.matchId) {
    return {
      left: left.key,
      right: right.key,
      coefficient: 1,
      reasons: ['SAME_MATCH'],
    };
  }
  const reasons: string[] = [];
  let coefficient = 0;
  const families = [left.family, right.family].sort();
  const sharedFamily = families[0] === families[1];
  if (left.competitionId === right.competitionId) {
    coefficient += 0.03;
    reasons.push('SAME_LEAGUE');
    if (Math.abs(left.kickoffMs - right.kickoffMs) < 300_000) {
      coefficient += 0.02;
      reasons.push('SAME_KICKOFF_SLOT');
    }
    if (sharedFamily) {
      coefficient += 0.02;
      reasons.push('SAME_MARKET_FAMILY');
    }
  }
  if (left.teamKeys.some((team) => right.teamKeys.includes(team))) {
    coefficient += 0.08;
    reasons.push('SHARED_TEAM');
  }
  return {
    left: left.key,
    right: right.key,
    coefficient: Math.min(1, coefficient),
    reasons: reasons.length > 0 ? reasons : ['INDEPENDENT_DEFAULT'],
  };
}

function evaluateCombo(
  legs: CandidateLeg[],
  spec: MarketTicketSpec,
  maxLegsPerLeague: number
): {
  probabilities: number;
  combinedOdds: number;
  expectedValue: number;
  correlations: MarketCorrelationDetail[];
} | null {
  if (new Set(legs.map((leg) => leg.matchId)).size !== legs.length) return null;
  const leagueCounts = new Map<string, number>();
  for (const leg of legs) {
    const count = (leagueCounts.get(leg.competitionId) ?? 0) + 1;
    if (count > maxLegsPerLeague) return null;
    leagueCounts.set(leg.competitionId, count);
  }
  const combinedOdds = legs.reduce((product, leg) => product * leg.odds, 1);
  if (combinedOdds < spec.minCombinedOdds || combinedOdds > spec.maxCombinedOdds) {
    return null;
  }
  const correlations: MarketCorrelationDetail[] = [];
  for (let i = 0; i < legs.length; i += 1) {
    for (let j = i + 1; j < legs.length; j += 1) {
      const detail = pairCorrelation(legs[i], legs[j]);
      if (detail.coefficient > spec.maxPairCorrelation) return null;
      correlations.push(detail);
    }
  }
  // Market pricing: a fair-priced ticket's chance is the product of its fair
  // leg probabilities. The correlation heuristics gate which legs may combine,
  // but do not haircut the displayed joint chance.
  const probabilities = legs.reduce((product, leg) => product * leg.fairProbability, 1);
  if (probabilities + 1e-12 < spec.minAdjustedProbability) return null;
  const expectedValue = probabilities * combinedOdds - 1;
  return { probabilities, combinedOdds, expectedValue, correlations };
}

function objective(probabilities: number, expectedValue: number): number {
  // Most likely ticket in the band, traded against the margin paid.
  return Math.log(Math.max(probabilities, 1e-9)) + expectedValue;
}

function buildTicket(
  spec: MarketTicketSpec,
  legs: CandidateLeg[],
  evaluation: NonNullable<ReturnType<typeof evaluateCombo>>
): MarketTicket {
  const averageMargin =
    legs.reduce((sum, leg) => sum + leg.margin, 0) / legs.length;
  return {
    tier: spec.id,
    label: spec.label,
    legs: legs.map((leg) => leg.leg),
    combinedOdds: round4(evaluation.combinedOdds),
    probability: evaluation.probabilities,
    fairChance: round2(evaluation.probabilities * 100),
    expectedValue: round4(evaluation.expectedValue),
    expectedRoi: round2(evaluation.expectedValue * 100),
    averageMargin: round2(averageMargin * 100),
  };
}

function sharedMatchCount(left: MarketTicket, right: MarketTicket): number {
  const rightMatches = new Set(right.legs.map((leg) => leg.fixtureId));
  return new Set(left.legs.map((leg) => leg.fixtureId).filter((id) => rightMatches.has(id)))
    .size;
}

function withinOverlapLimits(
  ticket: MarketTicket,
  priorTickets: MarketTicket[],
  maxSharedMatches: number,
  maxMatchExposure: number,
  maxMatchMarketExposure: number
): boolean {
  for (const prior of priorTickets) {
    if (sharedMatchCount(ticket, prior) > maxSharedMatches) return false;
  }
  if (priorTickets.length === 0) return true;

  const matchExposure = new Map<string, number>();
  const matchMarketExposure = new Map<string, number>();
  for (const prior of priorTickets) {
    for (const leg of prior.legs) {
      matchExposure.set(leg.fixtureId, (matchExposure.get(leg.fixtureId) ?? 0) + 1);
      const key = `${leg.fixtureId}:${leg.marketId}`;
      matchMarketExposure.set(
        key,
        (matchMarketExposure.get(key) ?? 0) + 1
      );
    }
  }
  for (const leg of ticket.legs) {
    if ((matchExposure.get(leg.fixtureId) ?? 0) >= maxMatchExposure) return false;
    if (
      (matchMarketExposure.get(`${leg.fixtureId}:${leg.marketId}`) ?? 0) >=
      maxMatchMarketExposure
    ) {
      return false;
    }
  }
  return true;
}

interface CandidatePoolResult {
  candidates: CandidateLeg[];
  eligibleCount: number;
  eligibleFixtureCount: number;
}

function candidatePool(
  fixtures: Fixture[],
  spec: MarketTicketSpec,
  options: MarketPortfolioOptions
): CandidatePoolResult {
  const liveOptions = {
    mode: options.mode ?? 'live',
    nowMs: options.nowMs ?? Date.now(),
  };
  const eligible: CandidateLeg[] = [];
  const eligibleFixtures = new Set<string>();
  for (const fixture of fixtures) {
    if (!fixtureEligibility(fixture, liveOptions)) continue;
    for (const market of fixture.allMarkets ?? fixture.markets) {
      const result = isEligibleLeg(fixture, market, spec, options);
      if ('leg' in result) {
        eligible.push(result.leg);
        eligibleFixtures.add(fixture.id);
      }
    }
  }
  const target = marketLegTarget(spec);
  const ranked = [...eligible].sort((a, b) => {
    const scoreDiff = marketLegScore(b, target) - marketLegScore(a, target);
    if (scoreDiff !== 0) return scoreDiff;
    return a.key < b.key ? 1 : a.key > b.key ? -1 : 0;
  });
  // At most two markets per match so the candidate window spans enough
  // fixtures for every tier's ticket.
  const perMatch = new Map<string, number>();
  const candidates: CandidateLeg[] = [];
  for (const leg of ranked) {
    const count = perMatch.get(leg.matchId) ?? 0;
    if (count >= 2) continue;
    perMatch.set(leg.matchId, count + 1);
    candidates.push(leg);
  }
  return {
    candidates: candidates.slice(0, options.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT),
    eligibleCount: eligible.length,
    eligibleFixtureCount: eligibleFixtures.size,
  };
}

export function findBestMarketTicket(
  fixtures: Fixture[],
  spec: MarketTicketSpec,
  options: MarketPortfolioOptions = {},
  priorTickets: MarketTicket[] = []
): MarketTicket | null {
  const maxLegsPerLeague =
    options.maxLegsPerLeague ?? DEFAULT_MAX_LEGS_PER_LEAGUE;
  const beamWidth = Math.max(1, Math.round(options.beamWidth ?? DEFAULT_BEAM_WIDTH));
  const maxSharedMatches = options.maxSharedMatches ?? 1;
  const maxMatchExposure = options.maxMatchExposure ?? 1;
  const maxMatchMarketExposure = options.maxMatchMarketExposure ?? 1;
  const target = marketLegTarget(spec);

  let { candidates } = candidatePool(fixtures, spec, options);

  if (priorTickets.length > 0) {
    const exposedMatches = new Map<string, number>();
    const exposedMatchMarkets = new Map<string, number>();
    for (const prior of priorTickets) {
      for (const leg of prior.legs) {
        exposedMatches.set(
          leg.fixtureId,
          (exposedMatches.get(leg.fixtureId) ?? 0) + 1
        );
        const key = `${leg.fixtureId}:${leg.marketId}`;
        exposedMatchMarkets.set(
          key,
          (exposedMatchMarkets.get(key) ?? 0) + 1
        );
      }
    }
    candidates = candidates.filter(
      (leg) =>
        (exposedMatches.get(leg.matchId) ?? 0) < maxMatchExposure &&
        (exposedMatchMarkets.get(leg.key) ?? 0) < maxMatchMarketExposure
    );
  }

  if (candidates.length < spec.minLegs) return null;

  const legScore = new Map<CandidateLeg, number>(
    candidates.map((leg) => [leg, marketLegScore(leg, target)])
  );
  const partialScore = (legs: CandidateLeg[]): number =>
    legs.reduce((sum, leg) => sum + (legScore.get(leg) ?? 0), 0);

  let partials: Array<{ indices: number[]; legs: CandidateLeg[] }> = [
    { indices: [], legs: [] },
  ];
  let best: MarketTicket | null = null;
  let bestScore = -Infinity;

  for (let size = 1; size <= spec.maxLegs; size += 1) {
    const expanded: Array<{ indices: number[]; legs: CandidateLeg[] }> = [];
    for (const partial of partials) {
      const start = partial.indices.length
        ? partial.indices[partial.indices.length - 1] + 1
        : 0;
      for (let index = start; index < candidates.length; index += 1) {
        const leg = candidates[index];
        if (partial.legs.some((existing) => existing.matchId === leg.matchId)) {
          continue;
        }
        const leagueCount = partial.legs.reduce(
          (count, existing) =>
            count + (existing.competitionId === leg.competitionId ? 1 : 0),
          0
        );
        if (leagueCount >= maxLegsPerLeague) continue;
        const nextLegs = [...partial.legs, leg];
        const product = nextLegs.reduce((value, item) => value * item.odds, 1);
        if (product > spec.maxCombinedOdds) continue;
        expanded.push({ indices: [...partial.indices, index], legs: nextLegs });
      }
    }
    expanded.sort((a, b) => partialScore(b.legs) - partialScore(a.legs));
    partials = expanded.slice(0, beamWidth);
    if (size < spec.minLegs) continue;

    for (const partial of partials) {
      const evaluation = evaluateCombo(partial.legs, spec, maxLegsPerLeague);
      if (!evaluation) continue;
      const ticket = buildTicket(spec, partial.legs, evaluation);
      if (
        !withinOverlapLimits(
          ticket,
          priorTickets,
          maxSharedMatches,
          maxMatchExposure,
          maxMatchMarketExposure
        )
      ) {
        continue;
      }
      const score = objective(evaluation.probabilities, evaluation.expectedValue);
      if (score > bestScore) {
        best = ticket;
        bestScore = score;
      }
    }
  }
  return best;
}

/**
 * Builds the day's two public tiers with QwantEj's portfolio exposure rules:
 * tiers share at most one match pairwise, and a match or match/market appears
 * on at most one public ticket. Conservative is built first; Balanced cannot
 * reuse a match already exposed by Conservative.
 */
export function buildMarketTicketPortfolio(
  fixtures: Fixture[],
  options: MarketPortfolioOptions = {}
): MarketTicketPortfolio {
  const conservative = findBestMarketTicket(
    fixtures,
    CONSERVATIVE_SPEC,
    options
  );
  const balanced = findBestMarketTicket(
    fixtures,
    BALANCED_SPEC,
    options,
    conservative ? [conservative] : []
  );
  return { conservative, balanced };
}

/** Finds the ticket for one tier by id. */
export function buildMarketTicket(
  fixtures: Fixture[],
  tier: MarketTicketTierId,
  options: MarketPortfolioOptions = {},
  priorTickets: MarketTicket[] = []
): MarketTicket | null {
  const spec =
    tier === 'conservative'
      ? CONSERVATIVE_SPEC
      : tier === 'balanced'
        ? BALANCED_SPEC
        : null;
  if (!spec) return null;
  return findBestMarketTicket(fixtures, spec, options, priorTickets);
}

/** The wire/UI summary of a built tier ticket (legs travel separately). */
export function marketTicketSummary(ticket: MarketTicket): MarketTicketSummary {
  return {
    tier: ticket.tier,
    label: ticket.label,
    legCount: ticket.legs.length,
    combinedOdds: ticket.combinedOdds,
    fairChance: ticket.fairChance,
    expectedValue: ticket.expectedValue,
    expectedRoi: ticket.expectedRoi,
    averageMargin: ticket.averageMargin,
  };
}

/** Strategy heading for a market-priced tier, with honest margin copy. */
export function describeMarketTicketTier(tier: MarketTicketTierId): {
  title: string;
  summary: string;
} {
  const spec = tier === 'conservative' ? CONSERVATIVE_SPEC : BALANCED_SPEC;
  const name = tier === 'conservative' ? 'Conservative' : 'Balanced';
  return {
    title: `Today's Market-Priced ${name} Acca`,
    summary: `Picks the most likely ${spec.minLegs}-leg combination in the ${spec.minCombinedOdds.toFixed(2)}–${spec.maxCombinedOdds.toFixed(2)} odds band from de-vigged market prices (legs ${spec.minLegOdds.toFixed(2)}–${Math.min(spec.maxLegOdds, DEFAULT_MAX_PUBLIC_LEG_ODDS).toFixed(2)}). This is a disclosed likely-winners pick, not a positive-edge claim: the bookmaker margin is shown and expected return is normally negative.`,
  };
}

