import type {
  AccaLeg,
  MarketTicketTierId,
  TicketEconomicsSummary,
  TicketGuardSummary,
} from '../types/fixtures.ts';
import {
  calculateCombinedImpliedProbability,
  calculateTotalOdds,
} from './accaMath.ts';
import { combinedFairProbability } from './probability.ts';
import {
  hasTicketFairProbability,
  MIN_TICKET_FAIR_PROBABILITY,
} from './marketPolicy.ts';
import {
  MAX_HIGH_PROBABILITY_LEGS,
  MAX_STANDARD_LEGS,
  MIN_TICKET_EV,
  MIN_TICKET_JOINT_PROBABILITY,
  accaLegProbability,
  checkAccaLegExposure,
  fairOddsFor,
  fractionalKellyStakePct,
  jointProbability,
  maxLegsForProbabilities,
  passesAccaLegEvGate,
  suggestTicketStake,
} from './ticketPolicy.ts';

/**
 * Structural guard for accumulator recommendations.
 *
 * Every leg is bought at a price that already contains the bookmaker's margin.
 * The guard enforces the product construction policy:
 *
 *   1. Standard tickets carry 2–5 legs; a sixth leg is only allowed when the
 *      average leg probability is at least 85%.
 *   2. Every leg clears the hard model-EV gate (p × odds − 1 ≥ 4%, stricter
 *      below 1.25 odds), the joint probability is at least ~20%, ticket EV is
 *      at least +5%, and exposure is diversified (one leg/match, max two per
 *      league, no market family above 40%).
 *   3. The recommendation label is withheld whenever any of those gates fails.
 *      Market-priced tiers disclose their negative EV instead of claiming edge.
 */
export const MAX_RECOMMENDED_LEGS = MAX_STANDARD_LEGS;
export const MAX_RECOMMENDED_LEGS_HIGH_PROBABILITY = MAX_HIGH_PROBABILITY_LEGS;

/**
 * A ticket must beat fair, not merely sit close to it. Kept as an explicit
 * edge threshold for callers that request a stricter minimum.
 */
export const MIN_RECOMMENDED_EDGE_PTS = 0;

export type TicketEconomics = TicketEconomicsSummary;

export interface TicketGuardOptions {
  /** Absolute ceiling, regardless of price. Defaults to the high-probability cap. */
  maxLegs?: number;
  /** Edge (in points) required to keep the recommended label. */
  minEdgePts?: number;
  /** Keep locked selections even when they push past the cap. */
  preserveLocked?: boolean;
  /**
   * Research/shadow tickets only. Skips the recommendation label; the 2–5 leg
   * framework cap (or 6 at ≥85% average probability) still applies.
   */
  researchMode?: boolean;
  /**
   * Positive Reads wide tickets. Keeps every leg for review, never grants the
   * "recommended" label and grades economics on the full ticket. Unlike
   * `researchMode`, this deliberately has no leg cap.
   */
  wideResearchSlip?: boolean;
  /**
   * Grade the whole ticket without trimming it. Used by the open-ended ticket
   * builder: the target decides the leg count, while the guard still reports
   * economics and withholds the recommended label when policy gates fail.
   */
  keepAllLegs?: boolean;
  /**
   * Market-priced tier mode. The ticket is disclosed as a likely-winners pick
   * built from de-vigged prices, not as a positive-edge recommendation.
   */
  marketTier?: MarketTicketTierId;
  /**
   * Stake already committed on earlier tickets today, as a fraction of
   * bankroll (0..1). The remaining room under the 3% daily cap is applied to
   * the suggested stake; omitted means this ticket is the only one today.
   * Each product surface serves one recommended ticket per matchday, so the
   * 1% ticket cap already sits inside the daily budget; callers that ever
   * surface more than one product ticket should pass the accumulated stake.
   */
  dailyStakeUsedPct?: number;
}

export interface TicketGuardResult extends TicketGuardSummary {
  legs: AccaLeg[];
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

const round2 = (value: number): number => Math.round(value * 100) / 100;

function legProbability(leg: AccaLeg): number {
  return accaLegProbability(leg) ?? 1 / leg.odds;
}

function ticketModelProbability(legs: AccaLeg[]): number {
  return jointProbability(legs.map(legProbability));
}

export function ticketEconomics(legs: AccaLeg[]): TicketEconomics {
  if (legs.length === 0) {
    return {
      legCount: 0,
      totalOdds: 0,
      fairChance: 0,
      breakEvenChance: 0,
      edgePts: 0,
      expectedRoi: 0,
      combinedOverround: 1,
      basis: 'fair',
      fairOdds: undefined,
      modelChance: 0,
      expectedValue: 0,
      kellyStakePct: 0,
    };
  }

  const rawProduct = legs.reduce((product, leg) => product * leg.odds, 1);
  // `combinedFairProbability` silently falls back to the implied probability
  // per leg, so the basis has to be decided from the legs themselves.
  const basis: 'fair' | 'implied' = legs.every((leg) =>
    Number.isFinite(leg.fairProbability)
  )
    ? 'fair'
    : 'implied';
  const fairChance =
    combinedFairProbability(legs) ??
    calculateCombinedImpliedProbability(legs);
  const breakEvenChance = rawProduct > 1 ? 100 / rawProduct : 0;
  const edgePts = fairChance - breakEvenChance;
  const expectedRoi = fairChance * rawProduct - 100;
  const combinedOverround =
    fairChance > 0 ? breakEvenChance / fairChance : 1;
  const modelProbability = ticketModelProbability(legs);
  const expectedValue = modelProbability * rawProduct - 1;

  return {
    legCount: legs.length,
    totalOdds: calculateTotalOdds(legs),
    fairChance: round1(fairChance),
    breakEvenChance: round1(breakEvenChance),
    edgePts: round1(edgePts),
    expectedRoi: round1(expectedRoi),
    combinedOverround: round2(combinedOverround),
    basis,
    fairOdds: fairOddsFor(modelProbability) ?? undefined,
    modelChance: round1(modelProbability * 100),
    expectedValue: round2(expectedValue),
    kellyStakePct: round2(
      fractionalKellyStakePct(modelProbability, rawProduct) * 100
    ),
  };
}

/**
 * Price-aware ceiling. Standard tickets are capped at five legs; a sixth leg
 * is admitted only when the first six legs average at least 85% probability.
 */
export function recommendedLegCap(legs: AccaLeg[]): number {
  if (legs.length <= 1) return legs.length;
  const probabilities = legs.map(legProbability);
  return Math.min(
    legs.length,
    maxLegsForProbabilities(probabilities)
  );
}

/**
 * Trim a ticket to the recommended shape and grade it. Selection order is
 * preserved, so the legs the engine ranked highest survive the trim.
 */
export function guardTicket(
  legs: AccaLeg[],
  options: TicketGuardOptions = {}
): TicketGuardResult {
  if (legs.length === 0) {
    return {
      legs: [],
      economics: ticketEconomics([]),
      recommended: false,
      reason: 'No selections yet.',
      originalLegCount: 0,
      trimmedCount: 0,
    };
  }

  const minEdge = options.minEdgePts ?? MIN_RECOMMENDED_EDGE_PTS;

  if (options.wideResearchSlip) {
    const economics = ticketEconomics(legs);
    const legNoun = legs.length === 1 ? 'leg' : 'legs';
    const reasons = [
      `Wide research ticket: all ${legs.length} ${legNoun} are retained for review. This ticket is not a recommendation because bookmaker margin compounds with each added leg.`,
    ];
    if (economics.basis === 'implied') {
      reasons.push(
        'No de-vigged price is available for every leg, so the chance shown still includes the bookmaker margin.'
      );
    } else if (economics.edgePts <= minEdge) {
      reasons.push(
        `Fair chance ${economics.fairChance.toFixed(1)}% is ${Math.abs(
          economics.edgePts
        ).toFixed(1)} points below the ${economics.breakEvenChance.toFixed(
          1
        )}% this price needs, so the ticket is negative-EV.`
      );
    } else {
      reasons.push(
        'A positive leg-level edge does not grant the recommended label to a wide ticket.'
      );
    }
    const wideStake = suggestTicketStake({
      probability: (economics.modelChance ?? 0) / 100,
      odds: economics.totalOdds,
      dailyStakeUsedPct: options.dailyStakeUsedPct,
    });
    const wideChance = (economics.modelChance ?? 0) / 100;
    return {
      legs,
      economics,
      recommended: false,
      reason: reasons.join(' '),
      originalLegCount: legs.length,
      trimmedCount: 0,
      jointProbability: economics.modelChance,
      fairOdds: economics.fairOdds ?? null,
      ticketEv: economics.expectedValue,
      stakePct: wideStake.stakePct * 100,
      lottery: wideChance > 0 && wideChance < MIN_TICKET_JOINT_PROBABILITY,
    };
  }

  if (options.marketTier) {
    const economics = ticketEconomics(legs);
    const tierLabel =
      options.marketTier === 'conservative' ? 'Conservative' : 'Balanced';
    const averageMargin =
      legs.length === 0
        ? 0
        : round2(
            legs.reduce((sum, leg) => {
              const fair = Number.isFinite(leg.fairProbability)
                ? (leg.fairProbability as number) / 100
                : 1 / leg.odds;
              return sum + (1 - fair * leg.odds) * 100;
            }, 0) / legs.length
          );
    const reasons = [
      `Market-priced ${tierLabel} ticket: picks the most likely combination in the tier's odds band from de-vigged prices. This is a disclosed likely-winners pick, not a positive-edge recommendation.`,
    ];
    if (economics.basis === 'fair') {
      reasons.push(
        `Fair chance ${economics.fairChance.toFixed(1)}% vs ${economics.breakEvenChance.toFixed(1)}% break-even (${economics.edgePts >= 0 ? '+' : ''}${economics.edgePts.toFixed(1)} pts); expected return ${economics.expectedRoi.toFixed(1)}%.`
      );
      reasons.push(
        `Average bookmaker margin paid per leg: ${averageMargin.toFixed(1)}%. The margin is disclosed rather than hidden.`
      );
    } else {
      reasons.push(
        'No de-vigged price is available for every leg, so the chance shown still includes the bookmaker margin.'
      );
    }
    const tierStake = suggestTicketStake({
      probability: (economics.modelChance ?? 0) / 100,
      odds: economics.totalOdds,
      dailyStakeUsedPct: options.dailyStakeUsedPct,
    });
    const tierChance = (economics.modelChance ?? 0) / 100;
    return {
      legs,
      economics,
      recommended: economics.basis === 'fair' && legs.length >= 2,
      reason: reasons.join(' '),
      originalLegCount: legs.length,
      trimmedCount: 0,
      marketPriced: true,
      marketTier: options.marketTier,
      marketLabel: tierLabel,
      averageMargin,
      jointProbability: economics.modelChance,
      fairOdds: economics.fairOdds ?? null,
      ticketEv: economics.expectedValue,
      stakePct: tierStake.stakePct * 100,
      lottery: tierChance > 0 && tierChance < MIN_TICKET_JOINT_PROBABILITY,
    };
  }

  // Locks choose *which* legs survive the trim, never whether the cap applies.
  const ordered = options.preserveLocked
    ? [...legs.filter((leg) => leg.locked), ...legs.filter((leg) => !leg.locked)]
    : legs;

  const research = options.researchMode === true;
  const hardCeiling = Math.min(
    MAX_RECOMMENDED_LEGS_HIGH_PROBABILITY,
    Math.max(1, Math.floor(options.maxLegs ?? MAX_RECOMMENDED_LEGS_HIGH_PROBABILITY)),
    legs.length
  );
  const shortlist = ordered.slice(0, hardCeiling);
  const allowedForShortlist = recommendedLegCap(shortlist);
  const kept = options.keepAllLegs
    ? legs
    : legs.filter((leg) =>
        shortlist.slice(0, allowedForShortlist).includes(leg)
      );

  const economics = ticketEconomics(kept);
  const fairFloor =
    kept.length > 0 &&
    kept.every((leg) => hasTicketFairProbability(leg.fairProbability));
  const trimmedCount = legs.length - kept.length;
  const overRecommended = kept.length > recommendedLegCap(kept);
  const legEvGatePassed = kept.every(passesAccaLegEvGate);
  const exposure = checkAccaLegExposure(kept);
  const jointProbabilityPct = (economics.modelChance ?? 0) / 100;
  const ticketEv = economics.expectedValue ?? 0;
  // Quarter-Kelly with the policy's ticket, lottery and daily caps applied.
  const stake = suggestTicketStake({
    probability: jointProbabilityPct,
    odds: economics.totalOdds,
    dailyStakeUsedPct: options.dailyStakeUsedPct,
  });
  const stakePct = stake.stakePct * 100;
  const lottery = jointProbabilityPct > 0 && jointProbabilityPct < MIN_TICKET_JOINT_PROBABILITY;
  // A ticket priced from implied probabilities can never clear the gate: the
  // margin is already baked into those numbers, so an "edge" there is just a
  // rounding artifact.
  const recommended =
    !research &&
    !overRecommended &&
    kept.length >= 2 &&
    fairFloor &&
    economics.basis === 'fair' &&
    economics.edgePts > minEdge &&
    legEvGatePassed &&
    exposure.ok &&
    jointProbabilityPct >= MIN_TICKET_JOINT_PROBABILITY &&
    ticketEv >= MIN_TICKET_EV;

  const reasons: string[] = [];
  if (research) {
    reasons.push(
      `Research ticket: the ${MAX_RECOMMENDED_LEGS}-leg policy cap still applies and this is not a recommendation.`
    );
  }
  if (overRecommended) {
    reasons.push(
      `${kept.length} legs is past the ${MAX_RECOMMENDED_LEGS}-leg recommendation (a sixth leg needs an 85%+ average probability): every extra leg multiplies the bookmaker margin, so this ticket is graded but not recommended.`
    );
  }
  if (trimmedCount > 0 && !options.keepAllLegs) {
    reasons.push(
      `Capped at ${kept.length} legs so the bookmaker margin cannot compound further.`
    );
  }
  if (kept.length < 2) {
    reasons.push('A single selection is not an accumulator.');
  } else {
    if (economics.basis === 'implied') {
      reasons.push(
        'No de-vigged price is available for every leg, so the chance shown still includes the bookmaker margin.'
      );
    }
    if (!fairFloor) {
      reasons.push(
        `Every leg needs a de-vigged probability of at least ${MIN_TICKET_FAIR_PROBABILITY}%; remove or replace below-floor legs before this can be recommended.`
      );
    }
    if (economics.edgePts <= minEdge) {
      reasons.push(
        `Fair chance ${economics.fairChance.toFixed(1)}% is ${Math.abs(
          economics.edgePts
        ).toFixed(1)} points below the ${economics.breakEvenChance.toFixed(
          1
        )}% this price needs, so the ticket is negative-EV.`
      );
    } else if (economics.basis === 'fair' && fairFloor) {
      reasons.push(
        `Price beats fair by ${economics.edgePts.toFixed(1)} points.`
      );
    }
    if (!legEvGatePassed) {
      reasons.push(
        'Every leg must clear the hard p × odds − 1 ≥ +4% EV gate (+7% below 1.25 odds).'
      );
    }
    if (jointProbabilityPct < MIN_TICKET_JOINT_PROBABILITY) {
      reasons.push(
        lottery
          ? `Small lottery ticket: joint model probability ${(jointProbabilityPct * 100).toFixed(1)}% is below the ${(MIN_TICKET_JOINT_PROBABILITY * 100).toFixed(0)}% normal-stake minimum; this is not a recommendation and its stake is capped at 0.25% of bankroll.`
          : `Joint model probability ${(jointProbabilityPct * 100).toFixed(1)}% is below the ${(MIN_TICKET_JOINT_PROBABILITY * 100).toFixed(0)}% minimum.`
      );
    }
    if (ticketEv < MIN_TICKET_EV) {
      reasons.push(
        `Ticket EV ${(ticketEv * 100).toFixed(1)}% is below the +${(MIN_TICKET_EV * 100).toFixed(0)}% target.`
      );
    }
    if (!exposure.ok) {
      reasons.push(`Exposure policy: ${exposure.violations.join(' ')}`);
    }
  }

  return {
    legs: kept,
    economics,
    recommended,
    reason: reasons.join(' '),
    originalLegCount: legs.length,
    trimmedCount,
    jointProbability: economics.modelChance,
    fairOdds: economics.fairOdds ?? null,
    ticketEv,
    stakePct,
    lottery,
    legEvGatePassed,
    exposureOk: exposure.ok,
    exposureViolations: exposure.violations,
  };
}
